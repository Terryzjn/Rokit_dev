// P2-3 综合整改 007 专项测试（R8 旧凭据状态白名单、R6 读取失败、CAS 与恢复互斥）
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const h = require('./helpers/repair-005-env');
const { loadStoreFresh, restoreDrivers } = require('./helpers/plan-store');
const coordination = require('../electron/voice/online-voice-recovery-coordination');
const operationStorage = require('../electron/voice/online-voice-operation-storage');
const operationMod = require('../electron/voice/online-voice-operation');

const ROOT = path.join(__dirname, '..');
const CHILD005 = path.join(__dirname, 'helpers', 'repair-005-child.js');
const CHILD006 = path.join(__dirname, 'helpers', 'repair-006-child.js');

const tmpDirs = [];
function makeDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-repair007-'));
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
    newSecret: o.secret || 'sk-R007-OLD-0123456789'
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
    newSecret: o.newSecret || 'sk-R007-NEW-0123456789'
  };
}
async function seedDirOld(dir, opts) {
  const o = opts || {};
  const env = h.createPersistentEnv({ dir: dir });
  try {
    const seed = await seedInEnv(env, o);
    seed.dir = dir;
    seed.newSecret = o.newSecret || 'sk-R007-NEW-' + (o.tag || 'X') + '-0123456789';
    return seed;
  } finally { closeEnvHard(env); }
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
function run005Crash(dir, seed, scenario) {
  return runWorker(CHILD005, dir, crashSpec005(seed, scenario));
}
function run006(dir, spec) {
  return runWorker(CHILD006, dir, spec);
}

// ===========================================================================
// R8：旧凭据状态可信终态白名单（两模块共享）
// ===========================================================================
describe('Repair 007 / R8 旧凭据状态白名单与 completed 校验', function () {
  function makeContext(c) {
    const oldCid = c.noOldCid ? '' : 'old';
    const ops = {
      oldop: { operationId: 'oldop', opId: 'regOld', state: 'terminated', credentialId: oldCid || null },
      newop: {
        operationId: 'newop',
        opId: 'regNew',
        state: 'config_saved',
        consumerId: 'consumer',
        capabilityId: 'cap',
        credentialId: 'new',
        replaceRecovery: {
          stage: 'committed',
          completed: true,
          rolledBack: false,
          oldOperationId: 'oldop',
          oldOpId: 'regOld',
          oldCredentialId: oldCid,
          newCredentialId: 'new'
        }
      }
    };
    const reg = {
      getCredential: function (id) {
        if (id === 'new') return { credentialId: 'new', status: 'active' };
        if (id === 'old') {
          if (c.throws) throw new Error('injected_registry_error');
          if (c.missing) return null;
          return { credentialId: 'old', status: c.status };
        }
        return null;
      },
      getBinding: function () { return { credentialRef: { credentialId: 'new' } }; }
    };
    const store = { getSettingKv: function () { return JSON.stringify({ version: 1, operations: ops }); } };
    return { ops: ops, rec: ops.newop, reg: reg, store: store, oldCid: oldCid };
  }

  const cases = [
    { name: 'pending', status: 'pending_migration', valid: false },
    { name: 'unknown(empty)', status: '', valid: false },
    { name: 'unknown(enum)', status: 'mystery_state', valid: false },
    { name: 'error', throws: true, valid: false },
    { name: 'active', status: 'active', valid: false },
    { name: 'deleted', status: 'deleted', valid: true },
    { name: 'missing', missing: true, valid: true },
    { name: 'revoked', status: 'revoked', valid: true },
    { name: 'revoking', status: 'revoking', valid: false },
    { name: 'delete_pending', status: 'delete_pending', valid: false },
    { name: 'deleting', status: 'deleting', valid: false },
    { name: 'no-old-credential', noOldCid: true, valid: true }
  ];
  cases.forEach(function (c) {
    test('old credential = ' + c.name + ' → completed 校验=' + c.valid + '，待恢复目标不丢失', function () {
      const ctx = makeContext(c);
      expect(coordination.isCompletedRecoveryValid(ctx.ops, ctx.rec, ctx.reg)).toBe(c.valid);
      const targets = coordination.collectReplaceCoordinationTargets(ctx.store, ctx.reg);
      expect(targets.ok).toBe(true);
      if (c.valid) {
        expect(targets.pending.length).toBe(0);
      } else {
        expect(targets.pending.some(function (x) { return x.operationId === 'newop'; })).toBe(true);
        expect(targets.registryOperationIds.has('regNew')).toBe(true);
        expect(targets.registryOperationIds.has('regOld')).toBe(true);
        expect(targets.credentialIds.has('new')).toBe(true);
        expect(targets.credentialIds.has('old')).toBe(true);
      }
    });
  });

  test('共享白名单仅包含 deleted/missing/revoked，其余状态均拒绝', function () {
    expect(Array.from(coordination.TRUSTED_OLD_CREDENTIAL_GONE_STATUSES).slice().sort()).toEqual(['deleted', 'missing', 'revoked']);
    ['deleted', 'missing', 'revoked'].forEach(function (s) {
      expect(coordination.isTrustedOldCredentialGoneStatus(s)).toBe(true);
    });
    ['active', 'pending', 'pending_migration', 'unknown', 'error', 'revoking', 'deleting', 'delete_pending', '', 'mystery'].forEach(function (s) {
      expect(coordination.isTrustedOldCredentialGoneStatus(s)).toBe(false);
    });
  });

  test('真实崩溃恢复：completed:true 但旧凭据 pending_migration → 不返回 alreadyCompleted，保持 pending 且不删新凭据/不破坏新绑定', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R8C' });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);
    mutateOps(dir, function (doc) {
      for (const id of Object.keys(doc.operations)) {
        const r = doc.operations[id];
        if (id !== seed.oldOpId && r && r.replaceRecovery) {
          r.replaceRecovery.stage = 'committed';
          r.replaceRecovery.completed = true;
          r.replaceRecovery.rolledBack = false;
          r.replaceRecovery.lastErrorCode = null;
        }
      }
    });
    const env = h.createPersistentEnv({ dir: dir });
    try {
      env.store.run("UPDATE ai_credentials SET status = 'pending_migration' WHERE credential_id = ?", [seed.oldCid]);
    } finally { closeEnvHard(env); }

    const rec = run006(dir, recoverSpec006(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.listedBefore.pending.length).toBe(1);
    expect(rec.result.listedBefore.pending[0].completedInvalid).toBe(true);
    expect(rec.result.first.ok).toBe(false);
    expect(rec.result.first.pending).toBe(1);
    const first = rec.result.first.results[0];
    expect(first.ok).toBe(false);
    expect(first.alreadyCompleted).toBe(false);
    expect(first.action).toBe('replace_recovery_pending');
    expect(first.reasonCode).toBe('old_credential_state_uncertain');
    expect(first.stateClass).toBe('old_credential_state_uncertain');
    expect(first.retryable).toBe(true);
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('pending_migration');
    expect(after.credentials.new.status).toBe('active');
    expect(after.oldBinding).toBe(after.credentials.newId);
    expect(after.newOperation.completed).toBe(false);
    expect(after.newOperation.stage).toBe('rolling_back_partial');
    // 恢复重试幂等：仍在待恢复列表，状态不消失
    expect(rec.result.second.scanned).toBe(1);
    expect(rec.result.second.pending).toBe(1);
    expect(rec.result.second.results[0].reasonCode).toBe('old_credential_state_uncertain');
  });
});

// ===========================================================================
// R6：readOperations 失败语义与 Coordinator fail-closed defer
// ===========================================================================
describe('Repair 007 / R6 readOperations 与 Coordinator 读取失败', function () {
  test('readOperations 区分成功空、成功有记录与各类失败', function () {
    expect(coordination.readOperations({ getSettingKv: function () { return null; } })).toEqual({ ok: true, operations: {}, reasonCode: 'ok' });
    expect(coordination.readOperations({ getSettingKv: function () { return ''; } })).toEqual({ ok: true, operations: {}, reasonCode: 'ok' });
    const good = coordination.readOperations({
      getSettingKv: function () {
        return JSON.stringify({ version: 1, operations: { a: { operationId: 'a', state: 'created' } } });
      }
    });
    expect(good.ok).toBe(true);
    expect(good.operations.a.operationId).toBe('a');

    expect(coordination.readOperations(null)).toMatchObject({ ok: false, reasonCode: 'operation_state_store_unavailable' });
    expect(coordination.readOperations({})).toMatchObject({ ok: false, reasonCode: 'operation_state_store_unavailable' });
    expect(coordination.readOperations({ getSettingKv: function () { throw new Error('read_boom'); } }))
      .toMatchObject({ ok: false, reasonCode: 'operation_state_read_failed' });
    expect(coordination.readOperations({ getSettingKv: function () { return '{bad-json'; } }))
      .toMatchObject({ ok: false, reasonCode: 'operation_state_parse_failed' });
    expect(coordination.readOperations({ getSettingKv: function () { return '[]'; } }))
      .toMatchObject({ ok: false, reasonCode: 'operation_state_corrupt' });
    expect(coordination.readOperations({ getSettingKv: function () { return '{"operations":[]}'; } }))
      .toMatchObject({ ok: false, reasonCode: 'operation_state_corrupt' });
    expect(coordination.readOperations({ getSettingKv: function () { return '{"operations":{"x":null}}'; } }))
      .toMatchObject({ ok: false, reasonCode: 'operation_state_corrupt' });
  });

  test('collectReplaceCoordinationTargets 读取失败时显式报错而非返回空目标', function () {
    const badStore = { getSettingKv: function () { throw new Error('boom'); } };
    const targets = coordination.collectReplaceCoordinationTargets(badStore, null);
    expect(targets.ok).toBe(false);
    expect(targets.readFailed).toBe(true);
    expect(targets.reasonCode).toBe('operation_state_read_failed');
    expect(targets.pending.length).toBe(0);
  });

  test('Coordinator 无法确认 replaceRecovery 状态（抛异常/解析失败/结构损坏）→ 所有候选 operation 安全 defer，无副作用', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'R6C' });
    const env = h.createPersistentEnv({ dir: dir });
    try {
      env.registry.insertOperation({
        operationId: 'op_r007_read_fail',
        kind: 'revoke',
        credentialId: seed.oldCid,
        phase: 'revoke_pending',
        status: 'in_progress',
        operationSnapshot: { capabilityId: seed.capabilityId, consumerId: seed.primaryConsumerId }
      });
      const origGet = env.store.getSettingKv.bind(env.store);
      const modes = [
        { name: 'throw', fn: function () { throw new Error('injected_read_failure'); }, reason: 'operation_state_read_failed' },
        { name: 'parse', fn: function () { return '{broken-json'; }, reason: 'operation_state_parse_failed' },
        { name: 'corrupt', fn: function () { return '{"operations":[]}'; }, reason: 'operation_state_corrupt' }
      ];
      for (const mode of modes) {
        env.store.getSettingKv = function (key) {
          if (key === 'voiceOnlineOperations') return mode.fn();
          return origGet(key);
        };
        const res = await env.service.coordinator.recoverAllOperations();
        expect(res.ok).toBe(false);
        expect(res.reasonCode).toBe(mode.reason);
        const hit = (res.results || []).filter(function (x) { return x.operationId === 'op_r007_read_fail'; })[0];
        expect(hit).toBeTruthy();
        expect(hit.ok).toBe(false);
        expect(hit.skipped).toBe(true);
        expect(hit.deferred).toBe(true);
        expect(hit.waiting).toBe(true);
        expect(hit.reasonCode).toBe(mode.reason);
        const cred = env.registry.getCredential(seed.oldCid);
        expect(cred.status).toBe('active');
        const listed = env.registry.getOperation('op_r007_read_fail');
        expect(listed.phase).toBe('revoke_pending');
      }
    } finally { closeEnvHard(env); }
  });

  test('正常无记录启动（voiceOnlineOperations 无键且无候选 operation）→ recoverAllOperations 不无故失败', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      expect(env.store.getSettingKv('voiceOnlineOperations')).toBeNull();
      const res = await env.service.coordinator.recoverAllOperations();
      expect(res.ok).toBe(true);
      expect(res.reasonCode).toBeNull();
      expect(Array.isArray(res.results)).toBe(true);
    } finally { closeEnvHard(env); }
  });
});

