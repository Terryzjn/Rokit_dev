'use strict';
// Rokit · 微信公众号凭据本机加密存储（safeStorage 主存 + keytar 镜像）
//
// ═══ 为什么这个模块存在 ═══
// 任务 ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001 的目标是「本机安全加密存储 AppID / AppSecret」。
// 架构检查后的真实结论：
//   · 历史实现把凭据放在 OS 凭据管理器（keytar，Windows = DPAPI）→ **磁盘上没有明文副本**；
//   · 但 `wechat:credentials-load` 会把明文 AppID / AppSecret **回传给 Renderer**（违反任务 §4.5 / §4.7）；
//   · 且 keytar 失败时 `secrets.setSecret` **静默降级为进程内存**，用户以为凭据已受保护（违反任务 §6）。
//
// 本模块确立的口径：
//   1. **主存储 = Electron safeStorage**（Windows = DPAPI / macOS = Keychain / Linux = libsecret/kwallet）。
//      密文落 settings_kv（SQLite）或 JSON settings；即使 .userdata 目录被整体拷贝，
//      没有当前 OS 用户凭据也解不开。
//   2. **镜像 = keytar**（OS 凭据管理器）。只存**密文 blob**，不存明文。
//      作用是 settings_kv 损坏时仍可恢复（与 douyin-credentials 的既有做法一致）。
//   3. **解密只在 Electron Main 内进行**。Renderer 只能：
//        - 提交新凭据（wechat:credentials-save）
//        - 删除凭据（wechat:credentials-clear）
//        - 查询「是否已配置」（wechat:credentials-status）
//      Renderer **读不到**真实 AppID / AppSecret。
//   4. **safeStorage 不可用 ⇒ 明确失败，绝不退回明文**（任务 §6）。
//      既不写明文，也不用固定密钥冒充安全存储，而是抛 SAFE_STORAGE_UNAVAILABLE 让上层明确提示用户。
//
// ═══ 与既有 keytar 槽位的关系（迁移，任务 §5）═══
// 旧槽位（keytar account）：wechat-app-id / wechat-app-secret / wechat-thumb-media-id
// 新主存（settings_kv key）  ：wechat_credentials
// 迁移顺序（**先写密文 → 再验证可解密 → 最后才处理旧数据**）：
//   1. 读旧 keytar 槽位（明文）
//   2. safeStorage 加密 → 写入 settings_kv
//   3. 立即重新读取 + 解密，**逐字段比对**是否一致
//   4. 验证通过 ⇒ 迁移成功（按用户决策：**保留**旧 keytar 槽位，不删除）
//   5. 验证失败 / 加密不可用 ⇒ 抛错，**旧槽位原样保留**，不假装迁移成功
// 幂等性：每次启动都跑；已有密文且可正常解密 ⇒ 直接返回 { migrated:false, reason:'already-migrated' }，
//          不会重复覆盖用户的凭据。
//
// ═══ 日志与错误脱敏（任务 §4.8 / §7.5）═══
// 任何日志 / 错误信息都**不含**真实凭据；只记录「是否存在」「长度」「掩码」。

// ---------- safeStorage 依赖注入 ----------
// 生产环境：Electron 主进程里 require('electron').safeStorage。
// 测试环境：通过 setSafeStorage() 注入假实现（vitest 里 node_modules 的 'electron'
//   只是一个导出路径字符串的壳，无法被 vi.mock 拦截 ⇒ 改用显式注入）。
// 这样既保持生产路径真实，又让加密/迁移逻辑可被单元测试驱动。
let safeStorageRef = null;

