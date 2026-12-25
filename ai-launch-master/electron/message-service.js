'use strict';
// Rokit · 消息通知与用户反馈服务（Electron Main 进程内）
//
// ═══ 任务 ═══
// 任务 ROKIT-STAGE6-MESSAGE-FEEDBACK-001 §四.2。
//
// ═══ 职责 ═══
//   1. 拉取系统通知 → 写入本地缓存 → 计算未读数 → 通知 Renderer。
//   2. 拉取用户反馈与沟通记录 → 写入本地缓存。
//   3. 定时轮询（single-flight 防并发）。
//   4. 退出登录 / 会话失效 ⇒ 停止同步 + 清理**该用户**的运行态数据。
//
// ═══ 架构约束（任务 §四.2 / 基线 §9.5）═══
//   · **Main 进程负责全部 HTTP**；Renderer 不直接访问服务端。
//   · 复用阶段 3 的 `account-session.authenticatedRequest`（含 Token 刷新），
//     **不**另建一套认证或 Token 管理机制。
//   · Renderer 不持有账号 Token；本模块也**不**向 Renderer 暴露 Token。
//   · 消息变化后通过 IPC 通知 Renderer（基线 §9.5）。
//
// ═══ 离线行为（基线 §9.4）═══
//   · 已缓存消息可离线查看（读本地缓存）。
//   · 网络失败 ⇒ **保留**本地缓存 + 明确回报同步失败（不丢数据）。

const queue = require('./publish-event-queue'); // 复用其 logger 兜底风格

/** 默认轮询间隔（毫秒）。 */
const DEFAULT_POLL_INTERVAL_MS = 60 * 1000;

/** 每次同步拉取的消息条数。 */
const SYNC_MESSAGE_LIMIT = 50;

/** 依赖注入（测试用）。 */
let storeRef = null;
let sessionRef = null;
let loggerRef = null;

/** 定时器句柄。 */
let pollTimer = null;

/** single-flight：同步进行中为 true。 */
let syncing = false;

/** 是否已暂停同步（退出登录 / 会话失效）。 */
let paused = false;

/** 当前登录用户 ID（运行态；未登录为空串）。 */
let currentUserId = '';

/** 最近一次同步的统计（诊断用）。 */
let lastSync = {
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: '',
  syncedMessages: 0,
  syncedTickets: 0
};

/** 注入存储模块。 */
function setStore(mod) { storeRef = mod; }

/** 注入账号会话模块（阶段 3）。 */
function setSession(mod) { sessionRef = mod; }

/** 注入日志模块（可选）。 */
function setLogger(mod) { loggerRef = mod; }

/** 注入定时器（测试用）。 */
let setTimerRef = null;
let clearTimerRef = null;
function setTimers(setTimer, clearTimer) {
  setTimerRef = typeof setTimer === 'function' ? setTimer : null;
  clearTimerRef = typeof clearTimer === 'function' ? clearTimer : null;
}

