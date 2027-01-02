'use strict';

// M4 Group A offline mock tests for the three online TTS adapters:
// OpenAI GPT (Realtime content TTS), DeepSeek TTS and Google Gemini TTS.
// No real endpoint, credential or billing call is ever made.

const { EventEmitter } = require('events');
const credentials = require('../electron/voice/credentials');
const openai = require('../electron/voice/providers/openai-gpt-tts');
const deepseek = require('../electron/voice/providers/deepseek-tts');
const gemini = require('../electron/voice/providers/gemini-tts');

const KEY = 'mock-m4-group-a-key-0123456789abcdef';

async function capture(p) {
  try { await p; } catch (e) { return e; }
  throw new Error('expected promise rejection');
}

function jsonResponse(statusCode, obj, headers) {
  return {
    statusCode: statusCode === undefined ? 200 : statusCode,
    headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
    body: Buffer.from(JSON.stringify(obj === undefined ? {} : obj), 'utf8'),
    url: 'https://mock.invalid/',
    attempts: 1
  };
}

function rawResponse(statusCode, buf, contentType, headers) {
  return {
    statusCode: statusCode === undefined ? 200 : statusCode,
    headers: Object.assign({ 'content-type': contentType || 'application/octet-stream' }, headers || {}),
    body: Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf || ''), 'utf8'),
    url: 'https://mock.invalid/',
    attempts: 1
  };
}

function createHttpMock(queue) {
  const items = (queue || []).slice();
  const calls = [];
  return {
    calls: calls,
    request: async function (opts) {
      calls.push(opts);
      const item = items.shift();
      if (!item) throw new Error('mock http transport: unexpected request');
      if (item.hang) return new Promise(function () { /* never resolves */ });
      if (item.requestError) throw item.requestError;
      return item.response;
    }
  };
}

function makeWav(dataBytes, sampleRate) {
  const sr = sampleRate || 24000;
  const data = Buffer.alloc(dataBytes, 0x33);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sr, 24);
  h.writeUInt32LE(sr * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

function geminiConfig(overrides) {
  return Object.assign({
    region: 'global', workspaceId: '', modelId: 'gemini-3.8-flash-tts',
    voiceId: 'Kore', format: 'wav', sampleRate: 24000
  }, overrides || {});
}
function geminiReq(overrides) {
  return Object.assign({
    workflow: 'contentTts', providerId: gemini.PROVIDER_ID, modelId: 'gemini-3.8-flash-tts',
    voiceId: 'Kore', text: '你好，这是 Gemini 测试。', format: 'wav', sampleRate: 24000
  }, overrides || {});
}
function geminiSuccessAudio(buf, mimeType, extra) {
  const obj = {
    candidates: [{
      content: { parts: [{ inlineData: { mimeType: mimeType || 'audio/wav', data: buf.toString('base64') } }] },
      finishReason: 'STOP'
    }],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 20, totalTokenCount: 25 }
  };
  return Object.assign(obj, extra || {});
}

function deepseekConfig(overrides) {
  return Object.assign({
    region: 'global', workspaceId: '', modelId: 'deepseek-tts',
    voiceId: 'stella', format: 'wav', sampleRate: 24000, filterMarkdown: true
  }, overrides || {});
}
function deepseekReq(overrides) {
  return Object.assign({
    workflow: 'contentTts', providerId: deepseek.PROVIDER_ID, modelId: 'deepseek-tts',
    voiceId: 'stella', text: '你好，这是 DeepSeek 测试。', format: 'wav', sampleRate: 24000
  }, overrides || {});
}

function openaiConfig(overrides) {
  return Object.assign({
    region: 'global', workspaceId: '', modelId: 'gpt-realtime-2.1-mini',
    voiceId: 'marin', format: 'wav', sampleRate: 24000, speed: 1
  }, overrides || {});
}
function openaiReq(overrides) {
  return Object.assign({
    workflow: 'contentTts', providerId: openai.PROVIDER_ID, modelId: 'gpt-realtime-2.1-mini',
    voiceId: 'marin', text: '你好，这是 OpenAI GPT 测试。', format: 'wav', sampleRate: 24000
  }, overrides || {});
}

