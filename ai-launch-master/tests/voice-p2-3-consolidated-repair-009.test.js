// P2-3 Repair 009 综合定点修复专项测试（N-A / N1 / N2 / N3 / 手动 recoverOperation 协调 / 问题 B）。
// 真实生产模块 + 定向故障注入；不触碰真实凭据、keytar、网络或收费 API。
// main.js 启动门禁通过真实源码切片在 vm sandbox 执行（等效单测，不等同真实 Electron 实机）。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const hMod = require('./helpers/repair-005-env');
const { createOnlineVoiceOperationManager } = require('../electron/voice/online-voice-operation.js');
const recoveryCoord = require('../electron/voice/online-voice-recovery-coordination.js');
const { createCoordinator } = require('../electron/ai/coordinator.js');
const { createOnlineVoiceStartupRecoveryController } = require('../electron/voice/online-voice-startup-recovery.js');
const registryMod = require('../electron/ai/registry.js');

function clone(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }

function findBalance(src, start) {
  let d = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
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
function extractBraceBlock(src, startMarker) {
  const idx = src.indexOf(startMarker);
  if (idx < 0) throw new Error('cannot find marker: ' + startMarker);
  const bs = src.indexOf('{', idx);
  if (bs < 0) throw new Error('no brace after marker: ' + startMarker);
  const be = findBalance(src, bs);
  if (be < 0) throw new Error('unbalanced marker: ' + startMarker);
  return { src: src.slice(idx, be + 1), braceStart: bs, braceEnd: be };
}

const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
const serviceSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ai', 'service.js'), 'utf8');

// ================= N-A：main.js voice-online IPC 门禁沙箱 =================

const MAIN_READ_CHANNELS = [
  'voice-online:list', 'voice-online:qwen-status', 'voice-online:qwen-config',
  'voice-online:minimax-status', 'voice-online:minimax-config',
  'voice-online:provider-status', 'voice-online:provider-config',
  'voice-online:voices-list', 'voice-online:credential-get', 'voice-online:credential-list'
];
const MAIN_RECOVERY_CHANNELS = [
  'voice-online:credential-recover-replace', 'voice-online:credential-reconcile'
];
const MAIN_EXEMPT_CHANNELS = [
  'voice-online:startup-recovery-diagnostic', 'voice-online:credential-recover-pending'
];

function buildMainGateSandbox(opts) {
  const o = opts || {};
  const start = mainSrc.indexOf('var _ONLINE_SAVE_ID_RE');
  const end = mainSrc.indexOf("_ipc.handle('voice-engine:list'", start);
  if (start < 0 || end < 0) throw new Error('cannot extract main online IPC slice');
  const slice = mainSrc.slice(start, end);
  const handlers = {};
  const calls = [];
  const svc = {
    listOnlineEngines: function () { calls.push('listOnlineEngines'); return [{ providerId: 'deepseek', capabilityId: 'tts:deepseek' }]; },
    getQwenStatus: async function () { calls.push('getQwenStatus'); return { ok: true, status: { providerId: 'aliyun-qwen' } }; },
    getQwenConfig: async function () { calls.push('getQwenConfig'); return { ok: true, config: {} }; },
    saveQwen: async function () { calls.push('saveQwen'); return { ok: true }; },
    clearQwenKey: async function () { calls.push('clearQwenKey'); return { ok: true }; },
    getMinimaxStatus: async function () { calls.push('getMinimaxStatus'); return { ok: true, status: {} }; },
    getMinimaxConfig: async function () { calls.push('getMinimaxConfig'); return { ok: true, config: {} }; },
    saveMinimax: async function () { calls.push('saveMinimax'); return { ok: true }; },
    clearMinimaxKey: async function () { calls.push('clearMinimaxKey'); return { ok: true }; },
    getProviderStatus: async function () { calls.push('getProviderStatus'); return { ok: true, status: {} }; },
    getProviderConfig: async function () { calls.push('getProviderConfig'); return { ok: true, config: {} }; },
    saveProvider: async function () { calls.push('saveProvider'); return { ok: true }; },
    clearProviderKey: async function () { calls.push('clearProviderKey'); return { ok: true }; },
    listProviderVoices: function () { calls.push('listProviderVoices'); return { ok: true, voices: [] }; },
    cloneProviderVoice: async function () { calls.push('cloneProviderVoice'); return { ok: true }; },
    deleteProviderVoice: function () { calls.push('deleteProviderVoice'); return { ok: true }; },
    cancelRun: function () { calls.push('cancelRun'); return { ok: true, cancelled: true, activeCount: 0 }; },
    getProviderCapabilityInfo: function (pid) {
      return { providerId: pid, capabilityId: 'tts:deepseek', kind: 'pilot', legacyCompat: false };
    }
  };
  const mgr = {
    get: function () { calls.push('mgr.get'); return { ok: true, operation: { operationId: 'op1', providerId: 'deepseek' } }; },
    list: function () { calls.push('mgr.list'); return { ok: true, operations: [] }; },
    prepare: function () { calls.push('mgr.prepare'); return { ok: true, operation: { operationId: 'op1' } }; },
    createCredential: async function () { calls.push('mgr.createCredential'); return { ok: true, credentialId: 'cred_x' }; },
    terminate: async function () { calls.push('mgr.terminate'); return { ok: true, terminated: true }; },
    replace: async function () { calls.push('mgr.replace'); return { ok: true, replaced: true }; },
    recoverReplace: async function () { calls.push('mgr.recoverReplace'); return { ok: true, recovered: true }; },
    reconcile: function () { calls.push('mgr.reconcile'); return { ok: true }; },
    listPendingReplacements: function () { calls.push('mgr.listPendingReplacements'); return { ok: true, pending: [], scanned: 0 }; }
  };
  const wc = { id: 11 };
  const mainWindow = { webContents: wc, isDestroyed: function () { return o.windowDestroyed === true; } };
  const sb = {
    console: console,
    crypto: require('crypto'),
    logger: { info: function () {}, warn: function () {}, error: function () {}, debug: function () {} },
    startupRecoveryGate: o.gate === undefined ? 'ready' : o.gate,
    startupRecoveryDegraded: false,
    startupRecoveryDiagnostic: null,
    cleanupCalled: 0,
    mainWindow: mainWindow,
    onlineVoicePendingReplaceRecovery: function () {
      return Promise.resolve({ ok: true, scanned: 1, recovered: 1, pending: 0, failed: 0, results: [{ operationId: 'op1', ok: true }] });
    },
    aiCredentialService: { registry: { getCredential: function () { return null; }, getOperation: function () { return null; } } },
    _ipc: { handle: function (name, fn) { handlers[name] = fn; } },
    _getOnlineTtsService: function () { return svc; },
    _getOnlineVoiceOpManager: function () { return mgr; },
    require: function (id) {
      if (id === './ai/registry') return registryMod;
      if (id === './voice/online-voice-startup-recovery') return require('../electron/voice/online-voice-startup-recovery.js');
      throw new Error('unexpected require in main gate sandbox: ' + id);
    }
  };
  vm.createContext(sb);
  vm.runInContext(slice, sb);
  // 固定的可信/不可信事件发送方
  const trustedEvent = { sender: wc };
  const untrustedEvents = [
    undefined,
    null,
    {},
    { sender: { id: 12 } },
    { sender: {} }
  ];
  return {
    sandbox: sb,
    handlers: handlers,
    calls: calls,
    svc: svc,
    mgr: mgr,
    mainWindow: mainWindow,
    trustedEvent: trustedEvent,
    untrustedEvents: untrustedEvents,
    invoke: async function (name, payload) {
      const fn = handlers[name];
      if (typeof fn !== 'function') throw new Error('missing main handler ' + name);
      const ev = arguments.length >= 3 ? arguments[2] : trustedEvent;
      return await fn(ev, payload);
    },
    allVoiceOnlineChannels: function () {
      const re = /_ipc\.handle\('(voice-online:[^']+)'/g;
      const names = [];
      let m;
      while ((m = re.exec(slice)) !== null) names.push(m[1]);
      return names;
    }
  };
}

