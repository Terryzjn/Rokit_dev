'use strict';
// Rokit · Rokit 账号认证凭据的本机安全存储（Electron safeStorage 主存）
//
// ═══ 职责边界（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.2 / §3.3）═══
//
//   本模块是 **Electron Main 进程内**的唯一账号凭据保管处：
//   1. Access Token 与 Refresh Token **只以 safeStorage 密文**落盘（settings_kv）。
//   2. **解密只在 Main 内进行**。Renderer 永远拿不到明文 Token：
//        - 没有 `account:credentials-load` 这类"读出明文"的 IPC 通道；
//        - IPC 返回值只有「登录状态 / 账号基本信息」等**非凭据**字段。
//   3. **safeStorage 不可用 ⇒ 明确失败，绝不降级为明文**（任务 §3.3 末段）。
//      既不写明文，也不用固定密钥冒充安全存储，而是抛 SAFE_STORAGE_UNAVAILABLE。
//   4. 设备 ID 与账号凭据**分开存放**（不同 KV key），且设备 ID **不是凭据**
//      —— 它是应用生成的随机 ID，不需要加密（任务 §3.4「存储不得与第三方平台
//      账号凭据混淆」）。
//
// ═══ 为什么复用 safeStorage 而不是 keytar ═══
// 项目内已有两个先例：
//   · `electron/wechat-credential-store.js`（T-0d）：safeStorage 主存 + keytar 镜像。
//     它存的是**第三方平台凭据**（AppID / AppSecret）。
//   · `electron/secrets.js`（OS 凭据管理器）：存 GitHub / YouTube / 语音引擎 Key。
// 本模块存的是 **Rokit 自己的账号会话令牌**，与第三方凭据是完全不同的东西，
// 因此：
//   · **不与第三方平台凭据共用槽位**，避免语义混淆；
//   · 采用与 T-0d 同款的「safeStorage 密文 + settings_kv」方案，但**不加 keytar 镜像**
//     —— 账号令牌生命周期短、会话失效即应清除，不需要"settings_kv 损坏后恢复"的诉求；
//     少一处明文副本 = 少一处风险面。
//
// ═══ API 事实（Electron 36.9.5，已核实 electron.d.ts）═══
//   safeStorage 只有**同步** `encryptString(plainText) -> Buffer` 与
//   `decryptString(Buffer) -> string`；
//   **不存在** encryptStringAsync / decryptStringAsync。
//   （与检查点 D-19 同款事实 —— `electron/douyin-credentials.js` 正因此不可用。）
//   本模块按「有异步用异步、否则用同步」探测式调用，向前兼容。
//
// ═══ 日志与错误脱敏（任务 §4.6）═══
// 任何日志 / 错误信息都**不含**密码、验证码或 Token；只记录「是否存在」「长度」「掩码」。

// ---------- safeStorage 依赖注入 ----------
// 生产环境：Electron 主进程里 require('electron').safeStorage。
// 测试环境：通过 setSafeStorage() 注入假实现。
//   理由（检查点 P-5 ⑧）：vitest 里 node_modules 的 'electron' 只是一个导出
//   「exe 路径字符串」的壳，被 vitest externalize，vi.mock('electron') **无效**，
//   server.deps.inline:['electron'] 也无效 ⇒ 必须走**显式注入**。
let safeStorageRef = null;

function defaultSafeStorage() {
  try {
    const e = require('electron');
    // ELECTRON_RUN_AS_NODE 模式下 require('electron') 返回的是路径字符串，
    // 没有 safeStorage —— 这里必须做类型判断，不能只看 truthy。
    if (e && typeof e === 'object' && e.safeStorage) return e.safeStorage;
    return null;
  } catch (_e) {
    return null;
  }
}

function getSafeStorage() {
  if (!safeStorageRef) safeStorageRef = defaultSafeStorage();
  return safeStorageRef;
}

/** 注入 safeStorage 实现（测试用；生产环境不要调用）。 */
function setSafeStorage(impl) {
  safeStorageRef = impl;
  return safeStorageRef;
}

