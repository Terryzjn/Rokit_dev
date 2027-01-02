'use strict';

const http = require('http');
const qwen = require('../electron/voice/providers/qwen-tts');
const { createDefaultVoiceCatalog } = require('../electron/voice/catalog');
const {
  createOnlineVoiceCatalog,
  createQwenVoiceMetadata
} = require('../electron/voice/online-catalog');
const credentials = require('../electron/voice/credentials');
const errors = require('../electron/voice/errors');
const { createHttpClient } = require('../electron/voice/http-client');
const fx = require('./helpers/voice-phase2b-fixtures');

const MOCK_KEY = 'mock-qwen-key-0123456789abcdef';

async function setup(opts) {
  const o = opts || {};
  const backend = credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({ backend: backend });
  if (o.key !== null) await store.setApiKey(qwen.PROVIDER_ID, o.key || MOCK_KEY);
  const transport = fx.createMockTransport(o.queue || []);
  const config = fx.makeBaseConfig(o.config);
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId, region: config.region };
  const provider = qwen.createQwenTtsProvider({
    credentialStore: o.noStore ? null : store,
    httpClient: transport,
    binding: binding,
    config: config,
    timeoutMs: o.timeoutMs
  });
  const adapter = provider.createContentAdapter(o.adapterOptions || {});
  return { provider: provider, adapter: adapter, transport: transport, store: store, backend: backend, config: config };
}

function makeReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: qwen.PROVIDER_ID,
    modelId: qwen.MODEL_ID,
    voiceId: 'longanhuan_v3.1',
    text: '你好，这是 Phase 2B 测试。',
    format: 'mp3',
    sampleRate: 24000,
    rate: 1,
    pitch: 1,
    volume: 50
  }, overrides || {});
}

async function capture(p) {
  try { await p; } catch (e) { return e; }
  throw new Error('expected promise rejection');
}

