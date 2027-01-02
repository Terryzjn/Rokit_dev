'use strict';

// Rokit unified voice — Phase 3 Aliyun Model Studio MiniMax Speech provider (ONLINE_SERVICE).
//
//  - Uses the official Aliyun Model Studio MiniMax synchronous speech HTTP API.
//    The MiniMax native API (api.minimaxi.com / api.minimax.io) has different
//    endpoints, auth, request/response shape and streaming format and is NOT mixed
//    with this provider.
//  - Endpoint: cn-beijing fixed. Optional workspaceId selects the workspace-dedicated
//    domain ({workspaceId}.cn-beijing.maas.aliyuncs.com); otherwise dashscope.aliyuncs.com.
//  - API keys live only in Phase 2A credentials.js (main process) under this
//    provider's own namespace ('aliyun-minimax'), never reused from llm-api-key,
//    never returned to renderer, logged or embedded in errors/metadata.
//  - Supports synchronous hex/url responses and SSE streaming with audio chunk
//    assembly. Temporary audio URLs are downloaded through httpClient.downloadAudio
//    (SSRF protection, no Authorization header) and never exposed or persisted.
//  - Vendor-specific parameters are kept in this provider's own config/body and are
//    never stuffed into the generic Qwen structure.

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

const PROVIDER_ID = 'aliyun-minimax';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 60000;
const ENDPOINT_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
const ISSUER = 'aliyun-bailian';
const API_PRODUCT = 'bailian-minimax-speech';
const AUTH_SCHEME = 'bearer';
const ENDPOINT_PROFILE = null;
const DEFAULT_REGION = 'cn-beijing';
const SUPPORTED_REGIONS = Object.freeze(['cn-beijing']);
const MAX_TEXT_LENGTH = 10000;
const MAX_HEX_AUDIO_CHARS = contracts.MAX_INLINE_BUFFER_BYTES * 2;
const MAX_API_RESPONSE_BYTES = 52 * 1024 * 1024;

const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: 'MiniMax/speech-2.8-hd', displayName: 'MiniMax Speech 2.8 HD', supportsWhisper: false }),
  Object.freeze({ modelId: 'MiniMax/speech-02-hd', displayName: 'MiniMax Speech 02 HD', supportsWhisper: true }),
  Object.freeze({ modelId: 'MiniMax/speech-2.8-turbo', displayName: 'MiniMax Speech 2.8 Turbo', supportsWhisper: false }),
  Object.freeze({ modelId: 'MiniMax/speech-02-turbo', displayName: 'MiniMax Speech 02 Turbo', supportsWhisper: true })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));
const DEFAULT_MODEL_ID = 'MiniMax/speech-2.8-hd';
const NO_WHISPER_MODELS = Object.freeze(['MiniMax/speech-2.8-hd', 'MiniMax/speech-2.8-turbo']);

