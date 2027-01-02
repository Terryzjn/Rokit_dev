'use strict';

// Resolver: unique trusted plaintext entrance for online voice and pilot consumers.
// Order for managed credentials is mandatory:
//   capability gate -> explicit ref / registry binding -> scope integrity ->
//   policy pre-check -> lease -> read secret -> use -> release.
// Legacy compatibility is a separate, explicitly bounded branch:
//   - formal legacy-compat whitelist: only tts:aliyun-minimax.content;
//   - controlled pilot migration fallback: only when caller explicitly passes
//     allowPilotLegacyFallback, still after capability metadata gate;
//   - no Registry credential or fake lease is ever created for legacy reads.

const catalog = require('./capability-catalog');
const { evaluatePolicy } = require('./policy');
const { computeScopeFingerprint, normalizeScope } = require('./registry');

const LEGACY_COMPAT_CAPABILITIES = Object.freeze({
  'tts:aliyun-minimax.content': Object.freeze({
    capabilityId: 'tts:aliyun-minimax.content',
    providerId: 'aliyun-minimax'
  })
});

function isLegacyCompatCapability(capabilityId) {
  return Object.prototype.hasOwnProperty.call(LEGACY_COMPAT_CAPABILITIES, String(capabilityId || ''));
}

function legacyCompatCapabilityIdForProvider(providerId) {
  const pid = String(providerId || '');
  const keys = Object.keys(LEGACY_COMPAT_CAPABILITIES);
  for (const id of keys) {
    if (LEGACY_COMPAT_CAPABILITIES[id].providerId === pid) return id;
  }
  return null;
}

function safeErrorMessage(err) {
  try {
    if (!err) return 'unknown_error';
    if (typeof err === 'string') return err;
    return String(err.message || err.code || 'unknown_error');
  } catch (_e) {
    return 'unknown_error';
  }
}

// ---------------------------------------------------------------------------
// Legacy read coordination lock.
// Serializes legacy slot reads and mutations by key (voice:<providerId> or
// llm-api-key). The lock is in-memory coordination only; it never creates a
// Registry lease and never stores secret material. Every release is idempotent
// and every denied/timeout/aborted acquisition emits non-sensitive audit data.
// ---------------------------------------------------------------------------
function createLegacyLockManager(options) {
  const o = options || {};
  const defaultTimeoutMs = typeof o.timeoutMs === 'number' && o.timeoutMs > 0 ? o.timeoutMs : 5000;
  const now = typeof o.now === 'function' ? o.now : function () { return Date.now(); };
  const audit = typeof o.audit === 'function' ? o.audit : null;
  const locks = new Map();
  let seq = 0;

  function isoNow() {
    try {
      const v = now();
      const d = v instanceof Date ? v : new Date(v);
      return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    } catch (_e) {
      return new Date().toISOString();
    }
  }

  function emit(event) {
    if (!audit) return;
    try {
      audit(Object.assign({ at: isoNow() }, event || {}));
    } catch (_e) { /* audit must not break credential handling */ }
  }

  function removeEntry(state, entry) {
    const idx = state.queue.indexOf(entry);
    if (idx >= 0) state.queue.splice(idx, 1);
    if (!state.held && state.queue.length === 0) locks.delete(entry.key);
  }

  function acquire(key, acquireOptions) {
    const k = typeof key === 'string' ? key.trim() : '';
    const ao = acquireOptions || {};
    if (!k) {
      emit({ op: 'legacy_lock', action: 'invalid_key', result: 'denied' });
      return Promise.resolve({ ok: false, reasonCode: 'invalid_legacy_lock_key' });
    }
    const timeoutMs = typeof ao.timeoutMs === 'number' && ao.timeoutMs > 0 ? ao.timeoutMs : defaultTimeoutMs;
    const signal = ao.signal || null;
    if (signal && signal.aborted) {
      emit({ op: 'legacy_lock', action: 'acquire', key: k, result: 'aborted' });
      return Promise.resolve({ ok: false, reasonCode: 'legacy_lock_aborted' });
    }
    let state = locks.get(k);
    if (!state) {
      state = { key: k, held: null, queue: [] };
      locks.set(k, state);
    }
    return new Promise(function (resolve) {
      let settled = false;
      let timer = null;
      const token = 'legacy_lock_' + (++seq);
      const entry = {
        key: k,
        token: token,
        grant: null,
        fail: null,
        abortHandler: null,
        cleanup: null
      };
      function cleanup() {
        if (timer) { clearTimeout(timer); timer = null; }
        if (signal && entry.abortHandler) {
          try { signal.removeEventListener('abort', entry.abortHandler); } catch (_e) {}
        }
      }
      function deny(reason) {
        if (settled) return;
        settled = true;
        cleanup();
        removeEntry(state, entry);
        emit({ op: 'legacy_lock', action: 'acquire', key: k, result: reason });
        resolve({ ok: false, reasonCode: reason, key: k });
      }
      entry.fail = deny;
      entry.cleanup = cleanup;
      entry.grant = function () {
        if (settled) return;
        settled = true;
        cleanup();
        state.held = token;
        emit({ op: 'legacy_lock', action: 'acquired', key: k, result: 'ok' });
        let released = false;
        resolve({
          ok: true,
          key: k,
          token: token,
          release: async function () {
            if (released) {
              emit({ op: 'legacy_lock', action: 'released', key: k, result: 'already_released' });
              return { ok: true, alreadyReleased: true };
            }
            released = true;
            if (state.held !== token) {
              emit({ op: 'legacy_lock', action: 'released', key: k, result: 'already_released' });
              return { ok: true, alreadyReleased: true };
            }
            state.held = null;
            emit({ op: 'legacy_lock', action: 'released', key: k, result: 'ok' });
            let next = null;
            while (state.queue.length) {
              const candidate = state.queue.shift();
              if (candidate && candidate.fail) { next = candidate; break; }
            }
            if (next) next.grant();
            else if (!state.held) locks.delete(k);
            return { ok: true };
          }
        });
      };

      if (!state.held && state.queue.length === 0) {
        entry.grant();
        return;
      }
      state.queue.push(entry);
      timer = setTimeout(function () { entry.fail('legacy_lock_timeout'); }, timeoutMs);
      if (signal) {
        entry.abortHandler = function () { entry.fail('legacy_lock_aborted'); };
        try { signal.addEventListener('abort', entry.abortHandler, { once: true }); } catch (_e) {}
      }
    });
  }

  function isLocked(key) {
    const s = locks.get(String(key || ''));
    return !!(s && s.held);
  }

  function activeCount() {
    let count = 0;
    for (const s of locks.values()) if (s.held) count++;
    return count;
  }

  return {
    acquire: acquire,
    isLocked: isLocked,
    activeCount: activeCount
  };
}

