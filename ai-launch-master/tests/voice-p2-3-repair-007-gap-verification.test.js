// P2-3 Repair 007 缺口核查与定点补修专项（ISS-001 .. ISS-009）
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const h = require('./helpers/repair-005-env');
const { restoreDrivers } = require('./helpers/plan-store');
const coordination = require('../electron/voice/online-voice-recovery-coordination');
const operationStorage = require('../electron/voice/online-voice-operation-storage');

const ROOT = path.join(__dirname, '..');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
const STORE_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
const CHILD005 = path.join(__dirname, 'helpers', 'repair-005-child.js');
const CHILD006 = path.join(__dirname, 'helpers', 'repair-006-child.js');

const tmpDirs = [];
function makeDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-repair007-gap-'));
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
  const o = opts || {};
  const env = h.createPersistentEnv({ dir: dir });
  try {
    const seed = await seedInEnv(env, o);
    seed.dir = dir;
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
function run005Crash(dir, seed, scenario) { return runWorker(CHILD005, dir, crashSpec005(seed, scenario)); }
function run006(dir, spec) { return runWorker(CHILD006, dir, spec); }
function setCredStatus(dir, cid, status) {
  const env = h.createPersistentEnv({ dir: dir });
  try {
    env.store.run('UPDATE ai_credentials SET status = ? WHERE credential_id = ?', [status, cid]);
  } finally { closeEnvHard(env); }
}
function docOpCountAndRaw(env) {
  return env.store.getSettingKv('voiceOnlineOperations');
}

// ===========================================================================
// ISS-001：Manager 读取失败不得解释为空记录 / ok:true scanned:0
// ===========================================================================
describe('ISS-001 Manager 读取失败显式错误、无副作用、可重试', function () {
  test('真实 Manager 调用链：storage.load 抛错时 listPending/recover/recoverReplace/get/list/reconcile 显式失败且无副作用，恢复后可重试', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'ISS001' });
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const rawBefore = docOpCountAndRaw(env);
      const credBefore = env.registry.listCredentials().map(function (c) { return c.credentialId + ':' + c.status; }).sort();
      let failRead = true;
      let writeCalls = 0;
      const wrappedStorage = Object.assign({}, env.storage, {
        load: function () {
          if (failRead) throw new Error('injected_read_failure');
          return env.storage.load();
        },
        save: function (o) { writeCalls += 1; return env.storage.save(o); },
        compareAndSwapOperation: function () {
          writeCalls += 1;
          return env.storage.compareAndSwapOperation.apply(env.storage, arguments);
        }
      });
      const mgr = env.buildManager({ storage: wrappedStorage });

      const listed = mgr.listPendingReplacements();
      expect(listed.ok).toBe(false);
      expect(listed.reasonCode).toBe('operation_state_read_failed');
      expect(listed.retryable).toBe(true);
      expect(listed.readFailed).toBe(true);
      expect(listed.scanned).toBe(0);
      expect(listed.pending).toEqual([]);

      const rec = await mgr.recoverPendingReplacements();
      expect(rec.ok).toBe(false);
      expect(rec.reasonCode).toBe('operation_state_read_failed');
      expect(rec.retryable).toBe(true);
      expect(rec.readFailed).toBe(true);
      expect(rec.scanned).toBe(0);
      expect(rec.recovered).toBe(0);
      expect(rec.pending).toBe(0);
      expect(rec.results).toEqual([]);

      const rep = await mgr.recoverReplace({ operationId: seed.oldOpId });
      expect(rep.ok).toBe(false);
      expect(rep.reasonCode).toBe('operation_state_read_failed');
      expect(rep.action).toBe('replace_recovery_pending');
      expect(rep.pending).toBe(true);
      expect(rep.retryable).toBe(true);
      expect(rep.readFailed).toBe(true);

      const got = mgr.get({ operationId: seed.oldOpId });
      expect(got.ok).toBe(false);
      expect(got.reasonCode).toBe('operation_state_read_failed');
      expect(got.retryable).toBe(true);
      expect(got.readFailed).toBe(true);

      const lst = mgr.list({});
      expect(lst.ok).toBe(false);
      expect(lst.reasonCode).toBe('operation_state_read_failed');

      const recon = mgr.reconcile({ operationId: seed.oldOpId });
      expect(recon.ok).toBe(false);
      expect(recon.reasonCode).toBe('operation_state_read_failed');
      expect(recon.retryable).toBe(true);

      // 无写入/凭据/binding 副作用
      expect(writeCalls).toBe(0);
      expect(docOpCountAndRaw(env)).toBe(rawBefore);
      const credAfter = env.registry.listCredentials().map(function (c) { return c.credentialId + ':' + c.status; }).sort();
      expect(credAfter).toEqual(credBefore);

      // 读取恢复后重试成功（失败结果未被缓存成空记录）
      failRead = false;
      const listed2 = mgr.listPendingReplacements();
      expect(listed2.ok).toBe(true);
      expect(Array.isArray(listed2.pending)).toBe(true);
      const rec2 = await mgr.recoverPendingReplacements();
      expect(rec2.ok).toBe(true);
      const lst2 = mgr.list({});
      expect(lst2.ok).toBe(true);
      expect(lst2.operations.length).toBeGreaterThan(0);
    } finally { env.close(); }
  });

  test('真实 store 坏 JSON / 结构损坏 / 记录损坏：显式 corrupt 错误，不返回 ok:true scanned:0，不改写持久化', async function () {
    const dir = makeDir();
    await seedDirOld(dir, { tag: 'ISS001B' });
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const goodRaw = docOpCountAndRaw(env);
      expect(typeof goodRaw).toBe('string');
      const badPayloads = [
        '{not-json',
        '[]',
        '{"version":1,"operations":[]}',
        '{"version":1,"operations":{"bad":"not-an-object"}}'
      ];
      for (const payload of badPayloads) {
        env.store.upsertSettingKv('voiceOnlineOperations', payload);
        const mgr = env.buildManager();
        const listed = mgr.listPendingReplacements();
        expect(listed.ok).toBe(false);
        expect(['operation_state_corrupt', 'operation_state_parse_failed']).toContain(listed.reasonCode);
        expect(listed.retryable).toBe(true);
        expect(listed.readFailed).toBe(true);
        expect(listed.scanned).toBe(0);
        expect(listed.pending).toEqual([]);
        const rec = await mgr.recoverPendingReplacements();
        expect(rec.ok).toBe(false);
        expect(rec.retryable).toBe(true);
        expect(rec.readFailed).toBe(true);
        expect(rec.scanned).toBe(0);
        expect(rec.results).toEqual([]);
        // 未改写损坏数据
        expect(env.store.getSettingKv('voiceOnlineOperations')).toBe(payload);
      }
      env.store.upsertSettingKv('voiceOnlineOperations', goodRaw);
      const mgrAfter = env.buildManager();
      const listedAfter = mgrAfter.listPendingReplacements();
      expect(listedAfter.ok).toBe(true);
      expect(listedAfter.scanned).toBe(0);
      expect(listedAfter.pending).toEqual([]);
    } finally { env.close(); }
  });

  test('真实空存储（无 operations 文档）仍为成功空集合 ok:true scanned:0（与读取失败区分）', function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const mgr = env.buildManager();
      const listed = mgr.listPendingReplacements();
      expect(listed.ok).toBe(true);
      expect(listed.scanned).toBe(0);
      expect(listed.pending).toEqual([]);
      expect(listed.reasonCode).toBeUndefined();
    } finally { env.close(); }
  });
});

