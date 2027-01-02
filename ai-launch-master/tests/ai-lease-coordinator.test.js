'use strict';

// Phase 1 AI Credential lifecycle tests:
// leases (0008 scenarios 14-20), scenario 16 ordering, delete/revoke/rotate
// crash recovery and concurrency (0007 scenarios 1-13), explicit migration
// compensation/recovery, startup recovery order and consistency validation.
// Isolated temp SQLite + controllable clock + memory OS-credential backend.

const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');

const SECRET_A = 'sk-test-secret-aaaaaaaa-0001';
const SECRET_B = 'sk-test-secret-bbbbbbbb-0002';
const SECRET_V1 = 'sk-test-secret-v1-0003';
const SECRET_V2 = 'sk-test-secret-v2-0004';

const SCOPE = {
  region: 'global', workspaceId: null, accountType: 'payg',
  productScope: ['openai-chat-completions'], apiProducts: ['openai-chat-completions']
};
const OPENAI_SCOPE = { region: 'global', workspaceId: null, accountType: 'payg' };

function acct(credId, v) { return 'Rokit|ai-cred:' + credId + ':v' + (v || 1); }

async function createOpenAiCred(env, secret, options) {
  const o = options || {};
  const res = await env.service.secretInput({
    action: 'create',
    capabilityId: o.capabilityId || 'llm:openai.chat',
    newSecret: secret || SECRET_A,
    scope: o.scope || OPENAI_SCOPE,
    label: o.label || 'test'
  });
  expect(res.ok).toBe(true);
  return res;
}

function makeIpcEnvLease(env) {
  return {
    lease: function (credentialId, extra) {
      return env.leaseManager.acquireLease(Object.assign({ credentialId: credentialId, requestKind: 'test' }, extra || {}));
    },
    renew: function (credentialId, lease, extra) {
      return env.leaseManager.renewLease(Object.assign({
        leaseId: lease.leaseId, credentialId: credentialId, credentialVersion: lease.credentialVersion
      }, extra || {}));
    },
    release: function (lease, extra) {
      return env.leaseManager.releaseLease(Object.assign({ leaseId: lease.leaseId }, extra || {}));
    }
  };
}

describe('Persistent lease manager (0008 scenarios 14-20)', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  it('acquires only for active credentials with valid secret and no blocking op; commits before secret read', async () => {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;

    expect(lp.lease('cred_missing').reasonCode).toBe('credential_not_found');

    const lease = lp.lease(credId);
    expect(lease.ok).toBe(true);
    expect(lease.credentialVersion).toBe(1);
    expect(lease.expiresAt).toBe(new Date(env.clock.now() + 1000).toISOString());
    expect(env.leaseManager.listValidLeases(credId).length).toBe(1);

    // expires_at == txNow is already expired (strict > predicate)
    expect(env.leaseManager.listValidLeases(credId, lease.expiresAt).length).toBe(0);

    // non-active credential states refuse new leases with status-specific reasons
    env.registry.run("UPDATE ai_credentials SET status = 'revoked' WHERE credential_id = ?", [credId]);
    expect(lp.lease(credId).reasonCode).toBe('credential_revoked');
    env.registry.run("UPDATE ai_credentials SET status = 'deleting' WHERE credential_id = ?", [credId]);
    expect(lp.lease(credId).reasonCode).toBe('credential_deleting');
    env.registry.run("UPDATE ai_credentials SET status = 'delete_pending' WHERE credential_id = ?", [credId]);
    expect(lp.lease(credId).reasonCode).toBe('credential_delete_pending');
    env.registry.run("UPDATE ai_credentials SET status = 'revoking' WHERE credential_id = ?", [credId]);
    expect(lp.lease(credId).reasonCode).toBe('credential_revoking');
    env.registry.run("UPDATE ai_credentials SET status = 'pending_migration', active_secret_version = NULL WHERE credential_id = ?", [credId]);
    expect(lp.lease(credId).reasonCode).toBe('credential_pending_migration');
    env.registry.run("UPDATE ai_credentials SET status = 'deleted' WHERE credential_id = ?", [credId]);
    expect(lp.lease(credId).reasonCode).toBe('credential_deleted');
  });

  it('refuses lease creation when a blocking delete/revoke operation exists', async () => {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const now = env.clock.iso();
    env.registry.run(
      "INSERT INTO ai_credential_operations (operation_id, kind, credential_id, source_credential_id, target_credential_version, phase, status, operation_snapshot, completed_actions, pending_actions, last_error, created_at, updated_at, completed_at) VALUES (?, 'delete', ?, NULL, NULL, 'waiting_for_leases', 'pending', '{}', '[]', '[]', NULL, ?, ?, NULL)",
      ['op_block_' + credId, credId, now, now]
    );
    const r = lp.lease(credId);
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('lifecycle_operation_in_progress');
  });

  it('renews only its own active non-expired lease and never revives expired leases (scenarios 14/15/17/18/19)', async () => {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const lease = lp.lease(credId);
    expect(lease.ok).toBe(true);

    // context mismatch: credentialId / version / processInstanceId
    expect(lp.renew(credId, lease, { credentialId: 'cred_other' }).reasonCode).toBe('lease_context_mismatch');
    expect(lp.renew(credId, lease, { credentialVersion: 2 }).reasonCode).toBe('lease_context_mismatch');
    expect(lp.renew(credId, lease, { processInstanceId: 'proc_other' }).reasonCode).toBe('lease_context_mismatch');
    expect(env.leaseManager.renewLease({ leaseId: 'lease_missing', credentialId: credId, credentialVersion: 1 }).reasonCode).toBe('lease_not_found');

    // release by a foreign process instance does nothing
    lp.release(lease, { processInstanceId: 'proc_other' });
    expect(env.leaseManager.listValidLeases(credId).length).toBe(1);

    // successful renewal within the transaction and strict SQL guard (changes must be 1)
    env.clock.advance(400);
    const renewed = lp.renew(credId, lease);
    expect(renewed.ok).toBe(true);
    expect(renewed.expiresAt).toBe(new Date(env.clock.now() + 1000).toISOString());
    expect(renewed.renewedAt).toBe(env.clock.iso());

    // release is idempotent; released lease cannot be renewed
    expect(lp.release(lease).ok).toBe(true);
    expect(lp.release(lease).ok).toBe(true);
    expect(lp.renew(credId, lease).reasonCode).toBe('lease_not_active');

    // expired lease cannot be revived (expires_at == txNow boundary)
    const lease2 = lp.lease(credId);
    expect(lease2.ok).toBe(true);
    env.clock.advance(1000);
    const exp = lp.renew(credId, lease2);
    expect(exp.ok).toBe(false);
    expect(exp.reasonCode).toBe('lease_expired');

    // credential lifecycle/version changes make an unexpired lease non-renewable
    const lease3 = lp.lease(credId);
    expect(lease3.ok).toBe(true);
    env.registry.run("UPDATE ai_credentials SET status = 'deleting' WHERE credential_id = ?", [credId]);
    expect(lp.renew(credId, lease3).reasonCode).toBe('credential_not_renewable');
    env.registry.run("UPDATE ai_credentials SET status = 'active' WHERE credential_id = ?", [credId]);
    env.registry.run("UPDATE ai_credentials SET credential_version = 2, active_secret_version = 2 WHERE credential_id = ?", [credId]);
    expect(lp.renew(credId, lease3).reasonCode).toBe('credential_not_renewable');
    env.registry.run("UPDATE ai_credentials SET credential_version = 1, active_secret_version = 1 WHERE credential_id = ?", [credId]);
    const now = env.clock.iso();
    env.registry.run(
      "INSERT INTO ai_credential_operations (operation_id, kind, credential_id, source_credential_id, target_credential_version, phase, status, operation_snapshot, completed_actions, pending_actions, last_error, created_at, updated_at, completed_at) VALUES (?, 'revoke', ?, NULL, NULL, 'blocked', 'in_progress', '{}', '[]', '[]', NULL, ?, ?, NULL)",
      ['op_revoke_block', credId, now, now]
    );
    expect(lp.renew(credId, lease3).reasonCode).toBe('credential_not_renewable');
  });

  it('recovers expired and confirmed-dead instance leases without touching live unknown instances (scenario 12)', async () => {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;

    const oldLive = env.leaseManager.acquireLease({ credentialId: credId, processInstanceId: 'proc_old', ttlMs: 100000, requestKind: 'a' });
    const unknownLive = env.leaseManager.acquireLease({ credentialId: credId, processInstanceId: 'proc_unknown', ttlMs: 100000, requestKind: 'b' });
    const shortLease = env.leaseManager.acquireLease({ credentialId: credId, processInstanceId: 'proc_test', ttlMs: 1000, requestKind: 'c' });
    expect(oldLive.ok && unknownLive.ok && shortLease.ok).toBe(true);

    env.clock.advance(1000); // shortLease expires_at == txNow
    const rec = env.leaseManager.recoverLeases({ processInstanceId: 'proc_restart', pid: 1234, confirmedDeadInstanceIds: ['proc_old'] });
    expect(rec.ok).toBe(true);
    expect(rec.expired).toBe(1);
    expect(rec.orphaned).toBe(1);

    expect(env.registry.get("SELECT status FROM ai_credential_leases WHERE lease_id = ?", [shortLease.leaseId]).status).toBe('expired');
    expect(env.registry.get("SELECT status FROM ai_credential_leases WHERE lease_id = ?", [oldLive.leaseId]).status).toBe('orphaned');
    // Unknown possibly-alive instance lease is NOT reclaimed.
    expect(env.registry.get("SELECT status FROM ai_credential_leases WHERE lease_id = ?", [unknownLive.leaseId]).status).toBe('active');
    expect(env.leaseManager.listValidLeases(credId).map((l) => l.lease_id)).toEqual([unknownLive.leaseId]);
  });
});

