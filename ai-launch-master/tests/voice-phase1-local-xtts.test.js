'use strict';

// Rokit unified voice — Phase 1 LocalXttsProvider + LegacyVoiceBridge tests.
// Pure local tests: fake voice engine or real voice-engine.js without network.
// No online provider/API/key is used.

const contracts = require('../electron/voice/contracts');
const errs = require('../electron/voice/errors');
const { VOICE_ERROR_CODES } = errs;
const localXtts = require('../electron/voice/providers/local-xtts');
const { createLocalXttsProvider, PROVIDER_ID, MODEL_ID } = localXtts;
const registryModule = require('../electron/voice/registry');
const { createLegacyVoiceBridge } = require('../electron/voice/workflows/legacy-bridge');
const realVoiceEngine = require('../electron/voice-engine');

function makeWav(opts) {
  const o = opts || {};
  const sampleRate = o.sampleRate || 16000;
  const channels = o.channels || 1;
  const bits = o.bits || 16;
  const seconds = o.durationSec || 0.1;
  const blockAlign = channels * (bits / 8);
  const byteRate = sampleRate * blockAlign;
  const dataBytes = Math.max(blockAlign, Math.round(byteRate * seconds));
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bits, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

function makeFakeVoiceEngine(handler, detectHandler) {
  const calls = { testGenerate: [], detectLocalAvailability: [] };
  const engine = {
    KIND_LOCAL: 'LOCAL_MODEL',
    KIND_ONLINE: 'ONLINE_SERVICE',
    testGenerate: function (engineId, config, payload) {
      calls.testGenerate.push({ engineId: engineId, config: config, payload: payload });
      if (handler) return handler(engineId, config, payload);
      return Promise.resolve({
        ok: true,
        audio: makeWav(),
        mime: 'audio/wav',
        durationSec: 0.1,
        languageId: 'en',
        refMime: 'audio/wav',
        refExt: '.wav',
        refSampleRate: 16000,
        refChannels: 1
      });
    },
    detectLocalAvailability: async function (engineId, config) {
      calls.detectLocalAvailability.push({ engineId: engineId, config: config });
      if (detectHandler) return detectHandler(engineId, config);
      return {
        ok: true, ready: true, engineId: engineId, connectionStatus: 'connected',
        responseStatus: 'ok', modelStatus: 'unknown', modelLoaded: null,
        baseUrl: (config && config.baseUrl) || ''
      };
    }
  };
  return { engine: engine, calls: calls };
}

function baseRequest(extra) {
  return Object.assign({
    providerId: PROVIDER_ID,
    modelId: MODEL_ID,
    voiceId: 'voice-ref-1',
    text: 'hello world',
    meta: { refBase64: Buffer.from('reference-audio-bytes').toString('base64'), refMime: 'audio/wav' }
  }, extra || {});
}

async function captureError(promise) {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  throw new Error('Expected promise to reject');
}

describe('Phase 1 · LocalXttsProvider registration and isolation', () => {
  it('is a valid Phase 0 provider and registers as LOCAL_MODEL', () => {
    const fake = makeFakeVoiceEngine();
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    expect(contracts.validateProvider(provider)).toEqual({ ok: true, errors: [] });
    expect(provider.contractVersion).toBe(contracts.CONTRACT_VERSION);
    expect(provider.id).toBe('local-xtts');
    expect(provider.kind).toBe('LOCAL_MODEL');
    expect(provider.providerKind).toBe('LOCAL_MODEL');
    expect(provider.isLocal).toBe(true);
    expect(provider.kind).not.toBe('ONLINE_SERVICE');
    expect(provider.authModes).toEqual(['local-service']);
    expect(provider.models.length).toBe(1);
    expect(provider.models[0].modelId).toBe('xtts-v2');

    const reg = registryModule.createVoiceProviderRegistry();
    expect(reg.register(provider)).toBe(provider);
    expect(reg.getProvider('local-xtts')).toBe(provider);
    expect(reg.hasProvider('local-xtts')).toBe(true);
    expect(reg.isLocalProvider('local-xtts')).toBe(true);
    expect(reg.listProviders().map(function (p) { return p.id; })).toEqual(['local-xtts']);
    expect(reg.listProviders().some(function (p) { return p.kind === 'ONLINE_SERVICE'; })).toBe(false);
    expect(reg.getModel('local-xtts', 'xtts-v2').modelId).toBe('xtts-v2');
  });

  it('rejects duplicate registration and refuses to register XTTS as ONLINE_SERVICE', () => {
    const fake = makeFakeVoiceEngine();
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const reg = registryModule.createVoiceProviderRegistry();
    reg.register(provider);
    expect(function () { reg.register(provider); }).toThrow(/already registered/);

    const reg2 = registryModule.createVoiceProviderRegistry();
    const onlineClone = Object.assign({}, provider, { kind: 'ONLINE_SERVICE', providerKind: 'ONLINE_SERVICE', isLocal: false });
    expect(function () { reg2.register(onlineClone); }).toThrow(/LOCAL_MODEL/);
    expect(reg2.hasProvider('local-xtts')).toBe(false);
  });

  it('default registry lazily registers only local XTTS and supports adapter creation', () => {
    registryModule.resetDefaultRegistry();
    const reg = registryModule.getDefaultRegistry();
    expect(reg.hasProvider('local-xtts')).toBe(true);
    const p = reg.getProvider('local-xtts');
    expect(p.kind).toBe('LOCAL_MODEL');
    const adapter = reg.createContentAdapter('local-xtts', { config: { baseUrl: 'http://127.0.0.1:5002' } });
    expect(contracts.validateContentAdapter(adapter).ok).toBe(true);
    expect(reg.isLocalProvider('local-xtts')).toBe(true);
    registryModule.resetDefaultRegistry();
    expect(registryModule.getDefaultRegistry().hasProvider('local-xtts')).toBe(true);
    registryModule.resetDefaultRegistry();
  });

  it('voice-engine.js online catalog is untouched (no online engine)', () => {
    const online = realVoiceEngine.listEngines().filter(function (e) { return e.kind === realVoiceEngine.KIND_ONLINE; });
    expect(online.length).toBe(0);
    expect(realVoiceEngine.KIND_LOCAL).toBe('LOCAL_MODEL');
    expect(realVoiceEngine.KIND_ONLINE).toBe('ONLINE_SERVICE');
  });

  it('declares honest local capabilities (contentTts only, wav, no realtime)', () => {
    const fake = makeFakeVoiceEngine();
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const caps = provider.capabilities;
    expect(caps.contentTts).toBe(true);
    expect(caps.realtimeConversation).toBe(false);
    expect(caps.formats).toEqual(['wav']);
    expect(caps.sampleRates).toEqual([22050]);
    expect(caps.streaming).toBe('none');
    expect(caps.timestamps).toBe('none');
    expect(caps.ssml).toBe(false);
    expect(caps.rateControl).toBe(false);
    expect(caps.pitchControl).toBe(false);
    expect(caps.cancel).toBe(false);
    expect(caps.languageHints).toBe(true);
    expect(provider.capabilities.contentTts).toBe(true);
    expect(contracts.checkCapabilityRequirements(caps, { workflow: 'contentTts', format: 'wav' }).ok).toBe(true);
    expect(contracts.checkCapabilityRequirements(caps, { workflow: 'realtimeConversation' }).ok).toBe(false);
  });

  it('requires a real voice-engine-like dependency', () => {
    expect(function () {
      createLocalXttsProvider({ deps: { voiceEngine: {} } });
    }).toThrow(/requires voice-engine/);
  });
});

describe('Phase 1 · LocalXttsProvider probe delegation', () => {
  it('delegates probe to voice-engine.detectLocalAvailability(xtts-v2)', async () => {
    const fake = makeFakeVoiceEngine(null, function (engineId, config) {
      return { ok: true, ready: true, engineId: engineId, connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'loaded', modelLoaded: true, baseUrl: config.baseUrl };
    });
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const r = await provider.probe({ baseUrl: 'http://127.0.0.1:5002' });
    expect(fake.calls.detectLocalAvailability).toEqual([{ engineId: 'xtts-v2', config: { baseUrl: 'http://127.0.0.1:5002' } }]);
    expect(r.ok).toBe(true);
    expect(r.ready).toBe(true);
    expect(r.providerId).toBe('local-xtts');
    expect(r.modelId).toBe('xtts-v2');
    expect(r.kind).toBe('LOCAL_MODEL');
    expect(r.modelStatus).toBe('loaded');
  });

  it('maps probe exceptions to a structured failure without throwing', async () => {
    const fake = makeFakeVoiceEngine(null, function () { throw new Error('probe boom'); });
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const r = await provider.probe({ baseUrl: 'http://127.0.0.1:5002' });
    expect(r.ok).toBe(false);
    expect(r.ready).toBe(false);
    expect(r.failureCode).toBe('probe-exception');
    expect(r.failureReason).toMatch(/probe boom/);
    expect(r.providerId).toBe('local-xtts');
    expect(r.error.code).toBe(VOICE_ERROR_CODES.PROTOCOL_ERROR);
  });

  it('works with the real voice-engine when baseUrl is missing (no network)', async () => {
    const provider = createLocalXttsProvider({ deps: { voiceEngine: realVoiceEngine } });
    const r = await provider.probe({ baseUrl: '' });
    expect(r.ok).toBe(false);
    expect(r.providerId).toBe('local-xtts');
    expect(r.engineId).toBe('xtts-v2');
    expect(r.failureCode).toBe('no-baseUrl');
  });
});

describe('Phase 1 · LocalXttsProvider request/capability mapping', () => {
  it('maps ContentTtsRequest fields into the legacy XTTS payload', async () => {
    const fake = makeFakeVoiceEngine();
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const req = baseRequest({ text: '你好，世界', language: 'zh-cn' });
    const result = await adapter.synthesize(req);
    expect(result.status).toBe('complete');
    expect(fake.calls.testGenerate.length).toBe(1);
    const call = fake.calls.testGenerate[0];
    expect(call.engineId).toBe('xtts-v2');
    expect(call.config).toEqual({ baseUrl: 'http://127.0.0.1:5002' });
    expect(call.payload.text).toBe('你好，世界');
    expect(call.payload.refBase64).toBe(req.meta.refBase64);
    expect(call.payload.refMime).toBe('audio/wav');
    expect(call.payload.languageId).toBe('zh-cn');
  });

  it('omits languageId when no language is given', async () => {
    const fake = makeFakeVoiceEngine();
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    await adapter.synthesize(baseRequest());
    expect(fake.calls.testGenerate[0].payload.languageId).toBeUndefined();
  });

  it('resolves reference audio through injected resolveReferenceAudio when meta is absent', async () => {
    const fake = makeFakeVoiceEngine();
    const resolverCalls = [];
    const provider = createLocalXttsProvider({
      deps: {
        voiceEngine: fake.engine,
        resolveReferenceAudio: async function (voiceId, req) {
          resolverCalls.push({ voiceId: voiceId, text: req.text });
          return { refBase64: 'RESOLVED_B64', refMime: 'audio/webm' };
        }
      }
    });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const req = baseRequest({ voiceId: 'profile-9' });
    delete req.meta;
    await adapter.synthesize(req);
    expect(resolverCalls).toEqual([{ voiceId: 'profile-9', text: 'hello world' }]);
    expect(fake.calls.testGenerate[0].payload.refBase64).toBe('RESOLVED_B64');
    expect(fake.calls.testGenerate[0].payload.refMime).toBe('audio/webm');
  });

  it('rejects invalid requests with typed invalid_request', async () => {
    const fake = makeFakeVoiceEngine();
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const e = await captureError(adapter.synthesize(baseRequest({ text: '   ' })));
    expect(errs.isVoiceError(e)).toBe(true);
    expect(e.code).toBe(VOICE_ERROR_CODES.INVALID_REQUEST);
    const e2 = await captureError(adapter.synthesize(baseRequest({ transport: 'ws' })));
    expect(e2.code).toBe(VOICE_ERROR_CODES.INVALID_REQUEST);
    expect(fake.calls.testGenerate.length).toBe(0);
  });

  it('rejects wrong providerId/modelId and unsupported capabilities', async () => {
    const fake = makeFakeVoiceEngine();
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const wrongProvider = await captureError(adapter.synthesize(baseRequest({ providerId: 'other' })));
    expect(wrongProvider.code).toBe(VOICE_ERROR_CODES.INVALID_REQUEST);
    const wrongModel = await captureError(adapter.synthesize(baseRequest({ modelId: 'other-model' })));
    expect(wrongModel.code).toBe(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY);

    const cases = [
      { format: 'mp3' },
      { sampleRate: 16000 },
      { ssml: true },
      { timestamps: 'word' },
      { rate: 1.2 },
      { pitch: 2 },
      { volume: 0.5 },
      { instruction: 'whisper' },
      { style: { emotion: 'happy' } }
    ];
    for (const extra of cases) {
      const e = await captureError(adapter.synthesize(baseRequest(extra)));
      expect(errs.isVoiceError(e)).toBe(true);
      expect(e.code).toBe(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY);
    }
    expect(fake.calls.testGenerate.length).toBe(0);
  });
});

describe('Phase 1 · LocalXttsProvider audio result mapping', () => {
  it('maps XTTS audio + metadata into a contract-valid VoiceAudioResult', async () => {
    const wav = makeWav({ sampleRate: 24000, channels: 1, durationSec: 0.25 });
    const fake = makeFakeVoiceEngine(function () {
      return Promise.resolve({
        ok: true, audio: wav, mime: 'audio/wav; charset=binary', durationSec: 0.25,
        languageId: 'zh-cn', refMime: 'audio/webm', refExt: '.wav', refSampleRate: 16000, refChannels: 1
      });
    });
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const req = baseRequest({ text: '测试文本', language: 'zh-cn' });
    const result = await adapter.synthesize(req);

    expect(contracts.validateVoiceAudioResult(result).ok).toBe(true);
    expect(result.status).toBe('complete');
    expect(result.providerId).toBe(PROVIDER_ID);
    expect(result.modelId).toBe(MODEL_ID);
    expect(result.voiceId).toBe('voice-ref-1');
    expect(result.audio.kind).toBe('buffer');
    expect(result.audio.format).toBe('wav');
    expect(result.audio.mime).toBe('audio/wav');
    expect(result.audio.sampleRate).toBe(24000);
    expect(result.audio.channels).toBe(1);
    expect(result.audio.buffer.equals(wav)).toBe(true);
    expect(result.audio.durationMs).toBeGreaterThan(0);
    expect(result.usage.characters).toBe('测试文本'.length);
    expect(result.providerMeta.engineId).toBe('xtts-v2');
    expect(result.providerMeta.languageId).toBe('zh-cn');
    expect(result.providerMeta.refMime).toBe('audio/webm');
    expect(result.providerMeta.refExt).toBe('.wav');
    expect(result.providerMeta.refSampleRate).toBe(16000);
    expect(result.providerMeta.refChannels).toBe(1);
    expect(result.providerMeta.durationSec).toBe(0.25);
  });

  it('parses WAV metadata directly (sample rate / channels / duration)', () => {
    const wav = makeWav({ sampleRate: 44100, channels: 2, durationSec: 0.5 });
    const meta = localXtts.inspectWavMetadata(wav);
    expect(meta).toBeTruthy();
    expect(meta.format).toBe('wav');
    expect(meta.mime).toBe('audio/wav');
    expect(meta.sampleRate).toBe(44100);
    expect(meta.channels).toBe(2);
    expect(meta.durationMs).toBeGreaterThan(400);
    expect(localXtts.inspectWavMetadata(Buffer.from('not wav'))).toBeNull();
    expect(localXtts.inspectWavMetadata(Buffer.alloc(10))).toBeNull();
  });

  it('rejects non-WAV / missing / empty audio instead of fabricating metadata', async () => {
    const cases = [
      { ok: true, audio: Buffer.from('not-a-wav-buffer-'.repeat(20)), mime: 'audio/wav' },
      { ok: true, audio: Buffer.alloc(0), mime: 'audio/wav' },
      { ok: true, mime: 'audio/wav' }
    ];
    for (const r of cases) {
      const fake = makeFakeVoiceEngine(function () { return Promise.resolve(r); });
      const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
      const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
      const e = await captureError(adapter.synthesize(baseRequest()));
      expect(errs.isVoiceError(e)).toBe(true);
      expect(e.code).toBe(VOICE_ERROR_CODES.PROTOCOL_ERROR);
    }
  });
});

describe('Phase 1 · LocalXttsProvider error mapping', () => {
  const cases = [
    ['no-baseUrl', VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE],
    ['ref-audio-too-small:12', VOICE_ERROR_CODES.INVALID_REQUEST],
    ['ref-format-unrecognized', VOICE_ERROR_CODES.INVALID_REQUEST],
    ['ref-invalid-ext:.bin', VOICE_ERROR_CODES.INVALID_REQUEST],
    ['ref-needs-async-convert', VOICE_ERROR_CODES.INVALID_REQUEST],
    ['XTTS-v2 需要参考音频（speaker_wav）才能合成', VOICE_ERROR_CODES.INVALID_REQUEST],
    ['engine-not-implemented:xtts-v2', VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY],
    ['timeout:60000ms', VOICE_ERROR_CODES.TIMEOUT],
    ['request-error:ECONNREFUSED:connect ECONNREFUSED', VOICE_ERROR_CODES.NETWORK_ERROR],
    ['xtts-no-endpoint-accepted-test-request', VOICE_ERROR_CODES.SERVER_ERROR],
    ['xtts-exception:boom', VOICE_ERROR_CODES.PROTOCOL_ERROR],
    ['something-unexpected', VOICE_ERROR_CODES.PROTOCOL_ERROR]
  ];

  it('maps legacy XTTS error strings to unified VoiceError codes', async () => {
    for (const pair of cases) {
      const fake = makeFakeVoiceEngine(function () {
        return Promise.resolve({
          ok: false, error: pair[0], errorDetail: 'detail-' + pair[0],
          actionableHint: 'hint-' + pair[0], capabilities: { referenceAudio: 'required' }
        });
      });
      const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
      const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
      const e = await captureError(adapter.synthesize(baseRequest()));
      expect(errs.isVoiceError(e)).toBe(true);
      expect(e.code).toBe(pair[1]);
      expect(e.providerId).toBe(PROVIDER_ID);
      expect(e.legacyError).toBe(pair[0]);
      expect(e.legacyResult.error).toBe(pair[0]);
      expect(e.legacyResult.actionableHint).toBe('hint-' + pair[0]);
      expect(e.legacyResult.capabilities).toEqual({ referenceAudio: 'required' });
    }
  });

  it('preserves retryability semantics of mapped codes', () => {
    expect(localXtts.mapXttsError({ error: 'timeout:60000ms' }).retryable).toBe(true);
    expect(localXtts.mapXttsError({ error: 'something-unexpected' }).retryable).toBe(false);
    expect(localXtts.mapXttsError({ error: 'XTTS-v2 需要参考音频（speaker_wav）才能合成' }).code).toBe('invalid_request');
  });

  it('classifies thrown engine exceptions as typed protocol errors', async () => {
    const fake = makeFakeVoiceEngine(function () { throw new Error('engine exploded'); });
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const e = await captureError(adapter.synthesize(baseRequest()));
    expect(errs.isVoiceError(e)).toBe(true);
    expect(e.code).toBe(VOICE_ERROR_CODES.PROTOCOL_ERROR);
    expect(e.message).toMatch(/engine exploded/);
  });

  it('enforces the 25 MB inline audio limit', async () => {
    const huge = Buffer.alloc(contracts.MAX_INLINE_BUFFER_BYTES + 1);
    const fake = makeFakeVoiceEngine(function () {
      return Promise.resolve({ ok: true, audio: huge, mime: 'audio/wav' });
    });
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const e = await captureError(adapter.synthesize(baseRequest()));
    expect(e.code).toBe(VOICE_ERROR_CODES.INVALID_REQUEST);
    expect(e.providerCode).toBe('audio-too-large');
    expect(e.audioBytes).toBe(huge.length);
    expect(e.legacyError).toBe('audio-too-large:' + huge.length);
  });
});

describe('Phase 1 · LocalXttsProvider cancellation and timeout', () => {
  it('rejects a pre-aborted signal as cancelled without calling the engine', async () => {
    const fake = makeFakeVoiceEngine();
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const ac = new AbortController();
    ac.abort();
    const e = await captureError(adapter.synthesize(baseRequest(), { signal: ac.signal }));
    expect(e.code).toBe(VOICE_ERROR_CODES.CANCELLED);
    expect(e.retryable).toBe(false);
    expect(fake.calls.testGenerate.length).toBe(0);
  });

  it('rejects an in-flight abort promptly as cancelled', async () => {
    const fake = makeFakeVoiceEngine(function () {
      return new Promise(function (resolve) {
        setTimeout(function () {
          resolve({ ok: true, audio: makeWav(), mime: 'audio/wav' });
        }, 200);
      });
    });
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const ac = new AbortController();
    const p = adapter.synthesize(baseRequest(), { signal: ac.signal });
    setTimeout(function () { ac.abort(); }, 10);
    const e = await captureError(p);
    expect(e.code).toBe(VOICE_ERROR_CODES.CANCELLED);
  });

  it('rejects as timeout when the adapter deadline passes', async () => {
    const fake = makeFakeVoiceEngine(function () {
      return new Promise(function (resolve) {
        setTimeout(function () { resolve({ ok: true, audio: makeWav(), mime: 'audio/wav' }); }, 200);
      });
    });
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const e = await captureError(adapter.synthesize(baseRequest(), { timeoutMs: 10 }));
    expect(e.code).toBe(VOICE_ERROR_CODES.TIMEOUT);
    expect(e.retryable).toBe(true);
  });

  it('rejects with cancelled for an already aborted request.signal', async () => {
    const fake = makeFakeVoiceEngine();
    const provider = createLocalXttsProvider({ deps: { voiceEngine: fake.engine } });
    const adapter = provider.createContentAdapter({ config: { baseUrl: 'http://127.0.0.1:5002' } });
    const ac = new AbortController();
    ac.abort();
    const req = baseRequest({ signal: ac.signal });
    const e = await captureError(adapter.synthesize(req));
    expect(e.code).toBe(VOICE_ERROR_CODES.CANCELLED);
  });
});

describe('Phase 1 · LegacyVoiceBridge request/result conversion', () => {
  function legacyInput(extra) {
    return Object.assign({
      engineId: 'xtts-v2',
      config: { baseUrl: 'http://127.0.0.1:5002' },
      payload: {
        text: 'legacy text',
        refBase64: Buffer.from('legacy-ref-bytes').toString('base64'),
        refMime: 'audio/webm',
        languageId: 'zh-cn'
      }
    }, extra || {});
  }

  it('converts legacy request into a valid ContentTtsRequest', () => {
    const fake = makeFakeVoiceEngine();
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    const req = bridge.toContentTtsRequest(legacyInput());
    expect(req.providerId).toBe('local-xtts');
    expect(req.modelId).toBe('xtts-v2');
    expect(req.workflow).toBe('contentTts');
    expect(req.voiceId).toBe('legacy-reference-audio');
    expect(req.text).toBe('legacy text');
    expect(req.format).toBe('wav');
    expect(req.language).toBe('zh-cn');
    expect(req.meta.refBase64).toBe(legacyInput().payload.refBase64);
    expect(req.meta.refMime).toBe('audio/webm');
    expect(contracts.validateContentTtsRequest(req).ok).toBe(true);
  });

  it('uses explicit voiceId/profileId from legacy payload when present', () => {
    const fake = makeFakeVoiceEngine();
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    const req1 = bridge.toContentTtsRequest(legacyInput({ payload: { text: 't', refBase64: 'QQ==', refMime: 'audio/wav', voiceId: 'v-1' } }));
    expect(req1.voiceId).toBe('v-1');
    const req2 = bridge.toContentTtsRequest(legacyInput({ payload: { text: 't', refBase64: 'QQ==', refMime: 'audio/wav', profileId: 'p-2' } }));
    expect(req2.voiceId).toBe('p-2');
  });

  it('rejects non-XTTS engines in toContentTtsRequest with legacy error text', () => {
    const fake = makeFakeVoiceEngine();
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    let err;
    try { bridge.toContentTtsRequest(legacyInput({ engineId: 'f5-tts' })); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY);
    expect(err.legacyError).toBe('engine-not-implemented:f5-tts');
  });

  it('converts VoiceAudioResult back to legacy engine result and IPC result', async () => {
    const wav = makeWav({ sampleRate: 24000, channels: 1, durationSec: 0.25 });
    const fake = makeFakeVoiceEngine(function (engineId, config, payload) {
      return Promise.resolve({
        ok: true, audio: wav, mime: 'audio/wav', durationSec: 0.25,
        languageId: payload.languageId || 'en', refMime: payload.refMime,
        refExt: '.wav', refSampleRate: 16000, refChannels: 1
      });
    });
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    const r = await bridge.generate(legacyInput());
    expect(r.ok).toBe(true);
    expect(Buffer.isBuffer(r.audio)).toBe(true);
    expect(r.audio.equals(wav)).toBe(true);
    expect(r.mime).toBe('audio/wav');
    expect(r.durationSec).toBe(0.25);
    expect(r.languageId).toBe('zh-cn');
    expect(r.refMime).toBe('audio/webm');
    expect(r.refExt).toBe('.wav');
    expect(r.refSampleRate).toBe(16000);
    expect(r.refChannels).toBe(1);
    expect(r.sentTextLength).toBe('legacy text'.length);

    const ipc = bridge.toLegacyIpcResult(r, { sentTextLength: 'legacy text'.length });
    expect(ipc.ok).toBe(true);
    expect(ipc.mime).toBe('audio/wav');
    expect(ipc.durationSec).toBe(0.25);
    expect(ipc.audioBytes).toBe(wav.length);
    expect(ipc.audioBase64).toBe(wav.toString('base64'));
    expect(ipc.languageId).toBe('zh-cn');
    expect(ipc.sentTextLength).toBe('legacy text'.length);
    expect(ipc.refMime).toBe('audio/webm');
    expect(ipc.refExt).toBe('.wav');
    expect(ipc.refSampleRate).toBe(16000);
    expect(ipc.refChannels).toBe(1);
  });

  it('generateIpcResult emits the same legacy IPC fields', async () => {
    const wav = makeWav();
    const fake = makeFakeVoiceEngine(function (engineId, config, payload) {
      return Promise.resolve({ ok: true, audio: wav, mime: 'audio/wav', durationSec: 0.1, languageId: payload.languageId || 'en', refMime: 'audio/wav', refExt: '.wav', refSampleRate: 16000, refChannels: 1 });
    });
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    const ipc = await bridge.generateIpcResult(legacyInput());
    expect(ipc).toMatchObject({
      ok: true, mime: 'audio/wav', durationSec: 0.1, audioBytes: wav.length,
      languageId: 'zh-cn', sentTextLength: 'legacy text'.length,
      refMime: 'audio/wav', refExt: '.wav', refSampleRate: 16000, refChannels: 1
    });
    expect(ipc.audioBase64).toBe(wav.toString('base64'));
  });

  it('preserves legacy failure fields exactly (error/detail/hint/capabilities)', async () => {
    const fake = makeFakeVoiceEngine(function () {
      return Promise.resolve({
        ok: false,
        error: 'XTTS-v2 需要参考音频（speaker_wav）才能合成，且不能使用默认音色。请先在「声音档案」保存一段录音，再选为当前配音。',
        capabilities: { referenceAudio: 'required' }
      });
    });
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    const r = await bridge.generate(legacyInput());
    expect(r).toEqual({
      ok: false,
      error: 'XTTS-v2 需要参考音频（speaker_wav）才能合成，且不能使用默认音色。请先在「声音档案」保存一段录音，再选为当前配音。',
      capabilities: { referenceAudio: 'required' }
    });
  });

  it('preserves legacy server failure detail and actionable hint', async () => {
    const fake = makeFakeVoiceEngine(function () {
      return Promise.resolve({
        ok: false,
        error: 'xtts-no-endpoint-accepted-test-request',
        errorDetail: 'form: http-500',
        actionableHint: '请检查端口 5002'
      });
    });
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    const r = await bridge.generate(legacyInput());
    expect(r).toEqual({
      ok: false,
      error: 'xtts-no-endpoint-accepted-test-request',
      errorDetail: 'form: http-500',
      actionableHint: '请检查端口 5002'
    });
  });

  it('returns legacy engine-not-implemented for non-XTTS engines', async () => {
    const fake = makeFakeVoiceEngine();
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    const r = await bridge.generate({ engineId: 'f5-tts', config: {}, payload: { text: 'hi' } });
    expect(r).toEqual({ ok: false, error: 'engine-not-implemented:f5-tts' });
    expect(fake.calls.testGenerate.length).toBe(0);
  });

  it('returns legacy audio-too-large when XTTS audio exceeds 25 MB', async () => {
    const huge = Buffer.alloc(contracts.MAX_INLINE_BUFFER_BYTES + 1);
    const fake = makeFakeVoiceEngine(function () {
      return Promise.resolve({ ok: true, audio: huge, mime: 'audio/wav', durationSec: 1 });
    });
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    const r = await bridge.generate(legacyInput());
    expect(r).toEqual({ ok: false, error: 'audio-too-large:' + huge.length });
    const ipc = bridge.toLegacyIpcResult(r, { sentTextLength: 11 });
    expect(ipc).toEqual({ ok: false, error: 'audio-too-large:' + huge.length });
  });

  it('toLegacyIpcResult applies the 25 MB guard independently', () => {
    const fake = makeFakeVoiceEngine();
    const bridge = createLegacyVoiceBridge({ voiceEngine: fake.engine });
    const huge = Buffer.alloc(contracts.MAX_INLINE_BUFFER_BYTES + 1);
    const out = bridge.toLegacyIpcResult({ ok: true, audio: huge, mime: 'audio/wav' });
    expect(out).toEqual({ ok: false, error: 'audio-too-large:' + huge.length });
  });
});

describe('Phase 1 · LegacyVoiceBridge old workflow compatibility', () => {
  it('matches real voiceEngine.testGenerate failures without network access', async () => {
    const bridge = createLegacyVoiceBridge({ voiceEngine: realVoiceEngine });

    const f5Direct = await realVoiceEngine.testGenerate('f5-tts', {}, { text: 'hi' });
    const f5Bridge = await bridge.generate({ engineId: 'f5-tts', config: {}, payload: { text: 'hi' } });
    expect(f5Bridge).toEqual(f5Direct);

    const noUrlDirect = await realVoiceEngine.testGenerate('xtts-v2', {}, { text: 'hi', refBase64: '' });
    const noUrlBridge = await bridge.generate({ engineId: 'xtts-v2', config: {}, payload: { text: 'hi', refBase64: '' } });
    expect(noUrlBridge).toEqual(noUrlDirect);

    const missingRefCfg = { baseUrl: 'http://127.0.0.1:59999' };
    const missingRefDirect = await realVoiceEngine.testGenerate('xtts-v2', missingRefCfg, { text: 'hi', refBase64: '' });
    const missingRefBridge = await bridge.generate({ engineId: 'xtts-v2', config: missingRefCfg, payload: { text: 'hi', refBase64: '' } });
    expect(missingRefBridge).toEqual(missingRefDirect);
    expect(missingRefBridge.ok).toBe(false);
    expect(missingRefBridge.error).toMatch(/speaker_wav/);
  });

  it('main.js routes test-generate through LegacyVoiceBridge and keeps response fields', () => {
    const fs = require('fs');
    const path = require('path');
    const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    expect(main).toMatch(/createLegacyVoiceBridge\(\{\s*voiceEngine:\s*voiceEngine\s*\}\)/);
    expect(main).toMatch(/legacyVoiceBridge\.generate\(\{\s*engineId:\s*id,\s*config:\s*cfg,\s*payload:\s*pl\s*\}\)/);
    expect(main).toMatch(/audio-too-large:/);
    expect(main).toMatch(/25 \* 1024 \* 1024/);
    expect(main).toMatch(/refMime:\s*r\.refMime\s*\|\|\s*''/);
    expect(main).toMatch(/refExt:\s*r\.refExt\s*\|\|\s*''/);
    expect(main).toMatch(/audioBase64:\s*r\.audio\.toString\('base64'\)/);
    expect(main).toMatch(/audioBytes:\s*r\.audio\.length/);
  });

  it('preload.js still exposes the legacy voiceEngineTestGenerate API unchanged', () => {
    const fs = require('fs');
    const path = require('path');
    const preload = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
    expect(preload).toMatch(/voiceEngineTestGenerate:\s*\(payload\)\s*=>\s*ipcRenderer\.invoke\('voice-engine:test-generate'/);
    expect(preload).toMatch(/voiceEngineDetectLocal:/);
    expect(preload).toMatch(/voiceEngineList:/);
  });

  it('renderer legacy calls are untouched (single/batch still call voiceEngineTestGenerate)', () => {
    const fs = require('fs');
    const path = require('path');
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    expect(html).toMatch(/window\.api\.voiceEngineTestGenerate\(\{/);
    expect(html).toMatch(/engineId:\s*ve\.engineId,[\s\S]{0,120}payload:\s*\{\s*text:/);
  });
});
