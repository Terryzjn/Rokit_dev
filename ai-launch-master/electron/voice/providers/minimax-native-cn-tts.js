'use strict';

// Rokit unified voice — MiniMax China Speech T2A v2 HTTP provider (ONLINE_SERVICE).
//
//  - Strictly isolated China issuer/auth domain ('minimax-cn') and apiProduct
//    ('minimax-t2a-v2-cn') from the Global 'minimax-native' provider. Hosts:
//    api.minimax.cn (cn, default) and api-bj.minimaxi.com (cn-north alternate).
//  - T2A v2 HTTP whole-response: POST /v1/t2a_v2 with Authorization: Bearer.
//  - Current official docs do not require GroupId. Only an explicitly declared
//    legacy workspaceId is appended as ?GroupId=<workspaceId> on HTTP (never on
//    WebSocket, which is a separate provider).
//  - Online speech synthesis only. CN voice clone/design/management are modeled
//    separately in the capability catalog as not_implemented and are rejected
//    here (voiceClone=false).
//  - API keys live only in credentials.js under provider id 'minimax-native-cn'.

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

const PROVIDER_ID = 'minimax-native-cn';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 120000;
const MAX_TEXT_LENGTH = 10000;
const MAX_RESPONSE_BYTES = 52 * 1024 * 1024;

const ISSUER = 'minimax-cn';
const API_PRODUCT = 'minimax-t2a-v2-cn';
const AUTH_SCHEME = 'bearer';
const GROUP_ID_REQUIRED = false;
const GROUP_ID_SCOPE_FIELD = 'workspaceId';
const GROUP_ID_APPLIES_TO = Object.freeze(['http']);
const VOICE_MANAGEMENT_SUPPORTED = false;

const HOSTS = Object.freeze({
  'cn': 'api.minimax.cn',
  'cn-north': 'api-bj.minimaxi.com'
});
const SUPPORTED_REGIONS = Object.freeze(['cn', 'cn-north']);
const T2A_PATH = '/v1/t2a_v2';
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'minimax-cn-t2a-v2-http-v1',
  protocol: 'https',
  transport: 'http',
  method: 'POST',
  hostByRegion: Object.freeze({ 'cn': 'api.minimax.cn', 'cn-north': 'api-bj.minimaxi.com' }),
  path: T2A_PATH,
  regionScoped: true,
  workspaceScoped: false,
  groupIdRequired: false,
  confirmed: true
});

const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: 'speech-2.8-hd', displayName: 'MiniMax Speech 2.8 HD', lifecycle: 'current' }),
  Object.freeze({ modelId: 'speech-2.8-turbo', displayName: 'MiniMax Speech 2.8 Turbo', lifecycle: 'current' }),
  Object.freeze({ modelId: 'speech-2.6-hd', displayName: 'MiniMax Speech 2.6 HD', lifecycle: 'current' }),
  Object.freeze({ modelId: 'speech-2.6-turbo', displayName: 'MiniMax Speech 2.6 Turbo', lifecycle: 'current' }),
  Object.freeze({ modelId: 'speech-02-hd', displayName: 'MiniMax Speech 02 HD', lifecycle: 'legacy' }),
  Object.freeze({ modelId: 'speech-02-turbo', displayName: 'MiniMax Speech 02 Turbo', lifecycle: 'legacy' })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));
const DEFAULT_MODEL_ID = 'speech-2.8-hd';

