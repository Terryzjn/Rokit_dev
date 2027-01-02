'use strict';

// Repair 005 测试辅助：持久化 SQLite Store + 文件型 OS 凭据后端（跨子进程共享）。
// 仅测试使用，不触碰真实 keytar/用户凭据/网络。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadStoreFresh, restoreDrivers } = require('./plan-store');
const { createSecretStore } = require('../../electron/ai/secret-store');
const { createAiCredentialService } = require('../../electron/ai/service');
const { createOnlineVoiceOperationStorage } = require('../../electron/voice/online-voice-operation-storage');
const { createOnlineVoiceOperationManager } = require('../../electron/voice/online-voice-operation');
const { createOnlineTtsService } = require('../../electron/voice/online-tts-service');
const credentials = require('../../electron/voice/credentials');
const catalog = require('../../electron/ai/capability-catalog');

let StoreCtor = null;
let globalSeq = 0;
function getStoreCtor() {
  if (!StoreCtor) {
    const mod = loadStoreFresh(false);
    StoreCtor = mod.Store;
    restoreDrivers();
  }
  return StoreCtor;
}

function createClock(startMs) {
  let t = startMs === undefined ? Date.parse('2026-12-28T00:00:00.000Z') : startMs;
  return { now: function () { return t; }, set: function (v) { t = v; }, advance: function (d) { t += d; } };
}

function createFileBackend(filePath) {
  function readMap() {
    try {
      if (!fs.existsSync(filePath)) return {};
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_e) { return {}; }
  }
  function writeMap(map) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(map), 'utf8');
  }
  return {
    async setPassword(service, account, value) {
      const map = readMap();
      map[service + '|' + account] = value;
      writeMap(map);
      return true;
    },
    async getPassword(service, account) {
      const map = readMap();
      const key = service + '|' + account;
      return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
    },
    async deletePassword(service, account) {
      const map = readMap();
      const key = service + '|' + account;
      const had = Object.prototype.hasOwnProperty.call(map, key);
      if (had) { delete map[key]; writeMap(map); }
      return had;
    }
  };
}

function createLegacyReader() {
  return {
    readLlmApiKey: async function () { return null; },
    readVoiceKey: async function () { return null; }
  };
}

function createPersistentEnv(opts) {
  const o = opts || {};
  const dir = o.dir;
  const dbPath = o.dbPath || path.join(dir, 'test.db');
  const secretPath = o.secretPath || path.join(dir, 'secrets.json');
  const Store = getStoreCtor();
  const store = new Store(dbPath);
  if (store.mode !== 'sqlite') throw new Error('SQLite required for repair-005 tests, got ' + store.mode);
  const clock = createClock(o.startMs);
  const backend = createFileBackend(secretPath);
  const secretStore = createSecretStore({ backend: backend });
  const legacyReader = createLegacyReader();
  const service = createAiCredentialService({
    store: store,
    now: clock.now,
    secretStore: secretStore,
    legacyReader: legacyReader,
    processInstanceId: o.processInstanceId || ('proc_' + process.pid),
    leaseTtlMs: o.leaseTtlMs === undefined ? 1000 : o.leaseTtlMs,
    legacyLockTimeoutMs: o.legacyLockTimeoutMs
  });
  const tts = createOnlineTtsService({
    userDataDir: path.join(dir, 'voice'),
    credentialStore: credentials.createVoiceCredentialStore({ backend: credentials.createMemoryBackend() })
  });
  const storage = createOnlineVoiceOperationStorage({ getStore: function () { return store; } });
  function buildManager(overrides) {
    const ov = overrides || {};
    return createOnlineVoiceOperationManager({
      storage: storage,
      getRegistry: function () { return service.registry; },
      getService: function () { return service; },
      getCapability: function (id) { return catalog.getCapability(id); },
      getProviderInfo: function (pid) { return tts.getProviderCapabilityInfo(pid); },
      now: clock.now,
      newId: function (prefix) { globalSeq++; return String(prefix || 'id_') + globalSeq + '_' + process.pid; },
      maxRecords: 100,
      ...(ov || {})
    });
  }
  return {
    dir: dir,
    dbPath: dbPath,
    secretPath: secretPath,
    store: store,
    clock: clock,
    backend: backend,
    secretStore: secretStore,
    service: service,
    registry: service.registry,
    coordinator: service.coordinator,
    tts: tts,
    storage: storage,
    buildManager: buildManager,
    close: function () { try { store.close && store.close(); } catch (_e) {} },
    cleanup: function () {
      try { store.close && store.close(); } catch (_e) {}
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) {}
    }
  };
}

