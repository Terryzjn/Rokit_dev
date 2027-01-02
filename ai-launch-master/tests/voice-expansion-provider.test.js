'use strict';

// Provider-expansion tests for Google Gemini TTS, Volcengine Doubao Seed
// TTS 3.0, Aliyun CosyVoice, MiniMax native Speech API and DeepSeek TTS.
// ALL network responses are mocked; no real endpoint, API key or billing is used.

const credentials = require('../electron/voice/credentials');
const errors = require('../electron/voice/errors');
const { createOnlineVoiceCatalog } = require('../electron/voice/online-catalog');
const gemini = require('../electron/voice/providers/gemini-tts');
const doubao = require('../electron/voice/providers/doubao-tts');
const cosy = require('../electron/voice/providers/cosyvoice-tts');
const mmNative = require('../electron/voice/providers/minimax-native-tts');
const deepseek = require('../electron/voice/providers/deepseek-tts');
const fx = require('./helpers/voice-expansion-fixtures');

const MOCK_KEY = 'mock-expansion-key-0123456789abcdef';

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

function geminiSuccess(buf, extra) {
  const obj = {
    candidates: [{
      content: {
        parts: [{ inlineData: { mimeType: 'audio/wav', data: buf.toString('base64') } }]
      }
    }],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 20, totalTokenCount: 25 }
  };
  return Object.assign(obj, extra || {});
}

function geminiReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: gemini.PROVIDER_ID,
    modelId: 'gemini-3.8-flash-tts',
    voiceId: 'Kore',
    text: '你好，这是 Gemini 测试。',
    format: 'wav',
    sampleRate: 24000
  }, overrides || {});
}

function doubaoReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: doubao.PROVIDER_ID,
    modelId: 'doubao-seed-tts-3.0',
    voiceId: 'multi_female_tuanzi_v3_uranus_bigtts',
    text: '你好，这是豆包测试。',
    format: 'mp3',
    sampleRate: 24000
  }, overrides || {});
}

function cosyReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: cosy.PROVIDER_ID,
    modelId: 'cosyvoice-v3-flash',
    voiceId: 'longanyang',
    text: '你好，这是 CosyVoice 测试。',
    format: 'mp3',
    sampleRate: 24000
  }, overrides || {});
}

function mmNativeReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: mmNative.PROVIDER_ID,
    modelId: 'speech-2.8-hd',
    voiceId: 'male-qn-qingse',
    text: '你好，这是 MiniMax 原生测试。',
    format: 'mp3',
    sampleRate: 32000
  }, overrides || {});
}

function deepseekReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: deepseek.PROVIDER_ID,
    modelId: 'deepseek-tts',
    voiceId: 'stella',
    text: '你好，这是 DeepSeek 测试。',
    format: 'wav',
    sampleRate: 24000
  }, overrides || {});
}

function makeDoubaoJsonl(chunks) {
  const lines = chunks.map(function (c) { return JSON.stringify({ audio: c.toString('base64') }); });
  lines.push('[DONE]');
  return Buffer.from(lines.join('\n'), 'utf8');
}

function makeMmNativeBody(buf, opts) {
  const o = opts || {};
  const audio = o.audio !== undefined ? o.audio : buf.toString('hex');
  return {
    trace_id: o.traceId || 'trace-mm-native-1',
    base_resp: { status_code: o.statusCode === undefined ? 0 : o.statusCode, status_msg: o.statusMsg || 'success' },
    data: { audio: audio },
    extra_info: o.omitExtraInfo ? undefined : { audio_length: 600, audio_size: buf.length, audio_sample_rate: 32000, audio_channels: 1 },
    usage: { characters: 4 }
  };
}

