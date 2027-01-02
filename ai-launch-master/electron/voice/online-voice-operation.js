'use strict';

// Rokit unified voice — P2-3 (N-3) main-process online voice credential
// operation state manager.
//
// Responsibilities:
//  - Stable, unique, recoverable operation identity (operationId + Registry opId)
//    created BEFORE any credential creation request.
//  - Non-sensitive operation state persisted through an injected storage adapter
//    (settings_kv), so renderer refresh/reload/reset/provider switch can recognize
//    unfinished operations.
//  - Idempotent create: concurrent calls on the same operation share one in-flight
//    promise; retries / lost responses / crash recovery reconcile against the
//    authoritative Credential Registry (single registry; never a second registry).
//  - Explicit decision flow when new secret / provider / capability / endpoint /
//    account type / scope changes: never silently reuse old references and never
//    silently create a second credential.
//  - Save validation: credentialRef existence/validity/provider/issuer/capability/
//    scope/binding verified against Registry + policy (consumerStatus) before persisting.
//  - Terminate/replace reuse the main-process revoke/delete safety gates.
//
// Secrets NEVER enter this module's persisted state. Only non-sensitive metadata.

const asyncHooks = require('async_hooks');
const recoveryCoord = require('./online-voice-recovery-coordination');

const STATE = Object.freeze({
  NOT_CREATED: 'not_created',
  CREATING: 'creating',
  CREATED: 'created',
  MIRROR_SUCCEEDED: 'mirror_succeeded',
  CONFIG_SAVED: 'config_saved',
  FAILED_PENDING_RECOVERY: 'failed_pending_recovery',
  TERMINATED: 'terminated'
});

const CLOSED_STATES = [STATE.CONFIG_SAVED, STATE.TERMINATED];

function _isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function _str(v) { return typeof v === 'string' ? v.trim() : ''; }

function _normalizeScope(scope) {
  const s = _isObj(scope) ? scope : {};
  return {
    accountType: _str(s.accountType) || 'unknown',
    region: _str(s.region),
    workspaceId: _str(s.workspaceId)
  };
}

function _diffScope(a, b) {
  const sa = _normalizeScope(a);
  const sb = _normalizeScope(b);
  const out = [];
  if (sa.accountType !== sb.accountType) out.push('accountType');
  if (sa.region !== sb.region) out.push('region');
  if (sa.workspaceId !== sb.workspaceId) out.push('workspaceId');
  return out;
}

function _diffMeta(a, b) {
  const out = [];
  const fields = ['providerId', 'capabilityId', 'issuer', 'apiProduct', 'authScheme', 'endpointProfileId', 'endpointHost'];
  for (const f of fields) {
    if (_str(a[f]) !== _str(b[f])) out.push(f);
  }
  const scopeDiff = _diffScope(a.scope, b.scope);
  for (const f of scopeDiff) out.push(f);
  return out;
}

function _mergeCredentialId(rec, regOp, inp) {
  let cid = _str(inp && inp.credentialId) || _str(rec && rec.credentialId);
  if (!cid && rec && _isObj(rec.credentialRef)) cid = _str(rec.credentialRef.credentialId);
  if (!cid && regOp) {
    cid = _str(regOp.credentialId) ||
      (regOp.operationSnapshot && _str(regOp.operationSnapshot.credentialId)) || '';
  }
  return cid;
}

