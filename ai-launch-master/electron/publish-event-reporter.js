'use strict';
// Rokit · 发布成功统计事件上报器（Electron Main 进程内）
//
// ═══ 任务 ═══
// 任务 ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001 §九。
//
// ═══ 职责 ═══
//   1. 把本地队列里的待上传事件**批量**发给服务端（POST /api/v1/stats/publish-events）。
//   2. **上传成功并收到服务端确认后**，才把本地事件标记为已完成。
//   3. 上传失败 / 超时 / 服务端临时错误 ⇒ **保留事件**，按退避策略稍后重试。
//   4. 网络恢复后**自动补传**（定时轮询 + 登录/恢复会话后立即触发）。
//   5. 退出登录 / 会话失效 ⇒ **暂停上传**，但**绝不删除**尚未上报的事件。
//   6. 重新登录后 ⇒ **用户归属检查**：只上传属于当前登录用户的事件。
//
// ═══ 硬性保证 ═══
//   ★ **严禁统计模块的异常向上影响发布结果。**
//     本模块的所有对外入口都包在 try/catch 里，**绝不 reject**。
//     发布已经成功的事实在任何情况下都不会因为统计上报失败而被改写。
//
// ═══ 退避策略 ═══
//   第 n 次失败后的等待时间 = min(baseDelay * 2^(n-1), maxDelay)
//   默认 baseDelay = 15s，maxDelay = 30min。
//   · 指数退避 ⇒ 避免持续请求（任务 §六.7）。
//   · 上限 30min ⇒ 网络长时间不可用时也不会刷屏。
//
// ═══ 并发保护 ═══
//   ★ 同一时刻**只允许一次**上传在飞（single-flight）——
//     避免定时轮询、登录触发、发布触发三条路径重复并发上传同一批事件。

const queue = require('./publish-event-queue');

/** 单次上传最多带多少条事件（与服务端批量上限 50 对齐）。 */
const MAX_BATCH = 50;

/** 基础退避间隔（毫秒）。 */
const BASE_DELAY_MS = 15 * 1000;

/** 最大退避间隔（毫秒）。 */
const MAX_DELAY_MS = 30 * 60 * 1000;

/** 轮询间隔（毫秒）—— 网络正常时的补传节奏。 */
const DEFAULT_POLL_INTERVAL_MS = 60 * 1000;

/** 上传请求超时（毫秒）。 */
const UPLOAD_TIMEOUT_MS = 15 * 1000;

/** 依赖注入（测试用）。 */
let sessionRef = null;
let apiRef = null;
let setTimerRef = null;
let clearTimerRef = null;

/** 定时器句柄。 */
let pollTimer = null;

/** single-flight 保护：正在上传时为 true。 */
let uploading = false;

/** 是否已暂停上传（退出登录 / 会话失效）。 */
let paused = false;

/** 最近一次上报的统计（诊断用）。 */
let lastStats = {
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: '',
  uploaded: 0,
  duplicates: 0,
  failed: 0
};

/** 注入账号会话模块（阶段 3）。 */
function setSession(mod) {
  sessionRef = mod;
}

/** 注入账号 API 模块（阶段 3）。 */
function setApi(mod) {
  apiRef = mod;
}

/** 注入定时器（测试用）。 */
function setTimers(setTimer, clearTimer) {
  setTimerRef = typeof setTimer === 'function' ? setTimer : null;
  clearTimerRef = typeof clearTimer === 'function' ? clearTimer : null;
}

