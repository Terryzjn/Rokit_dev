// P2-3 综合整改 005 专项测试（崩溃恢复闭环、跨 Manager 原子 CAS、启动接线）
//
// 全部离线：真实 SQLite Store + 真实 ai/service + registry + coordinator；
// 真实独立 Node 子进程执行故障注入（process.exit）与跨进程双 Manager 并发 CAS；
// main.js 启动恢复 runner / IPC 通过源码切片在 vm sandbox 中执行（仅为 VM sandbox 等效，
// 不等同于真实 Electron 实机）。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn, spawnSync } = require('child_process');
const h = require('./helpers/repair-005-env');
const registryMod = require('../electron/ai/registry');

const ROOT = path.join(__dirname, '..');
const CHILD = path.join(__dirname, 'helpers', 'repair-005-child.js');
const CAS_WORKER = path.join(__dirname, 'helpers', 'repair-005-cas-worker.js');

const tmpDirs = [];
function makeDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-repair005-'));
  tmpDirs.push(d);
  return d;
}
afterAll(function () {
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_e) {}
  }
});

function deferred() {
  let resolve, reject;
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
  return { promise: promise, resolve: resolve, reject: reject };
}
const tick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };
async function flush(n) { for (let i = 0; i < (n || 5); i++) await tick(); }
async function waitFor(fn, ms) {
  const end = Date.now() + (ms || 6000);
  while (Date.now() < end) {
    let v = null;
    try { v = fn(); } catch (_e) { v = null; }
    if (v) return v;
    await new Promise(function (r) { setTimeout(r, 15); });
  }
  throw new Error('waitFor timeout');
}

let specSeq = 0;
function writeSpec(dir, spec) {
  specSeq += 1;
  const p = path.join(dir, 'spec-' + specSeq + '.json');
  fs.writeFileSync(p, JSON.stringify(spec), 'utf8');
  return p;
}

function parseResult(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].indexOf('__RESULT__') === 0) {
      return JSON.parse(lines[i].slice('__RESULT__'.length));
    }
  }
  return null;
}

function runWorker(dir, spec) {
  const specPath = writeSpec(dir, spec);
  const r = spawnSync(process.execPath, [CHILD, specPath], {
    cwd: ROOT, encoding: 'utf8', timeout: 90000
  });
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout,
    stderr: r.stderr,
    result: parseResult(r.stdout)
  };
}

function seedOld(dir, opts) {
  opts = opts || {};
  const providerId = opts.providerId || 'deepseek';
  const env = h.createPersistentEnv({ dir: dir });
  const mgr = env.buildManager();
  const scope = h.pilotScope(env.tts, providerId);
  const info = env.tts.getProviderCapabilityInfo(providerId);
  const prep = mgr.prepare({ providerId: providerId, scope: scope });
  if (prep.ok !== true) throw new Error('seed prepare failed: ' + prep.reasonCode);
  // prepare/create 同步/异步：createCredential 为 Promise
  return Promise.resolve(mgr.createCredential({
    operationId: prep.operation.operationId,
    newSecret: opts.secret || 'sk-R005-OLD-0123456789'
  })).then(function (created) {
    if (!created || created.ok !== true) throw new Error('seed create failed: ' + (created && created.reasonCode));
    const oldCid = created.credentialId;
    const consumerIds = [info.consumerId];
    for (const extra of (opts.extras || [])) {
      env.registry.bindConsumer({
        consumerId: extra,
        capabilityId: info.capabilityId,
        providerId: providerId,
        credentialId: oldCid,
        issuer: info.issuer
      });
      consumerIds.push(extra);
    }
    const out = {
      providerId: providerId,
      oldOpId: prep.operation.operationId,
      oldCid: oldCid,
      scope: scope,
      capabilityId: info.capabilityId,
      primaryConsumerId: info.consumerId,
      consumerIds: consumerIds,
      extras: opts.extras || [],
      newSecret: 'sk-R005-NEW-' + (opts.tag || 'X') + '-0123456789'
    };
    env.close();
    return out;
  });
}

function crashSpec(seed, scenario, mode) {
  return {
    dir: seed.dir,
    mode: mode || 'replace-crash',
    scenario: scenario,
    providerId: seed.providerId,
    oldOpId: seed.oldOpId,
    oldCid: seed.oldCid,
    scope: seed.scope,
    capabilityId: seed.capabilityId,
    primaryConsumerId: seed.primaryConsumerId,
    consumerIds: seed.consumerIds,
    newSecret: seed.newSecret
  };
}

