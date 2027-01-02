'use strict';

// P2-2 · Unified credential lifecycle governance and explicit migration/create wiring.
// T01–T28 focused lifecycle coverage. Isolated temp dirs / temp SQLite / memory
// secret backend / fake TTS catalog only. Never touches real API keys, keytar,
// production databases or provider networks.

const fs = require('fs');
const path = require('path');
const { createEnv } = require('./helpers/ai-credential-fixture');
const catalog = require('../electron/ai/capability-catalog');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const credentials = require('../electron/voice/credentials');
const openaiFx = require('./helpers/voice-openai-fixtures');
const { stripSensitive } = require('../electron/ai/service');
const { LEGACY_COMPAT_CAPABILITIES } = require('../electron/ai/resolver');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const OPENAI_SECRET = 'sk-test-p22-openai-0123456789abcdef';
const OPENAI_SECRET_2 = 'sk-test-p22-openai-2-0123456789abcdef';
const MM_SECRET = 'sk-test-p22-minimax-0123456789abcdef';
const QWEN_SECRET = 'sk-test-p22-qwen-0123456789abcdef';
const GEMINI_SECRET = 'AIza-test-p22-gemini-0123456789';
const LEGACY_VOICE_OPENAI = 'legacy-voice-openai-p22-0123456789';
const LEGACY_VOICE_MM = 'legacy-voice-minimax-p22-0123456789';
const LEGACY_LLM = 'legacy-llm-p22-0123456789';

function readTtsConfig(env) {
  return JSON.parse(fs.readFileSync(path.join(env.tmpDir, 'voice-online-config.json'), 'utf8'));
}

