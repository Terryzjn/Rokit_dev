'use strict';

// OpenAI GPT Realtime TTS provider tests. ALL WebSocket traffic is mocked;
// no real OpenAI endpoint, API key or billing is used.

const credentials = require('../electron/voice/credentials');
const openai = require('../electron/voice/providers/openai-gpt-tts');
const { createOnlineVoiceCatalog } = require('../electron/voice/online-catalog');
const fx = require('./helpers/voice-openai-fixtures');

const MOCK_KEY = fx.MOCK_OPENAI_KEY;

async function setup(opts) {
  const o = opts || {};
  const backend = credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({ backend: backend });
  if (o.key !== null) await store.setApiKey(openai.PROVIDER_ID, o.key || MOCK_KEY);
  const factory = o.factory || fx.createOpenAIServerFactory(o.server || {});
  const config = Object.assign({}, fx.openaiConfig(), o.config || {});
  const binding = o.binding !== undefined
    ? o.binding
    : { workspaceId: config.workspaceId || '', region: config.region };
  const provider = openai.createOpenaiGptTtsProvider({
    credentialStore: o.noStore ? null : store,
    webSocketFactory: factory,
    binding: binding,
    config: config,
    timeoutMs: o.timeoutMs
  });
  const adapter = provider.createContentAdapter(o.adapterOptions || {});
  return { provider, adapter, factory, store, backend, config };
}

async function capture(p) {
  try { await p; } catch (e) { return e; }
  throw new Error('expected promise rejection');
}

async function waitFor(fn, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < (timeoutMs || 1000)) {
    if (fn()) return true;
    await new Promise(function (r) { setTimeout(r, 2); });
  }
  return false;
}

function tick() {
  return new Promise(function (r) { setImmediate(r); });
}

describe('OpenAI GPT Realtime · declarations, catalog and config', function () {
  it('declares a content-only ONLINE_SERVICE provider with official voices and truthful capabilities', function () {
    const p = openai.createOpenaiGptTtsProvider();
    expect(p.id).toBe('openai-gpt');
    expect(p.displayName).toBe('OpenAI GPT');
    expect(p.kind).toBe('ONLINE_SERVICE');
    expect(p.isLocal).toBe(false);
    expect(p.authModes).toEqual(['api-key']);
    expect(p.capabilities).toMatchObject({
      contentTts: true,
      realtimeConversation: false,
      formats: ['wav', 'pcm'],
      sampleRates: [24000],
      streaming: 'none',
      timestamps: 'none',
      ssml: false,
      rateControl: true,
      pitchControl: false,
      voiceClone: false,
      voiceDesign: false,
      multiSpeaker: false,
      asyncJobs: false,
      cancel: true,
      languageHints: false
    });
    expect(p.createRealtimeAdapter).toBeUndefined();
    expect(p.models.map(function (m) { return m.modelId; })).toEqual(['gpt-realtime-2.1-mini']);
    expect(JSON.stringify(p)).not.toMatch(/apiKey"|secret/i);

    const expectedVoices = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];
    expect(openai.VOICE_IDS.slice().sort()).toEqual(expectedVoices.slice().sort());

    const online = createOnlineVoiceCatalog();
    expect(online.getProvider(openai.PROVIDER_ID)).toBeTruthy();
    expect(online.getModel(openai.PROVIDER_ID, 'gpt-realtime-2.1-mini')).toBeTruthy();
    const voices = online.listVoices({ providerId: openai.PROVIDER_ID });
    expect(voices.length).toBe(10);
    expect(voices.map(function (v) { return v.voiceId; }).sort()).toEqual(expectedVoices.slice().sort());
    for (const v of voices) {
      expect(v.source).toBe('system');
      expect(v.externalVoiceId).toBe(v.voiceId);
      expect(v.displayName.length).toBeGreaterThan(0);
    }
    // Existing providers remain registered alongside OpenAI GPT.
    for (const id of ['aliyun-qwen', 'aliyun-minimax', 'google-gemini', 'volc-doubao',
      'aliyun-cosyvoice', 'minimax-native', 'deepseek']) {
      expect(online.getProvider(id), id).toBeTruthy();
    }
  });

  it('validates config strictly and rejects secret fields without echoing values', function () {
    const ok = openai.validateOpenaiGptConfig({
      region: 'global', workspaceId: '', modelId: 'gpt-realtime-2.1-mini',
      voiceId: 'cedar', format: 'pcm', sampleRate: 24000, speed: 1.5, instruction: '轻声朗读'
    });
    expect(ok.ok).toBe(true);
    expect(ok.value).toMatchObject({ voiceId: 'cedar', format: 'pcm', speed: 1.5, instruction: '轻声朗读' });

    const badCases = [
      { region: 'cn' },
      { modelId: 'gpt-4o-mini-tts' },
      { voiceId: 'made-up-voice' },
      { format: 'mp3' },
      { sampleRate: 16000 },
      { speed: 0.2 },
      { speed: 1.6 },
      { speed: '1' },
      { instruction: 'x'.repeat(1001) },
      { unknownField: true },
      { apiKey: 'leaked-openai-key-value' }
    ];
    for (const patch of badCases) {
      const res = openai.validateOpenaiGptConfig(fx.openaiConfig(patch));
      expect(res.ok, JSON.stringify(patch)).toBe(false);
      expect(JSON.stringify(res)).not.toContain('leaked-openai-key-value');
    }
    expect(openai.validateOpenaiGptConfig(fx.openaiConfig({ apiKey: 'leaked-openai-key-value' }))
      .errors.some(function (e) { return e.field === 'apiKey'; })).toBe(true);

    expect(openai.buildEndpoint('gpt-realtime-2.1-mini'))
      .toBe('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
    expect(openai.buildSessionUpdate({
      voiceId: 'marin', speed: 1.1, instruction: '温和'
    })).toEqual({
      type: 'session.update',
      session: {
        type: 'realtime',
        output_modalities: ['audio'],
        audio: { output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'marin', speed: 1.1 } },
        instructions: '温和'
      }
    });
    expect(openai.buildConversationItemEvent('你好')).toEqual({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }] }
    });
    expect(openai.buildResponseCreateEvent()).toEqual({
      type: 'response.create', response: { output_modalities: ['audio'] }
    });
  });
});

