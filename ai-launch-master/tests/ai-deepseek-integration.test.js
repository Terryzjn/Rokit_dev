'use strict';

// Phase 2A DeepSeek LLM + TTS integration acceptance tests.
// Isolated SQLite, memory credential backend, mocked HTTP/fetch and virtual clock.
// Never touches real credentials or provider APIs.

const fs = require('fs');
const catalog = require('../electron/ai/capability-catalog');
const { computeScopeFingerprint, normalizeScope } = require('../electron/ai/registry');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const llm = require('../electron/llm');
const secretsModule = require('../electron/secrets');
const credentials = require('../electron/voice/credentials');
const deepseek = require('../electron/voice/providers/deepseek-tts');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const fx = require('./helpers/voice-expansion-fixtures');

const DEEPSEEK_SECRET = 'sk-test-deepseek-phase2a-0123456789abcdef';
const DEEPSEEK_SECRET_B = 'sk-test-deepseek-phase2a-rotated-9876543210';
const LEGACY_LLM_KEY = 'mock-legacy-deepseek-llm-key-0001';
const LEGACY_TTS_KEY = 'mock-legacy-deepseek-tts-key-0001';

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
        audioRef: 'aref_fake_deepseek',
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

function deepseekReq(overrides) {
  return Object.assign({
    workflow: 'contentTts',
    providerId: deepseek.PROVIDER_ID,
    modelId: 'deepseek-tts',
    voiceId: 'stella',
    text: 'hello deepseek tts',
    format: 'wav',
    sampleRate: 24000
  }, overrides || {});
}

function makeDeepseekProvider(transport, credentialStore, extra) {
  const provider = deepseek.createDeepseekTtsProvider(Object.assign({
    credentialStore: credentialStore,
    httpClient: transport,
    binding: { workspaceId: '', region: 'global' },
    config: fx.deepseekConfig()
  }, extra || {}));
  return provider.createContentAdapter();
}

async function captureError(promise) {
  try { await promise; } catch (e) { return e; }
  throw new Error('expected rejection');
}

describe('Phase 2A DeepSeek · A Catalog', function () {
  it('publishes verified DeepSeek LLM and TTS pilot metadata', function () {
    const llmCap = catalog.getCapability('llm:deepseek.chat');
    const ttsCap = catalog.getCapability('tts:deepseek.content');
    expect(llmCap).toBeTruthy();
    expect(ttsCap).toBeTruthy();
    expect(llmCap).toMatchObject({
      issuer: 'deepseek', providerId: 'deepseek', apiProduct: 'deepseek-chat',
      authAdapter: 'bearer', pilot: true, reusable: true
    });
    expect(ttsCap).toMatchObject({
      issuer: 'deepseek', providerId: 'deepseek', apiProduct: 'deepseek-tools-tts',
      authAdapter: 'bearer', pilot: true, reusable: true
    });
    expect(llmCap.models).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    expect(ttsCap.models).toEqual(['deepseek-tts']);
    expect(ttsCap.voices).toEqual(['stella', 'tide']);
    expect(llmCap.requirements.endpointHosts).toEqual(['api.deepseek.com']);
    expect(ttsCap.requirements.endpointHosts).toEqual(['api.deepseek.com']);
    expect(llmCap.requirements.regions).toEqual(['global']);
    expect(ttsCap.requirements.regions).toEqual(['global']);
    expect(llmCap.officialAvailability.sourceUrl).toBe('https://api-docs.deepseek.com/');
    expect(ttsCap.officialAvailability.sourceUrl).toBe('https://api-docs.deepseek.com/guides/tts');
    expect(llmCap.implementationNotes).toMatch(/credentialRef/);
    expect(ttsCap.implementationNotes).toMatch(/64 KiB/);
    expect(ttsCap.implementationNotes).toMatch(/HTTP whole-response/);
    expect(catalog.listApiProductsForIssuer('deepseek').slice().sort()).toEqual(['deepseek-chat', 'deepseek-tools-tts']);
    expect(catalog.listApiProductsForIssuer('openai')).toContain('openai-chat-completions');
    expect(catalog.assertCatalogIntegrity()).toBeTruthy();
    expect(catalog.listCapabilities({ pilotOnly: true }).length).toBe(19);
  });
});

