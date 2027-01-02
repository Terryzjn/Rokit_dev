'use strict';

// Phase 3 MiniMax Speech provider tests — ALL network responses are mocked.
// No real Aliyun endpoint, API key or billing is used.

const http = require('http');
const minimax = require('../electron/voice/providers/minimax-speech');
const qwen = require('../electron/voice/providers/qwen-tts');
const { createDefaultVoiceCatalog } = require('../electron/voice/catalog');
const { createOnlineVoiceCatalog } = require('../electron/voice/online-catalog');
const credentials = require('../electron/voice/credentials');
const errors = require('../electron/voice/errors');
const { createHttpClient, createSseParser } = require('../electron/voice/http-client');
const fx = require('./helpers/voice-phase3-fixtures');

const MOCK_KEY = 'mock-minimax-key-0123456789abcdef';

async function setup(opts) {
  const o = opts || {};
  const backend = credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({ backend: backend });
  if (o.key !== null && o.setMinimaxKey !== false) {
    await store.setApiKey(minimax.PROVIDER_ID, o.key || MOCK_KEY);
  }
  const transport = fx.createMinimaxMockTransport(o.queue || []);
  const config = fx.makeMinimaxBaseConfig(o.config);
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId, region: config.region };
  const provider = minimax.createMinimaxSpeechProvider({
    credentialStore: o.noStore ? null : store,
    httpClient: transport,
    binding: binding,
    config: config,
    timeoutMs: o.timeoutMs
  });
  const adapter = provider.createContentAdapter(o.adapterOptions || {});
  return {
    provider: provider, adapter: adapter, transport: transport, store: store,
    backend: backend, config: config
  };
}

function makeReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: minimax.PROVIDER_ID,
    modelId: minimax.DEFAULT_MODEL_ID,
    voiceId: 'male-qn-qingse',
    text: '你好，这是 Phase 3 的测试。',
    format: 'mp3',
    sampleRate: 32000,
    rate: 1,
    pitch: 0,
    volume: 1
  }, overrides || {});
}

async function capture(p) {
  try { await p; } catch (e) { return e; }
  throw new Error('expected promise rejection');
}

async function waitFor(fn, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < (timeoutMs || 1000)) {
    if (fn()) return true;
    await new Promise(function (r) { setTimeout(r, 5); });
  }
  return false;
}

describe('Phase 3 MiniMax Speech · provider and catalog registration', function () {
  it('creates an ONLINE_SERVICE provider with 4 models and no realtime/clone support', function () {
    const provider = minimax.createMinimaxSpeechProvider();
    expect(provider.id).toBe('aliyun-minimax');
    expect(provider.kind).toBe('ONLINE_SERVICE');
    expect(provider.providerKind).toBe('ONLINE_SERVICE');
    expect(provider.isLocal).toBe(false);
    expect(provider.authModes).toEqual(['api-key']);
    expect(provider.models.map(function (m) { return m.modelId; })).toEqual([
      'MiniMax/speech-2.8-hd', 'MiniMax/speech-02-hd',
      'MiniMax/speech-2.8-turbo', 'MiniMax/speech-02-turbo'
    ]);
    expect(provider.createRealtimeAdapter).toBeUndefined();
    expect(provider.capabilities).toMatchObject({
      contentTts: true,
      realtimeConversation: false,
      streaming: 'sse',
      timestamps: 'none',
      ssml: false,
      voiceClone: false,
      voiceDesign: false,
      multiSpeaker: false,
      maxCharsPerRequest: 10000,
      cancel: true,
      languageHints: true
    });
    expect(provider.capabilities.formats).toEqual(['mp3', 'wav', 'flac']);
    expect(provider.capabilities.sampleRates).toEqual([8000, 16000, 22050, 24000, 32000, 44100]);
    expect(JSON.stringify(provider)).not.toMatch(/apiKey|secret/i);
  });

  it('registers 14 safe system voices for all 4 models without disturbing Qwen', function () {
    const local = createDefaultVoiceCatalog();
    expect(local.listProviders().map(function (p) { return p.id; })).toEqual(['local-xtts']);

    const online = createOnlineVoiceCatalog();
    expect(online.listProviders().map(function (p) { return p.id; }).sort())
      .toEqual([
        'aliyun-cosyvoice', 'aliyun-minimax', 'aliyun-qwen', 'bigmodel', 'deepseek',
        'google-gemini', 'local-xtts', 'minimax-native', 'minimax-native-cn',
        'minimax-native-cn-ws', 'minimax-native-ws', 'openai-gpt', 'siliconflow',
        'siliconflow-global', 'tencent-tokenhub', 'volc-doubao'
      ]);
    expect(online.getProvider(minimax.PROVIDER_ID).kind).toBe('ONLINE_SERVICE');
    expect(online.getProvider(qwen.PROVIDER_ID)).toBeTruthy();

    expect(minimax.VOICE_IDS.length).toBe(14);
    const all = online.listVoices({ providerId: minimax.PROVIDER_ID });
    expect(all.length).toBe(14);
    for (const v of all) {
      expect(v.source).toBe('system');
      expect(v.modelId).toBe('MiniMax/speech-2.8-hd');
      expect(v.externalVoiceId).toBe(v.voiceId);
      expect(v.meta).toMatchObject({ vendor: 'aliyun-minimax', regionScoped: true, regions: 'cn-beijing' });
    }
    for (const modelId of minimax.MODEL_IDS) {
      const list = online.listVoices({ providerId: minimax.PROVIDER_ID, modelId: modelId });
      expect(list.length, modelId).toBe(14);
      const resolved = online.resolveConfig({
        providerId: minimax.PROVIDER_ID, modelId: modelId, voiceId: 'male-qn-qingse'
      });
      expect(resolved.provider.kind).toBe('ONLINE_SERVICE');
      expect(resolved.capabilities.streaming).toBe('sse');
      expect(resolved.capabilities.formats).toEqual(['mp3', 'wav', 'flac']);
    }

    expect(function () {
      online.resolveConfig({ providerId: minimax.PROVIDER_ID, modelId: 'MiniMax/unknown', voiceId: 'male-qn-qingse' });
    }).toThrow(expect.objectContaining({ code: 'invalid_request' }));
    expect(function () {
      online.resolveConfig({ providerId: minimax.PROVIDER_ID, modelId: minimax.MODEL_IDS[0], voiceId: 'male-qn-qingse (eng)' });
    }).toThrow();
    expect(function () {
      online.resolveConfig({ providerId: minimax.PROVIDER_ID, modelId: minimax.MODEL_IDS[0], voiceId: 'not-a-voice' });
    }).toThrow(expect.objectContaining({ code: 'invalid_request' }));

    // Qwen registrations remain intact and carry region scope metadata.
    const qwenVoices = online.listVoices({ providerId: qwen.PROVIDER_ID });
    expect(qwenVoices.length).toBe(8);
    const yuxiaoyun = qwenVoices.filter(function (v) { return v.voiceId === 'yuxiaoyun_v3.1'; })[0];
    const longanhuan = qwenVoices.filter(function (v) { return v.voiceId === 'longanhuan_v3.1'; })[0];
    expect(yuxiaoyun.meta.regions).toBe('cn-beijing,eu-central-1');
    expect(longanhuan.meta.regions).toBe('cn-beijing,ap-southeast-1,eu-central-1');
  });
});

