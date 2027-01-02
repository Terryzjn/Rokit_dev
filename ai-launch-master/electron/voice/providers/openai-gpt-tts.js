'use strict';

// Rokit unified voice — OpenAI GPT TTS provider (ONLINE_SERVICE / contentTts).
//
// Uses the OpenAI Realtime API over a server-side (main-process) WebSocket to
// turn plain text into speech:
//   1. connect wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini
//      with Authorization: Bearer <provider-specific API key>
//   2. session.update (GA shape: session.type=realtime, output_modalities=
//      ["audio"], session.audio.output.{format,voice,speed}, instructions).
//      When no caller instruction is given, the official TTS directive
//      ("Read the supplied text aloud exactly as written.") is applied so the
//      Realtime model recites the text instead of replying conversationally.
//   3. wait for session.updated, then conversation.item.create (input_text)
//   4. response.create with output_modalities ["audio"]
//   5. collect response.output_audio.delta (base64 PCM 24kHz mono) and only
//      accept the result after response.done with response.status=completed.
//      response.output_audio.done alone is never treated as success.
//
// This is a content TTS provider only: it does NOT expose a realtime
// conversation adapter, microphone input, speech recognition or old OpenAI
// /v1/audio/speech TTS endpoints. API keys live only in credentials.js under
// provider id 'openai-gpt'. All network access is injectable for mock tests.

const contracts = require('../contracts');
const voiceErrors = require('../errors');
const kit = require('./online-provider-kit');
const wsModule = require('../websocket-client');

const {
  VOICE_ERROR_CODES,
  createVoiceError,
  isVoiceError,
  classifyThrownError,
  mapProviderError
} = voiceErrors;

const PROVIDER_ID = 'openai-gpt';
const KIND_ONLINE = 'ONLINE_SERVICE';
const DEFAULT_TIMEOUT_MS = 60000;
const REALTIME_BASE_URL = 'wss://api.openai.com/v1/realtime';
const ISSUER = 'openai';
const API_PRODUCT = 'openai-realtime-content-tts';
const AUTH_SCHEME = 'bearer';
const ENDPOINT_PROFILE = Object.freeze({
  profileId: 'openai-realtime-content-tts-v1',
  protocol: 'wss',
  transport: 'websocket',
  method: 'GET',
  hostByRegion: Object.freeze({ global: 'api.openai.com' }),
  path: '/v1/realtime',
  regionScoped: true,
  workspaceScoped: false,
  confirmed: true
});
const MAX_INSTRUCTION_LENGTH = 1000;
const DEFAULT_TTS_INSTRUCTION = 'Read the supplied text aloud exactly as written.';
const MIN_SPEED = 0.25;
const MAX_SPEED = 1.5;
const DEFAULT_SPEED = 1;
const OUTPUT_SAMPLE_RATE = 24000;
const OUTPUT_CHANNELS = 1;

const SUPPORTED_REGIONS = Object.freeze(['global']);
const MODEL_DEFS = Object.freeze([
  Object.freeze({ modelId: 'gpt-realtime-2.1-mini', displayName: 'GPT-Realtime-2.1 mini', lifecycle: 'current' })
]);
const MODEL_IDS = Object.freeze(MODEL_DEFS.map(function (m) { return m.modelId; }));
const DEFAULT_MODEL_ID = 'gpt-realtime-2.1-mini';

const SUPPORTED_FORMATS = Object.freeze(['wav', 'pcm']);
const SUPPORTED_SAMPLE_RATES = Object.freeze([OUTPUT_SAMPLE_RATE]);

