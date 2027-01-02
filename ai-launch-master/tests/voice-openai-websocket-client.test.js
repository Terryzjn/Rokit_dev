'use strict';

// Main-process RFC6455 WebSocket client tests. Uses a fake https.request and
// fake sockets only; no network connection is ever opened.

const { EventEmitter } = require('events');
const crypto = require('crypto');
const ws = require('../electron/voice/websocket-client');
const fx = require('./helpers/voice-openai-fixtures');

function createHarness() {
  const requests = [];
  const sockets = [];
  function requestFn(options) {
    const req = new EventEmitter();
    req.options = options;
    req.ended = false;
    req.destroyed = false;
    req.end = function () { req.ended = true; };
    req.destroy = function () { req.destroyed = true; };
    requests.push(req);
    return req;
  }
  function attachSocket(req) {
    const sock = new EventEmitter();
    sock.written = [];
    sock.destroyed = false;
    sock.ended = false;
    sock.write = function (buf) { sock.written.push(Buffer.from(buf)); return true; };
    sock.end = function () { sock.ended = true; };
    sock.destroy = function () { sock.destroyed = true; };
    sock.setNoDelay = function (v) { sock.noDelay = v; };
    sock._req = req;
    sockets.push(sock);
    return sock;
  }
  function acceptFor(req, override) {
    if (override) return override;
    const key = req.options.headers['Sec-WebSocket-Key'];
    return crypto.createHash('sha1').update(key + ws.WS_GUID).digest('base64');
  }
  return { requestFn: requestFn, requests: requests, sockets: sockets, attachSocket: attachSocket, acceptFor: acceptFor };
}

function decodeClientFrame(buf) {
  const b0 = buf[0];
  const b1 = buf[1];
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let offset = 2;
  if (len === 126) { len = buf.readUInt16BE(2); offset = 4; }
  let mask = null;
  if (masked) { mask = buf.subarray(offset, offset + 4); offset += 4; }
  const payload = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    payload[i] = masked ? buf[offset + i] ^ mask[i % 4] : buf[offset + i];
  }
  return { fin: (b0 & 0x80) !== 0, opcode: opcode, masked: masked, payload: payload };
}

function nextTick() {
  return new Promise(function (resolve) { setTimeout(resolve, 0); });
}

async function openHarness(url, opts) {
  const h = createHarness();
  const conn = ws.createWebSocketConnection(Object.assign({
    url: url || 'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini',
    headers: { Authorization: 'Bearer mock-ws-key' },
    request: h.requestFn
  }, opts || {}));
  const req = h.requests[0];
  const sock = h.attachSocket(req);
  const opened = new Promise(function (resolve) { conn.once('open', resolve); });
  req.emit('upgrade', {
    statusCode: 101,
    headers: { 'sec-websocket-accept': h.acceptFor(req) }
  }, sock, Buffer.alloc(0));
  await opened;
  return { h: h, conn: conn, req: req, sock: sock };
}

