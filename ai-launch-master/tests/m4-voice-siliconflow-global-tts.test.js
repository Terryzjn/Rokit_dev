'use strict';

// M4 — offline mock tests for SiliconFlow Global TTS
// (electron/voice/providers/siliconflow-global-tts.js).
// Every HTTP response is mocked in memory; no real endpoint, API key or billing
// is used. Official docs verified 2027-01-02 on the global docs site:
//   https://docs.siliconflow.com/en/api-reference/audio/create-speech.md
//   https://docs.siliconflow.com/en/userguide/capabilities/text-to-speech.md
// Official endpoint: POST https://api.siliconflow.com/v1/audio/speech (Bearer).

const credentials = require('../electron/voice/credentials');
const errors = require('../electron/voice/errors');
const contracts = require('../electron/voice/contracts');
const sfGlobal = require('../electron/voice/providers/siliconflow-global-tts');
const fx = require('./helpers/voice-expansion-fixtures');

const MOCK_KEY = 'mock-global-key-0123456789abcdef';
const MODEL = 'FunAudioLLM/CosyVoice2-0.5B';
const TEXT = 'Hello, this is the M4 SiliconFlow Global TTS test.';
const GLOBAL_ENDPOINT = 'https://api.siliconflow.com/v1/audio/speech';
const CN_HOST = 'api.siliconflow.cn';

async function setup(config, opts) {
  const o = opts || {};
  const backend = credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({ backend: backend });
  if (o.key !== null) await store.setApiKey(sfGlobal.PROVIDER_ID, o.key || MOCK_KEY);
  if (o.cnKey) await store.setApiKey('siliconflow', o.cnKey);
  const transport = o.transport || fx.createMockTransport(o.queue || []);
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId || '', region: config.region };
  const provider = sfGlobal.createSiliconflowGlobalTtsProvider({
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
    region: 'global',
    workspaceId: '',
    modelId: MODEL,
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
    providerId: sfGlobal.PROVIDER_ID,
    modelId: MODEL,
    voiceId: 'alex',
    text: TEXT,
    format: 'mp3',
    sampleRate: 44100
  }, overrides || {});
}

