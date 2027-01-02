'use strict';

// Rokit unified voice — Tencent TokenHub Tenlai-TTS-v1 provider (ONLINE_SERVICE).
//
//  - Official endpoint: POST https://tokenhub.tencentmaas.com/v1/tenlai/ttsproxy/text_to_voice
//    with Authorization: Bearer <TokenHub CN API Key>.
//  - Voice setting uses the official numeric system voice IDs (sent as numbers,
//    matching the official request example); only voices listed on the Tenlai
//    sync TTS page are accepted.
//  - Request: model, text, voice_setting{voice_id, speed, volume},
//    audio_setting{sample_rate}, output_format (mp3 or pcm).
//  - Text limits follow the official guide: at most 100 Chinese characters
//    (a full-width punctuation mark counts as one) or about 300 Latin letters.
//  - Synchronous JSON response: { data: { audio_url }, status, trace_id }.
//    The official page shows audio_url as a signed HTTPS URL in the response
//    example and also describes it as Base64-encoded audio; both documented
//    shapes are accepted, anything else fails closed, and the signed URL is
//    never returned, logged or embedded in errors/metadata.
//  - China issuer tencent-tokenhub-cn; shares the TokenHub CN API Key domain
//    with TokenHub text models (same site, same account-key auth).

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

const PROVIDER_ID = 'tencent-tokenhub';
const PROVIDER_LABEL = 'Tencent TokenHub';
const ISSUER = 'tencent-tokenhub-cn';
const API_PRODUCT = 'tokenhub-tenlai-tts';
const AUTH_SCHEME = 'bearer';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 120000;
const ENDPOINT_URL = 'https://tokenhub.tencentmaas.com/v1/tenlai/ttsproxy/text_to_voice';
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'tokenhub-tenlai-tts-v1',
  protocol: 'https',
  transport: 'http',
  method: 'POST',
  hostByRegion: Object.freeze({ cn: 'tokenhub.tencentmaas.com' }),
  path: '/v1/tenlai/ttsproxy/text_to_voice',
  regionScoped: true,
  workspaceScoped: false,
  confirmed: true
});
const MAX_RESPONSE_BYTES = 30 * 1024 * 1024;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const MAX_TEXT_LENGTH = 300;
const MAX_BILLED_UNITS = 100;

const SUPPORTED_REGIONS = Object.freeze(['cn']);
const DEFAULT_MODEL_ID = 'tenlai-tts-v1.0';
const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: DEFAULT_MODEL_ID, displayName: 'Tenlai-TTS-v1', lifecycle: 'current' })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));

