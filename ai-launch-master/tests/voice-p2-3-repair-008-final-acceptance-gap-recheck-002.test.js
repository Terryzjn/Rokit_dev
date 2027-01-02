// P2-3 Repair 008 Final Acceptance Gap 002：
//   A：failed / 非法 gate 的权威门闩与显式重试拒绝（真实控制器模块 + main.js IPC 源码块 VM + index.html 渲染块 VM）；
//   B：延迟后代任务与 ALS 上下文有效性、全局队列串行（真实协调模块）。
//   不触碰真实凭据、keytar、网络或收费 API；VM 切片不等同于真实 Electron 实机。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const startupRecovery = require('../electron/voice/online-voice-startup-recovery');
const coordination = require('../electron/voice/online-voice-recovery-coordination');

const ROOT = path.join(__dirname, '..');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
const INDEX_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
  return { promise: promise, resolve: resolve, reject: reject };
}
async function flushMicrotasks(times) {
  const n = Number(times) || 8;
  for (let i = 0; i < n; i++) await Promise.resolve();
}
function withTimeout(p, label, ms) {
  let timer = null;
  const timeout = new Promise(function (_resolve, reject) {
    timer = setTimeout(function () { reject(new Error('timeout: ' + label)); }, ms || 2000);
  });
  return Promise.race([p, timeout]).then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
}

// ---------- A 组辅助 ----------
function makeController(initial, opts) {
  const o = opts || {};
  const state = Object.assign({ gate: 'degraded', degraded: true, diagnostic: null }, initial || {});
  const rec = { recoverCalls: 0 };
  const ctrl = startupRecovery.createOnlineVoiceStartupRecoveryController({
    isTrustedSender: function (ev) { return !!(ev && ev.trusted === true); },
    isWindowOpen: function () { return true; },
    isIpcAvailable: function () { return true; },
    getState: function () { return state; },
    setState: function (patch) { if (patch && typeof patch === 'object') Object.assign(state, patch); },
    getPendingSummary: function () { return { ok: true, pending: [] }; },
    recoverPending: function () {
      rec.recoverCalls += 1;
      if (typeof o.recoverPending === 'function') return o.recoverPending();
      return Promise.resolve({ ok: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: [] });
    },
    logger: { info: function () {}, warn: function () {}, error: function () {} }
  });
  return { ctrl: ctrl, state: state, rec: rec };
}