describe('Phase 2A DeepSeek · B Binding and explicit cross-product reuse', function () {
  let env;
  beforeEach(function () { llm.setAiCredentialService(null); });
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('single-product LLM credential cannot be bound or resolved for TTS', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const cred = env.registry.getCredential(created.credentialId);
    expect(cred.scope.apiProducts).toEqual(['deepseek-chat']);
    expect(cred.scope.productScope).toEqual(['deepseek-chat']);

    const bindTts = env.service.bind({
      capabilityId: 'tts:deepseek.content',
      credentialRef: { credentialId: cred.credentialId, issuer: 'deepseek' },
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts']
    });
    expect(bindTts.ok).toBe(false);
    expect(bindTts.reasonCode).toBe('scope_mismatch');
    expect(bindTts.scopeDetail && bindTts.scopeDetail.field).toBe('api_product');

    const prev = env.service.preview({
      capabilityId: 'tts:deepseek.content',
      credentialRef: { credentialId: cred.credentialId, issuer: 'deepseek' },
      context: {}
    });
    expect(prev.ok).toBe(false);
    expect(prev.reasonCode).toBe('scope_mismatch');
  });

  it('single-product TTS credential cannot be bound or resolved for LLM', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:deepseek.content', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const bindLlm = env.service.bind({
      capabilityId: 'llm:deepseek.chat',
      credentialRef: { credentialId: created.credentialId, issuer: 'deepseek' },
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts']
    });
    expect(bindLlm.ok).toBe(false);
    expect(bindLlm.reasonCode).toBe('scope_mismatch');
    expect(bindLlm.scopeDetail && bindLlm.scopeDetail.field).toBe('api_product');
  });

  it('dual-product credential requires explicit per-capability product confirmation on bind', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts'],
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const credId = created.credentialId;
    const ref = { credentialId: credId, issuer: 'deepseek' };

    const noConfirm = env.service.bind({ capabilityId: 'tts:deepseek.content', credentialRef: ref });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('product_scope_unconfirmed');

    const partial = env.service.bind({
      capabilityId: 'tts:deepseek.content', credentialRef: ref,
      productScopeConfirm: ['deepseek-tools-tts']
    });
    expect(partial.ok).toBe(false);
    expect(partial.reasonCode).toBe('product_scope_unconfirmed');

    const malformed = env.service.bind({
      capabilityId: 'tts:deepseek.content', credentialRef: ref,
      productScopeConfirm: ['deepseek-chat', '  ']
    });
    expect(malformed.ok).toBe(false);
    expect(malformed.reasonCode).toBe('product_scope_unconfirmed');

    const mismatchObj = env.service.bind({
      capabilityId: 'tts:deepseek.content', credentialRef: ref,
      productScopeConfirm: { apiProducts: ['deepseek-chat', 'deepseek-tools-tts'], productScope: ['deepseek-chat'] }
    });
    expect(mismatchObj.ok).toBe(false);
    expect(mismatchObj.reasonCode).toBe('product_scope_unconfirmed');

    const confirmed = env.service.bind({
      capabilityId: 'tts:deepseek.content', credentialRef: ref,
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts']
    });
    expect(confirmed.ok).toBe(true);
    expect(env.registry.listBindings({ credentialId: credId }).map(function (b) { return b.capabilityId; }).sort())
      .toEqual(['llm:deepseek.chat', 'tts:deepseek.content']);

    expect(env.service.consumerStatus('llm:deepseek').blocking).toBe(false);
    expect(env.service.consumerStatus('voice:deepseek').blocking).toBe(false);
    expect(env.service.preview({ capabilityId: 'tts:deepseek.content', credentialRef: ref, context: {} }).ok).toBe(true);
    expect(env.service.preview({ capabilityId: 'llm:deepseek.chat', credentialRef: ref, context: {} }).ok).toBe(true);
  });

  it('isolates issuers, unknown products, revoked credentials and rejected regions', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'deepseek' };

    const wrongIssuer = env.service.bind({
      capabilityId: 'llm:deepseek.chat', credentialRef: { credentialId: created.credentialId, issuer: 'openai' }
    });
    expect(wrongIssuer.ok).toBe(false);
    expect(wrongIssuer.reasonCode).toBe('issuer_mismatch');

    const unknownProduct = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: ['deepseek-chat', 'bogus-product'], scope: { accountType: 'payg', region: 'global' }
    });
    expect(unknownProduct.ok).toBe(false);
    expect(unknownProduct.reasonCode).toBe('invalid_product_scope');

    const badRegion = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'cn' }
    });
    expect(badRegion.ok).toBe(false);
    expect(badRegion.reasonCode).toBe('scope_mismatch');
    expect(badRegion.scopeDetail && badRegion.scopeDetail.field).toBe('region');

    const badAccount = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'subscription', region: 'global' }
    });
    expect(badAccount.ok).toBe(false);
    expect(badAccount.reasonCode).toBe('scope_mismatch');

    const noConfirmCreate = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: false
    });
    expect(noConfirmCreate.ok).toBe(false);
    expect(noConfirmCreate.reasonCode).toBe('product_scope_unconfirmed');

    const rev = await env.service.revoke({ credentialId: created.credentialId });
    expect(rev.ok).toBe(true);
    const afterRevoke = env.service.bind({
      capabilityId: 'tts:deepseek.content', credentialRef: ref,
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts']
    });
    expect(afterRevoke.ok).toBe(false);
    expect(afterRevoke.reasonCode).toBe('credential_revoked');
  });
});

