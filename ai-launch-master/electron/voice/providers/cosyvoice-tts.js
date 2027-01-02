'use strict';

// Rokit unified voice — Aliyun Model Studio CosyVoice provider (ONLINE_SERVICE).
//
//  - Shares the DashScope SpeechSynthesizer endpoint/protocol with Qwen TTS but
//    is a completely separate model family + provider + credential namespace
//    ('aliyun-cosyvoice'); Qwen credentials/config are never reused.
//  - Models: cosyvoice-v3-plus / cosyvoice-v3-flash / cosyvoice-v2.
//    cosyvoice-v3.5-* has NO system voices and cloning is not implemented in
//    this round, so v3.5 is intentionally not exposed as selectable.
//  - Voice cloning/design is declared unsupported (voiceClone=false).
//  - Temporary audio URLs returned by the API are downloaded immediately via
//    httpClient.downloadAudio (SSRF protection, no Authorization header) and
//    never exposed or persisted.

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

const PROVIDER_ID = 'aliyun-cosyvoice';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 60000;
const ENDPOINT_PATH = '/api/v1/services/audio/tts/SpeechSynthesizer';
const ISSUER = 'aliyun-bailian';
const API_PRODUCT = 'bailian-cosyvoice-tts';
const AUTH_SCHEME = 'bearer';
const WORKSPACE_REQUIRED = true;
const VOICE_MANAGEMENT_SUPPORTED = false;
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'aliyun-bailian-cosyvoice-tts-maas-v1',
  protocol: 'https',
  method: 'POST',
  hostTemplate: '{workspaceId}.{region}.maas.aliyuncs.com',
  path: ENDPOINT_PATH,
  regionScoped: true,
  workspaceScoped: true,
  confirmed: true
});

// Official Aliyun Model Studio docs (2026-12): CosyVoice models are available
// in China (Beijing) and Singapore; Germany (Frankfurt) only documents
// qwen-audio-3.1-tts-flash, so eu-central-1 is not a CosyVoice region.
const SUPPORTED_REGIONS = Object.freeze(['cn-beijing', 'ap-southeast-1']);
const MODEL_V3_PLUS = 'cosyvoice-v3-plus';
const MODEL_V3_FLASH = 'cosyvoice-v3-flash';
const MODEL_V2 = 'cosyvoice-v2';
const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: MODEL_V3_PLUS, displayName: 'CosyVoice v3 Plus', lifecycle: 'current' }),
  Object.freeze({ modelId: MODEL_V3_FLASH, displayName: 'CosyVoice v3 Flash', lifecycle: 'current' }),
  Object.freeze({ modelId: MODEL_V2, displayName: 'CosyVoice v2', lifecycle: 'legacy' })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));
const DEFAULT_MODEL_ID = MODEL_V3_FLASH;

// Region -> allowed models (official docs): v3-plus / v3-flash support Beijing
// and Singapore; v2 is Beijing-only.
const REGION_MODELS = Object.freeze({
  'cn-beijing': Object.freeze([MODEL_V3_PLUS, MODEL_V3_FLASH, MODEL_V2]),
  'ap-southeast-1': Object.freeze([MODEL_V3_PLUS, MODEL_V3_FLASH])
});

