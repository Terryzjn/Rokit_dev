'use strict';

// Rokit unified voice — Phase 2A audio result store.
//
//  - Persists audio results under a controlled directory with opaque
//    references (voice-audio://<id>) - never exposes arbitrary filesystem paths.
//  - Small files keep the legacy inline { audio: Buffer, mime } compatibility
//    shape. Larger files return a Phase 0 file reference instead of shipping
//    large base64 payloads over IPC.
//  - Detects the actual container format / MIME / extension from bytes
//    (WAV, MP3, Ogg/Opus, FLAC, AAC ADTS; extensible via custom sniffers).
//  - Size limits, expiry/TTL and cleanup policy are configurable.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const contracts = require('./contracts');
const { VOICE_ERROR_CODES, createVoiceError } = require('./errors');

const REF_PREFIX = 'voice-audio://';
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const DEFAULT_INLINE_THRESHOLD_BYTES = 512 * 1024;
const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

const FORMAT_DEFS = Object.freeze({
  wav: { format: 'wav', mime: 'audio/wav', extension: '.wav', mimes: ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'] },
  mp3: { format: 'mp3', mime: 'audio/mpeg', extension: '.mp3', mimes: ['audio/mpeg', 'audio/mp3'] },
  opus: { format: 'opus', mime: 'audio/ogg', extension: '.opus', mimes: ['audio/ogg', 'audio/opus'] },
  flac: { format: 'flac', mime: 'audio/flac', extension: '.flac', mimes: ['audio/flac', 'audio/x-flac'] },
  aac: { format: 'aac', mime: 'audio/aac', extension: '.aac', mimes: ['audio/aac', 'audio/mp4', 'audio/x-aac'] }
});

function _baseMime(mime) {
  return String(mime || '').split(';')[0].trim().toLowerCase();
}

function _inspectWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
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
        bitsPerSample: buf.readUInt16LE(body + 14)
      };
    } else if (id === 'data') {
      dataBytes = Math.min(size, Math.max(0, buf.length - body));
    }
    if (size === 0xffffffff) break;
    offset = body + size + (size % 2);
  }
  if (!fmt || fmt.sampleRate <= 0 || fmt.channels <= 0) return null;
  const metadata = { sampleRate: fmt.sampleRate, channels: fmt.channels, bitsPerSample: fmt.bitsPerSample };
  const bytesPerSecond = fmt.byteRate > 0
    ? fmt.byteRate
    : fmt.sampleRate * fmt.channels * ((fmt.bitsPerSample || 16) / 8);
  if (dataBytes > 0 && bytesPerSecond > 0) {
    const durationMs = Math.round((dataBytes / bytesPerSecond) * 1000);
    if (durationMs > 0) metadata.durationMs = durationMs;
  }
  return metadata;
}

function _inspectOpus(buf) {
  const head = buf.indexOf(Buffer.from('OpusHead', 'ascii'));
  if (head < 0 || head + 19 > buf.length) return null;
  const channels = buf[head + 9];
  const preSkip = buf.readUInt16LE(head + 10);
  const sampleRate = buf.readUInt32LE(head + 12);
  const metadata = {};
  if (channels > 0) metadata.channels = channels;
  if (sampleRate > 0) metadata.sampleRate = sampleRate;
  // Ogg 最后一页的 granule position 是 48 kHz 采样计数；减去 OpusHead pre-skip 得到真实时长。
  const og = Buffer.from('OggS', 'ascii');
  const last = buf.lastIndexOf(og);
  if (last >= 0 && last + 14 <= buf.length) {
    const granule = buf.readUInt32LE(last + 6);
    if (granule > preSkip) {
      const durationMs = Math.round(((granule - preSkip) / 48000) * 1000);
      if (durationMs > 0) metadata.durationMs = durationMs;
    }
  }
  return metadata;
}