// ---------- store 依赖注入 ----------
let storeRef = null;
function setStore(store) {
  storeRef = store;
}
function getStore() {
  if (!storeRef) {
    throw new Error('accountCredentialStore: store 未注入；请在 main.js 创建 Store 后调用 setStore()');
  }
  return storeRef;
}
/** 供外部读取已注入的 store（只读用途，如读取配置项）。 */
function getStoreRef() {
  return storeRef;
}

// ---------- 存储 key ----------
// 账号凭据（密文）：与第三方平台凭据**完全分离**的独立槽位
const KEY_ACCOUNT_CREDENTIALS = 'rokit_account_credentials';
// 设备 ID（非凭据，明文）：应用生成的随机 ID
const KEY_DEVICE_ID = 'rokit_device_id';

// ---------- 日志脱敏 ----------
/** 只打印前后 4 位 + 总长度；长度 ≤ 8 一律 '***'（避免短值被还原）。 */
function mask(secret) {
  if (!secret) return '';
  const s = String(secret);
  if (s.length <= 8) return '***';
  return s.slice(0, 4) + '***' + s.slice(-4) + '(' + s.length + ')';
}

function logger() {
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
}

// ---------- safeStorage 可用性 ----------
/**
 * safeStorage 是否可用。
 * Windows：DPAPI（Chromium 内置）→ 正常环境恒可用。
 * macOS：Keychain。Linux：libsecret / kwallet → 未安装时不可用。
 */
function isEncryptionAvailable() {
  try {
    const ss = getSafeStorage();
    return !!ss && typeof ss.isEncryptionAvailable === 'function' && ss.isEncryptionAvailable();
  } catch (_e) {
    return false;
  }
}

/** 当前平台实际使用的系统加密后端名称（报告用，不含任何凭据）。 */
function encryptionBackendName() {
  const platform = process.platform;
  if (platform === 'win32') return 'Windows DPAPI (Electron safeStorage)';
  if (platform === 'darwin') return 'macOS Keychain (Electron safeStorage)';
  if (platform === 'linux') return 'Linux libsecret/kwallet (Electron safeStorage)';
  return 'Electron safeStorage (unknown backend)';
}

/** 不可用时的用户可读原因（按平台给出可执行指引）。 */
function unavailableReason() {
  const platform = process.platform;
  if (platform === 'linux') {
    return '当前 Linux 环境的系统密钥服务不可用（未安装 GNOME libsecret / kwallet）。'
      + '请安装 libsecret-1-0 或 kwallet5 后重启 Rokit。';
  }
  if (platform === 'darwin') {
    return '当前 macOS 的系统钥匙串不可用，无法安全保存 Rokit 账号令牌。'
      + '请检查「登录钥匙串」访问权限后重启 Rokit。';
  }
  return '当前系统的系统级加密服务不可用，无法安全保存 Rokit 账号令牌。';
}

/** 不可用错误统一用它（错误信息不含任何凭据）。 */
function safeStorageUnavailableError() {
  const err = new Error('SAFE_STORAGE_UNAVAILABLE: ' + unavailableReason());
  err.code = 'SAFE_STORAGE_UNAVAILABLE';
  err.safeStorageAvailable = false;
  return err;
}

// ---------- 加密 / 解密基础 ----------
async function encryptToBase64(plaintext) {
  if (!isEncryptionAvailable()) {
    // 绝不降级为明文，也不用固定密钥冒充安全存储
    throw safeStorageUnavailableError();
  }
  const ss = getSafeStorage();
  const text = String(plaintext == null ? '' : plaintext);
  let encrypted;
  if (typeof ss.encryptStringAsync === 'function') {
    encrypted = await ss.encryptStringAsync(text);
  } else if (typeof ss.encryptString === 'function') {
    encrypted = ss.encryptString(text); // Electron 36 官方 API（同步）
  } else {
    throw new Error('SAFE_STORAGE_UNSUPPORTED: 当前 Electron 的 safeStorage 没有可用的加密方法。');
  }
  return Buffer.from(encrypted).toString('base64');
}

