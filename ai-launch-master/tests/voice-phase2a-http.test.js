'use strict';

const http = require('http');
const {
  createHttpClient,
  sanitizeHeadersForLog,
  isSensitiveHeader,
  validateExternalUrl,
  isPrivateAddress,
  parseRetryAfter
} = require('../electron/voice/http-client');

function makeWav(dataBytes) {
  const n = dataBytes || 100;
  const buf = Buffer.alloc(44 + n);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(22050, 24);
  buf.writeUInt32LE(44100, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n, 40);
  return buf;
}

const servers = [];
function startServer(handler) {
  return new Promise(function (resolve) {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', function () {
      const port = server.address().port;
      resolve({ server: server, port: port, url: 'http://127.0.0.1:' + port });
    });
  });
}
function closeServers() {
  return Promise.all(servers.map(function (s) {
    return new Promise(function (resolve) {
      try { if (typeof s.closeAllConnections === 'function') s.closeAllConnections(); } catch (_e) { /* ignore */ }
      s.close(function () { resolve(); });
    });
  })).then(function () { servers.length = 0; });
}

function loopbackClient(opts) {
  return createHttpClient(Object.assign({
    isBlockedAddress: function () { return false; },
    timeoutMs: 2000,
    maxRetries: 0,
    retryBaseDelayMs: 1
  }, opts || {}));
}

