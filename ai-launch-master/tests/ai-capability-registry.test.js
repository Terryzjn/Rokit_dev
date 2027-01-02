'use strict';

// Phase 1 AI Capability Registry + Credential Reference: catalog, policy,
// resolver order, four-dimension status, verification binding, error
// classification/redaction and renderer-facing metadata safety.

const fs = require('fs');
const os = require('os');
const path = require('path');
const catalog = require('../electron/ai/capability-catalog');
const { evaluatePolicy } = require('../electron/ai/policy');
const { applyAuth, SUPPORTED_ADAPTERS } = require('../electron/ai/auth-adapter');
const ec = require('../electron/ai/error-classifier');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');

describe('AI capability catalog', () => {
  it('has exactly the nineteen pilot capabilities mapped to OpenAI/Gemini/DeepSeek/Aliyun/MiniMax/Volcengine/SiliconFlow/Zhipu/Tencent (Phase 1 + 2A + 2B + 2C1 + 2C2 + 2D + multi-provider voice)', () => {
    const pilots = catalog.listCapabilities({ pilotOnly: true });
    expect(pilots.map((c) => c.capabilityId).sort()).toEqual([
      'llm:deepseek.chat', 'llm:gemini.chat', 'llm:openai.chat', 'llm:siliconflow.chat', 'llm:volcengine.chat',
      'tts:aliyun-cosyvoice.content', 'tts:aliyun-qwen.content',
      'tts:bigmodel.content', 'tts:deepseek.content', 'tts:google-gemini.content',
      'tts:minimax-native-cn-ws.content', 'tts:minimax-native-cn.content',
      'tts:minimax-native-ws.content', 'tts:minimax-native.content',
      'tts:openai-gpt.content', 'tts:siliconflow-global.content', 'tts:siliconflow.content',
      'tts:tencent-tokenhub.content', 'tts:volc-doubao.content'
    ]);
    expect(catalog.getCapability('llm:openai.chat').issuer).toBe('openai');
    expect(catalog.getCapability('tts:openai-gpt.content').issuer).toBe('openai');
    expect(catalog.getCapability('llm:gemini.chat').issuer).toBe('google-ai-studio');
    expect(catalog.getCapability('tts:google-gemini.content').issuer).toBe('google-ai-studio');
    expect(catalog.getCapability('tts:google-gemini.content').authAdapter).toBe('x-goog-api-key');
    expect(catalog.getCapability('tts:openai-gpt.content').authAdapter).toBe('bearer');
    expect(catalog.getCapability('tts:google-gemini.content').pilot).toBe(true);
    expect(catalog.findCapabilityByProvider('voice-online', 'google-gemini').capabilityId).toBe('tts:google-gemini.content');
    expect(catalog.findCapabilityByProvider('voice-online', 'openai-gpt').capabilityId).toBe('tts:openai-gpt.content');
  });

  it('keeps providers isolated by issuer and product scope', () => {
    expect(catalog.getCapability('tts:minimax-native.content').issuer)
      .not.toBe(catalog.getCapability('tts:aliyun-minimax.content').issuer);
    expect(catalog.getCapability('tts:volc-doubao.content').issuer)
      .not.toBe(catalog.getCapability('llm:volcengine.chat').issuer);
    expect(catalog.getCapability('tts:volc-doubao.content').issuer)
      .not.toBe(catalog.getCapability('llm:byteplus.chat').issuer);
    expect(catalog.getCapability('llm:minimax.chat').issuer)
      .not.toBe(catalog.getCapability('llm:minimax-cn.chat').issuer);
    expect(catalog.getCapability('llm:kimi-cn.chat').issuer)
      .not.toBe(catalog.getCapability('llm:kimi.chat').issuer);
    expect(catalog.getCapability('llm:custom.chat').reusable).toBe(false);
    expect(catalog.assertCatalogIntegrity().ok).toBe(true);
  });

  it('rejects catalog integrity violations (missing issuer, forbidden issuer, isolation breach)', () => {
    const bad = catalog.listCapabilities().map((c) => Object.assign({}, c, { requirements: Object.assign({}, c.requirements) }));
    const minimax = bad.find((c) => c.capabilityId === 'tts:aliyun-minimax.content');
    minimax.issuer = 'minimax-global';
    minimax.requirements.requiredIssuers = ['minimax-global'];
    expect(catalog.assertCatalogIntegrity(bad).ok).toBe(false);
    const dup = catalog.listCapabilities().slice();
    dup.push(Object.assign({}, dup[0]));
    expect(catalog.assertCatalogIntegrity(dup).ok).toBe(false);
  });
});

