'use strict';
// Rokit · 联网发布统一权限闸门（Electron Main 进程）
//
// 任务 ROKIT-STAGE4-PUBLISH-PERMISSION-001 §六 / §七 / §九。
//
// ═══ 为什么需要它 ═══
// 基线 §七：所有联网发布必须经过主进程权限验证；权限由服务端决定。
// 实际代码里有 **9 个独立的发布执行根**（pubExec 之外的还有 YouTube API 上传、
// GitHub L1 API 上传、公众号草稿/发表/群发、X 媒体上传…），
// 计划任务调度器更是**直接调用这些函数**（不经 IPC），
// 因此**只在一个入口加检查是不够的** —— 必须有一个所有发布路径都能调用的闸门。
//
// ═══ 验证流程（基线 §7.1）═══
//   1. 检查当前登录状态（Main 内的账号会话）
//   2. Access Token 过期 ⇒ 用现有 Refresh Token 机制刷新（single-flight）
//   3. 向本机平台 API 请求**该平台**的权限（POST /api/v1/account/check-permission）
//   4. 服务端判定：账号状态 + 权限
//   5. 通过才继续发布；不通过 ⇒ 拒绝并给出明确原因
//
// ═══ 硬性保证 ═══
//   · Renderer 无权决定发布权限 —— 闸门只在 Main 内，Renderer 只能触发动作。
//   · **服务端无法验证 ⇒ 拒绝发布**（绝不放行）。平台不可达不是「默认允许」。
//   · 本地创作 / 作品 / 素材管理完全不受影响 —— 闸门只在发布路径上调用。
//
// ═══ 缓存策略（任务 §七）═══
//   · 缓存由 **Main** 持有，Renderer 无法读写。
//   · 有效期可配置（默认 60s），到期**必须**重新向服务端验证。
//   · 账号退出 / 会话失效 ⇒ **立即**清空缓存。
//   · 一次验证失败 ⇒ **不沿用**旧缓存（清空并拒绝）。
//   · 缓存条目带**用户 ID + 权限代码**双重校验：换账号后旧缓存不可能命中。
//   · 管理员在后台禁用账号 / 撤销权限 ⇒ 最迟一个缓存周期内生效（缓存过期后必重验）。

const permissionMap = require('./publish-permission-map');

/** 默认缓存有效期（毫秒）。 */
const DEFAULT_CACHE_TTL_MS = 60 * 1000;

/** 闸门拒绝原因码（供 Renderer 按 code 分支，不解析文案）。 */
const DenyReason = {
  NOT_LOGGED_IN: 'NOT_LOGGED_IN',           // 未登录
  NO_PERMISSION: 'NO_PERMISSION',         // 缺少该平台权限
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',   // 账号被禁用
  SESSION_INVALID: 'SESSION_INVALID',     // 会话过期 / 被吊销 / 刷新令牌失效
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE', // 账号服务不可达（无法验证 ⇒ 拒绝）
  UNKNOWN_PLATFORM: 'UNKNOWN_PLATFORM',   // 未知平台（不放行）
  VALIDATION_ERROR: 'VALIDATION_ERROR'    // 账号服务返回异常
};

/** 缓存条目：userId + permission + 过期时间戳。 */
let cache = null;

/** 缓存 TTL（毫秒），可配置。 */
let cacheTtlMs = DEFAULT_CACHE_TTL_MS;

/** 依赖注入（测试用；生产环境不要调用）。 */
let sessionRef = null;
let apiRef = null;

/** 注入账号会话模块（阶段 3 的 account-session）。 */
function setSession(mod) {
  sessionRef = mod;
}

/** 注入账号 API 模块（阶段 3 的 account-api）。 */
function setApi(mod) {
  apiRef = mod;
}

/** 设置缓存有效期（毫秒）。 */
function setCacheTtl(ms) {
  const v = Number(ms);
  cacheTtlMs = Number.isFinite(v) && v > 0 ? v : DEFAULT_CACHE_TTL_MS;
  return cacheTtlMs;
}

function getCacheTtl() {
  return cacheTtlMs;
}

