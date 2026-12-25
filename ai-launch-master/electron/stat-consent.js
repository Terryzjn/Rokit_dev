'use strict';
// Rokit · 统计授权与客户端版本（Electron Main 进程内）
//
// ═══ 任务 ═══
// 任务 ROKIT-STAGE7-OPERATIONS-STATISTICS-MANAGEMENT-001 §三.3 / §六。
//
// ═══ 授权模型（D-08 / D-09）═══
//   · **默认关闭**：未授权 ⇒ 标签名称**根本不上报**。
//   · 用户可在设置页明确开启 / 关闭，并随时查看当前授权状态。
//   · ★ 服务端**也会**校验（未授权 ⇒ 403）—— 本地判断只是**第二道保险**。
//
// ═══ 隐私边界 ═══
//   标签事件只有：事件 ID / 标签名称 / 平台 / 时间。
//   **绝不**上传作品标题 / 正文 / 视频 / 图片 / 素材 / 文件路径 /
//   第三方账号 / Cookie / Token / AppID / AppSecret。
//
// ═══ 架构约束 ═══
//   · Main 进程负责全部 HTTP；复用阶段 3 的 account-session（含 Token 刷新）。
//   · Renderer 不持有账号 Token，也**不能**直接操作本地授权状态。

const accountSession = require('./account-session');

/** 授权状态（Main 内存态；与本地持久化同步）。 */
let consentState = {
  analyticsEnabled: false,
  tagStatsEnabled: false,
  consentedAt: null,
  updatedAt: null
};

/** 本地持久化的授权状态键（settings_kv）。 */
const CONSENT_KV_KEY = 'rokit_stat_consent';

/** 依赖注入（测试用）。 */
let storeRef = null;
let loggerRef = null;
let sessionRef = null;

function setStore(mod) { storeRef = mod; }
function setLogger(mod) { loggerRef = mod; }

/** 注入账号会话模块（默认用真实的 account-session）。 */
function setSession(mod) { sessionRef = mod; }

/** 取当前使用的账号会话模块。 */
function session() {
  return sessionRef || accountSession;
}

