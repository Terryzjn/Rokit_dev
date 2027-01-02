'use strict';

// Persistent AI Credential Registry metadata (SQLite only, non-sensitive).
// All schema creation is idempotent and only adds ai_* tables/indexes; existing
// business tables are untouched. Transactions use explicit BEGIN IMMEDIATE and
// callers must inspect UPDATE change counts.

const crypto = require('crypto');

function newId(prefix) {
  return prefix + crypto.randomBytes(12).toString('hex');
}

function nowIso(clock) {
  const v = typeof clock === 'function' ? clock() : Date.now();
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error('invalid clock value');
  return d.toISOString();
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).sort().forEach(function (k) {
      if (value[k] !== undefined) out[k] = canonicalize(value[k]);
    });
    return out;
  }
  return value;
}

function normalizeScope(input) {
  const s = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const region = typeof s.region === 'string' && s.region.trim() ? s.region.trim() : 'global';
  let workspaceId = null;
  if (typeof s.workspaceId === 'string') workspaceId = s.workspaceId.trim() || null;
  else if (s.workspaceId === null || s.workspaceId === undefined) workspaceId = null;
  else workspaceId = String(s.workspaceId);
  const allowedAccountTypes = ['payg', 'subscription', 'enterprise', 'unknown'];
  const accountType = allowedAccountTypes.indexOf(s.accountType) >= 0 ? s.accountType : 'unknown';
  function strList(v) {
    if (!Array.isArray(v)) return [];
    const out = [];
    for (const x of v) {
      const t = typeof x === 'string' ? x.trim() : '';
      if (t && out.indexOf(t) < 0) out.push(t);
    }
    return out.sort();
  }
  let resourceId = null;
  if (typeof s.resourceId === 'string') resourceId = s.resourceId.trim() || null;
  else if (s.resourceId === null || s.resourceId === undefined) resourceId = null;
  else resourceId = String(s.resourceId);
  return {
    region: region,
    workspaceId: workspaceId,
    accountType: accountType,
    resourceId: resourceId,
    productScope: strList(s.productScope),
    apiProducts: strList(s.apiProducts)
  };
}