const SUPPORTED_FORMATS = Object.freeze(['mp3', 'pcm']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([8000, 16000, 24000]);
const DEFAULT_SAMPLE_RATE = 16000;

const MIN_SPEED = -2;
const MAX_SPEED = 6;
const MIN_VOLUME = -10;
const MAX_VOLUME = 10;

const VOICE_DEFS = Object.freeze([
  Object.freeze({ voiceId: '402000', displayName: '云晓芙', language: 'zh/en' }),
  Object.freeze({ voiceId: '402001', displayName: '云小团', language: 'zh/en' }),
  Object.freeze({ voiceId: '402002', displayName: '云大围', language: 'zh/en' }),
  Object.freeze({ voiceId: '403015', displayName: '云大渊', language: 'zh/en' }),
  Object.freeze({ voiceId: '403016', displayName: '云小驰', language: 'zh/en' }),
  Object.freeze({ voiceId: '403017', displayName: '云嘉言', language: 'zh/en' }),
  Object.freeze({ voiceId: '403018', displayName: '云佳宁', language: 'zh/en' }),
  Object.freeze({ voiceId: '403019', displayName: '云小柚', language: 'zh/en' }),
  Object.freeze({ voiceId: '403020', displayName: '云小灵', language: 'zh/en' }),
  Object.freeze({ voiceId: '403021', displayName: '云大岩', language: 'zh/en' }),
  Object.freeze({ voiceId: '404003', displayName: '云阿锦', language: 'zh/en' }),
  Object.freeze({ voiceId: '404004', displayName: '云佳蓉', language: 'zh/en' }),
  Object.freeze({ voiceId: '403009', displayName: '云嘉尔', language: 'zh/en' }),
  Object.freeze({ voiceId: '403010', displayName: '云嘉和', language: 'zh/en' }),
  Object.freeze({ voiceId: '403011', displayName: '云嘉瑜', language: 'zh/en' }),
  Object.freeze({ voiceId: '403012', displayName: '云嘉辉', language: 'zh/en' }),
  Object.freeze({ voiceId: '403013', displayName: '云小璇', language: 'zh/en' }),
  Object.freeze({ voiceId: '403014', displayName: '云佳洁', language: 'zh/en' }),
  Object.freeze({ voiceId: '404000', displayName: '云佳妍(广)', language: 'yue/en' }),
  Object.freeze({ voiceId: '404001', displayName: '云阿仁(广)', language: 'yue/en' }),
  Object.freeze({ voiceId: '404002', displayName: '云佳妍(港)', language: 'yue/en' }),
  Object.freeze({ voiceId: '403000', displayName: '云小朵', language: 'zh/en' }),
  Object.freeze({ voiceId: '403001', displayName: '云小和', language: 'zh/en' }),
  Object.freeze({ voiceId: '403002', displayName: '云小帅', language: 'zh/en' }),
  Object.freeze({ voiceId: '403003', displayName: '云小天', language: 'zh/en' }),
  Object.freeze({ voiceId: '403004', displayName: '云大川', language: 'zh/en' }),
  Object.freeze({ voiceId: '403005', displayName: '云雅琴', language: 'zh/en' }),
  Object.freeze({ voiceId: '403006', displayName: 'YunMia', language: 'zh/en' }),
  Object.freeze({ voiceId: '403007', displayName: 'YunLeo', language: 'zh/en' }),
  Object.freeze({ voiceId: '403008', displayName: '云小洋', language: 'zh/en' })
]);
const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));
const DEFAULT_VOICE_ID = '402000';

const DEFAULT_CONFIG = Object.freeze({
  region: 'cn',
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: DEFAULT_VOICE_ID,
  format: 'mp3',
  sampleRate: DEFAULT_SAMPLE_RATE,
  speed: 1.0,
  volume: 0
});

const CAPABILITIES = Object.freeze({
  contentTts: true,
  realtimeConversation: false,
  formats: SUPPORTED_FORMATS.slice(),
  sampleRates: SUPPORTED_SAMPLE_RATES.slice(),
  streaming: 'none',
  timestamps: 'none',
  ssml: false,
  markdownFilter: false,
  rateControl: true,
  pitchControl: false,
  voiceClone: false,
  voiceDesign: false,
  multiSpeaker: false,
  maxCharsPerRequest: MAX_TEXT_LENGTH,
  asyncJobs: false,
  cancel: true,
  languageHints: false,
  voiceExpiry: false
});

// TokenHub maas-gateway business error codes (official API error code guide).
const VENDOR_ERROR_MAP = Object.freeze({
  '400001': VOICE_ERROR_CODES.INVALID_REQUEST,
  '400002': VOICE_ERROR_CODES.INVALID_REQUEST,
  '400003': VOICE_ERROR_CODES.INVALID_REQUEST,
  '400004': VOICE_ERROR_CODES.INVALID_REQUEST,
  '400005': VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY,
  '400006': VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY,
  '401006': VOICE_ERROR_CODES.INVALID_REQUEST,
  '401001': VOICE_ERROR_CODES.AUTH_FAILED,
  '401002': VOICE_ERROR_CODES.AUTH_FAILED,
  '401003': VOICE_ERROR_CODES.AUTH_FAILED,
  '401004': VOICE_ERROR_CODES.AUTH_FAILED,
  '401005': VOICE_ERROR_CODES.AUTH_FAILED,
  '401007': VOICE_ERROR_CODES.BILLING_REQUIRED,
  '401008': VOICE_ERROR_CODES.BILLING_REQUIRED
});

