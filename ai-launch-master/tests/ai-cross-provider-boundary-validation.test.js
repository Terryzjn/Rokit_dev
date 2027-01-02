'use strict';

// Cross-provider boundary validation (P2 repair).
// Isolated SQLite, in-memory secrets, virtual values; no network/keytar.
// Verifies: trusted-catalog Pilot gate in Policy + Resolver, direct
// Credential/ConsumerBinding/Scope construction cannot bypass it, six Phase 1
// Endpoint Profiles match actual provider request endpoints, legacy custom
// configuration is untouched, and Catalog metadata distribution is unchanged.

const catalog = require('../electron/ai/capability-catalog');
const { evaluatePolicy } = require('../electron/ai/policy');
const { computeScopeFingerprint, normalizeScope } = require('../electron/ai/registry');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const llm = require('../electron/llm');
const openaiGptTts = require('../electron/voice/providers/openai-gpt-tts');
const geminiTts = require('../electron/voice/providers/gemini-tts');
const deepseekTts = require('../electron/voice/providers/deepseek-tts');

const VIRTUAL_SECRET = 'sk-test-boundary-repair-0123456789abcdef';

const PILOT_IDS = [
  'llm:deepseek.chat', 'llm:gemini.chat', 'llm:openai.chat', 'llm:siliconflow.chat',
  'llm:volcengine.chat', 'tts:aliyun-cosyvoice.content', 'tts:aliyun-qwen.content',
  'tts:bigmodel.content', 'tts:deepseek.content', 'tts:google-gemini.content',
  'tts:minimax-native-cn-ws.content', 'tts:minimax-native-cn.content',
  'tts:minimax-native-ws.content', 'tts:minimax-native.content',
  'tts:openai-gpt.content', 'tts:siliconflow-global.content', 'tts:siliconflow.content',
  'tts:tencent-tokenhub.content', 'tts:volc-doubao.content'
].sort();

const NON_PILOT_IMPLEMENTED_IDS = [
  'llm:byteplus.chat', 'llm:minimax.chat', 'llm:minimax-cn.chat', 'tts:minimax-native.clone',
  'tts:aliyun-minimax.content', 'llm:aliyun.chat', 'llm:bigmodel.chat', 'llm:zhipu.chat',
  'llm:kimi-cn.chat', 'llm:kimi.chat', 'llm:tencent.chat', 'llm:tencent-sg.chat', 'llm:custom.chat'
].sort();

// Implemented non-Pilot LLM capabilities with a formal issuer/apiProduct/
// authAdapter/scope definition now opt in to Resolver explicitly.
const RESOLVER_SUPPORTED_LLM_IDS = [
  'llm:byteplus.chat', 'llm:minimax.chat', 'llm:minimax-cn.chat', 'llm:aliyun.chat',
  'llm:bigmodel.chat', 'llm:zhipu.chat', 'llm:kimi-cn.chat', 'llm:kimi.chat',
  'llm:tencent.chat', 'llm:tencent-sg.chat'
].sort();

// Implemented capabilities that remain outside both Pilot and Resolver scope
// and therefore keep failing closed with capability_not_pilot.
const NON_PILOT_GATED_IMPLEMENTED_IDS = [
  'tts:minimax-native.clone', 'tts:aliyun-minimax.content', 'llm:custom.chat'
].sort();

