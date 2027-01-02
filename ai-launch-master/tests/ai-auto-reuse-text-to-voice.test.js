'use strict';

// ROKIT-AI-HOMEPAGE-TEXT-AND-VIDEO-VOICE-END-TO-END-FIX-001
// 离线测试：
// 1) 首页文字生成：统一 Managed 凭据可用时 sendChatMsg 不再误报“未配置”；
// 2) Minimax 中国区文本凭据在无显式绑定/迁移的情况下被在线语音自动复用；
// 3) 同供应商/产品/区域/账户/认证匹配规则与 fail-closed；
// 4) 显式无效/撤销/scope 不匹配引用仍 fail-closed，legacy 槽位不被改写；
// 5) 统一配置保存自动纳入兼容语音产品；在线语音 UI 精简静态约束。
// 全部使用临时 SQLite + 内存凭据后端 + 假 HTTP 适配器；不联网、不读写真实密钥。

const fs = require('fs');
const path = require('path');
const catalog = require('../electron/ai/capability-catalog');
const { createEnv } = require('./helpers/ai-credential-fixture');
const credentials = require('../electron/voice/credentials');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const p2 = require('./helpers/voice-phase2b-fixtures');

const ROOT = path.resolve(__dirname, '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const scriptBlocks = INDEX.match(/<script>([\s\S]*?)<\/script>/g) || [];
const scriptSrc = (scriptBlocks[scriptBlocks.length - 1] || '').replace(/<\/?script>/g, '');

const CN_SECRET = 'sk-test-minimax-cn-autoreuse-0123456789abcdef';
const GLOBAL_SECRET = 'sk-test-minimax-global-autoreuse-9876543210fedcba';
const LEGACY_CN_KEY = 'mock-legacy-minimax-cn-key-autoreuse-0002';

const CAP_LLM_CN = 'llm:minimax-cn.chat';
const CAP_LLM_GLOBAL = 'llm:minimax.chat';
const CAP_TTS_CN = 'tts:minimax-native-cn.content';
const PROVIDER_CN = 'minimax-native-cn';
const PRODUCT_LLM_CN = 'minimax-cn-chat';
const PRODUCT_TTS_CN = 'minimax-t2a-v2-cn';
const PRODUCT_LLM_GLOBAL = 'minimax-openai-chat';

const PROFILE_CN_HTTP = 'minimax-cn-t2a-v2-http-v1';
const CTX_CN_HTTP = { region: 'cn', endpointProfileId: PROFILE_CN_HTTP, endpointHost: 'api.minimax.cn' };

function cnHttpConfig(overrides) {
  return Object.assign({
    region: 'cn',
    workspaceId: '',
    modelId: 'speech-2.8-hd',
    voiceId: 'male-qn-qingse',
    format: 'mp3',
    sampleRate: 32000
  }, overrides || {});
}

function httpJson(payload, statusCode) {
  return {
    statusCode: statusCode || 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(payload), 'utf8'),
    url: 'https://mock.invalid/',
    attempts: 1
  };
}

function miniMaxSuccess() {
  const audio = p2.makeMp3(10, 3);
  return {
    data: { audio: audio.toString('hex'), status: 2 },
    extra_info: { audio_length: 420, audio_size: audio.length, audio_sample_rate: 32000, audio_channels: 1 },
    trace_id: 'trace-cn-autoreuse-1',
    base_resp: { status_code: 0, status_msg: 'success' }
  };
}

function makeMockHttp(state) {
  const st = state || {};
  st.calls = st.calls || [];
  return {
    calls: st.calls,
    state: st,
    request: async function (opts) {
      st.calls.push(opts);
      if (typeof st.onRequest === 'function') await st.onRequest(opts);
      return httpJson(miniMaxSuccess());
    },
    downloadAudio: async function () { throw new Error('not expected'); }
  };
}

function makeTts(env, httpState, options) {
  const o = options || {};
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const http = makeMockHttp(httpState);
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    httpClient: http,
    timeoutMs: o.timeoutMs || 5000
  });
  return { tts: tts, legacyBackend: legacyBackend, legacyCredStore: legacyCredStore, http: http };
}

function readTtsConfig(env) {
  return JSON.parse(fs.readFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), 'utf8'));
}

function readTtsConfigRaw(env) {
  try { return fs.readFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), 'utf8'); } catch (_e) { return ''; }
}

function writeTtsBinding(env, providerId, region, workspaceId) {
  const payload = readTtsConfig(env);
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  payload.providers[providerId].credentialBinding = {
    workspaceId: workspaceId || '',
    region: region,
    updatedAt: new Date(0).toISOString()
  };
  fs.writeFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), JSON.stringify(payload, null, 2), 'utf8');
}

function writeTtsCredentialRef(env, providerId, value) {
  const payload = readTtsConfig(env);
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  payload.providers[providerId].credentialRef = value;
  fs.writeFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), JSON.stringify(payload, null, 2), 'utf8');
}