describe('Phase 3 MiniMax Speech · endpoint and configuration validation', function () {
  it('builds default and workspace endpoints and rejects invalid region/workspace', function () {
    expect(minimax.buildEndpoint({})).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
    );
    expect(minimax.buildEndpoint({ region: 'cn-beijing', workspaceId: '' })).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
    );
    expect(minimax.buildEndpoint({ region: 'cn-beijing', workspaceId: 'ws-abc' })).toBe(
      'https://ws-abc.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
    );
    expect(minimax.buildEndpoint({ region: 'cn-beijing', workspaceId: '  ws-abc  ' })).toBe(
      'https://ws-abc.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
    );
    for (const region of ['ap-southeast-1', 'eu-central-1', 'us-east-1', '', null]) {
      expect(function () { minimax.buildEndpoint({ region: region, workspaceId: 'ws-abc' }); })
        .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'invalid-region' }));
    }
    for (const bad of ['ws.abc', 'ws/abc', '-ws', 'ws-', 'a'.repeat(65), 'ws abc']) {
      expect(function () { minimax.buildEndpoint({ region: 'cn-beijing', workspaceId: bad }); })
        .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'invalid-workspace-id' }));
    }
    expect(function () { minimax.buildEndpoint({ region: 'cn-beijing', workspaceId: 123 }); })
      .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'invalid-workspace-id' }));
  });

  it('validates defaults and supported parameter combinations/limits', function () {
    const base = minimax.validateMinimaxConfig({});
    expect(base.ok).toBe(true);
    expect(base.value).toEqual({
      region: 'cn-beijing', workspaceId: '', modelId: 'MiniMax/speech-2.8-hd',
      voiceId: 'male-qn-qingse', format: 'mp3', sampleRate: 32000, channel: 1,
      speed: 1, vol: 1, pitch: 0, streaming: false, outputFormat: 'hex'
    });

    const full = minimax.validateMinimaxConfig({
      region: 'cn-beijing', workspaceId: 'ws-abc',
      modelId: 'MiniMax/speech-02-hd', voiceId: 'English_Graceful_Lady',
      format: 'mp3', sampleRate: 44100, bitRate: 128000, channel: 2,
      speed: 2.0, vol: 10, pitch: -12, emotion: 'whisper',
      textNormalization: true, latexRead: false,
      languageBoost: 'Chinese,Yue', pronunciationTone: [' 你好 '],
      streaming: true, outputFormat: 'hex',
      excludeAggregatedAudio: true, forceCbr: true
    });
    expect(full.ok).toBe(true);
    expect(full.value).toMatchObject({
      sampleRate: 44100, bitRate: 128000, channel: 2, speed: 2.0, vol: 10, pitch: -12,
      emotion: 'whisper', textNormalization: true, latexRead: false,
      languageBoost: 'Chinese,Yue', pronunciationTone: ['你好'],
      streaming: true, outputFormat: 'hex', excludeAggregatedAudio: true, forceCbr: true
    });

    const whisper02Turbo = minimax.validateMinimaxConfig({
      modelId: 'MiniMax/speech-02-turbo', emotion: 'whisper'
    });
    expect(whisper02Turbo.ok).toBe(true);
    expect(whisper02Turbo.value.emotion).toBe('whisper');

    const bad = [
      [{ format: 'pcm' }, 'format'],
      [{ sampleRate: 48000 }, 'sampleRate'],
      [{ sampleRate: 32000.5 }, 'sampleRate'],
      [{ format: 'wav', bitRate: 128000 }, 'bitRate'],
      [{ format: 'flac', bitRate: 128000 }, 'bitRate'],
      [{ format: 'mp3', bitRate: 48000 }, 'bitRate'],
      [{ channel: 3 }, 'channel'],
      [{ channel: 0 }, 'channel'],
      [{ speed: 0.4 }, 'speed'],
      [{ speed: 2.1 }, 'speed'],
      [{ vol: 0 }, 'vol'],
      [{ vol: 10.1 }, 'vol'],
      [{ pitch: 1.5 }, 'pitch'],
      [{ pitch: -13 }, 'pitch'],
      [{ pitch: 12.1 }, 'pitch'],
      [{ emotion: 'neutral' }, 'emotion'],
      [{ modelId: 'MiniMax/speech-2.8-hd', emotion: 'whisper' }, 'emotion'],
      [{ modelId: 'MiniMax/speech-2.8-turbo', emotion: 'whisper' }, 'emotion'],
      [{ languageBoost: 'Klingon' }, 'languageBoost'],
      [{ pronunciationTone: [] }, 'pronunciationTone'],
      [{ pronunciationTone: [1] }, 'pronunciationTone'],
      [{ pronunciationTone: [''] }, 'pronunciationTone'],
      [{ pronunciationTone: new Array(51).fill('tone') }, 'pronunciationTone'],
      [{ textNormalization: 'yes' }, 'textNormalization'],
      [{ latexRead: 1 }, 'latexRead'],
      [{ streaming: 'yes' }, 'streaming'],
      [{ streaming: false, excludeAggregatedAudio: true }, 'excludeAggregatedAudio'],
      [{ streaming: false, forceCbr: true }, 'forceCbr'],
      [{ streaming: true, format: 'wav', forceCbr: true }, 'forceCbr'],
      [{ streaming: true, outputFormat: 'url' }, 'outputFormat'],
      [{ outputFormat: 'mp3' }, 'outputFormat'],
      [{ region: 'ap-southeast-1' }, 'region'],
      [{ modelId: 'MiniMax/unknown' }, 'modelId'],
      [{ voiceId: 'not-registered' }, 'voiceId'],
      [{ voiceId: 'bad voice!' }, 'voiceId'],
      [{ workspaceId: 'ws.abc' }, 'workspaceId']
    ];
    for (const [input, field] of bad) {
      const r = minimax.validateMinimaxConfig(input);
      expect(r.ok, field + ' should fail: ' + JSON.stringify(input)).toBe(false);
      expect(r.errors.some(function (e) { return e.field === field; }), field + ' error field').toBe(true);
    }
  });

  it('hard-rejects secret fields and Qwen/unknown fields in ordinary config', function () {
    for (const key of ['apiKey', 'api_key', 'secret', 'token', 'accessToken', 'authorization', 'password', 'key', 'dashscopeApiKey']) {
      const r = minimax.validateMinimaxConfig({ [key]: 'SHOULD-NOT-BE-ACCEPTED' });
      expect(r.ok).toBe(false);
      expect(r.errors.some(function (e) {
        return e.field === key && /credentials must not be stored/.test(e.message);
      })).toBe(true);
      expect(JSON.stringify(r)).not.toContain('SHOULD-NOT-BE-ACCEPTED');
    }
    for (const key of ['rate', 'volume', 'instruction', 'seed', 'languageHints', 'customFlag']) {
      const r = minimax.validateMinimaxConfig({ [key]: key === 'instruction' ? 'speak' : 1 });
      expect(r.ok, key + ' should be rejected').toBe(false);
      expect(r.errors.some(function (e) { return e.field === key; })).toBe(true);
    }
    expect(function () { minimax.assertMinimaxConfig({ format: 'pcm' }); })
      .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'invalid-config' }));
  });

  it('detects credential binding mismatches and whisper/model-voice restrictions', function () {
    const cfg = { workspaceId: 'ws-a', region: 'cn-beijing' };
    expect(minimax.getCredentialBindingMismatch(null, cfg)).toBe('missing-binding');
    expect(minimax.getCredentialBindingMismatch({ workspaceId: 'ws-b', region: 'cn-beijing' }, cfg)).toBe('workspace-mismatch');
    expect(minimax.getCredentialBindingMismatch({ workspaceId: 'ws-a', region: 'ap-southeast-1' }, cfg)).toBe('region-mismatch');
    expect(minimax.getCredentialBindingMismatch({ workspaceId: 'ws-a', region: 'cn-beijing' }, cfg)).toBeNull();

    expect(minimax.isVoiceAllowedForModel('MiniMax/speech-2.8-hd', 'male-qn-qingse')).toBe(true);
    expect(minimax.isVoiceAllowedForModel('MiniMax/speech-02-hd', 'Cantonese_GentleLady')).toBe(true);
    expect(minimax.isVoiceAllowedForModel('MiniMax/unknown', 'male-qn-qingse')).toBe(false);
    expect(minimax.isVoiceAllowedForModel('MiniMax/speech-2.8-hd', 'unregistered')).toBe(false);

    expect(minimax.isWhisperAllowedForModel('MiniMax/speech-2.8-hd')).toBe(false);
    expect(minimax.isWhisperAllowedForModel('MiniMax/speech-2.8-turbo')).toBe(false);
    expect(minimax.isWhisperAllowedForModel('MiniMax/speech-02-hd')).toBe(true);
    expect(minimax.isWhisperAllowedForModel('MiniMax/speech-02-turbo')).toBe(true);
    expect(minimax.isWhisperAllowedForModel('MiniMax/unknown')).toBe(false);
  });
});