// ===========================================================================
// ISS-003：revoking/deleting/delete_pending 不得视为已消失；状态转换测试
// ===========================================================================
describe('ISS-003 未决旧凭据状态保持 pending，前向/回滚状态转换', function () {
  const pendingStatuses = ['revoking', 'deleting', 'delete_pending', 'pending_migration'];
  for (const st of pendingStatuses) {
    test('真实崩溃后旧凭据 ' + st + ' → 保持 pending 不删新凭据；转为 deleted 后可前向收敛 committed', async function () {
      const dir = makeDir();
      const seed = await seedDirOld(dir, { tag: 'ISS003-' + st });
      const crash = run005Crash(dir, seed, 'new_created');
      expect(crash.status).toBe(44);
      setCredStatus(dir, seed.oldCid, st);
      const rec = run006(dir, recoverSpec006(seed));
      expect(rec.status).toBe(0);
      expect(rec.result.listedBefore.pending.length).toBe(1);
      expect(rec.result.first.ok).toBe(false);
      expect(rec.result.first.pending).toBe(1);
      const first = rec.result.first.results[0];
      expect(first.ok).toBe(false);
      expect(first.reasonCode).toBe('old_credential_state_uncertain');
      expect(first.retryable).toBe(true);
      const after = rec.result.afterFirst;
      expect(after.credentials.old.status).toBe(st);
      expect(after.credentials.new.status).toBe('active');
      expect(after.oldBinding).toBe(after.credentials.newId);
      expect(after.newOperation.completed).toBe(false);
      expect(after.newOperation.stage).not.toBe('committed');

      // 状态转换：旧凭据可靠进入 deleted → 下次恢复前向收敛
      setCredStatus(dir, seed.oldCid, 'deleted');
      const rec2 = run006(dir, recoverSpec006(seed));
      expect(rec2.status).toBe(0);
      expect(rec2.result.first.ok).toBe(true);
      expect(rec2.result.first.results[0].action).toBe('replaced');
      const after2 = rec2.result.afterFirst;
      expect(after2.credentials.new.status).toBe('active');
      expect(after2.newOperation.stage).toBe('committed');
      expect(after2.newOperation.completed).toBe(true);
      expect(after2.oldBinding).toBe(after2.credentials.newId);
    }, 120000);
  }

  test('旧凭据仍 active → 恢复回滚新凭据、恢复旧绑定并标记 restored（幂等）', async function () {
    const dir = makeDir();
    const seed = await seedDirOld(dir, { tag: 'ISS003-RB' });
    const crash = run005Crash(dir, seed, 'new_created');
    expect(crash.status).toBe(44);
    const rec = run006(dir, recoverSpec006(seed));
    expect(rec.status).toBe(0);
    expect(rec.result.first.ok).toBe(true);
    expect(rec.result.first.results[0].action).toBe('restored');
    const after = rec.result.afterFirst;
    expect(after.credentials.old.status).toBe('active');
    expect(after.credentials.new.status).toBe('deleted');
    expect(after.oldBinding).toBe(seed.oldCid);
    expect(after.newOperation.stage).toBe('restored');
    expect(after.newOperation.completed).toBe(true);
    const rec2 = run006(dir, recoverSpec006(seed));
    expect(rec2.status).toBe(0);
    expect(rec2.result.listedBefore.pending.length).toBe(0);
    expect(rec2.result.first.scanned).toBe(0);
  }, 120000);
});

