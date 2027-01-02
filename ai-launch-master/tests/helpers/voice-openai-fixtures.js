'use strict';

// OpenAI GPT Realtime mock fixtures. No network, no real credentials and no
// billing: every WebSocket connection and server event is simulated in memory.

const { EventEmitter } = require('events');

const MOCK_OPENAI_KEY = 'mock-openai-gpt-key-0123456789abcdef';

function openaiConfig(overrides) {
  return Object.assign({
    region: 'global',
    workspaceId: '',
    modelId: 'gpt-realtime-2.1-mini',
    voiceId: 'marin',
    format: 'wav',
    sampleRate: 24000,
    speed: 1
  }, overrides || {});
}

function openaiRequest(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: 'openai-gpt',
    modelId: 'gpt-realtime-2.1-mini',
    voiceId: 'marin',
    text: '你好，这是 OpenAI GPT 测试。',
    format: 'wav',
    sampleRate: 24000
  }, overrides || {});
}

function makePcmBytes(length, fill) {
  const len = typeof length === 'number' && length > 0 ? length : 1024;
  return Buffer.alloc(len, typeof fill === 'number' ? fill : 0x11);
}

function makePcmSine(seconds, sampleRate, frequency) {
  const sr = sampleRate || 24000;
  const dur = typeof seconds === 'number' && seconds > 0 ? seconds : 0.5;
  const freq = frequency || 440;
  const samples = Math.round(sr * dur);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const v = Math.round(Math.sin(2 * Math.PI * freq * i / sr) * 0.25 * 32767);
    buf.writeInt16LE(v, i * 2);
  }
  return buf;
}

function createMockWebSocketFactory(options) {
  const o = options || {};
  const requests = [];
  const connections = [];

  function factory(req) {
    const r = req || {};
    requests.push({
      url: r.url,
      headers: Object.assign({}, r.headers || {}),
      timeoutMs: r.timeoutMs,
      signal: r.signal || null
    });
    const index = requests.length - 1;
    const conn = new EventEmitter();
    conn.index = index;
    conn.sent = [];
    conn.closeCalls = [];
    conn.readyState = 'connecting';
    conn.send = function (text) {
      const event = JSON.parse(String(text));
      conn.sent.push(event);
      if (typeof o.onSend === 'function') o.onSend(event, conn, index);
    };
    conn.close = function (code, reason) {
      conn.closeCalls.push({ code: code, reason: reason });
      conn.readyState = 'closed';
    };
    conn.open = function () {
      if (conn.readyState !== 'connecting') return;
      conn.readyState = 'open';
      conn.emit('open');
    };
    conn.receive = function (event) {
      conn.emit('message', typeof event === 'string' ? event : JSON.stringify(event), false);
    };
    conn.receiveRaw = function (raw, isBinary) {
      conn.emit('message', raw, isBinary === true);
    };
    conn.serverClose = function (code, reason) {
      conn.readyState = 'closed';
      conn.emit('close', code, reason);
    };
    conn.serverError = function (err) {
      conn.emit('error', err);
    };
    connections.push(conn);
    if (o.autoOpen !== false) {
      queueMicrotask(function () { conn.open(); });
    }
    return conn;
  }

  factory.requests = requests;
  factory.connections = connections;
  return factory;
}

function sendServerError(conn, spec) {
  if (spec && spec.type === 'error' && spec.error) {
    conn.receive(spec);
    return;
  }
  conn.receive({ type: 'error', event_id: 'evt_mock_error', error: spec || {} });
}

