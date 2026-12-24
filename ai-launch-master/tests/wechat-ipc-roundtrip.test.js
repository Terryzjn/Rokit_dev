// Rokit · 微信公众号凭据 IPC 端到端往返测试（不依赖 UI / 浏览器）
//
// ★ v1.29（ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001）重写说明：
//   旧版本测试**在测试文件里重新实现了一遍** save/load/status 的逻辑（而不是驱动生产代码），
//   因此：
//     ① 它验证的是「测试自己的复制品」，不是生产实现；
//     ② 它把 `wechat:credentials-load`（明文回传通道）当作正常行为来断言。
//   新版本改为**直接驱动真实生产模块**：
//     · electron/wechat-credential-store.js（safeStorage 加密主存 + keytar 镜像）
//     · electron/wechat-credentials-ipc.js（IPC 注册）
//   并**新增**安全断言：Renderer 侧拿不到明文、落盘只有密文。
//
//   通过 Module._load 注入 mock keytar，与 secrets.test.js 同一套机制。
//
// 该测试是「数据链路」的程序化验收：
//   前端表单值 → IPC handler（真实）→ safeStorage 加密 → 落盘 → 解密 → status

'use strict';

const Module = require('module');

// 在 require secrets.js 之前，注入 mock keytar，避免落到真实原生模块
function injectMockKeytar(store) {
  const mockKeytar = {
    setPassword: async (svc, account, value) => { store[svc + '|' + account] = value; },
    getPassword: async (svc, account) => (store[svc + '|' + account] == null ? null : store[svc + '|' + account]),
    deletePassword: async (svc, account) => { delete store[svc + '|' + account]; }
  };
  const origLoad = Module._load;
  Module._load = function (req, parent, ...rest) {
    if (req === 'keytar') return mockKeytar;
    return origLoad.call(this, req, parent, ...rest);
  };
  return function restore() { Module._load = origLoad; };
}

// ---------- 假 safeStorage（与真实 Electron 36 一致：同步 API）----------
const SAFE_MARK = 'SAFE:';
function fakeEncrypt(p) {
  let out = '';
  for (let i = 0; i < p.length; i++) out += String.fromCharCode(p.charCodeAt(i) ^ 0x5a);
  return Buffer.from(SAFE_MARK + out, 'utf8');
}
function fakeDecrypt(b) {
  const s = Buffer.from(b).toString('utf8');
  if (s.indexOf(SAFE_MARK) !== 0) throw new Error('bad ciphertext');
  const body = s.slice(SAFE_MARK.length);
  let out = '';
  for (let i = 0; i < body.length; i++) out += String.fromCharCode(body.charCodeAt(i) ^ 0x5a);
  return out;
}
const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (p) => fakeEncrypt(String(p)),
  decryptString: (b) => fakeDecrypt(b)
};

// 隔离的 settings_kv（不碰真实 SQLite）
function createFakeStore() {
  const kv = Object.create(null);
  return {
    kv: kv,
    upsertSettingKv: function (k, v) { kv[k] = v == null ? null : String(v); },
    getSettingKv: function (k) { return kv[k] == null ? null : kv[k]; }
  };
}