async function setupHttp(createProvider, providerId, config, opts) {
  const o = opts || {};
  const backend = credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({ backend: backend });
  if (o.key !== null) await store.setApiKey(providerId, o.key || KEY);
  const transport = createHttpMock(o.queue || []);
  const binding = { workspaceId: config.workspaceId || '', region: config.region };
  const provider = createProvider({
    credentialStore: store, httpClient: transport, binding: binding,
    config: config, timeoutMs: o.timeoutMs
  });
  const adapter = provider.createContentAdapter();
  return { provider: provider, adapter: adapter, transport: transport };
}

function createFakeWs(handler) {
  const requests = [];
  const connections = [];
  function factory(opts) {
    requests.push(opts);
    const conn = new EventEmitter();
    conn.sent = [];
    conn.closed = false;
    conn.close = function (code) {
      if (conn.closed) return;
      conn.closed = true;
      conn.emit('close', code || 1000, '');
    };
    conn.send = function (text) {
      const ev = JSON.parse(text);
      conn.sent.push(ev);
      handler(ev, conn);
    };
    connections.push(conn);
    process.nextTick(function () { conn.emit('open'); });
    return conn;
  }
  factory.requests = requests;
  factory.connections = connections;
  return factory;
}

function openaiOkHandler(server) {
  const s = server || {};
  return function (ev, conn) {
    if (ev.type === 'session.update') {
      conn.emit('message', JSON.stringify({ type: 'session.updated', session: { id: 'sess_mock', type: 'realtime' } }));
      return;
    }
    if (ev.type === 'conversation.item.create') return;
    if (ev.type === 'response.create') {
      const rid = s.responseId || 'resp_mock_m4';
      conn.emit('message', JSON.stringify({ type: 'response.created', response: { id: rid, status: 'in_progress' } }));
      for (const chunk of (s.chunks || [])) {
        conn.emit('message', JSON.stringify({ type: 'response.output_audio.delta', response_id: rid, delta: chunk.toString('base64') }));
      }
      conn.emit('message', JSON.stringify({ type: 'response.output_audio.done', response_id: rid }));
      conn.emit('message', JSON.stringify({
        type: 'response.done',
        response: { id: rid, status: 'completed', usage: s.usage || { input_tokens: 5, output_tokens: 10, total_tokens: 15 } }
      }));
    }
  };
}

async function setupOpenai(config, opts) {
  const o = opts || {};
  const backend = credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({ backend: backend });
  if (o.key !== null) await store.setApiKey(openai.PROVIDER_ID, o.key || KEY);
  const factory = createFakeWs(o.handler || openaiOkHandler(o.server || {}));
  const binding = { workspaceId: config.workspaceId || '', region: config.region };
  const provider = openai.createOpenaiGptTtsProvider({
    credentialStore: store, webSocketFactory: factory, binding: binding,
    config: config, timeoutMs: o.timeoutMs
  });
  const adapter = provider.createContentAdapter();
  return { provider: provider, adapter: adapter, factory: factory };
}

