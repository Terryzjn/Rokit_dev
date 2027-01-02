'use strict';

// Shared helpers for Rokit online TTS providers added in the provider expansion.
// Keeps credential handling, error mapping, PCM->WAV wrapping and result
// validation identical across providers. No provider-specific secrets are
// logged or embedded in errors.

const contracts = require('../contracts');
const voiceErrors = require('../errors');
const { detectAudioFormat } = require('../audio-result-store');

const {
  VOICE_ERROR_CODES,
  createVoiceError,
  isVoiceError,
  mapHttpStatus,
  mapProviderError
} = voiceErrors;

const SECRET_FIELD_RE = /^(api[-_]?key|secret|token|access[-_]?token|authorization|bearer|password|credential|credentials|key|dashscope[-_]?api[-_]?key|x[-_]?api[-_]?key|goog[-_]?api[-_]?key)$/i;

function isSecretFieldName(field) {
  return SECRET_FIELD_RE.test(String(field || ''));
}

function redactSecretText(text, secret) {
  if (typeof text !== 'string' || !text) return text;
  if (typeof secret !== 'string' || secret.length < 4) return text;
  return text.split(secret).join('[REDACTED]');
}

function getCredentialBindingMismatch(binding, config) {
  if (!config || typeof config !== 'object') return 'invalid-config';
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return 'missing-binding';
  if (typeof binding.workspaceId !== 'string' || typeof binding.region !== 'string') return 'missing-binding';
  if (binding.workspaceId !== (config.workspaceId || '')) return 'workspace-mismatch';
  if (binding.region !== config.region) return 'region-mismatch';
  return null;
}

function makeConfigError(providerId, label, errors) {
  const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
    message: 'Invalid ' + label + ' provider configuration: ' + errors.map(function (e) {
      return e.field + ' ' + e.message;
    }).join('; '),
    stage: 'validate',
    providerId: providerId,
    providerCode: 'invalid-config'
  });
  err.errors = errors;
  return err;
}

function assertConfig(providerId, label, validateFn, input) {
  const res = validateFn(input);
  if (res.ok) return res.value;
  throw makeConfigError(providerId, label, res.errors);
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return null;
  const target = String(name).toLowerCase();
  for (const k of Object.keys(headers)) {
    if (String(k).toLowerCase() === target) return headers[k];
  }
  return null;
}

async function assertCredentials(opts) {
  const o = opts || {};
  const providerId = o.providerId;
  const label = o.label || providerId;
  const credentialStore = o.credentialStore;
  if (!credentialStore || typeof credentialStore.getApiKey !== 'function') {
    throw createVoiceError(VOICE_ERROR_CODES.AUTH_REQUIRED, {
      message: label + ' credential store is not configured',
      stage: 'credentials',
      providerId: providerId,
      providerCode: 'credential-store-missing'
    });
  }
  const apiKey = await credentialStore.getApiKey(providerId);
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw createVoiceError(VOICE_ERROR_CODES.AUTH_REQUIRED, {
      message: label + ' API Key is not configured',
      stage: 'credentials',
      providerId: providerId,
      providerCode: 'api-key-missing'
    });
  }
  if (o.binding !== null && o.binding !== undefined) {
    const mismatch = getCredentialBindingMismatch(o.binding, o.config);
    if (mismatch) {
      throw createVoiceError(VOICE_ERROR_CODES.AUTH_FAILED, {
        message: 'Stored ' + label + ' credential is bound to a different workspace or region; re-save the API Key for this configuration',
        stage: 'credentials',
        providerId: providerId,
        providerCode: 'credential-binding-mismatch'
      });
    }
  }
  return apiKey.trim();
}

