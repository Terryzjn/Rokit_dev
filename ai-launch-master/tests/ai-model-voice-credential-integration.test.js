'use strict';

// ROKIT-AI-MODEL-VOICE-END-TO-END-INTEGRATION-001 · B/C/D 专项
// 同供应商凭据复用隔离、显式授权绑定、安全输入、在线引擎能力元数据与模拟 TTS 端到端链路。
// 全部离线：临时 SQLite + 内存 OS 凭据后端 + 假 TTS 适配器，不访问真实 API、不读取真实凭据。

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { createEnv } = require('./helpers/ai-credential-fixture');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const credentials = require('../electron/voice/credentials');
const openaiFx = require('./helpers/voice-openai-fixtures');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const LEGACY_KEY = 'sk-legacy-llm-openai-0123456789abcdef';

function fakeCatalog(capture) {
  return {
    resolveConfig: function (cfg) { capture.resolved = cfg; return cfg; },
    createContentAdapter: function (providerId, opts) {
      return {
        synthesize: async function (req) {
          capture.calls.push({ providerId: providerId, req: req });
          capture.keys.push(await opts.credentialStore.getApiKey(providerId));
          if (typeof capture.leaseCheck === 'function') capture.leasesDuringRequest = capture.leaseCheck();
          return {
            providerId: providerId,
            modelId: opts.config.modelId,
            voiceId: opts.config.voiceId,
            audio: {
              kind: 'buffer', buffer: Buffer.from('RIFF-fake-wav', 'utf8'),
              mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 120
            },
            usage: {}
          };
        }
      };
    }
  };
}

function fakeAudioStore() {
  const buf = Buffer.from('RIFF-fake-wav', 'utf8');
  return {
    storeVoiceAudioResult: function () {
      return { audioRef: 'aref_mock_1', storage: 'inline', metadata: { mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 120 } };
    },
    readBuffer: function () { return buf; }
  };
}

function makeTts(env, capture) {
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    catalog: fakeCatalog(capture),
    audioStore: fakeAudioStore()
  });
  return { tts: tts, legacyBackend: legacyBackend, legacyCredStore: legacyCredStore };
}

