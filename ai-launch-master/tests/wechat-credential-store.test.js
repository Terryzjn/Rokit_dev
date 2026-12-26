'use strict';

// wechat-credential-store 行为测试
// 目标（任务 ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001 §八）：
//   1. 新录入 AppID / AppSecret 后，**落盘的是密文**，看不到原始凭据
//   2. 重启后凭据仍可解密使用
//   3. 旧版本明文凭据可成功迁移
//   4. 迁移中断 / 失败**不会丢失**原始凭据
//   5. safeStorage 不可用时**不会退回明文**
//   6. 删除公众号配置后密文同步删除
//   7. 日志 / 异常输出不含真实凭据
//
// ★ 全程使用**虚构**测试凭据（wxTEST... / test-secret-...），绝不写入真实 AppSecret。
// ★ 用**隔离的内存 store**（不碰真实 SQLite），密文用**假 safeStorage**（可逆 XOR）
//   —— 这样断言的是「生产代码路径」，又不依赖真实 OS 加密。

const path = require('path');

// ---------- 假 safeStorage（可逆 XOR，仅测试用）----------
// 刻意实现成「加密后与原文不同」+「Base64 后不含明文」，以验证「落盘无明文」。
//
// ★ 为什么用**注入**而不是 vi.mock('electron')：
//   node_modules 里的 'electron' 包只是个导出「exe 路径字符串」的壳，
//   被 vitest externalize ⇒ vi.mock('electron') 拦不住 ⇒ safeStorage 永远 undefined。
//   故生产模块暴露 setSafeStorage() 显式注入（与项目既有 DI 风格一致：
//   setStore / deps.secrets / deps.directWechatRead）。
const SAFE_MARK = 'SAFE:';
function fakeEncryptStringAsync(plain) {
  const s = String(plain);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    out += String.fromCharCode(s.charCodeAt(i) ^ 0x5a);
  }
  return Buffer.from(SAFE_MARK + out, 'utf8');
}
function fakeDecryptStringAsync(buf) {
  const s = Buffer.from(buf).toString('utf8');
  if (s.indexOf(SAFE_MARK) !== 0) throw new Error('bad ciphertext');
  const body = s.slice(SAFE_MARK.length);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    out += String.fromCharCode(body.charCodeAt(i) ^ 0x5a);
  }
  return out;
}

// safeStorage 能力开关（测试里可切换）
const safeStorageState = { available: true, failEncrypt: false, corruptDecrypt: false };

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: function () { return safeStorageState.available; },
    // ★ 与真实 Electron 36 一致：**同步** encryptString / decryptString
    encryptString: function (p) {
      if (safeStorageState.failEncrypt) throw new Error('encrypt boom');
      return fakeEncryptStringAsync(p);
    },
    decryptString: function (b) {
      if (safeStorageState.corruptDecrypt) return 'CORRUPTED';
      return fakeDecryptStringAsync(b);
    }
  };
}

// ---------- 假 secrets（keytar 镜像 / 旧明文槽位）----------
// 通过 setSecrets() 注入（不用 vi.mock，避免相对路径解析差异）。
const secretsState = { slots: Object.create(null), failSet: false, failGet: false, failDelete: false };

function fakeSecrets() {
  return {
    setSecret: async function (account, value) {
      if (secretsState.failSet) throw new Error('keytar set failed');
      secretsState.slots[account] = String(value);
      return true;
    },
    getSecret: async function (account) {
      if (secretsState.failGet) throw new Error('keytar get failed');
      const v = secretsState.slots[account];
      return v == null ? null : String(v);
    },
    deleteSecret: async function (account) {
      if (secretsState.failDelete) throw new Error('keytar delete failed');
      delete secretsState.slots[account];
      return true;
    }
  };
}

// ---------- 假 store（内存版 settings_kv）----------
function createFakeStore() {
  const kv = Object.create(null);
  return {
    kv: kv,
    upsertSettingKv: function (k, v) { kv[k] = v == null ? null : String(v); },
    getSettingKv: function (k) { return kv[k] == null ? null : kv[k]; }
  };
}

// 每次测试前重新加载模块（拿到新的 mock 绑定）
let store;
let wechatCredentialStore;

