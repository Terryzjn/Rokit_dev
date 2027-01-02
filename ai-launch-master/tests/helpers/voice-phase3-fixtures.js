'use strict';

// Phase 3 test fixtures: synthetic MiniMax audio/response builders and an
// in-memory mock HTTP transport (request/downloadAudio/streamSse).
// No real network, credentials or billing are involved.

const p2 = require('./voice-phase2b-fixtures');
const minimax = require('../../electron/voice/providers/minimax-speech');

const DEFAULT_AUDIO_URL = 'https://oss.mock.invalid/minimax-temp/audio-file?Expires=123&Signature=abc';

function makeFlac(extraBytes) {
  const body = Buffer.alloc(extraBytes || 512, 0x11);
  return Buffer.concat([Buffer.from('fLaC', 'ascii'), body]);
}

function makeAudioBuffer(format, opts) {
  const o = opts || {};
  const f = format || 'mp3';
  if (o.audioBuffer) return o.audioBuffer;
  if (f === 'wav') return p2.makeWav({ sampleRate: 32000, channels: 1, dataBytes: 6400, seed: o.seed || 1 });
  if (f === 'flac') return makeFlac(512);
  return p2.makeMp3(o.frames || 10, o.marker || 0);
}

function makeDownloadResult(buf, format) {
  const f = format || 'mp3';
  if (f === 'flac') {
    return {
      ok: true,
      buffer: buf,
      bytes: buf.length,
      mime: 'audio/flac',
      format: 'flac',
      extension: '.flac',
      contentType: 'audio/flac',
      finalUrl: 'https://mock.invalid/download/flac',
      statusCode: 200,
      redirects: 0,
      attempts: 1
    };
  }
  return p2.makeDownloadResult(buf, f);
}

function makeMinimaxBaseConfig(overrides) {
  return Object.assign({
    region: 'cn-beijing',
    workspaceId: '',
    modelId: minimax.DEFAULT_MODEL_ID,
    voiceId: 'male-qn-qingse',
    format: 'mp3',
    sampleRate: 32000,
    channel: 1,
    speed: 1,
    vol: 1,
    pitch: 0,
    streaming: false,
    outputFormat: 'hex'
  }, overrides || {});
}

function makeExtraInfo(opts) {
  const o = opts || {};
  function pick(camel, snake, def) {
    if (o[camel] !== undefined) return o[camel];
    if (o[snake] !== undefined) return o[snake];
    return def;
  }
  const info = {
    audio_length: pick('audioLengthMs', 'audio_length', 600),
    audio_sample_rate: pick('audioSampleRate', 'audio_sample_rate', 32000),
    audio_size: pick('audioSize', 'audio_size', 4096),
    audio_format: pick('audioFormat', 'audio_format', 'mp3'),
    audio_channel: pick('audioChannel', 'audio_channel', 1),
    usage_characters: pick('usageCharacters', 'usage_characters', 4),
    word_count: pick('wordCount', 'word_count', 3)
  };
  return info;
}

function makeMinimaxSuccess(opts) {
  const o = opts || {};
  const format = o.format || 'mp3';
  const buf = makeAudioBuffer(format, o);
  const outputFormat = o.outputFormat || 'hex';
  const audioUrl = o.audioUrl || DEFAULT_AUDIO_URL;
  const hex = buf.toString('hex');
  const audio = o.audio !== undefined ? o.audio : (outputFormat === 'url' ? audioUrl : hex);
  const extraInfo = o.omitExtraInfo ? undefined : makeExtraInfo(Object.assign({
    audio_format: format,
    audio_sample_rate: o.audioSampleRate,
    audio_channel: o.audioChannel
  }, o.extraInfo || {}));
  const baseResp = {
    status_code: o.statusCode === undefined ? 0 : o.statusCode,
    status_msg: o.statusMsg || 'success'
  };
  const output = {
    base_resp: baseResp,
    data: { status: o.dataStatus === undefined ? 2 : o.dataStatus, audio: audio }
  };
  if (extraInfo) output.extra_info = extraInfo;
  const bodyObj = {
    request_id: o.requestId || 'req-minimax-mock-1',
    trace_id: o.traceId || 'trace-minimax-mock-1',
    output: output,
    usage: o.usage || { characters: 4 }
  };
  return {
    response: {
      statusCode: o.httpStatus === undefined ? 200 : o.httpStatus,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify(bodyObj), 'utf8'),
      url: audioUrl,
      attempts: 1
    },
    bodyObj: bodyObj,
    audioBuffer: buf,
    format: format,
    audioUrl: audioUrl,
    hex: hex
  };
}

function makeMinimaxErrorResponse(opts) {
  const o = opts || {};
  return {
    statusCode: o.httpStatus === undefined ? 400 : o.httpStatus,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify({
      request_id: o.requestId || 'req-minimax-err-1',
      trace_id: o.traceId || 'trace-minimax-err-1',
      code: o.code || 'InvalidParameter',
      message: o.message || 'mock provider error',
      output: {
        base_resp: {
          status_code: o.statusCode === undefined ? 1042 : o.statusCode,
          status_msg: o.statusMsg || 'mock provider error'
        }
      }
    }), 'utf8'),
    url: 'https://mock.invalid/',
    attempts: 1
  };
}

