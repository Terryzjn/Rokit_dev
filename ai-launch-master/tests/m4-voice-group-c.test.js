'use strict';

// M4 分组 C 离线 Mock 测试：阿里云系三家在线语音适配器
//   - aliyun-qwen      (electron/voice/providers/qwen-tts.js)
//   - aliyun-cosyvoice (electron/voice/providers/cosyvoice-tts.js)
//   - aliyun-minimax   (electron/voice/providers/minimax-speech.js)
// 全部使用内存 mock 传输；不访问真实网络、不读取真实凭据、不产生计费。

const qwen = require('../electron/voice/providers/qwen-tts');
const cosy = require('../electron/voice/providers/cosyvoice-tts');
const minimax = require('../electron/voice/providers/minimax-speech');
const fx2 = require('./helpers/voice-phase2b-fixtures');
const fx3 = require('./helpers/voice-phase3-fixtures');
const fxExp = require('./helpers/voice-expansion-fixtures');

const MOCK_KEY = 'mock-m4-group-c-key-0123456789abcdef';
const QWEN_WORKSPACE = fx2.TEST_WORKSPACE;
const QWEN_ENDPOINT = 'https://' + QWEN_WORKSPACE + '.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
const COSY_WORKSPACE = fxExp.TEST_WORKSPACE;
const COSY_ENDPOINT = 'https://' + COSY_WORKSPACE + '.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
const MINIMAX_ENDPOINT = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation';

function makeStore(providerId, key) {
  return {
    getApiKey: async function (id) {
      return id === providerId ? key : null;
    }
  };
}

async function capture(p) {
  try { await p; } catch (e) { return e; }
  throw new Error('expected promise rejection');
}

function jsonResponse(statusCode, obj) {
  return {
    statusCode: statusCode,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(obj === undefined ? {} : obj), 'utf8'),
    url: 'https://mock.invalid/',
    attempts: 1
  };
}

function rawResponse(statusCode, text) {
  return {
    statusCode: statusCode,
    headers: { 'content-type': 'text/plain' },
    body: Buffer.from(String(text), 'utf8'),
    url: 'https://mock.invalid/',
    attempts: 1
  };
}

function expectsSecretFree(err) {
  expect(String(err.message || '')).not.toContain(MOCK_KEY);
  expect(String(err.providerCode || '')).not.toContain(MOCK_KEY);
  expect(String(err.stack || '')).not.toContain(MOCK_KEY);
}

function mkTempUrl(tag) {
  return 'https://oss.mock.invalid/' + tag + '/audio-file?Expires=123&Signature=abc';
}

// ===== Qwen setup/helpers ===================================================

function qwenSetup(opts) {
  const o = opts || {};
  const transport = fx2.createMockTransport(o.queue || []);
  const config = fx2.makeBaseConfig(o.config);
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId, region: config.region };
  const credentialStore = o.noStore
    ? null
    : makeStore(qwen.PROVIDER_ID, o.key === undefined ? MOCK_KEY : o.key);
  const provider = qwen.createQwenTtsProvider({
    credentialStore: credentialStore,
    httpClient: transport,
    binding: binding,
    config: config,
    timeoutMs: o.timeoutMs
  });
  return { provider: provider, adapter: provider.createContentAdapter({}), transport: transport, config: config };
}

function qwenReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: qwen.PROVIDER_ID,
    modelId: qwen.MODEL_ID,
    voiceId: 'longanhuan_v3.1',
    text: '你好，M4 分组 C 测试。',
    format: 'mp3',
    sampleRate: 24000
  }, overrides || {});
}

// ===== CosyVoice setup/helpers ==============================================

function cosySetup(opts) {
  const o = opts || {};
  const transport = fxExp.createMockTransport(o.queue || []);
  const config = fxExp.cosyvoiceConfig(o.config);
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId || '', region: config.region };
  const credentialStore = o.noStore
    ? null
    : makeStore(cosy.PROVIDER_ID, o.key === undefined ? MOCK_KEY : o.key);
  const provider = cosy.createCosyvoiceTtsProvider({
    credentialStore: credentialStore,
    httpClient: transport,
    binding: binding,
    config: config,
    timeoutMs: o.timeoutMs
  });
  return { provider: provider, adapter: provider.createContentAdapter({}), transport: transport, config: config };
}

function cosyReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: cosy.PROVIDER_ID,
    modelId: 'cosyvoice-v3-flash',
    voiceId: 'longanyang',
    text: '你好，M4 分组 C 测试。',
    format: 'mp3',
    sampleRate: 24000
  }, overrides || {});
}

// ===== MiniMax setup/helpers ================================================

function minimaxSetup(opts) {
  const o = opts || {};
  const transport = fx3.createMinimaxMockTransport(o.queue || []);
  const config = fx3.makeMinimaxBaseConfig(o.config);
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId || '', region: config.region };
  const credentialStore = o.noStore
    ? null
    : makeStore(minimax.PROVIDER_ID, o.key === undefined ? MOCK_KEY : o.key);
  const provider = minimax.createMinimaxSpeechProvider({
    credentialStore: credentialStore,
    httpClient: transport,
    binding: binding,
    config: config,
    timeoutMs: o.timeoutMs
  });
  return { provider: provider, adapter: provider.createContentAdapter({}), transport: transport, config: config };
}

function mmReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: minimax.PROVIDER_ID,
    modelId: minimax.DEFAULT_MODEL_ID,
    voiceId: 'male-qn-qingse',
    text: '你好，M4 分组 C 测试。',
    format: 'mp3',
    sampleRate: 32000
  }, overrides || {});
}

// ===== aliyun-qwen ==========================================================