const SUPPORTED_FORMATS = Object.freeze(['mp3', 'wav', 'flac']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([8000, 16000, 22050, 24000, 32000, 44100]);
const SUPPORTED_BITRATES = Object.freeze([32000, 64000, 128000, 256000]);
const SUPPORTED_CHANNELS = Object.freeze([1, 2]);
const SUPPORTED_EMOTIONS = Object.freeze([
  'happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm', 'whisper'
]);

// Official language_boost values supported by the Model Studio MiniMax API
// (plus 'auto'). Kept as an explicit allow-list so invalid values fail locally.
const LANGUAGE_BOOSTS = Object.freeze([
  'auto', 'Chinese', 'Chinese,Yue', 'English', 'Arabic', 'Russian', 'Spanish', 'French',
  'Portuguese', 'German', 'Turkish', 'Dutch', 'Ukrainian', 'Vietnamese', 'Indonesian',
  'Japanese', 'Italian', 'Korean', 'Thai', 'Polish', 'Romanian', 'Greek', 'Czech',
  'Finnish', 'Hindi', 'Bulgarian', 'Danish', 'Hebrew', 'Malay', 'Persian', 'Slovak',
  'Swedish', 'Croatian', 'Filipino', 'Hungarian', 'Norwegian', 'Slovenian', 'Catalan',
  'Nynorsk', 'Tamil', 'Afrikaans'
]);

// Common generic language ids -> official language_boost values.
const LANGUAGE_ID_TO_BOOST = Object.freeze({
  'zh': 'Chinese', 'zh-cn': 'Chinese', 'zh-hans': 'Chinese', 'zh-tw': 'Chinese',
  'yue': 'Chinese,Yue', 'zh-hk': 'Chinese,Yue',
  'en': 'English', 'en-us': 'English', 'en-gb': 'English',
  'ja': 'Japanese', 'ja-jp': 'Japanese', 'ko': 'Korean', 'ko-kr': 'Korean',
  'fr': 'French', 'de': 'German', 'es': 'Spanish', 'ru': 'Russian', 'pt': 'Portuguese',
  'it': 'Italian', 'ar': 'Arabic'
});

// Curated official system voices whose IDs satisfy the catalog safe-id rule.
// Voices containing spaces/parentheses in the official list are deliberately
// not registered rather than loosening catalog voiceId validation.
const VOICE_DEFS = Object.freeze([
  Object.freeze({ voiceId: 'male-qn-qingse', displayName: 'male-qn-qingse（青涩男声）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'male-qn-jingying', displayName: 'male-qn-jingying（精英男声）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'male-qn-badao', displayName: 'male-qn-badao（霸道男声）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'male-qn-daxuesheng', displayName: 'male-qn-daxuesheng（大学生男声）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'female-shaonv', displayName: 'female-shaonv（少女）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'female-yujie', displayName: 'female-yujie（御姐）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'female-chengshu', displayName: 'female-chengshu（成熟女声）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'female-tianmei', displayName: 'female-tianmei（甜美）', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'English_Graceful_Lady', displayName: 'English_Graceful_Lady', language: 'en-US' }),
  Object.freeze({ voiceId: 'English_Insightful_Speaker', displayName: 'English_Insightful_Speaker', language: 'en-US' }),
  Object.freeze({ voiceId: 'English_expressive_narrator', displayName: 'English_expressive_narrator', language: 'en-US' }),
  Object.freeze({ voiceId: 'English_Persuasive_Man', displayName: 'English_Persuasive_Man', language: 'en-US' }),
  Object.freeze({ voiceId: 'Santa_Claus', displayName: 'Santa_Claus', language: 'en-US' }),
  Object.freeze({ voiceId: 'Cantonese_GentleLady', displayName: 'Cantonese_GentleLady', language: 'zh-HK' })
]);
const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));

const DEFAULT_CONFIG = Object.freeze({
  region: DEFAULT_REGION,
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: 'male-qn-qingse',
  format: 'mp3',
  sampleRate: 32000,
  channel: 1,
  speed: 1.0,
  vol: 1.0,
  pitch: 0,
  streaming: false,
  outputFormat: 'hex'
});

const CAPABILITIES = Object.freeze({
  contentTts: true,
  realtimeConversation: false,
  formats: SUPPORTED_FORMATS.slice(),
  sampleRates: SUPPORTED_SAMPLE_RATES.slice(),
  streaming: 'sse',
  timestamps: 'none',
  ssml: false,
  markdownFilter: false,
  rateControl: true,
  pitchControl: true,
  voiceClone: false,
  voiceDesign: false,
  multiSpeaker: false,
  maxCharsPerRequest: MAX_TEXT_LENGTH,
  asyncJobs: false,
  cancel: true,
  languageHints: true,
  voiceExpiry: false
});

// MiniMax base_resp.status_code -> unified VoiceError codes.
const VENDOR_ERROR_MAP = Object.freeze({
  '1000': VOICE_ERROR_CODES.SERVER_ERROR,
  '1001': VOICE_ERROR_CODES.TIMEOUT,
  '1002': VOICE_ERROR_CODES.RATE_LIMITED,
  '1004': VOICE_ERROR_CODES.AUTH_FAILED,
  '1039': VOICE_ERROR_CODES.RATE_LIMITED,
  '1042': VOICE_ERROR_CODES.INVALID_REQUEST,
  '2013': VOICE_ERROR_CODES.INVALID_REQUEST
});

const WORKSPACE_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const VOICE_ID_RE = /^[A-Za-z0-9._:-]+$/;

const CONFIG_FIELDS = Object.freeze([
  'region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'bitRate',
  'channel', 'speed', 'vol', 'pitch', 'emotion', 'textNormalization', 'latexRead',
  'languageBoost', 'pronunciationTone', 'streaming', 'outputFormat',
  'excludeAggregatedAudio', 'forceCbr'
]);
const SECRET_FIELD_RE = /^(api[-_]?key|secret|token|access[-_]?token|authorization|bearer|password|credential|credentials|key|dashscope[-_]?api[-_]?key)$/i;

function _positiveNumber(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

function isSecretFieldName(field) {
  return SECRET_FIELD_RE.test(String(field || ''));
}

function buildEndpoint(input) {
  const i = input || {};
  const region = i.region === undefined ? DEFAULT_REGION : i.region;
  if (typeof region !== 'string' || SUPPORTED_REGIONS.indexOf(region) < 0) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Unsupported MiniMax region',
      stage: 'validate',
      providerId: PROVIDER_ID,
      providerCode: 'invalid-region'
    });
  }
  const rawWorkspace = i.workspaceId === undefined ? '' : i.workspaceId;
  if (typeof rawWorkspace !== 'string') {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid MiniMax Workspace ID',
      stage: 'validate',
      providerId: PROVIDER_ID,
      providerCode: 'invalid-workspace-id'
    });
  }
  const workspaceId = rawWorkspace.trim();
  if (workspaceId !== '' && !WORKSPACE_RE.test(workspaceId)) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid MiniMax Workspace ID',
      stage: 'validate',
      providerId: PROVIDER_ID,
      providerCode: 'invalid-workspace-id'
    });
  }
  const host = workspaceId
    ? workspaceId + '.' + region + '.maas.aliyuncs.com'
    : 'dashscope.aliyuncs.com';
  return 'https://' + host + ENDPOINT_PATH;
}

function isVoiceAllowedForModel(modelId, voiceId) {
  if (typeof modelId !== 'string' || MODEL_IDS.indexOf(modelId) < 0) return false;
  if (typeof voiceId !== 'string' || VOICE_IDS.indexOf(voiceId) < 0) return false;
  return true;
}

function isWhisperAllowedForModel(modelId) {
  return MODEL_IDS.indexOf(modelId) >= 0 && NO_WHISPER_MODELS.indexOf(modelId) < 0;
}

