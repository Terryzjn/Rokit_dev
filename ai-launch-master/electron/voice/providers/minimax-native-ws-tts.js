'use strict';

// Rokit unified voice — MiniMax Speech T2A v2 WebSocket providers (ONLINE_SERVICE).
//
// Two strictly isolated variants share this module:
//   - Global: providerId 'minimax-native-ws', issuer 'minimax-global',
//     hosts api.minimax.io (global) / api-uw.minimax.io (us-west).
//   - China:  providerId 'minimax-native-cn-ws', issuer 'minimax-cn',
//     hosts api.minimax.cn (cn) / api-bj.minimaxi.com (cn-north).
//
// Protocol (official T2A v2 WebSocket, non-Bidi):
//   1. connect wss://<host>/ws/v1/t2a_v2 with Authorization: Bearer <key>;
//      server sends {"event":"connected_success"}.
//   2. send {"event":"task_start","model":...,"voice_setting":{...},
//      "audio_setting":{...}} -> server sends {"event":"task_started"}.
//   3. send {"event":"task_continue","text":...}.
//   4. server sends messages with data.audio (hex) and top-level is_final.
//      After the final response send {"event":"task_finish"} and wait for
//      {"event":"task_finished"}; only then is the synthesis complete.
//   5. task_failed or non-zero base_resp.status_code fails closed; task_finished
//      without final audio fails closed.
//
// GroupId is NOT defined by current official WebSocket docs and is never sent.
// Any non-empty workspaceId/GroupId is rejected before network access. This is
// NOT the Bidi WebSocket (which is a separate non-pilot capability) and NOT
// the HTTP whole-response provider.

const contracts = require('../contracts');
const voiceErrors = require('../errors');
const kit = require('./online-provider-kit');
const wsModule = require('../websocket-client');

const {
  VOICE_ERROR_CODES,
  createVoiceError,
  isVoiceError,
  classifyThrownError
} = voiceErrors;

const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 120000;
const MAX_TEXT_LENGTH = 10000;
const WS_PATH = '/ws/v1/t2a_v2';
const AUTH_SCHEME = 'bearer';
const GROUP_ID_REQUIRED = false;
const GROUP_ID_SCOPE_FIELD = 'workspaceId';
const GROUP_ID_APPLIES_TO = Object.freeze([]);
const VOICE_MANAGEMENT_SUPPORTED = false;

const GLOBAL_PROVIDER_ID = 'minimax-native-ws';
const CN_PROVIDER_ID = 'minimax-native-cn-ws';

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

