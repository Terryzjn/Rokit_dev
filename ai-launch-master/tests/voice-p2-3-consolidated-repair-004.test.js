// P2-3 综合整改 004 专项测试（P0-1 workspaceId、P0-2 replace 快照/崩溃恢复、P0-3 生命周期并发）
//
// 全部离线：真实 SQLite Store + 真实 ai/service + registry + coordinator + 真实在线 TTS 能力目录；
// main.js 保存门禁 / IPC 通过源码切片在 vm sandbox 中执行。不调用真实在线 API / 收费 TTS / 真实凭据。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const catalog = require('../electron/ai/capability-catalog');
const registryMod = require('../electron/ai/registry');
const credentials = require('../electron/voice/credentials');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const { createOnlineVoiceOperationManager } = require('../electron/voice/online-voice-operation.js');
const { createEnv } = require('./helpers/ai-credential-fixture');

const PILOTS = [
  'aliyun-qwen', 'aliyun-cosyvoice', 'openai-gpt', 'google-gemini', 'deepseek',
  'siliconflow', 'volc-doubao', 'minimax-native', 'minimax-native-cn',
  'minimax-native-ws', 'minimax-native-cn-ws'
];

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function deferred() {
  let resolve, reject;
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
  return { promise: promise, resolve: resolve, reject: reject };
}
const tick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };
async function flush(n) { for (let i = 0; i < (n || 5); i++) await tick(); }
async function waitFor(fn, ms) {
  const end = Date.now() + (ms || 4000);
  while (Date.now() < end) {
    let v = null;
    try { v = fn(); } catch (_e) { v = null; }
    if (v) return v;
    await new Promise(function (r) { setTimeout(r, 10); });
  }
  throw new Error('waitFor timeout');
}

const activeEnvs = [];
afterEach(function () {
  while (activeEnvs.length) {
    const env = activeEnvs.pop();
    try { env.cleanup(); } catch (_e) {}
  }
});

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

function createH(opts) {
  opts = opts || {};
  const env = createEnv();
  activeEnvs.push(env);
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir + '/voice',
    credentialStore: credentials.createVoiceCredentialStore({ backend: credentials.createMemoryBackend() })
  });
  const h = {
    env: env, tts: tts, rawState: null, saves: 0, failSave: false, seq: 0
  };
  h.storage = {
    load: function () { return h.rawState ? clone(h.rawState) : null; },
    save: function (obj) {
      if (h.failSave) throw new Error('storage_write_failed');
      h.rawState = clone(obj);
      h.saves++;
    }
  };
  h.build = function () {
    return createOnlineVoiceOperationManager({
      storage: h.storage,
      getRegistry: function () { return env.registry; },
      getService: function () { return env.service; },
      getCapability: function (id) { return catalog.getCapability(id); },
      getProviderInfo: function (pid) { return tts.getProviderCapabilityInfo(pid); },
      now: env.clock.now,
      newId: function (prefix) { h.seq++; return String(prefix || 'id_') + h.seq; }
    });
  };
  h.mgr = h.build();
  h.reload = function () { h.mgr = h.build(); return h.mgr; };
  h.scope = function (pid, ov) { return pilotScope(tts, pid, ov); };
  h.info = function (pid) { return tts.getProviderCapabilityInfo(pid); };
  h.seed = async function (pid, o) {
    o = o || {};
    const scope = o.scope || h.scope(pid);
    const prep = h.mgr.prepare(Object.assign({ providerId: pid, scope: scope }, o.prep || {}));
    if (prep.ok !== true) throw new Error('seed prepare failed: ' + prep.reasonCode);
    const opId = prep.operation.operationId;
    let created = null;
    if (o.create !== false) {
      created = await h.mgr.createCredential({ operationId: opId, newSecret: o.secret || 'sk-R004-SEED-0123456789' });
      if (created.ok !== true) throw new Error('seed create failed: ' + created.reasonCode + ' ' + JSON.stringify(created));
    }
    return { prep: prep, opId: opId, scope: scope, created: created, credentialId: created ? created.credentialId : null };
  };
  h.captureSecretInput = function () {
    const cap = { payloads: [] };
    const orig = env.service.secretInput.bind(env.service);
    env.service.secretInput = async function (input) {
      cap.payloads.push(clone(input));
      return await orig(input);
    };
    return cap;
  };
  if (opts.main) buildMain(h);
  return h;
}

