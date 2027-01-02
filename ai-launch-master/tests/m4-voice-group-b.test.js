'use strict';

// M4 group B — offline mock tests for the two online voice providers:
//   - SiliconFlow China TTS (electron/voice/providers/siliconflow-tts.js)
//   - Volcengine Doubao Seed TTS 3.0 (electron/voice/providers/doubao-tts.js)
// Every HTTP response is mocked in memory; no real endpoint, API key or billing
// is used. Official docs verified 2027-01-02:
//   SiliconFlow: https://api-docs.siliconflow.cn/docs/api/audio-speech-post
//                https://docs.siliconflow.cn/cn/userguide/capabilities/text-to-speech
//   Doubao:      https://www.volcengine.com/docs/doubao-voice/seed-tts-3-0-http-streaming
//                https://www.volcengine.com/docs/doubao-voice/seed-tts-3-0-errors
//                https://docs.volcengine.com/docs/doubao-voice/voice-list-3-0-1
//                https://www.volcengine.com/docs/doubao-voice/api-key-usage

const credentials = require('../electron/voice/credentials');
const errors = require('../electron/voice/errors');
const siliconflow = require('../electron/voice/providers/siliconflow-tts');
const doubao = require('../electron/voice/providers/doubao-tts');
const fx = require('./helpers/voice-expansion-fixtures');

const MOCK_KEY = 'mock-group-b-key-0123456789abcdef';
const SF_MODEL = 'FunAudioLLM/CosyVoice2-0.5B';
const DB_MODEL = 'doubao-seed-tts-3.0';
const DB_DEFAULT_VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';
const DB_TEXT = '你好，这是 M4 分组 B 豆包测试。';
const SF_TEXT = '你好，这是 M4 分组 B 硅基流动测试。';

async function setup(createProvider, providerId, config, opts) {
  const o = opts || {};
  const backend = credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({ backend: backend });
  if (o.key !== null) await store.setApiKey(providerId, o.key || MOCK_KEY);
  const transport = o.transport || fx.createMockTransport(o.queue || []);
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId || '', region: config.region };
  const provider = createProvider({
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

function sfConfig(overrides) {
  return Object.assign({
    region: 'cn',
    workspaceId: '',
    modelId: SF_MODEL,
    voiceId: 'alex',
    format: 'mp3',
    sampleRate: 44100,
    speed: 1.0,
    gain: 0,
    stream: false
  }, overrides || {});
}

function sfReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: siliconflow.PROVIDER_ID,
    modelId: SF_MODEL,
    voiceId: 'alex',
    text: SF_TEXT,
    format: 'mp3',
    sampleRate: 44100
  }, overrides || {});
}

function dbConfig(overrides) {
  return Object.assign({
    region: 'cn-beijing',
    workspaceId: '',
    modelId: DB_MODEL,
    voiceId: DB_DEFAULT_VOICE,
    format: 'mp3',
    sampleRate: 24000,
    speed: 1.0,
    volume: 1.0,
    pitch: 0
  }, overrides || {});
}

function dbReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: doubao.PROVIDER_ID,
    modelId: DB_MODEL,
    voiceId: DB_DEFAULT_VOICE,
    text: DB_TEXT,
    format: 'mp3',
    sampleRate: 24000
  }, overrides || {});
}