let opSeq = 0;
async function createCred(env, opts) {
  const o = opts || {};
  opSeq += 1;
  return env.service.secretInput({
    action: 'create',
    capabilityId: o.capabilityId,
    newSecret: o.secret,
    productScopeConfirm: o.products,
    scope: o.scope,
    opId: o.opId || ('op_auto_' + opSeq)
  });
}

async function createCnTextCred(env, overrides) {
  const o = overrides || {};
  return createCred(env, {
    capabilityId: CAP_LLM_CN,
    secret: o.secret || CN_SECRET,
    products: o.products || [PRODUCT_LLM_CN, PRODUCT_TTS_CN],
    scope: { region: o.region || 'cn', accountType: o.accountType || 'payg' }
  });
}

// ---------------------------------------------------------------------------
// index.html 函数抽取
// ---------------------------------------------------------------------------
function pickFunction(name, src) {
  const code = src || scriptSrc;
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'm');
  const m = code.match(re);
  if (!m) throw new Error('未找到函数: ' + name);
  const startIdx = m.index;
  const before = code.slice(Math.max(0, startIdx - 12), startIdx);
  const isAsync = /async\s+$/.test(before);
  let i = code.indexOf('{', startIdx);
  if (i < 0) throw new Error('函数 ' + name + ' 没有花括号');
  let depth = 1;
  i++;
  while (i < code.length && depth > 0) {
    const ch = code[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return (isAsync ? 'async ' : '') + code.slice(startIdx, i);
}

function pickWindowFn(name, src) {
  const code = src || scriptSrc;
  const re = new RegExp('window\\.' + name + '\\s*=\\s*(async\\s+)?function\\s*\\(', 'm');
  const m = code.match(re);
  if (!m) throw new Error('未找到 window.' + name);
  const fnStart = code.indexOf('function', m.index);
  let i = code.indexOf('{', fnStart);
  if (i < 0) throw new Error('window.' + name + ' 没有花括号');
  let depth = 1;
  i++;
  while (i < code.length && depth > 0) {
    const ch = code[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  const expr = code.slice(fnStart, i);
  return (m[1] ? 'async ' : '') + expr;
}

function pickArrayVar(name) {
  const re = new RegExp('var\\s+' + name + '\\s*=\\s*\\[', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('未找到数组变量: ' + name);
  const start = scriptSrc.indexOf('[', m.index);
  let depth = 0;
  for (let i = start; i < scriptSrc.length; i++) {
    const ch = scriptSrc[i];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return scriptSrc.slice(start, i + 1);
    }
  }
  throw new Error('数组变量未闭合: ' + name);
}

function pickIssuerMapExpr() {
  const re = /var\s+_VE_TEXT_PROVIDER_ISSUER\s*=\s*(\{[\s\S]*?\});/;
  const m = scriptSrc.match(re);
  if (!m) throw new Error('未找到 _VE_TEXT_PROVIDER_ISSUER');
  return m[1];
}

function makeEl(id) {
  const classes = new Set();
  const el = {
    id: id,
    value: '',
    innerHTML: '',
    textContent: '',
    disabled: false,
    style: {},
    classList: {
      add: function () { Array.prototype.forEach.call(arguments, function (c) { classes.add(c); }); },
      remove: function () { Array.prototype.forEach.call(arguments, function (c) { classes.delete(c); }); },
      contains: function (c) { return classes.has(c); }
    },
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    focus: function () {},
    scrollIntoView: function () {},
    addEventListener: function () {},
    contains: function () { return false; }
  };
  return el;
}

function createHomeHarness(api, settingsOverride) {
  const elements = new Map();
  function getEl(id) {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  }
  const document = {
    getElementById: getEl,
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    addEventListener: function () {}
  };
  const state = {
    settings: Object.assign({
      provider: 'minimax-cn',
      base_url: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M2',
      hasApiKey: false
    }, settingsOverride || {}),
    messages: [],
    chatContext: [],
    _chatEpoch: 0,
    _chatSending: false,
    _cfgAdvanced: {}
  };
  const pushes = [];
  const window = { api: api };
  const src = 'var _VE_TEXT_PROVIDER_ISSUER = ' + pickIssuerMapExpr() + ';\n' +
    pickFunction('_aiHasUsableManagedTextCredential') + '\n' +
    'window.sendChatMsg = ' + pickWindowFn('sendChatMsg') + ';';
  const factory = new Function(
    'window', 'document', 'state', 'toast', 'renderFlow', 'pushAI', 'pushUser',
    'cleanAiError', 'setChatSending', 'hideSlashPop', '_SLASH_CMDS',
    src + '\nreturn { helper: _aiHasUsableManagedTextCredential };'
  );
  const out = factory(
    window, document, state,
    function () {},
    function () {},
    function (t) { pushes.push({ role: 'ai', text: t }); },
    function (t) { pushes.push({ role: 'user', text: t }); },
    function (e) { return String((e && e.message) || e || 'error'); },
    function (busy) { state._chatSending = !!busy; },
    function () {},
    []
  );
  return {
    window: window,
    document: document,
    state: state,
    pushes: pushes,
    getEl: getEl,
    helper: out.helper,
    sendChatMsg: window.sendChatMsg
  };
}

// ---------------------------------------------------------------------------
// 1. 首页文字生成
// ---------------------------------------------------------------------------
describe('首页文字生成 · 统一 Managed 凭据可用性判定', function () {
  it('Minimax 中国区 Managed 文本凭据可用时 sendChatMsg 放行并调用 window.api.generate', async function () {
    const calls = { status: [], generate: 0 };
    const api = {
      secretsStatus: async function () { return { hasNative: true, hasApiKey: false }; },
      aiCredentialStatus: async function (req) {
        calls.status.push(req);
        return { ok: true, blocking: false, credentialSource: 'registry-binding', reasonCode: null };
      },
      generate: async function (req) {
        calls.generate += 1;
        return 'pong';
      }
    };
    const h = createHomeHarness(api);
    h.getEl('chatInput').value = '你好';
    await h.sendChatMsg();
    expect(calls.status.length).toBe(1);
    expect(calls.status[0]).toEqual({ capabilityId: 'llm:minimax-cn.chat', context: {} });
    expect(calls.generate).toBe(1);
    expect(h.state.messages[h.state.messages.length - 1].text).toBe('pong');
    expect(h.pushes.some(function (p) { return /尚未配置/.test(p.text || ''); })).toBe(false);
  });

  it('Managed 凭据被阻止（blocking=true）时仍提示未配置，不调用 generate', async function () {
    const calls = { generate: 0 };
    const api = {
      secretsStatus: async function () { return { hasApiKey: false }; },
      aiCredentialStatus: async function () { return { ok: true, blocking: true, reasonCode: 'credential_revoked' }; },
      generate: async function () { calls.generate += 1; return 'should not'; }
    };
    const h = createHomeHarness(api);
    h.getEl('chatInput').value = '你好';
    await h.sendChatMsg();
    expect(calls.generate).toBe(0);
    expect(h.pushes.some(function (p) { return /尚未配置 AI 模型 API Key/.test(p.text || ''); })).toBe(true);
  });

  it('aiCredentialStatus 抛错/缺失或自定义供应商未映射时安全回落，不误放行', async function () {
    const throwingApi = {
      secretsStatus: async function () { return { hasApiKey: false }; },
      aiCredentialStatus: async function () { throw new Error('ipc down'); },
      generate: async function () { throw new Error('should not'); }
    };
    const h1 = createHomeHarness(throwingApi);
    expect(await h1.helper()).toBe(false);
    expect(h1.pushes.length).toBe(0);

    const missingApi = {
      secretsStatus: async function () { return { hasApiKey: false }; },
      generate: async function () { throw new Error('should not'); }
    };
    const h2 = createHomeHarness(missingApi);
    expect(await h2.helper()).toBe(false);

    const calls = { status: 0 };
    const customApi = {
      secretsStatus: async function () { return { hasApiKey: false }; },
      aiCredentialStatus: async function () { calls.status += 1; return { ok: true, blocking: false }; },
      generate: async function () { return 'x'; }
    };
    const h3 = createHomeHarness(customApi, { provider: 'custom', base_url: 'https://my-proxy.example/v1' });
    expect(await h3.helper()).toBe(false);
    expect(calls.status).toBe(0);
  });

  it('旧配置 hasApiKey=true 仍直接放行且不调用 aiCredentialStatus；Minimax 全球区映射到 llm:minimax.chat', async function () {
    const calls = { status: 0, generate: 0 };
    const api = {
      secretsStatus: async function () { return { hasApiKey: false }; },
      aiCredentialStatus: async function (req) {
        calls.status += 1;
        expect(req).toEqual({ capabilityId: 'llm:minimax.chat', context: {} });
        return { ok: true, blocking: false };
      },
      generate: async function () { calls.generate += 1; return 'legacy ok'; }
    };
    const h = createHomeHarness(api, { provider: 'minimax', hasApiKey: true });
    h.getEl('chatInput').value = 'hi';
    await h.sendChatMsg();
    expect(calls.generate).toBe(1);
    expect(calls.status).toBe(0);

    const api2 = {
      secretsStatus: async function () { return { hasApiKey: false }; },
      aiCredentialStatus: async function (req) { calls.status += 1; expect(req.capabilityId).toBe('llm:minimax.chat'); return { ok: true, blocking: false }; },
      generate: async function () { calls.generate += 1; return 'global ok'; }
    };
    const h2 = createHomeHarness(api2, { provider: 'minimax' });
    expect(await h2.helper()).toBe(true);
  });

  it('sendChatMsg 源码在 legacy secretsStatus 检查失败后接入 Managed 判定（防回归）', function () {
    expect(scriptSrc).toMatch(/if\(!hasKey && typeof _aiHasUsableManagedTextCredential==='function'\)\{/);
    expect(scriptSrc).toMatch(/window\.api\.aiCredentialStatus\(\{ capabilityId: 'llm:' \+ provider \+ '\.chat', context: \{\} \}\)/);
  });
});

// ---------------------------------------------------------------------------
// 2. Minimax 中国区凭据自动复用（Resolver / Service / online TTS）
// ---------------------------------------------------------------------------
describe('自动复用 · Minimax 中国区文本凭据 → 在线语音', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('无显式绑定/迁移时 service.consumerStatus/preview/resolveForUse 自动复用同供应商凭据且不创建绑定、不复制密钥', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const created = await createCnTextCred(env);
    expect(created.ok).toBe(true);
    expect(created.credentialId).toBeTruthy();
    const credId = created.credentialId;

    const bindingsBefore = env.registry.listBindings({});
    const credsBefore = env.registry.listCredentials({});
    expect(env.registry.getBinding('voice:minimax-native-cn', CAP_TTS_CN)).toBeNull();
    expect(env.registry.listCredentials({ issuer: 'minimax-cn', status: 'active' }).length).toBe(1);

    const pv = env.service.preview({
      capabilityId: CAP_TTS_CN,
      context: CTX_CN_HTTP,
      providerAuthScheme: 'bearer',
      allowPilotLegacyFallback: true
    });
    expect(pv.ok).toBe(true);
    expect(pv.credentialSource).toBe('auto-reuse');
    expect(pv.credentialRef).toEqual({ credentialId: credId, issuer: 'minimax-cn' });
    expect(JSON.stringify(pv)).not.toContain(CN_SECRET);

    const st = env.service.consumerStatus({
      capabilityId: CAP_TTS_CN,
      providerAuthScheme: 'bearer',
      includeLegacyStatus: true,
      legacyStatus: { configured: false }
    }, CTX_CN_HTTP);
    expect(st.ok).toBe(true);
    expect(st.blocking).toBe(false);
    expect(st.credentialSource).toBe('auto-reuse');
    expect(st.credentialRef).toEqual({ credentialId: credId, issuer: 'minimax-cn' });
    expect(st.credentialRefState).toBe('absent');
    expect(JSON.stringify(st)).not.toContain(CN_SECRET);

    let leasesDuring = 0;
    const resolved = await env.service.resolveForUse({
      capabilityId: CAP_TTS_CN,
      context: CTX_CN_HTTP,
      providerAuthScheme: 'bearer',
      allowPilotLegacyFallback: true,
      requestKind: 'voice-online-synthesize'
    });
    expect(resolved.ok).toBe(true);
    expect(resolved.credentialSource).toBe('auto-reuse');
    expect(resolved.credentialId).toBe(credId);
    expect(resolved.secretValue).toBe(CN_SECRET);
    expect(Object.keys(resolved)).not.toContain('secretValue');
    expect(JSON.stringify(resolved)).not.toContain(CN_SECRET);
    leasesDuring = env.leaseManager.listValidLeases(credId, env.clock.iso()).length;
    expect(leasesDuring).toBe(1);
    await resolved.release();
    expect(env.leaseManager.listValidLeases(credId, env.clock.iso()).length).toBe(0);

    // 自动复用不新增凭据/绑定/明文副本。
    expect(env.registry.listCredentials({}).length).toBe(credsBefore.length);
    expect(env.registry.listBindings({}).length).toBe(bindingsBefore.length);
    expect(env.registry.getBinding('voice:minimax-native-cn', CAP_TTS_CN)).toBeNull();

    // 文本能力本身仍可正常使用该凭据。
    const textPv = env.service.preview({
      capabilityId: CAP_LLM_CN,
      credentialRef: { credentialId: credId, issuer: 'minimax-cn' },
      providerId: 'minimax-cn'
    });
    expect(textPv.ok).toBe(true);
  });

  it('订阅账户类型同样自动复用成功', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const created = await createCnTextCred(env, { accountType: 'subscription' });
    expect(created.ok).toBe(true);
    const pv = env.service.preview({
      capabilityId: CAP_TTS_CN,
      context: CTX_CN_HTTP,
      providerAuthScheme: 'bearer',
      allowPilotLegacyFallback: true
    });
    expect(pv.ok).toBe(true);
    expect(pv.credentialSource).toBe('auto-reuse');
    expect(pv.credentialRef.credentialId).toBe(created.credentialId);
  });

  it('在线语音服务状态 ready、generateLegacy 走自动复用凭据并持有/释放租约，密钥不落盘不泄露', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const httpState = {};
    const made = makeTts(env, httpState, { timeoutMs: 5000 });
    const saved = await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    expect(saved.ok).toBe(true);

    const created = await createCnTextCred(env);
    expect(created.ok).toBe(true);
    const credId = created.credentialId;

    const status = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(status.ready).toBe(true);
    expect(status.reason).toBeNull();
    expect(status.credentialSource).toBe('auto-reuse');
    expect(status.aiCredential && status.aiCredential.credentialRef).toEqual({ credentialId: credId, issuer: 'minimax-cn' });
    // 自动复用不得把引用写入配置（配置中无 credentialRef / credentialRefCleared）。
    const cfg = readTtsConfig(env);
    const rec = (cfg.providers || {})[PROVIDER_CN] || {};
    expect(Object.prototype.hasOwnProperty.call(rec, 'credentialRef')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(rec, 'credentialRefCleared')).toBe(false);
    expect(readTtsConfigRaw(env)).not.toContain(CN_SECRET);

    await made.legacyCredStore.setApiKey(PROVIDER_CN, LEGACY_CN_KEY);
    const legacyKeyBefore = made.legacyBackend.map.get('voice-cred:' + PROVIDER_CN + ':api-key');
    made.legacyBackend.calls.length = 0;
    httpState.calls.length = 0;

    httpState.onRequest = async function () {
      httpState.leasesDuring = env.leaseManager.listValidLeases(credId, env.clock.iso()).length;
      httpState.authDuring = clockAuthHeader(httpState.calls);
    };
    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: '你好，语音合成' } });
    expect(out.ok).toBe(true);
    expect(out.audioBytes).toBeGreaterThan(0);
    expect(httpState.calls.length).toBe(1);
    expect(httpState.calls[0].url).toBe('https://api.minimax.cn/v1/t2a_v2');
    expect(httpState.calls[0].headers.Authorization).toBe('Bearer ' + CN_SECRET);
    expect(httpState.leasesDuring).toBe(1);
    expect(JSON.stringify(out)).not.toContain(CN_SECRET);
    expect(readTtsConfigRaw(env)).not.toContain(CN_SECRET);
    expect(env.leaseManager.listValidLeases(credId, env.clock.iso()).length).toBe(0);

    // 旧语音槽位原样保留，自动复用过程中不写入/删除旧槽位。
    expect(made.legacyBackend.map.get('voice-cred:' + PROVIDER_CN + ':api-key')).toBe(legacyKeyBefore);
    expect(made.legacyBackend.map.get('voice-cred:' + PROVIDER_CN + ':api-key')).toBe(LEGACY_CN_KEY);
    const mutations = made.legacyBackend.calls.filter(function (c) { return c.op === 'set' || c.op === 'delete'; });
    expect(mutations).toEqual([]);
    expect(env.registry.listCredentials({ issuer: 'minimax-cn', status: 'active' }).length).toBe(1);
    expect(env.registry.getBinding('voice:minimax-native-cn', CAP_TTS_CN)).toBeNull();
  });

  it('无托管候选时回退旧语音槽位不动；存在自动复用候选时优先托管凭据且旧槽位保留', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const httpState = {};
    const made = makeTts(env, httpState, { timeoutMs: 5000 });
    await made.legacyCredStore.setApiKey(PROVIDER_CN, LEGACY_CN_KEY);
    const savedLegacy = await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    expect(savedLegacy.ok).toBe(true);
    // 模拟 Phase 2C 之前已持久化旧绑定的配置（不迁移、不新建托管凭据）。
    writeTtsBinding(env, PROVIDER_CN, 'cn', '');

    const legacyStatus = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(legacyStatus.ready).toBe(true);
    expect(legacyStatus.credentialSource).toBe('legacy-compat');
    const legacyOut = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: '旧槽位' } });
    expect(legacyOut.ok).toBe(true);
    expect(httpState.calls[httpState.calls.length - 1].headers.Authorization).toBe('Bearer ' + LEGACY_CN_KEY);

    const created = await createCnTextCred(env);
    expect(created.ok).toBe(true);
    const managedStatus = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(managedStatus.ready).toBe(true);
    expect(managedStatus.credentialSource).toBe('auto-reuse');
    httpState.calls.length = 0;
    const managedOut = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: '托管优先' } });
    expect(managedOut.ok).toBe(true);
    expect(httpState.calls[0].headers.Authorization).toBe('Bearer ' + CN_SECRET);
    expect(made.legacyBackend.map.get('voice-cred:' + PROVIDER_CN + ':api-key')).toBe(LEGACY_CN_KEY);
  });
});

