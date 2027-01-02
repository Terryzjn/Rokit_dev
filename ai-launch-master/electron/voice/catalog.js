'use strict';

// Rokit unified voice — Phase 2A provider/model catalog + voice metadata.
//
//  - Providers and models declare capabilities SEPARATELY; effective
//    capabilities are always provider ∩ model ∩ voice via Phase 0 contracts.
//  - Callers cannot make a capability available just by claiming it in UI
//    configuration: resolveConfig() derives capabilities from registered
//    declarations and rejects over-claims.
//  - Voice metadata distinguishes system / cloned / designed / local, supports
//    provider/model/externalVoiceId/expiry, and refuses raw recordings or
//    audio payloads in ordinary configuration.
//  - No implicit uploads, no network calls, no changes to voice-profiles.js.

const contracts = require('./contracts');
const { VOICE_ERROR_CODES, createVoiceError } = require('./errors');

const VOICE_SOURCES = Object.freeze(['system', 'cloned', 'designed', 'local']);
const PROVIDER_LIFECYCLES = Object.freeze(['current', 'preview', 'legacy', 'deprecated', 'experimental']);

const FORBIDDEN_VOICE_FIELDS = Object.freeze([
  'refBase64', 'refMime', 'refAudio', 'referenceAudio', 'referenceAudioBase64',
  'audioBuffer', 'audioData', 'audioBase64', 'buffer', 'samples', 'rawAudio',
  'recording', 'recordings', 'waveform', 'pcm', 'filePath', 'audioPath',
  'recordingPath', 'localPath', 'dataUrl'
]);
const FORBIDDEN_META_KEY_PARTS = Object.freeze(['base64', 'audiobuffer', 'audiodata', 'rawaudio', 'recording']);
const DATA_URL_RE = /^data:[^,]*(?:;base64)?,/i;

function _isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function _nonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}
function _fail(errors, field, message) {
  errors.push({ field: field, message: message });
}

function _partialCapabilities(input) {
  // Keep only explicitly declared keys so a model/voice layer only narrows
  // what it actually declares (unspecified capabilities inherit from parent).
  const out = {};
  for (const key of Object.keys(input)) {
    const val = input[key];
    if (key === 'formats') out.formats = Array.isArray(val) ? val.map(function (f) { return String(f).toLowerCase(); }) : [];
    else if (key === 'sampleRates') out.sampleRates = Array.isArray(val) ? val.slice() : [];
    else out[key] = val;
  }
  return out;
}

function _isForbiddenKey(key) {
  const lower = String(key).toLowerCase();
  if (FORBIDDEN_VOICE_FIELDS.some(function (f) { return f.toLowerCase() === lower; })) return true;
  return FORBIDDEN_META_KEY_PARTS.some(function (part) { return lower.indexOf(part) >= 0; });
}

