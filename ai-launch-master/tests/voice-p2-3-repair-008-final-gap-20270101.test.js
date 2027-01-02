// P2-3 Repair 008 / Final Gap 定点补强专项测试（A: NEW-002 fail-closed；B: NEW-001 脱敏/异常/IPC/渲染端；D: NEW-003 祖先队列与脱离上下文）
//   真实生产模块调用 + main.js/index.html 真实源码切片 VM + 少量静态源码断言；不触碰真实凭据、keytar、网络或收费 API。
//   注意：main.js / index.html 的 VM 切片验证不等同于真实 Electron 实机验证。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const coordination = require('../electron/voice/online-voice-recovery-coordination');
const startupRecovery = require('../electron/voice/online-voice-startup-recovery');

const ROOT = path.join(__dirname, '..');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
const INDEX_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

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

function runMainIife(opts) {
  const o = opts || {};
  const calls = { createWindow: 0, ensureMainWindow: [], recoveryCalls: 0, reconcileCalls: 0, logs: [] };
  const hasAiInit = Object.prototype.hasOwnProperty.call(o, 'aiInit');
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
      const initRes = hasAiInit ? o.aiInit : { ok: true, reasonCode: 'ok' };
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
      return o.recoveryResult || { ok: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: [] };
    }
  };
  vm.createContext(sandbox);
  const p = vm.runInContext('var __iifePromise = ' + IIFE_SRC + '; __iifePromise;', sandbox);
  return p.then(function () { return { sb: sandbox, calls: calls }; });
}

