'use strict';

// Rokit unified voice — Phase 0 contracts (pure, no I/O, no provider adapters).
// See docs/architecture/unified-voice-contracts-phase0.md for the readable spec.

const {
  VOICE_ERROR_CODES,
  VOICE_ERROR_CODE_LIST,
  createVoiceError
} = require('./errors');

const CONTRACT_VERSION = '1.0.0';
const MAX_INLINE_BUFFER_BYTES = 25 * 1024 * 1024; // matches existing voice-engine IPC guard

const WORKFLOW = Object.freeze({
  CONTENT_TTS: 'contentTts',
  REALTIME: 'realtimeConversation'
});

const AUDIO_KINDS = Object.freeze(['file', 'buffer', 'external-url', 'stream']);
const AUDIO_FORMATS = Object.freeze(['wav', 'pcm', 'mp3', 'opus', 'flac', 'aac', 'mulaw', 'alaw']);
const TIMESTAMP_LEVELS = Object.freeze({ none: 0, sentence: 1, word: 2 });
const STREAMING_MODES = Object.freeze(['none', 'http-stream', 'sse', 'ws', 'bidi']);

const BOOLEAN_CAPABILITIES = Object.freeze([
  'contentTts', 'realtimeConversation', 'ssml', 'markdownFilter', 'rateControl',
  'pitchControl', 'voiceClone', 'voiceDesign', 'multiSpeaker', 'asyncJobs',
  'cancel', 'languageHints', 'voiceExpiry'
]);
const NUMERIC_CAPABILITIES = Object.freeze([
  'maxCharsPerRequest', 'maxAudioDurationMs', 'rpm', 'concurrency'
]);

const DEFAULT_CAPABILITIES = Object.freeze({
  contentTts: false,
  realtimeConversation: false,
  formats: Object.freeze([]),
  sampleRates: Object.freeze([]),
  streaming: 'none',
  timestamps: 'none',
  ssml: false,
  markdownFilter: false,
  rateControl: false,
  pitchControl: false,
  voiceClone: false,
  voiceDesign: false,
  multiSpeaker: false,
  maxCharsPerRequest: null,
  maxAudioDurationMs: null,
  asyncJobs: false,
  cancel: false,
  languageHints: false,
  voiceExpiry: false,
  rpm: null,
  concurrency: null
});

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function nonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}
function pushError(errors, field, message) {
  errors.push({ field: field, message: message });
}
function freezeCaps(c) {
  if (Array.isArray(c.formats)) Object.freeze(c.formats);
  if (Array.isArray(c.sampleRates)) Object.freeze(c.sampleRates);
  return Object.freeze(c);
}

// ===== Capabilities =========================================================

function validateCapabilities(input, opts) {
  const errors = [];
  const requireAll = !!(opts && opts.requireAll);
  if (!isPlainObject(input)) {
    pushError(errors, '$', 'capabilities must be an object');
    return { ok: false, errors: errors };
  }
  const allowed = new Set(Object.keys(DEFAULT_CAPABILITIES));
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) pushError(errors, key, 'unknown capability field');
  }
  for (const key of BOOLEAN_CAPABILITIES) {
    if (!(key in input)) {
      if (requireAll) pushError(errors, key, 'missing boolean capability');
      continue;
    }
    if (typeof input[key] !== 'boolean') pushError(errors, key, 'must be boolean');
  }
  for (const key of ['formats', 'sampleRates']) {
    if (!(key in input)) {
      if (requireAll) pushError(errors, key, 'missing list capability');
      continue;
    }
    if (!Array.isArray(input[key])) { pushError(errors, key, 'must be an array'); continue; }
    if (key === 'formats') {
      input[key].forEach(function (f, i) {
        if (typeof f !== 'string' || AUDIO_FORMATS.indexOf(f.toLowerCase()) < 0) {
          pushError(errors, key + '[' + i + ']', 'unsupported audio format');
        }
      });
    } else {
      input[key].forEach(function (n, i) {
        if (!Number.isInteger(n) || n <= 0) pushError(errors, key + '[' + i + ']', 'must be a positive integer');
      });
    }
  }
  if ('streaming' in input && STREAMING_MODES.indexOf(input.streaming) < 0) {
    pushError(errors, 'streaming', 'must be one of ' + STREAMING_MODES.join(', '));
  }
  if ('timestamps' in input && !Object.prototype.hasOwnProperty.call(TIMESTAMP_LEVELS, input.timestamps)) {
    pushError(errors, 'timestamps', 'must be none, sentence or word');
  }
  for (const key of NUMERIC_CAPABILITIES) {
    if (!(key in input)) continue;
    if (input[key] === null) continue;
    if (typeof input[key] !== 'number' || !Number.isFinite(input[key]) || input[key] <= 0) {
      pushError(errors, key, 'must be null or a positive number');
    }
  }
  return { ok: errors.length === 0, errors: errors };
}

function normalizeCapabilities(input) {
  const src = input || {};
  const out = {};
  for (const key of Object.keys(DEFAULT_CAPABILITIES)) {
    if (key === 'formats') out.formats = Array.isArray(src.formats) ? src.formats.map(function (f) { return String(f).toLowerCase(); }) : [];
    else if (key === 'sampleRates') out.sampleRates = Array.isArray(src.sampleRates) ? src.sampleRates.slice() : [];
    else if (BOOLEAN_CAPABILITIES.indexOf(key) >= 0) out[key] = src[key] === true;
    else if (key in src) out[key] = src[key];
    else out[key] = DEFAULT_CAPABILITIES[key];
  }
  return freezeCaps(out);
}

function intersectCapabilities(base, layer) {
  const out = {};
  for (const key of BOOLEAN_CAPABILITIES) {
    out[key] = (key in layer) ? (base[key] === true && layer[key] === true) : base[key];
  }
  if ('formats' in layer) {
    const allowed = new Set(layer.formats.map(function (f) { return f.toLowerCase(); }));
    out.formats = base.formats.filter(function (f) { return allowed.has(f); });
  } else out.formats = base.formats.slice();
  if ('sampleRates' in layer) out.sampleRates = base.sampleRates.filter(function (n) { return layer.sampleRates.indexOf(n) >= 0; });
  else out.sampleRates = base.sampleRates.slice();
  if ('streaming' in layer) out.streaming = base.streaming === layer.streaming ? base.streaming : 'none';
  else out.streaming = base.streaming;
  if ('timestamps' in layer) {
    out.timestamps = TIMESTAMP_LEVELS[layer.timestamps] < TIMESTAMP_LEVELS[base.timestamps] ? layer.timestamps : base.timestamps;
  } else out.timestamps = base.timestamps;
  for (const key of NUMERIC_CAPABILITIES) {
    if (!(key in layer) || layer[key] === null) { out[key] = base[key]; continue; }
    if (base[key] === null) { out[key] = layer[key]; continue; }
    out[key] = Math.min(base[key], layer[key]);
  }
  return freezeCaps(out);
}

