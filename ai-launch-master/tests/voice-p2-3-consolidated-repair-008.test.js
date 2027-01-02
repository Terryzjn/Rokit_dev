// P2-3 Repair 008 综合整改专项测试（NEW-001 .. NEW-005 故障注入）
//   真实生产模块 + 真实调用链故障注入；不触碰真实凭据、keytar、网络或收费 API。
//   main.js 启动门闩通过真实源码切片在 vm sandbox 执行（等效于单测环境，不等同于真实 Electron 实机）。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const h = require('./helpers/repair-005-env');
const { restoreDrivers } = require('./helpers/plan-store');
const coordination = require('../electron/voice/online-voice-recovery-coordination');
const startupRecovery = require('../electron/voice/online-voice-startup-recovery');
const { createCoordinator } = require('../electron/ai/coordinator');

const ROOT = path.join(__dirname, '..');
const CHILD005 = path.join(__dirname, 'helpers', 'repair-005-child.js');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
const INDEX_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const tmpDirs = [];
function makeDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-repair008-'));
  tmpDirs.push(d);
  return d;
}
afterAll(function () {
  try { restoreDrivers(); } catch (_e) {}
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_e) {}
  }
});

function closeEnvHard(env) {
  try {
    if (env && env.store && env.store.db && typeof env.store.db.close === 'function') env.store.db.close();
  } catch (_e) {}
}

let specSeq = 0;
function runWorker(worker, dir, spec) {
  specSeq += 1;
  const specPath = path.join(dir, 'spec-' + specSeq + '.json');
  fs.writeFileSync(specPath, JSON.stringify(spec), 'utf8');
  const r = spawnSync(process.execPath, [worker, specPath], { cwd: ROOT, encoding: 'utf8', timeout: 90000 });
  const lines = String(r.stdout || '').split(/\r?\n/);
  let result = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].indexOf('__RESULT__') === 0) {
      result = JSON.parse(lines[i].slice('__RESULT__'.length));
      break;
    }
  }
  return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr, result: result };
}

async function seedInEnv(env, opts) {
  const o = opts || {};
  const providerId = o.providerId || 'deepseek';
  const info = env.tts.getProviderCapabilityInfo(providerId);
  const scope = h.pilotScope(env.tts, providerId);
  const mgr = env.buildManager();
  const prep = mgr.prepare({ providerId: providerId, scope: scope });
  if (prep.ok !== true) throw new Error('seed prepare failed: ' + prep.reasonCode);
  const created = await mgr.createCredential({
    operationId: prep.operation.operationId,
    newSecret: o.secret || 'sk-GAP-OLD-0123456789'
  });
  if (!created || created.ok !== true) throw new Error('seed create failed: ' + (created && created.reasonCode));
  return {
    providerId: providerId,
    oldOpId: prep.operation.operationId,
    oldCid: created.credentialId,
    scope: scope,
    capabilityId: info.capabilityId,
    primaryConsumerId: info.consumerId,
    consumerIds: [info.consumerId],
    newSecret: o.newSecret || 'sk-GAP-NEW-0123456789'
  };
}
async function seedDirOld(dir, opts) {
  const env = h.createPersistentEnv({ dir: dir });
  try {
    const seed = await seedInEnv(env, opts);
    seed.dir = dir;
    return seed;
  } finally { closeEnvHard(env); }
}
function crashSpec005(seed, scenario) {
  return {
    dir: seed.dir, mode: 'replace-crash', scenario: scenario, providerId: seed.providerId,
    oldOpId: seed.oldOpId, oldCid: seed.oldCid, scope: seed.scope,
    capabilityId: seed.capabilityId, primaryConsumerId: seed.primaryConsumerId,
    consumerIds: seed.consumerIds, newSecret: seed.newSecret
  };
}
function run005Crash(dir, seed, scenario) { return runWorker(CHILD005, dir, crashSpec005(seed, scenario)); }

