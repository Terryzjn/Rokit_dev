'use strict';

// Phase 0 voice contracts tests. Pure, no network, no provider SDK, no Electron.

const contracts = require('../electron/voice/contracts');
const errors = require('../electron/voice/errors');
const mocks = require('./helpers/voice-contract-mocks');

const WORKFLOW = contracts.WORKFLOW;

function baseContentRequest(extra) {
  return Object.assign({ providerId: 'p', modelId: 'm', voiceId: 'v', text: 'hello' }, extra || {});
}

function baseResult(extra) {
  return Object.assign({
    status: 'complete',
    providerId: 'p',
    modelId: 'm',
    voiceId: 'v',
    audio: {
      kind: 'buffer',
      mime: 'audio/wav',
      format: 'wav',
      sampleRate: 24000,
      channels: 1,
      buffer: Buffer.from([1, 2, 3, 4])
    }
  }, extra || {});
}

describe('voice contracts · provider interface', () => {
  it('accepts a valid content provider and its adapter factory', () => {
    const p = mocks.createMockContentProvider();
    expect(contracts.validateProvider(p)).toEqual({ ok: true, errors: [] });
    expect(contracts.assertValidProvider(p)).toBe(p);
    const adapter = p.createContentAdapter();
    expect(contracts.validateContentAdapter(adapter).ok).toBe(true);
  });

  it('accepts a valid realtime provider and its adapter factory', () => {
    const p = mocks.createMockRealtimeProvider();
    expect(contracts.validateProvider(p).ok).toBe(true);
    const adapter = p.createRealtimeAdapter();
    expect(contracts.validateRealtimeAdapter(adapter).ok).toBe(true);
  });

  it('requires contractVersion, id, displayName, authModes, capabilities and models', () => {
    const res = contracts.validateProvider({});
    expect(res.ok).toBe(false);
    const fields = res.errors.map(function (e) { return e.field; });
    expect(fields).toContain('contractVersion');
    expect(fields).toContain('id');
    expect(fields).toContain('displayName');
    expect(fields).toContain('authModes');
    expect(fields).toContain('models');
  });

  it('rejects a provider id that is not lowercase kebab-case', () => {
    const p = mocks.createMockContentProvider({ id: 'Mock_Content' });
    const res = contracts.validateProvider(p);
    expect(res.ok).toBe(false);
    expect(res.errors.some(function (e) { return e.field === 'id'; })).toBe(true);
  });

  it('requires createContentAdapter when contentTts is enabled', () => {
    const p = mocks.createMockContentProvider();
    delete p.createContentAdapter;
    const res = contracts.validateProvider(p);
    expect(res.ok).toBe(false);
    expect(res.errors.some(function (e) { return e.field === 'createContentAdapter'; })).toBe(true);
  });

  it('requires createRealtimeAdapter when realtimeConversation is enabled', () => {
    const p = mocks.createMockRealtimeProvider();
    delete p.createRealtimeAdapter;
    const res = contracts.validateProvider(p);
    expect(res.ok).toBe(false);
    expect(res.errors.some(function (e) { return e.field === 'createRealtimeAdapter'; })).toBe(true);
  });

  it('rejects a provider with no workflow enabled or no models', () => {
    const p = mocks.createMockContentProvider({
      capabilities: { contentTts: false },
      models: []
    });
    const res = contracts.validateProvider(p);
    expect(res.ok).toBe(false);
    expect(res.errors.some(function (e) { return e.field === 'capabilities'; })).toBe(true);
    expect(res.errors.some(function (e) { return e.field === 'models'; })).toBe(true);
  });

  it('validates model descriptors and rejects duplicate modelId', () => {
    const m = { modelId: 'm1', displayName: 'M1', lifecycle: 'current', capabilities: { formats: ['wav'] } };
    expect(contracts.validateModelDescriptor(m).ok).toBe(true);
    expect(contracts.validateModelDescriptor({ modelId: 'm1' }).ok).toBe(false);
    expect(contracts.validateModelDescriptor({ modelId: 'm1', displayName: 'M1', lifecycle: 'bogus' }).ok).toBe(false);
    const p = mocks.createMockContentProvider({
      models: [{ modelId: 'dup', displayName: 'A' }, { modelId: 'dup', displayName: 'B' }]
    });
    const res = contracts.validateProvider(p);
    expect(res.ok).toBe(false);
    expect(res.errors.some(function (e) { return /duplicate modelId/.test(e.message); })).toBe(true);
  });

  it('validates adapter and realtime session shapes', () => {
    expect(contracts.validateContentAdapter({}).ok).toBe(false);
    expect(contracts.validateRealtimeAdapter({}).ok).toBe(false);
    const session = mocks.createMockRealtimeSession();
    expect(contracts.validateRealtimeSession(session).ok).toBe(true);
    expect(contracts.validateRealtimeSession({ state: 'idle' }).ok).toBe(false);
    expect(contracts.validateRealtimeSession({ state: 'bogus', connect: function () {}, close: function () {}, interrupt: function () {}, on: function () {}, off: function () {} }).ok).toBe(false);
  });
});

