'use strict';

// Cross-provider AuthScheme negative validation (repaired behavior).
// Uses isolated SQLite, in-memory secret backend, virtual secrets and mocked fetch.
// Never touches real credentials, keytar or provider APIs.

const catalog = require('../electron/ai/capability-catalog');
const { evaluatePolicy, SUPPORTED_AUTH_SCHEMES } = require('../electron/ai/policy');
const { applyAuth, SUPPORTED_ADAPTERS } = require('../electron/ai/auth-adapter');
const { computeScopeFingerprint, normalizeScope } = require('../electron/ai/registry');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const llm = require('../electron/llm');
const secretsModule = require('../electron/secrets');

const VIRTUAL_SECRET = 'sk-test-authscheme-negative-only-0123456789abcdef';
const SUPPORTED_WIRE_SCHEMES = ['bearer', 'x-goog-api-key', 'x-api-key'];

function scopeFor(cap, overrides) {
  const req = cap.requirements || {};
  const allowedAccounts = req.allowedAccountTypes || ['payg', 'unknown'];
  const accountType = allowedAccounts.indexOf('payg') >= 0 ? 'payg' : (allowedAccounts[0] || 'unknown');
  const scope = {
    region: (req.regions && req.regions[0]) || 'global',
    workspaceId: req.workspaceRequired ? 'ws-test' : null,
    accountType: accountType,
    productScope: [cap.apiProduct],
    apiProducts: [cap.apiProduct]
  };
  if (req.resourceIdRequired && Array.isArray(req.resourceIds) && req.resourceIds.length) {
    scope.resourceId = req.resourceIds[0];
  }
  return normalizeScope(Object.assign(scope, overrides || {}));
}

function contextFor(cap, scope) {
  const req = cap.requirements || {};
  const ctx = { region: scope.region };
  if (scope.workspaceId) ctx.workspaceId = scope.workspaceId;
  if (scope.resourceId) ctx.resourceId = scope.resourceId;
  if (Array.isArray(req.endpointHosts) && req.endpointHosts.length) ctx.endpointHost = req.endpointHosts[0];
  return ctx;
}

function credentialForCap(cap, overrides) {
  const o = overrides || {};
  const scope = normalizeScope(o.scope || scopeFor(cap));
  const cred = {
    credentialId: o.credentialId || ('cred_' + cap.capabilityId.replace(/[^a-z0-9]/gi, '_')),
    issuer: cap.issuer,
    status: 'active',
    credentialVersion: 1,
    activeSecretVersion: 1,
    scope: scope,
    scopeRevision: 0
  };
  cred.authScheme = Object.prototype.hasOwnProperty.call(o, 'authScheme') ? o.authScheme : cap.authScheme;
  cred.scopeFingerprint = computeScopeFingerprint(cap.issuer, scope, cred.authScheme);
  return cred;
}

function policyForCap(cap, credOverrides, options) {
  const o = options || {};
  const cred = credentialForCap(cap, credOverrides);
  return evaluatePolicy({
    capability: cap,
    credential: cred,
    credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
    providerAuthScheme: o.providerAuthScheme,
    context: o.context || contextFor(cap, cred.scope),
    otherBindings: []
  });
}

function policyFor(capabilityId, authScheme, options) {
  const cap = catalog.getCapability(capabilityId);
  if (!cap) throw new Error('missing capability ' + capabilityId);
  const overrides = { authScheme: authScheme };
  if (options && options.scope) overrides.scope = options.scope;
  return policyForCap(cap, overrides, options);
}

