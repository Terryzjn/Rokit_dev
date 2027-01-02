'use strict';

// Credential Operation Coordinator for Phase 1.
// Owns explicit legacy adoption (migration), create-with-new-secret, rotate,
// revoke, delete, bind/unbind, scope updates, crash recovery and consistency
// checks. All state transitions use SQLite BEGIN IMMEDIATE transactions;
// secret deletion happens only after a committed phase transition proving zero
// valid leases (status='active' AND expires_at > txNow).

const crypto = require('crypto');
const catalog = require('./capability-catalog');
const { computeScopeFingerprint, normalizeScope, normalizeAuthScheme } = require('./registry');
const { evaluatePolicy, SUPPORTED_AUTH_SCHEMES } = require('./policy');
const { createLegacyLockManager } = require('./resolver');
const recoveryCoord = require('../voice/online-voice-recovery-coordination');
const {
  RECOVERABLE_PHASES,
  isPlainObject,
  analyzeOperationSecurity,
  classifyPendingOperations
} = require('./pending-match');

const LEASE_KINDS = ['delete', 'revoke'];

// 文本 AI 供应商 → AI Credential Registry issuer 的显式映射。
// 仅同供应商凭据允许被显式复用到目标能力（例如 LLM → TTS），禁止跨供应商复用。
const LLM_PROVIDER_TO_ISSUER = Object.freeze({
  openai: 'openai',
  gemini: 'google-ai-studio',
  deepseek: 'deepseek',
  siliconflow: 'siliconflow-cn',
  'siliconflow-global': 'siliconflow-global',
  minimax: 'minimax-global',
  'minimax-cn': 'minimax-cn',
  aliyun: 'aliyun-bailian',
  volcengine: 'volcengine-ark',
  byteplus: 'byteplus-ark',
  bigmodel: 'zhipu-bigmodel',
  zhipu: 'zhipu-zai',
  'kimi-cn': 'moonshot-cn',
  kimi: 'moonshot-global',
  tencent: 'tencent-tokenhub-cn',
  'tencent-sg': 'tencent-tokenhub-sg'
});

function statusForPhase(kind, phase) {
  if (phase === 'completed') return 'completed';
  if (phase === 'failed') return 'failed';
  if (kind === 'delete' && (phase === 'waiting_for_leases' || phase === 'delete_pending')) return 'pending';
  if (kind === 'migration' && phase === 'compensating') return 'pending';
  if (kind === 'revoke' && phase === 'revoke_pending') return 'pending';
  if (kind === 'rotate' && phase === 'cleanup_pending') return 'pending';
  return 'in_progress';
}

function addAction(list, action) {
  const out = Array.isArray(list) ? list.slice() : [];
  if (out.indexOf(action) < 0) out.push(action);
  return out;
}

function removeAction(list, action) {
  const out = Array.isArray(list) ? list.slice() : [];
  return out.filter(function (x) { return x !== action; });
}

function sanitizeErr(e) {
  if (!e) return null;
  const code = typeof e === 'string' ? e : (e.code || e.reasonCode || 'operation_failed');
  return {
    code: String(code).slice(0, 120),
    sanitizedMessage: typeof e === 'string' ? e.slice(0, 200) : String(e.message || code).slice(0, 200),
    at: new Date().toISOString(),
    attempt: 1
  };
}

function nowDate(clock) {
  const v = typeof clock === 'function' ? clock() : Date.now();
  return v instanceof Date ? new Date(v.getTime()) : new Date(v);
}

