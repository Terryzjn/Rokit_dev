'use strict';
// Rokit · Rokit 账号平台 API 客户端（Electron Main 进程内）
//
// ═══ 职责边界（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.2）═══
//
//   **所有**与 Rokit 账号平台的 HTTP 通信都在本模块完成，且只发生在 Main 进程：
//   1. Renderer **不直接**访问账号平台（不持有 API 地址、不发 fetch、不持有 Token）。
//   2. Main 统一处理认证请求、响应、**Token 刷新**与错误。
//   3. Renderer 不允许自行构造或修改认证状态 —— 它只能调用 preload 暴露的
//      几个**受约束**账号操作（登录 / 注册 / 验证码 / 退出 / 查询状态）。
//
// ═══ API 地址配置化（任务 §3.2 末段）═══
//
//   地址来自**配置**（settings_kv 的 `rokit_account_api_base_url`），默认
//   `http://127.0.0.1:3001`（本机开发环境）。
//   未来迁移到公网时**只改配置值**，不改任何业务代码 —— 与平台侧
//   「本机模拟 → 公网生产」的隔离口径一致。
//   ⇒ 业务代码里**没有**硬编码的正式服务器地址。
//
// ═══ 与 OAuth 网络层的区别 ═══
//   `electron/oauth-net.js` 专门处理 Google OAuth 的 IPv6 / 代理问题。
//   账号平台是**本机回环地址**（或未来的自有域名），不需要那套特殊处理，
//   且本机回环不存在代理问题 ⇒ 用简单的 fetch + AbortController 超时即可。
//
// ═══ 错误口径 ═══
//   平台返回统一结构 { success, data } / { success, code, message }。
//   本模块把它归一成：
//     { ok:false, code, message, retryable, kind }
//   `kind` 用于 Renderer 判断该显示什么（密码错误 / 验证码错误 / 账号禁用 / 网络问题…）。
//   **绝不**把密码、验证码或 Token 写进错误信息或日志。

const { URL } = require('url');

const DEFAULT_BASE_URL = 'http://127.0.0.1:3001';
const API_PREFIX = '/api/v1';
const KV_KEY_API_BASE_URL = 'rokit_account_api_base_url';

// 默认请求超时（毫秒）。本机回环应极快；超时主要是防"平台没启动但端口被占"。
const DEFAULT_TIMEOUT_MS = 10000;

