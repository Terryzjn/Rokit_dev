'use strict';

// Rokit unified voice — Phase 1 LocalXttsProvider.
//
// Thin adapter over the existing voice-engine.js XTTS-v2 implementation.
// It does NOT reimplement, relocate or rewrite XTTS, and MUST remain a local
// provider (LOCAL_MODEL), never an online service (ONLINE_SERVICE).

const contracts = require('../contracts');
const voiceErrors = require('../errors');
const runtime = require('../runtime');

const PROVIDER_ID = 'local-xtts';
const MODEL_ID = 'xtts-v2';
const KIND_LOCAL = 'LOCAL_MODEL';
const DEFAULT_TIMEOUT_MS = 90000;

const {
  VOICE_ERROR_CODES,
  createVoiceError,
  isVoiceError,
  toVoiceErrorJSON,
  classifyThrownError
} = voiceErrors;

function _positiveNumber(v) {
  return (typeof v === 'number' && Number.isFinite(v) && v > 0) ? v : null;
}

// Parse a RIFF/WAVE header for real format metadata. Returns null when bytes
// are not a valid WAV container; we never fabricate audio metadata.
function inspectWavMetadata(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let offset = 12;
  let fmt = null;
  let dataBytes = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        byteRate: buf.readUInt32LE(body + 8),
        blockAlign: buf.readUInt16LE(body + 12),
        bitsPerSample: buf.readUInt16LE(body + 14)
      };
    } else if (id === 'data') {
      dataBytes = Math.min(size, buf.length - body);
    }
    if (size === 0xffffffff) break;
    offset = body + size + (size % 2);
  }
  if (!fmt || fmt.sampleRate <= 0 || fmt.channels <= 0 || dataBytes <= 0) return null;
  const bytesPerSecond = fmt.byteRate > 0
    ? fmt.byteRate
    : (fmt.sampleRate * fmt.channels * ((fmt.bitsPerSample || 16) / 8));
  const durationSec = bytesPerSecond > 0 ? dataBytes / bytesPerSecond : 0;
  const durationMs = durationSec > 0 ? Math.round(durationSec * 1000) : null;
  return {
    format: 'wav',
    mime: 'audio/wav',
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: fmt.bitsPerSample,
    dataBytes: dataBytes,
    durationMs: durationMs && durationMs > 0 ? durationMs : null
  };
}

function _legacyErrorCodeOf(errorText) {
  const s = String(errorText || '');
  const m = s.match(/^([A-Za-z][A-Za-z0-9-]*)/);
  return m ? m[1] : null;
}

// Map a legacy xtts-v2 failure (string or { ok:false, error, ... }) to a VoiceError.
function mapXttsError(input, opts) {
  const o = opts || {};
  if (isVoiceError(input)) return input;
  const legacy = (input && typeof input === 'object') ? input : { error: String(input == null ? '' : input) };
  const errorText = String(legacy.error || legacy.message || 'xtts-error');
  const codeToken = _legacyErrorCodeOf(errorText);
  let code;
  if (/^no-baseUrl\b/.test(errorText)) code = VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE;
  else if (/^ref-audio-too-small\b/.test(errorText)) code = VOICE_ERROR_CODES.INVALID_REQUEST;
  else if (/^ref-format-unrecognized\b/.test(errorText)) code = VOICE_ERROR_CODES.INVALID_REQUEST;
  else if (/^ref-invalid-ext\b/.test(errorText)) code = VOICE_ERROR_CODES.INVALID_REQUEST;
  else if (/^ref-needs-async-convert\b/.test(errorText)) code = VOICE_ERROR_CODES.INVALID_REQUEST;
  else if (/speaker_wav|参考音频/.test(errorText)) code = VOICE_ERROR_CODES.INVALID_REQUEST;
  else if (/^unknown-engine\b/.test(errorText) || /^engine-not-implemented\b/.test(errorText)) {
    code = VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY;
  } else if (/^timeout\b/.test(errorText)) code = VOICE_ERROR_CODES.TIMEOUT;
  else if (/request-error:.*(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE)/i.test(errorText)) {
    code = VOICE_ERROR_CODES.NETWORK_ERROR;
  } else if (/^xtts-no-endpoint-accepted-test-request\b/.test(errorText)) code = VOICE_ERROR_CODES.SERVER_ERROR;
  else if (/^xtts-exception\b/.test(errorText)) code = VOICE_ERROR_CODES.PROTOCOL_ERROR;
  else code = VOICE_ERROR_CODES.PROTOCOL_ERROR;

  const err = createVoiceError(code, {
    message: errorText,
    stage: o.stage || 'request',
    providerId: PROVIDER_ID,
    providerCode: codeToken,
    providerStatus: o.providerStatus == null ? null : o.providerStatus
  });
  err.modelId = MODEL_ID;
  err.legacyError = errorText;
  err.legacyResult = Object.assign({ ok: false }, legacy);
  return err;
}

