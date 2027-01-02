// 本地 AI 语音可用性检测（v1.22 ROKIT-LOCAL-TTS-AVAILABILITY-DETECTION-001）
//
// 重要：本文件所有“真实服务”均为本机 Node http.createServer 启动的测试替身（Mock）；
//   - 不启动真实 XTTS-v2 / Coqui / 其他本地模型服务
//   - 不发起任何真实在线语音 API 请求，不读取任何真实密钥
//   - 不伪造模型加载状态：modelStatus=loaded 只来自 Mock 响应里显式给出的信号，
//     无信号时必须为 unknown（「无法确认模型安装/加载状态」）
//
// 覆盖 12 个要求场景：
//   1. 服务正常且模型已加载
//   2. 服务未启动（端口无监听）
//   3. 地址错误 / 未配置
//   4. 连接超时
//   5. 服务响应但模型未加载
//   6. 接口不支持查询模型状态 → unknown（不伪造 loaded）
//   7. 首次可用随后关闭 → 再次检测发现不可用
//   8. 选择引擎后状态变化（重新实时检测）
//   9. 生成前不可用 → 阻止生成、不静默切换
//  10. 右键单段配音（_capGenerateVoiceForRow）走统一预检
//  11. 本地不可用但在线可用（在线不受本地检测失败影响）
//  12. 多本地引擎分别检测、状态互不污染
// 另含：IPC 接线静态检查、统一入口静态检查、可用性视图文案检查。

'use strict';

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ve = require('../electron/voice-engine');

const idxHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const mainJs = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
const preloadJs = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');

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
          server.close(() => setTimeout(res, 80));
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
afterEach(async () => {
  const list = openServers;
  openServers = [];
  for (const s of list) { try { await s.close(); } catch (_e) {} }
});

// 可切换模式的 XTTS-v2 Mock 服务（仅用于测试替身）
function xttsMockHandler(deps) {
  return function (req, res) {
    if (req.url === '/locales') {
      if (deps.mode === 'loaded') return writeJson(res, 200, { modelLoaded: true, model: 'xtts-v2' });
      if (deps.mode === 'not_loaded') return writeJson(res, 200, { modelStatus: 'loading' });
      if (deps.mode === 'unknown') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('en\nzh\nde'); }
    }
    if (req.url === '/api/tts') { res.writeHead(405, { 'Content-Type': 'text/plain' }); return res.end('Method Not Allowed'); }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  };
}

