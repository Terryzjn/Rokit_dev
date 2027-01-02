'use strict';

// Rokit unified voice — Phase 2B Aliyun Qwen TTS provider (ONLINE_SERVICE).
//
//  - Uses the official Qwen HTTP API directly (no DashScope Python SDK).
//  - Endpoint is derived from region + workspaceId; API keys are bound to a
//    workspaceId+region pair and are never accepted cross-region/workspace.
//  - Credentials live only in Phase 2A credentials.js (main process). They are
//    never accepted in ordinary config, returned to renderer, logged, or put
//    into errors/metadata.
//  - Temporary audio URLs returned by the API (24h TTL) are downloaded
//    immediately through Phase 2A http-client.downloadAudio (SSRF/redirect
//    protection, no Authorization header) and never exposed or stored.
//  - Capabilities are only declared for verified behavior. Real voice cloning
//    and voice design uploads are not implemented.

const contracts = require('../contracts');
const voiceErrors = require('../errors');
const runtime = require('../runtime');
const { detectAudioFormat } = require('../audio-result-store');

const {
  VOICE_ERROR_CODES,
  createVoiceError,
  isVoiceError,
  classifyThrownError,
  mapProviderError
} = voiceErrors;

const PROVIDER_ID = 'aliyun-qwen';
const MODEL_ID = 'qwen-audio-3.1-tts-flash';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 30000;
const ENDPOINT_PATH = '/api/v1/services/audio/tts/SpeechSynthesizer';
const ISSUER = 'aliyun-bailian';
const API_PRODUCT = 'bailian-qwen-tts';
const AUTH_SCHEME = 'bearer';
const WORKSPACE_REQUIRED = true;
const VOICE_MANAGEMENT_SUPPORTED = false;
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'aliyun-bailian-qwen-tts-maas-v1',
  protocol: 'https',
  method: 'POST',
  hostTemplate: '{workspaceId}.{region}.maas.aliyuncs.com',
  path: ENDPOINT_PATH,
  regionScoped: true,
  workspaceScoped: true,
  confirmed: true
});

const SUPPORTED_REGIONS = Object.freeze(['cn-beijing', 'ap-southeast-1', 'eu-central-1']);

// Region -> allowed models. eu-central-1 only supports the flash model.
const REGION_MODELS = Object.freeze({
  'cn-beijing': Object.freeze([MODEL_ID]),
  'ap-southeast-1': Object.freeze([MODEL_ID]),
  'eu-central-1': Object.freeze([MODEL_ID])
});

const SUPPORTED_FORMATS = Object.freeze(['mp3', 'wav', 'opus']);
// Qwen official sample rates. Opus excludes 22050/44100 (validated per request).
const SUPPORTED_SAMPLE_RATES = Object.freeze([8000, 12000, 16000, 22050, 24000, 44100, 48000]);
const OPUS_EXCLUDED_SAMPLE_RATES = Object.freeze([22050, 44100]);

// Verified official system voices for qwen-audio-3.1-tts-flash.
const VOICE_DEFS = Object.freeze([
  Object.freeze({ voiceId: 'longanhuan_v3.1', displayName: 'longanhuan_v3.1（系统音色）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'longanlingxin_v3.1', displayName: 'longanlingxin_v3.1（系统音色）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'longanfengyue_v3.1', displayName: 'longanfengyue_v3.1（系统音色）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'xunanchuan_v3.1', displayName: 'xunanchuan_v3.1（系统音色）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'yuxiaoyun_v3.1', displayName: 'yuxiaoyun_v3.1（系统音色）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'qiaoxiaojiao_v3.1', displayName: 'qiaoxiaojiao_v3.1（系统音色）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'Emily_v3.1', displayName: 'Emily_v3.1（系统音色）', language: 'en-US' }),
  Object.freeze({ voiceId: 'Luna_v3.1', displayName: 'Luna_v3.1（系统音色）', language: 'en-US' })
]);

const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));
const VOICE_MODELS = Object.freeze(VOICE_DEFS.reduce(function (acc, v) {
  acc[v.voiceId] = MODEL_ID;
  return acc;
}, {}));

// Verified region scope for the curated flash voices (official docs, 2026-12):
// premium Mandarin voices and other system voices are Beijing-only; multilingual,
// dialect, premium English and minor-language voices also work in Singapore.
// eu-central-1 only documents the flash model (no voice matrix yet), so the
// curated voices remain allowed there with this risk recorded in the report.
const BEIJING_ONLY_VOICES = Object.freeze(['yuxiaoyun_v3.1', 'qiaoxiaojiao_v3.1']);

const DEFAULT_CONFIG = Object.freeze({
  region: 'cn-beijing',
  workspaceId: '',
  modelId: MODEL_ID,
  voiceId: 'longanhuan_v3.1',
  format: 'mp3',
  sampleRate: 24000,
  rate: 1.0,
  pitch: 1.0,
  volume: 50
});