const CONFIG_FIELDS = Object.freeze([
  'region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'speed', 'volume'
]);

function isSecretFieldName(field) {
  return kit.isSecretFieldName(field);
}

function getCredentialBindingMismatch(binding, config) {
  return kit.getCredentialBindingMismatch(binding, config);
}

function _isCjkOrFullWidth(ch) {
  const cp = ch.codePointAt(0);
  return (cp >= 0x3400 && cp <= 0x4DBF) ||
    (cp >= 0x4E00 && cp <= 0x9FFF) ||
    (cp >= 0xF900 && cp <= 0xFAFF) ||
    (cp >= 0x20000 && cp <= 0x2EBEF) ||
    (cp >= 0x30000 && cp <= 0x323AF) ||
    (cp >= 0x3000 && cp <= 0x303F) ||
    (cp >= 0xFF00 && cp <= 0xFFEF);
}

// Official limit: at most 100 Chinese characters (full-width punctuation counts
// as one character) or about 300 Latin letters. Measured in thirds of a unit.
function countTextUnitsThirds(text) {
  let thirds = 0;
  for (const ch of String(text || '')) thirds += _isCjkOrFullWidth(ch) ? 3 : 1;
  return thirds;
}

function _statusToVoiceCode(status) {
  if (status === 400 || status === 404 || status === 409 || status === 422) return VOICE_ERROR_CODES.INVALID_REQUEST;
  if (status === 401 || status === 403) return VOICE_ERROR_CODES.AUTH_FAILED;
  if (status === 402) return VOICE_ERROR_CODES.BILLING_REQUIRED;
  if (status === 408 || status === 504) return VOICE_ERROR_CODES.TIMEOUT;
  if (status === 429) return VOICE_ERROR_CODES.RATE_LIMITED;
  if (status >= 500 && status <= 599) return VOICE_ERROR_CODES.SERVER_ERROR;
  return VOICE_ERROR_CODES.PROTOCOL_ERROR;
}

function _retryAfterMs(response) {
  const raw = kit.headerValue(response && response.headers, 'retry-after');
  if (raw === null || raw === undefined) return null;
  const val = Array.isArray(raw) ? raw[0] : raw;
  const secs = Number(String(val).trim());
  if (!Number.isFinite(secs) || secs < 0) return null;
  return Math.round(secs * 1000);
}

function _parseErrorEnvelope(response) {
  try {
    if (!response || !response.body) return null;
    const buf = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || []);
    if (buf.length === 0 || buf.length > 64 * 1024) return null;
    const parsed = JSON.parse(buf.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const errObj = parsed.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)
      ? parsed.error : null;
    let code = null;
    let message = null;
    let requestId = null;
    if (errObj) {
      if (errObj.code !== undefined && errObj.code !== null && String(errObj.code).trim() !== '') {
        code = String(errObj.code).trim();
      } else if (typeof errObj.type === 'string' && errObj.type.trim() !== '') {
        code = errObj.type.trim();
      }
      if (typeof errObj.message === 'string' && errObj.message.trim() !== '') message = errObj.message.trim();
      else if (typeof errObj.message_zh === 'string' && errObj.message_zh.trim() !== '') message = errObj.message_zh.trim();
      if (typeof errObj.request_id === 'string' && errObj.request_id.trim() !== '') requestId = errObj.request_id.trim();
    }
    if (!requestId) {
      for (const k of ['request_id', 'trace_id']) {
        if (typeof parsed[k] === 'string' && parsed[k].trim() !== '') { requestId = parsed[k].trim(); break; }
      }
    }
    return { code: code, message: message, requestId: requestId };
  } catch (_e) {
    return null;
  }
}