// effective = provider ∩ model ∩ voice. Each layer may only narrow capabilities.
function resolveCapabilities(providerCaps, modelCaps, voiceCaps) {
  const layers = [providerCaps, modelCaps, voiceCaps];
  for (let i = 0; i < layers.length; i++) {
    if (layers[i] === undefined || layers[i] === null) continue;
    const v = validateCapabilities(layers[i]);
    if (!v.ok) {
      throw new TypeError('Invalid capabilities at layer ' + i + ': ' + v.errors.map(function (e) { return e.field + ' ' + e.message; }).join('; '));
    }
  }
  let eff = normalizeCapabilities(providerCaps || {});
  if (modelCaps) eff = intersectCapabilities(eff, modelCaps);
  if (voiceCaps) eff = intersectCapabilities(eff, voiceCaps);
  return eff;
}

function streamingSatisfies(actual, required) {
  if (required === 'none') return true;
  if (actual === required) return true;
  if (required === 'ws' && actual === 'bidi') return true;
  return false;
}

function checkCapabilityRequirements(caps, reqs) {
  const effective = caps || DEFAULT_CAPABILITIES;
  const r = reqs || {};
  const missing = [];
  if (r.workflow !== undefined) {
    if (r.workflow === WORKFLOW.CONTENT_TTS) {
      if (effective.contentTts !== true) missing.push({ capability: 'contentTts', required: true, actual: effective.contentTts });
    } else if (r.workflow === WORKFLOW.REALTIME) {
      if (effective.realtimeConversation !== true) missing.push({ capability: 'realtimeConversation', required: true, actual: effective.realtimeConversation });
    } else {
      missing.push({ capability: 'workflow', required: r.workflow, actual: 'unknown' });
    }
  }
  for (const key of BOOLEAN_CAPABILITIES) {
    if (r[key] === true && effective[key] !== true) {
      missing.push({ capability: key, required: true, actual: effective[key] === true });
    }
  }
  if (r.format !== undefined) {
    const want = String(r.format).toLowerCase();
    const has = Array.isArray(effective.formats) && effective.formats.indexOf(want) >= 0;
    if (!has) missing.push({ capability: 'format', required: want, actual: effective.formats });
  }
  if (r.sampleRate !== undefined) {
    const has = Array.isArray(effective.sampleRates) && effective.sampleRates.indexOf(r.sampleRate) >= 0;
    if (!has) missing.push({ capability: 'sampleRate', required: r.sampleRate, actual: effective.sampleRates });
  }
  if (r.streaming !== undefined && !streamingSatisfies(effective.streaming, r.streaming)) {
    missing.push({ capability: 'streaming', required: r.streaming, actual: effective.streaming });
  }
  if (r.timestamps !== undefined) {
    const reqRank = TIMESTAMP_LEVELS[r.timestamps];
    const actRank = TIMESTAMP_LEVELS[effective.timestamps];
    if (reqRank === undefined || actRank === undefined || reqRank > actRank) {
      missing.push({ capability: 'timestamps', required: r.timestamps, actual: effective.timestamps });
    }
  }
  if (typeof r.maxChars === 'number' && typeof effective.maxCharsPerRequest === 'number' &&
      r.maxChars > effective.maxCharsPerRequest) {
    missing.push({ capability: 'maxCharsPerRequest', required: r.maxChars, actual: effective.maxCharsPerRequest });
  }
  if (typeof r.maxAudioDurationMs === 'number' && typeof effective.maxAudioDurationMs === 'number' &&
      r.maxAudioDurationMs > effective.maxAudioDurationMs) {
    missing.push({ capability: 'maxAudioDurationMs', required: r.maxAudioDurationMs, actual: effective.maxAudioDurationMs });
  }
  return { ok: missing.length === 0, missing: missing };
}

function assertCapabilityRequirements(caps, reqs) {
  const res = checkCapabilityRequirements(caps, reqs);
  if (res.ok) return res;
  throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
    message: 'Unsupported voice capability: ' + res.missing.map(function (m) { return m.capability; }).join(', '),
    missing: res.missing
  });
}

// ===== Content TTS request =================================================

const CONTENT_REQUEST_FIELDS = Object.freeze([
  'workflow', 'providerId', 'modelId', 'voiceId', 'text', 'format', 'sampleRate',
  'language', 'instruction', 'style', 'ssml', 'rate', 'pitch', 'volume',
  'timestamps', 'signal', 'meta'
]);

function validateContentTtsRequest(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: [{ field: '$', message: 'request must be an object' }], value: null };
  }
  for (const key of Object.keys(input)) {
    if (CONTENT_REQUEST_FIELDS.indexOf(key) < 0) pushError(errors, key, 'unknown or out-of-scope field');
  }
  if ('workflow' in input && input.workflow !== WORKFLOW.CONTENT_TTS) {
    pushError(errors, 'workflow', 'content TTS request must use workflow ' + WORKFLOW.CONTENT_TTS);
  }
  for (const key of ['providerId', 'modelId', 'voiceId']) {
    if (!nonEmptyString(input[key])) pushError(errors, key, 'must be a non-empty string');
  }
  if (typeof input.text !== 'string' || input.text.trim().length === 0) {
    pushError(errors, 'text', 'must be a non-empty string');
  }
  if ('format' in input && input.format !== undefined) {
    if (typeof input.format !== 'string' || AUDIO_FORMATS.indexOf(input.format.toLowerCase()) < 0) {
      pushError(errors, 'format', 'unsupported audio format');
    }
  }
  if ('sampleRate' in input && input.sampleRate !== undefined) {
    if (!Number.isInteger(input.sampleRate) || input.sampleRate <= 0) pushError(errors, 'sampleRate', 'must be a positive integer');
  }
  if ('language' in input && typeof input.language !== 'string') pushError(errors, 'language', 'must be a string');
  if ('instruction' in input && typeof input.instruction !== 'string') pushError(errors, 'instruction', 'must be a string');
  if ('style' in input && input.style !== undefined && !isPlainObject(input.style)) pushError(errors, 'style', 'must be an object');
  if ('ssml' in input && typeof input.ssml !== 'boolean') pushError(errors, 'ssml', 'must be boolean');
  if ('rate' in input && input.rate !== undefined) {
    if (typeof input.rate !== 'number' || !Number.isFinite(input.rate) || input.rate <= 0) pushError(errors, 'rate', 'must be a positive number');
  }
  if ('pitch' in input && input.pitch !== undefined) {
    if (typeof input.pitch !== 'number' || !Number.isFinite(input.pitch)) pushError(errors, 'pitch', 'must be a finite number');
  }
  if ('volume' in input && input.volume !== undefined) {
    if (typeof input.volume !== 'number' || !Number.isFinite(input.volume) || input.volume < 0) pushError(errors, 'volume', 'must be a non-negative number');
  }
  if ('timestamps' in input && input.timestamps !== undefined &&
      !Object.prototype.hasOwnProperty.call(TIMESTAMP_LEVELS, input.timestamps)) {
    pushError(errors, 'timestamps', 'must be none, sentence or word');
  }
  if ('signal' in input && input.signal !== undefined && input.signal !== null) {
    if (typeof input.signal !== 'object' || typeof input.signal.aborted !== 'boolean') {
      pushError(errors, 'signal', 'must be an AbortSignal-like object');
    }
  }
  if ('meta' in input && input.meta !== undefined) {
    if (!isPlainObject(input.meta)) pushError(errors, 'meta', 'must be an object');
    else {
      for (const k of Object.keys(input.meta)) {
        if (typeof input.meta[k] !== 'string') pushError(errors, 'meta.' + k, 'must be a string');
      }
    }
  }

  let value = null;
  if (errors.length === 0) {
    value = {
      workflow: WORKFLOW.CONTENT_TTS,
      providerId: input.providerId,
      modelId: input.modelId,
      voiceId: input.voiceId,
      text: input.text,
      format: input.format ? input.format.toLowerCase() : 'wav',
      timestamps: input.timestamps || 'none',
      ssml: input.ssml === true
    };
    for (const k of ['sampleRate', 'language', 'instruction', 'style', 'rate', 'pitch', 'volume', 'signal']) {
      if (input[k] !== undefined) value[k] = input[k];
    }
    if (input.meta !== undefined) value.meta = Object.assign({}, input.meta);
  }
  return { ok: errors.length === 0, errors: errors, value: value };
}

