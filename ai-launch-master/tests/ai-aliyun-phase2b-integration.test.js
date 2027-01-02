'use strict';

// Phase 2B Aliyun Bailian Qwen TTS / CosyVoice capability + credential integration.
// Isolated SQLite, memory credential backend, mocked HTTP transport and virtual clock.
// Never touches real credentials, real keytar storage, or provider APIs.

const fs = require('fs');
const path = require('path');
const catalog = require('../electron/ai/capability-catalog');
const { createEnv } = require('./helpers/ai-credential-fixture');
const credentials = require('../electron/voice/credentials');
const qwen = require('../electron/voice/providers/qwen-tts');
const cosy = require('../electron/voice/providers/cosyvoice-tts');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const fx = require('./helpers/voice-phase2b-fixtures');

const QWEN_SECRET = 'sk-test-qwen-phase2b-0123456789abcdef';
const COSY_SECRET = 'sk-test-cosy-phase2b-9876543210fedcba';
const LEGACY_QWEN_KEY = 'mock-legacy-qwen-key-phase2b-0001';
const LEGACY_COSY_KEY = 'mock-legacy-cosy-key-phase2b-0002';

const WS_A = 'ws-rokit-a';
const WS_B = 'ws-rokit-b';
const PROFILE_QWEN = 'aliyun-bailian-qwen-tts-maas-v1';
const PROFILE_COSY = 'aliyun-bailian-cosyvoice-tts-maas-v1';
const QWEN_PRODUCT = 'bailian-qwen-tts';
const COSY_PRODUCT = 'bailian-cosyvoice-tts';

function qwenConfig(overrides) {
  return fx.makeBaseConfig(overrides);
}

function cosyConfig(overrides) {
  return Object.assign({
    region: 'cn-beijing',
    workspaceId: WS_A,
    modelId: 'cosyvoice-v3-flash',
    voiceId: 'longanyang',
    format: 'mp3',
    sampleRate: 24000,
    rate: 1,
    pitch: 1,
    volume: 50
  }, overrides || {});
}

function qwenContext(region, workspaceId) {
  const r = region || 'cn-beijing';
  const w = workspaceId || WS_A;
  return {
    region: r,
    workspaceId: w,
    endpointHost: w + '.' + r + '.maas.aliyuncs.com',
    endpointProfileId: PROFILE_QWEN
  };
}

function cosyContext(region, workspaceId) {
  const c = qwenContext(region, workspaceId);
  c.endpointProfileId = PROFILE_COSY;
  return c;
}

function makeFakeCatalog(capture) {
  return {
    resolveConfig: function (cfg) { capture.resolved = cfg; return cfg; },
    createContentAdapter: function (providerId, opts) {
      capture.adapterOpts = opts;
      return {
        synthesize: async function (req, synthOpts) {
          capture.calls.push({ providerId: providerId, req: req });
          capture.synthOpts = synthOpts || null;
          const key = await opts.credentialStore.getApiKey(providerId);
          capture.keys.push(key);
          if (typeof capture.onSynth === 'function') await capture.onSynth();
          if (capture.holdGate) await capture.holdGate;
          if (capture.throwOnSynth) throw new Error('forced synthesize failure');
          return {
            providerId: providerId,
            modelId: opts.config.modelId,
            voiceId: opts.config.voiceId,
            audio: {
              kind: 'buffer',
              buffer: Buffer.from('RIFF-fake-wav', 'utf8'),
              mime: 'audio/wav',
              format: 'wav',
              sampleRate: 24000,
              channels: 1,
              durationMs: 100
            },
            usage: {}
          };
        }
      };
    }
  };
}

function makeFakeAudioStore() {
  const buf = Buffer.from('RIFF-fake-wav', 'utf8');
  return {
    storeVoiceAudioResult: function () {
      return {
        audioRef: 'aref_fake_aliyun',
        storage: 'inline',
        metadata: { mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 100 }
      };
    },
    readBuffer: function () { return buf; }
  };
}

function makeTts(env, capture, options) {
  const o = options || {};
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    catalog: makeFakeCatalog(capture),
    audioStore: makeFakeAudioStore(),
    timeoutMs: o.timeoutMs
  });
  return { tts: tts, legacyBackend: legacyBackend, legacyCredStore: legacyCredStore };
}

function readTtsConfig(env) {
  return JSON.parse(fs.readFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), 'utf8'));
}

function writeTtsBinding(env, providerId, region, workspaceId) {
  const payload = readTtsConfig(env);
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  payload.providers[providerId].credentialBinding = {
    workspaceId: workspaceId,
    region: region,
    updatedAt: '2026-12-27T00:00:00.000Z'
  };
  fs.writeFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), JSON.stringify(payload, null, 2), 'utf8');
}