function _buildVendorError(o) {
  const opts = o || {};
  const status = typeof opts.status === 'number' ? opts.status : null;
  const vendorCode = opts.vendorCode !== undefined && opts.vendorCode !== null && String(opts.vendorCode).trim() !== ''
    ? String(opts.vendorCode).trim().slice(0, 128)
    : null;
  let code = null;
  if (vendorCode && Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, vendorCode)) {
    code = VENDOR_ERROR_MAP[vendorCode];
  } else if (status !== null && status >= 400) {
    code = _statusToVoiceCode(status);
  } else {
    code = opts.defaultCode || VOICE_ERROR_CODES.PROTOCOL_ERROR;
  }
  let message = opts.message ? String(opts.message).slice(0, 500) : undefined;
  if (message && opts.secret) message = kit.redactSecretText(message, opts.secret);
  const details = {
    message: message,
    stage: opts.stage || 'request',
    providerId: PROVIDER_ID,
    providerStatus: status,
    providerCode: vendorCode,
    requestId: opts.requestId || null
  };
  if (code === VOICE_ERROR_CODES.RATE_LIMITED && typeof opts.retryAfterMs === 'number' && opts.retryAfterMs >= 0) {
    details.retryAfterMs = opts.retryAfterMs;
  }
  return createVoiceError(code, details);
}

function _errorFromHttpResponse(response, secret) {
  const status = response && typeof response.statusCode === 'number' ? response.statusCode : null;
  const env = _parseErrorEnvelope(response) || {};
  return _buildVendorError({
    status: status,
    vendorCode: env.code,
    message: env.message,
    requestId: env.requestId,
    secret: secret,
    stage: 'request',
    retryAfterMs: _retryAfterMs(response)
  });
}

function validateTencentTokenhubConfig(input) {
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
  if (SUPPORTED_REGIONS.indexOf(region) < 0) errors.push({ field: 'region', message: 'must be cn' });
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
    errors.push({ field: 'voiceId', message: 'unsupported voice' });
  } else value.voiceId = voiceId;

  let format = input.format === undefined ? DEFAULT_CONFIG.format : input.format;
  if (typeof format !== 'string') {
    errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') });
    format = DEFAULT_CONFIG.format;
  } else {
    format = format.toLowerCase();
    if (SUPPORTED_FORMATS.indexOf(format) < 0) {
      errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') });
      format = DEFAULT_CONFIG.format;
    } else value.format = format;
  }

  const sampleRate = input.sampleRate === undefined ? DEFAULT_SAMPLE_RATE : input.sampleRate;
  if (!Number.isInteger(sampleRate) || SUPPORTED_SAMPLE_RATES.indexOf(sampleRate) < 0) {
    errors.push({ field: 'sampleRate', message: 'must be one of ' + SUPPORTED_SAMPLE_RATES.join(', ') });
  } else value.sampleRate = sampleRate;

  const speed = input.speed === undefined ? DEFAULT_CONFIG.speed : input.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < MIN_SPEED || speed > MAX_SPEED) {
    errors.push({ field: 'speed', message: 'must be a number between ' + MIN_SPEED + ' and ' + MAX_SPEED });
  } else value.speed = speed;

  const volume = input.volume === undefined ? DEFAULT_CONFIG.volume : input.volume;
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < MIN_VOLUME || volume > MAX_VOLUME) {
    errors.push({ field: 'volume', message: 'must be a number between ' + MIN_VOLUME + ' and ' + MAX_VOLUME });
  } else value.volume = volume;

  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertTencentTokenhubConfig(input) {
  return kit.assertConfig(PROVIDER_ID, PROVIDER_LABEL, validateTencentTokenhubConfig, input);
}

