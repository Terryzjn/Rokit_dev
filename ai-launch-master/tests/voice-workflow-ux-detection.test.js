// 配音流程检测时机与 UX（v1.23 ROKIT-VOICE-WORKFLOW-UX-DETECTION-002）
//
// 说明：
// - 除「真实 XTTS 服务」用例外，本文件中的本地服务均为 Node http.createServer 测试替身（Mock）；
//   Mock 结果不冒充真实服务验证。
// - 在线检测只读取本地配置/Key 是否存在，不调用任何真实在线 TTS API、不产生费用、不读取明文密钥。
// - 真实 XTTS 用例会尝试连接本机 127.0.0.1:5002；若该服务未运行则跳过真实服务断言并在报告中注明。

'use strict';

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ve = require('../electron/voice-engine');

const idxHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scriptBlocks = idxHtml.match(/<script>([\s\S]*?)<\/script>/g) || [];
let scriptSrc = '';
for (const b of scriptBlocks) {
  const inner = b.replace(/<\/?script>/g, '');
  if (inner.length > scriptSrc.length) scriptSrc = inner;
}

// ===== Mock 服务工具 =====
let openServers = [];
function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    const sockets = new Set();
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    server.listen(0, '127.0.0.1', () => {
      const entry = {
        server,
        baseUrl: 'http://127.0.0.1:' + server.address().port,
        close: () => new Promise((res) => {
          try { sockets.forEach((s) => s.destroy()); } catch (_e) {}
          server.close(() => setTimeout(res, 60));
        })
      };
      openServers.push(entry);
      resolve(entry);
    });
  });
}
function getClosedPort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}
function writeJson(res, status, obj, extraHeaders) {
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {}));
  res.end(JSON.stringify(obj));
}
function xttsMockHandler(deps) {
  deps = deps || {};
  return function (req, res) {
    if (req.url === '/locales') {
      if (deps.mode === 'loaded') return writeJson(res, 200, { modelLoaded: true, model: 'xtts-v2' });
      if (deps.mode === 'not_loaded') return writeJson(res, 200, { modelStatus: 'loading' });
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('en\nzh\nde');
    }
    if (req.url === '/api/tts') { res.writeHead(405, { 'Content-Type': 'text/plain' }); return res.end('Method Not Allowed'); }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  };
}
function isPortOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(600, () => { s.destroy(); resolve(false); });
  });
}
afterEach(async () => {
  const list = openServers;
  openServers = [];
  for (const s of list) { try { await s.close(); } catch (_e) {} }
});

