'use strict';

// M4 — offline mock tests for the Tencent TokenHub Tenlai-TTS-v1 provider
// (electron/voice/providers/tencent-tokenhub-tts.js).
// Every HTTP response is mocked in memory; no real endpoint, API key or
// billing is used. Official pages verified 2027-01-02:
//   https://cloud.tencent.com/document/product/1025/140153  (Tenlai 同步语音合成)
//   https://cloud.tencent.com/document/product/1823/140153
//   https://cloud.tencent.com/document/product/1823/138804  (语音模型调用概览)
//   https://cloud.tencent.com/document/product/1463/131595  (API 错误码说明)
//   https://cloud.tencent.com/document/product/1420/142768  (MiniMax 语音合成概述：
//     同一国内站 tokenhub.tencentmaas.com 域名与国内站 API Key / Bearer 鉴权)

const credentials = require('../electron/voice/credentials');
const errors = require('../electron/voice/errors');
const contracts = require('../electron/voice/contracts');
const tts = require('../electron/voice/providers/tencent-tokenhub-tts');
const fx = require('./helpers/voice-expansion-fixtures');

const MOCK_KEY = 'mock-tencent-tokenhub-key-0123456789abcdef';
const MODEL = 'tenlai-tts-v1.0';
const DEFAULT_VOICE = '402000';
const TEXT = '你好，这是 M4 腾讯 TokenHub 语音合成测试。';
const SIGNED_AUDIO_URL = 'https://cos.mock.invalid/tenlai/tts/audio.mp3?q-signature=MOCKSIGNATURE';

async function setup(config, opts) {
  const o = opts || {};
  const backend = credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({ backend: backend });
  if (o.key !== null) await store.setApiKey(tts.PROVIDER_ID, o.key || MOCK_KEY);
  const transport = o.transport || fx.createMockTransport(o.queue || []);
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId || '', region: config.region };
  const provider = tts.createTencentTokenhubTtsProvider({
    credentialStore: o.noStore ? null : store,
    httpClient: transport,
    binding: binding,
    config: config,
    timeoutMs: o.timeoutMs
  });
  const adapter = provider.createContentAdapter(o.adapterOptions || {});
  return { provider, adapter, transport, store, backend, config };
}

async function capture(p) {
  try { await p; } catch (e) { return e; }
  throw new Error('expected promise rejection');
}

function ttConfig(overrides) {
  return Object.assign({
    region: 'cn',
    workspaceId: '',
    modelId: MODEL,
    voiceId: DEFAULT_VOICE,
    format: 'mp3',
    sampleRate: 16000,
    speed: 1.0,
    volume: 0
  }, overrides || {});
}

function ttReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: tts.PROVIDER_ID,
    modelId: MODEL,
    voiceId: DEFAULT_VOICE,
    text: TEXT,
    format: 'mp3',
    sampleRate: 16000
  }, overrides || {});
}

function urlResponse(audioUrl, traceId, status) {
  return fx.makeJsonResponse(200, {
    data: { audio_url: audioUrl },
    status: status === undefined ? 'completed' : status,
    trace_id: traceId || 'trace-tt-mock-1'
  });
}