function assertContentTtsRequest(input) {
  const res = validateContentTtsRequest(input);
  if (res.ok) return res.value;
  const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
    message: 'Invalid content TTS request: ' + res.errors.map(function (e) { return e.field + ' ' + e.message; }).join('; '),
    stage: 'validate'
  });
  err.errors = res.errors;
  throw err;
}

// ===== Audio result =========================================================

const AUDIO_SOURCE_FIELDS = Object.freeze(['path', 'audioRef', 'buffer', 'url', 'stream', 'streamRef']);

function validateVoiceAudioResult(result, options) {
  const errors = [];
  const opts = options || {};
  const maxInline = typeof opts.maxInlineBufferBytes === 'number' ? opts.maxInlineBufferBytes : MAX_INLINE_BUFFER_BYTES;
  if (!isPlainObject(result)) {
    return { ok: false, errors: [{ field: '$', message: 'audio result must be an object' }] };
  }
  if (result.status !== 'complete') pushError(errors, 'status', 'must be complete (failures are thrown as VoiceError)');
  for (const key of ['providerId', 'modelId', 'voiceId']) {
    if (!nonEmptyString(result[key])) pushError(errors, key, 'must be a non-empty string');
  }
  if (!isPlainObject(result.audio)) {
    pushError(errors, 'audio', 'must be an object');
    return { ok: false, errors: errors };
  }
  const a = result.audio;
  if (AUDIO_KINDS.indexOf(a.kind) < 0) pushError(errors, 'audio.kind', 'must be one of ' + AUDIO_KINDS.join(', '));
  if (typeof a.mime !== 'string' || !/^audio\//i.test(a.mime)) pushError(errors, 'audio.mime', 'must be an audio/* MIME type');
  if (typeof a.format !== 'string' || AUDIO_FORMATS.indexOf(a.format.toLowerCase()) < 0) {
    pushError(errors, 'audio.format', 'unsupported audio format');
  }
  if (!Number.isInteger(a.sampleRate) || a.sampleRate <= 0) pushError(errors, 'audio.sampleRate', 'must be a positive integer');
  if (!Number.isInteger(a.channels) || a.channels <= 0) pushError(errors, 'audio.channels', 'must be a positive integer');
  if ('durationMs' in a && a.durationMs !== undefined && a.durationMs !== null) {
    if (typeof a.durationMs !== 'number' || !Number.isFinite(a.durationMs) || a.durationMs <= 0) {
      pushError(errors, 'audio.durationMs', 'must be a positive number');
    }
  }
  if ('checksum' in a && a.checksum !== undefined && a.checksum !== null && !nonEmptyString(a.checksum)) {
    pushError(errors, 'audio.checksum', 'must be a non-empty string');
  }

  const presentSources = AUDIO_SOURCE_FIELDS.filter(function (k) {
    return a[k] !== undefined && a[k] !== null;
  });
  if (a.kind === 'file') {
    if (!nonEmptyString(a.audioRef) && !nonEmptyString(a.path)) {
      pushError(errors, 'audio.audioRef', 'file audio requires audioRef or path');
    }
    if (presentSources.some(function (k) { return k !== 'audioRef' && k !== 'path'; })) {
      pushError(errors, 'audio', 'file audio must not carry buffer/url/stream');
    }
  } else if (a.kind === 'buffer') {
    const buf = a.buffer;
    const isBytes = (typeof Buffer !== 'undefined' && Buffer.isBuffer(buf)) || (buf instanceof Uint8Array);
    if (!isBytes || buf.length === 0) pushError(errors, 'audio.buffer', 'buffer audio requires non-empty Buffer/Uint8Array');
    else if (buf.length > maxInline) pushError(errors, 'audio.buffer', 'inline buffer exceeds ' + maxInline + ' bytes; use a file reference');
    if (presentSources.some(function (k) { return k !== 'buffer'; })) {
      pushError(errors, 'audio', 'buffer audio must not carry file/url/stream');
    }
  } else if (a.kind === 'external-url') {
    let okUrl = false;
    if (typeof a.url === 'string') {
      try {
        const u = new URL(a.url);
        okUrl = u.protocol === 'http:' || u.protocol === 'https:';
      } catch (_e) { okUrl = false; }
    }
    if (!okUrl) pushError(errors, 'audio.url', 'external-url requires an http(s) URL');
    if (presentSources.some(function (k) { return k !== 'url'; })) {
      pushError(errors, 'audio', 'external-url audio must not carry file/buffer/stream');
    }
    if ('expiresAt' in a && a.expiresAt !== undefined && a.expiresAt !== null) {
      if (typeof a.expiresAt !== 'string' || Number.isNaN(Date.parse(a.expiresAt))) {
        pushError(errors, 'audio.expiresAt', 'must be an ISO date string');
      }
    }
  } else if (a.kind === 'stream') {
    const okStream = (a.stream && typeof a.stream === 'object') || nonEmptyString(a.streamRef);
    if (!okStream) pushError(errors, 'audio.stream', 'stream audio requires stream object or streamRef');
    if (presentSources.some(function (k) { return k !== 'stream' && k !== 'streamRef'; })) {
      pushError(errors, 'audio', 'stream audio must not carry file/buffer/url');
    }
  }

  if ('timestamps' in result && result.timestamps !== undefined && result.timestamps !== null) {
    if (!Array.isArray(result.timestamps)) pushError(errors, 'timestamps', 'must be an array');
    else {
      result.timestamps.forEach(function (t, i) {
        if (!isPlainObject(t)) { pushError(errors, 'timestamps[' + i + ']', 'must be an object'); return; }
        if (!nonEmptyString(t.text)) pushError(errors, 'timestamps[' + i + '].text', 'must be a non-empty string');
        if (typeof t.startMs !== 'number' || !Number.isFinite(t.startMs) || t.startMs < 0) {
          pushError(errors, 'timestamps[' + i + '].startMs', 'must be a non-negative number');
        }
        if (typeof t.endMs !== 'number' || !Number.isFinite(t.endMs) || t.endMs < 0) {
          pushError(errors, 'timestamps[' + i + '].endMs', 'must be a non-negative number');
        } else if (typeof t.startMs === 'number' && t.endMs < t.startMs) {
          pushError(errors, 'timestamps[' + i + '].endMs', 'must be >= startMs');
        }
        if (t.kind !== 'sentence' && t.kind !== 'word') pushError(errors, 'timestamps[' + i + '].kind', 'must be sentence or word');
      });
    }
  }
  if ('usage' in result && result.usage !== undefined && result.usage !== null) {
    if (!isPlainObject(result.usage)) pushError(errors, 'usage', 'must be an object');
    else {
      for (const k of Object.keys(result.usage)) {
        const v = result.usage[k];
        if (v === undefined || v === null) continue;
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) pushError(errors, 'usage.' + k, 'must be a non-negative number');
      }
    }
  }
  if ('warnings' in result && result.warnings !== undefined && result.warnings !== null) {
    if (!Array.isArray(result.warnings) || result.warnings.some(function (w) { return typeof w !== 'string'; })) {
      pushError(errors, 'warnings', 'must be an array of strings');
    }
  }
  if ('providerRequestId' in result && result.providerRequestId !== undefined && result.providerRequestId !== null &&
      !nonEmptyString(result.providerRequestId)) {
    pushError(errors, 'providerRequestId', 'must be a non-empty string');
  }
  return { ok: errors.length === 0, errors: errors };
}

