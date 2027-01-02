// P2-3 综合整改 003 专项测试（阻断缺陷 A-01/A-09、A-05、A-07）
//
// 全部离线：真实能力目录 + 真实 policy + 真实生产管理器/服务门禁；
// 不调用真实在线 API / 收费 TTS / 真实凭据 / Keytar。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const catalog = require('../electron/ai/capability-catalog');
const policy = require('../electron/ai/policy');
const registryMod = require('../electron/ai/registry');
const credentials = require('../electron/voice/credentials');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const { createOnlineVoiceOperationManager } = require('../electron/voice/online-voice-operation.js');

const TMP_ROOT = 'C:/Users/Administrator/AppData/Local/Temp/opencode';
const tmpDirs = [];
function mkTmpDir() {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const d = fs.mkdtempSync(path.join(TMP_ROOT, 'p23003-'));
  tmpDirs.push(d);
  return d;
}
afterAll(function () {
  for (const d of tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_e) {}
  }
});

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function deferred() {
  let resolve, reject;
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
  return { promise: promise, resolve: resolve, reject: reject };
}
const tick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };
async function flush(n) { for (let i = 0; i < (n || 4); i++) await tick(); }

function makeEnv(opts) {
  opts = opts || {};
  const h = {
    providers: {},
    registry: { available: true, operations: {}, credentials: {}, bindings: {} },
    storage: { raw: opts.raw ? clone(opts.raw) : null, saves: 0, failSave: false },
    calls: [], statusCalls: [], revokeCalls: [], deleteCalls: [],
    seq: 0, credSeq: 0, tickN: 0,
    secretInputImpl: null, revokeImpl: null, deleteImpl: null,
    failBind: false, enableServiceBind: false
  };
  h.dir = mkTmpDir();
  h.backend = credentials.createMemoryBackend();
  h.credentialStore = credentials.createVoiceCredentialStore({ backend: h.backend });
  h.realSvc = createOnlineTtsService({ userDataDir: h.dir, credentialStore: h.credentialStore });

  const engines = h.realSvc.listOnlineEngines();
  for (const e of engines) {
    const pid = e.providerId || e.id;
    const info = h.realSvc.getProviderCapabilityInfo(pid);
    if (info) h.providers[pid] = info;
  }
  h.pidByCap = {};
  Object.keys(h.providers).forEach(function (pid) {
    if (h.providers[pid].capabilityId) h.pidByCap[h.providers[pid].capabilityId] = pid;
  });

  h.addCred = function (providerId, overrides) {
    const o = overrides || {};
    const info = h.realSvc.getProviderCapabilityInfo(providerId);
    if (!info) throw new Error('unknown provider ' + providerId);
    const allowed = info.allowedAccountTypes || [];
    const defAcct = allowed.indexOf('payg') >= 0 ? 'payg' : (allowed[0] || 'unknown');
    const cid = o.credentialId || ('cred_' + (++h.credSeq));
    const issuer = o.issuer !== undefined ? o.issuer : info.issuer;
    const scopeIn = {
      accountType: o.accountType !== undefined ? o.accountType : defAcct,
      region: o.region !== undefined ? o.region : (info.defaults && info.defaults.region ? info.defaults.region : (info.allowedRegions[0] || 'global')),
      workspaceId: o.workspaceId !== undefined ? o.workspaceId : (info.requirements && info.requirements.workspaceRequired === true ? 'ws-rokit-a' : ''),
      apiProducts: [info.apiProduct], productScope: [info.apiProduct]
    };
    const scopeNorm = registryMod.normalizeScope(scopeIn);
    const scheme = o.authScheme !== undefined ? o.authScheme : info.authScheme;
    const fp = registryMod.computeScopeFingerprint(issuer, scopeNorm, scheme);
    const cred = {
      credentialId: cid, issuer: issuer, label: o.label || '', status: o.status || 'active',
      credentialVersion: 1, activeSecretVersion: 1, scope: scopeNorm, authScheme: scheme,
      scopeRevision: 0, scopeFingerprint: fp
    };
    h.registry.credentials[cid] = cred;
    if (o.bind !== false) {
      h.registry.bindings[info.consumerId + '|' + info.capabilityId] = {
        consumerId: info.consumerId, capabilityId: info.capabilityId, providerId: info.providerId,
        credentialRef: { credentialId: cid, issuer: issuer }, boundScope: null
      };
    }
    return cred;
  };

  h.registry.getOperation = function (opId) { return h.registry.operations[opId] || null; };
  h.registry.getCredential = function (cid) { return h.registry.credentials[cid] || null; };
  h.registry.getBinding = function (consumerId, capabilityId) {
    return h.registry.bindings[consumerId + '|' + capabilityId] || null;
  };
  h.registry.listBindings = function (filter) {
    const out = [];
    const f = filter || {};
    Object.keys(h.registry.bindings).forEach(function (k) {
      const b = h.registry.bindings[k];
      if (!b) return;
      const cid = b.credentialRef && b.credentialRef.credentialId;
      if (f.credentialId && cid !== f.credentialId) return;
      if (f.consumerId && b.consumerId !== f.consumerId) return;
      out.push(clone(b));
    });
    return out;
  };
  h.registry.bindConsumer = function (input) {
    if (h.failBind) throw new Error('bind_denied');
    const b = {
      consumerId: input.consumerId, capabilityId: input.capabilityId,
      providerId: input.providerId || '', boundScope: input.boundScope || null,
      credentialRef: { credentialId: input.credentialId, issuer: input.issuer || '' }
    };
    h.registry.bindings[input.consumerId + '|' + input.capabilityId] = b;
    return clone(b);
  };
  h.registry.removeBinding = function (consumerId, capabilityId) {
    const k = consumerId + '|' + capabilityId;
    if (h.registry.bindings[k]) { delete h.registry.bindings[k]; return 1; }
    return 0;
  };
  h.registry.removeBindingsForCredential = function (credentialId) {
    let n = 0;
    Object.keys(h.registry.bindings).forEach(function (k) {
      const b = h.registry.bindings[k];
      if (b && b.credentialRef && b.credentialRef.credentialId === credentialId) { delete h.registry.bindings[k]; n++; }
    });
    return n;
  };

  h.defaultSecret = function (payload) {
    const pid = h.pidByCap[payload.capabilityId] || null;
    if (!pid) return { ok: false, reasonCode: 'capability_not_found' };
    const info = h.realSvc.getProviderCapabilityInfo(pid);
    const scopeIn = payload.scope || {};
    const cred = h.addCred(pid, {
      issuer: info.issuer,
      accountType: scopeIn.accountType || 'unknown',
      region: scopeIn.region || (info.defaults && info.defaults.region) || info.allowedRegions[0] || 'global',
      workspaceId: scopeIn.workspaceId || '',
      authScheme: payload.authScheme || info.authScheme, bind: true
    });
    h.registry.operations[payload.opId] = {
      opId: payload.opId, operationId: payload.opId, credentialId: cred.credentialId,
      operationSnapshot: { credentialId: cred.credentialId }
    };
    return {
      ok: true, credentialId: cred.credentialId,
      credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer },
      issuer: cred.issuer, credential: { issuer: cred.issuer }, capabilityId: payload.capabilityId
    };
  };

  h.defaultConsumerStatus = function (input, context) {
    try {
      const cap = catalog.getCapability(input && input.capabilityId);
      if (!cap) return { ok: false, reasonCode: 'capability_not_found', dimensions: null };
      const cid = input && input.credentialRef ? input.credentialRef.credentialId : '';
      const cred = cid ? (h.registry.credentials[cid] || null) : null;
      const result = policy.evaluatePolicy({
        capability: cap, credential: cred, credentialRef: input.credentialRef || null,
        context: context || {}, providerAuthScheme: input.providerAuthScheme, otherBindings: []
      });
      if (result.ok !== true) {
        return { ok: true, blocking: true, reasonCode: result.reasonCode, scopeDetail: result.scopeDetail || null, dimensions: result.dimension || null };
      }
      return { ok: true, blocking: false, reasonCode: null, scopeDetail: null, dimensions: result.dimension || null };
    } catch (_e) { return { ok: false, reasonCode: 'consumer_status_exception', dimensions: null }; }
  };

  h.service = {
    secretInput: function (payload) {
      h.calls.push(clone(payload));
      if (h.secretInputImpl) return h.secretInputImpl(clone(payload));
      return h.defaultSecret(payload);
    },
    consumerStatus: function (input, context) { return h.defaultConsumerStatus(input, context); },
    revoke: function (input) {
      h.revokeCalls.push(clone(input));
      if (h.revokeImpl) return h.revokeImpl(input);
      const c = h.registry.credentials[input.credentialId];
      if (!c) return Promise.resolve({ ok: false, reasonCode: 'credential_deleted' });
      if (c.status === 'deleted') return Promise.resolve({ ok: false, reasonCode: 'credential_deleted' });
      c.status = 'revoked';
      return Promise.resolve({ ok: true });
    },
    delete: function (input) {
      h.deleteCalls.push(clone(input));
      if (h.deleteImpl) return h.deleteImpl(input);
      const cid = input.credentialId;
      if (h.registry.credentials[cid]) h.registry.credentials[cid].status = 'deleted';
      Object.keys(h.registry.operations).forEach(function (k) {
        if (h.registry.operations[k] && h.registry.operations[k].credentialId === cid) delete h.registry.operations[k];
      });
      Object.keys(h.registry.bindings).forEach(function (k) {
        const b = h.registry.bindings[k];
        if (b && b.credentialRef && b.credentialRef.credentialId === cid) delete h.registry.bindings[k];
      });
      return Promise.resolve({ ok: true });
    }
  };
  if (opts.serviceBind) {
    h.service.bind = function (input) {
      if (h.failBind) return Promise.resolve({ ok: false, reasonCode: 'bind_denied' });
      try {
        const b = h.registry.bindConsumer({
          consumerId: input.consumerId, capabilityId: input.capabilityId,
          providerId: (h.providers[oldProviderFromBinding(h, input)] || {}).providerId || '',
          credentialId: input.credentialId, issuer: input.issuer
        });
        return Promise.resolve({ ok: true, bindingSummary: b });
      } catch (_e) { return Promise.resolve({ ok: false, reasonCode: 'bind_denied' }); }
    };
  }
  function oldProviderFromBinding() { return ''; }

  h.defaultScope = function (providerId, overrides) {
    const info = h.realSvc.getProviderCapabilityInfo(providerId);
    const allowed = info.allowedAccountTypes || [];
    const acct = allowed.indexOf('payg') >= 0 ? 'payg' : (allowed[0] || 'unknown');
    return Object.assign({
      accountType: acct,
      region: (info.defaults && info.defaults.region) || info.allowedRegions[0] || 'global',
      workspaceId: info.requirements && info.requirements.workspaceRequired === true ? 'ws-rokit-a' : ''
    }, overrides || {});
  };

  h.buildManager = function () {
    h.manager = createOnlineVoiceOperationManager({
      storage: {
        load: function () { return h.storage.raw ? clone(h.storage.raw) : null; },
        save: function (obj) {
          if (h.storage.failSave) throw new Error('storage_write_failed');
          h.storage.raw = clone(obj);
          h.storage.saves++;
        }
      },
      getRegistry: function () { return h.registry; },
      getService: function () { return h.service; },
      getCapability: function (id) { return catalog.getCapability(id); },
      getProviderInfo: function (pid) { return h.realSvc.getProviderCapabilityInfo(pid); },
      now: function () { h.tickN++; return 1700000000000 + h.tickN * 1000; },
      newId: function (prefix) { h.seq++; return String(prefix || 'id_') + h.seq; }
    });
    return h.manager;
  };
  h.reload = function () { return h.buildManager(); };
  h.seedCreated = async function (o) {
    o = o || {};
    const pid = o.providerId || 'deepseek';
    const prep = h.manager.prepare({
      providerId: pid, scope: h.defaultScope(pid, o.scope), operationId: o.operationId, label: o.label
    });
    if (!prep.ok) throw new Error('seed prepare failed: ' + prep.reasonCode);
    const created = await h.manager.createCredential({
      operationId: prep.operation.operationId, newSecret: o.secret || 'sk-HARNESS-SECRET-123456'
    });
    if (!created.ok) throw new Error('seed create failed: ' + created.reasonCode + ' ' + JSON.stringify(created));
    return { prep: prep, created: created, operationId: prep.operation.operationId, opKey: prep.operation.opId };
  };
  h.buildManager();
  if (opts.main) buildMainSandbox(h, opts);
  return h;
}