async function decryptFromBase64(b64) {
  if (!isEncryptionAvailable()) {
    throw safeStorageUnavailableError();
  }
  const ss = getSafeStorage();
  const buf = Buffer.from(String(b64 == null ? '' : b64), 'base64');
  if (typeof ss.decryptStringAsync === 'function') {
    return ss.decryptStringAsync(buf);
  }
  if (typeof ss.decryptString === 'function') {
    return ss.decryptString(buf); // Electron 36 官方 API（同步）
  }
  throw new Error('SAFE_STORAGE_UNSUPPORTED: 当前 Electron 的 safeStorage 没有可用的解密方法。');
}

// ---------- 内部：读写主存（settings_kv）----------
function readRawPayload() {
  const store = getStore();
  const raw = store.getSettingKv(KEY_ACCOUNT_CREDENTIALS);
  if (!raw) return null;
  return String(raw);
}

function writeRawPayload(payload) {
  const store = getStore();
  store.upsertSettingKv(KEY_ACCOUNT_CREDENTIALS, payload == null ? null : String(payload));
}

/**
 * 凭据主存 payload 形如：
 *   { version: 1, encryptedBlob: '<base64 safeStorage 密文>', savedAt: ISO }
 * 整个 blob（含 Access Token / Refresh Token）都被 safeStorage 加密。
 */
async function writeCredentialBlob(inner) {
  const encryptedBlob = await encryptToBase64(JSON.stringify(inner));
  const payload = {
    version: 1,
    encryptedBlob: encryptedBlob,
    savedAt: new Date().toISOString()
  };
  writeRawPayload(JSON.stringify(payload));
  return payload;
}

/**
 * 读取 + 解密主存。
 *
 * @returns {Promise<{accessToken:string,refreshToken:string,sessionId:string,deviceId:string,savedAt:string}|null>}
 *          解密失败（密文损坏 / safeStorage 不可用）时抛错，由调用方区分处理。
 */
async function readCredentialBlob() {
  const raw = readRawPayload();
  if (!raw) return null;
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (_e) {
    return null;
  }
  if (!payload || !payload.encryptedBlob) return null;
  const decrypted = await decryptFromBase64(payload.encryptedBlob);
  let inner;
  try {
    inner = JSON.parse(decrypted);
  } catch (_e) {
    return null;
  }
  if (!inner || typeof inner !== 'object') return null;
  return {
    accessToken: String(inner.accessToken || ''),
    refreshToken: String(inner.refreshToken || ''),
    sessionId: String(inner.sessionId || ''),
    deviceId: String(inner.deviceId || ''),
    savedAt: String(payload.savedAt || '')
  };
}

// ---------- 公开 API ----------

/**
 * 保存账号令牌。
 *
 * @param {{accessToken:string,refreshToken:string,sessionId?:string,deviceId?:string}} creds
 * @returns {Promise<{ok:boolean,persisted:boolean,encrypted:true}>}
 * @throws {Error & {code:'SAFE_STORAGE_UNAVAILABLE'}} safeStorage 不可用时
 *         **明确失败** —— 绝不写明文。
 */
async function saveCredentials(creds) {
  const input = creds || {};
  if (!isEncryptionAvailable()) {
    throw safeStorageUnavailableError();
  }
  const inner = {
    accessToken: String(input.accessToken || ''),
    refreshToken: String(input.refreshToken || ''),
    sessionId: String(input.sessionId || ''),
    deviceId: String(input.deviceId || '')
  };
  if (!inner.accessToken || !inner.refreshToken) {
    throw new Error('ACCOUNT_CREDENTIALS_INCOMPLETE: 缺少 accessToken 或 refreshToken。');
  }
  await writeCredentialBlob(inner);

  logger().info('[account-credentials] credentials saved (safeStorage encrypted)', {
    hasAccessToken: !!inner.accessToken,
    hasRefreshToken: !!inner.refreshToken,
    sessionId: inner.sessionId,
    accessTokenMask: mask(inner.accessToken),
    refreshTokenMask: mask(inner.refreshToken)
  });

  return { ok: true, persisted: true, encrypted: true };
}