describe('OpenAI GPT Realtime · handshake, events and audio assembly', function () {
  it('connects with Bearer auth, sends GA event sequence and returns wrapped WAV after response.done', async function () {
    const pcmA = fx.makePcmBytes(480, 0x21);
    const pcmB = fx.makePcmBytes(1024, 0x42);
    const s = await setup({
      config: fx.openaiConfig({ voiceId: 'coral', speed: 1.25, instruction: '温柔一些' }),
      server: {
        responseId: 'resp_openai_mock_1',
        chunks: [pcmA, pcmB],
        usage: { input_tokens: 9, output_tokens: 20, total_tokens: 29 }
      }
    });
    const result = await s.adapter.synthesize(fx.openaiRequest({
      voiceId: 'coral', text: '你好，OpenAI GPT。'
    }));

    expect(s.factory.requests.length).toBe(1);
    const req = s.factory.requests[0];
    expect(req.url).toBe('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
    expect(req.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    const headerNames = Object.keys(req.headers).map(function (k) { return k.toLowerCase(); });
    expect(headerNames).not.toContain('openai-beta');

    const conn = s.factory.connections[0];
    expect(conn.sent.map(function (e) { return e.type; }))
      .toEqual(['session.update', 'conversation.item.create', 'response.create']);
    expect(conn.sent[0]).toEqual({
      type: 'session.update',
      session: {
        type: 'realtime',
        output_modalities: ['audio'],
        audio: { output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'coral', speed: 1.25 } },
        instructions: '温柔一些'
      }
    });
    expect(conn.sent[1].item).toEqual({
      type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好，OpenAI GPT。' }]
    });
    expect(conn.sent[2]).toEqual({ type: 'response.create', response: { output_modalities: ['audio'] } });

    expect(result.status).toBe('complete');
    expect(result.providerId).toBe('openai-gpt');
    expect(result.modelId).toBe('gpt-realtime-2.1-mini');
    expect(result.voiceId).toBe('coral');
    expect(result.providerRequestId).toBe('resp_openai_mock_1');
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.sampleRate).toBe(24000);
    expect(result.audio.channels).toBe(1);
    expect(result.audio.buffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(result.audio.buffer.length).toBe(44 + pcmA.length + pcmB.length);
    expect(result.audio.buffer.subarray(44).equals(Buffer.concat([pcmA, pcmB]))).toBe(true);
    expect(result.usage).toEqual({ inputTokens: 9, outputTokens: 20, totalTokens: 29 });
    expect(result.providerMeta).toMatchObject({
      transport: 'websocket',
      api: 'realtime',
      apiVersion: 'ga',
      responseId: 'resp_openai_mock_1',
      responseStatus: 'completed',
      outputAudioFormat: 'audio/pcm',
      outputSampleRate: 24000,
      audioChunkCount: 2,
      outputAudioDone: true,
      wrappedAsWav: true
    });
    expect(conn.closeCalls.length).toBe(1);
    expect(conn.closeCalls[0].code).toBe(1000);
    expect(JSON.stringify(result)).not.toContain(MOCK_KEY);
  });

  it('wraps pcm-requested output into WAV with correct header and metadata', async function () {
    const pcm = fx.makePcmBytes(512, 0x33);
    const s = await setup({ server: { chunks: [pcm] } });
    const result = await s.adapter.synthesize(fx.openaiRequest({ format: 'pcm' }));
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.buffer.length).toBe(44 + pcm.length);
    expect(result.audio.buffer.readUInt32LE(24)).toBe(24000);
    expect(result.audio.buffer.readUInt16LE(22)).toBe(1);
    expect(result.audio.buffer.readUInt16LE(34)).toBe(16);
    expect(result.providerMeta.requestedFormat).toBe('pcm');
    expect(result.providerMeta.pcmWrappedAsWav).toBe(true);
  });

  it('waits for session.updated and never resolves on output_audio.done alone', async function () {
    const factory = fx.createMockWebSocketFactory({ autoOpen: false });
    const s = await setup({ factory: factory });
    const pending = s.adapter.synthesize(fx.openaiRequest()).then(
      function (v) { return { ok: true, value: v }; },
      function (e) { return { ok: false, error: e }; }
    );
    expect(await waitFor(function () { return factory.connections.length === 1; })).toBe(true);
    const conn = factory.connections[0];
    expect(conn.sent.length).toBe(0);
    conn.open();
    expect(conn.sent.map(function (e) { return e.type; })).toEqual(['session.update']);
    await tick();
    // No session.updated yet -> no item/response events.
    expect(conn.sent.length).toBe(1);

    conn.receive({ type: 'session.updated', session: { id: 'sess_manual', type: 'realtime' } });
    expect(conn.sent.map(function (e) { return e.type; }))
      .toEqual(['session.update', 'conversation.item.create', 'response.create']);

    conn.receive({ type: 'response.created', response: { id: 'resp_manual', status: 'in_progress' } });
    const pcm = fx.makePcmBytes(256, 0x55);
    conn.receive({ type: 'response.output_audio.delta', delta: pcm.toString('base64') });
    conn.receive({ type: 'response.output_audio.done' });
    await tick();
    let settled = false;
    pending.then(function () { settled = true; });
    await tick();
    expect(settled).toBe(false);

    conn.receive({
      type: 'response.done',
      response: { id: 'resp_manual', status: 'completed', usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } }
    });
    const outcome = await pending;
    expect(outcome.ok).toBe(true);
    expect(outcome.value.audio.buffer.length).toBe(44 + pcm.length);
    expect(outcome.value.providerMeta.responseId).toBe('resp_manual');
  });
});