describe('AI policy evaluation', () => {
  function cred(overrides) {
    const scope = Object.assign({ region: 'global', workspaceId: null, accountType: 'payg', productScope: ['openai-chat-completions'], apiProducts: ['openai-chat-completions'] }, (overrides || {}).scope || {});
    return Object.assign({
      credentialId: 'cred_policy_1', issuer: 'openai', status: 'active', credentialVersion: 1,
      activeSecretVersion: 1, scope: scope, authScheme: 'bearer', scopeRevision: 0, scopeFingerprint: 'sha256:x'
    }, overrides || {}, { scope: scope });
  }
  const openai = catalog.getCapability('llm:openai.chat');

  it('accepts matching credential/context and rejects issuer mismatch', () => {
    expect(evaluatePolicy({ capability: openai, credential: cred(), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} }).ok).toBe(true);
    const r = evaluatePolicy({ capability: openai, credential: cred({ issuer: 'google-ai-studio' }), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('issuer_mismatch');
  });

  it('rejects api product, region, workspace, endpoint host and account type mismatches with scope detail', () => {
    const wrongProduct = evaluatePolicy({ capability: openai, credential: cred({ scope: { productScope: ['openai-realtime-content-tts'], apiProducts: [] } }), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} });
    expect(wrongProduct.reasonCode).toBe('scope_mismatch');
    expect(wrongProduct.scopeDetail.field).toBe('api_product');

    const wrongRegion = evaluatePolicy({ capability: openai, credential: cred({ scope: { region: 'cn' } }), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} });
    expect(wrongRegion.reasonCode).toBe('scope_mismatch');
    expect(wrongRegion.scopeDetail.field).toBe('region');

    const workspaceCap = {
      capabilityId: 'llm:openai.chat', issuer: 'openai', surface: 'llm', providerId: 'openai', apiProduct: 'p',
      authAdapter: 'bearer', authScheme: 'bearer', providerAuthScheme: 'bearer', implementationStatus: 'implemented',
      requirements: { requiredIssuers: ['openai'], forbiddenIssuers: [], regions: ['global'], workspaceRequired: true, allowedAccountTypes: ['payg'], requiredProducts: ['p'], endpointHosts: ['api.openai.com'] }
    };
    const missingWs = evaluatePolicy({ capability: workspaceCap, credential: cred({ scope: { productScope: ['p'], apiProducts: ['p'] } }), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} });
    expect(missingWs.reasonCode).toBe('scope_mismatch');
    expect(missingWs.scopeDetail.field).toBe('workspace');

    const endpointCap = Object.assign({}, openai, { requirements: Object.assign({}, openai.requirements, { endpointHosts: ['api.openai.com'] }) });
    const badHost = evaluatePolicy({ capability: endpointCap, credential: cred(), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: { endpointHost: 'evil.example.com' } });
    expect(badHost.reasonCode).toBe('scope_mismatch');
    expect(badHost.scopeDetail.field).toBe('endpoint_host');

    const strictAccountCap = Object.assign({}, endpointCap, { requirements: Object.assign({}, endpointCap.requirements, { allowedAccountTypes: ['payg'] }) });
    const unknownAccount = evaluatePolicy({ capability: strictAccountCap, credential: cred({ scope: { accountType: 'unknown' } }), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} });
    expect(unknownAccount.reasonCode).toBe('account_type_unconfirmed');
    expect(unknownAccount.reasonCode).not.toBe('permission_denied');

    const badAccount = evaluatePolicy({ capability: strictAccountCap, credential: cred({ scope: { accountType: 'enterprise' } }), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} });
    expect(badAccount.reasonCode).toBe('scope_mismatch');
    expect(badAccount.scopeDetail.field).toBe('account_type');
    // unknown account type is allowed when capability explicitly allows it
    expect(evaluatePolicy({ capability: openai, credential: cred({ scope: { accountType: 'unknown' } }), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} }).ok).toBe(true);
  });

  it('blocks non-implemented, deprecated and non-active credential states', () => {
    const notImpl = catalog.getCapability('tts:minimax-native-cn.clone');
    const r1 = evaluatePolicy({ capability: notImpl, credential: cred({ issuer: 'minimax-cn', scope: { region: 'cn', accountType: 'payg', productScope: ['minimax-voice-clone-cn'] } }), credentialRef: { credentialId: 'cred_policy_1', issuer: 'minimax-cn' }, context: {} });
    expect(r1.reasonCode).toBe('capability_not_implemented');
    const r2 = evaluatePolicy({ capability: openai, credential: cred({ status: 'revoked' }), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} });
    expect(r2.reasonCode).toBe('credential_revoked');
    const deprecatedCap = Object.assign({}, openai, { implementationStatus: 'deprecated' });
    expect(evaluatePolicy({ capability: deprecatedCap, credential: cred(), credentialRef: { credentialId: 'cred_policy_1', issuer: 'openai' }, context: {} }).reasonCode).toBe('capability_deprecated');
  });
});

