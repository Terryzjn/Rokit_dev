'use strict';

// High-level facade for Phase 1 AI Capability Registry / Credential Reference.
// Main process only. Owns startup ordering (lease recovery -> operation recovery
// -> consistency validation -> open resolver), four-dimension status, legacy
// adoption wiring, secure secret input, verification records and sanitized IPC.

const catalog = require('./capability-catalog');
const { createRegistry, nowIso, computeScopeFingerprint, normalizeScope } = require('./registry');
const { createLeaseManager } = require('./lease-manager');
const { createSecretStore } = require('./secret-store');
const {
  createResolver,
  createLegacyLockManager,
  createLegacyVoiceSource,
  readLegacyVoiceStatus,
  readLegacyVoiceStatusFromStore,
  isLegacyCompatCapability,
  legacyCompatCapabilityIdForProvider,
  LEGACY_COMPAT_CAPABILITIES
} = require('./resolver');
const { createCoordinator } = require('./coordinator');
const {
  RECOVERABLE_PHASES,
  classifyOperation,
  markAmbiguity
} = require('./pending-match');
const { evaluatePolicy, statusCredentialDimension, SUPPORTED_AUTH_SCHEMES } = require('./policy');
const { createVoiceAutoReuse } = require('./voice-auto-reuse');

// Sensitive output keys are matched case/separator-insensitively (snake_case,
// camelCase, kebab-case) so nested provider errors and IPC echoes cannot leak
// secrets. Non-sensitive version metadata (activeSecretVersion / secretVersion)
// is explicitly preserved.
const SENSITIVE_NORMALIZED_KEYS = new Set([
  'secretref', 'secretvalue', 'newsecret', 'apikey', 'authorization',
  'accesstoken', 'refreshtoken', 'idtoken', 'password', 'passwd', 'token',
  'secret', 'clientsecret', 'appsecret', 'xapikey', 'xgoogapikey',
  'proxyauthorization', 'authheader', 'cookie', 'setcookie', 'credentialsecret'
]);
const PRESERVED_METADATA_KEYS = new Set(['activesecretversion', 'secretversion']);

const FORBIDDEN_INPUT_KEYS = ['apiKey', 'api_key', 'secretValue', 'authorization', 'Authorization', 'accessToken', 'refreshToken'];

// Operation recovery: narrow whitelist and state machine mirror. Recovery
// decisions always re-read the authoritative main-process operation row.
const OPERATION_ID_PATTERN = /^op_[A-Za-z0-9_-]{1,160}$/;
const RECOVER_CHANNEL_ALLOWED_KEYS = ['operationId', 'credentialId', 'capabilityId', 'consumerId'];
// Automatic text-key -> voice reuse accepts no secret and only an optional
// account-type hint coming from the already existing settings control.
const AUTO_REUSE_ALLOWED_KEYS = ['accountTypeHint'];
function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function normalizeSensitiveKey(key) {
  return String(key === undefined || key === null ? '' : key).replace(/[-_\s]/g, '').toLowerCase();
}

function isSensitiveOutputKey(key) {
  const norm = normalizeSensitiveKey(key);
  if (!norm) return false;
  if (PRESERVED_METADATA_KEYS.has(norm)) return false;
  if (SENSITIVE_NORMALIZED_KEYS.has(norm)) return true;
  if (norm.endsWith('apikey')) return true;
  if (norm.endsWith('accesstoken') || norm.endsWith('refreshtoken')) return true;
  if (norm.includes('password')) return true;
  if (norm.endsWith('authorization') || norm.endsWith('secretvalue') || norm.endsWith('secretref')) return true;
  return false;
}

