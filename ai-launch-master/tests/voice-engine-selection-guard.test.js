// 配音引擎选择守卫（v1.24 ROKIT-VOICE-ENGINE-SELECTION-GUARD-003）
//
// 覆盖：
// - 在线缺 Key / 缺 Voice ID 禁选，配置完整可选
// - 本地 XTTS 已连接可选、未启动/连接失败禁选，未知模型状态仍按绿色「服务运行中」展示
// - F5-TTS / GPT-SoVITS / OpenVoice / CosyVoice 未实现禁选
// - 卡片、单选按钮、voiceEnginePickKind / voiceEnginePickEngine / voiceEngineNext / 预检多层守卫
// - 顶部方式卡片联动、在线与本地互不干扰、XTTS 原生成流程保留
// - 不读取真实 API Key，不调用真实在线 TTS API

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const idxHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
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
    if (c === '"' || c === "'" || c === '\x60') {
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
  '_veAvailabilityView', '_veBottomStatusLine', '_veEngineUnavailableReason',
  '_veOnlineConfigCheck', '_veOnlineStatusView', '_veIsRegisteredOnlineEngine', '_veOnlineStatusToDetect', '_veModeDetectInfo',
  '_veApplyAvailability', '_veNormalizeProbeToAvailability',
  '_voicePreflightForGeneration', '_nextBlockedReason', '_statusBadge',
  '_kindCard', '_engineCard'
];
const WIN_FN_NAMES = ['voiceEnginePickKind', 'voiceEnginePickEngine', 'voiceEngineNext', 'voiceEngineDetectOnlineEngine'];

function makeSandbox(state, opts) {
  opts = opts || {};
  const toasts = [];
  const sb = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    String, Number, JSON, Array, Object, Math, Date, RegExp, Error, Promise, Map, Set, Boolean, Symbol,
    parseInt, parseFloat, isNaN, isFinite,
    state,
    document: { getElementById: () => null },
    esc: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    toast: (msg, isErr) => { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    confirmModal: () => Promise.resolve(false),
    renderVoiceEngineStep: () => {},
    renderRail: () => {},
    renderFlow: () => {},
    voiceEngineEnsureEngines: () => Promise.resolve(state.voiceEngine.enginesCache || []),
    voiceEngineDetect: opts.detect || (() => {}),
    voiceEngineDetectOnlineEngine: opts.detectOnline || (() => {})
  };
  if (opts.api) sb.api = opts.api;
  sb.window = sb;
  sb.self = sb;
  sb.global = sb;
  vm.createContext(sb);
  let code = '';
  for (const n of FN_NAMES) code += '\n' + extractFn(n);
  for (const n of WIN_FN_NAMES) code += '\n' + extractWindowFn(n);
  vm.runInContext(code, sb);
  sb.ve = state.voiceEngine;
  sb._toasts = toasts;
  return sb;
}

function av(extra) {
  return Object.assign({
    ok: true, engineId: 'xtts-v2', engineLabel: 'XTTS-v2（Coqui）', engineImplemented: true,
    baseUrl: 'http://127.0.0.1:5002', connectionStatus: 'connected', responseStatus: 'ok',
    modelStatus: 'unknown', modelStatusText: '无法确认模型安装/加载状态', modelLoaded: null,
    capabilities: {}, checkedAt: new Date().toISOString(), failureCode: null, failureReason: '',
    actionableHint: '', ready: true
  }, extra || {});
}
function avRefused(extra) {
  return av(Object.assign({
    ok: false, ready: false, connectionStatus: 'refused', responseStatus: 'no_response',
    failureCode: 'service-not-started', failureReason: '本地服务未启动（端口无进程监听）'
  }, extra || {}));
}
function avTimeout(extra) {
  return av(Object.assign({
    ok: false, ready: false, connectionStatus: 'timeout', responseStatus: 'no_response',
    failureCode: 'connection-timeout', failureReason: '连接本地服务超时'
  }, extra || {}));
}