const PHASE1_PROFILES = {
  'llm:openai.chat': {
    profileId: 'openai-chat-v1', protocol: 'https', transport: 'http', method: 'POST',
    hostByRegion: { global: 'api.openai.com' }, path: '/v1/chat/completions',
    regionScoped: true, workspaceScoped: false, confirmed: true
  },
  'tts:openai-gpt.content': {
    profileId: 'openai-realtime-content-tts-v1', protocol: 'wss', transport: 'websocket', method: 'GET',
    hostByRegion: { global: 'api.openai.com' }, path: '/v1/realtime',
    regionScoped: true, workspaceScoped: false, confirmed: true
  },
  'llm:gemini.chat': {
    profileId: 'gemini-openai-chat-v1', protocol: 'https', transport: 'http', method: 'POST',
    hostByRegion: { global: 'generativelanguage.googleapis.com' }, path: '/v1beta/openai/chat/completions',
    regionScoped: true, workspaceScoped: false, confirmed: true
  },
  'tts:google-gemini.content': {
    profileId: 'gemini-tts-generate-content-v1', protocol: 'https', transport: 'http', method: 'POST',
    hostByRegion: { global: 'generativelanguage.googleapis.com' }, path: '/v1beta/models/{model}:generateContent',
    regionScoped: true, workspaceScoped: false, confirmed: true
  },
  'llm:deepseek.chat': {
    profileId: 'deepseek-chat-v1', protocol: 'https', transport: 'http', method: 'POST',
    hostByRegion: { global: 'api.deepseek.com' }, path: '/chat/completions',
    regionScoped: true, workspaceScoped: false, confirmed: true
  },
  'tts:deepseek.content': {
    profileId: 'deepseek-tools-tts-v1', protocol: 'https', transport: 'http', method: 'POST',
    hostByRegion: { global: 'api.deepseek.com' }, path: '/v1/tools/tts',
    regionScoped: true, workspaceScoped: false, confirmed: true
  }
};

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
  const prof = cap.endpointProfile;
  const ctx = { region: scope.region };
  if (scope.workspaceId) ctx.workspaceId = scope.workspaceId;
  if (scope.resourceId) ctx.resourceId = scope.resourceId;
  if (prof && prof.confirmed === true) {
    ctx.endpointProfileId = prof.profileId;
    if (prof.hostTemplate) {
      ctx.endpointHost = prof.hostTemplate
        .replace('{workspaceId}', scope.workspaceId || '')
        .replace('{region}', scope.region);
    } else if (prof.hostByRegion && prof.hostByRegion[scope.region]) {
      ctx.endpointHost = prof.hostByRegion[scope.region];
    }
  }
  if (!ctx.endpointHost && Array.isArray(req.endpointHosts) && req.endpointHosts.length) {
    ctx.endpointHost = req.endpointHosts[0];
  }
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

function policyForCap(cap, credentialOverrides, contextOverrides) {
  const cred = credentialForCap(cap, credentialOverrides);
  const ctx = Object.assign(contextFor(cap, cred.scope), contextOverrides || {});
  return evaluatePolicy({
    capability: cap,
    credential: cred,
    credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
    context: ctx,
    otherBindings: []
  });
}

function spySecretReads(env) {
  let reads = 0;
  const origRead = env.secretStore.readSecret;
  env.secretStore.readSecret = async function () {
    reads++;
    return origRead.apply(this, arguments);
  };
  return function () { return reads; };
}