// ===== 渲染层函数抽取到 vm 沙箱 =====
function findBalance(src, start) {
  let d = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i++;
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

const FN_NAMES = [
  '_veAvailabilityView', '_veBottomStatusLine', '_veEngineUnavailableReason', '_veOnlineConfigCheck', '_veOnlineStatusView',
  '_veIsRegisteredOnlineEngine', '_veOnlineStatusToDetect', '_veModeDetectInfo', '_veApplyAvailability', '_veNormalizeProbeToAvailability',
  '_voicePreflightForGeneration', '_nextBlockedReason', '_capGenerateVoiceForRow', 'resolveRefAudio',
  '_kindCard', '_engineCard'
];
const WIN_FN_NAMES = [
  'voiceEngineDetectAllLocal', 'voiceEngineDetectOnlineEngine', 'voiceEngineDetectAllOnline',
  'voiceEngineStartAvailabilityDetection', 'voiceEngineRedetectAll', 'voiceEnginePickEngine',
  'proceedFromVoice'
];

function makeSandbox(opts) {
  opts = opts || {};
  const sb = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    String, Number, JSON, Array, Object, Math, Date, RegExp, Error, Promise, Map, Set, Boolean, Symbol,
    parseInt, parseFloat, isNaN, isFinite,
    state: opts.state || {},
    document: { getElementById: () => null },
    esc: (s) => String(s == null ? '' : s),
    toast: opts.toast || (() => {}),
    confirmModal: opts.confirmModal || (() => Promise.resolve(false)),
    renderVoiceEngineStep: opts.renderVoiceEngineStep || (() => {}),
    renderRail: opts.renderRail || (() => {}),
    renderFlow: opts.renderFlow || (() => {}),
    stopRecording: () => {},
    bindSelectedVoiceToCurrentVersion: () => {},
    pushAI: () => {},
    _capPersist: () => {},
    _capRender: () => {},
    _capGenerating: {},
    __recState: opts.__recState || { status: 'idle' }
  };
  sb.window = sb;
  sb.self = sb;
  sb.global = sb;
  vm.createContext(sb);
  let code = '';
  code += '\n' + extractFn('_rokitRedactSecretText');
  for (const n of FN_NAMES) code += '\n' + extractFn(n);
  for (const n of WIN_FN_NAMES) code += '\n' + extractWindowFn(n);
  vm.runInContext(code, sb);
  if (opts.api) sb.window.api = opts.api;
  if (opts.ensureEngines) sb.voiceEngineEnsureEngines = opts.ensureEngines;
  if (opts.setup) opts.setup(sb);
  return sb;
}
function makeEngineState(extra) {
  return Object.assign({
    kind: '',
    engineId: '',
    enginesCache: [
      { id: 'xtts-v2', label: 'XTTS-v2（Coqui）', kind: 'LOCAL_MODEL', implemented: true, defaults: { baseUrl: 'http://127.0.0.1:5002' } },
      { id: 'f5-tts', label: 'F5-TTS', kind: 'LOCAL_MODEL', implemented: false, defaults: { baseUrl: 'http://127.0.0.1:7860' } }
    ],
    local: { baseUrl: '', perEngine: {} },
    online: { providerId: '', apiKeyPresent: false, cfg: null },
    onlineDetect: {},
    localDetect: {},
    perEngineState: {},
    localAvailability: null,
    localDetecting: false,
    onlineDetecting: false,
    localDetectedAt: 0,
    onlineDetectedAt: 0,
    initialDetecting: false,
    autoDetectDone: false,
    autoDetecting: false,
    reachable: false,
    probing: false,
    tested: false,
    testError: '',
    capabilities: {},
    skipTest: false,
    skipEngine: false
  }, extra || {});
}
function fakeAv(over) {
  return Object.assign({
    ok: true, engineId: 'xtts-v2', engineLabel: 'XTTS-v2（Coqui）', engineImplemented: true,
    baseUrl: 'http://127.0.0.1:5002', connectionStatus: 'connected', responseStatus: 'ok',
    modelStatus: 'loaded', modelStatusText: '模型已加载可用', modelLoaded: true,
    capabilities: {}, checkedAt: new Date().toISOString(), failureCode: null, failureReason: '',
    actionableHint: '', ready: true
  }, over || {});
}
async function waitFor(cond, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < (timeoutMs || 2000)) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}

// =========================================================================
// 1. 点声音档案页「下一步」→ 进入方式页前启动本地 + 在线检测
// =========================================================================
describe('首次检测时机（proceedFromVoice）', () => {
  test('场景1：点下一步时在进入方式页前触发自动检测，且检测中标记已置位', () => {
    const veSt = makeEngineState({ kind: 'LOCAL_MODEL', engineId: 'xtts-v2' });
    let startCalls = 0;
    let stepAtStart = null;
    let flagsAtStart = null;
    const state = {
      voiceSource: 'localVideo', voiceProfile: null, voiceCurrentVersionId: null, voiceSkip: false,
      voiceEngine: veSt, step: 8
    };
    const sb = makeSandbox({
      state,
      setup: (s) => {
        s.voiceEngineStartAvailabilityDetection = () => {
          startCalls++;
          stepAtStart = state.step;
          flagsAtStart = { local: veSt.localDetecting, online: veSt.onlineDetecting };
          return Promise.resolve(null);
        };
      }
    });
    sb.proceedFromVoice();
    expect(startCalls).toBe(1);
    expect(state.step).toBe(13);
    expect(stepAtStart).not.toBe(13);
    expect(veSt.autoDetectDone).toBe(true);
  });

  test('场景1b：引擎列表尚未缓存时先拉列表再启动检测，检测期间页面渲染为检测中', async () => {
    const veSt = makeEngineState({ enginesCache: [] });
    let releaseEnsure;
    let ensureCalls = 0;
    let startCalls = 0;
    const state = {
      voiceSource: 'localVideo', voiceProfile: null, voiceCurrentVersionId: null, voiceSkip: false,
      voiceEngine: veSt, step: 8
    };
    const sb = makeSandbox({
      state,
      ensureEngines: () => { ensureCalls++; return new Promise((res) => { releaseEnsure = res; }); },
      setup: (s) => {
        s.voiceEngineStartAvailabilityDetection = () => { startCalls++; return Promise.resolve(null); };
      }
    });
    sb.proceedFromVoice();
    expect(state.step).toBe(13);
    expect(veSt.localDetecting).toBe(true);
    expect(veSt.onlineDetecting).toBe(true);
    expect(startCalls).toBe(0);
    expect(ensureCalls).toBe(1);
    releaseEnsure();
    await waitFor(() => startCalls === 1);
    expect(startCalls).toBe(1);
    expect(veSt.autoDetectDone).toBe(true);
  });
});