describe('Phase 3 MiniMax Speech · credential isolation and safety', function () {
  it('requires its own credential store/key and never reuses llm-api-key', async function () {
    const noStore = await setup({ noStore: true });
    const e1 = await capture(noStore.adapter.synthesize(makeReq(), {}));
    expect(e1.code).toBe('auth_required');
    expect(e1.providerCode).toBe('credential-store-missing');

    const noKey = await setup({ key: null });
    const e2 = await capture(noKey.adapter.synthesize(makeReq(), {}));
    expect(e2.code).toBe('auth_required');
    expect(e2.providerCode).toBe('api-key-missing');

    const isolated = await setup({ key: null });
    await isolated.store.setApiKey('llm-api-key', 'sk-llm-only-0123456789');
    await isolated.store.setApiKey(qwen.PROVIDER_ID, 'mock-qwen-key-0123456789');
    expect(await isolated.store.getApiKey(minimax.PROVIDER_ID)).toBeNull();
    const e3 = await capture(isolated.adapter.synthesize(makeReq(), {}));
    expect(e3.code).toBe('auth_required');
    expect(e3.providerCode).toBe('api-key-missing');
    expect(isolated.transport.calls.request.length).toBe(0);
    expect(JSON.stringify(e3)).not.toContain('sk-llm-only');
    expect(JSON.stringify(e3)).not.toContain('mock-qwen-key');

    const wsMismatch = await setup({ binding: { workspaceId: 'ws-other', region: 'cn-beijing' } });
    const e4 = await capture(wsMismatch.adapter.synthesize(makeReq(), {}));
    expect(e4.code).toBe('auth_failed');
    expect(e4.providerCode).toBe('credential-binding-mismatch');

    const regionMismatch = await setup({ binding: { workspaceId: '', region: 'region-other' }, config: { workspaceId: '' } });
    const e5 = await capture(regionMismatch.adapter.synthesize(makeReq(), {}));
    expect(e5.code).toBe('auth_failed');
    expect(e5.providerCode).toBe('credential-binding-mismatch');

    const missingBinding = await setup({ binding: null });
    const e6 = await capture(missingBinding.adapter.synthesize(makeReq(), {}));
    expect(e6.providerCode).toBe('credential-binding-mismatch');

    expect(noStore.transport.calls.request.length + noKey.transport.calls.request.length +
      wsMismatch.transport.calls.request.length + regionMismatch.transport.calls.request.length +
      missingBinding.transport.calls.request.length).toBe(0);
  });
});

