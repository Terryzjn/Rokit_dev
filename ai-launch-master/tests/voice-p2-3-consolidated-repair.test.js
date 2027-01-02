// P2-3 综合修复验收专项（A-01~A-10 / B-01~B-08 / C-01 / D-01）
//
// 全部离线：真实能力目录 + 真实 policy.evaluatePolicy + 真实生产管理器/服务，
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
  const d = fs.mkdtempSync(path.join(TMP_ROOT, 'p23r-'));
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
async function flush(n) {
  const count = n || 4;
  for (let i = 0; i < count; i++) await tick();
}

// ================= A/B 组真实生产管理器 + 真实 catalog/policy Harness =================
function makeEnv(opts) {
  opts = opts || {};
  const h = {
    providers: {},
    registry: { available: true, operations: {}, credentials: {}, bindings: {} },
    storage: { raw: opts.raw ? clone(opts.raw) : null, saves: 0, failSave: false },
    calls: [],
    statusCalls: [],
    revokeCalls: [],
    deleteCalls: [],
    seq: 0,
    credSeq: 0,
    tickN: 0,
    consumerStatusImpl: null,
    secretInputImpl: null,
    revokeImpl: null,
    deleteImpl: null,
    lockCalls: []
  };
  h.dir = mkTmpDir();
  h.backend = credentials.createMemoryBackend();
  let credentialStore;
  if (opts.legacyLock) {
    credentialStore = credentials.createVoiceCredentialStore({
      backend: h.backend,
      acquireLegacyLock: async function (key, lockOpts) {
        h.lockCalls.push({ op: 'acquire', key: key, timeoutMs: lockOpts && lockOpts.timeoutMs });
        return {
          ok: true,
          release: async function () { h.lockCalls.push({ op: 'release', key: key }); }
        };
      }
    });
  } else {
    credentialStore = credentials.createVoiceCredentialStore({ backend: h.backend });
  }
  h.credentialStore = credentialStore;
  h.realSvc = createOnlineTtsService({ userDataDir: h.dir, credentialStore: credentialStore });

  // 真实 15 个在线 Provider 的能力信息（能力目录 + 描述符推导）。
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
      apiProducts: o.apiProducts ? o.apiProducts.slice() : [info.apiProduct],
      productScope: o.productScope ? o.productScope.slice() : (o.apiProducts ? o.apiProducts.slice() : [info.apiProduct])
    };
    if (o.scopeExtra) Object.assign(scopeIn, o.scopeExtra);
    const scopeNorm = registryMod.normalizeScope(scopeIn);
    const scheme = o.authScheme !== undefined ? o.authScheme : info.authScheme;
    const fp = o.scopeFingerprint !== undefined
      ? o.scopeFingerprint
      : registryMod.computeScopeFingerprint(issuer, scopeNorm, scheme);
    const cred = {
      credentialId: cid,
      issuer: issuer,
      label: o.label || '',
      status: o.status || 'active',
      credentialVersion: 1,
      activeSecretVersion: 1,
      scope: scopeNorm,
      authScheme: scheme,
      scopeRevision: 0,
      scopeFingerprint: fp
    };
    if (o.extra) Object.assign(cred, o.extra);
    h.registry.credentials[cid] = cred;
    if (o.bind !== false) {
      const bInfo = o.bindingInfo || info;
      const bRef = o.bindingRef || { credentialId: cid, issuer: issuer };
      h.registry.bindings[bInfo.consumerId + '|' + bInfo.capabilityId] = {
        consumerId: bInfo.consumerId,
        capabilityId: bInfo.capabilityId,
        providerId: bInfo.providerId,
        credentialRef: { credentialId: bRef.credentialId, issuer: bRef.issuer },
        boundScope: null
      };
    }
    return cred;
  };

  h.setBinding = function (consumerId, capabilityId, credRef) {
    h.registry.bindings[consumerId + '|' + capabilityId] = {
      consumerId: consumerId, capabilityId: capabilityId,
      credentialRef: credRef ? { credentialId: credRef.credentialId, issuer: credRef.issuer } : null,
      boundScope: null
    };
  };
  h.removeBinding = function (consumerId, capabilityId) {
    delete h.registry.bindings[consumerId + '|' + capabilityId];
  };

  h.defaultScope = function (providerId, overrides) {
    const info = h.realSvc.getProviderCapabilityInfo(providerId);
    const allowed = info.allowedAccountTypes || [];
    const acct = allowed.indexOf('payg') >= 0 ? 'payg' : (allowed[0] || 'unknown');
    const base = {
      accountType: acct,
      region: (info.defaults && info.defaults.region) || info.allowedRegions[0] || 'global',
      workspaceId: info.requirements && info.requirements.workspaceRequired === true ? 'ws-rokit-a' : ''
    };
    return Object.assign(base, overrides || {});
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

  h.defaultSecret = function (payload) {
    const pid = h.pidByCap[payload.capabilityId] || null;
    if (!pid) return { ok: false, reasonCode: 'capability_not_found' };
    const info = h.realSvc.getProviderCapabilityInfo(pid);
    const scopeIn = payload.scope || {};
    const products = (Array.isArray(payload.productScopeConfirm) && payload.productScopeConfirm.length)
      ? payload.productScopeConfirm.slice()
      : [info.apiProduct];
    const cred = h.addCred(pid, {
      issuer: info.issuer,
      accountType: scopeIn.accountType || 'unknown',
      region: scopeIn.region || (info.defaults && info.defaults.region) || info.allowedRegions[0] || 'global',
      workspaceId: scopeIn.workspaceId || '',
      apiProducts: products,
      productScope: products,
      authScheme: payload.authScheme || info.authScheme,
      bind: true
    });
    h.registry.operations[payload.opId] = {
      opId: payload.opId,
      operationId: payload.opId,
      credentialId: cred.credentialId,
      operationSnapshot: { credentialId: cred.credentialId }
    };
    return {
      ok: true,
      credentialId: cred.credentialId,
      credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer },
      issuer: cred.issuer,
      credential: { issuer: cred.issuer },
      capabilityId: payload.capabilityId
    };
  };

  h.defaultConsumerStatus = function (input, context) {
    h.statusCalls.push({ input: clone(input), context: clone(context) });
    if (h.consumerStatusImpl) return h.consumerStatusImpl(input, context);
    try {
      const cap = catalog.getCapability(input && input.capabilityId);
      if (!cap) return { ok: false, reasonCode: 'capability_not_found', dimensions: null };
      const cid = input && input.credentialRef ? input.credentialRef.credentialId : '';
      const cred = cid ? (h.registry.credentials[cid] || null) : null;
      const result = policy.evaluatePolicy({
        capability: cap,
        credential: cred,
        credentialRef: input.credentialRef || null,
        context: context || {},
        providerAuthScheme: input.providerAuthScheme,
        otherBindings: []
      });
      if (result.ok !== true) {
        return {
          ok: true, blocking: true,
          reasonCode: result.reasonCode,
          scopeDetail: result.scopeDetail || null,
          dimensions: result.dimension || null
        };
      }
      return { ok: true, blocking: false, reasonCode: null, scopeDetail: null, dimensions: result.dimension || null };
    } catch (_e) {
      return { ok: false, reasonCode: 'consumer_status_exception', dimensions: null };
    }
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
      providerId: pid,
      scope: h.defaultScope(pid, o.scope),
      operationId: o.operationId,
      label: o.label
    });
    if (!prep.ok) throw new Error('seed prepare failed: ' + prep.reasonCode);
    const created = await h.manager.createCredential({
      operationId: prep.operation.operationId,
      newSecret: o.secret || 'sk-HARNESS-SECRET-123456'
    });
    if (!created.ok) throw new Error('seed create failed: ' + created.reasonCode + ' ' + JSON.stringify(created));
    return { prep: prep, created: created, operationId: prep.operation.operationId, opKey: prep.operation.opId };
  };
  h.setStoredConfig = function (providerId, state) {
    const cfgPath = path.join(h.dir, 'voice-online-config.json');
    let parsed = { version: 1, providers: {} };
    try { parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (_e) {}
    if (!parsed.providers) parsed.providers = {};
    parsed.providers[providerId] = Object.assign({}, parsed.providers[providerId] || {}, state || {});
    fs.writeFileSync(cfgPath, JSON.stringify(parsed, null, 2), 'utf8');
  };
  h.readStoredConfig = function () {
    try { return JSON.parse(fs.readFileSync(path.join(h.dir, 'voice-online-config.json'), 'utf8')); } catch (_e) { return null; }
  };
  h.buildManager();
  if (opts.main) buildMainSandbox(h, opts);
  return h;
}

// ================= 主进程保存门禁 / IPC 真实源码沙箱 =================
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
    _ipc: {
      handle: function (name, fn) { handlers[name] = fn; }
    },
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