describe('voice contracts · capabilities', () => {
  it('rejects unknown capability fields and invalid values', () => {
    expect(contracts.validateCapabilities({ nope: true }).ok).toBe(false);
    expect(contracts.validateCapabilities({ formats: ['ogg'] }).ok).toBe(false);
    expect(contracts.validateCapabilities({ sampleRates: [0] }).ok).toBe(false);
    expect(contracts.validateCapabilities({ timestamps: 'phoneme' }).ok).toBe(false);
    expect(contracts.validateCapabilities({ streaming: 'grpc' }).ok).toBe(false);
    expect(contracts.validateCapabilities({ ssml: 'yes' }).ok).toBe(false);
  });

  it('intersects provider, model and voice capabilities (only narrows)', () => {
    const providerCaps = {
      contentTts: true,
      formats: ['wav', 'pcm', 'mp3'],
      sampleRates: [8000, 24000, 48000],
      streaming: 'sse',
      timestamps: 'word',
      ssml: true,
      maxCharsPerRequest: 1000,
      rpm: 60
    };
    const modelCaps = {
      formats: ['wav', 'pcm'],
      sampleRates: [24000],
      timestamps: 'sentence',
      ssml: false,
      maxCharsPerRequest: 500
    };
    const voiceCaps = { timestamps: 'none', sampleRates: [24000, 16000] };
    const eff = contracts.resolveCapabilities(providerCaps, modelCaps, voiceCaps);
    expect(eff.formats).toEqual(['wav', 'pcm']);
    expect(eff.sampleRates).toEqual([24000]);
    expect(eff.timestamps).toBe('none');
    expect(eff.ssml).toBe(false);
    expect(eff.maxCharsPerRequest).toBe(500);
    expect(eff.rpm).toBe(60);
    expect(eff.streaming).toBe('sse');
    expect(Object.isFrozen(eff)).toBe(true);
  });

  it('returns none when layers declare incompatible streaming modes', () => {
    const eff = contracts.resolveCapabilities({ streaming: 'sse' }, { streaming: 'ws' });
    expect(eff.streaming).toBe('none');
  });

  it('passes supported requirements and reports each missing capability', () => {
    const caps = contracts.resolveCapabilities({
      contentTts: true,
      formats: ['wav'],
      sampleRates: [24000],
      streaming: 'sse',
      timestamps: 'sentence',
      ssml: true,
      maxCharsPerRequest: 500,
      maxAudioDurationMs: 10000
    }, { ssml: false, maxAudioDurationMs: 5000 });

    expect(contracts.checkCapabilityRequirements(caps, {
      workflow: WORKFLOW.CONTENT_TTS,
      format: 'wav',
      sampleRate: 24000,
      streaming: 'sse',
      timestamps: 'sentence',
      maxChars: 500,
      maxAudioDurationMs: 5000
    }).ok).toBe(true);

    const unsupported = contracts.checkCapabilityRequirements(caps, {
      format: 'mp3',
      sampleRate: 48000,
      ssml: true,
      timestamps: 'word',
      streaming: 'ws',
      maxChars: 501,
      maxAudioDurationMs: 5001,
      workflow: WORKFLOW.CONTENT_TTS,
      realtimeConversation: true
    });
    expect(unsupported.ok).toBe(false);
    const names = unsupported.missing.map(function (m) { return m.capability; });
    expect(names).toEqual(expect.arrayContaining([
      'format', 'sampleRate', 'ssml', 'timestamps', 'streaming',
      'maxCharsPerRequest', 'maxAudioDurationMs', 'realtimeConversation'
    ]));
  });

  it('treats bidi streaming as satisfying ws but not the reverse', () => {
    expect(contracts.checkCapabilityRequirements({ streaming: 'bidi' }, { streaming: 'ws' }).ok).toBe(true);
    expect(contracts.checkCapabilityRequirements({ streaming: 'ws' }, { streaming: 'bidi' }).ok).toBe(false);
    expect(contracts.checkCapabilityRequirements({ streaming: 'none' }, { streaming: 'none' }).ok).toBe(true);
  });

  it('throws a typed unsupported_capability error with missing details', () => {
    let thrown = null;
    try {
      contracts.assertCapabilityRequirements({ formats: ['wav'], streaming: 'none' }, { format: 'mp3', workflow: WORKFLOW.CONTENT_TTS });
    } catch (e) { thrown = e; }
    expect(errors.isVoiceError(thrown)).toBe(true);
    expect(thrown.code).toBe('unsupported_capability');
    expect(thrown.retryable).toBe(false);
    expect(Array.isArray(thrown.missing)).toBe(true);
    expect(thrown.missing.length).toBeGreaterThanOrEqual(2);
  });
});

