'use strict';
// Rokit · Rokit 账号会话管理（Electron Main 进程内）
//
// ═══ 职责边界（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.2 / §5）═══
//
//   本模块是账号认证的**唯一状态持有者**（Main 进程内）：
//   1. 登录 / 注册 / 退出 / 刷新 —— 全部由 Main 发起 HTTP，Renderer 只发意图。
//   2. **Token 刷新采用 single-flight**：并发请求只触发**一次**刷新，
//      其余请求等待同一个 Promise（任务 §5 末段「避免多个并发请求重复刷新
//      同一 Refresh Token」）。这不只是性能问题 —— 平台的 Refresh Token 是
//      **轮换**的，重复刷新会被判定为**重放**并吊销整条会话链。
//   3. 会话失效（过期 / 被吊销 / 账号被禁用）⇒ 清除本地凭据 + 置为未登录，
//      并通知 Renderer（任务 §5「服务端会话失效时，桌面端应清除无效认证状态
//      并提示用户重新登录」）。
//   4. 应用重启后恢复有效登录状态（任务 §3.3）：启动时读本机密文凭据并
//      向服务端确认会话仍然有效。
//
// ═══ 与平台侧的对应关系（阶段 2 实际实现，非猜测）═══
//   POST /api/v1/auth/verification-code → { expiresIn, verificationCode? }
//   POST /api/v1/auth/register          → { accessToken, refreshToken, sessionId, deviceId, account, ... }
//   POST /api/v1/auth/login             → 同上
//   POST /api/v1/auth/refresh            → { accessToken, refreshToken, sessionId, deviceId, ... }
//   POST /api/v1/auth/logout             → { loggedOut }
//   GET  /api/v1/account/session        → { account, session }
//   GET  /api/v1/account/permissions    → { permissions: string[] }
//
// ═══ 不做的事（阶段 3 边界）═══
//   · **不**做联网发布权限验证（那是阶段 4 / 5）。
//   · **不**做发布统计上报、消息中心、反馈工单。
//   · **不**把第三方平台凭据发给账号平台。

const api = require('./account-api');
const credentialStore = require('./account-credential-store');

// 当前会话状态（Main 进程内持有，Renderer 拿不到 Token）
let state = {
  /** 'signed-out' | 'signed-in' | 'session-invalid' */
  status: 'signed-out',
  /** 账号基本信息（不含任何凭据） */
  account: null,
  /** 当前设备会话 ID（不含 Token） */
  sessionId: '',
  /** 服务端确认的权限代码 */
  permissions: [],
  /** 最近一次错误（供 UI 展示） */
  lastError: null,
  /** 服务端不可达等暂时性问题标记 */
  serviceUnavailable: false
};

// 单飞刷新：并发调用共享同一个 in-flight Promise
let refreshInFlight = null;

// 状态变化通知回调（由 main.js 注册，转发给 Renderer）
//
// ★ v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：改为**多监听器**。
//   原实现只有一个 `statusListener` 槽位 ⇒ 后注册者会**覆盖**先注册者。
//   阶段 5 需要在「登录成功 / 退出登录」时启停统计上传（第二个监听器），
//   若沿用单槽位实现，就会把阶段 3 的「转发状态给 Renderer」监听器冲掉
//   ⇒ 账号面板不再刷新状态（真实回归）。
//   ⇒ 这里改成监听器**数组**：多次注册都生效，且**保持注册顺序**。
let statusListeners = [];

/**
 * v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：本地认证状态被清除时的回调。
 *
 * 由 main.js 注册，用来**立即**清空发布权限缓存。
 * 做成回调而不是直接 require，是为了让 account-session 不依赖发布模块
 * （保持阶段 3 模块的独立性与可测试性）。
 */
let onAuthStateCleared = null;

/** 注册「认证状态被清除」回调（main.js 调用）。 */
function setAuthStateClearedHandler(fn) {
  onAuthStateCleared = typeof fn === 'function' ? fn : null;
}