const CAPABILITIES = Object.freeze({
  contentTts: true,
  realtimeConversation: false,
  formats: SUPPORTED_FORMATS.slice(),
  sampleRates: SUPPORTED_SAMPLE_RATES.slice(),
  streaming: 'ws',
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

function makeVariant(spec) {
  const providerId = spec.providerId;
  const label = spec.label;
  const hosts = spec.hosts;
  const supportedRegions = spec.supportedRegions;
  const endpointProfile = Object.freeze({
    profileId: spec.profileId,
    protocol: 'wss',
    transport: 'websocket',
    method: 'GET',
    hostByRegion: Object.freeze(Object.assign({}, hosts)),
    path: WS_PATH,
    regionScoped: true,
    workspaceScoped: false,
    groupIdRequired: false,
    confirmed: true
  });
  const defaultConfig = Object.freeze({
    region: supportedRegions[0],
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

  function buildEndpoint(config) {
    const c = config || {};
    const region = c.region === undefined ? defaultConfig.region : c.region;
    if (typeof region !== 'string' || supportedRegions.indexOf(region) < 0) {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Unsupported ' + label + ' region', stage: 'validate',
        providerId: providerId, providerCode: 'invalid-region'
      });
    }
    const rawWorkspace = c.workspaceId === undefined ? '' : c.workspaceId;
    if (typeof rawWorkspace !== 'string' || rawWorkspace.trim() !== '') {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: label + ' WebSocket does not accept a GroupId/workspaceId',
        stage: 'validate', providerId: providerId, providerCode: 'invalid-workspace-id'
      });
    }
    return 'wss://' + hosts[region] + WS_PATH;
  }

  function validateConfig(input) {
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
    const region = input.region === undefined ? defaultConfig.region : input.region;
    if (typeof region !== 'string' || supportedRegions.indexOf(region) < 0) {
      errors.push({ field: 'region', message: 'must be one of ' + supportedRegions.join(', ') });
    } else value.region = region;
    if (Object.prototype.hasOwnProperty.call(input, 'workspaceId') && input.workspaceId !== undefined) {
      if (typeof input.workspaceId !== 'string') errors.push({ field: 'workspaceId', message: 'must be a string' });
      else if (input.workspaceId.trim() !== '') {
        errors.push({ field: 'workspaceId', message: 'GroupId/workspaceId is not supported for MiniMax WebSocket' });
      } else value.workspaceId = '';
    } else value.workspaceId = '';
    const modelId = input.modelId === undefined ? DEFAULT_MODEL_ID : input.modelId;
    if (typeof modelId !== 'string' || MODEL_IDS.indexOf(modelId) < 0) {
      errors.push({ field: 'modelId', message: 'unsupported model' });
    } else value.modelId = modelId;
    const voiceId = input.voiceId === undefined ? defaultConfig.voiceId : input.voiceId;
    if (typeof voiceId !== 'string' || !SAFE_VOICE_ID_RE.test(voiceId)) {
      errors.push({ field: 'voiceId', message: 'must be a safe voice identifier' });
    } else if (!isAllowedVoiceId(voiceId)) {
      errors.push({ field: 'voiceId', message: 'voice is not a registered system voice' });
    } else value.voiceId = voiceId;
    const format = input.format === undefined ? defaultConfig.format : String(input.format).toLowerCase();
    if (SUPPORTED_FORMATS.indexOf(format) < 0) {
      errors.push({ field: 'format', message: 'must be one of ' + SUPPORTED_FORMATS.join(', ') });
    } else value.format = format;
    const sampleRate = input.sampleRate === undefined ? defaultConfig.sampleRate : input.sampleRate;
    if (!Number.isInteger(sampleRate) || SUPPORTED_SAMPLE_RATES.indexOf(sampleRate) < 0) {
      errors.push({ field: 'sampleRate', message: 'must be one of ' + SUPPORTED_SAMPLE_RATES.join(', ') });
    } else value.sampleRate = sampleRate;
    const bitrate = input.bitrate === undefined ? defaultConfig.bitrate : input.bitrate;
    if (!Number.isInteger(bitrate) || SUPPORTED_BITRATES.indexOf(bitrate) < 0) {
      errors.push({ field: 'bitrate', message: 'must be one of ' + SUPPORTED_BITRATES.join(', ') });
    } else value.bitrate = bitrate;
    const channel = input.channel === undefined ? defaultConfig.channel : input.channel;
    if (!Number.isInteger(channel) || SUPPORTED_CHANNELS.indexOf(channel) < 0) {
      errors.push({ field: 'channel', message: 'must be 1 or 2' });
    } else value.channel = channel;
    const speed = input.speed === undefined ? defaultConfig.speed : input.speed;
    if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.5 || speed > 2.0) {
      errors.push({ field: 'speed', message: 'must be between 0.5 and 2.0' });
    } else value.speed = speed;
    const vol = input.vol === undefined ? defaultConfig.vol : input.vol;
    if (typeof vol !== 'number' || !Number.isFinite(vol) || vol < 0.01 || vol > 10) {
      errors.push({ field: 'vol', message: 'must be between 0.01 and 10' });
    } else value.vol = vol;
    const pitch = input.pitch === undefined ? defaultConfig.pitch : input.pitch;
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

  function assertConfig(input) {
    return kit.assertConfig(providerId, label, validateConfig, input);
  }

  function buildTaskStart(validated) {
    const voiceSetting = {
      voice_id: validated.voiceId,
      speed: validated.speed,
      vol: validated.vol,
      pitch: validated.pitch
    };
    if (validated.emotion) voiceSetting.emotion = validated.emotion;
    const msg = {
      event: 'task_start',
      model: validated.modelId,
      voice_setting: voiceSetting,
      audio_setting: {
        sample_rate: validated.sampleRate,
        bitrate: validated.bitrate,
        format: validated.format,
        channel: validated.channel
      }
    };
    if (validated.languageBoost) msg.language_boost = validated.languageBoost;
    return msg;
  }

  function createProvider(options) {
    const o = options || {};
    const baseDeps = {
      credentialStore: o.credentialStore || null,
      webSocketFactory: o.webSocketFactory || o.wsFactory || null,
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
      const wsFactory = ao.webSocketFactory || ao.wsFactory || baseDeps.webSocketFactory || wsModule.createWebSocketConnection;
      const binding = ao.binding !== undefined ? ao.binding : baseDeps.binding;
      const rawConfig = Object.assign({}, baseDeps.config, ao.config || {});
      const defaultTimeoutMs = ao.timeoutMs > 0 ? ao.timeoutMs : baseDeps.timeoutMs;

      async function synthesize(request, ctx) {
        const c = ctx || {};
        const req = contracts.assertContentTtsRequest(request);
        const signal = c.signal || req.signal || null;
        if (req.providerId !== providerId) {
          throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: 'providerId must be ' + providerId, stage: 'validate', providerId: providerId
          });
        }
        if (MODEL_IDS.indexOf(req.modelId) < 0) {
          throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
            message: 'Unsupported ' + label + ' model: ' + req.modelId,
            stage: 'validate', providerId: providerId, providerCode: 'unsupported-model'
          });
        }
        if (signal && signal.aborted) {
          throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: providerId });
        }
        if (req.ssml === true) {
          throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
            message: label + ' provider does not support SSML',
            stage: 'validate', providerId: providerId, providerCode: 'ssml-unsupported'
          });
        }
        if (req.timestamps && req.timestamps !== 'none') {
          throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
            message: label + ' provider does not declare timestamp support',
            stage: 'validate', providerId: providerId, providerCode: 'timestamps-unsupported'
          });
        }
        if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
          throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
            message: label + ' provider does not support style objects',
            stage: 'validate', providerId: providerId, providerCode: 'style-unsupported'
          });
        }
        if (req.text.length > MAX_TEXT_LENGTH) {
          throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: label + ' text exceeds ' + MAX_TEXT_LENGTH + ' characters',
            stage: 'validate', providerId: providerId, providerCode: 'text-too-long'
          });
        }
        if (!isAllowedVoiceId(req.voiceId)) {
          throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: 'Voice is not a registered ' + label + ' system voice',
            stage: 'validate', providerId: providerId, providerCode: 'voice-not-registered'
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
        const validated = assertConfig(effectiveInput);
        contracts.assertCapabilityRequirements(CAPABILITIES, {
          workflow: contracts.WORKFLOW.CONTENT_TTS,
          format: kit.normalizeFormatName(validated.format),
          sampleRate: validated.sampleRate,
          rateControl: req.rate !== undefined,
          pitchControl: req.pitch !== undefined,
          languageHints: req.language !== undefined && req.language !== ''
        });

        const apiKey = await kit.assertCredentials({
          providerId: providerId, label: label, credentialStore: credentialStore,
          binding: binding, config: validated
        });

        const timeoutMs = c.timeoutMs > 0 ? c.timeoutMs : defaultTimeoutMs;
        const url = buildEndpoint(validated);

        return await new Promise(function (resolve, reject) {
          let settled = false;
          let phase = 'connecting';
          let ws = null;
          let timer = null;
          let audioChunks = [];
          let audioBytes = 0;
          let audioChunkCount = 0;
          let finalAudioSeen = false;
          let taskStartSent = false;
          let taskFinishSent = false;
          let traceId = null;
          let sessionId = null;
          let lastExtraInfo = null;
          let lastAudioLengthMs = undefined;

          function cleanup() {
            if (timer) { clearTimeout(timer); timer = null; }
            if (signal && typeof signal.removeEventListener === 'function') {
              signal.removeEventListener('abort', onAbort);
            }
            if (ws && typeof ws.removeListener === 'function') {
              try {
                ws.removeListener('open', onOpen);
                ws.removeListener('message', onMessage);
                ws.removeListener('close', onClose);
                ws.removeListener('error', onError);
              } catch (_e) { /* ignore */ }
            }
          }

          function closeSocket() {
            if (!ws) return;
            try {
              if (typeof ws.close === 'function') ws.close(1000);
            } catch (_e) { /* ignore */ }
          }

          function stageNow() {
            return phase === 'connecting' ? 'request' : 'response';
          }

          function toProviderError(err) {
            let e = err;
            if (!isVoiceError(e)) {
              e = classifyThrownError(e, { signal: signal, stage: stageNow(), providerId: providerId });
            }
            if (e && e.providerId !== providerId) {
              e = createVoiceError(e.code, {
                stage: e.stage || 'response',
                providerId: providerId,
                providerStatus: e.providerStatus,
                providerCode: e.providerCode,
                requestId: e.requestId || traceId,
                traceId: e.traceId,
                originalCode: e.originalCode,
                retryAfterMs: e.retryAfterMs,
                message: e.message,
                retryable: e.retryable
              });
            } else if (e && !e.providerId) {
              e.providerId = providerId;
            }
            if (e && typeof e.message === 'string' && apiKey) {
              e.message = kit.redactSecretText(e.message, apiKey);
            }
            return e;
          }

          function settleError(err, opts) {
            if (settled) return;
            const preserve = opts && opts.preserveCode === true;
            const finalErr = toProviderError(err);
            let out = finalErr;
            if (!preserve && audioBytes > 0 &&
                out.code !== VOICE_ERROR_CODES.CANCELLED &&
                out.code !== VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED) {
              out = createVoiceError(VOICE_ERROR_CODES.PARTIAL_AUDIO_FAILED, {
                message: label + ' synthesis failed after audio output started',
                stage: out.stage || 'response',
                providerId: providerId,
                providerStatus: out.providerStatus,
                providerCode: out.providerCode,
                requestId: out.requestId || traceId,
                originalCode: out.code,
                retryable: false
              });
            }
            settled = true;
            cleanup();
            closeSocket();
            reject(out);
          }

          function settleSuccess() {
            if (settled) return;
            try {
              if (!finalAudioSeen) {
                throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: label + ' task_finished arrived before final audio was received',
                  stage: 'response', providerId: providerId,
                  providerCode: 'missing-final-audio', requestId: traceId
                });
              }
              const buffer = Buffer.concat(audioChunks);
              if (buffer.length === 0) {
                throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: label + ' returned no audio output',
                  stage: 'complete', providerId: providerId,
                  providerCode: 'invalid-audio-result', requestId: traceId
                });
              }
              const result = kit.finalizeAudioResult({
                providerId: providerId,
                label: label,
                modelId: validated.modelId,
                voiceId: validated.voiceId,
                requestedFormat: validated.format,
                sampleRate: validated.sampleRate,
                channels: validated.channel,
                buffer: buffer,
                durationMs: lastAudioLengthMs,
                usage: {},
                requestId: traceId,
                providerMeta: {
                  transport: 'websocket',
                  protocol: 'wss',
                  contentStreaming: true,
                  streaming: 'ws',
                  endpointProfileId: endpointProfile.profileId,
                  minimaxTraceId: traceId,
                  sessionId: sessionId,
                  region: validated.region,
                  audioChunkCount: audioChunkCount,
                  finalAudioSeen: true,
                  extraInfo: {
                    audioLengthMs: lastAudioLengthMs || null,
                    audioSize: lastExtraInfo && typeof lastExtraInfo.audio_size === 'number' ? lastExtraInfo.audio_size : null,
                    sampleRate: lastExtraInfo && typeof lastExtraInfo.audio_sample_rate === 'number' ? lastExtraInfo.audio_sample_rate : null,
                    channels: lastExtraInfo && typeof lastExtraInfo.audio_channels === 'number' ? lastExtraInfo.audio_channels : null
                  }
                }
              });
              settled = true;
              cleanup();
              closeSocket();
              resolve(result);
            } catch (e) {
              settleError(e, { preserveCode: true });
            }
          }

          function sendEvent(event) {
            try {
              if (!ws || typeof ws.send !== 'function') {
                throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: label + ' WebSocket is not available',
                  stage: 'request', providerId: providerId, providerCode: 'websocket-unavailable'
                });
              }
              ws.send(JSON.stringify(event));
            } catch (e) {
              settleError(isVoiceError(e) ? e : createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
                message: 'Failed to send event to ' + label + ' WebSocket',
                stage: 'request', providerId: providerId, providerCode: 'websocket-send-failed'
              }));
            }
          }

          function onAbort() {
            settleError(createVoiceError(VOICE_ERROR_CODES.CANCELLED, {
              stage: stageNow(), providerId: providerId
            }), { preserveCode: true });
          }

          function baseRespError(ev, kind) {
            const base = ev && ev.base_resp && typeof ev.base_resp === 'object' ? ev.base_resp : null;
            const statusCode = base && base.status_code !== undefined && base.status_code !== null
              ? String(base.status_code) : null;
            const isFailedEvent = kind === 'failed-event';
            if (!isFailedEvent && (statusCode === null || statusCode === '0')) return null;
            if (isFailedEvent && statusCode === '0') {
              // A task_failed event with success status is still a failure.
            }
            const codeStr = statusCode !== null && statusCode !== '' ? statusCode : (isFailedEvent ? 'task_failed' : 'protocol_error');
            const mapped = VENDOR_ERROR_MAP[codeStr] || VOICE_ERROR_CODES.PROTOCOL_ERROR;
            const rawMsg = base && typeof base.status_msg === 'string' && base.status_msg.trim()
              ? base.status_msg.trim().slice(0, 300)
              : (typeof ev.message === 'string' && ev.message.trim()
                ? ev.message.trim().slice(0, 300)
                : (isFailedEvent ? label + ' task failed' : label + ' API returned an error'));
            const msg = kit.redactSecretText(rawMsg, apiKey);
            return createVoiceError(mapped, {
              message: msg,
              stage: stageNow(),
              providerId: providerId,
              providerCode: codeStr,
              requestId: traceId
            });
          }

          function sendTaskFinish() {
            if (taskFinishSent) return;
            taskFinishSent = true;
            phase = 'awaiting_task_finished';
            sendEvent({ event: 'task_finish' });
          }

          function onMessage(raw) {
            if (settled) return;
            try {
              let text;
              if (typeof raw === 'string') text = raw;
              else if (Buffer.isBuffer(raw)) text = raw.toString('utf8');
              else {
                throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: label + ' returned a non-text WebSocket message',
                  stage: 'response', providerId: providerId, providerCode: 'invalid-ws-message'
                });
              }
              let ev;
              try {
                ev = JSON.parse(text);
              } catch (_e) {
                throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: label + ' API returned invalid JSON',
                  stage: 'response', providerId: providerId, providerCode: 'invalid-json', requestId: traceId
                });
              }
              if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
                throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: label + ' API returned an invalid event',
                  stage: 'response', providerId: providerId, providerCode: 'invalid-event', requestId: traceId
                });
              }
              if (typeof ev.trace_id === 'string' && ev.trace_id.trim()) traceId = ev.trace_id.trim().slice(0, 128);
              if (typeof ev.session_id === 'string' && ev.session_id.trim()) sessionId = ev.session_id.trim().slice(0, 128);
              if (ev.extra_info && typeof ev.extra_info === 'object') {
                lastExtraInfo = ev.extra_info;
                if (typeof ev.extra_info.audio_length === 'number' && ev.extra_info.audio_length > 0) {
                  lastAudioLengthMs = ev.extra_info.audio_length;
                }
              }

              if (ev.event === 'task_failed') {
                settleError(baseRespError(ev, 'failed-event') || createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: label + ' task failed', stage: 'response', providerId: providerId,
                  providerCode: 'task-failed', requestId: traceId
                }));
                return;
              }
              const nonZero = baseRespError(ev, 'event');
              if (nonZero) { settleError(nonZero); return; }

              if (ev.event === 'connected_success') {
                if (phase !== 'awaiting_connected_success') {
                  throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                    message: label + ' received connected_success out of order',
                    stage: 'response', providerId: providerId, providerCode: 'unexpected-event', requestId: traceId
                  });
                }
                phase = 'awaiting_task_started';
                taskStartSent = true;
                sendEvent(buildTaskStart(validated));
                return;
              }
              if (ev.event === 'task_started') {
                if (phase !== 'awaiting_task_started') {
                  throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                    message: label + ' received task_started out of order',
                    stage: 'response', providerId: providerId, providerCode: 'unexpected-event', requestId: traceId
                  });
                }
                phase = 'receiving_audio';
                sendEvent({ event: 'task_continue', text: req.text });
                return;
              }
              if (ev.event === 'task_finished') {
                if (phase !== 'awaiting_task_finished' || !taskFinishSent) {
                  throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                    message: label + ' received task_finished before task_finish completed',
                    stage: 'response', providerId: providerId, providerCode: 'unexpected-event', requestId: traceId
                  });
                }
                settleSuccess();
                return;
              }
              if (ev.event !== undefined && ev.event !== null && ev.event !== '') {
                // Unknown/non-audio events are ignored for forward compatibility.
                return;
              }

              const data = ev.data && typeof ev.data === 'object' ? ev.data : null;
              const hasAudio = !!(data && typeof data.audio === 'string' && data.audio.trim() !== '');
              const isFinal = ev.is_final === true;
              if (!hasAudio && !isFinal) return;
              if (phase !== 'receiving_audio') {
                throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: label + ' audio arrived before task_continue was acknowledged',
                  stage: 'response', providerId: providerId, providerCode: 'unexpected-audio', requestId: traceId
                });
              }
              if (finalAudioSeen) {
                throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: label + ' received audio after the final chunk',
                  stage: 'response', providerId: providerId, providerCode: 'unexpected-audio', requestId: traceId
                });
              }
              if (hasAudio) {
                const bytes = kit.decodeHexAudio(data.audio, providerId, label, traceId);
                if (bytes.length > 0) {
                  audioChunks.push(bytes);
                  audioBytes += bytes.length;
                  audioChunkCount++;
                }
              }
              if (isFinal) {
                finalAudioSeen = true;
                sendTaskFinish();
              }
              return;
            } catch (e) {
              settleError(e);
            }
          }

          function mapWsError(err) {
            if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
              return createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: stageNow(), providerId: providerId });
            }
            if (err && typeof err.httpStatus === 'number') {
              try {
                return kit.errorFromResponse({
                  providerId: providerId,
                  label: label,
                  stage: stageNow(),
                  response: {
                    statusCode: err.httpStatus,
                    headers: err.headers || {},
                    body: err.body || Buffer.alloc(0)
                  },
                  vendorCodeMap: VENDOR_ERROR_MAP,
                  secret: apiKey,
                  requestId: traceId
                });
              } catch (_e) { /* fall through */ }
            }
            if (err && (err.code === 'WS_HANDSHAKE_INVALID' || err.code === 'WS_PROTOCOL_ERROR' ||
                err.code === 'WS_MESSAGE_TOO_LARGE' || err.code === 'WS_FRAME_TOO_LARGE' ||
                err.code === 'WS_INVALID_URL' || err.code === 'WS_HANDSHAKE_REJECTED' ||
                err.code === 'WS_NOT_OPEN' || err.code === 'WS_WRITE_FAILED')) {
              return createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: err.code === 'WS_HANDSHAKE_INVALID'
                  ? label + ' WebSocket handshake was rejected'
                  : label + ' WebSocket protocol error',
                stage: stageNow(),
                providerId: providerId,
                providerCode: err.code.toLowerCase().replace(/_/g, '-')
              });
            }
            if (err && err.code === 'ETIMEDOUT') {
              return createVoiceError(VOICE_ERROR_CODES.TIMEOUT, { stage: stageNow(), providerId: providerId });
            }
            return classifyThrownError(err, { signal: signal, stage: stageNow(), providerId: providerId });
          }

          function onOpen() {
            if (settled) return;
            phase = 'awaiting_connected_success';
          }

          function onClose(code, reason) {
            if (settled) return;
            const c = typeof code === 'number' ? code : 1006;
            let safeReason = typeof reason === 'string' ? reason.slice(0, 200) : '';
            if (safeReason) safeReason = kit.redactSecretText(safeReason, apiKey);
            const msg = label + ' WebSocket closed before synthesis completed' +
              (safeReason ? ': ' + safeReason : '');
            let err;
            if (c === 1011 || c === 1012 || c === 1013) {
              err = createVoiceError(VOICE_ERROR_CODES.SERVER_ERROR, {
                message: msg, stage: stageNow(), providerId: providerId, providerCode: 'connection-closed-early'
              });
            } else if (c === 1000 || c === 1001 || c === 1005) {
              err = createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: msg, stage: stageNow(), providerId: providerId, providerCode: 'connection-closed-early'
              });
            } else {
              err = createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
                message: msg, stage: stageNow(), providerId: providerId, providerCode: 'connection-closed-early'
              });
            }
            settleError(err);
          }

          function onError(err) {
            if (settled) return;
            if (signal && signal.aborted) {
              settleError(createVoiceError(VOICE_ERROR_CODES.CANCELLED, {
                stage: stageNow(), providerId: providerId
              }), { preserveCode: true });
              return;
            }
            settleError(mapWsError(err));
          }

          if (signal && typeof signal.addEventListener === 'function') {
            signal.addEventListener('abort', onAbort, { once: true });
          }
          if (timeoutMs && timeoutMs > 0) {
            timer = setTimeout(function () {
              settleError(createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
                stage: stageNow(), providerId: providerId
              }));
            }, timeoutMs);
            if (timer && typeof timer.unref === 'function') timer.unref();
          }

          try {
            ws = wsFactory({
              url: url,
              headers: { Authorization: 'Bearer ' + apiKey },
              signal: signal,
              timeoutMs: timeoutMs
            });
          } catch (e) {
            settleError(mapWsError(e));
            return;
          }
          if (!ws || typeof ws.on !== 'function' || typeof ws.send !== 'function') {
            settleError(createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: label + ' WebSocket factory returned an invalid connection',
              stage: 'request', providerId: providerId, providerCode: 'invalid-websocket'
            }));
            return;
          }
          ws.on('open', onOpen);
          ws.on('message', onMessage);
          ws.on('close', onClose);
          ws.on('error', onError);
        });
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
      id: providerId,
      displayName: label,
      kind: KIND_ONLINE,
      providerKind: KIND_ONLINE,
      isLocal: false,
      authModes: ['api-key'],
      issuer: spec.issuer,
      apiProduct: spec.apiProduct,
      authScheme: AUTH_SCHEME,
      endpointProfile: endpointProfile,
      capabilities: Object.assign({}, CAPABILITIES),
      models: models,
      createContentAdapter: createAdapter
    };
    contracts.assertValidProvider(provider);
    return provider;
  }

  return Object.freeze({
    providerId: providerId,
    label: label,
    issuer: spec.issuer,
    apiProduct: spec.apiProduct,
    authScheme: AUTH_SCHEME,
    hosts: hosts,
    supportedRegions: supportedRegions,
    endpointProfile: endpointProfile,
    defaultConfig: defaultConfig,
    buildEndpoint: buildEndpoint,
    validateConfig: validateConfig,
    assertConfig: assertConfig,
    buildTaskStart: buildTaskStart,
    createProvider: createProvider
  });
}