describe('Scenario 16: lease renewal vs delete ordering', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  it('renew commits before delete blocks; then delete waits on the renewed valid lease', async () => {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const lease = lp.lease(credId);
    expect(lease.ok).toBe(true);

    // Renewal happens and commits BEFORE the delete transaction starts.
    env.clock.advance(400);
    const renewed = lp.renew(credId, lease);
    expect(renewed.ok).toBe(true);
    expect(env.registry.getCredential(credId).status).toBe('active');
    expect(env.leaseManager.listValidLeases(credId).length).toBe(1);

    // Delete now blocks new requests, enters waiting_for_leases, and must not delete the key.
    const del = await env.service.delete({ credentialId: credId, unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.waiting).toBe(true);
    expect(del.reasonCode).toBe('waiting_for_leases');
    expect(del.validLeases).toBe(1);
    expect(env.registry.getCredential(credId).status).toBe('deleting');
    expect(env.registry.getOperation(del.operation.operationId).phase).toBe('waiting_for_leases');
    expect(env.backend._map.has(acct(credId, 1))).toBe(true);
    // No new lease may be acquired after delete committed deleting.
    expect(lp.lease(credId).reasonCode).toBe('credential_deleting');

    // Renewal after delete committed is refused as non-renewable.
    expect(lp.renew(credId, lease).reasonCode).toBe('credential_not_renewable');

    // Release valid lease; recovery advances the same delete operation.
    expect(lp.release(lease).ok).toBe(true);
    const rec = await env.coordinator.recoverOperation(del.operation.operationId);
    expect(rec.ok).toBe(true);
    expect(rec.status).toBe('deleted');
    expect(env.registry.getCredential(credId).status).toBe('deleted');
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    const op = env.registry.getOperation(del.operation.operationId);
    expect(op.phase).toBe('completed');
    expect(op.status).toBe('completed');
    expect(op.completedActions).toEqual(expect.arrayContaining(['leases_drained', 'secret_version_deleted:v1', 'operation_completed']));
  });

  it('when delete blocks first, renewal fails and no new lease can be created', async () => {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const lease = lp.lease(credId);
    expect(lease.ok).toBe(true);

    env.clock.advance(300);
    const del = await env.service.delete({ credentialId: credId, unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.waiting).toBe(true);
    expect(del.reasonCode).toBe('waiting_for_leases');
    expect(del.validLeases).toBe(1);
    expect(env.registry.getCredential(credId).status).toBe('deleting');
    const opId = del.operation.operationId;
    const opBefore = env.registry.getOperation(opId);
    expect(opBefore.phase).toBe('waiting_for_leases');
    expect(opBefore.status).toBe('pending');
    const leaseRowBefore = env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease.leaseId]);
    expect(leaseRowBefore.status).toBe('active');
    expect(env.leaseManager.listValidLeases(credId).length).toBe(1);

    const rn = lp.renew(credId, lease);
    expect(rn.ok).toBe(false);
    expect(rn.reasonCode).toBe('credential_not_renewable');
    const reacquire = lp.lease(credId);
    expect(reacquire.ok).toBe(false);
    expect(reacquire.reasonCode).toBe('credential_deleting');

    // Renewal/re-acquire attempts change neither the old lease nor credential/delete state.
    expect(env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease.leaseId])).toEqual(leaseRowBefore);
    expect(env.leaseManager.listValidLeases(credId).length).toBe(1);
    expect(env.registry.getCredential(credId).status).toBe('deleting');
    const opAfter = env.registry.getOperation(opId);
    expect(opAfter.phase).toBe('waiting_for_leases');
    expect(opAfter.status).toBe('pending');
    expect(opAfter.updatedAt).toBe(opBefore.updatedAt);
    expect(env.registry.get("SELECT COUNT(*) AS c FROM ai_credential_leases WHERE credential_id = ?", [credId]).c).toBe(1);
    // Caller stops using the old lease; key is still not deleted while valid lease exists.
    expect(env.backend._map.has(acct(credId, 1))).toBe(true);

    // Once the valid lease expires, the same delete operation resumes and cleans up.
    env.clock.advance(700);
    expect(env.leaseManager.listValidLeases(credId).length).toBe(0);
    const rec = await env.coordinator.recoverOperation(opId);
    expect(rec.ok).toBe(true);
    expect(rec.status).toBe('deleted');
    expect(env.registry.getCredential(credId).status).toBe('deleted');
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    expect(env.registry.getOperation(opId).phase).toBe('completed');
    expect(env.registry.getOperation(opId).status).toBe('completed');
  });
});