function validateMinimaxConfig(input) {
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

  const rawWs = input.workspaceId === undefined ? '' : input.workspaceId;
  if (typeof rawWs !== 'string') {
    errors.push({ field: 'workspaceId', message: 'must be a string (optional)' });
  } else if (rawWs.trim() !== '' && !WORKSPACE_RE.test(rawWs.trim())) {
    errors.push({ field: 'workspaceId', message: 'must be a valid Workspace ID or empty' });
  } else {
    value.workspaceId = rawWs.trim();
  }

  const modelId = input.modelId === undefined ? DEFAULT_MODEL_ID : input.modelId;
  if (typeof modelId !== 'string' || MODEL_IDS.indexOf(modelId) < 0) {
    errors.push({ field: 'modelId', message: 'unsupported model' });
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
  } else {
    value.sampleRate = sampleRate;
  }

  if (input.bitRate !== undefined) {
    if (format !== 'mp3') {
      errors.push({ field: 'bitRate', message: 'bitRate is only supported for mp3' });
    } else if (!Number.isInteger(input.bitRate) || SUPPORTED_BITRATES.indexOf(input.bitRate) < 0) {
      errors.push({ field: 'bitRate', message: 'must be one of ' + SUPPORTED_BITRATES.join(', ') });
    } else {
      value.bitRate = input.bitRate;
    }
  }

  const channel = input.channel === undefined ? DEFAULT_CONFIG.channel : input.channel;
  if (!Number.isInteger(channel) || SUPPORTED_CHANNELS.indexOf(channel) < 0) {
    errors.push({ field: 'channel', message: 'must be 1 or 2' });
  } else {
    value.channel = channel;
  }

  const speed = input.speed === undefined ? DEFAULT_CONFIG.speed : input.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.5 || speed > 2.0) {
    errors.push({ field: 'speed', message: 'must be between 0.5 and 2.0' });
  } else {
    value.speed = speed;
  }

  const vol = input.vol === undefined ? DEFAULT_CONFIG.vol : input.vol;
  if (typeof vol !== 'number' || !Number.isFinite(vol) || vol <= 0 || vol > 10) {
    errors.push({ field: 'vol', message: 'must be greater than 0 and at most 10' });
  } else {
    value.vol = vol;
  }

  const pitch = input.pitch === undefined ? DEFAULT_CONFIG.pitch : input.pitch;
  if (!Number.isInteger(pitch) || pitch < -12 || pitch > 12) {
    errors.push({ field: 'pitch', message: 'must be an integer between -12 and 12' });
  } else {
    value.pitch = pitch;
  }

  if (input.emotion !== undefined && input.emotion !== null && input.emotion !== '') {
    if (typeof input.emotion !== 'string' || SUPPORTED_EMOTIONS.indexOf(input.emotion) < 0) {
      errors.push({ field: 'emotion', message: 'must be one of ' + SUPPORTED_EMOTIONS.join(', ') });
    } else if (input.emotion === 'whisper' && value.modelId && !isWhisperAllowedForModel(value.modelId)) {
      errors.push({ field: 'emotion', message: 'whisper is not supported by model ' + value.modelId });
    } else {
      value.emotion = input.emotion;
    }
  }

  for (const key of ['textNormalization', 'latexRead']) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'boolean') errors.push({ field: key, message: 'must be boolean' });
      else value[key] = input[key];
    }
  }

  if (input.languageBoost !== undefined && input.languageBoost !== null && input.languageBoost !== '') {
    if (typeof input.languageBoost !== 'string' || LANGUAGE_BOOSTS.indexOf(input.languageBoost) < 0) {
      errors.push({ field: 'languageBoost', message: 'unsupported language_boost value' });
    } else {
      value.languageBoost = input.languageBoost;
    }
  }

  if (input.pronunciationTone !== undefined) {
    const tone = input.pronunciationTone;
    if (!Array.isArray(tone) || tone.length === 0 || tone.length > 50 ||
        tone.some(function (x) { return typeof x !== 'string' || !x.trim() || x.length > 2000; })) {
      errors.push({ field: 'pronunciationTone', message: 'must be a non-empty array (max 50) of non-empty strings' });
    } else {
      value.pronunciationTone = tone.map(function (x) { return x.trim(); });
    }
  }

  const streaming = input.streaming === undefined ? DEFAULT_CONFIG.streaming : input.streaming;
  if (typeof streaming !== 'boolean') {
    errors.push({ field: 'streaming', message: 'must be boolean' });
  } else {
    value.streaming = streaming;
  }

  const outputFormat = input.outputFormat === undefined ? DEFAULT_CONFIG.outputFormat : String(input.outputFormat).toLowerCase();
  if (outputFormat !== 'hex' && outputFormat !== 'url') {
    errors.push({ field: 'outputFormat', message: 'must be hex or url' });
  } else if (value.streaming === true && outputFormat === 'url') {
    errors.push({ field: 'outputFormat', message: 'url output is only supported for non-streaming synthesis' });
  } else {
    value.outputFormat = outputFormat;
  }

  if (input.excludeAggregatedAudio !== undefined) {
    if (typeof input.excludeAggregatedAudio !== 'boolean') {
      errors.push({ field: 'excludeAggregatedAudio', message: 'must be boolean' });
    } else if (value.streaming !== true) {
      errors.push({ field: 'excludeAggregatedAudio', message: 'only supported when streaming is enabled' });
    } else {
      value.excludeAggregatedAudio = input.excludeAggregatedAudio;
    }
  }

  if (input.forceCbr !== undefined) {
    if (typeof input.forceCbr !== 'boolean') {
      errors.push({ field: 'forceCbr', message: 'must be boolean' });
    } else if (value.streaming !== true || format !== 'mp3') {
      errors.push({ field: 'forceCbr', message: 'only supported for streaming mp3 output' });
    } else {
      value.forceCbr = input.forceCbr;
    }
  }

  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertMinimaxConfig(input) {
  const res = validateMinimaxConfig(input);
  if (res.ok) return res.value;
  const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
    message: 'Invalid MiniMax provider configuration: ' + res.errors.map(function (e) {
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
  if (typeof binding.workspaceId !== 'string' || typeof binding.region !== 'string') return 'missing-binding';
  if (binding.workspaceId !== config.workspaceId) return 'workspace-mismatch';
  if (binding.region !== config.region) return 'region-mismatch';
  return null;
}

function mapMinimaxError(input, opts) {
  const i = input || {};
  const o = opts || {};
  const providerCode = i.providerCode == null ? null : String(i.providerCode);
  const requestId = i.requestId || null;
  const traceId = i.traceId || null;
  const httpStatus = typeof i.providerStatus === 'number' ? i.providerStatus
    : (typeof i.httpStatus === 'number' ? i.httpStatus : undefined);
  const stage = o.stage || i.stage || 'request';
  const target = providerCode && Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, providerCode)
    ? VENDOR_ERROR_MAP[providerCode]
    : null;
  if (target) {
    const mapped = mapProviderError({
      providerCode: providerCode,
      vendorCodeMap: { [providerCode]: target },
      httpStatus: httpStatus,
      stage: stage,
      providerId: PROVIDER_ID,
      requestId: requestId,
      traceId: traceId,
      message: i.message
    });
    mapped.providerStatus = httpStatus == null ? null : httpStatus;
    return mapped;
  }
  if (httpStatus !== undefined) {
    const mapped = mapProviderError({
      providerCode: providerCode,
      httpStatus: httpStatus,
      stage: stage,
      providerId: PROVIDER_ID,
      requestId: requestId,
      traceId: traceId
    });
    mapped.providerStatus = httpStatus;
    return mapped;
  }
  if (i.voiceError && isVoiceError(i.voiceError)) {
    const src = i.voiceError;
    return createVoiceError(src.code, {
      stage: stage,
      providerId: PROVIDER_ID,
      providerStatus: src.providerStatus,
      providerCode: src.providerCode,
      requestId: src.requestId,
      traceId: src.traceId || traceId,
      retryAfterMs: src.retryAfterMs,
      originalCode: src.originalCode,
      retryable: src.retryable,
      message: src.message
    });
  }
  return createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
    stage: stage,
    providerId: PROVIDER_ID,
    providerCode: providerCode,
    requestId: requestId,
    traceId: traceId,
    message: 'MiniMax provider error'
  });
}