function wrapPcmToWav(pcm, sampleRate, channels) {
  const sr = Number.isInteger(sampleRate) && sampleRate > 0 ? sampleRate : 24000;
  const ch = Number.isInteger(channels) && channels > 0 ? channels : 1;
  const data = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || []);
  const header = Buffer.alloc(44);
  const byteRate = sr * ch * 2;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(ch, 22);
  header.writeUInt32LE(sr, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(ch * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function normalizeFormatName(format) {
  const f = String(format || '').toLowerCase();
  if (f === 'ogg_opus' || f === 'ogg-opus' || f === 'ogg') return 'opus';
  return f;
}

function normalizeUsage(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of Object.keys(raw)) {
    const v = raw[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[key] = v;
  }
  return out;
}

function finalizeAudioResult(opts) {
  const o = opts || {};
  const providerId = o.providerId;
  const label = o.label || providerId;
  const requestId = o.requestId || null;
  let buffer = o.buffer;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: label + ' audio is empty',
      stage: 'complete',
      providerId: providerId,
      providerCode: 'invalid-audio-result',
      requestId: requestId
    });
  }
  const requestedFormat = String(o.requestedFormat || 'wav').toLowerCase();
  let wrapped = false;
  let sampleRate = Number.isInteger(o.sampleRate) && o.sampleRate > 0 ? o.sampleRate : 0;
  let channels = Number.isInteger(o.channels) && o.channels > 0 ? o.channels : 1;
  if (requestedFormat === 'pcm') {
    if (!sampleRate) sampleRate = 24000;
    buffer = wrapPcmToWav(buffer, sampleRate, channels);
    wrapped = true;
  }
  if (buffer.length > contracts.MAX_INLINE_BUFFER_BYTES) {
    const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: label + ' audio result exceeds the 25 MB inline limit',
      stage: 'complete',
      providerId: providerId,
      providerCode: 'audio-too-large',
      requestId: requestId
    });
    err.audioBytes = buffer.length;
    throw err;
  }
  const detected = detectAudioFormat(buffer);
  const expected = normalizeFormatName(requestedFormat);
  let resultFormat = expected;
  if (wrapped) resultFormat = 'wav';
  if (!detected) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: label + ' audio bytes are not a recognized audio container',
      stage: 'complete',
      providerId: providerId,
      providerCode: 'invalid-audio-content',
      requestId: requestId
    });
  }
  if (!wrapped && detected.format !== expected) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: label + ' audio bytes do not match the requested format',
      stage: 'complete',
      providerId: providerId,
      providerCode: 'audio-format-mismatch',
      requestId: requestId
    });
  }
  if (wrapped && detected.format !== 'wav') {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: label + ' wrapped PCM audio is invalid',
      stage: 'complete',
      providerId: providerId,
      providerCode: 'invalid-audio-content',
      requestId: requestId
    });
  }
  const meta = detected.metadata || {};
  const metaSr = Number.isInteger(meta.sampleRate) && meta.sampleRate > 0 ? meta.sampleRate : 0;
  const metaCh = Number.isInteger(meta.channels) && meta.channels > 0 ? meta.channels : 0;
  if (wrapped) {
    if (!sampleRate) sampleRate = metaSr || 24000;
    if (!channels) channels = metaCh || 1;
  } else {
    sampleRate = metaSr || sampleRate;
    channels = metaCh || channels;
  }
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || !Number.isInteger(channels) || channels <= 0) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: label + ' unable to determine audio sample rate/channels',
      stage: 'complete',
      providerId: providerId,
      providerCode: 'invalid-audio-metadata',
      requestId: requestId
    });
  }
  let durationMs = typeof o.durationMs === 'number' && Number.isFinite(o.durationMs) && o.durationMs > 0
    ? o.durationMs
    : (typeof meta.durationMs === 'number' && meta.durationMs > 0 ? meta.durationMs : 0);
  if (!durationMs && wrapped) {
    const frames = buffer.length > 44 ? (buffer.length - 44) / (channels * 2) : 0;
    durationMs = frames > 0 ? Math.max(1, Math.round(frames / sampleRate * 1000)) : 0;
  }
  const audio = {
    kind: 'buffer',
    mime: detected.mime,
    format: detected.format,
    sampleRate: sampleRate,
    channels: channels,
    buffer: buffer
  };
  if (durationMs > 0) audio.durationMs = durationMs;
  const providerMeta = Object.assign({}, o.providerMeta || {}, {
    requestedFormat: requestedFormat,
    pcmWrappedAsWav: wrapped || undefined
  });
  if (o.providerMeta && o.providerMeta.traceId === undefined && o.traceId) providerMeta.traceId = o.traceId;
  const result = {
    status: 'complete',
    providerId: providerId,
    modelId: o.modelId,
    voiceId: o.voiceId,
    audio: audio,
    usage: normalizeUsage(o.usage),
    warnings: [],
    providerMeta: providerMeta
  };
  if (requestId) result.providerRequestId = requestId;
  contracts.assertVoiceAudioResult(result);
  return result;
}

function parseJsonResponse(response, providerId, label, stage) {
  let text;
  try {
    text = Buffer.isBuffer(response && response.body)
      ? response.body.toString('utf8')
      : String((response && response.body) || '');
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not object');
    }
    return parsed;
  } catch (_e) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: label + ' API returned invalid JSON',
      stage: stage || 'response',
      providerId: providerId,
      providerCode: 'invalid-json'
    });
  }
}