function clockAuthHeader(calls) {
  const last = calls[calls.length - 1];
  return last && last.headers ? last.headers.Authorization : null;
}

// ---------------------------------------------------------------------------
// 3. Fail-closed 矩阵
// ---------------------------------------------------------------------------
describe('自动复用 · 不匹配与失效引用 fail-closed', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('不同供应商（Global 凭据）不跨 issuer 复用；显式跨 issuer 引用也失败且不发请求', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const httpState = {};
    const made = makeTts(env, httpState);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    const globalCred = await createCred(env, {
      capabilityId: CAP_LLM_GLOBAL,
      secret: GLOBAL_SECRET,
      products: [PRODUCT_LLM_GLOBAL],
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(globalCred.ok).toBe(true);

    const status = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(status.ready).toBe(false);
    expect(status.credentialSource).not.toBe('auto-reuse');
    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'cross issuer' } });
    expect(out.ok).toBe(false);
    expect(httpState.calls.length).toBe(0);
    expect(JSON.stringify(out)).not.toContain(GLOBAL_SECRET);

    // 显式跨 issuer 引用：直接 issuer_mismatch fail-closed。
    expect(made.tts.setCredentialRef(PROVIDER_CN, { credentialId: globalCred.credentialId, issuer: 'minimax-global' }).ok).toBe(true);
    const badStatus = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(badStatus.ready).toBe(false);
    expect(badStatus.reason).toBe('issuer_mismatch');
    const denied = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'explicit cross issuer' } });
    expect(denied.ok).toBe(false);
    expect(denied.providerCode).toBe('issuer_mismatch');
    expect(httpState.calls.length).toBe(0);
  });

  it('同 issuer 候选但产品范围未覆盖核对产品时 fail-closed 且不回退 legacy 槽位', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const httpState = {};
    const made = makeTts(env, httpState);
    await made.legacyCredStore.setApiKey(PROVIDER_CN, LEGACY_CN_KEY);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    const created = await createCnTextCred(env, { products: [PRODUCT_LLM_CN] });
    expect(created.ok).toBe(true);

    const status = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(status.ready).toBe(false);
    expect(status.credentialSource).toBe('auto-reuse');
    expect(status.reason).toBe('scope_mismatch');
    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'missing product' } });
    expect(out.ok).toBe(false);
    expect(out.providerCode).toBe('scope_mismatch');
    expect(httpState.calls.length).toBe(0);
    expect(made.legacyBackend.map.get('voice-cred:' + PROVIDER_CN + ':api-key')).toBe(LEGACY_CN_KEY);
  });

  it('区域不匹配、账户类型未确认、认证方案不匹配均 fail-closed', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();

    // 区域：凭据为 cn，语音上下文为 cn-north（两者都在能力允许区域内，但彼此不一致）。
    const regionCred = await createCnTextCred(env, { region: 'cn' });
    expect(regionCred.ok).toBe(true);
    const regionPv = env.service.preview({
      capabilityId: CAP_TTS_CN,
      context: { region: 'cn-north', endpointProfileId: PROFILE_CN_HTTP, endpointHost: 'api.minimax.cn' },
      providerAuthScheme: 'bearer', allowPilotLegacyFallback: true
    });
    expect(regionPv.ok).toBe(false);
    expect(regionPv.credentialSource).toBe('auto-reuse');
    expect(regionPv.reasonCode).toBe('scope_mismatch');
    expect(regionPv.scopeDetail.field).toBe('region');
    await env.service.revoke({ credentialId: regionCred.credentialId, opId: 'op_rev_region' });

    // 账户类型：llm 能力允许 unknown，语音能力要求 payg/subscription。
    const unknownCred = await createCnTextCred(env, { accountType: 'unknown' });
    expect(unknownCred.ok).toBe(true);
    const accountPv = env.service.preview({
      capabilityId: CAP_TTS_CN, context: CTX_CN_HTTP,
      providerAuthScheme: 'bearer', allowPilotLegacyFallback: true
    });
    expect(accountPv.ok).toBe(false);
    expect(accountPv.reasonCode).toBe('account_type_unconfirmed');
    await env.service.revoke({ credentialId: unknownCred.credentialId, opId: 'op_rev_account' });

    // 认证方案：Provider 最终认证方式与凭据/能力不一致。
    const authCred = await createCnTextCred(env);
    expect(authCred.ok).toBe(true);
    const authPv = env.service.preview({
      capabilityId: CAP_TTS_CN, context: CTX_CN_HTTP,
      providerAuthScheme: 'x-api-key', allowPilotLegacyFallback: true
    });
    expect(authPv.ok).toBe(false);
    expect(authPv.reasonCode).toBe('auth_scheme_mismatch');
    const authResolve = await env.service.resolveForUse({
      capabilityId: CAP_TTS_CN, context: CTX_CN_HTTP,
      providerAuthScheme: 'x-api-key', allowPilotLegacyFallback: true
    });
    expect(authResolve.ok).toBe(false);
    expect(authResolve.reasonCode).toBe('auth_scheme_mismatch');
    expect(env.leaseManager.listValidLeases(authCred.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('存在多个可自动复用候选时返回 auto_reuse_ambiguous 并 fail-closed', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const httpState = {};
    const made = makeTts(env, httpState);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    await made.legacyCredStore.setApiKey(PROVIDER_CN, LEGACY_CN_KEY);
    const c1 = await createCnTextCred(env, { secret: 'sk-test-multicred-one-0123456789abcdef' });
    const c2 = await createCnTextCred(env, { secret: 'sk-test-multicred-two-9876543210fedcba' });
    expect(c1.ok).toBe(true);
    expect(c2.ok).toBe(true);

    const status = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(status.ready).toBe(false);
    expect(status.reason).toBe('auto_reuse_ambiguous');
    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'ambiguous' } });
    expect(out.ok).toBe(false);
    expect(out.providerCode).toBe('auto_reuse_ambiguous');
    expect(httpState.calls.length).toBe(0);
  });

  it('显式无效引用仍 fail-closed；显式已撤销引用仍 fail-closed；显式 scope 不匹配引用仍 fail-closed', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const httpState = {};
    const made = makeTts(env, httpState);
    await made.legacyCredStore.setApiKey(PROVIDER_CN, LEGACY_CN_KEY);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });

    // 1) 显式无效引用（格式非法）。
    writeTtsCredentialRef(env, PROVIDER_CN, { credentialId: '', issuer: 'minimax-cn' });
    let st = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(st.ready).toBe(false);
    expect(st.reason).toBe('invalid_credential_ref');
    let out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'invalid ref' } });
    expect(out.ok).toBe(false);
    expect(out.providerCode).toBe('invalid_credential_ref');
    expect(httpState.calls.length).toBe(0);

    // 2) 显式引用指向已撤销凭据。
    const ttsCred = await createCred(env, {
      capabilityId: CAP_TTS_CN,
      secret: CN_SECRET,
      products: [PRODUCT_TTS_CN],
      scope: { region: 'cn', accountType: 'payg' }
    });
    expect(ttsCred.ok).toBe(true);
    const rv = await env.service.revoke({ credentialId: ttsCred.credentialId, opId: 'op_rev_explicit' });
    expect(rv.ok).toBe(true);
    expect(made.tts.setCredentialRef(PROVIDER_CN, { credentialId: ttsCred.credentialId, issuer: 'minimax-cn' }).ok).toBe(true);
    st = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(st.ready).toBe(false);
    expect(st.reason).toBe('credential_revoked');
    out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'revoked ref' } });
    expect(out.ok).toBe(false);
    expect(out.providerCode).toBe('credential_revoked');
    expect(httpState.calls.length).toBe(0);

    // 3) 显式引用有效凭据但作用域缺少语音产品。
    const scopeCred = await createCnTextCred(env, { products: [PRODUCT_LLM_CN] });
    expect(scopeCred.ok).toBe(true);
    expect(made.tts.setCredentialRef(PROVIDER_CN, { credentialId: scopeCred.credentialId, issuer: 'minimax-cn' }).ok).toBe(true);
    st = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(st.ready).toBe(false);
    expect(st.reason).toBe('scope_mismatch');
    out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'scope mismatch ref' } });
    expect(out.ok).toBe(false);
    expect(out.providerCode).toBe('scope_mismatch');
    expect(httpState.calls.length).toBe(0);
    expect(JSON.stringify(out)).not.toContain(CN_SECRET);
  });

  it('能力目录：Minimax 文本能力允许 payg/subscription/unknown，reusable 保持 false，目录计数不漂移', function () {
    expect(catalog.assertCatalogIntegrity()).toEqual({ ok: true, issues: [] });
    for (const capId of ['llm:minimax.chat', CAP_LLM_CN]) {
      const cap = catalog.getCapability(capId);
      expect(cap.requirements.allowedAccountTypes).toEqual(['payg', 'subscription', 'unknown']);
      expect(cap.reusable).toBe(false);
    }
    expect(catalog.listCapabilities().length).toBe(51);
    expect(catalog.listCapabilities({ pilotOnly: true }).length).toBe(19);
    const cnTts = catalog.getCapability(CAP_TTS_CN);
    expect(cnTts.reusable).toBe(true);
    expect(cnTts.requirements.allowedAccountTypes).toEqual(['payg', 'subscription']);
  });
});