const SUPPORTED_FORMATS = Object.freeze(['mp3', 'wav', 'flac', 'pcm']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([8000, 16000, 22050, 24000, 32000, 44100]);
const SUPPORTED_BITRATES = Object.freeze([32000, 64000, 128000, 256000]);
const SUPPORTED_CHANNELS = Object.freeze([1, 2]);
const SUPPORTED_EMOTIONS = Object.freeze([
  'happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm', 'whisper'
]);
const LANGUAGE_BOOSTS = Object.freeze([
  'auto', 'Chinese', 'Chinese,Yue', 'English', 'Arabic', 'Russian', 'Spanish', 'French',
  'Portuguese', 'German', 'Turkish', 'Dutch', 'Ukrainian', 'Vietnamese', 'Indonesian',
  'Japanese', 'Italian', 'Korean', 'Thai', 'Polish', 'Romanian', 'Greek', 'Czech',
  'Finnish', 'Hindi', 'Bulgarian', 'Danish', 'Hebrew', 'Malay', 'Persian', 'Slovak',
  'Swedish', 'Croatian', 'Filipino', 'Hungarian', 'Norwegian', 'Slovenian', 'Catalan',
  'Nynorsk', 'Tamil'
]);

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
const SAFE_VOICE_ID_RE = /^[A-Za-z0-9._:-]+$/;
const WORKSPACE_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

const DEFAULT_CONFIG = Object.freeze({
  region: 'cn',
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: 'male-qn-qingse',
  format: 'mp3',
  sampleRate: 32000,
  bitrate: 128000,
  channel: 1,
  speed: 1.0,
  vol: 1.0,
  pitch: 0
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

const VENDOR_ERROR_MAP = Object.freeze({
  '1000': VOICE_ERROR_CODES.SERVER_ERROR,
  '1001': VOICE_ERROR_CODES.TIMEOUT,
  '1002': VOICE_ERROR_CODES.RATE_LIMITED,
  '1004': VOICE_ERROR_CODES.AUTH_FAILED,
  '1008': VOICE_ERROR_CODES.BILLING_REQUIRED,
  '1024': VOICE_ERROR_CODES.SERVER_ERROR,
  '1026': VOICE_ERROR_CODES.CONTENT_POLICY,
  '1027': VOICE_ERROR_CODES.CONTENT_POLICY,
  '1033': VOICE_ERROR_CODES.SERVER_ERROR,
  '1039': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1041': VOICE_ERROR_CODES.RATE_LIMITED,
  '1042': VOICE_ERROR_CODES.INVALID_REQUEST,
  '1045': VOICE_ERROR_CODES.RATE_LIMITED,
  '2013': VOICE_ERROR_CODES.INVALID_REQUEST,
  '2022': VOICE_ERROR_CODES.INVALID_REQUEST
});

const LANGUAGE_ID_TO_BOOST = Object.freeze({
  'zh': 'Chinese', 'zh-cn': 'Chinese', 'zh-hans': 'Chinese', 'zh-tw': 'Chinese',
  'yue': 'Chinese,Yue', 'zh-hk': 'Chinese,Yue',
  'en': 'English', 'en-us': 'English', 'en-gb': 'English',
  'ja': 'Japanese', 'ja-jp': 'Japanese', 'ko': 'Korean', 'ko-kr': 'Korean',
  'fr': 'French', 'de': 'German', 'es': 'Spanish', 'ru': 'Russian', 'pt': 'Portuguese',
  'it': 'Italian', 'ar': 'Arabic'
});

const CONFIG_FIELDS = Object.freeze([
  'region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate',
  'bitrate', 'channel', 'speed', 'vol', 'pitch', 'emotion', 'languageBoost'
]);

function mapLanguageToBoost(lang) {
  if (typeof lang !== 'string' || !lang.trim()) return null;
  const raw = lang.trim();
  if (LANGUAGE_BOOSTS.indexOf(raw) >= 0) return raw;
  return LANGUAGE_ID_TO_BOOST[raw.toLowerCase()] || null;
}

function isSecretFieldName(field) {
  return kit.isSecretFieldName(field);
}

function getCredentialBindingMismatch(binding, config) {
  return kit.getCredentialBindingMismatch(binding, config);
}

function isAllowedVoiceId(voiceId) {
  if (typeof voiceId !== 'string' || !SAFE_VOICE_ID_RE.test(voiceId)) return false;
  return VOICE_IDS.indexOf(voiceId) >= 0;
}

function buildEndpoint(config, path) {
  const c = config || {};
  const region = c.region === undefined ? DEFAULT_CONFIG.region : c.region;
  if (typeof region !== 'string' || SUPPORTED_REGIONS.indexOf(region) < 0) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Unsupported MiniMax China region', stage: 'validate',
      providerId: PROVIDER_ID, providerCode: 'invalid-region'
    });
  }
  const rawWorkspace = c.workspaceId === undefined ? '' : c.workspaceId;
  if (typeof rawWorkspace !== 'string') {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid MiniMax China workspace identifier', stage: 'validate',
      providerId: PROVIDER_ID, providerCode: 'invalid-workspace-id'
    });
  }
  const workspaceId = rawWorkspace.trim();
  if (workspaceId !== '' && !WORKSPACE_RE.test(workspaceId)) {
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Invalid MiniMax China workspace identifier', stage: 'validate',
      providerId: PROVIDER_ID, providerCode: 'invalid-workspace-id'
    });
  }
  const base = 'https://' + HOSTS[region] + (path || T2A_PATH);
  if (!workspaceId) return base;
  return base + '?GroupId=' + encodeURIComponent(workspaceId);
}

