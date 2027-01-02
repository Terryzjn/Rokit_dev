'use strict';

// Rokit unified voice — Phase 2A HTTP infrastructure.
//
//  - Generic request helper with timeout, cancellation, unified VoiceError
//    mapping and optional bounded retries. Provider wire protocols are NOT
//    imposed: callers pass method/url/headers/body and receive raw response.
//  - Secure external audio download: SSRF protection (private/loopback/
//    link-local/reserved IPs and internal hostnames), DNS-rebinding pinning,
//    redirect re-validation, size/timeout limits and content sniffing.
//  - Credentials are never accepted on external audio downloads (no
//    Authorization/Cookie/etc. headers, no URL userinfo), and logs never
//    contain Authorization or raw sensitive header values.

const http = require('http');
const https = require('https');
const dns = require('dns');
const { URL } = require('url');
const { StringDecoder } = require('string_decoder');
const errors = require('./errors');
const runtime = require('./runtime');
const { detectAudioFormat } = require('./audio-result-store');

const { VOICE_ERROR_CODES, createVoiceError, isVoiceError, mapHttpStatus, classifyThrownError } = errors;

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 250;
const DEFAULT_MAX_RESPONSE_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;

const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const SENSITIVE_HEADER_RE = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-access-token|x-secret|secret)$/i;

function _positiveNumber(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

function isSensitiveHeader(name) {
  return SENSITIVE_HEADER_RE.test(String(name || '').trim());
}

function sanitizeHeadersForLog(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const k of Object.keys(headers)) {
    out[k] = isSensitiveHeader(k) ? '[REDACTED]' : String(headers[k]);
  }
  return out;
}

function _originOf(u) {
  return u.protocol + '//' + u.host;
}

function _safeUrlForLog(u) {
  try {
    const parsed = u instanceof URL ? u : new URL(u);
    return parsed.protocol + '//' + parsed.host + parsed.pathname;
  } catch (_e) {
    return '[invalid-url]';
  }
}

function _stripBrackets(hostname) {
  const h = String(hostname || '');
  return h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h;
}

function _isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(function (n) { return !Number.isInteger(n) || n < 0 || n > 255; })) return true;
  const a = parts[0];
  const b = parts[1];
  const c = parts[2];
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function _isPrivateIPv6(ip) {
  let s = String(ip || '').toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (s === '::' || s === '::1') return true;
  if (s.indexOf('::ffff:') === 0) {
    const rest = s.slice(7);
    if (rest.indexOf('.') >= 0) return _isPrivateIPv4(rest);
    const groups = rest.split(':');
    if (groups.length === 2) {
      const hi = parseInt(groups[0], 16);
      const lo = parseInt(groups[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const v4 = [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255].join('.');
        return _isPrivateIPv4(v4);
      }
    }
    return true;
  }
  const firstGroup = parseInt((s.split(':')[0] || '0'), 16);
  if (!Number.isFinite(firstGroup)) return true;
  if ((firstGroup & 0xfe00) === 0xfc00) return true;
  if ((firstGroup & 0xffc0) === 0xfe80) return true;
  if ((firstGroup & 0xff00) === 0xff00) return true;
  return false;
}

function isPrivateAddress(ip) {
  const s = _stripBrackets(ip);
  if (require('net').isIPv4(s)) return _isPrivateIPv4(s);
  if (require('net').isIPv6(s)) return _isPrivateIPv6(s);
  return true;
}

function _isInternalHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa')) {
    return true;
  }
  return false;
}

function validateExternalUrl(rawUrl) {
  let u;
  try {
    u = rawUrl instanceof URL ? rawUrl : new URL(String(rawUrl));
  } catch (_e) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid external URL',
      stage: 'http',
      providerCode: 'invalid-url'
    });
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Only http(s) URLs are allowed',
      stage: 'http',
      providerCode: 'unsupported-url-protocol'
    });
  }
  if (u.username || u.password) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'URL credentials are not allowed',
      stage: 'http',
      providerCode: 'url-credentials-not-allowed'
    });
  }
  if (!u.hostname) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'URL hostname is required',
      stage: 'http',
      providerCode: 'invalid-url'
    });
  }
  return u;
}

