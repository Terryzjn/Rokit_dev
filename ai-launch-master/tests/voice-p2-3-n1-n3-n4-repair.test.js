// P2-3 剩余问题修复综合专项（N-3 / N-1 / N-4）
//
// 依据：0038 独立复审（N-3 高危阻断、N-1 中危、N-4 低危）。
// 覆盖：
// - N-3：真实主进程 online-voice-operation 管理器的状态机、持久化恢复、幂等并发、
//        decision_required、Registry/Resolver 保存前校验、终止安全门禁；以及 Renderer
//        权威 IPC 流程（prepare/create/save/refresh/continue/replace/terminate）。
// - N-1：写入/读取/转换/展示/最终 UI 出口脱敏，保留普通文本误报防护。
// - N-4：本地/在线/首次检测的 Promise 收尾、同步/异步异常、孤儿标志修复、旧批次隔离。
// 全部离线 Mock/Fixture/VM 沙箱；不调用真实在线 API、不读取真实凭据、不写 Web Storage。

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createOnlineVoiceOperationManager } = require('../electron/voice/online-voice-operation.js');

const idxHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scriptBlocks = idxHtml.match(/<script>([\s\S]*?)<\/script>/g) || [];
let scriptSrc = '';
for (const b of scriptBlocks) {
  const inner = b.replace(/<\/?script>/g, '');
  if (inner.length > scriptSrc.length) scriptSrc = inner;
}