describe('OpenAI GPT Realtime · incomplete, invalid and failed streams', function () {
  it('rejects non-completed response.done statuses and maps failed status errors', async function () {
    const incomplete = await setup({
      server: { chunks: [fx.makePcmBytes(128)], status: 'incomplete', status_details: { reason: 'max_output_tokens' } }
    });
    const e1 = await capture(incomplete.adapter.synthesize(fx.openaiRequest()));
    expect(e1.code).toBe('partial_audio_failed');
    expect(e1.originalCode).toBe('protocol_error');
    expect(e1.providerCode).toBe('response-not-completed');
    expect(e1.requestId).toBe('resp_mock_0');

    const cancelled = await setup({ server: { chunks: [fx.makePcmBytes(128)], status: 'cancelled' } });
    const e2 = await capture(cancelled.adapter.synthesize(fx.openaiRequest()));
    expect(e2.code).toBe('partial_audio_failed');
    expect(e2.originalCode).toBe('protocol_error');
    expect(e2.providerCode).toBe('response-not-completed');

    const failed = await setup({
      server: {
        chunks: [fx.makePcmBytes(128)],
        status: 'failed',
        status_details: { error: { code: 'rate_limit_exceeded', type: 'rate_limit_error', message: 'slow down' } }
      }
    });
    const e3 = await capture(failed.adapter.synthesize(fx.openaiRequest()));
    expect(e3.code).toBe('partial_audio_failed');
    expect(e3.originalCode).toBe('rate_limited');
    expect(e3.providerCode).toBe('rate_limit_exceeded');

    const failedBeforeAudio = await setup({
      server: {
        chunks: [],
        status: 'failed',
        status_details: { error: { code: 'rate_limit_exceeded', type: 'rate_limit_error', message: 'slow down' } }
      }
    });
    const e4 = await capture(failedBeforeAudio.adapter.synthesize(fx.openaiRequest()));
    expect(e4.code).toBe('rate_limited');
    expect(e4.providerCode).toBe('rate_limit_exceeded');
  });

  it('rejects empty audio, odd PCM bytes, invalid base64, non-string deltas and deltas before session ready', async function () {
    const empty = await setup({ server: { chunks: [] } });
    const e1 = await capture(empty.adapter.synthesize(fx.openaiRequest()));
    expect(e1.code).toBe('protocol_error');
    expect(e1.providerCode).toBe('invalid-audio-result');
    expect(e1.message).toMatch(/no audio output/i);

    const odd = await setup({ server: { chunks: [Buffer.from([1, 2, 3])] } });
    const e2 = await capture(odd.adapter.synthesize(fx.openaiRequest()));
    expect(e2.code).toBe('protocol_error');
    expect(e2.providerCode).toBe('invalid-audio-result');
    expect(e2.message).toMatch(/incomplete 16-bit PCM/i);

    const badB64 = await setup({ server: { chunks: ['***not-base64***'] } });
    const e3 = await capture(badB64.adapter.synthesize(fx.openaiRequest()));
    expect(e3.code).toBe('protocol_error');
    expect(e3.providerCode).toBe('invalid-base64-audio');

    const nonString = await setup({ server: { chunks: [{ event: { type: 'response.output_audio.delta', delta: 123 } }] } });
    const e4 = await capture(nonString.adapter.synthesize(fx.openaiRequest()));
    expect(e4.code).toBe('protocol_error');
    expect(e4.providerCode).toBe('invalid-audio-delta');

    const factory = fx.createMockWebSocketFactory({ autoOpen: false });
    const early = await setup({ factory: factory });
    const pending = early.adapter.synthesize(fx.openaiRequest());
    await waitFor(function () { return factory.connections.length === 1; });
    const conn = factory.connections[0];
    conn.open();
    conn.receive({ type: 'response.output_audio.delta', delta: fx.makePcmBytes(64).toString('base64') });
    const e5 = await capture(pending);
    expect(e5.code).toBe('protocol_error');
    expect(e5.providerCode).toBe('unexpected-audio-delta');
  });

  it('rejects premature closes, partial audio failures, invalid JSON/events and abnormal close codes', async function () {
    const partialFactory = fx.createMockWebSocketFactory({ autoOpen: false });
    const partial = await setup({ factory: partialFactory });
    const pending = partial.adapter.synthesize(fx.openaiRequest());
    await waitFor(function () { return partialFactory.connections.length === 1; });
    const conn = partialFactory.connections[0];
    conn.open();
    conn.receive({ type: 'session.updated', session: { id: 'sess_partial', type: 'realtime' } });
    conn.receive({ type: 'response.created', response: { id: 'resp_partial', status: 'in_progress' } });
    conn.receive({ type: 'response.output_audio.delta', delta: fx.makePcmBytes(128).toString('base64') });
    conn.receive({ type: 'response.output_audio.done' });
    conn.serverClose(1006, 'socket dropped');
    const e1 = await capture(pending);
    expect(e1.code).toBe('partial_audio_failed');
    expect(e1.originalCode).toBe('network_error');
    expect(e1.providerCode).toBe('connection-closed-early');

    const closeEarly = await setup({ server: { closeOnSessionUpdate: { code: 1011, reason: 'server restart' } } });
    const e2 = await capture(closeEarly.adapter.synthesize(fx.openaiRequest()));
    expect(e2.code).toBe('server_error');
    expect(e2.providerCode).toBe('connection-closed-early');
    expect(e2.message).toContain('server restart');

    const invalidJsonFactory = fx.createMockWebSocketFactory({ autoOpen: false });
    const invalidJson = await setup({ factory: invalidJsonFactory });
    const p3 = invalidJson.adapter.synthesize(fx.openaiRequest());
    await waitFor(function () { return invalidJsonFactory.connections.length === 1; });
    const c3 = invalidJsonFactory.connections[0];
    c3.open();
    c3.receiveRaw('not-json', false);
    const e3 = await capture(p3);
    expect(e3.code).toBe('protocol_error');
    expect(e3.providerCode).toBe('invalid-json');

    const invalidEventFactory = fx.createMockWebSocketFactory({ autoOpen: false });
    const invalidEvent = await setup({ factory: invalidEventFactory });
    const p4 = invalidEvent.adapter.synthesize(fx.openaiRequest());
    await waitFor(function () { return invalidEventFactory.connections.length === 1; });
    const c4 = invalidEventFactory.connections[0];
    c4.open();
    c4.receive({ foo: 'bar' });
    const e4 = await capture(p4);
    expect(e4.code).toBe('protocol_error');
    expect(e4.providerCode).toBe('invalid-event');
  });
});