function _ssrfError(providerId, stage, detail) {
  return createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
    message: 'Blocked untrusted or private destination address' + (detail ? ': ' + detail : ''),
    stage: stage || 'download',
    providerId: providerId || null,
    providerCode: 'ssrf-blocked'
  });
}

function parseRetryAfter(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (/^[0-9]+$/.test(s)) return Math.min(Number(s) * 1000, 60000);
  const t = Date.parse(s);
  if (Number.isFinite(t)) {
    const ms = t - Date.now();
    return ms > 0 ? Math.min(ms, 60000) : 0;
  }
  return null;
}

function sleepWithSignal(ms, signal) {
  return new Promise(function (resolve, reject) {
    if (signal && signal.aborted) {
      reject(createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'retry' }));
      return;
    }
    if (!ms || ms <= 0) { resolve(); return; }
    let timer = null;
    function onAbort() {
      if (timer) clearTimeout(timer);
      reject(createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'retry' }));
    }
    timer = setTimeout(function () {
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
    if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
  });
}

// Parse a bounded JSON error body from a provider (e.g. Qwen {code,message,request_id}).
// Only extracts providerCode/requestId; the vendor message is not propagated into
// VoiceError text because it could echo request content. Never throws.
const MAX_ERROR_BODY_BYTES = 64 * 1024;
function parseProviderErrorBody(headers, body) {
  const out = { providerCode: null, requestId: null };
  try {
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > MAX_ERROR_BODY_BYTES) return out;
    const ct = String((headers && (headers['content-type'] || headers['Content-Type'])) || '').toLowerCase();
    if (ct && ct.indexOf('json') < 0) return out;
    const parsed = JSON.parse(body.toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return out;
    if (typeof parsed.code === 'string' && parsed.code.trim()) {
      out.providerCode = parsed.code.trim().slice(0, 128);
    }
    if (typeof parsed.request_id === 'string' && parsed.request_id.trim()) {
      out.requestId = parsed.request_id.trim().slice(0, 128);
    }
  } catch (_e) { /* ignore non-JSON bodies */ }
  return out;
}

// Incremental Server-Sent Events parser. Handles arbitrary chunk boundaries and
// LF/CRLF line endings. Each call to push()/flush() returns the parsed events
// produced by that chunk (JSON payloads are parsed, other payloads kept raw;
// comment lines, event/id/retry fields and [DONE] sentinels are ignored).
function createSseParser() {
  const decoder = new StringDecoder('utf8');
  let lineBuf = '';
  let dataLines = [];
  let eventName = null;

  function dispatch(out) {
    const name = eventName;
    eventName = null;
    if (dataLines.length === 0) return;
    const raw = dataLines.join('\n');
    dataLines = [];
    if (!raw || raw === '[DONE]') return;
    let payload = raw;
    try {
      const parsed = JSON.parse(raw);
      if (parsed !== null) payload = parsed;
    } catch (_e) { /* keep raw SSE data */ }
    out.push(payload);
    if (name && typeof payload === 'object' && payload !== null && !Array.isArray(payload) &&
        !Object.prototype.hasOwnProperty.call(payload, 'event')) {
      // Do not mutate provider payloads; keep event name out of the data contract.
    }
  }

  function processLine(line, out) {
    if (line === '') { dispatch(out); return; }
    if (line.charAt(0) === ':') return;
    const idx = line.indexOf(':');
    const field = idx < 0 ? line : line.slice(0, idx);
    let value = idx < 0 ? '' : line.slice(idx + 1);
    if (value.charAt(0) === ' ') value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
    // id/retry/unknown fields are intentionally ignored.
  }

  function drain(out) {
    let nl;
    while ((nl = lineBuf.indexOf('\n')) >= 0) {
      let line = lineBuf.slice(0, nl);
      lineBuf = lineBuf.slice(nl + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      processLine(line, out);
    }
  }

  return {
    push: function (chunk) {
      const out = [];
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk || Buffer.alloc(0));
      if (text) {
        lineBuf += text;
        drain(out);
      }
      return out;
    },
    flush: function () {
      const out = [];
      const tail = decoder.end();
      if (tail) lineBuf += tail;
      if (lineBuf.length > 0) {
        let line = lineBuf;
        lineBuf = '';
        if (line.endsWith('\r')) line = line.slice(0, -1);
        processLine(line, out);
      }
      dispatch(out);
      return out;
    }
  };
}