function redactSensitiveString(value) {
  if (typeof value !== 'string' || !value) return value;
  let s = value;
  // Authorization header-like text.
  s = s.replace(/\b(Authorization\s*[:=]\s*)(?:Bearer|Basic|Token)?\s*[^\s,;]+/gi, '$1[REDACTED]');
  // Standalone auth scheme credentials.
  s = s.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]');
  s = s.replace(/\b(Basic)\s+[A-Za-z0-9+/=]+/gi, '$1 [REDACTED]');
  // URLs: strip userinfo and the entire query string (auth/query keys leak).
  s = s.replace(/\b((?:https?|wss?):\/\/)[^/@\s"'<>]+@/gi, '$1[REDACTED]@');
  s = s.replace(/\b((?:https?|wss?):\/\/[^\s"'<>?#]+)\?[^\s"'<>#]*/gi, '$1?[REDACTED]');
  // Non-URL sensitive query parameters.
  s = s.replace(/([?&](?:api[-_]?key|apikey|key|token|access[-_]?token|refresh[-_]?token|secret|client[-_]?secret|password|passwd|signature|sig|auth|authorization|x-api-key)=)[^&#\s"'<>]*/gi, '$1[REDACTED]');
  return s;
}

function stripSensitive(value, depth, seen) {
  const d = typeof depth === 'number' ? depth : 0;
  if (d > 12) return null;
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string') return redactSensitiveString(value);
  if (t !== 'object') return value;
  const seenSet = seen || new WeakSet();
  if (seenSet.has(value)) return '[Circular]';
  seenSet.add(value);
  try {
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Error) {
      const out = {
        name: value.name || 'Error',
        message: redactSensitiveString(String(value.message || ''))
      };
      if (value.code !== undefined) out.code = value.code;
      if (value.reasonCode !== undefined) out.reasonCode = value.reasonCode;
      for (const k of Object.keys(value)) {
        if (k === 'name' || k === 'message' || k === 'stack') continue;
        if (isSensitiveOutputKey(k)) continue;
        const v = value[k];
        if (typeof v === 'function') continue;
        out[k] = stripSensitive(v, d + 1, seenSet);
      }
      return out;
    }
    if (Array.isArray(value)) {
      return value.map(function (x) { return stripSensitive(x, d + 1, seenSet); });
    }
    const out = {};
    for (const k of Object.keys(value)) {
      if (isSensitiveOutputKey(k)) continue;
      const v = value[k];
      if (typeof v === 'function') continue;
      out[k] = stripSensitive(v, d + 1, seenSet);
    }
    return out;
  } finally {
    seenSet.delete(value);
  }
}

function findForbiddenInputKeys(obj) {
  if (!obj || typeof obj !== 'object') return [];
  const found = [];
  function walk(v, depth) {
    if (depth > 6 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach(function (x) { walk(x, depth + 1); }); return; }
    for (const k of Object.keys(v)) {
      if (FORBIDDEN_INPUT_KEYS.indexOf(k) >= 0) found.push(k);
      else walk(v[k], depth + 1);
    }
  }
  walk(obj, 0);
  return found;
}

function createAiCredentialService(options) {
  const o = options || {};
  const store = o.store;
  const clock = typeof o.now === 'function' ? o.now : function () { return Date.now(); };
  const nowFn = function () { return nowIso(clock); };
  const processInstanceId = typeof o.processInstanceId === 'string' && o.processInstanceId
    ? o.processInstanceId
    : ('proc_' + (typeof process !== 'undefined' && process.pid ? process.pid : 0));
  const secretStore = o.secretStore || createSecretStore({ backend: o.secretBackend });
  const legacyReader = o.legacyReader || null;
  const onCredentialRefChanged = typeof o.onCredentialRefChanged === 'function' ? o.onCredentialRefChanged : null;
  const registry = createRegistry({ store: store, now: clock });
  const leaseManager = createLeaseManager({
    registry: registry,
    processInstanceId: processInstanceId,
    ttlMs: o.leaseTtlMs
  });
  let resolverOpen = false;
  let openErrorCode = null;
  let initResult = null;
  let recoveredSummary = null;
  const recoverInFlight = new Set();

  // Legacy read coordination: one in-memory lock manager shared by the
  // Resolver, coordinator legacy reads/migrations and online TTS save/clear
  // mutations. Legacy reads never create a Registry credential or lease.
  const legacyAuditLog = [];
  const legacyAudit = typeof o.legacyAudit === 'function'
    ? o.legacyAudit
    : function (event) {
      legacyAuditLog.push(stripSensitive(event));
      if (legacyAuditLog.length > 200) legacyAuditLog.shift();
    };
  const legacyLockManager = createLegacyLockManager({
    timeoutMs: o.legacyLockTimeoutMs,
    audit: legacyAudit,
    now: clock
  });

  // The coordinator acquires the shared Legacy Lock around the entire
  // migration/recovery operation and therefore needs a raw (unlocked) reader.
  // Wrapping these reads with a second acquire on the same non-reentrant key
  // would deadlock until timeout. getLlmProviderId/getVoiceKeyStatus stay
  // metadata/dynamic delegations.
  const coordinatorLegacyReader = legacyReader ? {
    readVoiceKey: function (providerId) {
      return legacyReader.readVoiceKey(providerId);
    },
    readLlmApiKey: function () {
      return legacyReader.readLlmApiKey();
    },
    getVoiceKeyStatus: function (providerId) {
      if (typeof legacyReader.getVoiceKeyStatus === 'function') return legacyReader.getVoiceKeyStatus(providerId);
      return readLegacyVoiceStatus(legacyReader, providerId);
    }
  } : null;
  if (coordinatorLegacyReader) {
    // Only surface getLlmProviderId when the underlying reader exposes it, so
    // reader fixtures/runtimes without provider metadata keep prior behavior.
    // A getter keeps late runtime overrides on the original reader visible.
    Object.defineProperty(coordinatorLegacyReader, 'getLlmProviderId', {
      enumerable: true,
      configurable: true,
      get: function () {
        return typeof legacyReader.getLlmProviderId === 'function' ? legacyReader.getLlmProviderId : undefined;
      }
    });
  }

  const resolver = createResolver({
    registry: registry,
    leaseManager: leaseManager,
    secretStore: secretStore,
    // Resolver receives the raw reader + shared lock manager (avoid double-lock).
    legacyReader: legacyReader,
    legacyLockManager: legacyLockManager,
    legacyAudit: legacyAudit,
    legacyLockTimeoutMs: o.legacyLockTimeoutMs,
    now: clock,
    isResolverOpen: function () { return resolverOpen; }
  });
  const coordinator = createCoordinator({
    registry: registry,
    store: store,
    leaseManager: leaseManager,
    secretStore: secretStore,
    legacyReader: coordinatorLegacyReader,
    legacyLockManager: legacyLockManager,
    legacyLockTimeoutMs: o.legacyLockTimeoutMs,
    legacyAudit: legacyAudit,
    now: clock
  });

  // Catalog-driven automatic reuse of the already saved AI model API Key for
  // same-issuer online speech capabilities. Never reads or returns secrets;
  // registration still goes through coordinator adoptLegacy/updateScope.
  const voiceAutoReuse = createVoiceAutoReuse({
    catalog: catalog,
    registry: registry,
    adoptLegacy: adoptLegacy,
    updateScope: updateScope,
    legacyReader: legacyReader
  });

  function notifyBindingChanged(capability, credentialRef, opts) {
    if (!onCredentialRefChanged || !capability || !catalog.isResolverSupported(capability)) return { ok: true };
    const o = opts || {};
    try {
      const hookRes = onCredentialRefChanged({
        capabilityId: capability.capabilityId,
        consumerId: capability.consumerId,
        providerId: capability.providerId,
        surface: capability.surface,
        credentialRef: credentialRef ? { credentialId: credentialRef.credentialId, issuer: credentialRef.issuer } : null,
        mirrorConfirm: o.mirrorConfirm === true
      });
      if (hookRes && typeof hookRes.then === 'function') {
        try { hookRes.catch(function () {}); } catch (_e) {}
        return { ok: false, mirrorReason: 'hook_async_unsupported' };
      }
      if (hookRes && hookRes.ok === false) {
        return { ok: false, mirrorReason: String(hookRes.reasonCode || hookRes.errorCode || 'mirror_failed') };
      }
      return { ok: true };
    } catch (_e) {
      return { ok: false, mirrorReason: 'hook_exception' };
    }
  }

  function mergeMirrorResult(res, mirror, extra) {
    if (!res || !res.ok) return res;
    if (!mirror || mirror.ok !== false) return res;
    const ex = extra || {};
    const out = Object.assign({}, res, {
      ok: false,
      reasonCode: 'credential_ref_mirror_failed',
      errorCode: 'credential_ref_mirror_failed',
      recoverable: true,
      bindingCommitted: true,
      retryAction: ex.retryAction || 'bind',
      mirrorReason: mirror.mirrorReason || 'mirror_failed'
    });
    if (ex.credentialId && !out.credentialId) out.credentialId = ex.credentialId;
    return out;
  }

  async function initialize() {
    if (!registry.available) {
      resolverOpen = false;
      openErrorCode = 'registry_unavailable';
      initResult = { ok: false, reasonCode: 'registry_unavailable' };
      return initResult;
    }
    const leaseRecovery = leaseManager.recoverLeases({ processInstanceId: processInstanceId, pid: typeof process !== 'undefined' && process.pid ? process.pid : null });
    const recovery = await coordinator.recoverAllOperations();
    // Repair 007 / ISS-004：协调层读取/解析/结构失败（recoverAllOperations 显式 ok:false）不得视为
    //   “无待恢复操作”的异常启动；保持 Resolver 关闭并暴露显式错误与可重试诊断。
    if (!recovery || recovery.ok !== true) {
      const recCode = (recovery && (recovery.reasonCode || recovery.errorCode)) || 'recovery_failed';
      recoveredSummary = {
        leaseRecovery: leaseRecovery,
        recovery: recovery && Array.isArray(recovery.results) ? recovery.results : [],
        consistency: null
      };
      resolverOpen = false;
      openErrorCode = recCode;
      initResult = { ok: false, reasonCode: recCode, retryable: true, recovery: recoveredSummary.recovery, consistency: null };
      return initResult;
    }
    const consistency = await coordinator.validateConsistency();
    recoveredSummary = {
      leaseRecovery: leaseRecovery,
      recovery: recovery.results,
      consistency: consistency
    };
    if (!consistency.ok) {
      resolverOpen = false;
      openErrorCode = 'consistency_failed';
      initResult = { ok: false, reasonCode: 'consistency_failed', recovery: recovery.results, consistency: consistency };
      return initResult;
    }
    resolverOpen = true;
    openErrorCode = null;
    initResult = { ok: true, reasonCode: 'ok', leaseRecovery: leaseRecovery, recovery: recovery.results, consistency: consistency };
    return initResult;
  }

  function isOpen() { return resolverOpen; }
  function getOpenError() { return openErrorCode; }
  function getInitResult() { return initResult; }
  function getRecoveredSummary() { return recoveredSummary; }

  // ---------- metadata-only views ----------

  function listCapabilities(filter) {
    const f = isPlainObject(filter) ? filter : {};
    const list = catalog.listCapabilities(f).filter(function (c) {
      if (f.pilot !== undefined && (c.pilot === true) !== (f.pilot === true)) return false;
      if (f.resolverSupported !== undefined && catalog.isResolverSupported(c) !== (f.resolverSupported === true)) return false;
      if (f.surface && c.surface !== f.surface) return false;
      if (f.issuer && c.issuer !== f.issuer) return false;
      return true;
    });
    return list.map(function (c) {
      return {
        catalogVersion: c.catalogVersion,
        capabilityId: c.capabilityId,
        issuer: c.issuer,
        surface: c.surface,
        consumerId: c.consumerId,
        providerId: c.providerId,
        apiProduct: c.apiProduct,
        authAdapter: c.authAdapter,
        authScheme: c.authScheme || c.authAdapter || null,
        providerAuthScheme: c.providerAuthScheme || c.authScheme || c.authAdapter || null,
        endpointProfile: c.endpointProfile ? Object.assign({}, c.endpointProfile) : null,
        officialAvailability: c.officialAvailability,
        implementationStatus: c.implementationStatus,
        implementationNotes: c.implementationNotes || '',
        pilot: c.pilot === true,
        resolverSupported: c.resolverSupported === true,
        legacyCompatible: c.legacyCompatible === true,
        reusable: c.reusable !== false,
        models: Array.isArray(c.models) ? c.models.slice() : [],
        voiceCount: c.voiceCount || 0,
        requirements: {
          requiredIssuers: c.requirements.requiredIssuers.slice(),
          forbiddenIssuers: c.requirements.forbiddenIssuers.slice(),
          regions: c.requirements.regions.slice(),
          workspaceRequired: c.requirements.workspaceRequired === true,
          allowedAccountTypes: c.requirements.allowedAccountTypes.slice(),
          requiredProducts: c.requirements.requiredProducts.slice(),
          endpointHosts: c.requirements.endpointHosts.slice()
        },
        lifecycle: c.lifecycle || null
      };
    });
  }

  function listCredentials(filter) {
    if (!registry.available) return [];
    return registry.listCredentials(isPlainObject(filter) ? filter : {}).map(function (c) {
      return stripSensitive(c);
    });
  }

  // Non-sensitive operation summary for renderer refresh/recovery. Never
  // includes secret material, secretRef, auth headers or snapshot contents.
  function summarizeOperation(op) {
    if (!op) return null;
    const snapshot = isPlainObject(op.operationSnapshot) ? op.operationSnapshot : {};
    const kind = String(op.kind || '');
    const phase = String(op.phase || '');
    const credential = (op.credentialId && registry.available) ? registry.getCredential(op.credentialId) : null;
    const classification = classifyOperation(op, credential, catalog);
    const opType = classification.opType;
    const ownership = classification.ownership;
    const providerId = ownership.providerId;
    const capabilityId = ownership.capabilityId;
    const consumerId = ownership.consumerId;
    const issuer = ownership.issuer;
    const sourceKind = ownership.sourceKind;
    const sourceKindValid = classification.sourceKindValid;
    const ownershipBindings = ownership.ownershipBindings;
    const ownershipState = ownership.ownershipState;
    const confirmationPersisted = ownership.confirmationPersisted;

    let validLeaseCount = 0;
    let waitingForLeases = false;
    if (credential && registry.available) {
      let leases = [];
      try { leases = leaseManager.listValidLeases(op.credentialId); } catch (_e) { leases = []; }
      if (kind === 'rotate') {
        const fromVersion = Number(snapshot.fromVersion);
        const targetVersion = Number(op.targetCredentialVersion !== null && op.targetCredentialVersion !== undefined
          ? op.targetCredentialVersion
          : snapshot.targetVersion);
        const oldLeases = leases.filter(function (l) { return Number(l.credential_version) === fromVersion; });
        validLeaseCount = oldLeases.length;
        waitingForLeases = (phase === 'version_switched' || phase === 'cleanup_pending' || phase === 'old_secret_deleting') &&
          Number(credential.activeSecretVersion) === targetVersion && oldLeases.length > 0;
      } else {
        validLeaseCount = leases.length;
        if (kind === 'delete') {
          waitingForLeases = (phase === 'waiting_for_leases' || phase === 'delete_pending') && leases.length > 0;
        } else if (kind === 'revoke') {
          waitingForLeases = (phase === 'revoked' || phase === 'revoke_pending') && leases.length > 0;
        }
      }
    }

    const inFlight = recoverInFlight.has(op.operationId);
    const phases = RECOVERABLE_PHASES[kind];
    const requiresConfirmation = classification.requiresConfirmation === true;
    let state;
    let recoverable;
    let recommendedAction;
    let reasonCode;
    if (phase === 'completed') {
      state = 'completed'; recoverable = false; recommendedAction = 'none'; reasonCode = 'operation_completed';
    } else if (phase === 'failed') {
      state = 'failed'; recoverable = false; recommendedAction = 'none'; reasonCode = kind + '_failed';
    } else if (inFlight) {
      state = 'in_progress'; recoverable = false; recommendedAction = 'wait'; reasonCode = 'operation_in_progress';
    } else if (!phases) {
      state = 'not_recoverable'; recoverable = false; recommendedAction = 'none'; reasonCode = 'invalid_operation_kind';
    } else if (phases.indexOf(phase) < 0) {
      state = 'not_recoverable'; recoverable = false; recommendedAction = 'none'; reasonCode = 'invalid_operation_phase';
    } else if (classification.reasonCode === 'invalid_source_kind') {
      state = 'not_recoverable'; recoverable = false; recommendedAction = 'none'; reasonCode = 'invalid_source_kind';
    } else if (waitingForLeases) {
      state = 'waiting_for_leases'; recoverable = true; recommendedAction = 'recover_operation'; reasonCode = 'waiting_for_leases';
    } else if (opType === 'adoptLegacy' || opType === 'delete' || opType === 'revoke') {
      state = 'needs_confirmation'; recoverable = true; recommendedAction = 'recover_operation'; reasonCode = 'confirmation_required';
    } else {
      state = 'recoverable'; recoverable = true; recommendedAction = 'recover_operation'; reasonCode = 'recoverable';
    }

    const lastErr = op.lastError;
    const lastErrorCode = lastErr && typeof lastErr === 'object'
      ? (lastErr.code || lastErr.reasonCode || null)
      : (typeof lastErr === 'string' && lastErr ? lastErr : null);

    // Pending match metadata for renderer auto-reuse. Only recoverable
    // operations with authoritative ownership and persisted confirmation (when
    // required) may be auto-matched; ambiguity is computed across candidates.
    const recoverableState = state === 'recoverable' || state === 'needs_confirmation' || state === 'waiting_for_leases';
    let matchState = 'not_applicable';
    let autoMatchable = false;
    if (phase !== 'completed' && phase !== 'failed' && classification.reasonCode === 'invalid_source_kind') {
      matchState = 'unmatchable';
    } else if (recoverableState) {
      if (classification.matchState === 'unmatchable') {
        matchState = 'unmatchable';
      } else if (classification.matchState === 'unique') {
        matchState = 'unique';
        autoMatchable = true;
      }
    }
    const safeBindings = ownershipBindings.map(function (b) {
      return {
        consumerId: String(b.consumerId || ''),
        capabilityId: String(b.capabilityId || ''),
        providerId: String(b.providerId || ''),
        issuer: String(b.issuer || '')
      };
    });

    return stripSensitive({
      operationId: op.operationId,
      operationType: opType,
      kind: kind,
      credentialId: op.credentialId || null,
      providerId: providerId || '',
      capabilityId: capabilityId || '',
      consumerId: consumerId || '',
      issuer: issuer || '',
      sourceKind: sourceKind,
      sourceKindValid: sourceKindValid,
      ownershipBindings: safeBindings,
      ownershipState: ownershipState,
      confirmationPersisted: confirmationPersisted,
      matchState: matchState,
      autoMatchable: autoMatchable,
      ambiguous: false,
      candidateCount: autoMatchable ? 1 : 0,
      candidateOperationIds: autoMatchable ? [op.operationId] : [],
      phase: phase,
      status: op.status || '',
      state: state,
      recoverable: recoverable,
      recommendedAction: recommendedAction,
      requiresConfirmation: requiresConfirmation,
      reasonCode: reasonCode,
      waitingForLeases: waitingForLeases,
      validLeaseCount: validLeaseCount,
      lastErrorCode: lastErrorCode,
      createdAt: op.createdAt || null,
      updatedAt: op.updatedAt || null,
      completedAt: op.completedAt || null,
      targetCredentialVersion: op.targetCredentialVersion === undefined ? null : op.targetCredentialVersion
    });
  }

  function summaryMatchesBinding(s, capabilityId, consumerId) {
    if (capabilityId && String(s.capabilityId || '') === String(capabilityId) &&
        (!consumerId || String(s.consumerId || '') === String(consumerId))) return true;
    if (consumerId && !capabilityId && String(s.consumerId || '') === String(consumerId)) return true;
    const bindings = Array.isArray(s.ownershipBindings) ? s.ownershipBindings : [];
    for (const b of bindings) {
      if (capabilityId && String(b.capabilityId || '') !== String(capabilityId)) continue;
      if (consumerId && String(b.consumerId || '') !== String(consumerId)) continue;
      if (capabilityId || consumerId) return true;
    }
    return false;
  }

  function listPendingOperations(filter) {
    if (!registry.available) return [];
    const f = isPlainObject(filter) ? filter : {};
    const all = [];
    for (const op of registry.listRecoverableOperations()) {
      const s = summarizeOperation(op);
      if (s) all.push(s);
    }
    // Shared full-context grouping: any shared context makes the candidate
    // set ambiguous so no arbitrary first/last entry can be auto-recovered.
    markAmbiguity(all);
    const out = [];
    for (const s of all) {
      if (f.credentialId && s.credentialId !== String(f.credentialId)) continue;
      if ((f.capabilityId || f.consumerId) && !summaryMatchesBinding(s, f.capabilityId || '', f.consumerId || '')) continue;
      out.push(s);
    }
    return stripSensitive(out);
  }

  async function recoverOperation(input) {
    if (!isPlainObject(input)) return publicError('invalid_request');
    for (const k of Object.keys(input)) {
      if (RECOVER_CHANNEL_ALLOWED_KEYS.indexOf(k) < 0) return publicError('unexpected_field');
    }
    const plain = assertNoPlaintext(input);
    if (plain) return plain;
    if (typeof input.operationId !== 'string' || !OPERATION_ID_PATTERN.test(input.operationId)) {
      return publicError('invalid_operation_id');
    }
    if (input.credentialId !== undefined && (typeof input.credentialId !== 'string' || !CREDENTIAL_ID_PATTERN.test(input.credentialId))) {
      return publicError('invalid_credential_id');
    }
    if (input.capabilityId !== undefined && (typeof input.capabilityId !== 'string' || !input.capabilityId.trim())) {
      return publicError('invalid_request');
    }
    if (input.consumerId !== undefined && (typeof input.consumerId !== 'string' || !input.consumerId.trim())) {
      return publicError('invalid_request');
    }
    if (!registry.available) return publicError('registry_unavailable');
    const op = registry.getOperation(input.operationId);
    if (!op) return publicError('operation_not_found');
    const summary = summarizeOperation(op);
    const authBindings = Array.isArray(summary.ownershipBindings) ? summary.ownershipBindings : [];
    // Reject any mismatch on fields that were supplied (keeps explicit wrong
    // ownership errors specific), then require complete ownership context.
    if (input.credentialId !== undefined && String(input.credentialId) !== String(op.credentialId || '')) {
      return publicError('operation_ownership_mismatch', { operationId: op.operationId });
    }
    if (input.capabilityId !== undefined) {
      const capOk = authBindings.length > 0
        ? authBindings.some(function (b) { return String(b.capabilityId || '') === String(input.capabilityId); })
        : false;
      if (authBindings.length > 0 && !capOk) {
        return publicError('operation_ownership_mismatch', { operationId: op.operationId });
      }
    }
    if (input.consumerId !== undefined) {
      const consOk = authBindings.length > 0
        ? authBindings.some(function (b) { return String(b.consumerId || '') === String(input.consumerId); })
        : false;
      if (authBindings.length > 0 && !consOk) {
        return publicError('operation_ownership_mismatch', { operationId: op.operationId });
      }
    }
    // Complete ownership context is mandatory; omitting fields never falls
    // back to operationId-only recovery.
    if (input.credentialId === undefined || input.capabilityId === undefined || input.consumerId === undefined) {
      return publicError('operation_ownership_required', { operationId: op.operationId });
    }
    if (authBindings.length === 0) {
      return publicError('operation_ownership_unavailable', { operationId: op.operationId });
    }
    const pairOk = authBindings.some(function (b) {
      return String(b.capabilityId || '') === String(input.capabilityId) &&
        String(b.consumerId || '') === String(input.consumerId);
    });
    if (!pairOk) {
      return publicError('operation_ownership_mismatch', { operationId: op.operationId });
    }
    // adoptLegacy may only resume an operation whose durable snapshot carries
    // main-process confirmation evidence. Ordinary recovery never grants or
    // fabricates that confirmation.
    if (summary.operationType === 'adoptLegacy' && summary.confirmationPersisted !== true) {
      return stripSensitive(Object.assign(publicError('confirmation_required'), {
        operationId: op.operationId,
        operationState: 'needs_confirmation',
        recoverable: true,
        operation: summary
      }));
    }
    if (summary.state === 'completed') {
      return { ok: true, alreadyCompleted: true, operationId: summary.operationId, operationState: 'completed', recoverable: false, operation: summary };
    }
    if (summary.state === 'in_progress') {
      return stripSensitive(Object.assign(publicError('operation_in_progress'), {
        operationId: summary.operationId, operationState: 'in_progress', recoverable: false, operation: summary
      }));
    }
    if (summary.state === 'failed' || summary.state === 'not_recoverable') {
      return stripSensitive(Object.assign(publicError(summary.reasonCode), {
        operationId: summary.operationId, operationState: summary.state, recoverable: false, operation: summary
      }));
    }

    recoverInFlight.add(op.operationId);
    let res = null;
    let thrown = null;
    try {
      res = await coordinator.recoverOperation(op.operationId, { explicitSelection: true, source: 'manual' });
    } catch (e) {
      thrown = e;
    } finally {
      recoverInFlight.delete(op.operationId);
    }
    const afterOp = registry.getOperation(op.operationId);
    const afterSummary = afterOp ? summarizeOperation(afterOp) : null;
    if (thrown) {
      const rawCode = thrown && (thrown.code || thrown.reasonCode) ? (thrown.code || thrown.reasonCode) : 'recovery_failed';
      const code = String(rawCode).slice(0, 120);
      return stripSensitive(Object.assign(publicError(code), {
        operationId: op.operationId,
        operationState: afterSummary ? afterSummary.state : 'failed',
        recoverable: afterSummary ? afterSummary.recoverable : false,
        operation: afterSummary
      }));
    }
    const resObj = isPlainObject(res) ? res : {};
    const waitingState = !!(afterSummary && afterSummary.state === 'waiting_for_leases');
    if (resObj.ok === true && resObj.waiting === true) {
      return stripSensitive(Object.assign({}, resObj, {
        ok: true, waiting: true, completed: false,
        operationId: op.operationId,
        operationState: 'waiting_for_leases',
        recoverable: true,
        recommendedAction: 'recover_operation',
        reasonCode: resObj.reasonCode || 'waiting_for_leases',
        operation: afterSummary
      }));
    }
    if (resObj.ok !== true) {
      const code = String(resObj.reasonCode || resObj.errorCode || (afterSummary && afterSummary.reasonCode) || 'recovery_failed');
      return stripSensitive(Object.assign({}, resObj, {
        ok: false,
        reasonCode: code,
        errorCode: resObj.errorCode || code,
        operationId: op.operationId,
        operationState: afterSummary ? afterSummary.state : 'failed',
        recoverable: afterSummary ? afterSummary.recoverable : false,
        operation: afterSummary || resObj.operation || null
      }));
    }
    if (waitingState) {
      return stripSensitive(Object.assign({}, resObj, {
        ok: true, waiting: true, completed: false,
        operationId: op.operationId,
        operationState: 'waiting_for_leases',
        recoverable: true,
        recommendedAction: 'recover_operation',
        reasonCode: 'waiting_for_leases',
        operation: afterSummary
      }));
    }
    if (afterOp && afterOp.phase === 'completed') {
      return stripSensitive(Object.assign({}, resObj, {
        ok: true,
        operationId: op.operationId,
        operationState: 'completed',
        operation: afterSummary
      }));
    }
    return stripSensitive(Object.assign({}, resObj, {
      ok: false,
      reasonCode: 'recovery_incomplete',
      errorCode: 'recovery_incomplete',
      operationId: op.operationId,
      operationState: afterSummary ? afterSummary.state : 'failed',
      recoverable: afterSummary ? afterSummary.recoverable : false,
      operation: afterSummary
    }));
  }

  function consumerStatus(input, context) {
    const inp = typeof input === 'string' ? { consumerId: input } : (isPlainObject(input) ? input : {});
    const ctx = isPlainObject(context) ? context : (isPlainObject(inp.context) ? inp.context : {});
    let capability = null;
    if (inp.capabilityId) capability = catalog.getCapability(String(inp.capabilityId));
    else if (inp.consumerId) capability = catalog.getCapabilityByConsumerId(String(inp.consumerId));
    if (!capability) {
      return { ok: false, reasonCode: 'capability_not_found', dimensions: null };
    }
    const dims = { capability: 'available', credential: 'not_configured', scope: 'not_evaluated', verification: 'unverified' };
    let reasonCode = null;
    let blocking = false;
    let scopeDetail = null;

    // A. Capability implementation status.
    if (capability.implementationStatus === 'not_implemented') {
      dims.capability = 'not_implemented'; reasonCode = 'capability_not_implemented'; blocking = true;
    } else if (capability.implementationStatus === 'deprecated') {
      dims.capability = 'deprecated'; reasonCode = 'capability_deprecated'; blocking = true;
    } else if (capability.implementationStatus === 'temporarily_unavailable') {
      dims.capability = 'temporarily_unavailable'; reasonCode = 'capability_temporarily_unavailable'; blocking = true;
    }

    // Explicit reference state (absent / cleared / invalid / valid). Metadata
    // only; no secret is ever read by consumerStatus.
    let explicitRef = null;
    let explicitRefInvalid = false;
    let explicitRefState = 'absent';
    if (Object.prototype.hasOwnProperty.call(inp, 'credentialRef')) {
      const rawRef = inp.credentialRef;
      if (rawRef === null) {
        explicitRefState = 'cleared';
      } else if (rawRef !== undefined) {
        if (!isPlainObject(rawRef)) {
          explicitRefInvalid = true;
        } else {
          const cid = typeof rawRef.credentialId === 'string' ? rawRef.credentialId.trim() : '';
          const iss = typeof rawRef.issuer === 'string' ? rawRef.issuer.trim() : '';
          if (!cid || !iss) explicitRefInvalid = true;
          else explicitRef = { credentialId: cid, issuer: iss };
        }
        explicitRefState = explicitRefInvalid ? 'invalid' : 'valid';
      }
    } else if (typeof inp.credentialRefState === 'string' &&
        ['absent', 'cleared', 'invalid', 'valid'].indexOf(inp.credentialRefState) >= 0) {
      explicitRefState = inp.credentialRefState;
      if (explicitRefState === 'invalid') explicitRefInvalid = true;
    }
    if (inp.credentialRefInvalid === true) {
      explicitRefState = 'invalid';
      explicitRefInvalid = true;
      explicitRef = null;
    }

    const rawBinding = registry.available ? registry.getBinding(capability.consumerId, capability.capabilityId) : null;
    // Explicit clear suppresses any Registry binding for this consumer's
    // compatibility view, matching Resolver semantics.
    const binding = explicitRefState === 'cleared' ? null : rawBinding;
    let credentialRef = binding ? { credentialId: binding.credentialRef.credentialId, issuer: binding.credentialRef.issuer } : null;
    if (explicitRef) {
      // Explicit reference is authoritative and takes precedence over the
      // consumer's registry binding.
      credentialRef = explicitRef;
    } else if (explicitRefInvalid) {
      credentialRef = null;
    }

    const legacyCompatCapability = isLegacyCompatCapability(capability.capabilityId) && capability.pilot !== true;
    const legacyCompatMode = legacyCompatCapability && inp.includeLegacyStatus === true &&
      !explicitRef && !explicitRefInvalid && !binding;
    // Pilot / resolver-supported capability gate; capabilities outside that
    // scope are unavailable except the explicit legacy-compat metadata view.
    if (!catalog.isResolverSupported(capability) && !blocking && !legacyCompatMode) {
      dims.capability = 'not_pilot'; reasonCode = 'capability_not_pilot'; blocking = true;
    }

    // Automatic same-issuer reuse (metadata only; never reads a secret).
    let autoReuseCredential = null;
    let autoReuseFailed = null;
    if (capability.reusable === true && capability.implementationStatus === 'implemented' &&
        catalog.isResolverSupported(capability) && explicitRefState === 'absent' &&
        !explicitRefInvalid && !binding && registry.available) {
      let sameIssuer = [];
      try { sameIssuer = registry.listCredentials({ issuer: capability.issuer, status: 'active' }) || []; } catch (_e) { sameIssuer = []; }
      if (sameIssuer.length) {
        const matches = [];
        let firstFailure = null;
        for (const candidate of sameIssuer) {
          if (!candidate || !candidate.credentialId) continue;
          let integrity = { ok: true };
          try {
            const candScope = normalizeScope(candidate.scope || {});
            if (JSON.stringify(candScope.productScope) !== JSON.stringify(candScope.apiProducts)) {
              integrity = { ok: false, reasonCode: 'invalid_scope', scopeDetail: { field: 'product_scope', expected: candScope.apiProducts, actual: candScope.productScope } };
            } else if (candidate.scopeFingerprint !== computeScopeFingerprint(candidate.issuer, candScope, candidate.authScheme || null)) {
              integrity = { ok: false, reasonCode: 'scope_mismatch', scopeDetail: { field: 'scope_fingerprint', expected: 'matching fingerprint', actual: candidate.scopeFingerprint || null } };
            } else {
              const known = catalog.listApiProductsForIssuer ? catalog.listApiProductsForIssuer(candidate.issuer) : [];
              for (const product of candScope.apiProducts) {
                if (known.indexOf(product) < 0) {
                  integrity = { ok: false, reasonCode: 'invalid_product_scope', scopeDetail: { field: 'api_product', expected: known, actual: candScope.apiProducts } };
                  break;
                }
              }
            }
          } catch (_e) {
            integrity = { ok: false, reasonCode: 'invalid_scope', scopeDetail: null };
          }
          if (!integrity.ok) {
            if (!firstFailure) firstFailure = integrity;
            continue;
          }
          let others = [];
          try {
            others = registry.listBindings({ credentialId: candidate.credentialId })
              .filter(function (b) { return b && b.capabilityId !== capability.capabilityId; })
              .map(function (b) {
                const cap = catalog.getCapability(b.capabilityId);
                if (!cap) return { capabilityId: b.capabilityId, issuer: b.credentialRef && b.credentialRef.issuer, apiProduct: null, reusable: false };
                return { capabilityId: cap.capabilityId, issuer: cap.issuer, apiProduct: cap.apiProduct, reusable: cap.reusable === true };
              });
          } catch (_e) { others = []; }
          const candidatePolicy = evaluatePolicy({
            capability: capability,
            credential: candidate,
            credentialRef: { credentialId: candidate.credentialId, issuer: candidate.issuer },
            providerAuthScheme: inp.providerAuthScheme,
            context: ctx,
            otherBindings: others,
            autoReuse: true
          });
          if (candidatePolicy.ok) matches.push(candidate);
          else if (!firstFailure) firstFailure = candidatePolicy;
        }
        if (matches.length === 1) autoReuseCredential = matches[0];
        else if (matches.length > 1) {
          autoReuseFailed = { reasonCode: 'auto_reuse_ambiguous', message: '存在多个可自动复用的同供应商凭据', scopeDetail: null };
        } else {
          autoReuseFailed = firstFailure || { reasonCode: 'auto_reuse_unavailable', message: '未找到满足策略的同供应商凭据', scopeDetail: null };
        }
      }
    }
    if (autoReuseFailed) {
      dims.credential = 'active';
      dims.scope = autoReuseFailed.reasonCode;
      dims.verification = 'unverified';
      return {
        ok: true,
        capabilityId: capability.capabilityId,
        consumerId: capability.consumerId,
        providerId: capability.providerId,
        pilot: capability.pilot === true,
        resolverSupported: capability.resolverSupported === true,
        legacyCompatible: capability.legacyCompatible === true,
        credentialSource: 'auto-reuse',
        credentialRefState: explicitRefState,
        credentialRef: null,
        credentialStatus: null,
        credentialVersion: null,
        dimensions: dims,
        blocking: true,
        reasonCode: autoReuseFailed.reasonCode,
        scopeDetail: autoReuseFailed.scopeDetail || null,
        verificationState: 'unverified',
        verifiedUsable: false
      };
    }
    if (autoReuseCredential) {
      credentialRef = { credentialId: autoReuseCredential.credentialId, issuer: autoReuseCredential.issuer };
    }
    const autoReused = !!autoReuseCredential;

    const legacyStatusIn = isPlainObject(inp.legacyStatus) ? inp.legacyStatus : null;
    const legacyCandidate = !autoReused && !explicitRef && !explicitRefInvalid && !binding && inp.includeLegacyStatus === true &&
      (legacyCompatMode || catalog.isResolverSupported(capability));
    if (legacyCandidate && legacyStatusIn && legacyStatusIn.configured === true) {
      // Controlled legacy compatibility / pilot migration fallback: metadata
      // only, never a Registry credential, binding or lease.
      dims.capability = 'available';
      dims.credential = 'legacy';
      dims.scope = 'not_applicable';
      dims.verification = 'unverified';
      return {
        ok: true,
        capabilityId: capability.capabilityId,
        consumerId: capability.consumerId,
        providerId: capability.providerId,
        pilot: capability.pilot === true,
        resolverSupported: capability.resolverSupported === true,
        legacyCompatible: capability.legacyCompatible === true,
        legacy: true,
        credentialSource: 'legacy-compat',
        credentialRefState: explicitRefState,
        credentialRef: null,
        credentialStatus: null,
        credentialVersion: null,
        dimensions: dims,
        blocking: false,
        reasonCode: null,
        scopeDetail: null,
        verificationState: dims.verification,
        verifiedUsable: false
      };
    }

    // B. Credential status.
    let credential = null;
    if (explicitRefInvalid) {
      dims.credential = 'invalid_ref';
      if (!blocking) { reasonCode = 'invalid_credential_ref'; blocking = true; }
      credentialRef = null;
    } else if (!credentialRef || !credentialRef.credentialId) {
      dims.credential = 'not_configured';
      if (!blocking) { reasonCode = 'not_configured'; blocking = true; }
    } else {
      credential = registry.getCredential(credentialRef.credentialId);
      if (!credential) {
        if (explicitRef && !binding) {
          // Compatibility: an explicit ref to a never-created credential with
          // no registry binding still reports not_configured, but remains
          // blocking and never falls back to legacy credentials.
          dims.credential = 'not_configured';
          if (!blocking) { reasonCode = 'not_configured'; blocking = true; }
        } else {
          dims.credential = 'missing';
          if (!blocking) { reasonCode = 'credential_not_found'; blocking = true; }
        }
      } else {
        dims.credential = statusCredentialDimension(credential.status);
        if (credential.status !== 'active' && !blocking) {
          reasonCode = 'credential_' + credential.status; blocking = true;
        }
      }
    }

    // C. Scope + issuer + product policy (uses policy evaluator only when credential exists).
    if (credential) {
      let integrity = { ok: true };
      try {
        const scope = normalizeScope(credential.scope || {});
        if (JSON.stringify(scope.productScope) !== JSON.stringify(scope.apiProducts)) {
          integrity = { ok: false, reasonCode: 'invalid_scope', scopeDetail: { field: 'product_scope', expected: scope.apiProducts, actual: scope.productScope } };
        } else if (credential.scopeFingerprint !== computeScopeFingerprint(credential.issuer, scope, credential.authScheme || null)) {
          integrity = { ok: false, reasonCode: 'scope_mismatch', scopeDetail: { field: 'scope_fingerprint', expected: 'matching fingerprint', actual: credential.scopeFingerprint || null } };
        } else {
          const known = catalog.listApiProductsForIssuer ? catalog.listApiProductsForIssuer(credential.issuer) : [];
          for (const product of scope.apiProducts) {
            if (known.indexOf(product) < 0) {
              integrity = { ok: false, reasonCode: 'invalid_product_scope', scopeDetail: { field: 'api_product', expected: known, actual: scope.apiProducts } };
              break;
            }
          }
        }
      } catch (_e) {
        integrity = { ok: false, reasonCode: 'invalid_scope', scopeDetail: null };
      }
      let policy;
      if (!integrity.ok) {
        policy = { ok: false, reasonCode: integrity.reasonCode, scopeDetail: integrity.scopeDetail || null };
      } else {
        let others = [];
        try {
          others = registry.listBindings({ credentialId: credential.credentialId })
            .filter(function (b) { return b && b.capabilityId !== capability.capabilityId; })
            .map(function (b) {
              const cap = catalog.getCapability(b.capabilityId);
              if (!cap) return { capabilityId: b.capabilityId, issuer: b.credentialRef && b.credentialRef.issuer, apiProduct: null, reusable: false };
              return { capabilityId: cap.capabilityId, issuer: cap.issuer, apiProduct: cap.apiProduct, reusable: cap.reusable === true };
            });
        } catch (_e) { others = []; }
        policy = evaluatePolicy({ capability: capability, credential: credential, credentialRef: credentialRef, providerAuthScheme: inp.providerAuthScheme, context: ctx, otherBindings: others, autoReuse: autoReused === true });
      }
      if (!blocking) {
        if (policy.ok) { dims.scope = 'matched'; }
        else { dims.scope = policy.reasonCode; reasonCode = policy.reasonCode; scopeDetail = policy.scopeDetail || null; blocking = true; }
      } else if (!policy.ok) {
        dims.scope = policy.reasonCode;
        if (!scopeDetail) scopeDetail = policy.scopeDetail || null;
      } else {
        dims.scope = 'matched';
      }
      // D. Verification bound to version/scope/context.
      const v = latestEffectiveVerification(credential, capability, ctx);
      dims.verification = v.state;
      if (v.record) dims.verificationRecordId = v.record.verificationId;
    } else {
      dims.scope = 'not_evaluated';
      dims.verification = 'unverified';
    }

    let credentialSource;
    if (autoReused) credentialSource = 'auto-reuse';
    else if (explicitRefInvalid || explicitRef) credentialSource = 'explicit-ref';
    else if (credentialRef && binding) credentialSource = 'registry-binding';
    else if (legacyCompatCapability) credentialSource = 'legacy-compat';
    else credentialSource = 'unconfigured';

    return {
      ok: true,
      capabilityId: capability.capabilityId,
      consumerId: capability.consumerId,
      providerId: capability.providerId,
      pilot: capability.pilot === true,
      resolverSupported: capability.resolverSupported === true,
      legacyCompatible: capability.legacyCompatible === true,
      credentialSource: credentialSource,
      credentialRefState: explicitRefState,
      credentialRef: credentialRef,
      credentialStatus: credential ? credential.status : null,
      credentialVersion: credential ? credential.credentialVersion : null,
      dimensions: dims,
      blocking: blocking,
      reasonCode: reasonCode,
      scopeDetail: scopeDetail,
      verificationState: dims.verification,
      verifiedUsable: blocking === false && dims.verification === 'verified'
    };
  }

  function latestEffectiveVerification(credential, capability, context) {
    const ctx = isPlainObject(context) ? context : {};
    const records = registry.listVerifications(credential.credentialId, { capabilityId: capability.capabilityId });
    if (!records.length) return { state: 'unverified', record: null };
    const nowMs = Date.parse(nowFn());
    const expectedHost = canonicalEndpointHost(capability, context);
    const expectedRegion = credential.scope && credential.scope.region ? credential.scope.region : 'global';
    const expectedWorkspace = credential.scope && credential.scope.workspaceId !== undefined ? credential.scope.workspaceId : null;
    let sawExpired = false;
    let sawInvalidated = false;
    let sawMismatch = false;
    for (const r of records) {
      if (r.invalidatedAt) { sawInvalidated = true; continue; }
      if (r.credentialVersion !== credential.credentialVersion ||
          r.scopeRevision !== credential.scopeRevision ||
          r.scopeFingerprint !== credential.scopeFingerprint ||
          r.issuer !== credential.issuer ||
          r.providerId !== capability.providerId ||
          r.apiProduct !== capability.apiProduct ||
          r.region !== expectedRegion ||
          (r.workspaceId === undefined ? null : r.workspaceId) !== expectedWorkspace ||
          (expectedHost && r.endpointHost && r.endpointHost.toLowerCase() !== expectedHost)) {
        sawMismatch = true;
        continue;
      }
      if (r.result !== 'passed') continue;
      const testedMs = Date.parse(r.testedAt);
      const maxAgeMs = Number(r.maxAgeDays) * 86400000;
      if (!Number.isFinite(testedMs) || !Number.isFinite(maxAgeMs) || testedMs + maxAgeMs <= nowMs) {
        sawExpired = true;
        continue;
      }
      return { state: 'verified', record: r };
    }
    if (sawExpired) return { state: 'expired', record: null };
    if (sawInvalidated) return { state: 'invalidated', record: null };
    if (sawMismatch) return { state: 'unverified', record: null };
    return { state: 'unverified', record: null };
  }

  function canonicalEndpointHost(capability, context) {
    const hosts = capability.requirements && capability.requirements.endpointHosts;
    if (Array.isArray(hosts) && hosts.length) return String(hosts[0]).toLowerCase();
    if (isPlainObject(context) && typeof context.endpointHost === 'string' && context.endpointHost) return context.endpointHost.toLowerCase();
    return '';
  }

  // ---------- verification (main-process only; never exposed to renderer) ----------

  function recordVerification(input) {
    if (!registry.available) return { ok: false, reasonCode: 'registry_unavailable' };
    const inp = isPlainObject(input) ? input : {};
    const cred = registry.getCredential(inp.credentialId);
    if (!cred) return { ok: false, reasonCode: 'credential_not_found' };
    if (cred.status !== 'active') return { ok: false, reasonCode: 'credential_' + cred.status };
    const capability = catalog.getCapability(inp.capabilityId);
    if (!capability) return { ok: false, reasonCode: 'capability_not_found' };
    if (capability.issuer !== cred.issuer) return { ok: false, reasonCode: 'issuer_mismatch' };
    const result = inp.result === 'passed' ? 'passed' : (inp.result === 'failed' ? 'failed' : null);
    if (!result) return { ok: false, reasonCode: 'invalid_verification_result' };
    const ctx = isPlainObject(inp.context) ? inp.context : {};
    const endpointHost = typeof inp.endpointHost === 'string' && inp.endpointHost
      ? inp.endpointHost.toLowerCase()
      : canonicalEndpointHost(capability, ctx);
    const region = typeof inp.region === 'string' && inp.region ? inp.region : ((cred.scope && cred.scope.region) || 'global');
    const workspaceId = inp.workspaceId !== undefined ? inp.workspaceId : (cred.scope ? cred.scope.workspaceId : null);
    const model = typeof inp.model === 'string' ? inp.model : (typeof ctx.model === 'string' ? ctx.model : (capability.models && capability.models[0]) || '');
    const testedAt = inp.testedAt ? new Date(inp.testedAt).toISOString() : nowFn();
    const maxAgeDays = Number.isInteger(inp.maxAgeDays) && inp.maxAgeDays > 0 ? inp.maxAgeDays : 30;
    if (result === 'passed' && cred.scopeFingerprint !== registry.computeScopeFingerprint(cred.issuer, cred.scope, cred.authScheme || null)) {
      return { ok: false, reasonCode: 'scope_mismatch' };
    }
    const rec = registry.addVerification({
      credentialId: cred.credentialId,
      credentialVersion: cred.credentialVersion,
      scopeRevision: cred.scopeRevision,
      scopeFingerprint: cred.scopeFingerprint,
      issuer: cred.issuer,
      capabilityId: capability.capabilityId,
      providerId: capability.providerId,
      apiProduct: capability.apiProduct,
      endpointHost: endpointHost,
      region: region,
      workspaceId: workspaceId === undefined ? null : workspaceId,
      model: model,
      testedAt: testedAt,
      result: result,
      errorCategory: inp.errorCategory || null,
      rawProviderCode: inp.rawProviderCode || null,
      sanitizedReason: inp.sanitizedReason || null,
      requestId: inp.requestId || null,
      maxAgeDays: maxAgeDays
    });
    return { ok: true, verification: stripSensitive(rec) };
  }

  // ---------- mutation wrappers with sanitized output ----------

  async function adoptLegacy(input) {
    const inp = isPlainObject(input) ? input : {};
    const res = await coordinator.adoptLegacy(inp);
    if (res && res.ok) {
      const cap = catalog.getCapability(inp.targetCapabilityId || inp.capabilityId);
      const mirror = notifyBindingChanged(cap, { credentialId: res.credentialId, issuer: cap ? cap.issuer : null }, { mirrorConfirm: inp.mirrorConfirm === true });
      const merged = mergeMirrorResult(res, mirror, { credentialId: res.credentialId, retryAction: 'bind' });
      return stripSensitive(merged);
    }
    return stripSensitive(res);
  }

  function bind(input) {
    const inp = isPlainObject(input) ? input : {};
    const res = coordinator.bind(inp);
    if (res && res.ok) {
      const cap = catalog.getCapability(inp.capabilityId);
      const ref = res.bindingSummary && res.bindingSummary.credentialRef
        ? res.bindingSummary.credentialRef
        : (inp.credentialRef || (inp.credentialId ? { credentialId: inp.credentialId, issuer: inp.issuer || null } : null));
      const mirror = notifyBindingChanged(cap, ref, { mirrorConfirm: inp.mirrorConfirm === true });
      const merged = mergeMirrorResult(res, mirror, { credentialId: ref && ref.credentialId, retryAction: 'bind' });
      return stripSensitive(merged);
    }
    return stripSensitive(res);
  }

  function unbind(input) {
    const inp = isPlainObject(input) ? input : {};
    const res = coordinator.unbind(inp);
    if (res && res.ok) {
      const cap = catalog.getCapability(inp.capabilityId);
      const mirror = notifyBindingChanged(cap, null, { mirrorConfirm: inp.mirrorConfirm === true });
      const merged = mergeMirrorResult(res, mirror, { retryAction: 'unbind' });
      return stripSensitive(merged);
    }
    return stripSensitive(res);
  }

  function impact(credentialId, action) {
    return stripSensitive(coordinator.impact(credentialId, action));
  }

  function updateScope(input) {
    return stripSensitive(coordinator.updateScope(input));
  }

  const UPDATE_AUTH_SCHEME_ALLOWED_KEYS = ['credentialId', 'authScheme'];
  const CREDENTIAL_ID_PATTERN = /^cred_[A-Za-z0-9_-]{1,120}$/;

  function publicError(code, extra) {
    return Object.assign({ ok: false, reasonCode: code, errorCode: code }, extra || {});
  }

  // The requested AuthScheme must be explicitly declared by current Catalog
  // capabilities (authScheme AND authAdapter must agree) for the credential's
  // issuer and all API products already in its scope. This never widens scope.
  function catalogSchemesForCredential(cred) {
    const scope = normalizeScope(cred.scope || {});
    const products = scope.apiProducts.length ? scope.apiProducts : scope.productScope;
    const knownProducts = catalog.listApiProductsForIssuer(cred.issuer) || [];
    for (const p of products) {
      if (knownProducts.indexOf(p) < 0) {
        return publicError('invalid_product_scope', {
          message: '凭据作用域包含未知 API 产品',
          scopeDetail: { field: 'api_product', expected: knownProducts, actual: products }
        });
      }
    }
    const allowed = [];
    for (const c of catalog.listCapabilities({})) {
      if (!c || c.issuer !== cred.issuer) continue;
      if (products.length && products.indexOf(c.apiProduct) < 0) continue;
      const scheme = typeof c.authScheme === 'string' ? c.authScheme.trim() : '';
      const adapter = typeof c.authAdapter === 'string' ? c.authAdapter.trim() : '';
      if (!scheme || scheme !== adapter) continue;
      if (SUPPORTED_AUTH_SCHEMES.indexOf(scheme) < 0) continue;
      if (allowed.indexOf(scheme) < 0) allowed.push(scheme);
    }
    allowed.sort();
    return { ok: true, allowed: allowed };
  }

  function updateAuthScheme(input) {
    if (!isPlainObject(input)) return publicError('invalid_request');
    for (const k of Object.keys(input)) {
      if (UPDATE_AUTH_SCHEME_ALLOWED_KEYS.indexOf(k) < 0) return publicError('unexpected_field');
    }
    const plain = assertNoPlaintext(input);
    if (plain) return plain;
    const credentialId = input.credentialId;
    if (typeof credentialId !== 'string' || !CREDENTIAL_ID_PATTERN.test(credentialId)) {
      return publicError('invalid_credential_id');
    }
    if (!registry.available) return publicError('registry_unavailable');
    const cred = registry.getCredential(credentialId);
    if (!cred) return publicError('credential_not_found');
    if (cred.status === 'deleting' || cred.status === 'delete_pending' || cred.status === 'deleted') {
      return publicError('credential_' + cred.status);
    }
    const raw = input.authScheme;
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
    const compat = catalogSchemesForCredential(cred);
    if (!compat.ok) return stripSensitive(compat);
    if (compat.allowed.indexOf(nextScheme) < 0) {
      return publicError('auth_scheme_mismatch', {
        message: '认证方案与凭据所属 Issuer / API 产品不匹配',
        scopeDetail: { field: 'auth_scheme', expected: compat.allowed, actual: nextScheme }
      });
    }
    // Existing bindings, state lock, fingerprint, verification invalidation and
    // single-transaction update are enforced by coordinator.updateAuthScheme.
    return stripSensitive(coordinator.updateAuthScheme({ credentialId: credentialId, authScheme: nextScheme }));
  }

  async function secretInput(input) {
    const inp = isPlainObject(input) ? input : {};
    const action = inp.action;
    if (action !== 'create' && action !== 'rotate') {
      return { ok: false, reasonCode: 'invalid_action', errorCode: 'invalid_action' };
    }
    let res;
    if (action === 'create') {
      res = await coordinator.createWithSecret(inp);
    } else {
      res = await coordinator.rotate(inp);
    }
    if (res && res.ok) {
      const cap = action === 'create' ? catalog.getCapability(inp.capabilityId) : null;
      if (action === 'create' && res.credentialId) {
        const mirror = notifyBindingChanged(cap, { credentialId: res.credentialId, issuer: cap ? cap.issuer : null }, { mirrorConfirm: inp.mirrorConfirm === true });
        const merged = mergeMirrorResult(res, mirror, { credentialId: res.credentialId, retryAction: 'bind' });
        return stripSensitive(merged);
      }
    }
    return stripSensitive(res);
  }

  async function rotate(input) {
    const res = await coordinator.rotate(input);
    return stripSensitive(res);
  }

  async function revoke(input) {
    return stripSensitive(await coordinator.revoke(input));
  }

  async function remove(input) {
    const inp = isPlainObject(input) ? input : {};
    const credId = inp.credentialId;
    let bindingsBefore = [];
    try {
      if (credId && registry.available) bindingsBefore = registry.listBindings({ credentialId: credId });
    } catch (_e) { bindingsBefore = []; }
    const res = await coordinator.delete(inp);
    if (res && res.ok && credId && res.status === 'deleted') {
      let bindings = bindingsBefore;
      if (!bindings.length) {
        try { bindings = registry.listBindings({ credentialId: credId }); } catch (_e) { bindings = []; }
      }
      let mirrorFailure = null;
      for (const b of bindings) {
        const cap = catalog.getCapability(b.capabilityId);
        const mirror = notifyBindingChanged(cap, null, { mirrorConfirm: inp.mirrorConfirm === true });
        if (!mirrorFailure && mirror && mirror.ok === false) mirrorFailure = mirror;
      }
      if (mirrorFailure) {
        return stripSensitive(mergeMirrorResult(res, mirrorFailure, { retryAction: 'bind' }));
      }
    }
    return stripSensitive(res);
  }

  async function resolveForUse(input) {
    const res = await resolver.resolveForUse(input);
    if (!res || !res.ok) return stripSensitive(res);
    // Caller consumes secretValue directly (non-enumerable) and must call release().
    const out = {};
    for (const k of Object.keys(res)) out[k] = res[k];
    Object.defineProperty(out, 'secretValue', { value: res.secretValue, enumerable: false, writable: false, configurable: false });
    return out;
  }

  function preview(input) {
    return stripSensitive(resolver.preview(input));
  }

  // ---------- IPC ----------

  function assertNoPlaintext(input) {
    const keys = findForbiddenInputKeys(input);
    if (keys.length) return { ok: false, reasonCode: 'plaintext_secret_not_allowed', errorCode: 'plaintext_secret_not_allowed' };
    return null;
  }

  function registerIpc(ipcMain, ipcOptions) {
    const io = ipcOptions || {};
    const isTrusted = typeof io.isTrustedSender === 'function' ? io.isTrustedSender : null;
    // Repair 009 / N-A：可选主进程启动门禁（通道级）。异常/非法返回一律 fail-closed。
    const checkStartupGate = typeof io.checkStartupGate === 'function' ? io.checkStartupGate : null;
    const handlers = {
      'ai-capability:list': function (p) { return { ok: true, capabilities: listCapabilities(p) }; },
      'ai-credential:list': function (p) { const h = assertNoPlaintext(p); if (h) return h; return { ok: true, credentials: listCredentials(p), pendingOperations: listPendingOperations(p) }; },
      'ai-credential:status': function (p) {
        const h = assertNoPlaintext(p); if (h) return h;
        const inp = isPlainObject(p) ? p : {};
        if (inp.credentialId) {
          const cred = registry.getCredential(inp.credentialId);
          if (!cred) return { ok: false, reasonCode: 'credential_not_found' };
          return { ok: true, credential: stripSensitive(cred), verificationState: latestEffectiveVerification(cred, catalog.getCapability(inp.capabilityId) || { capabilityId: inp.capabilityId, providerId: cred.issuer, apiProduct: '', requirements: { endpointHosts: [] } }, inp.context || {}).state, pendingOperations: listPendingOperations({ credentialId: inp.credentialId }) };
        }
        const res = consumerStatus(inp, inp.context || {});
        if (res && res.ok) {
          const filter = {};
          if (res.capabilityId) filter.capabilityId = res.capabilityId;
          if (res.consumerId) filter.consumerId = res.consumerId;
          res.pendingOperations = listPendingOperations(filter);
        }
        return res;
      },
      'ai-credential:recover-operation': function (p) {
        if (!isPlainObject(p)) return { ok: false, reasonCode: 'invalid_request', errorCode: 'invalid_request' };
        for (const k of Object.keys(p)) if (RECOVER_CHANNEL_ALLOWED_KEYS.indexOf(k) < 0) return { ok: false, reasonCode: 'unexpected_field', errorCode: 'unexpected_field' };
        const h = assertNoPlaintext(p); if (h) return h;
        return recoverOperation(p);
      },
      'ai-credential:adopt-legacy': function (p) { const h = assertNoPlaintext(p); if (h) return h; return adoptLegacy(p); },
      'ai-credential:auto-reuse-voice': function (p) {
        const h = assertNoPlaintext(p); if (h) return h;
        if (p !== undefined && p !== null && !isPlainObject(p)) return { ok: false, reasonCode: 'invalid_request', errorCode: 'invalid_request' };
        const inp = isPlainObject(p) ? p : {};
        for (const k of Object.keys(inp)) {
          if (AUTO_REUSE_ALLOWED_KEYS.indexOf(k) < 0) return { ok: false, reasonCode: 'unexpected_field', errorCode: 'unexpected_field' };
        }
        return voiceAutoReuse.run(inp);
      },
      'ai-credential:bind': function (p) { const h = assertNoPlaintext(p); if (h) return h; return bind(p); },
      'ai-credential:unbind': function (p) { const h = assertNoPlaintext(p); if (h) return h; return unbind(p); },
      'ai-credential:secret-input': function (p) {
        if (!isPlainObject(p)) return { ok: false, reasonCode: 'invalid_request' };
        const action = p.action;
        if (action !== 'create' && action !== 'rotate') return { ok: false, reasonCode: 'invalid_action' };
        if (typeof p.newSecret !== 'string') return { ok: false, reasonCode: 'secret_invalid_type' };
        if (action === 'create') {
          const allowed = ['action', 'capabilityId', 'newSecret', 'issuer', 'label', 'scope', 'productScopeConfirm', 'opId', 'apiProduct', 'authScheme', 'providerId', 'consumerId'];
          for (const k of Object.keys(p)) if (allowed.indexOf(k) < 0) return { ok: false, reasonCode: 'unexpected_field' };
        } else {
          const allowed = ['action', 'credentialId', 'newSecret', 'opId'];
          for (const k of Object.keys(p)) if (allowed.indexOf(k) < 0) return { ok: false, reasonCode: 'unexpected_field' };
        }
        return secretInput(p);
      },
      'ai-credential:update-scope': function (p) { const h = assertNoPlaintext(p); if (h) return h; return updateScope(p); },
      'ai-credential:update-auth-scheme': function (p) { const h = assertNoPlaintext(p); if (h) return h; return updateAuthScheme(p); },
      'ai-credential:impact': function (p) { const h = assertNoPlaintext(p); if (h) return h; const inp = isPlainObject(p) ? p : {}; return impact(inp.credentialId, inp.action); },
      'ai-credential:revoke': function (p) { const h = assertNoPlaintext(p); if (h) return h; return revoke(p); },
      'ai-credential:delete': function (p) { const h = assertNoPlaintext(p); if (h) return h; return remove(p); }
    };
    for (const ch of Object.keys(handlers)) {
      try { ipcMain.removeHandler(ch); } catch (_e) {}
      ipcMain.handle(ch, async function (event, payload) {
        if (isTrusted && !isTrusted(event)) return { ok: false, reasonCode: 'unauthorized_sender', errorCode: 'unauthorized_sender' };
        if (checkStartupGate) {
          let gateRes;
          try {
            gateRes = checkStartupGate(ch);
          } catch (_e) {
            gateRes = { ok: false, reasonCode: 'startup_recovery_gate_invalid' };
          }
          if (!gateRes || gateRes.ok !== true) {
            const code = (gateRes && (gateRes.reasonCode || gateRes.errorCode)) || 'startup_recovery_gate_invalid';
            return { ok: false, reasonCode: code, errorCode: code, rejected: true };
          }
        }
        try {
          const res = await handlers[ch](payload);
          return stripSensitive(res);
        } catch (e) {
          return { ok: false, reasonCode: (e && e.code) || 'internal_error', errorCode: (e && e.code) || 'internal_error' };
        }
      });
    }
  }

  return {
    available: registry.available,
    registry: registry,
    leaseManager: leaseManager,
    secretStore: secretStore,
    resolver: resolver,
    coordinator: coordinator,
    initialize: initialize,
    isOpen: isOpen,
    getOpenError: getOpenError,
    getInitResult: getInitResult,
    getRecoveredSummary: getRecoveredSummary,
    listCapabilities: listCapabilities,
    listCredentials: listCredentials,
    listPendingOperations: listPendingOperations,
    recoverOperation: recoverOperation,
    consumerStatus: consumerStatus,
    recordVerification: recordVerification,
    adoptLegacy: adoptLegacy,
    autoReuseVoice: function (input) { return voiceAutoReuse.run(input); },
    voiceAutoReuse: voiceAutoReuse,
    bind: bind,
    unbind: unbind,
    impact: impact,
    updateScope: updateScope,
    updateAuthScheme: updateAuthScheme,
    secretInput: secretInput,
    rotate: rotate,
    revoke: revoke,
    delete: remove,
    resolveForUse: resolveForUse,
    preview: preview,
    acquireLegacyLock: function (key, opts) { return legacyLockManager.acquire(key, opts || {}); },
    legacyLockManager: legacyLockManager,
    legacyAuditLog: legacyAuditLog,
    legacyAudit: legacyAudit,
    registerIpc: registerIpc
  };
}

module.exports = {
  createAiCredentialService: createAiCredentialService,
  stripSensitive: stripSensitive
};
