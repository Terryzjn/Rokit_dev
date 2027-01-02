'use strict';

// Rokit unified voice — SiliconFlow (硅基流动) Global TTS provider (ONLINE_SERVICE).
//
//  - Official endpoint: POST https://api.siliconflow.com/v1/audio/speech (Bearer).
//  - Global site only. Global accounts/API keys (cloud.siliconflow.com) are a
//    separate credential domain from the China site (api.siliconflow.cn); the
//    global issuer is siliconflow-global and the credential slot is
//    'siliconflow-global', never the China slot 'siliconflow'.
//  - Preset system voices only: alex/benjamin/charles/david/anna/bella/claire/diana,
//    sent as "<modelId>:<voiceId>" (e.g. FunAudioLLM/CosyVoice2-0.5B:alex).
//  - Request: model, input, voice, response_format, sample_rate, speed, gain,
//    stream. Formats mp3/opus/wav/pcm with format-specific sample rates.
//  - stream=true is collected as a whole HTTP response and persisted as one
//    complete audio result; it is NOT incremental playback/streaming output.
//  - The response body is audio bytes. If failure happens after audio starts,
//    the request fails with partial_audio_failed (never a truncated success).
//  - Voice clone/upload, voice management and dynamic voice (references) are
//    separate non-pilot capabilities and are intentionally rejected here.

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

const PROVIDER_ID = 'siliconflow-global';
const ISSUER = 'siliconflow-global';
const API_PRODUCT = 'siliconflow-global-audio-speech';
const AUTH_SCHEME = 'bearer';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 120000;
const GLOBAL_HOST = 'api.siliconflow.com';
const FORBIDDEN_CN_HOST = 'api.siliconflow.cn';
const ENDPOINT_URL = 'https://' + GLOBAL_HOST + '/v1/audio/speech';
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'siliconflow-global-audio-speech-v1',
  protocol: 'https',
  transport: 'http',
  method: 'POST',
  hostByRegion: Object.freeze({ global: GLOBAL_HOST }),
  path: '/v1/audio/speech',
  regionScoped: true,
  workspaceScoped: false,
  confirmed: true
});
const MAX_RESPONSE_BYTES = 30 * 1024 * 1024;
const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
const MAX_TEXT_LENGTH = 128000;

const SUPPORTED_REGIONS = Object.freeze(['global']);
const DEFAULT_MODEL_ID = 'FunAudioLLM/CosyVoice2-0.5B';
const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: DEFAULT_MODEL_ID, displayName: 'CosyVoice2-0.5B', lifecycle: 'current' })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));

const SUPPORTED_FORMATS = Object.freeze(['mp3', 'opus', 'wav', 'pcm']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([8000, 16000, 24000, 32000, 44100, 48000]);
const SAMPLE_RATES_BY_FORMAT = Object.freeze({
  mp3: Object.freeze([32000, 44100]),
  opus: Object.freeze([48000]),
  wav: Object.freeze([8000, 16000, 24000, 32000, 44100]),
  pcm: Object.freeze([8000, 16000, 24000, 32000, 44100])
});
const DEFAULT_SAMPLE_RATES = Object.freeze({
  mp3: 44100,
  opus: 48000,
  wav: 44100,
  pcm: 44100
});
const VOICE_DEFS = Object.freeze([
  Object.freeze({ voiceId: 'alex', displayName: 'Alex', language: 'multi' }),
  Object.freeze({ voiceId: 'benjamin', displayName: 'Benjamin', language: 'multi' }),
  Object.freeze({ voiceId: 'charles', displayName: 'Charles', language: 'multi' }),
  Object.freeze({ voiceId: 'david', displayName: 'David', language: 'multi' }),
  Object.freeze({ voiceId: 'anna', displayName: 'Anna', language: 'multi' }),
  Object.freeze({ voiceId: 'bella', displayName: 'Bella', language: 'multi' }),
  Object.freeze({ voiceId: 'claire', displayName: 'Claire', language: 'multi' }),
  Object.freeze({ voiceId: 'diana', displayName: 'Diana', language: 'multi' })
]);
const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));

const MIN_SPEED = 0.25;
const MAX_SPEED = 4.0;
const MIN_GAIN = -10;
const MAX_GAIN = 10;

