'use strict';

// Phase 3 MiniMax Speech service tests — ALL network responses are mocked.
// No real Aliyun endpoint, API key or billing is used.

const fs = require('fs');
const os = require('os');
const path = require('path');
const credentials = require('../electron/voice/credentials');
const {
  createOnlineTtsService,
  CONFIG_FILE_NAME
} = require('../electron/voice/online-tts-service');
const minimax = require('../electron/voice/providers/minimax-speech');
const fx = require('./helpers/voice-phase3-fixtures');
const p2 = require('./helpers/voice-phase2b-fixtures');

const MOCK_KEY = 'mock-minimax-key-service-0123456789';
const MOCK_KEY_2 = 'mock-minimax-key-rotated-9876543210';
const QWEN_KEY = 'mock-qwen-key-service-0123456789';
const tempDirs = [];

function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-p3-svc-'));
  tempDirs.push(d);
  return d;
}

function makeService(opts) {
  const o = opts || {};
  const dir = o.dir || makeTempDir();
  const backend = credentials.createMemoryBackend();
  const credentialStore = credentials.createVoiceCredentialStore({ backend: backend });
  const transport = o.transport || fx.createMinimaxMockTransport([]);
  const service = createOnlineTtsService({
    userDataDir: dir,
    credentialStore: credentialStore,
    httpClient: transport,
    timeoutMs: o.timeoutMs || 5000
  });
  return { dir, backend, credentialStore, transport, service };
}

async function configure(service, overrides, apiKey) {
  return service.saveMinimax({
    config: fx.makeMinimaxBaseConfig(overrides),
    apiKey: apiKey === undefined ? MOCK_KEY : apiKey
  });
}