describe('Provider expansion · declarations and credential hygiene', function () {
  it('declares ONLINE_SERVICE providers with truthful capabilities and no secret fields', function () {
    const defs = [
      { mod: gemini, create: gemini.createGeminiTtsProvider, clone: false },
      { mod: doubao, create: doubao.createDoubaoTtsProvider, clone: false },
      { mod: cosy, create: cosy.createCosyvoiceTtsProvider, clone: false },
      { mod: mmNative, create: mmNative.createMinimaxNativeProvider, clone: true },
      { mod: deepseek, create: deepseek.createDeepseekTtsProvider, clone: false }
    ];
    for (const d of defs) {
      const p = d.create();
      expect(p.id).toBe(d.mod.PROVIDER_ID);
      expect(p.kind).toBe('ONLINE_SERVICE');
      expect(p.isLocal).toBe(false);
      expect(p.authModes).toEqual(['api-key']);
      expect(p.capabilities.contentTts).toBe(true);
      expect(p.capabilities.realtimeConversation).toBe(false);
      expect(p.capabilities.streaming).toBe('none');
      expect(p.capabilities.timestamps).toBe('none');
      expect(p.capabilities.voiceClone).toBe(d.clone);
      expect(p.capabilities.voiceDesign).toBe(false);
      expect(p.capabilities.multiSpeaker).toBe(false);
      expect(p.capabilities.asyncJobs).toBe(false);
      expect(p.createRealtimeAdapter).toBeUndefined();
      expect(JSON.stringify(p)).not.toMatch(/apiKey"|secret/i);
    }
    const online = createOnlineVoiceCatalog();
    for (const d of defs) {
      expect(online.getProvider(d.mod.PROVIDER_ID)).toBeTruthy();
      expect(online.listVoices({ providerId: d.mod.PROVIDER_ID }).length).toBeGreaterThan(0);
    }
    expect(online.listVoices({ providerId: gemini.PROVIDER_ID }).length).toBe(30);
    expect(online.listVoices({ providerId: doubao.PROVIDER_ID }).length).toBe(4);
    expect(online.listVoices({ providerId: cosy.PROVIDER_ID }).length).toBe(11);
    expect(online.listVoices({ providerId: mmNative.PROVIDER_ID }).length).toBe(14);
    expect(online.listVoices({ providerId: deepseek.PROVIDER_ID }).length).toBe(2);
  });

  it('rejects API Keys placed in ordinary provider configuration for every provider', function () {
    const checks = [
      [gemini.validateGeminiConfig, gemini.DEFAULT_CONFIG],
      [doubao.validateDoubaoConfig, doubao.DEFAULT_CONFIG],
      [cosy.validateCosyvoiceConfig, cosy.DEFAULT_CONFIG],
      [mmNative.validateMinimaxNativeConfig, mmNative.DEFAULT_CONFIG],
      [deepseek.validateDeepseekConfig, deepseek.DEFAULT_CONFIG]
    ];
    for (const pair of checks) {
      const res = pair[0](Object.assign({}, pair[1], { apiKey: 'leaked-key-value' }));
      expect(res.ok).toBe(false);
      expect(res.errors.some(function (e) { return e.field === 'apiKey'; })).toBe(true);
      expect(JSON.stringify(res)).not.toContain('leaked-key-value');
    }
  });
});

describe('Provider expansion · Google Gemini TTS', function () {
  it('synthesizes WAV with the native generateContent AUDIO request shape', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const s = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, geminiSuccess(wav)) }]
    });
    const result = await s.adapter.synthesize(geminiReq());
    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('google-gemini');
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.buffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(result.usage).toMatchObject({ inputTokens: 5, outputTokens: 20, totalTokens: 25 });
    expect(result.providerMeta.synthIdWatermark).toBe(true);
    const call = s.transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent');
    expect(call.headers['x-goog-api-key']).toBe(MOCK_KEY);
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore');
    expect(body.contents[0].parts[0].text).toBe('你好，这是 Gemini 测试。');
  });

  it('wraps PCM responses into WAV and applies instruction as speechMetadata style', async function () {
    const pcm = Buffer.alloc(512, 0x22);
    const s = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, geminiSuccess(pcm)) }]
    });
    const result = await s.adapter.synthesize(geminiReq({ format: 'pcm', instruction: '用温柔的语气' }));
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.providerMeta.pcmWrappedAsWav).toBe(true);
    expect(result.audio.buffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
    const body = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    // 官方 Gemini 3.8 TTS：parts[].text 必须是逐字文稿，风格放在 parts[].speechMetadata.style
    expect(body.contents[0].parts[0].text).toBe('你好，这是 Gemini 测试。');
    expect(body.contents[0].parts[0].text).not.toContain('用温柔的语气');
    expect(body.contents[0].parts[0].speechMetadata).toEqual({ style: '用温柔的语气' });
    // pcm 请求必须显式要求无头 PCM（unary 默认返回完整 WAV）
    expect(body.generationConfig.responseFormat).toEqual({ audio: { mimeType: 'AUDIO_L16' } });
  });

  it('validates config/request parameters and rejects unsupported capabilities', async function () {
    const cfg = gemini.validateGeminiConfig(fx.geminiConfig({ sampleRate: 16000, modelId: 'bad-model' }));
    expect(cfg.ok).toBe(false);
    expect(cfg.errors.map(function (e) { return e.field; }).sort()).toEqual(['modelId', 'sampleRate']);

    const s = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), { queue: [] });
    expect((await capture(s.adapter.synthesize(geminiReq({ providerId: 'aliyun-qwen' })))).code).toBe('invalid_request');
    expect((await capture(s.adapter.synthesize(geminiReq({ modelId: 'bad-model' })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(geminiReq({ rate: 1.1 })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(geminiReq({ ssml: true })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(geminiReq({ timestamps: 'word' })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(geminiReq({ style: { tone: 'happy' } })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(geminiReq({ language: 'zh-CN' })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(geminiReq({ sampleRate: 16000 })))).code).toBe('invalid_request');
    expect(s.transport.calls.request.length).toBe(0);
  });

  it('maps auth failures, rate limits, invalid responses and format mismatches', async function () {
    const auth = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), {
      queue: [{ response: fx.makeJsonResponse(401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'API key not valid' } }) }]
    });
    const errAuth = await capture(auth.adapter.synthesize(geminiReq()));
    expect(errAuth.code).toBe('auth_failed');
    expect(JSON.stringify(errors.toVoiceErrorJSON(errAuth))).not.toContain(MOCK_KEY);

    const rate = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } }) }]
    });
    expect((await capture(rate.adapter.synthesize(geminiReq()))).code).toBe('rate_limited');

    const httpRate = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), {
      queue: [{ response: fx.makeJsonResponse(429, { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } }) }]
    });
    expect((await capture(httpRate.adapter.synthesize(geminiReq()))).code).toBe('rate_limited');

    const badJson = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), {
      queue: [{ response: fx.makeRawResponse(200, 'not-json', 'application/json') }]
    });
    expect((await capture(badJson.adapter.synthesize(geminiReq()))).code).toBe('protocol_error');

    const missing = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, { candidates: [{ content: { parts: [{ text: 'no audio' }] } }] }) }]
    });
    expect((await capture(missing.adapter.synthesize(geminiReq()))).code).toBe('protocol_error');

    const wrongFormat = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, geminiSuccess(fx.makeMp3(4))) }]
    });
    const errFmt = await capture(wrongFormat.adapter.synthesize(geminiReq({ format: 'wav' })));
    expect(errFmt.code).toBe('protocol_error');
    expect(errFmt.providerCode).toBe('audio-format-mismatch');
  });

  it('times out, cancels and requires a configured key', async function () {
    const slow = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), {
      queue: [{ hang: true }], timeoutMs: 30
    });
    expect((await capture(slow.adapter.synthesize(geminiReq(), { timeoutMs: 30 }))).code).toBe('timeout');

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), { queue: [] });
    expect((await capture(cancelled.adapter.synthesize(geminiReq(), { signal: ctrl.signal }))).code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);

    const noKey = await setup(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, fx.geminiConfig(), { key: null, queue: [] });
    expect((await capture(noKey.adapter.synthesize(geminiReq()))).code).toBe('auth_required');
  });
});