const CAPABILITIES = Object.freeze({
  contentTts: true,
  realtimeConversation: false,
  formats: SUPPORTED_FORMATS.slice(),
  sampleRates: SUPPORTED_SAMPLE_RATES.slice(),
  streaming: 'none',
  timestamps: 'none',
  ssml: true,
  markdownFilter: true,
  rateControl: true,
  pitchControl: true,
  voiceClone: false,
  voiceDesign: false,
  multiSpeaker: false,
  asyncJobs: false,
  cancel: true,
  languageHints: true,
  voiceExpiry: false
});

// Vendor error codes (verified common set) -> unified VoiceError codes.
const VENDOR_ERROR_MAP = Object.freeze({
  InvalidApiKey: VOICE_ERROR_CODES.AUTH_FAILED,
  InvalidAuthentication: VOICE_ERROR_CODES.AUTH_FAILED,
  InvalidParameter: VOICE_ERROR_CODES.INVALID_REQUEST,
  Arrearage: VOICE_ERROR_CODES.BILLING_REQUIRED,
  Throttling: VOICE_ERROR_CODES.RATE_LIMITED,
  InternalError: VOICE_ERROR_CODES.SERVER_ERROR,
  ServiceUnavailable: VOICE_ERROR_CODES.SERVER_ERROR
});

const WORKSPACE_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const VOICE_ID_RE = /^[A-Za-z0-9._:-]+$/;

const CONFIG_FIELDS = Object.freeze([
  'region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate',
  'rate', 'pitch', 'volume', 'bitRate', 'seed', 'languageHints', 'instruction',
  'enableSsml', 'wordTimestampEnabled', 'hotFix', 'enableLlmTn', 'enableMarkdownFilter'
]);
const SECRET_FIELD_RE = /^(api[-_]?key|secret|token|access[-_]?token|authorization|bearer|password|credential|credentials|key|dashscope[-_]?api[-_]?key)$/i;

function _positiveNumber(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

// Official instruction limit (Qwen-Audio-TTS / CosyVoice HTTP API): at most 100
// characters, where Han characters count as 2 and all other characters count as 1.
const HAN_CHAR_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const MAX_INSTRUCTION_WEIGHTED_LENGTH = 100;
function weightedInstructionLength(text) {
  let total = 0;
  for (const ch of String(text)) total += HAN_CHAR_RE.test(ch) ? 2 : 1;
  return total;
}

// Official hot_fix object shape: { pronunciation?: [{ word: pinyin }], replace?: [{ word: text }] }.
function normalizeHotFixObject(hf) {
  const allowed = ['pronunciation', 'replace'];
  const out = {};
  for (const key of Object.keys(hf)) {
    if (allowed.indexOf(key) < 0) return { error: 'unknown field ' + key };
    const list = hf[key];
    if (!Array.isArray(list) || list.length === 0 || list.length > 100) {
      return { error: key + ' must be a non-empty array (max 100) of objects' };
    }
    const norm = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { error: key + ' entries must be objects mapping text to a value' };
      }
      const keys = Object.keys(entry);
      if (keys.length === 0) return { error: key + ' entries must not be empty' };
      const item = {};
      for (const k of keys) {
        if (!k.trim() || k.length > 200) return { error: key + ' entry keys must be non-empty strings (max 200 chars)' };
        const v = entry[k];
        if (typeof v !== 'string' || !v.trim() || v.length > 2000) {
          return { error: key + ' entry values must be non-empty strings (max 2000 chars)' };
        }
        item[k] = v;
      }
      norm.push(item);
    }
    out[key] = norm;
  }
  if (Object.keys(out).length === 0) return { error: 'must include pronunciation and/or replace' };
  return { value: out };
}

function isSecretFieldName(field) {
  return SECRET_FIELD_RE.test(String(field || ''));
}

function buildEndpoint(input) {
  const i = input || {};
  const region = i.region;
  const workspaceId = i.workspaceId;
  if (typeof region !== 'string' || SUPPORTED_REGIONS.indexOf(region) < 0) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Unsupported Qwen region',
      stage: 'validate',
      providerId: PROVIDER_ID,
      providerCode: 'invalid-region'
    });
  }
  if (typeof workspaceId !== 'string' || !WORKSPACE_RE.test(workspaceId)) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid Qwen Workspace ID',
      stage: 'validate',
      providerId: PROVIDER_ID,
      providerCode: 'invalid-workspace-id'
    });
  }
  return 'https://' + workspaceId + '.' + region + '.maas.aliyuncs.com' + ENDPOINT_PATH;
}

function isVoiceAllowedForModel(modelId, voiceId) {
  if (typeof voiceId !== 'string') return false;
  return VOICE_MODELS[voiceId] === modelId;
}