// Official built-in Realtime voices verified from OpenAI documentation.
// Stable wire IDs with clear display names; no voices are invented here.
const VOICE_DEFS = Object.freeze([
  Object.freeze({ voiceId: 'alloy', displayName: 'Alloy', language: 'multi' }),
  Object.freeze({ voiceId: 'ash', displayName: 'Ash', language: 'multi' }),
  Object.freeze({ voiceId: 'ballad', displayName: 'Ballad', language: 'multi' }),
  Object.freeze({ voiceId: 'coral', displayName: 'Coral', language: 'multi' }),
  Object.freeze({ voiceId: 'echo', displayName: 'Echo', language: 'multi' }),
  Object.freeze({ voiceId: 'sage', displayName: 'Sage', language: 'multi' }),
  Object.freeze({ voiceId: 'shimmer', displayName: 'Shimmer', language: 'multi' }),
  Object.freeze({ voiceId: 'verse', displayName: 'Verse', language: 'multi' }),
  Object.freeze({ voiceId: 'marin', displayName: 'Marin', language: 'multi' }),
  Object.freeze({ voiceId: 'cedar', displayName: 'Cedar', language: 'multi' })
]);
const VOICE_IDS = Object.freeze(VOICE_DEFS.map(function (v) { return v.voiceId; }));

const DEFAULT_CONFIG = Object.freeze({
  region: 'global',
  workspaceId: '',
  modelId: DEFAULT_MODEL_ID,
  voiceId: 'marin',
  format: 'wav',
  sampleRate: OUTPUT_SAMPLE_RATE,
  speed: DEFAULT_SPEED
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
  asyncJobs: false,
  cancel: true,
  languageHints: false,
  voiceExpiry: false
});

const VENDOR_ERROR_MAP = Object.freeze({
  invalid_api_key: VOICE_ERROR_CODES.AUTH_FAILED,
  authentication_error: VOICE_ERROR_CODES.AUTH_FAILED,
  invalid_organization: VOICE_ERROR_CODES.AUTH_FAILED,
  insufficient_quota: VOICE_ERROR_CODES.QUOTA_EXHAUSTED,
  billing_hard_limit_reached: VOICE_ERROR_CODES.BILLING_REQUIRED,
  billing_limit_reached: VOICE_ERROR_CODES.BILLING_REQUIRED,
  rate_limit_exceeded: VOICE_ERROR_CODES.RATE_LIMITED,
  rate_limit_error: VOICE_ERROR_CODES.RATE_LIMITED,
  invalid_request_error: VOICE_ERROR_CODES.INVALID_REQUEST,
  invalid_value: VOICE_ERROR_CODES.INVALID_REQUEST,
  model_not_found: VOICE_ERROR_CODES.INVALID_REQUEST,
  unsupported_model: VOICE_ERROR_CODES.INVALID_REQUEST,
  session_not_configured: VOICE_ERROR_CODES.INVALID_REQUEST,
  content_policy_violation: VOICE_ERROR_CODES.CONTENT_POLICY,
  content_filter: VOICE_ERROR_CODES.CONTENT_POLICY,
  server_error: VOICE_ERROR_CODES.SERVER_ERROR,
  internal_error: VOICE_ERROR_CODES.SERVER_ERROR,
  service_unavailable: VOICE_ERROR_CODES.SERVER_ERROR,
  request_timeout: VOICE_ERROR_CODES.TIMEOUT
});

const CONFIG_FIELDS = Object.freeze([
  'region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'speed', 'instruction'
]);

function isSecretFieldName(field) {
  return kit.isSecretFieldName(field);
}

function getCredentialBindingMismatch(binding, config) {
  return kit.getCredentialBindingMismatch(binding, config);
}

function buildEndpoint(modelId) {
  return REALTIME_BASE_URL + '?model=' + encodeURIComponent(modelId);
}

function validateOpenaiGptConfig(input) {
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
  if (sampleRate !== OUTPUT_SAMPLE_RATE) {
    errors.push({ field: 'sampleRate', message: 'must be 24000' });
  } else value.sampleRate = sampleRate;
  const speed = input.speed === undefined ? DEFAULT_CONFIG.speed : input.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < MIN_SPEED || speed > MAX_SPEED) {
    errors.push({ field: 'speed', message: 'must be a number between ' + MIN_SPEED + ' and ' + MAX_SPEED });
  } else value.speed = speed;
  if (input.instruction !== undefined) {
    if (typeof input.instruction !== 'string') errors.push({ field: 'instruction', message: 'must be a string' });
    else if (input.instruction.length > MAX_INSTRUCTION_LENGTH) {
      errors.push({ field: 'instruction', message: 'must be at most ' + MAX_INSTRUCTION_LENGTH + ' characters' });
    } else if (input.instruction.trim()) value.instruction = input.instruction;
  }
  return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
}

