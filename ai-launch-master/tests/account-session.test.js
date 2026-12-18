'use strict';

// Rokit · 账号会话管理单元测试
//
// 覆盖（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.2 / §3.3 / §5 / §6）：
//   - 登录成功后令牌落盘（密文），状态为已登录
//   - **Token 刷新 single-flight**：并发调用只触发一次刷新
//     （平台的 Refresh Token 是轮换的，重复刷新会被判定为重放并吊销会话链）
//   - Access Token 过期 ⇒ 自动刷新后重试一次
//   - Refresh Token 失效 / 会话被吊销 ⇒ 清除本地凭据并转为未登录
//   - 平台不可达 ⇒ **不清除**本地凭据（不把用户登出）
//   - 退出登录 ⇒ 本地凭据清除
//   - 状态视图不含任何 Token
//
// 说明：fetch 通过注入假实现驱动（本模块用全局 fetch，故用 vi.stubGlobal 风格的
// 直接替换），safeStorage 通过 setSafeStorage 显式注入（检查点 P-5 ⑧）。

const session = require('../electron/account-session');
const credentialStore = require('../electron/account-credential-store');

// ---------- 假 safeStorage ----------
function makeFakeSafeStorage(available) {
  const ok = available !== false;
  return {
    isEncryptionAvailable: () => ok,
    encryptString: (plain) => {
      if (!ok) throw new Error('unavailable');
      return Buffer.from('ENC:' + Buffer.from(String(plain), 'utf8').toString('base64'), 'utf8');
    },
    decryptString: (buf) => {
      if (!ok) throw new Error('unavailable');
      const s = Buffer.from(buf).toString('utf8');
      if (!s.startsWith('ENC:')) throw new Error('bad blob');
      return Buffer.from(s.slice(4), 'base64').toString('utf8');
    }
  };
}

// ---------- 假 store ----------
function makeFakeStore() {
  const kv = new Map();
  return {
    kv,
    getSettingKv: (k) => (kv.has(k) ? kv.get(k) : null),
    upsertSettingKv: (k, v) => { kv.set(k, v == null ? null : String(v)); }
  };
}

// ---------- 假 fetch 路由器 ----------
function makeFetchRouter(routes) {
  const calls = [];
  const impl = async (url, opts) => {
    const u = String(url);
    const method = (opts && opts.method) || 'GET';
    calls.push({ url: u, method: method, body: opts && opts.body ? JSON.parse(opts.body) : null, headers: opts && opts.headers });
    // 依次匹配路由：'POST /auth/login' 等
    const key = method + ' ' + u.replace(/^https?:\/\/[^/]+/, '').replace('/api/v1', '');
    const handler = routes[key];
    if (!handler) {
      return { status: 404, json: async () => ({ success: false, code: 'NOT_FOUND', message: 'no route ' + key }) };
    }
    const r = await handler(calls[calls.length - 1]);
    return {
      status: r.status,
      json: async () => (r.payload !== undefined ? r.payload : { success: true, data: r.data })
    };
  };
  impl.calls = calls;
  return impl;
}

let fakeStore = null;
let originalFetch = null;

beforeEach(() => {
  session._resetState();
  fakeStore = makeFakeStore();
  credentialStore.setStore(fakeStore);
  credentialStore.setSafeStorage(makeFakeSafeStorage());
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  credentialStore.setSafeStorage(null);
  credentialStore.setStore(null);
  session._resetState();
});

const OK_ACCOUNT = {
  id: 1, email: 'user@example.test', status: 'active', emailVerified: true, createdAt: '2026-01-01T00:00:00.000Z'
};

function tokenBundle(n) {
  return {
    accessToken: 'ACCESS-' + n,
    refreshToken: 'REFRESH-' + n,
    sessionId: 'sid-' + n,
    deviceId: 'device-1',
    account: OK_ACCOUNT,
    expiresIn: 900
  };
}

