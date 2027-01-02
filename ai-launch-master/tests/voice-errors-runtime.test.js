'use strict';

// Phase 0 runtime semantics tests: errors, retry, cancellation, timeout, failure.

const errors = require('../electron/voice/errors');
const runtime = require('../electron/voice/runtime');
const contracts = require('../electron/voice/contracts');
const mocks = require('./helpers/voice-contract-mocks');

function expectVoiceError(fn) {
  try { fn(); } catch (e) { return e; }
  throw new Error('expected function to throw');
}

describe('voice errors · codes and construction', () => {
  it('has unique error codes and boolean retryable defaults', () => {
    const codes = errors.VOICE_ERROR_CODE_LIST;
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(typeof errors.RETRYABLE_BY_DEFAULT[code]).toBe('boolean');
    }
    expect(errors.isRetryableCode('rate_limited')).toBe(true);
    expect(errors.isRetryableCode('timeout')).toBe(true);
    expect(errors.isRetryableCode('network_error')).toBe(true);
    expect(errors.isRetryableCode('server_error')).toBe(true);
    expect(errors.isRetryableCode('auth_failed')).toBe(false);
    expect(errors.isRetryableCode('partial_audio_failed')).toBe(false);
    expect(errors.isRetryableCode('cancelled')).toBe(false);
  });

  it('creates typed VoiceErrors with default and overridden retryability', () => {
    const e = errors.createVoiceError('rate_limited', {
      stage: 'request', providerId: 'p', providerStatus: 429, providerCode: '1002',
      requestId: 'r1', retryAfterMs: 500
    });
    expect(errors.isVoiceError(e)).toBe(true);
    expect(e.name).toBe('VoiceError');
    expect(e.retryable).toBe(true);
    expect(e.providerStatus).toBe(429);
    expect(e.providerCode).toBe('1002');
    expect(e.requestId).toBe('r1');
    expect(e.retryAfterMs).toBe(500);

    const nonRetry = errors.createVoiceError('server_error', { retryable: false });
    expect(nonRetry.retryable).toBe(false);

    const unknown = expectVoiceError(function () { errors.createVoiceError('not_a_code'); });
    expect(unknown).toBeInstanceOf(TypeError);
  });

  it('toVoiceErrorJSON omits cause and keeps safe fields only', () => {
    const cause = new Error('secret-key-leak');
    const e = errors.createVoiceError('auth_failed', { cause: cause, providerStatus: 401, stage: 'connect' });
    const json = errors.toVoiceErrorJSON(e);
    expect(json.code).toBe('auth_failed');
    expect(json.retryable).toBe(false);
    expect(json.stage).toBe('connect');
    expect(json.providerStatus).toBe(401);
    expect(JSON.stringify(json)).not.toContain('secret-key-leak');
    expect(json.cause).toBeUndefined();
    expect(errors.toVoiceErrorJSON(new Error('raw')).code).toBe('protocol_error');
  });
});

