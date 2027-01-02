'use strict';

// OpenAI GPT Realtime service-level tests through the unified online TTS service.
// Every WebSocket session is mocked; no real API, credentials or billing.

const fs = require('fs');
const os = require('os');
const path = require('path');
const credentials = require('../electron/voice/credentials');
const {
  createOnlineTtsService,
  CONFIG_FILE_NAME,
  OPENAI_GPT_PROVIDER_ID
} = require('../electron/voice/online-tts-service');
const fx = require('./helpers/voice-openai-fixtures');
const exFx = require('./helpers/voice-expansion-fixtures');

const MOCK_KEY = fx.MOCK_OPENAI_KEY;
const OTHER_KEY = 'mock-service-deepseek-key-0123456789';
const tempDirs = [];

function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-openai-svc-'));
  tempDirs.push(d);
  return d;
}

function makeService(opts) {
  const o = opts || {};
  const dir = o.dir || makeTempDir();
  const backend = o.backend || credentials.createMemoryBackend();
  const credentialStore = o.credentialStore || credentials.createVoiceCredentialStore({ backend: backend });
  const factory = o.factory || fx.createOpenAIServerFactory(o.server || {});
  const service = createOnlineTtsService({
    userDataDir: dir,
    credentialStore: credentialStore,
    webSocketFactory: factory,
    timeoutMs: o.timeoutMs || 5000
  });
  return { dir, backend, credentialStore, factory, service };
}

async function waitFor(fn, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < (timeoutMs || 1000)) {
    if (fn()) return true;
    await new Promise(function (r) { setTimeout(r, 2); });
  }
  return false;
}

afterAll(function () {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  }
});

