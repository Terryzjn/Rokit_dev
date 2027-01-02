'use strict';

// Rokit unified voice — Volcengine Doubao Seed TTS 3.0 provider (ONLINE_SERVICE).
//
//  - Official Seed TTS 3.0 HTTP streaming endpoint (verified 2027-01-02):
//    POST https://voice.cn-beijing.volces.com/api/v3/text-to-speech/{voice_id}/streaming
//    with X-Api-Key and JSONL events (ready/audio/alignment/final/error).
//    Docs: https://www.volcengine.com/docs/doubao-voice/seed-tts-3-0-http-streaming
//          https://www.volcengine.com/docs/doubao-voice/seed-tts-3-0-errors
//  - Request body uses output_format { format, sample_rate, bit_rate } and
//    voice_settings { speed, volume, pitch, instructions } per the official schema.
//  - Only Seed TTS 3.0 voices (voice-list-3-0-1, *_v3_uranus_bigtts) are accepted;
//    TTS 2.0/1.0 voices are explicitly not supported by this endpoint.
//  - Doubao voice API Key is a separate product credential from Ark/LLM keys
//    (speech console x-api-key vs Ark Bearer); it lives only under 'volc-doubao'.
//  - Legacy 2.0/V3 (openspeech.bytedance.com/api/v3/tts/unidirectional with
//    X-Api-App-Id / X-Api-Access-Key / resource ids) is NOT mixed here.
//  - Voice cloning/design and async long-text are not implemented this round.

const contracts = require('../contracts');
const voiceErrors = require('../errors');
const runtime = require('../runtime');
const kit = require('./online-provider-kit');

const {
  VOICE_ERROR_CODES,
  createVoiceError,
  isVoiceError,
  classifyThrownError
} = voiceErrors;

const PROVIDER_ID = 'volc-doubao';
const ISSUER = 'volcengine-doubao-voice';
const API_PRODUCT = 'doubao-seed-tts-3';
const AUTH_SCHEME = 'x-api-key';
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'volc-doubao-seed-tts-3-http-v1',
  protocol: 'https',
  transport: 'http',
  method: 'POST',
  hostByRegion: Object.freeze({ 'cn-beijing': 'voice.cn-beijing.volces.com' }),
  path: '/api/v3/text-to-speech/{voiceId}/streaming',
  regionScoped: true,
  workspaceScoped: false,
  confirmed: true
});
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 120000;
const BASE_URL = 'https://voice.cn-beijing.volces.com';
const ENDPOINT_PREFIX = '/api/v3/text-to-speech/';
const ENDPOINT_SUFFIX = '/streaming';
const MAX_RESPONSE_BYTES = 40 * 1024 * 1024;
const MAX_TEXT_LENGTH = 10000;
const MAX_INSTRUCTION_LENGTH = 500;

const SUPPORTED_REGIONS = Object.freeze(['cn-beijing']);
const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: 'doubao-seed-tts-3.0', displayName: 'Doubao Seed TTS 3.0', lifecycle: 'current' })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));
const DEFAULT_MODEL_ID = 'doubao-seed-tts-3.0';

const SUPPORTED_FORMATS = Object.freeze(['mp3', 'pcm', 'ogg_opus']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([8000, 16000, 22050, 24000, 32000, 44100, 48000]);
const SAMPLE_RATES_BY_FORMAT = Object.freeze({
  mp3: Object.freeze([8000, 16000, 22050, 24000, 32000, 44100, 48000]),
  pcm: Object.freeze([8000, 16000, 22050, 24000, 32000, 44100, 48000]),
  ogg_opus: Object.freeze([48000])
});
const DEFAULT_SAMPLE_RATES = Object.freeze({ mp3: 24000, pcm: 24000, ogg_opus: 48000 });
const DEFAULT_BIT_RATE = 64000;

// Seed TTS 3.0 voices verified against the official 3.0 voice list
// (https://docs.volcengine.com/docs/doubao-voice/voice-list-3-0-1): only
// *_v3_uranus_bigtts ids are valid for the 3.0 endpoint; TTS 2.0 ids such as
// zh_female_vv_uranus_bigtts are explicitly NOT supported here.
const VOICE_DEFS = Object.freeze([
  Object.freeze({ voiceId: 'multi_female_tuanzi_v3_uranus_bigtts', displayName: '团子 3.0', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'multi_male_taocheng_v3_uranus_bigtts', displayName: '小天 3.0', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'multi_male_m191_v3_uranus_bigtts', displayName: '云舟 3.0', language: 'zh-CN' }),
  Object.freeze({ voiceId: 'multi_female_zhixingnv_v3_uranus_bigtts', displayName: '知性女声 3.0', language: 'zh-CN' })
]);
const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));