function validateMinimaxNativeCnConfig(input) {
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
  if (input.workspaceId !== undefined) {
    if (typeof input.workspaceId !== 'string') errors.push({ field: 'workspaceId', message: 'must be a string' });
    else if (input.workspaceId.trim() !== '' && !WORKSPACE_RE.test(input.workspaceId.trim())) {
      errors.push({ field: 'workspaceId', message: 'must be a valid workspace identifier' });
    } else value.workspaceId = input.workspaceId.trim();
  } else value.workspaceId = '';
  const modelId = input.modelId === undefined ? DEFAULT_MODEL_ID : input.modelId;
  if (typeof modelId !== 'string' || MODEL_IDS.indexOf(modelId) < 0) {
    errors.push({ field: 'modelId', message: 'unsupported model' });
  } else value.modelId = modelId;
  const voiceId = input.voiceId === undefined ? DEFAULT_CONFIG.voiceId : input.voiceId;
  if (typeof voiceId !== 'string' || !SAFE_VOICE_ID_RE.test(voiceId)) {
    errors.push({ field: 'voiceId', message: 'must be a safe voice identifier' });
  } else if (!isAllowedVoiceId(voiceId)) {
    errors.push({ field: 'voiceId', message: 'voice is not a registered system voice' });
  } else value.voiceId = voiceId;
  const format = input.format === undefined ? DEFAULT_CONFIG.format : String(input.format).toLowerCase();
  if (SUPPORTED_FORMATS.indexOf(format) < 0) {
    errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') });
  } else value.format = format;
  const sampleRate = input.sampleRate === undefined ? DEFAULT_CONFIG.sampleRate : input.sampleRate;
  if (!Number.isInteger(sampleRate) || SUPPORTED_SAMPLE_RATES.indexOf(sampleRate) < 0) {
    errors.push({ field: 'sampleRate', message: 'must be one of ' + SUPPORTED_SAMPLE_RATES.join(', ') });
  } else value.sampleRate = sampleRate;
  const bitrate = input.bitrate === undefined ? DEFAULT_CONFIG.bitrate : input.bitrate;
  if (!Number.isInteger(bitrate) || SUPPORTED_BITRATES.indexOf(bitrate) < 0) {
    errors.push({ field: 'bitrate', message: 'must be one of ' + SUPPORTED_BITRATES.join(', ') });
  } else value.bitrate = bitrate;
  const channel = input.channel === undefined ? DEFAULT_CONFIG.channel : input.channel;
  if (!Number.isInteger(channel) || SUPPORTED_CHANNELS.indexOf(channel) < 0) {
    errors.push({ field: 'channel', message: 'must be 1 or 2' });
  } else value.channel = channel;
  const speed = input.speed === undefined ? DEFAULT_CONFIG.speed : input.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.5 || speed > 2.0) {
    errors.push({ field: 'speed', message: 'must be between 0.5 and 2.0' });
  } else value.speed = speed;
  const vol = input.vol === undefined ? DEFAULT_CONFIG.vol : input.vol;
  if (typeof vol !== 'number' || !Number.isFinite(vol) || vol < 0.01 || vol > 10) {
    errors.push({ field: 'vol', message: 'must be between 0.01 and 10' });
  } else value.vol = vol;
  const pitch = input.pitch === undefined ? DEFAULT_CONFIG.pitch : input.pitch;
  if (typeof pitch !== 'number' || !Number.isFinite(pitch) || pitch < -12 || pitch > 12) {
    errors.push({ field: 'pitch', message: 'must be between -12 and 12' });
  } else value.pitch = pitch;
  if (input.emotion !== undefined && input.emotion !== '') {
    if (typeof input.emotion !== 'string' || SUPPORTED_EMOTIONS.indexOf(input.emotion) < 0) {
      errors.push({ field: 'emotion', message: 'must be one of ' + SUPPORTED_EMOTIONS.join(', ') });
    } else value.emotion = input.emotion;
  }
  if (input.languageBoost !== undefined && input.languageBoost !== '') {
    if (typeof input.languageBoost !== 'string' || LANGUAGE_BOOSTS.indexOf(input.languageBoost) < 0) {
      errors.push({ field: 'languageBoost', message: 'unsupported language boost value' });
    } else value.languageBoost = input.languageBoost;
  }
  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertMinimaxNativeCnConfig(input) {
  return kit.assertConfig(PROVIDER_ID, 'MiniMax China', validateMinimaxNativeCnConfig, input);
}

