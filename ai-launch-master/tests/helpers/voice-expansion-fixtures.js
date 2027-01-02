'use strict';

// Provider-expansion test fixtures: synthetic responses and a generic
// in-memory mock transport (request/downloadAudio). No real network or
// credentials are ever used.

const p2 = require('./voice-phase2b-fixtures');

const TEST_WORKSPACE = 'ws-rokit-expansion';

function makeJsonResponse(statusCode, obj, headers) {
  return {
    statusCode: statusCode === undefined ? 200 : statusCode,
    headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
    body: Buffer.from(JSON.stringify(obj === undefined ? {} : obj), 'utf8'),
    url: 'https://mock.invalid/',
    attempts: 1
  };
}

function makeRawResponse(statusCode, buf, contentType) {
  const body = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf || ''), 'utf8');
  return {
    statusCode: statusCode === undefined ? 200 : statusCode,
    headers: { 'content-type': contentType || 'application/octet-stream' },
    body: body,
    url: 'https://mock.invalid/',
    attempts: 1
  };
}

function createMockTransport(initialQueue) {
  const queue = (initialQueue || []).slice();
  const calls = { request: [], download: [] };
  let current = null;
  return {
    calls: calls,
    push: function (item) { queue.push(item); },
    setQueue: function (items) { queue.length = 0; (items || []).forEach(function (i) { queue.push(i); }); },
    request: async function (opts) {
      calls.request.push(opts);
      const item = queue.shift();
      if (!item) throw new Error('mock expansion transport: unexpected request');
      current = item;
      if (item.hang) return new Promise(function () { /* never settles; timeout/signal handles */ });
      if (item.requestError) throw item.requestError;
      return item.response;
    },
    downloadAudio: async function (url, opts) {
      calls.download.push({ url: url, opts: opts });
      const item = current;
      if (!item) throw new Error('mock expansion transport: unexpected download');
      if (item.downloadError) throw item.downloadError;
      if (item.download) return item.download;
      if (item.audioBuffer) return p2.makeDownloadResult(item.audioBuffer, item.format || 'mp3');
      return { ok: false, buffer: Buffer.alloc(0), bytes: 0 };
    }
  };
}

function makeM4a(durationMs) {
  const buf = Buffer.alloc(64);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'ascii');
  buf.write('M4A ', 8, 'ascii');
  const idx = 32;
  buf.write('mvhd', idx, 'ascii');
  buf[idx + 4] = 0;
  buf.writeUInt32BE(1, idx + 12);
  buf.writeUInt32BE(Math.max(1, Math.round((durationMs || 10000) / 1000)), idx + 16);
  return buf;
}

function makeWavSeconds(seconds, sampleRate) {
  const sr = sampleRate || 24000;
  const secs = seconds || 10;
  return p2.makeWav({ sampleRate: sr, channels: 1, dataBytes: sr * 2 * secs, seed: 2 });
}

function geminiConfig(overrides) {
  return Object.assign({
    region: 'global',
    workspaceId: '',
    modelId: 'gemini-3.8-flash-tts',
    voiceId: 'Kore',
    format: 'wav',
    sampleRate: 24000
  }, overrides || {});
}

function doubaoConfig(overrides) {
  return Object.assign({
    region: 'cn-beijing',
    workspaceId: '',
    modelId: 'doubao-seed-tts-3.0',
    voiceId: 'multi_female_tuanzi_v3_uranus_bigtts',
    format: 'mp3',
    sampleRate: 24000,
    speed: 1.0,
    volume: 1.0,
    pitch: 0
  }, overrides || {});
}

function cosyvoiceConfig(overrides) {
  return Object.assign({
    region: 'cn-beijing',
    workspaceId: TEST_WORKSPACE,
    modelId: 'cosyvoice-v3-flash',
    voiceId: 'longanyang',
    format: 'mp3',
    sampleRate: 24000,
    rate: 1.0,
    pitch: 1.0,
    volume: 50
  }, overrides || {});
}

function minimaxNativeConfig(overrides) {
  return Object.assign({
    region: 'global',
    workspaceId: '',
    modelId: 'speech-2.8-hd',
    voiceId: 'male-qn-qingse',
    format: 'mp3',
    sampleRate: 32000,
    bitrate: 128000,
    channel: 1,
    speed: 1.0,
    vol: 1.0,
    pitch: 0
  }, overrides || {});
}

function deepseekConfig(overrides) {
  return Object.assign({
    region: 'global',
    workspaceId: '',
    modelId: 'deepseek-tts',
    voiceId: 'stella',
    format: 'wav',
    sampleRate: 24000,
    filterMarkdown: true
  }, overrides || {});
}

function siliconflowConfig(overrides) {
  return Object.assign({
    region: 'cn',
    workspaceId: '',
    modelId: 'FunAudioLLM/CosyVoice2-0.5B',
    voiceId: 'alex',
    format: 'mp3',
    sampleRate: 44100,
    speed: 1.0,
    gain: 0,
    stream: false
  }, overrides || {});
}

module.exports = {
  TEST_WORKSPACE: TEST_WORKSPACE,
  makeJsonResponse: makeJsonResponse,
  makeRawResponse: makeRawResponse,
  createMockTransport: createMockTransport,
  makeM4a: makeM4a,
  makeWavSeconds: makeWavSeconds,
  makeWav: p2.makeWav,
  makeMp3: p2.makeMp3,
  makeOpus: p2.makeOpus,
  geminiConfig: geminiConfig,
  doubaoConfig: doubaoConfig,
  cosyvoiceConfig: cosyvoiceConfig,
  minimaxNativeConfig: minimaxNativeConfig,
  deepseekConfig: deepseekConfig,
  siliconflowConfig: siliconflowConfig
};