function logger() {
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

/**
 * 注册状态变化监听（main.js 注入）。
 *
 * ★ 可**多次注册**（每个监听器都会被调用）。
 *   向后兼容：既有调用点（main.js 转发状态给 Renderer）行为不变。
 */
function onStatusChange(fn) {
  if (typeof fn !== 'function') return;
  if (statusListeners.indexOf(fn) < 0) statusListeners.push(fn);
}

/** 把当前状态推给所有监听器（**只含非凭据字段**）。 */
function notifyStatus() {
  if (!statusListeners.length) return;
  const view = getStatusView();
  for (const listener of statusListeners.slice()) {
    try {
      listener(view);
    } catch (_e) { /* 监听器异常不影响主流程 */ }
  }
}

/**
 * 供 Renderer / IPC 返回的**状态视图**。
 * 这里**刻意**不含 accessToken / refreshToken —— 认证凭据绝不跨 IPC 边界。
 */
function getStatusView() {
  return {
    status: state.status,
    account: state.account ? {
      id: state.account.id,
      email: state.account.email,
      status: state.account.status,
      emailVerified: !!state.account.emailVerified,
      createdAt: state.account.createdAt || null,
      lastLoginAt: state.account.lastLoginAt || null
    } : null,
    sessionId: state.sessionId || '',
    permissions: state.permissions.slice(),
    serviceUnavailable: !!state.serviceUnavailable,
    error: state.lastError ? { code: state.lastError.code, kind: state.lastError.kind, message: state.lastError.message } : null,
    // 能力探测（不含凭据）
    encryptionAvailable: credentialStore.isEncryptionAvailable(),
    encryptionBackend: credentialStore.encryptionBackendName(),
    apiBaseUrl: currentBaseUrl()
  };
}

/** 当前生效的 API 基础地址。 */
function currentBaseUrl() {
  try {
    const store = credentialStore.getStoreRef ? credentialStore.getStoreRef() : null;
    return api.resolveBaseUrl(store ? (k) => store.getSettingKv(k) : null);
  } catch (_e) {
    return api.DEFAULT_BASE_URL;
  }
}

// ---------- 内部工具 ----------

/** 把平台响应归一成 UI 可直接使用的结构。 */
function toResult(res) {
  return {
    ok: !!res.ok,
    code: res.code || '',
    kind: res.kind || '',
    message: res.message || '',
    status: res.status || 0,
    retryable: res.kind === api.ErrorKind.NETWORK || res.kind === api.ErrorKind.TIMEOUT
      || res.kind === api.ErrorKind.SERVER || res.kind === api.ErrorKind.RATE_LIMITED
  };
}

/** 统一的失败结果（网络 / 超时）。 */
function networkFailure(res) {
  return toResult(res);
}

/** 记录错误并同步状态。 */
function setError(res) {
  state.lastError = { code: res.code || '', kind: res.kind || '', message: res.message || '' };
  state.serviceUnavailable = res.kind === api.ErrorKind.NETWORK || res.kind === api.ErrorKind.TIMEOUT
    || res.kind === api.ErrorKind.SERVER;
  notifyStatus();
}

/** 清除错误。 */
function clearError() {
  state.lastError = null;
  state.serviceUnavailable = false;
}

/**
 * 本地凭据被清除（退出 / 会话失效）。
 * @param {string} reason 'logout' | 'session-invalid' | 'account-disabled'
 */
async function clearLocalSession(reason) {
  try {
    await credentialStore.clearCredentials();
  } catch (e) {
    logger().warn('[account-session] clear credentials failed', { error: String((e && e.message) || e) });
  }
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：本地认证状态被清除时
  //   **立即**清空发布权限缓存 —— 退出登录 / 会话失效 / 账号被禁用后，
  //   绝不允许旧的权限缓存继续放行联网发布。
  try {
    if (typeof onAuthStateCleared === 'function') onAuthStateCleared(reason);
  } catch (e) {
    logger().warn('[account-session] auth-cleared hook failed', { error: String((e && e.message) || e) });
  }
  state.status = reason === 'account-disabled' ? 'session-invalid' : (reason === 'logout' ? 'signed-out' : 'session-invalid');
  state.account = null;
  state.sessionId = '';
  state.permissions = [];
  state.lastError = reason === 'session-invalid'
    ? { code: 'SESSION_INVALID', kind: api.ErrorKind.SESSION_REVOKED, message: '登录会话已失效，请重新登录。' }
    : null;
  state.serviceUnavailable = false;
  notifyStatus();
}

// ---------- 对外的业务操作 ----------

/**
 * 申请邮箱验证码。
 *
 * @param {{email:string}} payload
 * @returns {Promise<object>} { ok, code, kind, message, expiresIn?, verificationCode? }
 *          `verificationCode` 仅在本机模拟邮件通道下由服务端返回 ——
 *          桌面端**如实透传**，但**不**把它写进任何本地存储或日志。
 */
async function requestVerificationCode(payload) {
  const input = payload || {};
  const res = await api.requestOnce({
    baseUrl: currentBaseUrl(),
    path: '/auth/verification-code',
    method: 'POST',
    body: { email: String(input.email || ''), purpose: 'register' }
  });
  if (!res.ok) {
    setError(res);
    return networkFailure(res);
  }
  clearError();
  const out = toResult(res);
  out.expiresIn = res.data && typeof res.data.expiresIn === 'number' ? res.data.expiresIn : null;
  // 本机模拟通道：服务端会把验证码一并返回。真实邮件服务接入后该字段自然消失。
  out.verificationCode = (res.data && typeof res.data.verificationCode === 'string')
    ? res.data.verificationCode : undefined;
  return out;
}

/**
 * 注册。
 * @param {{email:string,password:string,verificationCode:string}} payload
 */
async function register(payload) {
  const input = payload || {};
  const deviceId = credentialStore.getOrCreateDeviceId();
  const res = await api.requestOnce({
    baseUrl: currentBaseUrl(),
    path: '/auth/register',
    method: 'POST',
    body: {
      email: String(input.email || ''),
      password: String(input.password || ''),
      verificationCode: String(input.verificationCode || ''),
      deviceId: deviceId,
      deviceLabel: 'Rokit Desktop'
    }
  });
  if (!res.ok) {
    setError(res);
    return networkFailure(res);
  }
  return await adoptSession(res.data);
}

/**
 * 登录。
 * @param {{email:string,password:string}} payload
 */
async function login(payload) {
  const input = payload || {};
  const deviceId = credentialStore.getOrCreateDeviceId();
  const res = await api.requestOnce({
    baseUrl: currentBaseUrl(),
    path: '/auth/login',
    method: 'POST',
    body: {
      email: String(input.email || ''),
      password: String(input.password || ''),
      deviceId: deviceId,
      deviceLabel: 'Rokit Desktop'
    }
  });
  if (!res.ok) {
    setError(res);
    return networkFailure(res);
  }
  return await adoptSession(res.data);
}

/**
 * 采用服务端返回的会话：落盘（safeStorage 密文）+ 更新内存状态。
 */
async function adoptSession(data) {
  if (!data || !data.accessToken || !data.refreshToken) {
    const res = { ok: false, code: 'INVALID_RESPONSE', kind: api.ErrorKind.SERVER, message: '账号服务返回了无效的会话数据。', status: 0 };
    setError(res);
    return networkFailure(res);
  }

  // safeStorage 不可用 ⇒ 明确失败，**绝不**把 Token 以明文留在内存外。
  try {
    await credentialStore.saveCredentials({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      sessionId: String(data.sessionId || ''),
      deviceId: String(data.deviceId || '')
    });
  } catch (e) {
    const res = {
      ok: false,
      code: (e && e.code) || 'ACCOUNT_STORAGE_FAILED',
      kind: api.ErrorKind.SERVER,
      message: (e && e.code === 'SAFE_STORAGE_UNAVAILABLE')
        ? credentialStore.unavailableReason()
        : '账号令牌保存失败：' + String((e && e.message) || e),
      status: 0
    };
    setError(res);
    return networkFailure(res);
  }

  state.status = 'signed-in';
  state.sessionId = String(data.sessionId || '');
  state.account = data.account ? {
    id: data.account.id,
    email: data.account.email,
    status: data.account.status,
    emailVerified: !!data.account.emailVerified,
    createdAt: data.account.createdAt || null,
    lastLoginAt: data.account.lastLoginAt || null
  } : null;
  state.permissions = [];
  clearError();
  notifyStatus();

  // 登录成功后拉一次权限（失败不影响登录本身）
  await loadPermissions();

  return Object.assign(toResult({ ok: true, code: 'OK', kind: '', message: '', status: 200 }), {
    account: state.account ? Object.assign({}, state.account) : null
  });
}

/** 读取当前账号的功能权限（服务端真实判定）。 */
async function loadPermissions() {
  const creds = await credentialStore.loadCredentials().catch(() => null);
  if (!creds || !creds.accessToken) return [];
  const res = await api.requestOnce({
    baseUrl: currentBaseUrl(),
    path: '/account/permissions',
    method: 'GET',
    accessToken: creds.accessToken
  });
  if (!res.ok) {
    if (api.requiresReauth(res.kind)) {
      await clearLocalSession('session-invalid');
    }
    return state.permissions;
  }
  state.permissions = Array.isArray(res.data && res.data.permissions) ? res.data.permissions.slice() : [];
  notifyStatus();
  return state.permissions;
}

/**
 * 刷新令牌（**single-flight**）。
 *
 * 并发调用共享同一个 in-flight Promise —— 平台的 Refresh Token 是轮换的，
 * 重复刷新会被判定为重放并吊销整条会话链。
 */
async function refresh() {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const creds = await credentialStore.loadCredentials().catch(() => null);
    if (!creds || !creds.refreshToken) {
      await clearLocalSession('session-invalid');
      const res = { ok: false, code: 'NO_REFRESH_TOKEN', kind: api.ErrorKind.UNAUTHENTICATED, message: '登录状态已失效，请重新登录。', status: 401 };
      setError(res);
      return networkFailure(res);
    }

    const res = await api.requestOnce({
      baseUrl: currentBaseUrl(),
      path: '/auth/refresh',
      method: 'POST',
      body: { refreshToken: creds.refreshToken }
    });

    if (!res.ok) {
      // 刷新失败 ⇒ 会话已不可用 ⇒ 清除本地认证状态
      const reason = res.kind === api.ErrorKind.ACCOUNT_DISABLED ? 'account-disabled' : 'session-invalid';
      await clearLocalSession(reason);
      setError(res);
      return networkFailure(res);
    }

    // 轮换成功：新 Access / Refresh Token 覆盖旧值
    try {
      await credentialStore.saveCredentials({
        accessToken: res.data.accessToken,
        refreshToken: res.data.refreshToken,
        sessionId: String(res.data.sessionId || creds.sessionId || ''),
        deviceId: String(res.data.deviceId || creds.deviceId || '')
      });
    } catch (e) {
      const fail = {
        ok: false,
        code: (e && e.code) || 'ACCOUNT_STORAGE_FAILED',
        kind: api.ErrorKind.SERVER,
        message: (e && e.code === 'SAFE_STORAGE_UNAVAILABLE')
          ? credentialStore.unavailableReason()
          : '账号令牌保存失败：' + String((e && e.message) || e),
        status: 0
      };
      setError(fail);
      return networkFailure(fail);
    }

    state.status = 'signed-in';
    state.sessionId = String(res.data.sessionId || state.sessionId || '');
    clearError();
    notifyStatus();
    return Object.assign(toResult({ ok: true, code: 'OK', kind: '', message: '', status: 200 }), {
      refreshed: true
    });
  })();

  try {
    return await refreshInFlight;
  } finally {
    refreshInFlight = null;
  }
}