const DEFAULT_CONFIG = Object.freeze({
  region: 'cn-beijing',
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: 'multi_female_tuanzi_v3_uranus_bigtts',
  format: 'mp3',
  sampleRate: 24000,
  speed: 1.0,
  volume: 1.0,
  pitch: 0
});

const CAPABILITIES = Object.freeze({
  contentTts: true,
  realtimeConversation: false,
  formats: ['mp3', 'pcm', 'opus'],
  sampleRates: SUPPORTED_SAMPLE_RATES.slice(),
  streaming: 'none',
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

// Seed TTS 3.0 official error code / type mapping (see docs/doubao-voice/seed-tts-3-0-errors):
//   validation_error/invalid_request 400, authentication_error 401, payment_required 402,
//   authorization_error 403, not_found 404, rate_limit_error 429, internal_error 500.
// Legacy numeric codes are retained only for tolerant mapping of older relays.
const VENDOR_ERROR_MAP = Object.freeze({
  '40402003': VOICE_ERROR_CODES.INVALID_REQUEST,
  '45000000': VOICE_ERROR_CODES.AUTH_FAILED,
  '55000000': VOICE_ERROR_CODES.SERVER_ERROR,
  // Seed TTS 3.0 official error codes
  invalid_parameters: VOICE_ERROR_CODES.INVALID_REQUEST,
  missing_required_field: VOICE_ERROR_CODES.INVALID_REQUEST,
  invalid_voice_id: VOICE_ERROR_CODES.INVALID_REQUEST,
  invalid_voice_settings: VOICE_ERROR_CODES.INVALID_REQUEST,
  unsupported_model: VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY,
  text_too_long: VOICE_ERROR_CODES.INVALID_REQUEST,
  empty_text: VOICE_ERROR_CODES.INVALID_REQUEST,
  invalid_text: VOICE_ERROR_CODES.INVALID_REQUEST,
  invalid_output_format: VOICE_ERROR_CODES.INVALID_REQUEST,
  bad_request: VOICE_ERROR_CODES.INVALID_REQUEST,
  malformed_json: VOICE_ERROR_CODES.INVALID_REQUEST,
  invalid_content_type: VOICE_ERROR_CODES.INVALID_REQUEST,
  request_too_large: VOICE_ERROR_CODES.INVALID_REQUEST,
  invalid_api_key: VOICE_ERROR_CODES.AUTH_FAILED,
  missing_api_key: VOICE_ERROR_CODES.AUTH_FAILED,
  invalid_authorization_header: VOICE_ERROR_CODES.AUTH_FAILED,
  unauthorized: VOICE_ERROR_CODES.AUTH_FAILED,
  insufficient_credits: VOICE_ERROR_CODES.BILLING_REQUIRED,
  forbidden: VOICE_ERROR_CODES.AUTH_FAILED,
  insufficient_permissions: VOICE_ERROR_CODES.AUTH_FAILED,
  voice_access_denied: VOICE_ERROR_CODES.AUTH_FAILED,
  model_access_denied: VOICE_ERROR_CODES.AUTH_FAILED,
  voice_not_found: VOICE_ERROR_CODES.INVALID_REQUEST,
  model_not_found: VOICE_ERROR_CODES.INVALID_REQUEST,
  pronunciation_dictionary_not_found: VOICE_ERROR_CODES.INVALID_REQUEST,
  rate_limit_exceeded: VOICE_ERROR_CODES.RATE_LIMITED,
  concurrent_limit_exceeded: VOICE_ERROR_CODES.RATE_LIMITED,
  internal_error: VOICE_ERROR_CODES.SERVER_ERROR,
  // Seed TTS 3.0 official error types
  validation_error: VOICE_ERROR_CODES.INVALID_REQUEST,
  invalid_request: VOICE_ERROR_CODES.INVALID_REQUEST,
  authentication_error: VOICE_ERROR_CODES.AUTH_FAILED,
  payment_required: VOICE_ERROR_CODES.BILLING_REQUIRED,
  authorization_error: VOICE_ERROR_CODES.AUTH_FAILED,
  not_found: VOICE_ERROR_CODES.INVALID_REQUEST,
  rate_limit_error: VOICE_ERROR_CODES.RATE_LIMITED
});

const CONFIG_FIELDS = Object.freeze([
  'region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate',
  'speed', 'volume', 'pitch', 'languageCode', 'instruction'
]);
const LANGUAGE_CODE_RE = /^[A-Za-z0-9-]{1,32}$/;

function isSecretFieldName(field) {
  return kit.isSecretFieldName(field);
}

function getCredentialBindingMismatch(binding, config) {
  return kit.getCredentialBindingMismatch(binding, config);
}

function buildEndpoint(voiceId) {
  return BASE_URL + ENDPOINT_PREFIX + encodeURIComponent(voiceId) + ENDPOINT_SUFFIX;
}

function validateDoubaoConfig(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: [{ field: '$', message: 'config must be an object' }], value: null };
  }
  for (const key of Object.keys(input)) {
    if (isSecretFieldName(key)) {
      errors.push({ field: key, message: 'credentials must not be stored in ordinary provider configuration' });
      continue;
    }
    if (CONFIG_FIELDS.indexOf(key) < 0) errors.push({ field: key, message: 'unknown or out-of-scope field' });
  }
  const value = {};
  const region = input.region === undefined ? DEFAULT_CONFIG.region : input.region;
  if (SUPPORTED_REGIONS.indexOf(region) < 0) errors.push({ field: 'region', message: 'must be cn-beijing' });
  else value.region = region;
  if (input.workspaceId !== undefined) {
    if (typeof input.workspaceId !== 'string') errors.push({ field: 'workspaceId', message: 'must be a string' });
    else value.workspaceId = input.workspaceId.trim();
  } else value.workspaceId = '';
  const modelId = input.modelId === undefined ? DEFAULT_MODEL_ID : input.modelId;
  if (typeof modelId !== 'string' || MODEL_IDS.indexOf(modelId) < 0) {
    errors.push({ field: 'modelId', message: 'unsupported model' });
  } else value.modelId = modelId;
  const voiceId = input.voiceId === undefined ? DEFAULT_CONFIG.voiceId : input.voiceId;
  if (typeof voiceId !== 'string' || VOICE_IDS.indexOf(voiceId) < 0) {
    errors.push({ field: 'voiceId', message: 'voice is not registered' });
  } else value.voiceId = voiceId;
  const format = input.format === undefined ? DEFAULT_CONFIG.format : String(input.format).toLowerCase();
  if (SUPPORTED_FORMATS.indexOf(format) < 0) {
    errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') });
  } else value.format = format;
  const allowedRates = SAMPLE_RATES_BY_FORMAT[value.format];
  const defaultRate = DEFAULT_SAMPLE_RATES[value.format];
  const sampleRate = input.sampleRate === undefined
    ? (defaultRate === undefined ? DEFAULT_CONFIG.sampleRate : defaultRate)
    : input.sampleRate;
  if (allowedRates) {
    if (!Number.isInteger(sampleRate) || allowedRates.indexOf(sampleRate) < 0) {
      errors.push({ field: 'sampleRate', message: 'for ' + value.format + ' must be one of ' + allowedRates.join(', ') });
    } else value.sampleRate = sampleRate;
  } else if (!Number.isInteger(sampleRate) || SUPPORTED_SAMPLE_RATES.indexOf(sampleRate) < 0) {
    errors.push({ field: 'sampleRate', message: 'must be one of ' + SUPPORTED_SAMPLE_RATES.join(', ') });
  } else value.sampleRate = sampleRate;
  const speed = input.speed === undefined ? DEFAULT_CONFIG.speed : input.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.5 || speed > 2) {
    errors.push({ field: 'speed', message: 'must be between 0.5 and 2' });
  } else value.speed = speed;
  const volume = input.volume === undefined ? DEFAULT_CONFIG.volume : input.volume;
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0.5 || volume > 2) {
    errors.push({ field: 'volume', message: 'must be between 0.5 and 2' });
  } else value.volume = volume;
  const pitch = input.pitch === undefined ? DEFAULT_CONFIG.pitch : input.pitch;
  if (!Number.isInteger(pitch) || pitch < -12 || pitch > 12) {
    errors.push({ field: 'pitch', message: 'must be an integer between -12 and 12' });
  } else value.pitch = pitch;
  if (input.languageCode !== undefined && input.languageCode !== '') {
    if (typeof input.languageCode !== 'string' || !LANGUAGE_CODE_RE.test(input.languageCode)) {
      errors.push({ field: 'languageCode', message: 'must be a safe language code' });
    } else value.languageCode = input.languageCode;
  }
  if (input.instruction !== undefined) {
    if (typeof input.instruction !== 'string') errors.push({ field: 'instruction', message: 'must be a string' });
    else if (input.instruction.length > MAX_INSTRUCTION_LENGTH) {
      errors.push({ field: 'instruction', message: 'must be at most ' + MAX_INSTRUCTION_LENGTH + ' characters' });
    } else if (input.instruction.trim()) value.instruction = input.instruction;
  }
  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertDoubaoConfig(input) {
  return kit.assertConfig(PROVIDER_ID, 'Doubao', validateDoubaoConfig, input);
}