// ===========================================================================
// CAS：适配器失败/重试、Store 嵌套兜底、Manager 兼容回退
// ===========================================================================
describe('Repair 007 / CAS 持久化与兼容回退', function () {
  function adapterWithStore(store) {
    const s = Object.assign({ compareAndSwapSettingKv: function () { return { ok: true, conflict: false }; } }, store);
    return operationStorage.createOnlineVoiceOperationStorage({ store: s });
  }

  test('CAS 适配器：读取异常/JSON 损坏/结构损坏/CAS 持久化失败 → operation_state_persist_failed', function () {
    const baseRecord = { operationId: 'op1', revision: 0, providerId: 'deepseek' };
    const s1 = adapterWithStore({ getSettingKv: function () { throw new Error('read_boom'); } });
    expect(s1.compareAndSwapOperation('op1', null, baseRecord)).toMatchObject({ ok: false, conflict: false, reasonCode: 'operation_state_persist_failed' });
    const s2 = adapterWithStore({ getSettingKv: function () { return '{bad'; } });
    expect(s2.compareAndSwapOperation('op1', null, baseRecord)).toMatchObject({ ok: false, conflict: false, reasonCode: 'operation_state_persist_failed' });
    const s3 = adapterWithStore({ getSettingKv: function () { return '{"operations":[]}'; } });
    expect(s3.compareAndSwapOperation('op1', null, baseRecord)).toMatchObject({ ok: false, conflict: false, reasonCode: 'operation_state_persist_failed' });
    const s4 = adapterWithStore({
      getSettingKv: function () { return null; },
      compareAndSwapSettingKv: function () { return { ok: false, conflict: false, persistFailed: true }; }
    });
    expect(s4.compareAndSwapOperation('op1', null, baseRecord)).toMatchObject({ ok: false, conflict: false, reasonCode: 'operation_state_persist_failed' });
  });

  test('CAS 适配器：整文档冲突后重读重试并保留其他 operation 的最新更新', function () {
    let doc = JSON.stringify({ version: 1, operations: { other: { operationId: 'other', revision: 0, providerId: 'p' } } });
    let calls = 0;
    const store = {
      getSettingKv: function () { return doc; },
      compareAndSwapSettingKv: function (key, expected, next) {
        calls += 1;
        if (calls === 1) {
          doc = JSON.stringify({ version: 1, operations: {
            other: { operationId: 'other', revision: 0, providerId: 'p' },
            other2: { operationId: 'other2', revision: 0, providerId: 'p' }
          } });
          return { ok: false, conflict: true, current: doc };
        }
        if (String(expected) !== String(doc)) return { ok: false, conflict: true, current: doc };
        doc = next;
        return { ok: true, conflict: false, current: next };
      }
    };
    const adapter = operationStorage.createOnlineVoiceOperationStorage({ store: store });
    const res = adapter.compareAndSwapOperation('target', null, { operationId: 'target', revision: 0, providerId: 'p' });
    expect(res.ok).toBe(true);
    expect(calls).toBe(2);
    const parsed = JSON.parse(doc);
    expect(parsed.operations.other).toBeTruthy();
    expect(parsed.operations.other2).toBeTruthy();
    expect(parsed.operations.target.operationId).toBe('target');
  });

  test('CAS 适配器：目标 revision 冲突直接返回 operation_state_changed 且不写；连续冲突耗尽仍返回当前目标', function () {
    const docTarget = JSON.stringify({ version: 1, operations: { target: { operationId: 'target', revision: 2, providerId: 'p' } } });
    let casCalls = 0;
    const s1 = operationStorage.createOnlineVoiceOperationStorage({ store: {
      getSettingKv: function () { return docTarget; },
      compareAndSwapSettingKv: function () { casCalls += 1; return { ok: true, conflict: false }; }
    } });
    const conflict = s1.compareAndSwapOperation('target', 1, { operationId: 'target', revision: 2, providerId: 'p' });
    expect(conflict).toMatchObject({ ok: false, conflict: true, reasonCode: 'operation_state_changed' });
    expect(conflict.current.revision).toBe(2);
    expect(casCalls).toBe(0);

    let conflicts = 0;
    const s2 = operationStorage.createOnlineVoiceOperationStorage({ store: {
      getSettingKv: function () { return docTarget; },
      compareAndSwapSettingKv: function () { conflicts += 1; return { ok: false, conflict: true }; }
    } });
    const exhausted = s2.compareAndSwapOperation('target', 2, { operationId: 'target', revision: 3, providerId: 'p' });
    expect(conflicts).toBe(32);
    expect(exhausted).toMatchObject({ ok: false, conflict: true, reasonCode: 'operation_state_changed' });
    expect(exhausted.current).toBeTruthy();
    expect(exhausted.current.revision).toBe(2);
  });

  test('Manager 兼容回退：load 抛异常或返回损坏文档时不动 save 覆盖，返回 operation_state_persist_failed', async function () {
    async function runCase(loadFn) {
      const dir = makeDir();
      const env = h.createPersistentEnv({ dir: dir });
      try {
        let saved = false;
        const fakeStorage = {
          load: loadFn,
          save: function () { saved = true; }
        };
        const mgr = env.buildManager({ storage: fakeStorage });
        const prep = mgr.prepare({ providerId: 'deepseek', scope: h.pilotScope(env.tts, 'deepseek') });
        return { prep: prep, saved: saved };
      } finally { closeEnvHard(env); }
    }
    const thrown = await runCase(function () { throw new Error('load_boom'); });
    expect(thrown.prep.ok).toBe(false);
    expect(thrown.prep.reasonCode).toBe('operation_state_persist_failed');
    expect(thrown.saved).toBe(false);
    const corrupt = await runCase(function () { return '{bad-json'; });
    expect(corrupt.prep.ok).toBe(false);
    expect(corrupt.prep.reasonCode).toBe('operation_state_persist_failed');
    expect(corrupt.saved).toBe(false);
  });

  test('Manager 兼容回退：正常空存储仍可 prepare 并调用 save（不破坏旧 storage 兼容）', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      let savedDoc = null;
      const fakeStorage = {
        load: function () { return null; },
        save: function (doc) { savedDoc = JSON.parse(JSON.stringify(doc)); }
      };
      const mgr = env.buildManager({ storage: fakeStorage });
      const prep = mgr.prepare({ providerId: 'deepseek', scope: h.pilotScope(env.tts, 'deepseek') });
      expect(prep.ok).toBe(true);
      expect(prep.action).toBe('created_operation');
      expect(savedDoc && savedDoc.operations && savedDoc.operations[prep.operation.operationId]).toBeTruthy();
    } finally { closeEnvHard(env); }
  });

  test('SQLite 嵌套事务兜底：expected=null 可更新已存在的 NULL 值行，也可插入不存在键，事务仍可 COMMIT', function () {
    const dir = makeDir();
    const dbFile = path.join(dir, 'nested.db');
    const mod = loadStoreFresh(false);
    restoreDrivers();
    const store = new mod.Store(dbFile);
    try {
      expect(store.mode).toBe('sqlite');
      store.ensureSettingsKvTable();
      store.run("INSERT INTO settings_kv (k, v, updated_at) VALUES ('nullrow', NULL, ?)", [new Date().toISOString()]);
      store.db.exec('BEGIN');
      const r1 = store.compareAndSwapSettingKv('nullrow', null, 'v1');
      store.db.exec('COMMIT');
      expect(r1.ok).toBe(true);
      expect(store.getSettingKv('nullrow')).toBe('v1');

      store.db.exec('BEGIN');
      const r2 = store.compareAndSwapSettingKv('newrow', null, 'v2');
      store.db.exec('COMMIT');
      expect(r2.ok).toBe(true);
      expect(store.getSettingKv('newrow')).toBe('v2');
      expect(store.db.inTransaction === true || store.db.isTransaction === true).toBe(false);

      // 同场景再次按 expected=null 应冲突，不覆盖已有值
      const r3 = store.compareAndSwapSettingKv('newrow', null, 'v3');
      expect(r3.ok).toBe(false);
      expect(r3.conflict).toBe(true);
      expect(store.getSettingKv('newrow')).toBe('v2');

      // Repair 007 / CAS 自检：嵌套事务兜底中非空 expected 不得匹配 NULL 行或另一旧值
      store.run("INSERT INTO settings_kv (k, v, updated_at) VALUES ('nullrow2', NULL, ?)", [new Date().toISOString()]);
      store.db.exec('BEGIN');
      const r4 = store.compareAndSwapSettingKv('nullrow2', 'not-the-current-value', 'v4');
      const r5 = store.compareAndSwapSettingKv('newrow', 'stale-value', 'v5');
      store.db.exec('COMMIT');
      expect(r4.ok).toBe(false);
      expect(r4.conflict).toBe(true);
      expect(r4.current).toBeNull();
      expect(r5.ok).toBe(false);
      expect(r5.conflict).toBe(true);
      expect(r5.current).toBe('v2');
      expect(store.getSettingKv('newrow')).toBe('v2');
    } finally { try { store.close && store.close(); } catch (_e) {} }
  });
});