function createOpenAIServerFactory(options) {
  const o = options || {};
  return createMockWebSocketFactory({
    autoOpen: o.autoOpen,
    onSend: function (ev, conn, index) {
      const cfg = Array.isArray(o.connections)
        ? (o.connections[index] || o.connections[o.connections.length - 1] || {})
        : o;
      if (typeof cfg.onEvent === 'function') {
        const handled = cfg.onEvent(ev, conn, index);
        if (handled === false) return;
      }
      if (ev.type === 'session.update') {
        if (cfg.errorOnSessionUpdate) { sendServerError(conn, cfg.errorOnSessionUpdate); return; }
        if (cfg.hang === 'session') return;
        if (cfg.closeOnSessionUpdate) {
          conn.serverClose(cfg.closeOnSessionUpdate.code, cfg.closeOnSessionUpdate.reason || '');
          return;
        }
        conn.receive({ type: 'session.updated', event_id: 'evt_sess_' + index, session: { id: 'sess_mock_' + index, type: 'realtime' } });
        return;
      }
      if (ev.type === 'conversation.item.create') {
        if (cfg.errorOnItemCreate) { sendServerError(conn, cfg.errorOnItemCreate); return; }
        if (cfg.closeOnItemCreate) {
          conn.serverClose(cfg.closeOnItemCreate.code, cfg.closeOnItemCreate.reason || '');
          return;
        }
        return;
      }
      if (ev.type === 'response.create') {
        if (cfg.errorOnResponseCreate) { sendServerError(conn, cfg.errorOnResponseCreate); return; }
        if (cfg.hang === 'response') return;
        if (cfg.closeOnResponseCreate) {
          conn.serverClose(cfg.closeOnResponseCreate.code, cfg.closeOnResponseCreate.reason || '');
          return;
        }
        const rid = cfg.responseId || ('resp_mock_' + index);
        conn.receive({ type: 'response.created', event_id: 'evt_created_' + index, response: { id: rid, status: 'in_progress' } });
        const chunks = Array.isArray(cfg.chunks) ? cfg.chunks : [];
        for (const chunk of chunks) {
          if (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array) {
            conn.receive({
              type: 'response.output_audio.delta',
              event_id: 'evt_delta_' + index,
              response_id: rid,
              output_index: 0,
              content_index: 0,
              delta: Buffer.from(chunk).toString('base64')
            });
          } else if (typeof chunk === 'string') {
            conn.receive({ type: 'response.output_audio.delta', event_id: 'evt_delta_' + index, response_id: rid, delta: chunk });
          } else if (chunk && chunk.event) {
            conn.receive(chunk.event);
          }
        }
        if (cfg.sendOutputAudioDone !== false) {
          conn.receive({ type: 'response.output_audio.done', event_id: 'evt_audio_done_' + index, response_id: rid, output_index: 0, content_index: 0 });
        }
        if (cfg.sendResponseDone !== false) {
          const response = {
            id: rid,
            status: cfg.status || 'completed',
            usage: cfg.usage || { input_tokens: 5, output_tokens: 10, total_tokens: 15 }
          };
          if (cfg.status_details) response.status_details = cfg.status_details;
          if (cfg.responseDoneOverrides) Object.assign(response, cfg.responseDoneOverrides);
          conn.receive({ type: 'response.done', event_id: 'evt_done_' + index, response: response });
        }
      }
    }
  });
}

// Unmasked server frame (RFC 6455) for websocket-client.js tests.
function encodeServerFrame(opcode, payload, fin) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  const first = (fin === false ? 0 : 0x80) | (opcode & 0x0f);
  let header;
  if (data.length < 126) {
    header = Buffer.from([first, data.length]);
  } else if (data.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = first;
    header[1] = 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = first;
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(data.length, 6);
  }
  return Buffer.concat([header, data]);
}

function encodeMaskedServerFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  const mask = Buffer.from([1, 2, 3, 4]);
  const out = Buffer.alloc(2 + 4 + data.length);
  out[0] = 0x80 | (opcode & 0x0f);
  out[1] = 0x80 | data.length;
  mask.copy(out, 2);
  for (let i = 0; i < data.length; i++) out[6 + i] = data[i] ^ mask[i % 4];
  return out;
}

module.exports = {
  MOCK_OPENAI_KEY: MOCK_OPENAI_KEY,
  openaiConfig: openaiConfig,
  openaiRequest: openaiRequest,
  makePcmBytes: makePcmBytes,
  makePcmSine: makePcmSine,
  createMockWebSocketFactory: createMockWebSocketFactory,
  createOpenAIServerFactory: createOpenAIServerFactory,
  encodeServerFrame: encodeServerFrame,
  encodeMaskedServerFrame: encodeMaskedServerFrame
};
