'use strict';

// Offline mock tests for the Zhipu BigModel GLM-TTS provider
// (electron/voice/providers/zhipu-glm-tts.js). Every HTTP response is mocked
// in memory; no real endpoint, API key or billing is used.
// Official docs verified 2027-01-02:
//   API reference: https://docs.bigmodel.cn/api-reference/模型-api/文本转语音
//   Model guide:   https://docs.bigmodel.cn/cn/guide/models/sound-and-video/glm-tts
//   Error codes:   https://docs.bigmodel.cn/cn/api/api-code

const credentials = require('../electron/voice/credentials');
const errors = require('../electron/voice/errors');
const contracts = require('../electron/voice/contracts');
const runtime = require('../electron/voice/runtime');
const glm = require('../electron/voice/providers/zhipu-glm-tts');
const fx = require('./helpers/voice-expansion-fixtures');

const MOCK_KEY = 'mock-zhipu-glm-tts-key-0123456789abcdef';
const GLM_MODEL = 'glm-tts';
const GLM_TEXT = '你好，这是 M4 智谱 GLM-TTS 测试。';

async function setup(config, opts) {
  const o = opts || {};
  const backend = credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({ backend: backend });
  if (o.key !== null) await store.setApiKey(glm.PROVIDER_ID, o.key || MOCK_KEY);
  const transport = fx.createMockTransport(o.queue || []);
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId || '', region: config.region };
  const provider = glm.createZhipuGlmTtsProvider({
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

function glmConfig(overrides) {
  return Object.assign({
    region: 'cn',
    workspaceId: '',
    modelId: GLM_MODEL,
    voiceId: 'tongtong',
    format: 'wav',
    sampleRate: 24000,
    speed: 1.0,
    volume: 1.0
  }, overrides || {});
}

function glmReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: glm.PROVIDER_ID,
    modelId: GLM_MODEL,
    voiceId: 'tongtong',
    text: GLM_TEXT,
    format: 'wav',
    sampleRate: 24000
  }, overrides || {});
}

function officialError(status, code, message) {
  return fx.makeJsonResponse(status, { error: { code: String(code), message: message || 'mock vendor error' } });
}

