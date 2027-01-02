'use strict';

// Phase 1 acceptance-fix tests:
// P1-2 explicit malformed/blank credentialRef must fail closed (LLM/TTS/settings);
// P2-1 protected request timeouts must stay inside the lease budget and release.
// Isolated temp dirs/SQLite + mocked fetch/keytar only; never touches real data.

const fs = require('fs');
const path = require('path');
const { createEnv } = require('./helpers/ai-credential-fixture');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const credentials = require('../electron/voice/credentials');
const openaiFx = require('./helpers/voice-openai-fixtures');
const llm = require('../electron/llm');
const secretsModule = require('../electron/secrets');
const { registerSettingsIpc } = require('../electron/settings-ipc');
const { computeLeaseBoundedTimeoutMs } = require('../electron/ai/lease-manager');

const OPENAI_SECRET = 'sk-test-openai-failclosed-0123456789abcdef';
const LEGACY_LLM_KEY = 'mock-legacy-llm-key-failclosed-0001';
const LEGACY_TTS_KEY = 'mock-legacy-tts-key-failclosed-0001';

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
        audioRef: 'aref_fake_failclosed',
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

function makeIpcMain() {
  const handlers = new Map();
  return {
    handle: function (ch, fn) { handlers.set(ch, fn); },
    removeHandler: function (ch) { handlers.delete(ch); },
    invoke: async function (ch, event, payload) {
      const fn = handlers.get(ch);
      if (!fn) throw new Error('missing handler ' + ch);
      return fn(event, payload);
    }
  };
}

function readTtsConfig(env) {
  return JSON.parse(fs.readFileSync(path.join(env.tmpDir, 'voice-online-config.json'), 'utf8'));
}

async function saveLegacyTtsProvider(env, made) {
  const saved = await made.tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
  if (!saved.ok) return saved;
  await made.legacyCredStore.setApiKey('openai-gpt', LEGACY_TTS_KEY);
  const payload = readTtsConfig(env);
  payload.providers['openai-gpt'].credentialBinding = {
    workspaceId: '',
    region: 'global',
    updatedAt: '2026-12-28T00:00:00.000Z'
  };
  fs.writeFileSync(path.join(env.tmpDir, 'voice-online-config.json'), JSON.stringify(payload, null, 2), 'utf8');
  return saved;
}

function writeTtsCredentialRef(env, providerId, value) {
  const payload = readTtsConfig(env);
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  payload.providers[providerId].credentialRef = value;
  fs.writeFileSync(path.join(env.tmpDir, 'voice-online-config.json'), JSON.stringify(payload, null, 2), 'utf8');
}