// ===== 主进程侧：detectLocalAvailability with Mock 服务 =====
describe('主进程统一检测 detectLocalAvailability（Mock 本地服务替身）', () => {
  test('场景1：服务正常且模型已加载 → ready + modelStatus=loaded', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'loaded' }));
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: mock.baseUrl });
    expect(av.engineId).toBe('xtts-v2');
    expect(av.engineLabel).toBe('XTTS-v2（Coqui）');
    expect(av.engineImplemented).toBe(true);
    expect(av.baseUrl).toBe(mock.baseUrl);
    expect(av.connectionStatus).toBe('connected');
    expect(av.responseStatus).toBe('ok');
    expect(av.modelStatus).toBe('loaded');
    expect(av.modelLoaded).toBe(true);
    expect(av.modelStatusText).toBe('模型已加载可用');
    expect(av.ready).toBe(true);
    expect(av.failureCode).toBeNull();
    expect(typeof av.checkedAt).toBe('string');
    expect(Number.isNaN(Date.parse(av.checkedAt))).toBe(false);
  });

  test('场景2：服务未启动（端口无监听）→ service-not-started，不伪造模型状态', async () => {
    const port = await getClosedPort();
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: 'http://127.0.0.1:' + port });
    expect(av.connectionStatus).toBe('refused');
    expect(av.responseStatus).toBe('no_response');
    expect(av.modelStatus).toBe('unknown');
    expect(av.modelLoaded).toBeNull();
    expect(av.modelStatusText).toBe('无法确认模型安装/加载状态');
    expect(av.failureCode).toBe('service-not-started');
    expect(av.ready).toBe(false);
    expect(av.actionableHint).toMatch(/自行启动|不会自动安装模型或部署本地服务/);
  });

  test('场景3：地址错误 / 未配置 → no-baseUrl / connection-failed / unknown-service', async () => {
    const r1 = await ve.detectLocalAvailability('xtts-v2', { baseUrl: '' });
    expect(r1.connectionStatus).toBe('not_configured');
    expect(r1.failureCode).toBe('no-baseUrl');
    expect(r1.ready).toBe(false);
    expect(r1.modelStatus).toBe('unknown');

    const r2 = await ve.detectLocalAvailability('xtts-v2', { baseUrl: 'not-a-valid-url' });
    expect(r2.connectionStatus).toBe('connection_failed');
    expect(r2.failureCode).toBe('connection-failed');
    expect(r2.ready).toBe(false);
    expect(r2.modelStatus).toBe('unknown');

    const notXtts = await startMockServer((req, res) => {
      if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>other service</html>'); }
      res.writeHead(404); res.end('not found');
    });
    const r3 = await ve.detectLocalAvailability('xtts-v2', { baseUrl: notXtts.baseUrl });
    expect(r3.connectionStatus).toBe('connected');
    expect(r3.responseStatus).toBe('unknown_service');
    expect(r3.failureCode).toBe('unknown-service');
    expect(r3.ready).toBe(false);
    expect(r3.modelStatus).toBe('unknown');
  });

  test('场景4：连接超时（config.timeoutMs 生效）→ connection-timeout', async () => {
    const hang = await startMockServer(() => { /* 接受连接但永不响应 */ });
    const t0 = Date.now();
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: hang.baseUrl, timeoutMs: 150 });
    const elapsed = Date.now() - t0;
    expect(av.connectionStatus).toBe('timeout');
    expect(av.responseStatus).toBe('no_response');
    expect(av.failureCode).toBe('connection-timeout');
    expect(av.ready).toBe(false);
    expect(av.modelStatus).toBe('unknown');
    expect(elapsed).toBeLessThan(3000);
  });

  test('场景5：服务响应但模型未加载 → model-not-loaded，阻止就绪', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'not_loaded' }));
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: mock.baseUrl });
    expect(av.connectionStatus).toBe('connected');
    expect(av.responseStatus).toBe('ok');
    expect(av.modelStatus).toBe('not_loaded');
    expect(av.modelLoaded).toBe(false);
    expect(av.modelStatusText).toMatch(/模型未加载|未就绪/);
    expect(av.failureCode).toBe('model-not-loaded');
    expect(av.ready).toBe(false);
  });

  test('场景6：接口不支持查询模型状态 → modelStatus=unknown（绝不伪造 loaded），保留可用但提示无法确认', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'unknown' }));
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: mock.baseUrl });
    expect(av.connectionStatus).toBe('connected');
    expect(av.responseStatus).toBe('ok');
    expect(av.modelStatus).toBe('unknown');
    expect(av.modelLoaded).toBeNull();
    expect(av.modelStatusText).toBe('无法确认模型安装/加载状态');
    expect(av.actionableHint).toMatch(/无法确认模型安装\/加载状态/);
    expect(av.ready).toBe(true);
    expect(av.failureCode).toBeNull();
  });

  test('模型状态只来自显式响应信号：响应头 x-model-status 可识别；无信号不推断', async () => {
    const hdr = await startMockServer((req, res) => {
      if (req.url === '/locales') return writeJson(res, 200, { ok: true }, { 'x-model-status': 'not-loaded' });
      if (req.url === '/api/tts') { res.writeHead(405); return res.end(''); }
      res.writeHead(404); res.end('');
    });
    const av = await ve.detectLocalAvailability('xtts-v2', { baseUrl: hdr.baseUrl });
    expect(av.modelStatus).toBe('not_loaded');
    expect(av.modelLoaded).toBe(false);
    expect(av.failureCode).toBe('model-not-loaded');
    expect(av.ready).toBe(false);
  });

  test('场景7：首次可用随后关闭 → 再次检测立刻反映 service-not-started', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'loaded' }));
    const first = await ve.detectLocalAvailability('xtts-v2', { baseUrl: mock.baseUrl });
    expect(first.ready).toBe(true);
    expect(first.modelStatus).toBe('loaded');
    await mock.close();
    const second = await ve.detectLocalAvailability('xtts-v2', { baseUrl: mock.baseUrl });
    expect(second.ready).toBe(false);
    expect(second.connectionStatus).toBe('refused');
    expect(second.failureCode).toBe('service-not-started');
    expect(second.modelStatus).toBe('unknown');
  });

  test('场景12（主进程侧）：多本地引擎分别检测、互不污染（xtts-v2 loaded / f5-tts 未实现占位）', async () => {
    const xtts = await startMockServer(xttsMockHandler({ mode: 'loaded' }));
    const f5 = await startMockServer((req, res) => {
      if (req.url === '/info') return writeJson(res, 200, { modelLoaded: true });
      res.writeHead(404); res.end('');
    });
    const a1 = await ve.detectLocalAvailability('f5-tts', { baseUrl: f5.baseUrl });
    const a2 = await ve.detectLocalAvailability('xtts-v2', { baseUrl: xtts.baseUrl });
    expect(a1.engineId).toBe('f5-tts');
    expect(a1.connectionStatus).toBe('connected');
    expect(a1.failureCode).toBe('engine-not-implemented');
    expect(a1.ready).toBe(false);
    expect(a2.engineId).toBe('xtts-v2');
    expect(a2.ready).toBe(true);
    expect(a2.modelStatus).toBe('loaded');
    expect(a2.failureCode).toBeNull();
    const a3 = await ve.detectLocalAvailability('xtts-v2', { baseUrl: xtts.baseUrl });
    const a4 = await ve.detectLocalAvailability('f5-tts', { baseUrl: f5.baseUrl });
    expect(a3.ready).toBe(true);
    expect(a4.failureCode).toBe('engine-not-implemented');
  });

  test('已移除的旧在线引擎不在目录中；detectLocalAvailability 明确拒绝', async () => {
    const r = await ve.detectLocalAvailability('openai-tts', { baseUrl: 'http://127.0.0.1:1' });
    expect(r.failureCode).toBe('unknown-engine');
    expect(r.ready).toBe(false);
  });
});