describe('Repair 009 / N-A：voice-online 与 AI 凭据 IPC 统一可信发送方 + 启动门禁', function () {
  test('N-A-01 所有 voice-online 通道分类与源码一致；failed/pending/非法 gate 一律拒绝且 handler 不执行', async function () {
    const env = buildMainGateSandbox({ gate: 'ready' });
    const all = env.allVoiceOnlineChannels();
    expect(all.length).toBeGreaterThan(20);
    const classified = new Set(MAIN_READ_CHANNELS.concat(MAIN_RECOVERY_CHANNELS, MAIN_EXEMPT_CHANNELS));
    // 每个真实注册的 voice-online 通道都必须明确落在 read/recovery/exempt 或默认 write 分类中；
    // 这里断言预期集合均真实存在。
    for (const c of MAIN_READ_CHANNELS.concat(MAIN_RECOVERY_CHANNELS, MAIN_EXEMPT_CHANNELS)) {
      expect(all).toContain(c);
    }

    const gateCases = [
      { gate: 'failed', code: 'startup_recovery_failed' },
      { gate: 'pending', code: 'startup_recovery_pending' },
      { gate: 'bogus-gate', code: 'startup_recovery_gate_invalid' },
      { gate: null, code: 'startup_recovery_gate_invalid' }
    ];
    for (const gc of gateCases) {
      env.sandbox.startupRecoveryGate = gc.gate;
      for (const name of all) {
        if (MAIN_EXEMPT_CHANNELS.indexOf(name) >= 0) continue;
        const res = await env.invoke(name, {});
        expect(res && res.ok).toBe(false);
        expect(res.reasonCode).toBe(gc.code);
        expect(res.rejected).toBe(true);
      }
    }
    // 缺失（undefined）gate 同样是非法：不得 fail-open
    delete env.sandbox.startupRecoveryGate;
    for (const name of all) {
      if (MAIN_EXEMPT_CHANNELS.indexOf(name) >= 0) continue;
      const res = await env.invoke(name, {});
      expect(res.reasonCode).toBe('startup_recovery_gate_invalid');
      expect(res.rejected).toBe(true);
    }
    // 拒绝应发生在 handler 执行之前
    expect(env.calls).not.toContain('saveQwen');
    expect(env.calls).not.toContain('mgr.prepare');
  });

  test('N-A-02 degraded 仅放行 read + recovery 通道，所有 write 通道拒绝且不产生副作用', async function () {
    const env = buildMainGateSandbox({ gate: 'degraded' });
    const all = env.allVoiceOnlineChannels();
    for (const name of all) {
      if (MAIN_EXEMPT_CHANNELS.indexOf(name) >= 0) continue;
      const res = await env.invoke(name, {});
      const isAllowedCat = MAIN_READ_CHANNELS.indexOf(name) >= 0 || MAIN_RECOVERY_CHANNELS.indexOf(name) >= 0;
      if (isAllowedCat) {
        expect(res && res.rejected === true).toBe(false);
        expect(String((res && res.reasonCode) || '')).not.toBe('startup_recovery_degraded');
      } else {
        expect(res && res.ok).toBe(false);
        expect(res.reasonCode).toBe('startup_recovery_degraded');
        expect(res.rejected).toBe(true);
      }
    }
    // 代表性 write 通道被拒后业务处理函数未调用
    expect(env.calls).not.toContain('saveQwen');
    expect(env.calls).not.toContain('saveProvider');
    expect(env.calls).not.toContain('clearQwenKey');
    expect(env.calls).not.toContain('cloneProviderVoice');
    expect(env.calls).not.toContain('mgr.prepare');
    expect(env.calls).not.toContain('mgr.createCredential');
    expect(env.calls).not.toContain('mgr.terminate');
    // 代表性 read / recovery 通道真实到达业务处理
    expect(await env.invoke('voice-online:list', {})).toMatchObject({ ok: true });
    expect(await env.invoke('voice-online:credential-list', {})).toMatchObject({ ok: true });
    expect(await env.invoke('voice-online:credential-recover-replace', { operationId: 'op1' })).toMatchObject({ ok: true, recovered: true });
    expect(await env.invoke('voice-online:credential-reconcile', { operationId: 'op1' })).toMatchObject({ ok: true });
    expect(env.calls).toContain('mgr.recoverReplace');
    expect(env.calls).toContain('mgr.reconcile');
  });

  test('N-A-03 运行时 ready→failed 后已加载窗口 IPC 被拒；恢复 ready 后重新放行', async function () {
    const env = buildMainGateSandbox({ gate: 'ready' });
    const first = await env.invoke('voice-online:provider-clear-key', { providerId: 'deepseek' });
    expect(first.rejected).toBeUndefined();
    expect(env.calls).toContain('clearProviderKey');
    const callCountBefore = env.calls.filter(function (x) { return x === 'clearProviderKey'; }).length;

    env.sandbox.startupRecoveryGate = 'failed';
    const denied = await env.invoke('voice-online:provider-clear-key', { providerId: 'deepseek' });
    expect(denied).toMatchObject({ ok: false, reasonCode: 'startup_recovery_failed', rejected: true });
    expect(env.calls.filter(function (x) { return x === 'clearProviderKey'; }).length).toBe(callCountBefore);

    const readDenied = await env.invoke('voice-online:list', {});
    expect(readDenied).toMatchObject({ ok: false, reasonCode: 'startup_recovery_failed', rejected: true });

    env.sandbox.startupRecoveryGate = 'ready';
    const again = await env.invoke('voice-online:provider-clear-key', { providerId: 'deepseek' });
    expect(again.rejected).toBeUndefined();
    expect(env.calls.filter(function (x) { return x === 'clearProviderKey'; }).length).toBe(callCountBefore + 1);
  });

  test('N-A-04 非可信发送方（缺失/伪造/窗口销毁）对所有非豁免通道一律 unauthorized_sender', async function () {
    const allEnvs = [
      buildMainGateSandbox({ gate: 'ready' }),
      buildMainGateSandbox({ gate: 'degraded' }),
      buildMainGateSandbox({ gate: 'failed' })
    ];
    for (const env of allEnvs) {
      const all = env.allVoiceOnlineChannels();
      for (const ev of env.untrustedEvents) {
        for (const name of all) {
          if (MAIN_EXEMPT_CHANNELS.indexOf(name) >= 0) continue;
          const res = await env.invoke(name, {}, ev);
          expect(res && res.ok).toBe(false);
          expect(res.reasonCode).toBe('unauthorized_sender');
          expect(res.rejected).toBe(true);
        }
      }
      // 窗口销毁后即使是原 sender 对象也必须拒绝
      env.mainWindow.isDestroyed = function () { return true; };
      const destroyedRes = await env.invoke('voice-online:qwen-save', {});
      expect(destroyedRes).toMatchObject({ ok: false, reasonCode: 'unauthorized_sender', rejected: true });
      env.mainWindow.isDestroyed = function () { return false; };
    }
    // 未受信事件对豁免通道由控制器自身校验拒绝
    const env = buildMainGateSandbox({ gate: 'ready' });
    const diagEvil = await env.invoke('voice-online:startup-recovery-diagnostic', {}, { sender: { id: 99 } });
    expect(diagEvil.ok).toBe(false);
    expect(diagEvil.reasonCode).toBe('untrusted_sender');
    const retryEvil = await env.invoke('voice-online:credential-recover-pending', {}, { sender: { id: 99 } });
    expect(retryEvil.ok).toBe(false);
    expect(retryEvil.reasonCode).toBe('untrusted_sender');
  });

  test('N-A-05 诊断与显式批量重试通道保留可用：failed 时只读诊断可用、重试被拒；degraded 重试可前向完成', async function () {
    const env = buildMainGateSandbox({ gate: 'failed' });
    env.sandbox.startupRecoveryDiagnostic = { reasonCode: 'ai_credential_init_failed', retryable: false };
    const diag = await env.invoke('voice-online:startup-recovery-diagnostic', {});
    expect(diag.ok).toBe(true);
    expect(diag.status).toBe('failed');
    const retryFailed = await env.invoke('voice-online:credential-recover-pending', {});
    expect(retryFailed.ok).toBe(false);
    expect(retryFailed.reasonCode).toBe('ai_credential_init_failed');
    expect(retryFailed.retryable).toBe(false);

    env.sandbox.startupRecoveryGate = 'degraded';
    env.sandbox.startupRecoveryDegraded = true;
    env.sandbox.startupRecoveryDiagnostic = { reasonCode: 'init_retryable', retryable: true };
    const diagDegraded = await env.invoke('voice-online:startup-recovery-diagnostic', {});
    expect(diagDegraded.ok).toBe(true);
    expect(diagDegraded.status).toBe('degraded');
    expect(diagDegraded.retrying).toBe(false);
    const retryDegraded = await env.invoke('voice-online:credential-recover-pending', {});
    expect(retryDegraded.ok).toBe(true);
    expect(retryDegraded.status).toBe('completed');
    expect(env.calls).toContain('mgr.listPendingReplacements');
    // 控制器在成功后通过 setState 推进主进程权威 gate
    expect(env.sandbox.startupRecoveryGate).toBe('ready');
    expect(env.sandbox.startupRecoveryDegraded).toBe(false);
  });

  test('N-A-06 AI 凭据 IPC 集成启动门禁：main.js 注入的 checkStartupGate + service.registerIpc 逐通道生效', async function () {
    // 提取 service.js 的真实 registerIpc 函数
    const fnExtract = extractBraceBlock(serviceSrc, 'function registerIpc(ipcMain, ipcOptions)');
    const registerIpcSrc = fnExtract.src;
    // 提取 main.js 真实 registerIpc(ipcMain, {...}) 调用块（获取其 isTrustedSender/checkStartupGate 选项）
    const optExtract = extractBraceBlock(mainSrc, 'aiCredentialService.registerIpc(ipcMain, {');
    const callSnippet = mainSrc.slice(mainSrc.indexOf('aiCredentialService.registerIpc(ipcMain, {'), optExtract.braceEnd + 2) + ';';

    const wc = { id: 21 };
    const mainWindow = { webContents: wc, isDestroyed: function () { return false; } };
    const handlerCalls = [];
    const sb = {
      console: console,
      startupRecoveryGate: 'ready',
      mainWindow: mainWindow,
      ipcMain: null,
      __capturedOptions: null,
      aiCredentialService: { registerIpc: function (ipc, opts) { sb.__capturedOptions = opts; } },
      listCapabilities: function (p) { handlerCalls.push('listCapabilities'); return [{ capabilityId: 'tts:deepseek' }]; },
      listCredentials: function (p) { handlerCalls.push('listCredentials'); return []; },
      listPendingOperations: function (p) { handlerCalls.push('listPendingOperations'); return []; },
      assertNoPlaintext: function () { return null; },
      isPlainObject: function (v) { return !!v && typeof v === 'object' && !Array.isArray(v); },
      stripSensitive: function (v) { return v; },
      RECOVER_CHANNEL_ALLOWED_KEYS: ['operationId', 'expectedCredentialId', 'expectedKind'],
      recoverOperation: function (p) { handlerCalls.push('recoverOperation'); return { ok: true, stubRecovered: true, op: p.operationId }; },
      consumerStatus: function () { return { ok: true, stubStatus: true }; },
      impact: function (cid, action) { return { ok: true, stubImpact: true, credentialId: cid, action: action }; },
      registry: { getCredential: function () { return null; } },
      resolve: undefined
    };
    vm.createContext(sb);
    vm.runInContext(callSnippet, sb);
    const options = sb.__capturedOptions;
    expect(options && typeof options.isTrustedSender === 'function').toBe(true);
    expect(typeof options.checkStartupGate).toBe('function');
    vm.runInContext(registerIpcSrc + '\nthis.__registerIpc = registerIpc;', sb);

    function makeIpc() {
      const handlers = {};
      return {
        handlers: handlers,
        removeHandler: function (ch) { delete handlers[ch]; },
        handle: function (ch, fn) { handlers[ch] = fn; }
      };
    }
    const ipc = makeIpc();
    sb.__registerIpc(ipc, options);
    const channels = Object.keys(ipc.handlers);
    expect(channels.length).toBeGreaterThanOrEqual(10);
    const readSet = ['ai-capability:list', 'ai-credential:list', 'ai-credential:status', 'ai-credential:impact'];
    for (const c of readSet) expect(channels).toContain(c);
    expect(channels).toContain('ai-credential:recover-operation');

    const trusted = { sender: wc };
    const invoke = async function (ch, payload, ev) {
      return await ipc.handlers[ch](ev === undefined ? trusted : ev, payload);
    };

    // ready：可信 sender 只读与手动恢复通道均可用
    expect(await invoke('ai-capability:list', {})).toMatchObject({ ok: true });
    expect(await invoke('ai-credential:recover-operation', { operationId: 'op1' })).toMatchObject({ ok: true, stubRecovered: true });

    // 未受信 sender 即使 ready 也拒绝
    const recoverCallsBefore = handlerCalls.filter(function (x) { return x === 'recoverOperation'; }).length;
    const evil = await invoke('ai-credential:recover-operation', { operationId: 'op1' }, { sender: { id: 99 } });
    expect(evil.ok).toBe(false);
    expect(evil.reasonCode).toBe('unauthorized_sender');
    expect(handlerCalls.filter(function (x) { return x === 'recoverOperation'; }).length).toBe(recoverCallsBefore);

    // degraded：只读 4 个通道放行，所有 write（含手动 recover-operation）拒绝且不执行 handler
    sb.startupRecoveryGate = 'degraded';
    handlerCalls.length = 0;
    expect(await invoke('ai-capability:list', {})).toMatchObject({ ok: true });
    expect(await invoke('ai-credential:list', {})).toMatchObject({ ok: true });
    expect(await invoke('ai-credential:status', {})).toMatchObject({ ok: true, stubStatus: true });
    expect(await invoke('ai-credential:impact', { credentialId: 'c1', action: 'revoke' })).toMatchObject({ ok: true, stubImpact: true });
    const nonRead = channels.filter(function (c) { return readSet.indexOf(c) < 0; });
    expect(nonRead.length).toBeGreaterThan(0);
    for (const ch of nonRead) {
      const res = await invoke(ch, { operationId: 'op1' });
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('startup_recovery_degraded');
      expect(res.rejected).toBe(true);
    }
    expect(handlerCalls).not.toContain('recoverOperation');

    // failed/pending/invalid：所有通道（含只读）拒绝
    for (const g of [
      { gate: 'failed', code: 'startup_recovery_failed' },
      { gate: 'pending', code: 'startup_recovery_pending' },
      { gate: 'invalid-custom', code: 'startup_recovery_gate_invalid' }
    ]) {
      sb.startupRecoveryGate = g.gate;
      for (const ch of channels) {
        const res = await invoke(ch, {});
        expect(res.ok).toBe(false);
        expect(res.reasonCode).toBe(g.code);
        expect(res.rejected).toBe(true);
      }
    }
    delete sb.startupRecoveryGate;
    const missingGate = await invoke('ai-credential:list', {});
    expect(missingGate.reasonCode).toBe('startup_recovery_gate_invalid');

    // checkStartupGate 抛出异常必须 fail-closed
    sb.startupRecoveryGate = 'ready';
    const ipcThrow = makeIpc();
    sb.__registerIpc(ipcThrow, {
      isTrustedSender: options.isTrustedSender,
      checkStartupGate: function () { throw new Error('injected_gate_error'); }
    });
    const throwRes = await ipcThrow.handlers['ai-credential:list']({ sender: wc }, {});
    expect(throwRes.ok).toBe(false);
    expect(throwRes.reasonCode).toBe('startup_recovery_gate_invalid');
    expect(throwRes.rejected).toBe(true);

    // 未提供 checkStartupGate 时保持旧行为（向后兼容）
    const ipcLegacy = makeIpc();
    sb.__registerIpc(ipcLegacy, {
      isTrustedSender: options.isTrustedSender
    });
    sb.startupRecoveryGate = 'failed';
    const legacyRes = await ipcLegacy.handlers['ai-capability:list']({ sender: wc }, {});
    expect(legacyRes).toMatchObject({ ok: true });
  });
});