async function configureQwen(service, overrides, apiKey) {
  return service.saveQwen({
    config: p2.makeBaseConfig(overrides),
    apiKey: apiKey === undefined ? QWEN_KEY : apiKey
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

describe('Phase 3 MiniMax Speech service · engine list and local status', function () {
  it('lists Qwen and MiniMax via listOnlineEngines while keeping listEngines Qwen-only', function () {
    const s = makeService();
    const legacy = s.service.listEngines();
    expect(legacy.length).toBe(1);
    expect(legacy[0].id).toBe('aliyun-qwen');

    const list = s.service.listOnlineEngines();
    expect(list.map(function (e) { return e.id; })).toEqual([
      'aliyun-qwen', 'aliyun-minimax', 'google-gemini', 'volc-doubao',
      'aliyun-cosyvoice', 'minimax-native', 'minimax-native-cn',
      'minimax-native-ws', 'minimax-native-cn-ws', 'deepseek', 'openai-gpt', 'siliconflow',
      'siliconflow-global', 'bigmodel', 'tencent-tokenhub'
    ]);
    const e = list[1];
    expect(e.kind).toBe('ONLINE_SERVICE');
    expect(e.kind).not.toBe('LOCAL_MODEL');
    expect(e.online).toBe(true);
    expect(e.isLocal).toBe(false);
    expect(e.implemented).toBe(true);
    expect(e.providerId).toBe('aliyun-minimax');
    expect(e.modelId).toBe('MiniMax/speech-2.8-hd');
    expect(e.supportedRegions).toEqual(['cn-beijing']);
    expect(e.supportedFormats).toEqual(['mp3', 'wav', 'flac']);
    expect(e.supportedSampleRates).toEqual([8000, 16000, 22050, 24000, 32000, 44100]);
    expect(e.supportedBitrates).toEqual([32000, 64000, 128000, 256000]);
    expect(e.supportedChannels).toEqual([1, 2]);
    expect(e.supportedEmotions).toEqual([
      'happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm', 'whisper'
    ]);
    expect(e.languageBoosts).toContain('Chinese,Yue');
    expect(e.models.map(function (m) { return m.modelId; }).sort()).toEqual([
      'MiniMax/speech-02-hd', 'MiniMax/speech-02-turbo',
      'MiniMax/speech-2.8-hd', 'MiniMax/speech-2.8-turbo'
    ]);
    expect(e.models.filter(function (m) { return m.supportsWhisper === true; }).map(function (m) { return m.modelId; }).sort())
      .toEqual(['MiniMax/speech-02-hd', 'MiniMax/speech-02-turbo']);
    expect(e.voices.length).toBe(14);
    expect(e.voices.every(function (v) { return v.source === 'system'; })).toBe(true);
    expect(e.defaults).toMatchObject({
      region: 'cn-beijing', modelId: 'MiniMax/speech-2.8-hd', voiceId: 'male-qn-qingse',
      format: 'mp3', sampleRate: 32000, channel: 1, speed: 1, vol: 1, pitch: 0,
      streaming: false, outputFormat: 'hex'
    });
    expect(JSON.stringify(e)).not.toMatch(/apiKey|api_key|secret|token/i);
  });

  it('reports local-only status without network calls and never returns a key', async function () {
    const s = makeService();
    const st = await s.service.getMinimaxStatus();
    expect(st.providerId).toBe('aliyun-minimax');
    expect(st.slot).toBe('api-key');
    expect(st.configured).toBe(false);
    expect(st.configValid).toBe(true);
    expect(st.configErrors).toEqual([]);
    expect(st.ready).toBe(false);
    expect(st.reason).toBe('no-api-key');
    expect(st.bindingMatches).toBeNull();
    expect(st.bindingMismatch).toBeNull();
    const cfg = await s.service.getMinimaxConfig();
    expect(cfg.ok).toBe(true);
    expect(cfg.providerId).toBe('aliyun-minimax');
    expect(cfg.config).toMatchObject({
      region: 'cn-beijing', workspaceId: '', modelId: 'MiniMax/speech-2.8-hd',
      voiceId: 'male-qn-qingse', format: 'mp3', sampleRate: 32000, channel: 1,
      speed: 1, vol: 1, pitch: 0, streaming: false, outputFormat: 'hex'
    });
    expect(cfg.credentialBinding).toBeNull();
    expect(s.transport.calls.request.length + s.transport.calls.download.length + s.transport.calls.sse.length).toBe(0);
    expect(JSON.stringify(st)).not.toMatch(/apiKey/);
    expect(JSON.stringify(cfg)).not.toMatch(/apiKey/);
  });
});

describe('Phase 3 MiniMax Speech service · save, credential isolation and clear', function () {
  it('persists non-sensitive config separately from credentials and reports ready', async function () {
    const s = makeService();
    const res = await configure(s.service);
    expect(res.ok).toBe(true);
    expect(res.providerId).toBe('aliyun-minimax');
    expect(res.config).toMatchObject({
      region: 'cn-beijing', workspaceId: '', modelId: 'MiniMax/speech-2.8-hd',
      voiceId: 'male-qn-qingse', format: 'mp3', sampleRate: 32000, channel: 1,
      speed: 1, vol: 1, pitch: 0, streaming: false, outputFormat: 'hex'
    });
    expect(res.credentialBinding.workspaceId).toBe('');
    expect(res.credentialBinding.region).toBe('cn-beijing');
    expect(typeof res.credentialBinding.updatedAt).toBe('string');
    expect(res.status.ready).toBe(true);
    expect(res.status.reason).toBeNull();
    expect(res.status.configured).toBe(true);
    expect(res.status.configValid).toBe(true);
    expect(res.status.bindingMatches).toBe(true);
    expect(res.status.bindingMismatch).toBeNull();

    const filePath = path.join(s.dir, CONFIG_FILE_NAME);
    expect(s.service.configPath).toBe(filePath);
    expect(fs.existsSync(filePath)).toBe(true);
    const raw = fs.readFileSync(filePath, 'utf8');
    expect(raw).not.toContain(MOCK_KEY);
    expect(raw).not.toMatch(/apiKey|api_key|authorization|secret|token/i);
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.providers['aliyun-minimax'].workspaceId).toBe('');
    expect(parsed.providers['aliyun-minimax'].credentialBinding).toMatchObject({
      workspaceId: '', region: 'cn-beijing'
    });
    expect(await s.credentialStore.getApiKey('aliyun-minimax')).toBe(MOCK_KEY);

    const cfg = await s.service.getMinimaxConfig();
    expect(JSON.stringify(cfg)).not.toContain(MOCK_KEY);
    expect(cfg.status.ready).toBe(true);
    expect(s.transport.calls.request.length).toBe(0);
  });

  it('keeps Qwen and MiniMax configurations/keys fully isolated', async function () {
    const s = makeService();
    const q = await configureQwen(s.service);
    expect(q.ok).toBe(true);
    const m = await configure(s.service);
    expect(m.ok).toBe(true);

    expect(await s.credentialStore.getApiKey('aliyun-qwen')).toBe(QWEN_KEY);
    expect(await s.credentialStore.getApiKey('aliyun-minimax')).toBe(MOCK_KEY);
    const qSt = await s.service.getQwenStatus();
    const mSt = await s.service.getMinimaxStatus();
    expect(qSt.ready).toBe(true);
    expect(mSt.ready).toBe(true);

    // Setting an unrelated LLM key does not touch either online provider.
    await s.credentialStore.setApiKey('llm-api-key', 'sk-llm-only-0123456789');
    expect(await s.credentialStore.getApiKey('aliyun-minimax')).toBe(MOCK_KEY);

    const raw = fs.readFileSync(s.service.configPath, 'utf8');
    expect(raw).not.toContain(QWEN_KEY);
    expect(raw).not.toContain(MOCK_KEY);
    const parsed = JSON.parse(raw);
    expect(parsed.providers['aliyun-qwen'].workspaceId).toBe(p2.TEST_WORKSPACE);
    expect(parsed.providers['aliyun-minimax'].modelId).toBe('MiniMax/speech-2.8-hd');

    // Clearing MiniMax leaves Qwen ready and untouched.
    const cleared = await s.service.clearMinimaxKey();
    expect(cleared.ok).toBe(true);
    expect(await s.credentialStore.getApiKey('aliyun-minimax')).toBeNull();
    expect(await s.credentialStore.getApiKey('aliyun-qwen')).toBe(QWEN_KEY);
    const qSt2 = await s.service.getQwenStatus();
    expect(qSt2.ready).toBe(true);
    const mSt2 = await s.service.getMinimaxStatus();
    expect(mSt2.ready).toBe(false);
    expect(mSt2.reason).toBe('no-api-key');

    // Re-saving Qwen does not overwrite MiniMax's stored config.
    const mCfgSave = await s.service.saveMinimax({
      config: fx.makeMinimaxBaseConfig({ modelId: 'MiniMax/speech-02-turbo', voiceId: 'female-yujie', format: 'wav' })
    });
    expect(mCfgSave.ok).toBe(true);
    const qAgain = await configureQwen(s.service, { voiceId: 'Emily_v3.1' });
    expect(qAgain.ok).toBe(true);
    const mCfg = await s.service.getMinimaxConfig();
    expect(mCfg.config.modelId).toBe('MiniMax/speech-02-turbo');
    expect(mCfg.config.voiceId).toBe('female-yujie');
    expect(mCfg.config.format).toBe('wav');
    expect(mCfg.credentialBinding).toBeNull();
  });

  it('rejects secret-in-config and invalid config without overwriting prior state', async function () {
    const s = makeService();
    await configure(s.service);
    const filePath = s.service.configPath;
    const before = fs.readFileSync(filePath, 'utf8');

    const badSecret = await s.service.saveMinimax({
      config: Object.assign(fx.makeMinimaxBaseConfig(), { apiKey: 'LEAKED-KEY' })
    });
    expect(badSecret.ok).toBe(false);
    expect(badSecret.error.code).toBe('invalid_request');
    expect(JSON.stringify(badSecret)).not.toContain('LEAKED-KEY');

    const badToken = await s.service.saveMinimax({
      config: Object.assign(fx.makeMinimaxBaseConfig(), { token: 'LEAKED-TOKEN' })
    });
    expect(badToken.ok).toBe(false);
    expect(JSON.stringify(badToken)).not.toContain('LEAKED-TOKEN');

    const badCases = [
      [{ format: 'pcm' }, 'format'],
      [{ modelId: 'MiniMax/speech-2.8-hd', emotion: 'whisper' }, 'emotion'],
      [{ streaming: true, outputFormat: 'url' }, 'outputFormat'],
      [{ streaming: false, forceCbr: true }, 'forceCbr'],
      [{ region: 'ap-southeast-1' }, 'region'],
      [{ rate: 1.2 }, 'rate'],
      [{ instruction: 'calm' }, 'instruction']
    ];
    for (const [overrides, field] of badCases) {
      const r = await s.service.saveMinimax({
        config: fx.makeMinimaxBaseConfig(Object.assign({ workspaceId: 'ws-other' }, overrides))
      });
      expect(r.ok, field + ' should fail').toBe(false);
      expect(r.errors.some(function (e) { return e.field === field; }), field + ' error field').toBe(true);
    }

    const badKey = await s.service.saveMinimax({
      config: fx.makeMinimaxBaseConfig({ workspaceId: 'ws-other' }),
      apiKey: 'bad key with spaces'
    });
    expect(badKey.ok).toBe(false);
    expect(badKey.error.code).toBe('invalid_request');

    expect(fs.readFileSync(filePath, 'utf8')).toBe(before);
    expect(await s.credentialStore.getApiKey('aliyun-minimax')).toBe(MOCK_KEY);
    const st = await s.service.getMinimaxStatus();
    expect(st.ready).toBe(true);
    expect(st.credentialBinding.workspaceId).toBe('');
  });

  it('invalidates the key binding when workspace changes until the key is re-saved', async function () {
    const s = makeService();
    await configure(s.service);

    const wsSave = await s.service.saveMinimax({
      config: fx.makeMinimaxBaseConfig({ workspaceId: 'ws-rokit-second' })
    });
    expect(wsSave.ok).toBe(true);
    expect(wsSave.credentialBinding.workspaceId).toBe('');
    const st1 = await s.service.getMinimaxStatus();
    expect(st1.configured).toBe(true);
    expect(st1.configValid).toBe(true);
    expect(st1.ready).toBe(false);
    expect(st1.reason).toBe('credential-binding-mismatch');
    expect(st1.bindingMismatch).toBe('workspace-mismatch');
    expect(st1.bindingMatches).toBe(false);

    const r1 = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '你好', runId: 'cap-mm-bind-1' }
    });
    expect(r1.ok).toBe(false);
    expect(r1.code).toBe('auth_failed');
    expect(r1.providerCode).toBe('credential-binding-mismatch');
    expect(s.transport.calls.request.length).toBe(0);
    expect(JSON.stringify(r1)).not.toContain(MOCK_KEY);

    // Restoring the empty workspace restores the binding match.
    await s.service.saveMinimax({ config: fx.makeMinimaxBaseConfig({ workspaceId: '' }) });
    const stRestored = await s.service.getMinimaxStatus();
    expect(stRestored.ready).toBe(true);

    // Saving a new key rebinds it to the current workspace and uses the dedicated host.
    const rebind = await configure(s.service, { workspaceId: 'ws-rokit-second' }, MOCK_KEY_2);
    expect(rebind.ok).toBe(true);
    expect(rebind.credentialBinding.workspaceId).toBe('ws-rokit-second');
    expect(rebind.status.ready).toBe(true);
    expect(await s.credentialStore.getApiKey('aliyun-minimax')).toBe(MOCK_KEY_2);

    const made = fx.makeMinimaxSuccess({ requestId: 'req-bind-2', format: 'mp3' });
    s.transport.push(made);
    const r2 = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '你好', runId: 'cap-mm-bind-2' }
    });
    expect(r2.ok).toBe(true);
    expect(s.transport.calls.request[0].url).toBe(
      'https://ws-rokit-second.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
    );
    expect(s.transport.calls.request[0].headers.Authorization).toBe('Bearer ' + MOCK_KEY_2);
  });

  it('clears the key and binding and reports api-key-missing afterwards', async function () {
    const s = makeService();
    await configure(s.service);
    const cleared = await s.service.clearMinimaxKey();
    expect(cleared.ok).toBe(true);
    expect(cleared.providerId).toBe('aliyun-minimax');
    expect(cleared.credentialBinding).toBeNull();
    expect(cleared.status.configured).toBe(false);
    expect(cleared.status.reason).toBe('no-api-key');
    expect(cleared.status.ready).toBe(false);
    expect(await s.credentialStore.getApiKey('aliyun-minimax')).toBeNull();

    const parsed = JSON.parse(fs.readFileSync(s.service.configPath, 'utf8'));
    expect(parsed.providers['aliyun-minimax'].credentialBinding).toBeUndefined();
    expect(fs.readFileSync(s.service.configPath, 'utf8')).not.toContain(MOCK_KEY);

    const r = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '你好' }
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('auth_required');
    expect(r.providerCode).toBe('api-key-missing');
    expect(s.transport.calls.request.length).toBe(0);
  });
});