function recoverSpec(seed, extra) {
  return Object.assign({
    dir: seed.dir,
    mode: 'recover',
    providerId: seed.providerId,
    oldOpId: seed.oldOpId,
    oldCid: seed.oldCid,
    capabilityId: seed.capabilityId,
    primaryConsumerId: seed.primaryConsumerId,
    consumerIds: seed.consumerIds
  }, extra || {});
}

function stripVolatile(state) {
  return JSON.stringify({
    credentials: state.credentials,
    bindings: state.bindings,
    oldOperation: state.oldOperation,
    newOperation: state.newOperation,
    oldBinding: state.oldBinding,
    allOperations: state.allOperations
  });
}

describe('P0-2 真实进程故障注入与启动恢复（独立 Node 子进程 + 共享 SQLite）', function () {
  test('① 快照持久化前崩溃：仅遗留孤立 prepared 新操作，启动恢复安全丢弃且不触碰旧凭据/旧绑定', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'S1' });
    seed.dir = dir;
    const crash = runWorker(dir, crashSpec(seed, 'snapshot_before'));
    expect(crash.status).toBe(41);
    expect(crash.stderr).toContain('fault snapshot_before');

    const rec = runWorker(dir, recoverSpec(seed));
    expect(rec.status).toBe(0);
    expect(rec.result).toBeTruthy();
    expect(rec.result.listedBefore.pending.length).toBe(1);
    expect(rec.result.listedBefore.pending[0].orphan).toBe(true);
    expect(rec.result.first.scanned).toBe(1);
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.recovered).toBe(1);
    expect(rec.result.first.results[0].action).toBe('discarded_prepared');
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.newOperation).toBeTruthy();
    expect(after.newOperation.state).toBe('terminated');
    expect(after.newOperation.stage).toBeNull();
    expect(after.oldOperation.state).not.toBe('terminated');
    // 第二次恢复幂等：无待恢复项，revision 不变
    expect(rec.result.second.scanned).toBe(0);
    expect(stripVolatile(rec.result.afterSecond)).toBe(stripVolatile(after));
  });

  test('② 快照持久化后、旧凭据操作前崩溃：恢复回滚新操作并确认旧凭据 active/旧绑定有效', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'S2' });
    seed.dir = dir;
    const crash = runWorker(dir, crashSpec(seed, 'snapshot_after'));
    expect(crash.status).toBe(42);

    const rec = runWorker(dir, recoverSpec(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.listedBefore.pending.length).toBe(1);
    expect(rec.result.first.scanned).toBe(1);
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.recovered).toBe(1);
    expect(rec.result.first.results[0].action).toBe('restored');
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.newOperation.state).toBe('terminated');
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    expect(after.newOperation.rolledBack).toBe(true);
    expect(after.oldOperation.state).not.toBe('terminated');
    expect(rec.result.second.scanned).toBe(0);
    expect(stripVolatile(rec.result.afterSecond)).toBe(stripVolatile(after));
  });

  test('③ 旧凭据操作中途崩溃：旧凭据已 revoked（非 active）→ 恢复前向收敛，不回滚有效新凭据', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'S3' });
    seed.dir = dir;
    const crash = runWorker(dir, crashSpec(seed, 'old_op_midway'));
    expect(crash.status).toBe(43);

    const rec = runWorker(dir, recoverSpec(seed));
    expect(rec.status).toBe(0);
    const crashedState = rec.result.before;
    expect(crashedState.credentials.old.status).toBe('revoked');
    expect(crashedState.credentials.new.status).toBe('active');
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.recovered).toBe(1);
    expect(rec.result.first.results[0].action).toBe('replaced');
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('deleted');
    expect(after.credentials.new.status).toBe('active');
    expect(after.oldBinding).toBe(after.credentials.newId);
    expect(after.oldOperation.state).toBe('terminated');
    expect(after.newOperation.stage).toBe('committed');
    expect(after.newOperation.completed).toBe(true);
    expect(after.newOperation.state).toBe('mirror_succeeded');
    // 幂等：第二次恢复不扫描/不覆盖新状态
    expect(rec.result.second.scanned).toBe(0);
    expect(stripVolatile(rec.result.afterSecond)).toBe(stripVolatile(after));
    expect(rec.result.afterSecond.newOperation.revision).toBe(after.newOperation.revision);
  });

  test('④ 新凭据创建后崩溃（旧凭据仍 active）→ 回滚新凭据（经 service.bind 恢复旧绑定）并恢复旧记录', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'S4', extras: ['extra-tts-consumer'] });
    seed.dir = dir;
    const crash = runWorker(dir, crashSpec(seed, 'new_created'));
    expect(crash.status).toBe(44);

    const rec = runWorker(dir, recoverSpec(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.before.credentials.old.status).toBe('active');
    expect(rec.result.before.credentials.new.status).toBe('active');
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.recovered).toBe(1);
    expect(rec.result.first.results[0].action).toBe('restored');
    expect(rec.result.serviceBindCalls).toBeGreaterThanOrEqual(1);
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.credentials.new.status).toBe('deleted');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.bindings['extra-tts-consumer']).toBe(seed.oldCid);
    expect(after.newOperation.state).toBe('terminated');
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    expect(after.oldOperation.state).not.toBe('terminated');
    expect(rec.result.second.scanned).toBe(0);
    expect(stripVolatile(rec.result.afterSecond)).toBe(stripVolatile(after));
  });

  test('⑤ 新凭据回滚中途崩溃（新凭据已 revoke 未 delete）→ 启动恢复删除新凭据并恢复旧绑定/旧记录', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'S5', extras: ['extra-a'] });
    seed.dir = dir;
    const crash = runWorker(dir, crashSpec(seed, 'rollback_midway'));
    expect(crash.status).toBe(45);

    const rec = runWorker(dir, recoverSpec(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.before.credentials.old.status).toBe('active');
    expect(rec.result.before.credentials.new.status).toBe('revoked');
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.results[0].action).toBe('restored');
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.credentials.new.status).toBe('deleted');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.bindings['extra-a']).toBe(seed.oldCid);
    expect(after.newOperation.state).toBe('terminated');
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    expect(rec.result.second.scanned).toBe(0);
    expect(stripVolatile(rec.result.afterSecond)).toBe(stripVolatile(after));
  });

  test('⑥ 旧绑定恢复中途崩溃（多 consumer）+ 第二进程禁用 service.bind → 强制走 registry.bindConsumer 完成恢复', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'S6', extras: ['extra-a', 'extra-b'] });
    seed.dir = dir;
    const crash = runWorker(dir, crashSpec(seed, 'old_binding_midway'));
    expect(crash.status).toBe(46);

    const rec = runWorker(dir, recoverSpec(seed, { disableServiceBind: true }));
    expect(rec.status).toBe(0);
    const crashed = rec.result.before;
    expect(crashed.oldOperation.state).not.toBe('terminated');
    expect(crashed.bindings['extra-a']).not.toBe(seed.oldCid);
    expect(crashed.bindings['extra-b']).not.toBe(seed.oldCid);
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.recovered).toBe(1);
    expect(rec.result.first.results[0].action).toBe('restored');
    expect(rec.result.serviceBindCalls).toBe(0);
    expect(rec.result.registryBindCalls).toBeGreaterThanOrEqual(2);
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.credentials.new.status).toBe('deleted');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.bindings['extra-a']).toBe(seed.oldCid);
    expect(after.bindings['extra-b']).toBe(seed.oldCid);
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    expect(rec.result.second.scanned).toBe(0);
    expect(stripVolatile(rec.result.afterSecond)).toBe(stripVolatile(after));
  });

  test('⑦ 恢复完成后再次重启：第三进程扫描 0 项、不覆盖 revision、凭据与绑定保持收敛', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'S7' });
    seed.dir = dir;
    const crash = runWorker(dir, crashSpec(seed, 'old_op_midway'));
    expect(crash.status).toBe(43);
    const rec = runWorker(dir, recoverSpec(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.recovered).toBe(1);
    const recovered = rec.result.afterFirst;
    expect(recovered.newOperation.stage).toBe('committed');

    const again = runWorker(dir, recoverSpec(seed, { mode: 'verify' }));
    expect(again.status).toBe(0);
    expect(again.result.listedBefore.pending.length).toBe(0);
    expect(again.result.first.scanned).toBe(0);
    expect(again.result.first.recovered).toBe(0);
    expect(again.result.first.failed).toBe(0);
    expect(again.result.second.scanned).toBe(0);
    expect(again.result.afterFirst.newOperation.revision).toBe(recovered.newOperation.revision);
    expect(again.result.afterSecond.newOperation.revision).toBe(recovered.newOperation.revision);
    expect(again.result.afterFirst.oldOperation.revision).toBe(recovered.oldOperation.revision);
    expect(stripVolatile(again.result.before)).toBe(stripVolatile(recovered));
    expect(stripVolatile(again.result.afterFirst)).toBe(stripVolatile(recovered));
    expect(stripVolatile(again.result.afterSecond)).toBe(stripVolatile(recovered));
  });

  test('恢复失败保留可重试状态：新凭据删除失败 → failed_pending_recovery/rolling_back_partial；修复后重试成功且幂等', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'SR' });
    seed.dir = dir;
    const crash = runWorker(dir, crashSpec(seed, 'new_created'));
    expect(crash.status).toBe(44);

    const failedRec = runWorker(dir, recoverSpec(seed, { disableDelete: true }));
    expect(failedRec.status).toBe(0);
    expect(failedRec.result.first.ok).toBe(false);
    expect(failedRec.result.first.scanned).toBe(1);
    expect(failedRec.result.first.pending).toBe(1);
    expect(failedRec.result.first.failed).toBe(0);
    expect(failedRec.result.first.results[0].ok).toBe(false);
    expect(failedRec.result.first.results[0].retryable).toBe(true);
    const mid = failedRec.result.afterFirst;
    expect(mid.credentials.old.status).toBe('active');
    expect(mid.credentials.new.status).not.toBe('deleted');
    expect(mid.newOperation.state).toBe('failed_pending_recovery');
    expect(mid.newOperation.stage).toBe('rolling_back_partial');
    expect(mid.newOperation.completed).toBe(false);
    expect(mid.newOperation.requiresVerification).toBe(true);
    expect(mid.oldBinding).toBe(seed.oldCid);

    const fixed = runWorker(dir, recoverSpec(seed));
    expect(fixed.status).toBe(0);
    expect(fixed.result.listedBefore.pending.length).toBe(1);
    expect(fixed.result.first.ok).toBe(true);
    expect(fixed.result.first.recovered).toBe(1);
    expect(fixed.result.first.results[0].action).toBe('restored');
    const after = fixed.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.credentials.new.status).toBe('deleted');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.newOperation.state).toBe('terminated');
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    expect(fixed.result.second.scanned).toBe(0);
    expect(stripVolatile(fixed.result.afterSecond)).toBe(stripVolatile(after));
  }, 120000);
});