describe('Provider expansion · Volcengine Doubao Seed TTS 3.0', function () {
  it('synthesizes MP3 from JSONL base64 chunks with X-Api-Key and request parameters', async function () {
    const mp3 = fx.makeMp3(6);
    const part1 = mp3.subarray(0, Math.floor(mp3.length / 2));
    const part2 = mp3.subarray(Math.floor(mp3.length / 2));
    const s = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), {
      queue: [{ response: fx.makeRawResponse(200, makeDoubaoJsonl([part1, part2]), 'application/x-ndjson') }]
    });
    const result = await s.adapter.synthesize(doubaoReq({ instruction: '用活泼的语气', rate: 1.2, pitch: 2, volume: 0.8 }));
    expect(result.status).toBe('complete');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.mime).toBe('audio/mpeg');
    expect(result.audio.buffer.equals(mp3)).toBe(true);
    const call = s.transport.calls.request[0];
    expect(call.url).toBe('https://voice.cn-beijing.volces.com/api/v3/text-to-speech/multi_female_tuanzi_v3_uranus_bigtts/streaming');
    expect(call.headers['X-Api-Key']).toBe(MOCK_KEY);
    const body = JSON.parse(call.body.toString('utf8'));
    // 官方 Seed TTS 3.0 请求体：output_format + voice_settings 嵌套结构
    expect(body.model_id).toBe('doubao-seed-tts-3.0');
    expect(body.output_format).toEqual({ format: 'mp3', sample_rate: 24000, bit_rate: 64000 });
    expect(body.voice_settings).toMatchObject({ speed: 1.2, volume: 0.8, pitch: 2 });
    expect(body.voice_settings.instructions).toEqual(['用活泼的语气']);
    // 不得回退到旧的扁平字段
    expect(body.format).toBeUndefined();
    expect(body.sample_rate).toBeUndefined();
    expect(body.speed).toBeUndefined();
    expect(body.volume).toBeUndefined();
    expect(body.pitch).toBeUndefined();
    expect(body.instructions).toBeUndefined();
  });

  it('wraps PCM into WAV, accepts ogg_opus mapping, and rejects unsupported capabilities', async function () {
    const pcm = Buffer.alloc(600, 0x10);
    const s = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), {
      queue: [{ response: fx.makeRawResponse(200, makeDoubaoJsonl([pcm])) }]
    });
    const wrapped = await s.adapter.synthesize(doubaoReq({ format: 'pcm' }));
    expect(wrapped.audio.format).toBe('wav');
    expect(wrapped.providerMeta.pcmWrappedAsWav).toBe(true);

    const cfgOpus = doubao.validateDoubaoConfig(fx.doubaoConfig({ format: 'ogg_opus', sampleRate: 48000 }));
    expect(cfgOpus.ok).toBe(true);
    expect(cfgOpus.value.format).toBe('ogg_opus');
    // 官方约束：ogg_opus 采样率固定 48000
    expect(doubao.validateDoubaoConfig(fx.doubaoConfig({ format: 'ogg_opus', sampleRate: 24000 })).ok).toBe(false);
    expect(doubao.CAPABILITIES.formats).toEqual(['mp3', 'pcm', 'opus']);

    const badCfg = doubao.validateDoubaoConfig(fx.doubaoConfig({ speed: 3, volume: 0.1, pitch: 20, sampleRate: 12345 }));
    expect(badCfg.ok).toBe(false);
    expect(badCfg.errors.map(function (e) { return e.field; }).sort()).toEqual(['pitch', 'sampleRate', 'speed', 'volume']);
    expect(doubao.buildEndpoint('multi_female_tuanzi_v3_uranus_bigtts'))
      .toBe('https://voice.cn-beijing.volces.com/api/v3/text-to-speech/multi_female_tuanzi_v3_uranus_bigtts/streaming');

    const empty = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), { queue: [] });
    expect((await capture(empty.adapter.synthesize(doubaoReq({ ssml: true })))).code).toBe('unsupported_capability');
    expect((await capture(empty.adapter.synthesize(doubaoReq({ timestamps: 'word' })))).code).toBe('unsupported_capability');
    expect((await capture(empty.adapter.synthesize(doubaoReq({ style: { x: 1 } })))).code).toBe('unsupported_capability');
    expect((await capture(empty.adapter.synthesize(doubaoReq({ language: 'bad lang!' })))).code).toBe('invalid_request');
    expect((await capture(empty.adapter.synthesize(doubaoReq({ text: 'x'.repeat(10001) })))).code).toBe('invalid_request');
    expect(empty.transport.calls.request.length).toBe(0);
  });

  it('maps vendor/HTTP errors, timeout, cancellation, invalid JSONL and format mismatch', async function () {
    const auth = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.from(JSON.stringify({ code: 45000000, message: 'auth failed' }) + '\n'), 'application/x-ndjson') }]
    });
    const errAuth = await capture(auth.adapter.synthesize(doubaoReq()));
    expect(errAuth.code).toBe('auth_failed');
    expect(JSON.stringify(errors.toVoiceErrorJSON(errAuth))).not.toContain(MOCK_KEY);

    const rate = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), {
      queue: [{ response: fx.makeJsonResponse(429, { message: 'too many' }) }]
    });
    expect((await capture(rate.adapter.synthesize(doubaoReq()))).code).toBe('rate_limited');

    const badJsonl = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), {
      queue: [{ response: fx.makeRawResponse(200, 'not jsonl\n', 'application/x-ndjson') }]
    });
    expect((await capture(badJsonl.adapter.synthesize(doubaoReq()))).code).toBe('protocol_error');

    const emptyResp = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), {
      queue: [{ response: fx.makeRawResponse(200, '\n', 'application/x-ndjson') }]
    });
    expect((await capture(emptyResp.adapter.synthesize(doubaoReq()))).code).toBe('protocol_error');

    const wrongFormat = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), {
      queue: [{ response: fx.makeRawResponse(200, makeDoubaoJsonl([fx.makeWav({ dataBytes: 1000 })])) }]
    });
    const errFmt = await capture(wrongFormat.adapter.synthesize(doubaoReq({ format: 'mp3' })));
    expect(errFmt.code).toBe('protocol_error');
    expect(errFmt.providerCode).toBe('audio-format-mismatch');

    const slow = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), {
      queue: [{ hang: true }], timeoutMs: 30
    });
    expect((await capture(slow.adapter.synthesize(doubaoReq(), { timeoutMs: 30 }))).code).toBe('timeout');

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(doubao.createDoubaoTtsProvider, doubao.PROVIDER_ID, fx.doubaoConfig(), { queue: [] });
    expect((await capture(cancelled.adapter.synthesize(doubaoReq(), { signal: ctrl.signal }))).code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);
  });
});

