'use strict';

// Rokit unified voice — Zhipu BigModel GLM-TTS provider (ONLINE_SERVICE).
//
// Official contract (docs.bigmodel.cn, verified 2027-01-02):
//  - POST https://open.bigmodel.cn/api/paas/v4/audio/speech with Bearer auth,
//    using the same BigModel API Key as the chat (LLM) API; issuer is shared
//    with llm:bigmodel.chat (zhipu-bigmodel).
//  - Only model glm-tts and 7 preset system voices (tongtong/chuichui/
//    xiaochen/jam/kazi/douji/luodo); input maxLength 1024 characters;
//    speed in [0.5, 2] (default 1.0); volume in (0, 10] (default 1.0).
//  - Non-streaming (stream=false) returns the whole audio body as binary
//    (audio/wav). Sample rate 24000 Hz per the official response note and the
//    streaming sample (return_sample_rate: 24000). wav is the only verified
//    non-streaming container; PCM container details (bit depth/channels) are
//    not documented, so pcm is rejected instead of guessed.
//  - stream=true / encode_format are NOT used: content TTS here is whole
//    HTTP response only. Voice clone (glm-tts-clone, /paas/v4/voice/clone) and
//    speech-to-text (/paas/v4/audio/transcriptions) are separate capabilities
//    and are intentionally rejected by this adapter.
//  - Official error envelope: { "error": { "code": "<business code>", "message": "..." } }.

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

const PROVIDER_ID = 'bigmodel';
const ISSUER = 'zhipu-bigmodel';
const API_PRODUCT = 'bigmodel-audio-speech';
const AUTH_SCHEME = 'bearer';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 120000;
const ENDPOINT_URL = 'https://open.bigmodel.cn/api/paas/v4/audio/speech';
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'bigmodel-audio-speech-v1',
  protocol: 'https',
  transport: 'http',
  method: 'POST',
  hostByRegion: Object.freeze({ cn: 'open.bigmodel.cn' }),
  path: '/api/paas/v4/audio/speech',
  regionScoped: true,
  workspaceScoped: false,
  confirmed: true
});
const MAX_RESPONSE_BYTES = 30 * 1024 * 1024;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const MAX_TEXT_LENGTH = 1024;

const SUPPORTED_REGIONS = Object.freeze(['cn']);
const DEFAULT_MODEL_ID = 'glm-tts';
const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: DEFAULT_MODEL_ID, displayName: 'GLM-TTS', lifecycle: 'current' })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));

// pcm is documented as a response_format enum value, but the official docs
// only describe audio/wav binary output for non-streaming calls and never
// state PCM bit depth/channels; keep it disabled until officially confirmed.
const SUPPORTED_FORMATS = Object.freeze(['wav']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([24000]);
const SAMPLE_RATES_BY_FORMAT = Object.freeze({
  wav: Object.freeze([24000])
});
const DEFAULT_SAMPLE_RATES = Object.freeze({
  wav: 24000
});

const VOICE_DEFS = Object.freeze([
  Object.freeze({ voiceId: 'tongtong', displayName: '彤彤（默认音色）' }),
  Object.freeze({ voiceId: 'chuichui', displayName: '锤锤' }),
  Object.freeze({ voiceId: 'xiaochen', displayName: '小陈' }),
  Object.freeze({ voiceId: 'jam', displayName: '动动动物圈 jam' }),
  Object.freeze({ voiceId: 'kazi', displayName: '动动动物圈 kazi' }),
  Object.freeze({ voiceId: 'douji', displayName: '动动动物圈 douji' }),
  Object.freeze({ voiceId: 'luodo', displayName: '动动动物圈 luodo' })
]);
const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));

const MIN_SPEED = 0.5;
const MAX_SPEED = 2.0;
const MIN_VOLUME = 0; // exclusive lower bound: volume must be > 0
const MAX_VOLUME = 10; // inclusive upper bound

