// P2-3 综合整改 006 专项测试（R1–R8 回归）
//
// 全部离线：真实 SQLite Store / JSON 文件 Store / 真实 ai/service + registry + coordinator；
// 真实独立 Node 子进程执行故障注入与跨进程重启验证；main.js ensureMainWindow / 门闩结算
// 通过源码切片在 vm sandbox 中执行（VM 等效，不等同真实 Electron 实机）。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const h = require('./helpers/repair-005-env');
const { loadStoreFresh, restoreDrivers } = require('./helpers/plan-store');

const ROOT = path.join(__dirname, '..');
const CHILD006 = path.join(__dirname, 'helpers', 'repair-006-child.js');
const CHILD005 = path.join(__dirname, 'helpers', 'repair-005-child.js');

const tmpDirs = [];
function makeDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-repair006-'));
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
    if (lines[i].indexOf('__RESULT__') === 0) return JSON.parse(lines[i].slice('__RESULT__'.length));
  }
  return null;
}
function runWorker(worker, dir, spec) {
  const specPath = writeSpec(dir, spec);
  const r = spawnSync(process.execPath, [worker, specPath], {
    cwd: ROOT, encoding: 'utf8', timeout: 90000
  });
  return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr, result: parseResult(r.stdout) };
}
function run006(dir, spec) { return runWorker(CHILD006, dir, spec); }

// ---------- 共用的真实环境 seed ----------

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
    newSecret: o.secret || 'sk-R006-OLD-0123456789'
  });
  if (!created || created.ok !== true) throw new Error('seed create failed: ' + (created && created.reasonCode));
  const oldCid = created.credentialId;
  const consumerIds = [info.consumerId];
  for (const extra of (o.extras || [])) {
    env.registry.bindConsumer({
      consumerId: extra,
      capabilityId: info.capabilityId,
      providerId: providerId,
      credentialId: oldCid,
      issuer: info.issuer
    });
    consumerIds.push(extra);
  }
  return {
    providerId: providerId,
    oldOpId: prep.operation.operationId,
    oldCid: oldCid,
    scope: scope,
    capabilityId: info.capabilityId,
    primaryConsumerId: info.consumerId,
    consumerIds: consumerIds,
    newSecret: o.newSecret || 'sk-R006-NEW-0123456789'
  };
}

function seedDirOld(dir, opts) {
  const o = opts || {};
  const env = h.createPersistentEnv({ dir: dir });
  return seedInEnv(env, o).then(function (seed) {
    closeEnvHard(env);
    seed.dir = dir;
    seed.newSecret = o.newSecret || 'sk-R006-NEW-' + (o.tag || 'X') + '-0123456789';
    return seed;
  });
}