// MPEG audio frame header inspection (Layer III primarily; real Qwen mp3 output).
// Returns {} when an MP3 container is signaled but no complete frame is present
// (keeps ID3-only fixture detection behavior).
const _MP3_SAMPLE_RATES = {
  1: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  25: [11025, 12000, 8000]
};
const _MP3_BITRATES = {
  // versionGroup: 1 = MPEG1, 2 = MPEG2/2.5 ; layer: 1 = Layer I, 2 = Layer II, 3 = Layer III
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]
};

function _parseMp3FrameHeader(buf, offset) {
  if (!Buffer.isBuffer(buf) || offset + 4 > buf.length) return null;
  if (buf[offset] !== 0xff || (buf[offset + 1] & 0xe0) !== 0xe0) return null;
  const verBits = (buf[offset + 1] >> 3) & 0x03;
  if (verBits === 1) return null; // reserved
  const layerBits = (buf[offset + 1] >> 1) & 0x03;
  if (layerBits === 0) return null;
  const bitrateIdx = (buf[offset + 2] >> 4) & 0x0f;
  if (bitrateIdx === 0 || bitrateIdx === 15) return null;
  const srIdx = (buf[offset + 2] >> 2) & 0x03;
  if (srIdx === 3) return null;
  const version = verBits === 3 ? 1 : (verBits === 2 ? 2 : 25);
  const versionGroup = version === 1 ? 1 : 2;
  const layer = 4 - layerBits; // 1/2/3
  const sr = _MP3_SAMPLE_RATES[version === 25 ? 25 : version][srIdx];
  const bitrate = _MP3_BITRATES[versionGroup + '-' + layer][bitrateIdx];
  if (!sr || !bitrate) return null;
  const padding = (buf[offset + 2] >> 1) & 0x01;
  const channels = ((buf[offset + 3] >> 6) & 0x03) === 3 ? 1 : 2;
  let frameLen;
  if (layer === 1) frameLen = Math.floor((12000 * bitrate / sr) + padding) * 4;
  else if (layer === 2) frameLen = Math.floor((144000 * bitrate / sr) + padding);
  else frameLen = version === 1 ? Math.floor((144000 * bitrate / sr) + padding) : Math.floor((72000 * bitrate / sr) + padding);
  if (frameLen < 24) return null;
  const samplesPerFrame = layer === 1 ? 384 : (layer === 2 ? 1152 : (version === 1 ? 1152 : 576));
  return { version: version, layer: layer, sampleRate: sr, channels: channels, bitrateKbps: bitrate, frameLen: frameLen, samplesPerFrame: samplesPerFrame, padding: padding };
}

function _inspectMp3(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  let start = 0;
  if (buf.toString('ascii', 0, 3) === 'ID3' && buf.length >= 10) {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    start = 10 + size;
  }
  let first = null;
  const scanLimit = Math.min(buf.length - 4, start + 65536);
  for (let i = start; i <= scanLimit; i++) {
    const h = _parseMp3FrameHeader(buf, i);
    if (h && i + h.frameLen <= buf.length) { first = { offset: i, header: h }; break; }
  }
  if (!first) return {};
  const metadata = {
    sampleRate: first.header.sampleRate,
    channels: first.header.channels,
    bitrateKbps: first.header.bitrateKbps
  };
  let pos = first.offset;
  let totalMs = 0;
  let frames = 0;
  while (pos + 4 <= buf.length) {
    const h = _parseMp3FrameHeader(buf, pos);
    if (!h || pos + h.frameLen > buf.length) break;
    totalMs += (h.samplesPerFrame / h.sampleRate) * 1000;
    frames += 1;
    pos += h.frameLen;
  }
  if (frames > 0 && totalMs > 0) metadata.durationMs = Math.round(totalMs);
  return metadata;
}