describe('Repair 008 / NEW-004：CAS 成功后缓存刷新不得 fail-open 成不完整缓存', function () {
  function seedOtherOp(env) {
    const nowIso = new Date(env.clock.now()).toISOString();
    const other = {
      operationId: 'vop_other_004', opId: 'op_other_004', providerId: 'other-provider-not-in-catalog',
      capabilityId: 'cap-other', consumerId: 'consumer-other', state: 'not_created',
      credentialId: null, credentialRef: null, credentialRefInvalid: false, credentialCreated: false,
      mirrorState: 'none', configSaved: false, saveFailed: false, requiresVerification: false,
      lastErrorCode: null, createdAt: nowIso, updatedAt: nowIso, revision: 5, scope: {}
    };
    env.storage.save({ version: 1, operations: { vop_other_004: other } });
    return other;
  }

  test('CAS 成功后瞬态读取失败：new record 仍成功保存但 cache=null，不丢其他 operation；恢复后读取/其他 operation 正常', function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const other = seedOtherOp(env);
      let failLoad = true;
      const wrappedStorage = Object.assign({}, env.storage, {
        load: function () {
          if (failLoad) throw new Error('injected_transient_read_failure');
          return env.storage.load();
        },
        compareAndSwapOperation: function () {
          return env.storage.compareAndSwapOperation.apply(env.storage, arguments);
        }
      });
      const mgr = env.buildManager({ storage: wrappedStorage });
      const prep = mgr.prepare({ providerId: 'deepseek', scope: h.pilotScope(env.tts, 'deepseek') });
      expect(prep.ok).toBe(true);
      expect(prep.action).toBe('created_operation');
      const newOpId = prep.operation.operationId;
      const docMid = h.readRawDoc(env.store);
      expect(Object.keys(docMid.operations).sort()).toEqual(['vop_other_004', newOpId].sort());
      expect(docMid.operations[newOpId].revision).toBe(1);
      expect(docMid.operations.vop_other_004.revision).toBe(5);
      expect(docMid.operations.vop_other_004.updatedAt).toBe(other.updatedAt);

      // 故障解除：下一次读取必须重读完整持久化文档，而不是使用不完整缓存
      failLoad = false;
      const listed = mgr.list({});
      expect(listed.ok).toBe(true);
      expect(listed.operations.map(function (x) { return x.operationId; }).sort()).toEqual(['vop_other_004', newOpId].sort());
      const gotOther = mgr.get({ operationId: 'vop_other_004' });
      expect(gotOther.ok).toBe(true);
      expect(gotOther.operation.revision).toBe(5);

      // 恢复后其他 operation 可正常创建并保留既有记录
      const prep2 = mgr.prepare({
        providerId: 'deepseek', scope: h.pilotScope(env.tts, 'deepseek'), __forceNew: true
      });
      expect(prep2.ok).toBe(true);
      const docAfter = h.readRawDoc(env.store);
      expect(Object.keys(docAfter.operations).length).toBe(3);
      expect(docAfter.operations.vop_other_004.revision).toBe(5);
      expect(docAfter.operations[prep2.operation.operationId].revision).toBe(1);
      expect(docAfter.operations[newOpId].revision).toBe(1);
    } finally { env.close(); }
  });

  test('CAS 冲突与持久化失败返回语义保持不变，无写入副作用', function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      seedOtherOp(env);
      let mode = 'persist_fail';
      const baseRaw = env.store.getSettingKv('voiceOnlineOperations');
      const wrappedStorage = Object.assign({}, env.storage, {
        compareAndSwapOperation: function () {
          if (mode === 'persist_fail') {
            return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
          }
          if (mode === 'conflict') {
            return { ok: false, saved: false, conflict: true, reasonCode: 'operation_state_changed', current: null };
          }
          return env.storage.compareAndSwapOperation.apply(env.storage, arguments);
        }
      });
      const mgr = env.buildManager({ storage: wrappedStorage });
      const scope = h.pilotScope(env.tts, 'deepseek');
      const fail1 = mgr.prepare({ providerId: 'deepseek', scope: scope });
      expect(fail1.ok).toBe(false);
      expect(fail1.reasonCode).toBe('operation_state_persist_failed');
      expect(env.store.getSettingKv('voiceOnlineOperations')).toBe(baseRaw);
      mode = 'conflict';
      const fail2 = mgr.prepare({ providerId: 'deepseek', scope: scope });
      expect(fail2.ok).toBe(false);
      expect(fail2.reasonCode).toBe('operation_state_changed');
      expect(env.store.getSettingKv('voiceOnlineOperations')).toBe(baseRaw);
      mode = 'ok';
      const ok = mgr.prepare({ providerId: 'deepseek', scope: scope });
      expect(ok.ok).toBe(true);
      const doc = h.readRawDoc(env.store);
      expect(Object.keys(doc.operations).length).toBe(2);
      expect(doc.operations[ok.operation.operationId].revision).toBe(1);
    } finally { env.close(); }
  });
});