function _rejectUnsupported(req) {
  if (req.ssml === true) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Doubao Seed TTS 3.0 does not support SSML in this integration',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'ssml-unsupported'
    });
  }
  if (req.timestamps && req.timestamps !== 'none') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Doubao Seed TTS 3.0 does not declare subtitle timestamp support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'timestamps-unsupported'
    });
  }
  if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Doubao Seed TTS 3.0 does not support style objects',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'style-unsupported'
    });
  }
  if (req.language !== undefined && req.language !== '' && !LANGUAGE_CODE_RE.test(String(req.language))) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid language code', stage: 'validate', providerId: PROVIDER_ID, providerCode: 'invalid-language'
    });
  }
}

function _vendorError(code, message, type, requestId) {
  const key = String(code);
  const typeKey = type === undefined || type === null ? '' : String(type);
  const mapped = (Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, key) ? VENDOR_ERROR_MAP[key] : null) ||
    (typeKey && Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, typeKey) ? VENDOR_ERROR_MAP[typeKey] : null) ||
    VOICE_ERROR_CODES.PROTOCOL_ERROR;
  return createVoiceError(mapped, {
    message: message || 'Doubao Seed TTS 3.0 returned an error',
    stage: 'response',
    providerId: PROVIDER_ID,
    providerCode: key,
    requestId: requestId || null
  });
}

