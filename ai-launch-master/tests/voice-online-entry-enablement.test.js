// 在线 AI 语音服务入口门控修复定向测试（ROKIT-ONLINE-VOICE-ENTRY-ENABLEMENT-FIX-001）
//
// 覆盖：
// - 未配置 API Key：在线方式卡片/15 个已注册在线 Provider 可点击、可进入配置表单
// - 不发起真实在线 API 请求、不绕过凭据校验执行合成/测试
// - 凭据缺失/无效/区域不匹配/Policy 拒绝：明确提示，执行前与下一步仍拦截
// - 配置成功后重新检测并更新界面状态
// - 全部 15 个在线 Provider 入口回归
// - 本地 XTTS 回归、旧 online-stub 行为保持
// - 不出现密钥明文回显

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
  '_veOnlineConfigCheck', '_veOnlineStatusView', '_veIsRegisteredOnlineEngine',
  '_veOnlineStatusToDetect', '_veModeDetectInfo', '_veApplyAvailability',
  '_veNormalizeProbeToAvailability', '_voicePreflightForGeneration', '_nextBlockedReason',
  '_kindCard', '_engineCard', '_veOpFieldId', '_veOpEngine', '_veOpErrorText', '_veOpReadControl',
  '_veAllowedAccountTypes', '_veRequiresAccountType', '_veAccountTypeLabel', '_veAccountTypeSelection',
  '_veAccountTypeForScope', '_veAccountTypeFieldHtml', '_veMarkOnlineDetectStale',
  'renderVoiceEngineStep'
];
const WIN_FN_NAMES = [
  'voiceEnginePickKind', 'voiceEnginePickEngine', 'voiceEngineNext',
  'voiceEngineDetectOnlineEngine', 'voiceEngineRunTest',
  'voiceOnlineGenericSaveConfig', 'voiceOnlineGenericClearKey', 'voiceOnlineAccountTypeChange'
];

const ONLINE_PROVIDERS = [
  'aliyun-qwen', 'aliyun-minimax', 'google-gemini', 'volc-doubao',
  'aliyun-cosyvoice', 'minimax-native', 'minimax-native-cn',
  'minimax-native-ws', 'minimax-native-cn-ws', 'deepseek', 'openai-gpt', 'siliconflow',
  'siliconflow-global', 'bigmodel', 'tencent-tokenhub'
];

function makeOnlineEngines() {
  return ONLINE_PROVIDERS.map(function (id) {
    var eng = {
      id: id,
      providerId: id,
      label: id,
      description: 'provider ' + id,
      kind: 'ONLINE_SERVICE',
      implemented: true,
      online: true,
      defaults: { region: 'cn', modelId: 'm-' + id, voiceId: 'v-' + id, format: 'mp3', sampleRate: 24000 }
    };
    if (id === 'minimax-native' || id === 'minimax-native-cn' || id === 'minimax-native-ws' || id === 'minimax-native-cn-ws') {
      eng.allowedAccountTypes = ['payg', 'subscription'];
    }
    if (id === 'minimax-native') {
      eng.pilotCapabilityId = 'tts:minimax-native.content';
      eng.apiProduct = 'minimax-t2a-v2';
      eng.issuer = 'minimax-global';
    }
    return eng;
  });
}

function av(extra) {
  return Object.assign({
    ok: true, engineId: 'xtts-v2', engineLabel: 'XTTS-v2', engineImplemented: true,
    baseUrl: 'http://127.0.0.1:5002', connectionStatus: 'connected', responseStatus: 'ok',
    modelStatus: 'unknown', modelStatusText: '无法确认模型安装/加载状态', modelLoaded: null,
    capabilities: {}, checkedAt: new Date().toISOString(), failureCode: null, failureReason: '',
    actionableHint: '', ready: true
  }, extra || {});
}