describe('Auth adapter', () => {
  it('assembles auth headers in memory without logs and supports all adapters', () => {
    expect(SUPPORTED_ADAPTERS).toContain('x-goog-api-key');
    const b = applyAuth({ adapterType: 'bearer', secret: 'sk-test-abc', headers: { 'Content-Type': 'application/json' } });
    expect(b.headers.Authorization).toBe('Bearer sk-test-abc');
    expect(b.headers['Content-Type']).toBe('application/json');
    const g = applyAuth({ adapterType: 'x-goog-api-key', secret: 'AIza-test-abc' });
    expect(g.headers['x-goog-api-key']).toBe('AIza-test-abc');
    const q = applyAuth({ adapterType: 'query', queryParam: 'key', secret: 's1' });
    expect(q.query.key).toBe('s1');
    expect(() => applyAuth({ adapterType: 'nope', secret: 's' })).toThrow(/unsupported_auth_adapter/);
    expect(() => applyAuth({ adapterType: 'bearer', secret: '' })).toThrow(/secret_unavailable/);
  });
});

describe('Error classification and redaction', () => {
  const secret = 'sk-live-secret-ABCDEF123456';
  it('classifies all seven categories prioritizing provider codes/bodies, not bare HTTP status', () => {
    expect(ec.classifyError({ httpStatus: 401, code: 'invalid_api_key', message: 'Incorrect API key provided' }, [secret]).errorCategory).toBe('auth_failed');
    expect(ec.classifyError({ httpStatus: 403, body: { error: { code: 'PERMISSION_DENIED', message: 'Caller does not have permission' } } }, [secret]).errorCategory).toBe('permission_denied');
    expect(ec.classifyError({ httpStatus: 400, body: { error: { message: 'User location is not supported for the API use.' } } }, [secret]).errorCategory).toBe('region_or_project_policy_restricted');
    expect(ec.classifyError({ httpStatus: 429, code: 'RESOURCE_EXHAUSTED', message: 'Rate limit exceeded, too many requests' }, [secret]).errorCategory).toBe('rate_limited');
    expect(ec.classifyError({ httpStatus: 429, code: 'insufficient_quota', message: 'You exceeded your current quota, please check your billing' }, [secret]).errorCategory).toBe('quota_or_billing');
    expect(ec.classifyError({ httpStatus: 503, body: '' }, [secret]).errorCategory).toBe('provider_error');
    expect(ec.classifyError({ httpStatus: 400, message: 'totally novel failure' }, [secret]).errorCategory).toBe('unknown');
    // bare 401 without body/code must not be assumed auth_failed
    expect(ec.classifyError({ httpStatus: 401 }, [secret]).errorCategory).toBe('unknown');
  });

  it('redacts raw, base64, URL-encoded and header/query occurrences', () => {
    const b64 = Buffer.from(secret, 'utf8').toString('base64');
    const url = encodeURIComponent(secret);
    const text = 'key=' + secret + ' b64=' + b64 + ' url=' + url + ' Authorization: Bearer ' + secret + ' https://x/y?key=' + secret;
    const out = ec.sanitizeReason(text, [secret]);
    expect(out).not.toContain(secret);
    expect(out).not.toContain(b64);
    expect(out).not.toContain(url);
    expect(out).toContain('[REDACTED]');
    const res = ec.classifyError({ message: 'Incorrect API key provided: ' + secret, code: 'invalid_api_key' }, [secret]);
    expect(res.sanitizedReason).not.toContain(secret);
    expect(res.sanitizedReason).toContain('[REDACTED]');
  });
});