const GLOBAL_VARIANT = makeVariant({
  providerId: GLOBAL_PROVIDER_ID,
  label: 'MiniMax 原生语音 API（Global WebSocket）',
  issuer: 'minimax-global',
  apiProduct: 'minimax-t2a-v2-ws',
  profileId: 'minimax-global-t2a-v2-ws-v1',
  hosts: { 'global': 'api.minimax.io', 'us-west': 'api-uw.minimax.io' },
  supportedRegions: ['global', 'us-west']
});

const CN_VARIANT = makeVariant({
  providerId: CN_PROVIDER_ID,
  label: 'MiniMax 原生语音 API（中国区 WebSocket）',
  issuer: 'minimax-cn',
  apiProduct: 'minimax-t2a-v2-ws-cn',
  profileId: 'minimax-cn-t2a-v2-ws-v1',
  hosts: { 'cn': 'api.minimax.cn', 'cn-north': 'api-bj.minimaxi.com' },
  supportedRegions: ['cn', 'cn-north']
});

const VARIANTS = Object.freeze({
  [GLOBAL_PROVIDER_ID]: GLOBAL_VARIANT,
  [CN_PROVIDER_ID]: CN_VARIANT
});

function createMinimaxNativeWsProvider(options) {
  return GLOBAL_VARIANT.createProvider(options);
}