function writeTtsCredentialRef(env, providerId, value) {
  const payload = readTtsConfig(env);
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  payload.providers[providerId].credentialRef = value;
  fs.writeFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), JSON.stringify(payload, null, 2), 'utf8');
}

async function waitFor(fn, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < (timeoutMs || 1000)) {
    if (fn()) return true;
    await new Promise(function (r) { setTimeout(r, 5); });
  }
  return false;
}

describe('Phase 2B Aliyun · A Catalog and provider metadata', function () {
  it('models Qwen/CosyVoice online synthesis and separate unconfirmed clone/design/management capabilities', function () {
    const qwenCap = catalog.getCapability('tts:aliyun-qwen.content');
    const cosyCap = catalog.getCapability('tts:aliyun-cosyvoice.content');
    expect(qwenCap).toBeTruthy();
    expect(cosyCap).toBeTruthy();
    expect(qwenCap).toMatchObject({
      issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-qwen',
      providerId: 'aliyun-qwen', apiProduct: QWEN_PRODUCT,
      authAdapter: 'bearer', authScheme: 'bearer', pilot: true, reusable: true,
      implementationStatus: 'implemented'
    });
    expect(cosyCap).toMatchObject({
      issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-cosyvoice',
      providerId: 'aliyun-cosyvoice', apiProduct: COSY_PRODUCT,
      authAdapter: 'bearer', authScheme: 'bearer', pilot: true, reusable: true,
      implementationStatus: 'implemented'
    });
    expect(qwenCap.requirements.regions).toEqual(['cn-beijing', 'ap-southeast-1', 'eu-central-1']);
    // CosyVoice 官方仅支持北京与新加坡；eu-central-1 只文档化 qwen-audio-3.1-tts-flash
    expect(cosyCap.requirements.regions).toEqual(['cn-beijing', 'ap-southeast-1']);
    expect(cosyCap.requirements.regions).not.toContain('eu-central-1');
    expect(qwenCap.requirements.workspaceRequired).toBe(true);
    expect(cosyCap.requirements.workspaceRequired).toBe(true);
    expect(qwenCap.endpointProfile).toMatchObject({
      profileId: PROFILE_QWEN, protocol: 'https', method: 'POST',
      hostTemplate: '{workspaceId}.{region}.maas.aliyuncs.com',
      path: '/api/v1/services/audio/tts/SpeechSynthesizer',
      regionScoped: true, workspaceScoped: true, confirmed: true
    });
    expect(cosyCap.endpointProfile).toMatchObject({
      profileId: PROFILE_COSY, confirmed: true, workspaceScoped: true, regionScoped: true
    });
    expect(qwenCap.requirements.endpointHosts).toEqual([]);
    expect(cosyCap.requirements.endpointHosts).toEqual([]);

    // Provider module metadata agrees with the catalog.
    expect(qwen.ISSUER).toBe('aliyun-bailian');
    expect(qwen.API_PRODUCT).toBe(QWEN_PRODUCT);
    expect(qwen.AUTH_SCHEME).toBe('bearer');
    expect(qwen.WORKSPACE_REQUIRED).toBe(true);
    expect(qwen.ENDPOINT_PROFILE.profileId).toBe(PROFILE_QWEN);
    expect(cosy.ISSUER).toBe('aliyun-bailian');
    expect(cosy.API_PRODUCT).toBe(COSY_PRODUCT);
    expect(cosy.ENDPOINT_PROFILE.profileId).toBe(PROFILE_COSY);
    expect(qwen.CAPABILITIES.voiceClone).toBe(false);
    expect(qwen.CAPABILITIES.voiceDesign).toBe(false);
    expect(qwen.VOICE_MANAGEMENT_SUPPORTED).toBe(false);
    expect(cosy.CAPABILITIES.voiceClone).toBe(false);
    expect(cosy.CAPABILITIES.voiceDesign).toBe(false);
    expect(cosy.VOICE_MANAGEMENT_SUPPORTED).toBe(false);

    // Clone / design / management are separate, unconfirmed, non-pilot capabilities.
    const modeled = [
      'tts:aliyun-qwen.clone', 'tts:aliyun-qwen.design', 'tts:aliyun-qwen.management',
      'tts:aliyun-cosyvoice.clone', 'tts:aliyun-cosyvoice.design', 'tts:aliyun-cosyvoice.management'
    ];
    const products = new Set();
    const consumers = new Set();
    for (const id of modeled) {
      const cap = catalog.getCapability(id);
      expect(cap, id).toBeTruthy();
      expect(cap.issuer).toBe('aliyun-bailian');
      expect(cap.implementationStatus).toBe('not_implemented');
      expect(cap.pilot).toBe(false);
      expect(cap.reusable).toBe(false);
      expect(cap.officialAvailability.status).toBe('unverified');
      expect(cap.endpointProfile.confirmed).toBe(false);
      expect(cap.requirements.workspaceRequired).toBe(true);
      expect(products.has(cap.apiProduct)).toBe(false);
      expect(consumers.has(cap.consumerId)).toBe(false);
      products.add(cap.apiProduct);
      consumers.add(cap.consumerId);
    }
    expect(Array.from(products).sort()).toEqual([
      'bailian-cosyvoice-voice-clone', 'bailian-cosyvoice-voice-design', 'bailian-cosyvoice-voice-management',
      'bailian-qwen-voice-clone', 'bailian-qwen-voice-design', 'bailian-qwen-voice-management'
    ]);

    // Existing Aliyun MiniMax / LLM entries keep legacy isolation and stay non-pilot.
    expect(catalog.getCapability('tts:aliyun-minimax.content').pilot).toBe(false);
    expect(catalog.getCapability('tts:aliyun-minimax.content').reusable).toBe(false);
    expect(catalog.getCapability('llm:aliyun.chat').pilot).toBe(false);
    expect(catalog.getCapability('llm:aliyun.chat').reusable).toBe(false);
    expect(catalog.findConsumerCapability('voice-online', 'aliyun-qwen').capabilityId).toBe('tts:aliyun-qwen.content');
    expect(catalog.findConsumerCapability('voice-online', 'aliyun-cosyvoice').capabilityId).toBe('tts:aliyun-cosyvoice.content');
    expect(catalog.assertCatalogIntegrity().ok).toBe(true);
  });
});