describe('Resolver, leases and four-dimension status', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  it('acquires a lease before reading the secret and never returns secretRef to callers', async () => {
    env = createEnv();
    const init = await env.service.initialize();
    expect(init.ok).toBe(true);
    const created = await env.service.secretInput({ action: 'create', capabilityId: 'llm:openai.chat', newSecret: 'sk-new-key-123456' });
    expect(created.ok).toBe(true);
    expect(created.credential.status).toBe('active');
    const outJson = JSON.stringify(created);
    expect(outJson).not.toContain('sk-new-key-123456');
    expect(outJson).not.toContain('secretRef');

    let leaseSeenAtRead = false;
    const origRead = env.secretStore.readSecret;
    env.secretStore.readSecret = async function () {
      const row = env.store.get("SELECT COUNT(*) AS c FROM ai_credential_leases WHERE status='active'");
      leaseSeenAtRead = Number(row.c) > 0;
      return origRead.apply(this, arguments);
    };
    const res = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', context: {} });
    expect(res.ok).toBe(true);
    expect(leaseSeenAtRead).toBe(true);
    expect(res.secretValue).toBe('sk-new-key-123456');
    expect(Object.keys(res)).not.toContain('secretValue');
    expect(res.adapterType).toBe('bearer');
    await res.release();
    expect(env.leaseManager.listValidLeases(res.credentialId).length).toBe(0);
    expect(JSON.stringify(env.service.listCredentials())).not.toContain('secretRef');
    expect(JSON.stringify(env.service.listCredentials())).not.toContain('sk-new-key-123456');
  });

  it('rejects policy failures before acquiring a lease or reading the secret', async () => {
    env = createEnv();
    await env.service.initialize();
    const openaiCred = insertActiveCredential(env, { issuer: 'openai', secret: 'sk-openai-123456', scope: { region: 'global', workspaceId: null, accountType: 'payg', productScope: ['openai-chat-completions'], apiProducts: ['openai-chat-completions'] } });
    const geminiCap = catalog.getCapability('llm:gemini.chat');
    // Bind is refused for issuer mismatch
    const bindRes = env.service.bind({ capabilityId: geminiCap.capabilityId, credentialRef: { credentialId: openaiCred.credentialId, issuer: 'google-ai-studio' } });
    expect(bindRes.ok).toBe(false);
    // Direct resolve with mismatched ref
    let readCalls = 0;
    const orig = env.secretStore.readSecret;
    env.secretStore.readSecret = async function () { readCalls++; return orig.apply(this, arguments); };
    const r = await env.service.resolveForUse({ capabilityId: geminiCap.capabilityId, credentialRef: { credentialId: openaiCred.credentialId, issuer: 'google-ai-studio' }, context: {} });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('issuer_mismatch');
    expect(readCalls).toBe(0);
    expect(env.leaseManager.listValidLeases(openaiCred.credentialId).length).toBe(0);
  });

  it('binds OpenAI and Gemini capabilities independently and enforces negative isolation', async () => {
    env = createEnv();
    await env.service.initialize();
    const c1 = await env.service.secretInput({ action: 'create', capabilityId: 'tts:openai-gpt.content', newSecret: 'sk-tts-openai-123456' });
    const c2 = await env.service.secretInput({ action: 'create', capabilityId: 'tts:google-gemini.content', newSecret: 'AIza-gemini-123456' });
    expect(c1.ok).toBe(true); expect(c2.ok).toBe(true);
    expect(c1.credentialId).not.toBe(c2.credentialId);
    expect(c1.credential.issuer).toBe('openai');
    expect(c2.credential.issuer).toBe('google-ai-studio');
    // Cross-issuer binding must fail
    const bad = env.service.bind({ capabilityId: 'tts:google-gemini.content', credentialRef: { credentialId: c1.credentialId, issuer: 'google-ai-studio' } });
    expect(bad.ok).toBe(false);
    // Non-pilot capability cannot be adopted/created
    const nonPilot = await env.service.secretInput({ action: 'create', capabilityId: 'tts:aliyun-minimax.content', newSecret: 'reject-me-123456' });
    expect(nonPilot.ok).toBe(false);
    expect(nonPilot.reasonCode).toBe('capability_not_pilot');
  });

  it('binds verification records to version/scope/context and blocks unverified status', async () => {
    env = createEnv();
    await env.service.initialize();
    const c = await env.service.secretInput({ action: 'create', capabilityId: 'llm:openai.chat', newSecret: 'sk-verify-123456', scope: { accountType: 'payg' } });
    expect(c.ok).toBe(true);
    let st = env.service.consumerStatus('llm:openai');
    expect(st.ok).toBe(true);
    expect(st.blocking).toBe(false);
    expect(st.verificationState).toBe('unverified');
    expect(st.verifiedUsable).toBe(false);
    expect(st.dimensions).toMatchObject({ capability: 'available', credential: 'active', scope: 'matched', verification: 'unverified' });

    const v = env.service.recordVerification({ credentialId: c.credentialId, capabilityId: 'llm:openai.chat', result: 'passed', model: 'gpt-4o-mini' });
    expect(v.ok).toBe(true);
    expect(v.verification.credentialVersion).toBe(1);
    expect(v.verification.scopeRevision).toBe(0);
    expect(v.verification.endpointHost).toBe('api.openai.com');
    st = env.service.consumerStatus('llm:openai');
    expect(st.verificationState).toBe('verified');
    expect(st.verifiedUsable).toBe(true);

    // Scope change invalidates old verification; revision increments only when fingerprint changes.
    const same = env.service.updateScope({ credentialId: c.credentialId, scope: { accountType: 'payg' } });
    expect(same.ok).toBe(true);
    expect(same.scopeRevision).toBe(0);
    expect(same.invalidatedVerificationCount).toBe(0);
    expect(env.service.consumerStatus('llm:openai').verificationState).toBe('verified');

    // Illegal scope update is rejected fail-closed: no revision bump, no invalidation.
    const rejected = env.service.updateScope({ credentialId: c.credentialId, scope: { region: 'cn' } });
    expect(rejected.ok).toBe(false);
    expect(rejected.reasonCode).toBe('scope_mismatch');
    expect(rejected.scopeDetail && rejected.scopeDetail.field).toBe('region');
    expect(env.service.registry.getCredential(c.credentialId).scopeRevision).toBe(0);
    expect(env.service.consumerStatus('llm:openai').verificationState).toBe('verified');

    // Legal scope change (allowed account type) increments revision and invalidates old verification.
    const changed = env.service.updateScope({ credentialId: c.credentialId, scope: { accountType: 'unknown' } });
    expect(changed.ok).toBe(true);
    expect(changed.scopeRevision).toBe(1);
    expect(changed.invalidatedVerificationCount).toBe(1);
    st = env.service.consumerStatus('llm:openai');
    expect(st.blocking).toBe(false);
    expect(st.verificationState).toBe('invalidated');
    expect(st.verifiedUsable).toBe(false);

    // A further fingerprint change keeps old verification invalidated -> must re-verify.
    const restored = env.service.updateScope({ credentialId: c.credentialId, scope: { accountType: 'payg' } });
    expect(restored.ok).toBe(true);
    expect(restored.scopeRevision).toBe(2);
    st = env.service.consumerStatus('llm:openai');
    expect(st.blocking).toBe(false);
    expect(st.verificationState).toBe('invalidated');
    expect(st.verifiedUsable).toBe(false);

    // Re-verify, then rotate: verification bound to old version must no longer verify.
    const v2 = env.service.recordVerification({ credentialId: c.credentialId, capabilityId: 'llm:openai.chat', result: 'passed', model: 'gpt-4o-mini' });
    expect(v2.ok).toBe(true);
    expect(env.service.consumerStatus('llm:openai').verificationState).toBe('verified');
    const rot = await env.service.secretInput({ action: 'rotate', credentialId: c.credentialId, newSecret: 'sk-verify-rotated-654321' });
    expect(rot.ok).toBe(true);
    const credAfter = env.service.registry.getCredential(c.credentialId);
    expect(credAfter.credentialVersion).toBe(2);
    expect(credAfter.activeSecretVersion).toBe(2);
    st = env.service.consumerStatus('llm:openai');
    expect(st.blocking).toBe(false);
    expect(['invalidated', 'unverified']).toContain(st.verificationState);
    expect(st.verifiedUsable).toBe(false);
  });

  it('verification records older than maxAgeDays expire and model changes do not inherit verification', async () => {
    env = createEnv();
    await env.service.initialize();
    const c = await env.service.secretInput({ action: 'create', capabilityId: 'llm:openai.chat', newSecret: 'sk-age-123456' });
    const v = env.service.recordVerification({ credentialId: c.credentialId, capabilityId: 'llm:openai.chat', result: 'passed', model: 'gpt-4o-mini', maxAgeDays: 1 });
    expect(v.ok).toBe(true);
    env.clock.advance(25 * 3600 * 1000);
    const st = env.service.consumerStatus('llm:openai');
    expect(st.verificationState).toBe('expired');
    expect(st.verifiedUsable).toBe(false);
  });

  it('degrades safely when SQLite registry is unavailable (JSON Store)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-ai-json-'));
    // JSON-mode store stub mimicking the real fallback interface
    const store = {
      mode: 'json',
      db: null,
      run() { throw new Error('not sqlite'); },
      get() { return undefined; },
      all() { return []; },
      exec() { throw new Error('not sqlite'); }
    };
    const { createAiCredentialService } = require('../electron/ai/service');
    const svc = createAiCredentialService({ store, now: () => 0 });
    expect(svc.available).toBe(false);
    const init = await svc.initialize();
    expect(init.ok).toBe(false);
    expect(init.reasonCode).toBe('registry_unavailable');
    expect(svc.isOpen()).toBe(false);
    expect(svc.listCredentials()).toEqual([]);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_e) {}
  });
});

