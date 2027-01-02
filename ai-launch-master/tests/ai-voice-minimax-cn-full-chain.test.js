'use strict';

// ROKIT-ONLINE-VOICE-MULTI-PROVIDER-IMPLEMENTATION-001
// MiniMax 中国区在线语音完整调用链验证（离线，驱动真实生产模块）：
//   已保存的文本 API Key（旧槽位 llm-api-key）
//     -> service.autoReuseVoice（目录驱动自动复用，真实 coordinator.adoptLegacy）
//     -> Credential Registry（同一 issuer 单一凭据，Scope 覆盖文本 + 语音产品）
//     -> Resolver auto-reuse（不新建绑定、不复制密钥）
//     -> online-tts-service.generateLegacy -> minimax-native-cn 适配器
//     -> POST https://api.minimax.cn/v1/t2a_v2（语音接口，不走文本对话接口）
// 全程使用临时 SQLite + 内存密钥后端 + 假 HTTP；不联网、不读取或输出真实密钥。

const fs = require('fs');
const path = require('path');
const { createEnv } = require('./helpers/ai-credential-fixture');
const credentials = require('../electron/voice/credentials');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const p2 = require('./helpers/voice-phase2b-fixtures');

const ROOT = path.resolve(__dirname, '..');
const CN_SECRET = 'sk-test-minimax-cn-fullchain-0123456789abcdef';
const PROVIDER_CN = 'minimax-native-cn';
const PRODUCT_LLM_CN = 'minimax-cn-chat';
const PRODUCT_TTS_CN = 'minimax-t2a-v2-cn';
const CAP_TTS_CN = 'tts:minimax-native-cn.content';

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
    trace_id: 'trace-cn-fullchain-1',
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

function makeTts(env, httpState) {
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const http = makeMockHttp(httpState);
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    httpClient: http,
    timeoutMs: 5000
  });
  return { tts: tts, legacyBackend: legacyBackend, legacyCredStore: legacyCredStore, http: http };
}

function readTtsConfigRaw(env) {
  try { return fs.readFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), 'utf8'); } catch (_e) { return ''; }
}