function makeState(extra) {
  const engines = [
    { id: 'xtts-v2', label: 'XTTS-v2（Coqui）', kind: 'LOCAL_MODEL', implemented: true, defaults: { baseUrl: 'http://127.0.0.1:5002' } },
    { id: 'f5-tts', label: 'F5-TTS', kind: 'LOCAL_MODEL', implemented: false, defaults: { baseUrl: 'http://127.0.0.1:7860' } },
    { id: 'gpt-sovits', label: 'GPT-SoVITS', kind: 'LOCAL_MODEL', implemented: false, defaults: { baseUrl: 'http://127.0.0.1:9874' } },
    { id: 'openvoice', label: 'OpenVoice', kind: 'LOCAL_MODEL', implemented: false, defaults: { baseUrl: 'http://127.0.0.1:8000' } },
    { id: 'cosyvoice', label: 'CosyVoice', kind: 'LOCAL_MODEL', implemented: false, defaults: { baseUrl: 'http://127.0.0.1:50000' } },
    { id: 'online-stub', label: '在线语音服务（未接入适配器）', kind: 'ONLINE_SERVICE', implemented: true, defaults: { baseUrl: 'https://online.invalid' } }
  ];
  const ve = Object.assign({
    kind: '', engineId: '', enginesCache: engines,
    local: { baseUrl: 'http://127.0.0.1:5002', perEngine: {} },
    online: { providerId: '', apiKeyPresent: false, cfg: null },
    localDetect: {}, onlineDetect: {}, perEngineState: {},
    localAvailability: null, localDetectedAt: 0, onlineDetectedAt: 0,
    reachable: false, probing: false, tested: false, skipTest: false, testError: '', capabilities: {},
    autoDetectDone: true, autoDetecting: false, localDetecting: false, onlineDetecting: false,
    modeDetect: null
  }, extra || {});
  return { voiceEngine: ve, step: 13 };
}
function engineById(ve, id) { return ve.enginesCache.filter((x) => x.id === id)[0]; }

const FORBIDDEN_UI = /无法确认模型状态|modelStatus=unknown|HTTP\s*\d{3}|\b(service-not-started|connection-timeout|no-api-key|missing-voice-id|unknown_service|engine-not-implemented)\b/;

// =====================================================================
describe('在线引擎统一禁选（旧独立在线适配器已移除）', () => {
  test('1. 在线引擎未接入适配器：卡片/单选按钮禁选，点击无效，预检拒绝', async () => {
    const state = makeState({
      kind: 'ONLINE_SERVICE', engineId: '',
      online: { providerId: '', apiKeyPresent: false, cfg: null },
      onlineDetect: {
        'online-stub': { available: false, code: 'adapter-unavailable', reason: '当前版本未接入可用的在线语音适配器', verified: false }
      },
      onlineDetectedAt: Date.now()
    });
    const sb = makeSandbox(state);
    const ve = state.voiceEngine;
    sb._veMode = sb._veModeDetectInfo(ve);
    const card = sb._engineCard(engineById(ve, 'online-stub'), false);
    expect(card).toMatch(/data-ve-selectable="false"/);
    expect(card).toMatch(/class="[^"]*disabled/);
    expect(card).toMatch(/onclick="return false"/);
    expect(card).toMatch(/type="radio"[^>]*disabled/);
    expect(card).toMatch(/不可选择：当前版本未接入可用的在线语音适配器/);
    expect(card).toMatch(/暂不可用/);

    const r = sb.voiceEnginePickEngine('online-stub');
    expect(r).toBe(false);
    expect(ve.engineId).toBe('');
    expect(sb._toasts.length).toBe(1);
    expect(sb._toasts[0].isErr).toBe(true);
    expect(sb._toasts[0].msg).toMatch(/当前版本未接入可用的在线语音适配器/);

    ve.engineId = 'online-stub';
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.isOnline).toBe(true);
    expect(pf.code).toBe('online-adapter-unavailable');
  });

  test('2. 在线尚未检测：禁选并提示尚未检测在线配置，不伪造可用', async () => {
    const state = makeState({
      kind: 'ONLINE_SERVICE', engineId: '',
      online: { providerId: '', apiKeyPresent: false, cfg: null },
      onlineDetect: {},
      onlineDetectedAt: Date.now()
    });
    const sb = makeSandbox(state);
    const ve = state.voiceEngine;
    const card = sb._engineCard(engineById(ve, 'online-stub'), false);
    expect(card).toMatch(/data-ve-selectable="false"/);
    expect(card).toMatch(/type="radio"[^>]*disabled/);
    expect(card).toMatch(/不可选择：尚未检测在线配置/);
    expect(sb.voiceEnginePickEngine('online-stub')).toBe(false);
    expect(ve.engineId).toBe('');

    ve.engineId = 'online-stub';
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.code).toBe('online-adapter-unavailable');
  });

  test('3. 通用在线检测入口：返回 adapter-unavailable；不读取旧 Key/配置 IPC，不调用在线探测', async () => {
    const state = makeState({ kind: 'ONLINE_SERVICE', engineId: '', onlineDetecting: false, onlineDetectedAt: Date.now() });
    const oldKey = () => { throw new Error('不应调用旧在线 TTS 凭据 IPC'); };
    const oldCfg = () => { throw new Error('不应调用旧在线 TTS 配置 IPC'); };
    const probe = () => { throw new Error('在线检测不应调用在线探测'); };
    const sb = makeSandbox(state, {
      api: { secretsOnlineTtsKey: oldKey, onlineTtsConfig: oldCfg, voiceEngineProbe: probe }
    });
    const ve = state.voiceEngine;
    const od = await sb.window.voiceEngineDetectOnlineEngine('online-stub');
    expect(od.available).toBe(false);
    expect(od.code).toBe('adapter-unavailable');
    expect(od.reason).toMatch(/当前版本未接入可用的在线语音适配器/);
    expect(od.verified).toBe(false);
    expect(ve.onlineDetect['online-stub'].available).toBe(false);
    expect(ve.modeDetect.online.selectable).toBe(false);
    expect(ve.modeDetect.online.status).toBe('unavailable');

    ve.engineId = 'online-stub';
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.code).toBe('online-adapter-unavailable');
  });
});