function assertVoiceAudioResult(result, options) {
  const res = validateVoiceAudioResult(result, options);
  if (res.ok) return result;
  const err = createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
    message: 'Invalid voice audio result: ' + res.errors.map(function (e) { return e.field + ' ' + e.message; }).join('; '),
    stage: 'complete'
  });
  err.errors = res.errors;
  throw err;
}

// ===== Provider =============================================================

function validateModelDescriptor(model) {
  const errors = [];
  if (!isPlainObject(model)) {
    return { ok: false, errors: [{ field: '$', message: 'model descriptor must be an object' }] };
  }
  if (!nonEmptyString(model.modelId)) pushError(errors, 'modelId', 'must be a non-empty string');
  if (!nonEmptyString(model.displayName)) pushError(errors, 'displayName', 'must be a non-empty string');
  if ('lifecycle' in model && model.lifecycle !== undefined) {
    const allowed = ['current', 'preview', 'legacy', 'deprecated', 'experimental'];
    if (allowed.indexOf(model.lifecycle) < 0) pushError(errors, 'lifecycle', 'unsupported lifecycle');
  }
  if ('capabilities' in model && model.capabilities !== undefined) {
    const v = validateCapabilities(model.capabilities);
    if (!v.ok) v.errors.forEach(function (e) { pushError(errors, 'capabilities.' + e.field, e.message); });
  }
  return { ok: errors.length === 0, errors: errors };
}

function validateProvider(provider) {
  const errors = [];
  if (!isPlainObject(provider)) {
    return { ok: false, errors: [{ field: '$', message: 'provider must be an object' }] };
  }
  if (provider.contractVersion !== CONTRACT_VERSION) {
    pushError(errors, 'contractVersion', 'must equal ' + CONTRACT_VERSION);
  }
  if (typeof provider.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(provider.id)) {
    pushError(errors, 'id', 'must be a lowercase kebab-case id');
  }
  if (!nonEmptyString(provider.displayName)) pushError(errors, 'displayName', 'must be a non-empty string');
  if (!Array.isArray(provider.authModes) || provider.authModes.length === 0 ||
      provider.authModes.some(function (m) { return !nonEmptyString(m); })) {
    pushError(errors, 'authModes', 'must be a non-empty array of strings');
  }
  const capsValidation = validateCapabilities(provider.capabilities);
  if (!capsValidation.ok) {
    capsValidation.errors.forEach(function (e) { pushError(errors, 'capabilities.' + e.field, e.message); });
  }
  const caps = normalizeCapabilities(isPlainObject(provider.capabilities) ? provider.capabilities : {});
  if (!caps.contentTts && !caps.realtimeConversation) {
    pushError(errors, 'capabilities', 'provider must enable contentTts and/or realtimeConversation');
  }
  if (caps.contentTts && typeof provider.createContentAdapter !== 'function') {
    pushError(errors, 'createContentAdapter', 'required when capabilities.contentTts is true');
  }
  if (caps.realtimeConversation && typeof provider.createRealtimeAdapter !== 'function') {
    pushError(errors, 'createRealtimeAdapter', 'required when capabilities.realtimeConversation is true');
  }
  if (!Array.isArray(provider.models) || provider.models.length === 0) {
    pushError(errors, 'models', 'must be a non-empty array of model descriptors');
  } else {
    const seen = new Set();
    provider.models.forEach(function (m, i) {
      const mv = validateModelDescriptor(m);
      if (!mv.ok) mv.errors.forEach(function (e) { pushError(errors, 'models[' + i + '].' + e.field, e.message); });
      else if (seen.has(m.modelId)) pushError(errors, 'models[' + i + '].modelId', 'duplicate modelId');
      else seen.add(m.modelId);
    });
  }
  if ('probe' in provider && provider.probe !== undefined && typeof provider.probe !== 'function') {
    pushError(errors, 'probe', 'must be a function when present');
  }
  return { ok: errors.length === 0, errors: errors };
}

function assertValidProvider(provider) {
  const res = validateProvider(provider);
  if (res.ok) return provider;
  const err = new TypeError('Invalid voice provider: ' + res.errors.map(function (e) { return e.field + ' ' + e.message; }).join('; '));
  err.errors = res.errors;
  throw err;
}

// ===== Realtime =============================================================

const REALTIME_SESSION_STATES = Object.freeze([
  'idle', 'preparing', 'connecting', 'ready', 'listening', 'speaking', 'closing', 'closed', 'error'
]);