describe('M4 Group C · aliyun-qwen', function () {
  it('declares the official Maas endpoint, required workspace and supported regions', function () {
    expect(qwen.WORKSPACE_REQUIRED).toBe(true);
    expect(qwen.ENDPOINT_PATH).toBe('/api/v1/services/audio/tts/SpeechSynthesizer');
    expect(qwen.MODEL_ID).toBe('qwen-audio-3.1-tts-flash');
    expect(qwen.SUPPORTED_REGIONS).toEqual(['cn-beijing', 'ap-southeast-1', 'eu-central-1']);
    expect(qwen.buildEndpoint({ region: 'cn-beijing', workspaceId: QWEN_WORKSPACE })).toBe(QWEN_ENDPOINT);
    expect(qwen.buildEndpoint({ region: 'ap-southeast-1', workspaceId: QWEN_WORKSPACE }))
      .toBe('https://' + QWEN_WORKSPACE + '.ap-southeast-1.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
    expect(qwen.buildEndpoint({ region: 'eu-central-1', workspaceId: QWEN_WORKSPACE }))
      .toBe('https://' + QWEN_WORKSPACE + '.eu-central-1.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');

    let badRegion = null;
    try { qwen.buildEndpoint({ region: 'us-east-1', workspaceId: QWEN_WORKSPACE }); } catch (e) { badRegion = e; }
    expect(badRegion).toBeTruthy();
    expect(badRegion.code).toBe('invalid_request');
    expect(badRegion.providerCode).toBe('invalid-region');

    let badWs = null;
    try { qwen.buildEndpoint({ region: 'cn-beijing', workspaceId: '' }); } catch (e) { badWs = e; }
    expect(badWs).toBeTruthy();
    expect(badWs.code).toBe('invalid_request');
    expect(badWs.providerCode).toBe('invalid-workspace-id');
  });

  it('validates the official instruction weighted limit, hot_fix object and region voice matrix', function () {
    const base = {
      region: 'cn-beijing',
      workspaceId: QWEN_WORKSPACE,
      modelId: qwen.MODEL_ID,
      voiceId: 'longanhuan_v3.1',
      format: 'mp3',
      sampleRate: 24000,
      rate: 1,
      pitch: 1,
      volume: 50
    };

    const missingWs = qwen.validateQwenConfig({
      region: 'cn-beijing', modelId: qwen.MODEL_ID, voiceId: 'longanhuan_v3.1'
    });
    expect(missingWs.ok).toBe(false);
    expect(missingWs.errors.some(function (e) { return e.field === 'workspaceId'; })).toBe(true);

    // instruction: 100 weighted chars, Han counts as 2, other chars as 1.
    expect(qwen.validateQwenConfig(Object.assign({}, base, { instruction: '你'.repeat(50) })).ok).toBe(true);
    const tooManyHan = qwen.validateQwenConfig(Object.assign({}, base, { instruction: '你'.repeat(51) }));
    expect(tooManyHan.ok).toBe(false);
    expect(tooManyHan.errors.some(function (e) { return e.field === 'instruction'; })).toBe(true);
    expect(qwen.validateQwenConfig(Object.assign({}, base, { instruction: 'a'.repeat(100) })).ok).toBe(true);
    expect(qwen.validateQwenConfig(Object.assign({}, base, { instruction: 'a'.repeat(101) })).ok).toBe(false);
    expect(qwen.validateQwenConfig(Object.assign({}, base, { instruction: 'a'.repeat(98) + '你' })).ok).toBe(true);
    expect(qwen.validateQwenConfig(Object.assign({}, base, { instruction: 'a'.repeat(98) + '你好' })).ok).toBe(false);

    // hot_fix official object shape.
    const hotFixObj = {
      pronunciation: [{ '重庆': 'chong2 qing4' }],
      replace: [{ 'AI': '人工智能' }]
    };
    const hfOk = qwen.validateQwenConfig(Object.assign({}, base, { hotFix: hotFixObj }));
    expect(hfOk.ok).toBe(true);
    expect(hfOk.value.hotFix).toEqual(hotFixObj);

    // legacy boolean form kept for backward compatibility.
    const hfLegacy = qwen.validateQwenConfig(Object.assign({}, base, { hotFix: true }));
    expect(hfLegacy.ok).toBe(true);
    expect(hfLegacy.value.hotFix).toBe(true);

    const hfBad = [
      'yes',
      { pronunciation: [] },
      { pronunciation: ['not-an-object'] },
      { pronunciation: [{ '': 'x' }] },
      { pronunciation: [{ 'word': '' }] },
      { unknownField: [{ a: 'b' }] },
      {}
    ];
    for (const hf of hfBad) {
      const res = qwen.validateQwenConfig(Object.assign({}, base, { hotFix: hf }));
      expect(res.ok).toBe(false);
      expect(res.errors.some(function (e) { return e.field === 'hotFix'; })).toBe(true);
    }

    // region voice matrix: yuxiaoyun_v3.1/qiaoxiaojiao_v3.1 are Beijing-only
    // (plus eu-central-1 per current provider declaration, locked by tests).
    const sgPremium = qwen.validateQwenConfig(Object.assign({}, base, { region: 'ap-southeast-1', voiceId: 'yuxiaoyun_v3.1' }));
    expect(sgPremium.ok).toBe(false);
    expect(sgPremium.errors.some(function (e) { return e.field === 'voiceId'; })).toBe(true);
    expect(qwen.validateQwenConfig(Object.assign({}, base, { region: 'ap-southeast-1', voiceId: 'longanhuan_v3.1' })).ok).toBe(true);
    expect(qwen.validateQwenConfig(Object.assign({}, base, { region: 'eu-central-1', voiceId: 'yuxiaoyun_v3.1' })).ok).toBe(true);

    expect(qwen.getVoiceRegions('yuxiaoyun_v3.1')).toEqual(['cn-beijing', 'eu-central-1']);
    expect(qwen.getVoiceRegions('longanhuan_v3.1')).toEqual(['cn-beijing', 'ap-southeast-1', 'eu-central-1']);
    expect(qwen.isVoiceAllowedForRegion('ap-southeast-1', 'qiaoxiaojiao_v3.1')).toBe(false);
    expect(qwen.isVoiceAllowedForRegion('cn-beijing', 'qiaoxiaojiao_v3.1')).toBe(true);

    const hints = qwen.validateQwenConfig(Object.assign({}, base, { languageHints: ['zh', 'en'] }));
    expect(hints.ok).toBe(true);
    expect(hints.value.languageHints).toEqual(['zh', 'en']);
  });

  it('sends the official SpeechSynthesizer request and parses the audio response', async function () {
    const audioUrl = mkTempUrl('qwen-temp');
    const made = fx2.makePendingSuccess({ format: 'mp3', requestId: 'req-qwen-1', audioId: 'aud-qwen-1' });
    const s = qwenSetup({
      queue: [made],
      config: {
        instruction: '温柔语气',
        languageHints: ['zh', 'en'],
        seed: 42,
        enableLlmTn: false,
        enableMarkdownFilter: true,
        hotFix: {
          pronunciation: [{ '重庆': 'chong2 qing4' }],
          replace: [{ 'AI': '人工智能' }]
        }
      }
    });
    const result = await s.adapter.synthesize(qwenReq());

    expect(s.transport.calls.request.length).toBe(1);
    const call = s.transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe(QWEN_ENDPOINT);
    expect(call.headers['Authorization']).toBe('Bearer ' + MOCK_KEY);
    expect(call.headers['Content-Type']).toBe('application/json');
    expect(call.retries).toBe(0);

    const body = JSON.parse(call.body.toString('utf8'));
    expect(body.model).toBe('qwen-audio-3.1-tts-flash');
    expect(body.input.text).toBe('你好，M4 分组 C 测试。');
    expect(body.input.voice).toBe('longanhuan_v3.1');
    expect(body.input.format).toBe('mp3');
    expect(body.input.sample_rate).toBe(24000);
    expect(body.input.rate).toBe(1);
    expect(body.input.pitch).toBe(1);
    expect(body.input.volume).toBe(50);
    expect(body.input.instruction).toBe('温柔语气');
    expect(body.input.language_hints).toEqual(['zh', 'en']);
    expect(body.input.seed).toBe(42);
    expect(body.input.enable_llm_tn).toBe(false);
    expect(body.input.enable_markdown_filter).toBe(true);
    expect(body.input.hot_fix).toEqual({
      pronunciation: [{ '重庆': 'chong2 qing4' }],
      replace: [{ 'AI': '人工智能' }]
    });
    expect(JSON.stringify(body)).not.toContain(MOCK_KEY);

    expect(s.transport.calls.download.length).toBe(1);
    expect(s.transport.calls.download[0].url).toBe(made.audioUrl);
    expect(JSON.stringify(s.transport.calls.download[0].opts || {})).not.toContain(MOCK_KEY);

    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('aliyun-qwen');
    expect(result.modelId).toBe('qwen-audio-3.1-tts-flash');
    expect(result.voiceId).toBe('longanhuan_v3.1');
    expect(result.providerRequestId).toBe('req-qwen-1');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.sampleRate).toBe(44100);
    expect(result.audio.channels).toBe(2);
    expect(Buffer.isBuffer(result.audio.buffer)).toBe(true);
    expect(result.usage.characters).toBe(4);
    expect(result.providerMeta.qwenRequestId).toBe('req-qwen-1');
    expect(result.providerMeta.qwenAudioId).toBe('aud-qwen-1');
    expect(result.providerMeta.finishReason).toBe('stop');
    expect(JSON.stringify(result)).not.toContain(MOCK_KEY);
  });

  it('supports wav/opus output with bit_rate and rejects a downloaded format mismatch', async function () {
    const wavMade = fx2.makePendingSuccess({ format: 'wav', requestId: 'req-qwen-wav' });
    const wavSetup = qwenSetup({ queue: [wavMade] });
    const wavResult = await wavSetup.adapter.synthesize(qwenReq({ format: 'wav', sampleRate: 24000 }));
    expect(wavResult.audio.format).toBe('wav');
    expect(wavResult.audio.sampleRate).toBe(24000);
    expect(wavResult.audio.channels).toBe(1);
    const wavBody = JSON.parse(wavSetup.transport.calls.request[0].body.toString('utf8'));
    expect(wavBody.input.format).toBe('wav');
    expect(wavBody.input.sample_rate).toBe(24000);

    const opusMade = fx2.makePendingSuccess({ format: 'opus', requestId: 'req-qwen-opus' });
    const opusSetup = qwenSetup({ queue: [opusMade], config: { bitRate: 64 } });
    const opusResult = await opusSetup.adapter.synthesize(qwenReq({ format: 'opus', sampleRate: 48000 }));
    expect(opusResult.audio.format).toBe('opus');
    const opusBody = JSON.parse(opusSetup.transport.calls.request[0].body.toString('utf8'));
    expect(opusBody.input.format).toBe('opus');
    expect(opusBody.input.sample_rate).toBe(48000);
    expect(opusBody.input.bit_rate).toBe(64);

    const mismatchMade = fx2.makePendingSuccess({ format: 'wav', requestId: 'req-qwen-mismatch' });
    const mismatchSetup = qwenSetup({ queue: [mismatchMade] });
    const eMismatch = await capture(mismatchSetup.adapter.synthesize(qwenReq({ format: 'mp3' })));
    expect(eMismatch.code).toBe('protocol_error');
    expect(eMismatch.providerCode).toBe('audio-format-mismatch');
  });

  it('rejects missing workspace, unregistered voices/models, bad config and credential mismatches', async function () {
    const noWs = qwenSetup({ config: { workspaceId: '' } });
    const eWs = await capture(noWs.adapter.synthesize(qwenReq()));
    expect(eWs.code).toBe('invalid_request');
    expect(eWs.stage).toBe('validate');
    expect(eWs.providerCode).toBe('invalid-config');
    expect(eWs.errors.some(function (e) { return e.field === 'workspaceId'; })).toBe(true);
    expect(noWs.transport.calls.request.length).toBe(0);

    const badInstruction = qwenSetup({ queue: [] });
    const eInstr = await capture(badInstruction.adapter.synthesize(qwenReq({ instruction: '你'.repeat(51) })));
    expect(eInstr.code).toBe('invalid_request');
    expect(eInstr.errors.some(function (e) { return e.field === 'instruction'; })).toBe(true);
    expect(badInstruction.transport.calls.request.length).toBe(0);

    const badModel = qwenSetup({ queue: [] });
    const eModel = await capture(badModel.adapter.synthesize(qwenReq({ modelId: 'qwen-audio-4-tts' })));
    expect(eModel.code).toBe('unsupported_capability');
    expect(eModel.providerCode).toBe('unsupported-model');
    expect(badModel.transport.calls.request.length).toBe(0);

    const ghostVoice = qwenSetup({ queue: [], config: { voiceId: 'ghost_voice' } });
    const eVoice = await capture(ghostVoice.adapter.synthesize(qwenReq({ voiceId: 'ghost_voice' })));
    expect(eVoice.code).toBe('invalid_request');
    expect(eVoice.providerCode).toBe('voice-not-registered');
    expect(ghostVoice.transport.calls.request.length).toBe(0);

    const regionVoice = qwenSetup({ queue: [], config: { region: 'ap-southeast-1', voiceId: 'yuxiaoyun_v3.1' } });
    const eRegionVoice = await capture(regionVoice.adapter.synthesize(qwenReq({ voiceId: 'yuxiaoyun_v3.1' })));
    expect(eRegionVoice.code).toBe('invalid_request');
    expect(eRegionVoice.providerCode).toBe('voice-region-mismatch');
    expect(regionVoice.transport.calls.request.length).toBe(0);

    const noKey = qwenSetup({ queue: [], key: '' });
    const eNoKey = await capture(noKey.adapter.synthesize(qwenReq()));
    expect(eNoKey.code).toBe('auth_required');
    expect(eNoKey.providerCode).toBe('api-key-missing');

    const noStore = qwenSetup({ queue: [], noStore: true });
    const eNoStore = await capture(noStore.adapter.synthesize(qwenReq()));
    expect(eNoStore.code).toBe('auth_required');
    expect(eNoStore.providerCode).toBe('credential-store-missing');

    const mismatch = qwenSetup({ queue: [], binding: { workspaceId: 'other-workspace', region: 'cn-beijing' } });
    const eMismatch = await capture(mismatch.adapter.synthesize(qwenReq()));
    expect(eMismatch.code).toBe('auth_failed');
    expect(eMismatch.providerCode).toBe('credential-binding-mismatch');
    expect(mismatch.transport.calls.request.length).toBe(0);

    const mismatchRegion = qwenSetup({ queue: [], binding: { workspaceId: QWEN_WORKSPACE, region: 'ap-southeast-1' } });
    const eMismatchRegion = await capture(mismatchRegion.adapter.synthesize(qwenReq()));
    expect(eMismatchRegion.code).toBe('auth_failed');
    expect(eMismatchRegion.providerCode).toBe('credential-binding-mismatch');
  });

  it('maps vendor/HTTP errors to unified codes without leaking the API key', async function () {
    const cases = [
      { status: 401, body: { request_id: 'req-qwen-401', code: 'InvalidApiKey', message: 'Invalid API-key provided.' }, expect: 'auth_failed', providerCode: 'InvalidApiKey' },
      { status: 403, body: { request_id: 'req-qwen-403', code: 'Arrearage', message: 'account in arrears' }, expect: 'billing_required', providerCode: 'Arrearage' },
      { status: 400, body: { request_id: 'req-qwen-400', code: 'InvalidParameter', message: 'bad param' }, expect: 'invalid_request', providerCode: 'InvalidParameter' },
      { status: 429, body: { request_id: 'req-qwen-429', code: 'Throttling', message: 'slow down' }, expect: 'rate_limited', providerCode: 'Throttling' },
      { status: 500, body: { request_id: 'req-qwen-500', code: 'InternalError', message: 'boom' }, expect: 'server_error', providerCode: 'InternalError' },
      { status: 503, body: { request_id: 'req-qwen-503', code: 'ServiceUnavailable', message: 'busy' }, expect: 'server_error', providerCode: 'ServiceUnavailable' },
      { status: 500, body: { request_id: 'req-qwen-500b', message: 'no vendor code' }, expect: 'server_error', providerCode: null }
    ];
    for (const c of cases) {
      const s = qwenSetup({ queue: [{ response: fx2.makeErrorResponse(c.status, c.body) }] });
      const err = await capture(s.adapter.synthesize(qwenReq()));
      expect(err.code).toBe(c.expect);
      expect(err.providerStatus).toBe(c.status);
      expect(err.providerId).toBe('aliyun-qwen');
      expect(err.requestId).toBe(c.body.request_id);
      if (c.providerCode) expect(err.providerCode).toBe(c.providerCode);
      expectsSecretFree(err);
    }

    // Non-JSON body falls back to HTTP status mapping.
    const plain = qwenSetup({ queue: [{ response: rawResponse(200, 'not json at all') }] });
    const ePlain = await capture(plain.adapter.synthesize(qwenReq()));
    expect(ePlain.code).toBe('protocol_error');
    expect(ePlain.providerCode).toBe('invalid-json');

    const upstream = qwenSetup({ queue: [{ response: rawResponse(502, '<html>bad gateway</html>') }] });
    const eUpstream = await capture(upstream.adapter.synthesize(qwenReq()));
    expect(eUpstream.code).toBe('server_error');
    expect(eUpstream.providerStatus).toBe(502);
    expectsSecretFree(eUpstream);
  });

  it('maps protocol errors (non-stop finish reason, missing URL/output) to protocol_error', async function () {
    const pending = qwenSetup({
      queue: [{ response: fx2.makeSuccessResponse(mkTempUrl('qwen-pending'), { requestId: 'req-qwen-pending', finishReason: 'null' }) }]
    });
    const ePending = await capture(pending.adapter.synthesize(qwenReq()));
    expect(ePending.code).toBe('protocol_error');
    expect(ePending.providerCode).toBe('finish-reason-not-stop');
    expect(ePending.requestId).toBe('req-qwen-pending');

    const noUrl = qwenSetup({
      queue: [{ response: fx2.makeSuccessResponse('', { requestId: 'req-qwen-nourl' }) }]
    });
    const eNoUrl = await capture(noUrl.adapter.synthesize(qwenReq()));
    expect(eNoUrl.code).toBe('protocol_error');
    expect(eNoUrl.providerCode).toBe('missing-audio-url');
    expect(eNoUrl.requestId).toBe('req-qwen-nourl');

    const noOutput = qwenSetup({ queue: [{ response: jsonResponse(200, { request_id: 'req-qwen-nooutput' }) }] });
    const eNoOutput = await capture(noOutput.adapter.synthesize(qwenReq()));
    expect(eNoOutput.code).toBe('protocol_error');
    expect(eNoOutput.providerCode).toBe('invalid-response');
  });

  it('enforces timeout and AbortSignal cancellation', async function () {
    const slow = qwenSetup({ queue: [{ hang: true }], timeoutMs: 30 });
    const eTimeout = await capture(slow.adapter.synthesize(qwenReq(), { timeoutMs: 30 }));
    expect(eTimeout.code).toBe('timeout');
    expect(slow.transport.calls.request.length).toBe(1);

    const pre = qwenSetup({ queue: [] });
    const preCtrl = new AbortController();
    preCtrl.abort();
    const ePre = await capture(pre.adapter.synthesize(qwenReq(), { signal: preCtrl.signal }));
    expect(ePre.code).toBe('cancelled');
    expect(pre.transport.calls.request.length).toBe(0);

    const during = qwenSetup({ queue: [{ hang: true }], timeoutMs: 5000 });
    const ctrl = new AbortController();
    const p = during.adapter.synthesize(qwenReq(), { signal: ctrl.signal, timeoutMs: 5000 });
    await new Promise(function (r) { setTimeout(r, 20); });
    expect(during.transport.calls.request.length).toBe(1);
    ctrl.abort();
    const eDuring = await capture(p);
    expect(eDuring.code).toBe('cancelled');
  });
});