function crashSpec005(seed, scenario) {
  return {
    dir: seed.dir,
    mode: 'replace-crash',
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
function faultSpec006(seed, fault) {
  return {
    dir: seed.dir,
    mode: 'replace-fault',
    fault: fault,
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
function recoverSpec006(seed, extra) {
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
function stripState(state) {
  return JSON.stringify({
    credentials: state.credentials,
    bindings: state.bindings,
    oldOperation: state.oldOperation,
    newOperation: state.newOperation,
    oldBinding: state.oldBinding,
    allOperations: state.allOperations
  });
}
function findReplaceOp(doc) {
  const ops = doc && doc.operations ? doc.operations : {};
  for (const id of Object.keys(ops)) {
    const r = ops[id];
    if (r && r.replaceRecovery) return { id: id, rec: r };
  }
  return null;
}

// ===========================================================================
// R1：SQLite compareAndSwapSettingKv 持久化失败（BEGIN / 写 / COMMIT / ROLLBACK）
// ===========================================================================
describe('Repair 006 / R1 SQLite CAS 持久化失败', function () {
  function openSqlite(dbFile) {
    const mod = loadStoreFresh(false);
    restoreDrivers();
    const dir = path.dirname(dbFile);
    fs.mkdirSync(dir, { recursive: true });
    const store = new mod.Store(dbFile);
    if (store.mode !== 'sqlite') throw new Error('sqlite required, got ' + store.mode);
    return { store: store, Store: mod.Store };
  }
  function injectExec(store, fn) {
    const orig = store.db.exec;
    store.db.exec = function (sql) { return fn(String(sql), function (s) { return orig.call(store.db, s); }); };
    return function () { store.db.exec = orig; };
  }
  function injectRun(store, fn) {
    const orig = store.run;
    store.run = function (sql, args) { return fn(String(sql), args, function (s, a) { return orig.call(store, s, a); }); };
    return function () { store.run = orig; };
  }
  function freshRead(Store, dbFile, key) {
    const s = new Store(dbFile);
    try { return s.getSettingKv(key); } finally { try { s.close(); } catch (_e) {} }
  }

  test('BEGIN 失败（非嵌套）→ persistFailed + 不兜底写入，磁盘旧值不变', function () {
    const dir = makeDir();
    const dbFile = path.join(dir, 'store.db');
    const o = openSqlite(dbFile);
    o.store.upsertSettingKv('r1', 'old');
    let rollbackCalls = 0;
    const restore = injectExec(o.store, function (sql, orig) {
      if (/^\s*BEGIN/i.test(sql)) throw new Error('injected_begin_failure');
      if (/^\s*ROLLBACK/i.test(sql)) rollbackCalls++;
      return orig(sql);
    });
    let res;
    try {
      res = o.store.compareAndSwapSettingKv('r1', 'old', 'new');
    } finally { restore(); }
    expect(res.ok).toBe(false);
    expect(res.conflict).toBe(false);
    expect(res.persistFailed).toBe(true);
    expect(res.reasonCode).toBe('setting_kv_persist_failed');
    expect(String(res.error)).toContain('injected_begin_failure');
    expect(o.store.getSettingKv('r1')).toBe('old');
    expect(rollbackCalls).toBe(0);
    expect(freshRead(o.Store, dbFile, 'r1')).toBe('old');
    try { o.store.db.close(); } catch (_e) {}
  });

  test('事务内写入失败 → persistFailed + 回滚，磁盘仍为旧值', function () {
    const dir = makeDir();
    const dbFile = path.join(dir, 'store.db');
    const o = openSqlite(dbFile);
    o.store.upsertSettingKv('r1w', 'old');
    let insertAttempted = 0;
    const restoreRun = injectRun(o.store, function (sql, args, orig) {
      if (/INSERT INTO settings_kv/i.test(sql)) {
        insertAttempted++;
        throw new Error('injected_write_failure');
      }
      return orig(sql, args);
    });
    let res;
    try {
      res = o.store.compareAndSwapSettingKv('r1w', 'old', 'new');
    } finally { restoreRun(); }
    expect(insertAttempted).toBe(1);
    expect(res.ok).toBe(false);
    expect(res.conflict).toBe(false);
    expect(res.persistFailed).toBe(true);
    expect(res.reasonCode).toBe('setting_kv_persist_failed');
    expect(String(res.error)).toContain('injected_write_failure');
    expect(res.rollbackFailed).toBe(false);
    expect(o.store.getSettingKv('r1w')).toBe('old');
    expect(freshRead(o.Store, dbFile, 'r1w')).toBe('old');
    try { o.store.db.close(); } catch (_e) {}
  });

  test('COMMIT 失败 → persistFailed + 尽力回滚，不返回成功/冲突，磁盘旧值不变', function () {
    const dir = makeDir();
    const dbFile = path.join(dir, 'store.db');
    const o = openSqlite(dbFile);
    o.store.upsertSettingKv('r1c', 'old');
    let commitCalls = 0;
    let rollbackCalls = 0;
    const restore = injectExec(o.store, function (sql, orig) {
      if (/^\s*COMMIT/i.test(sql)) { commitCalls++; throw new Error('injected_commit_failure'); }
      if (/^\s*ROLLBACK/i.test(sql)) { rollbackCalls++; return orig(sql); }
      return orig(sql);
    });
    let res;
    try {
      res = o.store.compareAndSwapSettingKv('r1c', 'old', 'new');
    } finally { restore(); }
    expect(commitCalls).toBe(1);
    expect(rollbackCalls).toBeGreaterThanOrEqual(1);
    expect(res.ok).toBe(false);
    expect(res.conflict).toBe(false);
    expect(res.persistFailed).toBe(true);
    expect(res.reasonCode).toBe('setting_kv_persist_failed');
    expect(String(res.error)).toContain('injected_commit_failure');
    expect(res.rollbackFailed).toBe(false);
    expect(o.store.getSettingKv('r1c')).toBe('old');
    expect(freshRead(o.Store, dbFile, 'r1c')).toBe('old');
    try { o.store.db.close(); } catch (_e) {}
  });

  test('写失败且 ROLLBACK 也失败 → persistFailed + rollbackFailed=true（不伪装干净回滚）', function () {
    const dir = makeDir();
    const dbFile = path.join(dir, 'store.db');
    const o = openSqlite(dbFile);
    o.store.upsertSettingKv('r1rb', 'old');
    const restoreRun = injectRun(o.store, function (sql, args, orig) {
      if (/INSERT INTO settings_kv/i.test(sql)) throw new Error('injected_write_failure');
      return orig(sql, args);
    });
    const restoreExec = injectExec(o.store, function (sql, orig) {
      if (/^\s*ROLLBACK/i.test(sql)) throw new Error('injected_rollback_failure');
      return orig(sql);
    });
    let res;
    try {
      res = o.store.compareAndSwapSettingKv('r1rb', 'old', 'new');
    } finally {
      restoreRun();
      restoreExec();
      // 清理仍可能打开的事务，避免影响后续关闭/读取
      try { o.store.db.exec('ROLLBACK'); } catch (_e) {}
    }
    expect(res.ok).toBe(false);
    expect(res.conflict).toBe(false);
    expect(res.persistFailed).toBe(true);
    expect(res.reasonCode).toBe('setting_kv_persist_failed');
    expect(res.rollbackFailed).toBe(true);
    expect(freshRead(o.Store, dbFile, 'r1rb')).toBe('old');
    try { o.store.db.close(); } catch (_e) {}
  });
});

// ===========================================================================
// R2：JSON 兜底写失败与内存一致性
// ===========================================================================
describe('Repair 006 / R2 JSON 兜底写失败与内存一致性', function () {
  function openJson() {
    const dir = makeDir();
    const dbPath = path.join(dir, 'test.db');
    const mod = loadStoreFresh(true);
    restoreDrivers();
    const store = new mod.Store(dbPath);
    if (store.mode !== 'json') throw new Error('json required, got ' + store.mode);
    return { store: store, dir: dir, jsonFile: store.jsonFile };
  }
  let _fsWriteOriginal = null;
  let _blockedTargets = null;
  function blockJsonFile(o) {
    if (!_fsWriteOriginal) {
      _fsWriteOriginal = fs.writeFileSync;
      _blockedTargets = new Set();
      fs.writeFileSync = function (target) {
        if (_blockedTargets.has(String(target))) {
          const e = new Error('injected_json_write_failure');
          e.code = 'EIO';
          throw e;
        }
        return _fsWriteOriginal.apply(fs, arguments);
      };
    }
    _blockedTargets.add(String(o.jsonFile));
  }
  function unblockJsonFile(o) {
    if (_blockedTargets) _blockedTargets.delete(String(o.jsonFile));
  }

  test('saveJson 普通写异常抛 JSON_WRITE_FAILED（不再静默吞掉）', function () {
    const o = openJson();
    blockJsonFile(o);
    let caught = null;
    try { o.store.saveJson(); } catch (e) { caught = e; }
    expect(caught).toBeTruthy();
    expect(caught.code).toBe('JSON_WRITE_FAILED');
    expect(o.store.data).toBeTruthy();
  });

  test('upsertSettingKv 写失败：新增键回滚（删除键，磁盘无残留）', function () {
    const o = openJson();
    blockJsonFile(o);
    try {
      let thrown = null;
      try { o.store.upsertSettingKv('new-key', 'v1'); } catch (e) { thrown = e; }
      expect(thrown).toBeTruthy();
      expect(thrown.code).toBe('JSON_WRITE_FAILED');
      expect(o.store.getSettingKv('new-key') == null).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(o.store.data.settings_kv || {}, 'new-key')).toBe(false);
    } finally { unblockJsonFile(o); }
  });

  test('upsertSettingKv 写失败：已有键恢复旧值与旧磁盘内容', function () {
    const o = openJson();
    o.store.upsertSettingKv('k', 'old-value');
    const diskBefore = fs.readFileSync(o.jsonFile, 'utf8');
    blockJsonFile(o);
    let thrown = null;
    try { o.store.upsertSettingKv('k', 'new-value'); } catch (e) { thrown = e; }
    expect(thrown).toBeTruthy();
    expect(o.store.getSettingKv('k')).toBe('old-value');
    // 内存与（未被破坏的）磁盘一致：恢复可用路径后重新读取文件仍是旧值
    unblockJsonFile(o);
    expect(JSON.parse(fs.readFileSync(o.jsonFile, 'utf8')).settings_kv.k).toBe('old-value');
    expect(diskBefore).toBe(fs.readFileSync(o.jsonFile, 'utf8'));
  });

  test('compareAndSwapSettingKv 写失败：返回明确 persistFailed，内存仍为旧值，不伪装冲突', function () {
    const o = openJson();
    o.store.upsertSettingKv('cas', 'old');
    const diskBefore = fs.readFileSync(o.jsonFile, 'utf8');
    blockJsonFile(o);
    const res = o.store.compareAndSwapSettingKv('cas', 'old', 'new');
    expect(res.ok).toBe(false);
    expect(res.conflict).toBe(false);
    expect(res.persistFailed).toBe(true);
    expect(res.reasonCode).toBe('setting_kv_persist_failed');
    expect(res.current).toBe('old');
    expect(o.store.getSettingKv('cas')).toBe('old');
    unblockJsonFile(o);
    expect(fs.readFileSync(o.jsonFile, 'utf8')).toBe(diskBefore);
  });

  test('compareAndSwapSettingKv 新增键写失败：内存键回滚且无残留', function () {
    const o = openJson();
    blockJsonFile(o);
    try {
      const res = o.store.compareAndSwapSettingKv('cas-new', null, 'v1');
      expect(res.ok).toBe(false);
      expect(res.persistFailed).toBe(true);
      expect(res.current).toBeNull();
      expect(o.store.getSettingKv('cas-new') == null).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(o.store.data.settings_kv || {}, 'cas-new')).toBe(false);
    } finally { unblockJsonFile(o); }
  });

  test('deleteSettingKv 写失败：恢复被删键并返回 persistFailed，磁盘不变', function () {
    const o = openJson();
    o.store.upsertSettingKv('del', 'keep-me');
    const diskBefore = fs.readFileSync(o.jsonFile, 'utf8');
    blockJsonFile(o);
    const res = o.store.deleteSettingKv('del');
    expect(res.ok).toBe(false);
    expect(res.key).toBe('del');
    expect(res.persistFailed).toBe(true);
    expect(res.reasonCode).toBe('setting_kv_persist_failed');
    expect(o.store.getSettingKv('del')).toBe('keep-me');
    unblockJsonFile(o);
    expect(fs.readFileSync(o.jsonFile, 'utf8')).toBe(diskBefore);
    // 恢复正常路径后删除生效并落盘
    const okRes = o.store.deleteSettingKv('del');
    expect(okRes.ok).toBe(true);
    expect(o.store.getSettingKv('del') == null).toBe(true);
    expect(JSON.parse(fs.readFileSync(o.jsonFile, 'utf8')).settings_kv.del).toBeUndefined();
  });
});

// ===========================================================================
// 共用：真实持久化状态操控（直接操作真实 SQLite / settings_kv，非 mock）
// ===========================================================================
function closeEnvHard(env) {
  try {
    if (env && env.store && env.store.db && typeof env.store.db.close === 'function') env.store.db.close();
  } catch (_e) {}
}
function mutateOps(dir, fn) {
  const env = h.createPersistentEnv({ dir: dir });
  try {
    const raw = env.store.getSettingKv('voiceOnlineOperations');
    const doc = JSON.parse(raw);
    fn(doc, env);
    env.store.upsertSettingKv('voiceOnlineOperations', JSON.stringify(doc));
  } finally { closeEnvHard(env); }
}
function findNewRec(doc, oldOpId) {
  for (const id of Object.keys(doc.operations || {})) {
    const r = doc.operations[id];
    if (r && id !== oldOpId && (r.replaceRecovery || r.replacesOperationId === oldOpId)) return { id: id, rec: r };
  }
  return null;
}
function run005Crash(dir, seed, scenario) {
  return runWorker(CHILD005, dir, crashSpec005(seed, scenario));
}
async function tryRecoverInProcess(dir, seed) {
  const env = h.createPersistentEnv({ dir: dir });
  const mgr = env.buildManager();
  const listed = mgr.listPendingReplacements();
  const first = await mgr.recoverPendingReplacements();
  const second = await mgr.recoverPendingReplacements();
  const state = h.collectState(env, seed.oldOpId, seed.oldCid, seed.consumerIds, seed.capabilityId, seed.primaryConsumerId);
  closeEnvHard(env);
  return { listed: listed, first: first, second: second, state: state };
}

describe('Repair 006 / R3 创建失败与镜像失败（bindingCommitted）真实收敛', function () {
  test('创建返回失败但新凭据/绑定已提交 → 按 Registry 实态删除新凭据并恢复旧绑定/旧记录', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R3A', extras: ['extra-r3a'] });
    const run = run006(dir, faultSpec006(seed, 'create_fail_binding_committed'));
    expect(run.status).toBe(0);
    expect(run.result).toBeTruthy();
    expect(run.result.fired).toBe(true);
    const r = run.result.result;
    expect(r.ok).toBe(false);
    expect(r.action).toBe('replace_failed');
    expect(r.reasonCode).toBe('credential_create_failed');
    expect(r.pending).toBe(false);
    expect(r.retryable).toBe(false);
    const st = run.result.state;
    expect(st.credentials.old.status).toBe('active');
    expect(st.credentials.new).toBeTruthy();
    expect(st.credentials.new.status).toBe('deleted');
    expect(st.oldBinding).toBe(seed.oldCid);
    expect(st.bindings['extra-r3a']).toBe(seed.oldCid);
    expect(st.oldOperation.state).not.toBe('terminated');
    expect(st.newOperation.state).toBe('terminated');
    expect(st.newOperation.stage).toBe('rolled_back');
    expect(st.newOperation.completed).toBe(true);
    expect(st.newOperation.rolledBack).toBe(true);
    // 重启后无待恢复项（幂等）
    const verify = run006(dir, recoverSpec006(seed, { mode: 'verify' }));
    expect(verify.status).toBe(0);
    expect(verify.result.listedBefore.pending.length).toBe(0);
    expect(verify.result.first.scanned).toBe(0);
    expect(stripState(verify.result.afterFirst)).toBe(stripState(st));
  });

  test('镜像失败 bindingCommitted=true（多 consumer）→ 回滚新凭据并完整恢复旧绑定，重启幂等', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R3B', extras: ['extra-a', 'extra-b'] });
    const run = run006(dir, faultSpec006(seed, 'mirror_fail_binding_committed'));
    expect(run.status).toBe(0);
    expect(run.result.fired).toBe(true);
    const r = run.result.result;
    expect(r.ok).toBe(false);
    expect(r.action).toBe('replace_failed');
    expect(r.reasonCode).toBe('credential_ref_mirror_failed');
    expect(r.pending).toBe(false);
    const st = run.result.state;
    expect(st.credentials.old.status).toBe('active');
    expect(st.credentials.new.status).toBe('deleted');
    expect(st.oldBinding).toBe(seed.oldCid);
    expect(st.bindings['extra-a']).toBe(seed.oldCid);
    expect(st.bindings['extra-b']).toBe(seed.oldCid);
    expect(st.newOperation.state).toBe('terminated');
    expect(st.newOperation.stage).toBe('rolled_back');
    expect(st.newOperation.completed).toBe(true);
    const verify = run006(dir, recoverSpec006(seed, { mode: 'verify' }));
    expect(verify.status).toBe(0);
    expect(verify.result.listedBefore.pending.length).toBe(0);
    expect(verify.result.first.scanned).toBe(0);
    expect(stripState(verify.result.afterFirst)).toBe(stripState(st));
  });
});

describe('Repair 006 / R4 replace 关键阶段持久化失败与失败恢复', function () {
  test('terminating_old 持久化失败 → 不终止旧凭据，返回 pending；重启恢复回滚新凭据并恢复旧绑定', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R4A', extras: ['extra-r4a'] });
    const run = run006(dir, faultSpec006(seed, 'terminating_old_write_fail'));
    expect(run.status).toBe(0);
    expect(run.result.fired).toBe(true);
    const r = run.result.result;
    expect(r.ok).toBe(false);
    expect(r.action).toBe('replace_recovery_pending');
    expect(r.reasonCode).toBe('operation_state_persist_failed');
    expect(r.pending).toBe(true);
    const st = run.result.state;
    // 旧凭据/旧绑定完全没有被终止/改动
    expect(st.credentials.old.status).toBe('active');
    expect(st.oldOperation.state).not.toBe('terminated');
    expect(st.credentials.new.status).toBe('active');
    expect(st.newOperation.stage).toBe('new_created_incomplete');
    expect(st.newOperation.completed).toBe(false);
    expect(st.bindings['extra-r4a']).toBe(seed.oldCid);

    const rec = run006(dir, recoverSpec006(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.listedBefore.pending.length).toBe(1);
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.recovered).toBe(1);
    expect(rec.result.first.results[0].action).toBe('restored');
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.credentials.new.status).toBe('deleted');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.bindings['extra-r4a']).toBe(seed.oldCid);
    expect(after.newOperation.state).toBe('terminated');
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    expect(rec.result.second.scanned).toBe(0);
    expect(stripState(rec.result.afterSecond)).toBe(stripState(after));
  });

  test('committed 持久化失败 → 不返回 ok:true（replace_recovery_pending）；重启前向收敛 replaced 且幂等', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R4B', extras: ['extra-r4b'] });
    const run = run006(dir, faultSpec006(seed, 'committed_write_fail'));
    expect(run.status).toBe(0);
    expect(run.result.fired).toBe(true);
    const r = run.result.result;
    expect(r.ok).toBe(false);
    expect(r.action).toBe('replace_recovery_pending');
    expect(r.reasonCode).toBe('operation_state_persist_failed');
    expect(r.pending).toBe(true);
    const st = run.result.state;
    expect(st.credentials.new.status).toBe('active');
    expect(st.newOperation.stage).toBe('terminating_old');
    expect(st.newOperation.completed).toBe(false);

    const rec = run006(dir, recoverSpec006(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.listedBefore.pending.length).toBe(1);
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
    // 旧凭据残留绑定被清理（非新绑定 keepKey）
    expect(after.bindings['extra-r4b']).toBeNull();
    expect(rec.result.second.scanned).toBe(0);
    expect(stripState(rec.result.afterSecond)).toBe(stripState(after));
    const verify = run006(dir, recoverSpec006(seed, { mode: 'verify' }));
    expect(verify.status).toBe(0);
    expect(verify.result.listedBefore.pending.length).toBe(0);
    expect(stripState(verify.result.afterFirst)).toBe(stripState(after));
  });

  test('删除新凭据成功但旧绑定恢复失败 → 保持 pending/rolling_back_partial；修复后重试 restored', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R4C', extras: ['extra-r4c'] });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);

    const failRun = run006(dir, recoverSpec006(seed, { disableBindAll: true }));
    expect(failRun.status).toBe(0);
    expect(failRun.result.first.ok).toBe(false);
    expect(failRun.result.first.scanned).toBe(1);
    expect(failRun.result.first.pending).toBe(1);
    expect(failRun.result.first.results[0].ok).toBe(false);
    expect(failRun.result.first.results[0].retryable).toBe(true);
    const mid = failRun.result.afterFirst;
    expect(mid.credentials.old.status).toBe('active');
    expect(mid.credentials.new.status).toBe('deleted');
    expect(mid.oldBinding).not.toBe(seed.oldCid);
    expect(mid.bindings['extra-r4c']).toBe(seed.oldCid);
    expect(mid.newOperation.state).toBe('failed_pending_recovery');
    expect(mid.newOperation.stage).toBe('rolling_back_partial');
    expect(mid.newOperation.completed).toBe(false);
    expect(mid.newOperation.requiresVerification).toBe(true);

    const fixed = run006(dir, recoverSpec006(seed));
    expect(fixed.status).toBe(0);
    expect(fixed.result.listedBefore.pending.length).toBe(1);
    expect(fixed.result.first.ok).toBe(true);
    expect(fixed.result.first.recovered).toBe(1);
    expect(fixed.result.first.results[0].action).toBe('restored');
    const after = fixed.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.credentials.new.status).toBe('deleted');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.bindings['extra-r4c']).toBe(seed.oldCid);
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    expect(fixed.result.second.scanned).toBe(0);
  });
});