const SUPPORTED_FORMATS = Object.freeze(['mp3', 'wav', 'opus']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([8000, 12000, 16000, 22050, 24000, 44100, 48000]);
const OPUS_EXCLUDED_SAMPLE_RATES = Object.freeze([22050, 44100]);

const V3_BOTH_MODELS = Object.freeze([MODEL_V3_PLUS, MODEL_V3_FLASH]);
const V3_FLASH_ONLY = Object.freeze([MODEL_V3_FLASH]);
const V2_MODELS = Object.freeze([MODEL_V2]);
const REGIONS_BJ_SG = Object.freeze(['cn-beijing', 'ap-southeast-1']);
const REGIONS_BJ = Object.freeze(['cn-beijing']);

// Curated system voices verified against the official CosyVoice voice list:
// - cosyvoice-v3-plus system voices: longanyang, longanhuan (Beijing + Singapore)
// - cosyvoice-v3-flash system voices: longanyang, longanhuan, longhuhu_v3,
//   longjielidou_v3, longniuniu_v3, longlaotie_v3 (regions per official list)
// - cosyvoice-v2 system voices are Beijing-only.
const VOICE_DEFS = Object.freeze([
  Object.freeze({ voiceId: 'longanyang', displayName: 'longanyang（v3 系统音色）', language: 'zh-CN', modelIds: V3_BOTH_MODELS, regions: REGIONS_BJ_SG }),
  Object.freeze({ voiceId: 'longanhuan', displayName: 'longanhuan（v3 系统音色）', language: 'zh-CN', modelIds: V3_BOTH_MODELS, regions: REGIONS_BJ_SG }),
  Object.freeze({ voiceId: 'longhuhu_v3', displayName: 'longhuhu_v3（v3-flash 系统音色）', language: 'zh-CN', modelIds: V3_FLASH_ONLY, regions: REGIONS_BJ_SG }),
  Object.freeze({ voiceId: 'longjielidou_v3', displayName: 'longjielidou_v3（v3-flash 系统音色）', language: 'zh-CN', modelIds: V3_FLASH_ONLY, regions: REGIONS_BJ_SG }),
  Object.freeze({ voiceId: 'longniuniu_v3', displayName: 'longniuniu_v3（v3-flash 系统音色）', language: 'zh-CN', modelIds: V3_FLASH_ONLY, regions: REGIONS_BJ_SG }),
  Object.freeze({ voiceId: 'longlaotie_v3', displayName: 'longlaotie_v3（v3-flash 系统音色）', language: 'zh-CN', modelIds: V3_FLASH_ONLY, regions: REGIONS_BJ }),
  Object.freeze({ voiceId: 'longxiaochun_v2', displayName: 'longxiaochun_v2（v2 系统音色）', language: 'zh-CN', modelIds: V2_MODELS, regions: REGIONS_BJ }),
  Object.freeze({ voiceId: 'longxiaoxia_v2', displayName: 'longxiaoxia_v2（v2 系统音色）', language: 'zh-CN', modelIds: V2_MODELS, regions: REGIONS_BJ }),
  Object.freeze({ voiceId: 'longxiaocheng_v2', displayName: 'longxiaocheng_v2（v2 系统音色）', language: 'zh-CN', modelIds: V2_MODELS, regions: REGIONS_BJ }),
  Object.freeze({ voiceId: 'longyichen', displayName: 'longyichen（v2 系统音色）', language: 'zh-CN', modelIds: V2_MODELS, regions: REGIONS_BJ }),
  Object.freeze({ voiceId: 'longyumi_v2', displayName: 'longyumi_v2（v2 系统音色）', language: 'zh-CN', modelIds: V2_MODELS, regions: REGIONS_BJ })
]);
const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));
const VOICE_MODELS = Object.freeze(VOICE_DEFS.reduce(function (acc, v) {
  acc[v.voiceId] = v.modelIds.slice();
  return acc;
}, {}));
const VOICE_REGIONS = Object.freeze(VOICE_DEFS.reduce(function (acc, v) {
  acc[v.voiceId] = v.regions.slice();
  return acc;
}, {}));

const DEFAULT_CONFIG = Object.freeze({
  region: 'cn-beijing',
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: 'longanyang',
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
  markdownFilter: false,
  rateControl: true,
  pitchControl: true,
  voiceClone: false,
  voiceDesign: false,
  multiSpeaker: false,
  asyncJobs: false,
  cancel: true,
  languageHints: false,
  voiceExpiry: false
});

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
  'rate', 'pitch', 'volume', 'instruction', 'enableSsml'
]);