describe('Provider expansion · Aliyun CosyVoice', function () {
  function cosySuccess(url) {
    return fx.makeJsonResponse(200, {
      request_id: 'req-cosy-1',
      output: {
        finish_reason: 'stop',
        audio: { data: '', id: 'audio-cosy-1', url: url || 'https://oss.mock.invalid/cosy-temp/audio.mp3?Expires=1' }
      },
      usage: { characters: 4 }
    });
  }

  it('synthesizes via the DashScope SpeechSynthesizer endpoint and downloads the audio URL', async function () {
    const mp3 = fx.makeMp3(5);
    const s = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), {
      queue: [{ response: cosySuccess(), download: { ok: true, buffer: mp3, format: 'mp3' } }]
    });
    const result = await s.adapter.synthesize(cosyReq({ instruction: '轻快' }));
    expect(result.status).toBe('complete');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.buffer.equals(mp3)).toBe(true);
    expect(result.providerRequestId).toBe('req-cosy-1');
    const call = s.transport.calls.request[0];
    expect(call.url).toBe('https://' + fx.TEST_WORKSPACE + '.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body.model).toBe('cosyvoice-v3-flash');
    expect(body.input).toMatchObject({
      text: '你好，这是 CosyVoice 测试。',
      voice: 'longanyang',
      format: 'mp3',
      sample_rate: 24000,
      rate: 1,
      pitch: 1,
      volume: 50,
      instruction: '轻快'
    });
    expect(s.transport.calls.download.length).toBe(1);
    expect(s.transport.calls.download[0].url).toBe('https://oss.mock.invalid/cosy-temp/audio.mp3?Expires=1');
  });

  it('validates region/model/voice/format rules and rejects unsupported capabilities', async function () {
    const missingWs = cosy.validateCosyvoiceConfig(fx.cosyvoiceConfig({ workspaceId: '' }));
    expect(missingWs.ok).toBe(false);
    expect(missingWs.errors.some(function (e) { return e.field === 'workspaceId'; })).toBe(true);
    const badWs = cosy.validateCosyvoiceConfig(fx.cosyvoiceConfig({ workspaceId: 'bad workspace' }));
    expect(badWs.ok).toBe(false);

    const v2Sg = cosy.validateCosyvoiceConfig(fx.cosyvoiceConfig({ region: 'ap-southeast-1', modelId: 'cosyvoice-v2', voiceId: 'longyumi_v2' }));
    expect(v2Sg.ok).toBe(false);
    const mismatch = cosy.validateCosyvoiceConfig(fx.cosyvoiceConfig({ modelId: 'cosyvoice-v3-flash', voiceId: 'longyumi_v2' }));
    expect(mismatch.ok).toBe(false);
    const opusBadRate = cosy.validateCosyvoiceConfig(fx.cosyvoiceConfig({ format: 'opus', sampleRate: 22050 }));
    expect(opusBadRate.ok).toBe(false);
    expect(cosy.isVoiceAllowedForModel('cosyvoice-v3-plus', 'longanyang')).toBe(true);
    expect(cosy.isVoiceAllowedForRegion('ap-southeast-1', 'longyumi_v2')).toBe(false);
    expect(cosy.getVoiceRegions('longyumi_v2')).toEqual(['cn-beijing']);

    const s = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), { queue: [] });
    expect((await capture(s.adapter.synthesize(cosyReq({ timestamps: 'word' })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(cosyReq({ style: { x: 1 } })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(cosyReq({ language: 'zh-CN' })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(cosyReq({ voiceId: 'not-registered' })))).code).toBe('invalid_request');
    expect((await capture(s.adapter.synthesize(cosyReq({ voiceId: 'longyumi_v2' })))).code).toBe('invalid_request');
    expect(s.transport.calls.request.length).toBe(0);
  });

  it('maps auth, rate limit, invalid responses, download failures and format mismatch', async function () {
    const auth = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), {
      queue: [{ response: fx.makeJsonResponse(400, { code: 'InvalidApiKey', message: 'bad key' }) }]
    });
    const errAuth = await capture(auth.adapter.synthesize(cosyReq()));
    expect(errAuth.code).toBe('auth_failed');
    expect(JSON.stringify(errors.toVoiceErrorJSON(errAuth))).not.toContain(MOCK_KEY);

    const rate = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), {
      queue: [{ response: fx.makeJsonResponse(429, { code: 'Throttling', message: 'slow down' }) }]
    });
    expect((await capture(rate.adapter.synthesize(cosyReq()))).code).toBe('rate_limited');

    const missingUrl = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, { request_id: 'r', output: { finish_reason: 'stop', audio: {} } }) }]
    });
    expect((await capture(missingUrl.adapter.synthesize(cosyReq()))).code).toBe('protocol_error');

    const notStop = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, { request_id: 'r', output: { finish_reason: 'length', audio: { url: 'https://oss.mock.invalid/a.mp3' } } }) }]
    });
    expect((await capture(notStop.adapter.synthesize(cosyReq()))).code).toBe('protocol_error');

    const downloadFail = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), {
      queue: [{ response: cosySuccess(), download: { ok: false, buffer: Buffer.alloc(0) } }]
    });
    const errDl = await capture(downloadFail.adapter.synthesize(cosyReq()));
    expect(errDl.code).toBe('protocol_error');
    expect(errDl.providerCode).toBe('invalid-audio-result');

    const netErr = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    const downloadNet = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), {
      queue: [{ response: cosySuccess(), downloadError: netErr }]
    });
    expect((await capture(downloadNet.adapter.synthesize(cosyReq()))).code).toBe('network_error');

    const wrongFormat = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), {
      queue: [{ response: cosySuccess(), download: { ok: true, buffer: fx.makeWav({ dataBytes: 1000 }), format: 'wav' } }]
    });
    const errFmt = await capture(wrongFormat.adapter.synthesize(cosyReq({ format: 'mp3' })));
    expect(errFmt.code).toBe('protocol_error');
    expect(errFmt.providerCode).toBe('audio-format-mismatch');
  });

  it('times out and cancels', async function () {
    const slow = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), {
      queue: [{ hang: true }], timeoutMs: 30
    });
    expect((await capture(slow.adapter.synthesize(cosyReq(), { timeoutMs: 30 }))).code).toBe('timeout');

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(cosy.createCosyvoiceTtsProvider, cosy.PROVIDER_ID, fx.cosyvoiceConfig(), { queue: [] });
    expect((await capture(cancelled.adapter.synthesize(cosyReq(), { signal: ctrl.signal }))).code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);
  });
});

