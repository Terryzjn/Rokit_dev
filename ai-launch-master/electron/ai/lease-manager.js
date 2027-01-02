'use strict';

// Persistent request leases for AI Credentials.
// Effective lease predicate (all paths): status='active' AND expires_at > txNow.
// Lease acquisition, renewal and delete/revoke checks share SQLite BEGIN IMMEDIATE.

const DEFAULT_LEASE_TTL_MS = 120000;
const REQUEST_TIMEOUT_RESERVE_RATIO = 0.1;
const REQUEST_TIMEOUT_RESERVE_CAP_MS = 10000;

// Derive a request timeout that always fits inside the lease budget with a
// safety reserve, so a protected request cannot outlive its lease. The budget
// is based on the remaining lifetime (expiresAt - now), so a request that
// starts late gets a shorter timeout. Invalid, missing, expired or
// insufficient leases fail closed by returning 0 instead of falling back to
// an unbounded request timeout. nowMs is injectable for deterministic tests.
function computeLeaseBoundedTimeoutMs(lease, requestedTimeoutMs, fallbackTimeoutMs, nowMs) {
  const fallback = typeof fallbackTimeoutMs === 'number' && fallbackTimeoutMs > 0 ? fallbackTimeoutMs : 0;
  const requested = typeof requestedTimeoutMs === 'number' && requestedTimeoutMs > 0 ? requestedTimeoutMs : fallback;
  if (!requested) return 0;
  const acquired = lease ? Date.parse(lease.acquiredAt) : NaN;
  const expires = lease ? Date.parse(lease.expiresAt) : NaN;
  if (!Number.isFinite(acquired) || !Number.isFinite(expires) || expires <= acquired) return 0;
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  if (!Number.isFinite(now)) return 0;
  const rawRemaining = expires - now;
  if (rawRemaining <= 0) return 0;
  const ttl = expires - acquired;
  const remaining = Math.min(rawRemaining, ttl);
  const reserve = Math.min(Math.floor(ttl * REQUEST_TIMEOUT_RESERVE_RATIO), REQUEST_TIMEOUT_RESERVE_CAP_MS);
  const budget = Math.floor(remaining - reserve);
  if (budget <= 0) return 0;
  return Math.min(requested, budget);
}

function abort(code, extra) {
  const err = new Error(code);
  err.code = code;
  err.aiAbort = true;
  if (extra) Object.assign(err, extra);
  return err;
}

function statusReason(status) {
  switch (status) {
    case 'pending_migration': return 'credential_pending_migration';
    case 'active': return 'credential_active';
    case 'revoking': return 'credential_revoking';
    case 'revoked': return 'credential_revoked';
    case 'deleting': return 'credential_deleting';
    case 'delete_pending': return 'credential_delete_pending';
    case 'deleted': return 'credential_deleted';
    default: return 'credential_unavailable';
  }
}