/**
 * 带认证的请求：自动附加 Access Token，过期时先刷新再重试一次。
 *
 * @param {string} path
 * @param {object} [opts] { method, body, timeoutMs }
 */
async function authenticatedRequest(path, opts) {
  const o = opts || {};
  const creds = await credentialStore.loadCredentials().catch(() => null);
  if (!creds || !creds.accessToken) {
    const res = { ok: false, code: 'UNAUTHENTICATED', kind: api.ErrorKind.UNAUTHENTICATED, message: '需要登录后才能访问该资源。', status: 401 };
    setError(res);
    return networkFailure(res);
  }

  let res = await api.requestOnce({
    baseUrl: currentBaseUrl(),
    path: path,
    method: o.method || 'GET',
    body: o.body,
    accessToken: creds.accessToken,
    timeoutMs: o.timeoutMs
  });

  // Access Token 过期 ⇒ 刷新后重试**一次**
  if (!res.ok && res.kind === api.ErrorKind.SESSION_EXPIRED) {
    const refreshed = await refresh();
    if (refreshed && refreshed.ok) {
      const fresh = await credentialStore.loadCredentials().catch(() => null);
      if (fresh && fresh.accessToken) {
        res = await api.requestOnce({
          baseUrl: currentBaseUrl(),
          path: path,
          method: o.method || 'GET',
          body: o.body,
          accessToken: fresh.accessToken,
          timeoutMs: o.timeoutMs
        });
      }
    }
  }

  if (!res.ok) {
    if (api.requiresReauth(res.kind)) {
      await clearLocalSession(res.kind === api.ErrorKind.ACCOUNT_DISABLED ? 'account-disabled' : 'session-invalid');
    }
    setError(res);
    return networkFailure(res);
  }
  clearError();
  return Object.assign(toResult(res), { data: res.data });
}