// Metadata-only legacy voice status. Reads only voice-cred-meta:<providerId>;
// never reads or returns the secret slot account.
async function readLegacyVoiceStatusFromStore(store, providerId) {
  const pid = typeof providerId === 'string' ? providerId.trim() : '';
  const out = { configured: false, providerId: pid || null, slot: 'api-key', updatedAt: null, rotatedAt: null };
  if (!pid || !/^[a-z0-9][a-z0-9-]*$/.test(pid)) return out;
  try {
    const backend = store && store.backend;
    if (!backend || typeof backend.get !== 'function') return out;
    const raw = await backend.get('voice-cred-meta:' + pid);
    if (!raw) return out;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const slotMeta = parsed && parsed.slots && parsed.slots['api-key'];
    if (!slotMeta || typeof slotMeta !== 'object') return out;
    out.configured = true;
    out.updatedAt = slotMeta.updatedAt || parsed.updatedAt || null;
    out.rotatedAt = slotMeta.rotatedAt || null;
  } catch (_e) { /* metadata read failure fails closed as not configured */ }
  return out;
}

// Create a resolver-owned legacy voice source around an existing credential
// store. Online TTS receives this wrapper and never calls getApiKey/getSecret
// directly on the managed path; only Resolver invokes readVoiceKey.
function createLegacyVoiceSource(store) {
  if (!store) return null;
  return {
    readVoiceKey: function (providerId) {
      if (typeof store.getApiKey !== 'function') return Promise.resolve(null);
      return store.getApiKey(providerId);
    },
    getVoiceKeyStatus: function (providerId) {
      return readLegacyVoiceStatusFromStore(store, providerId);
    }
  };
}

async function readLegacyVoiceStatus(reader, providerId) {
  const pid = typeof providerId === 'string' ? providerId.trim() : '';
  const out = { configured: false, providerId: pid || null, slot: 'api-key', updatedAt: null, rotatedAt: null };
  if (!reader || !pid) return out;
  try {
    if (typeof reader.getVoiceKeyStatus === 'function') {
      const st = await reader.getVoiceKeyStatus(pid);
      if (st && typeof st === 'object') {
        out.configured = st.configured === true;
        out.updatedAt = st.updatedAt || null;
        out.rotatedAt = st.rotatedAt || null;
        if (st.providerId) out.providerId = st.providerId;
        if (st.slot) out.slot = st.slot;
      }
      return out;
    }
    if (reader.map && typeof reader.map.has === 'function') {
      out.configured = reader.map.has('voice-cred:' + pid + ':api-key');
      return out;
    }
    if (reader.backend && typeof reader.backend.get === 'function') {
      return readLegacyVoiceStatusFromStore({ backend: reader.backend }, pid);
    }
  } catch (_e) { /* fail closed */ }
  return out;
}