describe('Repair 008 / NEW-005：Coordinator 协调存储不可用必须 fail-closed', function () {
  test('store=null / 缺读取方法 / 读取抛错 / 坏数据 → ok:false + deferred/waiting + 候选 defer 且无副作用', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'NEW005' });
    const env = h.createPersistentEnv({ dir: dir });
    try {
      env.registry.insertOperation({
        operationId: 'op_008_coord_unavailable', kind: 'revoke', credentialId: seed.oldCid,
        phase: 'revoke_pending', status: 'in_progress',
        operationSnapshot: { capabilityId: seed.capabilityId, consumerId: seed.primaryConsumerId }
      });
      const credBefore = env.registry.getCredential(seed.oldCid).status;
      const recoverableBefore = env.registry.listRecoverableOperations().length;
      const cases = [
        { name: 'null', store: null, reason: 'operation_state_store_unavailable' },
        { name: 'missing-reader', store: {}, reason: 'operation_state_store_unavailable' },
        { name: 'read-throw', store: { getSettingKv: function () { throw new Error('injected_store_read_throw'); } }, reason: 'operation_state_read_failed' },
        { name: 'bad-json', store: { getSettingKv: function () { return '{not-json'; } }, reason: 'operation_state_parse_failed' },
        { name: 'bad-structure', store: { getSettingKv: function () { return '{"version":1,"operations":[]}'; } }, reason: 'operation_state_corrupt' }
      ];
      for (const c of cases) {
        const coord = createCoordinator({
          registry: env.service.registry,
          store: c.store,
          leaseManager: env.service.leaseManager,
          secretStore: env.service.secretStore,
          now: env.clock.now
        });
        const res = await coord.recoverAllOperations();
        expect(res && res.ok, c.name).toBe(false);
        expect(res.reasonCode, c.name).toBe(c.reason);
        expect(res.deferred, c.name).toBe(true);
        expect(res.waiting, c.name).toBe(true);
        expect(Array.isArray(res.results), c.name).toBe(true);
        expect(res.results.length, c.name).toBe(1);
        const hit = res.results[0];
        expect(hit.operationId, c.name).toBe('op_008_coord_unavailable');
        expect(hit.ok, c.name).toBe(false);
        expect(hit.skipped, c.name).toBe(true);
        expect(hit.deferred, c.name).toBe(true);
        expect(hit.waiting, c.name).toBe(true);
        expect(hit.reasonCode, c.name).toBe(c.reason);
      }
      expect(env.registry.getCredential(seed.oldCid).status).toBe(credBefore);
      expect(env.registry.listRecoverableOperations().length).toBe(recoverableBefore);
    } finally { closeEnvHard(env); }
  });

  test('正常空存储 → ok:true / deferred:false / waiting:false；正常 defer 路径不回归', async function () {
    const dirEmpty = makeDir();
    const envEmpty = h.createPersistentEnv({ dir: dirEmpty });
    try {
      const res = await envEmpty.service.coordinator.recoverAllOperations();
      expect(res.ok).toBe(true);
      expect(res.reasonCode).toBeNull();
      expect(res.deferred).toBe(false);
      expect(res.waiting).toBe(false);
      expect(res.results).toEqual([]);
    } finally { closeEnvHard(envEmpty); }

    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'NEW005-DEFER' });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);
    const env = h.createPersistentEnv({ dir: dir });
    try {
      env.registry.insertOperation({
        operationId: 'op_008_coord_defer', kind: 'revoke', credentialId: seed.oldCid,
        phase: 'revoke_pending', status: 'in_progress',
        operationSnapshot: { capabilityId: seed.capabilityId, consumerId: seed.primaryConsumerId }
      });
      const res = await env.service.coordinator.recoverAllOperations();
      expect(res.ok).toBe(true);
      expect(res.deferred).toBe(false);
      expect(res.waiting).toBe(false);
      const hit = (res.results || []).filter(function (x) { return x.operationId === 'op_008_coord_defer'; })[0];
      expect(hit).toBeTruthy();
      expect(hit.deferred).toBe(true);
      expect(hit.skipped).toBe(true);
      expect(hit.waiting).toBe(true);
      expect(hit.reasonCode).toBe('replace_recovery_pending');
      const st = h.collectState(env, seed.oldOpId, seed.oldCid, seed.consumerIds, seed.capabilityId, seed.primaryConsumerId);
      expect(st.credentials.old.status).toBe('active');
      expect(st.newOperation.completed).toBe(false);
    } finally { closeEnvHard(env); }
  });
});

describe('Repair 008 / NEW-003：runWithRecoveryMutex 同上下文兄弟任务串行与嵌套不死锁', function () {
  const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  test('同一异步上下文并发兄弟任务严格按队列串行，不再因 owned 标记绕过', async function () {
    const events = [];
    const out = await coordination.runWithRecoveryMutex(async function () {
      events.push('parent-start');
      const s1 = coordination.runWithRecoveryMutex(async function () {
        events.push('sib1-start');
        await wait(25);
        events.push('sib1-end');
        return 's1';
      });
      const s2 = coordination.runWithRecoveryMutex(async function () {
        events.push('sib2-start');
        await wait(5);
        events.push('sib2-end');
        return 's2';
      });
      const s3 = coordination.runWithRecoveryMutex(async function () {
        events.push('sib3-start');
        events.push('sib3-end');
        return 's3';
      });
      const vals = await Promise.all([s1, s2, s3]);
      events.push('parent-end');
      return vals;
    });
    expect(out).toEqual(['s1', 's2', 's3']);
    expect(events).toEqual([
      'parent-start',
      'sib1-start', 'sib1-end',
      'sib2-start', 'sib2-end',
      'sib3-start', 'sib3-end',
      'parent-end'
    ]);
  });

  test('合法 awaited 嵌套立即执行不死锁；不同异步上下文仍经全局队列串行', async function () {
    const nestedEvents = [];
    const nested = await coordination.runWithRecoveryMutex(async function () {
      nestedEvents.push('outer-start');
      const inner = await coordination.runWithRecoveryMutex(async function () {
        nestedEvents.push('inner');
        return 'inner-ok';
      });
      nestedEvents.push('outer-end');
      return inner;
    });
    expect(nested).toBe('inner-ok');
    expect(nestedEvents).toEqual(['outer-start', 'inner', 'outer-end']);

    const events = [];
    const p1 = coordination.runWithRecoveryMutex(async function () {
      events.push('A-start');
      await wait(25);
      events.push('A-end');
      return 'A';
    });
    const p2 = coordination.runWithRecoveryMutex(async function () {
      events.push('B-start');
      events.push('B-end');
      return 'B';
    });
    const out = await Promise.all([p1, p2]);
    expect(out).toEqual(['A', 'B']);
    expect(events).toEqual(['A-start', 'A-end', 'B-start', 'B-end']);
  });

  test('兄弟任务异常后队列恢复：后续兄弟与后续全局任务仍执行，不毒化锁', async function () {
    const events = [];
    await coordination.runWithRecoveryMutex(async function () {
      const bad = coordination.runWithRecoveryMutex(async function () {
        events.push('bad');
        await wait(5);
        throw new Error('injected_sibling_boom');
      });
      const good = coordination.runWithRecoveryMutex(async function () {
        events.push('good');
        return 'good-ok';
      });
      await expect(bad).rejects.toThrow('injected_sibling_boom');
      await expect(good).resolves.toBe('good-ok');
    });
    expect(events).toEqual(['bad', 'good']);

    const order = [];
    const topBad = coordination.runWithRecoveryMutex(async function () {
      order.push('top-bad');
      throw new Error('injected_top_boom');
    });
    const topGood = coordination.runWithRecoveryMutex(async function () {
      order.push('top-good');
      return 'top-ok';
    });
    await expect(topBad).rejects.toThrow('injected_top_boom');
    await expect(topGood).resolves.toBe('top-ok');
    expect(order).toEqual(['top-bad', 'top-good']);
  });

  test('源码保留进程内互斥实现（非跨进程锁）与既有安全边界', function () {
    const coordSrc = fs.readFileSync(path.join(ROOT, 'electron', 'voice', 'online-voice-recovery-coordination.js'), 'utf8');
    expect(coordSrc).toContain('new asyncHooks.AsyncLocalStorage()');
    expect(coordSrc).toContain('ownedRecoveryLock.getStore() === true');
    expect(coordSrc).not.toContain('跨进程锁');
  });
});

