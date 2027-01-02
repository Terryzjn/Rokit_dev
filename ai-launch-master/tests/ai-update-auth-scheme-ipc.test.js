'use strict';

// Phase 3 follow-up · ai-credential:update-auth-scheme IPC / Preload / Renderer wiring.
// Uses isolated temporary SQLite, in-memory secret backend, virtual credentials and mocked IPC.
// Never touches real credentials, keytar, user databases or provider APIs.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const catalog = require('../electron/ai/capability-catalog');
const { computeScopeFingerprint, normalizeScope } = require('../electron/ai/registry');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');

const ROOT = path.resolve(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

const VIRTUAL_SECRET = 'sk-test-update-auth-scheme-0123456789abcdef';
const CHANNEL = 'ai-credential:update-auth-scheme';

function scopeForCap(cap, overrides) {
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

function registerEnv(env) {
  const ipc = makeIpcMain();
  env.service.registerIpc(ipc, {
    isTrustedSender: function (event) { return !!(event && event.sender === 'trusted'); }
  });
  return ipc;
}

function loadPreload() {
  const source = read('electron/preload.js');
  const exposed = {};
  const calls = [];
  const ipcRenderer = {
    invoke: function (ch, payload) {
      calls.push({ channel: ch, payload: payload });
      return Promise.resolve({ ok: true, channel: ch });
    },
    on: function () {},
    removeListener: function () {}
  };
  const sandbox = {
    require: function (id) {
      if (id === 'electron') {
        return {
          contextBridge: {
            exposeInMainWorld: function (name, api) { exposed[name] = api; }
          },
          ipcRenderer: ipcRenderer
        };
      }
      throw new Error('unexpected require ' + id);
    },
    console: console,
    process: process,
    Buffer: Buffer,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout
  };
  vm.runInNewContext(source, sandbox, { filename: 'preload.js' });
  return { api: exposed.api, calls: calls, exposed: exposed };
}

describe('updateAuthScheme IPC wiring', function () {
  let env;
  afterEach(function () {
    if (env) { env.cleanup(); env = null; }
  });

  it('registers ai-credential:update-auth-scheme IPC and rejects untrusted senders', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    expect(ipc.handlers.has(CHANNEL)).toBe(true);
    expect(ipc.handlers.size).toBe(14);
    const res = await ipc.invoke(CHANNEL, { sender: 'evil' }, { credentialId: 'cred_x', authScheme: 'bearer' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('unauthorized_sender');
  });

  it('exposes aiCredentialUpdateAuthScheme in Preload mapped to the IPC channel', async function () {
    const loaded = loadPreload();
    expect(loaded.exposed.api).toBeTruthy();
    expect(typeof loaded.api.aiCredentialUpdateAuthScheme).toBe('function');
    expect(loaded.api.ipcRenderer).toBeUndefined();
    expect(loaded.api.send).toBeUndefined();
    const payload = { credentialId: 'cred_preload_test', authScheme: 'bearer' };
    const out = await loaded.api.aiCredentialUpdateAuthScheme(payload);
    expect(out && out.ok).toBe(true);
    expect(loaded.calls.length).toBe(1);
    expect(loaded.calls[0].channel).toBe(CHANNEL);
    expect(loaded.calls[0].payload).toEqual(payload);
  });

  it('wires the Renderer credential panel to the Preload API only after explicit confirmation', function () {
    const html = read('index.html');
    expect(html).toContain('id="aiCredAuthSchemeCred"');
    expect(html).toContain('id="aiCredAuthSchemeValue"');
    expect(html).toContain('id="aiCredAuthSchemeConfirm"');
    expect(html).toContain('window.aiCredUpdateAuthScheme = function()');
    const idx = html.indexOf('window.aiCredUpdateAuthScheme = function()');
    const slice = html.slice(idx, idx + 2600);
    expect(slice).toContain('window.api.aiCredentialUpdateAuthScheme');
    expect(slice).toContain('credentialId: credId');
    expect(slice).toContain('authScheme: authScheme');
    expect(slice).toContain('if(cred.authScheme)');
    expect(slice.indexOf('confirmEl.checked')).toBeLessThan(slice.indexOf('aiCredentialUpdateAuthScheme'));
    expect(slice).not.toContain('newSecret');
    expect(slice).not.toContain('apiKey');
    // Current auth scheme is rendered in the metadata-only credential list.
    expect(html).toContain("认证方式 ' + (cred.authScheme ? String(cred.authScheme) :");
    // No automatic batch migration: the only invocation lives in the explicit click handler.
    const occurrences = html.split('aiCredentialUpdateAuthScheme').length - 1;
    expect(occurrences).toBe(2);
  });

  it('migrates a historical auth_scheme=NULL credential via IPC, invalidates old verification and keeps fingerprint consistent', async function () {
    env = createEnv();
    await env.service.initialize();
    const cap = catalog.getCapability('llm:openai.chat');
    const scope = scopeForCap(cap);
    const legacy = insertActiveCredential(env, { issuer: 'openai', scope: scope, secret: VIRTUAL_SECRET });
    expect(legacy.authScheme).toBeNull();
    const ref = { credentialId: legacy.credentialId, issuer: 'openai' };
    const beforeFingerprint = legacy.scopeFingerprint;
    expect(env.service.preview({ capabilityId: cap.capabilityId, credentialRef: ref, context: {} }).reasonCode)
      .toBe('auth_scheme_missing');
    const v1 = env.service.recordVerification({
      credentialId: legacy.credentialId, capabilityId: cap.capabilityId, result: 'passed', model: cap.models[0]
    });
    const v2 = env.service.recordVerification({
      credentialId: legacy.credentialId, capabilityId: cap.capabilityId, result: 'failed', model: cap.models[0]
    });
    expect(v1.ok).toBe(true);
    expect(v2.ok).toBe(true);
    env.registry.bindConsumer({
      consumerId: cap.consumerId, capabilityId: cap.capabilityId, providerId: cap.providerId,
      credentialId: legacy.credentialId, issuer: cap.issuer, boundScope: scope
    });
    const ipc = registerEnv(env);
    const res = await ipc.invoke(CHANNEL, { sender: 'trusted' }, { credentialId: legacy.credentialId, authScheme: 'bearer' });
    expect(res.ok).toBe(true);
    expect(res.authScheme).toBe('bearer');
    expect(res.scopeRevision).toBe(1);
    expect(res.invalidatedVerificationCount).toBe(2);
    expect(res.alreadyUpdated).toBeUndefined();
    const stored = env.registry.getCredential(legacy.credentialId);
    expect(stored.authScheme).toBe('bearer');
    expect(stored.scopeRevision).toBe(1);
    expect(stored.scopeFingerprint).toBe(computeScopeFingerprint('openai', scope, 'bearer'));
    expect(stored.scopeFingerprint).not.toBe(beforeFingerprint);
    expect(stored.scope).toEqual(normalizeScope(scope));
    expect(stored.issuer).toBe('openai');
    for (const v of [v1.verification.verificationId, v2.verification.verificationId]) {
      const row = env.registry.getVerification(v);
      expect(row.invalidatedAt).toBeTruthy();
      expect(row.invalidatedReason).toBe('auth_scheme_changed');
    }
    expect(env.service.preview({ capabilityId: cap.capabilityId, credentialRef: ref, context: {} }).ok).toBe(true);
    expect(res).not.toHaveProperty('secretRef');
    expect(JSON.stringify(res)).not.toContain(VIRTUAL_SECRET);
  });

  it('does not overwrite an existing valid authScheme: same scheme is idempotent and conflicting scheme is rejected', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:openai.chat', newSecret: VIRTUAL_SECRET,
      productScopeConfirm: true, scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const ipc = registerEnv(env);
    const before = env.registry.getCredential(created.credentialId);
    expect(before.authScheme).toBe('bearer');
    const same = await ipc.invoke(CHANNEL, { sender: 'trusted' }, { credentialId: created.credentialId, authScheme: 'bearer' });
    expect(same.ok).toBe(true);
    expect(same.alreadyUpdated).toBe(true);
    expect(same.scopeRevision).toBe(before.scopeRevision);
    expect(same.invalidatedVerificationCount).toBe(0);
    const conflict = await ipc.invoke(CHANNEL, { sender: 'trusted' }, { credentialId: created.credentialId, authScheme: 'x-api-key' });
    expect(conflict.ok).toBe(false);
    expect(conflict.reasonCode).toBe('auth_scheme_mismatch');
    const after = env.registry.getCredential(created.credentialId);
    expect(after.authScheme).toBe('bearer');
    expect(after.scopeRevision).toBe(before.scopeRevision);
    expect(after.scopeFingerprint).toBe(before.scopeFingerprint);
  });

  it('rejects invalid or missing authScheme values without mutating state', async function () {
    env = createEnv();
    await env.service.initialize();
    const cap = catalog.getCapability('llm:openai.chat');
    const legacy = insertActiveCredential(env, { issuer: 'openai', scope: scopeForCap(cap) });
    const ipc = registerEnv(env);
    const trusted = { sender: 'trusted' };
    const cases = [
      [undefined, 'auth_scheme_missing'],
      [null, 'auth_scheme_missing'],
      ['', 'auth_scheme_missing'],
      ['   ', 'auth_scheme_missing'],
      [123, 'auth_scheme_unsupported'],
      [true, 'auth_scheme_unsupported'],
      ['hmac256', 'auth_scheme_unsupported'],
      ['multi-secret', 'auth_scheme_unsupported'],
      ['invalid-scheme', 'auth_scheme_unsupported']
    ];
    for (const c of cases) {
      const res = await ipc.invoke(CHANNEL, trusted, { credentialId: legacy.credentialId, authScheme: c[0] });
      expect(res.ok, String(c[0])).toBe(false);
      expect(res.reasonCode, String(c[0])).toBe(c[1]);
    }
    const stored = env.registry.getCredential(legacy.credentialId);
    expect(stored.authScheme).toBeNull();
    expect(stored.scopeRevision).toBe(0);
    expect(stored.scopeFingerprint).toBe(legacy.scopeFingerprint);
  });

  it('rejects unknown credential IDs and malformed requests', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    const trusted = { sender: 'trusted' };
    const unknown = await ipc.invoke(CHANNEL, trusted, { credentialId: 'cred_does_not_exist', authScheme: 'bearer' });
    expect(unknown.ok).toBe(false);
    expect(unknown.reasonCode).toBe('credential_not_found');
    for (const bad of [undefined, null, '', 'not-a-credential-id', 123, {}]) {
      const res = await ipc.invoke(CHANNEL, trusted, { credentialId: bad, authScheme: 'bearer' });
      expect(res.ok, String(bad)).toBe(false);
      expect(res.reasonCode, String(bad)).toBe('invalid_credential_id');
    }
    expect((await ipc.invoke(CHANNEL, trusted, null)).reasonCode).toBe('invalid_request');
    expect((await ipc.invoke(CHANNEL, trusted, [])).reasonCode).toBe('invalid_request');
  });

  it('rejects wrong capability/API product fields and unknown products', async function () {
    env = createEnv();
    await env.service.initialize();
    const cap = catalog.getCapability('llm:openai.chat');
    const legacy = insertActiveCredential(env, { issuer: 'openai', scope: scopeForCap(cap) });
    const ipc = registerEnv(env);
    const trusted = { sender: 'trusted' };
    for (const extra of [
      { capabilityId: 'llm:openai.chat' },
      { consumerId: cap.consumerId },
      { issuer: 'openai' },
      { apiProduct: 'openai-chat-completions' },
      { scope: { apiProducts: ['openai-chat-completions'] } },
      { productScopeConfirm: true }
    ]) {
      const res = await ipc.invoke(CHANNEL, trusted, Object.assign({ credentialId: legacy.credentialId, authScheme: 'bearer' }, extra));
      expect(res.ok, JSON.stringify(extra)).toBe(false);
      expect(res.reasonCode, JSON.stringify(extra)).toBe('unexpected_field');
    }
    const badProduct = insertActiveCredential(env, {
      issuer: 'openai',
      scope: normalizeScope({ region: 'global', accountType: 'payg', productScope: ['not-a-real-product'], apiProducts: ['not-a-real-product'] })
    });
    const resBad = await ipc.invoke(CHANNEL, trusted, { credentialId: badProduct.credentialId, authScheme: 'bearer' });
    expect(resBad.ok).toBe(false);
    expect(resBad.reasonCode).toBe('invalid_product_scope');
    expect(env.registry.getCredential(badProduct.credentialId).authScheme).toBeNull();
    // Valid scheme globally but wrong for the credential's existing API product/capability.
    const resMismatch = await ipc.invoke(CHANNEL, trusted, { credentialId: legacy.credentialId, authScheme: 'x-api-key' });
    expect(resMismatch.ok).toBe(false);
    expect(resMismatch.reasonCode).toBe('auth_scheme_mismatch');
    expect(env.registry.getCredential(legacy.credentialId).authScheme).toBeNull();
  });

  it('does not allow cross-issuer or cross-product scope changes', async function () {
    env = createEnv();
    await env.service.initialize();
    const cap = catalog.getCapability('llm:openai.chat');
    const scope = scopeForCap(cap);
    const legacy = insertActiveCredential(env, { issuer: 'openai', scope: scope });
    const ipc = registerEnv(env);
    const trusted = { sender: 'trusted' };
    for (const extra of [
      { issuer: 'google-ai-studio' },
      { productScope: ['gemini-openai-chat'], apiProducts: ['gemini-openai-chat'] },
      { region: 'cn' },
      { workspaceId: 'ws-evil' }
    ]) {
      const res = await ipc.invoke(CHANNEL, trusted, Object.assign({ credentialId: legacy.credentialId, authScheme: 'bearer' }, extra));
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('unexpected_field');
    }
    const ok = await ipc.invoke(CHANNEL, trusted, { credentialId: legacy.credentialId, authScheme: 'bearer' });
    expect(ok.ok).toBe(true);
    const stored = env.registry.getCredential(legacy.credentialId);
    expect(stored.issuer).toBe('openai');
    expect(stored.scope).toEqual(scope);
    expect(env.registry.listBindings({ credentialId: legacy.credentialId }).length).toBe(0);
  });

  it('rejects migration when existing binding policy fails, with no partial update', async function () {
    env = createEnv();
    await env.service.initialize();
    const googleTts = catalog.getCapability('tts:google-gemini.content');
    expect(googleTts.authScheme).toBe('x-goog-api-key');
    // Empty product scope still allowed for historical rows; binding pins the capability.
    const scope = normalizeScope({ region: googleTts.requirements.regions[0] || 'global', workspaceId: null, accountType: 'payg', productScope: [], apiProducts: [] });
    const legacy = insertActiveCredential(env, { issuer: googleTts.issuer, scope: scope, secret: VIRTUAL_SECRET });
    expect(legacy.authScheme).toBeNull();
    const v = env.service.recordVerification({
      credentialId: legacy.credentialId, capabilityId: googleTts.capabilityId, result: 'passed', model: googleTts.models[0]
    });
    expect(v.ok).toBe(true);
    env.registry.bindConsumer({
      consumerId: googleTts.consumerId, capabilityId: googleTts.capabilityId, providerId: googleTts.providerId,
      credentialId: legacy.credentialId, issuer: googleTts.issuer, boundScope: scope
    });
    const ipc = registerEnv(env);
    const res = await ipc.invoke(CHANNEL, { sender: 'trusted' }, { credentialId: legacy.credentialId, authScheme: 'bearer' });
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('scope_mismatch');
    expect(res.scopeDetail && res.scopeDetail.field).toBe('api_product');
    const stored = env.registry.getCredential(legacy.credentialId);
    expect(stored.authScheme).toBeNull();
    expect(stored.scopeRevision).toBe(0);
    expect(stored.scopeFingerprint).toBe(legacy.scopeFingerprint);
    const ver = env.registry.getVerification(v.verification.verificationId);
    expect(ver.invalidatedAt).toBeNull();
    const bindings = env.registry.listBindings({ credentialId: legacy.credentialId });
    expect(bindings.length).toBe(1);
    expect(bindings[0].capabilityId).toBe(googleTts.capabilityId);
  });

  it('rejects plaintext secret fields and never returns secrets in IPC responses', async function () {
    env = createEnv();
    await env.service.initialize();
    const cap = catalog.getCapability('llm:openai.chat');
    const legacy = insertActiveCredential(env, { issuer: 'openai', scope: scopeForCap(cap), secret: VIRTUAL_SECRET });
    const ipc = registerEnv(env);
    const trusted = { sender: 'trusted' };
    for (const forbidden of [{ apiKey: 'x' }, { api_key: 'x' }, { secretValue: 'x' }, { authorization: 'Bearer x' }, { accessToken: 'x' }, { refreshToken: 'x' }]) {
      const res = await ipc.invoke(CHANNEL, trusted, Object.assign({ credentialId: legacy.credentialId, authScheme: 'bearer' }, forbidden));
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('plaintext_secret_not_allowed');
    }
    const unexpected = await ipc.invoke(CHANNEL, trusted, {
      credentialId: legacy.credentialId, authScheme: 'bearer', newSecret: VIRTUAL_SECRET
    });
    expect(unexpected.ok).toBe(false);
    expect(unexpected.reasonCode).toBe('unexpected_field');
    expect(env.registry.getCredential(legacy.credentialId).authScheme).toBeNull();
    const ok = await ipc.invoke(CHANNEL, trusted, { credentialId: legacy.credentialId, authScheme: 'bearer' });
    expect(ok.ok).toBe(true);
    expect(JSON.stringify(ok)).not.toContain(VIRTUAL_SECRET);
    expect(JSON.stringify(ok)).not.toMatch(/secretRef|secretValue|newSecret/);
    const list = await ipc.invoke('ai-credential:list', trusted, {});
    expect(list.ok).toBe(true);
    expect(JSON.stringify(list)).not.toContain(VIRTUAL_SECRET);
    expect(JSON.stringify(list)).not.toMatch(/secretRef|secretValue/);
  });

  it('keeps other ai-credential IPC channels working', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    const trusted = { sender: 'trusted' };
    const caps = await ipc.invoke('ai-capability:list', trusted, { pilotOnly: true });
    expect(caps.ok).toBe(true);
    expect(caps.capabilities.length).toBe(19);
    const created = await ipc.invoke('ai-credential:secret-input', trusted, {
      action: 'create', capabilityId: 'llm:openai.chat', newSecret: VIRTUAL_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }, label: 'regression'
    });
    expect(created.ok).toBe(true);
    const list = await ipc.invoke('ai-credential:list', trusted, {});
    expect(list.ok).toBe(true);
    expect(list.credentials.some(function (c) { return c.credentialId === created.credentialId; })).toBe(true);
    const st = await ipc.invoke('ai-credential:status', trusted, { consumerId: 'llm:openai', context: {} });
    expect(st.ok).toBe(true);
    expect(st.verificationState).toBe('unverified');
    const impact = await ipc.invoke('ai-credential:impact', trusted, { credentialId: created.credentialId, action: 'impact' });
    expect(impact.ok).toBe(true);
  });
});