// ================= N1：持久化状态损坏显式失败、不缓存、不改原始数据 =================

describe('Repair 009 / N1：_readStoredState 对损坏/缺字段/非法类型显式失败', function () {
  function makeReadHarness(raw) {
    const storage = { raw: raw, saves: 0, loadCalls: 0 };
    const mgr = createOnlineVoiceOperationManager({
      storage: {
        load: function () { storage.loadCalls++; return storage.raw; },
        save: function (obj) { storage.saves++; storage.raw = obj; }
      },
      getRegistry: function () {
        return {
          getOperation: function () { return null; },
          getCredential: function () { return null; },
          getBinding: function () { return null; },
          listBindings: function () { return []; }
        };
      },
      getProviderInfo: function () { return null; },
      now: function () { return 1700000000000; },
      newId: function (prefix) { return (prefix || 'id_') + 'fixed'; }
    });
    return { mgr: mgr, storage: storage };
  }
  function validRec(operationId, extra) {
    return Object.assign({
      operationId: operationId, providerId: 'deepseek', capabilityId: 'tts:deepseek',
      consumerId: 'voice-consumer', opId: 'reg_' + operationId, state: 'not_created',
      revision: 0, updatedAt: '2027-01-01T00:00:00.000Z', requiresVerification: false,
      credentialCreated: false, mirrorState: 'none'
    }, extra || {});
  }
  const good = validRec('op_good');

  test('N1-01 缺 operationId/providerId/类型非法/空串/null 记录/key 不一致 → 明确 corrupt，原始数据不被修改且不产生写入', async function () {
    const badVariants = [
      { name: 'missing-operationId', ops: { op_x: Object.assign({}, good, { operationId: undefined }) } },
      { name: 'missing-providerId', ops: { op_x: Object.assign({}, good, { operationId: 'op_x', providerId: undefined }) } },
      { name: 'operationId-nonString', ops: { op_x: Object.assign({}, good, { operationId: 123 }) } },
      { name: 'providerId-nonString', ops: { op_x: Object.assign({}, good, { operationId: 'op_x', providerId: 7 }) } },
      { name: 'operationId-empty', ops: { op_x: Object.assign({}, good, { operationId: '   ' }) } },
      { name: 'providerId-empty', ops: { op_x: Object.assign({}, good, { operationId: 'op_x', providerId: '' }) } },
      { name: 'key-mismatch', ops: { op_x: Object.assign({}, good, { operationId: 'op_y' }) } },
      { name: 'null-record', ops: { op_x: null } },
      { name: 'array-record', ops: { op_x: [] } },
      { name: 'string-record', ops: { op_x: 'bad' } }
    ];
    for (const v of badVariants) {
      const rawDoc = { version: 1, operations: Object.assign({ op_good: clone(good) }, v.ops) };
      const rawStr = JSON.stringify(rawDoc);
      const h = makeReadHarness(JSON.parse(rawStr));
      const beforeRaw = JSON.stringify(h.storage.raw);

      const listed = h.mgr.listPendingReplacements();
      expect(listed.ok).toBe(false);
      expect(listed.reasonCode).toBe('operation_state_corrupt');
      expect(listed.retryable).toBe(true);
      expect(listed.readFailed).toBe(true);
      expect(listed.pending).toEqual([]);

      const listRes = h.mgr.list({});
      expect(listRes.ok).toBe(false);
      expect(listRes.reasonCode).toBe('operation_state_corrupt');
      expect(listRes.retryable).toBe(true);
      expect(listRes.readFailed).toBe(true);
      expect(listRes.operations).toBeUndefined();

      const getRes = h.mgr.get({ operationId: 'op_good' });
      expect(getRes.ok).toBe(false);
      expect(getRes.reasonCode).toBe('operation_state_corrupt');

      const recRes = h.mgr.reconcile({ operationId: 'op_good' });
      expect(recRes.ok).toBe(false);
      expect(recRes.reasonCode).toBe('operation_state_corrupt');

      // 原始数据不得被自动删改，正常记录不被清空，不产生任何 save
      expect(JSON.stringify(h.storage.raw)).toBe(beforeRaw);
      expect(h.storage.saves).toBe(0);
      expect(h.storage.raw.operations.op_good).toEqual(good);
      expect(h.storage.raw.operations.op_good.operationId).toBe('op_good');
      // 失败后不缓存不完整状态：修复原始数据后同一 manager 重新读取成功
      const fixedDoc = clone(h.storage.raw);
      for (const k of Object.keys(fixedDoc.operations)) {
        const rec = fixedDoc.operations[k];
        if (!rec || typeof rec !== 'object' || Array.isArray(rec) || k !== 'op_good') {
          fixedDoc.operations[k] = validRec(k);
        }
        if (!fixedDoc.operations[k].providerId || typeof fixedDoc.operations[k].providerId !== 'string') {
          fixedDoc.operations[k].providerId = 'deepseek';
        }
        fixedDoc.operations[k].operationId = k;
      }
      h.storage.raw = fixedDoc;
      const afterFix = h.mgr.list({});
      expect(afterFix.ok).toBe(true);
      expect(afterFix.operations.length).toBe(2);
      const ids = afterFix.operations.map(function (r) { return r.operationId; }).sort();
      expect(ids).toEqual(['op_good', 'op_x']);
    }
  });

  test('N1-02 JSON 解析失败/结构非法保持既有 parse/corrupt 分类且不缓存', function () {
    const h1 = makeReadHarness('{not-json');
    const r1 = h1.mgr.listPendingReplacements();
    expect(r1).toMatchObject({ ok: false, reasonCode: 'operation_state_parse_failed', retryable: true, readFailed: true });
    const h2 = makeReadHarness({ version: 1, operations: 'not-object' });
    const r2 = h2.mgr.listPendingReplacements();
    expect(r2).toMatchObject({ ok: false, reasonCode: 'operation_state_corrupt', retryable: true, readFailed: true });
    // 不产生写入，且未因失败写入缓存（修复后同一实例可读）
    expect(h2.storage.saves).toBe(0);
    h2.storage.raw = { version: 1, operations: { op_good: clone(good) } };
    const r3 = h2.mgr.listPendingReplacements();
    expect(r3.ok).toBe(true);
    expect(r3.pending).toEqual([]);
  });
});

