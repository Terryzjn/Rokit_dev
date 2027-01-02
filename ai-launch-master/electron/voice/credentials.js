'use strict';

// Rokit unified voice — Phase 2A secure voice provider credentials.
//
// Design constraints:
//  - MAIN PROCESS ONLY. Any attempt to require/use from an Electron renderer
//    throws before touching the backend.
//  - Namespaced slots: voice-cred:<providerId>:<slot>. Never reads, reuses or
//    migrates the generic llm-api-key slot.
//  - Secrets are never logged, returned in metadata, thrown in errors, or put
//    into ordinary provider configuration. Only metadata (configured / updated)
//    is exposed for UI/IPC.
//  - Backend is injectable so tests run purely in memory.

const { VOICE_ERROR_CODES, createVoiceError } = require('./errors');

const ACCOUNT_PREFIX = 'voice-cred:';
const META_PREFIX = 'voice-cred-meta:';
const DEFAULT_SLOT = 'api-key';
const KNOWN_LLM_ACCOUNT = 'llm-api-key';

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SLOT_RE = /^[a-z0-9][a-z0-9-]*$/;
const FORBIDDEN_SLOTS = Object.freeze([KNOWN_LLM_ACCOUNT]);

// Stores created with a shared Legacy Lock provider are marked here so the
// online TTS service can avoid acquiring the same non-reentrant key twice.
const LEGACY_LOCKED_STORES = new WeakSet();

function resolveLegacyLockProvider(o) {
  if (typeof o.acquireLegacyLock === 'function') {
    return function (key, opts) { return o.acquireLegacyLock(key, opts); };
  }
  const provider = o.legacyLock || o.legacyLockManager || o.lockProvider || null;
  if (typeof provider === 'function') {
    return function (key, opts) { return provider(key, opts); };
  }
  if (provider && typeof provider.acquire === 'function') {
    return function (key, opts) { return provider.acquire(key, opts); };
  }
  return null;
}

function assertMainProcess() {
  if (typeof process !== 'undefined' && process && process.type === 'renderer') {
    throw new Error('Voice credentials are only available in the Electron main process');
  }
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    throw new Error('Voice credentials are only available in the Electron main process');
  }
}

function assertProviderId(providerId) {
  if (typeof providerId !== 'string' || !PROVIDER_ID_RE.test(providerId)) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid voice provider id for credential storage',
      stage: 'credentials'
    });
  }
  return providerId;
}

function assertSlot(slot) {
  const s = slot == null ? DEFAULT_SLOT : String(slot);
  if (FORBIDDEN_SLOTS.indexOf(s) >= 0 || !SLOT_RE.test(s)) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid voice credential slot',
      stage: 'credentials'
    });
  }
  return s;
}

function secretAccount(providerId, slot) {
  return ACCOUNT_PREFIX + assertProviderId(providerId) + ':' + assertSlot(slot);
}

function metaAccount(providerId) {
  return META_PREFIX + assertProviderId(providerId);
}

function defaultBackend() {
  // Lazy require keeps this module testable without loading keytar.
  let secrets = null;
  function load() {
    if (!secrets) secrets = require('../secrets');
    return secrets;
  }
  return {
    async set(account, value) { return load().setSecret(account, value); },
    async get(account) { return load().getSecret(account); },
    async delete(account) { return load().deleteSecret(account); }
  };
}

function createMemoryBackend(initial) {
  const map = new Map(Object.entries(initial || {}));
  const calls = [];
  return {
    map: map,
    calls: calls,
    async set(account, value) { calls.push({ op: 'set', account: account }); map.set(account, value); return true; },
    async get(account) { calls.push({ op: 'get', account: account }); return map.has(account) ? map.get(account) : null; },
    async delete(account) { calls.push({ op: 'delete', account: account }); return map.delete(account); }
  };
}