function validateVoiceMetadata(input, _opts) {
  const errors = [];
  if (!_isPlainObject(input)) {
    return { ok: false, errors: [{ field: '$', message: 'voice metadata must be an object' }], value: null };
  }
  if (!_nonEmptyString(input.voiceId) || !/^[A-Za-z0-9._:-]+$/.test(input.voiceId)) {
    _fail(errors, 'voiceId', 'must be a non-empty safe identifier');
  }
  if (!_nonEmptyString(input.providerId)) _fail(errors, 'providerId', 'must be a non-empty string');
  if (!_nonEmptyString(input.modelId)) _fail(errors, 'modelId', 'must be a non-empty string');
  if (VOICE_SOURCES.indexOf(input.source) < 0) {
    _fail(errors, 'source', 'must be one of ' + VOICE_SOURCES.join(', '));
  }
  if ('displayName' in input && input.displayName !== undefined && !_nonEmptyString(input.displayName)) {
    _fail(errors, 'displayName', 'must be a non-empty string');
  }
  if ('modelIds' in input && input.modelIds !== undefined) {
    if (!Array.isArray(input.modelIds) || input.modelIds.length === 0) {
      _fail(errors, 'modelIds', 'must be a non-empty array of model ids');
    } else {
      const seenModels = new Set();
      for (const mid of input.modelIds) {
        if (!_nonEmptyString(mid)) { _fail(errors, 'modelIds', 'must contain non-empty strings'); break; }
        if (seenModels.has(mid)) { _fail(errors, 'modelIds', 'must not contain duplicates'); break; }
        seenModels.add(mid);
      }
      if (_nonEmptyString(input.modelId) && seenModels.size > 0 && !seenModels.has(input.modelId)) {
        _fail(errors, 'modelId', 'must be included in modelIds');
      }
    }
  }
  if ('externalVoiceId' in input && input.externalVoiceId !== undefined && !_nonEmptyString(input.externalVoiceId)) {
    _fail(errors, 'externalVoiceId', 'must be a non-empty string');
  }
  if ('profileId' in input && input.profileId !== undefined && !_nonEmptyString(input.profileId)) {
    _fail(errors, 'profileId', 'must be a non-empty string');
  }
  if ('description' in input && input.description !== undefined && typeof input.description !== 'string') {
    _fail(errors, 'description', 'must be a string');
  }
  if ('language' in input && input.language !== undefined && typeof input.language !== 'string') {
    _fail(errors, 'language', 'must be a string');
  }
  if ('languages' in input && input.languages !== undefined) {
    if (!Array.isArray(input.languages) || input.languages.some(function (l) { return typeof l !== 'string' || !l; })) {
      _fail(errors, 'languages', 'must be an array of non-empty strings');
    }
  }
  if ('expiresAt' in input && input.expiresAt !== undefined && input.expiresAt !== null) {
    if (typeof input.expiresAt !== 'string' || Number.isNaN(Date.parse(input.expiresAt))) {
      _fail(errors, 'expiresAt', 'must be an ISO date string');
    }
  }
  if ('capabilities' in input && input.capabilities !== undefined) {
    const cv = contracts.validateCapabilities(input.capabilities);
    if (!cv.ok) cv.errors.forEach(function (e) { _fail(errors, 'capabilities.' + e.field, e.message); });
  }
  for (const key of Object.keys(input)) {
    if (key === 'meta' || key === 'metadata') continue;
    if (_isForbiddenKey(key)) {
      _fail(errors, key, 'raw audio or recording fields are not allowed in voice metadata');
    } else if (typeof input[key] === 'string' && DATA_URL_RE.test(input[key])) {
      _fail(errors, key, 'data URLs / embedded audio are not allowed in voice metadata');
    }
  }
  const meta = input.meta !== undefined ? input.meta : input.metadata;
  if (meta !== undefined) {
    if (!_isPlainObject(meta)) _fail(errors, 'meta', 'must be an object');
    else {
      for (const k of Object.keys(meta)) {
        if (_isForbiddenKey(k)) {
          _fail(errors, 'meta.' + k, 'raw audio or recording fields are not allowed in voice metadata');
          continue;
        }
        const val = meta[k];
        if (typeof val === 'string') {
          if (DATA_URL_RE.test(val)) _fail(errors, 'meta.' + k, 'data URLs / embedded audio are not allowed');
        } else if (typeof val !== 'number' && typeof val !== 'boolean' && val !== null) {
          _fail(errors, 'meta.' + k, 'must be a primitive value');
        }
      }
    }
  }
  let value = null;
  if (errors.length === 0) {
    value = {
      voiceId: input.voiceId,
      providerId: input.providerId,
      modelId: input.modelId,
      source: input.source,
      displayName: input.displayName || input.voiceId
    };
    for (const k of ['modelIds', 'externalVoiceId', 'profileId', 'description', 'language', 'languages', 'expiresAt']) {
      if (input[k] !== undefined) value[k] = Array.isArray(input[k]) ? input[k].slice() : input[k];
    }
    if (input.capabilities !== undefined) value.capabilities = _partialCapabilities(input.capabilities);
    if (meta !== undefined) value.meta = Object.assign({}, meta);
  }
  return { ok: errors.length === 0, errors: errors, value: value };
}