const REALTIME_TRANSITIONS = Object.freeze({
  idle: Object.freeze(['preparing']),
  preparing: Object.freeze(['connecting', 'closing', 'error']),
  connecting: Object.freeze(['ready', 'closing', 'error']),
  ready: Object.freeze(['listening', 'speaking', 'closing', 'error']),
  listening: Object.freeze(['speaking', 'ready', 'closing', 'error']),
  speaking: Object.freeze(['listening', 'ready', 'closing', 'error']),
  closing: Object.freeze(['closed', 'error']),
  error: Object.freeze(['closing', 'closed']),
  closed: Object.freeze([])
});

const REALTIME_TRANSPORTS = Object.freeze(['webrtc', 'websocket']);

const REALTIME_EVENT_TYPES = Object.freeze([
  'session.ready', 'session.closed',
  'input.speech_started', 'input.speech_stopped',
  'response.audio_delta', 'response.audio_done',
  'response.transcript_delta', 'response.transcript_done',
  'response.interrupted', 'tool_call', 'error'
]);

const REALTIME_SESSION_METHODS = Object.freeze([
  'connect', 'close', 'interrupt', 'on', 'off'
]);

const REALTIME_CONFIG_FIELDS = Object.freeze([
  'workflow', 'providerId', 'modelId', 'voiceId', 'transport', 'instructions', 'tools', 'audio'
]);

function isValidRealtimeTransition(from, to) {
  return Object.prototype.hasOwnProperty.call(REALTIME_TRANSITIONS, from) &&
    REALTIME_TRANSITIONS[from].indexOf(to) >= 0;
}

function validateRealtimeSessionConfig(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: [{ field: '$', message: 'realtime session config must be an object' }], value: null };
  }
  for (const key of Object.keys(input)) {
    if (REALTIME_CONFIG_FIELDS.indexOf(key) < 0) {
      pushError(errors, key, 'unknown or out-of-scope field for realtime session config');
    }
  }
  if ('workflow' in input && input.workflow !== WORKFLOW.REALTIME) {
    pushError(errors, 'workflow', 'realtime session config must use workflow ' + WORKFLOW.REALTIME);
  }
  for (const key of ['providerId', 'modelId', 'voiceId']) {
    if (!nonEmptyString(input[key])) pushError(errors, key, 'must be a non-empty string');
  }
  if (REALTIME_TRANSPORTS.indexOf(input.transport) < 0) {
    pushError(errors, 'transport', 'must be one of ' + REALTIME_TRANSPORTS.join(', '));
  }
  if ('instructions' in input && input.instructions !== undefined && typeof input.instructions !== 'string') {
    pushError(errors, 'instructions', 'must be a string');
  }
  if ('tools' in input && input.tools !== undefined) {
    if (!Array.isArray(input.tools) || input.tools.some(function (t) { return !isPlainObject(t); })) {
      pushError(errors, 'tools', 'must be an array of objects');
    }
  }
  if ('audio' in input && input.audio !== undefined) {
    if (!isPlainObject(input.audio)) pushError(errors, 'audio', 'must be an object');
    else {
      if ('inputFormat' in input.audio && input.audio.inputFormat !== undefined &&
          AUDIO_FORMATS.indexOf(String(input.audio.inputFormat).toLowerCase()) < 0) {
        pushError(errors, 'audio.inputFormat', 'unsupported audio format');
      }
      if ('outputFormat' in input.audio && input.audio.outputFormat !== undefined &&
          AUDIO_FORMATS.indexOf(String(input.audio.outputFormat).toLowerCase()) < 0) {
        pushError(errors, 'audio.outputFormat', 'unsupported audio format');
      }
      if ('sampleRate' in input.audio && input.audio.sampleRate !== undefined &&
          (!Number.isInteger(input.audio.sampleRate) || input.audio.sampleRate <= 0)) {
        pushError(errors, 'audio.sampleRate', 'must be a positive integer');
      }
      if ('channels' in input.audio && input.audio.channels !== undefined &&
          (!Number.isInteger(input.audio.channels) || input.audio.channels <= 0)) {
        pushError(errors, 'audio.channels', 'must be a positive integer');
      }
    }
  }
  let value = null;
  if (errors.length === 0) {
    value = {
      workflow: WORKFLOW.REALTIME,
      providerId: input.providerId,
      modelId: input.modelId,
      voiceId: input.voiceId,
      transport: input.transport
    };
    if (input.instructions !== undefined) value.instructions = input.instructions;
    if (input.tools !== undefined) value.tools = input.tools.map(function (t) { return Object.assign({}, t); });
    if (input.audio !== undefined) value.audio = Object.assign({}, input.audio);
  }
  return { ok: errors.length === 0, errors: errors, value: value };
}

function assertRealtimeSessionConfig(input) {
  const res = validateRealtimeSessionConfig(input);
  if (res.ok) return res.value;
  const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
    message: 'Invalid realtime session config: ' + res.errors.map(function (e) { return e.field + ' ' + e.message; }).join('; '),
    stage: 'validate'
  });
  err.errors = res.errors;
  throw err;
}

function validateRealtimeEvent(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: [{ field: '$', message: 'realtime event must be an object' }] };
  }
  if (REALTIME_EVENT_TYPES.indexOf(input.type) < 0) {
    pushError(errors, 'type', 'unsupported realtime event type');
  }
  if (!nonEmptyString(input.sessionId)) pushError(errors, 'sessionId', 'must be a non-empty string');
  if ('seq' in input && input.seq !== undefined) {
    if (!Number.isInteger(input.seq) || input.seq < 0) pushError(errors, 'seq', 'must be a non-negative integer');
  }
  if (input.type === 'error') {
    if (!nonEmptyString(input.code) || VOICE_ERROR_CODE_LIST.indexOf(input.code) < 0) {
      pushError(errors, 'code', 'must be a unified voice error code');
    }
    if (!nonEmptyString(input.message)) pushError(errors, 'message', 'must be a non-empty string');
  }
  if (input.type === 'response.interrupted') {
    if (!nonEmptyString(input.itemId)) pushError(errors, 'itemId', 'must be a non-empty string');
    if (typeof input.playedMs !== 'number' || !Number.isFinite(input.playedMs) || input.playedMs < 0) {
      pushError(errors, 'playedMs', 'must be a non-negative number');
    }
  }
  if (input.type === 'tool_call') {
    if (!nonEmptyString(input.callId)) pushError(errors, 'callId', 'must be a non-empty string');
    if (!nonEmptyString(input.name)) pushError(errors, 'name', 'must be a non-empty string');
  }
  return { ok: errors.length === 0, errors: errors };
}

// ===== Adapter / session interfaces ========================================

function validateContentAdapter(adapter) {
  const errors = [];
  if (!isPlainObject(adapter)) return { ok: false, errors: [{ field: '$', message: 'content adapter must be an object' }] };
  if (typeof adapter.synthesize !== 'function') pushError(errors, 'synthesize', 'must be a function (request, ctx) => Promise<VoiceAudioResult>');
  return { ok: errors.length === 0, errors: errors };
}

