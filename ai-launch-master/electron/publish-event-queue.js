'use strict';
// Rokit · 发布成功统计事件队列（Electron Main 进程内）
//
// ═══ 任务 ═══
// 任务 ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001 §六。
//
// ═══ 核心目标 ═══
//   真实发布成功 → 本地持久化事件队列 → 异步上报 → 服务端持久化与去重 → 客户端确认 → 本地队列完成处理。
//
// ═══ 硬性保证 ═══
//   1. **只有真正发布成功才能产生成功事件** —— 本模块只提供「记录」能力，
//      判定成功与否的责任在调用方（各发布根）。本模块**不判断**发布结果。
//   2. **统计系统失败不能影响已经成功完成的发布** —— 本模块的所有写入都包在
//      try/catch 里，**绝不抛异常**给调用方；调用方也不必 await。
//   3. **网络中断时事件保留在本机** —— 事件先落本地队列，再由上报器异步上传。
//   4. **应用重启后能够恢复待上传事件** —— 队列落在 SQLite（v13 迁移的
//      publish_event_queue 表），进程退出不影响已入队的事件。
//   5. **Renderer 不得直接创建、修改或确认事件** —— 本模块**不注册任何 IPC 通道**，
//      只在 Main 进程内被调用。Renderer 无法触碰事件队列。
//
// ═══ 隐私边界（任务 §八）═══
//   事件里**只有**：事件 ID、用户 ID、平台代码、事件类型、成功时间、事件版本。
//   **绝不**包含：作品标题 / 正文 / 视频 / 图片 / 素材 / 本地文件路径 /
//   第三方平台账号名 / AppID / AppSecret / Cookie / Token / 作品链接。
//   本模块对外只暴露 `buildEventPayload()`，它**白名单式**挑字段 ——
//   调用方即使多传了别的字段也不会进入事件。
//
// ═══ 状态机 ═══
//   pending（待上传） → uploading（上传中） → done（已确认，可清理）
//                              ↓
//                            failed（可重试，带 next_attempt_at 退避时间）
//
//   · 「上传中」标记是为了**避免重复并发上传**（见 publish-event-reporter.js）。
//   · 失败事件**绝不被删除** —— 只有服务端明确确认后才清理。

const crypto = require('crypto');

/** 事件类型（当前只有「发布成功」）。 */
const EVENT_TYPE_PUBLISH_SUCCEEDED = 'publish.succeeded';

/** 事件数据结构版本。 */
const EVENT_VERSION = 1;

/** 队列状态。 */
const QueueStatus = {
  PENDING: 'pending',      // 待上传
  UPLOADING: 'uploading',  // 上传中
  DONE: 'done',            // 服务端已确认
  FAILED: 'failed'         // 可重试（带退避时间）
};

/** 已知平台代码（与 publish-permission-map.js 的平台 id 一致）。 */
const KNOWN_PLATFORMS = [
  'github', 'youtube', 'wechat', 'x', 'v2ex', 'juejin', 'facebook',
  'xiaohongshu', 'douyin', 'bili', 'jike', 'zhihu', 'producthunt'
];

/** 依赖注入（测试用）。 */
let storeRef = null;
let loggerRef = null;

/** 注入存储模块（Main 启动时调用）。 */
function setStore(mod) {
  storeRef = mod;
}

/** 注入日志模块（可选）。 */
function setLogger(mod) {
  loggerRef = mod;
}

