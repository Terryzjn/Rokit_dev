'use strict';

// Phase 1 integration tests: pilot TTS/LLM consumers, IPC security boundary,
// settings_kv credentialRef plumbing, preload/UI static guards, deletion hooks.
// Uses temporary SQLite + memory OS-credential backend + mocked fetch/keytar spy.
// Never reads real credentials, never calls real OpenAI/Gemini APIs.

const fs = require('fs');
const path = require('path');
const { createEnv } = require('./helpers/ai-credential-fixture');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const credentials = require('../electron/voice/credentials');
const fx = require('./helpers/voice-expansion-fixtures');
const openaiFx = require('./helpers/voice-openai-fixtures');
const llm = require('../electron/llm');
const secretsModule = require('../electron/secrets');
const { registerSettingsIpc } = require('../electron/settings-ipc');

const ROOT = path.resolve(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

const OPENAI_SECRET = 'sk-test-openai-phase1-0123456789abcdef';
const GEMINI_SECRET = 'AIza-test-gemini-phase1-0123456789';
const LEGACY_LLM_KEY = 'mock-legacy-llm-key-0123456789';

const ALL_CHANNELS = [
  'ai-capability:list', 'ai-credential:list', 'ai-credential:status', 'ai-credential:recover-operation',
  'ai-credential:adopt-legacy', 'ai-credential:auto-reuse-voice', 'ai-credential:bind', 'ai-credential:unbind',
  'ai-credential:secret-input', 'ai-credential:update-scope', 'ai-credential:update-auth-scheme',
  'ai-credential:impact', 'ai-credential:revoke', 'ai-credential:delete'
];

function makeFakeCatalog(capture) {
  return {
    resolveConfig: function (cfg) { capture.resolved = cfg; return cfg; },
    createContentAdapter: function (providerId, opts) {
      return {
        synthesize: async function (req) {
          capture.calls.push({ providerId: providerId, req: req });
          const key = await opts.credentialStore.getApiKey(providerId);
          capture.keys.push(key);
          if (typeof capture.leaseCheck === 'function') {
            capture.leasesDuringRequest = capture.leaseCheck();
          }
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
        audioRef: 'aref_fake_1',
        storage: 'inline',
        metadata: { mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 100 }
      };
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
    audioStore: makeFakeAudioStore()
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

describe('Phase 1 integration · online TTS pilots via resolver + lease', function () {
  let env;
  afterEach(function () {
    llm.setAiCredentialService(null);
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  it('openai-gpt with explicit credentialRef resolves secret, holds lease during request, releases in finally, and never writes legacy slot', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    const tts = made.tts;
    const envCred = env;

    const savedCfg = await tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
    expect(savedCfg.ok).toBe(true);

    const created = await envCred.service.secretInput({
      action: 'create',
      capabilityId: 'tts:openai-gpt.content',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' },
      label: 'tts-openai'
    });
    expect(created.ok).toBe(true);
    expect(JSON.stringify(created)).not.toContain(OPENAI_SECRET);

    const refRes = tts.setCredentialRef('openai-gpt', { credentialId: created.credentialId, issuer: 'openai' });
    expect(refRes.ok).toBe(true);
    expect(refRes.credentialRef).toEqual({ credentialId: created.credentialId, issuer: 'openai' });

    const status = await tts.getProviderStatus('openai-gpt');
    expect(status.pilot).toBe(true);
    expect(status.credentialRef).toEqual({ credentialId: created.credentialId, issuer: 'openai' });
    expect(status.aiCredential && status.aiCredential.ok).toBe(true);
    expect(status.aiCredential.blocking).toBe(false);
    expect(status.reason).toBeNull();
    expect(status.ready).toBe(true);

    capture.leaseCheck = function () { return envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso()); };
    const out = await tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: '你好，试点测试' } });
    expect(out.ok).toBe(true);
    expect(capture.calls.length).toBe(1);
    expect(capture.keys[0]).toBe(OPENAI_SECRET);
    expect(capture.leasesDuringRequest.length).toBe(1);
    expect(capture.leasesDuringRequest[0].credential_version).toBe(1);
    expect(envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso()).length).toBe(0);
    expect(JSON.stringify(out)).not.toContain(OPENAI_SECRET);
    // Legacy voice slot was neither written nor used.
    expect(made.legacyBackend.map.size).toBe(0);
    expect(await made.legacyCredStore.getApiKey('openai-gpt')).toBe(null);

    // Config file stores only non-sensitive credentialRef.
    const rawConfig = fs.readFileSync(path.join(envCred.tmpDir, 'voice-online-config.json'), 'utf8');
    expect(rawConfig).not.toContain(OPENAI_SECRET);
    expect(rawConfig).toContain(created.credentialId);

    // After revoke, pilot call fails closed without touching legacy or adapter.
    const rev = await envCred.service.revoke({ credentialId: created.credentialId });
    expect(rev.ok).toBe(true);
    const callsBefore = capture.calls.length;
    const out2 = await tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: '第二次' } });
    expect(out2.ok).toBe(false);
    expect(String(out2.providerCode || '')).toContain('credential_');
    expect(capture.calls.length).toBe(callsBefore);
    expect(JSON.stringify(out2)).not.toContain(OPENAI_SECRET);
  });

  it('google-gemini TTS pilot resolves its own independent credential through resolver', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    const tts = made.tts;
    const envCred = env;

    const savedCfg = await tts.saveProvider('google-gemini', { config: fx.geminiConfig() });
    expect(savedCfg.ok).toBe(true);

    const created = await envCred.service.secretInput({
      action: 'create',
      capabilityId: 'tts:google-gemini.content',
      newSecret: GEMINI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'unknown', region: 'global' }
    });
    expect(created.ok).toBe(true);
    expect(created.credential.issuer).toBe('google-ai-studio');
    tts.setCredentialRef('google-gemini', { credentialId: created.credentialId, issuer: 'google-ai-studio' });

    capture.leaseCheck = function () { return envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso()); };
    const out = await tts.generateLegacy({ engineId: 'google-gemini', payload: { text: 'Gemini 试点测试' } });
    expect(out.ok).toBe(true);
    expect(capture.keys[0]).toBe(GEMINI_SECRET);
    expect(capture.leasesDuringRequest.length).toBe(1);
    expect(envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso()).length).toBe(0);
    const resolved = await envCred.service.preview({ capabilityId: 'tts:google-gemini.content', credentialRef: { credentialId: created.credentialId, issuer: 'google-ai-studio' }, context: {} });
    expect(resolved.ok).toBe(true);
    expect(resolved.capability.authAdapter).toBe('x-goog-api-key');
    expect(made.legacyBackend.map.size).toBe(0);
  });

  it('pilot saveProvider rejects plaintext apiKey (secure_input_required); non-pilot provider keeps legacy behavior', async function () {
    env = createEnv();
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    const tts = made.tts;

    const rejected = await tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig(), apiKey: OPENAI_SECRET });
    expect(rejected.ok).toBe(false);
    expect(rejected.reasonCode).toBe('secure_input_required');
    expect(made.legacyBackend.map.size).toBe(0);
    expect(await made.legacyCredStore.getApiKey('openai-gpt')).toBe(null);

    const rejectedGem = await tts.saveProvider('google-gemini', { config: fx.geminiConfig(), apiKey: GEMINI_SECRET });
    expect(rejectedGem.ok).toBe(false);
    expect(rejectedGem.reasonCode).toBe('secure_input_required');
    expect(await made.legacyCredStore.getApiKey('google-gemini')).toBe(null);

    const rejectedDs = await tts.saveProvider('deepseek', { config: fx.deepseekConfig(), apiKey: 'mock-deepseek-tts-key-0123456789' });
    expect(rejectedDs.ok).toBe(false);
    expect(rejectedDs.reasonCode).toBe('secure_input_required');
    expect(await made.legacyCredStore.getApiKey('deepseek')).toBe(null);

    // Phase 2C2: volc-doubao is now a pilot and also rejects plaintext apiKey.
    const legacyKey = 'mock-volc-doubao-tts-key-0123456789';
    const legacySaved = await tts.saveProvider('volc-doubao', { config: fx.doubaoConfig(), apiKey: legacyKey });
    expect(legacySaved.ok).toBe(false);
    expect(legacySaved.reasonCode).toBe('secure_input_required');
    expect(await made.legacyCredStore.getApiKey('volc-doubao')).toBe(null);
    const st = await tts.getProviderStatus('volc-doubao');
    expect(st.pilot).toBe(true);
    expect(st.configured).toBe(false);
    expect(JSON.stringify(st)).not.toContain(legacyKey);
  });
});