function extractIpcBlock() {
  const startMark = 'var _onlineStartupRecoveryController = null;';
  const endMark = "_ipc.handle('voice-engine:list'";
  const start = MAIN_SRC.indexOf(startMark);
  const end = MAIN_SRC.indexOf(endMark, start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return MAIN_SRC.slice(start, end);
}

function runIpcBlock(opts) {
  const o = opts || {};
  const handlers = {};
  const state = {
    startupRecoveryGate: o.gate || 'failed',
    startupRecoveryDegraded: o.degraded === true,
    startupRecoveryDiagnostic: o.diagnostic || null
  };
  const calls = { recover: 0, logs: [] };
  const mainWindow = {
    destroyed: false,
    webContents: { id: 'wc-main' },
    isDestroyed: function () { return mainWindow.destroyed === true; }
  };
  const sandbox = {
    console: console, Promise: Promise,
    logger: {
      info: function (m, x) { calls.logs.push({ level: 'info', m: m, x: x }); },
      warn: function (m, x) { calls.logs.push({ level: 'warn', m: m, x: x }); },
      error: function (m, x) { calls.logs.push({ level: 'error', m: m, x: x }); }
    },
    mainWindow: mainWindow,
    startupRecoveryGate: state.startupRecoveryGate,
    startupRecoveryDegraded: state.startupRecoveryDegraded,
    startupRecoveryDiagnostic: state.startupRecoveryDiagnostic,
    _getOnlineVoiceOpManager: function () {
      return { listPendingReplacements: function () { return { ok: true, pending: [] }; } };
    },
    onlineVoicePendingReplaceRecovery: function () {
      calls.recover += 1;
      return Promise.resolve({ ok: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: [] });
    },
    _ipc: {
      handle: function (channel, fn) { handlers[channel] = fn; }
    },
    require: function (id) {
      if (id === './voice/online-voice-startup-recovery') return startupRecovery;
      throw new Error('unexpected require: ' + id);
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(extractIpcBlock(), sandbox);
  return { sb: sandbox, handlers: handlers, calls: calls, mainWindow: mainWindow };
}

function extractRendererBlock() {
  const startMark = 'var _aiCredStartupRecoveryRetrying = false;';
  const endMark = '  function _aiCredOpStateText(';
  const start = INDEX_SRC.indexOf(startMark);
  const end = INDEX_SRC.indexOf(endMark, start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return INDEX_SRC.slice(start, end);
}

function runRenderer(api) {
  const els = {
    aiCredStartupRecovery: { style: { display: 'none' } },
    aiCredStartupRecoveryText: { textContent: '' },
    aiCredStartupRecoveryRetryBtn: { style: { display: 'none' }, disabled: false, textContent: '' }
  };
  const sandbox = {
    console: console, Promise: Promise,
    document: { getElementById: function (id) { return els[id] || null; } },
    _aiCredSetMessage: function () {},
    _aiCredShowStartupRecoveryPanel: function (show, text, showRetry, retrying) {
      if (!show) { els.aiCredStartupRecovery.style.display = 'none'; return; }
      els.aiCredStartupRecovery.style.display = 'block';
      els.aiCredStartupRecoveryText.textContent = String(text || '');
      els.aiCredStartupRecoveryRetryBtn.style.display = showRetry ? '' : 'none';
      els.aiCredStartupRecoveryRetryBtn.disabled = !!retrying;
    }
  };
  sandbox.window = { api: api };
  vm.createContext(sandbox);
  vm.runInContext(extractRendererBlock(), sandbox);
  return { sb: sandbox, els: els };
}

describe('Repair 008 Final Acceptance Gap 002 / A：failed 门闩与 gate 权威判定', function () {
  test('failed + retryable=true → 控制器拒绝重试，不触发恢复', async function () {
    const m = makeController({
      gate: 'failed', degraded: false,
      diagnostic: { reasonCode: 'consistency_failed', retryable: true, degraded: true }
    });
    const res = await m.ctrl.retryPending({ trusted: true });
    expect(res).toMatchObject({
      ok: false, status: 'failed', reasonCode: 'consistency_failed', retryable: false
    });
    expect(m.rec.recoverCalls).toBe(0);
    expect(m.state.gate).toBe('failed');
    const d = m.ctrl.getDiagnostic({ trusted: true });
    expect(d.ok).toBe(true);
    expect(d.status).toBe('failed');
    expect(d.retryable).toBe(false);
  });

  test('failed + retryable=false → 控制器拒绝重试', async function () {
    const m = makeController({
      gate: 'failed', degraded: false,
      diagnostic: { reasonCode: 'operation_state_corrupt', retryable: false, degraded: false }
    });
    const res = await m.ctrl.retryPending({ trusted: true });
    expect(res).toMatchObject({
      ok: false, status: 'failed', reasonCode: 'operation_state_corrupt', retryable: false
    });
    expect(m.rec.recoverCalls).toBe(0);
  });

  test('failed + diagnostic 缺失 → 控制器拒绝重试并使用安全默认原因码', async function () {
    const m = makeController({ gate: 'failed', degraded: false, diagnostic: null });
    const res = await m.ctrl.retryPending({ trusted: true });
    expect(res).toMatchObject({
      ok: false, status: 'failed', reasonCode: 'startup_recovery_failed', retryable: false
    });
    expect(m.rec.recoverCalls).toBe(0);
  });

  test('非法 gate 值 → getDiagnostic 与 retryPending 均 fail-closed，不触发恢复', async function () {
    const m = makeController({
      gate: 'bogus_gate', degraded: true,
      diagnostic: { reasonCode: 'x', retryable: true, degraded: true }
    });
    const d = m.ctrl.getDiagnostic({ trusted: true });
    expect(d.ok).toBe(true);
    expect(d.status).toBe('failed');
    expect(d.reasonCode).toBe('startup_recovery_invalid_gate');
    expect(d.retryable).toBe(false);
    expect(d.degraded).toBe(false);
    const res = await m.ctrl.retryPending({ trusted: true });
    expect(res).toMatchObject({
      ok: false, status: 'failed', reasonCode: 'startup_recovery_invalid_gate', retryable: false
    });
    expect(m.rec.recoverCalls).toBe(0);
  });

  test('degraded + retryable=true → 允许显式重试并在成功后进入 ready', async function () {
    const m = makeController({
      gate: 'degraded', degraded: true,
      diagnostic: { reasonCode: 'replace_recovery_pending', retryable: true, degraded: true }
    });
    const res = await m.ctrl.retryPending({ trusted: true });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('completed');
    expect(m.rec.recoverCalls).toBe(1);
    expect(m.state.gate).toBe('ready');
  });

  test('degraded + retryable=false → 仍以 gate 为权威允许显式重试（diagnostic 不反向覆盖 gate）', async function () {
    const m = makeController({
      gate: 'degraded', degraded: true,
      diagnostic: { reasonCode: 'replace_recovery_pending', retryable: false, degraded: false }
    });
    const d = m.ctrl.getDiagnostic({ trusted: true });
    expect(d.status).toBe('degraded');
    expect(d.retryable).toBe(true);
    const res = await m.ctrl.retryPending({ trusted: true });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('completed');
    expect(m.rec.recoverCalls).toBe(1);
  });

  test('main.js IPC 直接调用不能绕过控制器 failed 判定（真实源码块 VM）', async function () {
    const r = runIpcBlock({
      gate: 'failed', degraded: false,
      diagnostic: { reasonCode: 'consistency_failed', retryable: true, degraded: true }
    });
    const handler = r.handlers['voice-online:credential-recover-pending'];
    expect(typeof handler).toBe('function');
    const res = await handler({ sender: r.mainWindow.webContents }, { operationId: 'forged-op' });
    expect(res).toMatchObject({
      ok: false, status: 'failed', reasonCode: 'consistency_failed', retryable: false
    });
    expect(r.calls.recover).toBe(0);
    expect(r.sb.startupRecoveryGate).toBe('failed');
    const diag = r.handlers['voice-online:startup-recovery-diagnostic']({ sender: r.mainWindow.webContents });
    expect(diag.status).toBe('failed');
    expect(diag.retryable).toBe(false);
  });

  test('Renderer 显示规则与主进程权威一致：failed 即使 retryable=true 也隐藏重试；degraded 按 retryable 显示', function () {
    const r = runRenderer({});
    r.sb._aiCredRenderStartupRecovery({
      ok: true, status: 'failed', reasonCode: 'consistency_failed', retryable: true,
      pending: [], pendingCount: 0, pendingReadOk: true, pendingReadFailed: false
    });
    expect(r.els.aiCredStartupRecovery.style.display).toBe('block');
    expect(r.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('none');

    r.sb._aiCredRenderStartupRecovery({
      ok: true, status: 'degraded', reasonCode: 'startup_recovery_degraded', retryable: true,
      pending: [], pendingCount: 0, pendingReadOk: true, pendingReadFailed: false
    });
    expect(r.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('');

    r.sb._aiCredRenderStartupRecovery({
      ok: true, status: 'degraded', reasonCode: 'startup_recovery_degraded', retryable: false,
      pending: [], pendingCount: 0, pendingReadOk: true, pendingReadFailed: false
    });
    expect(r.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('none');
  });
});

describe('Repair 008 Final Acceptance Gap 002 / B：延迟后代任务与上下文有效性（真实协调模块）', function () {
  test('正常 awaited 子任务与孙任务严格嵌套完成，无死锁', async function () {
    const events = [];
    const gGate = deferred();
    const p = coordination.runWithRecoveryMutex(async function () {
      events.push('P-start');
      await coordination.runWithRecoveryMutex(async function () {
        events.push('S1-start');
        await coordination.runWithRecoveryMutex(async function () {
          events.push('G1-start');
          await gGate.promise;
          events.push('G1-end');
        });
        events.push('S1-end');
      });
      events.push('P-end');
    });
    await flushMicrotasks(12);
    expect(events).toEqual(['P-start', 'S1-start', 'G1-start']);
    gGate.resolve();
    await withTimeout(p, 'normal nested', 2000);
    expect(events).toEqual(['P-start', 'S1-start', 'G1-start', 'G1-end', 'S1-end', 'P-end']);
  });

  test('未等待子任务：S1 启动孙任务后返回，兄弟 S2 与后续任务等待整棵子树', async function () {
    const events = [];
    const gStarted = deferred();
    const gRelease = deferred();
    const s2Flag = { started: false };
    const p = coordination.runWithRecoveryMutex(async function () {
      events.push('P-start');
      await coordination.runWithRecoveryMutex(async function () {
        events.push('S1-start');
        coordination.runWithRecoveryMutex(async function () {
          events.push('G1-start');
          gStarted.resolve();
          await gRelease.promise;
          events.push('G1-end');
        });
        events.push('S1-end');
      });
      await coordination.runWithRecoveryMutex(async function () {
        events.push('S2-start');
        s2Flag.started = true;
        events.push('S2-end');
      });
      events.push('P-end');
    });
    await withTimeout(gStarted.promise, 'G1 started', 2000);
    await flushMicrotasks(16);
    expect(s2Flag.started).toBe(false);
    gRelease.resolve();
    await withTimeout(p, 'unawaited child', 2000);
    expect(events).toEqual(['P-start', 'S1-start', 'S1-end', 'G1-start', 'G1-end', 'S2-start', 'S2-end', 'P-end']);
  });

  test('S1 返回后延迟回调在 S2 未结束时触发：不得以 ALS 残留重入与 S2 重叠，应回全局队列排在 P 之后', async function () {
    const events = [];
    const s2Started = deferred();
    const s2Release = deferred();
    const detachedGate = deferred();
    let detachedPromise = null;
    const p = coordination.runWithRecoveryMutex(async function () {
      events.push('P-start');
      await coordination.runWithRecoveryMutex(async function () {
        events.push('S1-start');
        detachedGate.promise.then(function () {
          events.push('detached-fire');
          detachedPromise = coordination.runWithRecoveryMutex(async function () {
            events.push('detached-start');
            await Promise.resolve();
            events.push('detached-end');
          });
        });
        events.push('S1-end');
      });
      const s2 = coordination.runWithRecoveryMutex(async function () {
        events.push('S2-start');
        s2Started.resolve();
        await s2Release.promise;
        events.push('S2-end');
      });
      await s2;
      events.push('P-end');
    });
    await withTimeout(s2Started.promise, 'S2 started', 2000);
    detachedGate.resolve();
    await flushMicrotasks(16);
    expect(detachedPromise).toBeTruthy();
    expect(events).not.toContain('detached-start');
    expect(events).toEqual(['P-start', 'S1-start', 'S1-end', 'S2-start', 'detached-fire']);
    s2Release.resolve();
    await withTimeout(p, 'P done', 2000);
    await withTimeout(detachedPromise, 'detached done', 2000);
    expect(events).toEqual([
      'P-start', 'S1-start', 'S1-end', 'S2-start', 'detached-fire',
      'S2-end', 'P-end', 'detached-start', 'detached-end'
    ]);
    expect(events.indexOf('S2-end')).toBeLessThan(events.indexOf('detached-start'));
  });

  test('S1 仍活动时触发的延迟子任务按子树串行排空，不提前放行 S2', async function () {
    const events = [];
    const s1Started = deferred();
    const s1Release = deferred();
    const detachedGate = deferred();
    let detachedPromise = null;
    const p = coordination.runWithRecoveryMutex(async function () {
      events.push('P-start');
      await coordination.runWithRecoveryMutex(async function () {
        events.push('S1-start');
        detachedGate.promise.then(function () {
          events.push('detached-fire');
          detachedPromise = coordination.runWithRecoveryMutex(async function () {
            events.push('detached-start');
            await Promise.resolve();
            events.push('detached-end');
          });
        });
        s1Started.resolve();
        await s1Release.promise;
        events.push('S1-end');
      });
      await coordination.runWithRecoveryMutex(async function () {
        events.push('S2-start');
        events.push('S2-end');
      });
      events.push('P-end');
    });
    await withTimeout(s1Started.promise, 'S1 started', 2000);
    detachedGate.resolve();
    await flushMicrotasks(16);
    // 延迟子任务在 S1 上下文仍有效时启动；但 S1 尚未返回时 S2 不得启动。
    expect(events).toEqual(['P-start', 'S1-start', 'detached-fire', 'detached-start', 'detached-end']);
    s1Release.resolve();
    await withTimeout(p, 'S1 subtree', 2000);
    await withTimeout(detachedPromise, 'active detached', 2000);
    expect(events).toEqual([
      'P-start', 'S1-start', 'detached-fire', 'detached-start', 'detached-end',
      'S1-end', 'S2-start', 'S2-end', 'P-end'
    ]);
  });

  test('顶层会话结束后的脱离 ALS 上下文仍回全局队列，不与后续顶层任务重叠', async function () {
    const events = [];
    const top1Done = deferred();
    const detachedGate = deferred();
    const t2Started = deferred();
    const t2Release = deferred();
    let detachedPromise = null;
    const p1 = coordination.runWithRecoveryMutex(async function () {
      events.push('top1-start');
      detachedGate.promise.then(function () {
        events.push('detached-fire');
        detachedPromise = coordination.runWithRecoveryMutex(async function () {
          events.push('detached-start');
          await Promise.resolve();
          events.push('detached-end');
        });
      });
      events.push('top1-end');
    });
    await withTimeout(p1, 'top1 done', 2000);

    const t2 = coordination.runWithRecoveryMutex(async function () {
      events.push('T2-start');
      t2Started.resolve();
      await t2Release.promise;
      events.push('T2-end');
    });
    await withTimeout(t2Started.promise, 'T2 started', 2000);
    detachedGate.resolve();
    await flushMicrotasks(16);
    expect(detachedPromise).toBeTruthy();
    expect(events).not.toContain('detached-start');
    t2Release.resolve();
    await withTimeout(t2, 'T2 done', 2000);
    await withTimeout(detachedPromise, 'post-top detached', 2000);
    expect(events).toEqual([
      'top1-start', 'top1-end', 'T2-start', 'detached-fire', 'T2-end',
      'detached-start', 'detached-end'
    ]);
  });

  test('后代异常不毒化队列：后续兄弟、顶层与延迟任务继续串行完成', async function () {
    const events = [];
    const gGate = deferred();
    let badDetached = null;
    const p = coordination.runWithRecoveryMutex(async function () {
      events.push('P-start');
      await coordination.runWithRecoveryMutex(async function () {
        events.push('S1-start');
        const g = coordination.runWithRecoveryMutex(async function () {
          events.push('G-start');
          await gGate.promise;
          events.push('G-throw');
          throw new Error('injected_grandchild_boom');
        });
        g.catch(function () {});
        events.push('S1-end');
      });
      await coordination.runWithRecoveryMutex(async function () {
        events.push('S2-start');
        events.push('S2-end');
      });
      events.push('P-end');
    });
    await flushMicrotasks(12);
    gGate.resolve();
    await withTimeout(p, 'exception queue', 2000);
    expect(events).toEqual(['P-start', 'S1-start', 'S1-end', 'G-start', 'G-throw', 'S2-start', 'S2-end', 'P-end']);

    const after = [];
    let releaseAfter;
    const afterGate = new Promise(function (r) { releaseAfter = r; });
    const delayedGate = deferred();
    const good = coordination.runWithRecoveryMutex(async function () {
      after.push('good-start');
      await afterGate;
      delayedGate.promise.then(function () {
        badDetached = coordination.runWithRecoveryMutex(async function () {
          after.push('detached-start');
          await Promise.resolve();
          after.push('detached-end');
        });
      });
      after.push('good-end');
    });
    await flushMicrotasks(8);
    expect(after).toEqual(['good-start']);
    releaseAfter();
    await withTimeout(good, 'good done', 2000);
    delayedGate.resolve();
    await flushMicrotasks(16);
    expect(badDetached).toBeTruthy();
    await withTimeout(badDetached, 'after detached', 2000);
    expect(after).toEqual(['good-start', 'good-end', 'detached-start', 'detached-end']);
  });
});