function logger() {
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

// ---------- 退避计算 ----------

/**
 * 计算第 n 次失败后的等待时间。
 *
 * @param {number} attempts 已尝试次数（≥1）
 * @returns {number} 毫秒
 */
function backoffDelayMs(attempts) {
  const n = Math.max(1, Number(attempts) || 1);
  // 指数退避 + 上限；用 min 防止 2^n 溢出
  const raw = BASE_DELAY_MS * Math.pow(2, Math.min(n - 1, 20));
  return Math.min(raw, MAX_DELAY_MS);
}

// ---------- 会话 / 用户归属 ----------

/**
 * 取当前登录用户 ID。
 *
 * ★ 用户 ID **只**来自 Main 内的账号会话（服务端确认过的登录态），
 *   绝不从事件数据或外部输入里取。
 *
 * @returns {string|null} userId；未登录 / 会话无效 ⇒ null
 */
function currentUserId() {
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

/** 当前是否处于「可上传」状态（已登录 + 未暂停）。 */
function canUpload() {
  if (paused) return false;
  return !!currentUserId();
}

// ---------- 上传 ----------

/**
 * 上传一批事件。
 *
 * @param {object} [opts]
 * @param {number} [opts.limit] 本次最多上传多少条
 * @returns {Promise<object>} { ok, uploaded, duplicates, failed, skipped, reason }
 */
async function uploadOnce(opts) {
  const o = opts || {};
  const limit = Math.max(1, Math.min(Number(o.limit) || MAX_BATCH, MAX_BATCH));

  // ---- 前置条件：已登录 + 未暂停 ----
  if (paused) {
    return { ok: false, uploaded: 0, duplicates: 0, failed: 0, skipped: 0, reason: 'paused' };
  }
  const userId = currentUserId();
  if (!userId) {
    // ★ 未登录 ⇒ 暂停上传，但**不删除**任何事件。
    return { ok: false, uploaded: 0, duplicates: 0, failed: 0, skipped: 0, reason: 'not-logged-in' };
  }

  // ---- single-flight：避免重复并发上传 ----
  if (uploading) {
    return { ok: false, uploaded: 0, duplicates: 0, failed: 0, skipped: 0, reason: 'in-flight' };
  }

  // ---- 取待上传事件 ----
  const candidates = queue.listPending(limit);
  if (!candidates.length) {
    return { ok: true, uploaded: 0, duplicates: 0, failed: 0, skipped: 0, reason: 'empty' };
  }

  // ---- ★ 用户归属检查 ----
  //   只上传「明确属于当前登录用户」的事件。
  //   · 事件自带 user_id 且与当前用户一致 ⇒ 可传；
  //   · 事件 user_id 为空（旧版本写入 / 归属未确定）⇒ **不传**，
  //     避免把 A 账号的事件传到 B 账号名下。
  const mine = [];
  const skippedWrongUser = [];
  for (const ev of candidates) {
    const owner = String((ev && ev.user_id) || '');
    if (!owner) {
      skippedWrongUser.push({ eventId: ev && ev.event_id, reason: 'no-owner' });
      continue;
    }
    if (owner !== userId) {
      skippedWrongUser.push({ eventId: ev && ev.event_id, reason: 'owner-mismatch' });
      continue;
    }
    mine.push(ev);
  }

  if (!mine.length) {
    // 全部事件都属于别的账号 / 归属未确定 ⇒ 本次不传（**绝不删除**）。
    if (skippedWrongUser.length) {
      logger().info('[publish-event-reporter] skipped events not owned by current user', {
        count: skippedWrongUser.length,
        reasons: skippedWrongUser.map(x => x.reason).filter((v, i, a) => a.indexOf(v) === i)
      });
    }
    return { ok: true, uploaded: 0, duplicates: 0, failed: 0, skipped: skippedWrongUser.length, reason: 'no-owned-events' };
  }

  uploading = true;
  const nowIso = new Date().toISOString();
  lastStats.lastAttemptAt = nowIso;

  // ---- 标记为「上传中」 ----
  // ★ 先把「本次尝试次数」**快照**下来（attemptCount）。
  //   不能在后面再从 ev.attempts 读 —— queue.markUploading() 会把新值写回**同一行对象**
  //   （存储层返回的就是队列里的那一条），ev.attempts 会随之变化 ⇒ 计数会被多加一次。
  const attemptCount = new Map();
  for (const ev of mine) {
    const n = (Number(ev.attempts) || 0) + 1;
    attemptCount.set(String(ev.event_id), n);
    queue.markUploading(ev.event_id, n);
  }

  const payload = {
    events: mine.map((ev) => ({
      eventId: String(ev.event_id),
      platform: String(ev.platform),
      eventType: String(ev.event_type),
      succeededAt: String(ev.succeeded_at),
      eventVersion: Number(ev.event_version) || 1
    }))
  };

  let res = null;
  try {
    res = await sendEvents(payload);
  } catch (e) {
    res = { ok: false, code: 'EXCEPTION', message: String((e && e.message) || e), kind: 'unknown' };
  } finally {
    uploading = false;
  }

  // ---- 上传失败 ⇒ 保留事件，按退避安排重试 ----
  if (!res || !res.ok) {
    const code = (res && res.code) || 'UNKNOWN';
    const kind = (res && res.kind) || 'unknown';
    lastStats.lastError = code;

    // ★ 会话失效 ⇒ 暂停上传，交由现有账号会话机制处理（**不删除事件**）。
    if (kind === 'session_expired' || kind === 'session_revoked' || kind === 'unauthenticated' || kind === 'account_disabled') {
      paused = true;
      logger().warn('[publish-event-reporter] session invalid; upload paused (events kept)', { code: code });
      for (const ev of mine) {
        queue.markFailed(ev.event_id, code, attemptCount.get(String(ev.event_id)) || 1, Date.now() + MAX_DELAY_MS);
      }
      return { ok: false, uploaded: 0, duplicates: 0, failed: mine.length, skipped: 0, reason: 'session-invalid' };
    }

    for (const ev of mine) {
      const attempts = attemptCount.get(String(ev.event_id)) || 1;
      const delay = backoffDelayMs(attempts);
      queue.markFailed(ev.event_id, code, attempts, Date.now() + delay);
    }
    logger().warn('[publish-event-reporter] upload failed; events kept for retry', {
      code: code,
      kind: kind,
      count: mine.length
    });
    return { ok: false, uploaded: 0, duplicates: 0, failed: mine.length, skipped: skippedWrongUser.length, reason: code };
  }

  // ---- 上传成功 ⇒ 服务端确认了哪些事件 ----
  const data = res.data || {};
  const results = Array.isArray(data.results) ? data.results : [];
  const confirmed = new Set();
  const duplicateIds = new Set();
  let duplicates = 0;
  for (const r of results) {
    if (!r || !r.eventId) continue;
    // accepted 与 duplicate **都**算「服务端已接收」⇒ 可以标记完成。
    confirmed.add(String(r.eventId));
    if (r.outcome === 'duplicate') {
      duplicates++;
      duplicateIds.add(String(r.eventId));
    }
  }

  let uploaded = 0;
  let failed = 0;
  for (const ev of mine) {
    const id = String(ev.event_id);
    if (confirmed.has(id)) {
      // ★ 只有拿到服务端确认才标记完成。
      queue.markDone(id, attemptCount.get(id) || 1);
      // uploaded 只统计「服务端**新写入**」的事件；
      // 重复事件单独由 duplicates 统计（两者都算「服务端已接收」⇒ 都标记完成）。
      if (!duplicateIds.has(id)) uploaded++;
    } else {
      // 服务端没确认这一条 ⇒ 保留并重试（**绝不**当成成功）。
      const attempts = attemptCount.get(id) || 1;
      queue.markFailed(id, 'not-confirmed', attempts, Date.now() + backoffDelayMs(attempts));
      failed++;
    }
  }

  lastStats.uploaded += uploaded;
  lastStats.duplicates += duplicates;
  lastStats.failed += failed;
  lastStats.lastSuccessAt = new Date().toISOString();
  lastStats.lastError = '';

  logger().info('[publish-event-reporter] upload succeeded', {
    uploaded: uploaded,
    duplicates: duplicates,
    failed: failed,
    skipped: skippedWrongUser.length
  });

  return {
    ok: true,
    uploaded: uploaded,
    duplicates: duplicates,
    failed: failed,
    skipped: skippedWrongUser.length,
    reason: 'ok'
  };
}

/**
 * 发一次 HTTP 请求给服务端。
 *
 * ★ 优先复用阶段 3 的 `account-session.authenticatedRequest`：
 *   它已经处理了「Access Token 过期 ⇒ 刷新 ⇒ 重试一次」和
 *   「会话失效 ⇒ 清除本地凭据」的逻辑（阶段 3 的既有行为）。
 */
async function sendEvents(payload) {
  const session = sessionRef;
  if (session && typeof session.authenticatedRequest === 'function') {
    const r = await session.authenticatedRequest('/stats/publish-events', {
      method: 'POST',
      body: payload,
      timeoutMs: UPLOAD_TIMEOUT_MS
    });
    return {
      ok: !!r.ok,
      code: r.code || (r.ok ? 'OK' : 'UNKNOWN'),
      message: r.message || '',
      kind: r.kind || '',
      data: r.data || null
    };
  }

  // 兜底：没有会话模块时用 API 模块直连（测试用）。
  const api = apiRef;
  if (!api || typeof api.requestOnce !== 'function') {
    return { ok: false, code: 'NO_CLIENT', message: '账号服务客户端不可用', kind: 'unknown', data: null };
  }
  const baseUrl = typeof session.currentBaseUrl === 'function'
    ? session.currentBaseUrl()
    : api.DEFAULT_BASE_URL;
  const r = await api.requestOnce({
    baseUrl: baseUrl,
    path: '/stats/publish-events',
    method: 'POST',
    body: payload,
    timeoutMs: UPLOAD_TIMEOUT_MS
  });
  return { ok: !!r.ok, code: r.code || 'UNKNOWN', message: r.message || '', kind: r.kind || '', data: r.data || null };
}

// ---------- 调度 ----------

/**
 * 启动定时补传。
 *
 * @param {object} [opts]
 * @param {number} [opts.intervalMs] 轮询间隔
 */
function start(opts) {
  const o = opts || {};
  const interval = Math.max(5000, Number(o.intervalMs) || DEFAULT_POLL_INTERVAL_MS);
  stop();
  const setTimer = setTimerRef || setTimeout;
  const tick = async function () {
    try {
      await uploadOnce({});
    } catch (e) {
      // ★ 定时器里的异常绝不影响应用。
      try { logger().warn('[publish-event-reporter] poll tick failed', { error: String((e && e.message) || e) }); } catch (_e) {}
    }
    try {
      pollTimer = setTimer(tick, interval);
      if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
    } catch (_e) { /* ignore */ }
  };
  pollTimer = setTimer(tick, interval);
  if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
  logger().info('[publish-event-reporter] started', { intervalMs: interval });
}

/** 停止定时补传（不删除任何事件）。 */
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
 * 暂停上传（退出登录 / 会话失效时调用）。
 *
 * ★ **绝不删除**尚未上报的事件。
 */
function pause(reason) {
  paused = true;
  logger().info('[publish-event-reporter] paused', { reason: String(reason || '') });
}

/**
 * 恢复上传（重新登录后调用）。
 *
 * 恢复后会**立即**尝试补传一次（网络已恢复时无需等到下一个轮询周期）。
 */
function resume(reason) {
  paused = false;
  logger().info('[publish-event-reporter] resumed', { reason: String(reason || '') });
  // 立即补传一次（失败不影响：事件仍在队列里等下一轮）。
  try {
    uploadOnce({}).catch(function (e) {
      try { logger().warn('[publish-event-reporter] immediate upload failed', { error: String((e && e.message) || e) }); } catch (_e) {}
    });
  } catch (e) { /* ignore */ }
}

/** 立即触发一次上传（不改变暂停状态）。 */
function flushNow() {
  try {
    return uploadOnce({});
  } catch (e) {
    return Promise.resolve({ ok: false, reason: 'exception' });
  }
}

/** 上报器状态（诊断用）。 */
function status() {
  return {
    paused: paused,
    uploading: uploading,
    polling: !!pollTimer,
    userId: currentUserId(),
    queue: queue.stats(),
    last: Object.assign({}, lastStats)
  };
}

/** 供测试重置内部状态。 */
function _resetState() {
  stop();
  paused = false;
  uploading = false;
  lastStats = { lastAttemptAt: null, lastSuccessAt: null, lastError: '', uploaded: 0, duplicates: 0, failed: 0 };
}

module.exports = {
  MAX_BATCH,
  BASE_DELAY_MS,
  MAX_DELAY_MS,
  DEFAULT_POLL_INTERVAL_MS,
  UPLOAD_TIMEOUT_MS,
  setSession,
  setApi,
  setTimers,
  backoffDelayMs,
  currentUserId,
  canUpload,
  uploadOnce,
  sendEvents,
  start,
  stop,
  pause,
  resume,
  flushNow,
  status,
  _resetState
};