function _numericKeys(raw, out) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  for (const key of Object.keys(raw)) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) continue;
    const v = raw[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[key] = v;
  }
}

function _normalizeUsage(rawUsage, extraInfo) {
  const out = {};
  _numericKeys(rawUsage, out);
  if (extraInfo && typeof extraInfo === 'object') {
    if (out.characters === undefined && typeof extraInfo.usage_characters === 'number' &&
        Number.isFinite(extraInfo.usage_characters) && extraInfo.usage_characters >= 0) {
      out.characters = extraInfo.usage_characters;
    }
  }
  return out;
}

function _baseRespOf(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.output && typeof parsed.output === 'object' && parsed.output.base_resp &&
      typeof parsed.output.base_resp === 'object') return parsed.output.base_resp;
  if (parsed.base_resp && typeof parsed.base_resp === 'object') return parsed.base_resp;
  return null;
}

function _statusCodeOf(baseResp) {
  if (!baseResp || baseResp.status_code === undefined || baseResp.status_code === null) return null;
  return String(baseResp.status_code);
}

// Official MiniMax response places trace_id inside output (and error bodies may
// carry it at top level); accept both locations.
function _extractTraceId(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  if (typeof parsed.trace_id === 'string' && parsed.trace_id.trim()) {
    return parsed.trace_id.trim().slice(0, 128);
  }
  const out = parsed.output;
  if (out && typeof out === 'object' && typeof out.trace_id === 'string' && out.trace_id.trim()) {
    return out.trace_id.trim().slice(0, 128);
  }
  return null;
}

function _parseProviderErrorFromResponse(response) {
  let providerCode = null;
  let requestId = null;
  let traceId = null;
  try {
    const body = response && response.body;
    if (Buffer.isBuffer(body) && body.length > 0 && body.length <= 64 * 1024) {
      const parsed = JSON.parse(body.toString('utf8'));
      if (parsed && typeof parsed === 'object') {
        const baseResp = _baseRespOf(parsed);
        const baseCode = _statusCodeOf(baseResp);
        if (baseCode && baseCode !== '0') providerCode = baseCode.slice(0, 32);
        if (typeof parsed.code === 'string' && parsed.code.trim()) providerCode = parsed.code.trim().slice(0, 128);
        if (typeof parsed.request_id === 'string' && parsed.request_id.trim()) {
          requestId = parsed.request_id.trim().slice(0, 128);
        }
        traceId = _extractTraceId(parsed);
      }
    }
  } catch (_e) { /* ignore non-JSON bodies */ }
  return { providerCode: providerCode, requestId: requestId, traceId: traceId };
}

function _parseProviderErrorFromEvent(ev) {
  let providerCode = null;
  let requestId = null;
  let traceId = null;
  if (ev && typeof ev === 'object') {
    const baseResp = _baseRespOf(ev);
    const baseCode = _statusCodeOf(baseResp);
    if (baseCode && baseCode !== '0') providerCode = baseCode.slice(0, 32);
    if (typeof ev.code === 'string' && ev.code.trim()) providerCode = ev.code.trim().slice(0, 128);
    if (typeof ev.request_id === 'string' && ev.request_id.trim()) requestId = ev.request_id.trim().slice(0, 128);
    traceId = _extractTraceId(ev);
  }
  return { providerCode: providerCode, requestId: requestId, traceId: traceId };
}

function _extractRequestId(parsed) {
  return (parsed && typeof parsed.request_id === 'string' && parsed.request_id.trim())
    ? parsed.request_id.trim().slice(0, 128) : null;
}

function _checkBaseRespError(parsed, requestId, stage, traceId) {
  const baseResp = _baseRespOf(parsed);
  const code = _statusCodeOf(baseResp);
  if (code === null || code === '0') return;
  throw mapMinimaxError({
    providerCode: code,
    providerStatus: 200,
    requestId: requestId,
    traceId: traceId,
    stage: stage
  });
}