function findBalance(src, start) {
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
function extractFn(name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*((?:async[ \\t]+)?function[ \\t]+' + name + '[ \\t]*\\()', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('cannot find function ' + name);
  const startIdx = m.index + m[0].indexOf(m[1]);
  const bs = scriptSrc.indexOf('{', startIdx);
  const be = findBalance(scriptSrc, bs);
  if (be < 0) throw new Error(name + ' unbalanced');
  return scriptSrc.slice(startIdx, be + 1);
}
function extractWindowFn(name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*(window\\.' + name + '[ \\t]*=)', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('cannot find window.' + name);
  const startIdx = m.index + m[0].indexOf('window.' + name);
  const bs = scriptSrc.indexOf('{', startIdx);
  const be = findBalance(scriptSrc, bs);
  if (be < 0) throw new Error('window.' + name + ' unbalanced');
  return scriptSrc.slice(startIdx, be + 1) + ';';
}
function flush(rounds) {
  const n = rounds || 3;
  let p = Promise.resolve();
  for (let i = 0; i < n; i++) p = p.then(function () { return new Promise(function (r) { setTimeout(r, 0); }); });
  return p;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
  return { promise: promise, resolve: resolve, reject: reject };
}
function clone(v) { return JSON.parse(JSON.stringify(v)); }

// ================= N-3 主进程管理器 Harness（真实生产模块） =================

const BASE_PROVIDERS = {
  deepseek: {
    providerId: 'deepseek', capabilityId: 'tts:deepseek', consumerId: 'voice-consumer',
    issuer: 'deepseek', apiProduct: 'deepseek-tts', authScheme: 'bearer',
    endpointProfile: { id: 'ep-deepseek', host: 'api.deepseek.com' }, label: 'DeepSeek'
  },
  'aliyun-qwen': {
    providerId: 'aliyun-qwen', capabilityId: 'tts:qwen', consumerId: 'voice-consumer',
    issuer: 'aliyun', apiProduct: 'qwen-tts', authScheme: 'bearer',
    endpointProfile: { id: 'ep-qwen', host: 'dashscope.aliyuncs.com' }, label: 'Qwen'
  },
  'aliyun-minimax': {
    providerId: 'aliyun-minimax', capabilityId: 'tts:minimax', consumerId: 'voice-consumer',
    issuer: 'minimax', apiProduct: 'minimax-tts', authScheme: 'bearer',
    endpointProfile: { id: 'ep-minimax', host: 'api.minimax.chat' }, label: 'MiniMax'
  }
};
const BASE_CAPS = {};
Object.keys(BASE_PROVIDERS).forEach(function (pid) {
  const p = BASE_PROVIDERS[pid];
  BASE_CAPS[p.capabilityId] = {
    capabilityId: p.capabilityId, providerId: p.providerId, consumerId: p.consumerId,
    issuer: p.issuer, apiProduct: p.apiProduct, authScheme: p.authScheme,
    endpointProfile: p.endpointProfile
  };
});

function makeOpHarness(opts) {
  opts = opts || {};
  const h = {
    providers: clone(BASE_PROVIDERS),
    caps: clone(BASE_CAPS),
    registry: { operations: {}, credentials: {}, bindings: {} },
    storage: { raw: opts.raw ? clone(opts.raw) : null, saves: 0, failSave: false },
    calls: [],
    statusCalls: [],
    revokeCalls: [],
    deleteCalls: [],
    seq: 0,
    credSeq: 0,
    tick: 0,
    revokeFail: false,
    deleteFail: false,
    blocking: false,
    consumerStatusResult: null,
    secretInputImpl: null,
    pendingService: []
  };
  h.defaultSecret = function (payload, opt) {
    const credId = 'cred_' + (++h.credSeq);
    const issuer = payload.issuer || 'deepseek';
    const cred = { credentialId: credId, issuer: issuer, status: 'active' };
    h.registry.credentials[credId] = cred;
    h.registry.operations[payload.opId] = {
      opId: payload.opId, credentialId: credId,
      operationSnapshot: { credentialId: credId }
    };
    const cap = h.caps[payload.capabilityId] || {};
    const consumerId = cap.consumerId || 'voice-consumer';
    if (!(opt && opt.noBinding)) {
      h.registry.bindings[consumerId + '|' + payload.capabilityId] = {
        credentialRef: { credentialId: credId, issuer: issuer }
      };
    }
    return {
      ok: true, credentialId: credId,
      credentialRef: { credentialId: credId, issuer: issuer },
      issuer: issuer, credential: { issuer: issuer },
      capabilityId: payload.capabilityId
    };
  };
  h.service = {
    secretInput: function (payload) {
      h.calls.push(clone(payload));
      const impl = h.secretInputImpl || h.defaultSecret;
      return impl(clone(payload));
    },
    consumerStatus: function (input, context) {
      h.statusCalls.push({ input: clone(input), context: clone(context) });
      if (h.consumerStatusResult) return clone(h.consumerStatusResult);
      if (h.blocking) return { ok: true, blocking: true, reasonCode: 'pending_match_conflict' };
      return { ok: true, blocking: false };
    },
    revoke: function (input) {
      h.revokeCalls.push(clone(input));
      if (h.revokeFail) return Promise.resolve({ ok: false, reasonCode: 'revoke_denied' });
      const c = h.registry.credentials[input.credentialId];
      if (c) c.status = 'revoked';
      return Promise.resolve({ ok: true });
    },
    delete: function (input) {
      h.deleteCalls.push(clone(input));
      if (h.deleteFail) return Promise.resolve({ ok: false, reasonCode: 'delete_denied' });
      delete h.registry.credentials[input.credentialId];
      Object.keys(h.registry.operations).forEach(function (k) {
        if (h.registry.operations[k].credentialId === input.credentialId) delete h.registry.operations[k];
      });
      Object.keys(h.registry.bindings).forEach(function (k) {
        const b = h.registry.bindings[k];
        if (b && b.credentialRef && b.credentialRef.credentialId === input.credentialId) delete h.registry.bindings[k];
      });
      return Promise.resolve({ ok: true });
    }
  };
  h.registry.getOperation = function (opId) { return h.registry.operations[opId] || null; };
  h.registry.getCredential = function (cid) { return h.registry.credentials[cid] || null; };
  h.registry.getBinding = function (consumerId, capabilityId) { return h.registry.bindings[consumerId + '|' + capabilityId] || null; };
  h.buildManager = function () {
    h.m = createOnlineVoiceOperationManager({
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
      getCapability: function (id) { return h.caps[id] || null; },
      getProviderInfo: function (pid) { return h.providers[pid] || null; },
      now: function () { h.tick++; return 1700000000000 + h.tick * 1000; },
      newId: function (prefix) { h.seq++; return String(prefix || 'id_') + h.seq; }
    });
    return h.m;
  };
  h.reload = function () { return h.buildManager(); };
  h.seedCreated = async function (o) {
    o = o || {};
    const prep = h.m.prepare({
      providerId: o.providerId || 'deepseek',
      scope: o.scope || { accountType: 'payg' },
      operationId: o.operationId,
      label: o.label
    });
    if (!prep.ok) throw new Error('seed prepare failed: ' + prep.reasonCode);
    const created = await h.m.createCredential({
      operationId: prep.operation.operationId,
      newSecret: o.secret || 'sk-HARNESS-SECRET-123456'
    });
    if (!created.ok) throw new Error('seed create failed: ' + created.reasonCode);
    return { prep: prep, created: created, operationId: prep.operation.operationId };
  };
  h.buildManager();
  return h;
}

describe('P2-3 N-3 主进程操作状态机与恢复安全门禁（真实管理器）', function () {
  const SECRET = 'sk-N3-MAIN-SECRET-1234567890';

  test('N3-01 全成功路径：创建成功→镜像成功→校验→保存成功，重试不重复创建且持久化无密钥', async function () {
    const h = makeOpHarness();
    const prep = h.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' }, label: 'DeepSeek 独立语音凭据' });
    expect(prep.ok).toBe(true);
    expect(prep.action).toBe('created_operation');
    expect(prep.operation.state).toBe('not_created');
    expect(prep.operation.operationId).toBeTruthy();
    const opId = prep.operation.operationId;

    const created = await h.m.createCredential({ operationId: opId, newSecret: SECRET });
    expect(created.ok).toBe(true);
    expect(created.mirrorSucceeded).toBe(true);
    expect(created.credentialRef).toMatchObject({ credentialId: 'cred_1', issuer: 'deepseek' });
    expect(created.operation.state).toBe('mirror_succeeded');
    expect(h.calls.length).toBe(1);
    expect(h.calls[0].newSecret).toBe(SECRET);
    expect(h.calls[0].opId).toBe(prep.operation.opId);
    expect(h.calls[0].action).toBe('create');

    const again = await h.m.createCredential({ operationId: opId, newSecret: 'sk-NEW-OTHER-1234567890' });
    expect(again.ok).toBe(true);
    expect(again.deduplicated).toBe(true);
    expect(again.credentialRef).toMatchObject({ credentialId: 'cred_1' });
    expect(h.calls.length).toBe(1);

    const val = h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } });
    expect(val.ok).toBe(true);
    expect(val.credentialRef).toMatchObject({ credentialId: 'cred_1', issuer: 'deepseek' });
    expect(h.statusCalls.length).toBe(1);
    expect(h.statusCalls[0].input.credentialRef.credentialId).toBe('cred_1');

    const saved = h.m.markConfigSaved({ operationId: opId });
    expect(saved.ok).toBe(true);
    expect(saved.operation.state).toBe('config_saved');
    expect(saved.operation.configSaved).toBe(true);
    expect(saved.operation.requiresVerification).toBe(false);
    expect(h.m.list({ providerId: 'deepseek', activeOnly: true }).operations.length).toBe(0);

    const closed = await h.m.createCredential({ operationId: opId, newSecret: 'sk-CLOSED-1234567890' });
    expect(closed.ok).toBe(false);
    expect(closed.reasonCode).toBe('operation_closed');
    expect(h.calls.length).toBe(1);

    expect(JSON.stringify(h.storage.raw)).not.toContain(SECRET);
    expect(JSON.stringify(h.m.list({}).operations)).not.toContain(SECRET);
  });

  test('N3-02 创建成功但配置保存失败：标记待恢复，刷新后仍可识别并按既有引用重存', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated({ secret: SECRET });
    const opId = seeded.operationId;
    expect(h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } }).ok).toBe(true);

    const failed = h.m.markSaveFailed({ operationId: opId, errorCode: 'config_save_failed' });
    expect(failed.ok).toBe(true);
    expect(failed.operation.state).toBe('failed_pending_recovery');
    expect(failed.operation.saveFailed).toBe(true);
    expect(failed.operation.configSaved).toBe(false);
    expect(failed.operation.requiresVerification).toBe(true);
    expect(failed.operation.credentialRef.credentialId).toBe('cred_1');
    const opKey = seeded.prep.operation.opId;

    // 模拟刷新/重启：丢弃内存状态，用同一持久化存储重建管理器。
    h.reload();
    const got = h.m.get({ operationId: opId });
    expect(got.ok).toBe(true);
    expect(got.operation.state).toBe('failed_pending_recovery');
    expect(got.operation.credentialRef).toMatchObject({ credentialId: 'cred_1' });
    expect(got.operation.opId).toBe(opKey);
    const active = h.m.list({ providerId: 'deepseek', activeOnly: true });
    expect(active.operations.length).toBe(1);
    expect(active.operations[0].operationId).toBe(opId);

    const prep = h.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' } });
    expect(prep.ok).toBe(true);
    expect(prep.action).toBe('resume');
    expect(prep.operation.operationId).toBe(opId);
    expect(prep.requiresCreate).toBe(false);
    expect(h.calls.length).toBe(1);

    expect(h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } }).ok).toBe(true);
    const saved = h.m.markConfigSaved({ operationId: opId });
    expect(saved.ok).toBe(true);
    expect(saved.operation.state).toBe('config_saved');
    expect(h.m.list({ providerId: 'deepseek', activeOnly: true }).operations.length).toBe(0);
    expect(h.calls.length).toBe(1);
  });

  test('N3-03 向导 reset 后恢复：按 operationId 继续原操作，不新建操作也不重复创建凭据', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated();
    const opId = seeded.operationId;
    h.m.markSaveFailed({ operationId: opId, errorCode: 'config_save_failed' });
    const persistedBefore = JSON.stringify(h.storage.raw);
    h.reload();

    const list = h.m.list({ providerId: 'deepseek' }).operations;
    expect(list.length).toBe(1);
    const prep = h.m.prepare({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } });
    expect(prep.ok).toBe(true);
    expect(prep.action).toBe('resume');
    expect(prep.operation.operationId).toBe(opId);
    expect(prep.requiresCreate).toBe(false);
    expect(h.calls.length).toBe(1);
    expect(h.m.list({}).operations.length).toBe(1);
    expect(JSON.parse(persistedBefore).operations[opId].credentialRef.credentialId).toBe('cred_1');
    expect(h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } }).ok).toBe(true);
    expect(h.m.markConfigSaved({ operationId: opId }).ok).toBe(true);
    expect(h.m.list({ providerId: 'deepseek', activeOnly: true }).operations.length).toBe(0);
  });

  test('N3-04 Provider 切换：不同 Provider 独立操作，不静默沿用旧 Provider 引用或身份', async function () {
    const h = makeOpHarness();
    const ds = await h.seedCreated({ providerId: 'deepseek' });
    expect(h.calls.length).toBe(1);

    const qwenPrep = h.m.prepare({ providerId: 'aliyun-qwen', scope: { accountType: 'payg' } });
    expect(qwenPrep.ok).toBe(true);
    expect(qwenPrep.action).toBe('created_operation');
    expect(qwenPrep.operation.operationId).not.toBe(ds.operationId);
    expect(qwenPrep.operation.providerId).toBe('aliyun-qwen');
    expect(qwenPrep.operation.credentialRef).toBeNull();
    expect(h.calls.length).toBe(1);

    const cross = h.m.prepare({ providerId: 'aliyun-qwen', operationId: ds.operationId, scope: { accountType: 'payg' } });
    expect(cross.ok).toBe(false);
    expect(cross.reasonCode).toBe('operation_provider_mismatch');
    expect(cross.operation.operationId).toBe(ds.operationId);

    const active = h.m.list({ activeOnly: true }).operations;
    expect(active.length).toBe(2);
    const dsRec = active.filter(function (x) { return x.operationId === ds.operationId; })[0];
    expect(dsRec.credentialRef).toMatchObject({ credentialId: 'cred_1', issuer: 'deepseek' });

    const qwenCreated = await h.m.createCredential({ operationId: qwenPrep.operation.operationId, newSecret: 'sk-QWEN-SECRET-1234567890' });
    expect(qwenCreated.ok).toBe(true);
    expect(qwenCreated.credentialRef.issuer).toBe('aliyun');
    expect(h.calls.length).toBe(2);
    expect(h.registry.credentials.cred_1.status).toBe('active');
    expect(h.m.get({ operationId: ds.operationId }).operation.credentialRef.credentialId).toBe('cred_1');
  });

  test('N3-05 Capability 变化：返回显式决策且保存校验拒绝，不擅自创建第二份凭据', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated();
    const opId = seeded.operationId;
    h.providers.deepseek.capabilityId = 'tts:deepseek_v2';
    h.caps['tts:deepseek_v2'] = Object.assign({}, h.caps['tts:deepseek'], { capabilityId: 'tts:deepseek_v2' });

    const prep = h.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' } });
    expect(prep.ok).toBe(true);
    expect(prep.action).toBe('decision_required');
    expect(prep.reasonCode).toBe('operation_changed_requires_decision');
    expect(prep.changes).toContain('capabilityId');
    expect(prep.allowedDecisions).toEqual(['continue', 'replace', 'terminate']);
    expect(prep.operation.operationId).toBe(opId);
    expect(h.calls.length).toBe(1);

    const val = h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } });
    expect(val.ok).toBe(false);
    expect(val.reasonCode).toBe('operation_capability_mismatch');
    expect(h.calls.length).toBe(1);
    expect(Object.keys(h.registry.credentials).length).toBe(1);

    const rep = await h.m.replace({
      providerId: 'deepseek', operationId: opId, capabilityId: 'tts:deepseek_v2',
      scope: { accountType: 'payg' }, newSecret: 'sk-CAP-REPLACE-1234567890'
    });
    expect(rep.ok).toBe(true);
    expect(rep.action).toBe('replaced');
    expect(rep.operation.operationId).not.toBe(opId);
    expect(rep.operation.capabilityId).toBe('tts:deepseek_v2');
    expect(h.calls.length).toBe(2);
    expect(h.calls[1].capabilityId).toBe('tts:deepseek_v2');
    expect(h.m.get({ operationId: opId }).operation.state).toBe('terminated');
    expect(Object.keys(h.registry.credentials).length).toBe(1);
    expect(rep.credentialRef.credentialId).not.toBe('cred_1');
  });

  test('N3-06 新密钥变化：不得静默复用旧引用，必须显式决策；替换先安全终止旧凭据', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated();
    const opId = seeded.operationId;

    const prep = h.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' }, hasNewSecret: true });
    expect(prep.ok).toBe(true);
    expect(prep.action).toBe('decision_required');
    expect(prep.reasonCode).toBe('new_secret_requires_decision');
    expect(prep.allowedDecisions).toEqual(['continue', 'replace', 'terminate']);
    expect(prep.operation.operationId).toBe(opId);
    expect(h.calls.length).toBe(1);
    expect(Object.keys(h.registry.credentials).length).toBe(1);

    const rep = await h.m.replace({
      providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' },
      newSecret: 'sk-REPLACE-NEW-1234567890'
    });
    expect(rep.ok).toBe(true);
    expect(rep.action).toBe('replaced');
    expect(h.calls.length).toBe(2);
    expect(h.calls[1].newSecret).toBe('sk-REPLACE-NEW-1234567890');
    expect(h.revokeCalls.length).toBe(1);
    expect(h.deleteCalls.length).toBe(1);
    expect(h.revokeCalls[0].credentialId).toBe('cred_1');
    expect(h.deleteCalls[0].credentialId).toBe('cred_1');
    expect(h.m.get({ operationId: opId }).operation.state).toBe('terminated');
    expect(Object.keys(h.registry.credentials)).toEqual(['cred_2']);
    expect(rep.credentialRef.credentialId).toBe('cred_2');
  });

  test('N3-07 创建响应丢失：Registry 已有凭据时对账恢复；真正不确定时进入待核验', async function () {
    // 情况 A：凭据已在 Registry 落库，但响应丢失/抛错 → 自动对账恢复，不重复 create。
    const h = makeOpHarness();
    h.secretInputImpl = function (payload) {
      h.defaultSecret(payload);
      return Promise.reject(new Error('ipc channel closed after create'));
    };
    const prep = h.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' } });
    const opId = prep.operation.operationId;
    const res = await h.m.createCredential({ operationId: opId, newSecret: SECRET });
    expect(res.ok).toBe(true);
    expect(res.recovered).toBe(true);
    expect(res.credentialRef).toMatchObject({ credentialId: 'cred_1', issuer: 'deepseek' });
    expect(h.calls.length).toBe(1);
    expect(h.m.get({ operationId: opId }).operation).toMatchObject({
      state: 'mirror_succeeded', credentialCreated: true, mirrorState: 'succeeded'
    });
    expect(JSON.stringify(h.storage.raw)).not.toContain(SECRET);

    // 情况 B：响应丢失且 Registry 尚无记录 → 待核验；随后 Registry 出现时重试仅对账、不二次 create。
    const h2 = makeOpHarness();
    h2.secretInputImpl = function () { return Promise.reject(new Error('network timeout')); };
    const prep2 = h2.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' } });
    const opId2 = prep2.operation.operationId;
    const uncertain = await h2.m.createCredential({ operationId: opId2, newSecret: SECRET });
    expect(uncertain.ok).toBe(false);
    expect(uncertain.reasonCode).toBe('create_result_uncertain');
    expect(uncertain.pending).toBe(true);
    expect(uncertain.requiresVerification).toBe(true);
    expect(uncertain.operation.state).toBe('failed_pending_recovery');
    expect(h2.calls.length).toBe(1);
    expect(h2.registry.operations[prep2.operation.opId]).toBeUndefined();

    // 模拟下一次对账确认 Registry 已存在该操作凭据（不经过 service.secretInput）。
    h2.defaultSecret({
      opId: prep2.operation.opId, capabilityId: prep2.operation.capabilityId, issuer: prep2.operation.issuer
    });
    const recovered = await h2.m.createCredential({ operationId: opId2, newSecret: SECRET });
    expect(recovered.ok).toBe(true);
    expect(recovered.deduplicated).toBe(true);
    expect(recovered.recovered).toBe(true);
    expect(recovered.credentialRef).toMatchObject({ credentialId: 'cred_1' });
    expect(h2.calls.length).toBe(1);
    expect(h2.m.get({ operationId: opId2 }).operation.state).toBe('mirror_succeeded');
  });

  test('N3-08 创建成功但镜像失败：保留非敏感引用并阻断保存；镜像修复后对账通过且不重复创建', async function () {
    const h = makeOpHarness();
    h.secretInputImpl = function (payload) {
      const r = h.defaultSecret(payload, { noBinding: true });
      return Promise.resolve({
        ok: false, credentialId: r.credentialId, bindingCommitted: true,
        reasonCode: 'credential_ref_mirror_failed', mirrorReason: 'hook timeout'
      });
    };
    const prep = h.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' } });
    const opId = prep.operation.operationId;
    const res = await h.m.createCredential({ operationId: opId, newSecret: SECRET });
    expect(res.ok).toBe(false);
    expect(res.mirrorFailed).toBe(true);
    expect(res.reasonCode).toBe('credential_ref_mirror_failed');
    expect(res.credentialRef).toMatchObject({ credentialId: 'cred_1' });
    expect(res.operation.state).toBe('created');
    expect(res.operation.mirrorState).toBe('failed');
    expect(res.operation.requiresVerification).toBe(true);
    expect(h.calls.length).toBe(1);

    const valBlocked = h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } });
    expect(valBlocked.ok).toBe(false);
    expect(valBlocked.reasonCode).toBe('credential_ref_mirror_incomplete');

    const retry = await h.m.createCredential({ operationId: opId, newSecret: 'sk-RETRY-MIRROR-1234567890' });
    expect(retry.ok).toBe(true);
    expect(retry.deduplicated).toBe(true);
    expect(retry.alreadyProcessed).toBe(true);
    expect(retry.mirrorSucceeded).toBe(false);
    expect(h.calls.length).toBe(1);

    // 模拟绑定镜像恢复。
    h.registry.bindings['voice-consumer|tts:deepseek'] = {
      credentialRef: { credentialId: 'cred_1', issuer: 'deepseek' }
    };
    const rec = h.m.reconcile({ operationId: opId });
    expect(rec.ok).toBe(true);
    expect(rec.mirrorSucceeded).toBe(true);
    expect(rec.requiresVerification).toBe(false);
    expect(rec.operation.state).toBe('mirror_succeeded');
    expect(h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } }).ok).toBe(true);
    expect(h.calls.length).toBe(1);
  });

  test('N3-09 连续重试：保存失败后多次/并发重试均按同一凭据引用对账，不重复创建', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated({ secret: SECRET });
    const opId = seeded.operationId;
    h.m.markSaveFailed({ operationId: opId, errorCode: 'config_save_failed' });

    for (let i = 0; i < 5; i++) {
      const r = await h.m.createCredential({ operationId: opId, newSecret: SECRET });
      expect(r.ok).toBe(true);
      expect(r.deduplicated).toBe(true);
      expect(r.credentialRef.credentialId).toBe('cred_1');
    }
    const many = await Promise.all([
      h.m.createCredential({ operationId: opId, newSecret: SECRET }),
      h.m.createCredential({ operationId: opId, newSecret: SECRET }),
      h.m.createCredential({ operationId: opId, newSecret: SECRET })
    ]);
    many.forEach(function (r) {
      expect(r.ok).toBe(true);
      expect(r.credentialRef.credentialId).toBe('cred_1');
    });
    expect(h.calls.length).toBe(1);
    expect(Object.keys(h.registry.credentials).length).toBe(1);
    expect(h.m.list({}).operations.length).toBe(1);
    expect(h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } }).ok).toBe(true);
  });

  test('N3-10 相同操作身份并发：共享同一 in-flight Promise，只调用一次创建服务', async function () {
    const h = makeOpHarness();
    h.secretInputImpl = function (payload) {
      const d = deferred();
      h.pendingService.push({ payload: payload, d: d });
      return d.promise;
    };
    const prep = h.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' } });
    const opId = prep.operation.operationId;
    const p1 = h.m.createCredential({ operationId: opId, newSecret: SECRET });
    const p2 = h.m.createCredential({ operationId: opId, newSecret: SECRET });
    expect(p2).toBe(p1);
    expect(h.calls.length).toBe(1);
    await flush(1);
    expect(h.m.get({ operationId: opId }).operation.state).toBe('creating');
    const createdResp = h.defaultSecret(h.pendingService[0].payload);
    h.pendingService[0].d.resolve(createdResp);
    const results = await Promise.all([p1, p2]);
    expect(results[0]).toBe(results[1]);
    expect(results[0].ok).toBe(true);
    expect(results[0].credentialRef.credentialId).toBe('cred_1');
    expect(h.calls.length).toBe(1);
    expect(Object.keys(h.registry.credentials).length).toBe(1);
  });

  test('N3-11 不同操作身份资源冲突：旧操作绑定被新操作覆盖时镜像失败待核验，不误判为可保存', async function () {
    // 两个操作身份共享同一权威 Registry / 服务（模拟多窗口或历史遗留操作记录）。
    const hA = makeOpHarness();
    const hB = makeOpHarness();
    hB.registry = hA.registry;
    hB.credSeq = 1;
    hB.seq = 100;
    hB.tick = 100;
    hB.m = hB.buildManager();

    const prep1 = hA.m.prepare({ providerId: 'deepseek', operationId: 'op_resource_A', scope: { accountType: 'payg' } });
    const prep2 = hB.m.prepare({ providerId: 'deepseek', operationId: 'op_resource_B', scope: { accountType: 'payg' } });
    expect(prep1.operation.operationId).toBe('op_resource_A');
    expect(prep2.operation.operationId).toBe('op_resource_B');
    const c1 = await hA.m.createCredential({ operationId: 'op_resource_A', newSecret: 'sk-RES-A-1234567890' });
    const c2 = await hB.m.createCredential({ operationId: 'op_resource_B', newSecret: 'sk-RES-B-1234567890' });
    expect(c1.ok).toBe(true);
    expect(c2.ok).toBe(true);
    expect(c1.credentialRef.credentialId).toBe('cred_1');
    expect(c2.credentialRef.credentialId).toBe('cred_2');
    // 同一 consumer+capability 绑定已被 B 覆盖。
    expect(hA.registry.bindings['voice-consumer|tts:deepseek'].credentialRef.credentialId).toBe('cred_2');

    const recA = hA.m.reconcile({ operationId: 'op_resource_A' });
    expect(recA.ok).toBe(true);
    expect(recA.mirrorSucceeded).toBe(false);
    expect(recA.requiresVerification).toBe(true);
    expect(recA.operation.mirrorState).toBe('failed');
    const valA = hA.m.validateForSave({ providerId: 'deepseek', operationId: 'op_resource_A', scope: { accountType: 'payg' } });
    expect(valA.ok).toBe(false);
    expect(valA.reasonCode).toBe('credential_ref_mirror_incomplete');
    const valB = hB.m.validateForSave({ providerId: 'deepseek', operationId: 'op_resource_B', scope: { accountType: 'payg' } });
    expect(valB.ok).toBe(true);
    expect(hA.calls.length + hB.calls.length).toBe(2);
  });

  test('N3-12 credentialRef 不存在/失效：保存前 fail-closed 拒绝缺引用、无凭据、已撤销凭据', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated();
    const opId = seeded.operationId;

    const missing = h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } });
    // 有 operationId 时默认取 rec.credentialRef，这里显式传 null 模拟缺少引用
    const explicitNull = h.m.validateForSave({ providerId: 'deepseek', operationId: opId, credentialRef: null, scope: { accountType: 'payg' } });
    expect(missing.ok).toBe(true);
    expect(explicitNull.ok).toBe(false);
    expect(explicitNull.reasonCode).toBe('credential_ref_missing');

    const invalid = h.m.validateForSave({ providerId: 'deepseek', operationId: opId, credentialRef: { credentialId: '  ', issuer: 'deepseek' }, scope: { accountType: 'payg' } });
    expect(invalid.ok).toBe(false);
    expect(invalid.reasonCode).toBe('invalid_credential_ref');

    const notFound = h.m.validateForSave({ providerId: 'deepseek', credentialRef: { credentialId: 'cred_missing', issuer: 'deepseek' }, scope: { accountType: 'payg' } });
    expect(notFound.ok).toBe(false);
    expect(notFound.reasonCode).toBe('credential_not_found');

    const mismatchRef = h.m.validateForSave({ providerId: 'deepseek', operationId: opId, credentialRef: { credentialId: 'cred_other', issuer: 'deepseek' }, scope: { accountType: 'payg' } });
    expect(mismatchRef.ok).toBe(false);
    expect(mismatchRef.reasonCode).toBe('credential_ref_mismatch');

    h.registry.credentials.cred_1.status = 'revoked';
    const inactive = h.m.validateForSave({ providerId: 'deepseek', operationId: opId, credentialRef: { credentialId: 'cred_1', issuer: 'deepseek' }, scope: { accountType: 'payg' } });
    expect(inactive.ok).toBe(false);
    expect(inactive.reasonCode).toBe('credential_revoked');

    // 无 operationId 但显式携带失效引用同样被拒绝
    const plainInactive = h.m.validateForSave({ providerId: 'deepseek', credentialRef: { credentialId: 'cred_1', issuer: 'deepseek' }, scope: { accountType: 'payg' } });
    expect(plainInactive.ok).toBe(false);
    expect(plainInactive.reasonCode).toBe('credential_revoked');
  });

  test('N3-13 issuer/Provider/Capability/scope 不匹配：全部拒绝保存；consumerStatus blocking 同 fail-closed', async function () {
    // issuer 不匹配
    let h = makeOpHarness();
    let s = await h.seedCreated();
    h.registry.credentials.cred_1.issuer = 'evil-issuer';
    let r = h.m.validateForSave({ providerId: 'deepseek', operationId: s.operationId, credentialRef: { credentialId: 'cred_1', issuer: 'evil-issuer' }, scope: { accountType: 'payg' } });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('issuer_mismatch');

    // Provider 不匹配
    h = makeOpHarness();
    s = await h.seedCreated();
    r = h.m.validateForSave({ providerId: 'aliyun-qwen', operationId: s.operationId, scope: { accountType: 'payg' } });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('operation_provider_mismatch');

    // Capability 不匹配（providerInfo 指向不同 capability）
    h = makeOpHarness();
    s = await h.seedCreated();
    h.providers.deepseek.capabilityId = 'tts:deepseek_other';
    h.caps['tts:deepseek_other'] = Object.assign({}, h.caps['tts:deepseek'], { capabilityId: 'tts:deepseek_other' });
    r = h.m.validateForSave({ providerId: 'deepseek', operationId: s.operationId, scope: { accountType: 'payg' } });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('operation_capability_mismatch');

    // scope 不匹配（账户类型/区域/工作区）
    h = makeOpHarness();
    s = await h.seedCreated({ scope: { accountType: 'payg', region: 'cn-north', workspaceId: 'ws_1' } });
    r = h.m.validateForSave({ providerId: 'deepseek', operationId: s.operationId, scope: { accountType: 'subscription', region: 'cn-north', workspaceId: 'ws_1' } });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('scope_mismatch');
    expect(r.scopeDetail.field).toBe('accountType');
    r = h.m.validateForSave({ providerId: 'deepseek', operationId: s.operationId, scope: { accountType: 'payg', region: 'eu-west', workspaceId: 'ws_1' } });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('scope_mismatch');
    expect(r.scopeDetail.field).toBe('region');

    // consumerStatus blocking（pending-match 等单一权威阻断）
    h = makeOpHarness();
    s = await h.seedCreated();
    h.blocking = true;
    r = h.m.validateForSave({ providerId: 'deepseek', operationId: s.operationId, scope: { accountType: 'payg' } });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('pending_match_conflict');
    expect(r.blocking).toBe(true);
  });

  test('N3-14 旧操作与其他 Pending 并存：各自独立恢复与终止，互不覆盖', async function () {
    const h = makeOpHarness();
    const oldDs = await h.seedCreated({ providerId: 'deepseek', secret: 'sk-OLD-OP-1234567890' });
    h.m.markSaveFailed({ operationId: oldDs.operationId, errorCode: 'config_save_failed' });
    const qwen = await h.seedCreated({ providerId: 'aliyun-qwen', secret: 'sk-QWEN-OP-1234567890' });
    h.m.markSaveFailed({ operationId: qwen.operationId, errorCode: 'config_save_failed' });
    h.reload();

    const active = h.m.list({ activeOnly: true }).operations;
    expect(active.length).toBe(2);
    const ids = active.map(function (x) { return x.operationId; }).sort();
    expect(ids).toEqual([oldDs.operationId, qwen.operationId].sort());

    const prepDs = h.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' } });
    expect(prepDs.action).toBe('resume');
    expect(prepDs.operation.operationId).toBe(oldDs.operationId);
    const prepQw = h.m.prepare({ providerId: 'aliyun-qwen', scope: { accountType: 'payg' } });
    expect(prepQw.action).toBe('resume');
    expect(prepQw.operation.operationId).toBe(qwen.operationId);
    expect(h.calls.length).toBe(2);

    // 终止其中一个不应影响另一个未完成操作。
    const term = await h.m.terminate({ operationId: oldDs.operationId });
    expect(term.ok).toBe(true);
    expect(term.operation.state).toBe('terminated');
    const activeAfter = h.m.list({ activeOnly: true }).operations;
    expect(activeAfter.length).toBe(1);
    expect(activeAfter[0].operationId).toBe(qwen.operationId);
    expect(activeAfter[0].state).toBe('failed_pending_recovery');
    expect(h.m.validateForSave({ providerId: 'aliyun-qwen', operationId: qwen.operationId, scope: { accountType: 'payg' } }).ok).toBe(true);
  });

  test('N3-15 恢复后清理与终止安全门禁：revoke/delete 任一失败都不清除操作状态，全部成功才终止并清理', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated();
    const opId = seeded.operationId;
    h.m.markSaveFailed({ operationId: opId, errorCode: 'config_save_failed' });

    // revoke 失败：不得标记终止，也不得调用 delete。
    h.revokeFail = true;
    let term = await h.m.terminate({ operationId: opId });
    expect(term.ok).toBe(false);
    expect(term.reasonCode).toBe('revoke_denied');
    expect(h.m.get({ operationId: opId }).operation.state).not.toBe('terminated');
    expect(h.deleteCalls.length).toBe(0);
    expect(h.registry.credentials.cred_1).toBeTruthy();
    expect(h.m.list({ providerId: 'deepseek', activeOnly: true }).operations.length).toBe(1);

    // delete 失败：revoke 已执行，但状态仍不得终止；凭据仍可识别为 revoked。
    h.revokeFail = false;
    h.deleteFail = true;
    term = await h.m.terminate({ operationId: opId });
    expect(term.ok).toBe(false);
    expect(term.reasonCode).toBe('delete_denied');
    expect(h.m.get({ operationId: opId }).operation.state).not.toBe('terminated');
    expect(h.registry.credentials.cred_1.status).toBe('revoked');
    expect(h.m.list({ providerId: 'deepseek', activeOnly: true }).operations.length).toBe(1);

    // 全部成功：先 revoke 后 delete，随后标记 terminated 并清理 active 列表。
    h.deleteFail = false;
    term = await h.m.terminate({ operationId: opId });
    expect(term.ok).toBe(true);
    expect(term.terminated).toBe(true);
    expect(term.credentialDeleted).toBe(true);
    expect(term.operation.state).toBe('terminated');
    expect(h.registry.credentials.cred_1).toBeUndefined();
    expect(h.m.list({ providerId: 'deepseek', activeOnly: true }).operations.length).toBe(0);
    expect(h.m.get({ operationId: opId }).operation.state).toBe('terminated');
    const again = await h.m.terminate({ operationId: opId });
    expect(again.ok).toBe(true);
    expect(again.alreadyTerminated).toBe(true);
  });

  test('N3-16 存储失败/空操作终止路径 fail-closed，不产生假成功状态', async function () {
    const h = makeOpHarness();
    const prep = h.m.prepare({ providerId: 'deepseek', scope: { accountType: 'payg' } });
    expect(prep.ok).toBe(true);
    const opId = prep.operation.operationId;
    // 尚未创建凭据的空白操作：保存校验必须拒绝；终止不触发 revoke/delete。
    const val = h.m.validateForSave({ providerId: 'deepseek', operationId: opId, scope: { accountType: 'payg' } });
    expect(val.ok).toBe(false);
    expect(val.reasonCode).toBe('credential_not_created');
    const termEmpty = await h.m.terminate({ operationId: opId });
    expect(termEmpty.ok).toBe(true);
    expect(termEmpty.credentialDeleted).toBe(false);
    expect(h.revokeCalls.length).toBe(0);
    expect(h.deleteCalls.length).toBe(0);
    expect(h.m.get({ operationId: opId }).operation.state).toBe('terminated');

    // 持久化写入失败：prepare 返回失败，不将未落盘的操作当作可恢复成功。
    h.storage.failSave = true;
    const prepFail = h.m.prepare({ providerId: 'aliyun-qwen', scope: { accountType: 'payg' } });
    expect(prepFail.ok).toBe(false);
    expect(prepFail.reasonCode).toBe('operation_state_persist_failed');
  });
});
// ==== PART2 ====
// ================= N-3 Renderer 权威 IPC 流程 =================