function validateRealtimeAdapter(adapter) {
  const errors = [];
  if (!isPlainObject(adapter)) return { ok: false, errors: [{ field: '$', message: 'realtime adapter must be an object' }] };
  if (typeof adapter.createSession !== 'function') pushError(errors, 'createSession', 'must be a function (config) => RealtimeSession');
  return { ok: errors.length === 0, errors: errors };
}

function validateRealtimeSession(session) {
  const errors = [];
  if (!isPlainObject(session)) return { ok: false, errors: [{ field: '$', message: 'realtime session must be an object' }] };
  for (const m of REALTIME_SESSION_METHODS) {
    if (typeof session[m] !== 'function') pushError(errors, m, 'must be a function');
  }
  if (REALTIME_SESSION_STATES.indexOf(session.state) < 0) pushError(errors, 'state', 'must be a realtime session state');
  return { ok: errors.length === 0, errors: errors };
}

// ===== Online Provider Descriptor ===========================================

const PROVIDER_DESCRIPTOR_VERSION = '1.0.0';
const ONLINE_SERVICE_KIND = 'ONLINE_SERVICE';
const LEGACY_COMPAT_PROVIDER_IDS = Object.freeze(['aliyun-minimax']);
const LEGACY_COMPAT_CAPABILITY_IDS = Object.freeze(['tts:aliyun-minimax.content']);

// The capability catalog is the single source of truth for issuer, apiProduct,
// authScheme, endpointProfile, regions, defaultRegion, pilot, status,
// allowedAccountTypes and policy. Descriptors may never duplicate or override
// any of these fields (nor legacy credential slot/fallback details).
const DESCRIPTOR_FORBIDDEN_FIELDS = Object.freeze([
  'issuer', 'apiProduct', 'authScheme', 'endpointProfile', 'supportedRegions',
  'defaultRegion', 'pilot', 'allowedAccountTypes', 'accountTypePolicy',
  'policy', 'policies', 'policyOverrides', 'credentialSlots', 'credentialSlot',
  'legacyCredentialSlot', 'legacyCredentialSlots', 'credentialFallbackPriority',
  'credentialFallback', 'credentialRef', 'credentials'
]);

function _capabilityCatalog() {
  // Lazy require keeps contracts loadable in isolation and avoids startup cycles.
  return require('../ai/capability-catalog');
}

function _lookupCatalogCapability(capabilityId, options) {
  if (options && options.capability && typeof options.capability === 'object') return options.capability;
  const catalog = options && options.catalog ? options.catalog : _capabilityCatalog();
  if (!catalog || typeof catalog.getCapability !== 'function') return null;
  return catalog.getCapability(capabilityId) || null;
}

function _walkForbiddenDescriptorFields(value, path, errors, seen) {
  if (!isPlainObject(value)) return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (DESCRIPTOR_FORBIDDEN_FIELDS.indexOf(key) >= 0) {
      const forbiddenPath = path ? path + '.' + key : key;
      pushError(errors, forbiddenPath, 'descriptor_forbidden_field: ' + key + ' is owned by capability catalog/policy');
    }
    if (isPlainObject(value[key])) _walkForbiddenDescriptorFields(value[key], path ? path + '.' + key : key, errors, seen);
    else if (Array.isArray(value[key])) {
      for (let i = 0; i < value[key].length; i++) {
        if (isPlainObject(value[key][i])) {
          _walkForbiddenDescriptorFields(value[key][i], (path ? path + '.' : '') + key + '[' + i + ']', errors, seen);
        }
      }
    }
  }
}

function _normalizeDescriptorBinding(entry) {
  if (typeof entry === 'string') {
    return { id: entry.trim(), mode: 'managed' };
  }
  if (!isPlainObject(entry)) return { id: null, mode: 'managed', invalid: true };
  const id = entry.id !== undefined ? entry.id : entry.capabilityId;
  return {
    id: typeof id === 'string' ? id.trim() : null,
    mode: entry.mode === undefined ? 'managed' : entry.mode
  };
}

function normalizeDescriptorCapabilityBindings(descriptor) {
  if (!isPlainObject(descriptor) || !Array.isArray(descriptor.capabilities)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of descriptor.capabilities) {
    const binding = _normalizeDescriptorBinding(entry);
    if (!binding.id || seen.has(binding.id)) continue;
    seen.add(binding.id);
    out.push({ id: binding.id, mode: binding.mode || 'managed' });
  }
  return out;
}

function _sameDescriptorMetadataValue(a, b) {
  const av = a === undefined ? null : a;
  const bv = b === undefined ? null : b;
  if (av && bv && typeof av === 'object' && typeof bv === 'object' && !Array.isArray(av) && !Array.isArray(bv)) {
    const ak = Object.keys(av).sort();
    const bk = Object.keys(bv).sort();
    if (ak.length !== bk.length) return false;
    for (let i = 0; i < ak.length; i++) {
      if (ak[i] !== bk[i]) return false;
      if (String(av[ak[i]]) !== String(bv[bk[i]])) return false;
    }
    return true;
  }
  return JSON.stringify(av) === JSON.stringify(bv);
}

function _endpointProfilesMatch(profile, catalogProfile) {
  if (!profile || !catalogProfile) return false;
  const keys = [
    'profileId', 'protocol', 'transport', 'method', 'hostTemplate', 'hostByRegion',
    'path', 'regionScoped', 'workspaceScoped', 'groupIdRequired', 'confirmed'
  ];
  for (const k of keys) {
    if (!_sameDescriptorMetadataValue(profile[k], catalogProfile[k])) return false;
  }
  return true;
}

function _isLegacyCompatIdAllowed(descriptorId, capabilityId) {
  return LEGACY_COMPAT_PROVIDER_IDS.indexOf(descriptorId) >= 0 &&
    LEGACY_COMPAT_CAPABILITY_IDS.indexOf(capabilityId) >= 0;
}

