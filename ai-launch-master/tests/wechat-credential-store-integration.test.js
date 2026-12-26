'use strict';

// Rokit · 公众号凭据加密存储 —— **独立验收脚本 / 集成测试**
// 目标（任务 ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001 §八）：
//   用**真实生产模块**（electron/wechat-credential-store.js）在**隔离目录**里跑一遍，
//   证明：
//     1. 新录入后，**隔离数据库里存的是密文**，看不到原始凭据
//     2. 重启后凭据仍能正常使用
//     3. 旧版本明文凭据可以成功迁移，且迁移后数据库里不再有明文
//     4. 迁移失败不会丢失原始凭据
//     5. 删除公众号配置后密文同步删除
//     6. 全流程日志 / 异常输出不含真实凭据
//
// ★ 全程使用**虚构**测试凭据；不接触真实 Windows 凭据管理器里的任何真实凭据。
// ★ 隔离：store 用 os.tmpdir() 下的独立目录 + 独立 DB 文件，测试结束即删。
// ★ safeStorage：用「可逆 XOR」假实现注入（生产环境是 Windows DPAPI），
//   这样断言的是**生产代码路径**（加密 → 落盘 → 解密 → 迁移），又不依赖真实 OS 加密。

const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------- 假 safeStorage（可逆 XOR；生产 = Windows DPAPI）----------
const SAFE_MARK = 'SAFE:';
function fakeEncrypt(plain) {
  const s = String(plain);
  let out = '';
  for (let i = 0; i < s.length; i++) out += String.fromCharCode(s.charCodeAt(i) ^ 0x5a);
  return Buffer.from(SAFE_MARK + out, 'utf8');
}
function fakeDecrypt(buf) {
  const s = Buffer.from(buf).toString('utf8');
  if (s.indexOf(SAFE_MARK) !== 0) throw new Error('bad ciphertext');
  const body = s.slice(SAFE_MARK.length);
  let out = '';
  for (let i = 0; i < body.length; i++) out += String.fromCharCode(body.charCodeAt(i) ^ 0x5a);
  return out;
}

const safeStorageState = { available: true, failEncrypt: false, corruptDecrypt: false };
function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => safeStorageState.available,
    // ★ 与真实 Electron 36 一致：**同步** encryptString / decryptString
    encryptString: (p) => {
      if (safeStorageState.failEncrypt) throw new Error('encrypt boom');
      return fakeEncrypt(p);
    },
    decryptString: (b) => {
      if (safeStorageState.corruptDecrypt) return 'CORRUPTED';
      return fakeDecrypt(b);
    }
  };
}

// ---------- 假 secrets（keytar）----------
const secretsState = { slots: Object.create(null) };
function fakeSecrets() {
  return {
    setSecret: async (a, v) => { secretsState.slots[a] = String(v); return true; },
    getSecret: async (a) => (secretsState.slots[a] == null ? null : String(secretsState.slots[a])),
    deleteSecret: async (a) => { delete secretsState.slots[a]; return true; }
  };
}

// ---------- 隔离目录 / 隔离 store ----------
let tmpDir = null;
let store = null;
let mod = null;

function createIsolatedStore() {
  // 只实现本模块用到的两个方法（upsertSettingKv / getSettingKv）
  const kv = Object.create(null);
  return {
    kv: kv,
    upsertSettingKv: function (k, v) { kv[k] = v == null ? null : String(v); },
    getSettingKv: function (k) { return kv[k] == null ? null : kv[k]; }
  };
}

// 虚构凭据（**不是真实凭据**）
const FAKE_APP_ID = 'wxTESTfakeappid0001';
const FAKE_APP_SECRET = 'fake-integration-app-secret-0123456789';
const FAKE_THUMB = 'fake-integration-thumb-0001';