function createVoiceCredentialStore(options) {
  assertMainProcess();
  const o = options || {};
  const backend = o.backend || defaultBackend();
  const now = typeof o.now === 'function' ? o.now : function () { return Date.now(); };
  const audit = typeof o.audit === 'function' ? o.audit : null;
  const legacyLockProvider = resolveLegacyLockProvider(o);
  const legacyLockTimeoutMs = typeof o.legacyLockTimeoutMs === 'number' && o.legacyLockTimeoutMs > 0
    ? o.legacyLockTimeoutMs
    : undefined;

  function safeAudit(event) {
    if (!audit) return;
    // Only non-sensitive metadata is ever emitted.
    try { audit(event); } catch (_e) { /* audit must not break credential ops */ }
  }

  // Every legacy voice-slot mutation (set/rotate/delete/delete-all) goes
  // through the shared Legacy Lock when one is wired. Reads stay lock-free at
  // the store layer because the Resolver/Coordinator already hold the same
  // shared lock while reading through their reader adapters.
  async function withLegacySlotLock(providerId, fn) {
    if (!legacyLockProvider) return fn();
    const acquireOpts = {};
    if (legacyLockTimeoutMs !== undefined) acquireOpts.timeoutMs = legacyLockTimeoutMs;
    let lock = null;
    try {
      lock = await legacyLockProvider('voice:' + providerId, acquireOpts);
    } catch (_e) {
      lock = null;
    }
    if (!lock || !lock.ok) {
      const reason = (lock && lock.reasonCode) || 'legacy_lock_unavailable';
      throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
        message: 'Failed to lock voice provider credential slot',
        stage: 'credentials',
        providerId: providerId,
        providerCode: reason
      });
    }
    try {
      return await fn();
    } finally {
      if (typeof lock.release === 'function') {
        try { await lock.release(); } catch (_e) { /* release must not mask result */ }
      }
    }
  }

  async function readMeta(providerId) {
    try {
      const raw = await backend.get(metaAccount(providerId));
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_e) {
      return {};
    }
  }

  async function writeMeta(providerId, meta) {
    await backend.set(metaAccount(providerId), JSON.stringify(meta));
  }

  async function setSecretUnlocked(providerId, value, opts) {
    const pid = assertProviderId(providerId);
    const so = opts || {};
    const slot = assertSlot(so.slot);
    if (value == null || value === '') {
      await backend.delete(secretAccount(pid, slot));
      return { ok: true, providerId: pid, slot: slot, configured: false, persisted: true };
    }
    if (typeof value !== 'string') {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Voice credential value must be a string',
        stage: 'credentials',
        providerId: pid
      });
    }
    const account = secretAccount(pid, slot);
    let persisted;
    try {
      persisted = await backend.set(account, value);
    } catch (_e) {
      // Never propagate backend error text (may embed the secret).
      throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
        message: 'Failed to store voice provider credential',
        stage: 'credentials',
        providerId: pid
      });
    }
    const timestamp = new Date(now()).toISOString();
    const meta = await readMeta(pid);
    const slots = meta.slots && typeof meta.slots === 'object' ? Object.assign({}, meta.slots) : {};
    slots[slot] = { updatedAt: timestamp, rotatedAt: slots[slot] ? timestamp : null };
    await writeMeta(pid, { providerId: pid, updatedAt: timestamp, slots: slots });
    safeAudit({ op: 'set', providerId: pid, slot: slot, persisted: persisted !== false, at: timestamp });
    return { ok: true, providerId: pid, slot: slot, configured: true, persisted: persisted !== false, updatedAt: timestamp };
  }

  async function setSecret(providerId, value, opts) {
    const pid = assertProviderId(providerId);
    return withLegacySlotLock(pid, function () {
      return setSecretUnlocked(pid, value, opts);
    });
  }

  async function setApiKey(providerId, value) {
    const pid = assertProviderId(providerId);
    return withLegacySlotLock(pid, function () {
      return setSecretUnlocked(pid, value, { slot: DEFAULT_SLOT });
    });
  }

  async function rotateSecret(providerId, value, opts) {
    const pid = assertProviderId(providerId);
    const so = opts || {};
    if (value == null || value === '') {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Rotation requires a new credential value',
        stage: 'credentials',
        providerId: pid
      });
    }
    return withLegacySlotLock(pid, async function () {
      const res = await setSecretUnlocked(pid, value, so);
      return Object.assign({ rotated: true }, res);
    });
  }

  async function getSecret(providerId, opts) {
    const pid = assertProviderId(providerId);
    const so = opts || {};
    const slot = assertSlot(so.slot);
    try {
      const v = await backend.get(secretAccount(pid, slot));
      return typeof v === 'string' && v.length > 0 ? v : null;
    } catch (_e) {
      throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
        message: 'Failed to read voice provider credential',
        stage: 'credentials',
        providerId: pid
      });
    }
  }

  async function getApiKey(providerId) {
    return getSecret(providerId, { slot: DEFAULT_SLOT });
  }

  async function deleteSecretUnlocked(providerId, opts) {
    const pid = assertProviderId(providerId);
    const so = opts || {};
    const slot = assertSlot(so.slot);
    await backend.delete(secretAccount(pid, slot));
    const meta = await readMeta(pid);
    if (meta.slots && Object.prototype.hasOwnProperty.call(meta.slots, slot)) {
      const slots = Object.assign({}, meta.slots);
      delete slots[slot];
      meta.slots = slots;
      meta.updatedAt = new Date(now()).toISOString();
      await writeMeta(pid, meta);
    }
    safeAudit({ op: 'delete', providerId: pid, slot: slot, at: new Date(now()).toISOString() });
    return { ok: true, providerId: pid, slot: slot };
  }

  async function deleteSecret(providerId, opts) {
    const pid = assertProviderId(providerId);
    return withLegacySlotLock(pid, function () {
      return deleteSecretUnlocked(pid, opts);
    });
  }

  async function deleteAllUnlocked(providerId) {
    const pid = assertProviderId(providerId);
    const meta = await readMeta(pid);
    const slots = meta.slots && typeof meta.slots === 'object' ? Object.keys(meta.slots) : [DEFAULT_SLOT];
    for (const slot of slots) {
      if (SLOT_RE.test(slot)) await backend.delete(secretAccount(pid, slot));
    }
    await backend.delete(metaAccount(pid));
    safeAudit({ op: 'delete-all', providerId: pid, at: new Date(now()).toISOString() });
    return { ok: true, providerId: pid };
  }

  async function deleteAll(providerId) {
    const pid = assertProviderId(providerId);
    return withLegacySlotLock(pid, function () {
      return deleteAllUnlocked(pid);
    });
  }

  // Metadata-only status; never returns the secret value.
  async function getStatus(providerId, opts) {
    const pid = assertProviderId(providerId);
    const so = opts || {};
    const slot = assertSlot(so.slot);
    let configured = false;
    try {
      const v = await backend.get(secretAccount(pid, slot));
      configured = typeof v === 'string' && v.length > 0;
    } catch (_e) {
      configured = false;
    }
    const meta = await readMeta(pid);
    const slotMeta = meta.slots && meta.slots[slot] ? meta.slots[slot] : null;
    return {
      providerId: pid,
      slot: slot,
      configured: configured,
      updatedAt: slotMeta && slotMeta.updatedAt ? slotMeta.updatedAt : null,
      rotatedAt: slotMeta && slotMeta.rotatedAt ? slotMeta.rotatedAt : null
    };
  }

  async function listStatuses(providerIds) {
    const ids = Array.isArray(providerIds) ? providerIds : [];
    const out = [];
    for (const id of ids) {
      if (typeof id === 'string' && PROVIDER_ID_RE.test(id)) out.push(await getStatus(id));
    }
    return out;
  }

  // Migrate an explicitly voiced legacy plaintext provider config:
  //   { providers: { [providerId]: { apiKey, slot? } } }
  // or [{ providerId, apiKey, slot? }].
  // Returns a sanitized copy with secret fields removed. Never touches llm-api-key.
  async function migrateLegacyConfig(legacyConfig) {
    const report = { migrated: [], skipped: [], sanitized: null };
    if (!legacyConfig || typeof legacyConfig !== 'object') {
      return Object.assign(report, { sanitized: legacyConfig === undefined ? null : legacyConfig });
    }
    const clone = JSON.parse(JSON.stringify(legacyConfig));
    const entries = [];
    if (Array.isArray(clone.providers)) {
      clone.providers.forEach(function (entry) {
        if (entry && typeof entry === 'object' && typeof entry.providerId === 'string') entries.push(entry);
      });
    } else if (clone.providers && typeof clone.providers === 'object') {
      Object.keys(clone.providers).forEach(function (pid) {
        const entry = clone.providers[pid];
        if (entry && typeof entry === 'object') entries.push(Object.assign({ providerId: pid }, entry));
      });
    }
    for (const entry of entries) {
      const pid = entry.providerId;
      let target = entry;
      if (Array.isArray(clone.providers)) target = entry;
      else target = clone.providers[pid];
      if (!PROVIDER_ID_RE.test(String(pid))) { report.skipped.push({ providerId: String(pid), reason: 'invalid-provider-id' }); continue; }
      const secretFields = ['apiKey', 'secret', 'token', 'accessToken'];
      let moved = false;
      for (const field of secretFields) {
        if (typeof target[field] === 'string' && target[field].length > 0) {
          const slot = field === 'apiKey' ? (target.slot || DEFAULT_SLOT) : field;
          await setSecret(pid, target[field], { slot: slot });
          delete target[field];
          moved = true;
        }
      }
      if (target.slot !== undefined) delete target.slot;
      if (moved) report.migrated.push({ providerId: pid });
      else report.skipped.push({ providerId: pid, reason: 'no-plaintext-secret' });
    }
    report.sanitized = clone;
    safeAudit({ op: 'migrate', migrated: report.migrated.length, skipped: report.skipped.length });
    return report;
  }

  const store = {
    backend: backend,
    setSecret: setSecret,
    setApiKey: setApiKey,
    rotateSecret: rotateSecret,
    getSecret: getSecret,
    getApiKey: getApiKey,
    deleteSecret: deleteSecret,
    deleteAll: deleteAll,
    getStatus: getStatus,
    listStatuses: listStatuses,
    migrateLegacyConfig: migrateLegacyConfig
  };
  if (legacyLockProvider) LEGACY_LOCKED_STORES.add(store);
  return store;
}

module.exports = {
  ACCOUNT_PREFIX: ACCOUNT_PREFIX,
  META_PREFIX: META_PREFIX,
  DEFAULT_SLOT: DEFAULT_SLOT,
  KNOWN_LLM_ACCOUNT: KNOWN_LLM_ACCOUNT,
  assertMainProcess: assertMainProcess,
  secretAccount: secretAccount,
  createMemoryBackend: createMemoryBackend,
  createVoiceCredentialStore: createVoiceCredentialStore,
  storeUsesLegacyLock: function (store) {
    return !!(store && typeof store === 'object' && LEGACY_LOCKED_STORES.has(store));
  }
};
