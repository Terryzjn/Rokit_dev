'use strict';

// Phase 2B test fixtures: synthetic audio buffers and an in-memory mock HTTP
// transport that mimics Phase 2A http-client request/downloadAudio results.
// No real network or credentials are used.

const qwen = require('../../electron/voice/providers/qwen-tts');

function makeWav(opts) {
  const o = opts || {};
  const sampleRate = o.sampleRate || 24000;
  const channels = o.channels || 1;
  const bits = o.bits || 16;
  const dataBytes = o.dataBytes || 24000;
  const byteRate = sampleRate * channels * (bits / 8);
  const blockAlign = channels * (bits / 8);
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
  const seed = o.seed === undefined ? 1 : o.seed;
  for (let i = 0; i < dataBytes; i++) {
    const t = i / byteRate;
    buf[44 + i] = Math.floor((Math.sin(t * 2 * Math.PI * 440 * seed) * 0.2 + 0.5) * 255) & 0xff;
  }
  return buf;
}

// Synthetic MPEG1 Layer III frames (128 kbps, 44.1 kHz, stereo).
// Enough for byte-level format/metadata detection; not meant for decoding.
function makeMp3(frames, marker) {
  const n = frames || 10;
  const frameLen = 417;
  const out = Buffer.alloc(frameLen * n);
  for (let i = 0; i < n; i++) {
    const off = i * frameLen;
    out[off] = 0xff;
    out[off + 1] = 0xfb;
    out[off + 2] = 0x90;
    out[off + 3] = 0x00;
    for (let j = 4; j < frameLen; j++) out[off + j] = (j + i + (marker || 0)) & 0xff;
  }
  return out;
}

function makeOpus(channels, rate) {
  const ch = channels || 2;
  const sr = rate || 48000;
  const rateBuf = Buffer.alloc(4);
  rateBuf.writeUInt32LE(sr, 0);
  const head = Buffer.concat([
    Buffer.from('OpusHead', 'ascii'),
    Buffer.from([1, ch, 0, 0]),
    rateBuf,
    Buffer.alloc(3)
  ]);
  return Buffer.concat([Buffer.from('OggS', 'ascii'), Buffer.alloc(20), head, Buffer.alloc(16, 0x33)]);
}

const MIME_BY_FORMAT = {
  wav: { mime: 'audio/wav', extension: '.wav', contentType: 'audio/wav' },
  mp3: { mime: 'audio/mpeg', extension: '.mp3', contentType: 'audio/mpeg' },
  opus: { mime: 'audio/ogg', extension: '.opus', contentType: 'audio/ogg' }
};

function makeDownloadResult(buf, format) {
  const f = format || 'mp3';
  const def = MIME_BY_FORMAT[f] || MIME_BY_FORMAT.mp3;
  return {
    ok: true,
    buffer: buf,
    bytes: buf.length,
    mime: def.mime,
    format: f,
    extension: def.extension,
    contentType: def.contentType,
    finalUrl: 'https://mock.invalid/download/' + f,
    statusCode: 200,
    redirects: 0,
    attempts: 1
  };
}

function makeSuccessResponse(audioUrl, opts) {
  const o = opts || {};
  return {
    statusCode: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify({
      request_id: o.requestId || 'req-mock-1',
      output: {
        finish_reason: o.finishReason || 'stop',
        audio: {
          data: '',
          id: o.audioId || 'audio-mock-1',
          expires_at: '2026-12-28T00:00:00Z',
          url: audioUrl
        }
      },
      usage: o.usage || { input_tokens: 5, output_tokens: 10, total_tokens: 15, characters: 4 }
    }), 'utf8'),
    url: audioUrl,
    attempts: 1
  };
}

function makeErrorResponse(statusCode, bodyObj, headers) {
  return {
    statusCode: statusCode,
    headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
    body: Buffer.from(JSON.stringify(bodyObj || {}), 'utf8'),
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
      if (!item) throw new Error('mock transport: unexpected request');
      current = item;
      if (item.hang) {
        return new Promise(function () { /* never settles; timeout/signal handles */ });
      }
      if (item.requestError) throw item.requestError;
      return item.response;
    },
    downloadAudio: async function (url, opts) {
      calls.download.push({ url: url, opts: opts });
      const item = current;
      if (!item) throw new Error('mock transport: unexpected download');
      if (item.downloadError) throw item.downloadError;
      if (item.download) return item.download;
      return makeDownloadResult(item.audioBuffer, item.format || 'mp3');
    }
  };
}

const TEST_WORKSPACE = 'ws-rokit-unit';

function makeBaseConfig(overrides) {
  return Object.assign({
    region: 'cn-beijing',
    workspaceId: TEST_WORKSPACE,
    modelId: qwen.MODEL_ID,
    voiceId: 'longanhuan_v3.1',
    format: 'mp3',
    sampleRate: 24000,
    rate: 1,
    pitch: 1,
    volume: 50
  }, overrides || {});
}

function makePendingSuccess(opts) {
  const o = opts || {};
  const format = o.format || 'mp3';
  const buf = o.audioBuffer || (format === 'wav' ? makeWav({ sampleRate: 24000 })
    : format === 'opus' ? makeOpus(2, 48000) : makeMp3(10));
  const url = o.audioUrl || 'https://oss.mock.invalid/qwen-temp/audio-file?Expires=123&Signature=abc';
  return {
    response: makeSuccessResponse(url, { requestId: o.requestId, audioId: o.audioId, characters: o.characters }),
    audioBuffer: buf,
    format: format,
    audioUrl: url
  };
}

module.exports = {
  TEST_WORKSPACE: TEST_WORKSPACE,
  makeWav: makeWav,
  makeMp3: makeMp3,
  makeOpus: makeOpus,
  makeDownloadResult: makeDownloadResult,
  makeSuccessResponse: makeSuccessResponse,
  makeErrorResponse: makeErrorResponse,
  createMockTransport: createMockTransport,
  makeBaseConfig: makeBaseConfig,
  makePendingSuccess: makePendingSuccess
};