describe('Phase 3 MiniMax Speech service · single synthesis and legacy compatibility', function () {
  it('returns legacy voice-engine compatible fields and stores audio immediately', async function () {
    const mp3 = fx.makeMp3(12);
    const made = fx.makeMinimaxSuccess({
      format: 'mp3', audioBuffer: mp3, requestId: 'req-svc-1', traceId: 'trace-svc-1'
    });
    const s = makeService();
    await configure(s.service, { speed: 1.25, vol: 2, pitch: 2 });
    s.transport.push(made);

    const res = await s.service.generateLegacy({
      engineId: 'aliyun-minimax',
      config: {},
      payload: { text: '你好世界', runId: 'cap-mm-single-1' }
    });
    expect(res.ok).toBe(true);
    expect(res.engineId).toBe('aliyun-minimax');
    expect(res.providerId).toBe('aliyun-minimax');
    expect(res.modelId).toBe('MiniMax/speech-2.8-hd');
    expect(res.voiceId).toBe('male-qn-qingse');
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
    expect(res.usage).toEqual({ characters: 4 });
    expect(res.requestId).toBe('req-svc-1');
    expect(res.traceId).toBe('trace-svc-1');

    const req = s.transport.calls.request[0];
    expect(req.url).toBe('https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
    expect(req.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    const body = JSON.parse(req.body.toString('utf8'));
    expect(body).toEqual({
      model: 'MiniMax/speech-2.8-hd',
      input: {
        text: '你好世界',
        voice_setting: { voice_id: 'male-qn-qingse', speed: 1.25, vol: 2, pitch: 2 },
        audio_setting: { sample_rate: 32000, format: 'mp3', channel: 1 },
        output_format: 'hex',
        language_boost: 'Chinese'
      }
    });

    expect(s.service.audioStore.has(res.audioRef)).toBe(true);
    expect(Buffer.compare(s.service.audioStore.readBuffer(res.audioRef), mp3)).toBe(0);
    expect(s.service.audioStore.stats().entries).toBe(1);

    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain(MOCK_KEY);
    expect(serialized).not.toContain('oss.mock.invalid');
    expect(serialized).not.toContain('Signature=abc');

    const s2 = createOnlineTtsService({
      userDataDir: s.dir,
      credentialStore: s.credentialStore,
      httpClient: fx.createMinimaxMockTransport([]),
      timeoutMs: 5000
    });
    expect(s2.audioStore.has(res.audioRef)).toBe(true);
  });

  it('supports wav/flac output, language mapping and config overrides', async function () {
    const wav = fx.makeWav({ sampleRate: 32000, channels: 1, dataBytes: 6400, seed: 2 });
    const flac = fx.makeFlac(768);
    const s = makeService();
    await configure(s.service, { format: 'wav', sampleRate: 32000 });

    s.transport.push(fx.makeMinimaxSuccess({ format: 'wav', audioBuffer: wav, requestId: 'req-svc-wav' }));
    const rWav = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: 'Hello world', languageId: 'en-us' }
    });
    expect(rWav.ok).toBe(true);
    expect(rWav.format).toBe('wav');
    expect(rWav.mime).toBe('audio/wav');
    expect(rWav.audioBase64).toBe(wav.toString('base64'));
    expect(rWav.languageId).toBe('en');
    const wavBody = JSON.parse(s.transport.calls.request[0].body.toString('utf8'));
    expect(wavBody.input.audio_setting).toEqual({ sample_rate: 32000, format: 'wav', channel: 1 });
    expect(wavBody.input.language_boost).toBe('English');

    const saveFlac = await s.service.saveMinimax({
      config: fx.makeMinimaxBaseConfig({ format: 'flac', sampleRate: 44100, channel: 2 })
    });
    expect(saveFlac.ok).toBe(true);
    expect(saveFlac.status.ready).toBe(true);
    s.transport.push(fx.makeMinimaxSuccess({
      format: 'flac', audioBuffer: flac, audioSampleRate: 44100, audioChannel: 2, requestId: 'req-svc-flac'
    }));
    const rFlac = await s.service.generateLegacy({
      engineId: 'aliyun-minimax',
      config: { voiceId: 'female-tianmei', emotion: 'happy', speed: 1.5, vol: 3, pitch: 3 },
      payload: { text: 'Flac override', languageId: 'en' }
    });
    expect(rFlac.ok).toBe(true);
    expect(rFlac.format).toBe('flac');
    expect(rFlac.voiceId).toBe('female-tianmei');
    expect(rFlac.audioBase64).toBe(flac.toString('base64'));
    const flacBody = JSON.parse(s.transport.calls.request[1].body.toString('utf8'));
    expect(flacBody.input.voice_setting).toEqual({
      voice_id: 'female-tianmei', speed: 1.5, vol: 3, pitch: 3, emotion: 'happy'
    });
    expect(flacBody.input.audio_setting).toEqual({ sample_rate: 44100, format: 'flac', channel: 2 });
    expect(flacBody.input.language_boost).toBe('English');

    // Secret and Qwen-only fields in overrides are rejected before any request.
    const badSecret = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: { apiKey: 'SHOULD-NOT-PASS' }, payload: { text: 'x' }
    });
    expect(badSecret.ok).toBe(false);
    expect(badSecret.code).toBe('invalid_request');
    expect(badSecret.providerCode).toBe('secret-in-config');
    expect(JSON.stringify(badSecret)).not.toContain('SHOULD-NOT-PASS');

    const badQwenField = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: { instruction: '温柔' }, payload: { text: 'x' }
    });
    expect(badQwenField.ok).toBe(false);
    expect(badQwenField.code).toBe('invalid_request');
    expect(badQwenField.providerCode).toBe('invalid-config');
    expect(s.transport.calls.request.length).toBe(2);
  });

  it('supports url output through the service without leaking the temporary URL', async function () {
    const mp3 = fx.makeMp3(9, 3);
    const s = makeService();
    await configure(s.service, { outputFormat: 'url' });
    s.transport.push(fx.makeMinimaxPendingSuccess({
      outputFormat: 'url', format: 'mp3', audioBuffer: mp3, requestId: 'req-svc-url', traceId: 'trace-svc-url'
    }));

    const res = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '网址输出', runId: 'cap-mm-url' }
    });
    expect(res.ok).toBe(true);
    expect(res.audioBase64).toBe(mp3.toString('base64'));
    expect(res.requestId).toBe('req-svc-url');
    expect(res.traceId).toBe('trace-svc-url');
    expect(s.transport.calls.download.length).toBe(1);
    expect(s.transport.calls.download[0].opts.headers).toBeUndefined();
    expect(JSON.stringify(res)).not.toContain('oss.mock.invalid');
    expect(JSON.stringify(res)).not.toContain('Signature=abc');
    expect(JSON.stringify(res)).not.toContain(MOCK_KEY);
    expect(JSON.stringify(s.service.audioStore.listMetadata())).not.toContain('oss.mock.invalid');
    expect(Buffer.compare(s.service.audioStore.readBuffer(res.audioRef), mp3)).toBe(0);
  });

  it('supports SSE streaming through the service and stores assembled audio', async function () {
    const sse = fx.makeSseEvents({
      format: 'mp3', parts: 3, excludeAggregatedAudio: true,
      requestId: 'req-svc-sse-1', traceId: 'trace-svc-sse-1'
    });
    const s = makeService();
    await configure(s.service, { format: 'mp3', streaming: true, excludeAggregatedAudio: true, forceCbr: true });
    s.transport.push(sse);

    const res = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '流式合成', runId: 'cap-mm-sse' }
    });
    expect(res.ok).toBe(true);
    expect(res.audioBytes).toBe(sse.audioBuffer.length);
    expect(res.audioBase64).toBe(sse.audioBuffer.toString('base64'));
    expect(res.requestId).toBe('req-svc-sse-1');
    expect(res.traceId).toBe('trace-svc-sse-1');
    expect(s.transport.calls.sse.length).toBe(1);
    expect(s.transport.calls.request.length).toBe(0);
    const sseReq = s.transport.calls.sse[0];
    expect(sseReq.headers['X-DashScope-SSE']).toBe('enable');
    expect(sseReq.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    const body = JSON.parse(sseReq.body.toString('utf8'));
    expect(body.input.stream_options).toEqual({ exclude_aggregated_audio: true });
    expect(body.input.audio_setting.force_cbr).toBe(true);
    expect(s.service.audioStore.stats().entries).toBe(1);
    expect(Buffer.compare(s.service.audioStore.readBuffer(res.audioRef), sse.audioBuffer)).toBe(0);
    expect(JSON.stringify(res)).not.toContain(MOCK_KEY);
  });

  it('rejects unknown engines, empty text and invalid config overrides', async function () {
    const s = makeService();
    await configure(s.service);
    const a = await s.service.generateLegacy({ engineId: 'xtts-v2', payload: { text: 'x' } });
    expect(a.ok).toBe(false);
    expect(a.code).toBe('invalid_request');

    const b = await s.service.generateLegacy({ engineId: 'aliyun-minimax', payload: { text: '   ' } });
    expect(b.ok).toBe(false);
    expect(b.code).toBe('invalid_request');

    const c = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: { format: 'pcm' }, payload: { text: 'x' }
    });
    expect(c.ok).toBe(false);
    expect(c.code).toBe('invalid_request');
    expect(c.providerCode).toBe('invalid-config');
    expect(s.transport.calls.request.length).toBe(0);
  });
});