describe('AuthScheme validation · catalog and adapter mapping', function () {
  it('declares a supported, consistent scheme for all 51 capabilities and preserves 19 pilots', function () {
    const caps = catalog.listCapabilities();
    expect(caps.length).toBe(51);
    expect(caps.filter(function (c) { return c.pilot === true; }).length).toBe(19);
    expect(catalog.assertCatalogIntegrity()).toEqual({ ok: true, issues: [] });
    expect(SUPPORTED_AUTH_SCHEMES).toEqual(SUPPORTED_WIRE_SCHEMES);
    for (const cap of caps) {
      expect(SUPPORTED_WIRE_SCHEMES, cap.capabilityId).toContain(cap.authAdapter);
      expect(cap.authScheme, cap.capabilityId).toBe(cap.authAdapter);
      expect(cap.providerAuthScheme, cap.capabilityId).toBe(cap.authScheme);
      expect(SUPPORTED_ADAPTERS, cap.capabilityId).toContain(cap.authAdapter);
    }
  });

  it('maps each supported adapter to its exact wire header and never emits query auth', function () {
    const bearer = applyAuth({ adapterType: 'bearer', secret: VIRTUAL_SECRET });
    expect(bearer.headers.Authorization).toBe('Bearer ' + VIRTUAL_SECRET);
    expect(bearer.query).toEqual({});

    const google = applyAuth({ adapterType: 'x-goog-api-key', secret: VIRTUAL_SECRET });
    expect(google.headers['x-goog-api-key']).toBe(VIRTUAL_SECRET);
    expect(google.headers.Authorization).toBeUndefined();
    expect(google.query).toEqual({});

    const apiKey = applyAuth({ adapterType: 'x-api-key', secret: VIRTUAL_SECRET });
    expect(apiKey.headers['X-Api-Key']).toBe(VIRTUAL_SECRET);
    expect(apiKey.headers.Authorization).toBeUndefined();
    expect(apiKey.query).toEqual({});
  });

  it('rejects HMAC256, multi-secret bundles and invalid adapter types at the adapter', function () {
    expect(() => applyAuth({ adapterType: 'hmac256', secret: VIRTUAL_SECRET })).toThrow(/unsupported_auth_adapter/);
    expect(() => applyAuth({ adapterType: 'multi-secret', secret: VIRTUAL_SECRET })).toThrow(/unsupported_auth_adapter/);
    expect(() => applyAuth({ adapterType: 'bearer', secret: { keyId: 'k1', secret: VIRTUAL_SECRET } })).toThrow(/secret_unavailable/);
    expect(() => applyAuth({ adapterType: '', secret: VIRTUAL_SECRET })).toThrow(/unsupported_auth_adapter/);
    expect(() => applyAuth({ adapterType: 'not-a-real-scheme', secret: VIRTUAL_SECRET })).toThrow(/unsupported_auth_adapter/);
  });
});