describe('OpenAI GPT Realtime · main-process WebSocket client', function () {
  it('rejects non-wss URLs before requesting', function () {
    const h = createHarness();
    for (const url of ['ws://api.openai.com/v1/realtime', 'https://api.openai.com/v1/realtime', 'not-a-url']) {
      let err = null;
      try {
        ws.createWebSocketConnection({ url: url, request: h.requestFn });
      } catch (e) { err = e; }
      expect(err, url).toBeTruthy();
      expect(err.code).toBe('WS_INVALID_URL');
    }
    expect(h.requests.length).toBe(0);
  });

  it('sends a wss upgrade handshake with Authorization header and query, then opens on valid 101 accept', async function () {
    const h = createHarness();
    const conn = ws.createWebSocketConnection({
      url: 'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini',
      headers: { Authorization: 'Bearer mock-ws-key' },
      request: h.requestFn
    });
    expect(h.requests.length).toBe(1);
    const req = h.requests[0];
    const opts = req.options;
    expect(opts.method).toBe('GET');
    expect(opts.hostname).toBe('api.openai.com');
    expect(opts.port).toBe(443);
    expect(opts.path).toBe('/v1/realtime?model=gpt-realtime-2.1-mini');
    expect(opts.headers.Authorization).toBe('Bearer mock-ws-key');
    expect(opts.headers.Upgrade).toBe('websocket');
    expect(opts.headers.Connection).toBe('Upgrade');
    expect(opts.headers['Sec-WebSocket-Version']).toBe('13');
    expect(typeof opts.headers['Sec-WebSocket-Key']).toBe('string');
    expect(opts.headers['Sec-WebSocket-Key'].length).toBeGreaterThan(10);
    expect(req.ended).toBe(true);

    const sock = h.attachSocket(req);
    const opened = new Promise(function (resolve) { conn.once('open', resolve); });
    req.emit('upgrade', {
      statusCode: 101,
      headers: { 'Sec-WebSocket-Accept': h.acceptFor(req) }
    }, sock, Buffer.alloc(0));
    await opened;
    expect(conn.readyState).toBe('open');
    expect(sock.noDelay).toBe(true);

    conn.send('{"type":"session.update"}');
    expect(sock.written.length).toBe(1);
    const frame = decodeClientFrame(sock.written[0]);
    expect(frame.fin).toBe(true);
    expect(frame.opcode).toBe(1);
    expect(frame.masked).toBe(true);
    expect(frame.payload.toString('utf8')).toBe('{"type":"session.update"}');

    let closeArgs = null;
    conn.once('close', function (code, reason) { closeArgs = { code: code, reason: reason }; });
    conn.close(1000, 'done');
    expect(conn.readyState).toBe('closing');
    const closeFrame = decodeClientFrame(sock.written[sock.written.length - 1]);
    expect(closeFrame.opcode).toBe(8);
    expect(closeFrame.masked).toBe(true);
    expect(closeFrame.payload.readUInt16BE(0)).toBe(1000);
    expect(sock.ended).toBe(true);
    expect(closeArgs).toBe(null);
  });

  it('parses text, binary, fragmented, chunked, ping and close frames', async function () {
    const opened = await openHarness();
    const conn = opened.conn;
    const sock = opened.sock;
    const messages = [];
    const closes = [];
    conn.on('message', function (data, isBinary) { messages.push({ data: data, isBinary: isBinary }); });
    conn.on('close', function (code, reason) { closes.push({ code: code, reason: reason }); });

    // Partial network chunks reassemble into one frame.
    const textFrame = fx.encodeServerFrame(1, Buffer.from('{"type":"session.created"}', 'utf8'));
    sock.emit('data', textFrame.subarray(0, 5));
    sock.emit('data', textFrame.subarray(5));
    expect(messages.length).toBe(1);
    expect(messages[0]).toEqual({ data: '{"type":"session.created"}', isBinary: false });

    // Binary message.
    sock.emit('data', fx.encodeServerFrame(2, Buffer.from([1, 2, 3])));
    expect(messages.length).toBe(2);
    expect(messages[1].isBinary).toBe(true);
    expect(Buffer.isBuffer(messages[1].data)).toBe(true);
    expect(messages[1].data.equals(Buffer.from([1, 2, 3]))).toBe(true);

    // Fragmented text message with continuation frames.
    const frag = Buffer.concat([
      fx.encodeServerFrame(1, Buffer.from('part1', 'utf8'), false),
      fx.encodeServerFrame(0, Buffer.from('part2', 'utf8'), false),
      fx.encodeServerFrame(0, Buffer.from('part3', 'utf8'), true)
    ]);
    sock.emit('data', frag);
    expect(messages.length).toBe(3);
    expect(messages[2]).toEqual({ data: 'part1part2part3', isBinary: false });

    // Ping -> masked pong with the same payload.
    sock.emit('data', fx.encodeServerFrame(9, Buffer.from('ping-data', 'utf8')));
    const pong = decodeClientFrame(sock.written[sock.written.length - 1]);
    expect(pong.opcode).toBe(10);
    expect(pong.masked).toBe(true);
    expect(pong.payload.toString('utf8')).toBe('ping-data');

    // Server close frame -> close event and close reply.
    const closePayload = Buffer.alloc(2 + 3);
    closePayload.writeUInt16BE(1000, 0);
    closePayload.write('bye', 2, 'ascii');
    sock.emit('data', fx.encodeServerFrame(8, closePayload));
    expect(closes).toEqual([{ code: 1000, reason: 'bye' }]);
    expect(conn.readyState).toBe('closed');
    expect(sock.written.length).toBe(2);
    const reply = decodeClientFrame(sock.written[1]);
    expect(reply.opcode).toBe(8);
    expect(reply.payload.readUInt16BE(0)).toBe(1000);
    expect(sock.ended).toBe(true);
    // Further data after close is ignored.
    sock.emit('data', textFrame);
    expect(messages.length).toBe(3);
  });

  it('rejects invalid upgrade accept responses and HTTP handshake rejections', async function () {
    const h = createHarness();
    const badAccept = ws.createWebSocketConnection({
      url: 'wss://api.openai.com/v1/realtime', request: h.requestFn
    });
    const req1 = h.requests[0];
    const sock1 = h.attachSocket(req1);
    const err1P = new Promise(function (resolve) { badAccept.once('error', resolve); });
    req1.emit('upgrade', {
      statusCode: 101, headers: { 'sec-websocket-accept': 'wrong-accept-value' }
    }, sock1, Buffer.alloc(0));
    const err1 = await err1P;
    expect(err1.code).toBe('WS_HANDSHAKE_INVALID');
    expect(err1.httpStatus).toBe(101);
    expect(sock1.destroyed).toBe(true);

    const rejected = ws.createWebSocketConnection({
      url: 'wss://api.openai.com/v1/realtime', request: h.requestFn
    });
    const req2 = h.requests[1];
    const err2P = new Promise(function (resolve) { rejected.once('error', resolve); });
    const res = new EventEmitter();
    res.statusCode = 401;
    res.headers = { 'content-type': 'application/json' };
    req2.emit('response', res);
    res.emit('data', Buffer.from('{"error":"unauthorized"}', 'utf8'));
    res.emit('end');
    const err2 = await err2P;
    expect(err2.code).toBe('WS_HANDSHAKE_REJECTED');
    expect(err2.httpStatus).toBe(401);
    expect(err2.body.toString('utf8')).toContain('unauthorized');
  });

  it('enforces frame/message limits and rejects protocol violations', async function () {
    const tooBig = await openHarness(undefined, { maxFrameBytes: 8 });
    const e1P = new Promise(function (resolve) { tooBig.conn.once('error', resolve); });
    tooBig.sock.emit('data', fx.encodeServerFrame(1, Buffer.from('0123456789', 'utf8')));
    const e1 = await e1P;
    expect(e1.code).toBe('WS_FRAME_TOO_LARGE');

    const masked = await openHarness();
    const e2P = new Promise(function (resolve) { masked.conn.once('error', resolve); });
    masked.sock.emit('data', fx.encodeMaskedServerFrame(1, Buffer.from('{}', 'utf8')));
    const e2 = await e2P;
    expect(e2.code).toBe('WS_PROTOCOL_ERROR');

    const rsv = await openHarness();
    const e3P = new Promise(function (resolve) { rsv.conn.once('error', resolve); });
    rsv.sock.emit('data', Buffer.from([0xC1, 0x02, 0x7B, 0x7D]));
    const e3 = await e3P;
    expect(e3.code).toBe('WS_PROTOCOL_ERROR');

    const orphan = await openHarness();
    const e4P = new Promise(function (resolve) { orphan.conn.once('error', resolve); });
    orphan.sock.emit('data', fx.encodeServerFrame(0, Buffer.from('x')));
    const e4 = await e4P;
    expect(e4.code).toBe('WS_PROTOCOL_ERROR');

    const notOpen = await openHarness();
    const closed = await openHarness();
    closed.sock.emit('data', fx.encodeServerFrame(8, Buffer.alloc(0)));
    let sendErr = null;
    try { closed.conn.send('x'); } catch (e) { sendErr = e; }
    expect(sendErr.code).toBe('WS_NOT_OPEN');
    expect(notOpen.conn.readyState).toBe('open');
  });

  it('handles opening handshake timeout and AbortSignal', async function () {
    const h = createHarness();
    const conn = ws.createWebSocketConnection({
      url: 'wss://api.openai.com/v1/realtime',
      request: h.requestFn,
      timeoutMs: 20
    });
    const err = await new Promise(function (resolve) { conn.once('error', resolve); });
    expect(err.code).toBe('ETIMEDOUT');
    expect(h.requests[0].destroyed).toBe(true);

    const preController = new AbortController();
    preController.abort();
    const pre = ws.createWebSocketConnection({
      url: 'wss://api.openai.com/v1/realtime',
      request: h.requestFn,
      signal: preController.signal
    });
    const preErr = await new Promise(function (resolve) { pre.once('error', resolve); });
    expect(preErr.code).toBe('ABORT_ERR');
    expect(preErr.name).toBe('AbortError');

    const liveController = new AbortController();
    const live = ws.createWebSocketConnection({
      url: 'wss://api.openai.com/v1/realtime',
      request: h.requestFn,
      signal: liveController.signal
    });
    const liveErrP = new Promise(function (resolve) { live.once('error', resolve); });
    liveController.abort();
    const liveErr = await liveErrP;
    expect(liveErr.code).toBe('ABORT_ERR');
    await nextTick();
  });
});