describe('P2 Pilot gate · Policy trusted-catalog enforcement', function () {
  it('allows all 19 implemented Pilot capabilities with a valid credential and matching context', function () {
    for (const id of PILOT_IDS) {
      const cap = catalog.getCapability(id);
      expect(cap, id).toBeTruthy();
      expect(cap.pilot, id).toBe(true);
      expect(cap.implementationStatus, id).toBe('implemented');
      const res = policyForCap(cap);
      expect(res.ok, id).toBe(true);
    }
  });

  it('allows the ten implemented non-Pilot LLM resolver-supported capabilities and rejects the rest at Policy', function () {
    const implementedNonPilot = catalog.listCapabilities()
      .filter(function (c) { return !c.pilot && c.implementationStatus === 'implemented'; })
      .map(function (c) { return c.capabilityId; }).sort();
    expect(implementedNonPilot).toEqual(NON_PILOT_IMPLEMENTED_IDS);
    const supported = implementedNonPilot.filter(function (id) {
      const cap = catalog.getCapability(id);
      return cap && cap.resolverSupported === true && cap.pilot !== true;
    });
    expect(supported).toEqual(RESOLVER_SUPPORTED_LLM_IDS);
    for (const id of RESOLVER_SUPPORTED_LLM_IDS) {
      const cap = catalog.getCapability(id);
      expect(catalog.isResolverSupported(cap), id).toBe(true);
      const res = policyForCap(cap);
      expect(res.ok, id).toBe(true);
    }
    const gated = implementedNonPilot.filter(function (id) { return RESOLVER_SUPPORTED_LLM_IDS.indexOf(id) < 0; });
    expect(gated).toEqual(NON_PILOT_GATED_IMPLEMENTED_IDS);
    for (const id of gated) {
      const cap = catalog.getCapability(id);
      expect(cap.resolverSupported, id).toBe(false);
      const res = policyForCap(cap);
      expect(res.ok, id).toBe(false);
      expect(res.reasonCode, id).toBe('capability_not_pilot');
    }
  });

  it('trusts only the built-in catalog, so a forged capability.pilot=true or unknown capabilityId is rejected', function () {
    const base = catalog.getCapability('llm:custom.chat');
    const forgedPilot = Object.assign({}, base, { pilot: true, requirements: base.requirements });
    const forgedCred = credentialForCap(forgedPilot);
    const forgedRes = evaluatePolicy({
      capability: forgedPilot,
      credential: forgedCred,
      credentialRef: { credentialId: forgedCred.credentialId, issuer: base.issuer },
      context: contextFor(base, forgedCred.scope),
      otherBindings: []
    });
    expect(forgedRes.ok).toBe(false);
    expect(forgedRes.reasonCode).toBe('capability_not_pilot');

    const unknown = Object.assign({}, base, { capabilityId: 'llm:definitely-unknown.chat', pilot: true });
    const unknownCred = credentialForCap(unknown);
    const unknownRes = evaluatePolicy({
      capability: unknown,
      credential: unknownCred,
      credentialRef: { credentialId: unknownCred.credentialId, issuer: base.issuer },
      context: contextFor(base, unknownCred.scope),
      otherBindings: []
    });
    expect(unknownRes.ok).toBe(false);
    expect(unknownRes.reasonCode).toBe('capability_not_found');

    const missingId = Object.assign({}, base, { capabilityId: '', pilot: true });
    const missingRes = evaluatePolicy({
      capability: missingId,
      credential: credentialForCap(missingId),
      credentialRef: null,
      context: {},
      otherBindings: []
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.reasonCode).toBe('capability_not_found');
  });

  it('keeps capability_not_implemented explicit for all 19 non-Pilot not_implemented entries', function () {
    const notImplemented = catalog.listCapabilities()
      .filter(function (c) { return !c.pilot && c.implementationStatus === 'not_implemented'; });
    expect(notImplemented.length).toBe(19);
    for (const cap of notImplemented) {
      expect(cap.reusable, cap.capabilityId).toBe(false);
      const res = policyForCap(cap);
      expect(res.ok, cap.capabilityId).toBe(false);
      expect(res.reasonCode, cap.capabilityId).toBe('capability_not_implemented');
    }
  });
});

describe('P2 Pilot gate · Resolver enforcement and bypass resistance', function () {
  it('preview and resolveForUse allow a Pilot capability with a matching active credential and lease', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const cap = catalog.getCapability('llm:openai.chat');
      const scope = scopeFor(cap);
      const cred = insertActiveCredential(env, {
        issuer: cap.issuer, scope: scope, authScheme: cap.authScheme, secret: VIRTUAL_SECRET
      });
      const ref = { credentialId: cred.credentialId, issuer: cap.issuer };
      const ctx = contextFor(cap, scope);

      const preview = env.service.preview({ capabilityId: cap.capabilityId, credentialRef: ref, context: ctx });
      expect(preview.ok).toBe(true);
      expect(preview.capability.pilot).toBe(true);
      expect(preview.capability.endpointProfile.profileId).toBe('openai-chat-v1');
      expect(preview.credentialRef).toEqual(ref);

      env.registry.bindConsumer({
        consumerId: cap.consumerId, capabilityId: cap.capabilityId, providerId: cap.providerId,
        credentialId: cred.credentialId, issuer: cap.issuer, boundScope: scope
      });
      const boundPreview = env.service.preview({ consumerId: cap.consumerId, capabilityId: cap.capabilityId, context: ctx });
      expect(boundPreview.ok).toBe(true);

      const resolved = await env.service.resolveForUse({
        consumerId: cap.consumerId, capabilityId: cap.capabilityId, context: ctx, requestKind: 'test'
      });
      expect(resolved.ok).toBe(true);
      expect(resolved.secretValue).toBe(VIRTUAL_SECRET);
      expect(resolved.adapterType).toBe('bearer');
      expect(resolved.authScheme).toBe('bearer');
      expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(1);
      const released = await resolved.release();
      expect(released.ok).toBe(true);
      expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('preview allows resolver-supported non-Pilot LLM capabilities with matching credential and lease metadata', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const reads = spySecretReads(env);
      for (const id of RESOLVER_SUPPORTED_LLM_IDS) {
        const cap = catalog.getCapability(id);
        const scope = scopeFor(cap);
        const cred = insertActiveCredential(env, {
          issuer: cap.issuer, scope: scope, authScheme: cap.authScheme, secret: VIRTUAL_SECRET
        });
        const preview = env.service.preview({
          capabilityId: cap.capabilityId,
          credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
          context: contextFor(cap, scope)
        });
        expect(preview.ok, id).toBe(true);
        expect(preview.credentialRef, id).toEqual({ credentialId: cred.credentialId, issuer: cap.issuer });

        const resolved = await env.service.resolveForUse({
          capabilityId: cap.capabilityId,
          credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
          context: contextFor(cap, scope),
          requestKind: 'test'
        });
        expect(resolved.ok, id).toBe(true);
        expect(resolved.secretValue, id).toBe(VIRTUAL_SECRET);
        expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length, id).toBe(1);
        const released = await resolved.release();
        expect(released.ok, id).toBe(true);
        expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length, id).toBe(0);
      }
      expect(reads()).toBeGreaterThan(0);
    } finally {
      env.cleanup();
    }
  });

  it('preview rejects every remaining non-Pilot gated capability without reading secrets or leasing', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const reads = spySecretReads(env);
      let leases = 0;
      for (const id of NON_PILOT_GATED_IMPLEMENTED_IDS) {
        const cap = catalog.getCapability(id);
        const scope = scopeFor(cap);
        const cred = insertActiveCredential(env, {
          issuer: cap.issuer, scope: scope, authScheme: cap.authScheme, secret: VIRTUAL_SECRET
        });
        const res = env.service.preview({
          capabilityId: cap.capabilityId,
          credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
          context: contextFor(cap, scope)
        });
        expect(res.ok, id).toBe(false);
        expect(res.reasonCode, id).toBe('capability_not_pilot');
        leases += env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length;
      }
      expect(reads()).toBe(0);
      expect(leases).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('resolveForUse rejects every remaining non-Pilot gated capability before secret read or lease acquisition', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const reads = spySecretReads(env);
      let leases = 0;
      for (const id of NON_PILOT_GATED_IMPLEMENTED_IDS) {
        const cap = catalog.getCapability(id);
        const scope = scopeFor(cap);
        const cred = insertActiveCredential(env, {
          issuer: cap.issuer, scope: scope, authScheme: cap.authScheme, secret: VIRTUAL_SECRET
        });
        const res = await env.service.resolveForUse({
          capabilityId: cap.capabilityId,
          credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
          context: contextFor(cap, scope),
          requestKind: 'test'
        });
        expect(res.ok, id).toBe(false);
        expect(res.reasonCode, id).toBe('capability_not_pilot');
        expect(Object.prototype.hasOwnProperty.call(res, 'secretValue'), id).toBe(false);
        leases += env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length;
      }
      expect(reads()).toBe(0);
      expect(leases).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('keeps explicit capability_not_implemented and capability_not_found errors in Resolver preview and resolveForUse', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const reads = spySecretReads(env);
      const notImplemented = catalog.listCapabilities()
        .filter(function (c) { return !c.pilot && c.implementationStatus === 'not_implemented'; });
      expect(notImplemented.length).toBe(19);
      for (const cap of notImplemented) {
        const preview = env.service.preview({ capabilityId: cap.capabilityId });
        expect(preview.ok, cap.capabilityId).toBe(false);
        expect(preview.reasonCode, cap.capabilityId).toBe('capability_not_implemented');
        const resolved = await env.service.resolveForUse({ capabilityId: cap.capabilityId });
        expect(resolved.ok, cap.capabilityId).toBe(false);
        expect(resolved.reasonCode, cap.capabilityId).toBe('capability_not_implemented');
      }
      const unknownPreview = env.service.preview({ capabilityId: 'llm:definitely-unknown.chat' });
      expect(unknownPreview.ok).toBe(false);
      expect(unknownPreview.reasonCode).toBe('capability_not_found');
      const unknownResolved = await env.service.resolveForUse({ capabilityId: 'llm:definitely-unknown.chat' });
      expect(unknownResolved.ok).toBe(false);
      expect(unknownResolved.reasonCode).toBe('capability_not_found');
      expect(reads()).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('directly constructed Credential, ConsumerBinding and Scope cannot bypass the Pilot gate', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const reads = spySecretReads(env);
      for (const id of ['llm:custom.chat', 'tts:aliyun-minimax.content', 'tts:minimax-native.clone']) {
        const cap = catalog.getCapability(id);
        const scope = scopeFor(cap);
        const cred = insertActiveCredential(env, {
          issuer: cap.issuer, scope: scope, authScheme: cap.authScheme, secret: VIRTUAL_SECRET
        });
        env.registry.bindConsumer({
          consumerId: cap.consumerId, capabilityId: cap.capabilityId, providerId: cap.providerId,
          credentialId: cred.credentialId, issuer: cap.issuer, boundScope: scope
        });
        expect(env.registry.getBinding(cap.consumerId, cap.capabilityId)).toBeTruthy();
        const ref = { credentialId: cred.credentialId, issuer: cap.issuer };
        const ctx = contextFor(cap, scope);

        const byConsumer = env.service.preview({ consumerId: cap.consumerId, capabilityId: cap.capabilityId, context: ctx });
        expect(byConsumer.ok, id).toBe(false);
        expect(byConsumer.reasonCode, id).toBe('capability_not_pilot');
        const byRef = env.service.preview({ capabilityId: cap.capabilityId, credentialRef: ref, context: ctx });
        expect(byRef.ok, id).toBe(false);
        expect(byRef.reasonCode, id).toBe('capability_not_pilot');

        const resolved = await env.service.resolveForUse({
          consumerId: cap.consumerId, capabilityId: cap.capabilityId, context: ctx, requestKind: 'test'
        });
        expect(resolved.ok, id).toBe(false);
        expect(resolved.reasonCode, id).toBe('capability_not_pilot');
        expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length, id).toBe(0);
      }
      expect(reads()).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('forged request fields and spoofed consumerId cannot turn a non-Pilot capability into Pilot', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const cap = catalog.getCapability('llm:custom.chat');
      const scope = scopeFor(cap);
      const cred = insertActiveCredential(env, {
        issuer: cap.issuer, scope: scope, authScheme: cap.authScheme, secret: VIRTUAL_SECRET
      });
      const forgedCapability = Object.assign({}, cap, { pilot: true });
      const input = {
        capabilityId: cap.capabilityId,
        consumerId: 'llm:openai',
        capability: forgedCapability,
        pilot: true,
        providerAuthScheme: cap.authScheme,
        credentialRef: { credentialId: cred.credentialId, issuer: cap.issuer },
        context: contextFor(cap, scope),
        requestKind: 'test'
      };
      const preview = env.service.preview(input);
      expect(preview.ok).toBe(false);
      expect(preview.reasonCode).toBe('capability_not_pilot');
      const resolved = await env.service.resolveForUse(input);
      expect(resolved.ok).toBe(false);
      expect(resolved.reasonCode).toBe('capability_not_pilot');
      expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(0);
    } finally {
      env.cleanup();
    }
  });
});