describe('Phase 2B Qwen TTS · provider, catalog and capability registration', function () {
  it('keeps the default catalog local-only and registers Qwen only in the online catalog', function () {
    const local = createDefaultVoiceCatalog();
    expect(local.listProviders().map(function (p) { return p.id; })).toEqual(['local-xtts']);
    expect(local.getProvider(qwen.PROVIDER_ID)).toBeNull();

    const online = createOnlineVoiceCatalog();
    const provider = online.getProvider(qwen.PROVIDER_ID);
    expect(provider).toBeTruthy();
    expect(provider.kind).toBe('ONLINE_SERVICE');
    expect(provider.kind).not.toBe('LOCAL_MODEL');
    expect(provider.isLocal).toBe(false);
    expect(provider.authModes).toEqual(['api-key']);

    const voices = online.listVoices({ providerId: qwen.PROVIDER_ID });
    expect(voices.map(function (v) { return v.voiceId; }).sort()).toEqual(qwen.VOICE_IDS.slice().sort());
    expect(voices.length).toBe(8);
    for (const v of voices) {
      expect(v.source).toBe('system');
      expect(v.modelId).toBe(qwen.MODEL_ID);
      expect(v.externalVoiceId).toBe(v.voiceId);
    }

    const resolved = online.resolveConfig({
      providerId: qwen.PROVIDER_ID,
      modelId: qwen.MODEL_ID,
      voiceId: 'longanhuan_v3.1'
    });
    expect(resolved.provider.kind).toBe('ONLINE_SERVICE');
    expect(resolved.provider.isLocal).toBe(false);
    expect(resolved.capabilities.voiceClone).toBe(false);
    expect(resolved.capabilities.voiceDesign).toBe(false);
    expect(resolved.capabilities.streaming).toBe('none');
    expect(resolved.capabilities.timestamps).toBe('none');
    expect(resolved.capabilities.contentTts).toBe(true);
    expect(resolved.capabilities.realtimeConversation).toBe(false);
    expect(resolved.capabilities.formats).toEqual(['mp3', 'wav', 'opus']);
    expect(resolved.capabilities.sampleRates).toEqual(qwen.SUPPORTED_SAMPLE_RATES.slice());
    expect(resolved.capabilities.rateControl).toBe(true);
    expect(resolved.capabilities.pitchControl).toBe(true);
    expect(resolved.capabilities.ssml).toBe(true);
  });

  it('rejects unregistered voices and unbacked capability claims at catalog level', function () {
    const online = createOnlineVoiceCatalog();
    expect(function () {
      online.resolveConfig({ providerId: qwen.PROVIDER_ID, modelId: qwen.MODEL_ID, voiceId: 'unregistered-voice' });
    }).toThrow(expect.objectContaining({ code: 'invalid_request' }));

    expect(function () {
      online.resolveConfig({
        providerId: qwen.PROVIDER_ID,
        modelId: qwen.MODEL_ID,
        voiceId: 'longanhuan_v3.1',
        claimedCapabilities: { voiceClone: true }
      });
    }).toThrow(expect.objectContaining({ code: 'unsupported_capability' }));

    expect(function () {
      online.resolveConfig({
        providerId: qwen.PROVIDER_ID,
        modelId: qwen.MODEL_ID,
        voiceId: 'longanhuan_v3.1',
        claimedCapabilities: { streaming: 'sse' }
      });
    }).toThrow(expect.objectContaining({ code: 'unsupported_capability' }));
  });

  it('reserves cloned/designed voice metadata without registering or uploading them', function () {
    const online = createOnlineVoiceCatalog();
    const cloned = createQwenVoiceMetadata({
      voiceId: 'qwen-cloned-1', source: 'cloned', displayName: 'My Cloned', externalVoiceId: 'ext-1'
    });
    expect(cloned.providerId).toBe(qwen.PROVIDER_ID);
    expect(cloned.modelId).toBe(qwen.MODEL_ID);
    expect(cloned.source).toBe('cloned');
    expect(cloned.externalVoiceId).toBe('ext-1');

    const designed = createQwenVoiceMetadata({
      voiceId: 'qwen-designed-1', source: 'designed', displayName: 'My Design'
    });
    expect(designed.source).toBe('designed');

    const fallback = createQwenVoiceMetadata({ voiceId: 'qwen-unknown-1', source: 'something-else' });
    expect(fallback.source).toBe('system');

    expect(function () { createQwenVoiceMetadata({ source: 'cloned' }); }).toThrow();
    expect(online.getVoice(qwen.PROVIDER_ID, qwen.MODEL_ID, 'qwen-cloned-1')).toBeNull();
    expect(online.listVoices({ providerId: qwen.PROVIDER_ID }).some(function (v) {
      return v.source === 'cloned' || v.source === 'designed';
    })).toBe(false);
  });

  it('creates a valid online provider descriptor with no realtime adapter or clone upload', function () {
    const provider = qwen.createQwenTtsProvider();
    expect(provider.id).toBe('aliyun-qwen');
    expect(provider.kind).toBe('ONLINE_SERVICE');
    expect(provider.providerKind).toBe('ONLINE_SERVICE');
    expect(provider.isLocal).toBe(false);
    expect(provider.authModes).toEqual(['api-key']);
    expect(provider.models.length).toBe(1);
    expect(provider.models[0].modelId).toBe('qwen-audio-3.1-tts-flash');
    expect(provider.createRealtimeAdapter).toBeUndefined();
    expect(provider.capabilities.voiceClone).toBe(false);
    expect(provider.capabilities.voiceDesign).toBe(false);
    expect(provider.capabilities.realtimeConversation).toBe(false);
    expect(typeof provider.createContentAdapter).toBe('function');
  });
});

