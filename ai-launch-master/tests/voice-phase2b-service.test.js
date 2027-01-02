'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const credentials = require('../electron/voice/credentials');
const {
  createOnlineTtsService,
  detectLegacyLanguageId,
  CONFIG_FILE_NAME
} = require('../electron/voice/online-tts-service');
const fx = require('./helpers/voice-phase2b-fixtures');

const MOCK_KEY = 'mock-qwen-key-service-0123456789';
const MOCK_KEY_2 = 'mock-qwen-key-rotated-9876543210';
const tempDirs = [];

function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-p2b-svc-'));
  tempDirs.push(d);
  return d;
}

function makeService(opts) {
  const o = opts || {};
  const dir = o.dir || makeTempDir();
  const backend = credentials.createMemoryBackend();
  const credentialStore = credentials.createVoiceCredentialStore({ backend: backend });
  const transport = o.transport || fx.createMockTransport([]);
  const service = createOnlineTtsService({
    userDataDir: dir,
    credentialStore: credentialStore,
    httpClient: transport,
    timeoutMs: o.timeoutMs || 5000
  });
  return { dir, backend, credentialStore, transport, service };
}

async function configure(service, overrides, apiKey) {
  return service.saveQwen({
    config: fx.makeBaseConfig(overrides),
    apiKey: apiKey === undefined ? MOCK_KEY : apiKey
  });
}

async function waitFor(fn, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < (timeoutMs || 1000)) {
    if (fn()) return true;
    await new Promise(function (r) { setTimeout(r, 5); });
  }
  return false;
}

afterAll(function () {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  }
});

describe('Phase 2B online TTS service · engine list and local status', function () {
  it('lists Qwen as a registered online service with safe defaults and voices', function () {
    const s = makeService();
    const list = s.service.listEngines();
    expect(list.length).toBe(1);
    const e = list[0];
    expect(e.id).toBe('aliyun-qwen');
    expect(e.kind).toBe('ONLINE_SERVICE');
    expect(e.kind).not.toBe('LOCAL_MODEL');
    expect(e.online).toBe(true);
    expect(e.isLocal).toBe(false);
    expect(e.implemented).toBe(true);
    expect(e.providerId).toBe('aliyun-qwen');
    expect(e.modelId).toBe('qwen-audio-3.1-tts-flash');
    expect(e.capabilities).toEqual({ referenceAudio: 'no', languages: 'multi', outputFormat: 'mp3/wav/opus' });
    expect(e.supportedRegions).toEqual(['cn-beijing', 'ap-southeast-1', 'eu-central-1']);
    expect(e.supportedFormats).toEqual(['mp3', 'wav', 'opus']);
    expect(e.voices.length).toBe(8);
    expect(e.voices.every(function (v) { return v.source === 'system'; })).toBe(true);
    expect(e.defaults).toMatchObject({
      region: 'cn-beijing', workspaceId: '', voiceId: 'longanhuan_v3.1', format: 'mp3', sampleRate: 24000
    });
    // No credential fields in engine descriptor.
    expect(JSON.stringify(e)).not.toMatch(/apiKey|secret|token/i);
  });

  it('reports local-only status without network calls and never returns a key', async function () {
    const s = makeService();
    const st = await s.service.getQwenStatus();
    expect(st.providerId).toBe('aliyun-qwen');
    expect(st.slot).toBe('api-key');
    expect(st.configured).toBe(false);
    expect(st.configValid).toBe(false);
    expect(st.ready).toBe(false);
    expect(st.reason).toBe('no-api-key');
    expect(st.bindingMatches).toBeNull();
    expect(st.configErrors.length).toBeGreaterThan(0);
    const cfg = await s.service.getQwenConfig();
    expect(cfg.ok).toBe(true);
    expect(cfg.config.region).toBe('cn-beijing');
    expect(cfg.config.workspaceId).toBe('');
    expect(cfg.credentialBinding).toBeNull();
    expect(s.transport.calls.request.length + s.transport.calls.download.length).toBe(0);
    expect(JSON.stringify(st)).not.toMatch(/apiKey/);
  });
});

