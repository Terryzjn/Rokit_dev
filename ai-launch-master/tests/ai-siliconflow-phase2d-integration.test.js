'use strict';

// Phase 2D SiliconFlow (硅基流动) LLM + TTS capability/credential integration
// acceptance tests. Isolated SQLite, in-memory credential/legacy backends,
// mocked HTTP transport/fetch and virtual clock. Never touches real
// credentials, keytar, network or SiliconFlow APIs.

const fs = require('fs');
const path = require('path');
const catalog = require('../electron/ai/capability-catalog');
const { evaluatePolicy } = require('../electron/ai/policy');
const { computeScopeFingerprint, normalizeScope } = require('../electron/ai/registry');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const credentials = require('../electron/voice/credentials');
const siliconflow = require('../electron/voice/providers/siliconflow-tts');
const siliconflowGlobal = require('../electron/voice/providers/siliconflow-global-tts');
const onlineCatalog = require('../electron/voice/online-catalog');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const llm = require('../electron/llm');
const secretsModule = require('../electron/secrets');
const fx = require('./helpers/voice-expansion-fixtures');

const SF_SECRET = 'sk-test-siliconflow-phase2d-0123456789abcdef';
const SF_SECRET_B = 'sk-test-siliconflow-phase2d-rotated-9876543210fedcba';
const LEGACY_LLM_KEY = 'mock-legacy-siliconflow-llm-key-0001';
const LEGACY_TTS_KEY = 'mock-legacy-siliconflow-tts-key-0001';

const CAP_LLM = 'llm:siliconflow.chat';
const CAP_TTS = 'tts:siliconflow.content';
const CAP_G_LLM = 'llm:siliconflow-global.chat';
const CAP_G_TTS = 'tts:siliconflow-global.content';
const CAP_CLONE = 'tts:siliconflow.voice-clone';
const CAP_MGMT = 'tts:siliconflow.voice-management';
const CAP_DYN = 'tts:siliconflow.dynamic-voice';

const PROD_LLM = 'siliconflow-cn-chat';
const PROD_TTS = 'siliconflow-cn-audio-speech';
const PROD_G_LLM = 'siliconflow-global-chat';
const PROD_G_TTS = 'siliconflow-global-audio-speech';
const PROD_CLONE = 'siliconflow-cn-voice-upload';
const PROD_MGMT = 'siliconflow-cn-voice-management';
const PROD_DYN = 'siliconflow-cn-dynamic-voice';

const PROFILE_LLM = 'siliconflow-cn-chat-v1';
const PROFILE_TTS = 'siliconflow-cn-audio-speech-v1';
const ENDPOINT_URL = 'https://api.siliconflow.cn/v1/audio/speech';
const MODEL_ID = 'FunAudioLLM/CosyVoice2-0.5B';
const VOICES = ['alex', 'benjamin', 'charles', 'david', 'anna', 'bella', 'claire', 'diana'];

function makeMockHttp(state) {
  const st = state || {};
  st.calls = st.calls || [];
  return {
    calls: st.calls,
    request: async function (opts) {
      st.calls.push(opts);
      if (st.onRequest) {
        const r = st.onRequest(opts);
        if (r !== undefined) return r;
      }
      if (st.hang) return new Promise(function () { /* never settles */ });
      if (st.error) throw st.error;
      if (st.queue && st.queue.length) return st.queue.shift();
      return st.response;
    },
    downloadAudio: async function () { throw new Error('Phase 2D TTS tests do not expect a download'); }
  };
}

function makeTts(env, options) {
  const o = options || {};
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const http = o.http || makeMockHttp({ response: fx.makeRawResponse(200, fx.makeMp3(6, 3), 'audio/mpeg') });
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    httpClient: http,
    timeoutMs: o.timeoutMs
  });
  return { tts: tts, legacyBackend: legacyBackend, legacyCredStore: legacyCredStore, http: http };
}

function readTtsConfig(env) {
  return JSON.parse(fs.readFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), 'utf8'));
}

function writeTtsCredentialRef(env, providerId, value) {
  const payload = readTtsConfig(env);
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  payload.providers[providerId].credentialRef = value;
  fs.writeFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), JSON.stringify(payload, null, 2), 'utf8');
}

async function createCred(env, opts) {
  const input = {
    action: 'create',
    capabilityId: opts.capabilityId,
    newSecret: opts.secret,
    productScopeConfirm: opts.productScopeConfirm === undefined ? true : opts.productScopeConfirm,
    scope: opts.scope
  };
  if (opts.issuer !== undefined) input.issuer = opts.issuer;
  return env.service.secretInput(input);
}

function sfReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: siliconflow.PROVIDER_ID,
    modelId: MODEL_ID,
    voiceId: 'alex',
    text: 'hello siliconflow tts',
    format: 'wav',
    sampleRate: 24000
  }, overrides || {});
}

function makeSfProvider(transport, credentialStore, extra) {
  const o = extra || {};
  const cfg = Object.assign(fx.siliconflowConfig({ format: 'wav', sampleRate: 24000 }), o.config || {});
  const opts = Object.assign({
    credentialStore: credentialStore,
    httpClient: transport,
    binding: { workspaceId: '', region: 'cn' },
    config: cfg
  }, o);
  opts.config = cfg;
  return siliconflow.createSiliconflowTtsProvider(opts).createContentAdapter();
}

async function captureError(promise) {
  try { await promise; } catch (e) { return e; }
  throw new Error('expected rejection');
}

function okAudioResponse() {
  return fx.makeRawResponse(200, fx.makeWav({ sampleRate: 24000, dataBytes: 4800 }), 'audio/wav');
}