function _parseErrorEnvelope(response) {
  try {
    if (!response || !response.body) return null;
    const text = Buffer.isBuffer(response.body) ? response.body.toString('utf8') : String(response.body);
    if (!text || text.length > 64 * 1024) return null;
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
        parsed.event === 'error' && parsed.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)) {
      return parsed.error;
    }
  } catch (_e) { /* not a JSON error envelope */ }
  return null;
}

function _mapStatusFallback(status) {
  if (status === 400 || status === 404 || status === 422) return VOICE_ERROR_CODES.INVALID_REQUEST;
  if (status === 401 || status === 403) return VOICE_ERROR_CODES.AUTH_FAILED;
  if (status === 402) return VOICE_ERROR_CODES.BILLING_REQUIRED;
  if (status === 408) return VOICE_ERROR_CODES.TIMEOUT;
  if (status === 429) return VOICE_ERROR_CODES.RATE_LIMITED;
  if (status >= 500 && status <= 599) return VOICE_ERROR_CODES.SERVER_ERROR;
  return VOICE_ERROR_CODES.PROTOCOL_ERROR;
}

function _errorFromResponse(response, secret) {
  const status = response && typeof response.statusCode === 'number' ? response.statusCode : undefined;
  const envelope = _parseErrorEnvelope(response);
  if (!envelope) {
    return kit.errorFromResponse({
      providerId: PROVIDER_ID, label: 'Doubao', stage: 'request',
      response: response || {}, vendorCodeMap: VENDOR_ERROR_MAP, secret: secret
    });
  }
  const code = envelope.code !== undefined && envelope.code !== null && String(envelope.code).trim() !== ''
    ? String(envelope.code).trim().slice(0, 128)
    : (envelope.type !== undefined && envelope.type !== null && String(envelope.type).trim() !== ''
      ? String(envelope.type).trim().slice(0, 128) : null);
  const type = typeof envelope.type === 'string' ? envelope.type.trim() : '';
  let mapped = code && Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, code) ? VENDOR_ERROR_MAP[code] : null;
  if (!mapped && type && Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, type)) mapped = VENDOR_ERROR_MAP[type];
  if (!mapped) mapped = _mapStatusFallback(status);
  let message = typeof envelope.message === 'string' && envelope.message.trim()
    ? envelope.message.trim().slice(0, 500)
    : 'Doubao Seed TTS 3.0 returned an error';
  if (secret) message = kit.redactSecretText(message, secret);
  const requestId = typeof envelope.request_id === 'string' && envelope.request_id.trim()
    ? envelope.request_id.trim().slice(0, 128) : null;
  return createVoiceError(mapped, {
    message: message,
    stage: 'request',
    providerId: PROVIDER_ID,
    providerStatus: status == null ? null : status,
    providerCode: code,
    requestId: requestId
  });
}