function getVoiceRegions(voiceId) {
  if (typeof voiceId !== 'string' || VOICE_IDS.indexOf(voiceId) < 0) return [];
  if (BEIJING_ONLY_VOICES.indexOf(voiceId) >= 0) return ['cn-beijing', 'eu-central-1'];
  return SUPPORTED_REGIONS.slice();
}

function isVoiceAllowedForRegion(region, voiceId) {
  if (typeof region !== 'string' || SUPPORTED_REGIONS.indexOf(region) < 0) return false;
  if (typeof voiceId !== 'string' || VOICE_IDS.indexOf(voiceId) < 0) return false;
  if (region === 'ap-southeast-1' && BEIJING_ONLY_VOICES.indexOf(voiceId) >= 0) return false;
  return true;
}

function validateQwenConfig(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: [{ field: '$', message: 'config must be an object' }], value: null };
  }
  for (const key of Object.keys(input)) {
    if (isSecretFieldName(key)) {
      errors.push({ field: key, message: 'credentials must not be stored in ordinary provider configuration' });
      continue;
    }
    if (CONFIG_FIELDS.indexOf(key) < 0) {
      errors.push({ field: key, message: 'unknown or out-of-scope field' });
    }
  }
  const value = {};
  const region = input.region === undefined ? DEFAULT_CONFIG.region : input.region;
  if (typeof region !== 'string' || SUPPORTED_REGIONS.indexOf(region) < 0) {
    errors.push({ field: 'region', message: 'must be one of ' + SUPPORTED_REGIONS.join(', ') });
  } else {
    value.region = region;
  }
  if (typeof input.workspaceId !== 'string' || input.workspaceId.trim() === '') {
    errors.push({ field: 'workspaceId', message: 'Workspace ID is required' });
  } else if (!WORKSPACE_RE.test(input.workspaceId.trim())) {
    errors.push({ field: 'workspaceId', message: 'must be a valid Workspace ID' });
  } else {
    value.workspaceId = input.workspaceId.trim();
  }
  const modelId = input.modelId === undefined ? MODEL_ID : input.modelId;
  if (typeof modelId !== 'string' || modelId !== MODEL_ID) {
    errors.push({ field: 'modelId', message: 'unsupported model' });
  } else if (value.region && REGION_MODELS[value.region] && REGION_MODELS[value.region].indexOf(modelId) < 0) {
    errors.push({ field: 'modelId', message: 'model is not available in region ' + value.region });
  } else {
    value.modelId = modelId;
  }
  const voiceId = input.voiceId === undefined ? DEFAULT_CONFIG.voiceId : input.voiceId;
  if (typeof voiceId !== 'string' || !VOICE_ID_RE.test(voiceId)) {
    errors.push({ field: 'voiceId', message: 'must be a safe voice identifier' });
  } else if (VOICE_IDS.indexOf(voiceId) < 0) {
    errors.push({ field: 'voiceId', message: 'voice is not registered' });
  } else if (value.modelId && !isVoiceAllowedForModel(value.modelId, voiceId)) {
    errors.push({ field: 'voiceId', message: 'voice does not belong to model ' + value.modelId });
  } else if (value.region && !isVoiceAllowedForRegion(value.region, voiceId)) {
    errors.push({ field: 'voiceId', message: 'voice is not available in region ' + value.region });
  } else {
    value.voiceId = voiceId;
  }
  const format = input.format === undefined ? DEFAULT_CONFIG.format : String(input.format).toLowerCase();
  if (SUPPORTED_FORMATS.indexOf(format) < 0) {
    errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') });
  } else {
    value.format = format;
  }
  const sampleRate = input.sampleRate === undefined ? DEFAULT_CONFIG.sampleRate : input.sampleRate;
  if (!Number.isInteger(sampleRate) || SUPPORTED_SAMPLE_RATES.indexOf(sampleRate) < 0) {
    errors.push({ field: 'sampleRate', message: 'unsupported sample rate' });
  } else if (format === 'opus' && OPUS_EXCLUDED_SAMPLE_RATES.indexOf(sampleRate) >= 0) {
    errors.push({ field: 'sampleRate', message: 'sample rate ' + sampleRate + ' is not supported for opus' });
  } else {
    value.sampleRate = sampleRate;
  }
  const rate = input.rate === undefined ? DEFAULT_CONFIG.rate : input.rate;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0.5 || rate > 2.0) {
    errors.push({ field: 'rate', message: 'must be between 0.5 and 2.0' });
  } else {
    value.rate = rate;
  }
  const pitch = input.pitch === undefined ? DEFAULT_CONFIG.pitch : input.pitch;
  if (typeof pitch !== 'number' || !Number.isFinite(pitch) || pitch < 0.5 || pitch > 2.0) {
    errors.push({ field: 'pitch', message: 'must be between 0.5 and 2.0' });
  } else {
    value.pitch = pitch;
  }
  const volume = input.volume === undefined ? DEFAULT_CONFIG.volume : input.volume;
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 100) {
    errors.push({ field: 'volume', message: 'must be between 0 and 100' });
  } else {
    value.volume = volume;
  }
  if (input.bitRate !== undefined) {
    if (format !== 'opus') {
      errors.push({ field: 'bitRate', message: 'bitRate is only supported for opus' });
    } else if (!Number.isInteger(input.bitRate) || input.bitRate < 6 || input.bitRate > 510) {
      errors.push({ field: 'bitRate', message: 'must be an integer between 6 and 510' });
    } else {
      value.bitRate = input.bitRate;
    }
  }
  if (input.seed !== undefined) {
    if (!Number.isInteger(input.seed) || input.seed < 0 || input.seed > 65535) {
      errors.push({ field: 'seed', message: 'must be an integer between 0 and 65535' });
    } else {
      value.seed = input.seed;
    }
  }
  if (input.languageHints !== undefined) {
    const lh = input.languageHints;
    if (typeof lh === 'string') {
      if (lh.trim()) value.languageHints = [lh.trim()];
      else errors.push({ field: 'languageHints', message: 'must not be empty' });
    } else if (!Array.isArray(lh) || lh.length === 0 ||
        lh.some(function (x) { return typeof x !== 'string' || !x.trim(); })) {
      errors.push({ field: 'languageHints', message: 'must be a non-empty string or array of strings' });
    } else {
      value.languageHints = lh.map(function (x) { return x.trim(); });
    }
  }
  if (input.instruction !== undefined) {
    if (typeof input.instruction !== 'string') {
      errors.push({ field: 'instruction', message: 'must be a string' });
    } else if (weightedInstructionLength(input.instruction) > MAX_INSTRUCTION_WEIGHTED_LENGTH) {
      errors.push({ field: 'instruction', message: 'must be at most 100 characters (Han characters count as 2)' });
    } else if (input.instruction.trim()) {
      value.instruction = input.instruction;
    }
  }
  if (input.hotFix !== undefined) {
    const hf = input.hotFix;
    if (typeof hf === 'boolean') {
      // Legacy boolean form kept for backward compatibility with existing
      // callers; the official API expects the object form below.
      value.hotFix = hf;
    } else if (hf && typeof hf === 'object' && !Array.isArray(hf)) {
      const normalized = normalizeHotFixObject(hf);
      if (normalized.error) errors.push({ field: 'hotFix', message: normalized.error });
      else value.hotFix = normalized.value;
    } else {
      errors.push({ field: 'hotFix', message: 'must be an object with pronunciation/replace arrays' });
    }
  }
  for (const key of ['enableSsml', 'wordTimestampEnabled', 'enableLlmTn', 'enableMarkdownFilter']) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'boolean') errors.push({ field: key, message: 'must be boolean' });
      else if (key === 'wordTimestampEnabled' && input[key] === true) {
        errors.push({ field: key, message: 'word timestamps are not supported by this provider declaration' });
      } else value[key] = input[key];
    }
  }
  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertQwenConfig(input) {
  const res = validateQwenConfig(input);
  if (res.ok) return res.value;
  const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
    message: 'Invalid Qwen provider configuration: ' + res.errors.map(function (e) {
      return e.field + ' ' + e.message;
    }).join('; '),
    stage: 'validate',
    providerId: PROVIDER_ID,
    providerCode: 'invalid-config'
  });
  err.errors = res.errors;
  throw err;
}