describe('Phase 2D SiliconFlow · A Catalog, official endpoints and strict isolation', function () {
  it('publishes CN pilot LLM/TTS, isolated Global pilot TTS and separate non-pilot advanced voice capabilities', function () {
    expect(catalog.assertCatalogIntegrity()).toEqual({ ok: true, issues: [] });
    const pilotIds = catalog.listCapabilities({ pilotOnly: true }).map(function (c) { return c.capabilityId; }).sort();
    expect(pilotIds).toEqual([
      'llm:deepseek.chat', 'llm:gemini.chat', 'llm:openai.chat', 'llm:siliconflow.chat', 'llm:volcengine.chat',
      'tts:aliyun-cosyvoice.content', 'tts:aliyun-qwen.content',
      'tts:bigmodel.content', 'tts:deepseek.content', 'tts:google-gemini.content',
      'tts:minimax-native-cn-ws.content', 'tts:minimax-native-cn.content',
      'tts:minimax-native-ws.content', 'tts:minimax-native.content',
      'tts:openai-gpt.content', 'tts:siliconflow-global.content', 'tts:siliconflow.content',
      'tts:tencent-tokenhub.content', 'tts:volc-doubao.content'
    ]);
    expect(pilotIds.length).toBe(19);

    const llmCap = catalog.getCapability(CAP_LLM);
    expect(llmCap).toMatchObject({
      issuer: 'siliconflow-cn', surface: 'llm', consumerId: 'llm:siliconflow',
      providerId: 'siliconflow', apiProduct: PROD_LLM,
      authAdapter: 'bearer', authScheme: 'bearer',
      implementationStatus: 'implemented', pilot: true, reusable: true
    });
    expect(llmCap.endpointProfile).toEqual({
      profileId: PROFILE_LLM, protocol: 'https', transport: 'http', method: 'POST',
      hostByRegion: { cn: 'api.siliconflow.cn' }, path: '/v1/chat/completions',
      regionScoped: true, workspaceScoped: false, confirmed: true
    });
    expect(llmCap.requirements).toMatchObject({
      regions: ['cn'], workspaceRequired: false, endpointHosts: ['api.siliconflow.cn']
    });
    expect(llmCap.requirements.forbiddenIssuers).toContain('siliconflow-global');
    expect(llmCap.requirements.allowedAccountTypes).toEqual(['payg', 'unknown']);
    expect(llmCap.implementationNotes).toMatch(/credentialRef/);

    const ttsCap = catalog.getCapability(CAP_TTS);
    expect(ttsCap).toMatchObject({
      issuer: 'siliconflow-cn', surface: 'voice-online', consumerId: 'voice:siliconflow',
      providerId: 'siliconflow', apiProduct: PROD_TTS,
      authAdapter: 'bearer', authScheme: 'bearer',
      implementationStatus: 'implemented', pilot: true, reusable: true
    });
    expect(ttsCap.models).toEqual([MODEL_ID]);
    expect(ttsCap.voices).toEqual(VOICES);
    expect(ttsCap.endpointProfile).toEqual({
      profileId: PROFILE_TTS, protocol: 'https', transport: 'http', method: 'POST',
      hostByRegion: { cn: 'api.siliconflow.cn' }, path: '/v1/audio/speech',
      regionScoped: true, workspaceScoped: false, confirmed: true
    });
    expect(ttsCap.requirements).toMatchObject({
      regions: ['cn'], workspaceRequired: false, endpointHosts: ['api.siliconflow.cn']
    });
    expect(ttsCap.requirements.forbiddenIssuers).toContain('siliconflow-global');
    expect(ttsCap.implementationNotes).toMatch(/HTTP whole-response/);
    expect(ttsCap.implementationNotes).toMatch(/stream/);
    expect(ttsCap.implementationNotes).toMatch(/product-scope/);
    expect(ttsCap.implementationNotes).toMatch(/voice clone/);

    const gLlm = catalog.getCapability(CAP_G_LLM);
    expect(gLlm).toMatchObject({
      issuer: 'siliconflow-global', surface: 'llm', consumerId: 'llm:siliconflow-global',
      providerId: 'siliconflow-global', apiProduct: PROD_G_LLM,
      authAdapter: 'bearer', authScheme: 'bearer',
      implementationStatus: 'not_implemented', pilot: false, reusable: false
    });
    expect(gLlm.requirements).toMatchObject({ regions: ['global'], endpointHosts: ['api.siliconflow.com'] });
    expect(gLlm.requirements.forbiddenIssuers).toContain('siliconflow-cn');
    expect(gLlm.endpointProfile).toMatchObject({
      profileId: 'siliconflow-global-chat-v1', hostByRegion: { global: 'api.siliconflow.com' },
      path: '/v1/chat/completions', confirmed: true
    });

    const gTts = catalog.getCapability(CAP_G_TTS);
    expect(gTts).toMatchObject({
      issuer: 'siliconflow-global', surface: 'voice-online', consumerId: 'voice:siliconflow-global',
      providerId: 'siliconflow-global', apiProduct: PROD_G_TTS,
      authAdapter: 'bearer', authScheme: 'bearer',
      implementationStatus: 'implemented', pilot: true, reusable: true
    });
    expect(gTts.models).toEqual([MODEL_ID]);
    expect(gTts.voices).toEqual(VOICES);
    expect(gTts.requirements).toMatchObject({ regions: ['global'], endpointHosts: ['api.siliconflow.com'] });
    expect(gTts.requirements.forbiddenIssuers).toContain('siliconflow-cn');
    expect(gTts.endpointProfile).toMatchObject({
      profileId: 'siliconflow-global-audio-speech-v1', hostByRegion: { global: 'api.siliconflow.com' },
      path: '/v1/audio/speech', confirmed: true
    });

    const advanced = [
      [CAP_CLONE, PROD_CLONE, '/v1/uploads/audio/voice'],
      [CAP_MGMT, PROD_MGMT, '/v1/audio/voice/list'],
      [CAP_DYN, PROD_DYN, '/v1/audio/speech']
    ];
    for (const t of advanced) {
      const cap = catalog.getCapability(t[0]);
      expect(cap, t[0]).toBeTruthy();
      expect(cap).toMatchObject({
        issuer: 'siliconflow-cn', surface: 'voice-online', providerId: 'siliconflow',
        apiProduct: t[1], authAdapter: 'bearer', authScheme: 'bearer',
        implementationStatus: 'not_implemented', pilot: false, reusable: false
      });
      expect(cap.endpointProfile.path).toBe(t[2]);
      expect(cap.endpointProfile.hostByRegion).toEqual({ cn: 'api.siliconflow.cn' });
      expect(cap.requirements.forbiddenIssuers).toContain('siliconflow-global');
    }
    expect(catalog.getCapability(CAP_CLONE).implementationNotes).toMatch(/real-name/);
    expect(catalog.getCapability(CAP_MGMT).implementationNotes).toMatch(/deletions/);
    expect(catalog.getCapability(CAP_DYN).implementationNotes).toMatch(/references/);

    expect(catalog.listApiProductsForIssuer('siliconflow-cn').slice().sort())
      .toEqual([PROD_LLM, PROD_TTS, PROD_CLONE, PROD_MGMT, PROD_DYN].sort());
    expect(catalog.listApiProductsForIssuer('siliconflow-global').slice().sort())
      .toEqual([PROD_G_LLM, PROD_G_TTS].sort());
    expect(catalog.findCapabilityByProvider('voice-online', 'siliconflow').capabilityId).toBe(CAP_TTS);
    expect(catalog.findCapabilityByProvider('voice-online', 'siliconflow-global').capabilityId).toBe(CAP_G_TTS);
  });

  it('registers SiliconFlow CN/Global system voices and engine metadata with hard cross-site isolation, without implementing advanced voice features', function () {
    const online = onlineCatalog.createOnlineVoiceCatalog();
    const providerIds = online.listProviders().map(function (p) { return p.id; });
    expect(providerIds).toContain('siliconflow');
    expect(providerIds).toContain('siliconflow-global');
    const globalProvider = online.getProvider('siliconflow-global');
    expect(globalProvider).toBeTruthy();
    expect(globalProvider.kind).toBe('ONLINE_SERVICE');
    expect(globalProvider.authModes).toEqual(['api-key']);
    expect(online.getProvider('siliconflow').kind).toBe('ONLINE_SERVICE');
    // Cross-site isolation is asserted on the authoritative adapter constants:
    // the Global adapter must never resolve to the China host or China issuer.
    expect(siliconflowGlobal.ISSUER).toBe('siliconflow-global');
    expect(siliconflowGlobal.API_PRODUCT).toBe(PROD_G_TTS);
    expect(siliconflowGlobal.ENDPOINT_URL).toBe('https://api.siliconflow.com/v1/audio/speech');
    expect(siliconflowGlobal.ENDPOINT_PROFILE.hostByRegion).toEqual({ global: 'api.siliconflow.com' });
    expect(siliconflowGlobal.ENDPOINT_URL).not.toContain('api.siliconflow.cn');
    expect(online.getProvider('siliconflow').authModes).toEqual(['api-key']);

    const voices = online.listVoices({ providerId: 'siliconflow' });
    expect(voices.length).toBe(8);
    expect(voices.map(function (v) { return v.externalVoiceId; }).sort()).toEqual(VOICES.slice().sort());
    for (const v of voices) {
      expect(v.source).toBe('system');
      expect(v.modelId).toBe(MODEL_ID);
      expect(v.meta).toMatchObject({
        vendor: 'siliconflow', regionScoped: true, regions: 'cn',
        issuer: 'siliconflow-cn', language: 'multi'
      });
    }
    expect(online.listVoices({ providerId: 'siliconflow', source: 'cloned' })).toEqual([]);

    const globalVoices = online.listVoices({ providerId: 'siliconflow-global' });
    expect(globalVoices.length).toBe(8);
    expect(globalVoices.map(function (v) { return v.externalVoiceId; }).sort()).toEqual(VOICES.slice().sort());
    for (const v of globalVoices) {
      expect(v.source).toBe('system');
      expect(v.modelId).toBe(MODEL_ID);
      expect(v.meta).toMatchObject({
        regionScoped: true, regions: 'global', issuer: 'siliconflow-global'
      });
    }
    expect(online.listVoices({ providerId: 'siliconflow-global', source: 'cloned' })).toEqual([]);

    expect(siliconflow.PROVIDER_ID).toBe('siliconflow');
    expect(siliconflow.ISSUER).toBe('siliconflow-cn');
    expect(siliconflow.API_PRODUCT).toBe(PROD_TTS);
    expect(siliconflow.AUTH_SCHEME).toBe('bearer');
    expect(siliconflow.ENDPOINT_URL).toBe(ENDPOINT_URL);
    expect(siliconflow.ENDPOINT_PROFILE.profileId).toBe(PROFILE_TTS);
    expect(siliconflow.CAPABILITIES).toMatchObject({
      contentTts: true, streaming: 'none', timestamps: 'none', ssml: false,
      rateControl: true, pitchControl: false, voiceClone: false, voiceDesign: false,
      multiSpeaker: false, maxCharsPerRequest: 128000, cancel: true
    });
    expect(JSON.stringify(siliconflow.CAPABILITIES)).not.toMatch(/apiKey|secret/i);

    const env = createEnv();
    const made = makeTts(env);
    try {
      const engine = made.tts.listOnlineEngines().filter(function (e) { return e.id === 'siliconflow'; })[0];
      expect(engine).toBeTruthy();
      expect(engine).toMatchObject({
        id: 'siliconflow', label: '硅基流动 SiliconFlow', kind: 'ONLINE_SERVICE',
        implemented: true, online: true, isLocal: false,
        issuer: 'siliconflow-cn', apiProduct: PROD_TTS, authScheme: 'bearer',
        transport: 'http-whole-response', voiceClone: false, voiceDesign: false, voiceManagement: false
      });
      expect(engine.endpointProfile.profileId).toBe(PROFILE_TTS);
      expect(engine.capabilities).toMatchObject({
        contentTts: true, streaming: 'none', timestamps: 'none', ssml: false,
        rateControl: true, pitchControl: false, cancel: true
      });
      expect(engine.defaults).toMatchObject({
        region: 'cn', modelId: MODEL_ID, voiceId: 'alex', format: 'mp3', sampleRate: 44100,
        speed: 1, gain: 0, stream: false
      });
      expect(engine.supportedRegions).toEqual(['cn']);
      expect(engine.supportedFormats).toEqual(['mp3', 'opus', 'wav', 'pcm']);
      expect(engine.sampleRatesByFormat).toEqual({
        mp3: [32000, 44100], opus: [48000], wav: [8000, 16000, 24000, 32000, 44100],
        pcm: [8000, 16000, 24000, 32000, 44100]
      });
      expect(engine.voices.length).toBe(8);
      expect(engine.models.map(function (m) { return m.modelId; })).toEqual([MODEL_ID]);
      expect(engine.parameterControls.map(function (p) { return p.key; })).toEqual(['speed', 'gain', 'stream']);
    } finally {
      env.cleanup();
    }
  });

  it('enforces cross-site isolation in policy and refuses non-pilot advanced/Global capabilities', async function () {
    let env = createEnv();
    try {
      await env.service.initialize();
      for (const capId of [CAP_G_LLM, CAP_CLONE, CAP_MGMT, CAP_DYN]) {
        const created = await env.service.secretInput({
          action: 'create', capabilityId: capId, newSecret: SF_SECRET,
          productScopeConfirm: true, scope: { accountType: 'payg', region: 'cn' }
        });
        expect(created.ok, capId).toBe(false);
        expect(created.reasonCode, capId).toBe('capability_not_pilot');
        const bindRes = env.service.bind({
          capabilityId: capId,
          credentialRef: { credentialId: 'cred_synthetic', issuer: 'siliconflow-cn' }
        });
        expect(bindRes.ok, capId).toBe(false);
        expect(bindRes.reasonCode, capId).toBe('capability_not_pilot');
      }

      // Global TTS is now an implemented pilot, so it is no longer refused as
      // non-pilot; a cn-scoped credential must still be refused for cross-site
      // isolation reasons (never silently accepted).
      const globalTtsCreate = await env.service.secretInput({
        action: 'create', capabilityId: CAP_G_TTS, newSecret: SF_SECRET,
        productScopeConfirm: true, scope: { accountType: 'payg', region: 'cn' }
      });
      expect(globalTtsCreate.ok).toBe(false);
      expect(globalTtsCreate.reasonCode).toBe('scope_mismatch');
      const globalTtsBind = env.service.bind({
        capabilityId: CAP_G_TTS,
        credentialRef: { credentialId: 'cred_synthetic', issuer: 'siliconflow-cn' }
      });
      expect(globalTtsBind.ok).toBe(false);
      expect(globalTtsBind.reasonCode).toBe('issuer_mismatch');

      const cnCred = await createCred(env, {
        capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
      });
      expect(cnCred.ok).toBe(true);

      const globalCred = insertActiveCredential(env, {
        issuer: 'siliconflow-global', secret: SF_SECRET,
        scope: {
          region: 'global', workspaceId: null, accountType: 'payg',
          productScope: [PROD_G_LLM], apiProducts: [PROD_G_LLM]
        }
      });
      const crossSite = evaluatePolicy({
        capability: catalog.getCapability(CAP_LLM),
        credential: globalCred,
        credentialRef: { credentialId: globalCred.credentialId, issuer: 'siliconflow-global' },
        context: {}
      });
      expect(crossSite.ok).toBe(false);
      expect(crossSite.reasonCode).toBe('issuer_mismatch');

      const globalPolicy = evaluatePolicy({
        capability: catalog.getCapability(CAP_G_TTS),
        credential: globalCred,
        credentialRef: { credentialId: globalCred.credentialId, issuer: 'siliconflow-global' },
        context: {}
      });
      expect(globalPolicy.ok).toBe(false);
      expect(globalPolicy.reasonCode).toBe('scope_mismatch');
      expect(globalPolicy.scopeDetail && globalPolicy.scopeDetail.field).toBe('api_product');

      const ref = { credentialId: cnCred.credentialId, issuer: 'siliconflow-cn' };
      const wrongHost = env.service.preview({
        capabilityId: CAP_LLM, credentialRef: ref, context: { endpointHost: 'api.siliconflow.com' }
      });
      expect(wrongHost.ok).toBe(false);
      expect(wrongHost.reasonCode).toBe('scope_mismatch');
      expect(wrongHost.scopeDetail && wrongHost.scopeDetail.field).toBe('endpoint_host');

      const wrongProfile = env.service.preview({
        capabilityId: CAP_LLM, credentialRef: ref,
        context: { endpointHost: 'api.siliconflow.cn', endpointProfileId: 'siliconflow-global-chat-v1' }
      });
      expect(wrongProfile.ok).toBe(false);
      expect(wrongProfile.reasonCode).toBe('scope_mismatch');
      expect(wrongProfile.scopeDetail && wrongProfile.scopeDetail.field).toBe('endpoint_profile');

      const wrongRegion = env.service.preview({
        capabilityId: CAP_LLM, credentialRef: ref, context: { region: 'global' }
      });
      expect(wrongRegion.ok).toBe(false);
      expect(wrongRegion.reasonCode).toBe('scope_mismatch');
      expect(wrongRegion.scopeDetail && wrongRegion.scopeDetail.field).toBe('region');

      const crossIssuerCreate = await env.service.secretInput({
        action: 'create', capabilityId: CAP_LLM, newSecret: SF_SECRET,
        issuer: 'siliconflow-global', productScopeConfirm: true,
        scope: { accountType: 'payg', region: 'cn' }
      });
      expect(crossIssuerCreate.ok).toBe(false);
    } finally {
      env.cleanup();
    }
  });
});

