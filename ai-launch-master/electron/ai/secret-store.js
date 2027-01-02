'use strict';

// OS credential-manager adapter for Phase 1 AI Credentials.
// Service: Rokit, account: ai-cred:<credentialId>:v<n>. Only the main process
// uses this module. Secret values never appear in return payloads/logs/errors.

const SERVICE = 'Rokit';
const ACCOUNT_PREFIX = 'ai-cred:';
const MAX_SECRET_LENGTH = 8192;

function accountFor(credentialId, version) {
  const id = String(credentialId || '');
  const v = Number(version);
  if (!/^cred_[A-Za-z0-9_-]+$/.test(id)) throw new TypeError('invalid credentialId');
  if (!Number.isInteger(v) || v < 1) throw new TypeError('invalid credentialVersion');
  return ACCOUNT_PREFIX + id + ':v' + v;
}

function validateNewSecret(secret) {
  if (typeof secret !== 'string') return { ok: false, reason: 'secret_invalid_type' };
  const trimmed = secret.trim();
  if (!trimmed) return { ok: false, reason: 'secret_empty' };
  if (trimmed.length > MAX_SECRET_LENGTH) return { ok: false, reason: 'secret_too_long' };
  if (/\s/.test(trimmed)) return { ok: false, reason: 'secret_contains_whitespace' };
  for (const ch of Array.from(trimmed)) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return { ok: false, reason: 'secret_contains_control_char' };
  }
  return { ok: true, value: trimmed };
}

function loadDefaultKeytarBackend() {
  try {
    const keytar = require('keytar');
    if (!keytar || typeof keytar.setPassword !== 'function') return null;
    return keytar;
  } catch (_e) {
    return null;
  }
}

function createSecretStore(options) {
  const o = options || {};
  const service = typeof o.service === 'string' && o.service ? o.service : SERVICE;
  let backend = o.backend || null;
  if (backend === undefined) backend = null;

  function getBackend() {
    if (backend) return backend;
    backend = loadDefaultKeytarBackend();
    return backend;
  }

  async function writeSecret(credentialId, version, secret) {
    const account = accountFor(credentialId, version);
    const check = validateNewSecret(secret);
    if (!check.ok) return { ok: false, persisted: false, account: account, errorCode: check.reason };
    const b = getBackend();
    if (!b || typeof b.setPassword !== 'function') {
      return { ok: false, persisted: false, account: account, errorCode: 'keytar_unavailable' };
    }
    try {
      const result = await b.setPassword(service, account, check.value);
      // keytar resolves true/undefined on persistence; explicit false means failure.
      if (result === false) return { ok: false, persisted: false, account: account, errorCode: 'keytar_unavailable' };
      return { ok: true, persisted: true, account: account };
    } catch (_e) {
      return { ok: false, persisted: false, account: account, errorCode: 'keytar_unavailable' };
    }
  }

  async function readSecret(credentialId, version) {
    let account;
    try { account = accountFor(credentialId, version); }
    catch (_e) { return { ok: false, value: null, account: null, errorCode: 'invalid_reference' }; }
    const b = getBackend();
    if (!b || typeof b.getPassword !== 'function') {
      return { ok: false, value: null, account: account, errorCode: 'keytar_unavailable' };
    }
    try {
      const value = await b.getPassword(service, account);
      if (typeof value !== 'string' || value === '') {
        return { ok: false, value: null, account: account, errorCode: 'secret_not_found' };
      }
      return { ok: true, value: value, account: account };
    } catch (_e) {
      return { ok: false, value: null, account: account, errorCode: 'secret_unavailable' };
    }
  }

  async function removeSecret(credentialId, version) {
    let account;
    try { account = accountFor(credentialId, version); }
    catch (_e) { return { ok: false, existed: false, account: null, errorCode: 'invalid_reference' }; }
    const b = getBackend();
    if (!b || typeof b.deletePassword !== 'function') {
      return { ok: false, existed: false, account: account, errorCode: 'keytar_unavailable' };
    }
    try {
      const existed = await b.deletePassword(service, account);
      // Confirm absence after deletion; an account still readable is a failure.
      if (typeof b.getPassword === 'function') {
        const check = await b.getPassword(service, account);
        if (typeof check === 'string' && check !== '') {
          return { ok: false, existed: !!existed, account: account, errorCode: 'secret_delete_unconfirmed' };
        }
      }
      return { ok: true, existed: existed === true, account: account };
    } catch (_e) {
      return { ok: false, existed: false, account: account, errorCode: 'keytar_unavailable' };
    }
  }

  async function hasSecret(credentialId, version) {
    const r = await readSecret(credentialId, version);
    return r.ok === true;
  }

  return {
    service: service,
    accountFor: accountFor,
    validateNewSecret: validateNewSecret,
    writeSecret: writeSecret,
    readSecret: readSecret,
    removeSecret: removeSecret,
    hasSecret: hasSecret
  };
}

function createMemoryBackend(options) {
  const o = options || {};
  const map = o.map instanceof Map ? o.map : new Map();
  const state = {
    failSet: false,
    failGet: false,
    failDelete: false,
    persistFalse: false,
    failDeleteKeys: new Set()
  };
  return {
    _map: map,
    _state: state,
    async setPassword(service, account, value) {
      if (state.failSet || (o.failSet && o.failSet(service, account, value))) {
        throw new Error('mock keytar set failure');
      }
      if (state.persistFalse) return false;
      map.set(service + '|' + account, value);
      return true;
    },
    async getPassword(service, account) {
      if (state.failGet || (o.failGet && o.failGet(service, account))) {
        throw new Error('mock keytar get failure');
      }
      const key = service + '|' + account;
      return map.has(key) ? map.get(key) : null;
    },
    async deletePassword(service, account) {
      const key = service + '|' + account;
      if (state.failDeleteKeys.has(key)) throw new Error('mock keytar delete failure');
      if (state.failDelete || (o.failDelete && o.failDelete(service, account))) {
        throw new Error('mock keytar delete failure');
      }
      if (!map.has(key)) return false;
      map.delete(key);
      return true;
    }
  };
}

module.exports = {
  SERVICE: SERVICE,
  ACCOUNT_PREFIX: ACCOUNT_PREFIX,
  accountFor: accountFor,
  validateNewSecret: validateNewSecret,
  createSecretStore: createSecretStore,
  createMemoryBackend: createMemoryBackend
};