describe('MiniMax 中国区在线语音完整调用链（离线）', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  function makeEnv(withKey) {
    const legacy = withKey === false ? new Map() : new Map([['llm-api-key', CN_SECRET]]);
    // 租约 TTL 取宽松值：断言的是链路正确性，不应受并行负载下的时序影响
    const e = createEnv({ startMs: Date.now(), leaseTtlMs: 60000, legacy: legacy });
    e.legacyReader.getLlmProviderId = function () { return 'minimax-cn'; };
    return e;
  }

  it('文本 API Key 自动复用 -> 语音 ready -> 请求走 /v1/t2a_v2 并复用同一密钥', async function () {
    env = makeEnv();
    await env.service.initialize();
    expect(env.service.listCredentials().length).toBe(0);

    // 账户类型由设置页已有字段提供；无提示且无既有凭据时模块会失败关闭（见下一条用例）
    const first = await env.service.autoReuseVoice({ accountTypeHint: 'payg' });
    expect(first.ok).toBe(true);
    expect(first.reused).toBe(true);
    expect(first.action).toBe('adopted');
    expect(first.issuer).toBe('minimax-cn');
    expect(first.voiceCapabilities).toContain(CAP_TTS_CN);
    expect(JSON.stringify(first)).not.toContain(CN_SECRET);

    const creds = env.service.listCredentials();
    expect(creds.length).toBe(1);
    const cred = creds[0];
    expect(cred.issuer).toBe('minimax-cn');
    expect(cred.scope.region).toBe('cn');
    expect(cred.scope.accountType).toBe('payg');
    expect(cred.scope.apiProducts).toContain(PRODUCT_LLM_CN);
    expect(cred.scope.apiProducts).toContain(PRODUCT_TTS_CN);

    // 幂等：重复触发不新建第二条凭据，避免 auto_reuse_ambiguous。
    // 第二次不带提示：已有凭据上的 accountType 是可信来源。
    const second = await env.service.autoReuseVoice({});
    expect(second.ok).toBe(true);
    expect(second.action).toBe('unchanged');
    expect(env.service.listCredentials().length).toBe(1);

    const httpState = {};
    const made = makeTts(env, httpState);
    const saved = await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    expect(saved.ok).toBe(true);

    const status = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(status.ready).toBe(true);
    expect(status.credentialSource).toBe('auto-reuse');
    expect(readTtsConfigRaw(env)).not.toContain(CN_SECRET);

    httpState.onRequest = async function () {
      httpState.leasesDuring = env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length;
    };
    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: '你好，完整调用链测试' } });
    expect(out.ok, 'generateLegacy 失败：' + JSON.stringify(out)).toBe(true);
    expect(out.audioBytes).toBeGreaterThan(0);
    expect(out.audioBase64 && out.audioBase64.length).toBeGreaterThan(0);
    expect(httpState.calls.length).toBe(1);

    const call = httpState.calls[0];
    expect(call.url).toBe('https://api.minimax.cn/v1/t2a_v2');
    expect(call.headers.Authorization).toBe('Bearer ' + CN_SECRET);
    const body = JSON.parse(call.body.toString('utf8'));
    expect(JSON.stringify(body)).toContain('你好，完整调用链测试');
    // 语音调用不得走文本对话协议
    expect(body.messages).toBeUndefined();
    expect(call.url).not.toContain('chat/completions');

    // 请求期间持有租约，结束后释放
    expect(httpState.leasesDuring).toBe(1);
    expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(out)).not.toContain(CN_SECRET);
    expect(readTtsConfigRaw(env)).not.toContain(CN_SECRET);
  });

  it('自动复用不写入旧语音槽位，也不要求用户再次输入密钥', async function () {
    env = makeEnv();
    await env.service.initialize();
    const httpState = {};
    const made = makeTts(env, httpState);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });

    const res = await env.service.autoReuseVoice({ accountTypeHint: 'payg' });
    expect(res.ok).toBe(true);
    expect(res.reused).toBe(true);

    const slotKey = 'voice-cred:' + PROVIDER_CN + ':api-key';
    expect(made.legacyBackend.map.has(slotKey)).toBe(false);
    const mutations = made.legacyBackend.calls.filter(function (c) { return c.op === 'set' || c.op === 'delete'; });
    expect(mutations.length).toBe(0);
    expect(readTtsConfigRaw(env)).not.toContain(CN_SECRET);
  });

  it('没有已保存的文本密钥时失败关闭：不创建凭据，语音不可用且不发起请求', async function () {
    env = makeEnv(false);
    await env.service.initialize();
    const httpState = {};
    const made = makeTts(env, httpState);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });

    const res = await env.service.autoReuseVoice({ accountTypeHint: 'payg' });
    expect(res.ok).toBe(false);
    expect(res.reused).toBe(false);
    expect(env.service.listCredentials().length).toBe(0);

    const status = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(status.ready).toBe(false);
    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: '无凭据' } });
    expect(out.ok).toBe(false);
    expect(httpState.calls.length).toBe(0);
  });

  it('账户类型未确认（无提示且无既有凭据）：失败关闭，不创建凭据，语音不可用且不发起请求', async function () {
    env = makeEnv();
    await env.service.initialize();

    const res = await env.service.autoReuseVoice({});
    expect(res.ok).toBe(true);
    expect(res.reused).toBe(false);
    expect(res.action).toBe('none');
    expect(res.reasonCode).toBe('account_type_unconfirmed');
    expect(res.allowedAccountTypes).toEqual(['payg', 'subscription']);
    expect(env.service.listCredentials().length).toBe(0);

    const httpState = {};
    const made = makeTts(env, httpState);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });

    const status = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(status.ready).toBe(false);
    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: '账户类型未确认' } });
    expect(out.ok).toBe(false);
    expect(httpState.calls.length).toBe(0);
  });

  it('产品范围扩展只补产品，不改写既有凭据的 region / accountType 或任何其他作用域字段', async function () {
    env = makeEnv();
    await env.service.initialize();

    // 先按既有路径登记一条只覆盖文本产品的凭据
    const adopted = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key',
      targetCapabilityId: 'llm:minimax-cn.chat',
      productScopeConfirm: ['minimax-cn-chat'],
      scope: { region: 'cn', accountType: 'payg' },
      syncSecretIfChanged: true
    });
    expect(adopted.ok, JSON.stringify(adopted)).toBe(true);
    const before = env.service.listCredentials()[0];
    expect(before.scope.apiProducts).toEqual(['minimax-cn-chat']);

    const res = await env.service.autoReuseVoice({});
    expect(res.ok).toBe(true);
    expect(res.action).toBe('scope-updated');
    expect(res.accountTypeSource).toBe('existing-credential');
    expect(res.addedProducts).toContain(PRODUCT_TTS_CN);
    expect(env.service.listCredentials().length).toBe(1);

    const after = env.service.listCredentials()[0];
    expect(after.credentialId).toBe(before.credentialId);
    expect(after.scope.region).toBe('cn');
    expect(after.scope.accountType).toBe('payg');
    expect(after.scope.apiProducts).toContain(PRODUCT_LLM_CN);
    expect(after.scope.apiProducts).toContain(PRODUCT_TTS_CN);
    // 除产品字段外，既有作用域字段必须逐键保持原值，且不得新增任何键
    for (const k of Object.keys(before.scope)) {
      if (k === 'apiProducts' || k === 'productScope') continue;
      expect(after.scope[k], '作用域字段被改写：' + k).toEqual(before.scope[k]);
    }
    const extraKeys = Object.keys(after.scope).filter(function (k) {
      return k !== 'apiProducts' && k !== 'productScope' && !Object.prototype.hasOwnProperty.call(before.scope, k);
    });
    expect(extraKeys).toEqual([]);
  });

  it('文字生成链路未被本任务修改：llm.js 不含语音复用与语音端点', function () {
    const llm = fs.readFileSync(path.join(ROOT, 'electron', 'llm.js'), 'utf8');
    expect(llm).not.toContain('autoReuseVoice');
    expect(llm).not.toContain('auto-reuse-voice');
    expect(llm).not.toContain('voice-auto-reuse');
    expect(llm).not.toContain('t2a_v2');
  });
});
