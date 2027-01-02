'use strict';

// Rokit unified voice — Google Gemini TTS provider (ONLINE_SERVICE).
//
//  - Native Gemini JSON API (NOT the OpenAI-compatible /v1beta/openai path):
//    POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
//    with x-goog-api-key and responseModalities:["AUDIO"].
//  - Gemini 3.8 TTS treats parts[].text as a verbatim transcript; turn-level
//    style direction is passed via parts[].speechMetadata.style (REST camelCase)
//    instead of being prepended to the spoken text.
//  - Unary generateContent defaults to a complete WAV file (audio/wav); headerless
//    PCM is requested explicitly with generationConfig.responseFormat.audio.mimeType
//    "AUDIO_L16" and then wrapped into WAV before leaving this provider.
//  - API keys live only in credentials.js under provider id 'google-gemini'.
//  - Voice replication (/v1beta/voices, consent audio) is NOT implemented in
//    this round; capabilities declare voiceClone=false and the UI hides it.

const contracts = require('../contracts');
const voiceErrors = require('../errors');
const runtime = require('../runtime');
const kit = require('./online-provider-kit');

const {
  VOICE_ERROR_CODES,
  createVoiceError,
  isVoiceError,
  classifyThrownError,
  mapProviderError
} = voiceErrors;

const PROVIDER_ID = 'google-gemini';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 60000;
const API_VERSION = 'v1beta';
const BASE_URL = 'https://generativelanguage.googleapis.com';
const ISSUER = 'google-ai-studio';
const API_PRODUCT = 'gemini-tts-generate-content';
const AUTH_SCHEME = 'x-goog-api-key';
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'gemini-tts-generate-content-v1',
  protocol: 'https',
  transport: 'http',
  method: 'POST',
  hostByRegion: Object.freeze({ global: 'generativelanguage.googleapis.com' }),
  path: '/v1beta/models/{model}:generateContent',
  regionScoped: true,
  workspaceScoped: false,
  confirmed: true
});
const MAX_RESPONSE_BYTES = 40 * 1024 * 1024;
const MAX_INSTRUCTION_LENGTH = 1000;
const PCM_AUDIO_MIME_TYPE = 'AUDIO_L16';
const WAV_AUDIO_MIME_TYPE = 'AUDIO_WAV';
const GEMINI_BLOCK_FINISH_REASONS = Object.freeze([
  'SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY'
]);

const SUPPORTED_REGIONS = Object.freeze(['global']);
const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: 'gemini-3.8-flash-tts', displayName: 'Gemini 3.8 Flash TTS', lifecycle: 'current' }),
  Object.freeze({ modelId: 'gemini-3.8-flash-lite-tts', displayName: 'Gemini 3.8 Flash Lite TTS', lifecycle: 'current' })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));
const DEFAULT_MODEL_ID = 'gemini-3.8-flash-tts';

const SUPPORTED_FORMATS = Object.freeze(['wav', 'pcm']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([24000]);

// Gemini official prebuilt TTS voices (30). Evidence grade A/B (official docs);
// no real API call was made in this task.
const VOICE_NAMES = Object.freeze([
  'Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede',
  'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba',
  'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar',
  'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi',
  'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat'
]);
const VOICE_DEFS = Object.freeze(VOICE_NAMES.map(function (name) {
  return Object.freeze({ voiceId: name, displayName: name + '（Gemini 预置音色）', language: 'multi' });
}));
const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));

const DEFAULT_CONFIG = Object.freeze({
  region: 'global',
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: 'Kore',
  format: 'wav',
  sampleRate: 24000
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
  rateControl: false,
  pitchControl: false,
  voiceClone: false,
  voiceDesign: false,
  multiSpeaker: false,
  asyncJobs: false,
  cancel: true,
  languageHints: false,
  voiceExpiry: false
});

const VENDOR_ERROR_MAP = Object.freeze({
  UNAUTHENTICATED: VOICE_ERROR_CODES.AUTH_FAILED,
  PERMISSION_DENIED: VOICE_ERROR_CODES.AUTH_FAILED,
  INVALID_ARGUMENT: VOICE_ERROR_CODES.INVALID_REQUEST,
  FAILED_PRECONDITION: VOICE_ERROR_CODES.BILLING_REQUIRED,
  RESOURCE_EXHAUSTED: VOICE_ERROR_CODES.RATE_LIMITED,
  DEADLINE_EXCEEDED: VOICE_ERROR_CODES.TIMEOUT,
  INTERNAL: VOICE_ERROR_CODES.SERVER_ERROR,
  UNAVAILABLE: VOICE_ERROR_CODES.SERVER_ERROR,
  NOT_FOUND: VOICE_ERROR_CODES.INVALID_REQUEST
});

const CONFIG_FIELDS = Object.freeze([
  'region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'instruction'
]);

function isSecretFieldName(field) {
  return kit.isSecretFieldName(field);
}