// =========================================================================
// 2. 方式页卡片显示：可以使用 / 暂不可用 / 检测中
// =========================================================================
describe('进入方式页后的卡片与状态显示', () => {
  test('场景2：本地可用、在线无可用适配器 → 方式卡片分别显示「可以使用」「暂不可用」及原因', () => {
    const veSt = makeEngineState({
      localDetect: {
        'xtts-v2': fakeAv(),
        'f5-tts': fakeAv({ engineId: 'f5-tts', engineImplemented: false, ready: false, failureCode: 'engine-not-implemented' })
      },
      onlineDetect: {},
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now()
    });
    const sb = makeSandbox({ state: { voiceEngine: veSt } });
    veSt.modeDetect = sb._veModeDetectInfo(veSt);
    expect(veSt.modeDetect.local.status).toBe('available');
    expect(veSt.modeDetect.local.label).toBe('可以使用');
    expect(veSt.modeDetect.online.status).toBe('unavailable');
    expect(veSt.modeDetect.online.label).toBe('暂不可用');
    expect(veSt.modeDetect.online.reason).toMatch(/当前版本未提供可用的在线语音服务/);
    sb._veMode = veSt.modeDetect;
    const localCard = sb._kindCard('LOCAL_MODEL', '本地 AI 语音模型', 'desc', false);
    const onlineCard = sb._kindCard('ONLINE_SERVICE', '在线 AI 语音服务', 'desc', false);
    expect(localCard).toMatch(/data-ve-mode-status="available"/);
    expect(localCard).toMatch(/可以使用/);
    expect(onlineCard).toMatch(/data-ve-mode-status="unavailable"/);
    expect(onlineCard).toMatch(/暂不可用/);
    expect(onlineCard).toMatch(/当前版本未提供可用的在线语音服务/);
  });

  test('场景2b：本地 XTTS 卡片可读状态：已加载/模型未知→服务运行中（绿色可选），未实现→暂不支持禁选', () => {
    const veSt = makeEngineState({
      localDetect: {
        'xtts-v2': fakeAv()
      }
    });
    const sb = makeSandbox({ state: { voiceEngine: veSt } });
    sb.ve = veSt;
    const loadedHtml = sb._engineCard(veSt.enginesCache[0], false);
    expect(loadedHtml).toMatch(/服务运行中/);
    expect(loadedHtml).toMatch(/data-ve-selectable="true"/);
    expect(loadedHtml).toMatch(/veg-radio/);
    expect(loadedHtml).not.toMatch(/ disabled|aria-disabled="true"|onclick="return false"/);
    veSt.localDetect['xtts-v2'] = fakeAv({ modelStatus: 'unknown', modelLoaded: null, modelStatusText: '无法确认模型安装/加载状态' });
    const unknownHtml = sb._engineCard(veSt.enginesCache[0], false);
    expect(unknownHtml).toMatch(/服务运行中/);
    expect(unknownHtml).toMatch(/data-ve-selectable="true"/);
    expect(unknownHtml).not.toMatch(/无法确认/);
    expect(unknownHtml).not.toMatch(/未检测到安装/);
    const unsupportedHtml = sb._engineCard(veSt.enginesCache[1], false);
    expect(unsupportedHtml).toMatch(/暂不支持/);
    expect(unsupportedHtml).toMatch(/data-ve-selectable="false"/);
    expect(unsupportedHtml).toMatch(/disabled/);
    expect(unsupportedHtml).toMatch(/onclick="return false"/);
    expect(unsupportedHtml).not.toMatch(/未检测到安装/);
  });

  test('场景3：本地可用、在线不可用 → 允许继续（选择本地且已测试时下一步无阻断）', () => {
    const localAv = fakeAv();
    const veSt = makeEngineState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': localAv },
      onlineDetect: {},
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now(),
      localAvailability: localAv, tested: true
    });
    const sb = makeSandbox({ state: { voiceEngine: veSt } });
    veSt.modeDetect = sb._veModeDetectInfo(veSt);
    expect(veSt.modeDetect.local.status).toBe('available');
    expect(veSt.modeDetect.online.status).toBe('unavailable');
    sb.ve = veSt;
    expect(sb._nextBlockedReason()).toBe('');
  });

  test('场景4：在线无可用适配器、本地不可用 → 预检拒绝 online-adapter-unavailable，且不调用本地检测', async () => {
    const localDetectSpy = vi.fn(() => { throw new Error('在线路径不应调用本地检测'); });
    const veSt = makeEngineState({
      kind: 'ONLINE_SERVICE', engineId: 'online-stub',
      online: { providerId: 'online-stub', apiKeyPresent: true, cfg: null },
      localDetect: {
        'xtts-v2': fakeAv({ ready: false, ok: false, connectionStatus: 'refused', responseStatus: 'no_response', modelStatus: 'unknown', modelLoaded: null, failureCode: 'service-not-started', failureReason: '本地服务未启动' })
      },
      onlineDetect: {},
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now(),
      tested: true
    });
    const sb = makeSandbox({ state: { voiceEngine: veSt }, api: { voiceEngineDetectLocal: localDetectSpy } });
    veSt.modeDetect = sb._veModeDetectInfo(veSt);
    expect(veSt.modeDetect.local.status).toBe('unavailable');
    expect(veSt.modeDetect.online.status).toBe('unavailable');
    expect(veSt.modeDetect.online.selectable).toBe(false);
    sb.ve = veSt;
    expect(sb._nextBlockedReason()).not.toBe('');
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.isOnline).toBe(true);
    expect(pf.code).toBe('online-adapter-unavailable');
    expect(pf.reason).toMatch(/未接入可用的在线语音适配器/);
    expect(localDetectSpy).not.toHaveBeenCalled();
  });

  test('场景5：两种方式都不可用 → 下一步置灰原因明确，且提供重新检测入口', () => {
    const veSt = makeEngineState({
      localDetect: {
        'xtts-v2': fakeAv({ ready: false, ok: false, connectionStatus: 'refused', responseStatus: 'no_response', modelStatus: 'unknown', modelLoaded: null, failureCode: 'service-not-started', failureReason: '本地服务未启动' })
      },
      onlineDetect: {},
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now()
    });
    const sb = makeSandbox({ state: { voiceEngine: veSt } });
    veSt.modeDetect = sb._veModeDetectInfo(veSt);
    expect(veSt.modeDetect.local.status).toBe('unavailable');
    expect(veSt.modeDetect.online.status).toBe('unavailable');
    sb.ve = veSt;
    const reason = sb._nextBlockedReason();
    expect(reason).toMatch(/本地语音服务暂不可用/);
    expect(reason).toMatch(/重新检测/);
    // 渲染层提供可点击的重新检测入口与禁用按钮逻辑
    expect(idxHtml).toMatch(/id="veRedetectAllBtn"[^>]*onclick="voiceEngineRedetectAll\(\)"/);
    expect(idxHtml).toMatch(/<button class="btn primary-main" disabled title="' \+ esc\(_nextDisabledReason\)/);
  });

  test('场景5b：voiceEngineRedetectAll 会重新触发本地 + 在线检测，且不调用旧在线凭据 IPC', async () => {
    let localAllCalls = 0, onlineAllCalls = 0, oldKeyCalls = 0;
    const veSt = makeEngineState({
      localDetect: { 'xtts-v2': fakeAv({ ready: false }) },
      onlineDetect: {},
      localDetectedAt: 123, onlineDetectedAt: 456
    });
    const sb = makeSandbox({
      state: { voiceEngine: veSt },
      setup: (s) => {
        s.voiceEngineDetectAllOnline = () => { onlineAllCalls++; veSt.onlineDetectedAt = Date.now(); return Promise.resolve({}); };
      },
      api: {
        voiceEngineDetectLocalAll: async () => {
          localAllCalls++;
          return { ok: true, results: [fakeAv()] };
        },
        secretsOnlineTtsKey: async () => { oldKeyCalls++; return { ok: true, hasKey: false }; },
        onlineTtsConfig: async () => { oldKeyCalls++; return { ok: true }; }
      }
    });
    await sb.voiceEngineRedetectAll();
    expect(localAllCalls).toBe(1);
    expect(onlineAllCalls).toBe(1);
    expect(oldKeyCalls).toBe(0);
    expect(veSt.localDetectedAt).toBeGreaterThan(0);
    expect(veSt.onlineDetectedAt).toBeGreaterThan(0);
    expect(veSt.modeDetect.local.status).toBe('available');
  });

  test('场景6：检测中按钮禁用且不提前显示可用', () => {
    const veSt = makeEngineState({
      // 即使留有旧结果，检测中也不得显示可用
      localDetect: { 'xtts-v2': fakeAv() },
      localDetecting: true,
      onlineDetecting: true
    });
    const sb = makeSandbox({ state: { voiceEngine: veSt } });
    veSt.modeDetect = sb._veModeDetectInfo(veSt);
    expect(veSt.modeDetect.allDone).toBe(false);
    expect(veSt.modeDetect.local.status).toBe('detecting');
    expect(veSt.modeDetect.local.label).toBe('检测中');
    expect(veSt.modeDetect.online.status).toBe('detecting');
    expect(veSt.modeDetect.online.label).toBe('检测中');
    sb.ve = veSt;
    expect(sb._nextBlockedReason()).toMatch(/正在检测语音服务/);
    sb._veMode = veSt.modeDetect;
    const localCard = sb._kindCard('LOCAL_MODEL', '本地 AI 语音模型', 'desc', false);
    expect(localCard).toMatch(/data-ve-mode-status="detecting"/);
    expect(localCard).toMatch(/检测中/);
    expect(localCard).not.toMatch(/可以使用/);
    expect(idxHtml).toMatch(/id="veRedetectAllBtn"[\s\S]{0,180}disabled/);
  });
});