function normalizeAuthScheme(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function computeScopeFingerprint(issuer, scopeInput, authScheme) {
  const scope = normalizeScope(scopeInput);
  const scheme = normalizeAuthScheme(authScheme);
  const payload = canonicalize({
    issuer: String(issuer || ''),
    region: scope.region,
    workspaceId: scope.workspaceId,
    accountType: scope.accountType,
    resourceId: scope.resourceId || undefined,
    productScope: scope.productScope,
    apiProducts: scope.apiProducts,
    authScheme: scheme || undefined
  });
  return 'sha256:' + crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function rowToCredential(row) {
  if (!row) return null;
  let scope = {};
  let legacyOrigin = null;
  try { scope = JSON.parse(row.scope_json || '{}'); } catch (_e) { scope = {}; }
  try { legacyOrigin = row.legacy_origin_json ? JSON.parse(row.legacy_origin_json) : null; } catch (_e) { legacyOrigin = null; }
  const out = {
    credentialId: row.credential_id,
    issuer: row.issuer,
    label: row.label || '',
    status: row.status,
    credentialVersion: Number(row.credential_version),
    activeSecretVersion: row.active_secret_version === null || row.active_secret_version === undefined ? null : Number(row.active_secret_version),
    scope: scope,
    authScheme: row.auth_scheme || null,
    scopeRevision: Number(row.scope_revision || 0),
    scopeFingerprint: row.scope_fingerprint,
    legacyOrigin: legacyOrigin,
    operationLock: row.operation_lock || null,
    operationOpId: row.operation_op_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    rotatedAt: row.rotated_at || null,
    revokedAt: row.revoked_at || null,
    deletedAt: row.deleted_at || null
  };
  if (out.activeSecretVersion !== null) {
    out.secretRef = {
      backend: 'keytar',
      service: 'Rokit',
      account: 'ai-cred:' + out.credentialId + ':v' + out.activeSecretVersion,
      version: out.activeSecretVersion
    };
  }
  return out;
}

function rowToBinding(row) {
  if (!row) return null;
  let boundScope = null;
  try { boundScope = row.bound_scope_json ? JSON.parse(row.bound_scope_json) : null; } catch (_e) { boundScope = null; }
  return {
    consumerId: row.consumer_id,
    capabilityId: row.capability_id,
    providerId: row.provider_id,
    credentialRef: { credentialId: row.credential_id, issuer: row.issuer },
    boundScope: boundScope,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function rowToVerification(row) {
  if (!row) return null;
  return {
    verificationId: row.verification_id,
    credentialId: row.credential_id,
    credentialVersion: Number(row.credential_version),
    scopeRevision: Number(row.scope_revision || 0),
    scopeFingerprint: row.scope_fingerprint,
    issuer: row.issuer,
    capabilityId: row.capability_id,
    providerId: row.provider_id,
    apiProduct: row.api_product,
    endpointHost: row.endpoint_host,
    region: row.region,
    workspaceId: row.workspace_id === undefined || row.workspace_id === '' ? null : row.workspace_id,
    model: row.model,
    testedAt: row.tested_at,
    result: row.result,
    errorCategory: row.error_category || null,
    rawProviderCode: row.raw_provider_code || null,
    sanitizedReason: row.sanitized_reason || null,
    requestId: row.request_id || null,
    maxAgeDays: Number(row.max_age_days),
    invalidatedAt: row.invalidated_at || null,
    invalidatedReason: row.invalidated_reason || null
  };
}

function rowToOperation(row) {
  if (!row) return null;
  function parse(v, fallback) { try { return v ? JSON.parse(v) : fallback; } catch (_e) { return fallback; } }
  return {
    operationId: row.operation_id,
    kind: row.kind,
    credentialId: row.credential_id,
    sourceCredentialId: row.source_credential_id || null,
    targetCredentialVersion: row.target_credential_version === null || row.target_credential_version === undefined ? null : Number(row.target_credential_version),
    phase: row.phase,
    status: row.status,
    operationSnapshot: parse(row.operation_snapshot, {}),
    completedActions: parse(row.completed_actions, []),
    pendingActions: parse(row.pending_actions, []),
    lastError: parse(row.last_error, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at || null
  };
}

function rowToLease(row) {
  if (!row) return null;
  return {
    leaseId: row.lease_id,
    credentialId: row.credential_id,
    credentialVersion: Number(row.credential_version),
    processInstanceId: row.process_instance_id,
    acquiredAt: row.acquired_at,
    expiresAt: row.expires_at,
    status: row.status,
    releasedAt: row.released_at || null,
    requestKind: row.request_kind || null
  };
}

function createRegistry(options) {
  const o = options || {};
  const store = o.store;
  const clock = typeof o.now === 'function' ? o.now : function () { return Date.now(); };
  const available = !!(store && store.mode === 'sqlite' && store.db && typeof store.exec === 'function');

  const registry = {
    available: available,
    store: store,
    clock: clock,
    nowIso: function () { return nowIso(clock); },
    newId: newId,
    computeScopeFingerprint: computeScopeFingerprint,
    normalizeScope: normalizeScope,
    normalizeAuthScheme: normalizeAuthScheme,
    init: function () {},
    run: function (sql, args) { return store.run(sql, args || []); },
    get: function (sql, args) { return store.get(sql, args || []); },
    all: function (sql, args) { return store.all(sql, args || []); },
    exec: function (sql) { return store.exec(sql); }
  };

  if (!available) {
    registry.tx = function () { throw Object.assign(new Error('AI credential registry unavailable: SQLite storage is not active'), { code: 'registry_unavailable' }); };
    return registry;
  }

  registry.init = function () {
    const db = store;
    try { db.exec('PRAGMA busy_timeout = 5000;'); } catch (_e) {}
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_credentials (
        credential_id TEXT PRIMARY KEY,
        issuer TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('pending_migration','active','revoking','revoked','deleting','delete_pending','deleted')),
        credential_version INTEGER NOT NULL,
        active_secret_version INTEGER NULL,
        scope_revision INTEGER NOT NULL DEFAULT 0,
        scope_fingerprint TEXT NOT NULL,
        scope_json TEXT NOT NULL,
        auth_scheme TEXT NULL,
        legacy_origin_json TEXT NULL,
        operation_lock TEXT NULL,
        operation_op_id TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        rotated_at TEXT NULL,
        revoked_at TEXT NULL,
        deleted_at TEXT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_credential_bindings (
        consumer_id TEXT NOT NULL,
        capability_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        credential_id TEXT NOT NULL,
        issuer TEXT NOT NULL,
        bound_scope_json TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (consumer_id, capability_id),
        FOREIGN KEY (credential_id) REFERENCES ai_credentials(credential_id)
      );
      CREATE TABLE IF NOT EXISTS ai_credential_verifications (
        verification_id TEXT PRIMARY KEY,
        credential_id TEXT NOT NULL,
        credential_version INTEGER NOT NULL,
        scope_revision INTEGER NOT NULL DEFAULT 0,
        scope_fingerprint TEXT NOT NULL,
        issuer TEXT NOT NULL,
        capability_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        api_product TEXT NOT NULL,
        endpoint_host TEXT NOT NULL,
        region TEXT NOT NULL,
        workspace_id TEXT NULL,
        model TEXT NOT NULL,
        tested_at TEXT NOT NULL,
        result TEXT NOT NULL CHECK (result IN ('passed','failed')),
        error_category TEXT NULL,
        raw_provider_code TEXT NULL,
        sanitized_reason TEXT NULL,
        request_id TEXT NULL,
        max_age_days INTEGER NOT NULL,
        invalidated_at TEXT NULL,
        invalidated_reason TEXT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (credential_id) REFERENCES ai_credentials(credential_id)
      );
      CREATE TABLE IF NOT EXISTS ai_credential_operations (
        operation_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('migration','delete','revoke','rotate')),
        credential_id TEXT NOT NULL,
        source_credential_id TEXT NULL,
        target_credential_version INTEGER NULL,
        phase TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('in_progress','pending','completed','failed')),
        operation_snapshot TEXT NOT NULL,
        completed_actions TEXT NOT NULL,
        pending_actions TEXT NOT NULL,
        last_error TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT NULL,
        FOREIGN KEY (credential_id) REFERENCES ai_credentials(credential_id)
      );
      CREATE TABLE IF NOT EXISTS ai_credential_leases (
        lease_id TEXT PRIMARY KEY,
        credential_id TEXT NOT NULL,
        credential_version INTEGER NOT NULL,
        process_instance_id TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active','released','expired','orphaned')),
        released_at TEXT NULL,
        request_kind TEXT NULL,
        FOREIGN KEY (credential_id) REFERENCES ai_credentials(credential_id)
      );
      CREATE TABLE IF NOT EXISTS ai_process_instances (
        process_instance_id TEXT PRIMARY KEY,
        pid INTEGER NULL,
        started_at TEXT NOT NULL,
        last_heartbeat_at TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('running','stopped','unknown'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_credential_operations_active_per_cred
        ON ai_credential_operations (credential_id) WHERE status IN ('in_progress','pending');
      CREATE INDEX IF NOT EXISTS idx_ai_credential_operations_recovery
        ON ai_credential_operations (status, kind, created_at);
      CREATE INDEX IF NOT EXISTS idx_ai_credential_leases_cred_status_exp
        ON ai_credential_leases (credential_id, status, expires_at);
      CREATE INDEX IF NOT EXISTS idx_ai_credential_leases_status_exp
        ON ai_credential_leases (status, expires_at);
      CREATE INDEX IF NOT EXISTS idx_ai_credential_bindings_cred
        ON ai_credential_bindings (credential_id);
      CREATE INDEX IF NOT EXISTS idx_ai_credential_verifications_cred
        ON ai_credential_verifications (credential_id, credential_version, capability_id);
    `);
    let credentialColumns = [];
    try { credentialColumns = store.all('PRAGMA table_info(ai_credentials)') || []; } catch (_e) { credentialColumns = []; }
    if (!credentialColumns.some(function (c) { return c && c.name === 'auth_scheme'; })) {
      db.exec('ALTER TABLE ai_credentials ADD COLUMN auth_scheme TEXT NULL;');
    }
    registry.run('INSERT OR IGNORE INTO ai_process_instances (process_instance_id, pid, started_at, last_heartbeat_at, state) VALUES (?, ?, ?, ?, ?)',
      ['__registry_init__', null, nowIso(clock), nowIso(clock), 'stopped']);
    try { registry.run('DELETE FROM ai_process_instances WHERE process_instance_id = ?', ['__registry_init__']); } catch (_e) {}
    return registry;
  };

  // Explicit BEGIN IMMEDIATE transaction. txNow is captured after the write lock is acquired.
  registry.tx = function (fn) {
    let began = false;
    try {
      store.exec('BEGIN IMMEDIATE');
      began = true;
    } catch (e) {
      throw Object.assign(new Error('coordination_unavailable'), { code: 'coordination_unavailable', cause: e });
    }
    const txNow = nowIso(clock);
    const tx = {
      now: txNow,
      run: function (sql, args) { return store.run(sql, args || []); },
      get: function (sql, args) { return store.get(sql, args || []); },
      all: function (sql, args) { return store.all(sql, args || []); },
      changed: function (res) { return res && Number(res.changes) > 0; },
      changes: function (res) { return res && res.changes !== undefined && res.changes !== null ? Number(res.changes) : 0; }
    };
    let result;
    try {
      result = fn(tx);
    } catch (e) {
      if (began) { try { store.exec('ROLLBACK'); } catch (_e2) {} }
      throw e;
    }
    try {
      store.exec('COMMIT');
    } catch (e) {
      try { store.exec('ROLLBACK'); } catch (_e2) {}
      throw Object.assign(new Error('coordination_unavailable'), { code: 'coordination_unavailable', cause: e });
    }
    return result;
  };

  registry.getCredential = function (credentialId) {
    return rowToCredential(store.get('SELECT * FROM ai_credentials WHERE credential_id = ?', [String(credentialId || '')]));
  };

  registry.listCredentials = function (filter) {
    const f = filter || {};
    let sql = 'SELECT * FROM ai_credentials WHERE 1=1';
    const args = [];
    if (f.issuer) { sql += ' AND issuer = ?'; args.push(f.issuer); }
    if (f.status) { sql += ' AND status = ?'; args.push(f.status); }
    sql += ' ORDER BY created_at ASC';
    return store.all(sql, args).map(rowToCredential);
  };

  registry.insertCredential = function (input) {
    const scope = normalizeScope(input.scope);
    const authScheme = normalizeAuthScheme(input.authScheme);
    const fingerprint = computeScopeFingerprint(input.issuer, scope, authScheme);
    const ts = nowIso(clock);
    const id = input.credentialId || newId('cred_');
    const credentialVersion = Number.isInteger(input.credentialVersion) ? input.credentialVersion : 1;
    const activeSecretVersion = input.activeSecretVersion === undefined ? null : input.activeSecretVersion;
    store.run(`
      INSERT INTO ai_credentials
        (credential_id, issuer, label, status, credential_version, active_secret_version,
         scope_revision, scope_fingerprint, scope_json, auth_scheme, legacy_origin_json,
         operation_lock, operation_op_id, created_at, updated_at, rotated_at, revoked_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, NULL, NULL)
    `, [
      id, input.issuer, input.label || '', input.status || 'pending_migration', credentialVersion,
      activeSecretVersion, input.scopeRevision || 0, fingerprint, JSON.stringify(scope), authScheme,
      input.legacyOrigin ? JSON.stringify(input.legacyOrigin) : null, ts, ts
    ]);
    return registry.getCredential(id);
  };

  registry.updateCredentialAuthScheme = function (credentialId, authScheme) {
    const scheme = normalizeAuthScheme(authScheme);
    const ts = nowIso(clock);
    store.run('UPDATE ai_credentials SET auth_scheme = ?, updated_at = ? WHERE credential_id = ?', [scheme, ts, String(credentialId || '')]);
    return registry.getCredential(credentialId);
  };

  registry.bindConsumer = function (input) {
    const ts = nowIso(clock);
    const existing = registry.getBinding(input.consumerId, input.capabilityId);
    store.run(`
      INSERT INTO ai_credential_bindings
        (consumer_id, capability_id, provider_id, credential_id, issuer, bound_scope_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(consumer_id, capability_id) DO UPDATE SET
        provider_id = excluded.provider_id,
        credential_id = excluded.credential_id,
        issuer = excluded.issuer,
        bound_scope_json = excluded.bound_scope_json,
        updated_at = excluded.updated_at
    `, [
      input.consumerId, input.capabilityId, input.providerId, input.credentialId, input.issuer,
      input.boundScope ? JSON.stringify(input.boundScope) : null, existing ? existing.createdAt : ts, ts
    ]);
    return registry.getBinding(input.consumerId, input.capabilityId);
  };

  registry.getBinding = function (consumerId, capabilityId) {
    return rowToBinding(store.get(
      'SELECT * FROM ai_credential_bindings WHERE consumer_id = ? AND capability_id = ?',
      [String(consumerId || ''), String(capabilityId || '')]
    ));
  };

  registry.getBindingsForConsumer = function (consumerId) {
    return store.all('SELECT * FROM ai_credential_bindings WHERE consumer_id = ?', [String(consumerId || '')]).map(rowToBinding);
  };

  registry.listBindings = function (filter) {
    const f = filter || {};
    let sql = 'SELECT * FROM ai_credential_bindings WHERE 1=1';
    const args = [];
    if (f.credentialId) { sql += ' AND credential_id = ?'; args.push(f.credentialId); }
    if (f.capabilityId) { sql += ' AND capability_id = ?'; args.push(f.capabilityId); }
    if (f.providerId) { sql += ' AND provider_id = ?'; args.push(f.providerId); }
    sql += ' ORDER BY consumer_id ASC';
    return store.all(sql, args).map(rowToBinding);
  };

  registry.removeBinding = function (consumerId, capabilityId) {
    const res = store.run('DELETE FROM ai_credential_bindings WHERE consumer_id = ? AND capability_id = ?', [String(consumerId || ''), String(capabilityId || '')]);
    return Number(res && res.changes) || 0;
  };

  registry.removeBindingsForCredential = function (credentialId) {
    const res = store.run('DELETE FROM ai_credential_bindings WHERE credential_id = ?', [String(credentialId || '')]);
    return Number(res && res.changes) || 0;
  };

  registry.addVerification = function (v) {
    const ts = nowIso(clock);
    const id = v.verificationId || newId('ver_');
    store.run(`
      INSERT INTO ai_credential_verifications
        (verification_id, credential_id, credential_version, scope_revision, scope_fingerprint,
         issuer, capability_id, provider_id, api_product, endpoint_host, region, workspace_id,
         model, tested_at, result, error_category, raw_provider_code, sanitized_reason, request_id,
         max_age_days, invalidated_at, invalidated_reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      id, v.credentialId, v.credentialVersion, v.scopeRevision || 0, v.scopeFingerprint || '',
      v.issuer, v.capabilityId, v.providerId, v.apiProduct, v.endpointHost || '', v.region || 'global',
      v.workspaceId === undefined ? null : v.workspaceId, v.model || '', v.testedAt || ts, v.result,
      v.errorCategory || null, v.rawProviderCode || null, v.sanitizedReason || null, v.requestId || null,
      Number.isInteger(v.maxAgeDays) ? v.maxAgeDays : 30, null, null, ts
    ]);
    return registry.getVerification(id);
  };

  registry.getVerification = function (verificationId) {
    return rowToVerification(store.get('SELECT * FROM ai_credential_verifications WHERE verification_id = ?', [String(verificationId || '')]));
  };

  registry.listVerifications = function (credentialId, opts) {
    const o2 = opts || {};
    let sql = 'SELECT * FROM ai_credential_verifications WHERE credential_id = ?';
    const args = [String(credentialId || '')];
    if (o2.capabilityId) { sql += ' AND capability_id = ?'; args.push(o2.capabilityId); }
    sql += ' ORDER BY tested_at DESC, created_at DESC';
    return store.all(sql, args).map(rowToVerification);
  };

  registry.invalidateVerifications = function (credentialId, reason, opts) {
    const o2 = opts || {};
    const ts = nowIso(clock);
    let sql = 'UPDATE ai_credential_verifications SET invalidated_at = ?, invalidated_reason = ? WHERE credential_id = ? AND invalidated_at IS NULL';
    const args = [ts, reason, String(credentialId || '')];
    if (Number.isInteger(o2.credentialVersion)) { sql += ' AND credential_version = ?'; args.push(o2.credentialVersion); }
    const res = store.run(sql, args);
    return Number(res && res.changes) || 0;
  };

  registry.getOperation = function (operationId) {
    return rowToOperation(store.get('SELECT * FROM ai_credential_operations WHERE operation_id = ?', [String(operationId || '')]));
  };

  registry.getActiveOperationForCredential = function (credentialId) {
    return rowToOperation(store.get(
      "SELECT * FROM ai_credential_operations WHERE credential_id = ? AND status IN ('in_progress','pending') ORDER BY created_at ASC LIMIT 1",
      [String(credentialId || '')]
    ));
  };

  registry.listOperationsForCredential = function (credentialId) {
    return store.all('SELECT * FROM ai_credential_operations WHERE credential_id = ? ORDER BY created_at ASC', [String(credentialId || '')]).map(rowToOperation);
  };

  registry.listRecoverableOperations = function () {
    return store.all(
      "SELECT * FROM ai_credential_operations WHERE status IN ('in_progress','pending','failed') OR phase != 'completed' ORDER BY created_at ASC"
    ).map(rowToOperation);
  };

  registry.insertOperation = function (op) {
    const ts = nowIso(clock);
    store.run(`
      INSERT INTO ai_credential_operations
        (operation_id, kind, credential_id, source_credential_id, target_credential_version,
         phase, status, operation_snapshot, completed_actions, pending_actions, last_error,
         created_at, updated_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
    `, [
      op.operationId || newId('op_'), op.kind, op.credentialId, op.sourceCredentialId || null,
      op.targetCredentialVersion === undefined ? null : op.targetCredentialVersion,
      op.phase, op.status, JSON.stringify(op.operationSnapshot || {}),
      JSON.stringify(op.completedActions || []), JSON.stringify(op.pendingActions || []),
      ts, ts, op.status === 'completed' ? ts : null
    ]);
    return registry.getOperation(op.operationId);
  };

  registry.updateOperation = function (operationId, patch) {
    const cur = registry.getOperation(operationId);
    if (!cur) return null;
    const ts = patch.updatedAt || nowIso(clock);
    const phase = patch.phase !== undefined ? patch.phase : cur.phase;
    const status = patch.status !== undefined ? patch.status : cur.status;
    const completedAt = phase === 'completed' ? (cur.completedAt || patch.completedAt || ts) : null;
    store.run(`
      UPDATE ai_credential_operations
      SET phase = ?, status = ?, operation_snapshot = ?, completed_actions = ?, pending_actions = ?,
          last_error = ?, updated_at = ?, completed_at = ?
      WHERE operation_id = ?
    `, [
      phase, status,
      JSON.stringify(patch.operationSnapshot !== undefined ? patch.operationSnapshot : cur.operationSnapshot),
      JSON.stringify(patch.completedActions !== undefined ? patch.completedActions : cur.completedActions),
      JSON.stringify(patch.pendingActions !== undefined ? patch.pendingActions : cur.pendingActions),
      patch.lastError !== undefined ? (patch.lastError ? JSON.stringify(patch.lastError) : null) : (cur.lastError ? JSON.stringify(cur.lastError) : null),
      ts, completedAt, operationId
    ]);
    return registry.getOperation(operationId);
  };

  registry.getLease = function (leaseId) {
    return rowToLease(store.get('SELECT * FROM ai_credential_leases WHERE lease_id = ?', [String(leaseId || '')]));
  };

  registry.getProcessInstance = function (processInstanceId) {
    return store.get('SELECT * FROM ai_process_instances WHERE process_instance_id = ?', [String(processInstanceId || '')]) || null;
  };

  registry.registerProcessInstance = function (processInstanceId, pid) {
    const ts = nowIso(clock);
    store.run(`
      INSERT INTO ai_process_instances (process_instance_id, pid, started_at, last_heartbeat_at, state)
      VALUES (?, ?, ?, ?, 'running')
      ON CONFLICT(process_instance_id) DO UPDATE SET
        pid = excluded.pid, last_heartbeat_at = excluded.last_heartbeat_at, state = 'running'
    `, [processInstanceId, Number.isInteger(pid) ? pid : null, ts, ts]);
    return registry.getProcessInstance(processInstanceId);
  };

  registry.init();
  return registry;
}

module.exports = {
  createRegistry: createRegistry,
  normalizeScope: normalizeScope,
  normalizeAuthScheme: normalizeAuthScheme,
  computeScopeFingerprint: computeScopeFingerprint,
  canonicalize: canonicalize,
  nowIso: nowIso,
  newId: newId,
  rowToCredential: rowToCredential,
  rowToOperation: rowToOperation,
  rowToLease: rowToLease
};
