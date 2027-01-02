'use strict';

// Isolated AI credential registry test environment:
// temp SQLite Store + controllable clock + memory OS-credential backend.
// Never touches real user databases, keytar, or provider APIs.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadStoreFresh, restoreDrivers } = require('./plan-store');
let StoreCtor = null;
function getStoreCtor() {
  if (!StoreCtor) {
    const mod = loadStoreFresh(false);
    StoreCtor = mod.Store;
    restoreDrivers();
  }
  return StoreCtor;
}
const { createSecretStore, createMemoryBackend } = require('../../electron/ai/secret-store');
const { createAiCredentialService } = require('../../electron/ai/service');
const { createRegistry } = require('../../electron/ai/registry');
const { createLeaseManager } = require('../../electron/ai/lease-manager');
const { createCoordinator } = require('../../electron/ai/coordinator');

const START_MS = Date.parse('2026-12-28T00:00:00.000Z');

function createClock(startMs) {
  let t = startMs === undefined ? START_MS : startMs;
  return {
    now: function () { return t; },
    set: function (ms) { t = ms; },
    advance: function (ms) { t += ms; },
    iso: function () { return new Date(t).toISOString(); }
  };
}

function createLegacyReader(map) {
  const store = map || new Map();
  return {
    map: store,
    readLlmApiKey: async function () { return store.has('llm-api-key') ? store.get('llm-api-key') : null; },
    readVoiceKey: async function (providerId) {
      const k = 'voice-cred:' + providerId + ':api-key';
      return store.has(k) ? store.get(k) : null;
    }
  };
}

function createEnv(options) {
  const o = options || {};
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-ai-cred-'));
  const dbPath = path.join(tmpDir, o.dbName || 'test.db');
  const Store = getStoreCtor();
  const store = new Store(dbPath);
  if (store.mode !== 'sqlite') {
    throw new Error('test requires SQLite Store, got mode=' + store.mode + ' driver=' + store.driver);
  }
  const clock = createClock(o.startMs);
  const backend = createMemoryBackend();
  const secretStore = createSecretStore({ backend: backend });
  const legacyReader = createLegacyReader(o.legacy || new Map());
  const service = createAiCredentialService({
    store: store,
    now: clock.now,
    secretStore: secretStore,
    legacyReader: legacyReader,
    processInstanceId: o.processInstanceId || 'proc_test',
    leaseTtlMs: o.leaseTtlMs === undefined ? 1000 : o.leaseTtlMs,
    legacyLockTimeoutMs: o.legacyLockTimeoutMs,
    onCredentialRefChanged: o.onCredentialRefChanged
  });
  function cleanup() {
    try { store.close && store.close(); } catch (_e) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_e) {}
  }
  return {
    tmpDir: tmpDir,
    dbPath: dbPath,
    store: store,
    clock: clock,
    backend: backend,
    secretStore: secretStore,
    legacyReader: legacyReader,
    service: service,
    registry: service.registry,
    leaseManager: service.leaseManager,
    coordinator: service.coordinator,
    cleanup: cleanup
  };
}

function createCore(options) {
  const o = options || {};
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-ai-core-'));
  const Store = getStoreCtor();
  const store = new Store(path.join(tmpDir, 'core.db'));
  if (store.mode !== 'sqlite') throw new Error('SQLite required');
  const clock = createClock(o.startMs);
  const registry = createRegistry({ store: store, now: clock.now });
  const backend = createMemoryBackend();
  const secretStore = createSecretStore({ backend: backend });
  const leaseManager = createLeaseManager({ registry: registry, processInstanceId: o.processInstanceId || 'proc_core', ttlMs: o.ttlMs === undefined ? 1000 : o.ttlMs });
  const legacyReader = createLegacyReader(o.legacy || new Map());
  const coordinator = createCoordinator({ registry: registry, leaseManager: leaseManager, secretStore: secretStore, legacyReader: legacyReader, now: clock.now });
  function cleanup() {
    try { store.close && store.close(); } catch (_e) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_e) {}
  }
  return {
    tmpDir, store, clock, registry, backend, secretStore, leaseManager, legacyReader, coordinator, cleanup
  };
}

function insertActiveCredential(env, input) {
  const inp = input || {};
  const issuer = inp.issuer || 'openai';
  const credId = inp.credentialId || env.registry.newId('cred_');
  const scope = inp.scope || { region: 'global', workspaceId: null, accountType: 'payg', productScope: [], apiProducts: [] };
  const insertInput = {
    credentialId: credId,
    issuer: issuer,
    label: inp.label || 'test',
    status: 'active',
    credentialVersion: 1,
    activeSecretVersion: 1,
    scope: scope
  };
  if (Object.prototype.hasOwnProperty.call(inp, 'authScheme')) insertInput.authScheme = inp.authScheme;
  const cred = env.registry.insertCredential(insertInput);
  if (inp.secret) env.backend._map.set('Rokit|ai-cred:' + credId + ':v1', inp.secret);
  return cred;
}

module.exports = { createEnv, createCore, createClock, createLegacyReader, insertActiveCredential, START_MS };