function makeState(extra) {
  const engines = [
    { id: 'xtts-v2', label: 'XTTS-v2', kind: 'LOCAL_MODEL', implemented: true, defaults: { baseUrl: 'http://127.0.0.1:5002' } },
    { id: 'f5-tts', label: 'F5-TTS', kind: 'LOCAL_MODEL', implemented: false, defaults: { baseUrl: 'http://127.0.0.1:7860' } }
  ].concat(makeOnlineEngines());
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

function makeSandbox(state, opts) {
  opts = opts || {};
  const toasts = [];
  const onlineCalls = [];
  const apiCalls = [];
  const ctrl = { innerHTML: '' };
  const statusMap = opts.statusMap || {};
  const api = Object.assign({
    voiceOnlineQwenConfig: async () => { apiCalls.push('qwen-config'); return { ok: true, config: {}, status: statusMap['aliyun-qwen'] || { configured: false, ready: false, reason: 'no-api-key' } }; },
    voiceOnlineQwenStatus: async () => { apiCalls.push('qwen-status'); return { ok: true, status: statusMap['aliyun-qwen'] || { configured: false, ready: false, reason: 'no-api-key' } }; },
    voiceOnlineMinimaxConfig: async () => { apiCalls.push('minimax-config'); return { ok: true, config: {}, status: statusMap['aliyun-minimax'] || { configured: false, ready: false, reason: 'no-api-key' } }; },
    voiceOnlineMinimaxStatus: async () => { apiCalls.push('minimax-status'); return { ok: true, status: statusMap['aliyun-minimax'] || { configured: false, ready: false, reason: 'no-api-key' } }; },
    voiceOnlineProviderConfig: async (id) => { apiCalls.push('provider-config:' + id); return { ok: true, config: {}, status: statusMap[id] || { configured: false, ready: false, reason: 'no-api-key' } }; },
    voiceOnlineProviderStatus: async (id) => { apiCalls.push('provider-status:' + id); return { ok: true, status: statusMap[id] || { configured: false, ready: false, reason: 'no-api-key' } }; },
    voiceEngineTestGenerate: async (p) => { apiCalls.push('test-generate:' + (p && p.engineId)); throw new Error('未配置凭据时不应调用真实生成'); }
  }, opts.api || {});
  const sb = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    String, Number, JSON, Array, Object, Math, Date, RegExp, Error, Promise, Map, Set, Boolean, Symbol,
    parseInt, parseFloat, isNaN, isFinite,
    state,
    document: { getElementById: (id) => (id === 'ctrlBox' ? ctrl : ((opts.dom && Object.prototype.hasOwnProperty.call(opts.dom, id)) ? opts.dom[id] : null)) },
    esc: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    toast: (msg, isErr) => { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    confirmModal: () => Promise.resolve(false),
    fmtDur: () => '0:01',
    renderVoiceEngineStep: () => {},
    renderRail: () => {},
    renderFlow: () => {},
    voiceEngineEnsureEngines: () => Promise.resolve(state.voiceEngine.enginesCache || []),
    voiceEngineDetect: () => {},
    voiceEngineDetectOnlineEngine: (id) => {
      onlineCalls.push(id);
      if (typeof opts.detectOnline === 'function') return opts.detectOnline(id);
      return sb.window.voiceEngineDetectOnlineEngine(id);
    },
    voiceEngineStartAvailabilityDetection: () => Promise.resolve(null),
    voiceEngineDetectAllLocal: () => Promise.resolve(null),
    api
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
  sb.ve = state.voiceEngine;
  sb._toasts = toasts;
  sb._onlineCalls = onlineCalls;
  sb._apiCalls = apiCalls;
  sb._ctrl = ctrl;
  return sb;
}

describe('在线语音入口：全部 15 个 Provider 未配置凭据可进入配置表单', () => {
  for (const pid of ONLINE_PROVIDERS) {
    test(pid + '：无 API Key 时方式/引擎卡片可选、可进入配置表单、不调用真实生成', async () => {
      const state = makeState({ onlineDetectedAt: Date.now() });
      const ve = state.voiceEngine;
      const sb = makeSandbox(state);
      ve.onlineDetect[pid] = { engineId: pid, available: false, code: 'no-api-key', reason: '尚未配置在线服务凭据', verified: false };
      ve.modeDetect = sb._veModeDetectInfo(ve);
      sb._veMode = ve.modeDetect;

      // 三层状态：入口可选，但实际调用条件不可用
      expect(ve.modeDetect.online.entrySelectable).toBe(true);
      expect(ve.modeDetect.online.selectable).toBe(false);
      expect(ve.modeDetect.online.status).toBe('unavailable');

      // 方式卡片可点击，同时保留「暂不可用 / 尚未配置凭据」提示
      const kindCard = sb._kindCard('ONLINE_SERVICE', '在线 AI 语音服务', 'desc', false);
      expect(kindCard).toMatch(/data-ve-selectable="true"/);
      expect(kindCard).toMatch(/data-ve-entry-selectable="true"/);
      expect(kindCard).toMatch(/onclick="voiceEnginePickKind\('ONLINE_SERVICE'\)"/);
      expect(kindCard).not.toMatch(/onclick="return false"/);
      expect(kindCard).toMatch(/暂不可用/);
      expect(kindCard).toMatch(/尚未配置在线服务凭据/);

      // 进入在线方式
      sb.voiceEnginePickKind('ONLINE_SERVICE');
      expect(ve.kind).toBe('ONLINE_SERVICE');
      ve.modeDetect = sb._veModeDetectInfo(ve);
      sb._veMode = ve.modeDetect;

      // 引擎卡片可点击
      const eng = ve.enginesCache.filter((x) => x.id === pid)[0];
      const engCard = sb._engineCard(eng, false);
      expect(engCard).toMatch(/data-ve-selectable="true"/);
      expect(engCard).toContain("onclick=\"voiceEnginePickEngine('" + pid + "')\"");
      expect(engCard).not.toMatch(/onclick="return false"/);
      expect(engCard).toMatch(/暂不可用/);

      // 选中引擎 → 进入配置表单；触发的是本地配置/状态检查（不是真实合成）
      const pickResult = sb.voiceEnginePickEngine(pid);
      expect(pickResult).not.toBe(false);
      expect(ve.engineId).toBe(pid);
      const expectedCfg = pid === 'aliyun-qwen' ? 'qwen-config' : (pid === 'aliyun-minimax' ? 'minimax-config' : 'provider-config:' + pid);
      expect(sb._apiCalls).toContain(expectedCfg);
      expect(sb._apiCalls.some((c) => c.indexOf('test-generate:') === 0)).toBe(false);

      // 等待选择引擎时触发的本机状态检测完成，再渲染配置区
      await new Promise((r) => setTimeout(r, 10));
      expect(ve.onlineDetect[pid]).toBeTruthy();

      // 渲染配置区：显示状态卡与保存按钮/API Key 输入（password，不回显）
      sb.ve = ve;
      sb.window.renderVoiceEngineStep(sb._ctrl);
      const html = sb._ctrl.innerHTML;
      expect(html).toContain('保存在线配置');
      expect(html).toContain('type="password"');
      expect(html).toMatch(/尚未配置在线服务凭据/);
      expect(html).toMatch(/id="veOnlineStateCard"/);
      // 不包含测试用密钥明文，输入框 value 为空
      expect(html).not.toContain('sk-test-secret');
      expect(html).toMatch(/id="(?:veQwenApiKey|veMinimaxApiKey|veOp_[A-Za-z0-9_]+_apiKey)"[^>]*type="password"[^>]*value=""/);

      // 未配置凭据：下一步仍被拦截并给出凭据原因
      const blocked = sb._nextBlockedReason();
      expect(blocked).not.toBe('');
      expect(blocked).toMatch(/在线引擎不可用/);
      expect(blocked).toMatch(/凭据|配置/);
      sb.voiceEngineNext();
      expect(state.step).toBe(13);
      expect(sb._toasts.some((t) => t.isErr && /不可用/.test(t.msg))).toBe(true);

      // 测试生成被拦截，不调用真实 API/TTS
      const before = sb._apiCalls.length;
      sb.voiceEngineRunTest();
      await new Promise((r) => setTimeout(r, 20));
      expect(sb._apiCalls.slice(before)).not.toContain('test-generate:' + pid);
      expect(sb._apiCalls.some((c) => c.indexOf('test-generate:') === 0)).toBe(false);
      expect(ve.testError).toMatch(/尚未配置在线服务凭据|在线服务尚未配置/);
      expect(ve.probing).toBe(false);

      // 执行前预检仍拒绝（只读本地状态，不合成）
      ve.onlineDetect[pid] = { engineId: pid, available: false, code: 'no-api-key', reason: '尚未配置在线服务凭据', verified: false };
      const pf = await sb._voicePreflightForGeneration();
      expect(pf.ok).toBe(false);
      expect(pf.isOnline).toBe(true);
      expect(pf.code).toBe('no-api-key');
      expect(sb._apiCalls.some((c) => c.indexOf('test-generate:') === 0)).toBe(false);
    });
  }
});

describe('凭据状态映射与配置成功后的重新检测', () => {
  test('缺失/无效/区域不匹配/Policy 拒绝均提供明确状态与原因，且不放宽执行拦截', async () => {
    const cases = [
      { st: { configured: false, ready: false, reason: 'no-api-key' }, expectCode: 'no-api-key', re: /尚未配置在线服务凭据/ },
      { st: { configured: true, ready: false, reason: 'invalid_credential_ref' }, expectCode: 'invalid-credential-ref', re: /凭据引用无效/ },
      { st: { configured: true, ready: false, reason: 'credential-binding-mismatch' }, expectCode: 'credential-binding-mismatch', re: /服务区域已变更/ },
      { st: { configured: true, ready: false, reason: 'scope_mismatch' }, expectCode: 'credential-policy-blocked', re: /安全策略|作用域/ },
      { st: { configured: true, ready: false, reason: 'policy_denied' }, expectCode: 'credential-policy-blocked', re: /安全策略|作用域/ },
      { st: { configured: true, ready: false, reason: 'credential_not_found' }, expectCode: 'credential-unavailable', re: /凭据当前不可用/ }
    ];
    for (const c of cases) {
      const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'aliyun-minimax' });
      const sb = makeSandbox(state, { statusMap: { 'aliyun-minimax': c.st } });
      const od = await sb.window.voiceEngineDetectOnlineEngine('aliyun-minimax');
      expect(od.available).toBe(false);
      expect(od.code).toBe(c.expectCode);
      expect(od.reason).toMatch(c.re);
      const view = sb._veOnlineStatusView(od);
      expect(view.cls).toBe('bad');
      expect(view.label).not.toBe('可以使用');
      expect(view.det).toMatch(c.re);
      state.voiceEngine.tested = true;
      state.voiceEngine.skipTest = true;
      expect(sb._nextBlockedReason()).not.toBe('');
      expect(sb._nextBlockedReason()).toMatch(/在线引擎不可用/);
      const pf = await sb._voicePreflightForGeneration();
      expect(pf.ok).toBe(false);
      expect(pf.code).toBe(c.expectCode);
    }
  });

  test('配置保存成功后重新检测并更新界面为可使用；随后凭据清除再次回到未配置状态', async () => {
    let status = { configured: false, ready: false, reason: 'no-api-key' };
    const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'aliyun-qwen' });
    const sb = makeSandbox(state, {
      statusMap: {},
      api: {
        voiceOnlineQwenConfig: async () => ({ ok: true, config: {}, status }),
        voiceOnlineQwenStatus: async () => ({ ok: true, status })
      }
    });
    const ve = state.voiceEngine;
    await sb.window.voiceEngineDetectOnlineEngine('aliyun-qwen');
    expect(ve.onlineDetect['aliyun-qwen'].available).toBe(false);
    expect(sb._veModeDetectInfo(ve).online.selectable).toBe(false);

    // 模拟保存成功后重新执行检测
    status = { configured: true, ready: true, reason: null };
    const odOk = await sb.window.voiceEngineDetectOnlineEngine('aliyun-qwen');
    expect(odOk.available).toBe(true);
    expect(odOk.code).toBe('configured');
    expect(ve.modeDetect.online.selectable).toBe(true);
    expect(ve.modeDetect.online.entrySelectable).toBe(true);
    expect(ve.online.apiKeyPresent).toBe(true);
    sb._veMode = ve.modeDetect;
    expect(sb._kindCard('ONLINE_SERVICE', '在线', 'd', true)).toMatch(/可以使用/);

    // 已配置有效凭据：原有下一步流程不退化（已测试通过时可进入）
    ve.tested = true;
    expect(sb._nextBlockedReason()).toBe('');
    sb.voiceEngineNext();
    expect(state.step).toBe(14);

    // 清除凭据后重新检测 → 回到未配置，不可执行
    status = { configured: false, ready: false, reason: 'no-api-key' };
    await sb.window.voiceEngineDetectOnlineEngine('aliyun-qwen');
    expect(ve.onlineDetect['aliyun-qwen'].available).toBe(false);
    expect(ve.modeDetect.online.selectable).toBe(false);
    expect(ve.modeDetect.online.entrySelectable).toBe(true);
    expect(sb._nextBlockedReason()).not.toBe('');
  });

  test('三个保存 handler 保存成功后都会触发在线检测刷新（静态接线）', () => {
    for (const name of ['voiceOnlineQwenSaveConfig', 'voiceOnlineMinimaxSaveConfig', 'voiceOnlineGenericSaveConfig']) {
      const start = scriptSrc.indexOf('window.' + name + ' = function');
      expect(start).toBeGreaterThan(-1);
      const seg = scriptSrc.slice(start, start + 16000);
      expect(seg).toMatch(/voiceEngineDetectOnlineEngine/);
    }
  });
});