function runCasWorker(spec) {
  return new Promise(function (resolve) {
    const p = spawn(process.execPath, [CAS_WORKER, writeSpec(spec.dir, spec)], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    p.stderr.on('data', function (d) { stderr += String(d); });
    p.on('close', function (code) { resolve({ code: code, stderr: stderr }); });
  });
}

async function seedOperationForCas(env, tag, providerId) {
  const pid = providerId || 'deepseek';
  const mgr = env.buildManager();
  const scope = h.pilotScope(env.tts, pid);
  const prep = mgr.prepare({ providerId: pid, scope: scope, __forceNew: true, label: tag });
  if (prep.ok !== true) throw new Error('cas seed prepare failed: ' + prep.reasonCode);
  const created = await mgr.createCredential({
    operationId: prep.operation.operationId,
    newSecret: 'sk-R005-CAS-' + tag + '-0123456789'
  });
  if (!created || created.ok !== true) throw new Error('cas seed create failed: ' + (created && created.reasonCode));
  return {
    opId: prep.operation.operationId,
    scope: scope,
    revision: created.operation.revision,
    credentialRef: created.credentialRef ? { credentialId: created.credentialRef.credentialId, issuer: created.credentialRef.issuer } : null,
    credentialId: created.credentialId,
    providerId: pid
  };
}

describe('P0-3 跨 Manager 原子 CAS 并发（独立 Node 进程 + barrier + 共享 SQLite）', function () {
  test('双 Manager 同时提交同一 operation 的不同状态（6 轮）：仅一个成功、失败者 operation_state_changed、无陈旧覆盖', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    const pilots = ['deepseek', 'aliyun-qwen', 'openai-gpt', 'google-gemini', 'siliconflow', 'volc-doubao'];
    try {
      for (let round = 1; round <= 6; round++) {
        const seeded = await seedOperationForCas(env, 'cas-round-' + round, pilots[round - 1]);
        const barrierDir = path.join(dir, 'barrier-mix-' + round);
        const resultA = path.join(dir, 'result-mix-' + round + '-a.json');
        const resultB = path.join(dir, 'result-mix-' + round + '-b.json');
        const key = 'mix' + round;
        const base = {
          dir: dir, opId: seeded.opId, barrierDir: barrierDir, barrierKey: key, otherAction: ''
        };
        const specA = Object.assign({}, base, {
          action: 'markConfigSaved', otherAction: 'markSaveFailed', resultPath: resultA,
          credentialRef: seeded.credentialRef
        });
        const specB = Object.assign({}, base, {
          action: 'markSaveFailed', otherAction: 'markConfigSaved', resultPath: resultB
        });
        const [ra, rb] = await Promise.all([runCasWorker(specA), runCasWorker(specB)]);
        expect(ra.code).toBe(0);
        expect(rb.code).toBe(0);
        const va = JSON.parse(fs.readFileSync(resultA, 'utf8'));
        const vb = JSON.parse(fs.readFileSync(resultB, 'utf8'));
        const wins = [va, vb].filter(function (x) { return x.ok === true; });
        const loses = [va, vb].filter(function (x) { return x.ok !== true; });
        expect(wins.length).toBe(1);
        expect(loses.length).toBe(1);
        expect(loses[0].reasonCode).toBe('operation_state_changed');
        expect(loses[0].conflict).toBe(true);
        const winnerState = wins[0].action === 'markConfigSaved' ? 'config_saved' : 'failed_pending_recovery';
        expect(wins[0].persisted.revision).toBe(seeded.revision + 1);
        expect(wins[0].persisted.state).toBe(winnerState);
        // 持久化仅一个有效后继版本：无 revision 跳跃/双写
        const doc = h.readRawDoc(env.store);
        const stored = doc.operations[seeded.opId];
        expect(stored.revision).toBe(seeded.revision + 1);
        expect(stored.state).toBe(winnerState);
        // 失败者不能覆盖成功者：再次读取仍为获胜状态
        const freshEnv = h.createPersistentEnv({ dir: dir });
        try {
          const freshMgr = freshEnv.buildManager();
          const read = freshMgr.get({ operationId: seeded.opId });
          expect(read.ok).toBe(true);
          expect(read.operation.revision).toBe(seeded.revision + 1);
          expect(read.operation.state).toBe(winnerState);
        } finally { freshEnv.close(); }
      }
    } finally { env.close(); }
  }, 120000);

  test('双 Manager 同时 markConfigSaved（不同 credentialRef，3 轮）：仅一个成功，持久化 credentialRef 与获胜者一致', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const otherCred = await seedOperationForCas(env, 'cas-same-other', 'aliyun-qwen');
      for (let round = 1; round <= 3; round++) {
        const seeded = await seedOperationForCas(env, 'cas-same-' + round);
        const barrierDir = path.join(dir, 'barrier-same-' + round);
        const resultA = path.join(dir, 'result-same-' + round + '-a.json');
        const resultB = path.join(dir, 'result-same-' + round + '-b.json');
        const key = 'same' + round;
        const specA = {
          dir: dir, opId: seeded.opId, barrierDir: barrierDir, barrierKey: key,
          action: 'markConfigSaved', otherAction: 'markConfigSaved',
          tag: 'w1', otherTag: 'w2', resultPath: resultA,
          credentialRef: seeded.credentialRef
        };
        const specB = {
          dir: dir, opId: seeded.opId, barrierDir: barrierDir, barrierKey: key,
          action: 'markConfigSaved', otherAction: 'markConfigSaved',
          tag: 'w2', otherTag: 'w1', resultPath: resultB,
          credentialRef: otherCred.credentialRef
        };
        const [ra, rb] = await Promise.all([runCasWorker(specA), runCasWorker(specB)]);
        expect(ra.code).toBe(0);
        expect(rb.code).toBe(0);
        const va = JSON.parse(fs.readFileSync(resultA, 'utf8'));
        const vb = JSON.parse(fs.readFileSync(resultB, 'utf8'));
        const wins = [va, vb].filter(function (x) { return x.ok === true; });
        const loses = [va, vb].filter(function (x) { return x.ok !== true; });
        expect(wins.length).toBe(1);
        expect(loses.length).toBe(1);
        expect(loses[0].reasonCode).toBe('operation_state_changed');
        const doc = h.readRawDoc(env.store);
        const stored = doc.operations[seeded.opId];
        expect(stored.revision).toBe(seeded.revision + 1);
        expect(stored.state).toBe('config_saved');
        expect(stored.credentialRef.credentialId).toBe(wins[0].persisted.credentialRefId);
      }
    } finally { env.close(); }
  }, 120000);

  test('不同 operationId 并行提交（3 轮）：互不阻塞，同一文档内两个 operation 均成功且各自 revision +1', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      for (let round = 1; round <= 3; round++) {
        const op1 = await seedOperationForCas(env, 'cas-par-' + round + '-1');
        const op2 = await seedOperationForCas(env, 'cas-par-' + round + '-2', 'aliyun-qwen');
        const barrierDir = path.join(dir, 'barrier-par-' + round);
        const r1 = path.join(dir, 'result-par-' + round + '-1.json');
        const r2 = path.join(dir, 'result-par-' + round + '-2.json');
        const key = 'par' + round;
        const spec1 = {
          dir: dir, opId: op1.opId, barrierDir: barrierDir, barrierKey: key,
          action: 'markConfigSaved', otherAction: 'markConfigSaved',
          tag: 'op1', otherTag: 'op2', resultPath: r1,
          credentialRef: op1.credentialRef
        };
        const spec2 = {
          dir: dir, opId: op2.opId, barrierDir: barrierDir, barrierKey: key,
          action: 'markConfigSaved', otherAction: 'markConfigSaved',
          tag: 'op2', otherTag: 'op1', resultPath: r2,
          credentialRef: op2.credentialRef
        };
        const [ra, rb] = await Promise.all([runCasWorker(spec1), runCasWorker(spec2)]);
        expect(ra.code).toBe(0);
        expect(rb.code).toBe(0);
        const va = JSON.parse(fs.readFileSync(r1, 'utf8'));
        const vb = JSON.parse(fs.readFileSync(r2, 'utf8'));
        expect(va.ok).toBe(true);
        expect(vb.ok).toBe(true);
        const doc = h.readRawDoc(env.store);
        expect(doc.operations[op1.opId].state).toBe('config_saved');
        expect(doc.operations[op1.opId].revision).toBe(op1.revision + 1);
        expect(doc.operations[op2.opId].state).toBe('config_saved');
        expect(doc.operations[op2.opId].revision).toBe(op2.revision + 1);
      }
    } finally { env.close(); }
  }, 120000);
});