// ===== aliyun-cosyvoice =====================================================

describe('M4 Group C · aliyun-cosyvoice', function () {
  it('restricts regions/models to the official CosyVoice model matrix', function () {
    expect(cosy.WORKSPACE_REQUIRED).toBe(true);
    expect(cosy.ENDPOINT_PATH).toBe('/api/v1/services/audio/tts/SpeechSynthesizer');
    expect(cosy.SUPPORTED_REGIONS).toEqual(['cn-beijing', 'ap-southeast-1']);
    expect(cosy.REGION_MODELS).toEqual({
      'cn-beijing': ['cosyvoice-v3-plus', 'cosyvoice-v3-flash', 'cosyvoice-v2'],
      'ap-southeast-1': ['cosyvoice-v3-plus', 'cosyvoice-v3-flash']
    });
    expect(cosy.buildEndpoint({ region: 'cn-beijing', workspaceId: COSY_WORKSPACE })).toBe(COSY_ENDPOINT);
    expect(cosy.buildEndpoint({ region: 'ap-southeast-1', workspaceId: COSY_WORKSPACE }))
      .toBe('https://' + COSY_WORKSPACE + '.ap-southeast-1.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');

    let badRegion = null;
    try { cosy.buildEndpoint({ region: 'eu-central-1', workspaceId: COSY_WORKSPACE }); } catch (e) { badRegion = e; }
    expect(badRegion).toBeTruthy();
    expect(badRegion.code).toBe('invalid_request');
    expect(badRegion.providerCode).toBe('invalid-region');

    // eu-central-1 is no longer a CosyVoice region.
    const euCfg = cosy.validateCosyvoiceConfig(fxExp.cosyvoiceConfig({ region: 'eu-central-1' }));
    expect(euCfg.ok).toBe(false);
    expect(euCfg.errors.some(function (e) { return e.field === 'region'; })).toBe(true);

    const v2Sg = cosy.validateCosyvoiceConfig(fxExp.cosyvoiceConfig({
      region: 'ap-southeast-1', modelId: 'cosyvoice-v2', voiceId: 'longxiaochun_v2'
    }));
    expect(v2Sg.ok).toBe(false);
    expect(v2Sg.errors.some(function (e) { return e.field === 'modelId'; })).toBe(true);
  });

  it('keeps only official system voices with their verified model/region scope', function () {
    expect(cosy.VOICE_IDS.slice().sort()).toEqual([
      'longanyang', 'longanhuan', 'longhuhu_v3', 'longjielidou_v3', 'longniuniu_v3',
      'longlaotie_v3', 'longxiaochun_v2', 'longxiaoxia_v2', 'longxiaocheng_v2',
      'longyichen', 'longyumi_v2'
    ].sort());
    for (const removed of ['longxiaochun', 'longxiaoxia', 'longxiaocheng', 'longxiaobai', 'longlaogao', 'longlaogao_v2']) {
      expect(cosy.VOICE_IDS).not.toContain(removed);
    }

    expect(cosy.getVoiceRegions('longanyang')).toEqual(['cn-beijing', 'ap-southeast-1']);
    expect(cosy.getVoiceRegions('longanhuan')).toEqual(['cn-beijing', 'ap-southeast-1']);
    expect(cosy.getVoiceRegions('longhuhu_v3')).toEqual(['cn-beijing', 'ap-southeast-1']);
    expect(cosy.getVoiceRegions('longlaotie_v3')).toEqual(['cn-beijing']);
    expect(cosy.getVoiceRegions('longyumi_v2')).toEqual(['cn-beijing']);
    expect(cosy.getVoiceRegions('unknown-voice')).toEqual([]);

    expect(cosy.isVoiceAllowedForModel('cosyvoice-v3-plus', 'longanyang')).toBe(true);
    expect(cosy.isVoiceAllowedForModel('cosyvoice-v3-flash', 'longanyang')).toBe(true);
    expect(cosy.isVoiceAllowedForModel('cosyvoice-v3-plus', 'longhuhu_v3')).toBe(false);
    expect(cosy.isVoiceAllowedForModel('cosyvoice-v3-flash', 'longhuhu_v3')).toBe(true);
    expect(cosy.isVoiceAllowedForModel('cosyvoice-v3-flash', 'longxiaochun_v2')).toBe(false);
    expect(cosy.isVoiceAllowedForModel('cosyvoice-v2', 'longxiaochun_v2')).toBe(true);
    expect(cosy.isVoiceAllowedForModel('cosyvoice-v2', 'longanyang')).toBe(false);

    expect(cosy.isVoiceAllowedForRegion('cn-beijing', 'longyumi_v2')).toBe(true);
    expect(cosy.isVoiceAllowedForRegion('ap-southeast-1', 'longyumi_v2')).toBe(false);
    expect(cosy.isVoiceAllowedForRegion('ap-southeast-1', 'longanyang')).toBe(true);
    expect(cosy.isVoiceAllowedForRegion('eu-central-1', 'longanyang')).toBe(false);
  });

  it('validates workspace requirement, instruction weighted limit and voice-model config errors', function () {
    const base = fxExp.cosyvoiceConfig();
    expect(cosy.validateCosyvoiceConfig(base).ok).toBe(true);

    const noWs = cosy.validateCosyvoiceConfig({
      region: 'cn-beijing', modelId: 'cosyvoice-v3-flash', voiceId: 'longanyang'
    });
    expect(noWs.ok).toBe(false);
    expect(noWs.errors.some(function (e) { return e.field === 'workspaceId'; })).toBe(true);

    expect(cosy.validateCosyvoiceConfig(fxExp.cosyvoiceConfig({ instruction: '你'.repeat(50) })).ok).toBe(true);
    const tooManyHan = cosy.validateCosyvoiceConfig(fxExp.cosyvoiceConfig({ instruction: '你'.repeat(51) }));
    expect(tooManyHan.ok).toBe(false);
    expect(tooManyHan.errors.some(function (e) { return e.field === 'instruction'; })).toBe(true);
    expect(cosy.validateCosyvoiceConfig(fxExp.cosyvoiceConfig({ instruction: 'a'.repeat(100) })).ok).toBe(true);
    expect(cosy.validateCosyvoiceConfig(fxExp.cosyvoiceConfig({ instruction: 'a'.repeat(101) })).ok).toBe(false);

    const plusBadVoice = cosy.validateCosyvoiceConfig(fxExp.cosyvoiceConfig({
      modelId: 'cosyvoice-v3-plus', voiceId: 'longhuhu_v3'
    }));
    expect(plusBadVoice.ok).toBe(false);
    expect(plusBadVoice.errors.some(function (e) { return e.field === 'voiceId'; })).toBe(true);

    const v2SgVoice = cosy.validateCosyvoiceConfig(fxExp.cosyvoiceConfig({
      region: 'ap-southeast-1', modelId: 'cosyvoice-v3-flash', voiceId: 'longxiaochun_v2'
    }));
    expect(v2SgVoice.ok).toBe(false);
    expect(v2SgVoice.errors.some(function (e) { return e.field === 'voiceId'; })).toBe(true);
  });

  it('sends the official SpeechSynthesizer request and parses the audio response', async function () {
    const made = fx2.makePendingSuccess({ format: 'mp3', requestId: 'req-cosy-1', audioId: 'aud-cosy-1' });
    const s = cosySetup({
      queue: [made],
      config: { instruction: '温柔语气', enableSsml: true }
    });
    const result = await s.adapter.synthesize(cosyReq());

    expect(s.transport.calls.request.length).toBe(1);
    const call = s.transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe(COSY_ENDPOINT);
    expect(call.headers['Authorization']).toBe('Bearer ' + MOCK_KEY);
    expect(call.headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(call.body.toString('utf8'));
    expect(body.model).toBe('cosyvoice-v3-flash');
    expect(body.input.text).toBe('你好，M4 分组 C 测试。');
    expect(body.input.voice).toBe('longanyang');
    expect(body.input.format).toBe('mp3');
    expect(body.input.sample_rate).toBe(24000);
    expect(body.input.volume).toBe(50);
    expect(body.input.rate).toBe(1);
    expect(body.input.pitch).toBe(1);
    expect(body.input.enable_ssml).toBe(true);
    expect(body.input.instruction).toBe('温柔语气');
    expect(JSON.stringify(body)).not.toContain(MOCK_KEY);

    expect(s.transport.calls.download.length).toBe(1);
    expect(s.transport.calls.download[0].url).toBe(made.audioUrl);
    expect(JSON.stringify(s.transport.calls.download[0].opts || {})).not.toContain(MOCK_KEY);

    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('aliyun-cosyvoice');
    expect(result.modelId).toBe('cosyvoice-v3-flash');
    expect(result.voiceId).toBe('longanyang');
    expect(result.providerRequestId).toBe('req-cosy-1');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.sampleRate).toBe(44100);
    expect(result.audio.channels).toBe(2);
    expect(result.usage.characters).toBe(4);
    expect(result.providerMeta.cosyvoiceRequestId).toBe('req-cosy-1');
    expect(result.providerMeta.cosyvoiceAudioId).toBe('aud-cosy-1');
    expect(result.providerMeta.finishReason).toBe('stop');
    expect(result.providerMeta.requestedFormat).toBe('mp3');
    expect(JSON.stringify(result)).not.toContain(MOCK_KEY);
  });

  it('rejects unsupported capability requests and voice/model mismatches before any HTTP call', async function () {
    const lang = cosySetup({ queue: [] });
    const eLang = await capture(lang.adapter.synthesize(cosyReq({ language: 'zh-CN' })));
    expect(eLang.code).toBe('unsupported_capability');
    expect(eLang.providerCode).toBe('language-unsupported');
    expect(lang.transport.calls.request.length).toBe(0);

    const ts = cosySetup({ queue: [] });
    const eTs = await capture(ts.adapter.synthesize(cosyReq({ timestamps: 'word' })));
    expect(eTs.code).toBe('unsupported_capability');
    expect(eTs.providerCode).toBe('timestamps-unsupported');

    const mismatch = cosySetup({ queue: [] });
    const eMismatch = await capture(mismatch.adapter.synthesize(cosyReq({
      modelId: 'cosyvoice-v3-plus', voiceId: 'longhuhu_v3'
    })));
    expect(eMismatch.code).toBe('invalid_request');
    expect(eMismatch.providerCode).toBe('voice-model-mismatch');
    expect(mismatch.transport.calls.request.length).toBe(0);

    const ghost = cosySetup({ queue: [] });
    const eGhost = await capture(ghost.adapter.synthesize(cosyReq({ voiceId: 'ghost-voice' })));
    expect(eGhost.code).toBe('invalid_request');
    expect(eGhost.providerCode).toBe('voice-not-registered');
    expect(ghost.transport.calls.request.length).toBe(0);

    const v2Sg = cosySetup({
      queue: [],
      config: { region: 'ap-southeast-1', workspaceId: COSY_WORKSPACE, modelId: 'cosyvoice-v2', voiceId: 'longxiaochun_v2' }
    });
    const eV2Sg = await capture(v2Sg.adapter.synthesize(cosyReq({ modelId: 'cosyvoice-v2', voiceId: 'longxiaochun_v2' })));
    expect(eV2Sg.code).toBe('invalid_request');
    expect(eV2Sg.providerCode).toBe('invalid-config');
    expect(v2Sg.transport.calls.request.length).toBe(0);

    const eu = cosySetup({ queue: [], config: { region: 'eu-central-1', workspaceId: COSY_WORKSPACE } });
    const eEu = await capture(eu.adapter.synthesize(cosyReq()));
    expect(eEu.code).toBe('invalid_request');
    expect(eEu.errors.some(function (e) { return e.field === 'region'; })).toBe(true);
  });

  it('maps vendor/HTTP errors and credential failures without leaking the API key', async function () {
    const cases = [
      { status: 401, body: { request_id: 'req-cosy-401', code: 'InvalidApiKey', message: 'Invalid API-key provided.' }, expect: 'auth_failed', providerCode: 'InvalidApiKey' },
      { status: 403, body: { request_id: 'req-cosy-403', code: 'Arrearage', message: 'account in arrears' }, expect: 'billing_required', providerCode: 'Arrearage' },
      { status: 400, body: { request_id: 'req-cosy-400', code: 'InvalidParameter', message: 'bad param' }, expect: 'invalid_request', providerCode: 'InvalidParameter' },
      { status: 429, body: { request_id: 'req-cosy-429', code: 'Throttling', message: 'slow down' }, expect: 'rate_limited', providerCode: 'Throttling' },
      { status: 500, body: { request_id: 'req-cosy-500', code: 'InternalError', message: 'boom' }, expect: 'server_error', providerCode: 'InternalError' }
    ];
    for (const c of cases) {
      const s = cosySetup({ queue: [{ response: fx2.makeErrorResponse(c.status, c.body) }] });
      const err = await capture(s.adapter.synthesize(cosyReq()));
      expect(err.code).toBe(c.expect);
      expect(err.providerStatus).toBe(c.status);
      expect(err.providerId).toBe('aliyun-cosyvoice');
      expect(err.requestId).toBe(c.body.request_id);
      if (c.providerCode) expect(err.providerCode).toBe(c.providerCode);
      expectsSecretFree(err);
    }

    const plain500 = cosySetup({ queue: [{ response: rawResponse(500, 'gateway error') }] });
    const ePlain = await capture(plain500.adapter.synthesize(cosyReq()));
    expect(ePlain.code).toBe('server_error');
    expect(ePlain.providerStatus).toBe(500);

    const noKey = cosySetup({ queue: [], key: '' });
    const eNoKey = await capture(noKey.adapter.synthesize(cosyReq()));
    expect(eNoKey.code).toBe('auth_required');
    expect(eNoKey.providerCode).toBe('api-key-missing');

    const mismatch = cosySetup({ queue: [], binding: { workspaceId: 'other-workspace', region: 'cn-beijing' } });
    const eMismatch = await capture(mismatch.adapter.synthesize(cosyReq()));
    expect(eMismatch.code).toBe('auth_failed');
    expect(eMismatch.providerCode).toBe('credential-binding-mismatch');
    expect(mismatch.transport.calls.request.length).toBe(0);
  });

  it('maps protocol errors (invalid JSON, missing output/URL, non-stop finish reason)', async function () {
    const badJson = cosySetup({ queue: [{ response: rawResponse(200, 'not-json') }] });
    const eBadJson = await capture(badJson.adapter.synthesize(cosyReq()));
    expect(eBadJson.code).toBe('protocol_error');
    expect(eBadJson.providerCode).toBe('invalid-json');

    const noOutput = cosySetup({ queue: [{ response: jsonResponse(200, { request_id: 'req-cosy-nooutput' }) }] });
    const eNoOutput = await capture(noOutput.adapter.synthesize(cosyReq()));
    expect(eNoOutput.code).toBe('protocol_error');
    expect(eNoOutput.providerCode).toBe('invalid-response');

    const pending = cosySetup({
      queue: [{ response: fx2.makeSuccessResponse(mkTempUrl('cosy-pending'), { requestId: 'req-cosy-pending', finishReason: 'null' }) }]
    });
    const ePending = await capture(pending.adapter.synthesize(cosyReq()));
    expect(ePending.code).toBe('protocol_error');
    expect(ePending.providerCode).toBe('finish-reason-not-stop');
    expect(ePending.requestId).toBe('req-cosy-pending');

    const noUrl = cosySetup({
      queue: [{ response: fx2.makeSuccessResponse('', { requestId: 'req-cosy-nourl' }) }]
    });
    const eNoUrl = await capture(noUrl.adapter.synthesize(cosyReq()));
    expect(eNoUrl.code).toBe('protocol_error');
    expect(eNoUrl.providerCode).toBe('missing-audio-url');
    expect(eNoUrl.requestId).toBe('req-cosy-nourl');

    const mismatchMade = fx2.makePendingSuccess({ format: 'wav', requestId: 'req-cosy-fmt' });
    const fmt = cosySetup({ queue: [mismatchMade] });
    const eFmt = await capture(fmt.adapter.synthesize(cosyReq({ format: 'mp3' })));
    expect(eFmt.code).toBe('protocol_error');
    expect(eFmt.providerCode).toBe('audio-format-mismatch');
  });

  it('enforces timeout and AbortSignal cancellation', async function () {
    const slow = cosySetup({ queue: [{ hang: true }], timeoutMs: 30 });
    const eTimeout = await capture(slow.adapter.synthesize(cosyReq(), { timeoutMs: 30 }));
    expect(eTimeout.code).toBe('timeout');
    expect(slow.transport.calls.request.length).toBe(1);

    const pre = cosySetup({ queue: [] });
    const preCtrl = new AbortController();
    preCtrl.abort();
    const ePre = await capture(pre.adapter.synthesize(cosyReq(), { signal: preCtrl.signal }));
    expect(ePre.code).toBe('cancelled');
    expect(pre.transport.calls.request.length).toBe(0);

    const during = cosySetup({ queue: [{ hang: true }], timeoutMs: 5000 });
    const ctrl = new AbortController();
    const p = during.adapter.synthesize(cosyReq(), { signal: ctrl.signal, timeoutMs: 5000 });
    await new Promise(function (r) { setTimeout(r, 20); });
    expect(during.transport.calls.request.length).toBe(1);
    ctrl.abort();
    const eDuring = await capture(p);
    expect(eDuring.code).toBe('cancelled');
  });
});