describe('Phase 3 MiniMax Speech · synchronous request/response', function () {
  it('sends the official hex request body and parses sync response metadata', async function () {
    const made = fx.makeMinimaxSuccess({ requestId: 'req-hex-1', traceId: 'trace-hex-1', format: 'mp3' });
    const s = await setup({ queue: [made] });
    const result = await s.adapter.synthesize(makeReq({ text: '你好世界', language: 'zh-cn' }), {});

    expect(s.transport.calls.request.length).toBe(1);
    const req = s.transport.calls.request[0];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
    expect(req.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(req.headers['Content-Type']).toBe('application/json');
    expect(req.headers['X-DashScope-SSE']).toBeUndefined();

    const body = JSON.parse(req.body.toString('utf8'));
    expect(body).toEqual({
      model: 'MiniMax/speech-2.8-hd',
      input: {
        text: '你好世界',
        voice_setting: { voice_id: 'male-qn-qingse', speed: 1, vol: 1, pitch: 0 },
        audio_setting: { sample_rate: 32000, format: 'mp3', channel: 1 },
        output_format: 'hex',
        language_boost: 'Chinese'
      }
    });

    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('aliyun-minimax');
    expect(result.modelId).toBe('MiniMax/speech-2.8-hd');
    expect(result.voiceId).toBe('male-qn-qingse');
    expect(result.audio.kind).toBe('buffer');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.mime).toBe('audio/mpeg');
    expect(result.audio.sampleRate).toBe(44100);
    expect(result.audio.channels).toBe(2);
    expect(result.audio.durationMs).toBeGreaterThan(0);
    expect(Buffer.compare(result.audio.buffer, made.audioBuffer)).toBe(0);
    expect(result.providerRequestId).toBe('req-hex-1');
    expect(result.usage).toEqual({ characters: 4 });
    expect(result.providerMeta).toMatchObject({
      minimaxRequestId: 'req-hex-1',
      traceId: 'trace-hex-1',
      outputFormat: 'hex',
      streamed: false,
      audioLengthMs: 600,
      audioSampleRate: 32000,
      audioSize: 4096,
      audioFormat: 'mp3',
      audioChannel: 1,
      usageCharacters: 4,
      wordCount: 3
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(MOCK_KEY);
    expect(serialized).not.toContain('oss.mock.invalid');
  });

  it('sends optional MiniMax fields in their official locations', async function () {
    const made = fx.makeMinimaxSuccess({ requestId: 'req-full', format: 'mp3' });
    const s = await setup({
      queue: [made],
      config: {
        modelId: 'MiniMax/speech-02-hd',
        voiceId: 'female-tianmei',
        emotion: 'happy',
        textNormalization: true,
        latexRead: true,
        bitRate: 128000,
        languageBoost: 'English',
        pronunciationTone: ['hello/1', 'world/2'],
        sampleRate: 44100,
        channel: 2,
        speed: 1.25,
        vol: 2.5,
        pitch: 3
      }
    });
    const result = await s.adapter.synthesize(makeReq({
      modelId: 'MiniMax/speech-02-hd', voiceId: 'female-tianmei',
      rate: 1.25, pitch: 3, volume: 2.5, sampleRate: 44100, text: 'Hello world'
    }), {});
    expect(result.modelId).toBe('MiniMax/speech-02-hd');
    const body = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    expect(body.model).toBe('MiniMax/speech-02-hd');
    expect(body.input).toEqual({
      text: 'Hello world',
      voice_setting: {
        voice_id: 'female-tianmei', speed: 1.25, vol: 2.5, pitch: 3,
        emotion: 'happy', text_normalization: true, latex_read: true
      },
      audio_setting: { sample_rate: 44100, format: 'mp3', channel: 2, bitrate: 128000 },
      output_format: 'hex',
      language_boost: 'English',
      pronunciation_dict: { tone: ['hello/1', 'world/2'] }
    });
  });

  it('downloads url output without Authorization and never exposes the temporary URL', async function () {
    const made = fx.makeMinimaxSuccess({
      outputFormat: 'url', format: 'mp3', requestId: 'req-url-1', traceId: 'trace-url-1'
    });
    const s = await setup({
      queue: [made],
      config: { outputFormat: 'url' }
    });
    const result = await s.adapter.synthesize(makeReq(), {});

    expect(s.transport.calls.request.length).toBe(1);
    const reqBody = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    expect(reqBody.input.output_format).toBe('url');
    expect(reqBody.input.audio_setting).toEqual({ sample_rate: 32000, format: 'mp3', channel: 1 });

    expect(s.transport.calls.download.length).toBe(1);
    const dl = s.transport.calls.download[0];
    expect(dl.url).toBe(fx.DEFAULT_AUDIO_URL);
    expect(dl.opts.headers).toBeUndefined();
    expect(dl.opts.stage).toBe('download');
    expect(dl.opts.timeoutMs).toBeGreaterThan(0);
    expect(Buffer.compare(result.audio.buffer, made.audioBuffer)).toBe(0);
    expect(result.providerMeta.outputFormat).toBe('url');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(MOCK_KEY);
    expect(serialized).not.toContain('oss.mock.invalid');
    expect(serialized).not.toContain('Signature=abc');
  });

  it('rejects a downloaded file whose format differs from the request', async function () {
    const made = fx.makeMinimaxSuccess({ outputFormat: 'url', format: 'mp3', requestId: 'req-url-bad' });
    const wav = fx.makeWav({ sampleRate: 32000, channels: 1, dataBytes: 6400 });
    const item = { response: made.response, audioBuffer: wav, format: 'wav' };
    const s = await setup({ queue: [item], config: { outputFormat: 'url' } });
    const err = await capture(s.adapter.synthesize(makeReq(), {}));
    expect(err.code).toBe('protocol_error');
    expect(err.providerCode).toBe('audio-format-mismatch');
    expect(err.requestId).toBe('req-url-bad');
  });

  it('supports wav and flac output with metadata from bytes, extra_info or config fallback', async function () {
    const wavMade = fx.makeMinimaxSuccess({ format: 'wav', audioSampleRate: 32000, audioChannel: 1, requestId: 'req-wav' });
    const flacExtra = fx.makeMinimaxSuccess({ format: 'flac', audioSampleRate: 44100, audioChannel: 2, requestId: 'req-flac-extra' });
    const flacFallback = fx.makeMinimaxSuccess({ format: 'flac', omitExtraInfo: true, requestId: 'req-flac-fb' });

    const sWav = await setup({ queue: [wavMade], config: { format: 'wav', sampleRate: 32000 } });
    const rWav = await sWav.adapter.synthesize(makeReq({ format: 'wav', sampleRate: 32000 }), {});
    expect(rWav.audio.format).toBe('wav');
    expect(rWav.audio.mime).toBe('audio/wav');
    expect(rWav.audio.sampleRate).toBe(32000);
    expect(rWav.audio.channels).toBe(1);
    expect(JSON.parse(sWav.transport.calls.request[0].body.toString('utf8')).input.audio_setting)
      .toEqual({ sample_rate: 32000, format: 'wav', channel: 1 });

    const sFlac1 = await setup({ queue: [flacExtra], config: { format: 'flac', sampleRate: 44100, channel: 2 } });
    const rFlac1 = await sFlac1.adapter.synthesize(makeReq({ format: 'flac', sampleRate: 44100 }), {});
    expect(rFlac1.audio.format).toBe('flac');
    expect(rFlac1.audio.sampleRate).toBe(44100);
    expect(rFlac1.audio.channels).toBe(2);
    expect(rFlac1.providerMeta.audioFormat).toBe('flac');

    const sFlac2 = await setup({ queue: [flacFallback], config: { format: 'flac', sampleRate: 22050, channel: 1 } });
    const rFlac2 = await sFlac2.adapter.synthesize(makeReq({ format: 'flac', sampleRate: 22050 }), {});
    expect(rFlac2.audio.sampleRate).toBe(22050);
    expect(rFlac2.audio.channels).toBe(1);
    expect(rFlac2.audio.durationMs).toBeUndefined();
  });
});

describe('Phase 3 MiniMax Speech · error and response validation', function () {
  it('maps vendor base_resp status codes to unified errors preserving diagnostics', function () {
    const cases = [
      ['1000', 'server_error'],
      ['1001', 'timeout'],
      ['1002', 'rate_limited'],
      ['1004', 'auth_failed'],
      ['1039', 'rate_limited'],
      ['1042', 'invalid_request'],
      ['2013', 'invalid_request']
    ];
    for (const [vendor, expected] of cases) {
      const err = minimax.mapMinimaxError({ providerCode: vendor, providerStatus: 200, requestId: 'req-' + vendor });
      expect(err.code).toBe(expected);
      expect(err.providerCode).toBe(vendor);
      expect(err.providerStatus).toBe(200);
      expect(err.requestId).toBe('req-' + vendor);
    }
    const mapped = minimax.mapMinimaxError({ providerCode: null, httpStatus: 401, requestId: 'r401' });
    expect(mapped.code).toBe('auth_failed');
    const mapped429 = minimax.mapMinimaxError({ providerCode: null, httpStatus: 429, requestId: 'r429' });
    expect(mapped429.code).toBe('rate_limited');
    expect(mapped429.providerStatus).toBe(429);
    const mapped500 = minimax.mapMinimaxError({ providerCode: null, httpStatus: 500 });
    expect(mapped500.code).toBe('server_error');
  });

  it('maps each vendor status_code in a 200 response to the unified error', async function () {
    const cases = [
      [1000, 'server_error'], [1001, 'timeout'], [1002, 'rate_limited'],
      [1004, 'auth_failed'], [1039, 'rate_limited'], [1042, 'invalid_request'], [2013, 'invalid_request']
    ];
    for (const [code, expected] of cases) {
      const made = fx.makeMinimaxSuccess({
        statusCode: code, statusMsg: 'vendor-error', requestId: 'req-vendor-' + code, traceId: 'trace-vendor'
      });
      const s = await setup({ queue: [made] });
      const err = await capture(s.adapter.synthesize(makeReq(), {}));
      expect(err.code, 'vendor ' + code).toBe(expected);
      expect(err.providerCode).toBe(String(code));
      expect(err.providerStatus).toBe(200);
      expect(err.requestId).toBe('req-vendor-' + code);
      expect(JSON.stringify(err)).not.toContain(MOCK_KEY);
    }
  });

  it('maps HTTP failures and malformed responses to safe errors', async function () {
    const item401 = { response: fx.makeMinimaxErrorResponse({ httpStatus: 401, statusCode: 1004, requestId: 'req-401', code: 'InvalidApiKey' }) };
    const s401 = await setup({ queue: [item401] });
    const e401 = await capture(s401.adapter.synthesize(makeReq(), {}));
    expect(e401.code).toBe('auth_failed');
    expect(e401.providerStatus).toBe(401);
    expect(e401.requestId).toBe('req-401');

    const item429 = { response: fx.makeMinimaxErrorResponse({ httpStatus: 429, statusCode: 1002, requestId: 'req-429', code: 'Throttling' }) };
    const s429 = await setup({ queue: [item429] });
    const e429 = await capture(s429.adapter.synthesize(makeReq(), {}));
    expect(e429.code).toBe('rate_limited');
    expect(e429.retryable).toBe(true);
    expect(e429.providerStatus).toBe(429);

    const item500 = { response: fx.makeMinimaxErrorResponse({ httpStatus: 500, statusCode: 1000, requestId: 'req-500', code: 'InternalError' }) };
    const s500 = await setup({ queue: [item500] });
    const e500 = await capture(s500.adapter.synthesize(makeReq(), {}));
    expect(e500.code).toBe('server_error');
    expect(e500.providerStatus).toBe(500);

    const item400 = { response: fx.makeMinimaxErrorResponse({ httpStatus: 400, statusCode: 1042, requestId: 'req-400', code: 'InvalidParameter' }) };
    const s400 = await setup({ queue: [item400] });
    const e400 = await capture(s400.adapter.synthesize(makeReq(), {}));
    expect(e400.code).toBe('invalid_request');
    expect(e400.providerStatus).toBe(400);
    expect(e400.requestId).toBe('req-400');

    const notJson = { response: { statusCode: 200, headers: {}, body: Buffer.from('not-json', 'utf8'), url: '', attempts: 1 } };
    const sNotJson = await setup({ queue: [notJson] });
    const eNotJson = await capture(sNotJson.adapter.synthesize(makeReq(), {}));
    expect(eNotJson.code).toBe('protocol_error');
    expect(eNotJson.providerCode).toBe('invalid-json');

    const missingOutput = { response: { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify({ request_id: 'r-no-out' }), 'utf8'), url: '', attempts: 1 } };
    const sNoOut = await setup({ queue: [missingOutput] });
    const eNoOut = await capture(sNoOut.adapter.synthesize(makeReq(), {}));
    expect(eNoOut.code).toBe('protocol_error');
    expect(eNoOut.providerCode).toBe('invalid-response');
    expect(eNoOut.requestId).toBe('r-no-out');

    const missingDataBody = { request_id: 'r-no-data', output: { base_resp: { status_code: 0 } } };
    const sNoData = await setup({ queue: [{ response: { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify(missingDataBody), 'utf8'), url: '', attempts: 1 } }] });
    const eNoData = await capture(sNoData.adapter.synthesize(makeReq(), {}));
    expect(eNoData.code).toBe('protocol_error');
    expect(eNoData.providerCode).toBe('invalid-response');

    const pendingStatus = fx.makeMinimaxSuccess({ dataStatus: 1, requestId: 'r-status-1' });
    const sPending = await setup({ queue: [pendingStatus] });
    const ePending = await capture(sPending.adapter.synthesize(makeReq(), {}));
    expect(ePending.code).toBe('protocol_error');
    expect(ePending.providerCode).toBe('incomplete-audio-status');

    const noAudio = fx.makeMinimaxSuccess({ audio: '', requestId: 'r-no-audio' });
    const sNoAudio = await setup({ queue: [noAudio] });
    const eNoAudio = await capture(sNoAudio.adapter.synthesize(makeReq(), {}));
    expect(eNoAudio.code).toBe('protocol_error');
    expect(eNoAudio.providerCode).toBe('missing-audio-data');

    const badHex = fx.makeMinimaxSuccess({ audio: 'zzzz', requestId: 'r-bad-hex' });
    const sBadHex = await setup({ queue: [badHex] });
    const eBadHex = await capture(sBadHex.adapter.synthesize(makeReq(), {}));
    expect(eBadHex.code).toBe('protocol_error');
    expect(eBadHex.providerCode).toBe('invalid-audio-hex');

    const oddHex = fx.makeMinimaxSuccess({ audio: 'abc', requestId: 'r-odd-hex' });
    const sOddHex = await setup({ queue: [oddHex] });
    const eOddHex = await capture(sOddHex.adapter.synthesize(makeReq(), {}));
    expect(eOddHex.code).toBe('protocol_error');
    expect(eOddHex.providerCode).toBe('invalid-audio-hex');
  });

  it('rejects audio bytes or extra_info format mismatches', async function () {
    const wav = fx.makeWav({ sampleRate: 32000, channels: 1, dataBytes: 6400 });
    const madeWrongBytes = fx.makeMinimaxSuccess({ format: 'mp3', audioBuffer: wav, requestId: 'r-wrong-bytes' });
    const s1 = await setup({ queue: [madeWrongBytes] });
    const e1 = await capture(s1.adapter.synthesize(makeReq(), {}));
    expect(e1.code).toBe('protocol_error');
    expect(e1.providerCode).toBe('invalid-audio-content');
    expect(e1.requestId).toBe('r-wrong-bytes');

    const madeWrongExtra = fx.makeMinimaxSuccess({ format: 'mp3', extraInfo: { audio_format: 'wav' }, requestId: 'r-wrong-extra' });
    const s2 = await setup({ queue: [madeWrongExtra] });
    const e2 = await capture(s2.adapter.synthesize(makeReq(), {}));
    expect(e2.code).toBe('protocol_error');
    expect(e2.providerCode).toBe('audio-format-mismatch');
    expect(e2.requestId).toBe('r-wrong-extra');
  });

  it('rejects overlong text, unsupported requests and mismatched config before network', async function () {
    const s = await setup({ queue: [] });
    const tooLong = await capture(s.adapter.synthesize(makeReq({ text: 'x'.repeat(10001) }), {}));
    expect(tooLong.code).toBe('invalid_request');
    expect(tooLong.providerCode).toBe('text-too-long');

    const badModel = await capture(s.adapter.synthesize(makeReq({ modelId: 'MiniMax/unknown' }), {}));
    expect(badModel.code).toBe('unsupported_capability');
    expect(badModel.providerCode).toBe('unsupported-model');

    const sNoVoiceCfg = await setup({ queue: [], config: { voiceId: undefined } });
    const badVoice = await capture(sNoVoiceCfg.adapter.synthesize(makeReq({ voiceId: 'unregistered-voice' }), {}));
    expect(badVoice.code).toBe('invalid_request');
    expect(badVoice.providerCode).toBe('voice-not-registered');

    const modelMismatch = await capture(s.adapter.synthesize(makeReq({ modelId: 'MiniMax/speech-02-hd' }), {}));
    expect(modelMismatch.code).toBe('invalid_request');
    expect(modelMismatch.providerCode).toBe('model-mismatch');

    const voiceMismatch = await capture(s.adapter.synthesize(makeReq({ voiceId: 'female-tianmei' }), {}));
    expect(voiceMismatch.code).toBe('invalid_request');
    expect(voiceMismatch.providerCode).toBe('voice-mismatch');

    const timestamps = await capture(s.adapter.synthesize(makeReq({ timestamps: 'word' }), {}));
    expect(timestamps.code).toBe('unsupported_capability');
    expect(timestamps.providerCode).toBe('timestamps-unsupported');

    const style = await capture(s.adapter.synthesize(makeReq({ style: { emotion: 'calm' } }), {}));
    expect(style.code).toBe('unsupported_capability');
    expect(style.providerCode).toBe('style-unsupported');

    const ssml = await capture(s.adapter.synthesize(makeReq({ ssml: true }), {}));
    expect(ssml.code).toBe('unsupported_capability');

    const wrongProvider = await capture(s.adapter.synthesize(makeReq({ providerId: 'aliyun-qwen' }), {}));
    expect(wrongProvider.code).toBe('invalid_request');

    expect(s.transport.calls.request.length).toBe(0);
  });
});