describe('Phase 2A HTTP infrastructure and safe audio download', () => {
  afterEach(async function () {
    await closeServers();
  });

  it('performs a generic request without imposing a provider protocol', async function () {
    const srv = await startServer(function (req, res) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ method: req.method, url: req.url, body: '' }));
    });
    const client = loopbackClient();
    const res = await client.request({ url: srv.url + '/v1/custom', method: 'GET' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body.toString('utf8')).url).toBe('/v1/custom');
    expect(res.attempts).toBe(1);
  });

  it('enforces request timeout', async function () {
    const srv = await startServer(function (req, res) {
      setTimeout(function () { try { res.end('late'); } catch (_e) { /* ignore */ } }, 400);
    });
    const client = loopbackClient({ timeoutMs: 60 });
    const started = Date.now();
    await expect(client.request({ url: srv.url + '/slow' })).rejects.toMatchObject({ code: 'timeout', retryable: true });
    expect(Date.now() - started).toBeLessThan(350);
  });

  it('supports cancellation with AbortSignal', async function () {
    const srv = await startServer(function (req, res) {
      setTimeout(function () { try { res.end('late'); } catch (_e) { /* ignore */ } }, 500);
    });
    const client = loopbackClient({ timeoutMs: 2000 });
    const controller = new AbortController();
    setTimeout(function () { controller.abort(); }, 30);
    await expect(client.request({ url: srv.url + '/slow', signal: controller.signal }))
      .rejects.toMatchObject({ code: 'cancelled', retryable: false });
  });

  it('maps HTTP status codes to unified voice errors', async function () {
    const srv = await startServer(function (req, res) {
      if (req.url === '/401') { res.writeHead(401); res.end(); return; }
      if (req.url === '/404') { res.writeHead(404); res.end(); return; }
      if (req.url === '/429') { res.writeHead(429, { 'Retry-After': '1' }); res.end(); return; }
      if (req.url === '/500') { res.writeHead(500); res.end(); return; }
      res.writeHead(200); res.end('ok');
    });
    const client = loopbackClient();
    await expect(client.request({ url: srv.url + '/401' })).rejects.toMatchObject({ code: 'auth_failed' });
    await expect(client.request({ url: srv.url + '/404' })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(client.request({ url: srv.url + '/500' })).rejects.toMatchObject({ code: 'server_error' });
    let rateErr = null;
    try { await client.request({ url: srv.url + '/429' }); } catch (e) { rateErr = e; }
    expect(rateErr.code).toBe('rate_limited');
    expect(rateErr.retryable).toBe(true);
    expect(rateErr.retryAfterMs).toBe(1000);
    expect(parseRetryAfter('0')).toBe(0);
    expect(parseRetryAfter('not-a-date')).toBeNull();
  });

  it('retries retryable failures with a bounded attempt count, but not auth failures', async function () {
    let calls = 0;
    let authCalls = 0;
    const srv = await startServer(function (req, res) {
      if (req.url === '/flaky') {
        calls += 1;
        if (calls === 1) { res.writeHead(500); res.end('fail'); return; }
        res.writeHead(200); res.end('ok');
        return;
      }
      if (req.url === '/auth') {
        authCalls += 1;
        res.writeHead(401); res.end('no');
        return;
      }
      res.writeHead(200); res.end('ok');
    });
    const client = loopbackClient({ maxRetries: 1, retryBaseDelayMs: 1 });
    const res = await client.request({ url: srv.url + '/flaky' });
    expect(res.body.toString('utf8')).toBe('ok');
    expect(res.attempts).toBe(2);
    expect(calls).toBe(2);
    await expect(client.request({ url: srv.url + '/auth' })).rejects.toMatchObject({ code: 'auth_failed' });
    expect(authCalls).toBe(1);
  });

  it('enforces maximum response size', async function () {
    const srv = await startServer(function (req, res) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.alloc(200, 0x41));
    });
    const client = loopbackClient({ maxResponseBytes: 50 });
    await expect(client.request({ url: srv.url + '/big' }))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'response-too-large' });
  });

  it('never logs Authorization or raw sensitive header values', async function () {
    const events = [];
    const logger = { info: function () { events.push(JSON.stringify(Array.prototype.slice.call(arguments))); } };
    const srv = await startServer(function (req, res) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
    const client = loopbackClient({ logger: logger });
    const secret = 'Bearer SUPER-SECRET-TOKEN-98765';
    await client.request({
      url: srv.url + '/headers',
      headers: { Authorization: secret, Cookie: 'session=SECRETCOOKIE', 'X-Api-Key': 'KEY-SECRET', 'Content-Type': 'text/plain' }
    });
    const joined = events.join('\n');
    expect(events.length).toBeGreaterThan(0);
    expect(joined).not.toContain('SUPER-SECRET-TOKEN');
    expect(joined).not.toContain('SECRETCOOKIE');
    expect(joined).not.toContain('KEY-SECRET');
    expect(joined).toContain('[REDACTED]');

    expect(isSensitiveHeader('Authorization')).toBe(true);
    expect(isSensitiveHeader('Cookie')).toBe(true);
    expect(isSensitiveHeader('Content-Type')).toBe(false);
    const sanitized = sanitizeHeadersForLog({ Authorization: 'Bearer x', 'Content-Type': 'audio/wav' });
    expect(sanitized.Authorization).toBe('[REDACTED]');
    expect(sanitized['Content-Type']).toBe('audio/wav');
  });

  it('downloads a validated audio file and reports actual format metadata', async function () {
    const wav = makeWav(120);
    const srv = await startServer(function (req, res) {
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': String(wav.length) });
      res.end(wav);
    });
    const client = loopbackClient();
    const r = await client.downloadAudio(srv.url + '/a.wav');
    expect(r.ok).toBe(true);
    expect(r.format).toBe('wav');
    expect(r.mime).toBe('audio/wav');
    expect(r.extension).toBe('.wav');
    expect(r.bytes).toBe(wav.length);
    expect(Buffer.compare(r.buffer, wav)).toBe(0);
    expect(r.finalUrl).toBe(srv.url + '/a.wav');
  });

  it('refuses credential headers and URL credentials on external audio downloads', async function () {
    let hits = 0;
    const srv = await startServer(function (req, res) { hits += 1; res.writeHead(200); res.end(); });
    const client = loopbackClient();
    for (const headerName of ['Authorization', 'Cookie', 'X-Api-Key', 'Proxy-Authorization']) {
      const headers = {};
      headers[headerName] = 'secret-value';
      await expect(client.downloadAudio(srv.url + '/a.wav', { headers: headers }))
        .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'credentials-not-allowed' });
    }
    expect(hits).toBe(0);
    expect(function () { validateExternalUrl('http://user:pass@example.test/a.wav'); })
      .toThrow(expect.objectContaining({ providerCode: 'url-credentials-not-allowed' }));
    expect(function () { validateExternalUrl('ftp://example.test/a.wav'); })
      .toThrow(expect.objectContaining({ providerCode: 'unsupported-url-protocol' }));
    expect(function () { validateExternalUrl('data:audio/wav;base64,AAAA'); })
      .toThrow(expect.objectContaining({ code: 'invalid_request' }));
  });

  it('blocks private, loopback, link-local and internal destinations (SSRF)', async function () {
    let hits = 0;
    const srv = await startServer(function (req, res) { hits += 1; res.writeHead(200); res.end(makeWav(44)); });
    const client = createHttpClient({ timeoutMs: 1000, maxRetries: 0 });
    const urls = [
      'http://127.0.0.1:' + srv.port + '/a.wav',
      'http://localhost:' + srv.port + '/a.wav',
      'http://10.0.0.1/a.wav',
      'http://172.16.0.1/a.wav',
      'http://192.168.1.1/a.wav',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/a.wav',
      'http://0.0.0.0/a.wav',
      'http://100.64.0.1/a.wav'
    ];
    for (const url of urls) {
      await expect(client.downloadAudio(url)).rejects.toMatchObject({
        code: 'invalid_request', providerCode: 'ssrf-blocked'
      });
    }
    expect(hits).toBe(0);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    expect(isPrivateAddress('127.0.0.1')).toBe(true);
    expect(isPrivateAddress('169.254.169.254')).toBe(true);
    expect(isPrivateAddress('::1')).toBe(true);
    expect(isPrivateAddress('fe80::1')).toBe(true);
    expect(isPrivateAddress('fd00::1')).toBe(true);
    expect(isPrivateAddress('::ffff:127.0.0.1')).toBe(true);
  });

  it('blocks hostnames that resolve to private addresses and pins public resolutions', async function () {
    const lookups = [];
    const privateClient = createHttpClient({
      timeoutMs: 1000,
      maxRetries: 0,
      dnsLookup: async function (host) {
        lookups.push(host);
        return [{ address: '10.0.0.5', family: 4 }];
      }
    });
    await expect(privateClient.downloadAudio('http://evil.example/a.wav'))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'ssrf-blocked' });
    expect(lookups).toContain('evil.example');

    const mixedClient = createHttpClient({
      timeoutMs: 1000,
      maxRetries: 0,
      dnsLookup: async function () {
        return [{ address: '93.184.216.34', family: 4 }, { address: '192.168.0.5', family: 4 }];
      }
    });
    await expect(mixedClient.downloadAudio('http://mixed.example/a.wav'))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'ssrf-blocked' });

    // Pinned resolution: hostname resolves to loopback via injected DNS and
    // the connection still targets that resolved address (Host preserved).
    let seenHost = null;
    const wav = makeWav(80);
    const srv = await startServer(function (req, res) {
      seenHost = req.headers.host;
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.end(wav);
    });
    const pinnedClient = createHttpClient({
      timeoutMs: 1000,
      maxRetries: 0,
      isBlockedAddress: function () { return false; },
      dnsLookup: async function () { return [{ address: '127.0.0.1', family: 4 }]; }
    });
    const r = await pinnedClient.downloadAudio('http://pinned.example:' + srv.port + '/a.wav');
    expect(r.ok).toBe(true);
    expect(seenHost).toBe('pinned.example:' + srv.port);
  });

  it('re-validates redirects and refuses redirects to private destinations', async function () {
    const srv = await startServer(function (req, res) {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/secret' });
      res.end();
    });
    const client = createHttpClient({
      timeoutMs: 1000,
      maxRetries: 0,
      isBlockedAddress: function (ip) { return ip === '169.254.169.254'; }
    });
    await expect(client.downloadAudio(srv.url + '/redirect'))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'ssrf-blocked' });

    const srv2 = await startServer(function (req, res) {
      res.writeHead(302, { Location: 'http://localhost:' + srv.port + '/x' });
      res.end();
    });
    await expect(client.downloadAudio(srv2.url + '/redirect'))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'ssrf-blocked' });

    const srv3 = await startServer(function (req, res) {
      res.writeHead(302, { Location: 'http://user:pass@127.0.0.1:' + srv.port + '/x' });
      res.end();
    });
    const allowLoop = loopbackClient();
    await expect(allowLoop.downloadAudio(srv3.url + '/redirect'))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'url-credentials-not-allowed' });
  });

  it('follows safe relative/cross-origin redirects, drops custom headers cross-origin and enforces maxRedirects', async function () {
    const wav = makeWav(60);
    const serverBHeaders = [];
    const serverB = await startServer(function (req, res) {
      serverBHeaders.push(req.headers);
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.end(wav);
    });
    const srv = await startServer(function (req, res) {
      if (req.url === '/start') { res.writeHead(302, { Location: '/audio.wav' }); res.end(); return; }
      if (req.url === '/cross') { res.writeHead(302, { Location: serverB.url + '/audio.wav' }); res.end(); return; }
      if (req.url === '/loop') { res.writeHead(302, { Location: '/loop' }); res.end(); return; }
      if (req.url === '/audio.wav') { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(wav); return; }
      res.writeHead(404); res.end();
    });
    const client = loopbackClient();
    const r1 = await client.downloadAudio(srv.url + '/start');
    expect(r1.ok).toBe(true);
    expect(r1.redirects).toBe(1);
    expect(r1.finalUrl).toBe(srv.url + '/audio.wav');

    const r2 = await client.downloadAudio(srv.url + '/cross', { headers: { 'X-Custom': 'value' } });
    expect(r2.ok).toBe(true);
    expect(r2.finalUrl).toBe(serverB.url + '/audio.wav');
    expect(serverBHeaders[0]['x-custom']).toBeUndefined();

    const strict = loopbackClient({ maxRedirects: 0 });
    await expect(strict.downloadAudio(srv.url + '/start'))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'too-many-redirects' });
    const loopStrict = loopbackClient({ maxRedirects: 2 });
    await expect(loopStrict.downloadAudio(srv.url + '/loop'))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'too-many-redirects' });
  });

  it('enforces audio download size and timeout limits', async function () {
    const wav = makeWav(200);
    const srv = await startServer(function (req, res) {
      if (req.url === '/big') {
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': String(wav.length) });
        res.end(wav);
        return;
      }
      if (req.url === '/big-chunked') {
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        res.write(wav.slice(0, 100));
        res.end(wav.slice(100));
        return;
      }
      if (req.url === '/slow') {
        setTimeout(function () { try { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(makeWav(20)); } catch (_e) { /* ignore */ } }, 400);
        return;
      }
      res.writeHead(404); res.end();
    });
    const client = loopbackClient({ maxDownloadBytes: 80, timeoutMs: 60 });
    await expect(client.downloadAudio(srv.url + '/big'))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'response-too-large' });
    await expect(client.downloadAudio(srv.url + '/big-chunked'))
      .rejects.toMatchObject({ code: 'invalid_request', providerCode: 'response-too-large' });
    await expect(client.downloadAudio(srv.url + '/slow'))
      .rejects.toMatchObject({ code: 'timeout' });
  });

  it('validates downloaded content type and audio bytes', async function () {
    const wav = makeWav(80);
    const srv = await startServer(function (req, res) {
      if (req.url === '/html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>nope</html>'); return; }
      if (req.url === '/mismatch') { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(wav); return; }
      if (req.url === '/garbage') { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(Buffer.from('garbage bytes that are not audio')); return; }
      if (req.url === '/octet-garbage') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.end(Buffer.from('not audio')); return; }
      if (req.url === '/octet-wav') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.end(wav); return; }
      res.writeHead(404); res.end();
    });
    const client = loopbackClient();
    await expect(client.downloadAudio(srv.url + '/html'))
      .rejects.toMatchObject({ code: 'protocol_error', providerCode: 'unsupported-content-type' });
    await expect(client.downloadAudio(srv.url + '/mismatch'))
      .rejects.toMatchObject({ code: 'protocol_error', providerCode: 'content-type-mismatch' });
    await expect(client.downloadAudio(srv.url + '/garbage'))
      .rejects.toMatchObject({ code: 'protocol_error', providerCode: 'invalid-audio-content' });
    await expect(client.downloadAudio(srv.url + '/octet-garbage'))
      .rejects.toMatchObject({ code: 'protocol_error', providerCode: 'invalid-audio-content' });
    const ok = await client.downloadAudio(srv.url + '/octet-wav');
    expect(ok.format).toBe('wav');
  });

  it('cancels an in-flight audio download', async function () {
    const srv = await startServer(function (req, res) {
      setTimeout(function () { try { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(makeWav(20)); } catch (_e) { /* ignore */ } }, 500);
    });
    const client = loopbackClient({ timeoutMs: 2000 });
    const controller = new AbortController();
    setTimeout(function () { controller.abort(); }, 30);
    await expect(client.downloadAudio(srv.url + '/a.wav', { signal: controller.signal }))
      .rejects.toMatchObject({ code: 'cancelled', retryable: false });
  });
});