function _checkBaseResp(parsed, stage, secret) {
  const base = parsed && parsed.base_resp;
  if (!base || typeof base !== 'object') return null;
  const statusCode = base.status_code;
  if (statusCode === undefined || statusCode === null) return null;
  const codeStr = String(statusCode);
  if (codeStr === '0') return null;
  const mapped = VENDOR_ERROR_MAP[codeStr] || VOICE_ERROR_CODES.PROTOCOL_ERROR;
  const rawMsg = typeof base.status_msg === 'string' && base.status_msg.trim()
    ? base.status_msg.trim().slice(0, 300) : 'MiniMax China API returned an error';
  const msg = kit.redactSecretText(rawMsg, secret);
  const traceId = (parsed && typeof parsed.trace_id === 'string' && parsed.trace_id.trim())
    ? parsed.trace_id.trim().slice(0, 128)
    : ((typeof base.trace_id === 'string' && base.trace_id.trim()) ? base.trace_id.trim().slice(0, 128) : null);
  throw createVoiceError(mapped, {
    message: msg,
    stage: stage || 'response',
    providerId: PROVIDER_ID,
    providerCode: codeStr,
    requestId: traceId
  });
}

function parseT2aResponse(parsed, requestId, secret) {
  _checkBaseResp(parsed, 'response', secret);
  const data = parsed && parsed.data;
  if (!data || typeof data !== 'object') {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: 'MiniMax China response is missing data', stage: 'response',
      providerId: PROVIDER_ID, providerCode: 'invalid-response', requestId: requestId || null
    });
  }
  const audio = data.audio;
  if (typeof audio !== 'string' || !audio.trim()) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: 'MiniMax China response is missing audio data', stage: 'response',
      providerId: PROVIDER_ID, providerCode: 'missing-audio-data', requestId: requestId || null
    });
  }
  const extra = parsed.extra_info && typeof parsed.extra_info === 'object' ? parsed.extra_info : {};
  return {
    audio: audio.trim(),
    extraInfo: extra,
    traceId: requestId,
    usage: kit.normalizeUsage(parsed.usage)
  };
}