// =====================================================================
describe('本地 XTTS 状态与禁选', () => {
  test('4. XTTS 已连接（模型状态未知）：绿色「服务运行中」、卡片可选、底部「已连接」', () => {
    const a = av({ modelStatus: 'unknown' });
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': a }, localDetectedAt: Date.now(), localAvailability: a,
      reachable: true, tested: true
    });
    const sb = makeSandbox(state);
    const ve = state.voiceEngine;
    ve.modeDetect = sb._veModeDetectInfo(ve);
    sb._veMode = ve.modeDetect;
    expect(ve.modeDetect.local.status).toBe('available');
    expect(ve.modeDetect.local.selectable).toBe(true);
    const view = sb._veAvailabilityView(a, false);
    expect(view.cls).toBe('ok');
    expect(view.title).toBe('服务运行中');
    expect(view.sub).not.toMatch(/无法确认/);
    expect(sb._veBottomStatusLine(a)).toBe('已连接');
    expect(sb._veEngineUnavailableReason(ve, engineById(ve, 'xtts-v2'))).toBe('');

    const card = sb._engineCard(engineById(ve, 'xtts-v2'), true);
    expect(card).toMatch(/data-ve-selectable="true"/);
    expect(card).toMatch(/veg-state--ok/);
    expect(card).toMatch(/服务运行中/);
    expect(card).toMatch(/type="radio"[^>]*checked/);
    expect(card).not.toMatch(/type="radio"[^>]*disabled/);
    expect(card).not.toMatch(/无法确认模型状态|modelStatus=unknown/);

    ve.engineId = 'xtts-v2';
    const badge = (() => { sb.ve = ve; return sb._statusBadge(); })();
    expect(badge).toMatch(/已连接/);
    expect(badge).toMatch(/voicegen-status ok/);
  });

  test('5. XTTS 未启动：黄色「服务未启动」、禁选、预检拒绝、无法进入下一步', async () => {
    const a = avRefused();
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': a }, localDetectedAt: Date.now(),
      tested: true, skipTest: true
    });
    const sb = makeSandbox(state, { api: { voiceEngineDetectLocal: async () => a } });
    const ve = state.voiceEngine;
    const view = sb._veAvailabilityView(a, false);
    expect(view.cls).toBe('warn');
    expect(view.title).toBe('服务未启动');
    expect(sb._veBottomStatusLine(a)).toBe('服务未启动');
    const card = sb._engineCard(engineById(ve, 'xtts-v2'), true);
    expect(card).toMatch(/data-ve-selectable="false"/);
    expect(card).toMatch(/type="radio"[^>]*disabled/);
    expect(card).toMatch(/onclick="return false"/);
    expect(card).toMatch(/不可选择：服务未启动/);
    expect(sb._nextBlockedReason()).not.toBe('');
    expect(sb._nextBlockedReason()).toMatch(/本地引擎不可用|当前所选引擎不可用/);

    // 已选中不可用引擎时，程序调用下一步也必须被拦截（即使 skipTest）
    sb.voiceEngineNext();
    expect(state.step).toBe(13);
    expect(sb._toasts.some((t) => t.isErr && /不可用/.test(t.msg))).toBe(true);

    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.code).toBe('service-not-started');
    expect(pf.reason).toMatch(/未启动/);
  });

  test('6. XTTS 连接失败：红色「连接失败」、禁选、底部「连接失败」', () => {
    const a = avTimeout();
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: '',
      localDetect: { 'xtts-v2': a }, localDetectedAt: Date.now()
    });
    const sb = makeSandbox(state);
    const ve = state.voiceEngine;
    const view = sb._veAvailabilityView(a, false);
    expect(view.cls).toBe('bad');
    expect(view.title).toBe('连接失败');
    expect(sb._veBottomStatusLine(a)).toBe('连接失败');
    const card = sb._engineCard(engineById(ve, 'xtts-v2'), false);
    expect(card).toMatch(/data-ve-selectable="false"/);
    expect(card).toMatch(/disabled/);
    expect(card).toMatch(/不可选择：连接失败/);
    expect(sb.voiceEnginePickEngine('xtts-v2')).toBe(false);
    expect(ve.engineId).toBe('');
    expect(sb._toasts[0].msg).toMatch(/连接失败/);
    expect(sb._veEngineUnavailableReason(ve, engineById(ve, 'xtts-v2'))).toBe('连接失败');
  });

  test('7. 确认未安装才显示「尚未安装」；无安装依据不虚报', () => {
    const state = makeState({});
    const sb = makeSandbox(state);
    const notInstalled = av({ ok: false, ready: false, connectionStatus: 'not_configured', responseStatus: 'no_response', failureCode: 'not-installed' });
    expect(sb._veAvailabilityView(notInstalled, false).title).toBe('尚未安装');
    expect(sb._veAvailabilityView(notInstalled, false).cls).toBe('bad');
    expect(sb._veBottomStatusLine(notInstalled)).toBe('尚未安装');
    const refused = avRefused();
    expect(sb._veAvailabilityView(refused, false).title).not.toMatch(/已安装|尚未安装/);
    expect(refused.installStatus).toBeUndefined();
  });

  test('8. XTTS 未知模型状态：内部保留真实 modelStatus，普通 UI 不出现 unknown 警告/技术码', () => {
    const a = av({ modelStatus: 'unknown', failureCode: null });
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': a }, localDetectedAt: Date.now(), localAvailability: a
    });
    const sb = makeSandbox(state);
    const ve = state.voiceEngine;
    expect(a.modelStatus).toBe('unknown');
    expect(a.modelStatusText).toMatch(/无法确认模型安装\/加载状态/);
    const card = sb._engineCard(engineById(ve, 'xtts-v2'), false);
    expect(card).toMatch(/服务运行中/);
    expect(card).not.toMatch(FORBIDDEN_UI);
    expect(sb._veBottomStatusLine(a)).not.toMatch(FORBIDDEN_UI);
    for (const x of [a, avRefused(), avTimeout(), av({ ready: false, connectionStatus: 'not_configured', failureCode: 'no-baseUrl' }), av({ ready: false, failureCode: 'not-installed', connectionStatus: 'not_configured' })]) {
      const line = sb._veBottomStatusLine(x);
      expect(line).not.toMatch(FORBIDDEN_UI);
      expect(line).not.toMatch(/无法确认模型状态/);
    }
  });
});

