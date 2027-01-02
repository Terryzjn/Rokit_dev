'use strict';

// Rokit unified voice — Phase 0 runtime semantics (pure helpers, no I/O).
// Covers cancellation, timeout, failure classification and retry decisions.

const {
  VOICE_ERROR_CODES,
  createVoiceError,
  classifyThrownError,
  isVoiceError
} = require('./errors');

// Decide whether a failed attempt may be retried.
// attempt is the number of attempts already made (1 = first attempt failed).
function decideRetry(input) {
  const i = input || {};
  const err = i.error;
  const attempt = typeof i.attempt === 'number' ? i.attempt : 1;
  const maxAttempts = typeof i.maxAttempts === 'number' ? i.maxAttempts : 3;
  if (!err) return { retry: false, reason: 'no-error', retryAfterMs: 0 };
  if (i.hasAudio === true) return { retry: false, reason: 'audio-already-started', retryAfterMs: 0 };
  if (isVoiceError(err) && err.code === VOICE_ERROR_CODES.CANCELLED) {
    return { retry: false, reason: 'cancelled', retryAfterMs: 0 };
  }
  if (isVoiceError(err) && (err.code === VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED ||
      err.code === VOICE_ERROR_CODES.CONTENT_POLICY ||
      err.code === VOICE_ERROR_CODES.AUTH_FAILED ||
      err.code === VOICE_ERROR_CODES.AUTH_REQUIRED ||
      err.code === VOICE_ERROR_CODES.INVALID_REQUEST ||
      err.code === VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY)) {
    return { retry: false, reason: 'not-retryable', retryAfterMs: 0 };
  }
  if (err.retryable !== true) return { retry: false, reason: 'not-retryable', retryAfterMs: 0 };
  if (attempt >= maxAttempts) return { retry: false, reason: 'max-attempts', retryAfterMs: 0 };
  return {
    retry: true,
    reason: 'retryable',
    retryAfterMs: typeof err.retryAfterMs === 'number' ? err.retryAfterMs : 0
  };
}

// Race a promise/factory against a timeout and an AbortSignal.
// The caller must pass the same AbortSignal into the underlying operation for
// true cancellation; this helper guarantees prompt rejection and listener cleanup.
function withTimeoutAndSignal(work, options) {
  const o = options || {};
  const signal = o.signal || null;
  const timeoutMs = typeof o.timeoutMs === 'number' && o.timeoutMs > 0 ? o.timeoutMs : null;
  const stage = o.stage || null;
  const providerId = o.providerId || null;

  return new Promise(function (resolve, reject) {
    if (signal && signal.aborted) {
      reject(createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: stage, providerId: providerId }));
      return;
    }
    let settled = false;
    let timer = null;

    function cleanup() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    }
    function finish(fn, value) {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    }
    function onAbort() {
      finish(reject, createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: stage, providerId: providerId }));
    }

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (timeoutMs) {
      timer = setTimeout(function () {
        finish(reject, createVoiceError(VOICE_ERROR_CODES.TIMEOUT, { stage: stage, providerId: providerId }));
      }, timeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }

    let promise;
    try {
      promise = typeof work === 'function' ? work() : work;
    } catch (e) {
      finish(reject, classifyThrownError(e, { signal: signal, stage: stage, providerId: providerId }));
      return;
    }
    Promise.resolve(promise).then(
      function (value) { finish(resolve, value); },
      function (e) { finish(reject, classifyThrownError(e, { signal: signal, stage: stage, providerId: providerId })); }
    );
  });
}

module.exports = { decideRetry, withTimeoutAndSignal };