/**
 * 退出登录。
 *
 * 先通知服务端吊销会话，再清除本地凭据。
 * 服务端不可达时**仍然**清除本地凭据（用户已明确要求退出）。
 */
async function logout() {
  const creds = await credentialStore.loadCredentials().catch(() => null);
  if (creds && creds.accessToken) {
    try {
      await api.requestOnce({
        baseUrl: currentBaseUrl(),
        path: '/auth/logout',
        method: 'POST',
        body: creds.refreshToken ? { refreshToken: creds.refreshToken } : {},
        accessToken: creds.accessToken
      });
    } catch (e) {
      logger().warn('[account-session] logout request failed; clearing local state anyway', {
        error: String((e && e.message) || e)
      });
    }
  }
  await clearLocalSession('logout');
  return { ok: true, code: 'OK', kind: '', message: '', status: 200, loggedOut: true };
}

/**
 * 应用启动时恢复登录状态。
 *
 * 读本机密文凭据 → 用 Access Token 调 `/account/session` 确认会话仍有效。
 * · 有效   ⇒ 置为已登录
 * · 过期   ⇒ 尝试用 Refresh Token 刷新一次
 * · 吊销   ⇒ 清除本地凭据（服务端判定旧设备会话失效）
 * · 平台不可达 ⇒ **保持本地凭据**（不清除！）—— 网络问题不应让用户被登出；
 *   状态标记为「服务不可用」，本地功能不受影响（任务 §3.5）。
 */