describe('Repair 008 / NEW-001：启动恢复只读诊断与显式批量重试', function () {
  function makeState(initial) {
    const st = Object.assign({ gate: 'pending', degraded: false, diagnostic: null }, initial || {});
    return st;
  }

  test('真实 pending replace 状态：诊断只读脱敏且不触发恢复；可信/窗口/门闩校验生效', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'NEW001-A' });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);
    const env = h.createPersistentEnv({ dir: dir });
    try {
      let failRead = false;
      const wrappedStorage = Object.assign({}, env.storage, {
        load: function () {
          if (failRead) throw new Error('injected_read_failure');
          return env.storage.load();
        },
        compareAndSwapOperation: function () {
          return env.storage.compareAndSwapOperation.apply(env.storage, arguments);
        }
      });
      const mgr = env.buildManager({ storage: wrappedStorage });
      let recoverCalls = 0;
      let pendingCalls = 0;
      let windowOpen = true;
      const state = makeState({
        gate: 'degraded', degraded: true,
        diagnostic: { reasonCode: 'operation_state_read_failed', retryable: true, degraded: true }
      });
      const ctrl = startupRecovery.createOnlineVoiceStartupRecoveryController({
        isTrustedSender: function (ev) { return !!(ev && ev.trusted === true); },
        isWindowOpen: function () { return windowOpen; },
        getState: function () { return state; },
        setState: function (patch) { if (patch && typeof patch === 'object') Object.assign(state, patch); },
        getPendingSummary: function () { pendingCalls += 1; return mgr.listPendingReplacements(); },
        recoverPending: function () { recoverCalls += 1; return mgr.recoverPendingReplacements(); }
      });

      const rawBefore = env.store.getSettingKv('voiceOnlineOperations');
      const d1 = ctrl.getDiagnostic({ trusted: true });
      expect(d1.ok).toBe(true);
      expect(d1.status).toBe('degraded');
      expect(d1.reasonCode).toBe('operation_state_read_failed');
      expect(d1.retryable).toBe(true);
      expect(d1.degraded).toBe(true);
      expect(d1.pendingCount).toBe(1);
      expect(d1.pending.length).toBe(1);
      const allowedPendingKeys = ['operationId', 'oldOperationId', 'stage', 'orphan', 'completedInvalid'];
      for (const k of Object.keys(d1.pending[0])) expect(allowedPendingKeys).toContain(k);
      expect(JSON.stringify(d1)).not.toContain('sk-GAP');
      expect(JSON.stringify(d1)).not.toContain('oldCredentialId');
      expect(JSON.stringify(d1)).not.toContain('newCredentialId');
      // 只读诊断不触发恢复、不改写持久化
      ctrl.getDiagnostic({ trusted: true });
      expect(recoverCalls).toBe(0);
      expect(pendingCalls).toBeGreaterThanOrEqual(2);
      expect(env.store.getSettingKv('voiceOnlineOperations')).toBe(rawBefore);

      // 不可信发送方拒绝
      const untrustedDiag = ctrl.getDiagnostic({ trusted: false });
      expect(untrustedDiag.ok).toBe(false);
      expect(untrustedDiag.reasonCode).toBe('untrusted_sender');
      expect(await ctrl.retryPending({ trusted: false })).toMatchObject({
        ok: false, status: 'failed', reasonCode: 'untrusted_sender', retryable: false, rejected: true
      });
      expect(recoverCalls).toBe(0);

      // 窗口关闭拒绝
      windowOpen = false;
      const closedRes = await ctrl.retryPending({ trusted: true });
      expect(closedRes.ok).toBe(false);
      expect(closedRes.reasonCode).toBe('main_window_closed');
      expect(closedRes.windowClosed).toBe(true);
      expect(recoverCalls).toBe(0);
      windowOpen = true;

      // 硬失败门闩：不得重试触发恢复
      const failedState = makeState({
        gate: 'failed', degraded: false,
        diagnostic: { reasonCode: 'consistency_failed', retryable: false, degraded: false }
      });
      const ctrlFailed = startupRecovery.createOnlineVoiceStartupRecoveryController({
        isTrustedSender: function () { return true; },
        isWindowOpen: function () { return true; },
        getState: function () { return failedState; },
        setState: function (patch) { Object.assign(failedState, patch); },
        getPendingSummary: function () { return { ok: true, pending: [] }; },
        recoverPending: function () { recoverCalls += 1; return Promise.resolve({ ok: true }); }
      });
      const hardRes = await ctrlFailed.retryPending({ trusted: true });
      expect(hardRes).toMatchObject({ ok: false, status: 'failed', reasonCode: 'consistency_failed', retryable: false });
      expect(recoverCalls).toBe(0);

      // 真实读取失败 → 显式重试 retryable_failure，保持 degraded
      failRead = true;
      const retryFail = await ctrl.retryPending({ trusted: true });
      expect(retryFail.ok).toBe(false);
      expect(retryFail.status).toBe('retryable_failure');
      expect(retryFail.retryable).toBe(true);
      expect(retryFail.reasonCode).toBe('operation_state_read_failed');
      expect(state.gate).toBe('degraded');
      expect(state.degraded).toBe(true);
      expect(state.diagnostic && state.diagnostic.retryable).toBe(true);
      expect(env.store.getSettingKv('voiceOnlineOperations')).toBe(rawBefore);

      // 恢复读取后显式重试成功 → completed + gate ready
      failRead = false;
      const retryOk = await ctrl.retryPending({ trusted: true });
      expect(retryOk.ok).toBe(true);
      expect(retryOk.status).toBe('completed');
      expect(retryOk.recovered).toBe(1);
      expect(state.gate).toBe('ready');
      expect(state.degraded).toBe(false);
      expect(state.diagnostic).toBeNull();
      const dAfter = ctrl.getDiagnostic({ trusted: true });
      expect(dAfter.ok).toBe(true);
      expect(dAfter.status).toBe('ready');
      expect(dAfter.pendingCount).toBe(0);
      expect(dAfter.degraded).toBe(false);
    } finally { closeEnvHard(env); }
  });

  test('重复点击/并发重试合并 inFlight；waiting / retryable_failure / hard failed / 窗口关闭中完成均映射正确', async function () {
    let release;
    const gateP = new Promise(function (r) { release = r; });
    let recoverCalls = 0;
    const state = makeState({ gate: 'degraded', degraded: true, diagnostic: { reasonCode: 'replace_recovery_pending', retryable: true, degraded: true } });
    const ctrl = startupRecovery.createOnlineVoiceStartupRecoveryController({
      isTrustedSender: function () { return true; },
      isWindowOpen: function () { return true; },
      getState: function () { return state; },
      setState: function (patch) { Object.assign(state, patch); },
      getPendingSummary: function () { return { ok: true, pending: [] }; },
      recoverPending: function () { recoverCalls += 1; return gateP; }
    });
    const p1 = ctrl.retryPending({ trusted: true });
    const p2 = ctrl.retryPending({ trusted: true });
    expect(ctrl.isInFlight()).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(recoverCalls).toBe(1);
    release({ ok: true, scanned: 1, recovered: 1, pending: 0, failed: 0, results: [] });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);
    expect(r1.status).toBe('completed');
    expect(recoverCalls).toBe(1);
    expect(ctrl.isInFlight()).toBe(false);

    // waiting
    const waitingState = makeState({ gate: 'degraded', degraded: true, diagnostic: null });
    const ctrlWait = startupRecovery.createOnlineVoiceStartupRecoveryController({
      isTrustedSender: function () { return true; }, isWindowOpen: function () { return true; },
      getState: function () { return waitingState; }, setState: function (patch) { Object.assign(waitingState, patch); },
      getPendingSummary: function () { return { ok: true, pending: [] }; },
      recoverPending: function () { return Promise.resolve({ ok: false, retryable: true, reasonCode: 'replace_recovery_pending', scanned: 1, recovered: 0, pending: 1, failed: 0 }); }
    });
    const wr = await ctrlWait.retryPending({ trusted: true });
    expect(wr.ok).toBe(false);
    expect(wr.status).toBe('waiting');
    expect(wr.retryable).toBe(true);
    expect(waitingState.gate).toBe('degraded');
    expect(waitingState.diagnostic).toMatchObject({ retryable: true, degraded: true });

    // hard failed
    const failState = makeState({ gate: 'degraded', degraded: true, diagnostic: null });
    const ctrlHard = startupRecovery.createOnlineVoiceStartupRecoveryController({
      isTrustedSender: function () { return true; }, isWindowOpen: function () { return true; },
      getState: function () { return failState; }, setState: function (patch) { Object.assign(failState, patch); },
      getPendingSummary: function () { return { ok: true, pending: [] }; },
      recoverPending: function () { return Promise.resolve({ ok: false, retryable: false, reasonCode: 'hard_failure', scanned: 1, recovered: 0, pending: 0, failed: 1 }); }
    });
    const hr = await ctrlHard.retryPending({ trusted: true });
    expect(hr.ok).toBe(false);
    expect(hr.status).toBe('failed');
    expect(hr.retryable).toBe(false);
    expect(failState.gate).toBe('failed');
    expect(failState.degraded).toBe(false);
    expect(failState.diagnostic).toMatchObject({ retryable: false, degraded: false, reasonCode: 'hard_failure' });

    // retryable exception → degraded retryable_failure
    const thrState = makeState({ gate: 'degraded', degraded: true, diagnostic: null });
    const ctrlThrow = startupRecovery.createOnlineVoiceStartupRecoveryController({
      isTrustedSender: function () { return true; }, isWindowOpen: function () { return true; },
      getState: function () { return thrState; }, setState: function (patch) { Object.assign(thrState, patch); },
      getPendingSummary: function () { return { ok: true, pending: [] }; },
      recoverPending: function () { return Promise.reject(new Error('injected_throw')); }
    });
    const tr = await ctrlThrow.retryPending({ trusted: true });
    expect(tr.ok).toBe(false);
    expect(tr.status).toBe('retryable_failure');
    expect(tr.retryable).toBe(true);
    expect(thrState.gate).toBe('degraded');
    expect(thrState.diagnostic).toMatchObject({ retryable: true, degraded: true });

    // 窗口在重试进行中关闭：不崩溃且标记 windowClosed
    let open = true;
    let rel2;
    const closeP = new Promise(function (r) { rel2 = r; });
    const closeState = makeState({ gate: 'degraded', degraded: true, diagnostic: null });
    const ctrlClose = startupRecovery.createOnlineVoiceStartupRecoveryController({
      isTrustedSender: function () { return true; }, isWindowOpen: function () { return open; },
      getState: function () { return closeState; }, setState: function (patch) { Object.assign(closeState, patch); },
      getPendingSummary: function () { return { ok: true, pending: [] }; },
      recoverPending: function () { return closeP; }
    });
    const cp = ctrlClose.retryPending({ trusted: true });
    open = false;
    rel2({ ok: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: [] });
    const cr = await cp;
    expect(cr.ok).toBe(true);
    expect(cr.windowClosed).toBe(true);
    expect(ctrlClose.isInFlight()).toBe(false);
  });

  test('pending 读取失败 → degraded/retryable；pending 项存在即使门闩 ready 也不伪装 ready', function () {
    const state = makeState({ gate: 'ready', degraded: false, diagnostic: null });
    const ctrl = startupRecovery.createOnlineVoiceStartupRecoveryController({
      isTrustedSender: function () { return true; }, isWindowOpen: function () { return true; },
      getState: function () { return state; }, setState: function (patch) { Object.assign(state, patch); },
      getPendingSummary: function () {
        return {
          ok: true,
          pending: [{ operationId: 'vop_1', oldOperationId: 'vop_old', stage: 'prepared', orphan: false, oldCredentialId: 'cid-secret-ish', newCredentialId: 'cid-new' }]
        };
      },
      recoverPending: function () { return Promise.resolve({ ok: true }); }
    });
    const d = ctrl.getDiagnostic({ trusted: true });
    expect(d.ok).toBe(true);
    expect(d.status).toBe('degraded');
    expect(d.reasonCode).toBe('replace_recovery_pending');
    expect(d.pendingCount).toBe(1);
    expect(JSON.stringify(d)).not.toContain('cid-secret-ish');
    expect(JSON.stringify(d)).not.toContain('cid-new');

    const state2 = makeState({ gate: 'ready', degraded: false, diagnostic: null });
    const ctrl2 = startupRecovery.createOnlineVoiceStartupRecoveryController({
      isTrustedSender: function () { return true; }, isWindowOpen: function () { return true; },
      getState: function () { return state2; }, setState: function (patch) { Object.assign(state2, patch); },
      getPendingSummary: function () { return { ok: false, reasonCode: 'operation_state_read_failed', pending: [] }; },
      recoverPending: function () { return Promise.resolve({ ok: true }); }
    });
    const d2 = ctrl2.getDiagnostic({ trusted: true });
    expect(d2.ok).toBe(true);
    expect(d2.status).toBe('degraded');
    expect(d2.reasonCode).toBe('operation_state_read_failed');
    expect(d2.retryable).toBe(true);
    expect(d2.pendingReadOk).toBe(false);
  });

  test('主进程 IPC / Preload / Renderer 接线：只读诊断与仅用户点击触发的显式重试', function () {
    expect(MAIN_SRC).toContain("require('./voice/online-voice-startup-recovery')");
    expect(MAIN_SRC).toContain("_ipc.handle('voice-online:startup-recovery-diagnostic'");
    expect(MAIN_SRC).toContain("_ipc.handle('voice-online:credential-recover-pending'");
    expect(MAIN_SRC).toContain('_onlineStartupRecoveryController.getDiagnostic(_e)');
    expect(MAIN_SRC).toContain('_onlineStartupRecoveryController.retryPending(_e)');
    expect(MAIN_SRC).not.toContain('retryPending(_e, payload)');

    expect(PRELOAD_SRC).toContain("ipcRenderer.invoke('voice-online:startup-recovery-diagnostic')");
    expect(PRELOAD_SRC).toContain("ipcRenderer.invoke('voice-online:credential-recover-pending')");
    expect(PRELOAD_SRC).toContain('voiceOnlineStartupRecoveryDiagnostic');
    expect(PRELOAD_SRC).toContain('voiceOnlineCredentialRecoverPending');

    expect(INDEX_SRC).toContain('id="aiCredStartupRecovery"');
    expect(INDEX_SRC).toContain('id="aiCredStartupRecoveryRetryBtn"');
    expect(INDEX_SRC).toContain('onclick="aiCredRetryStartupRecovery()"');
    expect(INDEX_SRC).toContain('window.aiCredRetryStartupRecovery = function()');
    expect(INDEX_SRC).toContain('voiceOnlineStartupRecoveryDiagnostic');
    expect(INDEX_SRC).toContain('voiceOnlineCredentialRecoverPending');
    expect(INDEX_SRC).toContain('_aiCredRefreshStartupRecovery()');
    // 仅用户点击路径调用显式重试 IPC：index.html 中只应出现在 typeof 检查与调用两处
    const idxMatches = INDEX_SRC.match(/voiceOnlineCredentialRecoverPending/g) || [];
    expect(idxMatches.length).toBe(2);
    // 不引入自动重试定时器
    expect(INDEX_SRC).not.toMatch(/setInterval\([^)]*voiceOnlineCredentialRecoverPending/);
    expect(INDEX_SRC).not.toMatch(/addEventListener\(['"]focus['"][^)]*voiceOnlineCredentialRecoverPending/);
    // 正常 ready 不显示面板，且显示条件限定 degraded/failed/pendingCount
    expect(INDEX_SRC).toContain("var show = (status === 'degraded' || status === 'failed' || pendingCount > 0);");
    expect(INDEX_SRC).toMatch(/if\(!show\)\{\s*_aiCredShowStartupRecoveryPanel\(false, '', false, false\);\s*return;\s*\}/);
  });
});

describe('Repair 008 / NEW-002：initialize 硬失败不得 ready 且门闩不可绕过', function () {
  function extractIife() {
    const iVar = MAIN_SRC.indexOf('let _startupRecoveryFailed = false;');
    expect(iVar).toBeGreaterThan(0);
    const start = MAIN_SRC.lastIndexOf('(async function () {', iVar);
    expect(start).toBeGreaterThan(0);
    const endMarker = '\n  })();';
    const end = MAIN_SRC.indexOf(endMarker, start);
    expect(end).toBeGreaterThan(start);
    return MAIN_SRC.slice(start, end + endMarker.length);
  }
  const IIFE_SRC = extractIife();

  function runIife(opts) {
    const o = opts || {};
    const calls = { createWindow: 0, ensureMainWindow: [], recoveryCalls: 0, reconcileCalls: 0, logs: [] };
    const sandbox = {
      console: console, Promise: Promise, Date: Date,
      logger: {
        info: function (m, x) { calls.logs.push({ level: 'info', m: m, x: x }); },
        warn: function (m, x) { calls.logs.push({ level: 'warn', m: m, x: x }); },
        error: function (m, x) { calls.logs.push({ level: 'error', m: m, x: x }); }
      },
      stageMark: function () {},
      __dirname: ROOT,
      createWindow: function () { calls.createWindow += 1; return { fake: true }; },
      ensureMainWindow: function (src) { calls.ensureMainWindow.push(src); },
      startupRecoveryGate: 'pending',
      startupRecoveryPendingRequest: false,
      startupRecoveryDegraded: false,
      startupRecoveryDiagnostic: null,
      aiCredentialService: null,
      voiceLegacyCredentialStore: null,
      ipcMain: {},
      secrets: { getApiKey: function () { return null; } },
      store: { getSettings: function () { return { provider: 'deepseek' }; } },
      mainWindow: null,
      setAiCredentialService: function () {},
      applyAiCredentialRefChange: function () { return { ok: true }; },
      readLegacyVoiceStatusFromStore: function () { return { configured: false }; },
      reconcileVoiceAiCredentialRefs: async function () {
        calls.reconcileCalls += 1;
        return { ok: true, updated: 0, mismatches: 0, mismatchProviders: [] };
      },
      createAiCredentialService: function () {
        const initRes = o.aiInit || { ok: true, reasonCode: 'ok' };
        return {
          available: true,
          initialize: async function () {
            if (o.initializeThrow) throw new Error('injected_initialize_throw');
            return initRes;
          },
          registerIpc: function () {},
          getInitResult: function () { return initRes; }
        };
      },
      require: function (id) {
        if (id === './voice/credentials') {
          return { createVoiceCredentialStore: function () { return { getApiKey: function () { return null; } }; } };
        }
        throw new Error('unexpected require: ' + id);
      },
      onlineVoicePendingReplaceRecovery: async function () {
        calls.recoveryCalls += 1;
        if (o.recoveryThrow) throw new Error('injected_recovery_throw');
        return o.recoveryResult || { ok: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: [] };
      }
    };
    vm.createContext(sandbox);
    const p = vm.runInContext('var __iifePromise = ' + IIFE_SRC + '; __iifePromise;', sandbox);
    return p.then(function () { return { sb: sandbox, calls: calls }; });
  }

  test('registry_unavailable（非可重试）→ failed，不建窗，不执行自动恢复/对账', async function () {
    const r = await runIife({ aiInit: { ok: false, reasonCode: 'registry_unavailable' } });
    expect(r.sb.startupRecoveryGate).toBe('failed');
    expect(r.sb.startupRecoveryDegraded).toBe(false);
    expect(r.calls.createWindow).toBe(0);
    expect(r.calls.recoveryCalls).toBe(0);
    expect(r.calls.reconcileCalls).toBe(0);
    expect(r.sb.startupRecoveryDiagnostic).toBeTruthy();
    expect(r.sb.startupRecoveryDiagnostic.reasonCode).toBe('registry_unavailable');
    expect(r.sb.startupRecoveryDiagnostic.retryable).toBe(false);
  });

  test('consistency_failed → failed，不建窗，保留诊断，无副作用', async function () {
    const r = await runIife({ aiInit: { ok: false, reasonCode: 'consistency_failed' } });
    expect(r.sb.startupRecoveryGate).toBe('failed');
    expect(r.calls.createWindow).toBe(0);
    expect(r.calls.recoveryCalls).toBe(0);
    expect(r.calls.reconcileCalls).toBe(0);
    expect(r.sb.startupRecoveryDiagnostic.reasonCode).toBe('consistency_failed');
    expect(r.sb.startupRecoveryDiagnostic.retryable).toBe(false);
  });

  test('可重试 initialize 失败 → degraded，保留脱敏诊断，允许安全降级建窗但不自动重试恢复', async function () {
    const r = await runIife({ aiInit: { ok: false, reasonCode: 'operation_state_read_failed', retryable: true } });
    expect(r.sb.startupRecoveryGate).toBe('degraded');
    expect(r.sb.startupRecoveryDegraded).toBe(true);
    expect(r.calls.createWindow).toBe(1);
    expect(r.calls.recoveryCalls).toBe(0);
    expect(r.calls.reconcileCalls).toBe(0);
    expect(r.sb.startupRecoveryDiagnostic).toMatchObject({
      reasonCode: 'operation_state_read_failed', retryable: true, degraded: true,
      retryAction: 'voice-online:credential-recover-pending'
    });
  });

  test('initialize 抛错 → failed，不建窗；恢复扫描异常在可重试时 degraded、硬失败时 failed', async function () {
    const r1 = await runIife({ initializeThrow: true });
    expect(r1.sb.startupRecoveryGate).toBe('failed');
    expect(r1.calls.createWindow).toBe(0);
    expect(r1.calls.recoveryCalls).toBe(0);
    expect(r1.sb.startupRecoveryDiagnostic.retryable).toBe(false);

    const r2 = await runIife({ recoveryThrow: true });
    expect(r2.sb.startupRecoveryGate).toBe('failed');
    expect(r2.calls.createWindow).toBe(0);

    const r3 = await runIife({ recoveryResult: { ok: false, reasonCode: 'operation_state_read_failed', retryable: true, readFailed: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: [] } });
    expect(r3.sb.startupRecoveryGate).toBe('degraded');
    expect(r3.calls.createWindow).toBe(1);
    expect(r3.calls.recoveryCalls).toBe(1);
  });

  function extractFunction(name) {
    const header = 'function ' + name + '(';
    const start = MAIN_SRC.indexOf(header);
    expect(start).toBeGreaterThan(0);
    let i = MAIN_SRC.indexOf('{', start);
    let depth = 0;
    for (; i < MAIN_SRC.length; i++) {
      if (MAIN_SRC[i] === '{') depth++;
      else if (MAIN_SRC[i] === '}') { depth--; if (depth === 0) { i++; break; } }
    }
    return MAIN_SRC.slice(start, i);
  }

  test('failed 门闩不可绕过：ensureMainWindow 拒绝并挂起；createWindow 直调抛门闩错误', function () {
    const ensureFn = extractFunction('ensureMainWindow');
    const created = [];
    const sb = {
      module: { exports: {} }, __created: created,
      logger: { warn: function () {}, info: function () {}, error: function () {} },
      setTimeout: setTimeout
    };
    vm.runInNewContext([
      'var bootAborted = false;',
      'var startupRecoveryGate = "failed";',
      'var startupRecoveryPendingRequest = false;',
      'var mainWindowCreating = false;',
      'var mainWindow = null;',
      ensureFn,
      'function createWindow() { __created.push(1); return { fake: true }; }',
      'module.exports = { ensureMainWindow: ensureMainWindow, getPending: function () { return startupRecoveryPendingRequest; } };'
    ].join('\n'), sb);
    expect(sb.module.exports.ensureMainWindow('second-instance')).toBe(false);
    expect(sb.module.exports.ensureMainWindow('activate')).toBe(false);
    expect(created.length).toBe(0);
    expect(sb.module.exports.getPending()).toBe(true);

    const createFn = extractFunction('createWindow');
    const winCalls = [];
    const sb2 = {
      module: { exports: {} },
      BrowserWindow: function () { winCalls.push(1); throw new Error('should not construct'); },
      logger: { warn: function () {}, info: function () {}, error: function () {} }
    };
    vm.runInNewContext([
      'var bootAborted = false;',
      'var startupRecoveryGate = "failed";',
      createFn,
      'module.exports = createWindow;'
    ].join('\n'), sb2);
    let err = null;
    try { sb2.module.exports(); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('STARTUP_RECOVERY_GATE_BLOCKED');
    expect(winCalls.length).toBe(0);
  });

  test('main.js 源码保留既有门闩断言与 second-instance/activate 统一入口，且失败路径不落入 ready', function () {
    expect(MAIN_SRC).toContain("startupRecoveryGate = _startupRecoveryFailed ? 'failed' : 'ready';");
    expect(MAIN_SRC).toContain("startupRecoveryGate === 'ready' && _startupRecoveryRetryPending");
    expect(MAIN_SRC).toContain("startupRecoveryGate = 'degraded';");
    expect(MAIN_SRC).toContain("if (_startupRecoveryFailed) {");
    expect(MAIN_SRC).toContain('ensureMainWindow(\'second-instance\')');
    expect(MAIN_SRC).toContain('ensureMainWindow(\'activate\')');
    const iInit = MAIN_SRC.indexOf('const aiInit = await aiCredentialService.initialize();');
    const iFailed = MAIN_SRC.indexOf('if (_startupRecoveryFailed) {', iInit);
    const iCreate = MAIN_SRC.indexOf('  createWindow();', iFailed);
    const iReturn = MAIN_SRC.indexOf('return;', iFailed);
    expect(iInit).toBeGreaterThan(0);
    expect(iFailed).toBeGreaterThan(iInit);
    expect(iReturn).toBeGreaterThan(iFailed);
    expect(iCreate).toBeGreaterThan(iReturn);
  });
});