describe('Provider expansion · MiniMax native Speech API', function () {
  it('synthesizes MP3 from hex audio with Bearer auth and the native t2a_v2 body', async function () {
    const mp3 = fx.makeMp3(6);
    const s = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, makeMmNativeBody(mp3)) }]
    });
    const result = await s.adapter.synthesize(mmNativeReq({ rate: 1.2, pitch: 1, volume: 0.9, language: 'zh-CN' }));
    expect(result.status).toBe('complete');
    expect(result.audio.format).toBe('mp3');
    expect(result.audio.buffer.equals(mp3)).toBe(true);
    expect(result.providerMeta.audioSource).toBe('hex');
    expect(result.providerMeta.minimaxTraceId).toBe('trace-mm-native-1');
    const call = s.transport.calls.request[0];
    expect(call.url).toBe('https://api.minimax.io/v1/t2a_v2');
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body).toMatchObject({
      model: 'speech-2.8-hd',
      text: '你好，这是 MiniMax 原生测试。',
      stream: false,
      output_format: 'hex',
      language_boost: 'Chinese',
      voice_setting: { voice_id: 'male-qn-qingse', speed: 1.2, vol: 0.9, pitch: 1 },
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 }
    });
    expect(mmNative.mapLanguageToBoost('zh')).toBe('Chinese');
    expect(mmNative.buildEndpoint({ region: 'us-west', workspaceId: 'ws-1' }, mmNative.T2A_PATH))
      .toBe('https://api-uw.minimax.io/v1/t2a_v2?GroupId=ws-1');
  });

  it('wraps base64 PCM into WAV and supports region/workspace endpoint selection', async function () {
    const pcm = Buffer.alloc(640, 0x33);
    const s = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID,
      fx.minimaxNativeConfig({ region: 'us-west', workspaceId: 'ws-rokit', format: 'pcm', sampleRate: 24000 }), {
        queue: [{ response: fx.makeJsonResponse(200, makeMmNativeBody(pcm, { audio: pcm.toString('base64') })) }]
      });
    const result = await s.adapter.synthesize(mmNativeReq({ format: 'pcm', sampleRate: 24000 }));
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.providerMeta.pcmWrappedAsWav).toBe(true);
    expect(result.providerMeta.audioSource).toBe('base64');
    expect(s.transport.calls.request[0].url).toBe('https://api-uw.minimax.io/v1/t2a_v2?GroupId=ws-rokit');
  });

  it('downloads audio from URL responses and rejects download failures/format mismatch', async function () {
    const mp3 = fx.makeMp3(5);
    const url = 'https://oss.mock.invalid/minimax-native/audio.mp3?Expires=1';
    const s = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, makeMmNativeBody(mp3, { audio: url })), download: { ok: true, buffer: mp3, format: 'mp3' } }]
    });
    const result = await s.adapter.synthesize(mmNativeReq());
    expect(result.audio.buffer.equals(mp3)).toBe(true);
    expect(result.providerMeta.audioSource).toBe('url');
    expect(s.transport.calls.download[0].url).toBe(url);

    const dlFail = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, makeMmNativeBody(mp3, { audio: url })), download: { ok: false, buffer: Buffer.alloc(0) } }]
    });
    const errDl = await capture(dlFail.adapter.synthesize(mmNativeReq()));
    expect(errDl.code).toBe('protocol_error');
    expect(errDl.providerCode).toBe('invalid-audio-result');

    const wrongFormat = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, makeMmNativeBody(mp3, { audio: url })), download: { ok: true, buffer: fx.makeWav({ dataBytes: 1000 }), format: 'wav' } }]
    });
    const errFmt = await capture(wrongFormat.adapter.synthesize(mmNativeReq({ format: 'mp3' })));
    expect(errFmt.code).toBe('protocol_error');
    expect(errFmt.providerCode).toBe('audio-format-mismatch');
  });

  it('validates config/request parameters and rejects unsupported capabilities', async function () {
    const badCfg = mmNative.validateMinimaxNativeConfig(fx.minimaxNativeConfig({
      region: 'eu-west', voiceId: 'bad voice', format: 'ogg', sampleRate: 123, bitrate: 999, channel: 3,
      speed: 3, vol: 0, pitch: 30, emotion: 'excited', languageBoost: 'Klingon', apiKey: 'x'
    }));
    expect(badCfg.ok).toBe(false);
    const fields = badCfg.errors.map(function (e) { return e.field; });
    for (const f of ['region', 'voiceId', 'format', 'sampleRate', 'bitrate', 'channel', 'speed', 'vol', 'pitch', 'emotion', 'languageBoost', 'apiKey']) {
      expect(fields).toContain(f);
    }
    expect(mmNative.generateVoiceId()).toMatch(/^mmvoice_[0-9a-f]{16}$/);
    expect(mmNative.isValidCloneVoiceId('mmvoice_abcd1234')).toBe(true);
    expect(mmNative.isValidCloneVoiceId('mmclone_abcd1234')).toBe(true);
    expect(mmNative.isValidCloneVoiceId('voice_abcd1234')).toBe(true);
    expect(mmNative.isValidCloneVoiceId('bad-id')).toBe(false);
    expect(mmNative.isAllowedVoiceId('male-qn-qingse')).toBe(true);
    expect(mmNative.isAllowedVoiceId('mmvoice_abcd1234')).toBe(true);
    expect(mmNative.isAllowedVoiceId('not-a-voice')).toBe(false);

    const s = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), { queue: [] });
    expect((await capture(s.adapter.synthesize(mmNativeReq({ ssml: true })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(mmNativeReq({ timestamps: 'word' })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(mmNativeReq({ style: { x: 1 } })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(mmNativeReq({ modelId: 'bad-model' })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(mmNativeReq({ voiceId: 'not-a-voice' })))).code).toBe('invalid_request');
    expect((await capture(s.adapter.synthesize(mmNativeReq({ text: 'x'.repeat(10001) })))).code).toBe('invalid_request');
    expect(s.transport.calls.request.length).toBe(0);
  });

  it('maps MiniMax base_resp error codes and HTTP errors', async function () {
    const map = {
      1000: 'server_error',
      1001: 'timeout',
      1002: 'rate_limited',
      1004: 'auth_failed',
      1008: 'billing_required',
      1026: 'content_policy',
      1039: 'invalid_request',
      1041: 'rate_limited',
      1042: 'invalid_request',
      1045: 'rate_limited',
      2013: 'invalid_request'
    };
    for (const k of Object.keys(map)) {
      const err = await capture(Promise.resolve().then(function () {
        return mmNative.parseT2aResponse({ base_resp: { status_code: Number(k), status_msg: 'mock' }, data: { audio: '00' } }, 'req');
      }));
      expect(err.code).toBe(map[k]);
      expect(err.providerCode).toBe(k);
      expect(JSON.stringify(errors.toVoiceErrorJSON(err))).not.toContain(MOCK_KEY);
    }

    const httpAuth = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ response: fx.makeJsonResponse(401, { base_resp: { status_code: 1004, status_msg: 'bad key' } }) }]
    });
    expect((await capture(httpAuth.adapter.synthesize(mmNativeReq()))).code).toBe('auth_failed');

    const httpRate = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ response: fx.makeJsonResponse(429, { message: 'slow down' }) }]
    });
    expect((await capture(httpRate.adapter.synthesize(mmNativeReq()))).code).toBe('rate_limited');
  });

  it('handles invalid responses, audio format detection, timeout and cancellation', async function () {
    const missing = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, data: {} }) }]
    });
    expect((await capture(missing.adapter.synthesize(mmNativeReq()))).code).toBe('protocol_error');

    const badHex = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, makeMmNativeBody(fx.makeMp3(4), { audio: 'abc' })) }]
    });
    const errHex = await capture(badHex.adapter.synthesize(mmNativeReq()));
    expect(errHex.code).toBe('protocol_error');

    const wrongFormat = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ response: fx.makeJsonResponse(200, makeMmNativeBody(fx.makeWav({ dataBytes: 1000 }))) }]
    });
    const errFmt = await capture(wrongFormat.adapter.synthesize(mmNativeReq({ format: 'mp3' })));
    expect(errFmt.code).toBe('protocol_error');
    expect(errFmt.providerCode).toBe('audio-format-mismatch');

    const slow = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), {
      queue: [{ hang: true }], timeoutMs: 30
    });
    expect((await capture(slow.adapter.synthesize(mmNativeReq(), { timeoutMs: 30 }))).code).toBe('timeout');

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(mmNative.createMinimaxNativeProvider, mmNative.PROVIDER_ID, fx.minimaxNativeConfig(), { queue: [] });
    expect((await capture(cancelled.adapter.synthesize(mmNativeReq(), { signal: ctrl.signal }))).code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);
  });

  it('validates clone audio format, duration and size and requires explicit consent', async function () {
    const wav10 = fx.makeWavSeconds(10, 24000);
    const okWav = mmNative.validateCloneAudio(wav10, { fileName: 'ref.wav' });
    expect(okWav.ok).toBe(true);
    expect(okWav.value.format).toBe('wav');
    expect(okWav.value.durationMs).toBe(10000);

    const okM4a = mmNative.validateCloneAudio(fx.makeM4a(10000), { fileName: 'ref.m4a' });
    expect(okM4a.ok).toBe(true);
    expect(okM4a.value.format).toBe('m4a');

    const shortWav = fx.makeWavSeconds(1, 24000);
    const shortRes = mmNative.validateCloneAudio(shortWav, { fileName: 'short.wav' });
    expect(shortRes.ok).toBe(false);
    expect(shortRes.errors.some(function (e) { return e.field === 'durationMs'; })).toBe(true);

    const longM4a = fx.makeM4a(301000);
    const longRes = mmNative.validateCloneAudio(longM4a, { fileName: 'long.m4a' });
    expect(longRes.ok).toBe(false);
    expect(longRes.errors.some(function (e) { return e.field === 'durationMs'; })).toBe(true);

    const junk = mmNative.validateCloneAudio(Buffer.from('not audio at all'), { fileName: 'x.txt' });
    expect(junk.ok).toBe(false);
    expect(junk.errors.some(function (e) { return e.field === 'audio'; })).toBe(true);

    const oversizeRes = mmNative.validateCloneAudio(Buffer.alloc(mmNative.MAX_CLONE_BYTES + 1, 1), { fileName: 'big.bin' });
    expect(oversizeRes.ok).toBe(false);
    expect(oversizeRes.errors.some(function (e) { return e.message.indexOf('20 MB') >= 0; })).toBe(true);

    const backend = credentials.createMemoryBackend();
    const store = credentials.createVoiceCredentialStore({ backend: backend });
    await store.setApiKey(mmNative.PROVIDER_ID, MOCK_KEY);
    const transport = fx.createMockTransport([]);
    const errConsent = await capture(mmNative.cloneVoice({
      credentialStore: store, httpClient: transport, config: fx.minimaxNativeConfig(),
      audioBuffer: wav10, fileName: 'ref.wav', consent: false
    }));
    expect(errConsent.code).toBe('invalid_request');
    expect(errConsent.providerCode).toBe('clone-consent-required');

    const errAudio = await capture(mmNative.cloneVoice({
      credentialStore: store, httpClient: transport, config: fx.minimaxNativeConfig(),
      audioBuffer: shortWav, fileName: 'short.wav', consent: true
    }));
    expect(errAudio.code).toBe('invalid_request');
    expect(errAudio.providerCode).toBe('invalid-clone-audio');
    expect(transport.calls.request.length).toBe(0);
  });

  it('uploads and creates a clone voice, records only metadata, and maps clone errors', async function () {
    const wav10 = fx.makeWavSeconds(10, 24000);
    const backend = credentials.createMemoryBackend();
    const store = credentials.createVoiceCredentialStore({ backend: backend });
    await store.setApiKey(mmNative.PROVIDER_ID, MOCK_KEY);
    const transport = fx.createMockTransport([
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, file_id: 'file-clone-1' }) },
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, voice_id: 'mmvoice_returned1' }) }
    ]);
    const result = await mmNative.cloneVoice({
      credentialStore: store, httpClient: transport, config: fx.minimaxNativeConfig(),
      audioBuffer: wav10, fileName: 'my ref.wav', consent: true, displayName: '我的旁白'
    });
    expect(result.providerId).toBe('minimax-native');
    expect(result.voiceId).toBe('mmvoice_returned1');
    expect(result.fileId).toBe('file-clone-1');
    expect(result.format).toBe('wav');
    expect(result.durationMs).toBe(10000);
    expect(transport.calls.request.length).toBe(2);
    expect(transport.calls.request[0].url).toBe('https://api.minimax.io/v1/files/upload');
    expect(transport.calls.request[0].headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(transport.calls.request[0].body.toString('utf8')).toContain('name="purpose"');
    expect(transport.calls.request[0].body.toString('utf8')).toContain('voice_clone');
    expect(transport.calls.request[0].body.toString('utf8')).toContain('filename="my_ref.wav"');
    expect(transport.calls.request[1].url).toBe('https://api.minimax.io/v1/voice_clone');
    const cloneBody = JSON.parse(transport.calls.request[1].body.toString('utf8'));
    expect(cloneBody.file_id).toBe('file-clone-1');
    expect(cloneBody.model).toBe('speech-2.8-hd');
    expect(cloneBody.voice_id).toMatch(/^mmvoice_[0-9a-f]{16}$/);

    const generatedTransport = fx.createMockTransport([
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, file_id: 'file-clone-2' }) },
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, voice_id: 'mmvoice_generated99' }) }
    ]);
    const gen = await mmNative.cloneVoice({
      credentialStore: store, httpClient: generatedTransport, config: fx.minimaxNativeConfig(),
      audioBuffer: wav10, fileName: 'ref.wav', consent: true
    });
    const genBody = JSON.parse(generatedTransport.calls.request[1].body.toString('utf8'));
    expect(genBody.voice_id).toMatch(/^mmvoice_[0-9a-f]{16}$/);
    expect(gen.voiceId).toBe('mmvoice_generated99');

    const badIdTransport = fx.createMockTransport([]);
    const errId = await capture(mmNative.cloneVoice({
      credentialStore: store, httpClient: badIdTransport, config: fx.minimaxNativeConfig(),
      audioBuffer: wav10, fileName: 'ref.wav', consent: true, voiceId: 'bad-voice-id'
    }));
    expect(errId.code).toBe('invalid_request');
    expect(errId.providerCode).toBe('invalid-voice-id');

    const uploadAuthTransport = fx.createMockTransport([
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 1004, status_msg: 'bad key' } }) }
    ]);
    const errUpload = await capture(mmNative.cloneVoice({
      credentialStore: store, httpClient: uploadAuthTransport, config: fx.minimaxNativeConfig(),
      audioBuffer: wav10, fileName: 'ref.wav', consent: true
    }));
    expect(errUpload.code).toBe('auth_failed');
    expect(JSON.stringify(errors.toVoiceErrorJSON(errUpload))).not.toContain(MOCK_KEY);

    const cloneRateTransport = fx.createMockTransport([
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, file_id: 'f2' }) },
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 1041, status_msg: 'rate limit' } }) }
    ]);
    const errClone = await capture(mmNative.cloneVoice({
      credentialStore: store, httpClient: cloneRateTransport, config: fx.minimaxNativeConfig(),
      audioBuffer: wav10, fileName: 'ref.wav', consent: true
    }));
    expect(errClone.code).toBe('rate_limited');
  });
});