describe('P2 Pilot gate · Renderer cannot modify Pilot state', function () {
  it('catalog entries are frozen, listCapabilities returns copies, and IPC exposes no Pilot mutation', async function () {
    const env = createEnv();
    try {
      await env.service.initialize();
      const cap = catalog.getCapability('llm:aliyun.chat');
      expect(cap.pilot).toBe(false);
      expect(Object.isFrozen(cap)).toBe(true);
      expect(Object.isFrozen(cap.requirements)).toBe(true);
      const openaiCap = catalog.getCapability('llm:openai.chat');
      expect(Object.isFrozen(openaiCap.endpointProfile)).toBe(true);
      expect(Object.isFrozen(openaiCap.endpointProfile.hostByRegion)).toBe(true);

      const listed = env.service.listCapabilities({ pilot: false });
      expect(listed.length).toBe(32);
      const nonPilotEntry = listed.find(function (c) { return c.capabilityId === 'llm:aliyun.chat'; });
      expect(nonPilotEntry.pilot).toBe(false);
      const regionsBefore = nonPilotEntry.requirements.regions.slice();
      nonPilotEntry.pilot = true;
      nonPilotEntry.requirements.regions.push('global');
      const listedAgain = env.service.listCapabilities({ pilot: false });
      const fresh = listedAgain.find(function (c) { return c.capabilityId === 'llm:aliyun.chat'; });
      expect(fresh.pilot).toBe(false);
      expect(fresh.requirements.regions).toEqual(regionsBefore);
      expect(catalog.getCapability('llm:aliyun.chat').pilot).toBe(false);

      const handlers = new Map();
      const ipcMain = {
        handle: function (ch, fn) { handlers.set(ch, fn); },
        removeHandler: function (ch) { handlers.delete(ch); }
      };
      env.service.registerIpc(ipcMain, { isTrustedSender: function () { return true; } });
      const capabilityChannels = Array.from(handlers.keys()).filter(function (ch) { return ch.indexOf('ai-capability:') === 0; });
      expect(capabilityChannels).toEqual(['ai-capability:list']);

      const listRes = await handlers.get('ai-capability:list')({ senderFrame: {} }, { pilot: true });
      expect(listRes.ok).toBe(true);
      expect(listRes.capabilities.length).toBe(19);
      for (const c of listRes.capabilities) expect(c.pilot).toBe(true);

      const fullRes = await handlers.get('ai-capability:list')({ senderFrame: {} }, { pilot: false });
      expect(fullRes.capabilities.length).toBe(32);
      expect(fullRes.capabilities.find(function (c) { return c.capabilityId === 'llm:aliyun.chat'; }).pilot).toBe(false);
      const mutatedId = fullRes.capabilities[0].capabilityId;
      const originalPilot = fullRes.capabilities[0].pilot;
      fullRes.capabilities[0].pilot = true;
      const refetch = await handlers.get('ai-capability:list')({ senderFrame: {} }, { pilot: false });
      expect(refetch.capabilities.find(function (c) { return c.capabilityId === mutatedId; }).pilot).toBe(originalPilot);
      expect(catalog.getCapability(mutatedId).pilot).toBe(false);
      expect(catalog.listCapabilities({ pilotOnly: true }).length).toBe(19);
      expect(catalog.listCapabilities().length).toBe(51);
    } finally {
      env.cleanup();
    }
  });
});