describe('Phase 3 MiniMax Speech service · batch, partial failure and cancellation', function () {
  it('handles sequential batch synthesis with per-segment text and honest partial failure', async function () {
    const mp3A = fx.makeMp3(8, 1);
    const mp3B = fx.makeMp3(10, 2);
    const itemA = fx.makeMinimaxSuccess({ format: 'mp3', audioBuffer: mp3A, requestId: 'req-b-1' });
    const itemErr = { response: fx.makeMinimaxSuccess({
      statusCode: 1042, statusMsg: 'bad request', requestId: 'req-b-bad', format: 'mp3'
    }).response };
    const itemB = fx.makeMinimaxSuccess({ format: 'mp3', audioBuffer: mp3B, requestId: 'req-b-2' });

    const s = makeService();
    await configure(s.service);
    s.transport.setQueue([itemA, itemErr, itemB]);

    const segments = [
      { id: 's1', text: '第一句字幕内容', languageId: 'zh-cn' },
      { id: 's2', text: '第二句会失败', languageId: 'zh-cn' },
      { id: 's3', text: 'Third segment', languageId: 'en' }
    ];
    const results = [];
    for (const seg of segments) {
      results.push(await s.service.generateLegacy({
        engineId: 'aliyun-minimax',
        config: {},
        payload: { text: seg.text, languageId: seg.languageId, runId: 'cap-mm-batch-1' }
      }));
    }
    expect(results.map(function (r) { return r.ok; })).toEqual([true, false, true]);
    expect(results[0].audioBase64).toBe(mp3A.toString('base64'));
    expect(results[0].sentTextLength).toBe(segments[0].text.length);
    expect(results[0].requestId).toBe('req-b-1');
    expect(results[1].code).toBe('invalid_request');
    expect(results[1].providerCode).toBe('1042');
    expect(results[1].providerStatus).toBe(200);
    expect(results[1].requestId).toBe('req-b-bad');
    expect(results[1].cancelled).toBe(false);
    expect(results[1].engineId).toBeUndefined();
    expect(results[1].providerId).toBe('aliyun-minimax');
    expect(results[2].audioBase64).toBe(mp3B.toString('base64'));
    expect(results[2].languageId).toBe('en');

    expect(s.transport.calls.request.map(function (o) {
      return JSON.parse(o.body.toString('utf8')).input.text;
    })).toEqual(['第一句字幕内容', '第二句会失败', 'Third segment']);
    expect(s.transport.calls.request.map(function (o) {
      return JSON.parse(o.body.toString('utf8')).input.language_boost;
    })).toEqual(['Chinese', 'Chinese', 'English']);

    expect(s.service.audioStore.stats().entries).toBe(2);
    expect(s.service.audioStore.has(results[0].audioRef)).toBe(true);
    expect(s.service.audioStore.has(results[2].audioRef)).toBe(true);
    expect(Buffer.compare(s.service.audioStore.readBuffer(results[2].audioRef), mp3B)).toBe(0);
    expect(JSON.stringify(results)).not.toContain(MOCK_KEY);
  });

  it('cancels active requests by runId and ignores later requests in the same batch', async function () {
    const s = makeService({ timeoutMs: 5000 });
    await configure(s.service, { format: 'mp3' });

    expect(s.service.cancelRun('')).toEqual({ ok: true, cancelled: false, activeCount: 0 });

    s.transport.push({ hang: true });
    const pending = s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '正在合成', runId: 'cap-mm-cancel-1' }
    });
    expect(await waitFor(function () { return s.transport.calls.request.length === 1; })).toBe(true);
    const cancelled = s.service.cancelRun('cap-mm-cancel-1');
    expect(cancelled.ok).toBe(true);
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.activeCount).toBe(1);
    const res = await pending;
    expect(res.ok).toBe(false);
    expect(res.cancelled).toBe(true);
    expect(res.code).toBe('cancelled');

    const after = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '不应再发请求', runId: 'cap-mm-cancel-1' }
    });
    expect(after.ok).toBe(false);
    expect(after.cancelled).toBe(true);
    expect(after.code).toBe('cancelled');
    expect(s.transport.calls.request.length).toBe(1);

    const made = fx.makeMinimaxSuccess({ format: 'mp3', audioBuffer: fx.makeMp3(8, 4), requestId: 'req-after-cancel' });
    s.transport.push(made);
    const fresh = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '新批次', runId: 'cap-mm-cancel-2' }
    });
    expect(fresh.ok).toBe(true);
    expect(fresh.cancelled).toBeUndefined();
    expect(s.transport.calls.request.length).toBe(2);
  });

  it('maps timeouts to a safe failure without persisting audio', async function () {
    const s = makeService({ timeoutMs: 40 });
    await configure(s.service, { format: 'mp3' });
    s.transport.push({ hang: true });
    const started = Date.now();
    const res = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '超时测试', runId: 'cap-mm-timeout' }
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('timeout');
    expect(res.retryable).toBe(true);
    expect(res.cancelled).toBe(false);
    expect(res.providerId).toBe('aliyun-minimax');
    expect(Date.now() - started).toBeLessThan(1500);
    expect(s.service.audioStore.stats().entries).toBe(0);
    expect(JSON.stringify(res)).not.toContain(MOCK_KEY);
  });
});