describe('Phase 2B online TTS service · save, credential binding and clear', function () {
  it('persists non-sensitive config separately from credentials and reports ready', async function () {
    const s = makeService();
    const res = await configure(s.service);
    expect(res.ok).toBe(true);
    expect(res.config).toMatchObject({
      region: 'cn-beijing', workspaceId: fx.TEST_WORKSPACE,
      modelId: 'qwen-audio-3.1-tts-flash', voiceId: 'longanhuan_v3.1', format: 'mp3', sampleRate: 24000
    });
    expect(res.credentialBinding.workspaceId).toBe(fx.TEST_WORKSPACE);
    expect(res.credentialBinding.region).toBe('cn-beijing');
    expect(typeof res.credentialBinding.updatedAt).toBe('string');
    expect(res.status.ready).toBe(true);
    expect(res.status.reason).toBeNull();
    expect(res.status.configured).toBe(true);
    expect(res.status.configValid).toBe(true);
    expect(res.status.bindingMatches).toBe(true);
    expect(res.status.bindingMismatch).toBeNull();

    // Config file: correct path, no API key or secret fields anywhere.
    const filePath = path.join(s.dir, CONFIG_FILE_NAME);
    expect(s.service.configPath).toBe(filePath);
    expect(fs.existsSync(filePath)).toBe(true);
    const raw = fs.readFileSync(filePath, 'utf8');
    expect(raw).not.toContain(MOCK_KEY);
    expect(raw).not.toMatch(/apiKey|api_key|authorization|secret|token/i);
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.providers['aliyun-qwen'].workspaceId).toBe(fx.TEST_WORKSPACE);
    expect(parsed.providers['aliyun-qwen'].credentialBinding).toMatchObject({
      workspaceId: fx.TEST_WORKSPACE, region: 'cn-beijing'
    });
    // Key is only in the credential store.
    expect(await s.credentialStore.getApiKey('aliyun-qwen')).toBe(MOCK_KEY);

    const cfg = await s.service.getQwenConfig();
    expect(JSON.stringify(cfg)).not.toContain(MOCK_KEY);
    expect(cfg.status.ready).toBe(true);
    expect(s.transport.calls.request.length).toBe(0);
  });

  it('rejects secret-in-config and invalid config without overwriting prior state', async function () {
    const s = makeService();
    await configure(s.service);
    const filePath = s.service.configPath;
    const before = fs.readFileSync(filePath, 'utf8');

    const badSecret = await s.service.saveQwen({
      config: Object.assign(fx.makeBaseConfig(), { apiKey: 'LEAKED-KEY' })
    });
    expect(badSecret.ok).toBe(false);
    expect(badSecret.error.code).toBe('invalid_request');
    expect(JSON.stringify(badSecret)).not.toContain('LEAKED-KEY');

    const badFormat = await s.service.saveQwen({
      config: fx.makeBaseConfig({ format: 'pcm', workspaceId: 'ws-other' })
    });
    expect(badFormat.ok).toBe(false);
    expect(badFormat.errors.some(function (e) { return e.field === 'format'; })).toBe(true);

    const badKey = await s.service.saveQwen({
      config: fx.makeBaseConfig({ workspaceId: 'ws-other' }),
      apiKey: 'bad key with spaces'
    });
    expect(badKey.ok).toBe(false);
    expect(badKey.error.code).toBe('invalid_request');

    expect(fs.readFileSync(filePath, 'utf8')).toBe(before);
    expect(await s.credentialStore.getApiKey('aliyun-qwen')).toBe(MOCK_KEY);
    const st = await s.service.getQwenStatus();
    expect(st.ready).toBe(true);
    expect(st.credentialBinding.workspaceId).toBe(fx.TEST_WORKSPACE);
  });

  it('invalidates the old key binding when workspace/region changes until key is re-saved', async function () {
    const item = fx.makePendingSuccess({});
    const s = makeService();
    await configure(s.service);

    const wsSave = await s.service.saveQwen({
      config: fx.makeBaseConfig({ workspaceId: 'ws-rokit-second' })
    });
    expect(wsSave.ok).toBe(true);
    expect(wsSave.credentialBinding.workspaceId).toBe(fx.TEST_WORKSPACE);
    const st1 = await s.service.getQwenStatus();
    expect(st1.configured).toBe(true);
    expect(st1.configValid).toBe(true);
    expect(st1.ready).toBe(false);
    expect(st1.reason).toBe('credential-binding-mismatch');
    expect(st1.bindingMismatch).toBe('workspace-mismatch');
    expect(st1.bindingMatches).toBe(false);

    const r1 = await s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: {}, payload: { text: '你好', runId: 'cap-bind-1' }
    });
    expect(r1.ok).toBe(false);
    expect(r1.code).toBe('auth_failed');
    expect(r1.providerCode).toBe('credential-binding-mismatch');
    expect(s.transport.calls.request.length).toBe(0);
    expect(JSON.stringify(r1)).not.toContain(MOCK_KEY);

    // Restoring the workspace restores the binding match.
    await s.service.saveQwen({ config: fx.makeBaseConfig({ workspaceId: fx.TEST_WORKSPACE }) });
    const stRestored = await s.service.getQwenStatus();
    expect(stRestored.ready).toBe(true);

    // Switching region without a new key mismatches.
    await s.service.saveQwen({ config: fx.makeBaseConfig({ region: 'ap-southeast-1' }) });
    const stRegion = await s.service.getQwenStatus();
    expect(stRegion.ready).toBe(false);
    expect(stRegion.reason).toBe('credential-binding-mismatch');
    expect(stRegion.bindingMismatch).toBe('region-mismatch');

    // Saving a new key rebinds it to the current workspace+region and works.
    const rebind = await configure(s.service, { region: 'ap-southeast-1', workspaceId: 'ws-rokit-second' }, MOCK_KEY_2);
    expect(rebind.ok).toBe(true);
    expect(rebind.status.ready).toBe(true);
    expect(await s.credentialStore.getApiKey('aliyun-qwen')).toBe(MOCK_KEY_2);

    s.transport.push(item);
    const r2 = await s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: {}, payload: { text: '你好', runId: 'cap-bind-2' }
    });
    expect(r2.ok).toBe(true);
    expect(s.transport.calls.request[0].url).toBe(
      'https://ws-rokit-second.ap-southeast-1.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer'
    );
    expect(s.transport.calls.request[0].headers.Authorization).toBe('Bearer ' + MOCK_KEY_2);
  });

  it('clears the key and binding and reports api-key-missing afterwards', async function () {
    const s = makeService();
    await configure(s.service);
    const cleared = await s.service.clearQwenKey();
    expect(cleared.ok).toBe(true);
    expect(cleared.credentialBinding).toBeNull();
    expect(cleared.status.configured).toBe(false);
    expect(cleared.status.reason).toBe('no-api-key');
    expect(cleared.status.ready).toBe(false);
    expect(await s.credentialStore.getApiKey('aliyun-qwen')).toBeNull();

    const parsed = JSON.parse(fs.readFileSync(s.service.configPath, 'utf8'));
    expect(parsed.providers['aliyun-qwen'].credentialBinding).toBeUndefined();
    expect(fs.readFileSync(s.service.configPath, 'utf8')).not.toContain(MOCK_KEY);

    const r = await s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: {}, payload: { text: '你好' }
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('auth_required');
    expect(r.providerCode).toBe('api-key-missing');
    expect(s.transport.calls.request.length).toBe(0);
  });
});