function isSecretFieldName(field) {
  return kit.isSecretFieldName(field);
}

// Official instruction limit (CosyVoice HTTP API): at most 100 characters,
// where Han characters count as 2 and all other characters count as 1.
const HAN_CHAR_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const MAX_INSTRUCTION_WEIGHTED_LENGTH = 100;
function weightedInstructionLength(text) {
  let total = 0;
  for (const ch of String(text)) total += HAN_CHAR_RE.test(ch) ? 2 : 1;
  return total;
}

function buildEndpoint(input) {
  const i = input || {};
  const region = i.region;
  const workspaceId = i.workspaceId;
  if (typeof region !== 'string' || SUPPORTED_REGIONS.indexOf(region) < 0) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Unsupported CosyVoice region', stage: 'validate',
      providerId: PROVIDER_ID, providerCode: 'invalid-region'
    });
  }
  if (typeof workspaceId !== 'string' || !WORKSPACE_RE.test(workspaceId)) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid CosyVoice Workspace ID', stage: 'validate',
      providerId: PROVIDER_ID, providerCode: 'invalid-workspace-id'
    });
  }
  return 'https://' + workspaceId + '.' + region + '.maas.aliyuncs.com' + ENDPOINT_PATH;
}

function isVoiceAllowedForModel(modelId, voiceId) {
  if (typeof voiceId !== 'string' || !VOICE_MODELS[voiceId]) return false;
  return VOICE_MODELS[voiceId].indexOf(modelId) >= 0;
}

function getVoiceRegions(voiceId) {
  if (typeof voiceId !== 'string' || VOICE_IDS.indexOf(voiceId) < 0) return [];
  return VOICE_REGIONS[voiceId].slice();
}

function isVoiceAllowedForRegion(region, voiceId) {
  if (typeof region !== 'string' || SUPPORTED_REGIONS.indexOf(region) < 0) return false;
  if (typeof voiceId !== 'string' || VOICE_IDS.indexOf(voiceId) < 0) return false;
  return VOICE_REGIONS[voiceId].indexOf(region) >= 0;
}

function getCredentialBindingMismatch(binding, config) {
  return kit.getCredentialBindingMismatch(binding, config);
}