function assertOpenaiGptConfig(input) {
  return kit.assertConfig(PROVIDER_ID, 'OpenAI GPT', validateOpenaiGptConfig, input);
}

function _rejectUnsupported(req) {
  if (req.pitch !== undefined || req.volume !== undefined) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'OpenAI GPT TTS does not support pitch or volume parameters',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'parameter-unsupported'
    });
  }
  if (req.ssml === true) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'OpenAI GPT TTS does not declare SSML support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'ssml-unsupported'
    });
  }
  if (req.timestamps && req.timestamps !== 'none') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'OpenAI GPT TTS does not declare timestamp support',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'timestamps-unsupported'
    });
  }
  if (req.style && typeof req.style === 'object' && Object.keys(req.style).length > 0) {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'OpenAI GPT TTS does not support style objects',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'style-unsupported'
    });
  }
  if (req.language !== undefined && req.language !== '') {
    throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
      message: 'OpenAI GPT TTS does not accept a language parameter',
      stage: 'validate', providerId: PROVIDER_ID, providerCode: 'language-unsupported'
    });
  }
}

function buildSessionUpdate(validated) {
  const session = {
    type: 'realtime',
    output_modalities: ['audio'],
    audio: {
      output: {
        format: { type: 'audio/pcm', rate: OUTPUT_SAMPLE_RATE },
        voice: validated.voiceId,
        speed: validated.speed
      }
    }
  };
  session.instructions = validated.instruction || DEFAULT_TTS_INSTRUCTION;
  return { type: 'session.update', session: session };
}

function buildConversationItemEvent(text) {
  return {
    type: 'conversation.item.create',
    item: {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: text }]
    }
  };
}

function buildResponseCreateEvent() {
  return { type: 'response.create', response: { output_modalities: ['audio'] } };
}

function mapServerError(errorObj, opts) {
  const o = opts || {};
  const providerId = PROVIDER_ID;
  const secret = o.secret || '';
  const eo = errorObj && typeof errorObj === 'object' ? errorObj : {};
  const code = eo.code === undefined || eo.code === null || String(eo.code).trim() === ''
    ? null : String(eo.code).trim().slice(0, 128);
  const type = eo.type === undefined || eo.type === null || String(eo.type).trim() === ''
    ? null : String(eo.type).trim().slice(0, 128);
  let message = typeof eo.message === 'string' && eo.message.trim()
    ? eo.message.trim().slice(0, 500) : undefined;
  if (message && secret) message = kit.redactSecretText(message, secret);
  const requestId = typeof eo.event_id === 'string' && eo.event_id.trim()
    ? eo.event_id.trim().slice(0, 128) : (o.requestId || null);
  const lookup = code && Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, code)
    ? code : (type && Object.prototype.hasOwnProperty.call(VENDOR_ERROR_MAP, type) ? type : null);
  if (lookup) {
    const vendorCodeMap = {};
    vendorCodeMap[lookup] = VENDOR_ERROR_MAP[lookup];
    return mapProviderError({
      providerCode: code || lookup,
      vendorCodeMap: vendorCodeMap,
      providerId: providerId,
      stage: o.stage || 'response',
      requestId: requestId,
      message: message
    });
  }
  if (type === 'server_error') {
    return createVoiceError(VOICE_ERROR_CODES.SERVER_ERROR, {
      message: message || 'OpenAI GPT Realtime API server error',
      stage: o.stage || 'response', providerId: providerId,
      providerCode: code || type, requestId: requestId
    });
  }
  if (type === 'invalid_request_error') {
    return createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: message || 'OpenAI GPT Realtime API rejected the request',
      stage: o.stage || 'response', providerId: providerId,
      providerCode: code || type, requestId: requestId
    });
  }
  if (type === 'authentication_error') {
    return createVoiceError(VOICE_ERROR_CODES.AUTH_FAILED, {
      message: message || 'OpenAI GPT authentication failed',
      stage: o.stage || 'response', providerId: providerId,
      providerCode: code || type, requestId: requestId
    });
  }
  if (type === 'rate_limit_error') {
    return createVoiceError(VOICE_ERROR_CODES.RATE_LIMITED, {
      message: message || 'OpenAI GPT rate limit reached',
      stage: o.stage || 'response', providerId: providerId,
      providerCode: code || type, requestId: requestId
    });
  }
  return createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
    message: message || 'OpenAI GPT Realtime API returned an error',
    stage: o.stage || 'response', providerId: providerId,
    providerCode: code || type, requestId: requestId
  });
}