// =========================================================================
// 3. 点击本地引擎卡片立即实时复检
// =========================================================================
describe('点击 XTTS-v2 卡片立即实时检测', () => {
  test('场景7：点击卡片清空旧结果、回退默认地址并立即调用检测（不沿用首次旧结果）', () => {
    const oldAv = fakeAv({ modelStatus: 'loaded', ready: true, baseUrl: 'http://old:5002' });
    const veSt = makeEngineState({
      kind: 'LOCAL_MODEL',
      localDetect: { 'xtts-v2': oldAv },
      localAvailability: oldAv,
      tested: true
    });
    const detectCalls = [];
    const sb = makeSandbox({
      state: { voiceEngine: veSt },
      setup: (s) => {
        s.voiceEngineDetect = () => { detectCalls.push({ engineId: veSt.engineId, url: veSt.local.baseUrl }); };
      }
    });
    sb.voiceEnginePickEngine('xtts-v2');
    expect(veSt.localAvailability).toBeNull();
    expect(veSt.tested).toBe(false);
    expect(veSt.local.baseUrl).toBe('http://127.0.0.1:5002');
    expect(detectCalls).toEqual([{ engineId: 'xtts-v2', url: 'http://127.0.0.1:5002' }]);
  });

  test('场景7b：真实渲染层检测函数对 Mock 服务立即得出新结果并覆盖旧结果', async () => {
    const deps = { mode: 'unknown' };
    const mock = await startMockServer(xttsMockHandler(deps));
    const veSt = makeEngineState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': fakeAv({ ready: true, modelStatus: 'loaded', baseUrl: 'http://old:5002' }) }
    });
    // 使用真实 voiceEngineDetect 逻辑较复杂；这里驱动主进程 detect 并应用，验证「旧 loaded → 新 unknown」不会沿用旧结果
    const sb = makeSandbox({ state: { voiceEngine: veSt }, api: { voiceEngineDetectLocal: (p) => ve.detectLocalAvailability(p.engineId, p.config) } });
    veSt.localAvailability = null;
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: mock.baseUrl });
    sb._veApplyAvailability(av);
    expect(veSt.localAvailability.connectionStatus).toBe('connected');
    expect(veSt.localAvailability.modelStatus).toBe('unknown');
    expect(veSt.localAvailability.ready).toBe(true);
    expect(veSt.localAvailability.baseUrl).toBe(mock.baseUrl);
    expect(sb._veAvailabilityView(veSt.localAvailability, false).title).toBe('服务运行中');
    expect(sb._veAvailabilityView(veSt.localAvailability, false).cls).toBe('ok');
    expect(sb._veBottomStatusLine(veSt.localAvailability)).toBe('已连接');
  });
});