describe('Phase 2B Aliyun · B Region/Workspace binding and resolution isolation', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('requires exact region and workspace at creation and rejects cross-region/workspace resolution', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();

    const noWorkspace = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', accountType: 'payg' }
    });
    expect(noWorkspace.ok).toBe(false);
    expect(noWorkspace.reasonCode).toBe('scope_mismatch');
    expect(noWorkspace.scopeDetail && noWorkspace.scopeDetail.field).toBe('workspace');

    const badRegion = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(badRegion.ok).toBe(false);
    expect(badRegion.reasonCode).toBe('scope_mismatch');
    expect(badRegion.scopeDetail && badRegion.scopeDetail.field).toBe('region');

    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    expect(JSON.stringify(created)).not.toContain(QWEN_SECRET);
    expect(env.registry.getCredential(created.credentialId).scope).toMatchObject({
      region: 'cn-beijing', workspaceId: WS_A, apiProducts: [QWEN_PRODUCT]
    });
    const ref = { credentialId: created.credentialId, issuer: 'aliyun-bailian' };

    // Stable hidden-line: binding already exists from create; explicit bind is idempotent.
    const bound = env.service.bind({ capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref });
    expect(bound.ok).toBe(true);

    const okCtx = qwenContext('cn-beijing', WS_A);
    const goodPreview = env.service.preview({ capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref, context: okCtx });
    expect(goodPreview.ok).toBe(true);
    expect(goodPreview.capability.authScheme).toBe('bearer');
    expect(goodPreview.capability.endpointProfile.profileId).toBe(PROFILE_QWEN);
    expect(goodPreview.capability.requirements.workspaceRequired).toBe(true);

    const wrongRegion = env.service.preview({ capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref, context: qwenContext('ap-southeast-1', WS_A) });
    expect(wrongRegion.ok).toBe(false);
    expect(wrongRegion.reasonCode).toBe('scope_mismatch');
    expect(wrongRegion.scopeDetail.field).toBe('region');

    const wrongWorkspace = env.service.preview({ capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref, context: qwenContext('cn-beijing', WS_B) });
    expect(wrongWorkspace.ok).toBe(false);
    expect(wrongWorkspace.reasonCode).toBe('scope_mismatch');
    expect(wrongWorkspace.scopeDetail.field).toBe('workspace');

    const wrongHost = env.service.preview({
      capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref,
      context: Object.assign({}, okCtx, { endpointHost: 'evil.example.test' })
    });
    expect(wrongHost.ok).toBe(false);
    expect(wrongHost.reasonCode).toBe('scope_mismatch');
    expect(wrongHost.scopeDetail.field).toBe('endpoint_host');

    const wrongProfile = env.service.preview({
      capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref,
      context: Object.assign({}, okCtx, { endpointProfileId: PROFILE_COSY })
    });
    expect(wrongProfile.ok).toBe(false);
    expect(wrongProfile.reasonCode).toBe('scope_mismatch');
    expect(wrongProfile.scopeDetail.field).toBe('endpoint_profile');

    // Wrong context fails before lease/secret read.
    let secretReads = 0;
    const origRead = env.secretStore.readSecret;
    env.secretStore.readSecret = async function () { secretReads++; return origRead.apply(this, arguments); };
    const wrongResolve = await env.service.resolveForUse({
      capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref,
      context: qwenContext('cn-beijing', WS_B), requestKind: 'test'
    });
    expect(wrongResolve.ok).toBe(false);
    expect(wrongResolve.reasonCode).toBe('scope_mismatch');
    expect(secretReads).toBe(0);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    const goodResolve = await env.service.resolveForUse({
      capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref,
      context: okCtx, requestKind: 'test'
    });
    expect(goodResolve.ok).toBe(true);
    expect(secretReads).toBe(1);
    expect(goodResolve.secretValue).toBe(QWEN_SECRET);
    expect(JSON.stringify(goodResolve)).not.toContain(QWEN_SECRET);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(1);
    await goodResolve.release();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    // Cross-provider / cross-product binding is rejected, and capability isolation holds.
    const cosyBind = env.service.bind({
      capabilityId: 'tts:aliyun-cosyvoice.content', credentialRef: ref,
      productScopeConfirm: [QWEN_PRODUCT, COSY_PRODUCT]
    });
    expect(cosyBind.ok).toBe(false);
    expect(cosyBind.reasonCode).toBe('scope_mismatch');
    expect(cosyBind.scopeDetail.field).toBe('api_product');

    // consumerStatus requires the same context (service must pass it).
    const statusNoCtx = env.service.consumerStatus('voice:aliyun-qwen', {});
    expect(statusNoCtx.blocking).toBe(true);
    expect(statusNoCtx.reasonCode).toBe('scope_mismatch');
    const statusWrong = env.service.consumerStatus('voice:aliyun-qwen', qwenContext('cn-beijing', WS_B));
    expect(statusWrong.blocking).toBe(true);
    expect(statusWrong.scopeDetail.field).toBe('workspace');
    const statusOk = env.service.consumerStatus('voice:aliyun-qwen', okCtx);
    expect(statusOk.blocking).toBe(false);
    expect(statusOk.dimensions.scope).toBe('matched');
  });
});

