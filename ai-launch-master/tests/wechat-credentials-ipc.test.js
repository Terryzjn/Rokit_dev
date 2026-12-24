'use strict';

// wechat-credentials-ipc 行为测试：fake ipcMain + 注入 stub 依赖。
// 不启动 Electron，不访问 keytar / safeStorage，不写凭据。
// 断言的是「注册后真实调用 handler 的行为」，而非源码字符串。
//
// ★ v1.29（ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001）关键变更：
//   `wechat:credentials-load` 通道已**整体移除** —— 它曾把明文 AppID / AppSecret
//   回传给 Renderer，违反任务 §4.5 / §4.7。Renderer 现在只能：
//     · status —— 查询「是否已配置」
//     · save   —— 提交新凭据
//     · clear  —— 删除凭据

const { registerWechatCredentialsIpc } = require('../electron/wechat-credentials-ipc');

const CHANNELS = [
  'wechat:credentials-status',
  'wechat:credentials-save',
  'wechat:credentials-clear'
];

const SECRET_KEYS = {
  appId: 'wechat-app-id',
  appSecret: 'wechat-app-secret',
  thumbMediaId: 'wechat-thumb-media-id'
};

function createHarness(overrides) {
  overrides = overrides || {};
  const handlers = new Map();
  const registered = [];
  const ipcMain = {
    handle: vi.fn(function (channel, fn) {
      registered.push(channel);
      handlers.set(channel, fn);
    })
  };

  const credentialStore = overrides.credentialStore || fakeCredentialStore();
  const directWechatRead = overrides.directWechatRead || vi.fn(async function () {
    return { appId: '', appSecret: '', thumbMediaId: '' };
  });
  const secretKeys = overrides.secretKeys || SECRET_KEYS;

  registerWechatCredentialsIpc(ipcMain, {
    credentialStore: credentialStore,
    directWechatRead: directWechatRead,
    secretKeys: secretKeys
  });

  return {
    handlers: handlers,
    registered: registered,
    ipcMain: ipcMain,
    credentialStore: credentialStore,
    directWechatRead: directWechatRead,
    secretKeys: secretKeys
  };
}

function handlerOf(handlers, channel) {
  const fn = handlers.get(channel);
  if (!fn) throw new Error('missing handler: ' + channel);
  return fn;
}

function fakeCredentialStore(overrides) {
  overrides = overrides || {};
  const s = {
    getStatus: overrides.getStatus || vi.fn(async function () {
      return {
        hasAppId: false,
        hasAppSecret: false,
        hasThumbMediaId: false,
        missing: ['appId', 'appSecret', 'thumbMediaId'],
        configured: false,
        persisted: false,
        encryptionAvailable: true,
        encryptionBackend: 'Test Backend',
        error: null
      };
    }),
    saveCredentials: overrides.saveCredentials || vi.fn(async function () {
      return { ok: true, persisted: true, encrypted: true, fields: ['appId'] };
    }),
    clearCredentials: overrides.clearCredentials || vi.fn(async function () { return { ok: true }; }),
    encryptionBackendName: overrides.encryptionBackendName || vi.fn(function () { return 'Test Backend'; })
  };
  return s;
}

function fullCreds() {
  return { appId: 'wx1', appSecret: 'sec1', thumbMediaId: 'tm1' };
}

describe('wechat-credentials-ipc · 注册契约', () => {
  it('只注册 3 个目标频道，名称与顺序准确，每个只注册一次', () => {
    const { handlers, registered, ipcMain } = createHarness();

    expect(ipcMain.handle).toHaveBeenCalledTimes(3);
    expect(handlers.size).toBe(3);
    expect(registered).toEqual(CHANNELS);

    CHANNELS.forEach(function (channel) {
      expect(registered.filter(function (c) { return c === channel; })).toHaveLength(1);
    });
  });

  it('★ 不再注册 wechat:credentials-load（明文回传通道已移除）', () => {
    const { handlers, registered } = createHarness();

    expect(registered).not.toContain('wechat:credentials-load');
    expect(handlers.has('wechat:credentials-load')).toBe(false);
  });

  it('不注册其它 wechat / secrets / settings / oauth / works 频道', () => {
    const { registered } = createHarness();

    registered.forEach(function (channel) {
      expect(channel.startsWith('wechat:credentials-')).toBe(true);
    });
    expect(registered).not.toContain('wechat:draft-create');
    expect(registered).not.toContain('wechat:publish');
    expect(registered).not.toContain('wechat:upload-image');
    expect(registered).not.toContain('secrets:status');
    expect(registered).not.toContain('secrets:set-api-key');
    expect(registered).not.toContain('settings:get');
    expect(registered).not.toContain('oauth:start');
    expect(registered).not.toContain('works:list');
  });

  it('不使用 ipcMain 的其它方法（无 removeHandler / on）', () => {
    const { ipcMain } = createHarness();

    expect(ipcMain.removeHandler).toBeUndefined();
    expect(ipcMain.on).toBeUndefined();
  });
});