describe('Phase 2D SiliconFlow · B Binding, explicit cross-product reuse and scope updates', function () {
  let env;
  beforeEach(function () { llm.setAiCredentialService(null); });
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('single-product LLM credential cannot be bound or resolved for TTS', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    const cred = env.registry.getCredential(created.credentialId);
    expect(cred.issuer).toBe('siliconflow-cn');
    expect(cred.scope.apiProducts).toEqual([PROD_LLM]);
    expect(cred.scope.productScope).toEqual([PROD_LLM]);
    expect(cred.scopeFingerprint).toBe(computeScopeFingerprint('siliconflow-cn', normalizeScope(cred.scope), cred.authScheme));

    const bindTts = env.service.bind({
      capabilityId: CAP_TTS,
      credentialRef: { credentialId: cred.credentialId, issuer: 'siliconflow-cn' },
      productScopeConfirm: [PROD_LLM, PROD_TTS]
    });
    expect(bindTts.ok).toBe(false);
    expect(bindTts.reasonCode).toBe('scope_mismatch');
    expect(bindTts.scopeDetail && bindTts.scopeDetail.field).toBe('api_product');

    const prev = env.service.preview({
      capabilityId: CAP_TTS,
      credentialRef: { credentialId: cred.credentialId, issuer: 'siliconflow-cn' },
      context: {}
    });
    expect(prev.ok).toBe(false);
    expect(prev.reasonCode).toBe('scope_mismatch');
  });

  it('single-product TTS credential cannot be bound or resolved for LLM', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_TTS, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    const bindLlm = env.service.bind({
      capabilityId: CAP_LLM,
      credentialRef: { credentialId: created.credentialId, issuer: 'siliconflow-cn' },
      productScopeConfirm: [PROD_LLM, PROD_TTS]
    });
    expect(bindLlm.ok).toBe(false);
    expect(bindLlm.reasonCode).toBe('scope_mismatch');
    expect(bindLlm.scopeDetail && bindLlm.scopeDetail.field).toBe('api_product');
  });

  it('CN LLM/TTS credential reuse requires explicit product-scope confirmation and separate ConsumerBindings', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET,
      productScopeConfirm: [PROD_LLM, PROD_TTS],
      scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    const credId = created.credentialId;
    const ref = { credentialId: credId, issuer: 'siliconflow-cn' };
    const cred = env.registry.getCredential(credId);
    expect(cred.scope.apiProducts.slice().sort()).toEqual([PROD_LLM, PROD_TTS].sort());
    expect(cred.scope.productScope.slice().sort()).toEqual([PROD_LLM, PROD_TTS].sort());
    expect(cred.scopeFingerprint).toBe(computeScopeFingerprint('siliconflow-cn', normalizeScope(cred.scope), cred.authScheme));
    expect(env.registry.listBindings({ credentialId: credId }).map(function (b) { return b.capabilityId; }))
      .toEqual([CAP_LLM]);

    const noConfirm = env.service.bind({ capabilityId: CAP_TTS, credentialRef: ref });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('product_scope_unconfirmed');

    const partial = env.service.bind({
      capabilityId: CAP_TTS, credentialRef: ref, productScopeConfirm: [PROD_TTS]
    });
    expect(partial.ok).toBe(false);
    expect(partial.reasonCode).toBe('product_scope_unconfirmed');

    const malformed = env.service.bind({
      capabilityId: CAP_TTS, credentialRef: ref, productScopeConfirm: [PROD_LLM, '  ']
    });
    expect(malformed.ok).toBe(false);
    expect(malformed.reasonCode).toBe('product_scope_unconfirmed');

    const mismatchObj = env.service.bind({
      capabilityId: CAP_TTS, credentialRef: ref,
      productScopeConfirm: { apiProducts: [PROD_LLM, PROD_TTS], productScope: [PROD_LLM] }
    });
    expect(mismatchObj.ok).toBe(false);
    expect(mismatchObj.reasonCode).toBe('product_scope_unconfirmed');

    const confirmed = env.service.bind({
      capabilityId: CAP_TTS, credentialRef: ref, productScopeConfirm: [PROD_LLM, PROD_TTS]
    });
    expect(confirmed.ok).toBe(true);
    const bindings = env.registry.listBindings({ credentialId: credId });
    expect(bindings.map(function (b) { return b.capabilityId; }).sort()).toEqual([CAP_LLM, CAP_TTS].sort());
    expect(bindings.every(function (b) { return b.status === 'active' || b.status === undefined || b.status === null; })).toBe(true);

    expect(env.service.consumerStatus('llm:siliconflow').blocking).toBe(false);
    expect(env.service.consumerStatus('voice:siliconflow').blocking).toBe(false);
    expect(env.service.preview({ capabilityId: CAP_LLM, credentialRef: ref, context: {} }).ok).toBe(true);
    expect(env.service.preview({ capabilityId: CAP_TTS, credentialRef: ref, context: {} }).ok).toBe(true);

    const ver = env.service.recordVerification({
      credentialId: credId, capabilityId: CAP_LLM, result: 'passed', model: MODEL_ID
    });
    expect(ver.ok).toBe(true);
    const rec = env.registry.getVerification(ver.verification.verificationId);
    expect(rec.capabilityId).toBe(CAP_LLM);
    expect(rec.issuer).toBe('siliconflow-cn');
    expect(rec.scopeFingerprint).toBe(cred.scopeFingerprint);
    expect(rec.result).toBe('passed');
    expect(env.service.consumerStatus('llm:siliconflow').verificationState).toBe('verified');
  });

  it('isolates issuers, unknown products, bad scopes and revoked credentials', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'siliconflow-cn' };

    const wrongIssuer = env.service.bind({
      capabilityId: CAP_LLM,
      credentialRef: { credentialId: created.credentialId, issuer: 'siliconflow-global' }
    });
    expect(wrongIssuer.ok).toBe(false);
    expect(wrongIssuer.reasonCode).toBe('issuer_mismatch');

    const globalAsCn = env.service.bind({
      capabilityId: CAP_TTS,
      credentialRef: { credentialId: created.credentialId, issuer: 'openai' },
      productScopeConfirm: [PROD_LLM, PROD_TTS]
    });
    expect(globalAsCn.ok).toBe(false);
    expect(globalAsCn.reasonCode).toBe('issuer_mismatch');

    const unknownProduct = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET,
      productScopeConfirm: [PROD_LLM, 'bogus-product'],
      scope: { accountType: 'payg', region: 'cn' }
    });
    expect(unknownProduct.ok).toBe(false);
    expect(unknownProduct.reasonCode).toBe('invalid_product_scope');

    const globalProduct = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET,
      productScopeConfirm: [PROD_LLM, PROD_G_TTS],
      scope: { accountType: 'payg', region: 'cn' }
    });
    expect(globalProduct.ok).toBe(false);
    expect(globalProduct.reasonCode).toBe('invalid_product_scope');

    const badRegion = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'global' }
    });
    expect(badRegion.ok).toBe(false);
    expect(badRegion.reasonCode).toBe('scope_mismatch');
    expect(badRegion.scopeDetail && badRegion.scopeDetail.field).toBe('region');

    const badAccount = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'subscription', region: 'cn' }
    });
    expect(badAccount.ok).toBe(false);
    expect(badAccount.reasonCode).toBe('scope_mismatch');
    expect(badAccount.scopeDetail && badAccount.scopeDetail.field).toBe('account_type');

    const noConfirmCreate = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, productScopeConfirm: false
    });
    expect(noConfirmCreate.ok).toBe(false);
    expect(noConfirmCreate.reasonCode).toBe('product_scope_unconfirmed');

    const rev = await env.service.revoke({ credentialId: created.credentialId });
    expect(rev.ok).toBe(true);
    const afterRevoke = env.service.bind({
      capabilityId: CAP_TTS, credentialRef: ref, productScopeConfirm: [PROD_LLM, PROD_TTS]
    });
    expect(afterRevoke.ok).toBe(false);
    expect(afterRevoke.reasonCode).toBe('credential_revoked');
  });

  it('requires explicit confirmation before adding products, invalidates verification and rechecks bindings', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    const credId = created.credentialId;
    const oldFingerprint = env.registry.getCredential(credId).scopeFingerprint;
    const v = env.service.recordVerification({
      credentialId: credId, capabilityId: CAP_LLM, result: 'passed', model: MODEL_ID
    });
    expect(v.ok).toBe(true);
    expect(env.service.consumerStatus('llm:siliconflow').verificationState).toBe('verified');

    const noConfirm = env.service.updateScope({
      credentialId: credId,
      scope: { apiProducts: [PROD_LLM, PROD_TTS], productScope: [PROD_LLM, PROD_TTS] }
    });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('product_scope_unconfirmed');
    expect(env.registry.getCredential(credId).scopeRevision).toBe(0);
    expect(env.registry.getVerification(v.verification.verificationId).invalidatedAt).toBeNull();

    const malformed = env.service.updateScope({ credentialId: credId, scope: { unexpected: 'x' } });
    expect(malformed.ok).toBe(false);
    expect(malformed.reasonCode).toBe('invalid_scope');

    const inconsistent = env.service.updateScope({
      credentialId: credId,
      scope: { apiProducts: [PROD_LLM, PROD_TTS], productScope: [PROD_LLM] },
      productScopeConfirm: [PROD_LLM, PROD_TTS]
    });
    expect(inconsistent.ok).toBe(false);
    expect(inconsistent.reasonCode).toBe('invalid_scope');

    const confirmed = env.service.updateScope({
      credentialId: credId,
      scope: { apiProducts: [PROD_LLM, PROD_TTS], productScope: [PROD_LLM, PROD_TTS] },
      productScopeConfirm: [PROD_LLM, PROD_TTS]
    });
    expect(confirmed.ok).toBe(true);
    expect(confirmed.scopeRevision).toBeGreaterThanOrEqual(1);
    const updated = env.registry.getCredential(credId);
    expect(updated.scopeFingerprint).not.toBe(oldFingerprint);
    expect(updated.scopeFingerprint).toBe(computeScopeFingerprint('siliconflow-cn', normalizeScope(updated.scope), updated.authScheme));
    const oldVer = env.registry.getVerification(v.verification.verificationId);
    expect(oldVer.invalidatedAt).toBeTruthy();
    expect(oldVer.invalidatedReason).toBe('scope_changed');

    const bindTts = env.service.bind({
      capabilityId: CAP_TTS,
      credentialRef: { credentialId: credId, issuer: 'siliconflow-cn' },
      productScopeConfirm: [PROD_LLM, PROD_TTS]
    });
    expect(bindTts.ok).toBe(true);

    const shrink = env.service.updateScope({
      credentialId: credId, scope: { apiProducts: [PROD_LLM], productScope: [PROD_LLM] }
    });
    expect(shrink.ok).toBe(false);
    expect(shrink.reasonCode).toBe('scope_mismatch');
    expect(env.registry.getCredential(credId).scope.apiProducts.slice().sort()).toEqual([PROD_LLM, PROD_TTS].sort());

    const rev = await env.service.revoke({ credentialId: credId });
    expect(rev.ok).toBe(true);
  });

  it('rotation invalidates old verification records for SiliconFlow credentials', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_TTS, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    const v = env.service.recordVerification({
      credentialId: created.credentialId, capabilityId: CAP_TTS, result: 'passed', model: MODEL_ID
    });
    expect(v.ok).toBe(true);
    const rot = await env.service.secretInput({
      action: 'rotate', credentialId: created.credentialId, newSecret: SF_SECRET_B
    });
    expect(rot.ok).toBe(true);
    const old = env.registry.getVerification(v.verification.verificationId);
    expect(old.invalidatedAt).toBeTruthy();
    const st = env.service.consumerStatus('voice:siliconflow');
    expect(['invalidated', 'unverified']).toContain(st.verificationState);
  });
});