function rendererEngines() {
  return [
    {
      id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE',
      online: true, implemented: true, defaults: {},
      allowedAccountTypes: ['payg', 'subscription'],
      pilotCapabilityId: 'tts:deepseek', apiProduct: 'deepseek-tts', issuer: 'deepseek', authScheme: 'bearer'
    },
    {
      id: 'aliyun-qwen', providerId: 'aliyun-qwen', label: 'Qwen', kind: 'ONLINE_SERVICE',
      online: true, implemented: true, defaults: {},
      allowedAccountTypes: ['payg'],
      pilotCapabilityId: 'tts:qwen', apiProduct: 'qwen-tts', issuer: 'aliyun', authScheme: 'bearer'
    },
    {
      id: 'aliyun-minimax', providerId: 'aliyun-minimax', label: 'MiniMax', kind: 'ONLINE_SERVICE',
      online: true, implemented: true, defaults: {},
      allowedAccountTypes: ['payg'],
      pilotCapabilityId: 'tts:minimax', apiProduct: 'minimax-tts', issuer: 'minimax', authScheme: 'bearer'
    }
  ];
}

const RENDERER_N3_FNS = [
  '_rokitRedactSecretText', '_veOpFieldId', '_veOpEngine', '_veOpReadControl', '_veOpErrorText',
  '_veAllowedAccountTypes', '_veRequiresAccountType', '_veAccountTypeSelection',
  '_veAccountTypeForScope', '_veAccountTypeLabel', '_veMarkOnlineDetectStale',
  '_veOnlinePendingCredentialRefs', '_veNoteCreatedCredentialRef',
  '_vePendingCreatedCredentialRef', '_veClearCreatedCredentialRef',
  '_veOnlineOpsAvailable', '_veOnlinePendingOperations', '_veOnlineOpSafeText',
  '_veOnlineApiKeyEl', '_veStorePendingOperation', '_veClearStoredPendingOperation',
  '_veOnlineOperationStateText', '_veOnlineOpDecisionHtml', '_veRunOnlineCredentialOpSave',
  '_veInvokeProviderSave', '_vePendingRefMismatch', '_veConsumeContinueApproval',
  '_veReadScopeForReuse', '_veOnlineStatusToDetect', '_veModeDetectInfo',
  '_veAvailabilityView', '_veOnlineStatusView'
];
const RENDERER_N3_WIN_FNS = [
  'voiceOnlineGenericSaveConfig', 'voiceOnlineQwenSaveConfig', 'voiceOnlineMinimaxSaveConfig',
  'voiceOnlineOperationRefresh', 'voiceOnlineOperationContinue',
  'voiceOnlineOperationTerminate', 'voiceOnlineOperationReplace'
];