function assertVoiceMetadata(input, opts) {
  const res = validateVoiceMetadata(input, opts);
  if (res.ok) return res.value;
  const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
    message: 'Invalid voice metadata: ' + res.errors.map(function (e) { return e.field + ' ' + e.message; }).join('; '),
    stage: 'validate'
  });
  err.errors = res.errors;
  throw err;
}

function isVoiceExpired(voice, nowMs) {
  if (!voice || !voice.expiresAt) return false;
  const exp = Date.parse(voice.expiresAt);
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  return Number.isFinite(exp) && exp <= now;
}

function _validateLifecycle(lifecycle, field) {
  if (lifecycle === undefined || lifecycle === null) return { ok: true, value: null };
  if (PROVIDER_LIFECYCLES.indexOf(lifecycle) < 0) {
    return { ok: false, error: { field: field, message: 'unsupported lifecycle' } };
  }
  return { ok: true, value: lifecycle };
}

function _publicProvider(p) {
  return {
    id: p.id,
    displayName: p.displayName,
    kind: p.kind,
    isLocal: p.isLocal === true,
    authModes: p.authModes.slice(),
    lifecycle: p.lifecycle,
    capabilities: Object.assign({}, p.capabilities)
  };
}
function _publicModel(m) {
  return {
    modelId: m.modelId,
    displayName: m.displayName,
    lifecycle: m.lifecycle,
    capabilities: Object.assign({}, m.capabilities),
    effectiveCapabilities: Object.assign({}, m.effectiveCapabilities)
  };
}
function _publicVoice(v) {
  const out = {
    voiceId: v.voiceId,
    providerId: v.providerId,
    modelId: v.modelId,
    source: v.source,
    displayName: v.displayName
  };
  for (const k of ['modelIds', 'externalVoiceId', 'profileId', 'description', 'language', 'languages', 'expiresAt', 'meta']) {
    if (v[k] !== undefined) out[k] = Array.isArray(v[k]) ? v[k].slice() : (k === 'meta' ? Object.assign({}, v[k]) : v[k]);
  }
  if (v.capabilities) out.capabilities = Object.assign({}, v.capabilities);
  return out;
}

function _claimsExceedEffective(claimedInput, effective) {
  const claimed = contracts.resolveCapabilities(claimedInput);
  const violated = [];
  for (const key of contracts.BOOLEAN_CAPABILITIES) {
    if (claimed[key] === true && effective[key] !== true) {
      violated.push({ capability: key, claimed: true, effective: effective[key] === true });
    }
  }
  const effFormats = new Set(effective.formats || []);
  (claimed.formats || []).forEach(function (f) {
    if (!effFormats.has(f)) violated.push({ capability: 'format', claimed: f, effective: effective.formats });
  });
  (claimed.sampleRates || []).forEach(function (n) {
    if ((effective.sampleRates || []).indexOf(n) < 0) {
      violated.push({ capability: 'sampleRate', claimed: n, effective: effective.sampleRates });
    }
  });
  if (claimed.streaming !== 'none' && claimed.streaming !== effective.streaming &&
      !(claimed.streaming === 'ws' && effective.streaming === 'bidi')) {
    violated.push({ capability: 'streaming', claimed: claimed.streaming, effective: effective.streaming });
  }
  const rank = contracts.TIMESTAMP_LEVELS;
  if (rank[claimed.timestamps] > rank[effective.timestamps]) {
    violated.push({ capability: 'timestamps', claimed: claimed.timestamps, effective: effective.timestamps });
  }
  for (const key of contracts.NUMERIC_CAPABILITIES) {
    const cv = claimed[key];
    const ev = effective[key];
    if (typeof cv === 'number' && typeof ev === 'number' && cv > ev) {
      violated.push({ capability: key, claimed: cv, effective: ev });
    }
  }
  return violated;
}