function validateDescriptorCapabilityBinding(descriptor, capabilityInput, options) {
  const errors = [];
  const opts = options || {};
  if (!isPlainObject(descriptor)) {
    pushError(errors, '$', 'descriptor must be an object');
    return { ok: false, errors: errors };
  }
  let capability = null;
  if (typeof capabilityInput === 'string') {
    capability = _lookupCatalogCapability(capabilityInput, opts);
  } else if (isPlainObject(capabilityInput)) {
    capability = capabilityInput;
  } else if (opts.capabilityId) {
    capability = _lookupCatalogCapability(opts.capabilityId, opts);
  }
  const capabilityId = capability && capability.capabilityId
    ? capability.capabilityId
    : (typeof capabilityInput === 'string' ? capabilityInput : (opts.capabilityId || null));
  if (!capability) {
    pushError(errors, 'capabilities', 'capability_not_found: ' + String(capabilityId || ''));
    return { ok: false, errors: errors };
  }
  if (!nonEmptyString(capability.capabilityId)) {
    pushError(errors, 'capabilities', 'capability_invalid');
  }
  if (capability.implementationStatus !== 'implemented') {
    pushError(errors, 'capabilities', 'capability_not_implemented: ' + capability.capabilityId);
  }
  if (capability.surface !== undefined && capability.surface !== 'voice-online') {
    pushError(errors, 'capabilities', 'capability_surface_mismatch: ' + String(capability.surface));
  }

  let mode = opts.mode;
  if (!mode) {
    const bindings = normalizeDescriptorCapabilityBindings(descriptor);
    const match = bindings.find(function (b) { return b.id === capability.capabilityId; });
    mode = match ? match.mode : 'managed';
  }
  if (mode !== 'managed' && mode !== 'legacy-compat') {
    pushError(errors, 'capabilities', 'descriptor_invalid: unsupported capability mode');
  }

  if (mode === 'legacy-compat') {
    if (!_isLegacyCompatIdAllowed(descriptor.id, capability.capabilityId)) {
      pushError(errors, 'capabilities', 'invalid_legacy_compat_descriptor: only the explicit aliyun-minimax legacy capability is allowed');
    }
    if (capability.pilot === true) {
      pushError(errors, 'capabilities', 'invalid_legacy_compat_descriptor: legacy-compat capability must not be pilot');
    }
    if (capability.endpointProfile) {
      pushError(errors, 'capabilities', 'invalid_legacy_compat_descriptor: legacy-compat must not fabricate/replace endpointProfile');
    }
    const accountTypes = capability.requirements && Array.isArray(capability.requirements.allowedAccountTypes)
      ? capability.requirements.allowedAccountTypes : null;
    if (accountTypes && accountTypes.some(function (t) { return t !== 'unknown'; })) {
      pushError(errors, 'capabilities', 'invalid_legacy_compat_descriptor: only unknown account type may remain legacy-compat');
    }
  } else if (!capability.endpointProfile) {
    pushError(errors, 'capabilities', 'capability_endpoint_profile_missing: ' + capability.capabilityId);
  }

  const pmeta = opts.providerMetadata && typeof opts.providerMetadata === 'object' ? opts.providerMetadata : null;
  if (pmeta) {
    const req = capability.requirements || {};
    const requiredIssuers = Array.isArray(req.requiredIssuers) ? req.requiredIssuers : [];
    const forbiddenIssuers = Array.isArray(req.forbiddenIssuers) ? req.forbiddenIssuers : [];
    const requiredProducts = Array.isArray(req.requiredProducts) ? req.requiredProducts : [];
    if (pmeta.issuer !== capability.issuer) {
      pushError(errors, 'issuer', 'metadata_mismatch:issuer');
    }
    if (requiredIssuers.length > 0 && requiredIssuers.indexOf(pmeta.issuer) < 0) {
      pushError(errors, 'issuer', 'issuer_not_allowed');
    }
    if (forbiddenIssuers.indexOf(pmeta.issuer) >= 0) {
      pushError(errors, 'issuer', 'issuer_forbidden');
    }
    if (pmeta.apiProduct !== capability.apiProduct) {
      pushError(errors, 'apiProduct', 'metadata_mismatch:api_product');
    }
    if (requiredProducts.length > 0 && requiredProducts.indexOf(pmeta.apiProduct) < 0) {
      pushError(errors, 'apiProduct', 'api_product_not_allowed');
    }
    const capScheme = capability.providerAuthScheme || capability.authScheme || null;
    if (pmeta.authScheme !== capScheme) {
      pushError(errors, 'authScheme', 'metadata_mismatch:auth_scheme');
    }
    if (mode === 'legacy-compat') {
      if (pmeta.endpointProfile) {
        pushError(errors, 'endpointProfile', 'invalid_legacy_compat_descriptor: endpointProfile must remain absent');
      }
    } else if (!_endpointProfilesMatch(pmeta.endpointProfile, capability.endpointProfile)) {
      pushError(errors, 'endpointProfile', pmeta.endpointProfile ? 'metadata_mismatch:endpoint_profile' : 'metadata_mismatch:endpoint_profile_missing');
    }
  }
  return { ok: errors.length === 0, errors: errors };
}