describe('M4 Group A · OpenAI GPT Realtime content TTS', function () {
  it('connects with Bearer auth, sends official GA events and parses PCM deltas into WAV', async function () {
    const pcmA = Buffer.alloc(480, 0x21);
    const pcmB = Buffer.alloc(1024, 0x42);
    const s = await setupOpenai(openaiConfig({ voiceId: 'coral', speed: 1.25 }), {
      server: { responseId: 'resp_m4_1', chunks: [pcmA, pcmB], usage: { input_tokens: 9, output_tokens: 20, total_tokens: 29 } }
    });
    const result = await s.adapter.synthesize(openaiReq({ voiceId: 'coral', text: '你好，OpenAI GPT。' }));

    expect(s.factory.requests.length).toBe(1);
    const req = s.factory.requests[0];
    expect(req.url).toBe('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
    expect(req.headers.Authorization).toBe('Bearer ' + KEY);

    const conn = s.factory.connections[0];
    expect(conn.sent.map(function (e) { return e.type; }))
      .toEqual(['session.update', 'conversation.item.create', 'response.create']);
    expect(conn.sent[0]).toEqual({
      type: 'session.update',
      session: {
        type: 'realtime',
        output_modalities: ['audio'],
        audio: { output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'coral', speed: 1.25 } },
        instructions: openai.DEFAULT_TTS_INSTRUCTION
      }
    });
    expect(openai.DEFAULT_TTS_INSTRUCTION).toBe('Read the supplied text aloud exactly as written.');
    expect(conn.sent[1]).toEqual({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好，OpenAI GPT。' }] }
    });
    expect(conn.sent[2]).toEqual({ type: 'response.create', response: { output_modalities: ['audio'] } });

    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('openai-gpt');
    expect(result.modelId).toBe('gpt-realtime-2.1-mini');
    expect(result.voiceId).toBe('coral');
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.sampleRate).toBe(24000);
    expect(result.audio.channels).toBe(1);
    expect(result.audio.buffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(result.audio.buffer.length).toBe(44 + pcmA.length + pcmB.length);
    expect(result.providerMeta.wrappedAsWav).toBe(true);
    expect(result.providerMeta.sourcePcmWrappedAsWav).toBe(true);
    expect(result.usage).toEqual({ inputTokens: 9, outputTokens: 20, totalTokens: 29 });
    expect(result.providerRequestId).toBe('resp_m4_1');
  });

  it('keeps caller instructions, wraps pcm output and rejects unsupported parameters', async function () {
    const pcm = Buffer.alloc(512, 0x55);
    const s = await setupOpenai(openaiConfig({ voiceId: 'cedar', format: 'pcm', instruction: '温柔一些' }), {
      server: { chunks: [pcm] }
    });
    const result = await s.adapter.synthesize(openaiReq({ voiceId: 'cedar', format: 'pcm' }));
    expect(s.factory.connections[0].sent[0].session.instructions).toBe('温柔一些');
    expect(result.audio.format).toBe('wav');
    expect(result.providerMeta.pcmWrappedAsWav).toBe(true);

    const s2 = await setupOpenai(openaiConfig({}), {});
    const badModel = await capture(s2.adapter.synthesize(openaiReq({ modelId: 'gpt-4o-mini-tts' })));
    expect(badModel.code).toBe('unsupported_capability');
    const badVoice = await capture(s2.adapter.synthesize(openaiReq({ voiceId: 'fable' })));
    expect(badVoice.code).toBe('invalid_request');
    expect(badVoice.providerCode).toBe('invalid-config');
    const badProvider = await capture(s2.adapter.synthesize(openaiReq({ providerId: 'deepseek' })));
    expect(badProvider.code).toBe('invalid_request');
    const badRate = await capture(s2.adapter.synthesize(openaiReq({ rate: 2.0 })));
    expect(badRate.code).toBe('invalid_request');
    const badPitch = await capture(s2.adapter.synthesize(openaiReq({ pitch: 1 })));
    expect(badPitch.code).toBe('unsupported_capability');
    expect(s2.factory.requests.length).toBe(0);

    const badConfig = openai.validateOpenaiGptConfig(openaiConfig({ speed: 0.2, format: 'mp3', sampleRate: 16000 }));
    expect(badConfig.ok).toBe(false);
    expect(openai.validateOpenaiGptConfig(openaiConfig({ instruction: 'x'.repeat(1001) })).ok).toBe(false);
  });

  it('maps Realtime server error events without leaking the API key', async function () {
    const authHandler = function (ev, conn) {
      if (ev.type === 'session.update') {
        conn.emit('message', JSON.stringify({
          type: 'error',
          error: { type: 'authentication_error', code: 'invalid_api_key', message: 'Incorrect API key ' + KEY }
        }));
      }
    };
    const auth = await setupOpenai(openaiConfig({}), { handler: authHandler });
    const errAuth = await capture(auth.adapter.synthesize(openaiReq()));
    expect(errAuth.code).toBe('auth_failed');
    expect(errAuth.providerId).toBe('openai-gpt');
    expect(String(errAuth.message)).not.toContain(KEY);

    const rateHandler = function (ev, conn) {
      if (ev.type === 'session.update') {
        conn.emit('message', JSON.stringify({
          type: 'error',
          error: { type: 'rate_limit_error', code: 'rate_limit_exceeded', message: 'slow down' }
        }));
      }
    };
    const rate = await setupOpenai(openaiConfig({}), { handler: rateHandler });
    expect((await capture(rate.adapter.synthesize(openaiReq()))).code).toBe('rate_limited');

    const failedHandler = function (ev, conn) {
      if (ev.type === 'session.update') {
        conn.emit('message', JSON.stringify({ type: 'session.updated', session: { id: 's', type: 'realtime' } }));
      } else if (ev.type === 'response.create') {
        conn.emit('message', JSON.stringify({
          type: 'response.done',
          response: { id: 'r1', status: 'failed', status_details: { error: { code: 'server_error', message: 'boom' } } }
        }));
      }
    };
    const failed = await setupOpenai(openaiConfig({}), { handler: failedHandler });
    expect((await capture(failed.adapter.synthesize(openaiReq()))).code).toBe('server_error');
  });

  it('handles timeout, cancellation, missing key and incomplete audio', async function () {
    const hang = await setupOpenai(openaiConfig({}), { handler: function () {}, timeoutMs: 30 });
    expect((await capture(hang.adapter.synthesize(openaiReq(), { timeoutMs: 30 }))).code).toBe('timeout');

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setupOpenai(openaiConfig({}), {});
    expect((await capture(cancelled.adapter.synthesize(openaiReq(), { signal: ctrl.signal }))).code).toBe('cancelled');
    expect(cancelled.factory.requests.length).toBe(0);

    const noKey = await setupOpenai(openaiConfig({}), { key: null });
    expect((await capture(noKey.adapter.synthesize(openaiReq()))).code).toBe('auth_required');

    const silentHandler = function (ev, conn) {
      if (ev.type === 'session.update') {
        conn.emit('message', JSON.stringify({ type: 'session.updated', session: { id: 's', type: 'realtime' } }));
      } else if (ev.type === 'response.create') {
        conn.emit('message', JSON.stringify({ type: 'response.output_audio.done' }));
        conn.emit('message', JSON.stringify({ type: 'response.done', response: { id: 'r2', status: 'completed' } }));
      }
    };
    const silent = await setupOpenai(openaiConfig({}), { handler: silentHandler });
    const err = await capture(silent.adapter.synthesize(openaiReq()));
    expect(err.code).toBe('protocol_error');
    expect(err.providerCode).toBe('invalid-audio-result');
  });
});

