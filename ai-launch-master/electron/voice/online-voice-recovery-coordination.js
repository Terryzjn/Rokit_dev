'use strict';

// Repair 006 / R6：Coordinator 与在线语音 replaceRecovery 的联合恢复协调模块。
//   · 读取 settings_kv:voiceOnlineOperations 与 Registry，按 opId / replacesOperationId /
//     旧凭据 / 新凭据 / 绑定联合判断某条 Registry operation 是否应由 replaceRecovery
//     流程处理（Coordinator 自动恢复必须 defer）；
//   · 提供 completed 恢复语义的共享校验（R5）；
//   · 提供进程内全局恢复互斥锁（AsyncLocalStorage 可重入），Coordinator 与 Manager
//     的恢复入口共用同一把锁，避免交错破坏状态。

const asyncHooks = require('async_hooks');
const KEY = 'voiceOnlineOperations';

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function str(v) { return (v === undefined || v === null) ? '' : String(v); }

// Repair 007 / R8：旧凭据“可信终态”白名单。
//   · pending / unknown / error / 未知枚举、以及 revoking / deleting / delete_pending
//     等未完成状态均不在此列，必须保留 pending（fail-closed）。
const TRUSTED_OLD_CREDENTIAL_GONE_STATUSES = Object.freeze(['deleted', 'missing', 'revoked']);

function isTrustedOldCredentialGoneStatus(status) {
  return TRUSTED_OLD_CREDENTIAL_GONE_STATUSES.indexOf(str(status)) >= 0;
}

// Repair 007 / R6：读取结果必须区分“成功空/成功有记录”与
//   “store 不可用 / 读取异常 / JSON 解析失败 / 结构损坏”，禁止用 {} 掩盖失败。
function readOperations(store) {
  if (!store || typeof store.getSettingKv !== 'function') {
    return { ok: false, operations: {}, reasonCode: 'operation_state_store_unavailable' };
  }
  let raw;
  try {
    raw = store.getSettingKv(KEY);
  } catch (_e) {
    return { ok: false, operations: {}, reasonCode: 'operation_state_read_failed' };
  }
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, operations: {}, reasonCode: 'ok' };
  }
  let doc = raw;
  if (typeof raw === 'string') {
    try {
      doc = JSON.parse(raw);
    } catch (_e) {
      return { ok: false, operations: {}, reasonCode: 'operation_state_parse_failed' };
    }
  }
  if (!isObj(doc) || !isObj(doc.operations)) {
    return { ok: false, operations: {}, reasonCode: 'operation_state_corrupt' };
  }
  const out = {};
  for (const id of Object.keys(doc.operations)) {
    const rec = doc.operations[id];
    if (!isObj(rec)) return { ok: false, operations: {}, reasonCode: 'operation_state_corrupt' };
    out[id] = rec;
  }
  return { ok: true, operations: out, reasonCode: 'ok' };
}

function credentialStatus(reg, cid) {
  if (!cid) return 'none';
  if (!reg || typeof reg.getCredential !== 'function') return 'error';
  try {
    const c = reg.getCredential(cid);
    return c ? (str(c.status) || 'unknown') : 'missing';
  } catch (_e) {
    return 'error';
  }
}

function bindingMatches(reg, consumerId, capabilityId, cid) {
  if (!reg || typeof reg.getBinding !== 'function') return false;
  if (!consumerId || !capabilityId || !cid) return false;
  try {
    const b = reg.getBinding(consumerId, capabilityId);
    const cur = b && b.credentialRef ? str(b.credentialRef.credentialId) : '';
    return cur === str(cid);
  } catch (_e) {
    return false;
  }
}

function bindingsVerified(reg, bindings, expectedCid) {
  if (!reg || typeof reg.getBinding !== 'function') return false;
  const arr = Array.isArray(bindings) ? bindings : [];
  for (const b of arr) {
    if (!b || !b.consumerId || !b.capabilityId) return false;
    const want = str(b.credentialId) || str(expectedCid);
    if (!bindingMatches(reg, b.consumerId, b.capabilityId, want)) return false;
  }
  return true;
}

function latestNewCredentialId(rec, reg) {
  if (!isObj(rec)) return '';
  let cid = str(rec.credentialId) || str(rec.replaceRecovery && rec.replaceRecovery.newCredentialId);
  if (!cid && rec.opId && reg && typeof reg.getOperation === 'function') {
    try {
      const op = reg.getOperation(rec.opId);
      cid = op ? (str(op.credentialId) || str(op.operationSnapshot && op.operationSnapshot.credentialId)) : '';
    } catch (_e) { cid = ''; }
  }
  return cid;
}