function parseStreamAudio(bodyBuffer) {
  const text = Buffer.isBuffer(bodyBuffer) ? bodyBuffer.toString('utf8') : String(bodyBuffer || '');
  const lines = text.split(/\r?\n/);
  const chunks = [];
  let eventCount = 0;
  let sawOfficialEvent = false;
  let finalSeen = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    if (raw === '[DONE]') break;
    let event;
    try {
      event = JSON.parse(raw);
    } catch (_e) {
      throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
        message: 'Doubao Seed TTS 3.0 returned invalid JSONL',
        stage: 'response', providerId: PROVIDER_ID, providerCode: 'invalid-jsonl'
      });
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
        message: 'Doubao Seed TTS 3.0 returned an invalid stream event',
        stage: 'response', providerId: PROVIDER_ID, providerCode: 'invalid-response'
      });
    }
    eventCount += 1;

    if (typeof event.event === 'string') {
      sawOfficialEvent = true;
      if (event.event === 'ready' || event.event === 'alignment') continue;
      if (event.event === 'final') { finalSeen = true; break; }
      if (event.event === 'error') {
        const errObj = event.error && typeof event.error === 'object' && !Array.isArray(event.error) ? event.error : {};
        const code = errObj.code !== undefined && errObj.code !== null
          ? errObj.code
          : (errObj.type !== undefined && errObj.type !== null ? errObj.type : 'error');
        const msg = typeof errObj.message === 'string' ? errObj.message.slice(0, 500) : null;
        throw _vendorError(code, msg, errObj.type, errObj.request_id);
      }
      if (event.event === 'audio') {
        if (typeof event.audio !== 'string' || !event.audio.trim()) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Doubao Seed TTS 3.0 returned an audio event without audio data',
            stage: 'response', providerId: PROVIDER_ID, providerCode: 'invalid-audio-event'
          });
        }
        chunks.push(kit.decodeBase64Strict(event.audio, PROVIDER_ID, 'Doubao', null));
        continue;
      }
      throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
        message: 'Doubao Seed TTS 3.0 returned an unexpected stream event: ' + String(event.event).slice(0, 64),
        stage: 'response', providerId: PROVIDER_ID, providerCode: 'unexpected-event'
      });
    }

    // Tolerant compatibility for non-official JSONL shapes.
    if (event.code !== undefined && event.code !== null && Number(event.code) !== 0) {
      throw _vendorError(event.code, typeof event.message === 'string' ? event.message.slice(0, 500) : null);
    }
    if (event.error) {
      const ecode = typeof event.error === 'object'
        ? (event.error.code !== undefined ? event.error.code : 'error')
        : event.error;
      const emsg = typeof event.error === 'object' && typeof event.error.message === 'string'
        ? event.error.message.slice(0, 500) : null;
      throw _vendorError(ecode, emsg);
    }
    const candidates = [
      event.audio,
      event.audio_data,
      event.data,
      event.audioContent,
      event.result && event.result.audio,
      event.result && event.result.data
    ];
    for (const cand of candidates) {
      if (typeof cand === 'string' && cand.trim()) {
        chunks.push(kit.decodeBase64Strict(cand, PROVIDER_ID, 'Doubao', event.request_id || null));
        break;
      }
    }
  }
  if (eventCount === 0) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: 'Doubao Seed TTS 3.0 returned an empty stream',
      stage: 'response', providerId: PROVIDER_ID, providerCode: 'empty-response'
    });
  }
  if (sawOfficialEvent && !finalSeen) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: 'Doubao Seed TTS 3.0 stream ended without a final event',
      stage: 'response', providerId: PROVIDER_ID, providerCode: 'incomplete-stream'
    });
  }
  return Buffer.concat(chunks);
}