// ===========================================================================
// ISS-004：Coordinator/Service 读取失败不得解释为空集合并正常启动
// ===========================================================================
describe('ISS-004 service.initialize 在协调读取失败时显式失败并保持 Resolver 关闭', function () {
  test('坏 JSON 导致 recoverAllOperations ok:false → initialize 返回显式错误 + retryable，Resolver 关闭；修复后可重试成功', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      env.store.upsertSettingKv('voiceOnlineOperations', '{bad-json');
      const failed = await env.service.initialize();
      expect(failed.ok).toBe(false);
      expect(failed.reasonCode).toBe('operation_state_parse_failed');
      expect(failed.retryable).toBe(true);
      expect(env.service.isOpen()).toBe(false);
      expect(env.service.getOpenError()).toBe('operation_state_parse_failed');
      expect(env.service.getInitResult().ok).toBe(false);
      expect(env.registry.listRecoverableOperations().length).toBe(0);
      const blocked = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', context: {} });
      expect(blocked.ok).toBe(false);

      env.store.deleteSettingKv('voiceOnlineOperations');
      const fixed = await env.service.initialize();
      expect(fixed.ok).toBe(true);
      expect(fixed.reasonCode).toBe('ok');
      expect(env.service.isOpen()).toBe(true);
      expect(env.service.getOpenError()).toBeNull();
    } finally { env.close(); }
  });

  test('结构损坏同样显式失败且不产生恢复副作用', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      env.store.upsertSettingKv('voiceOnlineOperations', '{"version":1,"operations":[]}');
      const failed = await env.service.initialize();
      expect(failed.ok).toBe(false);
      expect(failed.reasonCode).toBe('operation_state_corrupt');
      expect(failed.retryable).toBe(true);
      expect(env.service.isOpen()).toBe(false);
      expect(env.store.getSettingKv('voiceOnlineOperations')).toBe('{"version":1,"operations":[]}');
    } finally { env.close(); }
  });
});