describe('Phase 3 MiniMax Speech · timeout and cancellation', function () {
  it('times out hanging requests and aborts active requests via signal', async function () {
    const sTimeout = await setup({ queue: [{ hang: true }], timeoutMs: 40 });
    const started = Date.now();
    const eTimeout = await capture(sTimeout.adapter.synthesize(makeReq(), {}));
    expect(eTimeout.code).toBe('timeout');
    expect(eTimeout.retryable).toBe(true);
    expect(Date.now() - started).toBeLessThan(1500);

    const sCancel = await setup({ queue: [{ hang: true }], timeoutMs: 5000 });
    const controller = new AbortController();
    const pending = sCancel.adapter.synthesize(makeReq(), { signal: controller.signal });
    expect(await waitFor(function () { return sCancel.transport.calls.request.length === 1; })).toBe(true);
    controller.abort();
    const eCancel = await capture(pending);
    expect(eCancel.code).toBe('cancelled');

    const pre = new AbortController();
    pre.abort();
    const sPre = await setup({ queue: [] });
    const ePre = await capture(sPre.adapter.synthesize(makeReq(), { signal: pre.signal }));
    expect(ePre.code).toBe('cancelled');
    expect(sPre.transport.calls.request.length).toBe(0);
  });
});

describe('Phase 3 MiniMax Speech · SSE streaming and parser', function () {
  it('parses SSE chunks across arbitrary boundaries, CRLF, comments and [DONE]', function () {
    const parser = createSseParser();
    const out = [];
    const ev1 = '{"output":{"data":{"status":1,"audio":"aa"}},"note":"你好"}';
    const text = ': keep-alive\r\n' +
      'event: message\r\nid: 1\r\n' +
      'data: ' + ev1 + '\r\n\r\n' +
      'data: {"output":{"data":{"status":2,"audio":"aa"}}}\n\n' +
      'data: [DONE]\n\n';
    const buf = Buffer.from(text, 'utf8');
    for (let i = 0; i < buf.length; i += 5) {
      out.push.apply(out, parser.push(buf.subarray(i, Math.min(buf.length, i + 5))));
    }
    out.push.apply(out, parser.flush());
    expect(out.length).toBe(2);
    expect(out[0]).toEqual({ output: { data: { status: 1, audio: 'aa' } }, note: '你好' });
    expect(out[1]).toEqual({ output: { data: { status: 2, audio: 'aa' } } });
  });

  it('sends SSE request with X-DashScope-SSE and assembles chunked audio', async function () {
    const sse = fx.makeSseEvents({ format: 'mp3', parts: 3, requestId: 'req-sse-1', traceId: 'trace-sse-1' });
    const s = await setup({ queue: [sse], config: { streaming: true } });
    const result = await s.adapter.synthesize(makeReq(), {});

    expect(s.transport.calls.sse.length).toBe(1);
    expect(s.transport.calls.request.length).toBe(0);
    const sseReq = s.transport.calls.sse[0];
    expect(sseReq.method).toBe('POST');
    expect(sseReq.url).toBe('https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
    expect(sseReq.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(sseReq.headers['Content-Type']).toBe('application/json');
    expect(sseReq.headers['X-DashScope-SSE']).toBe('enable');
    const body = JSON.parse(sseReq.body.toString('utf8'));
    expect(body.input.stream_options).toBeUndefined();
    expect(body.input.output_format).toBe('hex');

    expect(result.audio.format).toBe('mp3');
    expect(Buffer.compare(result.audio.buffer, sse.audioBuffer)).toBe(0);
    expect(result.providerRequestId).toBe('req-sse-1');
    expect(result.providerMeta).toMatchObject({
      minimaxRequestId: 'req-sse-1', traceId: 'trace-sse-1', outputFormat: 'hex', streamed: true
    });
    expect(result.usage).toEqual({ characters: 4 });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(MOCK_KEY);
  });

  it('assembles chunks when exclude_aggregated_audio is enabled and sends stream_options', async function () {
    const sse = fx.makeSseEvents({ format: 'mp3', parts: 4, excludeAggregatedAudio: true, requestId: 'req-sse-ex', traceId: 'trace-sse-ex' });
    const s = await setup({
      queue: [sse],
      config: { streaming: true, excludeAggregatedAudio: true, forceCbr: true }
    });
    const result = await s.adapter.synthesize(makeReq(), {});
    const body = JSON.parse(s.transport.calls.sse[0].body.toString('utf8'));
    expect(body.input.stream_options).toEqual({ exclude_aggregated_audio: true });
    expect(body.input.audio_setting.force_cbr).toBe(true);
    expect(Buffer.compare(result.audio.buffer, sse.audioBuffer)).toBe(0);
    expect(result.providerRequestId).toBe('req-sse-ex');
  });

  it('prefers the aggregated final frame when chunks are partial (default streaming)', async function () {
    const made = fx.makeMinimaxSuccess({ format: 'mp3', requestId: 'req-sse-agg', traceId: 'trace-sse-agg' });
    const events = [
      { request_id: 'req-sse-agg', trace_id: 'trace-sse-agg', output: { base_resp: { status_code: 0 }, data: { status: 1, audio: 'abcd' } } },
      {
        request_id: 'req-sse-agg', trace_id: 'trace-sse-agg',
        output: {
          base_resp: { status_code: 0 },
          data: { status: 2, audio: made.hex },
          extra_info: fx.makeExtraInfo({ audio_format: 'mp3' })
        },
        usage: { characters: 4 }
      }
    ];
    const s = await setup({ queue: [{ events: events }], config: { streaming: true } });
    const result = await s.adapter.synthesize(makeReq(), {});
    expect(Buffer.compare(result.audio.buffer, made.audioBuffer)).toBe(0);
  });

  it('reports incomplete streams, empty streams and SSE base_resp errors', async function () {
    const sseMissingFinal = fx.makeSseEvents({ format: 'mp3', parts: 2, omitFinal: true, requestId: 'req-incomplete' });
    const s1 = await setup({ queue: [sseMissingFinal], config: { streaming: true } });
    const e1 = await capture(s1.adapter.synthesize(makeReq(), {}));
    expect(e1.code).toBe('protocol_error');
    expect(e1.providerCode).toBe('incomplete-stream');
    expect(e1.requestId).toBe('req-incomplete');

    const sEmpty = await setup({ queue: [{ events: [] }], config: { streaming: true } });
    const eEmpty = await capture(sEmpty.adapter.synthesize(makeReq(), {}));
    expect(eEmpty.code).toBe('protocol_error');
    expect(eEmpty.providerCode).toBe('empty-sse-stream');

    const sseAuthErr = fx.makeSseEvents({ errorStatus: 1004, requestId: 'req-sse-err', traceId: 'trace-sse-err' });
    const s2 = await setup({ queue: [sseAuthErr], config: { streaming: true } });
    const e2 = await capture(s2.adapter.synthesize(makeReq(), {}));
    expect(e2.code).toBe('auth_failed');
    expect(e2.providerCode).toBe('1004');
    expect(e2.providerStatus).toBe(200);
    expect(e2.requestId).toBe('req-sse-err');

    const sseBadFrame = { events: [{ output: { base_resp: { status_code: 0 } } }] };
    const s3 = await setup({ queue: [sseBadFrame], config: { streaming: true } });
    const e3 = await capture(s3.adapter.synthesize(makeReq(), {}));
    expect(e3.code).toBe('protocol_error');
    expect(e3.providerCode).toBe('invalid-sse-frame');

    const sseNonObject = { events: ['not-an-object'] };
    const s4 = await setup({ queue: [sseNonObject], config: { streaming: true } });
    const e4 = await capture(s4.adapter.synthesize(makeReq(), {}));
    expect(e4.providerCode).toBe('invalid-sse-frame');

    const sHang = await setup({ queue: [{ hang: true }], config: { streaming: true }, timeoutMs: 40 });
    const eHang = await capture(sHang.adapter.synthesize(makeReq(), {}));
    expect(eHang.code).toBe('timeout');
  });

  it('http-client.streamSse parses real SSE chunks and rejects non-SSE content type (local server)', async function () {
    const server = http.createServer(function (req, res) {
      const urlPath = req.url || '/';
      if (urlPath === '/json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ request_id: 'r-ct', output: {} }));
        return;
      }
      if (urlPath === '/err') {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ request_id: 'r-429', code: 'Throttling', message: 'slow down' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      const chunk = Buffer.from('data: {"output":{"data":{"status":1,"audio":"aa"}}}\r\n\r\n', 'utf8');
      // Split arbitrarily to verify cross-chunk buffering.
      res.write(chunk.subarray(0, 7));
      setTimeout(function () {
        res.write(chunk.subarray(7));
        res.write(Buffer.from('data: {"output":{"data":{"status":2,"audio":"bb"}}}\n\n', 'utf8'));
        res.end();
      }, 5);
    });
    await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    try {
      const client = createHttpClient({ timeoutMs: 3000 });
      const ok = await client.streamSse({
        method: 'POST',
        url: 'http://127.0.0.1:' + port + '/sse',
        headers: { 'Content-Type': 'application/json' },
        body: Buffer.from('{}'),
        blockPrivateAddresses: false
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.events.length).toBe(2);
      expect(ok.events[0].output.data).toEqual({ status: 1, audio: 'aa' });
      expect(ok.events[1].output.data).toEqual({ status: 2, audio: 'bb' });

      const badCt = await capture(client.streamSse({
        method: 'POST',
        url: 'http://127.0.0.1:' + port + '/json',
        headers: { 'Content-Type': 'application/json' },
        body: Buffer.from('{}'),
        blockPrivateAddresses: false
      }));
      expect(badCt.code).toBe('protocol_error');
      expect(badCt.providerCode).toBe('invalid-sse-content-type');
      expect(badCt.requestId).toBe('r-ct');

      const httpErr = await capture(client.streamSse({
        method: 'POST',
        url: 'http://127.0.0.1:' + port + '/err',
        headers: { 'Content-Type': 'application/json' },
        body: Buffer.from('{}'),
        blockPrivateAddresses: false
      }));
      expect(httpErr.code).toBe('rate_limited');
      expect(httpErr.requestId).toBe('r-429');
    } finally {
      await new Promise(function (resolve) { server.close(resolve); });
    }
  });
});

describe('Phase 3 Qwen region-voice cross-check updates', function () {
  it('allows Beijing-only premium voices only in cn-beijing and eu-central-1', function () {
    expect(qwen.BEIJING_ONLY_VOICES).toEqual(['yuxiaoyun_v3.1', 'qiaoxiaojiao_v3.1']);
    expect(qwen.getVoiceRegions('yuxiaoyun_v3.1')).toEqual(['cn-beijing', 'eu-central-1']);
    expect(qwen.getVoiceRegions('qiaoxiaojiao_v3.1')).toEqual(['cn-beijing', 'eu-central-1']);
    expect(qwen.getVoiceRegions('longanhuan_v3.1')).toEqual(['cn-beijing', 'ap-southeast-1', 'eu-central-1']);
    expect(qwen.getVoiceRegions('unknown')).toEqual([]);

    expect(qwen.isVoiceAllowedForRegion('cn-beijing', 'yuxiaoyun_v3.1')).toBe(true);
    expect(qwen.isVoiceAllowedForRegion('eu-central-1', 'yuxiaoyun_v3.1')).toBe(true);
    expect(qwen.isVoiceAllowedForRegion('ap-southeast-1', 'yuxiaoyun_v3.1')).toBe(false);
    expect(qwen.isVoiceAllowedForRegion('ap-southeast-1', 'qiaoxiaojiao_v3.1')).toBe(false);
    for (const v of ['longanhuan_v3.1', 'longanlingxin_v3.1', 'longanfengyue_v3.1', 'xunanchuan_v3.1']) {
      expect(qwen.isVoiceAllowedForRegion('ap-southeast-1', v), v).toBe(true);
      expect(qwen.isVoiceAllowedForRegion('cn-beijing', v), v).toBe(true);
      expect(qwen.isVoiceAllowedForRegion('eu-central-1', v), v).toBe(true);
    }
    expect(qwen.isVoiceAllowedForRegion('ap-southeast-1', 'Emily_v3.1')).toBe(true);
    expect(qwen.isVoiceAllowedForRegion('ap-southeast-1', 'Luna_v3.1')).toBe(true);
    expect(qwen.isVoiceAllowedForRegion('us-east-1', 'longanhuan_v3.1')).toBe(false);
    expect(qwen.isVoiceAllowedForRegion('cn-beijing', 'unknown')).toBe(false);

    const singaporeBad = qwen.validateQwenConfig({
      region: 'ap-southeast-1', workspaceId: 'ws-abc', voiceId: 'yuxiaoyun_v3.1'
    });
    expect(singaporeBad.ok).toBe(false);
    expect(singaporeBad.errors.some(function (e) { return e.field === 'voiceId'; })).toBe(true);
    const singaporeGood = qwen.validateQwenConfig({
      region: 'ap-southeast-1', workspaceId: 'ws-abc', voiceId: 'longanhuan_v3.1'
    });
    expect(singaporeGood.ok).toBe(true);
    const beijingOk = qwen.validateQwenConfig({
      region: 'cn-beijing', workspaceId: 'ws-abc', voiceId: 'yuxiaoyun_v3.1'
    });
    expect(beijingOk.ok).toBe(true);
  });

  it('adapter rejects a valid-but-disallowed region+voice combo with voice-region-mismatch before network', async function () {
    const fx2 = require('./helpers/voice-phase2b-fixtures');
    const backend = credentials.createMemoryBackend();
    const store = credentials.createVoiceCredentialStore({ backend: backend });
    await store.setApiKey(qwen.PROVIDER_ID, 'mock-qwen-key-0123456789');
    const transport = fx2.createMockTransport([]);
    const config = fx2.makeBaseConfig({ region: 'ap-southeast-1', workspaceId: 'ws-abc', voiceId: 'yuxiaoyun_v3.1' });
    const provider = qwen.createQwenTtsProvider({
      credentialStore: store,
      httpClient: transport,
      binding: { workspaceId: 'ws-abc', region: 'ap-southeast-1' },
      config: config,
      timeoutMs: 5000
    });
    const adapter = provider.createContentAdapter({});
    const err = await capture(adapter.synthesize({
      workflow: 'contentTts',
      providerId: qwen.PROVIDER_ID,
      modelId: qwen.MODEL_ID,
      voiceId: 'yuxiaoyun_v3.1',
      text: '测试',
      format: 'mp3',
      sampleRate: 24000,
      rate: 1,
      pitch: 1,
      volume: 50
    }, {}));
    expect(err.code).toBe('invalid_request');
    expect(err.providerCode).toBe('voice-region-mismatch');
    expect(transport.calls.request.length).toBe(0);
  });
});