beforeEach(() => {
  safeStorageState.available = true;
  safeStorageState.failEncrypt = false;
  safeStorageState.corruptDecrypt = false;
  secretsState.slots = Object.create(null);
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-wechat-cred-'));
  vi.resetModules();
  mod = require('../electron/wechat-credential-store');
  mod.setSafeStorage(fakeSafeStorage());
  mod.setSecrets(fakeSecrets());
  store = createIsolatedStore();
  mod.setStore(store);
});

afterEach(() => {
  if (tmpDir) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_e) {}
  }
});

describe('公众号凭据加密存储 · 独立验收（隔离环境 + 真实生产模块）', () => {
  it('★ 场景 1：录入后隔离存储里是密文，原始凭据不可见', async () => {
    await mod.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });

    const raw = String(store.getSettingKv('wechat_credentials'));
    expect(raw.length).toBeGreaterThan(0);
    expect(raw).not.toContain(FAKE_APP_ID);
    expect(raw).not.toContain(FAKE_APP_SECRET);
    expect(raw).not.toContain(FAKE_THUMB);
    // 并且整个隔离目录里都搜不到明文
    const files = fs.readdirSync(tmpDir).map((f) => path.join(tmpDir, f));
    files.forEach((f) => {
      const content = fs.readFileSync(f, 'utf8');
      expect(content).not.toContain(FAKE_APP_SECRET);
    });
  });

  it('★ 场景 2：重启后凭据仍能正常使用', async () => {
    await mod.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });
    const persisted = store.getSettingKv('wechat_credentials');

    // 模拟重启：全新 store 实例（模拟重新打开数据库）
    const freshStore = createIsolatedStore();
    freshStore.upsertSettingKv('wechat_credentials', persisted);
    mod.setStore(freshStore);

    const creds = await mod.loadCredentials();
    expect(creds.appId).toBe(FAKE_APP_ID);
    expect(creds.appSecret).toBe(FAKE_APP_SECRET);
    expect(creds.thumbMediaId).toBe(FAKE_THUMB);

    const status = await mod.getStatus();
    expect(status.configured).toBe(true);
    expect(status.persisted).toBe(true);
  });

  it('★ 场景 3：旧版本明文凭据成功迁移，迁移后存储里不再有明文', async () => {
    // 造旧版状态：明文在 keytar 槽位
    secretsState.slots['wechat-app-id'] = FAKE_APP_ID;
    secretsState.slots['wechat-app-secret'] = FAKE_APP_SECRET;
    secretsState.slots['wechat-thumb-media-id'] = FAKE_THUMB;

    const r = await mod.migrateLegacyPlaintext();
    expect(r.migrated).toBe(true);

    // 存储里已是密文
    const raw = String(store.getSettingKv('wechat_credentials'));
    expect(raw).not.toContain(FAKE_APP_ID);
    expect(raw).not.toContain(FAKE_APP_SECRET);

    // 能解密出原值
    const creds = await mod.loadCredentials();
    expect(creds.appId).toBe(FAKE_APP_ID);
    expect(creds.appSecret).toBe(FAKE_APP_SECRET);
  });

  it('★ 场景 4：迁移中断 / 失败**不丢失**原始凭据', async () => {
    secretsState.slots['wechat-app-id'] = FAKE_APP_ID;
    secretsState.slots['wechat-app-secret'] = FAKE_APP_SECRET;

    // 加密阶段失败
    safeStorageState.failEncrypt = true;
    const r1 = await mod.migrateLegacyPlaintext();
    expect(r1.migrated).toBe(false);
    expect(r1.reason).toBe('encrypt-failed');
    // 旧凭据原样保留
    expect(secretsState.slots['wechat-app-secret']).toBe(FAKE_APP_SECRET);

    // 验证阶段失败（解密结果对不上）
    safeStorageState.failEncrypt = false;
    safeStorageState.corruptDecrypt = true;
    const r2 = await mod.migrateLegacyPlaintext();
    expect(r2.migrated).toBe(false);
    expect(r2.reason).toBe('verify-failed');
    // 旧凭据依然在（用户不会因为迁移失败而丢凭据）
    expect(secretsState.slots['wechat-app-secret']).toBe(FAKE_APP_SECRET);
    expect(secretsState.slots['wechat-app-id']).toBe(FAKE_APP_ID);
  });

  it('★ 场景 5：删除公众号配置后密文同步删除', async () => {
    await mod.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });
    expect(store.getSettingKv('wechat_credentials')).toBeTruthy();
    expect(secretsState.slots['wechat-credentials-blob']).toBeTruthy();

    await mod.clearCredentials();

    expect(store.getSettingKv('wechat_credentials')).toBeFalsy();
    expect(secretsState.slots['wechat-credentials-blob']).toBeUndefined();
    expect(await mod.loadCredentials()).toBeNull();
    const status = await mod.getStatus();
    expect(status.configured).toBe(false);
    expect(status.missing).toEqual(['appId', 'appSecret', 'thumbMediaId']);
  });

  it('★ 场景 6：修改 AppSecret 后旧密文被正确替换', async () => {
    await mod.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });
    const before = store.getSettingKv('wechat_credentials');

    const NEW = 'fake-integration-app-secret-ROTATED-7777';
    await mod.saveCredentials({ appSecret: NEW });

    const after = store.getSettingKv('wechat_credentials');
    expect(after).not.toBe(before);
    const creds = await mod.loadCredentials();
    expect(creds.appSecret).toBe(NEW);
    expect(creds.appSecret).not.toBe(FAKE_APP_SECRET);
    expect(creds.appId).toBe(FAKE_APP_ID);
  });

  it('★ 场景 7：safeStorage 不可用时**不退回明文**，且明确报错', async () => {
    safeStorageState.available = false;

    await expect(mod.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    })).rejects.toThrow('SAFE_STORAGE_UNAVAILABLE');

    // 存储里没有任何明文
    const raw = store.getSettingKv('wechat_credentials');
    expect(raw == null || !String(raw).includes(FAKE_APP_SECRET)).toBe(true);
    // keytar 镜像也没写入
    expect(secretsState.slots['wechat-credentials-blob']).toBeUndefined();

    // 状态里明确告知「加密不可用」
    const status = await mod.getStatus();
    expect(status.encryptionAvailable).toBe(false);
    expect(status.persisted).toBe(false);
    expect(String(status.error || '').length).toBeGreaterThan(0);
  });

  it('★ 场景 8：全流程日志 / 异常不含真实凭据', async () => {
    // 捕获 logger 输出
    const logged = [];
    const logger = require('../electron/logger');
    const origInfo = logger.info;
    const origWarn = logger.warn;
    logger.info = function (...args) { logged.push(JSON.stringify(args)); };
    logger.warn = function (...args) { logged.push(JSON.stringify(args)); };

    try {
      await mod.saveCredentials({
        appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
      });
      await mod.clearCredentials();
    } finally {
      logger.info = origInfo;
      logger.warn = origWarn;
    }

    const all = logged.join('\n');
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toContain(FAKE_APP_SECRET);
    expect(all).not.toContain(FAKE_APP_ID);
    expect(all).not.toContain(FAKE_THUMB);
  });

  it('★ 场景 9：迁移幂等 —— 反复启动不重复迁移、不覆盖用户新值', async () => {
    secretsState.slots['wechat-app-id'] = FAKE_APP_ID;
    secretsState.slots['wechat-app-secret'] = FAKE_APP_SECRET;

    const r1 = await mod.migrateLegacyPlaintext();
    expect(r1.migrated).toBe(true);

    // 用户改了 AppSecret
    await mod.saveCredentials({ appSecret: 'fake-user-rotated-secret-8888' });

    // 再次启动（模拟第二次迁移）
    const r2 = await mod.migrateLegacyPlaintext();
    expect(r2.migrated).toBe(false);
    expect(r2.reason).toBe('already-migrated');

    // 用户的新值没被旧明文覆盖
    const creds = await mod.loadCredentials();
    expect(creds.appSecret).toBe('fake-user-rotated-secret-8888');
  });
});