function logger() {
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

// ---------- 缓存操作 ----------

/** 立即清空缓存（账号退出 / 会话失效 / 验证失败时调用）。 */
function clearCache() {
  if (cache) {
    logger().info('[publish-permission] cache cleared', { reason: 'invalidated' });
  }
  cache = null;
}

/** 读取有效缓存；无 / 过期 / 不匹配 ⇒ 返回 null（**不**返回过期项）。 */
function readCache(userId, permission) {
  if (!cache) return null;
  if (Date.now() >= cache.expiresAt) return null;
  if (cache.userId !== userId) return null;
  if (cache.permission !== permission) return null;
  return cache;
}

/** 写入缓存条目。 */
function writeCache(userId, permission) {
  cache = {
    userId: userId,
    permission: permission,
    expiresAt: Date.now() + cacheTtlMs
  };
}

// ---------- 结果构造 ----------

function allow(platformId, permission, source) {
  return {
    allowed: true,
    reason: '',
    code: 'OK',
    platformId: platformId,
    permission: permission,
    platformLabel: permissionMap.labelForPlatform(platformId),
    source: source || 'cache'
  };
}

function deny(platformId, permission, reason, message, extra) {
  const out = {
    allowed: false,
    reason: reason,
    code: reason,
    message: message,
    platformId: platformId,
    permission: permission || '',
    platformLabel: permissionMap.labelForPlatform(platformId),
    source: 'server'
  };
  if (extra && typeof extra === 'object') {
    for (const k of Object.keys(extra)) out[k] = extra[k];
  }
  return out;
}

// ---------- 主验证 ----------

/**
 * 验证当前账号是否有权对指定平台执行联网发布。
 *
 * @param {string} platformId
 * @param {object} [opts]
 * @param {boolean} [opts.skipCache] 强制重新向服务端验证（定时发布用）
 * @returns {Promise<object>} { allowed, reason, code, message, ... }
 */
async function verifyPublishPermission(platformId, opts) {
  const options = opts || {};
  const pid = String(platformId || '').trim().toLowerCase();

  // 1) 未知平台 ⇒ 拒绝（绝不放行）
  const permission = permissionMap.permissionForPlatform(pid);
  if (!permission) {
    return deny(pid, '', DenyReason.UNKNOWN_PLATFORM,
      '未知平台，无法确认发布权限，已阻止联网发布。');
  }

  const session = sessionRef;
  if (!session || typeof session.getStatusView !== 'function') {
    return deny(pid, permission, DenyReason.SERVICE_UNAVAILABLE,
      '账号会话模块不可用，无法验证发布权限，已阻止联网发布。');
  }

  // 2) 检查登录状态（Main 内的会话状态）
  const view = session.getStatusView();
  const status = view && view.status;
  if (status !== 'signed-in') {
    clearCache();
    if (status === 'session-invalid') {
      return deny(pid, permission, DenyReason.SESSION_INVALID,
        '登录会话已失效，请重新登录后再发布。');
    }
    return deny(pid, permission, DenyReason.NOT_LOGGED_IN,
      '请先登录 Rokit 账号后再进行联网发布。');
  }

  const userId = view.account && view.account.id;
  if (userId == null) {
    clearCache();
    return deny(pid, permission, DenyReason.NOT_LOGGED_IN,
      '登录状态不完整，请重新登录后再发布。');
  }

  // 3) 缓存命中（可跳过，用于定时发布的强制重验）
  //    ★ 命中缓存前**再确认一次**账号会话仍然有效 ——
  //    这样即便「退出登录 / 会话失效」的通知链路（onAuthStateCleared 钩子）失效，
  //    缓存也不会在账号已退出后继续放行发布。两道保险，互不依赖。
  if (!options.skipCache) {
    const hit = readCache(userId, permission);
    if (hit) {
      const live = session.getStatusView();
      if (live && live.status === 'signed-in' && live.account && live.account.id === userId) {
        return allow(pid, permission, 'cache');
      }
      // 账号状态已变（退出 / 失效 / 换号）⇒ 缓存作废
      clearCache();
      return deny(pid, permission, DenyReason.NOT_LOGGED_IN,
        '登录状态已变化，请重新登录后再发布。');
    }
  }

  // 4) 向服务端验证（真实 HTTP）
  const api = apiRef;
  if (!api || typeof api.requestOnce !== 'function') {
    return deny(pid, permission, DenyReason.SERVICE_UNAVAILABLE,
      '账号服务客户端不可用，无法验证发布权限，已阻止联网发布。');
  }

  const baseUrl = typeof session.currentBaseUrl === 'function'
    ? session.currentBaseUrl()
    : api.DEFAULT_BASE_URL;

  let res;
  try {
    res = await api.requestOnce({
      baseUrl: baseUrl,
      path: '/account/check-permission',
      method: 'POST',
      body: { permissions: [permission] },
      accessToken: (await loadAccessTokenSafely(session))
    });
  } catch (e) {
    // 闸门内部异常 ⇒ **拒绝**（fail-closed）。
    // 绝不能因为「校验过程出错」而放行联网发布。
    clearCache();
    logger().warn('[publish-permission] verification threw; fail-closed', {
      platformId: pid,
      error: String((e && e.message) || e)
    });
    return deny(pid, permission, DenyReason.SERVICE_UNAVAILABLE,
      '发布权限验证异常，已阻止联网发布。本地功能不受影响。');
  }

  // 5) 服务端不可达 / 超时 ⇒ **拒绝**（绝不因「验证不了」而放行）
  if (!res.ok) {
    clearCache();
    const kind = res.kind || '';
    if (kind === 'network' || kind === 'timeout') {
      return deny(pid, permission, DenyReason.SERVICE_UNAVAILABLE,
        '无法连接 Rokit 账号服务，无法验证发布权限，已阻止联网发布。本地功能不受影响。');
    }
    if (kind === 'server') {
      return deny(pid, permission, DenyReason.SERVICE_UNAVAILABLE,
        'Rokit 账号服务异常，无法验证发布权限，已阻止联网发布。本地功能不受影响。');
    }
    if (kind === 'account_disabled') {
      clearCache();
      return deny(pid, permission, DenyReason.ACCOUNT_DISABLED,
        '账号已被禁用，请联系 Rokit 管理员。');
    }
    if (kind === 'session_expired' || kind === 'session_revoked' || kind === 'unauthenticated') {
      clearCache();
      return deny(pid, permission, DenyReason.SESSION_INVALID,
        '登录会话已失效，请重新登录后再发布。');
    }
    return deny(pid, permission, DenyReason.VALIDATION_ERROR,
      '发布权限验证未通过（' + (res.code || 'UNKNOWN') + '），已阻止联网发布。');
  }

  // 6) 判定服务端返回的结果
  const data = res.data || {};
  const results = Array.isArray(data.results) ? data.results : [];
  const entry = results.find((r) => r && r.code === permission);
  const granted = entry ? !!entry.granted : !!data.granted;

  if (!granted) {
    // 验证失败 ⇒ 不沿用旧缓存
    clearCache();
    return deny(pid, permission, DenyReason.NO_PERMISSION,
      '当前账号没有「' + permissionMap.labelForPlatform(pid) + '」的发布权限，已阻止联网发布。');
  }

  // 7) 通过 ⇒ 写缓存
  writeCache(userId, permission);
  logger().info('[publish-permission] verified', {
    platformId: pid,
    permission: permission,
    userId: userId,
    cached: false
  });
  return allow(pid, permission, 'server');
}

/**
 * 取当前 Access Token（仅 Main 内部使用，绝不返回给 Renderer）。
 */
async function loadAccessTokenSafely(session) {
  try {
    const store = require('./account-credential-store');
    const creds = await store.loadCredentials();
    return creds ? creds.accessToken : null;
  } catch (_e) {
    return null;
  }
}

/**
 * 带认证的权限检查：Access Token 过期时先刷新再重试一次。
 *
 * 与 account-session.authenticatedRequest 同一套刷新机制（single-flight）。
 */
async function verifyWithRefresh(platformId, opts) {
  const options = opts || {};
  const first = await verifyPublishPermission(platformId, options);
  if (first.allowed) return first;
  if (first.reason !== DenyReason.SESSION_INVALID) return first;

  // 尝试刷新（single-flight）后再验一次
  const session = sessionRef;
  if (!session || typeof session.refresh !== 'function') return first;
  const refreshed = await session.refresh().catch(() => null);
  if (!refreshed || !refreshed.ok) return first;

  return verifyPublishPermission(platformId, options);
}

module.exports = {
  DenyReason,
  DEFAULT_CACHE_TTL_MS,
  setSession,
  setApi,
  setCacheTtl,
  getCacheTtl,
  clearCache,
  verifyPublishPermission,
  verifyWithRefresh,
  /**
   * 闸门封装（fail-closed）。
   *
   * 放在本模块而不是 main.js，是为了让「被源码提取出来单独执行」的发布函数
   * （既有测试用 new Function 抠单个函数跑）也能拿到闸门 ——
   * 只需要 require 本模块即可，不需要 main.js 作用域里的任何变量。
   */
  gate: async function gateForPublish(platformId, source) {
    try {
      return await module.exports.verifyWithRefresh(platformId, {});
    } catch (e) {
      // 闸门自身异常 ⇒ **拒绝**（fail-closed）。绝不能因为闸门出错就放行发布。
      logger().error('[publish-permission] gate threw; fail-closed', {
        platformId: platformId,
        source: source,
        error: String((e && e.message) || e)
      });
      return {
        allowed: false,
        reason: DenyReason.SERVICE_UNAVAILABLE,
        code: DenyReason.SERVICE_UNAVAILABLE,
        permission: '',
        message: '发布权限验证异常，已阻止联网发布。',
        platformId: platformId
      };
    }
  },
  /**
   * 把闸门拒绝结果转换成各发布入口**一致**的返回结构。
   *
   * 不同发布路径原本的返回结构不同（pubExec 用 status/error/note，
   * 微信 API 路径用 ok/error）⇒ 统一成「都带 status:'denied' + error + note」，
   * 这样 Renderer 只需按 `status === 'denied'` 判断，不必逐路径适配。
   */
  deniedResult: function deniedResult(platformId, gateResult) {
    const note = (gateResult && gateResult.message) || '发布权限验证未通过，已阻止联网发布。';
    return {
      status: 'denied',
      ok: false,
      error: (gateResult && gateResult.reason) || 'PUBLISH_PERMISSION_DENIED',
      permission: (gateResult && gateResult.permission) || '',
      note: note,
      // detail 字段：GitHub 系发布入口在失败分支展示 error + detail，
      //   这里把人类可读原因放进去，保证各入口都能把原因展示给用户。
      detail: note,
      platformId: platformId,
      platformLabel: (gateResult && gateResult.platformLabel) || platformId
    };
  },
  // 供测试观察缓存状态
  _peekCache: () => cache
};