function _builtinSniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  const wavMeta = _inspectWav(buf);
  if (wavMeta) return { format: 'wav', metadata: wavMeta };
  if (buf.toString('ascii', 0, 4) === 'fLaC') return { format: 'flac', metadata: {} };
  if (buf.toString('ascii', 0, 4) === 'OggS') {
    const opusMeta = _inspectOpus(buf);
    if (opusMeta) return { format: 'opus', metadata: opusMeta };
    return null;
  }
  if (buf.toString('ascii', 0, 3) === 'ID3') {
    return { format: 'mp3', metadata: _inspectMp3(buf) || {} };
  }
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && ((buf[1] >> 1) & 0x03) !== 0) {
    return { format: 'mp3', metadata: _inspectMp3(buf) || {} };
  }
  if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return { format: 'aac', metadata: {} };
  return null;
}

// Detect the actual format from bytes. extraSniffers is an extension seam:
// each function (buf) => { format, mime?, extension?, metadata? } | null.
function detectAudioFormat(buf, extraSniffers) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  const found = _builtinSniff(buf);
  if (found) {
    const def = FORMAT_DEFS[found.format];
    return {
      format: def.format,
      mime: def.mime,
      extension: def.extension,
      mimes: def.mimes.slice(),
      metadata: found.metadata || {}
    };
  }
  if (Array.isArray(extraSniffers)) {
    for (const sniffer of extraSniffers) {
      if (typeof sniffer !== 'function') continue;
      try {
        const r = sniffer(buf);
        if (r && typeof r === 'object' && typeof r.format === 'string') {
          const def = FORMAT_DEFS[r.format] || {};
          return {
            format: r.format,
            mime: r.mime || def.mime || 'audio/' + r.format,
            extension: r.extension || def.extension || ('.' + r.format),
            mimes: Array.isArray(r.mimes) ? r.mimes.slice() : (def.mimes ? def.mimes.slice() : [r.mime || ('audio/' + r.format)]),
            metadata: r.metadata && typeof r.metadata === 'object' ? r.metadata : {}
          };
        }
      } catch (_e) { /* ignore broken extension sniffer */ }
    }
  }
  return null;
}

function _fail(code, message, details) {
  return createVoiceError(code, Object.assign({
    message: message,
    stage: 'audio-store'
  }, details || {}));
}

function _isExpired(meta, nowMs) {
  if (!meta || !meta.expiresAt) return false;
  const t = Date.parse(meta.expiresAt);
  return Number.isFinite(t) && t <= nowMs;
}

function _toIso(ts) {
  return new Date(ts).toISOString();
}