function validateCosyvoiceConfig(input) {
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
  if (typeof region !== 'string' || SUPPORTED_REGIONS.indexOf(region) < 0) {
    errors.push({ field: 'region', message: 'must be one of ' + SUPPORTED_REGIONS.join(', ') });
  } else value.region = region;
  if (typeof input.workspaceId !== 'string' || input.workspaceId.trim() === '') {
    errors.push({ field: 'workspaceId', message: 'Workspace ID is required' });
  } else if (!WORKSPACE_RE.test(input.workspaceId.trim())) {
    errors.push({ field: 'workspaceId', message: 'must be a valid Workspace ID' });
  } else value.workspaceId = input.workspaceId.trim();
  const modelId = input.modelId === undefined ? DEFAULT_MODEL_ID : input.modelId;
  if (typeof modelId !== 'string' || MODEL_IDS.indexOf(modelId) < 0) {
    errors.push({ field: 'modelId', message: 'unsupported model' });
  } else if (value.region && REGION_MODELS[value.region] && REGION_MODELS[value.region].indexOf(modelId) < 0) {
    errors.push({ field: 'modelId', message: 'model is not available in region ' + value.region });
  } else value.modelId = modelId;
  const voiceId = input.voiceId === undefined ? DEFAULT_CONFIG.voiceId : input.voiceId;
  if (typeof voiceId !== 'string' || !VOICE_ID_RE.test(voiceId)) {
    errors.push({ field: 'voiceId', message: 'must be a safe voice identifier' });
  } else if (VOICE_IDS.indexOf(voiceId) < 0) {
    errors.push({ field: 'voiceId', message: 'voice is not registered' });
  } else if (value.modelId && !isVoiceAllowedForModel(value.modelId, voiceId)) {
    errors.push({ field: 'voiceId', message: 'voice does not belong to model ' + value.modelId });
  } else if (value.region && !isVoiceAllowedForRegion(value.region, voiceId)) {
    errors.push({ field: 'voiceId', message: 'voice is not available in region ' + value.region });
  } else value.voiceId = voiceId;
  const format = input.format === undefined ? DEFAULT_CONFIG.format : String(input.format).toLowerCase();
  if (SUPPORTED_FORMATS.indexOf(format) < 0) {
    errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') });
  } else value.format = format;
  const sampleRate = input.sampleRate === undefined ? DEFAULT_CONFIG.sampleRate : input.sampleRate;
  if (!Number.isInteger(sampleRate) || SUPPORTED_SAMPLE_RATES.indexOf(sampleRate) < 0) {
    errors.push({ field: 'sampleRate', message: 'unsupported sample rate' });
  } else if (format === 'opus' && OPUS_EXCLUDED_SAMPLE_RATES.indexOf(sampleRate) >= 0) {
    errors.push({ field: 'sampleRate', message: 'sample rate ' + sampleRate + ' is not supported for opus' });
  } else value.sampleRate = sampleRate;
  const rate = input.rate === undefined ? DEFAULT_CONFIG.rate : input.rate;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0.5 || rate > 2.0) {
    errors.push({ field: 'rate', message: 'must be between 0.5 and 2.0' });
  } else value.rate = rate;
  const pitch = input.pitch === undefined ? DEFAULT_CONFIG.pitch : input.pitch;
  if (typeof pitch !== 'number' || !Number.isFinite(pitch) || pitch < 0.5 || pitch > 2.0) {
    errors.push({ field: 'pitch', message: 'must be between 0.5 and 2.0' });
  } else value.pitch = pitch;
  const volume = input.volume === undefined ? DEFAULT_CONFIG.volume : input.volume;
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 100) {
    errors.push({ field: 'volume', message: 'must be between 0 and 100' });
  } else value.volume = volume;
  if (input.instruction !== undefined) {
    if (typeof input.instruction !== 'string') errors.push({ field: 'instruction', message: 'must be a string' });
    else if (weightedInstructionLength(input.instruction) > MAX_INSTRUCTION_WEIGHTED_LENGTH) {
      errors.push({ field: 'instruction', message: 'must be at most 100 characters (Han characters count as 2)' });
    } else if (input.instruction.trim()) value.instruction = input.instruction;
  }
  if (input.enableSsml !== undefined) {
    if (typeof input.enableSsml !== 'boolean') errors.push({ field: 'enableSsml', message: 'must be boolean' });
    else value.enableSsml = input.enableSsml;
  }
  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertCosyvoiceConfig(input) {
  return kit.assertConfig(PROVIDER_ID, 'CosyVoice', validateCosyvoiceConfig, input);
}

function _rejectUnsupported(req) {
  if (req.timestamps && req.timestamps !== 'none') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'CosyVoice provider does not declare timestamp support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'timestamps-unsupported'
    });
  }
  if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'CosyVoice provider does not support style objects',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'style-unsupported'
    });
  }
  if (req.language !== undefined && req.language !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'CosyVoice provider does not declare language hint support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'language-unsupported'
    });
  }
}

function _parseProviderErrorFromResponse(response) {
  let providerCode = null;
  let requestId = null;
  try {
    const body = response && response.body;
    if (Buffer.isBuffer(body) && body.length > 0 && body.length <= 64 * 1024) {
      const parsed = JSON.parse(body.toString('utf8'));
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.code === 'string' && parsed.code.trim()) providerCode = parsed.code.trim().slice(0, 128);
        if (typeof parsed.request_id === 'string' && parsed.request_id.trim()) requestId = parsed.request_id.trim().slice(0, 128);
      }
    }
  } catch (_e) { /* ignore */ }
  return { providerCode: providerCode, requestId: requestId };
}