function logger() {
  if (loggerRef && typeof loggerRef.info === 'function') return loggerRef;
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

// ---------------------------------------------------------------------------
// 会话与用户
// ---------------------------------------------------------------------------

/** 当前登录用户 ID（只来自 Main 的账号会话）。 */
function currentUser() {
  try {
    const session = sessionRef;
    if (!session || typeof session.getStatusView !== 'function') return null;
    const view = session.getStatusView();
    if (!view || view.status !== 'signed-in') return null;
    const id = view.account && view.account.id;
    if (id === null || id === undefined || String(id) === '') return null;
    return String(id);
  } catch (e) {
    return null;
  }
}

/** 是否可以同步（已登录 + 未暂停）。 */
function canSync() {
  if (paused) return false;
  return !!currentUser();
}

// ---------------------------------------------------------------------------
// HTTP（走阶段 3 的会话认证请求）
// ---------------------------------------------------------------------------

/**
 * 发一次带认证的请求。
 *
 * ★ 复用 `account-session.authenticatedRequest`：它已处理
 *   「Access Token 过期 ⇒ 刷新 ⇒ 重试一次」与「会话失效 ⇒ 清除本地凭据」。
 *
 * @returns {Promise<{ok:boolean, code:string, kind:string, message:string, data:any}>}
 */
async function request(path, opts) {
  const o = opts || {};
  const session = sessionRef;
  if (!session || typeof session.authenticatedRequest !== 'function') {
    return { ok: false, code: 'NO_SESSION', kind: 'unknown', message: '账号会话模块不可用', data: null };
  }
  const res = await session.authenticatedRequest(path, {
    method: o.method || 'GET',
    body: o.body,
    timeoutMs: o.timeoutMs || 15000
  });
  return {
    ok: !!res.ok,
    code: res.code || (res.ok ? 'OK' : 'UNKNOWN'),
    kind: res.kind || '',
    message: res.message || '',
    data: res.data || null
  };
}

// ---------------------------------------------------------------------------
// 同步
// ---------------------------------------------------------------------------

/**
 * 同步一次：拉取系统通知 + 我的反馈，写入本地缓存。
 *
 * @returns {Promise<{ok:boolean, reason?:string, messages?:number, tickets?:number, unreadCount?:number}>}
 */
async function syncOnce() {
  if (paused) return { ok: false, reason: 'paused' };
  const userId = currentUser();
  if (!userId) return { ok: false, reason: 'not-logged-in' };
  if (syncing) return { ok: false, reason: 'in-flight' };

  syncing = true;
  lastSync.lastAttemptAt = new Date().toISOString();
  try {
    // ---- 1. 系统通知 ----
    const msgRes = await request('/messages?page=1&pageSize=' + SYNC_MESSAGE_LIMIT);
    let syncedMessages = 0;
    let unreadCount = 0;
    if (msgRes.ok && msgRes.data && Array.isArray(msgRes.data.items)) {
      for (const m of msgRes.data.items) {
        storeRef.cacheMessage(userId, m);
        syncedMessages++;
      }
      unreadCount = Number(msgRes.data.unreadCount || 0);
    } else if (!msgRes.ok) {
      // ★ 网络 / 服务端失败 ⇒ **保留**本地缓存（不清空），回报失败
      lastSync.lastError = msgRes.code || 'UNKNOWN';
      return {
        ok: false,
        reason: msgRes.code || 'UNKNOWN',
        kind: msgRes.kind || '',
        message: msgRes.message || '',
        syncedMessages: 0,
        syncedTickets: 0
      };
    }

    // ---- 2. 我的反馈 ----
    const fbRes = await request('/feedback?page=1&pageSize=' + SYNC_MESSAGE_LIMIT);
    let syncedTickets = 0;
    if (fbRes.ok && fbRes.data && Array.isArray(fbRes.data.items)) {
      for (const t of fbRes.data.items) {
        storeRef.cacheFeedbackTicket(userId, t);
        syncedTickets++;
        // 同步该反馈的沟通记录（离线可看详情）
        const detailRes = await request('/feedback/' + encodeURIComponent(t.id));
        if (detailRes.ok && detailRes.data && Array.isArray(detailRes.data.messages)) {
          for (const m of detailRes.data.messages) {
            storeRef.cacheFeedbackMessage(userId, t.id, m);
          }
          // 详情带最新状态 → 回写摘要缓存
          storeRef.cacheFeedbackTicket(userId, detailRes.data);
        }
      }
    } else if (!fbRes.ok) {
      lastSync.lastError = fbRes.code || 'UNKNOWN';
      return {
        ok: false,
        reason: fbRes.code || 'UNKNOWN',
        kind: fbRes.kind || '',
        message: fbRes.message || '',
        syncedMessages: syncedMessages,
        syncedTickets: 0,
        unreadCount: unreadCount
      };
    }

    currentUserId = userId;
    lastSync.syncedMessages = syncedMessages;
    lastSync.syncedTickets = syncedTickets;
    lastSync.lastSuccessAt = new Date().toISOString();
    lastSync.lastError = '';

    logger().info('[message-service] synced', {
      messages: syncedMessages,
      tickets: syncedTickets,
      unreadCount: unreadCount
    });

    return { ok: true, messages: syncedMessages, tickets: syncedTickets, unreadCount: unreadCount };
  } catch (e) {
    // ★ 同步异常**绝不**上抛（不影响本地创作功能）
    lastSync.lastError = 'EXCEPTION';
    logger().warn('[message-service] sync failed (ignored)', {
      error: String((e && e.message) || e)
    });
    return { ok: false, reason: 'EXCEPTION' };
  } finally {
    syncing = false;
  }
}

// ---------------------------------------------------------------------------
// 调度
// ---------------------------------------------------------------------------

/** 启动定时轮询。 */
function start(opts) {
  const o = opts || {};
  const interval = Math.max(10000, Number(o.intervalMs) || DEFAULT_POLL_INTERVAL_MS);
  stop();
  const setTimer = setTimerRef || setTimeout;
  const tick = async function () {
    try { await syncOnce(); } catch (e) { /* ignore */ }
    try {
      pollTimer = setTimer(tick, interval);
      if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
    } catch (_e) { /* ignore */ }
  };
  pollTimer = setTimer(tick, interval);
  if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
  logger().info('[message-service] started', { intervalMs: interval });
}

/** 停止定时轮询（**不删除**任何缓存）。 */
function stop() {
  if (pollTimer) {
    try {
      const clearTimer = clearTimerRef || clearTimeout;
      clearTimer(pollTimer);
    } catch (_e) { /* ignore */ }
  }
  pollTimer = null;
}

/**
 * 暂停同步（退出登录 / 会话失效时调用）。
 *
 * ★ **只清理该用户自己的缓存** —— 绝不影响其他账号的数据。
 */
function pause(reason) {
  paused = true;
  stop();
  const uid = currentUserId || currentUser() || '';
  if (uid && storeRef && typeof storeRef.clearMessageCache === 'function') {
    try { storeRef.clearMessageCache(uid); } catch (e) { /* ignore */ }
  }
  currentUserId = '';
  logger().info('[message-service] paused', { reason: String(reason || '') });
}

/** 恢复同步（重新登录后调用）。 */
function resume(reason) {
  paused = false;
  logger().info('[message-service] resumed', { reason: String(reason || '') });
  try {
    syncOnce().catch(function (e) { /* ignore */ });
  } catch (e) { /* ignore */ }
}

/** 立即触发一次同步。 */
function syncNow() {
  try { return syncOnce(); } catch (e) { return Promise.resolve({ ok: false, reason: 'EXCEPTION' }); }
}

/** 同步状态（诊断用）。 */
function status() {
  return {
    paused: paused,
    syncing: syncing,
    polling: !!pollTimer,
    userId: currentUserId || currentUser() || '',
    last: Object.assign({}, lastSync)
  };
}

/** 供测试重置内部状态。 */
function _resetState() {
  stop();
  paused = false;
  syncing = false;
  currentUserId = '';
  lastSync = { lastAttemptAt: null, lastSuccessAt: null, lastError: '', syncedMessages: 0, syncedTickets: 0 };
}

module.exports = {
  DEFAULT_POLL_INTERVAL_MS,
  SYNC_MESSAGE_LIMIT,
  setStore,
  setSession,
  setLogger,
  setTimers,
  currentUser,
  canSync,
  request,
  syncOnce,
  start,
  stop,
  pause,
  resume,
  syncNow,
  status,
  _resetState
};