function errorFromResponse(opts) {
  const o = opts || {};
  const providerId = o.providerId;
  const stage = o.stage || 'request';
  const status = o.response && typeof o.response.statusCode === 'number' ? o.response.statusCode : undefined;
  let providerCode = o.providerCode || null;
  let requestId = o.requestId || null;
  let vendorMessage = null;
  try {
    if (o.response && o.response.body) {
      const text = Buffer.isBuffer(o.response.body) ? o.response.body.toString('utf8') : String(o.response.body);
      if (text.length <= 64 * 1024) {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') {
          const candidates = [parsed.code, parsed.error_code, parsed.error && parsed.error.status, parsed.error && parsed.error.type, parsed.error && parsed.error.code,
            parsed.base_resp && parsed.base_resp.status_code];
          for (const c of candidates) {
            if (c !== undefined && c !== null && String(c).trim() !== '') { providerCode = String(c).trim().slice(0, 128); break; }
          }
          const reqCandidates = [parsed.request_id, parsed.requestId, parsed.trace_id, parsed.id,
            parsed.error && parsed.error.request_id];
          for (const c of reqCandidates) {
            if (typeof c === 'string' && c.trim()) { requestId = c.trim().slice(0, 128); break; }
          }
          const msgCandidates = [parsed.message, parsed.error_description, parsed.error && parsed.error.message,
            parsed.base_resp && parsed.base_resp.status_msg];
          for (const c of msgCandidates) {
            if (typeof c === 'string' && c.trim()) { vendorMessage = c.trim().slice(0, 500); break; }
          }
        }
      }
    }
  } catch (_e) { /* ignore */ }
  if (vendorMessage && o.secret) vendorMessage = redactSecretText(vendorMessage, o.secret);
  const map = o.vendorCodeMap || {};
  if (providerCode && Object.prototype.hasOwnProperty.call(map, providerCode)) {
    const mapped = mapProviderError({
      providerCode: providerCode,
      vendorCodeMap: { [providerCode]: map[providerCode] },
      httpStatus: status,
      stage: stage,
      providerId: providerId,
      requestId: requestId,
      message: vendorMessage || undefined
    });
    mapped.providerStatus = status == null ? null : status;
    return mapped;
  }
  if (typeof status === 'number') {
    const mapped = mapHttpStatus(status, {
      stage: stage,
      providerId: providerId,
      providerCode: providerCode,
      requestId: requestId,
      message: vendorMessage || undefined
    });
    return mapped;
  }
  return createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
    message: vendorMessage || (o.label || providerId) + ' API returned an error',
    stage: stage,
    providerId: providerId,
    providerCode: providerCode,
    requestId: requestId
  });
}

function rethrowPreserving(providerId, err, ctx) {
  const c = ctx || {};
  if (!isVoiceError(err)) throw err;
  if (err.providerId === providerId) throw err;
  throw createVoiceError(err.code, {
    stage: err.stage || c.stage || 'request',
    providerId: providerId,
    providerStatus: err.providerStatus,
    providerCode: err.providerCode,
    requestId: err.requestId,
    traceId: err.traceId,
    originalCode: err.originalCode,
    retryAfterMs: err.retryAfterMs,
    message: err.message,
    retryable: err.retryable
  });
}

function decodeBase64Strict(raw, providerId, label, requestId) {
  const s = String(raw || '').replace(/\s+/g, '');
  if (!s || !/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 === 1) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: label + ' returned invalid base64 audio',
      stage: 'response',
      providerId: providerId,
      providerCode: 'invalid-base64-audio',
      requestId: requestId || null
    });
  }
  return Buffer.from(s, 'base64');
}

function decodeHexAudio(raw, providerId, label, requestId) {
  const s = String(raw || '').trim();
  if (!s || s.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(s)) {
    throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
      message: label + ' returned invalid hex audio',
      stage: 'response',
      providerId: providerId,
      providerCode: 'invalid-hex-audio',
      requestId: requestId || null
    });
  }
  return Buffer.from(s, 'hex');
}

module.exports = {
  SECRET_FIELD_RE: SECRET_FIELD_RE,
  isSecretFieldName: isSecretFieldName,
  redactSecretText: redactSecretText,
  getCredentialBindingMismatch: getCredentialBindingMismatch,
  makeConfigError: makeConfigError,
  assertConfig: assertConfig,
  headerValue: headerValue,
  assertCredentials: assertCredentials,
  wrapPcmToWav: wrapPcmToWav,
  normalizeFormatName: normalizeFormatName,
  normalizeUsage: normalizeUsage,
  finalizeAudioResult: finalizeAudioResult,
  parseJsonResponse: parseJsonResponse,
  errorFromResponse: errorFromResponse,
  rethrowPreserving: rethrowPreserving,
  decodeBase64Strict: decodeBase64Strict,
  decodeHexAudio: decodeHexAudio
};