function mapUsage(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const pairs = [
    ['inputTokens', raw.input_tokens],
    ['outputTokens', raw.output_tokens],
    ['totalTokens', raw.total_tokens]
  ];
  for (const pair of pairs) {
    if (typeof pair[1] === 'number' && Number.isFinite(pair[1]) && pair[1] >= 0) out[pair[0]] = pair[1];
  }
  return out;
}

function createOpenaiGptTtsProvider(options) {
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
      if (req.providerId !== PROVIDER_ID) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'providerId must be ' + PROVIDER_ID, stage: 'validate', providerId: PROVIDER_ID
        });
      }
      if (MODEL_IDS.indexOf(req.modelId) < 0) {
        throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: 'Unsupported OpenAI GPT TTS model: ' + req.modelId,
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
      if (req.rate !== undefined) effectiveInput.speed = req.rate;
      if (req.instruction !== undefined && req.instruction.trim()) effectiveInput.instruction = req.instruction;
      const validated = assertOpenaiGptConfig(effectiveInput);
      contracts.assertCapabilityRequirements(CAPABILITIES, {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        format: validated.format,
        sampleRate: validated.sampleRate
      });

      const apiKey = await kit.assertCredentials({
        providerId: PROVIDER_ID, label: 'OpenAI GPT', credentialStore: credentialStore,
        binding: binding, config: validated
      });

      const timeoutMs = c.timeoutMs > 0 ? c.timeoutMs : defaultTimeoutMs;
      const url = buildEndpoint(validated.modelId);

      return await new Promise(function (resolve, reject) {
        let settled = false;
        let phase = 'connecting';
        let ws = null;
        let timer = null;
        let audioChunks = [];
        let audioBytes = 0;
        let audioChunkCount = 0;
        let outputAudioDone = false;
        let sessionUpdated = false;
        let responseCreated = false;
        let responseId = null;
        let usage = {};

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

        function toProviderError(err) {
          let e = err;
          if (!isVoiceError(e)) {
            e = classifyThrownError(e, {
              signal: signal,
              stage: (phase === 'connecting' || phase === 'awaiting_session_updated') ? 'request' : 'response',
              providerId: PROVIDER_ID
            });
          }
          if (e && e.providerId !== PROVIDER_ID) {
            e = createVoiceError(e.code, {
              stage: e.stage || 'response',
              providerId: PROVIDER_ID,
              providerStatus: e.providerStatus,
              providerCode: e.providerCode,
              requestId: e.requestId || responseId,
              traceId: e.traceId,
              originalCode: e.originalCode,
              retryAfterMs: e.retryAfterMs,
              message: e.message,
              retryable: e.retryable
            });
          } else if (e && !e.providerId) {
            e.providerId = PROVIDER_ID;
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
              message: 'OpenAI GPT synthesis failed after audio output started',
              stage: out.stage || 'response',
              providerId: PROVIDER_ID,
              providerStatus: out.providerStatus,
              providerCode: out.providerCode,
              requestId: out.requestId || responseId,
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
            const pcm = Buffer.concat(audioChunks);
            if (pcm.length === 0) {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'OpenAI GPT returned no audio output',
                stage: 'complete', providerId: PROVIDER_ID,
                providerCode: 'invalid-audio-result', requestId: responseId
              });
            }
            if (pcm.length % 2 !== 0) {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'OpenAI GPT returned incomplete 16-bit PCM audio',
                stage: 'complete', providerId: PROVIDER_ID,
                providerCode: 'invalid-audio-result', requestId: responseId
              });
            }
            let buffer = pcm;
            const providerMeta = {
              transport: 'websocket',
              api: 'realtime',
              apiVersion: 'ga',
              responseId: responseId || null,
              responseStatus: 'completed',
              outputAudioFormat: 'audio/pcm',
              outputSampleRate: OUTPUT_SAMPLE_RATE,
              audioChunkCount: audioChunkCount,
              outputAudioDone: outputAudioDone
            };
            if (validated.format === 'wav') {
              buffer = kit.wrapPcmToWav(pcm, OUTPUT_SAMPLE_RATE, OUTPUT_CHANNELS);
              providerMeta.wrappedAsWav = true;
              providerMeta.sourcePcmWrappedAsWav = true;
            }
            const result = kit.finalizeAudioResult({
              providerId: PROVIDER_ID,
              label: 'OpenAI GPT',
              modelId: validated.modelId,
              voiceId: validated.voiceId,
              requestedFormat: validated.format,
              sampleRate: OUTPUT_SAMPLE_RATE,
              channels: OUTPUT_CHANNELS,
              buffer: buffer,
              usage: usage,
              requestId: responseId,
              providerMeta: providerMeta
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
                message: 'OpenAI GPT WebSocket is not available',
                stage: 'request', providerId: PROVIDER_ID, providerCode: 'websocket-unavailable'
              });
            }
            ws.send(JSON.stringify(event));
          } catch (e) {
            settleError(isVoiceError(e) ? e : createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
              message: 'Failed to send event to OpenAI GPT Realtime API',
              stage: 'request', providerId: PROVIDER_ID, providerCode: 'websocket-send-failed'
            }));
          }
        }

        function onAbort() {
          settleError(createVoiceError(VOICE_ERROR_CODES.CANCELLED, {
            stage: phase === 'connecting' ? 'request' : 'response',
            providerId: PROVIDER_ID
          }), { preserveCode: true });
        }

        function handleServerError(ev) {
          const eo = ev && typeof ev.error === 'object' && ev.error ? ev.error : ev;
          settleError(mapServerError(eo, {
            secret: apiKey, stage: phase === 'connecting' ? 'request' : 'response', requestId: responseId
          }));
        }

        function handleResponseDone(ev) {
          const resp = ev && ev.response && typeof ev.response === 'object' ? ev.response : {};
          if (typeof resp.id === 'string' && resp.id.trim()) responseId = resp.id.trim().slice(0, 128);
          const status = typeof resp.status === 'string' ? resp.status : null;
          if (status !== 'completed') {
            if (status === 'failed') {
              const details = resp.status_details && typeof resp.status_details === 'object' ? resp.status_details : {};
              const eo = (details.error && typeof details.error === 'object') ? details.error : (resp.error || {});
              settleError(mapServerError(eo, { secret: apiKey, stage: 'response', requestId: responseId }));
              return;
            }
            const details = resp.status_details && typeof resp.status_details === 'object' ? resp.status_details : {};
            const reason = details.reason || details.type || null;
            const err = createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'OpenAI GPT response did not complete (status: ' + String(status || 'unknown') +
                (reason ? ', reason: ' + String(reason) : '') + ')',
              stage: 'response', providerId: PROVIDER_ID,
              providerCode: 'response-not-completed', requestId: responseId
            });
            settleError(err);
            return;
          }
          usage = mapUsage(resp.usage);
          settleSuccess();
        }

        function handleAudioDelta(ev) {
          if (ev.delta === undefined || ev.delta === null || ev.delta === '') return;
          if (typeof ev.delta !== 'string') {
            settleError(createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: 'OpenAI GPT returned a non-string audio delta',
              stage: 'response', providerId: PROVIDER_ID,
              providerCode: 'invalid-audio-delta', requestId: responseId
            }));
            return;
          }
          let bytes;
          try {
            bytes = kit.decodeBase64Strict(ev.delta, PROVIDER_ID, 'OpenAI GPT', responseId);
          } catch (e) {
            settleError(e);
            return;
          }
          if (bytes.length === 0) return;
          audioChunks.push(bytes);
          audioBytes += bytes.length;
          audioChunkCount++;
          phase = 'receiving_response';
        }

        function onOpen() {
          if (settled) return;
          phase = 'awaiting_session_updated';
          sendEvent(buildSessionUpdate(validated));
        }

        function onMessage(raw) {
          if (settled) return;
          try {
            let text;
            if (typeof raw === 'string') text = raw;
            else if (Buffer.isBuffer(raw)) text = raw.toString('utf8');
            else {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'OpenAI GPT returned a non-text WebSocket message',
                stage: 'response', providerId: PROVIDER_ID, providerCode: 'invalid-ws-message'
              });
            }
            let ev;
            try {
              ev = JSON.parse(text);
            } catch (_e) {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'OpenAI GPT Realtime API returned invalid JSON',
                stage: 'response', providerId: PROVIDER_ID, providerCode: 'invalid-json', requestId: responseId
              });
            }
            if (!ev || typeof ev !== 'object' || Array.isArray(ev) || typeof ev.type !== 'string' || !ev.type) {
              throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                message: 'OpenAI GPT Realtime API returned an invalid event',
                stage: 'response', providerId: PROVIDER_ID, providerCode: 'invalid-event', requestId: responseId
              });
            }
            const type = ev.type;
            if (type === 'error') {
              handleServerError(ev);
              return;
            }
            if (type === 'session.updated') {
              if (!sessionUpdated) {
                sessionUpdated = true;
                phase = 'awaiting_response';
                sendEvent(buildConversationItemEvent(req.text));
                if (settled) return;
                sendEvent(buildResponseCreateEvent());
              }
              return;
            }
            if (type === 'response.created') {
              responseCreated = true;
              phase = 'receiving_response';
              const rid = ev.response && typeof ev.response.id === 'string' ? ev.response.id.trim() : '';
              if (rid) responseId = rid.slice(0, 128);
              return;
            }
            if (type === 'response.output_audio.delta') {
              if (phase !== 'awaiting_response' && phase !== 'receiving_response') {
                throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
                  message: 'OpenAI GPT audio delta arrived before the session was ready',
                  stage: 'response', providerId: PROVIDER_ID, providerCode: 'unexpected-audio-delta', requestId: responseId
                });
              }
              handleAudioDelta(ev);
              return;
            }
            if (type === 'response.output_audio.done') {
              outputAudioDone = true;
              return;
            }
            if (type === 'response.done') {
              handleResponseDone(ev);
              return;
            }
            if (type === 'session.created' || type === 'response.output_audio_transcript.delta' ||
                type === 'response.output_audio_transcript.done' || type === 'rate_limits.updated' ||
                type === 'conversation.item.created' || type === 'conversation.item.added' ||
                type === 'conversation.item.done' || type === 'response.output_item.added' ||
                type === 'response.output_item.done' || type === 'response.content_part.added' ||
                type === 'response.content_part.done') {
              return;
            }
            // Unknown/newer server events are ignored for forward compatibility.
          } catch (e) {
            settleError(e);
          }
        }

        function mapWsError(err) {
          if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
            return createVoiceError(VOICE_ERROR_CODES.CANCELLED, {
              stage: phase === 'connecting' ? 'request' : 'response', providerId: PROVIDER_ID
            });
          }
          if (err && typeof err.httpStatus === 'number') {
            try {
              return kit.errorFromResponse({
                providerId: PROVIDER_ID,
                label: 'OpenAI GPT',
                stage: phase === 'connecting' ? 'request' : 'response',
                response: {
                  statusCode: err.httpStatus,
                  headers: err.headers || {},
                  body: err.body || Buffer.alloc(0)
                },
                vendorCodeMap: VENDOR_ERROR_MAP,
                secret: apiKey,
                requestId: responseId
              });
            } catch (_e) { /* fall through */ }
          }
          if (err && (err.code === 'WS_HANDSHAKE_INVALID' || err.code === 'WS_PROTOCOL_ERROR' ||
              err.code === 'WS_MESSAGE_TOO_LARGE' || err.code === 'WS_FRAME_TOO_LARGE' ||
              err.code === 'WS_INVALID_URL' || err.code === 'WS_HANDSHAKE_REJECTED' ||
              err.code === 'WS_NOT_OPEN' || err.code === 'WS_WRITE_FAILED')) {
            return createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: err.code === 'WS_HANDSHAKE_INVALID'
                ? 'OpenAI GPT WebSocket handshake was rejected'
                : 'OpenAI GPT WebSocket protocol error',
              stage: phase === 'connecting' ? 'request' : 'response',
              providerId: PROVIDER_ID,
              providerCode: err.code.toLowerCase().replace(/_/g, '-')
            });
          }
          if (err && err.code === 'ETIMEDOUT') {
            return createVoiceError(VOICE_ERROR_CODES.TIMEOUT, {
              stage: phase === 'connecting' ? 'request' : 'response', providerId: PROVIDER_ID
            });
          }
          return classifyThrownError(err, {
            signal: signal,
            stage: phase === 'connecting' ? 'request' : 'response',
            providerId: PROVIDER_ID
          });
        }

        function onClose(code, reason) {
          if (settled) return;
          const c = typeof code === 'number' ? code : 1006;
          let safeReason = typeof reason === 'string' ? reason.slice(0, 200) : '';
          if (safeReason) safeReason = kit.redactSecretText(safeReason, apiKey);
          const msg = 'OpenAI GPT WebSocket closed before the response completed' +
            (safeReason ? ': ' + safeReason : '');
          let err;
          if (c === 1011 || c === 1012 || c === 1013) {
            err = createVoiceError(VOICE_ERROR_CODES.SERVER_ERROR, {
              message: msg, stage: 'response', providerId: PROVIDER_ID, providerCode: 'connection-closed-early'
            });
          } else if (c === 1000 || c === 1001 || c === 1005) {
            err = createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
              message: msg, stage: 'response', providerId: PROVIDER_ID, providerCode: 'connection-closed-early'
            });
          } else {
            err = createVoiceError(VOICE_ERROR_CODES.NETWORK_ERROR, {
              message: msg, stage: 'response', providerId: PROVIDER_ID, providerCode: 'connection-closed-early'
            });
          }
          settleError(err);
        }

        function onError(err) {
          if (settled) return;
          if (signal && signal.aborted) {
            settleError(createVoiceError(VOICE_ERROR_CODES.CANCELLED, {
              stage: phase === 'connecting' ? 'request' : 'response', providerId: PROVIDER_ID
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
              stage: (phase === 'connecting' || phase === 'awaiting_session_updated') ? 'request' : 'response',
              providerId: PROVIDER_ID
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
            message: 'OpenAI GPT WebSocket factory returned an invalid connection',
            stage: 'request', providerId: PROVIDER_ID, providerCode: 'invalid-websocket'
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
    id: PROVIDER_ID,
    displayName: 'OpenAI GPT',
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
  displayName: 'OpenAI GPT',
  kind: KIND_ONLINE,
  providerKind: KIND_ONLINE,
  isLocal: false,
  authModes: Object.freeze(['api-key']),
  workflow: contracts.WORKFLOW.CONTENT_TTS,
  capabilities: Object.freeze([
    Object.freeze({ id: 'tts:openai-gpt.content', mode: 'managed' })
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
  REALTIME_BASE_URL: REALTIME_BASE_URL,
  MAX_INSTRUCTION_LENGTH: MAX_INSTRUCTION_LENGTH,
  DEFAULT_TTS_INSTRUCTION: DEFAULT_TTS_INSTRUCTION,
  MIN_SPEED: MIN_SPEED,
  MAX_SPEED: MAX_SPEED,
  DEFAULT_SPEED: DEFAULT_SPEED,
  OUTPUT_SAMPLE_RATE: OUTPUT_SAMPLE_RATE,
  OUTPUT_CHANNELS: OUTPUT_CHANNELS,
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
  buildSessionUpdate: buildSessionUpdate,
  buildConversationItemEvent: buildConversationItemEvent,
  buildResponseCreateEvent: buildResponseCreateEvent,
  validateOpenaiGptConfig: validateOpenaiGptConfig,
  assertOpenaiGptConfig: assertOpenaiGptConfig,
  createOpenaiGptTtsProvider: createOpenaiGptTtsProvider,
  OpenaiGptTtsProvider: createOpenaiGptTtsProvider
};
