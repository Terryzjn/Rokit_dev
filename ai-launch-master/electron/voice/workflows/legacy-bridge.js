'use strict';

// Rokit unified voice — Phase 1 LegacyVoiceBridge.
// Keeps the existing voice-engine:'test-generate' IPC / renderer workflow
// working while routing XTTS through LocalXttsProvider + Phase 0 contracts.
//
// Legacy request:  { engineId, config, payload: { text, refBase64, refMime, languageId? } }
// Legacy result:   { ok, audio: Buffer, mime, durationSec, languageId, refMime, refExt,
//                    refSampleRate, refChannels } (same shape voiceEngine.testGenerate produced)
// Legacy IPC out:  { ok, mime, durationSec, audioBase64, audioBytes, ... } (25 MB guard preserved)

const contracts = require('../contracts');
const { VOICE_ERROR_CODES, createVoiceError, isVoiceError } = require('../errors');
const { PROVIDER_ID, MODEL_ID, createLocalXttsProvider } = require('../providers/local-xtts');
const registryModule = require('../registry');

function createLegacyVoiceBridge(options) {
  const o = options || {};
  let provider = o.provider || null;
  if (!provider && o.registry && typeof o.registry.getProvider === 'function') {
    provider = o.registry.getProvider(PROVIDER_ID);
  }
  if (!provider && o.voiceEngine) {
    provider = createLocalXttsProvider({
      deps: {
        voiceEngine: o.voiceEngine,
        resolveReferenceAudio: o.resolveReferenceAudio || null
      },
      config: o.config,
      timeoutMs: o.timeoutMs
    });
  }
  if (!provider) {
    provider = registryModule.getDefaultRegistry().getProvider(PROVIDER_ID);
  }
  if (!provider) {
    throw new TypeError('LegacyVoiceBridge requires the local XTTS provider');
  }

  function toContentTtsRequest(legacyInput, extra) {
    const l = legacyInput || {};
    const engineId = l.engineId == null ? '' : String(l.engineId);
    if (engineId !== MODEL_ID) {
      const err = createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
        message: 'engine-not-implemented:' + engineId,
        stage: 'validate',
        providerId: PROVIDER_ID,
        providerCode: 'engine-not-implemented'
      });
      err.legacyError = 'engine-not-implemented:' + engineId;
      throw err;
    }
    const payload = l.payload || {};
    const text = typeof payload.text === 'string' ? payload.text : (payload.text == null ? '' : String(payload.text));
    const meta = {};
    if (typeof payload.refBase64 === 'string') meta.refBase64 = payload.refBase64;
    else if (payload.refBase64 != null) meta.refBase64 = String(payload.refBase64);
    else meta.refBase64 = '';
    if (typeof payload.refMime === 'string') meta.refMime = payload.refMime;
    else meta.refMime = '';

    const voiceId = (typeof payload.voiceId === 'string' && payload.voiceId.trim())
      ? payload.voiceId
      : ((typeof payload.profileId === 'string' && payload.profileId.trim())
        ? payload.profileId
        : 'legacy-reference-audio');

    const request = {
      workflow: contracts.WORKFLOW.CONTENT_TTS,
      providerId: PROVIDER_ID,
      modelId: MODEL_ID,
      voiceId: voiceId,
      text: text,
      format: 'wav',
      meta: meta
    };
    const languageId = (typeof payload.languageId === 'string' && payload.languageId)
      ? payload.languageId
      : ((typeof payload.language === 'string' && payload.language) ? payload.language : '');
    if (languageId) request.language = languageId;
    const signal = (extra && extra.signal) || l.signal || null;
    if (signal) request.signal = signal;
    return contracts.assertContentTtsRequest(request);
  }

  function fromVoiceAudioResult(result, request) {
    contracts.assertVoiceAudioResult(result);
    const audio = result.audio;
    if (audio.kind !== 'buffer' || !Buffer.isBuffer(audio.buffer)) {
      throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
        message: 'LegacyVoiceBridge requires an inline buffer audio result',
        stage: 'complete',
        providerId: PROVIDER_ID
      });
    }
    const meta = result.providerMeta || {};
    const reportedSec = (typeof meta.durationSec === 'number' && Number.isFinite(meta.durationSec) && meta.durationSec > 0)
      ? meta.durationSec : 0;
    const durationSec = reportedSec > 0
      ? reportedSec
      : ((typeof audio.durationMs === 'number' && audio.durationMs > 0) ? audio.durationMs / 1000 : 0);
    return {
      ok: true,
      audio: Buffer.from(audio.buffer),
      mime: audio.mime || 'audio/wav',
      durationSec: durationSec,
      languageId: typeof meta.languageId === 'string' ? meta.languageId : '',
      refMime: typeof meta.refMime === 'string' ? meta.refMime : '',
      refExt: typeof meta.refExt === 'string' ? meta.refExt : '',
      refSampleRate: typeof meta.refSampleRate === 'number' ? meta.refSampleRate : 0,
      refChannels: typeof meta.refChannels === 'number' ? meta.refChannels : 0,
      sentTextLength: (request && typeof request.text === 'string') ? request.text.length : 0
    };
  }

  function toLegacyIpcResult(legacyResult, opts) {
    const oo = opts || {};
    const r = legacyResult || {};
    if (r.ok && r.audio && Buffer.isBuffer(r.audio)) {
      if (r.audio.length > contracts.MAX_INLINE_BUFFER_BYTES) {
        return { ok: false, error: 'audio-too-large:' + r.audio.length };
      }
      return {
        ok: true,
        mime: r.mime || 'audio/wav',
        durationSec: r.durationSec || 0,
        audioBase64: r.audio.toString('base64'),
        languageId: r.languageId || '',
        sentTextLength: typeof oo.sentTextLength === 'number'
          ? oo.sentTextLength
          : (typeof r.sentTextLength === 'number' ? r.sentTextLength : 0),
        audioBytes: r.audio.length,
        refMime: r.refMime || '',
        refExt: r.refExt || '',
        refSampleRate: r.refSampleRate || 0,
        refChannels: r.refChannels || 0
      };
    }
    return Object.assign({ ok: r.ok === true }, r);
  }

  function _legacyFailureFromError(err) {
    if (isVoiceError(err)) {
      if (err.legacyResult && typeof err.legacyResult === 'object') {
        const out = Object.assign({}, err.legacyResult);
        out.ok = false;
        if (!out.error) out.error = err.legacyError || err.message;
        return out;
      }
      return { ok: false, error: err.legacyError || err.message || String(err) };
    }
    return { ok: false, error: 'test-exception:' + String((err && err.message) || err) };
  }

  async function generate(legacyInput, ctx) {
    const l = legacyInput || {};
    const engineId = l.engineId == null ? '' : String(l.engineId);
    if (engineId !== MODEL_ID) {
      return { ok: false, error: 'engine-not-implemented:' + engineId };
    }
    const c = ctx || {};
    let contentRequest;
    try {
      contentRequest = toContentTtsRequest(l, { signal: c.signal });
    } catch (e) {
      return _legacyFailureFromError(e);
    }
    try {
      const adapter = provider.createContentAdapter({
        config: l.config || {},
        timeoutMs: c.timeoutMs
      });
      const result = await adapter.synthesize(contentRequest, {
        signal: contentRequest.signal || c.signal || null,
        timeoutMs: c.timeoutMs,
        providerConfig: l.config || {}
      });
      return fromVoiceAudioResult(result, contentRequest);
    } catch (e) {
      return _legacyFailureFromError(e);
    }
  }

  async function generateIpcResult(legacyInput, ctx) {
    const r = await generate(legacyInput, ctx);
    const pl = (legacyInput && legacyInput.payload) || {};
    return toLegacyIpcResult(r, {
      sentTextLength: typeof pl.text === 'string' ? pl.text.length : 0
    });
  }

  return {
    providerId: PROVIDER_ID,
    modelId: MODEL_ID,
    provider: provider,
    toContentTtsRequest: toContentTtsRequest,
    fromVoiceAudioResult: fromVoiceAudioResult,
    toLegacyIpcResult: toLegacyIpcResult,
    generate: generate,
    generateIpcResult: generateIpcResult
  };
}

module.exports = {
  PROVIDER_ID: PROVIDER_ID,
  MODEL_ID: MODEL_ID,
  LegacyVoiceBridge: createLegacyVoiceBridge,
  createLegacyVoiceBridge: createLegacyVoiceBridge
};