const DEFAULT_CONFIG = Object.freeze({
  region: 'cn',
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: 'tongtong',
  format: 'wav',
  sampleRate: 24000,
  speed: 1.0,
  volume: 1.0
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

// Business error codes from https://docs.bigmodel.cn/cn/api/api-code
const VENDOR_ERROR_MAP = Object.freeze({
  '1000': VOICE_ERROR_CODES.AUTH_FAILED,
  '1001': VOICE_ERROR_CODES.AUTH_FAILED,
  '1003': VOICE_ERROR_CODES.AUTH_FAILED,
  '1005': VOICE_ERROR_CODES.AUTH_FAILED,
  '1113': VOICE_ERROR_CODES.BILLING_REQUIRED,
  '1200': VOICE_ERROR_CODES.SERVER_ERROR,
  '1210': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1211': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1212': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1213': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1214': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1215': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1220': VOICE_ERROR_CODES.AUTH_FAILED,
  '1221': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1222': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1230': VOICE_ERROR_CODES.SERVER_ERROR,
  '1234': VOICE_ERROR_CODES.SERVER_ERROR,
  '1261': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1301': VOICE_ERROR_CODES.CONTENT_POLICY,
  '1302': VOICE_ERROR_CODES.RATE_LIMITED,
  '1305': VOICE_ERROR_CODES.RATE_LIMITED,
  '1308': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1309': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1310': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1311': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1313': VOICE_ERROR_CODES.RATE_LIMITED,
  '1314': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1315': VOICE_ERROR_CODES.AUTH_FAILED,
  '1316': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1317': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1318': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1319': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1320': VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  '1321': VOICE_ERROR_CODES.QUOTA_EXHAUSTED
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

function validateZhipuGlmConfig(input) {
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
    errors.push({ field: 'voiceId', message: 'must be one of ' + VOICE_IDS.join(', ') });
  } else value.voiceId = voiceId;

  const rawFormat = input.format === undefined ? DEFAULT_CONFIG.format : input.format;
  let format = DEFAULT_CONFIG.format;
  if (typeof rawFormat !== 'string') {
    errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') });
  } else {
    format = rawFormat.toLowerCase();
    if (SUPPORTED_FORMATS.indexOf(format) < 0) {
      errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') + ' (pcm is unconfirmed)' });
      format = DEFAULT_CONFIG.format;
    } else value.format = format;
  }

  const allowedRates = SAMPLE_RATES_BY_FORMAT[format] || [24000];
  const sampleRate = input.sampleRate === undefined ? DEFAULT_SAMPLE_RATES[format] : input.sampleRate;
  if (!Number.isInteger(sampleRate) || allowedRates.indexOf(sampleRate) < 0) {
    errors.push({ field: 'sampleRate', message: 'for ' + format + ' must be one of ' + allowedRates.join(', ') });
  } else value.sampleRate = sampleRate;

  const speed = input.speed === undefined ? DEFAULT_CONFIG.speed : input.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < MIN_SPEED || speed > MAX_SPEED) {
    errors.push({ field: 'speed', message: 'must be a number between ' + MIN_SPEED + ' and ' + MAX_SPEED });
  } else value.speed = speed;

  const volume = input.volume === undefined ? DEFAULT_CONFIG.volume : input.volume;
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume <= MIN_VOLUME || volume > MAX_VOLUME) {
    errors.push({ field: 'volume', message: 'must be a number greater than ' + MIN_VOLUME + ' and at most ' + MAX_VOLUME });
  } else value.volume = volume;

  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertZhipuGlmConfig(input) {
  return kit.assertConfig(PROVIDER_ID, 'Zhipu GLM-TTS', validateZhipuGlmConfig, input);
}

function _rejectUnsupported(req) {
  if (req.pitch !== undefined) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Zhipu GLM-TTS does not support a pitch request parameter',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'parameter-unsupported'
    });
  }
  if (req.ssml === true) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Zhipu GLM-TTS does not support SSML',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'ssml-unsupported'
    });
  }
  if (req.timestamps && req.timestamps !== 'none') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Zhipu GLM-TTS does not declare timestamp support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'timestamps-unsupported'
    });
  }
  if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Zhipu GLM-TTS does not support style objects',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'style-unsupported'
    });
  }
  if (req.instruction !== undefined && req.instruction !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Zhipu GLM-TTS does not support instructions',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'instruction-unsupported'
    });
  }
  if (req.language !== undefined && req.language !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Zhipu GLM-TTS does not accept a language parameter',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'language-unsupported'
    });
  }
}