// ===========================================================================
// ISS-005：启动门闩分级 ready / degraded（可重试 pending）/ failed（硬失败）
// ===========================================================================
describe('ISS-005 启动门闩分级与窗口创建联动（真实 main.js IIFE VM）', function () {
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
    const calls = { createWindow: 0, ensureMainWindow: [], recoveryCalls: 0, logs: [] };
    const sandbox = {
      console: console,
      Promise: Promise,
      Date: Date,
      logger: {
        info: function (m, x) { calls.logs.push({ level: 'info', m: m, x: x }); },
        warn: function (m, x) { calls.logs.push({ level: 'warn', m: m, x: x }); },
        error: function (m, x) { calls.logs.push({ level: 'error', m: m, x: x }); }
      },
      stageMark: function () {},
      __dirname: ROOT,
      createWindow: function () { calls.createWindow += 1; },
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
      reconcileVoiceAiCredentialRefs: async function () { return { ok: true, updated: 0, mismatches: 0, mismatchProviders: [] }; },
      createAiCredentialService: function () {
        const initRes = o.aiInit || { ok: true, reasonCode: 'ok' };
        return {
          available: true,
          initialize: async function () { return initRes; },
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

  test('恢复全部成功 → gate=ready，创建主窗口一次，无降级诊断', async function () {
    const r = await runIife({});
    expect(r.sb.startupRecoveryGate).toBe('ready');
    expect(r.sb.startupRecoveryDegraded).toBe(false);
    expect(r.calls.createWindow).toBe(1);
    expect(r.sb.startupRecoveryDiagnostic).toBeNull();
  });

  test('可重试 pending（读取失败 retryable/readFailed）→ gate=degraded，允许安全降级建窗，保留诊断且不自动重试', async function () {
    const r = await runIife({
      recoveryResult: {
        ok: false, reasonCode: 'operation_state_read_failed', errorCode: 'operation_state_read_failed',
        retryable: true, readFailed: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: []
      }
    });
    expect(r.sb.startupRecoveryGate).toBe('degraded');
    expect(r.sb.startupRecoveryDegraded).toBe(true);
    expect(r.calls.createWindow).toBe(1);
    expect(r.calls.recoveryCalls).toBe(1); // 无自动重试循环（禁止冲突自动恢复）
    expect(r.sb.startupRecoveryDiagnostic).toBeTruthy();
    expect(r.sb.startupRecoveryDiagnostic.reasonCode).toBe('operation_state_read_failed');
    expect(r.sb.startupRecoveryDiagnostic.retryable).toBe(true);
    expect(r.sb.startupRecoveryDiagnostic.degraded).toBe(true);
    expect(String(r.sb.startupRecoveryDiagnostic.note)).toContain('no automatic conflicting recovery');
    expect(r.sb.startupRecoveryDiagnostic.retryAction).toBe('voice-online:credential-recover-replace');
  });

  test('可重试 pending（pending>0 failed=0 无显式 retryable）→ 仍为 degraded', async function () {
    const r = await runIife({
      recoveryResult: { ok: false, reasonCode: 'replace_recovery_pending', scanned: 1, recovered: 0, pending: 1, failed: 0, results: [] }
    });
    expect(r.sb.startupRecoveryGate).toBe('degraded');
    expect(r.calls.createWindow).toBe(1);
  });

  test('scan 扫描异常 recover_scan_failed(retryable) → degraded；抛错异常 → 硬 failed 不建窗', async function () {
    const r1 = await runIife({
      recoveryResult: { ok: false, reasonCode: 'recover_scan_failed', retryable: true, readFailed: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: [] }
    });
    expect(r1.sb.startupRecoveryGate).toBe('degraded');
    expect(r1.calls.createWindow).toBe(1);

    const r2 = await runIife({ recoveryThrow: true });
    expect(r2.sb.startupRecoveryGate).toBe('failed');
    expect(r2.calls.createWindow).toBe(0);
    expect(r2.sb.startupRecoveryDiagnostic.retryable).toBe(false);
    expect(String(r2.sb.startupRecoveryDiagnostic.recoveryPath)).toContain('重启');
  });

  test('硬失败（AI 一致性校验失败）→ gate=failed，不建窗，给出恢复路径诊断', async function () {
    const r = await runIife({ aiInit: { ok: false, reasonCode: 'consistency_failed' } });
    expect(r.sb.startupRecoveryGate).toBe('failed');
    expect(r.sb.startupRecoveryDegraded).toBe(false);
    expect(r.calls.createWindow).toBe(0);
    expect(r.sb.startupRecoveryDiagnostic).toBeTruthy();
    expect(r.sb.startupRecoveryDiagnostic.retryable).toBe(false);
    expect(r.sb.startupRecoveryDiagnostic.reasonCode).toBe('consistency_failed');
    expect(String(r.sb.startupRecoveryDiagnostic.recoveryPath)).toContain('voice-online:credential-recover-replace');
  });

  test('main.js 源码保留既有门闩断言并包含 degraded 结算与 ensureMainWindow 允许 degraded', function () {
    expect(MAIN_SRC).toContain("startupRecoveryGate = _startupRecoveryFailed ? 'failed' : 'ready';");
    expect(MAIN_SRC).toContain("startupRecoveryGate === 'ready' && _startupRecoveryRetryPending");
    expect(MAIN_SRC).toContain("startupRecoveryGate = 'degraded';");
    const iEnsure = MAIN_SRC.indexOf('function ensureMainWindow(source) {');
    const ensureBody = MAIN_SRC.slice(iEnsure, iEnsure + 1400);
    expect(ensureBody).toContain("typeof startupRecoveryGate !== 'undefined'");
    expect(ensureBody).toContain("startupRecoveryGate !== 'degraded'");
    expect(ensureBody).toContain('startupRecoveryPendingRequest = true;');
  });

  test('ensureMainWindow VM：degraded 允许建窗且不挂起请求；pending/failed 拒绝并挂起', function () {
    const iEnsure = MAIN_SRC.indexOf('function ensureMainWindow(source) {');
    let j = MAIN_SRC.indexOf('{', iEnsure);
    let depth = 0;
    for (; j < MAIN_SRC.length; j++) {
      if (MAIN_SRC[j] === '{') depth++;
      else if (MAIN_SRC[j] === '}') { depth--; if (depth === 0) { j++; break; } }
    }
    const ensureFn = MAIN_SRC.slice(iEnsure, j);
    function makeSandbox(gate) {
      const created = [];
      const focus = [];
      const logs = [];
      const fakeWin = { isDestroyed: function () { return false; } };
      const src = [
        'var bootAborted = false;',
        'var startupRecoveryGate = ' + JSON.stringify(gate) + ';',
        'var startupRecoveryPendingRequest = false;',
        'var mainWindowCreating = false;',
        'var mainWindow = null;',
        ensureFn,
        'function createWindow() { __created.push(1); mainWindow = __fakeWin; return mainWindow; }',
        'function requestMainWindowFocus() { __focus.push(1); }',
        'function __getPending() { return startupRecoveryPendingRequest; }',
        'module.exports = { ensureMainWindow: ensureMainWindow, __getPending: __getPending, __fakeWin: __fakeWin };'
      ].join('\n');
      const sb = {
        module: { exports: {} }, __created: created, __focus: focus, __fakeWin: fakeWin,
        logger: { warn: function (m) { logs.push(String(m)); }, info: function () {}, error: function () {} },
        setTimeout: setTimeout
      };
      vm.runInNewContext(src, sb);
      return { api: sb.module.exports, created: created, logs: logs };
    }
    const d = makeSandbox('degraded');
    expect(d.api.ensureMainWindow('second-instance')).toBe(true);
    expect(d.created.length).toBe(1);
    expect(d.api.__getPending()).toBe(false);

    const p = makeSandbox('pending');
    expect(p.api.ensureMainWindow('second-instance')).toBe(false);
    expect(p.created.length).toBe(0);
    expect(p.api.__getPending()).toBe(true);

    const f = makeSandbox('failed');
    expect(f.api.ensureMainWindow('activate')).toBe(false);
    expect(f.created.length).toBe(0);
    expect(f.api.__getPending()).toBe(true);
  });
});

// ===========================================================================
// ISS-006：terminate 失败但旧凭据已 revoked → 按 Registry 实态前向收敛/pending
// ===========================================================================
describe('ISS-006 terminate 失败按 Registry 实态分支（不回滚有效新凭据）', function () {
  test('terminate 返回失败但旧凭据已 revoked 且新凭据 active → 前向收敛 replaced，不删除新凭据', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const seed = await seedInEnv(env, { newSecret: 'sk-GAP-ISS006-A-0123456789' });
      const baseService = env.service;
      let revokeCalls = 0;
      const wrappedService = Object.assign({}, baseService, {
        revoke: async function (input) {
          revokeCalls += 1;
          if (revokeCalls === 1) {
            const real = await baseService.revoke(input);
            expect(real && real.ok).toBe(true);
            return { ok: false, reasonCode: 'injected_terminate_failed', errorCode: 'injected_terminate_failed' };
          }
          return baseService.revoke(input);
        }
      });
      const mgr = env.buildManager({ getService: function () { return wrappedService; } });
      const rep = await mgr.replace({
        providerId: seed.providerId,
        operationId: seed.oldOpId,
        scope: seed.scope,
        newSecret: seed.newSecret
      });
      expect(rep.ok).toBe(true);
      expect(rep.action).toBe('replaced');
      expect(rep.credentialId).toBeTruthy();
      expect(rep.credentialId).not.toBe(seed.oldCid);
      const newCid = rep.credentialId;
      // 新凭据仍 active，未被回滚删除
      const newCred = env.registry.getCredential(newCid);
      expect(newCred && newCred.status).toBe('active');
      // 新绑定指向新凭据
      const info = env.tts.getProviderCapabilityInfo(seed.providerId);
      const binding = env.registry.getBinding(info.consumerId, info.capabilityId);
      expect(binding && binding.credentialRef && binding.credentialRef.credentialId).toBe(newCid);
      // 新操作已 committed
      const doc = h.readRawDoc(env.store);
      const newRec = doc.operations[rep.replacedOperationId];
      expect(newRec.replaceRecovery.stage).toBe('committed');
      expect(newRec.replaceRecovery.completed).toBe(true);
      expect(rep.operation && rep.operation.operationId).toBe(rep.replacedOperationId);
    } finally { env.close(); }
  });

  test('前向收敛持久化 committed 失败（故障注入）→ 返回 pending retryable，不删新凭据/不破坏新绑定；修复后重试收敛', async function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const seed = await seedInEnv(env, { newSecret: 'sk-GAP-ISS006-B-0123456789' });
      const baseService = env.service;
      let revokeCalls = 0;
      const wrappedService = Object.assign({}, baseService, {
        revoke: async function (input) {
          revokeCalls += 1;
          if (revokeCalls === 1) {
            const real = await baseService.revoke(input);
            expect(real && real.ok).toBe(true);
            return { ok: false, reasonCode: 'injected_terminate_failed' };
          }
          return baseService.revoke(input);
        }
      });
      let failCommitted = true;
      let injectedPersistFailures = 0;
      const wrappedStorage = Object.assign({}, env.storage, {
        compareAndSwapOperation: function (opId, expectedRev, record) {
          if (failCommitted && record && record.replaceRecovery && record.replaceRecovery.stage === 'committed') {
            injectedPersistFailures += 1;
            return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
          }
          return env.storage.compareAndSwapOperation(opId, expectedRev, record);
        }
      });
      const mgr = env.buildManager({ storage: wrappedStorage, getService: function () { return wrappedService; } });
      const rep = await mgr.replace({
        providerId: seed.providerId,
        operationId: seed.oldOpId,
        scope: seed.scope,
        newSecret: seed.newSecret
      });
      expect(rep.ok).toBe(false);
      expect(rep.reasonCode).toBe('operation_state_persist_failed');
      expect(rep.action).toBe('replace_recovery_pending');
      expect(rep.pending).toBe(true);
      expect(rep.retryable).toBe(true);
      expect(injectedPersistFailures).toBe(1);
      const newOpId = rep.operation && rep.operation.operationId;
      expect(newOpId).toBeTruthy();
      expect(rep.credentialId).toBeTruthy();
      const newCid = rep.credentialId;
      // 新凭据未被删除/回滚
      expect(env.registry.getCredential(newCid).status).toBe('active');
      const info = env.tts.getProviderCapabilityInfo(seed.providerId);
      const binding = env.registry.getBinding(info.consumerId, info.capabilityId);
      expect(binding && binding.credentialRef && binding.credentialRef.credentialId).toBe(newCid);
      // 持久化仍停留在非 committed，待恢复扫描可见
      const docMid = h.readRawDoc(env.store);
      expect(docMid.operations[newOpId].replaceRecovery.completed).toBe(false);
      const listed = mgr.listPendingReplacements();
      expect(listed.ok).toBe(true);
      expect(listed.pending.some(function (x) { return x.operationId === newOpId; })).toBe(true);

      // 故障解除后重试恢复收敛
      failCommitted = false;
      const fixed = await mgr.recoverReplace({ operationId: newOpId });
      expect(fixed.ok).toBe(true);
      expect(fixed.action).toBe('replaced');
      expect(env.registry.getCredential(newCid).status).toBe('active');
      const docAfter = h.readRawDoc(env.store);
      expect(docAfter.operations[newOpId].replaceRecovery.stage).toBe('committed');
      expect(docAfter.operations[newOpId].replaceRecovery.completed).toBe(true);
    } finally { env.close(); }
  });
});