describe('P1-2 · LLM explicit malformed credentialRef fails closed', function () {
  let env;
  let originalFetch;
  let getApiKeySpy;
  let resolveSpy;

  beforeEach(async function () {
    env = createEnv();
    await env.service.initialize();
    llm.setAiCredentialService(env.service);
    originalFetch = globalThis.fetch;
    getApiKeySpy = vi.spyOn(secretsModule, 'getApiKey').mockResolvedValue(LEGACY_LLM_KEY);
    resolveSpy = vi.spyOn(env.service, 'resolveForUse');
  });

  afterEach(function () {
    llm.setAiCredentialService(null);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  it('rejects malformed/blank/typed-wrong explicit refs without fetch, resolver or legacy fallback', async function () {
    const fetchMock = vi.fn(async function () {
      throw new Error('fetch must not be called for malformed explicit refs');
    });
    globalThis.fetch = fetchMock;
    const base = {
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-6',
      api_key: 'sk-legacy-inline-should-not-be-used',
      timeout: 5000
    };
    const cases = [
      { credentialRefs: { openai: { credentialId: '   ', issuer: 'openai' } } },
      { credentialRefs: { openai: { credentialId: 'cred_x', issuer: '   ' } } },
      { credentialRefs: { openai: {} } },
      { credentialRefs: { openai: 'not-an-object' } },
      { credentialRefs: { openai: null } },
      { credentialRefs: { openai: { credentialId: 123, issuer: 'openai' } } },
      { credentialRefs: 'broken' },
      { credentialRefs: [] },
      { credentialRefs: { __invalidCredentialRefs: true } },
      { credentialRef: { credentialId: '', issuer: 'openai' } },
      { credentialRef: 'broken' }
    ];
    for (const c of cases) {
      const result = await llm.chatCompleteDetailed(Object.assign({}, base, c), { messages: [{ role: 'user', content: 'hi' }] });
      expect(result.ok, JSON.stringify(c)).toBe(false);
      expect(result.error.type, JSON.stringify(c)).toBe('credential_unavailable');
      expect(result.reasonCode, JSON.stringify(c)).toBe('invalid_credential_ref');
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();
  });

  it('valid explicit ref with missing or revoked credential returns its own error and never falls back', async function () {
    const fetchMock = vi.fn(async function () {
      throw new Error('fetch must not be called when credential resolution fails');
    });
    globalThis.fetch = fetchMock;

    const missing = await llm.chatCompleteDetailed({
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-6',
      credentialRefs: { openai: { credentialId: 'cred_missing_001', issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(missing.ok).toBe(false);
    expect(missing.error.type).toBe('credential_unavailable');
    expect(missing.reasonCode).toBe('credential_not_found');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();

    const created = await env.service.secretInput({
      action: 'create',
      capabilityId: 'llm:openai.chat',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const rv = await env.service.revoke({ credentialId: created.credentialId });
    expect(rv.ok).toBe(true);
    const revoked = await llm.chatCompleteDetailed({
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-6',
      credentialRefs: { openai: { credentialId: created.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(revoked.ok).toBe(false);
    expect(revoked.error.type).toBe('credential_unavailable');
    expect(revoked.reasonCode).toBe('credential_revoked');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();
  });

  it('settings-ipc preserves malformed KV refs and llm:generate fails closed end-to-end', async function () {
    const fetchMock = vi.fn(async function () {
      throw new Error('fetch must not be called for malformed settings_kv ref');
    });
    globalThis.fetch = fetchMock;
    env.store.saveSettings({ provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-6' });
    const malformed = { credentialId: '   ', issuer: 'openai' };
    env.store.upsertSettingKv('aiCredentialRefs', JSON.stringify({ openai: malformed }));
    const ipc = makeIpcMain();
    registerSettingsIpc(ipc, {
      getStore: function () { return env.store; },
      chatComplete: llm.chatComplete,
      chatCompleteDetailed: llm.chatCompleteDetailed
    });
    const got = await ipc.invoke('settings:get', { sender: 'trusted' }, undefined);
    expect(got.credentialRefs).toEqual({ openai: malformed });
    expect(got.api_key).toBeUndefined();

    const res = await ipc.invoke('llm:generate', { sender: 'trusted' }, {
      messages: [{ role: 'user', content: 'hi' }],
      withMetadata: true
    });
    expect(res.ok).toBe(false);
    expect(res.error.type).toBe('credential_unavailable');
    expect(res.reasonCode).toBe('invalid_credential_ref');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();

    // Corrupt whole KV value also fails closed instead of dropping to legacy.
    env.store.upsertSettingKv('aiCredentialRefs', '{not-json');
    const got2 = await ipc.invoke('settings:get', { sender: 'trusted' }, undefined);
    expect(got2.credentialRefs).toEqual({ __invalidCredentialRefs: true });
    const res2 = await ipc.invoke('llm:generate', { sender: 'trusted' }, {
      messages: [{ role: 'user', content: 'hi' }],
      withMetadata: true
    });
    expect(res2.ok).toBe(false);
    expect(res2.reasonCode).toBe('invalid_credential_ref');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getApiKeySpy).not.toHaveBeenCalled();
  });
});

describe('P1-2 · TTS malformed credentialRef fails closed', function () {
  let env;
  let made;
  let capture;
  let legacyGetSpy;

  beforeEach(async function () {
    env = createEnv();
    await env.service.initialize();
    capture = { calls: [], keys: [] };
    made = makeTts(env, capture);
  });

  afterEach(function () {
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  it('not configured pilot still keeps the legacy credential path', async function () {
    const saved = await saveLegacyTtsProvider(env, made);
    expect(saved.ok).toBe(true);
    const status = await made.tts.getProviderStatus('openai-gpt');
    expect(status.pilot).toBe(true);
    expect(status.credentialRef).toBeNull();
    expect(status.credentialRefInvalid).toBeUndefined();
    expect(status.reason).toBeNull();
    expect(status.ready).toBe(true);

    const out = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'legacy ok' } });
    expect(out.ok).toBe(true);
    expect(capture.keys[0]).toBe(LEGACY_TTS_KEY);
    expect(made.legacyBackend.map.has('voice-cred:openai-gpt:api-key')).toBe(true);
    expect(made.legacyBackend.map.size).toBe(2);
  });

  it('malformed persisted refs fail closed for status/synthesis and survive unrelated config rewrites', async function () {
    const saved = await saveLegacyTtsProvider(env, made);
    expect(saved.ok).toBe(true);
    legacyGetSpy = vi.spyOn(made.legacyCredStore, 'getApiKey');

    const malformedValues = [
      { credentialId: '   ', issuer: 'openai' },
      { credentialId: 'cred_x', issuer: '   ' },
      {},
      'not-an-object',
      null
    ];
    for (const value of malformedValues) {
      writeTtsCredentialRef(env, 'openai-gpt', value);
      const status = await made.tts.getProviderStatus('openai-gpt');
      expect(status.pilot, JSON.stringify(value)).toBe(true);
      expect(status.ready, JSON.stringify(value)).toBe(false);
      expect(status.reason, JSON.stringify(value)).toBe('invalid_credential_ref');
      expect(status.credentialRef, JSON.stringify(value)).toBeNull();
      expect(status.credentialRefInvalid, JSON.stringify(value)).toBe(true);
      expect(status.aiCredential && status.aiCredential.ok).toBe(false);

      capture.calls.length = 0;
      const out = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'blocked' } });
      expect(out.ok, JSON.stringify(value)).toBe(false);
      expect(out.providerCode, JSON.stringify(value)).toBe('invalid_credential_ref');
      expect(capture.calls.length, JSON.stringify(value)).toBe(0);
      expect(legacyGetSpy, JSON.stringify(value)).not.toHaveBeenCalled();

      // Saving unrelated config must preserve the malformed explicit reference.
      const resaved = await made.tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
      expect(resaved.ok).toBe(true);
      const again = readTtsConfig(env).providers['openai-gpt'].credentialRef;
      expect(again, JSON.stringify(value)).toEqual(value);
      const status2 = await made.tts.getProviderStatus('openai-gpt');
      expect(status2.credentialRefInvalid, JSON.stringify(value)).toBe(true);
    }
    expect(made.legacyBackend.map.has('voice-cred:openai-gpt:api-key')).toBe(true);
    expect(made.legacyBackend.map.size).toBe(2);
    expect(await made.legacyCredStore.getApiKey('openai-gpt')).toBe(LEGACY_TTS_KEY);
  });

  it('setCredentialRef rejects malformed refs, preserves existing valid ref, and still supports explicit clear', async function () {
    const saved = await made.tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
    expect(saved.ok).toBe(true);
    const validRef = { credentialId: 'cred_valid_001', issuer: 'openai' };
    const set = made.tts.setCredentialRef('openai-gpt', validRef);
    expect(set.ok).toBe(true);
    expect(set.credentialRef).toEqual(validRef);

    for (const bad of [{ credentialId: '  ', issuer: 'openai' }, { credentialId: 'cred_x' }, 'bad', 123]) {
      const rejected = made.tts.setCredentialRef('openai-gpt', bad);
      expect(rejected.ok, JSON.stringify(bad)).toBe(false);
      expect(rejected.reasonCode, JSON.stringify(bad)).toBe('invalid_credential_ref');
      const status = await made.tts.getProviderStatus('openai-gpt');
      expect(status.credentialRef).toEqual(validRef);
      expect(status.credentialRefInvalid).toBeUndefined();
    }

    const cleared = made.tts.setCredentialRef('openai-gpt', null);
    expect(cleared.ok).toBe(true);
    expect(cleared.credentialRef).toBeNull();
    const raw = readTtsConfig(env).providers['openai-gpt'];
    expect(Object.prototype.hasOwnProperty.call(raw, 'credentialRef')).toBe(false);
    const statusAfterClear = await made.tts.getProviderStatus('openai-gpt');
    expect(statusAfterClear.credentialRefInvalid).toBeUndefined();
  });

  it('valid explicit ref with missing credential fails closed with its own error and never falls back', async function () {
    const saved = await saveLegacyTtsProvider(env, made);
    expect(saved.ok).toBe(true);
    legacyGetSpy = vi.spyOn(made.legacyCredStore, 'getApiKey');
    const set = made.tts.setCredentialRef('openai-gpt', { credentialId: 'cred_missing_tts', issuer: 'openai' });
    expect(set.ok).toBe(true);

    const status = await made.tts.getProviderStatus('openai-gpt');
    expect(status.ready).toBe(false);
    // No registry binding exists for a never-created credential, so the status
    // surface reports not_configured; it must still block legacy readiness.
    expect(status.reason).toBe('not_configured');
    expect(status.aiCredential && status.aiCredential.blocking).toBe(true);
    const out = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'missing cred' } });
    expect(out.ok).toBe(false);
    expect(out.providerCode).toBe('credential_not_found');
    expect(capture.calls.length).toBe(0);
    expect(legacyGetSpy).not.toHaveBeenCalled();
    expect(made.legacyBackend.map.has('voice-cred:openai-gpt:api-key')).toBe(true);
    expect(made.legacyBackend.map.size).toBe(2);
  });
});

describe('P2-1 · protected request timeouts stay inside the remaining lease budget', function () {
  let env;
  let originalFetch;
  const BASE_MS = Date.parse('2026-12-28T00:00:00.000Z');

  afterEach(function () {
    if (originalFetch) { globalThis.fetch = originalFetch; originalFetch = null; }
    llm.setAiCredentialService(null);
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  function leaseSpan(ttlMs) {
    return {
      acquiredAt: new Date(BASE_MS).toISOString(),
      expiresAt: new Date(BASE_MS + ttlMs).toISOString()
    };
  }

  it('A: fresh 120s lease allows the max budget with the existing reserve', function () {
    const lease120 = leaseSpan(120000);
    expect(computeLeaseBoundedTimeoutMs(lease120, 600000, 30000, BASE_MS)).toBe(110000);
    expect(computeLeaseBoundedTimeoutMs(lease120, 30000, 30000, BASE_MS)).toBe(30000);
    expect(computeLeaseBoundedTimeoutMs(lease120, 0, 30000, BASE_MS)).toBe(30000);
  });

  it('B: 30s elapsed leaves 90s and shortens the budget by the reserve', function () {
    const lease120 = leaseSpan(120000);
    const now = BASE_MS + 30000;
    expect(computeLeaseBoundedTimeoutMs(lease120, 600000, 30000, now)).toBe(80000);
    expect(computeLeaseBoundedTimeoutMs(lease120, 600000, 30000, now)).not.toBe(110000);
    expect(computeLeaseBoundedTimeoutMs(lease120, 120000, 30000, now)).toBe(80000);
  });

  it('C: near-expiry leases shrink further and never exceed the remaining time', function () {
    const lease120 = leaseSpan(120000);
    const now = BASE_MS + 105000; // 15s remaining, 10s reserve -> 5s budget
    const budget = computeLeaseBoundedTimeoutMs(lease120, 600000, 30000, now);
    expect(budget).toBe(5000);
    expect(budget).toBeLessThanOrEqual(15000);
    const short = leaseSpan(100);
    expect(computeLeaseBoundedTimeoutMs(short, 600000, 30000, BASE_MS)).toBe(90);
    expect(computeLeaseBoundedTimeoutMs(short, 600000, 30000, BASE_MS + 50)).toBe(40);
    // Remaining <= reserve or expired -> fail closed.
    expect(computeLeaseBoundedTimeoutMs(lease120, 600000, 30000, BASE_MS + 110000)).toBe(0);
    expect(computeLeaseBoundedTimeoutMs(lease120, 600000, 30000, BASE_MS + 120000)).toBe(0);
    expect(computeLeaseBoundedTimeoutMs(lease120, 600000, 30000, BASE_MS + 130000)).toBe(0);
  });

  it('D: invalid or missing lease data fails closed instead of returning the raw timeout', function () {
    const lease120 = leaseSpan(120000);
    expect(computeLeaseBoundedTimeoutMs(null, 600000, 30000, BASE_MS)).toBe(0);
    expect(computeLeaseBoundedTimeoutMs(undefined, 600000, 30000, BASE_MS)).toBe(0);
    expect(computeLeaseBoundedTimeoutMs({}, 600000, 30000, BASE_MS)).toBe(0);
    expect(computeLeaseBoundedTimeoutMs({ acquiredAt: lease120.acquiredAt }, 600000, 30000, BASE_MS)).toBe(0);
    expect(computeLeaseBoundedTimeoutMs({ acquiredAt: 'not-a-date', expiresAt: lease120.expiresAt }, 600000, 30000, BASE_MS)).toBe(0);
    expect(computeLeaseBoundedTimeoutMs({ acquiredAt: lease120.expiresAt, expiresAt: lease120.acquiredAt }, 600000, 30000, BASE_MS)).toBe(0);
    expect(computeLeaseBoundedTimeoutMs({ acquiredAt: lease120.acquiredAt, expiresAt: lease120.acquiredAt }, 600000, 30000, BASE_MS)).toBe(0);
  });

  it('E: LLM clamps oversized timeout to the remaining lease budget, times out, and releases the lease', async function () {
    env = createEnv({ leaseTtlMs: 100 });
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create',
      capabilityId: 'llm:openai.chat',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(env.service);
    const getApiKeySpy = vi.spyOn(secretsModule, 'getApiKey').mockResolvedValue(LEGACY_LLM_KEY);

    originalFetch = globalThis.fetch;
    const fetchMock = vi.fn(function (url, init) {
      return new Promise(function (_resolve, reject) {
        init.signal.addEventListener('abort', function () {
          const err = new Error('This operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });
    globalThis.fetch = fetchMock;

    // Align the lease clock with the wall clock used by the budget function.
    env.clock.set(Date.now());
    const started = Date.now();
    const res = await llm.chatCompleteDetailed({
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-6',
      timeout: 600000,
      credentialRefs: { openai: { credentialId: created.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'slow' }] });
    const elapsed = Date.now() - started;
    expect(res.ok).toBe(false);
    expect(res.error.type).toBe('timeout');
    expect(res.error.message).toContain('模型请求超时');
    expect(elapsed).toBeGreaterThanOrEqual(50);
    expect(elapsed).toBeLessThan(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(getApiKeySpy).not.toHaveBeenCalled();
  });

  it('E: LLM keeps the lease timeout active while reading the response body and releases', async function () {
    env = createEnv({ leaseTtlMs: 100 });
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create',
      capabilityId: 'llm:openai.chat',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(env.service);
    vi.spyOn(secretsModule, 'getApiKey').mockResolvedValue(LEGACY_LLM_KEY);

    originalFetch = globalThis.fetch;
    const fetchMock = vi.fn(function (_url, init) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: function () {
          return new Promise(function (_resolve, reject) {
            init.signal.addEventListener('abort', function () {
              const err = new Error('This operation was aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
      });
    });
    globalThis.fetch = fetchMock;

    env.clock.set(Date.now());
    const res = await llm.chatCompleteDetailed({
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-6',
      timeout: 600000,
      credentialRefs: { openai: { credentialId: created.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'slow body' }] });
    expect(res.ok).toBe(false);
    expect(res.error.type).toBe('timeout');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('E: LLM rejects before fetch and releases the lease when the remaining budget is exhausted', async function () {
    env = createEnv({ leaseTtlMs: 100, startMs: Date.parse('2000-01-01T00:00:00.000Z') });
    await env.service.initialize();
    const created = await env.service.secretInput({
      action: 'create',
      capabilityId: 'llm:openai.chat',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    llm.setAiCredentialService(env.service);
    originalFetch = globalThis.fetch;
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;

    const res = await llm.chatCompleteDetailed({
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-6',
      timeout: 600000,
      credentialRefs: { openai: { credentialId: created.credentialId, issuer: 'openai' } }
    }, { messages: [{ role: 'user', content: 'expired lease' }] });
    expect(res.ok).toBe(false);
    expect(res.error.type).toBe('credential_unavailable');
    expect(res.reasonCode).toBe('lease_budget_exhausted');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('E: TTS passes the same lease-bounded timeout to adapter and synthesize and releases on success/failure', async function () {
    env = createEnv({ leaseTtlMs: 100 });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    const saved = await made.tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
    expect(saved.ok).toBe(true);
    const created = await env.service.secretInput({
      action: 'create',
      capabilityId: 'tts:openai-gpt.content',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const set = made.tts.setCredentialRef('openai-gpt', { credentialId: created.credentialId, issuer: 'openai' });
    expect(set.ok).toBe(true);

    env.clock.set(Date.now());
    const out = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'bounded timeout' } });
    expect(out.ok).toBe(true);
    expect(capture.adapterOpts.timeoutMs).toBeGreaterThan(0);
    expect(capture.adapterOpts.timeoutMs).toBeLessThanOrEqual(90);
    expect(capture.synthOpts.timeoutMs).toBe(capture.adapterOpts.timeoutMs);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    env.clock.set(Date.now());
    capture.throwOnSynth = true;
    const out2 = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'failure path' } });
    expect(out2.ok).toBe(false);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('E: TTS rejects before adapter call and releases the lease when the remaining budget is exhausted', async function () {
    env = createEnv({ leaseTtlMs: 100, startMs: Date.parse('2000-01-01T00:00:00.000Z') });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    const saved = await made.tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
    expect(saved.ok).toBe(true);
    const created = await env.service.secretInput({
      action: 'create',
      capabilityId: 'tts:openai-gpt.content',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const set = made.tts.setCredentialRef('openai-gpt', { credentialId: created.credentialId, issuer: 'openai' });
    expect(set.ok).toBe(true);

    const out = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'expired lease' } });
    expect(out.ok).toBe(false);
    expect(out.providerCode).toBe('lease_budget_exhausted');
    expect(capture.calls.length).toBe(0);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('E: TTS real openai-gpt adapter enforces the lease-bounded timeout and closes the socket', async function () {
    env = createEnv({ leaseTtlMs: 200 });
    await env.service.initialize();
    const legacyBackend = credentials.createMemoryBackend();
    const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
    const factory = openaiFx.createOpenAIServerFactory({ hang: 'session' });
    const tts = createOnlineTtsService({
      userDataDir: env.tmpDir,
      credentialStore: legacyCredStore,
      aiCredentials: env.service,
      webSocketFactory: factory,
      audioStore: makeFakeAudioStore(),
      timeoutMs: 5000
    });
    const saved = await tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
    expect(saved.ok).toBe(true);
    const created = await env.service.secretInput({
      action: 'create',
      capabilityId: 'tts:openai-gpt.content',
      newSecret: OPENAI_SECRET,
      productScopeConfirm: true,
      scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const set = tts.setCredentialRef('openai-gpt', { credentialId: created.credentialId, issuer: 'openai' });
    expect(set.ok).toBe(true);

    env.clock.set(Date.now());
    const started = Date.now();
    const out = await tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'adapter timeout' } });
    const elapsed = Date.now() - started;
    expect(out.ok).toBe(false);
    expect(out.code).toBe('timeout');
    expect(elapsed).toBeGreaterThanOrEqual(80);
    expect(elapsed).toBeLessThan(1500);
    expect(factory.connections.length).toBe(1);
    expect(factory.connections[0].closeCalls.length).toBeGreaterThan(0);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });
});