describe('回归：本地 XTTS 与旧 online-stub 行为保持', () => {
  test('本地 XTTS 已连接仍为唯一可选本地引擎，可用时下一步放行', async () => {
    const a = av();
    const state = makeState({
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
      localDetect: { 'xtts-v2': a }, localDetectedAt: Date.now(), localAvailability: a, tested: true
    });
    const sb = makeSandbox(state, { api: { voiceEngineDetectLocal: async () => a } });
    const ve = state.voiceEngine;
    ve.modeDetect = sb._veModeDetectInfo(ve);
    sb._veMode = ve.modeDetect;
    expect(ve.modeDetect.local.selectable).toBe(true);
    const card = sb._engineCard(ve.enginesCache.filter((x) => x.id === 'xtts-v2')[0], true);
    expect(card).toMatch(/data-ve-selectable="true"/);
    const cand = sb._kindCard('LOCAL_MODEL', '本地', 'd', true);
    expect(cand).toMatch(/data-ve-selectable="true"/);
    expect(sb._nextBlockedReason()).toBe('');
    sb.voiceEngineNext();
    expect(state.step).toBe(14);
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(true);
    expect(pf.isOnline).toBe(false);
  });

  test('本地引擎不可用仍禁选；本地方式不可用时不能选择本地方式，但可选在线方式进入配置', () => {
    const refused = av({ ok: false, ready: false, connectionStatus: 'refused', responseStatus: 'no_response', failureCode: 'service-not-started', failureReason: '本地服务未启动' });
    const state = makeState({ localDetect: { 'xtts-v2': refused }, localDetectedAt: Date.now(), onlineDetectedAt: Date.now() });
    const sb = makeSandbox(state);
    const ve = state.voiceEngine;
    ve.onlineDetect['aliyun-qwen'] = { engineId: 'aliyun-qwen', available: false, code: 'no-api-key', reason: '尚未配置在线服务凭据', verified: false };
    ve.modeDetect = sb._veModeDetectInfo(ve);
    sb._veMode = ve.modeDetect;
    expect(ve.modeDetect.local.selectable).toBe(false);
    expect(ve.modeDetect.online.entrySelectable).toBe(true);
    expect(sb.voiceEnginePickKind('LOCAL_MODEL')).toBe(false);
    expect(ve.kind).toBe('');
    sb.voiceEnginePickKind('ONLINE_SERVICE');
    expect(ve.kind).toBe('ONLINE_SERVICE');
    expect(sb._nextBlockedReason()).not.toBe('');
  });

  test('旧 online-stub（未接在线适配器）保持禁选与 adapter-unavailable 预检拒绝', async () => {
    const state = makeState({
      kind: 'ONLINE_SERVICE', engineId: '',
      enginesCache: [{ id: 'online-stub', label: '旧 online', kind: 'ONLINE_SERVICE', implemented: true }],
      onlineDetect: { 'online-stub': { available: false, code: 'adapter-unavailable', reason: '当前版本未接入可用的在线语音适配器', verified: false } },
      onlineDetectedAt: Date.now()
    });
    const sb = makeSandbox(state);
    const ve = state.voiceEngine;
    ve.modeDetect = sb._veModeDetectInfo(ve);
    sb._veMode = ve.modeDetect;
    expect(ve.modeDetect.online.entrySelectable).toBe(false);
    expect(sb._kindCard('ONLINE_SERVICE', '在线', 'd', false)).toMatch(/data-ve-selectable="false"/);
    expect(sb.voiceEnginePickKind('ONLINE_SERVICE')).toBe(false);
    const card = sb._engineCard(ve.enginesCache[0], false);
    expect(card).toMatch(/data-ve-selectable="false"/);
    expect(sb.voiceEnginePickEngine('online-stub')).toBe(false);
    ve.engineId = 'online-stub';
    const pf = await sb._voicePreflightForGeneration();
    expect(pf.ok).toBe(false);
    expect(pf.code).toBe('online-adapter-unavailable');
  });
});