describe('voice errors · mapping', () => {
  it('maps HTTP statuses to unified codes', () => {
    expect(errors.mapHttpStatus(400).code).toBe('invalid_request');
    expect(errors.mapHttpStatus(401).code).toBe('auth_failed');
    expect(errors.mapHttpStatus(403).code).toBe('auth_failed');
    expect(errors.mapHttpStatus(404).code).toBe('invalid_request');
    expect(errors.mapHttpStatus(408).code).toBe('timeout');
    expect(errors.mapHttpStatus(429).code).toBe('rate_limited');
    expect(errors.mapHttpStatus(500).code).toBe('server_error');
    expect(errors.mapHttpStatus(503).code).toBe('server_error');
    expect(errors.mapHttpStatus(418).code).toBe('protocol_error');
    const e = errors.mapHttpStatus(429, { providerId: 'mini', retryAfterMs: 1000 });
    expect(e.providerStatus).toBe(429);
    expect(e.providerId).toBe('mini');
    expect(e.retryAfterMs).toBe(1000);
  });

  it('applies vendor code maps before HTTP status fallback', () => {
    const map = {
      '1002': 'rate_limited',
      '1004': 'auth_failed',
      '1008': 'billing_required',
      '1026': 'content_policy'
    };
    expect(errors.mapProviderError({ httpStatus: 400, providerCode: 1002, vendorCodeMap: map }).code).toBe('rate_limited');
    expect(errors.mapProviderError({ httpStatus: 400, providerCode: 1004, vendorCodeMap: map }).code).toBe('auth_failed');
    expect(errors.mapProviderError({ httpStatus: 400, providerCode: 1008, vendorCodeMap: map }).code).toBe('billing_required');
    expect(errors.mapProviderError({ httpStatus: 400, providerCode: 1026, vendorCodeMap: map }).code).toBe('content_policy');
    expect(errors.mapProviderError({ httpStatus: 400, providerCode: 2013, vendorCodeMap: map }).code).toBe('invalid_request');
    expect(errors.mapProviderError({ httpStatus: 429, providerCode: 'unknown', vendorCodeMap: map }).code).toBe('rate_limited');
    expect(errors.mapProviderError({ providerCode: 'x' }).code).toBe('protocol_error');
  });

  it('classifies aborted, timeout, network and unknown thrown values', () => {
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    expect(errors.classifyThrownError(abortErr).code).toBe('cancelled');

    const controller = new AbortController();
    controller.abort();
    expect(errors.classifyThrownError(new Error('x'), { signal: controller.signal }).code).toBe('cancelled');

    const et = new Error('timeout');
    et.code = 'ETIMEDOUT';
    expect(errors.classifyThrownError(et).code).toBe('timeout');

    const en = new Error('refused');
    en.code = 'ECONNREFUSED';
    const net = errors.classifyThrownError(en);
    expect(net.code).toBe('network_error');
    expect(net.retryable).toBe(true);

    expect(errors.classifyThrownError(new Error('boom')).code).toBe('protocol_error');
    expect(errors.classifyThrownError({ code: 'UND_ERR_CONNECT_TIMEOUT' }).code).toBe('timeout');
  });

  it('turns failures after audio started into non-retryable partial_audio_failed', () => {
    const rate = errors.createVoiceError('rate_limited', { requestId: 'r2' });
    const partial = errors.classifyThrownError(rate, { hasAudio: true });
    expect(partial.code).toBe('partial_audio_failed');
    expect(partial.retryable).toBe(false);
    expect(partial.originalCode).toBe('rate_limited');
    expect(partial.requestId).toBe('r2');

    const cancelled = errors.createVoiceError('cancelled');
    expect(errors.classifyThrownError(cancelled, { hasAudio: true }).code).toBe('cancelled');

    const already = errors.createVoiceError('partial_audio_failed');
    expect(errors.classifyThrownError(already, { hasAudio: true }).code).toBe('partial_audio_failed');
  });
});

describe('voice runtime · retry decisions', () => {
  it('retries retryable errors until maxAttempts', () => {
    const e = errors.createVoiceError('rate_limited', { retryAfterMs: 250 });
    expect(runtime.decideRetry({ error: e, attempt: 1, maxAttempts: 3 })).toEqual({
      retry: true, reason: 'retryable', retryAfterMs: 250
    });
    expect(runtime.decideRetry({ error: e, attempt: 2, maxAttempts: 3 }).retry).toBe(true);
    const last = runtime.decideRetry({ error: e, attempt: 3, maxAttempts: 3 });
    expect(last.retry).toBe(false);
    expect(last.reason).toBe('max-attempts');
  });

  it('never retries auth, invalid, policy, cancelled or partial audio failures', () => {
    for (const code of ['auth_failed', 'auth_required', 'invalid_request', 'content_policy', 'unsupported_capability', 'cancelled', 'partial_audio_failed']) {
      const e = errors.createVoiceError(code);
      expect(runtime.decideRetry({ error: e, attempt: 1, maxAttempts: 3 }).retry).toBe(false);
    }
    const retryable = errors.createVoiceError('server_error');
    const withAudio = runtime.decideRetry({ error: retryable, attempt: 1, maxAttempts: 3, hasAudio: true });
    expect(withAudio.retry).toBe(false);
    expect(withAudio.reason).toBe('audio-already-started');
    expect(runtime.decideRetry({ error: new Error('plain'), attempt: 1 }).retry).toBe(false);
    expect(runtime.decideRetry({ error: null, attempt: 1 }).reason).toBe('no-error');
  });
});