describe('voice contracts · content TTS request', () => {
  it('normalizes a minimal request with defaults', () => {
    const res = contracts.validateContentTtsRequest(baseContentRequest());
    expect(res.ok).toBe(true);
    expect(res.value.workflow).toBe(WORKFLOW.CONTENT_TTS);
    expect(res.value.format).toBe('wav');
    expect(res.value.timestamps).toBe('none');
    expect(res.value.ssml).toBe(false);
    expect(res.value.text).toBe('hello');
  });

  it('keeps optional fields and normalizes format case', () => {
    const req = baseContentRequest({
      format: 'WAV', sampleRate: 24000, language: 'zh-CN', instruction: 'calm',
      style: { emotion: 'neutral' }, ssml: false, rate: 1.1, pitch: 1, volume: 80,
      timestamps: 'word', meta: { workId: 'w1', rowId: 'r1' }
    });
    const res = contracts.validateContentTtsRequest(req);
    expect(res.ok).toBe(true);
    expect(res.value.format).toBe('wav');
    expect(res.value.meta).toEqual({ workId: 'w1', rowId: 'r1' });
    expect(res.value.timestamps).toBe('word');
  });

  it('rejects missing required fields and blank text', () => {
    expect(contracts.validateContentTtsRequest({ providerId: 'p', modelId: 'm', voiceId: 'v', text: '   ' }).ok).toBe(false);
    expect(contracts.validateContentTtsRequest({ modelId: 'm', voiceId: 'v', text: 'x' }).ok).toBe(false);
    expect(contracts.validateContentTtsRequest({ providerId: 'p', voiceId: 'v', text: 'x' }).ok).toBe(false);
    expect(contracts.validateContentTtsRequest({ providerId: 'p', modelId: 'm', text: 'x' }).ok).toBe(false);
    expect(contracts.validateContentTtsRequest(null).ok).toBe(false);
  });

  it('rejects realtime workflow and out-of-scope fields', () => {
    expect(contracts.validateContentTtsRequest(baseContentRequest({ workflow: WORKFLOW.REALTIME })).ok).toBe(false);
    const res = contracts.validateContentTtsRequest(baseContentRequest({ transport: 'webrtc' }));
    expect(res.ok).toBe(false);
    expect(res.errors.some(function (e) { return e.field === 'transport'; })).toBe(true);
    expect(contracts.validateContentTtsRequest(baseContentRequest({ session: {} })).ok).toBe(false);
    expect(contracts.validateContentTtsRequest(baseContentRequest({ events: [] })).ok).toBe(false);
  });

  it('rejects invalid field types', () => {
    expect(contracts.validateContentTtsRequest(baseContentRequest({ format: 'ogg' })).ok).toBe(false);
    expect(contracts.validateContentTtsRequest(baseContentRequest({ sampleRate: 0 })).ok).toBe(false);
    expect(contracts.validateContentTtsRequest(baseContentRequest({ timestamps: 'phoneme' })).ok).toBe(false);
    expect(contracts.validateContentTtsRequest(baseContentRequest({ ssml: 'true' })).ok).toBe(false);
    expect(contracts.validateContentTtsRequest(baseContentRequest({ rate: -1 })).ok).toBe(false);
    expect(contracts.validateContentTtsRequest(baseContentRequest({ volume: -1 })).ok).toBe(false);
    expect(contracts.validateContentTtsRequest(baseContentRequest({ meta: { rowId: 1 } })).ok).toBe(false);
    expect(contracts.validateContentTtsRequest(baseContentRequest({ signal: { aborted: 'no' } })).ok).toBe(false);
  });

  it('assertContentTtsRequest throws invalid_request with field errors', () => {
    let thrown = null;
    try { contracts.assertContentTtsRequest(baseContentRequest({ text: '' })); } catch (e) { thrown = e; }
    expect(errors.isVoiceError(thrown)).toBe(true);
    expect(thrown.code).toBe('invalid_request');
    expect(thrown.stage).toBe('validate');
    expect(thrown.errors.length).toBeGreaterThan(0);
  });
});