// R5：completed:true 必须通过 Registry 实际状态 + 绑定语义验证。
//   仅"已完成-前向 committed"或"已完成-回滚 restored/rolled_back"且实态一致时返回 true。
function isCompletedRecoveryValid(ops, rec, reg) {
  if (!isObj(rec) || !isObj(rec.replaceRecovery)) return false;
  const rr = rec.replaceRecovery;
  if (rr.completed !== true) return false;
  if (!reg || typeof reg.getCredential !== 'function') return false;
  const map = isObj(ops) ? ops : {};
  const oldOpId = str(rr.oldOperationId);
  const oldCid = str(rr.oldCredentialId);
  const oldRec = oldOpId ? (map[oldOpId] || null) : null;
  const newCid = latestNewCredentialId(rec, reg);
  const newStatus = credentialStatus(reg, newCid);
  if (newStatus === 'error') return false;
  if (rr.stage === 'committed') {
    if (!newCid || newStatus !== 'active') return false;
    if (rec.state !== 'config_saved' && rec.state !== 'mirror_succeeded') return false;
    if (oldOpId && oldRec && oldRec.state !== 'terminated') return false;
    if (oldCid) {
      const oldStatus = credentialStatus(reg, oldCid);
      // Repair 007 / R8：仅可信终态（deleted/missing/revoked）可通过；
      //   pending/unknown/error/未知枚举等一律视为未完成（不得跳过恢复）。
      if (!isTrustedOldCredentialGoneStatus(oldStatus)) return false;
    }
    if (!bindingMatches(reg, rec.consumerId, rec.capabilityId, newCid)) return false;
    return true;
  }
  if (rr.stage === 'restored' || rr.stage === 'rolled_back') {
    if (oldCid) {
      const oldStatus = credentialStatus(reg, oldCid);
      if (oldStatus !== 'active') return false;
    }
    const snap = Array.isArray(rr.oldBindings) ? rr.oldBindings : [];
    if (oldCid) {
      if (snap.length === 0) return false;
      if (!bindingsVerified(reg, snap, oldCid)) return false;
    } else if (snap.length !== 0) {
      return false;
    }
    if (newCid && newStatus !== 'missing' && newStatus !== 'deleted') return false;
    if (oldOpId && oldRec && oldRec.state === 'terminated') return false;
    return true;
  }
  return false;
}

// 汇总所有尚未完成（或 completed 语义不成立）的 replaceRecovery 相关 Registry operation /
//   凭据 / 本地 operation，供 Coordinator defer 判断。
function collectReplaceCoordinationTargets(store, reg) {
  const read = readOperations(store);
  if (!read || read.ok !== true) {
    return {
      ok: false,
      readFailed: true,
      reasonCode: (read && read.reasonCode) || 'operation_state_read_failed',
      registryOperationIds: new Set(),
      credentialIds: new Set(),
      localOperationIds: new Set(),
      pending: []
    };
  }
  const ops = read.operations;
  const out = {
    ok: true,
    readFailed: false,
    reasonCode: 'ok',
    registryOperationIds: new Set(),
    credentialIds: new Set(),
    localOperationIds: new Set(),
    pending: []
  };
  for (const id of Object.keys(ops)) {
    const rec = ops[id];
    if (!isObj(rec)) continue;
    if (isObj(rec.replaceRecovery)) {
      if (isCompletedRecoveryValid(ops, rec, reg)) continue;
      const rr = rec.replaceRecovery;
      const oldLocalId = str(rr.oldOperationId);
      const oldRec = oldLocalId ? ops[oldLocalId] : null;
      if (rec.opId) out.registryOperationIds.add(str(rec.opId));
      if (rr.oldOpId) out.registryOperationIds.add(str(rr.oldOpId));
      if (oldRec && oldRec.opId) out.registryOperationIds.add(str(oldRec.opId));
      const oldCid = str(rr.oldCredentialId);
      if (oldCid) out.credentialIds.add(oldCid);
      const newCid = latestNewCredentialId(rec, reg);
      if (newCid) out.credentialIds.add(newCid);
      if (rec.operationId) out.localOperationIds.add(str(rec.operationId));
      if (oldLocalId) out.localOperationIds.add(oldLocalId);
      out.pending.push({
        operationId: rec.operationId || id,
        oldOperationId: oldLocalId,
        stage: str(rr.stage) || 'unknown',
        orphan: false
      });
    } else if (str(rec.replacesOperationId) && rec.state !== 'terminated' &&
               rec.state !== 'config_saved') {
      const oldLocalId = str(rec.replacesOperationId);
      const oldRec = ops[oldLocalId];
      if (rec.opId) out.registryOperationIds.add(str(rec.opId));
      if (oldRec && oldRec.opId) out.registryOperationIds.add(str(oldRec.opId));
      if (rec.credentialId) out.credentialIds.add(str(rec.credentialId));
      if (oldRec && oldRec.credentialId) out.credentialIds.add(str(oldRec.credentialId));
      if (rec.operationId) out.localOperationIds.add(str(rec.operationId));
      if (oldLocalId) out.localOperationIds.add(oldLocalId);
      out.pending.push({
        operationId: rec.operationId || id,
        oldOperationId: oldLocalId,
        stage: 'prepared_no_snapshot',
        orphan: true
      });
    }
  }
  return out;
}

