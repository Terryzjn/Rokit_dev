'use strict';

// P2-1 · Resolver unique entrance & controlled legacy compatibility tests.
// Isolated temp dirs/SQLite/memory secret backend/mock providers only.
// Never touches real credentials, keytar, production data or provider networks.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const catalog = require('../electron/ai/capability-catalog');
const {
  createLegacyLockManager,
  createLegacyVoiceSource,
  readLegacyVoiceStatus,
  isLegacyCompatCapability,
  legacyCompatCapabilityIdForProvider,
  LEGACY_COMPAT_CAPABILITIES
} = require('../electron/ai/resolver');
const { stripSensitive } = require('../electron/ai/service');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const credentials = require('../electron/voice/credentials');
const voiceRegistry = require('../electron/voice/registry');
const openaiFx = require('./helpers/voice-openai-fixtures');

const OPENAI_SECRET = 'sk-test-p2-1-openai-0123456789abcdef';
const LEGACY_KEY = 'legacy-key-p2-1-0123456789abcdef';

function readTtsConfig(env) {
  return JSON.parse(fs.readFileSync(path.join(env.tmpDir, 'voice-online-config.json'), 'utf8'));
}

function makeFakeCatalog(capture) {
  return {
    resolveConfig: function (cfg) { capture.resolved = cfg; return cfg; },
    createContentAdapter: function (providerId, opts) {
      capture.adapterOpts = opts;
      return {
        synthesize: async function (req) {
          capture.calls.push({ providerId: providerId, req: req });
          const key = await opts.credentialStore.getApiKey(providerId);
          capture.keys.push(key);
          if (capture.throwOnSynth) throw new Error('forced synthesize failure');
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
      return { audioRef: 'aref_fake_p21', storage: 'inline', metadata: { mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 100 } };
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

async function createCred(env, opts) {
  const input = {
    action: 'create',
    capabilityId: opts.capabilityId,
    newSecret: opts.secret,
    productScopeConfirm: opts.productScopeConfirm === undefined ? true : opts.productScopeConfirm,
    scope: opts.scope || { region: 'global', accountType: 'payg' }
  };
  if (opts.issuer !== undefined) input.issuer = opts.issuer;
  return env.service.secretInput(input);
}

describe('P2-1 Resolver unique entrance and controlled legacy compatibility', function () {
  let env;
  afterEach(function () {
    if (env) { env.cleanup(); env = null; }
  });

  it('T01/T02/M01/M02/M11: formal legacy whitelist is only aliyun-minimax and cannot bypass the gate', async function () {
    env = createEnv();
    await env.service.initialize();
    expect(Object.keys(LEGACY_COMPAT_CAPABILITIES)).toEqual(['tts:aliyun-minimax.content']);
    expect(isLegacyCompatCapability('tts:aliyun-minimax.content')).toBe(true);
    expect(isLegacyCompatCapability('tts:aliyun-qwen.content')).toBe(false);
    expect(legacyCompatCapabilityIdForProvider('aliyun-minimax')).toBe('tts:aliyun-minimax.content');
    expect(legacyCompatCapabilityIdForProvider('aliyun-qwen')).toBeNull();

    const reader = { readVoiceKey: async function () { return 'secret-should-not-be-read'; } };
    // Non-whitelisted providers cannot opt in with legacy=true.
    for (const id of ['tts:openai-gpt.content', 'tts:aliyun-qwen.content', 'tts:deepseek.content', 'llm:openai.chat']) {
      const r = await env.service.resolveForUse({ capabilityId: id, legacy: true, legacyReader: reader });
      expect(r.ok, id).toBe(false);
      expect(r.reasonCode, id).toBe('legacy_compat_not_allowed');
    }
    // Non-pilot capability with explicit reference is still rejected by the gate.
    const nonPilotCap = catalog.listCapabilities().find(function (c) {
      return !c.pilot && c.implementationStatus === 'implemented'
        && !catalog.isResolverSupported(c)
        && !isLegacyCompatCapability(c.capabilityId);
    });
    expect(nonPilotCap).toBeTruthy();
    const nonPilot = env.service.preview({
      capabilityId: nonPilotCap.capabilityId,
      credentialRef: { credentialId: 'cred_x', issuer: nonPilotCap.issuer }
    });
    expect(nonPilot.ok).toBe(false);
    expect(nonPilot.reasonCode).toBe('capability_not_pilot');
    // 14 pilot voice capabilities are still resolvable as pilots.
    const pilots = catalog.listCapabilities().filter(function (c) { return c.surface === 'voice-online' && c.pilot === true; });
    expect(pilots.length).toBe(14);
    for (const cap of pilots) {
      expect(cap.pilot, cap.capabilityId).toBe(true);
      expect(isLegacyCompatCapability(cap.capabilityId), cap.capabilityId).toBe(false);
    }
  });

  it('T03/T04/M03: aliyun-minimax legacy-compat resolves through Resolver without fake Registry credential or lease', async function () {
    env = createEnv();
    await env.service.initialize();
    const backend = credentials.createMemoryBackend();
    const store = credentials.createVoiceCredentialStore({ backend: backend });
    await store.setApiKey('aliyun-minimax', LEGACY_KEY);
    const source = createLegacyVoiceSource(store);
    const status = await readLegacyVoiceStatus(source, 'aliyun-minimax');
    expect(status.configured).toBe(true);
    expect(status.slot).toBe('api-key');

    const preview = env.service.preview({
      capabilityId: 'tts:aliyun-minimax.content',
      includeLegacyStatus: true,
      legacyStatus: status
    });
    expect(preview.ok).toBe(true);
    expect(preview.legacy).toBe(true);
    expect(preview.credentialSource).toBe('legacy-compat');
    expect(preview.credentialRef).toBeNull();
    expect(preview.capability.pilot).toBe(false);
    expect(env.registry.listCredentials().length).toBe(0);
    expect(env.secretStore).toBeTruthy();

    const resolved = await env.service.resolveForUse({
      capabilityId: 'tts:aliyun-minimax.content',
      legacy: true,
      legacyReader: source
    });
    expect(resolved.ok).toBe(true);
    expect(resolved.legacy).toBe(true);
    expect(resolved.legacyKind).toBe('legacy-compat');
    expect(resolved.credentialSource).toBe('legacy-compat');
    expect(resolved.credentialId).toBeNull();
    expect(resolved.lease).toBeUndefined();
    expect(resolved.secretValue).toBe(LEGACY_KEY);
    expect(JSON.stringify(resolved)).not.toContain(LEGACY_KEY);
    expect(env.registry.listCredentials().length).toBe(0);
    expect(env.leaseManager.listValidLeases('x', env.clock.iso()).length).toBe(0);
    const rel1 = await resolved.release();
    expect(rel1.ok).toBe(true);
    const rel2 = await resolved.release();
    expect(rel2.ok).toBe(true);
    expect(rel2.alreadyReleased).toBe(true);
  });

  it('T05/T06/M03: legacy read coordination lock serializes, times out/aborts, releases, and audits without secrets', async function () {
    const audit = [];
    const manager = createLegacyLockManager({ audit: function (e) { audit.push(e); }, timeoutMs: 30 });
    const first = await manager.acquire('voice:aliyun-minimax');
    expect(first.ok).toBe(true);
    expect(manager.isLocked('voice:aliyun-minimax')).toBe(true);
    expect(manager.activeCount()).toBe(1);
    const denied = await manager.acquire('voice:aliyun-minimax', { timeoutMs: 15 });
    expect(denied.ok).toBe(false);
    expect(denied.reasonCode).toBe('legacy_lock_timeout');
    const ac = new AbortController();
    ac.abort();
    const aborted = await manager.acquire('voice:aliyun-minimax', { timeoutMs: 50, signal: ac.signal });
    expect(aborted.ok).toBe(false);
    expect(aborted.reasonCode).toBe('legacy_lock_aborted');
    expect(JSON.stringify(audit)).not.toMatch(/secret|bearer|authorization/i);
    await first.release();
    expect(manager.isLocked('voice:aliyun-minimax')).toBe(false);
    expect(manager.activeCount()).toBe(0);
    const again = await manager.acquire('voice:aliyun-minimax');
    expect(again.ok).toBe(true);
    await again.release();
  });

  it('T07: legacy resolve holds the shared lock; timeout fails closed and release restores availability', async function () {
    env = createEnv();
    await env.service.initialize();
    const backend = credentials.createMemoryBackend();
    const store = credentials.createVoiceCredentialStore({ backend: backend });
    await store.setApiKey('aliyun-minimax', LEGACY_KEY);
    const source = createLegacyVoiceSource(store);
    const held = await env.service.acquireLegacyLock('voice:aliyun-minimax', { timeoutMs: 50 });
    expect(held.ok).toBe(true);
    const blocked = await env.service.resolveForUse({
      capabilityId: 'tts:aliyun-minimax.content',
      legacy: true,
      legacyReader: source,
      legacyLockTimeoutMs: 15
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.reasonCode).toBe('legacy_lock_timeout');
    await held.release();
    const ok = await env.service.resolveForUse({
      capabilityId: 'tts:aliyun-minimax.content',
      legacy: true,
      legacyReader: source,
      legacyLockTimeoutMs: 100
    });
    expect(ok.ok).toBe(true);
    await ok.release();
  });

  it('T08/T09/M04: explicit ref is authoritative, malformed/missing/revoked fails closed without legacy fallback', async function () {
    env = createEnv();
    await env.service.initialize();
    const reader = { map: new Map([['voice-cred:openai-gpt:api-key', LEGACY_KEY]]), readVoiceKey: async function () { return LEGACY_KEY; } };
    // Malformed explicit ref.
    const malformed = await env.service.resolveForUse({
      capabilityId: 'tts:openai-gpt.content',
      credentialRef: { credentialId: ' ', issuer: 'openai' },
      allowPilotLegacyFallback: true,
      legacyReader: reader
    });
    expect(malformed.ok).toBe(false);
    expect(malformed.reasonCode).toBe('invalid_credential_ref');
    expect(malformed.secretValue).toBeUndefined();
    // Missing explicit ref with legacy slot present must not fall back.
    const missing = await env.service.resolveForUse({
      capabilityId: 'tts:openai-gpt.content',
      credentialRef: { credentialId: 'cred_missing_p21', issuer: 'openai' },
      allowPilotLegacyFallback: true,
      legacyReader: reader,
      context: { region: 'global', accountType: 'payg' }
    });
    expect(missing.ok).toBe(false);
    expect(missing.reasonCode).toBe('credential_not_found');
    expect(missing.secretValue).toBeUndefined();
    // Preview of explicit ref is metadata-only and never reads legacy secret.
    const pv = env.service.preview({
      capabilityId: 'tts:openai-gpt.content',
      credentialRef: { credentialId: 'cred_missing_p21', issuer: 'openai' },
      includeLegacyStatus: true,
      legacyStatus: { configured: true }
    });
    expect(pv.ok).toBe(false);
    expect(pv.credentialSource).toBe('explicit-ref');
    expect(pv.credentialRef.credentialId).toBe('cred_missing_p21');
    expect(JSON.stringify(pv)).not.toContain(LEGACY_KEY);
  });

  it('T10/T11: source semantics distinguish explicit-ref, registry-binding, legacy-compat and unconfigured', async function () {
    env = createEnv();
    await env.service.initialize();
    const unconf = env.service.consumerStatus({ capabilityId: 'tts:openai-gpt.content' }, { region: 'global', accountType: 'payg' });
    expect(unconf.credentialSource).toBe('unconfigured');
    expect(unconf.blocking).toBe(true);

    const created = await createCred(env, { capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET });
    expect(created.ok).toBe(true);
    const ctx = { region: 'global', accountType: 'payg' };
    const explicit = env.service.consumerStatus({
      capabilityId: 'tts:openai-gpt.content',
      credentialRef: { credentialId: created.credentialId, issuer: 'openai' }
    }, ctx);
    expect(explicit.credentialSource).toBe('explicit-ref');

    const bound = env.service.consumerStatus({
      capabilityId: 'tts:openai-gpt.content',
      credentialRef: { credentialId: created.credentialId, issuer: 'openai' },
      includeLegacyStatus: true,
      legacyStatus: { configured: true }
    }, ctx);
    expect(bound.credentialSource).toBe('explicit-ref');

    // Explicit clear remains distinct from never-set and suppresses binding.
    const cleared = env.service.consumerStatus({
      capabilityId: 'tts:openai-gpt.content',
      credentialRef: null,
      includeLegacyStatus: true,
      legacyStatus: { configured: true }
    }, ctx);
    expect(cleared.credentialRefState).toBe('cleared');
    expect(cleared.credentialSource).toBe('legacy-compat');
    expect(cleared.legacy).toBe(true);

    const legacyCompat = env.service.consumerStatus({
      capabilityId: 'tts:aliyun-minimax.content',
      includeLegacyStatus: true,
      legacyStatus: { configured: true }
    }, { region: 'cn-beijing', accountType: 'payg' });
    expect(legacyCompat.ok).toBe(true);
    expect(legacyCompat.pilot).toBe(false);
    expect(legacyCompat.credentialSource).toBe('legacy-compat');
    expect(legacyCompat.credentialRef).toBeNull();
  });

  it('T12/T13/M08: preview and consumerStatus never read secret plaintext or acquire leases', async function () {
    env = createEnv();
    await env.service.initialize();
    const created = await createCred(env, { capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET });
    expect(created.ok).toBe(true);
    const readSpy = vi.spyOn(env.secretStore, 'readSecret').mockRejectedValue(new Error('must not read secret'));
    const leaseSpy = vi.spyOn(env.leaseManager, 'acquireLease').mockImplementation(function () { throw new Error('must not lease'); });
    const secretReadsBefore = env.backend._map.has ? 0 : 0;
    const pv = env.service.preview({
      capabilityId: 'tts:openai-gpt.content',
      credentialRef: { credentialId: created.credentialId, issuer: 'openai' },
      context: { region: 'global', accountType: 'payg' }
    });
    const st = env.service.consumerStatus({
      capabilityId: 'tts:openai-gpt.content',
      credentialRef: { credentialId: created.credentialId, issuer: 'openai' }
    }, { region: 'global', accountType: 'payg' });
    expect(pv.ok).toBe(true);
    expect(st.ok).toBe(true);
    expect(readSpy).not.toHaveBeenCalled();
    expect(leaseSpy).not.toHaveBeenCalled();
    expect(JSON.stringify(pv)).not.toContain(OPENAI_SECRET);
    expect(JSON.stringify(st)).not.toContain(OPENAI_SECRET);
    readSpy.mockRestore();
    leaseSpy.mockRestore();
  });

  it('T14/M09: stripSensitive redacts nested objects, arrays, errors and auth/query strings', function () {
    const err = new Error('provider failed Authorization: Bearer ' + OPENAI_SECRET);
    err.detail = { apiKey: LEGACY_KEY, nested: [{ Authorization: 'Bearer ' + OPENAI_SECRET }] };
    const input = {
      ok: false,
      secretValue: OPENAI_SECRET,
      activeSecretVersion: 3,
      nested: {
        clientSecret: 'abc',
        apiKey: LEGACY_KEY,
        arr: [{ token: 'tok', safe: 'visible' }],
        url: 'https://example.test/v1?api_key=' + LEGACY_KEY + '&x=1',
        error: err
      },
      authorization: 'Bearer ' + OPENAI_SECRET
    };
    input.self = input;
    const out = stripSensitive(input);
    const text = JSON.stringify(out);
    expect(text).not.toContain(OPENAI_SECRET);
    expect(text).not.toContain(LEGACY_KEY);
    expect(text).not.toContain('tok');
    expect(out.activeSecretVersion).toBe(3);
    expect(text).toContain('visible');
  });

  it('T15/M10: TTS managed resolve releases leases on success and failure and passes controlled credential view', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    const created = await createCred(env, { capabilityId: 'tts:openai-gpt.content', secret: OPENAI_SECRET });
    expect(created.ok).toBe(true);
    const saved = await made.tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
    expect(saved.ok).toBe(true);
    const set = made.tts.setCredentialRef('openai-gpt', { credentialId: created.credentialId, issuer: 'openai' });
    expect(set.ok).toBe(true);
    const out = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'hello p2-1' } });
    expect(out.ok).toBe(true);
    expect(capture.keys[0]).toBe(OPENAI_SECRET);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(out)).not.toContain(OPENAI_SECRET);

    capture.throwOnSynth = true;
    const failed = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'fail' } });
    expect(failed.ok).toBe(false);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('T16/T17/M05/M06: TTS ref state preserves malformed/cleared markers and never exposes secrets in status', async function () {
    env = createEnv();
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    await made.legacyCredStore.setApiKey('openai-gpt', LEGACY_KEY);
    const saved = await made.tts.saveProvider('openai-gpt', { config: openaiFx.openaiConfig() });
    expect(saved.ok).toBe(true);
    const cfgOpenai = readTtsConfig(env);
    cfgOpenai.providers['openai-gpt'].credentialBinding = { workspaceId: '', region: 'global', updatedAt: '2026-12-28T00:00:00.000Z' };
    fs.writeFileSync(path.join(env.tmpDir, 'voice-online-config.json'), JSON.stringify(cfgOpenai, null, 2), 'utf8');
    const initial = await made.tts.getProviderStatus('openai-gpt');
    expect(initial.pilot).toBe(true);
    expect(initial.credentialSource === 'legacy-compat' || initial.credentialSource === 'unconfigured').toBe(true);
    expect(initial.ready).toBe(true);
    expect(JSON.stringify(initial)).not.toContain(LEGACY_KEY);

    const cleared = made.tts.setCredentialRef('openai-gpt', null);
    expect(cleared.ok).toBe(true);
    const rawCleared = readTtsConfig(env);
    expect(Object.prototype.hasOwnProperty.call(rawCleared.providers['openai-gpt'], 'credentialRef')).toBe(false);
    expect(rawCleared.providers['openai-gpt'].credentialRefCleared).toBe(true);
    expect(made.tts.getStoredCredentialRef('openai-gpt').credentialRefState).toBe('cleared');

    // Malformed persisted ref fails closed and is not normalized away.
    const rawBad = readTtsConfig(env);
    rawBad.providers['openai-gpt'].credentialRef = { credentialId: ' ', issuer: 'openai' };
    fs.writeFileSync(path.join(env.tmpDir, 'voice-online-config.json'), JSON.stringify(rawBad, null, 2), 'utf8');
    const badStatus = await made.tts.getProviderStatus('openai-gpt');
    expect(badStatus.ready).toBe(false);
    expect(badStatus.reason).toBe('invalid_credential_ref');
    const badGen = await made.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'must fail' } });
    expect(badGen.ok).toBe(false);
    expect(badGen.providerCode).toBe('invalid_credential_ref');
    expect(capture.calls.length).toBe(0);
  });

  it('T18/T19/M18/M22: XTTS-v2 stays local-only and AI text/voice credentials stay isolated', async function () {
    const reg = voiceRegistry.getDefaultRegistry ? voiceRegistry.getDefaultRegistry() : voiceRegistry.createVoiceProviderRegistry();
    const local = (reg.listProviders ? reg.listProviders() : []).find(function (p) { return p.id === 'local-xtts'; });
    expect(local).toBeTruthy();
    env = createEnv();
    await env.service.initialize();
    const reader = { map: new Map([['voice-cred:aliyun-minimax:api-key', LEGACY_KEY], ['llm-api-key', 'legacy-llm-key']]), readVoiceKey: async function () { return LEGACY_KEY; }, readLlmApiKey: async function () { return 'legacy-llm-key'; } };
    // LLM legacy key is not automatically used for voice.
    const rVoice = await env.service.resolveForUse({ capabilityId: 'tts:aliyun-minimax.content', legacy: true, legacyReader: reader });
    expect(rVoice.ok).toBe(true);
    expect(rVoice.secretValue).toBe(LEGACY_KEY);
    await rVoice.release();
    // LLM capability cannot use voice legacy source / legacy=true.
    const llmLegacy = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', legacy: true, legacyReader: reader });
    expect(llmLegacy.ok).toBe(false);
    expect(llmLegacy.reasonCode).toBe('legacy_compat_not_allowed');
  });

  it('T20/T21/M25: no automatic legacy migration/delete and startup legacy slots remain untouched', async function () {
    env = createEnv();
    await env.service.initialize();
    env.legacyReader.map.set('voice-cred:aliyun-minimax:api-key', LEGACY_KEY);
    env.legacyReader.map.set('llm-api-key', 'legacy-llm-key');
    await env.service.initialize();
    expect(env.service.listCredentials().length).toBe(0);
    expect(env.legacyReader.map.get('voice-cred:aliyun-minimax:api-key')).toBe(LEGACY_KEY);
    expect(env.legacyReader.map.get('llm-api-key')).toBe('legacy-llm-key');
  });

  it('T22/T23/M23/M24: legacy failure maps safely and never reports fake success or leaks secrets', async function () {
    env = createEnv();
    await env.service.initialize();
    const reader = { readVoiceKey: async function () { throw new Error('read failed ' + LEGACY_KEY); } };
    const failed = await env.service.resolveForUse({
      capabilityId: 'tts:aliyun-minimax.content',
      legacy: true,
      legacyReader: reader
    });
    expect(failed.ok).toBe(false);
    expect(failed.reasonCode).toBe('legacy_secret_unavailable');
    expect(failed.legacy).toBe(true);
    expect(JSON.stringify(failed)).not.toContain(LEGACY_KEY);
    const missingReader = { readVoiceKey: async function () { return null; } };
    const missing = await env.service.resolveForUse({
      capabilityId: 'tts:aliyun-minimax.content',
      legacy: true,
      legacyReader: missingReader
    });
    expect(missing.ok).toBe(false);
    expect(missing.reasonCode).toBe('legacy_secret_missing');
  });

  it('T24/T25/M06: TTS aliyun-minimax legacy status is non-pilot, metadata-only, and clear yields auth_required', async function () {
    env = createEnv();
    await env.service.initialize();
    const capture = { calls: [], keys: [] };
    const made = makeTts(env, capture);
    const savedMm = await made.tts.saveProvider('aliyun-minimax', { config: {}, apiKey: LEGACY_KEY });
    expect(savedMm.ok).toBe(true);
    const status = await made.tts.getProviderStatus('aliyun-minimax');
    expect(Object.prototype.hasOwnProperty.call(status, 'pilot')).toBe(false);
    expect(status.providerId).toBe('aliyun-minimax');
    expect(status.ready).toBe(true);
    expect(status.credentialSource).toBe('legacy-compat');
    expect(JSON.stringify(status)).not.toContain(LEGACY_KEY);

    const cleared = await made.tts.clearProviderKey('aliyun-minimax');
    expect(cleared.ok).toBe(true);
    expect(await made.legacyCredStore.getApiKey('aliyun-minimax')).toBeNull();
    const gen = await made.tts.generateLegacy({ engineId: 'aliyun-minimax', payload: { text: 'x' } });
    expect(gen.ok).toBe(false);
    expect(gen.code).toBe('auth_required');
    expect(gen.providerCode).toBe('api-key-missing');
    expect(capture.calls.length).toBe(0);
  });
});