function _decodeHexAudio(hex) {
  if (typeof hex !== 'string' || !hex.trim()) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: 'MiniMax response is missing audio data',
      stage: 'response',
      providerId: PROVIDER_ID,
      providerCode: 'missing-audio-data'
    });
  }
  const s = hex.trim();
  if (s.length > MAX_HEX_AUDIO_CHARS) {
    const tooLarge = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'MiniMax audio result exceeds the 25 MB inline limit',
      stage: 'complete',
      providerId: PROVIDER_ID,
      providerCode: 'audio-too-large'
    });
    tooLarge.audioBytes = Math.floor(s.length / 2);
    throw tooLarge;
  }
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(s)) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: 'MiniMax returned invalid hex audio data',
      stage: 'response',
      providerId: PROVIDER_ID,
      providerCode: 'invalid-audio-hex'
    });
  }
  return Buffer.from(s, 'hex');
}

function _buildRequestBody(validated, text) {
  const voiceSetting = {
    voice_id: validated.voiceId,
    speed: validated.speed,
    vol: validated.vol,
    pitch: validated.pitch
  };
  if (validated.emotion !== undefined) voiceSetting.emotion = validated.emotion;
  if (validated.textNormalization !== undefined) voiceSetting.text_normalization = validated.textNormalization;
  if (validated.latexRead !== undefined) voiceSetting.latex_read = validated.latexRead;

  const audioSetting = {
    sample_rate: validated.sampleRate,
    format: validated.format,
    channel: validated.channel
  };
  if (validated.bitRate !== undefined) audioSetting.bitrate = validated.bitRate;
  if (validated.forceCbr !== undefined) audioSetting.force_cbr = validated.forceCbr;

  const input = {
    text: text,
    voice_setting: voiceSetting,
    audio_setting: audioSetting,
    output_format: validated.outputFormat
  };
  if (validated.languageBoost !== undefined) input.language_boost = validated.languageBoost;
  if (validated.pronunciationTone !== undefined) {
    input.pronunciation_dict = { tone: validated.pronunciationTone.slice() };
  }
  if (validated.streaming === true && validated.excludeAggregatedAudio !== undefined) {
    input.stream_options = { exclude_aggregated_audio: validated.excludeAggregatedAudio };
  }
  return { model: validated.modelId, input: input };
}