describe('Scenario 20: re-acquire after renewal failure is refused', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  it('20a deleting/delete_pending + unfinished delete op + expired old lease refuses renew and re-acquire', async function () {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const lease = lp.lease(credId);
    expect(lease.ok).toBe(true);

    // Delete blocks new requests and waits for the still-valid old lease L.
    env.clock.advance(300);
    const del = await env.service.delete({ credentialId: credId, unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.waiting).toBe(true);
    expect(del.reasonCode).toBe('waiting_for_leases');
    const opId = del.operation.operationId;
    const opBefore = env.registry.getOperation(opId);
    expect(opBefore.phase).toBe('waiting_for_leases');
    expect(opBefore.status).toBe('pending');
    expect(env.registry.getCredential(credId).status).toBe('deleting');
    const leaseSnapshot = env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease.leaseId]);

    // Let L expire (expires_at == txNow boundary).
    env.clock.advance(700);
    expect(env.leaseManager.listValidLeases(credId).length).toBe(0);
    const readSpy = vi.spyOn(env.secretStore, 'readSecret');

    const rn = lp.renew(credId, lease);
    expect(rn.ok).toBe(false);
    expect(rn.reasonCode).toBe('lease_expired');

    // Full acquireLease after renewal failure is refused before any secret read.
    const re = lp.lease(credId);
    expect(re.ok).toBe(false);
    expect(re.reasonCode).toBe('credential_deleting');
    expect(env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease.leaseId])).toEqual(leaseSnapshot);
    expect(env.leaseManager.listValidLeases(credId).length).toBe(0);
    expect(env.registry.get("SELECT COUNT(*) AS c FROM ai_credential_leases WHERE credential_id = ? AND status = 'active' AND expires_at > ?", [credId, env.clock.iso()]).c).toBe(0);
    expect(env.registry.get("SELECT COUNT(*) AS c FROM ai_credential_leases WHERE credential_id = ?", [credId]).c).toBe(1);
    expect(env.registry.getCredential(credId).status).toBe('deleting');
    const opAfter = env.registry.getOperation(opId);
    expect(opAfter.phase).toBe('waiting_for_leases');
    expect(opAfter.status).toBe('pending');
    expect(opAfter.updatedAt).toBe(opBefore.updatedAt);
    expect(env.backend._map.has(acct(credId, 1))).toBe(true);
    expect(readSpy).not.toHaveBeenCalled();
    readSpy.mockRestore();

    // delete_pending with an unfinished delete operation and an expired old lease.
    const created2 = await createOpenAiCred(env, SECRET_B);
    const credId2 = created2.credentialId;
    const lease2 = lp.lease(credId2);
    expect(lease2.ok).toBe(true);
    env.clock.advance(1000);
    env.backend._state.failDeleteKeys.add(acct(credId2, 1));
    const del2 = await env.service.delete({ credentialId: credId2, unbindAllConfirmed: true });
    expect(del2.ok).toBe(false);
    expect(del2.status).toBe('delete_pending');
    expect(env.registry.getCredential(credId2).status).toBe('delete_pending');
    const op2 = env.registry.getOperation(del2.operation.operationId);
    expect(op2.phase).toBe('delete_pending');
    expect(op2.status).toBe('pending');
    const lease2Snapshot = env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease2.leaseId]);
    expect(env.leaseManager.listValidLeases(credId2).length).toBe(0);

    const readSpy2 = vi.spyOn(env.secretStore, 'readSecret');
    const rn2 = lp.renew(credId2, lease2);
    expect(rn2.ok).toBe(false);
    expect(rn2.reasonCode).toBe('lease_expired');
    const re2 = lp.lease(credId2);
    expect(re2.ok).toBe(false);
    expect(re2.reasonCode).toBe('credential_delete_pending');
    expect(env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease2.leaseId])).toEqual(lease2Snapshot);
    expect(env.leaseManager.listValidLeases(credId2).length).toBe(0);
    expect(env.registry.get("SELECT COUNT(*) AS c FROM ai_credential_leases WHERE credential_id = ?", [credId2]).c).toBe(1);
    expect(env.registry.getCredential(credId2).status).toBe('delete_pending');
    const op2After = env.registry.getOperation(op2.operationId);
    expect(op2After.phase).toBe('delete_pending');
    expect(op2After.status).toBe('pending');
    expect(op2After.updatedAt).toBe(op2.updatedAt);
    expect(env.backend._map.has(acct(credId2, 1))).toBe(true);
    expect(readSpy2).not.toHaveBeenCalled();
    readSpy2.mockRestore();
  });

  it('20b revoked/revoking + unfinished revoke op + expired old lease refuses renew and re-acquire', async function () {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const lease = lp.lease(credId);
    expect(lease.ok).toBe(true);

    // Revoke blocks new requests and waits for the still-valid old lease L.
    env.clock.advance(300);
    const rev = await env.service.revoke({ credentialId: credId });
    expect(rev.ok).toBe(true);
    expect(rev.waiting).toBe(true);
    expect(rev.reasonCode).toBe('waiting_for_leases');
    expect(rev.validLeases).toBe(1);
    const opId = rev.operation.operationId;
    expect(env.registry.getCredential(credId).status).toBe('revoked');
    const opBefore = env.registry.getOperation(opId);
    expect(opBefore.phase).toBe('revoked');
    expect(opBefore.status).toBe('in_progress');
    const leaseSnapshot = env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease.leaseId]);

    env.clock.advance(700); // L expires
    expect(env.leaseManager.listValidLeases(credId).length).toBe(0);
    const readSpy = vi.spyOn(env.secretStore, 'readSecret');

    const rn = lp.renew(credId, lease);
    expect(rn.ok).toBe(false);
    expect(rn.reasonCode).toBe('lease_expired');
    const re = lp.lease(credId);
    expect(re.ok).toBe(false);
    expect(re.reasonCode).toBe('credential_revoked');
    expect(env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease.leaseId])).toEqual(leaseSnapshot);
    expect(env.leaseManager.listValidLeases(credId).length).toBe(0);
    expect(env.registry.get("SELECT COUNT(*) AS c FROM ai_credential_leases WHERE credential_id = ?", [credId]).c).toBe(1);
    expect(env.registry.getCredential(credId).status).toBe('revoked');
    const opAfter = env.registry.getOperation(opId);
    expect(opAfter.phase).toBe('revoked');
    expect(opAfter.status).toBe('in_progress');
    expect(opAfter.updatedAt).toBe(opBefore.updatedAt);
    expect(env.backend._map.has(acct(credId, 1))).toBe(true);
    expect(readSpy).not.toHaveBeenCalled();
    readSpy.mockRestore();

    // revoking + unfinished revoke operation (phase blocking_new_requests) + expired old lease.
    const created2 = await createOpenAiCred(env, SECRET_B);
    const credId2 = created2.credentialId;
    const lease2 = lp.lease(credId2);
    expect(lease2.ok).toBe(true);
    const opId2 = 'op_revoking_' + credId2;
    const now = env.clock.iso();
    env.registry.run(
      "INSERT INTO ai_credential_operations (operation_id, kind, credential_id, source_credential_id, target_credential_version, phase, status, operation_snapshot, completed_actions, pending_actions, last_error, created_at, updated_at, completed_at) VALUES (?, 'revoke', ?, NULL, NULL, 'blocking_new_requests', 'in_progress', ?, ?, ?, NULL, ?, ?, NULL)",
      [opId2, credId2, JSON.stringify({ versions: [1], previousStatus: 'active', bindings: [] }), JSON.stringify(['operation_created', 'snapshot_saved', 'credential_status_revoking']), JSON.stringify(['revoke_metadata', 'wait_and_delete_secrets']), now, now]
    );
    env.registry.run("UPDATE ai_credentials SET status = 'revoking' WHERE credential_id = ?", [credId2]);
    const op2 = env.registry.getOperation(opId2);
    const lease2Snapshot = env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease2.leaseId]);
    env.clock.advance(1000); // lease2 expires
    expect(env.leaseManager.listValidLeases(credId2).length).toBe(0);

    const readSpy2 = vi.spyOn(env.secretStore, 'readSecret');
    const rn2 = lp.renew(credId2, lease2);
    expect(rn2.ok).toBe(false);
    expect(rn2.reasonCode).toBe('lease_expired');
    const re2 = lp.lease(credId2);
    expect(re2.ok).toBe(false);
    expect(re2.reasonCode).toBe('credential_revoking');
    expect(env.registry.get('SELECT status, expires_at FROM ai_credential_leases WHERE lease_id = ?', [lease2.leaseId])).toEqual(lease2Snapshot);
    expect(env.leaseManager.listValidLeases(credId2).length).toBe(0);
    expect(env.registry.get("SELECT COUNT(*) AS c FROM ai_credential_leases WHERE credential_id = ?", [credId2]).c).toBe(1);
    expect(env.registry.getCredential(credId2).status).toBe('revoking');
    const op2After = env.registry.getOperation(opId2);
    expect(op2After.phase).toBe('blocking_new_requests');
    expect(op2After.status).toBe('in_progress');
    expect(op2After.updatedAt).toBe(op2.updatedAt);
    expect(env.backend._map.has(acct(credId2, 1))).toBe(true);
    expect(readSpy2).not.toHaveBeenCalled();
    readSpy2.mockRestore();
  });
});