// =====================================================================
describe('未实现本地引擎禁选', () => {
  const ids = ['f5-tts', 'gpt-sovits', 'openvoice', 'cosyvoice'];
  for (const id of ids) {
    test(`9.${id} 暂不支持：禁选、显示暂不支持、即使检测结果伪报 ready 也不能选`, async () => {
      const fakeReady = av({ engineId: id, engineImplemented: false, ready: true });
      const state = makeState({
        kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
        localDetect: { 'xtts-v2': av(), [id]: fakeReady },
        localDetectedAt: Date.now()
      });
      const sb = makeSandbox(state);
      const ve = state.voiceEngine;
      expect(sb._veAvailabilityView({ ready: false, failureCode: 'engine-not-implemented' }, false).title).toBe('暂不支持');
      expect(sb._veEngineUnavailableReason(ve, engineById(ve, id))).toBe('暂不支持');
      const card = sb._engineCard(engineById(ve, id), false);
      expect(card).toMatch(/data-ve-selectable="false"/);
      expect(card).toMatch(/type="radio"[^>]*disabled/);
      expect(card).toMatch(/onclick="return false"/);
      expect(card).toMatch(/暂不支持/);
      expect(sb.voiceEnginePickEngine(id)).toBe(false);
      expect(ve.engineId).toBe('xtts-v2');
      expect(sb._toasts.some((t) => t.isErr && /暂不支持/.test(t.msg))).toBe(true);

      // 预检阻止未实现引擎进入生成流程
      ve.engineId = id;
      ve.local = { baseUrl: 'http://127.0.0.1:7860', perEngine: {} };
      const pf = await sb._voicePreflightForGeneration();
      expect(pf.ok).toBe(false);
      expect(pf.code).toBe('engine-not-implemented');
    });
  }
});