// =========================================================================
// 4. XTTS 检测场景（Mock）与真实服务
// =========================================================================
describe('XTTS-v2 检测与状态映射', () => {
  test('场景8：XTTS 可连接但模型状态未知（Coqui 无模型状态接口）→ 不判未安装/未启动', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'unknown' }));
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: mock.baseUrl });
    expect(av.ready).toBe(true);
    expect(av.connectionStatus).toBe('connected');
    expect(av.responseStatus).toBe('ok');
    expect(av.modelStatus).toBe('unknown');
    expect(av.failureCode).toBeNull();
    const sb = makeSandbox({ state: { voiceEngine: makeEngineState({}) } });
    const view = sb._veAvailabilityView(av, false);
    expect(view.title).toBe('服务运行中');
    expect(view.cls).toBe('ok');
    expect(view.title).not.toMatch(/未检测到安装|未启动|无法确认/);
    expect(sb._veBottomStatusLine(av)).toBe('已连接');
  });

  test('场景9：XTTS 未启动 → 显示黄色「服务未启动」且禁选，底部同样提示服务未启动', async () => {
    const port = await getClosedPort();
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: 'http://127.0.0.1:' + port });
    expect(av.connectionStatus).toBe('refused');
    expect(av.failureCode).toBe('service-not-started');
    expect(av.ready).toBe(false);
    const sb = makeSandbox({ state: { voiceEngine: makeEngineState({}) } });
    const view = sb._veAvailabilityView(av, false);
    expect(view.title).toBe('服务未启动');
    expect(view.cls).toBe('warn');
    expect(view.title).not.toMatch(/未检测到安装/);
    expect(sb._veBottomStatusLine(av)).toBe('服务未启动');
    const installedView = sb._veAvailabilityView(Object.assign({}, av, { installStatus: 'installed' }), false);
    expect(installedView.title).toBe('服务未启动');
    expect(installedView.cls).toBe('warn');
  });

  test('场景10：地址错误 / 非 XTTS 服务 → 连接失败或无法确认，不判模型已安装', async () => {
    const bad = await ve.detectLocalAvailability('xtts-v2', { baseUrl: 'http://127.0.0.1:1' });
    expect(bad.connectionStatus).toBe('refused');
    const other = await startMockServer((req, res) => {
      if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>other</html>'); }
      res.writeHead(404); res.end('not found');
    });
    const wrongSvc = await ve.detectLocalAvailability('xtts-v2', { baseUrl: other.baseUrl });
    expect(wrongSvc.connectionStatus).toBe('connected');
    expect(wrongSvc.responseStatus).toBe('unknown_service');
    expect(wrongSvc.failureCode).toBe('unknown-service');
    expect(wrongSvc.ready).toBe(false);
    const sb = makeSandbox({ state: { voiceEngine: makeEngineState({}) } });
    expect(sb._veAvailabilityView(wrongSvc, false).title).toBe('无法确认');
    expect(sb._veBottomStatusLine(wrongSvc)).toBe('当前引擎暂不可用');
  });

  test('场景11：服务正常响应但模型未加载 → 已安装·未启动 / 底部当前引擎暂不可用', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'not_loaded' }));
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: mock.baseUrl });
    expect(av.connectionStatus).toBe('connected');
    expect(av.responseStatus).toBe('ok');
    expect(av.modelStatus).toBe('not_loaded');
    expect(av.failureCode).toBe('model-not-loaded');
    expect(av.ready).toBe(false);
    const sb = makeSandbox({ state: { voiceEngine: makeEngineState({}) } });
    expect(sb._veAvailabilityView(av, false).title).toBe('已安装 · 未启动');
    expect(sb._veBottomStatusLine(av)).toBe('当前引擎暂不可用');
  });

  test('场景12：本机真实 XTTS 服务（127.0.0.1:5002）可用时正确识别（未运行则跳过真实断言）', async () => {
    const realUp = await isPortOpen(5002);
    if (!realUp) {
      console.warn('[真实 XTTS] 127.0.0.1:5002 未监听，跳过真实服务断言（不将 Mock 冒充真实验证）');
      return;
    }
    // 不传 baseUrl：验证默认地址修复生效
    const av = await ve.detectLocalAvailability('xtts-v2', {});
    expect(av.baseUrl).toBe('http://127.0.0.1:5002');
    expect(av.engineId).toBe('xtts-v2');
    expect(av.connectionStatus).toBe('connected');
    expect(av.responseStatus).toBe('ok');
    expect(av.ready).toBe(true);
    expect(av.failureCode).toBeNull();
    expect(['unknown', 'loaded']).toContain(av.modelStatus);
    const sb = makeSandbox({ state: { voiceEngine: makeEngineState({}) } });
    const view = sb._veAvailabilityView(av, false);
    expect(view.title).toBe('服务运行中');
    expect(view.cls).toBe('ok');
    expect(view.title).not.toMatch(/未检测到安装|未启动|无法确认/);
    expect(sb._veBottomStatusLine(av)).toBe('已连接');
    if (av.modelStatus === 'unknown') {
      expect(av.modelStatusText).toBe('无法确认模型安装/加载状态');
    }
    // 显式空字符串仍视为未配置（区分用户清空地址）
    const empty = await ve.detectLocalAvailability('xtts-v2', { baseUrl: '' });
    expect(empty.connectionStatus).toBe('not_configured');
    expect(empty.failureCode).toBe('no-baseUrl');
  });
});