describe('Phase 2B online TTS service · single synthesis and legacy compatibility', function () {
  it('returns legacy voice-engine compatible fields and stores audio immediately', async function () {
    const mp3 = fx.makeMp3(12);
    const item = fx.makePendingSuccess({ format: 'mp3', audioBuffer: mp3, requestId: 'req-single-1', audioId: 'aud-single-1' });
    const s = makeService();
    await configure(s.service);
    s.transport.push(item);

    const res = await s.service.generateLegacy({
      engineId: 'aliyun-qwen',
      config: {},
      payload: { text: '你好世界', runId: 'cap-single-1' }
    });
    expect(res.ok).toBe(true);
    expect(res.engineId).toBe('aliyun-qwen');
    expect(res.providerId).toBe('aliyun-qwen');
    expect(res.modelId).toBe('qwen-audio-3.1-tts-flash');
    expect(res.voiceId).toBe('longanhuan_v3.1');
    expect(res.mime).toBe('audio/mpeg');
    expect(res.format).toBe('mp3');
    expect(res.durationSec).toBeGreaterThan(0);
    expect(res.audioBytes).toBe(mp3.length);
    expect(res.audioBase64).toBe(mp3.toString('base64'));
    expect(res.sentTextLength).toBe(4);
    expect(res.languageId).toBe('zh-cn');
    expect(res.refMime).toBe('');
    expect(res.refExt).toBe('');
    expect(res.refSampleRate).toBe(0);
    expect(res.refChannels).toBe(0);
    expect(res.audioRef).toMatch(/^voice-audio:\/\//);
    expect(typeof res.audioStorage).toBe('string');
    expect(res.audioMetadata).toBeTruthy();
    expect(res.usage).toEqual({ input_tokens: 5, output_tokens: 10, total_tokens: 15, characters: 4 });
    expect(res.requestId).toBe('req-single-1');

    // AudioResultStore persisted the exact buffer and is readable locally.
    expect(s.service.audioStore.has(res.audioRef)).toBe(true);
    expect(Buffer.compare(s.service.audioStore.readBuffer(res.audioRef), mp3)).toBe(0);
    expect(s.service.audioStore.stats().entries).toBe(1);

    // Request body and download call carry no leaked credentials/temp URL.
    const body = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    expect(body.input.text).toBe('你好世界');
    expect(s.transport.calls.download[0].opts.headers).toBeUndefined();
    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain(MOCK_KEY);
    expect(serialized).not.toContain('oss.mock.invalid');
    expect(serialized).not.toContain('Signature=abc');

    // Re-instantiating the service (new process simulation) finds persisted metadata.
    const s2 = createOnlineTtsService({
      userDataDir: s.dir,
      credentialStore: s.credentialStore,
      httpClient: fx.createMockTransport([]),
      timeoutMs: 5000
    });
    expect(s2.audioStore.has(res.audioRef)).toBe(true);
  });

  it('supports wav and opus output and config overrides without touching secrets', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 6000 });
    const opus = fx.makeOpus(2, 48000);
    const s = makeService();
    await configure(s.service, { format: 'wav' });
    s.transport.push(fx.makePendingSuccess({ format: 'wav', audioBuffer: wav, requestId: 'req-wav' }));

    const rWav = await s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: {}, payload: { text: 'Hello world', languageId: 'en' }
    });
    expect(rWav.ok).toBe(true);
    expect(rWav.format).toBe('wav');
    expect(rWav.mime).toBe('audio/wav');
    expect(rWav.audioBase64).toBe(wav.toString('base64'));
    expect(rWav.languageId).toBe('en');
    const wavBody = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    expect(wavBody.input.format).toBe('wav');
    expect(wavBody.input.text).toBe('Hello world');

    // Switch format (same workspace/region) without re-saving key.
    const saveOpus = await s.service.saveQwen({ config: fx.makeBaseConfig({ format: 'opus', sampleRate: 24000 }) });
    expect(saveOpus.ok).toBe(true);
    expect(saveOpus.status.ready).toBe(true);
    s.transport.push(fx.makePendingSuccess({ format: 'opus', audioBuffer: opus, requestId: 'req-opus' }));

    const rOpus = await s.service.generateLegacy({
      engineId: 'aliyun-qwen',
      config: { voiceId: 'Emily_v3.1', instruction: 'calm', seed: 7 },
      payload: { text: 'Opus output', languageId: 'en' }
    });
    expect(rOpus.ok).toBe(true);
    expect(rOpus.format).toBe('opus');
    expect(rOpus.mime).toBe('audio/ogg');
    const opusBody = JSON.parse(s.transport.calls.request[1].body.toString('utf8'));
    expect(opusBody.input).toMatchObject({ voice: 'Emily_v3.1', format: 'opus', instruction: 'calm', seed: 7 });

    // Secret fields in override config are rejected before any network call.
    const bad = await s.service.generateLegacy({
      engineId: 'aliyun-qwen',
      config: { apiKey: 'SHOULD-NOT-PASS' },
      payload: { text: 'x' }
    });
    expect(bad.ok).toBe(false);
    expect(bad.code).toBe('invalid_request');
    expect(bad.providerCode).toBe('secret-in-config');
    expect(JSON.stringify(bad)).not.toContain('SHOULD-NOT-PASS');
    expect(s.transport.calls.request.length).toBe(2);
  });

  it('rejects unknown engines, empty text and invalid config overrides', async function () {
    const s = makeService();
    await configure(s.service);
    const a = await s.service.generateLegacy({ engineId: 'xtts-v2', payload: { text: 'x' } });
    expect(a.ok).toBe(false);
    expect(a.code).toBe('invalid_request');

    const b = await s.service.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: '   ' } });
    expect(b.ok).toBe(false);
    expect(b.code).toBe('invalid_request');

    const c = await s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: { format: 'pcm' }, payload: { text: 'x' }
    });
    expect(c.ok).toBe(false);
    expect(c.code).toBe('invalid_request');
    expect(c.providerCode).toBe('invalid-config');
    expect(s.transport.calls.request.length).toBe(0);
  });
});