describe('wechat · 凭据 IPC 端到端往返（真实生产模块）', () => {
  let store;              // mock keytar 的底层存储
  let restore;
  let secrets;
  let credentialStore;    // 生产模块
  let handlers;           // IPC handler 表
  let kvStore;            // 隔离的 settings_kv

  const WECHAT_SECRET_KEYS = {
    appId: 'wechat-app-id',
    appSecret: 'wechat-app-secret',
    thumbMediaId: 'wechat-thumb-media-id'
  };

  beforeEach(() => {
    store = Object.create(null);
    restore = injectMockKeytar(store);
    delete require.cache[require.resolve('../electron/secrets')];
    secrets = require('../electron/secrets');
    secrets._cache.apiKey = null;
    secrets._cache.githubPat = null;

    delete require.cache[require.resolve('../electron/wechat-credential-store')];
    credentialStore = require('../electron/wechat-credential-store');
    credentialStore.setSafeStorage(fakeSafeStorage);
    kvStore = createFakeStore();
    credentialStore.setStore(kvStore);

    // 注册真实 IPC handler
    delete require.cache[require.resolve('../electron/wechat-credentials-ipc')];
    const { registerWechatCredentialsIpc } = require('../electron/wechat-credentials-ipc');
    handlers = new Map();
    const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
    registerWechatCredentialsIpc(ipcMain, {
      credentialStore: credentialStore,
      // Main 内部读取路径（模拟 main.js 的 _directWechatRead）
      directWechatRead: async () => {
        const c = await credentialStore.loadCredentials();
        return {
          appId: (c && c.appId) || '',
          appSecret: (c && c.appSecret) || '',
          thumbMediaId: (c && c.thumbMediaId) || ''
        };
      },
      secretKeys: WECHAT_SECRET_KEYS
    });
  });

  afterEach(() => { if (restore) restore(); });

  function h(ch) {
    const fn = handlers.get(ch);
    if (!fn) throw new Error('missing handler: ' + ch);
    return fn;
  }

  it('save 三个非空字段 → Main 内部直读应原样拿到（且落盘是密文）', async () => {
    const sRes = await h('wechat:credentials-save')({}, {
      appId: 'wx-test-id-001',
      appSecret: 'a'.repeat(32),
      thumbMediaId: 'thumb-9X9'
    });
    expect(sRes.ok).toBe(true);
    expect(sRes.persisted).toBe(true);
    expect(sRes.encrypted).toBe(true);

    // Main 内部直读（解密）—— 这是**唯一**能拿到明文的路径
    const direct = await handlers.get('wechat:credentials-save') && (await (async () => {
      const c = await credentialStore.loadCredentials();
      return { appId: c.appId, appSecret: c.appSecret, thumbMediaId: c.thumbMediaId };
    })());
    expect(direct.appId).toBe('wx-test-id-001');
    expect(direct.appSecret).toBe('a'.repeat(32));
    expect(direct.thumbMediaId).toBe('thumb-9X9');

    // 但落盘**只有密文**
    const raw = String(kvStore.getSettingKv('wechat_credentials'));
    expect(raw).not.toContain('wx-test-id-001');
    expect(raw).not.toContain('a'.repeat(32));
  });

  it('三个字段都有 → status 应配置完整', async () => {
    await h('wechat:credentials-save')({}, { appId: 'wx', appSecret: 's', thumbMediaId: 'th' });
    const st = await h('wechat:credentials-status')({});
    expect(st.hasAppId).toBe(true);
    expect(st.hasAppSecret).toBe(true);
    expect(st.hasThumbMediaId).toBe(true);
    expect(st.configured).toBe(true);
    expect(st.missing).toEqual([]);
  });

  it('缺 appId → status 应只指出 appId 缺失', async () => {
    await h('wechat:credentials-save')({}, { appSecret: 's', thumbMediaId: 'th' });
    const st = await h('wechat:credentials-status')({});
    expect(st.hasAppId).toBe(false);
    expect(st.hasAppSecret).toBe(true);
    expect(st.hasThumbMediaId).toBe(true);
    expect(st.configured).toBe(false);
    expect(st.missing).toEqual(['appId']);
  });

  it('只填一个字段 → status 应只列出另两个', async () => {
    await h('wechat:credentials-save')({}, { appId: 'wx' });
    const st = await h('wechat:credentials-status')({});
    expect(st.configured).toBe(false);
    expect(st.missing.slice().sort()).toEqual(['appSecret', 'thumbMediaId']);
  });

  it('save 全空字符串 → 不应误删已有凭据（与 UI 行为一致：留空=保留）', async () => {
    await h('wechat:credentials-save')({}, { appId: 'wx', appSecret: 's', thumbMediaId: 'th' });
    let st = await h('wechat:credentials-status')({});
    expect(st.configured).toBe(true);
    // 全空提交：留空=保留原值
    await h('wechat:credentials-save')({}, { appId: '', appSecret: '', thumbMediaId: '' });
    st = await h('wechat:credentials-status')({});
    expect(st.configured).toBe(true); // 之前已填的值应保留
  });

  it('clear 后再 save → 直读应只有新写入的值', async () => {
    await h('wechat:credentials-save')({}, { appId: 'old', appSecret: 'olds', thumbMediaId: 'oldt' });
    await h('wechat:credentials-clear')({});
    let st = await h('wechat:credentials-status')({});
    expect(st.configured).toBe(false);
    await h('wechat:credentials-save')({}, { appId: 'new', appSecret: 'news', thumbMediaId: 'newt' });
    const c = await credentialStore.loadCredentials();
    expect(c.appId).toBe('new');
    expect(c.appSecret).toBe('news');
    expect(c.thumbMediaId).toBe('newt');
  });

  it('完整链路：mock 表单值 → IPC save → 加密落盘 → 解密 → status 完整', async () => {
    const formValue = {
      appId: 'wx-direct-test',
      appSecret: 'secret-32-chars-aaaaaaaaaaaaaaaaaa',
      thumbMediaId: 'thumb-direct-test'
    };
    await h('wechat:credentials-save')({}, formValue);
    const c = await credentialStore.loadCredentials();
    expect(c.appId).toBe(formValue.appId);
    expect(c.appSecret).toBe(formValue.appSecret);
    expect(c.thumbMediaId).toBe(formValue.thumbMediaId);
    const st = await h('wechat:credentials-status')({});
    expect(st.configured).toBe(true);
  });

  it('保存只改一个字段不应影响其他字段（只传 appId）', async () => {
    await h('wechat:credentials-save')({}, { appId: 'orig', appSecret: 'origs', thumbMediaId: 'origt' });
    await h('wechat:credentials-save')({}, { appId: 'new' });
    const c = await credentialStore.loadCredentials();
    expect(c.appId).toBe('new');
    expect(c.appSecret).toBe('origs');
    expect(c.thumbMediaId).toBe('origt');
  });

  // ---------- 新增：安全边界断言 ----------

  it('★ IPC 不返回明文凭据（status 只给布尔值）', async () => {
    await h('wechat:credentials-save')({}, { appId: 'wx-secret-probe', appSecret: 'top-secret-value', thumbMediaId: 'th' });
    const st = await h('wechat:credentials-status')({});
    const serialized = JSON.stringify(st);
    expect(serialized).not.toContain('wx-secret-probe');
    expect(serialized).not.toContain('top-secret-value');
    expect(Object.keys(st)).not.toContain('appId');
    expect(Object.keys(st)).not.toContain('appSecret');
  });

  it('★ 不存在明文回传通道（credentials-load 已移除）', () => {
    expect(handlers.has('wechat:credentials-load')).toBe(false);
  });

  it('★ keytar 镜像里也只有密文', async () => {
    await h('wechat:credentials-save')({}, { appId: 'wx-mirror', appSecret: 'mirror-secret', thumbMediaId: 'th' });
    const mirrored = store['Rokit|wechat-credentials-blob'];
    expect(mirrored).toBeTruthy();
    expect(String(mirrored)).not.toContain('wx-mirror');
    expect(String(mirrored)).not.toContain('mirror-secret');
  });

  it('★ clear 后密文同步删除（不留明文副本）', async () => {
    await h('wechat:credentials-save')({}, { appId: 'wx', appSecret: 's', thumbMediaId: 'th' });
    expect(kvStore.getSettingKv('wechat_credentials')).toBeTruthy();
    await h('wechat:credentials-clear')({});
    expect(kvStore.getSettingKv('wechat_credentials')).toBeFalsy();
    expect(store['Rokit|wechat-credentials-blob']).toBeUndefined();
  });
});
