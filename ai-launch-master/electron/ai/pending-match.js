'use strict';

// Shared main-process pending-operation ownership, confirmation, security gate
// and matching rules. Used by the Service summary / explicit recovery, by the
// Coordinator legacy adoption / recovery gates and by startup auto-recovery so
// every path applies the same authoritative rules. Never contains or returns
// secret material.

const RECOVERABLE_PHASES = {
  migration: ['prepared', 'secret_written', 'secret_verified', 'metadata_prepared', 'binding_committing', 'compensating'],
  delete: ['prepared', 'blocking_new_requests', 'waiting_for_leases', 'delete_pending', 'secret_deleting', 'metadata_finalizing'],
  revoke: ['prepared', 'blocking_new_requests', 'revoked', 'revoke_pending', 'secret_deleting', 'metadata_finalizing'],
  rotate: ['prepared', 'new_secret_written', 'new_secret_verified', 'version_switching', 'version_switched', 'old_secret_deleting', 'cleanup_pending']
};

// Strict migration source whitelist. Missing, empty, unknown, non-string or
// loosely formatted values are never inferred as a known source.
const MIGRATION_SOURCE_KINDS = Object.freeze({
  'new-secret': 'createWithSecret',
  'llm-api-key': 'adoptLegacy',
  'voice-legacy': 'adoptLegacy'
});

function hasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isValidSourceKind(raw) {
  return typeof raw === 'string' && hasOwn(MIGRATION_SOURCE_KINDS, raw);
}

function operationTypeFor(op) {
  if (!op) return null;
  if (op.kind === 'migration') {
    const snap = isPlainObject(op.operationSnapshot) ? op.operationSnapshot : {};
    if (!isValidSourceKind(snap.sourceKind)) return null;
    return MIGRATION_SOURCE_KINDS[snap.sourceKind];
  }
  if (op.kind === 'rotate' || op.kind === 'revoke' || op.kind === 'delete') return op.kind;
  return null;
}

// Single authoritative persisted confirmation decision for migration operations.
// The durable snapshot must carry a valid non-empty confirmedProducts list of
// non-empty unique strings (and the capability apiProduct when known); when the
// explicit migrationConfirmed marker is present it must be strictly true.
// Older snapshots written by the same main-process validation may carry only a
// valid confirmedProducts list and remain accepted. Any missing, malformed,
// false or forged evidence fails closed.
function migrationConfirmationPersisted(snapshot, capability) {
  if (!isPlainObject(snapshot)) return false;
  if (hasOwn(snapshot, 'migrationConfirmed') && snapshot.migrationConfirmed !== true) return false;
  const rawList = snapshot.confirmedProducts;
  if (!Array.isArray(rawList) || rawList.length === 0) return false;
  const products = [];
  for (const x of rawList) {
    if (typeof x !== 'string') return false;
    const t = x.trim();
    if (!t || t !== x) return false;
    if (products.indexOf(t) < 0) products.push(t);
  }
  if (products.length === 0) return false;
  const capProduct = capability && typeof capability.apiProduct === 'string' ? capability.apiProduct : '';
  if (capProduct && products.indexOf(capProduct) < 0) return false;
  return true;
}

