'use strict';

const contracts = require('../electron/voice/contracts');
const {
  createVoiceCatalog,
  VOICE_SOURCES,
  validateVoiceMetadata,
  isVoiceExpired
} = require('../electron/voice/catalog');
const { createLocalXttsProvider } = require('../electron/voice/providers/local-xtts');

function makeProvider(overrides) {
  const base = {
    contractVersion: contracts.CONTRACT_VERSION,
    id: 'mock-online',
    displayName: 'Mock Online',
    kind: 'ONLINE_SERVICE',
    authModes: ['api-key'],
    capabilities: {
      contentTts: true,
      formats: ['wav', 'mp3'],
      sampleRates: [24000, 16000],
      voiceClone: true,
      ssml: false
    },
    models: [{
      modelId: 'm-tts',
      displayName: 'Mock TTS',
      lifecycle: 'current',
      capabilities: {
        formats: ['wav'],
        sampleRates: [24000],
        ssml: true,
        voiceClone: false
      }
    }],
    createContentAdapter: function () {
      return { synthesize: async function () { throw new Error('not used'); } };
    }
  };
  return Object.assign(base, overrides || {});
}

function baseVoice(overrides) {
  return Object.assign({
    voiceId: 'v-system-1',
    providerId: 'mock-online',
    modelId: 'm-tts',
    source: 'system',
    displayName: 'System Voice',
    externalVoiceId: 'ext-123'
  }, overrides || {});
}