function _decodeInlineAudio(value, requestId) {
  if (/^https?:\/\//i.test(value)) return { kind: 'url', url: value };
  const compact = value.replace(/\s+/g, '');
  if (compact.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(compact)) {
    return { kind: 'hex', buffer: kit.decodeHexAudio(compact, PROVIDER_ID, 'MiniMax China', requestId) };
  }
  return { kind: 'base64', buffer: kit.decodeBase64Strict(compact, PROVIDER_ID, 'MiniMax China', requestId) };
}

function createMinimaxNativeCnProvider(options) {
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
          message: 'Unsupported MiniMax China model: ' + req.modelId,
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'unsupported-model'
        });
      }
      if (signal && signal.aborted) {
        throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
      }
      if (req.ssml === true) {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'MiniMax China provider does not support SSML',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'ssml-unsupported'
        });
      }
      if (req.timestamps && req.timestamps !== 'none') {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'MiniMax China provider does not declare timestamp support',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'timestamps-unsupported'
        });
      }
      if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'MiniMax China provider does not support style objects',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'style-unsupported'
        });
      }
      if (req.text.length > MAX_TEXT_LENGTH) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'MiniMax China text exceeds ' + MAX_TEXT_LENGTH + ' characters',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'text-too-long'
        });
      }
      if (!isAllowedVoiceId(req.voiceId)) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Voice is not a registered MiniMax China system voice (voice clone is not implemented for China)',
          stage: 'validate', providerId: PROVIDER_ID, providerCode: 'voice-not-registered'
        });
      }
      const effectiveInput = Object.assign({}, rawConfig, {
        modelId: req.modelId,
        voiceId: req.voiceId,
        format: String(req.format || 'mp3').toLowerCase(),
        sampleRate: req.sampleRate === undefined ? rawConfig.sampleRate : req.sampleRate
      });
      if (req.rate !== undefined) effectiveInput.speed = req.rate;
      if (req.pitch !== undefined) effectiveInput.pitch = req.pitch;
      if (req.volume !== undefined) effectiveInput.vol = req.volume;
      if (req.language !== undefined && req.language !== '') {
        const boost = mapLanguageToBoost(req.language);
        if (boost) effectiveInput.languageBoost = boost;
      }
      const validated = assertMinimaxNativeCnConfig(effectiveInput);
      contracts.assertCapabilityRequirements(CAPABILITIES, {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: kit.normalizeFormatName(validated.format),
        sampleRate: validated.sampleRate,
        rateControl: req.rate !== undefined,
        pitchControl: req.pitch !== undefined,
        languageHints: req.language !== undefined && req.language !== ''
      });

      const apiKey = await kit.assertCredentials({
        providerId: PROVIDER_ID, label: 'MiniMax China', credentialStore: credentialStore,
        binding: binding, config: validated
      });

      const voiceSetting = {
        voice_id: validated.voiceId,
        speed: validated.speed,
        vol: validated.vol,
        pitch: validated.pitch
      };
      if (validated.emotion) voiceSetting.emotion = validated.emotion;
      const bodyObj = {
        model: validated.modelId,
        text: req.text,
        stream: false,
        output_format: 'hex',
        voice_setting: voiceSetting,
        audio_setting: {
          sample_rate: validated.sampleRate,
          bitrate: validated.bitrate,
          format: validated.format,
          channel: validated.channel
        }
      };
      if (validated.languageBoost) bodyObj.language_boost = validated.languageBoost;
      const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
      const timeoutMs = c.timeoutMs > 0 ? c.timeoutMs : defaultTimeoutMs;
      const deadline = Date.now() + timeoutMs;

      try {
        const response = await runtime.withTimeoutAndSignal(function () {
          return httpClient.request({
            method: 'POST',
            url: buildEndpoint(validated, T2A_PATH),
            headers: {
              'Authorization': 'Bearer ' + apiKey,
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
          throw kit.errorFromResponse({
            providerId: PROVIDER_ID, label: 'MiniMax China', stage: 'request',
            response: response || {}, vendorCodeMap: VENDOR_ERROR_MAP, secret: apiKey
          });
        }
        const parsed = kit.parseJsonResponse(response, PROVIDER_ID, 'MiniMax China', 'response');
        const requestId = (typeof parsed.trace_id === 'string' && parsed.trace_id.trim())
          ? parsed.trace_id.trim().slice(0, 128)
          : (parsed.base_resp && typeof parsed.base_resp.trace_id === 'string' && parsed.base_resp.trace_id.trim()
            ? parsed.base_resp.trace_id.trim().slice(0, 128) : null);
        const t2a = parseT2aResponse(parsed, requestId, apiKey);
        const decoded = _decodeInlineAudio(t2a.audio, requestId);
        let buffer;
        let durationMs;
        if (decoded.kind === 'url') {
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            throw createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
              message: 'MiniMax China audio download timed out', stage: 'download',
              providerId: PROVIDER_ID, requestId: requestId
            });
          }
          const download = await runtime.withTimeoutAndSignal(function () {
            return httpClient.downloadAudio(decoded.url, {
              providerId: PROVIDER_ID, stage: 'download',
              timeoutMs: remaining, signal: signal, retries: 0
            });
          }, { timeoutMs: remaining, signal: signal, stage: 'download', providerId: PROVIDER_ID });
          if (!download || download.ok !== true || !Buffer.isBuffer(download.buffer) || download.buffer.length === 0) {
            throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'Downloaded MiniMax China audio is empty', stage: 'download',
              providerId: PROVIDER_ID, providerCode: 'invalid-audio-result', requestId: requestId
            });
          }
          if (validated.format !== 'pcm' && download.format !== validated.format) {
            throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'Downloaded audio format does not match the requested format', stage: 'download',
              providerId: PROVIDER_ID, providerCode: 'audio-format-mismatch', requestId: requestId
            });
          }
          buffer = download.buffer;
          durationMs = typeof download.durationMs === 'number' && download.durationMs > 0 ? download.durationMs : undefined;
        } else {
          buffer = decoded.buffer;
        }
        const extra = t2a.extraInfo || {};
        const extraDuration = typeof extra.audio_length === 'number' && extra.audio_length > 0 ? extra.audio_length : undefined;
        const resultDuration = durationMs || extraDuration;
        return kit.finalizeAudioResult({
          providerId: PROVIDER_ID,
          label: 'MiniMax China',
          modelId: validated.modelId,
          voiceId: validated.voiceId,
          requestedFormat: validated.format,
          sampleRate: validated.sampleRate,
          channels: validated.channel,
          buffer: buffer,
          durationMs: resultDuration,
          usage: t2a.usage,
          requestId: requestId,
          providerMeta: {
            transport: 'http-whole-response',
            protocol: 'https',
            contentStreaming: false,
            endpointProfileId: ENDPOINT_PROFILE.profileId,
            minimaxTraceId: requestId,
            audioSource: decoded.kind,
            region: validated.region,
            extraInfo: {
              audioLengthMs: extraDuration || null,
              audioSize: typeof extra.audio_size === 'number' ? extra.audio_size : null,
              sampleRate: typeof extra.audio_sample_rate === 'number' ? extra.audio_sample_rate : null,
              channels: typeof extra.audio_channels === 'number' ? extra.audio_channels : null
            }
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
    displayName: 'MiniMax 原生语音 API（中国区）',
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
  displayName: 'MiniMax 原生语音 API（中国区）',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:minimax-native-cn.content', mode: 'managed' })
  ]),
});