const mainSrcFull = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
function buildMain(h) {
  const start = mainSrcFull.indexOf('var _ONLINE_SAVE_ID_RE');
  const end = mainSrcFull.indexOf("_ipc.handle('voice-engine:list'", start);
  if (start < 0 || end < 0) throw new Error('cannot extract main online gate');
  const gateCode = mainSrcFull.slice(start, end);
  const handlers = {};
  h.saveCalls = [];
  h.saveImpl = null;
  h.mainSvc = {
    getProviderCapabilityInfo: function (pid) { return h.tts.getProviderCapabilityInfo(pid); },
    resolveSaveContext: function (pid, cfg, scope) { return h.tts.resolveSaveContext(pid, cfg, scope); },
    listOnlineEngines: function () { return h.tts.listOnlineEngines(); },
    saveQwen: async function (sp) {
      h.saveCalls.push({ providerId: 'aliyun-qwen', payload: clone(sp) });
      if (h.saveImpl) return await h.saveImpl('aliyun-qwen', sp);
      return { ok: true, providerId: 'aliyun-qwen', config: clone(sp.config || {}), credentialRef: sp.credentialRef ? clone(sp.credentialRef) : null };
    },
    saveProvider: async function (pid, sp) {
      h.saveCalls.push({ providerId: pid, payload: clone(sp) });
      if (h.saveImpl) return await h.saveImpl(pid, sp);
      return { ok: true, providerId: pid, config: clone(sp.config || {}), credentialRef: sp.credentialRef ? clone(sp.credentialRef) : null };
    }
  };
  const testMainWindow = { webContents: {}, isDestroyed: function () { return false; } };
  const sb = {
    console: console,
    crypto: require('crypto'),
    aiCredentialService: { registry: h.env.registry },
    // Repair 009 / N-A：VM 切片夹具提供主进程权威 gate 与可信窗口。
    startupRecoveryGate: 'ready',
    startupRecoveryDegraded: false,
    mainWindow: testMainWindow,
    _ipc: { handle: function (name, fn) { handlers[name] = fn; } },
    _getOnlineTtsService: function () { return h.mainSvc; },
    _getOnlineVoiceOpManager: function () { return h.mgr; },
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
}

function qwenSavePayload(opId, extra) {
  return Object.assign({
    providerId: 'aliyun-qwen',
    operationId: opId,
    config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' },
    scope: { accountType: 'payg' }
  }, extra || {});
}
function deepseekSavePayload(opId, extra) {
  return Object.assign({
    providerId: 'deepseek',
    operationId: opId,
    config: { region: 'global' },
    scope: { accountType: 'payg' }
  }, extra || {});
}

// ===================== P0-1 workspaceId / scope =====================
describe('P0-1 A-05 workspaceId 与 scope 形状（真实 coordinator/registry）', function () {
  test('A 缺失 workspaceId：workspaceRequired pilot 在准备层拒绝且不产生凭据/绑定', function () {
    const h = createH();
    for (const pid of ['aliyun-qwen', 'aliyun-cosyvoice']) {
      const info = h.info(pid);
      const prep = h.mgr.prepare({ providerId: pid, scope: h.scope(pid, { workspaceId: '' }) });
      expect(prep.ok).toBe(false);
      expect(prep.reasonCode).toBe('scope_mismatch');
      expect(prep.scopeDetail && prep.scopeDetail.field).toBe('workspaceId');
      expect(h.env.registry.getBinding(info.consumerId, info.capabilityId)).toBe(null);
    }
    expect(h.env.registry.listCredentials({}).length).toBe(0);
  });

  test('B 有效 workspaceId：qwen 真实创建成功且凭据 scope 持久化 workspaceId', async function () {
    const h = createH();
    const cap = h.captureSecretInput();
    const s = await h.seed('aliyun-qwen');
    expect(s.created.ok).toBe(true);
    expect(s.created.mirrorSucceeded).toBe(true);
    expect(cap.payloads.length).toBe(1);
    expect(cap.payloads[0].scope.workspaceId).toBe('ws-rokit-a');
    const cred = h.env.registry.getCredential(s.credentialId);
    expect(cred.status).toBe('active');
    expect(cred.scope.workspaceId).toBe('ws-rokit-a');
    const info = h.info('aliyun-qwen');
    const b = h.env.registry.getBinding(info.consumerId, info.capabilityId);
    expect(b.credentialRef.credentialId).toBe(s.credentialId);
    const val = h.mgr.validateForSave({ providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope });
    expect(val.ok).toBe(true);
  });

  test('C/D/E 显式 undefined/null/空串：非 workspace pilot 不写入 workspaceId 自有属性且创建成功', async function () {
    const cases = [
      { name: 'undefined', value: undefined },
      { name: 'null', value: null },
      { name: 'empty', value: '' }
    ];
    for (const c of cases) {
      const h = createH();
      const cap = h.captureSecretInput();
      const scope = h.scope('deepseek', { workspaceId: c.value });
      const prep = h.mgr.prepare({ providerId: 'deepseek', scope: scope });
      expect(prep.ok).toBe(true);
      const created = await h.mgr.createCredential({
        operationId: prep.operation.operationId, newSecret: 'sk-R004-DS-' + c.name + '-0123456789'
      });
      expect(created.ok).toBe(true);
      expect(cap.payloads.length).toBe(1);
      const sentScope = cap.payloads[0].scope;
      expect(Object.prototype.hasOwnProperty.call(sentScope, 'workspaceId')).toBe(false);
      for (const k of Object.keys(sentScope)) {
        expect(sentScope[k]).not.toBeUndefined();
        expect(sentScope[k]).not.toBeNull();
      }
      expect(sentScope.accountType).toBe('payg');
      expect(sentScope.region).toBe('global');
      const val = h.mgr.validateForSave({ providerId: 'deepseek', operationId: prep.operation.operationId, scope: scope });
      expect(val.ok).toBe(true);
    }
  });

  test('C/D/E workspaceRequired pilot 对 undefined/null/空串均拒绝', function () {
    const h = createH();
    for (const v of [undefined, null, '']) {
      const prep = h.mgr.prepare({ providerId: 'aliyun-qwen', scope: h.scope('aliyun-qwen', { workspaceId: v }) });
      expect(prep.ok).toBe(false);
      expect(prep.reasonCode).toBe('scope_mismatch');
      expect(prep.scopeDetail.field).toBe('workspaceId');
    }
    expect(h.env.registry.listCredentials({}).length).toBe(0);
  });

  test('F 未知 scope 字段：真实 coordinator 拒绝 invalid_scope，manager 不透传，IPC prepare 拒绝', async function () {
    const h = createH({ main: true });
    // 1) 真实 coordinator.validateScopeShape 经真实 service.secretInput 拒绝未知字段
    const info = h.info('deepseek');
    const direct = await h.env.service.secretInput({
      action: 'create',
      opId: 'op_direct_unknown_field',
      capabilityId: info.capabilityId,
      newSecret: 'sk-R004-UNKNOWN-0123456789',
      issuer: info.issuer,
      productScopeConfirm: [info.apiProduct],
      scope: { accountType: 'payg', region: 'global', bogusField: 'x' },
      label: 'unknown-field'
    });
    expect(direct && direct.ok).not.toBe(true);
    expect(direct.reasonCode || direct.errorCode).toBe('invalid_scope');
    expect(h.env.registry.listCredentials({}).length).toBe(0);

    // 2) manager 不透传未知字段（构造受限 scope 后真实创建成功）
    const cap = h.captureSecretInput();
    const prep = h.mgr.prepare({
      providerId: 'deepseek',
      scope: { accountType: 'payg', region: 'global', bogusField: 'x' }
    });
    expect(prep.ok).toBe(true);
    const created = await h.mgr.createCredential({
      operationId: prep.operation.operationId, newSecret: 'sk-R004-UNKNOWN-0123456789'
    });
    expect(created.ok).toBe(true);
    expect(cap.payloads.length).toBe(1);
    expect(Object.keys(cap.payloads[0].scope).sort()).toEqual(['accountType', 'region']);

    // 3) main IPC credential-prepare 拒绝未知 scope 字段
    const ipc = await h.invoke('voice-online:credential-prepare', {
      providerId: 'deepseek',
      scope: { accountType: 'payg', region: 'global', bogusField: 'x' }
    });
    expect(ipc.ok).toBe(false);
    expect(ipc.reasonCode).toBe('invalid_scope');
    expect(ipc.errorCode).toBe('invalid_scope');
  });

  test.each(PILOTS)('G 11 pilot 真实创建：%s', async function (pid) {
    const h = createH();
    const info = h.info(pid);
    expect(info).toBeTruthy();
    expect(info.kind).toBe('pilot');
    const cap = h.captureSecretInput();
    const scope = h.scope(pid);
    const prep = h.mgr.prepare({ providerId: pid, scope: scope });
    expect(prep.ok).toBe(true);
    expect(prep.operation.providerId).toBe(pid);
    const created = await h.mgr.createCredential({
      operationId: prep.operation.operationId,
      newSecret: 'sk-R004-PILOT-' + pid + '-0123456789'
    });
    expect(created.ok).toBe(true);
    expect(created.mirrorSucceeded).toBe(true);
    expect(created.credentialRef && created.credentialRef.credentialId).toBe(created.credentialId);
    const cred = h.env.registry.getCredential(created.credentialId);
    expect(cred.status).toBe('active');
    const binding = h.env.registry.getBinding(info.consumerId, info.capabilityId);
    expect(binding && binding.credentialRef.credentialId).toBe(created.credentialId);
    const val = h.mgr.validateForSave({ providerId: pid, operationId: prep.operation.operationId, scope: scope });
    expect(val.ok).toBe(true);
    expect(cap.payloads.length).toBe(1);
    if (info.requirements && info.requirements.workspaceRequired === true) {
      expect(cap.payloads[0].scope.workspaceId).toBe('ws-rokit-a');
    } else {
      expect(Object.prototype.hasOwnProperty.call(cap.payloads[0].scope, 'workspaceId')).toBe(false);
    }
  });

  test('G 边界：aliyun-minimax legacy-compat 不被当作 pilot 创建', async function () {
    const h = createH({ main: true });
    const info = h.info('aliyun-minimax');
    expect(info.kind).toBe('legacy-compat');
    const prep = h.mgr.prepare({ providerId: 'aliyun-minimax', scope: h.scope('aliyun-minimax') });
    // prepare 可能成功（capability 存在），但真实 coordinator 拒绝非 pilot 创建
    if (prep.ok === true) {
      const created = await h.mgr.createCredential({
        operationId: prep.operation.operationId, newSecret: 'sk-R004-LEGACY-0123456789'
      });
      expect(created.ok).toBe(false);
      expect(created.reasonCode).toBe('capability_not_pilot');
    }
    expect(h.env.registry.listCredentials({}).length).toBe(0);
    const ipc = await h.invoke('voice-online:credential-prepare', {
      providerId: 'aliyun-minimax', scope: { accountType: 'payg', region: 'cn' }
    });
    expect(ipc.ok).toBe(false);
    expect(ipc.reasonCode).toBe('legacy_compat_unsupported');
  });

  test('H 创建失败无孤立凭据/绑定：弱密钥与服务失败均不留下凭据或绑定', async function () {
    const h = createH();
    const info = h.info('deepseek');
    const prep = h.mgr.prepare({ providerId: 'deepseek', scope: h.scope('deepseek') });
    expect(prep.ok).toBe(true);
    const weak = await h.mgr.createCredential({ operationId: prep.operation.operationId, newSecret: 'sk-R004 bad whitespace' });
    expect(weak.ok).toBe(false);
    expect(weak.reasonCode).toBe('secret_contains_whitespace');
    expect(h.env.registry.listCredentials({}).length).toBe(0);
    expect(h.env.registry.listBindings({}).length).toBe(0);
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId)).toBe(null);

    const prep2 = h.mgr.prepare({ providerId: 'openai-gpt', scope: h.scope('openai-gpt') });
    expect(prep2.ok).toBe(true);
    const origSecret = h.env.service.secretInput.bind(h.env.service);
    h.env.service.secretInput = async function () { return { ok: false, reasonCode: 'secret_invalid' }; };
    const failed = await h.mgr.createCredential({
      operationId: prep2.operation.operationId, newSecret: 'sk-R004-FAIL-0123456789'
    });
    expect(failed.ok).toBe(false);
    expect(failed.reasonCode).toBe('secret_invalid');
    h.env.service.secretInput = origSecret;
    expect(h.env.registry.listCredentials({}).length).toBe(0);
    expect(h.env.registry.listBindings({}).length).toBe(0);
  });

  test('I 重试收敛：secretInput 首次抛错后无孤立凭据，恢复后同 operation 重试成功且仅 1 个凭据/绑定', async function () {
    const h = createH();
    const info = h.info('deepseek');
    const prep = h.mgr.prepare({ providerId: 'deepseek', scope: h.scope('deepseek') });
    const opId = prep.operation.operationId;
    const origSecret = h.env.service.secretInput.bind(h.env.service);
    let failOnce = true;
    h.env.service.secretInput = async function (input) {
      if (failOnce) { failOnce = false; throw new Error('secret_store_transient'); }
      return await origSecret(input);
    };
    const first = await h.mgr.createCredential({ operationId: opId, newSecret: 'sk-R004-RETRY-0123456789' });
    expect(first.ok).toBe(false);
    expect(first.reasonCode).toBe('create_result_uncertain');
    expect(h.env.registry.listCredentials({}).length).toBe(0);
    expect(h.env.registry.listBindings({}).length).toBe(0);
    const second = await h.mgr.createCredential({ operationId: opId, newSecret: 'sk-R004-RETRY-0123456789' });
    expect(second.ok).toBe(true);
    expect(second.mirrorSucceeded).toBe(true);
    expect(h.env.registry.listCredentials({}).length).toBe(1);
    const binding = h.env.registry.getBinding(info.consumerId, info.capabilityId);
    expect(binding.credentialRef.credentialId).toBe(second.credentialId);
    const val = h.mgr.validateForSave({ providerId: 'deepseek', operationId: opId, scope: h.scope('deepseek') });
    expect(val.ok).toBe(true);
  });
});

