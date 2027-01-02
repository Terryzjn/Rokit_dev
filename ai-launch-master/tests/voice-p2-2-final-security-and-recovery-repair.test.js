'use strict';

// P2-2 final security and recovery repair (N-1..N-4) · offline integration
// coverage. Isolated temp SQLite + in-memory SecretStore/legacy reader only;
// never reads real OS credentials, production databases or provider networks.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnv } = require('./helpers/ai-credential-fixture');
const catalog = require('../electron/ai/capability-catalog');
const pm = require('../electron/ai/pending-match');
const { createAiCredentialService } = require('../electron/ai/service');

const ROOT = path.resolve(__dirname, '..');
const OPENAI_CAP = 'tts:openai-gpt.content';
const DEEPSEEK_CAP = 'tts:deepseek.content';
const LLM_OPENAI_CAP = 'llm:openai.chat';

const SECRET_A = 'sk-test-final-a-0123456789abcdef';
const SECRET_B = 'sk-test-final-b-0123456789abcdef';
const SECRET_C = 'sk-test-final-c-0123456789abcdef';
const LEGACY_VOICE = 'sk-test-final-legacy-voice-0123456789abcdef';
const LEGACY_LLM = 'sk-test-final-legacy-llm-0123456789abcdef';

function capOf(capabilityId) {
  const c = catalog.getCapability(capabilityId);
  if (!c) throw new Error('unknown capability ' + capabilityId);
  return c;
}

