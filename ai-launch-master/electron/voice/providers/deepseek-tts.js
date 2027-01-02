'use strict';

// Rokit unified voice — DeepSeek TTS provider (ONLINE_SERVICE).
//
//  - Official endpoint: POST https://api.deepseek.com/v1/tools/tts (Bearer).
//  - Only two official voices (stella/tide), wav or pcm (24kHz 16-bit mono),
//    HTTP whole-response body (not incremental streaming) with no
//    model/rate/pitch/volume parameters.
//  - Limits follow the official guide: at most 10,000 billed characters
//    (a Chinese character counts as 2, any other character as 1) and a
//    request body of at most 64 KiB.
//  - The response body is audio bytes. If the connection fails after audio has
//    started, or ends before the declared Content-Length, the request fails
//    with partial_audio_failed (never a truncated "success").
//  - Independent credential slot 'deepseek'; the LLM API key is NOT reused.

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

const PROVIDER_ID = 'deepseek';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 120000;
const ENDPOINT_URL = 'https://api.deepseek.com/v1/tools/tts';
const ISSUER = 'deepseek';
const API_PRODUCT = 'deepseek-tools-tts';
const AUTH_SCHEME = 'bearer';
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'deepseek-tools-tts-v1',
  protocol: 'https',
  transport: 'http',
  method: 'POST',
  hostByRegion: Object.freeze({ global: 'api.deepseek.com' }),
  path: '/v1/tools/tts',
  regionScoped: true,
  workspaceScoped: false,
  confirmed: true
});
const MAX_RESPONSE_BYTES = 30 * 1024 * 1024;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const MAX_TEXT_LENGTH = 10000;

const SUPPORTED_REGIONS = Object.freeze(['global']);
const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: 'deepseek-tts', displayName: 'DeepSeek TTS', lifecycle: 'current' })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));
const DEFAULT_MODEL_ID = 'deepseek-tts';

const SUPPORTED_FORMATS = Object.freeze(['wav', 'pcm']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([24000]);
const VOICE_DEFS = Object.freeze([
  Object.freeze({ voiceId: 'stella', displayName: 'stella（女声）', language: 'multi' }),
  Object.freeze({ voiceId: 'tide', displayName: 'tide（男声）', language: 'multi' })
]);
const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));

const DEFAULT_CONFIG = Object.freeze({
  region: 'global',
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: 'stella',
  format: 'wav',
  sampleRate: 24000,
  filterMarkdown: true
});

const CAPABILITIES = Object.freeze({
  contentTts: true,
  realtimeConversation: false,
  formats: SUPPORTED_FORMATS.slice(),
  sampleRates: SUPPORTED_SAMPLE_RATES.slice(),
  streaming: 'none',
  timestamps: 'none',
  ssml: false,
  markdownFilter: true,
  rateControl: false,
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
  '400': VOICE_ERROR_CODES.INVALID_REQUEST,
  '429': VOICE_ERROR_CODES.RATE_LIMITED,
  '503': VOICE_ERROR_CODES.SERVER_ERROR,
  '504': VOICE_ERROR_CODES.TIMEOUT
});

const CONFIG_FIELDS = Object.freeze([
  'region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'filterMarkdown'
]);

function isSecretFieldName(field) {
  return kit.isSecretFieldName(field);
}

function getCredentialBindingMismatch(binding, config) {
  return kit.getCredentialBindingMismatch(binding, config);
}

function isChineseCharacter(ch) {
  const cp = ch.codePointAt(0);
  return (cp >= 0x3400 && cp <= 0x4DBF) ||
    (cp >= 0x4E00 && cp <= 0x9FFF) ||
    (cp >= 0xF900 && cp <= 0xFAFF) ||
    (cp >= 0x20000 && cp <= 0x2EBEF) ||
    (cp >= 0x30000 && cp <= 0x323AF);
}

// Official billing rule: a Chinese character counts as 2 characters; any other
// character (letter, digit, space, punctuation) counts as 1.
function countBilledCharacters(text) {
  let count = 0;
  for (const ch of String(text || '')) {
    count += isChineseCharacter(ch) ? 2 : 1;
  }
  return count;
}

function responseBodyText(response) {
  try {
    if (!response || !response.body) return '';
    const buf = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || []);
    return buf.toString('utf8', 0, Math.min(buf.length, 16 * 1024));
  } catch (_e) {
    return '';
  }
}

function declaredContentLength(response) {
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

function validateDeepseekConfig(input) {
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
    errors.push({ field: 'voiceId', message: 'voice must be stella or tide' });
  } else value.voiceId = voiceId;
  const format = input.format === undefined ? DEFAULT_CONFIG.format : String(input.format).toLowerCase();
  if (SUPPORTED_FORMATS.indexOf(format) < 0) {
    errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') });
  } else value.format = format;
  const sampleRate = input.sampleRate === undefined ? DEFAULT_CONFIG.sampleRate : input.sampleRate;
  if (sampleRate !== 24000) errors.push({ field: 'sampleRate', message: 'must be 24000' });
  else value.sampleRate = sampleRate;
  const filterMarkdown = input.filterMarkdown === undefined ? DEFAULT_CONFIG.filterMarkdown : input.filterMarkdown;
  if (typeof filterMarkdown !== 'boolean') errors.push({ field: 'filterMarkdown', message: 'must be boolean' });
  else value.filterMarkdown = filterMarkdown;
  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertDeepseekConfig(input) {
  return kit.assertConfig(PROVIDER_ID, 'DeepSeek', validateDeepseekConfig, input);
}

function _rejectUnsupported(req) {
  if (req.rate !== undefined || req.pitch !== undefined || req.volume !== undefined) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'DeepSeek TTS does not support rate/pitch/volume parameters',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'parameter-unsupported'
    });
  }
  if (req.ssml === true) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'DeepSeek TTS does not support SSML',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'ssml-unsupported'
    });
  }
  if (req.timestamps && req.timestamps !== 'none') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'DeepSeek TTS does not declare timestamp support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'timestamps-unsupported'
    });
  }
  if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'DeepSeek TTS does not support style objects',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'style-unsupported'
    });
  }
  if (req.instruction !== undefined && req.instruction !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'DeepSeek TTS does not support instructions',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'instruction-unsupported'
    });
  }
  if (req.language !== undefined && req.language !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'DeepSeek TTS auto-detects language and does not accept a language parameter',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'language-unsupported'
    });
  }
}