// ===================== P0-2 replace 快照与崩溃恢复 =====================
describe('P0-2 A-05 replace 身份解析 / 快照 / 崩溃恢复（真实链路）', function () {
  function denyOldRevoke(h, oldCid) {
    const orig = h.env.service.revoke.bind(h.env.service);
    h.env.service.revoke = async function (input) {
      if (input && input.credentialId === oldCid) return { ok: false, reasonCode: 'revoke_denied' };
      return await orig(input);
    };
    return orig;
  }
  function stripLocalOldIdentity(h, oldOpKey) {
    const rec = h.rawState.operations[oldOpKey];
    delete rec.credentialId;
    delete rec.credentialRef;
    rec.credentialCreated = false;
    return rec;
  }

  test('B1 正常 replace：旧凭据删除/旧操作终止，新凭据 active 且绑定/校验成功，recovery committed', async function () {
    const h = createH();
    const s = await h.seed('aliyun-qwen');
    const oldCid = s.credentialId;
    const info = h.info('aliyun-qwen');
    const r = await h.mgr.replace({
      providerId: 'aliyun-qwen', operationId: s.opId,
      scope: s.scope, newSecret: 'sk-R004-NEW-QWEN-0123456789'
    });
    expect(r.ok).toBe(true);
    expect(r.action).toBe('replaced');
    expect(r.replacedOperationId).toBeTruthy();
    const newCid = r.credentialId;
    expect(newCid).not.toBe(oldCid);
    expect(h.env.registry.getCredential(oldCid).status).toBe('deleted');
    expect(h.env.registry.getCredential(newCid).status).toBe('active');
    const b = h.env.registry.getBinding(info.consumerId, info.capabilityId);
    expect(b.credentialRef.credentialId).toBe(newCid);
    const oldOp = h.mgr.get({ operationId: s.opId }).operation;
    expect(oldOp.state).toBe('terminated');
    const rawNew = h.rawState.operations[r.replacedOperationId];
    expect(rawNew.replaceRecovery.stage).toBe('committed');
    expect(rawNew.replaceRecovery.completed).toBe(true);
    const val = h.mgr.validateForSave({ providerId: 'aliyun-qwen', operationId: r.replacedOperationId, scope: s.scope });
    expect(val.ok).toBe(true);
  });

  test('B2 崩溃恢复（deepseek & qwen）：本地身份字段丢失 + revoke_denied → 回滚新凭据并恢复旧绑定/旧记录可验证', async function () {
    for (const pid of ['deepseek', 'aliyun-qwen']) {
      const h = createH();
      const s = await h.seed(pid);
      const oldCid = s.credentialId;
      const info = h.info(pid);
      stripLocalOldIdentity(h, s.opId);
      h.reload();
      denyOldRevoke(h, oldCid);
      const r = await h.mgr.replace({
        providerId: pid, operationId: s.opId, scope: s.scope,
        newSecret: 'sk-R004-NEW-' + pid + '-0123456789'
      });
      expect(r.ok).toBe(false);
      expect(r.action).toBe('replace_failed');
      expect(r.reasonCode).toBe('revoke_denied');
      expect(r.rollback && r.rollback.ok).toBe(true);
      expect(r.rollback.deleted).toBe(true);
      expect(r.oldRestore && r.oldRestore.ok).toBe(true);
      expect(r.oldRestore.bindingsRestored).toBe(true);
      expect(r.oldRestore.bindingsAttempted).toBe(1);
      expect(r.oldRestore.recordRestored).toBe(true);
      expect(r.oldRestore.bindings[0].by).toBe('service.bind');
      expect(h.env.registry.getCredential(oldCid).status).toBe('active');
      expect(h.env.registry.getCredential(r.rollback.credentialId).status).toBe('deleted');
      expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(oldCid);
      expect(h.env.registry.listBindings({ credentialId: r.rollback.credentialId }).length).toBe(0);
      const oldOp = h.mgr.get({ operationId: s.opId }).operation;
      expect(oldOp.state).not.toBe('terminated');
      expect(oldOp.mirrorState).toBe('succeeded');
      const val = h.mgr.validateForSave({ providerId: pid, operationId: s.opId, scope: s.scope });
      expect(val.ok).toBe(true);
      expect(val.credentialRef.credentialId).toBe(oldCid);
      const rawNew = h.rawState.operations[r.operation.operationId];
      expect(rawNew.replaceRecovery.completed).toBe(true);
      expect(rawNew.replaceRecovery.stage).toBe('restored');
    }
  });

  test('B3 多 consumer 绑定：快照恢复全部旧绑定且不误删其他 consumer', async function () {
    const h = createH();
    const s = await h.seed('deepseek');
    const oldCid = s.credentialId;
    const info = h.info('deepseek');
    h.env.registry.bindConsumer({
      consumerId: 'extra-tts-consumer', capabilityId: info.capabilityId,
      providerId: 'deepseek', credentialId: oldCid, issuer: info.issuer
    });
    denyOldRevoke(h, oldCid);
    const r = await h.mgr.replace({
      providerId: 'deepseek', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-MULTI-0123456789'
    });
    expect(r.ok).toBe(false);
    expect(r.oldRestore.bindingsRestored).toBe(true);
    expect(r.oldRestore.bindings.length).toBe(2);
    expect(r.oldRestore.bindings.every(function (x) { return x.restored === true; })).toBe(true);
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(oldCid);
    expect(h.env.registry.getBinding('extra-tts-consumer', info.capabilityId).credentialRef.credentialId).toBe(oldCid);
    expect(h.env.registry.listBindings({ credentialId: r.rollback.credentialId }).length).toBe(0);
  });

  test('B4 部分失败（新凭据删除失败）→ failed_pending_recovery；重新初始化后 recoverReplace 恢复且幂等', async function () {
    const h = createH();
    const s = await h.seed('deepseek');
    const oldCid = s.credentialId;
    const info = h.info('deepseek');
    denyOldRevoke(h, oldCid);
    const capturedNew = [];
    const origSecret = h.env.service.secretInput.bind(h.env.service);
    h.env.service.secretInput = async function (input) {
      const res = await origSecret(input);
      if (res && res.ok === true) capturedNew.push(res.credentialId);
      return res;
    };
    let deleteFixed = false;
    const origDelete = h.env.service.delete.bind(h.env.service);
    h.env.service.delete = async function (input) {
      if (!deleteFixed && capturedNew.length && input.credentialId === capturedNew[capturedNew.length - 1]) {
        return { ok: false, reasonCode: 'delete_denied' };
      }
      return await origDelete(input);
    };
    const r = await h.mgr.replace({
      providerId: 'deepseek', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-PARTIAL-0123456789'
    });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('replace_rollback_failed');
    expect(r.rollback.ok).toBe(false);
    const newOpId = r.operation.operationId;
    const newCid = capturedNew[capturedNew.length - 1];
    const newRec = h.mgr.get({ operationId: newOpId }).operation;
    expect(newRec.state).toBe('failed_pending_recovery');
    expect(newRec.requiresVerification).toBe(true);
    expect(h.rawState.operations[newOpId].replaceRecovery.stage).toBe('rolling_back_partial');
    const badVal = h.mgr.validateForSave({ providerId: 'deepseek', operationId: newOpId, scope: s.scope });
    expect(badVal.ok).toBe(false);
    // 旧绑定已尽力恢复、旧凭据仍 active
    expect(h.env.registry.getCredential(oldCid).status).toBe('active');
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(oldCid);
    expect(h.env.registry.getCredential(newCid).status).not.toBe('deleted');

    // 进程重新初始化 + 修复删除后恢复（按 oldOperationId 扫描）
    deleteFixed = true;
    h.reload();
    const rec1 = await h.mgr.recoverReplace({ oldOperationId: s.opId });
    expect(rec1.ok).toBe(true);
    expect(rec1.recovered).toBe(true);
    expect(rec1.action).toBe('restored');
    expect(rec1.oldRestore && rec1.oldRestore.ok).toBe(true);
    expect(h.env.registry.getCredential(newCid).status).toBe('deleted');
    expect(h.env.registry.getCredential(oldCid).status).toBe('active');
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(oldCid);
    const val = h.mgr.validateForSave({ providerId: 'deepseek', operationId: s.opId, scope: s.scope });
    expect(val.ok).toBe(true);
    expect(h.rawState.operations[newOpId].replaceRecovery.stage).toBe('restored');
    expect(h.rawState.operations[newOpId].replaceRecovery.completed).toBe(true);

    // 幂等：再次恢复不破坏旧绑定/旧记录
    const rec2 = await h.mgr.recoverReplace({ operationId: newOpId });
    expect(rec2.ok).toBe(true);
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(oldCid);
    expect(h.env.registry.getCredential(oldCid).status).toBe('active');
    expect(h.env.registry.getCredential(newCid).status).toBe('deleted');
    expect(h.mgr.validateForSave({ providerId: 'deepseek', operationId: s.opId, scope: s.scope }).ok).toBe(true);
  });

  test('B5 进程中断（terminating_old 悬挂）→ 重新初始化 recoverReplace 回滚新凭据并恢复旧绑定/旧记录', async function () {
    const h = createH();
    const s = await h.seed('aliyun-qwen');
    const oldCid = s.credentialId;
    const info = h.info('aliyun-qwen');
    const origRevoke = h.env.service.revoke.bind(h.env.service);
    const hang = deferred();
    h.env.service.revoke = async function (input) {
      if (input && input.credentialId === oldCid) return await hang.promise;
      return await origRevoke(input);
    };
    // 不 await：模拟旧进程停在中途
    const pReplace = h.mgr.replace({
      providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-CRASH-0123456789'
    });
    const crashedOp = await waitFor(function () {
      if (!h.rawState || !h.rawState.operations) return null;
      const ids = Object.keys(h.rawState.operations);
      for (const id of ids) {
        const rec = h.rawState.operations[id];
        if (rec && rec.replaceRecovery && rec.replaceRecovery.oldOperationId === s.opId &&
            rec.replaceRecovery.stage === 'terminating_old') return rec;
      }
      return null;
    });
    const newOpId = crashedOp.operationId;
    const newCid = crashedOp.replaceRecovery.newCredentialId;
    expect(newCid).toBeTruthy();
    h.reload();
    const rec = await h.mgr.recoverReplace({ oldOperationId: s.opId });
    expect(rec.ok).toBe(true);
    expect(rec.recovered).toBe(true);
    expect(h.env.registry.getCredential(newCid).status).toBe('deleted');
    expect(h.env.registry.getCredential(oldCid).status).toBe('active');
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(oldCid);
    const val = h.mgr.validateForSave({ providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope });
    expect(val.ok).toBe(true);
    expect(h.rawState.operations[newOpId].replaceRecovery.stage).toBe('restored');
    expect(h.rawState.operations[newOpId].replaceRecovery.rolledBack).toBe(true);
    void pReplace;
  });

  test('B6 负例：Registry 不可用 / getOperation 抛错时 replace 不开始、不创建新操作/凭据/绑定', async function () {
    const h = createH();
    const s = await h.seed('deepseek');
    const oldCid = s.credentialId;
    const info = h.info('deepseek');
    const opsBefore = Object.keys(h.rawState.operations).length;
    const credsBefore = h.env.registry.listCredentials({}).length;

    h.env.registry.available = false;
    const r1 = await h.mgr.replace({
      providerId: 'deepseek', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-NO-REG-0123456789'
    });
    expect(r1.ok).toBe(false);
    expect(r1.reasonCode).toBe('registry_unavailable');
    expect(r1.action).toBe('replace_failed');
    delete h.env.registry.available;
    expect(Object.keys(h.rawState.operations).length).toBe(opsBefore);
    expect(h.env.registry.listCredentials({}).length).toBe(credsBefore);
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(oldCid);

    const origGetOp = h.env.registry.getOperation;
    h.env.registry.getOperation = function () { throw new Error('registry_busy'); };
    const r2 = await h.mgr.replace({
      providerId: 'deepseek', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-NO-REG2-0123456789'
    });
    expect(r2.ok).toBe(false);
    expect(r2.reasonCode).toBe('registry_unavailable');
    expect(r2.action).toBe('replace_failed');
    h.env.registry.getOperation = origGetOp;
    expect(Object.keys(h.rawState.operations).length).toBe(opsBefore);
    expect(h.env.registry.listCredentials({}).length).toBe(credsBefore);
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(oldCid);
  });

  test('B7 旧操作尚未创建凭据：空快照合法路径 replace 成功', async function () {
    const h = createH();
    const s = await h.seed('aliyun-qwen', { create: false });
    const info = h.info('aliyun-qwen');
    const r = await h.mgr.replace({
      providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-EMPTY-0123456789'
    });
    expect(r.ok).toBe(true);
    expect(r.action).toBe('replaced');
    expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('terminated');
    const b = h.env.registry.getBinding(info.consumerId, info.capabilityId);
    expect(b.credentialRef.credentialId).toBe(r.credentialId);
    expect(h.env.registry.getCredential(r.credentialId).status).toBe('active');
    const val = h.mgr.validateForSave({ providerId: 'aliyun-qwen', operationId: r.replacedOperationId, scope: s.scope });
    expect(val.ok).toBe(true);
  });

  test('B8 main IPC voice-online:credential-recover-replace 走通并做参数校验', async function () {
    const h = createH({ main: true });
    const s = await h.seed('deepseek');
    const rr = await h.mgr.replace({
      providerId: 'deepseek', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-IPC-0123456789'
    });
    expect(rr.ok).toBe(true);
    const done = await h.invoke('voice-online:credential-recover-replace', {
      providerId: 'deepseek', operationId: rr.replacedOperationId
    });
    expect(done.ok).toBe(true);
    expect(done.alreadyCompleted).toBe(true);
    expect(h.mgr.get({ operationId: rr.replacedOperationId }).operation.state).not.toBe('terminated');
    const noId = await h.invoke('voice-online:credential-recover-replace', { providerId: 'deepseek' });
    expect(noId.ok).toBe(false);
    expect(noId.reasonCode).toBe('operation_required');
    const bad = await h.invoke('voice-online:credential-recover-replace', { operationId: 'nope_unknown' });
    expect(bad.ok).toBe(false);
    expect(bad.reasonCode).toBe('operation_not_found');
    const invalid = await h.invoke('voice-online:credential-recover-replace', 'bad');
    expect(invalid.ok).toBe(false);
    expect(invalid.reasonCode).toBe('invalid_request');
    const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
    expect(preloadSrc.indexOf('voiceOnlineCredentialRecoverReplace') >= 0).toBe(true);
  });
});