// =========================================================================
// 5. 在线服务检测（旧独立在线 TTS 已移除；保留通用框架，不调用在线 API）
// =========================================================================
describe('在线服务检测（不调用在线 API）', () => {
  function apiWithLocalOnly(calls) {
    return {
      voiceEngineDetectLocalAll: async () => {
        calls.localDetectAll++;
        return { ok: true, results: [fakeAv({ ready: false, ok: false, connectionStatus: 'refused', responseStatus: 'no_response', modelStatus: 'unknown', modelLoaded: null, failureCode: 'service-not-started', failureReason: '本地服务未启动' })] };
      },
      // 若被调用则说明有越权请求；在线检测不应调用旧凭据/配置 IPC 或在线探测
      voiceEngineProbe: async () => { calls.probe++; throw new Error('不应调用在线探测'); },
      voiceEngineTestGenerate: async () => { calls.testGen++; throw new Error('不应调用在线生成'); }
    };
  }

  test('场景13：当前无在线引擎 → 检测不调用在线探测/旧凭据 IPC，不伪造可用', async () => {
    const calls = { localDetectAll: 0, probe: 0, testGen: 0 };
    const veSt = makeEngineState({});
    const sb = makeSandbox({
      state: { voiceEngine: veSt },
      api: apiWithLocalOnly(calls),
      setup: (s) => { s.fetch = () => { throw new Error('在线检测不应发出网络请求'); }; }
    });
    await sb.voiceEngineStartAvailabilityDetection();
    expect(calls.localDetectAll).toBe(1);
    expect(calls.probe).toBe(0);
    expect(calls.testGen).toBe(0);
    expect(veSt.onlineDetect).toEqual({});
    expect(veSt.onlineDetectedAt).toBeGreaterThan(0);
    expect(veSt.modeDetect.local.status).toBe('unavailable');
    expect(veSt.modeDetect.online.status).toBe('unavailable');
    expect(veSt.modeDetect.online.selectable).toBe(false);
    expect(veSt.modeDetect.online.reason).toMatch(/当前版本未提供可用的在线语音服务/);
    expect(idxHtml).not.toMatch(/secretsOnlineTtsKey|onlineTtsConfig|gpt-4o-mini-tts/);
  });

  test('场景13b：通用在线检测入口只返回 adapter-unavailable；不读旧 Key/Voice ID 配置', async () => {
    const oldCalls = { key: 0, cfg: 0 };
    const veSt = makeEngineState({
      enginesCache: makeEngineState({}).enginesCache.concat([
        { id: 'online-stub', label: '在线语音服务（未接入适配器）', kind: 'ONLINE_SERVICE', implemented: true }
      ]),
      onlineDetectedAt: Date.now()
    });
    const sb = makeSandbox({
      state: { voiceEngine: veSt },
      api: {
        secretsOnlineTtsKey: async () => { oldCalls.key++; return { ok: true, hasKey: true }; },
        onlineTtsConfig: async () => { oldCalls.cfg++; return { ok: true, baseUrl: 'https://example.invalid', voiceId: '' }; }
      }
    });
    const od = await sb.voiceEngineDetectOnlineEngine('online-stub');
    expect(od.available).toBe(false);
    expect(od.code).toBe('adapter-unavailable');
    expect(od.reason).toMatch(/未接入可用的在线语音适配器/);
    expect(od.verified).toBe(false);
    expect(oldCalls.key).toBe(0);
    expect(oldCalls.cfg).toBe(0);
    expect(veSt.modeDetect.online.status).toBe('unavailable');
    expect(veSt.modeDetect.online.selectable).toBe(false);
  });

  test('场景13c：旧在线配置 IPC 抛错也不影响检测；不伪造可用', async () => {
    const veSt = makeEngineState({
      enginesCache: makeEngineState({}).enginesCache.concat([
        { id: 'online-stub', label: '在线语音服务（未接入适配器）', kind: 'ONLINE_SERVICE', implemented: true }
      ])
    });
    let oldCalls = 0;
    const sb = makeSandbox({
      state: { voiceEngine: veSt },
      api: {
        voiceEngineDetectLocalAll: async () => ({ ok: true, results: [] }),
        secretsOnlineTtsKey: async () => { oldCalls++; throw new Error('旧凭据 IPC 不应被调用'); },
        onlineTtsConfig: async () => { oldCalls++; throw new Error('旧配置 IPC 不应被调用'); }
      }
    });
    await sb.voiceEngineStartAvailabilityDetection();
    expect(oldCalls).toBe(0);
    expect(veSt.onlineDetect['online-stub'].available).toBe(false);
    expect(veSt.onlineDetect['online-stub'].code).toBe('adapter-unavailable');
    expect(veSt.modeDetect.online.status).toBe('unavailable');
    expect(veSt.modeDetect.online.selectable).toBe(false);
  });
});