describe('voice contracts · audio result', () => {
  it('accepts valid buffer, file, external-url and stream results', () => {
    expect(contracts.validateVoiceAudioResult(baseResult()).ok).toBe(true);

    const file = baseResult();
    file.audio = { kind: 'file', mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, audioRef: 'voice://audio/1' };
    expect(contracts.validateVoiceAudioResult(file).ok).toBe(true);

    const filePath = baseResult();
    filePath.audio = { kind: 'file', mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, path: 'C:/tmp/voice/1.wav' };
    expect(contracts.validateVoiceAudioResult(filePath).ok).toBe(true);

    const url = baseResult();
    url.audio = {
      kind: 'external-url', mime: 'audio/mpeg', format: 'mp3', sampleRate: 24000, channels: 1,
      url: 'https://example.invalid/a.mp3', expiresAt: '2026-12-28T00:00:00Z'
    };
    expect(contracts.validateVoiceAudioResult(url).ok).toBe(true);

    const streamRef = baseResult();
    streamRef.audio = { kind: 'stream', mime: 'audio/L16', format: 'pcm', sampleRate: 24000, channels: 1, streamRef: 'stream://1' };
    expect(contracts.validateVoiceAudioResult(streamRef).ok).toBe(true);

    const streamObj = baseResult();
    streamObj.audio = { kind: 'stream', mime: 'audio/L16', format: 'pcm', sampleRate: 24000, channels: 1, stream: {} };
    expect(contracts.validateVoiceAudioResult(streamObj).ok).toBe(true);
  });

  it('rejects missing or malformed common fields', () => {
    expect(contracts.validateVoiceAudioResult(baseResult({ status: 'partial' })).ok).toBe(false);
    expect(contracts.validateVoiceAudioResult(baseResult({ providerId: '' })).ok).toBe(false);
    expect(contracts.validateVoiceAudioResult(baseResult({ audio: null })).ok).toBe(false);
    const badMime = baseResult(); badMime.audio.mime = 'text/plain';
    expect(contracts.validateVoiceAudioResult(badMime).ok).toBe(false);
    const badFormat = baseResult(); badFormat.audio.format = 'ogg';
    expect(contracts.validateVoiceAudioResult(badFormat).ok).toBe(false);
    const badRate = baseResult(); badRate.audio.sampleRate = 0;
    expect(contracts.validateVoiceAudioResult(badRate).ok).toBe(false);
    const badChannels = baseResult(); badChannels.audio.channels = 0;
    expect(contracts.validateVoiceAudioResult(badChannels).ok).toBe(false);
    const badKind = baseResult(); badKind.audio.kind = 'inline';
    expect(contracts.validateVoiceAudioResult(badKind).ok).toBe(false);
  });

  it('enforces kind-specific sources and forbids ambiguous mixed sources', () => {
    const fileNoRef = baseResult();
    fileNoRef.audio = { kind: 'file', mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1 };
    expect(contracts.validateVoiceAudioResult(fileNoRef).ok).toBe(false);

    const fileWithBuffer = baseResult();
    fileWithBuffer.audio = {
      kind: 'file', mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1,
      audioRef: 'voice://1', buffer: Buffer.from([1])
    };
    expect(contracts.validateVoiceAudioResult(fileWithBuffer).ok).toBe(false);

    const emptyBuffer = baseResult(); emptyBuffer.audio.buffer = Buffer.alloc(0);
    expect(contracts.validateVoiceAudioResult(emptyBuffer).ok).toBe(false);

    const oversized = baseResult();
    expect(contracts.validateVoiceAudioResult(oversized, { maxInlineBufferBytes: 3 }).ok).toBe(false);

    const badUrl = baseResult();
    badUrl.audio = { kind: 'external-url', mime: 'audio/mpeg', format: 'mp3', sampleRate: 24000, channels: 1, url: 'ftp://x/a.mp3' };
    expect(contracts.validateVoiceAudioResult(badUrl).ok).toBe(false);

    const badExpiry = baseResult();
    badExpiry.audio = { kind: 'external-url', mime: 'audio/mpeg', format: 'mp3', sampleRate: 24000, channels: 1, url: 'https://x/a.mp3', expiresAt: 'tomorrow' };
    expect(contracts.validateVoiceAudioResult(badExpiry).ok).toBe(false);

    const streamNoRef = baseResult();
    streamNoRef.audio = { kind: 'stream', mime: 'audio/L16', format: 'pcm', sampleRate: 24000, channels: 1 };
    expect(contracts.validateVoiceAudioResult(streamNoRef).ok).toBe(false);
  });

  it('validates timestamps, usage, warnings and optional metadata', () => {
    const ok = baseResult({
      timestamps: [{ text: 'hi', startMs: 0, endMs: 100, kind: 'word' }],
      usage: { characters: 2, audioSeconds: 1.5 },
      warnings: ['rate clamped'],
      providerRequestId: 'req-1'
    });
    expect(contracts.validateVoiceAudioResult(ok).ok).toBe(true);

    const badTs = baseResult({ timestamps: [{ text: 'hi', startMs: 100, endMs: 50, kind: 'word' }] });
    expect(contracts.validateVoiceAudioResult(badTs).ok).toBe(false);
    const badTsKind = baseResult({ timestamps: [{ text: 'hi', startMs: 0, endMs: 50, kind: 'phoneme' }] });
    expect(contracts.validateVoiceAudioResult(badTsKind).ok).toBe(false);
    const badUsage = baseResult({ usage: { characters: -1 } });
    expect(contracts.validateVoiceAudioResult(badUsage).ok).toBe(false);
    const badWarnings = baseResult({ warnings: [1] });
    expect(contracts.validateVoiceAudioResult(badWarnings).ok).toBe(false);
  });

  it('assertVoiceAudioResult throws protocol_error with errors attached', () => {
    const bad = baseResult(); bad.audio.mime = 'nope';
    let thrown = null;
    try { contracts.assertVoiceAudioResult(bad); } catch (e) { thrown = e; }
    expect(errors.isVoiceError(thrown)).toBe(true);
    expect(thrown.code).toBe('protocol_error');
    expect(thrown.errors.length).toBeGreaterThan(0);
  });

  it('mock content adapter produces contract-valid results', async () => {
    const p = mocks.createMockContentProvider();
    const adapter = p.createContentAdapter();
    const req = contracts.assertContentTtsRequest(baseContentRequest({ text: '测试文本' }));
    const result = await adapter.synthesize(req, {});
    expect(contracts.validateVoiceAudioResult(result).ok).toBe(true);
    expect(result.providerId).toBe('p');
    expect(adapter.calls.length).toBe(1);
  });
});

