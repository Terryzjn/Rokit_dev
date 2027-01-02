'use strict';

// Phase 3 MiniMax Speech end-to-end export verification with real bundled FFmpeg.
// All Aliyun Model Studio responses are mocked in memory (no network, no real
// credentials, no billing). Audio bytes come from real FFmpeg-generated
// MP3/WAV/FLAC files and are mixed/burned through the production caption-burn.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ffmpegPath = require(path.join(ROOT, 'electron', 'ffmpeg-resolver.js')).resolveFfmpegPath();

const credentials = require('../electron/voice/credentials');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const fx = require('./helpers/voice-phase3-fixtures');

const MOCK_KEY = 'mock-minimax-key-export-0123456789';

let tmpRoot = '';
let userData = '';
let cb = null;
let sourceVideo = '';
let mp3File = '';
let wavFile = '';
let flacFile = '';

function runFfmpegSync(args) {
  const r = spawnSync(ffmpegPath.path, args, { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) {
    throw new Error('ffmpeg failed (' + r.status + '): ' + String(r.stderr || '').split('\n').slice(-8).join(' | '));
  }
}

beforeAll(function () {
  if (!ffmpegPath.ok) throw new Error('ffmpeg-static not available for export test');
  // Workspace-scoped scratch dir: bundled ffmpeg may be denied writes to OS temp.
  tmpRoot = fs.mkdtempSync(path.join(ROOT, '.tmp-phase3-export-'));
  userData = path.join(tmpRoot, 'userData');
  fs.mkdirSync(userData, { recursive: true });

  sourceVideo = path.join(tmpRoot, 'source.mp4');
  runFfmpegSync([
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:r=25:d=2',
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
    '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', sourceVideo
  ]);

  mp3File = path.join(tmpRoot, 'voice.mp3');
  wavFile = path.join(tmpRoot, 'voice.wav');
  flacFile = path.join(tmpRoot, 'voice.flac');
  runFfmpegSync([
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=0.6',
    '-ar', '32000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', mp3File
  ]);
  runFfmpegSync([
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6',
    '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', wavFile
  ]);
  runFfmpegSync([
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=0.6',
    '-ar', '32000', '-ac', '1', '-c:a', 'flac', flacFile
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

function makeService(transport) {
  return createOnlineTtsService({
    userDataDir: userData,
    credentialStore: credentials.createVoiceCredentialStore({ backend: credentials.createMemoryBackend() }),
    httpClient: transport,
    timeoutMs: 5000
  });
}

function assertCleanBurn(userDataDir) {
  const voicesDir = path.join(userDataDir, 'temp', 'voices');
  const leftoverVoices = fs.existsSync(voicesDir)
    ? fs.readdirSync(voicesDir).filter(function (n) { return /^voice-.*\.wav$/.test(n); })
    : [];
  expect(leftoverVoices).toEqual([]);
  const finalDir = path.join(userDataDir, 'temp', 'videos', 'final');
  const leftoverAss = fs.readdirSync(finalDir).filter(function (n) { return /\.ass$/.test(n); });
  expect(leftoverAss).toEqual([]);
}

describe('Phase 3 MiniMax Speech · final video export with real FFmpeg', function () {
  it('exports a final MP4 for a single MiniMax segment using temporary URL output', async function () {
    const mp3Buf = fs.readFileSync(mp3File);
    const transport = fx.createMinimaxMockTransport([]);
    const service = makeService(transport);
    const saved = await service.saveMinimax({
      config: fx.makeMinimaxBaseConfig({ format: 'mp3', sampleRate: 32000, outputFormat: 'url' }),
      apiKey: MOCK_KEY
    });
    expect(saved.ok).toBe(true);

    transport.push(fx.makeMinimaxPendingSuccess({
      outputFormat: 'url', format: 'mp3', audioBuffer: mp3Buf,
      requestId: 'req-exp-single', traceId: 'trace-exp-single'
    }));
    const r = await service.generateLegacy({
      engineId: 'aliyun-minimax', config: {},
      payload: { text: '单条字幕导出验证', languageId: 'zh-cn', runId: 'cap-mm-exp-1' }
    });
    expect(r.ok).toBe(true);
    expect(r.format).toBe('mp3');
    expect(r.mime).toBe('audio/mpeg');
    expect(r.requestId).toBe('req-exp-single');
    expect(r.traceId).toBe('trace-exp-single');
    expect(r.audioBase64).toBe(mp3Buf.toString('base64'));
    expect(r.durationSec).toBeGreaterThan(0);
    expect(service.audioStore.has(r.audioRef)).toBe(true);
    expect(service.audioStore.stats().entries).toBe(1);
    expect(transport.calls.download.length).toBe(1);
    expect(transport.calls.download[0].opts.headers).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain(MOCK_KEY);
    expect(JSON.stringify(r)).not.toContain('oss.mock.invalid');
    expect(JSON.stringify(r)).not.toContain('Signature=abc');

    const segments = [
      { text: '单条字幕导出验证', outStart: 0.05, outEnd: 0.65, audioB64: r.audioBase64, audioMime: r.mime }
    ];
    const result = await cb.burnFinalVideo(sourceVideo, segments, [], {
      duration: 2.0,
      burnSubtitle: true,
      withVoice: true,
      originalAudio: 'mute',
      preset: 'ultrafast',
      timeoutMs: 60000
    });

    expect(result.ok).toBe(true);
    expect(result.subtitlesBurned).toBe(1);
    expect(result.voiceTracks).toBe(1);
    expect(result.sourceDuration).toBe(2.0);
    expect(result.finalDuration).toBe(2.0);
    expect(result.path).toContain(path.join('temp', 'videos', 'final'));
    expect(path.basename(result.path)).toMatch(/^final-.*\.mp4$/);
    expect(fs.existsSync(result.path)).toBe(true);
    const st = fs.statSync(result.path);
    expect(st.size).toBe(result.bytes);
    expect(st.size).toBeGreaterThan(1024);

    assertCleanBurn(userData);
    const probe = spawnSync(ffmpegPath.path, ['-hide_banner', '-i', result.path], { encoding: 'utf8', timeout: 15000 });
    const stderr = String(probe.stderr || '');
    expect(stderr).toMatch(/Video:\s*h264/);
    expect(stderr).toMatch(/Audio:\s*aac/);
    expect(stderr).toMatch(/Duration: 00:00:02\./);

    expect(JSON.stringify(result)).not.toContain(MOCK_KEY);
    expect(JSON.stringify(result)).not.toContain('oss.mock.invalid');
    expect(JSON.stringify(service.audioStore.listMetadata())).not.toContain(MOCK_KEY);
    expect(JSON.stringify(service.audioStore.listMetadata())).not.toContain('oss.mock.invalid');
  });

  it('exports a batch MP4 with SSE streaming MP3/WAV/FLAC and an honest partial failure', async function () {
    const mp3Buf = fs.readFileSync(mp3File);
    const wavBuf = fs.readFileSync(wavFile);
    const flacBuf = fs.readFileSync(flacFile);
    const transport = fx.createMinimaxMockTransport([]);
    const service = makeService(transport);
    const entriesBefore = service.audioStore.stats().entries;
    const saved = await service.saveMinimax({
      config: fx.makeMinimaxBaseConfig({
        format: 'mp3', sampleRate: 32000, streaming: true,
        excludeAggregatedAudio: true
      }),
      apiKey: MOCK_KEY
    });
    expect(saved.ok).toBe(true);

    const sseMp3 = fx.makeSseEvents({
      format: 'mp3', audioBuffer: mp3Buf, parts: 3, excludeAggregatedAudio: true,
      requestId: 'req-exp-sse-1', traceId: 'trace-exp-sse-1'
    });
    const sseErr = fx.makeSseEvents({
      format: 'mp3', errorStatus: 1042, statusMsg: 'mock bad request',
      requestId: 'req-exp-sse-err', traceId: 'trace-exp-sse-err'
    });
    const sseWav = fx.makeSseEvents({
      format: 'wav', audioBuffer: wavBuf, audioSampleRate: 24000, audioChannel: 1,
      parts: 2, excludeAggregatedAudio: true,
      requestId: 'req-exp-sse-2', traceId: 'trace-exp-sse-2'
    });
    const sseFlac = fx.makeSseEvents({
      format: 'flac', audioBuffer: flacBuf, audioSampleRate: 32000, audioChannel: 1,
      parts: 2, excludeAggregatedAudio: true,
      requestId: 'req-exp-sse-3', traceId: 'trace-exp-sse-3'
    });
    transport.setQueue([sseMp3, sseErr, sseWav, sseFlac]);

    const plan = [
      { text: '第一句流式字幕', languageId: 'zh-cn', override: { forceCbr: true } },
      { text: '第二句会失败', languageId: 'zh-cn', override: {} },
      { text: 'Third streaming line', languageId: 'en', override: { format: 'wav', sampleRate: 24000 } },
      { text: '第四句 FLAC', languageId: 'zh-cn', override: { format: 'flac', sampleRate: 32000 } }
    ];
    const results = [];
    for (const item of plan) {
      results.push(await service.generateLegacy({
        engineId: 'aliyun-minimax',
        config: item.override,
        payload: { text: item.text, languageId: item.languageId, runId: 'cap-mm-exp-batch' }
      }));
    }
    expect(results.map(function (r) { return r.ok; })).toEqual([true, false, true, true]);
    expect(results[0].format).toBe('mp3');
    expect(results[0].requestId).toBe('req-exp-sse-1');
    expect(results[0].traceId).toBe('trace-exp-sse-1');
    expect(results[0].audioBase64).toBe(mp3Buf.toString('base64'));
    expect(results[1].code).toBe('invalid_request');
    expect(results[1].providerCode).toBe('1042');
    expect(results[1].requestId).toBe('req-exp-sse-err');
    expect(results[1].traceId).toBe('trace-exp-sse-err');
    expect(results[2].format).toBe('wav');
    expect(results[2].audioBase64).toBe(wavBuf.toString('base64'));
    expect(results[3].format).toBe('flac');
    expect(results[3].audioBase64).toBe(flacBuf.toString('base64'));

    expect(transport.calls.sse.length).toBe(4);
    expect(transport.calls.request.length).toBe(0);
    expect(transport.calls.download.length).toBe(0);
    for (const c of transport.calls.sse) {
      expect(c.headers['X-DashScope-SSE']).toBe('enable');
      expect(c.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    }
    const bodies = transport.calls.sse.map(function (c) { return JSON.parse(c.body.toString('utf8')); });
    expect(bodies.map(function (b) { return b.input.text; })).toEqual(plan.map(function (p) { return p.text; }));
    expect(bodies.map(function (b) { return b.input.language_boost; })).toEqual(['Chinese', 'Chinese', 'English', 'Chinese']);
    expect(bodies[0].input.stream_options).toEqual({ exclude_aggregated_audio: true });
    expect(bodies[0].input.audio_setting.force_cbr).toBe(true);
    expect(bodies[2].input.audio_setting).toEqual({ sample_rate: 24000, format: 'wav', channel: 1 });
    expect(bodies[2].input.audio_setting.force_cbr).toBeUndefined();
    expect(bodies[3].input.audio_setting).toEqual({ sample_rate: 32000, format: 'flac', channel: 1 });

    expect(service.audioStore.stats().entries).toBe(entriesBefore + 3);
    for (const r of [results[0], results[2], results[3]]) {
      expect(service.audioStore.has(r.audioRef)).toBe(true);
      expect(r.audioBase64.length).toBeGreaterThan(100);
      expect(r.durationSec).toBeGreaterThan(0);
    }

    // Align each successful result to its subtitle; the failed one stays as subtitle-only.
    const seg = function (i, r, outStart, outEnd) {
      const s = { text: plan[i].text, outStart: outStart, outEnd: outEnd };
      if (r && r.ok) { s.audioB64 = r.audioBase64; s.audioMime = r.mime; }
      return s;
    };
    const segments = [
      seg(0, results[0], 0.05, 0.55),
      seg(1, results[1], 0.55, 1.05),
      seg(2, results[2], 1.05, 1.55),
      seg(3, results[3], 1.55, 1.95)
    ];
    const result = await cb.burnFinalVideo(sourceVideo, segments, [], {
      duration: 2.0,
      burnSubtitle: true,
      withVoice: true,
      originalAudio: 'mute',
      preset: 'ultrafast',
      timeoutMs: 60000
    });

    expect(result.ok).toBe(true);
    expect(result.subtitlesBurned).toBe(4);
    expect(result.voiceTracks).toBe(3);
    expect(result.sourceDuration).toBe(2.0);
    expect(result.finalDuration).toBe(2.0);
    expect(fs.existsSync(result.path)).toBe(true);
    const st = fs.statSync(result.path);
    expect(st.size).toBe(result.bytes);
    expect(st.size).toBeGreaterThan(1024);

    assertCleanBurn(userData);
    const probe = spawnSync(ffmpegPath.path, ['-hide_banner', '-i', result.path], { encoding: 'utf8', timeout: 15000 });
    const stderr = String(probe.stderr || '');
    expect(stderr).toMatch(/Video:\s*h264/);
    expect(stderr).toMatch(/Audio:\s*aac/);
    expect(stderr).toMatch(/Duration: 00:00:02\./);

    expect(JSON.stringify(results)).not.toContain(MOCK_KEY);
    expect(JSON.stringify(results)).not.toContain('oss.mock.invalid');
    expect(JSON.stringify(result)).not.toContain(MOCK_KEY);
    expect(JSON.stringify(result)).not.toContain('oss.mock.invalid');
    const listed = service.audioStore.listMetadata();
    expect(listed.length).toBe(entriesBefore + 3);
    expect(JSON.stringify(listed)).not.toContain(MOCK_KEY);
    expect(JSON.stringify(listed)).not.toContain('oss.mock.invalid');
  });
});