describe('账号会话 · 登录 / 注册', () => {
  it('登录成功后状态为已登录，账号信息可见', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });

    const res = await session.login({ email: 'user@example.test', password: 'Pass1234' });
    expect(res.ok).toBe(true);

    const view = session.getStatusView();
    expect(view.status).toBe('signed-in');
    expect(view.account.email).toBe('user@example.test');
    expect(view.sessionId).toBe('sid-1');
  });

  it('登录请求携带设备 ID（服务端单设备登录的依据）', async () => {
    const fetchImpl = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    globalThis.fetch = fetchImpl;

    await session.login({ email: 'user@example.test', password: 'Pass1234' });
    const loginCall = fetchImpl.calls.find((c) => c.url.includes('/auth/login'));
    expect(loginCall.body.deviceId).toBeTruthy();
    expect(loginCall.body.deviceId.length).toBeGreaterThanOrEqual(16);
  });

  it('密码错误 ⇒ 失败且不改变登录状态', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({
        status: 401,
        payload: { success: false, code: 'INVALID_CREDENTIALS', message: '邮箱或密码不正确' }
      })
    });

    const res = await session.login({ email: 'user@example.test', password: 'Wrong1234' });
    expect(res.ok).toBe(false);
    expect(res.kind).toBe('invalid_credentials');
    expect(session.getStatusView().status).toBe('signed-out');
  });

  it('safeStorage 不可用 ⇒ 登录明确失败，且不写明文凭据', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    credentialStore.setSafeStorage(makeFakeSafeStorage(false));

    const res = await session.login({ email: 'user@example.test', password: 'Pass1234' });
    expect(res.ok).toBe(false);
    // 盘上不得出现明文 Token
    const raw = fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS);
    expect(raw == null || String(raw).indexOf('ACCESS-1') < 0).toBe(true);
    expect(session.getStatusView().status).toBe('signed-out');
  });

  it('状态视图**不含任何 Token**', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });
    const serialized = JSON.stringify(session.getStatusView());
    expect(serialized).not.toContain('ACCESS-1');
    expect(serialized).not.toContain('REFRESH-1');
  });

  it('注册流程透传服务端返回的验证码（仅本机模拟通道）', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/verification-code': () => ({ status: 200, data: { expiresIn: 600, verificationCode: '123456' } })
    });
    const res = await session.requestVerificationCode({ email: 'user@example.test' });
    expect(res.ok).toBe(true);
    expect(res.verificationCode).toBe('123456');
    expect(res.expiresIn).toBe(600);
  });
});

describe('账号会话 · Token 刷新 single-flight', () => {
  it('并发刷新只触发**一次** /auth/refresh 请求', async () => {
    // 先登录
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });

    // 换成带计数器的路由
    let refreshCount = 0;
    globalThis.fetch = makeFetchRouter({
      'POST /auth/refresh': async () => {
        refreshCount++;
        await new Promise((r) => setTimeout(r, 5));
        return { status: 200, data: { accessToken: 'ACCESS-2', refreshToken: 'REFRESH-2', sessionId: 'sid-1', deviceId: 'device-1' } };
      }
    });

    // 5 个并发刷新
    const results = await Promise.all([
      session.refresh(), session.refresh(), session.refresh(),
      session.refresh(), session.refresh()
    ]);

    expect(refreshCount).toBe(1);
    for (const r of results) expect(r.ok).toBe(true);
  });

  it('刷新成功后新 Token 已落盘，旧 Token 被替换', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });

    globalThis.fetch = makeFetchRouter({
      'POST /auth/refresh': () => ({
        status: 200,
        data: { accessToken: 'ACCESS-2', refreshToken: 'REFRESH-2', sessionId: 'sid-1', deviceId: 'device-1' }
      })
    });
    await session.refresh();

    const loaded = await credentialStore.loadCredentials();
    expect(loaded.accessToken).toBe('ACCESS-2');
    expect(loaded.refreshToken).toBe('REFRESH-2');
  });
});

describe('账号会话 · 会话失效处理', () => {
  it('Refresh Token 失效 ⇒ 清除本地凭据 + 转为未登录', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });

    globalThis.fetch = makeFetchRouter({
      'POST /auth/refresh': () => ({
        status: 401,
        payload: { success: false, code: 'SESSION_REVOKED', message: '刷新令牌已被使用，会话已失效，请重新登录' }
      })
    });

    const res = await session.refresh();
    expect(res.ok).toBe(false);
    expect(session.getStatusView().status).toBe('session-invalid');
    expect(fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS)).toBeNull();
  });

  it('服务端判定旧设备会话失效 ⇒ 同上（清除并提示重新登录）', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });

    globalThis.fetch = makeFetchRouter({
      'GET /account/session': () => ({
        status: 401,
        payload: { success: false, code: 'SESSION_REVOKED', message: '会话已失效，请重新登录' }
      })
    });

    const res = await session.restoreSession();
    expect(res.ok).toBe(false);
    expect(res.signedIn).toBe(false);
    expect(session.getStatusView().status).toBe('session-invalid');
    expect(fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS)).toBeNull();
  });

  it('账号被禁用 ⇒ 状态标记为 session-invalid 且清除凭据', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });

    globalThis.fetch = makeFetchRouter({
      'GET /account/session': () => ({
        status: 403,
        payload: { success: false, code: 'ACCOUNT_DISABLED', message: '账号已被禁用，请联系管理员' }
      })
    });

    await session.restoreSession();
    expect(session.getStatusView().status).toBe('session-invalid');
    expect(fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS)).toBeNull();
  });

  it('平台不可达 ⇒ **保留**本地凭据，不把用户登出', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });

    globalThis.fetch = async () => { throw new Error('ECONNREFUSED'); };

    const res = await session.restoreSession();
    expect(res.signedIn).toBe(true);
    expect(res.serviceUnavailable).toBe(true);
    // 关键：本地凭据仍在
    expect(fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS)).toBeTruthy();
    expect(session.getStatusView().serviceUnavailable).toBe(true);
  });
});