// =====================================================================
describe('事件层与状态层防绕过', () => {
  test('10/11. 点击不可用卡片与真实 radio 均不改变当前选择', () => {
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': av(), 'f5-tts': avRefused({ engineId: 'f5-tts' }) },
      localDetectedAt: Date.now(),
      localAvailability: av(),
      autoDetectDone: true
    });
    let detectCalls = 0;
    const sb = makeSandbox(state, { detect: () => { detectCalls++; } });
    const ve = state.voiceEngine;
    const before = JSON.stringify({ engineId: ve.engineId, localAvailability: ve.localAvailability });

    const unavailableCard = sb._engineCard(engineById(ve, 'f5-tts'), false);
    expect(unavailableCard).toMatch(/onclick="return false"/);
    expect(unavailableCard).toMatch(/type="radio"[^>]*disabled/);
    expect(unavailableCard).toMatch(/aria-disabled="true"/);
    expect(unavailableCard).toMatch(/tabindex="-1"/);

    // 直接驱动事件处理函数（模拟绕过 onclick 的代码调用 / radio 强制触发）
    expect(sb.voiceEnginePickEngine('f5-tts')).toBe(false);
    expect(sb.voiceEnginePickEngine('unknown-engine')).toBe(false);
    expect(ve.engineId).toBe('xtts-v2');
    expect(JSON.stringify({ engineId: ve.engineId, localAvailability: ve.localAvailability })).toBe(before);
    expect(detectCalls).toBe(0);
    expect(sb._toasts.length).toBe(2);
  });

  test('12. 跨方式/方式卡片选择事件不能绕过禁选', () => {
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': av(), 'f5-tts': avRefused({ engineId: 'f5-tts' }) },
      onlineDetect: {
        'online-stub': { available: false, code: 'adapter-unavailable', reason: '当前版本未接入可用的在线语音适配器', verified: false }
      },
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now(),
      localAvailability: av(), tested: true
    });
    const sb = makeSandbox(state);
    const ve = state.voiceEngine;
    ve.modeDetect = sb._veModeDetectInfo(ve);
    sb._veMode = ve.modeDetect;
    expect(ve.modeDetect.online.selectable).toBe(false);
    // 在线方式无可用引擎：选择在线方式被拒绝，当前本地方式/选择不变
    expect(sb.voiceEnginePickKind('ONLINE_SERVICE')).toBe(false);
    expect(ve.kind).toBe('LOCAL_MODEL');
    expect(ve.engineId).toBe('xtts-v2');
    expect(sb._toasts[0].isErr).toBe(true);
    expect(sb._toasts[0].msg).toMatch(/该方式暂无可用引擎/);
    expect(sb._toasts[0].msg).toMatch(/当前版本未接入可用的在线语音适配器/);
    // 在线引擎也不能跨类选中
    expect(sb.voiceEnginePickEngine('online-stub')).toBe(false);
    expect(ve.kind).toBe('LOCAL_MODEL');
    expect(ve.engineId).toBe('xtts-v2');
    // 非法方式值
    expect(sb.voiceEnginePickKind('BOGUS')).toBe(false);
    expect(ve.kind).toBe('LOCAL_MODEL');

    // 本地方式全不可用 + 在线无适配器：两种方式都不可选
    const s2 = makeState({
      kind: '', engineId: '',
      localDetect: { 'xtts-v2': avRefused() },
      onlineDetect: {
        'online-stub': { available: false, code: 'adapter-unavailable', reason: '当前版本未接入可用的在线语音适配器', verified: false }
      },
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now()
    });
    const sb2 = makeSandbox(s2);
    const ve2 = s2.voiceEngine;
    ve2.modeDetect = sb2._veModeDetectInfo(ve2);
    sb2._veMode = ve2.modeDetect;
    expect(ve2.modeDetect.local.selectable).toBe(false);
    expect(ve2.modeDetect.online.selectable).toBe(false);
    expect(sb2.voiceEnginePickKind('LOCAL_MODEL')).toBe(false);
    expect(ve2.kind).toBe('');
    expect(sb2._toasts[0].msg).toMatch(/该方式暂无可用引擎/);
    expect(sb2.voiceEnginePickKind('ONLINE_SERVICE')).toBe(false);
    expect(ve2.kind).toBe('');
    expect(sb2._toasts[1].msg).toMatch(/该方式暂无可用引擎/);
  });

  test('13. 编程调用 voiceEngineNext / 预检不能把不可用引擎带入生成流程', async () => {
    const unavailableOnline = avRefused();
    const state = makeState({
      kind: 'ONLINE_SERVICE', engineId: 'online-stub',
      online: { providerId: 'online-stub', apiKeyPresent: false, cfg: null },
      onlineDetect: {
        'online-stub': { available: false, code: 'adapter-unavailable', reason: '当前版本未接入可用的在线语音适配器', verified: false }
      },
      onlineDetectedAt: Date.now(),
      tested: true, skipTest: true
    });
    const sb = makeSandbox(state);
    const ve = state.voiceEngine;
    expect(sb._nextBlockedReason()).not.toBe('');
    sb.voiceEngineNext();
    expect(state.step).toBe(13);
    expect(sb._toasts.some((t) => t.isErr && /不可用/.test(t.msg))).toBe(true);
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.code).toBe('online-adapter-unavailable');
    expect(pf.reason).toMatch(/未接入可用的在线语音适配器/);

    // 本地已连接后配置正常，但所选引擎不可用（如本地选择已失效）
    const s2 = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': unavailableOnline },
      localDetectedAt: Date.now(), tested: true
    });
    const sb2 = makeSandbox(s2);
    sb2.voiceEngineNext();
    expect(s2.step).toBe(13);
    expect(sb2._nextBlockedReason()).toMatch(/不可用/);
  });

  test('14. 顶部方式卡片联动：仅当存在真实可用引擎时可选，双不可用时下一步置灰', () => {
    // 本地可用 + 在线无适配器
    const s1 = makeState({
      localDetect: { 'xtts-v2': av() },
      onlineDetect: {
        'online-stub': { available: false, code: 'adapter-unavailable', reason: '当前版本未接入可用的在线语音适配器', verified: false }
      },
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now()
    });
    const sb1 = makeSandbox(s1);
    const ve1 = s1.voiceEngine;
    ve1.modeDetect = sb1._veModeDetectInfo(ve1);
    sb1._veMode = ve1.modeDetect;
    expect(ve1.modeDetect.local.selectable).toBe(true);
    expect(ve1.modeDetect.online.selectable).toBe(false);
    const localCard = sb1._kindCard('LOCAL_MODEL', '本地 AI 语音模型', 'desc', false);
    const onlineCard = sb1._kindCard('ONLINE_SERVICE', '在线 AI 语音服务', 'desc', false);
    expect(localCard).toMatch(/data-ve-selectable="true"/);
    expect(localCard).toMatch(/onclick="voiceEnginePickKind\('LOCAL_MODEL'\)"/);
    expect(localCard).not.toMatch(/aria-disabled="true"/);
    expect(onlineCard).toMatch(/data-ve-selectable="false"/);
    expect(onlineCard).toMatch(/aria-disabled="true"/);
    expect(onlineCard).toMatch(/onclick="return false"/);
    expect(onlineCard).toMatch(/tabindex="-1"/);
    expect(onlineCard).toMatch(/当前版本未接入可用的在线语音适配器/);

    // 本地不可用 + 在线无适配器 → 两种方式均不可选
    const s2 = makeState({
      localDetect: { 'xtts-v2': avRefused() },
      onlineDetect: {
        'online-stub': { available: false, code: 'adapter-unavailable', reason: '当前版本未接入可用的在线语音适配器', verified: false }
      },
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now()
    });
    const sb2 = makeSandbox(s2);
    const ve2 = s2.voiceEngine;
    ve2.modeDetect = sb2._veModeDetectInfo(ve2);
    sb2._veMode = ve2.modeDetect;
    expect(ve2.modeDetect.local.selectable).toBe(false);
    expect(ve2.modeDetect.online.selectable).toBe(false);
    expect(sb2._kindCard('LOCAL_MODEL', '本地', 'd', false)).toMatch(/data-ve-selectable="false"/);
    expect(sb2._kindCard('ONLINE_SERVICE', '在线', 'd', false)).toMatch(/data-ve-selectable="false"/);

    // 两者均不可用 → 方式卡片都不可选，下一步置灰并给出原因
    const s3 = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': avRefused() },
      onlineDetect: {
        'online-stub': { available: false, code: 'adapter-unavailable', reason: '当前版本未接入可用的在线语音适配器', verified: false }
      },
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now()
    });
    const sb3 = makeSandbox(s3);
    const ve3 = s3.voiceEngine;
    ve3.modeDetect = sb3._veModeDetectInfo(ve3);
    sb3._veMode = ve3.modeDetect;
    expect(ve3.modeDetect.local.status).toBe('unavailable');
    expect(ve3.modeDetect.online.status).toBe('unavailable');
    expect(sb3._kindCard('LOCAL_MODEL', '本地', 'd', false)).toMatch(/data-ve-selectable="false"/);
    expect(sb3._kindCard('ONLINE_SERVICE', '在线', 'd', false)).toMatch(/data-ve-selectable="false"/);
    const blocked = sb3._nextBlockedReason();
    expect(blocked).toMatch(/本地语音服务暂不可用/);
    expect(blocked).toMatch(/重新检测/);
    expect(idxHtml).toMatch(/<button class="btn primary-main" disabled title="' \+ esc\(_nextDisabledReason\)/);
  });

  test('15. 在线无适配器与本地互不干扰：本地选择不污染在线检测状态', () => {
    const localAv = av();
    const onlineOd = { available: false, code: 'adapter-unavailable', reason: '当前版本未接入可用的在线语音适配器', verified: false };
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: '',
      local: { baseUrl: 'http://127.0.0.1:5002', perEngine: {} },
      localDetect: { 'xtts-v2': localAv },
      onlineDetect: { 'online-stub': onlineOd },
      online: { providerId: '', apiKeyPresent: false, cfg: null },
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now(), tested: false
    });
    const sb = makeSandbox(state, { detect: () => {} });
    const ve = state.voiceEngine;
    sb.voiceEnginePickEngine('xtts-v2');
    expect(ve.engineId).toBe('xtts-v2');
    expect(ve.localDetect['xtts-v2']).toBe(localAv);
    expect(ve.localAvailability).toBeNull();
    expect(ve.onlineDetect['online-stub']).toBe(onlineOd);
    sb._veApplyAvailability(localAv);
    expect(ve.localAvailability).toEqual(localAv);
    expect(ve.onlineDetect['online-stub']).toBe(onlineOd);
    expect(sb._nextBlockedReason()).not.toMatch(/不可用/);
    expect(sb._nextBlockedReason()).toMatch(/尚未生成测试语音/);
    ve.tested = true;
    expect(sb._nextBlockedReason()).toBe('');

    // 在线不可用且已选中不可用在线引擎：尝试选择本地方式被拒，不改变在线状态
    const s2 = makeState({
      kind: 'ONLINE_SERVICE', engineId: 'online-stub',
      localDetect: { 'xtts-v2': avRefused() },
      onlineDetect: { 'online-stub': onlineOd },
      localDetectedAt: Date.now(), onlineDetectedAt: Date.now(), tested: true
    });
    const sb2 = makeSandbox(s2);
    const ve2 = s2.voiceEngine;
    const onlineBefore = JSON.stringify(ve2.onlineDetect);
    expect(sb2.voiceEnginePickKind('LOCAL_MODEL')).toBe(false);
    expect(ve2.kind).toBe('ONLINE_SERVICE');
    expect(ve2.engineId).toBe('online-stub');
    expect(JSON.stringify(ve2.onlineDetect)).toBe(onlineBefore);
    expect(sb2._nextBlockedReason()).toMatch(/在线语音适配器/);
  });
});