describe('Phase 2B Aliyun · C Online TTS service integration', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('rejects legacy plaintext apiKey on save, resolves explicit confirmed binding with lease and bounded timeout', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    await made.legacyCredStore.setApiKey('aliyun-qwen', LEGACY_QWEN_KEY);
    await made.legacyCredStore.setApiKey('aliyun-cosyvoice', LEGACY_COSY_KEY);

    const rejected = await made.tts.saveProvider('aliyun-qwen', {
      config: qwenConfig({ workspaceId: WS_A }), apiKey: QWEN_SECRET
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.reasonCode).toBe('secure_input_required');
    const saved = await made.tts.saveProvider('aliyun-qwen', { config: qwenConfig({ workspaceId: WS_A }) });
    expect(saved.ok).toBe(true);
    const savedCosy = await made.tts.saveProvider('aliyun-cosyvoice', { config: cosyConfig() });
    expect(savedCosy.ok).toBe(true);

    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'aliyun-bailian' };
    expect(made.tts.setCredentialRef('aliyun-qwen', ref).ok).toBe(true);

    const status = await made.tts.getProviderStatus('aliyun-qwen');
    expect(status.pilot).toBe(true);
    expect(status.credentialRef).toEqual(ref);
    expect(status.aiCredential && status.aiCredential.ok).toBe(true);
    expect(status.aiCredential && status.aiCredential.blocking).toBe(false);
    expect(status.reason).toBeNull();
    expect(status.ready).toBe(true);
    expect(JSON.stringify(status)).not.toContain(QWEN_SECRET);
    const rawConfig = fs.readFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), 'utf8');
    expect(rawConfig).not.toContain(QWEN_SECRET);
    expect(rawConfig).toContain(created.credentialId);

    capture.onSynth = function () {
      capture.leasesDuring = env.leaseManager.listValidLeases(created.credentialId, env.clock.iso());
    };
    const out = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: '你好，试点' } });
    expect(out.ok).toBe(true);
    expect(capture.calls.length).toBe(1);
    expect(capture.keys[0]).toBe(QWEN_SECRET);
    expect(capture.keys[0]).not.toBe(LEGACY_QWEN_KEY);
    expect(capture.leasesDuring.length).toBe(1);
    expect(capture.adapterOpts.timeoutMs).toBeGreaterThan(0);
    expect(capture.adapterOpts.timeoutMs).toBeLessThanOrEqual(990);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(out)).not.toContain(QWEN_SECRET);
    expect(await made.legacyCredStore.getApiKey('aliyun-qwen')).toBe(LEGACY_QWEN_KEY);

    // Changing Region or Workspace while the explicit reference stays in place
    // must fail closed and never fall back to the legacy slot.
    const callsBefore = capture.calls.length;
    const regionChanged = await made.tts.saveProvider('aliyun-qwen', {
      config: qwenConfig({ region: 'ap-southeast-1', workspaceId: WS_A })
    });
    expect(regionChanged.ok).toBe(true);
    expect(regionChanged.status.ready).toBe(false);
    expect(regionChanged.status.reason).toBe('scope_mismatch');
    const deniedRegion = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'wrong region' } });
    expect(deniedRegion.ok).toBe(false);
    expect(deniedRegion.providerCode).toBe('scope_mismatch');
    expect(capture.calls.length).toBe(callsBefore);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    const workspaceChanged = await made.tts.saveProvider('aliyun-qwen', {
      config: qwenConfig({ region: 'cn-beijing', workspaceId: WS_B })
    });
    expect(workspaceChanged.ok).toBe(true);
    expect(workspaceChanged.status.ready).toBe(false);
    expect(workspaceChanged.status.reason).toBe('scope_mismatch');
    const deniedWorkspace = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'wrong workspace' } });
    expect(deniedWorkspace.ok).toBe(false);
    expect(deniedWorkspace.providerCode).toBe('scope_mismatch');
    expect(capture.calls.length).toBe(callsBefore);

    // Restore matching config: same credential reference becomes usable again.
    const restored = await made.tts.saveProvider('aliyun-qwen', { config: qwenConfig({ workspaceId: WS_A }) });
    expect(restored.ok).toBe(true);
    expect(restored.status.ready).toBe(true);

    // Qwen-only credential cannot authorize CosyVoice even with same region/workspace.
    expect(made.tts.setCredentialRef('aliyun-cosyvoice', ref).ok).toBe(true);
    const cosyStatus = await made.tts.getProviderStatus('aliyun-cosyvoice');
    expect(cosyStatus.ready).toBe(false);
    const deniedCosy = await made.tts.generateLegacy({ engineId: 'aliyun-cosyvoice', payload: { text: 'wrong product' } });
    expect(deniedCosy.ok).toBe(false);
    expect(deniedCosy.providerCode).toBe('scope_mismatch');
    expect(capture.calls.length).toBe(callsBefore);
    expect(await made.legacyCredStore.getApiKey('aliyun-cosyvoice')).toBe(LEGACY_COSY_KEY);
  });

  it('supports explicit confirmed cross-capability reuse between Qwen and CosyVoice only', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    await made.tts.saveProvider('aliyun-qwen', { config: qwenConfig({ workspaceId: WS_A }) });
    await made.tts.saveProvider('aliyun-cosyvoice', { config: cosyConfig() });

    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: [QWEN_PRODUCT, COSY_PRODUCT],
      scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'aliyun-bailian' };
    expect(env.registry.getCredential(created.credentialId).scope.apiProducts.slice().sort())
      .toEqual([COSY_PRODUCT, QWEN_PRODUCT]);

    const noConfirm = env.service.bind({ capabilityId: 'tts:aliyun-cosyvoice.content', credentialRef: ref });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('product_scope_unconfirmed');
    const partial = env.service.bind({
      capabilityId: 'tts:aliyun-cosyvoice.content', credentialRef: ref,
      productScopeConfirm: [COSY_PRODUCT]
    });
    expect(partial.ok).toBe(false);
    expect(partial.reasonCode).toBe('product_scope_unconfirmed');
    const confirmed = env.service.bind({
      capabilityId: 'tts:aliyun-cosyvoice.content', credentialRef: ref,
      productScopeConfirm: [QWEN_PRODUCT, COSY_PRODUCT]
    });
    expect(confirmed.ok).toBe(true);
    expect(env.registry.listBindings({ credentialId: created.credentialId })
      .map(function (b) { return b.capabilityId; }).sort())
      .toEqual(['tts:aliyun-cosyvoice.content', 'tts:aliyun-qwen.content']);

    expect(made.tts.setCredentialRef('aliyun-qwen', ref).ok).toBe(true);
    expect(made.tts.setCredentialRef('aliyun-cosyvoice', ref).ok).toBe(true);
    const qwenOut = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'qwen shared' } });
    const cosyOut = await made.tts.generateLegacy({ engineId: 'aliyun-cosyvoice', payload: { text: 'cosy shared' } });
    expect(qwenOut.ok).toBe(true);
    expect(cosyOut.ok).toBe(true);
    expect(capture.calls.map(function (c) { return c.providerId; })).toEqual(['aliyun-qwen', 'aliyun-cosyvoice']);
    expect(capture.keys).toEqual([QWEN_SECRET, QWEN_SECRET]);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('rejects clone/design/management capability creation and binding, and keeps engine flags false', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    const qwenEngine = made.tts.listOnlineEngines().find(function (e) { return e.id === 'aliyun-qwen'; });
    const cosyEngine = made.tts.listOnlineEngines().find(function (e) { return e.id === 'aliyun-cosyvoice'; });
    expect(qwenEngine.voiceDesign).toBe(false);
    expect(qwenEngine.voiceManagement).toBe(false);
    expect(cosyEngine.voiceClone).toBe(false);
    expect(cosyEngine.voiceDesign).toBe(false);
    expect(cosyEngine.voiceManagement).toBe(false);
    expect(qwenEngine.endpointProfile.profileId).toBe(PROFILE_QWEN);
    expect(qwenEngine.authScheme).toBe('bearer');

    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'aliyun-bailian' };
    const modeled = [
      'tts:aliyun-qwen.clone', 'tts:aliyun-qwen.design', 'tts:aliyun-qwen.management',
      'tts:aliyun-cosyvoice.clone', 'tts:aliyun-cosyvoice.design', 'tts:aliyun-cosyvoice.management'
    ];
    for (const id of modeled) {
      const create = await env.service.secretInput({
        action: 'create', capabilityId: id, newSecret: QWEN_SECRET,
        productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
      });
      expect(create.ok, id).toBe(false);
      expect(create.reasonCode, id).toBe('capability_not_pilot');
      const bind = env.service.bind({ capabilityId: id, credentialRef: ref });
      expect(bind.ok, id).toBe(false);
      expect(bind.reasonCode, id).toBe('capability_not_pilot');
      const st = env.service.consumerStatus({ capabilityId: id }, qwenContext());
      expect(st.blocking, id).toBe(true);
      expect(st.reasonCode, id).toBe('capability_not_implemented');
      const pv = env.service.preview({ capabilityId: id, credentialRef: ref, context: qwenContext() });
      expect(pv.ok, id).toBe(false);
      expect(pv.reasonCode, id).toBe('capability_not_implemented');
    }
    // No provider clone/design/management flow was invoked.
    expect(capture.calls.length).toBe(0);
    expect(env.registry.listBindings({ credentialId: created.credentialId }).every(function (b) {
      return b.capabilityId === 'tts:aliyun-qwen.content';
    })).toBe(true);
  });

  it('fails closed on malformed, missing, and revoked credentialRef values without reading legacy slots', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    await made.legacyCredStore.setApiKey('aliyun-qwen', LEGACY_QWEN_KEY);
    await made.tts.saveProvider('aliyun-qwen', { config: qwenConfig({ workspaceId: WS_A }) });

    writeTtsCredentialRef(env, 'aliyun-qwen', { credentialId: '   ', issuer: 'aliyun-bailian' });
    const badStatus = await made.tts.getProviderStatus('aliyun-qwen');
    expect(badStatus.ready).toBe(false);
    expect(badStatus.reason).toBe('invalid_credential_ref');
    expect(badStatus.aiCredential && badStatus.aiCredential.blocking).toBe(true);
    const badOut = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'bad ref' } });
    expect(badOut.ok).toBe(false);
    expect(badOut.providerCode).toBe('invalid_credential_ref');
    expect(capture.calls.length).toBe(0);
    expect(await made.legacyCredStore.getApiKey('aliyun-qwen')).toBe(LEGACY_QWEN_KEY);

    // Explicitly clearing the reference is the only way back to legacy behavior.
    expect(made.tts.setCredentialRef('aliyun-qwen', null).ok).toBe(true);
    const legacyOut = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'legacy path' } });
    expect(legacyOut.ok).toBe(true);
    expect(capture.keys[0]).toBe(LEGACY_QWEN_KEY);
    expect(capture.keys[0]).not.toBe(QWEN_SECRET);

    // Valid-shaped reference to a missing credential fails closed.
    const callsBefore = capture.calls.length;
    const missingRef = { credentialId: 'cred_missing_phase2b', issuer: 'aliyun-bailian' };
    expect(made.tts.setCredentialRef('aliyun-qwen', missingRef).ok).toBe(true);
    const missingStatus = await made.tts.getProviderStatus('aliyun-qwen');
    expect(missingStatus.ready).toBe(false);
    const missingOut = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'missing cred' } });
    expect(missingOut.ok).toBe(false);
    expect(String(missingOut.providerCode || '')).toContain('credential_');
    expect(capture.calls.length).toBe(callsBefore);

    // Valid credential that is later revoked also fails closed.
    const fresh = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(fresh.ok).toBe(true);
    expect(made.tts.setCredentialRef('aliyun-qwen', { credentialId: fresh.credentialId, issuer: 'aliyun-bailian' }).ok).toBe(true);
    const rev = await env.service.revoke({ credentialId: fresh.credentialId });
    expect(rev.ok).toBe(true);
    const revokedOut = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'revoked' } });
    expect(revokedOut.ok).toBe(false);
    expect(revokedOut.providerCode).toBe('credential_revoked');
    expect(capture.calls.length).toBe(callsBefore);
    expect(JSON.stringify(missingOut)).not.toContain(QWEN_SECRET);
    expect(JSON.stringify(revokedOut)).not.toContain(QWEN_SECRET);
  });

  it('keeps legacy Aliyun slots and config reads without auto-migration or auto-binding', async function () {
    env = createEnv({
      startMs: Date.now(), leaseTtlMs: 1000,
      legacy: new Map([
        ['voice-cred:aliyun-qwen:api-key', LEGACY_QWEN_KEY],
        ['voice-cred:aliyun-cosyvoice:api-key', LEGACY_COSY_KEY]
      ])
    });
    await env.service.initialize();
    expect(env.service.listCredentials()).toEqual([]);
    expect(env.registry.listBindings()).toEqual([]);
    const notConfigured = env.service.consumerStatus('voice:aliyun-qwen', qwenContext());
    expect(notConfigured.blocking).toBe(true);
    expect(notConfigured.reasonCode).toBe('not_configured');

    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    await made.legacyCredStore.setApiKey('aliyun-qwen', LEGACY_QWEN_KEY);
    const saved = await made.tts.saveProvider('aliyun-qwen', { config: qwenConfig({ workspaceId: WS_A }) });
    expect(saved.ok).toBe(true);
    // Pre-Phase-2B config files persist the legacy binding alongside the slot.
    writeTtsBinding(env, 'aliyun-qwen', 'cn-beijing', WS_A);
    const legacyStatus = await made.tts.getProviderStatus('aliyun-qwen');
    expect(legacyStatus.pilot).toBe(true);
    expect(legacyStatus.credentialRef).toBeNull();
    expect(legacyStatus.ready).toBe(true);
    const out = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'legacy qwen' } });
    expect(out.ok).toBe(true);
    expect(capture.keys[0]).toBe(LEGACY_QWEN_KEY);
    expect(env.service.listCredentials()).toEqual([]);
    expect(env.registry.listBindings()).toEqual([]);
    expect(env.legacyReader.map.get('voice-cred:aliyun-qwen:api-key')).toBe(LEGACY_QWEN_KEY);
    expect(env.legacyReader.map.get('voice-cred:aliyun-cosyvoice:api-key')).toBe(LEGACY_COSY_KEY);
  });

  it('bounds requests by remaining lease, rejects exhausted budget, and supports concurrent leased calls', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    await made.tts.saveProvider('aliyun-qwen', { config: qwenConfig({ workspaceId: WS_A }) });
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    expect(made.tts.setCredentialRef('aliyun-qwen', { credentialId: created.credentialId, issuer: 'aliyun-bailian' }).ok).toBe(true);

    let release;
    const gate = new Promise(function (r) { release = r; });
    capture.holdGate = gate;
    const p1 = made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'concurrent one' } });
    const p2 = made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'concurrent two' } });
    const bothStarted = await waitFor(function () { return capture.calls.length === 2; }, 2000);
    expect(bothStarted).toBe(true);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(2);
    release();
    capture.holdGate = null;
    const results = await Promise.all([p1, p2]);
    expect(results[0].ok).toBe(true);
    expect(results[1].ok).toBe(true);
    expect(capture.keys).toEqual([QWEN_SECRET, QWEN_SECRET]);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    // Exhausted lease budget fails before any adapter call.
    env.clock.set(Date.parse('2000-01-01T00:00:00.000Z'));
    const old = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(old.ok).toBe(true);
    expect(made.tts.setCredentialRef('aliyun-qwen', { credentialId: old.credentialId, issuer: 'aliyun-bailian' }).ok).toBe(true);
    const callsBefore = capture.calls.length;
    const exhausted = await made.tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'too old' } });
    expect(exhausted.ok).toBe(false);
    expect(exhausted.providerCode).toBe('lease_budget_exhausted');
    expect(capture.calls.length).toBe(callsBefore);
    expect(env.leaseManager.listValidLeases(old.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('calls the real Qwen provider through mocked HTTP with leased secret, derived workspace host, and releases the lease', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const transport = fx.createMockTransport([fx.makePendingSuccess({ format: 'mp3' })]);
    const legacyBackend = credentials.createMemoryBackend();
    const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
    const tts = createOnlineTtsService({
      userDataDir: env.tmpDir,
      credentialStore: legacyCredStore,
      aiCredentials: env.service,
      httpClient: transport,
      timeoutMs: 5000
    });
    const saved = await tts.saveProvider('aliyun-qwen', { config: qwenConfig({ workspaceId: WS_A }) });
    expect(saved.ok).toBe(true);
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    expect(tts.setCredentialRef('aliyun-qwen', { credentialId: created.credentialId, issuer: 'aliyun-bailian' }).ok).toBe(true);

    const out = await tts.generateLegacy({ engineId: 'aliyun-qwen', payload: { text: 'mock http synthesis' } });
    expect(out.ok).toBe(true);
    expect(transport.calls.request.length).toBe(1);
    expect(transport.calls.request[0].url).toBe('https://' + WS_A + '.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
    expect(transport.calls.request[0].headers.Authorization).toBe('Bearer ' + QWEN_SECRET);
    expect(transport.calls.download.length).toBe(1);
    expect(transport.calls.download[0].opts.headers).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain(QWEN_SECRET);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });
});