function defaultSafeStorage() {
  try {
    return require('electron').safeStorage;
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

// ---------- secrets（keytar）依赖注入 ----------
// 生产环境：require('./secrets')。
// 测试环境：setSecrets() 注入（与 setSafeStorage 同款思路 —— 避免在模块内部
// 直接 require，使单元测试能完全隔离外部依赖）。
let secretsRef = null;

function defaultSecrets() {
  try { return require('./secrets'); } catch (_e) { return null; }
}

function getSecrets() {
  if (!secretsRef) secretsRef = defaultSecrets();
  return secretsRef;
}

/** 注入 secrets 实现（测试用；生产环境不要调用）。 */
function setSecrets(impl) {
  secretsRef = impl;
  return secretsRef;
}

// 让外部可注入 store（避免模块硬依赖全局实例）——与 douyin-credentials.js 同款做法
let storeRef = null;
function setStore(store) {
  storeRef = store;
}
function getStore() {
  if (!storeRef) {
    throw new Error('wechatCredentialStore: store 未注入；请在 main.js 创建 Store 后调用 setStore()');
  }
  return storeRef;
}

// ---------- 存储 key / 槽位常量 ----------
const KEY_CREDENTIALS = 'wechat_credentials';
// 镜像到 keytar 的 account（**存密文 blob**，不是明文）
const KEYTAR_ACCOUNT_CRED = 'wechat-credentials-blob';

// 旧版 keytar 槽位（明文，历史遗留）——迁移来源
const LEGACY_KEYTAR_ACCOUNTS = {
  appId: 'wechat-app-id',
  appSecret: 'wechat-app-secret',
  thumbMediaId: 'wechat-thumb-media-id'
};

// 对外暴露的字段白名单（AppID / AppSecret / 封面素材 ID）
const CRED_FIELDS = ['appId', 'appSecret', 'thumbMediaId'];

// ---------- 日志脱敏 ----------
// 仅打印前后 4 位 + 总长度；长度 ≤ 8 一律 '***'（避免短凭据被还原）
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
    return !!ss && typeof ss.isEncryptionAvailable === 'function'
      && ss.isEncryptionAvailable();
  } catch (_e) {
    return false;
  }
}

/**
 * 不可用时的用户可读原因（按平台给出可执行指引）。
 * 返回字符串（可为空字符串 = 未知原因）。
 */
function unavailableReason() {
  const platform = process.platform;
  if (platform === 'linux') {
    return '当前 Linux 环境的系统密钥服务不可用（未安装 GNOME libsecret / kwallet）。'
      + '请安装 libsecret-1-0 或 kwallet5 后重启 Rokit。';
  }
  if (platform === 'darwin') {
    return '当前 macOS 的系统钥匙串不可用，无法安全保存公众号凭据。请检查「登录钥匙串」访问权限后重启 Rokit。';
  }
  return '当前系统的系统级加密服务不可用，无法安全保存公众号凭据。';
}

// 不可用错误统一用它（错误信息不含任何凭据）
function safeStorageUnavailableError() {
  const err = new Error('SAFE_STORAGE_UNAVAILABLE: ' + unavailableReason());
  err.code = 'SAFE_STORAGE_UNAVAILABLE';
  err.safeStorageAvailable = false;
  return err;
}

// ---------- 加密 / 解密基础 ----------
//
// ★ API 事实（Electron 36.9.5 实测 electron.d.ts）：
//   safeStorage 只有**同步**的 encryptString(plainText) -> Buffer 与 decryptString(Buffer) -> string；
//   **不存在** encryptStringAsync / decryptStringAsync（那是较新/非官方变体，本项目 Electron 版本没有）。
//   为兼容将来可能出现的异步变体，这里做「有异步用异步、否则用同步」的探测式调用。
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
  const raw = store.getSettingKv(KEY_CREDENTIALS);
  if (!raw) return null;
  return String(raw);
}

function writeRawPayload(payload) {
  const store = getStore();
  store.upsertSettingKv(KEY_CREDENTIALS, payload == null ? null : String(payload));
}

/**
 * 主存 payload 形如：
 *   { version: 1, encryptedBlob: '<base64 safeStorage 密文>', savedAt: ISO }
 * 整个 blob（含 AppID / AppSecret）都被 safeStorage 加密 —— AppID 也是加密存储，
 * 避免任何人从 DB 里直接看出「哪个公众号」。
 */
async function writeCredentialsBlob(creds, extra) {
  const inner = {
    appId: String(creds.appId || ''),
    appSecret: String(creds.appSecret || ''),
    thumbMediaId: String(creds.thumbMediaId || '')
  };
  const encryptedBlob = await encryptToBase64(JSON.stringify(inner));
  const payload = {
    version: 1,
    encryptedBlob: encryptedBlob,
    savedAt: new Date().toISOString()
  };
  if (extra && typeof extra === 'object') {
    for (const k of Object.keys(extra)) payload[k] = extra[k];
  }
  writeRawPayload(JSON.stringify(payload));
  return payload;
}

/**
 * 读取 + 解密主存。解密失败 ⇒ 视为损坏，返回 null（**不**静默删数据，交给调用方决定）。
 * @returns {Promise<{appId:string,appSecret:string,thumbMediaId:string,savedAt:string}|null>}
 */