// ===== 渲染层：抽取函数到 vm 沙箱 =====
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
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i++; i++;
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
  '_voicePreflightForGeneration', '_voiceGoEngineStepAndMaybeDetect', '_voiceShowBlockedReason',
  'resolveRefAudio', '_capGenerateVoiceForRow', '_nextBlockedReason'
];
const WIN_FN_NAMES = [
  'voiceEngineDetectAllLocal', 'voiceEngineDetectOnlineEngine', 'voiceEngineDetectAllOnline',
  'voiceEngineStartAvailabilityDetection', 'voiceEngineRedetectAll', 'voiceEnginePickEngine'
];

function makeRendererSandbox(opts) {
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
    renderVoiceEngineStep: () => {},
    renderRail: () => {},
    renderFlow: () => {},
    _capPersist: () => {},
    _capRender: () => {},
    _capGenerating: {}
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
  if (opts.setup) opts.setup(sb);
  return sb;
}
function makeEngineState(baseUrl, extra) {
  return Object.assign({
    kind: 'LOCAL_MODEL',
    engineId: 'xtts-v2',
    enginesCache: [
      { id: 'xtts-v2', label: 'XTTS-v2（Coqui）', kind: 'LOCAL_MODEL', implemented: true, defaults: { baseUrl: 'http://127.0.0.1:5002' } },
      { id: 'f5-tts', label: 'F5-TTS', kind: 'LOCAL_MODEL', implemented: false, defaults: { baseUrl: 'http://127.0.0.1:7860' } }
    ],
    local: { baseUrl: baseUrl, perEngine: {} },
    online: { providerId: '', apiKeyPresent: false, cfg: null },
    reachable: false,
    probing: false,
    tested: false,
    testError: '',
    capabilities: {},
    localDetect: {},
    perEngineState: {},
    localAvailability: null,
    autoDetectDone: false,
    autoDetecting: false
  }, extra || {});
}
function apiWithRealDetect(extra) {
  return Object.assign({
    voiceEngineDetectLocal: (payload) => ve.detectLocalAvailability(payload.engineId, payload.config)
  }, extra || {});
}
async function waitFor(cond, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < (timeoutMs || 2000)) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}

// ===== 渲染层：可用性视图文案与下一步阻断 =====
describe('渲染层可用性视图（统一字段，不伪造状态）', () => {
  test('已加载 / 未加载 / 无法确认 / 未启动 / 未配置 / 暂不支持 用户可读文案区分清楚', () => {
    const sb = makeRendererSandbox({});
    const view = (av) => sb._veAvailabilityView(av, false);
    const loaded = view({ ready: true, connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'loaded' });
    expect(loaded.title).toBe('已安装 · 运行中');

    const unknown = view({ ready: true, connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'unknown' });
    expect(unknown.title).toBe('无法确认');
    expect(unknown.sub).toMatch(/无法确认模型安装\/加载状态/);

    const notLoaded = view({ ready: false, connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'not_loaded', failureCode: 'model-not-loaded', failureReason: '服务可连接，但模型未加载或未就绪' });
    expect(notLoaded.title).toBe('已安装 · 未启动');
    expect(notLoaded.cls).toBe('bad');

    const refused = view({ ready: false, connectionStatus: 'refused', responseStatus: 'no_response', modelStatus: 'unknown', failureCode: 'service-not-started', failureReason: '本地服务未启动（端口无进程监听）' });
    expect(refused.title).toBe('服务未启动');
    expect(refused.cls).toBe('warn');
    expect(refused.sub).toMatch(/服务尚未启动/);

    const refusedInstalled = view({ ready: false, connectionStatus: 'refused', responseStatus: 'no_response', modelStatus: 'unknown', installStatus: 'installed', failureCode: 'service-not-started' });
    expect(refusedInstalled.title).toBe('服务未启动');
    expect(refusedInstalled.cls).toBe('warn');

    const notInstalled = view({ ready: false, connectionStatus: 'not_configured', responseStatus: 'no_response', modelStatus: 'unknown', failureCode: 'not-installed' });
    expect(notInstalled.title).toBe('尚未安装');

    const notCfg = view({ ready: false, connectionStatus: 'not_configured', responseStatus: 'no_response', modelStatus: 'unknown', failureCode: 'no-baseUrl' });
    expect(notCfg.title).toBe('尚未配置');

    const unknownSvc = view({ ready: false, connectionStatus: 'connected', responseStatus: 'unknown_service', modelStatus: 'unknown', failureCode: 'unknown-service' });
    expect(unknownSvc.title).toBe('无法确认');

    const notImpl = view({ ready: false, failureCode: 'engine-not-implemented', failureReason: 'F5-TTS 适配器尚未实现（目录占位）' });
    expect(notImpl.title).toBe('暂不支持');
  });

  test('本地不可用时 _nextBlockedReason 明确阻断并引导重新检测/返回引擎选择', () => {
    const sb = makeRendererSandbox({});
    const veSt = {
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      enginesCache: [{ id: 'xtts-v2', implemented: true }],
      localAvailability: {
        ready: false, engineId: 'xtts-v2', failureCode: 'service-not-started',
        failureReason: '本地服务未启动（端口无进程监听）', actionableHint: '请自行启动服务后重新检测'
      }
    };
    sb.ve = veSt;
    const reason = sb._nextBlockedReason();
    expect(reason).toMatch(/本地引擎不可用/);
    expect(reason).toMatch(/本地服务未启动/);
    expect(reason).toMatch(/重新检测/);
    expect(reason).toMatch(/返回引擎选择/);
  });
});