describe('wechat-credentials-ipc · wechat:credentials-status', () => {
  it('三项凭据齐全时返回 configured:true 且 missing 为空', async () => {
    const credentialStore = fakeCredentialStore({
      getStatus: vi.fn(async function () {
        return {
          hasAppId: true, hasAppSecret: true, hasThumbMediaId: true,
          missing: [], configured: true, persisted: true,
          encryptionAvailable: true, encryptionBackend: 'Windows DPAPI (Electron safeStorage)', error: null
        };
      })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-status');

    const r = await h({});

    expect(credentialStore.getStatus).toHaveBeenCalledTimes(1);
    expect(r).toEqual({
      hasAppId: true,
      hasAppSecret: true,
      hasThumbMediaId: true,
      missing: [],
      configured: true,
      persisted: true,
      encryptionAvailable: true,
      encryptionBackend: 'Windows DPAPI (Electron safeStorage)',
      error: null
    });
  });

  it('缺失字段进入 missing，且顺序为 appId → appSecret → thumbMediaId', async () => {
    const { handlers } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-status');

    const r = await h({});

    expect(r.missing).toEqual(['appId', 'appSecret', 'thumbMediaId']);
    expect(r.hasAppId).toBe(false);
    expect(r.hasAppSecret).toBe(false);
    expect(r.hasThumbMediaId).toBe(false);
    expect(r.configured).toBe(false);
  });

  it('部分缺失时 missing 只含缺失项且保持既定顺序', async () => {
    const credentialStore = fakeCredentialStore({
      getStatus: vi.fn(async function () {
        return {
          hasAppId: true, hasAppSecret: false, hasThumbMediaId: false,
          missing: ['appSecret', 'thumbMediaId'], configured: false, persisted: true,
          encryptionAvailable: true, encryptionBackend: 'Test Backend', error: null
        };
      })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-status');

    const r = await h({});

    expect(r.missing).toEqual(['appSecret', 'thumbMediaId']);
    expect(r.hasAppId).toBe(true);
    expect(r.configured).toBe(false);
  });

  it('configured 等价于 missing.length === 0', async () => {
    const credentialStore = fakeCredentialStore({
      getStatus: vi.fn(async function () {
        return {
          hasAppId: true, hasAppSecret: true, hasThumbMediaId: false,
          missing: ['thumbMediaId'], configured: false, persisted: true,
          encryptionAvailable: true, encryptionBackend: 'Test Backend', error: null
        };
      })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-status');

    const r = await h({});

    expect(r.configured).toBe(r.missing.length === 0);
    expect(r.configured).toBe(false);
  });

  it('persisted 忠实反映加密存储状态', async () => {
    const credentialStore = fakeCredentialStore({
      getStatus: vi.fn(async function () {
        return {
          hasAppId: true, hasAppSecret: true, hasThumbMediaId: true,
          missing: [], configured: true, persisted: false,
          encryptionAvailable: true, encryptionBackend: 'Test Backend', error: null
        };
      })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-status');

    const r = await h({});

    expect(r.persisted).toBe(false);
  });

  it('★ safeStorage 不可用时返回 encryptionAvailable:false + 明确 error（不假装已保护）', async () => {
    const credentialStore = fakeCredentialStore({
      getStatus: vi.fn(async function () {
        return {
          hasAppId: false, hasAppSecret: false, hasThumbMediaId: false,
          missing: ['appId', 'appSecret', 'thumbMediaId'], configured: false, persisted: false,
          encryptionAvailable: false,
          encryptionBackend: 'Linux libsecret/kwallet (Electron safeStorage)',
          error: '当前 Linux 环境的系统密钥服务不可用（未安装 GNOME libsecret / kwallet）。'
        };
      })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-status');

    const r = await h({});

    expect(r.encryptionAvailable).toBe(false);
    expect(r.persisted).toBe(false);
    expect(String(r.error || '')).toContain('不可用');
  });

  it('★ status 返回值**不含**任何真实凭据字段', async () => {
    const credentialStore = fakeCredentialStore({
      getStatus: vi.fn(async function () {
        return {
          hasAppId: true, hasAppSecret: true, hasThumbMediaId: true,
          missing: [], configured: true, persisted: true,
          encryptionAvailable: true, encryptionBackend: 'Test Backend', error: null
        };
      })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-status');

    const r = await h({});
    const keys = Object.keys(r).sort();

    // 绝不允许出现 appId / appSecret / thumbMediaId 这类**值**字段
    expect(keys).not.toContain('appId');
    expect(keys).not.toContain('appSecret');
    expect(keys).not.toContain('thumbMediaId');
    expect(keys).not.toContain('credentials');
    expect(keys).toEqual([
      'configured', 'encryptionAvailable', 'encryptionBackend', 'error',
      'hasAppId', 'hasAppSecret', 'hasThumbMediaId', 'missing', 'persisted'
    ]);
  });

  it('★ status 不调用 directWechatRead（不把明文读进 IPC 层）', async () => {
    const { handlers, directWechatRead } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-status');

    await h({});

    expect(directWechatRead).not.toHaveBeenCalled();
  });
});

describe('wechat-credentials-ipc · wechat:credentials-save', () => {
  it('把非空字段交给 credentialStore.saveCredentials', async () => {
    const { handlers, credentialStore } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-save');

    const r = await h({}, { appId: 'wx1', appSecret: 'sec1', thumbMediaId: 'tm1' });

    expect(credentialStore.saveCredentials).toHaveBeenCalledTimes(1);
    expect(credentialStore.saveCredentials).toHaveBeenCalledWith({
      appId: 'wx1', appSecret: 'sec1', thumbMediaId: 'tm1'
    });
    expect(r.ok).toBe(true);
    expect(r.persisted).toBe(true);
    expect(r.encrypted).toBe(true);
    expect(r.changed).toBe(true);
  });

  it('空字符串字段不提交（留空 = 保留原值）', async () => {
    const { handlers, credentialStore } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-save');

    await h({}, { appId: 'wx1', appSecret: '', thumbMediaId: '' });

    expect(credentialStore.saveCredentials).toHaveBeenCalledTimes(1);
    expect(credentialStore.saveCredentials).toHaveBeenCalledWith({ appId: 'wx1' });
  });

  it('值按原逻辑做字符串化与 trim', async () => {
    const { handlers, credentialStore } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-save');

    await h({}, { appId: '  wx1  ', appSecret: 12345, thumbMediaId: '\ttm1\n' });

    expect(credentialStore.saveCredentials).toHaveBeenCalledWith({
      appId: 'wx1', appSecret: '12345', thumbMediaId: 'tm1'
    });
  });

  it('空白串 trim 后为空 → 不提交', async () => {
    const { handlers, credentialStore } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-save');

    await h({}, { appId: '   ', appSecret: 'sec1', thumbMediaId: '' });

    expect(credentialStore.saveCredentials).toHaveBeenCalledWith({ appSecret: 'sec1' });
  });

  it('★ 没有任何字段被修改时不写盘（幂等）', async () => {
    const { handlers, credentialStore } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-save');

    const r = await h({}, { appId: '', appSecret: '', thumbMediaId: '' });

    expect(credentialStore.saveCredentials).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(false);
  });

  it('values 为 undefined 时归一为空对象且不写盘', async () => {
    const { handlers, credentialStore } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-save');

    const r = await h({}, undefined);

    expect(credentialStore.saveCredentials).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(false);
  });

  it('values 为 null 时归一为空对象且不写盘', async () => {
    const { handlers, credentialStore } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-save');

    const r = await h({}, null);

    expect(credentialStore.saveCredentials).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
  });

  it('★ safeStorage 不可用时 saveCredentials 抛错 ⇒ handler 拒绝（不返回成功）', async () => {
    const credentialStore = fakeCredentialStore({
      saveCredentials: vi.fn(async function () {
        const e = new Error('SAFE_STORAGE_UNAVAILABLE: 当前系统的系统级加密服务不可用，无法安全保存公众号凭据。');
        e.code = 'SAFE_STORAGE_UNAVAILABLE';
        throw e;
      })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-save');

    await expect(h({}, { appSecret: 'sec1' })).rejects.toThrow('SAFE_STORAGE_UNAVAILABLE');
  });

  it('save 抛错时 handler 返回 rejected Promise（异常不被吞掉）', async () => {
    const credentialStore = fakeCredentialStore({
      saveCredentials: vi.fn(async function () { throw new Error('save-fail'); })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-save');

    await expect(h({}, { appId: 'wx1' })).rejects.toThrow('save-fail');
  });

  it('save 不调用 directWechatRead', async () => {
    const { handlers, directWechatRead } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-save');

    await h({}, { appId: 'wx1' });

    expect(directWechatRead).not.toHaveBeenCalled();
  });
});

describe('wechat-credentials-ipc · wechat:credentials-clear', () => {
  it('调用 credentialStore.clearCredentials 并返回 { ok:true }', async () => {
    const { handlers, credentialStore } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-clear');

    const r = await h({});

    expect(credentialStore.clearCredentials).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ ok: true });
  });

  it('不调用 directWechatRead 与 saveCredentials', async () => {
    const { handlers, directWechatRead, credentialStore } = createHarness();
    const h = handlerOf(handlers, 'wechat:credentials-clear');

    await h({});

    expect(directWechatRead).not.toHaveBeenCalled();
    expect(credentialStore.saveCredentials).not.toHaveBeenCalled();
  });

  it('clearCredentials 抛错时 handler 返回 rejected Promise', async () => {
    const credentialStore = fakeCredentialStore({
      clearCredentials: vi.fn(async function () { throw new Error('delete-fail'); })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-clear');

    await expect(h({})).rejects.toThrow('delete-fail');
  });
});

describe('wechat-credentials-ipc · 依赖调用时机与异步语义', () => {
  it('3 个 handler 全部返回 Promise 且声明为 async', () => {
    const { handlers } = createHarness();

    handlers.forEach(function (fn) {
      expect(fn.constructor.name).toBe('AsyncFunction');
      const r = fn({}, {});
      expect(r).toBeInstanceOf(Promise);
      return r.catch(function () {});
    });
  });

  it('getStatus 抛错时 handler 返回 rejected Promise（异常不被吞掉）', async () => {
    const credentialStore = fakeCredentialStore({
      getStatus: vi.fn(async function () { throw new Error('status-fail'); })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });
    const h = handlerOf(handlers, 'wechat:credentials-status');

    await expect(h({})).rejects.toThrow('status-fail');
  });

  it('★ 没有任何 handler 会把真实凭据放进返回值', async () => {
    const credentialStore = fakeCredentialStore({
      getStatus: vi.fn(async function () {
        return {
          hasAppId: true, hasAppSecret: true, hasThumbMediaId: true,
          missing: [], configured: true, persisted: true,
          encryptionAvailable: true, encryptionBackend: 'Test Backend', error: null
        };
      })
    });
    const { handlers } = createHarness({ credentialStore: credentialStore });

    const results = [];
    results.push(await handlerOf(handlers, 'wechat:credentials-status')({}));
    results.push(await handlerOf(handlers, 'wechat:credentials-save')({}, { appId: 'wx1', appSecret: 'sec1' }));
    results.push(await handlerOf(handlers, 'wechat:credentials-clear')({}));

    results.forEach(function (r) {
      const serialized = JSON.stringify(r);
      expect(serialized).not.toContain('sec1');
      expect(serialized).not.toContain('wx1');
    });
  });
});