function createMinimaxSpeechProvider(options) {
  const o = options || {};
  const baseDeps = {
    credentialStore: o.credentialStore || null,
    httpClient: o.httpClient || null,
    binding: o.binding || null,
    config: Object.assign({}, o.config || {}),
    timeoutMs: _positiveNumber(o.timeoutMs) || DEFAULT_TIMEOUT_MS
  };

  const models = MODEL_DEFS.map(function (m) {
    return {
      modelId: m.modelId,
      displayName: m.displayName,
      lifecycle: 'current',
      capabilities: Object.assign({}, CAPABILITIES)
    };
  });

  function createAdapter(adapterOptions) {
    const ao = adapterOptions || {};
    const credentialStore = ao.credentialStore || baseDeps.credentialStore;
    const httpClient = ao.httpClient || baseDeps.httpClient || require('../http-client').createHttpClient();
    const binding = ao.binding !== undefined ? ao.binding : baseDeps.binding;
    const rawConfig = Object.assign({}, baseDeps.config, ao.config || {});
    const defaultTimeoutMs = _positiveNumber(ao.timeoutMs) || baseDeps.timeoutMs;

    function finalizeResult(validated, req, info) {
      const buffer = info.buffer;
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
          message: 'MiniMax audio is empty',
          stage: 'complete',
          providerId: PROVIDER_ID,
          providerCode: 'invalid-audio-result',
          requestId: info.requestId || null
        });
      }
      if (buffer.length > contracts.MAX_INLINE_BUFFER_BYTES) {
        const tooLarge = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'MiniMax audio result exceeds the 25 MB inline limit',
          stage: 'complete',
          providerId: PROVIDER_ID,
          providerCode: 'audio-too-large',
          requestId: info.requestId || null
        });
        tooLarge.audioBytes = buffer.length;
        throw tooLarge;
      }
      const detected = detectAudioFormat(buffer);
      if (!detected || detected.format !== validated.format) {
        throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
          message: 'MiniMax audio bytes do not match the requested format',
          stage: 'complete',
          providerId: PROVIDER_ID,
          providerCode: 'invalid-audio-content',
          requestId: info.requestId || null
        });
      }
      const meta = detected.metadata || {};
      const extra = (info.extraInfo && typeof info.extraInfo === 'object') ? info.extraInfo : {};
      if (typeof extra.audio_format === 'string' && extra.audio_format.trim() &&
          extra.audio_format.trim().toLowerCase() !== validated.format) {
        throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
          message: 'MiniMax reported audio format does not match the requested format',
          stage: 'complete',
          providerId: PROVIDER_ID,
          providerCode: 'audio-format-mismatch',
          requestId: info.requestId || null
        });
      }
      const metaSampleRate = Number.isInteger(meta.sampleRate) && meta.sampleRate > 0 ? meta.sampleRate : 0;
      const extraSampleRate = Number.isInteger(extra.audio_sample_rate) && extra.audio_sample_rate > 0 ? extra.audio_sample_rate : 0;
      const sampleRate = metaSampleRate || extraSampleRate || validated.sampleRate;
      const metaChannels = Number.isInteger(meta.channels) && meta.channels > 0 ? meta.channels : 0;
      const extraChannels = Number.isInteger(extra.audio_channel) && extra.audio_channel > 0 ? extra.audio_channel : 0;
      const channels = metaChannels || extraChannels || validated.channel;
      if (!Number.isInteger(sampleRate) || sampleRate <= 0 || !Number.isInteger(channels) || channels <= 0) {
        throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
          message: 'Unable to determine audio sample rate/channels',
          stage: 'complete',
          providerId: PROVIDER_ID,
          providerCode: 'invalid-audio-metadata',
          requestId: info.requestId || null
        });
      }
      const audio = {
        kind: 'buffer',
        mime: detected.mime,
        format: detected.format,
        sampleRate: sampleRate,
        channels: channels,
        buffer: buffer
      };
      const extraDuration = typeof extra.audio_length === 'number' && Number.isFinite(extra.audio_length) && extra.audio_length > 0
        ? extra.audio_length : null;
      const durationMs = typeof meta.durationMs === 'number' && meta.durationMs > 0
        ? meta.durationMs : extraDuration;
      if (durationMs) audio.durationMs = durationMs;

      const providerMeta = {
        minimaxRequestId: info.requestId || null,
        traceId: info.traceId || null,
        outputFormat: validated.outputFormat,
        streamed: validated.streaming === true
      };
      if (typeof extra.audio_length === 'number') providerMeta.audioLengthMs = extra.audio_length;
      if (typeof extra.audio_sample_rate === 'number') providerMeta.audioSampleRate = extra.audio_sample_rate;
      if (typeof extra.audio_size === 'number') providerMeta.audioSize = extra.audio_size;
      if (typeof extra.audio_format === 'string') providerMeta.audioFormat = extra.audio_format;
      if (typeof extra.audio_channel === 'number') providerMeta.audioChannel = extra.audio_channel;
      if (typeof extra.usage_characters === 'number') providerMeta.usageCharacters = extra.usage_characters;
      if (typeof extra.word_count === 'number') providerMeta.wordCount = extra.word_count;

      const result = {
        status: 'complete',
        providerId: PROVIDER_ID,
        modelId: validated.modelId,
        voiceId: req.voiceId,
        audio: audio,
        usage: _normalizeUsage(info.usage, extra),
        warnings: [],
        providerMeta: providerMeta
      };
      if (info.requestId) result.providerRequestId = info.requestId;
      contracts.assertVoiceAudioResult(result);
      return result;
    }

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
      if (MODEL_IDS.indexOf(req.modelId) < 0) {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'Unsupported MiniMax model: ' + req.modelId,
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'unsupported-model'
        });
      }
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
      }
      if (rawConfig.modelId !== undefined && rawConfig.modelId !== req.modelId) {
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
      if (!isVoiceAllowedForModel(req.modelId, req.voiceId)) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Voice is not registered for model ' + req.modelId,
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: VOICE_IDS.indexOf(req.voiceId) < 0 ? 'voice-not-registered' : 'voice-model-mismatch'
        });
      }
      if (req.text.length > MAX_TEXT_LENGTH) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'MiniMax text exceeds the 10000 character limit',
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'text-too-long'
        });
      }

      const format = String(req.format || 'wav').toLowerCase();
      const effectiveConfigInput = Object.assign({}, rawConfig, {
        modelId: req.modelId,
        voiceId: req.voiceId,
        format: format
      });
      if (req.sampleRate !== undefined) effectiveConfigInput.sampleRate = req.sampleRate;
      if (req.rate !== undefined) effectiveConfigInput.speed = req.rate;
      if (req.pitch !== undefined) effectiveConfigInput.pitch = req.pitch;
      if (req.volume !== undefined) effectiveConfigInput.vol = req.volume;
      if (req.language !== undefined && req.language.trim() && effectiveConfigInput.languageBoost === undefined) {
        const mapped = LANGUAGE_ID_TO_BOOST[req.language.trim().toLowerCase()];
        if (mapped) effectiveConfigInput.languageBoost = mapped;
      }
      const validated = assertMinimaxConfig(effectiveConfigInput);

      const requirements = {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: validated.format,
        sampleRate: validated.sampleRate,
        rateControl: true,
        pitchControl: true,
        languageHints: validated.languageBoost !== undefined
      };
      if (req.ssml === true) requirements.ssml = true;
      contracts.assertCapabilityRequirements(CAPABILITIES, requirements);

      if (req.timestamps && req.timestamps !== 'none') {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'MiniMax provider does not declare timestamp support',
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'timestamps-unsupported'
        });
      }
      if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'MiniMax provider does not support style objects',
          stage: 'validate',
          providerId: PROVIDER_ID,
          providerCode: 'style-unsupported'
        });
      }
      if (!credentialStore || typeof credentialStore.getApiKey !== 'function') {
        throw createVoiceError(VOICE_ERROR_CODES.AUTH_REQUIRED, {
          message: 'MiniMax credential store is not configured',
          stage: 'credentials',
          providerId: PROVIDER_ID,
          providerCode: 'credential-store-missing'
        });
      }
      const apiKey = await credentialStore.getApiKey(PROVIDER_ID);
      if (typeof apiKey !== 'string' || apiKey.trim() === '') {
        throw createVoiceError(VOICE_ERROR_CODES.AUTH_REQUIRED, {
          message: 'MiniMax API Key is not configured',
          stage: 'credentials',
          providerId: PROVIDER_ID,
          providerCode: 'api-key-missing'
        });
      }
      const mismatch = getCredentialBindingMismatch(binding, validated);
      if (mismatch) {
        throw createVoiceError(VOICE_ERROR_CODES.AUTH_FAILED, {
          message: 'Stored MiniMax credential is bound to a different workspace or region; re-save the API Key for this configuration',
          stage: 'credentials',
          providerId: PROVIDER_ID,
          providerCode: 'credential-binding-mismatch'
        });
      }

      const endpoint = buildEndpoint(validated);
      const bodyObj = _buildRequestBody(validated, req.text);
      const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
      const timeoutMs = _positiveNumber(c.timeoutMs, defaultTimeoutMs);
      const deadline = Date.now() + timeoutMs;

      try {
        if (validated.streaming === true) {
          const streamed = await runtime.withTimeoutAndSignal(function () {
            if (typeof httpClient.streamSse !== 'function') {
              throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
                message: 'HTTP client does not support SSE streaming',
                stage: 'request',
                providerId: PROVIDER_ID,
                providerCode: 'sse-unsupported'
              });
            }
            return httpClient.streamSse({
              method: 'POST',
              url: endpoint,
              headers: {
                'Authorization': 'Bearer ' + apiKey,
                'Content-Type': 'application/json',
                'X-DashScope-SSE': 'enable'
              },
              body: body,
              signal: signal,
              timeoutMs: timeoutMs,
              maxResponseBytes: MAX_API_RESPONSE_BYTES,
              blockPrivateAddresses: true,
              stage: 'request',
              providerId: PROVIDER_ID
            });
          }, { timeoutMs: timeoutMs, signal: signal, stage: 'request', providerId: PROVIDER_ID });

          const events = streamed && Array.isArray(streamed.events) ? streamed.events : [];
          if (events.length === 0) {
            throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'MiniMax SSE stream returned no events',
              stage: 'response',
              providerId: PROVIDER_ID,
              providerCode: 'empty-sse-stream'
            });
          }
          let requestId = null;
          let traceId = null;
          let usage = null;
          let extraInfo = null;
          let done = false;
          let aggregatedHex = '';
          const chunkParts = [];
          let lastStatusCode = null;
          for (const ev of events) {
            if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'MiniMax SSE frame is not a JSON object',
                stage: 'response',
                providerId: PROVIDER_ID,
                providerCode: 'invalid-sse-frame',
                requestId: requestId
              });
            }
            if (typeof ev.request_id === 'string' && ev.request_id.trim()) {
              requestId = ev.request_id.trim().slice(0, 128);
            }
            const evTraceId = _extractTraceId(ev);
            if (evTraceId) traceId = evTraceId;
            if (ev.usage && typeof ev.usage === 'object') usage = ev.usage;
            const evOutput = ev.output;
            if (evOutput && typeof evOutput === 'object' && evOutput.extra_info && typeof evOutput.extra_info === 'object') {
              extraInfo = evOutput.extra_info;
            }
            const baseResp = _baseRespOf(ev);
            const code = _statusCodeOf(baseResp);
            if (code !== null && code !== '0') {
              const errInfo = _parseProviderErrorFromEvent(ev);
              lastStatusCode = code;
              throw mapMinimaxError({
                providerCode: errInfo.providerCode,
                providerStatus: 200,
                requestId: errInfo.requestId || requestId,
                traceId: errInfo.traceId || traceId,
                stage: 'response'
              });
            }
            if (!evOutput || typeof evOutput !== 'object') {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'MiniMax SSE frame is missing output',
                stage: 'response',
                providerId: PROVIDER_ID,
                providerCode: 'invalid-sse-frame',
                requestId: requestId
              });
            }
            const data = evOutput.data;
            if (!data || typeof data !== 'object') {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'MiniMax SSE frame is missing output.data',
                stage: 'response',
                providerId: PROVIDER_ID,
                providerCode: 'invalid-sse-frame',
                requestId: requestId
              });
            }
            const status = data.status;
            const audio = typeof data.audio === 'string' ? data.audio.trim() : '';
            if (status === 1 || status === '1') {
              if (audio) chunkParts.push(audio);
            } else if (status === 2 || status === '2') {
              done = true;
              if (audio) aggregatedHex = audio;
            } else {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'MiniMax SSE frame has an unexpected data.status',
                stage: 'response',
                providerId: PROVIDER_ID,
                providerCode: 'invalid-sse-frame',
                requestId: requestId
              });
            }
          }
          if (!done) {
            throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'MiniMax SSE stream ended before the final audio frame',
              stage: 'response',
              providerId: PROVIDER_ID,
              providerCode: 'incomplete-stream',
              requestId: requestId
            });
          }
          let audioHex = '';
          if (aggregatedHex && validated.excludeAggregatedAudio !== true) {
            audioHex = aggregatedHex;
          } else if (chunkParts.length > 0) {
            audioHex = chunkParts.join('');
          } else if (aggregatedHex) {
            audioHex = aggregatedHex;
          }
          if (!audioHex) {
            throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'MiniMax SSE stream returned no audio data',
              stage: 'response',
              providerId: PROVIDER_ID,
              providerCode: 'missing-audio-data',
              requestId: requestId
            });
          }
          const buffer = _decodeHexAudio(audioHex);
          return finalizeResult(validated, req, {
            buffer: buffer,
            extraInfo: extraInfo || {},
            usage: usage,
            requestId: requestId,
            traceId: traceId
          });
        }

        // Synchronous (non-streaming) response.
        const response = await runtime.withTimeoutAndSignal(function () {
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
            maxResponseBytes: MAX_API_RESPONSE_BYTES,
            blockPrivateAddresses: true,
            stage: 'request',
            providerId: PROVIDER_ID
          });
        }, { timeoutMs: timeoutMs, signal: signal, stage: 'request', providerId: PROVIDER_ID });

        if (!response || typeof response.statusCode !== 'number' ||
            response.statusCode < 200 || response.statusCode >= 300) {
          const parsedErr = _parseProviderErrorFromResponse(response || {});
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'MiniMax API returned a non-success status',
            stage: 'request',
            providerId: PROVIDER_ID,
            providerStatus: response && typeof response.statusCode === 'number' ? response.statusCode : null,
            providerCode: parsedErr.providerCode,
            requestId: parsedErr.requestId,
            traceId: parsedErr.traceId
          });
        }
        let parsed;
        try {
          parsed = JSON.parse(Buffer.isBuffer(response.body) ? response.body.toString('utf8') : String(response.body || ''));
        } catch (_e) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'MiniMax API returned invalid JSON',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-json'
          });
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'MiniMax API returned an invalid response',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-response'
          });
        }
        const requestId = _extractRequestId(parsed);
        const traceId = _extractTraceId(parsed);
        const output = parsed.output;
        if (!output || typeof output !== 'object') {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'MiniMax API response is missing output',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-response',
            requestId: requestId
          });
        }
        _checkBaseRespError(parsed, requestId, 'response', traceId);
        const data = output.data;
        if (!data || typeof data !== 'object') {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'MiniMax API response is missing output.data',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-response',
            requestId: requestId
          });
        }
        if (data.status !== undefined && data.status !== 2 && data.status !== '2') {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'MiniMax synthesis did not complete',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'incomplete-audio-status',
            requestId: requestId
          });
        }
        const audioField = typeof data.audio === 'string' ? data.audio.trim() : '';
        if (!audioField) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'MiniMax response is missing audio data',
            stage: 'response',
            providerId: PROVIDER_ID,
            providerCode: 'missing-audio-data',
            requestId: requestId
          });
        }
        const extraInfo = (output.extra_info && typeof output.extra_info === 'object') ? output.extra_info : {};
        let buffer;
        if (validated.outputFormat === 'url') {
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            throw createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
              message: 'MiniMax synthesis timed out',
              stage: 'download',
              providerId: PROVIDER_ID,
              requestId: requestId
            });
          }
          const download = await runtime.withTimeoutAndSignal(function () {
            return httpClient.downloadAudio(audioField, {
              providerId: PROVIDER_ID,
              stage: 'download',
              timeoutMs: remaining,
              signal: signal,
              retries: 0
            });
          }, { timeoutMs: remaining, signal: signal, stage: 'download', providerId: PROVIDER_ID });
          if (!download || download.ok !== true || !Buffer.isBuffer(download.buffer) || download.buffer.length === 0) {
            throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'Downloaded MiniMax audio is empty',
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
          buffer = download.buffer;
        } else {
          buffer = _decodeHexAudio(audioField);
        }
        return finalizeResult(validated, req, {
          buffer: buffer,
          extraInfo: extraInfo,
          usage: parsed.usage,
          requestId: requestId,
          traceId: traceId
        });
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
          if (e.code === VOICE_ERROR_CODES.PROTOCOL_ERROR && e.providerStatus !== null &&
              e.providerStatus !== undefined) {
            const mapped = mapMinimaxError({
              providerCode: e.providerCode,
              providerStatus: e.providerStatus,
              requestId: e.requestId,
              traceId: e.traceId,
              stage: e.stage,
              voiceError: e
            });
            if (mapped.code === VOICE_ERROR_CODES.PROTOCOL_ERROR && e.providerStatus && e.providerStatus !== 200) {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                stage: e.stage || 'request',
                providerId: PROVIDER_ID,
                providerStatus: e.providerStatus,
                providerCode: e.providerCode,
                requestId: e.requestId,
                traceId: e.traceId,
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
    displayName: '阿里云百炼 MiniMax Speech',
    kind: KIND_ONLINE,
    providerKind: KIND_ONLINE,
    isLocal: false,
    authModes: ['api-key'],
    issuer: ISSUER,
    apiProduct: API_PRODUCT,
    authScheme: AUTH_SCHEME,
    endpointProfile: ENDPOINT_PROFILE,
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
  displayName: '阿里云百炼 MiniMax Speech',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:aliyun-minimax.content', mode: 'legacy-compat' })
  ]),
  legacyCompat: Object.freeze({ mode: 'legacy-compat', allowMissingEndpointProfile: true }),
});