function createOnlineVoiceOperationManager(deps) {
  const d = _isObj(deps) ? deps : {};
  const storage = _isObj(d.storage) ? d.storage : null;
  const getRegistry = typeof d.getRegistry === 'function' ? d.getRegistry : function () { return d.registry || null; };
  const getService = typeof d.getService === 'function' ? d.getService : function () { return d.service || null; };
  const getCapability = typeof d.getCapability === 'function' ? d.getCapability : function (id) { return d.catalog && typeof d.catalog.getCapability === 'function' ? d.catalog.getCapability(id) : null; };
  const getProviderInfo = typeof d.getProviderInfo === 'function' ? d.getProviderInfo : function () { return null; };
  const now = typeof d.now === 'function' ? d.now : function () { return Date.now(); };
  const newId = typeof d.newId === 'function' ? d.newId : function (prefix) { return (prefix || 'id_') + now().toString(36) + '_' + Math.random().toString(36).slice(2, 10); };
  const maxNewRecords = Number.isFinite(d.maxRecords) ? d.maxRecords : 100;

  const inflight = new Map();
  let cache = null;

  // Repair 004 / P0-3：统一 operation 级生命周期并发控制。
  //   - 同 operationId 的 create/terminate/replace（以及 main 保存流程经委托）串行执行；
  //   - 不同 operationId 互不阻塞；
  //   - AsyncLocalStorage 记录当前异步上下文已持有的锁，允许同上下文重入
  //     （例如 replace 内部调用 terminate，保存流程内调用 manager 方法），避免自锁死锁；
  //   - 锁在任务完成/抛出时一定释放。
  const opLocks = new Map();
  const ownedOpLocks = new asyncHooks.AsyncLocalStorage();

  function _opLockHeldInContext(key) {
    const held = ownedOpLocks.getStore();
    return !!(held && held.has(key));
  }

  function _runWithOpLock(key, task) {
    const k = String(key || '');
    if (!k) return Promise.resolve().then(function () { return task(); });
    if (_opLockHeldInContext(k)) return Promise.resolve().then(function () { return task(); });
    let entry = opLocks.get(k);
    if (!entry) {
      entry = { busy: false, queue: [], waiters: 0 };
      opLocks.set(k, entry);
    }
    entry.waiters += 1;

    const startTask = function () {
      entry.busy = true;
      const nextHeld = new Set(ownedOpLocks.getStore() || []);
      nextHeld.add(k);
      let p;
      try {
        p = ownedOpLocks.run(nextHeld, function () { return task(); });
      } catch (e) { p = Promise.reject(e); }
      return Promise.resolve(p);
    };
    const release = function () {
      entry.busy = false;
      entry.waiters -= 1;
      if (entry.queue.length > 0) {
        const next = entry.queue.shift();
        next();
      } else if (entry.waiters <= 0 && opLocks.get(k) === entry) {
        opLocks.delete(k);
      }
    };

    let runPromise;
    if (!entry.busy) {
      // 锁空闲时同步启动 task：保持既有“同步首段即执行”的契约（如 N3-10）。
      runPromise = startTask();
    } else {
      // 排队等待：仅在上一个持有者 release 后才进入 ALS 上下文执行。
      runPromise = new Promise(function (res, rej) {
        entry.queue.push(function () {
          try {
            startTask().then(res, rej);
          } catch (e) { rej(e); }
        });
      });
    }
    return runPromise.then(function (value) { release(); return value; }, function (err) { release(); throw err; });
  }

  // 同步写入口若正被其他异步上下文的 operation 锁占用，返回冲突而不是陈旧覆盖。
  function _opLockConflict(operationId) {
    const k = String(operationId || '');
    const entry = opLocks.get(k);
    if (!entry || !entry.busy) return false;
    return !_opLockHeldInContext(k);
  }

  function _normalizeRevision(rec) {
    if (rec && typeof rec === 'object' && rec.revision !== undefined && rec.revision !== null) {
      const n = Number(rec.revision);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
      return 0;
    }
    return 0;
  }

  function _iso() {
    try { return new Date(now()).toISOString(); } catch (_e) { return new Date().toISOString(); }
  }

  // Repair 007 / ISS-001：读取结果必须显式区分成功与失败；读取失败不得解释为空记录，
  //   不得将失败结果写入 cache 掩盖后续重试（每次调用重新读取，保留可重试诊断）。
  function _readStoredState() {
    if (!storage || typeof storage.load !== 'function') {
      if (!cache) cache = { version: 1, operations: {} };
      return { ok: true, operations: cache.operations, reasonCode: 'ok', memoryOnly: true };
    }
    let raw;
    try {
      raw = storage.load();
    } catch (e) {
      const msg = String((e && e.message) || e);
      return {
        ok: false,
        operations: {},
        reasonCode: /operation_state_corrupt/.test(msg) ? 'operation_state_corrupt' : 'operation_state_read_failed',
        retryable: true
      };
    }
    if (raw === null || raw === undefined || raw === '') {
      return { ok: true, operations: cache ? cache.operations : {}, reasonCode: 'ok' };
    }
    let parsed = raw;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch (_e) {
        return { ok: false, operations: {}, reasonCode: 'operation_state_parse_failed', retryable: true };
      }
    }
    if (!_isObj(parsed) || !_isObj(parsed.operations)) {
      return { ok: false, operations: {}, reasonCode: 'operation_state_corrupt', retryable: true };
    }
    // Repair 009 / N1：缺字段、类型非法、键与 operationId 不一致、重复 operationId
    //   一律明确 fail-closed（不得静默丢弃或返回 ok:true）；不修改原始数据、不写缓存。
    const ops = {};
    const seenOperationIds = {};
    for (const k of Object.keys(parsed.operations)) {
      const rec = parsed.operations[k];
      if (!_isObj(rec)) {
        return { ok: false, operations: {}, reasonCode: 'operation_state_corrupt', retryable: true };
      }
      const recOpId = rec.operationId;
      const recProviderId = rec.providerId;
      if (typeof recOpId !== 'string' || !recOpId.trim() ||
          typeof recProviderId !== 'string' || !recProviderId.trim()) {
        return { ok: false, operations: {}, reasonCode: 'operation_state_corrupt', retryable: true };
      }
      if (String(k) !== recOpId) {
        return { ok: false, operations: {}, reasonCode: 'operation_state_corrupt', retryable: true };
      }
      if (Object.prototype.hasOwnProperty.call(seenOperationIds, recOpId)) {
        return { ok: false, operations: {}, reasonCode: 'operation_state_corrupt', retryable: true };
      }
      seenOperationIds[recOpId] = true;
      ops[k] = _clone(rec);
    }
    return { ok: true, operations: ops, reasonCode: 'ok' };
  }

  function _loadStateResult() {
    if (cache) return { ok: true, operations: cache.operations, reasonCode: 'ok', cached: true };
    const res = _readStoredState();
    if (!res.ok) return res;
    if (!res.memoryOnly) cache = { version: 1, operations: res.operations };
    return { ok: true, operations: cache.operations, reasonCode: 'ok' };
  }

  function _loadState() {
    const res = _loadStateResult();
    if (res.ok) return { version: 1, operations: res.operations };
    return { version: 1, operations: {} };
  }

  function _clone(rec) {
    return JSON.parse(JSON.stringify(rec));
  }

  function _parseStoredDoc(raw) {
    let parsed = raw;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch (_e) { return null; }
    }
    if (!_isObj(parsed) || !_isObj(parsed.operations)) return null;
    return parsed;
  }

  function _trimOperations(ops) {
    const next = {};
    for (const k of Object.keys(ops)) next[k] = _clone(ops[k]);
    const ids = Object.keys(next);
    if (ids.length > maxNewRecords) {
      ids.sort(function (a, b) {
        return String((next[a] && next[a].updatedAt) || '').localeCompare(String((next[b] && next[b].updatedAt) || ''));
      });
      const drop = ids.slice(0, ids.length - maxNewRecords);
      for (const id of drop) {
        if (next[id] && CLOSED_STATES.indexOf(next[id].state) >= 0) delete next[id];
      }
    }
    return next;
  }

  // Repair 005 / P0-3：原子条件提交。
  //   · 优先 storage.compareAndSwapOperation(operationId, expectedRevision, record)：
  //     由存储层在 SQLite 事务内校验目标 operation revision 后更新（跨 Manager/跨连接原子）；
  //   · expectedRevision = null 表示目标 operation 当前不存在（首次写入）；
  //   · 旧 storage（仅 load/save）回退：读取最新持久化文档 → 校验 revision →
  //     合并其他 operation 的最新记录 → save（避免陈旧缓存整包覆盖）。
  function _commitRecord(rec, expectedRev) {
    const opId = String(rec.operationId || '');
    const nextRec = _clone(rec);
    if (storage && typeof storage.compareAndSwapOperation === 'function') {
      let res = null;
      try {
        res = storage.compareAndSwapOperation(opId, expectedRev, nextRec);
      } catch (_e) {
        return { saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
      }
      if (res && res.ok === true && res.saved !== false) {
        // Repair 008 / NEW-004：CAS 已成功后就不得再用 _loadState() 的 {} fail-open 兜底
        //   重建不完整缓存；必须结构化重读完整持久化文档。读取失败保持 cache=null，
        //   后续调用会重新从权威存储读取，不得丢其他 operation，也不回滚已成功的 CAS。
        if (!cache) {
          const read = _readStoredState();
          if (read && read.ok === true && _isObj(read.operations)) {
            cache = { version: 1, operations: read.operations };
          } else {
            cache = null;
          }
        }
        if (cache && _isObj(cache.operations)) {
          cache.operations[opId] = _clone(nextRec);
        }
        return { saved: true, conflict: false };
      }
      if (res && res.conflict === true) {
        if (cache && res.current) cache.operations[opId] = _clone(res.current);
        return {
          saved: false, conflict: true,
          reasonCode: res.reasonCode || 'operation_state_changed',
          current: res.current ? _clone(res.current) : null
        };
      }
      if (res !== null && res !== undefined) {
        return { saved: false, conflict: false, reasonCode: (res && res.reasonCode) || 'operation_state_persist_failed' };
      }
      // res === null：存储声明不支持 CAS → 走兼容回退
    }
    const hasStorage = !!(storage && (typeof storage.load === 'function' || typeof storage.save === 'function'));
    if (!hasStorage) {
      const curOps = _loadState().operations;
      const next = _trimOperations(curOps);
      next[opId] = nextRec;
      cache.operations = next;
      return { saved: true, conflict: false };
    }
    // Repair 007 / CAS：兼容回退必须先成功读取并解析最新文档；
    //   load/解析/结构失败时禁止当作空文档覆盖写入。
    let freshDoc = null;
    if (storage && typeof storage.load === 'function') {
      let rawFresh;
      try {
        rawFresh = storage.load();
      } catch (_e) {
        return { saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
      }
      if (rawFresh !== null && rawFresh !== undefined && rawFresh !== '') {
        freshDoc = _parseStoredDoc(rawFresh);
        if (!freshDoc) return { saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
      }
    } else if (hasStorage) {
      return { saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
    }
    const freshOps = freshDoc ? freshDoc.operations : {};
    const hasFresh = Object.prototype.hasOwnProperty.call(freshOps, opId);
    const freshRec = hasFresh && _isObj(freshOps[opId]) ? freshOps[opId] : null;
    const absentExpected = expectedRev === null || expectedRev === undefined || expectedRev === '__absent__';
    if (absentExpected) {
      if (hasFresh) {
        if (cache && freshRec) cache.operations[opId] = _clone(freshRec);
        return { saved: false, conflict: true, reasonCode: 'operation_state_changed', current: freshRec ? _clone(freshRec) : null };
      }
    } else if (!freshRec || _normalizeRevision(freshRec) !== _normalizeRevision({ revision: expectedRev })) {
      if (cache && freshRec) cache.operations[opId] = _clone(freshRec);
      return { saved: false, conflict: true, reasonCode: 'operation_state_changed', current: freshRec ? _clone(freshRec) : null };
    }
    const next = _trimOperations(freshOps);
    next[opId] = nextRec;
    if (storage && typeof storage.save === 'function') {
      try {
        storage.save({ version: 1, operations: next });
      } catch (_e) {
        return { saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
      }
    }
    if (!cache || !_isObj(cache.operations)) cache = { version: 1, operations: {} };
    cache.operations = next;
    return { saved: true, conflict: false };
  }

  function _commitFail(c, extra) {
    const conflict = !!(c && c.conflict);
    const code = conflict ? (c.reasonCode || 'operation_state_changed') : ((c && c.reasonCode) || 'operation_state_persist_failed');
    return _fail(code, Object.assign({
      conflict: conflict,
      operation: c && c.current ? _public(c.current) : null
    }, extra || {}));
  }

  function _getRecord(operationId) {
    const st = _loadState();
    const rec = st.operations[String(operationId || '')];
    return rec ? _clone(rec) : null;
  }

  function _findActive(providerId) {
    const st = _loadState();
    let best = null;
    for (const id of Object.keys(st.operations)) {
      const rec = st.operations[id];
      if (!rec || rec.providerId !== providerId) continue;
      if (CLOSED_STATES.indexOf(rec.state) >= 0) continue;
      if (!best || String(rec.updatedAt || '') > String(best.updatedAt || '')) best = rec;
    }
    return best ? _clone(best) : null;
  }

  function _findOtherActive(providerId, capabilityId, exceptId, exceptReplaceOf) {
    const st = _loadState();
    let best = null;
    for (const id of Object.keys(st.operations)) {
      const rec = st.operations[id];
      if (!rec) continue;
      if (rec.providerId !== providerId) continue;
      if (capabilityId && rec.capabilityId && rec.capabilityId !== capabilityId) continue;
      if (exceptId && rec.operationId === exceptId) continue;
      if (exceptReplaceOf && rec.operationId === exceptReplaceOf) continue;
      if (CLOSED_STATES.indexOf(rec.state) >= 0) continue;
      if (!best || String(rec.updatedAt || '') > String(best.updatedAt || '')) best = rec;
    }
    return best ? _clone(best) : null;
  }

  function _public(rec) {
    if (!rec) return null;
    const out = _clone(rec);
    // Defensive: strip anything that could resemble secret material.
    for (const k of ['newSecret', 'apiKey', 'secret', 'key', 'plaintext']) {
      if (Object.prototype.hasOwnProperty.call(out, k)) delete out[k];
    }
    return out;
  }

  function _fail(reasonCode, extra) {
    return Object.assign({ ok: false, reasonCode: reasonCode, errorCode: extra && extra.errorCode ? extra.errorCode : reasonCode }, extra || {});
  }

  function _resolveInfo(providerId, inp) {
    const pid = String(providerId || '');
    if (!pid) return null;
    let base = null;
    try { base = getProviderInfo(pid); } catch (_e) { base = null; }
    if (base && typeof base.then === 'function') base = null; // provider info is sync by contract
    const src = _isObj(base) ? base : {};
    const capId = _str(src.capabilityId || src.pilotCapabilityId || (inp && inp.capabilityId));
    if (!capId) return null;
    let cap = null;
    try { cap = getCapability(capId); } catch (_e) { cap = null; }
    if (!cap) return null;
    const endpointProfile = src.endpointProfile || cap.endpointProfile || null;
    return {
      providerId: pid,
      capabilityId: capId,
      consumerId: _str(src.consumerId || cap.consumerId),
      issuer: _str(src.issuer || cap.issuer),
      apiProduct: _str(src.apiProduct || cap.apiProduct),
      authScheme: _str(src.authScheme || cap.authScheme || cap.authAdapter),
      endpointProfileId: _str(src.endpointProfileId || (endpointProfile && (endpointProfile.id || endpointProfile.profileId)) || ''),
      endpointHost: _str(src.endpointHost || (endpointProfile && endpointProfile.host) || ''),
      label: _str(src.label),
      capability: cap
    };
  }

  // A-09：registry 不可用（null / available === false / getRegistry 抛错）一律 fail-closed。
  function _safeRegistry() {
    try {
      const reg = getRegistry();
      if (!reg) return null;
      if (reg.available === false) return null;
      return reg;
    } catch (_e) { return null; }
  }

  function _reconcileInternal(rec, inCreateWork) {
    if (!rec) return rec;
    if (rec.state === STATE.TERMINATED) return rec;
    // N-3：本进程内正在进行的创建不得被外部读取/对账误判为失败待核验；
    //   创建流程内部的对账（响应丢失/异常恢复）仍需查询权威 Registry。
    if (!inCreateWork && rec.state === STATE.CREATING && inflight.has(rec.operationId)) return rec;
    const reg = _safeRegistry();
    if (!reg) {
      // A-09：Registry 不可用时不静默视为健康，已有凭据的操作标记待核验。
      if (rec.credentialCreated || rec.credentialId || rec.credentialRef) {
        rec.requiresVerification = true;
        rec.registryUnavailable = true;
      }
      return rec;
    }
    let regOp = null;
    let regOpError = false;
    if (typeof reg.getOperation === 'function') {
      try { regOp = reg.getOperation(rec.opId); } catch (_e) { regOp = null; regOpError = true; }
    }
    if (regOpError) {
      rec.requiresVerification = true;
      rec.registryUnavailable = true;
      return rec;
    }
    const hadCredential = !!(rec.credentialId || (rec.credentialRef && rec.credentialRef.credentialId) || rec.credentialCreated);
    const credId = _mergeCredentialId(rec, regOp, null);
    let cred = null;
    let credReadError = false;
    if (credId && typeof reg.getCredential === 'function') {
      try { cred = reg.getCredential(credId); } catch (_e) { cred = null; credReadError = true; }
    }
    if (credReadError) {
      rec.requiresVerification = true;
      rec.registryUnavailable = true;
      return rec;
    }
    const healthy = !!cred && cred.status !== 'deleted' && cred.status !== 'deleting' && cred.status !== 'delete_pending';
    if (healthy) {
      rec.registryUnavailable = false;
      rec.credentialId = String(cred.credentialId);
      rec.credentialRef = { credentialId: String(cred.credentialId), issuer: String(cred.issuer || rec.issuer || '') };
      rec.credentialRefInvalid = false;
      rec.credentialCreated = true;
      let binding = null;
      try {
        if (typeof reg.getBinding === 'function' && rec.consumerId && rec.capabilityId) {
          binding = reg.getBinding(rec.consumerId, rec.capabilityId);
        }
      } catch (_e) { binding = null; }
      const bound = !!(binding && binding.credentialRef && String(binding.credentialRef.credentialId) === String(cred.credentialId));
      if (bound && cred.status === 'active') {
        rec.mirrorState = 'succeeded';
        if (rec.state === STATE.FAILED_PENDING_RECOVERY && rec.saveFailed === true) {
          // N-3：凭据与镜像均已成功、仅配置保存失败的操作，刷新/对账后仍保持
          // failed_pending_recovery，必须经保存成功才关闭；不得被对账静默提升。
          rec.requiresVerification = true;
        } else {
          rec.requiresVerification = false;
          if (rec.state === STATE.CREATING || rec.state === STATE.CREATED || rec.state === STATE.FAILED_PENDING_RECOVERY) {
            rec.state = STATE.MIRROR_SUCCEEDED;
          }
        }
      } else {
        // N-3：即使此前镜像成功，Registry 绑定被其他操作/外部覆盖或移除时也必须
        // 重新降级为镜像失败并待核验，保存前 fail-closed，不能沿用过期成功状态。
        // 已明确处于失败待恢复的操作保持该状态（保留保存失败标记），不被降级为 created。
        rec.mirrorState = 'failed';
        if (rec.state === STATE.CREATING) {
          rec.state = STATE.CREATED;
        } else if (rec.state === STATE.MIRROR_SUCCEEDED) {
          rec.state = STATE.CREATED;
        }
        rec.requiresVerification = true;
        if (!rec.lastErrorCode) rec.lastErrorCode = 'credential_ref_mirror_failed';
      }
      return rec;
    }
    // A-06：凭据 deleted / deleting / delete_pending / 缺失：降级、失效旧引用、
    //   置待核验，并保留可清理路径（允许 terminate 收敛）。
    if (credId && (hadCredential || cred)) {
      const status = cred ? String(cred.status || 'deleted') : '';
      rec.credentialId = String(credId);
      rec.credentialRef = null;
      rec.credentialRefInvalid = true;
      rec.mirrorState = 'failed';
      rec.requiresVerification = true;
      rec.credentialCreated = true;
      rec.lastErrorCode = cred
        ? (status === 'deleted' ? 'credential_deleted' : 'credential_' + status)
        : 'credential_not_found';
      if (rec.state === STATE.CONFIG_SAVED || rec.state === STATE.MIRROR_SUCCEEDED ||
          rec.state === STATE.CREATED || rec.state === STATE.CREATING || rec.state === STATE.NOT_CREATED) {
        rec.state = STATE.FAILED_PENDING_RECOVERY;
      }
      return rec;
    }
    if (regOp) {
      // Registry 有操作记录但本地无凭据 ID：不确定，禁止当作已完成或可关闭。
      if (rec.state === STATE.CREATING) {
        rec.state = STATE.FAILED_PENDING_RECOVERY;
        rec.requiresVerification = true;
        rec.lastErrorCode = 'operation_uncertain';
      } else if (rec.state !== STATE.FAILED_PENDING_RECOVERY) {
        rec.requiresVerification = true;
        if (!rec.lastErrorCode) rec.lastErrorCode = 'operation_uncertain';
      }
      return rec;
    }
    if (rec.state === STATE.CREATING) {
      rec.state = STATE.FAILED_PENDING_RECOVERY;
      rec.requiresVerification = true;
      rec.lastErrorCode = 'create_result_uncertain';
    }
    return rec;
  }

  function _commit(rec, expectedRevision) {
    const hasOwnRev = Object.prototype.hasOwnProperty.call(rec, 'revision') && rec.revision !== undefined && rec.revision !== null;
    const prevRev = _normalizeRevision(rec);
    const prevUpdatedAt = rec.updatedAt;
    let expected;
    if (expectedRevision !== undefined) expected = expectedRevision;
    else if (hasOwnRev) expected = prevRev;
    else expected = null; // 新记录：要求存储中不存在
    rec.updatedAt = _iso();
    rec.revision = prevRev + 1;
    const res = _commitRecord(rec, expected);
    if (!res.saved) {
      rec.revision = prevRev;
      if (prevUpdatedAt === undefined) { try { delete rec.updatedAt; } catch (_e) {} } else rec.updatedAt = prevUpdatedAt;
      return {
        rec: res.current || rec,
        saved: false,
        conflict: res.conflict === true,
        reasonCode: res.reasonCode || (res.conflict ? 'operation_state_changed' : 'operation_state_persist_failed'),
        current: res.current || null
      };
    }
    return { rec: rec, saved: true, conflict: false };
  }

  // 记录内容（忽略时间戳/版本）比较，用于只读路径避免无变化写入 bump revision。
  function _recordComparable(rec) {
    const c = _clone(rec);
    delete c.updatedAt;
    delete c.revision;
    return JSON.stringify(c);
  }

  function _commitIfChanged(rec) {
    const stored = _getRecord(rec.operationId);
    if (stored && _recordComparable(stored) === _recordComparable(rec)) {
      rec.revision = _normalizeRevision(stored);
      return { rec: rec, saved: true, unchanged: true };
    }
    return _commit(rec);
  }

  function _freshStoredRecord(operationId) {
    try {
      if (storage && typeof storage.load === 'function') {
        let raw = storage.load();
        if (typeof raw === 'string') {
          try { raw = JSON.parse(raw); } catch (_e) { raw = null; }
        }
        if (_isObj(raw) && _isObj(raw.operations) && _isObj(raw.operations[operationId])) {
          return _clone(raw.operations[operationId]);
        }
      }
    } catch (_e) {}
    return _getRecord(operationId);
  }

  // CAS：仅当存储中 revision 仍等于 expectedRevision 时提交；冲突不覆盖。
  // 版本比较优先读取持久化最新副本（防止其他实例/陈旧快照覆盖较新状态）。
  function _guardCommit(rec, expectedRevision) {
    const stored = _freshStoredRecord(rec.operationId);
    if (!stored) {
      return { ok: false, saved: false, conflict: true, reasonCode: 'operation_not_found', current: null };
    }
    const curRev = _normalizeRevision(stored);
    const hasExpected = expectedRevision !== undefined && expectedRevision !== null;
    const expRev = hasExpected
      ? (typeof expectedRevision === 'object' ? _normalizeRevision(expectedRevision) : _normalizeRevision({ revision: expectedRevision }))
      : curRev;
    if (curRev !== expRev) {
      return { ok: false, saved: false, conflict: true, reasonCode: 'operation_state_changed', current: stored };
    }
    rec.revision = curRev;
    // 原子 CAS：以 expRev 为期望值提交，存储层在事务内再次校验（两实例同时读到同一
    // revision 时最多一个成功，另一个得到 operation_state_changed）。
    const c = _commit(rec, expRev);
    if (!c.saved) {
      if (c.conflict) {
        return {
          ok: false, saved: false, conflict: true,
          reasonCode: c.reasonCode || 'operation_state_changed',
          current: c.current || _freshStoredRecord(rec.operationId) || stored
        };
      }
      return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed', current: stored };
    }
    return { ok: true, saved: true, conflict: false, rec: rec };
  }

  function _validateScopeForCapability(cap, scope) {
    if (!cap || !_isObj(cap.requirements)) return null;
    const req = cap.requirements;
    const sc = _normalizeScope(scope);
    const regions = Array.isArray(req.regions) ? req.regions.map(_str).filter(Boolean) : [];
    if (regions.length) {
      if (sc.region && regions.indexOf(sc.region) < 0) {
        return { field: 'region', expected: regions, actual: sc.region };
      }
      if (!sc.region && regions.length > 1) {
        return { field: 'region', expected: regions, actual: '' };
      }
    }
    if (req.workspaceRequired === true && !sc.workspaceId) {
      return { field: 'workspaceId', expected: 'required', actual: '' };
    }
    const allowedTypes = Array.isArray(req.allowedAccountTypes) ? req.allowedAccountTypes.map(_str).filter(Boolean) : [];
    if (allowedTypes.length && sc.accountType && allowedTypes.indexOf(sc.accountType) < 0) {
      return { field: 'accountType', expected: allowedTypes, actual: sc.accountType };
    }
    return null;
  }

  function prepare(input) {
    const inp = _isObj(input) ? input : {};
    const providerId = _str(inp.providerId);
    if (!providerId) return _fail('provider_required');
    const info = _resolveInfo(providerId, inp);
    if (!info) return _fail('capability_not_found');
    if (inp.capabilityId && _str(inp.capabilityId) !== info.capabilityId) {
      return _fail('capability_mismatch');
    }
    const scope = _normalizeScope(inp.scope);
    const scopeIssue = _validateScopeForCapability(info.capability, scope);
    if (scopeIssue) {
      return _fail('scope_mismatch', { scopeDetail: scopeIssue });
    }
    if (!scope.region && info.capability && _isObj(info.capability.requirements) &&
        Array.isArray(info.capability.requirements.regions) && info.capability.requirements.regions.length === 1) {
      scope.region = _str(info.capability.requirements.regions[0]);
    }
    const meta = {
      providerId: providerId,
      capabilityId: info.capabilityId,
      consumerId: info.consumerId,
      issuer: info.issuer,
      apiProduct: info.apiProduct,
      authScheme: info.authScheme,
      endpointProfileId: info.endpointProfileId,
      endpointHost: info.endpointHost,
      scope: scope
    };
    const hasNewSecret = inp.hasNewSecret === true;
    const forceNew = inp.__forceNew === true;
    let existing = null;
    if (inp.operationId) {
      const explicit = _getRecord(inp.operationId);
      if (explicit && explicit.providerId !== providerId) {
        return _fail('operation_provider_mismatch', { operation: _public(explicit) });
      }
      if (explicit && CLOSED_STATES.indexOf(explicit.state) >= 0) {
        // A-04：已关闭 operationId 不得被复用/覆盖。
        return _fail('operation_closed', { operation: _public(explicit), closedState: explicit.state });
      }
      if (explicit && _opLockConflict(explicit.operationId)) {
        return _fail('operation_state_changed', { conflict: true, operation: _public(explicit) });
      }
      existing = explicit;
    }
    if (!existing && !forceNew) existing = _findActive(providerId);

    if (existing && forceNew) existing = null;

    if (existing) {
      _reconcileInternal(existing);
      // A-06/A-08：残留操作凭据已失效/删除时返回可清理决策，避免持续静默 resume。
      if (existing.credentialRefInvalid === true) {
        return {
          ok: true,
          action: 'decision_required',
          reasonCode: 'operation_credential_invalid',
          changes: ['credential'],
          hasNewSecret: hasNewSecret,
          allowedDecisions: ['replace', 'terminate'],
          operation: _public(existing)
        };
      }
      const changes = _diffMeta(existing, meta);
      const decisionReasons = [];
      if (hasNewSecret && existing.credentialCreated) decisionReasons.push('new_secret');
      if (changes.length && (existing.credentialCreated || existing.requiresVerification || existing.state !== STATE.NOT_CREATED)) {
        decisionReasons.push('scope_or_provider_changed');
      }
      if (decisionReasons.length) {
        return {
          ok: true,
          action: 'decision_required',
          reasonCode: decisionReasons.indexOf('new_secret') >= 0 ? 'new_secret_requires_decision' : 'operation_changed_requires_decision',
          changes: changes,
          hasNewSecret: hasNewSecret,
          allowedDecisions: ['continue', 'replace', 'terminate'],
          operation: _public(existing)
        };
      }
      if (changes.length && existing.state === STATE.NOT_CREATED && !existing.credentialCreated) {
        // Nothing has been created yet: safe to update the pending operation metadata
        // while keeping the same stable operation identity.
        Object.assign(existing, meta);
        existing.label = _str(inp.label) || existing.label || '';
        const c = _commit(existing);
        if (!c.saved) return _commitFail(c, { operation: _public(c.current || existing) });
      }
      return {
        ok: true,
        action: 'resume',
        operation: _public(existing),
        requiresCreate: existing.credentialCreated !== true && existing.state !== STATE.CREATING,
        requiresVerification: existing.requiresVerification === true || existing.state === STATE.CREATING
      };
    }

    // A-08：同 Provider/Capability 仅允许单活操作（replace 显式 forceNew + replaceOf 例外）。
    if (!forceNew) {
      const other = _findOtherActive(providerId, info.capabilityId, null, null);
      if (other) {
        return _fail('operation_conflict', { operation: _public(other) });
      }
    }

    const ts = _iso();
    const rec = Object.assign({}, meta, {
      operationId: String(inp.operationId || newId('vop_')),
      opId: String(inp.opId || newId('op_')),
      label: _str(inp.label),
      state: STATE.NOT_CREATED,
      credentialId: null,
      credentialRef: null,
      credentialRefInvalid: false,
      credentialCreated: false,
      mirrorState: 'none',
      configSaved: false,
      saveFailed: false,
      requiresVerification: false,
      lastErrorCode: null,
      createdAt: ts,
      updatedAt: ts,
      terminatedAt: null
    });
    if (forceNew && _str(inp.__replaceOf)) rec.replacesOperationId = _str(inp.__replaceOf);
    const c = _commit(rec);
    if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
    return { ok: true, action: 'created_operation', operation: _public(rec) };
  }

  function createCredential(input) {
    const inp = _isObj(input) ? input : {};
    const opId = _str(inp.operationId);
    if (!opId) return Promise.resolve(_fail('operation_required'));
    // N3-10 兼容：同 operationId 并发创建必须同步共享同一 in-flight Promise。
    if (inflight.has(opId)) return inflight.get(opId);
    const work = _runWithOpLock(opId, function () { return _createCredentialUnlocked(inp); });
    const wrapped = work.then(function (v) {
      if (inflight.get(opId) === wrapped) inflight.delete(opId);
      return v;
    }, function (e) {
      if (inflight.get(opId) === wrapped) inflight.delete(opId);
      throw e;
    });
    inflight.set(opId, wrapped);
    return wrapped;
  }

  function _createCredentialUnlocked(inp) {
    const opId = _str(inp.operationId);
    if (!opId) return Promise.resolve(_fail('operation_required'));
    const rec = _getRecord(opId);
    if (!rec) return Promise.resolve(_fail('operation_not_found'));
    if (CLOSED_STATES.indexOf(rec.state) >= 0) {
      return Promise.resolve(_fail('operation_closed', { operation: _public(rec) }));
    }

    const rawWork = (async function () {
      // A-08：创建前本地单活冲突检查（replace 的新操作可跳过其被替换的旧操作）。
      const conflict = _findOtherActive(rec.providerId, rec.capabilityId, rec.operationId, rec.replacesOperationId || '');
      if (conflict) {
        return _fail('operation_conflict', { operation: _public(conflict) });
      }
      if (rec.credentialCreated) {
        _reconcileInternal(rec, true);
        const c = _commit(rec);
        if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
        if (rec.credentialRefInvalid || !rec.credentialRef) {
          return _fail(rec.lastErrorCode || 'credential_not_found', { operation: _public(rec), credentialId: rec.credentialId || null });
        }
        return {
          ok: true,
          deduplicated: true,
          alreadyProcessed: true,
          credentialId: rec.credentialId,
          credentialRef: rec.credentialRef ? Object.assign({}, rec.credentialRef) : null,
          mirrorSucceeded: rec.mirrorState === 'succeeded',
          operation: _public(rec)
        };
      }

      // Reconcile with the authoritative Registry before any create attempt:
      // an operation row that already exists means a previous attempt reached the
      // registry and must never be replayed blindly.
      const preReg = _safeRegistry();
      if (!preReg) {
        return _fail('registry_unavailable', { operation: _public(rec) });
      }
      let preOp = null;
      let preOpError = false;
      try { preOp = typeof preReg.getOperation === 'function' ? preReg.getOperation(rec.opId) : null; } catch (_e) { preOp = null; preOpError = true; }
      if (preOpError) {
        // A-09：Registry 查询异常属于不确定状态，禁止继续创建第二个凭据。
        rec.requiresVerification = true;
        rec.registryUnavailable = true;
        const cErr = _commit(rec);
        if (!cErr.saved) return _commitFail(cErr, { operation: _public(cErr.current || rec) });
        return _fail('registry_unavailable', { operation: _public(rec) });
      }
      if (preOp) {
        _reconcileInternal(rec, true);
        if (rec.credentialCreated && rec.credentialRef) {
          const c = _commit(rec);
          if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
          return {
            ok: true,
            deduplicated: true,
            recovered: true,
            credentialId: rec.credentialId,
            credentialRef: rec.credentialRef ? Object.assign({}, rec.credentialRef) : null,
            mirrorSucceeded: rec.mirrorState === 'succeeded',
            operation: _public(rec)
          };
        }
        if (rec.credentialCreated && rec.credentialRefInvalid) {
          const c = _commit(rec);
          if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
          return _fail(rec.lastErrorCode || 'credential_not_found', { operation: _public(rec) });
        }
        rec.state = STATE.FAILED_PENDING_RECOVERY;
        rec.requiresVerification = true;
        rec.lastErrorCode = 'operation_uncertain';
        const c = _commit(rec);
        if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
        return _fail('create_result_uncertain', { pending: true, requiresVerification: true, operation: _public(rec) });
      }

      if (typeof inp.newSecret !== 'string' || !inp.newSecret.trim()) {
        return _fail('secret_invalid', { operation: _public(rec) });
      }

      rec.state = STATE.CREATING;
      rec.requiresVerification = false;
      rec.lastErrorCode = null;
      rec.saveFailed = false;
      let c = _commit(rec);
      if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });

      const service = (function () { try { return getService(); } catch (_e) { return null; } })();
      if (!service || typeof service.secretInput !== 'function') {
        rec.state = STATE.NOT_CREATED;
        rec.lastErrorCode = 'credential_service_unavailable';
        const cSvc = _commit(rec);
        if (!cSvc.saved && cSvc.conflict) return _commitFail(cSvc, { operation: _public(cSvc.current || rec) });
        return _fail('credential_service_unavailable', { operation: _public(rec) });
      }

      // Repair 004 / P0-1：按真实 coordinator.validateScopeShape 约定构造 scope：
      //   可选字段（region / workspaceId）为空时省略，绝不写入 undefined 自有属性；
      //   必填缺失/非法仍由 prepare 与真实 coordinator 在正确层级拒绝，不在此伪造。
      const _scopeForCreate = _normalizeScope(rec.scope);
      const secretScope = { accountType: _scopeForCreate.accountType };
      if (_scopeForCreate.region) secretScope.region = _scopeForCreate.region;
      if (_scopeForCreate.workspaceId) secretScope.workspaceId = _scopeForCreate.workspaceId;
      const secretInput = {
        action: 'create',
        opId: rec.opId,
        capabilityId: rec.capabilityId,
        newSecret: inp.newSecret,
        issuer: rec.issuer,
        productScopeConfirm: [rec.apiProduct],
        scope: secretScope,
        label: rec.label || (rec.providerId + ' 独立语音凭据')
      };
      if (rec.authScheme) secretInput.authScheme = rec.authScheme;

      let res;
      let threw = false;
      try {
        res = await service.secretInput(secretInput);
      } catch (_e) {
        threw = true;
        res = null;
      }
      // Drop any transient plaintext reference immediately.
      try { delete secretInput.newSecret; } catch (_e) {}
      inp.newSecret = '';

      if (threw || res === undefined || res === null) {
        _reconcileInternal(rec, true);
        if (rec.credentialCreated && rec.credentialRef) {
          c = _commit(rec);
          if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
          return {
            ok: true,
            recovered: true,
            credentialId: rec.credentialId,
            credentialRef: rec.credentialRef ? Object.assign({}, rec.credentialRef) : null,
            mirrorSucceeded: rec.mirrorState === 'succeeded',
            operation: _public(rec)
          };
        }
        rec.state = STATE.FAILED_PENDING_RECOVERY;
        rec.requiresVerification = true;
        rec.lastErrorCode = 'create_result_uncertain';
        c = _commit(rec);
        if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
        return _fail('create_result_uncertain', { pending: true, requiresVerification: true, operation: _public(rec) });
      }

      const mirrorFailed = res.ok !== true && res.credentialId && (
        res.bindingCommitted === true ||
        res.reasonCode === 'credential_ref_mirror_failed' ||
        res.errorCode === 'credential_ref_mirror_failed'
      );

      if (res.ok === true || mirrorFailed) {
        const credId = String(res.credentialId);
        const issuer = (res.credential && res.credential.issuer) || res.issuer || rec.issuer;
        rec.credentialId = credId;
        rec.credentialRef = { credentialId: credId, issuer: String(issuer || '') };
        rec.credentialRefInvalid = false;
        rec.credentialCreated = true;
        if (mirrorFailed) {
          rec.mirrorState = 'failed';
          rec.state = STATE.CREATED;
          rec.requiresVerification = true;
          rec.lastErrorCode = String(res.reasonCode || res.errorCode || 'credential_ref_mirror_failed');
          _reconcileInternal(rec, true);
        } else {
          rec.mirrorState = 'succeeded';
          rec.state = STATE.MIRROR_SUCCEEDED;
          rec.requiresVerification = false;
          rec.lastErrorCode = null;
          _reconcileInternal(rec, true);
        }
        c = _commit(rec);
        if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
        if (mirrorFailed) {
          return Object.assign(_fail(rec.lastErrorCode || 'credential_ref_mirror_failed', {
            credentialId: credId,
            credentialRef: Object.assign({}, rec.credentialRef),
            bindingCommitted: true,
            mirrorFailed: true,
            mirrorReason: String(res.mirrorReason || res.reasonCode || res.errorCode || 'credential_ref_mirror_failed'),
            operation: _public(rec)
          }), { ok: false });
        }
        return {
          ok: true,
          credentialId: credId,
          credentialRef: Object.assign({}, rec.credentialRef),
          mirrorSucceeded: rec.mirrorState === 'succeeded',
          operation: _public(rec)
        };
      }

      // Structured failure: reconcile first (response may claim failure while a
      // credential actually persisted).
      _reconcileInternal(rec, true);
      if (rec.credentialCreated && rec.credentialRef) {
        c = _commit(rec);
        if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
        return {
          ok: true,
          recovered: true,
          credentialId: rec.credentialId,
          credentialRef: rec.credentialRef ? Object.assign({}, rec.credentialRef) : null,
          mirrorSucceeded: rec.mirrorState === 'succeeded',
          operation: _public(rec)
        };
      }
      const structured = _isObj(res) && (_str(res.reasonCode) || _str(res.errorCode));
      const regAfter = _safeRegistry();
      let opAfter = null;
      if (regAfter) {
        try { opAfter = typeof regAfter.getOperation === 'function' ? regAfter.getOperation(rec.opId) : null; } catch (_e) { opAfter = null; }
      }
      if (structured && !opAfter && !res.credentialId) {
        rec.state = STATE.NOT_CREATED;
        rec.requiresVerification = false;
        rec.lastErrorCode = _str(res.reasonCode) || _str(res.errorCode);
        c = _commit(rec);
        if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
        return _fail(rec.lastErrorCode, { operation: _public(rec) });
      }
      rec.state = STATE.FAILED_PENDING_RECOVERY;
      rec.requiresVerification = true;
      rec.lastErrorCode = _str(res.reasonCode) || _str(res.errorCode) || (opAfter ? 'operation_uncertain' : 'create_result_uncertain');
      c = _commit(rec);
      if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
      return _fail(rec.lastErrorCode, { pending: true, requiresVerification: true, operation: _public(rec) });
    })();

    // in-flight Promise 的登记与清理由 createCredential 外层统一负责（保持并发共享身份）。
    return rawWork;
  }

  function reconcile(input) {
    const inp = typeof input === 'string' ? { operationId: input } : (_isObj(input) ? input : {});
    const stRead = _loadStateResult();
    if (!stRead.ok) return _fail(stRead.reasonCode || 'operation_state_read_failed', { retryable: true, readFailed: true });
    let rec = inp.operationId ? _getRecord(inp.operationId) : null;
    if (!rec && inp.providerId) rec = _findActive(_str(inp.providerId));
    if (!rec) return { ok: false, reasonCode: 'operation_not_found' };
    // P0-3：其他异步上下文正持有该 operation 的生命周期锁时，禁止对账写回陈旧版本。
    if (_opLockConflict(rec.operationId)) {
      return _fail('operation_state_changed', { conflict: true, operation: _public(rec) });
    }
    _reconcileInternal(rec);
    const c = _commitIfChanged(rec);
    if (!c.saved) return _commitFail(c, { operation: _public(c.current || rec) });
    return {
      ok: true,
      operation: _public(rec),
      credentialCreated: rec.credentialCreated === true,
      credentialRef: rec.credentialRef ? Object.assign({}, rec.credentialRef) : null,
      mirrorSucceeded: rec.mirrorState === 'succeeded',
      requiresVerification: rec.requiresVerification === true
    };
  }

  function get(input) {
    const inp = typeof input === 'string' ? { operationId: input } : (_isObj(input) ? input : {});
    const stRead = _loadStateResult();
    if (!stRead.ok) return _fail(stRead.reasonCode || 'operation_state_read_failed', { retryable: true, readFailed: true });
    let rec = inp.operationId ? _getRecord(inp.operationId) : null;
    if (!rec && inp.providerId) rec = _findActive(_str(inp.providerId));
    if (!rec) return { ok: false, reasonCode: 'operation_not_found' };
    if (!_opLockConflict(rec.operationId)) {
      _reconcileInternal(rec);
      _commitIfChanged(rec);
    }
    return { ok: true, operation: _public(rec) };
  }

  function list(input) {
    const inp = _isObj(input) ? input : {};
    const st = _loadStateResult();
    if (!st.ok) return _fail(st.reasonCode || 'operation_state_read_failed', { retryable: true, readFailed: true });
    const out = [];
    for (const id of Object.keys(st.operations)) {
      const rec = st.operations[id];
      if (!rec) continue;
      if (inp.providerId && rec.providerId !== String(inp.providerId)) continue;
      const cloned = _clone(rec);
      _reconcileInternal(cloned);
      if (inp.activeOnly === true && CLOSED_STATES.indexOf(cloned.state) >= 0) continue;
      out.push(_public(cloned));
    }
    out.sort(function (a, b) { return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')); });
    return { ok: true, operations: out };
  }

  function _scopeExpected(storedScope, inputScope) {
    // 优先使用操作记录中的 scope（权威来源）；operationId 分支无独立 scope 时回退记录。
    if (_isObj(storedScope)) return _normalizeScope(storedScope);
    return _normalizeScope(inputScope);
  }

  function validateForSave(input) {
    const inp = _isObj(input) ? input : {};
    const providerId = _str(inp.providerId);
    if (!providerId) return _fail('provider_required');
    const info = _resolveInfo(providerId, inp);
    if (!info) return _fail('capability_not_found');
    if (inp.capabilityId && _str(inp.capabilityId) !== info.capabilityId) {
      return _fail('capability_mismatch');
    }
    const cap = info.capability;
    let rec = null;
    let expectedScope = null;
    if (inp.operationId) {
      rec = _getRecord(inp.operationId);
      if (!rec) return _fail('operation_not_found');
      if (rec.providerId !== providerId) return _fail('operation_provider_mismatch');
      if (rec.state === STATE.TERMINATED) return _fail('operation_terminated');
      if (rec.state === STATE.CONFIG_SAVED) return _fail('operation_closed', { operation: _public(rec) });
      if (_opLockConflict(rec.operationId)) return _fail('operation_state_changed', { conflict: true, operation: _public(rec) });
      if (rec.capabilityId !== info.capabilityId) return _fail('operation_capability_mismatch');
      if (rec.issuer && info.issuer && rec.issuer !== info.issuer) return _fail('issuer_mismatch');
      _reconcileInternal(rec);
      const _vc = _commitIfChanged(rec);
      if (!_vc.saved) return _commitFail(_vc, { operation: _public(_vc.current || rec) });
      // A-09：对账时 Registry 不可用/查询异常一律 fail-closed。
      if (rec.registryUnavailable === true) {
        return _fail('registry_unavailable', { operation: _public(rec) });
      }
      if (rec.credentialRefInvalid === true) {
        return _fail(rec.lastErrorCode || 'credential_not_found', { credentialId: rec.credentialId || null, operation: _public(rec) });
      }
      if (!rec.credentialCreated || !rec.credentialRef) {
        return _fail('credential_not_created', { operation: _public(rec) });
      }
      const _regEarly = _safeRegistry();
      if (!_regEarly) return _fail('registry_unavailable', { operation: _public(rec) });
      let _credEarly = null;
      let _credEarlyErr = false;
      try { _credEarly = typeof _regEarly.getCredential === 'function' ? _regEarly.getCredential(rec.credentialId) : null; } catch (_e) { _credEarly = null; _credEarlyErr = true; }
      if (_credEarlyErr) return _fail('registry_unavailable', { credentialId: rec.credentialId, operation: _public(rec) });
      if (!_credEarly) {
        return _fail('credential_not_found', { credentialId: rec.credentialId, operation: _public(rec) });
      }
      if (_credEarly.status !== 'active') {
        return _fail('credential_' + String(_credEarly.status || 'unavailable'), { credentialId: rec.credentialId, operation: _public(rec) });
      }
      if (rec.mirrorState !== 'succeeded') {
        return _fail('credential_ref_mirror_incomplete', { operation: _public(rec) });
      }
      expectedScope = _normalizeScope(rec.scope);
      if (inp.scope) {
        const scopeDiff = _diffScope(rec.scope, inp.scope);
        if (scopeDiff.length) {
          return _fail('scope_mismatch', {
            scopeDetail: { field: scopeDiff[0], expected: rec.scope, actual: _normalizeScope(inp.scope) },
            operation: _public(rec)
          });
        }
      }
    }
    let ref = inp.credentialRef !== undefined ? inp.credentialRef : (rec ? rec.credentialRef : null);
    if (!_isObj(ref)) return _fail('credential_ref_missing');
    const cid = _str(ref.credentialId);
    const refIssuer = _str(ref.issuer);
    if (!cid) return _fail('invalid_credential_ref');
    if (rec) {
      if (String(rec.credentialId) !== cid) return _fail('credential_ref_mismatch', { operation: _public(rec) });
      if (refIssuer && rec.credentialRef && refIssuer !== rec.credentialRef.issuer) return _fail('issuer_mismatch');
    }
    if (!expectedScope) expectedScope = _normalizeScope(inp.scope);
    const reg = _safeRegistry();
    if (!reg) return _fail('registry_unavailable');
    let cred = null;
    let credLookupError = false;
    try { cred = typeof reg.getCredential === 'function' ? reg.getCredential(cid) : null; } catch (_e) { cred = null; credLookupError = true; }
    if (credLookupError) return _fail('registry_unavailable', { credentialId: cid });
    if (!cred) return _fail('credential_not_found', { credentialId: cid });
    if (cred.status !== 'active') return _fail('credential_' + String(cred.status || 'unavailable'), { credentialId: cid });
    if (info.issuer && String(cred.issuer || '') !== info.issuer) return _fail('issuer_mismatch', { credentialId: cid });
    if (cap && cap.issuer && String(cred.issuer || '') !== String(cap.issuer)) return _fail('issuer_mismatch', { credentialId: cid });
    if (cap && info.consumerId && cap.consumerId && info.consumerId !== cap.consumerId) {
      return _fail('provider_capability_mismatch');
    }
    if (cap && cap.providerId && String(cap.providerId) !== String(providerId) && String(cap.providerId) !== String(info.providerId || '')) {
      return _fail('provider_capability_mismatch');
    }

    // B-02：校验 Registry 绑定必须指向该凭据（consumerId + capabilityId 维度）。
    const consumerIdForBinding = info.consumerId || (cap && cap.consumerId) || '';
    if (consumerIdForBinding) {
      let binding = null;
      try {
        binding = typeof reg.getBinding === 'function' ? reg.getBinding(consumerIdForBinding, info.capabilityId) : null;
      } catch (_e) { binding = null; }
      const boundCid = binding && binding.credentialRef ? _str(binding.credentialRef.credentialId) : '';
      if (!boundCid) return _fail('credential_not_bound', { credentialId: cid });
      if (boundCid !== cid) return _fail('credential_bound_to_other', { credentialId: cid });
      if (binding.credentialRef.issuer && info.issuer && _str(binding.credentialRef.issuer) !== info.issuer) {
        return _fail('issuer_mismatch', { credentialId: cid });
      }
    }

    // B-02：凭据自身 scope/authScheme/fingerprint 与期望 scope 一致性（仅当凭据携带
    //   这些元数据时强制；旧 fake fixture 无这些字段时保持兼容）。
    if (_isObj(cred.scope)) {
      const cScope = _normalizeScope(cred.scope);
      if (cScope.accountType && cScope.accountType !== 'unknown' && expectedScope.accountType &&
          expectedScope.accountType !== 'unknown' && cScope.accountType !== expectedScope.accountType) {
        return _fail('scope_mismatch', {
          scopeDetail: { field: 'accountType', expected: expectedScope, actual: cScope },
          credentialId: cid
        });
      }
      if (cScope.region && expectedScope.region && cScope.region !== expectedScope.region) {
        return _fail('scope_mismatch', {
          scopeDetail: { field: 'region', expected: expectedScope, actual: cScope },
          credentialId: cid
        });
      }
      if (cScope.workspaceId && cScope.workspaceId !== (expectedScope.workspaceId || '')) {
        // 期望 scope 未指定 workspace 但凭据有 workspace 时，仅在 capability 要求 workspace 时拒绝。
        const wsRequired = !!(cap && _isObj(cap.requirements) && cap.requirements.workspaceRequired === true);
        if (wsRequired || expectedScope.workspaceId) {
          return _fail('scope_mismatch', {
            scopeDetail: { field: 'workspaceId', expected: expectedScope, actual: cScope },
            credentialId: cid
          });
        }
      }
    }
    if (cred.authScheme !== undefined && cred.authScheme !== null && _str(cred.authScheme)) {
      const expectedAuth = _str(info.authScheme || (cap && (cap.authScheme || cap.authAdapter)));
      if (expectedAuth && _str(cred.authScheme) !== expectedAuth) {
        return _fail('auth_scheme_mismatch', { credentialId: cid });
      }
    }
    // B-02：凭据产品范围必须显式包含当前 Provider 能力所需产品（同 issuer 非语音产品拒绝）。
    //   真实 Registry 凭据把产品列表放在 scope.apiProducts/productScope；兼容旧 fake 无产品元数据时跳过。
    const _products = [];
    (function collect(v) {
      if (Array.isArray(v)) { for (const p of v) { const s = _str(p); if (s && _products.indexOf(s) < 0) _products.push(s); } }
    })(cred.apiProducts);
    (function collect(v) {
      if (Array.isArray(v)) { for (const p of v) { const s = _str(p); if (s && _products.indexOf(s) < 0) _products.push(s); } }
    })(cred.productScope);
    if (_isObj(cred.scope)) {
      (function collect(v) {
        if (Array.isArray(v)) { for (const p of v) { const s = _str(p); if (s && _products.indexOf(s) < 0) _products.push(s); } }
      })(cred.scope.apiProducts);
      (function collect(v) {
        if (Array.isArray(v)) { for (const p of v) { const s = _str(p); if (s && _products.indexOf(s) < 0) _products.push(s); } }
      })(cred.scope.productScope);
    }
    const _hasProductMeta = _isObj(cred.scope) || cred.apiProduct !== undefined || Array.isArray(cred.apiProducts) || Array.isArray(cred.productScope);
    if (_hasProductMeta) {
      const expectedProduct = _str(info.apiProduct || (cap && cap.apiProduct));
      if (cred.apiProduct !== undefined && cred.apiProduct !== null && _str(cred.apiProduct) && _str(cred.apiProduct) !== expectedProduct) {
        return _fail('api_product_mismatch', { credentialId: cid });
      }
      if (!expectedProduct || _products.indexOf(expectedProduct) < 0) {
        return _fail('api_product_mismatch', { credentialId: cid });
      }
    }
    if (cred.scopeFingerprint !== undefined && cred.scopeFingerprint !== null && _str(cred.scopeFingerprint)) {
      let computed = '';
      try {
        const scopeMod = require('../ai/registry');
        const normFn = scopeMod && typeof scopeMod.normalizeScope === 'function' ? scopeMod.normalizeScope : null;
        const fpFn = scopeMod && typeof scopeMod.computeScopeFingerprint === 'function' ? scopeMod.computeScopeFingerprint : null;
        if (fpFn) {
          const normed = normFn ? normFn(_isObj(cred.scope) ? cred.scope : {}) : (_isObj(cred.scope) ? cred.scope : {});
          computed = fpFn(cred.issuer, normed, cred.authScheme || (cred.auth && cred.auth.authScheme) || '');
        }
      } catch (_e) { computed = ''; }
      if (computed && _str(cred.scopeFingerprint) !== computed) {
        return _fail('scope_fingerprint_mismatch', { credentialId: cid });
      }
    }

    const finalRef = { credentialId: cid, issuer: String(cred.issuer || refIssuer || (cap && cap.issuer) || '') };
    if (refIssuer && refIssuer !== finalRef.issuer) return _fail('issuer_mismatch', { credentialId: cid });

    // B-03：service/consumerStatus 缺失或异常必须 fail-closed。
    const service = (function () { try { return getService(); } catch (_e) { return null; } })();
    if (!service || typeof service.consumerStatus !== 'function') {
      return _fail('credential_service_unavailable', { credentialId: cid });
    }
    let context = _isObj(inp.context) ? Object.assign({}, inp.context) : {};
    // B-04：从期望 scope 推导策略 context（region/workspace/accountType），
    //   不依赖调用方空 context；显式传入的 context 字段不被覆盖。
    if (!_str(context.region) && expectedScope.region) context.region = expectedScope.region;
    if (!_str(context.workspaceId) && expectedScope.workspaceId) context.workspaceId = expectedScope.workspaceId;
    if (!_str(context.accountType) && expectedScope.accountType && expectedScope.accountType !== 'unknown') {
      context.accountType = expectedScope.accountType;
    }
    let st = null;
    let statusThrew = false;
    try {
      st = service.consumerStatus({
        capabilityId: info.capabilityId,
        consumerId: consumerIdForBinding,
        credentialRef: finalRef,
        providerAuthScheme: info.authScheme || undefined
      }, context);
    } catch (_e) { st = null; statusThrew = true; }
    if (statusThrew || !_isObj(st)) {
      return _fail('credential_service_unavailable', { credentialId: cid });
    }
    if (st.ok !== true) return _fail('credential_status_failed', { credentialId: cid });
    if (st.blocking === true) {
      const reason = _str(st.reasonCode) || 'credential_policy_blocked';
      return _fail(reason, {
        blocking: true,
        credentialId: cid,
        scopeDetail: st.scopeDetail || null
      });
    }
    return {
      ok: true,
      providerId: providerId,
      capabilityId: info.capabilityId,
      credentialRef: finalRef,
      operation: rec ? _public(rec) : null
    };
  }

  function markConfigSaved(input) {
    const inp = _isObj(input) ? input : {};
    const opId = _str(inp.operationId);
    const rec = opId ? _getRecord(opId) : null;
    if (!rec) return { ok: false, reasonCode: 'operation_not_found' };
    // A-04/A-07：CLOSED_STATES 不得被覆盖。
    if (rec.state === STATE.TERMINATED) return { ok: false, reasonCode: 'operation_terminated', operation: _public(rec) };
    if (rec.state === STATE.CONFIG_SAVED) return { ok: false, reasonCode: 'operation_closed', operation: _public(rec) };
    if (_opLockConflict(opId)) return { ok: false, reasonCode: 'operation_state_changed', conflict: true, operation: _public(rec) };
    rec.state = STATE.CONFIG_SAVED;
    rec.configSaved = true;
    rec.saveFailed = false;
    rec.requiresVerification = false;
    rec.lastErrorCode = null;
    if (inp.credentialRef && _isObj(inp.credentialRef)) {
      rec.credentialRef = { credentialId: _str(inp.credentialRef.credentialId), issuer: _str(inp.credentialRef.issuer) };
    }
    const c = _commit(rec);
    if (!c.saved) return { ok: false, reasonCode: c.conflict ? 'operation_state_changed' : 'operation_state_persist_failed', conflict: c.conflict === true, operation: _public(c.current || rec) };
    return { ok: true, operation: _public(rec) };
  }

  function markSaveFailed(input) {
    const inp = _isObj(input) ? input : {};
    const opId = _str(inp.operationId !== undefined ? inp.operationId : input);
    const rec = opId ? _getRecord(opId) : null;
    if (!rec) return { ok: false, reasonCode: 'operation_not_found' };
    if (CLOSED_STATES.indexOf(rec.state) >= 0) return { ok: false, reasonCode: 'operation_closed', operation: _public(rec) };
    if (_opLockConflict(opId)) return { ok: false, reasonCode: 'operation_state_changed', conflict: true, operation: _public(rec) };
    rec.state = STATE.FAILED_PENDING_RECOVERY;
    rec.configSaved = false;
    rec.saveFailed = true;
    rec.requiresVerification = true;
    rec.lastErrorCode = _str(inp.errorCode || inp.reasonCode) || 'config_save_failed';
    const c = _commit(rec);
    if (!c.saved) return { ok: false, reasonCode: c.conflict ? 'operation_state_changed' : 'operation_state_persist_failed', conflict: c.conflict === true, operation: _public(c.current || rec) };
    return { ok: true, operation: _public(rec) };
  }

  async function terminate(input) {
    const inp = typeof input === 'string' ? { operationId: input } : (_isObj(input) ? input : {});
    let targetId = _str(inp.operationId);
    if (targetId && !_getRecord(targetId)) targetId = '';
    if (!targetId && _str(inp.providerId)) {
      const active = _findActive(_str(inp.providerId));
      if (active) targetId = active.operationId;
    }
    if (!targetId) return _fail('operation_not_found');
    return _runWithOpLock(targetId, function () { return _terminateUnlocked(inp, targetId); });
  }

  async function _terminateUnlocked(inp, targetId) {
    let rec = targetId ? _getRecord(targetId) : null;
    if (!rec) return _fail('operation_not_found');
    if (rec.state === STATE.TERMINATED) return { ok: true, alreadyTerminated: true, credentialDeleted: false, operation: _public(rec) };

    let expectedRev = _normalizeRevision(rec);
    const commitRec = function () {
      const gc = _guardCommit(rec, expectedRev);
      if (gc.ok) expectedRev = _normalizeRevision(rec);
      return gc;
    };
    const conflictResult = function (gc) {
      return _fail(gc.reasonCode || 'operation_state_changed', {
        conflict: gc.conflict === true,
        retryable: gc.conflict === true,
        operation: _public(gc.current || _getRecord(rec.operationId) || rec)
      });
    };

    const markVerificationFailure = function (code, extra) {
      if (CLOSED_STATES.indexOf(rec.state) < 0) {
        rec.requiresVerification = true;
        rec.mirrorState = 'failed';
        if (!rec.lastErrorCode) rec.lastErrorCode = code;
        const gc = commitRec();
        if (!gc.ok) {
          // Repair 009 / N3：持久化失败必须显式传播，不得当作成功或吞掉异常。
          if (gc.conflict) {
            // CAS 冲突：重读按最新状态判断（返回冲突，交由上层重试/重读）。
            return _fail(gc.reasonCode || 'operation_state_changed', Object.assign({
              conflict: true,
              operation: _public(gc.current || _getRecord(rec.operationId) || rec)
            }, extra || {}));
          }
          return _fail(gc.reasonCode || 'operation_state_persist_failed', Object.assign({
            operation: _public(rec),
            retryable: true,
            persistFailed: true,
            causeReasonCode: code
          }, extra || {}));
        }
      }
      return _fail(code, Object.assign({ operation: _public(rec) }, extra || {}));
    };

    // A-01/A-03/A-06：先对账 Registry，合并本地/Registry 凭据 ID。
    _reconcileInternal(rec, true);
    const reg = _safeRegistry();
    // A-01/A-09：Registry 不可用即无法确认是否存在待清理凭据，先 fail-closed。
    if (!reg) {
      return markVerificationFailure('registry_unavailable', { retryable: true });
    }
    let regOp = null;
    let regError = false;
    let opQueryable = typeof reg.getOperation === 'function';
    if (opQueryable) {
      try { regOp = reg.getOperation(rec.opId); } catch (_e) { regOp = null; regError = true; }
    } else if (rec.state === STATE.CREATING || rec.credentialCreated || rec.credentialId || rec.credentialRef) {
      // 无 getOperation 无法对账创建中/带凭据操作，按不可用处理。
      regError = true;
    }
    if (regError) {
      return markVerificationFailure('registry_unavailable', { retryable: true });
    }
    const credentialId = _mergeCredentialId(rec, regOp, inp);

    if (!credentialId) {
      // A-01：Registry 返回有效操作但无法解析出凭据 ID，状态不确定，禁止直接终止。
      if (regOp) {
        return markVerificationFailure('operation_uncertain', { requiresVerification: true, retryable: true });
      }
      // Registry 可用且确认不存在对应操作/凭据：空操作可幂等关闭。
      rec.state = STATE.TERMINATED;
      rec.terminatedAt = _iso();
      rec.requiresVerification = false;
      rec.configSaved = false;
      rec.saveFailed = false;
      rec.registryUnavailable = false;
      rec.mirrorState = rec.mirrorState || 'none';
      rec.credentialRef = null;
      rec.credentialRefInvalid = false;
      const gcEmpty = commitRec();
      if (!gcEmpty.ok) return conflictResult(gcEmpty);
      return { ok: true, terminated: true, credentialDeleted: false, alreadyTerminated: false, operation: _public(rec) };
    }

    // 合并后的凭据 ID 回写本地（便于后续重试/审计）。
    rec.credentialId = String(credentialId);

    if (regError) {
      return markVerificationFailure('registry_unavailable');
    }

    let cred = null;
    let credReadError = false;
    if (reg && typeof reg.getCredential === 'function') {
      try { cred = reg.getCredential(credentialId); } catch (_e) { cred = null; credReadError = true; }
    } else if (reg) {
      // 无 getCredential 的 Registry 视为不可判定
      credReadError = true;
    }
    if (credReadError) return markVerificationFailure('registry_unavailable');

    const credentialAbsentOrDeleted = !cred || cred.status === 'deleted';
    const credentialPendingDelete = !!cred && (cred.status === 'deleting' || cred.status === 'delete_pending');

    const service = (function () { try { return getService(); } catch (_e) { return null; } })();
    const serviceReady = !!service && typeof service.revoke === 'function' && typeof service.delete === 'function';

    const bindingReleased = function () {
      if (!reg || typeof reg.getBinding !== 'function') return true;
      try {
        const b = reg.getBinding(rec.consumerId, rec.capabilityId);
        const boundCid = b && b.credentialRef ? _str(b.credentialRef.credentialId) : '';
        if (boundCid === String(credentialId)) return false;
      } catch (_e) {
        return false; // 无法确认绑定解除时 fail-closed
      }
      if (typeof reg.listBindings === 'function') {
        try {
          const rows = reg.listBindings({ credentialId: String(credentialId) }) ||
            reg.listBindings({});
          if (Array.isArray(rows)) {
            for (const row of rows) {
              const rc = row && row.credentialRef ? _str(row.credentialRef.credentialId) : '';
              if (rc === String(credentialId)) return false;
            }
          }
        } catch (_e) { return false; }
      }
      return true;
    };

    const finalizeTerminated = function (deleted) {
      rec.state = STATE.TERMINATED;
      rec.terminatedAt = _iso();
      rec.requiresVerification = false;
      rec.configSaved = false;
      rec.saveFailed = false;
      rec.mirrorState = 'failed';
      rec.credentialRef = null;
      rec.credentialRefInvalid = true;
      rec.credentialDeleted = deleted === true;
      rec.lastErrorCode = null;
      const gcFin = commitRec();
      if (!gcFin.ok) return conflictResult(gcFin);
      return { ok: true, terminated: true, credentialDeleted: deleted === true, operation: _public(rec) };
    };

    // Repair 009 / N2：凭据删除只能由 Registry 明确确认（缺失或 status==='deleted'）。
    //   getCredential 不可用/抛错/返回非对象/缺 status 一律视为无法确认，不得当作已删除；
    //   恢复可读后再次终止会重新校验并前向收敛。
    const verifyCredentialGone = function () {
      if (!reg || typeof reg.getCredential !== 'function') {
        return { confirmed: false, reasonCode: 'registry_unavailable', retryable: true };
      }
      let cur;
      try { cur = reg.getCredential(String(credentialId)); }
      catch (_e) { return { confirmed: false, reasonCode: 'registry_unavailable', retryable: true }; }
      if (cur === null || cur === undefined) return { confirmed: true };
      if (!_isObj(cur)) return { confirmed: false, reasonCode: 'registry_unavailable', retryable: true };
      if (typeof cur.status !== 'string' || !cur.status) {
        return { confirmed: false, reasonCode: 'registry_unavailable', retryable: true };
      }
      if (cur.status === 'deleted') return { confirmed: true };
      return { confirmed: false, reasonCode: 'credential_not_deleted', waiting: true, retryable: true };
    };

    // A-03：凭据已删除/不存在：确认绑定解除后收敛为 terminated（不重试 revoke 造成永久失败）。
    if (credentialAbsentOrDeleted) {
      if (!bindingReleased()) {
        return markVerificationFailure('binding_not_released', { credentialId: String(credentialId) });
      }
      return finalizeTerminated(true);
    }

    // A-02：deleting/delete_pending 属于等待清理终态，不得置 terminated，保留可重试。
    if (credentialPendingDelete) {
      return markVerificationFailure(cred.status === 'delete_pending' ? 'credential_delete_pending' : 'credential_deleting', {
        credentialId: String(credentialId),
        waiting: true,
        retryable: true
      });
    }

    if (!serviceReady) {
      return markVerificationFailure('credential_service_unavailable', { credentialId: String(credentialId) });
    }

    let revokeRes = null;
    try { revokeRes = await service.revoke({ credentialId: String(credentialId) }); }
    catch (_e) { return markVerificationFailure('credential_revoke_failed', { credentialId: String(credentialId) }); }
    const revokeCode = (revokeRes && _str(revokeRes.reasonCode || revokeRes.errorCode)) || '';
    if (revokeRes && revokeRes.ok !== true) {
      if (revokeCode === 'credential_deleted') {
        // 已删除：必须经 Registry 明确确认删除后再收敛；无法确认时 fail-closed 可重试。
        const goneRev = verifyCredentialGone();
        if (!goneRev.confirmed) {
          return markVerificationFailure(goneRev.reasonCode || 'registry_unavailable', {
            credentialId: String(credentialId),
            waiting: goneRev.waiting === true,
            retryable: true
          });
        }
        if (!bindingReleased()) return markVerificationFailure('binding_not_released', { credentialId: String(credentialId) });
        return finalizeTerminated(true);
      }
      if (revokeRes.waiting === true || revokeRes.ok === true) {
        // fallthrough 不会到这里
      }
      const waitingCodes = ['waiting_for_leases', 'credential_deleting', 'credential_delete_pending', 'delete_pending', 'deleting'];
      if (revokeRes.waiting === true || waitingCodes.indexOf(revokeCode) >= 0) {
        return markVerificationFailure(revokeCode || 'waiting_for_leases', {
          credentialId: String(credentialId),
          waiting: true,
          retryable: true,
          revokeResult: revokeRes || null
        });
      }
      return markVerificationFailure(revokeCode || 'credential_revoke_failed', {
        credentialId: String(credentialId),
        revokeResult: revokeRes || null
      });
    }

    let deleteRes = null;
    try { deleteRes = await service.delete({ credentialId: String(credentialId), unbindAllConfirmed: true }); }
    catch (_e) { return markVerificationFailure('credential_delete_failed', { credentialId: String(credentialId) }); }
    const deleteCode = (deleteRes && _str(deleteRes.reasonCode || deleteRes.errorCode)) || '';

    if (!deleteRes || deleteRes.ok !== true) {
      if (deleteCode === 'credential_deleted') {
        const goneDel = verifyCredentialGone();
        if (!goneDel.confirmed) {
          return markVerificationFailure(goneDel.reasonCode || 'registry_unavailable', {
            credentialId: String(credentialId),
            waiting: goneDel.waiting === true,
            retryable: true
          });
        }
        if (!bindingReleased()) return markVerificationFailure('binding_not_released', { credentialId: String(credentialId) });
        return finalizeTerminated(true);
      }
      const waitingCodes = ['waiting_for_leases', 'credential_deleting', 'credential_delete_pending', 'delete_pending', 'deleting'];
      if ((deleteRes && deleteRes.waiting === true) || waitingCodes.indexOf(deleteCode) >= 0 ||
          (deleteRes && (deleteRes.status === 'deleting' || deleteRes.status === 'delete_pending'))) {
        return markVerificationFailure(deleteCode || 'waiting_for_leases', {
          credentialId: String(credentialId),
          waiting: true,
          retryable: true,
          deleteResult: deleteRes || null
        });
      }
      return markVerificationFailure(deleteCode || 'credential_delete_failed', {
        credentialId: String(credentialId),
        deleteResult: deleteRes || null
      });
    }

    // delete 返回 ok:true 但存在 waiting/queued/pending/deleteState 语义时同样不得终止。
    const deleteWaiting = deleteRes.waiting === true ||
      deleteRes.queued === true ||
      deleteRes.pending === true ||
      _str(deleteRes.deleteState) === 'deleting' ||
      _str(deleteRes.deleteState) === 'delete_pending' ||
      deleteRes.status === 'deleting' || deleteRes.status === 'delete_pending';
    if (deleteWaiting) {
      return markVerificationFailure(deleteCode || 'waiting_for_leases', {
        credentialId: String(credentialId),
        waiting: true,
        retryable: true,
        deleteResult: deleteRes || null
      });
    }

    // 仅当 Registry 明确确认凭据已删除且绑定解除后收敛 terminated。
    const goneAfterDelete = verifyCredentialGone();
    if (!goneAfterDelete.confirmed) {
      return markVerificationFailure(goneAfterDelete.reasonCode || 'credential_not_deleted', {
        credentialId: String(credentialId),
        waiting: goneAfterDelete.waiting === true,
        retryable: true
      });
    }
    if (!bindingReleased()) {
      return markVerificationFailure('binding_not_released', { credentialId: String(credentialId) });
    }
    return finalizeTerminated(true);
  }

  // ================= Repair 004 / P0-2：replace 身份解析 / 快照 / 恢复 =================

  function _resolveOldForReplace(old) {
    const reg = _safeRegistry();
    if (!reg) return { ok: false, reasonCode: 'registry_unavailable' };
    if (typeof reg.getOperation !== 'function') return { ok: false, reasonCode: 'registry_unavailable' };
    let regOp;
    try { regOp = reg.getOperation(old.opId); } catch (_e) { return { ok: false, reasonCode: 'registry_unavailable' }; }
    if (regOp !== null && regOp !== undefined && !_isObj(regOp)) {
      return { ok: false, reasonCode: 'operation_uncertain' };
    }
    const regCid = regOp
      ? (_str(regOp.credentialId) || _str(regOp.operationSnapshot && regOp.operationSnapshot.credentialId))
      : '';
    const localCid = _mergeCredentialId(old, null, null);
    if (regOp && !regCid) return { ok: false, reasonCode: 'operation_uncertain' };
    if (localCid && regCid && localCid !== regCid) return { ok: false, reasonCode: 'operation_uncertain' };
    const oldCid = regCid || localCid;
    if (!oldCid && old.credentialCreated === true) return { ok: false, reasonCode: 'operation_uncertain' };

    let oldIssuer = _str(old.issuer);
    if (oldCid) {
      if (typeof reg.getCredential !== 'function') return { ok: false, reasonCode: 'registry_unavailable' };
      let cred = null;
      try { cred = reg.getCredential(oldCid); } catch (_e) { return { ok: false, reasonCode: 'registry_unavailable' }; }
      if (!cred) return { ok: false, reasonCode: 'credential_not_found' };
      const status = _str(cred.status) || 'unknown';
      if (status !== 'active') return { ok: false, reasonCode: 'credential_' + status };
      oldIssuer = _str(cred.issuer) || oldIssuer;
    }

    const bindings = [];
    const seen = {};
    const addBinding = function (row, fallback) {
      const fb = fallback || {};
      const base = _isObj(row) ? row : {};
      const consumerId = _str(base.consumerId) || _str(fb.consumerId);
      const capabilityId = _str(base.capabilityId) || _str(fb.capabilityId);
      if (!consumerId || !capabilityId) return;
      const ref = _isObj(base.credentialRef) ? base.credentialRef : {};
      const rc = _str(ref.credentialId);
      if (rc && String(rc) !== String(oldCid)) return;
      const key = consumerId + '|' + capabilityId;
      if (seen[key]) return;
      seen[key] = true;
      bindings.push({
        consumerId: consumerId,
        capabilityId: capabilityId,
        providerId: _str(base.providerId) || _str(fb.providerId) || _str(old.providerId) || '',
        credentialId: String(oldCid),
        issuer: _str(ref.issuer) || _str(fb.issuer) || oldIssuer || '',
        boundScope: _isObj(base.boundScope) ? _clone(base.boundScope) : null
      });
    };

    if (oldCid) {
      const oldConsumer = _str(old.consumerId);
      const oldCapability = _str(old.capabilityId);
      if (!oldConsumer || !oldCapability) return { ok: false, reasonCode: 'operation_uncertain' };
      if (typeof reg.getBinding !== 'function') return { ok: false, reasonCode: 'registry_unavailable' };
      let primary = null;
      try { primary = reg.getBinding(oldConsumer, oldCapability); } catch (_e) { return { ok: false, reasonCode: 'registry_unavailable' }; }
      if (primary !== null && primary !== undefined && !_isObj(primary)) {
        return { ok: false, reasonCode: 'registry_unavailable' };
      }
      // 旧操作自身 consumer/capability 始终进入快照：即便当前绑定已被新凭据覆盖或缺失，
      // 也不能用“删除新凭据后绑定为空”真空掩盖旧绑定未恢复。
      addBinding({
        consumerId: oldConsumer,
        capabilityId: oldCapability,
        providerId: old.providerId,
        credentialRef: { credentialId: String(oldCid), issuer: oldIssuer },
        boundScope: null
      }, {});
      if (primary && _isObj(primary.credentialRef) &&
          _str(primary.credentialRef.credentialId) === String(oldCid)) {
        const primKey = oldConsumer + '|' + oldCapability;
        for (const e of bindings) {
          if ((e.consumerId + '|' + e.capabilityId) === primKey) {
            if (_str(primary.providerId)) e.providerId = _str(primary.providerId);
            if (_isObj(primary.boundScope)) e.boundScope = _clone(primary.boundScope);
            if (_str(primary.credentialRef.issuer)) e.issuer = _str(primary.credentialRef.issuer);
            break;
          }
        }
      }
      if (typeof reg.listBindings === 'function') {
        let rows;
        try { rows = reg.listBindings({ credentialId: String(oldCid) }); } catch (_e) { return { ok: false, reasonCode: 'registry_unavailable' }; }
        if (rows !== null && rows !== undefined && !Array.isArray(rows)) {
          return { ok: false, reasonCode: 'registry_unavailable' };
        }
        if (Array.isArray(rows)) rows.forEach(function (row) { addBinding(row, {}); });
      }
    }

    const merged = _clone(old);
    if (oldCid) {
      merged.credentialId = String(oldCid);
      merged.credentialCreated = true;
      merged.credentialRefInvalid = false;
      merged.credentialRef = { credentialId: String(oldCid), issuer: oldIssuer || _str(old.issuer) || '' };
    }
    return {
      ok: true,
      credentialId: oldCid || '',
      issuer: oldIssuer || '',
      bindings: bindings,
      recordSnapshot: merged
    };
  }

  // Repair 005 / P0-2：在 replace 任何破坏性操作前写入初始 replaceRecovery 快照。
  //   fail-closed：持久化失败/冲突时返回 ok:false，调用方必须禁止继续 replace。
  function _initReplaceRecovery(newOpId, recovery) {
    const rec = _getRecord(newOpId);
    if (!rec) return { ok: false, saved: false, conflict: false, reasonCode: 'operation_not_found', rec: null };
    if (CLOSED_STATES.indexOf(rec.state) >= 0) {
      return { ok: false, saved: false, conflict: false, reasonCode: 'operation_closed', rec: rec };
    }
    rec.replaceRecovery = _clone(recovery);
    const c = _commit(rec);
    if (!c.saved) {
      return {
        ok: false, saved: false, conflict: c.conflict === true,
        reasonCode: c.conflict ? 'operation_state_changed' : 'operation_state_persist_failed',
        rec: c.current || rec
      };
    }
    return { ok: true, saved: true, conflict: false, rec: rec, recovery: _clone(rec.replaceRecovery) };
  }

  function _writeReplaceRecovery(newOpId, patch) {
    const rec = _getRecord(newOpId);
    if (!rec) return { ok: false, saved: false, reasonCode: 'operation_not_found', rec: null };
    if (!_isObj(rec.replaceRecovery)) return { ok: false, saved: false, reasonCode: 'replace_recovery_not_found', rec: rec };
    const rr = rec.replaceRecovery;
    const p = patch || {};
    for (const k of Object.keys(p)) rr[k] = p[k];
    rr.updatedAt = _iso();
    const c = _commit(rec);
    if (!c.saved) {
      return {
        ok: false, saved: false,
        conflict: c.conflict === true,
        reasonCode: c.conflict ? 'operation_state_changed' : 'operation_state_persist_failed',
        rec: c.current || rec
      };
    }
    return { ok: true, saved: true, rec: rec, recovery: _clone(rr) };
  }

  async function _rollbackNewCredentialRecord(newOpId) {
    const result = {
      attempted: true,
      credentialId: null,
      revoked: false,
      deleted: false,
      bindingsRemoved: false,
      credentialStatus: null,
      ok: false,
      reasonCode: null
    };
    const cur = _getRecord(newOpId);
    const recRR = cur && _isObj(cur.replaceRecovery) ? cur.replaceRecovery : {};
    const oldCidGuard = _str(recRR.oldCredentialId);
    // Repair 005 / P0-2：新凭据 ID 必须合并本地记录 + replaceRecovery + 权威 Registry
    //   （覆盖“新凭据已创建但响应丢失/本地尚未落盘 credentialId”的崩溃窗口）。
    const regPre = _safeRegistry();
    if (!regPre) {
      result.reasonCode = 'registry_unavailable';
      result.registryUnavailable = true;
      return result;
    }
    let regOpNew = null;
    let regOpNewErr = false;
    if (cur && typeof regPre.getOperation === 'function') {
      try { regOpNew = regPre.getOperation(cur.opId); } catch (_e) { regOpNew = null; regOpNewErr = true; }
    }
    if (regOpNewErr) {
      result.reasonCode = 'registry_unavailable';
      result.registryUnavailable = true;
      return result;
    }
    const newCid = (cur ? _mergeCredentialId(cur, regOpNew, null) : '') || _str(recRR.newCredentialId);
    result.credentialId = newCid || null;
    if (newCid && oldCidGuard && String(newCid) === oldCidGuard) {
      // 防御：回滚绝不能把旧凭据当作新凭据删除。
      result.reasonCode = 'new_credential_equals_old';
      result.oldCredentialProtected = true;
      return result;
    }
    if (!newCid) {
      if (regOpNew) {
        // Registry 存在该新操作但无法解析凭据 ID：不确定，禁止乐观关闭。
        if (cur) {
          if (CLOSED_STATES.indexOf(cur.state) < 0) cur.state = STATE.FAILED_PENDING_RECOVERY;
          cur.saveFailed = true;
          cur.requiresVerification = true;
          cur.lastErrorCode = 'operation_uncertain';
          const cUnc = _commit(cur);
          if (!cUnc.saved) {
            result.reasonCode = cUnc.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
            return result;
          }
        }
        result.reasonCode = 'operation_uncertain';
        return result;
      }
      if (cur) {
        cur.state = STATE.TERMINATED;
        cur.terminatedAt = _iso();
        cur.lastErrorCode = 'replace_rolled_back';
        cur.requiresVerification = false;
        cur.configSaved = false;
        cur.saveFailed = false;
        cur.mirrorState = 'failed';
        cur.credentialRef = null;
        cur.credentialRefInvalid = true;
        const c = _commit(cur);
        if (!c.saved) {
          result.reasonCode = c.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
          return result;
        }
      }
      result.deleted = true;
      result.ok = true;
      return result;
    }
    const service = (function () { try { return getService(); } catch (_e) { return null; } })();
    if (service && typeof service.revoke === 'function') {
      try {
        const rr = await service.revoke({ credentialId: String(newCid) });
        const rcode = rr && _str(rr.reasonCode || rr.errorCode);
        result.revoked = !!(rr && rr.ok === true) || rcode === 'credential_deleted';
        if (rr && rr.ok !== true && rcode) result.revokeReasonCode = rcode;
      } catch (_e) { result.revokeThrew = true; }
    } else {
      result.revokeUnavailable = true;
    }
    if (service && typeof service.delete === 'function') {
      try {
        const dr = await service.delete({ credentialId: String(newCid), unbindAllConfirmed: true });
        const dcode = dr && _str(dr.reasonCode || dr.errorCode);
        result.deleted = !!(dr && dr.ok === true) || dcode === 'credential_deleted';
        if (dr && dr.ok !== true && dcode) result.deleteReasonCode = dcode;
        if (dr && (dr.waiting === true || dr.status === 'deleting' || dr.status === 'delete_pending')) {
          result.deleteWaiting = true;
        }
      } catch (_e) { result.deleteThrew = true; }
    } else {
      result.deleteUnavailable = true;
    }
    // 检查 Registry 中该新凭据的实际状态（不采信返回值自述）。
    const reg = _safeRegistry();
    let credState = 'unknown';
    if (!reg) {
      credState = 'unknown';
      result.registryUnavailable = true;
    } else {
      try {
        let c = null;
        if (typeof reg.getCredential === 'function') c = reg.getCredential(String(newCid));
        credState = c ? _str(c.status) : 'missing';
      } catch (_e) { credState = 'unknown'; }
    }
    result.credentialStatus = credState;
    const deletedConfirmed = credState === 'deleted' || credState === 'missing';
    result.deleted = deletedConfirmed;
    // 仅移除指向新凭据的残留绑定；旧凭据/其他 consumer 的绑定不受影响。
    if (reg) {
      try {
        const rows = typeof reg.listBindings === 'function' ? reg.listBindings({ credentialId: String(newCid) }) : null;
        if (Array.isArray(rows)) {
          let removedAny = false;
          for (const row of rows) {
            const rc = row && _isObj(row.credentialRef) ? _str(row.credentialRef.credentialId) : '';
            if (rc !== String(newCid)) continue;
            if (typeof reg.removeBinding === 'function') {
              try { reg.removeBinding(row.consumerId, row.capabilityId); removedAny = true; } catch (_e) {}
            } else if (typeof reg.removeBindingsForCredential === 'function') {
              try { reg.removeBindingsForCredential(String(newCid)); removedAny = true; break; } catch (_e) {}
            } else {
              removedAny = true;
              break;
            }
          }
          result.bindingsRemoved = removedAny;
        }
        if (typeof reg.removeBindingsForCredential === 'function') {
          try { reg.removeBindingsForCredential(String(newCid)); result.bindingsRemoved = true; } catch (_e) {}
        }
      } catch (_e) {}
    }
    if (!deletedConfirmed) {
      // 新凭据未能确认删除：保持新操作 failed_pending_recovery / requiresVerification，不伪装成功。
      const failRec = _getRecord(newOpId);
      if (failRec) {
        if (CLOSED_STATES.indexOf(failRec.state) < 0) failRec.state = STATE.FAILED_PENDING_RECOVERY;
        failRec.saveFailed = true;
        failRec.requiresVerification = true;
        failRec.lastErrorCode = 'replace_rollback_failed';
        const cFail = _commit(failRec);
        if (!cFail.saved && cFail.conflict) {
          result.ok = false;
          result.reasonCode = 'operation_state_changed';
          result.conflict = true;
          return result;
        }
      }
      result.ok = false;
      result.reasonCode = 'replace_rollback_failed';
      return result;
    }
    const cur2 = _getRecord(newOpId);
    if (cur2) {
      cur2.state = STATE.TERMINATED;
      cur2.terminatedAt = _iso();
      cur2.lastErrorCode = 'replace_rolled_back';
      cur2.requiresVerification = false;
      cur2.configSaved = false;
      cur2.saveFailed = false;
      cur2.mirrorState = 'failed';
      cur2.credentialRef = null;
      cur2.credentialRefInvalid = true;
      const c2 = _commit(cur2);
      if (!c2.saved) {
        result.ok = false;
        result.conflict = c2.conflict === true;
        result.reasonCode = c2.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
        return result;
      }
    }
    result.ok = true;
    return result;
  }

  async function _restoreOldSnapshotBindings(recovery) {
    const rec = _isObj(recovery) ? recovery : {};
    const snapBindings = Array.isArray(rec.oldBindings) ? rec.oldBindings : [];
    const oldRecordSnapshot = _isObj(rec.oldRecordSnapshot) ? rec.oldRecordSnapshot : null;
    const oldCid = _str(rec.oldCredentialId);
    const oldOpId = _str(rec.oldOperationId);
    const result = {
      attempted: true,
      bindings: [],
      bindingsRestored: false,
      bindingsAttempted: snapBindings.length,
      recordRestored: false,
      ok: false,
      reasonCode: null
    };
    const reg = _safeRegistry();
    const service = (function () { try { return getService(); } catch (_e) { return null; } })();
    const verifyBound = function (b) {
      if (!reg || typeof reg.getBinding !== 'function') return false;
      try {
        const curB = reg.getBinding(b.consumerId, b.capabilityId);
        const curCid = curB && curB.credentialRef ? _str(curB.credentialRef.credentialId) : '';
        return curCid === String(b.credentialId);
      } catch (_e) { return false; }
    };
    let allBound = true;
    for (const b of snapBindings) {
      if (!b || !b.consumerId || !b.capabilityId) { allBound = false; continue; }
      let bound = verifyBound(b);
      let restoredBy = bound ? 'already_bound' : '';
      if (!bound) {
        if (service && typeof service.bind === 'function') {
          try {
            await service.bind({
              consumerId: b.consumerId,
              capabilityId: b.capabilityId,
              credentialId: b.credentialId,
              issuer: b.issuer,
              credentialRef: { credentialId: b.credentialId, issuer: b.issuer },
              productScopeConfirm: true
            });
          } catch (_e) {}
          if (verifyBound(b)) {
            bound = true;
            restoredBy = 'service.bind';
          }
        }
        if (!bound && reg && typeof reg.bindConsumer === 'function') {
          try {
            reg.bindConsumer({
              consumerId: b.consumerId,
              capabilityId: b.capabilityId,
              providerId: b.providerId || (oldRecordSnapshot && oldRecordSnapshot.providerId) || '',
              credentialId: b.credentialId,
              issuer: b.issuer,
              boundScope: b.boundScope || null
            });
          } catch (_e) {}
          if (verifyBound(b)) {
            bound = true;
            restoredBy = 'registry.bindConsumer';
          }
        }
        if (!bound) restoredBy = '';
      }
      result.bindings.push({
        consumerId: b.consumerId,
        capabilityId: b.capabilityId,
        restored: bound,
        by: restoredBy || null
      });
      if (!bound) allBound = false;
    }
    if (snapBindings.length === 0) {
      if (oldCid) {
        // 旧凭据存在却没有任何应恢复绑定：禁止用空快照真空为真。
        result.bindingsRestored = false;
        result.reasonCode = result.reasonCode || 'old_bindings_snapshot_empty';
      } else {
        result.bindingsRestored = true;
      }
    } else {
      result.bindingsRestored = allBound;
    }
    if (!result.bindingsRestored) result.reasonCode = result.reasonCode || 'old_bindings_restore_failed';

    // Repair 005：恢复结果必须通过 Registry 实际查询确认旧凭据仍有效（active）。
    let oldCredOk = true;
    if (oldCid) {
      oldCredOk = false;
      if (reg && typeof reg.getCredential === 'function') {
        try {
          const oc = reg.getCredential(oldCid);
          oldCredOk = !!(oc && _str(oc.status) === 'active');
        } catch (_e) { oldCredOk = false; }
      }
      if (!oldCredOk) {
        result.bindingsRestored = false;
        result.reasonCode = result.reasonCode || 'old_credential_not_active';
      }
    }
    result.oldCredentialActive = oldCredOk;

    // 恢复旧操作记录为快照状态并对账（仅基于恢复后的 Registry 事实）。
    const curOld = oldOpId ? _getRecord(oldOpId) : null;
    if (curOld && oldRecordSnapshot) {
      if (curOld.state === STATE.CONFIG_SAVED && result.bindingsRestored && oldCredOk) {
        // 已成功保存的旧状态：仅以 Registry 事实校验，不覆盖/回退其成功状态。
        const verifiedOld = _clone(curOld);
        _reconcileInternal(verifiedOld, true);
        const vRef = verifiedOld.credentialRef ? _str(verifiedOld.credentialRef.credentialId) : '';
        if (vRef === oldCid && verifiedOld.state === STATE.CONFIG_SAVED) {
          result.recordRestored = true;
          result.operation = _public(verifiedOld);
        } else {
          result.recordRestored = false;
          result.reasonCode = result.reasonCode || 'old_record_verification_failed';
        }
      } else {
        const restoredRec = _clone(oldRecordSnapshot);
        restoredRec.operationId = curOld.operationId;
        restoredRec.opId = curOld.opId || restoredRec.opId;
        _reconcileInternal(restoredRec, true);
        if (!result.bindingsRestored) {
          restoredRec.mirrorState = 'failed';
          restoredRec.requiresVerification = true;
          restoredRec.lastErrorCode = result.reasonCode || 'credential_ref_mirror_failed';
          restoredRec.state = STATE.FAILED_PENDING_RECOVERY;
        } else if (restoredRec.state !== STATE.MIRROR_SUCCEEDED && restoredRec.state !== STATE.CONFIG_SAVED) {
          // 对账已确认凭据与绑定，恢复为可 validateForSave 的可恢复状态。
          if (restoredRec.credentialCreated && restoredRec.credentialRef && restoredRec.mirrorState === 'succeeded') {
            restoredRec.state = STATE.MIRROR_SUCCEEDED;
          }
        }
        restoredRec.revision = _normalizeRevision(curOld);
        const gc = _guardCommit(restoredRec, _normalizeRevision(curOld));
        if (gc.ok) {
          result.recordRestored = true;
          result.operation = _public(restoredRec);
        } else {
          result.recordRestored = false;
          result.reasonCode = gc.conflict ? 'operation_state_changed' : (gc.reasonCode || 'operation_state_persist_failed');
          result.conflict = gc.conflict === true;
        }
      }
    } else if (curOld) {
      result.reasonCode = result.reasonCode || 'old_record_snapshot_missing';
    }
    result.ok = result.bindingsRestored === true && result.recordRestored === true && oldCredOk === true;
    if (!result.ok && !result.reasonCode) result.reasonCode = 'old_restore_incomplete';
    return result;
  }

  async function replace(input) {
    const inp = _isObj(input) ? input : {};
    const providerId = _str(inp.providerId);
    const explicitOldId = _str(inp.operationId);
    let oldHint = explicitOldId ? _getRecord(explicitOldId) : null;
    if (!oldHint && providerId) oldHint = _findActive(providerId);
    if (!oldHint) return _fail('operation_not_found');
    const lockOldId = oldHint.operationId;
    return _runWithOpLock(lockOldId, function () { return _replaceUnlocked(inp, oldHint.operationId); });
  }

  async function _replaceUnlocked(inp, oldHintId) {
    const providerId = _str(inp.providerId);
    let old = oldHintId ? _getRecord(oldHintId) : null;
    if (!old && _str(inp.providerId)) old = _findActive(_str(inp.providerId));
    if (!old) return _fail('operation_not_found');
    if (providerId && old.providerId !== providerId) return _fail('operation_provider_mismatch', { operation: _public(old) });
    if (CLOSED_STATES.indexOf(old.state) >= 0) return _fail('operation_closed', { operation: _public(old) });
    const newSecret = typeof inp.newSecret === 'string' ? inp.newSecret : '';
    if (!newSecret.trim()) {
      // A-05：无新密钥绝不终止旧操作/旧凭据。
      return _fail('replace_secret_required', {
        action: 'replace_prepared',
        previousOperation: _public(old),
        operation: null
      });
    }

    // P0-2：replace 开始、任何新建/绑定动作前，从可信来源（Registry）解析旧凭据身份与绑定。
    const resolved = _resolveOldForReplace(old);
    if (!resolved.ok) {
      return _fail(resolved.reasonCode || 'operation_uncertain', {
        action: 'replace_failed',
        previousOperation: _public(old)
      });
    }
    const oldCid = _str(resolved.credentialId);
    const oldIssuer = _str(resolved.issuer) || _str(old.issuer);
    const oldSnapshot = resolved.recordSnapshot;
    const oldBindingsSnapshot = resolved.bindings;

    const targetProvider = providerId || old.providerId;
    const prep = prepare({
      providerId: targetProvider,
      capabilityId: inp.capabilityId || old.capabilityId,
      scope: inp.scope || old.scope,
      label: inp.label || old.label,
      hasNewSecret: true,
      operationId: '',
      __forceNew: true,
      __replaceOf: old.operationId
    });
    if (!prep.ok) {
      return Object.assign({}, prep, { action: 'replace_failed', previousOperation: _public(old) });
    }
    const newOpId = prep.operation.operationId;
    const recovery = {
      version: 1,
      stage: 'prepared',
      newOperationId: newOpId,
      oldOperationId: old.operationId,
      oldOpId: old.opId,
      oldCredentialId: oldCid,
      oldCredentialExpected: !!oldCid,
      oldIssuer: oldIssuer,
      oldBindings: _clone(oldBindingsSnapshot),
      oldRecordSnapshot: _clone(oldSnapshot),
      newCredentialId: '',
      completed: false,
      rolledBack: false,
      lastErrorCode: null,
      createdAt: _iso(),
      updatedAt: _iso()
    };
    // Repair 005 / P0-2：快照必须在任何新凭据创建/旧凭据销毁/绑定变更前原子落盘；
    //   写入失败或冲突一律 fail-closed，禁止继续 replace（不改动旧操作/旧凭据/绑定）。
    const rrInit = _initReplaceRecovery(newOpId, recovery);
    if (!rrInit.ok) {
      const code = rrInit.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
      return _fail(code, {
        conflict: rrInit.conflict === true,
        action: 'replace_failed',
        previousOperation: _public(old),
        operation: _public(_getRecord(old.operationId) || old)
      });
    }

    return _runWithOpLock(newOpId, function () {
      return _replaceWithRecovery({
        inp: inp,
        old: old,
        oldCid: oldCid,
        oldIssuer: oldIssuer,
        oldSnapshot: oldSnapshot,
        newOpId: newOpId,
        newSecret: newSecret,
        prep: prep
      });
    });
  }

  async function _replaceWithRecovery(ctx) {
    const inp = ctx.inp;
    const old = ctx.old;
    const oldCid = ctx.oldCid;
    const newOpId = ctx.newOpId;
    const newSecret = ctx.newSecret;

    const updateRecovery = function (patch) {
      return _writeReplaceRecovery(newOpId, patch);
    };

    const preRec = _getRecord(newOpId);
    if (!preRec || !_isObj(preRec.replaceRecovery)) {
      return _fail('operation_state_persist_failed', {
        action: 'replace_failed',
        previousOperation: _public(old),
        operation: _public(_getRecord(old.operationId) || old)
      });
    }

    const created = await createCredential({ operationId: newOpId, newSecret: newSecret });
    if (!created.ok) {
      // Repair 006 / R3：即使 createCredential 返回失败，只要 Registry/响应表明新凭据或
      //   绑定可能已提交（bindingCommitted / mirrorFailed / credentialId），必须按权威
      //   Registry 实际状态收敛：前向完成或删除新凭据并恢复旧绑定/旧记录；状态不明保留 pending。
      const createdOpInfo = created.operation || _getRecord(newOpId) || null;
      const hasCommittedEvidence = created.bindingCommitted === true ||
        created.mirrorFailed === true ||
        !!_str(created.credentialId) ||
        !!_str(created.credentialRef && created.credentialRef.credentialId) ||
        !!(createdOpInfo && (createdOpInfo.credentialCreated === true || _str(createdOpInfo.credentialId)));
      if (hasCommittedEvidence) {
        const failureCode = _str(created.reasonCode || created.errorCode) || 'credential_create_failed';
        const conv = await _convergeReplaceFailure(newOpId, failureCode);
        return Object.assign({}, created, conv, {
          previousOperation: conv.previousOperation || _public(old),
          operation: conv.operation || created.operation || _public(_getRecord(newOpId)),
          rollback: conv.rollback || conv.rollbackResult
        });
      }
      // 创建确实未产生凭据：新操作回滚记录（不触碰旧绑定/旧记录）。
      const rbFail = await _rollbackNewCredentialRecord(newOpId);
      const ur = updateRecovery({
        stage: rbFail.ok ? 'rolled_back' : 'rolling_back_partial',
        oldCredentialId: oldCid || '',
        newCredentialId: rbFail.credentialId || '',
        rolledBack: rbFail.ok === true,
        completed: rbFail.ok === true,
        lastErrorCode: rbFail.ok ? null : (rbFail.reasonCode || 'replace_rollback_failed')
      });
      if (!ur.ok) {
        const code = ur.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
        return _fail(code, {
          conflict: ur.conflict === true,
          action: 'replace_recovery_pending',
          pending: true,
          retryable: true,
          previousOperation: _public(old),
          operation: _public(_getRecord(newOpId) || null),
          rollback: rbFail,
          recoveryPersisted: false
        });
      }
      return Object.assign({}, created, {
        action: 'replace_failed',
        pending: false,
        retryable: false,
        previousOperation: _public(old),
        operation: created.operation || _public(_getRecord(newOpId)),
        rollback: rbFail,
        recoveryPersisted: true
      });
    }
    // 新凭据已创建成功（或镜像失败但凭据存在）：只有凭据可用时才终止旧操作。
    const newCidAfter = _str(created.credentialId) || _str((created.credentialRef && created.credentialRef.credentialId) || '');
    if (created.mirrorFailed === true || created.mirrorSucceeded === false) {
      const conv = await _convergeReplaceFailure(newOpId, created.reasonCode || created.errorCode || 'credential_ref_mirror_failed');
      return Object.assign({}, created, conv, {
        previousOperation: conv.previousOperation || _public(old),
        operation: conv.operation || _public(_getRecord(newOpId))
      });
    }
    // Repair 006 / R4：新凭据创建后先持久化 new_created_incomplete，再持久化 terminating_old；
    //   任一步持久化失败都不得继续终止旧凭据，返回可重试 pending。
    const urCreated = updateRecovery({
      stage: 'new_created_incomplete',
      newCredentialId: newCidAfter,
      lastErrorCode: null,
      completed: false
    });
    if (!urCreated.ok) {
      const code = urCreated.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
      return _fail(code, {
        conflict: urCreated.conflict === true,
        action: 'replace_recovery_pending',
        pending: true,
        retryable: true,
        previousOperation: _public(old),
        operation: _public(_getRecord(newOpId) || created.operation || null),
        credentialId: newCidAfter,
        recoveryPersisted: false
      });
    }
    const urTerm = updateRecovery({
      stage: 'terminating_old',
      newCredentialId: newCidAfter,
      lastErrorCode: null
    });
    if (!urTerm.ok) {
      const code = urTerm.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
      return _fail(code, {
        conflict: urTerm.conflict === true,
        action: 'replace_recovery_pending',
        pending: true,
        retryable: true,
        previousOperation: _public(old),
        operation: _public(_getRecord(newOpId) || created.operation || null),
        credentialId: newCidAfter,
        recoveryPersisted: false
      });
    }
    const term = await terminate({ operationId: old.operationId });
    if (!term.ok) {
      // Repair 007 / ISS-006：terminate 返回失败不代表旧凭据仍有效或新凭据未生效。
      //   必须先按 Registry 权威实态选择：前向收敛 / 保留 pending / 回滚，禁止无条件回滚新凭据。
      const regAfterTerm = _safeRegistry();
      if (!regAfterTerm || typeof regAfterTerm.getCredential !== 'function') {
        return _fail('registry_unavailable', {
          action: 'replace_recovery_pending', pending: true, retryable: true,
          terminate: term,
          previousOperation: _public(_getRecord(old.operationId) || old),
          operation: _public(_getRecord(newOpId) || null),
          recoveryPersisted: false
        });
      }
      let oldStatusAfterTerm = 'none';
      let newStatusAfterTerm = 'missing';
      try {
        if (oldCid) {
          const ocAfterTerm = regAfterTerm.getCredential(oldCid);
          oldStatusAfterTerm = ocAfterTerm ? (_str(ocAfterTerm.status) || 'unknown') : 'missing';
        }
        if (newCidAfter) {
          const ncAfterTerm = regAfterTerm.getCredential(newCidAfter);
          newStatusAfterTerm = ncAfterTerm ? (_str(ncAfterTerm.status) || 'unknown') : 'missing';
        }
      } catch (_eTermReg) {
        return _fail('registry_unavailable', {
          action: 'replace_recovery_pending', pending: true, retryable: true,
          terminate: term,
          previousOperation: _public(_getRecord(old.operationId) || old),
          operation: _public(_getRecord(newOpId) || null),
          recoveryPersisted: false
        });
      }
      const oldTrustedGoneAfterTerm = oldCid !== '' && recoveryCoord.isTrustedOldCredentialGoneStatus(oldStatusAfterTerm);
      const oldStillActiveOrAbsent = oldCid === '' || oldStatusAfterTerm === 'active';
      if (!oldStillActiveOrAbsent) {
        if (oldTrustedGoneAfterTerm && newCidAfter && newStatusAfterTerm === 'active') {
          // 旧凭据已被可靠确认终态、新凭据 active：前向收敛，绝不删除有效新凭据。
          const newRecForForward = _getRecord(newOpId) || preRec;
          const fwd = await _forwardCompleteReplace(newOpId, newRecForForward, old.operationId, oldCid, newCidAfter);
          const fwdOut = Object.assign({}, fwd, { terminate: term, replacedOperationId: newOpId });
          if (!fwdOut.credentialId) fwdOut.credentialId = newCidAfter;
          if (!fwdOut.credentialRef) {
            const fwdRec = _getRecord(newOpId) || newRecForForward;
            fwdOut.credentialRef = (fwdRec && fwdRec.credentialRef)
              ? Object.assign({}, fwdRec.credentialRef)
              : { credentialId: newCidAfter, issuer: _str(newRecForForward && newRecForForward.issuer) };
          }
          return fwdOut;
        }
        if (oldTrustedGoneAfterTerm) {
          const markNewInactive = _markReplaceRecoveryPending(newOpId, 'terminating_old', 'new_credential_not_active');
          return _fail('new_credential_not_active', {
            action: 'replace_recovery_pending', pending: true, retryable: true,
            terminate: term,
            previousOperation: _public(_getRecord(old.operationId) || old),
            operation: _public(_getRecord(newOpId) || null),
            recoveryPersisted: markNewInactive.ok === true
          });
        }
        // revoking / deleting / delete_pending / pending / unknown 等未决状态：
        //   不得视为已消失，保留 pending，不回滚、不删除新凭据。
        const markUncertain = _markReplaceRecoveryPending(newOpId, 'terminating_old', 'old_credential_state_uncertain');
        return _fail('old_credential_state_uncertain', {
          action: 'replace_recovery_pending', pending: true, retryable: true,
          terminate: term,
          previousOperation: _public(_getRecord(old.operationId) || old),
          operation: _public(_getRecord(newOpId) || null),
          recoveryPersisted: markUncertain.ok === true
        });
      }
      // A-05：旧凭据仍 active（或从未有旧凭据）-> 回滚新凭据、移除新凭据残留绑定、恢复旧绑定与旧操作记录。
      const urRbStart = updateRecovery({
        stage: 'rolling_back',
        newCredentialId: newCidAfter,
        lastErrorCode: term.reasonCode || 'terminate_failed'
      });
      if (!urRbStart.ok) {
        const startCode = urRbStart.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
        return _fail(startCode, {
          conflict: urRbStart.conflict === true,
          action: 'replace_recovery_pending',
          pending: true,
          retryable: true,
          terminate: term,
          previousOperation: _public(old),
          operation: _public(_getRecord(newOpId) || null),
          recoveryPersisted: false
        });
      }
      const rb = await _rollbackNewCredentialRecord(newOpId);
      const rr = _getRecord(newOpId);
      const recoveryNow = rr && _isObj(rr.replaceRecovery) ? rr.replaceRecovery : null;
      const oldRestore = recoveryNow
        ? await _restoreOldSnapshotBindings(recoveryNow)
        : {
            attempted: true,
            bindings: [],
            bindingsRestored: false,
            bindingsAttempted: 0,
            recordRestored: false,
            ok: false,
            reasonCode: 'replace_recovery_missing'
          };
      const fullyRestored = rb.ok === true && oldRestore.ok === true;
      const ur = updateRecovery({
        stage: fullyRestored ? 'restored' : 'rolling_back_partial',
        newCredentialId: rb.credentialId || newCidAfter,
        rolledBack: rb.ok === true,
        completed: fullyRestored,
        lastErrorCode: fullyRestored
          ? null
          : (rb.ok ? (oldRestore.reasonCode || 'old_restore_incomplete') : (rb.reasonCode || 'replace_rollback_failed'))
      });
      const oldAfter = _getRecord(old.operationId) || old;
      if (!ur.ok) {
        const urCode = ur.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
        return _fail(urCode, {
          conflict: ur.conflict === true,
          action: 'replace_recovery_pending',
          pending: true,
          retryable: true,
          rollback: rb,
          oldRestore: oldRestore,
          terminate: term,
          oldRestoreReasonCode: oldRestore.ok ? null : (oldRestore.reasonCode || null),
          previousOperation: _public(oldAfter),
          operation: _public(_getRecord(newOpId) || null),
          recoveryPersisted: false
        });
      }
      const base = fullyRestored
        ? Object.assign({}, term, {
            ok: false,
            reasonCode: term.reasonCode || 'terminate_failed',
            action: 'replace_failed',
            rollback: rb,
            oldRestore: oldRestore,
            previousOperation: _public((oldRestore && oldRestore.operation) || oldAfter),
            operation: _public(_getRecord(newOpId) || null),
            recoveryPersisted: ur.ok === true
          })
        : Object.assign({}, term, {
            ok: false,
            // 新凭据已回滚但旧绑定/记录未完全恢复：保留主错误码（不覆盖主错误），
            // 由 oldRestore.ok=false + oldRestoreReasonCode 显式暴露部分失败；
            // 持久化失败属于更严重的 fail-closed 状态，单独上报。
            reasonCode: rb.ok
              ? (oldRestore.reasonCode === 'operation_state_persist_failed'
                  ? 'operation_state_persist_failed'
                  : (term.reasonCode || 'terminate_failed'))
              : 'replace_rollback_failed',
            errorCode: rb.ok
              ? (oldRestore.reasonCode === 'operation_state_persist_failed'
                  ? 'operation_state_persist_failed'
                  : (term.reasonCode || 'terminate_failed'))
              : 'replace_rollback_failed',
            oldRestoreReasonCode: oldRestore.ok ? null : (oldRestore.reasonCode || null),
            action: 'replace_failed',
            rollback: rb,
            oldRestore: oldRestore,
            previousOperation: _public(oldAfter),
            operation: _public(_getRecord(newOpId) || null),
            recoveryPersisted: ur.ok === true
          });
      return base;
    }
    const urCommit = updateRecovery({
      stage: 'committed',
      newCredentialId: newCidAfter,
      completed: true,
      rolledBack: false,
      lastErrorCode: null
    });
    const oldAfter = _getRecord(old.operationId) || old;
    const newAfter = _getRecord(newOpId) || ctx.prep.operation;
    if (!urCommit.ok) {
      const commitCode = urCommit.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
      return _fail(commitCode, {
        conflict: urCommit.conflict === true,
        action: 'replace_recovery_pending',
        pending: true,
        retryable: true,
        previousOperation: _public(oldAfter),
        operation: _public(newAfter),
        credentialId: created.credentialId,
        credentialRef: created.credentialRef ? Object.assign({}, created.credentialRef) : null,
        mirrorSucceeded: created.mirrorSucceeded === true,
        replacedOperationId: newOpId,
        recoveryPersisted: false
      });
    }
    return {
      ok: true,
      action: 'replaced',
      previousOperation: _public(oldAfter),
      operation: _public(newAfter),
      credentialId: created.credentialId,
      credentialRef: created.credentialRef ? Object.assign({}, created.credentialRef) : null,
      mirrorSucceeded: created.mirrorSucceeded === true,
      replacedOperationId: newOpId
    };
  }

  // Repair 005 / P0-2：扫描持久化中所有未完成的 replaceRecovery（含“快照尚未落盘”的
  //   孤立 prepared replace 记录），供启动生命周期与 IPC 显式恢复使用。
  // Repair 007 / ISS-001：读取结果显式区分成功/失败，读取失败不得回退为“空操作集合”。
  function _readFreshOperationsResult() {
    if (storage && typeof storage.load === 'function') {
      const res = _readStoredState();
      if (!res.ok) return res;
      return { ok: true, operations: res.operations, reasonCode: 'ok' };
    }
    const res = _loadStateResult();
    if (!res.ok) return res;
    return { ok: true, operations: res.operations, reasonCode: 'ok' };
  }

  function _readFreshOperations() {
    const res = _readFreshOperationsResult();
    return res.ok ? res.operations : {};
  }

  function _replaceNewBindingVerified(reg, rec, cid) {
    if (!reg || typeof reg.getBinding !== 'function') return false;
    if (!rec || !rec.consumerId || !rec.capabilityId || !cid) return false;
    try {
      const b = reg.getBinding(rec.consumerId, rec.capabilityId);
      const cur = b && b.credentialRef ? _str(b.credentialRef.credentialId) : '';
      return cur === String(cid);
    } catch (_e) { return false; }
  }

  function _oldBindingsVerified(reg, rec) {
    const snap = rec && Array.isArray(rec.oldBindings) ? rec.oldBindings : [];
    if (!reg || typeof reg.getBinding !== 'function') return false;
    for (const b of snap) {
      if (!b || !b.consumerId || !b.capabilityId) return false;
      try {
        const curB = reg.getBinding(b.consumerId, b.capabilityId);
        const curCid = curB && curB.credentialRef ? _str(curB.credentialRef.credentialId) : '';
        if (curCid !== String(b.credentialId)) return false;
      } catch (_e) { return false; }
    }
    return true;
  }

  async function _ensureNewBinding(rec, cid) {
    const reg = _safeRegistry();
    if (!reg) return { ok: false, reasonCode: 'registry_unavailable' };
    if (_replaceNewBindingVerified(reg, rec, cid)) return { ok: true, by: 'already_bound' };
    const service = (function () { try { return getService(); } catch (_e) { return null; } })();
    if (service && typeof service.bind === 'function') {
      try {
        await service.bind({
          consumerId: rec.consumerId,
          capabilityId: rec.capabilityId,
          credentialId: String(cid),
          issuer: rec.issuer || '',
          credentialRef: { credentialId: String(cid), issuer: rec.issuer || '' },
          productScopeConfirm: true
        });
      } catch (_e) {}
      if (_replaceNewBindingVerified(reg, rec, cid)) return { ok: true, by: 'service.bind' };
    }
    if (typeof reg.bindConsumer === 'function') {
      try {
        reg.bindConsumer({
          consumerId: rec.consumerId,
          capabilityId: rec.capabilityId,
          providerId: rec.providerId || '',
          credentialId: String(cid),
          issuer: rec.issuer || '',
          boundScope: _isObj(rec.scope) ? rec.scope : null
        });
      } catch (_e) {}
      if (_replaceNewBindingVerified(reg, rec, cid)) return { ok: true, by: 'registry.bindConsumer' };
    }
    return { ok: false, reasonCode: 'new_binding_restore_failed' };
  }

  function _removeBindingsForCredentialId(reg, cid, keepKey) {
    const out = { removed: 0, remaining: -1 };
    if (!cid || !reg || typeof reg.listBindings !== 'function') return out;
    let rows = null;
    try { rows = reg.listBindings({ credentialId: String(cid) }); } catch (_e) { rows = null; }
    if (!Array.isArray(rows)) return out;
    out.remaining = 0;
    for (const row of rows) {
      const rc = row && row.credentialRef ? _str(row.credentialRef.credentialId) : '';
      if (rc !== String(cid)) continue;
      const key = String(row.consumerId || '') + '|' + String(row.capabilityId || '');
      if (keepKey && key === keepKey) { out.remaining += 1; continue; }
      try {
        if (typeof reg.removeBinding === 'function') {
          reg.removeBinding(row.consumerId, row.capabilityId);
          out.removed += 1;
        } else if (typeof reg.removeBindingsForCredential === 'function') {
          reg.removeBindingsForCredential(String(cid));
          out.removed += 1;
          out.remaining = 0;
          break;
        } else {
          out.remaining += 1;
        }
      } catch (_e) { out.remaining += 1; }
    }
    return out;
  }

  // Repair 006 / R3：创建/镜像失败或 bindingCommitted 后，基于权威 Registry 实态收敛：
  //   · 旧凭据已删除/缺失/吊销中且新凭据 active → 前向完成（绝不删除有效新凭据）；
  //   · 旧凭据仍 active（或不存在旧凭据）→ 删除/清理新凭据 + 恢复旧绑定/旧记录；
  //   · 旧凭据处于未知非 active 状态 → 保留 pending，不乐观关闭、不删除新凭据。
  async function _convergeReplaceFailure(newOpId, failureCode) {
    const cur = _getRecord(newOpId);
    if (!cur || !_isObj(cur.replaceRecovery)) {
      return _fail('replace_recovery_not_found', { action: 'replace_failed', pending: false, retryable: false });
    }
    const recovery = cur.replaceRecovery;
    const oldCid = _str(recovery.oldCredentialId);
    const oldOpId = _str(recovery.oldOperationId);
    const reg = _safeRegistry();
    if (!reg || typeof reg.getCredential !== 'function') {
      return _fail('registry_unavailable', {
        action: 'replace_recovery_pending', pending: true, retryable: true,
        operation: _public(cur)
      });
    }
    _reconcileInternal(cur, true);
    let regOpNew = null;
    if (typeof reg.getOperation === 'function') {
      try { regOpNew = reg.getOperation(cur.opId); } catch (_e) {
        return _fail('registry_unavailable', {
          action: 'replace_recovery_pending', pending: true, retryable: true,
          operation: _public(cur)
        });
      }
    }
    let newCid = _mergeCredentialId(cur, regOpNew, null) || _str(recovery.newCredentialId);
    if (!newCid) newCid = _str(cur.credentialId) || _str(cur.credentialRef && cur.credentialRef.credentialId);

    let oldCredStatus = 'none';
    if (oldCid) {
      try {
        const oc = reg.getCredential(oldCid);
        oldCredStatus = oc ? (_str(oc.status) || 'unknown') : 'missing';
      } catch (_e) {
        return _fail('registry_unavailable', {
          action: 'replace_recovery_pending', pending: true, retryable: true,
          operation: _public(cur)
        });
      }
    }
    let newCredStatus = 'missing';
    if (newCid) {
      try {
        const nc = reg.getCredential(newCid);
        newCredStatus = nc ? (_str(nc.status) || 'unknown') : 'missing';
      } catch (_e) {
        return _fail('registry_unavailable', {
          action: 'replace_recovery_pending', pending: true, retryable: true,
          operation: _public(cur)
        });
      }
    }
    // Repair 007 / R8：与 coordination 模块共用可信终态白名单；
    //   revoking/deleting/delete_pending/pending/unknown/error 均保留 pending。
    const oldGone = oldCid !== '' && recoveryCoord.isTrustedOldCredentialGoneStatus(oldCredStatus);
    const oldUncertain = oldCid !== '' && oldCredStatus !== 'active' && !oldGone;
    if (oldUncertain) {
      const mark = _markReplaceRecoveryPending(newOpId, 'rolling_back_partial', 'old_credential_state_uncertain');
      return _fail('old_credential_state_uncertain', {
        action: 'replace_recovery_pending', pending: true, retryable: true,
        stateClass: 'old_credential_state_uncertain',
        operation: _public(_getRecord(newOpId) || cur),
        recoveryPersisted: mark.ok === true
      });
    }
    if (oldGone && newCid && newCredStatus === 'active') {
      const fwd = await _forwardCompleteReplace(newOpId, _getRecord(newOpId) || cur, oldOpId, oldCid, newCid);
      return fwd;
    }

    const rb = await _rollbackNewCredentialRecord(newOpId);
    if (rb.credentialId && !newCid) newCid = rb.credentialId;
    if (rb.conflict === true) {
      return _fail('operation_state_changed', {
        conflict: true, action: 'replace_recovery_pending', pending: true, retryable: true,
        rollback: rb, operation: _public(_getRecord(newOpId) || cur)
      });
    }
    const rrNow = _getRecord(newOpId);
    const recNow = rrNow && _isObj(rrNow.replaceRecovery) ? rrNow.replaceRecovery : recovery;
    const oldRestore = oldCid
      ? await _restoreOldSnapshotBindings(recNow)
      : { attempted: false, ok: true, bindings: [], bindingsRestored: true, recordRestored: true, reasonCode: null };
    const oldAfter = oldOpId ? _getRecord(oldOpId) : null;
    const fullyRestored = rb.ok === true && oldRestore.ok === true;
    const ur = _writeReplaceRecovery(newOpId, {
      stage: fullyRestored ? 'rolled_back' : 'rolling_back_partial',
      newCredentialId: rb.credentialId || newCid || '',
      rolledBack: rb.ok === true,
      completed: fullyRestored,
      lastErrorCode: fullyRestored
        ? null
        : (rb.ok ? (oldRestore.reasonCode || 'old_restore_incomplete') : (rb.reasonCode || 'replace_rollback_failed'))
    });
    if (!ur.ok) {
      const code = ur.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
      return _fail(code, {
        conflict: ur.conflict === true,
        action: 'replace_recovery_pending', pending: true, retryable: true,
        rollback: rb, oldRestore: oldRestore,
        previousOperation: oldAfter ? _public(oldAfter) : null,
        operation: _public(_getRecord(newOpId) || cur),
        recoveryPersisted: false
      });
    }
    if (!fullyRestored) {
      const code = rb.ok
        ? (oldRestore.reasonCode || 'old_restore_incomplete')
        : (rb.reasonCode || 'replace_rollback_failed');
      const mark = _markReplaceRecoveryPending(newOpId, 'rolling_back_partial', code);
      return _fail(code, {
        action: 'replace_recovery_pending', pending: true, retryable: true,
        rollback: rb, oldRestore: oldRestore,
        previousOperation: oldAfter ? _public(oldAfter) : null,
        operation: _public(_getRecord(newOpId) || cur),
        recoveryPersisted: mark.ok === true
      });
    }
    return {
      ok: false,
      action: 'replace_failed',
      reasonCode: failureCode || 'replace_failed',
      errorCode: failureCode || 'replace_failed',
      pending: false,
      retryable: false,
      rollback: rb,
      oldRestore: oldRestore,
      previousOperation: oldAfter ? _public(oldAfter) : null,
      operation: _public(_getRecord(newOpId) || cur),
      recoveryPersisted: true
    };
  }

  function _markReplaceRecoveryPending(newOpId, stage, code) {
    const cur = _getRecord(newOpId);
    // 新凭据回滚完成后新操作可能已置 terminated，但旧绑定/记录尚未恢复时仍必须标记
    // failed_pending_recovery（不可被 CLOSED_STATES 跳过）；已成功保存的 config_saved 除外。
    if (cur && cur.state !== STATE.CONFIG_SAVED) {
      cur.state = STATE.FAILED_PENDING_RECOVERY;
      cur.requiresVerification = true;
      cur.saveFailed = true;
      cur.lastErrorCode = code || 'replace_recovery_pending';
      const gc = _guardCommit(cur, _normalizeRevision(cur));
      if (!gc.ok) {
        return {
          ok: false, saved: false, conflict: gc.conflict === true,
          reasonCode: gc.conflict ? 'operation_state_changed' : (gc.reasonCode || 'operation_state_persist_failed')
        };
      }
    }
    return _writeReplaceRecovery(newOpId, {
      stage: stage || 'rolling_back_partial',
      completed: false,
      lastErrorCode: code || 'replace_recovery_pending'
    });
  }

  // 前向收敛：旧凭据已吊销/删除（不可恢复）且新凭据 active 时，完成剩余步骤
  //   （新绑定确认 → 终止旧操作 → 清理旧凭据残留绑定 → committed），绝不回滚有效新凭据。
  async function _forwardCompleteReplace(newOpId, newRec, oldOpId, oldCid, newCid) {
    const reg = _safeRegistry();
    if (!reg) return _fail('registry_unavailable', { retryable: true, action: 'replace_recovery_pending', pending: true });
    const bindRes = await _ensureNewBinding(newRec, newCid);
    if (!bindRes.ok) {
      const mark = _markReplaceRecoveryPending(newOpId, 'terminating_old', bindRes.reasonCode);
      return _fail(bindRes.reasonCode, {
        action: 'replace_recovery_pending', retryable: true, pending: true,
        stateClass: 'new_credential_created',
        operation: _public(_getRecord(newOpId) || newRec),
        recoveryPersisted: mark.ok === true
      });
    }
    let oldAfter = oldOpId ? _getRecord(oldOpId) : null;
    if (oldOpId && oldAfter && oldAfter.state !== STATE.TERMINATED) {
      const term = await terminate({ operationId: oldOpId });
      if (!term || term.ok !== true) {
        const code = (term && (term.reasonCode || term.errorCode)) || 'terminate_failed';
        const mark = _markReplaceRecoveryPending(newOpId, 'terminating_old', code);
        return _fail(code, {
          action: 'replace_recovery_pending', retryable: true, pending: true,
          stateClass: 'old_credential_transition',
          terminate: term || null,
          operation: _public(_getRecord(newOpId) || newRec),
          recoveryPersisted: mark.ok === true
        });
      }
      oldAfter = _getRecord(oldOpId) || oldAfter;
    }
    if (oldOpId && oldAfter && oldAfter.state !== STATE.TERMINATED) {
      const mark = _markReplaceRecoveryPending(newOpId, 'terminating_old', 'old_operation_not_terminated');
      return _fail('old_operation_not_terminated', {
        action: 'replace_recovery_pending', retryable: true, pending: true,
        stateClass: 'old_credential_transition',
        operation: _public(_getRecord(newOpId) || newRec),
        recoveryPersisted: mark.ok === true
      });
    }
    // 旧凭据已非 active：其残留绑定可安全移除（仅移除指向旧凭据的绑定，不触碰新绑定）。
    if (oldCid && String(oldCid) !== String(newCid)) {
      _removeBindingsForCredentialId(reg, oldCid, String(newRec.consumerId || '') + '|' + String(newRec.capabilityId || ''));
    }
    let newStatus = 'missing';
    try {
      const nc = reg.getCredential(String(newCid));
      newStatus = nc ? (_str(nc.status) || 'unknown') : 'missing';
    } catch (_e) {
      return _fail('registry_unavailable', { retryable: true, action: 'replace_recovery_pending', pending: true });
    }
    if (newStatus !== 'active' || !_replaceNewBindingVerified(reg, newRec, newCid)) {
      const code = newStatus !== 'active' ? 'new_credential_not_active' : 'new_binding_not_verified';
      const mark = _markReplaceRecoveryPending(newOpId, 'terminating_old', code);
      return _fail(code, {
        action: 'replace_recovery_pending', retryable: true, pending: true,
        stateClass: 'new_credential_created',
        operation: _public(_getRecord(newOpId) || newRec),
        recoveryPersisted: mark.ok === true
      });
    }
    const fresh = _getRecord(newOpId);
    if (!fresh) return _fail('operation_not_found');
    const updated = _clone(fresh);
    if (updated.state !== STATE.CONFIG_SAVED && updated.state !== STATE.TERMINATED) {
      updated.state = STATE.MIRROR_SUCCEEDED;
      updated.mirrorState = 'succeeded';
      updated.requiresVerification = false;
      updated.lastErrorCode = null;
      updated.saveFailed = false;
      updated.credentialId = String(newCid);
      updated.credentialRef = {
        credentialId: String(newCid),
        issuer: (updated.credentialRef && _str(updated.credentialRef.issuer)) || _str(updated.issuer) || ''
      };
      updated.credentialRefInvalid = false;
      updated.credentialCreated = true;
      const gc = _guardCommit(updated, _normalizeRevision(fresh));
      if (!gc.ok) {
        if (gc.conflict) {
          const recheck = _getRecord(newOpId);
          if (!recheck || (recheck.state !== STATE.CONFIG_SAVED && recheck.state !== STATE.MIRROR_SUCCEEDED)) {
            return _fail('operation_state_changed', {
              conflict: true, action: 'replace_recovery_pending', pending: true, retryable: true,
              operation: _public(recheck || fresh)
            });
          }
        } else {
          return _fail('operation_state_persist_failed', {
            action: 'replace_recovery_pending', pending: true, retryable: true,
            operation: _public(fresh)
          });
        }
      }
    }
    const ur = _writeReplaceRecovery(newOpId, {
      stage: 'committed', completed: true, rolledBack: false,
      newCredentialId: String(newCid), lastErrorCode: null
    });
    if (!ur.ok) {
      const code = ur.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
      return _fail(code, {
        conflict: ur.conflict === true, action: 'replace_recovery_pending', pending: true, retryable: true,
        operation: _public(_getRecord(newOpId) || updated)
      });
    }
    const curOld = oldOpId ? _getRecord(oldOpId) : null;
    const curNew = _getRecord(newOpId) || updated;
    return {
      ok: true,
      recovered: true,
      alreadyCompleted: false,
      action: 'replaced',
      stateClass: 'completed',
      newBinding: bindRes,
      previousOperation: curOld ? _public(curOld) : null,
      operation: _public(curNew),
      credentialId: String(newCid),
      credentialRef: curNew.credentialRef ? Object.assign({}, curNew.credentialRef) : { credentialId: String(newCid), issuer: _str(fresh.issuer) },
      recoveryPersisted: true
    };
  }

  // 孤立 prepared replace（快照落盘前崩溃）：新操作尚未开始任何破坏性动作，
  //   仅在 Registry 确认无凭据创建后安全关闭新操作记录，不触碰旧操作/旧凭据/绑定。
  async function _recoverOrphanPrepared(newOpId) {
    const rec = _getRecord(newOpId);
    if (!rec) return _fail('operation_not_found');
    const reg = _safeRegistry();
    if (!reg) return _fail('registry_unavailable', { retryable: true, operation: _public(rec) });
    let regOp = null;
    let regErr = false;
    if (typeof reg.getOperation === 'function') {
      try { regOp = reg.getOperation(rec.opId); } catch (_e) { regErr = true; }
    } else {
      regErr = true;
    }
    if (regErr) return _fail('registry_unavailable', { retryable: true, operation: _public(rec) });
    const hasLocalCred = rec.credentialCreated === true || !!rec.credentialId ||
      !!(rec.credentialRef && rec.credentialRef.credentialId);
    if (regOp || hasLocalCred) {
      const cur = _getRecord(newOpId);
      if (cur && CLOSED_STATES.indexOf(cur.state) < 0) {
        cur.state = STATE.FAILED_PENDING_RECOVERY;
        cur.requiresVerification = true;
        cur.saveFailed = true;
        cur.lastErrorCode = 'operation_uncertain';
        const gcU = _guardCommit(cur, _normalizeRevision(cur));
        if (!gcU.ok) {
          // Repair 009 / N3：区分 CAS 冲突与非冲突持久化失败；后者必须显式传播且可重试。
          if (gcU.conflict) {
            return _fail('operation_state_changed', { conflict: true, operation: _public(gcU.current || cur) });
          }
          return _fail(gcU.reasonCode || 'operation_state_persist_failed', {
            retryable: true,
            persistFailed: true,
            causeReasonCode: 'operation_uncertain',
            action: 'replace_recovery_pending',
            pending: true,
            operation: _public(_getRecord(newOpId) || cur)
          });
        }
      }
      return _fail('operation_uncertain', {
        action: 'replace_recovery_pending', retryable: true, pending: true,
        operation: _public(_getRecord(newOpId) || rec)
      });
    }
    const fresh = _getRecord(newOpId);
    if (!fresh) return _fail('operation_not_found');
    if (fresh.state === STATE.TERMINATED) {
      return {
        ok: true, alreadyCompleted: true, action: 'discarded_prepared', stateClass: 'completed',
        operation: _public(fresh)
      };
    }
    const updated = _clone(fresh);
    updated.state = STATE.TERMINATED;
    updated.terminatedAt = _iso();
    updated.lastErrorCode = 'replace_not_started';
    updated.requiresVerification = false;
    updated.configSaved = false;
    updated.saveFailed = false;
    updated.mirrorState = 'failed';
    updated.credentialRef = null;
    updated.credentialRefInvalid = true;
    const gc = _guardCommit(updated, _normalizeRevision(fresh));
    if (!gc.ok) return _commitFail(gc, { action: 'replace_recovery_pending', operation: _public(gc.current || fresh) });
    return {
      ok: true, recovered: true, alreadyCompleted: false, action: 'discarded_prepared',
      stateClass: 'prepared_no_new_credential',
      operation: _public(_getRecord(newOpId) || updated)
    };
  }

  function listPendingReplacements() {
    const read = _readFreshOperationsResult();
    if (!read.ok) {
      const code = read.reasonCode || 'operation_state_read_failed';
      return {
        ok: false,
        reasonCode: code,
        errorCode: code,
        retryable: true,
        readFailed: true,
        scanned: 0,
        pending: [],
        recovered: 0,
        failed: 0,
        results: []
      };
    }
    const ops = read.operations;
    const pending = [];
    for (const id of Object.keys(ops)) {
      const rec = ops[id];
      if (!rec || typeof rec !== 'object') continue;
      if (_isObj(rec.replaceRecovery)) {
        const rr = rec.replaceRecovery;
        if (rr.completed === true) {
          // Repair 006 / R5：completed:true 必须通过 Registry 实态语义校验；
          //   错误 completed（旧凭据仍 active/旧操作未终止/新凭据非 active 等）不得跳过。
          const regForCheck = _safeRegistry();
          if (recoveryCoord.isCompletedRecoveryValid(ops, rec, regForCheck)) continue;
          pending.push({
            operationId: rec.operationId || id,
            oldOperationId: _str(rr.oldOperationId),
            stage: _str(rr.stage) || 'unknown',
            oldCredentialId: _str(rr.oldCredentialId),
            newCredentialId: _str(rr.newCredentialId),
            orphan: false,
            completedInvalid: true
          });
          continue;
        }
        pending.push({
          operationId: rec.operationId || id,
          oldOperationId: _str(rr.oldOperationId),
          stage: _str(rr.stage) || 'unknown',
          oldCredentialId: _str(rr.oldCredentialId),
          newCredentialId: _str(rr.newCredentialId),
          orphan: false
        });
      } else if (_str(rec.replacesOperationId) && rec.state !== STATE.TERMINATED &&
                 CLOSED_STATES.indexOf(rec.state) < 0) {
        pending.push({
          operationId: rec.operationId || id,
          oldOperationId: _str(rec.replacesOperationId),
          stage: 'prepared_no_snapshot',
          oldCredentialId: '',
          newCredentialId: '',
          orphan: true
        });
      }
    }
    return { ok: true, pending: pending, scanned: pending.length };
  }

  function recoverPendingReplacements() {
    return recoveryCoord.runWithRecoveryMutex(function () { return _recoverPendingReplacementsUnlocked(); });
  }

  async function _recoverPendingReplacementsUnlocked() {
    const listed = listPendingReplacements();
    if (!listed || listed.ok !== true) {
      const code = (listed && listed.reasonCode) || 'operation_state_read_failed';
      return {
        ok: false,
        reasonCode: code,
        errorCode: code,
        retryable: true,
        readFailed: true,
        scanned: 0,
        recovered: 0,
        pending: 0,
        failed: 0,
        results: []
      };
    }
    const items = Array.isArray(listed.pending) ? listed.pending : [];
    const results = [];
    let recovered = 0;
    let pending = 0;
    let failed = 0;
    for (const it of items) {
      let res;
      try {
        if (it.orphan) {
          res = await _runWithOpLock(it.operationId, function () { return _recoverOrphanPrepared(it.operationId); });
        } else {
          res = await recoverReplace({ operationId: it.operationId });
        }
      } catch (e) {
        res = _fail('replace_recovery_failed', { error: String((e && e.message) || e), retryable: true });
      }
      const ok = !!(res && res.ok === true);
      if (ok) recovered += 1;
      else if (res && (res.retryable === true || res.pending === true)) pending += 1;
      else failed += 1;
      results.push({
        operationId: it.operationId,
        oldOperationId: it.oldOperationId,
        stage: it.stage,
        orphan: it.orphan === true,
        ok: ok,
        alreadyCompleted: !!(res && res.alreadyCompleted === true),
        action: (res && res.action) || null,
        reasonCode: (res && res.reasonCode) || null,
        stateClass: (res && res.stateClass) || null,
        retryable: !!(res && res.retryable === true)
      });
    }
    return {
      ok: failed === 0 && pending === 0,
      retryable: failed === 0 && pending > 0,
      scanned: items.length,
      recovered: recovered,
      pending: pending,
      failed: failed,
      results: results
    };
  }

  // Repair 004 / P0-2 / Repair 005：进程中断后按持久化 replaceRecovery 幂等恢复。
  //   锁序与 replace 一致：oldOperationId → newOperationId（避免与进行中的 replace 死锁）。
  //   按“七类状态”基于权威 Registry 实际事实判定（旧凭据 active 与否决定回滚或前向收敛）。
  function recoverReplace(input) {
    return recoveryCoord.runWithRecoveryMutex(function () { return _recoverReplaceCore(input); });
  }

  async function _recoverReplaceCore(input) {
    const inp = typeof input === 'string' ? { operationId: input } : (_isObj(input) ? input : {});
    const read = _readFreshOperationsResult();
    if (!read.ok) {
      const code = read.reasonCode || 'operation_state_read_failed';
      return _fail(code, {
        action: 'replace_recovery_pending',
        pending: true,
        retryable: true,
        readFailed: true
      });
    }
    let newOpId = _str(inp.operationId);
    if (!newOpId && _str(inp.oldOperationId)) {
      const ops = read.operations;
      let found = null;
      for (const id of Object.keys(ops)) {
        const rec = ops[id];
        if (!rec) continue;
        if (_isObj(rec.replaceRecovery) && rec.replaceRecovery.oldOperationId === _str(inp.oldOperationId)) {
          if (!found || String(rec.updatedAt || '') > String(found.updatedAt || '')) found = rec;
        } else if (!_isObj(rec.replaceRecovery) && _str(rec.replacesOperationId) === _str(inp.oldOperationId) &&
                   rec.state !== STATE.TERMINATED && CLOSED_STATES.indexOf(rec.state) < 0) {
          if (!found || String(rec.updatedAt || '') > String(found.updatedAt || '')) found = rec;
        }
      }
      if (found) newOpId = _str(found.operationId) || _str(found.opId);
    }
    if (!newOpId) return _fail('operation_required');
    const pre = _getRecord(newOpId);
    if (pre && !_isObj(pre.replaceRecovery)) {
      if (_str(pre.replacesOperationId)) {
        return _runWithOpLock(newOpId, function () { return _recoverOrphanPrepared(newOpId); });
      }
      return _fail('replace_recovery_not_found', { operation: _public(pre) });
    }
    const oldOpId0 = pre && _isObj(pre.replaceRecovery) ? _str(pre.replaceRecovery.oldOperationId) : '';
    const runNew = function () {
      return _runWithOpLock(newOpId, function () { return _recoverReplaceUnlocked(newOpId); });
    };
    if (oldOpId0 && oldOpId0 !== newOpId) {
      return _runWithOpLock(oldOpId0, runNew);
    }
    return runNew();
  }

  async function _recoverReplaceUnlocked(newOpId) {
    let newRec = _getRecord(newOpId);
    if (!newRec) return _fail('operation_not_found');
    if (!_isObj(newRec.replaceRecovery)) return _fail('replace_recovery_not_found', { operation: _public(newRec) });
    const recovery = _clone(newRec.replaceRecovery);
    const oldOpId = _str(recovery.oldOperationId);
    const oldCid = _str(recovery.oldCredentialId);

    const reg = _safeRegistry();
    if (!reg) return _fail('registry_unavailable', { retryable: true, operation: _public(newRec) });
    if (typeof reg.getCredential !== 'function') {
      return _fail('registry_unavailable', { retryable: true, operation: _public(newRec) });
    }

    // 通过 Registry 事实对账（重新计算新增凭据 ID，处理创建响应丢失/字段缺失）。
    _reconcileInternal(newRec, true);
    let regOpNew = null;
    if (typeof reg.getOperation === 'function') {
      try { regOpNew = reg.getOperation(newRec.opId); } catch (_e) {
        return _fail('registry_unavailable', { retryable: true, operation: _public(newRec) });
      }
    }
    let newCid = _mergeCredentialId(newRec, regOpNew, null) || _str(recovery.newCredentialId);

    let oldRec = oldOpId ? _getRecord(oldOpId) : null;
    let oldCredStatus = 'missing';
    if (oldCid) {
      try {
        const oc = reg.getCredential(oldCid);
        oldCredStatus = oc ? (_str(oc.status) || 'unknown') : 'missing';
      } catch (_e) { return _fail('registry_unavailable', { retryable: true, operation: _public(newRec) }); }
    } else {
      oldCredStatus = 'none';
    }

    let newCredStatus = 'missing';
    if (newCid) {
      try {
        const nc = reg.getCredential(newCid);
        newCredStatus = nc ? (_str(nc.status) || 'unknown') : 'missing';
      } catch (_e) { return _fail('registry_unavailable', { retryable: true, operation: _public(newRec) }); }
    }

    const closedOk = newRec.state === STATE.CONFIG_SAVED || newRec.state === STATE.MIRROR_SUCCEEDED;

    // 幂等（已完成-前向提交）：绝不覆盖已成功的新状态，不 bump revision。
    if (recovery.completed === true && recovery.stage === 'committed' && newCid && newCredStatus === 'active' &&
        closedOk && (!oldCid || recoveryCoord.isTrustedOldCredentialGoneStatus(oldCredStatus)) &&
        (!oldOpId || !oldRec || oldRec.state === STATE.TERMINATED) &&
        _replaceNewBindingVerified(reg, newRec, newCid)) {
      return {
        ok: true,
        alreadyCompleted: true,
        action: 'replaced',
        stateClass: 'completed',
        previousOperation: oldRec ? _public(oldRec) : null,
        operation: _public(newRec),
        credentialId: newCid,
        credentialRef: newRec.credentialRef ? Object.assign({}, newRec.credentialRef) : null
      };
    }
    // 幂等（已完成-回滚/新建失败关闭）：确认旧凭据仍 active、旧绑定全部有效、新凭据已清理。
    if (recovery.completed === true && (recovery.stage === 'restored' || recovery.stage === 'rolled_back')) {
      const snapBindings = Array.isArray(recovery.oldBindings) ? recovery.oldBindings : [];
      const oldCredOk = oldCid ? oldCredStatus === 'active' : true;
      const oldBindOk = oldCid
        ? (snapBindings.length > 0 && _oldBindingsVerified(reg, recovery))
        : (snapBindings.length === 0);
      const newGone = !newCid || newCredStatus === 'deleted' || newCredStatus === 'missing';
      const oldRecOk = !oldOpId || !oldRec || oldRec.state !== STATE.TERMINATED;
      if (oldCredOk && oldBindOk && newGone && oldRecOk) {
        return {
          ok: true,
          alreadyCompleted: true,
          recovered: true,
          action: 'restored',
          stateClass: 'completed',
          previousOperation: oldRec ? _public(oldRec) : null,
          operation: _public(newRec),
          credentialId: newCid
        };
      }
    }

    const oldIsActive = oldCid === '' || oldCredStatus === 'active';
    // Repair 007 / R8：仅旧凭据不存在或处于可信终态（deleted/missing/revoked）且新凭据 active
    //   才允许前向收敛；pending/unknown/error/未知枚举与未完成状态一律保留 pending。
    const oldGone = oldCid !== '' && recoveryCoord.isTrustedOldCredentialGoneStatus(oldCredStatus);
    const oldUncertain = oldCid !== '' && oldCredStatus !== 'active' && !oldGone;
    if (oldUncertain) {
      const pendingMark = _markReplaceRecoveryPending(newOpId, 'rolling_back_partial', 'old_credential_state_uncertain');
      return _fail('old_credential_state_uncertain', {
        action: 'replace_recovery_pending',
        retryable: true,
        pending: true,
        stateClass: 'old_credential_state_uncertain',
        previousOperation: oldRec ? _public(oldRec) : null,
        operation: _public(_getRecord(newOpId) || newRec),
        recoveryPersisted: pendingMark.ok === true
      });
    }
    if (oldGone && newCid && newCredStatus === 'active') {
      return _forwardCompleteReplace(newOpId, newRec, oldOpId, oldCid, newCid);
    }

    // 状态①④⑤：旧凭据仍有效（或从未有旧凭据）→ 删除新凭据 + 恢复旧绑定/旧记录（幂等可重试）。
    const rb = await _rollbackNewCredentialRecord(newOpId);
    if (rb.credentialId && !newCid) newCid = rb.credentialId;
    if (rb.conflict === true) {
      return _fail('operation_state_changed', {
        conflict: true, action: 'replace_recovery_pending', retryable: true, pending: true,
        rollback: rb, operation: _public(_getRecord(newOpId) || newRec)
      });
    }
    const rrNow = _getRecord(newOpId);
    const recNow = rrNow && _isObj(rrNow.replaceRecovery) ? rrNow.replaceRecovery : recovery;
    const oldRestore = await _restoreOldSnapshotBindings(recNow);
    const oldAfter = oldRec ? (_getRecord(oldOpId) || oldRec) : null;
    const fullyRestored = rb.ok === true && oldRestore.ok === true;
    let stateClass = 'new_credential_rollback';
    if (!newCid) stateClass = 'prepared_no_new_credential';
    else if (oldIsActive && !oldRestore.ok) stateClass = 'old_binding_restore';
    if (!fullyRestored) stateClass = 'partial_failed';

    if (!fullyRestored) {
      // 失败保留可重试状态（failed_pending_recovery + rolling_back_partial）。
      const code = rb.ok
        ? (oldRestore.reasonCode || 'old_restore_incomplete')
        : (rb.reasonCode || 'replace_rollback_failed');
      const pendingMark = _markReplaceRecoveryPending(newOpId, 'rolling_back_partial', code);
      return _fail(code, {
        action: 'replace_recovery_pending',
        retryable: true,
        pending: true,
        stateClass: stateClass,
        rollback: rb,
        oldRestore: oldRestore,
        previousOperation: oldAfter ? _public(oldAfter) : null,
        operation: _public(_getRecord(newOpId) || newRec),
        recoveryPersisted: pendingMark.ok === true
      });
    }
    const ur2 = _writeReplaceRecovery(newOpId, {
      stage: 'restored',
      newCredentialId: rb.credentialId || newCid,
      rolledBack: true,
      completed: true,
      lastErrorCode: null
    });
    if (!ur2.ok) {
      const code = ur2.conflict ? 'operation_state_changed' : 'operation_state_persist_failed';
      return _fail(code, {
        conflict: ur2.conflict === true,
        action: 'replace_recovery_pending',
        pending: true,
        retryable: true,
        stateClass: stateClass,
        rollback: rb,
        oldRestore: oldRestore,
        operation: _public(_getRecord(newOpId) || newRec)
      });
    }
    return {
      ok: true,
      recovered: true,
      alreadyCompleted: false,
      action: 'restored',
      stateClass: stateClass,
      rollback: rb,
      oldRestore: oldRestore,
      previousOperation: oldAfter ? _public(oldAfter) : null,
      operation: _public(_getRecord(newOpId) || newRec),
      recoveryPersisted: true
    };
  }
  return {
    prepare: prepare,
    createCredential: createCredential,
    reconcile: reconcile,
    validateForSave: validateForSave,
    markConfigSaved: markConfigSaved,
    markSaveFailed: markSaveFailed,
    terminate: terminate,
    replace: replace,
    recoverReplace: recoverReplace,
    listPendingReplacements: listPendingReplacements,
    recoverPendingReplacements: recoverPendingReplacements,
    // P0-3：供 main 保存流程等外部入口共享同一 operation 级串行锁。
    runWithOperationLock: _runWithOpLock,
    get: get,
    list: list,
    _states: STATE
  };
}

module.exports = {
  createOnlineVoiceOperationManager: createOnlineVoiceOperationManager,
  OPERATION_STATES: STATE
};