describe('Phase 2D SiliconFlow · C Resolver integrity and leases', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('acquires a lease before reading the secret, releases it after use, and never reads secrets on preview', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'siliconflow-cn' };

    let reads = 0;
    const origRead = env.secretStore.readSecret;
    env.secretStore.readSecret = async function () {
      reads++;
      const row = env.store.get("SELECT COUNT(*) AS c FROM ai_credential_leases WHERE status='active'");
      expect(Number(row.c)).toBeGreaterThan(0);
      return origRead.apply(this, arguments);
    };

    const preview = env.service.preview({ capabilityId: CAP_LLM, credentialRef: ref, context: {} });
    expect(preview.ok).toBe(true);
    expect(reads).toBe(0);

    const res = await env.service.resolveForUse({
      capabilityId: CAP_LLM, credentialRef: ref, context: {}
    });
    expect(res.ok).toBe(true);
    expect(reads).toBe(1);
    expect(res.secretValue).toBe(SF_SECRET);
    expect(Object.keys(res)).not.toContain('secretValue');
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(1);
    expect(JSON.stringify(preview)).not.toContain(SF_SECRET);
    await res.release();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('fails closed on product-field mismatch, bad fingerprint and unknown product before reading secrets', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'siliconflow-cn' };
    let reads = 0;
    const origRead = env.secretStore.readSecret;
    env.secretStore.readSecret = async function () { reads++; return origRead.apply(this, arguments); };

    const mismatchScope = normalizeScope({
      region: 'cn', workspaceId: null, accountType: 'payg',
      productScope: [PROD_TTS], apiProducts: [PROD_LLM]
    });
    env.store.run('UPDATE ai_credentials SET scope_json = ? WHERE credential_id = ?',
      [JSON.stringify(mismatchScope), ref.credentialId]);
    let out = env.service.preview({ capabilityId: CAP_LLM, credentialRef: ref, context: {} });
    expect(out.ok).toBe(false);
    expect(out.reasonCode).toBe('invalid_scope');
    let res = await env.service.resolveForUse({ capabilityId: CAP_LLM, credentialRef: ref, context: {} });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('invalid_scope');
    expect(reads).toBe(0);
    expect(env.leaseManager.listValidLeases(ref.credentialId, env.clock.iso()).length).toBe(0);

    env.store.run('UPDATE ai_credentials SET scope_json = ?, scope_fingerprint = ? WHERE credential_id = ?',
      [JSON.stringify(created.credential.scope), 'sha256:deadbeef', ref.credentialId]);
    out = env.service.preview({ capabilityId: CAP_LLM, credentialRef: ref, context: {} });
    expect(out.ok).toBe(false);
    expect(out.reasonCode).toBe('scope_mismatch');
    expect(out.scopeDetail && out.scopeDetail.field).toBe('scope_fingerprint');
    res = await env.service.resolveForUse({ capabilityId: CAP_LLM, credentialRef: ref, context: {} });
    expect(res.ok).toBe(false);
    expect(reads).toBe(0);
    expect(env.leaseManager.listValidLeases(ref.credentialId, env.clock.iso()).length).toBe(0);

    const bogusScope = normalizeScope({
      region: 'cn', workspaceId: null, accountType: 'payg',
      productScope: [PROD_LLM, 'bogus'], apiProducts: [PROD_LLM, 'bogus']
    });
    env.store.run('UPDATE ai_credentials SET scope_json = ?, scope_fingerprint = ? WHERE credential_id = ?',
      [JSON.stringify(bogusScope), computeScopeFingerprint('siliconflow-cn', bogusScope, created.credential.authScheme), ref.credentialId]);
    out = env.service.preview({ capabilityId: CAP_LLM, credentialRef: ref, context: {} });
    expect(out.ok).toBe(false);
    expect(out.reasonCode).toBe('invalid_product_scope');
    expect(reads).toBe(0);
  });
});