describe('安全约束：不调用真实 API、不泄露密钥明文', () => {
  test('在线检测仅调用本地配置/状态 IPC，不调用联网探测或测试生成', async () => {
    const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'deepseek' });
    let fetchCalled = 0;
    const sb = makeSandbox(state, { statusMap: { deepseek: { configured: false, ready: false, reason: 'no-api-key' } } });
    sb.fetch = () => { fetchCalled++; throw new Error('不应发出网络请求'); };
    await sb.window.voiceEngineDetectOnlineEngine('deepseek');
    expect(fetchCalled).toBe(0);
    expect(sb._apiCalls).toContain('provider-config:deepseek');
    expect(sb._apiCalls.some((c) => c.indexOf('test-generate:') === 0)).toBe(false);
  });

  test('API Key 输入为 password 且不回显前端状态；保存 handler 存储前清空输入', () => {
    const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'aliyun-qwen' });
    state.voiceEngine.online.qwenConfig = { region: 'cn-beijing', workspaceId: 'ws', apiKey: 'sk-test-secret' };
    const sb = makeSandbox(state);
    sb.ve = state.voiceEngine;
    sb.window.renderVoiceEngineStep(sb._ctrl);
    const html = sb._ctrl.innerHTML;
    expect(html).toMatch(/id="veQwenApiKey" type="password" value=""/);
    expect(html).not.toContain('sk-test-secret');
    expect(html).not.toMatch(/onclick="[^"]*apiKey/);
    // 保存/清除逻辑均会清空输入框，不把密钥写入 state
    for (const name of ['voiceOnlineQwenSaveConfig', 'voiceOnlineMinimaxSaveConfig', 'voiceOnlineGenericSaveConfig']) {
      const start = scriptSrc.indexOf('window.' + name + ' = function');
      const seg = scriptSrc.slice(start, start + 16000);
      expect(seg).toMatch(/keyEl\.value = ''|keyEl\.value=''|value = ''/);
      expect(seg).not.toMatch(/state\.voiceEngine\.online\.[A-Za-z]*[Kk]ey\s*=/);
    }
  });
});

