'use strict';

// ROKIT-UNIVERSAL-ONLINE-VOICE-P2-1-LEGACY-LOCK-FIX-001
// Legacy Lock concurrency regression tests T01–T18.
// Isolated temp dirs/SQLite/memory credential backend/mock TTS only.
// Never touches real credentials, keytar, production data or provider networks.

const path = require('path');
const { createEnv } = require('./helpers/ai-credential-fixture');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const credentials = require('../electron/voice/credentials');
const { registerSecretsIpc } = require('../electron/secrets-ipc');

const LEGACY_KEY = 'legacy-voice-key-p21-lock-0123456789abcdef';
const NEW_KEY = 'new-voice-key-p21-lock-fedcba9876543210';
const LLM_KEY = 'legacy-llm-key-p21-lock-0123456789abcdef';
const LLM_KEY_2 = 'legacy-llm-key-p21-lock-2-fedcba9876543210';

const OPENAI_CAP = 'tts:openai-gpt.content';
const OPENAI_PROVIDER = 'openai-gpt';
const GEMINI_CAP = 'tts:google-gemini.content';
const GEMINI_PROVIDER = 'google-gemini';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
  return { promise: promise, resolve: resolve, reject: reject };
}

function delay(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function adoptOpenAiVoice(env, extra) {
  return env.service.adoptLegacy(Object.assign({
    sourceKind: 'voice-legacy',
    sourceProviderId: OPENAI_PROVIDER,
    targetCapabilityId: OPENAI_CAP,
    productScopeConfirm: true,
    scope: { accountType: 'payg' }
  }, extra || {}));
}

function adoptOpenAiLlm(env, extra) {
  return env.service.adoptLegacy(Object.assign({
    sourceKind: 'llm-api-key',
    targetCapabilityId: 'llm:openai.chat',
    productScopeConfirm: ['openai-chat-completions'],
    scope: { accountType: 'payg' }
  }, extra || {}));
}

function makeFakeCatalog() {
  return {
    resolveConfig: function (cfg) { return cfg; },
    createContentAdapter: function () {
      return {
        synthesize: async function () {
          throw new Error('real synthesis must not be used in lock tests');
        }
      };
    }
  };
}

function makeFakeAudioStore() {
  return {
    storeVoiceAudioResult: function () {
      return { audioRef: 'aref_lock_test', storage: 'inline', metadata: { mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 100 } };
    },
    readBuffer: function () { return Buffer.from('RIFF-fake-wav', 'utf8'); }
  };
}

function makeTts(env, opts) {
  const o = opts || {};
  const backend = o.backend || credentials.createMemoryBackend();
  const store = o.credentialStore || credentials.createVoiceCredentialStore({ backend: backend });
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: store,
    aiCredentials: Object.prototype.hasOwnProperty.call(o, 'aiCredentials') ? o.aiCredentials : env.service,
    legacyLockTimeoutMs: o.legacyLockTimeoutMs === undefined ? 30 : o.legacyLockTimeoutMs,
    catalog: makeFakeCatalog(),
    audioStore: makeFakeAudioStore(),
    timeoutMs: 1000
  });
  return { tts: tts, store: store, backend: backend };
}

function sharedStore(env, opts) {
  const o = opts || {};
  const backend = o.backend || credentials.createMemoryBackend();
  const store = credentials.createVoiceCredentialStore({
    backend: backend,
    acquireLegacyLock: function (key, lockOpts) {
      return env.service.acquireLegacyLock(key, lockOpts);
    },
    legacyLockTimeoutMs: o.legacyLockTimeoutMs === undefined ? 20 : o.legacyLockTimeoutMs
  });
  return { store: store, backend: backend };
}