describe('A 组：在线语音凭据操作状态机与持久化安全（真实生产管理器 + 真实 catalog/policy）', function () {
  test('A-01 reconcile 从 Registry 操作恢复缺失 credentialId，terminate 亦可用 Registry 身份清理', async function () {
    const h = makeEnv();
    const seeded = await h.seedCreated({ providerId: 'deepseek' });
    const opId = seeded.operationId;
    const credId = seeded.created.credentialId;

    // 本地记录丢失 credentialId / credentialRef（模拟旧记录或部分写入），Registry 操作仍在。
    const raw = clone(h.storage.raw);
    raw.operations[opId].credentialId = null;
    raw.operations[opId].credentialRef = null;
    raw.operations[opId].credentialCreated = false;
    raw.operations[opId].state = 'failed_pending_recovery';
    h.storage.raw = raw;
    h.reload();

    const rec = h.manager.reconcile({ operationId: opId });
    expect(rec.ok).toBe(true);
    expect(rec.credentialRef).toMatchObject({ credentialId: credId, issuer: 'deepseek' });
    expect(rec.operation.credentialId).toBe(credId);
    expect(rec.operation.credentialCreated).toBe(true);

    // 再次模拟本地 ID 缺失并直接 terminate：应从 Registry op 合并身份并完成清理。
    const raw2 = clone(h.storage.raw);
    raw2.operations[opId].credentialId = null;
    raw2.operations[opId].credentialRef = null;
    raw2.operations[opId].credentialCreated = false;
    h.storage.raw = raw2;
    h.reload();
    const term = await h.manager.terminate({ operationId: opId });
    expect(term.ok).toBe(true);
    expect(term.terminated).toBe(true);
    expect(h.revokeCalls.length).toBe(1);
    expect(h.revokeCalls[0].credentialId).toBe(credId);
    expect(h.deleteCalls.length).toBe(1);
    expect(h.deleteCalls[0].credentialId).toBe(credId);
    expect(h.manager.get({ operationId: opId }).operation.state).toBe('terminated');
  });

  test('A-02 terminate 遇到 waiting_for_leases / deleting / delete_pending 不置 terminated，保留可重试', async function () {
    const h = makeEnv();
    const seeded = await h.seedCreated({ providerId: 'deepseek' });
    const opId = seeded.operationId;
    const credId = seeded.created.credentialId;

    h.revokeImpl = function () {
      return Promise.resolve({ ok: false, reasonCode: 'waiting_for_leases', waiting: true, retryable: true });
    };
    const r1 = await h.manager.terminate({ operationId: opId });
    expect(r1.ok).toBe(false);
    expect(r1.reasonCode).toBe('waiting_for_leases');
    expect(r1.waiting).toBe(true);
    expect(r1.retryable).toBe(true);
    expect(h.manager.get({ operationId: opId }).operation.state).not.toBe('terminated');

    // delete 阶段等待：revoke 成功，delete 返回 queued/pending 语义。
    h.revokeImpl = null;
    h.deleteImpl = function () {
      return Promise.resolve({ ok: true, queued: true, pending: true });
    };
    const r2 = await h.manager.terminate({ operationId: opId });
    expect(r2.ok).toBe(false);
    expect(r2.waiting).toBe(true);
    expect(r2.retryable).toBe(true);
    expect(h.manager.get({ operationId: opId }).operation.state).not.toBe('terminated');

    // 重试成功收敛。
    h.deleteImpl = null;
    const r3 = await h.manager.terminate({ operationId: opId });
    expect(r3.ok).toBe(true);
    expect(r3.terminated).toBe(true);
    expect(h.manager.get({ operationId: opId }).operation.state).toBe('terminated');
    expect(h.registry.credentials[credId].status).toBe('deleted');
  });

  test('A-03 terminate 对 deleted/缺失正常收敛，绑定未解除返回 binding_not_released，deleting/delete_pending 等待', async function () {
    // deleted + 绑定已解除 -> 收敛
    const h1 = makeEnv();
    const s1 = await h1.seedCreated({ providerId: 'deepseek' });
    h1.registry.credentials[s1.created.credentialId].status = 'deleted';
    h1.removeBinding('voice:deepseek', 'tts:deepseek.content');
    const t1 = await h1.manager.terminate({ operationId: s1.operationId });
    expect(t1.ok).toBe(true);
    expect(t1.terminated).toBe(true);
    expect(t1.credentialDeleted).toBe(true);
    expect(h1.revokeCalls.length).toBe(0);

    // deleted 但绑定仍指向该凭据 -> binding_not_released，不 terminated
    const h2 = makeEnv();
    const s2 = await h2.seedCreated({ providerId: 'deepseek' });
    h2.registry.credentials[s2.created.credentialId].status = 'deleted';
    const t2 = await h2.manager.terminate({ operationId: s2.operationId });
    expect(t2.ok).toBe(false);
    expect(t2.reasonCode).toBe('binding_not_released');
    expect(h2.manager.get({ operationId: s2.operationId }).operation.state).not.toBe('terminated');

    // 缺失凭据 + 绑定已解除 -> 收敛
    const h3 = makeEnv();
    const s3 = await h3.seedCreated({ providerId: 'deepseek' });
    delete h3.registry.credentials[s3.created.credentialId];
    h3.removeBinding('voice:deepseek', 'tts:deepseek.content');
    const t3 = await h3.manager.terminate({ operationId: s3.operationId });
    expect(t3.ok).toBe(true);
    expect(t3.terminated).toBe(true);

    // deleting / delete_pending 等待且可重试
    for (const st of ['deleting', 'delete_pending']) {
      const h4 = makeEnv();
      const s4 = await h4.seedCreated({ providerId: 'deepseek' });
      h4.registry.credentials[s4.created.credentialId].status = st;
      const t4 = await h4.manager.terminate({ operationId: s4.operationId });
      expect(t4.ok).toBe(false);
      expect(t4.reasonCode).toBe(st === 'deleting' ? 'credential_deleting' : 'credential_delete_pending');
      expect(t4.waiting).toBe(true);
      expect(t4.retryable).toBe(true);
      expect(h4.manager.get({ operationId: s4.operationId }).operation.state).not.toBe('terminated');
      // 凭据恢复 deleted 且绑定解除后可收敛
      h4.registry.credentials[s4.created.credentialId].status = 'deleted';
      h4.removeBinding('voice:deepseek', 'tts:deepseek.content');
      const t5 = await h4.manager.terminate({ operationId: s4.operationId });
      expect(t5.ok).toBe(true);
      expect(t5.terminated).toBe(true);
    }
  });

  test('A-04 关闭保护：prepare 拒绝 closed operationId，markConfigSaved/markSaveFailed 不覆盖 closed', async function () {
    const h = makeEnv();
    const seeded = await h.seedCreated({ providerId: 'deepseek' });
    const opId = seeded.operationId;

    const saved = h.manager.markConfigSaved({ operationId: opId });
    expect(saved.ok).toBe(true);
    expect(saved.operation.state).toBe('config_saved');

    const prep = h.manager.prepare({ providerId: 'deepseek', operationId: opId, scope: h.defaultScope('deepseek') });
    expect(prep.ok).toBe(false);
    expect(prep.reasonCode).toBe('operation_closed');
    expect(prep.closedState).toBe('config_saved');

    const saved2 = h.manager.markConfigSaved({ operationId: opId });
    expect(saved2.ok).toBe(false);
    expect(saved2.reasonCode).toBe('operation_closed');

    const failed = h.manager.markSaveFailed({ operationId: opId, errorCode: 'late_failure' });
    expect(failed.ok).toBe(false);
    expect(failed.reasonCode).toBe('operation_closed');
    expect(h.manager.get({ operationId: opId }).operation.state).toBe('config_saved');

    // terminated 同样关闭
    const h2 = makeEnv();
    const s2 = await h2.seedCreated({ providerId: 'deepseek' });
    const term = await h2.manager.terminate({ operationId: s2.operationId });
    expect(term.ok).toBe(true);
    const prep2 = h2.manager.prepare({ providerId: 'deepseek', operationId: s2.operationId, scope: h2.defaultScope('deepseek') });
    expect(prep2.ok).toBe(false);
    expect(prep2.reasonCode).toBe('operation_closed');
    expect(prep2.closedState).toBe('terminated');
    const mark2 = h2.manager.markConfigSaved({ operationId: s2.operationId });
    expect(mark2.ok).toBe(false);
    expect(mark2.reasonCode).toBe('operation_terminated');
  });

  test('A-05 replace 两阶段：无新密钥不终止旧凭据；创建失败保留旧；旧终止失败回滚新并保留旧；关闭操作幂等拒绝', async function () {
    // 无新密钥
    const h1 = makeEnv();
    const s1 = await h1.seedCreated({ providerId: 'deepseek' });
    const r1 = await h1.manager.replace({ providerId: 'deepseek', operationId: s1.operationId });
    expect(r1.ok).toBe(false);
    expect(r1.reasonCode).toBe('replace_secret_required');
    expect(r1.action).toBe('replace_prepared');
    expect(h1.manager.get({ operationId: s1.operationId }).operation.state).toBe('mirror_succeeded');
    expect(h1.registry.credentials[s1.created.credentialId].status).toBe('active');
    expect(h1.revokeCalls.length).toBe(0);

    // 新凭据创建失败（结构化失败且 Registry 无操作）-> 旧保留
    const h2 = makeEnv();
    const s2 = await h2.seedCreated({ providerId: 'deepseek' });
    h2.secretInputImpl = function () { return { ok: false, reasonCode: 'weak_secret' }; };
    const r2 = await h2.manager.replace({
      providerId: 'deepseek', operationId: s2.operationId,
      scope: s2.prep.operation.scope, newSecret: 'sk-NEW-REPLACE-FAIL-123456'
    });
    expect(r2.ok).toBe(false);
    expect(r2.action).toBe('replace_failed');
    expect(r2.reasonCode).toBe('weak_secret');
    expect(h2.manager.get({ operationId: s2.operationId }).operation.state).toBe('mirror_succeeded');
    expect(h2.registry.credentials[s2.created.credentialId].status).toBe('active');

    // 旧终止失败（revoke_denied）-> 回滚新凭据 + 新操作 terminated；旧操作/旧凭据保留
    const h3 = makeEnv();
    const s3 = await h3.seedCreated({ providerId: 'deepseek' });
    const oldCredId = s3.created.credentialId;
    h3.revokeImpl = function (input) {
      if (input.credentialId === oldCredId) return Promise.resolve({ ok: false, reasonCode: 'revoke_denied' });
      const c = h3.registry.credentials[input.credentialId];
      if (c) c.status = 'revoked';
      return Promise.resolve({ ok: true });
    };
    const r3 = await h3.manager.replace({
      providerId: 'deepseek', operationId: s3.operationId,
      scope: s3.prep.operation.scope, newSecret: 'sk-NEW-REPLACE-OK-123456'
    });
    expect(r3.ok).toBe(false);
    expect(r3.action).toBe('replace_failed');
    expect(r3.reasonCode).toBe('revoke_denied');
    const oldRec = h3.manager.get({ operationId: s3.operationId }).operation;
    expect(oldRec.state).not.toBe('terminated');
    expect(oldRec.credentialRef.credentialId).toBe(oldCredId);
    expect(h3.registry.credentials[oldCredId].status).toBe('active');
    // 新操作已回滚（不是活跃状态）
    const allOps = h3.manager.list({ providerId: 'deepseek' }).operations;
    const activeOps = allOps.filter(function (x) { return ['not_created', 'creating', 'created', 'mirror_succeeded', 'failed_pending_recovery'].indexOf(x.state) >= 0; });
    expect(activeOps.length).toBe(1);
    expect(activeOps[0].operationId).toBe(s3.operationId);

    // 关闭操作上再次 replace 幂等返回 operation_closed
    const h4 = makeEnv();
    const s4 = await h4.seedCreated({ providerId: 'deepseek' });
    h4.manager.markConfigSaved({ operationId: s4.operationId });
    const r4 = await h4.manager.replace({
      providerId: 'deepseek', operationId: s4.operationId,
      scope: s4.prep.operation.scope, newSecret: 'sk-CLOSED-REPLACE-123456'
    });
    expect(r4.ok).toBe(false);
    expect(r4.reasonCode).toBe('operation_closed');
    expect(h4.calls.length).toBe(1);
  });

  test('A-06 reconcile 对 deleted/deleting/delete_pending/缺失降级并失效引用，prepare 给出可清理决策', async function () {
    for (const st of ['deleted', 'deleting', 'delete_pending', 'missing']) {
      const h = makeEnv();
      const seeded = await h.seedCreated({ providerId: 'deepseek' });
      const opId = seeded.operationId;
      const cid = seeded.created.credentialId;
      if (st === 'missing') delete h.registry.credentials[cid];
      else h.registry.credentials[cid].status = st;

      const rec = h.manager.reconcile({ operationId: opId });
      expect(rec.ok, st).toBe(true);
      expect(rec.credentialRef, st).toBe(null);
      expect(rec.operation.credentialRefInvalid, st).toBe(true);
      expect(rec.operation.requiresVerification, st).toBe(true);
      expect(rec.operation.state, st).toBe('failed_pending_recovery');
      expect(rec.operation.lastErrorCode, st).toBe(
        st === 'deleted' ? 'credential_deleted' :
          st === 'missing' ? 'credential_not_found' : 'credential_' + st
      );

      const prep = h.manager.prepare({ providerId: 'deepseek', scope: h.defaultScope('deepseek') });
      expect(prep.ok, st).toBe(true);
      expect(prep.action, st).toBe('decision_required');
      expect(prep.reasonCode, st).toBe('operation_credential_invalid');
      expect(prep.allowedDecisions, st).toEqual(['replace', 'terminate']);

      // 可清理：terminate 收敛（deleted+绑定解除；deleting/delete_pending等待先转 deleted）
      if (st === 'deleting' || st === 'delete_pending') h.registry.credentials[cid].status = 'deleted';
      if (st === 'missing' || st === 'deleted') h.removeBinding('voice:deepseek', 'tts:deepseek.content');
      if (st === 'deleting' || st === 'delete_pending') h.removeBinding('voice:deepseek', 'tts:deepseek.content');
      const term = await h.manager.terminate({ operationId: opId });
      expect(term.ok, st).toBe(true);
      expect(term.terminated, st).toBe(true);
    }
  });

  test('A-06b reconcile 绑定被移除降级 mirror_failed；健康+保存失败保持 failed_pending_recovery', async function () {
    const h = makeEnv();
    const seeded = await h.seedCreated({ providerId: 'deepseek' });
    const opId = seeded.operationId;
    h.removeBinding('voice:deepseek', 'tts:deepseek.content');
    const rec = h.manager.reconcile({ operationId: opId });
    expect(rec.ok).toBe(true);
    expect(rec.mirrorSucceeded).toBe(false);
    expect(rec.requiresVerification).toBe(true);
    expect(rec.operation.mirrorState).toBe('failed');
    expect(rec.operation.state).toBe('created');
    const val = h.manager.validateForSave({ providerId: 'deepseek', operationId: opId, scope: h.defaultScope('deepseek') });
    expect(val.ok).toBe(false);

    const h2 = makeEnv();
    const s2 = await h2.seedCreated({ providerId: 'deepseek' });
    h2.manager.markSaveFailed({ operationId: s2.operationId, errorCode: 'config_save_failed' });
    const rec2 = h2.manager.reconcile({ operationId: s2.operationId });
    expect(rec2.ok).toBe(true);
    expect(rec2.operation.state).toBe('failed_pending_recovery');
    expect(rec2.operation.saveFailed).toBe(true);
    expect(rec2.requiresVerification).toBe(true);
  });

  test('A-08 本地同 Provider/Capability 单活冲突；不同 Provider 创建并发不全局串行', async function () {
    const h = makeEnv();
    const p1 = h.manager.prepare({ providerId: 'deepseek', scope: h.defaultScope('deepseek'), operationId: 'op_one' });
    expect(p1.ok).toBe(true);
    expect(p1.action).toBe('created_operation');
    // 通过 forceNew 绕过 prepare 单活检查，制造两个本地活跃操作。
    const p2 = h.manager.prepare({ providerId: 'deepseek', scope: h.defaultScope('deepseek'), operationId: 'op_two', __forceNew: true });
    expect(p2.ok).toBe(true);
    expect(p2.action).toBe('created_operation');
    const c2 = await h.manager.createCredential({ operationId: 'op_two', newSecret: 'sk-CONFLICT-123456' });
    expect(c2.ok).toBe(false);
    expect(c2.reasonCode).toBe('operation_conflict');
    expect(h.calls.length).toBe(0);

    // 两个不同 Provider 并发创建：在任一 secretInput 完成前双方都已发起（不全局串行）。
    const h2 = makeEnv();
    const d1 = deferred();
    const d2 = deferred();
    const pending = {};
    h2.secretInputImpl = function (payload) {
      const info = h2.realSvc.getProviderCapabilityInfo(h2.pidByCap[payload.capabilityId]);
      return pending[info.providerId] ? pending[info.providerId].promise : (function () {
        return Promise.resolve(h2.defaultSecret(payload));
      })();
    };
    const a = h2.manager.prepare({ providerId: 'deepseek', scope: h2.defaultScope('deepseek') });
    const b = h2.manager.prepare({ providerId: 'google-gemini', scope: h2.defaultScope('google-gemini') });
    expect(a.ok && b.ok).toBe(true);
    pending.deepseek = d1;
    pending['google-gemini'] = d2;
    const pa = h2.manager.createCredential({ operationId: a.operation.operationId, newSecret: 'sk-CONCURRENT-A-123456' });
    const pb = h2.manager.createCredential({ operationId: b.operation.operationId, newSecret: 'sk-CONCURRENT-B-123456' });
    await flush(2);
    expect(h2.calls.length).toBe(2);
    // 只完成 A，B 仍保持进行中（未被 A 阻塞或误返回）。
    d1.resolve({ ok: false, reasonCode: 'weak_secret' });
    const ra = await pa;
    expect(ra.ok).toBe(false);
    let bSettled = false;
    pb.then(function () { bSettled = true; }, function () { bSettled = true; });
    await flush(2);
    expect(bSettled).toBe(false);
    d2.resolve({ ok: false, reasonCode: 'weak_secret' });
    const rb = await pb;
    expect(rb.ok).toBe(false);
    expect(rb.reasonCode).toBe('weak_secret');
  });

  test('A-09 Registry 不可用/查询异常 fail-closed：create/validate 不静默继续或伪装成功', async function () {
    // available=false
    const h1 = makeEnv();
    const p1 = h1.manager.prepare({ providerId: 'deepseek', scope: h1.defaultScope('deepseek') });
    h1.registry.available = false;
    const c1 = await h1.manager.createCredential({ operationId: p1.operation.operationId, newSecret: 'sk-FAILCLOSED-123456' });
    expect(c1.ok).toBe(false);
    expect(c1.reasonCode).toBe('registry_unavailable');
    expect(h1.calls.length).toBe(0);

    // getRegistry 抛错
    const h2 = makeEnv();
    const s2 = await h2.seedCreated({ providerId: 'deepseek' });
    h2.reload();
    // 通过替换 getRegistry 行为：重建 manager 不方便，改为 available=false + 纯 ref validate
    h2.registry.available = false;
    const v2 = h2.manager.validateForSave({ providerId: 'deepseek', credentialRef: s2.created.credentialRef, scope: h2.defaultScope('deepseek') });
    expect(v2.ok).toBe(false);
    expect(v2.reasonCode).toBe('registry_unavailable');

    // getOperation 抛错：create 不得继续调用 secretInput
    const h3 = makeEnv();
    const p3 = h3.manager.prepare({ providerId: 'deepseek', scope: h3.defaultScope('deepseek') });
    h3.registry.getOperation = function () { throw new Error('blob unavailable'); };
    const c3 = await h3.manager.createCredential({ operationId: p3.operation.operationId, newSecret: 'sk-FAILCLOSED-123456' });
    expect(c3.ok).toBe(false);
    expect(c3.reasonCode).toBe('registry_unavailable');
    expect(h3.calls.length).toBe(0);
    expect(h3.manager.get({ operationId: p3.operation.operationId }).operation.requiresVerification).toBe(true);

    // getCredential 抛错（validate 路径）
    const h4 = makeEnv();
    const s4 = await h4.seedCreated({ providerId: 'deepseek' });
    h4.registry.getCredential = function () { throw new Error('cred read failed'); };
    const v4 = h4.manager.validateForSave({ providerId: 'deepseek', operationId: s4.operationId, scope: h4.defaultScope('deepseek') });
    expect(v4.ok).toBe(false);
    expect(v4.reasonCode).toBe('registry_unavailable');
    const v4b = h4.manager.validateForSave({ providerId: 'deepseek', credentialRef: s4.created.credentialRef, scope: h4.defaultScope('deepseek') });
    expect(v4b.ok).toBe(false);
    expect(v4b.reasonCode).toBe('registry_unavailable');
  });

  test('A-10 持久化失败不污染内存缓存/不留下假状态（prepare/create/markConfigSaved/markSaveFailed/terminate）', async function () {
    // prepare 保存失败：不产生缓存记录
    const h1 = makeEnv();
    h1.storage.failSave = true;
    const p1 = h1.manager.prepare({ providerId: 'deepseek', scope: h1.defaultScope('deepseek') });
    expect(p1.ok).toBe(false);
    expect(p1.reasonCode).toBe('operation_state_persist_failed');
    expect(h1.manager.list({}).operations.length).toBe(0);
    expect(h1.storage.raw).toBe(null);

    // create 状态落盘失败：不调用 secretInput，缓存仍为 not_created
    const h2 = makeEnv();
    const p2 = h2.manager.prepare({ providerId: 'deepseek', scope: h2.defaultScope('deepseek') });
    const opId2 = p2.operation.operationId;
    h2.storage.failSave = true;
    const c2 = await h2.manager.createCredential({ operationId: opId2, newSecret: 'sk-PERSIST-FAIL-123456' });
    expect(c2.ok).toBe(false);
    expect(c2.reasonCode).toBe('operation_state_persist_failed');
    expect(h2.calls.length).toBe(0);
    h2.storage.failSave = false;
    expect(h2.manager.get({ operationId: opId2 }).operation.state).toBe('not_created');

    // markConfigSaved 失败：缓存保持 mirror_succeeded，未 configSaved
    const h3 = makeEnv();
    const s3 = await h3.seedCreated({ providerId: 'deepseek' });
    h3.storage.failSave = true;
    const m3 = h3.manager.markConfigSaved({ operationId: s3.operationId });
    expect(m3.ok).toBe(false);
    expect(m3.reasonCode).toBe('operation_state_persist_failed');
    h3.storage.failSave = false;
    const g3 = h3.manager.get({ operationId: s3.operationId }).operation;
    expect(g3.state).toBe('mirror_succeeded');
    expect(g3.configSaved).toBe(false);

    // markSaveFailed 失败：缓存保持 mirror_succeeded
    const h4 = makeEnv();
    const s4 = await h4.seedCreated({ providerId: 'deepseek' });
    h4.storage.failSave = true;
    const m4 = h4.manager.markSaveFailed({ operationId: s4.operationId, errorCode: 'x' });
    expect(m4.ok).toBe(false);
    expect(m4.reasonCode).toBe('operation_state_persist_failed');
    h4.storage.failSave = false;
    expect(h4.manager.get({ operationId: s4.operationId }).operation.state).toBe('mirror_succeeded');

    // terminate 最终落盘失败：不得把缓存标成 terminated
    const h5 = makeEnv();
    const s5 = await h5.seedCreated({ providerId: 'deepseek' });
    h5.storage.failSave = true;
    const t5 = await h5.manager.terminate({ operationId: s5.operationId });
    expect(t5.ok).toBe(false);
    expect(t5.reasonCode).toBe('operation_state_persist_failed');
    h5.storage.failSave = false;
    const g5 = h5.manager.get({ operationId: s5.operationId }).operation;
    expect(g5.state).not.toBe('terminated');
  });
});
describe('B 组：保存门禁 / 纯 credentialRef / consumerStatus / 上下文推导 / MiniMax 边界 / IPC schema', function () {
  test('B-01 静态：所有在线保存入口均经过 _handleOnlineSave 门禁', function () {
    const qwenIdx = mainSrcFull.indexOf("_ipc.handle('voice-online:qwen-save'");
    const miniIdx = mainSrcFull.indexOf("_ipc.handle('voice-online:minimax-save'");
    const provIdx = mainSrcFull.indexOf("_ipc.handle('voice-online:provider-save'");
    expect(qwenIdx).toBeGreaterThan(0);
    expect(miniIdx).toBeGreaterThan(0);
    expect(provIdx).toBeGreaterThan(0);
    const between = function (start, next) { return mainSrcFull.slice(start, next > start ? next : start + 900); };
    const qwenBlock = between(qwenIdx, miniIdx);
    const miniBlock = between(miniIdx, provIdx);
    const provBlock = between(provIdx, provIdx + 900);
    expect(qwenBlock).toContain('_handleOnlineSave(');
    expect(miniBlock).toContain('_handleOnlineSave(');
    expect(provBlock).toContain('_handleOnlineSave(');
    expect(provBlock).toContain('_isRegisteredOnlineProvider(pid)');
    expect(provBlock).toContain('provider_not_registered');
  });

  test('B-01 pilot 无操作/无引用保存：缺失必要凭据返回 secure_input_required / credential_required，不 skip', async function () {
    const h = makeEnv({ main: true });
    const keyRes = await h.invoke('voice-online:qwen-save', {
      providerId: 'aliyun-qwen',
      apiKey: 'sk-should-not-be-accepted-123456',
      config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' },
      scope: { accountType: 'payg' }
    });
    expect(keyRes.ok).toBe(false);
    expect(keyRes.reasonCode).toBe('secure_input_required');
    expect(h.saveCalls.length).toBe(0);

    const noCred = await h.invoke('voice-online:qwen-save', {
      providerId: 'aliyun-qwen',
      config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' },
      scope: { accountType: 'payg' }
    });
    expect(noCred.ok).toBe(false);
    expect(noCred.reasonCode).toBe('credential_required');
    expect(noCred.decisionRequired).toBe(true);
    expect(h.saveCalls.length).toBe(0);
  });

  test('B-01 pilot config-only 保存：已存有效 credentialRef 经完整校验后允许并写回 canonical ref', async function () {
    const h = makeEnv({ main: true });
    const cred = h.addCred('aliyun-qwen');
    h.setStoredConfig('aliyun-qwen', {
      region: 'cn-beijing', workspaceId: 'ws-rokit-a',
      credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer }
    });
    const res = await h.invoke('voice-online:qwen-save', {
      providerId: 'aliyun-qwen',
      config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' },
      scope: { accountType: 'payg' }
    });
    expect(res.ok).toBe(true);
    expect(h.saveCalls.length).toBe(1);
    expect(h.saveCalls[0].payload.credentialRef).toMatchObject({ credentialId: cred.credentialId, issuer: cred.issuer });
    expect(h.saveCalls[0].payload).not.toHaveProperty('apiKey');
  });

  test('B-01 pilot config-only 失效/不兼容已存引用：显式拒绝并返回 replace/terminate 决策，不静默保留', async function () {
    const h1 = makeEnv({ main: true });
    h1.setStoredConfig('aliyun-qwen', {
      region: 'cn-beijing', workspaceId: 'ws-rokit-a',
      credentialRef: { credentialId: '   ', issuer: 'aliyun-bailian' }
    });
    const r1 = await h1.invoke('voice-online:qwen-save', {
      providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' }, scope: { accountType: 'payg' }
    });
    expect(r1.ok).toBe(false);
    expect(r1.reasonCode).toBe('credential_ref_invalid');
    expect(r1.decisionRequired).toBe(true);
    expect(r1.allowedDecisions).toEqual(['replace', 'terminate']);
    expect(h1.saveCalls.length).toBe(0);

    const h2 = makeEnv({ main: true });
    const cred = h2.addCred('aliyun-qwen', { status: 'revoked' });
    h2.setStoredConfig('aliyun-qwen', {
      region: 'cn-beijing', workspaceId: 'ws-rokit-a',
      credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer }
    });
    const r2 = await h2.invoke('voice-online:qwen-save', {
      providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' }, scope: { accountType: 'payg' }
    });
    expect(r2.ok).toBe(false);
    expect(r2.reasonCode).toBe('credential_revoked');
    expect(r2.decisionRequired).toBe(true);
    expect(r2.allowedDecisions).toEqual(['replace', 'terminate']);
    expect(h2.saveCalls.length).toBe(0);
  });

  test('B-01/B-08 config.credentialRef 旁路会被规范化到门禁校验：伪造/畸形引用拒绝，不进入保存', async function () {
    const h = makeEnv({ main: true });
    const malformed = await h.invoke('voice-online:provider-save', {
      providerId: 'deepseek',
      config: { region: 'global', credentialRef: { credentialId: '../bad', issuer: 'deepseek' } },
      scope: { accountType: 'payg' }
    });
    expect(malformed.ok).toBe(false);
    expect(malformed.reasonCode).toBe('invalid_credential_ref');
    expect(h.saveCalls.length).toBe(0);

    const forged = await h.invoke('voice-online:provider-save', {
      providerId: 'deepseek',
      config: { region: 'global', credentialRef: { credentialId: 'cred_forged_123', issuer: 'deepseek' } },
      scope: { accountType: 'payg' }
    });
    expect(forged.ok).toBe(false);
    expect(forged.reasonCode).toBe('credential_not_found');
    expect(h.saveCalls.length).toBe(0);
  });

  test('B-01 provider-save 未注册 Provider 拒绝 provider_not_registered', async function () {
    const h = makeEnv({ main: true });
    const res = await h.invoke('voice-online:provider-save', {
      providerId: 'not-a-provider',
      config: {}, scope: { accountType: 'payg' }
    });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('provider_not_registered');
    expect(h.saveCalls.length).toBe(0);
  });

  test('B-02 纯 credentialRef 有效路径：真实目录/绑定/policy 全部通过', function () {
    const h = makeEnv();
    const cred = h.addCred('aliyun-qwen');
    const res = h.manager.validateForSave({
      providerId: 'aliyun-qwen',
      credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer },
      scope: { accountType: 'payg', region: 'cn-beijing', workspaceId: 'ws-rokit-a' },
      context: { region: 'cn-beijing', workspaceId: 'ws-rokit-a', accountType: 'payg' }
    });
    expect(res.ok).toBe(true);
    expect(res.credentialRef).toMatchObject({ credentialId: cred.credentialId, issuer: cred.issuer });
    expect(h.statusCalls.length).toBe(1);
    expect(h.statusCalls[0].input.capabilityId).toBe('tts:aliyun-qwen.content');
  });

  test('B-02 纯 credentialRef 拒绝伪造/缺失/未绑定/绑定他人/非 active/issuer/authScheme/产品/scope/指纹', function () {
    const cases = [];
    function check(label, setup, validateOverrides, expected) {
      const h = makeEnv();
      const cred = h.addCred('deepseek', setup || {});
      const input = Object.assign({
        providerId: 'deepseek',
        credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer },
        scope: { accountType: 'payg', region: 'global', workspaceId: '' }
      }, validateOverrides || {});
      const res = h.manager.validateForSave(input);
      expect(res.ok, label).toBe(false);
      expect(res.reasonCode, label).toBe(expected);
      return { h: h, cred: cred, res: res };
    }

    // 缺失引用
    const hMissing = makeEnv();
    const rMissing = hMissing.manager.validateForSave({ providerId: 'deepseek', credentialRef: null, scope: hMissing.defaultScope('deepseek') });
    expect(rMissing.ok).toBe(false);
    expect(rMissing.reasonCode).toBe('credential_ref_missing');

    // 伪造/不存在
    const hFake = makeEnv();
    const rFake = hFake.manager.validateForSave({ providerId: 'deepseek', credentialRef: { credentialId: 'cred_fake', issuer: 'deepseek' }, scope: hFake.defaultScope('deepseek') });
    expect(rFake.ok).toBe(false);
    expect(rFake.reasonCode).toBe('credential_not_found');

    // 未绑定
    check('unbound', { bind: false }, null, 'credential_not_bound');
    // 绑定指向其他凭据
    {
      const h = makeEnv();
      const cred = h.addCred('deepseek');
      h.setBinding('voice:deepseek', 'tts:deepseek.content', { credentialId: 'cred_other_999', issuer: 'deepseek' });
      const res = h.manager.validateForSave({ providerId: 'deepseek', credentialRef: { credentialId: cred.credentialId, issuer: 'deepseek' }, scope: h.defaultScope('deepseek') });
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('credential_bound_to_other');
    }
    // 非 active
    check('revoked', { status: 'revoked' }, null, 'credential_revoked');
    // issuer 不匹配
    check('issuer', { issuer: 'other-issuer' }, null, 'issuer_mismatch');
    // authScheme 不匹配
    check('auth-scheme', { authScheme: 'x-api-key' }, null, 'auth_scheme_mismatch');
    // 同 issuer 非语音产品
    check('product', { apiProducts: ['llm:deepseek.chat'], productScope: ['llm:deepseek.chat'] }, null, 'api_product_mismatch');
    // scope 区域/账户类型/工作区
    check('scope-region', { region: 'cn-beijing' }, null, 'scope_mismatch');
    check('scope-acct', { accountType: 'subscription' }, null, 'scope_mismatch');
    // 指纹不匹配
    check('fingerprint', { scopeFingerprint: 'sha256:deadbeef' }, null, 'scope_fingerprint_mismatch');
  });

  test('B-02 同 issuer 非语音凭据（Aliyun Bailian LLM 产品）不得用于 Qwen TTS', function () {
    const h = makeEnv();
    const cred = h.addCred('aliyun-qwen', {
      apiProducts: ['bailian-llm-chat'], productScope: ['bailian-llm-chat']
    });
    const res = h.manager.validateForSave({
      providerId: 'aliyun-qwen',
      credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer },
      scope: { accountType: 'payg', region: 'cn-beijing', workspaceId: 'ws-rokit-a' },
      context: { region: 'cn-beijing', workspaceId: 'ws-rokit-a', accountType: 'payg' }
    });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('api_product_mismatch');
  });

  test('B-03 consumerStatus 缺失/抛错/返回非对象/ok:false 均 fail-closed', function () {
    const h = makeEnv();
    const cred = h.addCred('deepseek');
    const input = { providerId: 'deepseek', credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer }, scope: h.defaultScope('deepseek') };

    const orig = h.service.consumerStatus;
    h.service.consumerStatus = undefined;
    expect(h.manager.validateForSave(input).reasonCode).toBe('credential_service_unavailable');

    h.service.consumerStatus = function () { throw new Error('policy blew up sk-LEAK'); };
    const threw = h.manager.validateForSave(input);
    expect(threw.ok).toBe(false);
    expect(threw.reasonCode).toBe('credential_service_unavailable');
    expect(JSON.stringify(threw)).not.toContain('sk-LEAK');

    h.service.consumerStatus = function () { return null; };
    expect(h.manager.validateForSave(input).reasonCode).toBe('credential_service_unavailable');

    h.service.consumerStatus = function () { return 'invalid'; };
    expect(h.manager.validateForSave(input).reasonCode).toBe('credential_service_unavailable');

    h.service.consumerStatus = function () { return { ok: false, reasonCode: 'internal_error' }; };
    expect(h.manager.validateForSave(input).reasonCode).toBe('credential_status_failed');

    h.service.consumerStatus = function () { return { ok: true, blocking: true, reasonCode: 'pending_match_conflict', scopeDetail: { field: 'region' } }; };
    const blocked = h.manager.validateForSave(input);
    expect(blocked.ok).toBe(false);
    expect(blocked.reasonCode).toBe('pending_match_conflict');
    expect(blocked.blocking).toBe(true);
    expect(blocked.scopeDetail).toEqual({ field: 'region' });
    h.service.consumerStatus = orig;
  });

  test('B-03 consumerStatus 真实 policy.evaluatePolicy 阻断穿透：endpoint_host 不匹配', function () {
    const h = makeEnv();
    const cred = h.addCred('deepseek');
    const res = h.manager.validateForSave({
      providerId: 'deepseek',
      credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer },
      scope: h.defaultScope('deepseek'),
      context: { endpointHost: 'evil.example.com' }
    });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('scope_mismatch');
    expect(res.blocking).toBe(true);
    expect(res.scopeDetail.field).toBe('endpoint_host');
    expect(h.statusCalls.length).toBe(1);
  });

  test('B-04 主进程能力信息从真实目录/描述符推导：15 Provider，14 pilot + 1 legacy-compat', function () {
    const h = makeEnv();
    const ids = Object.keys(h.providers).sort();
    expect(ids.length).toBe(15);
    const pilots = ids.filter(function (id) { return h.providers[id].kind === 'pilot'; });
    const legacy = ids.filter(function (id) { return h.providers[id].kind === 'legacy-compat'; });
    expect(pilots.length).toBe(14);
    expect(legacy).toEqual(['aliyun-minimax']);

    expect(h.providers['aliyun-qwen'].capabilityId).toBe('tts:aliyun-qwen.content');
    expect(h.providers['aliyun-qwen'].requirements.workspaceRequired).toBe(true);
    expect(h.providers['aliyun-qwen'].issuer).toBe('aliyun-bailian');
    expect(h.providers['aliyun-cosyvoice'].requirements.workspaceRequired).toBe(true);
    expect(h.providers['aliyun-cosyvoice'].apiProduct).toBe('bailian-cosyvoice-tts');
    expect(h.providers['google-gemini'].authScheme).toBe('x-goog-api-key');
    expect(h.providers['volc-doubao'].authScheme).toBe('x-api-key');
    expect(h.providers['deepseek'].apiProduct).toBe('deepseek-tools-tts');
    expect(h.providers['siliconflow'].issuer).toBe('siliconflow-cn');
    expect(h.providers['aliyun-minimax'].legacyCompat).toBe(true);
    expect(h.providers['aliyun-minimax'].capabilityId).toBe('tts:aliyun-minimax.content');
    expect(h.providers['aliyun-minimax'].issuer).toBe('aliyun-bailian');
    expect(h.providers['aliyun-minimax'].apiProduct).toBe('bailian-minimax-speech');
    expect(h.providers['aliyun-minimax'].supportedRegions).toEqual(['cn-beijing']);
    expect(h.providers['aliyun-minimax'].allowedAccountTypes).toEqual(['unknown']);
  });

  test('B-04 resolveSaveContext 优先级：config > scope > stored > defaults；workspaceId 显式空串清空', function () {
    const h = makeEnv();
    h.setStoredConfig('aliyun-qwen', { region: 'ap-southeast-1', workspaceId: 'stored-ws' });
    const r1 = h.realSvc.resolveSaveContext('aliyun-qwen', {
      region: 'cn-beijing', workspaceId: 'config-ws'
    }, { region: 'eu-central-1', workspaceId: 'scope-ws', accountType: 'payg' });
    expect(r1.scope.region).toBe('cn-beijing');
    expect(r1.scope.workspaceId).toBe('config-ws');
    expect(r1.scope.accountType).toBe('payg');
    expect(r1.context.region).toBe('cn-beijing');
    expect(r1.context.workspaceId).toBe('config-ws');
    expect(r1.context.endpointHost).toBe('config-ws.cn-beijing.maas.aliyuncs.com');

    const r2 = h.realSvc.resolveSaveContext('aliyun-qwen', {}, { region: 'eu-central-1', workspaceId: 'scope-ws', accountType: 'payg' });
    expect(r2.scope.region).toBe('eu-central-1');
    expect(r2.scope.workspaceId).toBe('scope-ws');

    const r3 = h.realSvc.resolveSaveContext('aliyun-qwen', { workspaceId: '' }, { workspaceId: 'scope-ws' });
    expect(r3.scope.workspaceId).toBe('');

    const r4 = h.realSvc.resolveSaveContext('aliyun-qwen', {}, {});
    expect(r4.scope.region).toBe('ap-southeast-1');
    expect(r4.scope.workspaceId).toBe('stored-ws');
  });

  test('B-04 Qwen/CosyVoice workspaceRequired 不再误拒；缺 workspace 明确拒绝', async function () {
    for (const pid of ['aliyun-qwen', 'aliyun-cosyvoice']) {
      const h = makeEnv({ main: true });
      const cred = h.addCred(pid, { region: 'cn-beijing', workspaceId: 'ws-rokit-a' });
      const okRes = await h.invoke('voice-online:provider-save', {
        providerId: pid,
        config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' },
        credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer },
        scope: { accountType: 'payg' }
      });
      expect(okRes.ok, pid + ' valid workspace').toBe(true);
      expect(h.saveCalls.length, pid).toBe(1);
      expect(h.saveCalls[0].payload.credentialRef).toMatchObject({ credentialId: cred.credentialId });

      const h2 = makeEnv({ main: true });
      const cred2 = h2.addCred(pid, { region: 'cn-beijing', workspaceId: '' });
      // 先让凭据本身满足 scope 但配置缺失 workspace：准备一个带 workspace 的凭据，配置缺失应被拒绝
      const h3 = makeEnv({ main: true });
      const cred3 = h3.addCred(pid, { region: 'cn-beijing', workspaceId: 'ws-rokit-a' });
      const bad = await h3.invoke('voice-online:provider-save', {
        providerId: pid,
        config: { region: 'cn-beijing' },
        credentialRef: { credentialId: cred3.credentialId, issuer: cred3.issuer },
        scope: { accountType: 'payg' }
      });
      expect(bad.ok, pid + ' missing workspace').toBe(false);
      expect(bad.reasonCode).toBe('scope_mismatch');
      expect(bad.scopeDetail).toEqual({ field: 'workspaceId' });
      expect(h3.saveCalls.length).toBe(0);
      void cred2;
    }
  });

  test('B-04 不信任 Renderer 自报 context/scope：context 被丢弃，保存上下文由主进程配置推导', async function () {
    const h = makeEnv({ main: true });
    const cred = h.addCred('aliyun-qwen', { region: 'cn-beijing', workspaceId: 'ws-rokit-a' });
    // context 里伪造 workspace 不能替代真实配置 -> 缺 workspace 拒绝
    const viaContextOnly = await h.invoke('voice-online:qwen-save', {
      providerId: 'aliyun-qwen',
      config: { region: 'cn-beijing' },
      context: { region: 'cn-beijing', workspaceId: 'ws-rokit-a', accountType: 'payg' },
      credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer },
      scope: { accountType: 'payg' }
    });
    expect(viaContextOnly.ok).toBe(false);
    expect(viaContextOnly.reasonCode).toBe('scope_mismatch');
    expect(viaContextOnly.scopeDetail).toEqual({ field: 'workspaceId' });

    // 真实 config 有效；context 伪造 region/workspace 不影响推导，且不会传给保存层
    const ok = await h.invoke('voice-online:qwen-save', {
      providerId: 'aliyun-qwen',
      config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' },
      context: { region: 'evil-region', workspaceId: 'evil-ws', accountType: 'subscription' },
      credentialRef: { credentialId: cred.credentialId, issuer: cred.issuer },
      scope: { accountType: 'payg' }
    });
    expect(ok.ok).toBe(true);
    expect(h.saveCalls.length).toBe(1);
    expect(h.saveCalls[0].payload).not.toHaveProperty('context');
    expect(h.saveCalls[0].payload).not.toHaveProperty('scope');
    expect(h.saveCalls[0].payload).not.toHaveProperty('capabilityId');
    expect(h.saveCalls[0].payload.credentialRef).toMatchObject({ credentialId: cred.credentialId });
  });

  test('B-05 MiniMax legacy-compat：prepare/replace 明确拒绝，不冒充 Managed', async function () {
    const h = makeEnv({ main: true });
    const prep = await h.invoke('voice-online:credential-prepare', {
      providerId: 'aliyun-minimax', scope: { accountType: 'unknown', region: 'cn-beijing' }
    });
    expect(prep.ok).toBe(false);
    expect(prep.reasonCode).toBe('legacy_compat_unsupported');
    expect(prep.providerId).toBe('aliyun-minimax');

    const rep = await h.invoke('voice-online:credential-replace', {
      providerId: 'aliyun-minimax', operationId: 'x', newSecret: 'sk-legacy-123456'
    });
    expect(rep.ok).toBe(false);
    expect(rep.reasonCode).toBe('legacy_compat_unsupported');
  });

  test('B-05 MiniMax legacy-compat 保存：operationId 拒绝、capability mismatch、区域/账户类型独立校验', async function () {
    const h = makeEnv({ main: true });
    const opRes = await h.invoke('voice-online:provider-save', {
      providerId: 'aliyun-minimax', operationId: 'op_x',
      config: { region: 'cn-beijing' }, apiKey: 'sk-legacy-123456'
    });
    expect(opRes.ok).toBe(false);
    expect(opRes.reasonCode).toBe('operation_not_supported');

    const capRes = await h.invoke('voice-online:provider-save', {
      providerId: 'aliyun-minimax',
      capabilityId: 'tts:aliyun-qwen.content',
      config: { region: 'cn-beijing' }, apiKey: 'sk-legacy-123456'
    });
    expect(capRes.ok).toBe(false);
    expect(capRes.reasonCode).toBe('capability_mismatch');

    const regionRes = await h.invoke('voice-online:provider-save', {
      providerId: 'aliyun-minimax',
      config: { region: 'ap-southeast-1' }, apiKey: 'sk-legacy-123456'
    });
    expect(regionRes.ok).toBe(false);
    expect(regionRes.reasonCode).toBe('scope_mismatch');
    expect(regionRes.scopeDetail).toEqual({ field: 'region' });

    const acctRes = await h.invoke('voice-online:provider-save', {
      providerId: 'aliyun-minimax',
      config: { region: 'cn-beijing' }, apiKey: 'sk-legacy-123456',
      scope: { accountType: 'payg' }
    });
    expect(acctRes.ok).toBe(false);
    expect(acctRes.reasonCode).toBe('scope_mismatch');
    expect(acctRes.scopeDetail).toEqual({ field: 'accountType' });
    expect(h.saveCalls.length).toBe(0);
  });

  test('B-05 MiniMax legacy-compat apiKey 真实保存：保留 Legacy Lock，无 Registry 凭据/不写 llm-api-key', async function () {
    const h = makeEnv({ main: true, legacyLock: true });
    h.saveImpl = async function (pid, sp) { return await h.realSvc.saveMinimax(sp); };
    const res = await h.invoke('voice-online:minimax-save', {
      providerId: 'aliyun-minimax',
      config: { region: 'cn-beijing' },
      apiKey: 'sk-legacy-minimax-1234567890',
      scope: { accountType: 'unknown' }
    });
    expect(res.ok).toBe(true);
    expect(h.saveCalls.length).toBe(1);
    expect(h.lockCalls.some(function (x) { return x.op === 'acquire' && x.key === 'voice:aliyun-minimax'; })).toBe(true);
    expect(h.lockCalls.some(function (x) { return x.op === 'release' && x.key === 'voice:aliyun-minimax'; })).toBe(true);
    // 未创建 Registry 凭据 / 未进入 managed 状态机
    expect(Object.keys(h.registry.credentials).length).toBe(0);
    expect(h.manager.list({}).operations.length).toBe(0);
    // 仅写入独立 voice-cred 命名空间，未触碰 llm-api-key
    const keys = Array.from(h.backend.map.keys());
    expect(keys).toContain('voice-cred:aliyun-minimax:api-key');
    expect(keys.some(function (k) { return k.indexOf('llm-api-key') >= 0; })).toBe(false);
    // 配置已持久化且不含密钥
    const stored = h.readStoredConfig();
    expect(stored.providers['aliyun-minimax'].credentialRef).toBe(undefined);
    expect(JSON.stringify(stored)).not.toContain('sk-legacy-minimax-1234567890');
  });

  test('B-05/B-08 legacy credentialRef 独立完整校验：合法写回 canonical，非法各维度拒绝并带决策', async function () {
    // 合法 legacy credentialRef
    const h = makeEnv({ main: true });
    const good = h.addCred('aliyun-minimax', {
      authScheme: 'bearer', region: 'cn-beijing', workspaceId: '', accountType: 'unknown'
    });
    const okRes = await h.invoke('voice-online:provider-save', {
      providerId: 'aliyun-minimax',
      config: { region: 'cn-beijing' },
      credentialRef: { credentialId: good.credentialId, issuer: good.issuer },
      scope: { accountType: 'unknown' }
    });
    expect(okRes.ok).toBe(true);
    expect(h.saveCalls.length).toBe(1);
    expect(h.saveCalls[0].payload.credentialRef).toEqual({ credentialId: good.credentialId, issuer: 'aliyun-bailian' });

    const scenarios = [
      { label: 'not-found', setup: null, refId: 'cred_missing_legacy', expected: 'credential_not_found' },
      { label: 'revoked', setup: { status: 'revoked' }, expected: 'credential_revoked' },
      { label: 'issuer', setup: { issuer: 'wrong-issuer' }, expected: 'issuer_mismatch' },
      { label: 'auth', setup: { authScheme: 'x-api-key' }, expected: 'auth_scheme_mismatch' },
      { label: 'product', setup: { apiProducts: ['bailian-qwen-tts'], productScope: ['bailian-qwen-tts'] }, expected: 'api_product_mismatch' },
      { label: 'scope', setup: { region: 'cn-beijing', accountType: 'payg' }, expected: 'scope_mismatch' },
      { label: 'fingerprint', setup: { scopeFingerprint: 'sha256:bad' }, expected: 'scope_fingerprint_mismatch' },
      { label: 'unbound', setup: { bind: false }, expected: 'credential_not_bound' }
    ];
    for (const sc of scenarios) {
      const hh = makeEnv({ main: true });
      let cid = sc.refId || '';
      if (sc.setup) {
        const c = hh.addCred('aliyun-minimax', Object.assign({ authScheme: 'bearer', region: 'cn-beijing', workspaceId: '', accountType: 'unknown' }, sc.setup));
        cid = c.credentialId;
      }
      const res = await hh.invoke('voice-online:provider-save', {
        providerId: 'aliyun-minimax',
        config: { region: 'cn-beijing' },
        credentialRef: { credentialId: cid, issuer: 'aliyun-bailian' },
        scope: { accountType: 'unknown' }
      });
      expect(res.ok, sc.label).toBe(false);
      expect(res.reasonCode, sc.label).toBe(sc.expected);
      expect(res.legacyCompat, sc.label).toBe(true);
      expect(res.decisionRequired, sc.label).toBe(true);
      expect(res.allowedDecisions, sc.label).toEqual(['replace', 'terminate']);
      expect(hh.saveCalls.length, sc.label).toBe(0);
    }
  });

  test('B-05 legacy 已存失效 credentialRef 的 config-only 保存拒绝 credential_ref_invalid', async function () {
    const h = makeEnv({ main: true });
    h.setStoredConfig('aliyun-minimax', { credentialRef: { credentialId: '   ', issuer: 'aliyun-bailian' } });
    const res = await h.invoke('voice-online:provider-save', {
      providerId: 'aliyun-minimax', config: { region: 'cn-beijing' }, scope: { accountType: 'unknown' }
    });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('credential_ref_invalid');
    expect(res.legacyCompat).toBe(true);
    expect(res.decisionRequired).toBe(true);
    expect(h.saveCalls.length).toBe(0);
  });

  test('B-06/B-08 IPC schema：prepare/create/get/list/reconcile/terminate/replace 非法请求稳定拒绝', async function () {
    const h = makeEnv({ main: true });
    expect((await h.invoke('voice-online:credential-prepare', null)).reasonCode).toBe('invalid_request');
    expect((await h.invoke('voice-online:credential-prepare', { providerId: 'deepseek', scope: { bad: 1 } })).reasonCode).toBe('invalid_scope');
    expect((await h.invoke('voice-online:credential-prepare', { providerId: 'deepseek', capabilityId: 'tts:openai-gpt.content' })).reasonCode).toBe('capability_mismatch');
    expect((await h.invoke('voice-online:credential-create', { newSecret: 'sk-x' })).reasonCode).toBe('operation_required');
    expect((await h.invoke('voice-online:credential-create', { operationId: 'bad id!', newSecret: 'sk-x' })).reasonCode).toBe('operation_required');
    expect((await h.invoke('voice-online:credential-get', {})).reasonCode).toBe('operation_required');
    expect((await h.invoke('voice-online:credential-list', { providerId: 'unknown-x' })).reasonCode).toBe('provider_not_registered');
    expect((await h.invoke('voice-online:credential-list', { activeOnly: 'yes' })).reasonCode).toBe('invalid_request');
    expect((await h.invoke('voice-online:credential-reconcile', {})).reasonCode).toBe('operation_required');
    expect((await h.invoke('voice-online:credential-terminate', {})).reasonCode).toBe('operation_required');
    expect((await h.invoke('voice-online:credential-replace', { providerId: 'deepseek', newSecret: 123 })).reasonCode).toBe('secret_invalid');
  });

  test('B-06/B-08 operationId 必须绑定真实操作且 Provider/Capability 一致，跨 Provider 拒绝', async function () {
    const h = makeEnv({ main: true });
    const ds = await h.seedCreated({ providerId: 'deepseek' });
    const opId = ds.operationId;

    // prepare 显式 operationId 跨 provider
    const prepCross = await h.invoke('voice-online:credential-prepare', { providerId: 'google-gemini', operationId: opId });
    expect(prepCross.ok).toBe(false);
    expect(prepCross.reasonCode).toBe('operation_provider_mismatch');
    // prepare 伪造 operationId
    const prepFake = await h.invoke('voice-online:credential-prepare', { providerId: 'deepseek', operationId: 'vop_not_exists' });
    expect(prepFake.ok).toBe(false);
    expect(prepFake.reasonCode).toBe('operation_not_found');
    // create/get/reconcile/terminate/replace 跨 provider
    expect((await h.invoke('voice-online:credential-create', { providerId: 'google-gemini', operationId: opId, newSecret: 'sk-cross-123456' })).reasonCode).toBe('operation_provider_mismatch');
    expect((await h.invoke('voice-online:credential-get', { providerId: 'google-gemini', operationId: opId })).reasonCode).toBe('operation_provider_mismatch');
    expect((await h.invoke('voice-online:credential-reconcile', { providerId: 'google-gemini', operationId: opId })).reasonCode).toBe('operation_provider_mismatch');
    expect((await h.invoke('voice-online:credential-terminate', { providerId: 'google-gemini', operationId: opId })).reasonCode).toBe('operation_provider_mismatch');
    expect((await h.invoke('voice-online:credential-replace', { providerId: 'google-gemini', operationId: opId, newSecret: 'sk-cross-123456' })).reasonCode).toBe('operation_provider_mismatch');

    // 保存 operationId 伪造/跨 provider
    const saveFake = await h.invoke('voice-online:provider-save', {
      providerId: 'deepseek', operationId: 'vop_fake_999', config: { region: 'global' }, scope: { accountType: 'payg' }
    });
    expect(saveFake.ok).toBe(false);
    expect(saveFake.reasonCode).toBe('operation_not_found');
    const saveCross = await h.invoke('voice-online:provider-save', {
      providerId: 'google-gemini', operationId: opId, config: { region: 'global' }, scope: { accountType: 'payg' }
    });
    expect(saveCross.ok).toBe(false);
    expect(saveCross.reasonCode).toBe('operation_provider_mismatch');
    expect(h.saveCalls.length).toBe(0);
  });

  test('B-06/B-08 成功 IPC 全流程：prepare→create→get/list/reconcile→provider-save→关闭保护', async function () {
    const h = makeEnv({ main: true });
    const prep = await h.invoke('voice-online:credential-prepare', {
      providerId: 'deepseek', scope: { accountType: 'payg', region: 'global' }, label: 'deepseek managed'
    });
    expect(prep.ok).toBe(true);
    expect(prep.action).toBe('created_operation');
    const opId = prep.operation.operationId;

    const created = await h.invoke('voice-online:credential-create', { operationId: opId, newSecret: 'sk-IPC-FLOW-123456' });
    expect(created.ok).toBe(true);
    expect(created.credentialRef).toMatchObject({ issuer: 'deepseek' });

    const got = await h.invoke('voice-online:credential-get', { operationId: opId });
    expect(got.ok).toBe(true);
    expect(got.operation.state).toBe('mirror_succeeded');
    const listed = await h.invoke('voice-online:credential-list', { providerId: 'deepseek', activeOnly: true });
    expect(listed.ok).toBe(true);
    expect(listed.operations.length).toBe(1);
    const rec = await h.invoke('voice-online:credential-reconcile', { operationId: opId });
    expect(rec.ok).toBe(true);
    expect(rec.mirrorSucceeded).toBe(true);

    const saveRes = await h.invoke('voice-online:provider-save', {
      providerId: 'deepseek',
      operationId: opId,
      config: { region: 'global' },
      context: { region: 'evil' },
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(saveRes.ok).toBe(true);
    expect(h.saveCalls.length).toBe(1);
    const sent = h.saveCalls[0].payload;
    expect(sent).not.toHaveProperty('operationId');
    expect(sent).not.toHaveProperty('context');
    expect(sent).not.toHaveProperty('scope');
    expect(sent).not.toHaveProperty('capabilityId');
    expect(sent.credentialRef).toMatchObject({ credentialId: created.credentialId, issuer: 'deepseek' });

    const after = await h.invoke('voice-online:credential-get', { operationId: opId });
    expect(after.operation.state).toBe('config_saved');
    const prepClosed = await h.invoke('voice-online:credential-prepare', { providerId: 'deepseek', operationId: opId });
    expect(prepClosed.ok).toBe(false);
    expect(prepClosed.reasonCode).toBe('operation_closed');
    const saveClosed = await h.invoke('voice-online:provider-save', {
      providerId: 'deepseek', operationId: opId, config: { region: 'global' }, scope: { accountType: 'payg' }
    });
    expect(saveClosed.ok).toBe(false);
    expect(saveClosed.reasonCode).toBe('operation_closed');
    expect(h.saveCalls.length).toBe(1);
  });

  test('B-07 validate 同步异常/异步失败均返回稳定脱敏错误，不抛出、不泄露敏感对象', async function () {
    const h = makeEnv();
    const seeded = await h.seedCreated({ providerId: 'deepseek' });
    // 同步 throw
    h.secretInputImpl = function () { throw new Error('provider exploded sk-SECRET-LEAK-123'); };
    const p2 = h.manager.prepare({ providerId: 'google-gemini', scope: h.defaultScope('google-gemini') });
    const c2 = await h.manager.createCredential({ operationId: p2.operation.operationId, newSecret: 'sk-SECRET-LEAK-123' });
    expect(c2.ok).toBe(false);
    expect(c2.reasonCode).toBe('create_result_uncertain');
    expect(c2.pending).toBe(true);
    expect(c2.requiresVerification).toBe(true);
    expect(JSON.stringify(c2)).not.toContain('sk-SECRET-LEAK-123');
    expect(h.manager.get({ operationId: p2.operation.operationId }).operation.state).toBe('failed_pending_recovery');

    // 异步 reject
    h.secretInputImpl = function () { return Promise.reject(new Error('async boom sk-ASYNC-LEAK')); };
    const p4 = h.manager.prepare({ providerId: 'aliyun-cosyvoice', scope: h.defaultScope('aliyun-cosyvoice') });
    const c4 = await h.manager.createCredential({ operationId: p4.operation.operationId, newSecret: 'sk-ASYNC-LEAK' });
    expect(c4.ok).toBe(false);
    expect(c4.reasonCode).toBe('create_result_uncertain');
    expect(JSON.stringify(c4)).not.toContain('sk-ASYNC-LEAK');

    // 结构化失败：返回 reasonCode，不泄露 error 对象，状态回 not_created 可重试
    h.secretInputImpl = function () {
      return { ok: false, reasonCode: 'weak_secret', error: { message: 'secret sk-STRUCT-LEAK rejected' } };
    };
    const p5 = h.manager.prepare({ providerId: 'siliconflow', scope: h.defaultScope('siliconflow') });
    const c5 = await h.manager.createCredential({ operationId: p5.operation.operationId, newSecret: 'sk-STRUCT-LEAK' });
    expect(c5.ok).toBe(false);
    expect(c5.reasonCode).toBe('weak_secret');
    expect(JSON.stringify(c5)).not.toContain('sk-STRUCT-LEAK');
    expect(h.manager.get({ operationId: p5.operation.operationId }).operation.state).toBe('not_created');
    h.secretInputImpl = null;
    const retry = await h.manager.createCredential({ operationId: p5.operation.operationId, newSecret: 'sk-STRUCT-OK-123456' });
    expect(retry.ok).toBe(true);
  });

  test('B-07 IPC handler 异常捕获：稳定错误码且不泄露异常详情/敏感内容', async function () {
    const h = makeEnv({ main: true });
    const origPrepare = h.manager.prepare;
    h.manager.prepare = function () { throw new Error('boom sk-IPC-LEAK-123456'); };
    const res = await h.invoke('voice-online:credential-prepare', { providerId: 'deepseek' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('operation_prepare_failed');
    expect(res.error.code).toBe('operation_prepare_failed');
    expect(JSON.stringify(res)).not.toContain('sk-IPC-LEAK-123456');
    expect(JSON.stringify(res)).not.toContain('boom');
    h.manager.prepare = origPrepare;

    // 保存 callSave 抛错：转换为稳定 save_exception 并标记待恢复
    const seeded = await h.seedCreated({ providerId: 'deepseek' });
    h.saveImpl = async function () { throw new Error('save exploded sk-SAVE-LEAK'); };
    const saveRes = await h.invoke('voice-online:provider-save', {
      providerId: 'deepseek', operationId: seeded.operationId,
      config: { region: 'global' }, scope: { accountType: 'payg' }
    });
    expect(saveRes.ok).toBe(false);
    expect(saveRes.reasonCode).toBe('save_exception');
    expect(saveRes.error.code).toBe('protocol_error');
    expect(saveRes.error.message).toBe('在线语音配置保存失败（save_exception）');
    expect(JSON.stringify(saveRes)).not.toContain('sk-SAVE-LEAK');
    expect(h.manager.get({ operationId: seeded.operationId }).operation.state).toBe('failed_pending_recovery');
  });

  test('B-07 保存门禁 markConfigSaved/markSaveFailed 返回检查：失败不伪装保存成功', async function () {
    const h = makeEnv({ main: true });
    const seeded = await h.seedCreated({ providerId: 'deepseek' });
    // 让 markConfigSaved 持久化失败
    h.storage.failSave = true;
    const res = await h.invoke('voice-online:provider-save', {
      providerId: 'deepseek', operationId: seeded.operationId,
      config: { region: 'global' }, scope: { accountType: 'payg' }
    });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('operation_state_persist_failed');
    expect(h.saveCalls.length).toBe(1);
    h.storage.failSave = false;
    expect(h.manager.get({ operationId: seeded.operationId }).operation.state).toBe('mirror_succeeded');
  });
});


// ================= C-01 / D-01 Renderer 专项 =================
const idxHtmlSrc = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const idxScriptBlocks = idxHtmlSrc.match(/<script>([\s\S]*?)<\/script>/g) || [];
let idxScriptSrc = '';
for (const b of idxScriptBlocks) {
  const inner = b.replace(/<\/?script>/g, '');
  if (inner.length > idxScriptSrc.length) idxScriptSrc = inner;
}
function idxFindBalance(src, start) {
  let d = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++;
    } else if (c === '{') d++;
    else if (c === '}') { d--; if (d === 0) return i; }
  }
  return -1;
}
function idxExtractFn(name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*((?:async[ \\t]+)?function[ \\t]+' + name + '[ \\t]*\\()', 'm');
  const m = idxScriptSrc.match(re);
  if (!m) throw new Error('cannot find function ' + name);
  const startIdx = m.index + m[0].indexOf(m[1]);
  const bs = idxScriptSrc.indexOf('{', startIdx);
  const be = idxFindBalance(idxScriptSrc, bs);
  if (be < 0) throw new Error(name + ' unbalanced');
  return idxScriptSrc.slice(startIdx, be + 1);
}
function idxExtractWindowFn(name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*(window\\.' + name + '[ \\t]*=)', 'm');
  const m = idxScriptSrc.match(re);
  if (!m) throw new Error('cannot find window.' + name);
  const startIdx = m.index + m[0].indexOf('window.' + name);
  const bs = idxScriptSrc.indexOf('{', startIdx);
  const be = idxFindBalance(idxScriptSrc, bs);
  if (be < 0) throw new Error('window.' + name + ' unbalanced');
  return idxScriptSrc.slice(startIdx, be + 1) + ';';
}
const RENDER_HELPER_FNS = [
  '_rokitRedactSecretText', '_veOpFieldId', '_veAvailabilityView', '_veOnlineStatusView',
  '_veOnlineStatusToDetect', '_veEngineUnavailableReason', '_veModeDetectInfo',
  '_veApplyAvailability', '_veNormalizeProbeToAvailability', '_veMarkOnlineDetectStale'
];
function makeRenderSandbox() {
  const engines = [
    { id: 'xtts-v2', label: 'XTTS v2', kind: 'LOCAL_MODEL', implemented: true, defaults: { baseUrl: 'http://127.0.0.1:8020' } },
    { id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, pilotCapabilityId: 'tts:deepseek', apiProduct: 'deepseek-tts', issuer: 'deepseek' }
  ];
  const dom = { ctrlBox: { innerHTML: '' } };
  const state = {
    step: 13, voiceSource: 'manualRec', voiceProfile: null, voiceCurrentVersionId: null,
    voiceEngine: {
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      enginesCache: engines,
      local: { baseUrl: 'http://127.0.0.1:8020', perEngine: {} },
      online: { providerId: 'deepseek', apiKeyPresent: false, providerAccountTypes: {} },
      localDetect: {}, localDetectedAt: 0, localDetecting: false, autoDetecting: false,
      onlineDetect: {}, onlineDetectPending: {}, onlineDetectReq: {},
      onlineDetecting: false, onlineRedetectPending: false, onlineDetectedAt: 0,
      initialDetecting: false, modeDetect: null, perEngineState: {},
      reachable: false, tested: false, skipTest: false, skipEngine: false
    }
  };
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: state,
    document: {
      createElement: function () { return { value: '', textContent: '', selected: false, style: {} }; },
      getElementById: function (id) { return Object.prototype.hasOwnProperty.call(dom, id) ? dom[id] : null; }
    },
    esc: function (s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    },
    fmtDur: function (n) { return String(n || 0) + 's'; },
    toast: function () {}
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  for (const n of RENDER_HELPER_FNS) code += '\n' + idxExtractFn(n);
  code += '\n' + idxExtractFn('renderVoiceEngineStep');
  code += '\n' + idxExtractFn('_veIsRegisteredOnlineEngine');
  sb._veAccountTypeFieldHtml = function () { return ''; };
  sb._veVoiceGovernanceBlock = function () { return ''; };
  sb._veVoiceReuseBlock = function () { return ''; };
  sb._veBottomStatusLine = function () { return ''; };
  sb._veOnlineOpDecisionHtml = function () { return ''; };
  sb._veNextBlockedReason = function () { return ''; };
  sb.voiceEngineEnsureEngines = function () { return Promise.resolve(); };
  sb.voiceEngineStartAvailabilityDetection = function () { return Promise.resolve(); };
  sb.voiceEngineDetectAllLocal = function () { return Promise.resolve(); };
  sb.voiceEnginePickKind = function () {};
  sb.voiceEnginePickEngine = function () {};
  sb.voiceEngineRedetectAll = function () {};
  sb.voiceEngineBack = function () {};
  sb.voiceEngineSkip = function () {};
  sb.voiceEngineNext = function () {};
  sb.voiceEngineRunTest = function () {};
  sb.voiceEngineRerunTest = function () {};
  sb.voiceEngineDiscardTest = function () {};
  sb.voiceEngineFillDefaults = function () {};
  sb.voiceEngineOnUrlInput = function () {};
  sb.voiceOnlineGenericSaveConfig = function () {};
  sb.voiceOnlineGenericClearKey = function () {};
  sb.voiceOnlineGenericDeleteVoice = function () {};
  sb.voiceOnlineGenericRefreshVoices = function () {};
  sb.voiceOnlineGenericCloneVoice = function () {};
  sb.voiceOnlineQwenSaveConfig = function () {};
  sb.voiceOnlineQwenClearKey = function () {};
  sb.voiceOnlineMinimaxSaveConfig = function () {};
  sb.voiceOnlineMinimaxClearKey = function () {};
  sb.voiceOnlineAccountTypeChange = function () {};
  sb.voiceOnlineReuseAiCredential = function () {};
  sb.voiceOnlineCreateManaged = function () {};
  sb.voiceOnlineRotateManaged = function () {};
  sb.voiceOnlineDeleteManaged = function () {};
  sb.voiceOnlineRecoverManaged = function () {};
  sb._veVoiceGovRefreshAll = function () {};
  sb._veVoiceGovernanceRefresh = function () { return Promise.resolve(); };
  sb.aiCredRefresh = function () { return Promise.resolve(); };
  sb.voiceEngineDetectOnlineEngine = function () { return Promise.resolve(); };
  sb.voiceEngineDetectAllOnline = function () { return Promise.resolve(); };
  vm.runInContext(code, sb);
  return { sb: sb, state: state, ve: state.voiceEngine, dom: dom };
}

describe('C 组：baseUrl 展示同时脱敏与 HTML 转义', function () {
  const SECRET = 'sk-C01BASEURLSECRET123456';
  const PAYLOAD = '<script>window.__xss=1</script>';

  test('C-01 静态：baseUrl 输入框与诊断行均经 _veUiRd 脱敏并 esc 转义', function () {
    expect(idxHtmlSrc).toContain("if (baseUrl) _diagRows.push(['服务地址', _veUiRd(baseUrl)]);");
    expect(idxHtmlSrc).toMatch(/<input id="veBaseUrl" value="' \+ esc\(_veUiRd\(baseUrl\)\) \+ '" placeholder="' \+ esc\(_veUiRd\(_defaultUrl\)\) \+ '" style=/);
    expect(idxHtmlSrc).toContain("return '<div class=\"cap-row\"><span class=\"cap-k\">' + esc(r[0]) + '</span><span class=\"cap-v\">' + esc(r[1]) + '</span></div>';");
    expect(idxHtmlSrc).not.toMatch(/value="' \+ baseUrl \+ '/);
    expect(idxHtmlSrc).not.toContain("esc(_veUiRd(baseUrl)) + '\" placeholder=\"' + esc(_defaultUrl)");
  });

  test('C-01 动态：本地 baseUrl 含密钥与脚本标签时渲染输出脱敏且已 HTML 转义', function () {
    const h = makeRenderSandbox();
    const ve = h.ve;
    ve.kind = 'LOCAL_MODEL';
    ve.engineId = 'xtts-v2';
    ve.local.baseUrl = 'http://127.0.0.1:8020/?api_key=' + SECRET + '&q=' + PAYLOAD;
    ve.localDetect = { 'xtts-v2': { engineId: 'xtts-v2', ready: false, connectionStatus: 'connection_failed', responseStatus: 'no_response', failureReason: '连接失败 api_key=' + SECRET, actionableHint: '提示 Bearer ' + SECRET } };
    ve.localAvailability = { ready: false, failureCode: 'connection_failed', failureReason: '连接失败 api_key=' + SECRET, actionableHint: '提示 Bearer ' + SECRET };
    h.sb.renderVoiceEngineStep(h.dom.ctrlBox);
    const html = String(h.dom.ctrlBox.innerHTML || '');
    expect(html.length).toBeGreaterThan(200);
    expect(html).toContain('[REDACTED]');
    expect(html).not.toContain(SECRET);
    expect(html).not.toContain(PAYLOAD);
    expect(html).not.toContain('<script>window.__xss=1');
    expect(html).toContain('&lt;script&gt;window.__xss=1&lt;/script&gt;');
    // 输入框 value/placeholder 都经过 esc(_veUiRd(...))
    const inputMatch = html.match(/<input id="veBaseUrl"[^>]*>/);
    expect(inputMatch).toBeTruthy();
    expect(inputMatch[0]).toContain('value="http://127.0.0.1:8020/?api_key=[REDACTED]');
    expect(inputMatch[0]).toContain('&amp;q=&lt;script&gt;window.__xss=1&lt;/script&gt;"');
    expect(inputMatch[0]).toContain('placeholder="http://127.0.0.1:8020"');
    expect(inputMatch[0]).not.toContain(SECRET);
    expect(inputMatch[0]).not.toContain('<script>');
    // 诊断详情行同样无明文、无未转义标签
    expect(html).toContain('服务地址');
    const diagPos = html.indexOf('服务地址');
    const diagSlice = html.slice(diagPos, diagPos + 600);
    expect(diagSlice).not.toContain(SECRET);
    expect(diagSlice).toContain('[REDACTED]');
    expect(diagSlice).toContain('&lt;script&gt;');
  });
});

function makeRedetectSandbox() {
  const state = {
    step: 13,
    voiceEngine: {
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetecting: false, onlineDetecting: false, initialDetecting: false,
      autoDetecting: false, onlineRedetectPending: false,
      localDetect: {}, onlineDetect: {}, localDetectedAt: 0, onlineDetectedAt: 0,
      localAvailability: null, perEngineState: {}, modeDetect: null,
      __initialDetectPromise: null, __localDetectPromise: null, __onlineDetectChain: null
    }
  };
  const sb = {
    console: console, Promise: Promise, Object: Object, Array: Array, JSON: JSON, String: String,
    state: state,
    renderCalls: 0,
    startCalls: 0,
    startImpl: null,
    renderVoiceEngineStep: function () { sb.renderCalls++; },
    _veModeDetectInfo: function (ve) { return { mode: 'recomputed', detecting: !!(ve.localDetecting || ve.onlineDetecting || ve.initialDetecting) }; },
    _rokitRedactSecretText: function (s) { return String(s == null ? '' : s); },
    document: { getElementById: function () { return {}; } }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  sb.voiceEngineStartAvailabilityDetection = function () {
    sb.startCalls++;
    if (sb.startImpl) return sb.startImpl();
    return Promise.resolve({ mode: 'done' });
  };
  vm.createContext(sb);
  vm.runInContext('\n' + idxExtractWindowFn('voiceEngineRedetectAll'), sb);
  return { sb: sb, state: state, ve: state.voiceEngine };
}

describe('D 组：voiceEngineRedetectAll 进行中复用真实 Promise 链', function () {
  test('D-01 静态：检测中不再 resolve(null)，复用真实 Promise 链并修复孤儿标志后走真实重检', function () {
    const fnSrc = idxExtractWindowFn('voiceEngineRedetectAll');
    expect(fnSrc).toContain('D-01');
    expect(fnSrc).toContain('ve.__initialDetectPromise');
    expect(fnSrc).toContain('Promise.all(_activeChains)');
    expect(fnSrc).toContain('if (ve.initialDetecting && !ve.__initialDetectPromise) ve.initialDetecting = false;');
    expect(fnSrc).toContain('return window.voiceEngineStartAvailabilityDetection();');
    expect(fnSrc).not.toMatch(/initialDetecting \|\| ve\.localDetecting \|\| ve\.onlineDetecting\)\s*return Promise\.resolve\(null\)/);
  });

  test('D-01 动态：空闲重检清空旧检测缓存并返回真实检测 Promise（非伪造 null）', async function () {
    const h = makeRedetectSandbox();
    const ve = h.ve;
    const d = deferred();
    let callsAtStart = 0;
    h.sb.startImpl = function () { callsAtStart++; return d.promise; };
    ve.localDetect = { 'xtts-v2': { ready: true } };
    ve.onlineDetect = { deepseek: { available: true } };
    ve.localDetectedAt = 111;
    ve.onlineDetectedAt = 222;
    ve.localAvailability = { ready: true };
    ve.perEngineState = { 'xtts-v2': { probing: true }, deepseek: { probing: true } };

    const ret = h.sb.voiceEngineRedetectAll();
    expect(callsAtStart).toBe(1);
    expect(h.sb.startCalls).toBe(1);
    expect(ret).toBe(d.promise);
    expect(ve.localDetect).toEqual({});
    expect(ve.onlineDetect).toEqual({});
    expect(ve.localDetectedAt).toBe(0);
    expect(ve.onlineDetectedAt).toBe(0);
    expect(ve.localAvailability).toBeNull();
    expect(ve.perEngineState['xtts-v2'].probing).toBe(false);
    expect(ve.perEngineState.deepseek.probing).toBe(false);
    expect(ve.modeDetect).toEqual({ mode: 'recomputed', detecting: false });
    expect(h.sb.renderCalls).toBe(1);

    let settled = false;
    ret.then(function () { settled = true; });
    await tick();
    expect(settled).toBe(false);
    d.resolve({ mode: 'done' });
    expect(await ret).toEqual({ mode: 'done' });
    expect(settled).toBe(true);
  });

  test('D-01 动态：initialDetecting 进行中返回原始初始 Promise（同一引用），不重启批次', async function () {
    const h = makeRedetectSandbox();
    const ve = h.ve;
    const init = deferred();
    ve.initialDetecting = true;
    ve.__initialDetectPromise = init.promise;
    ve.localDetect = { keep: true };
    ve.modeDetect = { old: true };

    const ret = h.sb.voiceEngineRedetectAll();
    expect(ret).toBe(init.promise);
    expect(h.sb.startCalls).toBe(0);
    expect(ve.localDetect).toEqual({ keep: true });
    expect(h.sb.renderCalls).toBe(0);

    let settled = false;
    ret.then(function () { settled = true; });
    await tick();
    expect(settled).toBe(false);
    init.resolve({ mode: 'init-done' });
    expect(await ret).toEqual({ mode: 'init-done' });
    expect(settled).toBe(true);
  });

  test('D-01 动态：local/online 检测进行中返回真实等待链，全部完成前不冒充完成', async function () {
    const h = makeRedetectSandbox();
    const ve = h.ve;
    const lp = deferred();
    const op = deferred();
    ve.localDetecting = true;
    ve.__localDetectPromise = lp.promise;
    ve.onlineDetecting = true;
    ve.__onlineDetectChain = op.promise;
    ve.modeDetect = { marker: 'ready' };

    const ret = h.sb.voiceEngineRedetectAll();
    expect(ret).not.toBe(lp.promise);
    expect(ret).not.toBe(op.promise);
    expect(h.sb.startCalls).toBe(0);
    let settled = false;
    ret.then(function () { settled = true; });
    await tick();
    expect(settled).toBe(false);
    lp.resolve({ local: true });
    await tick();
    expect(settled).toBe(false);
    op.resolve({ online: true });
    expect(await ret).toEqual({ marker: 'ready' });
    expect(settled).toBe(true);
  });

  test('D-01 动态：孤儿检测标志不返回 null，修复标志后清空旧检测缓存并走真实重检', async function () {
    const h = makeRedetectSandbox();
    const ve = h.ve;
    const d = deferred();
    h.sb.startImpl = function () { return d.promise; };
    ve.initialDetecting = true;
    ve.localDetecting = true;
    ve.autoDetecting = true;
    ve.onlineDetecting = true;
    ve.onlineRedetectPending = true;
    ve.__initialDetectPromise = null;
    ve.__localDetectPromise = null;
    ve.__onlineDetectChain = null;
    ve.localDetect = { stale: true };
    ve.onlineDetect = { deepseek: { stale: true } };
    ve.localAvailability = { ready: true };
    ve.perEngineState = { 'xtts-v2': { probing: true } };

    const ret = h.sb.voiceEngineRedetectAll();
    expect(ret).toBe(d.promise);
    expect(h.sb.startCalls).toBe(1);
    expect(ve.initialDetecting).toBe(false);
    expect(ve.localDetecting).toBe(false);
    expect(ve.autoDetecting).toBe(false);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineRedetectPending).toBe(false);
    expect(ve.localDetect).toEqual({});
    expect(ve.onlineDetect).toEqual({});
    expect(ve.localAvailability).toBeNull();
    expect(ve.perEngineState['xtts-v2'].probing).toBe(false);
    expect(h.sb.renderCalls).toBe(1);
    d.resolve({ mode: 'redetected' });
    expect(await ret).toEqual({ mode: 'redetected' });
  });

  test('D-01 动态：仅 online 检测进行中同样复用等待链；state.voiceEngine 缺失返回已 resolve 的 Promise', async function () {
    const h = makeRedetectSandbox();
    const ve = h.ve;
    const op = deferred();
    ve.onlineDetecting = true;
    ve.__onlineDetectChain = op.promise;
    ve.modeDetect = { online: true };
    const ret = h.sb.voiceEngineRedetectAll();
    expect(h.sb.startCalls).toBe(0);
    let settled = false;
    ret.then(function () { settled = true; });
    await tick();
    expect(settled).toBe(false);
    op.resolve({});
    expect(await ret).toEqual({ online: true });

    h.state.voiceEngine = null;
    const nullRet = h.sb.voiceEngineRedetectAll();
    expect(nullRet && typeof nullRet.then).toBe('function');
    expect(await nullRet).toBeNull();
  });
});