describe('Phase 2B online TTS service · batch, partial failure and cancellation', function () {
  it('handles sequential batch synthesis with per-segment text and honest partial failure', async function () {
    const wavA = fx.makeWav({ sampleRate: 24000, dataBytes: 2400, seed: 1 });
    const wavB = fx.makeWav({ sampleRate: 24000, dataBytes: 4800, seed: 2 });
    const itemA = fx.makePendingSuccess({ format: 'wav', audioBuffer: wavA, requestId: 'req-b-1', audioId: 'aud-1' });
    const itemErr = fx.makePendingSuccess({ format: 'wav' });
    itemErr.response = fx.makeErrorResponse(400, {
      code: 'InvalidParameter', message: 'bad text', request_id: 'req-b-bad'
    });
    const itemB = fx.makePendingSuccess({ format: 'wav', audioBuffer: wavB, requestId: 'req-b-2', audioId: 'aud-2' });

    const s = makeService();
    await configure(s.service, { format: 'wav' });
    s.transport.setQueue([itemA, itemErr, itemB]);

    const segments = [
      { id: 's1', text: '第一句字幕内容', languageId: 'zh-cn' },
      { id: 's2', text: '第二句会失败', languageId: 'zh-cn' },
      { id: 's3', text: 'Third segment', languageId: 'en' }
    ];
    const results = [];
    for (const seg of segments) {
      results.push(await s.service.generateLegacy({
        engineId: 'aliyun-qwen',
        config: {},
        payload: { text: seg.text, languageId: seg.languageId, runId: 'cap-batch-1' }
      }));
    }

    expect(results.map(function (r) { return r.ok; })).toEqual([true, false, true]);
    expect(results[0].audioBase64).toBe(wavA.toString('base64'));
    expect(results[0].sentTextLength).toBe(segments[0].text.length);
    expect(results[1].code).toBe('invalid_request');
    expect(results[1].providerCode).toBe('InvalidParameter');
    expect(results[1].providerStatus).toBe(400);
    expect(results[1].requestId).toBe('req-b-bad');
    expect(results[1].cancelled).toBe(false);
    expect(results[2].audioBase64).toBe(wavB.toString('base64'));
    expect(results[2].languageId).toBe('en');

    // Every request body belongs to its own subtitle segment, in order.
    expect(s.transport.calls.request.map(function (o) {
      return JSON.parse(o.body.toString('utf8')).input.text;
    })).toEqual(['第一句字幕内容', '第二句会失败', 'Third segment']);

    // Only successful results were persisted.
    expect(s.service.audioStore.stats().entries).toBe(2);
    expect(s.service.audioStore.has(results[0].audioRef)).toBe(true);
    expect(s.service.audioStore.has(results[2].audioRef)).toBe(true);
    expect(Buffer.compare(s.service.audioStore.readBuffer(results[2].audioRef), wavB)).toBe(0);
  });

  it('cancels active requests by runId and ignores later requests in the same batch', async function () {
    const s = makeService({ timeoutMs: 5000 });
    await configure(s.service, { format: 'wav' });

    expect(s.service.cancelRun('')).toEqual({ ok: true, cancelled: false, activeCount: 0 });

    s.transport.push({ hang: true });
    const pending = s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: {}, payload: { text: '正在合成', runId: 'cap-cancel-1' }
    });
    expect(await waitFor(function () { return s.transport.calls.request.length === 1; })).toBe(true);
    const cancelled = s.service.cancelRun('cap-cancel-1');
    expect(cancelled.ok).toBe(true);
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.activeCount).toBe(1);
    const res = await pending;
    expect(res.ok).toBe(false);
    expect(res.cancelled).toBe(true);
    expect(res.code).toBe('cancelled');

    // Subsequent calls with the same runId short-circuit without network.
    const after = await s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: {}, payload: { text: '不应再发请求', runId: 'cap-cancel-1' }
    });
    expect(after.ok).toBe(false);
    expect(after.cancelled).toBe(true);
    expect(after.code).toBe('cancelled');
    expect(s.transport.calls.request.length).toBe(1);

    // Other runs and requests without a runId are unaffected.
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 1200 });
    s.transport.push(fx.makePendingSuccess({ format: 'wav', audioBuffer: wav }));
    const fresh = await s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: {}, payload: { text: '新批次', runId: 'cap-cancel-2' }
    });
    expect(fresh.ok).toBe(true);
    expect(fresh.cancelled).toBeUndefined();
    expect(s.transport.calls.request.length).toBe(2);
  });

  it('maps timeouts to a safe failure without persisting audio', async function () {
    const s = makeService({ timeoutMs: 40 });
    await configure(s.service, { format: 'wav' });
    s.transport.push({ hang: true });
    const started = Date.now();
    const res = await s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: {}, payload: { text: '超时测试', runId: 'cap-timeout' }
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('timeout');
    expect(res.retryable).toBe(true);
    expect(res.cancelled).toBe(false);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(s.service.audioStore.stats().entries).toBe(0);
    expect(JSON.stringify(res)).not.toContain(MOCK_KEY);
  });

  it('detectLegacyLanguageId matches the renderer threshold', function () {
    expect(detectLegacyLanguageId('你好世界')).toBe('zh-cn');
    expect(detectLegacyLanguageId('Hello world')).toBe('en');
    expect(detectLegacyLanguageId('')).toBe('en');
    expect(detectLegacyLanguageId('Hello 你好 世界')).toBe('zh-cn');
    expect(detectLegacyLanguageId('Hello world 你')).toBe('en');
  });
});
