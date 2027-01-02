'use strict';

// P2-2 lifecycle recovery fix · offline integration coverage for pending
// operation refresh/recovery (R1–R4): Preload → IPC → Service → Coordinator,
// recover channel whitelist/ownership, create/adopt original-opId reuse,
// rotate waiting_for_leases without rewriting secrets, exception redaction,
// recursive stripSensitive and UI static guards.
// Isolated temp SQLite + in-memory OS credential backend only; never reads real
// API keys, keytar, production databases or provider networks.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const catalog = require('../electron/ai/capability-catalog');
const { createAiCredentialService, stripSensitive } = require('../electron/ai/service');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const SECRET_1 = 'sk-test-recovery-1-0123456789abcdef';
const SECRET_2 = 'sk-test-recovery-2-0123456789abcdef';
const SECRET_3 = 'sk-test-recovery-3-0123456789abcdef';
const SECRET_4 = 'sk-test-recovery-4-0123456789abcdef';
const DEEPSEEK_CAP = 'tts:deepseek.content';
const SIL_MAIN_CAP = 'tts:siliconflow.content';
const SIL_LLM_CAP = 'llm:siliconflow.chat';
const LEGACY_VOICE_SECRET = 'sk-test-recovery-legacy-voice-0123456789abcdef';
const OPENAI_CAP = 'tts:openai-gpt.content';

function capOf(capabilityId) {
  const c = catalog.getCapability(capabilityId);
  if (!c) throw new Error('unknown capability ' + capabilityId);
  return c;
}

function baseFields(capabilityId, extra) {
  const c = capOf(capabilityId);
  return Object.assign({
    capabilityId: capabilityId,
    issuer: c.issuer,
    apiProduct: c.apiProduct,
    authScheme: c.authScheme || c.providerAuthScheme,
    providerId: c.providerId,
    consumerId: c.consumerId
  }, extra || {});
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
  env.service.registerIpc(ipc, { isTrustedSender: function (e) { return !!(e && e.sender === 'trusted'); } });
  return ipc;
}