function logger() {
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

/** 错误类别 —— Renderer 依据它决定交互，而不是解析文案。 */
const ErrorKind = {
  NETWORK: 'network',             // 平台未启动 / 连不上
  TIMEOUT: 'timeout',             // 请求超时
  VALIDATION: 'validation',       // 参数校验失败
  INVALID_CREDENTIALS: 'invalid_credentials',
  VERIFICATION_CODE: 'verification_code',
  EMAIL_REGISTERED: 'email_registered',
  ACCOUNT_DISABLED: 'account_disabled',
  EMAIL_NOT_VERIFIED: 'email_not_verified',
  SESSION_EXPIRED: 'session_expired',
  SESSION_REVOKED: 'session_revoked',
  RATE_LIMITED: 'rate_limited',
  UNAUTHENTICATED: 'unauthenticated',
  SERVER: 'server',               // 5xx
  UNKNOWN: 'unknown'
};

/** 平台错误码 → 错误类别。 */
const CODE_TO_KIND = {
  BAD_REQUEST: ErrorKind.VALIDATION,
  VALIDATION_FAILED: ErrorKind.VALIDATION,
  NOT_FOUND: ErrorKind.VALIDATION,
  INTERNAL_ERROR: ErrorKind.SERVER,
  RATE_LIMITED: ErrorKind.RATE_LIMITED,
  UNAUTHENTICATED: ErrorKind.UNAUTHENTICATED,
  INVALID_CREDENTIALS: ErrorKind.INVALID_CREDENTIALS,
  SESSION_EXPIRED: ErrorKind.SESSION_EXPIRED,
  SESSION_REVOKED: ErrorKind.SESSION_REVOKED,
  ACCOUNT_DISABLED: ErrorKind.ACCOUNT_DISABLED,
  EMAIL_NOT_VERIFIED: ErrorKind.EMAIL_NOT_VERIFIED,
  EMAIL_ALREADY_REGISTERED: ErrorKind.EMAIL_REGISTERED,
  INVALID_VERIFICATION_CODE: ErrorKind.VERIFICATION_CODE,
  PERMISSION_DENIED: ErrorKind.UNAUTHENTICATED,
  ADMIN_REQUIRED: ErrorKind.UNAUTHENTICATED,
  ADMIN_ROLE_REQUIRED: ErrorKind.UNAUTHENTICATED,
  CONFLICT: ErrorKind.VALIDATION
};

/** 是否属于「需要重新登录」的错误。 */
function requiresReauth(kind) {
  return kind === ErrorKind.SESSION_EXPIRED
    || kind === ErrorKind.SESSION_REVOKED
    || kind === ErrorKind.UNAUTHENTICATED
    || kind === ErrorKind.ACCOUNT_DISABLED;
}

// ---------- 基础 URL 解析 ----------

/**
 * 规范化 API 基础地址。
 *
 * 规则：
 *   · 允许 http/https；
 *   · 去掉尾部斜杠；
 *   · 非法地址一律回落到默认本机地址（**不**让坏配置把整个应用搞挂）。
 */
function normalizeBaseUrl(raw) {
  const v = String(raw == null ? '' : raw).trim();
  if (!v) return DEFAULT_BASE_URL;
  let u;
  try {
    u = new URL(v);
  } catch (_e) {
    return DEFAULT_BASE_URL;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return DEFAULT_BASE_URL;
  const path = u.pathname.replace(/\/+$/, '');
  return u.origin + path;
}

/**
 * 从配置读取 API 基础地址。
 * @param {function(string): (string|null)} readSettingKv
 */
function resolveBaseUrl(readSettingKv) {
  try {
    const raw = readSettingKv ? readSettingKv(KV_KEY_API_BASE_URL) : null;
    return normalizeBaseUrl(raw);
  } catch (_e) {
    return DEFAULT_BASE_URL;
  }
}

/** 由基础地址拼出完整 API 路径。 */
function buildUrl(baseUrl, path) {
  const p = String(path || '');
  return baseUrl.replace(/\/+$/, '') + API_PREFIX + (p.startsWith('/') ? p : '/' + p);
}

// ---------- 单次 HTTP 请求 ----------

/**
 * 发起一次 JSON 请求。
 *
 * @param {object} opts
 * @param {string} opts.baseUrl
 * @param {string} opts.path        形如 '/auth/login'
 * @param {string} opts.method
 * @param {object} [opts.body]
 * @param {string} [opts.accessToken]
 * @param {number} [opts.timeoutMs]
 * @param {function} [opts.fetchImpl] 注入的 fetch（测试用）
 * @returns {Promise<{ok:boolean,status:number,data:any,code:string,message:string,kind:string}>}
 */
async function requestOnce(opts) {
  const o = opts || {};
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const fetchImpl = o.fetchImpl || globalThis.fetch;
  const url = buildUrl(o.baseUrl, o.path);

  const headers = { 'Content-Type': 'application/json' };
  if (o.accessToken) headers.Authorization = 'Bearer ' + o.accessToken;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let res;
  try {
    res = await fetchImpl(url, {
      method: o.method || 'GET',
      headers: headers,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      signal: controller ? controller.signal : undefined
    });
  } catch (e) {
    if (timer) clearTimeout(timer);
    const aborted = e && (e.name === 'AbortError' || e.code === 'ABORT_ERR');
    // **不**回显 URL 之外的任何信息；错误文案是固定的安全文案。
    logger().warn('[account-api] request failed', {
      path: o.path,
      method: o.method || 'GET',
      aborted: !!aborted,
      error: String((e && e.message) || e)
    });
    return {
      ok: false,
      status: 0,
      data: null,
      code: aborted ? 'TIMEOUT' : 'NETWORK_ERROR',
      message: aborted
        ? '连接 Rokit 账号服务超时，请确认服务已启动。'
        : '无法连接 Rokit 账号服务，请确认 Rokit Server 已在本机启动。',
      kind: aborted ? ErrorKind.TIMEOUT : ErrorKind.NETWORK
    };
  }
  if (timer) clearTimeout(timer);

  let payload = null;
  try {
    payload = await res.json();
  } catch (_e) {
    payload = null;
  }

  if (payload && typeof payload === 'object' && payload.success === true) {
    return { ok: true, status: res.status, data: payload.data, code: 'OK', message: '', kind: '' };
  }

  const code = (payload && payload.code) ? String(payload.code) : 'SERVER_ERROR';
  const message = (payload && payload.message) ? String(payload.message) : '账号服务返回了未知错误。';
  const kind = (res.status >= 500)
    ? ErrorKind.SERVER
    : (CODE_TO_KIND[code] || ErrorKind.UNKNOWN);

  return { ok: false, status: res.status, data: null, code: code, message: message, kind: kind };
}

module.exports = {
  DEFAULT_BASE_URL,
  API_PREFIX,
  KV_KEY_API_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  ErrorKind,
  CODE_TO_KIND,
  normalizeBaseUrl,
  resolveBaseUrl,
  buildUrl,
  requestOnce,
  requiresReauth,
  logger
};