describe('Delete lifecycle and crash recovery (0007 scenarios 1/3/4/5/11/13)', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  it('requires unbind confirmation, deletes immediately with zero leases and is idempotent', async () => {
    env = createEnv();
    await env.service.initialize();
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;

    const needConfirm = await env.service.delete({ credentialId: credId });
    expect(needConfirm.ok).toBe(false);
    expect(needConfirm.reasonCode).toBe('unbind_confirmation_required');
    expect(env.registry.getCredential(credId).status).toBe('active');

    const del = await env.service.delete({ credentialId: credId, unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.status).toBe('deleted');
    expect(env.registry.getCredential(credId).status).toBe('deleted');
    expect(env.registry.getCredential(credId).operationLock).toBeNull();
    expect(env.registry.getBinding('llm:openai', 'llm:openai.chat')).toBeNull();
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    expect(env.registry.getOperation(del.operation.operationId).phase).toBe('completed');

    const again = await env.service.delete({ credentialId: credId, unbindAllConfirmed: true });
    expect(again.ok).toBe(true);
    expect(again.alreadyDeleted).toBe(true);
    // repeated recovery of completed operation is a no-op
    const rec = await env.coordinator.recoverOperation(del.operation.operationId);
    expect(rec.ok).toBe(true);
    expect(rec.alreadyCompleted).toBe(true);
    expect(JSON.stringify(del)).not.toContain(SECRET_A);
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
  });

  it('expired lease does not block delete (expires_at == txNow is expired), active lease does', async () => {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const lease = lp.lease(credId);
    expect(lease.ok).toBe(true);
    env.clock.advance(1000); // exactly expires_at
    const del = await env.service.delete({ credentialId: credId, unbindAllConfirmed: true });
    expect(del.ok).toBe(true);
    expect(del.status).toBe('deleted');
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
  });

  it('delete failure enters delete_pending (never fake success) and resumes idempotently across multiple versions', async () => {
    env = createEnv();
    await env.service.initialize();
    const cred = insertActiveCredential(env, { issuer: 'openai', secret: SECRET_V1, scope: SCOPE });
    const credId = cred.credentialId;
    env.backend._map.set(acct(credId, 2), SECRET_V2);
    env.registry.run('UPDATE ai_credentials SET credential_version = 2, active_secret_version = 2 WHERE credential_id = ?', [credId]);
    env.backend._state.failDeleteKeys.add(acct(credId, 1));

    const del = await env.service.delete({ credentialId: credId, unbindAllConfirmed: true });
    expect(del.ok).toBe(false);
    expect(del.status).toBe('delete_pending');
    expect(env.registry.getCredential(credId).status).toBe('delete_pending');
    expect(env.backend._map.has(acct(credId, 2))).toBe(false); // v2 removed already
    expect(env.backend._map.has(acct(credId, 1))).toBe(true); // v1 failed
    let op = env.registry.getOperation(del.operation.operationId);
    expect(op.phase).toBe('delete_pending');
    expect(op.status).toBe('pending');
    expect(op.completedActions).toContain('secret_version_deleted:v2');
    expect(JSON.stringify(del)).not.toContain(SECRET_V1);
    expect(JSON.stringify(del)).not.toContain(SECRET_V2);
    // Still blocked for new requests and leases.
    expect((await env.service.resolveForUse({ capabilityId: 'llm:openai.chat' })).ok).toBe(false);
    expect(env.leaseManager.acquireLease({ credentialId: credId }).reasonCode).toBe('credential_delete_pending');

    // Restart recovery while still failing stays delete_pending, no duplicate v2 deletion side effects.
    const failRec = await env.coordinator.recoverOperation(del.operation.operationId);
    expect(failRec.ok).toBe(false);
    expect(env.registry.getCredential(credId).status).toBe('delete_pending');
    expect(env.registry.getOperation(del.operation.operationId).phase).toBe('delete_pending');

    // Fix backend and recover: only v1 is deleted, then metadata finalizes.
    env.backend._state.failDeleteKeys.clear();
    const rec = await env.coordinator.recoverOperation(del.operation.operationId);
    expect(rec.ok).toBe(true);
    expect(rec.status).toBe('deleted');
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    expect(env.backend._map.has(acct(credId, 2))).toBe(false);
    op = env.registry.getOperation(del.operation.operationId);
    expect(op.phase).toBe('completed');
    expect(op.status).toBe('completed');
    expect(env.registry.getCredential(credId).status).toBe('deleted');
    expect(env.registry.getCredential(credId).operationLock).toBeNull();
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
  });

  it('crashed secret_deleting resumes per-version deletion without repeating deleted versions', async () => {
    env = createEnv();
    await env.service.initialize();
    const cred = insertActiveCredential(env, { issuer: 'openai', secret: SECRET_V1, scope: SCOPE });
    const credId = cred.credentialId;
    const now = env.clock.iso();
    const opId = 'op_crash_delete_' + credId;
    env.registry.run("UPDATE ai_credentials SET status = 'deleting', operation_lock = 'delete', operation_op_id = ? WHERE credential_id = ?", [opId, credId]);
    env.registry.run(
      "INSERT INTO ai_credential_operations (operation_id, kind, credential_id, source_credential_id, target_credential_version, phase, status, operation_snapshot, completed_actions, pending_actions, last_error, created_at, updated_at, completed_at) VALUES (?, 'delete', ?, NULL, NULL, 'secret_deleting', 'in_progress', ?, ?, ?, NULL, ?, ?, NULL)",
      [opId, credId, JSON.stringify({ versions: [1], previousStatus: 'active', bindings: [] }), JSON.stringify(['operation_created', 'credential_status_deleting', 'leases_drained']), JSON.stringify(['delete_secret:v1']), now, now]
    );
    expect(env.backend._map.has(acct(credId, 1))).toBe(true);
    const rec = await env.coordinator.recoverOperation(opId);
    expect(rec.ok).toBe(true);
    expect(rec.status).toBe('deleted');
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    const op = env.registry.getOperation(opId);
    expect(op.phase).toBe('completed');
    expect(op.completedActions.filter((a) => a === 'secret_version_deleted:v1').length).toBe(1);
  });
});

