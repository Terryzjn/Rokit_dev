'use strict';

// Phase 2C2 Volcengine Ark LLM + Doubao Seed TTS 3.0 capability/credential
// integration tests.
// Isolated SQLite, in-memory credential/legacy backends, mocked HTTP transport
// and mocked fetch/WebSocket, virtual clock. Never touches real credentials,
// keytar, network or Volcengine APIs.

const fs = require('fs');
const path = require('path');
const catalog = require('../electron/ai/capability-catalog');
const { evaluatePolicy } = require('../electron/ai/policy');
const { normalizeScope, computeScopeFingerprint } = require('../electron/ai/registry');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const credentials = require('../electron/voice/credentials');
const doubao = require('../electron/voice/providers/doubao-tts');
const onlineCatalog = require('../electron/voice/online-catalog');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const llm = require('../electron/llm');
const secretsModule = require('../electron/secrets');
const fx = require('./helpers/voice-expansion-fixtures');
const p2 = require('./helpers/voice-phase2b-fixtures');

const ARK_SECRET = 'sk-test-volcengine-ark-phase2c2-0123456789abcdef';
const DOUBAO_SECRET = 'sk-test-volc-doubao-phase2c2-9876543210fedcba';
const LEGACY_LLM_KEY = 'legacy-llm-key-mock-phase2c2';
const LEGACY_DOUBAO_KEY = 'legacy-doubao-key-mock-phase2c2';

const CAP_LLM = 'llm:volcengine.chat';
const CAP_TTS = 'tts:volc-doubao.content';
const CAP_WS = 'tts:volc-doubao-ws.content';
const CAP_BIDI = 'tts:volc-doubao-bidi.content';

const PROFILE_LLM = 'volcengine-ark-chat-v3';
const PROFILE_TTS = 'volc-doubao-seed-tts-3-http-v1';
const PROFILE_WS = 'volc-doubao-tts-v3-ws-v1';
const PROFILE_BIDI = 'volc-doubao-tts-v3-bidi-v1';

const PROD_LLM = 'ark-chat';
const PROD_TTS = 'doubao-seed-tts-3';
const PROD_WS = 'doubao-seed-tts-2-ws';
const PROD_BIDI = 'doubao-seed-tts-2-bidi';

function makeDoubaoJsonl(chunks) {
  const lines = chunks.map(function (c) { return JSON.stringify({ audio: c.toString('base64') }); });
  lines.push('[DONE]');
  return Buffer.from(lines.join('\n'), 'utf8');
}

function makeDoubaoResponse() {
  const mp3 = p2.makeMp3(6, 5);
  const half = Math.floor(mp3.length / 2);
  const body = makeDoubaoJsonl([mp3.subarray(0, half), mp3.subarray(half)]);
  return {
    statusCode: 200,
    headers: { 'content-type': 'application/x-ndjson' },
    body: body,
    url: 'https://voice.cn-beijing.volces.com/api/v3/text-to-speech/multi_female_tuanzi_v3_uranus_bigtts/streaming',
    attempts: 1
  };
}

function makeMockHttp(state) {
  const st = state || {};
  st.calls = st.calls || [];
  return {
    calls: st.calls,
    request: async function (opts) {
      st.calls.push(opts);
      if (st.error) throw st.error;
      return st.response || makeDoubaoResponse();
    },
    downloadAudio: async function () { throw new Error('Phase 2C2 TTS tests do not expect a download'); }
  };
}