describe('voice contracts · realtime boundary and workflow isolation', () => {
  it('normalizes a valid realtime session config', () => {
    const res = contracts.validateRealtimeSessionConfig({
      providerId: 'p', modelId: 'm', voiceId: 'v', transport: 'webrtc',
      instructions: 'be concise', audio: { inputFormat: 'pcm', outputFormat: 'pcm', sampleRate: 24000, channels: 1 }
    });
    expect(res.ok).toBe(true);
    expect(res.value.workflow).toBe(WORKFLOW.REALTIME);
    expect(res.value.transport).toBe('webrtc');
    expect(contracts.validateRealtimeSessionConfig({
      providerId: 'p', modelId: 'm', voiceId: 'v', transport: 'websocket'
    }).ok).toBe(true);
  });

  it('rejects content TTS config fields in a realtime session config', () => {
    const res = contracts.validateRealtimeSessionConfig({
      providerId: 'p', modelId: 'm', voiceId: 'v', transport: 'webrtc',
      text: 'hello', ssml: true, timestamps: 'word', format: 'wav'
    });
    expect(res.ok).toBe(false);
    const fields = res.errors.map(function (e) { return e.field; });
    expect(fields).toEqual(expect.arrayContaining(['text', 'ssml', 'timestamps', 'format']));
  });

  it('rejects invalid realtime config fields, transport and workflow', () => {
    expect(contracts.validateRealtimeSessionConfig({ providerId: 'p', modelId: 'm', voiceId: 'v', transport: 'http' }).ok).toBe(false);
    expect(contracts.validateRealtimeSessionConfig({ providerId: 'p', modelId: 'm', voiceId: 'v', transport: 'webrtc', workflow: WORKFLOW.CONTENT_TTS }).ok).toBe(false);
    expect(contracts.validateRealtimeSessionConfig({ providerId: 'p', modelId: 'm', voiceId: 'v', transport: 'webrtc', audio: { outputFormat: 'ogg' } }).ok).toBe(false);
    expect(contracts.validateRealtimeSessionConfig({ providerId: 'p', modelId: 'm', voiceId: 'v' }).ok).toBe(false);
    let thrown = null;
    try { contracts.assertRealtimeSessionConfig({ providerId: 'p' }); } catch (e) { thrown = e; }
    expect(errors.isVoiceError(thrown)).toBe(true);
    expect(thrown.code).toBe('invalid_request');
  });

  it('rejects content TTS requests as realtime session configs and vice versa', () => {
    expect(contracts.validateRealtimeSessionConfig(baseContentRequest()).ok).toBe(false);
    const realtimeCfg = { providerId: 'p', modelId: 'm', voiceId: 'v', transport: 'webrtc' };
    const asContent = contracts.validateContentTtsRequest(realtimeCfg);
    expect(asContent.ok).toBe(false);
    expect(asContent.errors.some(function (e) { return e.field === 'transport'; })).toBe(true);
  });

  it('validates realtime state transitions', () => {
    expect(contracts.isValidRealtimeTransition('idle', 'preparing')).toBe(true);
    expect(contracts.isValidRealtimeTransition('idle', 'ready')).toBe(false);
    expect(contracts.isValidRealtimeTransition('preparing', 'connecting')).toBe(true);
    expect(contracts.isValidRealtimeTransition('connecting', 'ready')).toBe(true);
    expect(contracts.isValidRealtimeTransition('ready', 'speaking')).toBe(true);
    expect(contracts.isValidRealtimeTransition('speaking', 'listening')).toBe(true);
    expect(contracts.isValidRealtimeTransition('listening', 'ready')).toBe(true);
    expect(contracts.isValidRealtimeTransition('closing', 'closed')).toBe(true);
    expect(contracts.isValidRealtimeTransition('closed', 'ready')).toBe(false);
    expect(contracts.isValidRealtimeTransition('bogus', 'ready')).toBe(false);
  });

  it('validates realtime events including error, interrupted and tool_call', () => {
    expect(contracts.validateRealtimeEvent({ type: 'session.ready', sessionId: 's1' }).ok).toBe(true);
    expect(contracts.validateRealtimeEvent({ type: 'response.interrupted', sessionId: 's1', itemId: 'i1', playedMs: 100 }).ok).toBe(true);
    expect(contracts.validateRealtimeEvent({ type: 'response.interrupted', sessionId: 's1' }).ok).toBe(false);
    expect(contracts.validateRealtimeEvent({ type: 'error', sessionId: 's1', code: 'rate_limited', message: 'slow down' }).ok).toBe(true);
    expect(contracts.validateRealtimeEvent({ type: 'error', sessionId: 's1', code: 'nope', message: 'x' }).ok).toBe(false);
    expect(contracts.validateRealtimeEvent({ type: 'tool_call', sessionId: 's1', callId: 'c1', name: 'tool' }).ok).toBe(true);
    expect(contracts.validateRealtimeEvent({ type: 'tool_call', sessionId: 's1' }).ok).toBe(false);
    expect(contracts.validateRealtimeEvent({ type: 'content.tts.done', sessionId: 's1' }).ok).toBe(false);
    expect(contracts.validateRealtimeEvent({ type: 'session.ready' }).ok).toBe(false);
  });

  it('mock realtime session follows contract states and emits valid events', async () => {
    const p = mocks.createMockRealtimeProvider();
    const adapter = p.createRealtimeAdapter();
    const cfg = contracts.assertRealtimeSessionConfig({ providerId: 'p', modelId: 'm', voiceId: 'v', transport: 'webrtc' });
    const session = adapter.createSession(cfg);
    expect(contracts.validateRealtimeSession(session).ok).toBe(true);
    const seen = [];
    session.on('session.ready', function (e) { seen.push(e); });
    session.on('response.interrupted', function (e) { seen.push(e); });
    session.on('session.closed', function (e) { seen.push(e); });
    await session.connect();
    expect(session.state).toBe('ready');
    await session.interrupt({ itemId: 'item-9', playedMs: 250 });
    await session.close();
    expect(session.state).toBe('closed');
    expect(seen.length).toBe(3);
    for (const ev of seen) {
      expect(contracts.validateRealtimeEvent(ev).ok).toBe(true);
    }
    expect(seen[1].itemId).toBe('item-9');
  });

  it('enforces workflow isolation between content and realtime capability checks', () => {
    const contentProvider = mocks.createMockContentProvider();
    const contentCaps = contracts.resolveCapabilities(contentProvider.capabilities, contentProvider.models[0].capabilities);
    expect(contracts.checkCapabilityRequirements(contentCaps, { workflow: WORKFLOW.CONTENT_TTS }).ok).toBe(true);
    expect(contracts.checkCapabilityRequirements(contentCaps, { workflow: WORKFLOW.REALTIME }).ok).toBe(false);

    const realtimeProvider = mocks.createMockRealtimeProvider();
    const realtimeCaps = contracts.resolveCapabilities(realtimeProvider.capabilities);
    expect(contracts.checkCapabilityRequirements(realtimeCaps, { workflow: WORKFLOW.REALTIME }).ok).toBe(true);
    expect(contracts.checkCapabilityRequirements(realtimeCaps, { workflow: WORKFLOW.CONTENT_TTS }).ok).toBe(false);
  });

  it('does not accept content results as realtime events or events as audio results', () => {
    const result = mocks.makeAudioResult({ providerId: 'p', modelId: 'm', voiceId: 'v', text: 'hello' });
    expect(contracts.validateRealtimeEvent(result).ok).toBe(false);
    const ev = { type: 'session.ready', sessionId: 's1', seq: 1 };
    expect(contracts.validateVoiceAudioResult(ev).ok).toBe(false);
  });
});