function makeFakeCatalog(capture) {
  return {
    resolveConfig: function (cfg) { capture.resolved = cfg; return cfg; },
    createContentAdapter: function (providerId, opts) {
      return {
        synthesize: async function (req) {
          capture.calls.push({ providerId: providerId, req: req });
          const key = await opts.credentialStore.getApiKey(providerId);
          capture.keys.push(key);
          return {
            providerId: providerId,
            modelId: opts.config.modelId,
            voiceId: opts.config.voiceId,
            audio: {
              kind: 'buffer', buffer: Buffer.from('RIFF-fake-wav', 'utf8'),
              mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 100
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
      return { audioRef: 'aref_fake_p22', storage: 'inline', metadata: { mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 100 } };
    },
    readBuffer: function () { return buf; }
  };
}

function makeTts(env, capture) {
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    catalog: makeFakeCatalog(capture),
    audioStore: makeFakeAudioStore(),
    timeoutMs: 5000
  });
  return { tts: tts, legacyBackend: legacyBackend, legacyCredStore: legacyCredStore };
}

function makeIpcMain() {
  const handlers = new Map();
  return {
    handlers: handlers,
    handle: function (ch, fn) { handlers.set(ch, fn); },
    removeHandler: function (ch) { handlers.delete(ch); },
    invoke: async function (ch, event, payload) {
      const fn = handlers.get(ch);
      if (!fn) throw new Error('missing handler ' + ch);
      return fn(event, payload);
    }
  };
}

function capOf(capabilityId) {
  const c = catalog.getCapability(capabilityId);
  if (!c) throw new Error('unknown capability ' + capabilityId);
  return c;
}

function baseFields(capabilityId, extra) {
  const c = capOf(capabilityId);
  return Object.assign({
    capabilityId: capabilityId,
    issuer: c.issuer,
    apiProduct: c.apiProduct,
    authScheme: c.authScheme || c.providerAuthScheme,
    providerId: c.providerId,
    consumerId: c.consumerId
  }, extra || {});
}

async function createManaged(env, opts) {
  const c = capOf(opts.capabilityId);
  const input = Object.assign(
    baseFields(opts.capabilityId),
    {
      action: 'create',
      newSecret: opts.secret,
      productScopeConfirm: opts.productScopeConfirm === undefined ? [c.apiProduct] : opts.productScopeConfirm,
      scope: opts.scope === undefined ? { region: c.requirements.regions[0] || 'global', accountType: 'payg' } : opts.scope,
      label: opts.label || 'p2-2-test'
    },
    opts.extra || {}
  );
  if (opts.opId !== undefined) input.opId = opts.opId;
  return env.service.secretInput(input);
}

async function adoptVoice(env, opts) {
  const c = capOf(opts.capabilityId);
  const input = Object.assign(
    baseFields(opts.capabilityId),
    {
      sourceKind: 'voice-legacy',
      sourceProviderId: c.providerId,
      targetCapabilityId: opts.capabilityId,
      productScopeConfirm: opts.productScopeConfirm === undefined ? [c.apiProduct] : opts.productScopeConfirm,
      scope: opts.scope === undefined ? { region: c.requirements.regions[0] || 'global', accountType: 'payg' } : opts.scope,
      label: opts.label || 'p2-2-adopt'
    },
    opts.extra || {}
  );
  if (opts.opId !== undefined) input.opId = opts.opId;
  return env.service.adoptLegacy(input);
}

function countRows(env, table, where, params) {
  const sql = 'SELECT COUNT(*) AS c FROM ' + table + (where ? ' WHERE ' + where : '');
  return Number(env.registry.get(sql, params || []).c);
}

describe('P2-2 lifecycle governance · explicit migration, managed create, binding/mirror, lifecycle', function () {
  let env = null;

  afterEach(function () {
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  it('T01: explicit voice-legacy migration succeeds with full validation, activation, binding and Registry authority', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]);
    const mirrorEvents = [];
    env = createEnv({
      legacy: legacy,
      onCredentialRefChanged: function (change) { mirrorEvents.push(change); return { ok: true }; }
    });
    await env.service.initialize();
    const res = await adoptVoice(env, {
      capabilityId: 'tts:openai-gpt.content',
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(res.ok).toBe(true);
    expect(res.credentialId).toMatch(/^cred_/);
    expect(res.credential.status).toBe('active');
    expect(res.credential.issuer).toBe('openai');
    expect(res.credential.legacyOrigin.sourceKind).toBe('voice-legacy');
    expect(res.operation.phase).toBe('completed');
    const binding = env.registry.getBinding('voice:openai-gpt', 'tts:openai-gpt.content');
    expect(binding).toBeTruthy();
    expect(binding.credentialRef.credentialId).toBe(res.credentialId);
    expect(env.backend._map.get('Rokit|ai-cred:' + res.credentialId + ':v1')).toBe(LEGACY_VOICE_OPENAI);
    expect(mirrorEvents.length).toBe(1);
    expect(mirrorEvents[0].capabilityId).toBe('tts:openai-gpt.content');
    expect(mirrorEvents[0].providerId).toBe('openai-gpt');
    expect(mirrorEvents[0].credentialRef).toEqual({ credentialId: res.credentialId, issuer: 'openai' });
    const text = JSON.stringify(res);
    expect(text).not.toContain(LEGACY_VOICE_OPENAI);
    expect(text).not.toContain('secretRef');
    expect(text).not.toContain('newSecret');
  });

  it('T02: explicit migration without confirmation is rejected and creates nothing', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const res = await adoptVoice(env, {
      capabilityId: 'tts:openai-gpt.content',
      productScopeConfirm: false
    });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('product_scope_unconfirmed');
    expect(countRows(env, 'ai_credentials')).toBe(0);
    expect(countRows(env, 'ai_credential_bindings')).toBe(0);
    expect(countRows(env, 'ai_credential_operations')).toBe(0);
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_OPENAI);
  });

  it('T03: missing / empty / wrong productScopeConfirm is rejected', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const cases = [undefined, null, [], {}, '', ['openai-realtime-content-telephony'], { apiProducts: [] }];
    for (const confirm of cases) {
      const c = capOf('tts:openai-gpt.content');
      const input = {
        sourceKind: 'voice-legacy',
        sourceProviderId: 'openai-gpt',
        targetCapabilityId: 'tts:openai-gpt.content',
        issuer: c.issuer,
        apiProduct: c.apiProduct,
        authScheme: c.authScheme,
        providerId: c.providerId,
        consumerId: c.consumerId,
        scope: { region: 'global', accountType: 'payg' }
      };
      if (confirm !== undefined) input.productScopeConfirm = confirm;
      const res = await env.service.adoptLegacy(input);
      expect(res.ok, String(confirm)).toBe(false);
      expect(res.reasonCode, String(confirm)).toBe('product_scope_unconfirmed');
    }
    expect(countRows(env, 'ai_credentials')).toBe(0);
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_OPENAI);
  });

  it('T04: confirmed migration with mismatched issuer / apiProduct / authScheme / provider / consumer is still rejected', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const base = {
      sourceKind: 'voice-legacy', sourceProviderId: 'openai-gpt',
      targetCapabilityId: 'tts:openai-gpt.content', productScopeConfirm: true,
      scope: { region: 'global', accountType: 'payg' }
    };
    const badIssuer = await env.service.adoptLegacy(Object.assign({}, base, { issuer: 'minimax-global' }));
    expect(badIssuer.ok).toBe(false);
    expect(badIssuer.reasonCode).toBe('issuer_mismatch');
    const badProduct = await env.service.adoptLegacy(Object.assign({}, base, { apiProduct: 'minimax-t2a-v2' }));
    expect(badProduct.ok).toBe(false);
    expect(badProduct.reasonCode).toBe('scope_mismatch');
    const badScheme = await env.service.adoptLegacy(Object.assign({}, base, { authScheme: 'api-key' }));
    expect(badScheme.ok).toBe(false);
    expect(badScheme.reasonCode).toBe('auth_scheme_mismatch');
    const badProvider = await env.service.adoptLegacy(Object.assign({}, base, { providerId: 'minimax-native' }));
    expect(badProvider.ok).toBe(false);
    expect(badProvider.reasonCode).toBe('provider_capability_mismatch');
    const badConsumer = await env.service.adoptLegacy(Object.assign({}, base, { consumerId: 'voice:minimax-native' }));
    expect(badConsumer.ok).toBe(false);
    expect(badConsumer.reasonCode).toBe('consumer_capability_mismatch');
    expect(countRows(env, 'ai_credentials')).toBe(0);
  });

  it('T05: scope mismatches are rejected (qwen workspace/region, bind scope/consumer mismatches)', async function () {
    const legacy = new Map([
      ['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI],
      ['voice-cred:aliyun-qwen:api-key', QWEN_SECRET]
    ]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const noWorkspace = await adoptVoice(env, {
      capabilityId: 'tts:aliyun-qwen.content',
      scope: { region: 'cn-beijing', accountType: 'payg' }
    });
    expect(noWorkspace.ok).toBe(false);
    expect(noWorkspace.reasonCode).toBe('scope_mismatch');
    expect(noWorkspace.scopeDetail.field).toBe('workspace');
    const badRegion = await adoptVoice(env, {
      capabilityId: 'tts:aliyun-qwen.content',
      scope: { region: 'global', workspaceId: 'ws_p22', accountType: 'payg' }
    });
    expect(badRegion.ok).toBe(false);
    expect(badRegion.reasonCode).toBe('scope_mismatch');
    expect(badRegion.scopeDetail.field).toBe('region');
    const okQwen = await adoptVoice(env, {
      capabilityId: 'tts:aliyun-qwen.content',
      scope: { region: 'cn-beijing', workspaceId: 'ws_p22', accountType: 'payg' }
    });
    expect(okQwen.ok).toBe(true);
    expect(okQwen.credential.scope.workspaceId).toBe('ws_p22');

    const created = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const bindShapeMismatch = env.service.bind({
      capabilityId: 'tts:openai-gpt.content',
      credentialId: created.credentialId,
      issuer: 'openai',
      scope: { region: 'global', accountType: 'unknown' }
    });
    expect(bindShapeMismatch.ok).toBe(false);
    expect(bindShapeMismatch.reasonCode).toBe('scope_mismatch');
    expect(bindShapeMismatch.scopeDetail.field).toBe('accountType');
    const bindConsumerMismatch = env.service.bind({
      capabilityId: 'tts:openai-gpt.content',
      credentialId: created.credentialId,
      issuer: 'openai',
      consumerId: 'voice:minimax-native'
    });
    expect(bindConsumerMismatch.ok).toBe(false);
    expect(bindConsumerMismatch.reasonCode).toBe('consumer_capability_mismatch');
  });

  it('T06: llm-api-key is never automatically read, copied or migrated during init/status/resolve', async function () {
    const legacy = new Map([['llm-api-key', LEGACY_LLM]]);
    env = createEnv({ legacy: legacy });
    const reads = [];
    env.legacyReader.readLlmApiKey = async function () { reads.push('llm'); return LEGACY_LLM; };
    env.legacyReader.readVoiceKey = async function (pid) { reads.push('voice:' + pid); return null; };
    await env.service.initialize();
    expect(env.service.listCredentials().length).toBe(0);
    expect(reads).toEqual([]);
    const preview = env.service.preview({
      capabilityId: 'tts:openai-gpt.content',
      includeLegacyStatus: true,
      legacyStatus: { configured: true }
    });
    expect(JSON.stringify(preview)).not.toContain(LEGACY_LLM);
    const st = env.service.consumerStatus({ capabilityId: 'tts:openai-gpt.content', includeLegacyStatus: true, legacyStatus: { configured: true } }, { region: 'global', accountType: 'payg' });
    expect(JSON.stringify(st)).not.toContain(LEGACY_LLM);
    expect(st.credentialSource).not.toBe('explicit-ref');
    expect(reads).toEqual([]);
    expect(env.service.listCredentials().length).toBe(0);
    expect(legacy.get('llm-api-key')).toBe(LEGACY_LLM);
  });

  it('T07: explicit llm-api-key adoption validates full explicit fields and only reads the chosen source', async function () {
    const legacy = new Map([['llm-api-key', LEGACY_LLM], ['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]);
    env = createEnv({ legacy: legacy });
    let voiceReads = 0;
    const originalReadVoice = env.legacyReader.readVoiceKey;
    env.legacyReader.readVoiceKey = async function (pid) { voiceReads++; return originalReadVoice(pid); };
    env.legacyReader.getLlmProviderId = function () { return 'openai'; };
    await env.service.initialize();
    const c = capOf('llm:openai.chat');
    const base = {
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat',
      productScopeConfirm: [c.apiProduct], scope: { region: 'global', accountType: 'payg' }
    };
    const badProduct = await env.service.adoptLegacy(Object.assign({}, base, { apiProduct: 'gemini-openai-chat' }));
    expect(badProduct.reasonCode).toBe('scope_mismatch');
    const badScheme = await env.service.adoptLegacy(Object.assign({}, base, { authScheme: 'api-key' }));
    expect(badScheme.reasonCode).toBe('auth_scheme_mismatch');
    const badProvider = await env.service.adoptLegacy(Object.assign({}, base, { providerId: 'gemini' }));
    expect(badProvider.reasonCode).toBe('provider_capability_mismatch');
    const badConsumer = await env.service.adoptLegacy(Object.assign({}, base, { consumerId: 'llm:gemini' }));
    expect(badConsumer.reasonCode).toBe('consumer_capability_mismatch');
    const unconfirmed = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat',
      issuer: 'openai', apiProduct: 'openai-chat-completions', authScheme: 'bearer',
      providerId: 'openai', consumerId: 'llm:openai',
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(unconfirmed.reasonCode).toBe('product_scope_unconfirmed');
    const ok = await env.service.adoptLegacy(Object.assign({}, base, {
      issuer: 'openai', apiProduct: 'openai-chat-completions', authScheme: 'bearer',
      providerId: 'openai', consumerId: 'llm:openai'
    }));
    expect(ok.ok).toBe(true);
    expect(ok.credential.issuer).toBe('openai');
    expect(env.backend._map.get('Rokit|ai-cred:' + ok.credentialId + ':v1')).toBe(LEGACY_LLM);
    expect(voiceReads).toBe(0);
    expect(legacy.get('llm-api-key')).toBe(LEGACY_LLM);
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_OPENAI);
  });

  it('T08: migrated legacy slot is retained and never deleted or overwritten', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const res = await adoptVoice(env, { capabilityId: 'tts:openai-gpt.content' });
    expect(res.ok).toBe(true);
    expect(legacy.has('voice-cred:openai-gpt:api-key')).toBe(true);
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_OPENAI);
    expect(legacy.size).toBe(1);
    expect(env.service.listCredentials().length).toBe(1);
  });

  it('T09: new Managed credential creation supports MiniMax dynamic accountType and binds explicitly', async function () {
    const mirrors = [];
    env = createEnv({ onCredentialRefChanged: function (c) { mirrors.push(c); return { ok: true }; } });
    await env.service.initialize();
    const sub = await createManaged(env, {
      capabilityId: 'tts:minimax-native.content',
      secret: MM_SECRET,
      scope: { region: 'global', accountType: 'subscription' }
    });
    expect(sub.ok).toBe(true);
    expect(sub.credential.issuer).toBe('minimax-global');
    expect(sub.credential.scope.accountType).toBe('subscription');
    expect(sub.credential.scope.region).toBe('global');
    expect(sub.credential.scope.productScope).toEqual(['minimax-t2a-v2']);
    expect(env.registry.getBinding('voice:minimax-native', 'tts:minimax-native.content').credentialRef.credentialId).toBe(sub.credentialId);
    expect(mirrors[0].providerId).toBe('minimax-native');
    expect(JSON.stringify(sub)).not.toContain(MM_SECRET);
    const payg = await createManaged(env, {
      capabilityId: 'tts:minimax-native.content',
      secret: MM_SECRET + '-2',
      scope: { region: 'us-west', accountType: 'payg' }
    });
    expect(payg.ok).toBe(true);
    expect(payg.credential.scope.accountType).toBe('payg');
    expect(payg.credential.scope.region).toBe('us-west');
    const badAccount = await createManaged(env, {
      capabilityId: 'tts:minimax-native.content',
      secret: MM_SECRET + '-3',
      scope: { region: 'global', accountType: 'enterprise' }
    });
    expect(badAccount.ok).toBe(false);
    expect(badAccount.reasonCode).toBe('scope_mismatch');
    expect(badAccount.scopeDetail.field).toBe('account_type');
  });

  it('T10: create succeeds but mirror persist fails => recoverable state, credential retained, no fake success', async function () {
    let failMirror = true;
    env = createEnv({
      onCredentialRefChanged: function () {
        if (failMirror) return { ok: false, reasonCode: 'credential_ref_mirror_mismatch' };
        return { ok: true };
      }
    });
    await env.service.initialize();
    const res = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content',
      secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('credential_ref_mirror_failed');
    expect(res.errorCode).toBe('credential_ref_mirror_failed');
    expect(res.recoverable).toBe(true);
    expect(res.bindingCommitted).toBe(true);
    expect(res.retryAction).toBe('bind');
    expect(res.mirrorReason).toBe('credential_ref_mirror_mismatch');
    expect(res.credentialId).toBeTruthy();
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect(env.registry.getCredential(res.credentialId).status).toBe('active');
    expect(env.registry.getBinding('voice:openai-gpt', 'tts:openai-gpt.content').credentialRef.credentialId).toBe(res.credentialId);
    expect(env.backend._map.get('Rokit|ai-cred:' + res.credentialId + ':v1')).toBe(OPENAI_SECRET);
    expect(JSON.stringify(res)).not.toContain(OPENAI_SECRET);

    failMirror = false;
    const retried = env.service.bind({
      capabilityId: 'tts:openai-gpt.content',
      credentialId: res.credentialId,
      issuer: 'openai',
      apiProduct: 'openai-realtime-content-tts',
      authScheme: 'bearer',
      providerId: 'openai-gpt',
      consumerId: 'voice:openai-gpt',
      scope: { region: 'global', accountType: 'payg' },
      mirrorConfirm: true
    });
    expect(retried.ok).toBe(true);
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect(env.backend._map.size).toBe(1);
  });

  it('T11: retry binding/save does not duplicate the created credential and is repeatable', async function () {
    let attempts = 0;
    env = createEnv({
      onCredentialRefChanged: function () {
        attempts++;
        return attempts === 1 ? { ok: false, reasonCode: 'config_persist_failed' } : { ok: true };
      }
    });
    await env.service.initialize();
    const res = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content',
      secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(res.ok).toBe(false);
    expect(res.bindingCommitted).toBe(true);
    const retryPayload = {
      capabilityId: 'tts:openai-gpt.content',
      credentialId: res.credentialId,
      issuer: 'openai',
      apiProduct: 'openai-realtime-content-tts',
      authScheme: 'bearer',
      providerId: 'openai-gpt',
      consumerId: 'voice:openai-gpt',
      scope: { region: 'global', accountType: 'payg' }
    };
    const r1 = env.service.bind(Object.assign({}, retryPayload, { mirrorConfirm: true }));
    expect(r1.ok).toBe(true);
    const r2 = env.service.bind(Object.assign({}, retryPayload, { mirrorConfirm: true }));
    expect(r2.ok).toBe(true);
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect(countRows(env, 'ai_credential_bindings')).toBe(1);
    expect(env.backend._map.size).toBe(1);
  });

  it('T12: repeated explicit migration is idempotent (alreadyMigrated and same-opId alreadyProcessed)', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const first = await adoptVoice(env, { capabilityId: 'tts:openai-gpt.content' });
    expect(first.ok).toBe(true);
    const second = await adoptVoice(env, { capabilityId: 'tts:openai-gpt.content' });
    expect(second.ok).toBe(true);
    expect(second.alreadyMigrated).toBe(true);
    expect(second.credentialId).toBe(first.credentialId);
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(env.backend._map.size).toBe(1);

    const legacyApi = new Map([['llm-api-key', LEGACY_LLM]]);
    const env2 = createEnv({ legacy: legacyApi });
    try {
      await env2.service.initialize();
      env2.legacyReader.getLlmProviderId = function () { return 'openai'; };
      const input = {
        sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat',
        productScopeConfirm: true, scope: { region: 'global', accountType: 'payg' },
        opId: 'op_p22_adopt_idem_1'
      };
      const a = await env2.service.adoptLegacy(input);
      expect(a.ok).toBe(true);
      expect(a.operation.operationId).toBe('op_p22_adopt_idem_1');
      const b = await env2.service.adoptLegacy(input);
      expect(b.ok).toBe(true);
      expect(b.alreadyProcessed).toBe(true);
      expect(b.credentialId).toBe(a.credentialId);
      expect(b.operation.operationId).toBe('op_p22_adopt_idem_1');
      expect(countRows(env2, 'ai_credentials')).toBe(1);
      expect(countRows(env2, 'ai_credential_operations')).toBe(1);
    } finally {
      env2.cleanup();
    }
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_OPENAI);
  });

  it('T13: repeated create with same opId is idempotent and reuses the original identity', async function () {
    env = createEnv();
    await env.service.initialize();
    const opts = {
      capabilityId: 'tts:openai-gpt.content',
      secret: OPENAI_SECRET,
      opId: 'op_p22_create_idem_1',
      scope: { region: 'global', accountType: 'payg' }
    };
    const first = await createManaged(env, opts);
    expect(first.ok).toBe(true);
    expect(first.operation.operationId).toBe('op_p22_create_idem_1');
    const second = await createManaged(env, opts);
    expect(second.ok).toBe(true);
    expect(second.alreadyProcessed).toBe(true);
    expect(second.credentialId).toBe(first.credentialId);
    expect(second.operation.operationId).toBe('op_p22_create_idem_1');
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect(env.backend._map.size).toBe(1);
    expect(env.service.listCredentials().length).toBe(1);
  });

  it('T14: Registry Binding is authoritative and credentialRef mirror stays consistent across create/bind/unbind', async function () {
    let tts = null;
    env = createEnv({
      onCredentialRefChanged: function (change) {
        if (!tts) return { ok: true };
        return tts.setCredentialRef(change.providerId, change.credentialRef, { mirrorConfirm: change.mirrorConfirm === true });
      }
    });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    tts = made.tts;
    expect((await tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() })).ok).toBe(true);
    const created = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content',
      secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const binding = env.registry.getBinding('voice:openai-gpt', 'tts:openai-gpt.content');
    expect(binding.credentialRef).toEqual({ credentialId: created.credentialId, issuer: 'openai' });
    const stored = tts.getStoredCredentialRef('openai-gpt');
    expect(stored.ok).toBe(true);
    expect(stored.credentialRef).toEqual({ credentialId: created.credentialId, issuer: 'openai' });
    const raw = readTtsConfig(env);
    expect(raw.providers['openai-gpt'].credentialRef.credentialId).toBe(created.credentialId);
    expect(JSON.stringify(raw)).not.toContain(OPENAI_SECRET);

    const unbound = env.service.unbind({ capabilityId: 'tts:openai-gpt.content', consumerId: 'voice:openai-gpt' });
    expect(unbound.ok).toBe(true);
    expect(unbound.removed).toBe(1);
    expect(env.registry.getBinding('voice:openai-gpt', 'tts:openai-gpt.content')).toBeNull();
    expect(tts.getStoredCredentialRef('openai-gpt').credentialRefState).toBe('cleared');
    expect(readTtsConfig(env).providers['openai-gpt'].credentialRefCleared).toBe(true);
    // Binding removal did not delete the managed credential or secret.
    expect(env.registry.getCredential(created.credentialId).status).toBe('active');
    expect(env.backend._map.has('Rokit|ai-cred:' + created.credentialId + ':v1')).toBe(true);
  });

  it('T15: mirror mismatch and persist failure never report fake success; retry with confirmation restores mirror', async function () {
    let tts = null;
    env = createEnv({
      onCredentialRefChanged: function (change) {
        if (!tts) return { ok: true };
        return tts.setCredentialRef(change.providerId, change.credentialRef, { mirrorConfirm: change.mirrorConfirm === true });
      }
    });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    tts = made.tts;
    expect((await tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() })).ok).toBe(true);
    const cred1 = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(cred1.ok).toBe(true);

    // A different credential tries to overwrite the existing mirror without confirmation.
    const cred2 = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET_2,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(cred2.ok).toBe(false);
    expect(cred2.reasonCode).toBe('credential_ref_mirror_failed');
    expect(cred2.bindingCommitted).toBe(true);
    expect(cred2.recoverable).toBe(true);
    expect(cred2.mirrorReason).toBe('credential_ref_mirror_mismatch');
    expect(cred2.credentialId).toBeTruthy();
    // Registry binding is authoritative and points at cred2; mirror still holds cred1.
    expect(env.registry.getBinding('voice:openai-gpt', 'tts:openai-gpt.content').credentialRef.credentialId).toBe(cred2.credentialId);
    expect(tts.getStoredCredentialRef('openai-gpt').credentialRef.credentialId).toBe(cred1.credentialId);
    expect(countRows(env, 'ai_credentials')).toBe(2);
    // Explicit confirmed retry updates the mirror without creating another credential.
    const retry = env.service.bind({
      capabilityId: 'tts:openai-gpt.content',
      credentialId: cred2.credentialId,
      issuer: 'openai',
      apiProduct: 'openai-realtime-content-tts',
      authScheme: 'bearer',
      providerId: 'openai-gpt',
      consumerId: 'voice:openai-gpt',
      scope: { region: 'global', accountType: 'payg' },
      mirrorConfirm: true
    });
    expect(retry.ok).toBe(true);
    expect(tts.getStoredCredentialRef('openai-gpt').credentialRef.credentialId).toBe(cred2.credentialId);
    expect(countRows(env, 'ai_credentials')).toBe(2);

    // Persist failure through the real TTS file write.
    expect((await tts.saveProvider('minimax-native', { config: require('./helpers/voice-expansion-fixtures').minimaxNativeConfig() })).ok).toBe(true);
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(function () { throw new Error('disk full'); });
    const mm = await createManaged(env, {
      capabilityId: 'tts:minimax-native.content',
      secret: MM_SECRET,
      scope: { region: 'global', accountType: 'subscription' }
    });
    expect(mm.ok).toBe(false);
    expect(mm.reasonCode).toBe('credential_ref_mirror_failed');
    expect(mm.bindingCommitted).toBe(true);
    expect(mm.mirrorReason).toBe('credential_ref_mirror_failed');
    expect(renameSpy).toHaveBeenCalled();
    expect(env.registry.getBinding('voice:minimax-native', 'tts:minimax-native.content').credentialRef.credentialId).toBe(mm.credentialId);
    expect(tts.getStoredCredentialRef('minimax-native').credentialRef).toBe(null);
    const mmRetry = env.service.bind({
      capabilityId: 'tts:minimax-native.content',
      credentialId: mm.credentialId,
      issuer: 'minimax-global',
      apiProduct: 'minimax-t2a-v2',
      authScheme: 'bearer',
      providerId: 'minimax-native',
      consumerId: 'voice:minimax-native',
      scope: { region: 'global', accountType: 'subscription' },
      mirrorConfirm: true
    });
    expect(mmRetry.ok).toBe(true);
    expect(tts.getStoredCredentialRef('minimax-native').credentialRef.credentialId).toBe(mm.credentialId);
  });

  it('T16: unbind removes only the Registry Binding and never deletes the Managed credential', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    expect(countRows(env, 'ai_credential_bindings')).toBe(1);
    const unbound = env.service.unbind({ capabilityId: 'tts:openai-gpt.content', consumerId: 'voice:openai-gpt' });
    expect(unbound.ok).toBe(true);
    expect(unbound.removed).toBe(1);
    expect(countRows(env, 'ai_credential_bindings')).toBe(0);
    expect(env.registry.getCredential(created.credentialId).status).toBe('active');
    expect(env.backend._map.has('Rokit|ai-cred:' + created.credentialId + ':v1')).toBe(true);
    const again = env.service.unbind({ capabilityId: 'tts:openai-gpt.content', consumerId: 'voice:openai-gpt' });
    expect(again.ok).toBe(true);
    expect(again.removed).toBe(0);
    const impact = env.service.impact(created.credentialId, 'delete');
    expect(impact.ok).toBe(true);
    expect(impact.count).toBe(0);
    expect(impact.consumers.length).toBe(0);
  });

  it('T17: rotate / revoke / delete obey lease rules (block new leases, wait, recover after drain)', async function () {
    env = createEnv();
    await env.service.initialize();
    // rotate waits for old-version lease before deleting old secret.
    const c1 = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(c1.ok).toBe(true);
    const lease1 = env.leaseManager.acquireLease({ credentialId: c1.credentialId, requestKind: 'test' });
    expect(lease1.ok).toBe(true);
    const rot = await env.service.rotate({ credentialId: c1.credentialId, newSecret: OPENAI_SECRET_2, opId: 'op_p22_rot_1' });
    expect(rot.ok).toBe(true);
    expect(rot.waiting).toBe(true);
    expect(rot.reasonCode).toBe('waiting_for_leases');
    expect(rot.operation.operationId).toBe('op_p22_rot_1');
    expect(env.registry.getCredential(c1.credentialId).credentialVersion).toBe(2);
    expect(env.backend._map.has('Rokit|ai-cred:' + c1.credentialId + ':v1')).toBe(true);
    expect(env.backend._map.has('Rokit|ai-cred:' + c1.credentialId + ':v2')).toBe(true);
    // Repeated waiting call preserves the original operation identity.
    const rotAgain = await env.service.rotate({ credentialId: c1.credentialId, newSecret: OPENAI_SECRET_2, opId: 'op_p22_rot_1' });
    expect(rotAgain.operation.operationId).toBe('op_p22_rot_1');
    const rel1 = env.leaseManager.releaseLease({ leaseId: lease1.leaseId });
    expect(rel1.ok).toBe(true);
    const rotRec = await env.coordinator.recoverOperation('op_p22_rot_1');
    expect(rotRec.ok).toBe(true);
    expect(env.backend._map.has('Rokit|ai-cred:' + c1.credentialId + ':v1')).toBe(false);
    expect(env.backend._map.has('Rokit|ai-cred:' + c1.credentialId + ':v2')).toBe(true);
    expect(env.registry.getOperation('op_p22_rot_1').phase).toBe('completed');

    // revoke blocks new leases immediately and waits for valid leases.
    const c2 = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET_2,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(c2.ok).toBe(true);
    const lease2 = env.leaseManager.acquireLease({ credentialId: c2.credentialId, requestKind: 'test' });
    expect(lease2.ok).toBe(true);
    const rev = await env.service.revoke({ credentialId: c2.credentialId, opId: 'op_p22_rev_1' });
    expect(rev.ok).toBe(true);
    expect(rev.waiting).toBe(true);
    expect(rev.reasonCode).toBe('waiting_for_leases');
    expect(rev.validLeases).toBe(1);
    expect(env.registry.getCredential(c2.credentialId).status).toBe('revoked');
    const newDuringRevoke = env.leaseManager.acquireLease({ credentialId: c2.credentialId, requestKind: 'test' });
    expect(newDuringRevoke.ok).toBe(false);
    expect(newDuringRevoke.reasonCode).toBe('credential_revoked');
    env.leaseManager.releaseLease({ leaseId: lease2.leaseId });
    const revRec = await env.coordinator.recoverOperation('op_p22_rev_1');
    expect(revRec.ok).toBe(true);
    expect(env.backend._map.has('Rokit|ai-cred:' + c2.credentialId + ':v1')).toBe(false);
    expect(env.registry.getOperation('op_p22_rev_1').phase).toBe('completed');

    // delete blocks new leases immediately and waits for valid leases.
    const c3 = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(c3.ok).toBe(true);
    const lease3 = env.leaseManager.acquireLease({ credentialId: c3.credentialId, requestKind: 'test' });
    expect(lease3.ok).toBe(true);
    const del = await env.service.delete({ credentialId: c3.credentialId, opId: 'op_p22_del_1', unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.waiting).toBe(true);
    expect(del.reasonCode).toBe('waiting_for_leases');
    expect(del.validLeases).toBe(1);
    expect(env.registry.getCredential(c3.credentialId).status).toBe('deleting');
    const newDuringDelete = env.leaseManager.acquireLease({ credentialId: c3.credentialId, requestKind: 'test' });
    expect(newDuringDelete.ok).toBe(false);
    expect(newDuringDelete.reasonCode).toBe('credential_deleting');
    expect(env.backend._map.has('Rokit|ai-cred:' + c3.credentialId + ':v1')).toBe(true);
    env.leaseManager.releaseLease({ leaseId: lease3.leaseId });
    const delRec = await env.coordinator.recoverOperation('op_p22_del_1');
    expect(delRec.ok).toBe(true);
    expect(env.registry.getCredential(c3.credentialId).status).toBe('deleted');
    expect(env.backend._map.has('Rokit|ai-cred:' + c3.credentialId + ':v1')).toBe(false);
  });

  it('T18: lifecycle operations on Managed credentials never auto-delete legacy slots', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI], ['llm-api-key', LEGACY_LLM]]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const created = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const rot = await env.service.rotate({ credentialId: created.credentialId, newSecret: OPENAI_SECRET_2 });
    expect(rot.ok).toBe(true);
    const rev = await env.service.revoke({ credentialId: created.credentialId });
    expect(rev.ok).toBe(true);
    const del = await env.service.delete({ credentialId: created.credentialId, unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.status).toBe('deleted');
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_OPENAI);
    expect(legacy.get('llm-api-key')).toBe(LEGACY_LLM);
    expect(legacy.size).toBe(2);
  });

  it('T19: explicit ref that is revoked/missing/malformed fails closed and never falls back to legacy slot', async function () {
    env = createEnv({ legacy: new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]) });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    expect((await made.tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() })).ok).toBe(true);
    await made.legacyCredStore.setApiKey('openai-gpt', LEGACY_VOICE_OPENAI);

    const created = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    expect(made.tts.setCredentialRef('openai-gpt', { credentialId: created.credentialId, issuer: 'openai' }).ok).toBe(true);
    const rev = await env.service.revoke({ credentialId: created.credentialId });
    expect(rev.ok).toBe(true);
    const statusRevoked = await made.tts.getProviderStatus('openai-gpt');
    expect(statusRevoked.ready).toBe(false);
    const genRevoked = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'no fallback' } });
    expect(genRevoked.ok).toBe(false);
    expect(String(genRevoked.providerCode || '')).toContain('credential_revoked');
    expect(capture.calls.length).toBe(0);

    // Missing explicit ref while legacy slot still exists.
    const raw = readTtsConfig(env);
    raw.providers['openai-gpt'].credentialRef = { credentialId: 'cred_p22_missing', issuer: 'openai' };
    fs.writeFileSync(path.join(env.tmpDir, 'voice-online-config.json'), JSON.stringify(raw, null, 2), 'utf8');
    const genMissing = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'missing' } });
    expect(genMissing.ok).toBe(false);
    expect(String(genMissing.providerCode || '')).toContain('credential_');
    expect(capture.calls.length).toBe(0);
    expect(await made.legacyCredStore.getApiKey('openai-gpt')).toBe(LEGACY_VOICE_OPENAI);

    // Malformed explicit ref.
    const rawBad = readTtsConfig(env);
    rawBad.providers['openai-gpt'].credentialRef = { credentialId: ' ', issuer: 'openai' };
    fs.writeFileSync(path.join(env.tmpDir, 'voice-online-config.json'), JSON.stringify(rawBad, null, 2), 'utf8');
    const badStatus = await made.tts.getProviderStatus('openai-gpt');
    expect(badStatus.ready).toBe(false);
    expect(badStatus.reason).toBe('invalid_credential_ref');
    const genBad = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'bad' } });
    expect(genBad.ok).toBe(false);
    expect(genBad.providerCode).toBe('invalid_credential_ref');
    expect(capture.calls.length).toBe(0);
  });

  it('T20: custom issuer identity is strictly matched and never inferred from display name or OpenAI compatibility', async function () {
    const customCap = capOf('llm:custom.chat');
    expect(customCap.issuer).toBe('custom');
    expect(customCap.providerId).toBe('custom');
    expect(customCap.apiProduct).toBe('custom-chat');
    expect(customCap.consumerId).toBe('llm:custom');
    expect(customCap.pilot).toBe(false);

    env = createEnv({ legacy: new Map([['llm-api-key', LEGACY_LLM]]) });
    await env.service.initialize();
    const customCreate = await createManaged(env, {
      capabilityId: 'llm:custom.chat', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(customCreate.ok).toBe(false);
    expect(customCreate.reasonCode).toBe('capability_not_pilot');
    const customAdopt = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:custom.chat',
      productScopeConfirm: true, scope: { region: 'global', accountType: 'payg' }
    });
    expect(customAdopt.ok).toBe(false);
    expect(customAdopt.reasonCode).toBe('capability_not_pilot');
    // A pilot OpenAI-compatible capability still rejects issuer/provider/consumer 'custom'.
    const openaiCap = capOf('llm:openai.chat');
    const fakeCustomIssuer = await createManaged(env, {
      capabilityId: 'llm:openai.chat', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' },
      extra: { issuer: 'custom', apiProduct: openaiCap.apiProduct, authScheme: openaiCap.authScheme, providerId: openaiCap.providerId, consumerId: openaiCap.consumerId }
    });
    expect(fakeCustomIssuer.ok).toBe(false);
    expect(fakeCustomIssuer.reasonCode).toBe('issuer_mismatch');
    const fakeCustomProvider = await createManaged(env, {
      capabilityId: 'llm:openai.chat', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' },
      extra: { issuer: openaiCap.issuer, apiProduct: openaiCap.apiProduct, authScheme: openaiCap.authScheme, providerId: 'custom', consumerId: openaiCap.consumerId }
    });
    expect(fakeCustomProvider.ok).toBe(false);
    expect(fakeCustomProvider.reasonCode).toBe('provider_capability_mismatch');
  });

  it('T21: cross-provider migration / binding / creation is rejected', async function () {
    const legacy = new Map([
      ['voice-cred:minimax-native:api-key', LEGACY_VOICE_MM],
      ['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI],
      ['llm-api-key', LEGACY_LLM]
    ]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    // Voice legacy source must match target provider.
    const voiceMismatch = await env.service.adoptLegacy({
      sourceKind: 'voice-legacy', sourceProviderId: 'minimax-native',
      targetCapabilityId: 'tts:openai-gpt.content', productScopeConfirm: true,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(voiceMismatch.ok).toBe(false);
    expect(voiceMismatch.reasonCode).toBe('legacy_source_provider_mismatch');
    // llm-api-key source must match current AI model provider issuer.
    env.legacyReader.getLlmProviderId = function () { return 'deepseek'; };
    const llmMismatch = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat',
      productScopeConfirm: true, scope: { region: 'global', accountType: 'payg' }
    });
    expect(llmMismatch.ok).toBe(false);
    expect(llmMismatch.reasonCode).toBe('legacy_source_provider_mismatch');
    // Cross-provider bind / create.
    const mmCred = await createManaged(env, {
      capabilityId: 'tts:minimax-native.content', secret: MM_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(mmCred.ok).toBe(true);
    const crossBind = env.service.bind({
      capabilityId: 'tts:openai-gpt.content',
      credentialId: mmCred.credentialId,
      issuer: 'minimax-global'
    });
    expect(crossBind.ok).toBe(false);
    expect(crossBind.reasonCode).toBe('issuer_mismatch');
    const crossCreate = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' },
      extra: { issuer: 'minimax-global' }
    });
    expect(crossCreate.ok).toBe(false);
    expect(crossCreate.reasonCode).toBe('issuer_mismatch');
    expect(legacy.get('llm-api-key')).toBe(LEGACY_LLM);
  });

  it('T22: IPC narrow channel / trusted sender / whitelist / stripSensitive protections prevent leaks', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = makeIpcMain();
    env.service.registerIpc(ipc, { isTrustedSender: function (e) { return !!(e && e.sender === 'trusted'); } });
    const ALL_CHANNELS = [
      'ai-capability:list', 'ai-credential:list', 'ai-credential:status', 'ai-credential:recover-operation',
      'ai-credential:adopt-legacy', 'ai-credential:auto-reuse-voice', 'ai-credential:bind', 'ai-credential:unbind',
      'ai-credential:secret-input', 'ai-credential:update-scope', 'ai-credential:update-auth-scheme',
      'ai-credential:impact', 'ai-credential:revoke', 'ai-credential:delete'
    ];
    expect(ipc.handlers.size).toBe(14);
    for (const ch of ALL_CHANNELS) {
      expect(ipc.handlers.has(ch), ch).toBe(true);
      const denied = await ipc.invoke(ch, { sender: 'evil' }, {});
      expect(denied.ok, ch).toBe(false);
      expect(denied.reasonCode, ch).toBe('unauthorized_sender');
    }
    const trusted = { sender: 'trusted' };
    // Lock state / role cannot be injected from Renderer.
    for (const bad of [{ operationLock: 'revoke' }, { lockHeld: true }, { legacyLockToken: 'x' }]) {
      const res = await ipc.invoke('ai-credential:secret-input', trusted, Object.assign({
        action: 'create', capabilityId: 'tts:openai-gpt.content', newSecret: OPENAI_SECRET
      }, bad));
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('unexpected_field');
    }
    const forbidden = await ipc.invoke('ai-credential:adopt-legacy', trusted, {
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat', productScopeConfirm: true,
      scope: { nested: [{ apiKey: 'x' }] }
    });
    expect(forbidden.ok).toBe(false);
    expect(forbidden.reasonCode).toBe('plaintext_secret_not_allowed');
    const badNestedScope = await ipc.invoke('ai-credential:secret-input', trusted, {
      action: 'create', capabilityId: 'tts:openai-gpt.content', newSecret: OPENAI_SECRET,
      scope: { nested: [{ apiKey: 'x' }] }
    });
    expect(badNestedScope.ok).toBe(false);

    const created = await ipc.invoke('ai-credential:secret-input', trusted, {
      action: 'create',
      capabilityId: 'tts:openai-gpt.content',
      newSecret: OPENAI_SECRET,
      issuer: 'openai',
      apiProduct: 'openai-realtime-content-tts',
      authScheme: 'bearer',
      providerId: 'openai-gpt',
      consumerId: 'voice:openai-gpt',
      productScopeConfirm: ['openai-realtime-content-tts'],
      scope: { region: 'global', accountType: 'payg' },
      label: 'ipc-p22'
    });
    expect(created.ok).toBe(true);
    const createdText = JSON.stringify(created);
    expect(createdText).not.toContain(OPENAI_SECRET);
    expect(createdText).not.toContain('newSecret');
    expect(createdText).not.toContain('secretValue');
    expect(createdText).not.toContain('Authorization');
    expect(createdText).not.toMatch(/Bearer\s+[A-Za-z0-9._~+/=-]+/);
    const list = await ipc.invoke('ai-credential:list', trusted, {});
    expect(JSON.stringify(list)).not.toContain(OPENAI_SECRET);

    // stripSensitive handles nested objects, arrays and Error objects.
    const err = new Error('upstream failed Authorization: Bearer ' + OPENAI_SECRET);
    err.detail = { apiKey: LEGACY_LLM, nested: [{ Authorization: 'Bearer ' + OPENAI_SECRET, safe: 'visible' }] };
    const out = stripSensitive({
      ok: false,
      secretValue: OPENAI_SECRET,
      activeSecretVersion: 4,
      error: err,
      arr: [{ newSecret: OPENAI_SECRET, token: 'tok-visible-not' }],
      url: 'https://example.test/v1?api_key=' + OPENAI_SECRET + '&x=1',
      authorization: 'Bearer ' + OPENAI_SECRET,
      safe: 'visible'
    });
    const outText = JSON.stringify(out);
    expect(outText).not.toContain(OPENAI_SECRET);
    expect(outText).not.toContain(LEGACY_LLM);
    expect(outText).not.toContain('tok-visible-not');
    expect(outText).not.toContain('Bearer ' + OPENAI_SECRET);
    expect(outText).toContain('visible');
    expect(out.activeSecretVersion).toBe(4);
  });

  it('T23: legacy audit log and error results never contain plaintext keys or auth headers', async function () {
    env = createEnv({ legacy: new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI], ['llm-api-key', LEGACY_LLM]]) });
    await env.service.initialize();
    const okAdopt = await adoptVoice(env, { capabilityId: 'tts:openai-gpt.content' });
    expect(okAdopt.ok).toBe(true);
    // Trigger a legacy resolve audit event too.
    const resolved = await env.service.resolveForUse({
      capabilityId: 'tts:aliyun-minimax.content',
      legacy: true,
      legacyReader: { readVoiceKey: async function () { return 'legacy-minimax-secret-p22'; } }
    });
    if (resolved.ok && typeof resolved.release === 'function') await resolved.release();
    const failed = await env.service.adoptLegacy({
      sourceKind: 'voice-legacy', sourceProviderId: 'minimax-native',
      targetCapabilityId: 'tts:aliyun-qwen.content', productScopeConfirm: true,
      scope: { region: 'cn-beijing', workspaceId: 'ws_p22', accountType: 'payg' }
    });
    expect(failed.ok).toBe(false);
    const audit = env.service.legacyAuditLog;
    expect(audit.length).toBeGreaterThan(0);
    const auditText = JSON.stringify(audit);
    expect(auditText).not.toContain(LEGACY_VOICE_OPENAI);
    expect(auditText).not.toContain(LEGACY_LLM);
    expect(auditText).not.toContain('legacy-minimax-secret-p22');
    expect(auditText).not.toMatch(/Bearer [A-Za-z0-9._~+/=-]+/);
    expect(auditText).not.toContain('secretRef');
    const failText = JSON.stringify(failed);
    expect(failText).not.toContain(LEGACY_VOICE_OPENAI);
    expect(failText).not.toMatch(/Authorization|Bearer/i);
  });

  it('T24: abort / lock timeout / lease timeout failures remain recoverable and release their locks', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]);
    env = createEnv({ legacy: legacy, legacyLockTimeoutMs: 15, leaseTtlMs: 1000 });
    await env.service.initialize();

    const ac = new AbortController();
    ac.abort();
    const aborted = await env.service.adoptLegacy(Object.assign(baseFields('tts:openai-gpt.content'), {
      sourceKind: 'voice-legacy', sourceProviderId: 'openai-gpt',
      targetCapabilityId: 'tts:openai-gpt.content', productScopeConfirm: true,
      scope: { region: 'global', accountType: 'payg' }, signal: ac.signal
    }));
    expect(aborted.ok).toBe(false);
    expect(aborted.reasonCode).toBe('legacy_lock_aborted');
    expect(countRows(env, 'ai_credentials')).toBe(0);

    const held = await env.service.acquireLegacyLock('voice:openai-gpt', { timeoutMs: 100 });
    expect(held.ok).toBe(true);
    const timedOut = await adoptVoice(env, { capabilityId: 'tts:openai-gpt.content' });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.reasonCode).toBe('legacy_lock_timeout');
    expect(countRows(env, 'ai_credentials')).toBe(0);
    await held.release();

    const okAdopt = await adoptVoice(env, { capabilityId: 'tts:openai-gpt.content' });
    expect(okAdopt.ok).toBe(true);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);

    // Failed create due to OS store failure can be retried after recovery.
    env.backend._state.persistFalse = true;
    const failedCreate = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(failedCreate.ok).toBe(false);
    env.backend._state.persistFalse = false;
    const retried = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(retried.ok).toBe(true);

    // Lease timeout drains automatically once clock advances past TTL.
    const lease = env.leaseManager.acquireLease({ credentialId: retried.credentialId, requestKind: 'test' });
    expect(lease.ok).toBe(true);
    const del = await env.service.delete({ credentialId: retried.credentialId, opId: 'op_p22_timeout_del', unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.waiting).toBe(true);
    env.clock.advance(1000);
    expect(env.leaseManager.listValidLeases(retried.credentialId, env.clock.iso()).length).toBe(0);
    const recovered = await env.coordinator.recoverOperation('op_p22_timeout_del');
    expect(recovered.ok).toBe(true);
    expect(env.registry.getCredential(retried.credentialId).status).toBe('deleted');
  });

  it('T25: repeated operations keep their original operation identity and never mask it with a new op', async function () {
    env = createEnv({ leaseTtlMs: 1000 });
    await env.service.initialize();
    const created = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      opId: 'op_p22_identity_create', scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const createdAgain = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      opId: 'op_p22_identity_create', scope: { region: 'global', accountType: 'payg' }
    });
    expect(createdAgain.ok).toBe(true);
    expect(createdAgain.operation.operationId).toBe('op_p22_identity_create');
    expect(createdAgain.alreadyProcessed).toBe(true);

    const lease = env.leaseManager.acquireLease({ credentialId: created.credentialId, requestKind: 'test' });
    expect(lease.ok).toBe(true);
    const del1 = await env.service.delete({ credentialId: created.credentialId, opId: 'op_p22_identity_delete', unbindAllConfirmed: true });
    expect(del1.ok).toBe(true);
    expect(del1.waiting).toBe(true);
    expect(del1.operation.operationId).toBe('op_p22_identity_delete');
    const del2 = await env.service.delete({ credentialId: created.credentialId, opId: 'op_p22_identity_delete', unbindAllConfirmed: true });
    expect(del2.ok).toBe(true);
    expect(del2.waiting).toBe(true);
    expect(del2.operation.operationId).toBe('op_p22_identity_delete');
    expect(countRows(env, 'ai_credential_operations', "kind = 'delete'")).toBe(1);
    env.leaseManager.releaseLease({ leaseId: lease.leaseId });
    const rec = await env.coordinator.recoverOperation('op_p22_identity_delete');
    expect(rec.ok).toBe(true);
    expect(env.registry.getOperation('op_p22_identity_delete').phase).toBe('completed');
    expect(countRows(env, 'ai_credential_operations', "kind = 'delete'")).toBe(1);
  });

  it('T26: deleting a Managed credential requires explicit confirmation and old legacy slot deletion stays independent', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_OPENAI]]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const created = await createManaged(env, {
      capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const noConfirm = await env.service.delete({ credentialId: created.credentialId });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('unbind_confirmation_required');
    expect(env.registry.getCredential(created.credentialId).status).toBe('active');
    const del = await env.service.delete({ credentialId: created.credentialId, unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.status).toBe('deleted');
    expect(env.registry.getBinding('voice:openai-gpt', 'tts:openai-gpt.content')).toBeNull();
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_OPENAI);

    const govStart = HTML.indexOf('function _veVoiceGovernanceBlock');
    const govEnd = HTML.indexOf('window.voiceOnlineQwenSaveConfig = function', govStart);
    expect(govStart).toBeGreaterThan(-1);
    expect(govEnd).toBeGreaterThan(govStart);
    const gov = HTML.slice(govStart, govEnd);
    expect(gov).not.toContain('clearProviderKey');
    expect(gov).not.toContain('deleteLegacy');
    expect(gov).not.toContain('legacySlotDelete');
    expect(gov).not.toContain('voice-cred:');
    expect(gov).toContain('旧槽位删除需独立明确确认');
  });

  it('T27: UI governance blocks exist on qwen/minimax/generic cards with safe input, no leakage, and explicit controls', function () {
    const calls = (HTML.match(/_veVoiceGovernanceBlock\(e\)/g) || []).length;
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(HTML).toContain('_veVoiceReuseBlock(e)');
    const govStart = HTML.indexOf('function _veVoiceGovernanceBlock');
    const govEnd = HTML.indexOf('window.voiceOnlineQwenSaveConfig = function', govStart);
    const gov = HTML.slice(govStart, govEnd);
    expect(gov).toContain('veGovLegacySource_');
    expect(gov).toContain('veGovLegacyConfirm_');
    expect(gov).toContain('veGovNewSecret_');
    expect(gov).toContain('type="password" autocomplete="new-password" spellcheck="false"');
    expect(gov).toContain('voiceOnlineAdoptLegacySource');
    expect(gov).toContain('voiceOnlineCreateManaged');
    expect(gov).toContain('voiceOnlineRetryManagedBinding');
    expect(gov).toContain('voiceOnlineGovernanceAction');
    expect(gov).toContain('value="voice-legacy"');
    expect(gov).toContain('value="llm-api-key"');
    expect(gov).toContain('Legacy Compatibility');
    expect(gov).toContain('解绑仅移除 Registry Binding');
    expect(gov).toContain('旧槽位删除需独立明确确认');
    expect(gov).toContain('Provider');
    expect(gov).toContain('Capability');
    expect(gov).toContain('Issuer');
    expect(gov).toContain('需要确认');
    expect(gov).toContain('可用性');
    expect(gov).toContain('迁移状态');
    expect(gov).not.toContain('innerHTML');
    expect(gov).not.toContain('localStorage');
    expect(gov).not.toContain('sessionStorage');
    expect(gov).not.toContain('Bearer');
    expect(gov).not.toContain('Authorization');
    expect(gov).not.toContain('secretRef');
    expect(gov).not.toContain('secretValue');
    expect(HTML).not.toContain('openai-gpt');
    expect(HTML).not.toContain('gpt-realtime');
    expect(HTML).not.toContain('secretRef');
    // Secret input is cleared before invoking the dedicated secure-input IPC.
    const createStart = HTML.indexOf('window.voiceOnlineCreateManaged = function');
    const createEnd = HTML.indexOf('window.voiceOnlineRetryManagedBinding = function', createStart);
    const createSlice = HTML.slice(createStart, createEnd);
    const clearIdx = createSlice.indexOf("secretEl.value = ''");
    const callIdx = createSlice.lastIndexOf('aiCredentialSecretInput(');
    expect(clearIdx).toBeGreaterThan(-1);
    expect(callIdx).toBeGreaterThan(clearIdx);
  });

  it('T28: 13 IPC channels and preload stay narrow; aliyun-minimax remains the only Legacy Compatibility', function () {
    const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
    const pairs = [
      ['aiCapabilityList', 'ai-capability:list'],
      ['aiCredentialList', 'ai-credential:list'],
      ['aiCredentialStatus', 'ai-credential:status'],
      ['aiCredentialRecoverOperation', 'ai-credential:recover-operation'],
      ['aiCredentialAdoptLegacy', 'ai-credential:adopt-legacy'],
      ['aiCredentialBind', 'ai-credential:bind'],
      ['aiCredentialUnbind', 'ai-credential:unbind'],
      ['aiCredentialSecretInput', 'ai-credential:secret-input'],
      ['aiCredentialUpdateScope', 'ai-credential:update-scope'],
      ['aiCredentialUpdateAuthScheme', 'ai-credential:update-auth-scheme'],
      ['aiCredentialImpact', 'ai-credential:impact'],
      ['aiCredentialRevoke', 'ai-credential:revoke'],
      ['aiCredentialDelete', 'ai-credential:delete']
    ];
    for (const p of pairs) {
      const idx = preload.indexOf(p[0] + ':');
      expect(idx, p[0]).toBeGreaterThan(-1);
      const slice = preload.slice(idx, idx + 180);
      expect(slice, p[0]).toContain(p[1]);
      expect(slice, p[0]).toContain('ipcRenderer.invoke');
    }
    expect(preload).not.toContain('ai-credential:get-secret');
    expect(preload).not.toContain('ai-credential:read-key');
    expect(Object.keys(LEGACY_COMPAT_CAPABILITIES)).toEqual(['tts:aliyun-minimax.content']);
    const aliyun = capOf('tts:aliyun-minimax.content');
    expect(aliyun.pilot).toBe(false);
    expect(aliyun.issuer).toBe('aliyun-bailian');
    const pilots = catalog.listCapabilities({ surface: 'voice-online' }).filter(function (c) { return c.pilot === true; });
    expect(pilots.length).toBe(14);
    for (const cap of pilots) {
      expect(cap.capabilityId).not.toBe('tts:aliyun-minimax.content');
    }
    // Legacy provider card only shows Legacy Compatibility note (no managed controls).
    expect(HTML).toContain('凭据来源：Legacy Compatibility（旧版兼容槽位）');
    expect(HTML).toContain('不创建 Managed 凭据');
  });
});