function acct(credentialId, version) {
  return 'Rokit|ai-cred:' + credentialId + ':v' + (version || 1);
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

function loadPreload(ipc) {
  const source = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  const exposed = {};
  const calls = [];
  const ipcRenderer = {
    invoke: function (ch, payload) {
      calls.push({ channel: ch, payload: payload });
      return ipc.invoke(ch, { sender: 'trusted' }, payload);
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

function createRefreshService(env) {
  return createAiCredentialService({
    store: env.store,
    now: env.clock.now,
    secretStore: env.secretStore,
    legacyReader: env.legacyReader,
    processInstanceId: 'proc_refresh_n_repair'
  });
}

function countRows(env, table, where, params) {
  const sql = 'SELECT COUNT(*) AS c FROM ' + table + (where ? ' WHERE ' + where : '');
  return Number(env.registry.get(sql, params || []).c);
}

function insertMigration(env, opts) {
  const cap = capOf(opts.capabilityId);
  const scope = {
    region: (cap.requirements.regions && cap.requirements.regions[0]) || 'global',
    workspaceId: null,
    accountType: 'payg',
    productScope: [cap.apiProduct],
    apiProducts: [cap.apiProduct]
  };
  const issuer = opts.issuer || cap.issuer;
  const credentialId = opts.credentialId || env.registry.newId('cred_');
  const credential = env.registry.insertCredential({
    credentialId: credentialId,
    issuer: issuer,
    label: 'n-repair',
    status: 'pending_migration',
    credentialVersion: 1,
    activeSecretVersion: null,
    scope: scope,
    authScheme: cap.authScheme || cap.providerAuthScheme || null
  });
  const secret = opts.secret || SECRET_A;
  env.backend._map.set(acct(credentialId, 1), secret);
  const snapshot = {
    sourceKind: opts.sourceKind,
    sourceProviderId: opts.sourceProviderId !== undefined
      ? opts.sourceProviderId
      : (opts.sourceKind === 'voice-legacy' ? cap.providerId : null),
    sourceAccount: opts.sourceAccount || null,
    targetCapabilityId: cap.capabilityId,
    consumerId: opts.consumerId !== undefined ? opts.consumerId : cap.consumerId,
    issuer: issuer,
    label: 'n-repair',
    scope: scope,
    authScheme: cap.authScheme || null,
    confirmedProducts: [cap.apiProduct],
    credentialId: credentialId,
    originalBindings: []
  };
  if (opts.patchSnapshot) {
    opts.patchSnapshot(snapshot);
  } else {
    if (opts.noConfirmation) {
      delete snapshot.confirmedProducts;
      delete snapshot.migrationConfirmed;
    }
    if (opts.migrationConfirmed === true) snapshot.migrationConfirmed = true;
    if (opts.migrationConfirmed === false) snapshot.migrationConfirmed = false;
    if (Object.prototype.hasOwnProperty.call(opts, 'confirmedProducts')) {
      snapshot.confirmedProducts = opts.confirmedProducts;
    }
  }
  const op = env.registry.insertOperation({
    operationId: opts.opId,
    kind: 'migration',
    credentialId: credentialId,
    targetCredentialVersion: 1,
    phase: opts.phase || 'secret_verified',
    status: opts.status || 'in_progress',
    operationSnapshot: snapshot,
    completedActions: ['operation_created', 'credential_pending_migration', 'snapshot_saved', 'target_secret_written:v1', 'target_secret_verified:v1'],
    pendingActions: ['activate_and_bind']
  });
  return { credential: credential, operation: op, scope: scope, capability: cap, secret: secret };
}

function defaultBinding(capabilityId) {
  const cap = capOf(capabilityId);
  return { consumerId: cap.consumerId, capabilityId: cap.capabilityId, providerId: cap.providerId, issuer: cap.issuer };
}

function insertOpCredential(env, opts) {
  const cap = capOf(opts.capabilityId || OPENAI_CAP);
  const credentialId = opts.credentialId;
  const scope = {
    region: (cap.requirements.regions && cap.requirements.regions[0]) || 'global',
    workspaceId: null,
    accountType: 'payg',
    productScope: [cap.apiProduct],
    apiProducts: [cap.apiProduct]
  };
  const credential = env.registry.insertCredential({
    credentialId: credentialId,
    issuer: cap.issuer,
    label: 'n-repair-op',
    status: opts.credentialStatus,
    credentialVersion: opts.credentialVersion || 1,
    activeSecretVersion: opts.activeSecretVersion === undefined ? 1 : opts.activeSecretVersion,
    scope: scope,
    authScheme: cap.authScheme || cap.providerAuthScheme || null
  });
  const secret = opts.secret || SECRET_A;
  const secVer = opts.activeSecretVersion === undefined ? 1 : (opts.activeSecretVersion || 1);
  env.backend._map.set(acct(credentialId, 1), secret);
  if (secVer !== 1) env.backend._map.set(acct(credentialId, secVer), secret);
  if (opts.lock) {
    env.registry.run(
      'UPDATE ai_credentials SET operation_lock = ?, operation_op_id = ? WHERE credential_id = ?',
      [opts.kind, opts.opId, credentialId]
    );
  }
  const bindings = opts.bindings !== undefined
    ? opts.bindings
    : [defaultBinding(opts.capabilityId || OPENAI_CAP)];
  const snapshot = Object.assign({ versions: [1], previousStatus: 'active', bindings: bindings }, opts.snapshotExtra || {});
  env.registry.insertOperation({
    operationId: opts.opId,
    kind: opts.kind,
    credentialId: credentialId,
    targetCredentialVersion: opts.targetCredentialVersion === undefined ? null : opts.targetCredentialVersion,
    phase: opts.phase,
    status: opts.status || 'pending',
    operationSnapshot: snapshot,
    completedActions: opts.completedActions || ['operation_created', 'snapshot_saved'],
    pendingActions: opts.pendingActions || (opts.kind === 'delete' ? ['delete_secret:v1'] : ['revoke_metadata', 'wait_and_delete_secrets'])
  });
  return { credential: env.registry.getCredential(credentialId), secret: secret };
}

async function createManaged(env, capabilityId, secret, opId) {
  const cap = capOf(capabilityId);
  const input = {
    action: 'create',
    capabilityId: capabilityId,
    issuer: cap.issuer,
    apiProduct: cap.apiProduct,
    authScheme: cap.authScheme || cap.providerAuthScheme,
    providerId: cap.providerId,
    consumerId: cap.consumerId,
    newSecret: secret,
    productScopeConfirm: [cap.apiProduct],
    scope: { region: (cap.requirements.regions && cap.requirements.regions[0]) || 'global', accountType: 'payg' },
    label: 'n-repair'
  };
  if (opId) input.opId = opId;
  return env.service.secretInput(input);
}

describe('P2-2 final security and recovery repair (N-1..N-4)', function () {
  let env = null;

  afterEach(function () {
    vi.restoreAllMocks();
    if (env) { env.cleanup(); env = null; }
  });

  // ---------------- N-1: sourceKind whitelist and confirmation fail-closed ----------------

  it('N1-01: missing/empty/unknown/malformed sourceKind fails closed in summary, startup and recovery without any state or secret mutation', async function () {
    env = createEnv();
    await env.service.initialize();
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');
    const readVoiceSpy = vi.spyOn(env.legacyReader, 'readVoiceKey');
    const readLlmSpy = vi.spyOn(env.legacyReader, 'readLlmApiKey');

    const variants = [
      { opId: 'op_n1_missing', patchSnapshot: function (s) { delete s.sourceKind; } },
      { opId: 'op_n1_null', sourceKind: null },
      { opId: 'op_n1_empty', sourceKind: '' },
      { opId: 'op_n1_unknown', sourceKind: 'legacy' },
      { opId: 'op_n1_case', sourceKind: 'LLM-API-KEY' },
      { opId: 'op_n1_pad_left', sourceKind: ' llm-api-key' },
      { opId: 'op_n1_pad_right', sourceKind: 'new-secret ' },
      { opId: 'op_n1_number', sourceKind: 123 },
      { opId: 'op_n1_array', sourceKind: ['new-secret'] },
      { opId: 'op_n1_object', sourceKind: { value: 'new-secret' } }
    ];
    const seeded = [];
    for (let i = 0; i < variants.length; i++) {
      const v = variants[i];
      seeded.push(insertMigration(env, Object.assign({
        capabilityId: OPENAI_CAP,
        credentialId: 'cred_n1_bad_' + i,
        secret: 'sk-test-n1-bad-' + i + '-0123456789abcdef'
      }, v)));
    }

    const summaries = createRefreshService(env).listPendingOperations({});
    expect(summaries.length).toBe(variants.length);
    for (const s of seeded) {
      const sum = summaries.find(function (x) { return x.operationId === s.operation.operationId; });
      expect(sum, s.operation.operationId).toBeTruthy();
      expect(sum.sourceKindValid, s.operation.operationId).toBe(false);
      expect(sum.operationType, s.operation.operationId).toBeNull();
      expect(sum.confirmationPersisted, s.operation.operationId).toBe(false);
      expect(sum.state, s.operation.operationId).toBe('not_recoverable');
      expect(sum.recoverable, s.operation.operationId).toBe(false);
      expect(sum.matchState, s.operation.operationId).toBe('unmatchable');
      expect(sum.autoMatchable, s.operation.operationId).toBe(false);
      expect(sum.reasonCode, s.operation.operationId).toBe('invalid_source_kind');
    }

    const fresh = createRefreshService(env);
    const init = await fresh.initialize();
    expect(init.ok).toBe(true);
    expect(init.recovery.length).toBe(variants.length);
    for (const r of init.recovery) {
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('invalid_source_kind');
      expect(r.waiting).toBe(false);
    }
    expect(writeSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();

    for (const s of seeded) {
      const opId = s.operation.operationId;
      expect(env.registry.getOperation(opId).phase).toBe('secret_verified');
      expect(env.registry.getCredential(s.credential.credentialId).status).toBe('pending_migration');
      expect(env.backend._map.get(acct(s.credential.credentialId, 1))).toBe(s.secret);
      expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP)).toBeNull();
      const own = {
        operationId: opId, credentialId: s.credential.credentialId,
        capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
      };
      const viaService = await fresh.recoverOperation(own);
      expect(viaService.ok, opId).toBe(false);
      expect(viaService.reasonCode, opId).toBe('invalid_source_kind');
      const direct = await env.coordinator.recoverOperation(opId);
      expect(direct.ok, opId).toBe(false);
      expect(direct.reasonCode, opId).toBe('invalid_source_kind');
      expect(env.registry.getOperation(opId).phase).toBe('secret_verified');
      expect(env.registry.getCredential(s.credential.credentialId).status).toBe('pending_migration');
    }
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP)).toBeNull();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
  });

  it('N1-02: confirmed voice-legacy and llm-api-key adoptLegacy legitimately recover; createWithSecret/rotate continue to work', async function () {
    env = createEnv({ legacy: new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE], ['llm-api-key', LEGACY_LLM]]) });
    await env.service.initialize();
    const voice = insertMigration(env, {
      opId: 'op_n1_confirm_voice', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', credentialId: 'cred_n1_confirm_voice',
      secret: LEGACY_VOICE, migrationConfirmed: true
    });
    const llm = insertMigration(env, {
      opId: 'op_n1_confirm_llm', capabilityId: LLM_OPENAI_CAP, sourceKind: 'llm-api-key',
      credentialId: 'cred_n1_confirm_llm', secret: LEGACY_LLM, migrationConfirmed: true
    });
    const created = insertMigration(env, {
      opId: 'op_n1_confirm_create', capabilityId: DEEPSEEK_CAP, sourceKind: 'new-secret',
      credentialId: 'cred_n1_confirm_create', secret: SECRET_A
    });

    const summaries = createRefreshService(env).listPendingOperations({});
    const byId = new Map(summaries.map(function (s) { return [s.operationId, s]; }));
    expect(byId.get(voice.operation.operationId).confirmationPersisted).toBe(true);
    expect(byId.get(voice.operation.operationId).operationType).toBe('adoptLegacy');
    expect(byId.get(voice.operation.operationId).matchState).toBe('unique');
    expect(byId.get(llm.operation.operationId).confirmationPersisted).toBe(true);
    expect(byId.get(llm.operation.operationId).matchState).toBe('unique');
    expect(byId.get(created.operation.operationId).confirmationPersisted).toBe(true);
    expect(byId.get(created.operation.operationId).operationType).toBe('createWithSecret');
    expect(byId.get(created.operation.operationId).matchState).toBe('unique');

    const fresh = createRefreshService(env);
    const init = await fresh.initialize();
    expect(init.ok).toBe(true);
    expect(init.recovery.every(function (r) { return r.ok === true; })).toBe(true);
    expect(env.registry.getCredential('cred_n1_confirm_voice').status).toBe('active');
    expect(env.registry.getCredential('cred_n1_confirm_llm').status).toBe('active');
    expect(env.registry.getCredential('cred_n1_confirm_create').status).toBe('active');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe('cred_n1_confirm_voice');
    expect(env.registry.getBinding('llm:openai', LLM_OPENAI_CAP).credentialRef.credentialId).toBe('cred_n1_confirm_llm');
    expect(env.registry.getBinding('voice:deepseek', DEEPSEEK_CAP).credentialRef.credentialId).toBe('cred_n1_confirm_create');
    expect(env.legacyReader.map.get('voice-cred:openai-gpt:api-key')).toBe(LEGACY_VOICE);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(LEGACY_LLM);

  });

  it('N1-03: unconfirmed/malformed confirmation evidence is fail-closed for all legacy confirmation markers', async function () {
    env = createEnv();
    await env.service.initialize();
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');
    const readVoiceSpy = vi.spyOn(env.legacyReader, 'readVoiceKey');
    const readLlmSpy = vi.spyOn(env.legacyReader, 'readLlmApiKey');

    const cap = capOf(OPENAI_CAP);
    const cases = [
      { opId: 'op_n1_unconf_missing', patchSnapshot: function (s) { delete s.confirmedProducts; delete s.migrationConfirmed; } },
      { opId: 'op_n1_unconf_false', migrationConfirmed: false },
      { opId: 'op_n1_unconf_string_true', patchSnapshot: function (s) { s.migrationConfirmed = 'true'; } },
      { opId: 'op_n1_unconf_true_no_products', patchSnapshot: function (s) { s.migrationConfirmed = true; delete s.confirmedProducts; } },
      { opId: 'op_n1_unconf_true_empty', migrationConfirmed: true, confirmedProducts: [] },
      { opId: 'op_n1_unconf_true_wrong_product', migrationConfirmed: true, confirmedProducts: ['some-other-product'] },
      { opId: 'op_n1_unconf_nonarray', migrationConfirmed: true, confirmedProducts: 'openai-realtime-content-tts' },
      { opId: 'op_n1_unconf_bad_entry', migrationConfirmed: true, confirmedProducts: [cap.apiProduct, 7] },
      { opId: 'op_n1_unconf_empty_entry', migrationConfirmed: true, confirmedProducts: [cap.apiProduct, ''] },
      { opId: 'op_n1_unconf_old_empty', patchSnapshot: function (s) { delete s.migrationConfirmed; s.confirmedProducts = []; } },
      { opId: 'op_n1_unconf_old_wrong', patchSnapshot: function (s) { delete s.migrationConfirmed; s.confirmedProducts = ['nope']; } }
    ];
    const seeded = [];
    for (let i = 0; i < cases.length; i++) {
      seeded.push(insertMigration(env, Object.assign({
        capabilityId: OPENAI_CAP,
        sourceKind: 'voice-legacy',
        sourceProviderId: 'openai-gpt',
        credentialId: 'cred_n1_unconf_' + i,
        secret: 'sk-test-n1-unconf-' + i + '-0123456789abcdef'
      }, cases[i])));
    }

    const summaries = createRefreshService(env).listPendingOperations({});
    for (const s of seeded) {
      const sum = summaries.find(function (x) { return x.operationId === s.operation.operationId; });
      expect(sum.sourceKindValid, s.operation.operationId).toBe(true);
      expect(sum.operationType, s.operation.operationId).toBe('adoptLegacy');
      expect(sum.confirmationPersisted, s.operation.operationId).toBe(false);
      expect(sum.ownershipState, s.operation.operationId).toBe('authoritative_single');
      expect(sum.state, s.operation.operationId).toBe('needs_confirmation');
      expect(sum.matchState, s.operation.operationId).toBe('unmatchable');
      expect(sum.autoMatchable, s.operation.operationId).toBe(false);
    }

    const fresh = createRefreshService(env);
    const init = await fresh.initialize();
    expect(init.ok).toBe(true);
    for (const r of init.recovery) {
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('confirmation_required');
    }
    expect(writeSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    for (const s of seeded) {
      const opId = s.operation.operationId;
      expect(env.registry.getOperation(opId).phase).toBe('secret_verified');
      expect(env.registry.getCredential(s.credential.credentialId).status).toBe('pending_migration');
      expect(env.backend._map.get(acct(s.credential.credentialId, 1))).toBe(s.secret);
      const viaService = await fresh.recoverOperation({
        operationId: opId, credentialId: s.credential.credentialId,
        capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
      });
      expect(viaService.ok, opId).toBe(false);
      expect(viaService.reasonCode, opId).toBe('confirmation_required');
      const direct = await env.coordinator.recoverOperation(opId);
      expect(direct.ok, opId).toBe(false);
      expect(direct.reasonCode, opId).toBe('confirmation_required');
    }
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP)).toBeNull();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
  });

  it('N1-04: unknown sourceKind cannot activate a credential, write a binding, or modify an existing valid credential/secret', async function () {
    env = createEnv();
    await env.service.initialize();
    const existing = await createManaged(env, OPENAI_CAP, SECRET_A, 'op_n1_existing_base');
    expect(existing.ok).toBe(true);
    const existingCredId = existing.credentialId;
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(existingCredId);

    const bad = insertMigration(env, {
      opId: 'op_n1_unknown_attack', capabilityId: OPENAI_CAP,
      credentialId: 'cred_n1_unknown_attack', sourceKind: 'totally-unknown',
      secret: SECRET_B
    });
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');

    const fresh = createRefreshService(env);
    const init = await fresh.initialize();
    expect(init.ok).toBe(true);
    expect(init.recovery.length).toBe(1);
    expect(init.recovery[0].skipped).toBe(true);
    expect(init.recovery[0].reasonCode).toBe('invalid_source_kind');

    const rejected = await fresh.recoverOperation({
      operationId: bad.operation.operationId,
      credentialId: bad.credential.credentialId,
      capabilityId: OPENAI_CAP,
      consumerId: 'voice:openai-gpt'
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.reasonCode).toBe('invalid_source_kind');
    const direct = await env.coordinator.recoverOperation(bad.operation.operationId);
    expect(direct.ok).toBe(false);
    expect(direct.reasonCode).toBe('invalid_source_kind');

    const existingAfter = env.registry.getCredential(existingCredId);
    expect(existingAfter.status).toBe('active');
    expect(existingAfter.credentialVersion).toBe(1);
    expect(existingAfter.activeSecretVersion).toBe(1);
    expect(env.backend._map.get(acct(existingCredId, 1))).toBe(SECRET_A);
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe(existingCredId);
    expect(env.registry.getCredential(bad.credential.credentialId).status).toBe('pending_migration');
    expect(env.registry.getOperation(bad.operation.operationId).phase).toBe('secret_verified');
    expect(env.backend._map.get(acct(bad.credential.credentialId, 1))).toBe(SECRET_B);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(JSON.stringify(rejected)).not.toContain(SECRET_A);
    expect(JSON.stringify(rejected)).not.toContain(SECRET_B);
  });

  it('N1-05: legitimate createWithSecret and rotate/delete/revoke completion paths are not broken', async function () {
    env = createEnv({ leaseTtlMs: 5000 });
    await env.service.initialize();
    const created = await createManaged(env, OPENAI_CAP, SECRET_A, 'op_n1_valid_create');
    expect(created.ok).toBe(true);
    const credId = created.credentialId;
    const lease = env.leaseManager.acquireLease({ credentialId: credId, requestKind: 'n1-test' });
    expect(lease.ok).toBe(true);
    const rot = await env.service.rotate({ credentialId: credId, newSecret: SECRET_B, opId: 'op_n1_valid_rotate' });
    expect(rot.ok).toBe(true);
    expect(rot.waiting).toBe(true);
    expect(env.service.listPendingOperations({}).find(function (s) { return s.operationId === 'op_n1_valid_rotate'; }).matchState).toBe('unique');
    env.leaseManager.releaseLease({ leaseId: lease.leaseId });
    const rec = await env.coordinator.recoverOperation('op_n1_valid_rotate', { explicitSelection: true, source: 'manual' });
    expect(rec.ok).toBe(true);
    expect(env.registry.getOperation('op_n1_valid_rotate').phase).toBe('completed');
    expect(env.backend._map.get(acct(credId, 2))).toBe(SECRET_B);
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
  });

  // ---------------- N-2: real resource conflict and ambiguity ----------------

  it('N2-01: createWithSecret and confirmed adoptLegacy sharing the same target are ambiguous_pending and startup mutates nothing; explicit selection completes only the chosen op', async function () {
    env = createEnv({ legacy: new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE]]) });
    const createOp = insertMigration(env, {
      opId: 'op_n2_create_1', capabilityId: OPENAI_CAP, sourceKind: 'new-secret',
      credentialId: 'cred_n2_create_1', secret: SECRET_A, migrationConfirmed: true
    });
    const adoptOp = insertMigration(env, {
      opId: 'op_n2_adopt_1', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', credentialId: 'cred_n2_adopt_1',
      secret: LEGACY_VOICE, migrationConfirmed: true
    });
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');
    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');
    const readVoiceSpy = vi.spyOn(env.legacyReader, 'readVoiceKey');
    const readLlmSpy = vi.spyOn(env.legacyReader, 'readLlmApiKey');

    const summaries = createRefreshService(env).listPendingOperations({});
    const byId = new Map(summaries.map(function (s) { return [s.operationId, s]; }));
    for (const id of [createOp.operation.operationId, adoptOp.operation.operationId]) {
      const s = byId.get(id);
      expect(s.matchState).toBe('ambiguous_pending');
      expect(s.autoMatchable).toBe(false);
      expect(s.ambiguous).toBe(true);
      expect(s.candidateCount).toBe(2);
      expect(s.candidateOperationIds).toEqual(['op_n2_adopt_1', 'op_n2_create_1']);
      expect(s.reasonCode).toBe('ambiguous_pending');
    }

    const fresh = createRefreshService(env);
    const init = await fresh.initialize();
    expect(init.ok).toBe(true);
    for (const r of init.recovery) {
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('ambiguous_pending');
    }
    expect(writeSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(readVoiceSpy).not.toHaveBeenCalled();
    expect(readLlmSpy).not.toHaveBeenCalled();
    expect(env.registry.getCredential('cred_n2_create_1').status).toBe('pending_migration');
    expect(env.registry.getCredential('cred_n2_adopt_1').status).toBe('pending_migration');
    expect(env.registry.getOperation('op_n2_create_1').phase).toBe('secret_verified');
    expect(env.registry.getOperation('op_n2_adopt_1').phase).toBe('secret_verified');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP)).toBeNull();

    const chosen = await fresh.recoverOperation({
      operationId: 'op_n2_create_1', credentialId: 'cred_n2_create_1',
      capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(chosen.ok).toBe(true);
    expect(chosen.operationState).toBe('completed');
    expect(env.registry.getCredential('cred_n2_create_1').status).toBe('active');
    expect(env.registry.getCredential('cred_n2_adopt_1').status).toBe('pending_migration');
    expect(env.registry.getOperation('op_n2_adopt_1').phase).toBe('secret_verified');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe('cred_n2_create_1');
    const remaining = fresh.listPendingOperations({});
    expect(remaining.length).toBe(1);
    expect(remaining[0].operationId).toBe('op_n2_adopt_1');
    expect(remaining[0].matchState).toBe('unique');
    expect(remaining[0].autoMatchable).toBe(true);
  });

  it('N2-02: different sourceKind/operationType never excludes a real resource conflict; unrelated targets stay unique and recover', async function () {
    env = createEnv();
    const a = insertMigration(env, {
      opId: 'op_n2_llm_legacy', capabilityId: OPENAI_CAP, sourceKind: 'llm-api-key',
      credentialId: 'cred_n2_llm_legacy', secret: SECRET_A, migrationConfirmed: true
    });
    const b = insertMigration(env, {
      opId: 'op_n2_voice_legacy', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', credentialId: 'cred_n2_voice_legacy',
      secret: SECRET_B, migrationConfirmed: true
    });
    const summaries = createRefreshService(env).listPendingOperations({});
    for (const s of summaries) {
      expect(s.matchState).toBe('ambiguous_pending');
      expect(s.autoMatchable).toBe(false);
      expect(s.candidateOperationIds).toEqual(['op_n2_llm_legacy', 'op_n2_voice_legacy']);
    }
    const init = await createRefreshService(env).initialize();
    expect(init.ok).toBe(true);
    expect(init.recovery.every(function (r) { return r.skipped === true && r.reasonCode === 'ambiguous_pending'; })).toBe(true);
    expect(env.registry.getOperation(a.operation.operationId).phase).toBe('secret_verified');
    expect(env.registry.getOperation(b.operation.operationId).phase).toBe('secret_verified');

    // Control: identical operation types on distinct targets do not block each other.
    env.cleanup();
    env = createEnv();
    insertMigration(env, {
      opId: 'op_n2_unique_voice', capabilityId: OPENAI_CAP, sourceKind: 'new-secret',
      credentialId: 'cred_n2_unique_voice', secret: SECRET_A
    });
    insertMigration(env, {
      opId: 'op_n2_unique_deepseek', capabilityId: DEEPSEEK_CAP, sourceKind: 'new-secret',
      credentialId: 'cred_n2_unique_deepseek', secret: SECRET_B
    });
    const fresh = createRefreshService(env);
    const list = fresh.listPendingOperations({});
    expect(list.length).toBe(2);
    for (const s of list) {
      expect(s.matchState).toBe('unique');
      expect(s.autoMatchable).toBe(true);
    }
    const init2 = await fresh.initialize();
    expect(init2.ok).toBe(true);
    expect(init2.recovery.every(function (r) { return r.ok === true; })).toBe(true);
    expect(env.registry.getCredential('cred_n2_unique_voice').status).toBe('active');
    expect(env.registry.getCredential('cred_n2_unique_deepseek').status).toBe('active');
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP).credentialRef.credentialId).toBe('cred_n2_unique_voice');
    expect(env.registry.getBinding('voice:deepseek', DEEPSEEK_CAP).credentialRef.credentialId).toBe('cred_n2_unique_deepseek');
  });

  it('N2-03: rotate+delete and revoke+createWithSecret sharing target resources become ambiguous_pending without progress or data changes', async function () {
    env = createEnv();
    const sameBindings = [defaultBinding(OPENAI_CAP)];
    const rot = insertOpCredential(env, {
      credentialId: 'cred_n2_rot', opId: 'op_n2_rotate', kind: 'rotate', capabilityId: OPENAI_CAP,
      credentialStatus: 'active', credentialVersion: 2, activeSecretVersion: 2,
      phase: 'version_switched', bindings: sameBindings, secret: SECRET_A,
      snapshotExtra: { fromVersion: 1, targetVersion: 2 }
    });
    const del = insertOpCredential(env, {
      credentialId: 'cred_n2_del', opId: 'op_n2_delete', kind: 'delete', capabilityId: OPENAI_CAP,
      credentialStatus: 'deleting', phase: 'waiting_for_leases', bindings: sameBindings, secret: SECRET_B
    });
    const rev = insertOpCredential(env, {
      credentialId: 'cred_n2_rev', opId: 'op_n2_revoke', kind: 'revoke', capabilityId: OPENAI_CAP,
      credentialStatus: 'revoked', phase: 'revoked', bindings: sameBindings, secret: SECRET_A
    });
    const cre = insertMigration(env, {
      opId: 'op_n2_create_conflict', capabilityId: OPENAI_CAP, sourceKind: 'new-secret',
      credentialId: 'cred_n2_create_conflict', secret: SECRET_C
    });
    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');

    const summaries = createRefreshService(env).listPendingOperations({});
    expect(summaries.length).toBe(4);
    for (const s of summaries) {
      expect(s.matchState, s.operationId).toBe('ambiguous_pending');
      expect(s.autoMatchable, s.operationId).toBe(false);
      expect(s.candidateOperationIds.length).toBeGreaterThanOrEqual(2);
      expect(s.candidateOperationIds.indexOf('op_n2_rotate')).toBeGreaterThanOrEqual(0);
      expect(s.candidateOperationIds.indexOf('op_n2_delete')).toBeGreaterThanOrEqual(0);
      expect(s.candidateOperationIds.indexOf('op_n2_revoke')).toBeGreaterThanOrEqual(0);
      expect(s.candidateOperationIds.indexOf('op_n2_create_conflict')).toBeGreaterThanOrEqual(0);
    }

    const init = await createRefreshService(env).initialize();
    expect(init.ok).toBe(true);
    expect(init.recovery.length).toBe(4);
    for (const r of init.recovery) {
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
      expect(r.reasonCode).toBe('ambiguous_pending');
    }
    expect(removeSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(env.registry.getOperation('op_n2_rotate').phase).toBe('version_switched');
    expect(env.registry.getOperation('op_n2_delete').phase).toBe('waiting_for_leases');
    expect(env.registry.getOperation('op_n2_revoke').phase).toBe('revoked');
    expect(env.registry.getOperation('op_n2_create_conflict').phase).toBe('secret_verified');
    expect(env.registry.getCredential(rot.credential.credentialId).status).toBe('active');
    expect(env.registry.getCredential(del.credential.credentialId).status).toBe('deleting');
    expect(env.registry.getCredential(rev.credential.credentialId).status).toBe('revoked');
    expect(env.registry.getCredential(cre.credential.credentialId).status).toBe('pending_migration');
    expect(env.backend._map.get(acct('cred_n2_del', 1))).toBe(SECRET_B);
    expect(env.backend._map.get(acct('cred_n2_rev', 1))).toBe(SECRET_A);
    expect(env.registry.getBinding('voice:openai-gpt', OPENAI_CAP)).toBeNull();
  });

  // ---------------- N-3: internal revoke/delete recovery gate ----------------

  it('N3-01: internal revoke and delete recovery reject ambiguity, cross-credential opId, missing ownership, unconfirmed/unknown migration and leave all state untouched', async function () {
    env = createEnv();
    await env.service.initialize();
    const sameBindings = [defaultBinding(OPENAI_CAP)];
    const removeSpy = vi.spyOn(env.secretStore, 'removeSecret');
    const writeSpy = vi.spyOn(env.secretStore, 'writeSecret');

    // Two credentials sharing the same binding context -> ambiguous for internal recovery.
    insertOpCredential(env, {
      credentialId: 'cred_n3_amb_rev_1', opId: 'op_n3_amb_rev_1', kind: 'revoke',
      credentialStatus: 'revoked', phase: 'revoked', bindings: sameBindings, secret: SECRET_A
    });
    insertOpCredential(env, {
      credentialId: 'cred_n3_amb_rev_2', opId: 'op_n3_amb_rev_2', kind: 'revoke',
      credentialStatus: 'revoked', phase: 'revoked', bindings: sameBindings, secret: SECRET_B
    });
    const AMB_DEL_BINDINGS = [defaultBinding(DEEPSEEK_CAP)];
    insertOpCredential(env, {
      credentialId: 'cred_n3_amb_del_1', opId: 'op_n3_amb_del_1', kind: 'delete',
      capabilityId: DEEPSEEK_CAP, credentialStatus: 'deleting', phase: 'waiting_for_leases',
      bindings: AMB_DEL_BINDINGS, secret: SECRET_A
    });
    insertOpCredential(env, {
      credentialId: 'cred_n3_amb_del_2', opId: 'op_n3_amb_del_2', kind: 'delete',
      capabilityId: DEEPSEEK_CAP, credentialStatus: 'deleting', phase: 'waiting_for_leases',
      bindings: AMB_DEL_BINDINGS, secret: SECRET_B
    });

    const revAmb = await env.coordinator.revoke({ credentialId: 'cred_n3_amb_rev_1' });
    expect(revAmb.ok).toBe(false);
    expect(revAmb.reasonCode).toBe('ambiguous_pending');
    const delAmb = await env.coordinator.delete({ credentialId: 'cred_n3_amb_del_1', unbindAllConfirmed: true });
    expect(delAmb.ok).toBe(false);
    expect(delAmb.reasonCode).toBe('ambiguous_pending');

    // Missing authoritative ownership (empty bindings, no matching operation lock).
    insertOpCredential(env, {
      credentialId: 'cred_n3_nobind_rev', opId: 'op_n3_nobind_rev', kind: 'revoke',
      capabilityId: 'tts:google-gemini.content', credentialStatus: 'revoked', phase: 'revoke_pending',
      bindings: [], secret: SECRET_A
    });
    insertOpCredential(env, {
      credentialId: 'cred_n3_nobind_del', opId: 'op_n3_nobind_del', kind: 'delete',
      capabilityId: 'tts:google-gemini.content', credentialStatus: 'deleting', phase: 'waiting_for_leases',
      bindings: [], secret: SECRET_B
    });
    const revNoBind = await env.coordinator.revoke({ credentialId: 'cred_n3_nobind_rev' });
    expect(revNoBind.ok).toBe(false);
    expect(revNoBind.reasonCode).toBe('operation_ownership_unavailable');
    const delNoBind = await env.coordinator.delete({ credentialId: 'cred_n3_nobind_del', unbindAllConfirmed: true });
    expect(delNoBind.ok).toBe(false);
    expect(delNoBind.reasonCode).toBe('operation_ownership_unavailable');

    // Cross-credential and wrong-kind operation IDs on caller input.
    const crossRev = await env.coordinator.revoke({ credentialId: 'cred_n3_amb_rev_1', opId: 'op_n3_amb_rev_2' });
    expect(crossRev.ok).toBe(false);
    expect(crossRev.reasonCode).toBe('operation_ownership_mismatch');
    const crossDel = await env.coordinator.delete({
      credentialId: 'cred_n3_amb_del_1', opId: 'op_n3_amb_del_2', unbindAllConfirmed: true
    });
    expect(crossDel.ok).toBe(false);
    expect(crossDel.reasonCode).toBe('operation_ownership_mismatch');
    const wrongKindRev = await env.coordinator.revoke({ credentialId: 'cred_n3_amb_del_1', opId: 'op_n3_amb_del_1' });
    expect(wrongKindRev.ok).toBe(false);
    expect(wrongKindRev.reasonCode).toBe('operation_kind_mismatch');
    const wrongKindDel = await env.coordinator.delete({
      credentialId: 'cred_n3_amb_rev_1', opId: 'op_n3_amb_rev_1', unbindAllConfirmed: true
    });
    expect(wrongKindDel.ok).toBe(false);
    expect(wrongKindDel.reasonCode).toBe('operation_kind_mismatch');

    // Unified gate still rejects unconfirmed adoptLegacy and unknown sourceKind.
    insertMigration(env, {
      opId: 'op_n3_unconf_adopt', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', credentialId: 'cred_n3_unconf_adopt',
      secret: SECRET_C, noConfirmation: true
    });
    insertMigration(env, {
      opId: 'op_n3_unknown_source', capabilityId: OPENAI_CAP, sourceKind: 'mystery',
      credentialId: 'cred_n3_unknown_source', secret: SECRET_C
    });
    const unconfDirect = await env.coordinator.recoverOperation('op_n3_unconf_adopt');
    expect(unconfDirect.ok).toBe(false);
    expect(unconfDirect.reasonCode).toBe('confirmation_required');
    const unknownDirect = await env.coordinator.recoverOperation('op_n3_unknown_source');
    expect(unknownDirect.ok).toBe(false);
    expect(unknownDirect.reasonCode).toBe('invalid_source_kind');
    const wrongExpected = await env.coordinator.recoverOperation('op_n3_unknown_source', {
      expectedCredentialId: 'cred_n3_unconf_adopt', expectedKind: 'migration'
    });
    expect(wrongExpected.ok).toBe(false);
    expect(wrongExpected.reasonCode).toBe('operation_ownership_mismatch');

    // All operations, credentials and secrets remain untouched.
    for (const row of [
      { cred: 'cred_n3_amb_rev_1', op: 'op_n3_amb_rev_1', phase: 'revoked', status: 'revoked', secret: SECRET_A },
      { cred: 'cred_n3_amb_rev_2', op: 'op_n3_amb_rev_2', phase: 'revoked', status: 'revoked', secret: SECRET_B },
      { cred: 'cred_n3_amb_del_1', op: 'op_n3_amb_del_1', phase: 'waiting_for_leases', status: 'deleting', secret: SECRET_A },
      { cred: 'cred_n3_amb_del_2', op: 'op_n3_amb_del_2', phase: 'waiting_for_leases', status: 'deleting', secret: SECRET_B },
      { cred: 'cred_n3_nobind_rev', op: 'op_n3_nobind_rev', phase: 'revoke_pending', status: 'revoked', secret: SECRET_A },
      { cred: 'cred_n3_nobind_del', op: 'op_n3_nobind_del', phase: 'waiting_for_leases', status: 'deleting', secret: SECRET_B },
      { cred: 'cred_n3_unconf_adopt', op: 'op_n3_unconf_adopt', phase: 'secret_verified', status: 'pending_migration', secret: SECRET_C },
      { cred: 'cred_n3_unknown_source', op: 'op_n3_unknown_source', phase: 'secret_verified', status: 'pending_migration', secret: SECRET_C }
    ]) {
      expect(env.registry.getOperation(row.op).phase, row.op).toBe(row.phase);
      expect(env.registry.getCredential(row.cred).status, row.cred).toBe(row.status);
      expect(env.backend._map.get(acct(row.cred, 1)), row.cred).toBe(row.secret);
    }
    expect(removeSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('N3-02: legitimate unique internal revoke/delete recovery still completes; no-pending paths keep explicit results; unrelated operation is not blocked', async function () {
    env = createEnv({ legacy: new Map([['voice-cred:openai-gpt:api-key', LEGACY_VOICE]]) });
    await env.service.initialize();
    // Unrelated unconfirmed adoptLegacy on another target must not block revoke/delete recovery.
    insertMigration(env, {
      opId: 'op_n3_unrelated_unconf', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', credentialId: 'cred_n3_unrelated_unconf',
      secret: SECRET_C, noConfirmation: true
    });
    insertOpCredential(env, {
      credentialId: 'cred_n3_ok_rev', opId: 'op_n3_ok_rev', kind: 'revoke',
      capabilityId: DEEPSEEK_CAP, credentialStatus: 'revoked', phase: 'revoked',
      bindings: [defaultBinding(DEEPSEEK_CAP)], secret: SECRET_A
    });
    insertOpCredential(env, {
      credentialId: 'cred_n3_ok_del', opId: 'op_n3_ok_del', kind: 'delete',
      capabilityId: 'tts:google-gemini.content', credentialStatus: 'deleting', phase: 'waiting_for_leases',
      bindings: [defaultBinding('tts:google-gemini.content')], secret: SECRET_B
    });

    const rev = await env.coordinator.revoke({ credentialId: 'cred_n3_ok_rev' });
    expect(rev.ok).toBe(true);
    expect(env.registry.getOperation('op_n3_ok_rev').phase).toBe('completed');
    expect(env.registry.getCredential('cred_n3_ok_rev').status).toBe('revoked');
    expect(env.backend._map.has(acct('cred_n3_ok_rev', 1))).toBe(false);

    const del = await env.coordinator.delete({ credentialId: 'cred_n3_ok_del', unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(env.registry.getOperation('op_n3_ok_del').phase).toBe('completed');
    expect(env.registry.getCredential('cred_n3_ok_del').status).toBe('deleted');
    expect(env.backend._map.has(acct('cred_n3_ok_del', 1))).toBe(false);

    // Unrelated unconfirmed migration stayed frozen.
    expect(env.registry.getOperation('op_n3_unrelated_unconf').phase).toBe('secret_verified');
    expect(env.registry.getCredential('cred_n3_unrelated_unconf').status).toBe('pending_migration');

    // No pending operations: revoke is idempotent; delete reports credential_deleting.
    const revAgain = await env.coordinator.revoke({ credentialId: 'cred_n3_ok_rev' });
    expect(revAgain.ok).toBe(true);
    expect(revAgain.alreadyRevoked).toBe(true);
    env.registry.run("UPDATE ai_credentials SET status = 'deleting' WHERE credential_id = ?", ['cred_n3_ok_rev']);
    const delNoPending = await env.coordinator.delete({ credentialId: 'cred_n3_ok_rev', unbindAllConfirmed: true });
    expect(delNoPending.ok).toBe(false);
    expect(delNoPending.reasonCode).toBe('credential_deleting');
  });

  // ---------------- N-4: single authoritative confirmation decision + cross-module ----------------

  it('N4-01: pending-match exposes one strict confirmation/source decision matrix', function () {
    const cap = capOf(OPENAI_CAP);
    const baseOp = function (snapshot) {
      return { operationId: 'op_unit', kind: 'migration', phase: 'secret_verified', operationSnapshot: snapshot };
    };
    expect(pm.operationTypeFor({ kind: 'migration', operationSnapshot: { sourceKind: 'new-secret' } })).toBe('createWithSecret');
    expect(pm.operationTypeFor({ kind: 'migration', operationSnapshot: { sourceKind: 'llm-api-key' } })).toBe('adoptLegacy');
    expect(pm.operationTypeFor({ kind: 'migration', operationSnapshot: { sourceKind: 'voice-legacy' } })).toBe('adoptLegacy');
    for (const bad of [undefined, null, '', 'llm-api-key ', ' llm-api-key', 'LLM-API-KEY', 'unknown', 7, {}, []]) {
      expect(pm.operationTypeFor(baseOp({ sourceKind: bad }))).toBeNull();
    }

    expect(pm.migrationConfirmationPersisted({ migrationConfirmed: true, confirmedProducts: [cap.apiProduct] }, cap)).toBe(true);
    expect(pm.migrationConfirmationPersisted({ confirmedProducts: [cap.apiProduct] }, cap)).toBe(true);
    expect(pm.migrationConfirmationPersisted({ migrationConfirmed: true, confirmedProducts: [cap.apiProduct, cap.apiProduct] }, cap)).toBe(true);
    for (const badSnapshot of [
      null, {}, { migrationConfirmed: true }, { migrationConfirmed: true, confirmedProducts: [] },
      { migrationConfirmed: false, confirmedProducts: [cap.apiProduct] },
      { migrationConfirmed: 'true', confirmedProducts: [cap.apiProduct] },
      { migrationConfirmed: 1, confirmedProducts: [cap.apiProduct] },
      { migrationConfirmed: true, confirmedProducts: 'x' },
      { migrationConfirmed: true, confirmedProducts: [7] },
      { migrationConfirmed: true, confirmedProducts: [''] },
      { migrationConfirmed: true, confirmedProducts: ['other-product'] },
      { confirmedProducts: [] }, { confirmedProducts: ['other-product'] }
    ]) {
      expect(pm.migrationConfirmationPersisted(badSnapshot, cap)).toBe(false);
    }

    const badSource = pm.analyzeOperationSecurity(baseOp({ sourceKind: 'mystery', confirmedProducts: [cap.apiProduct] }), null, catalog);
    expect(badSource.sourceKindValid).toBe(false);
    expect(badSource.confirmationPersisted).toBe(false);
    expect(badSource.reasonCode).toBe('invalid_source_kind');
    const unconf = pm.analyzeOperationSecurity(baseOp({
      sourceKind: 'voice-legacy', targetCapabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt', issuer: 'openai'
    }), { issuer: 'openai' }, catalog);
    expect(unconf.reasonCode).toBe('confirmation_required');
    const conf = pm.analyzeOperationSecurity(baseOp({
      sourceKind: 'voice-legacy', targetCapabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt', issuer: 'openai',
      confirmedProducts: [cap.apiProduct], migrationConfirmed: true
    }), { issuer: 'openai' }, catalog);
    expect(conf.blocked).toBe(false);
    expect(conf.confirmationPersisted).toBe(true);

    const s1 = {
      operationId: 'op_a', credentialId: 'cred_a', matchState: 'unique', autoMatchable: true,
      ownershipBindings: [{ consumerId: 'voice:openai-gpt', capabilityId: OPENAI_CAP, providerId: 'openai-gpt', issuer: 'openai' }]
    };
    const s2 = {
      operationId: 'op_b', credentialId: 'cred_b', matchState: 'unique', autoMatchable: true,
      ownershipBindings: [{ consumerId: 'voice:openai-gpt', capabilityId: OPENAI_CAP, providerId: 'openai-gpt', issuer: 'openai' }]
    };
    const s3 = {
      operationId: 'op_c', credentialId: 'cred_c', matchState: 'unique', autoMatchable: true,
      ownershipBindings: [{ consumerId: 'voice:deepseek', capabilityId: DEEPSEEK_CAP, providerId: 'deepseek', issuer: 'deepseek' }]
    };
    expect(pm.pendingContextKeys(s1)).toEqual(['credential|cred_a', 'binding|openai-gpt|' + OPENAI_CAP + '|voice:openai-gpt']);
    const grouped = pm.markAmbiguity([s1, s2, s3]);
    expect(grouped[0].matchState).toBe('ambiguous_pending');
    expect(grouped[1].matchState).toBe('ambiguous_pending');
    expect(grouped[0].candidateOperationIds).toEqual(['op_a', 'op_b']);
    expect(grouped[2].matchState).toBe('unique');
    expect(grouped[2].autoMatchable).toBe(true);
  });

  it('N4-02: Service summary, Preload IPC, Coordinator direct recovery and startup recovery share the same gate result', async function () {
    env = createEnv();
    await env.service.initialize();
    insertMigration(env, {
      opId: 'op_n4_unconf', capabilityId: OPENAI_CAP, sourceKind: 'voice-legacy',
      sourceProviderId: 'openai-gpt', credentialId: 'cred_n4_unconf',
      secret: SECRET_A, patchSnapshot: function (s) { s.migrationConfirmed = 'true'; }
    });
    insertMigration(env, {
      opId: 'op_n4_bad_source', capabilityId: DEEPSEEK_CAP, sourceKind: 'bad-kind',
      credentialId: 'cred_n4_bad_source', secret: SECRET_B
    });
    const ipc = registerEnv(env);
    const loaded = loadPreload(ipc);
    const list = await loaded.api.aiCredentialList({});
    expect(list.ok).toBe(true);
    const byId = new Map(list.pendingOperations.map(function (s) { return [s.operationId, s]; }));
    expect(byId.get('op_n4_unconf').confirmationPersisted).toBe(false);
    expect(byId.get('op_n4_unconf').matchState).toBe('unmatchable');
    expect(byId.get('op_n4_unconf').autoMatchable).toBe(false);
    expect(byId.get('op_n4_bad_source').sourceKindValid).toBe(false);
    expect(byId.get('op_n4_bad_source').operationType).toBeNull();
    expect(byId.get('op_n4_bad_source').confirmationPersisted).toBe(false);
    expect(byId.get('op_n4_bad_source').matchState).toBe('unmatchable');
    expect(byId.get('op_n4_bad_source').state).toBe('not_recoverable');

    const ipcUnconf = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_n4_unconf', credentialId: 'cred_n4_unconf',
      capabilityId: OPENAI_CAP, consumerId: 'voice:openai-gpt'
    });
    expect(ipcUnconf.ok).toBe(false);
    expect(ipcUnconf.reasonCode).toBe('confirmation_required');
    const ipcBad = await loaded.api.aiCredentialRecoverOperation({
      operationId: 'op_n4_bad_source', credentialId: 'cred_n4_bad_source',
      capabilityId: DEEPSEEK_CAP, consumerId: 'voice:deepseek'
    });
    expect(ipcBad.ok).toBe(false);
    expect(ipcBad.reasonCode).toBe('invalid_source_kind');

    const coordUnconf = await env.coordinator.recoverOperation('op_n4_unconf');
    expect(coordUnconf.ok).toBe(false);
    expect(coordUnconf.reasonCode).toBe('confirmation_required');
    const coordBad = await env.coordinator.recoverOperation('op_n4_bad_source');
    expect(coordBad.ok).toBe(false);
    expect(coordBad.reasonCode).toBe('invalid_source_kind');

    const fresh = createRefreshService(env);
    const init = await fresh.initialize();
    expect(init.ok).toBe(true);
    const recById = new Map(init.recovery.map(function (r) { return [r.operationId, r]; }));
    expect(recById.get('op_n4_unconf').skipped).toBe(true);
    expect(recById.get('op_n4_unconf').reasonCode).toBe('confirmation_required');
    expect(recById.get('op_n4_bad_source').skipped).toBe(true);
    expect(recById.get('op_n4_bad_source').reasonCode).toBe('invalid_source_kind');
    expect(env.registry.getOperation('op_n4_unconf').phase).toBe('secret_verified');
    expect(env.registry.getOperation('op_n4_bad_source').phase).toBe('secret_verified');
    expect(countRows(env, 'ai_credential_bindings')).toBe(0);
    expect(JSON.stringify(list)).not.toContain(SECRET_A);
    expect(JSON.stringify(list)).not.toContain(SECRET_B);
  });
});