describe('M4 · Tencent TokenHub Tenlai-TTS-v1 (tencent-tokenhub)', function () {
  it('keeps the official contract: CN TokenHub host, bearer auth, single model, 30 documented voices and non-realtime scope', function () {
    expect(tts.PROVIDER_ID).toBe('tencent-tokenhub');
    expect(tts.ISSUER).toBe('tencent-tokenhub-cn');
    expect(tts.API_PRODUCT).toBe('tokenhub-tenlai-tts');
    expect(tts.AUTH_SCHEME).toBe('bearer');
    expect(tts.KIND_ONLINE).toBe('ONLINE_SERVICE');
    expect(tts.ENDPOINT_URL).toBe('https://tokenhub.tencentmaas.com/v1/tenlai/ttsproxy/text_to_voice');
    expect(tts.SUPPORTED_REGIONS).toEqual(['cn']);
    expect(tts.MODEL_IDS).toEqual(['tenlai-tts-v1.0']);
    expect(tts.DEFAULT_MODEL_ID).toBe('tenlai-tts-v1.0');
    expect(tts.ENDPOINT_PROFILE).toMatchObject({
      profileId: 'tokenhub-tenlai-tts-v1',
      protocol: 'https', transport: 'http', method: 'POST',
      hostByRegion: { cn: 'tokenhub.tencentmaas.com' },
      path: '/v1/tenlai/ttsproxy/text_to_voice',
      regionScoped: true, workspaceScoped: false, confirmed: true
    });
    expect(tts.SUPPORTED_FORMATS).toEqual(['mp3', 'pcm']);
    expect(tts.SUPPORTED_SAMPLE_RATES).toEqual([8000, 16000, 24000]);
    expect(tts.DEFAULT_CONFIG).toMatchObject({
      region: 'cn', modelId: MODEL, voiceId: DEFAULT_VOICE, format: 'mp3',
      sampleRate: 16000, speed: 1.0, volume: 0
    });
    expect(tts.VOICE_IDS.length).toBe(30);
    expect(new Set(tts.VOICE_IDS).size).toBe(30);
    expect(tts.VOICE_IDS).toContain('402000');
    expect(tts.VOICE_IDS).toContain('403008');
    expect(tts.VOICE_IDS).toContain('404003');
    // Voices from the MiniMax/other lists are not silently accepted here.
    expect(tts.VOICE_IDS).not.toContain('alex');
    expect(tts.CAPABILITIES.contentTts).toBe(true);
    expect(tts.CAPABILITIES.realtimeConversation).toBe(false);
    expect(tts.CAPABILITIES.voiceClone).toBe(false);
    expect(tts.CAPABILITIES.voiceDesign).toBe(false);
    expect(tts.CAPABILITIES.streaming).toBe('none');
    expect(tts.CAPABILITIES.asyncJobs).toBe(false);
    expect(tts.CAPABILITIES.timestamps).toBe('none');
    expect(tts.CAPABILITIES.ssml).toBe(false);
    expect(tts.CAPABILITIES.rateControl).toBe(true);
    expect(tts.CAPABILITIES.maxCharsPerRequest).toBe(300);
    expect(tts.PROVIDER_DESCRIPTOR.id).toBe('tencent-tokenhub');
    expect(tts.PROVIDER_DESCRIPTOR.workflow).toBe('contentTts');
    expect(tts.PROVIDER_DESCRIPTOR.capabilities).toEqual([
      { id: 'tts:tencent-tokenhub.content', mode: 'managed' }
    ]);
    expect(contracts.validateProviderDescriptor(tts.PROVIDER_DESCRIPTOR, { validateCapabilities: false }).ok).toBe(true);
  });

  it('synthesizes MP3 from a signed audio_url response with the official request body', async function () {
    const mp3 = fx.makeMp3(6);
    const s = await setup(ttConfig(), {
      queue: [{
        response: urlResponse(SIGNED_AUDIO_URL, 'trace-tt-1'),
        audioBuffer: mp3,
        format: 'mp3'
      }]
    });
    const result = await s.adapter.synthesize(ttReq({ rate: 1.2, volume: 1.5 }));
    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('tencent-tokenhub');
    expect(result.modelId).toBe(MODEL);
    expect(result.voiceId).toBe(DEFAULT_VOICE);
    expect(result.providerRequestId).toBe('trace-tt-1');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.mime).toBe('audio/mpeg');
    expect(result.audio.buffer.equals(mp3)).toBe(true);
    expect(result.providerMeta.contentStreaming).toBe(false);
    expect(result.providerMeta.transport).toBe('http-whole-response');
    expect(result.providerMeta.audioSource).toBe('url');
    expect(result.providerMeta.traceId).toBe('trace-tt-1');
    // The temporary signed URL must never leak into results or metadata.
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('cos.mock.invalid');
    expect(serialized).not.toContain('MOCKSIGNATURE');

    expect(s.transport.calls.request.length).toBe(1);
    const call = s.transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://tokenhub.tencentmaas.com/v1/tenlai/ttsproxy/text_to_voice');
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(call.headers['Content-Type']).toBe('application/json');
    expect(call.headers.Accept).toBe('application/json');
    expect(call.retries).toBe(0);
    expect(call.blockPrivateAddresses).toBe(true);
    expect(call.timeoutMs).toBe(tts.DEFAULT_TIMEOUT_MS);
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body).toEqual({
      model: MODEL,
      text: TEXT,
      voice_setting: { voice_id: 402000, speed: 1.2, volume: 1.5 },
      audio_setting: { sample_rate: 16000 },
      output_format: 'mp3'
    });
    // Out-of-scope parameters (stream/SSML/language/pitch) are never sent.
    expect(body.stream).toBeUndefined();
    expect(body.language).toBeUndefined();
    expect(body.pitch).toBeUndefined();
    expect(body.voice).toBeUndefined();

    expect(s.transport.calls.download.length).toBe(1);
    const dl = s.transport.calls.download[0];
    expect(dl.url).toBe(SIGNED_AUDIO_URL);
    expect(dl.opts.providerId).toBe('tencent-tokenhub');
    expect(dl.opts.stage).toBe('download');
    expect(dl.opts.retries).toBe(0);
    // No credential header is ever attached to the temporary-URL download.
    expect(dl.opts.headers).toBeUndefined();
    expect(dl.opts.Authorization).toBeUndefined();
  });

  it('accepts the documented Base64 audio shape, wraps PCM, and sends numeric speeds/voice IDs', async function () {
    const mp3 = fx.makeMp3(5, 3);
    const s = await setup(ttConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, {
        data: { audio_url: mp3.toString('base64') },
        status: 2,
        trace_id: 'trace-tt-2'
      }) }]
    });
    const res = await s.adapter.synthesize(ttReq());
    expect(res.audio.format).toBe('mp3');
    expect(res.audio.buffer.equals(mp3)).toBe(true);
    expect(res.providerMeta.audioSource).toBe('base64');
    expect(s.transport.calls.download.length).toBe(0);

    // PCM is wrapped into a complete WAV container (never raw PCM success).
    const pcm = Buffer.alloc(600, 0x10);
    const sp = await setup(ttConfig({ format: 'pcm', sampleRate: 24000 }), {
      queue: [{ response: fx.makeJsonResponse(200, {
        data: { audio_url: pcm.toString('base64') },
        status: 'completed',
        trace_id: 'trace-tt-pcm'
      }) }]
    });
    const pcmRes = await sp.adapter.synthesize(ttReq({ format: 'pcm', sampleRate: 24000 }));
    expect(pcmRes.audio.format).toBe('wav');
    expect(pcmRes.audio.sampleRate).toBe(24000);
    expect(pcmRes.providerMeta.pcmWrappedAsWav).toBe(true);
    expect(pcmRes.providerMeta.formatRequested).toBe('pcm');
    const pcmBody = JSON.parse(sp.transport.calls.request[0].body.toString('utf8'));
    expect(pcmBody.output_format).toBe('pcm');
    expect(pcmBody.audio_setting).toEqual({ sample_rate: 24000 });
    expect(pcmBody.voice_setting).toEqual({ voice_id: 402000, speed: 1, volume: 0 });

    // Negative config speed is inside the official [-2, 6] range.
    const slow = await setup(ttConfig({ speed: -1.5, voiceId: '403008' }), {
      queue: [{ response: fx.makeJsonResponse(200, {
        data: { audio_url: mp3.toString('base64') },
        status: 'completed',
        trace_id: 'trace-tt-slow'
      }) }]
    });
    const slowReq = ttReq({ voiceId: '403008' });
    const slowRes = await slow.adapter.synthesize(slowReq);
    expect(slowRes.voiceId).toBe('403008');
    const slowBody = JSON.parse(slow.transport.calls.request[0].body.toString('utf8'));
    expect(slowBody.voice_setting).toEqual({ voice_id: 403008, speed: -1.5, volume: 0 });
  });

  it('validates config strictly and enforces the official text limits without network access', async function () {
    expect(tts.validateTencentTokenhubConfig(null).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ region: 'global' }).errors.map(function (e) { return e.field; }))
      .toContain('region');
    expect(tts.validateTencentTokenhubConfig({ modelId: 'minimax-speech-2.8-hd' }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ voiceId: 'alex' }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ voiceId: 402000 }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ format: 'wav' }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ format: 'flac' }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ sampleRate: 32000 }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ sampleRate: 16000 }).ok).toBe(true);
    expect(tts.validateTencentTokenhubConfig({ speed: -2.1 }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ speed: 6.1 }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ speed: -2 }).ok).toBe(true);
    expect(tts.validateTencentTokenhubConfig({ speed: 6 }).ok).toBe(true);
    expect(tts.validateTencentTokenhubConfig({ volume: -10.1 }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ volume: 10.1 }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ volume: -10 }).ok).toBe(true);
    expect(tts.validateTencentTokenhubConfig({ volume: 10 }).ok).toBe(true);
    expect(tts.validateTencentTokenhubConfig({ workspaceId: 123 }).ok).toBe(false);
    expect(tts.validateTencentTokenhubConfig({ stream: false }).ok).toBe(false);
    const secretRes = tts.validateTencentTokenhubConfig({ apiKey: 'x' });
    expect(secretRes.ok).toBe(false);
    expect(secretRes.errors.some(function (e) { return /credentials must not be stored/.test(e.message); })).toBe(true);
    expect(tts.assertTencentTokenhubConfig(ttConfig())).toMatchObject({
      region: 'cn', modelId: MODEL, voiceId: DEFAULT_VOICE, format: 'mp3',
      sampleRate: 16000, speed: 1.0, volume: 0
    });

    // Official text limit: 100 Chinese characters (full-width punctuation counts
    // as one) or about 300 Latin letters.
    expect(tts.countTextUnitsThirds('你'.repeat(100))).toBe(300);
    expect(tts.countTextUnitsThirds('a'.repeat(300))).toBe(300);
    expect(tts.countTextUnitsThirds('你'.repeat(101))).toBe(303);
    expect(tts.countTextUnitsThirds('a'.repeat(301))).toBe(301);

    const empty = await setup(ttConfig(), { queue: [] });
    const rejections = [
      [ttReq({ pitch: 2 }), 'unsupported_capability', 'parameter-unsupported'],
      [ttReq({ ssml: true }), 'unsupported_capability', 'ssml-unsupported'],
      [ttReq({ timestamps: 'word' }), 'unsupported_capability', 'timestamps-unsupported'],
      [ttReq({ style: { tone: 'happy' } }), 'unsupported_capability', 'style-unsupported'],
      [ttReq({ instruction: '用开心的语气' }), 'unsupported_capability', 'instruction-unsupported'],
      [ttReq({ language: 'zh' }), 'unsupported_capability', 'language-unsupported'],
      [ttReq({ modelId: 'minimax-speech-2.8-hd' }), 'unsupported_capability', 'unsupported-model'],
      [ttReq({ voiceId: 'not-a-voice' }), 'invalid_request', 'invalid-config'],
      [ttReq({ providerId: 'siliconflow' }), 'invalid_request', null],
      [ttReq({ format: 'wav' }), 'invalid_request', 'invalid-config'],
      [ttReq({ sampleRate: 32000 }), 'invalid_request', 'invalid-config'],
      [ttReq({ rate: 7 }), 'invalid_request', 'invalid-config'],
      [ttReq({ volume: 11 }), 'invalid_request', 'invalid-config'],
      [ttReq({ text: '你'.repeat(101) }), 'invalid_request', 'text-too-long'],
      [ttReq({ text: 'a'.repeat(301) }), 'invalid_request', 'text-too-long']
    ];
    for (const [req, code, providerCode] of rejections) {
      const err = await capture(empty.adapter.synthesize(req));
      expect(err.name, JSON.stringify(req).slice(0, 80)).toBe('VoiceError');
      expect(err.code).toBe(code);
      if (providerCode) expect(err.providerCode).toBe(providerCode);
    }
    expect(empty.transport.calls.request.length).toBe(0);
  });

  it('maps TokenHub HTTP errors and official error codes, preserving request IDs and redacting the key', async function () {
    const cases = [
      [400, { error: { code: '400001', type: 'gateway_error', message: 'bad request', request_id: 'req-400' } }, 'invalid_request', '400001'],
      [400, { error: { code: '400005', message: 'unsupported model' } }, 'unsupported_capability', '400005'],
      [400, { error: { code: '400006', message: 'unsupported format' } }, 'unsupported_capability', '400006'],
      [401, { error: { code: '401002', message: 'invalid api key ' + MOCK_KEY, request_id: 'req-401' } }, 'auth_failed', '401002'],
      [401, { error: { code: '401003', message: 'api key expired' } }, 'auth_failed', '401003'],
      [402, { error: { code: '401007', message: 'postpaid is not enabled' } }, 'billing_required', '401007'],
      [402, { error: { code: '401008', message: 'free quota exhausted' } }, 'billing_required', '401008'],
      [403, { error: { message: 'forbidden' } }, 'auth_failed', null],
      [404, { error: { message: 'not found' } }, 'invalid_request', null],
      [429, { error: { code: 429001, message: 'rate limited' } }, 'rate_limited', '429001'],
      [500, { error: { code: '500001', message: 'internal error' } }, 'server_error', '500001'],
      [503, { error: { message: 'service unavailable' } }, 'server_error', null],
      [504, { error: { message: 'gateway timeout' } }, 'timeout', null]
    ];
    for (const [status, bodyObj, expectedCode, expectedVendorCode] of cases) {
      const s = await setup(ttConfig(), {
        queue: [{ response: fx.makeJsonResponse(status, bodyObj, { 'Retry-After': '2' }) }]
      });
      const err = await capture(s.adapter.synthesize(ttReq()));
      expect(err.code).toBe(expectedCode);
      expect(err.providerStatus).toBe(status);
      expect(err.providerCode).toBe(expectedVendorCode);
      if (status === 429) expect(err.retryAfterMs).toBe(2000);
      if (bodyObj.error && bodyObj.error.request_id) expect(err.requestId).toBe(bodyObj.error.request_id);
      const serialized = JSON.stringify(errors.toVoiceErrorJSON(err));
      expect(serialized).not.toContain(MOCK_KEY);
      expect(String(err.message)).not.toContain(MOCK_KEY);
    }
  });

  it('fails closed on 2xx error envelopes, non-zero base_resp, bad status and malformed audio payloads', async function () {
    const mp3 = fx.makeMp3(4);

    // 2xx with an explicit TokenHub error object.
    const s1 = await setup(ttConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, { error: { code: '401002', message: 'invalid key' } }) }]
    });
    const e1 = await capture(s1.adapter.synthesize(ttReq()));
    expect(e1.code).toBe('auth_failed');
    expect(e1.providerCode).toBe('401002');

    // 2xx with a non-zero base_resp status_code (upstream business failure).
    const s2 = await setup(ttConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, {
        base_resp: { status_code: 502001, status_msg: 'content policy violation' },
        data: {}, status: 'failed', request_id: 'req-base-1'
      }) }]
    });
    const e2 = await capture(s2.adapter.synthesize(ttReq()));
    expect(e2.code).toBe('server_error');
    expect(e2.providerCode).toBe('502001');
    expect(e2.message).toContain('content policy violation');

    // Invalid JSON body on HTTP 200.
    const s3 = await setup(ttConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.from('not-json'), 'application/json') }]
    });
    const e3 = await capture(s3.adapter.synthesize(ttReq()));
    expect(e3.code).toBe('protocol_error');
    expect(e3.providerCode).toBe('invalid-json');

    // Completed status without audio field.
    const s4 = await setup(ttConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, { data: {}, status: 'completed', trace_id: 'trace-empty' }) }]
    });
    const e4 = await capture(s4.adapter.synthesize(ttReq()));
    expect(e4.code).toBe('protocol_error');
    expect(e4.providerCode).toBe('missing-audio');

    // Explicit failure status.
    const s5 = await setup(ttConfig(), {
      queue: [{ response: urlResponse(mp3.toString('base64'), 'trace-failed', 'failed') }]
    });
    const e5 = await capture(s5.adapter.synthesize(ttReq()));
    expect(e5.code).toBe('server_error');
    expect(e5.providerCode).toBe('synthesis-failed');

    // Non-terminal status on the synchronous endpoint (queued/3 is invalid here; 0/1 unexpected).
    const s6 = await setup(ttConfig(), {
      queue: [{ response: urlResponse(mp3.toString('base64'), 'trace-queued', 'queued') }]
    });
    const e6 = await capture(s6.adapter.synthesize(ttReq()));
    expect(e6.code).toBe('protocol_error');
    expect(e6.providerCode).toBe('unexpected-status');

    // Invalid base64 inline audio.
    const s7 = await setup(ttConfig(), {
      queue: [{ response: urlResponse('!!!not-base64!!!', 'trace-bad-b64') }]
    });
    const e7 = await capture(s7.adapter.synthesize(ttReq()));
    expect(e7.code).toBe('protocol_error');
    expect(e7.providerCode).toBe('invalid-base64-audio');

    // Audio bytes that do not match the requested format: once bytes were
    // received the failure is reported as partial_audio_failed.
    const wav = fx.makeWav({ dataBytes: 1000 });
    const s8 = await setup(ttConfig(), {
      queue: [{ response: urlResponse(wav.toString('base64'), 'trace-wrong-format') }]
    });
    const e8 = await capture(s8.adapter.synthesize(ttReq({ format: 'mp3', sampleRate: 16000 })));
    expect(e8.code).toBe('partial_audio_failed');
    expect(e8.providerCode).toBe('audio-format-mismatch');
    expect(e8.originalCode).toBe('protocol_error');
    expect(e8.retryable).toBe(false);

    // Downloaded audio format mismatch is rejected before finalization.
    const s9 = await setup(ttConfig(), {
      queue: [{ response: urlResponse(SIGNED_AUDIO_URL, 'trace-dl-format'), audioBuffer: wav, format: 'wav' }]
    });
    const e9 = await capture(s9.adapter.synthesize(ttReq()));
    expect(e9.code).toBe('protocol_error');
    expect(e9.providerCode).toBe('audio-format-mismatch');
    expect(e9.stage).toBe('download');

    // Empty audio download.
    const s10 = await setup(ttConfig(), {
      queue: [{ response: urlResponse(SIGNED_AUDIO_URL, 'trace-dl-empty'), download: { ok: false, buffer: Buffer.alloc(0) } }]
    });
    const e10 = await capture(s10.adapter.synthesize(ttReq()));
    expect(e10.code).toBe('protocol_error');
    expect(e10.providerCode).toBe('invalid-audio-result');

    // Download network timeout is classified without leaking the signed URL.
    const dlTimeout = Object.assign(new Error('download timed out'), { code: 'ETIMEDOUT' });
    const s11 = await setup(ttConfig(), {
      queue: [{ response: urlResponse(SIGNED_AUDIO_URL, 'trace-dl-timeout'), downloadError: dlTimeout }]
    });
    const e11 = await capture(s11.adapter.synthesize(ttReq()));
    expect(e11.code).toBe('timeout');
    expect(String(e11.message)).not.toContain('MOCKSIGNATURE');
  });

  it('handles timeout, pre-aborted cancellation, missing credentials and binding mismatch', async function () {
    const slow = await setup(ttConfig(), { queue: [{ hang: true }], timeoutMs: 30 });
    const eTimeout = await capture(slow.adapter.synthesize(ttReq(), { timeoutMs: 30 }));
    expect(eTimeout.code).toBe('timeout');
    expect(slow.transport.calls.request.length).toBe(1);

    const netErr = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
    const flaky = await setup(ttConfig(), { queue: [{ requestError: netErr }] });
    const eNet = await capture(flaky.adapter.synthesize(ttReq()));
    expect(eNet.code).toBe('network_error');
    expect(flaky.transport.calls.request.length).toBe(1);

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(ttConfig(), { queue: [] });
    const eCancel = await capture(cancelled.adapter.synthesize(ttReq(), { signal: ctrl.signal }));
    expect(eCancel.code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);

    const noKey = await setup(ttConfig(), { key: null, queue: [] });
    const eKey = await capture(noKey.adapter.synthesize(ttReq()));
    expect(eKey.code).toBe('auth_required');
    expect(eKey.providerCode).toBe('api-key-missing');
    expect(noKey.transport.calls.request.length).toBe(0);

    const noStore = await setup(ttConfig(), { noStore: true, queue: [] });
    const eStore = await capture(noStore.adapter.synthesize(ttReq()));
    expect(eStore.code).toBe('auth_required');
    expect(eStore.providerCode).toBe('credential-store-missing');

    const wrongBinding = await setup(ttConfig(), {
      queue: [], binding: { workspaceId: '', region: 'global' }
    });
    const eBind = await capture(wrongBinding.adapter.synthesize(ttReq()));
    expect(eBind.code).toBe('auth_failed');
    expect(eBind.providerCode).toBe('credential-binding-mismatch');
    expect(wrongBinding.transport.calls.request.length).toBe(0);

    // The API key never appears in any error surface.
    for (const err of [eTimeout, eNet, eCancel, eKey, eStore, eBind]) {
      expect(JSON.stringify(errors.toVoiceErrorJSON(err))).not.toContain(MOCK_KEY);
    }
  });

  it('exposes the online provider shape expected by the voice registry', function () {
    const s = tts.createTencentTokenhubTtsProvider({
      credentialStore: null,
      httpClient: fx.createMockTransport([]),
      config: ttConfig()
    });
    expect(s.contractVersion).toBe(contracts.CONTRACT_VERSION);
    expect(s.id).toBe('tencent-tokenhub');
    expect(s.displayName).toBe('Tencent TokenHub TTS');
    expect(s.kind).toBe('ONLINE_SERVICE');
    expect(s.providerKind).toBe('ONLINE_SERVICE');
    expect(s.isLocal).toBe(false);
    expect(s.authModes).toEqual(['api-key']);
    expect(s.issuer).toBe('tencent-tokenhub-cn');
    expect(s.apiProduct).toBe('tokenhub-tenlai-tts');
    expect(s.authScheme).toBe('bearer');
    expect(s.endpointProfile).toEqual(tts.ENDPOINT_PROFILE);
    expect(s.models.length).toBe(1);
    expect(s.models[0].modelId).toBe(MODEL);
    expect(s.models[0].capabilities.contentTts).toBe(true);
    expect(s.models[0].capabilities.realtimeConversation).toBe(false);
    expect(s.models[0].capabilities.formats).toEqual(['mp3', 'pcm']);
    expect(typeof s.createContentAdapter).toBe('function');
    const adapter = s.createContentAdapter({});
    expect(contracts.validateContentAdapter(adapter).ok).toBe(true);
  });
});