function getCredentialBindingMismatch(binding, config) {
  return kit.getCredentialBindingMismatch(binding, config);
}

function buildEndpoint(modelId) {
  return BASE_URL + '/' + API_VERSION + '/models/' + encodeURIComponent(modelId) + ':generateContent';
}

function responseBodyText(response) {
  try {
    if (!response || !response.body) return '';
    const buf = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || []);
    return buf.toString('utf8', 0, Math.min(buf.length, 64 * 1024));
  } catch (_e) {
    return '';
  }
}

function isGeminiApiKeyError(message) {
  return typeof message === 'string' &&
    /API_KEY_INVALID|API key not valid|API key expired|invalid API key/i.test(message);
}

function validateGeminiConfig(input) {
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
  if (SUPPORTED_REGIONS.indexOf(region) < 0) {
    errors.push({ field: 'region', message: 'must be one of ' + SUPPORTED_REGIONS.join(', ') });
  } else value.region = region;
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
  const sampleRate = input.sampleRate === undefined ? DEFAULT_CONFIG.sampleRate : input.sampleRate;
  if (sampleRate !== 24000) {
    errors.push({ field: 'sampleRate', message: 'must be 24000' });
  } else value.sampleRate = sampleRate;
  if (input.instruction !== undefined) {
    if (typeof input.instruction !== 'string') errors.push({ field: 'instruction', message: 'must be a string' });
    else if (input.instruction.length > MAX_INSTRUCTION_LENGTH) {
      errors.push({ field: 'instruction', message: 'must be at most ' + MAX_INSTRUCTION_LENGTH + ' characters' });
    } else if (input.instruction.trim()) value.instruction = input.instruction;
  }
  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertGeminiConfig(input) {
  return kit.assertConfig(PROVIDER_ID, 'Gemini', validateGeminiConfig, input);
}

function _rejectUnsupported(req) {
  if (req.rate !== undefined || req.pitch !== undefined || req.volume !== undefined) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Gemini TTS does not support rate/pitch/volume parameters',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'parameter-unsupported'
    });
  }
  if (req.ssml === true) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Gemini TTS does not declare SSML support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'ssml-unsupported'
    });
  }
  if (req.timestamps && req.timestamps !== 'none') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Gemini TTS does not declare timestamp support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'timestamps-unsupported'
    });
  }
  if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Gemini TTS does not support style objects',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'style-unsupported'
    });
  }
  if (req.language !== undefined && req.language !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'Gemini TTS does not accept a language parameter',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'language-unsupported'
    });
  }
}