describe('M4 Group A · DeepSeek TTS', function () {
  it('posts the official JSON body to /v1/tools/tts with Bearer auth and returns WAV bytes', async function () {
    const wav = makeWav(4800);
    const s = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), {
      queue: [{ response: rawResponse(200, wav, 'audio/wav', { 'content-length': String(wav.length) }) }]
    });
    const result = await s.adapter.synthesize(deepseekReq());
    expect(result.status).toBe('complete');
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.buffer.equals(wav)).toBe(true);
    expect(result.providerMeta.filterMarkdown).toBe(true);
    expect(result.providerMeta.transport).toBe('http-whole-response');

    const call = s.transport.calls[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://api.deepseek.com/v1/tools/tts');
    expect(call.headers.Authorization).toBe('Bearer ' + KEY);
    expect(call.headers['Content-Type']).toBe('application/json');
    expect(call.headers.Accept).toBe('audio/wav');
    expect(JSON.parse(call.body.toString('utf8'))).toEqual({
      text: '你好，这是 DeepSeek 测试。', voice_id: 'stella', format: 'wav', filter_markdown: true
    });
  });

  it('requests pcm with tide/voice options and wraps raw PCM into WAV', async function () {
    const pcm = Buffer.alloc(480, 0x44);
    const s = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig({ filterMarkdown: false }), {
      queue: [{ response: rawResponse(200, pcm, 'application/octet-stream') }]
    });
    const wrapped = await s.adapter.synthesize(deepseekReq({ format: 'pcm', voiceId: 'tide' }));
    expect(wrapped.audio.format).toBe('wav');
    expect(wrapped.audio.mime).toBe('audio/wav');
    expect(wrapped.providerMeta.pcmWrappedAsWav).toBe(true);
    expect(wrapped.providerMeta.filterMarkdown).toBe(false);
    const call = s.transport.calls[0];
    expect(call.headers.Accept).toBe('audio/pcm');
    expect(JSON.parse(call.body.toString('utf8')).voice_id).toBe('tide');
    expect(JSON.parse(call.body.toString('utf8')).format).toBe('pcm');
    expect(JSON.parse(call.body.toString('utf8')).filter_markdown).toBe(false);
  });

  it('counts Chinese characters as two billed characters for the 10,000 limit', async function () {
    const wav = makeWav(240);
    const ok = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), {
      queue: [{ response: rawResponse(200, wav, 'audio/wav') }]
    });
    const okResult = await ok.adapter.synthesize(deepseekReq({ text: '中'.repeat(5000) }));
    expect(okResult.status).toBe('complete');

    const tooLong = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), { queue: [] });
    const err = await capture(tooLong.adapter.synthesize(deepseekReq({ text: '中'.repeat(5001) })));
    expect(err.code).toBe('invalid_request');
    expect(err.providerCode).toBe('text-too-long');
    expect(tooLong.transport.calls.length).toBe(0);

    const asciiTooLong = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), { queue: [] });
    expect((await capture(asciiTooLong.adapter.synthesize(deepseekReq({ text: 'x'.repeat(10001) })))).code).toBe('invalid_request');
    expect(asciiTooLong.transport.calls.length).toBe(0);
  });

  it('rejects unsupported voices, models, formats and capabilities before any request', async function () {
    const s = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), { queue: [] });
    expect((await capture(s.adapter.synthesize(deepseekReq({ modelId: 'deepseek-chat' })))).code).toBe('unsupported_capability');
    const badVoice = await capture(s.adapter.synthesize(deepseekReq({ voiceId: 'alloy' })));
    expect(badVoice.code).toBe('invalid_request');
    expect((await capture(s.adapter.synthesize(deepseekReq({ format: 'mp3' })))).code).toBe('invalid_request');
    expect((await capture(s.adapter.synthesize(deepseekReq({ sampleRate: 16000 })))).code).toBe('invalid_request');
    expect((await capture(s.adapter.synthesize(deepseekReq({ rate: 1.1 })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(deepseekReq({ ssml: true })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(deepseekReq({ instruction: 'whisper' })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(deepseekReq({ language: 'zh-CN' })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(deepseekReq({ providerId: 'openai-gpt' })))).code).toBe('invalid_request');
    expect(s.transport.calls.length).toBe(0);
  });

  it('maps HTTP errors and content review, and detects truncated responses', async function () {
    const cases = [[401, 'auth_failed'], [429, 'rate_limited'], [503, 'server_error'], [504, 'timeout'], [400, 'invalid_request']];
    for (const c of cases) {
      const s = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), {
        queue: [{ response: jsonResponse(c[0], { error: { message: 'mock error' } }) }]
      });
      const err = await capture(s.adapter.synthesize(deepseekReq()));
      expect(err.code, String(c[0])).toBe(c[1]);
      expect(JSON.stringify(err)).not.toContain(KEY);
    }

    const risk = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), {
      queue: [{ response: rawResponse(400, Buffer.from('{"error":{"message":"Content Exists Risk"}}'), 'application/json') }]
    });
    const errRisk = await capture(risk.adapter.synthesize(deepseekReq()));
    expect(errRisk.code).toBe('content_policy');
    expect(errRisk.providerCode).toBe('content-exists-risk');

    const wav = makeWav(480);
    const truncated = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), {
      queue: [{ response: rawResponse(200, wav, 'audio/wav', { 'content-length': String(wav.length + 256) }) }]
    });
    const errTrunc = await capture(truncated.adapter.synthesize(deepseekReq()));
    expect(errTrunc.code).toBe('partial_audio_failed');
    expect(errTrunc.originalCode).toBe('network_error');
    expect(errTrunc.providerCode).toBe('response-truncated');
    expect(errTrunc.retryable).toBe(false);

    const truncatedEmpty = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), {
      queue: [{ response: rawResponse(200, Buffer.alloc(0), 'audio/wav', { 'content-length': '100' }) }]
    });
    expect((await capture(truncatedEmpty.adapter.synthesize(deepseekReq()))).code).toBe('network_error');
  });

  it('handles invalid audio, timeout, cancellation and missing key', async function () {
    const notAudio = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), {
      queue: [{ response: rawResponse(200, Buffer.from('this is not audio data'), 'audio/wav') }]
    });
    const errPartial = await capture(notAudio.adapter.synthesize(deepseekReq()));
    expect(errPartial.code).toBe('partial_audio_failed');
    expect(errPartial.originalCode).toBe('protocol_error');

    const slow = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), {
      queue: [{ hang: true }], timeoutMs: 30
    });
    expect((await capture(slow.adapter.synthesize(deepseekReq(), { timeoutMs: 30 }))).code).toBe('timeout');

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), { queue: [] });
    expect((await capture(cancelled.adapter.synthesize(deepseekReq(), { signal: ctrl.signal }))).code).toBe('cancelled');
    expect(cancelled.transport.calls.length).toBe(0);

    const noKey = await setupHttp(deepseek.createDeepseekTtsProvider, deepseek.PROVIDER_ID, deepseekConfig(), { key: null, queue: [] });
    expect((await capture(noKey.adapter.synthesize(deepseekReq()))).code).toBe('auth_required');
  });
});