describe('Phase 2A provider/model catalog and voice metadata', () => {
  it('registers providers and models and lists safe metadata', () => {
    const catalog = createVoiceCatalog();
    const p = catalog.registerProvider(makeProvider());
    expect(p.id).toBe('mock-online');
    expect(p.authModes).toEqual(['api-key']);
    expect(p.lifecycle).toBe('current');
    expect(catalog.getProvider('mock-online').displayName).toBe('Mock Online');
    expect(catalog.getModel('mock-online', 'm-tts').lifecycle).toBe('current');
    expect(catalog.listProviders().length).toBe(1);
    expect(catalog.listModels('mock-online').length).toBe(1);
    expect(function () { catalog.registerProvider(makeProvider()); }).toThrow(/already registered/);
    expect(function () { catalog.registerProvider(makeProvider({ id: 'Bad_ID' })); }).toThrow(/Invalid voice provider/);
  });

  it('keeps provider and model capabilities separate and intersects them', () => {
    const catalog = createVoiceCatalog();
    catalog.registerProvider(makeProvider());
    const eff = catalog.getEffectiveCapabilities({ providerId: 'mock-online', modelId: 'm-tts' });
    expect(eff.contentTts).toBe(true);
    expect(eff.formats).toEqual(['wav']); // provider [wav,mp3] ∩ model [wav]
    expect(eff.sampleRates).toEqual([24000]); // provider [24000,16000] ∩ model [24000]
    expect(eff.ssml).toBe(false); // provider false ∩ model true
    expect(eff.voiceClone).toBe(false); // provider true ∩ model false
    const model = catalog.getModel('mock-online', 'm-tts');
    expect(model.capabilities.ssml).toBe(true);
    expect(model.effectiveCapabilities.ssml).toBe(false);
    expect(catalog.getProvider('mock-online').capabilities.ssml).toBe(false);
  });

  it('intersects voice capability layer with provider/model and never expands it', () => {
    const catalog = createVoiceCatalog();
    catalog.registerProvider(makeProvider());
    catalog.registerVoice(baseVoice({ voiceId: 'v-system-1' }));
    catalog.registerVoice(baseVoice({ voiceId: 'v-cloned-1', source: 'cloned', capabilities: { formats: ['mp3'] } }));
    catalog.registerVoice(baseVoice({ voiceId: 'v-designed-1', source: 'designed', capabilities: { realtimeConversation: true, contentTts: true, formats: ['wav'] } }));

    const effSystem = catalog.getEffectiveCapabilities({ providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-system-1' });
    expect(effSystem.formats).toEqual(['wav']);

    const effCloned = catalog.getEffectiveCapabilities({ providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-cloned-1' });
    expect(effCloned.formats).toEqual([]); // [wav] ∩ [mp3]

    const effDesigned = catalog.getEffectiveCapabilities({ providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-designed-1' });
    expect(effDesigned.realtimeConversation).toBe(false); // voice cannot expand provider
    expect(effDesigned.contentTts).toBe(true);
    expect(effDesigned.formats).toEqual(['wav']);
  });

  it('supports all required voice sources and stores provider/model/external id/expiry metadata', () => {
    expect(VOICE_SOURCES).toEqual(['system', 'cloned', 'designed', 'local']);
    const catalog = createVoiceCatalog();
    catalog.registerProvider(makeProvider());
    VOICE_SOURCES.forEach(function (source, i) {
      const v = catalog.registerVoice(baseVoice({
        voiceId: 'v-' + source,
        source: source,
        externalVoiceId: 'ext-' + source,
        expiresAt: '2030-01-01T00:00:00.000Z',
        meta: { vendorTag: 'tag-' + i, verified: true }
      }));
      expect(v.source).toBe(source);
      expect(v.externalVoiceId).toBe('ext-' + source);
      expect(v.expiresAt).toBe('2030-01-01T00:00:00.000Z');
      expect(v.meta).toEqual({ vendorTag: 'tag-' + i, verified: true });
    });
    expect(catalog.listVoices({ source: 'cloned' }).map(function (v) { return v.voiceId; })).toEqual(['v-cloned']);
    expect(catalog.listVoices({ providerId: 'mock-online' }).length).toBe(4);
    expect(catalog.getVoice('mock-online', 'v-local').modelId).toBe('m-tts');
  });

  it('rejects unknown voice sources and invalid expiry values', () => {
    const badSource = validateVoiceMetadata(baseVoice({ source: 'uploaded' }));
    expect(badSource.ok).toBe(false);
    expect(badSource.errors.some(function (e) { return e.field === 'source'; })).toBe(true);
    const badExpiry = validateVoiceMetadata(baseVoice({ expiresAt: 'not-a-date' }));
    expect(badExpiry.ok).toBe(false);
    expect(badExpiry.errors.some(function (e) { return e.field === 'expiresAt'; })).toBe(true);
  });

  it('refuses raw reference recordings or embedded audio in voice metadata', () => {
    const catalog = createVoiceCatalog();
    catalog.registerProvider(makeProvider());
    const forbidden = [
      baseVoice({ voiceId: 'v-r1', refBase64: 'UklGRg==' }),
      baseVoice({ voiceId: 'v-r2', audioBuffer: Buffer.from('abc') }),
      baseVoice({ voiceId: 'v-r3', recordingPath: 'C:/Users/x/voice.wav' }),
      baseVoice({ voiceId: 'v-r4', meta: { audioBase64: 'AAAA' } }),
      baseVoice({ voiceId: 'v-r5', description: 'data:audio/wav;base64,UklGRg==' })
    ];
    forbidden.forEach(function (v) {
      expect(function () { catalog.registerVoice(v); }).toThrow(/Invalid voice metadata/);
    });
    expect(catalog.getVoice('mock-online', 'v-r1')).toBeNull();
    const direct = validateVoiceMetadata(baseVoice({ refBase64: 'x' }));
    expect(direct.ok).toBe(false);
    expect(direct.errors.some(function (e) { return /raw audio/i.test(e.message); })).toBe(true);
  });

  it('rejects expired voices at resolution time', () => {
    const catalog = createVoiceCatalog({ now: function () { return Date.parse('2026-12-27T00:00:00Z'); } });
    catalog.registerProvider(makeProvider());
    catalog.registerVoice(baseVoice({ voiceId: 'v-old', expiresAt: '2020-01-01T00:00:00Z' }));
    catalog.registerVoice(baseVoice({ voiceId: 'v-future', expiresAt: '2030-01-01T00:00:00Z' }));
    expect(isVoiceExpired({ expiresAt: '2020-01-01T00:00:00Z' }, Date.parse('2026-12-27T00:00:00Z'))).toBe(true);
    let err = null;
    try { catalog.resolveConfig({ providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-old' }); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('invalid_request');
    expect(err.providerCode).toBe('voice_expired');
    const ok = catalog.resolveConfig({ providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-future' });
    expect(ok.voiceId).toBe('v-future');
    expect(ok.lifecycle.voiceExpiresAt).toBe('2030-01-01T00:00:00Z');
  });

  it('rejects unregistered providers, models and voices', () => {
    const catalog = createVoiceCatalog();
    catalog.registerProvider(makeProvider());
    expect(function () { catalog.resolveConfig({ providerId: 'nope', modelId: 'm-tts' }); })
      .toThrow(expect.objectContaining({ code: 'provider_unavailable' }));
    expect(function () { catalog.resolveConfig({ providerId: 'mock-online', modelId: 'nope' }); })
      .toThrow(expect.objectContaining({ code: 'invalid_request' }));
    expect(function () { catalog.resolveConfig({ providerId: 'mock-online', modelId: 'm-tts', voiceId: 'missing' }); })
      .toThrow(expect.objectContaining({ code: 'invalid_request' }));
    expect(function () { catalog.registerVoice(baseVoice({ voiceId: 'v-missing-model', modelId: 'missing-model' })); }).toThrow(/Voice model is not registered/);
    catalog.registerProvider(makeProvider({ id: 'other-provider' }));
    catalog.registerVoice(baseVoice({ voiceId: 'v-on-other', providerId: 'other-provider' }));
    expect(function () {
      catalog.getEffectiveCapabilities({ providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-on-other' });
    }).toThrow(expect.objectContaining({ code: 'invalid_request' }));
  });

  it('does not allow UI configuration to claim unbacked capabilities', () => {
    const catalog = createVoiceCatalog();
    catalog.registerProvider(makeProvider());
    catalog.registerVoice(baseVoice());
    // Claiming voiceClone (model says false) or mp3 (model says wav only) must fail.
    let err = null;
    try {
      catalog.resolveConfig({
        providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-system-1',
        capabilities: { formats: ['mp3'], voiceClone: true }
      });
    } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('unsupported_capability');
    expect(Array.isArray(err.violations)).toBe(true);
    expect(err.violations.some(function (v) { return v.capability === 'voiceClone'; })).toBe(true);
    expect(err.violations.some(function (v) { return v.capability === 'format'; })).toBe(true);

    // A truthful subset claim is accepted but capabilities still come from declarations.
    const resolved = catalog.resolveConfig({
      providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-system-1',
      claimedCapabilities: { contentTts: true, formats: ['wav'] }
    });
    expect(resolved.capabilities.formats).toEqual(['wav']);
    expect(resolved.capabilities.ssml).toBe(false);
    expect(resolved.capabilities.contentTts).toBe(true);
    expect(resolved.provider.id).toBe('mock-online');
    expect(resolved.model.modelId).toBe('m-tts');
  });

  it('checks and asserts capability requirements against effective capabilities', () => {
    const catalog = createVoiceCatalog();
    catalog.registerProvider(makeProvider());
    catalog.registerVoice(baseVoice());
    const missing = catalog.checkRequirements({
      providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-system-1',
      requirements: { workflow: 'contentTts', format: 'mp3', ssml: true }
    });
    expect(missing.ok).toBe(false);
    expect(missing.missing.map(function (m) { return m.capability; })).toEqual(expect.arrayContaining(['format', 'ssml']));
    expect(function () {
      catalog.assertRequirements({
        providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-system-1',
        requirements: { workflow: 'contentTts', format: 'wav' }
      });
    }).not.toThrow();
    expect(catalog.checkRequirements({
      providerId: 'mock-online', modelId: 'm-tts', voiceId: 'v-system-1',
      requirements: { workflow: 'contentTts', format: 'wav' }
    }).ok).toBe(true);
  });

  it('supports registering additional models and validates descriptors', () => {
    const catalog = createVoiceCatalog();
    catalog.registerProvider(makeProvider());
    const added = catalog.registerModel('mock-online', {
      modelId: 'm-preview', displayName: 'Preview', lifecycle: 'preview', capabilities: { formats: ['mp3'], sampleRates: [16000] }
    });
    expect(added.lifecycle).toBe('preview');
    expect(added.effectiveCapabilities.formats).toEqual(['mp3']);
    expect(added.effectiveCapabilities.sampleRates).toEqual([16000]);
    expect(function () {
      catalog.registerModel('mock-online', { modelId: 'm-preview', displayName: 'Dup' });
    }).toThrow(expect.objectContaining({ code: 'invalid_request' }));
    expect(function () {
      catalog.registerModel('missing-provider', { modelId: 'x', displayName: 'X' });
    }).toThrow(expect.objectContaining({ code: 'provider_unavailable' }));
    expect(function () {
      catalog.registerModel('mock-online', { modelId: 'bad', displayName: 'Bad', lifecycle: 'ancient' });
    }).toThrow(expect.objectContaining({ code: 'invalid_request' }));
  });

  it('stays compatible with the Phase 1 LocalXttsProvider and its declared capabilities', () => {
    const fakeEngine = {
      KIND_LOCAL: 'LOCAL_MODEL',
      async detectLocalAvailability() { return { ok: true, ready: true }; },
      async testGenerate() { throw new Error('not used'); }
    };
    const localProvider = createLocalXttsProvider({ deps: { voiceEngine: fakeEngine } });
    const catalog = createVoiceCatalog();
    const registered = catalog.registerProvider(localProvider);
    expect(registered.id).toBe('local-xtts');
    expect(registered.isLocal).toBe(true);
    expect(registered.authModes).toEqual(['local-service']);
    catalog.registerVoice({
      voiceId: 'legacy-profile-1',
      providerId: 'local-xtts',
      modelId: 'xtts-v2',
      source: 'local',
      profileId: 'profile-1'
    });
    const eff = catalog.resolveConfig({
      providerId: 'local-xtts', modelId: 'xtts-v2', voiceId: 'legacy-profile-1'
    });
    expect(eff.capabilities.contentTts).toBe(true);
    expect(eff.capabilities.realtimeConversation).toBe(false);
    expect(eff.capabilities.formats).toEqual(['wav']);
    expect(eff.capabilities.sampleRates).toEqual([22050]);
    expect(eff.voice.profileId).toBe('profile-1');
    expect(eff.capabilities.voiceClone).toBe(false);
    const adapter = catalog.createContentAdapter('local-xtts');
    expect(contracts.validateContentAdapter(adapter).ok).toBe(true);
    // Voice layer can only narrow the local provider.
    catalog.registerVoice({
      voiceId: 'local-narrow', providerId: 'local-xtts', modelId: 'xtts-v2', source: 'local',
      capabilities: { voiceClone: true, contentTts: true, formats: ['wav'] }
    });
    const narrowed = catalog.getEffectiveCapabilities({ providerId: 'local-xtts', modelId: 'xtts-v2', voiceId: 'local-narrow' });
    expect(narrowed.voiceClone).toBe(false);
    expect(narrowed.contentTts).toBe(true);
  });
});