beforeEach(async () => {
  safeStorageState.available = true;
  safeStorageState.failEncrypt = false;
  safeStorageState.corruptDecrypt = false;
  secretsState.slots = Object.create(null);
  secretsState.failSet = false;
  secretsState.failGet = false;
  secretsState.failDelete = false;
  vi.resetModules();
  wechatCredentialStore = require('../electron/wechat-credential-store');
  // 注入假 safeStorage + 假 secrets（生产环境由 Electron / keytar 提供）
  wechatCredentialStore.setSafeStorage(fakeSafeStorage());
  wechatCredentialStore.setSecrets(fakeSecrets());
  store = createFakeStore();
  wechatCredentialStore.setStore(store);
});

// 虚构凭据（**不是真实凭据**）
const FAKE_APP_ID = 'wxTESTfakeappid0001';
const FAKE_APP_SECRET = 'fake-test-app-secret-0123456789abcdef';
const FAKE_THUMB = 'fake-thumb-media-id-0001';

describe('wechat-credential-store · 加密写入与读取', () => {
  it('★ 保存后落盘的是密文 —— 看不到原始 AppID / AppSecret', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });

    const raw = store.getSettingKv('wechat_credentials');
    expect(raw).toBeTruthy();
    const serialized = String(raw);
    // 原始凭据**不得**出现在落盘内容里
    expect(serialized).not.toContain(FAKE_APP_ID);
    expect(serialized).not.toContain(FAKE_APP_SECRET);
    expect(serialized).not.toContain(FAKE_THUMB);
    // 应当是 base64 密文 blob
    expect(serialized).toContain('encryptedBlob');
  });

  it('★ 解密后能拿回原始凭据（供 Main 内部使用）', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });

    const creds = await wechatCredentialStore.loadCredentials();

    expect(creds.appId).toBe(FAKE_APP_ID);
    expect(creds.appSecret).toBe(FAKE_APP_SECRET);
    expect(creds.thumbMediaId).toBe(FAKE_THUMB);
  });

  it('★ 重启（重新 new 一个 store 实例 + 重新 require 模块）后凭据仍可用', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });

    // 模拟重启：保留磁盘内容，重置模块缓存
    const persisted = store.getSettingKv('wechat_credentials');
    vi.resetModules();
    const fresh = require('../electron/wechat-credential-store');
    fresh.setSafeStorage(fakeSafeStorage());
    fresh.setSecrets(fakeSecrets());
    const freshStore = createFakeStore();
    freshStore.upsertSettingKv('wechat_credentials', persisted);
    fresh.setStore(freshStore);

    const creds = await fresh.loadCredentials();
    expect(creds.appId).toBe(FAKE_APP_ID);
    expect(creds.appSecret).toBe(FAKE_APP_SECRET);
  });

  it('★ 修改 AppSecret 后旧密文被正确替换', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });
    const firstBlob = store.getSettingKv('wechat_credentials');

    const NEW_SECRET = 'fake-test-app-secret-NEWVALUE-9999';
    await wechatCredentialStore.saveCredentials({ appSecret: NEW_SECRET });

    const secondBlob = store.getSettingKv('wechat_credentials');
    expect(secondBlob).not.toBe(firstBlob); // 密文确实被替换了

    const creds = await wechatCredentialStore.loadCredentials();
    expect(creds.appSecret).toBe(NEW_SECRET);
    expect(creds.appSecret).not.toBe(FAKE_APP_SECRET);
    // 未修改的字段保持不变
    expect(creds.appId).toBe(FAKE_APP_ID);
    expect(creds.thumbMediaId).toBe(FAKE_THUMB);
  });

  it('★ 空字段 = 保留原值（Renderer 不回填，保存空值不得清空凭据）', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });

    await wechatCredentialStore.saveCredentials({ appId: '', appSecret: '', thumbMediaId: '' });

    const creds = await wechatCredentialStore.loadCredentials();
    expect(creds.appId).toBe(FAKE_APP_ID);
    expect(creds.appSecret).toBe(FAKE_APP_SECRET);
    expect(creds.thumbMediaId).toBe(FAKE_THUMB);
  });

  it('★ 密文同时镜像到 keytar（镜像里也只有密文，无明文）', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });

    const mirrored = secretsState.slots['wechat-credentials-blob'];
    expect(mirrored).toBeTruthy();
    expect(String(mirrored)).not.toContain(FAKE_APP_ID);
    expect(String(mirrored)).not.toContain(FAKE_APP_SECRET);
  });
});