describe('M4 · Zhipu BigModel GLM-TTS (bigmodel / zhipu-bigmodel)', function () {
  it('keeps the official contract: host, bearer auth, glm-tts model, preset voices and wav-only scope', function () {
    expect(glm.PROVIDER_ID).toBe('bigmodel');
    expect(glm.ISSUER).toBe('zhipu-bigmodel');
    expect(glm.API_PRODUCT).toBe('bigmodel-audio-speech');
    expect(glm.AUTH_SCHEME).toBe('bearer');
    expect(glm.KIND_ONLINE).toBe('ONLINE_SERVICE');
    expect(glm.ENDPOINT_URL).toBe('https://open.bigmodel.cn/api/paas/v4/audio/speech');
    expect(glm.SUPPORTED_REGIONS).toEqual(['cn']);
    expect(glm.MODEL_IDS).toEqual([GLM_MODEL]);
    expect(glm.DEFAULT_MODEL_ID).toBe(GLM_MODEL);
    // Official API reference voice enum only; the guide example "female" is not
    // in the enum and is rejected (fail-closed).
    expect(glm.VOICE_IDS).toEqual(['tongtong', 'chuichui', 'xiaochen', 'jam', 'kazi', 'douji', 'luodo']);
    expect(glm.VOICE_IDS).not.toContain('female');
    expect(glm.ENDPOINT_PROFILE).toMatchObject({
      protocol: 'https', transport: 'http', method: 'POST',
      hostByRegion: { cn: 'open.bigmodel.cn' },
      path: '/api/paas/v4/audio/speech',
      regionScoped: true, workspaceScoped: false, confirmed: true
    });
    // Only wav is confirmed for non-streaming audio; pcm container details are
    // not documented and stay disabled.
    expect(glm.SUPPORTED_FORMATS).toEqual(['wav']);
    expect(glm.SUPPORTED_SAMPLE_RATES).toEqual([24000]);
    expect(glm.MAX_TEXT_LENGTH).toBe(1024);
    expect(glm.MIN_SPEED).toBe(0.5);
    expect(glm.MAX_SPEED).toBe(2);
    expect(glm.MIN_VOLUME).toBe(0);
    expect(glm.MAX_VOLUME).toBe(10);
    expect(glm.DEFAULT_CONFIG).toEqual({
      region: 'cn', workspaceId: '', modelId: GLM_MODEL, voiceId: 'tongtong',
      format: 'wav', sampleRate: 24000, speed: 1.0, volume: 1.0
    });
    expect(glm.CONFIG_FIELDS).toEqual(['region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'speed', 'volume']);
    expect(glm.CAPABILITIES.contentTts).toBe(true);
    expect(glm.CAPABILITIES.realtimeConversation).toBe(false);
    expect(glm.CAPABILITIES.voiceClone).toBe(false);
    expect(glm.CAPABILITIES.voiceDesign).toBe(false);
    expect(glm.CAPABILITIES.multiSpeaker).toBe(false);
    expect(glm.CAPABILITIES.ssml).toBe(false);
    expect(glm.CAPABILITIES.streaming).toBe('none');
    expect(glm.CAPABILITIES.timestamps).toBe('none');
    expect(glm.CAPABILITIES.rateControl).toBe(true);
    expect(glm.CAPABILITIES.pitchControl).toBe(false);
    expect(glm.CAPABILITIES.asyncJobs).toBe(false);
    expect(glm.CAPABILITIES.maxCharsPerRequest).toBe(1024);
    expect(glm.CAPABILITIES.formats).toEqual(['wav']);
    expect(glm.CAPABILITIES.sampleRates).toEqual([24000]);
  });

  it('covers only speech generation: capability requirements reject realtime, non-wav formats and timestamps/ssml', function () {
    expect(contracts.checkCapabilityRequirements(glm.CAPABILITIES, {
      workflow: 'contentTts', format: 'wav', sampleRate: 24000
    }).ok).toBe(true);
    expect(contracts.checkCapabilityRequirements(glm.CAPABILITIES, {
      workflow: 'realtimeConversation'
    }).ok).toBe(false);
    expect(contracts.checkCapabilityRequirements(glm.CAPABILITIES, {
      workflow: 'contentTts', format: 'mp3'
    }).ok).toBe(false);
    expect(contracts.checkCapabilityRequirements(glm.CAPABILITIES, {
      workflow: 'contentTts', format: 'pcm'
    }).ok).toBe(false);
    expect(contracts.checkCapabilityRequirements(glm.CAPABILITIES, {
      workflow: 'contentTts', sampleRate: 16000
    }).ok).toBe(false);
    expect(contracts.checkCapabilityRequirements(glm.CAPABILITIES, {
      workflow: 'contentTts', ssml: true
    }).ok).toBe(false);
    expect(contracts.checkCapabilityRequirements(glm.CAPABILITIES, {
      workflow: 'contentTts', streaming: 'http-stream'
    }).ok).toBe(false);
    expect(contracts.checkCapabilityRequirements(glm.CAPABILITIES, {
      workflow: 'contentTts', timestamps: 'word'
    }).ok).toBe(false);
  });

  it('exposes a valid provider and descriptor for integration', function () {
    const provider = glm.createZhipuGlmTtsProvider({});
    expect(glm.ZhipuGlmTtsProvider).toBe(glm.createZhipuGlmTtsProvider);
    expect(provider.contractVersion).toBe(contracts.CONTRACT_VERSION);
    expect(provider.id).toBe('bigmodel');
    expect(provider.kind).toBe('ONLINE_SERVICE');
    expect(provider.providerKind).toBe('ONLINE_SERVICE');
    expect(provider.isLocal).toBe(false);
    expect(provider.authModes).toEqual(['api-key']);
    expect(provider.issuer).toBe('zhipu-bigmodel');
    expect(provider.apiProduct).toBe('bigmodel-audio-speech');
    expect(provider.authScheme).toBe('bearer');
    expect(provider.endpointProfile).toBe(glm.ENDPOINT_PROFILE);
    expect(provider.models.length).toBe(1);
    expect(provider.models[0].modelId).toBe(GLM_MODEL);
    expect(provider.models[0].capabilities).toEqual(Object.assign({}, glm.CAPABILITIES));
    expect(typeof provider.createContentAdapter).toBe('function');

    expect(glm.PROVIDER_DESCRIPTOR).toMatchObject({
      descriptorVersion: contracts.PROVIDER_DESCRIPTOR_VERSION,
      id: 'bigmodel',
      kind: 'ONLINE_SERVICE',
      providerKind: 'ONLINE_SERVICE',
      isLocal: false,
      authModes: ['api-key'],
      workflow: 'contentTts'
    });
    expect(glm.PROVIDER_DESCRIPTOR.capabilities).toEqual([{ id: 'tts:bigmodel.content', mode: 'managed' }]);

    expect(glm.isSecretFieldName('apiKey')).toBe(true);
    expect(glm.isSecretFieldName('api_key')).toBe(true);
    expect(glm.isSecretFieldName('authorization')).toBe(true);
    expect(glm.isSecretFieldName('voiceId')).toBe(false);
    expect(glm.getCredentialBindingMismatch({ workspaceId: '', region: 'cn' }, glmConfig())).toBeNull();
    expect(glm.getCredentialBindingMismatch({ workspaceId: 'other', region: 'cn' }, glmConfig())).toBe('workspace-mismatch');
    expect(glm.getCredentialBindingMismatch({ workspaceId: '', region: 'global' }, glmConfig())).toBe('region-mismatch');
    expect(glm.getCredentialBindingMismatch(null, glmConfig())).toBe('missing-binding');
  });

  it('synthesizes WAV with POST /api/paas/v4/audio/speech, Bearer auth and only documented request fields', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const s = await setup(glmConfig(), {
      queue: [{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]
    });
    const result = await s.adapter.synthesize(glmReq());

    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('bigmodel');
    expect(result.modelId).toBe(GLM_MODEL);
    expect(result.voiceId).toBe('tongtong');
    expect(result.audio.kind).toBe('buffer');
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.sampleRate).toBe(24000);
    expect(result.audio.channels).toBe(1);
    expect(result.audio.buffer.equals(wav)).toBe(true);
    expect(result.providerMeta.contentStreaming).toBe(false);
    expect(result.providerMeta.transport).toBe('http-whole-response');
    expect(result.providerMeta.streamRequested).toBe(false);
    expect(result.providerMeta.responseFormat).toBe('wav');
    expect(result.providerMeta.watermarkDefaultEnabled).toBe(true);
    expect(result.providerMeta.requestedFormat).toBe('wav');
    // Secrets never appear in returned results.
    expect(JSON.stringify(result)).not.toContain(MOCK_KEY);

    expect(s.transport.calls.request.length).toBe(1);
    const call = s.transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://open.bigmodel.cn/api/paas/v4/audio/speech');
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(call.headers['Content-Type']).toBe('application/json');
    expect(call.headers.Accept).toBe('audio/wav');
    expect(call.retries).toBe(0);
    expect(call.blockPrivateAddresses).toBe(true);
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body).toEqual({
      model: GLM_MODEL,
      input: GLM_TEXT,
      voice: 'tongtong',
      response_format: 'wav',
      speed: 1.0,
      volume: 1.0,
      stream: false
    });
    // Undocumented / stream-only / unconfirmed fields must not be sent.
    expect(body.sample_rate).toBeUndefined();
    expect(body.encode_format).toBeUndefined();
    expect(body.watermark_enabled).toBeUndefined();
    expect(body.pitch).toBeUndefined();
    expect(body.language).toBeUndefined();
    expect(body.instruction).toBeUndefined();
    expect(body.reference_audio).toBeUndefined();
  });

  it('maps request rate/volume/voice to official speed/volume/voice fields', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 2400 });
    const s = await setup(glmConfig({ speed: 1.1, volume: 1.5 }), {
      queue: [{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]
    });
    const result = await s.adapter.synthesize(glmReq({ voiceId: 'xiaochen', rate: 1.6, volume: 2.5 }));
    expect(result.voiceId).toBe('xiaochen');
    const body = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    expect(body).toEqual({
      model: GLM_MODEL,
      input: GLM_TEXT,
      voice: 'xiaochen',
      response_format: 'wav',
      speed: 1.6,
      volume: 2.5,
      stream: false
    });

    // Config defaults apply when the request omits rate/volume.
    const s2 = await setup(glmConfig({ speed: 0.8, volume: 3 }), {
      queue: [{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]
    });
    await s2.adapter.synthesize(glmReq());
    const body2 = JSON.parse(s2.transport.calls.request[0].body.toString('utf8'));
    expect(body2.speed).toBe(0.8);
    expect(body2.volume).toBe(3);
  });

  it('accepts all seven official voices and rejects every unofficial voice name', async function () {
    for (const voiceId of glm.VOICE_IDS) {
      expect(glm.validateZhipuGlmConfig(glmConfig({ voiceId: voiceId })).ok).toBe(true);
    }
    for (const voiceId of ['female', 'male', 'alloy', 'zh_female_tongtong', 'tongtong_2', '']) {
      expect(glm.validateZhipuGlmConfig(glmConfig({ voiceId: voiceId })).ok).toBe(false);
    }
  });

  it('validates config strictly: defaults, bounds, unconfirmed formats and unofficial fields', function () {
    expect(glm.validateZhipuGlmConfig(null).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig([]).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({}).value).toEqual({
      region: 'cn', workspaceId: '', modelId: GLM_MODEL, voiceId: 'tongtong',
      format: 'wav', sampleRate: 24000, speed: 1.0, volume: 1.0
    });
    expect(glm.validateZhipuGlmConfig({ workspaceId: '  ' }).value.workspaceId).toBe('');

    expect(glm.validateZhipuGlmConfig({ region: 'global' }).errors.map(function (e) { return e.field; }))
      .toContain('region');
    expect(glm.validateZhipuGlmConfig({ workspaceId: 42 }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ modelId: 'glm-tts-clone' }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ modelId: 'glm-asr-2512' }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ voiceId: 'female' }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ voiceId: 'test' }).ok).toBe(false);

    expect(glm.validateZhipuGlmConfig({ format: 'pcm' }).ok).toBe(false);
    const pcmErrors = glm.validateZhipuGlmConfig({ format: 'pcm' }).errors;
    expect(pcmErrors.some(function (e) { return e.field === 'format' && /unconfirmed/.test(e.message); })).toBe(true);
    expect(glm.validateZhipuGlmConfig({ format: 'mp3' }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ format: 'opus' }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ format: 'aac' }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ format: 123 }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ format: 'WAV' }).ok).toBe(true);

    expect(glm.validateZhipuGlmConfig({ sampleRate: 16000 }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ sampleRate: 44100 }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ sampleRate: 24000 }).ok).toBe(true);

    expect(glm.validateZhipuGlmConfig({ speed: 0.49 }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ speed: 2.01 }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ speed: '1' }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ speed: 0.5 }).ok).toBe(true);
    expect(glm.validateZhipuGlmConfig({ speed: 2 }).ok).toBe(true);

    expect(glm.validateZhipuGlmConfig({ volume: 0 }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ volume: -1 }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ volume: 10.01 }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ volume: '1' }).ok).toBe(false);
    expect(glm.validateZhipuGlmConfig({ volume: 0.1 }).ok).toBe(true);
    expect(glm.validateZhipuGlmConfig({ volume: 10 }).ok).toBe(true);

    // Unofficial / streaming / watermark fields are not configuration surface.
    for (const field of ['stream', 'encode_format', 'watermark_enabled', 'sample_rate', 'response_format', 'pitch', 'language']) {
      const res = glm.validateZhipuGlmConfig(Object.assign({}, glmConfig(), { [field]: 1 }));
      expect(res.ok).toBe(false);
      expect(res.errors.some(function (e) { return e.field === field; })).toBe(true);
    }

    const secretRes = glm.validateZhipuGlmConfig({ apiKey: 'x' });
    expect(secretRes.ok).toBe(false);
    expect(secretRes.errors.some(function (e) { return /credentials must not be stored/.test(e.message); })).toBe(true);
    expect(glm.validateZhipuGlmConfig({ authorization: 'Bearer x' }).ok).toBe(false);

    expect(glm.assertZhipuGlmConfig(glmConfig())).toEqual({
      region: 'cn', workspaceId: '', modelId: GLM_MODEL, voiceId: 'tongtong',
      format: 'wav', sampleRate: 24000, speed: 1.0, volume: 1.0
    });
    let thrown = null;
    try { glm.assertZhipuGlmConfig({ format: 'pcm' }); } catch (e) { thrown = e; }
    expect(thrown && thrown.code).toBe('invalid_request');
    expect(thrown && thrown.providerCode).toBe('invalid-config');
    expect(thrown && Array.isArray(thrown.errors)).toBe(true);
  });

  it('rejects invalid requests and unsupported parameters without network access', async function () {
    const empty = await setup(glmConfig(), { queue: [] });
    const rejections = [
      [glmReq({ pitch: 2 }), 'unsupported_capability', 'parameter-unsupported'],
      [glmReq({ ssml: true }), 'unsupported_capability', 'ssml-unsupported'],
      [glmReq({ timestamps: 'word' }), 'unsupported_capability', 'timestamps-unsupported'],
      [glmReq({ style: { tone: 'happy' } }), 'unsupported_capability', 'style-unsupported'],
      [glmReq({ instruction: '用开心的语气' }), 'unsupported_capability', 'instruction-unsupported'],
      [glmReq({ language: 'zh' }), 'unsupported_capability', 'language-unsupported'],
      [glmReq({ modelId: 'glm-tts-clone' }), 'unsupported_capability', 'unsupported-model'],
      [glmReq({ voiceId: 'female' }), 'invalid_request', 'invalid-config'],
      [glmReq({ voiceId: 'not-a-voice' }), 'invalid_request', 'invalid-config'],
      [glmReq({ format: 'pcm' }), 'invalid_request', 'invalid-config'],
      [glmReq({ format: 'mp3' }), 'invalid_request', 'invalid-config'],
      [glmReq({ sampleRate: 16000 }), 'invalid_request', 'invalid-config'],
      [glmReq({ rate: 2.5 }), 'invalid_request', 'invalid-config'],
      [glmReq({ rate: 0.4 }), 'invalid_request', 'invalid-config'],
      [glmReq({ volume: 0 }), 'invalid_request', 'invalid-config'],
      [glmReq({ volume: 10.5 }), 'invalid_request', 'invalid-config'],
      [glmReq({ providerId: 'zhipu' }), 'invalid_request', null],
      [glmReq({ text: 'x'.repeat(1025) }), 'invalid_request', 'text-too-long'],
      [glmReq({ text: '😀'.repeat(1025) }), 'invalid_request', 'text-too-long'],
      [Object.assign(glmReq(), { sample_rate: 24000 }), 'invalid_request', null],
      [Object.assign(glmReq(), { workflow: 'realtimeConversation' }), 'invalid_request', null]
    ];
    for (const [req, code, providerCode] of rejections) {
      const err = await capture(empty.adapter.synthesize(req));
      expect(err.name).toBe('VoiceError');
      expect(err.code).toBe(code);
      if (providerCode) expect(err.providerCode).toBe(providerCode);
    }
    expect(empty.transport.calls.request.length).toBe(0);
  });

  it('enforces the 1024 character input limit by code point (official maxLength 1024)', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 800 });
    const s = await setup(glmConfig(), {
      queue: [
        { response: fx.makeRawResponse(200, wav, 'audio/wav') },
        { response: fx.makeRawResponse(200, wav, 'audio/wav') }
      ]
    });
    const exact = await s.adapter.synthesize(glmReq({ text: 'a'.repeat(1024) }));
    expect(exact.status).toBe('complete');
    // 1024 code points (2048 UTF-16 units) must still be accepted.
    const emoji = await s.adapter.synthesize(glmReq({ text: '😀'.repeat(1024) }));
    expect(emoji.status).toBe('complete');
    const body = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    expect(body.input.length).toBe(1024);
  });

  it('maps official business error codes from the { error: { code, message } } envelope', async function () {
    const cases = [
      [401, '1000', 'auth_failed', 'authentication failed'],
      [401, '1001', 'auth_failed', 'missing Authentication header'],
      [401, '1003', 'auth_failed', 'token expired'],
      [401, '1005', 'auth_failed', 'two-factor required'],
      [403, '1220', 'auth_failed', 'no permission for API'],
      [429, '1113', 'billing_required', 'account balance insufficient'],
      [500, '1200', 'server_error', 'API call failed'],
      [400, '1210', 'invalid_request', 'invalid parameters'],
      [400, '1211', 'invalid_request', 'model not found'],
      [400, '1212', 'invalid_request', 'method not supported'],
      [400, '1213', 'invalid_request', 'missing field'],
      [400, '1214', 'invalid_request', '音色id不存在'],
      [400, '1215', 'invalid_request', 'conflicting fields'],
      [400, '1221', 'invalid_request', 'API offline'],
      [400, '1222', 'invalid_request', 'API not found'],
      [500, '1230', 'server_error', 'API flow error'],
      [500, '1234', 'server_error', 'network error'],
      [400, '1261', 'invalid_request', 'prompt too long'],
      [400, '1301', 'content_policy', 'sensitive content'],
      [429, '1302', 'rate_limited', 'rate limited'],
      [429, '1305', 'rate_limited', 'model overloaded'],
      [429, '1308', 'quota_exhausted', 'usage cap reached'],
      [429, '1309', 'quota_exhausted', 'coding plan expired'],
      [429, '1310', 'quota_exhausted', 'weekly cap reached'],
      [429, '1311', 'quota_exhausted', 'plan excludes model'],
      [429, '1313', 'rate_limited', 'fair use throttled'],
      [429, '1314', 'quota_exhausted', 'enterprise plan invalid'],
      [429, '1315', 'auth_failed', 'api key limited to coding plan'],
      [429, '1316', 'quota_exhausted', '5 hour cap reached'],
      [429, '1317', 'quota_exhausted', '7 day cap reached'],
      [429, '1318', 'quota_exhausted', 'subaccount cap reached'],
      [429, '1319', 'quota_exhausted', 'subaccount day cap reached'],
      [429, '1320', 'quota_exhausted', 'enterprise cap reached'],
      [429, '1321', 'quota_exhausted', 'enterprise day cap reached']
    ];
    for (const [status, code, expectedCode, message] of cases) {
      const s = await setup(glmConfig(), {
        queue: [{ response: officialError(status, code, message) }]
      });
      const err = await capture(s.adapter.synthesize(glmReq()));
      expect(err.name).toBe('VoiceError');
      expect(err.code).toBe(expectedCode);
      expect(err.providerCode).toBe(code);
      expect(err.providerStatus).toBe(status);
      expect(err.providerId).toBe('bigmodel');
      expect(String(err.message)).toContain(message);
    }
    // All business codes in the official error table are mapped explicitly.
    for (const code of ['1000', '1001', '1003', '1005', '1113', '1200', '1210', '1211', '1212', '1213',
      '1214', '1215', '1220', '1221', '1222', '1230', '1234', '1261', '1301', '1302', '1305', '1308',
      '1309', '1310', '1311', '1313', '1314', '1315', '1316', '1317', '1318', '1319', '1320', '1321']) {
      expect(Object.prototype.hasOwnProperty.call(glm.VENDOR_ERROR_MAP, code)).toBe(true);
    }
  });

  it('falls back to HTTP status mapping, redacts the API key and treats 504 as timeout', async function () {
    const cases = [
      [400, {}, 'invalid_request'],
      [401, {}, 'auth_failed'],
      [403, {}, 'auth_failed'],
      [404, {}, 'invalid_request'],
      [429, {}, 'rate_limited'],
      [500, {}, 'server_error'],
      [503, {}, 'server_error'],
      [504, {}, 'timeout']
    ];
    for (const [status, bodyObj, expectedCode] of cases) {
      const s = await setup(glmConfig(), { queue: [{ response: fx.makeJsonResponse(status, bodyObj) }] });
      const err = await capture(s.adapter.synthesize(glmReq()));
      expect(err.code).toBe(expectedCode);
      expect(err.providerStatus).toBe(status);
      const serialized = JSON.stringify(errors.toVoiceErrorJSON(err));
      expect(serialized).not.toContain(MOCK_KEY);
      expect(String(err.message)).not.toContain(MOCK_KEY);
    }

    const leaky = await setup(glmConfig(), {
      queue: [{ response: officialError(400, '1214', 'invalid key ' + MOCK_KEY + ' rejected') }]
    });
    const redacted = await capture(leaky.adapter.synthesize(glmReq()));
    expect(redacted.code).toBe('invalid_request');
    expect(redacted.providerCode).toBe('1214');
    expect(String(redacted.message)).not.toContain(MOCK_KEY);
    expect(String(redacted.message)).toContain('[REDACTED]');
    expect(JSON.stringify(errors.toVoiceErrorJSON(redacted))).not.toContain(MOCK_KEY);

    // Non-JSON error body still maps via HTTP status without crashing.
    const htmlBody = await setup(glmConfig(), {
      queue: [{ response: fx.makeRawResponse(502, Buffer.from('<html>bad gateway</html>'), 'text/html') }]
    });
    const htmlErr = await capture(htmlBody.adapter.synthesize(glmReq()));
    expect(htmlErr.code).toBe('server_error');
    expect(htmlErr.providerStatus).toBe(502);
  });

  it('never treats a 2xx JSON body as audio: official error envelope or protocol error', async function () {
    const envelope = await setup(glmConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, { error: { code: '1301', message: 'sensitive content' } }) }]
    });
    const e1 = await capture(envelope.adapter.synthesize(glmReq()));
    expect(e1.code).toBe('content_policy');
    expect(e1.providerCode).toBe('1301');
    expect(e1.providerStatus).toBe(200);

    const emptyJson = await setup(glmConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, {}) }]
    });
    const e2 = await capture(emptyJson.adapter.synthesize(glmReq()));
    expect(e2.code).toBe('protocol_error');
    expect(e2.providerStatus).toBe(200);
  });

  it('rejects unrecognized, format-mismatched, empty and truncated audio responses', async function () {
    const textResp = await setup(glmConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.from('not-audio'), 'audio/wav') }]
    });
    const e1 = await capture(textResp.adapter.synthesize(glmReq()));
    expect(e1.code).toBe('partial_audio_failed');
    expect(e1.providerCode).toBe('invalid-audio-content');
    expect(e1.originalCode).toBe('protocol_error');
    expect(e1.retryable).toBe(false);

    const mp3Resp = await setup(glmConfig(), {
      queue: [{ response: fx.makeRawResponse(200, fx.makeMp3(6), 'audio/wav') }]
    });
    const e2 = await capture(mp3Resp.adapter.synthesize(glmReq()));
    expect(e2.code).toBe('partial_audio_failed');
    expect(e2.providerCode).toBe('audio-format-mismatch');
    expect(e2.originalCode).toBe('protocol_error');

    const emptyResp = await setup(glmConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.alloc(0), 'audio/wav') }]
    });
    const e3 = await capture(emptyResp.adapter.synthesize(glmReq()));
    expect(e3.code).toBe('protocol_error');
    expect(e3.providerCode).toBe('invalid-audio-result');

    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 2400 });
    const truncatedResp = await setup(glmConfig(), {
      queue: [{
        response: {
          statusCode: 200,
          headers: { 'content-type': 'audio/wav', 'content-length': String(wav.length + 64) },
          body: wav,
          url: 'https://mock.invalid/',
          attempts: 1
        }
      }]
    });
    const e4 = await capture(truncatedResp.adapter.synthesize(glmReq()));
    expect(e4.code).toBe('partial_audio_failed');
    expect(e4.providerCode).toBe('response-truncated');
    expect(e4.originalCode).toBe('network_error');
    expect(e4.retryable).toBe(false);

    // A matching Content-Length succeeds.
    const okResp = await setup(glmConfig(), {
      queue: [{
        response: {
          statusCode: 200,
          headers: { 'content-type': 'audio/wav', 'content-length': String(wav.length) },
          body: wav,
          url: 'https://mock.invalid/',
          attempts: 1
        }
      }]
    });
    const ok = await okResp.adapter.synthesize(glmReq());
    expect(ok.status).toBe('complete');
    expect(ok.audio.buffer.equals(wav)).toBe(true);
  });

  it('handles timeout, pre-aborted and in-flight cancellation, missing credentials and binding mismatch', async function () {
    const slow = await setup(glmConfig(), { queue: [{ hang: true }], timeoutMs: 30 });
    const eTimeout = await capture(slow.adapter.synthesize(glmReq(), { timeoutMs: 30 }));
    expect(eTimeout.code).toBe('timeout');
    expect(eTimeout.providerId).toBe('bigmodel');
    expect(slow.transport.calls.request.length).toBe(1);

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(glmConfig(), { queue: [] });
    const eCancel = await capture(cancelled.adapter.synthesize(glmReq(), { signal: ctrl.signal }));
    expect(eCancel.code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);

    const inflight = await setup(glmConfig(), { queue: [{ hang: true }], timeoutMs: 5000 });
    const ctrl2 = new AbortController();
    const pending = capture(inflight.adapter.synthesize(glmReq(), { signal: ctrl2.signal, timeoutMs: 5000 }));
    setTimeout(function () { ctrl2.abort(); }, 10);
    const eInflight = await pending;
    expect(eInflight.code).toBe('cancelled');
    expect(inflight.transport.calls.request.length).toBe(1);

    const noKey = await setup(glmConfig(), { key: null, queue: [] });
    const eKey = await capture(noKey.adapter.synthesize(glmReq()));
    expect(eKey.code).toBe('auth_required');
    expect(eKey.providerCode).toBe('api-key-missing');
    expect(noKey.transport.calls.request.length).toBe(0);

    const noStore = await setup(glmConfig(), { noStore: true, queue: [] });
    const eStore = await capture(noStore.adapter.synthesize(glmReq()));
    expect(eStore.code).toBe('auth_required');
    expect(eStore.providerCode).toBe('credential-store-missing');
    expect(noStore.transport.calls.request.length).toBe(0);

    const wrongBinding = await setup(glmConfig(), {
      queue: [], binding: { workspaceId: '', region: 'global' }
    });
    const eBind = await capture(wrongBinding.adapter.synthesize(glmReq()));
    expect(eBind.code).toBe('auth_failed');
    expect(eBind.providerCode).toBe('credential-binding-mismatch');
    expect(wrongBinding.transport.calls.request.length).toBe(0);
  });

  it('classifies transport failures and retryability consistently with the voice error contract', async function () {
    const netErr = new Error('socket hang up');
    netErr.code = 'ECONNRESET';
    const s = await setup(glmConfig(), { queue: [{ requestError: netErr }] });
    const eNet = await capture(s.adapter.synthesize(glmReq()));
    expect(eNet.code).toBe('network_error');
    expect(eNet.retryable).toBe(true);
    expect(eNet.providerId).toBe('bigmodel');

    const rate = await setup(glmConfig(), { queue: [{ response: officialError(429, '1302', 'rate limited') }] });
    const eRate = await capture(rate.adapter.synthesize(glmReq()));
    expect(eRate.code).toBe('rate_limited');
    expect(runtime.decideRetry({ error: eRate, attempt: 1, maxAttempts: 3 }).retry).toBe(true);

    const policy = await setup(glmConfig(), { queue: [{ response: officialError(400, '1301', 'sensitive') }] });
    const ePolicy = await capture(policy.adapter.synthesize(glmReq()));
    expect(ePolicy.code).toBe('content_policy');
    expect(ePolicy.retryable).toBe(false);
    expect(runtime.decideRetry({ error: ePolicy, attempt: 1, maxAttempts: 3 }).retry).toBe(false);

    const partial = await setup(glmConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.from('not-audio'), 'audio/wav') }]
    });
    const ePartial = await capture(partial.adapter.synthesize(glmReq()));
    expect(ePartial.code).toBe('partial_audio_failed');
    expect(runtime.decideRetry({ error: ePartial, attempt: 1, maxAttempts: 3, hasAudio: true }).retry).toBe(false);
  });

  it('supports adapter-level overrides for credentials, transport, config and timeout', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 1200 });
    const backend = credentials.createMemoryBackend();
    const storeA = credentials.createVoiceCredentialStore({ backend: backend });
    const storeB = credentials.createVoiceCredentialStore({ backend: credentials.createMemoryBackend() });
    await storeA.setApiKey('bigmodel', 'adapter-level-key-a');
    await storeB.setApiKey('bigmodel', 'adapter-level-key-b');
    const transport = fx.createMockTransport([{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]);
    const provider = glm.createZhipuGlmTtsProvider({
      credentialStore: storeA,
      httpClient: fx.createMockTransport([]),
      config: glmConfig()
    });
    const adapter = provider.createContentAdapter({
      credentialStore: storeB,
      httpClient: transport,
      config: { voiceId: 'douji' },
      timeoutMs: 4000
    });
    const result = await adapter.synthesize(glmReq({ voiceId: 'douji' }));
    expect(result.status).toBe('complete');
    expect(transport.calls.request.length).toBe(1);
    const call = transport.calls.request[0];
    expect(call.headers.Authorization).toBe('Bearer adapter-level-key-b');
    expect(call.timeoutMs).toBe(4000);
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body.voice).toBe('douji');
  });
});