// Real preload.js evaluated in a VM sandbox, wired to the registered main IPC.
function loadPreload(ipc, sender) {
  const source = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  const exposed = {};
  const calls = [];
  const ipcRenderer = {
    invoke: function (ch, payload) {
      calls.push({ channel: ch, payload: payload });
      return ipc.invoke(ch, { sender: sender || 'trusted' }, payload);
    },
    on: function () {},
    removeListener: function () {}
  };
  const sandbox = {
    require: function (id) {
      if (id === 'electron') {
        return {
          contextBridge: { exposeInMainWorld: function (name, api) { exposed[name] = api; } },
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
  return { api: exposed.api, calls: calls };
}

function countRows(env, table, where, params) {
  const sql = 'SELECT COUNT(*) AS c FROM ' + table + (where ? ' WHERE ' + where : '');
  return Number(env.registry.get(sql, params || []).c);
}

async function createManaged(env, opts) {
  const c = capOf(opts.capabilityId);
  const input = Object.assign(
    baseFields(opts.capabilityId),
    {
      action: 'create',
      newSecret: opts.secret,
      productScopeConfirm: [c.apiProduct],
      scope: { region: c.requirements.regions[0] || 'global', accountType: 'payg' },
      label: opts.label || 'recovery-test'
    },
    opts.extra || {}
  );
  if (opts.opId !== undefined) input.opId = opts.opId;
  return env.service.secretInput(input);
}

// Simulates a renderer refresh/re-entry: same SQLite + SecretStore, new service
// instance that has NOT run startup recovery, so pending ops are still visible.
function createRefreshService(env) {
  return createAiCredentialService({
    store: env.store,
    now: env.clock.now,
    secretStore: env.secretStore,
    legacyReader: env.legacyReader,
    processInstanceId: 'proc_refresh_renderer'
  });
}

function insertPendingMigration(env, opts) {
  const cap = capOf(opts.capabilityId);
  const scope = { region: cap.requirements.regions[0] || 'global', accountType: 'payg', productScope: [cap.apiProduct], apiProducts: [cap.apiProduct] };
  const issuer = opts.issuer || cap.issuer;
  const credentialId = opts.credentialId || env.registry.newId('cred_');
  const credential = env.registry.insertCredential({
    credentialId: credentialId,
    issuer: issuer,
    label: 'pending-test',
    status: 'pending_migration',
    credentialVersion: 1,
    activeSecretVersion: null,
    scope: scope,
    authScheme: cap.authScheme || cap.providerAuthScheme || null
  });
  env.backend._map.set('Rokit|ai-cred:' + credentialId + ':v1', opts.secret);
  const snapshot = {
    sourceKind: opts.sourceKind,
    sourceProviderId: opts.sourceKind === 'voice-legacy' ? (opts.sourceProviderId || cap.providerId) : null,
    sourceAccount: opts.sourceAccount || null,
    targetCapabilityId: cap.capabilityId,
    consumerId: cap.consumerId,
    issuer: issuer,
    label: 'pending-test',
    scope: scope,
    authScheme: cap.authScheme || null,
    confirmedProducts: [cap.apiProduct],
    credentialId: credentialId,
    originalBindings: []
  };
  if (opts.noConfirmation) {
    // Simulates a durable legacy operation without main-process confirmation evidence.
    delete snapshot.confirmedProducts;
    delete snapshot.migrationConfirmed;
  }
  if (opts.migrationConfirmed === true) snapshot.migrationConfirmed = true;
  if (opts.migrationConfirmed === false) snapshot.migrationConfirmed = false;
  const op = env.registry.insertOperation({
    operationId: opts.opId,
    kind: opts.kind || 'migration',
    credentialId: credentialId,
    targetCredentialVersion: 1,
    phase: opts.phase || 'secret_verified',
    status: opts.status || 'in_progress',
    operationSnapshot: snapshot,
    completedActions: ['operation_created', 'credential_pending_migration', 'snapshot_saved', 'target_secret_written:v1', 'target_secret_verified:v1'],
    pendingActions: ['activate_and_bind']
  });
  return { credential: credential, operation: op, scope: scope, capability: cap };
}

describe('P2-2 lifecycle recovery fix · pending operations, recovery IPC and UI', function () {
  let env = null;

  afterEach(function () {
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  it('R01: preload exposes aiCredentialRecoverOperation and forwards payloads to the registered IPC lane', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    expect(typeof loaded.api.aiCredentialRecoverOperation).toBe('function');
    for (const ch of ['ai-capability:list', 'ai-credential:list', 'ai-credential:status', 'ai-credential:recover-operation', 'ai-credential:auto-reuse-voice']) {
      expect(ipc.handlers.has(ch)).toBe(true);
    }
    expect(ipc.handlers.size).toBe(14);

    const missing = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_missing_1' });
    expect(missing.ok).toBe(false);
    expect(missing.reasonCode).toBe('operation_not_found');
    expect(loaded.calls[loaded.calls.length - 1].channel).toBe('ai-credential:recover-operation');
    expect(loaded.calls[loaded.calls.length - 1].payload).toEqual({ operationId: 'op_missing_1' });

    const denied = await loaded.api.aiCredentialList({});
    expect(denied.ok).toBe(true);
  });

  it('R02: recover IPC enforces trusted sender, payload shape, key whitelist, id formats, plaintext rejection and ownership', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    const trusted = { sender: 'trusted' };
    const pending = insertPendingMigration(env, {
      opId: 'op_recover_whitelist_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_1
    });
    const credId = pending.credential.credentialId;

    const untrusted = await ipc.invoke('ai-credential:recover-operation', { sender: 'evil' }, { operationId: 'op_recover_whitelist_1' });
    expect(untrusted.ok).toBe(false);
    expect(untrusted.reasonCode).toBe('unauthorized_sender');

    const nonObject = await ipc.invoke('ai-credential:recover-operation', trusted, 'op_recover_whitelist_1');
    expect(nonObject.ok).toBe(false);
    expect(nonObject.reasonCode).toBe('invalid_request');

    const extraField = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: 'op_recover_whitelist_1', apiKey: SECRET_1 });
    expect(extraField.ok).toBe(false);
    expect(extraField.reasonCode).toBe('unexpected_field');
    expect(JSON.stringify(extraField)).not.toContain(SECRET_1);

    const nestedPlain = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: 'op_recover_whitelist_1', capabilityId: { apiKey: SECRET_1 } });
    expect(nestedPlain.ok).toBe(false);
    expect(nestedPlain.reasonCode).toBe('plaintext_secret_not_allowed');
    expect(JSON.stringify(nestedPlain)).not.toContain(SECRET_1);

    for (const badId of ['', 'not-an-op', 'op_', 'op_bad space', 'op_' + 'a'.repeat(161)]) {
      const res = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: badId });
      expect(res.ok, badId).toBe(false);
      expect(res.reasonCode, badId).toBe('invalid_operation_id');
    }
    const badCred = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: 'op_recover_whitelist_1', credentialId: 'bad id' });
    expect(badCred.ok).toBe(false);
    expect(badCred.reasonCode).toBe('invalid_credential_id');
    const emptyCap = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: 'op_recover_whitelist_1', capabilityId: '   ' });
    expect(emptyCap.ok).toBe(false);
    expect(emptyCap.reasonCode).toBe('invalid_request');
    const emptyConsumer = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: 'op_recover_whitelist_1', consumerId: '   ' });
    expect(emptyConsumer.ok).toBe(false);
    expect(emptyConsumer.reasonCode).toBe('invalid_request');

    const wrongCred = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: 'op_recover_whitelist_1', credentialId: 'cred_other_1' });
    expect(wrongCred.ok).toBe(false);
    expect(wrongCred.reasonCode).toBe('operation_ownership_mismatch');
    const wrongCap = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: 'op_recover_whitelist_1', capabilityId: 'tts:aliyun-minimax.content' });
    expect(wrongCap.ok).toBe(false);
    expect(wrongCap.reasonCode).toBe('operation_ownership_mismatch');
    const wrongConsumer = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: 'op_recover_whitelist_1', consumerId: 'voice:other' });
    expect(wrongConsumer.ok).toBe(false);
    expect(wrongConsumer.reasonCode).toBe('operation_ownership_mismatch');

    const missing = await ipc.invoke('ai-credential:recover-operation', trusted, { operationId: 'op_does_not_exist' });
    expect(missing.ok).toBe(false);
    expect(missing.reasonCode).toBe('operation_not_found');

    // Service-level recoverOperation repeats the same whitelist/plaintext guards.
    const svcPlain = await env.service.recoverOperation({ operationId: 'op_recover_whitelist_1', capabilityId: { apiKey: SECRET_1 } });
    expect(svcPlain.ok).toBe(false);
    expect(svcPlain.reasonCode).toBe('plaintext_secret_not_allowed');
    const svcExtra = await env.service.recoverOperation({ operationId: 'op_recover_whitelist_1', secret: SECRET_1 });
    expect(svcExtra.ok).toBe(false);
    expect(svcExtra.reasonCode).toBe('unexpected_field');

    // The pending op was never consumed by rejected calls; it is still recoverable.
    const op = env.registry.getOperation('op_recover_whitelist_1');
    expect(op.phase).toBe('secret_verified');
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect(credId).toMatch(/^cred_/);
  });

  it('R03: refresh keeps the original operationId and non-sensitive context through list/status without any secret material', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_SECRET], ['llm-api-key', 'sk-test-recovery-llm-should-not-read']]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const pending = insertPendingMigration(env, {
      opId: 'op_refresh_keep_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_1
    });
    const credId = pending.credential.credentialId;

    // Simulate a fresh renderer/main service reading the same authoritative DB.
    const refreshService = createRefreshService(env);
    const ipc = makeIpcMain();
    refreshService.registerIpc(ipc, { isTrustedSender: function (e) { return !!(e && e.sender === 'trusted'); } });
    const loaded = loadPreload(ipc);
    const trusted = { sender: 'trusted' };

    const list = await loaded.api.aiCredentialList({});
    expect(list.ok).toBe(true);
    expect(Array.isArray(list.pendingOperations)).toBe(true);
    expect(list.pendingOperations.length).toBe(1);
    const op = list.pendingOperations[0];
    expect(op.operationId).toBe('op_refresh_keep_1');
    expect(op.operationType).toBe('createWithSecret');
    expect(op.kind).toBe('migration');
    expect(op.sourceKind).toBe('new-secret');
    expect(op.providerId).toBe('openai-gpt');
    expect(op.capabilityId).toBe(OPENAI_CAP);
    expect(op.consumerId).toBe('voice:openai-gpt');
    expect(op.issuer).toBe('openai');
    expect(op.credentialId).toBe(credId);
    expect(op.phase).toBe('secret_verified');
    expect(op.status).toBe('in_progress');
    expect(op.state).toBe('recoverable');
    expect(op.recoverable).toBe(true);
    expect(op.recommendedAction).toBe('recover_operation');
    expect(op.requiresConfirmation).toBe(false);
    expect(op.reasonCode).toBe('recoverable');
    expect(op.waitingForLeases).toBe(false);
    expect(op.validLeaseCount).toBe(0);
    expect(op.targetCredentialVersion).toBe(1);
    expect(op.createdAt).toBeTruthy();
    expect(op.updatedAt).toBeTruthy();

    const byCred = await ipc.invoke('ai-credential:status', trusted, { credentialId: credId, capabilityId: OPENAI_CAP });
    expect(byCred.ok).toBe(true);
    expect(byCred.pendingOperations.length).toBe(1);
    expect(byCred.pendingOperations[0].operationId).toBe('op_refresh_keep_1');

    const byCap = await ipc.invoke('ai-credential:status', trusted, { capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' });
    expect(byCap.pendingOperations.length).toBe(1);
    expect(byCap.pendingOperations[0].operationId).toBe('op_refresh_keep_1');

    for (const payload of [list, byCred, byCap, env.service.listPendingOperations({ credentialId: credId })]) {
      const text = JSON.stringify(payload);
      expect(text).not.toContain(SECRET_1);
      expect(text).not.toContain(LEGACY_VOICE_SECRET);
      expect(text).not.toContain('secretRef');
      expect(text).not.toContain('secretValue');
      expect(text).not.toContain('newSecret');
      expect(text).not.toContain('Bearer');
      expect(text).not.toContain('Authorization');
    }
    // Refresh read must never read llm-api-key or the legacy voice key.
    expect(legacy.get('llm-api-key')).toBe('sk-test-recovery-llm-should-not-read');
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_SECRET);
  });

  it('R04: createWithSecret pending recovery reuses the original opId, completes activation/binding, never duplicates, and reports alreadyCompleted on retry', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const pending = insertPendingMigration(env, {
      opId: 'op_create_reuse_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_1
    });
    const credId = pending.credential.credentialId;
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect(countRows(env, 'ai_credentials')).toBe(1);

    const unexpected = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_create_reuse_1', credentialId: 'cred_mismatch' });
    expect(unexpected.ok).toBe(false);
    expect(unexpected.reasonCode).toBe('operation_ownership_mismatch');

    const rec = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_create_reuse_1',
      credentialId: credId,
      capabilityId: OPENAI_CAP,
      consumerId: 'voice:openai-gpt'
    });
    expect(rec.ok).toBe(true);
    expect(rec.operationId).toBe('op_create_reuse_1');
    expect(rec.operationState).toBe('completed');
    expect(rec.operation.operationId).toBe('op_create_reuse_1');
    expect(rec.operation.operationType).toBe('createWithSecret');
    expect(rec.operation.phase).toBe('completed');
    expect(rec.operation.state).toBe('completed');
    expect(rec.operation.recoverable).toBe(false);
    expect(JSON.stringify(rec)).not.toContain(SECRET_1);

    const credAfter = env.registry.getCredential(credId);
    expect(credAfter.status).toBe('active');
    expect(credAfter.activeSecretVersion).toBe(1);
    const binding = env.registry.getBinding('voice:openai-gpt', OPENAI_CAP);
    expect(binding).not.toBeNull();
    expect(binding.credentialRef.credentialId).toBe(credId);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(SECRET_1);
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect((await loaded.api.aiCredentialList({})).pendingOperations.length).toBe(0);

    // Completed operation: repeat recover must not call coordinator or create anything.
    const coordSpy = vi.spyOn(env.coordinator, 'recoverOperation');
    const again = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_create_reuse_1', credentialId: credId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' });
    expect(again.ok).toBe(true);
    expect(again.alreadyCompleted).toBe(true);
    expect(again.operationId).toBe('op_create_reuse_1');
    expect(again.operationState).toBe('completed');
    expect(coordSpy).not.toHaveBeenCalled();
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(countRows(env, 'ai_credential_operations')).toBe(1);

    // A distinct, later create operation still gets a new opId and creates a new credential.
    const second = await createManaged(env, {
      capabilityId: 'tts:deepseek.content',
      secret: SECRET_2,
      opId: 'op_create_reuse_2'
    });
    expect(second.ok).toBe(true);
    expect(second.operation.operationId).toBe('op_create_reuse_2');
    expect(second.operation.operationId).not.toBe('op_create_reuse_1');
    expect(countRows(env, 'ai_credential_operations')).toBe(2);
  });

  it('R05: adoptLegacy pending summary requires confirmation, recover completes with full checks and keeps the legacy slot', async function () {
    const legacy = new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE_SECRET]]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const pending = insertPendingMigration(env, {
      opId: 'op_adopt_reuse_1',
      capabilityId: OPENAI_CAP,
      sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt',
      sourceAccount: { account: 'legacy-account' },
      secret: SECRET_1
    });
    const credId = pending.credential.credentialId;

    const list = await loaded.api.aiCredentialList({});
    const op = list.pendingOperations.find(function (x) { return x.operationId === 'op_adopt_reuse_1'; });
    expect(op).toBeTruthy();
    expect(op.operationType).toBe('adoptLegacy');
    expect(op.sourceKind).toBe('voice-legacy');
    expect(op.providerId).toBe('openai-gpt');
    expect(op.capabilityId).toBe(OPENAI_CAP);
    expect(op.consumerId).toBe('voice:openai-gpt');
    expect(op.state).toBe('needs_confirmation');
    expect(op.recoverable).toBe(true);
    expect(op.requiresConfirmation).toBe(true);
    expect(op.recommendedAction).toBe('recover_operation');
    expect(op.reasonCode).toBe('confirmation_required');

    const rec = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_adopt_reuse_1',
      credentialId: credId,
      capabilityId: OPENAI_CAP,
      consumerId: 'voice:openai-gpt'
    });
    expect(rec.ok).toBe(true);
    expect(rec.operationId).toBe('op_adopt_reuse_1');
    expect(rec.operationState).toBe('completed');
    expect(rec.operation.phase).toBe('completed');
    expect(env.registry.getCredential(credId).status).toBe('active');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(credId);
    // Legacy slot retained unchanged; llm-api-key untouched/absent.
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.size).toBe(1);
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(JSON.stringify(rec)).not.toContain(LEGACY_VOICE_SECRET);
    expect(JSON.stringify(rec)).not.toContain(SECRET_1);
  });

  it('R06: rotate waiting_for_leases is not fake success; recovery never rewrites the new secret and completes only after leases drain', async function () {
    env = createEnv({ leaseTtlMs: 5000 });
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);

    const created = await createManaged(env, {
      capabilityId: OPENAI_CAP,
      secret: SECRET_1,
      opId: 'op_rotate_base_1'
    });
    expect(created.ok).toBe(true);
    const credId = created.credentialId;
    const credCountBefore = countRows(env, 'ai_credentials');
    const opCountBefore = countRows(env, 'ai_credential_operations');

    const lease = env.leaseManager.acquireLease({ credentialId: credId, requestKind: 'recovery-test' });
    expect(lease.ok).toBe(true);
    expect(lease.credentialVersion).toBe(1);

    const rot = await loaded.api.aiCredentialSecretInput({
      action: 'rotate', credentialId: credId, newSecret: SECRET_2, opId: 'op_rotate_wait_1'
    });
    expect(rot.ok).toBe(true);
    expect(rot.waiting).toBe(true);
    expect(rot.reasonCode).toBe('waiting_for_leases');
    expect(rot.operation.operationId).toBe('op_rotate_wait_1');
    expect(rot.operation.phase).not.toBe('completed');
    expect(env.registry.getCredential(credId).credentialVersion).toBe(2);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(SECRET_1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v2')).toBe(SECRET_2);
    expect(countRows(env, 'ai_credentials')).toBe(credCountBefore);
    expect(countRows(env, 'ai_credential_operations', "kind = 'rotate'")).toBe(1);
    expect(opCountBefore).toBe(1);

    const list = await loaded.api.aiCredentialList({});
    const pend = list.pendingOperations.find(function (x) { return x.operationId === 'op_rotate_wait_1'; });
    expect(pend).toBeTruthy();
    expect(pend.operationType).toBe('rotate');
    expect(pend.kind).toBe('rotate');
    expect(pend.state).toBe('waiting_for_leases');
    expect(pend.recoverable).toBe(true);
    expect(pend.recommendedAction).toBe('recover_operation');
    expect(pend.requiresConfirmation).toBe(false);
    expect(pend.waitingForLeases).toBe(true);
    expect(pend.validLeaseCount).toBe(1);
    expect(pend.reasonCode).toBe('waiting_for_leases');
    expect(pend.capabilityId).toBe(OPENAI_CAP);
    expect(pend.consumerId).toBe('voice:openai-gpt');
    expect(pend.providerId).toBe('openai-gpt');
    expect(JSON.stringify(list)).not.toContain(SECRET_1);
    expect(JSON.stringify(list)).not.toContain(SECRET_2);

    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    const whileWaiting = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_rotate_wait_1', credentialId: credId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(whileWaiting.ok).toBe(true);
    expect(whileWaiting.waiting).toBe(true);
    expect(whileWaiting.completed).toBe(false);
    expect(whileWaiting.operationState).toBe('waiting_for_leases');
    expect(whileWaiting.recoverable).toBe(true);
    expect(whileWaiting.recommendedAction).toBe('recover_operation');
    expect(whileWaiting.reasonCode).toBe('waiting_for_leases');
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(SECRET_1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v2')).toBe(SECRET_2);
    expect(JSON.stringify(whileWaiting)).not.toContain(SECRET_1);
    expect(JSON.stringify(whileWaiting)).not.toContain(SECRET_2);

    const released = env.leaseManager.releaseLease({ leaseId: lease.leaseId });
    expect(released.ok).toBe(true);
    const rec = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_rotate_wait_1', credentialId: credId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(rec.ok).toBe(true);
    expect(rec.waiting).toBeUndefined();
    expect(rec.operationState).toBe('completed');
    expect(rec.operation.phase).toBe('completed');
    expect(rec.operation.operationId).toBe('op_rotate_wait_1');
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.backend._map.has('Rokit|ai-cred:' + credId + ':v1')).toBe(false);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v2')).toBe(SECRET_2);
    expect(env.registry.getCredential(credId).activeSecretVersion).toBe(2);
    expect(countRows(env, 'ai_credentials')).toBe(credCountBefore);
    expect(countRows(env, 'ai_credential_operations', "kind = 'rotate'")).toBe(1);
    expect((await loaded.api.aiCredentialList({})).pendingOperations.length).toBe(0);
    expect(JSON.stringify(rec)).not.toContain(SECRET_1);
    expect(JSON.stringify(rec)).not.toContain(SECRET_2);
  });

  it('R07: delete waiting_for_leases stays incomplete and recoverable, then completes after lease drain without duplicate operations', async function () {
    env = createEnv({ leaseTtlMs: 5000 });
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const created = await createManaged(env, {
      capabilityId: OPENAI_CAP, secret: SECRET_1, opId: 'op_delete_base_1'
    });
    expect(created.ok).toBe(true);
    const credId = created.credentialId;
    const lease = env.leaseManager.acquireLease({ credentialId: credId, requestKind: 'recovery-test' });
    expect(lease.ok).toBe(true);

    const del = await loaded.api.aiCredentialDelete({ credentialId: credId, opId: 'op_delete_wait_1', unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.waiting).toBe(true);
    expect(del.reasonCode).toBe('waiting_for_leases');
    expect(del.operation.phase).not.toBe('completed');

    const pend = (await loaded.api.aiCredentialList({})).pendingOperations.find(function (x) { return x.operationId === 'op_delete_wait_1'; });
    expect(pend).toBeTruthy();
    expect(pend.operationType).toBe('delete');
    expect(pend.state).toBe('waiting_for_leases');
    expect(pend.recoverable).toBe(true);
    expect(pend.requiresConfirmation).toBe(true);
    expect(pend.waitingForLeases).toBe(true);
    expect(pend.validLeaseCount).toBe(1);
    expect(pend.recommendedAction).toBe('recover_operation');
    expect(pend.capabilityId).toBe(OPENAI_CAP);
    expect(pend.consumerId).toBe('voice:openai-gpt');

    const waiting = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_delete_wait_1', credentialId: credId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' });
    expect(waiting.ok).toBe(true);
    expect(waiting.waiting).toBe(true);
    expect(waiting.completed).toBe(false);
    expect(waiting.operationState).toBe('waiting_for_leases');
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(SECRET_1);
    expect(env.registry.getCredential(credId).status).toBe('deleting');

    env.leaseManager.releaseLease({ leaseId: lease.leaseId });
    const rec = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_delete_wait_1', credentialId: credId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' });
    expect(rec.ok).toBe(true);
    expect(rec.operationState).toBe('completed');
    expect(env.registry.getCredential(credId).status).toBe('deleted');
    expect(env.backend._map.has('Rokit|ai-cred:' + credId + ':v1')).toBe(false);
    expect(countRows(env, 'ai_credential_operations', "kind = 'delete'")).toBe(1);
    expect((await loaded.api.aiCredentialList({})).pendingOperations.length).toBe(0);
  });

  it('R08: failed, invalid-phase and missing operations are rejected explicitly and never invoke the coordinator', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const coordSpy = vi.spyOn(env.coordinator, 'recoverOperation');

    const active = insertActiveCredential(env, {
      issuer: 'openai', scope: { region: 'global', accountType: 'payg' }, authScheme: baseFields(OPENAI_CAP).authScheme, secret: SECRET_1
    });
    env.registry.insertOperation({
      operationId: 'op_failed_rotate_1',
      kind: 'rotate',
      credentialId: active.credentialId,
      targetCredentialVersion: 2,
      phase: 'failed',
      status: 'failed',
      operationSnapshot: { fromVersion: 1, targetVersion: 2, bindings: [{ consumerId: 'voice:openai-gpt', capabilityId: OPENAI_CAP, providerId: 'openai-gpt' }] },
      completedActions: [],
      pendingActions: []
    });
    const failedList = await loaded.api.aiCredentialList({});
    const failedSummary = failedList.pendingOperations.find(function (x) { return x.operationId === 'op_failed_rotate_1'; });
    expect(failedSummary).toBeTruthy();
    expect(failedSummary.state).toBe('failed');
    expect(failedSummary.recoverable).toBe(false);
    expect(failedSummary.recommendedAction).toBe('none');
    expect(failedSummary.reasonCode).toBe('rotate_failed');
    const failedRec = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_failed_rotate_1', credentialId: active.credentialId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' });
    expect(failedRec.ok).toBe(false);
    expect(failedRec.reasonCode).toBe('rotate_failed');
    expect(failedRec.operationState).toBe('failed');
    expect(failedRec.recoverable).toBe(false);
    expect(failedRec.operation.state).toBe('failed');
    expect(coordSpy).not.toHaveBeenCalled();

    const active2 = insertActiveCredential(env, {
      issuer: 'openai', scope: { region: 'global', accountType: 'payg' }, authScheme: baseFields(OPENAI_CAP).authScheme, secret: SECRET_2
    });
    env.registry.insertOperation({
      operationId: 'op_invalid_phase_1',
      kind: 'migration',
      credentialId: active2.credentialId,
      targetCredentialVersion: 1,
      phase: 'unknown_transitional_phase',
      status: 'pending',
      operationSnapshot: { sourceKind: 'new-secret', targetCapabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt', issuer: 'openai' },
      completedActions: [],
      pendingActions: []
    });
    const invalidList = await loaded.api.aiCredentialList({});
    const invalidSummary = invalidList.pendingOperations.find(function (x) { return x.operationId === 'op_invalid_phase_1'; });
    expect(invalidSummary.state).toBe('not_recoverable');
    expect(invalidSummary.recoverable).toBe(false);
    expect(invalidSummary.reasonCode).toBe('invalid_operation_phase');
    const invalidRec = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_invalid_phase_1', credentialId: active2.credentialId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' });
    expect(invalidRec.ok).toBe(false);
    expect(invalidRec.reasonCode).toBe('invalid_operation_phase');
    expect(invalidRec.operationState).toBe('not_recoverable');
    expect(invalidRec.recoverable).toBe(false);
    expect(coordSpy).not.toHaveBeenCalled();
    expect(env.registry.getOperation('op_invalid_phase_1').phase).toBe('unknown_transitional_phase');

    const missing = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_totally_missing' });
    expect(missing.ok).toBe(false);
    expect(missing.reasonCode).toBe('operation_not_found');
    expect(coordSpy).not.toHaveBeenCalled();
  });

  it('R09: concurrent recovery of the same operation is rejected as operation_in_progress', async function () {
    env = createEnv();
    await env.service.initialize();
    const pending = insertPendingMigration(env, {
      opId: 'op_inflight_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_1
    });
    const inflightOwn = { operationId: 'op_inflight_1', credentialId: pending.credential.credentialId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' };
    let resolveCoordinator = null;
    const spy = vi.spyOn(env.coordinator, 'recoverOperation').mockImplementation(function () {
      return new Promise(function (resolve) { resolveCoordinator = resolve; });
    });

    const firstPromise = env.service.recoverOperation(inflightOwn);
    const inFlightList = await env.service.listPendingOperations({});
    expect(inFlightList[0].state).toBe('in_progress');
    expect(inFlightList[0].recoverable).toBe(false);
    expect(inFlightList[0].recommendedAction).toBe('wait');
    expect(inFlightList[0].reasonCode).toBe('operation_in_progress');

    const second = await env.service.recoverOperation(inflightOwn);
    expect(second.ok).toBe(false);
    expect(second.reasonCode).toBe('operation_in_progress');
    expect(second.operationState).toBe('in_progress');
    expect(second.recoverable).toBe(false);
    expect(second.operation.state).toBe('in_progress');
    expect(spy).toHaveBeenCalledTimes(1);

    resolveCoordinator({ ok: true });
    const first = await firstPromise;
    expect(first.ok).toBe(false);
    expect(first.reasonCode).toBe('recovery_incomplete');
    expect(spy).toHaveBeenCalledTimes(1);
    // In-flight marker cleared after the call settles.
    const after = await env.service.listPendingOperations({});
    expect(after[0].state).toBe('recoverable');
  });

  it('R10: coordinator exceptions and returned payloads are recursively redacted of secrets, headers and tokens', async function () {
    env = createEnv();
    await env.service.initialize();
    const redactPending = insertPendingMigration(env, {
      opId: 'op_redact_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_1
    });
    const redactOwn = { operationId: 'op_redact_1', credentialId: redactPending.credential.credentialId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' };
    const spy = vi.spyOn(env.coordinator, 'recoverOperation');
    spy.mockImplementationOnce(async function () {
      return {
        ok: false,
        reasonCode: 'upstream_failed',
        newSecret: SECRET_1,
        secretValue: SECRET_1,
        apiKey: SECRET_1,
        Authorization: 'Bearer ' + SECRET_1,
        detail: {
          nested: [{ apiKey: SECRET_1, Authorization: 'Bearer ' + SECRET_1, safe: 'visible' }],
          message: 'Authorization: Bearer ' + SECRET_1
        },
        errorText: 'Bearer ' + SECRET_1
      };
    });
    const res = await env.service.recoverOperation(redactOwn);
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('upstream_failed');
    const resText = JSON.stringify(res);
    expect(resText).not.toContain(SECRET_1);
    expect(resText).not.toContain('Bearer ' + SECRET_1);
    expect(resText).not.toContain('newSecret');
    expect(resText).not.toContain('secretValue');
    expect(resText).not.toContain('apiKey');
    expect(res.Authorization).toBeUndefined();
    expect(res.detail.nested[0].Authorization).toBeUndefined();
    expect(res.detail.nested[0].apiKey).toBeUndefined();
    expect(resText).toContain('visible');
    expect(resText).toContain('[REDACTED]');

    spy.mockImplementationOnce(async function () {
      const err = new Error('Authorization: Bearer ' + SECRET_1);
      err.code = 'Bearer ' + SECRET_1;
      throw err;
    });
    const thrownRes = await env.service.recoverOperation(redactOwn);
    expect(thrownRes.ok).toBe(false);
    expect(thrownRes.operationId).toBe('op_redact_1');
    const thrownText = JSON.stringify(thrownRes);
    expect(thrownText).not.toContain(SECRET_1);
    expect(thrownText).toContain('[REDACTED]');

    const nested = stripSensitive({
      activeSecretVersion: 3,
      secretVersion: 2,
      top: {
        newSecret: SECRET_1,
        arr: [
          { secretRef: 'ref', secretValue: SECRET_1, token: SECRET_1, keep: 'yes' },
          'https://example.test/v1?api_key=' + SECRET_1 + '&x=1',
          new Error('Authorization: Bearer ' + SECRET_1)
        ]
      }
    });
    const nestedText = JSON.stringify(nested);
    expect(nestedText).not.toContain(SECRET_1);
    expect(nestedText).not.toContain('secretRef');
    expect(nestedText).not.toContain('secretValue');
    expect(nestedText).not.toContain('"token"');
    expect(nested.activeSecretVersion).toBe(3);
    expect(nested.secretVersion).toBe(2);
    expect(nested.top.arr[0].keep).toBe('yes');
  });

  it('R11: governance/settings UI expose Rotate and pending recovery entry points with safe input ordering and waiting non-success copy', function () {
    const govStart = HTML.indexOf('function _veVoiceGovernanceBlock');
    const govEnd = HTML.indexOf('window.voiceOnlineQwenSaveConfig = function', govStart);
    expect(govStart).toBeGreaterThan(-1);
    expect(govEnd).toBeGreaterThan(govStart);
    const gov = HTML.slice(govStart, govEnd);

    expect(gov).toContain('veGovRotateSecret_');
    expect(gov).toContain('voiceOnlineRotateManaged');
    expect(gov).toContain('轮换 Managed 凭据密钥');
    expect(gov).toContain('voiceOnlineRecoverOperation');
    expect(gov).toContain('voiceOnlineRetryManagedBinding');
    expect(gov).toContain('待恢复操作');
    expect(gov).toContain('等待原因');
    expect(gov).toContain('有效租约');
    expect(gov).toContain('可恢复');
    expect(gov).toContain('需确认');
    expect(gov).toContain('下一步');
    expect(gov).toContain('操作标识');
    for (const bad of ['innerHTML', 'localStorage', 'sessionStorage', 'Bearer', 'Authorization', 'secretRef', 'secretValue', 'clearProviderKey', 'deleteLegacy', 'legacySlotDelete', 'voice-cred:']) {
      expect(gov, bad).not.toContain(bad);
    }
    expect(HTML).not.toContain('secretRef');

    // Governance rotate uses secret-input action:'rotate' through Coordinator and
    // prefers the main pending rotate opId (no duplicate secret write).
    const rotStart = HTML.indexOf('window.voiceOnlineRotateManaged = function');
    const rotEnd = HTML.indexOf('window.voiceOnlineRecoverOperation = function', rotStart);
    expect(rotStart).toBeGreaterThan(-1);
    expect(rotEnd).toBeGreaterThan(rotStart);
    const rotSlice = HTML.slice(rotStart, rotEnd);
    expect(rotSlice).toContain("action: 'rotate'");
    expect(rotSlice).toContain('newSecret: secretVal');
    expect(rotSlice).toContain('opId: opId');
    expect(rotSlice).toContain('aiCredentialRecoverOperation(');
    expect(rotSlice).toContain('_veVoiceGovFindPending(pid, \'rotate\'');
    expect(rotSlice).toContain('尚未完成');
    expect(rotSlice).toContain('waiting_for_leases');
    expect(rotSlice).toContain('不会重复写入新密钥');
    const rotClearIdx = rotSlice.indexOf("secretEl.value = ''");
    const rotCallIdx = rotSlice.lastIndexOf('aiCredentialSecretInput(');
    expect(rotClearIdx).toBeGreaterThan(-1);
    expect(rotCallIdx).toBeGreaterThan(rotClearIdx);
    expect(rotSlice).not.toContain('localStorage');
    expect(rotSlice).not.toContain('sessionStorage');

    const recoverStart = HTML.indexOf('window.voiceOnlineRecoverOperation = function');
    const recoverEnd = HTML.indexOf('window.voiceOnlineGovernanceAction = function', recoverStart);
    expect(recoverEnd).toBeGreaterThan(recoverStart);
    const recoverSlice = HTML.slice(recoverStart, recoverEnd);
    expect(recoverSlice).toContain('aiCredentialRecoverOperation(payload)');
    expect(recoverSlice).toContain('requiresConfirmation');
    expect(recoverSlice).toContain('confirm(');
    expect(recoverSlice).toContain('operationId: opId');
    expect(recoverSlice).toContain('_veVoiceGovEnsureCaps');

    // Pending renderer lists state/provider/capability/consumer/recovery context.
    const pendingStart = HTML.indexOf('function _veVoiceGovPendingOps');
    const pendingEnd = HTML.indexOf('function _veVoiceGovernanceRefresh', pendingStart);
    expect(pendingEnd).toBeGreaterThan(pendingStart);
    const pendingSlice = HTML.slice(pendingStart, pendingEnd);
    expect(pendingSlice).toContain('pendingOperations');
    expect(pendingSlice).toContain('op.operationId');
    expect(pendingSlice).toContain('op.providerId');
    expect(pendingSlice).toContain('op.capabilityId');
    expect(pendingSlice).toContain('op.consumerId');
    expect(pendingSlice).toContain('op.recoverable');
    expect(pendingSlice).toContain('op.requiresConfirmation');
    expect(pendingSlice).toContain('op.validLeaseCount');
    expect(pendingSlice).toContain('voiceOnlineRecoverOperation');

    // Settings page recovery + original-opId reuse + waiting non-success copy.
    expect(HTML).toContain('id="aiCredPendingList"');
    const credRecoverStart = HTML.indexOf('function _aiCredRecover(');
    const credRecoverEnd = HTML.indexOf('function _aiCredRenderPending', credRecoverStart);
    expect(credRecoverEnd).toBeGreaterThan(credRecoverStart);
    const credRecoverSlice = HTML.slice(credRecoverStart, credRecoverEnd);
    expect(credRecoverSlice).toContain('aiCredentialRecoverOperation(payload)');
    expect(credRecoverSlice).toContain('尚未完成');
    expect(credRecoverSlice).toContain('alreadyCompleted');
    expect(credRecoverSlice).toContain('operationId: String(opId');

    const credCreateStart = HTML.indexOf('window.aiCredCreateSecret = function');
    const credCreateSlice = HTML.slice(credCreateStart, credCreateStart + 1400);
    expect(credCreateSlice).toContain("_aiCredPend('createWithSecret'");
    expect(credCreateSlice).toContain('_aiCredNewOpId');
    expect(credCreateSlice).toContain('payload.opId=');
    expect(credCreateSlice).toContain('waiting_for_leases');
    const credAdoptStart = HTML.indexOf('window.aiCredAdoptLegacy = function');
    const credAdoptSlice = HTML.slice(credAdoptStart, HTML.indexOf('window.aiCredCreateSecret = function', credAdoptStart));
    expect(credAdoptSlice).toContain("_aiCredPend('adoptLegacy'");

    const credRotateStart = HTML.indexOf('window.aiCredRotate = function');
    const credRotateEnd = HTML.indexOf('window.aiCredRecoverOperation = function', credRotateStart);
    expect(credRotateEnd).toBeGreaterThan(credRotateStart);
    const credRotateSlice = HTML.slice(credRotateStart, credRotateEnd);
    expect(credRotateSlice).toContain("_aiCredPend('rotate'");
    expect(credRotateSlice).toContain("action: 'rotate'");
    expect(credRotateSlice).toContain('_aiCredNewOpId');
    expect(credRotateSlice).toContain('opId: opId');
    expect(credRotateSlice).toContain('尚未完成');
    expect(credRotateSlice).toContain('waiting_for_leases');
    const credClearIdx = credRotateSlice.indexOf("secretEl.value = ''");
    const credCallIdx = credRotateSlice.lastIndexOf('aiCredentialSecretInput(');
    expect(credClearIdx).toBeGreaterThan(-1);
    expect(credCallIdx).toBeGreaterThan(credClearIdx);
  });

  it('R12: createWithSecret pending matching is unique per full context and ambiguous_pending for two same-context ops; explicit original opId recovery resolves it', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);

    const emptyList = await loaded.api.aiCredentialList({});
    expect(emptyList.ok).toBe(true);
    expect(emptyList.pendingOperations).toEqual([]);

    const o1 = insertPendingMigration(env, {
      opId: 'op_pend_create_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_1
    });
    const od = insertPendingMigration(env, {
      opId: 'op_pend_deepseek_1', capabilityId: DEEPSEEK_CAP, sourceKind: 'new-secret', secret: SECRET_3
    });

    let list = await loaded.api.aiCredentialList({});
    let a1 = list.pendingOperations.find(function (x) { return x.operationId === 'op_pend_create_1'; });
    let ad = list.pendingOperations.find(function (x) { return x.operationId === 'op_pend_deepseek_1'; });
    expect(a1.matchState).toBe('unique');
    expect(a1.autoMatchable).toBe(true);
    expect(a1.ambiguous).toBe(false);
    expect(a1.candidateCount).toBe(1);
    expect(a1.candidateOperationIds).toEqual(['op_pend_create_1']);
    expect(ad.matchState).toBe('unique');
    expect(ad.autoMatchable).toBe(true);
    expect(ad.candidateOperationIds).toEqual(['op_pend_deepseek_1']);

    insertPendingMigration(env, {
      opId: 'op_pend_create_2', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_2
    });
    list = await loaded.api.aiCredentialList({});
    a1 = list.pendingOperations.find(function (x) { return x.operationId === 'op_pend_create_1'; });
    const a2 = list.pendingOperations.find(function (x) { return x.operationId === 'op_pend_create_2'; });
    ad = list.pendingOperations.find(function (x) { return x.operationId === 'op_pend_deepseek_1'; });
    expect(a1.matchState).toBe('ambiguous_pending');
    expect(a2.matchState).toBe('ambiguous_pending');
    for (const a of [a1, a2]) {
      expect(a.autoMatchable).toBe(false);
      expect(a.ambiguous).toBe(true);
      expect(a.reasonCode).toBe('ambiguous_pending');
      expect(a.candidateCount).toBe(2);
      expect(a.candidateOperationIds).toEqual(['op_pend_create_1', 'op_pend_create_2']);
    }
    // Different provider/consumer context is not dragged into the ambiguity.
    expect(ad.matchState).toBe('unique');
    expect(ad.candidateOperationIds).toEqual(['op_pend_deepseek_1']);
    const listText = JSON.stringify(list);
    for (const secret of [SECRET_1, SECRET_2, SECRET_3]) expect(listText).not.toContain(secret);

    const rec1 = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_pend_create_1', credentialId: o1.credential.credentialId,
      capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(rec1.ok).toBe(true);
    expect(rec1.operationId).toBe('op_pend_create_1');
    expect(rec1.operationState).toBe('completed');

    list = await loaded.api.aiCredentialList({});
    const left = list.pendingOperations.find(function (x) { return x.operationId === 'op_pend_create_2'; });
    expect(left.matchState).toBe('unique');
    expect(left.autoMatchable).toBe(true);
    expect(left.candidateCount).toBe(1);
    expect(left.candidateOperationIds).toEqual(['op_pend_create_2']);

    const rec2 = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_pend_create_2', credentialId: a2.credentialId,
      capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(rec2.ok).toBe(true);
    expect(rec2.operationId).toBe('op_pend_create_2');
    expect(rec2.operationState).toBe('completed');
    const recD = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_pend_deepseek_1', credentialId: od.credential.credentialId,
      capabilityId: DEEPSEEK_CAP, consumerId: 'voice:deepseek'
    });
    expect(recD.ok).toBe(true);
    expect(recD.operationState).toBe('completed');
    expect((await loaded.api.aiCredentialList({})).pendingOperations).toEqual([]);
    expect(countRows(env, 'ai_credential_operations')).toBe(3);
  });

  it('R13: adoptLegacy pending ambiguity uses ambiguous_pending and explicit recovery of one original opId resolves the other to unique', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const readSpy = vi.spyOn(env.legacyReader, 'readVoiceKey');
    const llmSpy = vi.spyOn(env.legacyReader, 'readLlmApiKey');

    const first = insertPendingMigration(env, {
      opId: 'op_adopt_amb_1', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', secret: SECRET_1
    });
    insertPendingMigration(env, {
      opId: 'op_adopt_amb_2', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', secret: SECRET_2
    });

    let list = await loaded.api.aiCredentialList({});
    let s1 = list.pendingOperations.find(function (x) { return x.operationId === 'op_adopt_amb_1'; });
    const s2 = list.pendingOperations.find(function (x) { return x.operationId === 'op_adopt_amb_2'; });
    for (const s of [s1, s2]) {
      expect(s.operationType).toBe('adoptLegacy');
      expect(s.state).toBe('needs_confirmation');
      expect(s.confirmationPersisted).toBe(true);
      expect(s.matchState).toBe('ambiguous_pending');
      expect(s.autoMatchable).toBe(false);
      expect(s.candidateOperationIds).toEqual(['op_adopt_amb_1', 'op_adopt_amb_2']);
    }

    const rec1 = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_adopt_amb_1', credentialId: first.credential.credentialId,
      capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(rec1.ok).toBe(true);
    expect(rec1.operationId).toBe('op_adopt_amb_1');
    expect(rec1.operationState).toBe('completed');

    list = await loaded.api.aiCredentialList({});
    s1 = list.pendingOperations.find(function (x) { return x.operationId === 'op_adopt_amb_2'; });
    expect(s1.matchState).toBe('unique');
    expect(s1.autoMatchable).toBe(true);
    expect(s1.candidateOperationIds).toEqual(['op_adopt_amb_2']);
    expect(readSpy).not.toHaveBeenCalled();
    expect(llmSpy).not.toHaveBeenCalled();
  });

  it('R14: adoptLegacy requires explicit product confirmation, persisted confirmation cannot be bypassed via recover/adopt opId, and forged confirmation fields are rejected', async function () {
    const legacy = new Map([
      ['voice-cred:openai-gpt:api-key', LEGACY_VOICE_SECRET],
      ['llm-api-key', 'sk-test-recovery-llm-keep-0123456789abcdef']
    ]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const readVoiceSpy = vi.spyOn(env.legacyReader, 'readVoiceKey');
    const readLlmSpy = vi.spyOn(env.legacyReader, 'readLlmApiKey');
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    const coordSpy = vi.spyOn(env.coordinator, 'recoverOperation');

    const initial = await env.service.adoptLegacy({
      sourceKind: 'voice-legacy', sourceProviderId: 'openai-gpt',
      targetCapabilityId: OPENAI_CAP, scope: { region: 'global', accountType: 'payg' }
    });
    expect(initial.ok).toBe(false);
    expect(initial.reasonCode).toBe('product_scope_unconfirmed');
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(countRows(env, 'ai_credential_operations')).toBe(0);
    expect(countRows(env, 'ai_credentials')).toBe(0);

    const pending = insertPendingMigration(env, {
      opId: 'op_adopt_unconfirmed_1', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', secret: SECRET_1, noConfirmation: true
    });
    const credId = pending.credential.credentialId;

    const list = await loaded.api.aiCredentialList({});
    const summary = list.pendingOperations.find(function (x) { return x.operationId === 'op_adopt_unconfirmed_1'; });
    expect(summary.confirmationPersisted).toBe(false);
    expect(summary.ownershipState).toBe('authoritative_single');
    expect(summary.state).toBe('needs_confirmation');
    expect(summary.matchState).toBe('unmatchable');
    expect(summary.autoMatchable).toBe(false);

    const own = {
      operationId: 'op_adopt_unconfirmed_1', credentialId: credId,
      capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    };
    const refused = await loaded.api.aiCredentialRecoverOperation(own);
    expect(refused.ok).toBe(false);
    expect(refused.reasonCode).toBe('confirmation_required');
    expect(refused.operationState).toBe('needs_confirmation');
    expect(refused.recoverable).toBe(true);
    expect(coordSpy).not.toHaveBeenCalled();
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.registry.getOperation('op_adopt_unconfirmed_1').phase).toBe('secret_verified');
    expect(env.registry.getCredential(credId).status).toBe('pending_migration');
    expect(JSON.stringify(refused)).not.toContain(LEGACY_VOICE_SECRET);
    expect(JSON.stringify(refused)).not.toContain(SECRET_1);

    const direct = await env.coordinator.recoverOperation('op_adopt_unconfirmed_1');
    expect(direct.ok).toBe(false);
    expect(direct.reasonCode).toBe('confirmation_required');
    expect(coordSpy).toHaveBeenCalledTimes(1);
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.registry.getOperation('op_adopt_unconfirmed_1').phase).toBe('secret_verified');

    const forged = await loaded.api.aiCredentialRecoverOperation(Object.assign({}, own, { migrationConfirmed: true }));
    expect(forged.ok).toBe(false);
    expect(forged.reasonCode).toBe('unexpected_field');

    // Re-entering adoptLegacy with an existing opId must not mutate confirmation evidence.
    const reenter = await env.service.adoptLegacy({
      sourceKind: 'voice-legacy', sourceProviderId: 'openai-gpt',
      targetCapabilityId: OPENAI_CAP, productScopeConfirm: [capOf(OPENAI_CAP).apiProduct],
      scope: { region: 'global', accountType: 'payg' }, opId: 'op_adopt_unconfirmed_1'
    });
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    const opAfter = env.registry.getOperation('op_adopt_unconfirmed_1');
    expect(opAfter.phase).toBe('secret_verified');
    expect(opAfter.operationSnapshot.migrationConfirmed).toBeUndefined();
    expect(opAfter.operationSnapshot.confirmedProducts).toBeUndefined();
    expect(reenter).toBeTruthy();

    const refusedAgain = await env.service.recoverOperation(own);
    expect(refusedAgain.ok).toBe(false);
    expect(refusedAgain.reasonCode).toBe('confirmation_required');
    expect(coordSpy).toHaveBeenCalledTimes(1);
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.get('llm-api-key')).toBe('sk-test-recovery-llm-keep-0123456789abcdef');
  });

  it('R15: persisted adoptLegacy confirmation survives a fresh Service instance and recovery reuses the original opId without re-reading or copying legacy secrets', async function () {
    const legacy = new Map([
      ['voice-cred:openai-gpt:api-key', LEGACY_VOICE_SECRET],
      ['llm-api-key', 'sk-test-recovery-llm-untouched-0123456789abcdef']
    ]);
    env = createEnv({ legacy: legacy });
    const readVoiceSpy = vi.spyOn(env.legacyReader, 'readVoiceKey');
    const readLlmSpy = vi.spyOn(env.legacyReader, 'readLlmApiKey');
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    await env.service.initialize();
    // Startup must never auto-adopt or read legacy slots (including llm-api-key).
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    const pending = insertPendingMigration(env, {
      opId: 'op_adopt_confirmed_1', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', secret: SECRET_1
    });
    const credId = pending.credential.credentialId;

    const fresh = createRefreshService(env);
    const list = fresh.listPendingOperations({});
    const summary = list.find(function (x) { return x.operationId === 'op_adopt_confirmed_1'; });
    expect(summary.confirmationPersisted).toBe(true);
    expect(summary.state).toBe('needs_confirmation');
    expect(summary.matchState).toBe('unique');
    expect(summary.autoMatchable).toBe(true);

    const rec = await fresh.recoverOperation({
      operationId: 'op_adopt_confirmed_1', credentialId: credId,
      capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(rec.ok).toBe(true);
    expect(rec.operationId).toBe('op_adopt_confirmed_1');
    expect(rec.operationState).toBe('completed');
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.registry.getCredential(credId).status).toBe('active');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(credId);
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.get('llm-api-key')).toBe('sk-test-recovery-llm-untouched-0123456789abcdef');
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(JSON.stringify(rec)).not.toContain(LEGACY_VOICE_SECRET);
    expect(JSON.stringify(rec)).not.toContain(SECRET_1);
  });

  it('R16: recoverOperation enforces complete ownership context, rejects forged/cross-consumer fields before Coordinator, and handles completed/failed/unavailable operations', async function () {
    env = createEnv();
    await env.service.initialize();
    const pending = insertPendingMigration(env, {
      opId: 'op_own_req_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_1
    });
    const credId = pending.credential.credentialId;
    const coordSpy = vi.spyOn(env.coordinator, 'recoverOperation');

    const missingCases = [
      { operationId: 'op_own_req_1' },
      { operationId: 'op_own_req_1', capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' },
      { operationId: 'op_own_req_1', credentialId: credId, consumerId: 'voice:openai-gpt' },
      { operationId: 'op_own_req_1', credentialId: credId, capabilityId: OPENAI_CAP }
    ];
    for (const payload of missingCases) {
      const res = await env.service.recoverOperation(payload);
      expect(res.ok, JSON.stringify(payload)).toBe(false);
      expect(res.reasonCode, JSON.stringify(payload)).toBe('operation_ownership_required');
    }
    expect(coordSpy).not.toHaveBeenCalled();

    const otherCred = insertActiveCredential(env, {
      issuer: 'openai', scope: { region: 'global', accountType: 'payg' },
      authScheme: baseFields(OPENAI_CAP).authScheme, secret: SECRET_2
    });
    const mismatchCases = [
      { operationId: 'op_own_req_1', credentialId: otherCred.credentialId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' },
      { operationId: 'op_own_req_1', credentialId: credId, capabilityId: DEEPSEEK_CAP, consumerId: 'voice:openai-gpt' },
      { operationId: 'op_own_req_1', credentialId: credId, capabilityId: OPENAI_CAP, consumerId: 'voice:deepseek' }
    ];
    for (const payload of mismatchCases) {
      const res = await env.service.recoverOperation(payload);
      expect(res.ok, JSON.stringify(payload)).toBe(false);
      expect(res.reasonCode, JSON.stringify(payload)).toBe('operation_ownership_mismatch');
    }
    expect(coordSpy).not.toHaveBeenCalled();
    expect(env.registry.getOperation('op_own_req_1').phase).toBe('secret_verified');

    const fullOwn = { operationId: 'op_own_req_1', credentialId: credId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' };
    const okRec = await env.service.recoverOperation(fullOwn);
    expect(okRec.ok).toBe(true);
    expect(okRec.operationId).toBe('op_own_req_1');
    expect(okRec.operationState).toBe('completed');
    expect(coordSpy).toHaveBeenCalledTimes(1);

    const completedMissing = await env.service.recoverOperation({ operationId: 'op_own_req_1' });
    expect(completedMissing.reasonCode).toBe('operation_ownership_required');
    const completedWrong = await env.service.recoverOperation({ operationId: 'op_own_req_1', credentialId: credId, capabilityId: OPENAI_CAP, consumerId: 'voice:deepseek' });
    expect(completedWrong.reasonCode).toBe('operation_ownership_mismatch');
    const completedOk = await env.service.recoverOperation(fullOwn);
    expect(completedOk.ok).toBe(true);
    expect(completedOk.alreadyCompleted).toBe(true);
    expect(coordSpy).toHaveBeenCalledTimes(1);

    const activeFailed = insertActiveCredential(env, {
      issuer: 'openai', scope: { region: 'global', accountType: 'payg' },
      authScheme: baseFields(OPENAI_CAP).authScheme, secret: SECRET_3
    });
    env.registry.insertOperation({
      operationId: 'op_own_failed_1', kind: 'rotate', credentialId: activeFailed.credentialId,
      targetCredentialVersion: 2, phase: 'failed', status: 'failed',
      operationSnapshot: { fromVersion: 1, targetVersion: 2, bindings: [{ consumerId: 'voice:openai-gpt', capabilityId: OPENAI_CAP, providerId: 'openai-gpt' }] },
      completedActions: [], pendingActions: []
    });
    const failedMissing = await env.service.recoverOperation({
      operationId: 'op_own_failed_1', credentialId: activeFailed.credentialId, capabilityId: OPENAI_CAP
    });
    expect(failedMissing.reasonCode).toBe('operation_ownership_required');
    const failedFull = await env.service.recoverOperation({
      operationId: 'op_own_failed_1', credentialId: activeFailed.credentialId, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(failedFull.ok).toBe(false);
    expect(failedFull.reasonCode).toBe('rotate_failed');
    expect(failedFull.operationState).toBe('failed');
    expect(coordSpy).toHaveBeenCalledTimes(1);

    const activeNoBind = insertActiveCredential(env, {
      issuer: 'openai', scope: { region: 'global', accountType: 'payg' },
      authScheme: baseFields(OPENAI_CAP).authScheme, secret: SECRET_1
    });
    env.registry.insertOperation({
      operationId: 'op_own_nobind_1', kind: 'rotate', credentialId: activeNoBind.credentialId,
      targetCredentialVersion: 2, phase: 'new_secret_written', status: 'in_progress',
      operationSnapshot: { fromVersion: 1, targetVersion: 2, bindings: [] },
      completedActions: [], pendingActions: []
    });
    const list = env.service.listPendingOperations({});
    const nobindSummary = list.find(function (x) { return x.operationId === 'op_own_nobind_1'; });
    expect(nobindSummary.ownershipState).toBe('insufficient');
    expect(nobindSummary.matchState).toBe('unmatchable');
    expect(nobindSummary.autoMatchable).toBe(false);
    const unavailable = await env.service.recoverOperation({
      operationId: 'op_own_nobind_1', credentialId: activeNoBind.credentialId,
      capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(unavailable.ok).toBe(false);
    expect(unavailable.reasonCode).toBe('operation_ownership_unavailable');
    expect(coordSpy).toHaveBeenCalledTimes(1);
  });

  it('R17: multi-binding rotate summary exposes authoritative bindings, filters by each context, validates pairs and completes only after lease drain without rewriting the new secret', async function () {
    env = createEnv({ leaseTtlMs: 5000 });
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const products = ['siliconflow-cn-audio-speech', 'siliconflow-cn-chat'];

    const base = await env.service.secretInput({
      action: 'create', capabilityId: SIL_MAIN_CAP, issuer: 'siliconflow-cn', newSecret: SECRET_1,
      productScopeConfirm: products, scope: { region: 'cn', accountType: 'payg' },
      label: 'multi-binding', opId: 'op_multi_base_1'
    });
    expect(base.ok).toBe(true);
    const credId = base.credentialId;
    const bound = await env.service.bind({
      capabilityId: SIL_LLM_CAP, credentialId: credId, issuer: 'siliconflow-cn',
      productScopeConfirm: products
    });
    expect(bound.ok).toBe(true);
    const bindings = env.registry.listBindings({ credentialId: credId });
    expect(bindings.length).toBe(2);

    const lease = env.leaseManager.acquireLease({ credentialId: credId, requestKind: 'recovery-test' });
    expect(lease.ok).toBe(true);
    const rot = await loaded.api.aiCredentialSecretInput({
      action: 'rotate', credentialId: credId, newSecret: SECRET_2, opId: 'op_multi_rotate_1'
    });
    expect(rot.ok).toBe(true);
    expect(rot.waiting).toBe(true);
    expect(rot.reasonCode).toBe('waiting_for_leases');
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');

    const list = await loaded.api.aiCredentialList({});
    const op = list.pendingOperations.find(function (x) { return x.operationId === 'op_multi_rotate_1'; });
    expect(op).toBeTruthy();
    expect(op.operationType).toBe('rotate');
    expect(op.state).toBe('waiting_for_leases');
    expect(op.ownershipState).toBe('authoritative_multi');
    expect(op.capabilityId).toBe('');
    expect(op.consumerId).toBe('');
    expect(op.providerId).toBe('');
    expect(op.issuer).toBe('siliconflow-cn');
    expect(Array.isArray(op.ownershipBindings)).toBe(true);
    expect(op.ownershipBindings.length).toBe(2);
    const capsInOp = op.ownershipBindings.map(function (b) { return b.capabilityId; }).sort();
    expect(capsInOp).toEqual([SIL_LLM_CAP, SIL_MAIN_CAP].sort());
    const consInOp = op.ownershipBindings.map(function (b) { return b.consumerId; }).sort();
    expect(consInOp).toEqual(['llm:siliconflow', 'voice:siliconflow'].sort());
    for (const b of op.ownershipBindings) {
      expect(b.providerId).toBe('siliconflow');
      expect(b.issuer).toBe('siliconflow-cn');
    }
    expect(op.matchState).toBe('unique');
    expect(op.candidateOperationIds).toEqual(['op_multi_rotate_1']);

    const byMain = env.service.listPendingOperations({ capabilityId: SIL_MAIN_CAP, consumerId: 'voice:siliconflow' });
    expect(byMain.some(function (x) { return x.operationId === 'op_multi_rotate_1'; })).toBe(true);
    const byLlm = env.service.listPendingOperations({ capabilityId: SIL_LLM_CAP, consumerId: 'llm:siliconflow' });
    expect(byLlm.some(function (x) { return x.operationId === 'op_multi_rotate_1'; })).toBe(true);
    const byOther = env.service.listPendingOperations({ capabilityId: DEEPSEEK_CAP, consumerId: 'voice:deepseek' });
    expect(byOther.some(function (x) { return x.operationId === 'op_multi_rotate_1'; })).toBe(false);
    const listText = JSON.stringify(list);
    expect(listText).not.toContain(SECRET_1);
    expect(listText).not.toContain(SECRET_2);
    expect(listText).not.toContain('secretRef');
    expect(listText).not.toContain('Bearer');
    expect(listText).not.toContain('Authorization');

    const missing = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_multi_rotate_1' });
    expect(missing.ok).toBe(false);
    expect(missing.reasonCode).toBe('operation_ownership_required');
    const crossPair1 = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_multi_rotate_1', credentialId: credId,
      capabilityId: SIL_MAIN_CAP, consumerId: 'llm:siliconflow'
    });
    expect(crossPair1.ok).toBe(false);
    expect(crossPair1.reasonCode).toBe('operation_ownership_mismatch');
    const crossPair2 = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_multi_rotate_1', credentialId: credId,
      capabilityId: SIL_LLM_CAP, consumerId: 'voice:siliconflow'
    });
    expect(crossPair2.ok).toBe(false);
    expect(crossPair2.reasonCode).toBe('operation_ownership_mismatch');

    const waitingMain = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_multi_rotate_1', credentialId: credId,
      capabilityId: SIL_MAIN_CAP, consumerId: 'voice:siliconflow'
    });
    expect(waitingMain.ok).toBe(true);
    expect(waitingMain.waiting).toBe(true);
    expect(waitingMain.operationState).toBe('waiting_for_leases');
    const waitingLlm = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_multi_rotate_1', credentialId: credId,
      capabilityId: SIL_LLM_CAP, consumerId: 'llm:siliconflow'
    });
    expect(waitingLlm.ok).toBe(true);
    expect(waitingLlm.waiting).toBe(true);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(SECRET_1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v2')).toBe(SECRET_2);

    env.leaseManager.releaseLease({ leaseId: lease.leaseId });
    const done = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_multi_rotate_1', credentialId: credId,
      capabilityId: SIL_LLM_CAP, consumerId: 'llm:siliconflow'
    });
    expect(done.ok).toBe(true);
    expect(done.operationState).toBe('completed');
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.backend._map.has('Rokit|ai-cred:' + credId + ':v1')).toBe(false);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v2')).toBe(SECRET_2);
    expect(env.registry.getCredential(credId).activeSecretVersion).toBe(2);

    // A seeded operation snapshot with only one binding must not inherit the
    // credential's current extra binding as ownership.
    env.registry.insertOperation({
      operationId: 'op_multi_seed_1', kind: 'rotate', credentialId: credId,
      targetCredentialVersion: 3, phase: 'new_secret_written', status: 'in_progress',
      operationSnapshot: {
        fromVersion: 2, targetVersion: 3,
        bindings: [{ consumerId: 'voice:siliconflow', capabilityId: SIL_MAIN_CAP, providerId: 'siliconflow' }]
      },
      completedActions: [], pendingActions: []
    });
    const seedList = env.service.listPendingOperations({});
    const seeded = seedList.find(function (x) { return x.operationId === 'op_multi_seed_1'; });
    expect(seeded.ownershipState).toBe('authoritative_single');
    expect(seeded.ownershipBindings.length).toBe(1);
    expect(seeded.capabilityId).toBe(SIL_MAIN_CAP);
    expect(seeded.consumerId).toBe('voice:siliconflow');
    const llmFiltered = env.service.listPendingOperations({ capabilityId: SIL_LLM_CAP, consumerId: 'llm:siliconflow' });
    expect(llmFiltered.some(function (x) { return x.operationId === 'op_multi_seed_1'; })).toBe(false);
    const coordSpy = vi.spyOn(env.coordinator, 'recoverOperation');
    const wrongOwner = await env.service.recoverOperation({
      operationId: 'op_multi_seed_1', credentialId: credId,
      capabilityId: SIL_LLM_CAP, consumerId: 'llm:siliconflow'
    });
    expect(wrongOwner.ok).toBe(false);
    expect(wrongOwner.reasonCode).toBe('operation_ownership_mismatch');
    expect(coordSpy).not.toHaveBeenCalled();
  });

  it('R18: two waiting rotate operations with the same context become ambiguous_pending; waiting recovery never rewrites the new secret and explicit selection completes each original opId', async function () {
    env = createEnv({ leaseTtlMs: 5000 });
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);

    const baseA = await createManaged(env, { capabilityId: OPENAI_CAP, secret: SECRET_1, opId: 'op_rot_amb_baseA' });
    expect(baseA.ok).toBe(true);
    const credA = baseA.credentialId;
    const leaseA = env.leaseManager.acquireLease({ credentialId: credA, requestKind: 'recovery-test' });
    expect(leaseA.ok).toBe(true);
    const rotA = await loaded.api.aiCredentialSecretInput({
      action: 'rotate', credentialId: credA, newSecret: SECRET_2, opId: 'op_rot_amb_A'
    });
    expect(rotA.ok).toBe(true);
    expect(rotA.waiting).toBe(true);

    const baseB = await createManaged(env, { capabilityId: OPENAI_CAP, secret: SECRET_3, opId: 'op_rot_amb_baseB' });
    expect(baseB.ok).toBe(true);
    const credB = baseB.credentialId;
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(credB);
    const leaseB = env.leaseManager.acquireLease({ credentialId: credB, requestKind: 'recovery-test' });
    expect(leaseB.ok).toBe(true);
    const rotB = await loaded.api.aiCredentialSecretInput({
      action: 'rotate', credentialId: credB, newSecret: SECRET_4, opId: 'op_rot_amb_B'
    });
    expect(rotB.ok).toBe(true);
    expect(rotB.waiting).toBe(true);

    const coordSpy = vi.spyOn(env.coordinator, 'recoverOperation');
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    const list = await loaded.api.aiCredentialList({});
    const a = list.pendingOperations.find(function (x) { return x.operationId === 'op_rot_amb_A'; });
    const b = list.pendingOperations.find(function (x) { return x.operationId === 'op_rot_amb_B'; });
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    for (const op of [a, b]) {
      expect(op.operationType).toBe('rotate');
      expect(op.state).toBe('waiting_for_leases');
      expect(op.waitingForLeases).toBe(true);
      expect(op.validLeaseCount).toBe(1);
      expect(op.ownershipState).toBe('authoritative_single');
      expect(op.matchState).toBe('ambiguous_pending');
      expect(op.autoMatchable).toBe(false);
      expect(op.ambiguous).toBe(true);
      expect(op.reasonCode).toBe('ambiguous_pending');
      expect(op.candidateCount).toBe(2);
      expect(op.candidateOperationIds).toEqual(['op_rot_amb_A', 'op_rot_amb_B']);
    }
    expect(coordSpy).not.toHaveBeenCalled();
    const listText = JSON.stringify(list);
    for (const secret of [SECRET_1, SECRET_2, SECRET_3, SECRET_4]) expect(listText).not.toContain(secret);

    const ownA = { operationId: 'op_rot_amb_A', credentialId: credA, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' };
    const ownB = { operationId: 'op_rot_amb_B', credentialId: credB, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt' };

    const waitA1 = await loaded.api.aiCredentialRecoverOperation(ownA);
    expect(waitA1.ok).toBe(true);
    expect(waitA1.waiting).toBe(true);
    expect(waitA1.operationState).toBe('waiting_for_leases');
    const waitA2 = await loaded.api.aiCredentialRecoverOperation(ownA);
    expect(waitA2.ok).toBe(true);
    expect(waitA2.waiting).toBe(true);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.backend._map.get('Rokit|ai-cred:' + credA + ':v1')).toBe(SECRET_1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credA + ':v2')).toBe(SECRET_2);

    env.leaseManager.releaseLease({ leaseId: leaseA.leaseId });
    const doneA = await loaded.api.aiCredentialRecoverOperation(ownA);
    expect(doneA.ok).toBe(true);
    expect(doneA.operationState).toBe('completed');
    expect(doneA.operationId).toBe('op_rot_amb_A');
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.backend._map.has('Rokit|ai-cred:' + credA + ':v1')).toBe(false);
    expect(env.backend._map.get('Rokit|ai-cred:' + credA + ':v2')).toBe(SECRET_2);
    expect(env.registry.getCredential(credA).activeSecretVersion).toBe(2);

    const afterA = await loaded.api.aiCredentialList({});
    const leftB = afterA.pendingOperations.find(function (x) { return x.operationId === 'op_rot_amb_B'; });
    expect(leftB).toBeTruthy();
    expect(leftB.matchState).toBe('unique');
    expect(leftB.autoMatchable).toBe(true);
    expect(leftB.candidateOperationIds).toEqual(['op_rot_amb_B']);

    env.leaseManager.releaseLease({ leaseId: leaseB.leaseId });
    const doneB = await loaded.api.aiCredentialRecoverOperation(ownB);
    expect(doneB.ok).toBe(true);
    expect(doneB.operationState).toBe('completed');
    expect(doneB.operationId).toBe('op_rot_amb_B');
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.backend._map.has('Rokit|ai-cred:' + credB + ':v1')).toBe(false);
    expect(env.backend._map.get('Rokit|ai-cred:' + credB + ':v2')).toBe(SECRET_4);
    expect(env.registry.getCredential(credB).activeSecretVersion).toBe(2);
    expect((await loaded.api.aiCredentialList({})).pendingOperations).toEqual([]);
    expect(countRows(env, 'ai_credential_operations', "kind = 'rotate'")).toBe(2);
  });

  it('R19: pending summaries and error paths expose only non-sensitive ownership fields; IPC rejects untrusted senders and invalid payloads', async function () {
    env = createEnv();
    await env.service.initialize();
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const pending = insertPendingMigration(env, {
      opId: 'op_safe_summary_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_1
    });
    insertPendingMigration(env, {
      opId: 'op_safe_summary_2', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', secret: SECRET_2, noConfirmation: true
    });

    const list = await loaded.api.aiCredentialList({});
    const summary = list.pendingOperations.find(function (x) { return x.operationId === 'op_safe_summary_1'; });
    expect(Array.isArray(summary.ownershipBindings)).toBe(true);
    expect(summary.ownershipBindings.length).toBe(1);
    expect(Object.keys(summary.ownershipBindings[0]).sort()).toEqual(['capabilityId', 'consumerId', 'issuer', 'providerId']);
    expect(summary.ownershipState).toBe('authoritative_single');
    expect(summary.confirmationPersisted).toBe(true);
    expect(summary.matchState).toBe('unique');
    expect(summary.autoMatchable).toBe(true);
    expect(Array.isArray(summary.candidateOperationIds)).toBe(true);
    const text = JSON.stringify(list);
    for (const secret of [SECRET_1, SECRET_2]) expect(text).not.toContain(secret);
    for (const bad of ['secretRef', 'secretValue', 'newSecret', 'apiKey', 'Bearer', 'Authorization']) {
      expect(text).not.toContain(bad);
    }

    const rejectedOwn = await loaded.api.aiCredentialRecoverOperation({ operationId: 'op_safe_summary_1' });
    expect(rejectedOwn.ok).toBe(false);
    expect(rejectedOwn.reasonCode).toBe('operation_ownership_required');
    expect(JSON.stringify(rejectedOwn)).not.toContain(SECRET_1);

    const trusted = { sender: 'trusted' };
    const untrusted = { sender: 'evil' };
    for (const ch of ['ai-credential:list', 'ai-credential:status', 'ai-credential:recover-operation', 'ai-credential:secret-input', 'ai-credential:adopt-legacy']) {
      const denied = await ipc.invoke(ch, untrusted, { operationId: 'op_safe_summary_1' });
      expect(denied.ok, ch).toBe(false);
      expect(denied.reasonCode, ch).toBe('unauthorized_sender');
    }
    const badRecover = await ipc.invoke('ai-credential:recover-operation', trusted, 'not-an-object');
    expect(badRecover.ok).toBe(false);
    expect(badRecover.reasonCode).toBe('invalid_request');
    const badSecretType = await ipc.invoke('ai-credential:secret-input', trusted, { action: 'create', newSecret: 123 });
    expect(badSecretType.ok).toBe(false);
    expect(badSecretType.reasonCode).toBe('secret_invalid_type');
    const badAction = await ipc.invoke('ai-credential:secret-input', trusted, { action: 'delete', newSecret: SECRET_1 });
    expect(badAction.ok).toBe(false);
    expect(badAction.reasonCode).toBe('invalid_action');
    const badExtra = await ipc.invoke('ai-credential:secret-input', trusted, { action: 'create', newSecret: SECRET_1, extra: 'x' });
    expect(badExtra.ok).toBe(false);
    expect(badExtra.reasonCode).toBe('unexpected_field');
    expect(JSON.stringify(badExtra)).not.toContain(SECRET_1);
    expect(env.registry.getCredential(pending.credential.credentialId).status).toBe('pending_migration');
  });

  it('R20: UI guards block ambiguous/unmatchable pending auto-recovery and display non-sensitive candidate summaries', function () {
    // Static source guards only (not Electron E2E): UI auto-match entry points
    // must refuse ambiguous_pending and unmatchable states.
    expect(HTML).toContain('ambiguous_pending');
    expect(HTML).toContain('_aiCredPendMatch');
    expect(HTML).toContain('_veVoiceGovFindPendingMatch');
    expect(HTML).toContain('ambiguousPending');
    expect(HTML).toContain('多候选歧义');
    expect(HTML).toContain('候选操作');
    expect(HTML).toContain('ownershipBindings');
    expect(HTML).toContain('_aiCredOwnershipBindings');
    expect(HTML).toContain('_aiCredOwnershipFromOp');

    const pendStart = HTML.indexOf('function _aiCredOwnershipBindings');
    const pendEnd = HTML.indexOf('function _aiCredRecover(', pendStart);
    expect(pendStart).toBeGreaterThan(-1);
    expect(pendEnd).toBeGreaterThan(pendStart);
    const pendSlice = HTML.slice(pendStart, pendEnd);
    expect(pendSlice).toContain("status: 'ambiguous_pending'");
    expect(pendSlice).toContain("status: 'unmatchable'");
    expect(pendSlice).toContain('ambiguousPending: true');
    for (const bad of ['innerHTML', 'localStorage', 'sessionStorage', 'Bearer', 'Authorization', 'secretRef', 'secretValue']) {
      expect(pendSlice, bad).not.toContain(bad);
    }

    const credRotateStart = HTML.indexOf('window.aiCredRotate = function');
    const credRotateEnd = HTML.indexOf('window.aiCredRecoverOperation = function', credRotateStart);
    const credRotateSlice = HTML.slice(credRotateStart, credRotateEnd);
    expect(credRotateSlice).toContain('_aiCredHandleRotatePend');
    const rotatePendStart = HTML.indexOf('function _aiCredHandleRotatePend');
    const rotatePendEnd = HTML.indexOf('function _aiCredRecover(', rotatePendStart);
    expect(rotatePendStart).toBeGreaterThan(-1);
    expect(rotatePendEnd).toBeGreaterThan(rotatePendStart);
    const rotatePendSlice = HTML.slice(rotatePendStart, rotatePendEnd);
    expect(rotatePendSlice).toContain('pend.ambiguousPending');
    expect(rotatePendSlice).toContain('_aiCredOwnershipFromOp');

    const govStart = HTML.indexOf('function _veVoiceGovernanceBlock');
    const govEnd = HTML.indexOf('window.voiceOnlineQwenSaveConfig = function', govStart);
    const gov = HTML.slice(govStart, govEnd);
    expect(gov).toContain('ambiguousPending');
    expect(gov).toContain('candidateOperationIds');
    expect(gov).toContain('待匹配状态');
    const ambiguousGuards = gov.split('pend && pend.ambiguousPending').length - 1;
    expect(ambiguousGuards).toBeGreaterThanOrEqual(3);

    const settingsPendingStart = HTML.indexOf('function _aiCredRenderPending');
    const settingsPendingEnd = HTML.indexOf('window.aiCredNewOpId', settingsPendingStart) > -1
      ? HTML.indexOf('window.aiCredNewOpId', settingsPendingStart)
      : settingsPendingStart + 6000;
    const settingsPendingSlice = HTML.slice(settingsPendingStart, settingsPendingEnd);
    expect(settingsPendingSlice).toContain('op.matchState');
    expect(settingsPendingSlice).toContain('op.candidateOperationIds');
    expect(settingsPendingSlice).toContain('_aiCredOwnershipBindings');
    expect(settingsPendingSlice).toContain('ownBindings.length > 1');
    for (const bad of ['innerHTML', 'localStorage', 'sessionStorage', 'Bearer', 'Authorization', 'secretRef', 'secretValue']) {
      expect(settingsPendingSlice, bad).not.toContain(bad);
    }
  });

  it('R21: startup recovery skips ambiguous_pending createWithSecret candidates; explicit original opId selection completes only the chosen operation', async function () {
    env = createEnv();
    const a = insertPendingMigration(env, {
      opId: 'op_r21_create_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_1
    });
    const b = insertPendingMigration(env, {
      opId: 'op_r21_create_2', capabilityId: OPENAI_CAP, sourceKind: 'new-secret', secret: SECRET_2
    });
    const credA = a.credential.credentialId;
    const credB = b.credential.credentialId;
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');

    const fresh = createRefreshService(env);
    const init = await fresh.initialize();
    expect(init.ok).toBe(true);
    expect(init.consistency.ok).toBe(true);
    const byId = new Map(init.recovery.map(function (r) { return [r.operationId, r]; }));
    expect(byId.size).toBe(2);
    for (const opId of ['op_r21_create_1', 'op_r21_create_2']) {
      const r = byId.get(opId);
      expect(r).toBeTruthy();
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('ambiguous_pending');
      expect(r.waiting).toBe(false);
    }
    // Startup auto-recovery must not activate, bind or mutate secrets.
    expect(writeSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    for (const opId of ['op_r21_create_1', 'op_r21_create_2']) {
      const op = env.registry.getOperation(opId);
      expect(op.phase).toBe('secret_verified');
      expect(op.status).toBe('in_progress');
    }
    expect(env.registry.getCredential(credA).status).toBe('pending_migration');
    expect(env.registry.getCredential(credB).status).toBe('pending_migration');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP)).toBeNull();
    expect(env.backend._map.get('Rokit|ai-cred:' + credA + ':v1')).toBe(SECRET_1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credB + ':v1')).toBe(SECRET_2);

    const beforeList = fresh.listPendingOperations({});
    expect(beforeList.length).toBe(2);
    for (const s of beforeList) {
      expect(s.matchState).toBe('ambiguous_pending');
      expect(s.autoMatchable).toBe(false);
    }

    // Explicit user selection of op 1: only that original operation completes.
    const rec1 = await fresh.recoverOperation({
      operationId: 'op_r21_create_1', credentialId: credA, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(rec1.ok).toBe(true);
    expect(rec1.operationId).toBe('op_r21_create_1');
    expect(rec1.operationState).toBe('completed');
    expect(env.registry.getOperation('op_r21_create_1').phase).toBe('completed');
    expect(env.registry.getOperation('op_r21_create_2').phase).toBe('secret_verified');
    expect(env.registry.getCredential(credA).status).toBe('active');
    expect(env.registry.getCredential(credB).status).toBe('pending_migration');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(credA);
    expect(countRows(env, 'ai_credentials')).toBe(2);
    expect(countRows(env, 'ai_credential_operations')).toBe(2);

    const afterList = fresh.listPendingOperations({});
    expect(afterList.length).toBe(1);
    expect(afterList[0].operationId).toBe('op_r21_create_2');
    expect(afterList[0].matchState).toBe('unique');
    expect(afterList[0].autoMatchable).toBe(true);

    const rec2 = await fresh.recoverOperation({
      operationId: 'op_r21_create_2', credentialId: credB, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(rec2.ok).toBe(true);
    expect(rec2.operationId).toBe('op_r21_create_2');
    expect(rec2.operationState).toBe('completed');
    expect(env.registry.getCredential(credB).status).toBe('active');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(credB);
    expect(fresh.listPendingOperations({}).length).toBe(0);
  });

  it('R22: startup recovery skips ambiguous_pending adoptLegacy candidates without reading legacy slots or mutating state; explicit selection completes only the chosen op', async function () {
    const llmSlot = 'sk-test-r22-llm-untouched-0123456789abcdef';
    const legacy = new Map([
      ['voice-cred:openai-gpt:api-key', LEGACY_VOICE_SECRET],
      ['llm-api-key', llmSlot]
    ]);
    env = createEnv({ legacy: legacy });
    const readVoiceSpy = vi.spyOn(env.legacyReader, 'readVoiceKey');
    const readLlmSpy = vi.spyOn(env.legacyReader, 'readLlmApiKey');
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');
    const a = insertPendingMigration(env, {
      opId: 'op_r22_adopt_1', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', secret: SECRET_1
    });
    const b = insertPendingMigration(env, {
      opId: 'op_r22_adopt_2', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', secret: SECRET_2
    });
    const credA = a.credential.credentialId;
    const credB = b.credential.credentialId;

    const fresh = createRefreshService(env);
    const init = await fresh.initialize();
    expect(init.ok).toBe(true);
    const byId = new Map(init.recovery.map(function (r) { return [r.operationId, r]; }));
    for (const opId of ['op_r22_adopt_1', 'op_r22_adopt_2']) {
      const r = byId.get(opId);
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('ambiguous_pending');
    }
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(env.registry.getOperation('op_r22_adopt_1').phase).toBe('secret_verified');
    expect(env.registry.getOperation('op_r22_adopt_2').phase).toBe('secret_verified');
    expect(env.registry.getCredential(credA).status).toBe('pending_migration');
    expect(env.registry.getCredential(credB).status).toBe('pending_migration');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP)).toBeNull();
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.get('llm-api-key')).toBe(llmSlot);

    const rec1 = await fresh.recoverOperation({
      operationId: 'op_r22_adopt_1', credentialId: credA, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(rec1.ok).toBe(true);
    expect(rec1.operationState).toBe('completed');
    expect(env.registry.getOperation('op_r22_adopt_1').phase).toBe('completed');
    expect(env.registry.getOperation('op_r22_adopt_2').phase).toBe('secret_verified');
    expect(env.registry.getCredential(credA).status).toBe('active');
    expect(env.registry.getCredential(credB).status).toBe('pending_migration');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(credA);
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.get('llm-api-key')).toBe(llmSlot);
    expect(countRows(env, 'ai_credentials')).toBe(2);
    expect(countRows(env, 'ai_credential_operations')).toBe(2);
    const left = fresh.listPendingOperations({});
    expect(left.length).toBe(1);
    expect(left[0].operationId).toBe('op_r22_adopt_2');
    expect(left[0].matchState).toBe('unique');
  });

  it('R23: startup recovery skips ambiguous_pending rotate candidates even after leases expire; explicit selection completes only the chosen op', async function () {
    env = createEnv({ leaseTtlMs: 5000 });
    await env.service.initialize();
    const baseA = await createManaged(env, { capabilityId: OPENAI_CAP, secret: SECRET_1, opId: 'op_r23_base_A' });
    expect(baseA.ok).toBe(true);
    const credA = baseA.credentialId;
    const leaseA = env.leaseManager.acquireLease({ credentialId: credA, requestKind: 'recovery-test' });
    expect(leaseA.ok).toBe(true);
    const rotA = await env.service.secretInput({ action: 'rotate', credentialId: credA, newSecret: SECRET_2, opId: 'op_r23_rot_A' });
    expect(rotA.ok).toBe(true);
    expect(rotA.waiting).toBe(true);

    const baseB = await createManaged(env, { capabilityId: OPENAI_CAP, secret: SECRET_3, opId: 'op_r23_base_B' });
    expect(baseB.ok).toBe(true);
    const credB = baseB.credentialId;
    const leaseB = env.leaseManager.acquireLease({ credentialId: credB, requestKind: 'recovery-test' });
    expect(leaseB.ok).toBe(true);
    const rotB = await env.service.secretInput({ action: 'rotate', credentialId: credB, newSecret: SECRET_4, opId: 'op_r23_rot_B' });
    expect(rotB.ok).toBe(true);
    expect(rotB.waiting).toBe(true);

    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');
    const fresh1 = createRefreshService(env);
    const init1 = await fresh1.initialize();
    expect(init1.ok).toBe(true);
    const byId1 = new Map(init1.recovery.map(function (r) { return [r.operationId, r]; }));
    for (const opId of ['op_r23_rot_A', 'op_r23_rot_B']) {
      const r = byId1.get(opId);
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('ambiguous_pending');
    }
    expect(removeSpy).not.toHaveBeenCalled();
    expect(env.registry.getOperation('op_r23_rot_A').phase).toBe('version_switched');
    expect(env.registry.getOperation('op_r23_rot_B').phase).toBe('version_switched');
    expect(env.registry.getCredential(credA).activeSecretVersion).toBe(2);
    expect(env.registry.getCredential(credB).activeSecretVersion).toBe(2);

    // Advance past lease TTL so a missing gate would delete the old versions.
    env.clock.advance(6000);
    const fresh2 = createRefreshService(env);
    const init2 = await fresh2.initialize();
    expect(init2.ok).toBe(true);
    const byId2 = new Map(init2.recovery.map(function (r) { return [r.operationId, r]; }));
    for (const opId of ['op_r23_rot_A', 'op_r23_rot_B']) {
      const r = byId2.get(opId);
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('ambiguous_pending');
    }
    expect(removeSpy).not.toHaveBeenCalled();
    expect(env.backend._map.get('Rokit|ai-cred:' + credA + ':v1')).toBe(SECRET_1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credA + ':v2')).toBe(SECRET_2);
    expect(env.backend._map.get('Rokit|ai-cred:' + credB + ':v1')).toBe(SECRET_3);
    expect(env.backend._map.get('Rokit|ai-cred:' + credB + ':v2')).toBe(SECRET_4);
    expect(env.registry.getOperation('op_r23_rot_A').phase).toBe('version_switched');
    expect(env.registry.getOperation('op_r23_rot_B').phase).toBe('version_switched');
    expect(env.registry.getCredential(credA).activeSecretVersion).toBe(2);
    expect(env.registry.getCredential(credB).activeSecretVersion).toBe(2);

    // Explicit selection of op A cleans only cred A's old version.
    const recA = await fresh2.recoverOperation({
      operationId: 'op_r23_rot_A', credentialId: credA, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(recA.ok).toBe(true);
    expect(recA.operationState).toBe('completed');
    expect(env.backend._map.has('Rokit|ai-cred:' + credA + ':v1')).toBe(false);
    expect(env.backend._map.get('Rokit|ai-cred:' + credA + ':v2')).toBe(SECRET_2);
    expect(env.registry.getOperation('op_r23_rot_A').phase).toBe('completed');
    expect(env.registry.getOperation('op_r23_rot_B').phase).toBe('version_switched');
    expect(env.backend._map.get('Rokit|ai-cred:' + credB + ':v1')).toBe(SECRET_3);
    expect(env.backend._map.get('Rokit|ai-cred:' + credB + ':v2')).toBe(SECRET_4);

    const left = fresh2.listPendingOperations({});
    expect(left.length).toBe(1);
    expect(left[0].operationId).toBe('op_r23_rot_B');
    expect(left[0].matchState).toBe('unique');

    const recB = await fresh2.recoverOperation({
      operationId: 'op_r23_rot_B', credentialId: credB, capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(recB.ok).toBe(true);
    expect(recB.operationState).toBe('completed');
    expect(env.backend._map.has('Rokit|ai-cred:' + credB + ':v1')).toBe(false);
    expect(env.backend._map.get('Rokit|ai-cred:' + credB + ':v2')).toBe(SECRET_4);
    expect(countRows(env, 'ai_credential_operations', "kind = 'rotate'")).toBe(2);
  });

  it('R24: startup recovery refuses no-binding delete/revoke and same-context ambiguous delete/revoke while a unique bound delete still recovers after lease expiry', async function () {
    env = createEnv({ leaseTtlMs: 5000 });
    await env.service.initialize();

    // Unique, legitimately bound delete (deepseek context) that waits for a lease.
    const unique = await createManaged(env, { capabilityId: DEEPSEEK_CAP, secret: SECRET_1, opId: 'op_r24_unique_base' });
    expect(unique.ok).toBe(true);
    const uniqueCred = unique.credentialId;
    const uniqueLease = env.leaseManager.acquireLease({ credentialId: uniqueCred, requestKind: 'recovery-test' });
    expect(uniqueLease.ok).toBe(true);
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const uniqueDel = await loaded.api.aiCredentialDelete({ credentialId: uniqueCred, opId: 'op_r24_delete_unique', unbindAllConfirmed: true });
    expect(uniqueDel.ok).toBe(true);
    expect(uniqueDel.waiting).toBe(true);

    const cap = capOf(OPENAI_CAP);
    function insertOpCredential(opts) {
      const cred = env.registry.insertCredential({
        credentialId: opts.credentialId,
        issuer: cap.issuer,
        label: 'r24-fixture',
        status: opts.status,
        credentialVersion: 1,
        activeSecretVersion: 1,
        scope: { region: 'global', workspaceId: null, accountType: 'payg', productScope: [cap.apiProduct], apiProducts: [cap.apiProduct] },
        authScheme: cap.authScheme || cap.providerAuthScheme || null
      });
      env.backend._map.set('Rokit|ai-cred:' + cred.credentialId + ':v1', opts.secret);
      env.registry.insertOperation({
        operationId: opts.opId,
        kind: opts.kind,
        credentialId: cred.credentialId,
        targetCredentialVersion: null,
        phase: opts.phase,
        status: 'pending',
        operationSnapshot: { versions: [1], previousStatus: 'active', bindings: opts.bindings || [] },
        completedActions: ['operation_created', 'snapshot_saved'],
        pendingActions: opts.kind === 'delete' ? ['delete_secret:v1'] : ['revoke_metadata', 'wait_and_delete_secrets']
      });
      return cred;
    }
    const sameBindings = [{ consumerId: 'voice:openai-gpt', capabilityId: OPENAI_CAP, providerId: 'openai-gpt', issuer: 'openai' }];
    const fixtures = [
      { credentialId: 'cred_r24_nobind_del', opId: 'op_r24_nobind_delete', status: 'deleting', kind: 'delete', phase: 'waiting_for_leases', secret: 'sk-test-r24-nobind-del-0123456789abcdef', bindings: [] },
      { credentialId: 'cred_r24_nobind_rev', opId: 'op_r24_nobind_revoke', status: 'revoking', kind: 'revoke', phase: 'revoke_pending', secret: 'sk-test-r24-nobind-rev-0123456789abcdef', bindings: [] },
      { credentialId: 'cred_r24_amb_del_1', opId: 'op_r24_amb_delete_1', status: 'deleting', kind: 'delete', phase: 'waiting_for_leases', secret: 'sk-test-r24-amb-del-1-0123456789abcdef', bindings: sameBindings },
      { credentialId: 'cred_r24_amb_del_2', opId: 'op_r24_amb_delete_2', status: 'deleting', kind: 'delete', phase: 'waiting_for_leases', secret: 'sk-test-r24-amb-del-2-0123456789abcdef', bindings: sameBindings },
      { credentialId: 'cred_r24_amb_rev_1', opId: 'op_r24_amb_revoke_1', status: 'revoking', kind: 'revoke', phase: 'revoke_pending', secret: 'sk-test-r24-amb-rev-1-0123456789abcdef', bindings: sameBindings },
      { credentialId: 'cred_r24_amb_rev_2', opId: 'op_r24_amb_revoke_2', status: 'revoking', kind: 'revoke', phase: 'revoke_pending', secret: 'sk-test-r24-amb-rev-2-0123456789abcdef', bindings: sameBindings }
    ];
    for (const f of fixtures) insertOpCredential(f);

    const pre = createRefreshService(env).listPendingOperations({});
    const preById = new Map(pre.map(function (s) { return [s.operationId, s]; }));
    for (const opId of ['op_r24_nobind_delete', 'op_r24_nobind_revoke']) {
      expect(preById.get(opId).matchState).toBe('unmatchable');
      expect(preById.get(opId).ownershipState).toBe('insufficient');
      expect(preById.get(opId).autoMatchable).toBe(false);
    }
    for (const opId of ['op_r24_amb_delete_1', 'op_r24_amb_delete_2', 'op_r24_amb_revoke_1', 'op_r24_amb_revoke_2']) {
      expect(preById.get(opId).matchState).toBe('ambiguous_pending');
      expect(preById.get(opId).autoMatchable).toBe(false);
    }
    expect(preById.get('op_r24_delete_unique').matchState).toBe('unique');
    expect(preById.get('op_r24_delete_unique').autoMatchable).toBe(true);

    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');
    const fresh1 = createRefreshService(env);
    const init1 = await fresh1.initialize();
    expect(init1.ok).toBe(true);
    const byId1 = new Map(init1.recovery.map(function (r) { return [r.operationId, r]; }));
    for (const opId of ['op_r24_nobind_delete', 'op_r24_nobind_revoke']) {
      const r = byId1.get(opId);
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('operation_ownership_unavailable');
      expect(r.waiting).toBe(false);
    }
    for (const opId of ['op_r24_amb_delete_1', 'op_r24_amb_delete_2', 'op_r24_amb_revoke_1', 'op_r24_amb_revoke_2']) {
      const r = byId1.get(opId);
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('ambiguous_pending');
    }
    const uniqueRes1 = byId1.get('op_r24_delete_unique');
    expect(uniqueRes1.ok).toBe(true);
    expect(uniqueRes1.waiting).toBe(true);
    expect(uniqueRes1.skipped).toBeUndefined();
    expect(removeSpy).not.toHaveBeenCalled();

    // Advance past lease TTL: the unique bound delete completes; protected ones stay frozen.
    env.clock.advance(6000);
    const fresh2 = createRefreshService(env);
    const init2 = await fresh2.initialize();
    expect(init2.ok).toBe(true);
    expect(env.registry.getOperation('op_r24_delete_unique').phase).toBe('completed');
    expect(env.registry.getCredential(uniqueCred).status).toBe('deleted');
    expect(env.backend._map.has('Rokit|ai-cred:' + uniqueCred + ':v1')).toBe(false);
    const removedCreds = removeSpy.mock.calls.map(function (c) { return c[0]; });
    expect(removedCreds).toContain(uniqueCred);
    for (const f of fixtures) {
      expect(removedCreds).not.toContain(f.credentialId);
      expect(env.registry.getCredential(f.credentialId).status).toBe(f.status);
      const op = env.registry.getOperation(f.opId);
      expect(op.phase).toBe(f.phase);
      expect(op.status).toBe('pending');
      expect(env.backend._map.get('Rokit|ai-cred:' + f.credentialId + ':v1')).toBe(f.secret);
    }
    expect(countRows(env, 'ai_credentials', "status = 'deleting'")).toBe(3);
    expect(countRows(env, 'ai_credentials', "status = 'revoking'")).toBe(3);
    // 1 create base op + 1 unique delete + 2 no-binding + 4 ambiguous = 8 persisted operations.
    expect(countRows(env, 'ai_credential_operations')).toBe(8);
  });

  it('R25: real adoptLegacy creation path persists migrationConfirmed:true and a fresh Service initialize completes only that confirmed op; unconfirmed adoptLegacy stays fail-closed', async function () {
    const llmSlot = 'sk-test-r25-llm-untouched-0123456789abcdef';
    const legacy = new Map([
      ['voice-cred:openai-gpt:api-key', LEGACY_VOICE_SECRET],
      ['llm-api-key', llmSlot]
    ]);
    env = createEnv({ legacy: legacy });
    await env.service.initialize();
    const readVoiceSpy = vi.spyOn(env.legacyReader, 'readVoiceKey');
    const readLlmSpy = vi.spyOn(env.legacyReader, 'readLlmApiKey');
    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');
    const origWrite = env.secretStore.writeSecret.bind(env.secretStore);
    const ac = new AbortController();
    let writeCalls = 0;
    vi.spyOn(env.secretStore, 'writeSecret').mockImplementation(async function (credentialId, version, value) {
      writeCalls += 1;
      const res = await origWrite(credentialId, version, value);
      ac.abort();
      return res;
    });

    const adopted = await env.service.adoptLegacy({
      sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt',
      targetCapabilityId: OPENAI_CAP,
      productScopeConfirm: [capOf(OPENAI_CAP).apiProduct],
      scope: { region: 'global', accountType: 'payg' },
      signal: ac.signal
    });
    expect(adopted.ok).toBe(false);
    expect(adopted.reasonCode).toBe('legacy_lock_aborted');
    expect(writeCalls).toBe(1);
    expect(readLlmSpy).not.toHaveBeenCalled();

    // Persisted state after the aborted real adoption: one pending credential/op with durable confirmation.
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    const ops = env.registry.listRecoverableOperations();
    expect(ops.length).toBe(1);
    const op = ops[0];
    expect(op.kind).toBe('migration');
    expect(op.phase).toBe('secret_written');
    expect(op.operationSnapshot.migrationConfirmed).toBe(true);
    expect(op.operationSnapshot.confirmedProducts.length).toBeGreaterThan(0);
    const credId = op.credentialId;
    expect(env.registry.getCredential(credId).status).toBe('pending_migration');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP)).toBeNull();
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.get('llm-api-key')).toBe(llmSlot);
    expect(readVoiceSpy).toHaveBeenCalled();

    // New Service startup recovery completes the single confirmed operation without duplicating credentials or deleting legacy slots.
    const fresh = createRefreshService(env);
    const init = await fresh.initialize();
    expect(init.ok).toBe(true);
    expect(init.consistency.ok).toBe(true);
    expect(init.recovery.length).toBe(1);
    expect(init.recovery[0].operationId).toBe(op.operationId);
    expect(init.recovery[0].ok).toBe(true);
    expect(init.recovery[0].skipped).toBeUndefined();
    expect(writeCalls).toBe(1);
    expect(removeSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(env.registry.getOperation(op.operationId).phase).toBe('completed');
    expect(env.registry.getCredential(credId).status).toBe('active');
    expect(env.registry.getCredential(credId).activeSecretVersion).toBe(1);
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(credId);
    expect(countRows(env, 'ai_credentials')).toBe(1);
    expect(countRows(env, 'ai_credential_operations')).toBe(1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.get('llm-api-key')).toBe(llmSlot);

    // Unconfirmed adoptLegacy fixture must remain rejected on the next startup.
    const unconfirmed = insertPendingMigration(env, {
      opId: 'op_r25_unconfirmed_1', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', secret: SECRET_2, noConfirmation: true
    });
    const unconfirmedCred = unconfirmed.credential.credentialId;
    const fresh2 = createRefreshService(env);
    const init2 = await fresh2.initialize();
    expect(init2.ok).toBe(true);
    expect(init2.recovery.length).toBe(1);
    expect(init2.recovery[0].operationId).toBe('op_r25_unconfirmed_1');
    expect(init2.recovery[0].ok).toBe(false);
    expect(init2.recovery[0].skipped).toBe(true);
    expect(init2.recovery[0].reasonCode).toBe('confirmation_required');
    expect(writeCalls).toBe(1);
    expect(removeSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(env.registry.getOperation('op_r25_unconfirmed_1').phase).toBe('secret_verified');
    expect(env.registry.getCredential(unconfirmedCred).status).toBe('pending_migration');
    expect(env.backend._map.get('Rokit|ai-cred:' + unconfirmedCred + ':v1')).toBe(SECRET_2);
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(credId);
    expect(countRows(env, 'ai_credentials')).toBe(2);
    expect(countRows(env, 'ai_credential_operations')).toBe(2);
    expect(legacy.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE_SECRET);
    expect(legacy.get('llm-api-key')).toBe(llmSlot);
  });
});