describe('wechat-credential-store · 状态查询（Renderer 可见，不含真实值）', () => {
  it('未配置时返回 configured:false 且 missing 三项齐全', async () => {
    const s = await wechatCredentialStore.getStatus();
    expect(s.configured).toBe(false);
    expect(s.missing).toEqual(['appId', 'appSecret', 'thumbMediaId']);
    expect(s.persisted).toBe(false);
  });

  it('配置齐全后返回 configured:true / persisted:true', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });

    const s = await wechatCredentialStore.getStatus();
    expect(s.configured).toBe(true);
    expect(s.missing).toEqual([]);
    expect(s.persisted).toBe(true);
    expect(s.hasAppId).toBe(true);
    expect(s.hasAppSecret).toBe(true);
    expect(s.hasThumbMediaId).toBe(true);
  });

  it('★ getStatus 返回值不含任何真实凭据字段', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });

    const s = await wechatCredentialStore.getStatus();
    const serialized = JSON.stringify(s);
    expect(serialized).not.toContain(FAKE_APP_ID);
    expect(serialized).not.toContain(FAKE_APP_SECRET);
    expect(Object.keys(s)).not.toContain('appId');
    expect(Object.keys(s)).not.toContain('appSecret');
  });

  it('报告当前平台的加密后端（不含凭据）', () => {
    const backend = wechatCredentialStore.encryptionBackendName();
    expect(typeof backend).toBe('string');
    expect(backend.length).toBeGreaterThan(0);
    expect(backend).toContain('safeStorage');
  });

  it('★ 兼容 Electron 36 的 safeStorage 真实 API（同步 encryptString / decryptString）', async () => {
    // Electron 36.9.5 的 safeStorage **只有**同步方法，没有 encryptStringAsync / decryptStringAsync。
    // 本测试用与 Electron 36 完全一致的 API 形状驱动生产代码路径。
    const electron36Shape = {
      isEncryptionAvailable: () => true,
      encryptString: (p) => {
        let out = '';
        for (let i = 0; i < p.length; i++) out += String.fromCharCode(p.charCodeAt(i) ^ 0x33);
        return Buffer.from('E36:' + out, 'utf8');
      },
      decryptString: (b) => {
        const s = Buffer.from(b).toString('utf8');
        const body = s.slice('E36:'.length);
        let out = '';
        for (let i = 0; i < body.length; i++) out += String.fromCharCode(body.charCodeAt(i) ^ 0x33);
        return out;
      }
    };
    wechatCredentialStore.setSafeStorage(electron36Shape);

    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });
    const creds = await wechatCredentialStore.loadCredentials();

    expect(creds.appId).toBe(FAKE_APP_ID);
    expect(creds.appSecret).toBe(FAKE_APP_SECRET);
    expect(creds.thumbMediaId).toBe(FAKE_THUMB);
  });

  it('★ 若 safeStorage 缺少任何加密方法 ⇒ 明确报错（不静默明文）', async () => {
    wechatCredentialStore.setSafeStorage({
      isEncryptionAvailable: () => true
      // 既没有 encryptString 也没有 encryptStringAsync
    });

    await expect(wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    })).rejects.toThrow('SAFE_STORAGE_UNSUPPORTED');
  });
});