describe('Provider expansion · DeepSeek TTS', function () {
  it('synthesizes WAV from the binary stream response with Bearer auth', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const s = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), {
      queue: [{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]
    });
    const result = await s.adapter.synthesize(deepseekReq());
    expect(result.status).toBe('complete');
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.buffer.equals(wav)).toBe(true);
    const call = s.transport.calls.request[0];
    expect(call.url).toBe('https://api.deepseek.com/v1/tools/tts');
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(call.headers.Accept).toBe('audio/wav');
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body).toEqual({ text: '你好，这是 DeepSeek 测试。', voice_id: 'stella', format: 'wav', filter_markdown: true });
  });

  it('wraps PCM into WAV and validates config/request parameters', async function () {
    const pcm = Buffer.alloc(480, 0x44);
    const s = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), {
      queue: [{ response: fx.makeRawResponse(200, pcm, 'application/octet-stream') }]
    });
    const wrapped = await s.adapter.synthesize(deepseekReq({ format: 'pcm', voiceId: 'tide' }));
    expect(wrapped.audio.format).toBe('wav');
    expect(wrapped.audio.mime).toBe('audio/wav');
    expect(wrapped.providerMeta.pcmWrappedAsWav).toBe(true);
    expect(wrapped.providerMeta.filterMarkdown).toBe(true);
    expect(JSON.parse(s.transport.calls.request[0].body.toString('utf8')).voice_id).toBe('tide');
    expect(s.transport.calls.request[0].headers.Accept).toBe('audio/pcm');
    expect(wrapped.providerMeta.contentStreaming).toBe(false);
    expect(wrapped.providerMeta.transport).toBe('http-whole-response');

    const badCfg = deepseek.validateDeepseekConfig(fx.deepseekConfig({ voiceId: 'alloy', format: 'mp3', sampleRate: 16000, filterMarkdown: 'yes' }));
    expect(badCfg.ok).toBe(false);
    expect(badCfg.errors.map(function (e) { return e.field; }).sort()).toEqual(['filterMarkdown', 'format', 'sampleRate', 'voiceId']);

    const s2 = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), { queue: [] });
    expect((await capture(s2.adapter.synthesize(deepseekReq({ rate: 1.1 })))).code).toBe('unsupported_capability');
    expect((await capture(s2.adapter.synthesize(deepseekReq({ ssml: true })))).code).toBe('unsupported_capability');
    expect((await capture(s2.adapter.synthesize(deepseekReq({ timestamps: 'sentence' })))).code).toBe('unsupported_capability');
    expect((await capture(s2.adapter.synthesize(deepseekReq({ style: { x: 1 } })))).code).toBe('unsupported_capability');
    expect((await capture(s2.adapter.synthesize(deepseekReq({ instruction: 'whisper' })))).code).toBe('unsupported_capability');
    expect((await capture(s2.adapter.synthesize(deepseekReq({ language: 'zh-CN' })))).code).toBe('unsupported_capability');
    expect((await capture(s2.adapter.synthesize(deepseekReq({ text: 'x'.repeat(10001) })))).code).toBe('invalid_request');
    expect(s2.transport.calls.request.length).toBe(0);
  });

  it('maps 401/429/503/504 and credential errors without leaking keys', async function () {
    const cases = [
      [401, 'auth_failed'],
      [429, 'rate_limited'],
      [503, 'server_error'],
      [504, 'timeout']
    ];
    for (const c of cases) {
      const s = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), {
        queue: [{ response: fx.makeJsonResponse(c[0], { error: { message: 'mock error' } }) }]
      });
      const err = await capture(s.adapter.synthesize(deepseekReq()));
      expect(err.code).toBe(c[1]);
      expect(JSON.stringify(errors.toVoiceErrorJSON(err))).not.toContain(MOCK_KEY);
    }
    const noKey = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), { key: null, queue: [] });
    expect((await capture(noKey.adapter.synthesize(deepseekReq()))).code).toBe('auth_required');
  });

  it('reports partial_audio_failed after audio bytes began, and invalid audio/network/timeout/cancel', async function () {
    const notAudio = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.from('this is not audio data'), 'audio/wav') }]
    });
    const errPartial = await capture(notAudio.adapter.synthesize(deepseekReq()));
    expect(errPartial.code).toBe('partial_audio_failed');
    expect(errPartial.originalCode).toBe('protocol_error');
    expect(errPartial.retryable).toBe(false);

    const empty = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), {
      queue: [{ response: fx.makeRawResponse(200, Buffer.alloc(0), 'audio/wav') }]
    });
    expect((await capture(empty.adapter.synthesize(deepseekReq()))).code).toBe('protocol_error');

    const mp3Bytes = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), {
      queue: [{ response: fx.makeRawResponse(200, fx.makeMp3(4), 'audio/mpeg') }]
    });
    const errFmt = await capture(mp3Bytes.adapter.synthesize(deepseekReq({ format: 'wav' })));
    expect(errFmt.code).toBe('partial_audio_failed');
    expect(errFmt.originalCode).toBe('protocol_error');

    const netErr = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    const network = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), {
      queue: [{ requestError: netErr }]
    });
    expect((await capture(network.adapter.synthesize(deepseekReq()))).code).toBe('network_error');

    const slow = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), {
      queue: [{ hang: true }], timeoutMs: 30
    });
    expect((await capture(slow.adapter.synthesize(deepseekReq(), { timeoutMs: 30 }))).code).toBe('timeout');

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setup(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, fx.deepseekConfig(), { queue: [] });
    expect((await capture(cancelled.adapter.synthesize(deepseekReq(), { signal: ctrl.signal }))).code).toBe('cancelled');
    expect(cancelled.transport.calls.request.length).toBe(0);
  });
});