// ===== 渲染层：生成前统一预检（接入真实 detectLocalAvailability + Mock 服务） =====
describe('生成前统一预检 _voicePreflightForGeneration', () => {
  test('场景9：首次可用，随后模型变为未加载 → 阻止生成且不静默切换引擎', async () => {
    const deps = { mode: 'loaded' };
    const mock = await startMockServer(xttsMockHandler(deps));
    const state = { voiceEngine: makeEngineState(mock.baseUrl) };
    const sb = makeRendererSandbox({ state, api: apiWithRealDetect() });

    const pf1 = await sb._voicePreflightForGeneration();
    expect(pf1.ok).toBe(true);
    expect(pf1.isOnline).toBe(false);
    expect(pf1.engineId).toBe('xtts-v2');
    expect(pf1.config.baseUrl).toBe(mock.baseUrl);
    expect(pf1.availability.modelStatus).toBe('loaded');
    expect(pf1.availability.ready).toBe(true);
    expect(state.voiceEngine.localAvailability.modelStatus).toBe('loaded');

    deps.mode = 'not_loaded';
    const pf2 = await sb._voicePreflightForGeneration();
    expect(pf2.ok).toBe(false);
    expect(pf2.code).toBe('model-not-loaded');
    expect(pf2.reason).toMatch(/模型未加载|未就绪/);
    expect(pf2.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.localAvailability.ready).toBe(false);
    expect(state.voiceEngine.localAvailability.failureCode).toBe('model-not-loaded');
    expect(state.voiceEngine.tested).toBe(false);
  });

  test('场景7/9：首次可用随后服务关闭 → 生成前预检返回 service-not-started', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'loaded' }));
    const state = { voiceEngine: makeEngineState(mock.baseUrl) };
    const sb = makeRendererSandbox({ state, api: apiWithRealDetect() });
    const pf1 = await sb._voicePreflightForGeneration();
    expect(pf1.ok).toBe(true);
    await mock.close();
    const pf2 = await sb._voicePreflightForGeneration();
    expect(pf2.ok).toBe(false);
    expect(pf2.code).toBe('service-not-started');
    expect(pf2.reason).toMatch(/未启动/);
    expect(pf2.hint).toMatch(/启动|重新检测/);
  });

  test('未选择引擎 / 未配置地址 → 明确失败，不默认回退 xtts-v2', async () => {
    const sbNo = makeRendererSandbox({ state: { voiceEngine: makeEngineState('', { engineId: '' }) }, api: apiWithRealDetect() });
    const rNo = await sbNo._voicePreflightForGeneration();
    expect(rNo.ok).toBe(false);
    expect(rNo.code).toBe('no-engine');

    const emptyVe = makeEngineState('');
    emptyVe.enginesCache[0].defaults = { baseUrl: '' };
    const sbEmpty = makeRendererSandbox({ state: { voiceEngine: emptyVe }, api: apiWithRealDetect() });
    const rEmpty = await sbEmpty._voicePreflightForGeneration();
    expect(rEmpty.ok).toBe(false);
    expect(rEmpty.code).toBe('no-baseUrl');
  });

  test('适配器未实现（目录占位）→ engine-not-implemented', async () => {
    const state = { voiceEngine: makeEngineState('http://127.0.0.1:7860', { engineId: 'f5-tts' }) };
    const sb = makeRendererSandbox({ state, api: apiWithRealDetect() });
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.code).toBe('engine-not-implemented');
  });

  test('阻止弹窗提供「重新检测 / 返回引擎选择」，不自动切换供应商', async () => {
    let captured = null;
    const calls = { detect: 0 };
    const state = { voiceEngine: makeEngineState('http://127.0.0.1:1'), step: 14 };
    const sb = makeRendererSandbox({
      state,
      api: apiWithRealDetect(),
      confirmModal: (opts) => { captured = opts; return Promise.resolve(false); },
      setup: (s) => { s.voiceEngineDetect = () => { calls.detect++; }; }
    });
    sb._voiceShowBlockedReason({ ok: false, engineId: 'xtts-v2', isOnline: false, reason: '本地服务未启动（端口无进程监听）', hint: '请启动服务' });
    expect(captured).toBeTruthy();
    expect(captured.title).toBe('无法开始配音');
    expect(captured.okLabel).toBe('重新检测');
    expect(captured.cancelLabel).toBe('返回引擎选择');
    expect(captured.detail).toMatch(/不会自动切换到其它引擎/);
    await waitFor(() => state.step === 13);
    expect(state.step).toBe(13);
    expect(state.voiceEngine.engineId).toBe('xtts-v2');
    expect(calls.detect).toBe(0);
  });
});