function createCosyvoiceTtsProvider(options) {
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
          message: 'Unsupported CosyVoice model: ' + req.modelId,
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
        format: String(req.format || 'mp3').toLowerCase(),
        sampleRate: req.sampleRate === undefined ? rawConfig.sampleRate : req.sampleRate
      });
      if (req.rate !== undefined) effectiveInput.rate = req.rate;
      if (req.pitch !== undefined) effectiveInput.pitch = req.pitch;
      if (req.volume !== undefined) effectiveInput.volume = req.volume;
      if (req.instruction !== undefined && req.instruction.trim()) effectiveInput.instruction = req.instruction;
      if (req.ssml === true) effectiveInput.enableSsml = true;
      if (!isVoiceAllowedForModel(req.modelId, req.voiceId)) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Voice is not registered for model ' + req.modelId,
          stage: 'validate', providerId: PROVIDER_ID,
          providerCode: VOICE_IDS.indexOf(req.voiceId) < 0 ? 'voice-not-registered' : 'voice-model-mismatch'
        });
      }
      const validated = assertCosyvoiceConfig(effectiveInput);
      contracts.assertCapabilityRequirements(CAPABILITIES, {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: validated.format,
        sampleRate: validated.sampleRate,
        rateControl: req.rate !== undefined,
        pitchControl: req.pitch !== undefined,
        ssml: validated.enableSsml === true
      });

      const apiKey = await kit.assertCredentials({
        providerId: PROVIDER_ID, label: 'CosyVoice', credentialStore: credentialStore,
        binding: binding, config: validated
      });

      const endpoint = buildEndpoint(validated);
      const input = {
        text: req.text,
        voice: validated.voiceId,
        format: validated.format,
        sample_rate: validated.sampleRate,
        volume: validated.volume,
        rate: validated.rate,
        pitch: validated.pitch
      };
      if (validated.enableSsml !== undefined) input.enable_ssml = validated.enableSsml;
      if (validated.instruction !== undefined) input.instruction = validated.instruction;
      const body = Buffer.from(JSON.stringify({ model: validated.modelId, input: input }), 'utf8');
      const timeoutMs = c.timeoutMs > 0 ? c.timeoutMs : defaultTimeoutMs;
      const deadline = Date.now() + timeoutMs;

      try {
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
            maxResponseBytes: 2 * 1024 * 1024,
            blockPrivateAddresses: true,
            stage: 'request',
            providerId: PROVIDER_ID
          });
        }, { timeoutMs: timeoutMs, signal: signal, stage: 'request', providerId: PROVIDER_ID });

        if (!response || typeof response.statusCode !== 'number' ||
            response.statusCode < 200 || response.statusCode >= 300) {
          throw kit.errorFromResponse({
            providerId: PROVIDER_ID, label: 'CosyVoice', stage: 'request',
            response: response || {}, vendorCodeMap: VENDOR_ERROR_MAP, secret: apiKey
          });
        }
        const parsed = kit.parseJsonResponse(response, PROVIDER_ID, 'CosyVoice', 'response');
        const requestId = typeof parsed.request_id === 'string' && parsed.request_id.trim()
          ? parsed.request_id.trim().slice(0, 128) : null;
        const output = parsed.output;
        if (!output || typeof output !== 'object') {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'CosyVoice API response is missing output', stage: 'response',
            providerId: PROVIDER_ID, providerCode: 'invalid-response', requestId: requestId
          });
        }
        if (output.finish_reason !== 'stop') {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'CosyVoice synthesis did not finish normally', stage: 'response',
            providerId: PROVIDER_ID, providerCode: 'finish-reason-not-stop', requestId: requestId
          });
        }
        const audioOutput = output.audio;
        const audioUrl = audioOutput && typeof audioOutput.url === 'string' ? audioOutput.url.trim() : '';
        if (!audioUrl) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'CosyVoice API response is missing audio URL', stage: 'response',
            providerId: PROVIDER_ID, providerCode: 'missing-audio-url', requestId: requestId
          });
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
            message: 'CosyVoice synthesis timed out', stage: 'download',
            providerId: PROVIDER_ID, requestId: requestId
          });
        }
        const download = await runtime.withTimeoutAndSignal(function () {
          return httpClient.downloadAudio(audioUrl, {
            providerId: PROVIDER_ID, stage: 'download',
            timeoutMs: remaining, signal: signal, retries: 0
          });
        }, { timeoutMs: remaining, signal: signal, stage: 'download', providerId: PROVIDER_ID });

        if (!download || download.ok !== true || !Buffer.isBuffer(download.buffer) || download.buffer.length === 0) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Downloaded CosyVoice audio is empty', stage: 'download',
            providerId: PROVIDER_ID, providerCode: 'invalid-audio-result', requestId: requestId
          });
        }
        if (download.format !== validated.format) {
          throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'Downloaded audio format does not match the requested format', stage: 'download',
            providerId: PROVIDER_ID, providerCode: 'audio-format-mismatch', requestId: requestId
          });
        }
        return kit.finalizeAudioResult({
          providerId: PROVIDER_ID,
          label: 'CosyVoice',
          modelId: validated.modelId,
          voiceId: validated.voiceId,
          requestedFormat: validated.format,
          sampleRate: validated.sampleRate,
          channels: 1,
          buffer: download.buffer,
          durationMs: typeof download.durationMs === 'number' && download.durationMs > 0 ? download.durationMs : undefined,
          usage: kit.normalizeUsage(parsed.usage),
          requestId: requestId,
          providerMeta: {
            cosyvoiceRequestId: requestId,
            cosyvoiceAudioId: audioOutput && typeof audioOutput.id === 'string' ? audioOutput.id.slice(0, 128) : null,
            finishReason: output.finish_reason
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
    displayName: '阿里云百炼 CosyVoice',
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
  displayName: '阿里云百炼 CosyVoice',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:aliyun-cosyvoice.content', mode: 'managed' })
  ]),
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
  WORKSPACE_REQUIRED: WORKSPACE_REQUIRED,
  VOICE_MANAGEMENT_SUPPORTED: VOICE_MANAGEMENT_SUPPORTED,
  ENDPOINT_PROFILE: ENDPOINT_PROFILE,
  SUPPORTED_REGIONS: SUPPORTED_REGIONS,
  REGION_MODELS: REGION_MODELS,
  MODEL_DEFS: MODEL_DEFS,
  MODEL_IDS: MODEL_IDS,
  DEFAULT_MODEL_ID: DEFAULT_MODEL_ID,
  SUPPORTED_FORMATS: SUPPORTED_FORMATS,
  SUPPORTED_SAMPLE_RATES: SUPPORTED_SAMPLE_RATES,
  OPUS_EXCLUDED_SAMPLE_RATES: OPUS_EXCLUDED_SAMPLE_RATES,
  VOICE_DEFS: VOICE_DEFS,
  VOICE_IDS: VOICE_IDS,
  VOICE_MODELS: VOICE_MODELS,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  CONFIG_FIELDS: CONFIG_FIELDS,
  isSecretFieldName: isSecretFieldName,
  buildEndpoint: buildEndpoint,
  isVoiceAllowedForModel: isVoiceAllowedForModel,
  isVoiceAllowedForRegion: isVoiceAllowedForRegion,
  getVoiceRegions: getVoiceRegions,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  validateCosyvoiceConfig: validateCosyvoiceConfig,
  assertCosyvoiceConfig: assertCosyvoiceConfig,
  createCosyvoiceTtsProvider: createCosyvoiceTtsProvider,
  CosyvoiceTtsProvider: createCosyvoiceTtsProvider
};