async function readCredentialsBlob() {
  const raw = readRawPayload();
  if (!raw) return null;
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (_e) {
    return null;
  }
  if (!payload || !payload.encryptedBlob) return null;
  let inner;
  try {
    const decrypted = await decryptFromBase64(payload.encryptedBlob);
    inner = JSON.parse(decrypted);
  } catch (e) {
    // 损坏或 safeStorage 不可用 —— 上抛，由调用方区分「损坏」与「不可用」
    throw e;
  }
  if (!inner || typeof inner !== 'object') return null;
  return {
    appId: String(inner.appId || ''),
    appSecret: String(inner.appSecret || ''),
    thumbMediaId: String(inner.thumbMediaId || ''),
    savedAt: String(payload.savedAt || '')
  };
}

// ---------- 镜像（keytar，只存密文）----------
async function mirrorWrite(payloadJson) {
  try {
    const secrets = getSecrets();
    if (!secrets || typeof secrets.setSecret !== 'function') return false;
    await secrets.setSecret(KEYTAR_ACCOUNT_CRED, payloadJson);
    return true;
  } catch (_e) {
    // 镜像失败不阻断主流程（主存已经是 safeStorage 密文）
    return false;
  }
}

async function mirrorRead() {
  try {
    const secrets = getSecrets();
    if (!secrets || typeof secrets.getSecret !== 'function') return null;
    const v = await secrets.getSecret(KEYTAR_ACCOUNT_CRED);
    return v ? String(v) : null;
  } catch (_e) {
    return null;
  }
}

async function mirrorClear() {
  try {
    const secrets = getSecrets();
    if (!secrets || typeof secrets.deleteSecret !== 'function') return false;
    await secrets.deleteSecret(KEYTAR_ACCOUNT_CRED);
    return true;
  } catch (_e) {
    return false;
  }
}

// ---------- 公开 API ----------

/**
 * 保存公众号凭据。
 *   - 三个字段整体经 safeStorage 加密后写 settings_kv（主存）
 *   - 同时把**同样的密文 payload** 镜像到 keytar
 *   - safeStorage 不可用 ⇒ 抛 SAFE_STORAGE_UNAVAILABLE，**不写明文**
 * @param {{appId?:string,appSecret?:string,thumbMediaId?:string}} values
 * @returns {Promise<{ok:boolean,persisted:boolean,encrypted:true,fields:string[]}>}
 */
async function saveCredentials(values) {
  const input = values || {};
  if (!isEncryptionAvailable()) {
    throw safeStorageUnavailableError();
  }

  // 读取现有值：空字段 = 保留原值（Renderer 不再回填明文，保存时空值必须**保留**原凭据）
  const existing = (await readCredentialsBlob()) || { appId: '', appSecret: '', thumbMediaId: '' };
  const next = {
    appId: String(input.appId || '').trim() || existing.appId || '',
    appSecret: String(input.appSecret || '').trim() || existing.appSecret || '',
    thumbMediaId: String(input.thumbMediaId || '').trim() || existing.thumbMediaId || ''
  };

  const payload = await writeCredentialsBlob(next);
  await mirrorWrite(JSON.stringify(payload));

  logger().info('[wechat-credentials] credentials saved (safeStorage encrypted)', {
    hasAppId: !!next.appId,
    hasAppSecret: !!next.appSecret,
    hasThumbMediaId: !!next.thumbMediaId,
    appSecretMask: mask(next.appSecret)
  });

  return {
    ok: true,
    persisted: true,
    encrypted: true,
    fields: CRED_FIELDS.filter((f) => !!next[f])
  };
}

/**
 * 读取凭据（**仅供 Electron Main 内部使用**）。
 * 主存缺失时回退到 keytar 镜像（镜像里也是密文）。
 * @returns {Promise<{appId:string,appSecret:string,thumbMediaId:string,savedAt:string}|null>}
 */
async function loadCredentials() {
  // 1) 主存
  let fromPrimary = null;
  try {
    fromPrimary = await readCredentialsBlob();
  } catch (e) {
    // 主存损坏 / safeStorage 不可用 —— 尝试镜像
    if (e && e.code === 'SAFE_STORAGE_UNAVAILABLE') throw e;
    logger().warn('[wechat-credentials] primary blob unreadable, trying keytar mirror', {
      error: String((e && e.message) || e)
    });
  }
  if (fromPrimary) return fromPrimary;

  // 2) keytar 镜像（密文）
  const mirrored = await mirrorRead();
  if (!mirrored) return null;
  try {
    const payload = JSON.parse(mirrored);
    const decrypted = await decryptFromBase64(payload.encryptedBlob);
    const inner = JSON.parse(decrypted);
    return {
      appId: String(inner.appId || ''),
      appSecret: String(inner.appSecret || ''),
      thumbMediaId: String(inner.thumbMediaId || ''),
      savedAt: String(payload.savedAt || '')
    };
  } catch (e) {
    logger().warn('[wechat-credentials] keytar mirror unreadable', {
      error: String((e && e.message) || e)
    });
    return null;
  }
}