function makeRendererN3Sandbox(h, opts) {
  opts = opts || {};
  const engines = rendererEngines();
  const dom = Object.assign({
    ctrlBox: { innerHTML: '' },
    veOp_deepseek_accountType: { value: 'payg' },
    veOp_deepseek_region: { value: 'global' },
    veOp_deepseek_apiKey: { value: opts.secret || '' },
    veOp_deepseek_SaveBtn: { disabled: false },
    veOp_aliyun_qwen_accountType: { value: 'payg' },
    veQwenApiKey: { value: opts.secret || '' },
    veQwenRegion: { value: 'cn-beijing' },
    veQwenSaveBtn: { disabled: false },
    veOp_aliyun_minimax_accountType: { value: 'payg' },
    veMinimaxApiKey: { value: opts.secret || '' },
    veMinimaxRegion: { value: 'cn-beijing' },
    veMinimaxSaveBtn: { disabled: false }
  }, opts.dom || {});
  const spies = {
    governanceRefresh: [], engineDetect: [], render: 0,
    localStorageWrites: 0, sessionStorageWrites: 0, aiCredRefresh: 0
  };
  const toasts = [];
  const calls = { prepare: [], create: [], save: [], terminate: [], replace: [], list: 0 };
  const state = {
    voiceEngine: {
      kind: 'ONLINE_SERVICE', engineId: '', enginesCache: engines,
      local: { baseUrl: '', perEngine: {} },
      online: { providerId: '', apiKeyPresent: false, providerAccountTypes: {} },
      localDetect: {}, onlineDetect: {}, onlineDetectReq: {}, onlineDetectPending: {},
      onlineDetectedAt: 0, onlineDetecting: false, onlineRedetectPending: false,
      modeDetect: null, reachable: false, tested: false
    }
  };
  function doSave(pid, pl) {
    calls.save.push({ pid: pid, payload: clone(pl) });
    if (h.saveFailOnce) {
      h.saveFailOnce = false;
      h.m.markSaveFailed({ operationId: pl.operationId, errorCode: 'config_save_failed' });
      return { ok: false, reasonCode: 'config_save_failed', error: { message: 'config save failed' } };
    }
    const val = h.m.validateForSave({
      providerId: pid, operationId: pl.operationId,
      credentialRef: pl.credentialRef, scope: pl.scope || { accountType: 'unknown' }
    });
    if (!val.ok) {
      h.m.markSaveFailed({ operationId: pl.operationId, errorCode: val.reasonCode });
      return { ok: false, reasonCode: val.reasonCode, errorCode: val.reasonCode, error: { message: val.reasonCode } };
    }
    h.m.markConfigSaved({ operationId: pl.operationId });
    return { ok: true, credentialRef: val.credentialRef };
  }
  const api = {
    voiceOnlineProviderSave: function (pid, pl) {
      return Promise.resolve().then(function () { return doSave(pid, pl); });
    },
    voiceOnlineQwenSave: function (pl) {
      return Promise.resolve().then(function () { return doSave('aliyun-qwen', pl); });
    },
    voiceOnlineMinimaxSave: function (pl) {
      return Promise.resolve().then(function () { return doSave('aliyun-minimax', pl); });
    },
    voiceOnlineCredentialPrepare: function (payload) {
      calls.prepare.push(clone(payload));
      const pl = clone(payload);
      return h.m.prepare({
        providerId: pl.providerId, capabilityId: pl.capabilityId,
        scope: pl.scope, label: pl.label,
        hasNewSecret: pl.hasNewSecret === true,
        operationId: pl.operationId || ''
      });
    },
    voiceOnlineCredentialCreate: function (payload) {
      calls.create.push({ operationId: payload.operationId, hasSecret: typeof payload.newSecret === 'string' && payload.newSecret.length > 0 });
      const pl = clone(payload);
      if (opts.createImpl) return opts.createImpl(h, pl, api);
      return h.m.createCredential(pl);
    },
    voiceOnlineCredentialTerminate: function (payload) {
      calls.terminate.push(clone(payload));
      return h.m.terminate(clone(payload));
    },
    voiceOnlineCredentialReplace: function (payload) {
      calls.replace.push({ operationId: payload.operationId, hasSecret: typeof payload.newSecret === 'string' && payload.newSecret.length > 0, scope: clone(payload.scope) });
      const pl = clone(payload);
      return h.m.replace(pl);
    },
    voiceOnlineCredentialList: function (payload) {
      calls.list++;
      return Promise.resolve(h.m.list({ providerId: payload && payload.providerId, activeOnly: !!(payload && payload.activeOnly) }));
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
    esc: function (s) { return String(s == null ? '' : s); },
    toast: function (msg, isErr) { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    renderVoiceEngineStep: function () { spies.render++; },
    confirm: function () { return true; },
    aiCredRefresh: function () { spies.aiCredRefresh++; return Promise.resolve(); },
    _veVoiceGovernanceRefresh: function (pid) { spies.governanceRefresh.push(pid); return Promise.resolve(); },
    voiceEngineDetectOnlineEngine: function (pid) { spies.engineDetect.push(pid); return Promise.resolve(); },
    localStorage: { setItem: function () { spies.localStorageWrites++; }, getItem: function () { return null; }, removeItem: function () {} },
    sessionStorage: { setItem: function () { spies.sessionStorageWrites++; }, getItem: function () { return null; }, removeItem: function () {} }
  };
  sb.api = api;
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  for (const n of RENDERER_N3_FNS) code += '\n' + extractFn(n);
  for (const n of RENDERER_N3_WIN_FNS) code += '\n' + extractWindowFn(n);
  vm.runInContext(code, sb);
  return { sb: sb, dom: dom, state: state, ve: state.voiceEngine, toasts: toasts, spies: spies, calls: calls, api: api };
}

describe('P2-3 N-3 Renderer 权威 IPC 流程（真实 Renderer 函数 + 主进程管理器 Mock）', function () {
  const SECRET = 'sk-RENDERER-N3-SECRET-1234567890';

  const PROVIDERS = [
    {
      name: 'Generic', pid: 'deepseek', apiKeyId: 'veOp_deepseek_apiKey', btnId: 'veOp_deepseek_SaveBtn',
      invoke: function (h) { h.sb.window.voiceOnlineGenericSaveConfig('deepseek'); }
    },
    {
      name: 'Qwen', pid: 'aliyun-qwen', apiKeyId: 'veQwenApiKey', btnId: 'veQwenSaveBtn',
      invoke: function (h) { h.sb.window.voiceOnlineQwenSaveConfig(); }
    },
    {
      name: 'MiniMax', pid: 'aliyun-minimax', apiKeyId: 'veMinimaxApiKey', btnId: 'veMinimaxSaveBtn',
      invoke: function (h) { h.sb.window.voiceOnlineMinimaxSaveConfig(); }
    }
  ];

  test('R3-01 三 Provider 全成功：prepare 无密钥→create 一次→携带 credentialRef/scope 保存→无密钥持久化/无 pending', async function () {
    for (const spec of PROVIDERS) {
      const h = makeOpHarness();
      const r = makeRendererN3Sandbox(h, { secret: SECRET });
      spec.invoke(r);
      await flush(4);

      expect(r.calls.prepare.length, spec.name + ' prepare once').toBe(1);
      expect(r.calls.prepare[0].hasNewSecret, spec.name + ' prepare hasNewSecret flag').toBe(true);
      expect(Object.prototype.hasOwnProperty.call(r.calls.prepare[0], 'newSecret'), spec.name + ' prepare no secret').toBe(false);
      expect(JSON.stringify(r.calls.prepare[0]), spec.name + ' prepare payload no secret').not.toContain(SECRET);

      expect(r.calls.create.length, spec.name + ' create once').toBe(1);
      expect(r.calls.create[0].hasSecret, spec.name + ' create had secret').toBe(true);
      expect(h.calls.length, spec.name + ' main service create once').toBe(1);

      expect(r.calls.save.length, spec.name + ' save once').toBe(1);
      const sp = r.calls.save[0].payload;
      expect(sp.operationId, spec.name + ' save operationId').toBeTruthy();
      expect(sp.credentialRef, spec.name + ' save credentialRef').toMatchObject({ credentialId: 'cred_1' });
      expect(sp.scope, spec.name + ' save scope matches prepare').toEqual(r.calls.prepare[0].scope);
      expect(sp.apiKey, spec.name + ' save no apiKey').toBeUndefined();
      expect(JSON.stringify(sp), spec.name + ' save payload no secret').not.toContain(SECRET);

      expect(r.dom[spec.apiKeyId].value, spec.name + ' input cleared').toBe('');
      expect(r.dom[spec.btnId].disabled, spec.name + ' button re-enabled').toBe(false);
      expect(JSON.stringify(r.state), spec.name + ' state no secret').not.toContain(SECRET);
      expect(JSON.stringify(r.toasts), spec.name + ' toast no secret').not.toContain(SECRET);
      expect(r.spies.localStorageWrites + r.spies.sessionStorageWrites, spec.name + ' no web storage').toBe(0);

      const active = h.m.list({ activeOnly: true }).operations;
      expect(active.length, spec.name + ' no active pending').toBe(0);
      expect(h.m.get({ operationId: sp.operationId }).operation.state, spec.name + ' op config_saved').toBe('config_saved');
      const pendingMap = r.ve.online && r.ve.online.pendingOperations;
      expect(!pendingMap || !pendingMap[spec.pid], spec.name + ' renderer pending cleared').toBe(true);
    }
  });

  test('R3-02 保存失败后刷新恢复：主进程持久化识别未完成操作→继续保存不重复 create', async function () {
    const h = makeOpHarness();
    h.saveFailOnce = true;
    const r1 = makeRendererN3Sandbox(h, { secret: SECRET });
    r1.sb.window.voiceOnlineGenericSaveConfig('deepseek');
    await flush(4);

    expect(r1.calls.create.length).toBe(1);
    expect(r1.calls.save.length).toBe(1);
    expect(JSON.stringify(r1.toasts)).toContain('凭据已保存，但在线语音配置保存失败');
    expect(JSON.stringify(r1.toasts)).not.toContain(SECRET);
    const stored = r1.ve.online.pendingOperations.deepseek;
    expect(stored).toMatchObject({ state: 'failed_pending_recovery', credentialId: 'cred_1' });
    expect(stored.operationId).toBeTruthy();
    const opId = stored.operationId;

    // 模拟主进程重启 + Renderer 刷新（新沙箱、内存状态清空）。
    h.reload();
    const r2 = makeRendererN3Sandbox(h, { secret: '' });
    await r2.sb.window.voiceOnlineOperationRefresh('deepseek');
    await flush(2);
    const refreshed = r2.ve.online.pendingOperations.deepseek;
    expect(refreshed, 'refresh 识别未完成操作').toMatchObject({
      operationId: opId, state: 'failed_pending_recovery', credentialId: 'cred_1'
    });

    await r2.sb.window.voiceOnlineOperationContinue('deepseek');
    await flush(5);
    expect(r2.calls.prepare.length).toBe(1);
    expect(r2.calls.prepare[0].hasNewSecret).toBe(false);
    expect(r2.calls.create.length, 'continue 不重复 create').toBe(0);
    expect(h.calls.length, '主进程只创建过一次').toBe(1);
    expect(r2.calls.save.length).toBe(1);
    expect(r2.calls.save[0].payload.credentialRef).toMatchObject({ credentialId: 'cred_1' });
    expect(h.m.get({ operationId: opId }).operation.state).toBe('config_saved');
    expect(r2.ve.online.pendingOperations && r2.ve.online.pendingOperations.deepseek).toBeUndefined();
    expect(JSON.stringify(r2.state)).not.toContain(SECRET);
    expect(JSON.stringify(r2.toasts)).not.toContain(SECRET);
  });

  test('R3-03 新密钥变化：decision_required 不静默沿用/不擅自 create；replace 先安全终止旧凭据再新建并保存', async function () {
    const h = makeOpHarness();
    const scope = { accountType: 'payg', region: 'global' };
    const seeded = await h.seedCreated({ providerId: 'deepseek', scope: scope, secret: SECRET });
    h.m.markSaveFailed({ operationId: seeded.operationId, errorCode: 'config_save_failed' });
    h.reload();

    const r = makeRendererN3Sandbox(h, { secret: '' });
    await r.sb.window.voiceOnlineOperationRefresh('deepseek');
    await flush(2);
    expect(r.ve.online.pendingOperations.deepseek.operationId).toBe(seeded.operationId);

    // 用户输入新密钥后点击保存 → 必须显式决策，不得静默复用或 create。
    const NEW1 = 'sk-RENDERER-NEW1-1234567890';
    r.dom.veOp_deepseek_apiKey.value = NEW1;
    r.sb.window.voiceOnlineGenericSaveConfig('deepseek');
    await flush(4);
    expect(r.calls.prepare.length).toBe(1);
    expect(r.calls.prepare[0].hasNewSecret).toBe(true);
    expect(r.calls.create.length).toBe(0);
    expect(r.calls.save.length).toBe(0);
    expect(h.calls.length).toBe(1);
    expect(r.dom.veOp_deepseek_apiKey.value).toBe('');
    expect(r.ve.online.pendingOperations.deepseek.allowedDecisions).toEqual(['continue', 'replace', 'terminate']);
    const toastText = JSON.stringify(r.toasts);
    expect(toastText).toContain('不会静默复用旧凭据');
    expect(toastText).not.toContain(NEW1);
    expect(toastText).not.toContain(SECRET);
    expect(JSON.stringify(r.state)).not.toContain(NEW1);

    // 用户显式选择用新密钥替换。
    const NEW2 = 'sk-RENDERER-NEW2-0987654321';
    r.dom.veOp_deepseek_apiKey.value = NEW2;
    const rep = await r.sb.window.voiceOnlineOperationReplace('deepseek');
    expect(rep.ok).toBe(true);
    expect(rep.action).toBe('replaced');
    await flush(6);

    expect(r.calls.replace.length).toBe(1);
    expect(r.calls.replace[0].operationId).toBe(seeded.operationId);
    expect(r.calls.replace[0].hasSecret).toBe(true);
    expect(r.calls.replace[0].scope).toEqual(scope);
    expect(r.dom.veOp_deepseek_apiKey.value).toBe('');
    expect(h.revokeCalls.length).toBe(1);
    expect(h.deleteCalls.length).toBe(1);
    expect(h.revokeCalls[0].credentialId).toBe('cred_1');
    expect(h.deleteCalls[0].credentialId).toBe('cred_1');
    expect(h.m.get({ operationId: seeded.operationId }).operation.state).toBe('terminated');
    expect(h.calls.length).toBe(2);
    expect(Object.keys(h.registry.credentials)).toEqual(['cred_2']);
    const newOpId = rep.operation.operationId;
    expect(newOpId).not.toBe(seeded.operationId);
    expect(h.m.get({ operationId: newOpId }).operation.state).toBe('config_saved');
    expect(r.ve.online.pendingOperations && r.ve.online.pendingOperations.deepseek).toBeUndefined();
    expect(JSON.stringify(r.state)).not.toContain(NEW2);
    expect(JSON.stringify(r.toasts)).not.toContain(NEW2);
  });

  test('R3-04 终止安全门禁：revoke/delete 失败不清除本地状态；全部成功才清理并终止', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated({ providerId: 'deepseek', scope: { accountType: 'payg', region: 'global' } });
    h.m.markSaveFailed({ operationId: seeded.operationId, errorCode: 'config_save_failed' });
    h.reload();
    const r = makeRendererN3Sandbox(h, { secret: '' });
    await r.sb.window.voiceOnlineOperationRefresh('deepseek');
    await flush(2);

    h.revokeFail = true;
    const termFail1 = await r.sb.window.voiceOnlineOperationTerminate('deepseek');
    expect(termFail1.ok).toBe(false);
    expect(h.deleteCalls.length).toBe(0);
    expect(r.ve.online.pendingOperations.deepseek).toMatchObject({ operationId: seeded.operationId });
    expect(h.registry.credentials.cred_1).toBeTruthy();
    expect(JSON.stringify(r.toasts)).toContain('未清除本地操作状态');

    h.revokeFail = false;
    h.deleteFail = true;
    const termFail2 = await r.sb.window.voiceOnlineOperationTerminate('deepseek');
    expect(termFail2.ok).toBe(false);
    expect(r.ve.online.pendingOperations.deepseek).toMatchObject({ operationId: seeded.operationId });
    expect(h.registry.credentials.cred_1.status).toBe('revoked');

    h.deleteFail = false;
    const termOk = await r.sb.window.voiceOnlineOperationTerminate('deepseek');
    expect(termOk.ok).toBe(true);
    expect(termOk.operation.state).toBe('terminated');
    expect(h.registry.credentials.cred_1).toBeUndefined();
    expect(r.ve.online.pendingOperations && r.ve.online.pendingOperations.deepseek).toBeUndefined();
    expect(h.m.list({ providerId: 'deepseek', activeOnly: true }).operations.length).toBe(0);
  });

  test('R3-05 创建响应不确定：Renderer 进入待核验可恢复状态，不自动重试/不触发保存', async function () {
    const h = makeOpHarness();
    h.secretInputImpl = function () { return Promise.reject(new Error('network timeout')); };
    const r = makeRendererN3Sandbox(h, { secret: SECRET });
    r.sb.window.voiceOnlineGenericSaveConfig('deepseek');
    await flush(5);

    expect(r.calls.create.length).toBe(1);
    expect(r.calls.save.length).toBe(0);
    expect(h.calls.length).toBe(1);
    const toastText = JSON.stringify(r.toasts);
    expect(toastText).toContain('待核验');
    expect(toastText).toContain('不会自动重复创建凭据');
    expect(toastText).not.toContain(SECRET);
    expect(JSON.stringify(r.state)).not.toContain(SECRET);
    const pending = Object.keys(r.ve.online.pendingOperations || {}).map(function (k) { return r.ve.online.pendingOperations[k]; });
    expect(pending.length).toBeGreaterThan(0);
    expect(pending[0].requiresVerification).toBe(true);
    expect(h.registry.credentials.cred_1).toBeUndefined();

    // 再次点击保存（仍输入密钥）：prepare 返回待核验/已有未创建操作，Renderer 不重复 create。
    r.dom.veOp_deepseek_apiKey.value = SECRET;
    r.sb.window.voiceOnlineGenericSaveConfig('deepseek');
    await flush(4);
    expect(r.calls.create.length, '待核验时不得自动重复 create').toBe(1);
    expect(r.calls.save.length).toBe(0);
    expect(h.calls.length).toBe(1);
  });

  test('R3-06 创建成功但镜像失败：保留引用不保存；重试/对账不重复 create，镜像恢复后可保存', async function () {
    const h = makeOpHarness();
    h.secretInputImpl = function (payload) {
      const res = h.defaultSecret(payload, { noBinding: true });
      return Promise.resolve({
        ok: false, credentialId: res.credentialId, bindingCommitted: true,
        reasonCode: 'credential_ref_mirror_failed', mirrorReason: 'binding hook timeout'
      });
    };
    const r = makeRendererN3Sandbox(h, { secret: SECRET });
    r.sb.window.voiceOnlineGenericSaveConfig('deepseek');
    await flush(5);

    expect(r.calls.create.length).toBe(1);
    expect(r.calls.save.length, '镜像失败不得保存配置').toBe(0);
    expect(h.calls.length).toBe(1);
    const toastText = JSON.stringify(r.toasts);
    expect(toastText).toContain('凭据绑定镜像更新失败');
    expect(toastText).not.toContain(SECRET);
    expect(JSON.stringify(r.state)).not.toContain(SECRET);
    const pending = r.ve.online.pendingOperations.deepseek;
    expect(pending).toMatchObject({ credentialId: 'cred_1', mirrorState: 'failed' });
    const opId = pending.operationId;

    // 重试保存（无密钥）：复用已创建引用，不重复 create；镜像未恢复时保存被拒。
    await r.sb.window.voiceOnlineOperationContinue('deepseek');
    await flush(5);
    expect(r.calls.create.length, '重试不重复 create').toBe(1);
    expect(h.calls.length).toBe(1);
    expect(r.calls.save.length).toBe(1);
    expect(r.calls.save[0].payload.credentialRef).toMatchObject({ credentialId: 'cred_1' });
    expect(h.m.get({ operationId: opId }).operation.state).toBe('failed_pending_recovery');

    // 镜像绑定恢复后对账并继续保存成功。
    h.registry.bindings['voice-consumer|tts:deepseek'] = { credentialRef: { credentialId: 'cred_1', issuer: 'deepseek' } };
    await r.sb.window.voiceOnlineOperationContinue('deepseek');
    await flush(5);
    expect(r.calls.create.length).toBe(1);
    expect(h.calls.length).toBe(1);
    expect(h.m.get({ operationId: opId }).operation.state).toBe('config_saved');
    expect(r.ve.online.pendingOperations && r.ve.online.pendingOperations.deepseek).toBeUndefined();
  });
});

// ================= N-1 错误状态全链路脱敏 =================

const N1_FNS = [
  '_rokitRedactSecretText', '_veOpFieldId', '_veAvailabilityView', '_veOnlineStatusView',
  '_veOnlineStatusToDetect', '_veEngineUnavailableReason', '_veModeDetectInfo',
  '_veApplyAvailability', '_veNormalizeProbeToAvailability', '_veMarkOnlineDetectStale'
];

function makeN1Sandbox(opts) {
  opts = opts || {};
  const engines = opts.engines || [
    { id: 'xtts-v2', label: 'XTTS v2', kind: 'LOCAL_MODEL', implemented: true, defaults: { baseUrl: 'http://127.0.0.1:8020' } },
    { id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, pilotCapabilityId: 'tts:deepseek', apiProduct: 'deepseek-tts', issuer: 'deepseek' }
  ];
  const dom = { ctrlBox: { innerHTML: '' } };
  const state = {
    step: 13, voiceSource: 'manualRec', voiceProfile: null, voiceCurrentVersionId: null,
    voiceEngine: {
      kind: opts.kind || 'ONLINE_SERVICE', engineId: opts.engineId || 'deepseek',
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
    esc: function (s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); },
    fmtDur: function (n) { return String(n || 0) + 's'; },
    toast: function () {}
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  for (const n of N1_FNS) code += '\n' + extractFn(n);
  if (opts.withRender) {
    code += '\n' + extractFn('renderVoiceEngineStep');
    code += '\n' + extractFn('_veIsRegisteredOnlineEngine');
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
  }
  vm.runInContext(code, sb);
  return { sb: sb, state: state, ve: state.voiceEngine, dom: dom };
}

describe('P2-3 N-1 错误状态写入/读取/展示/最终出口统一脱敏', function () {
  const S1 = 'sk-N1LEAK1234567890ABCDEF';
  const S2 = 'Bearer n1bearertoken12345678';
  const S3 = 'api_key=n1supersecret12345';
  const S4 = 'AKIA1234567890N1LEAK';
  const ALLSECRETS = [S1, S2, S3, S4, 'n1bearertoken12345678', 'n1supersecret12345'];

  function assertClean(text, label) {
    for (const s of ALLSECRETS) {
      expect(String(text), label + ' leak ' + s).not.toContain(s);
    }
  }

  test('N1-01 _veEngineUnavailableReason：外部/历史 od.reason 携带密钥时展示出口脱敏，正常原因可读', function () {
    const h = makeN1Sandbox();
    const ve = h.ve;
    const onlineEngine = ve.enginesCache[1];
    const localEngine = ve.enginesCache[0];

    ve.onlineDetect.deepseek = {
      engineId: 'deepseek', available: false, stale: false, code: 'detect-failed',
      reason: '检测失败 ' + S1 + ' / ' + S2 + ' / ' + S3
    };
    const r1 = h.sb._veEngineUnavailableReason(ve, onlineEngine);
    assertClean(r1, 'online stale=false reason');
    expect(r1).toContain('[REDACTED]');

    ve.onlineDetect.deepseek = {
      engineId: 'deepseek', available: false, stale: true, code: 'stale', reason: '陈旧原因 ' + S4
    };
    const r2 = h.sb._veEngineUnavailableReason(ve, onlineEngine);
    assertClean(r2, 'online stale=true reason');
    expect(r2).toContain('[REDACTED]');

    ve.onlineDetect.deepseek = { engineId: 'deepseek', available: false, stale: false, code: 'incomplete-config', reason: '配置不完整，暂不可用' };
    expect(h.sb._veEngineUnavailableReason(ve, onlineEngine)).toBe('配置不完整，暂不可用');

    ve.onlineDetect.deepseek = { engineId: 'deepseek', available: true, stale: false, code: 'configured', reason: '已配置' };
    expect(h.sb._veEngineUnavailableReason(ve, onlineEngine)).toBe('');

    // 本地：历史外部 availability 中的失败文本经 _veAvailabilityView 展示，且 _veModeDetectInfo 的 local.reason 脱敏。
    ve.localDetect['xtts-v2'] = {
      engineId: 'xtts-v2', ready: false, connectionStatus: 'connection_failed', responseStatus: 'no_response',
      failureReason: '连接失败 ' + S1, actionableHint: '提示 ' + S3, modelStatusText: '模型 ' + S4
    };
    const md = h.sb._veModeDetectInfo(ve);
    assertClean(md.local.reason, 'mode local reason');
    assertClean(JSON.stringify(md), 'modeDetect all');
    expect(h.sb._veEngineUnavailableReason(ve, localEngine)).toBe('连接失败');
  });

  test('N1-02 _veModeDetectInfo：历史/外部注入 onlineDetect/localDetect 密钥文本全部脱敏，状态/普通文案保持', function () {
    const h = makeN1Sandbox();
    const ve = h.ve;
    ve.onlineDetectedAt = 1700000000000;
    ve.onlineDetect.deepseek = {
      available: false, stale: false, code: 'credential-policy-blocked',
      reason: '策略拒绝 ' + S1 + '，另 ' + S2 + '，另 ' + S3 + '，另 ' + S4
    };
    ve.localDetect['xtts-v2'] = {
      ready: false, connectionStatus: 'refused', responseStatus: 'no_response',
      failureReason: '原因 ' + S1, actionableHint: '提示 ' + S2, modelStatusText: '模型 ' + S3
    };
    const md = h.sb._veModeDetectInfo(ve);
    expect(md.online.status).toBe('unavailable');
    expect(md.online.selectable).toBe(false);
    assertClean(md.online.reason, 'online reason');
    expect(md.online.reason).toContain('[REDACTED]');
    assertClean(md.local.reason, 'local reason');
    assertClean(JSON.stringify(md), 'modeDetect json');
    expect(md.allDone).toBe(true);

    // 正常业务文本不被误改。
    ve.onlineDetect.deepseek = { available: false, stale: false, code: 'no-api-key', reason: '尚未配置在线服务凭据' };
    ve.localDetect = { 'xtts-v2': { ready: false, connectionStatus: 'refused', responseStatus: 'no_response' } };
    const md2 = h.sb._veModeDetectInfo(ve);
    expect(md2.online.reason).toBe('尚未配置在线服务凭据');
    expect(md2.local.reason).toBe('服务未启动：服务尚未启动，请启动本地服务后重新检测。');

    // stale 历史原因也脱敏。
    ve.onlineDetect.deepseek = { available: false, stale: true, code: 'stale', reason: '结果陈旧 ' + S1 };
    const md3 = h.sb._veModeDetectInfo(ve);
    expect(md3.online.stale).toBe(true);
    expect(md3.online.status).toBe('stale');
    assertClean(md3.online.reason, 'stale reason');
  });

  test('N1-03 _veApplyAvailability / _veNormalizeProbeToAvailability：写入前脱敏，普通文本保留', function () {
    const h = makeN1Sandbox();
    const ve = h.ve;
    h.sb._veApplyAvailability({
      engineId: 'xtts-v2', ready: false, connectionStatus: 'connection_failed', responseStatus: 'no_response',
      failureReason: '失败 ' + S1 + ' / ' + S2, actionableHint: '提示 ' + S3,
      modelStatusText: '模型 ' + S4, failureCode: 'connection-failed', checkedAt: '2026-12-30T00:00:00.000Z'
    });
    const stored = ve.localDetect['xtts-v2'];
    expect(stored.failureReason).toContain('[REDACTED]');
    assertClean(stored.failureReason, 'stored failureReason');
    assertClean(stored.actionableHint, 'stored actionableHint');
    assertClean(stored.modelStatusText, 'stored modelStatusText');
    const per = ve.perEngineState['xtts-v2'];
    assertClean(per.testError, 'perEngine testError');
    assertClean(per.hint, 'perEngine hint');
    assertClean(per.errorDetail, 'perEngine errorDetail');
    assertClean(JSON.stringify(ve), 'whole ve after apply');

    // 普通文本保留可读。
    h.sb._veApplyAvailability({
      engineId: 'xtts-v2', ready: false, connectionStatus: 'refused', responseStatus: 'no_response',
      failureReason: '本地服务未启动（端口无进程监听）', actionableHint: '请启动服务后重新检测', failureCode: 'service-not-started'
    });
    expect(ve.localDetect['xtts-v2'].failureReason).toBe('本地服务未启动（端口无进程监听）');
    expect(ve.perEngineState['xtts-v2'].hint).toBe('请启动服务后重新检测');

    // 探针归一化：外部 r 中携带密钥的文本输出前脱敏。
    const av = h.sb._veNormalizeProbeToAvailability('xtts-v2', 'http://127.0.0.1:8020', {
      connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'loaded',
      modelStatusText: '模型已加载 ' + S1, actionableHint: '建议 ' + S2, errorDetail: 'detail ' + S3
    }, true);
    expect(av.ready).toBe(true);
    assertClean(av.modelStatusText, 'probe modelStatusText');
    assertClean(av.actionableHint, 'probe actionableHint');
    expect(av.modelStatusText).toContain('[REDACTED]');
    expect(av.failureReason).toBe('');
    assertClean(JSON.stringify(av), 'probe json');
  });

  test('N1-04 _veMarkOnlineDetectStale：写入原因脱敏并在后续读取/展示保持；普通原因不变', function () {
    const h = makeN1Sandbox();
    const ve = h.ve;
    h.sb._veMarkOnlineDetectStale('deepseek', '配置变化 ' + S1 + ' / ' + S2);
    expect(ve.onlineDetect.deepseek.stale).toBe(true);
    assertClean(ve.onlineDetect.deepseek.reason, 'stale write reason');
    expect(ve.onlineDetect.deepseek.reason).toContain('[REDACTED]');
    const md = h.sb._veModeDetectInfo(ve);
    assertClean(md.online.reason, 'mode reason after stale');
    expect(h.sb._veOnlineStatusView(ve.onlineDetect.deepseek).det).not.toContain(S1);

    h.sb._veMarkOnlineDetectStale('deepseek', '账户类型已变更，原检测结果已失效');
    expect(ve.onlineDetect.deepseek.reason).toBe('账户类型已变更，原检测结果已失效');
    expect(h.sb._veModeDetectInfo(ve).online.reason).toBe('账户类型已变更，原检测结果已失效');
  });

  test('N1-05 _veOnlineStatusView / _veOnlineStatusToDetect：Provider 结果与状态转换后展示脱敏，异常码映射保持', function () {
    const h = makeN1Sandbox();
    for (const code of ['credential-policy-blocked', 'credential-unavailable', 'credential-invalid', 'detect-failed', 'stale', 'unknown-code']) {
      const v = h.sb._veOnlineStatusView({ engineId: 'deepseek', available: false, code: code, reason: '原因 ' + S1 + ' ' + S2, stale: code === 'stale' });
      assertClean(v.det, 'statusView ' + code);
      expect(v.det, 'statusView ' + code).toContain('[REDACTED]');
    }
    const vOk = h.sb._veOnlineStatusView({ engineId: 'deepseek', available: true, code: 'configured', reason: '已配置' });
    expect(vOk.det).toContain('已配置，可以使用');

    const d1 = h.sb._veOnlineStatusToDetect('deepseek', { configured: true, ready: false, reason: 'provider_capability ' + S1 }, false);
    expect(d1.code).toBe('provider-capability-mismatch');
    assertClean(d1.reason, 'statusToDetect provider');
    expect(d1.reason).toContain('[REDACTED]');

    const d2 = h.sb._veOnlineStatusToDetect('deepseek', { configured: true, ready: false, reason: 'scope_mismatch', scopeDetail: { field: 'region' } }, false);
    expect(d2.code).toBe('endpoint-region-mismatch');
    expect(d2.reason).toContain('Endpoint/区域不匹配');

    const d3 = h.sb._veOnlineStatusToDetect('deepseek', { configured: false, ready: false, reason: 'no-api-key' }, false);
    expect(d3.code).toBe('no-api-key');
    expect(d3.reason).toBe('尚未配置在线服务凭据');

    const d4 = h.sb._veOnlineStatusToDetect('deepseek', { configured: true, ready: true, reason: 'whatever' }, false);
    expect(d4.available).toBe(true);
    expect(d4.reason).toBe('已配置，可以使用（未联网验证真实连通性）');
  });

  test('N1-06 _rokitRedactSecretText：多密钥/多格式脱敏且保留普通文本与误报防护', function () {
    const h = makeN1Sandbox();
    const r = h.sb._rokitRedactSecretText;
    const multi = 'first ' + S1 + ' then ' + S2 + ' then ' + S3 + ' then ' + S4 + ' end';
    const out = r(multi);
    assertClean(out, 'multi redact');
    expect(out).toContain('[REDACTED]');
    expect(out).toContain('first');
    expect(out).toContain('end');
    const cases = [
      ['{"apiKey":"plain-secret-value-123"}', 'plain-secret-value-123'],
      ['{"api_key": "json-secret-value"}', 'json-secret-value'],
      ['{"token":"tok-value-999"}', 'tok-value-999'],
      ['authorization: bearer abcdefgh12345678', 'abcdefgh12345678'],
      ['Bearer abc123', 'abc123'],
      ['key sk-abc123 end', 'sk-abc123'],
      ['akia1234567890abcdef end', 'akia1234567890abcdef']
    ];
    for (const [input, secret] of cases) {
      const o = r(input);
      expect(o, input).toContain('[REDACTED]');
      expect(o, input).not.toContain(secret);
    }
    expect(r('普通文本 没有密钥 12345')).toBe('普通文本 没有密钥 12345');
    expect(r('任务调用 aiCredentialSecretInput 与 voiceEngineDetectAllLocal')).toBe('任务调用 aiCredentialSecretInput 与 voiceEngineDetectAllLocal');
    expect(r('错误码 credential_ref_mirror_failed，原因 scope_mismatch')).toBe('错误码 credential_ref_mirror_failed，原因 scope_mismatch');
  });

  test('N1-07 renderVoiceEngineStep 最终 UI 出口兜底：注入历史/外部密钥字段后输出 HTML 仍无明文', function () {
    const h = makeN1Sandbox({ withRender: true });
    const ve = h.ve;
    ve.kind = 'ONLINE_SERVICE'; ve.engineId = 'deepseek';
    ve.onlineDetectedAt = 1700000000000;
    ve.localDetectedAt = 1700000000000;
    ve.testError = '上次测试失败 ' + S1;
    ve.onlineDetect.deepseek = {
      available: false, stale: false, code: 'detect-failed',
      reason: '在线检测失败 ' + S1 + ' / ' + S2 + ' / ' + S3
    };
    ve.localDetect['xtts-v2'] = {
      engineId: 'xtts-v2', ready: false, connectionStatus: 'connection_failed', responseStatus: 'no_response',
      failureReason: '本地连接失败 ' + S4, actionableHint: '提示 ' + S1, modelStatusText: '模型 ' + S3
    };
    ve.modeDetect = h.sb._veModeDetectInfo(ve);
    const ctrl = h.dom.ctrlBox;
    h.sb.renderVoiceEngineStep(ctrl);
    const html = String(ctrl.innerHTML || '');
    expect(html.length).toBeGreaterThan(100);
    assertClean(html, 'render final html');
    expect(html).toContain('[REDACTED]');
    expect(html).toContain('选择语音生成方式');
    expect(html).not.toContain('尚未检测');
  });
});

// ================= N-4 检测 Promise / 标志 / 批次一致性 =================

const N4_FNS = [
  '_rokitRedactSecretText', '_veAvailabilityView', '_veOnlineStatusView',
  '_veOnlineStatusToDetect', '_veEngineUnavailableReason', '_veModeDetectInfo',
  '_veApplyAvailability', '_veNormalizeProbeToAvailability', '_veMarkOnlineDetectStale'
];
const N4_WIN_FNS = [
  'voiceEngineDetectAllLocal', 'voiceEngineDetectOnlineEngine',
  'voiceEngineDetectAllOnline', 'voiceEngineStartAvailabilityDetection'
];

function makeN4Sandbox(opts) {
  opts = opts || {};
  const engines = [
    { id: 'xtts-v2', label: 'XTTS v2', kind: 'LOCAL_MODEL', implemented: true, defaults: { baseUrl: 'http://127.0.0.1:8020' } },
    { id: 'aliyun-qwen', providerId: 'aliyun-qwen', label: 'Qwen', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'unknown'] },
    { id: 'aliyun-minimax', providerId: 'aliyun-minimax', label: 'MiniMax', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'subscription'] },
    { id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'unknown'] }
  ];
  const localCalls = [];
  const onlineCalls = { 'aliyun-qwen': [], 'aliyun-minimax': [], deepseek: [] };
  const toasts = [];
  const state = {
    step: 13,
    voiceEngine: {
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2', enginesCache: engines,
      local: { baseUrl: 'http://127.0.0.1:8020', perEngine: {} },
      online: { providerId: '', apiKeyPresent: false, providerAccountTypes: {} },
      localDetect: {}, localDetectedAt: 0,
      localDetecting: false, autoDetecting: false,
      onlineDetect: {}, onlineDetectPending: {}, onlineDetectReq: {},
      onlineDetecting: false, onlineRedetectPending: false, onlineDetectedAt: 0,
      initialDetecting: false, modeDetect: null,
      perEngineState: {}, reachable: false, tested: false
    }
  };
  let fakeNow = opts.fakeNow || 0;
  const RealDate = Date;
  let FakeDate;
  if (opts.fakeNow !== undefined) {
    FakeDate = class extends RealDate {
      constructor(...args) { if (args.length) super(...args); else super(fakeNow); }
      static now() { return fakeNow; }
    };
  } else {
    FakeDate = Date;
  }
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: FakeDate, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: state,
    document: {
      createElement: function () { return { value: '', textContent: '', selected: false, style: {} }; },
      getElementById: function (id) { return id === 'ctrlBox' ? { innerHTML: '' } : null; }
    },
    esc: function (s) { return String(s == null ? '' : s); },
    toast: function (msg, isErr) { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    renderVoiceEngineStep: function () { sb._renderCalls++; },
    _renderCalls: 0, _localCalls: localCalls, _onlineCalls: onlineCalls, _toasts: toasts
  };
  sb.api = {
    voiceEngineDetectLocalAll: function (payload) {
      const d = deferred();
      localCalls.push({ payload: payload, d: d });
      return d.promise;
    },
    voiceOnlineQwenConfig: function () { const d = deferred(); onlineCalls['aliyun-qwen'].push(d); return d.promise; },
    voiceOnlineQwenStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); },
    voiceOnlineMinimaxConfig: function () { const d = deferred(); onlineCalls['aliyun-minimax'].push(d); return d.promise; },
    voiceOnlineMinimaxStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); },
    voiceOnlineProviderConfig: function (id) { const d = deferred(); (onlineCalls[id] = onlineCalls[id] || []).push(d); return d.promise; },
    voiceOnlineProviderStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  for (const n of N4_FNS) code += '\n' + extractFn(n);
  for (const n of N4_WIN_FNS) code += '\n' + extractWindowFn(n);
  vm.runInContext(code, sb);
  sb.ve = state.voiceEngine;
  sb._advanceNow = function (ms) { fakeNow += ms; };
  sb._engines = engines;
  return sb;
}