describe('Repair 006 / R5 错误 completed 状态与恢复幂等/冲突重试', function () {
  test('completed:true 但旧凭据仍 active/旧操作未终止 → 不跳过，回到恢复并纠正为 restored', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R5A' });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);
    mutateOps(dir, function (doc) {
      const found = findNewRec(doc, seed.oldOpId);
      expect(found).toBeTruthy();
      found.rec.replaceRecovery.stage = 'committed';
      found.rec.replaceRecovery.completed = true;
      found.rec.replaceRecovery.rolledBack = false;
      found.rec.replaceRecovery.lastErrorCode = null;
    });

    const rec = run006(dir, recoverSpec006(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.listedBefore.pending.length).toBe(1);
    expect(rec.result.listedBefore.pending[0].completedInvalid).toBe(true);
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.recovered).toBe(1);
    expect(rec.result.first.results[0].action).toBe('restored');
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.credentials.new.status).toBe('deleted');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    expect(after.newOperation.rolledBack).toBe(true);
    expect(rec.result.second.scanned).toBe(0);
    const verify = run006(dir, recoverSpec006(seed, { mode: 'verify' }));
    expect(verify.status).toBe(0);
    expect(verify.result.listedBefore.pending.length).toBe(0);
    expect(stripState(verify.result.afterFirst)).toBe(stripState(after));
  });

  test('恢复写入冲突一次 → 保留可重试 pending；第二次恢复成功且幂等（无重复副作用）', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R5B', extras: ['extra-r5b'] });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);

    const rec = run006(dir, recoverSpec006(seed, { fault: 'conflict_once' }));
    expect(rec.status).toBe(0);
    expect(rec.result.first.ok).toBe(false);
    expect(rec.result.first.scanned).toBe(1);
    expect(rec.result.first.pending).toBe(1);
    expect(rec.result.first.results[0].ok).toBe(false);
    expect(rec.result.first.results[0].retryable).toBe(true);
    const mid = rec.result.afterFirst;
    expect(mid.credentials.old.status).toBe('active');
    expect(mid.credentials.new.status).toBe('deleted');
    expect(mid.newOperation.completed).toBe(false);
    expect(mid.newOperation.stage).not.toBe('restored');
    // 同进程第二次恢复（worker 内顺序第二次调用）完成收敛
    expect(rec.result.second.ok).toBe(true);
    expect(rec.result.second.scanned).toBe(1);
    expect(rec.result.second.recovered).toBe(1);
    expect(rec.result.second.results[0].action).toBe('restored');
    const after = rec.result.afterSecond;
    expect(after.credentials.old.status).toBe('active');
    expect(after.credentials.new.status).toBe('deleted');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.bindings['extra-r5b']).toBe(seed.oldCid);
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    // 第三次重启验证幂等：无待恢复项，状态不变
    const verify = run006(dir, recoverSpec006(seed, { mode: 'verify' }));
    expect(verify.status).toBe(0);
    expect(verify.result.listedBefore.pending.length).toBe(0);
    expect(verify.result.first.scanned).toBe(0);
    expect(stripState(verify.result.afterFirst)).toBe(stripState(after));
  });
});