function createMinimaxNativeCnWsProvider(options) {
  return CN_VARIANT.createProvider(options);
}

const GLOBAL_PROVIDER_DESCRIPTOR = Object.freeze({
  descriptorVersion: contracts.PROVIDER_DESCRIPTOR_VERSION,
  id: GLOBAL_PROVIDER_ID,
  displayName: GLOBAL_VARIANT.label,
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:minimax-native-ws.content', mode: 'managed' })
  ])
});

const CN_PROVIDER_DESCRIPTOR = Object.freeze({
  descriptorVersion: contracts.PROVIDER_DESCRIPTOR_VERSION,
  id: CN_PROVIDER_ID,
  displayName: CN_VARIANT.label,
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:minimax-native-cn-ws.content', mode: 'managed' })
  ])
});

const PROVIDER_DESCRIPTORS = Object.freeze([GLOBAL_PROVIDER_DESCRIPTOR, CN_PROVIDER_DESCRIPTOR]);

module.exports = {
  PROVIDER_DESCRIPTOR: GLOBAL_PROVIDER_DESCRIPTOR,
  PROVIDER_DESCRIPTORS: PROVIDER_DESCRIPTORS,
  GLOBAL_PROVIDER_DESCRIPTOR: GLOBAL_PROVIDER_DESCRIPTOR,
  CN_PROVIDER_DESCRIPTOR: CN_PROVIDER_DESCRIPTOR,
  PROVIDER_ID: GLOBAL_PROVIDER_ID,
  GLOBAL_PROVIDER_ID: GLOBAL_PROVIDER_ID,
  CN_PROVIDER_ID: CN_PROVIDER_ID,
  KIND_ONLINE: KIND_ONLINE,
  ISSUER: 'minimax-global',
  CN_ISSUER: 'minimax-cn',
  API_PRODUCT: 'minimax-t2a-v2-ws',
  CN_API_PRODUCT: 'minimax-t2a-v2-ws-cn',
  AUTH_SCHEME: AUTH_SCHEME,
  GROUP_ID_REQUIRED: GROUP_ID_REQUIRED,
  GROUP_ID_SCOPE_FIELD: GROUP_ID_SCOPE_FIELD,
  GROUP_ID_APPLIES_TO: GROUP_ID_APPLIES_TO,
  VOICE_MANAGEMENT_SUPPORTED: VOICE_MANAGEMENT_SUPPORTED,
  ENDPOINT_PROFILE: GLOBAL_VARIANT.endpointProfile,
  CN_ENDPOINT_PROFILE: CN_VARIANT.endpointProfile,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  MAX_TEXT_LENGTH: MAX_TEXT_LENGTH,
  WS_PATH: WS_PATH,
  HOSTS: GLOBAL_VARIANT.hosts,
  CN_HOSTS: CN_VARIANT.hosts,
  SUPPORTED_REGIONS: GLOBAL_VARIANT.supportedRegions,
  CN_SUPPORTED_REGIONS: CN_VARIANT.supportedRegions,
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
  DEFAULT_CONFIG: GLOBAL_VARIANT.defaultConfig,
  CN_DEFAULT_CONFIG: CN_VARIANT.defaultConfig,
  CAPABILITIES: CAPABILITIES,
  VENDOR_ERROR_MAP: VENDOR_ERROR_MAP,
  CONFIG_FIELDS: CONFIG_FIELDS,
  VARIANTS: VARIANTS,
  mapLanguageToBoost: mapLanguageToBoost,
  isSecretFieldName: isSecretFieldName,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  isAllowedVoiceId: isAllowedVoiceId,
  createMinimaxNativeWsProvider: createMinimaxNativeWsProvider,
  createMinimaxNativeCnWsProvider: createMinimaxNativeCnWsProvider,
  MinimaxNativeWsTtsProvider: createMinimaxNativeWsProvider,
  MinimaxNativeCnWsTtsProvider: createMinimaxNativeCnWsProvider,
  validateMinimaxNativeWsConfig: GLOBAL_VARIANT.validateConfig,
  assertMinimaxNativeWsConfig: GLOBAL_VARIANT.assertConfig,
  buildMinimaxNativeWsEndpoint: GLOBAL_VARIANT.buildEndpoint,
  validateMinimaxNativeCnWsConfig: CN_VARIANT.validateConfig,
  assertMinimaxNativeCnWsConfig: CN_VARIANT.assertConfig,
  buildMinimaxNativeCnWsEndpoint: CN_VARIANT.buildEndpoint
};
