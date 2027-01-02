'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const contracts = require('../electron/voice/contracts');
const {
  createAudioResultStore,
  detectAudioFormat,
  REF_PREFIX
} = require('../electron/voice/audio-result-store');

function makeWav(opts) {
  const o = opts || {};
  const sampleRate = o.sampleRate || 22050;
  const channels = o.channels || 1;
  const bits = o.bits || 16;
  const dataBytes = o.dataBytes || 200;
  const byteRate = sampleRate * channels * (bits / 8);
  const blockAlign = channels * (bits / 8);
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bits, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < dataBytes; i++) buf[44 + i] = i % 251;
  return buf;
}
function makeMp3(extra) {
  return Buffer.concat([Buffer.from('ID3', 'ascii'), Buffer.alloc(10 + (extra || 20), 0x21)]);
}
function makeOpus(channels, rate) {
  const ch = channels || 2;
  const sr = rate || 48000;
  const rateBuf = Buffer.alloc(4);
  rateBuf.writeUInt32LE(sr, 0);
  const head = Buffer.concat([
    Buffer.from('OpusHead', 'ascii'),
    Buffer.from([1, ch, 0, 0]),
    rateBuf,
    Buffer.alloc(3)
  ]);
  return Buffer.concat([Buffer.from('OggS', 'ascii'), Buffer.alloc(20), head, Buffer.alloc(16, 0x33)]);
}
function makeFlac() {
  return Buffer.concat([Buffer.from('fLaC', 'ascii'), Buffer.alloc(24, 0x44)]);
}
function makeAac() {
  return Buffer.concat([Buffer.from([0xff, 0xf1, 0x50, 0x80]), Buffer.alloc(24, 0x55)]);
}
function makeResult(wav, overrides) {
  return Object.assign({
    status: 'complete',
    providerId: 'mock-online',
    modelId: 'm-tts',
    voiceId: 'v-system-1',
    audio: {
      kind: 'buffer',
      mime: 'audio/wav',
      format: 'wav',
      sampleRate: 22050,
      channels: 1,
      buffer: wav
    },
    usage: { characters: 4 },
    warnings: []
  }, overrides || {});
}

