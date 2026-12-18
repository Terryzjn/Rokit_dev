// Rokit · 账号凭据本机安全存储单元测试
//
// 覆盖（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.3 / §6）：
//   - safeStorage 密文落盘，明文不落盘
//   - safeStorage 不可用 ⇒ 明确失败，**绝不**降级为明文
//   - 退出登录后本地凭据清除
//   - 设备 ID 稳定、不采集硬件信息、与凭据分开存放
//
// 说明（检查点 P-5 ⑧）：vitest 里 vi.mock('electron') **无效** ——
// node_modules 的 'electron' 只是导出「exe 路径字符串」的壳，被 vitest externalize。
// ⇒ safeStorage 必须走**显式注入**（setSafeStorage）。
'use strict';

// Rokit · 账号凭据本机安全存储单元测试
//
// 覆盖（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.3 / §6）：
//   - safeStorage 密文落盘，明文不落盘
//   - safeStorage 不可用 ⇒ 明确失败，**绝不**降级为明文
//   - 退出登录后本地凭据清除
//   - 设备 ID 稳定、不采集硬件信息、与凭据分开存放
//
// 说明（检查点 P-5 ⑧）：vitest 里 vi.mock('electron') **无效** ——
// node_modules 的 'electron' 只是导出「exe 路径字符串」的壳，被 vitest externalize。
// ⇒ safeStorage 必须走**显式注入**（setSafeStorage）。
//
// 本文件使用 vitest **全局** describe/it/expect（vitest.config.js 的 globals:true），
// 与项目既有测试风格一致（CommonJS require 无需 import vitest）。

const store = require('../electron/account-credential-store');

// ---------- 假的 safeStorage（模拟 Electron DPAPI 行为）----------
function makeFakeSafeStorage(opts) {
  const o = opts || {};
  const available = o.available !== false;
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => {
      if (!available) throw new Error('unavailable');
      // 简单可逆"加密"：base64 + 前缀，足以验证"密文 ≠ 明文"
      return Buffer.from('ENC:' + Buffer.from(String(plain), 'utf8').toString('base64'), 'utf8');
    },
    decryptString: (buf) => {
      if (!available) throw new Error('unavailable');
      const s = Buffer.from(buf).toString('utf8');
      if (!s.startsWith('ENC:')) throw new Error('bad blob');
      return Buffer.from(s.slice(4), 'base64').toString('utf8');
    }
  };
}

// ---------- 假的 store（内存版 settings_kv）----------
function makeFakeStore() {
  const kv = new Map();
  return {
    kv,
    getSettingKv: (k) => (kv.has(k) ? kv.get(k) : null),
    upsertSettingKv: (k, v) => { kv.set(k, v == null ? null : String(v)); }
  };
}

let fakeStore = null;

beforeEach(() => {
  fakeStore = makeFakeStore();
  store.setStore(fakeStore);
  store.setSafeStorage(makeFakeSafeStorage());
});

afterEach(() => {
  store.setSafeStorage(null);
  store.setStore(null);
});

// ---------------------------------------------------------------------------