describe('Phase 2B Qwen TTS · endpoint and configuration validation', function () {
  it('builds workspace+region endpoints and rejects cross-region/invalid inputs', function () {
    expect(qwen.buildEndpoint({ region: 'cn-beijing', workspaceId: 'ws-abc' }))
      .toBe('https://ws-abc.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
    expect(qwen.buildEndpoint({ region: 'ap-southeast-1', workspaceId: 'ws-abc' }))
      .toBe('https://ws-abc.ap-southeast-1.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
    expect(qwen.buildEndpoint({ region: 'eu-central-1', workspaceId: 'ws-abc' }))
      .toBe('https://ws-abc.eu-central-1.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');

    expect(function () { qwen.buildEndpoint({ region: 'us-east-1', workspaceId: 'ws-abc' }); })
      .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'invalid-region' }));
    for (const bad of ['', 'ws.abc', 'ws/abc', '-ws', 'ws-', 'a'.repeat(65), 'ws abc']) {
      expect(function () { qwen.buildEndpoint({ region: 'cn-beijing', workspaceId: bad }); })
        .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'invalid-workspace-id' }));
    }
  });

  it('validates defaults and supported parameter combinations', function () {
    const base = qwen.validateQwenConfig({ workspaceId: 'ws-abc' });
    expect(base.ok).toBe(true);
    expect(base.value).toMatchObject({
      region: 'cn-beijing', workspaceId: 'ws-abc', modelId: 'qwen-audio-3.1-tts-flash',
      voiceId: 'longanhuan_v3.1', format: 'mp3', sampleRate: 24000, rate: 1, pitch: 1, volume: 50
    });

    const opus = qwen.validateQwenConfig({
      workspaceId: 'ws-abc', format: 'opus', sampleRate: 24000, bitRate: 32,
      rate: 1.5, pitch: 0.8, volume: 80, seed: 65535,
      languageHints: ['zh', 'en'], instruction: '平静地朗读',
      enableSsml: false, hotFix: true, enableLlmTn: true, enableMarkdownFilter: true
    });
    expect(opus.ok).toBe(true);
    expect(opus.value.bitRate).toBe(32);
    expect(opus.value.languageHints).toEqual(['zh', 'en']);

    const bad = [
      [{ workspaceId: 'ws-abc', format: 'pcm' }, 'format'],
      [{ workspaceId: 'ws-abc', format: 'wav', bitRate: 32 }, 'bitRate'],
      [{ workspaceId: 'ws-abc', format: 'opus', sampleRate: 44100 }, 'sampleRate'],
      [{ workspaceId: 'ws-abc', format: 'opus', sampleRate: 22050 }, 'sampleRate'],
      [{ workspaceId: 'ws-abc', format: 'opus', bitRate: 5 }, 'bitRate'],
      [{ workspaceId: 'ws-abc', format: 'opus', bitRate: 511 }, 'bitRate'],
      [{ workspaceId: 'ws-abc', sampleRate: 22051 }, 'sampleRate'],
      [{ workspaceId: 'ws-abc', rate: 0.4 }, 'rate'],
      [{ workspaceId: 'ws-abc', rate: 2.1 }, 'rate'],
      [{ workspaceId: 'ws-abc', pitch: 0.4 }, 'pitch'],
      [{ workspaceId: 'ws-abc', volume: -1 }, 'volume'],
      [{ workspaceId: 'ws-abc', volume: 101 }, 'volume'],
      [{ workspaceId: 'ws-abc', seed: -1 }, 'seed'],
      [{ workspaceId: 'ws-abc', seed: 65536 }, 'seed'],
      [{ workspaceId: 'ws-abc', languageHints: [] }, 'languageHints'],
      [{ workspaceId: 'ws-abc', languageHints: [''] }, 'languageHints'],
      [{ workspaceId: 'ws-abc', instruction: 'x'.repeat(501) }, 'instruction'],
      [{ workspaceId: 'ws-abc', wordTimestampEnabled: true }, 'wordTimestampEnabled'],
      [{ workspaceId: 'ws-abc', region: 'eu-west-1' }, 'region'],
      [{ workspaceId: 'ws-abc', modelId: 'other-model' }, 'modelId'],
      [{ workspaceId: 'ws-abc', voiceId: 'not-registered' }, 'voiceId'],
      [{ workspaceId: 'ws-abc', voiceId: 'bad voice!' }, 'voiceId'],
      [{ workspaceId: '' }, 'workspaceId']
    ];
    for (const [input, field] of bad) {
      const r = qwen.validateQwenConfig(input);
      expect(r.ok, field + ' should fail').toBe(false);
      expect(r.errors.some(function (e) { return e.field === field; }), field + ' error field').toBe(true);
    }
    expect(qwen.isVoiceAllowedForModel(qwen.MODEL_ID, 'Emily_v3.1')).toBe(true);
    expect(qwen.isVoiceAllowedForModel('other-model', 'Emily_v3.1')).toBe(false);
  });

  it('hard-rejects secret fields and unknown fields in ordinary config', function () {
    for (const key of ['apiKey', 'api_key', 'secret', 'token', 'accessToken', 'authorization', 'password', 'key', 'dashscopeApiKey']) {
      const r = qwen.validateQwenConfig({ workspaceId: 'ws-abc', [key]: 'SHOULD-NOT-BE-ACCEPTED' });
      expect(r.ok).toBe(false);
      expect(r.errors.some(function (e) {
        return e.field === key && /credentials must not be stored/.test(e.message);
      })).toBe(true);
      expect(JSON.stringify(r)).not.toContain('SHOULD-NOT-BE-ACCEPTED');
    }
    const unknown = qwen.validateQwenConfig({ workspaceId: 'ws-abc', customFlag: true });
    expect(unknown.ok).toBe(false);
    expect(unknown.errors.some(function (e) { return e.field === 'customFlag'; })).toBe(true);
  });

  it('detects credential binding mismatches for workspace and region', function () {
    const cfg = { workspaceId: 'ws-a', region: 'cn-beijing' };
    expect(qwen.getCredentialBindingMismatch(null, cfg)).toBe('missing-binding');
    expect(qwen.getCredentialBindingMismatch({ workspaceId: 'ws-b', region: 'cn-beijing' }, cfg)).toBe('workspace-mismatch');
    expect(qwen.getCredentialBindingMismatch({ workspaceId: 'ws-a', region: 'ap-southeast-1' }, cfg)).toBe('region-mismatch');
    expect(qwen.getCredentialBindingMismatch({ workspaceId: 'ws-a', region: 'cn-beijing' }, cfg)).toBeNull();
  });
});