describe('Phase 2A DeepSeek · C Scope updates and verification records', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('requires explicit confirmation before adding products, invalidates verification, and rechecks bindings', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const credId = created.credentialId;
    const v = env.service.recordVerification({
      credentialId: credId, capabilityId: 'llm:deepseek.chat', result: 'passed', model: 'deepseek-flash'
    });
    expect(v.ok).toBe(true);
    expect(env.service.consumerStatus('llm:deepseek').verificationState).toBe('verified');

    const noConfirm = env.service.updateScope({
      credentialId: credId, scope: { apiProducts: ['deepseek-chat', 'deepseek-tools-tts'], productScope: ['deepseek-chat', 'deepseek-tools-tts'] }
    });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('product_scope_unconfirmed');
    expect(env.registry.getCredential(credId).scopeRevision).toBe(0);
    expect(env.registry.getVerification(v.verification.verificationId).invalidatedAt).toBeNull();

    const malformed = env.service.updateScope({
      credentialId: credId, scope: { unexpected: 'x' }
    });
    expect(malformed.ok).toBe(false);
    expect(malformed.reasonCode).toBe('invalid_scope');

    const embedded = env.service.updateScope({
      credentialId: credId, scope: { region: 'global', apiProducts: ['deepseek-chat'], productScope: ['deepseek-chat'] }
    });
    // scope shape validator accepts consistent product fields here, but
    // productConfirmation is missing only when products change; keep this case
    // harmless and verify inconsistent product fields below.
    expect(embedded.ok).toBe(true);

    const inconsistent = env.service.updateScope({
      credentialId: credId, scope: { apiProducts: ['deepseek-chat', 'deepseek-tools-tts'], productScope: ['deepseek-chat'] },
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts']
    });
    expect(inconsistent.ok).toBe(false);
    expect(inconsistent.reasonCode).toBe('invalid_scope');

    const confirmed = env.service.updateScope({
      credentialId: credId, scope: { apiProducts: ['deepseek-chat', 'deepseek-tools-tts'], productScope: ['deepseek-chat', 'deepseek-tools-tts'] },
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts']
    });
    expect(confirmed.ok).toBe(true);
    expect(confirmed.scopeRevision).toBeGreaterThanOrEqual(1);
    expect(env.registry.getVerification(v.verification.verificationId).invalidatedAt).toBeTruthy();
    expect(env.registry.getVerification(v.verification.verificationId).invalidatedReason).toBe('scope_changed');

    const bindTts = env.service.bind({
      capabilityId: 'tts:deepseek.content',
      credentialRef: { credentialId: credId, issuer: 'deepseek' },
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts']
    });
    expect(bindTts.ok).toBe(true);

    const shrink = env.service.updateScope({
      credentialId: credId, scope: { apiProducts: ['deepseek-chat'], productScope: ['deepseek-chat'] }
    });
    expect(shrink.ok).toBe(false);
    expect(shrink.reasonCode).toBe('scope_mismatch');
    expect(env.registry.getCredential(credId).scope.apiProducts).toEqual(['deepseek-chat', 'deepseek-tools-tts']);
  });

  it('rotation invalidates old verification records for DeepSeek credentials', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:deepseek.content', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const v = env.service.recordVerification({
      credentialId: created.credentialId, capabilityId: 'tts:deepseek.content', result: 'passed', model: 'deepseek-tts'
    });
    expect(v.ok).toBe(true);
    const rot = await env.service.secretInput({
      action: 'rotate', credentialId: created.credentialId, newSecret: DEEPSEEK_SECRET_B
    });
    expect(rot.ok).toBe(true);
    const old = env.registry.getVerification(v.verification.verificationId);
    expect(old.invalidatedAt).toBeTruthy();
    const st = env.service.consumerStatus('voice:deepseek');
    expect(['invalidated', 'unverified']).toContain(st.verificationState);
  });
});

