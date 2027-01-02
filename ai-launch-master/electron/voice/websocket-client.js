'use strict';

// Rokit unified voice — minimal main-process WebSocket client (RFC 6455).
//
// The OpenAI Realtime API requires the API key in the Authorization header
// during the WebSocket opening handshake. Standard browser WebSocket APIs do
// not allow custom headers and Node's built-in global WebSocket does not expose
// a portable header option across Electron versions, so this module uses
// Node's https client for the upgrade handshake and implements the small set
// of frame handling needed for JSON text events (plus ping/pong/close and
// fragmented text frames). No per-message compression extension is offered.
//
// Security constraints:
//  - Only wss:// URLs are accepted.
//  - The API key is passed only via the caller-supplied Authorization header;
//    it is never placed in the URL or logged.
//  - Errors never include request headers.

const https = require('https');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

function makeError(message, code, extra) {
  const err = new Error(message);
  err.code = code || 'WS_ERROR';
  if (extra && typeof extra === 'object') {
    for (const k of Object.keys(extra)) err[k] = extra[k];
  }
  return err;
}

function encodeClientFrame(opcode, payload, maskKey) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  const mask = Buffer.isBuffer(maskKey) && maskKey.length === 4 ? maskKey : crypto.randomBytes(4);
  let header;
  if (data.length < 126) {
    header = Buffer.alloc(2);
    header[1] = 0x80 | data.length;
  } else if (data.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 0x80 | 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(data.length, 6);
  }
  header[0] = 0x80 | (opcode & 0x0f); // FIN + opcode
  const masked = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