module.exports = {
  PROVIDER_DESCRIPTOR: PROVIDER_DESCRIPTOR,
  PROVIDER_ID: PROVIDER_ID,
  KIND_ONLINE: KIND_ONLINE,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  ENDPOINT_PATH: ENDPOINT_PATH,
  ISSUER: ISSUER,
  API_PRODUCT: API_PRODUCT,
  AUTH_SCHEME: AUTH_SCHEME,
  ENDPOINT_PROFILE: ENDPOINT_PROFILE,
  DEFAULT_REGION: DEFAULT_REGION,
  SUPPORTED_REGIONS: SUPPORTED_REGIONS,
  MAX_TEXT_LENGTH: MAX_TEXT_LENGTH,
  MODEL_DEFS: MODEL_DEFS,
  MODEL_IDS: MODEL_IDS,
  DEFAULT_MODEL_ID: DEFAULT_MODEL_ID,
  NO_WHISPER_MODELS: NO_WHISPER_MODELS,
  SUPPORTED_FORMATS: SUPPORTED_FORMATS,
  SUPPORTED_SAMPLE_RATES: SUPPORTED_SAMPLE_RATES,
  SUPPORTED_BITRATES: SUPPORTED_BITRATES,
  SUPPORTED_CHANNELS: SUPPORTED_CHANNELS,
  SUPPORTED_EMOTIONS: SUPPORTED_EMOTIONS,
  LANGUAGE_BOOSTS: LANGUAGE_BOOSTS,
  VOICE_DEFS: VOICE_DEFS,
  VOICE_IDS: VOICE_IDS,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  CONFIG_FIELDS: CONFIG_FIELDS,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  isSecretFieldName: isSecretFieldName,
  buildEndpoint: buildEndpoint,
  isVoiceAllowedForModel: isVoiceAllowedForModel,
  isWhisperAllowedForModel: isWhisperAllowedForModel,
  validateMinimaxConfig: validateMinimaxConfig,
  assertMinimaxConfig: assertMinimaxConfig,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  mapMinimaxError: mapMinimaxError,
  createMinimaxSpeechProvider: createMinimaxSpeechProvider,
  MinimaxSpeechProvider: createMinimaxSpeechProvider
};