describe('Repair 006 / R6 Coordinator defer 与恢复互斥', function () {
  const coordination = require('../electron/voice/online-voice-recovery-coordination');

  test('Coordinator.recoverAllOperations 对属于未完成 replaceRecovery 的 Registry operation 显式 defer', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R6A' });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);
    const env = h.createPersistentEnv({ dir: dir });
    try {
      env.registry.insertOperation({
        operationId: 'op_r006_old_pending',
        kind: 'revoke',
        credentialId: seed.oldCid,
        phase: 'revoke_pending',
        status: 'in_progress',
        operationSnapshot: { capabilityId: seed.capabilityId, consumerId: seed.primaryConsumerId }
      });
      const res = await env.service.coordinator.recoverAllOperations();
      expect(res && res.ok).toBe(true);
      const hit = (res.results || []).filter(function (x) { return x.operationId === 'op_r006_old_pending'; })[0];
      expect(hit).toBeTruthy();
      expect(hit.deferred).toBe(true);
      expect(hit.skipped).toBe(true);
      expect(hit.reasonCode).toBe('replace_recovery_pending');
      expect(hit.waiting).toBe(true);
      expect(hit.ok).toBe(false);
      // defer 不产生副作用：旧凭据仍 active、新凭据仍 active、replaceRecovery 仍待恢复
      const st = h.collectState(env, seed.oldOpId, seed.oldCid, seed.consumerIds, seed.capabilityId, seed.primaryConsumerId);
      expect(st.credentials.old.status).toBe('active');
      expect(st.credentials.new.status).toBe('active');
      expect(st.newOperation.completed).toBe(false);
    } finally { closeEnvHard(env); }
  });

  test('Coordinator 与 Manager 并发恢复顺序交错 → 互斥串行，最终 Registry/Store 收敛一致', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R6B' });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);
    const env = h.createPersistentEnv({ dir: dir });
    try {
      env.registry.insertOperation({
        operationId: 'op_r006_concurrent',
        kind: 'revoke',
        credentialId: seed.oldCid,
        phase: 'revoke_pending',
        status: 'in_progress',
        operationSnapshot: { capabilityId: seed.capabilityId, consumerId: seed.primaryConsumerId }
      });
      const mgr = env.buildManager();
      const p1 = env.service.coordinator.recoverAllOperations();
      const p2 = mgr.recoverPendingReplacements();
      const p3 = env.service.coordinator.recoverAllOperations();
      const out = await Promise.all([p1, p2, p3]);
      // 互斥顺序：第一次 Coordinator 运行时 replaceRecovery 尚未完成 → 显式 defer
      const firstCoord = out[0];
      const firstHit = (firstCoord.results || []).filter(function (x) { return x.operationId === 'op_r006_concurrent'; })[0];
      expect(firstHit && firstHit.deferred).toBe(true);
      expect(firstHit && firstHit.skipped).toBe(true);
      expect(firstHit && firstHit.reasonCode).toBe('replace_recovery_pending');
      // 第二次 Coordinator 在 replaceRecovery 完成后运行：不再 deferred，且也不得破坏已收敛状态
      const lastCoord = out[2];
      expect(lastCoord && lastCoord.ok).toBe(true);
      const mgrRes = out[1];
      expect(mgrRes.ok).toBe(true);
      expect(mgrRes.scanned).toBe(1);
      expect(mgrRes.recovered).toBe(1);
      expect(mgrRes.results[0].action).toBe('restored');
      const st = h.collectState(env, seed.oldOpId, seed.oldCid, seed.consumerIds, seed.capabilityId, seed.primaryConsumerId);
      expect(st.credentials.old.status).toBe('active');
      expect(st.credentials.new.status).toBe('deleted');
      expect(st.oldBinding).toBe(seed.oldCid);
      expect(st.newOperation.state).toBe('terminated');
      expect(st.newOperation.stage).toBe('restored');
      expect(st.newOperation.completed).toBe(true);
    } finally { closeEnvHard(env); }
  });

  test('runWithRecoveryMutex：跨任务严格串行，同异步上下文可重入不自我死锁', async function () {
    const events = [];
    const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    const t1 = coordination.runWithRecoveryMutex(async function () {
      events.push('A-start');
      await wait(30);
      events.push('A-end');
      return 'A';
    });
    const t2 = coordination.runWithRecoveryMutex(async function () {
      events.push('B-start');
      await wait(10);
      events.push('B-end');
      return 'B';
    });
    const out = await Promise.all([t1, t2]);
    expect(out).toEqual(['A', 'B']);
    expect(events).toEqual(['A-start', 'A-end', 'B-start', 'B-end']);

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
  });
});

