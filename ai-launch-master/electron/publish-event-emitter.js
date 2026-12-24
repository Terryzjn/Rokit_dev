'use strict';
// Rokit · 发布成功事件发射器（Electron Main 进程内）
//
// ═══ 任务 ═══
// 任务 ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001 §五 / §六 / §九。
//
// ═══ 为什么单独成文件 ═══
//   1. 事件必须在 **Main** 内产生（Renderer 不得创建 / 修改 / 确认事件）。
//   2. 事件必须带上**当前登录用户 ID** —— 这个 ID 只能从 Main 的账号会话取，
//      Renderer 提交的 userId 一律不信。
//   3. 各发布根（9 个）都要在「真的成功」时调用发射器 —— 统一入口便于审计：
//      `emitPublishSuccess('github', 'githubPutFile')`。
//
// ═══ 硬性保证 ═══
//   ★ 发射器**永不抛异常** —— 发布已经成功了，统计不能反过来让发布看起来失败。
//   ★ 写入队列**不做网络 IO** —— 只是往本地 SQLite 插一行，足够短小。
//     网络上报由 publish-event-reporter.js 异步完成。

const crypto = require('crypto');

const queue = require('./publish-event-queue');

/** 依赖注入（测试用）。 */
let sessionRef = null;

/**
 * ★ 关联去重表（correlation）。
 *
 * 为什么要它：
 *   「首秀计划」的 GitHub 任务会依次调用**三个** Main 发布根
 *   （githubPutVideo → githubPublishPages → githubPutFile），
 *   而它们其实是**同一次逻辑发布操作**。
 *   如果每个根都发一条事件，一次计划发布会被统计成 3 次 ⇒ 计数虚高。
 *
 * 做法：
 *   · 调用方传入 `correlationKey`（首秀计划用任务的 pub_key；
 *     普通单平台发布用一次性键）。
 *   · 同一个 correlationKey **只产生一个事件**（首次调用即绑定 event_id）。
 *   · 后续同 key 的调用直接复用该 event_id ⇒ 队列里只有一行 ⇒ 幂等。
 *
 * 内存态即可（进程内）：应用重启后重复执行同一任务会重新入队，
 * 但服务端 (user_id, event_id) 唯一索引 + 本地 event_id 主键仍能挡住重复计数，
 * 因为 event_id 由 correlationKey **确定性派生**（见 deriveEventId）。
 */
const correlationMap = new Map();

/** 注入账号会话模块（Main 启动时调用）。 */
function setSession(mod) {
  sessionRef = mod;
}

/**
 * 由关联键**确定性派生**事件 ID。
 *
 * ★ 确定性 ⇒ 同一次逻辑发布操作即使被重复执行（应用重启 / 任务重跑），
 *   派生出的 event_id 相同 ⇒ 本地主键与服务端唯一索引都能挡住重复计数。
 *
 * 事件 ID 必须匹配服务端正则 /^[A-Za-z0-9_-]+$/ 且长度 8..64 ——
 * 这里用 'evt_c_' + sha256 前 32 位（hex）。
 */
function deriveEventId(correlationKey) {
  const key = String(correlationKey || '');
  if (!key) return '';
  const hash = crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32);
  return 'evt_c_' + hash;
}

/**
 * 取当前登录用户 ID。
 *
 * ★ 用户 ID **只**来自 Main 内的账号会话（服务端确认过的登录态）。
 *   未登录 / 会话无效 ⇒ 返回空串 ⇒ 事件**不入队**
 *   （没有归属的事件上传后会被服务端归到错误账号下，必须避免）。
 *
 * @returns {string}
 */
function currentUserId() {
  try {
    const session = sessionRef;
    if (!session || typeof session.getStatusView !== 'function') return '';
    const view = session.getStatusView();
    if (!view || view.status !== 'signed-in') return '';
    const id = view.account && view.account.id;
    if (id === null || id === undefined || String(id) === '') return '';
    return String(id);
  } catch (e) {
    return '';
  }
}

/**
 * 发射一条「发布成功」事件。
 *
 * ★ 本函数**永不抛异常**，也**永不 reject**（同步返回结果对象）。
 * ★ 失败时只记日志 —— 统计故障不得影响已经成功完成的发布。
 *
 * @param {string} platform    平台代码（github / youtube / wechat / …）
 * @param {string} [source]    调用来源（仅用于日志审计，**不入事件**）
 * @param {object} [opts]
 * @param {string} [opts.succeededAt]   成功时间（ISO；默认当前时间）
 * @param {string} [opts.eventId]       指定事件 ID（幂等去重用）
 * @param {string} [opts.correlationKey] 关联键（同一次逻辑发布操作只产生一个事件）
 * @returns {{ok:boolean, event_id?:string, reason?:string, deduped?:boolean}}
 */
function emitPublishSuccess(platform, source, opts) {
  try {
    const userId = currentUserId();
    if (!userId) {
      // 未登录 ⇒ 不产生事件（事件必须有明确归属）。
      // ★ 这**不是**发布失败 —— 发布本身已经成功了，只是不统计。
      logSkip(source, platform, 'not-logged-in');
      return { ok: false, reason: 'not-logged-in' };
    }
    const o = opts || {};

    // ---- 关联去重：同一次逻辑发布操作只产生一个事件 ----
    let eventId = String(o.eventId || '');
    let deduped = false;
    const corrKey = String(o.correlationKey || '');
    if (corrKey) {
      eventId = deriveEventId(corrKey);
      if (correlationMap.has(corrKey)) {
        // 同一次操作的后续子步骤 ⇒ 复用同一个 event_id（队列里仍是一行）
        deduped = true;
      } else {
        correlationMap.set(corrKey, eventId);
      }
    }

    const res = queue.safeRecordPublishSuccess({
      platform: platform,
      userId: userId,
      succeededAt: o.succeededAt,
      eventId: eventId
    });
    if (!res || !res.ok) {
      logSkip(source, platform, (res && res.error) || 'enqueue-failed');
      return { ok: false, reason: (res && res.error) || 'enqueue-failed' };
    }
    try {
      logger().info('[publish-event] emitted', {
        platform: platform,
        source: source || '',
        eventId: res.event_id,
        deduped: deduped
      });
    } catch (_e) { /* ignore */ }
    return { ok: true, event_id: res.event_id, deduped: deduped };
  } catch (e) {
    // ★ 绝不上抛
    try {
      logger().warn('[publish-event] emit threw (ignored)', {
        platform: String(platform || ''),
        source: String(source || ''),
        error: String((e && e.message) || e)
      });
    } catch (_e) { /* ignore */ }
    return { ok: false, reason: 'exception' };
  }
}

/** 供测试重置内部状态。 */
function _resetState() {
  correlationMap.clear();
}

/** 记录「未产生事件」的原因（仅日志，便于排查）。 */
function logSkip(source, platform, reason) {
  try {
    logger().info('[publish-event] skipped', {
      platform: String(platform || ''),
      source: String(source || ''),
      reason: String(reason || '')
    });
  } catch (_e) { /* ignore */ }
}

function logger() {
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

module.exports = {
  setSession,
  currentUserId,
  emitPublishSuccess,
  deriveEventId,
  _resetState
};