// ===================== P0-3 生命周期并发控制 =====================
describe('P0-3 A-07 统一 operation 级生命周期并发控制（1–17）', function () {
  test('1 save 先，terminate 并发等待：save 完成 config_saved 后 terminate 终止并清理凭据/绑定', async function () {
    const h = createH({ main: true });
    const s = await h.seed('aliyun-qwen');
    const info = h.info('aliyun-qwen');
    const dSave = deferred();
    h.saveImpl = function () { return dSave.promise; };
    const pSave = h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    await flush();
    expect(h.saveCalls.length).toBe(1);
    const pTerm = h.mgr.terminate({ operationId: s.opId });
    await flush();
    expect(h.mgr.get({ operationId: s.opId }).operation.state).not.toBe('terminated');
    dSave.resolve({ ok: true, providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
    const saveRes = await pSave;
    const termRes = await pTerm;
    expect(saveRes.ok).toBe(true);
    expect(termRes.ok).toBe(true);
    expect(termRes.terminated).toBe(true);
    expect(termRes.credentialDeleted).toBe(true);
    const after = h.mgr.get({ operationId: s.opId }).operation;
    expect(after.state).toBe('terminated');
    expect(after.configSaved).not.toBe(true);
    expect(h.env.registry.getCredential(s.credentialId).status).toBe('deleted');
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId)).toBe(null);
  });

  test('2 terminate 先（revoke 挂起），save 等待后 fail-closed（operation_terminated，callSave 不调用）', async function () {
    const h = createH({ main: true });
    const s = await h.seed('aliyun-qwen');
    const origRevoke = h.env.service.revoke.bind(h.env.service);
    const dRevoke = deferred();
    h.env.service.revoke = async function (input) {
      if (input && input.credentialId === s.credentialId) return await dRevoke.promise;
      return await origRevoke(input);
    };
    const pTerm = h.mgr.terminate({ operationId: s.opId });
    await flush(2);
    const pSave = h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    await flush();
    expect(h.saveCalls.length).toBe(0);
    dRevoke.resolve({ ok: true });
    const termRes = await pTerm;
    const saveRes = await pSave;
    expect(termRes.ok).toBe(true);
    expect(termRes.terminated).toBe(true);
    expect(saveRes.ok).toBe(false);
    expect(saveRes.reasonCode).toBe('operation_terminated');
    expect(h.saveCalls.length).toBe(0);
    expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('terminated');
  });

  test('3 save 先 + replace 并发：replace 被拒绝 operation_closed，旧凭据/绑定保持且 config_saved', async function () {
    const h = createH({ main: true });
    const s = await h.seed('aliyun-qwen');
    const info = h.info('aliyun-qwen');
    const dSave = deferred();
    h.saveImpl = function () { return dSave.promise; };
    const pSave = h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    await flush();
    const pReplace = h.mgr.replace({
      providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-CONC-0123456789'
    });
    dSave.resolve({ ok: true, providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
    const saveRes = await pSave;
    const repRes = await pReplace;
    expect(saveRes.ok).toBe(true);
    expect(repRes.ok).toBe(false);
    expect(repRes.reasonCode).toBe('operation_closed');
    expect(h.env.registry.getCredential(s.credentialId).status).toBe('active');
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(s.credentialId);
    const op = h.mgr.get({ operationId: s.opId }).operation;
    expect(op.state).toBe('config_saved');
    expect(op.configSaved).toBe(true);
    expect(h.env.registry.listCredentials({}).length).toBe(1);
  });

  test('4 replace 先（旧 revoke 挂起持锁），save 并发 fail-closed；新凭据/绑定成功且 config 未保存', async function () {
    const h = createH({ main: true });
    const s = await h.seed('aliyun-qwen');
    const oldCid = s.credentialId;
    const info = h.info('aliyun-qwen');
    const origRevoke = h.env.service.revoke.bind(h.env.service);
    const dRevoke = deferred();
    h.env.service.revoke = async function (input) {
      if (input && input.credentialId === oldCid) return await dRevoke.promise;
      return await origRevoke(input);
    };
    const pReplace = h.mgr.replace({
      providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-CONC2-0123456789'
    });
    await waitFor(function () {
      if (!h.rawState || !h.rawState.operations) return false;
      const ids = Object.keys(h.rawState.operations);
      for (const id of ids) {
        const rec = h.rawState.operations[id];
        if (rec && rec.replaceRecovery && rec.replaceRecovery.stage === 'terminating_old') return true;
      }
      return false;
    });
    const pSave = h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    await flush();
    dRevoke.resolve({ ok: true });
    const repRes = await pReplace;
    const saveRes = await pSave;
    expect(repRes.ok).toBe(true);
    expect(repRes.action).toBe('replaced');
    expect(saveRes.ok).toBe(false);
    expect(saveRes.reasonCode).toBe('operation_terminated');
    expect(h.saveCalls.length).toBe(0);
    const newCid = repRes.credentialId;
    expect(h.env.registry.getCredential(newCid).status).toBe('active');
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(newCid);
    const newOp = h.mgr.get({ operationId: repRes.replacedOperationId }).operation;
    expect(newOp.configSaved).not.toBe(true);
    expect(newOp.state).toBe('mirror_succeeded');
  });

  test('5 三路并发 save + terminate + replace：仅 1 次 callSave，最终一致 terminated', async function () {
    const h = createH({ main: true });
    const s = await h.seed('aliyun-qwen');
    const info = h.info('aliyun-qwen');
    const dSave = deferred();
    h.saveImpl = function () { return dSave.promise; };
    const pSave = h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    await flush();
    const pTerm = h.mgr.terminate({ operationId: s.opId });
    const pReplace = h.mgr.replace({
      providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-CONC3-0123456789'
    });
    dSave.resolve({ ok: true, providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
    const saveRes = await pSave;
    const termRes = await pTerm;
    const repRes = await pReplace;
    expect(h.saveCalls.length).toBe(1);
    expect(saveRes.ok).toBe(true);
    expect(termRes.ok).toBe(true);
    expect(termRes.terminated).toBe(true);
    expect(repRes.ok).toBe(false);
    expect(repRes.reasonCode).toBe('operation_closed');
    const op = h.mgr.get({ operationId: s.opId }).operation;
    expect(op.state).toBe('terminated');
    expect(h.env.registry.getCredential(s.credentialId).status).toBe('deleted');
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId)).toBe(null);
    expect(h.env.registry.listCredentials({}).length).toBe(1);
  });

  test('6 三路并发保存：仅 1 次 callSave 成功，其余 operation_closed', async function () {
    const h = createH({ main: true });
    const s = await h.seed('aliyun-qwen');
    const dSave = deferred();
    h.saveImpl = function () { return dSave.promise; };
    const p1 = h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    const p2 = h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    const p3 = h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    await flush();
    expect(h.saveCalls.length).toBe(1);
    dSave.resolve({ ok: true, providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
    const rs = await Promise.all([p1, p2, p3]);
    expect(rs.filter(function (r) { return r.ok === true; }).length).toBe(1);
    expect(rs.filter(function (r) { return r.ok !== true && r.reasonCode === 'operation_closed'; }).length).toBe(2);
    expect(h.saveCalls.length).toBe(1);
    expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('config_saved');
  });

  test('7 不同 operationId 并行：opA terminate 持锁时 opB 正常 validate/save', async function () {
    const h = createH({ main: true });
    const a = await h.seed('aliyun-qwen');
    const b = await h.seed('deepseek');
    const origRevoke = h.env.service.revoke.bind(h.env.service);
    const dRevoke = deferred();
    h.env.service.revoke = async function (input) {
      if (input && input.credentialId === a.credentialId) return await dRevoke.promise;
      return await origRevoke(input);
    };
    const pTermA = h.mgr.terminate({ operationId: a.opId });
    await flush(2);
    const valB = h.mgr.validateForSave({ providerId: 'deepseek', operationId: b.opId, scope: b.scope });
    expect(valB.ok).toBe(true);
    const saveB = await h.invoke('voice-online:provider-save', deepseekSavePayload(b.opId));
    expect(saveB.ok).toBe(true);
    expect(h.mgr.get({ operationId: b.opId }).operation.state).toBe('config_saved');
    expect(h.mgr.get({ operationId: a.opId }).operation.state).not.toBe('config_saved');
    dRevoke.resolve({ ok: true });
    const termA = await pTermA;
    expect(termA.ok).toBe(true);
    expect(termA.terminated).toBe(true);
  });

  test('8 迟到保存：terminate 完成后 save/validate/markConfigSaved 全部拒绝，callSave 0', async function () {
    const h = createH({ main: true });
    const s = await h.seed('aliyun-qwen');
    const term = await h.mgr.terminate({ operationId: s.opId });
    expect(term.ok).toBe(true);
    const saveRes = await h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    expect(saveRes.ok).toBe(false);
    expect(saveRes.reasonCode).toBe('operation_terminated');
    expect(h.saveCalls.length).toBe(0);
    expect(h.mgr.validateForSave({ providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope }).reasonCode).toBe('operation_terminated');
    expect(h.mgr.markConfigSaved({ operationId: s.opId }).reasonCode).toBe('operation_terminated');
    expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('terminated');
  });

  test('9 重试收敛：terminate 首次 revoke_denied 后重试成功；save 首次失败后重试成功', async function () {
    const h = createH({ main: true });
    const s = await h.seed('aliyun-qwen');
    let deny = true;
    const origRevoke = h.env.service.revoke.bind(h.env.service);
    h.env.service.revoke = async function (input) {
      if (deny && input && input.credentialId === s.credentialId) return { ok: false, reasonCode: 'revoke_denied' };
      return await origRevoke(input);
    };
    const t1 = await h.mgr.terminate({ operationId: s.opId });
    expect(t1.ok).toBe(false);
    expect(t1.reasonCode).toBe('revoke_denied');
    expect(h.mgr.get({ operationId: s.opId }).operation.state).not.toBe('terminated');
    deny = false;
    const t2 = await h.mgr.terminate({ operationId: s.opId });
    expect(t2.ok).toBe(true);
    expect(t2.terminated).toBe(true);
    expect(h.env.registry.getCredential(s.credentialId).status).toBe('deleted');

    const d = await h.seed('deepseek');
    let failOnce = true;
    h.saveImpl = function () {
      if (failOnce) { failOnce = false; return { ok: false, errorCode: 'save_rejected' }; }
      return { ok: true, providerId: 'deepseek', config: { region: 'global' } };
    };
    const bad = await h.invoke('voice-online:provider-save', deepseekSavePayload(d.opId));
    expect(bad.ok).toBe(false);
    expect(h.mgr.get({ operationId: d.opId }).operation.state).toBe('failed_pending_recovery');
    const good = await h.invoke('voice-online:provider-save', deepseekSavePayload(d.opId));
    expect(good.ok).toBe(true);
    expect(h.mgr.get({ operationId: d.opId }).operation.state).toBe('config_saved');
  });

  test('10 异常/reject/持久化失败都释放锁且可重试', async function () {
    // 10a revoke 抛错
    {
      const h = createH();
      const s = await h.seed('aliyun-qwen');
      let throwOnce = true;
      const origRevoke = h.env.service.revoke.bind(h.env.service);
      h.env.service.revoke = async function (input) {
        if (throwOnce && input && input.credentialId === s.credentialId) { throwOnce = false; throw new Error('revoke_boom'); }
        return await origRevoke(input);
      };
      const t1 = await h.mgr.terminate({ operationId: s.opId });
      expect(t1.ok).toBe(false);
      expect(t1.reasonCode).toBe('credential_revoke_failed');
      const t2 = await h.mgr.terminate({ operationId: s.opId });
      expect(t2.ok).toBe(true);
      expect(t2.terminated).toBe(true);
    }
    // 10b saveImpl reject
    {
      const h = createH({ main: true });
      const s = await h.seed('aliyun-qwen');
      let rejectOnce = true;
      h.saveImpl = function () {
        if (rejectOnce) { rejectOnce = false; return Promise.reject(new Error('save_boom')); }
        return Promise.resolve({ ok: true, providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
      };
      const r1 = await h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
      expect(r1.ok).toBe(false);
      expect(r1.reasonCode).toBe('save_exception');
      const r2 = await h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
      expect(r2.ok).toBe(true);
      expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('config_saved');
    }
    // 10c 持久化失败
    {
      const h = createH({ main: true });
      const s = await h.seed('aliyun-qwen');
      h.failSave = true;
      const r1 = await h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
      expect(r1.ok).toBe(false);
      expect(r1.reasonCode).toBe('operation_state_persist_failed');
      expect(h.mgr.get({ operationId: s.opId }).operation.state).not.toBe('config_saved');
      h.failSave = false;
      const r2 = await h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
      expect(r2.ok).toBe(true);
      expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('config_saved');
    }
  });

  test('11 直接 manager 调用冲突：terminate 持锁期间写入口拒绝，其他 op 可用，最终终止成功', async function () {
    const h = createH();
    const s = await h.seed('aliyun-qwen');
    const other = await h.seed('deepseek');
    const origRevoke = h.env.service.revoke.bind(h.env.service);
    const dRevoke = deferred();
    h.env.service.revoke = async function (input) {
      if (input && input.credentialId === s.credentialId) return await dRevoke.promise;
      return await origRevoke(input);
    };
    const pTerm = h.mgr.terminate({ operationId: s.opId });
    await flush(2);
    expect(h.mgr.markConfigSaved({ operationId: s.opId }).reasonCode).toBe('operation_state_changed');
    expect(h.mgr.markSaveFailed({ operationId: s.opId }).reasonCode).toBe('operation_state_changed');
    expect(h.mgr.prepare({ providerId: 'aliyun-qwen', scope: s.scope, operationId: s.opId }).reasonCode).toBe('operation_state_changed');
    expect(h.mgr.validateForSave({ providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope }).reasonCode).toBe('operation_state_changed');
    expect(h.mgr.reconcile({ operationId: s.opId }).reasonCode).toBe('operation_state_changed');
    const g = h.mgr.get({ operationId: s.opId });
    expect(g.ok).toBe(true);
    expect(g.operation.state).not.toBe('terminated');
    expect(h.mgr.validateForSave({ providerId: 'deepseek', operationId: other.opId, scope: other.scope }).ok).toBe(true);
    dRevoke.resolve({ ok: true });
    const term = await pTerm;
    expect(term.ok).toBe(true);
    expect(term.terminated).toBe(true);
    expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('terminated');
  });

  test('12 双 manager 共享持久化：陈旧 revision CAS 冲突返回 operation_state_changed，不覆盖较新状态', async function () {
    const h = createH();
    const s = await h.seed('aliyun-qwen');
    const mgrA = h.mgr;
    const mgrB = h.build();
    const gA = mgrA.get({ operationId: s.opId });
    const gB = mgrB.get({ operationId: s.opId });
    expect(gA.ok).toBe(true);
    expect(gB.ok).toBe(true);
    const saved = mgrB.markConfigSaved({ operationId: s.opId });
    expect(saved.ok).toBe(true);
    expect(h.rawState.operations[s.opId].state).toBe('config_saved');
    const revAfterB = h.rawState.operations[s.opId].revision;
    // mgrA 使用陈旧快照执行 terminate，最终提交时必须 CAS 冲突
    const term = await mgrA.terminate({ operationId: s.opId });
    expect(term.ok).toBe(false);
    expect(term.reasonCode).toBe('operation_state_changed');
    expect(term.conflict).toBe(true);
    expect(h.rawState.operations[s.opId].state).toBe('config_saved');
    expect(h.rawState.operations[s.opId].revision).toBe(revAfterB);
  });

  test('13 终态保护：terminate 后 markConfigSaved/markSaveFailed/prepare/replace/create/validate 全部拒绝', async function () {
    const h = createH();
    const s = await h.seed('aliyun-qwen');
    const term = await h.mgr.terminate({ operationId: s.opId });
    expect(term.ok).toBe(true);
    expect(h.mgr.markConfigSaved({ operationId: s.opId }).reasonCode).toBe('operation_terminated');
    expect(h.mgr.markSaveFailed({ operationId: s.opId }).reasonCode).toBe('operation_closed');
    expect(h.mgr.prepare({ providerId: 'aliyun-qwen', scope: s.scope, operationId: s.opId }).reasonCode).toBe('operation_closed');
    expect(h.mgr.replace({ providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-TERM-0123456789' }).then(function (r) {
      return h.mgr.get({ operationId: s.opId }).operation.state;
    })).resolves.toBe('terminated');
    const rep = await h.mgr.replace({ providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-TERM-0123456789' });
    expect(rep.ok).toBe(false);
    expect(rep.reasonCode).toBe('operation_closed');
    const cr = await h.mgr.createCredential({ operationId: s.opId, newSecret: 'sk-R004-TERM-0123456789' });
    expect(cr.ok).toBe(false);
    expect(cr.reasonCode).toBe('operation_closed');
    expect(h.mgr.validateForSave({ providerId: 'aliyun-qwen', operationId: s.opId, scope: s.scope }).reasonCode).toBe('operation_terminated');
    expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('terminated');
    expect(h.env.registry.listCredentials({}).length).toBe(1);
  });

  test('14 replace 回滚恢复不覆盖已成功状态：成功 replace 后 recoverReplace 幂等 alreadyCompleted（含 config_saved）', async function () {
    const h = createH();
    const s = await h.seed('deepseek');
    const rr = await h.mgr.replace({
      providerId: 'deepseek', operationId: s.opId, scope: s.scope, newSecret: 'sk-R004-OKREP-0123456789'
    });
    expect(rr.ok).toBe(true);
    const newOpId = rr.replacedOperationId;
    const savedRes = h.mgr.markConfigSaved({ operationId: newOpId });
    expect(savedRes.ok).toBe(true);
    expect(h.mgr.get({ operationId: newOpId }).operation.state).toBe('config_saved');
    const rec = await h.mgr.recoverReplace({ operationId: newOpId });
    expect(rec.ok).toBe(true);
    expect(rec.alreadyCompleted).toBe(true);
    expect(h.mgr.get({ operationId: newOpId }).operation.state).toBe('config_saved');
    expect(h.env.registry.getCredential(rr.credentialId).status).toBe('active');
    const info = h.info('deepseek');
    expect(h.env.registry.getBinding(info.consumerId, info.capabilityId).credentialRef.credentialId).toBe(rr.credentialId);
  });

  test('15 IPC + service 混合：IPC save 与 IPC terminate 交错仍严格串行且终态一致', async function () {
    const h = createH({ main: true });
    const s = await h.seed('aliyun-qwen');
    const dSave = deferred();
    h.saveImpl = function () { return dSave.promise; };
    const pSave = h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    await flush();
    const pTerm = h.invoke('voice-online:credential-terminate', { providerId: 'aliyun-qwen', operationId: s.opId });
    await flush();
    expect(h.saveCalls.length).toBe(1);
    dSave.resolve({ ok: true, providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
    const saveRes = await pSave;
    const termRes = await pTerm;
    expect(saveRes.ok).toBe(true);
    expect(termRes.ok).toBe(true);
    expect(termRes.terminated).toBe(true);
    const late = await h.invoke('voice-online:qwen-save', qwenSavePayload(s.opId));
    expect(late.ok).toBe(false);
    expect(late.reasonCode).toBe('operation_terminated');
    expect(h.saveCalls.length).toBe(1);
    expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('terminated');
  });

  test('16 多窗口/重复 sender：同 operationId 并发 terminate 幂等只 revoke 一次；并发 save 仅 1 次 callSave', async function () {
    const h = createH({ main: true });
    // 并发 terminate
    {
      const s = await h.seed('aliyun-qwen');
      let revokeCount = 0;
      const origRevoke = h.env.service.revoke.bind(h.env.service);
      const dRevoke = deferred();
      h.env.service.revoke = async function (input) {
        if (input && input.credentialId === s.credentialId) {
          revokeCount++;
          return await dRevoke.promise;
        }
        return await origRevoke(input);
      };
      const p1 = h.invoke('voice-online:credential-terminate', { providerId: 'aliyun-qwen', operationId: s.opId });
      const p2 = h.mgr.terminate({ operationId: s.opId });
      await flush(2);
      expect(revokeCount).toBe(1);
      dRevoke.resolve({ ok: true });
      const rs = await Promise.all([p1, p2]);
      expect(rs[0].ok).toBe(true);
      expect(rs[1].ok).toBe(true);
      expect(rs[1].alreadyTerminated).toBe(true);
      expect(revokeCount).toBe(1);
      expect(h.env.registry.getCredential(s.credentialId).status).toBe('deleted');
    }
    // 并发 save（两个窗口）
    {
      const h2 = createH({ main: true });
      const s2 = await h2.seed('aliyun-qwen');
      const dSave = deferred();
      h2.saveImpl = function () { return dSave.promise; };
      const p1 = h2.invoke('voice-online:qwen-save', qwenSavePayload(s2.opId));
      const p2 = h2.invoke('voice-online:qwen-save', qwenSavePayload(s2.opId));
      await flush();
      expect(h2.saveCalls.length).toBe(1);
      dSave.resolve({ ok: true, providerId: 'aliyun-qwen', config: { region: 'cn-beijing', workspaceId: 'ws-rokit-a' } });
      const rs = await Promise.all([p1, p2]);
      expect(rs.filter(function (r) { return r.ok === true; }).length).toBe(1);
      expect(rs.filter(function (r) { return r.ok !== true && r.reasonCode === 'operation_closed'; }).length).toBe(1);
      expect(h2.saveCalls.length).toBe(1);
    }
  });

  test('17 同操作解绑/删除竞态与锁释放：revoke 期间外部解绑不影响终止收敛；锁释放后同 operationId 迟到 create 被拒绝', async function () {
    const h = createH();
    const s = await h.seed('aliyun-qwen');
    const info = h.info('aliyun-qwen');
    const origRevoke = h.env.service.revoke.bind(h.env.service);
    const dRevoke = deferred();
    h.env.service.revoke = async function (input) {
      if (input && input.credentialId === s.credentialId) return await dRevoke.promise;
      return await origRevoke(input);
    };
    const pTerm = h.mgr.terminate({ operationId: s.opId });
    await flush(2);
    // 外部并发解绑（同 consumer/capability）
    h.env.registry.removeBinding(info.consumerId, info.capabilityId);
    // 同 operationId 迟到 create 必须等待锁并在终止后 fail-closed
    const pLateCreate = h.mgr.createCredential({ operationId: s.opId, newSecret: 'sk-R004-LATE-0123456789' });
    await flush();
    dRevoke.resolve({ ok: true });
    const term = await pTerm;
    const lateCreate = await pLateCreate;
    expect(term.ok).toBe(true);
    expect(term.terminated).toBe(true);
    expect(term.credentialDeleted).toBe(true);
    expect(lateCreate.ok).toBe(false);
    expect(lateCreate.reasonCode).toBe('operation_closed');
    expect(h.env.registry.getCredential(s.credentialId).status).toBe('deleted');
    expect(h.env.registry.listBindings({ credentialId: s.credentialId }).length).toBe(0);
    expect(h.mgr.get({ operationId: s.opId }).operation.state).toBe('terminated');
    // 锁已释放：新 operationId 可正常创建
    const s2 = await h.seed('deepseek');
    expect(s2.created.ok).toBe(true);
  });
});