function createDoubaoTtsProvider(options) {
  const o = options || {};
  const baseDeps = {
    credentialStore: o.credentialStore || null,
    httpClient: o.httpClient || null,
    binding: o.binding || null,
    config: Object.assign({}, o.config || {}),
    timeoutMs: typeof o.timeoutMs === 'number' && o.timeoutMs > 0 ? o.timeoutMs : DEFAULT_TIMEOUT_MS
  };

  const models = MODEL_DEFS.map(function (m) {
    return {
      modelId: m.modelId,
      displayName: m.displayName,
      lifecycle: m.lifecycle,
      capabilities: Object.assign({}, CAPABILITIES)
    };
  });

  function createAdapter(adapterOptions) {
    const ao = adapterOptions || {};
    const credentialStore = ao.credentialStore || baseDeps.credentialStore;
    const httpClient = ao.httpClient || baseDeps.httpClient || require('../http-client').createHttpClient();
    const binding = ao.binding !== undefined ? ao.binding : baseDeps.binding;
    const rawConfig = Object.assign({}, baseDeps.config, ao.config || {});
    const defaultTimeoutMs = ao.timeoutMs > 0 ? ao.timeoutMs : baseDeps.timeoutMs;

    async function synthesize(request, ctx) {
      const c = ctx || {};
      const req = contracts.assertContentTtsRequest(request);
      const signal = c.signal || req.signal || null;
      if (req.providerId !== PROVIDER_ID) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'providerId must be ' + PROVIDER_ID, stage: 'validate', providerId: PROVIDER_ID
        });
      }
      if (MODEL_IDS.indexOf(req.modelId) < 0) {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'Unsupported Doubao model: ' + req.modelId,
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'unsupported-model'
        });
      }
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
      }
      _rejectUnsupported(req);
      if (req.text.length > MAX_TEXT_LENGTH) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Doubao Seed TTS 3.0 text exceeds ' + MAX_TEXT_LENGTH + ' characters',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'text-too-long'
        });
      }
      // The content request contract uses 'opus'; Seed TTS 3.0 names the
      // container 'ogg_opus' in output_format.format (official value).
      const requestedFormat = String(req.format || 'mp3').toLowerCase();
      const providerFormat = requestedFormat === 'opus' ? 'ogg_opus' : requestedFormat;
      const effectiveInput = Object.assign({}, rawConfig, {
        modelId: req.modelId,
        voiceId: req.voiceId,
        format: providerFormat,
        sampleRate: req.sampleRate === undefined ? rawConfig.sampleRate : req.sampleRate
      });
      if (req.rate !== undefined) effectiveInput.speed = req.rate;
      if (req.pitch !== undefined) effectiveInput.pitch = req.pitch;
      if (req.volume !== undefined) effectiveInput.volume = req.volume;
      if (req.instruction !== undefined && req.instruction.trim()) effectiveInput.instruction = req.instruction;
      if (req.language !== undefined && req.language.trim()) effectiveInput.languageCode = req.language.trim();
      const validated = assertDoubaoConfig(effectiveInput);
      contracts.assertCapabilityRequirements(CAPABILITIES, {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: kit.normalizeFormatName(validated.format),
        sampleRate: validated.sampleRate,
        rateControl: req.rate !== undefined,
        pitchControl: req.pitch !== undefined,
        languageHints: req.language !== undefined && req.language !== ''
      });

      const apiKey = await kit.assertCredentials({
        providerId: PROVIDER_ID, label: 'Doubao', credentialStore: credentialStore,
        binding: binding, config: validated
      });

      // Official Seed TTS 3.0 request body (docs seed-tts-3-0-http-streaming):
      // output_format holds format/sample_rate/bit_rate; voice_settings holds
      // speed/volume/pitch/instructions; language_code is top-level.
      const outputFormat = {
        format: validated.format,
        sample_rate: validated.sampleRate
      };
      if (validated.format !== 'pcm') outputFormat.bit_rate = DEFAULT_BIT_RATE;
      const voiceSettings = {
        speed: validated.speed,
        volume: validated.volume,
        pitch: validated.pitch
      };
      if (validated.instruction) voiceSettings.instructions = [validated.instruction];
      const bodyObj = {
        model_id: validated.modelId,
        text: req.text,
        output_format: outputFormat,
        voice_settings: voiceSettings
      };
      if (validated.languageCode) bodyObj.language_code = validated.languageCode;
      const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
      const timeoutMs = c.timeoutMs > 0 ? c.timeoutMs : defaultTimeoutMs;

      try {
        const response = await runtime.withTimeoutAndSignal(function () {
          return httpClient.request({
            method: 'POST',
            url: buildEndpoint(validated.voiceId),
            headers: {
              'X-Api-Key': apiKey,
              'Content-Type': 'application/json'
            },
            body: body,
            signal: signal,
            timeoutMs: timeoutMs,
            retries: 0,
            maxResponseBytes: MAX_RESPONSE_BYTES,
            blockPrivateAddresses: true,
            stage: 'request',
            providerId: PROVIDER_ID
          });
        }, { timeoutMs: timeoutMs, signal: signal, stage: 'request', providerId: PROVIDER_ID });

        if (!response || typeof response.statusCode !== 'number' ||
            response.statusCode < 200 || response.statusCode >= 300) {
          throw _errorFromResponse(response || {}, apiKey);
        }
        const buffer = parseStreamAudio(response.body);
        if (buffer.length === 0) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Doubao Seed TTS 3.0 returned no audio data',
            stage: 'response', providerId: PROVIDER_ID, providerCode: 'missing-audio-data'
          });
        }
        return kit.finalizeAudioResult({
          providerId: PROVIDER_ID,
          label: 'Doubao',
          modelId: validated.modelId,
          voiceId: validated.voiceId,
          requestedFormat: validated.format,
          sampleRate: validated.sampleRate,
          channels: 1,
          buffer: buffer,
          providerMeta: {
            seedTtsVersion: '3.0',
            jsonlStream: true,
            formatRequested: validated.format
          }
        });
      } catch (e) {
        if (isVoiceError(e)) {
          if (e.providerId && e.providerId !== PROVIDER_ID) kit.rethrowPreserving(PROVIDER_ID, e, { stage: 'request' });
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
    displayName: '火山引擎豆包语音 Seed TTS 3.0',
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
  displayName: '火山引擎豆包语音 Seed TTS 3.0',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:volc-doubao.content', mode: 'managed' })
  ]),
});