// ===== 渲染层：场景8 选择引擎后状态变化 =====
describe('选择引擎后立即重新实时检测（状态变化）', () => {
  test('voiceEnginePickEngine 选择本地引擎 → 清空旧可用性并立即检测；结果回写后状态更新', () => {
    const state = {
      voiceEngine: makeEngineState('http://old:5002', {
        local: { baseUrl: 'http://old:5002', perEngine: { 'xtts-v2': 'http://127.0.0.1:5999' } },
        localAvailability: { ready: true, engineId: 'xtts-v2', modelStatus: 'loaded', connectionStatus: 'connected', responseStatus: 'ok', baseUrl: 'http://old:5002' },
        tested: true,
        autoDetectDone: true
      })
    };
    const detectCalls = [];
    const toasts = [];
    const sb = makeRendererSandbox({
      state,
      toast: (msg, isErr) => { toasts.push({ msg, isErr }); },
      setup: (s) => {
        s.voiceEngineDetect = () => { detectCalls.push({ engineId: state.voiceEngine.engineId, baseUrl: state.voiceEngine.local.baseUrl }); };
      }
    });
    sb.voiceEnginePickEngine('xtts-v2');
    expect(state.voiceEngine.localAvailability).toBeNull();
    expect(state.voiceEngine.tested).toBe(false);
    expect(state.voiceEngine.local.baseUrl).toBe('http://127.0.0.1:5999');
    expect(state.voiceEngine.autoDetectDone).toBe(true);
    expect(detectCalls.length).toBe(1);
    expect(detectCalls[0]).toEqual({ engineId: 'xtts-v2', baseUrl: 'http://127.0.0.1:5999' });

    sb._veApplyAvailability({
      ok: false, engineId: 'xtts-v2', engineLabel: 'XTTS-v2（Coqui）', engineImplemented: true,
      baseUrl: 'http://127.0.0.1:5999', connectionStatus: 'refused', responseStatus: 'no_response',
      modelStatus: 'unknown', modelStatusText: '无法确认模型安装/加载状态', modelLoaded: null,
      capabilities: {}, checkedAt: new Date().toISOString(), failureCode: 'service-not-started',
      failureReason: '本地服务未启动（端口无进程监听）', actionableHint: '请自行启动服务后重新检测', ready: false
    });
    expect(state.voiceEngine.localAvailability.failureCode).toBe('service-not-started');
    expect(state.voiceEngine.reachable).toBe(false);
    expect(state.voiceEngine.localDetect['xtts-v2'].ready).toBe(false);

    // v1.24：未实现引擎（F5-TTS）禁选，点击被拒绝且状态不变，不会触发新的检测
    const rejected = sb.voiceEnginePickEngine('f5-tts');
    expect(rejected).toBe(false);
    expect(state.voiceEngine.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.local.baseUrl).toBe('http://127.0.0.1:5999');
    expect(detectCalls.length).toBe(1);
    expect(toasts.length).toBe(1);
    expect(toasts[0].isErr).toBe(true);
    expect(toasts[0].msg).toMatch(/暂不可用：暂不支持/);
    expect(state.voiceEngine.localDetect['xtts-v2'].failureCode).toBe('service-not-started');
  });
});

// ===== 渲染层：场景10 右键单段配音 + 参考音频共享 =====
describe('右键单段配音 _capGenerateVoiceForRow（统一预检与共享参考音频）', () => {
  test('本地可用：先实时预检再生成；优先使用声音档案录音作为参考音频', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'loaded' }));
    const state = {
      voiceEngine: makeEngineState(mock.baseUrl, { lastTestAudioBase64: 'FALLBACK_AUDIO', lastTestMime: 'audio/wav' }),
      voiceProfile: { id: 'p1' },
      voiceCurrentVersionId: 'v1',
      subtitleData: { segments: [], rows: [] }
    };
    const testGen = vi.fn(() => Promise.resolve({ ok: true, audioBase64: 'OUT_AUDIO', mime: 'audio/wav', durationSec: 1 }));
    const readBuf = vi.fn(() => Promise.resolve({ ok: true, b64: 'PROFILE_AUDIO', mime: 'audio/wav' }));
    const sb = makeRendererSandbox({
      state,
      api: apiWithRealDetect({ voiceEngineTestGenerate: testGen, voiceReadAudioBuffer: readBuf })
    });
    sb._voiceShowBlockedReason = vi.fn();
    const row = { id: 'r1', text: '你好，单段配音测试' };
    sb._capGenerateVoiceForRow(row);
    const ok = await waitFor(() => testGen.mock.calls.length > 0);
    expect(ok).toBe(true);
    await waitFor(() => row.audioB64 === 'OUT_AUDIO');
    expect(testGen).toHaveBeenCalledTimes(1);
    const arg = testGen.mock.calls[0][0];
    expect(arg.engineId).toBe('xtts-v2');
    expect(arg.config.baseUrl).toBe(mock.baseUrl);
    expect(arg.payload.text).toBe('你好，单段配音测试');
    expect(arg.payload.refBase64).toBe('PROFILE_AUDIO');
    expect(readBuf).toHaveBeenCalled();
    expect(row.audioB64).toBe('OUT_AUDIO');
    expect(sb._capGenerating['r1']).toBeUndefined();
    expect(sb._voiceShowBlockedReason).not.toHaveBeenCalled();
  });

  test('本地不可用（服务关闭）：阻止生成、不调用 TTS、不静默切换引擎', async () => {
    const mock = await startMockServer(xttsMockHandler({ mode: 'loaded' }));
    await mock.close();
    const state = {
      voiceEngine: makeEngineState(mock.baseUrl, { lastTestAudioBase64: 'FALLBACK_AUDIO' }),
      subtitleData: { segments: [], rows: [] }
    };
    const testGen = vi.fn(() => Promise.resolve({ ok: true, audioBase64: 'OUT_AUDIO', mime: 'audio/wav', durationSec: 1 }));
    const toastSpy = vi.fn();
    const sb = makeRendererSandbox({
      state,
      api: apiWithRealDetect({ voiceEngineTestGenerate: testGen }),
      toast: toastSpy
    });
    sb._voiceShowBlockedReason = vi.fn();
    const row = { id: 'r2', text: '不可用时应阻止' };
    sb._capGenerateVoiceForRow(row);
    const blocked = await waitFor(() => sb._voiceShowBlockedReason.mock.calls.length > 0);
    expect(blocked).toBe(true);
    expect(testGen).not.toHaveBeenCalled();
    expect(row.audioB64).toBeUndefined();
    expect(sb._capGenerating['r2']).toBeUndefined();
    expect(state.voiceEngine.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.localAvailability.ready).toBe(false);
    expect(state.voiceEngine.localAvailability.failureCode).toBe('service-not-started');
    expect(toastSpy.mock.calls.some((c) => /无法开始配音/.test(String(c[0])))).toBe(true);
  });

  test('resolveRefAudio：无档案时回退 lastTestAudioBase64；都没有时以 no-reference-audio 拒绝', async () => {
    const sb1 = makeRendererSandbox({ state: { voiceEngine: { lastTestAudioBase64: 'LAST_A', lastTestMime: 'audio/wav' } } });
    const r1 = await sb1.resolveRefAudio();
    expect(r1).toEqual({ b64: 'LAST_A', mime: 'audio/wav' });

    const sb2 = makeRendererSandbox({ state: { voiceEngine: {} } });
    let errMsg = '';
    try { await sb2.resolveRefAudio(); } catch (e) { errMsg = e.message; }
    expect(errMsg).toMatch(/no-reference-audio/);
    expect(errMsg).toMatch(/请先保存一段声音档案录音/);
  });
});