describe('P0 修复：配置入口/使用入口分离、账户类型、检测竞态与状态刷新', () => {
  test('配置入口与使用入口分离：无凭据/检测中/检测失败/陈旧均允许进入配置但禁止使用', () => {
    const state = makeState({
      kind: 'ONLINE_SERVICE', engineId: 'aliyun-qwen',
      onlineDetect: {
        'aliyun-qwen': { engineId: 'aliyun-qwen', available: false, code: 'no-api-key', reason: '尚未配置在线服务凭据', verified: false }
      },
      onlineDetectedAt: Date.now()
    });
    const ve = state.voiceEngine;
    const sb = makeSandbox(state);
    let md = sb._veModeDetectInfo(ve);
    sb._veMode = md;
    expect(md.online.configSelectable).toBe(true);
    expect(md.online.useSelectable).toBe(false);
    expect(md.online.selectable).toBe(false);
    const kindCard = sb._kindCard('ONLINE_SERVICE', '在线', 'd', false);
    expect(kindCard).toMatch(/data-ve-config-selectable="true"/);
    expect(kindCard).toMatch(/data-ve-use-selectable="false"/);
    const engCard = sb._engineCard(ve.enginesCache.filter((x) => x.id === 'aliyun-qwen')[0], false);
    expect(engCard).toMatch(/data-ve-config-selectable="true"/);
    expect(engCard).toMatch(/data-ve-use-selectable="false"/);

    // 检测中：pending 不得误判 ready，仍可进入配置
    ve.onlineDetect['aliyun-qwen'] = { engineId: 'aliyun-qwen', available: true, code: 'configured', reason: '旧结果', verified: false };
    ve.onlineDetectPending = { 'aliyun-qwen': true };
    md = sb._veModeDetectInfo(ve);
    sb._veMode = md;
    expect(md.online.status).toBe('detecting');
    expect(md.online.useSelectable).toBe(false);
    expect(md.online.configSelectable).toBe(true);
    expect(md.online.pendingIds['aliyun-qwen']).toBe(true);
    expect(sb._nextBlockedReason()).toMatch(/正在检测|检测/);

    // 检测失败：明确失败原因，不保留旧成功状态
    ve.onlineDetectPending = {};
    ve.onlineDetect['aliyun-qwen'] = { engineId: 'aliyun-qwen', available: false, code: 'detect-failed', reason: '在线语音状态检测失败：mock', verified: false };
    md = sb._veModeDetectInfo(ve);
    sb._veMode = md;
    expect(md.online.useSelectable).toBe(false);
    expect(md.online.configSelectable).toBe(true);
    expect(sb._veOnlineStatusView(ve.onlineDetect['aliyun-qwen']).label).toBe('检测失败');

    // 陈旧结果：不得当作 ready，也不能使用
    ve.onlineDetect['aliyun-qwen'] = { engineId: 'aliyun-qwen', available: false, stale: true, code: 'stale', reason: '配置或凭据刚刚发生变化，原检测结果已失效，正在重新检测', verified: false };
    md = sb._veModeDetectInfo(ve);
    sb._veMode = md;
    expect(md.online.status).toBe('stale');
    expect(md.online.stale).toBe(true);
    expect(md.online.useSelectable).toBe(false);
    expect(md.online.configSelectable).toBe(true);
    expect(sb._veOnlineStatusView(ve.onlineDetect['aliyun-qwen']).label).toBe('检测结果陈旧');
    expect(sb._nextBlockedReason()).not.toBe('');
  });

  test('检测失败映射为 detect-failed，检测成功才允许使用；新检测失败不保留旧成功状态', async () => {
    let mode = 'fail';
    const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'deepseek' });
    const ve = state.voiceEngine;
    const sb = makeSandbox(state, {
      api: {
        voiceOnlineProviderConfig: async () => {
          if (mode === 'fail') return { ok: false, error: { message: 'mock status failure' } };
          if (mode === 'throw') throw new Error('mock throw');
          return { ok: true, config: {}, status: { configured: true, ready: true, reason: null } };
        }
      }
    });
    // 旧成功状态存在时，新检测失败必须覆盖
    ve.onlineDetect['deepseek'] = { engineId: 'deepseek', available: true, code: 'configured', reason: '旧成功', verified: false };
    await sb.window.voiceEngineDetectOnlineEngine('deepseek');
    expect(ve.onlineDetect['deepseek'].available).toBe(false);
    expect(ve.onlineDetect['deepseek'].code).toBe('detect-failed');
    expect(ve.onlineDetect['deepseek'].reason).toMatch(/检测失败/);
    expect(sb._nextBlockedReason()).not.toBe('');

    mode = 'throw';
    await sb.window.voiceEngineDetectOnlineEngine('deepseek');
    expect(ve.onlineDetect['deepseek'].available).toBe(false);
    expect(ve.onlineDetect['deepseek'].code).toBe('detect-failed');

    mode = 'ok';
    await sb.window.voiceEngineDetectOnlineEngine('deepseek');
    expect(ve.onlineDetect['deepseek'].available).toBe(true);
    expect(ve.onlineDetect['deepseek'].stale).toBe(false);
    expect(ve.modeDetect.online.useSelectable).toBe(true);
    expect(ve.modeDetect.online.configSelectable).toBe(true);
    const card = sb._engineCard(ve.enginesCache.filter((x) => x.id === 'deepseek')[0], false);
    expect(card).toMatch(/data-ve-use-selectable="true"/);
  });

  test('并发检测：旧请求结果不得覆盖新结果，pending 状态正确清理', async () => {
    const defs = [];
    function deferred() {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      return { promise, resolve };
    }
    const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'deepseek' });
    const ve = state.voiceEngine;
    const sb = makeSandbox(state, {
      api: {
        voiceOnlineProviderConfig: () => {
          const d = deferred();
          defs.push(d);
          return d.promise;
        }
      }
    });
    const p1 = sb.window.voiceEngineDetectOnlineEngine('deepseek');
    const p2 = sb.window.voiceEngineDetectOnlineEngine('deepseek');
    expect(defs.length).toBe(2);
    expect(ve.onlineDetectPending['deepseek']).toBe(true);
    defs[1].resolve({ ok: true, config: {}, status: { configured: true, ready: true, reason: null } });
    await p2;
    expect(ve.onlineDetect['deepseek'].available).toBe(true);
    expect(ve.onlineDetectPending['deepseek']).toBe(false);
    // 旧请求晚到且返回未配置，不得覆盖较新的可用结果
    defs[0].resolve({ ok: true, config: {}, status: { configured: false, ready: false, reason: 'no-api-key' } });
    await p1;
    expect(ve.onlineDetect['deepseek'].available).toBe(true);
    expect(ve.onlineDetect['deepseek'].code).toBe('configured');
    expect(ve.onlineDetectPending['deepseek']).toBe(false);
  });

  test('账户类型从能力元数据读取：仅需要账户类型的供应商显示 payg/subscription 选项', () => {
    const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'minimax-native' });
    const ve = state.voiceEngine;
    const sb = makeSandbox(state);
    const mm = ve.enginesCache.filter((x) => x.id === 'minimax-native')[0];
    const ds = ve.enginesCache.filter((x) => x.id === 'deepseek')[0];
    expect(sb._veRequiresAccountType(mm)).toBe(true);
    expect(sb._veRequiresAccountType(ds)).toBe(false);
    expect(sb._veAccountTypeForScope('minimax-native', mm)).toBe('');
    expect(sb._veAccountTypeForScope('deepseek', ds)).toBe('unknown');

    const html = sb._veAccountTypeFieldHtml('minimax-native', mm);
    expect(html).toContain('value="payg"');
    expect(html).toContain('value="subscription"');
    expect(html).not.toContain('value="unknown"');
    expect(html).not.toContain('value="free"');
    expect(html).toContain('voiceOnlineAccountTypeChange');
    expect(sb._veAccountTypeFieldHtml('deepseek', ds)).toBe('');

    sb.window.voiceOnlineAccountTypeChange('minimax-native', 'subscription');
    expect(ve.online.providerAccountTypes['minimax-native']).toBe('subscription');
    expect(ve.onlineDetect['minimax-native'].stale).toBe(true);
    expect(sb._veAccountTypeForScope('minimax-native', mm)).toBe('subscription');
  });

  test('通用在线语音保存：缺账户类型阻止创建凭据；明确选择后传递到凭据 scope 并刷新检测', async () => {
    const created = [];
    const rawCreated = [];
    const saved = [];
    let status = { configured: false, ready: false, reason: 'no-api-key' };
    const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'minimax-native' });
    const ve = state.voiceEngine;
    const dom = {
      'veOp_minimax_native_region': { value: 'cn' },
      'veOp_minimax_native_apiKey': { value: 'sk-mock-voice-secret-0123456789' },
      'veOp_minimax_native_SaveBtn': { disabled: false },
      'veOp_minimax_native_accountType': { value: '' }
    };
    const sb = makeSandbox(state, {
      dom,
      api: {
        aiCredentialSecretInput: async (p) => {
          // IA-03：生产代码在 IPC 调用返回后立即释放原对象明文引用；这里在调用瞬间留存可断言快照。
          rawCreated.push(p);
          created.push({
            action: p.action,
            capabilityId: p.capabilityId,
            newSecret: p.newSecret,
            productScopeConfirm: p.productScopeConfirm ? p.productScopeConfirm.slice() : p.productScopeConfirm,
            scope: p.scope ? Object.assign({}, p.scope) : p.scope,
            label: p.label
          });
          status = { configured: true, ready: true, reason: null };
          return { ok: true, credentialId: 'cred_mock_1' };
        },
        voiceOnlineProviderSave: async (pid, p) => {
          saved.push({ pid, payload: p });
          return { ok: true };
        },
        voiceOnlineProviderConfig: async () => ({ ok: true, config: {}, status })
      }
    });
    await sb.window.voiceOnlineGenericSaveConfig('minimax-native');
    await new Promise((r) => setTimeout(r, 10));
    expect(created.length).toBe(0);
    expect(saved.length).toBe(0);
    expect(sb._toasts.some((t) => t.isErr && /账户类型/.test(t.msg))).toBe(true);

    dom['veOp_minimax_native_accountType'].value = 'subscription';
    await sb.window.voiceOnlineGenericSaveConfig('minimax-native');
    await new Promise((r) => setTimeout(r, 10));
    expect(created.length).toBe(1);
    expect(created[0].capabilityId).toBe('tts:minimax-native.content');
    expect(created[0].scope).toEqual({ accountType: 'subscription', region: 'cn' });
    expect(created[0].newSecret).toBe('sk-mock-voice-secret-0123456789');
    expect(rawCreated.length).toBe(1);
    expect(rawCreated[0].newSecret).toBeUndefined();
    expect(saved.length).toBe(1);
    expect(saved[0].pid).toBe('minimax-native');
    expect(JSON.stringify(saved[0].payload)).not.toContain('sk-mock-voice-secret');
    expect(dom['veOp_minimax_native_apiKey'].value).toBe('');
    expect(ve.onlineDetect['minimax-native'].available).toBe(true);
    expect(ve.onlineDetect['minimax-native'].stale).not.toBe(true);
    expect(sb._veModeDetectInfo(ve).online.useSelectable).toBe(true);
  });
});