function logger() {
  if (loggerRef && typeof loggerRef.info === 'function') return loggerRef;
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

// ---------------------------------------------------------------------------
// 本地持久化
// ---------------------------------------------------------------------------

/** 读取本地保存的授权状态（**默认未授权**）。 */
function loadLocalConsent() {
  try {
    if (!storeRef || typeof storeRef.getSettingKv !== 'function') return null;
    const raw = storeRef.getSettingKv(CONSENT_KV_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      analyticsEnabled: !!parsed.analyticsEnabled,
      tagStatsEnabled: !!parsed.tagStatsEnabled,
      consentedAt: parsed.consentedAt || null,
      updatedAt: parsed.updatedAt || null
    };
  } catch (e) {
    return null;
  }
}

/** 保存本地授权状态。 */
function saveLocalConsent(state) {
  try {
    if (!storeRef || typeof storeRef.upsertSettingKv !== 'function') return;
    storeRef.upsertSettingKv(CONSENT_KV_KEY, JSON.stringify({
      analyticsEnabled: !!state.analyticsEnabled,
      tagStatsEnabled: !!state.tagStatsEnabled,
      consentedAt: state.consentedAt || null,
      updatedAt: state.updatedAt || null
    }));
  } catch (e) {
    try { logger().warn('[stat-consent] 保存本地授权失败', { error: String((e && e.message) || e) }); } catch (_e) {}
  }
}

// ---------------------------------------------------------------------------
// 授权状态
// ---------------------------------------------------------------------------

/** 启动时从本地恢复授权状态。 */
function restoreConsent() {
  const local = loadLocalConsent();
  if (local) consentState = local;
  return consentState;
}

/** 当前授权状态（副本）。 */
function getConsent() {
  return Object.assign({}, consentState);
}

/** 标签统计是否已授权（**未授权 ⇒ 绝不采集标签名称**）。 */
function isTagStatsEnabled() {
  return !!consentState.tagStatsEnabled;
}

/** 使用统计是否已授权。 */
function isAnalyticsEnabled() {
  return !!consentState.analyticsEnabled;
}

/**
 * 更新授权状态。
 *
 * ★ 优先以**服务端**返回为准（服务端是权威）；
 *   服务端不可达时只更新本地（下次同步会再对齐）。
 *
 * @param {object} input { analyticsEnabled, tagStatsEnabled }
 * @returns {Promise<{ok:boolean, state:object, synced:boolean}>}
 */
async function updateConsent(input) {
  const i = input || {};
  const next = {
    analyticsEnabled: i.analyticsEnabled === undefined
      ? !!consentState.analyticsEnabled
      : !!i.analyticsEnabled,
    tagStatsEnabled: i.tagStatsEnabled === undefined
      ? !!consentState.tagStatsEnabled
      : !!i.tagStatsEnabled,
    consentedAt: null,
    updatedAt: new Date().toISOString()
  };
  // ★ 标签统计开关必须蕴含于总开关
  if (!next.analyticsEnabled) next.tagStatsEnabled = false;
  if (next.analyticsEnabled || next.tagStatsEnabled) next.consentedAt = new Date().toISOString();

  let synced = false;
  try {
    const res = await session().authenticatedRequest('/account/consents', {
      method: 'PUT',
      body: {
        analyticsEnabled: next.analyticsEnabled,
        tagStatsEnabled: next.tagStatsEnabled
      },
      timeoutMs: 15000
    });
    if (res && res.ok && res.data) {
      // ★ 服务端是权威：直接采用服务端返回的状态
      consentState = {
        analyticsEnabled: !!res.data.analyticsEnabled,
        tagStatsEnabled: !!res.data.tagStatsEnabled,
        consentedAt: res.data.consentedAt || null,
        updatedAt: res.data.updatedAt || new Date().toISOString()
      };
      synced = true;
    } else {
      consentState = next;
    }
  } catch (e) {
    // ★ 服务端不可达 ⇒ 只更新本地（下次同步再对齐），**不**报错给用户。
    consentState = next;
    try {
      logger().warn('[stat-consent] 服务端同步失败，仅更新本地状态', {
        error: String((e && e.message) || e)
      });
    } catch (_e) {}
  }

  saveLocalConsent(consentState);
  return { ok: true, state: getConsent(), synced: synced };
}

/**
 * 与服务端对齐授权状态（登录后调用）。
 */
async function syncConsent() {
  try {
    const res = await session().authenticatedRequest('/account/consents', {
      method: 'GET',
      timeoutMs: 15000
    });
    if (res && res.ok && res.data) {
      consentState = {
        analyticsEnabled: !!res.data.analyticsEnabled,
        tagStatsEnabled: !!res.data.tagStatsEnabled,
        consentedAt: res.data.consentedAt || null,
        updatedAt: res.data.updatedAt || new Date().toISOString()
      };
      saveLocalConsent(consentState);
    }
  } catch (e) {
    try { logger().warn('[stat-consent] 同步授权状态失败', { error: String((e && e.message) || e) }); } catch (_e) {}
  }
  return getConsent();
}

// ---------------------------------------------------------------------------
// 客户端版本
// ---------------------------------------------------------------------------

/**
 * 查询最新可用版本（给桌面端查更新用）。
 *
 * ★ 只查询**版本信息** —— 不下载、不执行任何远程文件。
 *
 * @param {string} [channel] 发布渠道（默认 stable）
 */
async function fetchLatestVersion(channel) {
  try {
    const res = await session().authenticatedRequest(
      '/client-versions/latest?channel=' + encodeURIComponent(String(channel || 'stable')),
      { method: 'GET', timeoutMs: 15000 }
    );
    if (!res || !res.ok) return { ok: false, latest: null, message: (res && res.message) || '查询失败' };
    return { ok: true, latest: (res.data && res.data.latest) || null };
  } catch (e) {
    return { ok: false, latest: null, message: String((e && e.message) || e) };
  }
}

/** 供测试重置内部状态。 */
function _resetState() {
  consentState = {
    analyticsEnabled: false,
    tagStatsEnabled: false,
    consentedAt: null,
    updatedAt: null
  };
}

module.exports = {
  CONSENT_KV_KEY,
  setStore,
  setLogger,
  setSession,
  _resetState,
  restoreConsent,
  getConsent,
  isTagStatsEnabled,
  isAnalyticsEnabled,
  updateConsent,
  syncConsent,
  fetchLatestVersion
};