// ===== 渲染层：场景11 在线无可用适配器（旧独立在线 TTS 已移除） =====
describe('在线无适配器时统一拒绝，且不触发本地检测（场景11）', () => {
  test('本地服务不可用 + 选择在线方式 → 预检返回 online-adapter-unavailable，且不调用本地检测', async () => {
    const localDetectSpy = vi.fn(() => { throw new Error('在线路径不应调用本地检测'); });
    const state = {
      voiceEngine: makeEngineState('http://127.0.0.1:1', {
        kind: 'ONLINE_SERVICE',
        engineId: 'online-stub',
        online: { providerId: 'online-stub', apiKeyPresent: true, cfg: {} },
        localAvailability: {
          ready: false, engineId: 'xtts-v2', connectionStatus: 'refused', responseStatus: 'no_response',
          modelStatus: 'unknown', failureCode: 'service-not-started', failureReason: '本地服务未启动'
        }
      })
    };
    const sb = makeRendererSandbox({ state, api: { voiceEngineDetectLocal: localDetectSpy } });
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.isOnline).toBe(true);
    expect(pf.engineId).toBe('online-stub');
    expect(pf.code).toBe('online-adapter-unavailable');
    expect(pf.reason).toMatch(/未接入可用的在线语音适配器/);
    expect(pf.config).toEqual({});
    expect(pf.availability).toBeNull();
    expect(localDetectSpy).not.toHaveBeenCalled();
  });

  test('在线单段配音：无适配器时阻止，不调用本地检测与测试生成', async () => {
    const localDetectSpy = vi.fn(() => { throw new Error('在线路径不应调用本地检测'); });
    const testGen = vi.fn(() => Promise.resolve({ ok: true, audioBase64: 'ONLINE_AUDIO', mime: 'audio/mp3', durationSec: 1 }));
    const state = {
      voiceEngine: makeEngineState('http://127.0.0.1:1', {
        kind: 'ONLINE_SERVICE',
        engineId: 'online-stub',
        online: { providerId: 'online-stub', apiKeyPresent: true, cfg: {} }
      }),
      subtitleData: { segments: [], rows: [] }
    };
    const sb = makeRendererSandbox({
      state,
      api: { voiceEngineDetectLocal: localDetectSpy, voiceEngineTestGenerate: testGen }
    });
    sb._voiceShowBlockedReason = vi.fn();
    const row = { id: 'r-online', text: '在线配音' };
    sb._capGenerateVoiceForRow(row);
    const blocked = await waitFor(() => sb._voiceShowBlockedReason.mock.calls.length > 0);
    expect(blocked).toBe(true);
    expect(sb._voiceShowBlockedReason.mock.calls[0][0].code).toBe('online-adapter-unavailable');
    expect(localDetectSpy).not.toHaveBeenCalled();
    expect(testGen).not.toHaveBeenCalled();
    expect(row.audioB64).toBeUndefined();
    expect(sb._capGenerating['r-online']).toBeUndefined();
  });

  test('即使保留旧 apiKeyPresent=false，仍统一返回 online-adapter-unavailable，不触发本地检测', async () => {
    const localDetectSpy = vi.fn();
    const state = {
      voiceEngine: makeEngineState('', {
        kind: 'ONLINE_SERVICE',
        engineId: 'online-stub',
        online: { providerId: 'online-stub', apiKeyPresent: false, cfg: null }
      })
    };
    const sb = makeRendererSandbox({ state, api: { voiceEngineDetectLocal: localDetectSpy } });
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.isOnline).toBe(true);
    expect(pf.code).toBe('online-adapter-unavailable');
    expect(localDetectSpy).not.toHaveBeenCalled();
  });

  test('旧在线配置（缺 voiceId）不再产生专属 no-voice-id 错误码，统一 online-adapter-unavailable', async () => {
    const localDetectSpy = vi.fn();
    const state = {
      voiceEngine: makeEngineState('', {
        kind: 'ONLINE_SERVICE',
        engineId: 'online-stub',
        online: { providerId: 'online-stub', apiKeyPresent: true, cfg: { voiceId: '' } }
      })
    };
    const sb = makeRendererSandbox({ state, api: { voiceEngineDetectLocal: localDetectSpy } });
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.code).toBe('online-adapter-unavailable');
    expect(pf.code).not.toBe('no-voice-id');
    expect(localDetectSpy).not.toHaveBeenCalled();
  });
});