describe('Revoke lifecycle and crash recovery (0007 scenarios 2/6/7)', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  it('revokes immediately with zero leases, invalidates verification and deletes secrets', async () => {
    env = createEnv();
    await env.service.initialize();
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const v = env.service.recordVerification({ credentialId: credId, capabilityId: 'llm:openai.chat', result: 'passed', model: 'gpt-4o-mini' });
    expect(v.ok).toBe(true);

    const rev = await env.service.revoke({ credentialId: credId });
    expect(rev.ok).toBe(true);
    expect(rev.status).toBe('revoked');
    expect(env.registry.getCredential(credId).status).toBe('revoked');
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    const ver = env.registry.getVerification(v.verification.verificationId);
    expect(ver.invalidatedAt).toBeTruthy();
    expect(ver.invalidatedReason).toBe('credential_revoked');
    expect(env.registry.getOperation(rev.operation.operationId).phase).toBe('completed');
    // No new leases or resolution after revocation.
    expect(env.leaseManager.acquireLease({ credentialId: credId }).reasonCode).toBe('credential_revoked');
    expect((await env.service.resolveForUse({ capabilityId: 'llm:openai.chat' })).ok).toBe(false);

    const again = await env.service.revoke({ credentialId: credId });
    expect(again.ok).toBe(true);
    expect(again.alreadyRevoked).toBe(true);
    // Bindings are retained for display/audit (0007 §3.4) and do not fail consistency.
    expect(env.registry.getBinding('llm:openai', 'llm:openai.chat')).not.toBeNull();
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
  });

  it('waits for in-flight leases, refuses renewals, and deletes only after lease drains', async () => {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const lease = lp.lease(credId);
    expect(lease.ok).toBe(true);

    const rev = await env.service.revoke({ credentialId: credId });
    expect(rev.ok).toBe(true);
    expect(rev.waiting).toBe(true);
    expect(rev.reasonCode).toBe('waiting_for_leases');
    expect(rev.validLeases).toBe(1);
    expect(env.registry.getCredential(credId).status).toBe('revoked');
    expect(env.backend._map.has(acct(credId, 1))).toBe(true);
    expect(lp.renew(credId, lease).reasonCode).toBe('credential_not_renewable');
    expect(lp.lease(credId).reasonCode).toBe('credential_revoked');

    lp.release(lease);
    const rec = await env.coordinator.recoverOperation(rev.operation.operationId);
    expect(rec.ok).toBe(true);
    expect(rec.status).toBe('revoked');
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    expect(env.registry.getOperation(rev.operation.operationId).phase).toBe('completed');
    expect(env.registry.getCredential(credId).status).toBe('revoked');
  });

  it('revoke cleanup failure stays revoked + revoke_pending and resumes idempotently', async () => {
    env = createEnv();
    await env.service.initialize();
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    env.backend._state.failDeleteKeys.add(acct(credId, 1));

    const rev = await env.service.revoke({ credentialId: credId });
    expect(rev.ok).toBe(false);
    expect(rev.status).toBe('revoked');
    expect(env.registry.getCredential(credId).status).toBe('revoked');
    expect(env.backend._map.has(acct(credId, 1))).toBe(true);
    let op = env.registry.getOperation(rev.operation.operationId);
    expect(op.phase).toBe('revoke_pending');
    expect(op.status).toBe('pending');
    // Never returns to active, never acquires a lease.
    expect(env.leaseManager.acquireLease({ credentialId: credId }).reasonCode).toBe('credential_revoked');

    // Recover while still failing: stays revoked/revoke_pending.
    const failRec = await env.coordinator.recoverOperation(rev.operation.operationId);
    expect(failRec.ok).toBe(false);
    expect(env.registry.getCredential(credId).status).toBe('revoked');
    expect(env.registry.getOperation(rev.operation.operationId).phase).toBe('revoke_pending');

    env.backend._state.failDeleteKeys.clear();
    const rec = await env.coordinator.recoverOperation(rev.operation.operationId);
    expect(rec.ok).toBe(true);
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    op = env.registry.getOperation(rev.operation.operationId);
    expect(op.phase).toBe('completed');
    expect(env.registry.getCredential(credId).status).toBe('revoked');
    expect(env.registry.getCredential(credId).operationLock).toBeNull();
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
  });
});