describe('Repair 006 / R7 启动恢复门闩（ensureMainWindow VM 生产源码 + main.js 顺序）', function () {
  const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  function extractMainFn(name) {
    const header = 'function ' + name + '(';
    const start = MAIN_SRC.indexOf(header);
    if (start < 0) throw new Error('function not found: ' + name);
    let i = MAIN_SRC.indexOf('{', start);
    let depth = 0;
    for (; i < MAIN_SRC.length; i++) {
      const ch = MAIN_SRC[i];
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { i++; break; } }
    }
    return MAIN_SRC.slice(start, i);
  }
  const ENSURE_FN = extractMainFn('ensureMainWindow');

  function makeSandbox(initialGate) {
    const created = [];
    const focusCalls = [];
    const logs = [];
    const fakeWin = { id: created.length + 1, isDestroyed: function () { return false; } };
    const src = [
      'var bootAborted = false;',
      'var startupRecoveryGate = ' + JSON.stringify(initialGate || 'pending') + ';',
      'var startupRecoveryPendingRequest = false;',
      'var mainWindowCreating = false;',
      'var mainWindow = null;',
      ENSURE_FN,
      'function createWindow() { __created.push(1); mainWindow = __fakeWin; return mainWindow; }',
      'function requestMainWindowFocus() { __focus.push(1); return true; }',
      'module.exports = {',
      '  ensureMainWindow: ensureMainWindow,',
      '  __created: __created, __focus: __focus, __fakeWin: __fakeWin,',
      '  __setGate: function (v) { startupRecoveryGate = v; },',
      '  __getGate: function () { return startupRecoveryGate; },',
      '  __getPendingReq: function () { return startupRecoveryPendingRequest; },',
      '  __setPendingReq: function (v) { startupRecoveryPendingRequest = v; },',
      '  __setMainWindow: function (v) { mainWindow = v; },',
      '  __setCreating: function (v) { mainWindowCreating = v; }',
      '};'
    ].join('\n');
    const sandbox = {
      module: { exports: {} }, exports: {},
      __created: created, __focus: focusCalls, __fakeWin: fakeWin,
      logger: { warn: function (m) { logs.push(String(m)); }, error: function (m) { logs.push(String(m)); }, info: function () {} }
    };
    sandbox.exports = sandbox.module.exports;
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox, { filename: 'main-ensure-006-sandbox.js' });
    return { api: sandbox.module.exports, created: created, focusCalls: focusCalls, logs: logs };
  }

  test('门闩 pending/failed 拒绝建窗并挂起 second-instance/activate 请求；ready 后刷新创建一次', function () {
    const h1 = makeSandbox('pending');
    // pending 期间 second-instance / activate 并发到达：不建窗、只挂起请求
    expect(h1.api.ensureMainWindow('second-instance')).toBe(false);
    expect(h1.api.ensureMainWindow('activate')).toBe(false);
    expect(h1.created.length).toBe(0);
    expect(h1.api.__getPendingReq()).toBe(true);
    expect(h1.logs.join('|')).toContain('启动恢复未完成（pending）');

    // failed：明确拒绝且不建窗，仍挂起请求（不会放行）
    h1.api.__setGate('failed');
    expect(h1.api.ensureMainWindow('second-instance')).toBe(false);
    expect(h1.created.length).toBe(0);
    expect(h1.logs.join('|')).toContain('启动恢复未完成（failed）');

    // ready 后由启动流程清除挂起标记并刷新请求 → 仅创建一次主窗口
    h1.api.__setGate('ready');
    h1.api.__setPendingReq(false);
    expect(h1.api.ensureMainWindow('startup-recovery-complete')).toBe(true);
    expect(h1.created.length).toBe(1);
    // 之后再次 second-instance：已有有效窗口只聚焦，不重复创建
    expect(h1.api.ensureMainWindow('second-instance')).toBe(true);
    expect(h1.created.length).toBe(1);
    expect(h1.focusCalls.length).toBe(1);
  });

  test('门闩 ready 且窗口不存在 → 走既有重建；已存在有效窗口 → 只聚焦', function () {
    const h2 = makeSandbox('ready');
    expect(h2.api.ensureMainWindow('activate')).toBe(true);
    expect(h2.created.length).toBe(1);
    const win = h2.api.__fakeWin;
    expect(h2.api.__getPendingReq()).toBe(false);
    expect(h2.api.ensureMainWindow('second-instance')).toBe(true);
    expect(h2.created.length).toBe(1);
    expect(h2.focusCalls.length).toBe(1);
    // 窗口创建中只挂起聚焦，不重复建窗
    h2.api.__setMainWindow(null);
    h2.api.__setCreating(true);
    expect(h2.api.ensureMainWindow('second-instance')).toBe(false);
    expect(h2.created.length).toBe(1);
    expect(h2.focusCalls.length).toBe(2);
  });

  test('main.js 源码顺序：门闩初始 pending、AI/替换恢复前重置、failed 在 createWindow() 前 return、ready 后刷新挂起请求', function () {
    const iDecl = MAIN_SRC.indexOf("let startupRecoveryGate = 'pending';");
    expect(iDecl).toBeGreaterThan(0);
    const iReset = MAIN_SRC.indexOf("startupRecoveryGate = 'pending';", iDecl + 10);
    expect(iReset).toBeGreaterThan(iDecl);
    const iAiInit = MAIN_SRC.indexOf('const aiInit = await aiCredentialService.initialize();');
    const iReplaceRec = MAIN_SRC.indexOf('const _recRes = await onlineVoicePendingReplaceRecovery();');
    expect(iAiInit).toBeGreaterThan(iReset);
    expect(iReplaceRec).toBeGreaterThan(iAiInit);
    const iSettle = MAIN_SRC.indexOf("startupRecoveryGate = _startupRecoveryFailed ? 'failed' : 'ready';");
    expect(iSettle).toBeGreaterThan(iReplaceRec);
    const iFailedBranch = MAIN_SRC.indexOf('if (_startupRecoveryFailed) {', iSettle);
    const iCreate = MAIN_SRC.indexOf('\n  createWindow();');
    expect(iFailedBranch).toBeGreaterThan(iSettle);
    expect(iCreate).toBeGreaterThan(iFailedBranch);
    const failedSlice = MAIN_SRC.slice(iFailedBranch, iCreate);
    expect(failedSlice).toContain('return;');
    expect(failedSlice).not.toContain('createWindow();');
    // 失败路径在 all-operations 恢复前不得放行主窗口
    const iReadyRefresh = MAIN_SRC.indexOf('if (startupRecoveryPendingRequest) {', iCreate);
    expect(iReadyRefresh).toBeGreaterThan(iCreate);
    const refreshSlice = MAIN_SRC.slice(iReadyRefresh, iReadyRefresh + 260);
    expect(refreshSlice).toContain("startupRecoveryPendingRequest = false;");
    expect(refreshSlice).toContain("ensureMainWindow('startup-recovery-complete')");
    // ensureMainWindow 必须使用 typeof 守卫以兼容既有 VM 沙箱测试
    expect(ENSURE_FN).toContain("typeof startupRecoveryGate !== 'undefined'");
    expect(ENSURE_FN).toContain('startupRecoveryPendingRequest = true;');
  });
});