function inspectExplicitRef(inp) {
  const input = inp && typeof inp === 'object' ? inp : null;
  if (input && input.credentialRefInvalid === true) {
    return { provided: true, valid: false, invalid: true, cleared: false, state: 'invalid', ref: null };
  }
  if (!input || !Object.prototype.hasOwnProperty.call(input, 'credentialRef')) {
    return { provided: false, valid: false, invalid: false, cleared: false, state: 'absent', ref: null };
  }
  const raw = input.credentialRef;
  if (raw === undefined) {
    return { provided: false, valid: false, invalid: false, cleared: false, state: 'absent', ref: null };
  }
  if (raw === null) {
    return { provided: false, valid: false, invalid: false, cleared: true, state: 'cleared', ref: null };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { provided: true, valid: false, invalid: true, cleared: false, state: 'invalid', ref: null };
  }
  const cid = typeof raw.credentialId === 'string' ? raw.credentialId.trim() : '';
  const iss = typeof raw.issuer === 'string' ? raw.issuer.trim() : '';
  if (!cid || !iss) {
    return { provided: true, valid: false, invalid: true, cleared: false, state: 'invalid', ref: null };
  }
  return {
    provided: true,
    valid: true,
    invalid: false,
    cleared: false,
    state: 'valid',
    ref: { credentialId: cid, issuer: iss }
  };
}