// ===== 渲染层：场景12 多本地引擎自动检测互不污染 =====
describe('多本地引擎检测结果互不污染（场景12 渲染层）', () => {
  test('voiceEngineDetectAllLocal 只检测本地引擎，每个引擎按自身地址独立保存结果', async () => {
    const state = {
      voiceEngine: makeEngineState('', {
        local: { baseUrl: '', perEngine: { 'xtts-v2': 'http://127.0.0.1:5002' } }
      })
    };
    const detectAllSpy = vi.fn(async (payload) => {
      return {
        ok: true,
        results: [
          {
            ok: true, engineId: 'xtts-v2', engineLabel: 'XTTS-v2（Coqui）', engineImplemented: true,
            baseUrl: payload.configs['xtts-v2'].baseUrl, connectionStatus: 'connected', responseStatus: 'ok',
            modelStatus: 'loaded', modelStatusText: '模型已加载可用', modelLoaded: true,
            capabilities: { referenceAudio: 'yes' }, checkedAt: new Date().toISOString(),
            failureCode: null, failureReason: '', actionableHint: '', ready: true
          },
          {
            ok: false, engineId: 'f5-tts', engineLabel: 'F5-TTS', engineImplemented: false,
            baseUrl: payload.configs['f5-tts'].baseUrl, connectionStatus: 'not_configured', responseStatus: 'no_response',
            modelStatus: 'unknown', modelStatusText: '无法确认模型安装/加载状态', modelLoaded: null,
            capabilities: {}, checkedAt: new Date().toISOString(),
            failureCode: 'no-baseUrl', failureReason: '服务地址未配置', actionableHint: '', ready: false
          }
        ]
      };
    });
    const sb = makeRendererSandbox({
      state,
      api: { voiceEngineDetectLocalAll: detectAllSpy }
    });
    await sb.voiceEngineDetectAllLocal();
    expect(detectAllSpy).toHaveBeenCalledTimes(1);
    const sentConfigs = detectAllSpy.mock.calls[0][0].configs;
    expect(Object.keys(sentConfigs).sort()).toEqual(['f5-tts', 'xtts-v2']);
    expect(sentConfigs['xtts-v2'].baseUrl).toBe('http://127.0.0.1:5002');
    expect(sentConfigs['f5-tts'].baseUrl).toBe('http://127.0.0.1:7860');
    expect(Object.keys(sentConfigs).every((k) => k === 'xtts-v2' || k === 'f5-tts')).toBe(true);
    expect(state.voiceEngine.autoDetecting).toBe(false);
    expect(state.voiceEngine.localDetect['xtts-v2'].ready).toBe(true);
    expect(state.voiceEngine.localDetect['xtts-v2'].modelStatus).toBe('loaded');
    expect(state.voiceEngine.localDetect['f5-tts'].ready).toBe(false);
    expect(state.voiceEngine.localDetect['f5-tts'].failureCode).toBe('no-baseUrl');
    expect(state.voiceEngine.localAvailability.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.localAvailability.modelStatus).toBe('loaded');
    expect(state.voiceEngine.perEngineState['xtts-v2'].availability.ready).toBe(true);
    expect(state.voiceEngine.perEngineState['f5-tts'].availability.ready).toBe(false);
    expect(state.voiceEngine.perEngineState['f5-tts'].testError).toBe('服务地址未配置');
  });

  test('一个引擎可用、另一个不可用：切换当前引擎不会把前者的可用性套到后者', async () => {
    const state = {
      voiceEngine: makeEngineState('http://127.0.0.1:5002', {
        local: { baseUrl: 'http://127.0.0.1:5002', perEngine: { 'xtts-v2': 'http://127.0.0.1:5002', 'f5-tts': 'http://127.0.0.1:7860' } }
      })
    };
    const sb = makeRendererSandbox({ state, setup: (s) => { s.voiceEngineDetect = () => {}; } });
    sb._veApplyAvailability({
      ok: true, engineId: 'xtts-v2', engineLabel: 'XTTS-v2（Coqui）', engineImplemented: true,
      baseUrl: 'http://127.0.0.1:5002', connectionStatus: 'connected', responseStatus: 'ok',
      modelStatus: 'loaded', modelStatusText: '模型已加载可用', modelLoaded: true,
      capabilities: {}, checkedAt: new Date().toISOString(), failureCode: null, failureReason: '',
      actionableHint: '', ready: true
    });
    expect(state.voiceEngine.localAvailability.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.localAvailability.ready).toBe(true);

    // v1.24：未实现引擎禁选，当前选中引擎及可用性保持不变（不把 XTTS 的可用性套到 F5-TTS）
    expect(sb.voiceEnginePickEngine('f5-tts')).toBe(false);
    expect(state.voiceEngine.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.localAvailability.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.localAvailability.ready).toBe(true);
    sb._veApplyAvailability({
      ok: false, engineId: 'f5-tts', engineLabel: 'F5-TTS', engineImplemented: false,
      baseUrl: 'http://127.0.0.1:7860', connectionStatus: 'connected', responseStatus: 'ok',
      modelStatus: 'unknown', modelStatusText: '无法确认模型安装/加载状态', modelLoaded: null,
      capabilities: {}, checkedAt: new Date().toISOString(), failureCode: 'engine-not-implemented',
      failureReason: 'F5-TTS 适配器尚未实现（目录占位）', actionableHint: '', ready: false
    });
    // F5-TTS 检测结果只记录在它自己的 perEngine 状态里，不覆盖当前选中的 XTTS 可用性
    expect(state.voiceEngine.localAvailability.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.localAvailability.ready).toBe(true);
    expect(state.voiceEngine.localDetect['xtts-v2'].ready).toBe(true);
    expect(state.voiceEngine.localDetect['f5-tts'].ready).toBe(false);
    expect(state.voiceEngine.perEngineState['f5-tts'].availability.ready).toBe(false);
  });
});