// ===========================================================================
// ISS-007：恢复互斥（单进程串行 / 嵌套可重入 / 异常释放）与跨进程边界说明
// ===========================================================================
describe('ISS-007 恢复互斥与原子性边界核实', function () {
  test('不同异步上下文串行；同上下文嵌套可重入但不绕过外部排队；异常释放不毒化后续任务', async function () {
    const events = [];
    let releaseFirst;
    const firstGate = new Promise(function (resolve) { releaseFirst = resolve; });
    const p1 = coordination.runWithRecoveryMutex(async function () {
      events.push('outer-start');
      // 同异步上下文嵌套重入：直接执行，不应死锁/等待自身
      const inner = await coordination.runWithRecoveryMutex(async function () {
        events.push('inner');
        return 'inner-ok';
      });
      expect(inner).toBe('inner-ok');
      await firstGate;
      events.push('outer-end');
      return 'outer-ok';
    });
    const p2 = coordination.runWithRecoveryMutex(async function () {
      events.push('second-start');
      return 'second-ok';
    });
    await new Promise(function (r) { setTimeout(r, 20); });
    expect(events).toEqual(['outer-start', 'inner']);
    releaseFirst();
    const r1 = await p1;
    const r2 = await p2;
    expect(r1).toBe('outer-ok');
    expect(r2).toBe('second-ok');
    expect(events).toEqual(['outer-start', 'inner', 'outer-end', 'second-start']);

    // 异常释放：前一个任务 reject 后，后续任务仍能执行
    const order = [];
    const bad = coordination.runWithRecoveryMutex(async function () {
      order.push('bad');
      throw new Error('injected_recovery_boom');
    });
    const good = coordination.runWithRecoveryMutex(async function () {
      order.push('good');
      return 'recovered';
    });
    await expect(bad).rejects.toThrow('injected_recovery_boom');
    await expect(good).resolves.toBe('recovered');
    expect(order).toEqual(['bad', 'good']);
  });

  test('跨进程原子性边界：SQLite BEGIN IMMEDIATE CAS；JSON 模式无跨进程原子保证（不得宣称安全）', function () {
    // SQLite 原子 CAS 使用 BEGIN IMMEDIATE 事务
    expect(STORE_SRC).toContain("this.db.exec('BEGIN IMMEDIATE');");
    expect(STORE_SRC).toContain('db.inTransaction === true || this.db.isTransaction === true');
    // JSON 兜底模式明确声明无跨进程原子保证
    expect(STORE_SRC).toContain('JSON 兜底模式在单进程内同步比较-写（无跨进程原子保证）');
    // 操作存储适配器：CAS 不支持时返回 null 交回兼容路径，且说明兼容回退非跨进程原子
    const storageSrc = fs.readFileSync(path.join(ROOT, 'electron', 'voice', 'online-voice-operation-storage.js'), 'utf8');
    expect(storageSrc).toContain("if (typeof s.compareAndSwapSettingKv !== 'function') return null;");
    expect(storageSrc).toContain('attempt < 32');
    // 协调模块使用 AsyncLocalStorage 实现进程内互斥（非跨进程锁）
    const coordSrc = fs.readFileSync(path.join(ROOT, 'electron', 'voice', 'online-voice-recovery-coordination.js'), 'utf8');
    expect(coordSrc).toContain('new asyncHooks.AsyncLocalStorage()');
    expect(coordSrc).toContain('ownedRecoveryLock.getStore() === true');
    expect(coordSrc).not.toContain('跨进程锁');
  });
});