function createResolver(options) {
  const o = options || {};
  const registry = o.registry;
  const leaseManager = o.leaseManager;
  const secretStore = o.secretStore;
  const defaultLegacyReader = o.legacyReader || null;
  const legacyAudit = typeof o.legacyAudit === 'function' ? o.legacyAudit : null;
  const legacyLockManager = o.legacyLockManager || createLegacyLockManager({
    audit: legacyAudit,
    timeoutMs: o.legacyLockTimeoutMs,
    now: o.now
  });
  const isOpen = typeof o.isResolverOpen === 'function' ? o.isResolverOpen : function () { return true; };

  function open() {
    if (!isOpen()) return { ok: false, reasonCode: 'recovery_in_progress' };
    return { ok: true };
  }

  function collectOtherBindings(credentialId, excludeCapabilityId) {
    let rows = [];
    try { rows = registry.listBindings({ credentialId: credentialId }) || []; } catch (_e) { rows = []; }
    return rows
      .filter(function (b) { return b && b.capabilityId !== excludeCapabilityId; })
      .map(function (b) {
        const cap = catalog.getCapability(b.capabilityId);
        if (!cap) return { capabilityId: b.capabilityId, issuer: b.credentialRef && b.credentialRef.issuer, apiProduct: null, reusable: false };
        return { capabilityId: cap.capabilityId, issuer: cap.issuer, apiProduct: cap.apiProduct, reusable: cap.reusable === true };
      });
  }

  function scopeIntegrity(credential) {
    let scope;
    try {
      scope = normalizeScope(credential.scope || {});
    } catch (_e) {
      return { ok: false, reasonCode: 'invalid_scope', message: '凭据作用域格式无效', scopeDetail: null };
    }
    if (JSON.stringify(scope.productScope) !== JSON.stringify(scope.apiProducts)) {
      return {
        ok: false,
        reasonCode: 'invalid_scope',
        message: '凭据作用域的产品字段不一致',
        scopeDetail: { field: 'product_scope', expected: scope.apiProducts, actual: scope.productScope }
      };
    }
    let expectedFingerprint;
    try {
      expectedFingerprint = computeScopeFingerprint(credential.issuer, scope, credential.authScheme || null);
    } catch (_e) {
      return { ok: false, reasonCode: 'scope_mismatch', message: '凭据作用域指纹无法校验', scopeDetail: null };
    }
    if (credential.scopeFingerprint !== expectedFingerprint) {
      return {
        ok: false,
        reasonCode: 'scope_mismatch',
        message: '凭据作用域指纹不一致',
        scopeDetail: { field: 'scope_fingerprint', expected: 'matching fingerprint', actual: credential.scopeFingerprint || null }
      };
    }
    const known = catalog.listApiProductsForIssuer ? catalog.listApiProductsForIssuer(credential.issuer) : [];
    for (const product of scope.apiProducts) {
      if (known.indexOf(product) < 0) {
        return {
          ok: false,
          reasonCode: 'invalid_product_scope',
          message: '凭据作用域包含未知 API 产品',
          scopeDetail: { field: 'api_product', expected: known, actual: scope.apiProducts }
        };
      }
    }
    return { ok: true };
  }

  // Same issuer/scope/auth automatic reuse: only when the target capability is
  // reusable, implemented and resolver-supported, and the consumer has no
  // explicit reference, no binding and no cleared/invalid reference. Candidates
  // are active credentials of the same issuer that pass full scope integrity
  // and policy (with autoReuse relaxation limited to the source binding's own
  // reusable flag). Any candidate that fails blocks legacy fallback.
  function autoReuseLookup(inp, resolved) {
    const result = { eligible: false, candidates: 0, matched: null, failure: null };
    const capability = resolved && resolved.capability
      ? catalog.getCapability(resolved.capability.capabilityId) : null;
    if (!capability || capability.reusable !== true) return result;
    if (capability.implementationStatus !== 'implemented' || !catalog.isResolverSupported(capability)) return result;
    if (!resolved || resolved.credentialRef || resolved.binding) return result;
    if (!resolved.explicit || resolved.explicit.state !== 'absent') return result;
    if (!registry || typeof registry.listCredentials !== 'function') return result;
    result.eligible = true;
    let candidates = [];
    try {
      candidates = registry.listCredentials({ issuer: capability.issuer, status: 'active' }) || [];
    } catch (_e) {
      candidates = [];
    }
    result.candidates = candidates.length;
    if (!candidates.length) return result;
    const matches = [];
    let firstFailure = null;
    for (const cred of candidates) {
      if (!cred || !cred.credentialId) continue;
      const integrity = scopeIntegrity(cred);
      if (!integrity.ok) {
        if (!firstFailure) firstFailure = integrity;
        continue;
      }
      const ref = { credentialId: cred.credentialId, issuer: cred.issuer };
      const policy = evaluatePolicy({
        capability: capability,
        credential: cred,
        credentialRef: ref,
        providerAuthScheme: inp.providerAuthScheme,
        context: inp.context || {},
        otherBindings: collectOtherBindings(cred.credentialId, capability.capabilityId),
        autoReuse: true
      });
      if (policy.ok) matches.push(cred);
      else if (!firstFailure) firstFailure = policy;
    }
    if (matches.length === 1) {
      result.matched = matches[0];
      return result;
    }
    if (matches.length > 1) {
      result.failure = {
        reasonCode: 'auto_reuse_ambiguous',
        message: '存在多个可自动复用的同供应商凭据',
        scopeDetail: null,
        dimension: { capability: capability.implementationStatus, credential: 'active', scope: 'ambiguous' }
      };
      return result;
    }
    result.failure = firstFailure || {
      reasonCode: 'auto_reuse_unavailable',
      message: '未找到满足策略的同供应商凭据',
      scopeDetail: null
    };
    return result;
  }

  function resolveBinding(input) {
    const inp = input && typeof input === 'object' ? input : {};
    let capability = null;
    let capabilityId = inp.capabilityId ? String(inp.capabilityId) : '';
    if (capabilityId) {
      capability = catalog.getCapability(capabilityId);
    } else if (inp.consumerId) {
      capability = catalog.getCapabilityByConsumerId(String(inp.consumerId));
      if (capability) capabilityId = capability.capabilityId;
    }
    const consumerId = inp.consumerId ? String(inp.consumerId) : (capability ? capability.consumerId : '');
    const explicit = inspectExplicitRef(inp);
    let binding = null;
    if (consumerId && capabilityId && registry && typeof registry.getBinding === 'function') {
      try { binding = registry.getBinding(consumerId, capabilityId); } catch (_e) { binding = null; }
    }
    let credentialRef = null;
    let credentialSource = 'unconfigured';
    if (explicit.valid && explicit.ref) {
      credentialRef = explicit.ref;
      credentialSource = 'explicit-ref';
    } else if (explicit.invalid) {
      credentialRef = null;
      credentialSource = 'explicit-ref';
    } else if (!explicit.cleared && binding && binding.credentialRef) {
      credentialRef = { credentialId: binding.credentialRef.credentialId, issuer: binding.credentialRef.issuer };
      credentialSource = 'registry-binding';
    } else if (capability && isLegacyCompatCapability(capability.capabilityId)) {
      credentialSource = 'legacy-compat';
    }
    return {
      capability: capability,
      capabilityId: capabilityId,
      consumerId: consumerId,
      credentialRef: credentialRef,
      credentialSource: credentialSource,
      explicit: explicit,
      explicitRef: explicit.valid && explicit.ref ? explicit.ref : null,
      explicitRefInvalid: explicit.invalid,
      binding: binding
    };
  }

  function baseCapabilityCheck(capability) {
    const trusted = capability && capability.capabilityId ? catalog.getCapability(capability.capabilityId) : null;
    if (!trusted) {
      return { ok: false, reasonCode: 'capability_not_found', message: '能力目录中不存在该能力' };
    }
    const impl = trusted.implementationStatus || 'not_implemented';
    if (impl !== 'implemented') {
      let reason = 'capability_' + impl;
      if (impl === 'not_implemented') reason = 'capability_not_implemented';
      else if (impl === 'deprecated') reason = 'capability_deprecated';
      else if (impl === 'temporarily_unavailable') reason = 'capability_temporarily_unavailable';
      return { ok: false, reasonCode: reason, message: '能力不可用：' + impl };
    }
    return { ok: true, capability: trusted };
  }

  function capabilityGate(capability) {
    const base = baseCapabilityCheck(capability);
    if (!base.ok) return base;
    if (!catalog.isResolverSupported(base.capability)) {
      return { ok: false, reasonCode: 'capability_not_pilot', message: '能力未处于 Pilot 或 Resolver 支持范围' };
    }
    return base;
  }

  function legacyEligibility(capability, inp) {
    const base = baseCapabilityCheck(capability);
    if (!base.ok) return base;
    const trusted = base.capability;
    const id = trusted.capabilityId;
    if (inp && inp.legacy === true) {
      // Formal legacy compatibility is restricted to the explicit whitelist,
      // and only for non-pilot legacy-compat capabilities.
      if (isLegacyCompatCapability(id) && trusted.pilot !== true) {
        return { ok: true, kind: 'legacy-compat', capability: trusted };
      }
      return { ok: false, reasonCode: 'legacy_compat_not_allowed', message: '该能力不允许正式 Legacy 兼容' };
    }
    if (inp && inp.allowPilotLegacyFallback === true) {
      if (trusted.pilot === true) return { ok: true, kind: 'pilot-legacy', capability: trusted };
      if (isLegacyCompatCapability(id) && trusted.pilot !== true) {
        return { ok: true, kind: 'legacy-compat', capability: trusted };
      }
      return { ok: false, reasonCode: 'legacy_compat_not_allowed', message: '该能力不允许受控 Legacy 兼容' };
    }
    if (isLegacyCompatCapability(id) && trusted.pilot !== true) {
      return { ok: true, kind: 'legacy-compat', capability: trusted };
    }
    return { ok: false, reasonCode: 'legacy_compat_not_allowed', message: '该能力不允许 Legacy 兼容' };
  }

  function publicCapability(c) {
    if (!c) return null;
    return {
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
      implementationStatus: c.implementationStatus,
      pilot: c.pilot === true,
      resolverSupported: c.resolverSupported === true,
      legacyCompatible: c.legacyCompatible === true,
      models: Array.isArray(c.models) ? c.models.slice() : [],
      requirements: {
        regions: c.requirements.regions.slice(),
        workspaceRequired: c.requirements.workspaceRequired === true,
        allowedAccountTypes: c.requirements.allowedAccountTypes.slice(),
        endpointHosts: c.requirements.endpointHosts.slice()
      }
    };
  }

  function publicCredentialMeta(cred) {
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
      createdAt: cred.createdAt,
      updatedAt: cred.updatedAt,
      rotatedAt: cred.rotatedAt,
      revokedAt: cred.revokedAt,
      deletedAt: cred.deletedAt
    };
  }

  // Policy-only preview: no lease, no secret access. Returns metadata only.
  function preview(input) {
    const inp = input && typeof input === 'object' ? input : {};
    const resolved = resolveBinding(inp);
    let source = resolved.credentialSource;
    if (!resolved.capability) {
      return { ok: false, reasonCode: 'capability_not_found', capabilityId: resolved.capabilityId || null, credentialRef: null, credentialSource: source };
    }
    // Formal legacy-compat capabilities (non-pilot) may preview metadata
    // status only when no explicit reference or binding is in play and the
    // caller explicitly asks for the legacy-compat view. Managed requests for
    // capabilities without pilot/resolver support still fail closed with
    // capability_not_pilot.
    const legacyCompatPreview = isLegacyCompatCapability(resolved.capabilityId) &&
      resolved.capability.pilot !== true &&
      (inp.legacy === true || inp.includeLegacyStatus === true) &&
      !resolved.credentialRef &&
      !resolved.explicit.provided;
    const gate = capabilityGate(resolved.capability);
    if (!gate.ok && !legacyCompatPreview) {
      return {
        ok: false,
        reasonCode: gate.reasonCode,
        message: gate.message,
        capabilityId: resolved.capabilityId,
        consumerId: resolved.consumerId,
        capability: publicCapability(resolved.capability),
        credentialRef: null,
        credentialSource: source,
        credentialRefState: resolved.explicit.state
      };
    }
    if (resolved.explicitRefInvalid) {
      return {
        ok: false,
        reasonCode: 'invalid_credential_ref',
        capabilityId: resolved.capabilityId,
        consumerId: resolved.consumerId,
        capability: publicCapability(resolved.capability),
        credentialRef: null,
        credentialSource: 'explicit-ref',
        credentialRefState: resolved.explicit.state
      };
    }
    if (!resolved.credentialRef && resolved.explicit.state === 'absent') {
      const auto = autoReuseLookup(inp, resolved);
      if (auto.eligible && auto.candidates > 0) {
        if (auto.matched) {
          resolved.credentialRef = { credentialId: auto.matched.credentialId, issuer: auto.matched.issuer };
          resolved.credentialSource = 'auto-reuse';
          source = 'auto-reuse';
        } else {
          const failure = auto.failure || {};
          return {
            ok: false,
            reasonCode: failure.reasonCode || 'auto_reuse_unavailable',
            message: failure.message || failure.reasonCode || 'auto_reuse_unavailable',
            scopeDetail: failure.scopeDetail || null,
            dimension: failure.dimension || null,
            capabilityId: resolved.capabilityId,
            consumerId: resolved.consumerId,
            capability: publicCapability(resolved.capability),
            credentialRef: null,
            credentialSource: 'auto-reuse',
            credentialRefState: resolved.explicit.state
          };
        }
      }
    }
    if (!resolved.credentialRef || !resolved.credentialRef.credentialId) {
      const legacyEligible = isLegacyCompatCapability(resolved.capabilityId) ||
        (inp.allowPilotLegacyFallback === true && resolved.capability.pilot === true);
      const legacyStatus = inp.legacyStatus && typeof inp.legacyStatus === 'object' ? inp.legacyStatus : null;
      if (legacyEligible && legacyStatus && legacyStatus.configured === true) {
        return {
          ok: true,
          reasonCode: null,
          legacy: true,
          credentialSource: 'legacy-compat',
          capabilityId: resolved.capabilityId,
          consumerId: resolved.consumerId,
          capability: publicCapability(resolved.capability),
          credentialRef: null,
          credentialRefState: resolved.explicit.state,
          legacyStatus: {
            configured: true,
            updatedAt: legacyStatus.updatedAt || null,
            rotatedAt: legacyStatus.rotatedAt || null
          }
        };
      }
      return {
        ok: false,
        reasonCode: 'not_configured',
        capabilityId: resolved.capabilityId,
        consumerId: resolved.consumerId,
        capability: publicCapability(resolved.capability),
        credentialRef: null,
        credentialSource: legacyEligible ? 'legacy-compat' : 'unconfigured',
        legacyEligible: legacyEligible,
        credentialRefState: resolved.explicit.state
      };
    }
    if (!registry) {
      return {
        ok: false,
        reasonCode: 'credential_service_unavailable',
        capabilityId: resolved.capabilityId,
        consumerId: resolved.consumerId,
        capability: publicCapability(resolved.capability),
        credentialRef: { credentialId: resolved.credentialRef.credentialId, issuer: resolved.credentialRef.issuer || null },
        credentialSource: source
      };
    }
    const credential = registry.getCredential(resolved.credentialRef.credentialId);
    if (!credential) {
      return {
        ok: false,
        reasonCode: 'credential_not_found',
        capabilityId: resolved.capabilityId,
        consumerId: resolved.consumerId,
        capability: publicCapability(resolved.capability),
        credentialRef: { credentialId: resolved.credentialRef.credentialId, issuer: resolved.credentialRef.issuer || null },
        credentialSource: source
      };
    }
    const integrity = scopeIntegrity(credential);
    if (!integrity.ok) {
      return {
        ok: false,
        reasonCode: integrity.reasonCode,
        message: integrity.message,
        scopeDetail: integrity.scopeDetail || null,
        dimension: { capability: resolved.capability.implementationStatus, credential: credential.status, scope: 'mismatch' },
        capabilityId: resolved.capabilityId,
        consumerId: resolved.consumerId,
        capability: publicCapability(resolved.capability),
        credentialRef: { credentialId: credential.credentialId, issuer: credential.issuer },
        credential: publicCredentialMeta(credential),
        credentialSource: source
      };
    }
    const policy = evaluatePolicy({
      capability: resolved.capability,
      credential: credential,
      credentialRef: resolved.credentialRef,
      providerAuthScheme: inp.providerAuthScheme,
      context: inp.context || {},
      otherBindings: collectOtherBindings(credential.credentialId, resolved.capabilityId),
      autoReuse: source === 'auto-reuse'
    });
    return {
      ok: policy.ok,
      reasonCode: policy.reasonCode,
      message: policy.message,
      scopeDetail: policy.scopeDetail || null,
      dimension: policy.dimension,
      capabilityId: resolved.capabilityId,
      consumerId: resolved.consumerId,
      capability: publicCapability(resolved.capability),
      credentialRef: { credentialId: credential.credentialId, issuer: credential.issuer },
      credential: publicCredentialMeta(credential),
      credentialSource: source
    };
  }

  async function resolveManagedForUse(inp, resolved, gateCapability) {
    const capability = gateCapability || resolved.capability;
    if (!registry || !leaseManager || !secretStore) {
      return { ok: false, reasonCode: 'credential_service_unavailable' };
    }
    const credential = registry.getCredential(resolved.credentialRef.credentialId);
    if (!credential) {
      return { ok: false, reasonCode: 'credential_not_found', credentialSource: resolved.credentialSource };
    }

    const integrity = scopeIntegrity(credential);
    if (!integrity.ok) {
      return {
        ok: false,
        reasonCode: integrity.reasonCode,
        message: integrity.message,
        dimension: { capability: capability.implementationStatus, credential: credential.status, scope: 'mismatch' },
        scopeDetail: integrity.scopeDetail || null,
        credentialId: credential.credentialId,
        credentialVersion: credential.credentialVersion,
        credentialSource: resolved.credentialSource
      };
    }

    // Policy pre-check: no lease and no secret read when rejected.
    const policy = evaluatePolicy({
      capability: capability,
      credential: credential,
      credentialRef: resolved.credentialRef,
      providerAuthScheme: inp.providerAuthScheme,
      context: inp.context || {},
      otherBindings: collectOtherBindings(credential.credentialId, resolved.capabilityId),
      autoReuse: resolved.credentialSource === 'auto-reuse'
    });
    if (!policy.ok) {
      return {
        ok: false,
        reasonCode: policy.reasonCode,
        message: policy.message,
        dimension: policy.dimension,
        scopeDetail: policy.scopeDetail || null,
        credentialId: credential.credentialId,
        credentialVersion: credential.credentialVersion,
        credentialSource: resolved.credentialSource
      };
    }

    // Lease acquisition re-validates state inside BEGIN IMMEDIATE.
    const lease = leaseManager.acquireLease({
      credentialId: credential.credentialId,
      requestKind: inp.requestKind || null,
      ttlMs: inp.ttlMs
    });
    if (!lease || !lease.ok) {
      return {
        ok: false,
        reasonCode: lease && lease.reason ? lease.reason : 'coordination_unavailable',
        credentialId: credential.credentialId,
        credentialVersion: credential.credentialVersion,
        credentialSource: resolved.credentialSource
      };
    }

    let secretRead;
    try {
      secretRead = await secretStore.readSecret(credential.credentialId, lease.credentialVersion);
    } catch (_e) {
      secretRead = { ok: false, errorCode: 'secret_unavailable' };
    }
    if (!secretRead || !secretRead.ok || typeof secretRead.value !== 'string' || !secretRead.value) {
      await leaseManager.releaseLease({ leaseId: lease.leaseId });
      return {
        ok: false,
        reasonCode: 'secret_unavailable',
        errorCode: secretRead && secretRead.errorCode ? secretRead.errorCode : 'secret_unavailable',
        credentialId: credential.credentialId,
        credentialVersion: lease.credentialVersion,
        credentialSource: resolved.credentialSource
      };
    }

    const result = {
      ok: true,
      credentialSource: resolved.credentialSource,
      credentialId: credential.credentialId,
      credentialVersion: lease.credentialVersion,
      issuer: credential.issuer,
      adapterType: capability.authAdapter,
      authScheme: capability.authScheme || credential.authScheme || capability.authAdapter || null,
      capabilityId: capability.capabilityId,
      lease: {
        leaseId: lease.leaseId,
        credentialId: lease.credentialId,
        credentialVersion: lease.credentialVersion,
        processInstanceId: lease.processInstanceId,
        acquiredAt: lease.acquiredAt,
        expiresAt: lease.expiresAt
      },
      release: async function () {
        return leaseManager.releaseLease({ leaseId: lease.leaseId });
      },
      renew: async function (ttlMs) {
        const r = await leaseManager.renewLease({
          leaseId: lease.leaseId,
          credentialId: lease.credentialId,
          credentialVersion: lease.credentialVersion,
          ttlMs: ttlMs
        });
        if (r && r.ok) result.lease.expiresAt = r.expiresAt;
        return r;
      }
    };
    // Keep the raw secret out of JSON serialization / accidental IPC echo.
    Object.defineProperty(result, 'secretValue', {
      value: secretRead.value,
      enumerable: false,
      writable: false,
      configurable: false
    });
    return result;
  }

  async function resolveLegacyForUse(inp, resolved, eligibility) {
    const capability = eligibility.capability;
    const providerId = inp.legacyProviderId !== undefined && inp.legacyProviderId !== null
      ? String(inp.legacyProviderId)
      : capability.providerId;
    if (!providerId || providerId !== capability.providerId) {
      return {
        ok: false,
        reasonCode: 'legacy_source_provider_mismatch',
        capabilityId: capability.capabilityId,
        credentialSource: 'legacy-compat'
      };
    }
    const reader = (inp.legacyReader && typeof inp.legacyReader.readVoiceKey === 'function')
      ? inp.legacyReader
      : defaultLegacyReader;
    if (!reader || typeof reader.readVoiceKey !== 'function') {
      return {
        ok: false,
        reasonCode: 'legacy_reader_unavailable',
        capabilityId: capability.capabilityId,
        credentialSource: 'legacy-compat'
      };
    }
    if (inp.signal && inp.signal.aborted) {
      return {
        ok: false,
        reasonCode: 'legacy_lock_aborted',
        capabilityId: capability.capabilityId,
        credentialSource: 'legacy-compat'
      };
    }

    const lock = await legacyLockManager.acquire('voice:' + providerId, {
      timeoutMs: inp.legacyLockTimeoutMs,
      signal: inp.signal || null
    });
    if (!lock || !lock.ok) {
      return {
        ok: false,
        reasonCode: (lock && lock.reasonCode) || 'legacy_lock_unavailable',
        capabilityId: capability.capabilityId,
        credentialSource: 'legacy-compat'
      };
    }

    let value = null;
    let readError = null;
    try {
      value = await reader.readVoiceKey(providerId);
    } catch (e) {
      readError = safeErrorMessage(e);
    }
    if (inp.signal && inp.signal.aborted) {
      try { await lock.release(); } catch (_e) {}
      return {
        ok: false,
        reasonCode: 'legacy_lock_aborted',
        capabilityId: capability.capabilityId,
        credentialSource: 'legacy-compat'
      };
    }
    if (readError || typeof value !== 'string' || !value) {
      try { await lock.release(); } catch (_e) {}
      if (legacyAudit) {
        try { legacyAudit({ op: 'legacy_resolve', providerId: providerId, capabilityId: capability.capabilityId, result: readError ? 'read_failed' : 'secret_missing' }); } catch (_e) {}
      }
      return {
        ok: false,
        reasonCode: readError ? 'legacy_secret_unavailable' : 'legacy_secret_missing',
        capabilityId: capability.capabilityId,
        credentialSource: 'legacy-compat',
        legacy: true,
        legacyKind: eligibility.kind
      };
    }

    if (legacyAudit) {
      try { legacyAudit({ op: 'legacy_resolve', providerId: providerId, capabilityId: capability.capabilityId, result: 'ok', kind: eligibility.kind }); } catch (_e) {}
    }
    const result = {
      ok: true,
      legacy: true,
      legacyKind: eligibility.kind,
      credentialSource: 'legacy-compat',
      credentialId: null,
      credentialVersion: null,
      issuer: capability.issuer,
      adapterType: capability.authAdapter,
      authScheme: capability.authScheme || capability.authAdapter || null,
      capabilityId: capability.capabilityId,
      release: async function () {
        try { return await lock.release(); } catch (_e) { return { ok: true }; }
      }
    };
    Object.defineProperty(result, 'secretValue', {
      value: value,
      enumerable: false,
      writable: false,
      configurable: false
    });
    return result;
  }

  async function resolveForUse(input) {
    const inp = input && typeof input === 'object' ? input : {};
    if (!isOpen()) return { ok: false, reasonCode: 'recovery_in_progress' };

    const resolved = resolveBinding(inp);
    if (!resolved.capability) return { ok: false, reasonCode: 'capability_not_found' };
    if (resolved.explicitRefInvalid) {
      return {
        ok: false,
        reasonCode: 'invalid_credential_ref',
        capabilityId: resolved.capabilityId,
        consumerId: resolved.consumerId,
        credentialSource: 'explicit-ref',
        credentialRefState: resolved.explicit.state
      };
    }

    // Explicit capability lifecycle failures stay explicit (e.g.
    // capability_not_implemented) even when no credential reference is set.
    const base = baseCapabilityCheck(resolved.capability);
    if (!base.ok) {
      return {
        ok: false,
        reasonCode: base.reasonCode,
        message: base.message,
        capabilityId: resolved.capabilityId,
        consumerId: resolved.consumerId,
        capability: publicCapability(resolved.capability),
        credentialSource: resolved.credentialSource
      };
    }

    if (!resolved.credentialRef && resolved.explicit.state === 'absent') {
      const auto = autoReuseLookup(inp, resolved);
      if (auto.eligible && auto.candidates > 0) {
        if (auto.matched) {
          resolved.credentialRef = { credentialId: auto.matched.credentialId, issuer: auto.matched.issuer };
          resolved.credentialSource = 'auto-reuse';
        } else {
          const failure = auto.failure || {};
          return {
            ok: false,
            reasonCode: failure.reasonCode || 'auto_reuse_unavailable',
            message: failure.message || failure.reasonCode || 'auto_reuse_unavailable',
            scopeDetail: failure.scopeDetail || null,
            dimension: failure.dimension || null,
            capabilityId: resolved.capabilityId,
            consumerId: resolved.consumerId,
            capability: publicCapability(resolved.capability),
            credentialRef: null,
            credentialSource: 'auto-reuse',
            credentialRefState: resolved.explicit.state
          };
        }
      }
    }

    // Explicit reference (valid) and Registry Binding are authoritative and
    // never fall back to legacy slots on any failure.
    if (resolved.credentialRef && resolved.credentialRef.credentialId) {
      const gate = capabilityGate(resolved.capability);
      if (!gate.ok) {
        return {
          ok: false,
          reasonCode: gate.reasonCode,
          message: gate.message,
          capabilityId: resolved.capabilityId,
          consumerId: resolved.consumerId,
          capability: publicCapability(resolved.capability),
          credentialSource: resolved.credentialSource
        };
      }
      return resolveManagedForUse(inp, resolved, resolved.capability);
    }

    // No explicit ref and no valid Registry Binding: only then consider Legacy
    // Compatibility. Casual legacy=true is rejected for every non-whitelisted
    // provider; pilot migration fallback requires the explicit internal flag.
    const wantsLegacy = inp.legacy === true || inp.allowPilotLegacyFallback === true ||
      isLegacyCompatCapability(resolved.capabilityId);
    if (!wantsLegacy) {
      return { ok: false, reasonCode: 'not_configured', credentialSource: 'unconfigured' };
    }
    const eligibility = legacyEligibility(resolved.capability, inp);
    if (!eligibility.ok) {
      return {
        ok: false,
        reasonCode: eligibility.reasonCode,
        message: eligibility.message,
        capabilityId: resolved.capabilityId,
        consumerId: resolved.consumerId,
        capability: publicCapability(resolved.capability),
        credentialSource: 'legacy-compat'
      };
    }
    return resolveLegacyForUse(inp, resolved, eligibility);
  }

  return {
    open: open,
    preview: preview,
    resolveForUse: resolveForUse,
    resolveBinding: resolveBinding,
    legacyLockManager: legacyLockManager
  };
}

module.exports = {
  createResolver: createResolver,
  createLegacyLockManager: createLegacyLockManager,
  createLegacyVoiceSource: createLegacyVoiceSource,
  readLegacyVoiceStatus: readLegacyVoiceStatus,
  readLegacyVoiceStatusFromStore: readLegacyVoiceStatusFromStore,
  isLegacyCompatCapability: isLegacyCompatCapability,
  legacyCompatCapabilityIdForProvider: legacyCompatCapabilityIdForProvider,
  LEGACY_COMPAT_CAPABILITIES: LEGACY_COMPAT_CAPABILITIES
};