describe('Phase 2A audio result store', () => {
  let rootDir;
  let store;

  beforeEach(function () {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-voice-phase2a-store-'));
    store = createAudioResultStore({ rootDir: rootDir });
  });
  afterEach(function () {
    try { fs.rmSync(rootDir, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  });

  it('stores audio to disk with an opaque controlled reference and metadata', function () {
    const wav = makeWav({ dataBytes: 100 });
    const stored = store.storeAudio(wav, { providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-1' });
    expect(stored.ok).toBe(true);
    expect(stored.audioRef).toMatch(/^voice-audio:\/\/va-/);
    expect(stored.metadata).toEqual(expect.objectContaining({
      format: 'wav', mime: 'audio/wav', extension: '.wav', bytes: wav.length,
      sampleRate: 22050, channels: 1, providerId: 'mock-online', voiceId: 'v-1'
    }));
    expect(stored.metadata.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.metadata.durationMs).toBeGreaterThan(0);
    expect(stored.metadata.expiresAt).toBeTruthy();
    expect(JSON.stringify(stored.metadata)).not.toContain(rootDir); // no raw path leaked
    expect(store.has(stored.audioRef)).toBe(true);
    expect(store.has(stored.id)).toBe(true);
    const read = store.read(stored.audioRef);
    expect(read.ok).toBe(true);
    expect(Buffer.compare(read.buffer, wav)).toBe(0);
    expect(read.mime).toBe('audio/wav');
    expect(Buffer.compare(store.readBuffer(stored.id), wav)).toBe(0);
    expect(store.getMetadata(stored.audioRef).format).toBe('wav');
  });

  it('keeps legacy { audio, mime } compatibility for small inline results', function () {
    const wav = makeWav({ dataBytes: 100 });
    const small = createAudioResultStore({ rootDir: rootDir, inlineThresholdBytes: 1024 });
    const res = small.storeVoiceAudioResult(makeResult(wav));
    expect(res.storage).toBe('inline');
    expect(res.legacy).toBeTruthy();
    expect(Buffer.isBuffer(res.legacy.audio)).toBe(true);
    expect(Buffer.compare(res.legacy.audio, wav)).toBe(0);
    expect(res.legacy.mime).toBe('audio/wav');
    expect(res.result.audio.kind).toBe('buffer');
    expect(Buffer.compare(res.result.audio.buffer, wav)).toBe(0);
    expect(contracts.validateVoiceAudioResult(res.result).ok).toBe(true);
  });

  it('uses a file reference (no inline buffer/base64) for large results', function () {
    const wav = makeWav({ dataBytes: 200 });
    const large = createAudioResultStore({ rootDir: rootDir, inlineThresholdBytes: 64 });
    const res = large.storeVoiceAudioResult(makeResult(wav));
    expect(res.storage).toBe('file');
    expect(res.legacy).toBeNull();
    expect(res.result.audio.kind).toBe('file');
    expect(res.result.audio.audioRef).toBe(res.audioRef);
    expect('buffer' in res.result.audio).toBe(false);
    expect(contracts.validateVoiceAudioResult(res.result).ok).toBe(true);
    expect(JSON.stringify(res.result)).not.toContain(wav.toString('base64'));
    const read = large.read(res.audioRef);
    expect(Buffer.compare(read.buffer, wav)).toBe(0);
    expect(res.metadata.sampleRate).toBe(22050);
  });

  it('detects WAV/MP3/Opus/FLAC/AAC actual formats, MIME and extensions', function () {
    expect(detectAudioFormat(makeWav()).format).toBe('wav');
    const mp3 = store.storeAudio(makeMp3(), {});
    expect(mp3.metadata).toEqual(expect.objectContaining({ format: 'mp3', mime: 'audio/mpeg', extension: '.mp3' }));
    const opusBuf = makeOpus(2, 48000);
    const opus = store.storeAudio(opusBuf, {});
    expect(opus.metadata).toEqual(expect.objectContaining({
      format: 'opus', mime: 'audio/ogg', extension: '.opus', channels: 2, sampleRate: 48000
    }));
    const flac = store.storeAudio(makeFlac(), {});
    expect(flac.metadata).toEqual(expect.objectContaining({ format: 'flac', mime: 'audio/flac', extension: '.flac' }));
    const aac = store.storeAudio(makeAac(), {});
    expect(aac.metadata).toEqual(expect.objectContaining({ format: 'aac', mime: 'audio/aac', extension: '.aac' }));
    expect(detectAudioFormat(Buffer.from('plain text not audio'))).toBeNull();
  });

  it('rejects declared format/MIME that conflict with actual bytes and unknown/empty audio', function () {
    const wav = makeWav();
    expect(function () { store.storeAudio(wav, { format: 'mp3' }); })
      .toThrow(expect.objectContaining({ code: 'protocol_error', providerCode: 'audio-format-mismatch' }));
    expect(function () { store.storeAudio(wav, { mime: 'audio/mpeg' }); })
      .toThrow(expect.objectContaining({ code: 'protocol_error', providerCode: 'audio-mime-mismatch' }));
    expect(function () { store.storeAudio(wav, { format: 'wav', mime: 'audio/x-wav' }); }).not.toThrow();
    expect(function () { store.storeAudio(Buffer.from('not audio at all'), {}); })
      .toThrow(expect.objectContaining({ code: 'protocol_error', providerCode: 'invalid-audio-format' }));
    expect(function () { store.storeAudio(Buffer.alloc(0), {}); })
      .toThrow(expect.objectContaining({ code: 'invalid_request' }));
  });

  it('enforces maximum file size', function () {
    const small = createAudioResultStore({ rootDir: rootDir, maxFileBytes: 50 });
    expect(function () { small.storeAudio(makeWav({ dataBytes: 100 }), {}); })
      .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'audio-too-large' }));
    expect(small.stats().entries).toBe(0);
  });

  it('honours expiry/TTL and cleanup removes expired entries', function () {
    let now = Date.parse('2026-12-27T00:00:00Z');
    const timed = createAudioResultStore({
      rootDir: rootDir,
      ttlMs: 1000,
      now: function () { return now; }
    });
    const stored = timed.storeAudio(makeWav(), {});
    expect(stored.metadata.expiresAt).toBe('2026-12-27T00:00:01.000Z');
    expect(timed.read(stored.audioRef).ok).toBe(true);
    now += 5000;
    expect(function () { timed.read(stored.audioRef); })
      .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'audio-ref-expired' }));
    expect(timed.read(stored.audioRef, { allowExpired: true }).ok).toBe(true);
    const cleaned = timed.cleanup({ now: now });
    expect(cleaned.removed).toContain(stored.id);
    expect(cleaned.remainingEntries).toBe(0);
    expect(timed.has(stored.audioRef)).toBe(false);
  });

  it('cleanup evicts oldest entries to satisfy a total size budget', function () {
    let now = 1000000;
    const limited = createAudioResultStore({
      rootDir: rootDir,
      ttlMs: 0,
      now: function () { now += 1000; return now; }
    });
    const wav = makeWav({ dataBytes: 100 });
    const a = limited.storeAudio(wav, {});
    const b = limited.storeAudio(wav, {});
    const c = limited.storeAudio(wav, {});
    expect(limited.stats().entries).toBe(3);
    const result = limited.cleanup({ maxTotalBytes: wav.length * 2 });
    expect(result.removed).toContain(a.id);
    expect(result.remainingEntries).toBe(2);
    expect(limited.has(b.audioRef)).toBe(true);
    expect(limited.has(c.audioRef)).toBe(true);
    expect(result.remainingBytes).toBeLessThanOrEqual(wav.length * 2);
  });

  it('cleanup removes orphan files and metadata', function () {
    fs.writeFileSync(path.join(rootDir, 'files', 'stray.bin'), 'x');
    fs.writeFileSync(path.join(rootDir, 'meta', 'stray.json'), '{}');
    const result = store.cleanup({});
    expect(result.orphanFilesRemoved).toBeGreaterThanOrEqual(1);
    expect(result.orphanMetaRemoved).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(path.join(rootDir, 'files', 'stray.bin'))).toBe(false);
    expect(fs.existsSync(path.join(rootDir, 'meta', 'stray.json'))).toBe(false);
  });

  it('deletes references and tolerates unknown deletes', function () {
    const stored = store.storeAudio(makeWav(), {});
    expect(store.delete(stored.audioRef).deleted).toBe(true);
    expect(store.has(stored.audioRef)).toBe(false);
    expect(function () { store.read(stored.audioRef); })
      .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'audio-ref-not-found' }));
    expect(store.delete(stored.audioRef).deleted).toBe(false);
    expect(store.delete('not-a-valid ref!').deleted).toBe(false);
  });

  it('rejects path traversal and malformed controlled references', function () {
    ['../secret', 'voice-audio://../secret', 'voice-audio://UPPER_CASE', 'voice-audio://a/b', 'voice-audio://'].forEach(function (ref) {
      expect(function () { store.read(ref); })
        .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'invalid-audio-ref' }));
    });
    expect(function () { store.read('voice-audio://va-does-not-exist'); })
      .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'audio-ref-not-found' }));
  });

  it('detects corrupted stored audio via size/checksum integrity checks', function () {
    const wav = makeWav({ dataBytes: 100 });
    const stored = store.storeAudio(wav, {});
    const id = stored.audioRef.slice(REF_PREFIX.length);
    const filePath = path.join(rootDir, 'files', id + stored.metadata.extension);
    const corrupted = Buffer.from(wav);
    corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1] ^ 0xff;
    fs.writeFileSync(filePath, corrupted);
    expect(function () { store.read(stored.audioRef); })
      .toThrow(expect.objectContaining({ code: 'protocol_error', providerCode: 'audio-integrity-error' }));
    fs.writeFileSync(filePath, wav.slice(0, wav.length - 5));
    expect(function () { store.read(stored.audioRef); })
      .toThrow(expect.objectContaining({ code: 'protocol_error', providerCode: 'audio-integrity-error' }));
  });

  it('reloads persisted metadata from disk on a new store instance', function () {
    const wav = makeWav({ dataBytes: 90 });
    const stored = store.storeAudio(wav, { providerId: 'mock-online' });
    const store2 = createAudioResultStore({ rootDir: rootDir });
    expect(store2.has(stored.audioRef)).toBe(true);
    expect(store2.getMetadata(stored.audioRef).providerId).toBe('mock-online');
    expect(Buffer.compare(store2.readBuffer(stored.audioRef), wav)).toBe(0);
    expect(store2.listMetadata({ providerId: 'mock-online' }).length).toBe(1);
  });

  it('supports custom format sniffers as an extension seam', function () {
    const custom = createAudioResultStore({
      rootDir: rootDir,
      sniffers: [function (buf) {
        if (buf.slice(0, 7).toString('ascii') === 'MYAUDIO') return { format: 'mp3', mime: 'audio/mpeg', extension: '.mp3' };
        return null;
      }]
    });
    const stored = custom.storeAudio(Buffer.from('MYAUDIO-data-payload-1234'), {});
    expect(stored.metadata.format).toBe('mp3');
    expect(stored.metadata.extension).toBe('.mp3');
  });

  it('validates Phase 0 result shape before storing', function () {
    expect(function () { store.storeVoiceAudioResult({ status: 'complete' }); })
      .toThrow(expect.objectContaining({ code: 'protocol_error' }));
    const fileResult = makeResult(makeWav());
    fileResult.audio = { kind: 'external-url', url: 'https://example.test/a.wav', mime: 'audio/wav', format: 'wav', sampleRate: 22050, channels: 1 };
    expect(function () { store.storeVoiceAudioResult(fileResult); })
      .toThrow(expect.objectContaining({ code: 'invalid_request', providerCode: 'unsupported-audio-kind' }));
  });
});