const DEFAULT_CONFIG = Object.freeze({
  region: 'global',
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: 'alex',
  format: 'mp3',
  sampleRate: 44100,
  speed: 1.0,
  gain: 0,
  stream: false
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

const VENDOR_ERROR_MAP = Object.freeze({
  '20012': VOICE_ERROR_CODES.INVALID_REQUEST,
  '50505': VOICE_ERROR_CODES.SERVER_ERROR,
  '400': VOICE_ERROR_CODES.INVALID_REQUEST,
  '401': VOICE_ERROR_CODES.AUTH_FAILED,
  '403': VOICE_ERROR_CODES.AUTH_FAILED,
  '404': VOICE_ERROR_CODES.INVALID_REQUEST,
  '429': VOICE_ERROR_CODES.RATE_LIMITED,
  '500': VOICE_ERROR_CODES.SERVER_ERROR,
  '503': VOICE_ERROR_CODES.SERVER_ERROR,
  '504': VOICE_ERROR_CODES.TIMEOUT
});

const CONFIG_FIELDS = Object.freeze([
  'region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'speed', 'gain', 'stream'
]);

function isSecretFieldName(field) {
  return kit.isSecretFieldName(field);
}

function getCredentialBindingMismatch(binding, config) {
  return kit.getCredentialBindingMismatch(binding, config);
}

// The endpoint is derived from the validated region so no code path can fall
// back to the China host or any non-global origin.
function buildEndpointUrl(region) {
  const host = region === 'global' ? ENDPOINT_PROFILE.hostByRegion.global : null;
  if (!host || host === FORBIDDEN_CN_HOST) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'SiliconFlow Global TTS only supports the global region',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'unsupported-region'
    });
  }
  return 'https://' + host + ENDPOINT_PROFILE.path;
}

function _acceptMime(format) {
  if (format === 'mp3') return 'audio/mpeg';
  if (format === 'opus') return 'audio/ogg';
  if (format === 'wav') return 'audio/wav';
  if (format === 'pcm') return 'audio/pcm';
  return 'application/octet-stream';
}

function validateSiliconflowGlobalConfig(input) {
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
  if (SUPPORTED_REGIONS.indexOf(region) < 0) errors.push({ field: 'region', message: 'must be global' });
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

  const allowedRates = SAMPLE_RATES_BY_FORMAT[format] || [DEFAULT_SAMPLE_RATES.mp3];
  const defaultRate = DEFAULT_SAMPLE_RATES[format] || 44100;
  const sampleRate = input.sampleRate === undefined ? defaultRate : input.sampleRate;
  if (!Number.isInteger(sampleRate) || allowedRates.indexOf(sampleRate) < 0) {
    errors.push({ field: 'sampleRate', message: 'for ' + format + ' must be one of ' + allowedRates.join(', ') });
  } else value.sampleRate = sampleRate;

  const speed = input.speed === undefined ? DEFAULT_CONFIG.speed : input.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < MIN_SPEED || speed > MAX_SPEED) {
    errors.push({ field: 'speed', message: 'must be a number between ' + MIN_SPEED + ' and ' + MAX_SPEED });
  } else value.speed = speed;

  const gain = input.gain === undefined ? DEFAULT_CONFIG.gain : input.gain;
  if (typeof gain !== 'number' || !Number.isFinite(gain) || gain < MIN_GAIN || gain > MAX_GAIN) {
    errors.push({ field: 'gain', message: 'must be a number between ' + MIN_GAIN + ' and ' + MAX_GAIN });
  } else value.gain = gain;

  const stream = input.stream === undefined ? DEFAULT_CONFIG.stream : input.stream;
  if (typeof stream !== 'boolean') errors.push({ field: 'stream', message: 'must be boolean' });
  else value.stream = stream;

  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertSiliconflowGlobalConfig(input) {
  return kit.assertConfig(PROVIDER_ID, 'SiliconFlow Global', validateSiliconflowGlobalConfig, input);
}

function _rejectUnsupported(req) {
  if (req.pitch !== undefined || req.volume !== undefined) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'SiliconFlow Global TTS does not support pitch/volume request parameters',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'parameter-unsupported'
    });
  }
  if (req.ssml === true) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'SiliconFlow Global TTS does not support SSML',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'ssml-unsupported'
    });
  }
  if (req.timestamps && req.timestamps !== 'none') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'SiliconFlow Global TTS does not declare timestamp support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'timestamps-unsupported'
    });
  }
  if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'SiliconFlow Global TTS does not support style objects',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'style-unsupported'
    });
  }
  if (req.instruction !== undefined && req.instruction !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'SiliconFlow Global TTS does not accept a separate instruction parameter',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'instruction-unsupported'
    });
  }
  if (req.language !== undefined && req.language !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'SiliconFlow Global TTS does not accept a language parameter',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'language-unsupported'
    });
  }
}