function getCredentialBindingMismatch(binding, config) {
  if (!config || typeof config !== 'object') return 'invalid-config';
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return 'missing-binding';
  if (binding.workspaceId !== config.workspaceId) return 'workspace-mismatch';
  if (binding.region !== config.region) return 'region-mismatch';
  return null;
}

function _vendorTargetCode(providerCode) {
  if (typeof providerCode !== 'string' || !providerCode) return null;
  if (Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, providerCode)) return VENDOR_ERROR_MAP[providerCode];
  const base = providerCode.split('.')[0];
  if (Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, base)) return VENDOR_ERROR_MAP[base];
  return null;
}

function mapQwenError(input, opts) {
  const i = input || {};
  const o = opts || {};
  const providerCode = i.providerCode == null ? null : String(i.providerCode);
  const requestId = i.requestId || null;
  const httpStatus = typeof i.httpStatus === 'number' ? i.httpStatus : undefined;
  const merged = {
    stage: o.stage || i.stage || 'request',
    providerId: PROVIDER_ID,
    requestId: requestId,
    providerCode: providerCode
  };
  const target = _vendorTargetCode(providerCode);
  if (target) {
    const mapped = mapProviderError({
      providerCode: providerCode,
      vendorCodeMap: { [providerCode]: target },
      httpStatus: httpStatus,
      stage: merged.stage,
      providerId: PROVIDER_ID,
      requestId: requestId,
      message: i.message
    });
    mapped.providerStatus = httpStatus == null ? null : httpStatus;
    return mapped;
  }
  if (httpStatus !== undefined) {
    const mapped = mapProviderError({
      providerCode: providerCode,
      httpStatus: httpStatus,
      stage: merged.stage,
      providerId: PROVIDER_ID,
      requestId: requestId
    });
    mapped.providerStatus = httpStatus;
    return mapped;
  }
  if (i.voiceError && isVoiceError(i.voiceError)) {
    const src = i.voiceError;
    return createVoiceError(src.code, {
      stage: merged.stage,
      providerId: PROVIDER_ID,
      providerStatus: src.providerStatus,
      providerCode: src.providerCode,
      requestId: src.requestId,
      retryAfterMs: src.retryAfterMs,
      originalCode: src.originalCode,
      retryable: src.retryable,
      message: src.message
    });
  }
  return createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
    stage: merged.stage,
    providerId: PROVIDER_ID,
    providerCode: providerCode,
    requestId: requestId,
    message: 'Qwen provider error'
  });
}