describe('Phase 2B Qwen TTS · error mapping', function () {
  it('maps verified vendor codes to unified voice errors while preserving diagnostics', function () {
    const cases = [
      ['InvalidApiKey', 'auth_failed'],
      ['InvalidAuthentication', 'auth_failed'],
      ['InvalidParameter', 'invalid_request'],
      ['Arrearage', 'billing_required'],
      ['Throttling', 'rate_limited'],
      ['InternalError', 'server_error'],
      ['ServiceUnavailable', 'server_error']
    ];
    for (const [vendor, expected] of cases) {
      const err = qwen.mapQwenError({ providerCode: vendor, httpStatus: 400, requestId: 'req-' + vendor });
      expect(err.code).toBe(expected);
      expect(err.providerCode).toBe(vendor);
      expect(err.providerStatus).toBe(400);
      expect(err.requestId).toBe('req-' + vendor);
    }
    const throttled = qwen.mapQwenError({ providerCode: 'Throttling', httpStatus: 429, requestId: 'r429' });
    expect(throttled.retryable).toBe(true);

    const httpOnly = qwen.mapQwenError({ providerCode: null, httpStatus: 401, requestId: 'r401' });
    expect(httpOnly.code).toBe('auth_failed');
    expect(httpOnly.providerStatus).toBe(401);
    const http503 = qwen.mapQwenError({ providerCode: null, httpStatus: 503 });
    expect(http503.code).toBe('server_error');
    expect(http503.providerStatus).toBe(503);
  });
});