describe('P2 Endpoint Profiles · six Phase 1 capabilities', function () {
  it('declares all six Phase 1 profiles with unique IDs and consistent confirmed metadata', function () {
    expect(catalog.assertCatalogIntegrity()).toEqual({ ok: true, issues: [] });
    const caps = catalog.listCapabilities();
    expect(caps.length).toBe(51);

    const profileIds = new Set();
    for (const cap of caps) {
      const p = cap.endpointProfile;
      if (!p) continue;
      expect(profileIds.has(p.profileId), cap.capabilityId + ' duplicate profileId').toBe(false);
      profileIds.add(p.profileId);
      if (p.confirmed !== true) continue;
      expect(['https', 'wss']).toContain(p.protocol);
      expect(p.method).toBeTruthy();
      expect(typeof p.path === 'string' && p.path.startsWith('/')).toBe(true);
      if (p.transport) {
        expect(p.transport === 'http' ? 'https' : 'wss').toBe(p.protocol);
      }
      if (p.hostByRegion) {
        for (const region of Object.keys(p.hostByRegion)) {
          expect(cap.requirements.regions).toContain(region);
          expect(cap.requirements.endpointHosts).toContain(p.hostByRegion[region]);
        }
      }
      if (p.hostTemplate) {
        expect(p.hostTemplate).toContain('{workspaceId}');
        expect(p.hostTemplate).toContain('{region}');
        expect(cap.requirements.workspaceRequired).toBe(true);
        expect(p.workspaceScoped).toBe(true);
      }
    }
    expect(profileIds.size).toBe(38);

    for (const id of Object.keys(PHASE1_PROFILES)) {
      const cap = catalog.getCapability(id);
      expect(cap, id).toBeTruthy();
      expect(cap.endpointProfile, id).toEqual(PHASE1_PROFILES[id]);
    }
    const pilots = caps.filter(function (c) { return c.pilot; });
    expect(pilots.length).toBe(19);
    for (const cap of pilots) {
      expect(cap.implementationStatus, cap.capabilityId).toBe('implemented');
      expect(cap.endpointProfile, cap.capabilityId).toBeTruthy();
      expect(cap.endpointProfile.confirmed, cap.capabilityId).toBe(true);
    }
  });

  it('matches the six profiles to actual provider request endpoints while default models stay unchanged', function () {
    function assertUrl(profile, urlString, replaceModel) {
      const u = new URL(urlString);
      expect(u.protocol).toBe(profile.protocol + ':');
      expect(u.hostname).toBe(profile.hostByRegion.global);
      let expectedPath = profile.path;
      if (replaceModel !== undefined) expectedPath = expectedPath.replace('{model}', encodeURIComponent(replaceModel));
      expect(u.pathname).toBe(expectedPath);
    }

    // LLM: actual buildChatCompletionsUrl output for each provider's base URL.
    assertUrl(catalog.getCapability('llm:openai.chat').endpointProfile,
      llm.buildChatCompletionsUrl('https://api.openai.com/v1'));
    assertUrl(catalog.getCapability('llm:gemini.chat').endpointProfile,
      llm.buildChatCompletionsUrl('https://generativelanguage.googleapis.com/v1beta/openai'));
    assertUrl(catalog.getCapability('llm:deepseek.chat').endpointProfile,
      llm.buildChatCompletionsUrl('https://api.deepseek.com'));

    // TTS: actual provider endpoint builders.
    const openaiProfile = catalog.getCapability('tts:openai-gpt.content').endpointProfile;
    assertUrl(openaiProfile, openaiGptTts.buildEndpoint(openaiGptTts.DEFAULT_MODEL_ID));
    expect(openaiProfile.method).toBe('GET');
    expect(new URL(openaiGptTts.buildEndpoint(openaiGptTts.DEFAULT_MODEL_ID)).searchParams.get('model'))
      .toBe(openaiGptTts.DEFAULT_MODEL_ID);

    const geminiProfile = catalog.getCapability('tts:google-gemini.content').endpointProfile;
    assertUrl(geminiProfile, geminiTts.buildEndpoint(geminiTts.DEFAULT_MODEL_ID), geminiTts.DEFAULT_MODEL_ID);

    const deepseekProfile = catalog.getCapability('tts:deepseek.content').endpointProfile;
    assertUrl(deepseekProfile, deepseekTts.ENDPOINT_URL);

    // Default TTS models and config were not changed by endpoint profiles.
    expect(openaiGptTts.DEFAULT_MODEL_ID).toBe('gpt-realtime-2.1-mini');
    expect(openaiGptTts.DEFAULT_CONFIG.modelId).toBe('gpt-realtime-2.1-mini');
    expect(geminiTts.DEFAULT_MODEL_ID).toBe('gemini-3.8-flash-tts');
    expect(geminiTts.DEFAULT_CONFIG.modelId).toBe('gemini-3.8-flash-tts');
    expect(deepseekTts.DEFAULT_MODEL_ID).toBe('deepseek-tts');
    expect(deepseekTts.DEFAULT_CONFIG.modelId).toBe('deepseek-tts');
    for (const id of ['tts:openai-gpt.content', 'tts:google-gemini.content', 'tts:deepseek.content']) {
      const cap = catalog.getCapability(id);
      expect(cap.models).toContain(cap.providerId === 'openai-gpt' ? openaiGptTts.DEFAULT_MODEL_ID
        : (cap.providerId === 'google-gemini' ? geminiTts.DEFAULT_MODEL_ID : deepseekTts.DEFAULT_MODEL_ID));
    }
  });

  it('rejects wrong profileId, wrong region and cross-provider or unauthorized hosts', async function () {
    const cap = catalog.getCapability('llm:openai.chat');
    const cred = credentialForCap(cap);
    const baseCtx = contextFor(cap, cred.scope);

    const wrongProfile = policyForCap(cap, {}, { endpointProfileId: 'deepseek-chat-v1' });
    expect(wrongProfile.ok).toBe(false);
    expect(wrongProfile.reasonCode).toBe('scope_mismatch');
    expect(wrongProfile.scopeDetail.field).toBe('endpoint_profile');

    const wrongRegion = policyForCap(cap, {}, { region: 'cn' });
    expect(wrongRegion.ok).toBe(false);
    expect(wrongRegion.reasonCode).toBe('scope_mismatch');
    expect(wrongRegion.scopeDetail.field).toBe('region');

    const wrongHost = policyForCap(cap, {}, { endpointHost: 'api.deepseek.com' });
    expect(wrongHost.ok).toBe(false);
    expect(wrongHost.reasonCode).toBe('scope_mismatch');
    expect(wrongHost.scopeDetail.field).toBe('endpoint_host');

    const geminiCap = catalog.getCapability('tts:google-gemini.content');
    const geminiWrongHost = policyForCap(geminiCap, {}, { endpointHost: 'api.openai.com' });
    expect(geminiWrongHost.ok).toBe(false);
    expect(geminiWrongHost.reasonCode).toBe('scope_mismatch');
    expect(geminiWrongHost.scopeDetail.field).toBe('endpoint_host');

    // Resolver preview applies the same endpoint/profile policy checks.
    const env = createEnv();
    try {
      await env.service.initialize();
      const reads = spySecretReads(env);
      const scope = scopeFor(cap);
      const stored = insertActiveCredential(env, {
        issuer: cap.issuer, scope: scope, authScheme: cap.authScheme, secret: VIRTUAL_SECRET
      });
      const ref = { credentialId: stored.credentialId, issuer: cap.issuer };
      for (const bad of [{ endpointHost: 'api.deepseek.com' }, { endpointProfileId: 'speculative-v2' }]) {
        const preview = env.service.preview({
          capabilityId: cap.capabilityId, credentialRef: ref,
          context: Object.assign({}, baseCtx, bad)
        });
        expect(preview.ok, JSON.stringify(bad)).toBe(false);
        expect(preview.reasonCode, JSON.stringify(bad)).toBe('scope_mismatch');
      }
      expect(reads()).toBe(0);
      expect(env.leaseManager.listValidLeases(stored.credentialId, env.clock.iso()).length).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('leaves legacy custom endpoint configuration and provider config fields untouched', function () {
    // Custom LLM base_url/api_path still wins; profiles are metadata only.
    expect(llm.buildChatCompletionsUrl('https://proxy.example.test/v1', { api_path: '/custom/chat/completions' }))
      .toBe('https://proxy.example.test/v1/custom/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://ignored.example.test', { api_path: 'https://full.example.test/v9/chat/completions' }))
      .toBe('https://full.example.test/v9/chat/completions');
    expect(llm.buildChatCompletionsUrl('')).toBe('https://api.deepseek.com/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1/chat/completions');

    // Provider config validators preserve user-selected supported models and
    // never accept endpoint-profile fields as editable configuration.
    const geminiAlt = geminiTts.MODEL_IDS.find(function (m) { return m !== geminiTts.DEFAULT_MODEL_ID; });
    const geminiValidated = geminiTts.validateGeminiConfig({ modelId: geminiAlt });
    expect(geminiValidated.ok).toBe(true);
    expect(geminiValidated.value.modelId).toBe(geminiAlt);
    for (const provider of [openaiGptTts, geminiTts, deepseekTts]) {
      expect(provider.CONFIG_FIELDS).not.toContain('endpointProfileId');
      expect(provider.CONFIG_FIELDS).not.toContain('endpointProfile');
      expect(provider.CONFIG_FIELDS).not.toContain('baseUrl');
    }
    expect(openaiGptTts.CONFIG_FIELDS).toEqual(['region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'speed', 'instruction']);
    expect(geminiTts.CONFIG_FIELDS).toEqual(['region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'instruction']);
    expect(deepseekTts.CONFIG_FIELDS).toEqual(['region', 'workspaceId', 'modelId', 'voiceId', 'format', 'sampleRate', 'filterMarkdown']);
    expect(deepseekTts.validateDeepseekConfig({ modelId: deepseekTts.DEFAULT_MODEL_ID }).ok).toBe(true);
    expect(openaiGptTts.validateOpenaiGptConfig({ modelId: openaiGptTts.DEFAULT_MODEL_ID }).value.modelId)
      .toBe(openaiGptTts.DEFAULT_MODEL_ID);
    expect(geminiTts.validateGeminiConfig({ modelId: geminiAlt }).value.modelId).toBe(geminiAlt);
  });

  it('preserves Catalog integrity, counts, the exact 19 Pilot IDs and non-Pilot status distribution', function () {
    expect(catalog.assertCatalogIntegrity()).toEqual({ ok: true, issues: [] });
    const caps = catalog.listCapabilities();
    expect(caps.length).toBe(51);

    const pilotIds = caps.filter(function (c) { return c.pilot; })
      .map(function (c) { return c.capabilityId; }).sort();
    expect(pilotIds).toEqual(PILOT_IDS);
    for (const cap of caps) {
      if (cap.pilot) expect(cap.implementationStatus, cap.capabilityId).toBe('implemented');
    }

    const nonPilot = caps.filter(function (c) { return !c.pilot; });
    expect(nonPilot.length).toBe(32);
    const notImplemented = nonPilot.filter(function (c) { return c.implementationStatus === 'not_implemented'; });
    const implemented = nonPilot.filter(function (c) { return c.implementationStatus === 'implemented'; });
    expect(notImplemented.length).toBe(19);
    expect(implemented.length).toBe(13);
    expect(implemented.map(function (c) { return c.capabilityId; }).sort()).toEqual(NON_PILOT_IMPLEMENTED_IDS);
    for (const cap of nonPilot) {
      expect(cap.reusable, cap.capabilityId).toBe(false);
    }

    const ids = new Set();
    const issuerProducts = new Set();
    for (const cap of caps) {
      expect(ids.has(cap.capabilityId), 'duplicate capabilityId ' + cap.capabilityId).toBe(false);
      ids.add(cap.capabilityId);
      const key = cap.issuer + '|' + cap.apiProduct;
      expect(issuerProducts.has(key), 'duplicate issuer|apiProduct ' + key).toBe(false);
      issuerProducts.add(key);
    }
  });
});