describe('Phase 2A DeepSeek · D Resolver integrity and leases', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('fails closed on product-field mismatch, bad fingerprint and unknown product before reading secrets', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'deepseek' };

    const mismatchScope = normalizeScope({
      region: 'global', workspaceId: null, accountType: 'payg',
      productScope: ['deepseek-tools-tts'], apiProducts: ['deepseek-chat']
    });
    env.store.run('UPDATE ai_credentials SET scope_json = ? WHERE credential_id = ?', [JSON.stringify(mismatchScope), ref.credentialId]);
    let out = env.service.preview({ capabilityId: 'llm:deepseek.chat', credentialRef: ref, context: {} });
    expect(out.ok).toBe(false);
    expect(out.reasonCode).toBe('invalid_scope');
    let res = await env.service.resolveForUse({ capabilityId: 'llm:deepseek.chat', credentialRef: ref, context: {} });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('invalid_scope');
    expect(env.leaseManager.listValidLeases(ref.credentialId, env.clock.iso()).length).toBe(0);

    env.store.run('UPDATE ai_credentials SET scope_json = ?, scope_fingerprint = ? WHERE credential_id = ?',
      [JSON.stringify(created.credential.scope), 'sha256:deadbeef', ref.credentialId]);
    out = env.service.preview({ capabilityId: 'llm:deepseek.chat', credentialRef: ref, context: {} });
    expect(out.ok).toBe(false);
    expect(out.reasonCode).toBe('scope_mismatch');
    expect(out.scopeDetail && out.scopeDetail.field).toBe('scope_fingerprint');
    res = await env.service.resolveForUse({ capabilityId: 'llm:deepseek.chat', credentialRef: ref, context: {} });
    expect(res.ok).toBe(false);
    expect(env.leaseManager.listValidLeases(ref.credentialId, env.clock.iso()).length).toBe(0);

    const bogusScope = normalizeScope({
      region: 'global', workspaceId: null, accountType: 'payg',
      productScope: ['deepseek-chat', 'bogus'], apiProducts: ['deepseek-chat', 'bogus']
    });
    env.store.run('UPDATE ai_credentials SET scope_json = ?, scope_fingerprint = ? WHERE credential_id = ?',
      [JSON.stringify(bogusScope), computeScopeFingerprint('deepseek', bogusScope, created.credential.authScheme), ref.credentialId]);
    out = env.service.preview({ capabilityId: 'llm:deepseek.chat', credentialRef: ref, context: {} });
    expect(out.ok).toBe(false);
    expect(out.reasonCode).toBe('invalid_product_scope');
  });

  it('acquires a lease before reading the secret and releases it after use', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    let leaseSeenAtRead = false;
    const origRead = env.secretStore.readSecret;
    env.secretStore.readSecret = async function () {
      const row = env.store.get("SELECT COUNT(*) AS c FROM ai_credential_leases WHERE status='active'");
      leaseSeenAtRead = Number(row.c) > 0;
      return origRead.apply(this, arguments);
    };
    const res = await env.service.resolveForUse({
      capabilityId: 'llm:deepseek.chat',
      credentialRef: { credentialId: created.credentialId, issuer: 'deepseek' },
      context: {}
    });
    expect(res.ok).toBe(true);
    expect(leaseSeenAtRead).toBe(true);
    expect(res.secretValue).toBe(DEEPSEEK_SECRET);
    expect(Object.keys(res)).not.toContain('secretValue');
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(1);
    await res.release();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });
});