function createAudioResultStore(options) {
  const o = options || {};
  const rootDir = path.resolve(o.rootDir || path.join(os.tmpdir(), 'rokit-voice-audio-store'));
  const filesDir = path.join(rootDir, 'files');
  const metaDir = path.join(rootDir, 'meta');
  const inlineThresholdBytes = typeof o.inlineThresholdBytes === 'number' && o.inlineThresholdBytes >= 0
    ? o.inlineThresholdBytes : DEFAULT_INLINE_THRESHOLD_BYTES;
  const maxFileBytes = typeof o.maxFileBytes === 'number' && o.maxFileBytes > 0
    ? o.maxFileBytes : DEFAULT_MAX_FILE_BYTES;
  const defaultTtlMs = o.ttlMs === 0 || o.ttlMs === null ? 0 : (typeof o.ttlMs === 'number' && o.ttlMs > 0 ? o.ttlMs : DEFAULT_TTL_MS);
  const maxTotalBytes = typeof o.maxTotalBytes === 'number' && o.maxTotalBytes > 0 ? o.maxTotalBytes : null;
  const now = typeof o.now === 'function' ? o.now : function () { return Date.now(); };
  const extraSniffers = Array.isArray(o.sniffers) ? o.sniffers.slice() : [];
  const onPersist = typeof o.onPersist === 'function' ? o.onPersist : null;

  const entries = new Map();

  fs.mkdirSync(filesDir, { recursive: true });
  fs.mkdirSync(metaDir, { recursive: true });

  // Load persisted metadata on startup (best-effort).
  function loadExisting() {
    entries.clear();
    let names = [];
    try { names = fs.readdirSync(metaDir); } catch (_e) { names = []; }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(metaDir, name), 'utf8'));
        if (meta && typeof meta.id === 'string' && ID_RE.test(meta.id) && typeof meta.filename === 'string' &&
            ID_RE.test(meta.filename.replace(/\.[a-z0-9]+$/i, ''))) {
          entries.set(meta.id, meta);
        }
      } catch (_e) { /* skip corrupt metadata */ }
    }
  }
  loadExisting();

  function makeId() {
    for (let i = 0; i < 5; i++) {
      const id = 'va-' + now().toString(36) + '-' + crypto.randomBytes(8).toString('hex');
      if (!entries.has(id)) return id;
    }
    throw _fail(VOICE_ERROR_CODES.SERVER_ERROR, 'Unable to allocate audio id');
  }

  function refFor(id) {
    return REF_PREFIX + id;
  }

  function parseRef(refOrId) {
    if (typeof refOrId !== 'string' || !refOrId) return null;
    let id = refOrId;
    if (refOrId.indexOf(REF_PREFIX) === 0) id = refOrId.slice(REF_PREFIX.length);
    if (!ID_RE.test(id)) return null;
    return id;
  }

  function resolveEntry(refOrId) {
    const id = parseRef(refOrId);
    if (!id) {
      throw _fail(VOICE_ERROR_CODES.INVALID_REQUEST, 'Invalid audio reference', { providerCode: 'invalid-audio-ref' });
    }
    const meta = entries.get(id);
    if (!meta) {
      throw _fail(VOICE_ERROR_CODES.INVALID_REQUEST, 'Unknown audio reference', { providerCode: 'audio-ref-not-found' });
    }
    return meta;
  }

  function _safeFilePath(meta) {
    const resolved = path.resolve(filesDir, meta.filename);
    const base = path.resolve(filesDir) + path.sep;
    if (resolved.indexOf(base) !== 0) {
      throw _fail(VOICE_ERROR_CODES.INVALID_REQUEST, 'Audio path escapes store root', { providerCode: 'invalid-audio-ref' });
    }
    return resolved;
  }

  function _writeMeta(meta) {
    const metaPath = path.join(metaDir, meta.id + '.json');
    const tmp = metaPath + '.tmp-' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf8');
    fs.renameSync(tmp, metaPath);
  }

  function _writeFile(meta, buf) {
    const filePath = _safeFilePath(meta);
    const tmp = filePath + '.tmp-' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, filePath);
  }

  function _publicMeta(meta) {
    return {
      id: meta.id,
      audioRef: meta.audioRef,
      storage: meta.storage,
      mime: meta.mime,
      format: meta.format,
      extension: meta.extension,
      bytes: meta.bytes,
      sampleRate: meta.sampleRate,
      channels: meta.channels,
      durationMs: meta.durationMs == null ? null : meta.durationMs,
      checksum: meta.checksum,
      providerId: meta.providerId || null,
      modelId: meta.modelId || null,
      voiceId: meta.voiceId || null,
      createdAt: meta.createdAt,
      expiresAt: meta.expiresAt || null
    };
  }

  function _resolveOptions(opts) {
    const oo = opts || {};
    const ttlMs = oo.ttlMs === 0 || oo.ttlMs === null ? 0
      : (typeof oo.ttlMs === 'number' && oo.ttlMs > 0 ? oo.ttlMs : defaultTtlMs);
    let expiresAt = null;
    if (oo.expiresAt !== undefined && oo.expiresAt !== null) {
      if (typeof oo.expiresAt !== 'string' || Number.isNaN(Date.parse(oo.expiresAt))) {
        throw _fail(VOICE_ERROR_CODES.INVALID_REQUEST, 'expiresAt must be an ISO date string');
      }
      expiresAt = new Date(Date.parse(oo.expiresAt)).toISOString();
    } else if (ttlMs > 0) {
      expiresAt = _toIso(now() + ttlMs);
    }
    const threshold = typeof oo.inlineThresholdBytes === 'number' && oo.inlineThresholdBytes >= 0
      ? oo.inlineThresholdBytes : inlineThresholdBytes;
    const maxBytes = typeof oo.maxFileBytes === 'number' && oo.maxFileBytes > 0 ? oo.maxFileBytes : maxFileBytes;
    return { ttlMs: ttlMs, expiresAt: expiresAt, threshold: threshold, maxBytes: maxBytes };
  }

  // Persist raw audio bytes and return the stored handle.
  function storeAudio(buffer, metaInput, opts) {
    const ro = _resolveOptions(opts);
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw _fail(VOICE_ERROR_CODES.INVALID_REQUEST, 'Audio buffer must be non-empty');
    }
    if (buffer.length > ro.maxBytes) {
      throw _fail(VOICE_ERROR_CODES.INVALID_REQUEST, 'Audio exceeds store size limit', {
        providerCode: 'audio-too-large',
        providerId: (metaInput && metaInput.providerId) || null
      });
    }
    const detected = detectAudioFormat(buffer, extraSniffers);
    if (!detected) {
      throw _fail(VOICE_ERROR_CODES.PROTOCOL_ERROR, 'Unable to detect audio format', {
        providerCode: 'invalid-audio-format'
      });
    }
    const mi = metaInput || {};
    if (mi.format && String(mi.format).toLowerCase() !== detected.format) {
      throw _fail(VOICE_ERROR_CODES.PROTOCOL_ERROR, 'Declared audio format does not match audio bytes', {
        providerCode: 'audio-format-mismatch'
      });
    }
    if (mi.mime) {
      const declared = _baseMime(mi.mime);
      if (detected.mimes.indexOf(declared) < 0) {
        throw _fail(VOICE_ERROR_CODES.PROTOCOL_ERROR, 'Declared audio MIME does not match audio bytes', {
          providerCode: 'audio-mime-mismatch'
        });
      }
    }
    const id = makeId();
    const filename = id + detected.extension;
    const storage = buffer.length <= ro.threshold ? 'inline' : 'file';
    const sampleRate = (detected.metadata && detected.metadata.sampleRate) || mi.sampleRate || null;
    const channels = (detected.metadata && detected.metadata.channels) || mi.channels || null;
    const durationMs = (detected.metadata && detected.metadata.durationMs) || mi.durationMs || null;
    const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
    const createdAt = _toIso(now());
    const meta = {
      id: id,
      audioRef: refFor(id),
      filename: filename,
      storage: storage,
      mime: detected.mime,
      format: detected.format,
      extension: detected.extension,
      bytes: buffer.length,
      sampleRate: sampleRate,
      channels: channels,
      durationMs: durationMs,
      checksum: checksum,
      providerId: mi.providerId || null,
      modelId: mi.modelId || null,
      voiceId: mi.voiceId || null,
      createdAt: createdAt,
      expiresAt: ro.expiresAt
    };
    _writeFile(meta, buffer);
    _writeMeta(meta);
    entries.set(id, meta);
    if (onPersist) {
      try { onPersist(_publicMeta(meta)); } catch (_e) { /* observer errors must not break storage */ }
    }
    const legacy = storage === 'inline' ? { audio: Buffer.from(buffer), mime: detected.mime } : null;
    return {
      ok: true,
      id: id,
      audioRef: meta.audioRef,
      storage: storage,
      metadata: _publicMeta(meta),
      legacy: legacy
    };
  }

  // Validate + persist a Phase 0 VoiceAudioResult. Inline-buffer results are
  // returned unchanged for small payloads; larger ones become a file-ref
  // result so large base64 never crosses IPC.
  function storeVoiceAudioResult(result, opts) {
    const v = contracts.validateVoiceAudioResult(result);
    if (!v.ok) {
      const err = _fail(VOICE_ERROR_CODES.PROTOCOL_ERROR, 'Invalid voice audio result: ' +
        v.errors.map(function (e) { return e.field + ' ' + e.message; }).join('; '));
      err.errors = v.errors;
      throw err;
    }
    const a = result.audio;
    if (a.kind !== 'buffer') {
      throw _fail(VOICE_ERROR_CODES.INVALID_REQUEST, 'Only buffer audio results can be stored', {
        providerCode: 'unsupported-audio-kind'
      });
    }
    const stored = storeAudio(a.buffer, {
      format: a.format,
      mime: a.mime,
      sampleRate: a.sampleRate,
      channels: a.channels,
      durationMs: a.durationMs,
      providerId: result.providerId,
      modelId: result.modelId,
      voiceId: result.voiceId
    }, opts);
    const meta = stored.metadata;
    let outResult;
    if (stored.storage === 'inline') {
      outResult = Object.assign({}, result, {
        audio: Object.assign({}, a, { buffer: a.buffer, mime: meta.mime, format: meta.format })
      });
    } else {
      const fileAudio = {
        kind: 'file',
        audioRef: meta.audioRef,
        mime: meta.mime,
        format: meta.format,
        sampleRate: meta.sampleRate,
        channels: meta.channels
      };
      if (meta.durationMs && meta.durationMs > 0) fileAudio.durationMs = meta.durationMs;
      outResult = Object.assign({}, result, { audio: fileAudio });
    }
    contracts.assertVoiceAudioResult(outResult);
    return {
      ok: true,
      storage: stored.storage,
      audioRef: stored.audioRef,
      metadata: meta,
      legacy: stored.legacy,
      result: outResult
    };
  }

  function read(refOrId, opts) {
    const oo = opts || {};
    const meta = resolveEntry(refOrId);
    if (!oo.allowExpired && _isExpired(meta, now())) {
      throw _fail(VOICE_ERROR_CODES.INVALID_REQUEST, 'Audio reference has expired', {
        providerCode: 'audio-ref-expired'
      });
    }
    const filePath = _safeFilePath(meta);
    if (!fs.existsSync(filePath)) {
      throw _fail(VOICE_ERROR_CODES.INVALID_REQUEST, 'Audio file is missing', {
        providerCode: 'audio-file-missing'
      });
    }
    const buffer = fs.readFileSync(filePath);
    if (buffer.length !== meta.bytes) {
      throw _fail(VOICE_ERROR_CODES.PROTOCOL_ERROR, 'Stored audio size mismatch', {
        providerCode: 'audio-integrity-error'
      });
    }
    if (meta.checksum) {
      const sum = crypto.createHash('sha256').update(buffer).digest('hex');
      if (sum !== meta.checksum) {
        throw _fail(VOICE_ERROR_CODES.PROTOCOL_ERROR, 'Stored audio checksum mismatch', {
          providerCode: 'audio-integrity-error'
        });
      }
    }
    return {
      ok: true,
      id: meta.id,
      audioRef: meta.audioRef,
      buffer: buffer,
      mime: meta.mime,
      format: meta.format,
      extension: meta.extension,
      metadata: _publicMeta(meta)
    };
  }

  function readBuffer(refOrId, opts) {
    return read(refOrId, opts).buffer;
  }

  function getMetadata(refOrId) {
    const meta = resolveEntry(refOrId);
    return _publicMeta(meta);
  }

  function has(refOrId) {
    const id = parseRef(refOrId);
    return !!(id && entries.has(id));
  }

  function deleteRef(refOrId) {
    const id = parseRef(refOrId);
    if (!id || !entries.has(id)) return { ok: true, deleted: false };
    const meta = entries.get(id);
    try { fs.unlinkSync(_safeFilePath(meta)); } catch (_e) { /* already gone */ }
    try { fs.unlinkSync(path.join(metaDir, id + '.json')); } catch (_e) { /* already gone */ }
    entries.delete(id);
    return { ok: true, deleted: true, id: id };
  }

  function cleanup(opts) {
    const oo = opts || {};
    const current = typeof oo.now === 'number' ? oo.now : now();
    const maxAgeMs = typeof oo.maxAgeMs === 'number' && oo.maxAgeMs >= 0 ? oo.maxAgeMs : null;
    const budget = typeof oo.maxTotalBytes === 'number' && oo.maxTotalBytes > 0
      ? oo.maxTotalBytes : maxTotalBytes;
    const removed = [];
    let removedBytes = 0;

    // 1) expiry / max age
    for (const meta of Array.from(entries.values())) {
      const age = current - Date.parse(meta.createdAt || 0);
      const expired = _isExpired(meta, current) || (maxAgeMs !== null && Number.isFinite(age) && age >= maxAgeMs);
      if (expired) {
        const r = deleteRef(meta.audioRef);
        if (r.deleted) { removed.push(meta.id); removedBytes += meta.bytes || 0; }
      }
    }

    // 2) total size budget: evict oldest first
    if (budget) {
      let total = 0;
      const remaining = Array.from(entries.values()).sort(function (a, b) {
        return Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0);
      });
      remaining.forEach(function (m) { total += m.bytes || 0; });
      for (const m of remaining) {
        if (total <= budget) break;
        const r = deleteRef(m.audioRef);
        if (r.deleted) { total -= m.bytes || 0; removed.push(m.id); removedBytes += m.bytes || 0; }
      }
    }

    // 3) orphan files / metadata
    let orphanFilesRemoved = 0;
    let orphanMetaRemoved = 0;
    const knownFiles = new Set(Array.from(entries.values()).map(function (m) { return m.filename; }));
    try {
      for (const name of fs.readdirSync(filesDir)) {
        if (!knownFiles.has(name)) {
          try { fs.unlinkSync(path.join(filesDir, name)); orphanFilesRemoved += 1; } catch (_e) { /* ignore */ }
        }
      }
    } catch (_e) { /* ignore */ }
    try {
      for (const name of fs.readdirSync(metaDir)) {
        if (!name.endsWith('.json')) continue;
        const id = name.slice(0, -5);
        if (!entries.has(id)) {
          try { fs.unlinkSync(path.join(metaDir, name)); orphanMetaRemoved += 1; } catch (_e) { /* ignore */ }
        }
      }
    } catch (_e) { /* ignore */ }

    let remainingEntries = 0;
    let remainingBytes = 0;
    for (const m of entries.values()) { remainingEntries += 1; remainingBytes += m.bytes || 0; }
    return {
      ok: true,
      removed: removed,
      removedBytes: removedBytes,
      remainingEntries: remainingEntries,
      remainingBytes: remainingBytes,
      orphanFilesRemoved: orphanFilesRemoved,
      orphanMetaRemoved: orphanMetaRemoved
    };
  }

  function listMetadata(filter) {
    const f = filter || {};
    const out = [];
    for (const m of entries.values()) {
      if (f.providerId && m.providerId !== f.providerId) continue;
      out.push(_publicMeta(m));
    }
    return out;
  }

  function stats() {
    let totalBytes = 0;
    for (const m of entries.values()) totalBytes += m.bytes || 0;
    return { entries: entries.size, totalBytes: totalBytes, rootDir: rootDir };
  }

  return {
    rootDir: rootDir,
    inlineThresholdBytes: inlineThresholdBytes,
    maxFileBytes: maxFileBytes,
    defaultTtlMs: defaultTtlMs,
    storeAudio: storeAudio,
    storeVoiceAudioResult: storeVoiceAudioResult,
    read: read,
    readBuffer: readBuffer,
    getMetadata: getMetadata,
    has: has,
    delete: deleteRef,
    cleanup: cleanup,
    listMetadata: listMetadata,
    stats: stats
  };
}

module.exports = {
  REF_PREFIX: REF_PREFIX,
  FORMAT_DEFS: FORMAT_DEFS,
  DEFAULT_INLINE_THRESHOLD_BYTES: DEFAULT_INLINE_THRESHOLD_BYTES,
  DEFAULT_MAX_FILE_BYTES: DEFAULT_MAX_FILE_BYTES,
  DEFAULT_TTL_MS: DEFAULT_TTL_MS,
  detectAudioFormat: detectAudioFormat,
  createAudioResultStore: createAudioResultStore
};