describe('OpenAI GPT Realtime · errors, credentials, timeout and cancellation', function () {
  it('maps server/HTTP errors and redacts the API key from messages, close reasons and errors', async function () {
    const auth = await setup({
      server: {
        errorOnResponseCreate: {
          type: 'invalid_request_error', code: 'invalid_api_key',
          message: 'bad key ' + MOCK_KEY
        }
      }
    });
    const e1 = await capture(auth.adapter.synthesize(fx.openaiRequest()));
    expect(e1.code).toBe('auth_failed');
    expect(e1.providerCode).toBe('invalid_api_key');
    expect(e1.message).not.toContain(MOCK_KEY);
    expect(e1.message).toContain('[REDACTED]');
    expect(JSON.stringify(e1)).not.toContain(MOCK_KEY);

    const quota = await setup({
      server: { errorOnResponseCreate: { type: 'insufficient_quota', code: 'insufficient_quota', message: 'quota' } }
    });
    const e2 = await capture(quota.adapter.synthesize(fx.openaiRequest()));
    expect(e2.code).toBe('quota_exhausted');

    const billing = await setup({
      server: { errorOnResponseCreate: { type: 'billing_hard_limit_reached', code: 'billing_hard_limit_reached' } }
    });
    const e3 = await capture(billing.adapter.synthesize(fx.openaiRequest()));
    expect(e3.code).toBe('billing_required');

    const policy = await setup({
      server: { errorOnResponseCreate: { type: 'content_policy_violation', code: 'content_policy_violation', message: 'policy' } }
    });
    const e4 = await capture(policy.adapter.synthesize(fx.openaiRequest()));
    expect(e4.code).toBe('content_policy');

    const unknown = await setup({
      server: { errorOnResponseCreate: { type: 'weird_error', code: 'weird_code', message: 'unexpected' } }
    });
    const e5 = await capture(unknown.adapter.synthesize(fx.openaiRequest()));
    expect(e5.code).toBe('protocol_error');
    expect(e5.providerCode).toBe('weird_code');

    const http401 = await setup({
      server: {
        onEvent: function (ev, conn) {
          if (ev.type === 'session.update') {
            conn.serverError({
              httpStatus: 401,
              headers: {},
              body: Buffer.from(JSON.stringify({ error: { code: 'invalid_api_key', message: 'bad ' + MOCK_KEY } }))
            });
            return false;
          }
        }
      }
    });
    const e6 = await capture(http401.adapter.synthesize(fx.openaiRequest()));
    expect(e6.code).toBe('auth_failed');
    expect(e6.providerStatus).toBe(401);
    expect(JSON.stringify(e6)).not.toContain(MOCK_KEY);

    const http429 = await setup({
      server: {
        onEvent: function (ev, conn) {
          if (ev.type === 'session.update') {
            conn.serverError({
              httpStatus: 429, headers: {},
              body: Buffer.from(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'limit' } }))
            });
            return false;
          }
        }
      }
    });
    const e7 = await capture(http429.adapter.synthesize(fx.openaiRequest()));
    expect(e7.code).toBe('rate_limited');
    expect(e7.providerStatus).toBe(429);

    const closeReason = await setup({
      server: { closeOnResponseCreate: { code: 1000, reason: 'closed with ' + MOCK_KEY } }
    });
    const e8 = await capture(closeReason.adapter.synthesize(fx.openaiRequest()));
    expect(e8.code).toBe('protocol_error');
    expect(e8.providerCode).toBe('connection-closed-early');
    expect(e8.message).not.toContain(MOCK_KEY);
    expect(e8.message).toContain('[REDACTED]');
  });

  it('requires a configured key and matching credential binding before connecting', async function () {
    const missing = await setup({ key: null });
    const e1 = await capture(missing.adapter.synthesize(fx.openaiRequest()));
    expect(e1.code).toBe('auth_required');
    expect(e1.providerCode).toBe('api-key-missing');
    expect(JSON.stringify(e1)).not.toContain(MOCK_KEY);
    expect(missing.factory.connections.length).toBe(0);

    const mismatch = await setup({ binding: { workspaceId: 'ws-other', region: 'global' } });
    const e2 = await capture(mismatch.adapter.synthesize(fx.openaiRequest()));
    expect(e2.code).toBe('auth_failed');
    expect(e2.providerCode).toBe('credential-binding-mismatch');
    expect(mismatch.factory.connections.length).toBe(0);

    const noStore = await setup({ noStore: true, key: null });
    const e3 = await capture(noStore.adapter.synthesize(fx.openaiRequest()));
    expect(e3.code).toBe('auth_required');
    expect(e3.providerCode).toBe('credential-store-missing');
    expect(noStore.factory.connections.length).toBe(0);
  });

  it('rejects unsupported parameters and models before creating a WebSocket', async function () {
    const s = await setup({ server: { chunks: [fx.makePcmBytes(256)] } });
    const unsupported = [
      { pitch: 0 },
      { volume: 1 },
      { ssml: true },
      { timestamps: 'word' },
      { style: { emotion: 'calm' } },
      { language: 'zh-CN' }
    ];
    for (const patch of unsupported) {
      const err = await capture(s.adapter.synthesize(fx.openaiRequest(patch)));
      expect(err.code, JSON.stringify(patch)).toBe('unsupported_capability');
    }
    const modelErr = await capture(s.adapter.synthesize(fx.openaiRequest({ modelId: 'gpt-4o-mini-tts' })));
    expect(modelErr.code).toBe('unsupported_capability');
    expect(modelErr.providerCode).toBe('unsupported-model');
    const providerErr = await capture(s.adapter.synthesize(fx.openaiRequest({ providerId: 'deepseek' })));
    expect(providerErr.code).toBe('invalid_request');
    const formatErr = await capture(s.adapter.synthesize(fx.openaiRequest({ format: 'mp3' })));
    expect(formatErr.code).toBe('invalid_request');
    expect(s.factory.connections.length).toBe(0);
  });

  it('times out, cancels via AbortSignal, and maps WebSocket factory errors', async function () {
    const timed = await setup({ timeoutMs: 30, server: { hang: 'session' } });
    const e1 = await capture(timed.adapter.synthesize(fx.openaiRequest()));
    expect(e1.code).toBe('timeout');
    expect(timed.factory.connections[0].closeCalls.length).toBeGreaterThan(0);

    const cancelling = await setup({ timeoutMs: 5000, server: { hang: 'session' } });
    const controller = new AbortController();
    const pending = cancelling.adapter.synthesize(fx.openaiRequest(), { signal: controller.signal });
    await waitFor(function () {
      return cancelling.factory.connections.length === 1 &&
        cancelling.factory.connections[0].sent.length === 1;
    });
    controller.abort();
    const e2 = await capture(pending);
    expect(e2.code).toBe('cancelled');
    expect(cancelling.factory.connections[0].closeCalls.length).toBeGreaterThan(0);

    const preAborted = new AbortController();
    preAborted.abort();
    const preFactory = fx.createOpenAIServerFactory({ hang: 'session' });
    const pre = await setup({ factory: preFactory });
    const e3 = await capture(pre.adapter.synthesize(fx.openaiRequest(), { signal: preAborted.signal }));
    expect(e3.code).toBe('cancelled');
    expect(preFactory.connections.length).toBe(0);

    const invalidFactory = fx.createMockWebSocketFactory({ autoOpen: false });
    const invalidFactoryFn = function () { return {}; };
    const invalid = await setup({ factory: invalidFactoryFn });
    const e4 = await capture(invalid.adapter.synthesize(fx.openaiRequest()));
    expect(e4.code).toBe('protocol_error');
    expect(e4.providerCode).toBe('invalid-websocket');

    const throwingFactory = function () {
      const err = new Error('connection refused');
      err.code = 'ECONNREFUSED';
      throw err;
    };
    const refused = await setup({ factory: throwingFactory });
    const e5 = await capture(refused.adapter.synthesize(fx.openaiRequest()));
    expect(e5.code).toBe('network_error');
    expect(invalidFactory.connections.length).toBe(0);
  });
});