describe('B/C · 同供应商凭据显式复用与在线语音 Mock 端到端', function () {
  let env;
  let made;

  afterEach(function () {
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
    made = null;
  });

  it('openai 文本配置显式复用为 openai-gpt TTS 凭据：旧槽位保留、绑定语音引用、Mock 合成使用同一凭据', async function () {
    const changes = [];
    env = createEnv({
      startMs: Date.now(),
      legacy: new Map([['llm-api-key', LEGACY_KEY]]),
      onCredentialRefChanged: function (c) {
        changes.push(c);
        if (made && c && c.providerId === 'openai-gpt') made.tts.setCredentialRef(c.providerId, c.credentialRef);
      }
    });
    env.legacyReader.getLlmProviderId = function () { return 'openai'; };
    await env.service.initialize();

    // 初始化不自动迁移/复制旧凭据
    expect(env.service.listCredentials().length).toBe(0);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(LEGACY_KEY);

    const capture = { calls: [], keys: [] };
    made = makeTts(env, capture);
    const saved = await made.tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
    expect(saved.ok).toBe(true);

    // 未确认产品范围时拒绝复用
    const unconfirmed = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key', targetCapabilityId: 'tts:openai-gpt.content'
    });
    expect(unconfirmed.ok).toBe(false);
    expect(unconfirmed.reasonCode).toBe('product_scope_unconfirmed');
    expect(env.service.listCredentials().length).toBe(0);

    const adopted = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key',
      targetCapabilityId: 'tts:openai-gpt.content',
      productScopeConfirm: ['openai-realtime-content-tts'],
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(adopted.ok).toBe(true);
    expect(adopted.credentialId).toBeTruthy();
    expect(adopted.credential.issuer).toBe('openai');
    expect(adopted.legacyRetained).toBe(true);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(LEGACY_KEY);
    expect(env.backend._map.get('Rokit|ai-cred:' + adopted.credentialId + ':v1')).toBe(LEGACY_KEY);
    expect(JSON.stringify(adopted)).not.toContain(LEGACY_KEY);

    // 绑定钩子把非敏感 credentialRef 写入语音配置
    const voiceChange = changes.find(function (c) { return c.capabilityId === 'tts:openai-gpt.content'; });
    expect(voiceChange).toBeTruthy();
    expect(voiceChange.providerId).toBe('openai-gpt');
    expect(voiceChange.credentialRef).toEqual({ credentialId: adopted.credentialId, issuer: 'openai' });
    const status = await made.tts.getProviderStatus('openai-gpt');
    expect(status.ready).toBe(true);
    expect(status.credentialRef).toEqual({ credentialId: adopted.credentialId, issuer: 'openai' });

    // Mock 合成：使用绑定凭据、持有租约、不写旧语音槽位、不泄露密钥
    capture.leaseCheck = function () { return env.leaseManager.listValidLeases(adopted.credentialId, env.clock.iso()); };
    const out = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: '在线语音复用凭据模拟测试' } });
    expect(out.ok).toBe(true);
    expect(out.audioBase64).toBe(Buffer.from('RIFF-fake-wav', 'utf8').toString('base64'));
    expect(capture.calls.length).toBe(1);
    expect(capture.keys[0]).toBe(LEGACY_KEY);
    expect(capture.leasesDuringRequest.length).toBe(1);
    expect(env.leaseManager.listValidLeases(adopted.credentialId, env.clock.iso()).length).toBe(0);
    expect(made.legacyBackend.map.size).toBe(0);
    expect(JSON.stringify(out)).not.toContain(LEGACY_KEY);
    const rawVoiceCfg = fs.readFileSync(path.join(env.tmpDir, 'voice-online-config.json'), 'utf8');
    expect(rawVoiceCfg).not.toContain(LEGACY_KEY);
    expect(rawVoiceCfg).toContain(adopted.credentialId);

    // 撤销后合成失败且不再调用适配器
    const revoked = await env.service.revoke({ credentialId: adopted.credentialId });
    expect(revoked.ok).toBe(true);
    const before = capture.calls.length;
    const failed = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: '撤销后' } });
    expect(failed.ok).toBe(false);
    expect(String(failed.providerCode || '')).toMatch(/credential_|revoked/);
    expect(capture.calls.length).toBe(before);
    expect(JSON.stringify(failed)).not.toContain(LEGACY_KEY);
  });

  it('后端按 issuer 硬隔离：跨供应商、MiniMax 区域错配、火山文本与豆包语音、custom 一律拒绝复用', async function () {
    env = createEnv({ legacy: new Map([['llm-api-key', LEGACY_KEY]]) });
    await env.service.initialize();
    let providerId = 'volcengine';
    env.legacyReader.getLlmProviderId = function () { return providerId; };

    const cases = [
      { provider: 'volcengine', target: 'tts:volc-doubao.content' },
      { provider: 'openai', target: 'tts:google-gemini.content' },
      { provider: 'minimax-cn', target: 'tts:minimax-native.content' },
      { provider: 'custom', target: 'tts:openai-gpt.content' },
      { provider: 'unknown-provider', target: 'tts:openai-gpt.content' },
      { provider: '', target: 'tts:openai-gpt.content' }
    ];
    for (const c of cases) {
      providerId = c.provider;
      const r = await env.service.adoptLegacy({
        sourceKind: 'llm-api-key', targetCapabilityId: c.target, productScopeConfirm: true,
        scope: { accountType: 'unknown', region: 'global' }
      });
      expect(r.ok, c.provider + ' -> ' + c.target).toBe(false);
      expect(r.reasonCode, c.provider + ' -> ' + c.target).toBe('legacy_source_provider_mismatch');
    }
    expect(env.service.listCredentials().length).toBe(0);
    expect(env.backend._map.size).toBe(0);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(LEGACY_KEY);
  });

  it('在线引擎列表为 11 个 pilot 能力附带 issuer/apiProduct/authScheme/endpointProfile，aliyun-minimax 保持非 pilot', function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-online-meta-'));
    try {
      const tts = createOnlineTtsService({
        userDataDir: dir,
        credentialStore: credentials.createVoiceCredentialStore({ backend: credentials.createMemoryBackend() })
      });
      const engines = tts.listOnlineEngines();
      const expected = {
        'openai-gpt': ['tts:openai-gpt.content', 'openai'],
        'google-gemini': ['tts:google-gemini.content', 'google-ai-studio'],
        'deepseek': ['tts:deepseek.content', 'deepseek'],
        'aliyun-qwen': ['tts:aliyun-qwen.content', 'aliyun-bailian'],
        'aliyun-cosyvoice': ['tts:aliyun-cosyvoice.content', 'aliyun-bailian'],
        'minimax-native': ['tts:minimax-native.content', 'minimax-global'],
        'minimax-native-cn': ['tts:minimax-native-cn.content', 'minimax-cn'],
        'minimax-native-ws': ['tts:minimax-native-ws.content', 'minimax-global'],
        'minimax-native-cn-ws': ['tts:minimax-native-cn-ws.content', 'minimax-cn'],
        'volc-doubao': ['tts:volc-doubao.content', 'volcengine-doubao-voice'],
        'siliconflow': ['tts:siliconflow.content', 'siliconflow-cn']
      };
      for (const pid of Object.keys(expected)) {
        const e = engines.find(function (x) { return x.providerId === pid || x.id === pid; });
        expect(e, pid).toBeTruthy();
        expect(e.pilotCapabilityId, pid).toBe(expected[pid][0]);
        expect(e.issuer, pid).toBe(expected[pid][1]);
        expect(typeof e.apiProduct === 'string' && e.apiProduct.length > 0, pid).toBe(true);
        expect(typeof e.authScheme === 'string' && e.authScheme.length > 0, pid).toBe(true);
        expect(e.endpointProfile && (typeof e.endpointProfile === 'object' ? Object.keys(e.endpointProfile).length > 0 : String(e.endpointProfile).length > 0), pid).toBe(true);
      }
      const nonPilot = engines.find(function (x) { return x.providerId === 'aliyun-minimax' || x.id === 'aliyun-minimax'; });
      expect(nonPilot).toBeTruthy();
      expect(nonPilot.pilotCapabilityId).toBeUndefined();
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) {}
    }
  });
});