/**
 * 状态查询（**可以给 Renderer**）：只暴露「是否已配置」，绝不暴露真实值。
 * @returns {Promise<{hasAppId:boolean,hasAppSecret:boolean,hasThumbMediaId:boolean,missing:string[],configured:boolean,persisted:boolean,encryptionAvailable:boolean,encryptionBackend:string,error:string|null}>}
 */
async function getStatus() {
  const encryptionAvailable = isEncryptionAvailable();
  // 未配置任何字段时，missing 应当是**全部三项**（而不是空数组）——
  //   否则 UI 会显示「已配置」而实际一个字段都没有。
  const base = {
    hasAppId: false,
    hasAppSecret: false,
    hasThumbMediaId: false,
    missing: CRED_FIELDS.slice(),
    configured: false,
    // persisted = 凭据是否真的落到了本机受保护的位置（safeStorage 密文）
    persisted: false,
    encryptionAvailable: encryptionAvailable,
    encryptionBackend: encryptionBackendName(),
    error: null
  };

  if (!encryptionAvailable) {
    // 明确告诉用户：现在**不能**安全保存凭据（任务 §6）
    base.error = unavailableReason();
    // 仍然尝试读一把旧值，好让 UI 知道「之前有配过，但现在不安全」
    try {
      const creds = await loadCredentials();
      if (creds) {
        base.hasAppId = !!creds.appId;
        base.hasAppSecret = !!creds.appSecret;
        base.hasThumbMediaId = !!creds.thumbMediaId;
        base.missing = CRED_FIELDS.filter((f) => !creds[f]);
        base.configured = base.missing.length === 0;
      }
    } catch (_e) { /* 读不到就当未配置 */ }
    return base;
  }

  try {
    const creds = await loadCredentials();
    if (creds) {
      base.hasAppId = !!creds.appId;
      base.hasAppSecret = !!creds.appSecret;
      base.hasThumbMediaId = !!creds.thumbMediaId;
      base.missing = CRED_FIELDS.filter((f) => !creds[f]);
      base.configured = base.missing.length === 0;
      base.persisted = true;
    }
  } catch (e) {
    base.error = '凭据读取失败：' + String((e && e.message) || e);
  }
  return base;
}

/**
 * 当前平台实际使用的系统加密后端名称（报告用，不含任何凭据）。
 * @returns {string}
 */
function encryptionBackendName() {
  const platform = process.platform;
  if (platform === 'win32') return 'Windows DPAPI (Electron safeStorage)';
  if (platform === 'darwin') return 'macOS Keychain (Electron safeStorage)';
  if (platform === 'linux') return 'Linux libsecret/kwallet (Electron safeStorage)';
  return 'Electron safeStorage (unknown backend)';
}

/**
 * 清除公众号凭据：主存 + keytar 镜像 + 旧明文槽位一并删除（任务 §4.9）。
 * @returns {Promise<{ok:boolean}>}
 */
async function clearCredentials() {
  writeRawPayload(null);
  await mirrorClear();
  // 旧版明文槽位（历史遗留）也一并清掉，避免残留明文副本
  await clearLegacyPlaintextSlots();
  logger().info('[wechat-credentials] credentials cleared');
  return { ok: true };
}

/**
 * 读取旧版 keytar 明文槽位（仅迁移期使用）。
 * @returns {Promise<{appId:string,appSecret:string,thumbMediaId:string,present:boolean}>}
 */
async function readLegacyPlaintextSlots() {
  const out = { appId: '', appSecret: '', thumbMediaId: '', present: false };
  const secrets = getSecrets();
  if (!secrets || typeof secrets.getSecret !== 'function') return out;
  for (const field of CRED_FIELDS) {
    try {
      const v = await secrets.getSecret(LEGACY_KEYTAR_ACCOUNTS[field]);
      if (v) {
        out[field] = String(v);
        out.present = true;
      }
    } catch (_e) { /* 单个槽位读失败不影响其它 */ }
  }
  return out;
}

/**
 * 删除旧版 keytar 明文槽位（clearCredentials 时调用）。
 */
async function clearLegacyPlaintextSlots() {
  const secrets = getSecrets();
  if (!secrets || typeof secrets.deleteSecret !== 'function') return false;
  for (const field of CRED_FIELDS) {
    try {
      await secrets.deleteSecret(LEGACY_KEYTAR_ACCOUNTS[field]);
    } catch (_e) { /* 不存在则忽略 */ }
  }
  return true;
}