const mainSrcFull = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
function buildMainSandbox(h, opts) {
  const start = mainSrcFull.indexOf('var _ONLINE_SAVE_ID_RE');
  const end = mainSrcFull.indexOf("_ipc.handle('voice-engine:list'", start);
  if (start < 0 || end < 0) throw new Error('cannot extract main online save gate');
  const gateCode = mainSrcFull.slice(start, end);
  const handlers = {};
  h.saveCalls = [];
  h.saveImpl = opts && opts.saveImpl ? opts.saveImpl : null;
  h.doMainSave = async function (pid, sp) {
    h.saveCalls.push({ providerId: pid, payload: clone(sp) });
    if (h.saveImpl) return await h.saveImpl(pid, sp);
    return { ok: true, providerId: pid, config: clone(sp.config || {}), credentialRef: sp.credentialRef ? clone(sp.credentialRef) : null };
  };
  h.mainSvc = {
    getProviderCapabilityInfo: function (pid) { return h.realSvc.getProviderCapabilityInfo(pid); },
    resolveSaveContext: function (pid, cfg, scope) { return h.realSvc.resolveSaveContext(pid, cfg, scope); },
    listOnlineEngines: function () { return h.realSvc.listOnlineEngines(); },
    saveQwen: async function (sp) { return await h.doMainSave('aliyun-qwen', sp); },
    saveMinimax: async function (sp) { return await h.doMainSave('aliyun-minimax', sp); },
    saveProvider: async function (pid, sp) { return await h.doMainSave(pid, sp); }
  };
  const testMainWindow = { webContents: {}, isDestroyed: function () { return false; } };
  const sb = {
    console: console,
    crypto: require('crypto'),
    aiCredentialService: { registry: h.registry },
    // Repair 009 / N-A：VM 切片夹具提供主进程权威 gate 与可信窗口。
    startupRecoveryGate: 'ready',
    startupRecoveryDegraded: false,
    mainWindow: testMainWindow,
    _ipc: { handle: function (name, fn) { handlers[name] = fn; } },
    _getOnlineTtsService: function () { return h.mainSvc; },
    _getOnlineVoiceOpManager: function () { return h.manager; },
    require: function (id) {
      if (id === './ai/registry') return registryMod;
      throw new Error('unexpected require in gate sandbox: ' + id);
    }
  };
  vm.createContext(sb);
  vm.runInContext(gateCode, sb);
  h.handlers = handlers;
  h.invoke = async function (name, payload) {
    const fn = handlers[name];
    if (typeof fn !== 'function') throw new Error('missing handler ' + name);
    return await fn({ sender: testMainWindow.webContents }, payload);
  };
  return h;
}