// =====================================================================
// 语音引擎选择流程精简与门控（MiniMax 原生选项 / 本地必须测试 / 在线可用直通）
// =====================================================================
describe('语音引擎选择流程精简与门控', () => {
  test('MiniMax 原生选项：默认隐藏两个 WebSocket 技术变体，保留 HTTP 选项与推荐标识', () => {
    const state = makeState({
      kind: 'ONLINE_SERVICE', engineId: '',
      onlineDetect: {
        'minimax-native': { engineId: 'minimax-native', available: true, code: 'configured', reason: '已配置，可以使用（未联网验证真实连通性）', stale: false, verified: false, verification: 'unverified' },
        'minimax-native-cn': { engineId: 'minimax-native-cn', available: false, code: 'no-api-key', reason: '尚未配置在线服务凭据', stale: false, verified: false }
      },
      onlineDetectedAt: Date.now()
    });
    const sb = makeSandbox(state);
    sb.ve = state.voiceEngine;
    sb.window.renderVoiceEngineStep(sb._ctrl);
    const html = sb._ctrl.innerHTML;

    expect(html).toContain('data-ve-engine="minimax-native"');
    expect(html).toContain('data-ve-engine="minimax-native-cn"');
    expect(html).toContain('data-ve-engine="aliyun-minimax"');
    expect(html).not.toContain('data-ve-engine="minimax-native-ws"');
    expect(html).not.toContain('data-ve-engine="minimax-native-cn-ws"');

    const gStart = html.indexOf('data-ve-engine="minimax-native"');
    const cnStart = html.indexOf('data-ve-engine="minimax-native-cn"');
    expect(gStart).toBeGreaterThan(-1);
    expect(cnStart).toBeGreaterThan(gStart);
    const gCard = html.slice(gStart, cnStart);
    expect(gCard).toContain('推荐');
    expect(gCard).toContain('MiniMax 官方语音合成，支持系统音色与声音克隆。');
    expect(gCard).not.toMatch(/WebSocket|t2a_v2|HTTP/);
  });

  test('历史已选或已配置的 MiniMax WebSocket 变体仍然显示，配置兼容保留', () => {
    for (const id of ['minimax-native-ws', 'minimax-native-cn-ws']) {
      const state = makeState({
        kind: 'ONLINE_SERVICE', engineId: id,
        onlineDetect: { [id]: { engineId: id, available: false, code: 'no-api-key', reason: '尚未配置在线服务凭据', stale: false, verified: false } },
        onlineDetectedAt: Date.now()
      });
      const sb = makeSandbox(state);
      sb.ve = state.voiceEngine;
      sb.window.renderVoiceEngineStep(sb._ctrl);
      expect(sb._ctrl.innerHTML).toContain('data-ve-engine="' + id + '"');
    }

    const state2 = makeState({
      kind: 'ONLINE_SERVICE', engineId: '',
      online: { providerId: '', apiKeyPresent: false, cfg: null, providerConfigs: { 'minimax-native-ws': { region: 'global' } } },
      onlineDetect: {}, onlineDetectedAt: Date.now()
    });
    const sb2 = makeSandbox(state2);
    sb2.ve = state2.voiceEngine;
    sb2.window.renderVoiceEngineStep(sb2._ctrl);
    expect(sb2._ctrl.innerHTML).toContain('data-ve-engine="minimax-native-ws"');
    expect(sb2._ctrl.innerHTML).not.toContain('data-ve-engine="minimax-native-cn-ws"');
  });

  test('本地语音：未测试/测试失败/历史 skipTest 均禁止下一步，测试成功才放行', () => {
    const a = av();
    function build(extra) {
      const state = makeState(Object.assign({
        kind: 'LOCAL_MODEL', engineId: 'xtts-v2',
        localDetect: { 'xtts-v2': a }, localDetectedAt: Date.now(), localAvailability: a,
        tested: false, skipTest: true, testError: ''
      }, extra || {}));
      const sb = makeSandbox(state);
      const ve = state.voiceEngine;
      ve.modeDetect = sb._veModeDetectInfo(ve);
      sb._veMode = ve.modeDetect;
      sb.ve = ve;
      return { state, sb, ve };
    }

    // 未测试（即使带历史 skipTest 标记）不得进入下一步，且界面不再提供本地跳过测试按钮
    let b = build();
    expect(b.sb._nextBlockedReason()).toMatch(/尚未生成测试语音/);
    b.sb.voiceEngineNext();
    expect(b.state.step).toBe(13);
    expect(b.sb._toasts.some((t) => t.isErr && /完成本地语音测试|生成测试语音/.test(t.msg))).toBe(true);
    b.sb.window.renderVoiceEngineStep(b.sb._ctrl);
    expect(b.sb._ctrl.innerHTML).toContain('本地语音必须生成测试语音成功后才能进入下一步');
    expect(b.sb._ctrl.innerHTML).not.toContain('voiceEngineSkipTest(true)');

    // 测试失败即使 tested=true 也不得放行
    b = build({ tested: true, skipTest: true, testError: '合成失败' });
    expect(b.sb._nextBlockedReason()).toMatch(/上次测试失败/);
    b.sb.voiceEngineNext();
    expect(b.state.step).toBe(13);

    // 测试成功才放行
    b = build({ tested: true, skipTest: false, testError: '' });
    expect(b.sb._nextBlockedReason()).toBe('');
    b.sb.voiceEngineNext();
    expect(b.state.step).toBe(14);
  });

  test('在线语音：已配置且本地状态检查可用时，未测试也直接进入字幕编辑且不调用真实 TTS', async () => {
    const state = makeState({
      kind: 'ONLINE_SERVICE', engineId: 'minimax-native',
      onlineDetectedAt: Date.now(), tested: false, skipTest: false
    });
    const sb = makeSandbox(state, {
      statusMap: {
        'minimax-native': { configured: true, ready: true, reason: null, verification: 'unverified' }
      }
    });
    const od = await sb.window.voiceEngineDetectOnlineEngine('minimax-native');
    expect(od.available).toBe(true);
    expect(od.verification).toBe('unverified');
    expect(od.verified).toBe(false);
    const ve = state.voiceEngine;
    expect(ve.onlineDetect['minimax-native'].verification).toBe('unverified');
    expect(ve.onlineDetect['minimax-native'].verified).toBe(false);
    expect(sb._nextBlockedReason()).toBe('');
    const callsBefore = sb._apiCalls.slice();
    sb.voiceEngineNext();
    expect(state.step).toBe(14);
    expect(sb._apiCalls.filter((c) => c.indexOf('test-generate:') === 0).length).toBe(0);
    expect(sb._apiCalls.slice(callsBefore).filter((c) => c.indexOf('test-generate:') === 0).length).toBe(0);
    expect(ve.tested).toBe(false);
  });

  test('在线语音：后端验证状态为 verified 时保留 verified 映射', async () => {
    const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'minimax-native', onlineDetectedAt: Date.now() });
    const sb = makeSandbox(state, {
      statusMap: {
        'minimax-native': { configured: true, ready: true, reason: null, verification: 'verified' }
      }
    });
    const od = await sb.window.voiceEngineDetectOnlineEngine('minimax-native');
    expect(od.available).toBe(true);
    expect(od.verified).toBe(true);
    expect(od.verification).toBe('verified');
  });

  test('在线语音：未配置/凭据无效/Scope 不匹配/Policy 拒绝/凭据吊销/陈旧均继续拦截下一步', async () => {
    const cases = [
      { configured: false, ready: false, reason: 'no-api-key' },
      { configured: true, ready: false, reason: 'invalid_credential_ref' },
      { configured: true, ready: false, reason: 'scope_mismatch' },
      { configured: true, ready: false, reason: 'policy_denied' },
      { configured: true, ready: false, reason: 'credential_revoked' }
    ];
    for (const st of cases) {
      const state = makeState({ kind: 'ONLINE_SERVICE', engineId: 'minimax-native', onlineDetectedAt: Date.now(), tested: true });
      const sb = makeSandbox(state, { statusMap: { 'minimax-native': st } });
      const od = await sb.window.voiceEngineDetectOnlineEngine('minimax-native');
      expect(od.available).toBe(false);
      expect(sb._nextBlockedReason()).not.toBe('');
      sb.voiceEngineNext();
      expect(state.step).toBe(13);
      expect(sb._apiCalls.filter((c) => c.indexOf('test-generate:') === 0).length).toBe(0);
    }

    // 检测结果陈旧时同样拦截
    const state2 = makeState({
      kind: 'ONLINE_SERVICE', engineId: 'minimax-native',
      onlineDetect: { 'minimax-native': { engineId: 'minimax-native', available: true, code: 'configured', reason: '已配置', stale: true, verified: false, verification: 'unverified' } },
      onlineDetectedAt: Date.now()
    });
    const sb2 = makeSandbox(state2);
    const ve2 = state2.voiceEngine;
    ve2.modeDetect = sb2._veModeDetectInfo(ve2);
    sb2._veMode = ve2.modeDetect;
    expect(sb2._nextBlockedReason()).not.toBe('');
    sb2.voiceEngineNext();
    expect(state2.step).toBe(13);
  });

  test('字幕编辑页徽章：在线已配置未验证不伪称已测试，verified 才显示已验证', () => {
    const start = scriptSrc.indexOf('var _veOnlineOdHere =');
    expect(start).toBeGreaterThan(-1);
    const end = scriptSrc.indexOf("ctrl.innerHTML = ''", start);
    expect(end).toBeGreaterThan(start);
    const snippet = scriptSrc.slice(start, end);

    function badgeFor(ve) {
      const sb = {
        esc: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
        ve
      };
      vm.createContext(sb);
      vm.runInContext(snippet + '\nthis.__badge = _engineBadge;', sb);
      return sb.__badge;
    }

    const unverified = badgeFor({
      kind: 'ONLINE_SERVICE', engineId: 'minimax-native', tested: false, skipTest: false,
      onlineDetect: { 'minimax-native': { available: true, stale: false, verified: false, verification: 'unverified' } }
    });
    expect(unverified).toContain('minimax-native 已配置 · 未验证');
    expect(unverified).not.toContain('已测试');

    const verified = badgeFor({
      kind: 'ONLINE_SERVICE', engineId: 'minimax-native', tested: false, skipTest: false,
      onlineDetect: { 'minimax-native': { available: true, stale: false, verified: true, verification: 'verified' } }
    });
    expect(verified).toContain('minimax-native 已配置 · 已验证');
    expect(verified).not.toContain('已测试');

    const localSkipped = badgeFor({ kind: 'LOCAL_MODEL', engineId: 'xtts-v2', tested: false, skipTest: true });
    expect(localSkipped).toContain('未验证');
    expect(localSkipped).not.toContain('已测试');
  });
});