// ---------------------------------------------------------------------------
// 4. 统一配置保存自动纳入兼容语音产品 + 在线语音 UI 精简
// ---------------------------------------------------------------------------
describe('统一 AI 配置与在线语音 UI 精简（静态/沙箱）', function () {
  it('_aiUnifiedAutoReuseProducts 仅纳入同 issuer/同认证/区域与 Workspace 兼容为可复用的语音产品，不重复', function () {
    const src = pickFunction('_aiUnifiedAutoReuseProducts');
    const speechCaps = [
      { capabilityId: CAP_TTS_CN, issuer: 'minimax-cn', apiProduct: PRODUCT_TTS_CN, reusable: true, authScheme: 'bearer', authAdapter: 'bearer', requirements: { regions: ['cn', 'cn-north'], workspaceRequired: false } },
      { capabilityId: 'tts:minimax-native-cn-ws.content', issuer: 'minimax-cn', apiProduct: 'minimax-t2a-v2-ws-cn', reusable: true, authScheme: 'bearer', authAdapter: 'bearer', requirements: { regions: ['cn', 'cn-north'], workspaceRequired: false } },
      { capabilityId: 'tts:minimax-native.content', issuer: 'minimax-global', apiProduct: 'minimax-t2a-v2', reusable: true, authScheme: 'bearer', authAdapter: 'bearer', requirements: { regions: ['global'], workspaceRequired: false } },
      { capabilityId: 'tts:minimax-native.design', issuer: 'minimax-cn', apiProduct: 'minimax-voice-design', reusable: false, authScheme: 'bearer', authAdapter: 'bearer', requirements: { regions: ['cn'] } },
      { capabilityId: 'tts:aliyun-qwen.content', issuer: 'aliyun-bailian', apiProduct: 'bailian-qwen-tts', reusable: true, authScheme: 'bearer', authAdapter: 'bearer', requirements: { regions: ['cn-beijing'], workspaceRequired: true } }
    ];
    const fn = new Function('_aiUnifiedSpeechCaps', 'return ' + src + ';')(function () { return speechCaps; });

    const textCap = {
      capabilityId: CAP_LLM_CN, surface: 'llm', issuer: 'minimax-cn', apiProduct: PRODUCT_LLM_CN,
      authScheme: 'bearer', authAdapter: 'bearer', requirements: { regions: ['cn'] }
    };
    const products = fn(textCap, 'payg', 'cn', '');
    expect(products).toEqual([PRODUCT_LLM_CN, PRODUCT_TTS_CN, 'minimax-t2a-v2-ws-cn']);
    expect(new Set(products).size).toBe(products.length);

    const aliasCap = {
      capabilityId: 'llm:aliyun.chat', surface: 'llm', issuer: 'aliyun-bailian', apiProduct: 'bailian-chat',
      authScheme: 'bearer', authAdapter: 'bearer', requirements: { regions: ['cn-beijing'] }
    };
    expect(fn(aliasCap, 'payg', 'cn-beijing', '')).toEqual(['bailian-chat']);
    expect(fn(aliasCap, 'payg', 'cn-beijing', 'ws-1')).toEqual(['bailian-chat', 'bailian-qwen-tts']);
  });

  it('统一保存把自动复用产品数组作为 productScopeConfirm 传入，且不复制明文/不写本地存储', function () {
    const start = scriptSrc.indexOf('window.aiUnifiedSaveSecret = function(prefix){');
    expect(start).toBeGreaterThan(0);
    const end = scriptSrc.indexOf('window.aiUnifiedReuseTextToVoice = function', start);
    const slice = scriptSrc.slice(start, end > start ? end : start + 4000);
    expect(slice).toContain('_aiUnifiedAutoReuseProducts(cap, acctVal, regionVal, wsVal)');
    expect(slice).toContain('productScopeConfirm: (autoProducts && autoProducts.length) ? autoProducts : true');
    expect(slice).toContain("secretEl.value = '';");
    expect(slice).toContain('delete payload.newSecret;');
    expect(slice).not.toMatch(/localStorage|sessionStorage/);
  });

  it('在线语音面板保留精简可见信息与单一入口，旧详细/治理/Key 区域隐藏但兼容锚点仍在', function () {
    expect(scriptSrc).toContain('window.voiceOnlineOpenSettings = function(){');
    const openStart = scriptSrc.indexOf('window.voiceOnlineOpenSettings = function(){');
    const openSlice = scriptSrc.slice(openStart, openStart + 700);
    expect(openSlice).toContain('window.openSettings()');
    expect(openSlice).toContain("cfgNavJump('cfg-sec-model')");
    expect(openSlice).toContain('aiUnifiedRefresh');

    expect((scriptSrc.match(/当前语音服务：<b>/g) || []).length).toBeGreaterThanOrEqual(3);
    expect((scriptSrc.match(/<div style="display:none" aria-hidden="true">/g) || []).length).toBeGreaterThanOrEqual(3);
    expect((scriptSrc.match(/'配置 AI 模型与语音'/g) || []).length).toBeGreaterThanOrEqual(3);
    // 兼容锚点仍在（既有 UI/生命周期测试依赖）。
    expect(scriptSrc).toContain('id="veOnlineStateCard"');
    expect(scriptSrc).toContain("_qinp('veQwenApiKey'");
    expect(scriptSrc).toContain("_minp('veMinimaxApiKey'");
    expect(scriptSrc).toContain('onclick="voiceOnlineMinimaxSaveConfig()"');
    expect(scriptSrc).toContain('onclick="voiceOnlineMinimaxClearKey()"');
    expect(scriptSrc).toContain('voiceOnlineGenericSaveConfig');
    expect(scriptSrc).toContain('_veVoiceGovernanceBlock(e)');
    expect(scriptSrc).toContain('_veVoiceReuseBlock(e)');
  });
});