// ===== aliyun-minimax =======================================================

describe('M4 Group C · aliyun-minimax', function () {
  it('declares the official endpoint, optional workspace host, models and language_boost list', function () {
    expect(minimax.SUPPORTED_REGIONS).toEqual(['cn-beijing']);
    expect(minimax.MODEL_IDS).toEqual([
      'MiniMax/speech-2.8-hd', 'MiniMax/speech-02-hd',
      'MiniMax/speech-2.8-turbo', 'MiniMax/speech-02-turbo'
    ]);
    expect(minimax.CAPABILITIES.formats).toEqual(['mp3', 'wav', 'flac']);
    expect(minimax.buildEndpoint({ region: 'cn-beijing', workspaceId: '' })).toBe(MINIMAX_ENDPOINT);
    expect(minimax.buildEndpoint({ region: 'cn-beijing', workspaceId: 'ws-rokit-mm' }))
      .toBe('https://ws-rokit-mm.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');

    let badRegion = null;
    try { minimax.buildEndpoint({ region: 'ap-southeast-1', workspaceId: '' }); } catch (e) { badRegion = e; }
    expect(badRegion).toBeTruthy();
    expect(badRegion.code).toBe('invalid_request');
    expect(badRegion.providerCode).toBe('invalid-region');

    let badWs = null;
    try { minimax.buildEndpoint({ region: 'cn-beijing', workspaceId: 'bad ws' }); } catch (e) { badWs = e; }
    expect(badWs).toBeTruthy();
    expect(badWs.code).toBe('invalid_request');
    expect(badWs.providerCode).toBe('invalid-workspace-id');

    expect(minimax.LANGUAGE_BOOSTS).toContain('Afrikaans');
    expect(minimax.LANGUAGE_BOOSTS).toContain('auto');
    expect(minimax.LANGUAGE_BOOSTS).toContain('Chinese');
    expect(minimax.LANGUAGE_BOOSTS).toContain('Chinese,Yue');
    expect(minimax.LANGUAGE_BOOSTS).toContain('English');
  });

  it('validates language_boost, emotions, whisper restriction and numeric ranges', function () {
    const base = fx3.makeMinimaxBaseConfig();
    expect(minimax.validateMinimaxConfig(base).ok).toBe(true);

    const afr = minimax.validateMinimaxConfig(Object.assign({}, base, { languageBoost: 'Afrikaans' }));
    expect(afr.ok).toBe(true);
    expect(afr.value.languageBoost).toBe('Afrikaans');

    const klingon = minimax.validateMinimaxConfig(Object.assign({}, base, { languageBoost: 'Klingon' }));
    expect(klingon.ok).toBe(false);
    expect(klingon.errors.some(function (e) { return e.field === 'languageBoost'; })).toBe(true);

    const whisper28 = minimax.validateMinimaxConfig(Object.assign({}, base, { modelId: 'MiniMax/speech-2.8-hd', emotion: 'whisper' }));
    expect(whisper28.ok).toBe(false);
    expect(whisper28.errors.some(function (e) { return e.field === 'emotion'; })).toBe(true);
    const whisper02 = minimax.validateMinimaxConfig(Object.assign({}, base, { modelId: 'MiniMax/speech-02-hd', emotion: 'whisper' }));
    expect(whisper02.ok).toBe(true);

    const pcm = minimax.validateMinimaxConfig(Object.assign({}, base, { format: 'pcm' }));
    expect(pcm.ok).toBe(false);
    expect(pcm.errors.some(function (e) { return e.field === 'format'; })).toBe(true);

    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { vol: 0 })).ok).toBe(false);
    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { vol: 10 })).ok).toBe(true);
    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { pitch: 1.5 })).ok).toBe(false);
    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { pitch: -12 })).ok).toBe(true);
    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { speed: 0.4 })).ok).toBe(false);
    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { streaming: true, outputFormat: 'url' })).ok).toBe(false);
    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { excludeAggregatedAudio: true })).ok).toBe(false);
    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { forceCbr: true })).ok).toBe(false);
    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { streaming: true, format: 'mp3', forceCbr: true })).ok).toBe(true);
    expect(minimax.validateMinimaxConfig(Object.assign({}, base, { workspaceId: 'bad ws' })).ok).toBe(false);
  });

  it('sends the official multimodal-generation request and parses hex audio + top-level trace_id', async function () {
    const made = fx3.makeMinimaxSuccess({ format: 'mp3', requestId: 'req-mm-1', traceId: 'trace-top-1' });
    const s = minimaxSetup({
      queue: [made],
      config: {
        languageBoost: 'Afrikaans',
        pronunciationTone: ['重庆/(chong2 qing4)'],
        bitRate: 128000,
        emotion: 'calm',
        textNormalization: true,
        latexRead: false,
        speed: 1.2,
        vol: 2,
        pitch: 2,
        channel: 1
      }
    });
    const result = await s.adapter.synthesize(mmReq());

    expect(s.transport.calls.request.length).toBe(1);
    const call = s.transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe(MINIMAX_ENDPOINT);
    expect(call.headers['Authorization']).toBe('Bearer ' + MOCK_KEY);
    expect(call.headers['Content-Type']).toBe('application/json');
    expect(call.headers['X-DashScope-SSE']).toBeUndefined();

    const body = JSON.parse(call.body.toString('utf8'));
    expect(body.model).toBe('MiniMax/speech-2.8-hd');
    expect(body.input.text).toBe('你好，M4 分组 C 测试。');
    expect(body.input.voice_setting).toEqual({
      voice_id: 'male-qn-qingse',
      speed: 1.2,
      vol: 2,
      pitch: 2,
      emotion: 'calm',
      text_normalization: true,
      latex_read: false
    });
    expect(body.input.audio_setting).toEqual({
      sample_rate: 32000,
      format: 'mp3',
      channel: 1,
      bitrate: 128000
    });
    expect(body.input.output_format).toBe('hex');
    expect(body.input.language_boost).toBe('Afrikaans');
    expect(body.input.pronunciation_dict).toEqual({ tone: ['重庆/(chong2 qing4)'] });
    expect(JSON.stringify(body)).not.toContain(MOCK_KEY);

    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('aliyun-minimax');
    expect(result.modelId).toBe('MiniMax/speech-2.8-hd');
    expect(result.voiceId).toBe('male-qn-qingse');
    expect(result.providerRequestId).toBe('req-mm-1');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.sampleRate).toBe(44100);
    expect(result.audio.channels).toBe(2);
    expect(result.usage.characters).toBe(4);
    expect(result.providerMeta.minimaxRequestId).toBe('req-mm-1');
    expect(result.providerMeta.traceId).toBe('trace-top-1');
    expect(result.providerMeta.outputFormat).toBe('hex');
    expect(result.providerMeta.streamed).toBe(false);
    expect(result.providerMeta.audioFormat).toBe('mp3');
    expect(result.providerMeta.usageCharacters).toBe(4);
    expect(JSON.stringify(result)).not.toContain(MOCK_KEY);
  });

  it('reads the official output.trace_id location, url output mode and workspace host', async function () {
    // Official response example places trace_id inside output (no top-level trace_id).
    const made = fx3.makeMinimaxSuccess({ format: 'mp3', requestId: 'req-mm-trace' });
    const bodyObj = made.bodyObj;
    delete bodyObj.trace_id;
    bodyObj.output.trace_id = 'trace-output-1';
    const item = {
      response: jsonResponse(200, bodyObj),
      audioBuffer: made.audioBuffer,
      format: 'mp3'
    };
    const s = minimaxSetup({ queue: [item] });
    const result = await s.adapter.synthesize(mmReq());
    expect(result.providerMeta.traceId).toBe('trace-output-1');

    // output_format=url downloads through downloadAudio without Authorization.
    const urlMade = fx3.makeMinimaxSuccess({ outputFormat: 'url', format: 'mp3', requestId: 'req-mm-url' });
    const urlSetup = minimaxSetup({ queue: [urlMade], config: { outputFormat: 'url' } });
    const urlResult = await urlSetup.adapter.synthesize(mmReq());
    const urlBody = JSON.parse(urlSetup.transport.calls.request[0].body.toString('utf8'));
    expect(urlBody.input.output_format).toBe('url');
    expect(urlSetup.transport.calls.download.length).toBe(1);
    expect(urlSetup.transport.calls.download[0].url).toBe(urlMade.audioUrl);
    expect(JSON.stringify(urlSetup.transport.calls.download[0].opts || {})).not.toContain(MOCK_KEY);
    expect(urlResult.audio.format).toBe('mp3');
    expect(urlResult.providerMeta.outputFormat).toBe('url');

    // Optional workspace host.
    const wsMade = fx3.makeMinimaxSuccess({ format: 'mp3', requestId: 'req-mm-ws' });
    const wsSetup = minimaxSetup({
      queue: [wsMade],
      config: { workspaceId: 'ws-rokit-mm' },
      binding: { workspaceId: 'ws-rokit-mm', region: 'cn-beijing' }
    });
    await wsSetup.adapter.synthesize(mmReq());
    expect(wsSetup.transport.calls.request[0].url)
      .toBe('https://ws-rokit-mm.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
  });

  it('rejects invalid requests/config before HTTP and maps protocol errors', async function () {
    const tooLong = minimaxSetup({ queue: [] });
    const eLong = await capture(tooLong.adapter.synthesize(mmReq({ text: 'a'.repeat(10001) })));
    expect(eLong.code).toBe('invalid_request');
    expect(eLong.providerCode).toBe('text-too-long');
    expect(tooLong.transport.calls.request.length).toBe(0);

    const badModel = minimaxSetup({ queue: [] });
    const eModel = await capture(badModel.adapter.synthesize(mmReq({ modelId: 'MiniMax/speech-99' })));
    expect(eModel.code).toBe('unsupported_capability');
    expect(eModel.providerCode).toBe('unsupported-model');

    const modelMismatch = minimaxSetup({ queue: [] });
    const eModelMismatch = await capture(modelMismatch.adapter.synthesize(mmReq({ modelId: 'MiniMax/speech-02-hd' })));
    expect(eModelMismatch.code).toBe('invalid_request');
    expect(eModelMismatch.providerCode).toBe('model-mismatch');
    expect(modelMismatch.transport.calls.request.length).toBe(0);

    const ghostVoice = minimaxSetup({ queue: [], config: { voiceId: 'ghost-voice' } });
    const eVoice = await capture(ghostVoice.adapter.synthesize(mmReq({ voiceId: 'ghost-voice' })));
    expect(eVoice.code).toBe('invalid_request');
    expect(eVoice.providerCode).toBe('voice-not-registered');
    expect(ghostVoice.transport.calls.request.length).toBe(0);

    const pcmReq = minimaxSetup({ queue: [] });
    const ePcm = await capture(pcmReq.adapter.synthesize(mmReq({ format: 'pcm' })));
    expect(ePcm.code).toBe('invalid_request');
    expect(Array.isArray(ePcm.errors)).toBe(true);
    expect(ePcm.errors.some(function (e) { return e.field === 'format'; })).toBe(true);
    expect(pcmReq.transport.calls.request.length).toBe(0);

    const badJson = minimaxSetup({ queue: [{ response: rawResponse(200, '<not-json>') }] });
    const eBadJson = await capture(badJson.adapter.synthesize(mmReq()));
    expect(eBadJson.code).toBe('protocol_error');
    expect(eBadJson.providerCode).toBe('invalid-json');

    const noOutput = minimaxSetup({ queue: [{ response: jsonResponse(200, { request_id: 'req-mm-noout' }) }] });
    const eNoOutput = await capture(noOutput.adapter.synthesize(mmReq()));
    expect(eNoOutput.code).toBe('protocol_error');
    expect(eNoOutput.providerCode).toBe('invalid-response');

    const noData = minimaxSetup({
      queue: [{ response: jsonResponse(200, { request_id: 'req-mm-nodata', output: { base_resp: { status_code: 0 } } }) }]
    });
    const eNoData = await capture(noData.adapter.synthesize(mmReq()));
    expect(eNoData.code).toBe('protocol_error');
    expect(eNoData.providerCode).toBe('invalid-response');

    const incomplete = minimaxSetup({
      queue: [{ response: jsonResponse(200, { request_id: 'req-mm-inc', output: { base_resp: { status_code: 0 }, data: { status: 1, audio: '00' } } }) }]
    });
    const eIncomplete = await capture(incomplete.adapter.synthesize(mmReq()));
    expect(eIncomplete.code).toBe('protocol_error');
    expect(eIncomplete.providerCode).toBe('incomplete-audio-status');

    const missingAudio = minimaxSetup({
      queue: [{ response: jsonResponse(200, { request_id: 'req-mm-noaudio', output: { base_resp: { status_code: 0 }, data: { status: 2, audio: '' } } }) }]
    });
    const eMissing = await capture(missingAudio.adapter.synthesize(mmReq()));
    expect(eMissing.code).toBe('protocol_error');
    expect(eMissing.providerCode).toBe('missing-audio-data');

    const badHex = minimaxSetup({
      queue: [{ response: jsonResponse(200, { request_id: 'req-mm-badhex', output: { base_resp: { status_code: 0 }, data: { status: 2, audio: 'zz' } } }) }]
    });
    const eHex = await capture(badHex.adapter.synthesize(mmReq()));
    expect(eHex.code).toBe('protocol_error');
    expect(eHex.providerCode).toBe('invalid-audio-hex');

    const fmtMade = fx3.makeMinimaxSuccess({ format: 'mp3', requestId: 'req-mm-fmt', extraInfo: { audio_format: 'wav' } });
    const fmt = minimaxSetup({ queue: [fmtMade] });
    const eFmt = await capture(fmt.adapter.synthesize(mmReq()));
    expect(eFmt.code).toBe('protocol_error');
    expect(eFmt.providerCode).toBe('audio-format-mismatch');
  });

  it('maps official MiniMax base_resp codes and HTTP statuses without leaking the API key', async function () {
    const vendorCases = [
      { code: 1000, expect: 'server_error' },
      { code: 1001, expect: 'timeout' },
      { code: 1002, expect: 'rate_limited' },
      { code: 1004, expect: 'auth_failed' },
      { code: 1039, expect: 'rate_limited' },
      { code: 1042, expect: 'invalid_request' },
      { code: 2013, expect: 'invalid_request' }
    ];
    for (const c of vendorCases) {
      const s = minimaxSetup({
        queue: [{
          response: jsonResponse(200, {
            request_id: 'req-mm-e' + c.code,
            output: { base_resp: { status_code: c.code, status_msg: 'mock error' } }
          })
        }]
      });
      const err = await capture(s.adapter.synthesize(mmReq()));
      expect(err.code).toBe(c.expect);
      expect(err.providerCode).toBe(String(c.code));
      expect(err.requestId).toBe('req-mm-e' + c.code);
      expect(err.providerId).toBe('aliyun-minimax');
      expectsSecretFree(err);
    }

    const http400 = minimaxSetup({
      queue: [{
        response: jsonResponse(400, {
          request_id: 'req-mm-400',
          output: { base_resp: { status_code: 1042, status_msg: 'bad input' } }
        })
      }]
    });
    const e400 = await capture(http400.adapter.synthesize(mmReq()));
    expect(e400.code).toBe('invalid_request');
    expect(e400.providerStatus).toBe(400);
    expect(e400.providerCode).toBe('1042');
    expectsSecretFree(e400);

    const http401 = minimaxSetup({
      queue: [{ response: jsonResponse(401, { request_id: 'req-mm-401', code: 'InvalidApiKey', message: 'unauthorized' }) }]
    });
    const e401 = await capture(http401.adapter.synthesize(mmReq()));
    expect(e401.code).toBe('auth_failed');
    expect(e401.providerStatus).toBe(401);
    expectsSecretFree(e401);

    const http429 = minimaxSetup({
      queue: [{ response: jsonResponse(429, { request_id: 'req-mm-429', code: 'Throttling', message: 'slow down' }) }]
    });
    const e429 = await capture(http429.adapter.synthesize(mmReq()));
    expect(e429.code).toBe('rate_limited');
    expect(e429.providerStatus).toBe(429);

    const http500 = minimaxSetup({ queue: [{ response: rawResponse(500, 'internal error') }] });
    const e500 = await capture(http500.adapter.synthesize(mmReq()));
    expect(e500.code).toBe('server_error');
    expect(e500.providerStatus).toBe(500);
    expectsSecretFree(e500);

    // Official error body carries trace_id inside output.
    const traceErr = minimaxSetup({
      queue: [{
        response: jsonResponse(400, {
          request_id: 'req-mm-502',
          output: { base_resp: { status_code: 1004, status_msg: 'auth failed' }, trace_id: 'trace-out-err' }
        })
      }]
    });
    const eTrace = await capture(traceErr.adapter.synthesize(mmReq()));
    expect(eTrace.code).toBe('auth_failed');
    expect(eTrace.traceId).toBe('trace-out-err');
    expect(eTrace.requestId).toBe('req-mm-502');
  });

  it('supports SSE streaming, aggregates chunks and reads output.trace_id from events', async function () {
    const sse = fx3.makeSseEvents({ format: 'mp3', parts: 3 });
    const s = minimaxSetup({ queue: [{ events: sse.events, format: 'mp3' }], config: { streaming: true } });
    const result = await s.adapter.synthesize(mmReq());

    expect(s.transport.calls.request.length).toBe(0);
    expect(s.transport.calls.sse.length).toBe(1);
    const call = s.transport.calls.sse[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe(MINIMAX_ENDPOINT);
    expect(call.headers['Authorization']).toBe('Bearer ' + MOCK_KEY);
    expect(call.headers['X-DashScope-SSE']).toBe('enable');
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body.input.stream_options).toBeUndefined();
    expect(body.input.output_format).toBe('hex');

    expect(result.audio.format).toBe('mp3');
    expect(result.audio.buffer.length).toBe(sse.audioBuffer.length);
    expect(result.providerMeta.streamed).toBe(true);
    expect(result.providerMeta.minimaxRequestId).toBe('req-minimax-sse-1');
    expect(result.providerMeta.traceId).toBe('trace-minimax-sse-1');

    // exclude_aggregated_audio sends stream_options and aggregates chunk frames.
    const noAgg = fx3.makeSseEvents({ format: 'mp3', parts: 2, excludeAggregatedAudio: true });
    const s2 = minimaxSetup({
      queue: [{ events: noAgg.events, format: 'mp3' }],
      config: { streaming: true, excludeAggregatedAudio: true }
    });
    const r2 = await s2.adapter.synthesize(mmReq());
    const body2 = JSON.parse(s2.transport.calls.sse[0].body.toString('utf8'));
    expect(body2.input.stream_options).toEqual({ exclude_aggregated_audio: true });
    expect(r2.audio.buffer.length).toBe(noAgg.audioBuffer.length);
    expect(r2.providerMeta.streamed).toBe(true);

    // Official shape: trace_id inside output of SSE events.
    const sse3 = fx3.makeSseEvents({ format: 'mp3', parts: 2 });
    const events3 = sse3.events.map(function (ev) {
      const clone = JSON.parse(JSON.stringify(ev));
      delete clone.trace_id;
      if (clone.output) clone.output.trace_id = 'trace-sse-output';
      return clone;
    });
    const s3 = minimaxSetup({ queue: [{ events: events3, format: 'mp3' }], config: { streaming: true } });
    const r3 = await s3.adapter.synthesize(mmReq());
    expect(r3.providerMeta.traceId).toBe('trace-sse-output');

    // SSE base_resp error mapping (official output.trace_id location).
    const errEvents = [{
      request_id: 'req-sse-err',
      output: { base_resp: { status_code: 1002, status_msg: 'rate limited' }, trace_id: 'trace-sse-err-out' }
    }];
    const s4 = minimaxSetup({ queue: [{ events: errEvents, format: 'mp3' }], config: { streaming: true } });
    const e4 = await capture(s4.adapter.synthesize(mmReq()));
    expect(e4.code).toBe('rate_limited');
    expect(e4.providerId).toBe('aliyun-minimax');
    expect(e4.traceId).toBe('trace-sse-err-out');
    expectsSecretFree(e4);

    const empty = minimaxSetup({ queue: [{ events: [], format: 'mp3' }], config: { streaming: true } });
    const eEmpty = await capture(empty.adapter.synthesize(mmReq()));
    expect(eEmpty.code).toBe('protocol_error');
    expect(eEmpty.providerCode).toBe('empty-sse-stream');
  });

  it('enforces timeout and AbortSignal cancellation for sync and streaming calls', async function () {
    const slow = minimaxSetup({ queue: [{ hang: true }], timeoutMs: 30 });
    const eTimeout = await capture(slow.adapter.synthesize(mmReq(), { timeoutMs: 30 }));
    expect(eTimeout.code).toBe('timeout');
    expect(slow.transport.calls.request.length).toBe(1);

    const slowSse = minimaxSetup({ queue: [{ hang: true }], config: { streaming: true }, timeoutMs: 30 });
    const eSseTimeout = await capture(slowSse.adapter.synthesize(mmReq(), { timeoutMs: 30 }));
    expect(eSseTimeout.code).toBe('timeout');
    expect(slowSse.transport.calls.sse.length).toBe(1);

    const pre = minimaxSetup({ queue: [] });
    const preCtrl = new AbortController();
    preCtrl.abort();
    const ePre = await capture(pre.adapter.synthesize(mmReq(), { signal: preCtrl.signal }));
    expect(ePre.code).toBe('cancelled');
    expect(pre.transport.calls.request.length).toBe(0);

    const during = minimaxSetup({ queue: [{ hang: true }], timeoutMs: 5000 });
    const ctrl = new AbortController();
    const p = during.adapter.synthesize(mmReq(), { signal: ctrl.signal, timeoutMs: 5000 });
    await new Promise(function (r) { setTimeout(r, 20); });
    expect(during.transport.calls.request.length).toBe(1);
    ctrl.abort();
    const eDuring = await capture(p);
    expect(eDuring.code).toBe('cancelled');
  });
});