function _normalizeUsage(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const keys = ['input_tokens', 'output_tokens', 'total_tokens', 'characters'];
  for (const key of keys) {
    const v = raw[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[key] = v;
  }
  return out;
}

function _parseProviderErrorFromResponse(response, stage) {
  let providerCode = null;
  let requestId = null;
  let vendorMessage = null;
  try {
    const body = response && response.body;
    if (Buffer.isBuffer(body) && body.length > 0 && body.length <= 64 * 1024) {
      const parsed = JSON.parse(body.toString('utf8'));
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.code === 'string' && parsed.code.trim()) providerCode = parsed.code.trim().slice(0, 128);
        if (typeof parsed.request_id === 'string' && parsed.request_id.trim()) requestId = parsed.request_id.trim().slice(0, 128);
        if (typeof parsed.message === 'string' && parsed.message.trim()) vendorMessage = parsed.message.trim().slice(0, 500);
      }
    }
  } catch (_e) { /* ignore */ }
  return { providerCode: providerCode, requestId: requestId, vendorMessage: vendorMessage, stage: stage };
}

function createQwenTtsProvider(options) {
  const o = options || {};
  const baseDeps = {
    credentialStore: o.credentialStore || null,
    httpClient: o.httpClient || null,
    binding: o.binding || null,
    config: Object.assign({}, o.config || {}),
    timeoutMs: _positiveNumber(o.timeoutMs) || DEFAULT_TIMEOUT_MS
  };

  const models = [{
    modelId: MODEL_ID,
    displayName: 'Qwen Audio 3.1 TTS Flash',
    lifecycle: 'current',
    capabilities: Object.assign({}, CAPABILITIES)
  }];

  function createAdapter(adapterOptions) {
    const ao = adapterOptions || {};
    const credentialStore = ao.credentialStore || baseDeps.credentialStore;
    const httpClient = ao.httpClient || baseDeps.httpClient || require('../http-client').createHttpClient();
    const binding = ao.binding !== undefined ? ao.binding : baseDeps.binding;
    const rawConfig = Object.assign({}, baseDeps.config, ao.config || {});
    const defaultTimeoutMs = _positiveNumber(ao.timeoutMs) || baseDeps.timeoutMs;

    async function synthesize(request, ctx) {
      const c = ctx || {};
      const req = contracts.assertContentTtsRequest(request);
      const signal = c.signal || req.signal || null;

      if (req.providerId !== PROVIDER_ID) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'providerId must be ' + PROVIDER_ID,
          stage: 'validate',
          providerId: PROVIDER_ID
        });
      }
      if (req.modelId !== MODEL_ID) {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'Unsupported Qwen model: ' + req.modelId,
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'unsupported-model'
        });
      }
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
      }

      if (rawConfig.modelId !== undefined && rawConfig.modelId !== MODEL_ID) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Configured model does not match request model',
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'model-mismatch'
        });
      }
      if (rawConfig.voiceId !== undefined && rawConfig.voiceId !== req.voiceId) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Configured voice does not match request voice',
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'voice-mismatch'
        });
      }
      if (!isVoiceAllowedForModel(MODEL_ID, req.voiceId)) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Voice is not registered for model ' + MODEL_ID,
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: VOICE_IDS.indexOf(req.voiceId) < 0 ? 'voice-not-registered' : 'voice-model-mismatch'
        });
      }
      if (typeof rawConfig.region === 'string' && SUPPORTED_REGIONS.indexOf(rawConfig.region) >= 0 &&
          !isVoiceAllowedForRegion(rawConfig.region, req.voiceId)) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Voice is not available in region ' + rawConfig.region,
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'voice-region-mismatch'
        });
      }

      const format = String(req.format || 'wav').toLowerCase();
      const effectiveConfigInput = Object.assign({}, rawConfig, {
        region: rawConfig.region === undefined ? undefined : rawConfig.region,
        workspaceId: rawConfig.workspaceId,
        modelId: MODEL_ID,
        voiceId: req.voiceId,
        format: format
      });
      if (req.sampleRate !== undefined) effectiveConfigInput.sampleRate = req.sampleRate;
      if (req.rate !== undefined) effectiveConfigInput.rate = req.rate;
      if (req.pitch !== undefined) effectiveConfigInput.pitch = req.pitch;
      if (req.volume !== undefined) effectiveConfigInput.volume = req.volume;
      if (req.instruction !== undefined && req.instruction.trim()) effectiveConfigInput.instruction = req.instruction;
      if (req.language !== undefined && req.language.trim()) effectiveConfigInput.languageHints = [req.language.trim()];
      if (req.ssml === true) effectiveConfigInput.enableSsml = true;
      const validated = assertQwenConfig(effectiveConfigInput);

      const requirements = { workflow: contracts.WORKFLOW.CONTENT_TTS, format: validated.format };
      if (validated.sampleRate !== undefined) requirements.sampleRate = validated.sampleRate;
      if (validated.enableSsml === true) requirements.ssml = true;
      if (req.rate !== undefined) requirements.rateControl = true;
      if (req.pitch !== undefined) requirements.pitchControl = true;
      if (req.language !== undefined && req.language.trim()) requirements.languageHints = true;
      contracts.assertCapabilityRequirements(CAPABILITIES, requirements);

      if (req.timestamps && req.timestamps !== 'none') {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'Qwen provider does not declare timestamp support',
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'timestamps-unsupported'
        });
      }
      if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'Qwen provider does not support style objects',
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'style-unsupported'
        });
      }
      if (!credentialStore || typeof credentialStore.getApiKey !== 'function') {
        throw createVoiceError(VOICE_ERROR_CODES.AUTH_REQUIRED, {
          message: 'Qwen credential store is not configured',
          stage: 'credentials',
          providerId: PROVIDER_ID,
          providerCode: 'credential-store-missing'
        });
      }
      const apiKey = await credentialStore.getApiKey(PROVIDER_ID);
      if (typeof apiKey !== 'string' || apiKey.trim() === '') {
        throw createVoiceError(VOICE_ERROR_CODES.AUTH_REQUIRED, {
          message: 'Qwen API Key is not configured',
          stage: 'credentials',
          providerId: PROVIDER_ID,
          providerCode: 'api-key-missing'
        });
      }
      const mismatch = getCredentialBindingMismatch(binding, validated);
      if (mismatch) {
        throw createVoiceError(VOICE_ERROR_CODES.AUTH_FAILED, {
          message: 'Stored Qwen credential is bound to a different workspace or region; re-save the API Key for this configuration',
          stage: 'credentials',
          providerId: PROVIDER_ID,
          providerCode: 'credential-binding-mismatch'
        });
      }

      const endpoint = buildEndpoint(validated);
      const input = {
        text: req.text,
        voice: validated.voiceId,
        format: validated.format
      };
      if (validated.sampleRate !== undefined) input.sample_rate = validated.sampleRate;
      if (validated.volume !== undefined) input.volume = validated.volume;
      if (validated.rate !== undefined) input.rate = validated.rate;
      if (validated.pitch !== undefined) input.pitch = validated.pitch;
      if (validated.bitRate !== undefined) input.bit_rate = validated.bitRate;
      if (validated.enableSsml !== undefined) input.enable_ssml = validated.enableSsml;
      if (validated.seed !== undefined) input.seed = validated.seed;
      if (validated.languageHints !== undefined) input.language_hints = validated.languageHints.slice();
      if (validated.instruction !== undefined) input.instruction = validated.instruction;
      if (validated.hotFix !== undefined) input.hot_fix = validated.hotFix;
      if (validated.enableLlmTn !== undefined) input.enable_llm_tn = validated.enableLlmTn;
      if (validated.enableMarkdownFilter !== undefined) input.enable_markdown_filter = validated.enableMarkdownFilter;
      if (validated.wordTimestampEnabled !== undefined) input.word_timestamp_enabled = validated.wordTimestampEnabled;
      const body = Buffer.from(JSON.stringify({ model: validated.modelId, input: input }), 'utf8');

      const timeoutMs = _positiveNumber(c.timeoutMs, defaultTimeoutMs);
      const deadline = Date.now() + timeoutMs;
      let response;
      try {
        if (signal && signal.aborted) {
          throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
        }
        response = await runtime.withTimeoutAndSignal(function () {
          return httpClient.request({
            method: 'POST',
            url: endpoint,
            headers: {
              'Authorization': 'Bearer ' + apiKey,
              'Content-Type': 'application/json'
            },
            body: body,
            signal: signal,
            timeoutMs: timeoutMs,
            retries: 0,
            maxResponseBytes: 2 * 1024 * 1024,
            blockPrivateAddresses: true,
            stage: 'request',
            providerId: PROVIDER_ID
          });
        }, { timeoutMs: timeoutMs, signal: signal, stage: 'request', providerId: PROVIDER_ID });

        if (!response || typeof response.statusCode !== 'number' ||
            response.statusCode < 200 || response.statusCode >= 300) {
          const parsedErr = _parseProviderErrorFromResponse(response || {}, 'request');
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Qwen API returned a non-success status',
            stage: 'request',
            providerId: PROVIDER_ID,
            providerStatus: response && typeof response.statusCode === 'number' ? response.statusCode : null,
            providerCode: parsedErr.providerCode,
            requestId: parsedErr.requestId
          });
        }
        let parsed;
        try {
          parsed = JSON.parse(Buffer.isBuffer(response.body) ? response.body.toString('utf8') : String(response.body || ''));
        } catch (_e) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Qwen API returned invalid JSON',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-json'
          });
        }
        if (!parsed || typeof parsed !== 'object') {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Qwen API returned an invalid response',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-response'
          });
        }
        const requestId = typeof parsed.request_id === 'string' && parsed.request_id.trim()
          ? parsed.request_id.trim().slice(0, 128) : null;
        const output = parsed.output;
        if (!output || typeof output !== 'object') {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Qwen API response is missing output',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-response',
            requestId: requestId
          });
        }
        if (output.finish_reason !== 'stop') {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Qwen synthesis did not finish normally',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'finish-reason-not-stop',
            requestId: requestId
          });
        }
        const audioOutput = output.audio;
        const audioUrl = audioOutput && typeof audioOutput.url === 'string' ? audioOutput.url.trim() : '';
        if (!audioUrl) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Qwen API response is missing audio URL',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'missing-audio-url',
            requestId: requestId
          });
        }
        const audioId = audioOutput && typeof audioOutput.id === 'string' ? audioOutput.id.slice(0, 128) : null;

        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
            message: 'Qwen synthesis timed out',
            stage: 'download',
            providerId: PROVIDER_ID,
            requestId: requestId
          });
        }
        const download = await runtime.withTimeoutAndSignal(function () {
          return httpClient.downloadAudio(audioUrl, {
            providerId: PROVIDER_ID,
            stage: 'download',
            timeoutMs: remaining,
            signal: signal,
            retries: 0
          });
        }, { timeoutMs: remaining, signal: signal, stage: 'download', providerId: PROVIDER_ID });

        if (!download || download.ok !== true || !Buffer.isBuffer(download.buffer) || download.buffer.length === 0) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Downloaded Qwen audio is empty',
            stage: 'download',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-audio-result',
            requestId: requestId
          });
        }
        if (download.format !== validated.format) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Downloaded audio format does not match the requested format',
            stage: 'download',
            providerId: PROVIDER_ID,
            providerCode: 'audio-format-mismatch',
            requestId: requestId
          });
        }
        if (download.buffer.length > contracts.MAX_INLINE_BUFFER_BYTES) {
          const tooLarge = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: 'Qwen audio result exceeds the 25 MB inline limit',
            stage: 'complete',
            providerId: PROVIDER_ID,
            providerCode: 'audio-too-large',
            requestId: requestId
          });
          tooLarge.audioBytes = download.buffer.length;
          throw tooLarge;
        }
        const detected = detectAudioFormat(download.buffer);
        if (!detected || detected.format !== validated.format) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Downloaded audio bytes are not a valid audio container',
            stage: 'download',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-audio-content',
            requestId: requestId
          });
        }
        const meta = detected.metadata || {};
        const sampleRate = Number.isInteger(meta.sampleRate) && meta.sampleRate > 0
          ? meta.sampleRate : validated.sampleRate;
        const channels = Number.isInteger(meta.channels) && meta.channels > 0 ? meta.channels : 0;
        if (!Number.isInteger(sampleRate) || sampleRate <= 0 || channels <= 0) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Unable to determine audio sample rate/channels',
            stage: 'complete',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-audio-metadata',
            requestId: requestId
          });
        }
        const audio = {
          kind: 'buffer',
          mime: detected.mime,
          format: detected.format,
          sampleRate: sampleRate,
          channels: channels,
          buffer: download.buffer
        };
        const durationMs = typeof meta.durationMs === 'number' && meta.durationMs > 0
          ? meta.durationMs : (typeof download.durationMs === 'number' && download.durationMs > 0 ? download.durationMs : null);
        if (durationMs) audio.durationMs = durationMs;

        const result = {
          status: 'complete',
          providerId: PROVIDER_ID,
          modelId: MODEL_ID,
          voiceId: req.voiceId,
          audio: audio,
          usage: _normalizeUsage(parsed.usage),
          warnings: [],
          providerMeta: {
            qwenRequestId: requestId,
            qwenAudioId: audioId,
            finishReason: output.finish_reason
          }
        };
        if (requestId) result.providerRequestId = requestId;
        contracts.assertVoiceAudioResult(result);
        return result;
      } catch (e) {
        if (isVoiceError(e)) {
          if (e.code === VOICE_ERROR_CODES.CANCELLED || e.code === VOICE_ERROR_CODES.TIMEOUT ||
              e.code === VOICE_ERROR_CODES.NETWORK_ERROR) {
            throw createVoiceError(e.code, {
              stage: e.stage || 'request',
              providerId: PROVIDER_ID,
              providerStatus: e.providerStatus,
              providerCode: e.providerCode,
              requestId: e.requestId,
              originalCode: e.originalCode,
              message: e.message,
              retryable: e.retryable
            });
          }
          if (e.providerCode === 'credential-binding-mismatch' || e.providerCode === 'api-key-missing' ||
              e.providerCode === 'credential-store-missing') {
            throw e;
          }
          if (e.providerStatus || e.providerCode === 'finish-reason-not-stop') {
            const mapped = mapQwenError({
              providerCode: e.providerCode,
              httpStatus: typeof e.providerStatus === 'number' ? e.providerStatus : undefined,
              requestId: e.requestId,
              stage: e.stage,
              voiceError: e
            });
            if (mapped.code === VOICE_ERROR_CODES.PROTOCOL_ERROR && e.providerStatus) {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                stage: e.stage || 'request',
                providerId: PROVIDER_ID,
                providerStatus: e.providerStatus,
                providerCode: e.providerCode,
                requestId: e.requestId,
                message: e.message
              });
            }
            throw mapped;
          }
          throw e;
        }
        throw classifyThrownError(e, { signal: signal, stage: 'request', providerId: PROVIDER_ID });
      }
    }

    const adapter = { synthesize: synthesize };
    const validation = contracts.validateContentAdapter(adapter);
    if (!validation.ok) {
      throw new TypeError('Invalid content adapter: ' + validation.errors.map(function (e) {
        return e.field + ' ' + e.message;
      }).join('; '));
    }
    return adapter;
  }

  const provider = {
    contractVersion: contracts.CONTRACT_VERSION,
    id: PROVIDER_ID,
    displayName: '阿里云百炼 Qwen TTS',
    kind: KIND_ONLINE,
    providerKind: KIND_ONLINE,
    isLocal: false,
    authModes: ['api-key'],
    issuer: ISSUER,
    apiProduct: API_PRODUCT,
    authScheme: AUTH_SCHEME,
    workspaceRequired: WORKSPACE_REQUIRED,
    endpointProfile: ENDPOINT_PROFILE,
    voiceManagement: VOICE_MANAGEMENT_SUPPORTED,
    capabilities: Object.assign({}, CAPABILITIES),
    models: models,
    createContentAdapter: createAdapter
  };
  contracts.assertValidProvider(provider);
  return provider;
}