function pilotScope(tts, pid, overrides) {
  const info = tts.getProviderCapabilityInfo(pid);
  const allowed = (info && info.allowedAccountTypes) || [];
  const acct = allowed.indexOf('payg') >= 0 ? 'payg' : (allowed[0] || 'unknown');
  return Object.assign({
    accountType: acct,
    region: (info && info.defaults && info.defaults.region) || (info && info.allowedRegions && info.allowedRegions[0]) || 'global',
    workspaceId: (info && info.requirements && info.requirements.workspaceRequired === true) ? 'ws-rokit-a' : ''
  }, overrides || {});
}

function readRawDoc(store) {
  const raw = store.getSettingKv('voiceOnlineOperations');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_e) { return null; }
}

function collectState(env, oldOpId, oldCid, extraConsumers, capabilityId, primaryConsumerId) {
  const doc = readRawDoc(env.store);
  const ops = doc && doc.operations ? doc.operations : {};
  const reg = env.registry;
  const bindings = {};
  const consumers = Array.isArray(extraConsumers) ? extraConsumers : [];
  const capId = capabilityId || (env.tts.getProviderCapabilityInfo('deepseek') || {}).capabilityId;
  for (const c of consumers) {
    try {
      const b = reg.getBinding(c, capId);
      bindings[c] = b && b.credentialRef ? b.credentialRef.credentialId : null;
    } catch (_e) { bindings[c] = 'ERROR'; }
  }
  function credInfo(cid) {
    if (!cid) return null;
    try {
      const c = reg.getCredential(cid);
      return c ? { credentialId: c.credentialId, status: c.status } : { credentialId: cid, status: 'missing' };
    } catch (_e) { return { credentialId: cid, status: 'ERROR' }; }
  }
  const oldRec = oldOpId ? ops[oldOpId] || null : null;
  const newOps = Object.keys(ops).filter(function (id) { return id !== oldOpId && ops[id] && (ops[id].replaceRecovery || ops[id].replacesOperationId === oldOpId); });
  const newOpId = newOps.length ? newOps[0] : null;
  const newRec = newOpId ? ops[newOpId] : null;
  return {
    credentials: (function () {
      const out = {};
      if (oldCid) out.old = credInfo(oldCid);
      if (newRec && (newRec.credentialId || (newRec.replaceRecovery && newRec.replaceRecovery.newCredentialId))) {
        out.new = credInfo(newRec.credentialId || newRec.replaceRecovery.newCredentialId);
        out.newId = newRec.credentialId || newRec.replaceRecovery.newCredentialId;
      }
      return out;
    })(),
    bindings: bindings,
    oldOperation: oldRec ? {
      state: oldRec.state,
      revision: oldRec.revision,
      credentialId: oldRec.credentialId || null,
      mirrorState: oldRec.mirrorState || null,
      requiresVerification: oldRec.requiresVerification === true
    } : null,
    newOperation: newRec ? {
      operationId: newOpId,
      state: newRec.state,
      revision: newRec.revision,
      credentialId: newRec.credentialId || null,
      mirrorState: newRec.mirrorState || null,
      requiresVerification: newRec.requiresVerification === true,
      stage: newRec.replaceRecovery ? newRec.replaceRecovery.stage : null,
      completed: !!(newRec.replaceRecovery && newRec.replaceRecovery.completed === true),
      rolledBack: !!(newRec.replaceRecovery && newRec.replaceRecovery.rolledBack === true)
    } : null,
    allOperations: Object.keys(ops).map(function (id) {
      const r = ops[id];
      return { operationId: id, state: r.state, revision: r.revision, hasRecovery: !!r.replaceRecovery };
    }),
    oldBinding: (function () {
      try {
        const b = reg.getBinding(primaryConsumerId || ((consumers[0]) || 'online-tts:deepseek'), capId);
        return b && b.credentialRef ? b.credentialRef.credentialId : null;
      } catch (_e) { return 'ERROR'; }
    })()
  };
}

module.exports = {
  createPersistentEnv,
  createFileBackend,
  pilotScope,
  readRawDoc,
  collectState
};