function createVoiceCatalog(options) {
  const o = options || {};
  const now = typeof o.now === 'function' ? o.now : function () { return Date.now(); };
  const providers = new Map();
  const voices = new Map(); // providerId + '\u0000' + voiceId

  function voiceKey(providerId, voiceId) {
    return providerId + '\u0000' + voiceId;
  }

  function registerProvider(provider) {
    contracts.assertValidProvider(provider);
    if (providers.has(provider.id)) throw new Error('Voice provider already registered: ' + provider.id);
    const lifecycleCheck = _validateLifecycle(provider.lifecycle, 'lifecycle');
    if (!lifecycleCheck.ok) {
      const err = new TypeError('Invalid voice provider lifecycle');
      err.errors = [lifecycleCheck.error];
      throw err;
    }
    const pCaps = contracts.resolveCapabilities(provider.capabilities);
    const models = new Map();
    for (const model of provider.models) {
      const mv = contracts.validateModelDescriptor(model);
      if (!mv.ok) {
        const err = new TypeError('Invalid voice model descriptor: ' + model.modelId);
        err.errors = mv.errors;
        throw err;
      }
      const mCaps = model.capabilities ? _partialCapabilities(model.capabilities) : {};
      models.set(model.modelId, {
        modelId: model.modelId,
        displayName: model.displayName,
        lifecycle: model.lifecycle || 'current',
        capabilities: mCaps,
        effectiveCapabilities: contracts.resolveCapabilities(pCaps, mCaps)
      });
    }
    const record = {
      id: provider.id,
      displayName: provider.displayName,
      kind: provider.kind || provider.providerKind || 'UNKNOWN',
      isLocal: provider.isLocal === true,
      authModes: provider.authModes.slice(),
      lifecycle: lifecycleCheck.value || 'current',
      capabilities: pCaps,
      models: models,
      provider: provider
    };
    providers.set(provider.id, record);
    return _publicProvider(record);
  }

  function registerModel(providerId, model) {
    const p = providers.get(providerId);
    if (!p) {
      throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
        message: 'Voice provider is not registered: ' + providerId,
        stage: 'validate',
        providerId: providerId || null
      });
    }
    const mv = contracts.validateModelDescriptor(model);
    if (!mv.ok) {
      const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Invalid voice model descriptor: ' + mv.errors.map(function (e) { return e.field + ' ' + e.message; }).join('; '),
        stage: 'validate',
        providerId: providerId
      });
      err.errors = mv.errors;
      throw err;
    }
    if (p.models.has(model.modelId)) {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Voice model already registered: ' + model.modelId,
        stage: 'validate',
        providerId: providerId
      });
    }
    const mCaps = model.capabilities ? _partialCapabilities(model.capabilities) : {};
    const record = {
      modelId: model.modelId,
      displayName: model.displayName,
      lifecycle: model.lifecycle || 'current',
      capabilities: mCaps,
      effectiveCapabilities: contracts.resolveCapabilities(p.capabilities, mCaps)
    };
    p.models.set(model.modelId, record);
    return _publicModel(record);
  }

  function registerVoice(input) {
    const voice = assertVoiceMetadata(input);
    if (voice.providerId !== undefined) {
      const p = providers.get(voice.providerId);
      if (!p) {
        throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
          message: 'Voice provider is not registered: ' + voice.providerId,
          stage: 'validate',
          providerId: voice.providerId
        });
      }
      const voiceModels = Array.isArray(voice.modelIds) ? voice.modelIds : [voice.modelId];
      for (const mid of voiceModels) {
        if (!p.models.has(mid)) {
          throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: 'Voice model is not registered: ' + mid,
            stage: 'validate',
            providerId: voice.providerId
          });
        }
      }
    }
    const key = voiceKey(voice.providerId, voice.voiceId);
    if (voices.has(key)) {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Voice already registered: ' + voice.voiceId,
        stage: 'validate',
        providerId: voice.providerId
      });
    }
    const record = Object.assign({}, voice);
    if (voice.capabilities) {
      // Voice layer may only narrow provider/model capabilities.
      const p = providers.get(voice.providerId);
      const m = p.models.get(voice.modelId);
      record.effectiveCapabilities = contracts.resolveCapabilities(p.capabilities, m.capabilities, voice.capabilities);
    }
    voices.set(key, record);
    return _publicVoice(record);
  }

  function unregisterVoice(providerId, voiceId) {
    const key = voiceKey(providerId, voiceId);
    return voices.delete(key);
  }

  function getProvider(providerId) {
    const p = providers.get(providerId);
    return p ? _publicProvider(p) : null;
  }
  function getModel(providerId, modelId) {
    const p = providers.get(providerId);
    if (!p) return null;
    const m = p.models.get(modelId);
    return m ? _publicModel(m) : null;
  }
  function getVoice(providerId, voiceId) {
    const v = voices.get(voiceKey(providerId, voiceId));
    return v ? _publicVoice(v) : null;
  }
  function listProviders() {
    return Array.from(providers.values()).map(_publicProvider);
  }
  function listModels(providerId) {
    const p = providers.get(providerId);
    if (!p) return [];
    return Array.from(p.models.values()).map(_publicModel);
  }
  function listVoices(filter) {
    const f = filter || {};
    const out = [];
    for (const v of voices.values()) {
      if (f.providerId && v.providerId !== f.providerId) continue;
      if (f.modelId && !((Array.isArray(v.modelIds) ? v.modelIds : [v.modelId]).indexOf(f.modelId) >= 0)) continue;
      if (f.source && v.source !== f.source) continue;
      out.push(_publicVoice(v));
    }
    return out;
  }

  function _requireProviderModel(providerId, modelId) {
    const p = providers.get(providerId);
    if (!p) {
      throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
        message: 'Voice provider is not registered: ' + (providerId || 'unknown'),
        stage: 'validate',
        providerId: providerId || null
      });
    }
    const m = p.models.get(modelId);
    if (!m) {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Voice model is not registered: ' + (modelId || 'unknown'),
        stage: 'validate',
        providerId: providerId
      });
    }
    return { p: p, m: m };
  }

  function _requireVoice(providerId, modelId, voiceId) {
    const v = voices.get(voiceKey(providerId, voiceId));
    if (!v) {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Voice is not registered: ' + (voiceId || 'unknown'),
        stage: 'validate',
        providerId: providerId
      });
    }
    const voiceModels = Array.isArray(v.modelIds) ? v.modelIds : [v.modelId];
    if (voiceModels.indexOf(modelId) < 0) {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Voice does not belong to model ' + modelId,
        stage: 'validate',
        providerId: providerId
      });
    }
    if (isVoiceExpired(v, now())) {
      const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Voice has expired: ' + v.voiceId,
        stage: 'validate',
        providerId: providerId,
        providerCode: 'voice_expired'
      });
      err.voiceId = v.voiceId;
      throw err;
    }
    return v;
  }

  // effective = provider ∩ model ∩ voice (+ expiry check)
  function getEffectiveCapabilities(input) {
    const i = input || {};
    const pm = _requireProviderModel(i.providerId, i.modelId);
    let voiceCaps = null;
    if (_nonEmptyString(i.voiceId)) {
      const v = _requireVoice(i.providerId, i.modelId, i.voiceId);
      voiceCaps = v.capabilities || null;
    }
    return contracts.resolveCapabilities(pm.p.capabilities, pm.m.capabilities, voiceCaps);
  }

  function checkRequirements(input) {
    const i = input || {};
    const effective = getEffectiveCapabilities({ providerId: i.providerId, modelId: i.modelId, voiceId: i.voiceId });
    return contracts.checkCapabilityRequirements(effective, i.requirements || {});
  }

  function assertRequirements(input) {
    const i = input || {};
    const effective = getEffectiveCapabilities({ providerId: i.providerId, modelId: i.modelId, voiceId: i.voiceId });
    contracts.assertCapabilityRequirements(effective, i.requirements || {});
    return effective;
  }

  // Resolve a selection (possibly coming from UI configuration). Any
  // capability claim supplied by the caller is untrusted: it can only narrow
  // nothing - effective capability is computed from registered declarations
  // and over-claims are rejected.
  function resolveConfig(input) {
    const i = input || {};
    if (!_nonEmptyString(i.providerId) || !_nonEmptyString(i.modelId)) {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'providerId and modelId are required',
        stage: 'validate'
      });
    }
    const pm = _requireProviderModel(i.providerId, i.modelId);
    let voiceRecord = null;
    let voiceCaps = null;
    if (_nonEmptyString(i.voiceId)) {
      voiceRecord = _requireVoice(i.providerId, i.modelId, i.voiceId);
      voiceCaps = voiceRecord.capabilities || null;
    }
    const effective = contracts.resolveCapabilities(pm.p.capabilities, pm.m.capabilities, voiceCaps);
    const claimed = i.claimedCapabilities !== undefined ? i.claimedCapabilities : i.capabilities;
    if (claimed !== undefined && claimed !== null) {
      const cv = contracts.validateCapabilities(claimed);
      if (!cv.ok) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Invalid claimed capabilities: ' + cv.errors.map(function (e) { return e.field + ' ' + e.message; }).join('; '),
          stage: 'validate',
          providerId: i.providerId
        });
      }
      const violated = _claimsExceedEffective(claimed, effective);
      if (violated.length > 0) {
        const err = createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'Configured capabilities are not backed by registered provider/model/voice declarations',
          stage: 'validate',
          providerId: i.providerId,
          missing: violated
        });
        err.violations = violated;
        throw err;
      }
    }
    return {
      providerId: pm.p.id,
      modelId: pm.m.modelId,
      voiceId: voiceRecord ? voiceRecord.voiceId : (i.voiceId || null),
      provider: _publicProvider(pm.p),
      model: _publicModel(pm.m),
      voice: voiceRecord ? _publicVoice(voiceRecord) : null,
      lifecycle: {
        provider: pm.p.lifecycle,
        model: pm.m.lifecycle,
        voiceExpiresAt: voiceRecord ? (voiceRecord.expiresAt || null) : null
      },
      capabilities: effective
    };
  }

  function createContentAdapter(providerId, adapterOptions) {
    const p = providers.get(providerId);
    if (!p) {
      throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
        message: 'Voice provider is not registered: ' + (providerId || 'unknown'),
        stage: 'validate',
        providerId: providerId || null
      });
    }
    if (typeof p.provider.createContentAdapter !== 'function') {
      throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
        message: 'Provider does not support content TTS: ' + providerId,
        stage: 'validate',
        providerId: providerId
      });
    }
    return p.provider.createContentAdapter(adapterOptions);
  }

  function clear() {
    providers.clear();
    voices.clear();
  }

  return {
    registerProvider: registerProvider,
    registerModel: registerModel,
    registerVoice: registerVoice,
    unregisterVoice: unregisterVoice,
    getProvider: getProvider,
    getModel: getModel,
    getVoice: getVoice,
    listProviders: listProviders,
    listModels: listModels,
    listVoices: listVoices,
    getEffectiveCapabilities: getEffectiveCapabilities,
    checkRequirements: checkRequirements,
    assertRequirements: assertRequirements,
    resolveConfig: resolveConfig,
    createContentAdapter: createContentAdapter,
    clear: clear
  };
}

function createDefaultVoiceCatalog() {
  // Lazy load so tests and non-Electron contexts can construct a catalog
  // without pulling in voice-engine.js.
  const catalog = createVoiceCatalog();
  const local = require('./providers/local-xtts');
  catalog.registerProvider(local.createLocalXttsProvider());
  return catalog;
}

module.exports = {
  VOICE_SOURCES: VOICE_SOURCES,
  PROVIDER_LIFECYCLES: PROVIDER_LIFECYCLES,
  FORBIDDEN_VOICE_FIELDS: FORBIDDEN_VOICE_FIELDS,
  validateVoiceMetadata: validateVoiceMetadata,
  assertVoiceMetadata: assertVoiceMetadata,
  isVoiceExpired: isVoiceExpired,
  createVoiceCatalog: createVoiceCatalog,
  createDefaultVoiceCatalog: createDefaultVoiceCatalog
};