// Official Seed TTS 3.0 JSONL stream: ready -> audio* -> final.
function dbOfficialJsonl(chunks, options) {
  const o = options || {};
  const lines = [JSON.stringify({ event: 'ready', session_id: 'sess-mock-1' })];
  if (o.includeAlignment) {
    lines.push(JSON.stringify({
      event: 'alignment',
      text: '你好',
      words: [{ word: '你', startTime: 0, endTime: 0.1 }],
      phonemes: []
    }));
  }
  for (const c of chunks) lines.push(JSON.stringify({ event: 'audio', audio: c.toString('base64') }));
  if (!o.omitFinal) {
    lines.push(JSON.stringify({ event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_CLOSED' }));
  }
  return Buffer.from(lines.join('\n') + '\n', 'utf8');
}

function dbErrorEnvelope(status, errorObj) {
  return fx.makeJsonResponse(status, {
    event: 'error',
    error: Object.assign({
      type: 'validation_error',
      code: 'invalid_parameters',
      message: 'invalid parameters',
      param: '',
      request_id: 'req-db-mock-1'
    }, errorObj || {})
  });
}

describe('M4 group B · SiliconFlow CN TTS (siliconflow-cn)', function () {
  it('keeps the official contract: China host, bearer auth, preset voices and non-realtime scope', function () {
    expect(siliconflow.PROVIDER_ID).toBe('siliconflow');
    expect(siliconflow.ISSUER).toBe('siliconflow-cn');
    expect(siliconflow.API_PRODUCT).toBe('siliconflow-cn-audio-speech');
    expect(siliconflow.AUTH_SCHEME).toBe('bearer');
    expect(siliconflow.ENDPOINT_URL).toBe('https://api.siliconflow.cn/v1/audio/speech');
    expect(siliconflow.SUPPORTED_REGIONS).toEqual(['cn']);
    expect(siliconflow.MODEL_IDS).toEqual([SF_MODEL]);
    expect(siliconflow.VOICE_IDS).toEqual(['alex', 'benjamin', 'charles', 'david', 'anna', 'bella', 'claire', 'diana']);
    expect(siliconflow.ENDPOINT_PROFILE).toMatchObject({
      protocol: 'https', transport: 'http', method: 'POST',
      hostByRegion: { cn: 'api.siliconflow.cn' }, path: '/v1/audio/speech',
      regionScoped: true, workspaceScoped: false, confirmed: true
    });
    expect(siliconflow.CAPABILITIES.contentTts).toBe(true);
    expect(siliconflow.CAPABILITIES.realtimeConversation).toBe(false);
    expect(siliconflow.CAPABILITIES.voiceClone).toBe(false);
    expect(siliconflow.CAPABILITIES.voiceDesign).toBe(false);
    expect(siliconflow.CAPABILITIES.streaming).toBe('none');
    expect(siliconflow.CAPABILITIES.asyncJobs).toBe(false);
  });

  it('synthesizes MP3 with POST /v1/audio/speech, Bearer auth and the official request body', async function () {
    const mp3 = fx.makeMp3(6);
    const s = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, mp3, 'audio/mpeg') }]
    });
    const result = await s.adapter.synthesize(sfReq({ rate: 1.2 }));
    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('siliconflow');
    expect(result.modelId).toBe(SF_MODEL);
    expect(result.voiceId).toBe('alex');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.mime).toBe('audio/mpeg');
    expect(result.audio.buffer.equals(mp3)).toBe(true);
    expect(result.providerMeta.contentStreaming).toBe(false);
    expect(result.providerMeta.transport).toBe('http-whole-response');
    expect(result.providerMeta.streamRequested).toBe(false);

    expect(s.transport.calls.request.length).toBe(1);
    const call = s.transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://api.siliconflow.cn/v1/audio/speech');
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(call.headers['Content-Type']).toBe('application/json');
    expect(call.headers.Accept).toBe('audio/mpeg');
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body).toEqual({
      model: SF_MODEL,
      input: SF_TEXT,
      voice: SF_MODEL + ':alex',
      response_format: 'mp3',
      sample_rate: 44100,
      speed: 1.2,
      gain: 0,
      stream: false
    });
    // No references / out-of-scope voice-clone fields are sent.
    expect(body.references).toBeUndefined();
  });

  it('maps per-format sample-rate defaults and supports wav/opus/pcm responses', async function () {
    expect(siliconflow.validateSiliconflowConfig({}).value).toMatchObject({ format: 'mp3', sampleRate: 44100 });
    expect(siliconflow.validateSiliconflowConfig({ format: 'wav' }).value.sampleRate).toBe(44100);
    expect(siliconflow.validateSiliconflowConfig({ format: 'pcm' }).value.sampleRate).toBe(44100);
    expect(siliconflow.validateSiliconflowConfig({ format: 'opus' }).value.sampleRate).toBe(48000);

    // WAV with explicit sampleRate + speed/gain
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const sw = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]
    });
    const wavRes = await sw.adapter.synthesize(sfReq({ format: 'wav', sampleRate: 24000, rate: 1.3 }));
    expect(wavRes.audio.format).toBe('wav');
    const wavBody = JSON.parse(sw.transport.calls.request[0].body.toString('utf8'));
    expect(wavBody).toMatchObject({ response_format: 'wav', sample_rate: 24000, speed: 1.3 });
    expect(sw.transport.calls.request[0].headers.Accept).toBe('audio/wav');

    // Opus defaults to 48000 Hz when no sampleRate is configured.
    const opus = fx.makeOpus(2, 48000);
    const so = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, {
      region: 'cn', modelId: SF_MODEL, voiceId: 'alex', format: 'opus'
    }, {
      queue: [{ response: fx.makeRawResponse(200, opus, 'audio/ogg') }]
    });
    const opusRes = await so.adapter.synthesize(sfReq({ format: 'opus', sampleRate: undefined }));
    expect(opusRes.audio.format).toBe('opus');
    const opusBody = JSON.parse(so.transport.calls.request[0].body.toString('utf8'));
    expect(opusBody).toMatchObject({ response_format: 'opus', sample_rate: 48000 });

    // PCM is wrapped into a complete WAV container (never returned as raw PCM success).
    const pcm = Buffer.alloc(600, 0x10);
    const sp = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, pcm, 'audio/pcm') }]
    });
    const pcmRes = await sp.adapter.synthesize(sfReq({ format: 'pcm', sampleRate: 16000 }));
    expect(pcmRes.audio.format).toBe('wav');
    expect(pcmRes.providerMeta.pcmWrappedAsWav).toBe(true);
    const pcmBody = JSON.parse(sp.transport.calls.request[0].body.toString('utf8'));
    expect(pcmBody).toMatchObject({ response_format: 'pcm', sample_rate: 16000 });
  });

  it('rejects invalid config and unsupported request parameters without network access', async function () {
    expect(siliconflow.validateSiliconflowConfig(null).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ region: 'global' }).errors.map(function (e) { return e.field; }))
      .toContain('region');
    expect(siliconflow.validateSiliconflowConfig({ modelId: 'fnlp/MOSS-TTSD-v0.5' }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ voiceId: DB_DEFAULT_VOICE }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ format: 'aac' }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ format: 'mp3', sampleRate: 48000 }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ format: 'opus', sampleRate: 24000 }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ format: 'wav', sampleRate: 48000 }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ speed: 0.2 }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ speed: 4.1 }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ gain: -11 }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ gain: 11 }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ stream: 'yes' }).ok).toBe(false);
    expect(siliconflow.validateSiliconflowConfig({ references: [] }).ok).toBe(false);
    const secretRes = siliconflow.validateSiliconflowConfig({ apiKey: 'x' });
    expect(secretRes.ok).toBe(false);
    expect(secretRes.errors.some(function (e) { return /credentials must not be stored/.test(e.message); })).toBe(true);
    expect(siliconflow.assertSiliconflowConfig(sfConfig())).toMatchObject({
      region: 'cn', modelId: SF_MODEL, voiceId: 'alex', format: 'mp3', sampleRate: 44100, speed: 1.0, gain: 0, stream: false
    });

    const empty = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), { queue: [] });
    const rejections = [
      [sfReq({ pitch: 2 }), 'unsupported_capability', 'parameter-unsupported'],
      [sfReq({ volume: 1 }), 'unsupported_capability', 'parameter-unsupported'],
      [sfReq({ ssml: true }), 'unsupported_capability', 'ssml-unsupported'],
      [sfReq({ timestamps: 'word' }), 'unsupported_capability', 'timestamps-unsupported'],
      [sfReq({ style: { tone: 'happy' } }), 'unsupported_capability', 'style-unsupported'],
      [sfReq({ instruction: '用开心的语气' }), 'unsupported_capability', 'instruction-unsupported'],
      [sfReq({ language: 'zh' }), 'unsupported_capability', 'language-unsupported'],
      [sfReq({ modelId: 'fnlp/MOSS-TTSD-v0.5' }), 'unsupported_capability', 'unsupported-model'],
      [sfReq({ voiceId: 'not-a-voice' }), 'invalid_request', 'invalid-config'],
      [sfReq({ providerId: 'volc-doubao' }), 'invalid_request', null],
      [sfReq({ text: 'x'.repeat(128001) }), 'invalid_request', 'text-too-long']
    ];
    for (const [req, code, providerCode] of rejections) {
      const err = await capture(empty.adapter.synthesize(req));
      expect(err.code).toBe(code);
      if (providerCode) expect(err.providerCode).toBe(providerCode);
    }
    expect(empty.transport.calls.request.length).toBe(0);
  });

  it('maps HTTP errors and redacts the API key from error surfaces', async function () {
    const cases = [
      [400, { code: 20012, message: 'bad request' }, 'invalid_request'],
      [401, { message: 'invalid token ' + MOCK_KEY }, 'auth_failed'],
      [403, { message: 'forbidden' }, 'auth_failed'],
      [404, { message: 'not found' }, 'invalid_request'],
      [429, { message: 'rate limited' }, 'rate_limited'],
      [500, { message: 'server error' }, 'server_error'],
      [503, { code: 50505, message: 'Model service overloaded' }, 'server_error'],
      [504, { message: 'gateway timeout' }, 'timeout']
    ];
    for (const [status, bodyObj, expectedCode] of cases) {
      const s = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), {
        queue: [{ response: fx.makeJsonResponse(status, bodyObj) }]
      });
      const err = await capture(s.adapter.synthesize(sfReq()));
      expect(err.code).toBe(expectedCode);
      expect(err.providerStatus).toBe(status);
      const serialized = JSON.stringify(errors.toVoiceErrorJSON(err));
      expect(serialized).not.toContain(MOCK_KEY);
      expect(String(err.message)).not.toContain(MOCK_KEY);
    }
  });

  it('rejects unrecognized or format-mismatched audio bytes', async function () {
    const textResp = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.from('not-audio'), 'audio/mpeg') }]
    });
    const e1 = await capture(textResp.adapter.synthesize(sfReq()));
    // Non-empty bytes were received before validation failed: reported as
    // partial_audio_failed with the underlying protocol error preserved.
    expect(e1.code).toBe('partial_audio_failed');
    expect(e1.providerCode).toBe('invalid-audio-content');
    expect(e1.originalCode).toBe('protocol_error');
    expect(e1.retryable).toBe(false);

    const mismatch = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, fx.makeWav({ dataBytes: 1000 }), 'audio/mpeg') }]
    });
    const e2 = await capture(mismatch.adapter.synthesize(sfReq({ format: 'mp3', sampleRate: 44100 })));
    expect(e2.code).toBe('partial_audio_failed');
    expect(e2.providerCode).toBe('audio-format-mismatch');
    expect(e2.originalCode).toBe('protocol_error');

    const empty = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.alloc(0), 'audio/mpeg') }]
    });
    const e3 = await capture(empty.adapter.synthesize(sfReq()));
    expect(e3.code).toBe('protocol_error');
    expect(e3.providerCode).toBe('invalid-audio-result');
  });

  it('handles timeout, pre-aborted cancellation, missing credentials and binding mismatch', async function () {
    const slow = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), {
      queue: [{ hang: true }], timeoutMs: 30
    });
    const eTimeout = await capture(slow.adapter.synthesize(sfReq(), { timeoutMs: 30 }));
    expect(eTimeout.code).toBe('timeout');
    expect(slow.transport.calls.request.length).toBe(1);

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), { queue: [] });
    const eCancel = await capture(cancelled.adapter.synthesize(sfReq(), { signal: ctrl.signal }));
    expect(eCancel.code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);

    const noKey = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), { key: null, queue: [] });
    const eKey = await capture(noKey.adapter.synthesize(sfReq()));
    expect(eKey.code).toBe('auth_required');
    expect(eKey.providerCode).toBe('api-key-missing');

    const noStore = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), { noStore: true, queue: [] });
    const eStore = await capture(noStore.adapter.synthesize(sfReq()));
    expect(eStore.code).toBe('auth_required');
    expect(eStore.providerCode).toBe('credential-store-missing');

    const wrongBinding = await setup(siliconflow.createSiliconflowTtsProvider, siliconflow.PROVIDER_ID, sfConfig(), {
      queue: [], binding: { workspaceId: '', region: 'global' }
    });
    const eBind = await capture(wrongBinding.adapter.synthesize(sfReq()));
    expect(eBind.code).toBe('auth_failed');
    expect(eBind.providerCode).toBe('credential-binding-mismatch');
    expect(wrongBinding.transport.calls.request.length).toBe(0);
  });
});