// ===========================================================================
// ISS-008：SQLite CAS 嵌套事务 / NULL 行 / 条件不匹配 / 兼容字段
// ===========================================================================
describe('ISS-008 SQLite CAS 嵌套事务、NULL 行、条件不匹配与字段兼容', function () {
  test('嵌套事务内（db.inTransaction=true）走单语句条件更新兜底：更新已有 NULL 行且保持事务内可见', function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const store = env.store;
      store.ensureSettingsKvTable();
      store.run("INSERT INTO settings_kv (k, v, updated_at) VALUES (?, NULL, ?)", ['cas_nested_null', '2026-01-01T00:00:00.000Z']);
      store.db.exec('BEGIN IMMEDIATE');
      let res;
      try {
        res = store.compareAndSwapSettingKv('cas_nested_null', null, 'v-nested');
        store.db.exec('COMMIT');
      } catch (e) {
        try { store.db.exec('ROLLBACK'); } catch (_e) {}
        throw e;
      }
      expect(res.ok).toBe(true);
      expect(res.conflict).toBe(false);
      expect(res.current).toBe('v-nested');
      expect(store.getSettingKv('cas_nested_null')).toBe('v-nested');
      const rows = store.all("SELECT k, v FROM settings_kv WHERE k = 'cas_nested_null'", []);
      expect(rows.length).toBe(1);
      expect(rows[0].v).toBe('v-nested');
      expect(store.db.inTransaction === true || store.db.isTransaction === true).toBe(false);
    } finally { env.close(); }
  });

  test('expected=null 仅匹配不存在或 NULL 行；非空 expected 不匹配 NULL 行且不覆盖；不产生重复行', function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const store = env.store;
      store.ensureSettingsKvTable();
      store.run("INSERT INTO settings_kv (k, v, updated_at) VALUES (?, NULL, ?)", ['cas_null_row', '2026-01-01T00:00:00.000Z']);
      // expected=null 命中已存在 NULL 行 → 更新
      const r1 = store.compareAndSwapSettingKv('cas_null_row', null, 'v1');
      expect(r1.ok).toBe(true);
      expect(store.getSettingKv('cas_null_row')).toBe('v1');
      // 再次 expected=null → 冲突（不再为 null）
      const r2 = store.compareAndSwapSettingKv('cas_null_row', null, 'v2');
      expect(r2.ok).toBe(false);
      expect(r2.conflict).toBe(true);
      expect(r2.current).toBe('v1');
      expect(store.getSettingKv('cas_null_row')).toBe('v1');
      // 非空 expected 对 NULL 行 → 冲突且不覆盖
      store.run("INSERT INTO settings_kv (k, v, updated_at) VALUES (?, NULL, ?)", ['cas_null_row2', '2026-01-01T00:00:00.000Z']);
      const r3 = store.compareAndSwapSettingKv('cas_null_row2', 'some-old', 'v3');
      expect(r3.ok).toBe(false);
      expect(r3.conflict).toBe(true);
      expect(r3.current).toBeNull();
      expect(store.getSettingKv('cas_null_row2')).toBeNull();
      const rows = store.all("SELECT k, v FROM settings_kv WHERE k = 'cas_null_row2'", []);
      expect(rows.length).toBe(1);
      expect(rows[0].v).toBeNull();
      // 不存在键 expected=null 首次写入成功，第二次冲突
      const r4 = store.compareAndSwapSettingKv('cas_brand_new', null, 'nv');
      expect(r4.ok).toBe(true);
      const r5 = store.compareAndSwapSettingKv('cas_brand_new', null, 'nv2');
      expect(r5.ok).toBe(false);
      expect(r5.conflict).toBe(true);
      expect(store.getSettingKv('cas_brand_new')).toBe('nv');
    } finally { env.close(); }
  });

  test('SQLite CAS 返回结构：冲突含 current、持久化失败含 persistFailed 且不伪装冲突（源码与行为）', function () {
    const dir = makeDir();
    const env = h.createPersistentEnv({ dir: dir });
    try {
      const store = env.store;
      store.upsertSettingKv('cas_shape', 'a');
      const okRes = store.compareAndSwapSettingKv('cas_shape', 'a', 'b');
      expect(okRes.ok).toBe(true);
      expect(okRes.conflict).toBe(false);
      expect(okRes.current).toBe('b');
      const conflictRes = store.compareAndSwapSettingKv('cas_shape', 'a', 'c');
      expect(conflictRes.ok).toBe(false);
      expect(conflictRes.conflict).toBe(true);
      expect(conflictRes.current).toBe('b');
      expect(store.getSettingKv('cas_shape')).toBe('b');
    } finally { env.close(); }
    // 源码断言：嵌套兜底保留 this 箭头函数绑定；COMMIT/ROLLBACK 失败 persistFailed 不兜底
    expect(STORE_SRC).toContain('const singleStatementFallback = () => {');
    expect(STORE_SRC).toContain('rollbackFailed: rollbackFailed');
    expect(STORE_SRC).toContain('persistFailed: true');
  });
});