describe('wechat-credential-store · safeStorage 不可用时的行为（任务 §六）', () => {
  it('★ isEncryptionAvailable 忠实反映底层能力', () => {
    expect(wechatCredentialStore.isEncryptionAvailable()).toBe(true);
    safeStorageState.available = false;
    expect(wechatCredentialStore.isEncryptionAvailable()).toBe(false);
  });

  it('★ 保存时 safeStorage 不可用 ⇒ 抛错，且**不写明文到磁盘**', async () => {
    safeStorageState.available = false;

    await expect(wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    })).rejects.toThrow('SAFE_STORAGE_UNAVAILABLE');

    // 磁盘上不能有任何明文
    const raw = store.getSettingKv('wechat_credentials');
    expect(raw == null || !String(raw).includes(FAKE_APP_SECRET)).toBe(true);
    expect(raw == null || !String(raw).includes(FAKE_APP_ID)).toBe(true);
  });

  it('★ safeStorage 不可用时 getStatus 明确告知「无法安全保存」', async () => {
    safeStorageState.available = false;

    const s = await wechatCredentialStore.getStatus();
    expect(s.encryptionAvailable).toBe(false);
    expect(s.persisted).toBe(false);
    expect(String(s.error || '').length).toBeGreaterThan(0);
  });

  it('★ safeStorage 不可用时迁移不执行，且旧明文原样保留', async () => {
    // 造一个旧版明文槽位
    secretsState.slots['wechat-app-id'] = FAKE_APP_ID;
    secretsState.slots['wechat-app-secret'] = FAKE_APP_SECRET;
    safeStorageState.available = false;

    const r = await wechatCredentialStore.migrateLegacyPlaintext();

    expect(r.migrated).toBe(false);
    expect(r.reason).toBe('safe-storage-unavailable');
    // 旧数据没被动过
    expect(secretsState.slots['wechat-app-secret']).toBe(FAKE_APP_SECRET);
    // 也没有把明文写到 settings_kv
    const raw = store.getSettingKv('wechat_credentials');
    expect(raw == null || !String(raw).includes(FAKE_APP_SECRET)).toBe(true);
  });
});

describe('wechat-credential-store · 旧明文迁移（任务 §五）', () => {
  function seedLegacyPlaintext() {
    secretsState.slots['wechat-app-id'] = FAKE_APP_ID;
    secretsState.slots['wechat-app-secret'] = FAKE_APP_SECRET;
    secretsState.slots['wechat-thumb-media-id'] = FAKE_THUMB;
  }

  it('★ 旧版明文凭据能成功迁移成密文', async () => {
    seedLegacyPlaintext();

    const r = await wechatCredentialStore.migrateLegacyPlaintext();
    expect(r.migrated).toBe(true);
    expect(r.reason).toBe('migrated-from-keytar-plaintext');
    expect(r.fields.sort()).toEqual(['appId', 'appSecret', 'thumbMediaId']);

    // 落盘是密文
    const raw = String(store.getSettingKv('wechat_credentials'));
    expect(raw).not.toContain(FAKE_APP_ID);
    expect(raw).not.toContain(FAKE_APP_SECRET);

    // 能正常解密出原值
    const creds = await wechatCredentialStore.loadCredentials();
    expect(creds.appId).toBe(FAKE_APP_ID);
    expect(creds.appSecret).toBe(FAKE_APP_SECRET);
    expect(creds.thumbMediaId).toBe(FAKE_THUMB);
  });

  it('★ 迁移**幂等** —— 第二次运行不重复迁移、不覆盖用户新改的凭据', async () => {
    seedLegacyPlaintext();
    await wechatCredentialStore.migrateLegacyPlaintext();

    // 用户随后改了 AppSecret
    await wechatCredentialStore.saveCredentials({ appSecret: 'fake-second-secret-value' });

    const r2 = await wechatCredentialStore.migrateLegacyPlaintext();
    expect(r2.migrated).toBe(false);
    expect(r2.reason).toBe('already-migrated');

    // 用户的新值没被旧明文覆盖
    const creds = await wechatCredentialStore.loadCredentials();
    expect(creds.appSecret).toBe('fake-second-secret-value');
  });

  it('★ 迁移失败（验证不通过）时**不删除旧明文**，且不假装成功', async () => {
    seedLegacyPlaintext();
    // 让解密在**验证阶段**失败：加密成功，但解密回来的内容与原值对不上
    safeStorageState.corruptDecrypt = true;

    const r = await wechatCredentialStore.migrateLegacyPlaintext();

    expect(r.migrated).toBe(false);
    expect(r.reason).toBe('verify-failed');
    // 旧明文**原样保留** —— 用户凭据没丢
    expect(secretsState.slots['wechat-app-secret']).toBe(FAKE_APP_SECRET);
    expect(secretsState.slots['wechat-app-id']).toBe(FAKE_APP_ID);
  });

  it('★ 迁移时加密直接失败 ⇒ 不写盘、旧明文保留、报告 encrypt-failed', async () => {
    seedLegacyPlaintext();
    safeStorageState.failEncrypt = true;

    const r = await wechatCredentialStore.migrateLegacyPlaintext();

    expect(r.migrated).toBe(false);
    expect(r.reason).toBe('encrypt-failed');
    expect(store.getSettingKv('wechat_credentials')).toBeFalsy();
    expect(secretsState.slots['wechat-app-secret']).toBe(FAKE_APP_SECRET);
  });

  it('★ 迁移成功后**旧 keytar 槽位按用户决策保留**（不删除）', async () => {
    seedLegacyPlaintext();

    await wechatCredentialStore.migrateLegacyPlaintext();

    // 旧槽位仍在（用户选择保留）
    expect(secretsState.slots['wechat-app-id']).toBe(FAKE_APP_ID);
    expect(secretsState.slots['wechat-app-secret']).toBe(FAKE_APP_SECRET);
  });

  it('没有旧明文时迁移返回 no-plaintext-credentials（幂等无害）', async () => {
    const r = await wechatCredentialStore.migrateLegacyPlaintext();
    expect(r.migrated).toBe(false);
    expect(r.reason).toBe('no-plaintext-credentials');
  });
});

