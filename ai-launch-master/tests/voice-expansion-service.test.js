'use strict';

// Service-level tests for the provider expansion: independent provider
// configuration/credential slots, generation through the unified
// generateLegacy workflow, batch partial failure, cancellation and MiniMax
// native clone voice persistence. ALL network calls are mocked.

const fs = require('fs');
const os = require('os');
const path = require('path');
const credentials = require('../electron/voice/credentials');
const {
  createOnlineTtsService,
  CONFIG_FILE_NAME,
  VOICES_FILE_NAME
} = require('../electron/voice/online-tts-service');
const fx = require('./helpers/voice-expansion-fixtures');

const MOCK_KEY = 'mock-service-expansion-key-0123456789';
const MM_LEGACY_KEY = 'mock-service-minimax-legacy-key-0987654321';
const tempDirs = [];

function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-exp-svc-'));
  tempDirs.push(d);
  return d;
}

function makeService(opts) {
  const o = opts || {};
  const dir = o.dir || makeTempDir();
  const backend = o.backend || credentials.createMemoryBackend();
  const credentialStore = o.credentialStore || credentials.createVoiceCredentialStore({ backend: backend });
  const transport = o.transport || fx.createMockTransport([]);
  const service = createOnlineTtsService({
    userDataDir: dir,
    credentialStore: credentialStore,
    httpClient: transport,
    timeoutMs: o.timeoutMs || 5000
  });
  return { dir, backend, credentialStore, transport, service };
}

async function waitFor(fn, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < (timeoutMs || 1000)) {
    if (fn()) return true;
    await new Promise(function (r) { setTimeout(r, 5); });
  }
  return false;
}

function geminiResponse(buf) {
  return fx.makeJsonResponse(200, {
    candidates: [{
      content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: buf.toString('base64') } }] }
    }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 10, totalTokenCount: 13 }
  });
}

function doubaoResponse(buf) {
  const lines = [JSON.stringify({ audio: buf.toString('base64') }), '[DONE]'];
  return fx.makeRawResponse(200, Buffer.from(lines.join('\n'), 'utf8'), 'application/x-ndjson');
}

function cosyResponse() {
  return fx.makeJsonResponse(200, {
    request_id: 'req-cosy-svc',
    output: {
      finish_reason: 'stop',
      audio: { data: '', id: 'audio-cosy-svc', url: 'https://oss.mock.invalid/cosy-svc/a.mp3?Expires=1' }
    },
    usage: { characters: 6 }
  });
}

function mmNativeResponse(buf) {
  return fx.makeJsonResponse(200, {
    trace_id: 'trace-mm-svc',
    base_resp: { status_code: 0, status_msg: 'success' },
    data: { audio: buf.toString('hex') },
    extra_info: { audio_length: 500, audio_size: buf.length, audio_sample_rate: 32000, audio_channels: 1 }
  });
}

function newProviderConfigs() {
  return [
    ['google-gemini', fx.geminiConfig()],
    ['volc-doubao', fx.doubaoConfig()],
    ['aliyun-cosyvoice', fx.cosyvoiceConfig()],
    ['minimax-native', fx.minimaxNativeConfig()],
    ['deepseek', fx.deepseekConfig()]
  ];
}

afterAll(function () {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  }
});