module.exports = {
  PROVIDER_DESCRIPTOR: PROVIDER_DESCRIPTOR,
  PROVIDER_ID: PROVIDER_ID,
  ISSUER: ISSUER,
  API_PRODUCT: API_PRODUCT,
  AUTH_SCHEME: AUTH_SCHEME,
  ENDPOINT_PROFILE: ENDPOINT_PROFILE,
  KIND_ONLINE: KIND_ONLINE,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  BASE_URL: BASE_URL,
  MAX_TEXT_LENGTH: MAX_TEXT_LENGTH,
  SUPPORTED_REGIONS: SUPPORTED_REGIONS,
  MODEL_DEFS: MODEL_DEFS,
  MODEL_IDS: MODEL_IDS,
  DEFAULT_MODEL_ID: DEFAULT_MODEL_ID,
  SUPPORTED_FORMATS: SUPPORTED_FORMATS,
  SUPPORTED_SAMPLE_RATES: SUPPORTED_SAMPLE_RATES,
  SAMPLE_RATES_BY_FORMAT: SAMPLE_RATES_BY_FORMAT,
  DEFAULT_SAMPLE_RATES: DEFAULT_SAMPLE_RATES,
  DEFAULT_BIT_RATE: DEFAULT_BIT_RATE,
  VOICE_DEFS: VOICE_DEFS,
  VOICE_IDS: VOICE_IDS,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  CONFIG_FIELDS: CONFIG_FIELDS,
  isSecretFieldName: isSecretFieldName,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  buildEndpoint: buildEndpoint,
  parseStreamAudio: parseStreamAudio,
  validateDoubaoConfig: validateDoubaoConfig,
  assertDoubaoConfig: assertDoubaoConfig,
  createDoubaoTtsProvider: createDoubaoTtsProvider,
  DoubaoTtsProvider: createDoubaoTtsProvider
};