function logger() {
  if (loggerRef && typeof loggerRef.info === 'function') return loggerRef;
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

// ---------- 事件 ID ----------

/**
 * 生成全局唯一事件 ID。
 *
 * 形态：`evt_<时间戳36进制>_<随机>_<进程内序号>`
 * · 时间戳保证大致有序（便于排查）；
 * · 随机段 + 序号保证**全局唯一**（跨进程、跨机器都不冲突）；
 * · 字符集限定为 [A-Za-z0-9_-] ⇒ 符合服务端的事件 ID 校验。
 */
let seq = 0;

/** 生成一个全局唯一事件 ID。 */
function newEventId() {
  seq = (seq + 1) % 1000000;
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(8).toString('hex');
  return 'evt_' + ts + '_' + rand + '_' + seq.toString(36);
}

// ---------- 事件构造 ----------

/**
 * 构造一条发布成功事件（**白名单式**）。
 *
 * ★ 只挑白名单字段 —— 调用方多传的 title / body / url / path / token 一律丢弃。
 *
 * @param {object} input
 * @param {string} input.platform    平台代码
 * @param {string} [input.eventType] 事件类型（默认 publish.succeeded）
 * @param {string} [input.succeededAt] 成功时间（ISO；默认当前时间）
 * @param {string} [input.userId]    所属用户 ID（由 Main 从会话确定，不信任外部输入）
 * @param {string} [input.eventId]   指定事件 ID（测试用；默认自动生成）
 * @returns {object} 事件对象
 */
function buildEventPayload(input) {
  const i = input || {};
  const platform = String(i.platform || '').trim().toLowerCase();
  const eventType = String(i.eventType || EVENT_TYPE_PUBLISH_SUCCEEDED);
  const succeededAt = String(i.succeededAt || new Date().toISOString());
  const userId = String(i.userId || '');

  return {
    event_id: String(i.eventId || newEventId()),
    user_id: userId,
    platform: platform,
    event_type: eventType,
    succeeded_at: succeededAt,
    event_version: EVENT_VERSION
  };
}

/** 平台代码是否已知（未知平台一律拒绝入队 —— 绝不猜）。 */
function isKnownPlatform(platform) {
  const p = String(platform || '').trim().toLowerCase();
  return KNOWN_PLATFORMS.indexOf(p) >= 0;
}

// ---------- 入队 ----------

/**
 * 把一条发布成功事件写入本地队列。
 *
 * ★ **绝不抛异常** —— 统计系统故障不得影响已经成功完成的发布。
 *   写入失败时只记录日志并返回 { ok:false }。
 *
 * @param {object} input 见 buildEventPayload
 * @returns {{ok:boolean, event_id?:string, error?:string}}
 */
function recordPublishSuccess(input) {
  try {
    const store = storeRef;
    if (!store || typeof store.addPublishEvent !== 'function') {
      logger().warn('[publish-event-queue] store unavailable; event dropped');
      return { ok: false, error: 'store unavailable' };
    }

    const event = buildEventPayload(input);
    if (!isKnownPlatform(event.platform)) {
      logger().warn('[publish-event-queue] unknown platform; event dropped', { platform: event.platform });
      return { ok: false, error: 'unknown platform' };
    }
    if (!event.succeeded_at || isNaN(Date.parse(event.succeeded_at))) {
      logger().warn('[publish-event-queue] invalid succeededAt; event dropped');
      return { ok: false, error: 'invalid succeededAt' };
    }

    const row = store.addPublishEvent({
      event_id: event.event_id,
      user_id: event.user_id,
      platform: event.platform,
      event_type: event.event_type,
      succeeded_at: event.succeeded_at,
      event_version: event.event_version,
      status: QueueStatus.PENDING,
      attempts: 0,
      next_attempt_at: '',
      last_error: ''
    });

    logger().info('[publish-event-queue] event queued', {
      eventId: event.event_id,
      platform: event.platform
    });
    return { ok: true, event_id: event.event_id, row: row || null };
  } catch (e) {
    // ★ 绝不上抛 —— 发布已经成功了，不能因为统计写不进去而让用户看到失败。
    try {
      logger().warn('[publish-event-queue] enqueue failed (ignored)', {
        error: String((e && e.message) || e)
      });
    } catch (_e) { /* ignore */ }
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * 把一条发布成功事件写入队列 —— **永不 reject / 永不抛异常** 的安全包装。
 *
 * 供发布根直接调用：发布成功后调一次即可，不需要 try/catch，也不需要 await。
 */
function safeRecordPublishSuccess(input) {
  try {
    return recordPublishSuccess(input);
  } catch (_e) {
    return { ok: false, error: 'unexpected' };
  }
}

// ---------- 查询 ----------

/** 列出待上传事件（已到重试时间的 pending / failed）。 */
function listPending(limit) {
  try {
    const store = storeRef;
    if (!store || typeof store.listPendingPublishEvents !== 'function') return [];
    return store.listPendingPublishEvents(new Date().toISOString(), limit || 50) || [];
  } catch (e) {
    try { logger().warn('[publish-event-queue] list pending failed', { error: String((e && e.message) || e) }); } catch (_e) {}
    return [];
  }
}

/** 列出全部队列事件（诊断用）。 */
function listAll() {
  try {
    const store = storeRef;
    if (!store || typeof store.listPublishEvents !== 'function') return [];
    return store.listPublishEvents() || [];
  } catch (e) {
    return [];
  }
}

/** 队列概览（诊断用）。 */
function stats() {
  try {
    const store = storeRef;
    if (!store || typeof store.publishEventQueueStats !== 'function') return { total: 0, byStatus: {} };
    return store.publishEventQueueStats();
  } catch (e) {
    return { total: 0, byStatus: {} };
  }
}

// ---------- 状态迁移 ----------

/** 标记事件为「上传中」。 */
function markUploading(eventId, attempts) {
  return patch(eventId, {
    status: QueueStatus.UPLOADING,
    attempts: Number(attempts || 0),
    next_attempt_at: '',
    last_error: ''
  });
}

/** 标记事件为「已确认完成」（服务端明确接收后调用）。 */
function markDone(eventId, attempts) {
  return patch(eventId, {
    status: QueueStatus.DONE,
    attempts: Number(attempts || 0),
    next_attempt_at: '',
    last_error: ''
  });
}

/**
 * 标记事件为「失败可重试」—— **保留事件**，并写入下次重试时间。
 *
 * @param {string} eventId
 * @param {string} error   失败原因（**不含任何凭据**）
 * @param {number} attempts
 * @param {number} nextAttemptAt  下次可尝试的时间戳（毫秒）
 */
function markFailed(eventId, error, attempts, nextAttemptAt) {
  return patch(eventId, {
    status: QueueStatus.FAILED,
    attempts: Number(attempts || 0),
    next_attempt_at: nextAttemptAt ? new Date(nextAttemptAt).toISOString() : '',
    last_error: String(error || '').slice(0, 200)
  });
}

/** 清理一条已完成的事件。 */
function remove(eventId) {
  try {
    const store = storeRef;
    if (!store || typeof store.deletePublishEvent !== 'function') return { ok: false };
    return store.deletePublishEvent(eventId);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/** 通用状态更新（内部）。 */
function patch(eventId, fields) {
  try {
    const store = storeRef;
    if (!store || typeof store.updatePublishEvent !== 'function') return { ok: false };
    return store.updatePublishEvent(eventId, fields);
  } catch (e) {
    try { logger().warn('[publish-event-queue] patch failed', { error: String((e && e.message) || e) }); } catch (_e) {}
    return { ok: false, error: String((e && e.message) || e) };
  }
}

module.exports = {
  EVENT_TYPE_PUBLISH_SUCCEEDED,
  EVENT_VERSION,
  QueueStatus,
  KNOWN_PLATFORMS,
  setStore,
  setLogger,
  newEventId,
  buildEventPayload,
  isKnownPlatform,
  recordPublishSuccess,
  safeRecordPublishSuccess,
  listPending,
  listAll,
  stats,
  markUploading,
  markDone,
  markFailed,
  remove
};