// ---- 前端复用逻辑动态测试（最小沙箱，仅抽取纯函数与复用 handler）----
const scriptBlocks = HTML.match(/<script>([\s\S]*?)<\/script>/g) || [];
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
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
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
  if (be < 0) throw new Error('unbalanced ' + name);
  return scriptSrc.slice(startIdx, be + 1);
}
function extractWindowFn(name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*(window\\.' + name + '[ \\t]*=)', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('cannot find window.' + name);
  const startIdx = m.index + m[0].indexOf('window.' + name);
  const bs = scriptSrc.indexOf('{', startIdx);
  const be = findBalance(scriptSrc, bs);
  if (be < 0) throw new Error('unbalanced window.' + name);
  return scriptSrc.slice(startIdx, be + 1) + ';';
}
function extractVarObject(name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*(var[ \\t]+' + name + '[ \\t]*=)', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('cannot find var ' + name);
  const startIdx = m.index + m[0].indexOf(m[1]);
  const bs = scriptSrc.indexOf('{', startIdx);
  const be = findBalance(scriptSrc, bs);
  if (be < 0) throw new Error('unbalanced var ' + name);
  return scriptSrc.slice(startIdx, be + 1) + ';';
}

function makeReuseSandbox(opts) {
  const o = opts || {};
  const sb = {
    state: { settings: Object.assign({ provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-x' }, o.settings || {}) },
    document: {
      getElementById: function (id) {
        const values = o.domValues || {};
        return Object.prototype.hasOwnProperty.call(values, id) ? { value: values[id] } : null;
      }
    },
    _veOpFieldId: function (pid, key) { return 'dom_' + pid + '_' + key; },
    _veOpEngine: function (pid) { return (o.engines || {})[pid]; },
    toast: function (msg, isErr) { sb._toasts.push({ msg: String(msg), isErr: !!isErr }); },
    confirm: function (msg) { sb._confirms.push(String(msg)); return o.confirmResult !== false; },
    _toasts: [],
    _confirms: [],
    _adoptCalls: [],
    _detected: []
  };
  sb.window = sb;
  sb.matchProviderId = function () { return o.matchedProvider || ''; };
  sb.window.api = {
    aiCredentialAdoptLegacy: function (payload) {
      sb._adoptCalls.push(payload);
      return o.adoptResult ? Promise.resolve(o.adoptResult) : Promise.resolve({ ok: true, credentialId: 'cred_mock_1' });
    }
  };
  sb.window.voiceEngineDetectOnlineEngine = function (pid) { sb._detected.push(pid); };
  const code = [
    extractVarObject('_VE_TEXT_PROVIDER_ISSUER'),
    extractFn('_veTextProviderIssuer'),
    extractFn('_veCanReuseAiCredential'),
    extractFn('_veAllowedAccountTypes'),
    extractFn('_veRequiresAccountType'),
    extractFn('_veAccountTypeSelection'),
    extractFn('_veAccountTypeForScope'),
    extractFn('_veMarkOnlineDetectStale'),
    extractFn('_veReadScopeForReuse'),
    extractWindowFn('voiceOnlineReuseAiCredential')
  ].join('\n');
  vm.createContext(sb);
  vm.runInContext(code, sb, { filename: 'index.html#reuse' });
  return sb;
}

describe('B · 前端同供应商复用逻辑与安全输入', function () {
  const OPENAI_ENGINE = {
    providerId: 'openai-gpt', id: 'openai-gpt', pilotCapabilityId: 'tts:openai-gpt.content',
    issuer: 'openai', apiProduct: 'openai-realtime-content-tts', defaults: { region: 'global' }
  };
  const GEMINI_ENGINE = {
    providerId: 'google-gemini', id: 'google-gemini', pilotCapabilityId: 'tts:google-gemini.content',
    issuer: 'google-ai-studio', apiProduct: 'gemini-tts-generate-content', defaults: { region: 'global' }
  };

  it('文本供应商与 TTS issuer 一致才可复用；确认后只发送显式 adopt 请求，不传明文密钥', async function () {
    const sb = makeReuseSandbox({
      settings: { provider: 'openai' },
      engines: { 'openai-gpt': OPENAI_ENGINE },
      domValues: { 'dom_openai-gpt_region': 'global', 'dom_openai-gpt_workspaceId': 'ws_demo' }
    });
    expect(sb._veCanReuseAiCredential(OPENAI_ENGINE)).toBe(true);
    await sb.window.voiceOnlineReuseAiCredential('openai-gpt');
    expect(sb._confirms.length).toBe(1);
    expect(sb._confirms[0]).toMatch(/确认/);
    expect(sb._adoptCalls.length).toBe(1);
    expect(sb._adoptCalls[0]).toEqual({
      sourceKind: 'llm-api-key',
      targetCapabilityId: 'tts:openai-gpt.content',
      productScopeConfirm: ['openai-realtime-content-tts'],
      scope: { accountType: 'unknown', region: 'global', workspaceId: 'ws_demo' }
    });
    expect(JSON.stringify(sb._adoptCalls[0])).not.toMatch(/apiKey|secret|sk-/i);
    expect(sb._detected).toContain('openai-gpt');
    expect(sb._toasts.some(function (t) { return /已复用 AI 模型凭据/.test(t.msg) && !t.isErr; })).toBe(true);
  });

  it('用户取消确认时不调用 adopt；跨供应商、火山豆包隔离、custom 均不可复用', async function () {
    let sb = makeReuseSandbox({
      settings: { provider: 'openai' }, engines: { 'openai-gpt': OPENAI_ENGINE }, confirmResult: false
    });
    await sb.window.voiceOnlineReuseAiCredential('openai-gpt');
    expect(sb._confirms.length).toBe(1);
    expect(sb._adoptCalls.length).toBe(0);

    // 文本 openai，TTS google-gemini → 不一致
    sb = makeReuseSandbox({
      settings: { provider: 'openai' }, engines: { 'google-gemini': GEMINI_ENGINE }
    });
    expect(sb._veCanReuseAiCredential(GEMINI_ENGINE)).toBe(false);
    await sb.window.voiceOnlineReuseAiCredential('google-gemini');
    expect(sb._adoptCalls.length).toBe(0);
    expect(sb._toasts.some(function (t) { return t.isErr && /不一致/.test(t.msg); })).toBe(true);

    // 火山文本（volcengine-ark）与豆包语音（volcengine-doubao-voice）严格隔离
    const doubaoEngine = {
      providerId: 'volc-doubao', id: 'volc-doubao', pilotCapabilityId: 'tts:volc-doubao.content',
      issuer: 'volcengine-doubao-voice', apiProduct: 'doubao-seed-tts-3', defaults: { region: 'cn' }
    };
    sb = makeReuseSandbox({ settings: { provider: 'volcengine' }, engines: { 'volc-doubao': doubaoEngine } });
    expect(sb._veCanReuseAiCredential(doubaoEngine)).toBe(false);
    await sb.window.voiceOnlineReuseAiCredential('volc-doubao');
    expect(sb._adoptCalls.length).toBe(0);

    // custom 文本供应商不可复用
    sb = makeReuseSandbox({ settings: { provider: 'custom' }, engines: { 'openai-gpt': OPENAI_ENGINE } });
    expect(sb._veCanReuseAiCredential(OPENAI_ENGINE)).toBe(false);
    await sb.window.voiceOnlineReuseAiCredential('openai-gpt');
    expect(sb._adoptCalls.length).toBe(0);

    // MiniMax Global / CN 映射正确
    const mmEngine = {
      providerId: 'minimax-native', id: 'minimax-native', pilotCapabilityId: 'tts:minimax-native.content',
      issuer: 'minimax-global', apiProduct: 'minimax-t2a-v2', defaults: { region: 'global' }
    };
    sb = makeReuseSandbox({ settings: { provider: 'minimax' }, engines: { 'minimax-native': mmEngine } });
    expect(sb._veCanReuseAiCredential(mmEngine)).toBe(true);
  });

  it('P0：需要账户类型的 MiniMax 复用：未选择或 unknown 阻止；payg/subscription 明确传递到 adopt scope', async function () {
    const MM_ENGINE = {
      providerId: 'minimax-native', id: 'minimax-native', pilotCapabilityId: 'tts:minimax-native.content',
      issuer: 'minimax-global', apiProduct: 'minimax-t2a-v2', defaults: { region: 'global' },
      allowedAccountTypes: ['payg', 'subscription']
    };
    // 未选择账户类型：不弹确认、不调用 adopt，给出明确提示
    let sb = makeReuseSandbox({
      settings: { provider: 'minimax' }, engines: { 'minimax-native': MM_ENGINE },
      domValues: { 'dom_minimax-native_region': 'global' }
    });
    await sb.window.voiceOnlineReuseAiCredential('minimax-native');
    expect(sb._confirms.length).toBe(0);
    expect(sb._adoptCalls.length).toBe(0);
    expect(sb._toasts.some(function (t) { return t.isErr && /账户类型/.test(t.msg); })).toBe(true);

    // unknown 不被当作有效账户类型继续执行
    sb = makeReuseSandbox({
      settings: { provider: 'minimax' }, engines: { 'minimax-native': MM_ENGINE },
      domValues: { 'dom_minimax-native_region': 'global', 'dom_minimax-native_accountType': 'unknown' }
    });
    await sb.window.voiceOnlineReuseAiCredential('minimax-native');
    expect(sb._adoptCalls.length).toBe(0);
    expect(sb._toasts.some(function (t) { return t.isErr && /账户类型/.test(t.msg); })).toBe(true);

    // 明确选择 subscription
    sb = makeReuseSandbox({
      settings: { provider: 'minimax' }, engines: { 'minimax-native': MM_ENGINE },
      domValues: { 'dom_minimax-native_region': 'global', 'dom_minimax-native_accountType': 'subscription' }
    });
    await sb.window.voiceOnlineReuseAiCredential('minimax-native');
    expect(sb._adoptCalls.length).toBe(1);
    expect(sb._adoptCalls[0].scope).toEqual({ accountType: 'subscription', region: 'global' });
    expect(JSON.stringify(sb._adoptCalls[0])).not.toMatch(/apiKey|secret|sk-/i);

    // 明确选择 payg
    sb = makeReuseSandbox({
      settings: { provider: 'minimax' }, engines: { 'minimax-native': MM_ENGINE },
      domValues: { 'dom_minimax-native_region': 'global', 'dom_minimax-native_accountType': 'payg' }
    });
    await sb.window.voiceOnlineReuseAiCredential('minimax-native');
    expect(sb._adoptCalls[0].scope).toEqual({ accountType: 'payg', region: 'global' });
  });

  it('前端接入复用区块、显式确认与安全输入路径，独立语音 Key 不落 renderer 状态', function () {
    expect(HTML).toContain('var _VE_TEXT_PROVIDER_ISSUER = {');
    expect(HTML).toContain("volcengine: 'volcengine-ark'");
    expect(HTML).toContain('function _veVoiceReuseBlock(engine)');
    expect(HTML).toContain('复用 AI 模型凭据（同供应商）');
    expect(HTML).toContain('旧槽位保持保留，不会自动迁移或覆盖');
    const reuseFn = HTML.slice(HTML.indexOf('window.voiceOnlineReuseAiCredential = function'), HTML.indexOf('window.voiceOnlineGenericSaveConfig = function'));
    expect(reuseFn).toContain('if (!_veCanReuseAiCredential(eng))');
    expect(reuseFn).toContain('confirm(');
    expect(reuseFn).toContain("sourceKind: 'llm-api-key'");
    expect(reuseFn).toContain('productScopeConfirm: [String(eng.apiProduct)]');
    expect(reuseFn).toContain('window.api.aiCredentialAdoptLegacy(payload)');
    expect(reuseFn).not.toMatch(/newSecret|apiKey:/);

    // Generic / Qwen 保存：先经 aiCredentialSecretInput 创建凭据，成功后删除明文并保存配置
    for (const marker of ['window.voiceOnlineGenericSaveConfig = function', 'window.voiceOnlineQwenSaveConfig = function']) {
      const start = HTML.indexOf(marker);
      expect(start).toBeGreaterThan(0);
      // 保存入口在 N-3 增加凭据创建/部分成功分支后变长；扩大提取窗口以覆盖完整入口，不改变后续断言。
      const seg = HTML.slice(start, start + 12000);
      // IA-03：生产代码先构造短期凭据 payload 再调用 IPC，调用返回后立即 delete newSecret。
      const secIdx = seg.indexOf('window.api.aiCredentialSecretInput(');
      expect(secIdx, marker).toBeGreaterThan(0);
      const inputSeg = seg.slice(Math.max(0, secIdx - 900), secIdx + 900);
      expect(inputSeg, marker).toContain("action: 'create'");
      expect(inputSeg, marker).toContain('capabilityId:');
      expect(inputSeg, marker).toContain('newSecret:');
      expect(inputSeg, marker).toContain('productScopeConfirm:');
      expect(inputSeg, marker).toMatch(/delete _[gqm]CredPayload\.newSecret;/);
      expect(seg).toContain('delete payload.apiKey;');
      expect(seg.indexOf('delete payload.apiKey;')).toBeLessThan(seg.indexOf('_saveProviderConfig();') > 0 ? seg.indexOf('_saveProviderConfig();') : seg.length);
    }
    // 复用区块与安全输入不会把 Key 写入状态/存储
    const reuseBlock = HTML.slice(HTML.indexOf('function _veVoiceReuseBlock(engine)'), HTML.indexOf('function _veOnlineStatusView'));
    expect(reuseBlock).not.toMatch(/localStorage|sessionStorage|apiKey/);
  });

  it('检测结果映射拒绝精确原因（legacy_source_provider_mismatch / provider_metadata_mismatch / api_product / auth_scheme）', function () {
    const start = HTML.indexOf('function _veOnlineStatusToDetect');
    const end = HTML.indexOf('function _veModeDetectInfo', start);
    const fn = HTML.slice(start, end);
    expect(fn).toContain('legacy_source_provider_mismatch');
    expect(fn).toContain('provider_metadata_mismatch');
    expect(fn).toContain('api_product');
    expect(fn).toContain('auth_scheme');
    expect(fn).toContain('issuer_mismatch');
  });
});

describe('D · 回归基线静态边界', function () {
  it('保留 KIND_ONLINE 抽象、XTTS 本地语音与旧在线语音入口', function () {
    const svc = fs.readFileSync(path.join(ROOT, 'electron/voice/online-tts-service.js'), 'utf8');
    expect(svc).toContain('KIND_ONLINE');
    expect(svc).not.toContain('LOCAL_MODEL');
    expect(HTML).toContain('xtts-v2');
    expect(HTML).toContain('voiceOnlineGenericSaveConfig');
    expect(HTML).toContain('voiceOnlineQwenSaveConfig');
  });
});