function isOperationDeferredByReplaceRecovery(op, targets) {
  if (!op || !targets) return false;
  const opId = str(op.operationId || op.opId);
  if (opId && targets.registryOperationIds && targets.registryOperationIds.has(opId)) return true;
  const cid = str(op.credentialId) ||
    str(op.operationSnapshot && op.operationSnapshot.credentialId);
  if (cid && targets.credentialIds && targets.credentialIds.has(cid)) return true;
  return false;
}

// 进程内全局恢复互斥锁（AsyncLocalStorage）：
//   · 不同异步上下文之间经 recoveryTail 串行；
//   · 同一异步上下文内合法的 awaited 嵌套仍可立即执行（避免自锁）；
//   · Repair 008 / NEW-003：同上下文并发发起的“兄弟任务”不得因 owned 标记直接并发绕过，
//     按发起任务的 taskId 建立子队列串行；父任务释放外部互斥前等待所有后代任务排空。
const ownedRecoveryLock = new asyncHooks.AsyncLocalStorage();
const recoveryExecutionContext = new asyncHooks.AsyncLocalStorage();
let recoveryTail = Promise.resolve();

// Repair 009 / N-B（问题 B）：API 契约与防御性诊断。
//   · 顶层任务持有全局恢复互斥直至自身（及其后代）完成；期间新发起的恢复任务（包括来自
//     已 settled / 失去重入资格的旧 ALS 上下文的延迟回调）必须回到全局 recoveryTail 排队，
//     不得以“重入”名义绕过全局队列。
//   · 调用方不得让顶层恢复任务 await 一个“只能由失去 ALS 上下文的延迟回调再次调用
//     runWithRecoveryMutex 才能 resolve”的 Promise：该延迟回调必须排在顶层之后，会形成
//     构造性依赖死锁（永久 pending）。顶层任务只应 await 自身上下文内的合法嵌套恢复任务
//     或外部可独立完成的 Promise；延迟回调不得承担解锁顶层任务的责任。
//   · 本模块不提供超时取消（取消会改变“顶层会话结束前不开始新全局恢复任务”的安全语义）；
//     提供 getRecoveryMutexDiagnostics() 观察 stale-context 排队计数以便诊断。
const recoveryDiagnostics = {
  topLevelTasks: 0,
  nestedReentrantTasks: 0,
  staleContextQueued: 0,
  activeTopLevelSessions: 0
};
function getRecoveryMutexDiagnostics() {
  return {
    topLevelTasks: recoveryDiagnostics.topLevelTasks,
    nestedReentrantTasks: recoveryDiagnostics.nestedReentrantTasks,
    staleContextQueued: recoveryDiagnostics.staleContextQueued,
    activeTopLevelSessions: recoveryDiagnostics.activeTopLevelSessions
  };
}

function _settleRecoveryStateDrain(state) {
  if (!state || state.outstanding > 0) return;
  const waiters = state.drainWaiters;
  state.drainWaiters = [];
  for (let i = 0; i < waiters.length; i++) {
    try { waiters[i](); } catch (_e) {}
  }
}

function _waitForRecoveryStateDrain(state) {
  if (!state || state.outstanding <= 0) return Promise.resolve();
  return new Promise(function (resolve) {
    state.drainWaiters.push(resolve);
  });
}

function _makeRecoveryContext(state, taskId, ancestors) {
  return {
    state: state,
    taskId: taskId,
    ancestors: Array.isArray(ancestors) ? ancestors.slice() : [],
    active: true
  };
}

function _runInRecoveryContext(context, task) {
  return ownedRecoveryLock.run(true, function () {
    return recoveryExecutionContext.run(context, function () {
      return Promise.resolve().then(task);
    });
  });
}

function _finishRecoveryState(state) {
  try {
    state.closed = true;
    state.childTails.clear();
    state.drainWaiters.length = 0;
  } catch (_e) {}
}