function makeTts(env, options) {
  const o = options || {};
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const http = o.http || makeMockHttp({});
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

describe('Phase 2C2 Volcengine · A Catalog, endpoint profiles and isolation metadata', function () {
  it('models isolated Ark LLM and Doubao HTTP pilot capabilities plus non-pilot WS targets', function () {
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

    const llmCap = catalog.getCapability(CAP_LLM);
    expect(llmCap).toMatchObject({
      issuer: 'volcengine-ark', surface: 'llm', consumerId: 'llm:volcengine',
      providerId: 'volcengine', apiProduct: PROD_LLM,
      authAdapter: 'bearer', authScheme: 'bearer',
      implementationStatus: 'implemented', pilot: true, reusable: false
    });
    expect(llmCap.requirements.regions).toEqual(['cn']);
    expect(llmCap.requirements.endpointHosts).toEqual(['ark.cn-beijing.volces.com']);
    expect(llmCap.requirements.forbiddenIssuers).toEqual(['volcengine-doubao-voice', 'byteplus-ark']);
    expect(llmCap.endpointProfile).toMatchObject({
      profileId: PROFILE_LLM, protocol: 'https', transport: 'http', method: 'POST',
      hostByRegion: { cn: 'ark.cn-beijing.volces.com' },
      path: '/api/v3/chat/completions', regionScoped: true, workspaceScoped: false, confirmed: true
    });

    const ttsCap = catalog.getCapability(CAP_TTS);
    expect(ttsCap).toMatchObject({
      issuer: 'volcengine-doubao-voice', surface: 'voice-online', consumerId: 'voice:volc-doubao',
      providerId: 'volc-doubao', apiProduct: PROD_TTS,
      authAdapter: 'x-api-key', authScheme: 'x-api-key',
      implementationStatus: 'implemented', pilot: true, reusable: false
    });
    expect(ttsCap.requirements.regions).toEqual(['cn-beijing']);
    expect(ttsCap.requirements.endpointHosts).toEqual(['voice.cn-beijing.volces.com']);
    expect(ttsCap.requirements.forbiddenIssuers).toEqual(['volcengine-ark', 'byteplus-ark']);
    expect(ttsCap.endpointProfile).toMatchObject({
      profileId: PROFILE_TTS, protocol: 'https', transport: 'http', method: 'POST',
      hostByRegion: { 'cn-beijing': 'voice.cn-beijing.volces.com' },
      regionScoped: true, workspaceScoped: false, confirmed: true
    });

    // Provider module metadata agrees with the catalog.
    expect(doubao.ISSUER).toBe('volcengine-doubao-voice');
    expect(doubao.API_PRODUCT).toBe(PROD_TTS);
    expect(doubao.AUTH_SCHEME).toBe('x-api-key');
    expect(doubao.ENDPOINT_PROFILE.profileId).toBe(PROFILE_TTS);

    const wsCap = catalog.getCapability(CAP_WS);
    const bidiCap = catalog.getCapability(CAP_BIDI);
    expect(wsCap).toMatchObject({
      issuer: 'volcengine-doubao-voice', apiProduct: PROD_WS,
      authAdapter: 'x-api-key', authScheme: 'x-api-key',
      implementationStatus: 'not_implemented', pilot: false, reusable: false
    });
    expect(wsCap.requirements.resourceIdRequired).toBe(true);
    expect(wsCap.requirements.resourceIds).toEqual(['seed-tts-2.0', 'seed-icl-2.0']);
    expect(wsCap.endpointProfile).toMatchObject({
      profileId: PROFILE_WS, protocol: 'wss', transport: 'websocket',
      hostByRegion: { 'cn-beijing': 'openspeech.bytedance.com' },
      path: '/api/v3/tts/unidirectional/stream', confirmed: true
    });
    expect(bidiCap).toMatchObject({
      issuer: 'volcengine-doubao-voice', apiProduct: PROD_BIDI,
      implementationStatus: 'not_implemented', pilot: false, reusable: false
    });
    expect(bidiCap.endpointProfile).toMatchObject({
      profileId: PROFILE_BIDI, protocol: 'wss', transport: 'websocket',
      path: '/api/v3/tts/bidirection', confirmed: true
    });

    // Strict issuer/apiProduct separation between Ark LLM and Doubao voice.
    expect(llmCap.issuer).not.toBe(ttsCap.issuer);
    expect(llmCap.issuer).not.toBe(wsCap.issuer);
    expect(llmCap.issuer).not.toBe(bidiCap.issuer);
    expect(llmCap.issuer).not.toBe(catalog.getCapability('llm:byteplus.chat').issuer);
    expect(PROD_LLM).not.toBe(PROD_TTS);
    expect(PROD_TTS).not.toBe(PROD_WS);
    expect(catalog.findCapabilityByProvider('voice-online', 'volc-doubao').capabilityId).toBe(CAP_TTS);
    expect(catalog.findCapabilityByProvider('llm', 'volcengine').capabilityId).toBe(CAP_LLM);
    expect(onlineCatalog.createOnlineVoiceCatalog().listProviders().some(function (p) { return p.id === 'volc-doubao'; })).toBe(true);
  });
});

describe('Phase 2C2 Volcengine · B Ark LLM explicit credentialRef pilot', function () {
  let env;
  let originalFetch;
  let getApiKeySpy;
  beforeEach(function () {
    originalFetch = globalThis.fetch;
    getApiKeySpy = vi.spyOn(secretsModule, 'getApiKey').mockResolvedValue(LEGACY_LLM_KEY);
  });
  afterEach(function () {
    llm.setAiCredentialService(null);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  it('resolves volcengine-ark credential via lease, sends Bearer to Ark endpoint, and fails closed on revoke/malformed/wrong issuer', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const envCred = env;
    const created = await createCred(env, {
      capabilityId: CAP_LLM,
      secret: ARK_SECRET,
      scope: { region: 'cn', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    expect(created.credential.issuer).toBe('volcengine-ark');
    llm.setAiCredentialService(envCred.service);

    let leasesDuringFetch = [];
    const fetchMock = vi.fn(async function (url, init) {
      leasesDuringFetch = envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso());
      expect(String(url)).toBe('https://ark.cn-beijing.volces.com/api/v3/chat/completions');
      expect(init.headers.Authorization).toBe('Bearer ' + ARK_SECRET);
      return {
        ok: true,
        status: 200,
        json: async function () {
          return { model: 'doubao-seed-2-2-turbo-261215', choices: [{ message: { content: 'ark-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;

    const result = await llm.chatCompleteDetailed({
      provider: 'volcengine',
      base_url: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seed-2-2-turbo-261215',
      credentialRefs: { volcengine: { credentialId: created.credentialId, issuer: 'volcengine-ark' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });

    expect(result.ok).toBe(true);
    expect(result.response.content).toBe('ark-ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(leasesDuringFetch.length).toBe(1);
    expect(envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso()).length).toBe(0);
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(ARK_SECRET);

    // Malformed explicit ref fails closed before any request or legacy fallback.
    const callsBefore = fetchMock.mock.calls.length;
    const malformed = await llm.chatCompleteDetailed({
      provider: 'volcengine',
      base_url: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seed-2-2-turbo-261215',
      credentialRefs: { volcengine: { credentialId: created.credentialId } }
    }, { messages: [{ role: 'user', content: 'bad' }] });
    expect(malformed.ok).toBe(false);
    expect(malformed.reasonCode).toBe('invalid_credential_ref');
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(getApiKeySpy).not.toHaveBeenCalled();

    // Wrong issuer fails closed without touching legacy key.
    const wrongIssuer = await llm.chatCompleteDetailed({
      provider: 'volcengine',
      base_url: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seed-2-2-turbo-261215',
      credentialRefs: { volcengine: { credentialId: created.credentialId, issuer: 'volcengine-doubao-voice' } }
    }, { messages: [{ role: 'user', content: 'wrong' }] });
    expect(wrongIssuer.ok).toBe(false);
    expect(wrongIssuer.error.type).toBe('credential_unavailable');
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(getApiKeySpy).not.toHaveBeenCalled();

    // Revoked credential fails closed before fetch.
    const rv = await envCred.service.revoke({ credentialId: created.credentialId });
    expect(rv.ok).toBe(true);
    const revoked = await llm.chatCompleteDetailed({
      provider: 'volcengine',
      base_url: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seed-2-2-turbo-261215',
      credentialRefs: { volcengine: { credentialId: created.credentialId, issuer: 'volcengine-ark' } }
    }, { messages: [{ role: 'user', content: 'revoked' }] });
    expect(revoked.ok).toBe(false);
    expect(revoked.error.type).toBe('credential_unavailable');
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(JSON.stringify(revoked)).not.toContain(ARK_SECRET);
  });

  it('keeps legacy path when no explicit credentialRef is supplied', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    llm.setAiCredentialService(env.service);
    const fetchMock = vi.fn(async function () {
      return {
        ok: true,
        status: 200,
        json: async function () {
          return { model: 'doubao-seed-2-2-turbo-261215', choices: [{ message: { content: 'legacy-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;
    const result = await llm.chatCompleteDetailed({
      provider: 'volcengine',
      base_url: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seed-2-2-turbo-261215'
    }, { messages: [{ role: 'user', content: 'legacy' }] });
    expect(result.ok).toBe(true);
    expect(result.response.content).toBe('legacy-ok');
    expect(getApiKeySpy).toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(LEGACY_LLM_KEY);
  });
});

describe('Phase 2C2 Volcengine · C Doubao Seed TTS 3.0 HTTP pilot', function () {
  let env;
  afterEach(function () {
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  it('rejects plaintext apiKey, resolves credentialRef via lease, sends X-Api-Key and JSONL request, and releases lease', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    const config = fx.doubaoConfig();

    const plain = await made.tts.saveProvider('volc-doubao', { config: config, apiKey: DOUBAO_SECRET });
    expect(plain.ok).toBe(false);
    expect(plain.reasonCode).toBe('secure_input_required');
    expect(await made.legacyCredStore.getApiKey('volc-doubao')).toBe(null);
    expect(JSON.stringify(plain)).not.toContain(DOUBAO_SECRET);

    const saved = await made.tts.saveProvider('volc-doubao', { config: config });
    expect(saved.ok).toBe(true);

    const created = await createCred(env, {
      capabilityId: CAP_TTS,
      secret: DOUBAO_SECRET,
      scope: { region: 'cn-beijing', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    expect(created.credential.issuer).toBe('volcengine-doubao-voice');

    const refRes = made.tts.setCredentialRef('volc-doubao', { credentialId: created.credentialId, issuer: 'volcengine-doubao-voice' });
    expect(refRes.ok).toBe(true);

    const status = await made.tts.getProviderStatus('volc-doubao');
    expect(status.pilot).toBe(true);
    expect(status.credentialRef).toEqual({ credentialId: created.credentialId, issuer: 'volcengine-doubao-voice' });
    expect(status.aiCredential && status.aiCredential.ok).toBe(true);
    expect(status.aiCredential.blocking).toBe(false);
    expect(status.ready).toBe(true);
    expect(JSON.stringify(status)).not.toContain(DOUBAO_SECRET);

    let leasesDuringRequest = [];
    const origRequest = made.http.request;
    made.http.request = async function (opts) {
      leasesDuringRequest = env.leaseManager.listValidLeases(created.credentialId, env.clock.iso());
      return origRequest.call(made.http, opts);
    };

    const out = await made.tts.generateLegacy({ engineId: 'volc-doubao', payload: { text: '火山豆包语音测试' } });
    expect(out.ok).toBe(true);
    expect(out.audioBytes).toBeGreaterThan(0);
    expect(out.audioBase64 && out.audioBase64.length).toBeGreaterThan(0);
    expect(made.http.calls.length).toBe(1);
    const req = made.http.calls[0];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('https://voice.cn-beijing.volces.com/api/v3/text-to-speech/multi_female_tuanzi_v3_uranus_bigtts/streaming');
    expect(req.headers['X-Api-Key']).toBe(DOUBAO_SECRET);
    expect(req.headers.Authorization).toBeUndefined();
    expect(JSON.parse(req.body.toString('utf8')).text).toBe('火山豆包语音测试');
    expect(leasesDuringRequest.length).toBe(1);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(await made.legacyCredStore.getApiKey('volc-doubao')).toBe(null);
    expect(JSON.stringify(out)).not.toContain(DOUBAO_SECRET);
    expect(JSON.stringify(await made.tts.getProviderStatus('volc-doubao'))).not.toContain(DOUBAO_SECRET);
  });

  it('fails closed on revoked credential, malformed ref and scope/issuer mismatch without legacy fallback or HTTP call', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    await made.tts.saveProvider('volc-doubao', { config: fx.doubaoConfig() });
    await made.legacyCredStore.setApiKey('volc-doubao', LEGACY_DOUBAO_KEY);

    const created = await createCred(env, {
      capabilityId: CAP_TTS,
      secret: DOUBAO_SECRET,
      scope: { region: 'cn-beijing', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'volcengine-doubao-voice' };
    expect(made.tts.setCredentialRef('volc-doubao', ref).ok).toBe(true);

    const rv = await env.service.revoke({ credentialId: created.credentialId });
    expect(rv.ok).toBe(true);
    const revoked = await made.tts.generateLegacy({ engineId: 'volc-doubao', payload: { text: 'revoked' } });
    expect(revoked.ok).toBe(false);
    expect(String(revoked.providerCode || '')).toContain('credential_');
    expect(made.http.calls.length).toBe(0);
    expect(JSON.stringify(revoked)).not.toContain(DOUBAO_SECRET);
    expect(JSON.stringify(revoked)).not.toContain(LEGACY_DOUBAO_KEY);

    // Malformed persisted explicit ref must fail closed, never consult legacy slot.
    writeTtsCredentialRef(env, 'volc-doubao', { credentialId: '' });
    const malformed = await made.tts.generateLegacy({ engineId: 'volc-doubao', payload: { text: 'malformed' } });
    expect(malformed.ok).toBe(false);
    expect(malformed.providerCode).toBe('invalid_credential_ref');
    expect(made.http.calls.length).toBe(0);

    // Wrong issuer explicit ref for a fresh credential fails closed.
    const created2 = await createCred(env, {
      capabilityId: CAP_TTS,
      secret: DOUBAO_SECRET,
      scope: { region: 'cn-beijing', accountType: 'payg' }
    });
    expect(created2.ok).toBe(true);
    writeTtsCredentialRef(env, 'volc-doubao', { credentialId: created2.credentialId, issuer: 'volcengine-ark' });
    const wrongIssuer = await made.tts.generateLegacy({ engineId: 'volc-doubao', payload: { text: 'issuer' } });
    expect(wrongIssuer.ok).toBe(false);
    expect(String(wrongIssuer.providerCode || '')).toContain('issuer');
    expect(made.http.calls.length).toBe(0);

    // Scope region mismatch (credential wrong region) fails closed by policy.
    const wrongScopeCred = insertActiveCredential(env, {
      issuer: 'volcengine-doubao-voice',
      secret: DOUBAO_SECRET,
      scope: {
        region: 'cn', workspaceId: null, accountType: 'payg',
        resourceId: null, productScope: [PROD_TTS], apiProducts: [PROD_TTS]
      }
    });
    writeTtsCredentialRef(env, 'volc-doubao', { credentialId: wrongScopeCred.credentialId, issuer: 'volcengine-doubao-voice' });
    const wrongScope = await made.tts.generateLegacy({ engineId: 'volc-doubao', payload: { text: 'scope' } });
    expect(wrongScope.ok).toBe(false);
    expect(String(wrongScope.providerCode || '')).toContain('scope');
    expect(made.http.calls.length).toBe(0);
  });
});

describe('Phase 2C2 Volcengine · D Cross-domain isolation, Resource ID and verification invalidation', function () {
  let env;
  afterEach(function () {
    if (env) { env.cleanup(); env = null; }
  });

  it('never resolves an Ark credential for Doubao voice or a Doubao credential for Ark LLM', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    const ark = await createCred(env, {
      capabilityId: CAP_LLM,
      secret: ARK_SECRET,
      scope: { region: 'cn', accountType: 'payg' }
    });
    expect(ark.ok).toBe(true);
    const tts = await createCred(env, {
      capabilityId: CAP_TTS,
      secret: DOUBAO_SECRET,
      scope: { region: 'cn-beijing', accountType: 'payg' }
    });
    expect(tts.ok).toBe(true);

    const arkForTts = env.service.preview({
      capabilityId: CAP_TTS,
      credentialRef: { credentialId: ark.credentialId, issuer: 'volcengine-doubao-voice' },
      context: { region: 'cn-beijing', endpointHost: 'voice.cn-beijing.volces.com', endpointProfileId: PROFILE_TTS }
    });
    expect(arkForTts.ok).toBe(false);

    const ttsForArk = env.service.preview({
      capabilityId: CAP_LLM,
      credentialRef: { credentialId: tts.credentialId, issuer: 'volcengine-ark' },
      context: { region: 'cn', endpointHost: 'ark.cn-beijing.volces.com', endpointProfileId: PROFILE_LLM }
    });
    expect(ttsForArk.ok).toBe(false);

    const crossPreview = env.service.preview({
      capabilityId: CAP_LLM,
      credentialRef: { credentialId: tts.credentialId, issuer: 'volcengine-doubao-voice' },
      context: { region: 'cn', endpointHost: 'ark.cn-beijing.volces.com' }
    });
    expect(crossPreview.ok).toBe(false);
    expect(crossPreview.reasonCode).toBe('issuer_mismatch');

    const wrongCreate = await createCred(env, {
      capabilityId: CAP_LLM,
      secret: ARK_SECRET,
      scope: { region: 'cn', accountType: 'payg' },
      issuer: 'volcengine-doubao-voice'
    });
    expect(wrongCreate.ok).toBe(false);
    expect(wrongCreate.reasonCode).toBe('issuer_mismatch');
  });

  it('keeps WS unidirectional/bidirectional non-pilot and validates Resource ID scope semantics fail closed', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();

    for (const cap of [CAP_WS, CAP_BIDI]) {
      const res = await createCred(env, {
        capabilityId: cap,
        secret: 'sk-test-ws-not-implemented-0123456789',
        scope: { region: 'cn-beijing', accountType: 'payg', resourceId: 'seed-tts-2.0' }
      });
      expect(res.ok).toBe(false);
      expect(res.reasonCode).toBe('capability_not_pilot');
    }

    // Resource ID participates in normalized scope/fingerprint; absent/null
    // preserves the legacy fingerprint shape.
    const base = { region: 'cn', workspaceId: null, accountType: 'payg', productScope: ['ark-chat'], apiProducts: ['ark-chat'] };
    expect(computeScopeFingerprint('volcengine-ark', Object.assign({}, base, { resourceId: null })))
      .toBe(computeScopeFingerprint('volcengine-ark', base));
    const withRes = Object.assign({}, base, { resourceId: '  seed-tts-2.0  ' });
    expect(normalizeScope(withRes).resourceId).toBe('seed-tts-2.0');
    expect(computeScopeFingerprint('volcengine-ark', withRes))
      .not.toBe(computeScopeFingerprint('volcengine-ark', base));

    // Declaring resourceId on a capability that does not use it is rejected.
    const llmWithRes = await createCred(env, {
      capabilityId: CAP_LLM,
      secret: ARK_SECRET,
      scope: { region: 'cn', accountType: 'payg', resourceId: 'seed-tts-2.0' }
    });
    expect(llmWithRes.ok).toBe(false);
    expect(llmWithRes.reasonCode).toBe('scope_mismatch');
    expect(llmWithRes.scopeDetail && llmWithRes.scopeDetail.field).toBe('resource_id');

    // Direct policy evaluation of WS resourceId rules. Policy now trusts only
    // the built-in catalog for the Pilot gate, so base the capability identity
    // on a real implemented Pilot entry while augmenting its requirements with
    // the WS resourceId constraints under test.
    const pilotBase = catalog.getCapability('tts:volc-doubao.content');
    const wsPolicyCap = Object.assign({}, pilotBase, {
      apiProduct: PROD_WS,
      authScheme: 'x-api-key',
      providerAuthScheme: 'x-api-key',
      reusable: false,
      requirements: Object.assign({}, pilotBase.requirements, {
        requiredProducts: [PROD_WS],
        resourceIdRequired: true,
        resourceIds: ['seed-tts-2.0', 'seed-icl-2.0'],
        endpointHosts: ['openspeech.bytedance.com']
      })
    });
    function wsCred(resourceId) {
      return {
        status: 'active', issuer: 'volcengine-doubao-voice', authScheme: 'x-api-key',
        scope: { region: 'cn-beijing', accountType: 'payg', resourceId: resourceId === undefined ? null : resourceId, productScope: [PROD_WS], apiProducts: [PROD_WS] }
      };
    }
    expect(evaluatePolicy({ capability: wsPolicyCap, credential: wsCred('seed-tts-2.0'), context: { region: 'cn-beijing', resourceId: 'seed-tts-2.0' } }).ok).toBe(true);
    const missingRes = evaluatePolicy({ capability: wsPolicyCap, credential: wsCred(null), context: { region: 'cn-beijing' } });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.scopeDetail.field).toBe('resource_id');
    const wrongRes = evaluatePolicy({ capability: wsPolicyCap, credential: wsCred('seed-tts-2.0'), context: { region: 'cn-beijing', resourceId: 'seed-icl-2.0' } });
    expect(wrongRes.ok).toBe(false);
    expect(wrongRes.scopeDetail.field).toBe('resource_id');
    const notAllowed = evaluatePolicy({ capability: wsPolicyCap, credential: wsCred('old-resource'), context: { region: 'cn-beijing' } });
    expect(notAllowed.ok).toBe(false);
    expect(notAllowed.scopeDetail.field).toBe('resource_id');

    // Coordinator rejects malformed resourceId scope types.
    const ark = await createCred(env, {
      capabilityId: CAP_LLM,
      secret: ARK_SECRET,
      scope: { region: 'cn', accountType: 'payg' }
    });
    expect(ark.ok).toBe(true);
    const badShape = env.service.updateScope({ credentialId: ark.credentialId, scope: { resourceId: 123 } });
    expect(badShape.ok).toBe(false);
    expect(badShape.reasonCode).toBe('invalid_scope');
  });

  it('invalidates VerificationRecord when scope fingerprint changes and requires current fingerprint for resolution', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    const created = await createCred(env, {
      capabilityId: CAP_LLM,
      secret: ARK_SECRET,
      scope: { region: 'cn', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'volcengine-ark' };
    const ver = env.service.recordVerification({
      credentialId: created.credentialId,
      capabilityId: CAP_LLM,
      result: 'passed',
      model: 'doubao-seed-2-2-turbo-261215'
    });
    expect(ver.ok).toBe(true);
    expect(env.service.registry.listVerifications(created.credentialId).length).toBe(1);

    const updated = env.service.updateScope({ credentialId: created.credentialId, scope: { accountType: 'unknown' } });
    expect(updated.ok).toBe(true);
    expect(updated.scopeRevision).toBe(1);
    expect(updated.invalidatedVerificationCount).toBe(1);
    expect(updated.scopeFingerprint).not.toBe(created.credential.scopeFingerprint);
    const records = env.service.registry.listVerifications(created.credentialId);
    expect(records[0].invalidatedAt).toBeTruthy();
    expect(records[0].invalidatedReason).toBe('scope_changed');

    const preview = env.service.preview({
      capabilityId: CAP_LLM,
      credentialRef: ref,
      context: { region: 'cn', endpointHost: 'ark.cn-beijing.volces.com' }
    });
    expect(preview.ok).toBe(true);
    expect(preview.capability.capabilityId).toBe(CAP_LLM);
  });
});