const PROVIDER_DESCRIPTOR = Object.freeze({
  descriptorVersion: contracts.PROVIDER_DESCRIPTOR_VERSION,
  id: PROVIDER_ID,
  displayName: '阿里云百炼 Qwen TTS',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:aliyun-qwen.content', mode: 'managed' })
  ]),
});

module.exports = {
  PROVIDER_DESCRIPTOR: PROVIDER_DESCRIPTOR,
  PROVIDER_ID: PROVIDER_ID,
  MODEL_ID: MODEL_ID,
  KIND_ONLINE: KIND_ONLINE,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  ENDPOINT_PATH: ENDPOINT_PATH,
  ISSUER: ISSUER,
  API_PRODUCT: API_PRODUCT,
  AUTH_SCHEME: AUTH_SCHEME,
  WORKSPACE_REQUIRED: WORKSPACE_REQUIRED,
  VOICE_MANAGEMENT_SUPPORTED: VOICE_MANAGEMENT_SUPPORTED,
  ENDPOINT_PROFILE: ENDPOINT_PROFILE,
  SUPPORTED_REGIONS: SUPPORTED_REGIONS,
  REGION_MODELS: REGION_MODELS,
  SUPPORTED_FORMATS: SUPPORTED_FORMATS,
  SUPPORTED_SAMPLE_RATES: SUPPORTED_SAMPLE_RATES,
  OPUS_EXCLUDED_SAMPLE_RATES: OPUS_EXCLUDED_SAMPLE_RATES,
  VOICE_DEFS: VOICE_DEFS,
  VOICE_IDS: VOICE_IDS,
  BEIJING_ONLY_VOICES: BEIJING_ONLY_VOICES,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  CONFIG_FIELDS: CONFIG_FIELDS,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  isSecretFieldName: isSecretFieldName,
  buildEndpoint: buildEndpoint,
  isVoiceAllowedForModel: isVoiceAllowedForModel,
  isVoiceAllowedForRegion: isVoiceAllowedForRegion,
  getVoiceRegions: getVoiceRegions,
  validateQwenConfig: validateQwenConfig,
  assertQwenConfig: assertQwenConfig,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  mapQwenError: mapQwenError,
  createQwenTtsProvider: createQwenTtsProvider,
  QwenTtsProvider: createQwenTtsProvider
};