// ===========================================================================
// ISS-009：createWindow() 二次门闩守卫（真实生产源码 VM）
// ===========================================================================
describe('ISS-009 所有窗口入口受门闩约束与 createWindow 二次守卫', function () {
  function extractCreateWindow() {
    const header = 'function createWindow() {';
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
  const CW_FN = extractCreateWindow();

  function runCreate(gate, defineGate) {
    const constructed = [];
    class FakeBrowserWindow {
      constructor() { constructed.push(1); throw new Error('gate_allowed_reached'); }
    }
    const sandbox = {
      path: path,
      __dirname: ROOT,
      module: { exports: {} },
      BrowserWindow: FakeBrowserWindow,
      bootAborted: false,
      mainWindowCreating: false,
      mainWindow: null
    };
    if (defineGate !== false) sandbox.startupRecoveryGate = gate;
    vm.createContext(sandbox);
    const code = CW_FN + '\nmodule.exports = { createWindow: createWindow, __constructed: __constructed, __creating: function(){ return mainWindowCreating; } };';
    sandbox.__constructed = constructed;
    vm.runInContext(code, sandbox);
    let thrown = null;
    try { sandbox.module.exports.createWindow(); } catch (e) { thrown = e; }
    return { thrown: thrown, constructed: constructed, sandbox: sandbox };
  }

  test('pending / failed / 未知门闩值 → 直调 createWindow() 抛 STARTUP_RECOVERY_GATE_BLOCKED，不构造窗口', function () {
    ['pending', 'failed', 'other'].forEach(function (gate) {
      const r = runCreate(gate);
      expect(r.thrown).not.toBeNull();
      expect(r.thrown.code).toBe('STARTUP_RECOVERY_GATE_BLOCKED');
      expect(String(r.thrown.message)).toContain(String(gate));
      expect(r.constructed.length).toBe(0);
      expect(r.sandbox.mainWindowCreating).toBe(false);
    });
  });

  test('ready / degraded / 未声明门闩（独立 VM 兼容）→ 通过守卫继续建窗流程', function () {
    ['ready', 'degraded'].forEach(function (gate) {
      const r = runCreate(gate);
      expect(r.thrown).not.toBeNull();
      expect(r.thrown.code).not.toBe('STARTUP_RECOVERY_GATE_BLOCKED');
      expect(String(r.thrown.message)).toContain('gate_allowed_reached');
      expect(r.constructed.length).toBe(1);
    });
    const rNoGate = runCreate(undefined, false);
    expect(rNoGate.thrown).not.toBeNull();
    expect(rNoGate.thrown.code).not.toBe('STARTUP_RECOVERY_GATE_BLOCKED');
    expect(String(rNoGate.thrown.message)).toContain('gate_allowed_reached');
    expect(rNoGate.constructed.length).toBe(1);
  });

  test('main.js 中所有直接 createWindow() 调用均受门闩或启动恢复分支控制', function () {
    // 源码顺序：同步预检受门闩保护；异步 IIFE 内仅在 failed 分支之后建窗
    const iPre = MAIN_SRC.indexOf("if (startupRecoveryGate !== 'pending' && startupRecoveryGate !== 'failed') {");
    expect(iPre).toBeGreaterThan(0);
    expect(MAIN_SRC.indexOf('createWindow();', iPre)).toBeGreaterThan(iPre);
    expect(CW_FN).toContain('STARTUP_RECOVERY_GATE_BLOCKED');
    expect(CW_FN).toContain("startupRecoveryGate !== 'degraded'");
    expect(CW_FN).toContain("typeof startupRecoveryGate !== 'undefined'");
  });
});