describe('Phase 1 integration · LLM pilots via explicit credentialRef', function () {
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

  it('OpenAI LLM explicit credentialRef uses resolver bearer secret, holds lease during fetch, releases after, and does not leak secret', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    const envCred = env;
    const created = await envCred.service.secretInput({
      action: 'create',
      capabilityId: 'llm:openai.chat',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(envCred.service);

    let leasesDuringFetch = [];
    const fetchMock = vi.fn(async function (url, init) {
      leasesDuringFetch = envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso());
      expect(String(url)).toBe('https://api.openai.com/v1/chat/completions');
      expect(init.headers.Authorization).toBe('Bearer ' + OPENAI_SECRET);
      return {
        ok: true,
        status: 200,
        json: async function () {
          return { model: 'gpt-6', choices: [{ message: { content: 'pilot-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;

    const result = await llm.chatCompleteDetailed({
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-6',
      credentialRefs: { openai: { credentialId: created.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });

    expect(result.ok).toBe(true);
    expect(result.response.content).toBe('pilot-ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(leasesDuringFetch.length).toBe(1);
    expect(envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso()).length).toBe(0);
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(OPENAI_SECRET);

    // Revoked credential fails closed before any fetch.
    const rv = await envCred.service.revoke({ credentialId: created.credentialId });
    expect(rv.ok).toBe(true);
    const callsBefore = fetchMock.mock.calls.length;
    const result2 = await llm.chatCompleteDetailed({
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-6',
      credentialRefs: { openai: { credentialId: created.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'again' }] });
    expect(result2.ok).toBe(false);
    expect(result2.error.type).toBe('credential_unavailable');
    expect(String(result2.reasonCode || '')).toContain('credential_');
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(JSON.stringify(result2)).not.toContain(OPENAI_SECRET);
  });

  it('Gemini LLM explicit credentialRef uses google-ai-studio credential and bearer header', async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    const envCred = env;
    const created = await envCred.service.secretInput({
      action: 'create',
      capabilityId: 'llm:gemini.chat',
      newSecret: GEMINI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'unknown', region: 'global' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(envCred.service);

    let leasesDuringFetch = [];
    const fetchMock = vi.fn(async function (url, init) {
      leasesDuringFetch = envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso());
      expect(String(url)).toContain('generativelanguage.googleapis.com');
      expect(init.headers.Authorization).toBe('Bearer ' + GEMINI_SECRET);
      return {
        ok: true,
        status: 200,
        json: async function () {
          return { model: 'gemini-4', choices: [{ message: { content: 'gemini-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;

    const result = await llm.chatCompleteDetailed({
      provider: 'gemini',
      base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-4',
      credentialRefs: { gemini: { credentialId: created.credentialId, issuer: 'google-ai-studio' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });

    expect(result.ok).toBe(true);
    expect(result.response.content).toBe('gemini-ok');
    expect(leasesDuringFetch.length).toBe(1);
    expect(envCred.leaseManager.listValidLeases(created.credentialId, envCred.clock.iso()).length).toBe(0);
    expect(JSON.stringify(result)).not.toContain(GEMINI_SECRET);
  });

  it('DeepSeek explicit credentialRef fails closed on issuer mismatch; legacy path remains without ref; non-pilot provider ignores refs', async function () {
    env = createEnv();
    await env.service.initialize();
    const envCred = env;
    const created = await envCred.service.secretInput({
      action: 'create',
      capabilityId: 'llm:openai.chat',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(envCred.service);
    const resolveSpy = vi.spyOn(envCred.service, 'resolveForUse');

    const fetchMock = vi.fn(async function (url, init) {
      expect(init.headers.Authorization).toBe('Bearer ' + LEGACY_LLM_KEY);
      return {
        ok: true,
        status: 200,
        json: async function () {
          return { model: 'deepseek-chat', choices: [{ message: { content: 'legacy-ok' }, finish_reason: 'stop' }], usage: {} };
        }
      };
    });
    globalThis.fetch = fetchMock;

    // DeepSeek is now a pilot: an explicit wrong-issuer ref must fail closed
    // and must never fall back to the legacy llm-api-key slot.
    const dsFail = await llm.chatCompleteDetailed({
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      credentialRefs: { deepseek: { credentialId: created.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(dsFail.ok).toBe(false);
    expect(dsFail.error.type).toBe('credential_unavailable');
    expect(resolveSpy).toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(dsFail)).not.toContain(OPENAI_SECRET);

    // DeepSeek without an explicit ref keeps the legacy path (old saved base/model stay accepted).
    const dsLegacy = await llm.chatCompleteDetailed({
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat'
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(dsLegacy.ok).toBe(true);
    expect(dsLegacy.response.content).toBe('legacy-ok');
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(getApiKeySpy).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.deepseek.com/v1/chat/completions');

    // Pilot provider without explicit ref also stays legacy.
    const oaResult = await llm.chatCompleteDetailed({
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-6'
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(oaResult.ok).toBe(true);
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    // Resolver-supported non-pilot provider (BytePlus) now resolves its explicit
    // credentialRef and fails closed on an issuer mismatch.
    const bpFail = await llm.chatCompleteDetailed({
      provider: 'byteplus',
      base_url: 'https://ark.ap-southeast.bytepluses.com/api/v3',
      model: 'mock-model',
      credentialRefs: { byteplus: { credentialId: created.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(bpFail.ok).toBe(false);
    expect(bpFail.error.type).toBe('credential_unavailable');
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(getApiKeySpy).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // `custom` has no managed mapping and ignores even an explicit credentialRefs block.
    const npResult = await llm.chatCompleteDetailed({
      provider: 'custom',
      base_url: 'https://custom.example.invalid/v1',
      model: 'mock-model',
      credentialRefs: { custom: { credentialId: created.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(npResult.ok).toBe(true);
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(getApiKeySpy).toHaveBeenCalledTimes(3);
  });
});

describe('Phase 1 integration · settings_kv credentialRefs plumbing', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('merges non-sensitive aiCredentialRefs into settings:get and llm:generate without leaking api_key', async function () {
    env = createEnv();
    await env.service.initialize();
    const ref = { credentialId: 'cred_kv_test_1', issuer: 'openai' };
    env.store.upsertSettingKv('aiCredentialRefs', JSON.stringify({ openai: ref }));
    const ipc = makeIpcMain();
    const chatCalls = [];
    registerSettingsIpc(ipc, {
      getStore: function () { return env.store; },
      chatComplete: async function (settings, req) { chatCalls.push({ settings: settings, req: req }); return 'ok'; }
    });
    const got = await ipc.invoke('settings:get', { sender: 'trusted' }, undefined);
    expect(got.credentialRefs).toEqual({ openai: ref });
    expect(got.api_key).toBeUndefined();
    expect(JSON.stringify(got)).not.toContain(OPENAI_SECRET);

    const text = await ipc.invoke('llm:generate', { sender: 'trusted' }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(text).toBe('ok');
    expect(chatCalls.length).toBe(1);
    expect(chatCalls[0].settings.credentialRefs).toEqual({ openai: ref });
  });
});

describe('Phase 1 integration · IPC security boundary', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('registers all 14 channels, rejects untrusted senders, rejects plaintext keys on generic channels', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = makeIpcMain();
    env.service.registerIpc(ipc, { isTrustedSender: function (event) { return !!(event && event.sender === 'trusted'); } });
    for (const ch of ALL_CHANNELS) expect(ipc.handlers.has(ch), ch).toBe(true);
    expect(ipc.handlers.size).toBe(14);

    for (const ch of ALL_CHANNELS) {
      const res = await ipc.invoke(ch, { sender: 'evil' }, {});
      expect(res.ok, ch).toBe(false);
      expect(res.reasonCode, ch).toBe('unauthorized_sender');
    }

    const trusted = { sender: 'trusted' };
    for (const payload of [
      { apiKey: 'x' },
      { api_key: 'x' },
      { secretValue: 'x' },
      { authorization: 'Bearer x' },
      { accessToken: 'x' },
      { refreshToken: 'x' },
      { scope: { nested: { apiKey: 'x' } } }
    ]) {
      const r = await ipc.invoke('ai-credential:list', trusted, payload);
      expect(r.ok).toBe(false);
      expect(r.reasonCode).toBe('plaintext_secret_not_allowed');
    }
    const adoptBad = await ipc.invoke('ai-credential:adopt-legacy', trusted, {
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat', productScopeConfirm: true, scope: { apiKey: 'x' }
    });
    expect(adoptBad.ok).toBe(false);
    expect(adoptBad.reasonCode).toBe('plaintext_secret_not_allowed');

    const caps = await ipc.invoke('ai-capability:list', trusted, { pilotOnly: true });
    expect(caps.ok).toBe(true);
    expect(caps.capabilities.map(function (c) { return c.capabilityId; }).sort()).toEqual([
      'llm:deepseek.chat', 'llm:gemini.chat', 'llm:openai.chat', 'llm:siliconflow.chat', 'llm:volcengine.chat',
      'tts:aliyun-cosyvoice.content', 'tts:aliyun-qwen.content',
      'tts:bigmodel.content', 'tts:deepseek.content', 'tts:google-gemini.content',
      'tts:minimax-native-cn-ws.content', 'tts:minimax-native-cn.content',
      'tts:minimax-native-ws.content', 'tts:minimax-native.content',
      'tts:openai-gpt.content', 'tts:siliconflow-global.content', 'tts:siliconflow.content',
      'tts:tencent-tokenhub.content', 'tts:volc-doubao.content'
    ]);
  });

  it('secret-input enforces field whitelist/type, persists only to memory OS store, never returns secret, and leaves legacy slot intact', async function () {
    const legacy = new Map([['llm-api-key', 'sk-legacy-openai-123456']]);
    env = createEnv({ legacy });
    await env.service.initialize();
    const ipc = makeIpcMain();
    env.service.registerIpc(ipc, { isTrustedSender: function (e) { return !!(e && e.sender === 'trusted'); } });
    const trusted = { sender: 'trusted' };

    const badType = await ipc.invoke('ai-credential:secret-input', trusted, {
      action: 'create', capabilityId: 'llm:openai.chat', newSecret: 12345
    });
    expect(badType.ok).toBe(false);
    expect(badType.reasonCode).toBe('secret_invalid_type');

    const unexpected = await ipc.invoke('ai-credential:secret-input', trusted, {
      action: 'create', capabilityId: 'llm:openai.chat', newSecret: OPENAI_SECRET, extraField: 'nope'
    });
    expect(unexpected.ok).toBe(false);
    expect(unexpected.reasonCode).toBe('unexpected_field');

    const rotateUnexpected = await ipc.invoke('ai-credential:secret-input', trusted, {
      action: 'rotate', credentialId: 'cred_x', newSecret: OPENAI_SECRET, apiKey: 'x'
    });
    expect(rotateUnexpected.ok).toBe(false);
    expect(rotateUnexpected.reasonCode).toBe('unexpected_field');

    // productScopeConfirm false is rejected for create.
    const unconfirmed = await ipc.invoke('ai-credential:secret-input', trusted, {
      action: 'create', capabilityId: 'llm:openai.chat', newSecret: OPENAI_SECRET, productScopeConfirm: false
    });
    expect(unconfirmed.ok).toBe(false);
    expect(unconfirmed.reasonCode).toBe('product_scope_unconfirmed');

    const created = await ipc.invoke('ai-credential:secret-input', trusted, {
      action: 'create', capabilityId: 'llm:openai.chat', newSecret: OPENAI_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }, label: 'ipc-test'
    });
    expect(created.ok).toBe(true);
    expect(created.credentialId).toBeTruthy();
    expect(JSON.stringify(created)).not.toContain(OPENAI_SECRET);
    expect(JSON.stringify(created)).not.toMatch(/secretRef|secretValue|newSecret/);
    expect(env.backend._map.get('Rokit|ai-cred:' + created.credentialId + ':v1')).toBe(OPENAI_SECRET);
    expect(legacy.get('llm-api-key')).toBe('sk-legacy-openai-123456');

    // persisted:false (OS store failure) rejects activation and rolls back.
    env.backend._state.persistFalse = true;
    const failed = await ipc.invoke('ai-credential:secret-input', trusted, {
      action: 'create', capabilityId: 'llm:gemini.chat', newSecret: GEMINI_SECRET, productScopeConfirm: true
    });
    expect(failed.ok).toBe(false);
    expect(failed.reasonCode).toBeTruthy();
    env.backend._state.persistFalse = false;
    const activeNow = env.service.listCredentials({ status: 'active' });
    expect(activeNow.map(function (c) { return c.credentialId; })).toEqual([created.credentialId]);
    expect(JSON.stringify(activeNow)).not.toContain(GEMINI_SECRET);

    const listRes = await ipc.invoke('ai-credential:list', trusted, {});
    expect(listRes.ok).toBe(true);
    expect(JSON.stringify(listRes)).not.toContain(OPENAI_SECRET);
    expect(JSON.stringify(listRes)).not.toContain(GEMINI_SECRET);
    expect(JSON.stringify(listRes)).not.toMatch(/secretRef|secretValue/);
  });

  it('explicit legacy adoption requires productScopeConfirm and preserves old slot; outputs are sanitized', async function () {
    const legacy = new Map([['llm-api-key', 'sk-legacy-adopt-123456']]);
    env = createEnv({ legacy });
    await env.service.initialize();
    const ipc = makeIpcMain();
    env.service.registerIpc(ipc, { isTrustedSender: function (e) { return !!(e && e.sender === 'trusted'); } });
    const trusted = { sender: 'trusted' };

    const noConfirm = await ipc.invoke('ai-credential:adopt-legacy', trusted, {
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat'
    });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('product_scope_unconfirmed');

    const adopted = await ipc.invoke('ai-credential:adopt-legacy', trusted, {
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat', productScopeConfirm: true
    });
    expect(adopted.ok).toBe(true);
    expect(adopted.credentialId).toBeTruthy();
    expect(JSON.stringify(adopted)).not.toContain('sk-legacy-adopt-123456');
    expect(legacy.get('llm-api-key')).toBe('sk-legacy-adopt-123456');
    expect(env.backend._map.get('Rokit|ai-cred:' + adopted.credentialId + ':v1')).toBe('sk-legacy-adopt-123456');

    // voice-legacy must match its source provider.
    const mismatch = await ipc.invoke('ai-credential:adopt-legacy', trusted, {
      sourceKind: 'voice-legacy', sourceProviderId: 'openai-gpt', targetCapabilityId: 'tts:google-gemini.content', productScopeConfirm: true
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.reasonCode).toBe('legacy_source_provider_mismatch');
  });

  it('service.delete notifies consumer credentialRef cleanup after deleting bound credential', async function () {
    const changes = [];
    env = createEnv({ onCredentialRefChanged: function (c) { changes.push(c); } });
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create', capabilityId: 'llm:openai.chat', newSecret: OPENAI_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    expect(changes.length).toBe(1);
    expect(changes[0].credentialRef.credentialId).toBe(created.credentialId);

    const needsConfirm = await env.service.delete({ credentialId: created.credentialId });
    expect(needsConfirm.ok).toBe(false);
    expect(needsConfirm.reasonCode).toBe('unbind_confirmation_required');

    const del = await env.service.delete({ credentialId: created.credentialId, unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.status).toBe('deleted');
    const last = changes[changes.length - 1];
    expect(last.surface).toBe('llm');
    expect(last.providerId).toBe('openai');
    expect(last.credentialRef).toBeNull();
    expect(env.registry.listBindings({ credentialId: created.credentialId }).length).toBe(0);
    expect(env.backend._map.has('Rokit|ai-cred:' + created.credentialId + ':v1')).toBe(false);
  });
});

describe('Phase 1 static guards · preload / UI / main wiring', function () {
  it('preload exposes the 13 narrow AI credential APIs with no raw secret retrieval API', function () {
    const preload = read('electron/preload.js');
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
    expect(preload).not.toMatch(/aiCredential(GetSecret|ReadSecret|ExportSecret|Reveal)/);
    // No generic secret-returning read appended in this block.
    expect(preload).not.toContain("ai-credential:get-secret");
    expect(preload).not.toContain("ai-credential:read-key");
  });

  it('index.html AI credential panel uses dynamic selects, password inputs cleared before submit, no pilot literals', function () {
    const html = read('index.html');
    expect(html).toContain('id="cfg-sec-ai-cred"');
    expect(html).toContain('window.aiCredRefresh = function()');
    for (const fn of ['aiCredUpdateAuthScheme', 'aiCredAdoptLegacy', 'aiCredCreateSecret', 'aiCredRotate', 'aiCredBind', 'aiCredUnbind', 'aiCredImpact', 'aiCredRevoke', 'aiCredDelete']) {
      expect(html, fn).toContain('window.' + fn + ' = function()');
    }
    expect(html).toContain('type="password" autocomplete="new-password" spellcheck="false" placeholder="输入新的 API 密钥"');
    expect(html).toContain('type="password" autocomplete="new-password" spellcheck="false" placeholder="输入轮换后的新密钥"');
    // Input cleared before invoking dedicated secret-input channel.
    const createIdx = html.indexOf('window.aiCredCreateSecret = function()');
    const createSlice = html.slice(createIdx, createIdx + 1200);
    expect(createSlice).toContain("secretEl.value = '';");
    expect(createSlice.indexOf("secretEl.value = '';")).toBeLessThan(createSlice.lastIndexOf('aiCredentialSecretInput('));
    const rotateIdx = html.indexOf('window.aiCredRotate = function()');
    const rotateSlice = html.slice(rotateIdx, rotateIdx + 1000);
    expect(rotateSlice).toContain("secretEl.value = '';");
    expect(rotateSlice.indexOf("secretEl.value = '';")).toBeLessThan(rotateSlice.lastIndexOf('aiCredentialSecretInput('));
    expect(html).toContain('aiCredAdoptConfirm');
    expect(html).toContain('window.api.aiCredentialAdoptLegacy');
    // No pilot provider literals or internal secretRef in renderer.
    expect(html).not.toContain('openai-gpt');
    expect(html).not.toContain('gpt-realtime');
    expect(html).not.toContain('secretRef');
  });

  it('main wires service initialization before window creation and never auto-migrates legacy credentials', function () {
    const main = read('electron/main.js');
    expect(main).toContain('createAiCredentialService');
    expect(main).toContain('aiCredentialService.registerIpc(ipcMain');
    expect(main).toContain('isTrustedSender');
    expect(main).toContain('await aiCredentialService.initialize()');
    const aiInitIdx = main.indexOf('await aiCredentialService.initialize()');
    expect(main.indexOf('createWindow();', aiInitIdx)).toBeGreaterThan(aiInitIdx);
    expect(main).toContain('onCredentialRefChanged: applyAiCredentialRefChange');
    expect(main).not.toMatch(/aiCredentialService\.(adoptLegacy|secretInput)\(/);
    expect(main).not.toContain('openai-gpt');
    const service = read('electron/ai/service.js');
    for (const ch of ALL_CHANNELS) expect(service, ch).toContain(ch);
  });
});