// =========================================================================
// 6. 右键单段配音与生成前最终校验
// =========================================================================
describe('右键单段统一检测与生成前最终校验', () => {
  test('场景14：右键单段配音走统一预检并正常生成；服务停止后阻止生成不静默切换', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'loaded' }));
    const state = {
      voiceEngine: makeEngineState({
        kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
        local: { baseUrl: mock.baseUrl, perEngine: { 'xtts-v2': mock.baseUrl } },
        lastTestAudioBase64: 'FALLBACK_AUDIO', lastTestMime: 'audio/wav'
      }),
      voiceProfile: { id: 'p1' }, voiceCurrentVersionId: 'v1',
      subtitleData: { segments: [], rows: [] }
    };
    const testGen = vi.fn(() => Promise.resolve({ ok: true, audioBase64: 'OUT_AUDIO', mime: 'audio/wav', durationSec: 1 }));
    const sb = makeSandbox({
      state,
      api: {
        voiceEngineDetectLocal: (p) => ve.detectLocalAvailability(p.engineId, p.config),
        voiceEngineTestGenerate: testGen,
        voiceReadAudioBuffer: () => Promise.resolve({ ok: true, b64: 'PROFILE_AUDIO', mime: 'audio/wav' })
      }
    });
    sb._voiceShowBlockedReason = vi.fn();
    const row = { id: 'r1', text: '你好，单段配音测试' };
    sb._capGenerateVoiceForRow(row);
    const ok = await waitFor(() => row.audioB64 === 'OUT_AUDIO');
    expect(ok).toBe(true);
    expect(testGen).toHaveBeenCalledTimes(1);
    expect(testGen.mock.calls[0][0].engineId).toBe('xtts-v2');
    expect(testGen.mock.calls[0][0].config.baseUrl).toBe(mock.baseUrl);
    expect(sb._voiceShowBlockedReason).not.toHaveBeenCalled();

    await mock.close();
    const row2 = { id: 'r2', text: '服务停止后应阻断' };
    sb._capGenerateVoiceForRow(row2);
    const blocked = await waitFor(() => sb._voiceShowBlockedReason.mock.calls.length > 0);
    expect(blocked).toBe(true);
    expect(testGen).toHaveBeenCalledTimes(1);
    expect(row2.audioB64).toBeUndefined();
    expect(state.voiceEngine.engineId).toBe('xtts-v2');
  });

  test('场景15：生成前最终校验实时复检；默认地址回退生效（未手填地址也能命中默认服务）', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'loaded' }));
    const state = {
      voiceEngine: makeEngineState({
        kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
        local: { baseUrl: '', perEngine: {} }
      })
    };
    // 把引擎默认地址指向本次 Mock，模拟用户未手填地址
    state.voiceEngine.enginesCache[0].defaults = { baseUrl: mock.baseUrl };
    const sb = makeSandbox({
      state,
      api: { voiceEngineDetectLocal: (p) => ve.detectLocalAvailability(p.engineId, p.config) }
    });
    const pf1 = await sb._voicePreflightForGeneration();
    expect(pf1.ok).toBe(true);
    expect(pf1.isOnline).toBe(false);
    expect(pf1.config.baseUrl).toBe(mock.baseUrl);
    expect(pf1.availability.modelStatus).toBe('loaded');
    expect(state.voiceEngine.local.baseUrl).toBe(mock.baseUrl);

    await mock.close();
    const pf2 = await sb._voicePreflightForGeneration();
    expect(pf2.ok).toBe(false);
    expect(pf2.code).toBe('service-not-started');
    expect(state.voiceEngine.engineId).toBe('xtts-v2');
  });
});