describe('Phase 2B Qwen TTS · credential safety and API request/response', function () {
  it('fails clearly when the credential store is missing, key is absent, or binding mismatches', async function () {
    const noStore = await setup({ noStore: true, queue: [] });
    const e1 = await capture(noStore.adapter.synthesize(makeReq(), {}));
    expect(e1.code).toBe('auth_required');
    expect(e1.providerCode).toBe('credential-store-missing');

    const noKey = await setup({ key: null, queue: [] });
    const e2 = await capture(noKey.adapter.synthesize(makeReq(), {}));
    expect(e2.code).toBe('auth_required');
    expect(e2.providerCode).toBe('api-key-missing');

    const wsMismatch = await setup({ binding: { workspaceId: 'ws-other', region: 'cn-beijing' }, queue: [] });
    const e3 = await capture(wsMismatch.adapter.synthesize(makeReq(), {}));
    expect(e3.code).toBe('auth_failed');
    expect(e3.providerCode).toBe('credential-binding-mismatch');

    const regionMismatch = await setup({ binding: { workspaceId: fx.TEST_WORKSPACE, region: 'ap-southeast-1' }, queue: [] });
    const e4 = await capture(regionMismatch.adapter.synthesize(makeReq(), {}));
    expect(e4.code).toBe('auth_failed');
    expect(e4.providerCode).toBe('credential-binding-mismatch');

    const missingBinding = await setup({ binding: null, queue: [] });
    const e5 = await capture(missingBinding.adapter.synthesize(makeReq(), {}));
    expect(e5.providerCode).toBe('credential-binding-mismatch');
    expect(noStore.transport.calls.request.length + noKey.transport.calls.request.length +
      wsMismatch.transport.calls.request.length + regionMismatch.transport.calls.request.length +
      missingBinding.transport.calls.request.length).toBe(0);
  });

  it('sends the official non-streaming request and downloads the temp URL without Authorization', async function () {
    const item = fx.makePendingSuccess({ requestId: 'req-ok-1', audioId: 'aud-ok-1', characters: 20 });
    const s = await setup({ queue: [item] });
    const result = await s.adapter.synthesize(makeReq({ language: 'zh-cn', instruction: '温柔地朗读' }), {});

    expect(s.transport.calls.request.length).toBe(1);
    const req = s.transport.calls.request[0];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('https://' + fx.TEST_WORKSPACE + '.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
    expect(req.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(req.headers['Content-Type']).toBe('application/json');
    expect(req.headers['X-DashScope-SSE']).toBeUndefined();
    expect(req.retries).toBe(0);
    expect(req.blockPrivateAddresses).toBe(true);
    expect(req.maxResponseBytes).toBe(2 * 1024 * 1024);
    expect(req.stage).toBe('request');
    expect(req.providerId).toBe('aliyun-qwen');

    const body = JSON.parse(req.body.toString('utf8'));
    expect(body.model).toBe('qwen-audio-3.1-tts-flash');
    expect(body.input.text).toBe('你好，这是 Phase 2B 测试。');
    expect(body.input.voice).toBe('longanhuan_v3.1');
    expect(body.input.format).toBe('mp3');
    expect(body.input.sample_rate).toBe(24000);
    expect(body.input.rate).toBe(1);
    expect(body.input.pitch).toBe(1);
    expect(body.input.volume).toBe(50);
    expect(body.input.language_hints).toEqual(['zh-cn']);
    expect(body.input.instruction).toBe('温柔地朗读');
    // No top-level Authorization leakage in the body.
    expect(JSON.stringify(body)).not.toContain(MOCK_KEY);

    expect(s.transport.calls.download.length).toBe(1);
    expect(s.transport.calls.download[0].url).toBe(item.response.body ? JSON.parse(item.response.body.toString('utf8')).output.audio.url : '');
    expect(s.transport.calls.download[0].opts.headers).toBeUndefined();
    expect(s.transport.calls.download[0].opts.providerId).toBe('aliyun-qwen');
    expect(s.transport.calls.download[0].opts.retries).toBe(0);

    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('aliyun-qwen');
    expect(result.modelId).toBe('qwen-audio-3.1-tts-flash');
    expect(result.voiceId).toBe('longanhuan_v3.1');
    expect(result.audio.kind).toBe('buffer');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.mime).toBe('audio/mpeg');
    expect(Buffer.compare(result.audio.buffer, item.audioBuffer)).toBe(0);
    expect(result.audio.sampleRate).toBe(44100);
    expect(result.audio.channels).toBe(2);
    expect(result.audio.durationMs).toBeGreaterThan(0);
    expect(result.usage).toEqual({ input_tokens: 5, output_tokens: 10, total_tokens: 15, characters: 4 });
    expect(result.providerMeta).toEqual({ qwenRequestId: 'req-ok-1', qwenAudioId: 'aud-ok-1', finishReason: 'stop' });
    expect(result.providerRequestId).toBe('req-ok-1');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('oss.mock.invalid');
    expect(serialized).not.toContain('Signature=abc');
    expect(serialized).not.toContain(MOCK_KEY);
  });

  it('maps optional parameters into the official request body (opus bit_rate, seed, hints, flags)', async function () {
    const item = fx.makePendingSuccess({ format: 'opus', requestId: 'req-opus' });
    const s = await setup({
      queue: [item],
      config: {
        voiceId: 'Emily_v3.1',
        format: 'opus',
        sampleRate: 24000,
        bitRate: 48,
        seed: 1234,
        languageHints: ['en'],
        instruction: 'cheerful',
        hotFix: true,
        enableLlmTn: true,
        enableMarkdownFilter: true
      }
    });
    const result = await s.adapter.synthesize(makeReq({
      voiceId: 'Emily_v3.1', format: 'opus', sampleRate: 24000,
      rate: 1.25, pitch: 0.9, volume: 65, language: 'en', instruction: 'whisper', ssml: true
    }), {});
    expect(result.audio.format).toBe('opus');
    const body = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    expect(body.input).toMatchObject({
      voice: 'Emily_v3.1',
      format: 'opus',
      sample_rate: 24000,
      bit_rate: 48,
      rate: 1.25,
      pitch: 0.9,
      volume: 65,
      seed: 1234,
      language_hints: ['en'],
      instruction: 'whisper',
      hot_fix: true,
      enable_llm_tn: true,
      enable_markdown_filter: true,
      enable_ssml: true
    });
  });

  it('rejects non-stop finish_reason and missing audio URL without downloading', async function () {
    const notStop = fx.makePendingSuccess({});
    notStop.response = fx.makeSuccessResponse('https://oss.mock.invalid/a', { finishReason: 'length', requestId: 'req-partial' });
    const s1 = await setup({ queue: [notStop] });
    const e1 = await capture(s1.adapter.synthesize(makeReq(), {}));
    expect(e1.code).toBe('protocol_error');
    expect(e1.providerCode).toBe('finish-reason-not-stop');
    expect(e1.requestId).toBe('req-partial');
    expect(s1.transport.calls.download.length).toBe(0);

    const noUrl = fx.makePendingSuccess({});
    noUrl.response = fx.makeSuccessResponse('', { requestId: 'req-nourl' });
    const s2 = await setup({ queue: [noUrl] });
    const e2 = await capture(s2.adapter.synthesize(makeReq(), {}));
    expect(e2.code).toBe('protocol_error');
    expect(e2.providerCode).toBe('missing-audio-url');
    expect(s2.transport.calls.download.length).toBe(0);
  });

  it('maps provider HTTP errors without leaking vendor message or API key', async function () {
    const vendorSecret = 'VENDOR-INTERNAL-DETAIL-DO-NOT-LEAK';
    const cases = [
      [400, 'InvalidParameter', 'invalid_request'],
      [401, 'InvalidApiKey', 'auth_failed'],
      [400, 'Arrearage', 'billing_required'],
      [429, 'Throttling', 'rate_limited'],
      [500, 'InternalError', 'server_error'],
      [503, 'ServiceUnavailable', 'server_error']
    ];
    for (const [status, code, expected] of cases) {
      const item = fx.makePendingSuccess({});
      item.response = fx.makeErrorResponse(status, { code: code, message: vendorSecret, request_id: 'req-err-' + code });
      const s = await setup({ queue: [item] });
      const err = await capture(s.adapter.synthesize(makeReq(), {}));
      expect(err.code, code).toBe(expected);
      expect(err.providerStatus).toBe(status);
      expect(err.providerCode).toBe(code);
      expect(err.requestId).toBe('req-err-' + code);
      const safe = errors.toVoiceErrorJSON(err);
      const json = JSON.stringify(safe);
      expect(json).not.toContain(vendorSecret);
      expect(json).not.toContain(MOCK_KEY);
      expect(s.transport.calls.download.length).toBe(0);
    }
  });

  it('maps HTTP status when provider error body has no JSON code', async function () {
    const item = fx.makePendingSuccess({});
    item.response = { statusCode: 503, headers: { 'content-type': 'text/plain' }, body: Buffer.from('upstream down'), url: '', attempts: 1 };
    const s = await setup({ queue: [item] });
    const err = await capture(s.adapter.synthesize(makeReq(), {}));
    expect(err.code).toBe('server_error');
    expect(err.providerStatus).toBe(503);
  });

  it('enforces timeout and cancellation with AbortSignal', async function () {
    const hang = await setup({ queue: [{ hang: true }], timeoutMs: 40 });
    const started = Date.now();
    const eTimeout = await capture(hang.adapter.synthesize(makeReq(), { timeoutMs: 40 }));
    expect(eTimeout.code).toBe('timeout');
    expect(eTimeout.providerId).toBe('aliyun-qwen');
    expect(Date.now() - started).toBeLessThan(1500);

    const pre = await setup({ queue: [] });
    const preCtrl = new AbortController();
    preCtrl.abort();
    const eCancelled = await capture(pre.adapter.synthesize(makeReq({ signal: preCtrl.signal }), {}));
    expect(eCancelled.code).toBe('cancelled');
    expect(pre.transport.calls.request.length).toBe(0);

    const during = await setup({ queue: [{ hang: true }], timeoutMs: 5000 });
    const ctrl = new AbortController();
    const p = during.adapter.synthesize(makeReq(), { signal: ctrl.signal, timeoutMs: 5000 });
    await new Promise(function (r) { setTimeout(r, 20); });
    expect(during.transport.calls.request.length).toBe(1);
    ctrl.abort();
    const eDuring = await capture(p);
    expect(eDuring.code).toBe('cancelled');
  });

  it('validates downloaded audio format, container bytes and metadata', async function () {
    const mismatch = fx.makePendingSuccess({});
    mismatch.download = fx.makeDownloadResult(fx.makeWav({}), 'wav');
    const s1 = await setup({ queue: [mismatch] });
    const e1 = await capture(s1.adapter.synthesize(makeReq({ format: 'mp3' }), {}));
    expect(e1.code).toBe('protocol_error');
    expect(e1.providerCode).toBe('audio-format-mismatch');

    const garbage = fx.makePendingSuccess({});
    garbage.download = fx.makeDownloadResult(Buffer.from('not audio at all'), 'mp3');
    const s2 = await setup({ queue: [garbage] });
    const e2 = await capture(s2.adapter.synthesize(makeReq({ format: 'mp3' }), {}));
    expect(e2.code).toBe('protocol_error');
    expect(e2.providerCode).toBe('invalid-audio-content');

    const id3Only = Buffer.concat([Buffer.from('ID3', 'ascii'), Buffer.alloc(20, 0x21)]);
    const noMeta = fx.makePendingSuccess({});
    noMeta.download = fx.makeDownloadResult(id3Only, 'mp3');
    const s3 = await setup({ queue: [noMeta] });
    const e3 = await capture(s3.adapter.synthesize(makeReq({ format: 'mp3' }), {}));
    expect(e3.code).toBe('protocol_error');
    expect(e3.providerCode).toBe('invalid-audio-metadata');
  });

  it('rejects mismatched voices, timestamp requests, style objects and unsupported capabilities', async function () {
    const s = await setup({ queue: [] });
    const eVoice = await capture(s.adapter.synthesize(makeReq({ voiceId: 'Emily_v3.1' }), {}));
    expect(eVoice.code).toBe('invalid_request');
    expect(eVoice.providerCode).toBe('voice-mismatch');

    const sNoVoiceCfg = await setup({ queue: [], config: { voiceId: undefined } });
    const eUnregistered = await capture(sNoVoiceCfg.adapter.synthesize(makeReq({ voiceId: 'not-a-voice' }), {}));
    expect(eUnregistered.code).toBe('invalid_request');
    expect(eUnregistered.providerCode).toBe('voice-not-registered');

    const s2 = await setup({ queue: [] });
    const eTs = await capture(s2.adapter.synthesize(makeReq({ timestamps: 'word' }), {}));
    expect(eTs.code).toBe('unsupported_capability');
    expect(eTs.providerCode).toBe('timestamps-unsupported');

    const eStyle = await capture(s2.adapter.synthesize(makeReq({ style: { emotion: 'happy' } }), {}));
    expect(eStyle.code).toBe('unsupported_capability');
    expect(eStyle.providerCode).toBe('style-unsupported');

    const s3 = await setup({ queue: [] });
    const eRate = await capture(s3.adapter.synthesize(makeReq({ rate: 0.1 }), {}));
    expect(eRate.code).toBe('invalid_request');
    expect(s.transport.calls.request.length + s2.transport.calls.request.length + s3.transport.calls.request.length).toBe(0);
  });
});

describe('Phase 2B Qwen TTS · temporary URL download integration (loopback only)', function () {
  const servers = [];
  function startServer(handler) {
    return new Promise(function (resolve) {
      const server = http.createServer(handler);
      servers.push(server);
      server.listen(0, '127.0.0.1', function () {
        resolve({ server: server, port: server.address().port, url: 'http://127.0.0.1:' + server.address().port });
      });
    });
  }
  afterEach(async function () {
    await Promise.all(servers.splice(0).map(function (s) {
      return new Promise(function (resolve) {
        try { if (typeof s.closeAllConnections === 'function') s.closeAllConnections(); } catch (_e) { /* ignore */ }
        s.close(function () { resolve(); });
      });
    }));
  });

  it('downloads the temp URL through Phase 2A downloadAudio without Qwen Authorization', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const seen = [];
    const srv = await startServer(function (req, res) {
      seen.push({ url: req.url, headers: req.headers });
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': String(wav.length) });
      res.end(wav);
    });
    const realDownload = createHttpClient({
      isBlockedAddress: function () { return false; },
      timeoutMs: 2000, maxRetries: 0, retryBaseDelayMs: 1
    });
    let captured = null;
    const httpClient = {
      request: async function (opts) {
        captured = opts;
        return fx.makeSuccessResponse(srv.url + '/temp/audio.wav?token=temp-only', { requestId: 'req-loop' });
      },
      downloadAudio: function (url, opts) { return realDownload.downloadAudio(url, opts); }
    };
    const backend = credentials.createMemoryBackend();
    const store = credentials.createVoiceCredentialStore({ backend: backend });
    await store.setApiKey(qwen.PROVIDER_ID, MOCK_KEY);
    const provider = qwen.createQwenTtsProvider({
      credentialStore: store,
      httpClient: httpClient,
      binding: { workspaceId: fx.TEST_WORKSPACE, region: 'cn-beijing' },
      config: fx.makeBaseConfig({ format: 'wav' })
    });
    const result = await provider.createContentAdapter().synthesize(makeReq({ format: 'wav' }), {});

    expect(captured.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(seen.length).toBe(1);
    expect(seen[0].url).toBe('/temp/audio.wav?token=temp-only');
    expect(seen[0].headers.authorization).toBeUndefined();
    expect(seen[0].headers.Authorization).toBeUndefined();
    expect(result.audio.format).toBe('wav');
    expect(Buffer.compare(result.audio.buffer, wav)).toBe(0);
    expect(JSON.stringify(result)).not.toContain('temp-only');
    expect(JSON.stringify(result)).not.toContain(MOCK_KEY);
  });

  it('blocks SSRF when the temporary URL points at a private address with the default client', async function () {
    let hits = 0;
    const srv = await startServer(function (req, res) { hits += 1; res.writeHead(200); res.end(); });
    const defaultClient = createHttpClient({ timeoutMs: 1000, maxRetries: 0 });
    const httpClient = {
      request: async function () {
        return fx.makeSuccessResponse(srv.url + '/temp.wav', { requestId: 'req-ssrf' });
      },
      downloadAudio: function (url, opts) { return defaultClient.downloadAudio(url, opts); }
    };
    const store = credentials.createVoiceCredentialStore({ backend: credentials.createMemoryBackend() });
    await store.setApiKey(qwen.PROVIDER_ID, MOCK_KEY);
    const provider = qwen.createQwenTtsProvider({
      credentialStore: store,
      httpClient: httpClient,
      binding: { workspaceId: fx.TEST_WORKSPACE, region: 'cn-beijing' },
      config: fx.makeBaseConfig({ format: 'wav' })
    });
    const err = await capture(provider.createContentAdapter().synthesize(makeReq({ format: 'wav' }), {}));
    expect(err.code).toBe('invalid_request');
    expect(err.providerCode).toBe('ssrf-blocked');
    expect(hits).toBe(0);
  });

  it('blocks a temporary URL redirect to a private/internal address', async function () {
    let redirectHits = 0;
    const srv = await startServer(function (req, res) {
      redirectHits += 1;
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' });
      res.end();
    });
    // Allow the loopback test server as the start address, but block the
    // metadata endpoint it tries to redirect to.
    const redirectClient = createHttpClient({
      timeoutMs: 1000, maxRetries: 0,
      isBlockedAddress: function (ip) { return ip === '169.254.169.254'; }
    });
    const httpClient = {
      request: async function () {
        return fx.makeSuccessResponse(srv.url + '/temp.wav', { requestId: 'req-redirect' });
      },
      downloadAudio: function (url, opts) { return redirectClient.downloadAudio(url, opts); }
    };
    const store = credentials.createVoiceCredentialStore({ backend: credentials.createMemoryBackend() });
    await store.setApiKey(qwen.PROVIDER_ID, MOCK_KEY);
    const provider = qwen.createQwenTtsProvider({
      credentialStore: store,
      httpClient: httpClient,
      binding: { workspaceId: fx.TEST_WORKSPACE, region: 'cn-beijing' },
      config: fx.makeBaseConfig({ format: 'wav' })
    });
    const err = await capture(provider.createContentAdapter().synthesize(makeReq({ format: 'wav' }), {}));
    expect(err.code).toBe('invalid_request');
    expect(err.providerCode).toBe('ssrf-blocked');
    expect(redirectHits).toBe(1);
  });
});