function _declaredContentLength(response) {
  const headers = response && response.headers;
  if (!headers || typeof headers !== 'object') return null;
  let raw = null;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'content-length') { raw = headers[key]; break; }
  }
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function createSiliconflowGlobalTtsProvider(options) {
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
          message: 'Unsupported SiliconFlow Global TTS model: ' + req.modelId,
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'unsupported-model'
        });
      }
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
      }
      _rejectUnsupported(req);
      if (req.text.length > MAX_TEXT_LENGTH) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'SiliconFlow Global TTS text exceeds ' + MAX_TEXT_LENGTH + ' characters',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'text-too-long'
        });
      }
      const effectiveInput = Object.assign({}, rawConfig, {
        modelId: req.modelId,
        voiceId: req.voiceId,
        format: String(req.format || 'mp3').toLowerCase(),
        sampleRate: req.sampleRate === undefined ? rawConfig.sampleRate : req.sampleRate,
        speed: req.rate === undefined ? rawConfig.speed : req.rate
      });
      const validated = assertSiliconflowGlobalConfig(effectiveInput);
      contracts.assertCapabilityRequirements(CAPABILITIES, {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: validated.format,
        sampleRate: validated.sampleRate
      });
      const endpointUrl = buildEndpointUrl(validated.region);

      const body = Buffer.from(JSON.stringify({
        model: validated.modelId,
        input: req.text,
        voice: validated.modelId + ':' + validated.voiceId,
        response_format: validated.format,
        sample_rate: validated.sampleRate,
        speed: validated.speed,
        gain: validated.gain,
        stream: validated.stream
      }), 'utf8');
      if (body.length > MAX_REQUEST_BODY_BYTES) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'SiliconFlow Global TTS request body exceeds ' + MAX_REQUEST_BODY_BYTES + ' bytes',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'request-body-too-large'
        });
      }

      const apiKey = await kit.assertCredentials({
        providerId: PROVIDER_ID, label: 'SiliconFlow Global', credentialStore: credentialStore,
        binding: binding, config: validated
      });
      const timeoutMs = c.timeoutMs > 0 ? c.timeoutMs : defaultTimeoutMs;
      let receivedAudio = false;

      try {
        const response = await runtime.withTimeoutAndSignal(function () {
          return httpClient.request({
            method: 'POST',
            url: endpointUrl,
            headers: {
              'Authorization': 'Bearer ' + apiKey,
              'Content-Type': 'application/json',
              'Accept': _acceptMime(validated.format)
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
              message: 'SiliconFlow Global TTS synthesis timed out', stage: 'request',
              providerId: PROVIDER_ID, providerStatus: 504
            });
          }
          throw kit.errorFromResponse({
            providerId: PROVIDER_ID, label: 'SiliconFlow Global', stage: 'request',
            response: response || {}, vendorCodeMap: VENDOR_ERROR_MAP, secret: apiKey
          });
        }
        const buffer = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || []);
        const expectedLength = _declaredContentLength(response);
        if (expectedLength !== null && expectedLength !== buffer.length) {
          receivedAudio = buffer.length > 0;
          throw createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
            message: 'SiliconFlow Global TTS response ended before the declared Content-Length',
            stage: 'request', providerId: PROVIDER_ID,
            providerStatus: response.statusCode, providerCode: 'response-truncated'
          });
        }
        receivedAudio = buffer.length > 0;
        return kit.finalizeAudioResult({
          providerId: PROVIDER_ID,
          label: 'SiliconFlow Global',
          modelId: validated.modelId,
          voiceId: validated.voiceId,
          requestedFormat: validated.format,
          sampleRate: validated.sampleRate,
          channels: 1,
          buffer: buffer,
          providerMeta: {
            contentStreaming: false,
            transport: 'http-whole-response',
            streamRequested: validated.stream,
            responseFormat: validated.format
          }
        });
      } catch (e) {
        if (isVoiceError(e)) {
          if (receivedAudio && e.code !== VOICE_ERROR_CODES.CANCELLED &&
              e.code !== VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED) {
            throw createVoiceError(VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED, {
              message: 'SiliconFlow Global TTS failed after audio output started',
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
    displayName: 'SiliconFlow Global TTS',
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
  displayName: 'SiliconFlow Global TTS',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:siliconflow-global.content', mode: 'managed' })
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
  GLOBAL_HOST: GLOBAL_HOST,
  FORBIDDEN_CN_HOST: FORBIDDEN_CN_HOST,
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
  MIN_GAIN: MIN_GAIN,
  MAX_GAIN: MAX_GAIN,
  VOICE_DEFS: VOICE_DEFS,
  VOICE_IDS: VOICE_IDS,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  CONFIG_FIELDS: CONFIG_FIELDS,
  isSecretFieldName: isSecretFieldName,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  buildEndpointUrl: buildEndpointUrl,
  validateSiliconflowGlobalConfig: validateSiliconflowGlobalConfig,
  assertSiliconflowGlobalConfig: assertSiliconflowGlobalConfig,
  createSiliconflowGlobalTtsProvider: createSiliconflowGlobalTtsProvider,
  SiliconflowGlobalTtsProvider: createSiliconflowGlobalTtsProvider
};