function localOk(results) {
  return { ok: true, results: results || [{ engineId: 'xtts-v2', ready: true, connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'loaded' }] };
}
function onlineResp(cfg, credId, ready) {
  return {
    ok: true, config: cfg || {}, credentialBinding: credId ? { credentialId: credId } : null,
    status: { configured: true, ready: ready !== false, reason: ready === false ? 'policy_denied' : null }
  };
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

describe('P2-3 N-4 检测 Promise/标志/批次一致性（≥10 类场景）', function () {
  test('N4-01 重复调用共享同一真实 Promise：不重复启动、完成后正确收尾且再次检测可重新启动', async function () {
    const sb = makeN4Sandbox();
    const ve = sb.ve;
    const p1 = sb.window.voiceEngineDetectAllLocal();
    expect(sb._localCalls.length).toBe(1);
    expect(ve.localDetecting).toBe(true);
    expect(ve.autoDetecting).toBe(true);
    const p2 = sb.window.voiceEngineDetectAllLocal();
    expect(p2).toBe(p1);
    expect(sb._localCalls.length).toBe(1);
    sb._localCalls[0].d.resolve(localOk());
    await p1;
    await flush(2);
    expect(ve.localDetecting).toBe(false);
    expect(ve.autoDetecting).toBe(false);
    expect(ve.__localDetectPromise).toBeUndefined();
    expect(ve.localDetect['xtts-v2']).toMatchObject({ ready: true });
    expect(ve.localDetectedAt).toBeGreaterThan(0);

    const p3 = sb.window.voiceEngineDetectAllLocal();
    expect(sb._localCalls.length).toBe(2);
    sb._localCalls[1].d.resolve(localOk());
    await p3;
    await flush(2);
    expect(ve.localDetecting).toBe(false);
  });

  test('N4-02 异步 reject 与同步 throw：均正确收尾，不永久残留 localDetecting/autoDetecting', async function () {
    // 异步 reject
    const sb = makeN4Sandbox();
    const ve = sb.ve;
    const pRej = sb.window.voiceEngineDetectAllLocal();
    sb._localCalls[0].d.reject(new Error('local async reject'));
    await pRej;
    await flush(2);
    expect(ve.localDetecting).toBe(false);
    expect(ve.autoDetecting).toBe(false);
    expect(ve.__localDetectPromise).toBeUndefined();
    expect(ve.localDetectedAt).toBeGreaterThan(0);
    const renderAfterReject = sb._renderCalls;

    // 同步 throw
    const sb2 = makeN4Sandbox();
    const ve2 = sb2.ve;
    sb2.api.voiceEngineDetectLocalAll = function () { throw new Error('local sync throw'); };
    const pSync = sb2.window.voiceEngineDetectAllLocal();
    expect(pSync && typeof pSync.then).toBe('function');
    await pSync;
    await flush(2);
    expect(ve2.localDetecting).toBe(false);
    expect(ve2.autoDetecting).toBe(false);
    expect(ve2.__localDetectPromise).toBeUndefined();
    expect(ve2.localDetectedAt).toBeGreaterThan(0);
    expect(sb2._renderCalls).toBeGreaterThan(0);
    expect(renderAfterReject).toBeGreaterThan(0);
  });

  test('N4-03 仅 localDetecting 标志无 Promise：可恢复等待不立即返回 null 冒充完成，外部清除后结算且不重复启动', async function () {
    const sb = makeN4Sandbox();
    const ve = sb.ve;
    ve.localDetecting = true;
    ve.autoDetecting = true;
    let settled = false;
    const p = sb.window.voiceEngineDetectAllLocal();
    p.then(function () { settled = true; }, function () { settled = true; });
    expect(p && typeof p.then).toBe('function');
    await flush(2);
    expect(settled).toBe(false);
    expect(sb._localCalls.length).toBe(0);
    ve.localDetect = { 'xtts-v2': { ready: true } };
    ve.localDetecting = false;
    ve.autoDetecting = false;
    const res = await p;
    expect(settled).toBe(true);
    expect(res).toMatchObject({ 'xtts-v2': { ready: true } });
    expect(sb._localCalls.length).toBe(0);
  });

  test('N4-04 孤儿本地标志超阈值：修复标志并启动一次真实检测（不按固定次数返回 null）', async function () {
    const sb = makeN4Sandbox({ fakeNow: 1700000000000 });
    const ve = sb.ve;
    ve.localDetecting = true;
    ve.autoDetecting = true;
    ve.perEngineState['xtts-v2'] = { probing: true };
    let settled = false;
    const p = sb.window.voiceEngineDetectAllLocal();
    p.then(function () { settled = true; }, function () { settled = true; });

    // 阈值内：仍在等待，不启动新请求。
    sb._advanceNow(500);
    await sleep(25);
    expect(sb._localCalls.length).toBe(0);
    expect(settled).toBe(false);

    // 超过修复阈值：修复孤儿标志并启动真实检测。
    sb._advanceNow(4000);
    await sleep(35);
    expect(sb._localCalls.length).toBe(1);
    expect(ve.localDetecting).toBe(true);
    sb._localCalls[0].d.resolve(localOk());
    await p;
    await flush(2);
    expect(settled).toBe(true);
    expect(ve.localDetecting).toBe(false);
    expect(ve.autoDetecting).toBe(false);
    expect(ve.localDetect['xtts-v2']).toMatchObject({ ready: true });
  });

  test('N4-05 旧批次晚到不清理/覆盖新批次状态（本地令牌隔离）', async function () {
    const sb = makeN4Sandbox();
    const ve = sb.ve;
    const pOld = sb.window.voiceEngineDetectAllLocal();
    expect(sb._localCalls.length).toBe(1);
    // 外部强制重置旧链后启动新批次。
    delete ve.__localDetectPromise;
    ve.localDetecting = false;
    ve.autoDetecting = false;
    const pNew = sb.window.voiceEngineDetectAllLocal();
    expect(sb._localCalls.length).toBe(2);
    expect(ve.localDetecting).toBe(true);
    expect(ve.__localDetectPromise).toBe(pNew);

    sb._localCalls[0].d.resolve(localOk([{ engineId: 'xtts-v2', ready: false, connectionStatus: 'refused', responseStatus: 'no_response' }]));
    await pOld;
    await flush(1);
    expect(ve.localDetecting).toBe(true);
    expect(ve.autoDetecting).toBe(true);
    expect(ve.__localDetectPromise).toBe(pNew);
    expect(ve.localDetect['xtts-v2']).toBeUndefined();
    expect(ve.localDetectedAt).toBe(0);

    sb._localCalls[1].d.resolve(localOk());
    await pNew;
    await flush(2);
    expect(ve.localDetecting).toBe(false);
    expect(ve.localDetect['xtts-v2']).toMatchObject({ ready: true });
    expect(ve.__localDetectPromise).toBeUndefined();
  });

  test('N4-06 首次检测等待本地+在线整链：本地先完成不提前清 initialDetecting，重复调用返回同一 Promise', async function () {
    const sb = makeN4Sandbox();
    const ve = sb.ve;
    let settled = false;
    const pInit = sb.window.voiceEngineStartAvailabilityDetection();
    pInit.then(function () { settled = true; }, function () { settled = true; });
    expect(ve.initialDetecting).toBe(true);
    expect(sb._localCalls.length).toBe(1);
    expect(sb._onlineCalls['aliyun-qwen'].length).toBe(1);
    expect(sb._onlineCalls['aliyun-minimax'].length).toBe(1);
    expect(sb._onlineCalls.deepseek.length).toBe(1);
    expect(sb.window.voiceEngineStartAvailabilityDetection()).toBe(pInit);

    sb._localCalls[0].d.resolve(localOk());
    await flush(3);
    expect(ve.localDetect['xtts-v2']).toMatchObject({ ready: true });
    expect(ve.initialDetecting, '在线未完成时不得提前清 initialDetecting').toBe(true);
    expect(settled).toBe(false);

    sb._onlineCalls['aliyun-qwen'][0].resolve(onlineResp({ workspaceId: 'ws' }, 'cq', true));
    sb._onlineCalls['aliyun-minimax'][0].resolve(onlineResp({ region: 'cn' }, 'cm', true));
    sb._onlineCalls.deepseek[0].resolve(onlineResp({ modelId: 'm' }, 'cd', true));
    await pInit;
    await flush(2);
    expect(settled).toBe(true);
    expect(ve.initialDetecting).toBe(false);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineDetect.deepseek).toMatchObject({ available: true, code: 'configured' });
    expect(ve.__initialDetectPromise).toBeUndefined();
  });

  test('N4-07 首次检测中本地/在线同步 throw 或 reject：整链仍收尾，不永久卡 initialDetecting', async function () {
    // 本地 API 同步 throw
    const sb = makeN4Sandbox();
    sb.api.voiceEngineDetectLocalAll = function () { throw new Error('local sync throw in init'); };
    const ve = sb.ve;
    const p1 = sb.window.voiceEngineStartAvailabilityDetection();
    await flush(2);
    sb._onlineCalls['aliyun-qwen'][0].resolve(onlineResp({}, 'cq', true));
    sb._onlineCalls['aliyun-minimax'][0].resolve(onlineResp({}, 'cm', true));
    sb._onlineCalls.deepseek[0].resolve(onlineResp({}, 'cd', true));
    await p1;
    await flush(2);
    expect(ve.initialDetecting).toBe(false);
    expect(ve.localDetecting).toBe(false);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.__initialDetectPromise).toBeUndefined();

    // 在线 detectAllOnline 同步 throw（模拟被外部包装抛错）
    const sb2 = makeN4Sandbox();
    const ve2 = sb2.ve;
    sb2.window.voiceEngineDetectAllOnline = function () { throw new Error('online sync throw in init'); };
    const p2 = sb2.window.voiceEngineStartAvailabilityDetection();
    await flush(2);
    sb2._localCalls[0].d.resolve(localOk());
    await p2;
    await flush(2);
    expect(ve2.initialDetecting).toBe(false);
    expect(ve2.localDetecting).toBe(false);
  });

  test('N4-08 孤儿 initialDetecting 标志：不返回 null 冒充完成，修复并启动真实本地+在线检测', async function () {
    const sb = makeN4Sandbox();
    const ve = sb.ve;
    ve.initialDetecting = true;
    let settled = false;
    const p = sb.window.voiceEngineStartAvailabilityDetection();
    p.then(function () { settled = true; }, function () { settled = true; });
    expect(p && typeof p.then).toBe('function');
    await flush(2);
    expect(settled).toBe(false);
    expect(ve.initialDetecting).toBe(true);
    expect(sb._localCalls.length).toBe(1);
    expect(sb._onlineCalls.deepseek.length).toBe(1);
    sb._localCalls[0].d.resolve(localOk());
    sb._onlineCalls['aliyun-qwen'][0].resolve(onlineResp({}, 'cq', true));
    sb._onlineCalls['aliyun-minimax'][0].resolve(onlineResp({}, 'cm', true));
    sb._onlineCalls.deepseek[0].resolve(onlineResp({}, 'cd', true));
    await p;
    await flush(2);
    expect(settled).toBe(true);
    expect(ve.initialDetecting).toBe(false);
    expect(ve.localDetect['xtts-v2']).toMatchObject({ ready: true });
    expect(ve.onlineDetect.deepseek).toMatchObject({ available: true });
  });

  test('N4-09 旧首次检测批次令牌失效后：不得清除新批次 initialDetecting 或覆盖新批次结果', async function () {
    const sb = makeN4Sandbox();
    const ve = sb.ve;
    const p1 = sb.window.voiceEngineStartAvailabilityDetection();
    expect(ve.initialDetecting).toBe(true);
    expect(sb._localCalls.length).toBe(1);

    // 模拟新批次接管（外部强制重置旧链后重新启动真实首次检测）：
    // 新批次拥有新的 initial 令牌，并重新发起本地/在线检测批次。
    delete ve.__initialDetectPromise;
    ve.initialDetecting = false;
    delete ve.__localDetectPromise;
    ve.localDetecting = false;
    ve.autoDetecting = false;
    ve.onlineDetecting = false;
    delete ve.__onlineDetectChain;
    ve.onlineDetectPending = {};
    const p2 = sb.window.voiceEngineStartAvailabilityDetection();
    expect(p2).not.toBe(p1);
    expect(ve.initialDetecting).toBe(true);
    expect(sb._localCalls.length).toBe(2);
    expect(sb._onlineCalls.deepseek.length).toBe(2);

    // 旧批次全部晚到：不得清除新批次 initialDetecting，也不得把旧结果写入新批次状态。
    sb._localCalls[0].d.resolve(localOk([{ engineId: 'xtts-v2', ready: false, connectionStatus: 'refused', responseStatus: 'no_response' }]));
    sb._onlineCalls['aliyun-qwen'][0].resolve(onlineResp({ workspaceId: 'oldq' }, 'oldq', false));
    sb._onlineCalls['aliyun-minimax'][0].resolve(onlineResp({ region: 'oldr' }, 'oldm', false));
    sb._onlineCalls.deepseek[0].resolve(onlineResp({ modelId: 'oldd' }, 'oldd', false));
    await p1;
    await flush(2);
    expect(ve.initialDetecting, '旧批次不得清新批次标志').toBe(true);
    expect(ve.localDetect['xtts-v2']).toBeUndefined();
    expect(ve.onlineDetect.deepseek).toBeUndefined();

    // 新批次完成：结果只来自新批次。
    sb._localCalls[1].d.resolve(localOk());
    sb._onlineCalls['aliyun-qwen'][1].resolve(onlineResp({ workspaceId: 'newq' }, 'newq', true));
    sb._onlineCalls['aliyun-minimax'][1].resolve(onlineResp({ region: 'newr' }, 'newm', true));
    sb._onlineCalls.deepseek[1].resolve(onlineResp({ modelId: 'newd' }, 'newd', true));
    await p2;
    await flush(2);
    expect(ve.initialDetecting).toBe(false);
    expect(ve.localDetect['xtts-v2']).toMatchObject({ ready: true });
    expect(ve.onlineDetect.deepseek).toMatchObject({ available: true, code: 'configured' });
  });

  test('N4-10 页面切换：旧 state.voiceEngine 的检测批次晚到不影响新 state.voiceEngine', async function () {
    const sb = makeN4Sandbox();
    const oldVe = sb.ve;
    const pOld = sb.window.voiceEngineStartAvailabilityDetection();
    expect(sb._localCalls.length).toBe(1);
    expect(sb._onlineCalls.deepseek.length).toBe(1);

    // 页面切换：替换 state.voiceEngine 为新对象并启动新检测。
    const newVe = {
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2', enginesCache: sb._engines,
      local: { baseUrl: 'http://127.0.0.1:8020', perEngine: {} },
      online: { providerId: '', apiKeyPresent: false, providerAccountTypes: {} },
      localDetect: {}, localDetectedAt: 0, localDetecting: false, autoDetecting: false,
      onlineDetect: {}, onlineDetectPending: {}, onlineDetectReq: {},
      onlineDetecting: false, onlineRedetectPending: false, onlineDetectedAt: 0,
      initialDetecting: false, modeDetect: null, perEngineState: {}, reachable: false, tested: false
    };
    sb.state.voiceEngine = newVe;
    const pNew = sb.window.voiceEngineStartAvailabilityDetection();
    expect(sb._localCalls.length).toBe(2);
    expect(sb._onlineCalls.deepseek.length).toBe(2);

    // 旧页面批次先完成：不得改新页面任何标志/结果。
    sb._localCalls[0].d.resolve(localOk([{ engineId: 'xtts-v2', ready: false, connectionStatus: 'refused', responseStatus: 'no_response' }]));
    sb._onlineCalls['aliyun-qwen'][0].resolve(onlineResp({}, 'oldq', true));
    sb._onlineCalls['aliyun-minimax'][0].resolve(onlineResp({}, 'oldm', true));
    sb._onlineCalls.deepseek[0].resolve(onlineResp({}, 'oldd', true));
    await pOld;
    await flush(2);
    expect(newVe.initialDetecting).toBe(true);
    expect(newVe.localDetecting).toBe(true);
    expect(newVe.onlineDetecting).toBe(true);
    expect(newVe.localDetect['xtts-v2']).toBeUndefined();
    expect(newVe.onlineDetect.deepseek).toBeUndefined();

    // 新页面批次完成。
    sb._localCalls[1].d.resolve(localOk());
    const oc = sb._onlineCalls.deepseek;
    // 新页面的在线调用序号映射：qwen/minimax 也各为第 2 次。
    sb._onlineCalls['aliyun-qwen'][1].resolve(onlineResp({ workspaceId: 'newq' }, 'newq', true));
    sb._onlineCalls['aliyun-minimax'][1].resolve(onlineResp({ region: 'newr' }, 'newm', true));
    oc[1].resolve(onlineResp({ modelId: 'newd' }, 'newd', true));
    await pNew;
    await flush(2);
    expect(newVe.initialDetecting).toBe(false);
    expect(newVe.localDetect['xtts-v2']).toMatchObject({ ready: true });
    expect(newVe.onlineDetect.deepseek).toMatchObject({ available: true });
  });

  test('N4-11 孤儿 onlineDetecting 标志无真实链：修复并重新开始在线批次，不立即返回 null 冒充完成', async function () {
    const sb = makeN4Sandbox();
    const ve = sb.ve;
    ve.onlineDetecting = true;
    ve.onlineDetectPending = { deepseek: true };
    let settled = false;
    const p = sb.window.voiceEngineDetectAllOnline();
    p.then(function () { settled = true; }, function () { settled = true; });
    expect(p && typeof p.then).toBe('function');
    await flush(2);
    expect(settled).toBe(false);
    expect(ve.onlineDetecting).toBe(true);
    expect(sb._onlineCalls['aliyun-qwen'].length).toBe(1);
    expect(sb._onlineCalls['aliyun-minimax'].length).toBe(1);
    expect(sb._onlineCalls.deepseek.length).toBe(1);
    // 重复调用共享同一链。
    expect(sb.window.voiceEngineDetectAllOnline()).toBe(p);
    sb._onlineCalls['aliyun-qwen'][0].resolve(onlineResp({}, 'cq', true));
    sb._onlineCalls['aliyun-minimax'][0].resolve(onlineResp({}, 'cm', true));
    sb._onlineCalls.deepseek[0].resolve(onlineResp({}, 'cd', true));
    await p;
    await flush(2);
    expect(settled).toBe(true);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.onlineDetect.deepseek).toMatchObject({ available: true, code: 'configured' });
  });

  test('N4-12 在线批次同步 throw 收尾：onlineDetecting/onlineRedetectPending/pending 不残留，后续检测可恢复', async function () {
    const sb = makeN4Sandbox();
    const ve = sb.ve;
    const engines = sb._engines;
    let throwOnce = true;
    Object.defineProperty(ve, 'enginesCache', {
      configurable: true,
      get: function () {
        if (throwOnce) { throwOnce = false; throw new Error('enginesCache sync throw'); }
        return engines;
      },
      set: function (v) { Object.defineProperty(ve, 'enginesCache', { value: v, writable: true, configurable: true }); }
    });
    ve.onlineDetectPending = { deepseek: true };
    ve.onlineRedetectPending = true;
    const p = sb.window.voiceEngineDetectAllOnline();
    expect(p && typeof p.then).toBe('function');
    await p;
    await flush(2);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineRedetectPending).toBe(false);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.onlineDetectedAt).toBeGreaterThan(0);

    // 后续检测恢复。
    const p2 = sb.window.voiceEngineDetectAllOnline();
    expect(sb._onlineCalls.deepseek.length).toBe(1);
    sb._onlineCalls['aliyun-qwen'][0].resolve(onlineResp({}, 'cq', true));
    sb._onlineCalls['aliyun-minimax'][0].resolve(onlineResp({}, 'cm', true));
    sb._onlineCalls.deepseek[0].resolve(onlineResp({}, 'cd', true));
    await p2;
    await flush(2);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineDetect.deepseek).toMatchObject({ available: true });
  });
});