describe('Phase 2A DeepSeek · E LLM integration', function () {
  let env;
  let originalFetch;
  let getApiKeySpy;
  beforeEach(function () { llm.setAiCredentialService(null); originalFetch = globalThis.fetch; });
  afterEach(function () {
    globalThis.fetch = originalFetch;
    llm.setAiCredentialService(null);
    if (getApiKeySpy) { getApiKeySpy.mockRestore(); getApiKeySpy = null; }
    if (env) { env.cleanup(); env = null; }
  });

  it('resolves explicit DeepSeek credentialRef, uses default base URL, and releases the lease', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(env.service);
    getApiKeySpy = vi.spyOn(secretsModule, 'getApiKey').mockResolvedValue(LEGACY_LLM_KEY);
    const fetchMock = vi.fn(async function (_url, init) {
      expect(init.headers.Authorization).toBe('Bearer ' + DEEPSEEK_SECRET);
      return {
        ok: true, status: 200,
        json: async function () {
          return { model: 'deepseek-flash', choices: [{ message: { content: 'deepseek-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;
    env.clock.set(Date.now());
    const res = await llm.chatCompleteDetailed({
      provider: 'deepseek', base_url: '', model: '',
      credentialRefs: { deepseek: { credentialId: created.credentialId, issuer: 'deepseek' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(true);
    expect(res.response.content).toBe('deepseek-ok');
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.deepseek.com/chat/completions');
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(res)).not.toContain(DEEPSEEK_SECRET);
  });

  it('fails closed on expired lease budget and on TTS-only credentials without falling back', async function () {
    env = createEnv({ leaseTtlMs: 100, startMs: Date.parse('2000-01-01T00:00:00.000Z') });
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(env.service);
    getApiKeySpy = vi.spyOn(secretsModule, 'getApiKey').mockResolvedValue(LEGACY_LLM_KEY);
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const exhausted = await llm.chatCompleteDetailed({
      provider: 'deepseek', base_url: 'https://api.deepseek.com', model: 'deepseek-flash',
      credentialRefs: { deepseek: { credentialId: created.credentialId, issuer: 'deepseek' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(exhausted.ok).toBe(false);
    expect(exhausted.error.type).toBe('credential_unavailable');
    expect(exhausted.reasonCode).toBe('lease_budget_exhausted');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('rejects TTS-only credential for LLM and preserves legacy path without a ref', async function () {
    env = createEnv();
    await env.service.initialize();
    const ttsOnly = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:deepseek.content', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(ttsOnly.ok).toBe(true);
    llm.setAiCredentialService(env.service);
    getApiKeySpy = vi.spyOn(secretsModule, 'getApiKey').mockResolvedValue(LEGACY_LLM_KEY);
    const fetchMock = vi.fn(async function (_url, init) {
      return {
        ok: true, status: 200,
        json: async function () {
          return { model: 'deepseek-chat', choices: [{ message: { content: 'legacy-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;

    const denied = await llm.chatCompleteDetailed({
      provider: 'deepseek', base_url: 'https://api.deepseek.com', model: 'deepseek-flash',
      credentialRefs: { deepseek: { credentialId: ttsOnly.credentialId, issuer: 'deepseek' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(denied.ok).toBe(false);
    expect(denied.error.type).toBe('credential_unavailable');
    expect(denied.reasonCode).toBe('scope_mismatch');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();

    const legacy = await llm.chatCompleteDetailed({
      provider: 'deepseek', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat'
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(legacy.ok).toBe(true);
    expect(legacy.response.content).toBe('legacy-ok');
    expect(getApiKeySpy).toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.deepseek.com/v1/chat/completions');
  });
});

describe('Phase 2A DeepSeek · F TTS integration and provider fixes', function () {
  let env;
  let originalFetch;
  beforeEach(function () { originalFetch = globalThis.fetch; });
  afterEach(function () {
    globalThis.fetch = originalFetch;
    llm.setAiCredentialService(null);
    if (env) { env.cleanup(); env = null; }
  });

  it('enforces 10000-char text limit and 64 KiB body guard before reading credentials or sending HTTP', async function () {
    expect(deepseek.MAX_TEXT_LENGTH).toBe(10000);
    expect(deepseek.MAX_REQUEST_BODY_BYTES).toBe(64 * 1024);
    let keyReads = 0;
    let httpCalls = 0;
    const store = {
      getApiKey: async function () { keyReads++; return 'mock-key'; },
      getStatus: async function () { return { configured: true }; }
    };
    const transport = { request: async function () { httpCalls++; throw new Error('should not send'); } };
    const adapter = makeDeepseekProvider(transport, store);
    const err = await captureError(adapter.synthesize(deepseekReq({ text: 'x'.repeat(10001) })));
    expect(err.code).toBe('invalid_request');
    expect(err.providerCode).toBe('text-too-long');
    expect(keyReads).toBe(0);
    expect(httpCalls).toBe(0);

    const longText = 'a'.repeat(10000);
    const bodyBytes = Buffer.byteLength(JSON.stringify({
      text: longText, voice_id: 'stella', format: 'wav', filter_markdown: true
    }), 'utf8');
    expect(bodyBytes).toBeLessThan(64 * 1024);
  });

  it('declares HTTP whole-response transport, uses audio/pcm Accept, wraps PCM and supports stella/tide', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 4800 });
    const transport = fx.createMockTransport([{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]);
    const backend = credentials.createMemoryBackend();
    const credStore = credentials.createVoiceCredentialStore({ backend: backend });
    await credStore.setApiKey('deepseek', 'mock-deepseek-tts-key');
    const adapter = makeDeepseekProvider(transport, credStore);
    const wavOut = await adapter.synthesize(deepseekReq({ voiceId: 'tide', format: 'wav' }));
    expect(wavOut.status).toBe('complete');
    expect(wavOut.audio.mime).toBe('audio/wav');
    expect(wavOut.providerMeta.contentStreaming).toBe(false);
    expect(wavOut.providerMeta.transport).toBe('http-whole-response');
    expect(transport.calls.request[0].headers.Accept).toBe('audio/wav');

    const pcmData = Buffer.alloc(960, 1);
    const pcmTransport = fx.createMockTransport([{ response: fx.makeRawResponse(200, pcmData, 'audio/pcm') }]);
    const pcmAdapter = makeDeepseekProvider(pcmTransport, credStore);
    const pcmOut = await pcmAdapter.synthesize(deepseekReq({ voiceId: 'stella', format: 'pcm' }));
    expect(pcmTransport.calls.request[0].headers.Accept).toBe('audio/pcm');
    expect(pcmOut.audio.format).toBe('wav');
    expect(pcmOut.audio.sampleRate).toBe(24000);
    expect(pcmOut.audio.channels).toBe(1);
    expect(pcmOut.providerMeta.contentStreaming).toBe(false);
    expect(pcmOut.providerMeta.transport).toBe('http-whole-response');
    expect(deepseek.CAPABILITIES.streaming).toBe('none');
  });

  it('online TTS service resolves DeepSeek pilot credential, never reads legacy slot, releases lease', async function () {
    env = createEnv({ leaseTtlMs: 1000 });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    await made.legacyCredStore.setApiKey('deepseek', LEGACY_TTS_KEY);

    const secureReject = await made.tts.saveProvider('deepseek', { config: fx.deepseekConfig(), apiKey: DEEPSEEK_SECRET });
    expect(secureReject.ok).toBe(false);
    expect(secureReject.reasonCode).toBe('secure_input_required');
    const saved = await made.tts.saveProvider('deepseek', { config: fx.deepseekConfig() });
    expect(saved.ok).toBe(true);

    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:deepseek.content', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const set = made.tts.setCredentialRef('deepseek', { credentialId: created.credentialId, issuer: 'deepseek' });
    expect(set.ok).toBe(true);

    env.clock.set(Date.now());
    const out = await made.tts.generateLegacy({ engineId: 'deepseek', payload: { text: 'hello pilot tts' } });
    expect(out.ok).toBe(true);
    expect(capture.calls.length).toBe(1);
    expect(capture.keys[0]).toBe(DEEPSEEK_SECRET);
    expect(capture.keys[0]).not.toBe(LEGACY_TTS_KEY);
    expect(capture.adapterOpts.timeoutMs).toBeGreaterThan(0);
    expect(capture.adapterOpts.timeoutMs).toBeLessThanOrEqual(990);
    expect(capture.synthOpts.timeoutMs).toBe(capture.adapterOpts.timeoutMs);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(out)).not.toContain(DEEPSEEK_SECRET);
    // Rollback to no ref (simulate legacy path) should keep using legacy slot only when no credentialRef is set.
    const cleared = made.tts.setCredentialRef('deepseek', null);
    expect(cleared.ok).toBe(true);
    const legacyOut = await made.tts.generateLegacy({ engineId: 'deepseek', payload: { text: 'legacy tts' } });
    expect(legacyOut.ok).toBe(true);
    expect(capture.keys[1]).toBe(LEGACY_TTS_KEY);
  });

  it('online TTS service fails closed for LLM-only credential and exhausted lease', async function () {
    env = createEnv({ leaseTtlMs: 100 });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    await made.legacyCredStore.setApiKey('deepseek', LEGACY_TTS_KEY);
    const saved = await made.tts.saveProvider('deepseek', { config: fx.deepseekConfig() });
    expect(saved.ok).toBe(true);
    const llmOnly = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(llmOnly.ok).toBe(true);
    made.tts.setCredentialRef('deepseek', { credentialId: llmOnly.credentialId, issuer: 'deepseek' });
    const denied = await made.tts.generateLegacy({ engineId: 'deepseek', payload: { text: 'hello' } });
    expect(denied.ok).toBe(false);
    expect(denied.providerCode).toBe('scope_mismatch');
    expect(capture.calls.length).toBe(0);
    expect(env.leaseManager.listValidLeases(llmOnly.credentialId, env.clock.iso()).length).toBe(0);

    // Valid TTS credential but expired/insufficient lease budget fails before adapter call.
    env.clock.set(Date.parse('2000-01-01T00:00:00.000Z'));
    const ttsCred = await env.service.secretInput({
      action: 'create', capabilityId: 'tts:deepseek.content', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(ttsCred.ok).toBe(true);
    made.tts.setCredentialRef('deepseek', { credentialId: ttsCred.credentialId, issuer: 'deepseek' });
    const exhausted = await made.tts.generateLegacy({ engineId: 'deepseek', payload: { text: 'hello' } });
    expect(exhausted.ok).toBe(false);
    expect(exhausted.providerCode).toBe('lease_budget_exhausted');
    expect(capture.calls.length).toBe(0);
    expect(env.leaseManager.listValidLeases(ttsCred.credentialId, env.clock.iso()).length).toBe(0);
  });
});

describe('Phase 2A DeepSeek · G Security and regression', function () {
  let env;
  beforeEach(function () { llm.setAiCredentialService(null); });
  afterEach(function () { if (env) { env.cleanup(); env = null; } llm.setAiCredentialService(null); });

  it('never exposes secrets in service metadata, errors or status, and does not auto-adopt legacy slots', async function () {
    env = createEnv({ legacy: new Map([['llm-api-key', LEGACY_LLM_KEY], ['voice-cred:deepseek:api-key', LEGACY_TTS_KEY]]) });
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:deepseek.chat', newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const list = env.service.listCredentials();
    expect(JSON.stringify(list)).not.toContain(DEEPSEEK_SECRET);
    expect(JSON.stringify(created)).not.toContain(DEEPSEEK_SECRET);
    expect(JSON.stringify(env.service.consumerStatus('llm:deepseek'))).not.toContain(DEEPSEEK_SECRET);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(LEGACY_LLM_KEY);
    expect(env.legacyReader.map.get('voice-cred:deepseek:api-key')).toBe(LEGACY_TTS_KEY);

    const bad = env.service.preview({
      capabilityId: 'llm:deepseek.chat',
      credentialRef: { credentialId: created.credentialId, issuer: 'openai' },
      context: {}
    });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain(DEEPSEEK_SECRET);
  });

  it('validates scope/adoption before reading legacy secret and keeps OpenAI pilot intact', async function () {
    env = createEnv({ legacy: new Map([['llm-api-key', LEGACY_LLM_KEY]]) });
    await env.service.initialize();
    let legacyReads = 0;
    const origRead = env.legacyReader.readLlmApiKey;
    env.legacyReader.readLlmApiKey = async function () { legacyReads++; return origRead.apply(this, arguments); };

    const badAdopt = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:deepseek.chat',
      productScopeConfirm: ['deepseek-chat', 'unknown-product']
    });
    expect(badAdopt.ok).toBe(false);
    expect(legacyReads).toBe(0);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(LEGACY_LLM_KEY);

    const noConfirm = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:deepseek.chat'
    });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('product_scope_unconfirmed');
    expect(legacyReads).toBe(0);

    const openai = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:openai.chat', newSecret: 'sk-openai-regression-123456',
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(openai.ok).toBe(true);
    expect(env.service.preview({
      capabilityId: 'llm:openai.chat',
      credentialRef: { credentialId: openai.credentialId, issuer: 'openai' },
      context: {}
    }).ok).toBe(true);
    const crossIssuer = env.service.bind({
      capabilityId: 'tts:deepseek.content',
      credentialRef: { credentialId: openai.credentialId, issuer: 'deepseek' },
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts']
    });
    expect(crossIssuer.ok).toBe(false);
    expect(crossIssuer.reasonCode).toBe('issuer_mismatch');
  });
});