describe('voice runtime · timeout and cancellation', () => {
  it('resolves normally before timeout and when a function is supplied', async () => {
    await expect(runtime.withTimeoutAndSignal(Promise.resolve('ok'), { timeoutMs: 100 })).resolves.toBe('ok');
    await expect(runtime.withTimeoutAndSignal(function () { return Promise.resolve(42); }, { timeoutMs: 100 })).resolves.toBe(42);
  });

  it('rejects with timeout VoiceError when the deadline passes', async () => {
    const pending = new Promise(function () {});
    let thrown = null;
    try { await runtime.withTimeoutAndSignal(pending, { timeoutMs: 20, stage: 'ttfb', providerId: 'p' }); } catch (e) { thrown = e; }
    expect(errors.isVoiceError(thrown)).toBe(true);
    expect(thrown.code).toBe('timeout');
    expect(thrown.retryable).toBe(true);
    expect(thrown.stage).toBe('ttfb');
    expect(thrown.providerId).toBe('p');
  });

  it('rejects immediately when signal is already aborted', async () => {
    const c = new AbortController();
    c.abort();
    let thrown = null;
    try { await runtime.withTimeoutAndSignal(Promise.resolve('never'), { signal: c.signal }); } catch (e) { thrown = e; }
    expect(thrown.code).toBe('cancelled');
    expect(thrown.retryable).toBe(false);
  });

  it('rejects as cancelled when the signal aborts mid-flight', async () => {
    const c = new AbortController();
    const pending = new Promise(function () {});
    const p = runtime.withTimeoutAndSignal(pending, { signal: c.signal, timeoutMs: 500 });
    c.abort();
    let thrown = null;
    try { await p; } catch (e) { thrown = e; }
    expect(thrown.code).toBe('cancelled');
  });

  it('classifies a thrown failure and sync factory errors', async () => {
    const en = new Error('refused'); en.code = 'ECONNREFUSED';
    let thrown = null;
    try { await runtime.withTimeoutAndSignal(function () { throw en; }, { timeoutMs: 100 }); } catch (e) { thrown = e; }
    expect(thrown.code).toBe('network_error');

    let thrown2 = null;
    try { await runtime.withTimeoutAndSignal(Promise.reject(new Error('bad')), { timeoutMs: 100 }); } catch (e) { thrown2 = e; }
    expect(thrown2.code).toBe('protocol_error');
  });

  it('late settlement after timeout does not change the result', async () => {
    let resolveLate;
    const p = new Promise(function (resolve) { resolveLate = resolve; });
    let thrown = null;
    try { await runtime.withTimeoutAndSignal(p, { timeoutMs: 15 }); } catch (e) { thrown = e; }
    expect(thrown.code).toBe('timeout');
    resolveLate('late');
    await new Promise(function (r) { setTimeout(r, 10); });
    // nothing else to observe: the promise already rejected once; resolving late is a no-op
    expect(thrown.code).toBe('timeout');
  });
});

describe('voice runtime · mock adapter failure, retry and abort flow', () => {
  it('retries once on rate_limited and succeeds with valid audio result', async () => {
    const adapter = mocks.createMockContentAdapter({ failOnce: true });
    const request = contracts.assertContentTtsRequest({
      providerId: 'p', modelId: 'm', voiceId: 'v', text: 'hello'
    });
    let lastError = null;
    let result = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        result = await adapter.synthesize(request, {});
        break;
      } catch (e) {
        lastError = e;
        const decision = runtime.decideRetry({ error: e, attempt: attempt, maxAttempts: 3 });
        expect(decision.retry).toBe(true);
        expect(decision.retryAfterMs).toBe(50);
      }
    }
    expect(lastError).not.toBeNull();
    expect(errors.isVoiceError(lastError)).toBe(true);
    expect(lastError.code).toBe('rate_limited');
    expect(contracts.validateVoiceAudioResult(result).ok).toBe(true);
    expect(adapter.calls.length).toBe(2);
  });

  it('does not retry when audio was already received (partial failure)', async () => {
    const e = errors.createVoiceError('network_error', { stage: 'stream' });
    const partial = errors.classifyThrownError(e, { hasAudio: true });
    expect(partial.code).toBe('partial_audio_failed');
    expect(runtime.decideRetry({ error: partial, attempt: 1, maxAttempts: 3, hasAudio: true }).retry).toBe(false);
  });

  it('aborts an in-flight mock synthesis as cancelled', async () => {
    const adapter = mocks.createMockContentAdapter({ delayMs: 200 });
    const request = contracts.assertContentTtsRequest({
      providerId: 'p', modelId: 'm', voiceId: 'v', text: 'hello'
    });
    const c = new AbortController();
    const p = adapter.synthesize(request, { signal: c.signal });
    c.abort();
    let thrown = null;
    try { await p; } catch (e) { thrown = e; }
    expect(errors.isVoiceError(thrown)).toBe(true);
    expect(thrown.code).toBe('cancelled');
    expect(runtime.decideRetry({ error: thrown, attempt: 1, maxAttempts: 3 }).retry).toBe(false);
  });

  it('maps a mock provider failure to a typed error without network access', async () => {
    const failure = errors.mapHttpStatus(401, { providerId: 'mock-content' });
    const adapter = mocks.createMockContentAdapter({ error: failure });
    const request = contracts.assertContentTtsRequest({
      providerId: 'p', modelId: 'm', voiceId: 'v', text: 'hello'
    });
    let thrown = null;
    try { await adapter.synthesize(request, {}); } catch (e) { thrown = e; }
    expect(thrown.code).toBe('auth_failed');
    expect(thrown.retryable).toBe(false);
  });
});