// Authoritative operation ownership context. Migration ownership comes from the
// target capability and its consumer; non-migration ownership comes strictly
// from the operation snapshot bindings recorded at creation time (with
// provider/issuer resolved from the catalog), never from current credential
// bindings and never from a first-binding guess.
function resolveOwnershipContext(op, credential, catalog) {
  const o = op || {};
  const snapshot = isPlainObject(o.operationSnapshot) ? o.operationSnapshot : {};
  const kind = String(o.kind || '');
  const credIssuer = credential ? String(credential.issuer || '') : '';
  let providerId = '';
  let capabilityId = '';
  let consumerId = '';
  let issuer = '';
  let sourceKind = null;
  let sourceKindValid = false;
  let ownershipBindings = [];
  let ownershipState = 'insufficient';
  let confirmationPersisted = null;

  if (kind === 'migration') {
    const rawSource = snapshot.sourceKind;
    sourceKind = typeof rawSource === 'string' ? rawSource : null;
    sourceKindValid = isValidSourceKind(rawSource);
    capabilityId = snapshot.targetCapabilityId ? String(snapshot.targetCapabilityId) : '';
    const snapConsumer = snapshot.consumerId ? String(snapshot.consumerId) : '';
    const cap = capabilityId && catalog && typeof catalog.getCapability === 'function'
      ? catalog.getCapability(capabilityId)
      : null;
    if (cap && String(cap.capabilityId || '') === capabilityId && snapConsumer && String(cap.consumerId || '') === snapConsumer) {
      const capProvider = String(cap.providerId || '');
      const capIssuer = String(cap.issuer || '');
      const snapIssuer = snapshot.issuer ? String(snapshot.issuer) : '';
      const issuerOk = !snapIssuer || snapIssuer === capIssuer;
      const credIssuerOk = !credIssuer || credIssuer === capIssuer;
      if (capProvider && capIssuer && issuerOk && credIssuerOk) {
        providerId = capProvider;
        consumerId = snapConsumer;
        issuer = capIssuer;
        ownershipBindings = [{ consumerId: consumerId, capabilityId: capabilityId, providerId: providerId, issuer: issuer }];
        ownershipState = 'authoritative_single';
      }
    }
    if (!issuer) {
      issuer = credIssuer || (snapshot.issuer ? String(snapshot.issuer) : '');
    }
    if (!sourceKindValid) {
      confirmationPersisted = false;
    } else if (MIGRATION_SOURCE_KINDS[sourceKind] === 'createWithSecret') {
      confirmationPersisted = true;
    } else {
      confirmationPersisted = migrationConfirmationPersisted(snapshot, cap);
    }
  } else {
    const snapBindings = Array.isArray(snapshot.bindings) ? snapshot.bindings : [];
    const normalized = [];
    const seen = {};
    let malformed = false;
    for (const raw of snapBindings) {
      if (!isPlainObject(raw)) { malformed = true; break; }
      const cons = raw.consumerId ? String(raw.consumerId) : '';
      const capId = raw.capabilityId ? String(raw.capabilityId) : '';
      const cap = capId && catalog && typeof catalog.getCapability === 'function' ? catalog.getCapability(capId) : null;
      if (!cons || !capId || !cap) { malformed = true; break; }
      if (String(cap.consumerId || '') !== cons) { malformed = true; break; }
      const prov = String(cap.providerId || '');
      if (!prov) { malformed = true; break; }
      if (raw.providerId && String(raw.providerId) !== prov) { malformed = true; break; }
      const bIssuer = String(cap.issuer || '');
      if (!bIssuer) { malformed = true; break; }
      if (raw.issuer && String(raw.issuer) !== bIssuer) { malformed = true; break; }
      if (credIssuer && credIssuer !== bIssuer) { malformed = true; break; }
      const key = cons + '|' + capId;
      if (seen[key]) continue;
      seen[key] = true;
      normalized.push({ consumerId: cons, capabilityId: capId, providerId: prov, issuer: bIssuer });
    }
    ownershipBindings = malformed ? [] : normalized;
    if (ownershipBindings.length === 1) {
      ownershipState = 'authoritative_single';
      capabilityId = ownershipBindings[0].capabilityId;
      consumerId = ownershipBindings[0].consumerId;
      providerId = ownershipBindings[0].providerId;
      issuer = ownershipBindings[0].issuer;
    } else if (ownershipBindings.length > 1) {
      ownershipState = 'authoritative_multi';
      issuer = credIssuer || (snapshot.issuer ? String(snapshot.issuer) : '');
    } else {
      ownershipState = 'insufficient';
      issuer = credIssuer || (snapshot.issuer ? String(snapshot.issuer) : '');
    }
  }

  return {
    sourceKind: sourceKind,
    sourceKindValid: sourceKindValid,
    providerId: providerId,
    capabilityId: capabilityId,
    consumerId: consumerId,
    issuer: issuer,
    ownershipBindings: ownershipBindings,
    ownershipState: ownershipState,
    confirmationPersisted: confirmationPersisted
  };
}

// Authoritative security gate for one operation. Every call site (coordinator
// continuation, direct recovery, startup auto-recovery, service summary and
// explicit recovery) must rely on this result instead of ad-hoc checks.
function analyzeOperationSecurity(op, credential, catalog) {
  const kind = String(op && op.kind || '');
  const phase = String(op && op.phase || '');
  const ownership = resolveOwnershipContext(op, credential, catalog);
  const opType = operationTypeFor(op);
  let reasonCode = null;
  if (!kind) {
    reasonCode = 'invalid_operation_kind';
  } else if (kind === 'migration') {
    if (!ownership.sourceKindValid) reasonCode = 'invalid_source_kind';
    else if (ownership.ownershipState !== 'authoritative_single') reasonCode = 'operation_ownership_unavailable';
    else if (opType === 'adoptLegacy' && ownership.confirmationPersisted !== true) reasonCode = 'confirmation_required';
  } else if (kind === 'rotate' || kind === 'revoke' || kind === 'delete') {
    if (ownership.ownershipState !== 'authoritative_single' && ownership.ownershipState !== 'authoritative_multi') {
      reasonCode = 'operation_ownership_unavailable';
    }
  } else {
    reasonCode = 'invalid_operation_kind';
  }
  return {
    kind: kind,
    phase: phase,
    opType: opType,
    sourceKind: ownership.sourceKind,
    sourceKindValid: ownership.sourceKindValid,
    confirmationPersisted: ownership.confirmationPersisted,
    requiresConfirmation: opType === 'adoptLegacy' || opType === 'delete' || opType === 'revoke',
    ownership: ownership,
    reasonCode: reasonCode,
    blocked: reasonCode !== null
  };
}