function createCoordinator(options) {
  const o = options || {};
  const registry = o.registry;
  const leaseManager = o.leaseManager;
  const secretStore = o.secretStore;
  const legacyReader = o.legacyReader || null;
  // Repair 006 / R6：需要读取 settings_kv:voiceOnlineOperations 与 replaceRecovery 联合判据。
  const store = o.store || null;
  const clock = typeof o.now === 'function' ? o.now : function () { return Date.now(); };

  // Shared Legacy Lock manager injected by Service. The coordinator owns the
  // full migration execution window (including validation, secret write,
  // read-back verification, activation, binding and compensation); callers
  // must not wrap coordinator legacy reads with a second acquire of the same
  // non-reentrant key. Only legacy reads/mutations use this lock; Managed
  // Credential lifecycle operations continue to use the operation lock.
  const legacyLockTimeoutMs = typeof o.legacyLockTimeoutMs === 'number' && o.legacyLockTimeoutMs > 0
    ? o.legacyLockTimeoutMs
    : undefined;
  const legacyLockManager = o.legacyLockManager && typeof o.legacyLockManager.acquire === 'function'
    ? o.legacyLockManager
    : createLegacyLockManager({
      timeoutMs: legacyLockTimeoutMs,
      audit: typeof o.legacyAudit === 'function' ? o.legacyAudit : null,
      now: clock
    });

  function legacyLockKeyForSource(sourceKind, sourceProviderId) {
    if (sourceKind === 'llm-api-key') return 'llm-api-key';
    if (sourceKind === 'voice-legacy') {
      const pid = sourceProviderId === undefined || sourceProviderId === null ? '' : String(sourceProviderId);
      return pid ? 'voice:' + pid : null;
    }
    return null;
  }

  function isAbortSignalLike(signal) {
    return !!(signal && typeof signal === 'object' &&
      typeof signal.aborted === 'boolean' &&
      typeof signal.addEventListener === 'function');
  }

  async function runWithLegacyLock(key, signalMaybe, fn) {
    if (!key) return fn();
    const signal = isAbortSignalLike(signalMaybe) ? signalMaybe : null;
    const acquireOpts = {};
    if (legacyLockTimeoutMs !== undefined) acquireOpts.timeoutMs = legacyLockTimeoutMs;
    if (signal) acquireOpts.signal = signal;
    let lock = null;
    try {
      lock = await legacyLockManager.acquire(key, acquireOpts);
    } catch (_e) {
      lock = null;
    }
    if (!lock || !lock.ok) {
      return publicError((lock && lock.reasonCode) || 'legacy_lock_unavailable');
    }
    try {
      return await fn();
    } finally {
      try { await lock.release(); } catch (_e) { /* release must not mask operation result */ }
    }
  }

  function isoNow() {
    return nowDate(clock).toISOString();
  }

  function publicError(code, extra) {
    return Object.assign({ ok: false, reasonCode: code, errorCode: code }, extra || {});
  }

  function opConflict() {
    return publicError('operation_conflict');
  }

  function getCredential(id) {
    return registry.getCredential(id);
  }

  const SCOPE_ALLOWED_KEYS = ['region', 'workspaceId', 'accountType', 'resourceId', 'productScope', 'apiProducts'];
  const ACCOUNT_TYPES = ['payg', 'subscription', 'enterprise', 'unknown'];

  function hasOwn(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function validateScopeShape(input, opts) {
    const o = opts || {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, code: 'invalid_scope' };
    for (const k of Object.keys(input)) {
      if (SCOPE_ALLOWED_KEYS.indexOf(k) < 0) return { ok: false, code: 'invalid_scope' };
      if (o.disallowProducts && (k === 'productScope' || k === 'apiProducts')) return { ok: false, code: 'invalid_scope' };
    }
    if (hasOwn(input, 'region')) {
      if (typeof input.region !== 'string' || !input.region.trim()) return { ok: false, code: 'invalid_scope' };
    }
    if (hasOwn(input, 'workspaceId')) {
      if (input.workspaceId !== null && typeof input.workspaceId !== 'string') return { ok: false, code: 'invalid_scope' };
    }
    if (hasOwn(input, 'accountType')) {
      if (typeof input.accountType !== 'string' || ACCOUNT_TYPES.indexOf(input.accountType) < 0) return { ok: false, code: 'invalid_scope' };
    }
    if (hasOwn(input, 'resourceId')) {
      if (input.resourceId !== null && (typeof input.resourceId !== 'string' || !input.resourceId.trim())) return { ok: false, code: 'invalid_scope' };
    }
    for (const key of ['productScope', 'apiProducts']) {
      if (!hasOwn(input, key)) continue;
      if (!Array.isArray(input[key])) return { ok: false, code: 'invalid_scope' };
      for (const x of input[key]) {
        if (typeof x !== 'string' || !x.trim()) return { ok: false, code: 'invalid_scope' };
      }
    }
    if (hasOwn(input, 'productScope') && hasOwn(input, 'apiProducts')) {
      const n = normalizeScope({ productScope: input.productScope, apiProducts: input.apiProducts });
      if (JSON.stringify(n.productScope) !== JSON.stringify(n.apiProducts)) return { ok: false, code: 'invalid_scope' };
    }
    return { ok: true };
  }

  function scopeProducts(scope) {
    const s = normalizeScope(scope || {});
    return s.apiProducts.length ? s.apiProducts : s.productScope;
  }

  function validateProductsKnown(issuer, products) {
    const known = catalog.listApiProductsForIssuer(issuer);
    for (const product of products || []) {
      if (known.indexOf(product) < 0) return false;
    }
    return true;
  }

  function scopeFingerprintValid(cred) {
    if (!cred) return false;
    try {
      return cred.scopeFingerprint === computeScopeFingerprint(cred.issuer, cred.scope || {}, cred.authScheme || null);
    } catch (_e) {
      return false;
    }
  }

  function explicitConfirmedProductList(raw) {
    if (Array.isArray(raw)) {
      if (!raw.length) return null;
      const out = [];
      for (const x of raw) {
        if (typeof x !== 'string' || !x.trim()) return null;
        const t = x.trim();
        if (out.indexOf(t) < 0) out.push(t);
      }
      return out;
    }
    if (raw && typeof raw === 'object') {
      const hasA = hasOwn(raw, 'apiProducts');
      const hasB = hasOwn(raw, 'productScope');
      const a = hasA ? raw.apiProducts : null;
      const b = hasB ? raw.productScope : null;
      if (hasA && !Array.isArray(a)) return null;
      if (hasB && !Array.isArray(b)) return null;
      if (!hasA && !hasB) return null;
      const listA = a === null ? null : explicitConfirmedProductList(a);
      const listB = b === null ? null : explicitConfirmedProductList(b);
      if (listA === null && listB === null) return null;
      if (listA !== null && listB !== null) {
        if (listA.length !== listB.length) return null;
        for (const x of listA) if (listB.indexOf(x) < 0) return null;
        return listA;
      }
      return listA !== null ? listA : listB;
    }
    return null;
  }

  function collectOtherBindings(credentialId, excludeCapabilityId) {
    return registry.listBindings({ credentialId: credentialId })
      .filter(function (b) { return b.capabilityId !== excludeCapabilityId; })
      .map(function (b) {
        const cap = catalog.getCapability(b.capabilityId);
        if (!cap) return { capabilityId: b.capabilityId, issuer: b.credentialRef.issuer, apiProduct: null, reusable: false };
        return { capabilityId: cap.capabilityId, issuer: cap.issuer, apiProduct: cap.apiProduct, reusable: cap.reusable === true };
      });
  }

  function evaluationContext(capability, scope) {
    const ctx = {};
    const region = scope && typeof scope.region === 'string' && scope.region ? scope.region : '';
    if (region) ctx.region = region;
    if (scope && scope.workspaceId !== undefined) ctx.workspaceId = scope.workspaceId;
    if (scope && scope.resourceId) ctx.resourceId = scope.resourceId;
    const profile = capability && capability.endpointProfile;
    // Region-mapped endpoint profiles must be evaluated against the host for
    // the credential's own region, otherwise alternate hosts (e.g. US West /
    // North China) would always be compared with the primary host.
    if (region && profile && profile.hostByRegion && typeof profile.hostByRegion === 'object' &&
        typeof profile.hostByRegion[region] === 'string' && profile.hostByRegion[region]) {
      ctx.endpointHost = String(profile.hostByRegion[region]).toLowerCase();
      return ctx;
    }
    const hosts = capability && capability.requirements && capability.requirements.endpointHosts;
    if (Array.isArray(hosts) && hosts.length) ctx.endpointHost = String(hosts[0]);
    return ctx;
  }

  function validateCredentialForCapability(capability, cred, credentialRef, otherBindings) {
    if (!scopeFingerprintValid(cred)) {
      return {
        ok: false,
        reasonCode: 'scope_mismatch',
        message: '凭据作用域指纹不一致',
        dimension: { capability: capability ? capability.implementationStatus : 'unknown', credential: cred ? cred.status : 'unknown', scope: 'mismatch' },
        scopeDetail: { field: 'scope_fingerprint', expected: 'matching fingerprint', actual: cred && cred.scopeFingerprint ? cred.scopeFingerprint : null }
      };
    }
    const scope = normalizeScope(cred.scope || {});
    if (JSON.stringify(scope.productScope) !== JSON.stringify(scope.apiProducts)) {
      return {
        ok: false,
        reasonCode: 'invalid_scope',
        message: '凭据作用域的产品字段不一致',
        dimension: { scope: 'mismatch' },
        scopeDetail: { field: 'product_scope', expected: scope.apiProducts, actual: scope.productScope }
      };
    }
    if (!validateProductsKnown(cred.issuer, scope.apiProducts)) {
      return { ok: false, reasonCode: 'invalid_product_scope', message: '凭据作用域包含未知 API 产品', dimension: { scope: 'mismatch' }, scopeDetail: { field: 'api_product', expected: catalog.listApiProductsForIssuer(cred.issuer), actual: scope.apiProducts } };
    }
    return evaluatePolicy({
      capability: capability,
      credential: cred,
      credentialRef: credentialRef,
      context: evaluationContext(capability, scope),
      otherBindings: otherBindings || []
    });
  }

  function policyError(policy) {
    return publicError(policy.reasonCode || 'scope_mismatch', {
      message: policy.message || policy.reasonCode || 'scope_mismatch',
      scopeDetail: policy.scopeDetail || null,
      dimension: policy.dimension || null
    });
  }

  // Explicit capability identity fields from secure inputs / bind calls must
  // agree with the authoritative catalog entry. Missing fields remain allowed
  // for backward compatibility, but any supplied value must match exactly.
  function validateExplicitCapabilityFields(inp, capability, opts) {
    const input = inp || {};
    const o = opts || {};
    if (input.issuer !== undefined && input.issuer !== null && String(input.issuer) !== capability.issuer) {
      return publicError('issuer_mismatch', {
        message: '显式 issuer 与能力不一致',
        scopeDetail: { field: 'issuer', expected: capability.issuer, actual: String(input.issuer) }
      });
    }
    if (input.apiProduct !== undefined && input.apiProduct !== null && String(input.apiProduct) !== capability.apiProduct) {
      return publicError('scope_mismatch', {
        message: '显式 API 产品与能力不一致',
        scopeDetail: { field: 'api_product', expected: capability.apiProduct, actual: String(input.apiProduct) }
      });
    }
    if (input.authScheme !== undefined && input.authScheme !== null && String(input.authScheme).trim() !== (capability.authScheme || '')) {
      return publicError('auth_scheme_mismatch', {
        message: '显式认证方式与能力声明不一致',
        scopeDetail: { field: 'auth_scheme', expected: capability.authScheme || null, actual: String(input.authScheme) }
      });
    }
    if (input.providerId !== undefined && input.providerId !== null && String(input.providerId) !== capability.providerId) {
      return publicError('provider_capability_mismatch', {
        message: 'Provider 与能力不匹配',
        scopeDetail: { field: 'provider', expected: capability.providerId, actual: String(input.providerId) }
      });
    }
    if (input.consumerId !== undefined && input.consumerId !== null && String(input.consumerId) !== capability.consumerId) {
      return publicError('consumer_capability_mismatch', {
        message: '消费者与能力不匹配',
        scopeDetail: { field: 'consumer', expected: capability.consumerId, actual: String(input.consumerId) }
      });
    }
    if (input.scope !== undefined && input.scope !== null && o.compareScopeTo) {
      const shape = validateScopeShape(input.scope, { disallowProducts: true });
      if (!shape.ok) return publicError(shape.code || 'invalid_scope');
      const provided = normalizeScope(input.scope);
      const expected = normalizeScope(o.compareScopeTo);
      const fields = ['region', 'workspaceId', 'accountType', 'resourceId'];
      for (const field of fields) {
        if (!hasOwn(input.scope, field)) continue;
        if (JSON.stringify(provided[field]) !== JSON.stringify(expected[field])) {
          return publicError('scope_mismatch', {
            message: '显式作用域与凭据作用域不一致',
            scopeDetail: { field: field, expected: expected[field], actual: provided[field] }
          });
        }
      }
    }
    return null;
  }

  function cleanMeta(cred) {
    if (!cred) return null;
    return {
      credentialId: cred.credentialId,
      issuer: cred.issuer,
      label: cred.label || '',
      status: cred.status,
      credentialVersion: cred.credentialVersion,
      activeSecretVersion: cred.activeSecretVersion,
      scope: cred.scope,
      authScheme: cred.authScheme || null,
      scopeRevision: cred.scopeRevision,
      scopeFingerprint: cred.scopeFingerprint,
      legacyOrigin: cred.legacyOrigin,
      createdAt: cred.createdAt,
      updatedAt: cred.updatedAt,
      rotatedAt: cred.rotatedAt,
      revokedAt: cred.revokedAt,
      deletedAt: cred.deletedAt
    };
  }

  function opSummary(op) {
    if (!op) return null;
    return {
      operationId: op.operationId,
      kind: op.kind,
      credentialId: op.credentialId,
      phase: op.phase,
      status: op.status,
      targetCredentialVersion: op.targetCredentialVersion,
      completedActions: (op.completedActions || []).slice(),
      pendingActions: (op.pendingActions || []).slice(),
      lastError: op.lastError || null,
      createdAt: op.createdAt,
      updatedAt: op.updatedAt,
      completedAt: op.completedAt || null
    };
  }

  // ---------- operation helpers ----------

  function operationResult(op, extra) {
    const out = { ok: true, operation: opSummary(op) };
    return Object.assign(out, extra || {});
  }

  function opIdExists(opId) {
    if (!opId) return false;
    return !!registry.getOperation(opId);
  }

  function assertNoActiveOperationInTx(tx, credentialId) {
    const row = tx.get(
      "SELECT operation_id FROM ai_credential_operations WHERE credential_id = ? AND status IN ('in_progress','pending') LIMIT 1",
      [credentialId]
    );
    return row || null;
  }

  function writeAcquireLock(tx, cred, kind, opId) {
    // CAS-like conditional update; returns true only when we now own the lock.
    const credentialId = cred && (cred.credential_id || cred.credentialId);
    const res = tx.run(
      "UPDATE ai_credentials SET operation_lock = ?, operation_op_id = ?, updated_at = ? WHERE credential_id = ? AND (operation_lock IS NULL OR operation_op_id = ?)",
      [kind, opId, tx.now, credentialId, opId]
    );
    return Number(res && res.changes) === 1;
  }

  function releaseLockInTx(tx, credentialId, opId) {
    tx.run(
      'UPDATE ai_credentials SET operation_lock = NULL, operation_op_id = NULL, updated_at = ? WHERE credential_id = ? AND operation_op_id = ?',
      [tx.now, credentialId, opId]
    );
  }

  // ---------- bind/unbind ----------

  function bind(input) {
    const inp = input || {};
    const capability = catalog.getCapability(inp.capabilityId);
    if (!capability) return publicError('capability_not_found');
    if (!catalog.isResolverSupported(capability)) return publicError('capability_not_pilot');
    let ref = inp.credentialRef;
    if (inp.credentialId !== undefined && inp.credentialId !== null) {
      if (ref !== undefined && ref !== null && (typeof ref !== 'object' || Array.isArray(ref))) return publicError('invalid_credential_ref');
      if (ref && ref.credentialId !== undefined && ref.credentialId !== null && String(ref.credentialId) !== String(inp.credentialId)) {
        return publicError('invalid_credential_ref');
      }
      const nextIssuer = (ref && ref.issuer !== undefined && ref.issuer !== null)
        ? ref.issuer
        : (inp.issuer !== undefined && inp.issuer !== null ? inp.issuer : capability.issuer);
      ref = { credentialId: String(inp.credentialId), issuer: nextIssuer };
    }
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return publicError('invalid_credential_ref');
    if (!ref.credentialId || !ref.issuer) return publicError('invalid_credential_ref');
    if (ref.issuer !== capability.issuer) return publicError('issuer_mismatch');
    const cred = registry.getCredential(ref.credentialId);
    if (!cred) return publicError('credential_not_found');
    if (cred.issuer !== capability.issuer) return publicError('issuer_mismatch');
    if (cred.status !== 'active') return publicError('credential_' + cred.status);
    const explicit = validateExplicitCapabilityFields(inp, capability, { compareScopeTo: cred.scope });
    if (explicit) return explicit;
    const consumerId = inp.consumerId ? String(inp.consumerId) : capability.consumerId;
    if (consumerId !== capability.consumerId) return publicError('consumer_capability_mismatch');

    const otherBindings = collectOtherBindings(cred.credentialId, capability.capabilityId);
    for (const ob of otherBindings) {
      if (ob.issuer && String(ob.issuer) !== capability.issuer) return publicError('issuer_mismatch');
    }
    if (otherBindings.length) {
      // Cross-capability reuse is never implied by issuer/provider name. The
      // user must explicitly confirm every product involved in the shared use.
      const confirmed = explicitConfirmedProductList(inp.productScopeConfirm);
      const requiredProducts = [capability.apiProduct];
      for (const ob of otherBindings) {
        if (ob.apiProduct && requiredProducts.indexOf(ob.apiProduct) < 0) requiredProducts.push(ob.apiProduct);
      }
      if (!confirmed) return publicError('product_scope_unconfirmed');
      for (const prod of requiredProducts) {
        if (confirmed.indexOf(prod) < 0) return publicError('product_scope_unconfirmed');
      }
    }
    const policy = validateCredentialForCapability(capability, cred, ref, otherBindings);
    if (!policy.ok) return policyError(policy);
    const boundScopeJson = JSON.stringify(normalizeScope(cred.scope || {}));

    try {
      registry.tx(function (tx) {
        const active = assertNoActiveOperationInTx(tx, cred.credentialId);
        if (active && (active.kind === 'delete' || active.kind === 'revoke')) {
          throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        }
        tx.run(
          `INSERT INTO ai_credential_bindings
             (consumer_id, capability_id, provider_id, credential_id, issuer, bound_scope_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(consumer_id, capability_id) DO UPDATE SET
             provider_id = excluded.provider_id, credential_id = excluded.credential_id,
             issuer = excluded.issuer, bound_scope_json = excluded.bound_scope_json, updated_at = excluded.updated_at`,
          [consumerId, capability.capabilityId, capability.providerId, cred.credentialId, cred.issuer, boundScopeJson, tx.now, tx.now]
        );
      });
    } catch (e) {
      return publicError(e && e.aiCode ? e.aiCode : 'coordination_unavailable');
    }
    const binding = registry.getBinding(consumerId, capability.capabilityId);
    return {
      ok: true,
      bindingSummary: { consumerId: consumerId, capabilityId: capability.capabilityId, providerId: capability.providerId, credentialRef: binding.credentialRef },
      verificationState: 'unverified'
    };
  }

  function unbind(input) {
    const inp = input || {};
    const capabilityId = inp.capabilityId ? String(inp.capabilityId) : '';
    const consumerId = inp.consumerId ? String(inp.consumerId) : '';
    if (!capabilityId || !consumerId) return publicError('invalid_request');
    try {
      let removed = 0;
      registry.tx(function (tx) {
        const res = tx.run('DELETE FROM ai_credential_bindings WHERE consumer_id = ? AND capability_id = ?', [consumerId, capabilityId]);
        removed = Number(res && res.changes) || 0;
      });
      return { ok: true, removed: removed, remainingUsedBy: remainingRefsForConsumer(consumerId, capabilityId) };
    } catch (_e) {
      return publicError('coordination_unavailable');
    }
  }

  function remainingRefsForConsumer(consumerId, capabilityId) {
    const rows = registry.listBindings();
    return rows.filter(function (b) { return !(b.consumerId === consumerId && b.capabilityId === capabilityId); }).length;
  }

  // ---------- impact ----------

  function impact(credentialId, action) {
    const cred = registry.getCredential(credentialId);
    if (!cred) return publicError('credential_not_found');
    const bindings = registry.listBindings({ credentialId: cred.credentialId });
    const consumers = bindings.map(function (b) {
      const cap = catalog.getCapability(b.capabilityId);
      return {
        consumerId: b.consumerId,
        capabilityId: b.capabilityId,
        providerId: b.providerId,
        label: cap ? (cap.providerId + ' · ' + cap.surface) : b.capabilityId
      };
    });
    const txNow = isoNow();
    const leases = leaseManager.listValidLeases(cred.credentialId, txNow);
    const versions = [];
    for (let v = 1; v <= Math.max(1, cred.credentialVersion); v++) versions.push(v);
    return {
      ok: true,
      credentialId: cred.credentialId,
      action: action || null,
      status: cred.status,
      consumers: consumers,
      count: consumers.length,
      validLeaseCount: leases.length,
      versions: versions,
      legacySlotRetained: true
    };
  }

  // ---------- scope updates ----------

  function updateScope(input) {
    const inp = input || {};
    const cred = registry.getCredential(inp.credentialId);
    if (!cred) return publicError('credential_not_found');
    if (!inp.scope || typeof inp.scope !== 'object' || Array.isArray(inp.scope)) return publicError('invalid_scope');
    if (cred.status === 'deleting' || cred.status === 'delete_pending' || cred.status === 'deleted') return publicError('credential_' + cred.status);
    const shape = validateScopeShape(inp.scope);
    if (!shape.ok) return publicError(shape.code || 'invalid_scope');
    if (!scopeFingerprintValid(cred)) {
      return publicError('scope_mismatch', {
        message: '凭据当前作用域指纹不一致',
        scopeDetail: { field: 'scope_fingerprint', expected: 'matching fingerprint', actual: cred.scopeFingerprint || null }
      });
    }
    const merged = normalizeScope(Object.assign({}, cred.scope, inp.scope));
    if (JSON.stringify(merged.productScope) !== JSON.stringify(merged.apiProducts)) {
      return publicError('invalid_scope', {
        message: '作用域的产品字段必须一致',
        scopeDetail: { field: 'product_scope', expected: merged.apiProducts, actual: merged.productScope }
      });
    }
    const products = merged.apiProducts;
    if (!products.length) {
      return publicError('scope_mismatch', {
        message: '凭据作用域必须包含至少一个 API 产品',
        scopeDetail: { field: 'api_product', expected: catalog.listApiProductsForIssuer(cred.issuer), actual: [] }
      });
    }
    if (!validateProductsKnown(cred.issuer, products)) {
      return publicError('invalid_product_scope', {
        message: '凭据作用域包含未知 API 产品',
        scopeDetail: { field: 'api_product', expected: catalog.listApiProductsForIssuer(cred.issuer), actual: products }
      });
    }
    const existingProducts = scopeProducts(cred.scope);
    const addedProducts = products.filter(function (x) { return existingProducts.indexOf(x) < 0; });
    if (addedProducts.length) {
      const confirmed = explicitConfirmedProductList(inp.productScopeConfirm);
      if (!confirmed || addedProducts.some(function (x) { return confirmed.indexOf(x) < 0; })) {
        return publicError('product_scope_unconfirmed', {
          message: '新增产品范围需要用户明确确认',
          scopeDetail: { field: 'api_product', expected: addedProducts, actual: confirmed || [] }
        });
      }
    }
    const nextFingerprint = computeScopeFingerprint(cred.issuer, merged, cred.authScheme || null);
    const fingerprintChanged = nextFingerprint !== cred.scopeFingerprint;
    const opId = inp.opId || null;
    if (opId && opIdExists(opId)) {
      const existing = registry.getOperation(opId);
      return operationResult(existing, { scopeRevision: cred.scopeRevision, alreadyProcessed: true });
    }

    // Re-check every existing binding against the merged scope (including
    // cross-capability reusable / issuer / product coverage constraints).
    const existingBindings = registry.listBindings({ credentialId: cred.credentialId });
    const pseudoCred = Object.assign({}, cred, { scope: merged, scopeFingerprint: nextFingerprint });
    for (const binding of existingBindings) {
      const cap = catalog.getCapability(binding.capabilityId);
      if (!cap) {
        return publicError('scope_mismatch', {
          message: '现有绑定指向未知能力',
          scopeDetail: { field: 'capability', expected: binding.capabilityId, actual: null }
        });
      }
      const others = existingBindings
        .filter(function (b) { return b.capabilityId !== binding.capabilityId; })
        .map(function (b) {
          const otherCap = catalog.getCapability(b.capabilityId);
          if (!otherCap) return { capabilityId: b.capabilityId, issuer: b.credentialRef.issuer, apiProduct: null, reusable: false };
          return { capabilityId: otherCap.capabilityId, issuer: otherCap.issuer, apiProduct: otherCap.apiProduct, reusable: otherCap.reusable === true };
        });
      const policy = validateCredentialForCapability(cap, pseudoCred, binding.credentialRef, others);
      if (!policy.ok) return policyError(policy);
    }

    try {
      const result = registry.tx(function (tx) {
        const active = assertNoActiveOperationInTx(tx, cred.credentialId);
        if (active) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        const cur = tx.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [cred.credentialId]);
        if (!cur) throw Object.assign(new Error('credential_not_found'), { aiCode: 'credential_not_found' });
        if (cur.operation_lock) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        if (cur.scope_fingerprint !== cred.scopeFingerprint) {
          throw Object.assign(new Error('scope_mismatch'), { aiCode: 'scope_mismatch' });
        }
        const nextRevision = Number(cur.scope_revision || 0) + (fingerprintChanged ? 1 : 0);
        let invalidatedCount = 0;
        if (fingerprintChanged) {
          const invRes = tx.run(
            'UPDATE ai_credential_verifications SET invalidated_at = ?, invalidated_reason = ? WHERE credential_id = ? AND invalidated_at IS NULL',
            [tx.now, 'scope_changed', cred.credentialId]
          );
          invalidatedCount = Number(invRes && invRes.changes) || 0;
        }
        tx.run(
          'UPDATE ai_credentials SET scope_json = ?, scope_fingerprint = ?, scope_revision = ?, updated_at = ? WHERE credential_id = ?',
          [JSON.stringify(merged), nextFingerprint, nextRevision, tx.now, cred.credentialId]
        );
        if (fingerprintChanged) {
          tx.run(
            'UPDATE ai_credential_bindings SET bound_scope_json = ?, updated_at = ? WHERE credential_id = ? AND issuer = ?',
            [JSON.stringify(merged), tx.now, cred.credentialId, cred.issuer]
          );
        }
        return {
          ok: true,
          credentialId: cred.credentialId,
          scope: merged,
          scopeRevision: nextRevision,
          scopeFingerprint: nextFingerprint,
          invalidatedVerificationCount: invalidatedCount
        };
      });
      return result;
    } catch (e) {
      return publicError(e && e.aiCode ? e.aiCode : 'coordination_unavailable');
    }
  }

  // ---------- explicit auth scheme update ----------

  function updateAuthScheme(input) {
    const inp = input || {};
    const cred = registry.getCredential(inp.credentialId);
    if (!cred) return publicError('credential_not_found');
    if (cred.status === 'deleting' || cred.status === 'delete_pending' || cred.status === 'deleted') {
      return publicError('credential_' + cred.status);
    }
    const raw = inp.authScheme;
    if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) {
      return publicError('auth_scheme_missing', {
        message: '必须明确提供认证方案',
        scopeDetail: { field: 'auth_scheme', expected: SUPPORTED_AUTH_SCHEMES.slice(), actual: raw === undefined ? null : raw }
      });
    }
    if (typeof raw !== 'string') {
      return publicError('auth_scheme_unsupported', {
        message: '认证方案类型无效',
        scopeDetail: { field: 'auth_scheme', expected: SUPPORTED_AUTH_SCHEMES.slice(), actual: typeof raw }
      });
    }
    const nextScheme = raw.trim();
    if (SUPPORTED_AUTH_SCHEMES.indexOf(nextScheme) < 0) {
      return publicError('auth_scheme_unsupported', {
        message: '认证方案不受支持',
        scopeDetail: { field: 'auth_scheme', expected: SUPPORTED_AUTH_SCHEMES.slice(), actual: nextScheme }
      });
    }
    if (!scopeFingerprintValid(cred)) {
      return publicError('scope_mismatch', {
        message: '凭据当前作用域指纹不一致',
        scopeDetail: { field: 'scope_fingerprint', expected: 'matching fingerprint', actual: cred.scopeFingerprint || null }
      });
    }
    const nextFingerprint = computeScopeFingerprint(cred.issuer, cred.scope || {}, nextScheme);
    const schemeChanged = (cred.authScheme || null) !== nextScheme;
    const fingerprintChanged = nextFingerprint !== cred.scopeFingerprint;
    if (!schemeChanged && !fingerprintChanged) {
      return {
        ok: true,
        credentialId: cred.credentialId,
        authScheme: nextScheme,
        scopeRevision: cred.scopeRevision,
        scopeFingerprint: cred.scopeFingerprint,
        invalidatedVerificationCount: 0,
        alreadyUpdated: true
      };
    }

    const existingBindings = registry.listBindings({ credentialId: cred.credentialId });
    const pseudoCred = Object.assign({}, cred, { authScheme: nextScheme, scopeFingerprint: nextFingerprint });
    for (const binding of existingBindings) {
      const cap = catalog.getCapability(binding.capabilityId);
      if (!cap) {
        return publicError('scope_mismatch', {
          message: '现有绑定指向未知能力',
          scopeDetail: { field: 'capability', expected: binding.capabilityId, actual: null }
        });
      }
      const others = existingBindings
        .filter(function (b) { return b.capabilityId !== binding.capabilityId; })
        .map(function (b) {
          const otherCap = catalog.getCapability(b.capabilityId);
          if (!otherCap) return { capabilityId: b.capabilityId, issuer: b.credentialRef.issuer, apiProduct: null, reusable: false };
          return { capabilityId: otherCap.capabilityId, issuer: otherCap.issuer, apiProduct: otherCap.apiProduct, reusable: otherCap.reusable === true };
        });
      const policy = validateCredentialForCapability(cap, pseudoCred, binding.credentialRef, others);
      if (!policy.ok) return policyError(policy);
    }

    try {
      const result = registry.tx(function (tx) {
        const active = assertNoActiveOperationInTx(tx, cred.credentialId);
        if (active) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        const cur = tx.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [cred.credentialId]);
        if (!cur) throw Object.assign(new Error('credential_not_found'), { aiCode: 'credential_not_found' });
        if (cur.operation_lock) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        if (cur.scope_fingerprint !== cred.scopeFingerprint || (cur.auth_scheme || null) !== (cred.authScheme || null)) {
          throw Object.assign(new Error('scope_mismatch'), { aiCode: 'scope_mismatch' });
        }
        const curRev = Number(cur.scope_revision || 0);
        const nextRevision = curRev + 1;
        const invRes = tx.run(
          'UPDATE ai_credential_verifications SET invalidated_at = ?, invalidated_reason = ? WHERE credential_id = ? AND invalidated_at IS NULL',
          [tx.now, 'auth_scheme_changed', cred.credentialId]
        );
        const invalidatedCount = Number(invRes && invRes.changes) || 0;
        tx.run(
          'UPDATE ai_credentials SET auth_scheme = ?, scope_fingerprint = ?, scope_revision = ?, updated_at = ? WHERE credential_id = ?',
          [nextScheme, nextFingerprint, nextRevision, tx.now, cred.credentialId]
        );
        return {
          ok: true,
          credentialId: cred.credentialId,
          authScheme: nextScheme,
          scopeRevision: nextRevision,
          scopeFingerprint: nextFingerprint,
          invalidatedVerificationCount: invalidatedCount
        };
      });
      return result;
    } catch (e) {
      return publicError(e && e.aiCode ? e.aiCode : 'coordination_unavailable');
    }
  }

  // ---------- explicit adoption (migration) ----------

  function resolveConfirmedProducts(productScopeConfirm, capability) {
    const capProduct = capability && capability.apiProduct;
    if (!capProduct) return null;
    if (productScopeConfirm === true) return [capProduct];
    let rawList = null;
    if (Array.isArray(productScopeConfirm)) {
      rawList = productScopeConfirm;
    } else if (productScopeConfirm && typeof productScopeConfirm === 'object') {
      const hasA = hasOwn(productScopeConfirm, 'apiProducts');
      const hasB = hasOwn(productScopeConfirm, 'productScope');
      if (!hasA && !hasB) return null;
      if (hasA && !Array.isArray(productScopeConfirm.apiProducts)) return null;
      if (hasB && !Array.isArray(productScopeConfirm.productScope)) return null;
      const listA = hasA ? productScopeConfirm.apiProducts : null;
      const listB = hasB ? productScopeConfirm.productScope : null;
      const listA2 = listA === null ? null : explicitConfirmedProductList(listA);
      const listB2 = listB === null ? null : explicitConfirmedProductList(listB);
      if (listA2 === null && listB2 === null) return null;
      if (listA2 !== null && listB2 !== null) {
        if (listA2.length !== listB2.length || listA2.some(function (x) { return listB2.indexOf(x) < 0; })) return null;
        rawList = listA2;
      } else {
        rawList = listA2 !== null ? listA2 : listB2;
      }
      const uniqObj = Array.from(new Set(rawList));
      return uniqObj.indexOf(capProduct) >= 0 ? uniqObj : null;
    }
    if (!rawList || !rawList.length) return null;
    const out = [];
    for (const x of rawList) {
      if (typeof x !== 'string' || !x.trim()) return null;
      const t = x.trim();
      if (out.indexOf(t) < 0) out.push(t);
    }
    return out.indexOf(capProduct) >= 0 ? out : null;
  }

  // Shared authoritative security gate (pending-match module): migration
  // source whitelist, capability/consumer ownership, persisted confirmation.
  // Never duplicated locally so every entry point applies the same rules.
  function authorizeOperationSecurity(op, credential, allowLockFallback) {
    const gate = analyzeOperationSecurity(op, credential, catalog);
    if (gate.kind === 'migration' && !gate.sourceKindValid) {
      return { ok: false, reasonCode: 'invalid_source_kind', gate: gate };
    }
    if (gate.reasonCode === 'operation_ownership_unavailable' && allowLockFallback && lockAuthorizesNonMigration(op, credential)) {
      return { ok: true, gate: gate, lockAuthorized: true };
    }
    if (gate.blocked) {
      return { ok: false, reasonCode: gate.reasonCode || 'not_recoverable', gate: gate };
    }
    return { ok: true, gate: gate, lockAuthorized: false };
  }

  // A non-migration operation lock row written by the coordinator itself is
  // authoritative ownership evidence for crash recovery when a snapshot has no
  // bindings (e.g. deleting an unbound credential). Migrations never use this
  // fallback and it is never used for pending summaries or startup matching.
  function lockAuthorizesNonMigration(op, credential) {
    if (!op || !credential) return false;
    const kind = String(op.kind || '');
    if (kind !== 'delete' && kind !== 'revoke' && kind !== 'rotate') return false;
    if (credential.operationLock !== kind) return false;
    if (credential.operationOpId !== op.operationId) return false;
    const status = String(credential.status || '');
    if (kind === 'delete') return status === 'deleting' || status === 'delete_pending';
    if (kind === 'revoke') return status === 'revoking' || status === 'revoked';
    if (kind === 'rotate') return status === 'active';
    return false;
  }

  function findCompletedMigration(sourceKind, sourceProviderId, targetCapabilityId) {
    const ops = registry.all("SELECT * FROM ai_credential_operations WHERE kind = 'migration' AND status = 'completed' ORDER BY created_at DESC");
    for (const raw of ops) {
      let snap = {};
      try { snap = JSON.parse(raw.operation_snapshot || '{}'); } catch (_e) { snap = {}; }
      if (snap.sourceKind === sourceKind &&
          (snap.sourceProviderId || null) === (sourceProviderId || null) &&
          snap.targetCapabilityId === targetCapabilityId) {
        const cred = registry.getCredential(raw.credential_id);
        if (cred && cred.status !== 'deleted' && cred.status !== 'revoked' &&
            cred.status !== 'revoking' && cred.status !== 'deleting' && cred.status !== 'delete_pending') {
          return { op: registry.getOperation(raw.operation_id), credential: cred };
        }
      }
    }
    return null;
  }

  async function readLegacySecret(sourceKind, sourceProviderId) {
    if (!legacyReader) return { ok: false, reason: 'legacy_reader_unavailable' };
    try {
      if (sourceKind === 'llm-api-key') {
        const v = await legacyReader.readLlmApiKey();
        return v ? { ok: true, value: String(v), account: 'llm-api-key' } : { ok: false, reason: 'legacy_secret_missing' };
      }
      if (sourceKind === 'voice-legacy') {
        if (!sourceProviderId) return { ok: false, reason: 'source_provider_required' };
        const v = await legacyReader.readVoiceKey(sourceProviderId);
        return v ? { ok: true, value: String(v), account: 'voice-cred:' + sourceProviderId + ':api-key' } : { ok: false, reason: 'legacy_secret_missing' };
      }
      return { ok: false, reason: 'invalid_source_kind' };
    } catch (_e) {
      return { ok: false, reason: 'legacy_secret_unavailable' };
    }
  }

  function sourceMatchesTarget(sourceKind, sourceProviderId, capability) {
    if (sourceKind === 'llm-api-key') return true;
    if (sourceKind === 'voice-legacy') {
      if (!sourceProviderId) return false;
      return sourceProviderId === capability.providerId;
    }
    return false;
  }

  async function adoptLegacy(input) {
    const inp = input || {};
    const sourceKind = inp.sourceKind || inp.source || '';
    const sourceProviderId = inp.sourceProviderId ? String(inp.sourceProviderId) : (sourceKind === 'voice-legacy' ? inp.sourceProviderId : null);
    const signalRaw = inp.signal !== undefined ? inp.signal : inp.abortSignal;
    const signal = isAbortSignalLike(signalRaw) ? signalRaw : null;
    const lockKey = legacyLockKeyForSource(sourceKind, sourceProviderId);
    // Acquire before any source/provider validation or legacy read; hold until
    // the migration reaches active+binding or a persisted recoverable state.
    return runWithLegacyLock(lockKey, signal, function () {
      return adoptLegacyLocked(inp, sourceKind, sourceProviderId, signal);
    });
  }

  async function adoptLegacyLocked(inp, sourceKind, sourceProviderId, signal) {
    const targetCapabilityId = inp.targetCapabilityId ? String(inp.targetCapabilityId) : '';
    const capability = catalog.getCapability(targetCapabilityId);
    if (!capability) return publicError('capability_not_found');
    if (!catalog.isResolverSupported(capability)) return publicError('capability_not_pilot');
    if (capability.implementationStatus !== 'implemented') return publicError('capability_' + capability.implementationStatus);
    const explicitFields = validateExplicitCapabilityFields(inp, capability);
    if (explicitFields) return explicitFields;
    if (sourceKind !== 'llm-api-key' && sourceKind !== 'voice-legacy') return publicError('invalid_source_kind');
    if (!sourceMatchesTarget(sourceKind, sourceProviderId, capability)) return publicError('legacy_source_provider_mismatch');
    if (sourceKind === 'llm-api-key' && legacyReader && typeof legacyReader.getLlmProviderId === 'function') {
      let llmProviderId = '';
      try { llmProviderId = String(legacyReader.getLlmProviderId() || ''); } catch (_e) { llmProviderId = ''; }
      const llmIssuer = llmProviderId ? (LLM_PROVIDER_TO_ISSUER[llmProviderId] || '') : '';
      if (!llmIssuer || llmIssuer !== capability.issuer) {
        return publicError('legacy_source_provider_mismatch', { message: '当前 AI 模型供应商与目标能力供应商不一致，不能复用凭据' });
      }
    }
    const confirmedProducts = resolveConfirmedProducts(inp.productScopeConfirm, capability);
    if (!confirmedProducts) return publicError('product_scope_unconfirmed');
    if (!validateProductsKnown(capability.issuer, confirmedProducts)) {
      return publicError('invalid_product_scope', {
        message: '确认的产品范围包含未知 API 产品',
        scopeDetail: { field: 'api_product', expected: catalog.listApiProductsForIssuer(capability.issuer), actual: confirmedProducts }
      });
    }
    const rawScope = inp.scope === undefined || inp.scope === null ? {} : inp.scope;
    const scopeShape = validateScopeShape(rawScope, { disallowProducts: true });
    if (!scopeShape.ok) return publicError(scopeShape.code || 'invalid_scope');
    const adoptScope = normalizeScope({
      region: rawScope.region || (capability.requirements.regions[0] || 'global'),
      workspaceId: rawScope.workspaceId === undefined ? null : rawScope.workspaceId,
      accountType: rawScope.accountType || 'unknown',
      resourceId: rawScope.resourceId === undefined ? null : rawScope.resourceId,
      productScope: confirmedProducts,
      apiProducts: confirmedProducts
    });
    const adoptPrecheckCred = {
      credentialId: 'precheck',
      issuer: capability.issuer,
      status: 'active',
      scope: adoptScope,
      authScheme: capability.authScheme || null,
      scopeFingerprint: computeScopeFingerprint(capability.issuer, adoptScope, capability.authScheme || null)
    };
    const adoptPolicy = validateCredentialForCapability(capability, adoptPrecheckCred, { credentialId: 'precheck', issuer: capability.issuer }, []);
    if (!adoptPolicy.ok) return policyError(adoptPolicy);

    if (inp.opId && opIdExists(inp.opId)) {
      const existingOp = registry.getOperation(inp.opId);
      const cred = registry.getCredential(existingOp.credentialId);
      return operationResult(existingOp, { credentialId: existingOp.credentialId, credential: cleanMeta(cred), alreadyProcessed: true });
    }

    const prev = findCompletedMigration(sourceKind, sourceProviderId, targetCapabilityId);
    if (prev) {
      if (inp.syncSecretIfChanged === true && prev.credential.status === 'active') {
        // Controlled re-sync: re-read the legacy slot in the main process and
        // rotate the Registry secret only when the stored value differs. Never
        // returns or logs plaintext; the legacy slot stays untouched.
        if (signal && signal.aborted) return publicError('legacy_lock_aborted');
        const latestLegacy = await readLegacySecret(sourceKind, sourceProviderId);
        if (signal && signal.aborted) return publicError('legacy_lock_aborted');
        if (!latestLegacy.ok) return publicError(latestLegacy.reason || 'legacy_secret_missing');
        let currentValue = null;
        try {
          const activeRead = await secretStore.readSecret(prev.credential.credentialId, prev.credential.activeSecretVersion);
          if (activeRead && activeRead.ok && typeof activeRead.value === 'string') currentValue = activeRead.value;
        } catch (_e) { currentValue = null; }
        if (currentValue === latestLegacy.value) {
          return {
            ok: true,
            alreadyMigrated: true,
            secretSynced: false,
            credentialId: prev.credential.credentialId,
            credential: cleanMeta(prev.credential),
            operation: opSummary(prev.op),
            legacyRetained: true
          };
        }
        const rot = await rotate({ credentialId: prev.credential.credentialId, newSecret: latestLegacy.value });
        if (!rot || rot.ok !== true) {
          return rot && typeof rot === 'object' ? rot : publicError('legacy_secret_sync_failed');
        }
        if (rot.waiting === true || (rot.operation && rot.operation.phase && rot.operation.phase !== 'completed')) {
          return publicError('legacy_secret_sync_pending', {
            message: '旧槽位已重新读取，但新密钥版本尚未完成租约清理',
            credentialId: prev.credential.credentialId,
            operation: rot.operation || null,
            waiting: true
          });
        }
        return {
          ok: true,
          alreadyMigrated: true,
          secretSynced: true,
          credentialId: prev.credential.credentialId,
          credential: cleanMeta(registry.getCredential(prev.credential.credentialId)),
          operation: rot.operation || null,
          legacyRetained: true
        };
      }
      return {
        ok: true,
        alreadyMigrated: true,
        credentialId: prev.credential.credentialId,
        credential: cleanMeta(prev.credential),
        operation: opSummary(prev.op),
        legacyRetained: true
      };
    }

    if (signal && signal.aborted) return publicError('legacy_lock_aborted');
    const legacySecret = await readLegacySecret(sourceKind, sourceProviderId);
    if (signal && signal.aborted) return publicError('legacy_lock_aborted');
    if (!legacySecret.ok) return publicError(legacySecret.reason || 'legacy_secret_missing');

    const scope = adoptScope;

    const opId = inp.opId || registry.newId('op_');
    const credentialId = registry.newId('cred_');
    const label = typeof inp.label === 'string' ? inp.label.slice(0, 120) : '';
    const snapshot = {
      sourceKind: sourceKind,
      sourceProviderId: sourceProviderId || null,
      sourceAccount: legacySecret.account,
      targetCapabilityId: targetCapabilityId,
      consumerId: capability.consumerId,
      issuer: capability.issuer,
      label: label,
      scope: scope,
      authScheme: capability.authScheme || null,
      confirmedProducts: confirmedProducts,
      migrationConfirmed: true,
      credentialId: credentialId,
      originalBindings: []
    };

    try {
      registry.tx(function (tx) {
        const ts = tx.now;
        tx.run(
          `INSERT INTO ai_credentials
             (credential_id, issuer, label, status, credential_version, active_secret_version,
              scope_revision, scope_fingerprint, scope_json, auth_scheme, legacy_origin_json,
              operation_lock, operation_op_id, created_at, updated_at, rotated_at, revoked_at, deleted_at)
           VALUES (?, ?, ?, 'pending_migration', 1, NULL, 0, ?, ?, ?, ?, 'migration', ?, ?, ?, NULL, NULL, NULL)`,
          [
            credentialId, capability.issuer, label,
            computeScopeFingerprint(capability.issuer, scope, capability.authScheme || null), JSON.stringify(scope),
            capability.authScheme || null,
            JSON.stringify({ sourceKind: sourceKind, providerId: sourceProviderId || null, account: legacySecret.account }),
            opId, ts, ts
          ]
        );
        tx.run(
          `INSERT INTO ai_credential_operations
             (operation_id, kind, credential_id, source_credential_id, target_credential_version,
              phase, status, operation_snapshot, completed_actions, pending_actions, last_error,
              created_at, updated_at, completed_at)
           VALUES (?, 'migration', ?, NULL, 1, 'prepared', 'in_progress', ?, ?, ?, NULL, ?, ?, NULL)`,
          [
            opId, credentialId, JSON.stringify(snapshot),
            JSON.stringify(['operation_created', 'credential_pending_migration', 'snapshot_saved']),
            JSON.stringify(['write_target_secret', 'verify_target_secret', 'activate_and_bind']),
            ts, ts
          ]
        );
      });
    } catch (e) {
      if (String(e && e.message || '').indexOf('UNIQUE') >= 0) return opConflict();
      return publicError('coordination_unavailable');
    }

    return continueMigration(opId, legacySecret.value, signal);
  }

  async function continueMigration(operationId, secretValueMaybe, runSignal) {
    const signal = isAbortSignalLike(runSignal) ? runSignal : null;
    const op = registry.getOperation(operationId);
    if (!op || op.kind !== 'migration') return publicError('operation_not_found');
    const snapshot = op.operationSnapshot || {};
    const credentialId = op.credentialId;
    const targetVersion = op.targetCredentialVersion || 1;
    const credential = registry.getCredential(credentialId);
    // Shared security gate before any legacy read, secret write, activation,
    // binding or compensation. Unknown/missing sourceKind, insufficient
    // ownership and missing legacy confirmation all fail closed.
    const auth = authorizeOperationSecurity(op, credential, false);
    if (!auth.ok) {
      return publicError(auth.reasonCode, { credentialId: credentialId, operation: opSummary(op) });
    }
    let secretValue = secretValueMaybe;

    // 'prepared' -> write target secret
    if (op.phase === 'prepared') {
      if (signal && signal.aborted) return publicError('legacy_lock_aborted', { credentialId: credentialId });
      // Crash recovery: legacy source is still readable, re-read it to resume.
      if (secretValue === undefined && (snapshot.sourceKind === 'llm-api-key' || snapshot.sourceKind === 'voice-legacy')) {
        const legacy = await readLegacySecret(snapshot.sourceKind, snapshot.sourceProviderId);
        if (legacy.ok) secretValue = legacy.value;
      }
      if (signal && signal.aborted) return publicError('legacy_lock_aborted', { credentialId: credentialId });
      try {
        const w = await secretStore.writeSecret(credentialId, targetVersion, secretValue);
        if (!w || !w.ok || w.persisted !== true) {
          return compensateMigration(op, w && w.errorCode ? w.errorCode : 'keytar_unavailable');
        }
        registry.tx(function (tx) {
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'secret_written', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase = 'prepared'",
            [
              JSON.stringify(addAction(op.completedActions, 'target_secret_written:v' + targetVersion)),
              JSON.stringify(removeAction(op.pendingActions, 'write_target_secret')),
              tx.now, operationId
            ]
          );
        });
      } catch (_e) {
        return compensateMigration(op, 'keytar_unavailable');
      }
    }

    let cur = registry.getOperation(operationId);
    if (!cur) return publicError('operation_not_found');
    if (signal && signal.aborted) return publicError('legacy_lock_aborted', { credentialId: credentialId, operation: opSummary(cur) });

    // 'secret_written' -> verify read-back matches source secret
    if (cur.phase === 'secret_written') {
      let srcValue = secretValue;
      if (srcValue === undefined) {
        const legacy = await readLegacySecret(snapshot.sourceKind, snapshot.sourceProviderId);
        if (legacy.ok) srcValue = legacy.value;
      }
      const read = await secretStore.readSecret(credentialId, targetVersion);
      const matches = !!(read && read.ok && typeof read.value === 'string' && srcValue !== undefined && read.value === srcValue);
      if (!matches) {
        return compensateMigration(cur, (read && read.errorCode) || 'secret_verification_failed');
      }
      try {
        registry.tx(function (tx) {
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'secret_verified', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase = 'secret_written'",
            [
              JSON.stringify(addAction(cur.completedActions, 'target_secret_verified:v' + targetVersion)),
              JSON.stringify(removeAction(cur.pendingActions, 'verify_target_secret')),
              tx.now, operationId
            ]
          );
        });
      } catch (_e) {
        return publicError('coordination_unavailable');
      }
    }

    cur = registry.getOperation(operationId);
    if (!cur) return publicError('operation_not_found');

    if (cur.phase === 'secret_verified' || cur.phase === 'metadata_prepared') {
      try {
        registry.tx(function (tx) {
          const fresh = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [operationId]);
          const actions = JSON.parse(fresh.completed_actions || '[]');
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'metadata_prepared', status = 'in_progress', completed_actions = ?, updated_at = ? WHERE operation_id = ? AND phase IN ('secret_verified','metadata_prepared')",
            [JSON.stringify(addAction(actions, 'metadata_prepared')), tx.now, operationId]
          );
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'binding_committing', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase = 'metadata_prepared'",
            [
              JSON.stringify(addAction(actions, 'binding_commit_started')),
              JSON.stringify(removeAction(JSON.parse(fresh.pending_actions || '[]'), 'activate_and_bind')),
              tx.now, operationId
            ]
          );
        });
      } catch (_e) {
        return publicError('coordination_unavailable');
      }
    }

    cur = registry.getOperation(operationId);
    if (!cur) return publicError('operation_not_found');
    if (signal && signal.aborted) return publicError('legacy_lock_aborted', { credentialId: credentialId, operation: opSummary(cur) });

    if (cur.phase === 'binding_committing') {
      return finalizeMigrationActivation(cur);
    }

    if (cur.phase === 'completed') {
      return operationResult(cur, { credentialId: credentialId, credential: cleanMeta(registry.getCredential(credentialId)), legacyRetained: true });
    }
    if (cur.phase === 'failed' || cur.phase === 'compensating') {
      if (cur.phase === 'compensating') return compensateMigration(cur, cur.lastError && cur.lastError.code ? cur.lastError.code : 'compensation_resume');
      return publicError(cur.lastError && cur.lastError.code ? cur.lastError.code : 'migration_failed', { credentialId: credentialId });
    }
    return publicError('invalid_operation_phase', { credentialId: credentialId });
  }

  function finalizeMigrationActivation(op) {
    const snapshot = op.operationSnapshot || {};
    const credentialId = op.credentialId;
    const targetVersion = op.targetCredentialVersion || 1;
    const capability = catalog.getCapability(snapshot.targetCapabilityId);
    if (!capability) return compensateMigration(op, 'capability_not_found');
    try {
      const result = registry.tx(function (tx) {
        const curOp = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!curOp) throw Object.assign(new Error('operation_not_found'), { aiCode: 'operation_not_found' });
        if (curOp.phase === 'completed') return { alreadyCompleted: true };
        if (curOp.phase !== 'binding_committing') throw Object.assign(new Error('invalid_operation_phase'), { aiCode: 'invalid_operation_phase' });
        const cred = tx.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [credentialId]);
        if (!cred) throw Object.assign(new Error('credential_not_found'), { aiCode: 'credential_not_found' });
        if (cred.status === 'active' && Number(cred.active_secret_version) === targetVersion) {
          // Already activated (idempotent resume of the final transaction).
        } else if (cred.status === 'pending_migration') {
          let nextAuthScheme = normalizeAuthScheme(cred.auth_scheme);
          let nextFingerprint = cred.scope_fingerprint;
          if (!nextAuthScheme) {
            const targetScheme = normalizeAuthScheme(capability.authScheme);
            if (targetScheme) {
              let rawScope = {};
              try { rawScope = JSON.parse(cred.scope_json || '{}'); } catch (_e) { rawScope = {}; }
              nextAuthScheme = targetScheme;
              nextFingerprint = computeScopeFingerprint(cred.issuer, rawScope, nextAuthScheme);
            }
          }
          const upd = tx.run(
            `UPDATE ai_credentials
             SET status = 'active', credential_version = ?, active_secret_version = ?,
                 auth_scheme = ?, scope_fingerprint = ?,
                 operation_lock = NULL, operation_op_id = NULL, updated_at = ?
             WHERE credential_id = ? AND status = 'pending_migration'`,
            [targetVersion, targetVersion, nextAuthScheme, nextFingerprint, tx.now, credentialId]
          );
          if (Number(upd && upd.changes) !== 1) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
          if (nextFingerprint !== cred.scope_fingerprint) {
            tx.run(
              'UPDATE ai_credential_verifications SET invalidated_at = ?, invalidated_reason = ? WHERE credential_id = ? AND invalidated_at IS NULL',
              [tx.now, 'auth_scheme_changed', credentialId]
            );
          }
        } else {
          throw Object.assign(new Error('credential_state_conflict'), { aiCode: 'credential_state_conflict' });
        }
        tx.run(
          `INSERT INTO ai_credential_bindings
             (consumer_id, capability_id, provider_id, credential_id, issuer, bound_scope_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(consumer_id, capability_id) DO UPDATE SET
             provider_id = excluded.provider_id, credential_id = excluded.credential_id,
             issuer = excluded.issuer, bound_scope_json = excluded.bound_scope_json, updated_at = excluded.updated_at`,
          [capability.consumerId, capability.capabilityId, capability.providerId, credentialId, capability.issuer, JSON.stringify(snapshot.scope || null), tx.now, tx.now]
        );
        const actions = addAction(addAction(addAction(JSON.parse(curOp.completed_actions || '[]'), 'credential_activated'), 'bindings_committed'), 'operation_completed');
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'completed', status = 'completed', completed_actions = ?, pending_actions = ?, last_error = NULL, updated_at = ?, completed_at = ? WHERE operation_id = ?",
          [JSON.stringify(actions), JSON.stringify([]), tx.now, tx.now, op.operationId]
        );
        return { ok: true };
      });
      if (!result.alreadyCompleted) {
        // result created inside tx; re-read after commit
      }
      const done = registry.getOperation(op.operationId);
      return operationResult(done, {
        credentialId: credentialId,
        credential: cleanMeta(registry.getCredential(credentialId)),
        legacyRetained: true,
        migrated: true
      });
    } catch (e) {
      return compensateMigration(op, e && e.aiCode ? e.aiCode : 'binding_commit_failed');
    }
  }

  async function compensateMigration(op, causeCode) {
    const credentialId = op.credentialId;
    const targetVersion = op.targetCredentialVersion || 1;
    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur) return;
        if (cur.phase === 'completed') return;
        const pending = addAction(JSON.parse(cur.pending_actions || '[]'), 'cleanup_target_secret:v' + targetVersion);
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'compensating', status = 'pending', pending_actions = ?, last_error = ?, updated_at = ? WHERE operation_id = ? AND phase != 'completed'",
          [JSON.stringify(pending), JSON.stringify(sanitizeErr(causeCode)), tx.now, op.operationId]
        );
      });
    } catch (_e) {
      return publicError('coordination_unavailable');
    }
    const rm = await secretStore.removeSecret(credentialId, targetVersion);
    if (!rm || !rm.ok) {
      // Compensation cannot finish: keep blocking pending_migration.
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
          if (!cur) return;
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'failed', status = 'failed', pending_actions = ?, last_error = ?, updated_at = ?, completed_at = ? WHERE operation_id = ? AND phase != 'completed'",
            [cur.pending_actions, JSON.stringify(sanitizeErr('compensation_failed')), tx.now, tx.now, op.operationId]
          );
          tx.run(
            "UPDATE ai_credentials SET operation_lock = NULL, operation_op_id = NULL, updated_at = ? WHERE credential_id = ? AND status = 'pending_migration'",
            [tx.now, credentialId]
          );
        });
      } catch (_e2) {}
      return publicError('compensation_failed', { credentialId: credentialId });
    }
    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur || cur.phase === 'completed') return;
        const actions = addAction(JSON.parse(cur.completed_actions || '[]'), 'target_secret_removed:v' + targetVersion);
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'failed', status = 'failed', completed_actions = ?, pending_actions = ?, last_error = ?, updated_at = ?, completed_at = ? WHERE operation_id = ? AND phase != 'completed'",
          [JSON.stringify(actions), JSON.stringify([]), JSON.stringify(sanitizeErr(causeCode)), tx.now, tx.now, op.operationId]
        );
        tx.run(
          "UPDATE ai_credentials SET operation_lock = NULL, operation_op_id = NULL, updated_at = ? WHERE credential_id = ? AND status = 'pending_migration'",
          [tx.now, credentialId]
        );
      });
    } catch (_e) {
      return publicError('coordination_unavailable');
    }
    return publicError(causeCode || 'migration_failed', { credentialId: credentialId, compensated: true });
  }

  // ---------- create with new secret (dedicated secure input) ----------

  async function createWithSecret(input) {
    const inp = input || {};
    if (inp.action && inp.action !== 'create') return publicError('invalid_action');
    const capability = catalog.getCapability(inp.capabilityId || inp.targetCapabilityId);
    if (!capability) return publicError('capability_not_found');
    if (!catalog.isResolverSupported(capability)) return publicError('capability_not_pilot');
    if (capability.implementationStatus !== 'implemented') return publicError('capability_' + capability.implementationStatus);
    const check = secretStore.validateNewSecret(inp.newSecret);
    if (!check.ok) return publicError(check.reason || 'secret_invalid');
    const secret = check.value;
    const issuer = inp.issuer ? String(inp.issuer) : capability.issuer;
    if (issuer !== capability.issuer) return publicError('issuer_mismatch');
    const explicitCreateFields = validateExplicitCapabilityFields(inp, capability);
    if (explicitCreateFields) return explicitCreateFields;
    const confirmedProducts = resolveConfirmedProducts(inp.productScopeConfirm === undefined ? true : inp.productScopeConfirm, capability);
    if (!confirmedProducts) return publicError('product_scope_unconfirmed');
    if (!validateProductsKnown(issuer, confirmedProducts)) {
      return publicError('invalid_product_scope', {
        message: '确认的产品范围包含未知 API 产品',
        scopeDetail: { field: 'api_product', expected: catalog.listApiProductsForIssuer(issuer), actual: confirmedProducts }
      });
    }
    const rawScope = inp.scope === undefined || inp.scope === null ? {} : inp.scope;
    const scopeShape = validateScopeShape(rawScope, { disallowProducts: true });
    if (!scopeShape.ok) return publicError(scopeShape.code || 'invalid_scope');
    const scope = normalizeScope({
      region: rawScope.region || (capability.requirements.regions[0] || 'global'),
      workspaceId: rawScope.workspaceId === undefined ? null : rawScope.workspaceId,
      accountType: rawScope.accountType || 'unknown',
      resourceId: rawScope.resourceId === undefined ? null : rawScope.resourceId,
      productScope: confirmedProducts,
      apiProducts: confirmedProducts
    });
    const createPrecheckCred = {
      credentialId: 'precheck',
      issuer: issuer,
      status: 'active',
      scope: scope,
      authScheme: capability.authScheme || null,
      scopeFingerprint: computeScopeFingerprint(issuer, scope, capability.authScheme || null)
    };
    const createPolicy = validateCredentialForCapability(capability, createPrecheckCred, { credentialId: 'precheck', issuer: issuer }, []);
    if (!createPolicy.ok) return policyError(createPolicy);

    const opId = inp.opId || registry.newId('op_');
    if (opId && opIdExists(opId)) {
      const existing = registry.getOperation(opId);
      return operationResult(existing, { credentialId: existing.credentialId, credential: cleanMeta(registry.getCredential(existing.credentialId)), alreadyProcessed: true });
    }
    const credentialId = registry.newId('cred_');
    const label = typeof inp.label === 'string' ? inp.label.slice(0, 120) : '';
    const targetVersion = 1;

    try {
      registry.tx(function (tx) {
        tx.run(
          `INSERT INTO ai_credentials
             (credential_id, issuer, label, status, credential_version, active_secret_version,
              scope_revision, scope_fingerprint, scope_json, auth_scheme, legacy_origin_json,
              operation_lock, operation_op_id, created_at, updated_at, rotated_at, revoked_at, deleted_at)
           VALUES (?, ?, ?, 'pending_migration', 1, NULL, 0, ?, ?, ?, NULL, 'migration', ?, ?, ?, NULL, NULL, NULL)`,
          [credentialId, issuer, label, computeScopeFingerprint(issuer, scope, capability.authScheme || null), JSON.stringify(scope), capability.authScheme || null, opId, tx.now, tx.now]
        );
        tx.run(
          `INSERT INTO ai_credential_operations
             (operation_id, kind, credential_id, source_credential_id, target_credential_version,
              phase, status, operation_snapshot, completed_actions, pending_actions, last_error, created_at, updated_at, completed_at)
           VALUES (?, 'migration', ?, NULL, 1, 'prepared', 'in_progress', ?, ?, ?, NULL, ?, ?, NULL)`,
          [
            opId, credentialId,
            JSON.stringify({
              sourceKind: 'new-secret', sourceProviderId: null, sourceAccount: null,
              targetCapabilityId: capability.capabilityId, consumerId: capability.consumerId,
              issuer: issuer, label: label, scope: scope, authScheme: capability.authScheme || null,
              confirmedProducts: confirmedProducts, migrationConfirmed: true,
              credentialId: credentialId, originalBindings: []
            }),
            JSON.stringify(['operation_created', 'credential_pending_migration', 'snapshot_saved']),
            JSON.stringify(['write_target_secret', 'verify_target_secret', 'activate_and_bind']),
            tx.now, tx.now
          ]
        );
      });
    } catch (e) {
      if (String(e && e.message || '').indexOf('UNIQUE') >= 0) return opConflict();
      return publicError('coordination_unavailable');
    }
    // Write secret first, then follow the same migration state machine.
    const w = await secretStore.writeSecret(credentialId, targetVersion, secret);
    if (!w || !w.ok || w.persisted !== true) {
      return compensateMigration(registry.getOperation(opId), w && w.errorCode ? w.errorCode : 'keytar_unavailable');
    }
    // Mark written then verify against in-memory secret via continueMigration-like path.
    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [opId]);
        if (!cur || cur.phase !== 'prepared') return;
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'secret_written', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase = 'prepared'",
          [
            JSON.stringify(addAction(JSON.parse(cur.completed_actions || '[]'), 'target_secret_written:v1')),
            JSON.stringify(removeAction(JSON.parse(cur.pending_actions || '[]'), 'write_target_secret')),
            tx.now, opId
          ]
        );
      });
    } catch (_e) {
      return compensateMigration(registry.getOperation(opId), 'coordination_unavailable');
    }
    const result = await continueMigration(opId, secret);
    if (result && result.ok) {
      const done = registry.getOperation(opId);
      return operationResult(done, {
        credentialId: credentialId,
        credential: cleanMeta(registry.getCredential(credentialId)),
        status: 'active',
        verificationState: 'unverified'
      });
    }
    return result;
  }

  // Internal revoke/delete resume: never pick the last pending entry and
  // never bypass the unified recovery gate. A single candidate still goes
  // through recoverOperation (ownership, confirmation, global ambiguity).
  async function recoverPendingForCredential(credentialId, kind, source) {
    const pending = registry.listRecoverableOperations().filter(function (x) {
      return x.credentialId === credentialId && x.kind === kind && x.phase !== 'completed';
    });
    if (pending.length === 0) return { none: true };
    if (pending.length > 1) {
      const ids = pending.map(function (x) { return x.operationId; }).sort();
      return {
        none: false,
        result: publicError('ambiguous_pending', { credentialId: credentialId, candidateOperationIds: ids })
      };
    }
    const target = pending[0];
    const res = await recoverOperation(target.operationId, {
      source: source || 'internal',
      explicitSelection: false,
      expectedCredentialId: credentialId,
      expectedKind: kind
    });
    return { none: false, result: res };
  }

  // ---------- revoke ----------

  async function revoke(input) {
    const inp = input || {};
    const cred = registry.getCredential(inp.credentialId);
    if (!cred) return publicError('credential_not_found');
    let existingById = null;
    if (inp.opId && opIdExists(inp.opId)) {
      existingById = registry.getOperation(inp.opId);
      if (String(existingById.credentialId || '') !== String(cred.credentialId)) {
        return publicError('operation_ownership_mismatch', { operationId: inp.opId });
      }
      if (existingById.kind !== 'revoke') {
        return publicError('operation_kind_mismatch', { operationId: inp.opId });
      }
    }
    if (cred.status === 'deleted') return publicError('credential_deleted');
    if (cred.status === 'deleting' || cred.status === 'delete_pending') return publicError('credential_' + cred.status);
    if (cred.status === 'revoked') {
      const resumed = await recoverPendingForCredential(cred.credentialId, 'revoke', 'internal');
      if (!resumed.none) return resumed.result;
      return { ok: true, alreadyRevoked: true, credentialId: cred.credentialId, status: 'revoked' };
    }
    if (existingById) {
      return operationResult(existingById, { credentialId: existingById.credentialId });
    }
    const activeOp = registry.getActiveOperationForCredential(cred.credentialId);
    if (activeOp) return opConflict();
    if (cred.operationLock) return opConflict();
    if (cred.status !== 'active' && cred.status !== 'revoking') return publicError('credential_' + cred.status);

    const opId = inp.opId || registry.newId('op_');
    const versions = [];
    for (let v = 1; v <= Math.max(1, cred.credentialVersion); v++) versions.push(v);
    if (cred.activeSecretVersion && versions.indexOf(cred.activeSecretVersion) < 0) versions.push(cred.activeSecretVersion);

    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [cred.credentialId]);
        if (!cur) throw Object.assign(new Error('credential_not_found'), { aiCode: 'credential_not_found' });
        if (cur.status !== 'active' && cur.status !== 'revoking') throw Object.assign(new Error('credential_conflict'), { aiCode: 'operation_conflict' });
        if (!writeAcquireLock(tx, cur, 'revoke', opId)) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        const upd = tx.run(
          "UPDATE ai_credentials SET status = 'revoking', updated_at = ? WHERE credential_id = ? AND status IN ('active','revoking')",
          [tx.now, cred.credentialId]
        );
        if (Number(upd && upd.changes) !== 1) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        tx.run(
          `INSERT INTO ai_credential_operations
             (operation_id, kind, credential_id, source_credential_id, target_credential_version,
              phase, status, operation_snapshot, completed_actions, pending_actions, last_error, created_at, updated_at, completed_at)
           VALUES (?, 'revoke', ?, NULL, NULL, 'blocking_new_requests', 'in_progress', ?, ?, ?, NULL, ?, ?, NULL)`,
          [
            opId, cred.credentialId,
            JSON.stringify({ versions: versions, previousStatus: cur.status, bindings: registry.listBindings({ credentialId: cred.credentialId }).map(function (b) { return { consumerId: b.consumerId, capabilityId: b.capabilityId }; }) }),
            JSON.stringify(['operation_created', 'snapshot_saved', 'credential_status_revoking']),
            JSON.stringify(['revoke_metadata', 'wait_and_delete_secrets']),
            tx.now, tx.now
          ]
        );
      });
    } catch (e) {
      return publicError(e && e.aiCode ? e.aiCode : 'coordination_unavailable');
    }
    return continueRevoke(opId);
  }

  async function continueRevoke(operationId) {
    let op = registry.getOperation(operationId);
    if (!op || op.kind !== 'revoke') return publicError('operation_not_found');

    // blocking_new_requests -> revoked (same transaction: status + verification invalidation + phase)
    if (op.phase === 'blocking_new_requests' || op.phase === 'prepared') {
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [operationId]);
          if (!cur) return;
          if (cur.phase === 'prepared') {
            const up = tx.run("UPDATE ai_credentials SET status = 'revoking', updated_at = ? WHERE credential_id = ? AND status IN ('active','revoking')", [tx.now, op.credentialId]);
            if (Number(up && up.changes) !== 1) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
            tx.run(
              "UPDATE ai_credential_operations SET phase = 'blocking_new_requests', status = 'in_progress', completed_actions = ?, updated_at = ? WHERE operation_id = ? AND phase = 'prepared'",
              [JSON.stringify(addAction(JSON.parse(cur.completed_actions || '[]'), 'credential_status_revoking')), tx.now, operationId]
            );
            return;
          }
          const upd = tx.run(
            "UPDATE ai_credentials SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE credential_id = ? AND status IN ('revoking','active','revoked')",
            [tx.now, tx.now, op.credentialId]
          );
          if (Number(upd && upd.changes) !== 1) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
          tx.run(
            'UPDATE ai_credential_verifications SET invalidated_at = ?, invalidated_reason = ? WHERE credential_id = ? AND invalidated_at IS NULL',
            [tx.now, 'credential_revoked', op.credentialId]
          );
          const actions = addAction(addAction(JSON.parse(cur.completed_actions || '[]'), 'credential_status_revoked'), 'verifications_invalidated');
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'revoked', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase IN ('blocking_new_requests','prepared')",
            [JSON.stringify(actions), JSON.stringify(['wait_and_delete_secrets']), tx.now, operationId]
          );
        });
      } catch (e) {
        op = registry.getOperation(operationId);
        if (e && e.aiCode === 'operation_conflict') {
          return publicError('operation_conflict');
        }
        return publicError('coordination_unavailable', { operation: opSummary(op) });
      }
    }

    op = registry.getOperation(operationId);
    if (!op) return publicError('operation_not_found');

    // revoked / revoke_pending / secret_deleting / metadata_finalizing: verify leases then delete.
    if (op.phase === 'revoked' || op.phase === 'revoke_pending' || op.phase === 'secret_deleting' || op.phase === 'metadata_finalizing') {
      return advanceRevokeCleanup(op);
    }
    if (op.phase === 'completed') {
      return operationResult(op, { credentialId: op.credentialId, status: 'revoked' });
    }
    if (op.phase === 'failed') return publicError('revoke_failed', { operation: opSummary(op) });
    return publicError('invalid_operation_phase');
  }

  async function advanceRevokeCleanup(op) {
    const snapshot = op.operationSnapshot || {};
    const versions = Array.isArray(snapshot.versions) && snapshot.versions.length ? snapshot.versions.slice() : [1];
    const credentialId = op.credentialId;
    const deletedActions = (op.completedActions || []).filter(function (a) { return a.indexOf('secret_version_deleted:') === 0; });
    const deletedVersions = new Set(deletedActions.map(function (a) { return Number(a.split(':')[1]); }));

    // Check valid leases in one BEGIN IMMEDIATE tx and, if zero and phase allows, move to secret_deleting.
    let gate;
    try {
      gate = registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur) return { ok: false, reason: 'operation_not_found' };
        if (cur.phase === 'completed') return { ok: true, phase: 'completed' };
        const cred = tx.get('SELECT status FROM ai_credentials WHERE credential_id = ?', [credentialId]);
        if (!cred) return { ok: false, reason: 'credential_not_found' };
        if (cred.status !== 'revoked' && cred.status !== 'revoking') {
          return { ok: false, reason: 'credential_not_blocked' };
        }
        const count = leaseManager.countValidLeasesInTx(tx, credentialId, tx.now);
        if (count > 0) {
          return { ok: true, phase: cur.phase, waiting: true, validLeases: count };
        }
        if (cur.phase === 'revoked' || cur.phase === 'revoke_pending' || cur.phase === 'secret_deleting') {
          const upd = tx.run(
            "UPDATE ai_credential_operations SET phase = 'secret_deleting', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase IN ('revoked','revoke_pending','secret_deleting')",
            [
              JSON.stringify(addAction(JSON.parse(cur.completed_actions || '[]'), deletedVersions.size ? 'leases_drained:remaining' : 'leases_drained')),
              JSON.stringify(versions.filter(function (v) { return !deletedVersions.has(v); }).map(function (v) { return 'delete_secret:v' + v; })),
              tx.now, op.operationId
            ]
          );
          if (!deletedVersions.size && Number(upd && upd.changes) !== 1) {
            throw Object.assign(new Error('phase_update_failed'), { aiCode: 'phase_update_failed' });
          }
          return { ok: true, phase: 'secret_deleting', waiting: false, validLeases: 0 };
        }
        return { ok: true, phase: cur.phase, waiting: false, validLeases: 0 };
      });
    } catch (e) {
      return publicError(e && e.aiCode ? e.aiCode : 'coordination_unavailable', { operation: opSummary(registry.getOperation(op.operationId)) });
    }
    if (!gate || !gate.ok) return publicError(gate && gate.reason ? gate.reason : 'coordination_unavailable');
    if (gate.phase === 'completed') return operationResult(registry.getOperation(op.operationId), { credentialId: credentialId, status: 'revoked' });
    if (gate.waiting) {
      return {
        ok: true,
        waiting: true,
        reasonCode: 'waiting_for_leases',
        validLeases: gate.validLeases,
        operation: opSummary(registry.getOperation(op.operationId)),
        credentialId: credentialId
      };
    }

    op = registry.getOperation(op.operationId);
    let allDeleted = true;
    let lastErrorCode = null;
    for (const v of versions) {
      if (deletedVersions.has(v)) continue;
      const rm = await secretStore.removeSecret(credentialId, v);
      if (rm && rm.ok) {
        deletedVersions.add(v);
        try {
          registry.tx(function (tx) {
            const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
            if (!cur) return;
            const actions = addAction(JSON.parse(cur.completed_actions || '[]'), 'secret_version_deleted:v' + v);
            const pending = removeAction(JSON.parse(cur.pending_actions || '[]'), 'delete_secret:v' + v);
            tx.run(
              'UPDATE ai_credential_operations SET completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ?',
              [JSON.stringify(actions), JSON.stringify(pending), tx.now, op.operationId]
            );
          });
        } catch (_e) { /* keep going; next recovery reconciles */ }
      } else {
        allDeleted = false;
        lastErrorCode = (rm && rm.errorCode) || 'secret_delete_failed';
      }
    }

    if (!allDeleted) {
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
          if (!cur || cur.phase === 'completed') return;
          const pending = versions.filter(function (v) { return !deletedVersions.has(v); }).map(function (v) { return 'delete_secret:v' + v; });
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'revoke_pending', status = 'pending', completed_actions = ?, pending_actions = ?, last_error = ?, updated_at = ? WHERE operation_id = ? AND phase != 'completed'",
            [cur.completed_actions, JSON.stringify(pending), JSON.stringify(sanitizeErr(lastErrorCode)), tx.now, op.operationId]
          );
        });
      } catch (_e) {}
      return publicError(lastErrorCode, { waiting: false, operation: opSummary(registry.getOperation(op.operationId)), credentialId: credentialId, status: 'revoked' });
    }

    // All secrets deleted -> metadata_finalizing -> completed in one transaction.
    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur || cur.phase === 'completed') return;
        const actions = addAction(addAction(JSON.parse(cur.completed_actions || '[]'), 'all_secret_versions_deleted'), 'operation_completed');
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'metadata_finalizing', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase != 'completed'",
          [JSON.stringify(addAction(JSON.parse(cur.completed_actions || '[]'), 'all_secret_versions_deleted')), JSON.stringify([]), tx.now, op.operationId]
        );
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'completed', status = 'completed', completed_actions = ?, pending_actions = ?, last_error = NULL, updated_at = ?, completed_at = ? WHERE operation_id = ? AND phase != 'completed'",
          [JSON.stringify(actions), JSON.stringify([]), tx.now, tx.now, op.operationId]
        );
        tx.run(
          "UPDATE ai_credentials SET operation_lock = NULL, operation_op_id = NULL, updated_at = ? WHERE credential_id = ? AND status = 'revoked'",
          [tx.now, credentialId]
        );
      });
    } catch (_e) {
      return publicError('coordination_unavailable', { operation: opSummary(registry.getOperation(op.operationId)), status: 'revoked' });
    }
    return operationResult(registry.getOperation(op.operationId), { credentialId: credentialId, status: 'revoked' });
  }

  // ---------- delete ----------

  async function deleteCredential(input) {
    const inp = input || {};
    const cred = registry.getCredential(inp.credentialId);
    if (!cred) return publicError('credential_not_found');
    let existingById = null;
    if (inp.opId && opIdExists(inp.opId)) {
      existingById = registry.getOperation(inp.opId);
      if (String(existingById.credentialId || '') !== String(cred.credentialId)) {
        return publicError('operation_ownership_mismatch', { operationId: inp.opId });
      }
      if (existingById.kind !== 'delete') {
        return publicError('operation_kind_mismatch', { operationId: inp.opId });
      }
    }
    if (cred.status === 'deleted') return { ok: true, alreadyDeleted: true, credentialId: cred.credentialId, status: 'deleted' };
    if (cred.status === 'deleting' || cred.status === 'delete_pending') {
      const resumed = await recoverPendingForCredential(cred.credentialId, 'delete', 'internal');
      if (!resumed.none) return resumed.result;
      return publicError('credential_' + cred.status);
    }
    if (existingById) {
      return operationResult(existingById, { credentialId: existingById.credentialId });
    }
    const activeOp = registry.getActiveOperationForCredential(cred.credentialId);
    if (activeOp) return opConflict();
    if (cred.operationLock) return opConflict();
    if (cred.status !== 'active' && cred.status !== 'revoked') return publicError('credential_' + cred.status);

    const bindings = registry.listBindings({ credentialId: cred.credentialId });
    if (bindings.length > 0 && inp.unbindAllConfirmed !== true) {
      return publicError('unbind_confirmation_required', { consumers: bindings.map(function (b) { return { consumerId: b.consumerId, capabilityId: b.capabilityId }; }) });
    }
    const opId = inp.opId || registry.newId('op_');
    const versions = [];
    for (let v = 1; v <= Math.max(1, cred.credentialVersion); v++) versions.push(v);
    if (cred.activeSecretVersion && versions.indexOf(cred.activeSecretVersion) < 0) versions.push(cred.activeSecretVersion);

    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [cred.credentialId]);
        if (!cur) throw Object.assign(new Error('credential_not_found'), { aiCode: 'credential_not_found' });
        if (cur.status !== 'active' && cur.status !== 'revoked') throw Object.assign(new Error('credential_conflict'), { aiCode: 'operation_conflict' });
        if (!writeAcquireLock(tx, cur, 'delete', opId)) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        // prepared -> blocking_new_requests -> deleting in the same transaction.
        const upd = tx.run(
          "UPDATE ai_credentials SET status = 'deleting', updated_at = ? WHERE credential_id = ? AND status IN ('active','revoked')",
          [tx.now, cred.credentialId]
        );
        if (Number(upd && upd.changes) !== 1) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        tx.run(
          `INSERT INTO ai_credential_operations
             (operation_id, kind, credential_id, source_credential_id, target_credential_version,
              phase, status, operation_snapshot, completed_actions, pending_actions, last_error, created_at, updated_at, completed_at)
           VALUES (?, 'delete', ?, NULL, NULL, 'waiting_for_leases', 'pending', ?, ?, ?, NULL, ?, ?, NULL)`,
          [
            opId, cred.credentialId,
            JSON.stringify({
              versions: versions,
              previousStatus: cur.status,
              bindings: bindings.map(function (b) { return { consumerId: b.consumerId, capabilityId: b.capabilityId, providerId: b.providerId, issuer: b.issuer, boundScope: b.boundScope }; })
            }),
            JSON.stringify(['operation_created', 'snapshot_saved', 'credential_status_deleting', 'blocking_committed']),
            JSON.stringify(versions.map(function (v) { return 'delete_secret:v' + v; })),
            tx.now, tx.now
          ]
        );
      });
    } catch (e) {
      return publicError(e && e.aiCode ? e.aiCode : 'coordination_unavailable');
    }
    return continueDelete(opId);
  }

  async function continueDelete(operationId) {
    let op = registry.getOperation(operationId);
    if (!op || op.kind !== 'delete') return publicError('operation_not_found');
    if (op.phase === 'completed') {
      return operationResult(op, { credentialId: op.credentialId, status: 'deleted', deletedCredentialId: op.credentialId });
    }
    if (op.phase === 'failed') return publicError('delete_failed', { operation: opSummary(op), credentialId: op.credentialId });

    if (op.phase === 'prepared' || op.phase === 'blocking_new_requests') {
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [operationId]);
          if (!cur || cur.phase === 'completed') return;
          const up = tx.run("UPDATE ai_credentials SET status = 'deleting', updated_at = ? WHERE credential_id = ? AND status IN ('active','revoked','deleting')", [tx.now, op.credentialId]);
          if (Number(up && up.changes) !== 1) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
          const actions = addAction(addAction(JSON.parse(cur.completed_actions || '[]'), 'credential_status_deleting'), 'blocking_committed');
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'waiting_for_leases', status = 'pending', completed_actions = ?, updated_at = ? WHERE operation_id = ? AND phase IN ('prepared','blocking_new_requests')",
            [JSON.stringify(actions), tx.now, operationId]
          );
        });
      } catch (e) {
        return publicError(e && e.aiCode ? e.aiCode : 'coordination_unavailable');
      }
      op = registry.getOperation(operationId);
    }

    if (!op) return publicError('operation_not_found');
    if (op.phase === 'waiting_for_leases' || op.phase === 'delete_pending' || op.phase === 'secret_deleting') {
      return advanceDelete(op);
    }
    if (op.phase === 'metadata_finalizing') {
      return finalizeDeleteMeta(op);
    }
    return publicError('invalid_operation_phase', { operation: opSummary(op) });
  }

  async function advanceDelete(op) {
    const snapshot = op.operationSnapshot || {};
    const versions = Array.isArray(snapshot.versions) && snapshot.versions.length ? snapshot.versions.slice() : [1];
    const credentialId = op.credentialId;
    const deletedVersions = new Set(
      (op.completedActions || [])
        .filter(function (a) { return a.indexOf('secret_version_deleted:') === 0; })
        .map(function (a) { return Number(a.split(':')[1]); })
    );

    // 0008 §3.2: in ONE BEGIN IMMEDIATE transaction, verify credential/op state,
    // count valid leases with the unified predicate, and conditionally advance
    // phase to secret_deleting only when zero valid leases (changes must be 1).
    let gate;
    try {
      gate = registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur) return { ok: false, reason: 'operation_not_found' };
        if (cur.phase === 'completed') return { ok: true, phase: 'completed' };
        if (cur.phase !== 'waiting_for_leases' && cur.phase !== 'delete_pending' && cur.phase !== 'secret_deleting') {
          return { ok: false, reason: 'invalid_operation_phase', phase: cur.phase };
        }
        const cred = tx.get('SELECT status FROM ai_credentials WHERE credential_id = ?', [credentialId]);
        if (!cred) return { ok: false, reason: 'credential_not_found' };
        if (cred.status !== 'deleting' && cred.status !== 'delete_pending') {
          return { ok: false, reason: 'credential_not_blocked', status: cred.status };
        }
        const count = leaseManager.countValidLeasesInTx(tx, credentialId, tx.now);
        if (count > 0) return { ok: true, phase: cur.phase, waiting: true, validLeases: count };

        if (cur.phase === 'waiting_for_leases' || cur.phase === 'delete_pending') {
          const actions = addAction(JSON.parse(cur.completed_actions || '[]'), 'leases_drained');
          const pending = versions.filter(function (v) { return !deletedVersions.has(v); }).map(function (v) { return 'delete_secret:v' + v; });
          const upd = tx.run(
            `UPDATE ai_credential_operations
             SET phase = 'secret_deleting', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ?
             WHERE operation_id = ? AND phase IN ('waiting_for_leases','delete_pending')
               AND EXISTS (SELECT 1 FROM ai_credentials c WHERE c.credential_id = ai_credential_operations.credential_id AND c.status IN ('deleting','delete_pending'))`,
            [JSON.stringify(actions), JSON.stringify(pending), tx.now, op.operationId]
          );
          if (Number(upd && upd.changes) !== 1) {
            throw Object.assign(new Error('phase_update_conflict'), { aiCode: 'phase_update_conflict' });
          }
          if (cur.phase === 'delete_pending') {
            tx.run("UPDATE ai_credentials SET status = 'deleting', updated_at = ? WHERE credential_id = ? AND status = 'delete_pending'", [tx.now, credentialId]);
          }
          return { ok: true, phase: 'secret_deleting', waiting: false, validLeases: 0, transitioned: true };
        }
        // Already secret_deleting: re-confirm zero valid leases within the same transaction.
        return { ok: true, phase: 'secret_deleting', waiting: false, validLeases: 0 };
      });
    } catch (e) {
      const cur = registry.getOperation(op.operationId);
      if (e && e.aiCode === 'phase_update_conflict') {
        return {
          ok: true,
          waiting: true,
          reasonCode: 'waiting_for_leases',
          operation: opSummary(cur),
          credentialId: credentialId
        };
      }
      return publicError('coordination_unavailable', { operation: opSummary(cur) });
    }
    if (!gate || !gate.ok) return publicError(gate && gate.reason ? gate.reason : 'coordination_unavailable');
    if (gate.phase === 'completed') {
      return operationResult(registry.getOperation(op.operationId), { credentialId: credentialId, status: 'deleted', deletedCredentialId: credentialId });
    }
    if (gate.waiting) {
      return {
        ok: true,
        waiting: true,
        reasonCode: 'waiting_for_leases',
        validLeases: gate.validLeases,
        operation: opSummary(registry.getOperation(op.operationId)),
        credentialId: credentialId,
        status: 'deleting'
      };
    }

    // Committed secret_deleting: now (and only now) delete keytar accounts by version.
    op = registry.getOperation(op.operationId);
    let lastErrorCode = null;
    for (const v of versions) {
      if (deletedVersions.has(v)) continue;
      const rm = await secretStore.removeSecret(credentialId, v);
      if (rm && rm.ok) {
        deletedVersions.add(v);
        try {
          registry.tx(function (tx) {
            const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
            if (!cur || cur.phase === 'completed') return;
            const actions = addAction(JSON.parse(cur.completed_actions || '[]'), 'secret_version_deleted:v' + v);
            const pending = removeAction(JSON.parse(cur.pending_actions || '[]'), 'delete_secret:v' + v);
            tx.run(
              'UPDATE ai_credential_operations SET completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ?',
              [JSON.stringify(actions), JSON.stringify(pending), tx.now, op.operationId]
            );
          });
        } catch (_e) {}
      } else {
        lastErrorCode = (rm && rm.errorCode) || 'secret_delete_failed';
      }
    }

    if (lastErrorCode) {
      // Partial/total failure: never report success; enter delete_pending.
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
          if (!cur || cur.phase === 'completed') return;
          const pending = versions.filter(function (v) { return !deletedVersions.has(v); }).map(function (v) { return 'delete_secret:v' + v; });
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'delete_pending', status = 'pending', pending_actions = ?, last_error = ?, updated_at = ? WHERE operation_id = ? AND phase != 'completed'",
            [JSON.stringify(pending), JSON.stringify(sanitizeErr(lastErrorCode)), tx.now, op.operationId]
          );
          tx.run("UPDATE ai_credentials SET status = 'delete_pending', updated_at = ? WHERE credential_id = ? AND status = 'deleting'", [tx.now, credentialId]);
        });
      } catch (_e) {}
      return publicError(lastErrorCode, {
        operation: opSummary(registry.getOperation(op.operationId)),
        credentialId: credentialId,
        status: 'delete_pending',
        pendingVersions: versions.filter(function (v) { return !deletedVersions.has(v); })
      });
    }

    // All versions deleted -> metadata_finalizing + final transaction.
    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur || cur.phase === 'completed') return;
        const actions = addAction(JSON.parse(cur.completed_actions || '[]'), 'all_secret_versions_deleted');
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'metadata_finalizing', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase != 'completed'",
          [JSON.stringify(actions), JSON.stringify([]), tx.now, op.operationId]
        );
      });
    } catch (_e) {
      return publicError('coordination_unavailable', { operation: opSummary(registry.getOperation(op.operationId)), status: 'deleting' });
    }
    return finalizeDeleteMeta(registry.getOperation(op.operationId));
  }

  function finalizeDeleteMeta(op) {
    const credentialId = op.credentialId;
    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur || cur.phase === 'completed') return;
        const bindingsRes = tx.run('DELETE FROM ai_credential_bindings WHERE credential_id = ?', [credentialId]);
        const upd = tx.run(
          "UPDATE ai_credentials SET status = 'deleted', operation_lock = NULL, operation_op_id = NULL, deleted_at = ?, updated_at = ? WHERE credential_id = ? AND status IN ('deleting','delete_pending')",
          [tx.now, tx.now, credentialId]
        );
        if (Number(upd && upd.changes) !== 1) throw Object.assign(new Error('credential_state_conflict'), { aiCode: 'credential_state_conflict' });
        const actions = addAction(addAction(addAction(JSON.parse(cur.completed_actions || '[]'), 'bindings_removed'), 'credential_marked_deleted'), 'operation_completed');
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'completed', status = 'completed', completed_actions = ?, pending_actions = ?, last_error = NULL, updated_at = ?, completed_at = ? WHERE operation_id = ? AND phase != 'completed'",
          [JSON.stringify(actions), JSON.stringify([]), tx.now, tx.now, op.operationId]
        );
      });
    } catch (e) {
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
          if (!cur || cur.phase === 'completed') return;
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'delete_pending', status = 'pending', last_error = ?, updated_at = ? WHERE operation_id = ? AND phase != 'completed'",
            [JSON.stringify(sanitizeErr(e && e.aiCode ? e.aiCode : 'metadata_finalize_failed')), tx.now, op.operationId]
          );
          tx.run("UPDATE ai_credentials SET status = 'delete_pending', updated_at = ? WHERE credential_id = ? AND status IN ('deleting','delete_pending')", [tx.now, credentialId]);
        });
      } catch (_e2) {}
      return publicError('metadata_finalize_failed', { credentialId: credentialId, status: 'delete_pending', operation: opSummary(registry.getOperation(op.operationId)) });
    }
    return operationResult(registry.getOperation(op.operationId), {
      credentialId: credentialId,
      status: 'deleted',
      deletedCredentialId: credentialId
    });
  }

  // ---------- rotate ----------

  async function rotate(input) {
    const inp = input || {};
    const cred = registry.getCredential(inp.credentialId);
    if (!cred) return publicError('credential_not_found');
    if (cred.status === 'revoked' || cred.status === 'revoking') return publicError('credential_revoked');
    if (cred.status === 'deleting' || cred.status === 'delete_pending' || cred.status === 'deleted') return publicError('credential_' + cred.status);
    if (cred.status !== 'active') return publicError('credential_' + cred.status);
    const check = secretStore.validateNewSecret(inp.newSecret);
    if (!check.ok) return publicError(check.reason || 'secret_invalid');
    const secret = check.value;
    if (inp.opId && opIdExists(inp.opId)) {
      const existing = registry.getOperation(inp.opId);
      return operationResult(existing, { credentialId: existing.credentialId });
    }
    const activeOp = registry.getActiveOperationForCredential(cred.credentialId);
    if (activeOp || cred.operationLock) return opConflict();

    const opId = inp.opId || registry.newId('op_');
    const fromVersion = cred.credentialVersion;
    const targetVersion = fromVersion + 1;
    // Authoritative operation ownership snapshot: the bindings that exist at
    // the moment the rotate operation is created. Runtime credential bindings
    // may change later; summaries and recovery ownership checks rely on this
    // persisted snapshot (never on an arbitrary first current binding).
    const operationBindings = registry.listBindings({ credentialId: cred.credentialId }).map(function (b) {
      return { consumerId: b.consumerId, capabilityId: b.capabilityId, providerId: b.providerId };
    });
    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [cred.credentialId]);
        if (!cur) throw Object.assign(new Error('credential_not_found'), { aiCode: 'credential_not_found' });
        if (cur.status !== 'active' || Number(cur.credential_version) !== fromVersion) {
          throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        }
        if (!writeAcquireLock(tx, cur, 'rotate', opId)) throw Object.assign(new Error('operation_conflict'), { aiCode: 'operation_conflict' });
        tx.run(
          `INSERT INTO ai_credential_operations
             (operation_id, kind, credential_id, source_credential_id, target_credential_version,
              phase, status, operation_snapshot, completed_actions, pending_actions, last_error, created_at, updated_at, completed_at)
           VALUES (?, 'rotate', ?, NULL, ?, 'prepared', 'in_progress', ?, ?, ?, NULL, ?, ?, NULL)`,
          [
            opId, cred.credentialId, targetVersion,
            JSON.stringify({
              fromVersion: fromVersion, targetVersion: targetVersion,
              activeVersion: fromVersion, oldVersions: [fromVersion], credentialVersion: fromVersion,
              issuer: cred.issuer, scope: cred.scope, bindings: operationBindings
            }),
            JSON.stringify(['operation_created', 'snapshot_saved']),
            JSON.stringify(['write_new_secret:v' + targetVersion, 'verify_new_secret:v' + targetVersion, 'switch_version', 'cleanup_old_secret:v' + fromVersion]),
            tx.now, tx.now
          ]
        );
      });
    } catch (e) {
      return publicError(e && e.aiCode ? e.aiCode : 'coordination_unavailable');
    }
    return continueRotate(opId, secret);
  }

  async function continueRotate(operationId, secretValueMaybe) {
    let op = registry.getOperation(operationId);
    if (!op || op.kind !== 'rotate') return publicError('operation_not_found');
    const snapshot = op.operationSnapshot || {};
    const credentialId = op.credentialId;
    const fromVersion = Number(snapshot.fromVersion);
    const targetVersion = Number(op.targetCredentialVersion || snapshot.targetVersion);

    if (op.phase === 'completed') {
      return operationResult(op, { credentialId: credentialId, credential: cleanMeta(registry.getCredential(credentialId)) });
    }
    if (op.phase === 'failed') return publicError(op.lastError && op.lastError.code ? op.lastError.code : 'rotate_failed', { credentialId: credentialId, operation: opSummary(op) });

    // prepared -> write new secret
    if (op.phase === 'prepared') {
      if (secretValueMaybe === undefined) {
        // Crash before new secret was written: new value is gone, old version stays active.
        return rotateCleanupUnactivated(op, 'rotate_secret_unavailable');
      }
      const w = await secretStore.writeSecret(credentialId, targetVersion, secretValueMaybe);
      if (!w || !w.ok || w.persisted !== true) {
        return rotateCleanupUnactivated(op, w && w.errorCode ? w.errorCode : 'keytar_unavailable');
      }
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [operationId]);
          if (!cur || cur.phase !== 'prepared') return;
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'new_secret_written', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase = 'prepared'",
            [
              JSON.stringify(addAction(JSON.parse(cur.completed_actions || '[]'), 'target_secret_written:' + targetVersion)),
              JSON.stringify(removeAction(JSON.parse(cur.pending_actions || '[]'), 'write_new_secret:v' + targetVersion)),
              tx.now, operationId
            ]
          );
        });
      } catch (_e) {
        return publicError('coordination_unavailable');
      }
      op = registry.getOperation(operationId);
    }

    if (op.phase === 'new_secret_written') {
      // Normal path compares with in-memory secret; recovery compares with... no legacy source;
      // require that read-back is readable; equality with memory is checked when provided.
      const read = await secretStore.readSecret(credentialId, targetVersion);
      const okRead = !!(read && read.ok && typeof read.value === 'string' && read.value.length > 0);
      const matches = okRead && (secretValueMaybe === undefined || read.value === secretValueMaybe);
      if (!matches) {
        return rotateCleanupUnactivated(op, 'new_secret_verification_failed');
      }
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [operationId]);
          if (!cur || cur.phase !== 'new_secret_written') return;
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'new_secret_verified', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase = 'new_secret_written'",
            [
              JSON.stringify(addAction(JSON.parse(cur.completed_actions || '[]'), 'target_secret_verified:' + targetVersion)),
              JSON.stringify(removeAction(JSON.parse(cur.pending_actions || '[]'), 'verify_new_secret:v' + targetVersion)),
              tx.now, operationId
            ]
          );
        });
      } catch (_e) {
        return publicError('coordination_unavailable');
      }
      op = registry.getOperation(operationId);
    }

    if (op.phase === 'new_secret_verified' || op.phase === 'version_switching') {
      // Mark version_switching before the atomic switch transaction, then switch.
      if (op.phase === 'new_secret_verified') {
        try {
          registry.tx(function (tx) {
            const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [operationId]);
            if (!cur || cur.phase !== 'new_secret_verified') return;
            tx.run(
              "UPDATE ai_credential_operations SET phase = 'version_switching', status = 'in_progress', completed_actions = ?, updated_at = ? WHERE operation_id = ? AND phase = 'new_secret_verified'",
              [JSON.stringify(addAction(JSON.parse(cur.completed_actions || '[]'), 'version_switch_started')), tx.now, operationId]
            );
          });
        } catch (_e) {
          return publicError('coordination_unavailable');
        }
        op = registry.getOperation(operationId);
      }
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [operationId]);
          if (!cur) throw Object.assign(new Error('operation_not_found'), { aiCode: 'operation_not_found' });
          if (cur.phase === 'version_switched' || cur.phase === 'old_secret_deleting' || cur.phase === 'completed') return;
          if (cur.phase !== 'version_switching') throw Object.assign(new Error('invalid_operation_phase'), { aiCode: 'invalid_operation_phase' });
          const cred = tx.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [credentialId]);
          if (!cred) throw Object.assign(new Error('credential_not_found'), { aiCode: 'credential_not_found' });
          const already = Number(cred.credential_version) === targetVersion && Number(cred.active_secret_version) === targetVersion;
          if (!already) {
            if (Number(cred.credential_version) !== fromVersion || Number(cred.active_secret_version) !== fromVersion) {
              throw Object.assign(new Error('credential_state_conflict'), { aiCode: 'credential_state_conflict' });
            }
            const upd = tx.run(
              `UPDATE ai_credentials
               SET credential_version = ?, active_secret_version = ?, rotated_at = ?, operation_lock = NULL, operation_op_id = NULL, updated_at = ?
               WHERE credential_id = ? AND credential_version = ? AND active_secret_version = ? AND status = 'active'`,
              [targetVersion, targetVersion, tx.now, tx.now, credentialId, fromVersion, fromVersion]
            );
            if (Number(upd && upd.changes) !== 1) throw Object.assign(new Error('version_switch_conflict'), { aiCode: 'version_switch_conflict' });
          }
          tx.run(
            'UPDATE ai_credential_verifications SET invalidated_at = ?, invalidated_reason = ? WHERE credential_id = ? AND invalidated_at IS NULL',
            [tx.now, 'credential_rotated', credentialId]
          );
          const actions = addAction(addAction(JSON.parse(cur.completed_actions || '[]'), 'active_version_switched:' + targetVersion), 'verifications_invalidated');
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'version_switched', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase = 'version_switching'",
            [JSON.stringify(actions), JSON.stringify(['cleanup_old_secret:v' + fromVersion]), tx.now, operationId]
          );
        });
      } catch (e) {
        // Switch transaction failed: old version remains active; clean the unactivated new version.
        return rotateCleanupUnactivated(registry.getOperation(operationId), e && e.aiCode ? e.aiCode : 'version_switch_failed');
      }
      op = registry.getOperation(operationId);
    }

    if (op.phase === 'version_switched' || op.phase === 'old_secret_deleting' || op.phase === 'cleanup_pending') {
      return cleanupOldRotateVersion(op);
    }
    return publicError('invalid_operation_phase', { operation: opSummary(op) });
  }

  async function rotateCleanupUnactivated(op, causeCode) {
    // New version was never activated. Remove the unactivated secret; old version stays active.
    const credentialId = op.credentialId;
    const targetVersion = Number(op.targetCredentialVersion);
    const rm = await secretStore.removeSecret(credentialId, targetVersion);
    if (!rm || !rm.ok) {
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
          if (!cur || cur.phase === 'completed') return;
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'cleanup_pending', status = 'pending', pending_actions = ?, last_error = ?, updated_at = ? WHERE operation_id = ? AND phase != 'completed'",
            [JSON.stringify(['cleanup_new_version:' + targetVersion]), JSON.stringify(sanitizeErr(causeCode || 'cleanup_failed')), tx.now, op.operationId]
          );
          tx.run("UPDATE ai_credentials SET operation_lock = NULL, operation_op_id = NULL, updated_at = ? WHERE credential_id = ? AND operation_op_id = ?", [tx.now, credentialId, op.operationId]);
        });
      } catch (_e) {}
      return publicError(causeCode || 'cleanup_failed', {
        credentialId: credentialId,
        operation: opSummary(registry.getOperation(op.operationId)),
        status: 'cleanup_pending'
      });
    }
    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur || cur.phase === 'completed') return;
        const actions = addAction(JSON.parse(cur.completed_actions || '[]'), 'unactivated_secret_removed:' + targetVersion);
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'failed', status = 'failed', completed_actions = ?, pending_actions = ?, last_error = ?, updated_at = ?, completed_at = ? WHERE operation_id = ? AND phase != 'completed'",
          [JSON.stringify(actions), JSON.stringify([]), JSON.stringify(sanitizeErr(causeCode || 'rotate_failed')), tx.now, tx.now, op.operationId]
        );
        tx.run("UPDATE ai_credentials SET operation_lock = NULL, operation_op_id = NULL, updated_at = ? WHERE credential_id = ? AND operation_op_id = ?", [tx.now, credentialId, op.operationId]);
      });
    } catch (_e) {
      return publicError('coordination_unavailable');
    }
    return publicError(causeCode || 'rotate_failed', { credentialId: credentialId, operation: opSummary(registry.getOperation(op.operationId)) });
  }

  async function cleanupOldRotateVersion(op) {
    const snapshot = op.operationSnapshot || {};
    const credentialId = op.credentialId;
    const fromVersion = Number(snapshot.fromVersion);
    const targetVersion = Number(op.targetCredentialVersion);

    if (op.phase === 'cleanup_pending' && snapshot.activeVersion !== targetVersion) {
      // Cleanup pending for unactivated new version (failed-stage cleanup): retry remove new version.
      const curCred = registry.getCredential(credentialId);
      if (curCred && Number(curCred.activeSecretVersion) !== targetVersion) {
        return rotateCleanupUnactivated(op, op.lastError && op.lastError.code ? op.lastError.code : 'rotate_failed');
      }
    }

    // version_switched / old_secret_deleting / cleanup_pending(active==target):
    // wait for old-version valid leases to hit zero in one tx, then advance to old_secret_deleting.
    let gate;
    try {
      gate = registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur) return { ok: false, reason: 'operation_not_found' };
        if (cur.phase === 'completed') return { ok: true, phase: 'completed' };
        const cred = tx.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [credentialId]);
        if (!cred) return { ok: false, reason: 'credential_not_found' };
        if (Number(cred.active_secret_version) !== targetVersion) return { ok: false, reason: 'credential_state_conflict' };
        const count = leaseManager.countValidLeasesInTx(tx, credentialId, tx.now, fromVersion);
        if (count > 0) return { ok: true, phase: cur.phase, waiting: true, validLeases: count };
        if (cur.phase === 'version_switched' || cur.phase === 'cleanup_pending') {
          const upd = tx.run(
            "UPDATE ai_credential_operations SET phase = 'old_secret_deleting', status = 'in_progress', completed_actions = ?, pending_actions = ?, updated_at = ? WHERE operation_id = ? AND phase IN ('version_switched','cleanup_pending')",
            [
              JSON.stringify(addAction(JSON.parse(cur.completed_actions || '[]'), 'leases_drained:old_version')),
              JSON.stringify(['cleanup_old_secret:v' + fromVersion]),
              tx.now, op.operationId
            ]
          );
          if (Number(upd && upd.changes) !== 1) throw Object.assign(new Error('phase_update_conflict'), { aiCode: 'phase_update_conflict' });
          return { ok: true, phase: 'old_secret_deleting', waiting: false, validLeases: 0 };
        }
        return { ok: true, phase: cur.phase, waiting: false, validLeases: 0 };
      });
    } catch (e) {
      return publicError(e && e.aiCode ? e.aiCode : 'coordination_unavailable', { operation: opSummary(registry.getOperation(op.operationId)) });
    }
    if (!gate || !gate.ok) return publicError(gate && gate.reason ? gate.reason : 'coordination_unavailable');
    if (gate.phase === 'completed') {
      return operationResult(registry.getOperation(op.operationId), { credentialId: credentialId, credential: cleanMeta(registry.getCredential(credentialId)) });
    }
    if (gate.waiting) {
      return {
        ok: true,
        waiting: true,
        reasonCode: 'waiting_for_leases',
        validLeases: gate.validLeases,
        credentialId: credentialId,
        operation: opSummary(registry.getOperation(op.operationId))
      };
    }

    // Committed old_secret_deleting: delete old version only.
    const rm = await secretStore.removeSecret(credentialId, fromVersion);
    if (!rm || !rm.ok) {
      try {
        registry.tx(function (tx) {
          const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
          if (!cur || cur.phase === 'completed') return;
          tx.run(
            "UPDATE ai_credential_operations SET phase = 'cleanup_pending', status = 'pending', pending_actions = ?, last_error = ?, updated_at = ? WHERE operation_id = ? AND phase != 'completed'",
            [JSON.stringify(['cleanup_old_secret:v' + fromVersion]), JSON.stringify(sanitizeErr((rm && rm.errorCode) || 'old_secret_delete_failed')), tx.now, op.operationId]
          );
          tx.run("UPDATE ai_credentials SET operation_lock = NULL, operation_op_id = NULL, updated_at = ? WHERE credential_id = ? AND operation_op_id = ?", [tx.now, credentialId, op.operationId]);
        });
      } catch (_e) {}
      return publicError((rm && rm.errorCode) || 'old_secret_delete_failed', {
        credentialId: credentialId,
        status: 'cleanup_pending',
        operation: opSummary(registry.getOperation(op.operationId))
      });
    }
    try {
      registry.tx(function (tx) {
        const cur = tx.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [op.operationId]);
        if (!cur || cur.phase === 'completed') return;
        const actions = addAction(addAction(JSON.parse(cur.completed_actions || '[]'), 'secret_version_deleted:v' + fromVersion), 'operation_completed');
        const nextSnapshot = Object.assign({}, cur.operation_snapshot ? JSON.parse(cur.operation_snapshot) : {}, { activeVersion: targetVersion });
        tx.run(
          "UPDATE ai_credential_operations SET phase = 'completed', status = 'completed', operation_snapshot = ?, completed_actions = ?, pending_actions = ?, last_error = NULL, updated_at = ?, completed_at = ? WHERE operation_id = ? AND phase != 'completed'",
          [JSON.stringify(nextSnapshot), JSON.stringify(actions), JSON.stringify([]), tx.now, tx.now, op.operationId]
        );
        tx.run("UPDATE ai_credentials SET operation_lock = NULL, operation_op_id = NULL, updated_at = ? WHERE credential_id = ?", [tx.now, credentialId]);
      });
    } catch (_e) {
      return publicError('coordination_unavailable');
    }
    return operationResult(registry.getOperation(op.operationId), {
      credentialId: credentialId,
      credential: cleanMeta(registry.getCredential(credentialId)),
      verificationState: 'stale'
    });
  }

  // ---------- unified recovery ----------

  function recoverOperation(operationId, recoverOpts) {
    // Repair 006 / R6：与在线语音 replaceRecovery 共用进程内恢复互斥锁（可重入）。
    return recoveryCoord.runWithRecoveryMutex(function () {
      return recoverOperationImpl(operationId, recoverOpts);
    });
  }

  async function recoverOperationImpl(operationId, recoverOpts) {
    const ro = recoverOpts && typeof recoverOpts === 'object' ? recoverOpts : {};
    const signalRaw = ro.signal !== undefined ? ro.signal : ro.abortSignal;
    const signal = isAbortSignalLike(signalRaw) ? signalRaw : null;
    const op = registry.getOperation(operationId);
    if (!op) return publicError('operation_not_found');
    // Repair 009：手动 recoverOperation 必须与自动恢复一致，先做 replaceRecovery 协调判断；
    //   读取失败/结构异常一律 fail-closed defer，命中未完成替换目标则 defer 给 replaceRecovery，
    //   在产生任何副作用之前返回。
    let manualReplaceTargets = null;
    try {
      manualReplaceTargets = recoveryCoord.collectReplaceCoordinationTargets(store, registry);
      if (!manualReplaceTargets || manualReplaceTargets.ok !== true) {
        return publicError((manualReplaceTargets && manualReplaceTargets.reasonCode) || 'operation_state_read_failed', {
          operationId: op.operationId,
          deferred: true,
          waiting: true
        });
      }
    } catch (_e) {
      return publicError('operation_state_read_failed', {
        operationId: op.operationId,
        deferred: true,
        waiting: true
      });
    }
    if (recoveryCoord.isOperationDeferredByReplaceRecovery(op, manualReplaceTargets)) {
      return publicError('replace_recovery_pending', {
        operationId: op.operationId,
        deferred: true,
        waiting: true
      });
    }
    if (ro.expectedCredentialId !== undefined && String(op.credentialId || '') !== String(ro.expectedCredentialId)) {
      return publicError('operation_ownership_mismatch', { operationId: op.operationId });
    }
    if (ro.expectedKind !== undefined && String(op.kind || '') !== String(ro.expectedKind)) {
      return publicError('operation_kind_mismatch', { operationId: op.operationId });
    }
    if (op.phase === 'completed') {
      return operationResult(op, { credentialId: op.credentialId, alreadyCompleted: true });
    }
    const explicitSelection = ro.explicitSelection === true;
    const credential = registry.getCredential(op.credentialId);
    const auth = authorizeOperationSecurity(op, credential, true);
    if (!auth.ok) {
      return publicError(auth.reasonCode, { credentialId: op.credentialId, operation: opSummary(op) });
    }
    if (!explicitSelection) {
      const ambiguityError = checkGlobalAmbiguity(op);
      if (ambiguityError) return ambiguityError;
    }
    if (op.kind === 'migration') {
      const snapshot = op.operationSnapshot || {};
      const lockKey = legacyLockKeyForSource(snapshot.sourceKind, snapshot.sourceProviderId);
      // Recovery must hold the same Legacy Lock before re-reading the legacy
      // slot and across write/verify/activate/bind/compensate. Re-read the op
      // inside the lock because another worker may have completed it.
      return runWithLegacyLock(lockKey, signal, function () {
        return recoverOperationLocked(operationId, signal, explicitSelection);
      });
    }
    return recoverOperationLocked(operationId, signal, explicitSelection);
  }

  // Global ambiguity check shared by startup auto-recovery and internal
  // revoke/delete resume. Manual explicit selection skips only this check; the
  // security gate (source/ownership/confirmation) always applies.
  function checkGlobalAmbiguity(op) {
    const all = registry.listRecoverableOperations();
    const summaries = classifyPendingOperations(all, function (id) {
      return id ? registry.getCredential(id) : null;
    }, catalog);
    const mine = summaries.find(function (s) { return s.operationId === op.operationId; });
    if (mine && mine.matchState === 'ambiguous_pending') {
      return publicError('ambiguous_pending', {
        operationId: op.operationId,
        credentialId: op.credentialId,
        candidateOperationIds: mine.candidateOperationIds || []
      });
    }
    return null;
  }

  async function recoverOperationLocked(operationId, runSignal, explicitSelection) {
    const signal = isAbortSignalLike(runSignal) ? runSignal : null;
    const op = registry.getOperation(operationId);
    if (!op) return publicError('operation_not_found');
    if (op.phase === 'completed') {
      return operationResult(op, { credentialId: op.credentialId, alreadyCompleted: true });
    }
    // Re-run the shared security gate inside the Legacy Lock because another
    // worker may have changed the credential/operation while waiting.
    const credential = registry.getCredential(op.credentialId);
    const auth = authorizeOperationSecurity(op, credential, true);
    if (!auth.ok) {
      return publicError(auth.reasonCode, { credentialId: op.credentialId, operation: opSummary(op) });
    }
    if (explicitSelection !== true) {
      const ambiguityError = checkGlobalAmbiguity(op);
      if (ambiguityError) return ambiguityError;
    }
    switch (op.kind) {
      case 'migration':
        if (op.phase === 'compensating') return compensateMigration(op, op.lastError && op.lastError.code ? op.lastError.code : 'compensation_resume');
        if (op.phase === 'failed') return publicError(op.lastError && op.lastError.code ? op.lastError.code : 'migration_failed', { operation: opSummary(op) });
        if (op.phase === 'prepared' || op.phase === 'secret_written' || op.phase === 'secret_verified' || op.phase === 'metadata_prepared' || op.phase === 'binding_committing') {
          return continueMigration(operationId, undefined, signal);
        }
        return publicError('invalid_operation_phase');
      case 'delete':
        return continueDelete(operationId);
      case 'revoke':
        return continueRevoke(operationId);
      case 'rotate':
        return continueRotate(operationId, undefined);
      default:
        return publicError('invalid_operation_kind');
    }
  }

  function recoverAllOperations() {
    // Repair 006 / R6：与 Manager.recoverPendingReplacements 共用同一恢复互斥锁。
    return recoveryCoord.runWithRecoveryMutex(function () {
      return recoverAllOperationsImpl();
    });
  }

  async function recoverAllOperationsImpl() {
    const ops = registry.listRecoverableOperations();
    const results = [];
    // Repair 006 / R6：启动自动恢复前与 replaceRecovery 联合判断（opId / replacesOperationId /
    //   旧凭据 / 新凭据 / 绑定）；属于未完成替换流程的 operation 交给 replaceRecovery 处理。
    let replaceTargets = null;
    let replaceCoordinationUnavailable = false;
    let replaceCoordinationReason = null;
    // Repair 008 / NEW-005：必须无条件查询协调存储状态。store 为 null/不可用、
    //   缺少读取方法、读取抛错或坏数据都必须 fail-closed，绝不能因为 if (store)
    //   守卫而跳过协调并放开自动恢复。
    try {
      replaceTargets = recoveryCoord.collectReplaceCoordinationTargets(store, registry);
      // Repair 007 / R6：读取/解析/结构失败不得当作“无 replaceRecovery 目标”。
      //   无法确认状态时所有候选 operation 安全 defer/阻断，避免交错恢复。
      if (!replaceTargets || replaceTargets.ok !== true) {
        replaceCoordinationUnavailable = true;
        replaceCoordinationReason = (replaceTargets && replaceTargets.reasonCode) || 'operation_state_read_failed';
        replaceTargets = null;
      }
    } catch (_e) {
      replaceCoordinationUnavailable = true;
      replaceCoordinationReason = 'operation_state_read_failed';
      replaceTargets = null;
    }
    // Startup auto-recovery is NOT a user selection. Gate every operation with
    // the same authoritative source/ownership/confirmation and real-resource
    // ambiguity rules used for pending summaries (shared pending-match module,
    // evaluated entirely in the main process before any side effect).
    const summaries = classifyPendingOperations(ops, function (id) {
      return id ? registry.getCredential(id) : null;
    }, catalog);
    const byCredential = new Map();
    for (const s of summaries) {
      const op = s.operation;
      if (!byCredential.has(op.credentialId)) byCredential.set(op.credentialId, []);
      byCredential.get(op.credentialId).push(s);
    }
    const ordered = Array.from(byCredential.keys()).sort();
    for (const credentialId of ordered) {
      const list = byCredential.get(credentialId).sort(function (a, b) { return String(a.operation.createdAt).localeCompare(String(b.operation.createdAt)); });
      for (const s of list) {
        const op = s.operation;
        if (replaceCoordinationUnavailable) {
          results.push({
            operationId: op.operationId,
            kind: op.kind,
            credentialId: op.credentialId,
            ok: false,
            skipped: true,
            deferred: true,
            reasonCode: replaceCoordinationReason || 'operation_state_read_failed',
            waiting: true
          });
          continue;
        }
        if (replaceTargets && recoveryCoord.isOperationDeferredByReplaceRecovery(op, replaceTargets)) {
          results.push({
            operationId: op.operationId,
            kind: op.kind,
            credentialId: op.credentialId,
            ok: false,
            skipped: true,
            deferred: true,
            reasonCode: 'replace_recovery_pending',
            waiting: true
          });
          continue;
        }
        if (!s.autoMatchable) {
          let reasonCode = s.reasonCode || 'not_recoverable';
          if (s.matchState === 'ambiguous_pending') reasonCode = 'ambiguous_pending';
          results.push({
            operationId: op.operationId,
            kind: op.kind,
            credentialId: op.credentialId,
            ok: false,
            skipped: true,
            reasonCode: reasonCode,
            waiting: false
          });
          continue;
        }
        let res;
        try {
          res = await recoverOperation(op.operationId, { source: 'startup' });
        } catch (e) {
          res = publicError('recovery_failed', { operation: opSummary(registry.getOperation(op.operationId)) });
        }
        results.push({ operationId: op.operationId, kind: op.kind, credentialId: op.credentialId, ok: !!(res && res.ok), reasonCode: res && res.reasonCode ? res.reasonCode : null, waiting: !!(res && res.waiting) });
      }
    }
    return {
      ok: !replaceCoordinationUnavailable,
      reasonCode: replaceCoordinationUnavailable ? replaceCoordinationReason : null,
      deferred: replaceCoordinationUnavailable === true,
      waiting: replaceCoordinationUnavailable === true,
      results: results
    };
  }

  // Startup consistency validation (read-only; repairs nothing silently).
  // Legitimate transitional states are not flagged: delete keeps bindings until
  // finalizeDeleteMeta, revoke keeps bindings for display/audit (0007 §3.4),
  // and in-flight leases on deleting/revoking/revoked stay valid until drained.
  async function validateConsistency() {
    const issues = [];
    const creds = registry.listCredentials();
    const byId = new Map(creds.map(function (c) { return [c.credentialId, c]; }));
    const recoverable = registry.listRecoverableOperations();
    const opsByCred = new Map();
    for (const op of recoverable) {
      if (!opsByCred.has(op.credentialId)) opsByCred.set(op.credentialId, []);
      opsByCred.get(op.credentialId).push(op);
    }
    function hasOp(credentialId, kind) {
      return (opsByCred.get(credentialId) || []).some(function (op) { return op.kind === kind; });
    }
    const bindings = registry.listBindings();
    for (const b of bindings) {
      const cred = byId.get(b.credentialRef.credentialId);
      if (!cred) { issues.push({ code: 'binding_dangling', credentialId: b.credentialRef.credentialId, consumerId: b.consumerId, capabilityId: b.capabilityId }); continue; }
      if (cred.issuer !== b.credentialRef.issuer) {
        issues.push({ code: 'binding_issuer_mismatch', credentialId: cred.credentialId, consumerId: b.consumerId, capabilityId: b.capabilityId });
      }
      if (cred.status !== 'active') {
        let explained = false;
        if (cred.status === 'revoked') explained = true; // retained for display/audit
        else if (cred.status === 'revoking' && hasOp(cred.credentialId, 'revoke')) explained = true;
        else if ((cred.status === 'deleting' || cred.status === 'delete_pending') && hasOp(cred.credentialId, 'delete')) explained = true;
        if (!explained) {
          issues.push({ code: 'binding_to_non_active', credentialId: cred.credentialId, status: cred.status, consumerId: b.consumerId, capabilityId: b.capabilityId });
        }
      }
    }
    for (const op of recoverable) {
      const cred = byId.get(op.credentialId);
      if (!cred) { issues.push({ code: 'operation_dangling', operationId: op.operationId, credentialId: op.credentialId }); continue; }
      if (op.kind === 'delete' && cred.status === 'active') issues.push({ code: 'delete_operation_on_active', operationId: op.operationId, credentialId: cred.credentialId });
      if (op.kind === 'delete' && cred.status === 'revoked') issues.push({ code: 'delete_operation_still_revoked', operationId: op.operationId, credentialId: cred.credentialId });
      if (op.kind === 'revoke' && cred.status === 'active') issues.push({ code: 'revoke_operation_on_active', operationId: op.operationId, credentialId: cred.credentialId });
      if (op.kind === 'migration' && cred.status === 'active' && op.phase !== 'binding_committing') {
        // pending_migration expected until final activation transaction; active with incomplete op is inconsistent.
        issues.push({ code: 'migration_incomplete_on_active', operationId: op.operationId, credentialId: cred.credentialId, phase: op.phase });
      }
      if ((op.kind === 'delete' || op.kind === 'revoke') && op.status === 'failed' && cred.status === 'active') {
        issues.push({ code: 'blocking_operation_failed_on_active', operationId: op.operationId, credentialId: cred.credentialId });
      }
    }
    const nowIso = registry.nowIso();
    const validLeases = registry.all(
      "SELECT lease_id, credential_id FROM ai_credential_leases WHERE status = 'active' AND expires_at > ?",
      [nowIso]
    );
    for (const l of validLeases) {
      const cred = byId.get(l.credential_id);
      const allowedStatuses = ['active', 'deleting', 'delete_pending', 'revoking', 'revoked'];
      if (!cred || allowedStatuses.indexOf(cred.status) < 0) {
        issues.push({ code: 'lease_on_unresolvable_credential', leaseId: l.lease_id, credentialId: l.credential_id, status: cred ? cred.status : null });
      }
    }
    for (const c of creds) {
      if (c.status === 'active' && (c.activeSecretVersion === null || c.activeSecretVersion === undefined)) {
        issues.push({ code: 'active_without_secret_version', credentialId: c.credentialId });
      } else if (c.status === 'active') {
        const rd = await secretStore.readSecret(c.credentialId, c.activeSecretVersion);
        if (!rd || !rd.ok) {
          issues.push({ code: 'active_secret_unreadable', credentialId: c.credentialId, version: c.activeSecretVersion });
        }
      }
    }
    for (const c of creds) {
      for (const r of registry.listVerifications(c.credentialId)) {
        if (r.invalidatedAt) continue;
        if (r.credentialVersion !== c.credentialVersion || r.scopeRevision !== c.scopeRevision || r.scopeFingerprint !== c.scopeFingerprint) {
          issues.push({ code: 'verification_not_invalidated_after_change', verificationId: r.verificationId, credentialId: r.credentialId });
        }
      }
    }
    return { ok: issues.length === 0, issues: issues };
  }

  return {
    statusForPhase: statusForPhase,
    bind: bind,
    unbind: unbind,
    impact: impact,
    updateScope: updateScope,
    updateAuthScheme: updateAuthScheme,
    adoptLegacy: adoptLegacy,
    createWithSecret: createWithSecret,
    rotate: rotate,
    revoke: revoke,
    delete: deleteCredential,
    recoverOperation: recoverOperation,
    recoverAllOperations: recoverAllOperations,
    validateConsistency: validateConsistency,
    opSummary: opSummary,
    cleanMeta: cleanMeta
  };
}

module.exports = {
  createCoordinator: createCoordinator,
  statusForPhase: statusForPhase,
  LLM_PROVIDER_TO_ISSUER: LLM_PROVIDER_TO_ISSUER
};