// ================= A-01 / A-09 terminate fail-closed =================
describe('A-01/A-09 terminate fail-closed', function () {
  async function seedCreatingNoCred() {
    const h = makeEnv();
    const prep = h.manager.prepare({ providerId: 'deepseek', scope: h.defaultScope('deepseek') });
    if (!prep.ok) throw new Error('prepare failed');
    const opId = prep.operation.operationId;
    h.storage.raw.operations[opId].state = 'creating';
    h.storage.raw.operations[opId].credentialCreated = false;
    h.reload();
    return { h: h, opId: opId };
  }

  test('A-01/A-09 原始复现：creating+无本地凭据+Registry 不可用时 terminate 不返回成功且保持未终止', async function () {
    const s = await seedCreatingNoCred();
    s.h.registry.available = false;
    const term = await s.h.manager.terminate({ operationId: s.opId });
    expect(term.ok).toBe(false);
    expect(term.reasonCode).toBe('registry_unavailable');
    expect(term.retryable).toBe(true);
    expect(term.terminated).not.toBe(true);
    const rec = s.h.manager.get({ operationId: s.opId }).operation;
    expect(rec.state).not.toBe('terminated');
    expect(rec.requiresVerification).toBe(true);
    expect(s.h.revokeCalls.length).toBe(0);
    expect(s.h.deleteCalls.length).toBe(0);
  });

  test('A-09 异常分支：getOperation 抛错时 fail-closed registry_unavailable，恢复后可重试成功', async function () {
    const s = await seedCreatingNoCred();
    let throwNow = true;
    s.h.registry.getOperation = function (opId) {
      if (throwNow) throw new Error('registry_busy');
      return s.h.registry.operations[opId] || null;
    };
    const term1 = await s.h.manager.terminate({ operationId: s.opId });
    expect(term1.ok).toBe(false);
    expect(term1.reasonCode).toBe('registry_unavailable');
    expect(term1.retryable).toBe(true);
    const rec1 = s.h.manager.get({ operationId: s.opId }).operation;
    expect(rec1.state).not.toBe('terminated');
    expect(rec1.requiresVerification).toBe(true);

    // 失败后重试：Registry 恢复可用且确认无操作/无凭据 -> 幂等终止
    throwNow = false;
    const term2 = await s.h.manager.terminate({ operationId: s.opId });
    expect(term2.ok).toBe(true);
    expect(term2.terminated).toBe(true);
    expect(term2.alreadyTerminated).toBe(false);
    expect(term2.credentialDeleted).toBe(false);
    expect(s.h.manager.get({ operationId: s.opId }).operation.state).toBe('terminated');

    // 已终止重复调用保持幂等
    const term3 = await s.h.manager.terminate({ operationId: s.opId });
    expect(term3.ok).toBe(true);
    expect(term3.alreadyTerminated).toBe(true);
  });

  test('A-01 Registry 返回操作但解析不出凭据 ID：operation_uncertain，不终止', async function () {
    const s = await seedCreatingNoCred();
    const opRec = s.h.storage.raw.operations[s.opId];
    s.h.registry.operations[opRec.opId] = { opId: opRec.opId, operationId: opRec.opId };
    const term = await s.h.manager.terminate({ operationId: s.opId });
    expect(term.ok).toBe(false);
    expect(term.reasonCode).toBe('operation_uncertain');
    expect(term.retryable).toBe(true);
    const rec = s.h.manager.get({ operationId: s.opId }).operation;
    expect(rec.state).not.toBe('terminated');
    expect(rec.requiresVerification).toBe(true);
  });

  test('A-01 Registry 可用且确认无操作/无凭据：空操作幂等终止，不调用 revoke/delete', async function () {
    const s = await seedCreatingNoCred();
    const term = await s.h.manager.terminate({ operationId: s.opId });
    expect(term.ok).toBe(true);
    expect(term.terminated).toBe(true);
    expect(term.credentialDeleted).toBe(false);
    expect(term.alreadyTerminated).toBe(false);
    expect(term.operation.state).toBe('terminated');
    expect(term.operation.requiresVerification).toBe(false);
    expect(s.h.revokeCalls.length).toBe(0);
    expect(s.h.deleteCalls.length).toBe(0);
  });
});