describe('Provider expansion service · configuration and credential isolation', function () {
  it('saves and reports readiness for each expanded provider independently', async function () {
    const s = makeService();
    for (const pair of newProviderConfigs()) {
      const res = await s.service.saveProvider(pair[0], { config: pair[1], apiKey: MOCK_KEY });
      expect(res.ok).toBe(true);
      expect(res.config).toBeTruthy();
      expect(res.credentialBinding.region).toBe(pair[1].region);
      expect(JSON.stringify(res)).not.toContain(MOCK_KEY);
      expect(res.status.configured).toBe(true);
      expect(res.status.ready).toBe(true);
    }
    const cfg = await s.service.getProviderConfig('minimax-native');
    expect(cfg.ok).toBe(true);
    expect(JSON.stringify(cfg)).not.toContain(MOCK_KEY);
    expect(cfg.status.ready).toBe(true);

    const raw = fs.readFileSync(path.join(s.dir, CONFIG_FILE_NAME), 'utf8');
    expect(raw).not.toContain(MOCK_KEY);
    expect(raw).not.toContain('apiKey');
    const providers = Object.keys(JSON.parse(raw).providers).sort();
    expect(providers).toEqual([
      'aliyun-cosyvoice', 'deepseek', 'google-gemini', 'minimax-native', 'volc-doubao'
    ]);
  });

  it('keeps minimax-native and aliyun-minimax credentials, configs and clearing fully separated', async function () {
    const s = makeService();
    const mmLegacy = await s.service.saveMinimax({
      config: {
        region: 'cn-beijing', workspaceId: 'ws-legacy', modelId: 'MiniMax/speech-2.8-hd',
        voiceId: 'male-qn-qingse', format: 'mp3', sampleRate: 32000, channel: 1,
        speed: 1, vol: 1, pitch: 0, emotion: 'calm', languageBoost: 'Chinese'
      },
      apiKey: MM_LEGACY_KEY
    });
    expect(mmLegacy.ok).toBe(true);
    const nativeRes = await s.service.saveProvider('minimax-native', {
      config: fx.minimaxNativeConfig(), apiKey: MOCK_KEY
    });
    expect(nativeRes.ok).toBe(true);

    // Clearing the native key must not touch the Aliyun-hosted MiniMax key.
    const cleared = await s.service.clearProviderKey('minimax-native');
    expect(cleared.ok).toBe(true);
    expect(cleared.credentialBinding).toBeNull();
    expect(cleared.status.configured).toBe(false);
    expect(cleared.status.ready).toBe(false);
    expect(cleared.status.reason).toBe('no-api-key');

    const legacyStatus = await s.service.getMinimaxStatus();
    expect(legacyStatus.configured).toBe(true);
    expect(legacyStatus.ready).toBe(true);
    const legacyCfg = await s.service.getMinimaxConfig();
    expect(legacyCfg.config.workspaceId).toBe('ws-legacy');
    expect(legacyCfg.config.modelId).toBe('MiniMax/speech-2.8-hd');

    const nativeCfg = await s.service.getProviderConfig('minimax-native');
    expect(nativeCfg.config.region).toBe('global');
    expect(nativeCfg.config.modelId).toBe('speech-2.8-hd');
    expect(JSON.stringify(nativeCfg)).not.toContain(MM_LEGACY_KEY);
    expect(JSON.stringify(legacyCfg)).not.toContain(MOCK_KEY);
  });

  it('rejects invalid config, secret fields, unknown providers and bad keys without leaking keys', async function () {
    const s = makeService();
    const unknown = await s.service.saveProvider('no-such-provider', { config: {}, apiKey: MOCK_KEY });
    expect(unknown.ok).toBe(false);
    expect(unknown.error.code).toBe('invalid_request');

    const secret = await s.service.saveProvider('google-gemini', {
      config: fx.geminiConfig({ apiKey: MOCK_KEY }), apiKey: MOCK_KEY
    });
    expect(secret.ok).toBe(false);
    expect(JSON.stringify(secret)).not.toContain(MOCK_KEY);

    const badCfg = await s.service.saveProvider('aliyun-cosyvoice', {
      config: fx.cosyvoiceConfig({ workspaceId: '', format: 'exe' })
    });
    expect(badCfg.ok).toBe(false);
    expect(badCfg.errors.length).toBeGreaterThan(0);

    const badKey = await s.service.saveProvider('deepseek', {
      config: fx.deepseekConfig(), apiKey: 'bad key with spaces'
    });
    expect(badKey.ok).toBe(false);
    expect(badKey.error.code).toBe('invalid_request');
    expect(JSON.stringify(badKey)).not.toContain('bad key with spaces');

    const st = await s.service.getProviderStatus('deepseek');
    expect(st.configured).toBe(false);
    expect(st.ready).toBe(false);
    expect(st.reason).toBe('no-api-key');

    const badClear = await s.service.clearProviderKey('no-such-provider');
    expect(badClear.ok).toBe(false);
    const badVoices = s.service.listProviderVoices('no-such-provider');
    expect(badVoices.ok).toBe(false);
  });

  it('detects credential binding mismatch after region/workspace changes and recovers after re-saving the key', async function () {
    const s = makeService();
    const first = await s.service.saveProvider('aliyun-cosyvoice', {
      config: fx.cosyvoiceConfig(), apiKey: MOCK_KEY
    });
    expect(first.ok).toBe(true);
    expect(first.status.ready).toBe(true);

    // Change workspace/region WITHOUT providing a new key -> binding mismatch.
    const moved = await s.service.saveProvider('aliyun-cosyvoice', {
      config: fx.cosyvoiceConfig({ region: 'ap-southeast-1', workspaceId: 'ws-other' })
    });
    expect(moved.ok).toBe(true);
    expect(moved.status.configured).toBe(true);
    expect(moved.status.ready).toBe(false);
    expect(moved.status.reason).toBe('credential-binding-mismatch');
    expect(moved.status.bindingMismatch).toBe('workspace-mismatch');
    expect(JSON.stringify(moved)).not.toContain(MOCK_KEY);

    // Re-saving the key for the new binding restores readiness.
    const fixed = await s.service.saveProvider('aliyun-cosyvoice', {
      config: fx.cosyvoiceConfig({ region: 'ap-southeast-1', workspaceId: 'ws-other' }), apiKey: MOCK_KEY
    });
    expect(fixed.status.ready).toBe(true);
    expect(fixed.credentialBinding.region).toBe('ap-southeast-1');
    expect(fixed.credentialBinding.workspaceId).toBe('ws-other');
  });
});