function createDeepseekTtsProvider(options) {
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
          message: 'Unsupported DeepSeek TTS model: ' + req.modelId,
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'unsupported-model'
        });
      }
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
      }
      _rejectUnsupported(req);
      if (countBilledCharacters(req.text) > MAX_TEXT_LENGTH) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'DeepSeek TTS text exceeds ' + MAX_TEXT_LENGTH + ' billed characters',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'text-too-long'
        });
      }
      const effectiveInput = Object.assign({}, rawConfig, {
        modelId: req.modelId,
        voiceId: req.voiceId,
        format: String(req.format || 'wav').toLowerCase(),
        sampleRate: req.sampleRate === undefined ? rawConfig.sampleRate : req.sampleRate
      });
      const validated = assertDeepseekConfig(effectiveInput);
      contracts.assertCapabilityRequirements(CAPABILITIES, {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: validated.format,
        sampleRate: validated.sampleRate
      });

      const body = Buffer.from(JSON.stringify({
        text: req.text,
        voice_id: validated.voiceId,
        format: validated.format,
        filter_markdown: validated.filterMarkdown
      }), 'utf8');
      if (body.length > MAX_REQUEST_BODY_BYTES) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'DeepSeek TTS request body exceeds ' + MAX_REQUEST_BODY_BYTES + ' bytes',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'request-body-too-large'
        });
      }

      const apiKey = await kit.assertCredentials({
        providerId: PROVIDER_ID, label: 'DeepSeek', credentialStore: credentialStore,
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
              'Accept': validated.format === 'wav' ? 'audio/wav' : 'audio/pcm'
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
              message: 'DeepSeek TTS synthesis timed out', stage: 'request',
              providerId: PROVIDER_ID, providerStatus: 504
            });
          }
          if (status === 400 && /Content Exists Risk/i.test(responseBodyText(response))) {
            throw createVoiceError(VOICE_ERROR_CODES.CONTENT_POLICY, {
              message: 'DeepSeek TTS rejected the text by content review',
              stage: 'request', providerId: PROVIDER_ID,
              providerStatus: 400, providerCode: 'content-exists-risk'
            });
          }
          throw kit.errorFromResponse({
            providerId: PROVIDER_ID, label: 'DeepSeek', stage: 'request',
            response: response || {}, vendorCodeMap: VENDOR_ERROR_MAP, secret: apiKey
          });
        }
        const buffer = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || []);
        const expectedLength = declaredContentLength(response);
        if (expectedLength !== null && expectedLength !== buffer.length) {
          receivedAudio = buffer.length > 0;
          throw createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
            message: 'DeepSeek TTS response ended before the declared Content-Length',
            stage: 'request', providerId: PROVIDER_ID,
            providerStatus: response.statusCode, providerCode: 'response-truncated'
          });
        }
        receivedAudio = buffer.length > 0;
        return kit.finalizeAudioResult({
          providerId: PROVIDER_ID,
          label: 'DeepSeek',
          modelId: validated.modelId,
          voiceId: validated.voiceId,
          requestedFormat: validated.format,
          sampleRate: 24000,
          channels: 1,
          buffer: buffer,
          providerMeta: {
            contentStreaming: false,
            transport: 'http-whole-response',
            filterMarkdown: validated.filterMarkdown
          }
        });
      } catch (e) {
        if (isVoiceError(e)) {
          if (receivedAudio && e.code !== VOICE_ERROR_CODES.CANCELLED &&
              e.code !== VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED) {
            throw createVoiceError(VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED, {
              message: 'DeepSeek TTS failed after audio output started',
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
    displayName: 'DeepSeek TTS',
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
  displayName: 'DeepSeek TTS',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:deepseek.content', mode: 'managed' })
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
  ENDPOINT_URL: ENDPOINT_URL,
  MAX_TEXT_LENGTH: MAX_TEXT_LENGTH,
  MAX_REQUEST_BODY_BYTES: MAX_REQUEST_BODY_BYTES,
  SUPPORTED_REGIONS: SUPPORTED_REGIONS,
  MODEL_DEFS: MODEL_DEFS,
  MODEL_IDS: MODEL_IDS,
  DEFAULT_MODEL_ID: DEFAULT_MODEL_ID,
  SUPPORTED_FORMATS: SUPPORTED_FORMATS,
  SUPPORTED_SAMPLE_RATES: SUPPORTED_SAMPLE_RATES,
  VOICE_DEFS: VOICE_DEFS,
  VOICE_IDS: VOICE_IDS,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  CONFIG_FIELDS: CONFIG_FIELDS,
  isSecretFieldName: isSecretFieldName,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  validateDeepseekConfig: validateDeepseekConfig,
  assertDeepseekConfig: assertDeepseekConfig,
  createDeepseekTtsProvider: createDeepseekTtsProvider,
  DeepseekTtsProvider: createDeepseekTtsProvider
};