function _unsupported(feature, required, actual) {
  const err = createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
    message: 'Local XTTS does not support ' + feature,
    stage: 'request',
    providerId: PROVIDER_ID,
    missing: [{ capability: feature, required: required, actual: actual }]
  });
  return err;
}

function createLocalXttsProvider(options) {
  const o = options || {};
  const deps = o.deps || {};
  const voiceEngine = deps.voiceEngine || o.voiceEngine || require('../../voice-engine');
  const resolveReferenceAudio = deps.resolveReferenceAudio || o.resolveReferenceAudio || null;
  const baseConfig = Object.assign({}, o.config || deps.config || {});
  const defaultTimeoutMs = _positiveNumber(o.timeoutMs) || DEFAULT_TIMEOUT_MS;

  if (!voiceEngine || typeof voiceEngine.testGenerate !== 'function' ||
      typeof voiceEngine.detectLocalAvailability !== 'function') {
    throw new TypeError('LocalXttsProvider requires voice-engine.js');
  }
  // XTTS is always the local engine. Guard against accidental online wiring.
  if (voiceEngine.KIND_LOCAL && voiceEngine.KIND_LOCAL !== KIND_LOCAL) {
    throw new TypeError('Unexpected voice-engine local kind: ' + voiceEngine.KIND_LOCAL);
  }

  const capabilities = {
    contentTts: true,
    realtimeConversation: false,
    formats: ['wav'],
    sampleRates: [22050], // 实测本地 XTTS /api/tts 返回 22050 Hz 单声道 16-bit WAV；以真实输出为准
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
    cancel: false,
    languageHints: true,
    voiceExpiry: false
  };

  const models = [{
    modelId: MODEL_ID,
    displayName: 'XTTS v2 (Local)',
    lifecycle: 'current',
    capabilities: Object.assign({}, capabilities)
  }];

  async function probe(config) {
    const cfg = Object.assign({}, baseConfig, config || {});
    const checkedAt = new Date().toISOString();
    try {
      const det = await voiceEngine.detectLocalAvailability(MODEL_ID, cfg);
      return Object.assign({}, det, {
        providerId: PROVIDER_ID,
        modelId: MODEL_ID,
        kind: KIND_LOCAL,
        providerKind: KIND_LOCAL
      });
    } catch (e) {
      const err = classifyThrownError(e, { stage: 'probe', providerId: PROVIDER_ID });
      return {
        ok: false,
        providerId: PROVIDER_ID,
        modelId: MODEL_ID,
        kind: KIND_LOCAL,
        providerKind: KIND_LOCAL,
        engineId: MODEL_ID,
        ready: false,
        connectionStatus: 'connection_failed',
        responseStatus: 'no_response',
        modelStatus: 'unknown',
        failureCode: 'probe-exception',
        failureReason: String((e && e.message) || e),
        actionableHint: '',
        checkedAt: checkedAt,
        error: toVoiceErrorJSON(err)
      };
    }
  }

  function createAdapter(adapterOptions) {
    const ao = adapterOptions || {};
    const adapterConfig = Object.assign({}, baseConfig, ao.config || {});
    const adapterTimeoutMs = _positiveNumber(ao.timeoutMs) || defaultTimeoutMs;
    const adapter = {
      synthesize: async function (request, ctx) {
        const c = ctx || {};
        const req = contracts.assertContentTtsRequest(request);
        const signal = c.signal || req.signal || null;

        if (req.providerId !== PROVIDER_ID) {
          throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: 'providerId must be ' + PROVIDER_ID,
            stage: 'validate',
            providerId: PROVIDER_ID
          });
        }
        if (req.modelId !== MODEL_ID) {
          const err = _unsupported('modelId', req.modelId, MODEL_ID);
          err.stage = 'validate';
          throw err;
        }
        if (signal && signal.aborted) {
          throw createVoiceError(VOICE_ERROR_CODES.CANCELLED, { stage: 'request', providerId: PROVIDER_ID });
        }

        const requirements = { workflow: contracts.WORKFLOW.CONTENT_TTS, format: req.format };
        if (req.sampleRate !== undefined) requirements.sampleRate = req.sampleRate;
        if (req.timestamps && req.timestamps !== 'none') requirements.timestamps = req.timestamps;
        if (req.ssml) requirements.ssml = true;
        if (req.rate !== undefined) requirements.rateControl = true;
        if (req.pitch !== undefined) requirements.pitchControl = true;
        contracts.assertCapabilityRequirements(capabilities, requirements);

        if (typeof req.instruction === 'string' && req.instruction.trim()) {
          throw _unsupported('instruction', true, false);
        }
        if (req.style && Object.keys(req.style).length > 0) {
          throw _unsupported('style', true, false);
        }
        if (req.volume !== undefined && req.volume !== 1) {
          throw _unsupported('volume', req.volume, 1);
        }

        let refBase64 = '';
        let refMime = '';
        if (req.meta) {
          if (typeof req.meta.refBase64 === 'string') refBase64 = req.meta.refBase64;
          if (typeof req.meta.refMime === 'string') refMime = req.meta.refMime;
        }
        if (!refBase64 && resolveReferenceAudio) {
          let resolved;
          try {
            resolved = await resolveReferenceAudio(req.voiceId, req);
          } catch (e) {
            throw classifyThrownError(e, { signal: signal, stage: 'prepare', providerId: PROVIDER_ID });
          }
          if (resolved && typeof resolved === 'object') {
            if (typeof resolved.refBase64 === 'string') refBase64 = resolved.refBase64;
            else if (typeof resolved.base64 === 'string') refBase64 = resolved.base64;
            if (!refMime) {
              if (typeof resolved.refMime === 'string') refMime = resolved.refMime;
              else if (typeof resolved.mime === 'string') refMime = resolved.mime;
            }
          }
        }

        const effectiveConfig = Object.assign({}, adapterConfig, c.providerConfig || {});
        const effectiveTimeoutMs = _positiveNumber(c.timeoutMs) || adapterTimeoutMs;
        const legacyPayload = {
          text: req.text,
          refBase64: String(refBase64 || ''),
          refMime: String(refMime || '')
        };
        if (typeof req.language === 'string' && req.language) legacyPayload.languageId = req.language;

        let r;
        try {
          r = await runtime.withTimeoutAndSignal(function () {
            return Promise.resolve().then(function () {
              return voiceEngine.testGenerate(MODEL_ID, effectiveConfig, legacyPayload);
            });
          }, {
            timeoutMs: effectiveTimeoutMs,
            signal: signal,
            stage: 'request',
            providerId: PROVIDER_ID
          });
        } catch (e) {
          throw classifyThrownError(e, { signal: signal, stage: 'request', providerId: PROVIDER_ID });
        }

        if (!r || r.ok !== true) {
          throw mapXttsError(r || { error: 'xtts-empty-response' }, { stage: 'request' });
        }
        const buf = Buffer.isBuffer(r.audio) ? r.audio : null;
        if (!buf || buf.length === 0) {
          const err = createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'XTTS returned success without an audio buffer',
            stage: 'complete',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-audio-result'
          });
          err.legacyError = 'invalid-audio-result';
          throw err;
        }
        if (buf.length > contracts.MAX_INLINE_BUFFER_BYTES) {
          const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: 'XTTS audio result exceeds the 25 MB inline limit',
            stage: 'complete',
            providerId: PROVIDER_ID,
            providerCode: 'audio-too-large'
          });
          err.audioBytes = buf.length;
          err.legacyError = 'audio-too-large:' + buf.length;
          throw err;
        }

        const wav = inspectWavMetadata(buf);
        if (!wav) {
          const err = createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
            message: 'XTTS returned audio that is not a valid WAV buffer',
            stage: 'complete',
            providerId: PROVIDER_ID,
            providerCode: 'invalid-audio-format'
          });
          err.legacyError = 'invalid-audio-format';
          throw err;
        }

        let durationMs = wav.durationMs;
        const reportedSec = (typeof r.durationSec === 'number' && Number.isFinite(r.durationSec) && r.durationSec > 0)
          ? r.durationSec : 0;
        const durationSec = reportedSec > 0 ? reportedSec : (durationMs ? durationMs / 1000 : 0);
        if (!durationMs && durationSec > 0) {
          const rounded = Math.round(durationSec * 1000);
          if (rounded > 0) durationMs = rounded;
        }

        const audio = {
          kind: 'buffer',
          mime: wav.mime,
          format: wav.format,
          sampleRate: wav.sampleRate,
          channels: wav.channels,
          buffer: buf
        };
        if (durationMs && durationMs > 0) audio.durationMs = durationMs;

        const result = {
          status: 'complete',
          providerId: req.providerId,
          modelId: MODEL_ID,
          voiceId: req.voiceId,
          audio: audio,
          usage: { characters: req.text.length },
          warnings: [],
          providerMeta: {
            engineId: MODEL_ID,
            languageId: r.languageId || '',
            refMime: r.refMime || refMime || '',
            refExt: r.refExt || '',
            refSampleRate: r.refSampleRate || 0,
            refChannels: r.refChannels || 0,
            durationSec: durationSec
          }
        };
        contracts.assertVoiceAudioResult(result);
        return result;
      }
    };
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
    displayName: 'XTTS v2 (Local)',
    kind: KIND_LOCAL,
    providerKind: KIND_LOCAL,
    engineId: MODEL_ID,
    isLocal: true,
    authModes: ['local-service'],
    capabilities: capabilities,
    models: models,
    probe: probe,
    detectLocalAvailability: probe,
    createContentAdapter: createAdapter
  };
  contracts.assertValidProvider(provider);
  return provider;
}

module.exports = {
  PROVIDER_ID: PROVIDER_ID,
  MODEL_ID: MODEL_ID,
  KIND_LOCAL: KIND_LOCAL,
  LocalXttsProvider: createLocalXttsProvider,
  createLocalXttsProvider: createLocalXttsProvider,
  mapXttsError: mapXttsError,
  inspectWavMetadata: inspectWavMetadata
};