describe('Provider expansion service · generateLegacy end-to-end (mocked)', function () {
  it('synthesizes, persists audio and returns legacy-compatible fields for every expanded provider', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const mp3 = fx.makeMp3(6);
    const transport = fx.createMockTransport([
      { response: geminiResponse(wav) },
      { response: doubaoResponse(mp3) },
      { response: cosyResponse(), download: { ok: true, buffer: mp3, format: 'mp3' } },
      { response: mmNativeResponse(mp3) },
      { response: fx.makeRawResponse(200, wav, 'audio/wav') }
    ]);
    const s = makeService({ transport: transport });
    for (const pair of newProviderConfigs()) {
      const saved = await s.service.saveProvider(pair[0], { config: pair[1], apiKey: MOCK_KEY });
      expect(saved.ok).toBe(true);
    }

    const expectations = [
      ['google-gemini', 'wav', 'audio/wav'],
      ['volc-doubao', 'mp3', 'audio/mpeg'],
      ['aliyun-cosyvoice', 'mp3', 'audio/mpeg'],
      ['minimax-native', 'mp3', 'audio/mpeg'],
      ['deepseek', 'wav', 'audio/wav']
    ];
    for (const exp of expectations) {
      const out = await s.service.generateLegacy({
        engineId: exp[0],
        payload: { text: '你好，这是服务测试。' }
      });
      expect(out.ok).toBe(true);
      expect(out.providerId).toBe(exp[0]);
      expect(out.format).toBe(exp[1]);
      expect(out.mime).toBe(exp[2]);
      expect(out.audioBase64.length).toBeGreaterThan(0);
      expect(out.audioRef).toBeTruthy();
      expect(fs.existsSync(path.join(s.dir, 'voice-audio-results'))).toBe(true);
      expect(JSON.stringify(out)).not.toContain(MOCK_KEY);
    }
    expect(transport.calls.request.length).toBe(5);
    expect(transport.calls.download.length).toBe(1);

    // PCM PCM->WAV wrapping also works through the service for Gemini pcm config.
    transport.push({ response: geminiResponse(Buffer.alloc(400, 0x12)) });
    const pcm = await s.service.generateLegacy({
      engineId: 'google-gemini',
      payload: { text: 'PCM 测试' },
      config: { format: 'pcm' }
    });
    expect(pcm.ok).toBe(true);
    expect(pcm.format).toBe('wav');
    expect(Buffer.from(pcm.audioBase64, 'base64').subarray(0, 4).toString('ascii')).toBe('RIFF');
  });

  it('returns partial success/failure for a batch using one runId and never leaks credentials', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 2048 });
    const transport = fx.createMockTransport([
      { response: fx.makeRawResponse(200, wav, 'audio/wav') },
      { response: fx.makeJsonResponse(401, { error: { message: 'invalid api key ' + MOCK_KEY } }) }
    ]);
    const s = makeService({ transport: transport });
    await s.service.saveProvider('deepseek', { config: fx.deepseekConfig(), apiKey: MOCK_KEY });
    const runId = 'batch-run-expansion-1';
    const first = await s.service.generateLegacy({
      engineId: 'deepseek', payload: { text: '第一条字幕', runId: runId }
    });
    const second = await s.service.generateLegacy({
      engineId: 'deepseek', payload: { text: '第二条字幕', runId: runId }
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(second.code).toBe('auth_failed');
    expect(second.runId).toBe(runId);
    expect(JSON.stringify(second)).not.toContain(MOCK_KEY);
  });

  it('validates empty text, secret override and unknown engine before any network call', async function () {
    const transport = fx.createMockTransport([]);
    const s = makeService({ transport: transport });
    const empty = await s.service.generateLegacy({ engineId: 'deepseek', payload: { text: '   ' } });
    expect(empty.ok).toBe(false);
    expect(empty.code).toBe('invalid_request');

    const secret = await s.service.generateLegacy({
      engineId: 'deepseek',
      payload: { text: '你好' },
      config: { apiKey: MOCK_KEY }
    });
    expect(secret.ok).toBe(false);
    expect(secret.providerCode).toBe('secret-in-config');
    expect(JSON.stringify(secret)).not.toContain(MOCK_KEY);

    const unknown = await s.service.generateLegacy({ engineId: 'bad-engine', payload: { text: '你好' } });
    expect(unknown.ok).toBe(false);
    expect(unknown.code).toBe('invalid_request');
    expect(transport.calls.request.length).toBe(0);
  });
});