function _rejectUnsupported(req) {
  if (req.pitch !== undefined) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Tencent TokenHub TTS does not support pitch',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'parameter-unsupported'
    });
  }
  if (req.ssml === true) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Tencent TokenHub TTS does not support SSML',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'ssml-unsupported'
    });
  }
  if (req.timestamps && req.timestamps !== 'none') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Tencent TokenHub TTS does not declare timestamp support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'timestamps-unsupported'
    });
  }
  if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Tencent TokenHub TTS does not support style objects',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'style-unsupported'
    });
  }
  if (req.instruction !== undefined && req.instruction !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Tencent TokenHub TTS does not support instructions',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'instruction-unsupported'
    });
  }
  if (req.language !== undefined && req.language !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Tencent TokenHub TTS auto-selects language and does not accept a language parameter',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'language-unsupported'
    });
  }
}

function _decodeInlineAudio(raw, format, requestId) {
  const s = String(raw || '').trim();
  if (/^https?:\/\//i.test(s)) return { kind: 'url', url: s };
  return { kind: 'base64', buffer: kit.decodeBase64Strict(s, PROVIDER_ID, PROVIDER_LABEL, requestId) };
}

function createTencentTokenhubTtsProvider(options) {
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
          message: 'Unsupported Tencent TokenHub TTS model: ' + req.modelId,
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'unsupported-model'
        });
      }
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
      }
      _rejectUnsupported(req);
      if (countTextUnitsThirds(req.text) > MAX_BILLED_UNITS * 3) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Tencent TokenHub TTS text exceeds the official limit (100 Chinese characters or about 300 Latin letters)',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'text-too-long'
        });
      }
      const effectiveInput = Object.assign({}, rawConfig, {
        modelId: req.modelId,
        voiceId: req.voiceId,
        format: String(req.format || rawConfig.format || 'mp3').toLowerCase(),
        sampleRate: req.sampleRate === undefined ? rawConfig.sampleRate : req.sampleRate,
        speed: req.rate === undefined ? rawConfig.speed : req.rate,
        volume: req.volume === undefined ? rawConfig.volume : req.volume
      });
      const validated = assertTencentTokenhubConfig(effectiveInput);
      contracts.assertCapabilityRequirements(CAPABILITIES, {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: validated.format,
        sampleRate: validated.sampleRate
      });

      const body = Buffer.from(JSON.stringify({
        model: validated.modelId,
        text: req.text,
        voice_setting: {
          voice_id: Number(validated.voiceId),
          speed: validated.speed,
          volume: validated.volume
        },
        audio_setting: {
          sample_rate: validated.sampleRate
        },
        output_format: validated.format
      }), 'utf8');
      if (body.length > MAX_REQUEST_BODY_BYTES) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Tencent TokenHub TTS request body exceeds ' + MAX_REQUEST_BODY_BYTES + ' bytes',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'request-body-too-large'
        });
      }

      const apiKey = await kit.assertCredentials({
        providerId: PROVIDER_ID, label: PROVIDER_LABEL, credentialStore: credentialStore,
        binding: binding, config: validated
      });
      const timeoutMs = c.timeoutMs > 0 ? c.timeoutMs : defaultTimeoutMs;
      const deadline = Date.now() + timeoutMs;
      let receivedAudio = false;

      try {
        const response = await runtime.withTimeoutAndSignal(function () {
          return httpClient.request({
            method: 'POST',
            url: ENDPOINT_URL,
            headers: {
              'Authorization': 'Bearer ' + apiKey,
              'Content-Type': 'application/json',
              'Accept': 'application/json'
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
          throw _errorFromHttpResponse(response || {}, apiKey);
        }

        const parsed = kit.parseJsonResponse(response, PROVIDER_ID, PROVIDER_LABEL, 'response');
        const traceId = (typeof parsed.trace_id === 'string' && parsed.trace_id.trim())
          ? parsed.trace_id.trim().slice(0, 128)
          : ((typeof parsed.request_id === 'string' && parsed.request_id.trim()) ? parsed.request_id.trim().slice(0, 128) : null);

        if (parsed.error !== undefined && parsed.error !== null) {
          const env = _parseErrorEnvelope(response) || {};
          throw _buildVendorError({
            status: response.statusCode,
            vendorCode: env.code,
            message: env.message,
            requestId: env.requestId || traceId,
            secret: apiKey,
            stage: 'response',
            defaultCode: VOICE_ERROR_CODES.SERVER_ERROR,
            retryAfterMs: _retryAfterMs(response)
          });
        }
        const baseResp = parsed.base_resp;
        if (baseResp && typeof baseResp === 'object' && !Array.isArray(baseResp) &&
            baseResp.status_code !== undefined && baseResp.status_code !== null &&
            String(baseResp.status_code) !== '0') {
          throw _buildVendorError({
            status: null,
            vendorCode: baseResp.status_code,
            message: typeof baseResp.status_msg === 'string' ? baseResp.status_msg : null,
            requestId: traceId,
            secret: apiKey,
            stage: 'response',
            defaultCode: VOICE_ERROR_CODES.SERVER_ERROR
          });
        }

        const status = parsed.status;
        const completed = status === 'completed' || status === 2 || status === '2';
        const failed = status === 'failed' || status === 3 || status === '3';
        if (!completed) {
          if (failed) {
            throw createVoiceError(VOICE_ERROR_CODES.SERVER_ERROR, {
              message: 'Tencent TokenHub TTS synthesis failed',
              stage: 'response', providerId: PROVIDER_ID,
              providerStatus: response.statusCode, providerCode: 'synthesis-failed', requestId: traceId
            });
          }
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Tencent TokenHub TTS returned an unexpected synthesis status',
            stage: 'response', providerId: PROVIDER_ID,
            providerStatus: response.statusCode, providerCode: 'unexpected-status', requestId: traceId
          });
        }

        const data = parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data) ? parsed.data : null;
        const audioField = data && typeof data.audio_url === 'string' ? data.audio_url.trim() : '';
        if (!audioField) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Tencent TokenHub TTS response is missing audio data',
            stage: 'response', providerId: PROVIDER_ID,
            providerStatus: response.statusCode, providerCode: 'missing-audio', requestId: traceId
          });
        }
        if (audioField.length > 8 * 1024 * 1024) {
          throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: 'Tencent TokenHub TTS inline audio payload exceeds the accepted limit',
            stage: 'response', providerId: PROVIDER_ID,
            providerStatus: response.statusCode, providerCode: 'audio-too-large', requestId: traceId
          });
        }

        const decoded = _decodeInlineAudio(audioField, validated.format, traceId);
        let buffer;
        let durationMs;
        if (decoded.kind === 'url') {
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            throw createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
              message: 'Tencent TokenHub TTS audio download timed out',
              stage: 'download', providerId: PROVIDER_ID, requestId: traceId
            });
          }
          const download = await runtime.withTimeoutAndSignal(function () {
            return httpClient.downloadAudio(decoded.url, {
              providerId: PROVIDER_ID,
              stage: 'download',
              timeoutMs: remaining,
              signal: signal,
              retries: 0
            });
          }, { timeoutMs: remaining, signal: signal, stage: 'download', providerId: PROVIDER_ID });
          if (!download || download.ok !== true || !Buffer.isBuffer(download.buffer) || download.buffer.length === 0) {
            throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'Downloaded Tencent TokenHub TTS audio is empty',
              stage: 'download', providerId: PROVIDER_ID,
              providerCode: 'invalid-audio-result', requestId: traceId
            });
          }
          if (validated.format !== 'pcm' && download.format && download.format !== validated.format) {
            throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'Downloaded audio format does not match the requested format',
              stage: 'download', providerId: PROVIDER_ID,
              providerCode: 'audio-format-mismatch', requestId: traceId
            });
          }
          buffer = download.buffer;
          receivedAudio = buffer.length > 0;
          durationMs = typeof download.durationMs === 'number' && download.durationMs > 0 ? download.durationMs : undefined;
        } else {
          buffer = decoded.buffer;
          receivedAudio = buffer.length > 0;
        }

        return kit.finalizeAudioResult({
          providerId: PROVIDER_ID,
          label: PROVIDER_LABEL,
          modelId: validated.modelId,
          voiceId: validated.voiceId,
          requestedFormat: validated.format,
          sampleRate: validated.sampleRate,
          channels: 1,
          buffer: buffer,
          durationMs: durationMs,
          usage: parsed.usage,
          requestId: traceId,
          providerMeta: {
            contentStreaming: false,
            transport: 'http-whole-response',
            endpointProfileId: ENDPOINT_PROFILE.profileId,
            audioSource: decoded.kind,
            formatRequested: validated.format,
            traceId: traceId
          }
        });
      } catch (e) {
        if (isVoiceError(e)) {
          if (receivedAudio && e.code !== VOICE_ERROR_CODES.CANCELLED &&
              e.code !== VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED) {
            throw createVoiceError(VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED, {
              message: 'Tencent TokenHub TTS failed after audio output started',
              stage: e.stage || 'request',
              providerId: PROVIDER_ID,
              providerStatus: e.providerStatus,
              providerCode: e.providerCode,
              requestId: e.requestId,
              originalCode: e.code,
              retryable: false
            });
          }
          if (e.providerId && e.providerId !== PROVIDER_ID) kit.rethrowPreserving(PROVIDER_ID, e, { stage: 'request' });
          throw e;
        }
        throw classifyThrownError(e, {
          signal: signal, stage: 'request', providerId: PROVIDER_ID,
          hasAudio: receivedAudio
        });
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
    displayName: 'Tencent TokenHub TTS',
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
  displayName: 'Tencent TokenHub TTS',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:tencent-tokenhub.content', mode: 'managed' })
  ])
});