function makeMinimaxPendingSuccess(opts) {
  const o = opts || {};
  const made = makeMinimaxSuccess(o);
  return {
    response: made.response,
    audioBuffer: made.audioBuffer,
    format: made.format,
    audioUrl: made.audioUrl,
    hex: made.hex
  };
}

function splitHex(hex, parts) {
  const n = Math.max(1, parts || 3);
  const totalBytes = Math.floor(hex.length / 2);
  const per = Math.max(1, Math.floor(totalBytes / n));
  const out = [];
  let bytePos = 0;
  for (let i = 0; i < n && bytePos < totalBytes; i++) {
    const end = (i === n - 1) ? totalBytes : Math.min(totalBytes, bytePos + per);
    out.push(hex.slice(bytePos * 2, end * 2));
    bytePos = end;
  }
  return out;
}

function makeSseEvents(opts) {
  const o = opts || {};
  const format = o.format || 'mp3';
  const buf = makeAudioBuffer(format, o);
  const fullHex = o.audioHex || buf.toString('hex');
  const chunks = o.chunks || splitHex(fullHex, o.parts || 3);
  const requestId = o.requestId || 'req-minimax-sse-1';
  const traceId = o.traceId || 'trace-minimax-sse-1';
  const events = [];
  if (o.errorStatus !== undefined) {
    events.push({
      request_id: requestId,
      trace_id: traceId,
      output: {
        base_resp: { status_code: o.errorStatus, status_msg: o.statusMsg || 'mock sse error' }
      }
    });
    return { events: events, audioBuffer: buf, format: format, chunks: chunks };
  }
  for (const chunk of chunks) {
    events.push({
      request_id: requestId,
      trace_id: traceId,
      output: {
        base_resp: { status_code: 0 },
        data: { status: 1, audio: chunk }
      }
    });
  }
  if (o.omitFinal !== true) {
    const finalAudio = o.excludeAggregatedAudio ? (o.finalAudio !== undefined ? o.finalAudio : '') : fullHex;
    events.push({
      request_id: requestId,
      trace_id: traceId,
      output: {
        base_resp: { status_code: 0 },
        data: { status: 2, audio: finalAudio },
        extra_info: o.omitExtraInfo ? undefined : makeExtraInfo(Object.assign({
          audio_format: format,
          audio_sample_rate: o.audioSampleRate,
          audio_channel: o.audioChannel
        }, o.extraInfo || {}))
      },
      usage: o.usage || { characters: 4 }
    });
    if (events[events.length - 1].output.extra_info === undefined) {
      delete events[events.length - 1].output.extra_info;
    }
  }
  return { events: events, audioBuffer: buf, format: format, chunks: chunks, hex: fullHex };
}

function createMinimaxMockTransport(initialQueue) {
  const queue = (initialQueue || []).slice();
  const calls = { request: [], download: [], sse: [] };
  let current = null;
  return {
    calls: calls,
    push: function (item) { queue.push(item); },
    setQueue: function (items) { queue.length = 0; (items || []).forEach(function (i) { queue.push(i); }); },
    request: async function (opts) {
      calls.request.push(opts);
      const item = queue.shift();
      if (!item) throw new Error('mock minimax transport: unexpected request');
      current = item;
      if (item.hang) return new Promise(function () { /* never settles; timeout/signal handles */ });
      if (item.requestError) throw item.requestError;
      if (typeof item.response === 'function') return item.response(opts);
      return item.response;
    },
    downloadAudio: async function (url, opts) {
      calls.download.push({ url: url, opts: opts });
      const item = current;
      if (!item) throw new Error('mock minimax transport: unexpected download');
      if (item.downloadError) throw item.downloadError;
      if (item.download) return item.download;
      return makeDownloadResult(item.audioBuffer, item.format || 'mp3');
    },
    streamSse: async function (opts) {
      calls.sse.push(opts);
      const item = queue.shift();
      if (!item) throw new Error('mock minimax transport: unexpected streamSse');
      current = item;
      if (item.hang) return new Promise(function () { /* never settles */ });
      if (item.streamError) throw item.streamError;
      return {
        statusCode: item.streamStatus === undefined ? 200 : item.streamStatus,
        headers: { 'content-type': 'text/event-stream' },
        events: item.events || [],
        rawBytes: item.rawBytes || 0,
        url: opts.url,
        attempts: 1
      };
    }
  };
}

module.exports = {
  DEFAULT_AUDIO_URL: DEFAULT_AUDIO_URL,
  makeWav: p2.makeWav,
  makeMp3: p2.makeMp3,
  makeFlac: makeFlac,
  makeAudioBuffer: makeAudioBuffer,
  makeDownloadResult: makeDownloadResult,
  makeMinimaxBaseConfig: makeMinimaxBaseConfig,
  makeExtraInfo: makeExtraInfo,
  makeMinimaxSuccess: makeMinimaxSuccess,
  makeMinimaxErrorResponse: makeMinimaxErrorResponse,
  makeMinimaxPendingSuccess: makeMinimaxPendingSuccess,
  splitHex: splitHex,
  makeSseEvents: makeSseEvents,
  createMinimaxMockTransport: createMinimaxMockTransport
};