describe('M4 group B · Volcengine Doubao Seed TTS 3.0 (volc-doubao)', function () {
  it('keeps the official contract and exposes only verified 3.0 voices', function () {
    expect(doubao.PROVIDER_ID).toBe('volc-doubao');
    expect(doubao.ISSUER).toBe('volcengine-doubao-voice');
    expect(doubao.API_PRODUCT).toBe('doubao-seed-tts-3');
    expect(doubao.AUTH_SCHEME).toBe('x-api-key');
    expect(doubao.SUPPORTED_REGIONS).toEqual(['cn-beijing']);
    expect(doubao.MODEL_IDS).toEqual([DB_MODEL]);
    expect(doubao.ENDPOINT_PROFILE).toMatchObject({
      protocol: 'https', transport: 'http', method: 'POST',
      hostByRegion: { 'cn-beijing': 'voice.cn-beijing.volces.com' },
      path: '/api/v3/text-to-speech/{voiceId}/streaming',
      regionScoped: true, workspaceScoped: false, confirmed: true
    });
    expect(doubao.VOICE_IDS.length).toBe(4);
    expect(new Set(doubao.VOICE_IDS).size).toBe(4);
    for (const id of doubao.VOICE_IDS) expect(id).toMatch(/_v3_uranus_bigtts$/);
    expect(doubao.VOICE_IDS).toContain('multi_female_tuanzi_v3_uranus_bigtts');
    expect(doubao.VOICE_IDS).toContain('multi_male_taocheng_v3_uranus_bigtts');
    expect(doubao.VOICE_IDS).toContain('multi_male_m191_v3_uranus_bigtts');
    expect(doubao.VOICE_IDS).toContain('multi_female_zhixingnv_v3_uranus_bigtts');
    // TTS 2.0 voice ids are not valid for the Seed TTS 3.0 endpoint.
    expect(doubao.VOICE_IDS).not.toContain('zh_female_vv_uranus_bigtts');
    expect(doubao.DEFAULT_CONFIG.voiceId).toBe(DB_DEFAULT_VOICE);
    expect(doubao.buildEndpoint(DB_DEFAULT_VOICE))
      .toBe('https://voice.cn-beijing.volces.com/api/v3/text-to-speech/multi_female_tuanzi_v3_uranus_bigtts/streaming');
    expect(doubao.CAPABILITIES.contentTts).toBe(true);
    expect(doubao.CAPABILITIES.realtimeConversation).toBe(false);
    expect(doubao.CAPABILITIES.streaming).toBe('none');
    expect(doubao.CAPABILITIES.formats).toEqual(['mp3', 'pcm', 'opus']);
    expect(doubao.SAMPLE_RATES_BY_FORMAT.mp3).toEqual([8000, 16000, 22050, 24000, 32000, 44100, 48000]);
    expect(doubao.SAMPLE_RATES_BY_FORMAT.pcm).toEqual([8000, 16000, 22050, 24000, 32000, 44100, 48000]);
    expect(doubao.SAMPLE_RATES_BY_FORMAT.ogg_opus).toEqual([48000]);
    expect(doubao.DEFAULT_BIT_RATE).toBe(64000);
  });

  it('synthesizes MP3 from official ready/audio/final events with official nested request body', async function () {
    const mp3 = fx.makeMp3(6);
    const half = Math.floor(mp3.length / 2);
    const s = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
      queue: [{ response: fx.makeRawResponse(200, dbOfficialJsonl([mp3.subarray(0, half), mp3.subarray(half)], { includeAlignment: true }), 'text/plain; charset=utf-8') }]
    });
    const result = await s.adapter.synthesize(dbReq({
      instruction: '用活泼的语气', rate: 1.2, pitch: 2, volume: 0.8, language: 'zh-CN'
    }));
    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('volc-doubao');
    expect(result.modelId).toBe(DB_MODEL);
    expect(result.voiceId).toBe(DB_DEFAULT_VOICE);
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.mime).toBe('audio/mpeg');
    expect(result.audio.buffer.equals(mp3)).toBe(true);
    expect(result.providerMeta.seedTtsVersion).toBe('3.0');
    expect(result.providerMeta.jsonlStream).toBe(true);
    expect(result.providerMeta.formatRequested).toBe('mp3');

    expect(s.transport.calls.request.length).toBe(1);
    const call = s.transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://voice.cn-beijing.volces.com/api/v3/text-to-speech/' + DB_DEFAULT_VOICE + '/streaming');
    expect(call.headers['X-Api-Key']).toBe(MOCK_KEY);
    expect(call.headers['Content-Type']).toBe('application/json');
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body).toEqual({
      model_id: DB_MODEL,
      text: DB_TEXT,
      language_code: 'zh-CN',
      output_format: { format: 'mp3', sample_rate: 24000, bit_rate: 64000 },
      voice_settings: { speed: 1.2, volume: 0.8, pitch: 2, instructions: ['用活泼的语气'] }
    });
    // The legacy flat top-level fields must not be sent to the official API.
    expect(body.format).toBeUndefined();
    expect(body.sample_rate).toBeUndefined();
    expect(body.speed).toBeUndefined();
    expect(body.volume).toBeUndefined();
    expect(body.pitch).toBeUndefined();
    expect(body.instructions).toBeUndefined();
  });

  it('maps pcm/opus formats to official output_format values and enforces ogg_opus 48000 Hz', async function () {
    expect(doubao.validateDoubaoConfig({
      region: 'cn-beijing', modelId: DB_MODEL, voiceId: DB_DEFAULT_VOICE, format: 'mp3'
    }).value.sampleRate).toBe(24000);
    expect(doubao.validateDoubaoConfig({
      region: 'cn-beijing', modelId: DB_MODEL, voiceId: DB_DEFAULT_VOICE, format: 'ogg_opus'
    }).value.sampleRate).toBe(48000);
    expect(doubao.validateDoubaoConfig(dbConfig({ format: 'mp3', sampleRate: 22050 })).ok).toBe(true);
    expect(doubao.validateDoubaoConfig(dbConfig({ format: 'pcm', sampleRate: 32000 })).ok).toBe(true);
    expect(doubao.validateDoubaoConfig(dbConfig({ format: 'ogg_opus', sampleRate: 24000 })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ format: 'ogg_opus', sampleRate: 44100 })).ok).toBe(false);

    // PCM: output_format must omit bit_rate per official docs.
    const pcm = Buffer.alloc(600, 0x10);
    const sp = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
      queue: [{ response: fx.makeRawResponse(200, dbOfficialJsonl([pcm]), 'text/plain; charset=utf-8') }]
    });
    const pcmRes = await sp.adapter.synthesize(dbReq({ format: 'pcm' }));
    expect(pcmRes.audio.format).toBe('wav');
    expect(pcmRes.providerMeta.pcmWrappedAsWav).toBe(true);
    const pcmBody = JSON.parse(sp.transport.calls.request[0].body.toString('utf8'));
    expect(pcmBody.output_format).toEqual({ format: 'pcm', sample_rate: 24000 });
    expect(Object.prototype.hasOwnProperty.call(pcmBody.output_format, 'bit_rate')).toBe(false);

    // Opus: contract format 'opus' maps to official 'ogg_opus' at 48000 Hz.
    const opus = fx.makeOpus(2, 48000);
    const so = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig({ format: 'ogg_opus', sampleRate: 48000 }), {
      queue: [{ response: fx.makeRawResponse(200, dbOfficialJsonl([opus]), 'text/plain; charset=utf-8') }]
    });
    const opusRes = await so.adapter.synthesize(dbReq({ format: 'opus', sampleRate: 48000 }));
    expect(opusRes.audio.format).toBe('opus');
    const opusBody = JSON.parse(so.transport.calls.request[0].body.toString('utf8'));
    expect(opusBody.output_format).toEqual({ format: 'ogg_opus', sample_rate: 48000, bit_rate: 64000 });

    // Mismatched opus sample rate is rejected before any network call.
    const badOpus = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig({ format: 'ogg_opus', sampleRate: 48000 }), { queue: [] });
    const eOpus = await capture(badOpus.adapter.synthesize(dbReq({ format: 'opus', sampleRate: 24000 })));
    expect(eOpus.code).toBe('invalid_request');
    expect(badOpus.transport.calls.request.length).toBe(0);
  });

  it('validates configuration strictly against official constraints', function () {
    expect(doubao.validateDoubaoConfig(dbConfig()).ok).toBe(true);
    expect(doubao.assertDoubaoConfig(dbConfig())).toMatchObject({
      region: 'cn-beijing', modelId: DB_MODEL, voiceId: DB_DEFAULT_VOICE,
      format: 'mp3', sampleRate: 24000, speed: 1.0, volume: 1.0, pitch: 0
    });
    expect(doubao.validateDoubaoConfig(null).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ region: 'cn' })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ modelId: 'doubao-seed-tts-2.0' })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ voiceId: 'zh_female_vv_uranus_bigtts' })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ format: 'wav' })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ sampleRate: 12345 })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ sampleRate: 32000 })).ok).toBe(true);
    expect(doubao.validateDoubaoConfig(dbConfig({ speed: 0.49 })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ speed: 2.01 })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ volume: 0.49 })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ volume: 2.01 })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ pitch: 1.5 })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ pitch: -13 })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ pitch: -12 })).ok).toBe(true);
    expect(doubao.validateDoubaoConfig(dbConfig({ languageCode: 'bad lang!' })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ languageCode: 'zh-CN-x-sichuan' })).ok).toBe(true);
    expect(doubao.validateDoubaoConfig(dbConfig({ instruction: 'x'.repeat(501) })).ok).toBe(false);
    expect(doubao.validateDoubaoConfig(dbConfig({ output_format: {} })).ok).toBe(false);
    const secretRes = doubao.validateDoubaoConfig(dbConfig({ 'x-api-key': 'x' }));
    expect(secretRes.ok).toBe(false);
    expect(secretRes.errors.some(function (e) { return /credentials must not be stored/.test(e.message); })).toBe(true);
  });

  it('rejects unsupported models, 2.0 voices, capabilities and request params without network', async function () {
    const empty = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), { queue: [] });
    const rejections = [
      [dbReq({ modelId: 'doubao-seed-tts-2.0' }), 'unsupported_capability', 'unsupported-model'],
      [dbReq({ modelId: 'doubao-seed-tts-3.0-pro' }), 'unsupported_capability', 'unsupported-model'],
      [dbReq({ voiceId: 'zh_female_vv_uranus_bigtts' }), 'invalid_request', 'invalid-config'],
      [dbReq({ voiceId: 'unknown_voice' }), 'invalid_request', 'invalid-config'],
      [dbReq({ ssml: true }), 'unsupported_capability', 'ssml-unsupported'],
      [dbReq({ timestamps: 'word' }), 'unsupported_capability', 'timestamps-unsupported'],
      [dbReq({ style: { x: 1 } }), 'unsupported_capability', 'style-unsupported'],
      [dbReq({ language: 'bad lang!' }), 'invalid_request', 'invalid-language'],
      [dbReq({ text: 'x'.repeat(10001) }), 'invalid_request', 'text-too-long'],
      [dbReq({ rate: 3 }), 'invalid_request', 'invalid-config'],
      [dbReq({ rate: 0.4 }), 'invalid_request', 'invalid-config'],
      [dbReq({ volume: 0.4 }), 'invalid_request', 'invalid-config'],
      [dbReq({ pitch: 1.5 }), 'invalid_request', 'invalid-config'],
      [dbReq({ providerId: 'siliconflow' }), 'invalid_request', null]
    ];
    for (const [req, code, providerCode] of rejections) {
      const err = await capture(empty.adapter.synthesize(req));
      expect(err.code).toBe(code);
      if (providerCode) expect(err.providerCode).toBe(providerCode);
    }
    expect(empty.transport.calls.request.length).toBe(0);
  });

  it('parses official JSONL events and rejects malformed or truncated streams', function () {
    const mp3 = fx.makeMp3(4);
    const half = Math.floor(mp3.length / 2);
    const ok = doubao.parseStreamAudio(dbOfficialJsonl([mp3.subarray(0, half), mp3.subarray(half)], { includeAlignment: true }));
    expect(ok.equals(mp3)).toBe(true);

    // Official error event inside JSONL maps by code.
    const authBody = Buffer.from(JSON.stringify({
      event: 'error',
      error: { type: 'authentication_error', code: 'invalid_api_key', message: 'bad key', param: '', request_id: 'r-1' }
    }) + '\n', 'utf8');
    const eAuth = (function () { try { doubao.parseStreamAudio(authBody); } catch (e) { return e; } return null; })();
    expect(eAuth.code).toBe('auth_failed');
    expect(eAuth.providerCode).toBe('invalid_api_key');
    expect(eAuth.requestId).toBe('r-1');

    const modelBody = Buffer.from(JSON.stringify({
      event: 'error',
      error: { type: 'validation_error', code: 'unsupported_model', message: 'unsupported model', param: 'model_id', request_id: 'r-2' }
    }) + '\n', 'utf8');
    const eModel = (function () { try { doubao.parseStreamAudio(modelBody); } catch (e) { return e; } return null; })();
    expect(eModel.code).toBe('unsupported_capability');

    const bodies = [
      [dbOfficialJsonl([mp3], { omitFinal: true }), 'protocol_error', 'incomplete-stream'],
      [Buffer.from(JSON.stringify({ event: 'audio' }) + '\n', 'utf8'), 'protocol_error', 'invalid-audio-event'],
      [Buffer.from(JSON.stringify({ event: 'audio', audio: '***not-base64***' }) + '\n', 'utf8'), 'protocol_error', 'invalid-base64-audio'],
      [Buffer.from(JSON.stringify({ event: 'mystery' }) + '\n', 'utf8'), 'protocol_error', 'unexpected-event'],
      [Buffer.from('not jsonl\n', 'utf8'), 'protocol_error', 'invalid-jsonl'],
      [Buffer.from('[1,2,3]\n', 'utf8'), 'protocol_error', 'invalid-response'],
      [Buffer.from('\n', 'utf8'), 'protocol_error', 'empty-response']
    ];
    for (const [buf, code, providerCode] of bodies) {
      let caught = null;
      try { doubao.parseStreamAudio(buf); } catch (e) { caught = e; }
      expect(caught, 'expected rejection for ' + providerCode).not.toBeNull();
      expect(caught.code).toBe(code);
      expect(caught.providerCode).toBe(providerCode);
    }

    // Backward-tolerant non-official JSONL ({audio} + [DONE]) remains parseable.
    const legacy = Buffer.from(
      JSON.stringify({ audio: mp3.toString('base64') }) + '\n[DONE]\n', 'utf8');
    expect(doubao.parseStreamAudio(legacy).equals(mp3)).toBe(true);
  });

  it('detects audio format mismatch from a successful HTTP body', async function () {
    const wrong = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
      queue: [{ response: fx.makeRawResponse(200, dbOfficialJsonl([fx.makeWav({ dataBytes: 1000 })]), 'text/plain; charset=utf-8') }]
    });
    const err = await capture(wrong.adapter.synthesize(dbReq({ format: 'mp3' })));
    expect(err.code).toBe('protocol_error');
    expect(err.providerCode).toBe('audio-format-mismatch');
  });

  it('maps official HTTP error envelopes by code/type/status and redacts secrets', async function () {
    const cases = [
      [401, { type: 'authentication_error', code: 'invalid_api_key', message: 'bad key ' + MOCK_KEY, request_id: 'req-db-auth' }, 'auth_failed', 'invalid_api_key', 401],
      [400, { type: 'validation_error', code: 'invalid_parameters', message: 'bad param' }, 'invalid_request', 'invalid_parameters', 400],
      [400, { type: 'validation_error', code: 'unsupported_model', message: 'unsupported model' }, 'unsupported_capability', 'unsupported_model', 400],
      [402, { type: 'payment_required', code: 'insufficient_credits', message: 'no credits' }, 'billing_required', 'insufficient_credits', 402],
      [403, { type: 'authorization_error', code: 'voice_access_denied', message: 'denied' }, 'auth_failed', 'voice_access_denied', 403],
      [404, { type: 'not_found', code: 'voice_not_found', message: 'missing voice' }, 'invalid_request', 'voice_not_found', 404],
      [429, { type: 'rate_limit_error', code: 'rate_limit_exceeded', message: 'slow down' }, 'rate_limited', 'rate_limit_exceeded', 429],
      [429, { type: 'rate_limit_error', code: 'concurrent_limit_exceeded', message: 'too many' }, 'rate_limited', 'concurrent_limit_exceeded', 429],
      [500, { type: 'internal_error', code: 'internal_error', message: 'boom' }, 'server_error', 'internal_error', 500]
    ];
    for (const [status, errObj, expectedCode, expectedProviderCode, expectedStatus] of cases) {
      const s = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
        queue: [{ response: dbErrorEnvelope(status, errObj) }]
      });
      const err = await capture(s.adapter.synthesize(dbReq()));
      expect(err.code).toBe(expectedCode);
      expect(err.providerCode).toBe(expectedProviderCode);
      expect(err.providerStatus).toBe(expectedStatus);
      const serialized = JSON.stringify(errors.toVoiceErrorJSON(err));
      expect(serialized).not.toContain(MOCK_KEY);
      expect(String(err.message)).not.toContain(MOCK_KEY);
    }
    const authErr = cases[0];
    const auth = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
      queue: [{ response: dbErrorEnvelope(authErr[0], authErr[1]) }]
    });
    const e = await capture(auth.adapter.synthesize(dbReq()));
    expect(e.requestId).toBe('req-db-auth');

    // Type-only envelope (no code) falls back to the official type mapping.
    const typeOnly = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
      queue: [{ response: dbErrorEnvelope(429, { type: 'rate_limit_error', code: undefined, message: 'slow' }) }]
    });
    const eType = await capture(typeOnly.adapter.synthesize(dbReq()));
    expect(eType.code).toBe('rate_limited');

    // Non-envelope HTTP error still maps by status.
    const plain = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
      queue: [{ response: fx.makeJsonResponse(503, { message: 'unavailable' }) }]
    });
    const ePlain = await capture(plain.adapter.synthesize(dbReq()));
    expect(ePlain.code).toBe('server_error');

    // 200 + legacy numeric JSONL code stays tolerated (compatibility mapping).
    const legacyErr = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.from(JSON.stringify({ code: 45000000, message: 'auth failed' }) + '\n'), 'application/x-ndjson') }]
    });
    const eLegacy = await capture(legacyErr.adapter.synthesize(dbReq()));
    expect(eLegacy.code).toBe('auth_failed');
  });

  it('handles timeout, pre-aborted cancellation, missing credentials and binding mismatch', async function () {
    const slow = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
      queue: [{ hang: true }], timeoutMs: 30
    });
    const eTimeout = await capture(slow.adapter.synthesize(dbReq(), { timeoutMs: 30 }));
    expect(eTimeout.code).toBe('timeout');
    expect(slow.transport.calls.request.length).toBe(1);

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), { queue: [] });
    const eCancel = await capture(cancelled.adapter.synthesize(dbReq(), { signal: ctrl.signal }));
    expect(eCancel.code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);

    const noKey = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), { key: null, queue: [] });
    const eKey = await capture(noKey.adapter.synthesize(dbReq()));
    expect(eKey.code).toBe('auth_required');
    expect(eKey.providerCode).toBe('api-key-missing');

    const wrongBinding = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, dbConfig(), {
      queue: [], binding: { workspaceId: '', region: 'cn' }
    });
    const eBind = await capture(wrongBinding.adapter.synthesize(dbReq()));
    expect(eBind.code).toBe('auth_failed');
    expect(eBind.providerCode).toBe('credential-binding-mismatch');
    expect(wrongBinding.transport.calls.request.length).toBe(0);
  });
});
