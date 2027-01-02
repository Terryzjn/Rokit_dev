'use strict';

// OpenAI GPT TTS end-to-end export verification with real bundled FFmpeg.
// WebSocket/Realtime traffic is fully mocked (no network, no real credentials,
// no billing). The returned audio is real 24kHz mono PCM synthesized in memory,
// wrapped by the provider into WAV, then aligned/mixed/burned through the
// production caption-burn module into a final MP4.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ffmpegPath = require(path.join(ROOT, 'electron', 'ffmpeg-resolver.js')).resolveFfmpegPath();

const credentials = require('../electron/voice/credentials');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const fx = require('./helpers/voice-openai-fixtures');

const MOCK_KEY = fx.MOCK_OPENAI_KEY;

let tmpRoot = '';
let userData = '';
let cb = null;
let sourceVideo = '';

function runFfmpegSync(args) {
  const r = spawnSync(ffmpegPath.path, args, { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) {
    throw new Error('ffmpeg failed (' + r.status + '): ' + String(r.stderr || '').split('\n').slice(-8).join(' | '));
  }
}

beforeAll(function () {
  if (!ffmpegPath.ok) throw new Error('ffmpeg-static not available for export test');
  // Workspace-scoped scratch dir: bundled ffmpeg may be denied writes to OS temp.
  tmpRoot = fs.mkdtempSync(path.join(ROOT, '.tmp-openai-export-'));
  userData = path.join(tmpRoot, 'userData');
  fs.mkdirSync(userData, { recursive: true });

  sourceVideo = path.join(tmpRoot, 'source.mp4');
  runFfmpegSync([
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:r=25:d=3',
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
    '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', sourceVideo
  ]);

  // Mock Electron userData for caption-burn before requiring it.
  require.cache[require.resolve('electron')] = {
    exports: { app: { getPath: function () { return userData; } } }
  };
  const cbPath = require.resolve(path.join(ROOT, 'electron', 'caption-burn.js'));
  delete require.cache[cbPath];
  cb = require(cbPath);
});

afterAll(function () {
  if (tmpRoot) {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  }
});

describe('OpenAI GPT TTS · final video export with real FFmpeg', function () {
  it('exports a final MP4 from mocked OpenAI Realtime PCM through subtitle alignment, mixing and burning', async function () {
    const pcm1 = fx.makePcmSine(0.55, 24000, 440);
    const pcm2 = fx.makePcmSine(0.55, 24000, 660);
    // Split each response into multiple base64 delta chunks to exercise assembly.
    const splitAt = Math.floor(pcm1.length / 2 / 2) * 2;
    const pcm2Split = Math.floor(pcm2.length / 3 / 2) * 2;
    const factory = fx.createOpenAIServerFactory({
      connections: [
        { chunks: [pcm1.subarray(0, splitAt), pcm1.subarray(splitAt)], responseId: 'resp_export_1' },
        {
          chunks: [pcm2.subarray(0, pcm2Split), pcm2.subarray(pcm2Split)],
          responseId: 'resp_export_2',
          usage: { input_tokens: 9, output_tokens: 18, total_tokens: 27 }
        }
      ]
    });
    const service = createOnlineTtsService({
      userDataDir: userData,
      credentialStore: credentials.createVoiceCredentialStore({ backend: credentials.createMemoryBackend() }),
      webSocketFactory: factory,
      timeoutMs: 5000
    });

    const saved = await service.saveProvider('openai-gpt', {
      config: fx.openaiConfig({ voiceId: 'marin', format: 'wav', speed: 1.05, instruction: '清晰自然地朗读字幕' }),
      apiKey: MOCK_KEY
    });
    expect(saved.ok).toBe(true);
    expect(saved.status.ready).toBe(true);

    const texts = ['OpenAI GPT 字幕一', 'OpenAI GPT 字幕二'];
    const results = [];
    for (let i = 0; i < texts.length; i++) {
      const r = await service.generateLegacy({
        engineId: 'openai-gpt',
        payload: { text: texts[i], languageId: 'zh-cn', runId: 'cap-openai-export' }
      });
      expect(r.ok, texts[i]).toBe(true);
      expect(r.providerId).toBe('openai-gpt');
      expect(r.voiceId).toBe('marin');
      expect(r.modelId).toBe('gpt-realtime-2.1-mini');
      expect(r.format).toBe('wav');
      expect(r.mime).toBe('audio/wav');
      expect(r.durationSec).toBeGreaterThan(0.5);
      expect(r.requestId).toBe('resp_export_' + (i + 1));
      const audio = Buffer.from(r.audioBase64, 'base64');
      expect(audio.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(r.audioBytes).toBe(audio.length);
      expect(service.audioStore.has(r.audioRef)).toBe(true);
      results.push(r);
    }
    expect(factory.requests.length).toBe(2);
    expect(factory.requests.every(function (req) {
      return req.url === 'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini' &&
        req.headers.Authorization === 'Bearer ' + MOCK_KEY;
    })).toBe(true);
    expect(factory.connections.map(function (c) { return c.sent.map(function (e) { return e.type; }); }))
      .toEqual([
        ['session.update', 'conversation.item.create', 'response.create'],
        ['session.update', 'conversation.item.create', 'response.create']
      ]);
    expect(service.audioStore.stats().entries).toBe(2);

    const starts = [0.1, 1.1];
    const segments = results.map(function (r, i) {
      return {
        text: texts[i],
        outStart: starts[i],
        outEnd: starts[i] + 0.55,
        audioB64: r.audioBase64,
        audioMime: r.mime
      };
    });

    const result = await cb.burnFinalVideo(sourceVideo, segments, [], {
      duration: 3.0,
      burnSubtitle: true,
      withVoice: true,
      originalAudio: 'mute',
      preset: 'ultrafast',
      timeoutMs: 60000
    });

    expect(result.ok).toBe(true);
    expect(result.subtitlesBurned).toBe(2);
    expect(result.voiceTracks).toBe(2);
    expect(result.sourceDuration).toBe(3.0);
    expect(result.finalDuration).toBe(3.0);
    expect(result.path).toContain(path.join('temp', 'videos', 'final'));
    expect(path.basename(result.path)).toMatch(/^final-.*\.mp4$/);
    expect(fs.existsSync(result.path)).toBe(true);
    const st = fs.statSync(result.path);
    expect(st.size).toBe(result.bytes);
    expect(st.size).toBeGreaterThan(1024);

    // Temporary voice inputs and ASS subtitle files are cleaned up.
    const voicesDir = path.join(userData, 'temp', 'voices');
    const leftoverVoices = fs.existsSync(voicesDir)
      ? fs.readdirSync(voicesDir).filter(function (n) { return /^voice-.*\.wav$/.test(n); })
      : [];
    expect(leftoverVoices).toEqual([]);
    const finalDir = path.join(userData, 'temp', 'videos', 'final');
    const leftoverAss = fs.readdirSync(finalDir).filter(function (n) { return /\.ass$/.test(n); });
    expect(leftoverAss).toEqual([]);

    // Output contains both a real video stream and audio stream with expected duration.
    const probe = spawnSync(ffmpegPath.path, ['-hide_banner', '-i', result.path], { encoding: 'utf8', timeout: 15000 });
    const stderr = String(probe.stderr || '');
    expect(stderr).toMatch(/Video:\s*h264/);
    expect(stderr).toMatch(/Audio:\s*aac/);
    expect(stderr).toMatch(/Duration: 00:00:03\./);

    // No key leaks into results, storage metadata, config file or final path.
    const metadataJson = JSON.stringify(service.audioStore.listMetadata());
    for (const text of [JSON.stringify(results), JSON.stringify(result), metadataJson]) {
      expect(text).not.toContain(MOCK_KEY);
    }
    const configRaw = fs.readFileSync(path.join(userData, CONFIG_FILE_NAME), 'utf8');
    expect(configRaw).not.toContain(MOCK_KEY);
    expect(configRaw).not.toContain('apiKey');
    expect(configRaw).not.toContain('Authorization');
  });
});
