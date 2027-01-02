'use strict';

// Rokit unified voice — Phase 0 error contract (pure, no I/O).
// See docs/architecture/unified-voice-contracts-phase0.md

const VOICE_ERROR_CODES = Object.freeze({
  AUTH_REQUIRED: 'auth_required',
  AUTH_FAILED: 'auth_failed',
  QUOTA_EXHAUSTED: 'quota_exhausted',
  BILLING_REQUIRED: 'billing_required',
  RATE_LIMITED: 'rate_limited',
  INVALID_REQUEST: 'invalid_request',
  UNSUPPORTED_CAPABILITY: 'unsupported_capability',
  CONTENT_POLICY: 'content_policy',
  TIMEOUT: 'timeout',
  NETWORK_ERROR: 'network_error',
  SERVER_ERROR: 'server_error',
  CANCELLED: 'cancelled',
  PARTIAL_AUDIO_FAILED: 'partial_audio_failed',
  JOB_FAILED: 'job_failed',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
  PROTOCOL_ERROR: 'protocol_error'
});

const VOICE_ERROR_CODE_LIST = Object.freeze(Object.values(VOICE_ERROR_CODES));

// Retryable by default only when no audio has been produced yet.
const RETRYABLE_BY_DEFAULT = Object.freeze({
  auth_required: false,
  auth_failed: false,
  quota_exhausted: false,
  billing_required: false,
  rate_limited: true,
  invalid_request: false,
  unsupported_capability: false,
  content_policy: false,
  timeout: true,
  network_error: true,
  server_error: true,
  cancelled: false,
  partial_audio_failed: false,
  job_failed: false,
  provider_unavailable: false,
  protocol_error: false
});

const DEFAULT_MESSAGES = Object.freeze({
  auth_required: 'Voice provider credential is required.',
  auth_failed: 'Voice provider authentication failed.',
  quota_exhausted: 'Voice provider quota is exhausted.',
  billing_required: 'Voice provider billing or balance is insufficient.',
  rate_limited: 'Voice provider rate limit reached.',
  invalid_request: 'Invalid voice request.',
  unsupported_capability: 'Requested voice capability is not supported.',
  content_policy: 'Request blocked by content policy.',
  timeout: 'Voice request timed out.',
  network_error: 'Voice request failed due to a network error.',
  server_error: 'Voice provider returned a server error.',
  cancelled: 'Voice request was cancelled.',
  partial_audio_failed: 'Audio stream failed after audio output started.',
  job_failed: 'Asynchronous voice job failed.',
  provider_unavailable: 'Voice provider is not available.',
  protocol_error: 'Voice provider returned an unexpected response.'
});

const NETWORK_ERROR_CODES = Object.freeze([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE',
  'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT'
]);

const TIMEOUT_ERROR_CODES = Object.freeze([
  'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'
]);

function isVoiceError(err) {
  return !!(err && err.name === 'VoiceError' && typeof err.code === 'string');
}

function isRetryableCode(code) {
  return RETRYABLE_BY_DEFAULT[code] === true;
}

function createVoiceError(code, details) {
  if (!Object.prototype.hasOwnProperty.call(RETRYABLE_BY_DEFAULT, code)) {
    throw new TypeError('Unknown voice error code: ' + String(code));
  }
  const d = details || {};
  const err = new Error(d.message || DEFAULT_MESSAGES[code]);
  err.name = 'VoiceError';
  err.code = code;
  err.retryable = typeof d.retryable === 'boolean' ? d.retryable : isRetryableCode(code);
  err.stage = d.stage || null;
  err.providerId = d.providerId || null;
  err.providerStatus = d.providerStatus == null ? null : d.providerStatus;
  err.providerCode = d.providerCode == null ? null : d.providerCode;
  err.requestId = d.requestId || null;
  err.traceId = d.traceId ? String(d.traceId).slice(0, 128) : null;
  err.retryAfterMs = typeof d.retryAfterMs === 'number' && d.retryAfterMs >= 0 ? d.retryAfterMs : null;
  if (d.originalCode) err.originalCode = d.originalCode;
  if (d.missing !== undefined) err.missing = d.missing;
  if (d.cause !== undefined) err.cause = d.cause;
  return err;
}