// ================= A-05 replace 回滚保持旧绑定 =================
describe('A-05 replace 回滚保持旧 consumer 绑定', function () {
  function oldRevokeFails(h, oldCid) {
    h.revokeImpl = function (input) {
      if (input.credentialId === oldCid) return Promise.resolve({ ok: false, reasonCode: 'revoke_denied' });
      const c = h.registry.credentials[input.credentialId];
      if (c && c.status !== 'deleted') c.status = 'revoked';
      return Promise.resolve({ ok: true });
    };
  }

  test('A-05 原始复现：旧终止失败后新凭据回滚、旧 consumer 绑定/旧记录/validateForSave 恢复', async function () {
    const h = makeEnv();
    const s = await h.seedCreated({ providerId: 'deepseek' });
    const oldCid = s.created.credentialId;
    const dsInfo = h.realSvc.getProviderCapabilityInfo('deepseek');
    const oldConsumer = dsInfo.consumerId;
    const oldCap = dsInfo.capabilityId;
    expect(h.registry.getBinding(oldConsumer, oldCap).credentialRef.credentialId).toBe(oldCid);
    oldRevokeFails(h, oldCid);

    const r = await h.manager.replace({
      providerId: 'deepseek', operationId: s.operationId,
      scope: s.prep.operation.scope, newSecret: 'sk-NEW-REPLACE-003-123456'
    });
    expect(r.ok).toBe(false);
    expect(r.action).toBe('replace_failed');
    expect(r.reasonCode).toBe('revoke_denied');
    expect(r.rollback).toBeTruthy();
    expect(r.rollback.ok).toBe(true);
    expect(r.rollback.deleted).toBe(true);
    expect(r.rollback.credentialStatus).toBe('deleted');
    expect(r.oldRestore).toBeTruthy();
    expect(r.oldRestore.ok).toBe(true);
    expect(r.oldRestore.bindingsRestored).toBe(true);
    expect(r.oldRestore.recordRestored).toBe(true);

    // 旧凭据保持 active，旧绑定完整恢复，无新凭据残留绑定
    expect(h.registry.credentials[oldCid].status).toBe('active');
    const bindingAfter = h.registry.getBinding(oldConsumer, oldCap);
    expect(bindingAfter).toBeTruthy();
    expect(bindingAfter.credentialRef.credentialId).toBe(oldCid);
    const newBindings = h.registry.listBindings({ credentialId: r.rollback.credentialId });
    expect(newBindings.length).toBe(0);

    // 新凭据已删除，新操作 terminated
    expect(h.registry.credentials[r.rollback.credentialId].status).toBe('deleted');
    expect(h.manager.get({ operationId: r.operation.operationId }).operation.state).toBe('terminated');

    // 旧操作记录恢复且 validateForSave 恢复成功
    const oldRec = h.manager.get({ operationId: s.operationId }).operation;
    expect(oldRec.state).not.toBe('terminated');
    expect(oldRec.credentialRef.credentialId).toBe(oldCid);
    const val = h.manager.validateForSave({ providerId: 'deepseek', operationId: s.operationId, scope: h.defaultScope('deepseek') });
    expect(val.ok).toBe(true);
    expect(val.credentialRef.credentialId).toBe(oldCid);

    const activeOps = h.manager.list({ providerId: 'deepseek' }).operations
      .filter(function (x) { return ['not_created', 'creating', 'created', 'mirror_succeeded', 'failed_pending_recovery'].indexOf(x.state) >= 0; });
    expect(activeOps.length).toBe(1);
    expect(activeOps[0].operationId).toBe(s.operationId);
  });

  test('A-05 失败分支：新凭据删除失败时保持新操作 failed_pending_recovery 并返回 replace_rollback_failed', async function () {
    const h = makeEnv();
    const s = await h.seedCreated({ providerId: 'deepseek' });
    const oldCid = s.created.credentialId;
    const dsInfo = h.realSvc.getProviderCapabilityInfo('deepseek');
    const oldConsumer = dsInfo.consumerId;
    const oldCap = dsInfo.capabilityId;
    oldRevokeFails(h, oldCid);
    const newCids = [];
    const origDefaultSecret = h.defaultSecret;
    h.secretInputImpl = function (payload) {
      const res = origDefaultSecret(payload);
      if (res && res.ok) {
        newCids.push(res.credentialId);
        const newCid = res.credentialId;
        // 新凭据删除失败：保持 active
        h.deleteImpl = function (input) {
          if (input.credentialId === newCid) return Promise.resolve({ ok: false, reasonCode: 'delete_denied' });
          const c = h.registry.credentials[input.credentialId];
          if (c) c.status = 'deleted';
          return Promise.resolve({ ok: true });
        };
      }
      return res;
    };

    const r = await h.manager.replace({
      providerId: 'deepseek', operationId: s.operationId,
      scope: s.prep.operation.scope, newSecret: 'sk-NEW-DELETE-FAIL-123456'
    });
    expect(r.ok).toBe(false);
    expect(r.action).toBe('replace_failed');
    expect(r.reasonCode).toBe('replace_rollback_failed');
    expect(r.errorCode).toBe('replace_rollback_failed');
    expect(r.rollback.ok).toBe(false);
    expect(r.rollback.deleted).toBe(false);
    expect(r.rollback.revoked).toBe(true);
    expect(r.rollback.credentialStatus).toBe('revoked');
    expect(newCids.length).toBeGreaterThan(0);
    const newCid = newCids[0];
    expect(h.registry.credentials[newCid].status).toBe('revoked');
    // 新操作保持 failed_pending_recovery / requiresVerification，不伪装终止
    const newOpId = r.operation.operationId;
    const newRec = h.manager.get({ operationId: newOpId }).operation;
    expect(newRec.state).toBe('failed_pending_recovery');
    expect(newRec.requiresVerification).toBe(true);
    expect(newRec.lastErrorCode).toBe('replace_rollback_failed');
    // 旧绑定仍恢复、旧凭据仍 active
    expect(h.registry.credentials[oldCid].status).toBe('active');
    const b = h.registry.getBinding(oldConsumer, oldCap);
    expect(b && b.credentialRef.credentialId).toBe(oldCid);
  });

  test('A-05 失败分支：service.bind 不可用且 registry.bindConsumer 失败时显式报告旧绑定恢复失败，不覆盖主错误', async function () {
    const h = makeEnv();
    const s = await h.seedCreated({ providerId: 'deepseek' });
    const oldCid = s.created.credentialId;
    oldRevokeFails(h, oldCid);
    h.failBind = true;
    h.deleteImpl = function (input) {
      // 先删除绑定行（模拟 coordinator delete 移除同 consumer/capability 绑定），再删除凭据
      Object.keys(h.registry.bindings).forEach(function (k) {
        const b = h.registry.bindings[k];
        if (b && b.credentialRef && b.credentialRef.credentialId === input.credentialId) delete h.registry.bindings[k];
      });
      if (h.registry.credentials[input.credentialId]) h.registry.credentials[input.credentialId].status = 'deleted';
      return Promise.resolve({ ok: true });
    };
    const r = await h.manager.replace({
      providerId: 'deepseek', operationId: s.operationId,
      scope: s.prep.operation.scope, newSecret: 'sk-NEW-BIND-FAIL-123456'
    });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('revoke_denied');
    expect(r.rollback.ok).toBe(true);
    expect(r.oldRestore).toBeTruthy();
    expect(r.oldRestore.ok).toBe(false);
    expect(r.oldRestore.bindingsRestored).toBe(false);
    expect(r.oldRestore.bindings.length).toBe(1);
    expect(r.oldRestore.bindings[0].restored).toBe(false);
    // 旧凭据仍 active；validateForSave 因绑定未恢复 fail-closed
    expect(h.registry.credentials[oldCid].status).toBe('active');
    const val = h.manager.validateForSave({ providerId: 'deepseek', operationId: s.operationId, scope: h.defaultScope('deepseek') });
    expect(val.ok).toBe(false);
  });

  test('A-05 多绑定：旧凭据非当前 consumer 的其他绑定也快照并恢复', async function () {
    const h = makeEnv();
    const s = await h.seedCreated({ providerId: 'deepseek' });
    const oldCid = s.created.credentialId;
    const dsInfo = h.realSvc.getProviderCapabilityInfo('deepseek');
    const oldConsumer = dsInfo.consumerId;
    const oldCap = dsInfo.capabilityId;
    // 手动增加第二个旧凭据绑定
    h.registry.bindings['extra-consumer|' + oldCap] = {
      consumerId: 'extra-consumer', capabilityId: oldCap, providerId: 'deepseek',
      credentialRef: { credentialId: oldCid, issuer: 'deepseek' }, boundScope: null
    };
    oldRevokeFails(h, oldCid);
    const r = await h.manager.replace({
      providerId: 'deepseek', operationId: s.operationId,
      scope: s.prep.operation.scope, newSecret: 'sk-NEW-MULTIBIND-123456'
    });
    expect(r.ok).toBe(false);
    expect(r.oldRestore.bindingsRestored).toBe(true);
    expect(r.oldRestore.bindings.length).toBe(2);
    const b1 = h.registry.getBinding(oldConsumer, oldCap);
    const b2 = h.registry.getBinding('extra-consumer', oldCap);
    expect(b1 && b1.credentialRef.credentialId).toBe(oldCid);
    expect(b2 && b2.credentialRef.credentialId).toBe(oldCid);
  });

  test('A-05 service.bind 优先：存在绑定 API 时通过 service.bind 恢复并通过 getBinding 校验', async function () {
    const h = makeEnv({ serviceBind: true });
    const s = await h.seedCreated({ providerId: 'deepseek' });
    const oldCid = s.created.credentialId;
    oldRevokeFails(h, oldCid);
    let bindCalls = 0;
    const origBind = h.service.bind;
    h.service.bind = function (input) {
      bindCalls++;
      return origBind(input);
    };
    const r = await h.manager.replace({
      providerId: 'deepseek', operationId: s.operationId,
      scope: s.prep.operation.scope, newSecret: 'sk-NEW-SERVICEBIND-123456'
    });
    expect(r.ok).toBe(false);
    expect(r.oldRestore.ok).toBe(true);
    expect(bindCalls).toBeGreaterThan(0);
    expect(r.oldRestore.bindings[0].by).toBe('service.bind');
    const dsInfo = h.realSvc.getProviderCapabilityInfo('deepseek');
    const b = h.registry.getBinding(dsInfo.consumerId, dsInfo.capabilityId);
    expect(b && b.credentialRef.credentialId).toBe(oldCid);
    const val = h.manager.validateForSave({ providerId: 'deepseek', operationId: s.operationId, scope: h.defaultScope('deepseek') });
    expect(val.ok).toBe(true);
  });
});