module.exports = {
  PROVIDER_DESCRIPTOR: PROVIDER_DESCRIPTOR,
  PROVIDER_ID: PROVIDER_ID,
  ISSUER: ISSUER,
  API_PRODUCT: API_PRODUCT,
  AUTH_SCHEME: AUTH_SCHEME,
  KIND_ONLINE: KIND_ONLINE,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  ENDPOINT_URL: ENDPOINT_URL,
  ENDPOINT_PROFILE: ENDPOINT_PROFILE,
  MAX_TEXT_LENGTH: MAX_TEXT_LENGTH,
  MAX_BILLED_UNITS: MAX_BILLED_UNITS,
  MAX_REQUEST_BODY_BYTES: MAX_REQUEST_BODY_BYTES,
  SUPPORTED_REGIONS: SUPPORTED_REGIONS,
  MODEL_DEFS: MODEL_DEFS,
  MODEL_IDS: MODEL_IDS,
  DEFAULT_MODEL_ID: DEFAULT_MODEL_ID,
  SUPPORTED_FORMATS: SUPPORTED_FORMATS,
  SUPPORTED_SAMPLE_RATES: SUPPORTED_SAMPLE_RATES,
  DEFAULT_SAMPLE_RATE: DEFAULT_SAMPLE_RATE,
  MIN_SPEED: MIN_SPEED,
  MAX_SPEED: MAX_SPEED,
  MIN_VOLUME: MIN_VOLUME,
  MAX_VOLUME: MAX_VOLUME,
  VOICE_DEFS: VOICE_DEFS,
  VOICE_IDS: VOICE_IDS,
  DEFAULT_VOICE_ID: DEFAULT_VOICE_ID,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  CONFIG_FIELDS: CONFIG_FIELDS,
  countTextUnitsThirds: countTextUnitsThirds,
  isSecretFieldName: isSecretFieldName,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  validateTencentTokenhubConfig: validateTencentTokenhubConfig,
  assertTencentTokenhubConfig: assertTencentTokenhubConfig,
  createTencentTokenhubTtsProvider: createTencentTokenhubTtsProvider,
  TencentTokenhubTtsProvider: createTencentTokenhubTtsProvider
};