/**
 * 读取凭据（**仅供 Electron Main 内部使用**，绝不跨 IPC 返回给 Renderer）。
 * @returns {Promise<{accessToken:string,refreshToken:string,sessionId:string,deviceId:string,savedAt:string}|null>}
 */
async function loadCredentials() {
  try {
    return await readCredentialBlob();
  } catch (e) {
    // safeStorage 不可用 ⇒ 明确抛出让上层提示用户；其它损坏 ⇒ 视为无凭据
    if (e && e.code === 'SAFE_STORAGE_UNAVAILABLE') throw e;
    logger().warn('[account-credentials] credential blob unreadable', {
      error: String((e && e.message) || e)
    });
    return null;
  }
}

/**
 * 清除账号令牌（退出登录 / 会话失效时调用）。
 * @returns {Promise<{ok:boolean}>}
 */
async function clearCredentials() {
  writeRawPayload(null);
  logger().info('[account-credentials] credentials cleared');
  return { ok: true };
}

/**
 * 状态查询（**可以给 Renderer**）：只暴露「是否已登录」等非凭据信息。
 * @returns {Promise<{hasCredentials:boolean,persisted:boolean,encryptionAvailable:boolean,encryptionBackend:string,error:string|null}>}
 */
async function getStatus() {
  const encryptionAvailable = isEncryptionAvailable();
  const base = {
    hasCredentials: false,
    persisted: false,
    encryptionAvailable: encryptionAvailable,
    encryptionBackend: encryptionBackendName(),
    error: null
  };
  if (!encryptionAvailable) {
    base.error = unavailableReason();
    return base;
  }
  try {
    const creds = await loadCredentials();
    if (creds) {
      base.hasCredentials = !!creds.accessToken && !!creds.refreshToken;
      base.persisted = true;
    }
  } catch (e) {
    base.error = '账号凭据读取失败：' + String((e && e.message) || e);
  }
  return base;
}

// ---------- 设备 ID（应用生成的随机 ID，非凭据）----------

/**
 * 读取或生成稳定的设备 ID。
 *
 * 任务 §3.4 要求：
 *   · 首次使用时生成，后续启动保持稳定；
 *   · **不采集硬件序列号**，**不采集复杂硬件指纹**；
 *   · 不设计换机迁移机制。
 *
 * 实现：纯随机 32 字节 hex（128 位熵），由 CSPRNG 生成，与硬件完全无关。
 * 存储在**独立的** settings_kv key（`rokit_device_id`）——
 *   · 不与账号凭据同槽位（语义不同）；
 *   · 不与任何第三方平台凭据同槽位（避免混淆）。
 *
 * @param {function(): string} [randomHex] 随机源注入（测试用；生产环境不传）
 * @returns {string} 设备 ID
 */
function getOrCreateDeviceId(randomHex) {
  const store = getStore();
  const existing = store.getSettingKv(KEY_DEVICE_ID);
  if (existing) {
    const v = String(existing).trim();
    if (v) return v;
  }
  const gen = typeof randomHex === 'function'
    ? randomHex
    : () => require('crypto').randomBytes(16).toString('hex');
  const deviceId = String(gen()).trim();
  if (!deviceId) throw new Error('DEVICE_ID_GENERATION_FAILED: 设备 ID 生成失败。');
  store.upsertSettingKv(KEY_DEVICE_ID, deviceId);
  logger().info('[account-credentials] device id created', { deviceIdMask: mask(deviceId) });
  return deviceId;
}

module.exports = {
  setStore,
  getStoreRef,
  // 依赖注入（测试用；生产环境不要调用 setSafeStorage）
  setSafeStorage,
  // 存储 / 读取（**仅 Main 内部**）
  saveCredentials,
  loadCredentials,
  clearCredentials,
  // 状态（可暴露给 Renderer，不含任何凭据）
  getStatus,
  // 设备 ID
  getOrCreateDeviceId,
  // 能力探测
  isEncryptionAvailable,
  encryptionBackendName,
  unavailableReason,
  // 常量
  KEY_ACCOUNT_CREDENTIALS,
  KEY_DEVICE_ID,
  // 工具
  mask
};
