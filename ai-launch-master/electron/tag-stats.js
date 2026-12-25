'use strict';
// Rokit · 标签使用事件上报（Electron Main 进程内）
//
// ═══ 任务 ═══
// 任务 ROKIT-STAGE7-OPERATIONS-STATISTICS-MANAGEMENT-001 §三.3。
//
// ═══ 核心规则 ═══
//   ★ **未授权 ⇒ 根本不上报**（本地第一道门）。
//   ★ 服务端**也会**校验（未授权 ⇒ 403）—— 那是权威的第二道门。
//   ★ 只上传：标签名称 / 平台 / 时间 / 唯一事件 ID。
//     **绝不**上传作品标题 / 正文 / 视频 / 图片 / 素材 / 文件路径 /
//     第三方账号 / Cookie / Token / AppID / AppSecret。
//
// ═══ 与阶段 5 的关系 ═══
//   阶段 5 的发布成功统计是**独立**的事件队列（publish_event_queue）。
//   本模块是**另一条**通道（tag_usage_events）——
//   两者**不混用**，也不共用事件表（阶段 5 §八「发布统计与未来标签统计必须保持独立」）。

const consent = require('./stat-consent');

/** 单次最多上报多少条。 */
const MAX_BATCH = 50;

/** 请求路径。 */
const TAG_EVENTS_PATH = '/stats/tag-events';

/** 依赖注入（测试用）。 */
let accountSessionRef = null;
let loggerRef = null;

function setSession(mod) { accountSessionRef = mod; }
function setLogger(mod) { loggerRef = mod; }

function logger() {
  if (loggerRef && typeof loggerRef.info === 'function') return loggerRef;
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

function session() {
  return accountSessionRef || require('./account-session');
}

/** 生成唯一事件 ID。 */
function newEventId() {
  const crypto = require('crypto');
  return 'tag_' + Date.now().toString(36) + '_' + crypto.randomBytes(8).toString('hex');
}

/**
 * 构造一条标签事件（**白名单式** —— 多传的字段一律丢弃）。
 */
function buildTagEvent(input) {
  const i = input || {};
  return {
    eventId: String(i.eventId || newEventId()),
    tagName: String(i.tagName || '').trim().slice(0, 100),
    platform: String(i.platform || '').trim().toLowerCase().slice(0, 32),
    occurredAt: String(i.occurredAt || new Date().toISOString())
  };
}

/**
 * 上报一批标签使用事件。
 *
 * ★ **未授权 ⇒ 直接返回，不发任何请求**（本地第一道门）。
 * @returns {Promise<{ok:boolean, skipped?:boolean, accepted?:number, duplicates?:number, message?:string}>}
 */
async function uploadTagEvents(events) {
  // ★ 第一道门：未授权 ⇒ 根本不上报（连请求都不发）。
  if (!consent.isTagStatsEnabled()) {
    return { ok: true, skipped: true, accepted: 0, duplicates: 0, reason: 'not-authorized' };
  }

  const list = Array.isArray(events) ? events : [];
  if (!list.length) return { ok: true, accepted: 0, duplicates: 0, reason: 'empty' };

  // 白名单构造（丢弃任何多余字段）
  const payload = {
    events: list
      .map(buildTagEvent)
      .filter(e => e.tagName && e.platform)
      .slice(0, MAX_BATCH)
  };
  if (!payload.events.length) return { ok: true, accepted: 0, duplicates: 0, reason: 'empty' };

  try {
    const res = await session().authenticatedRequest(TAG_EVENTS_PATH, {
      method: 'POST',
      body: payload,
      timeoutMs: 15000
    });
    if (!res || !res.ok) {
      // ★ 服务端拒绝（多半是「未授权」）⇒ 不重试、不视为成功。
      const kind = (res && res.kind) || '';
      const code = (res && res.code) || 'UNKNOWN';
      try {
        logger().warn('[tag-stats] 上报被拒绝', { code: code, kind: kind });
      } catch (_e) {}
      return {
        ok: false,
        accepted: 0,
        duplicates: 0,
        code: code,
        kind: kind,
        message: (res && res.message) || '标签统计上报失败'
      };
    }
    return {
      ok: true,
      accepted: Number((res.data && res.data.accepted) || 0),
      duplicates: Number((res.data && res.data.duplicates) || 0)
    };
  } catch (e) {
    // ★ 网络失败 ⇒ 如实回报，**不**假装成功。
    try {
      logger().warn('[tag-stats] 上报异常', { error: String((e && e.message) || e) });
    } catch (_e) {}
    return {
      ok: false,
      accepted: 0,
      duplicates: 0,
      message: String((e && e.message) || e)
    };
  }
}

/**
 * 记录一次标签使用（便捷入口）。
 *
 * ★ 未授权时**直接返回**（什么都不做）。
 */
async function recordTagUse(tagName, platform, occurredAt) {
  if (!consent.isTagStatsEnabled()) return { ok: true, skipped: true, reason: 'not-authorized' };
  return uploadTagEvents([{ tagName: tagName, platform: platform, occurredAt: occurredAt }]);
}

module.exports = {
  MAX_BATCH,
  TAG_EVENTS_PATH,
  setSession,
  setLogger,
  newEventId,
  buildTagEvent,
  uploadTagEvents,
  recordTagUse
};