describe('Repair 006 / R8 旧凭据 missing + 旧 operation 缺失 + 新凭据 active', function () {
  test('恢复前向收敛：不删除有效新凭据，完成新绑定/旧绑定清理并持久化 committed，重启幂等', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R8A', extras: ['extra-r8'] });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);
    mutateOps(dir, function (doc, env) {
      // 删除本地旧 operation 记录（旧 operation 缺失）
      delete doc.operations[seed.oldOpId];
      // 真实 SQLite 中移除旧凭据（旧凭据 missing）；关闭外键以模拟历史损坏现场
      try { env.store.db.exec('PRAGMA foreign_keys = OFF;'); } catch (_e) {}
      env.store.run('DELETE FROM ai_credentials WHERE credential_id = ?', [seed.oldCid]);
    });

    const rec = run006(dir, recoverSpec006(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.listedBefore.pending.length).toBe(1);
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.recovered).toBe(1);
    expect(rec.result.first.results[0].action).toBe('replaced');
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('missing');
    expect(after.credentials.new.status).toBe('active');
    expect(after.oldOperation).toBeNull();
    expect(after.oldBinding).toBe(after.credentials.newId);
    expect(after.newOperation.stage).toBe('committed');
    expect(after.newOperation.completed).toBe(true);
    expect(after.newOperation.state).toBe('mirror_succeeded');
    // 旧凭据残留绑定被清理
    expect(after.bindings['extra-r8']).toBeNull();
    expect(rec.result.second.scanned).toBe(0);
    const verify = run006(dir, recoverSpec006(seed, { mode: 'verify' }));
    expect(verify.status).toBe(0);
    expect(verify.result.listedBefore.pending.length).toBe(0);
    expect(verify.result.first.scanned).toBe(0);
    expect(stripState(verify.result.afterFirst)).toBe(stripState(after));
  });

  test('旧凭据处于未知非 active 状态 → 保持 pending（old_credential_state_uncertain），不乐观关闭/不删除新凭据', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R8B' });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);
    // 把旧凭据改成未知状态（真实 SQLite），新凭据仍 active
    const env = h.createPersistentEnv({ dir: dir });
    try {
      env.store.run("UPDATE ai_credentials SET status = 'pending_migration' WHERE credential_id = ?", [seed.oldCid]);
    } finally { closeEnvHard(env); }
    const rec = run006(dir, recoverSpec006(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.first.ok).toBe(false);
    expect(rec.result.first.pending).toBe(1);
    expect(rec.result.first.results[0].reasonCode).toBe('old_credential_state_uncertain');
    const after = rec.result.afterFirst;
    expect(after.credentials.new.status).toBe('active');
    expect(after.credentials.old.status).toBe('pending_migration');
    expect(after.newOperation.completed).toBe(false);
    expect(after.newOperation.stage).toBe('rolling_back_partial');
    expect(after.oldBinding).toBe(after.credentials.newId);
    const second = rec.result.second;
    expect(second.scanned).toBe(1);
    expect(second.pending).toBe(1);
  });
});