describe('M4 · SiliconFlow Global TTS (siliconflow-global)', function () {
  it('keeps the official global contract: global host, bearer auth, CosyVoice2 and 8 preset voices', function () {
    expect(sfGlobal.PROVIDER_ID).toBe('siliconflow-global');
    expect(sfGlobal.ISSUER).toBe('siliconflow-global');
    expect(sfGlobal.API_PRODUCT).toBe('siliconflow-global-audio-speech');
    expect(sfGlobal.AUTH_SCHEME).toBe('bearer');
    expect(sfGlobal.ENDPOINT_URL).toBe(GLOBAL_ENDPOINT);
    expect(sfGlobal.ENDPOINT_URL.startsWith('https://api.siliconflow.com/')).toBe(true);
    expect(sfGlobal.ENDPOINT_URL).not.toContain(CN_HOST);
    expect(sfGlobal.SUPPORTED_REGIONS).toEqual(['global']);
    expect(sfGlobal.MODEL_IDS).toEqual([MODEL]);
    expect(sfGlobal.VOICE_IDS).toEqual(['alex', 'benjamin', 'charles', 'david', 'anna', 'bella', 'claire', 'diana']);
    expect(sfGlobal.SUPPORTED_FORMATS).toEqual(['mp3', 'opus', 'wav', 'pcm']);
    expect(sfGlobal.SAMPLE_RATES_BY_FORMAT).toEqual({
      mp3: [32000, 44100],
      opus: [48000],
      wav: [8000, 16000, 24000, 32000, 44100],
      pcm: [8000, 16000, 24000, 32000, 44100]
    });
    expect(sfGlobal.MIN_SPEED).toBe(0.25);
    expect(sfGlobal.MAX_SPEED).toBe(4.0);
    expect(sfGlobal.MIN_GAIN).toBe(-10);
    expect(sfGlobal.MAX_GAIN).toBe(10);
    expect(sfGlobal.MAX_TEXT_LENGTH).toBe(128000);
    expect(sfGlobal.ENDPOINT_PROFILE).toEqual({
      profileId: 'siliconflow-global-audio-speech-v1',
      protocol: 'https', transport: 'http', method: 'POST',
      hostByRegion: { global: 'api.siliconflow.com' },
      path: '/v1/audio/speech',
      regionScoped: true, workspaceScoped: false, confirmed: true
    });
    expect(sfGlobal.PROVIDER_DESCRIPTOR).toMatchObject({
      id: 'siliconflow-global',
      kind: 'ONLINE_SERVICE',
      providerKind: 'ONLINE_SERVICE',
      isLocal: false,
      workflow: 'contentTts'
    });
    expect(sfGlobal.PROVIDER_DESCRIPTOR.capabilities).toEqual([{ id: 'tts:siliconflow-global.content', mode: 'managed' }]);
    expect(sfGlobal.CAPABILITIES.contentTts).toBe(true);
    expect(sfGlobal.CAPABILITIES.realtimeConversation).toBe(false);
    expect(sfGlobal.CAPABILITIES.voiceClone).toBe(false);
    expect(sfGlobal.CAPABILITIES.voiceDesign).toBe(false);
    expect(sfGlobal.CAPABILITIES.streaming).toBe('none');
    expect(sfGlobal.CAPABILITIES.asyncJobs).toBe(false);
    expect(sfGlobal.CAPABILITIES.cancel).toBe(true);
    expect(sfGlobal.CAPABILITIES.formats).toEqual(['mp3', 'opus', 'wav', 'pcm']);
    // The endpoint builder only ever yields the global host.
    expect(sfGlobal.buildEndpointUrl('global')).toBe(GLOBAL_ENDPOINT);
    expect(function () { sfGlobal.buildEndpointUrl('cn'); }).toThrow(/global region/i);
  });

  it('synthesizes MP3 with POST on the global host, Bearer auth and the official request body', async function () {
    const mp3 = fx.makeMp3(6);
    const s = await setup(sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, mp3, 'audio/mpeg') }]
    });
    const result = await s.adapter.synthesize(sfReq({ rate: 1.2 }));
    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('siliconflow-global');
    expect(result.modelId).toBe(MODEL);
    expect(result.voiceId).toBe('alex');
    expect(result.audio.kind).toBe('buffer');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.mime).toBe('audio/mpeg');
    expect(result.audio.buffer.equals(mp3)).toBe(true);
    expect(result.providerMeta.contentStreaming).toBe(false);
    expect(result.providerMeta.transport).toBe('http-whole-response');
    expect(result.providerMeta.streamRequested).toBe(false);
    expect(result.providerMeta.responseFormat).toBe('mp3');

    expect(s.transport.calls.request.length).toBe(1);
    const call = s.transport.calls.request[0];
    expect(call.method).toBe('POST');
    // Global site only: the request must go to api.siliconflow.com and never
    // fall back to the China host api.siliconflow.cn.
    expect(call.url).toBe(GLOBAL_ENDPOINT);
    expect(call.url.startsWith('https://api.siliconflow.com/')).toBe(true);
    expect(call.url).not.toContain(CN_HOST);
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(call.headers['Content-Type']).toBe('application/json');
    expect(call.headers.Accept).toBe('audio/mpeg');
    expect(call.retries).toBe(0);
    expect(call.blockPrivateAddresses).toBe(true);
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body).toEqual({
      model: MODEL,
      input: TEXT,
      voice: MODEL + ':alex',
      response_format: 'mp3',
      sample_rate: 44100,
      speed: 1.2,
      gain: 0,
      stream: false
    });
    // Out-of-scope fields (dynamic voice references, clone/upload) are never sent.
    expect(body.references).toBeUndefined();
    expect(Object.keys(body).sort()).toEqual([
      'gain', 'input', 'model', 'response_format', 'sample_rate', 'speed', 'stream', 'voice'
    ]);
  });

  it('collects stream=true as a whole response and never reports incremental streaming', async function () {
    const mp3 = fx.makeMp3(4);
    const s = await setup(sfConfig({ stream: true }), {
      queue: [{ response: fx.makeRawResponse(200, mp3, 'audio/mpeg') }]
    });
    const result = await s.adapter.synthesize(sfReq());
    expect(result.audio.buffer.equals(mp3)).toBe(true);
    expect(result.providerMeta.contentStreaming).toBe(false);
    expect(result.providerMeta.transport).toBe('http-whole-response');
    expect(result.providerMeta.streamRequested).toBe(true);
    const body = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    expect(body.stream).toBe(true);
  });

  it('maps per-format sample-rate defaults and supports wav/opus/pcm responses', async function () {
    expect(sfGlobal.validateSiliconflowGlobalConfig({}).value).toMatchObject({
      region: 'global', format: 'mp3', sampleRate: 44100, speed: 1.0, gain: 0, stream: false
    });
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'wav' }).value.sampleRate).toBe(44100);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'pcm' }).value.sampleRate).toBe(44100);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'opus' }).value.sampleRate).toBe(48000);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'wav', sampleRate: 8000 }).ok).toBe(true);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'mp3', sampleRate: 32000 }).ok).toBe(true);

    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const sw = await setup(sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]
    });
    const wavRes = await sw.adapter.synthesize(sfReq({ format: 'wav', sampleRate: 24000, rate: 1.3 }));
    expect(wavRes.audio.format).toBe('wav');
    expect(wavRes.audio.sampleRate).toBe(24000);
    const wavBody = JSON.parse(sw.transport.calls.request[0].body.toString('utf8'));
    expect(wavBody).toMatchObject({ response_format: 'wav', sample_rate: 24000, speed: 1.3 });
    expect(sw.transport.calls.request[0].headers.Accept).toBe('audio/wav');

    const opus = fx.makeOpus(2, 48000);
    const so = await setup({ region: 'global', modelId: MODEL, voiceId: 'alex', format: 'opus' }, {
      queue: [{ response: fx.makeRawResponse(200, opus, 'audio/ogg') }]
    });
    const opusRes = await so.adapter.synthesize(sfReq({ format: 'opus', sampleRate: undefined }));
    expect(opusRes.audio.format).toBe('opus');
    const opusBody = JSON.parse(so.transport.calls.request[0].body.toString('utf8'));
    expect(opusBody).toMatchObject({ response_format: 'opus', sample_rate: 48000 });
    expect(so.transport.calls.request[0].headers.Accept).toBe('audio/ogg');

    // PCM is wrapped into a complete WAV container (never returned as raw PCM success).
    const pcm = Buffer.alloc(600, 0x10);
    const sp = await setup(sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, pcm, 'audio/pcm') }]
    });
    const pcmRes = await sp.adapter.synthesize(sfReq({ format: 'pcm', sampleRate: 16000 }));
    expect(pcmRes.audio.format).toBe('wav');
    expect(pcmRes.providerMeta.pcmWrappedAsWav).toBe(true);
    const pcmBody = JSON.parse(sp.transport.calls.request[0].body.toString('utf8'));
    expect(pcmBody).toMatchObject({ response_format: 'pcm', sample_rate: 16000 });
    expect(sp.transport.calls.request[0].url).toBe(GLOBAL_ENDPOINT);
  });

  it('rejects invalid config and unsupported request parameters without any network access', async function () {
    expect(sfGlobal.validateSiliconflowGlobalConfig(null).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ region: 'cn' }).errors.map(function (e) { return e.field; }))
      .toContain('region');
    expect(sfGlobal.validateSiliconflowGlobalConfig({ region: 'cn' }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ modelId: 'fishaudio/fish-speech-1.5' }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ modelId: 'fnlp/MOSS-TTSD-v0.5' }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ voiceId: 'alloy' }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'aac' }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'flac' }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'mp3', sampleRate: 48000 }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'mp3', sampleRate: 8000 }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'opus', sampleRate: 24000 }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ format: 'wav', sampleRate: 48000 }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ speed: 0.2 }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ speed: 4.1 }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ gain: -11 }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ gain: 11 }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ stream: 'yes' }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ references: [] }).ok).toBe(false);
    expect(sfGlobal.validateSiliconflowGlobalConfig({ workspaceId: 5 }).ok).toBe(false);
    const secretRes = sfGlobal.validateSiliconflowGlobalConfig({ apiKey: 'x' });
    expect(secretRes.ok).toBe(false);
    expect(secretRes.errors.some(function (e) { return /credentials must not be stored/.test(e.message); })).toBe(true);
    expect(sfGlobal.isSecretFieldName('apiKey')).toBe(true);
    expect(sfGlobal.isSecretFieldName('modelId')).toBe(false);
    expect(sfGlobal.assertSiliconflowGlobalConfig(sfConfig())).toMatchObject({
      region: 'global', modelId: MODEL, voiceId: 'alex', format: 'mp3', sampleRate: 44100, speed: 1.0, gain: 0, stream: false
    });
    expect(function () { sfGlobal.assertSiliconflowGlobalConfig({ region: 'cn' }); }).toThrow();

    const empty = await setup(sfConfig(), { queue: [] });
    const rejections = [
      [sfReq({ pitch: 2 }), 'unsupported_capability', 'parameter-unsupported'],
      [sfReq({ volume: 1 }), 'unsupported_capability', 'parameter-unsupported'],
      [sfReq({ ssml: true }), 'unsupported_capability', 'ssml-unsupported'],
      [sfReq({ timestamps: 'word' }), 'unsupported_capability', 'timestamps-unsupported'],
      [sfReq({ style: { tone: 'happy' } }), 'unsupported_capability', 'style-unsupported'],
      [sfReq({ instruction: 'say it happily' }), 'unsupported_capability', 'instruction-unsupported'],
      [sfReq({ language: 'en' }), 'unsupported_capability', 'language-unsupported'],
      [sfReq({ modelId: 'fishaudio/fish-speech-1.5' }), 'unsupported_capability', 'unsupported-model'],
      [sfReq({ voiceId: 'not-a-voice' }), 'invalid_request', 'invalid-config'],
      [sfReq({ providerId: 'siliconflow' }), 'invalid_request', null],
      [sfReq({ format: 'aac' }), 'invalid_request', null],
      [sfReq({ text: 'x'.repeat(128001) }), 'invalid_request', 'text-too-long'],
      [sfReq({ text: '   ' }), 'invalid_request', null]
    ];
    for (const [req, code, providerCode] of rejections) {
      const err = await capture(empty.adapter.synthesize(req));
      expect(err.code).toBe(code);
      if (providerCode) expect(err.providerCode).toBe(providerCode);
    }
    expect(empty.transport.calls.request.length).toBe(0);
  });

  it('maps official HTTP errors and vendor codes, and redacts the API key from error surfaces', async function () {
    const cases = [
      [400, { code: 20012, message: 'bad request', data: '' }, 'invalid_request', '20012'],
      [401, { message: 'invalid token ' + MOCK_KEY }, 'auth_failed', null],
      [403, { message: 'forbidden' }, 'auth_failed', null],
      [404, { message: 'not found' }, 'invalid_request', null],
      [429, { message: 'Request was rejected due to rate limiting. Details:TPM limit reached.', data: '' }, 'rate_limited', null],
      [500, { message: 'server error' }, 'server_error', null],
      [503, { code: 50505, message: 'Model service overloaded. Please try again later.', data: '' }, 'server_error', '50505'],
      [504, { message: 'timeout' }, 'timeout', null]
    ];
    for (const [status, bodyObj, expectedCode, expectedProviderCode] of cases) {
      const s = await setup(sfConfig(), {
        queue: [{ response: fx.makeJsonResponse(status, bodyObj) }]
      });
      const err = await capture(s.adapter.synthesize(sfReq()));
      expect(err.code).toBe(expectedCode);
      expect(err.providerStatus).toBe(status);
      if (expectedProviderCode) expect(err.providerCode).toBe(expectedProviderCode);
      const serialized = JSON.stringify(errors.toVoiceErrorJSON(err));
      expect(serialized).not.toContain(MOCK_KEY);
      expect(String(err.message)).not.toContain(MOCK_KEY);
    }

    // Official 401/404/504 bodies are plain strings, not JSON envelopes.
    const plain401 = await setup(sfConfig(), {
      queue: [{ response: fx.makeRawResponse(401, 'Invalid token', 'text/plain') }]
    });
    const e401 = await capture(plain401.adapter.synthesize(sfReq()));
    expect(e401.code).toBe('auth_failed');
    expect(e401.providerStatus).toBe(401);

    const plain404 = await setup(sfConfig(), {
      queue: [{ response: fx.makeRawResponse(404, '404 page not found', 'text/plain') }]
    });
    const e404 = await capture(plain404.adapter.synthesize(sfReq()));
    expect(e404.code).toBe('invalid_request');
    expect(e404.providerStatus).toBe(404);

    const plain504 = await setup(sfConfig(), {
      queue: [{ response: fx.makeRawResponse(504, 'gateway timeout', 'text/plain') }]
    });
    const e504 = await capture(plain504.adapter.synthesize(sfReq()));
    expect(e504.code).toBe('timeout');
    expect(e504.providerStatus).toBe(504);

    // Request URL stayed on the global host in every error case.
    for (const call of plain401.transport.calls.request) expect(call.url).toBe(GLOBAL_ENDPOINT);
  });

  it('rejects unrecognized, truncated or format-mismatched audio bytes', async function () {
    const textResp = await setup(sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.from('not-audio'), 'audio/mpeg') }]
    });
    const e1 = await capture(textResp.adapter.synthesize(sfReq()));
    expect(e1.code).toBe('partial_audio_failed');
    expect(e1.providerCode).toBe('invalid-audio-content');
    expect(e1.originalCode).toBe('protocol_error');
    expect(e1.retryable).toBe(false);

    const mismatch = await setup(sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, fx.makeWav({ dataBytes: 1000 }), 'audio/mpeg') }]
    });
    const e2 = await capture(mismatch.adapter.synthesize(sfReq({ format: 'mp3', sampleRate: 44100 })));
    expect(e2.code).toBe('partial_audio_failed');
    expect(e2.providerCode).toBe('audio-format-mismatch');
    expect(e2.originalCode).toBe('protocol_error');

    const empty = await setup(sfConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.alloc(0), 'audio/mpeg') }]
    });
    const e3 = await capture(empty.adapter.synthesize(sfReq()));
    expect(e3.code).toBe('protocol_error');
    expect(e3.providerCode).toBe('invalid-audio-result');

    // Response shorter than declared Content-Length must fail, never succeed truncated.
    const truncated = await setup(sfConfig(), {
      queue: [{
        response: {
          statusCode: 200,
          headers: { 'content-type': 'audio/mpeg', 'content-length': '9999' },
          body: fx.makeMp3(4),
          url: 'https://mock.invalid/',
          attempts: 1
        }
      }]
    });
    const e4 = await capture(truncated.adapter.synthesize(sfReq()));
    expect(e4.code).toBe('partial_audio_failed');
    expect(e4.providerCode).toBe('response-truncated');
    expect(e4.originalCode).toBe('network_error');
    expect(e4.retryable).toBe(false);
  });

  it('handles timeout, cancellation, missing credentials and credential-scope isolation', async function () {
    const slow = await setup(sfConfig(), { queue: [{ hang: true }], timeoutMs: 30 });
    const eTimeout = await capture(slow.adapter.synthesize(sfReq(), { timeoutMs: 30 }));
    expect(eTimeout.code).toBe('timeout');
    expect(slow.transport.calls.request.length).toBe(1);

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(sfConfig(), { queue: [] });
    const eCancel = await capture(cancelled.adapter.synthesize(sfReq(), { signal: ctrl.signal }));
    expect(eCancel.code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);

    // Cancellation via the request-level signal field behaves the same.
    const reqSignal = await setup(sfConfig(), { queue: [] });
    const eReqCancel = await capture(reqSignal.adapter.synthesize(sfReq({ signal: ctrl.signal })));
    expect(eReqCancel.code).toBe('cancelled');
    expect(reqSignal.transport.calls.request.length).toBe(0);

    const noKey = await setup(sfConfig(), { key: null, queue: [] });
    const eKey = await capture(noKey.adapter.synthesize(sfReq()));
    expect(eKey.code).toBe('auth_required');
    expect(eKey.providerCode).toBe('api-key-missing');

    const noStore = await setup(sfConfig(), { noStore: true, queue: [] });
    const eStore = await capture(noStore.adapter.synthesize(sfReq()));
    expect(eStore.code).toBe('auth_required');
    expect(eStore.providerCode).toBe('credential-store-missing');

    const wrongBinding = await setup(sfConfig(), {
      queue: [], binding: { workspaceId: '', region: 'cn' }
    });
    const eBind = await capture(wrongBinding.adapter.synthesize(sfReq()));
    expect(eBind.code).toBe('auth_failed');
    expect(eBind.providerCode).toBe('credential-binding-mismatch');
    expect(wrongBinding.transport.calls.request.length).toBe(0);

    // A key saved only for the China slot 'siliconflow' must never authenticate
    // the global provider: global and China are separate credential scopes.
    const cnOnly = await setup(sfConfig(), { key: null, cnKey: 'mock-cn-only-key-0123456789', queue: [] });
    const eCnOnly = await capture(cnOnly.adapter.synthesize(sfReq()));
    expect(eCnOnly.code).toBe('auth_required');
    expect(eCnOnly.providerCode).toBe('api-key-missing');
    expect(cnOnly.transport.calls.request.length).toBe(0);
  });

  it('declares capabilities consistent with contracts and keeps the speech-only scope', function () {
    const v = contracts.validateCapabilities(sfGlobal.CAPABILITIES);
    expect(v.ok).toBe(true);
    const s = sfGlobal.createSiliconflowGlobalTtsProvider({
      credentialStore: null, httpClient: null, binding: null, config: sfConfig()
    });
    expect(s.id).toBe('siliconflow-global');
    expect(s.issuer).toBe('siliconflow-global');
    expect(s.apiProduct).toBe('siliconflow-global-audio-speech');
    expect(s.providerKind).toBe('ONLINE_SERVICE');
    expect(s.models.length).toBe(1);
    expect(s.models[0].modelId).toBe(MODEL);
    expect(s.models[0].capabilities.contentTts).toBe(true);
    expect(s.models[0].capabilities.realtimeConversation).toBe(false);
    expect(typeof s.createContentAdapter).toBe('function');
    expect(s.createRealtimeAdapter).toBeUndefined();
  });
});