function createGeminiTtsProvider(options) {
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
          message: 'Unsupported Gemini TTS model: ' + req.modelId,
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'unsupported-model'
        });
      }
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
      }
      _rejectUnsupported(req);
      const effectiveInput = Object.assign({}, rawConfig, {
        modelId: req.modelId,
        voiceId: req.voiceId,
        format: String(req.format || 'wav').toLowerCase(),
        sampleRate: req.sampleRate === undefined ? rawConfig.sampleRate : req.sampleRate
      });
      if (req.instruction !== undefined && req.instruction.trim()) effectiveInput.instruction = req.instruction;
      const validated = assertGeminiConfig(effectiveInput);
      contracts.assertCapabilityRequirements(CAPABILITIES, {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: validated.format,
        sampleRate: validated.sampleRate
      });

      const apiKey = await kit.assertCredentials({
        providerId: PROVIDER_ID, label: 'Gemini', credentialStore: credentialStore,
        binding: binding, config: validated
      });

      const stylePrompt = validated.instruction ? validated.instruction.trim() : '';
      const part = { text: req.text };
      if (stylePrompt) part.speechMetadata = { style: stylePrompt };
      const generationConfig = {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            // Migration guide: voiceConfig.voice is the 3.8 canonical field;
            // prebuiltVoiceConfig.voiceName remains supported for prebuilt voices.
            prebuiltVoiceConfig: { voiceName: validated.voiceId }
          }
        }
      };
      if (validated.format === 'pcm') {
        generationConfig.responseFormat = { audio: { mimeType: PCM_AUDIO_MIME_TYPE } };
      }
      const bodyObj = {
        contents: [{ role: 'user', parts: [part] }],
        generationConfig: generationConfig
      };
      const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
      const timeoutMs = c.timeoutMs > 0 ? c.timeoutMs : defaultTimeoutMs;

      try {
        const response = await runtime.withTimeoutAndSignal(function () {
          return httpClient.request({
            method: 'POST',
            url: buildEndpoint(validated.modelId),
            headers: {
              'x-goog-api-key': apiKey,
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
          if (isGeminiApiKeyError(responseBodyText(response))) {
            throw createVoiceError(VOICE_ERROR_CODES.AUTH_FAILED, {
              message: 'Gemini API key was rejected',
              stage: 'request', providerId: PROVIDER_ID,
              providerStatus: response && typeof response.statusCode === 'number' ? response.statusCode : null,
              providerCode: 'api-key-invalid'
            });
          }
          throw kit.errorFromResponse({
            providerId: PROVIDER_ID, label: 'Gemini', stage: 'request',
            response: response || {}, vendorCodeMap: VENDOR_ERROR_MAP, secret: apiKey
          });
        }
        const parsed = kit.parseJsonResponse(response, PROVIDER_ID, 'Gemini', 'response');
        if (parsed.error && !parsed.candidates) {
          const pcode = parsed.error.status ? String(parsed.error.status) : null;
          const errMessage = typeof parsed.error.message === 'string' ? parsed.error.message.slice(0, 500) : undefined;
          if (isGeminiApiKeyError(errMessage)) {
            throw createVoiceError(VOICE_ERROR_CODES.AUTH_FAILED, {
              message: 'Gemini API key was rejected',
              stage: 'response', providerId: PROVIDER_ID,
              providerCode: pcode || 'api-key-invalid'
            });
          }
          const mapped = mapProviderError({
            providerCode: pcode,
            vendorCodeMap: VENDOR_ERROR_MAP,
            providerId: PROVIDER_ID,
            stage: 'response',
            message: errMessage
          });
          throw mapped;
        }
        const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
        const blockReason = parsed.promptFeedback && typeof parsed.promptFeedback.blockReason === 'string'
          ? parsed.promptFeedback.blockReason.toUpperCase() : null;
        const finishReason = candidates[0] && typeof candidates[0].finishReason === 'string'
          ? candidates[0].finishReason.toUpperCase() : null;
        if ((blockReason && blockReason !== 'BLOCKED_REASON_UNSPECIFIED' && blockReason !== 'BLOCKED_REASON_UNKNOWN') ||
            (finishReason && GEMINI_BLOCK_FINISH_REASONS.indexOf(finishReason) >= 0)) {
          throw createVoiceError(VOICE_ERROR_CODES.CONTENT_POLICY, {
            message: 'Gemini TTS request was blocked by content policy' +
              (blockReason ? ' (' + blockReason + ')' : (finishReason ? ' (' + finishReason + ')' : '')),
            stage: 'response', providerId: PROVIDER_ID,
            providerCode: blockReason || finishReason
          });
        }
        const parts = candidates[0] && candidates[0].content && Array.isArray(candidates[0].content.parts)
          ? candidates[0].content.parts : [];
        const audioParts = [];
        let responseMime = null;
        for (const part of parts) {
          const inline = part && (part.inlineData || part.inline_data);
          if (inline && typeof inline.data === 'string' && inline.data.trim()) {
            audioParts.push(kit.decodeBase64Strict(inline.data, PROVIDER_ID, 'Gemini', null));
            if (!responseMime && typeof inline.mimeType === 'string') responseMime = inline.mimeType;
          }
        }
        if (audioParts.length === 0) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Gemini API response is missing audio data',
            stage: 'response', providerId: PROVIDER_ID, providerCode: 'missing-audio-data'
          });
        }
        const buffer = Buffer.concat(audioParts);
        if (validated.format === 'pcm' && buffer.length >= 12 &&
            buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
            buffer.subarray(8, 12).toString('ascii') === 'WAVE') {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Gemini returned WAV audio for a PCM request',
            stage: 'response', providerId: PROVIDER_ID, providerCode: 'audio-format-mismatch'
          });
        }
        const requestId = typeof parsed.responseId === 'string' && parsed.responseId.trim()
          ? parsed.responseId.trim().slice(0, 128) : null;
        const usageRaw = parsed.usageMetadata || {};
        const usage = {
          inputTokens: usageRaw.promptTokenCount,
          outputTokens: usageRaw.candidatesTokenCount,
          totalTokens: usageRaw.totalTokenCount
        };
        return kit.finalizeAudioResult({
          providerId: PROVIDER_ID,
          label: 'Gemini',
          modelId: validated.modelId,
          voiceId: validated.voiceId,
          requestedFormat: validated.format,
          sampleRate: validated.sampleRate,
          channels: 1,
          buffer: buffer,
          usage: usage,
          requestId: requestId,
          providerMeta: {
            apiVersion: API_VERSION,
            responseMimeType: responseMime || null,
            responseFormat: validated.format === 'pcm' ? PCM_AUDIO_MIME_TYPE : WAV_AUDIO_MIME_TYPE,
            styleApplied: stylePrompt ? true : undefined,
            voiceName: validated.voiceId,
            synthIdWatermark: true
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
    displayName: 'Google Gemini TTS',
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
  displayName: 'Google Gemini TTS',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:google-gemini.content', mode: 'managed' })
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
  API_VERSION: API_VERSION,
  BASE_URL: BASE_URL,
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
  buildEndpoint: buildEndpoint,
  validateGeminiConfig: validateGeminiConfig,
  assertGeminiConfig: assertGeminiConfig,
  createGeminiTtsProvider: createGeminiTtsProvider,
  GeminiTtsProvider: createGeminiTtsProvider
};