// Classify one operation for pending display / automatic recovery. Phase checks
// precede security classification so completed/failed/invalid-phase operations
// keep their explicit state. Returns the security gate fields plus matchState,
// autoMatchable and reasonCode. Ambiguity is applied separately by markAmbiguity.
function classifyOperation(op, credential, catalog) {
  const gate = analyzeOperationSecurity(op, credential, catalog);
  const phases = RECOVERABLE_PHASES[gate.kind];
  let matchState = 'not_applicable';
  let autoMatchable = false;
  let reasonCode = null;
  if (!phases) {
    reasonCode = 'invalid_operation_kind';
  } else if (phases.indexOf(gate.phase) < 0) {
    reasonCode = 'invalid_operation_phase';
  } else if (gate.blocked) {
    matchState = 'unmatchable';
    reasonCode = gate.reasonCode;
  } else {
    matchState = 'unique';
    autoMatchable = true;
  }
  return Object.assign({}, gate, {
    matchState: matchState,
    autoMatchable: autoMatchable,
    reasonCode: reasonCode
  });
}

// Conflict keys are derived from the real resource scope affected by the
// operation, never from operationType/sourceKind. All operations touching the
// same credential conflict via the credential key; all operations affecting
// the same consumer/capability binding conflict via the binding key.
function pendingContextKeys(s) {
  if (!s || !s.autoMatchable) return [];
  const keys = [];
  if (s.credentialId) {
    const ck = 'credential|' + String(s.credentialId);
    if (keys.indexOf(ck) < 0) keys.push(ck);
  }
  const bindings = Array.isArray(s.ownershipBindings) ? s.ownershipBindings : [];
  for (const b of bindings) {
    const key = 'binding|' + String(b.providerId || '') + '|' + String(b.capabilityId || '') + '|' + String(b.consumerId || '');
    if (keys.indexOf(key) < 0) keys.push(key);
  }
  return keys;
}

// Group auto-matchable candidates by real resource keys. Any shared resource
// key makes the candidate set ambiguous so no arbitrary first/last entry can
// be auto-recovered. Non-auto candidates never dilute unrelated operations.
// Mutates the summary objects in place.
function markAmbiguity(all) {
  const groups = new Map();
  all.forEach(function (s, idx) {
    for (const key of pendingContextKeys(s)) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(idx);
    }
  });
  all.forEach(function (s, idx) {
    if (!s.autoMatchable) return;
    const cand = new Set();
    for (const key of pendingContextKeys(s)) {
      for (const j of (groups.get(key) || [])) cand.add(j);
    }
    if (cand.size > 1) {
      const ids = Array.from(cand).map(function (j) { return all[j].operationId; }).sort();
      s.matchState = 'ambiguous_pending';
      s.autoMatchable = false;
      s.ambiguous = true;
      s.candidateCount = ids.length;
      s.candidateOperationIds = ids;
      s.reasonCode = 'ambiguous_pending';
    } else {
      s.candidateCount = 1;
      s.candidateOperationIds = [s.operationId];
    }
  });
  return all;
}

// Classify and ambiguity-group all recoverable operations with one shared path.
function classifyPendingOperations(ops, getCredential, catalog) {
  const list = Array.isArray(ops) ? ops : [];
  const summaries = [];
  for (const op of list) {
    if (!op) continue;
    const credential = typeof getCredential === 'function' ? getCredential(op.credentialId) : null;
    const gate = classifyOperation(op, credential, catalog);
    const summary = Object.assign({}, gate, {
      operationId: op.operationId,
      credentialId: op.credentialId || null,
      sourceKind: gate.sourceKind,
      sourceKindValid: gate.sourceKindValid,
      providerId: gate.ownership.providerId,
      capabilityId: gate.ownership.capabilityId,
      consumerId: gate.ownership.consumerId,
      issuer: gate.ownership.issuer,
      ownershipBindings: gate.ownership.ownershipBindings,
      ownershipState: gate.ownership.ownershipState,
      confirmationPersisted: gate.confirmationPersisted,
      operation: op,
      ambiguous: false,
      candidateCount: gate.autoMatchable ? 1 : 0,
      candidateOperationIds: gate.autoMatchable ? [op.operationId] : []
    });
    summaries.push(summary);
  }
  markAmbiguity(summaries);
  return summaries;
}

module.exports = {
  RECOVERABLE_PHASES: RECOVERABLE_PHASES,
  MIGRATION_SOURCE_KINDS: MIGRATION_SOURCE_KINDS,
  isPlainObject: isPlainObject,
  isValidSourceKind: isValidSourceKind,
  operationTypeFor: operationTypeFor,
  migrationConfirmationPersisted: migrationConfirmationPersisted,
  resolveOwnershipContext: resolveOwnershipContext,
  analyzeOperationSecurity: analyzeOperationSecurity,
  classifyOperation: classifyOperation,
  pendingContextKeys: pendingContextKeys,
  markAmbiguity: markAmbiguity,
  classifyPendingOperations: classifyPendingOperations
};