function runWithRecoveryMutex(task) {
  if (typeof task !== 'function') return Promise.resolve();
  const current = recoveryExecutionContext.getStore();
  // Repair 008 / Final Gap D：
  //   · 脱离已结束顶层会话的 ALS 残留上下文（state.closed）不得再以“重入”名义绕过全局队列；
  //   · 后代任务的完成同时追加到所有祖先的 tail：孙任务（含未 await 的子任务后代）未排空时，
  //     父级的后继兄弟任务不会提前启动，避免“父任务退出后子/孙任务绕过互斥”；
  //   · 顶层会话结束后清理 childTails/drainWaiters，防止状态泄漏。
  // Repair 008 Final Acceptance Gap 002 / B：任务的 ALS 上下文只在任务仍活动时具备重入资格。
  //   任务 settled 后必须关闭该上下文；后续延迟回调即使仍携带旧 ALS 上下文，也不得
  //   以“重入”为名绕过全局队列与当前活动分支并发，而是回到全局 recoveryTail 排队。
  const ownedNow = ownedRecoveryLock.getStore() === true;
  const nestedEligible = ownedNow && current && current.active !== false && current.state && current.state.closed !== true;
  if (nestedEligible) {
    recoveryDiagnostics.nestedReentrantTasks += 1;
  } else if (current) {
    // 旧上下文（任务已 settled / 会话已关闭 / 失去重入资格）的延迟回调：排队计数，
    // 随后按顶层任务排队，绝不绕过全局 recoveryTail。
    recoveryDiagnostics.staleContextQueued += 1;
  } else {
    recoveryDiagnostics.topLevelTasks += 1;
    recoveryDiagnostics.activeTopLevelSessions += 1;
  }
  if (nestedEligible) {
    const state = current.state;
    const parentId = current.taskId;
    const ancestors = [parentId].concat(Array.isArray(current.ancestors) ? current.ancestors : []);
    const taskId = ++state.seq;
    state.outstanding += 1;
    const context = _makeRecoveryContext(state, taskId, ancestors);
    const previous = state.childTails.get(parentId) || Promise.resolve();
    const invoke = function () {
      return _runInRecoveryContext(context, task);
    };
    const next = previous.then(invoke, invoke);
    // 任务的 settled 必须等待其整棵后代子树排空后再释放：
    //   否则“父任务未 await 的子/孙任务”尚未结束时，父级的后继兄弟已沿旧快照启动，
    //   造成后代与叔叔任务并发绕过互斥（Repair 008 Final Gap D）。
    const waitDescendants = function () {
      const tail = state.childTails.get(taskId);
      if (!tail) return Promise.resolve();
      return Promise.resolve(tail).then(function () {
        const latest = state.childTails.get(taskId);
        if (latest && latest !== tail) return waitDescendants();
        return undefined;
      });
    };
    const finishTask = function () {
      context.active = false;
      state.outstanding -= 1;
      _settleRecoveryStateDrain(state);
    };
    const settled = next.then(function (value) {
      return waitDescendants().then(function () {
        finishTask();
        return value;
      });
    }, function (err) {
      return waitDescendants().then(function () {
        finishTask();
        throw err;
      }, function () {
        finishTask();
        throw err;
      });
    });
    const swallowed = settled.then(function () {}, function () {});
    for (let i = 0; i < ancestors.length; i++) {
      const ancestorId = ancestors[i];
      const prevAnc = state.childTails.get(ancestorId) || Promise.resolve();
      state.childTails.set(ancestorId, prevAnc.then(function () { return swallowed; }));
    }
    return settled;
  }
  // seq 从 1 起：顶层任务占用 taskId=1，嵌套任务必须从 2 开始分配，
  //   避免嵌套任务与顶层任务 ID 冲突导致祖先队列自锁。
  const state = { seq: 1, outstanding: 0, childTails: new Map(), drainWaiters: [], closed: false };
  const context = _makeRecoveryContext(state, 1, []);
  const finishTopLevel = function () {
    recoveryDiagnostics.activeTopLevelSessions = Math.max(0, recoveryDiagnostics.activeTopLevelSessions - 1);
    _finishRecoveryState(state);
  };
  const run = function () {
    return _runInRecoveryContext(context, function () {
      return Promise.resolve().then(task).then(function (value) {
        return _waitForRecoveryStateDrain(state).then(function () { finishTopLevel(); return value; });
      }, function (err) {
        return _waitForRecoveryStateDrain(state).then(function () { finishTopLevel(); throw err; });
      });
    });
  };
  const next = recoveryTail.then(run, run);
  recoveryTail = next.then(function () {}, function () {});
  return next;
}

module.exports = {
  KEY,
  TRUSTED_OLD_CREDENTIAL_GONE_STATUSES,
  isTrustedOldCredentialGoneStatus,
  readOperations,
  isCompletedRecoveryValid,
  bindingsVerified,
  collectReplaceCoordinationTargets,
  isOperationDeferredByReplaceRecovery,
  runWithRecoveryMutex,
  getRecoveryMutexDiagnostics
};