// Safe, serializable view for IPC / logs. Never includes cause or secrets.
function toVoiceErrorJSON(err) {
  if (!isVoiceError(err)) {
    return { code: VOICE_ERROR_CODES.PROTOCOL_ERROR, message: 'Unexpected error', retryable: false };
  }
  const json = {
    code: err.code,
    message: err.message,
    retryable: err.retryable === true,
    stage: err.stage || null,
    providerId: err.providerId || null,
    providerStatus: err.providerStatus == null ? null : err.providerStatus,
    providerCode: err.providerCode == null ? null : err.providerCode,
    requestId: err.requestId || null,
    retryAfterMs: err.retryAfterMs == null ? null : err.retryAfterMs,
    originalCode: err.originalCode || null
  };
  if (err.traceId) json.traceId = err.traceId;
  return json;
}

function mapHttpStatus(status, opts) {
  const o = opts || {};
  let code;
  if (status === 400 || status === 404 || status === 409 || status === 422) code = VOICE_ERROR_CODES.INVALID_REQUEST;
  else if (status === 401 || status === 403) code = VOICE_ERROR_CODES.AUTH_FAILED;
  else if (status === 408) code = VOICE_ERROR_CODES.TIMEOUT;
  else if (status === 429) code = VOICE_ERROR_CODES.RATE_LIMITED;
  else if (status >= 500 && status <= 599) code = VOICE_ERROR_CODES.SERVER_ERROR;
  else code = VOICE_ERROR_CODES.PROTOCOL_ERROR;
  return createVoiceError(code, Object.assign({}, o, { providerStatus: status }));
}

// vendorCodeMap: { '<providerCode>': '<VoiceErrorCode>' }, applied before HTTP status.
function mapProviderError(input) {
  const i = input || {};
  const pcode = i.providerCode == null ? null : String(i.providerCode);
  if (pcode && i.vendorCodeMap && Object.prototype.hasOwnProperty.call(i.vendorCodeMap, pcode)) {
    const mapped = i.vendorCodeMap[pcode];
    if (Object.prototype.hasOwnProperty.call(RETRYABLE_BY_DEFAULT, mapped)) {
      return createVoiceError(mapped, Object.assign({}, i, { providerCode: pcode }));
    }
  }
  if (typeof i.httpStatus === 'number') return mapHttpStatus(i.httpStatus, Object.assign({}, i, { providerCode: pcode }));
  return createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, Object.assign({}, i, { providerCode: pcode }));
}

// Convert any thrown value into a VoiceError. hasAudio=true means audio bytes
// have already been received: non-cancelled failures become partial_audio_failed
// and must never be auto-retried or treated as complete audio.
function classifyThrownError(err, ctx) {
  const c = ctx || {};
  let classified;
  if (isVoiceError(err)) {
    classified = err;
  } else if ((c.signal && c.signal.aborted) || (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'))) {
    classified = createVoiceError(VOICE_ERROR_CODES.CANCELLED, {
      stage: c.stage, providerId: c.providerId, cause: err
    });
  } else if (err && typeof err.code === 'string' && TIMEOUT_ERROR_CODES.indexOf(err.code) >= 0) {
    classified = createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
      stage: c.stage, providerId: c.providerId, cause: err
    });
  } else if (err && typeof err.code === 'string' && NETWORK_ERROR_CODES.indexOf(err.code) >= 0) {
    classified = createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
      stage: c.stage, providerId: c.providerId, cause: err
    });
  } else {
    classified = createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      stage: c.stage, providerId: c.providerId, cause: err,
      message: err && err.message ? err.message : undefined
    });
  }

  if (c.hasAudio === true && classified.code !== VOICE_ERROR_CODES.CANCELLED &&
      classified.code !== VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED) {
    return createVoiceError(VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED, {
      stage: classified.stage || c.stage || null,
      providerId: classified.providerId || c.providerId || null,
      providerStatus: classified.providerStatus,
      providerCode: classified.providerCode,
      requestId: classified.requestId,
      traceId: classified.traceId,
      originalCode: classified.code,
      retryable: false,
      cause: classified
    });
  }
  return classified;
}

module.exports = {
  VOICE_ERROR_CODES,
  VOICE_ERROR_CODE_LIST,
  RETRYABLE_BY_DEFAULT,
  DEFAULT_MESSAGES,
  isVoiceError,
  isRetryableCode,
  createVoiceError,
  toVoiceErrorJSON,
  mapHttpStatus,
  mapProviderError,
  classifyThrownError
};