describe('Rotate lifecycle and crash recovery (0007 scenarios 8/9/10)', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  it('rotates atomically, increments version, invalidates verification and removes old version', async () => {
    env = createEnv();
    await env.service.initialize();
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const v = env.service.recordVerification({ credentialId: credId, capabilityId: 'llm:openai.chat', result: 'passed', model: 'gpt-4o-mini' });
    expect(v.ok).toBe(true);

    const rot = await env.service.secretInput({ action: 'rotate', credentialId: credId, newSecret: SECRET_B });
    expect(rot.ok).toBe(true);
    const cred = env.registry.getCredential(credId);
    expect(cred.credentialVersion).toBe(2);
    expect(cred.activeSecretVersion).toBe(2);
    expect(cred.status).toBe('active');
    expect(cred.operationLock).toBeNull();
    expect(env.backend._map.get(acct(credId, 2))).toBe(SECRET_B);
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    expect(env.registry.getVerification(v.verification.verificationId).invalidatedAt).toBeTruthy();
    expect(env.service.consumerStatus('llm:openai').verifiedUsable).toBe(false);
    expect(env.registry.getOperation(rot.operation.operationId).phase).toBe('completed');
    expect(JSON.stringify(rot)).not.toContain(SECRET_B);
    expect(JSON.stringify(rot)).not.toContain(SECRET_A);

    const res = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', context: {} });
    expect(res.ok).toBe(true);
    expect(res.secretValue).toBe(SECRET_B);
    await res.release();
  });

  it('write failure and verification failure clean unactivated version and keep old version active', async () => {
    env = createEnv();
    await env.service.initialize();
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const v = env.service.recordVerification({ credentialId: credId, capabilityId: 'llm:openai.chat', result: 'passed', model: 'gpt-4o-mini' });
    expect(v.ok).toBe(true);

    // persist failure at keytar write
    env.backend._state.persistFalse = true;
    const failedWrite = await env.service.secretInput({ action: 'rotate', credentialId: credId, newSecret: SECRET_B });
    env.backend._state.persistFalse = false;
    expect(failedWrite.ok).toBe(false);
    let cred = env.registry.getCredential(credId);
    expect(cred.credentialVersion).toBe(1);
    expect(cred.activeSecretVersion).toBe(1);
    expect(cred.operationLock).toBeNull();
    expect(env.backend._map.get(acct(credId, 1))).toBe(SECRET_A);
    expect(env.backend._map.has(acct(credId, 2))).toBe(false);
    const failedOpId = env.registry.getActiveOperationForCredential(credId);
    expect(failedOpId).toBeNull();
    const ops1 = env.registry.listOperationsForCredential(credId);
    expect(ops1[ops1.length - 1].phase).toBe('failed');

    // read-back mismatch at verification
    const origRead = env.secretStore.readSecret;
    let tamper = true;
    env.secretStore.readSecret = async function (id, version) {
      const r = await origRead.call(this, id, version);
      if (tamper && id === credId && version === 2) { tamper = false; return { ok: true, value: 'tampered-different-value', account: r.account }; }
      return r;
    };
    const failedVerify = await env.service.secretInput({ action: 'rotate', credentialId: credId, newSecret: SECRET_B });
    env.secretStore.readSecret = origRead;
    expect(failedVerify.ok).toBe(false);
    cred = env.registry.getCredential(credId);
    expect(cred.credentialVersion).toBe(1);
    expect(cred.activeSecretVersion).toBe(1);
    expect(cred.operationLock).toBeNull();
    expect(env.backend._map.get(acct(credId, 1))).toBe(SECRET_A);
    expect(env.backend._map.has(acct(credId, 2))).toBe(false);
    // Verification was not invalidated because switch never happened.
    expect(env.registry.getVerification(v.verification.verificationId).invalidatedAt).toBeNull();
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
  });

  it('waits for old-version valid lease after switching, then cleans old version on recovery', async () => {
    env = createEnv();
    await env.service.initialize();
    const lp = makeIpcEnvLease(env);
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const v = env.service.recordVerification({ credentialId: credId, capabilityId: 'llm:openai.chat', result: 'passed', model: 'gpt-4o-mini' });
    expect(v.ok).toBe(true);
    const leaseV1 = lp.lease(credId);
    expect(leaseV1.credentialVersion).toBe(1);

    const rot = await env.service.secretInput({ action: 'rotate', credentialId: credId, newSecret: SECRET_B });
    expect(rot.ok).toBe(true);
    expect(rot.waiting).toBe(true);
    expect(rot.reasonCode).toBe('waiting_for_leases');
    let cred = env.registry.getCredential(credId);
    expect(cred.credentialVersion).toBe(2);
    expect(cred.activeSecretVersion).toBe(2);
    expect(cred.operationLock).toBeNull();
    expect(env.backend._map.get(acct(credId, 2))).toBe(SECRET_B);
    expect(env.backend._map.get(acct(credId, 1))).toBe(SECRET_A); // protected by valid lease
    expect(env.registry.getVerification(v.verification.verificationId).invalidatedAt).toBeTruthy();
    const opId = rot.operation.operationId;
    expect(env.registry.getOperation(opId).phase).toBe('version_switched');
    expect(lp.renew(credId, leaseV1).reasonCode).toBe('credential_not_renewable');

    // New requests use v2 while old v1 lease drains.
    const res = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', context: {} });
    expect(res.ok).toBe(true);
    expect(res.credentialVersion).toBe(2);
    expect(res.secretValue).toBe(SECRET_B);
    await res.release();

    // Repeated recovery while old lease valid stays waiting, does not delete v1 or duplicate switch.
    const waitingAgain = await env.coordinator.recoverOperation(opId);
    expect(waitingAgain.ok).toBe(true);
    expect(waitingAgain.waiting).toBe(true);
    expect(env.backend._map.has(acct(credId, 1))).toBe(true);

    lp.release(leaseV1);
    const rec = await env.coordinator.recoverOperation(opId);
    expect(rec.ok).toBe(true);
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    expect(env.backend._map.get(acct(credId, 2))).toBe(SECRET_B);
    expect(env.registry.getOperation(opId).phase).toBe('completed');
    cred = env.registry.getCredential(credId);
    expect(cred.credentialVersion).toBe(2);
    expect(cred.activeSecretVersion).toBe(2);
    // Repeated recovery is a no-op.
    const rec2 = await env.coordinator.recoverOperation(opId);
    expect(rec2.ok).toBe(true);
    expect(rec2.alreadyCompleted).toBe(true);
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
  });

  it('old-version cleanup failure enters cleanup_pending without rollback, then resumes', async () => {
    env = createEnv();
    await env.service.initialize();
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    env.backend._state.failDeleteKeys.add(acct(credId, 1));

    const rot = await env.service.secretInput({ action: 'rotate', credentialId: credId, newSecret: SECRET_B });
    expect(rot.ok).toBe(false);
    expect(rot.status).toBe('cleanup_pending');
    let cred = env.registry.getCredential(credId);
    expect(cred.credentialVersion).toBe(2);
    expect(cred.activeSecretVersion).toBe(2);
    expect(cred.status).toBe('active');
    expect(cred.operationLock).toBeNull();
    expect(env.backend._map.get(acct(credId, 2))).toBe(SECRET_B);
    expect(env.backend._map.has(acct(credId, 1))).toBe(true);
    let op = env.registry.getOperation(rot.operation.operationId);
    expect(op.phase).toBe('cleanup_pending');
    expect(op.status).toBe('pending');
    // New requests still use v2.
    const res = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', context: {} });
    expect(res.ok).toBe(true);
    expect(res.secretValue).toBe(SECRET_B);
    await res.release();

    // Retry still failing stays cleanup_pending on v2.
    const failRec = await env.coordinator.recoverOperation(rot.operation.operationId);
    expect(failRec.ok).toBe(false);
    expect(env.registry.getCredential(credId).activeSecretVersion).toBe(2);
    expect(env.registry.getOperation(rot.operation.operationId).phase).toBe('cleanup_pending');

    env.backend._state.failDeleteKeys.clear();
    const rec = await env.coordinator.recoverOperation(rot.operation.operationId);
    expect(rec.ok).toBe(true);
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    expect(env.backend._map.get(acct(credId, 2))).toBe(SECRET_B);
    cred = env.registry.getCredential(credId);
    expect(cred.credentialVersion).toBe(2);
    expect(cred.activeSecretVersion).toBe(2);
    expect(cred.status).toBe('active');
    expect(cred.operationLock).toBeNull();
    op = env.registry.getOperation(rot.operation.operationId);
    expect(op.phase).toBe('completed');
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
  });
});