describe('AuthScheme validation · Policy four-way consistency', function () {
  it('fails closed when credential authScheme is missing, undefined or blank', function () {
    for (const scheme of [null, undefined, '', '   ']) {
      const res = policyFor('llm:openai.chat', scheme);
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('auth_scheme_missing');
      expect(res.scopeDetail && res.scopeDetail.field).toBe('auth_scheme');
    }
  });

  it('rejects a non-string credential authScheme as unsupported', function () {
    for (const scheme of [123, true, { type: 'bearer' }]) {
      const res = policyFor('llm:openai.chat', scheme);
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('auth_scheme_unsupported');
    }
  });

  it('rejects HMAC256 credential authScheme as unsupported', function () {
    const res = policyFor('llm:openai.chat', 'hmac256');
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_unsupported');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('auth_scheme');
  });

  it('rejects multi-secret credential authScheme as unsupported', function () {
    const res = policyFor('tts:minimax-native.content', 'multi-secret');
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_unsupported');
  });

  it('rejects a Bearer capability combined with an x-api-key credential', function () {
    const res = policyFor('llm:openai.chat', 'x-api-key');
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_mismatch');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('credential_auth_scheme');
  });

  it('rejects an x-goog-api-key capability combined with a Bearer credential', function () {
    const res = policyFor('tts:google-gemini.content', 'bearer');
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_mismatch');
  });

  it('rejects an x-api-key capability combined with a Bearer credential', function () {
    const res = policyFor('tts:volc-doubao.content', 'bearer');
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_mismatch');
  });

  it('rejects a Bearer capability combined with an x-goog-api-key credential', function () {
    const res = policyFor('llm:gemini.chat', 'x-goog-api-key');
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_mismatch');
  });

  it('rejects a capability with missing authScheme', function () {
    const base = catalog.getCapability('llm:openai.chat');
    const cap = Object.assign({}, base, { authScheme: null, providerAuthScheme: null });
    const res = policyForCap(cap, { authScheme: 'bearer' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_missing');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('capability_auth_scheme');
  });

  it('rejects a capability with an unsupported authScheme', function () {
    const base = catalog.getCapability('llm:openai.chat');
    const cap = Object.assign({}, base, { authScheme: 'hmac256', providerAuthScheme: 'hmac256' });
    const res = policyForCap(cap, { authScheme: 'bearer' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_unsupported');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('capability_auth_scheme');
  });

  it('rejects a capability whose authAdapter disagrees with its authScheme', function () {
    const base = catalog.getCapability('llm:openai.chat');
    const cap = Object.assign({}, base, { authScheme: 'x-api-key', authAdapter: 'bearer', providerAuthScheme: 'x-api-key' });
    const res = policyForCap(cap, { authScheme: 'x-api-key' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_mismatch');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('capability_auth_adapter');
  });

  it('rejects a capability whose authAdapter is unsupported', function () {
    const base = catalog.getCapability('llm:openai.chat');
    const cap = Object.assign({}, base, { authAdapter: 'hmac256', providerAuthScheme: 'bearer' });
    const res = policyForCap(cap, { authScheme: 'bearer' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_unsupported');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('capability_auth_adapter');
  });

  it('rejects a provider final auth scheme that differs from capability authScheme', function () {
    const res = policyFor('tts:google-gemini.content', 'x-goog-api-key', { providerAuthScheme: 'bearer' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_mismatch');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('provider_auth_scheme');
  });

  it('rejects HMAC256 as the provider final auth scheme', function () {
    const res = policyFor('llm:openai.chat', 'bearer', { providerAuthScheme: 'hmac256' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_unsupported');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('provider_auth_scheme');
  });

  it('rejects multi-secret as the provider final auth scheme', function () {
    const res = policyFor('tts:minimax-native.content', 'bearer', { providerAuthScheme: 'multi-secret' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('auth_scheme_unsupported');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('provider_auth_scheme');
  });

  it('rejects mismatched credential authScheme for every implemented capability family', function () {
    const implemented = catalog.listCapabilities().filter(function (c) { return c.implementationStatus === 'implemented'; });
    expect(implemented.length).toBeGreaterThanOrEqual(16);
    for (const cap of implemented) {
      const wrong = cap.authScheme === 'bearer' ? 'x-api-key' : 'bearer';
      const res = policyForCap(cap, { authScheme: wrong });
      expect(res.ok, cap.capabilityId).toBe(false);
      // Pilot and resolver-supported entries reach AuthScheme evaluation and
      // must fail on the four-way mismatch itself; entries outside both scopes
      // are still stopped by the trusted-catalog capability gate first.
      expect(res.reasonCode, cap.capabilityId).toBe(catalog.isResolverSupported(cap) ? 'auth_scheme_mismatch' : 'capability_not_pilot');
    }
  });

  it('accepts matching four-way schemes for bearer, x-goog-api-key and x-api-key capabilities', function () {
    for (const id of ['llm:openai.chat', 'tts:google-gemini.content', 'tts:volc-doubao.content']) {
      const cap = catalog.getCapability(id);
      const res = policyForCap(cap, { authScheme: cap.authScheme });
      expect(res.ok, id).toBe(true);
      expect(res.reasonCode, id).toBe('ok');
    }
  });
});

describe('AuthScheme validation · registry persistence and migration', function () {
  it('persists authScheme, includes it in the fingerprint, and keeps legacy null fingerprints compatible', function () {
    const env = createEnv();
    try {
      const scope = { region: 'global', accountType: 'payg', productScope: ['openai-chat-completions'], apiProducts: ['openai-chat-completions'] };
      expect(computeScopeFingerprint('openai', scope)).toBe(computeScopeFingerprint('openai', scope, null));
      expect(computeScopeFingerprint('openai', scope, 'bearer')).not.toBe(computeScopeFingerprint('openai', scope, 'x-api-key'));
      const cred = env.registry.insertCredential({
        credentialId: 'cred_scheme_persist', issuer: 'openai', label: 'persist', status: 'active',
        credentialVersion: 1, activeSecretVersion: 1, scope: scope, authScheme: '  bearer  '
      });
      expect(cred.authScheme).toBe('bearer');
      const row = env.registry.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [cred.credentialId]);
      expect(row.auth_scheme).toBe('bearer');
      expect(cred.scopeFingerprint).toBe(computeScopeFingerprint('openai', scope, 'bearer'));

      const legacy = env.registry.insertCredential({
        credentialId: 'cred_scheme_legacy', issuer: 'openai', label: 'legacy', status: 'active',
        credentialVersion: 1, activeSecretVersion: 1, scope: scope
      });
      expect(legacy.authScheme).toBeNull();
      const legacyRow = env.registry.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [legacy.credentialId]);
      expect(legacyRow.auth_scheme).toBeNull();
      expect(legacy.scopeFingerprint).toBe(computeScopeFingerprint('openai', scope));
    } finally {
      env.cleanup();
    }
  });

  it('keeps historical no-authScheme credentials unresolved until explicit updateAuthScheme and invalidates old verification', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const cap = catalog.getCapability('llm:openai.chat');
      const scope = scopeFor(cap);
      const legacy = insertActiveCredential(env, { issuer: 'openai', scope: scope });
      expect(legacy.authScheme).toBeNull();
      const ref = { credentialId: legacy.credentialId, issuer: 'openai' };
      const ctx = contextFor(cap, scope);
      expect(env.service.preview({ capabilityId: cap.capabilityId, credentialRef: ref, context: ctx }).reasonCode)
        .toBe('auth_scheme_missing');

      const v = env.service.recordVerification({
        credentialId: legacy.credentialId, capabilityId: cap.capabilityId, result: 'passed', model: cap.models[0]
      });
      expect(v.ok).toBe(true);
      env.registry.bindConsumer({
        consumerId: cap.consumerId, capabilityId: cap.capabilityId, providerId: cap.providerId,
        credentialId: legacy.credentialId, issuer: cap.issuer, boundScope: scope
      });

      const updated = env.service.updateAuthScheme({ credentialId: legacy.credentialId, authScheme: 'bearer' });
      expect(updated.ok).toBe(true);
      expect(updated.authScheme).toBe('bearer');
      expect(updated.scopeRevision).toBe(1);
      expect(updated.invalidatedVerificationCount).toBe(1);
      const stored = env.registry.getCredential(legacy.credentialId);
      expect(stored.authScheme).toBe('bearer');
      expect(stored.scopeFingerprint).toBe(computeScopeFingerprint('openai', scope, 'bearer'));
      const oldVer = env.registry.getVerification(v.verification.verificationId);
      expect(oldVer.invalidatedAt).toBeTruthy();
      expect(oldVer.invalidatedReason).toBe('auth_scheme_changed');
      expect(env.service.preview({ capabilityId: cap.capabilityId, credentialRef: ref, context: ctx }).ok).toBe(true);
    } finally {
      env.cleanup();
    }
  });

  it('rejects updateAuthScheme when authScheme is missing', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const created = await env.service.secretInput({
        action: 'create', capabilityId: 'llm:openai.chat', newSecret: VIRTUAL_SECRET,
        scope: { region: 'global', accountType: 'payg' }
      });
      expect(created.ok).toBe(true);
      const before = env.registry.getCredential(created.credentialId);
      for (const scheme of [undefined, null, '   ']) {
        const res = env.service.updateAuthScheme({ credentialId: created.credentialId, authScheme: scheme });
        expect(res.ok).toBe(false);
        expect(res.reasonCode).toBe('auth_scheme_missing');
      }
      const after = env.registry.getCredential(created.credentialId);
      expect(after.authScheme).toBe(before.authScheme);
      expect(after.scopeRevision).toBe(before.scopeRevision);
    } finally {
      env.cleanup();
    }
  });

  it('rejects updateAuthScheme when authScheme is HMAC256 or multi-secret', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const created = await env.service.secretInput({
        action: 'create', capabilityId: 'llm:openai.chat', newSecret: VIRTUAL_SECRET,
        scope: { region: 'global', accountType: 'payg' }
      });
      expect(created.ok).toBe(true);
      for (const scheme of ['hmac256', 'multi-secret', 'invalid-scheme']) {
        const res = env.service.updateAuthScheme({ credentialId: created.credentialId, authScheme: scheme });
        expect(res.ok).toBe(false);
        expect(res.reasonCode).toBe('auth_scheme_unsupported');
      }
      expect(env.registry.getCredential(created.credentialId).authScheme).toBe('bearer');
    } finally {
      env.cleanup();
    }
  });

  it('rejects updateAuthScheme that conflicts with existing bindings and leaves state unchanged', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const created = await env.service.secretInput({
        action: 'create', capabilityId: 'llm:openai.chat', newSecret: VIRTUAL_SECRET,
        scope: { region: 'global', accountType: 'payg' }
      });
      expect(created.ok).toBe(true);
      const before = env.registry.getCredential(created.credentialId);
      const res = env.service.updateAuthScheme({ credentialId: created.credentialId, authScheme: 'x-api-key' });
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('auth_scheme_mismatch');
      const after = env.registry.getCredential(created.credentialId);
      expect(after.authScheme).toBe('bearer');
      expect(after.scopeRevision).toBe(before.scopeRevision);
      expect(after.scopeFingerprint).toBe(before.scopeFingerprint);
    } finally {
      env.cleanup();
    }
  });

  it('adoptLegacy deterministically stores the target capability authScheme', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      env.legacyReader.map.set('llm-api-key', VIRTUAL_SECRET);
      const adopted = await env.service.adoptLegacy({
        sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat',
        productScopeConfirm: ['openai-chat-completions'], scope: { accountType: 'payg' }
      });
      expect(adopted.ok).toBe(true);
      const stored = env.registry.getCredential(adopted.credentialId);
      expect(stored.authScheme).toBe('bearer');
      const row = env.registry.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [adopted.credentialId]);
      expect(row.auth_scheme).toBe('bearer');
      expect(stored.scopeFingerprint).toBe(computeScopeFingerprint('openai', normalizeScope(stored.scope), 'bearer'));
    } finally {
      env.cleanup();
    }
  });
});

describe('AuthScheme validation · Resolver and Policy integration fail closed', function () {
  const FAMILY_IDS = [
    'llm:openai.chat', 'tts:openai-gpt.content', 'llm:gemini.chat', 'tts:google-gemini.content',
    'llm:deepseek.chat', 'tts:deepseek.content', 'tts:volc-doubao.content', 'llm:siliconflow.chat',
    'tts:minimax-native.content', 'tts:aliyun-qwen.content'
  ];

  it('preview rejects credentials without authScheme across provider families without reading secrets or leasing', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      let reads = 0;
      const origRead = env.secretStore.readSecret;
      env.secretStore.readSecret = async function () { reads++; return origRead.apply(this, arguments); };
      for (const id of FAMILY_IDS) {
        const cap = catalog.getCapability(id);
        const scope = scopeFor(cap);
        const cred = insertActiveCredential(env, { issuer: cap.issuer, scope: scope });
        const res = env.service.preview({
          capabilityId: id, credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
          context: contextFor(cap, scope)
        });
        expect(res.ok, id).toBe(false);
        expect(res.reasonCode, id).toBe('auth_scheme_missing');
        expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length, id).toBe(0);
      }
      expect(reads).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('preview rejects mismatched credential authScheme across provider families without reading secrets or leasing', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      let reads = 0;
      const origRead = env.secretStore.readSecret;
      env.secretStore.readSecret = async function () { reads++; return origRead.apply(this, arguments); };
      for (const id of FAMILY_IDS) {
        const cap = catalog.getCapability(id);
        const wrong = cap.authScheme === 'bearer' ? 'x-api-key' : 'bearer';
        const scope = scopeFor(cap);
        const cred = insertActiveCredential(env, { issuer: cap.issuer, scope: scope, authScheme: wrong });
        const res = env.service.preview({
          capabilityId: id, credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
          context: contextFor(cap, scope)
        });
        expect(res.ok, id).toBe(false);
        expect(res.reasonCode, id).toBe('auth_scheme_mismatch');
        expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length, id).toBe(0);
      }
      expect(reads).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('preview rejects HMAC256 and multi-secret credential schemes as unsupported', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const cap = catalog.getCapability('llm:openai.chat');
      const scope = scopeFor(cap);
      for (const scheme of ['hmac256', 'multi-secret']) {
        const cred = insertActiveCredential(env, { issuer: cap.issuer, scope: scope, authScheme: scheme });
        const res = env.service.preview({
          capabilityId: cap.capabilityId, credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
          context: contextFor(cap, scope)
        });
        expect(res.ok).toBe(false);
        expect(res.reasonCode).toBe('auth_scheme_unsupported');
      }
    } finally {
      env.cleanup();
    }
  });

  it('resolveForUse rejects an authScheme mismatch before acquiring a lease or reading a secret', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const cap = catalog.getCapability('llm:openai.chat');
      const scope = scopeFor(cap);
      let reads = 0;
      const origRead = env.secretStore.readSecret;
      env.secretStore.readSecret = async function () { reads++; return origRead.apply(this, arguments); };
      const cred = insertActiveCredential(env, { issuer: cap.issuer, scope: scope, authScheme: 'x-api-key' });
      const res = await env.service.resolveForUse({
        capabilityId: cap.capabilityId, credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
        context: contextFor(cap, scope), requestKind: 'test'
      });
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('auth_scheme_mismatch');
      expect(reads).toBe(0);
      expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('preview and resolveForUse reject a provider final authScheme mismatch before lease or secret read', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const cap = catalog.getCapability('tts:google-gemini.content');
      const scope = scopeFor(cap);
      let reads = 0;
      const origRead = env.secretStore.readSecret;
      env.secretStore.readSecret = async function () { reads++; return origRead.apply(this, arguments); };
      const cred = insertActiveCredential(env, { issuer: cap.issuer, scope: scope, authScheme: 'x-goog-api-key' });
      const ref = { credentialId: cred.credentialId, issuer: cap.issuer };
      const preview = env.service.preview({
        capabilityId: cap.capabilityId, credentialRef: ref, providerAuthScheme: 'bearer', context: contextFor(cap, scope)
      });
      expect(preview.ok).toBe(false);
      expect(preview.reasonCode).toBe('auth_scheme_mismatch');
      const resolved = await env.service.resolveForUse({
        capabilityId: cap.capabilityId, credentialRef: ref, providerAuthScheme: 'bearer',
        context: contextFor(cap, scope), requestKind: 'test'
      });
      expect(resolved.ok).toBe(false);
      expect(resolved.reasonCode).toBe('auth_scheme_mismatch');
      expect(reads).toBe(0);
      expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(0);
    } finally {
      env.cleanup();
    }
  });
});

