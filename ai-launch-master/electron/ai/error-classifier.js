'use strict';

// Shared error classification and redaction for AI providers (Phase 1).
// Classification prioritizes provider raw codes/error bodies; HTTP status alone
// never proves "invalid key" or "permission denied". All output is sanitized.

const ERROR_CATEGORIES = Object.freeze([
  'auth_failed',
  'permission_denied',
  'region_or_project_policy_restricted',
  'rate_limited',
  'quota_or_billing',
  'provider_error',
  'unknown'
]);

const MAX_REASON_LENGTH = 320;

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function base64Variants(secret) {
  const out = [];
  try {
    out.push(Buffer.from(String(secret), 'utf8').toString('base64'));
  } catch (_e) {}
  try {
    out.push(encodeURIComponent(String(secret)));
  } catch (_e) {}
  return out;
}

function redactSecrets(text, secrets) {
  if (text === null || text === undefined) return '';
  let s = typeof text === 'string' ? text : String(text);
  const list = [];
  if (Array.isArray(secrets)) {
    for (const sec of secrets) {
      if (typeof sec === 'string' && sec.trim().length >= 4) list.push(sec.trim());
    }
  }
  // Replace explicit secrets (and their common encoded forms) first.
  for (const sec of list) {
    const variants = [sec].concat(base64Variants(sec));
    for (const v of variants) {
      if (!v || v.length < 4) continue;
      s = s.split(v).join('[REDACTED]');
    }
  }
  // Authorization / Bearer / common key headers.
  s = s.replace(/(authorization\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?([^\s,;\"']+)/gi, '$1[REDACTED]');
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=\-]+/gi, '$1 [REDACTED]');
  s = s.replace(/((?:x-goog-api-key|x-api-key|api[-_]?key|access_token|secret|token)\s*[:=]\s*)([^\s&,;\"']+)/gi, '$1[REDACTED]');
  // Sensitive URL query parameters (?key=... / &api_key=...).
  s = s.replace(/([?&](?:key|api_key|apikey|access_token|token|secret)=)([^&\s#]+)/gi, '$1[REDACTED]');
  // Well-known key prefixes as defense in depth.
  s = s.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]');
  s = s.replace(/\bAIza[A-Za-z0-9_-]{10,}/g, '[REDACTED]');
  return s;
}

function truncate(text, maxLen) {
  const s = String(text || '');
  const max = Number.isInteger(maxLen) && maxLen > 0 ? maxLen : MAX_REASON_LENGTH;
  if (s.length <= max) return s;
  return s.slice(0, max) + '…';
}

function sanitizeReason(text, secrets) {
  let s = redactSecrets(text, secrets);
  // Collapse whitespace/newlines for safe log/UI display.
  s = s.replace(/\s+/g, ' ').trim();
  return truncate(s);
}

function parseBody(input) {
  if (input === null || input === undefined) return null;
  if (typeof input === 'object') return input;
  const text = String(input);
  if (!text) return null;
  try { return JSON.parse(text); } catch (_e) { return null; }
}

function collectStrings(value, out, depth) {
  if (value === null || value === undefined) return;
  if (depth > 4) return;
  if (typeof value === 'string') { out.push(value); return; }
  if (Array.isArray(value)) {
    for (const v of value) collectStrings(v, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const k of Object.keys(value)) {
      if (k === 'headers' || k === 'requestHeaders') continue;
      collectStrings(value[k], out, depth + 1);
    }
  }
}

function extractProviderCode(rawCode, body) {
  const candidates = [];
  if (typeof rawCode === 'string' && rawCode.trim()) candidates.push(rawCode.trim());
  if (body && typeof body === 'object') {
    const err = body.error && typeof body.error === 'object' ? body.error : body;
    const keys = ['code', 'type', 'status', 'errorCode', 'error_code', 'reason', 'providerCode'];
    for (const k of keys) {
      const v = err[k];
      if (typeof v === 'string' && v.trim()) candidates.push(v.trim());
      else if (typeof v === 'number') candidates.push(String(v));
    }
  }
  if (!candidates.length) return null;
  // Prefer a non-generic symbolic code when available.
  const symbolic = candidates.find(function (c) { return /[A-Za-z]/.test(c) && !/^\d+$/.test(c); });
  return truncate(symbolic || candidates[0], 120);
}

function extractRequestId(input, body) {
  const direct = input.providerRequestId || input.requestId || input.traceId;
  if (typeof direct === 'string' && direct.trim()) return truncate(direct.trim(), 120);
  if (body && typeof body === 'object') {
    const b = body.error && typeof body.error === 'object' ? body.error : body;
    for (const k of ['request_id', 'requestId', 'trace_id', 'traceId']) {
      if (typeof b[k] === 'string' && b[k].trim()) return truncate(b[k].trim(), 120);
    }
  }
  return null;
}

function matchAny(text, patterns) {
  for (let i = 0; i < patterns.length; i++) {
    if (patterns[i].test(text)) return true;
  }
  return false;
}

const RE_REGION_POLICY = [
  /location\s+(?:is\s+)?not\s+supported/,
  /region\s+(?:is\s+)?not\s+supported/,
  /unsupported[\s_-]*(?:region|location|country)/,
  /(?:region|location|country)[\s_-]*(?:policy|restricted|not\s+available|unsupported)/,
  /(?:project|organization|org)[\s_-]*(?:policy|restriction|restricted|not\s+allowed)/,
  /not\s+available\s+in\s+your\s+(?:region|location|country)/,
  /service[\s_-]*not[\s_-]*(?:available|enabled)[\s_-]*in/,
  /region_or_project_policy/,
  /permission[\s_-]*denied.*(?:location|region|country)/,
  /(?:location|region|country).*permission[\s_-]*denied/
];

const RE_AUTH_FAILED = [
  /invalid[\s_-]*api[\s_-]*key/,
  /incorrect[\s_-]*api[\s_-]*key/,
  /api[\s_-]*key[\s_-]*(?:is\s+)?(?:invalid|not\s+valid|expired|revoked|missing)/,
  /api_key_invalid/,
  /invalid_api_key/,
  /invalid[\s_-]*(?:credentials?|bearer|token)/,
  /authentication[\s_-]*(?:failed|error|required)/,
  /unauthenticated/,
  /missing[\s_-]*(?:api[\s_-]*key|authorization|credential)/,
  /no[\s_-]*api[\s_-]*key/,
  /auth_failed/
];

const RE_PERMISSION_DENIED = [
  /permission[\s_-]*denied/,
  /permission_denied/,
  /access[\s_-]*denied/,
  /not[\s_-]*authorized/,
  /unauthorized[\s_-]*(?:model|api|product|resource)/,
  /model[\s_-]*not[\s_-]*(?:enabled|found\s+for|allowed)/,
  /model_not_enabled/,
  /key[\s_-]*not[\s_-]*allowed/,
  /api[\s_-]*(?:product|key)?[\s_-]*not[\s_-]*enabled/,
  /does\s+not\s+have\s+(?:access|permission)/,
  /not\s+allowed\s+to\s+(?:use|access)/,
  /forbidden/
];

const RE_RATE_LIMITED = [
  /rate[\s_-]*limit/,
  /rate_limited/,
  /too\s+many\s+requests/,
  /requests?\s+per\s+(?:minute|second|day)/,
  /(?:^|\W)rpm(?:\W|$)/,
  /(?:^|\W)tpm(?:\W|$)/,
  /throttl/,
  /retry[\s_-]*after/,
  /resource[\s_-]*exhausted.*(?:per\s+minute|rate|rpm|tpm|retry)/,
  /(?:per\s+minute|rate)[\s\S]*resource[\s_-]*exhausted/
];

const RE_QUOTA_BILLING = [
  /insufficient[\s_-]*quota/,
  /quota[\s_-]*(?:exceeded|exhausted|limit)/,
  /quota_exceeded/,
  /exceeded\s+your\s+current\s+quota/,
  /insufficient[\s_-]*(?:balance|funds|credit)/,
  /billing/,
  /payment\s+required/,
  /credit\s+balance/,
  /balance[\s_-]*(?:is\s+)?(?:zero|insufficient|exhausted)/,
  /plan[\s_-]*(?:excluded|limit|not\s+supported)/,
  /spending[\s_-]*limit/,
  /free[\s_-]*tier.*(?:exhausted|limit)/
];

const RE_PROVIDER_ERROR = [
  /internal[\s_-]*(?:server[\s_-]*)?error/,
  /internal_error/,
  /server[\s_-]*error/,
  /service[\s_-]*(?:is\s+)?unavailable/,
  /service_unavailable/,
  /overloaded/,
  /upstream[\s_-]*(?:error|failure|unavailable)/,
  /bad[\s_-]*gateway/,
  /gateway[\s_-]*timeout/,
  /timed?[\s_-]*out/,
  /timeout/,
  /econnreset|econnrefused|enotfound|socket\s+hang\s+up/,
  /provider_error/,
  /provider[\s_-]*(?:internal|failure|fault)/,
  /temporarily[\s_-]*unavailable/
];

function classifyError(input, secrets) {
  const inp = input && typeof input === 'object' ? input : {};
  const httpStatus = Number.isInteger(inp.httpStatus) ? inp.httpStatus
    : (Number.isInteger(inp.status) ? inp.status : null);
  const body = parseBody(inp.body !== undefined ? inp.body : inp.responseBody);
  const rawProviderCode = extractProviderCode(inp.rawProviderCode || inp.providerCode || inp.code, body);
  const message = inp.message || inp.reason || inp.errorMessage || '';
  const texts = [];
  if (rawProviderCode) texts.push(rawProviderCode);
  if (typeof inp.errorType === 'string') texts.push(inp.errorType);
  if (typeof message === 'string') texts.push(message);
  if (body) {
    const extra = [];
    collectStrings(body, extra, 0);
    texts.push(extra.join(' '));
  } else if (typeof inp.body === 'string') {
    texts.push(inp.body);
  }
  const combined = texts.join(' ').toLowerCase();

  let category = 'unknown';
  if (combined && matchAny(combined, RE_REGION_POLICY)) {
    category = 'region_or_project_policy_restricted';
  } else if (combined && matchAny(combined, RE_AUTH_FAILED)) {
    category = 'auth_failed';
  } else if (combined && matchAny(combined, RE_PERMISSION_DENIED)) {
    category = 'permission_denied';
  } else if (combined && matchAny(combined, RE_RATE_LIMITED)) {
    category = 'rate_limited';
  } else if (combined && matchAny(combined, RE_QUOTA_BILLING)) {
    category = 'quota_or_billing';
  } else if (combined && matchAny(combined, RE_PROVIDER_ERROR)) {
    category = 'provider_error';
  } else if (httpStatus !== null && httpStatus >= 500 && httpStatus <= 599) {
    // 5xx is a provider/upstream service error even with an empty body.
    category = 'provider_error';
  } else {
    category = 'unknown';
  }

  const reasonSource = message || (body ? JSON.stringify(body) : '') || rawProviderCode || (httpStatus ? 'HTTP ' + httpStatus : '');
  const sanitizedReason = sanitizeReason(reasonSource, secrets) || (category === 'unknown' ? 'Unclassified provider error' : category);

  return {
    errorCategory: category,
    rawProviderCode: rawProviderCode || null,
    sanitizedReason: sanitizedReason,
    httpStatus: httpStatus,
    providerRequestId: extractRequestId(inp, body),
    credentialId: inp.credentialId || null,
    credentialVersion: Number.isInteger(inp.credentialVersion) ? inp.credentialVersion : null
  };
}

function sanitizeError(err, secrets) {
  const e = err && typeof err === 'object' ? err : { message: String(err || '') };
  const code = typeof e.code === 'string' ? e.code : 'internal_error';
  return {
    ok: false,
    errorCategory: typeof e.errorCategory === 'string' ? e.errorCategory : 'unknown',
    code: code,
    rawProviderCode: typeof e.rawProviderCode === 'string' ? e.rawProviderCode : null,
    sanitizedReason: sanitizeReason(e.sanitizedReason || e.message || code, secrets),
    httpStatus: Number.isInteger(e.httpStatus) ? e.httpStatus : null,
    providerRequestId: typeof e.providerRequestId === 'string' ? e.providerRequestId : null,
    credentialId: e.credentialId || null,
    credentialVersion: Number.isInteger(e.credentialVersion) ? e.credentialVersion : null
  };
}

module.exports = {
  ERROR_CATEGORIES: ERROR_CATEGORIES,
  MAX_REASON_LENGTH: MAX_REASON_LENGTH,
  redactSecrets: redactSecrets,
  sanitizeReason: sanitizeReason,
  classifyError: classifyError,
  sanitizeError: sanitizeError,
  extractProviderCode: extractProviderCode
};