describe('wechat-credential-store · 清除（任务 §4.9）', () => {
  it('★ 清除后主存密文被删除', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });
    expect(store.getSettingKv('wechat_credentials')).toBeTruthy();

    await wechatCredentialStore.clearCredentials();

    expect(store.getSettingKv('wechat_credentials')).toBeFalsy();
    const creds = await wechatCredentialStore.loadCredentials();
    expect(creds).toBeNull();
  });

  it('★ 清除后 keytar 镜像被删除', async () => {
    await wechatCredentialStore.saveCredentials({
      appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
    });
    expect(secretsState.slots['wechat-credentials-blob']).toBeTruthy();

    await wechatCredentialStore.clearCredentials();

    expect(secretsState.slots['wechat-credentials-blob']).toBeUndefined();
  });

  it('★ 清除后旧版明文槽位也被删除（不留明文副本）', async () => {
    secretsState.slots['wechat-app-id'] = FAKE_APP_ID;
    secretsState.slots['wechat-app-secret'] = FAKE_APP_SECRET;
    secretsState.slots['wechat-thumb-media-id'] = FAKE_THUMB;

    await wechatCredentialStore.clearCredentials();

    expect(secretsState.slots['wechat-app-secret']).toBeUndefined();
    expect(secretsState.slots['wechat-app-id']).toBeUndefined();
    expect(secretsState.slots['wechat-thumb-media-id']).toBeUndefined();
  });
});

describe('wechat-credential-store · 日志与错误脱敏（任务 §4.8）', () => {
  it('mask 不泄露短凭据，长凭据只留前后 4 位', () => {
    const m = wechatCredentialStore.mask(FAKE_APP_SECRET);
    expect(m).not.toContain(FAKE_APP_SECRET);
    expect(m).toContain('***');
    expect(m).not.toContain('fake-test');
    // 长度 ≤ 8 一律 ***
    expect(wechatCredentialStore.mask('short')).toBe('***');
    expect(wechatCredentialStore.mask('')).toBe('');
  });

  it('★ 保存时的错误信息不含真实凭据', async () => {
    safeStorageState.available = false;
    let err = null;
    try {
      await wechatCredentialStore.saveCredentials({
        appId: FAKE_APP_ID, appSecret: FAKE_APP_SECRET, thumbMediaId: FAKE_THUMB
      });
    } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(String(err.message)).not.toContain(FAKE_APP_ID);
    expect(String(err.message)).not.toContain(FAKE_APP_SECRET);
    expect(err.code).toBe('SAFE_STORAGE_UNAVAILABLE');
  });
});