// =====================================================================
describe('XTTS 原有生成流程保留', () => {
  test('16. XTTS 可用：预检通过、生成配置正确、下一步可进入', async () => {
    const a = av({ modelStatus: 'unknown' });
    let detectArg = null;
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      local: { baseUrl: 'http://127.0.0.1:5002', perEngine: {} },
      localDetect: { 'xtts-v2': a },
      localDetectedAt: Date.now(),
      localAvailability: a, tested: true
    });
    const sb = makeSandbox(state, {
      api: { voiceEngineDetectLocal: async (p) => { detectArg = p; return a; } }
    });
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(true);
    expect(pf.isOnline).toBe(false);
    expect(pf.engineId).toBe('xtts-v2');
    expect(pf.config.baseUrl).toBe('http://127.0.0.1:5002');
    expect(pf.availability.modelStatus).toBe('unknown');
    expect(detectArg).toEqual({ engineId: 'xtts-v2', config: { baseUrl: 'http://127.0.0.1:5002' } });
    expect(sb._nextBlockedReason()).toBe('');
    sb.voiceEngineNext();
    expect(state.step).toBe(14);
  });

  test('17. 选择已连接的 XTTS 仍触发实时检测（原选择流程不变）', () => {
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      local: { baseUrl: 'http://127.0.0.1:5002', perEngine: { 'xtts-v2': 'http://127.0.0.1:5999' } },
      localDetect: { 'xtts-v2': av() },
      localDetectedAt: Date.now(), localAvailability: av(), tested: true
    });
    let detectCalls = 0;
    const sb = makeSandbox(state, { detect: () => { detectCalls++; } });
    sb.voiceEnginePickEngine('xtts-v2');
    expect(state.voiceEngine.engineId).toBe('xtts-v2');
    expect(state.voiceEngine.local.baseUrl).toBe('http://127.0.0.1:5999');
    expect(state.voiceEngine.localAvailability).toBeNull();
    expect(state.voiceEngine.tested).toBe(false);
    expect(detectCalls).toBe(1);
  });

  test('18. 禁用态 CSS 与静态接线存在（非仅 CSS，但样式需配套）', () => {
    expect(idxHtml).toMatch(/\.voicegen-engine-card\.disabled\{/);
    expect(idxHtml).toMatch(/\.voicegen-kind-card\.disabled\{/);
    expect(idxHtml).toMatch(/\.voicegen-engine-card input\.veg-radio:disabled\{/);
    expect(idxHtml).toMatch(/data-ve-selectable=/);
    expect(idxHtml).toMatch(/data-ve-block-reason="true"/);
    expect(idxHtml).toMatch(/function _veEngineUnavailableReason\(ve, e\)/);
  });
});