function _declaredContentLength(response) {
  const raw = kit.headerValue(response && response.headers, 'content-length');
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function _codePointLength(text) {
  return Array.from(String(text || '')).length;
}

function createZhipuGlmTtsProvider(options) {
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
          message: 'Unsupported Zhipu GLM-TTS model: ' + req.modelId,
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'unsupported-model'
        });
      }
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
      }
      _rejectUnsupported(req);
      if (_codePointLength(req.text) > MAX_TEXT_LENGTH) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Zhipu GLM-TTS text exceeds ' + MAX_TEXT_LENGTH + ' characters',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'text-too-long'
        });
      }
      const effectiveInput = Object.assign({}, rawConfig, {
        modelId: req.modelId,
        voiceId: req.voiceId,
        format: String(req.format || 'wav').toLowerCase(),
        sampleRate: req.sampleRate === undefined ? rawConfig.sampleRate : req.sampleRate,
        speed: req.rate === undefined ? rawConfig.speed : req.rate,
        volume: req.volume === undefined ? rawConfig.volume : req.volume
      });
      const validated = assertZhipuGlmConfig(effectiveInput);
      contracts.assertCapabilityRequirements(CAPABILITIES, {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: validated.format,
        sampleRate: validated.sampleRate
      });

      // Only documented request fields are sent: stream is always false (no
      // incremental output) and encode_format (stream-only) is never sent.
      const body = Buffer.from(JSON.stringify({
        model: validated.modelId,
        input: req.text,
        voice: validated.voiceId,
        response_format: validated.format,
        speed: validated.speed,
        volume: validated.volume,
        stream: false
      }), 'utf8');
      if (body.length > MAX_REQUEST_BODY_BYTES) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Zhipu GLM-TTS request body exceeds ' + MAX_REQUEST_BODY_BYTES + ' bytes',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'request-body-too-large'
        });
      }

      const apiKey = await kit.assertCredentials({
        providerId: PROVIDER_ID, label: 'Zhipu GLM-TTS', credentialStore: credentialStore,
        binding: binding, config: validated
      });
      const timeoutMs = c.timeoutMs > 0 ? c.timeoutMs : defaultTimeoutMs;
      let receivedAudio = false;

      try {
        const response = await runtime.withTimeoutAndSignal(function () {
          return httpClient.request({
            method: 'POST',
            url: ENDPOINT_URL,
            headers: {
              'Authorization': 'Bearer ' + apiKey,
              'Content-Type': 'application/json',
              'Accept': 'audio/wav'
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
          const status = response && response.statusCode;
          if (status === 504) {
            throw createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
              message: 'Zhipu GLM-TTS synthesis timed out', stage: 'request',
              providerId: PROVIDER_ID, providerStatus: 504
            });
          }
          throw kit.errorFromResponse({
            providerId: PROVIDER_ID, label: 'Zhipu GLM-TTS', stage: 'request',
            response: response || {}, vendorCodeMap: VENDOR_ERROR_MAP, secret: apiKey
          });
        }
        const contentType = String(kit.headerValue(response.headers, 'content-type') || '').toLowerCase();
        if (contentType.indexOf('application/json') >= 0) {
          // A 2xx JSON body is never audio: treat it as the official error
          // envelope (or a protocol failure), never as synthesized audio.
          throw kit.errorFromResponse({
            providerId: PROVIDER_ID, label: 'Zhipu GLM-TTS', stage: 'response',
            response: response, vendorCodeMap: VENDOR_ERROR_MAP, secret: apiKey
          });
        }
        const buffer = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || []);
        const expectedLength = _declaredContentLength(response);
        if (expectedLength !== null && expectedLength !== buffer.length) {
          receivedAudio = buffer.length > 0;
          throw createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
            message: 'Zhipu GLM-TTS response ended before the declared Content-Length',
            stage: 'request', providerId: PROVIDER_ID,
            providerStatus: response.statusCode, providerCode: 'response-truncated'
          });
        }
        receivedAudio = buffer.length > 0;
        return kit.finalizeAudioResult({
          providerId: PROVIDER_ID,
          label: 'Zhipu GLM-TTS',
          modelId: validated.modelId,
          voiceId: validated.voiceId,
          requestedFormat: validated.format,
          sampleRate: validated.sampleRate,
          channels: 1,
          buffer: buffer,
          providerMeta: {
            contentStreaming: false,
            transport: 'http-whole-response',
            streamRequested: false,
            responseFormat: validated.format,
            watermarkDefaultEnabled: true
          }
        });
      } catch (e) {
        if (isVoiceError(e)) {
          if (receivedAudio && e.code !== VOICE_ERROR_CODES.CANCELLED &&
              e.code !== VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED) {
            throw createVoiceError(VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED, {
              message: 'Zhipu GLM-TTS failed after audio output started',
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
        const classified = classifyThrownError(e, {
          signal: signal, stage: 'request', providerId: PROVIDER_ID,
          hasAudio: receivedAudio
        });
        throw classified;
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
    displayName: '智谱 GLM-TTS',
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
  displayName: '智谱 GLM-TTS',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:bigmodel.content', mode: 'managed' })
  ]),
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
  MAX_REQUEST_BODY_BYTES: MAX_REQUEST_BODY_BYTES,
  SUPPORTED_REGIONS: SUPPORTED_REGIONS,
  MODEL_DEFS: MODEL_DEFS,
  MODEL_IDS: MODEL_IDS,
  DEFAULT_MODEL_ID: DEFAULT_MODEL_ID,
  SUPPORTED_FORMATS: SUPPORTED_FORMATS,
  SUPPORTED_SAMPLE_RATES: SUPPORTED_SAMPLE_RATES,
  SAMPLE_RATES_BY_FORMAT: SAMPLE_RATES_BY_FORMAT,
  DEFAULT_SAMPLE_RATES: DEFAULT_SAMPLE_RATES,
  MIN_SPEED: MIN_SPEED,
  MAX_SPEED: MAX_SPEED,
  MIN_VOLUME: MIN_VOLUME,
  MAX_VOLUME: MAX_VOLUME,
  VOICE_DEFS: VOICE_DEFS,
  VOICE_IDS: VOICE_IDS,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  CONFIG_FIELDS: CONFIG_FIELDS,
  isSecretFieldName: isSecretFieldName,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  validateZhipuGlmConfig: validateZhipuGlmConfig,
  assertZhipuGlmConfig: assertZhipuGlmConfig,
  createZhipuGlmTtsProvider: createZhipuGlmTtsProvider,
  ZhipuGlmTtsProvider: createZhipuGlmTtsProvider
};