function extractMainFn(name) {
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

function extractStartupRecoveryIpcBlock() {
  const startMark = 'var _onlineStartupRecoveryController = null;';
  const endMark = "_ipc.handle('voice-engine:list'";
  const start = MAIN_SRC.indexOf(startMark);
  expect(start).toBeGreaterThan(0);
  const end = MAIN_SRC.indexOf(endMark, start);
  expect(end).toBeGreaterThan(start);
  return MAIN_SRC.slice(start, end);
}
const IPC_BLOCK_SRC = extractStartupRecoveryIpcBlock();

function runIpcBlock(opts) {
  const o = opts || {};
  const handlers = {};
  let handleCount = 0;
  let threwOnce = false;
  const logs = [];
  const createdWindows = [];
  const mainWindow = {
    destroyed: false,
    webContents: { id: 'wc-main' },
    isDestroyed: function () { return mainWindow.destroyed === true; }
  };
  const sandbox = {
    console: console, Promise: Promise,
    logger: {
      info: function (m, x) { logs.push({ level: 'info', m: m, x: x }); },
      warn: function (m, x) { logs.push({ level: 'warn', m: m, x: x }); },
      error: function (m, x) { logs.push({ level: 'error', m: m, x: x }); }
    },
    mainWindow: mainWindow,
    startupRecoveryGate: o.gate || 'degraded',
    startupRecoveryDegraded: o.degraded === true,
    startupRecoveryDiagnostic: o.diagnostic || { reasonCode: 'operation_state_read_failed', retryable: true, degraded: true },
    _getOnlineVoiceOpManager: function () {
      if (o.managerThrow) throw new Error('injected_manager_throw');
      return {
        listPendingReplacements: function () {
          if (o.pendingRes) return o.pendingRes;
          return { ok: true, pending: [] };
        }
      };
    },
    onlineVoicePendingReplaceRecovery: function () {
      if (typeof o.recoverPending === 'function') return o.recoverPending();
      return Promise.resolve({ ok: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: [] });
    },
    ensureMainWindow: function (src) { createdWindows.push(src); },
    _ipc: {
      handle: function (channel, fn) {
        handleCount += 1;
        if (o.throwOnChannel && channel === o.throwOnChannel && !threwOnce) {
          threwOnce = true;
          throw new Error('injected_ipc_handle_failure');
        }
        handlers[channel] = fn;
      }
    },
    require: function (id) {
      if (id === './voice/online-voice-startup-recovery') return startupRecovery;
      throw new Error('unexpected require: ' + id);
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(IPC_BLOCK_SRC, sandbox);
  return {
    sb: sandbox,
    handlers: handlers,
    logs: logs,
    mainWindow: mainWindow,
    createdWindows: createdWindows,
    handleCount: handleCount
  };
}

function extractRendererBlock() {
  const startMark = 'var _aiCredStartupRecoveryRetrying = false;';
  const endMark = '  function _aiCredOpStateText(';
  const start = INDEX_SRC.indexOf(startMark);
  expect(start).toBeGreaterThan(0);
  const end = INDEX_SRC.indexOf(endMark, start);
  expect(end).toBeGreaterThan(start);
  return INDEX_SRC.slice(start, end);
}
const RENDERER_SRC = extractRendererBlock();

function runRenderer(api) {
  const panel = { calls: [], visible: false, text: '', btnDisplay: 'none', btnDisabled: false };
  const messages = [];
  const els = {
    aiCredStartupRecovery: { style: { display: 'none' } },
    aiCredStartupRecoveryText: { textContent: '' },
    aiCredStartupRecoveryRetryBtn: { style: { display: 'none' }, disabled: false, textContent: '' }
  };
  const sandbox = {
    console: console, Promise: Promise,
    document: { getElementById: function (id) { return els[id] || null; } },
    _aiCredSetMessage: function (m) { messages.push(m); },
    _aiCredShowStartupRecoveryPanel: function (show, text, showRetry, retrying) {
      panel.calls.push({ show: show, text: text, showRetry: showRetry, retrying: retrying });
      if (!show) { els.aiCredStartupRecovery.style.display = 'none'; return; }
      els.aiCredStartupRecovery.style.display = 'block';
      els.aiCredStartupRecoveryText.textContent = String(text || '');
      els.aiCredStartupRecoveryRetryBtn.style.display = showRetry ? '' : 'none';
      els.aiCredStartupRecoveryRetryBtn.disabled = !!retrying;
    }
  };
  sandbox.window = { api: api };
  vm.createContext(sandbox);
  vm.runInContext(RENDERER_SRC, sandbox);
  return { sb: sandbox, els: els, panel: panel, messages: messages };
}

describe('Repair 008 Final Gap / A：initialize 返回值 fail-closed（真实 main.js IIFE 源码切片）', function () {
  const invalidCases = [
    ['undefined', undefined],
    ['null', null],
    ['空对象 {}', {}],
    ['缺少 ok 字段', { reasonCode: 'weird_code' }],
    ['ok:false + retryable:false', { ok: false, reasonCode: 'registry_unavailable', retryable: false }],
    ['ok:false 无 retryable', { ok: false, reasonCode: 'consistency_failed' }],
    ['非对象字符串', 'ok'],
    ['数组', []]
  ];
  for (const pair of invalidCases) {
    const label = pair[0];
    const val = pair[1];
    test('initialize 返回 ' + label + ' → failed 门闩、不建窗、不自动恢复/对账', async function () {
      const r = await runMainIife({ aiInit: val });
      expect(r.sb.startupRecoveryGate).toBe('failed');
      expect(r.sb.startupRecoveryDegraded).toBe(false);
      expect(r.calls.createWindow).toBe(0);
      expect(r.calls.recoveryCalls).toBe(0);
      expect(r.calls.reconcileCalls).toBe(0);
      expect(r.sb.startupRecoveryDiagnostic).toBeTruthy();
      expect(r.sb.startupRecoveryDiagnostic.retryable).toBe(false);
      expect(r.sb.startupRecoveryDiagnostic.degraded).toBe(false);
      const expectedReason = (val && typeof val === 'object' && !Array.isArray(val))
        ? (val.reasonCode || 'ai_credential_init_failed')
        : 'ai_credential_init_result_invalid';
      expect(r.sb.startupRecoveryDiagnostic.reasonCode).toBe(expectedReason);
      const logEntry = r.calls.logs.filter(function (l) { return l.m === '[ai-credential] initialized'; })[0];
      expect(logEntry).toBeTruthy();
      expect(logEntry.x.ok).toBe(false);
    });
  }

  test('ok:false + retryable:true → degraded，不自动恢复/对账，允许显式重试', async function () {
    const r = await runMainIife({ aiInit: { ok: false, reasonCode: 'operation_state_read_failed', retryable: true } });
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

  test('ok:true（唯一明确成功）→ ready，执行对账与恢复扫描', async function () {
    const r = await runMainIife({ aiInit: { ok: true, reasonCode: 'ok' } });
    expect(r.sb.startupRecoveryGate).toBe('ready');
    expect(r.calls.createWindow).toBe(1);
    expect(r.calls.reconcileCalls).toBe(1);
    expect(r.calls.recoveryCalls).toBe(1);
    expect(r.sb.startupRecoveryDiagnostic).toBeNull();
  });

  test('initialize 抛异常 → failed，不建窗、不自动恢复/对账', async function () {
    const r = await runMainIife({ initializeThrow: true });
    expect(r.sb.startupRecoveryGate).toBe('failed');
    expect(r.calls.createWindow).toBe(0);
    expect(r.calls.recoveryCalls).toBe(0);
    expect(r.calls.reconcileCalls).toBe(0);
    expect(r.sb.startupRecoveryDiagnostic.retryable).toBe(false);
  });

  test('failed 门闩不可经 second-instance / activate / 直调 createWindow 绕过（独立复核）', function () {
    const ensureFn = extractMainFn('ensureMainWindow');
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

    const createFn = extractMainFn('createWindow');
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

  test('main.js 源码保留 fail-closed 判定与既有门闩断言（不弱化）', function () {
    expect(MAIN_SRC).toContain('const _aiInitExplicitSuccess = _aiInitRecognized && aiInit.ok === true;');
    expect(MAIN_SRC).toContain('if (!_aiInitExplicitSuccess) {');
    expect(MAIN_SRC).toContain("startupRecoveryGate = _startupRecoveryFailed ? 'failed' : 'ready';");
    expect(MAIN_SRC).toContain("startupRecoveryGate === 'ready' && _startupRecoveryRetryPending");
    expect(MAIN_SRC).toContain("ensureMainWindow('second-instance')");
    expect(MAIN_SRC).toContain("ensureMainWindow('activate')");
  });
});

describe('Repair 008 Final Gap / B：诊断内容级脱敏与异常分类（真实控制器模块）', function () {
  function makeState(initial) {
    return Object.assign({ gate: 'degraded', degraded: true, diagnostic: null }, initial || {});
  }
  function makeCtrl(opts) {
    const o = opts || {};
    const state = o.state || makeState();
    const rec = { recoverCalls: 0, pendingCalls: 0, logs: [] };
    const ctrl = startupRecovery.createOnlineVoiceStartupRecoveryController({
      isTrustedSender: function () { return true; },
      isWindowOpen: function () { return o.windowOpen ? o.windowOpen() : true; },
      isIpcAvailable: typeof o.isIpcAvailable === 'function' ? o.isIpcAvailable : undefined,
      getState: function () { return state; },
      setState: function (patch) { if (patch && typeof patch === 'object') Object.assign(state, patch); },
      getPendingSummary: function () {
        rec.pendingCalls += 1;
        if (typeof o.getPendingSummary === 'function') return o.getPendingSummary();
        return { ok: true, pending: [] };
      },
      recoverPending: function () {
        rec.recoverCalls += 1;
        if (typeof o.recoverPending === 'function') return o.recoverPending();
        return Promise.resolve({ ok: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: [] });
      },
      logger: {
        info: function (m, x) { rec.logs.push({ level: 'info', m: m, x: x }); },
        warn: function (m, x) { rec.logs.push({ level: 'warn', m: m, x: x }); },
        error: function (m, x) { rec.logs.push({ level: 'error', m: m, x: x }); }
      }
    });
    return { ctrl: ctrl, state: state, rec: rec };
  }

  test('sanitizeDiagnostic note / recoveryPath 内容级脱敏：API Key/凭据/URL/路径/ID 不泄露且正常文案保留', function () {
    const rawNote = 'failed sk-live-ABC123456789 Bearer eyJabc.def.ghi api_key=supersecret token:topsecret https://user:pass@example.com/path?token=abc123 cid-1234567890 C:\\Users\\Administrator\\secret\\file.json \\\\fileserver\\share\\secret.txt /home/user/.ssh/id_rsa ~/.config/token.json\u0000\u0007 end';
    const rawPath = 'check C:\\Users\\Administrator\\AppData\\Local\\creds.json or /var/lib/secret/key sk-another-secret-9999';
    const state = makeState({
      diagnostic: { reasonCode: 'operation_state_read_failed', retryable: true, degraded: true, note: rawNote, recoveryPath: rawPath }
    });
    const m = makeCtrl({ state: state });
    const d = m.ctrl.getDiagnostic({ trusted: true });
    expect(d.ok).toBe(true);
    expect(d.diagnostic).toBeTruthy();
    const diagJson = JSON.stringify(d);
    const forbidden = [
      'sk-live-ABC123456789', 'sk-another-secret-9999', 'eyJabc.def.ghi', 'supersecret', 'topsecret',
      'user:pass', 'token=abc123', 'cid-1234567890', 'Administrator', 'fileserver', '/home/user',
      '.ssh', '.config/token.json', '/var/lib/secret/key'
    ];
    for (const f of forbidden) {
      expect(diagJson.indexOf(f)).toBe(-1);
    }
    expect(d.diagnostic.note).toContain('[redacted]');
    expect(d.diagnostic.note).toContain('[path]');
    expect(d.diagnostic.recoveryPath).toContain('[path]');
    expect(d.diagnostic.note.indexOf('\u0000')).toBe(-1);
    expect(d.diagnostic.note.length).toBeLessThanOrEqual(300);

    const longNote = 'x'.repeat(500);
    const m2 = makeCtrl({ state: makeState({ diagnostic: { reasonCode: 'r', note: longNote } }) });
    const d2 = m2.ctrl.getDiagnostic({ trusted: true });
    expect(d2.diagnostic.note.length).toBeLessThanOrEqual(300);

    const benign = 'degraded start: AI credential initialization retryable failure; explicit retry required';
    const m3 = makeCtrl({ state: makeState({ diagnostic: { reasonCode: 'r', retryable: true, degraded: true, note: benign, recoveryPath: '检查 AI 凭据存储与一致性校验结果后重启；不要重复自动恢复' } }) });
    const d3 = m3.ctrl.getDiagnostic({ trusted: true });
    expect(d3.diagnostic.note).toBe(benign);
    expect(d3.diagnostic.recoveryPath).toBe('检查 AI 凭据存储与一致性校验结果后重启；不要重复自动恢复');
  });

  function assertNoLeak(m, result, secretText) {
    const all = JSON.stringify(result) + JSON.stringify(m.state) + JSON.stringify(m.rec.logs);
    expect(all.indexOf(secretText)).toBe(-1);
  }

  test('retryPending 异常分类：硬失败异常 → failed/不可重试；普通异常 → degraded/可重试；不泄露 e.message', async function () {
    const hardFactories = [
      function () { return Object.assign(new Error('injected sk-secret-hard-1'), { retryable: false }); },
      function () { return Object.assign(new Error('injected sk-secret-hard-2'), { code: 'registry_unavailable' }); },
      function () { return Object.assign(new Error('injected sk-secret-hard-3'), { code: 'operation_state_corrupt' }); },
      function () { return new Error('state is corrupt: injected sk-secret-hard-4'); },
      function () { return Object.assign(new Error('injected sk-secret-hard-5'), { hardFailure: true }); }
    ];
    for (let i = 0; i < hardFactories.length; i++) {
      const err = hardFactories[i]();
      const secret = 'sk-secret-hard-' + (i + 1);
      const m = makeCtrl({ recoverPending: function () { return Promise.reject(err); } });
      const res = await m.ctrl.retryPending({ trusted: true });
      expect(res.ok).toBe(false);
      expect(res.status).toBe('failed');
      expect(res.retryable).toBe(false);
      expect(m.state.gate).toBe('failed');
      expect(m.state.degraded).toBe(false);
      expect(m.state.diagnostic.retryable).toBe(false);
      expect(m.state.diagnostic.reasonCode).toBeTruthy();
      assertNoLeak(m, res, secret);
    }

    const softFactories = [
      function () { return new Error('temporary network failure sk-secret-soft-1'); },
      function () { return Object.assign(new Error('sk-secret-soft-2'), { retryable: true }); },
      function () { return 'plain string boom sk-secret-soft-3'; }
    ];
    for (let i = 0; i < softFactories.length; i++) {
      const secret = 'sk-secret-soft-' + (i + 1);
      const m = makeCtrl({ recoverPending: function () { return Promise.reject(softFactories[i]()); } });
      const res = await m.ctrl.retryPending({ trusted: true });
      expect(res.ok).toBe(false);
      expect(res.status).toBe('retryable_failure');
      expect(res.retryable).toBe(true);
      expect(m.state.gate).toBe('degraded');
      expect(m.state.diagnostic.retryable).toBe(true);
      assertNoLeak(m, res, secret);
    }
  });

  test('IPC 不可用可观察：诊断/重试均返回显式失败且不触发恢复；恢复可用后正常工作', async function () {
    let available = false;
    const m = makeCtrl({ isIpcAvailable: function () { return available; } });
    const d = m.ctrl.getDiagnostic({ trusted: true });
    expect(d.ok).toBe(false);
    expect(d.status).toBe('failed');
    expect(d.reasonCode).toBe('startup_recovery_ipc_unavailable');
    expect(d.errorCode).toBe('startup_recovery_ipc_unavailable');
    expect(d.retryable).toBe(false);
    expect(d.ipcUnavailable).toBe(true);
    expect(d.pendingReadFailed).toBe(true);
    const r = await m.ctrl.retryPending({ trusted: true });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('startup_recovery_ipc_unavailable');
    expect(r.ipcUnavailable).toBe(true);
    expect(r.rejected).toBe(true);
    expect(r.retryable).toBe(false);
    expect(m.rec.recoverCalls).toBe(0);

    available = true;
    const d2 = m.ctrl.getDiagnostic({ trusted: true });
    expect(d2.ok).toBe(true);
    expect(d2.status).toBe('degraded');
    available = false;
    const d3 = m.ctrl.getDiagnostic({ trusted: true });
    expect(d3.ok).toBe(false);
    expect(d3.ipcUnavailable).toBe(true);
  });

  test('pending 读取失败明确标记 pendingReadFailed；正常读取时为 false，且初始失败不被上次结果掩盖', function () {
    const mFail = makeCtrl({ getPendingSummary: function () { return { ok: false, reasonCode: 'operation_state_read_failed', pending: [] }; } });
    const dFail = mFail.ctrl.getDiagnostic({ trusted: true });
    expect(dFail.ok).toBe(true);
    expect(dFail.status).toBe('degraded');
    expect(dFail.reasonCode).toBe('operation_state_read_failed');
    expect(dFail.pendingReadOk).toBe(false);
    expect(dFail.pendingReadFailed).toBe(true);
    expect(dFail.pendingCount).toBe(0);
    expect(dFail.retryable).toBe(true);

    const mThrow = makeCtrl({ getPendingSummary: function () { throw new Error('injected_read_throw'); } });
    const dThrow = mThrow.ctrl.getDiagnostic({ trusted: true });
    expect(dThrow.ok).toBe(true);
    expect(dThrow.pendingReadOk).toBe(false);
    expect(dThrow.pendingReadFailed).toBe(true);
    expect(dThrow.status).toBe('degraded');

    const mOk = makeCtrl({ getPendingSummary: function () { return { ok: true, pending: [] }; } });
    const dOk = mOk.ctrl.getDiagnostic({ trusted: true });
    expect(dOk.pendingReadOk).toBe(true);
    expect(dOk.pendingReadFailed).toBe(false);
    expect(dOk.status).toBe('degraded');
    expect(dOk.reasonCode).toBe('startup_recovery_degraded');
  });

  test('main.js IPC 注册失败 → 显式不可用状态 + 诊断/重试可观察拒绝（真实源码块 VM）', async function () {
    const r = runIpcBlock({ throwOnChannel: 'voice-online:startup-recovery-diagnostic' });
    expect(r.sb._onlineStartupRecoveryIpcState).toEqual({ available: false, reasonCode: 'startup_recovery_ipc_unavailable' });
    expect(typeof r.handlers['voice-online:startup-recovery-diagnostic']).toBe('function');
    expect(typeof r.handlers['voice-online:credential-recover-pending']).toBe('function');
    const diag = r.handlers['voice-online:startup-recovery-diagnostic']({ sender: r.mainWindow.webContents });
    expect(diag.ok).toBe(false);
    expect(diag.reasonCode).toBe('startup_recovery_ipc_unavailable');
    expect(diag.ipcUnavailable).toBe(true);
    expect(diag.retryable).toBe(false);
    expect(diag.pendingReadFailed).toBe(true);
    const retry = await r.handlers['voice-online:credential-recover-pending']({ sender: r.mainWindow.webContents });
    expect(retry.ok).toBe(false);
    expect(retry.reasonCode).toBe('startup_recovery_ipc_unavailable');
    expect(retry.ipcUnavailable).toBe(true);
    expect(retry.rejected).toBe(true);
    expect(retry.retryable).toBe(false);
    const warnLogs = r.logs.filter(function (l) { return l.level === 'warn' && l.m === '[startup-recovery] diagnostic/retry IPC unavailable'; });
    expect(warnLogs.length).toBe(1);
    expect(warnLogs[0].x.reasonCode).toBe('startup_recovery_ipc_unavailable');
    expect(JSON.stringify(r.logs).indexOf('injected_ipc_handle_failure')).toBe(-1);
  });

  test('main.js IPC 注册成功 → 状态可用；真实控制器诊断/重试接线正常（真实源码块 VM）', async function () {
    let recovered = false;
    const r = runIpcBlock({
      gate: 'degraded', degraded: true,
      recoverPending: function () {
        recovered = true;
        return Promise.resolve({ ok: true, scanned: 1, recovered: 1, pending: 0, failed: 0, results: [] });
      }
    });
    expect(r.sb._onlineStartupRecoveryIpcState).toEqual({ available: true, reasonCode: null });
    const diagFn = r.handlers['voice-online:startup-recovery-diagnostic'];
    const retryFn = r.handlers['voice-online:credential-recover-pending'];
    const ev = { sender: r.mainWindow.webContents };
    const d1 = diagFn(ev);
    expect(d1.ok).toBe(true);
    expect(d1.status).toBe('degraded');
    expect(d1.pendingReadFailed).toBe(false);
    expect(recovered).toBe(false);
    const res = await retryFn(ev);
    expect(res.ok).toBe(true);
    expect(res.status).toBe('completed');
    expect(recovered).toBe(true);
    expect(r.sb.startupRecoveryGate).toBe('ready');
    expect(r.sb.startupRecoveryDegraded).toBe(false);
    expect(r.sb.startupRecoveryDiagnostic).toBeNull();
    const d2 = diagFn(ev);
    expect(d2.ok).toBe(true);
    expect(d2.status).toBe('ready');
    expect(d2.retryable).toBe(false);
    // 不可信发送方拒绝
    const dUntrusted = diagFn({ sender: { id: 'other' } });
    expect(dUntrusted.ok).toBe(false);
    expect(dUntrusted.reasonCode).toBe('untrusted_sender');
  });

  test('窗口关闭期间重试完成：状态/诊断一致，无自动重建窗口副作用，不遗留 inFlight（真实控制器 + main.js 切片）', async function () {
    let release;
    const gateP = new Promise(function (r) { release = r; });
    let windowOpen = true;
    // 用独立可控窗口状态验证 controller 侧一致语义（main.js 切片窗口由 mainWindow.destroyed 控制）
    const state = makeState({ diagnostic: { reasonCode: 'replace_recovery_pending', retryable: true, degraded: true } });
    const m = makeCtrl({
      state: state,
      windowOpen: function () { return windowOpen; },
      recoverPending: function () { return gateP; }
    });
    const p = m.ctrl.retryPending({ trusted: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(m.rec.recoverCalls).toBe(1);
    windowOpen = false;
    release({ ok: true, scanned: 1, recovered: 1, pending: 0, failed: 0, results: [] });
    const res = await p;
    expect(res.ok).toBe(true);
    expect(res.status).toBe('completed');
    expect(res.windowClosed).toBe(true);
    expect(m.state.gate).toBe('ready');
    expect(m.state.degraded).toBe(false);
    expect(m.state.diagnostic).toBeNull();
    expect(m.ctrl.isInFlight()).toBe(false);
    const d = m.ctrl.getDiagnostic({ trusted: true });
    expect(d.ok).toBe(true);
    expect(d.status).toBe('ready');
    expect(d.retryable).toBe(false);
    expect(d.pendingReadFailed).toBe(false);
    const retryAfter = await m.ctrl.retryPending({ trusted: true });
    expect(retryAfter.reasonCode).toBe('main_window_closed');
    expect(m.rec.recoverCalls).toBe(1);

    // main.js 切片：重试进行中窗口销毁，完成后状态/诊断一致且不重建窗口
    let release2;
    const gateP2 = new Promise(function (r) { release2 = r; });
    const r2 = runIpcBlock({
      gate: 'degraded', degraded: true,
      recoverPending: function () { return gateP2; }
    });
    const ev2 = { sender: r2.mainWindow.webContents };
    const pr = r2.handlers['voice-online:credential-recover-pending'](ev2);
    await Promise.resolve();
    await Promise.resolve();
    r2.mainWindow.destroyed = true;
    release2({ ok: true, scanned: 1, recovered: 1, pending: 0, failed: 0, results: [] });
    const res2 = await pr;
    expect(res2.ok).toBe(true);
    expect(res2.windowClosed).toBe(true);
    expect(r2.sb.startupRecoveryGate).toBe('ready');
    expect(r2.sb.startupRecoveryDegraded).toBe(false);
    expect(r2.sb.startupRecoveryDiagnostic).toBeNull();
    expect(r2.createdWindows.length).toBe(0);
    // 模拟窗口重建后：诊断仍反映真实 ready 状态（不伪装 failed/degraded）
    r2.mainWindow.destroyed = false;
    const d2 = r2.handlers['voice-online:startup-recovery-diagnostic'](ev2);
    expect(d2.ok).toBe(true);
    expect(d2.status).toBe('ready');
    expect(d2.degraded).toBe(false);
    expect(d2.retryable).toBe(false);
    expect(d2.pendingReadFailed).toBe(false);
  });
});

describe('Repair 008 Final Gap / B：Renderer 安全展示（index.html 真实源码切片 VM）', function () {
  test('pending 读取失败显示为读取失败，不显示成待恢复 0 项', function () {
    const r = runRenderer({});
    r.sb._aiCredRenderStartupRecovery({
      ok: true, status: 'degraded', reasonCode: 'operation_state_read_failed', retryable: true,
      pending: [], pendingCount: 0, pendingReadOk: false, pendingReadFailed: true
    });
    expect(r.els.aiCredStartupRecovery.style.display).toBe('block');
    const text = r.els.aiCredStartupRecoveryText.textContent;
    expect(text).toContain('启动恢复待恢复状态读取失败');
    expect(text).toContain('无法确认待处理操作数量');
    expect(text).not.toContain('待恢复 0 项');
  });

  test('诊断不可用（ok:false / ipcUnavailable）显示安全原因并隐藏重试按钮', function () {
    const r = runRenderer({});
    r.sb._aiCredRenderStartupRecovery({
      ok: false, status: 'failed', reasonCode: 'startup_recovery_ipc_unavailable',
      ipcUnavailable: true, retryable: false, pending: [], pendingCount: 0, pendingReadFailed: true
    });
    expect(r.els.aiCredStartupRecovery.style.display).toBe('block');
    expect(r.els.aiCredStartupRecoveryText.textContent).toContain('启动恢复诊断不可用');
    expect(r.els.aiCredStartupRecoveryText.textContent).toContain('startup_recovery_ipc_unavailable');
    expect(r.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('none');
  });

  test('failed 与 retryable:false 均隐藏重试；恶意 reasonCode 回退安全默认码', function () {
    const r = runRenderer({});
    r.sb._aiCredRenderStartupRecovery({ ok: true, status: 'failed', reasonCode: 'consistency_failed', retryable: false, pending: [], pendingReadOk: true });
    expect(r.els.aiCredStartupRecoveryText.textContent).toContain('启动恢复失败：consistency_failed');
    expect(r.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('none');

    r.sb._aiCredRenderStartupRecovery({ ok: true, status: 'degraded', reasonCode: 'operation_state_read_failed', retryable: false, pending: [], pendingReadOk: true });
    expect(r.els.aiCredStartupRecoveryText.textContent).toContain('启动恢复有待处理项');
    expect(r.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('none');

    r.sb._aiCredRenderStartupRecovery({ ok: true, status: 'degraded', reasonCode: '<img src=x onerror=sk-secret-999>', retryable: true, pending: [], pendingReadOk: true });
    const text = r.els.aiCredStartupRecoveryText.textContent;
    expect(text).toContain('startup_recovery_degraded');
    expect(text).not.toContain('sk-secret-999');
    expect(text).not.toContain('<img');
  });

  test('诊断刷新异常 / 接口缺失不显示原始 e.message 且隐藏重试', async function () {
    const secret = 'sk-refresh-secret-777';
    const r = runRenderer({
      voiceOnlineStartupRecoveryDiagnostic: function () { return Promise.reject(new Error('raw failure ' + secret)); }
    });
    await r.sb._aiCredRefreshStartupRecovery();
    expect(r.els.aiCredStartupRecovery.style.display).toBe('block');
    const text = r.els.aiCredStartupRecoveryText.textContent;
    expect(text).toContain('启动恢复诊断不可用');
    expect(text).not.toContain(secret);
    expect(text).not.toContain('raw failure');
    expect(r.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('none');

    const r2 = runRenderer({});
    await r2.sb._aiCredRefreshStartupRecovery();
    expect(r2.els.aiCredStartupRecoveryText.textContent).toContain('启动恢复诊断不可用');
    expect(r2.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('none');
  });

  test('重试调用异常不展示 e.message，隐藏重试并刷新诊断；完成路径刷新并隐藏面板', async function () {
    const secret = 'sk-retry-secret-888';
    let resolveDiag;
    const diagP = new Promise(function (r) { resolveDiag = r; });
    let diagCalls = 0;
    let retryCalls = 0;
    const r = runRenderer({
      voiceOnlineCredentialRecoverPending: function () { retryCalls += 1; return Promise.reject(new Error('raw retry ' + secret)); },
      voiceOnlineStartupRecoveryDiagnostic: function () { diagCalls += 1; return diagP; }
    });
    const retryPromise = r.sb.window.aiCredRetryStartupRecovery();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(retryCalls).toBe(1);
    expect(diagCalls).toBe(1);
    const transient = r.els.aiCredStartupRecoveryText.textContent;
    expect(transient).toContain('重试调用失败');
    expect(transient).toContain('结果未确认');
    expect(transient).not.toContain(secret);
    expect(transient).not.toContain('raw retry');
    expect(r.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('none');
    resolveDiag({ ok: true, status: 'ready', reasonCode: 'ok', retryable: false, pending: [], pendingCount: 0, pendingReadOk: true, pendingReadFailed: false });
    await retryPromise;
    expect(r.els.aiCredStartupRecovery.style.display).toBe('none');

    // 完成路径
    const r2 = runRenderer({
      voiceOnlineCredentialRecoverPending: function () { return Promise.resolve({ ok: true, status: 'completed', reasonCode: 'ok', recovered: 1 }); },
      voiceOnlineStartupRecoveryDiagnostic: function () { return Promise.resolve({ ok: true, status: 'ready', reasonCode: 'ok', retryable: false, pending: [], pendingCount: 0, pendingReadOk: true, pendingReadFailed: false }); }
    });
    await r2.sb.window.aiCredRetryStartupRecovery();
    expect(r2.els.aiCredStartupRecovery.style.display).toBe('none');
    expect(r2.messages).toContain('启动恢复批量重试完成');

    // 接口缺失
    const r3 = runRenderer(undefined);
    await r3.sb.window.aiCredRetryStartupRecovery();
    expect(r3.messages).toContain('当前环境不支持显式批量重试');
    expect(r3.els.aiCredStartupRecoveryText.textContent).toContain('启动恢复重试不可用');
    expect(r3.els.aiCredStartupRecoveryRetryBtn.style.display).toBe('none');
  });

  test('不引入自动重试定时器；仅用户点击路径调用显式重试 IPC（静态断言）', function () {
    expect(INDEX_SRC).not.toMatch(/setInterval\([^)]*voiceOnlineCredentialRecoverPending/);
    expect(INDEX_SRC).not.toMatch(/setTimeout\([^)]*aiCredRetryStartupRecovery/);
    expect(INDEX_SRC).not.toMatch(/setTimeout\([^)]*voiceOnlineCredentialRecoverPending/);
    expect(INDEX_SRC).not.toMatch(/addEventListener\(['"]focus['"][^)]*voiceOnlineCredentialRecoverPending/);
    const matches = INDEX_SRC.match(/voiceOnlineCredentialRecoverPending/g) || [];
    expect(matches.length).toBe(2);
    expect(INDEX_SRC).toContain("var show = (status === 'degraded' || status === 'failed' || pendingCount > 0);");
    expect(INDEX_SRC).toMatch(/if\(!show\)\{\s*_aiCredShowStartupRecoveryPanel\(false, '', false, false\);\s*return;\s*\}/);
  });
});

describe('Repair 008 Final Gap / D：祖先队列、后代排空与脱离上下文（真实协调模块）', function () {
  test('子任务未等待孙任务即退出：后续兄弟任务与后续顶层任务等待整棵子树完成', async function () {
    const events = [];
    const out = await coordination.runWithRecoveryMutex(async function () {
      events.push('p-start');
      await coordination.runWithRecoveryMutex(async function () {
        events.push('s1-start');
        coordination.runWithRecoveryMutex(async function () {
          events.push('g1-start');
          await wait(30);
          events.push('g1-end');
          coordination.runWithRecoveryMutex(async function () {
            events.push('gg-start');
            await wait(15);
            events.push('gg-end');
          });
        });
        events.push('s1-end');
      });
      const s2 = coordination.runWithRecoveryMutex(async function () {
        events.push('s2-start');
        events.push('s2-end');
        return 's2';
      });
      await s2;
      events.push('p-end');
      return 'done';
    });
    expect(out).toBe('done');
    expect(events).toEqual([
      'p-start', 's1-start', 's1-end',
      'g1-start', 'g1-end', 'gg-start', 'gg-end',
      's2-start', 's2-end', 'p-end'
    ]);
  });

  test('脱离已结束顶层会话的 ALS 残留上下文不得以重入绕过全局队列', async function () {
    const events = [];
    let fireDetached = null;
    let detachedPromise = null;
    await coordination.runWithRecoveryMutex(async function () {
      events.push('top1-start');
      // 在顶层会话上下文中创建一个延迟回调（ALS 上下文随异步资源保留），
      // 顶层会话结束后才触发，模拟脱离上下文的后续调用。
      const timer = new Promise(function (resolve) {
        setTimeout(function () {
          detachedPromise = coordination.runWithRecoveryMutex(async function () {
            events.push('detached-start');
            await wait(20);
            events.push('detached-end');
          });
          resolve();
        }, 10);
      });
      fireDetached = timer;
      events.push('top1-end');
      return 'top1';
    });
    expect(events).toEqual(['top1-start', 'top1-end']);

    const t2 = coordination.runWithRecoveryMutex(async function () {
      events.push('T2-start');
      await wait(40);
      events.push('T2-end');
      return 'T2';
    });
    const t3 = coordination.runWithRecoveryMutex(async function () {
      events.push('T3-start');
      events.push('T3-end');
      return 'T3';
    });
    await fireDetached;
    await detachedPromise;
    await Promise.all([t2, t3]);
    expect(events).toEqual([
      'top1-start', 'top1-end',
      'T2-start', 'T2-end',
      'T3-start', 'T3-end',
      'detached-start', 'detached-end'
    ]);
  });

  test('后代任务异常不毒化祖先队列，后续兄弟与顶层任务恢复执行且队列状态清零', async function () {
    const events = [];
    const out = await coordination.runWithRecoveryMutex(async function () {
      await coordination.runWithRecoveryMutex(async function () {
        events.push('s1-start');
        const g = coordination.runWithRecoveryMutex(async function () {
          events.push('g-start');
          await wait(10);
          events.push('g-throw');
          throw new Error('injected_grandchild_boom');
        });
        g.catch(function () {});
        events.push('s1-end');
      });
      const s2 = coordination.runWithRecoveryMutex(async function () {
        events.push('s2-start');
        events.push('s2-end');
        return 's2-ok';
      });
      return await s2;
    });
    expect(out).toBe('s2-ok');
    expect(events).toEqual(['s1-start', 's1-end', 'g-start', 'g-throw', 's2-start', 's2-end']);

    // 后续顶层任务仍可正常串行
    const order = [];
    const bad = coordination.runWithRecoveryMutex(async function () {
      order.push('bad-start');
      throw new Error('injected_top_boom');
    });
    const good = coordination.runWithRecoveryMutex(async function () {
      order.push('good');
      return 'good-ok';
    });
    await expect(bad).rejects.toThrow('injected_top_boom');
    await expect(good).resolves.toBe('good-ok');
    expect(order).toEqual(['bad-start', 'good']);
  });

  test('顶层会话结束后清理 childTails / drainWaiters，并关闭旧状态（源码与运行语义）', function () {
    const coordSrc = fs.readFileSync(path.join(ROOT, 'electron', 'voice', 'online-voice-recovery-coordination.js'), 'utf8');
    expect(coordSrc).toContain('function _finishRecoveryState(state)');
    expect(coordSrc).toContain('state.closed = true;');
    expect(coordSrc).toContain('state.childTails.clear();');
    expect(coordSrc).toContain('state.drainWaiters.length = 0;');
    expect(coordSrc).toContain('current.state.closed !== true');
    expect(coordSrc).toContain('state.childTails.set(ancestorId');
    expect(coordSrc).toContain('const state = { seq: 1, outstanding: 0, childTails: new Map(), drainWaiters: [], closed: false };');
  });
});