describe('账号会话 · 带认证请求', () => {
  it('Access Token 过期 ⇒ 自动刷新并重试一次', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });

    let sessionCalls = 0;
    let refreshCalls = 0;
    globalThis.fetch = makeFetchRouter({
      'GET /account/session': () => {
        sessionCalls++;
        if (sessionCalls === 1) {
          return { status: 401, payload: { success: false, code: 'SESSION_EXPIRED', message: '访问令牌已过期' } };
        }
        return { status: 200, data: { account: OK_ACCOUNT, session: { id: 'sid-1', status: 'active' } } };
      },
      'POST /auth/refresh': () => {
        refreshCalls++;
        return { status: 200, data: { accessToken: 'ACCESS-2', refreshToken: 'REFRESH-2', sessionId: 'sid-1', deviceId: 'device-1' } };
      }
    });

    const res = await session.authenticatedRequest('/account/session');
    expect(res.ok).toBe(true);
    expect(refreshCalls).toBe(1);
    expect(sessionCalls).toBe(2); // 第一次 401，刷新后重试一次
  });

  it('无本地凭据 ⇒ 返回需要登录，而不是崩溃', async () => {
    const res = await session.authenticatedRequest('/account/session');
    expect(res.ok).toBe(false);
    expect(res.kind).toBe('unauthenticated');
  });
});

describe('账号会话 · 退出登录', () => {
  it('退出后本地凭据清除，状态为未登录', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });
    expect(fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS)).toBeTruthy();

    globalThis.fetch = makeFetchRouter({
      'POST /auth/logout': () => ({ status: 200, data: { loggedOut: true } })
    });

    const res = await session.logout();
    expect(res.ok).toBe(true);
    expect(fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS)).toBeNull();
    expect(session.getStatusView().status).toBe('signed-out');
    expect(session.getStatusView().account).toBeNull();
  });

  it('服务端不可达时退出 ⇒ 仍然清除本地凭据', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });

    globalThis.fetch = async () => { throw new Error('ECONNREFUSED'); };

    const res = await session.logout();
    expect(res.ok).toBe(true);
    expect(fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS)).toBeNull();
    expect(session.getStatusView().status).toBe('signed-out');
  });
});

describe('账号会话 · 启动恢复', () => {
  it('无本地凭据 ⇒ 未登录，不报错', async () => {
    const res = await session.restoreSession();
    expect(res.ok).toBe(true);
    expect(res.signedIn).toBe(false);
    expect(session.getStatusView().status).toBe('signed-out');
  });

  it('有本地凭据且会话有效 ⇒ 恢复为已登录', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });
    session._resetState();

    globalThis.fetch = makeFetchRouter({
      'GET /account/session': () => ({
        status: 200,
        data: { account: OK_ACCOUNT, session: { id: 'sid-1', status: 'active' } }
      }),
      'GET /account/permissions': () => ({ status: 200, data: { permissions: ['work.create'] } })
    });

    const res = await session.restoreSession();
    expect(res.signedIn).toBe(true);
    expect(session.getStatusView().account.email).toBe('user@example.test');
    expect(session.getStatusView().permissions).toContain('work.create');
  });

  it('Access Token 过期 ⇒ 用 Refresh Token 刷新一次后恢复', async () => {
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });
    session._resetState();

    let refreshCalls = 0;
    globalThis.fetch = makeFetchRouter({
      'GET /account/session': () => ({
        status: 401,
        payload: { success: false, code: 'SESSION_EXPIRED', message: '访问令牌已过期' }
      }),
      'POST /auth/refresh': () => {
        refreshCalls++;
        return { status: 200, data: { accessToken: 'ACCESS-2', refreshToken: 'REFRESH-2', sessionId: 'sid-1', deviceId: 'device-1' } };
      },
      'GET /account/permissions': () => ({ status: 200, data: { permissions: [] } })
    });

    const res = await session.restoreSession();
    expect(res.signedIn).toBe(true);
    expect(refreshCalls).toBe(1);
  });
});

describe('账号会话 · 状态推送', () => {
  it('登录 / 退出 / 会话失效都会触发状态回调', async () => {
    let pushed = 0;
    session.onStatusChange(() => { pushed++; });

    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) }),
      'POST /auth/logout': () => ({ status: 200, data: { loggedOut: true } })
    });

    await session.login({ email: 'user@example.test', password: 'Pass1234' });
    expect(pushed).toBeGreaterThan(0);
    const afterLogin = pushed;

    await session.logout();
    expect(pushed).toBeGreaterThan(afterLogin);
  });

  it('推送给 Renderer 的内容不含 Token', async () => {
    let view = null;
    session.onStatusChange((v) => { view = v; });
    globalThis.fetch = makeFetchRouter({
      'POST /auth/login': () => ({ status: 200, data: tokenBundle(1) })
    });
    await session.login({ email: 'user@example.test', password: 'Pass1234' });
    expect(view).toBeTruthy();
    const s = JSON.stringify(view);
    expect(s).not.toContain('ACCESS-1');
    expect(s).not.toContain('REFRESH-1');
  });
});