function seedMigrationOp(env, opts) {
  const o = opts || {};
  const phase = o.phase || 'prepared';
  const opId = env.registry.newId('op_');
  const credId = env.registry.newId('cred_');
  const scope = {
    region: 'global', workspaceId: null, accountType: 'payg',
    productScope: ['openai-realtime-content-tts'],
    apiProducts: ['openai-realtime-content-tts']
  };
  const snapshot = {
    sourceKind: 'voice-legacy',
    sourceProviderId: OPENAI_PROVIDER,
    sourceAccount: 'voice-cred:' + OPENAI_PROVIDER + ':api-key',
    targetCapabilityId: OPENAI_CAP,
    consumerId: 'voice:' + OPENAI_PROVIDER,
    issuer: 'openai',
    label: 'seeded',
    scope: scope,
    confirmedProducts: ['openai-realtime-content-tts'],
    authScheme: null,
    credentialId: credId,
    originalBindings: []
  };
  const now = env.clock.iso();
  env.registry.run(
    `INSERT INTO ai_credentials
       (credential_id, issuer, label, status, credential_version, active_secret_version,
        scope_revision, scope_fingerprint, scope_json, legacy_origin_json,
        operation_lock, operation_op_id, created_at, updated_at, rotated_at, revoked_at, deleted_at)
     VALUES (?, ?, ?, 'pending_migration', 1, NULL, 0, ?, ?, ?, 'migration', ?, ?, ?, NULL, NULL, NULL)`,
    [
      credId, 'openai', 'seeded',
      env.registry.computeScopeFingerprint('openai', scope),
      JSON.stringify(scope),
      JSON.stringify({ sourceKind: 'voice-legacy', providerId: OPENAI_PROVIDER, account: snapshot.sourceAccount }),
      opId, now, now
    ]
  );
  env.registry.run(
    `INSERT INTO ai_credential_operations
       (operation_id, kind, credential_id, source_credential_id, target_credential_version,
        phase, status, operation_snapshot, completed_actions, pending_actions, last_error,
        created_at, updated_at, completed_at)
     VALUES (?, 'migration', ?, NULL, 1, ?, 'in_progress', ?, ?, ?, NULL, ?, ?, NULL)`,
    [
      opId, credId, phase, JSON.stringify(snapshot), JSON.stringify([]),
      JSON.stringify(['write_target_secret', 'verify_target_secret', 'activate_and_bind']),
      now, now
    ]
  );
  if (phase !== 'prepared') {
    env.backend._map.set('Rokit|ai-cred:' + credId + ':v1', o.secret || LEGACY_KEY);
  }
  return { opId: opId, credId: credId, snapshot: snapshot, scope: scope };
}

async function captureError(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e;
  }
}