describe('AuthScheme validation · LLM explicit credentialRef hardening', function () {
  let env;
  let originalFetch;
  let getApiKeySpy;

  beforeEach(function () {
    llm.setAiCredentialService(null);
    originalFetch = globalThis.fetch;
    getApiKeySpy = vi.spyOn(secretsModule, 'getApiKey').mockResolvedValue('legacy-must-not-be-used');
  });

  afterEach(function () {
    globalThis.fetch = originalFetch;
    llm.setAiCredentialService(null);
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  async function createOpenAiCredential() {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:openai.chat', newSecret: VIRTUAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(env.service);
    return created;
  }

  function openaiRequest(created, settingsExtra) {
    return llm.chatCompleteDetailed(Object.assign({
      provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-6',
      credentialRefs: { openai: { credentialId: created.credentialId, issuer: 'openai' } }
    }, settingsExtra || {}), { messages: [{ role: 'user', content: 'hi' }] });
  }

  it('rejects settings.auth_type=query without resolving, reading a secret, fetching or leasing', async function () {
    const created = await createOpenAiCredential();
    const resolveSpy = vi.spyOn(env.service, 'resolveForUse');
    let reads = 0;
    const origRead = env.secretStore.readSecret;
    env.secretStore.readSecret = async function () { reads++; return origRead.apply(this, arguments); };
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const result = await openaiRequest(created, { auth_type: 'query', auth_query_param: 'api_key' });
    expect(result.ok).toBe(false);
    expect(result.reasonCode).toBe('auth_scheme_mismatch');
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(reads).toBe(0);
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(result)).not.toContain(VIRTUAL_SECRET);
  });

  it('rejects settings.auth_type=header without resolving, reading a secret, fetching or leasing', async function () {
    const created = await createOpenAiCredential();
    const resolveSpy = vi.spyOn(env.service, 'resolveForUse');
    let reads = 0;
    const origRead = env.secretStore.readSecret;
    env.secretStore.readSecret = async function () { reads++; return origRead.apply(this, arguments); };
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const result = await openaiRequest(created, { auth_type: 'header', auth_header_name: 'X-Custom-Api-Key' });
    expect(result.ok).toBe(false);
    expect(result.reasonCode).toBe('auth_scheme_mismatch');
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(reads).toBe(0);
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(result)).not.toContain(VIRTUAL_SECRET);
  });

  it('rejects mismatched settings.auth_type values for a Bearer capability', async function () {
    const created = await createOpenAiCredential();
    const resolveSpy = vi.spyOn(env.service, 'resolveForUse');
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    for (const authType of ['api-key', 'x-api-key', 'x-goog-api-key']) {
      const result = await openaiRequest(created, { auth_type: authType });
      expect(result.ok, authType).toBe(false);
      expect(result.reasonCode, authType).toBe('auth_scheme_mismatch');
    }
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('accepts an explicit credentialRef when settings.auth_type matches the capability adapter', async function () {
    const created = await createOpenAiCredential();
    let capturedHeaders = null;
    const fetchMock = vi.fn(async function (url, init) {
      capturedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        json: async function () {
          return { model: 'gpt-6', choices: [{ message: { content: 'bearer-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;
    const result = await openaiRequest(created, { auth_type: 'bearer' });
    expect(result.ok).toBe(true);
    expect(result.request.authType).toBe('bearer');
    expect(result.request.authScheme).toBe('bearer');
    expect(result.request.authHeaderName).toBe('Authorization');
    expect(capturedHeaders.Authorization).toBe('Bearer ' + VIRTUAL_SECRET);
    expect(JSON.stringify(result)).not.toContain(VIRTUAL_SECRET);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('keeps legacy no-credentialRef query configuration compatible', async function () {
    llm.setAiCredentialService(null);
    let capturedUrl = '';
    let capturedHeaders = null;
    const fetchMock = vi.fn(async function (url, init) {
      capturedUrl = String(url);
      capturedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        json: async function () {
          return { model: 'gpt-6', choices: [{ message: { content: 'legacy-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;
    const result = await llm.chatCompleteDetailed({
      provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-6',
      auth_type: 'query', auth_query_param: 'api_key'
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(result.ok).toBe(true);
    expect(result.request.authType).toBe('query');
    expect(capturedUrl).toContain('api_key=' + encodeURIComponent('legacy-must-not-be-used'));
    expect(capturedHeaders.Authorization).toBeUndefined();
    expect(getApiKeySpy).toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(VIRTUAL_SECRET);
  });

  it('fails closed on a historical credential without authScheme and never falls back to legacy key', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const cap = catalog.getCapability('llm:openai.chat');
    const scope = scopeFor(cap);
    const legacy = insertActiveCredential(env, { issuer: 'openai', scope: scope, secret: VIRTUAL_SECRET });
    llm.setAiCredentialService(env.service);
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const result = await llm.chatCompleteDetailed({
      provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-6',
      auth_type: 'bearer',
      credentialRefs: { openai: { credentialId: legacy.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(result.ok).toBe(false);
    expect(result.reasonCode).toBe('auth_scheme_missing');
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(env.leaseManager.listValidLeases(legacy.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(result)).not.toContain(VIRTUAL_SECRET);
  });
});
