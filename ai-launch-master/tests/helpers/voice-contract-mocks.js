'use strict';

// Test-only contract mocks for Phase 0. Not shipped in electron/.
// They implement the documented Provider/Adapter/Session shapes without any
// network access or provider SDK.

const contracts = require('../../electron/voice/contracts');
const {
  VOICE_ERROR_CODES,
  createVoiceError
} = require('../../electron/voice/errors');

function wait(ms, signal) {
  return new Promise(function (resolve, reject) {
    if (signal && signal.aborted) {
      reject(createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request' }));
      return;
    }
    const timer = setTimeout(function () {
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request' }));
    }
    if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
  });
}

function makeAudioResult(request) {
  return {
    status: 'complete',
    providerId: request.providerId,
    modelId: request.modelId,
    voiceId: request.voiceId,
    audio: {
      kind: 'buffer',
      mime: 'audio/wav',
      format: 'wav',
      sampleRate: 24000,
      channels: 1,
      buffer: Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00])
    },
    timestamps: [{ text: request.text, startMs: 0, endMs: 100, kind: 'sentence' }],
    usage: { characters: request.text.length },
    warnings: []
  };
}

function createMockContentAdapter(behavior) {
  const b = behavior || {};
  const calls = [];
  let failuresLeft = typeof b.failTimes === 'number' ? b.failTimes : (b.failOnce ? 1 : 0);
  return {
    calls: calls,
    async synthesize(request, ctx) {
      const c = ctx || {};
      const normalized = contracts.assertContentTtsRequest(request);
      const signal = c.signal || normalized.signal || null;
      calls.push({ request: normalized, attempt: calls.length + 1 });
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request' });
      }
      if (b.delayMs) await wait(b.delayMs, signal);
      if (b.error && failuresLeft <= 0) throw b.error;
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw b.failError || createVoiceError(VOICE_ERROR_CODES.RATE_LIMITED, {
          stage: 'request', providerStatus: 429, retryAfterMs: 50
        });
      }
      if (b.error) throw b.error;
      if (typeof b.result === 'function') return b.result(normalized);
      if (b.result) return b.result;
      return makeAudioResult(normalized);
    }
  };
}

function createMockContentProvider(opts) {
  const o = opts || {};
  const adapter = o.adapter || createMockContentAdapter(o.behavior);
  const provider = {
    contractVersion: contracts.CONTRACT_VERSION,
    id: o.id || 'mock-content',
    displayName: o.displayName || 'Mock Content Provider',
    authModes: o.authModes || ['api-key'],
    capabilities: Object.assign({
      contentTts: true,
      formats: ['wav', 'pcm'],
      sampleRates: [24000],
      streaming: 'sse',
      timestamps: 'word',
      ssml: true,
      rateControl: true,
      maxCharsPerRequest: 1000,
      maxAudioDurationMs: 600000,
      cancel: true,
      rpm: 60,
      concurrency: 2
    }, o.capabilities || {}),
    models: o.models || [{
      modelId: 'mock-content-1',
      displayName: 'Mock Content 1',
      lifecycle: 'experimental',
      capabilities: o.modelCapabilities
    }],
    probe: async function () { return { ok: true }; },
    createContentAdapter: function () { return adapter; }
  };
  if (o.includeRealtimeAdapter) {
    provider.createRealtimeAdapter = o.createRealtimeAdapter || function () { return createMockRealtimeAdapter(); };
  }
  return provider;
}

function makeRealtimeSession() {
  const handlers = {};
  let current = 'idle';
  const session = {
    sessionId: 'mock-session-1',
    get state() { return current; },
    emit: function (event) {
      (handlers[event.type] || []).forEach(function (fn) { fn(event); });
    },
    connect: async function () {
      if (!contracts.isValidRealtimeTransition(current, 'preparing')) throw new Error('bad transition');
      current = 'preparing';
      if (!contracts.isValidRealtimeTransition(current, 'connecting')) throw new Error('bad transition');
      current = 'connecting';
      if (!contracts.isValidRealtimeTransition(current, 'ready')) throw new Error('bad transition');
      current = 'ready';
      session.emit({ type: 'session.ready', sessionId: session.sessionId, seq: 1 });
      return { ok: true };
    },
    close: async function () {
      if (current !== 'closed') {
        if (current !== 'closing' && contracts.isValidRealtimeTransition(current, 'closing')) current = 'closing';
        if (contracts.isValidRealtimeTransition(current, 'closed')) current = 'closed';
      }
      session.emit({ type: 'session.closed', sessionId: session.sessionId, seq: 2 });
      return { ok: true };
    },
    interrupt: async function (info) {
      if (current === 'speaking' && contracts.isValidRealtimeTransition(current, 'listening')) current = 'listening';
      session.emit({
        type: 'response.interrupted',
        sessionId: session.sessionId,
        itemId: (info && info.itemId) || 'item-1',
        playedMs: (info && info.playedMs) || 0
      });
      return { ok: true };
    },
    on: function (type, fn) { (handlers[type] = handlers[type] || []).push(fn); return session; },
    off: function (type, fn) {
      if (!handlers[type]) return session;
      handlers[type] = handlers[type].filter(function (h) { return h !== fn; });
      return session;
    }
  };
  return session;
}

function createMockRealtimeAdapter() {
  return {
    createSession: function (config) {
      contracts.assertRealtimeSessionConfig(config);
      return makeRealtimeSession();
    }
  };
}

function createMockRealtimeProvider(opts) {
  const o = opts || {};
  return {
    contractVersion: contracts.CONTRACT_VERSION,
    id: o.id || 'mock-realtime',
    displayName: o.displayName || 'Mock Realtime Provider',
    authModes: o.authModes || ['api-key'],
    capabilities: Object.assign({
      realtimeConversation: true,
      formats: ['pcm', 'wav'],
      sampleRates: [24000],
      streaming: 'ws',
      cancel: true
    }, o.capabilities || {}),
    models: o.models || [{
      modelId: 'mock-realtime-1',
      displayName: 'Mock Realtime 1',
      lifecycle: 'experimental'
    }],
    probe: async function () { return { ok: true }; },
    createRealtimeAdapter: function () { return createMockRealtimeAdapter(); }
  };
}

module.exports = {
  createMockContentAdapter,
  createMockContentProvider,
  createMockRealtimeAdapter,
  createMockRealtimeProvider,
  createMockRealtimeSession: makeRealtimeSession,
  makeAudioResult
};