// ================= N2 / N3 管理器夹具（真实生产管理器） =================

const BASE_PROVIDERS = {
  deepseek: {
    providerId: 'deepseek', capabilityId: 'tts:deepseek', consumerId: 'voice-consumer',
    issuer: 'deepseek', apiProduct: 'deepseek-tts', authScheme: 'bearer',
    endpointProfile: { id: 'ep-deepseek', host: 'api.deepseek.com' }, label: 'DeepSeek'
  }
};
const BASE_CAPS = {
  'tts:deepseek': {
    capabilityId: 'tts:deepseek', providerId: 'deepseek', consumerId: 'voice-consumer',
    issuer: 'deepseek', apiProduct: 'deepseek-tts', authScheme: 'bearer',
    endpointProfile: { id: 'ep-deepseek', host: 'api.deepseek.com' }
  }
};

function makeOpHarness() {
  const h = {
    providers: clone(BASE_PROVIDERS),
    caps: clone(BASE_CAPS),
    registry: { operations: {}, credentials: {}, bindings: {} },
    storage: { raw: null, saves: 0, failSave: false },
    revokeCalls: [],
    deleteCalls: [],
    seq: 0,
    credSeq: 0,
    tick: 0
  };
  h.defaultSecret = function (payload) {
    const credId = 'cred_' + (++h.credSeq);
    const issuer = payload.issuer || 'deepseek';
    h.registry.credentials[credId] = { credentialId: credId, issuer: issuer, status: 'active' };
    h.registry.operations[payload.opId] = {
      opId: payload.opId, operationId: payload.opId, credentialId: credId,
      operationSnapshot: { credentialId: credId }
    };
    const cap = h.caps[payload.capabilityId] || {};
    const consumerId = cap.consumerId || 'voice-consumer';
    h.registry.bindings[consumerId + '|' + payload.capabilityId] = {
      consumerId: consumerId, capabilityId: payload.capabilityId, providerId: 'deepseek',
      credentialRef: { credentialId: credId, issuer: issuer }, boundScope: null
    };
    return {
      ok: true, credentialId: credId,
      credentialRef: { credentialId: credId, issuer: issuer },
      issuer: issuer, credential: { issuer: issuer }, capabilityId: payload.capabilityId
    };
  };
  h.service = {
    secretInput: function (payload) { return h.defaultSecret(clone(payload)); },
    consumerStatus: function () { return { ok: true, blocking: false }; },
    revoke: function (input) {
      h.revokeCalls.push(clone(input));
      const c = h.registry.credentials[input.credentialId];
      if (c) c.status = 'revoked';
      return Promise.resolve({ ok: true });
    },
    delete: function (input) {
      h.deleteCalls.push(clone(input));
      delete h.registry.credentials[input.credentialId];
      Object.keys(h.registry.operations).forEach(function (k) {
        if (h.registry.operations[k] && h.registry.operations[k].credentialId === input.credentialId) {
          delete h.registry.operations[k];
        }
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
      out.push(clone(b));
    });
    return out;
  };
  h.buildManager = function () {
    h.m = createOnlineVoiceOperationManager({
      storage: {
        load: function () { return h.storage.raw ? clone(h.storage.raw) : null; },
        save: function (obj) {
          if (h.storage.failSave) throw new Error('storage_write_failed');
          h.storage.raw = clone(obj);
          h.storage.saves++;
        },
        compareAndSwapOperation: function (opId, expectedRev, nextRec) {
          if (typeof h.storage.compareAndSwapOperation === 'function') {
            return h.storage.compareAndSwapOperation(opId, expectedRev, nextRec);
          }
          return null;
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
      newSecret: o.secret || 'sk-REPAIR009-HARNESS-SECRET-123456'
    });
    if (!created.ok) throw new Error('seed create failed: ' + created.reasonCode + ' ' + JSON.stringify(created));
    return { prep: prep, created: created, operationId: prep.operation.operationId };
  };
  h.buildManager();
  return h;
}

describe('Repair 009 / N2：terminate 凭据删除必须由 Registry 明确确认', function () {
  test('N2-01 delete ok 后 getCredential 抛错/非对象/缺 status/status 非字符串 → 不当作已删除，不终止，不反向回滚，可重试', async function () {
    const cases = [
      { name: 'throws', mode: 'throw' },
      { name: 'non-object', mode: 'nonobject' },
      { name: 'missing-status', mode: 'nostatus' },
      { name: 'status-non-string', mode: 'badstatus' }
    ];
    for (const cs of cases) {
      const h = makeOpHarness();
      const seeded = await h.seedCreated();
      const opId = seeded.operationId;
      const cid = seeded.created.credentialId;
      let mode = 'normal';
      const baseGet = h.registry.getCredential;
      h.registry.getCredential = function (id) {
        if (id === cid) {
          if (mode === 'throw') throw new Error('injected_get_credential_throw');
          if (mode === 'nonobject') return 'corrupt-value';
          if (mode === 'nostatus') return { credentialId: cid };
          if (mode === 'badstatus') return { credentialId: cid, status: 123 };
        }
        return baseGet(id);
      };
      const baseDel = h.service.delete;
      h.service.delete = async function (input) {
        const r = await baseDel(input);
        mode = cs.mode;
        return r;
      };
      const rawBefore = JSON.stringify(h.storage.raw);
      const res = await h.m.terminate({ operationId: opId });
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('registry_unavailable');
      expect(res.retryable).toBe(true);
      expect(res.operation.state).not.toBe('terminated');
      expect(res.operation.requiresVerification).toBe(true);
      // 不反向回滚：不重建凭据、不重新绑定、不把状态当作 active/config_saved 完成
      expect(Object.keys(h.registry.credentials).length).toBe(0);
      expect(Object.keys(h.registry.bindings).length).toBe(0);
      expect(h.storage.raw.operations[opId].state).not.toBe('terminated');
      expect(h.storage.raw.operations[opId].requiresVerification).toBe(true);
      expect(h.storage.raw.operations[opId].credentialDeleted).not.toBe(true);
      expect(rawBefore).not.toBe(JSON.stringify(h.storage.raw));
      // 恢复可读（凭据确实已删除、绑定已释放）后重试前向收敛
      mode = 'normal';
      const retry = await h.m.terminate({ operationId: opId });
      expect(retry.ok).toBe(true);
      expect(retry.terminated).toBe(true);
      expect(retry.credentialDeleted).toBe(true);
      expect(retry.operation.state).toBe('terminated');
      expect(h.storage.raw.operations[opId].state).toBe('terminated');
      expect(h.storage.raw.operations[opId].credentialDeleted).toBe(true);
      expect(h.storage.raw.operations[opId].requiresVerification).toBe(false);
    }
  });

  test('N2-02 delete ok 但凭据仍 active → credential_not_deleted 等待可重试；不当作已删除', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated();
    const opId = seeded.operationId;
    h.service.delete = async function () { return { ok: true }; };
    const res = await h.m.terminate({ operationId: opId });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('credential_not_deleted');
    expect(res.waiting).toBe(true);
    expect(res.retryable).toBe(true);
    expect(res.operation.state).not.toBe('terminated');
    expect(h.storage.raw.operations[opId].state).not.toBe('terminated');
    expect(h.storage.raw.operations[opId].requiresVerification).toBe(true);
  });

  test('N2-03 revoke 返回 credential_deleted 后 getCredential 抛错 → 不收敛；恢复可读后重试收敛', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated();
    const opId = seeded.operationId;
    const cid = seeded.created.credentialId;
    let mode = 'normal';
    const baseGet = h.registry.getCredential;
    h.registry.getCredential = function (id) {
      if (id === cid && mode === 'throw') throw new Error('injected_get_throw_after_revoke_deleted');
      return baseGet(id);
    };
    h.service.revoke = async function (input) {
      h.revokeCalls.push(clone(input));
      const c = h.registry.credentials[input.credentialId];
      if (c) c.status = 'deleted';
      Object.keys(h.registry.bindings).forEach(function (k) {
        const b = h.registry.bindings[k];
        if (b && b.credentialRef && b.credentialRef.credentialId === input.credentialId) delete h.registry.bindings[k];
      });
      mode = 'throw';
      return { ok: false, reasonCode: 'credential_deleted' };
    };
    const res = await h.m.terminate({ operationId: opId });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('registry_unavailable');
    expect(res.retryable).toBe(true);
    expect(res.operation.state).not.toBe('terminated');
    expect(h.storage.raw.operations[opId].state).not.toBe('terminated');
    expect(h.deleteCalls.length).toBe(0);
    mode = 'normal';
    const retry = await h.m.terminate({ operationId: opId });
    expect(retry.ok).toBe(true);
    expect(retry.terminated).toBe(true);
    expect(retry.credentialDeleted).toBe(true);
    expect(h.storage.raw.operations[opId].state).toBe('terminated');
  });
});

describe('Repair 009 / N3：持久化返回值校验（CAS 冲突 vs 非冲突持久化失败）', function () {
  test('N3-01 markVerificationFailure 非冲突持久化失败不得当成功：显式 propagate、raw/cache 不变、可重试', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated();
    const opId = seeded.operationId;
    h.service.revoke = async function () { return { ok: false, reasonCode: 'revoke_denied' }; };
    const rawBefore = JSON.stringify(h.storage.raw);
    const savesBefore = h.storage.saves;
    h.storage.failSave = true;
    const res = await h.m.terminate({ operationId: opId });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('operation_state_persist_failed');
    expect(res.retryable).toBe(true);
    expect(res.persistFailed).toBe(true);
    expect(res.causeReasonCode).toBe('revoke_denied');
    // 持久化失败：原始持久化数据与缓存引用都不得被当作成功写入
    expect(JSON.stringify(h.storage.raw)).toBe(rawBefore);
    expect(h.storage.saves).toBe(savesBefore);
    // 失败后不是成功：记录未落盘 requiresVerification
    expect(h.storage.raw.operations[opId].requiresVerification).not.toBe(true);

    // 存储恢复后重试：持久化成功，返回真实业务错误码而不是成功
    h.storage.failSave = false;
    const retry = await h.m.terminate({ operationId: opId });
    expect(retry.ok).toBe(false);
    expect(retry.reasonCode).toBe('revoke_denied');
    expect(h.storage.raw.operations[opId].requiresVerification).toBe(true);
    expect(h.storage.raw.operations[opId].mirrorState).toBe('failed');
    expect(h.storage.raw.operations[opId].lastErrorCode).toBe('revoke_denied');
    expect(h.storage.raw.operations[opId].state).not.toBe('terminated');
  });

  test('N3-02 markVerificationFailure CAS 冲突 → operation_state_changed conflict（携带最新记录）', async function () {
    const h = makeOpHarness();
    const seeded = await h.seedCreated();
    const opId = seeded.operationId;
    h.service.revoke = async function () { return { ok: false, reasonCode: 'revoke_denied' }; };
    const baseRec = clone(h.storage.raw.operations[opId]);
    const latest = Object.assign({}, baseRec, {
      revision: baseRec.revision + 7,
      state: 'config_saved',
      updatedAt: '2027-01-02T00:00:00.000Z'
    });
    let casExpected = null;
    h.storage.compareAndSwapOperation = function (id, expectedRev) {
      casExpected = expectedRev;
      return { ok: false, conflict: true, reasonCode: 'operation_state_changed', current: clone(latest) };
    };
    const rawBefore = JSON.stringify(h.storage.raw);
    const res = await h.m.terminate({ operationId: opId });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('operation_state_changed');
    expect(res.conflict).toBe(true);
    expect(res.persistFailed).toBeUndefined();
    expect(casExpected).not.toBeNull();
    expect(res.operation.revision).toBe(latest.revision);
    expect(res.operation.state).toBe('config_saved');
    // 冲突不得覆盖持久化数据
    expect(JSON.stringify(h.storage.raw)).toBe(rawBefore);
  });

  test('N3-03 _recoverOrphanPrepared 非冲突持久化失败显式传播且可重试，恢复后前向收敛', async function () {
    const opNewId = 'op_new_orphan';
    const rawDoc = {
      version: 1,
      operations: {
        [opNewId]: {
          operationId: opNewId, providerId: 'deepseek', capabilityId: 'tts:deepseek',
          consumerId: 'voice-consumer', opId: 'reg_op_new_orphan',
          state: 'not_created', replacesOperationId: 'op_old_orphan',
          credentialCreated: true, credentialId: 'cred_orphan',
          revision: 0, updatedAt: '2027-01-01T00:00:00.000Z',
          requiresVerification: false, mirrorState: 'none'
        }
      }
    };
    let casMode = 'nonconflict';
    const storage = {
      raw: clone(rawDoc),
      saveCalls: 0,
      load: function () { return clone(storage.raw); },
      save: function (obj) { storage.saveCalls++; storage.raw = clone(obj); },
      compareAndSwapOperation: function (id, expectedRev, nextRec) {
        if (casMode === 'nonconflict') {
          return { ok: false, reasonCode: 'operation_state_persist_failed' };
        }
        if (casMode === 'conflict') {
          // 模拟另一个实例已将记录推进到 revision 42（非终态）并持久化；本实例 CAS 冲突不得覆盖它
          const curRec = clone(storage.raw.operations[id]);
          curRec.revision = 42;
          curRec.state = 'created';
          storage.raw = { version: 1, operations: Object.assign({}, storage.raw.operations, { [id]: clone(curRec) }) };
          return { ok: false, conflict: true, reasonCode: 'operation_state_changed', current: clone(curRec) };
        }
        const cur = storage.raw.operations[id];
        if (!cur || cur.revision !== expectedRev) {
          return { ok: false, conflict: true, reasonCode: 'operation_state_changed', current: clone(cur || null) };
        }
        nextRec.revision = expectedRev + 1;
        storage.raw = { version: 1, operations: Object.assign({}, storage.raw.operations, { [id]: clone(nextRec) }) };
        return { ok: true, saved: true };
      }
    };
    const reg = {
      getOperation: function () { return null; },
      getCredential: function () { return null; },
      getBinding: function () { return null; },
      listBindings: function () { return []; }
    };
    const mgr = createOnlineVoiceOperationManager({
      storage: storage,
      getRegistry: function () { return reg; },
      getProviderInfo: function () { return null; },
      now: function () { return 1700000000000; },
      newId: function (prefix) { return (prefix || 'id_') + 'n3'; }
    });
    const rawBefore = JSON.stringify(storage.raw);
    const res1 = await mgr.recoverReplace({ operationId: opNewId });
    expect(res1.ok).toBe(false);
    expect(res1.reasonCode).toBe('operation_state_persist_failed');
    expect(res1.retryable).toBe(true);
    expect(res1.persistFailed).toBe(true);
    expect(res1.causeReasonCode).toBe('operation_uncertain');
    expect(res1.action).toBe('replace_recovery_pending');
    expect(res1.pending).toBe(true);
    // 非冲突失败：持久化数据不得被改动，仍可被 listPendingReplacements 识别为孤儿 pending
    expect(JSON.stringify(storage.raw)).toBe(rawBefore);
    const listed = mgr.listPendingReplacements();
    expect(listed.ok).toBe(true);
    expect(listed.pending.length).toBe(1);
    expect(listed.pending[0]).toMatchObject({ operationId: opNewId, orphan: true });

    // CAS 冲突：明确 conflict 返回最新记录
    casMode = 'conflict';
    const res2 = await mgr.recoverReplace({ operationId: opNewId });
    expect(res2.ok).toBe(false);
    expect(res2.reasonCode).toBe('operation_state_changed');
    expect(res2.conflict).toBe(true);
    expect(res2.operation.revision).toBe(42);
    // 冲突不得用本实例的 failed_pending_recovery 覆盖外部最新记录
    expect(storage.raw.operations[opNewId].revision).toBe(42);
    expect(storage.raw.operations[opNewId].state).toBe('created');

    // 持久化恢复：基于最新 revision 42 重试前向收敛到 failed_pending_recovery + operation_uncertain
    casMode = 'ok';
    const res3 = await mgr.recoverReplace({ operationId: opNewId });
    expect(res3.ok).toBe(false);
    expect(res3.reasonCode).toBe('operation_uncertain');
    expect(res3.retryable).toBe(true);
    expect(res3.action).toBe('replace_recovery_pending');
    expect(res3.pending).toBe(true);
    const persisted = storage.raw.operations[opNewId];
    expect(persisted.state).toBe('failed_pending_recovery');
    expect(persisted.requiresVerification).toBe(true);
    expect(persisted.saveFailed).toBe(true);
    expect(persisted.lastErrorCode).toBe('operation_uncertain');
    expect(persisted.revision).toBe(43);
  });
});