describe('Provider expansion service · cancellation', function () {
  it('aborts active runs and short-circuits later requests with the same runId', async function () {
    const transport = fx.createMockTransport([{ hang: true }]);
    const s = makeService({ transport: transport, timeoutMs: 5000 });
    await s.service.saveProvider('google-gemini', { config: fx.geminiConfig(), apiKey: MOCK_KEY });
    const runId = 'cancel-run-expansion-1';
    const pending = s.service.generateLegacy({
      engineId: 'google-gemini',
      payload: { text: '等待取消的字幕', runId: runId }
    });
    const started = await waitFor(function () { return transport.calls.request.length === 1; });
    expect(started).toBe(true);
    const cancelRes = s.service.cancelRun(runId);
    expect(cancelRes.cancelled).toBe(true);
    expect(cancelRes.activeCount).toBe(1);
    const out = await pending;
    expect(out.ok).toBe(false);
    expect(out.code).toBe('cancelled');
    expect(out.runId).toBe(runId);

    const again = await s.service.generateLegacy({
      engineId: 'google-gemini',
      payload: { text: '取消后的请求', runId: runId }
    });
    expect(again.ok).toBe(false);
    expect(again.code).toBe('cancelled');
    expect(transport.calls.request.length).toBe(1);
  });
});

describe('Provider expansion service · MiniMax native clone voices', function () {
  it('clones, persists only metadata, resolves after restart, synthesizes with the clone and deletes locally', async function () {
    const wav10 = fx.makeWavSeconds(10, 24000);
    const mp3 = fx.makeMp3(6);
    const dir = makeTempDir();
    const backend = credentials.createMemoryBackend();
    const transport = fx.createMockTransport([
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, file_id: 'file-svc-1' }) },
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, voice_id: 'mmvoice_svcvoice01' }) }
    ]);
    const s = makeService({ dir: dir, backend: backend, transport: transport });
    await s.service.saveProvider('minimax-native', { config: fx.minimaxNativeConfig(), apiKey: MOCK_KEY });

    const cloned = await s.service.cloneProviderVoice('minimax-native', {
      audioBuffer: wav10, fileName: 'ref.wav', consent: true, displayName: '我的旁白'
    });
    expect(cloned.ok).toBe(true);
    expect(cloned.voice.voiceId).toBe('mmvoice_svcvoice01');
    expect(cloned.voice.source).toBe('cloned');
    expect(cloned.voice.displayName).toBe('我的旁白');
    expect(cloned.voices.some(function (v) { return v.voiceId === 'mmvoice_svcvoice01'; })).toBe(true);
    expect(JSON.stringify(cloned)).not.toContain(MOCK_KEY);
    expect(JSON.stringify(cloned)).not.toContain(wav10.toString('base64').slice(0, 40));

    const voicesRaw = fs.readFileSync(path.join(dir, VOICES_FILE_NAME), 'utf8');
    expect(voicesRaw).toContain('mmvoice_svcvoice01');
    expect(voicesRaw).not.toContain('base64');
    expect(voicesRaw).not.toContain('audioData');
    expect(voicesRaw.length).toBeLessThan(2000);
    const configRaw = fs.readFileSync(path.join(dir, CONFIG_FILE_NAME), 'utf8');
    expect(configRaw).not.toContain(MOCK_KEY);

    // "Restart": a fresh service on the same userDataDir re-registers cloned voices.
    const transport2 = fx.createMockTransport([{ response: mmNativeResponse(mp3) }]);
    const s2 = makeService({
      dir: dir,
      credentialStore: credentials.createVoiceCredentialStore({ backend: backend }),
      transport: transport2
    });
    const list = s2.service.listProviderVoices('minimax-native');
    expect(list.ok).toBe(true);
    expect(list.voices.some(function (v) {
      return v.voiceId === 'mmvoice_svcvoice01' && v.source === 'cloned';
    })).toBe(true);

    const synth = await s2.service.generateLegacy({
      engineId: 'minimax-native',
      payload: { text: '使用克隆音色朗读。' },
      config: { voiceId: 'mmvoice_svcvoice01' }
    });
    expect(synth.ok).toBe(true);
    expect(synth.voiceId).toBe('mmvoice_svcvoice01');
    const body = JSON.parse(transport2.calls.request[0].body.toString('utf8'));
    expect(body.voice_setting.voice_id).toBe('mmvoice_svcvoice01');

    // Duplicate clone ID is rejected before any request.
    const before = transport.calls.request.length;
    const dupTransport = fx.createMockTransport([
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, file_id: 'file-dup' }) },
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, voice_id: 'mmvoice_svcvoice01' }) }
    ]);
    const s3 = makeService({
      dir: dir,
      credentialStore: credentials.createVoiceCredentialStore({ backend: backend }),
      transport: dupTransport
    });
    const dup = await s3.service.cloneProviderVoice('minimax-native', {
      audioBuffer: wav10, fileName: 'ref.wav', consent: true
    });
    expect(dup.ok).toBe(false);
    expect(dup.error.providerCode).toBe('voice-id-duplicate');
    expect(transport.calls.request.length).toBe(before);

    // System voices cannot be deleted; cloned voices can be removed locally.
    const sysDel = s2.service.deleteProviderVoice('minimax-native', 'male-qn-qingse');
    expect(sysDel.ok).toBe(false);
    expect(sysDel.error.providerCode).toBe('voice-not-cloned');
    const del = s2.service.deleteProviderVoice('minimax-native', 'mmvoice_svcvoice01');
    expect(del.ok).toBe(true);
    expect(del.removedVoiceId).toBe('mmvoice_svcvoice01');
    expect(del.voices.some(function (v) { return v.voiceId === 'mmvoice_svcvoice01'; })).toBe(false);
    const delAgain = s2.service.deleteProviderVoice('minimax-native', 'mmvoice_svcvoice01');
    expect(delAgain.ok).toBe(false);
    const voicesAfter = JSON.parse(fs.readFileSync(path.join(dir, VOICES_FILE_NAME), 'utf8'));
    expect(voicesAfter.voices['minimax-native']).toEqual([]);
  });

  it('rejects cloning on providers without clone support and requires consent and valid audio', async function () {
    const wav10 = fx.makeWavSeconds(10, 24000);
    const transport = fx.createMockTransport([]);
    const s = makeService({ transport: transport });
    await s.service.saveProvider('google-gemini', { config: fx.geminiConfig(), apiKey: MOCK_KEY });
    await s.service.saveProvider('minimax-native', { config: fx.minimaxNativeConfig(), apiKey: MOCK_KEY });

    for (const id of ['google-gemini', 'volc-doubao', 'aliyun-cosyvoice', 'deepseek']) {
      const res = await s.service.cloneProviderVoice(id, {
        audioBuffer: wav10, fileName: 'ref.wav', consent: true
      });
      expect(res.ok).toBe(false);
      expect(res.error.code).toBe('unsupported_capability');
      expect(res.error.providerCode).toBe('voice-clone-unsupported');
    }

    const noConsent = await s.service.cloneProviderVoice('minimax-native', {
      audioBuffer: wav10, fileName: 'ref.wav', consent: false
    });
    expect(noConsent.ok).toBe(false);
    expect(noConsent.error.code).toBe('invalid_request');
    expect(noConsent.error.providerCode).toBe('clone-consent-required');

    const shortAudio = await s.service.cloneProviderVoice('minimax-native', {
      audioBuffer: fx.makeWavSeconds(1, 24000), fileName: 'short.wav', consent: true
    });
    expect(shortAudio.ok).toBe(false);
    expect(shortAudio.error.code).toBe('invalid_request');
    expect(shortAudio.error.providerCode).toBe('invalid-clone-audio');

    const missing = await s.service.cloneProviderVoice('minimax-native', { consent: true });
    expect(missing.ok).toBe(false);
    expect(missing.error.code).toBe('invalid_request');

    const badPath = await s.service.cloneProviderVoice('minimax-native', {
      audioFilePath: path.join(makeTempDir(), 'does-not-exist.wav'), consent: true
    });
    expect(badPath.ok).toBe(false);
    expect(badPath.error.providerCode).toBe('clone-audio-unreadable');

    const unknown = await s.service.cloneProviderVoice('no-such-provider', { consent: true });
    expect(unknown.ok).toBe(false);
    expect(unknown.error.code).toBe('invalid_request');
    expect(transport.calls.request.length).toBe(0);
  });

  it('reads local reference audio from disk only when the clone action runs', async function () {
    const dir = makeTempDir();
    const filePath = path.join(dir, 'reference.wav');
    fs.writeFileSync(filePath, fx.makeWavSeconds(10, 24000));
    const transport = fx.createMockTransport([
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, file_id: 'file-disk-1' }) },
      { response: fx.makeJsonResponse(200, { base_resp: { status_code: 0 }, voice_id: 'mmvoice_diskvoice01' }) }
    ]);
    const s = makeService({ transport: transport });
    await s.service.saveProvider('minimax-native', { config: fx.minimaxNativeConfig(), apiKey: MOCK_KEY });
    expect(transport.calls.request.length).toBe(0);
    const res = await s.service.cloneProviderVoice('minimax-native', {
      audioFilePath: filePath, consent: true
    });
    expect(res.ok).toBe(true);
    expect(res.voice.voiceId).toBe('mmvoice_diskvoice01');
    expect(transport.calls.request.length).toBe(2);
    const uploadBody = transport.calls.request[0].body.toString('utf8');
    expect(uploadBody).toContain('filename="reference.wav"');
    expect(uploadBody).toContain('voice_clone');
  });
});