describe('Phase 3 MiniMax Speech service · Qwen regression alongside MiniMax', function () {
  it('keeps Qwen generation working when both providers are configured', async function () {
    const mp3 = p2.makeMp3(10, 5);
    const s = makeService();
    const q = await configureQwen(s.service);
    const m = await configure(s.service);
    expect(q.ok).toBe(true);
    expect(m.ok).toBe(true);
    expect((await s.service.getQwenStatus()).ready).toBe(true);
    expect((await s.service.getMinimaxStatus()).ready).toBe(true);

    s.transport.push(p2.makePendingSuccess({
      format: 'mp3', audioBuffer: mp3, requestId: 'req-qwen-dual', audioId: 'aud-qwen-dual'
    }));
    const rq = await s.service.generateLegacy({
      engineId: 'aliyun-qwen', config: {}, payload: { text: '你好世界', runId: 'cap-dual-qwen' }
    });
    expect(rq.ok).toBe(true);
    expect(rq.engineId).toBe('aliyun-qwen');
    expect(rq.modelId).toBe('qwen-audio-3.1-tts-flash');
    expect(rq.audioBase64).toBe(mp3.toString('base64'));
    expect(rq.requestId).toBe('req-qwen-dual');
    expect(s.transport.calls.request[0].url).toBe(
      'https://' + p2.TEST_WORKSPACE + '.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer'
    );
    expect(s.transport.calls.request[0].headers.Authorization).toBe('Bearer ' + QWEN_KEY);

    const mmMp3 = fx.makeMp3(11, 6);
    s.transport.push(fx.makeMinimaxSuccess({
      format: 'mp3', audioBuffer: mmMp3, requestId: 'req-mm-dual', traceId: 'trace-mm-dual'
    }));
    const rm = await s.service.generateLegacy({
      engineId: 'aliyun-minimax', config: {}, payload: { text: '你好世界', runId: 'cap-dual-mm' }
    });
    expect(rm.ok).toBe(true);
    expect(rm.engineId).toBe('aliyun-minimax');
    expect(rm.audioBase64).toBe(mmMp3.toString('base64'));
    expect(rm.requestId).toBe('req-mm-dual');
    expect(rm.traceId).toBe('trace-mm-dual');
    expect(s.transport.calls.request[1].url).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
    );
    expect(s.transport.calls.request[1].headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    expect(s.service.audioStore.stats().entries).toBe(2);
  });
});