// ===========================================================================
// LOCK：恢复互斥异常释放与调用入口
// ===========================================================================
describe('Repair 007 / LOCK 恢复入口互斥与异常释放', function () {
  test('runWithRecoveryMutex：任务抛出/reject 后释放锁，后续任务继续；同上下文嵌套异常不毒化', async function () {
    const events = [];
    const p1 = coordination.runWithRecoveryMutex(async function () {
      events.push('A-start');
      await new Promise(function (r) { setTimeout(r, 15); });
      events.push('A-throw');
      throw new Error('boom-A');
    });
    let threw = false;
    try { await p1; } catch (e) { threw = /boom-A/.test(String(e && e.message)); }
    expect(threw).toBe(true);
    const b = await coordination.runWithRecoveryMutex(async function () {
      events.push('B');
      return 'B-ok';
    });
    expect(b).toBe('B-ok');

    const outer = await coordination.runWithRecoveryMutex(async function () {
      events.push('outer');
      let nestedThrew = false;
      try {
        await coordination.runWithRecoveryMutex(async function () {
          events.push('inner');
          throw new Error('inner-boom');
        });
      } catch (e) { nestedThrew = /inner-boom/.test(String(e && e.message)); }
      const tail = await coordination.runWithRecoveryMutex(async function () { events.push('outer-tail'); return 'tail-ok'; });
      return { nestedThrew: nestedThrew, tail: tail };
    });
    expect(outer.nestedThrew).toBe(true);
    expect(outer.tail).toBe('tail-ok');
    expect(events).toEqual(['A-start', 'A-throw', 'B', 'outer', 'inner', 'outer-tail']);
  });

  test('恢复入口异常后仍可继续：Manager.recoverReplace 非法输入失败不毒化，后续 runWithRecoveryMutex 正常执行', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const mgr = env.buildManager();
      const bad = await mgr.recoverReplace({});
      expect(bad.ok).toBe(false);
      const after = await coordination.runWithRecoveryMutex(async function () { return 'after-ok'; });
      expect(after).toBe('after-ok');
      const listed = mgr.listPendingReplacements();
      expect(listed.ok).toBe(true);
    } finally { closeEnvHard(env); }
  });
});