describe('Phase 2B Aliyun · D Scope changes and verification records', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('recomputes scope fingerprint on workspace/region change and invalidates verification records and old-context use', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const credId = created.credentialId;
    const ref = { credentialId: credId, issuer: 'aliyun-bailian' };
    expect(env.service.bind({ capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref }).ok).toBe(true);
    const ctxA = qwenContext('cn-beijing', WS_A);
    const verified = env.service.recordVerification({
      credentialId: credId, capabilityId: 'tts:aliyun-qwen.content', result: 'passed',
      model: qwen.MODEL_ID, endpointHost: ctxA.endpointHost, region: 'cn-beijing', workspaceId: WS_A
    });
    expect(verified.ok).toBe(true);
    expect(env.service.consumerStatus('voice:aliyun-qwen', ctxA).verificationState).toBe('verified');
    const before = env.registry.getCredential(credId);

    const updated = env.service.updateScope({
      credentialId: credId, scope: { workspaceId: WS_B }
    });
    expect(updated.ok).toBe(true);
    const after = env.registry.getCredential(credId);
    expect(after.scope.workspaceId).toBe(WS_B);
    expect(after.scope.region).toBe('cn-beijing');
    expect(after.scopeFingerprint).not.toBe(before.scopeFingerprint);
    expect(after.scopeRevision).toBeGreaterThan(before.scopeRevision);

    const ctxB = qwenContext('cn-beijing', WS_B);
    const statusB = env.service.consumerStatus('voice:aliyun-qwen', ctxB);
    expect(statusB.blocking).toBe(false);
    expect(statusB.dimensions.scope).toBe('matched');
    expect(statusB.verificationState).toBe('invalidated');
    const statusOld = env.service.consumerStatus('voice:aliyun-qwen', ctxA);
    expect(statusOld.blocking).toBe(true);
    expect(statusOld.scopeDetail.field).toBe('workspace');
    expect(env.service.preview({ capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref, context: ctxA }).ok).toBe(false);
    expect(env.service.preview({ capabilityId: 'tts:aliyun-qwen.content', credentialRef: ref, context: ctxB }).ok).toBe(true);
  });

  it('does not treat a verification recorded for another workspace as valid', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:aliyun-qwen.content', newSecret: QWEN_SECRET,
      productScopeConfirm: true, scope: { region: 'cn-beijing', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const ctx = qwenContext('cn-beijing', WS_A);
    const recorded = env.service.recordVerification({
      credentialId: created.credentialId, capabilityId: 'tts:aliyun-qwen.content', result: 'passed',
      model: qwen.MODEL_ID, endpointHost: ctx.endpointHost, region: 'cn-beijing', workspaceId: WS_B
    });
    expect(recorded.ok).toBe(true);
    const st = env.service.consumerStatus('voice:aliyun-qwen', ctx);
    expect(st.blocking).toBe(false);
    expect(st.verificationState).toBe('unverified');
  });
});