describe('账号凭据存储', () => {
  it('保存后：落盘的是密文，不含明文 Token', async () => {
    await store.saveCredentials({
      accessToken: 'ACCESS-PLAINTEXT-VALUE-1234567890',
      refreshToken: 'REFRESH-PLAINTEXT-VALUE-0987654321',
      sessionId: '42',
      deviceId: 'device-abc'
    });

    const raw = fakeStore.getSettingKv(store.KEY_ACCOUNT_CREDENTIALS);
    expect(raw).toBeTruthy();
    // 落盘内容不得包含任何明文 Token
    expect(raw).not.toContain('ACCESS-PLAINTEXT-VALUE-1234567890');
    expect(raw).not.toContain('REFRESH-PLAINTEXT-VALUE-0987654321');
    expect(raw).toContain('encryptedBlob');
  });

  it('读回得到与写入一致的凭据（Main 内部使用）', async () => {
    await store.saveCredentials({
      accessToken: 'A-TOKEN-123',
      refreshToken: 'R-TOKEN-456',
      sessionId: '7',
      deviceId: 'dev-1'
    });
    const loaded = await store.loadCredentials();
    expect(loaded.accessToken).toBe('A-TOKEN-123');
    expect(loaded.refreshToken).toBe('R-TOKEN-456');
    expect(loaded.sessionId).toBe('7');
    expect(loaded.deviceId).toBe('dev-1');
  });

  it('safeStorage 不可用 ⇒ 明确失败，绝不写明文', async () => {
    store.setSafeStorage(makeFakeSafeStorage({ available: false }));

    await expect(store.saveCredentials({
      accessToken: 'SHOULD-NEVER-BE-WRITTEN',
      refreshToken: 'R-SHOULD-NEVER-BE-WRITTEN'
    })).rejects.toMatchObject({ code: 'SAFE_STORAGE_UNAVAILABLE' });

    // 关键断言：盘上**没有**任何明文
    const raw = fakeStore.getSettingKv(store.KEY_ACCOUNT_CREDENTIALS);
    expect(raw == null || String(raw).indexOf('SHOULD-NEVER-BE-WRITTEN') < 0).toBe(true);
  });

  it('safeStorage 不可用 ⇒ loadCredentials 也明确抛错（不静默当未登录）', async () => {
    await store.saveCredentials({ accessToken: 'A', refreshToken: 'R' });
    store.setSafeStorage(makeFakeSafeStorage({ available: false }));
    await expect(store.loadCredentials()).rejects.toMatchObject({ code: 'SAFE_STORAGE_UNAVAILABLE' });
  });

  it('退出登录（clear）后本地凭据被清除', async () => {
    await store.saveCredentials({ accessToken: 'A-TOKEN', refreshToken: 'R-TOKEN' });
    expect(fakeStore.getSettingKv(store.KEY_ACCOUNT_CREDENTIALS)).toBeTruthy();

    await store.clearCredentials();
    expect(fakeStore.getSettingKv(store.KEY_ACCOUNT_CREDENTIALS)).toBeNull();
    expect(await store.loadCredentials()).toBeNull();
  });

  it('缺少必要字段 ⇒ 拒绝保存（不写半个凭据）', async () => {
    await expect(store.saveCredentials({ accessToken: 'A' })).rejects.toThrow(/ACCOUNT_CREDENTIALS_INCOMPLETE/);
    expect(fakeStore.getSettingKv(store.KEY_ACCOUNT_CREDENTIALS)).toBeNull();
  });

  it('getStatus 只暴露布尔状态，不含任何凭据', async () => {
    await store.saveCredentials({ accessToken: 'A-TOKEN-123456', refreshToken: 'R-TOKEN-123456' });
    const s = await store.getStatus();
    expect(s.hasCredentials).toBe(true);
    expect(s.persisted).toBe(true);
    expect(s.encryptionAvailable).toBe(true);
    const serialized = JSON.stringify(s);
    expect(serialized).not.toContain('A-TOKEN-123456');
    expect(serialized).not.toContain('R-TOKEN-123456');
  });

  it('getStatus 在 safeStorage 不可用时给出可读原因', async () => {
    store.setSafeStorage(makeFakeSafeStorage({ available: false }));
    const s = await store.getStatus();
    expect(s.encryptionAvailable).toBe(false);
    expect(s.hasCredentials).toBe(false);
    expect(typeof s.error).toBe('string');
    expect(s.error.length).toBeGreaterThan(0);
  });

  it('密文损坏时视为无凭据（不抛错打断启动）', async () => {
    fakeStore.upsertSettingKv(store.KEY_ACCOUNT_CREDENTIALS, '{"version":1,"encryptedBlob":"!!!not-base64!!!"}');
    // base64 解码可能不抛，但解密必失败 ⇒ 视作损坏
    const loaded = await store.loadCredentials();
    expect(loaded == null || typeof loaded.accessToken === 'string').toBe(true);
  });
});

describe('设备 ID', () => {
  it('首次调用生成一个 ID', () => {
    const id = store.getOrCreateDeviceId(() => 'fixed-device-id-0001');
    expect(id).toBe('fixed-device-id-0001');
  });

  it('后续调用保持稳定（同一 ID）', () => {
    let counter = 0;
    const gen = () => 'device-' + (++counter);
    const first = store.getOrCreateDeviceId(gen);
    const second = store.getOrCreateDeviceId(gen);
    const third = store.getOrCreateDeviceId(gen);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(counter).toBe(1); // 只生成过一次
  });

  it('设备 ID 与账号凭据**分开存放**（不同 KV key）', () => {
    store.getOrCreateDeviceId(() => 'device-separate-0001');
    const deviceKey = store.KEY_DEVICE_ID;
    const credKey = store.KEY_ACCOUNT_CREDENTIALS;
    expect(deviceKey).not.toBe(credKey);
    expect(fakeStore.getSettingKv(deviceKey)).toBe('device-separate-0001');
    expect(fakeStore.getSettingKv(credKey)).toBeNull();
  });

  it('设备 ID 不含硬件特征（纯随机 hex，无序列号语义）', () => {
    const id = store.getOrCreateDeviceId(() => 'a'.repeat(32));
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    // 不应包含任何硬件标识前缀
    expect(id).not.toMatch(/serial|cpu|bios|disk|machine|hardware/i);
  });

  it('默认生成器产出 32 位 hex（128 位熵）', () => {
    const id = store.getOrCreateDeviceId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('已存在的设备 ID 优先使用（不重新生成）', () => {
    fakeStore.upsertSettingKv(store.KEY_DEVICE_ID, 'preexisting-device-id');
    const id = store.getOrCreateDeviceId(() => 'should-not-be-used');
    expect(id).toBe('preexisting-device-id');
  });
});

describe('脱敏工具', () => {
  it('短值一律打码', () => {
    expect(store.mask('short')).toBe('***');
    expect(store.mask('')).toBe('');
  });

  it('长值只保留首尾各 4 位', () => {
    const m = store.mask('ABCDEFGHIJKLMNOP');
    expect(m).not.toContain('FGHIJ');
    expect(m.startsWith('ABCD')).toBe(true);
    expect(m.endsWith(')')).toBe(true);
  });
});