module.exports = {
  PROVIDER_DESCRIPTOR: PROVIDER_DESCRIPTOR,
  PROVIDER_ID: PROVIDER_ID,
  KIND_ONLINE: KIND_ONLINE,
  ISSUER: ISSUER,
  API_PRODUCT: API_PRODUCT,
  AUTH_SCHEME: AUTH_SCHEME,
  GROUP_ID_REQUIRED: GROUP_ID_REQUIRED,
  GROUP_ID_SCOPE_FIELD: GROUP_ID_SCOPE_FIELD,
  GROUP_ID_APPLIES_TO: GROUP_ID_APPLIES_TO,
  VOICE_MANAGEMENT_SUPPORTED: VOICE_MANAGEMENT_SUPPORTED,
  ENDPOINT_PROFILE: ENDPOINT_PROFILE,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  MAX_TEXT_LENGTH: MAX_TEXT_LENGTH,
  HOSTS: HOSTS,
  SUPPORTED_REGIONS: SUPPORTED_REGIONS,
  T2A_PATH: T2A_PATH,
  MODEL_DEFS: MODEL_DEFS,
  MODEL_IDS: MODEL_IDS,
  DEFAULT_MODEL_ID: DEFAULT_MODEL_ID,
  SUPPORTED_FORMATS: SUPPORTED_FORMATS,
  SUPPORTED_SAMPLE_RATES: SUPPORTED_SAMPLE_RATES,
  SUPPORTED_BITRATES: SUPPORTED_BITRATES,
  SUPPORTED_CHANNELS: SUPPORTED_CHANNELS,
  SUPPORTED_EMOTIONS: SUPPORTED_EMOTIONS,
  LANGUAGE_BOOSTS: LANGUAGE_BOOSTS,
  VOICE_DEFS: VOICE_DEFS,
  VOICE_IDS: VOICE_IDS,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  CONFIG_FIELDS: CONFIG_FIELDS,
  mapLanguageToBoost: mapLanguageToBoost,
  isSecretFieldName: isSecretFieldName,
  isAllowedVoiceId: isAllowedVoiceId,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  buildEndpoint: buildEndpoint,
  validateMinimaxNativeCnConfig: validateMinimaxNativeCnConfig,
  assertMinimaxNativeCnConfig: assertMinimaxNativeCnConfig,
  parseT2aResponse: parseT2aResponse,
  createMinimaxNativeCnProvider: createMinimaxNativeCnProvider,
  MinimaxNativeCnTtsProvider: createMinimaxNativeCnProvider
};