/**
 * 一次性迁移：旧 keytar 明文槽位 → safeStorage 密文主存。
 *
 * 顺序保证（任务 §5.4 / §5.5）：
 *   先写密文 → 再验证可解密 → 才认为成功。失败时**旧数据原样保留**，不假装成功。
 *
 * 幂等：已有可用密文 ⇒ 直接返回 { migrated:false, reason:'already-migrated' }，不覆盖用户凭据。
 *
 * @returns {Promise<{migrated:boolean,reason:string,fields?:string[],error?:string}>}
 */
async function migrateLegacyPlaintext() {
  // safeStorage 不可用 ⇒ 明确失败，绝不退回明文，也不动旧数据
  if (!isEncryptionAvailable()) {
    const reason = 'safe-storage-unavailable';
    logger().warn('[wechat-credentials] migration skipped: safeStorage unavailable', {
      reason: unavailableReason()
    });
    return { migrated: false, reason: reason, error: unavailableReason() };
  }

  // 幂等：已有密文且能正常解密 ⇒ 不需要迁移
  try {
    const existing = await readCredentialsBlob();
    if (existing && (existing.appId || existing.appSecret || existing.thumbMediaId)) {
      return { migrated: false, reason: 'already-migrated' };
    }
  } catch (e) {
    // 主存损坏 ⇒ 继续走迁移（用旧槽位覆盖），但记一条 warn
    logger().warn('[wechat-credentials] existing blob unreadable during migration check', {
      error: String((e && e.message) || e)
    });
  }

  // 读旧明文槽位
  const legacy = await readLegacyPlaintextSlots();
  if (!legacy.present) {
    return { migrated: false, reason: 'no-plaintext-credentials' };
  }

  const fields = CRED_FIELDS.filter((f) => !!legacy[f]);

  // 1) 先写密文（加密不可用会在这里抛错 → 旧数据保留）
  let payload;
  try {
    payload = await writeCredentialsBlob({
      appId: legacy.appId,
      appSecret: legacy.appSecret,
      thumbMediaId: legacy.thumbMediaId
    });
  } catch (e) {
    logger().warn('[wechat-credentials] migration aborted before write; legacy slots kept', {
      error: String((e && e.message) || e)
    });
    return {
      migrated: false,
      reason: 'encrypt-failed',
      error: String((e && e.message) || e)
    };
  }

  // 2) 验证：重新读回 + 解密 + 逐字段比对
  try {
    const verified = await readCredentialsBlob();
    if (!verified) throw new Error('verify read returned null');
    for (const f of fields) {
      if (String(verified[f] || '') !== String(legacy[f] || '')) {
        throw new Error('field mismatch after migration: ' + f);
      }
    }
  } catch (e) {
    // 3) 验证失败 ⇒ **不删除旧数据**，不假装成功
    logger().warn('[wechat-credentials] migration verification failed; legacy slots kept', {
      error: String((e && e.message) || e)
    });
    return {
      migrated: false,
      reason: 'verify-failed',
      error: String((e && e.message) || e)
    };
  }

  // 4) 镜像密文到 keytar（失败不影响主存）
  await mirrorWrite(JSON.stringify(payload));

  // 5) 迁移成功。按用户决策：**保留**旧 keytar 槽位，不删除。
  logger().info('[wechat-credentials] legacy plaintext migrated to safeStorage', {
    fields: fields,
    hasAppSecret: !!legacy.appSecret,
    appSecretMask: mask(legacy.appSecret)
  });
  return { migrated: true, reason: 'migrated-from-keytar-plaintext', fields: fields };
}

module.exports = {
  setStore,
  // 依赖注入（测试用；生产环境不要调用 setSafeStorage / setSecrets）
  setSafeStorage,
  setSecrets,
  // 存储 / 读取（**仅 Main 内部**）
  saveCredentials,
  loadCredentials,
  clearCredentials,
  // 状态（可暴露给 Renderer，不含真实值）
  getStatus,
  // 迁移
  migrateLegacyPlaintext,
  readLegacyPlaintextSlots,
  clearLegacyPlaintextSlots,
  // 能力探测
  isEncryptionAvailable,
  encryptionBackendName,
  unavailableReason,
  // 常量
  KEY_CREDENTIALS,
  KEYTAR_ACCOUNT_CRED,
  LEGACY_KEYTAR_ACCOUNTS,
  CRED_FIELDS,
  // 工具
  mask
};