function pinnedLookup(address, family) {
  return function (hostname, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    if (options && options.all) return callback(null, [{ address: address, family: family }]);
    return callback(null, address, family);
  };
}

function _normalizeAddresses(result) {
  if (!result) return [];
  if (Array.isArray(result)) return result.filter(function (r) { return r && typeof r.address === 'string'; });
  if (typeof result === 'string') return [{ address: result, family: require('net').isIPv6(result) ? 6 : 4 }];
  if (typeof result === 'object' && typeof result.address === 'string') return [result];
  return [];
}

function createHttpClient(options) {
  const o = options || {};
  const defaultTimeoutMs = _positiveNumber(o.timeoutMs, DEFAULT_TIMEOUT_MS);
  const defaultMaxRetries = typeof o.maxRetries === 'number' && o.maxRetries >= 0 ? o.maxRetries : DEFAULT_MAX_RETRIES;
  const defaultRetryBaseDelayMs = _positiveNumber(o.retryBaseDelayMs, DEFAULT_RETRY_BASE_DELAY_MS);
  const defaultMaxResponseBytes = _positiveNumber(o.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES);
  const defaultMaxDownloadBytes = _positiveNumber(o.maxDownloadBytes, DEFAULT_MAX_DOWNLOAD_BYTES);
  const defaultMaxRedirects = typeof o.maxRedirects === 'number' && o.maxRedirects >= 0 ? o.maxRedirects : DEFAULT_MAX_REDIRECTS;
  const dnsLookup = typeof o.dnsLookup === 'function' ? o.dnsLookup : function (host, opts) { return dns.promises.lookup(host, opts); };
  const logger = o.logger || null;
  // Blocked-address predicate (injectable for tests; default is the full
  // private/internal/reserved check and must stay the default in production).
  const isBlockedAddress = typeof o.isBlockedAddress === 'function' ? o.isBlockedAddress : function (ip) { return isPrivateAddress(ip); };

  function safeLog(event) {
    if (!logger) return;
    try {
      if (typeof logger.info === 'function') logger.info('[voice-http]', event);
      else if (typeof logger.debug === 'function') logger.debug('[voice-http]', event);
    } catch (_e) { /* logging must not break requests */ }
  }

  async function resolveDestination(parsedUrl, opts) {
    const blockPrivate = opts.blockPrivate === true;
    const host = _stripBrackets(parsedUrl.hostname);
    if (blockPrivate && _isInternalHostname(host)) {
      throw _ssrfError(opts.providerId, opts.stage, 'internal hostname');
    }
    const isIpLiteral = require('net').isIP(host) !== 0;
    if (isIpLiteral) {
      if (blockPrivate && isBlockedAddress(host)) throw _ssrfError(opts.providerId, opts.stage, 'private ip');
      return { address: host, family: require('net').isIPv6(host) ? 6 : 4, pinned: false };
    }
    if (!blockPrivate) return { address: null, family: null, pinned: false };
    const lookupFn = typeof opts.dnsLookup === 'function' ? opts.dnsLookup : dnsLookup;
    let resolved;
    try {
      resolved = await lookupFn(host, { all: true });
    } catch (e) {
      throw createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
        message: 'Failed to resolve host',
        stage: opts.stage || 'http',
        providerId: opts.providerId || null,
        originalCode: e && e.code ? String(e.code) : undefined,
        cause: e
      });
    }
    const addrs = _normalizeAddresses(resolved);
    if (addrs.length === 0) {
      throw createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
        message: 'Host resolved to no addresses',
        stage: opts.stage || 'http',
        providerId: opts.providerId || null
      });
    }
    for (const a of addrs) {
      if (isBlockedAddress(a.address)) {
        throw _ssrfError(opts.providerId, opts.stage, 'resolved private ip');
      }
    }
    return { address: addrs[0].address, family: addrs[0].family || (require('net').isIPv6(addrs[0].address) ? 6 : 4), pinned: true };
  }

  function sendOnce(parsedUrl, reqOpts) {
    return new Promise(function (resolve, reject) {
      const signal = reqOpts.signal || null;
      if (signal && signal.aborted) {
        reject(createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: reqOpts.stage, providerId: reqOpts.providerId }));
        return;
      }
      const transport = parsedUrl.protocol === 'https:' ? https : http;
      const host = _stripBrackets(parsedUrl.hostname);
      const requestOptions = {
        protocol: parsedUrl.protocol,
        hostname: host,
        port: parsedUrl.port ? Number(parsedUrl.port) : undefined,
        path: parsedUrl.pathname + parsedUrl.search,
        method: reqOpts.method,
        headers: reqOpts.headers
      };
      if (reqOpts.dest && reqOpts.dest.pinned && reqOpts.dest.address) {
        requestOptions.lookup = pinnedLookup(reqOpts.dest.address, reqOpts.dest.family);
      }
      let settled = false;
      let timer = null;
      let req = null;
      function cleanup() {
        if (timer) { clearTimeout(timer); timer = null; }
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
      }
      function settle(fn, value) {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      }
      function onAbort() {
        if (req) { try { req.destroy(); } catch (_e) { /* ignore */ } }
        settle(reject, createVoiceError(VOICE_ERROR_CODES.CANCELLED, {
          stage: reqOpts.stage, providerId: reqOpts.providerId
        }));
      }
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const timeoutMs = reqOpts.timeoutMs;
      if (timeoutMs) {
        timer = setTimeout(function () {
          if (req) { try { req.destroy(); } catch (_e) { /* ignore */ } }
          settle(reject, createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
            stage: reqOpts.stage, providerId: reqOpts.providerId
          }));
        }, timeoutMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      }
      try {
        req = transport.request(requestOptions, function (res) {
          const maxBytes = reqOpts.maxResponseBytes;
          const declaredLen = res.headers['content-length'];
          if (maxBytes && declaredLen && Number(declaredLen) > maxBytes) {
            try { res.destroy(); } catch (_e) { /* ignore */ }
            settle(reject, createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
              message: 'Response exceeds size limit',
              stage: reqOpts.stage,
              providerId: reqOpts.providerId,
              providerCode: 'response-too-large'
            }));
            return;
          }
          const chunks = [];
          let total = 0;
          let aborted = false;
          res.on('data', function (chunk) {
            if (aborted || settled) return;
            total += chunk.length;
            if (maxBytes && total > maxBytes) {
              aborted = true;
              try { res.destroy(); } catch (_e) { /* ignore */ }
              settle(reject, createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
                message: 'Response exceeds size limit',
                stage: reqOpts.stage,
                providerId: reqOpts.providerId,
                providerCode: 'response-too-large'
              }));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', function () {
            if (settled) return;
            settle(resolve, {
              statusCode: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks),
              url: parsedUrl.toString()
            });
          });
          res.on('error', function (e) {
            if (settled) return;
            settle(reject, classifyThrownError(e, {
              signal: signal, stage: reqOpts.stage, providerId: reqOpts.providerId
            }));
          });
        });
      } catch (e) {
        settle(reject, classifyThrownError(e, { signal: signal, stage: reqOpts.stage, providerId: reqOpts.providerId }));
        return;
      }
      req.on('error', function (e) {
        if (settled) return;
        settle(reject, classifyThrownError(e, { signal: signal, stage: reqOpts.stage, providerId: reqOpts.providerId }));
      });
      if (reqOpts.body && reqOpts.body.length > 0) {
        req.write(reqOpts.body);
      }
      req.end();
    });
  }

  async function request(opts) {
    const oo = opts || {};
    const stage = oo.stage || 'http';
    const providerId = oo.providerId || null;
    const signal = oo.signal || null;
    const parsedUrl = validateExternalUrl(oo.url);
    if (signal && signal.aborted) {
      throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: stage, providerId: providerId });
    }
    const method = String(oo.method || 'GET').toUpperCase();
    const headers = Object.assign({}, oo.headers || {});
    let body = oo.body == null ? null : (Buffer.isBuffer(oo.body) ? oo.body : Buffer.from(String(oo.body)));
    if (body && body.length > 0 && !Object.keys(headers).some(function (k) { return /^content-length$/i.test(k); })) {
      headers['Content-Length'] = String(body.length);
    }
    // Default: SSRF blocking is opt-in for generic API requests, always on for downloads.
    const effectiveBlockPrivate = oo.blockPrivateAddresses !== undefined
      ? oo.blockPrivateAddresses === true
      : false;
    const retries = typeof oo.retries === 'number' && oo.retries >= 0 ? oo.retries : defaultMaxRetries;
    const maxAttempts = retries + 1;
    const timeoutMs = _positiveNumber(oo.timeoutMs, defaultTimeoutMs);
    const maxResponseBytes = _positiveNumber(oo.maxResponseBytes, defaultMaxResponseBytes);
    const retryBaseDelayMs = _positiveNumber(oo.retryBaseDelayMs, defaultRetryBaseDelayMs);
    let attempt = 0;
    let lastError = null;
    while (attempt < maxAttempts) {
      attempt += 1;
      try {
        if (signal && signal.aborted) {
          throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: stage, providerId: providerId });
        }
        const dest = await resolveDestination(parsedUrl, {
          blockPrivate: effectiveBlockPrivate, providerId: providerId, stage: stage,
          dnsLookup: oo.dnsLookup
        });
        const startedAt = Date.now();
        const res = await sendOnce(parsedUrl, {
          method: method,
          headers: headers,
          body: body,
          timeoutMs: timeoutMs,
          signal: signal,
          maxResponseBytes: maxResponseBytes,
          dest: dest,
          stage: stage,
          providerId: providerId
        });
        safeLog({
          method: method,
          url: _safeUrlForLog(parsedUrl),
          headers: sanitizeHeadersForLog(headers),
          statusCode: res.statusCode,
          attempt: attempt,
          elapsedMs: Date.now() - startedAt
        });
        if (res.statusCode >= 400) {
          const vendor = parseProviderErrorBody(res.headers, res.body);
          const httpErr = mapHttpStatus(res.statusCode, {
            stage: stage,
            providerId: providerId,
            providerCode: vendor.providerCode,
            requestId: vendor.requestId
          });
          const retryAfter = parseRetryAfter(res.headers['retry-after']);
          if (retryAfter != null) httpErr.retryAfterMs = retryAfter;
          throw httpErr;
        }
        return {
          statusCode: res.statusCode,
          headers: res.headers,
          body: res.body,
          url: res.url,
          attempts: attempt
        };
      } catch (e) {
        const classified = isVoiceError(e) ? e : classifyThrownError(e, {
          signal: signal, stage: stage, providerId: providerId
        });
        lastError = classified;
        const decision = runtime.decideRetry({ error: classified, attempt: attempt, maxAttempts: maxAttempts });
        if (!decision.retry) throw classified;
        const delayMs = decision.retryAfterMs > 0
          ? decision.retryAfterMs
          : Math.min(retryBaseDelayMs * attempt, 2000);
        await sleepWithSignal(delayMs, signal);
      }
    }
    throw lastError;
  }

  function assertNoCredentialHeaders(headers) {
    if (!headers || typeof headers !== 'object') return {};
    const out = {};
    for (const k of Object.keys(headers)) {
      if (isSensitiveHeader(k)) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Credential headers are not allowed on external audio downloads',
          stage: 'download',
          providerCode: 'credentials-not-allowed'
        });
      }
      out[k] = headers[k];
    }
    return out;
  }

  async function downloadAudio(rawUrl, opts) {
    const oo = opts || {};
    const stage = oo.stage || 'download';
    const providerId = oo.providerId || null;
    const signal = oo.signal || null;
    const timeoutMs = _positiveNumber(oo.timeoutMs, defaultTimeoutMs);
    const maxBytes = _positiveNumber(oo.maxBytes, defaultMaxDownloadBytes);
    const maxRedirects = typeof oo.maxRedirects === 'number' && oo.maxRedirects >= 0 ? oo.maxRedirects : defaultMaxRedirects;
    const retries = typeof oo.retries === 'number' && oo.retries >= 0 ? oo.retries : defaultMaxRetries;
    const deadline = Date.now() + timeoutMs;
    let headers = assertNoCredentialHeaders(oo.headers);
    let current = validateExternalUrl(rawUrl);
    let redirects = 0;
    let totalAttempts = 0;

    while (true) {
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: stage, providerId: providerId });
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
          message: 'Audio download timed out',
          stage: stage,
          providerId: providerId
        });
      }
      let res;
      try {
        res = await request({
          url: current,
          method: 'GET',
          headers: headers,
          timeoutMs: remaining,
          signal: signal,
          retries: retries,
          retryBaseDelayMs: oo.retryBaseDelayMs,
          maxResponseBytes: maxBytes,
          blockPrivateAddresses: true,
          stage: stage,
          providerId: providerId,
          dnsLookup: oo.dnsLookup
        });
      } catch (e) {
        if (isVoiceError(e)) throw e;
        throw classifyThrownError(e, { signal: signal, stage: stage, providerId: providerId });
      }
      totalAttempts += res.attempts || 1;

      if (REDIRECT_STATUSES.indexOf(res.statusCode) >= 0) {
        if (redirects >= maxRedirects) {
          throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: 'Too many audio download redirects',
            stage: stage,
            providerId: providerId,
            providerCode: 'too-many-redirects'
          });
        }
        const location = res.headers && res.headers.location;
        if (!location) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Redirect response is missing Location header',
            stage: stage,
            providerId: providerId,
            providerCode: 'redirect-missing-location'
          });
        }
        let next;
        try {
          next = new URL(String(location), current);
        } catch (_e) {
          throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: 'Invalid redirect location',
            stage: stage,
            providerId: providerId,
            providerCode: 'invalid-redirect'
          });
        }
        const nextValidated = validateExternalUrl(next);
        // Redirect target is re-validated by resolveDestination inside request
        // (private/internal addresses blocked again). Cross-origin redirects
        // drop any custom headers entirely.
        if (_originOf(nextValidated) !== _originOf(current)) headers = {};
        current = nextValidated;
        redirects += 1;
        continue;
      }

      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw mapHttpStatus(res.statusCode, { stage: stage, providerId: providerId });
      }

      const rawContentType = res.headers && res.headers['content-type'];
      const contentType = rawContentType ? String(rawContentType).split(';')[0].trim().toLowerCase() : '';
      const detected = detectAudioFormat(res.body);
      const isGenericBinary = contentType === 'application/octet-stream' || contentType === 'binary/octet-stream';
      if (contentType && !/^audio\//.test(contentType) && !isGenericBinary) {
        throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
          message: 'Audio download returned a non-audio content type',
          stage: stage,
          providerId: providerId,
          providerCode: 'unsupported-content-type'
        });
      }
      if (!detected) {
        throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
          message: 'Downloaded content is not a recognized audio format',
          stage: stage,
          providerId: providerId,
          providerCode: 'invalid-audio-content'
        });
      }
      if (contentType && /^audio\//.test(contentType) && detected.mimes.indexOf(contentType) < 0) {
        throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
          message: 'Downloaded audio content type does not match audio bytes',
          stage: stage,
          providerId: providerId,
          providerCode: 'content-type-mismatch'
        });
      }
      return {
        ok: true,
        buffer: res.body,
        bytes: res.body.length,
        mime: detected.mime,
        format: detected.format,
        extension: detected.extension,
        contentType: contentType || null,
        finalUrl: current.toString(),
        statusCode: res.statusCode,
        redirects: redirects,
        attempts: totalAttempts
      };
    }
  }

  async function streamSse(opts) {
    const oo = opts || {};
    const stage = oo.stage || 'http';
    const providerId = oo.providerId || null;
    const signal = oo.signal || null;
    const parsedUrl = validateExternalUrl(oo.url);
    if (signal && signal.aborted) {
      throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: stage, providerId: providerId });
    }
    const method = String(oo.method || 'POST').toUpperCase();
    const headers = Object.assign({}, oo.headers || {});
    const body = oo.body == null ? null : (Buffer.isBuffer(oo.body) ? oo.body : Buffer.from(String(oo.body)));
    if (body && body.length > 0 && !Object.keys(headers).some(function (k) { return /^content-length$/i.test(k); })) {
      headers['Content-Length'] = String(body.length);
    }
    const effectiveBlockPrivate = oo.blockPrivateAddresses !== undefined
      ? oo.blockPrivateAddresses === true
      : false;
    const timeoutMs = _positiveNumber(oo.timeoutMs, defaultTimeoutMs);
    const maxResponseBytes = _positiveNumber(oo.maxResponseBytes, defaultMaxResponseBytes);
    const dest = await resolveDestination(parsedUrl, {
      blockPrivate: effectiveBlockPrivate, providerId: providerId, stage: stage, dnsLookup: oo.dnsLookup
    });

    return await new Promise(function (resolve, reject) {
      const transport = parsedUrl.protocol === 'https:' ? https : http;
      const host = _stripBrackets(parsedUrl.hostname);
      const requestOptions = {
        protocol: parsedUrl.protocol,
        hostname: host,
        port: parsedUrl.port ? Number(parsedUrl.port) : undefined,
        path: parsedUrl.pathname + parsedUrl.search,
        method: method,
        headers: headers
      };
      if (dest && dest.pinned && dest.address) requestOptions.lookup = pinnedLookup(dest.address, dest.family);

      let settled = false;
      let timer = null;
      let req = null;
      let activeRes = null;
      let rawBytes = 0;
      const events = [];
      const parser = createSseParser();
      const startedAt = Date.now();

      function cleanup() {
        if (timer) { clearTimeout(timer); timer = null; }
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
      }
      function settle(fn, value) {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      }
      function destroyActive() {
        if (activeRes) { try { activeRes.destroy(); } catch (_e) { /* ignore */ } }
        if (req) { try { req.destroy(); } catch (_e) { /* ignore */ } }
      }
      function onAbort() {
        destroyActive();
        settle(reject, createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: stage, providerId: providerId }));
      }
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      if (timeoutMs) {
        timer = setTimeout(function () {
          destroyActive();
          settle(reject, createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
            message: 'SSE request timed out', stage: stage, providerId: providerId
          }));
        }, timeoutMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      }
      function emitEvents(list) {
        for (let i = 0; i < list.length; i++) {
          if (settled) return;
          const ev = list[i];
          events.push(ev);
          if (typeof oo.onEvent === 'function') {
            try {
              oo.onEvent(ev);
            } catch (e) {
              destroyActive();
              settle(reject, isVoiceError(e) ? e : classifyThrownError(e, {
                signal: signal, stage: stage, providerId: providerId
              }));
              return;
            }
          }
        }
      }
      function readErrorResponse(res, status) {
        const chunks = [];
        let total = 0;
        let done = false;
        function finish() {
          if (done) return;
          done = true;
          const vendor = parseProviderErrorBody(res.headers, Buffer.concat(chunks));
          const err = mapHttpStatus(status, {
            stage: stage,
            providerId: providerId,
            providerCode: vendor.providerCode,
            requestId: vendor.requestId
          });
          settle(reject, err);
        }
        res.on('data', function (chunk) {
          if (settled || done) return;
          total += chunk.length;
          if (total > MAX_ERROR_BODY_BYTES) {
            try { res.destroy(); } catch (_e) { /* ignore */ }
            finish();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', finish);
        res.on('error', function (e) {
          if (done || settled) return;
          done = true;
          settle(reject, classifyThrownError(e, { signal: signal, stage: stage, providerId: providerId }));
        });
      }

      try {
        req = transport.request(requestOptions, function (res) {
          activeRes = res;
          const statusCode = res.statusCode;
          if (statusCode < 200 || statusCode >= 300) {
            readErrorResponse(res, statusCode);
            return;
          }
          const rawCt = res.headers && res.headers['content-type'];
          const contentType = rawCt ? String(rawCt).toLowerCase() : '';
          if (contentType && contentType.indexOf('text/event-stream') < 0) {
            const chunks = [];
            let total = 0;
            let done = false;
            function finishInvalidType() {
              if (done || settled) return;
              done = true;
              let requestId = null;
              try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                if (parsed && typeof parsed.request_id === 'string' && parsed.request_id.trim()) {
                  requestId = parsed.request_id.trim().slice(0, 128);
                }
              } catch (_e) { /* ignore non-JSON */ }
              settle(reject, createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'SSE response did not return text/event-stream',
                stage: stage,
                providerId: providerId,
                providerStatus: statusCode,
                providerCode: 'invalid-sse-content-type',
                requestId: requestId
              }));
            }
            res.on('data', function (chunk) {
              if (settled || done) return;
              total += chunk.length;
              if (total > maxResponseBytes) {
                try { res.destroy(); } catch (_e) { /* ignore */ }
                settle(reject, createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
                  message: 'Response exceeds size limit',
                  stage: stage,
                  providerId: providerId,
                  providerCode: 'response-too-large'
                }));
                return;
              }
              if (chunks.length < 1000) chunks.push(chunk);
            });
            res.on('end', finishInvalidType);
            res.on('error', function (e) {
              if (settled || done) return;
              done = true;
              settle(reject, classifyThrownError(e, { signal: signal, stage: stage, providerId: providerId }));
            });
            return;
          }
          res.on('data', function (chunk) {
            if (settled) return;
            rawBytes += chunk.length;
            if (rawBytes > maxResponseBytes) {
              destroyActive();
              settle(reject, createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
                message: 'Response exceeds size limit',
                stage: stage,
                providerId: providerId,
                providerCode: 'response-too-large'
              }));
              return;
            }
            emitEvents(parser.push(chunk));
          });
          res.on('end', function () {
            if (settled) return;
            emitEvents(parser.flush());
            if (settled) return;
            safeLog({
              method: method,
              url: _safeUrlForLog(parsedUrl),
              headers: sanitizeHeadersForLog(headers),
              statusCode: statusCode,
              streamedEvents: events.length,
              rawBytes: rawBytes,
              elapsedMs: Date.now() - startedAt
            });
            settle(resolve, {
              statusCode: statusCode,
              headers: res.headers,
              events: events,
              rawBytes: rawBytes,
              url: parsedUrl.toString(),
              attempts: 1
            });
          });
          res.on('error', function (e) {
            if (settled) return;
            settle(reject, classifyThrownError(e, { signal: signal, stage: stage, providerId: providerId }));
          });
        });
      } catch (e) {
        settle(reject, classifyThrownError(e, { signal: signal, stage: stage, providerId: providerId }));
        return;
      }
      req.on('error', function (e) {
        if (settled) return;
        settle(reject, classifyThrownError(e, { signal: signal, stage: stage, providerId: providerId }));
      });
      if (body && body.length > 0) req.write(body);
      req.end();
    });
  }

  return {
    request: request,
    downloadAudio: downloadAudio,
    streamSse: streamSse,
    resolveDestination: resolveDestination
  };
}

module.exports = {
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RETRIES: DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_RESPONSE_BYTES: DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_MAX_DOWNLOAD_BYTES: DEFAULT_MAX_DOWNLOAD_BYTES,
  DEFAULT_MAX_REDIRECTS: DEFAULT_MAX_REDIRECTS,
  isSensitiveHeader: isSensitiveHeader,
  sanitizeHeadersForLog: sanitizeHeadersForLog,
  isPrivateAddress: isPrivateAddress,
  validateExternalUrl: validateExternalUrl,
  createSseParser: createSseParser,
  parseRetryAfter: parseRetryAfter,
  createHttpClient: createHttpClient
};