const mainSrcFull = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');

function buildStartupRunnerSandbox(getMgr) {
  const start = mainSrcFull.indexOf('onlineVoicePendingReplaceRecovery = function () {');
  const end = mainSrcFull.indexOf('var _ONLINE_SAVE_ID_RE', start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const code = mainSrcFull.slice(start, end);
  const logs = [];
  const sb = {
    console: console,
    Promise: Promise,
    logger: {
      info: function (m, o) { logs.push({ level: 'info', m: m, o: o }); },
      warn: function (m, o) { logs.push({ level: 'warn', m: m, o: o }); }
    },
    _getOnlineVoiceOpManager: getMgr,
    onlineVoicePendingReplaceRecovery: null
  };
  vm.createContext(sb);
  vm.runInContext(code, sb);
  return { sb: sb, logs: logs };
}

function buildMainSandbox(env) {
  const start = mainSrcFull.indexOf('var _ONLINE_SAVE_ID_RE');
  const end = mainSrcFull.indexOf("_ipc.handle('voice-engine:list'", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const gateCode = mainSrcFull.slice(start, end);
  const handlers = {};
  const tts = env.tts;
  const mainSvc = {
    getProviderCapabilityInfo: function (pid) { return tts.getProviderCapabilityInfo(pid); },
    resolveSaveContext: function (pid, cfg, scope) { return tts.resolveSaveContext(pid, cfg, scope); },
    listOnlineEngines: function () { return tts.listOnlineEngines(); }
  };
  const testMainWindow = { webContents: {}, isDestroyed: function () { return false; } };
  const sb = {
    console: console,
    crypto: require('crypto'),
    aiCredentialService: { registry: env.registry },
    // Repair 009 / N-A：VM 切片夹具提供主进程权威 gate 与可信窗口。
    startupRecoveryGate: 'ready',
    startupRecoveryDegraded: false,
    mainWindow: testMainWindow,
    _ipc: { handle: function (name, fn) { handlers[name] = fn; } },
    _getOnlineTtsService: function () { return mainSvc; },
    _getOnlineVoiceOpManager: function () { return env.buildManager(); },
    require: function (id) {
      if (id === './ai/registry') return registryMod;
      throw new Error('unexpected require in gate sandbox: ' + id);
    }
  };
  vm.createContext(sb);
  vm.runInContext(gateCode, sb);
  return {
    invoke: async function (name, payload) {
      const fn = handlers[name];
      if (typeof fn !== 'function') throw new Error('missing handler ' + name);
      return await fn({ sender: testMainWindow.webContents }, payload);
    }
  };
}

describe('第四步：启动接线 / recoverReplace IPC 暴露（VM sandbox 等效，非真实 Electron 实机）', function () {
  test('启动恢复 runner 接入真实 app.whenReady 调用链（源码顺序断言 + VM sandbox 执行）', async function () {
    const reconcileIdx = mainSrcFull.indexOf('await reconcileVoiceAiCredentialRefs()');
    const startupCallIdx = mainSrcFull.indexOf('await onlineVoicePendingReplaceRecovery()');
    expect(reconcileIdx).toBeGreaterThan(0);
    expect(startupCallIdx).toBeGreaterThan(reconcileIdx);
    const between = mainSrcFull.slice(reconcileIdx, startupCallIdx);
    expect(between.length).toBeLessThan(3000);
    expect(between.indexOf('reconcileVoiceAiCredentialRefs()')).toBeGreaterThanOrEqual(0);

    let called = 0;
    let lastResult = null;
    const built = buildStartupRunnerSandbox(function () {
      return {
        recoverPendingReplacements: async function () {
          called += 1;
          lastResult = { ok: true, scanned: 2, recovered: 1, pending: 1, failed: 0, results: [] };
          return lastResult;
        }
      };
    });
    const res = await built.sb.onlineVoicePendingReplaceRecovery();
    expect(called).toBe(1);
    expect(res.ok).toBe(true);
    expect(res.scanned).toBe(2);
    expect(res.recovered).toBe(1);
    expect(res.pending).toBe(1);
    expect(built.logs.some(function (l) { return l.m === '[online-voice] pending replace recoveries scanned'; })).toBe(true);

    // 恢复失败可观察：manager 抛出/reject 时 runner 不抛出并返回可重试失败对象
    const built2 = buildStartupRunnerSandbox(function () {
      return { recoverPendingReplacements: function () { return Promise.reject(new Error('boom')); } };
    });
    const res2 = await built2.sb.onlineVoicePendingReplaceRecovery();
    expect(res2.ok).toBe(false);
    expect(res2.reasonCode).toBe('recover_scan_failed');
    expect(built2.logs.some(function (l) { return l.level === 'warn'; })).toBe(true);

    // manager 缺失方法：可观察 unavailable，不抛出
    const built3 = buildStartupRunnerSandbox(function () { return {}; });
    const res3 = await built3.sb.onlineVoicePendingReplaceRecovery();
    expect(res3.ok).toBe(false);
    expect(res3.reasonCode).toBe('recover_scan_unavailable');
  });

  test('preload 暴露 voiceOnlineCredentialRecoverReplace 且通道名正确', function () {
    expect(preloadSrc).toContain('voiceOnlineCredentialRecoverReplace');
    expect(preloadSrc).toContain("ipcRenderer.invoke('voice-online:credential-recover-replace'");
    expect(preloadSrc.indexOf('recoverPendingReplacements')).toBe(-1);
  });

  test('IPC voice-online:credential-recover-replace：参数校验 + 幂等恢复 + 多窗口重复 sender（VM sandbox）', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'IPC' });
    seed.dir = dir;
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const mgr = env.buildManager();
      const rep = await mgr.replace({
        providerId: seed.providerId,
        operationId: seed.oldOpId,
        scope: seed.scope,
        newSecret: seed.newSecret
      });
      expect(rep.ok).toBe(true);
      const newOpId = rep.replacedOperationId;
      const main = buildMainSandbox(env);
      expect(typeof main.invoke).toBe('function');

      const bad = await main.invoke('voice-online:credential-recover-replace', {});
      expect(bad.ok).toBe(false);
      expect(bad.reasonCode).toBe('operation_required');

      // 多窗口重复 sender：同一已完成的恢复重复调用均成功且不改变状态/revision
      const r1 = await main.invoke('voice-online:credential-recover-replace', {
        providerId: seed.providerId, operationId: newOpId
      });
      const r2 = await main.invoke('voice-online:credential-recover-replace', {
        providerId: seed.providerId, operationId: newOpId
      });
      const r3 = await main.invoke('voice-online:credential-recover-replace', {
        providerId: seed.providerId, oldOperationId: seed.oldOpId
      });
      expect(r1.ok).toBe(true);
      expect(r1.alreadyCompleted).toBe(true);
      expect(r2.ok).toBe(true);
      expect(r2.alreadyCompleted).toBe(true);
      expect(r3.ok).toBe(true);
      expect(r3.alreadyCompleted).toBe(true);
      const raw = h.readRawDoc(env.store);
      expect(raw.operations[newOpId].state).toBe('mirror_succeeded');
      const revAfter = raw.operations[newOpId].revision;
      await main.invoke('voice-online:credential-recover-replace', {
        providerId: seed.providerId, operationId: newOpId
      });
      expect(h.readRawDoc(env.store).operations[newOpId].revision).toBe(revAfter);
      expect(env.registry.getCredential(rep.credentialId).status).toBe('active');
      expect(env.registry.getCredential(seed.oldCid).status).toBe('deleted');
    } finally { env.close(); }
  });

  test('恢复与正常 replace 并发：同 operation 锁串行等待不死锁，最终恢复幂等', async function () {
    const dir = makeDir();
    const seed = await seedOld(dir, { tag: 'CONC' });
    seed.dir = dir;
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const mgr = env.buildManager();
      const hang = deferred();
      const origRevoke = env.service.revoke.bind(env.service);
      env.service.revoke = async function (input) {
        if (input && input.credentialId === seed.oldCid) return await hang.promise;
        return await origRevoke(input);
      };
      const pReplace = mgr.replace({
        providerId: seed.providerId,
        operationId: seed.oldOpId,
        scope: seed.scope,
        newSecret: seed.newSecret
      });
      // 等待 replace 进入 terminating_old（已持 old→new 锁）
      await waitFor(function () {
        const raw = h.readRawDoc(env.store);
        if (!raw || !raw.operations) return null;
        for (const id of Object.keys(raw.operations)) {
          const rec = raw.operations[id];
          if (rec && rec.replaceRecovery && rec.replaceRecovery.oldOperationId === seed.oldOpId &&
              rec.replaceRecovery.stage === 'terminating_old') return rec;
        }
        return null;
      });

      let recResolved = false;
      const pRecover = mgr.recoverReplace({ oldOperationId: seed.oldOpId }).then(function (r) {
        recResolved = true;
        return r;
      });
      await flush(8);
      expect(recResolved).toBe(false); // 与 replace 串行等待，而非并发破坏

      hang.resolve({ ok: false, reasonCode: 'old_revoke_denied' });
      const rep = await pReplace;
      const rec = await pRecover;
      expect(rep.ok).toBe(false);
      expect(rep.reasonCode).toBe('old_revoke_denied');
      expect(rec.ok).toBe(true);
      expect(rec.alreadyCompleted).toBe(true);
      expect(env.registry.getCredential(seed.oldCid).status).toBe('active');
      expect(env.registry.getCredential(seed.oldCid).status).not.toBe('deleted');
      expect(env.registry.listBindings({ credentialId: seed.oldCid }).length).toBeGreaterThanOrEqual(1);
      expect(env.registry.getBinding(seed.primaryConsumerId, seed.capabilityId).credentialRef.credentialId).toBe(seed.oldCid);
      // 新凭据已删除；旧操作可验证
      const oldOp = mgr.get({ operationId: seed.oldOpId }).operation;
      expect(oldOp.state).not.toBe('terminated');
      const val = mgr.validateForSave({ providerId: seed.providerId, operationId: seed.oldOpId, scope: seed.scope });
      expect(val.ok).toBe(true);
    } finally { env.close(); }
  });
});