function createWebSocketConnection(options) {
  const o = options || {};
  const urlString = typeof o.url === 'string' ? o.url : '';
  let url;
  try {
    url = new URL(urlString);
  } catch (_e) {
    throw makeError('Realtime WebSocket URL is invalid', 'WS_INVALID_URL');
  }
  if (url.protocol !== 'wss:') {
    throw makeError('Realtime WebSocket URL must use wss://', 'WS_INVALID_URL');
  }
  const headersIn = o.headers && typeof o.headers === 'object' ? o.headers : {};
  const maxFrameBytes = Number.isInteger(o.maxFrameBytes) && o.maxFrameBytes > 0
    ? o.maxFrameBytes : DEFAULT_MAX_FRAME_BYTES;
  const maxMessageBytes = Number.isInteger(o.maxMessageBytes) && o.maxMessageBytes > 0
    ? o.maxMessageBytes : DEFAULT_MAX_MESSAGE_BYTES;
  const requestFn = typeof o.request === 'function' ? o.request : https.request;
  const signal = o.signal || null;

  const emitter = new EventEmitter();
  let state = 'connecting';
  let handshakeDone = false;
  let socket = null;
  let req = null;
  let buffer = Buffer.alloc(0);
  let fragmentOpcode = null;
  let fragments = [];
  let fragmentBytes = 0;
  let closeSent = false;
  let closedEmitted = false;
  let closeCode = 1006;
  let closeReason = '';
  let connectTimer = null;
  let closeTimer = null;

  function cleanup() {
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    if (signal && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort);
    }
  }

  function finishClose() {
    if (closedEmitted) return;
    closedEmitted = true;
    state = 'closed';
    cleanup();
    if (socket && typeof socket.destroy === 'function') {
      try { socket.destroy(); } catch (_e) { /* ignore */ }
    }
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    emitter.emit('close', closeCode, closeReason);
  }

  function fail(err) {
    if (state === 'closed' || closedEmitted) return;
    state = 'closed';
    closedEmitted = true;
    cleanup();
    if (req && typeof req.destroy === 'function') {
      try { req.destroy(); } catch (_e) { /* ignore */ }
    }
    if (socket && typeof socket.destroy === 'function') {
      try { socket.destroy(); } catch (_e) { /* ignore */ }
    }
    if (emitter.listenerCount('error') > 0) emitter.emit('error', err);
  }

  function onAbort() {
    fail(makeError('WebSocket connection aborted', 'ABORT_ERR', { name: 'AbortError' }));
  }

  function sendFrame(opcode, payload) {
    if (!socket || socket.destroyed) return false;
    try {
      socket.write(encodeClientFrame(opcode, payload));
      return true;
    } catch (e) {
      fail(makeError('WebSocket write failed', e && e.code ? e.code : 'WS_WRITE_FAILED'));
      return false;
    }
  }

  function sendClose(code, reason) {
    if (closeSent) return;
    closeSent = true;
    let payload = Buffer.alloc(0);
    if (typeof code === 'number') {
      const reasonBuf = Buffer.from(String(reason || ''), 'utf8').subarray(0, 123);
      payload = Buffer.alloc(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
    }
    sendFrame(0x8, payload);
  }

  function handleFrame(fin, opcode, payload) {
    if (opcode >= 0x8) {
      if (!fin || payload.length > 125) {
        fail(makeError('Invalid WebSocket control frame', 'WS_PROTOCOL_ERROR'));
        return;
      }
      if (opcode === 0x8) {
        if (payload.length === 1) {
          fail(makeError('Invalid WebSocket close frame', 'WS_PROTOCOL_ERROR'));
          return;
        }
        let code = 1005;
        let reason = '';
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString('utf8');
        }
        closeCode = code;
        closeReason = reason;
        if (!closeSent) sendClose(code === 1005 ? 1000 : code, '');
        if (!closedEmitted) {
          closedEmitted = true;
          state = 'closed';
          cleanup();
          if (socket && typeof socket.end === 'function') {
            try { socket.end(); } catch (_e) { /* ignore */ }
          }
          emitter.emit('close', closeCode, closeReason);
        }
        return;
      }
      if (opcode === 0x9) {
        sendFrame(0xA, payload);
        return;
      }
      if (opcode === 0xA) return;
      fail(makeError('Unsupported WebSocket control opcode', 'WS_PROTOCOL_ERROR'));
      return;
    }

    if (opcode === 0x0) {
      if (fragmentOpcode === null) {
        fail(makeError('Unexpected WebSocket continuation frame', 'WS_PROTOCOL_ERROR'));
        return;
      }
      fragmentBytes += payload.length;
      if (fragmentBytes > maxMessageBytes) {
        fail(makeError('WebSocket message exceeds size limit', 'WS_MESSAGE_TOO_LARGE'));
        return;
      }
      fragments.push(Buffer.from(payload));
      if (!fin) return;
      const full = Buffer.concat(fragments);
      const op = fragmentOpcode;
      fragmentOpcode = null;
      fragments = [];
      fragmentBytes = 0;
      emitMessage(op, full);
      return;
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (fragmentOpcode !== null) {
        fail(makeError('Unexpected WebSocket data frame during fragmentation', 'WS_PROTOCOL_ERROR'));
        return;
      }
      if (fin) {
        emitMessage(opcode, Buffer.from(payload));
      } else {
        fragmentOpcode = opcode;
        fragments = [Buffer.from(payload)];
        fragmentBytes = payload.length;
        if (fragmentBytes > maxMessageBytes) {
          fail(makeError('WebSocket message exceeds size limit', 'WS_MESSAGE_TOO_LARGE'));
        }
      }
      return;
    }

    fail(makeError('Unsupported WebSocket data opcode', 'WS_PROTOCOL_ERROR'));
  }

  function emitMessage(opcode, payload) {
    if (opcode === 0x1) emitter.emit('message', payload.toString('utf8'), false);
    else emitter.emit('message', payload, true);
  }

  function parseFrames() {
    while (state !== 'closed' && buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (rsv !== 0) {
        fail(makeError('WebSocket RSV bits are not supported', 'WS_PROTOCOL_ERROR'));
        return;
      }
      if (masked) {
        fail(makeError('Server WebSocket frames must not be masked', 'WS_PROTOCOL_ERROR'));
        return;
      }
      if (len === 126) {
        if (buffer.length < 4) return;
        len = buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buffer.length < 10) return;
        const big = buffer.readBigUInt64BE(2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
          fail(makeError('WebSocket frame length is too large', 'WS_FRAME_TOO_LARGE'));
          return;
        }
        len = Number(big);
        offset = 10;
      }
      if (len > maxFrameBytes) {
        fail(makeError('WebSocket frame exceeds size limit', 'WS_FRAME_TOO_LARGE'));
        return;
      }
      if (buffer.length < offset + len) return;
      const payload = buffer.subarray(offset, offset + len);
      buffer = buffer.subarray(offset + len);
      handleFrame(fin, opcode, payload);
    }
  }

  function onSocketData(chunk) {
    if (state === 'closed') return;
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);
    parseFrames();
  }

  function onSocketError(err) {
    if (state === 'closed' || closedEmitted) return;
    fail(makeError('WebSocket socket error', (err && err.code) || 'WS_SOCKET_ERROR'));
  }

  function onSocketClose() {
    if (state === 'closed' || closedEmitted) return;
    state = 'closed';
    closedEmitted = true;
    cleanup();
    emitter.emit('close', closeCode, closeReason);
  }

  function onResponse(res) {
    if (state === 'closed') return;
    const chunks = [];
    let total = 0;
    res.on('data', function (chunk) {
      if (total >= 64 * 1024) return;
      const b = Buffer.from(chunk);
      const remain = 64 * 1024 - total;
      chunks.push(b.length > remain ? b.subarray(0, remain) : b);
      total += Math.min(b.length, remain);
    });
    res.on('end', function () {
      fail(makeError('WebSocket handshake rejected with HTTP ' + res.statusCode, 'WS_HANDSHAKE_REJECTED', {
        httpStatus: res.statusCode,
        headers: res.headers || {},
        body: Buffer.concat(chunks)
      }));
    });
    res.on('error', function () {
      fail(makeError('WebSocket handshake rejected with HTTP ' + res.statusCode, 'WS_HANDSHAKE_REJECTED', {
        httpStatus: res.statusCode,
        headers: res.headers || {},
        body: Buffer.concat(chunks)
      }));
    });
  }

  function onUpgrade(res, sock, head) {
    if (state === 'closed') {
      try { sock.destroy(); } catch (_e) { /* ignore */ }
      return;
    }
    const status = res && res.statusCode;
    const headers = (res && res.headers) || {};
    const accept = headers['sec-websocket-accept'] || headers['Sec-WebSocket-Accept'];
    const expected = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    if (status !== 101 || accept !== expected) {
      try { sock.destroy(); } catch (_e) { /* ignore */ }
      fail(makeError('Invalid WebSocket upgrade response', 'WS_HANDSHAKE_INVALID', {
        httpStatus: status || null
      }));
      return;
    }
    handshakeDone = true;
    socket = sock;
    state = 'open';
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    if (socket && typeof socket.setNoDelay === 'function') {
      try { socket.setNoDelay(true); } catch (_e) { /* ignore */ }
    }
    socket.on('data', onSocketData);
    socket.on('error', onSocketError);
    socket.on('close', onSocketClose);
    emitter.emit('open');
    if (head && head.length > 0 && state !== 'closed') onSocketData(head);
  }

  const key = crypto.randomBytes(16).toString('base64');
  const handshakeHeaders = Object.assign({
    'Host': url.host,
    'Upgrade': 'websocket',
    'Connection': 'Upgrade',
    'Sec-WebSocket-Key': key,
    'Sec-WebSocket-Version': '13'
  }, headersIn);

  const connection = {
    url: urlString,
    get readyState() { return state; },
    on: function (event, listener) { emitter.on(event, listener); return connection; },
    once: function (event, listener) { emitter.once(event, listener); return connection; },
    off: function (event, listener) { emitter.removeListener(event, listener); return connection; },
    removeListener: function (event, listener) { emitter.removeListener(event, listener); return connection; },
    send: function (text) {
      if (state !== 'open' || !socket) {
        throw makeError('WebSocket is not open', 'WS_NOT_OPEN');
      }
      sendFrame(0x1, Buffer.from(String(text), 'utf8'));
    },
    close: function (code, reason) {
      if (state === 'closed' || closedEmitted) return;
      state = 'closing';
      sendClose(typeof code === 'number' ? code : 1000, reason || '');
      cleanup();
      if (req && !handshakeDone && typeof req.destroy === 'function') {
        try { req.destroy(); } catch (_e) { /* ignore */ }
      }
      if (socket) {
        try { socket.end(); } catch (_e) { /* ignore */ }
        closeTimer = setTimeout(function () {
          try { socket.destroy(); } catch (_e) { /* ignore */ }
        }, 500);
        if (closeTimer && typeof closeTimer.unref === 'function') closeTimer.unref();
      }
    }
  };

  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) {
      process.nextTick(function () { onAbort(); });
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  if (typeof o.timeoutMs === 'number' && o.timeoutMs > 0 && !(signal && signal.aborted)) {
    connectTimer = setTimeout(function () {
      fail(makeError('WebSocket opening handshake timed out', 'ETIMEDOUT'));
    }, o.timeoutMs);
    if (connectTimer && typeof connectTimer.unref === 'function') connectTimer.unref();
  }

  try {
    req = requestFn({
      protocol: 'https:',
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: 'GET',
      headers: handshakeHeaders
    });
    req.on('upgrade', onUpgrade);
    req.on('response', onResponse);
    req.on('error', function (err) {
      if (state === 'closed' || closedEmitted) return;
      fail(makeError('WebSocket connection failed', (err && err.code) || 'WS_CONNECT_FAILED'));
    });
    req.end();
  } catch (e) {
    process.nextTick(function () {
      fail(makeError('WebSocket connection setup failed', (e && e.code) || 'WS_CONNECT_FAILED'));
    });
  }

  return connection;
}

module.exports = {
  WS_GUID: WS_GUID,
  encodeClientFrame: encodeClientFrame,
  createWebSocketConnection: createWebSocketConnection
};