function createLeaseManager(options) {
  const o = options || {};
  const registry = o.registry;
  const processInstanceId = o.processInstanceId;
  const ttlMs = Number.isInteger(o.ttlMs) && o.ttlMs > 0 ? o.ttlMs : DEFAULT_LEASE_TTL_MS;

  function blockingOperationInTx(tx, credentialId) {
    return tx.get(
      "SELECT operation_id FROM ai_credential_operations WHERE credential_id = ? AND kind IN ('delete','revoke') AND status IN ('in_progress','pending','failed') LIMIT 1",
      [credentialId]
    ) || null;
  }

  function countValidLeasesInTx(tx, credentialId, txNow, credentialVersion) {
    const args = [credentialId, txNow];
    let sql = "SELECT COUNT(*) AS c FROM ai_credential_leases WHERE credential_id = ? AND status = 'active' AND expires_at > ?";
    if (Number.isInteger(credentialVersion)) { sql += ' AND credential_version = ?'; args.push(credentialVersion); }
    const row = tx.get(sql, args);
    return row ? Number(row.c) : 0;
  }

  function acquireLease(input) {
    const inp = input || {};
    const credentialId = String(inp.credentialId || '');
    const requestKind = typeof inp.requestKind === 'string' && inp.requestKind ? inp.requestKind.slice(0, 64) : null;
    const instance = inp.processInstanceId || processInstanceId;
    try {
      return registry.tx(function (tx) {
        const cred = tx.get('SELECT credential_id, status, active_secret_version FROM ai_credentials WHERE credential_id = ?', [credentialId]);
        if (!cred) throw abort('credential_not_found');
        if (cred.status !== 'active') throw abort(statusReason(cred.status));
        if (cred.active_secret_version === null || cred.active_secret_version === undefined) throw abort('credential_no_active_secret');
        const blocking = blockingOperationInTx(tx, credentialId);
        if (blocking) throw abort('lifecycle_operation_in_progress');
        const leaseId = registry.newId('lease_');
        const expiresAt = new Date(Date.parse(tx.now) + (Number.isInteger(inp.ttlMs) && inp.ttlMs > 0 ? inp.ttlMs : ttlMs)).toISOString();
        tx.run(`
          INSERT INTO ai_credential_leases
            (lease_id, credential_id, credential_version, process_instance_id, acquired_at, expires_at, status, released_at, request_kind)
          VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, ?)
        `, [leaseId, credentialId, Number(cred.active_secret_version), instance, tx.now, expiresAt, requestKind]);
        return {
          ok: true,
          leaseId: leaseId,
          credentialId: credentialId,
          credentialVersion: Number(cred.active_secret_version),
          processInstanceId: instance,
          acquiredAt: tx.now,
          expiresAt: expiresAt,
          status: 'active'
        };
      });
    } catch (e) {
      if (e && e.aiAbort) return { ok: false, reason: e.code, reasonCode: e.code };
      if (e && e.code === 'coordination_unavailable') return { ok: false, reason: 'coordination_unavailable', reasonCode: 'coordination_unavailable' };
      return { ok: false, reason: 'coordination_unavailable', reasonCode: 'coordination_unavailable' };
    }
  }

  function renewLease(input) {
    const inp = input || {};
    const leaseId = String(inp.leaseId || '');
    const credentialId = String(inp.credentialId || '');
    const credentialVersion = Number(inp.credentialVersion);
    const instance = inp.processInstanceId || processInstanceId;
    const ttl = Number.isInteger(inp.ttlMs) && inp.ttlMs > 0 ? inp.ttlMs : ttlMs;
    try {
      return registry.tx(function (tx) {
        const txNow = tx.now;
        const lease = tx.get('SELECT * FROM ai_credential_leases WHERE lease_id = ?', [leaseId]);
        if (!lease) throw abort('lease_not_found');
        if (lease.credential_id !== credentialId || Number(lease.credential_version) !== credentialVersion || lease.process_instance_id !== instance) {
          throw abort('lease_context_mismatch');
        }
        if (lease.status !== 'active') throw abort('lease_not_active');
        if (!(lease.expires_at > txNow)) throw abort('lease_expired');
        const cred = tx.get('SELECT credential_id, status, active_secret_version FROM ai_credentials WHERE credential_id = ?', [credentialId]);
        if (!cred || cred.status !== 'active' ||
            cred.active_secret_version === null || Number(cred.active_secret_version) !== credentialVersion ||
            blockingOperationInTx(tx, credentialId)) {
          throw abort('credential_not_renewable');
        }
        const newExpiresAt = new Date(Date.parse(txNow) + ttl).toISOString();
        const res = tx.run(`
          UPDATE ai_credential_leases
          SET expires_at = ?
          WHERE lease_id = ?
            AND credential_id = ?
            AND credential_version = ?
            AND status = 'active'
            AND process_instance_id = ?
            AND expires_at > ?
        `, [newExpiresAt, leaseId, credentialId, credentialVersion, instance, txNow]);
        if (Number(res && res.changes) !== 1) throw abort('lease_expired');
        return {
          ok: true,
          leaseId: leaseId,
          credentialId: credentialId,
          credentialVersion: credentialVersion,
          expiresAt: newExpiresAt,
          renewedAt: txNow
        };
      });
    } catch (e) {
      if (e && e.aiAbort) return { ok: false, reason: e.code, reasonCode: e.code };
      if (e && e.code === 'coordination_unavailable') return { ok: false, reason: 'coordination_unavailable', reasonCode: 'coordination_unavailable' };
      return { ok: false, reason: 'coordination_unavailable', reasonCode: 'coordination_unavailable' };
    }
  }

  function releaseLease(input) {
    const inp = input || {};
    const leaseId = String(inp.leaseId || '');
    const instance = inp.processInstanceId || processInstanceId;
    try {
      const ts = registry.nowIso();
      registry.run(`
        UPDATE ai_credential_leases
        SET status = 'released', released_at = ?
        WHERE lease_id = ? AND status = 'active' AND process_instance_id = ?
      `, [ts, leaseId, instance]);
      return { ok: true };
    } catch (_e) {
      return { ok: false, reason: 'coordination_unavailable' };
    }
  }

  function recoverLeases(input) {
    const inp = input || {};
    const current = inp.processInstanceId || processInstanceId;
    const confirmedDead = Array.isArray(inp.confirmedDeadInstanceIds) ? inp.confirmedDeadInstanceIds : [];
    return registry.tx(function (tx) {
      const txNow = tx.now;
      tx.run(`
        INSERT INTO ai_process_instances (process_instance_id, pid, started_at, last_heartbeat_at, state)
        VALUES (?, ?, ?, ?, 'running')
        ON CONFLICT(process_instance_id) DO UPDATE SET
          pid = excluded.pid, last_heartbeat_at = excluded.last_heartbeat_at, state = 'running'
      `, [current, Number.isInteger(inp.pid) ? inp.pid : null, txNow, txNow]);
      const expiredRes = tx.run(
        "UPDATE ai_credential_leases SET status = 'expired', released_at = COALESCE(released_at, ?) WHERE status = 'active' AND expires_at <= ?",
        [txNow, txNow]
      );
      const expired = Number(expiredRes && expiredRes.changes) || 0;
      let orphaned = 0;
      for (const oldId of confirmedDead) {
        if (!oldId || oldId === current) continue;
        const r = tx.run(
          "UPDATE ai_credential_leases SET status = 'orphaned', released_at = COALESCE(released_at, ?) WHERE status = 'active' AND process_instance_id = ?",
          [txNow, oldId]
        );
        orphaned += Number(r && r.changes) || 0;
        tx.run("UPDATE ai_process_instances SET state = 'stopped', last_heartbeat_at = ? WHERE process_instance_id = ?", [txNow, oldId]);
      }
      return { ok: true, expired: expired, orphaned: orphaned, txNow: txNow };
    });
  }

  function listValidLeases(credentialId, txNow) {
    return registry.all(
      "SELECT * FROM ai_credential_leases WHERE credential_id = ? AND status = 'active' AND expires_at > ? ORDER BY acquired_at ASC",
      [String(credentialId || ''), txNow || registry.nowIso()]
    );
  }

  return {
    ttlMs: ttlMs,
    processInstanceId: processInstanceId,
    acquireLease: acquireLease,
    renewLease: renewLease,
    releaseLease: releaseLease,
    recoverLeases: recoverLeases,
    listValidLeases: listValidLeases,
    countValidLeasesInTx: countValidLeasesInTx,
    blockingOperationInTx: blockingOperationInTx,
    statusReason: statusReason,
    DEFAULT_LEASE_TTL_MS: DEFAULT_LEASE_TTL_MS
  };
}

module.exports = {
  createLeaseManager: createLeaseManager,
  DEFAULT_LEASE_TTL_MS: DEFAULT_LEASE_TTL_MS,
  statusReason: statusReason,
  computeLeaseBoundedTimeoutMs: computeLeaseBoundedTimeoutMs
};