// ================= A-07 同 operationId 并发保存 =================
describe('A-07 同 operationId 并发保存串行化与 markSaveFailed 处理', function () {
  const QWEN_CAP = 'tts:aliyun-qwen.content';
  function qwenPayload(opId, extra) {
    return Object.assign({
      providerId: 'aliyun-qwen',
      operationId: opId,
      config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' },
      scope: { accountType: 'payg' }
    }, extra || {});
  }
  function qwenScope() {
    return { accountType: 'payg', region: 'cn-beijing', workspaceId: 'ws-rokit-a' };
  }

  test('A-07 原始复现：同 operationId 两路并发保存仅 1 次 callSave，第二次返回 operation_closed', async function () {
    const d = deferred();
    let saveCount = 0;
    const h = makeEnv({
      main: true,
      saveImpl: function () {
        saveCount++;
        return d.promise;
      }
    });
    const s = await h.seedCreated({ providerId: 'aliyun-qwen', scope: qwenScope() });
    const p1 = h.invoke('voice-online:qwen-save', qwenPayload(s.operationId));
    const p2 = h.invoke('voice-online:qwen-save', qwenPayload(s.operationId));
    await flush();
    expect(h.saveCalls.length).toBe(1);
    expect(saveCount).toBe(1);
    d.resolve({ ok: true, providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    expect(r2.reasonCode).toBe('operation_closed');
    expect(h.saveCalls.length).toBe(1);
    expect(saveCount).toBe(1);
    expect(h.manager.get({ operationId: s.operationId }).operation.state).toBe('config_saved');
  });

  test('A-07 三路并发仅 1 次 callSave；锁释放后新 operationId 不受影响', async function () {
    const gates = [];
    let saveCount = 0;
    const h = makeEnv({
      main: true,
      saveImpl: function () {
        saveCount++;
        const dd = deferred();
        gates.push(dd);
        return dd.promise;
      }
    });
    const s1 = await h.seedCreated({ providerId: 'aliyun-qwen', scope: qwenScope() });
    const ps = [
      h.invoke('voice-online:qwen-save', qwenPayload(s1.operationId)),
      h.invoke('voice-online:qwen-save', qwenPayload(s1.operationId)),
      h.invoke('voice-online:qwen-save', qwenPayload(s1.operationId))
    ];
    await flush();
    expect(h.saveCalls.length).toBe(1);
    gates[0].resolve({ ok: true, providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
    const rs = await Promise.all(ps);
    expect(rs.filter(function (x) { return x.ok === true; }).length).toBe(1);
    expect(rs.filter(function (x) { return x.ok === false && x.reasonCode === 'operation_closed'; }).length).toBe(2);
    expect(h.saveCalls.length).toBe(1);
    expect(saveCount).toBe(1);
  });

  test('A-07 不同 operationId 并行保存不互斥', async function () {
    const gates = [];
    const h = makeEnv({
      main: true,
      saveImpl: function (pid) {
        const dd = deferred();
        gates.push({ pid: pid, d: dd });
        return dd.promise;
      }
    });
    const sQ = await h.seedCreated({ providerId: 'aliyun-qwen', scope: qwenScope() });
    const sD = await h.seedCreated({ providerId: 'deepseek' });
    const pQ = h.invoke('voice-online:qwen-save', qwenPayload(sQ.operationId));
    const pD = h.invoke('voice-online:provider-save', {
      providerId: 'deepseek', operationId: sD.operationId,
      config: { region: 'global' }, scope: { accountType: 'payg' }
    });
    await flush();
    expect(gates.length).toBe(2);
    gates.forEach(function (g) {
      g.d.resolve({ ok: true, providerId: g.pid, config: {} });
    });
    const [rQ, rD] = await Promise.all([pQ, pD]);
    expect(rQ.ok).toBe(true);
    expect(rD.ok).toBe(true);
    expect(h.saveCalls.length).toBe(2);
  });

  test('A-07 首保存失败/抛出后锁释放：再次保存可执行并能成功', async function () {
    let n = 0;
    const h = makeEnv({
      main: true,
      saveImpl: function (pid) {
        n++;
        if (n === 1) return Promise.resolve({ ok: false, reasonCode: 'config_write_failed', errorCode: 'config_write_failed' });
        return Promise.resolve({ ok: true, providerId: pid, config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
      }
    });
    const s = await h.seedCreated({ providerId: 'aliyun-qwen', scope: qwenScope() });
    const r1 = await h.invoke('voice-online:qwen-save', qwenPayload(s.operationId));
    expect(r1.ok).toBe(false);
    expect(r1.reasonCode).toBe('config_write_failed');
    expect(h.manager.get({ operationId: s.operationId }).operation.state).toBe('failed_pending_recovery');
    const r2 = await h.invoke('voice-online:qwen-save', qwenPayload(s.operationId));
    expect(r2.ok).toBe(true);
    expect(h.saveCalls.length).toBe(2);
    expect(h.manager.get({ operationId: s.operationId }).operation.state).toBe('config_saved');

    // Promise reject 分支：异常后锁释放，下一次可执行
    let m = 0;
    const h2 = makeEnv({
      main: true,
      saveImpl: function (pid) {
        m++;
        if (m === 1) return Promise.reject(new Error('disk_io'));
        return Promise.resolve({ ok: true, providerId: pid, config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
      }
    });
    const s2 = await h2.seedCreated({ providerId: 'aliyun-qwen', scope: qwenScope() });
    const e1 = await h2.invoke('voice-online:qwen-save', qwenPayload(s2.operationId));
    expect(e1.ok).toBe(false);
    expect(e1.reasonCode).toBe('save_exception');
    const e2 = await h2.invoke('voice-online:qwen-save', qwenPayload(s2.operationId));
    expect(e2.ok).toBe(true);
    expect(h2.saveCalls.length).toBe(2);
  });

  test('A-07 保存中操作被关闭：markSaveFailed 返回 operation_closed 显式结构化错误，不伪装保存结果', async function () {
    const h = makeEnv({
      main: true,
      saveImpl: function () {
        // 保存进行中操作被外部关闭为 config_saved
        h.manager.markConfigSaved({ operationId: opId });
        return Promise.resolve({ ok: false, reasonCode: 'config_write_failed', errorCode: 'config_write_failed' });
      }
    });
    const s = await h.seedCreated({ providerId: 'aliyun-qwen', scope: qwenScope() });
    const opId = s.operationId;
    const r = await h.invoke('voice-online:qwen-save', qwenPayload(opId));
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('operation_closed');
    expect(r.errorCode).toBe('operation_closed');
    expect(r.operation).toBeTruthy();
    expect(r.operation.state).toBe('config_saved');
    expect(h.manager.get({ operationId: opId }).operation.state).toBe('config_saved');
  });

  test('A-07 保存中操作被 terminate：markSaveFailed 返回 operation_closed/terminated 显式结构化错误', async function () {
    let termResult = null;
    const h = makeEnv({
      main: true,
      saveImpl: async function () {
        termResult = await h.manager.terminate({ operationId: opId });
        return { ok: false, reasonCode: 'config_write_failed', errorCode: 'config_write_failed' };
      }
    });
    const s = await h.seedCreated({ providerId: 'aliyun-qwen', scope: qwenScope() });
    const opId = s.operationId;
    const r = await h.invoke('voice-online:qwen-save', qwenPayload(opId));
    expect(termResult && termResult.ok).toBe(true);
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('operation_closed');
    expect(r.errorCode).toBe('operation_closed');
    expect(r.operation && r.operation.state).toBe('terminated');
  });

  test('A-07 markSaveFailed 返回 operation_not_found / operation_state_persist_failed 均显式处理', async function () {
    const h = makeEnv({
      main: true,
      saveImpl: function () {
        return Promise.resolve({ ok: false, reasonCode: 'config_write_failed', errorCode: 'config_write_failed' });
      }
    });
    const s = await h.seedCreated({ providerId: 'aliyun-qwen', scope: qwenScope() });
    const origMarkFailed = h.manager.markSaveFailed;
    h.manager.markSaveFailed = function () { return { ok: false, reasonCode: 'operation_not_found' }; };
    const r1 = await h.invoke('voice-online:qwen-save', qwenPayload(s.operationId));
    expect(r1.ok).toBe(false);
    expect(r1.reasonCode).toBe('operation_not_found');
    expect(r1.errorCode).toBe('operation_not_found');
    h.manager.markSaveFailed = function () { return { ok: false, reasonCode: 'operation_state_persist_failed' }; };
    const r2 = await h.invoke('voice-online:qwen-save', qwenPayload(s.operationId));
    expect(r2.ok).toBe(false);
    expect(r2.reasonCode).toBe('operation_state_persist_failed');
    expect(r2.errorCode).toBe('operation_state_persist_failed');
    h.manager.markSaveFailed = origMarkFailed;
  });

  test('A-07 验证失败分支对 closed 操作不调用 markSaveFailed', async function () {
    const h = makeEnv({ main: true });
    const s = await h.seedCreated({ providerId: 'aliyun-qwen', scope: qwenScope() });
    h.manager.markConfigSaved({ operationId: s.operationId });
    let markFailedCalls = 0;
    const origMarkFailed = h.manager.markSaveFailed;
    h.manager.markSaveFailed = function () { markFailedCalls++; return origMarkFailed.apply(this, arguments); };
    const r = await h.invoke('voice-online:qwen-save', qwenPayload(s.operationId));
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('operation_closed');
    expect(markFailedCalls).toBe(0);
    expect(h.saveCalls.length).toBe(0);
    expect(h.manager.get({ operationId: s.operationId }).operation.state).toBe('config_saved');
    h.manager.markSaveFailed = origMarkFailed;
  });
});