describe('P2-1 Legacy Lock concurrency fix (T01–T18)', function () {
  let env;

  afterEach(function () {
    if (env) { env.cleanup(); env = null; }
  });

  it('T01: adoptLegacy holds the lock after reading the old key; TTS clear times out and succeeds after release', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    const mem = credentials.createMemoryBackend();
    const oldStore = credentials.createVoiceCredentialStore({ backend: mem });
    await oldStore.setApiKey(OPENAI_PROVIDER, LEGACY_KEY);
    env.legacyReader.readVoiceKey = async function (pid) {
      return pid === OPENAI_PROVIDER ? oldStore.getApiKey(pid) : null;
    };
    const made = makeTts(env, { credentialStore: oldStore, legacyLockTimeoutMs: 30 });

    const origWrite = env.secretStore.writeSecret.bind(env.secretStore);
    const entered = deferred();
    const gate = deferred();
    let pauseOnce = true;
    env.secretStore.writeSecret = async function () {
      if (pauseOnce) {
        pauseOnce = false;
        entered.resolve();
        await gate.promise;
      }
      return origWrite.apply(null, arguments);
    };

    const adoptP = adoptOpenAiVoice(env);
    await entered.promise;
    // Old key has been read; migration is paused before SecretStore write.
    expect(env.service.legacyLockManager.isLocked('voice:' + OPENAI_PROVIDER)).toBe(true);

    const blocked = await made.tts.clearProviderKey(OPENAI_PROVIDER);
    expect(blocked.ok).toBe(false);
    expect(blocked.providerCode).toBe('legacy_lock_timeout');
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBe(LEGACY_KEY);

    gate.resolve();
    const adopted = await adoptP;
    expect(adopted.ok).toBe(true);
    expect(adopted.credential.status).toBe('active');
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBe(LEGACY_KEY);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);

    const cleared = await made.tts.clearProviderKey(OPENAI_PROVIDER);
    expect(cleared.ok).toBe(true);
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBeNull();
  });

  it('T02: during migration, direct shared store setApiKey times out and serializes after migration', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    const shared = sharedStore(env, { legacyLockTimeoutMs: 20 });
    await shared.store.setApiKey(OPENAI_PROVIDER, LEGACY_KEY);
    env.legacyReader.readVoiceKey = async function (pid) {
      return pid === OPENAI_PROVIDER ? shared.store.getApiKey(pid) : null;
    };

    const origWrite = env.secretStore.writeSecret.bind(env.secretStore);
    const entered = deferred();
    const gate = deferred();
    let pauseOnce = true;
    env.secretStore.writeSecret = async function () {
      if (pauseOnce) {
        pauseOnce = false;
        entered.resolve();
        await gate.promise;
      }
      return origWrite.apply(null, arguments);
    };

    const adoptP = adoptOpenAiVoice(env);
    await entered.promise;
    const err = await captureError(function () {
      return shared.store.setApiKey(OPENAI_PROVIDER, NEW_KEY);
    });
    expect(err).toBeTruthy();
    expect(err.providerCode).toBe('legacy_lock_timeout');
    expect(await shared.store.getApiKey(OPENAI_PROVIDER)).toBe(LEGACY_KEY);

    gate.resolve();
    const adopted = await adoptP;
    expect(adopted.ok).toBe(true);
    expect(env.backend._map.get('Rokit|ai-cred:' + adopted.credentialId + ':v1')).toBe(LEGACY_KEY);
    expect(await shared.store.getApiKey(OPENAI_PROVIDER)).toBe(LEGACY_KEY);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);

    const savedAfter = await shared.store.setApiKey(OPENAI_PROVIDER, NEW_KEY);
    expect(savedAfter.ok).toBe(true);
    expect(await shared.store.getApiKey(OPENAI_PROVIDER)).toBe(NEW_KEY);
    expect(env.backend._map.get('Rokit|ai-cred:' + adopted.credentialId + ':v1')).toBe(LEGACY_KEY);
  });

  it('T03: rotateSecret/deleteSecret/deleteAll are blocked while the shared lock is held', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    const shared = sharedStore(env, { legacyLockTimeoutMs: 20 });
    await shared.store.setApiKey('aliyun-minimax', LEGACY_KEY);

    const held = await env.service.acquireLegacyLock('voice:aliyun-minimax', { timeoutMs: 1000 });
    expect(held.ok).toBe(true);

    const e1 = await captureError(function () { return shared.store.rotateSecret('aliyun-minimax', NEW_KEY, {}); });
    expect(e1 && e1.providerCode).toBe('legacy_lock_timeout');
    const e2 = await captureError(function () { return shared.store.deleteSecret('aliyun-minimax', {}); });
    expect(e2 && e2.providerCode).toBe('legacy_lock_timeout');
    const e3 = await captureError(function () { return shared.store.deleteAll('aliyun-minimax'); });
    expect(e3 && e3.providerCode).toBe('legacy_lock_timeout');
    expect(await shared.store.getApiKey('aliyun-minimax')).toBe(LEGACY_KEY);

    await held.release();
    expect(env.service.legacyLockManager.activeCount()).toBe(0);

    const rotated = await shared.store.rotateSecret('aliyun-minimax', NEW_KEY, {});
    expect(rotated.ok).toBe(true);
    expect(rotated.rotated).toBe(true);
    expect(await shared.store.getApiKey('aliyun-minimax')).toBe(NEW_KEY);
    const del = await shared.store.deleteSecret('aliyun-minimax', {});
    expect(del.ok).toBe(true);
    expect(await shared.store.getApiKey('aliyun-minimax')).toBeNull();
    await shared.store.setApiKey('aliyun-minimax', LEGACY_KEY);
    const delAll = await shared.store.deleteAll('aliyun-minimax');
    expect(delAll.ok).toBe(true);
    expect(await shared.store.getApiKey('aliyun-minimax')).toBeNull();
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });

  it('T04: migration compensation releases the lock, retains old slot and leaks no secret', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    const mem = credentials.createMemoryBackend();
    const oldStore = credentials.createVoiceCredentialStore({ backend: mem });
    await oldStore.setApiKey(OPENAI_PROVIDER, LEGACY_KEY);
    env.legacyReader.readVoiceKey = async function (pid) {
      return pid === OPENAI_PROVIDER ? oldStore.getApiKey(pid) : null;
    };
    const made = makeTts(env, { credentialStore: oldStore, legacyLockTimeoutMs: 30 });

    const origWrite = env.secretStore.writeSecret.bind(env.secretStore);
    env.secretStore.writeSecret = async function () {
      return { ok: false, persisted: false, errorCode: 'keytar_unavailable' };
    };

    const res = await adoptOpenAiVoice(env);
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('keytar_unavailable');
    expect(res.compensated).toBe(true);
    expect(JSON.stringify(res)).not.toContain(LEGACY_KEY);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBe(LEGACY_KEY);
    const ops = env.registry.listRecoverableOperations();
    expect(ops.length).toBe(1);
    expect(ops[0].phase).toBe('failed');
    expect(ops[0].status).toBe('failed');
    const failedOp = env.registry.all('SELECT * FROM ai_credential_operations')[0];
    expect(failedOp.phase).toBe('failed');
    expect(failedOp.status).toBe('failed');
    expect(env.registry.getCredential(res.credentialId).operationLock).toBeNull();
    expect(JSON.stringify(env.service.legacyAuditLog)).not.toContain(LEGACY_KEY);

    env.secretStore.writeSecret = origWrite;
    const cleared = await made.tts.clearProviderKey(OPENAI_PROVIDER);
    expect(cleared.ok).toBe(true);
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBeNull();
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });

  it('T05: AbortSignal pre-abort, wait-abort and post-read abort all fail closed and release', async function () {
    env = createEnv({ legacyLockTimeoutMs: 250 });
    await env.service.initialize();
    env.legacyReader.map.set('voice-cred:' + OPENAI_PROVIDER + ':api-key', LEGACY_KEY);

    // 1) Pre-aborted signal: never acquires/reads.
    const pre = new AbortController();
    pre.abort();
    const r1 = await adoptOpenAiVoice(env, { signal: pre.signal });
    expect(r1.ok).toBe(false);
    expect(r1.reasonCode).toBe('legacy_lock_aborted');
    expect(env.service.listCredentials().length).toBe(0);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);

    // 2) Abort while queued behind a held lock.
    const held = await env.service.acquireLegacyLock('voice:' + OPENAI_PROVIDER, { timeoutMs: 1000 });
    expect(held.ok).toBe(true);
    const waiting = new AbortController();
    const waitP = adoptOpenAiVoice(env, { signal: waiting.signal });
    await delay(20);
    waiting.abort();
    const r2 = await waitP;
    expect(r2.ok).toBe(false);
    expect(r2.reasonCode).toBe('legacy_lock_aborted');
    await held.release();
    expect(env.service.legacyLockManager.activeCount()).toBe(0);

    // 3) Abort after the legacy read resolves: no credential/migration may be created.
    const readEntered = deferred();
    const readGate = deferred();
    env.legacyReader.readVoiceKey = async function () {
      readEntered.resolve();
      await readGate.promise;
      return LEGACY_KEY;
    };
    const duringRead = new AbortController();
    const readP = adoptOpenAiVoice(env, { abortSignal: duringRead.signal });
    await readEntered.promise;
    duringRead.abort();
    readGate.resolve();
    const r3 = await readP;
    expect(r3.ok).toBe(false);
    expect(r3.reasonCode).toBe('legacy_lock_aborted');
    expect(env.service.listCredentials().length).toBe(0);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
    expect(JSON.stringify(r3)).not.toContain(LEGACY_KEY);
  });

  it('T06: adoptLegacy fails closed on lock timeout and succeeds after the lock is released', async function () {
    env = createEnv({ legacyLockTimeoutMs: 40 });
    await env.service.initialize();
    env.legacyReader.map.set('voice-cred:' + OPENAI_PROVIDER + ':api-key', LEGACY_KEY);

    const held = await env.service.acquireLegacyLock('voice:' + OPENAI_PROVIDER, { timeoutMs: 1000 });
    expect(held.ok).toBe(true);
    const blocked = await adoptOpenAiVoice(env);
    expect(blocked.ok).toBe(false);
    expect(blocked.reasonCode).toBe('legacy_lock_timeout');
    expect(env.service.listCredentials().length).toBe(0);
    expect(env.service.legacyLockManager.isLocked('voice:' + OPENAI_PROVIDER)).toBe(true);

    await held.release();
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
    const ok = await adoptOpenAiVoice(env);
    expect(ok.ok).toBe(true);
    expect(ok.credential.status).toBe('active');
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });

  it('T07: two concurrent adoptLegacy calls are idempotent and share one credential', async function () {
    env = createEnv({ legacyLockTimeoutMs: 1000 });
    await env.service.initialize();
    env.legacyReader.map.set('voice-cred:' + OPENAI_PROVIDER + ':api-key', LEGACY_KEY);

    const pair = await Promise.all([adoptOpenAiVoice(env), adoptOpenAiVoice(env)]);
    expect(pair[0].ok).toBe(true);
    expect(pair[1].ok).toBe(true);
    expect(pair[0].credentialId).toBeTruthy();
    expect(pair[0].credentialId).toBe(pair[1].credentialId);
    const alreadyCount = pair.filter(function (r) { return r.alreadyMigrated === true; }).length;
    expect(alreadyCount).toBe(1);
    expect(env.service.listCredentials().length).toBe(1);
    expect(env.registry.all("SELECT * FROM ai_credential_operations WHERE kind = 'migration' AND status = 'completed'").length).toBe(1);
    expect(env.legacyReader.map.get('voice-cred:' + OPENAI_PROVIDER + ':api-key')).toBe(LEGACY_KEY);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });

  it('T08: read-back mismatch compensates, releases the lock, retains old slot and allows later operations', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    const mem = credentials.createMemoryBackend();
    const oldStore = credentials.createVoiceCredentialStore({ backend: mem });
    await oldStore.setApiKey(OPENAI_PROVIDER, LEGACY_KEY);
    env.legacyReader.readVoiceKey = async function (pid) {
      return pid === OPENAI_PROVIDER ? oldStore.getApiKey(pid) : null;
    };
    const made = makeTts(env, { credentialStore: oldStore, legacyLockTimeoutMs: 30 });

    const origRead = env.secretStore.readSecret.bind(env.secretStore);
    env.secretStore.readSecret = async function () {
      return { ok: true, value: 'mismatched-read-back-value' };
    };
    const res = await adoptOpenAiVoice(env);
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('secret_verification_failed');
    expect(res.compensated).toBe(true);
    expect(JSON.stringify(res)).not.toContain(LEGACY_KEY);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBe(LEGACY_KEY);
    expect(env.backend._map.has('Rokit|ai-cred:' + res.credentialId + ':v1')).toBe(false);
    expect(env.registry.getCredential(res.credentialId).status).toBe('pending_migration');
    expect(env.registry.getCredential(res.credentialId).operationLock).toBeNull();

    env.secretStore.readSecret = origRead;
    const cleared = await made.tts.clearProviderKey(OPENAI_PROVIDER);
    expect(cleared.ok).toBe(true);
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBeNull();
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });

  it('T09: recoverOperation holds the shared lock across migration and blocks concurrent TTS clear', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    const mem = credentials.createMemoryBackend();
    const oldStore = credentials.createVoiceCredentialStore({ backend: mem });
    await oldStore.setApiKey(OPENAI_PROVIDER, LEGACY_KEY);
    env.legacyReader.readVoiceKey = async function (pid) {
      return pid === OPENAI_PROVIDER ? oldStore.getApiKey(pid) : null;
    };
    const made = makeTts(env, { credentialStore: oldStore, legacyLockTimeoutMs: 30 });
    const seeded = seedMigrationOp(env, { phase: 'prepared' });

    const origWrite = env.secretStore.writeSecret.bind(env.secretStore);
    const entered = deferred();
    const gate = deferred();
    let pauseOnce = true;
    env.secretStore.writeSecret = async function () {
      if (pauseOnce) {
        pauseOnce = false;
        entered.resolve();
        await gate.promise;
      }
      return origWrite.apply(null, arguments);
    };

    const recP = env.coordinator.recoverOperation(seeded.opId);
    await entered.promise;
    expect(env.service.legacyLockManager.isLocked('voice:' + OPENAI_PROVIDER)).toBe(true);

    const blocked = await made.tts.clearProviderKey(OPENAI_PROVIDER);
    expect(blocked.ok).toBe(false);
    expect(blocked.providerCode).toBe('legacy_lock_timeout');
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBe(LEGACY_KEY);

    gate.resolve();
    const rec = await recP;
    expect(rec.ok).toBe(true);
    expect(env.registry.getCredential(seeded.credId).status).toBe('active');
    expect(env.registry.getBinding('voice:' + OPENAI_PROVIDER, OPENAI_CAP).credentialRef.credentialId).toBe(seeded.credId);
    expect(env.backend._map.get('Rokit|ai-cred:' + seeded.credId + ':v1')).toBe(LEGACY_KEY);
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBe(LEGACY_KEY);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);

    const cleared = await made.tts.clearProviderKey(OPENAI_PROVIDER);
    expect(cleared.ok).toBe(true);
    expect(await oldStore.getApiKey(OPENAI_PROVIDER)).toBeNull();
  });

  it('T10: recoverOperation fails closed on lock timeout and resumes after release', async function () {
    env = createEnv({ legacyLockTimeoutMs: 40 });
    await env.service.initialize();
    env.legacyReader.map.set('voice-cred:' + OPENAI_PROVIDER + ':api-key', LEGACY_KEY);
    const seeded = seedMigrationOp(env, { phase: 'prepared' });

    const held = await env.service.acquireLegacyLock('voice:' + OPENAI_PROVIDER, { timeoutMs: 1000 });
    expect(held.ok).toBe(true);
    const blocked = await env.coordinator.recoverOperation(seeded.opId);
    expect(blocked.ok).toBe(false);
    expect(blocked.reasonCode).toBe('legacy_lock_timeout');
    expect(env.registry.getOperation(seeded.opId).phase).toBe('prepared');
    expect(env.registry.getCredential(seeded.credId).status).toBe('pending_migration');
    expect(env.legacyReader.map.get('voice-cred:' + OPENAI_PROVIDER + ':api-key')).toBe(LEGACY_KEY);

    await held.release();
    const rec = await env.coordinator.recoverOperation(seeded.opId);
    expect(rec.ok).toBe(true);
    expect(env.registry.getCredential(seeded.credId).status).toBe('active');
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });

  it('T11/T12: different providers/keys do not block each other; the same provider serializes', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    env.legacyReader.map.set('voice-cred:' + GEMINI_PROVIDER + ':api-key', LEGACY_KEY);
    env.legacyReader.map.set('llm-api-key', LLM_KEY);
    env.legacyReader.map.set('voice-cred:' + OPENAI_PROVIDER + ':api-key', 'openai-old-key');
    const shared = sharedStore(env, { legacyLockTimeoutMs: 20 });

    const held = await env.service.acquireLegacyLock('voice:' + OPENAI_PROVIDER, { timeoutMs: 1000 });
    expect(held.ok).toBe(true);

    // Different provider voice legacy lock is free.
    const gemini = await env.service.adoptLegacy({
      sourceKind: 'voice-legacy',
      sourceProviderId: GEMINI_PROVIDER,
      targetCapabilityId: GEMINI_CAP,
      productScopeConfirm: true,
      scope: { accountType: 'payg' }
    });
    expect(gemini.ok).toBe(true);
    expect(gemini.credential.issuer).toBe('google-ai-studio');

    // llm-api-key uses a different lock key and is not blocked.
    const llm = await adoptOpenAiLlm(env);
    expect(llm.ok).toBe(true);
    expect(llm.credential.status).toBe('active');

    // Different provider store write succeeds while openai-gpt lock is held.
    const other = await shared.store.setApiKey('aliyun-minimax', NEW_KEY);
    expect(other.ok).toBe(true);

    // Same provider store write waits on the same key and times out.
    const sameErr = await captureError(function () {
      return shared.store.setApiKey(OPENAI_PROVIDER, NEW_KEY);
    });
    expect(sameErr && sameErr.providerCode).toBe('legacy_lock_timeout');

    await held.release();
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
    const sameAfter = await shared.store.setApiKey(OPENAI_PROVIDER, NEW_KEY);
    expect(sameAfter.ok).toBe(true);
    expect(await shared.store.getApiKey(OPENAI_PROVIDER)).toBe(NEW_KEY);
  });

  it('T13: lock keys are canonical and audit records contain no secrets', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    env.legacyReader.map.set('voice-cred:' + OPENAI_PROVIDER + ':api-key', LEGACY_KEY);
    env.legacyReader.map.set('llm-api-key', LLM_KEY);

    const invalid = await env.service.acquireLegacyLock('   ', { timeoutMs: 20 });
    expect(invalid.ok).toBe(false);
    expect(invalid.reasonCode).toBe('invalid_legacy_lock_key');

    const v = await adoptOpenAiVoice(env);
    expect(v.ok).toBe(true);
    const l = await adoptOpenAiLlm(env);
    expect(l.ok).toBe(true);

    const audit = env.service.legacyAuditLog;
    expect(audit.length).toBeGreaterThan(0);
    const keys = new Set();
    let acquiredCount = 0;
    let releasedCount = 0;
    for (const e of audit) {
      if (e && e.key) keys.add(e.key);
      if (e && e.action === 'acquired') acquiredCount += 1;
      if (e && e.action === 'released') releasedCount += 1;
    }
    expect(keys.has('voice:' + OPENAI_PROVIDER)).toBe(true);
    expect(keys.has('llm-api-key')).toBe(true);
    expect(acquiredCount).toBeGreaterThanOrEqual(2);
    expect(releasedCount).toBeGreaterThanOrEqual(2);
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain(LEGACY_KEY);
    expect(serialized).not.toContain(LLM_KEY);
    expect(serialized).not.toMatch(/Bearer|Authorization/i);
  });

  it('T14: secrets-ipc llm-api-key writes/clears share llm-api-key lock, fail closed and stay isolated', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    const handlers = new Map();
    const ipcMain = { handle: function (channel, fn) { handlers.set(channel, fn); } };
    const secretsStub = {
      setApiKey: vi.fn(async function () { return true; }),
      clearApiKey: vi.fn(async function () { return true; }),
      getApiKey: vi.fn(async function () { return ''; }),
      hasNative: vi.fn(function () { return true; })
    };
    const storeStub = { clearPlaintextApiKey: vi.fn(function () {}) };
    const lockedKeys = [];
    registerSecretsIpc(ipcMain, {
      secrets: secretsStub,
      getStore: function () { return storeStub; },
      acquireLegacyLock: function (key, opts) {
        lockedKeys.push(key);
        return env.service.acquireLegacyLock(key, opts);
      },
      legacyLockTimeoutMs: 20
    });
    const setApiKey = handlers.get('secrets:set-api-key');
    const clearApiKey = handlers.get('secrets:clear-api-key');
    expect(typeof setApiKey).toBe('function');
    expect(typeof clearApiKey).toBe('function');

    const held = await env.service.acquireLegacyLock('llm-api-key', { timeoutMs: 1000 });
    expect(held.ok).toBe(true);
    const blockedSet = await setApiKey({}, LLM_KEY);
    expect(blockedSet.ok).toBe(false);
    expect(blockedSet.persisted).toBe(false);
    expect(blockedSet.error).toBe('legacy_lock_timeout');
    expect(secretsStub.setApiKey).not.toHaveBeenCalled();
    const blockedClear = await clearApiKey({});
    expect(blockedClear.ok).toBe(false);
    expect(blockedClear.persisted).toBe(false);
    expect(blockedClear.error).toBe('legacy_lock_timeout');
    expect(secretsStub.clearApiKey).not.toHaveBeenCalled();
    expect(storeStub.clearPlaintextApiKey).not.toHaveBeenCalled();
    await held.release();

    const okSet = await setApiKey({}, LLM_KEY);
    expect(okSet).toEqual({ ok: true, persisted: true });
    expect(secretsStub.setApiKey).toHaveBeenCalledWith(LLM_KEY);
    expect(storeStub.clearPlaintextApiKey).toHaveBeenCalledTimes(1);
    const okClear = await clearApiKey({});
    expect(okClear).toEqual({ ok: true });
    expect(secretsStub.clearApiKey).toHaveBeenCalledTimes(1);
    expect(storeStub.clearPlaintextApiKey).toHaveBeenCalledTimes(2);

    // A held voice lock does not block llm-api-key writes, and secrets IPC
    // never touches Voice credentials or auto-migrates them.
    const voiceHeld = await env.service.acquireLegacyLock('voice:' + OPENAI_PROVIDER, { timeoutMs: 1000 });
    const isolated = await setApiKey({}, LLM_KEY_2);
    expect(isolated.ok).toBe(true);
    await voiceHeld.release();
    expect(env.service.listCredentials().length).toBe(0);
    expect(lockedKeys.length).toBeGreaterThan(0);
    expect(lockedKeys.every(function (k) { return k === 'llm-api-key'; })).toBe(true);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });

  it('T15/T16: direct store write APIs cannot bypass the lock, reads stay lock-free and no double acquire occurs', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    const shared = sharedStore(env, { legacyLockTimeoutMs: 20 });
    expect(credentials.storeUsesLegacyLock(shared.store)).toBe(true);

    const held = await env.service.acquireLegacyLock('voice:aliyun-minimax', { timeoutMs: 1000 });
    expect(held.ok).toBe(true);
    // Direct write APIs fail closed while the shared lock is held.
    const writeErr = await captureError(function () { return shared.store.setSecret('aliyun-minimax', LEGACY_KEY, {}); });
    expect(writeErr && writeErr.providerCode).toBe('legacy_lock_timeout');
    const apiKeyErr = await captureError(function () { return shared.store.setApiKey('aliyun-minimax', LEGACY_KEY); });
    expect(apiKeyErr && apiKeyErr.providerCode).toBe('legacy_lock_timeout');
    const migrateErr = await captureError(function () {
      return shared.store.migrateLegacyConfig({ providers: { 'aliyun-minimax': { apiKey: LEGACY_KEY } } });
    });
    expect(migrateErr && migrateErr.providerCode).toBe('legacy_lock_timeout');
    // Read APIs do not acquire the lock and remain usable.
    expect(await shared.store.getApiKey('aliyun-minimax')).toBeNull();
    const status = await shared.store.getStatus('aliyun-minimax');
    expect(status.configured).toBe(false);
    await held.release();

    // Hold the lock once and pause the backend longer than the lock timeout;
    // the write still succeeds because the store does not re-acquire internally.
    const mem = credentials.createMemoryBackend();
    const slowBackend = {
      map: mem.map,
      set: async function (account, value) { await delay(70); return mem.set(account, value); },
      get: async function (account) { return mem.get(account); },
      delete: async function (account) { return mem.delete(account); }
    };
    const slowStore = credentials.createVoiceCredentialStore({
      backend: slowBackend,
      acquireLegacyLock: function (key, opts) { return env.service.acquireLegacyLock(key, opts); },
      legacyLockTimeoutMs: 20
    });
    const ok = await slowStore.setApiKey('aliyun-minimax', LEGACY_KEY);
    expect(ok.ok).toBe(true);
    expect(await slowStore.getApiKey('aliyun-minimax')).toBe(LEGACY_KEY);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });

  it('T17: backend exception releases the lock and never leaks sensitive data', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();
    const mem = credentials.createMemoryBackend();
    let shouldFail = true;
    const failingBackend = {
      map: mem.map,
      set: async function (account, value) {
        if (shouldFail) throw new Error('backend write failed for ' + value);
        return mem.set(account, value);
      },
      get: async function (account) { return mem.get(account); },
      delete: async function (account) { return mem.delete(account); }
    };
    const store = credentials.createVoiceCredentialStore({
      backend: failingBackend,
      acquireLegacyLock: function (key, opts) { return env.service.acquireLegacyLock(key, opts); },
      legacyLockTimeoutMs: 20
    });
    const err = await captureError(function () { return store.setApiKey('aliyun-minimax', LEGACY_KEY); });
    expect(err).toBeTruthy();
    expect(err.code).toBe('provider_unavailable');
    expect(String(err.message)).not.toContain(LEGACY_KEY);
    expect(JSON.stringify(err)).not.toContain(LEGACY_KEY);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
    const held = await env.service.acquireLegacyLock('voice:aliyun-minimax', { timeoutMs: 100 });
    expect(held.ok).toBe(true);
    await held.release();

    shouldFail = false;
    const ok = await store.setApiKey('aliyun-minimax', LEGACY_KEY);
    expect(ok.ok).toBe(true);
    expect(await store.getApiKey('aliyun-minimax')).toBe(LEGACY_KEY);
    expect(JSON.stringify(env.service.legacyAuditLog)).not.toContain(LEGACY_KEY);
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });

  it('T18: TTS shares the Service lock, partial bridges fail closed, and self-locking stores avoid double acquire', async function () {
    env = createEnv({ legacyLockTimeoutMs: 120 });
    await env.service.initialize();

    // A) External unlocked store: TTS outer lock uses the Service lock.
    const memA = credentials.createMemoryBackend();
    const storeA = credentials.createVoiceCredentialStore({ backend: memA });
    const ttsA = makeTts(env, { credentialStore: storeA, legacyLockTimeoutMs: 20 });
    const heldA = await env.service.acquireLegacyLock('voice:aliyun-minimax', { timeoutMs: 1000 });
    const saveBlocked = await ttsA.tts.saveProvider('aliyun-minimax', { config: {}, apiKey: LEGACY_KEY });
    expect(saveBlocked.ok).toBe(false);
    expect(saveBlocked.providerCode).toBe('legacy_lock_timeout');
    expect(await storeA.getApiKey('aliyun-minimax')).toBeNull();
    const clearBlocked = await ttsA.tts.clearProviderKey('aliyun-minimax');
    expect(clearBlocked.ok).toBe(false);
    expect(clearBlocked.providerCode).toBe('legacy_lock_timeout');
    await heldA.release();
    const savedA = await ttsA.tts.saveProvider('aliyun-minimax', { config: {}, apiKey: LEGACY_KEY });
    expect(savedA.ok).toBe(true);
    expect(await storeA.getApiKey('aliyun-minimax')).toBe(LEGACY_KEY);
    const heldA2 = await env.service.acquireLegacyLock('voice:aliyun-minimax', { timeoutMs: 1000 });
    expect((await ttsA.tts.clearProviderKey('aliyun-minimax')).providerCode).toBe('legacy_lock_timeout');
    expect(await storeA.getApiKey('aliyun-minimax')).toBe(LEGACY_KEY);
    await heldA2.release();
    const clearedA = await ttsA.tts.clearProviderKey('aliyun-minimax');
    expect(clearedA.ok).toBe(true);
    expect(await storeA.getApiKey('aliyun-minimax')).toBeNull();

    // B) Partial bridge (resolveForUse without acquireLegacyLock) fails closed.
    const memB = credentials.createMemoryBackend();
    const storeB = credentials.createVoiceCredentialStore({ backend: memB });
    await storeB.setApiKey('aliyun-minimax', LEGACY_KEY);
    const ttsB = makeTts(env, {
      credentialStore: storeB,
      aiCredentials: { resolveForUse: env.service.resolveForUse },
      legacyLockTimeoutMs: 20
    });
    const saveB = await ttsB.tts.saveProvider('aliyun-minimax', { config: {}, apiKey: NEW_KEY });
    expect(saveB.ok).toBe(false);
    expect(saveB.providerCode).toBe('legacy_lock_unavailable');
    expect(await storeB.getApiKey('aliyun-minimax')).toBe(LEGACY_KEY);
    const clearB = await ttsB.tts.clearProviderKey('aliyun-minimax');
    expect(clearB.ok).toBe(false);
    expect(clearB.providerCode).toBe('legacy_lock_unavailable');
    expect(await storeB.getApiKey('aliyun-minimax')).toBe(LEGACY_KEY);

    // C) Self-locking store: TTS does not pre-acquire the same non-reentrant key.
    const memC = credentials.createMemoryBackend();
    const slowBackendC = {
      map: memC.map,
      set: async function (account, value) { await delay(60); return memC.set(account, value); },
      get: async function (account) { return memC.get(account); },
      delete: async function (account) { return memC.delete(account); }
    };
    const storeC = credentials.createVoiceCredentialStore({
      backend: slowBackendC,
      acquireLegacyLock: function (key, opts) { return env.service.acquireLegacyLock(key, opts); },
      legacyLockTimeoutMs: 20
    });
    expect(credentials.storeUsesLegacyLock(storeC)).toBe(true);
    const ttsC = makeTts(env, { credentialStore: storeC, legacyLockTimeoutMs: 20 });
    const heldC = await env.service.acquireLegacyLock('voice:aliyun-minimax', { timeoutMs: 1000 });
    const saveCBlocked = await ttsC.tts.saveProvider('aliyun-minimax', { config: {}, apiKey: LEGACY_KEY });
    expect(saveCBlocked.ok).toBe(false);
    expect(saveCBlocked.providerCode).toBe('legacy_lock_timeout');
    const clearCBlocked = await ttsC.tts.clearProviderKey('aliyun-minimax');
    expect(clearCBlocked.ok).toBe(false);
    expect(clearCBlocked.providerCode).toBe('legacy_lock_timeout');
    await heldC.release();
    const savedC = await ttsC.tts.saveProvider('aliyun-minimax', { config: {}, apiKey: LEGACY_KEY });
    expect(savedC.ok).toBe(true);
    expect(await storeC.getApiKey('aliyun-minimax')).toBe(LEGACY_KEY);
    const clearedC = await ttsC.tts.clearProviderKey('aliyun-minimax');
    expect(clearedC.ok).toBe(true);
    expect(await storeC.getApiKey('aliyun-minimax')).toBeNull();
    expect(env.service.legacyLockManager.activeCount()).toBe(0);
  });
});