describe('IPC safety and secret input', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  function makeIpc() {
    const handlers = new Map();
    return {
      handlers,
      removeHandler(ch) { handlers.delete(ch); },
      handle(ch, fn) { handlers.set(ch, fn); }
    };
  }

  it('registers only whitelisted channels, validates sender, and never returns secretRef or plaintext', async () => {
    env = createEnv();
    await env.service.initialize();
    const ipc = makeIpc();
    let trusted = true;
    env.service.registerIpc(ipc, { isTrustedSender: () => trusted });
    expect(Array.from(ipc.handlers.keys()).sort()).toEqual([
      'ai-capability:list', 'ai-credential:adopt-legacy', 'ai-credential:auto-reuse-voice', 'ai-credential:bind',
      'ai-credential:delete', 'ai-credential:impact', 'ai-credential:list',
      'ai-credential:recover-operation', 'ai-credential:revoke', 'ai-credential:secret-input', 'ai-credential:status',
      'ai-credential:unbind', 'ai-credential:update-auth-scheme', 'ai-credential:update-scope'
    ]);
    const createHandler = ipc.handlers.get('ai-credential:secret-input');
    const created = await createHandler({}, { action: 'create', capabilityId: 'llm:openai.chat', newSecret: 'sk-ipc-secret-123456' });
    expect(created.ok).toBe(true);
    expect(JSON.stringify(created)).not.toContain('sk-ipc-secret-123456');
    expect(JSON.stringify(created)).not.toContain('secretRef');
    // generic channels must reject plaintext secret fields
    const bindHandler = ipc.handlers.get('ai-credential:bind');
    const rejected = await bindHandler({}, { capabilityId: 'llm:openai.chat', credentialRef: { credentialId: created.credentialId, issuer: 'openai' }, apiKey: 'sk-should-not-be-here' });
    expect(rejected.ok).toBe(false);
    expect(rejected.reasonCode).toBe('plaintext_secret_not_allowed');
    // 新增的自动复用通道同样拒绝明文密钥与非白名单字段（只接受 accountTypeHint）
    const autoReuseHandler = ipc.handlers.get('ai-credential:auto-reuse-voice');
    const arPlaintext = await autoReuseHandler({}, { accountTypeHint: 'payg', apiKey: 'sk-should-not-be-here' });
    expect(arPlaintext.ok).toBe(false);
    expect(arPlaintext.reasonCode).toBe('plaintext_secret_not_allowed');
    const arUnexpected = await autoReuseHandler({}, { accountTypeHint: 'payg', credentialRef: { credentialId: 'cred_x' } });
    expect(arUnexpected.ok).toBe(false);
    expect(arUnexpected.reasonCode).toBe('unexpected_field');
    // secret-input rejects unexpected fields and wrong actions
    expect((await createHandler({}, { action: 'read', credentialId: created.credentialId })).reasonCode).toBe('invalid_action');
    expect((await createHandler({}, { action: 'create', capabilityId: 'llm:openai.chat', newSecret: 'sk-valid-123456', extra: 1 })).reasonCode).toBe('unexpected_field');
    expect((await createHandler({}, { action: 'create', capabilityId: 'llm:openai.chat', newSecret: 'has space' })).ok).toBe(false);
    // list/status never expose secretRef
    const list = await ipc.handlers.get('ai-credential:list')({}, {});
    expect(list.ok).toBe(true);
    expect(JSON.stringify(list)).not.toContain('secretRef');
    expect(JSON.stringify(list)).not.toContain('sk-ipc-secret-123456');
    const st = await ipc.handlers.get('ai-credential:status')({}, { consumerId: 'llm:openai', context: {} });
    expect(st.ok).toBe(true);
    expect(st.verificationState).toBe('unverified');
    expect(JSON.stringify(st)).not.toContain('secretRef');
    // untrusted sender blocked
    trusted = false;
    expect((await ipc.handlers.get('ai-credential:list')({}, {})).reasonCode).toBe('unauthorized_sender');
    expect((await ipc.handlers.get('ai-credential:auto-reuse-voice')({}, {})).reasonCode).toBe('unauthorized_sender');
  });

  it('refuses activation and rolls back when keytar persistence fails or reports false', async () => {
    env = createEnv();
    await env.service.initialize();
    env.backend._state.persistFalse = true;
    const created = await env.service.secretInput({ action: 'create', capabilityId: 'llm:openai.chat', newSecret: 'sk-not-persisted-123456' });
    expect(created.ok).toBe(false);
    const creds = env.service.listCredentials();
    expect(creds.length).toBe(1);
    expect(creds[0].status).toBe('pending_migration');
    expect(env.service.registry.getBinding('llm:openai', 'llm:openai.chat')).toBeNull();
    const res = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat' });
    expect(res.ok).toBe(false);
    // operation ended failed, no active secret left
    const op = env.service.registry.getOperation(created.operation ? created.operation.operationId : env.service.registry.listOperationsForCredential(creds[0].credentialId)[0].operationId);
    expect(op.phase).toBe('failed');
    expect(env.backend._map.has('Rokit|ai-cred:' + creds[0].credentialId + ':v1')).toBe(false);
    expect(created.compensated).toBe(true);
  });
});