describe('OpenAI GPT Realtime service · engine descriptor and credentials', function () {
  it('lists openai-gpt with truthful parameter controls, official voices and no clone capability', function () {
    const s = makeService();
    const engines = s.service.listOnlineEngines();
    const e = engines.find(function (x) { return x.id === 'openai-gpt'; });
    expect(e).toBeTruthy();
    expect(OPENAI_GPT_PROVIDER_ID).toBe('openai-gpt');
    expect(e.label).toBe('OpenAI GPT');
    expect(e.kind).toBe('ONLINE_SERVICE');
    expect(e.online).toBe(true);
    expect(e.implemented).toBe(true);
    expect(e.providerId).toBe('openai-gpt');
    expect(e.modelId).toBe('gpt-realtime-2.1-mini');
    expect(e.capabilities).toMatchObject({
      contentTts: true,
      realtimeConversation: false,
      outputFormat: 'wav/pcm',
      voiceClone: false,
      rateControl: true,
      pitchControl: false,
      streaming: 'none',
      timestamps: 'none',
      ssml: false,
      cancel: true
    });
    expect(e.defaults).toMatchObject({
      region: 'global', workspaceId: '', modelId: 'gpt-realtime-2.1-mini',
      voiceId: 'marin', format: 'wav', sampleRate: 24000, speed: 1
    });
    expect(e.supportedRegions).toEqual(['global']);
    expect(e.supportedFormats).toEqual(['wav', 'pcm']);
    expect(e.supportedSampleRates).toEqual([24000]);
    expect(e.models).toEqual([{ modelId: 'gpt-realtime-2.1-mini', displayName: 'GPT-Realtime-2.1 mini', lifecycle: 'current' }]);
    expect(e.voices.length).toBe(10);
    expect(e.voices.map(function (v) { return v.voiceId; }).sort())
      .toEqual(['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'marin', 'sage', 'shimmer', 'verse']);
    const speed = e.parameterControls.find(function (c) { return c.key === 'speed'; });
    const instruction = e.parameterControls.find(function (c) { return c.key === 'instruction'; });
    expect(speed).toMatchObject({ type: 'range', min: 0.25, max: 1.5, step: 0.05, default: 1 });
    expect(instruction).toMatchObject({ type: 'textarea', maxLength: 1000 });
    expect(e.parameterControls.some(function (c) { return c.key === 'pitch'; })).toBe(false);
    expect(e.parameterControls.some(function (c) { return c.key === 'volume'; })).toBe(false);
    expect(e.cloneSpec.supported).toBe(false);
    expect(JSON.stringify(e)).not.toMatch(/apiKey"|secret/i);

    const voices = s.service.listProviderVoices('openai-gpt');
    expect(voices.ok).toBe(true);
    expect(voices.voices.length).toBe(10);
    expect(voices.voices.every(function (v) { return v.source === 'system'; })).toBe(true);
  });

  it('stores config/key in the openai-gpt slot only and keeps other providers isolated', async function () {
    const s = makeService();
    const ds = await s.service.saveProvider('deepseek', {
      config: exFx.deepseekConfig(), apiKey: OTHER_KEY
    });
    expect(ds.ok).toBe(true);
    expect(ds.status.ready).toBe(true);

    const saved = await s.service.saveProvider('openai-gpt', {
      config: fx.openaiConfig({ voiceId: 'sage', speed: 1.2, instruction: '平稳朗读' }),
      apiKey: MOCK_KEY
    });
    expect(saved.ok).toBe(true);
    expect(saved.providerId).toBe('openai-gpt');
    expect(saved.config.voiceId).toBe('sage');
    expect(saved.config.speed).toBe(1.2);
    expect(saved.config.instruction).toBe('平稳朗读');
    expect(saved.status.configured).toBe(true);
    expect(saved.status.ready).toBe(true);
    expect(saved.credentialBinding).toMatchObject({ workspaceId: '', region: 'global' });
    expect(JSON.stringify(saved)).not.toContain(MOCK_KEY);

    expect(await s.credentialStore.getApiKey('openai-gpt')).toBe(MOCK_KEY);
    expect(await s.credentialStore.getApiKey('deepseek')).toBe(OTHER_KEY);

    const rawConfig = fs.readFileSync(path.join(s.dir, CONFIG_FILE_NAME), 'utf8');
    expect(rawConfig).not.toContain(MOCK_KEY);
    expect(rawConfig).not.toContain(OTHER_KEY);
    expect(rawConfig).not.toContain('apiKey');
    const parsed = JSON.parse(rawConfig);
    expect(Object.keys(parsed.providers).sort()).toEqual(['deepseek', 'openai-gpt']);

    const cfg = await s.service.getProviderConfig('openai-gpt');
    expect(cfg.ok).toBe(true);
    expect(cfg.config.voiceId).toBe('sage');
    expect(cfg.status.ready).toBe(true);
    expect(JSON.stringify(cfg)).not.toContain(MOCK_KEY);

    // Changing the workspace binding without re-saving the key invalidates readiness.
    const moved = await s.service.saveProvider('openai-gpt', {
      config: fx.openaiConfig({ workspaceId: 'ws-openai-other', voiceId: 'sage', speed: 1.2 })
    });
    expect(moved.ok).toBe(true);
    expect(moved.status.configured).toBe(true);
    expect(moved.status.ready).toBe(false);
    expect(moved.status.reason).toBe('credential-binding-mismatch');
    expect(moved.status.bindingMismatch).toBe('workspace-mismatch');
    const fixed = await s.service.saveProvider('openai-gpt', {
      config: fx.openaiConfig({ workspaceId: 'ws-openai-other', voiceId: 'sage', speed: 1.2 }),
      apiKey: MOCK_KEY
    });
    expect(fixed.ok).toBe(true);
    expect(fixed.status.ready).toBe(true);

    // Clearing OpenAI GPT credentials must not touch DeepSeek.
    const cleared = await s.service.clearProviderKey('openai-gpt');
    expect(cleared.ok).toBe(true);
    expect(cleared.status.configured).toBe(false);
    expect(cleared.status.ready).toBe(false);
    expect(cleared.status.reason).toBe('no-api-key');
    expect(await s.credentialStore.getApiKey('openai-gpt')).toBe(null);
    const dsStatus = await s.service.getProviderStatus('deepseek');
    expect(dsStatus.configured).toBe(true);
    expect(dsStatus.ready).toBe(true);
    expect(await s.credentialStore.getApiKey('deepseek')).toBe(OTHER_KEY);
  });

  it('rejects invalid config, secret overrides and bad keys without leaking secrets or connecting', async function () {
    const s = makeService({ server: { chunks: [fx.makePcmBytes(256)] } });
    const secretInConfig = await s.service.saveProvider('openai-gpt', {
      config: fx.openaiConfig({ apiKey: MOCK_KEY }), apiKey: MOCK_KEY
    });
    expect(secretInConfig.ok).toBe(false);
    expect(JSON.stringify(secretInConfig)).not.toContain(MOCK_KEY);

    const badConfig = await s.service.saveProvider('openai-gpt', {
      config: fx.openaiConfig({ voiceId: 'not-a-voice', sampleRate: 16000, format: 'mp3' })
    });
    expect(badConfig.ok).toBe(false);
    expect(badConfig.errors.length).toBeGreaterThan(0);

    const badKey = await s.service.saveProvider('openai-gpt', {
      config: fx.openaiConfig(), apiKey: 'bad key with spaces'
    });
    expect(badKey.ok).toBe(false);
    expect(JSON.stringify(badKey)).not.toContain('bad key with spaces');
    const st = await s.service.getProviderStatus('openai-gpt');
    expect(st.configured).toBe(false);
    expect(st.ready).toBe(false);
    expect(st.reason).toBe('no-api-key');

    const saved = await s.service.saveProvider('openai-gpt', {
      config: fx.openaiConfig(), apiKey: MOCK_KEY
    });
    expect(saved.ok).toBe(true);
    const secretOverride = await s.service.generateLegacy({
      engineId: 'openai-gpt',
      payload: { text: '你好' },
      config: { apiKey: MOCK_KEY }
    });
    expect(secretOverride.ok).toBe(false);
    expect(secretOverride.providerCode).toBe('secret-in-config');
    expect(JSON.stringify(secretOverride)).not.toContain(MOCK_KEY);

    const emptyText = await s.service.generateLegacy({
      engineId: 'openai-gpt', payload: { text: '   ' }
    });
    expect(emptyText.ok).toBe(false);
    expect(emptyText.code).toBe('invalid_request');
    expect(s.factory.connections.length).toBe(0);
    expect(s.service.audioStore.stats().entries).toBe(0);
  });
});

describe('OpenAI GPT Realtime service · unified generateLegacy workflow', function () {
  it('synthesizes, persists audio and returns legacy-compatible fields with mapped parameters', async function () {
    const pcmA = fx.makePcmBytes(480, 0x21);
    const pcmB = fx.makePcmBytes(1024, 0x42);
    const s = makeService({
      server: {
        chunks: [pcmA, pcmB],
        responseId: 'resp_svc_1',
        usage: { input_tokens: 7, output_tokens: 14, total_tokens: 21 }
      }
    });
    const saved = await s.service.saveProvider('openai-gpt', {
      config: fx.openaiConfig({ voiceId: 'coral', speed: 1.25, instruction: '活泼一点' }),
      apiKey: MOCK_KEY
    });
    expect(saved.ok).toBe(true);
    expect(saved.status.ready).toBe(true);

    const text = '统一在线语音服务字幕测试。';
    const out = await s.service.generateLegacy({
      engineId: 'openai-gpt',
      payload: { text: text, languageId: 'zh-cn' }
    });
    expect(out.ok).toBe(true);
    expect(out.engineId).toBe('openai-gpt');
    expect(out.providerId).toBe('openai-gpt');
    expect(out.modelId).toBe('gpt-realtime-2.1-mini');
    expect(out.voiceId).toBe('coral');
    expect(out.mime).toBe('audio/wav');
    expect(out.format).toBe('wav');
    expect(out.durationSec).toBeGreaterThan(0);
    expect(out.audioBytes).toBe(44 + pcmA.length + pcmB.length);
    expect(out.audioBase64.length).toBeGreaterThan(100);
    expect(Buffer.from(out.audioBase64, 'base64').subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(out.sentTextLength).toBe(text.length);
    expect(out.requestId).toBe('resp_svc_1');
    expect(out.usage).toEqual({ inputTokens: 7, outputTokens: 14, totalTokens: 21 });
    expect(out.audioRef).toBeTruthy();
    expect(out.audioStorage).toBeTruthy();
    expect(s.service.audioStore.has(out.audioRef)).toBe(true);
    expect(s.service.audioStore.stats().entries).toBe(1);
    expect(JSON.stringify(out)).not.toContain(MOCK_KEY);
    expect(JSON.stringify(s.service.audioStore.listMetadata())).not.toContain(MOCK_KEY);

    expect(s.factory.requests.length).toBe(1);
    expect(s.factory.requests[0].url).toBe('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
    expect(s.factory.requests[0].headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    const conn = s.factory.connections[0];
    expect(conn.sent.map(function (e) { return e.type; }))
      .toEqual(['session.update', 'conversation.item.create', 'response.create']);
    expect(conn.sent[0].session.audio.output).toEqual({
      format: { type: 'audio/pcm', rate: 24000 }, voice: 'coral', speed: 1.25
    });
    expect(conn.sent[0].session.instructions).toBe('活泼一点');
    expect(conn.sent[1].item.content[0].text).toBe(text);
    expect(conn.sent[2]).toEqual({ type: 'response.create', response: { output_modalities: ['audio'] } });
  });

  it('applies per-request config overrides without persisting them and wraps PCM into WAV', async function () {
    const pcm = fx.makePcmBytes(512, 0x33);
    const s = makeService({ server: { chunks: [pcm] } });
    await s.service.saveProvider('openai-gpt', { config: fx.openaiConfig(), apiKey: MOCK_KEY });

    const out = await s.service.generateLegacy({
      engineId: 'openai-gpt',
      payload: { text: '覆盖参数测试' },
      config: { voiceId: 'cedar', format: 'pcm', speed: 1.4, instruction: '低沉缓慢' }
    });
    expect(out.ok).toBe(true);
    expect(out.voiceId).toBe('cedar');
    expect(out.format).toBe('wav');
    expect(out.mime).toBe('audio/wav');
    expect(out.audioBytes).toBe(44 + pcm.length);
    expect(Buffer.from(out.audioBase64, 'base64').subarray(0, 4).toString('ascii')).toBe('RIFF');
    const conn = s.factory.connections[0];
    expect(conn.sent[0].session.audio.output).toEqual({
      format: { type: 'audio/pcm', rate: 24000 }, voice: 'cedar', speed: 1.4
    });
    expect(conn.sent[0].session.instructions).toBe('低沉缓慢');

    const cfg = await s.service.getProviderConfig('openai-gpt');
    expect(cfg.config.voiceId).toBe('marin');
    expect(cfg.config.format).toBe('wav');
    expect(cfg.config.speed).toBe(1);
    expect(cfg.config.instruction).toBeUndefined();
  });

  it('returns partial success/failure for a batch and never leaks keys', async function () {
    const pcm = fx.makePcmBytes(400, 0x44);
    const s = makeService({
      server: {
        connections: [
          { chunks: [pcm], responseId: 'resp_batch_ok' },
          {
            errorOnResponseCreate: {
              type: 'invalid_request_error', code: 'invalid_api_key',
              message: 'invalid key ' + MOCK_KEY
            }
          }
        ]
      }
    });
    await s.service.saveProvider('openai-gpt', { config: fx.openaiConfig(), apiKey: MOCK_KEY });
    const runId = 'openai-batch-run-1';
    const first = await s.service.generateLegacy({
      engineId: 'openai-gpt', payload: { text: '第一条字幕', runId: runId }
    });
    const second = await s.service.generateLegacy({
      engineId: 'openai-gpt', payload: { text: '第二条字幕', runId: runId }
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(second.code).toBe('auth_failed');
    expect(second.runId).toBe(runId);
    expect(second.providerId).toBe('openai-gpt');
    expect(JSON.stringify(second)).not.toContain(MOCK_KEY);
    expect(s.factory.connections.length).toBe(2);
    expect(s.service.audioStore.stats().entries).toBe(1);
  });

  it('returns timeout and cancellation results through the service', async function () {
    const timed = makeService({ timeoutMs: 40, server: { hang: 'session' } });
    await timed.service.saveProvider('openai-gpt', { config: fx.openaiConfig(), apiKey: MOCK_KEY });
    const tOut = await timed.service.generateLegacy({
      engineId: 'openai-gpt', payload: { text: '超时测试' }
    });
    expect(tOut.ok).toBe(false);
    expect(tOut.code).toBe('timeout');
    expect(tOut.cancelled).toBe(false);
    expect(timed.factory.connections.length).toBe(1);
    expect(timed.factory.connections[0].closeCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(tOut)).not.toContain(MOCK_KEY);

    const cancelling = makeService({ timeoutMs: 5000, server: { hang: 'session' } });
    await cancelling.service.saveProvider('openai-gpt', { config: fx.openaiConfig(), apiKey: MOCK_KEY });
    const runId = 'openai-cancel-run-1';
    const pending = cancelling.service.generateLegacy({
      engineId: 'openai-gpt', payload: { text: '等待取消的字幕', runId: runId }
    });
    expect(await waitFor(function () {
      return cancelling.factory.connections.length === 1 &&
        cancelling.factory.connections[0].sent.length === 1;
    })).toBe(true);
    const cancelRes = cancelling.service.cancelRun(runId);
    expect(cancelRes.cancelled).toBe(true);
    expect(cancelRes.activeCount).toBe(1);
    const out = await pending;
    expect(out.ok).toBe(false);
    expect(out.code).toBe('cancelled');
    expect(out.cancelled).toBe(true);
    expect(out.runId).toBe(runId);
    expect(out.providerId).toBe('openai-gpt');
    expect(cancelling.factory.connections[0].closeCalls.length).toBeGreaterThan(0);

    const again = await cancelling.service.generateLegacy({
      engineId: 'openai-gpt', payload: { text: '取消后的请求', runId: runId }
    });
    expect(again.ok).toBe(false);
    expect(again.code).toBe('cancelled');
    expect(cancelling.factory.connections.length).toBe(1);
  });
});
