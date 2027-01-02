'use strict';

// Phase 3 · MiniMax M Plan (subscription) UI / IPC / Service / Policy wiring.
// Isolated temporary SQLite, in-memory secret backend, virtual clock, mocked IPC.
// Never touches real credentials, OS credential store, user databases or provider APIs.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const catalog = require('../electron/ai/capability-catalog');
const { evaluatePolicy } = require('../electron/ai/policy');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');

const ROOT = path.resolve(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

const CN_SECRET = 'sk-test-minimax-cn-subscription-0123456789abcdef';
const PAYG_SECRET = 'sk-test-minimax-cn-payg-0123456789abcdef';
const UNKNOWN_SECRET = 'sk-test-minimax-cn-unknown-0123456789abcdef';

const CAP_CN_HTTP = 'tts:minimax-native-cn.content';
const PROD_CN_HTTP = 'minimax-t2a-v2-cn';
const PROFILE_CN_HTTP = 'minimax-cn-t2a-v2-http-v1';
const CTX_CN_HTTP = { region: 'cn', endpointProfileId: PROFILE_CN_HTTP, endpointHost: 'api.minimax.cn' };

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

describe('MiniMax subscription UI / IPC / Service / Policy', function () {
  let env;
  afterEach(function () {
    if (env) { env.cleanup(); env = null; }
  });

  it('exposes subscription account type, region selectors and metadata-only update in index.html', function () {
    const html = read('index.html');

    // Account type options are generated dynamically from capability allowedAccountTypes（不得静态写死公共全集）。
    const adoptSel = html.match(/<select id="aiCredAdoptAccount">[\s\S]*?<\/select>/);
    expect(adoptSel).toBeTruthy();
    expect(adoptSel[0]).not.toContain('<option');

    const createSel = html.match(/<select id="aiCredCreateAccount">[\s\S]*?<\/select>/);
    expect(createSel).toBeTruthy();
    expect(createSel[0]).not.toContain('<option');

    expect(html).toContain('function _aiCredAllowedAccountTypesForCap');
    expect(html).toContain('function _aiCredAllowedAccountTypesForIssuer');
    expect(html).toContain('function _aiCredResolveAccountType');
    expect(html).toContain('function _aiCredFillAccountSelect');
    expect(html).toContain('function _aiCredSyncAccountForCap');
    expect(html).toContain("_aiCredSyncAccountForCap('aiCredAdoptCap', 'aiCredAdoptAccount')");
    expect(html).toContain("_aiCredSyncAccountForCap('aiCredCreateCap', 'aiCredCreateAccount')");
    expect(html).toContain("_aiCredFillAccountSelect('aiCredScopeAccount'");

    expect(html).toContain('id="aiCredAdoptRegion"');
    expect(html).toContain('id="aiCredCreateRegion"');
    expect(html).toContain('id="aiCredScopeCred"');
    expect(html).toContain('id="aiCredScopeAccount"');
    expect(html).toContain('id="aiCredScopeRegion"');
    expect(html).toContain('id="aiCredScopeConfirm"');
    expect(html).toContain('onclick="aiCredUpdateScope()"');

    const scopeAccountSel = html.match(/<select id="aiCredScopeAccount">[\s\S]*?<\/select>/);
    expect(scopeAccountSel).toBeTruthy();
    expect(scopeAccountSel[0]).not.toContain('<option');
    expect(html).not.toMatch(/<select id="aiCred(?:Adopt|Create|Scope)Account">[^<]*value="(?:payg|subscription|free|unknown)"/);

    // Region selection is derived from capability requirements.
    expect(html).toContain('function _aiCredFillRegion');
    expect(html).toContain('function _aiCredSyncRegionForCap');
    expect(html).toContain("_aiCredSyncRegionForCap('aiCredAdoptCap', 'aiCredAdoptRegion')");
    expect(html).toContain("_aiCredSyncRegionForCap('aiCredCreateCap', 'aiCredCreateRegion')");

    // Create/adopt payloads carry scope.region from the region select.
    expect(html).toContain("document.getElementById('aiCredAdoptRegion')");
    expect(html).toContain('adoptScope.region = regionEl.value');
    expect(html).toContain("document.getElementById('aiCredCreateRegion')");
    expect(html).toContain('createScope.region = regionEl.value');

    // Scope update is explicit (checkbox) and metadata-only (no secret fields).
    const updStart = html.indexOf('window.aiCredUpdateScope = function(){');
    const updEnd = html.indexOf('window.aiCredRotate = function(){', updStart);
    expect(updStart).toBeGreaterThan(0);
    expect(updEnd).toBeGreaterThan(updStart);
    const updSlice = html.slice(updStart, updEnd);
    expect(updSlice).toContain('aiCredScopeConfirm');
    expect(updSlice).toContain('confirmEl.checked');
    expect(updSlice).toContain('aiCredentialUpdateScope(');
    expect(updSlice.indexOf('confirmEl.checked')).toBeLessThan(updSlice.indexOf('aiCredentialUpdateScope('));
    expect(updSlice).not.toContain('newSecret');
    expect(updSlice).not.toContain('secretEl');
    expect(updSlice).not.toContain('apiKey');
  });

  it('keeps secret inputs cleared before IPC in create flow and exposes updateScope in Preload', async function () {
    const html = read('index.html');
    const createStart = html.indexOf('window.aiCredCreateSecret = function(){');
    const createEnd = html.indexOf('window.aiCredAdoptLegacy = function(){', createStart) > createStart
      ? html.indexOf('window.aiCredAdoptLegacy = function(){', createStart)
      : html.length;
    const createSlice = html.slice(createStart, createEnd);
    expect(createSlice.indexOf("secretEl.value = '';")).toBeLessThan(createSlice.indexOf('aiCredentialSecretInput('));

    const loaded = loadPreload();
    expect(loaded.exposed.api).toBeTruthy();
    expect(typeof loaded.api.aiCredentialUpdateScope).toBe('function');
    expect(loaded.api.ipcRenderer).toBeUndefined();
    const payload = { credentialId: 'cred_preload_test', scope: { accountType: 'subscription', region: 'cn' } };
    const out = await loaded.api.aiCredentialUpdateScope(payload);
    expect(out && out.ok).toBe(true);
    expect(loaded.calls.length).toBe(1);
    expect(loaded.calls[0].channel).toBe('ai-credential:update-scope');
    expect(loaded.calls[0].payload).toEqual(payload);
  });

  it('creates a MiniMax China subscription credential via IPC with region cn and passes policy', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    const ipc = registerEnv(env);
    expect(ipc.handlers.has('ai-credential:secret-input')).toBe(true);
    expect(ipc.handlers.has('ai-credential:update-scope')).toBe(true);
    expect(ipc.handlers.size).toBeGreaterThanOrEqual(12);

    const res = await ipc.invoke('ai-credential:secret-input', { sender: 'trusted' }, {
      action: 'create',
      capabilityId: CAP_CN_HTTP,
      newSecret: CN_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'subscription', region: 'cn' },
      label: 'minimax-m-plan'
    });
    expect(res.ok).toBe(true);
    expect(res.credentialId).toBeTruthy();
    expect(JSON.stringify(res)).not.toContain(CN_SECRET);

    const stored = env.registry.getCredential(res.credentialId);
    expect(stored).toBeTruthy();
    expect(stored.issuer).toBe('minimax-cn');
    expect(stored.status).toBe('active');
    expect(stored.scope).toMatchObject({ accountType: 'subscription', region: 'cn' });
    expect(stored.scope.apiProducts).toEqual([PROD_CN_HTTP]);
    expect(stored.scope.productScope).toEqual([PROD_CN_HTTP]);

    const bindings = env.registry.listBindings({ capabilityId: CAP_CN_HTTP });
    expect(bindings.length).toBe(1);
    expect(bindings[0].credentialRef.credentialId).toBe(res.credentialId);
    expect(bindings[0].boundScope).toMatchObject({ accountType: 'subscription', region: 'cn' });

    const status = env.service.consumerStatus({ capabilityId: CAP_CN_HTTP }, CTX_CN_HTTP);
    expect(status.ok).toBe(true);
    expect(status.blocking).toBe(false);

    const preview = env.service.preview({
      capabilityId: CAP_CN_HTTP,
      credentialRef: { credentialId: res.credentialId, issuer: 'minimax-cn' },
      context: CTX_CN_HTTP
    });
    expect(preview.ok).toBe(true);
    expect(preview.capability.endpointProfile.profileId).toBe(PROFILE_CN_HTTP);
    expect(JSON.stringify(preview)).not.toContain(CN_SECRET);

    // Mock secret persisted in memory backend; IPC never exposes it.
    const listed = await ipc.invoke('ai-credential:list', { sender: 'trusted' }, {});
    expect(listed.ok).toBe(true);
    expect(JSON.stringify(listed)).not.toContain(CN_SECRET);
    expect(listed.credentials.some(function (c) { return c.credentialId === res.credentialId; })).toBe(true);

    // Untrusted sender is rejected.
    const denied = await ipc.invoke('ai-credential:secret-input', { sender: 'evil' }, {
      action: 'create',
      capabilityId: CAP_CN_HTTP,
      newSecret: CN_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'subscription', region: 'cn' }
    });
    expect(denied.ok).toBe(false);
    expect(denied.reasonCode).toBe('unauthorized_sender');
  });

  it('rejects region, account type and legacy free mismatches for MiniMax China fail-closed', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();

    // Wrong region (global on China capability).
    const wrongRegion = await env.service.secretInput({
      action: 'create',
      capabilityId: CAP_CN_HTTP,
      newSecret: CN_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'subscription', region: 'global' }
    });
    expect(wrongRegion.ok).toBe(false);
    expect(wrongRegion.reasonCode).toBe('scope_mismatch');
    expect(wrongRegion.scopeDetail && wrongRegion.scopeDetail.field).toBe('region');

    // Unknown account type cannot satisfy MiniMax concrete-account requirement.
    const unknown = await env.service.secretInput({
      action: 'create',
      capabilityId: CAP_CN_HTTP,
      newSecret: CN_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'unknown', region: 'cn' }
    });
    expect(unknown.ok).toBe(false);
    expect(unknown.reasonCode).toBe('account_type_unconfirmed');
    expect(unknown.scopeDetail && unknown.scopeDetail.field).toBe('account_type');

    // Legacy UI free option keeps backend behavior (invalid account type in scope shape).
    const free = await env.service.secretInput({
      action: 'create',
      capabilityId: CAP_CN_HTTP,
      newSecret: CN_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'free', region: 'cn' }
    });
    expect(free.ok).toBe(false);
    expect(free.reasonCode).toBe('invalid_scope');

    // PAYG and cn-north remain accepted.
    const payg = await env.service.secretInput({
      action: 'create',
      capabilityId: CAP_CN_HTTP,
      newSecret: PAYG_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'cn' }
    });
    expect(payg.ok).toBe(true);
    const storedPayg = env.registry.getCredential(payg.credentialId);
    expect(storedPayg.scope).toMatchObject({ accountType: 'payg', region: 'cn' });
    const previewPayg = env.service.preview({
      capabilityId: CAP_CN_HTTP,
      credentialRef: { credentialId: payg.credentialId, issuer: 'minimax-cn' },
      context: CTX_CN_HTTP
    });
    expect(previewPayg.ok).toBe(true);

    const north = await env.service.secretInput({
      action: 'create',
      capabilityId: CAP_CN_HTTP,
      newSecret: PAYG_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'cn-north' }
    });
    expect(north.ok).toBe(true);
    expect(env.registry.getCredential(north.credentialId).scope).toMatchObject({ accountType: 'payg', region: 'cn-north' });
  });

  it('updates account type/region metadata via update-scope IPC without touching secret or version', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    const ipc = registerEnv(env);

    const payg = await env.service.secretInput({
      action: 'create',
      capabilityId: CAP_CN_HTTP,
      newSecret: PAYG_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'cn' }
    });
    expect(payg.ok).toBe(true);
    const credId = payg.credentialId;
    const backendKey = 'Rokit|ai-cred:' + credId + ':v1';
    const secretBefore = env.backend._map.get(backendKey);
    expect(secretBefore).toBe(PAYG_SECRET);

    const updated = await ipc.invoke('ai-credential:update-scope', { sender: 'trusted' }, {
      credentialId: credId,
      scope: { accountType: 'subscription' }
    });
    expect(updated.ok).toBe(true);
    expect(updated.scope).toMatchObject({ accountType: 'subscription', region: 'cn' });
    expect(updated.scopeRevision).toBe(1);
    expect(JSON.stringify(updated)).not.toContain(PAYG_SECRET);

    const after = env.registry.getCredential(credId);
    expect(after.scope).toMatchObject({ accountType: 'subscription', region: 'cn' });
    expect(after.credentialVersion).toBe(1);
    expect(after.activeSecretVersion).toBe(1);
    expect(env.backend._map.get(backendKey)).toBe(PAYG_SECRET);
    const bindingAfter = env.registry.listBindings({ credentialId: credId })[0];
    expect(bindingAfter.boundScope).toMatchObject({ accountType: 'subscription', region: 'cn' });
    expect(env.service.preview({
      capabilityId: CAP_CN_HTTP,
      credentialRef: { credentialId: credId, issuer: 'minimax-cn' },
      context: CTX_CN_HTTP
    }).ok).toBe(true);

    // Region change to disallowed global fails and leaves metadata unchanged.
    const badRegion = await ipc.invoke('ai-credential:update-scope', { sender: 'trusted' }, {
      credentialId: credId,
      scope: { region: 'global' }
    });
    expect(badRegion.ok).toBe(false);
    expect(badRegion.reasonCode).toBe('scope_mismatch');
    expect(badRegion.scopeDetail && badRegion.scopeDetail.field).toBe('region');
    expect(env.registry.getCredential(credId).scope).toMatchObject({ accountType: 'subscription', region: 'cn' });

    // Switching bound MiniMax credential back to unknown is rejected by policy.
    const badUnknown = await ipc.invoke('ai-credential:update-scope', { sender: 'trusted' }, {
      credentialId: credId,
      scope: { accountType: 'unknown' }
    });
    expect(badUnknown.ok).toBe(false);
    expect(badUnknown.reasonCode).toBe('account_type_unconfirmed');

    // Legacy free option is rejected as invalid scope.
    const badFree = await ipc.invoke('ai-credential:update-scope', { sender: 'trusted' }, {
      credentialId: credId,
      scope: { accountType: 'free' }
    });
    expect(badFree.ok).toBe(false);
    expect(badFree.reasonCode).toBe('invalid_scope');

    // Untrusted sender and plaintext secret field are rejected.
    const denied = await ipc.invoke('ai-credential:update-scope', { sender: 'evil' }, {
      credentialId: credId,
      scope: { accountType: 'payg' }
    });
    expect(denied.ok).toBe(false);
    expect(denied.reasonCode).toBe('unauthorized_sender');
    const plaintext = await ipc.invoke('ai-credential:update-scope', { sender: 'trusted' }, {
      credentialId: credId,
      scope: { accountType: 'payg' },
      apiKey: 'sk-should-not-be-accepted-123456'
    });
    expect(plaintext.ok).toBe(false);
    expect(plaintext.reasonCode).toBe('plaintext_secret_not_allowed');
  });

  it('provides a safe metadata-only path for an unbound unknown MiniMax credential', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();

    const cred = insertActiveCredential(env, {
      issuer: 'minimax-cn',
      authScheme: 'bearer',
      scope: {
        region: 'cn', workspaceId: null, accountType: 'unknown',
        productScope: [PROD_CN_HTTP], apiProducts: [PROD_CN_HTTP]
      },
      secret: UNKNOWN_SECRET
    });
    const credId = cred.credentialId;

    // Fail closed while still unknown.
    const before = env.service.preview({
      capabilityId: CAP_CN_HTTP,
      credentialRef: { credentialId: credId, issuer: 'minimax-cn' },
      context: CTX_CN_HTTP
    });
    expect(before.ok).toBe(false);
    expect(before.reasonCode).toBe('account_type_unconfirmed');

    // Explicit metadata update to subscription succeeds without touching secret or version.
    const updated = env.service.updateScope({ credentialId: credId, scope: { accountType: 'subscription' } });
    expect(updated.ok).toBe(true);
    expect(updated.scope).toMatchObject({ accountType: 'subscription', region: 'cn' });
    const after = env.registry.getCredential(credId);
    expect(after.credentialVersion).toBe(1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(UNKNOWN_SECRET);

    const preview = env.service.preview({
      capabilityId: CAP_CN_HTTP,
      credentialRef: { credentialId: credId, issuer: 'minimax-cn' },
      context: CTX_CN_HTTP
    });
    expect(preview.ok).toBe(true);
  });

  it('evaluates MiniMax China subscription/cn policy directly and fails closed on unknown/global', function () {
    const cap = catalog.getCapability(CAP_CN_HTTP);
    expect(cap).toBeTruthy();
    function cred(scopeOverrides) {
      return {
        credentialId: 'cred_policy_cn_1',
        issuer: 'minimax-cn',
        status: 'active',
        credentialVersion: 1,
        authScheme: 'bearer',
        scope: Object.assign({
          region: 'cn', workspaceId: null, accountType: 'subscription',
          productScope: [PROD_CN_HTTP], apiProducts: [PROD_CN_HTTP]
        }, scopeOverrides || {})
      };
    }
    const ref = { credentialId: 'cred_policy_cn_1', issuer: 'minimax-cn' };

    const ok = evaluatePolicy({ capability: cap, credential: cred(), credentialRef: ref, context: CTX_CN_HTTP });
    expect(ok.ok).toBe(true);

    const wrongRegion = evaluatePolicy({ capability: cap, credential: cred({ region: 'global' }), credentialRef: ref, context: CTX_CN_HTTP });
    expect(wrongRegion.ok).toBe(false);
    expect(wrongRegion.reasonCode).toBe('scope_mismatch');
    expect(wrongRegion.scopeDetail && wrongRegion.scopeDetail.field).toBe('region');

    const unknown = evaluatePolicy({ capability: cap, credential: cred({ accountType: 'unknown' }), credentialRef: ref, context: CTX_CN_HTTP });
    expect(unknown.ok).toBe(false);
    expect(unknown.reasonCode).toBe('account_type_unconfirmed');
    expect(unknown.scopeDetail && unknown.scopeDetail.field).toBe('account_type');

    const globalCap = catalog.getCapability('tts:minimax-native.content');
    const crossRegion = evaluatePolicy({
      capability: cap,
      credential: cred({ region: 'us-west', productScope: [PROD_CN_HTTP], apiProducts: [PROD_CN_HTTP] }),
      credentialRef: ref,
      context: CTX_CN_HTTP
    });
    expect(crossRegion.ok).toBe(false);
    expect(globalCap).toBeTruthy();
  });
});