describe('M4 Group A · Google Gemini TTS', function () {
  it('uses the official 3.8 generateContent shape with speechMetadata style and WAV unary response', async function () {
    const wav = makeWav(4800);
    const s = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: jsonResponse(200, geminiSuccessAudio(wav, 'audio/wav')) }]
    });
    const result = await s.adapter.synthesize(geminiReq({ instruction: 'cheerful and friendly' }));
    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('google-gemini');
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.buffer.equals(wav)).toBe(true);
    expect(result.providerMeta.synthIdWatermark).toBe(true);
    expect(result.providerMeta.styleApplied).toBe(true);
    expect(result.usage).toEqual({ inputTokens: 5, outputTokens: 20, totalTokens: 25 });

    const call = s.transport.calls[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent');
    expect(call.headers['x-goog-api-key']).toBe(KEY);
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore');
    expect(body.generationConfig.responseFormat).toBeUndefined();
    expect(body.contents[0].role).toBe('user');
    expect(body.contents[0].parts[0].text).toBe('你好，这是 Gemini 测试。');
    expect(body.contents[0].parts[0].speechMetadata).toEqual({ style: 'cheerful and friendly' });
  });

  it('requests AUDIO_L16 PCM explicitly and wraps the stream into WAV', async function () {
    const pcm = Buffer.alloc(512, 0x22);
    const s = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig({ format: 'pcm' }), {
      queue: [{ response: jsonResponse(200, geminiSuccessAudio(pcm, 'audio/l16;codec=pcm;rate=24000')) }]
    });
    const result = await s.adapter.synthesize(geminiReq({
      modelId: 'gemini-3.8-flash-lite-tts', format: 'pcm', instruction: '用温柔的语气'
    }));
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.buffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(result.audio.buffer.length).toBe(44 + pcm.length);
    expect(result.providerMeta.pcmWrappedAsWav).toBe(true);
    expect(result.providerMeta.responseFormat).toBe('AUDIO_L16');
    const call = s.transport.calls[0];
    expect(call.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent');
    const body = JSON.parse(call.body.toString('utf8'));
    expect(body.generationConfig.responseFormat).toEqual({ audio: { mimeType: 'AUDIO_L16' } });
    expect(body.contents[0].parts[0].text).toBe('你好，这是 Gemini 测试。');
    expect(body.contents[0].parts[0].text).not.toContain('用温柔的语气');
    expect(body.contents[0].parts[0].speechMetadata).toEqual({ style: '用温柔的语气' });
  });

  it('omits speechMetadata when no style instruction is provided and validates unsupported requests', async function () {
    const wav = makeWav(240);
    const ok = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: jsonResponse(200, geminiSuccessAudio(wav, 'audio/wav')) }]
    });
    await ok.adapter.synthesize(geminiReq());
    const okBody = JSON.parse(ok.transport.calls[0].body.toString('utf8'));
    expect(okBody.contents[0].parts[0].speechMetadata).toBeUndefined();

    const s = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), { queue: [] });
    expect((await capture(s.adapter.synthesize(geminiReq({ modelId: 'gemini-2.5-flash-preview-tts' })))).code).toBe('unsupported_capability');
    const badVoice = await capture(s.adapter.synthesize(geminiReq({ voiceId: 'Nova' })));
    expect(badVoice.code).toBe('invalid_request');
    expect(badVoice.providerCode).toBe('invalid-config');
    expect((await capture(s.adapter.synthesize(geminiReq({ providerId: 'deepseek' })))).code).toBe('invalid_request');
    expect((await capture(s.adapter.synthesize(geminiReq({ sampleRate: 16000 })))).code).toBe('invalid_request');
    expect((await capture(s.adapter.synthesize(geminiReq({ rate: 1.1 })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(geminiReq({ style: { tone: 'happy' } })))).code).toBe('unsupported_capability');
    expect((await capture(s.adapter.synthesize(geminiReq({ language: 'zh-CN' })))).code).toBe('unsupported_capability');
    expect(s.transport.calls.length).toBe(0);
  });

  it('maps auth, API-key, rate, server, content-policy and protocol failures', async function () {
    const auth = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: jsonResponse(401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'API key not valid ' + KEY } }) }]
    });
    const errAuth = await capture(auth.adapter.synthesize(geminiReq()));
    expect(errAuth.code).toBe('auth_failed');
    expect(String(errAuth.message)).not.toContain(KEY);

    const badKey = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: jsonResponse(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } }) }]
    });
    expect((await capture(badKey.adapter.synthesize(geminiReq()))).code).toBe('auth_failed');

    const rate = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: jsonResponse(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota' } }) }]
    });
    expect((await capture(rate.adapter.synthesize(geminiReq()))).code).toBe('rate_limited');

    const errorIn200 = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: jsonResponse(200, { error: { status: 'UNAVAILABLE', message: 'busy' } }) }]
    });
    expect((await capture(errorIn200.adapter.synthesize(geminiReq()))).code).toBe('server_error');

    const blocked = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: jsonResponse(200, { candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] }) }]
    });
    const errBlocked = await capture(blocked.adapter.synthesize(geminiReq()));
    expect(errBlocked.code).toBe('content_policy');
    expect(errBlocked.providerCode).toBe('SAFETY');

    const badJson = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: rawResponse(200, 'not-json', 'application/json') }]
    });
    expect((await capture(badJson.adapter.synthesize(geminiReq()))).code).toBe('protocol_error');

    const missing = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: jsonResponse(200, { candidates: [{ content: { parts: [{ text: 'no audio' }] } }] }) }]
    });
    expect((await capture(missing.adapter.synthesize(geminiReq()))).code).toBe('protocol_error');

    const wavOut = makeWav(240);
    const wrongPcm = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ response: jsonResponse(200, geminiSuccessAudio(wavOut, 'audio/wav')) }]
    });
    const errPcm = await capture(wrongPcm.adapter.synthesize(geminiReq({ format: 'pcm' })));
    expect(errPcm.code).toBe('protocol_error');
    expect(errPcm.providerCode).toBe('audio-format-mismatch');
  });

  it('handles timeout, cancellation and missing key', async function () {
    const slow = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), {
      queue: [{ hang: true }], timeoutMs: 30
    });
    expect((await capture(slow.adapter.synthesize(geminiReq(), { timeoutMs: 30 }))).code).toBe('timeout');

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), { queue: [] });
    expect((await capture(cancelled.adapter.synthesize(geminiReq(), { signal: ctrl.signal }))).code).toBe('cancelled');
    expect(cancelled.transport.calls.length).toBe(0);

    const noKey = await setupHttp(gemini.createGeminiTtsProvider, gemini.PROVIDER_ID, geminiConfig(), { key: null, queue: [] });
    expect((await capture(noKey.adapter.synthesize(geminiReq()))).code).toBe('auth_required');
  });
});