async function restoreSession() {
  const creds = await credentialStore.loadCredentials().catch(() => null);
  if (!creds || !creds.accessToken) {
    state.status = 'signed-out';
    state.account = null;
    state.sessionId = '';
    state.permissions = [];
    notifyStatus();
    return { ok: true, restored: false, signedIn: false };
  }

  const res = await api.requestOnce({
    baseUrl: currentBaseUrl(),
    path: '/account/session',
    method: 'GET',
    accessToken: creds.accessToken
  });

  if (res.ok) {
    const account = res.data && res.data.account ? res.data.account : null;
    state.status = 'signed-in';
    state.account = account ? {
      id: account.id,
      email: account.email,
      status: account.status,
      emailVerified: !!account.emailVerified,
      createdAt: account.createdAt || null,
      lastLoginAt: account.lastLoginAt || null
    } : null;
    const sess = res.data && res.data.session ? res.data.session : null;
    state.sessionId = sess ? String(sess.id || '') : (creds.sessionId || '');
    clearError();
    notifyStatus();
    await loadPermissions();
    return { ok: true, restored: true, signedIn: true };
  }

  // Access Token 过期 ⇒ 用 Refresh Token 刷新一次
  if (res.kind === api.ErrorKind.SESSION_EXPIRED) {
    const refreshed = await refresh();
    if (refreshed && refreshed.ok) {
      const ok = await loadPermissions();
      return { ok: true, restored: true, signedIn: true, refreshed: true, permissions: ok.length };
    }
  }

  // 平台不可达 ⇒ **保留**本地凭据，不登出用户
  if (res.kind === api.ErrorKind.NETWORK || res.kind === api.ErrorKind.TIMEOUT || res.kind === api.ErrorKind.SERVER) {
    state.status = 'signed-in';
    state.serviceUnavailable = true;
    state.lastError = { code: res.code || '', kind: res.kind || '', message: res.message || '' };
    notifyStatus();
    return { ok: false, restored: false, signedIn: true, serviceUnavailable: true, message: res.message };
  }

  // 会话确已被服务端吊销 / 账号被禁用 ⇒ 清除本地状态
  await clearLocalSession(res.kind === api.ErrorKind.ACCOUNT_DISABLED ? 'account-disabled' : 'session-invalid');
  setError(res);
  return { ok: false, restored: false, signedIn: false, message: res.message };
}

/** 供测试重置内部状态。 */
function _resetState() {
  state = {
    status: 'signed-out',
    account: null,
    sessionId: '',
    permissions: [],
    lastError: null,
    serviceUnavailable: false
  };
  refreshInFlight = null;
  statusListeners = [];
}

module.exports = {
  requestVerificationCode,
  register,
  login,
  logout,
  refresh,
  authenticatedRequest,
  restoreSession,
  loadPermissions,
  getStatusView,
  onStatusChange,
  setAuthStateClearedHandler,
  currentBaseUrl,
  _resetState
};