// ================= 手动 recoverOperation × replaceRecovery 协调 =================

describe('Repair 009 / 手动 recoverOperation 与 replaceRecovery 协调', function () {
  function makeCoordinatorFor(store, op) {
    const calls = { getCredential: 0, getOperation: 0, getBinding: 0, listBindings: 0 };
    const registry = {
      getOperation: function (id) {
        calls.getOperation++;
        if (op && id === op.operationId) return clone(op);
        return null;
      },
      getCredential: function () { calls.getCredential++; return null; },
      getBinding: function () { calls.getBinding++; return null; },
      listBindings: function () { calls.listBindings++; return []; }
    };
    const coord = createCoordinator({
      registry: registry,
      store: store,
      leaseManager: { acquire: async function () { return { ok: true, release: function () {} }; } },
      secretStore: { getSecret: function () {}, putSecret: function () {} },
      now: function () { return 1700000000000; }
    });
    return { coord: coord, calls: calls, registry: registry };
  }

  test('手动 recoverOperation 存储不可用/坏 JSON/读取抛错 → fail-closed defer 且无副作用', async function () {
    const op = { operationId: 'reg_op_manual', credentialId: 'cid_manual', kind: 'revoke', phase: 'revoke_pending' };
    const cases = [
      { name: 'store-null', store: null, reason: 'operation_state_store_unavailable' },
      { name: 'store-missing-reader', store: {}, reason: 'operation_state_store_unavailable' },
      { name: 'bad-json', store: { getSettingKv: function () { return '{bad-json'; } }, reason: 'operation_state_parse_failed' },
      { name: 'read-throw', store: { getSettingKv: function () { throw new Error('injected_store_throw'); } }, reason: 'operation_state_read_failed' }
    ];
    for (const c of cases) {
      const env = makeCoordinatorFor(c.store, op);
      const res = await env.coord.recoverOperation('reg_op_manual');
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe(c.reason);
      expect(res.deferred).toBe(true);
      expect(res.waiting).toBe(true);
      expect(res.operationId).toBe('reg_op_manual');
      expect(env.calls.getCredential).toBe(0);
    }
  });

  test('手动 recoverOperation 命中未完成 replaceRecovery 目标 → replace_recovery_pending defer 且无副作用', async function () {
    const doc = {
      version: 1,
      operations: {
        op_new: {
          operationId: 'op_new', providerId: 'deepseek', opId: 'reg_op_new',
          state: 'mirror_succeeded', credentialId: 'cid_new',
          replacesOperationId: 'op_old', revision: 0,
          updatedAt: '2027-01-01T00:00:00.000Z'
        },
        op_old: {
          operationId: 'op_old', providerId: 'deepseek', opId: 'reg_op_old',
          state: 'config_saved', credentialId: 'cid_old', revision: 0,
          updatedAt: '2027-01-01T00:00:00.000Z'
        }
      }
    };
    // 情形 1：op 的 regOpId 命中 pending 替换目标
    const opByReg = { operationId: 'reg_op_new', credentialId: 'cid_other', kind: 'revoke', phase: 'revoke_pending' };
    const env1 = makeCoordinatorFor({ getSettingKv: function () { return JSON.stringify(doc); } }, opByReg);
    const r1 = await env1.coord.recoverOperation('reg_op_new');
    expect(r1.ok).toBe(false);
    expect(r1.reasonCode).toBe('replace_recovery_pending');
    expect(r1.deferred).toBe(true);
    expect(r1.waiting).toBe(true);
    expect(r1.operationId).toBe('reg_op_new');
    expect(env1.calls.getCredential).toBe(0);

    // 情形 2：op 的 credentialId 命中 pending 替换目标的新凭据
    const opByCred = { operationId: 'reg_op_other', credentialId: 'cid_new', kind: 'revoke', phase: 'revoke_pending' };
    const env2 = makeCoordinatorFor({ getSettingKv: function () { return JSON.stringify(doc); } }, opByCred);
    const r2 = await env2.coord.recoverOperation('reg_op_other');
    expect(r2.ok).toBe(false);
    expect(r2.reasonCode).toBe('replace_recovery_pending');
    expect(r2.deferred).toBe(true);
    expect(r2.waiting).toBe(true);
    expect(env2.calls.getCredential).toBe(0);
  });

  test('手动 recoverOperation 无 replace 协调目标时正常继续（不误 defer）', async function () {
    const op = { operationId: 'reg_op_plain', credentialId: 'cid_plain', kind: 'revoke', phase: 'revoke_pending' };
    const env = makeCoordinatorFor({ getSettingKv: function () { return JSON.stringify({ version: 1, operations: {} }); } }, op);
    const res = await env.coord.recoverOperation('reg_op_plain', { expectedCredentialId: 'different_cid' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('operation_ownership_mismatch');
    expect(res.deferred).toBeUndefined();
    expect(res.waiting).toBeUndefined();
  });
});

// ================= 问题 B：恢复互斥死锁边界（确定性 barrier，无随机 sleep） =================

function deferred() {
  let resolve, reject;
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
  return { promise: promise, resolve: resolve, reject: reject };
}
async function flushImmediateRounds(rounds) {
  for (let i = 0; i < (rounds || 1); i++) {
    await new Promise(function (r) { setImmediate(r); });
  }
  await Promise.resolve();
  await Promise.resolve();
}

describe('Repair 009 / 问题 B：恢复互斥死锁边界与旧上下文延迟回调排队', function () {
  test('B-01 顶层任务 await 旧 ALS 上下文延迟回调（构造性死锁）→ 回调被排在全局队列后，外部释放后顺序收敛且无泄漏', async function () {
    const before = recoveryCoord.getRecoveryMutexDiagnostics();
    const order = [];
    const staleDone = deferred();
    const externalRelease = deferred();
    let stalePromise = null;

    // T1：调度一个携带 T1 ALS 上下文的延迟回调，然后立即结束（上下文随后进入 closed/stale）
    const t1 = recoveryCoord.runWithRecoveryMutex(async function () {
      order.push('t1-start');
      setImmediate(function () {
        stalePromise = recoveryCoord.runWithRecoveryMutex(async function () {
          order.push('stale-start');
          staleDone.resolve('stale-completed');
          return 'stale-ok';
        });
      });
      order.push('t1-end');
      return 't1-ok';
    });
    expect(await t1).toBe('t1-ok');

    // T2：顶层任务 await 一个仅能由旧上下文延迟回调 resolve 的 Promise（若无外部释放会永久 pending）
    let t2Settled = false;
    const t2 = recoveryCoord.runWithRecoveryMutex(async function () {
      order.push('t2-start');
      try {
        await Promise.race([staleDone.promise, externalRelease.promise]);
      } finally {
        order.push('t2-end');
      }
      t2Settled = true;
      return 't2-ok';
    });

    // 确定性 barrier：推进事件循环直到 T1 的延迟回调已执行并尝试排队
    await flushImmediateRounds(2);
    const mid = recoveryCoord.getRecoveryMutexDiagnostics();
    const midOrder = order.slice();
    const stalePromiseAssigned = stalePromise !== null;
    let staleSettledMid = false;
    staleDone.promise.then(function () { staleSettledMid = true; });
    await Promise.resolve();
    const staleSettledAtBarrier = staleSettledMid;

    // 必须先释放/收敛队列，避免任何断言失败导致测试挂起
    externalRelease.resolve('released');
    const t2Result = await t2;
    expect(stalePromiseAssigned).toBe(true);
    const staleResult = await stalePromise;
    expect(t2Result).toBe('t2-ok');
    expect(staleResult).toBe('stale-ok');
    await staleDone.promise;
    await flushImmediateRounds(1);

    // 断言 barrier 时刻状态：旧上下文回调已排队但未执行，T2 仍在等待
    expect(midOrder).toContain('t1-start');
    expect(midOrder).toContain('t1-end');
    expect(midOrder).toContain('t2-start');
    expect(midOrder).not.toContain('stale-start');
    expect(staleSettledAtBarrier).toBe(false);
    expect(t2Settled).toBe(true); // 调用 finally 之后已释放
    expect(mid.activeTopLevelSessions - before.activeTopLevelSessions).toBe(1);
    expect(mid.topLevelTasks - before.topLevelTasks).toBe(2);
    expect(mid.staleContextQueued - before.staleContextQueued).toBe(1);
    // 顺序：T2 结束后旧上下文回调才开始（不得重入绕过全局队列）
    expect(order.indexOf('t2-end')).toBeGreaterThan(order.indexOf('t2-start'));
    expect(order.indexOf('stale-start')).toBeGreaterThan(order.indexOf('t2-end'));
    expect(order[order.length - 1]).toBe('stale-start');

    // 队列最终排空：activeTopLevelSessions 回落，无永久泄漏
    const after = recoveryCoord.getRecoveryMutexDiagnostics();
    expect(after.activeTopLevelSessions).toBe(before.activeTopLevelSessions);
    expect(after.topLevelTasks - before.topLevelTasks).toBe(2);
    expect(after.staleContextQueued - before.staleContextQueued).toBe(1);
  });

  test('B-02 自身上下文内合法嵌套恢复任务仍可重入完成（不引入新死锁），诊断计数可观察', async function () {
    const before = recoveryCoord.getRecoveryMutexDiagnostics();
    const nested = await recoveryCoord.runWithRecoveryMutex(async function () {
      const inner = await recoveryCoord.runWithRecoveryMutex(async function () {
        return 'nested-ok';
      });
      return 'top:' + inner;
    });
    expect(nested).toBe('top:nested-ok');
    const after = recoveryCoord.getRecoveryMutexDiagnostics();
    expect(after.activeTopLevelSessions).toBe(before.activeTopLevelSessions);
    expect(after.topLevelTasks - before.topLevelTasks).toBe(1);
    expect(after.nestedReentrantTasks - before.nestedReentrantTasks).toBe(1);
  });
});