describe('Phase 2D SiliconFlow · D LLM integration', function () {
  let env;
  let originalFetch;
  let getApiKeySpy;
  beforeEach(function () {
    llm.setAiCredentialService(null);
    originalFetch = globalThis.fetch;
    getApiKeySpy = vi.spyOn(secretsModule, 'getApiKey').mockResolvedValue(LEGACY_LLM_KEY);
  });
  afterEach(function () {
    globalThis.fetch = originalFetch;
    llm.setAiCredentialService(null);
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  it('resolves an explicit CN credentialRef, sends Bearer to /v1/chat/completions, holds lease and releases it', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    expect(created.credential.issuer).toBe('siliconflow-cn');
    llm.setAiCredentialService(env.service);
    const envCred = env;

    let leasesDuringFetch = [];
    const fetchMock = vi.fn(async function (url, init) {
      leasesDuringFetch = envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso());
      expect(String(url)).toBe('https://api.siliconflow.cn/v1/chat/completions');
      expect(init.headers.Authorization).toBe('Bearer ' + SF_SECRET);
      expect(init.headers['Content-Type']).toBe('application/json');
      return {
        ok: true,
        status: 200,
        json: async function () {
          return { model: 'deepseek-ai/DeepSeek-V4-Flash', choices: [{ message: { content: 'siliconflow-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;

    const result = await llm.chatCompleteDetailed({
      provider: 'siliconflow',
      base_url: 'https://api.siliconflow.cn/v1',
      model: 'deepseek-ai/DeepSeek-V4-Flash',
      credentialRefs: { siliconflow: { credentialId: created.credentialId, issuer: 'siliconflow-cn' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });

    expect(result.ok).toBe(true);
    expect(result.response.content).toBe('siliconflow-ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(leasesDuringFetch.length).toBe(1);
    expect(envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso()).length).toBe(0);
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(SF_SECRET);
    expect(JSON.stringify(env.service.listCredentials())).not.toContain(SF_SECRET);
    expect(JSON.stringify(env.service.consumerStatus('llm:siliconflow'))).not.toContain(SF_SECRET);
  });

  it('fails closed on malformed/missing/revoked refs, TTS-only scope, wrong issuer and wrong host without legacy fallback', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    const ttsOnly = await createCred(env, {
      capabilityId: CAP_TTS, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(ttsOnly.ok).toBe(true);
    llm.setAiCredentialService(env.service);

    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const base = {
      provider: 'siliconflow', base_url: 'https://api.siliconflow.cn/v1',
      model: 'deepseek-ai/DeepSeek-V4-Flash'
    };
    const req = { messages: [{ role: 'user', content: 'hi' }] };

    const malformed = await llm.chatCompleteDetailed(Object.assign({}, base, {
      credentialRefs: { siliconflow: { credentialId: created.credentialId } }
    }), req);
    expect(malformed.ok).toBe(false);
    expect(malformed.reasonCode).toBe('invalid_credential_ref');

    const blankRefs = await llm.chatCompleteDetailed(Object.assign({}, base, { credentialRefs: 'not-an-object' }), req);
    expect(blankRefs.ok).toBe(false);
    expect(blankRefs.reasonCode).toBe('invalid_credential_ref');

    const wrongIssuer = await llm.chatCompleteDetailed(Object.assign({}, base, {
      credentialRefs: { siliconflow: { credentialId: created.credentialId, issuer: 'siliconflow-global' } }
    }), req);
    expect(wrongIssuer.ok).toBe(false);
    expect(wrongIssuer.error.type).toBe('credential_unavailable');
    expect(wrongIssuer.reasonCode).toBe('issuer_mismatch');

    const wrongScope = await llm.chatCompleteDetailed(Object.assign({}, base, {
      credentialRefs: { siliconflow: { credentialId: ttsOnly.credentialId, issuer: 'siliconflow-cn' } }
    }), req);
    expect(wrongScope.ok).toBe(false);
    expect(wrongScope.error.type).toBe('credential_unavailable');
    expect(wrongScope.reasonCode).toBe('scope_mismatch');

    const wrongHost = await llm.chatCompleteDetailed(Object.assign({}, base, {
      base_url: 'https://api.siliconflow.com/v1',
      credentialRefs: { siliconflow: { credentialId: created.credentialId, issuer: 'siliconflow-cn' } }
    }), req);
    expect(wrongHost.ok).toBe(false);
    expect(wrongHost.error.type).toBe('credential_unavailable');
    expect(wrongHost.reasonCode).toBe('scope_mismatch');

    const missingCred = await llm.chatCompleteDetailed(Object.assign({}, base, {
      credentialRefs: { siliconflow: { credentialId: 'cred_does_not_exist', issuer: 'siliconflow-cn' } }
    }), req);
    expect(missingCred.ok).toBe(false);
    expect(missingCred.error.type).toBe('credential_unavailable');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify([malformed, blankRefs, wrongIssuer, wrongScope, wrongHost, missingCred])).not.toContain(SF_SECRET);

    const rv = await env.service.revoke({ credentialId: created.credentialId });
    expect(rv.ok).toBe(true);
    const revoked = await llm.chatCompleteDetailed(Object.assign({}, base, {
      credentialRefs: { siliconflow: { credentialId: created.credentialId, issuer: 'siliconflow-cn' } }
    }), req);
    expect(revoked.ok).toBe(false);
    expect(revoked.error.type).toBe('credential_unavailable');
    expect(revoked.reasonCode).toBe('credential_revoked');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();
  });

  it('fails closed on exhausted lease budget and releases the lease on fetch failure', async function () {
    env = createEnv({ leaseTtlMs: 100, startMs: Date.parse('2000-01-01T00:00:00.000Z') });
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(env.service);
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const exhausted = await llm.chatCompleteDetailed({
      provider: 'siliconflow', base_url: 'https://api.siliconflow.cn/v1',
      model: 'deepseek-ai/DeepSeek-V4-Flash',
      credentialRefs: { siliconflow: { credentialId: created.credentialId, issuer: 'siliconflow-cn' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(exhausted.ok).toBe(false);
    expect(exhausted.error.type).toBe('credential_unavailable');
    expect(exhausted.reasonCode).toBe('lease_budget_exhausted');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    env.clock.set(Date.now());
    const cred2 = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(cred2.ok).toBe(true);
    const failingFetch = vi.fn(async function () { throw new Error('network down'); });
    globalThis.fetch = failingFetch;
    const failed = await llm.chatCompleteDetailed({
      provider: 'siliconflow', base_url: 'https://api.siliconflow.cn/v1',
      model: 'deepseek-ai/DeepSeek-V4-Flash',
      credentialRefs: { siliconflow: { credentialId: cred2.credentialId, issuer: 'siliconflow-cn' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(failed.ok).toBe(false);
    expect(failingFetch).toHaveBeenCalledTimes(1);
    expect(env.leaseManager.listValidLeases(cred2.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('keeps the legacy path only when no explicit credentialRef is supplied', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    llm.setAiCredentialService(env.service);
    const fetchMock = vi.fn(async function (_url, init) {
      expect(init.headers.Authorization).toBe('Bearer ' + LEGACY_LLM_KEY);
      return {
        ok: true,
        status: 200,
        json: async function () {
          return { model: 'deepseek-ai/DeepSeek-V4-Flash', choices: [{ message: { content: 'legacy-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;
    const result = await llm.chatCompleteDetailed({
      provider: 'siliconflow', base_url: 'https://api.siliconflow.cn/v1',
      model: 'deepseek-ai/DeepSeek-V4-Flash'
    }, { messages: [{ role: 'user', content: 'legacy' }] });
    expect(result.ok).toBe(true);
    expect(result.response.content).toBe('legacy-ok');
    expect(getApiKeySpy).toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(LEGACY_LLM_KEY);
  });
});

describe('Phase 2D SiliconFlow · E Provider request/response semantics', function () {
  let originalFetch;
  beforeEach(function () { originalFetch = globalThis.fetch; });
  afterEach(function () { globalThis.fetch = originalFetch; });

  it('sends official JSON body, Bearer auth, model:voice prefix and accepts wav/mp3/opus/PCM', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const transport = fx.createMockTransport([{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]);
    const backend = credentials.createMemoryBackend();
    const credStore = credentials.createVoiceCredentialStore({ backend: backend });
    await credStore.setApiKey('siliconflow', 'mock-siliconflow-tts-key');
    const adapter = makeSfProvider(transport, credStore, { config: { gain: 2 } });
    const out = await adapter.synthesize(sfReq({ voiceId: 'bella', rate: 1.25, text: 'hello provider' }));

    expect(out.status).toBe('complete');
    expect(out.providerId).toBe('siliconflow');
    expect(out.modelId).toBe(MODEL_ID);
    expect(out.voiceId).toBe('bella');
    expect(out.audio.format).toBe('wav');
    expect(out.audio.mime).toBe('audio/wav');
    expect(out.audio.sampleRate).toBe(24000);
    expect(out.providerMeta).toMatchObject({
      contentStreaming: false, transport: 'http-whole-response',
      streamRequested: false, responseFormat: 'wav', requestedFormat: 'wav'
    });

    const call = transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe(ENDPOINT_URL);
    expect(call.headers.Authorization).toBe('Bearer mock-siliconflow-tts-key');
    expect(call.headers['Content-Type']).toBe('application/json');
    expect(call.headers.Accept).toBe('audio/wav');
    expect(call.retries).toBe(0);
    expect(call.timeoutMs).toBeGreaterThan(0);
    const body = JSON.parse(Buffer.isBuffer(call.body) ? call.body.toString('utf8') : String(call.body));
    expect(body).toEqual({
      model: MODEL_ID,
      input: 'hello provider',
      voice: MODEL_ID + ':bella',
      response_format: 'wav',
      sample_rate: 24000,
      speed: 1.25,
      gain: 2,
      stream: false
    });

    const pcmAdapter = makeSfProvider(
      fx.createMockTransport([{ response: fx.makeRawResponse(200, Buffer.alloc(960, 1), 'audio/pcm') }]),
      credStore,
      { config: { format: 'pcm', sampleRate: 24000 } }
    );
    const pcmOut = await pcmAdapter.synthesize(sfReq({ format: 'pcm', sampleRate: 24000 }));
    expect(pcmOut.audio.format).toBe('wav');
    expect(pcmOut.audio.mime).toBe('audio/wav');
    expect(pcmOut.audio.sampleRate).toBe(24000);
    expect(pcmOut.audio.channels).toBe(1);
    expect(pcmOut.providerMeta.pcmWrappedAsWav).toBe(true);
    expect(pcmOut.providerMeta.requestedFormat).toBe('pcm');

    const mp3Transport = fx.createMockTransport([{ response: fx.makeRawResponse(200, fx.makeMp3(8, 4), 'audio/mpeg') }]);
    const mp3Adapter = makeSfProvider(mp3Transport, credStore, { config: { format: 'mp3', sampleRate: 44100 } });
    const mp3Out = await mp3Adapter.synthesize(sfReq({ format: 'mp3', sampleRate: 44100 }));
    expect(mp3Out.audio.format).toBe('mp3');
    expect(mp3Transport.calls.request[0].headers.Accept).toBe('audio/mpeg');
    expect(JSON.parse(mp3Transport.calls.request[0].body.toString('utf8')).sample_rate).toBe(44100);

    const opusTransport = fx.createMockTransport([{ response: fx.makeRawResponse(200, fx.makeOpus(1, 48000), 'audio/ogg') }]);
    const opusAdapter = makeSfProvider(opusTransport, credStore, { config: { format: 'opus', sampleRate: 48000 } });
    const opusOut = await opusAdapter.synthesize(sfReq({ format: 'opus', sampleRate: 48000 }));
    expect(opusOut.audio.format).toBe('opus');
    expect(opusOut.audio.mime).toBe('audio/ogg');
    expect(opusTransport.calls.request[0].headers.Accept).toBe('audio/ogg');
    expect(JSON.parse(opusTransport.calls.request[0].body.toString('utf8')).sample_rate).toBe(48000);
  });

  it('collects stream=true as a whole HTTP response, never as incremental playback', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const transport = fx.createMockTransport([{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]);
    const backend = credentials.createMemoryBackend();
    const credStore = credentials.createVoiceCredentialStore({ backend: backend });
    await credStore.setApiKey('siliconflow', 'mock-siliconflow-tts-key');
    const adapter = makeSfProvider(transport, credStore, { config: { stream: true } });
    const out = await adapter.synthesize(sfReq());
    expect(out.status).toBe('complete');
    expect(out.audio.buffer.length).toBe(wav.length);
    expect(out.providerMeta).toMatchObject({
      contentStreaming: false,
      transport: 'http-whole-response',
      streamRequested: true,
      responseFormat: 'wav'
    });
    expect(siliconflow.CAPABILITIES.streaming).toBe('none');
    expect(JSON.parse(transport.calls.request[0].body.toString('utf8')).stream).toBe(true);
  });

  it('validates provider configuration, secret fields, format-specific sample rates, text length and binding', async function () {
    expect(siliconflow.validateSiliconflowConfig({}).value).toEqual({
      region: 'cn', workspaceId: '', modelId: MODEL_ID, voiceId: 'alex',
      format: 'mp3', sampleRate: 44100, speed: 1, gain: 0, stream: false
    });
    expect(siliconflow.validateSiliconflowConfig({ format: 'opus' }).value.sampleRate).toBe(48000);
    expect(siliconflow.validateSiliconflowConfig({ format: 'pcm' }).value.sampleRate).toBe(44100);

    const invalidCases = [
      [{ apiKey: 'x' }, 'apiKey'],
      [{ secret: 'x' }, 'secret'],
      [{ token: 'x' }, 'token'],
      [{ authorization: 'x' }, 'authorization'],
      [{ unknownField: 1 }, 'unknownField'],
      [{ region: 'global' }, 'region'],
      [{ workspaceId: 5 }, 'workspaceId'],
      [{ modelId: 'other/model' }, 'modelId'],
      [{ voiceId: 'not-a-voice' }, 'voiceId'],
      [{ format: 'flac' }, 'format'],
      [{ format: 'mp3', sampleRate: 48000 }, 'sampleRate'],
      [{ format: 'opus', sampleRate: 44100 }, 'sampleRate'],
      [{ format: 'wav', sampleRate: 48000 }, 'sampleRate'],
      [{ format: 'pcm', sampleRate: 22050 }, 'sampleRate'],
      [{ speed: 0.24 }, 'speed'],
      [{ speed: 4.01 }, 'speed'],
      [{ gain: -11 }, 'gain'],
      [{ gain: 11 }, 'gain'],
      [{ stream: 'true' }, 'stream']
    ];
    for (const c of invalidCases) {
      const res = siliconflow.validateSiliconflowConfig(c[0]);
      expect(res.ok, c[1]).toBe(false);
      expect(res.errors.some(function (e) { return e.field === c[1]; }), c[1]).toBe(true);
    }
    const secretErr = siliconflow.validateSiliconflowConfig({ apiKey: 'x' });
    expect(secretErr.errors[0].message).toMatch(/credentials must not be stored/);

    let keyReads = 0;
    let httpCalls = 0;
    const store = {
      getApiKey: async function () { keyReads++; return 'mock-key'; },
      getStatus: async function () { return { configured: true }; }
    };
    const transport = { request: async function () { httpCalls++; throw new Error('should not send'); } };

    const tooLong = makeSfProvider(transport, store);
    expect(siliconflow.MAX_TEXT_LENGTH).toBe(128000);
    const errLong = await captureError(tooLong.synthesize(sfReq({ text: 'x'.repeat(128001) })));
    expect(errLong.code).toBe('invalid_request');
    expect(errLong.providerCode).toBe('text-too-long');
    expect(keyReads).toBe(0);
    expect(httpCalls).toBe(0);

    const unsupportedCases = [
      [{ pitch: 1 }, 'parameter-unsupported'],
      [{ volume: 1 }, 'parameter-unsupported'],
      [{ ssml: true }, 'ssml-unsupported'],
      [{ timestamps: 'word' }, 'timestamps-unsupported'],
      [{ style: { emotion: 'happy' } }, 'style-unsupported'],
      [{ instruction: 'speak softly' }, 'instruction-unsupported'],
      [{ language: 'zh' }, 'language-unsupported']
    ];
    for (const c of unsupportedCases) {
      const err = await captureError(makeSfProvider(transport, store).synthesize(sfReq(c[0])));
      expect(err.code, c[1]).toBe('unsupported_capability');
      expect(err.providerCode, c[1]).toBe(c[1]);
    }
    expect(keyReads).toBe(0);
    expect(httpCalls).toBe(0);

    const wrongProvider = await captureError(makeSfProvider(transport, store).synthesize(sfReq({ providerId: 'deepseek' })));
    expect(wrongProvider.code).toBe('invalid_request');
    const wrongModel = await captureError(makeSfProvider(transport, store).synthesize(sfReq({ modelId: 'other' })));
    expect(wrongModel.code).toBe('unsupported_capability');
    expect(wrongModel.providerCode).toBe('unsupported-model');
    expect(keyReads).toBe(0);

    const missingStore = makeSfProvider(transport, { getApiKey: async function () { return ''; } });
    const missingErr = await captureError(missingStore.synthesize(sfReq()));
    expect(missingErr.code).toBe('auth_required');
    expect(missingErr.providerCode).toBe('api-key-missing');

    const mismatch = makeSfProvider(transport, store, { binding: { workspaceId: '', region: 'global' } });
    const mismatchErr = await captureError(mismatch.synthesize(sfReq()));
    expect(mismatchErr.code).toBe('auth_failed');
    expect(mismatchErr.providerCode).toBe('credential-binding-mismatch');
    expect(httpCalls).toBe(0);

    const badConfig = await captureError(makeSfProvider(transport, store, { config: { apiKey: 'inline' } }).synthesize(sfReq()));
    expect(badConfig.code).toBe('invalid_request');
    expect(badConfig.providerCode).toBe('invalid-config');
    expect(keyReads).toBe(1);
  });

  it('maps HTTP/empty/invalid audio errors, redacts secrets, and handles timeout/cancel/partial audio', async function () {
    const backend = credentials.createMemoryBackend();
    const credStore = credentials.createVoiceCredentialStore({ backend: backend });
    await credStore.setApiKey('siliconflow', 'mock-siliconflow-tts-key');

    async function errFor(response, extra) {
      const transport = fx.createMockTransport([{ response: response }]);
      const adapter = makeSfProvider(transport, credStore, extra || {});
      return captureError(adapter.synthesize(sfReq()));
    }

    const e401 = await errFor(fx.makeJsonResponse(401, { message: 'bad key mock-siliconflow-tts-key' }));
    expect(e401.code).toBe('auth_failed');
    expect(e401.providerStatus).toBe(401);
    expect(e401.message).not.toContain('mock-siliconflow-tts-key');

    const e403 = await errFor(fx.makeJsonResponse(403, { code: '403', message: 'forbidden' }));
    expect(e403.code).toBe('auth_failed');
    expect(e403.providerStatus).toBe(403);

    const e429 = await errFor(fx.makeJsonResponse(429, { message: 'too many requests' }));
    expect(e429.code).toBe('rate_limited');
    expect(e429.retryable).toBe(true);

    const e500 = await errFor(fx.makeJsonResponse(500, { message: 'server error' }));
    expect(e500.code).toBe('server_error');
    expect(e500.retryable).toBe(true);

    const e504 = await errFor(fx.makeJsonResponse(504, { message: 'gateway timeout' }));
    expect(e504.code).toBe('timeout');

    const eEmpty = await errFor(fx.makeRawResponse(200, Buffer.alloc(0), 'audio/wav'));
    expect(eEmpty.code).toBe('protocol_error');
    expect(eEmpty.providerCode).toBe('invalid-audio-result');

    const eBadAudio = await errFor(fx.makeRawResponse(200, Buffer.from('not-audio-bytes'), 'audio/wav'));
    expect(eBadAudio.code).toBe('partial_audio_failed');
    expect(eBadAudio.originalCode).toBe('protocol_error');

    const hangTransport = makeMockHttp({ hang: true });
    const timeoutAdapter = makeSfProvider(hangTransport, credStore, { timeoutMs: 30 });
    const eTimeout = await captureError(timeoutAdapter.synthesize(sfReq()));
    expect(eTimeout.code).toBe('timeout');

    const aborted = new AbortController();
    aborted.abort();
    const cancelAdapter = makeSfProvider(makeMockHttp({ hang: true }), credStore);
    const eCancel = await captureError(cancelAdapter.synthesize(sfReq(), { signal: aborted.signal }));
    expect(eCancel.code).toBe('cancelled');
  });
});

describe('Phase 2D SiliconFlow · F TTS service integration, lease lifecycle and legacy compatibility', function () {
  let env;
  afterEach(function () {
    llm.setAiCredentialService(null);
    if (env) { env.cleanup(); env = null; }
  });

  it('resolves the SiliconFlow pilot credential, sends the official request, releases its lease and never reads the legacy slot', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const httpState = {
      queue: [
        fx.makeRawResponse(200, fx.makeMp3(6, 7), 'audio/mpeg'),
        fx.makeRawResponse(200, fx.makeMp3(6, 8), 'audio/mpeg')
      ],
      leaseCounts: []
    };
    const http = makeMockHttp(httpState);
    httpState.onRequest = function () {
      httpState.leaseCounts.push(env.leaseManager.listValidLeases(createdId, env.clock.iso()).length);
    };
    let createdId = null;
    const made = makeTts(env, { http: http, timeoutMs: 5000 });
    await made.legacyCredStore.setApiKey('siliconflow', LEGACY_TTS_KEY);

    const secureReject = await made.tts.saveProvider('siliconflow', { config: fx.siliconflowConfig(), apiKey: SF_SECRET });
    expect(secureReject.ok).toBe(false);
    expect(secureReject.reasonCode).toBe('secure_input_required');
    expect(await made.legacyCredStore.getApiKey('siliconflow')).toBe(LEGACY_TTS_KEY);

    const saved = await made.tts.saveProvider('siliconflow', { config: fx.siliconflowConfig() });
    expect(saved.ok).toBe(true);

    const created = await createCred(env, {
      capabilityId: CAP_TTS, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    createdId = created.credentialId;
    const set = made.tts.setCredentialRef('siliconflow', {
      credentialId: created.credentialId, issuer: 'siliconflow-cn'
    });
    expect(set.ok).toBe(true);

    const status = await made.tts.getProviderStatus('siliconflow');
    expect(status.pilot).toBe(true);
    expect(JSON.stringify(status)).not.toContain(SF_SECRET);
    expect(JSON.stringify(status)).not.toContain(LEGACY_TTS_KEY);

    const out = await made.tts.generateLegacy({ engineId: 'siliconflow', payload: { text: 'hello siliconflow pilot' } });
    expect(out.ok).toBe(true);
    expect(out.providerId).toBe('siliconflow');
    expect(out.modelId).toBe(MODEL_ID);
    expect(out.format).toBe('mp3');
    expect(out.mime).toBe('audio/mpeg');
    expect(out.audioRef).toBeTruthy();
    expect(http.calls.length).toBe(1);
    expect(http.calls[0].url).toBe(ENDPOINT_URL);
    expect(http.calls[0].method).toBe('POST');
    expect(http.calls[0].headers.Authorization).toBe('Bearer ' + SF_SECRET);
    const body = JSON.parse(http.calls[0].body.toString('utf8'));
    expect(body).toEqual({
      model: MODEL_ID,
      input: 'hello siliconflow pilot',
      voice: MODEL_ID + ':alex',
      response_format: 'mp3',
      sample_rate: 44100,
      speed: 1,
      gain: 0,
      stream: false
    });
    expect(httpState.leaseCounts[0]).toBeGreaterThan(0);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(out)).not.toContain(SF_SECRET);
    expect(JSON.stringify(made.tts.getProviderConfig('siliconflow'))).not.toContain(SF_SECRET);
    const rawConfig = readTtsConfig(env);
    expect(JSON.stringify(rawConfig)).not.toContain(SF_SECRET);
    expect(rawConfig.providers.siliconflow.credentialRef).toEqual({
      credentialId: created.credentialId, issuer: 'siliconflow-cn'
    });
    expect(JSON.stringify(await made.tts.listProviderVoices('siliconflow'))).not.toContain(SF_SECRET);

    const cleared = made.tts.setCredentialRef('siliconflow', null);
    expect(cleared.ok).toBe(true);
    const legacyOut = await made.tts.generateLegacy({ engineId: 'siliconflow', payload: { text: 'legacy tts' } });
    expect(legacyOut.ok).toBe(true);
    expect(http.calls.length).toBe(2);
    expect(http.calls[1].headers.Authorization).toBe('Bearer ' + LEGACY_TTS_KEY);
  });

  it('fails closed for LLM-only scope, malformed/missing/revoked refs, issuer mismatch and exhausted lease without legacy fallback', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 100 });
    await env.service.initialize();
    const httpState = { calls: [], queue: [] };
    const http = makeMockHttp(httpState);
    httpState.onRequest = function () { return okAudioResponse(); };
    const made = makeTts(env, { http: http, timeoutMs: 5000 });
    await made.legacyCredStore.setApiKey('siliconflow', LEGACY_TTS_KEY);
    await made.tts.saveProvider('siliconflow', { config: fx.siliconflowConfig() });

    const llmOnly = await createCred(env, {
      capabilityId: CAP_LLM, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(llmOnly.ok).toBe(true);
    made.tts.setCredentialRef('siliconflow', { credentialId: llmOnly.credentialId, issuer: 'siliconflow-cn' });
    const denied = await made.tts.generateLegacy({ engineId: 'siliconflow', payload: { text: 'hello' } });
    expect(denied.ok).toBe(false);
    expect(denied.providerCode).toBe('scope_mismatch');
    expect(http.calls.length).toBe(0);
    expect(env.leaseManager.listValidLeases(llmOnly.credentialId, env.clock.iso()).length).toBe(0);

    const ttsCred = await createCred(env, {
      capabilityId: CAP_TTS, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(ttsCred.ok).toBe(true);

    writeTtsCredentialRef(env, 'siliconflow', { credentialId: '' });
    const malformed = await made.tts.generateLegacy({ engineId: 'siliconflow', payload: { text: 'malformed' } });
    expect(malformed.ok).toBe(false);
    expect(malformed.providerCode).toBe('invalid_credential_ref');
    expect(http.calls.length).toBe(0);

    writeTtsCredentialRef(env, 'siliconflow', null);
    expect(made.tts.setCredentialRef('siliconflow', {
      credentialId: ttsCred.credentialId, issuer: 'openai'
    }).ok).toBe(true);
    const wrongIssuer = await made.tts.generateLegacy({ engineId: 'siliconflow', payload: { text: 'issuer' } });
    expect(wrongIssuer.ok).toBe(false);
    expect(wrongIssuer.providerCode).toBe('issuer_mismatch');
    expect(http.calls.length).toBe(0);

    await env.service.secretInput({ action: 'revoke', credentialId: ttsCred.credentialId }).catch(function () {});
    const rev = await env.service.revoke({ credentialId: ttsCred.credentialId });
    expect(rev.ok).toBe(true);
    made.tts.setCredentialRef('siliconflow', { credentialId: ttsCred.credentialId, issuer: 'siliconflow-cn' });
    const revoked = await made.tts.generateLegacy({ engineId: 'siliconflow', payload: { text: 'revoked' } });
    expect(revoked.ok).toBe(false);
    expect(revoked.providerCode).toBe('credential_revoked');
    expect(http.calls.length).toBe(0);

    env.clock.set(Date.parse('2000-01-01T00:00:00.000Z'));
    const budgetCred = await createCred(env, {
      capabilityId: CAP_TTS, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(budgetCred.ok).toBe(true);
    made.tts.setCredentialRef('siliconflow', {
      credentialId: budgetCred.credentialId, issuer: 'siliconflow-cn'
    });
    const exhausted = await made.tts.generateLegacy({ engineId: 'siliconflow', payload: { text: 'hello' } });
    expect(exhausted.ok).toBe(false);
    expect(exhausted.providerCode).toBe('lease_budget_exhausted');
    expect(http.calls.length).toBe(0);
    expect(env.leaseManager.listValidLeases(budgetCred.credentialId, env.clock.iso()).length).toBe(0);
    expect(await made.legacyCredStore.getApiKey('siliconflow')).toBe(LEGACY_TTS_KEY);
  });

  it('releases leases on provider failure and cancellation without leaking secrets', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const httpState = { calls: [], queue: [] };
    const http = makeMockHttp(httpState);
    const made = makeTts(env, { http: http, timeoutMs: 5000 });
    await made.legacyCredStore.setApiKey('siliconflow', LEGACY_TTS_KEY);
    await made.tts.saveProvider('siliconflow', { config: fx.siliconflowConfig() });
    const created = await createCred(env, {
      capabilityId: CAP_TTS, secret: SF_SECRET, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(created.ok).toBe(true);
    made.tts.setCredentialRef('siliconflow', {
      credentialId: created.credentialId, issuer: 'siliconflow-cn'
    });

    httpState.queue.push(fx.makeJsonResponse(401, { message: 'bad key ' + SF_SECRET }));
    const failed = await made.tts.generateLegacy({ engineId: 'siliconflow', payload: { text: 'fail' } });
    expect(failed.ok).toBe(false);
    expect(failed.code).toBe('auth_failed');
    expect(failed.providerStatus).toBe(401);
    expect(httpState.calls.length).toBe(1);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(failed)).not.toContain(SF_SECRET);
    expect(String(failed.error || '')).not.toContain(SF_SECRET);

    // Cancellation while request is in flight releases the lease.
    const hangState = { calls: [] };
    const hangHttp = makeMockHttp(hangState);
    hangHttp.request = async function (opts) {
      hangState.calls.push(opts);
      return new Promise(function () { /* hangs until abort rejects withTimeoutAndSignal */ });
    };
    const made2 = makeTts(env, { http: hangHttp, timeoutMs: 5000 });
    await made2.legacyCredStore.setApiKey('siliconflow', LEGACY_TTS_KEY);
    await made2.tts.saveProvider('siliconflow', { config: fx.siliconflowConfig() });
    made2.tts.setCredentialRef('siliconflow', {
      credentialId: created.credentialId, issuer: 'siliconflow-cn'
    });
    const runId = 'sf-cancel-run-001';
    const pending = made2.tts.generateLegacy({
      engineId: 'siliconflow', payload: { text: 'cancel me', runId: runId }
    });
    for (let i = 0; i < 50 && hangState.calls.length === 0; i++) {
      await new Promise(function (resolve) { setTimeout(resolve, 5); });
    }
    expect(hangState.calls.length).toBe(1);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(1);
    const cancelledRes = made2.tts.cancelRun(runId);
    expect(cancelledRes.cancelled).toBe(true);
    const out = await pending;
    expect(out.ok).toBe(false);
    expect(out.cancelled).toBe(true);
    expect(out.providerId).toBe('siliconflow');
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(out)).not.toContain(SF_SECRET);
  });
});