function validateProviderDescriptor(descriptor, options) {
  const errors = [];
  const opts = options || {};
  if (!isPlainObject(descriptor)) {
    return { ok: false, errors: [{ field: '$', message: 'provider descriptor must be an object' }] };
  }
  _walkForbiddenDescriptorFields(descriptor, '', errors, new Set());
  if (descriptor.descriptorVersion !== PROVIDER_DESCRIPTOR_VERSION) {
    pushError(errors, 'descriptorVersion', 'must equal ' + PROVIDER_DESCRIPTOR_VERSION);
  }
  if (typeof descriptor.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(descriptor.id)) {
    pushError(errors, 'id', 'must be a lowercase kebab-case id');
  }
  if (descriptor.id === 'local-xtts') {
    pushError(errors, 'id', 'descriptor_invalid: local-xtts cannot be registered as an online provider');
  }
  if (!nonEmptyString(descriptor.displayName)) pushError(errors, 'displayName', 'must be a non-empty string');
  if (descriptor.kind !== ONLINE_SERVICE_KIND || descriptor.providerKind !== ONLINE_SERVICE_KIND) {
    pushError(errors, 'kind', 'online provider descriptor must use kind/providerKind ' + ONLINE_SERVICE_KIND);
  }
  if (descriptor.isLocal !== false) pushError(errors, 'isLocal', 'online provider descriptor must set isLocal to false');
  if (!Array.isArray(descriptor.authModes) || descriptor.authModes.length === 0 ||
      descriptor.authModes.some(function (m) { return !nonEmptyString(m); })) {
    pushError(errors, 'authModes', 'must be a non-empty array of strings');
  }
  if (descriptor.workflow !== undefined && descriptor.workflow !== WORKFLOW.CONTENT_TTS) {
    pushError(errors, 'workflow', 'descriptor workflow must be ' + WORKFLOW.CONTENT_TTS);
  }
  if (!Array.isArray(descriptor.capabilities) || descriptor.capabilities.length === 0) {
    pushError(errors, 'capabilities', 'must be a non-empty array of capability associations');
  } else {
    for (let i = 0; i < descriptor.capabilities.length; i++) {
      const raw = descriptor.capabilities[i];
      const binding = _normalizeDescriptorBinding(raw);
      if (binding.invalid) {
        pushError(errors, 'capabilities[' + i + ']', 'must be a capability id string or { id, mode } object');
        continue;
      }
      if (!nonEmptyString(binding.id)) {
        pushError(errors, 'capabilities[' + i + '].id', 'must be a non-empty capability id');
        continue;
      }
      if (binding.mode !== 'managed' && binding.mode !== 'legacy-compat') {
        pushError(errors, 'capabilities[' + i + '].mode', 'must be managed or legacy-compat');
        continue;
      }
      if (opts.validateCapabilities !== false) {
        const bindingRes = validateDescriptorCapabilityBinding(descriptor, binding.id, Object.assign({}, opts, { mode: binding.mode }));
        if (!bindingRes.ok) {
          bindingRes.errors.forEach(function (e) {
            pushError(errors, 'capabilities[' + i + ']' + (e.field && e.field !== 'capabilities' ? '.' + e.field : ''), e.message);
          });
        }
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(descriptor, 'legacyCompat')) {
    const lc = descriptor.legacyCompat;
    const isAllowed = LEGACY_COMPAT_PROVIDER_IDS.indexOf(descriptor.id) >= 0;
    if (!isPlainObject(lc)) {
      pushError(errors, 'legacyCompat', 'must be an object');
    } else {
      if (!isAllowed) {
        pushError(errors, 'legacyCompat', 'invalid_legacy_compat_descriptor: legacy-compat is restricted to aliyun-minimax');
      }
      if (lc.mode !== undefined && lc.mode !== 'legacy-compat') {
        pushError(errors, 'legacyCompat.mode', 'must equal legacy-compat');
      }
      if (lc.allowMissingEndpointProfile !== undefined && lc.allowMissingEndpointProfile !== true) {
        pushError(errors, 'legacyCompat.allowMissingEndpointProfile', 'only true is allowed for the explicit legacy-compat descriptor');
      }
    }
  }

  const bindings = normalizeDescriptorCapabilityBindings(descriptor);
  const hasLegacyMode = bindings.some(function (b) { return b.mode === 'legacy-compat'; });
  if (LEGACY_COMPAT_PROVIDER_IDS.indexOf(descriptor.id) >= 0 && !hasLegacyMode) {
    pushError(errors, 'capabilities', 'invalid_legacy_compat_descriptor: aliyun-minimax must use explicit legacy-compat mode');
  }
  if (LEGACY_COMPAT_PROVIDER_IDS.indexOf(descriptor.id) < 0 && hasLegacyMode) {
    pushError(errors, 'capabilities', 'invalid_legacy_compat_descriptor: legacy-compat is restricted to aliyun-minimax');
  }
  if (hasLegacyMode && bindings.some(function (b) { return b.mode !== 'legacy-compat'; })) {
    pushError(errors, 'capabilities', 'invalid_legacy_compat_descriptor: mixed managed and legacy-compat capabilities are not allowed');
  }

  return { ok: errors.length === 0, errors: errors };
}

function assertValidProviderDescriptor(descriptor, options) {
  const res = validateProviderDescriptor(descriptor, options);
  if (res.ok) return descriptor;
  const err = new TypeError('Invalid online provider descriptor: ' + res.errors.map(function (e) {
    return e.field + ' ' + e.message;
  }).join('; '));
  err.code = 'invalid_provider_descriptor';
  err.errors = res.errors;
  throw err;
}

function validateProviderAgainstDescriptor(provider, descriptor, options) {
  const errors = [];
  const opts = options || {};
  const pv = validateProvider(provider);
  if (!pv.ok) {
    pv.errors.forEach(function (e) { pushError(errors, 'provider.' + e.field, e.message); });
  }
  if (!isPlainObject(descriptor)) {
    pushError(errors, 'descriptor', 'descriptor must be an object');
    return { ok: false, errors: errors };
  }
  if (provider && provider.id !== descriptor.id) {
    pushError(errors, 'id', 'provider_descriptor_mismatch:id');
  }
  if (provider && (provider.kind !== ONLINE_SERVICE_KIND || provider.providerKind !== ONLINE_SERVICE_KIND || provider.isLocal !== false)) {
    pushError(errors, 'kind', 'provider_descriptor_mismatch:kind');
  }
  const providerMetadata = {
    issuer: provider && provider.issuer,
    apiProduct: provider && provider.apiProduct,
    authScheme: provider && provider.authScheme,
    endpointProfile: provider && provider.endpointProfile
  };
  const bindings = normalizeDescriptorCapabilityBindings(descriptor);
  for (const binding of bindings) {
    const res = validateDescriptorCapabilityBinding(descriptor, binding.id, Object.assign({}, opts, {
      mode: binding.mode,
      providerMetadata: providerMetadata
    }));
    if (!res.ok) {
      res.errors.forEach(function (e) { pushError(errors, 'capabilities.' + binding.id + '.' + e.field, e.message); });
    }
  }
  return { ok: errors.length === 0, errors: errors };
}

function assertProviderAgainstDescriptor(provider, descriptor, options) {
  const res = validateProviderAgainstDescriptor(provider, descriptor, options);
  if (res.ok) return provider;
  const err = new TypeError('Provider does not match descriptor: ' + res.errors.map(function (e) {
    return e.field + ' ' + e.message;
  }).join('; '));
  err.code = 'provider_descriptor_mismatch';
  err.errors = res.errors;
  throw err;
}

module.exports = {
  CONTRACT_VERSION,
  MAX_INLINE_BUFFER_BYTES,
  WORKFLOW,
  AUDIO_KINDS,
  AUDIO_FORMATS,
  TIMESTAMP_LEVELS,
  STREAMING_MODES,
  BOOLEAN_CAPABILITIES,
  NUMERIC_CAPABILITIES,
  DEFAULT_CAPABILITIES,
  validateCapabilities,
  resolveCapabilities,
  checkCapabilityRequirements,
  assertCapabilityRequirements,
  validateContentTtsRequest,
  assertContentTtsRequest,
  validateVoiceAudioResult,
  assertVoiceAudioResult,
  validateModelDescriptor,
  validateProvider,
  assertValidProvider,
  REALTIME_SESSION_STATES,
  REALTIME_TRANSITIONS,
  REALTIME_TRANSPORTS,
  REALTIME_EVENT_TYPES,
  REALTIME_SESSION_METHODS,
  isValidRealtimeTransition,
  validateRealtimeSessionConfig,
  assertRealtimeSessionConfig,
  validateRealtimeEvent,
  validateContentAdapter,
  validateRealtimeAdapter,
  validateRealtimeSession,
  PROVIDER_DESCRIPTOR_VERSION,
  ONLINE_SERVICE_KIND,
  LEGACY_COMPAT_PROVIDER_IDS,
  LEGACY_COMPAT_CAPABILITY_IDS,
  DESCRIPTOR_FORBIDDEN_FIELDS,
  normalizeDescriptorCapabilityBindings,
  validateDescriptorCapabilityBinding,
  validateProviderDescriptor,
  assertValidProviderDescriptor,
  validateProviderAgainstDescriptor,
  assertProviderAgainstDescriptor
};