describe('Explicit migration and new-secret crash recovery', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  const LEGACY = 'sk-legacy-openai-key-0009';

  function seedMigrationOp(env, opts) {
    const o = opts || {};
    const phase = o.phase || 'prepared';
    const capId = o.capabilityId || 'llm:openai.chat';
    const issuer = o.issuer || 'openai';
    const sourceKind = o.sourceKind || 'llm-api-key';
    const sourceProviderId = o.sourceProviderId || null;
    const consumerId = o.consumerId || 'llm:openai';
    const scope = o.scope || SCOPE;
    const opId = env.registry.newId('op_');
    const credId = env.registry.newId('cred_');
    const sourceAccount = sourceKind === 'llm-api-key' ? 'llm-api-key' : 'voice-cred:' + sourceProviderId + ':api-key';
    const snapshot = {
      sourceKind, sourceProviderId, sourceAccount, targetCapabilityId: capId, consumerId: consumerId,
      issuer, label: 'seeded', scope: scope, confirmedProducts: scope.productScope.slice(),
      credentialId: credId, originalBindings: []
    };
    const status = phase === 'compensating' ? 'pending' : 'in_progress';
    const now = env.clock.iso();
    env.registry.run(
      `INSERT INTO ai_credentials
         (credential_id, issuer, label, status, credential_version, active_secret_version,
          scope_revision, scope_fingerprint, scope_json, legacy_origin_json,
          operation_lock, operation_op_id, created_at, updated_at, rotated_at, revoked_at, deleted_at)
       VALUES (?, ?, ?, 'pending_migration', 1, NULL, 0, ?, ?, ?, 'migration', ?, ?, ?, NULL, NULL, NULL)`,
      [credId, issuer, 'seeded', env.registry.computeScopeFingerprint(issuer, scope), JSON.stringify(scope),
        JSON.stringify({ sourceKind, providerId: sourceProviderId, account: sourceAccount }), opId, now, now]
    );
    env.registry.run(
      `INSERT INTO ai_credential_operations
         (operation_id, kind, credential_id, source_credential_id, target_credential_version,
          phase, status, operation_snapshot, completed_actions, pending_actions, last_error,
          created_at, updated_at, completed_at)
       VALUES (?, 'migration', ?, NULL, 1, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [opId, credId, phase, status, JSON.stringify(snapshot), JSON.stringify([]),
        JSON.stringify(['write_target_secret', 'verify_target_secret', 'activate_and_bind']),
        phase === 'compensating' ? JSON.stringify({ code: 'secret_verification_failed' }) : null, now, now]
    );
    if (phase !== 'prepared') env.backend._map.set(acct(credId, 1), o.secret || LEGACY);
    return { opId, credId, snapshot, scope };
  }

  it('adopts legacy slots only on explicit request, retains old slot, and enforces product/scope/isolation', async () => {
    env = createEnv();
    await env.service.initialize();
    env.legacyReader.map.set('llm-api-key', LEGACY);

    // Explicit confirmation is required.
    const noConfirm = await env.service.adoptLegacy({ sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat' });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('product_scope_unconfirmed');

    // Wrong issuer confirmation rejected.
    const wrongProduct = await env.service.adoptLegacy({ sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat', productScopeConfirm: ['openai-realtime-content-tts'] });
    expect(wrongProduct.ok).toBe(false);
    expect(wrongProduct.reasonCode).toBe('product_scope_unconfirmed');

    // Non-pilot and mismatched voice source rejected.
    const nonPilot = await env.service.adoptLegacy({ sourceKind: 'voice-legacy', sourceProviderId: 'openai-gpt', targetCapabilityId: 'tts:aliyun-minimax.content', productScopeConfirm: true });
    expect(nonPilot.ok).toBe(false);
    expect(nonPilot.reasonCode).toBe('capability_not_pilot');
    env.legacyReader.map.set('voice-cred:openai-gpt:api-key', 'voice-legacy-secret-0007');
    const mismatch = await env.service.adoptLegacy({ sourceKind: 'voice-legacy', sourceProviderId: 'openai-gpt', targetCapabilityId: 'tts:google-gemini.content', productScopeConfirm: true });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.reasonCode).toBe('legacy_source_provider_mismatch');

    // No automatic migration happened for any legacy key.
    expect(env.service.listCredentials().length).toBe(0);

    const migrated = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat',
      productScopeConfirm: ['openai-chat-completions'], scope: { accountType: 'payg' }
    });
    expect(migrated.ok).toBe(true);
    expect(migrated.credential.status).toBe('active');
    expect(migrated.credential.credentialVersion).toBe(1);
    expect(migrated.credential.activeSecretVersion).toBe(1);
    expect(migrated.legacyRetained).toBe(true);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(LEGACY); // old slot untouched
    expect(env.backend._map.get(acct(migrated.credentialId, 1))).toBe(LEGACY);
    expect(env.registry.getBinding('llm:openai', 'llm:openai.chat').credentialRef).toEqual({ credentialId: migrated.credentialId, issuer: 'openai' });
    expect(JSON.stringify(migrated)).not.toContain(LEGACY);

    // Idempotent repeat for same source+target returns same credential without duplicating key/cred.
    const again = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key', targetCapabilityId: 'llm:openai.chat',
      productScopeConfirm: ['openai-chat-completions'], scope: { accountType: 'payg' }
    });
    expect(again.ok).toBe(true);
    expect(again.alreadyMigrated).toBe(true);
    expect(again.credentialId).toBe(migrated.credentialId);
    expect(env.service.listCredentials().filter((c) => c.issuer === 'openai').length).toBe(1);

    // Gemini adoption gets an independent credential id and lifecycle (no cross-issuer sharing).
    const geminiAdopt = await env.service.adoptLegacy({
      sourceKind: 'voice-legacy', sourceProviderId: 'google-gemini', targetCapabilityId: 'tts:google-gemini.content',
      productScopeConfirm: true, scope: { accountType: 'payg' }
    });
    // voice-legacy google-gemini has no key yet -> missing, must not fall back to other slots
    expect(geminiAdopt.ok).toBe(false);
    expect(geminiAdopt.reasonCode).toBe('legacy_secret_missing');
    env.legacyReader.map.set('voice-cred:google-gemini:api-key', 'voice-gemini-legacy-0008');
    const geminiOk = await env.service.adoptLegacy({
      sourceKind: 'voice-legacy', sourceProviderId: 'google-gemini', targetCapabilityId: 'tts:google-gemini.content',
      productScopeConfirm: true, scope: { accountType: 'payg' }
    });
    expect(geminiOk.ok).toBe(true);
    expect(geminiOk.credentialId).not.toBe(migrated.credentialId);
    expect(geminiOk.credential.issuer).toBe('google-ai-studio');
    expect(env.backend._map.get(acct(geminiOk.credentialId, 1))).toBe('voice-gemini-legacy-0008');
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
  });

  it('resumes migration after crashes at every persisted phase', async () => {
    const phases = ['prepared', 'secret_written', 'secret_verified', 'metadata_prepared', 'binding_committing'];
    for (const phase of phases) {
      env = createEnv();
      env.legacyReader.map.set('llm-api-key', LEGACY);
      await env.service.initialize();
      const seeded = seedMigrationOp(env, { phase: phase });
      const res = await env.coordinator.recoverOperation(seeded.opId);
      expect(res.ok).toBe(true);
      const cred = env.registry.getCredential(seeded.credId);
      expect(cred.status).toBe('active');
      expect(cred.credentialVersion).toBe(1);
      expect(cred.activeSecretVersion).toBe(1);
      expect(cred.operationLock).toBeNull();
      expect(env.registry.getBinding('llm:openai', 'llm:openai.chat').credentialRef.credentialId).toBe(seeded.credId);
      const op = env.registry.getOperation(seeded.opId);
      expect(op.phase).toBe('completed');
      expect(op.status).toBe('completed');
      expect(env.backend._map.get(acct(seeded.credId, 1))).toBe(LEGACY);
      expect(env.legacyReader.map.get('llm-api-key')).toBe(LEGACY);
      expect((await env.coordinator.validateConsistency()).ok).toBe(true);
      // repeated recovery no-op
      const again = await env.coordinator.recoverOperation(seeded.opId);
      expect(again.ok).toBe(true);
      expect(again.alreadyCompleted).toBe(true);
      env.cleanup(); env = null;
    }
  });

  it('compensates migration on crash in compensating phase and when new-secret value is unrecoverable', async () => {
    env = createEnv();
    env.legacyReader.map.set('llm-api-key', LEGACY);
    await env.service.initialize();
    const seeded = seedMigrationOp(env, { phase: 'compensating' });
    const res = await env.coordinator.recoverOperation(seeded.opId);
    expect(res.ok).toBe(false);
    const cred = env.registry.getCredential(seeded.credId);
    expect(cred.status).toBe('pending_migration');
    expect(cred.operationLock).toBeNull();
    expect(cred.activeSecretVersion).toBeNull();
    expect(env.registry.getBinding('llm:openai', 'llm:openai.chat')).toBeNull();
    expect(env.registry.getOperation(seeded.opId).phase).toBe('failed');
    expect(env.registry.getOperation(seeded.opId).status).toBe('failed');
    expect(env.backend._map.has(acct(seeded.credId, 1))).toBe(false);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(LEGACY);
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
    expect(env.leaseManager.acquireLease({ credentialId: seeded.credId }).reasonCode).toBe('credential_pending_migration');
    env.cleanup(); env = null;

    // new-secret migration crashed before secret write: plaintext is gone -> compensate to failed
    env = createEnv();
    await env.service.initialize();
    const seededNew = seedMigrationOp(env, { phase: 'prepared', sourceKind: 'new-secret', sourceProviderId: null });
    const resNew = await env.coordinator.recoverOperation(seededNew.opId);
    expect(resNew.ok).toBe(false);
    expect(env.registry.getOperation(seededNew.opId).phase).toBe('failed');
    expect(env.registry.getCredential(seededNew.credId).status).toBe('pending_migration');
    expect(env.registry.getCredential(seededNew.credId).operationLock).toBeNull();
    expect(env.registry.getBinding('llm:openai', 'llm:openai.chat')).toBeNull();
    expect(env.backend._map.has(acct(seededNew.credId, 1))).toBe(false);
  });

  it('recoverAllOperations isolates unrelated credentials and validateConsistency detects corruption read-only', async () => {
    env = createEnv();
    env.legacyReader.map.set('llm-api-key', LEGACY);
    await env.service.initialize();
    const good = seedMigrationOp(env, { phase: 'secret_written' });
    // Unrelated pending operation: use a distinct capability/consumer context so
    // the pair is not an ambiguous same-context candidate set (startup recovery
    // now skips ambiguous_pending candidates by design).
    const bad = seedMigrationOp(env, { phase: 'compensating', capabilityId: 'tts:openai-gpt.content', consumerId: 'voice:openai-gpt' });
    const all = await env.coordinator.recoverAllOperations();
    expect(all.ok).toBe(true);
    const byId = new Map(all.results.map((r) => [r.operationId, r]));
    expect(byId.get(good.opId).ok).toBe(true);
    expect(byId.get(bad.opId).ok).toBe(false);
    expect(env.registry.getCredential(good.credId).status).toBe('active');
    expect(env.registry.getCredential(bad.credId).status).toBe('pending_migration');
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);

    // Corrupt: dangling binding + active credential missing keytar secret + stale verification.
    const created = await createOpenAiCred(env, SECRET_B);
    env.registry.run('PRAGMA foreign_keys = OFF');
    env.registry.run(
      'INSERT INTO ai_credential_bindings (consumer_id, capability_id, provider_id, credential_id, issuer, bound_scope_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)',
      ['voice:openai-gpt', 'tts:openai-gpt.content', 'openai-gpt', 'cred_missing_xyz', 'openai', env.clock.iso(), env.clock.iso()]
    );
    env.registry.run('PRAGMA foreign_keys = ON');
    env.backend._map.delete(acct(created.credentialId, 1));
    const check = await env.coordinator.validateConsistency();
    expect(check.ok).toBe(false);
    const codes = check.issues.map((i) => i.code);
    expect(codes).toContain('binding_dangling');
    expect(codes).toContain('active_secret_unreadable');
    // read-only: no silent repairs or deletions occurred
    expect(env.registry.getCredential(created.credentialId).status).toBe('active');
    expect(env.registry.get("SELECT COUNT(*) AS c FROM ai_credential_bindings WHERE credential_id = 'cred_missing_xyz'").c).toBe(1);
  });
});

describe('Startup initialization order and resolver gating', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  it('recovers leases and operations before opening resolver, keeping unrelated credentials usable', async () => {
    env = createEnv();
    const created = await createOpenAiCred(env, SECRET_A);
    const credId = created.credentialId;
    const lease = env.leaseManager.acquireLease({ credentialId: credId, requestKind: 'inflight' });
    expect(lease.ok).toBe(true);
    const del = await env.service.delete({ credentialId: credId, unbindAllConfirmed: true });
    expect(del.waiting).toBe(true);

    // Simulate process death: lease expires while offline.
    env.clock.advance(2000);
    const init = await env.service.initialize();
    expect(init.ok).toBe(true);
    expect(init.leaseRecovery.expired).toBe(1);
    expect(init.recovery.some((r) => r.operationId === del.operation.operationId && r.ok)).toBe(true);
    expect(env.service.isOpen()).toBe(true);
    expect(env.registry.getCredential(credId).status).toBe('deleted');
    expect(env.backend._map.has(acct(credId, 1))).toBe(false);
    expect(env.registry.getOperation(del.operation.operationId).phase).toBe('completed');
    // lease row marked expired by startup lease recovery
    expect(env.registry.get('SELECT status FROM ai_credential_leases WHERE lease_id = ?', [lease.leaseId]).status).toBe('expired');

    // unrelated credential stays usable after startup
    const other = await createOpenAiCred(env, SECRET_B, { capabilityId: 'tts:openai-gpt.content' });
    expect(other.ok).toBe(true);
    const res = await env.service.resolveForUse({ capabilityId: 'tts:openai-gpt.content', context: {} });
    expect(res.ok).toBe(true);
    expect(res.secretValue).toBe(SECRET_B);
    await res.release();
    expect((await env.coordinator.validateConsistency()).ok).toBe(true);
  });

  it('blocks resolver globally on genuine consistency failure until repaired', async () => {
    env = createEnv();
    await env.service.initialize();
    const created = await createOpenAiCred(env, SECRET_A);
    const okRes = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', context: {} });
    expect(okRes.ok).toBe(true);
    await okRes.release();

    env.registry.run('PRAGMA foreign_keys = OFF');
    env.registry.run(
      'INSERT INTO ai_credential_bindings (consumer_id, capability_id, provider_id, credential_id, issuer, bound_scope_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)',
      ['voice:openai-gpt', 'tts:openai-gpt.content', 'openai-gpt', 'cred_missing_dangling', 'openai', env.clock.iso(), env.clock.iso()]
    );
    env.registry.run('PRAGMA foreign_keys = ON');
    const failedInit = await env.service.initialize();
    expect(failedInit.ok).toBe(false);
    expect(failedInit.reasonCode).toBe('consistency_failed');
    expect(env.service.isOpen()).toBe(false);
    expect(env.service.getOpenError()).toBe('consistency_failed');
    expect(failedInit.consistency.issues.some((i) => i.code === 'binding_dangling')).toBe(true);
    const blocked = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', context: {} });
    expect(blocked.ok).toBe(false);
    expect(blocked.reasonCode).toBe('recovery_in_progress');

    // Repair dangling binding only (test-isolated DB); resolver reopens and credential works.
    env.registry.run("DELETE FROM ai_credential_bindings WHERE credential_id = 'cred_missing_dangling'");
    const fixedInit = await env.service.initialize();
    expect(fixedInit.ok).toBe(true);
    expect(env.service.isOpen()).toBe(true);
    const res = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', context: {} });
    expect(res.ok).toBe(true);
    expect(res.secretValue).toBe(SECRET_A);
    await res.release();
  });
});