// ===== 静态接线检查 =====
describe('统一入口与 IPC 接线（静态）', () => {
  test('主进程 IPC 与 preload 暴露统一检测接口；检测 handler 不记录配置/地址', () => {
    expect(mainJs).toMatch(/'voice-engine:detect-local'/);
    expect(mainJs).toMatch(/'voice-engine:detect-local-all'/);
    expect(preloadJs).toMatch(/voiceEngineDetectLocal\s*:/);
    expect(preloadJs).toMatch(/voiceEngineDetectLocalAll\s*:/);
    const idx = mainJs.indexOf("_ipc.handle('voice-engine:detect-local'");
    const chunk = mainJs.slice(idx, idx + 1200);
    expect(chunk).not.toMatch(/logger\.(info|warn|error|debug)[^\n]*(baseUrl|config)/);
  });

  test('批量配音（captionFinalize）与右键单段（_capGenerateVoiceForRow）都先走 _voicePreflightForGeneration', () => {
    const rowFn = extractFn('_capGenerateVoiceForRow');
    expect(rowFn).toMatch(/_voicePreflightForGeneration\(\)/);
    const rowPfIdx = rowFn.indexOf('_voicePreflightForGeneration()');
    const rowGenIdx = rowFn.indexOf('window.api.voiceEngineTestGenerate({');
    expect(rowPfIdx).toBeGreaterThan(0);
    expect(rowGenIdx).toBeGreaterThan(rowPfIdx);

    const capFinalize = extractFn('captionFinalize');
    expect(capFinalize).toMatch(/_voicePreflightForGeneration\(\)/);
    expect(capFinalize).toMatch(/function _capRunGeneration\(pf\)/);
    const capPfIdx = capFinalize.indexOf('_voicePreflightForGeneration()');
    const capRunIdx = capFinalize.indexOf('_capRunGeneration(pf)');
    expect(capPfIdx).toBeGreaterThan(0);
    expect(capRunIdx).toBeGreaterThan(capPfIdx);

    const runTest = extractWindowFn('voiceEngineRunTest');
    expect(runTest).toMatch(/_voicePreflightForGeneration\(\)/);
  });

  test('进入配音（step 13）自动检测：渲染引擎页触发一次 voiceEngineDetectAllLocal；返回字幕页重置标记', () => {
    expect(scriptSrc).toMatch(/voiceEngineDetectAllLocal\(\);/);
    expect(scriptSrc).toMatch(/autoDetectDone = false/);
    const renderStep = extractFn('renderVoiceEngineStep');
    expect(renderStep).toMatch(/autoDetectDone/);
    expect(renderStep).toMatch(/voiceEngineDetectAllLocal\(\)/);
  });

  test('不再保留技术术语标签，改为「Rokit 支持 / 暂不支持」', () => {
    expect(idxHtml).not.toMatch(/适配器已实现<\/span>/);
    expect(idxHtml).not.toMatch(/目录支持（非安装检测）/);
    expect(idxHtml).not.toMatch(/适配器尚未实现<\/span>/);
    expect(idxHtml).toMatch(/Rokit 支持/);
    expect(idxHtml).toMatch(/暂不支持/);
  });
});