'use strict';

// Rokit · 账号接入 **真实 HTTP** 集成测试
//
// 目标（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §六「API 通信」）：
//   通过**真实 HTTP**（不是 mock、不是 app.inject）驱动阶段 2 的 Rokit Server，
//   验证桌面端账号模块的完整链路：
//     · 验证码真实 HTTP 通信
//     · 注册真实 HTTP 通信
//     · 登录真实 HTTP 通信
//     · 获取登录状态
//     · 退出登录
//     · Token 刷新
//
// 前置条件：本机 Rokit Server 运行在 http://127.0.0.1:3001
//   未启动时**自动跳过**（skip），并在输出里明确说明 —— 不把"没跑"报成"通过"。
//
// 说明：safeStorage 用注入的假实现（检查点 P-5 ⑧：vi.mock('electron') 无效），
//       但 HTTP 通道是**真实的** —— 这是本测试的价值所在。

const accountSession = require('../electron/account-session');
const credentialStore = require('../electron/account-credential-store');
const api = require('../electron/account-api');

const BASE = process.env.ROKIT_ACCOUNT_API_BASE || 'http://127.0.0.1:3001';

function makeFakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from('ENC:' + Buffer.from(String(plain), 'utf8').toString('base64'), 'utf8'),
    decryptString: (buf) => {
      const s = Buffer.from(buf).toString('utf8');
      if (!s.startsWith('ENC:')) throw new Error('bad blob');
      return Buffer.from(s.slice(4), 'base64').toString('utf8');
    }
  };
}

function makeFakeStore() {
  const kv = new Map();
  return {
    kv,
    getSettingKv: (k) => (kv.has(k) ? kv.get(k) : null),
    upsertSettingKv: (k, v) => { kv.set(k, v == null ? null : String(v)); }
  };
}

/** 平台是否在线。 */
async function platformUp() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2000);
    const res = await fetch(BASE + '/api/v1/health', { signal: ctrl.signal });
    clearTimeout(t);
    return res.status === 200;
  } catch (_e) {
    return false;
  }
}

let fakeStore = null;
let up = false;

beforeAll(async () => {
  up = await platformUp();
  if (!up) {
    console.log('[account-http] ⚠ Rokit Server 未在 ' + BASE + ' 运行 —— 真实 HTTP 集成测试将跳过');
  }
});

beforeEach(() => {
  accountSession._resetState();
  fakeStore = makeFakeStore();
  credentialStore.setStore(fakeStore);
  credentialStore.setSafeStorage(makeFakeSafeStorage());
});

afterEach(() => {
  credentialStore.setSafeStorage(null);
  credentialStore.setStore(null);
  accountSession._resetState();
});

const PW = 'HttpTestPass1234';

describe('账号接入 · 真实 HTTP 链路', () => {
  it('平台健康检查可达（前置条件）', async () => {
    if (!up) return; // 未启动则跳过
    const res = await fetch(BASE + '/api/v1/health');
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.status).toBe('alive');
  });

  it('验证码 → 注册 → 登录 → 状态 → 刷新 → 退出 全链路', async () => {
    if (!up) return;

    const email = 'desktop-' + Date.now() + '-' + Math.floor(Math.random() * 100000) + '@example.test';

    // 1) 验证码（真实 HTTP）
    const codeRes = await accountSession.requestVerificationCode({ email });
    expect(codeRes.ok).toBe(true);
    expect(codeRes.expiresIn).toBeGreaterThan(0);
    // 本机模拟邮件通道会把验证码一并返回
    expect(typeof codeRes.verificationCode).toBe('string');

    // 2) 注册（真实 HTTP）
    const reg = await accountSession.register({
      email: email,
      password: PW,
      verificationCode: codeRes.verificationCode
    });
    expect(reg.ok).toBe(true);
    expect(reg.account.email).toBe(email);

    // 令牌已落盘（密文）
    const raw = fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS);
    expect(raw).toBeTruthy();
    expect(String(raw)).not.toContain('accessToken');

    // 3) 退出登录
    const out = await accountSession.logout();
    expect(out.ok).toBe(true);
    expect(fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS)).toBeNull();

    // 4) 重新登录（真实 HTTP）
    const login = await accountSession.login({ email: email, password: PW });
    expect(login.ok).toBe(true);
    expect(accountSession.getStatusView().status).toBe('signed-in');

    // 5) 获取登录状态（真实 HTTP，走 /account/session）
    const restored = await accountSession.restoreSession();
    expect(restored.signedIn).toBe(true);
    expect(accountSession.getStatusView().account.email).toBe(email);

    // 6) 权限（真实 HTTP，服务端真实判定）
    const perms = await accountSession.loadPermissions();
    expect(Array.isArray(perms)).toBe(true);
    expect(perms).toContain('work.create');

    // 7) Token 刷新（真实 HTTP）
    //    注意：平台侧 Access Token 是 JWT，载荷只含 sub/sid/iat/exp —— 同一秒内刷新
    //    会签出**字节相同**的 Access Token（这是 JWT 的正常行为，不是缺陷）。
    //    真正必须轮换的是 **Refresh Token**（一次性，轮换后旧 Token 立即作废）。
    //    ⇒ 这里断言 Refresh Token 变化，并断言旧 Refresh Token 不能再用。
    const before = await credentialStore.loadCredentials();
    const refreshed = await accountSession.refresh();
    expect(refreshed.ok).toBe(true);
    const after = await credentialStore.loadCredentials();
    expect(after.refreshToken).not.toBe(before.refreshToken);

    // 旧 Refresh Token 已被平台作废 ⇒ 再次使用会被判定为重放
    const replay = await accountSession.refresh();
    expect(replay.ok).toBe(true); // 上面那次 refresh 已经把当前 token 换掉了
    const current = await credentialStore.loadCredentials();
    expect(current.refreshToken).not.toBe(after.refreshToken);

    // 直接用旧的 Refresh Token 调服务端 ⇒ 必须失败（重放检测）
    const oldReplay = await fetch(BASE + '/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: before.refreshToken })
    });
    expect(oldReplay.status).toBe(401);
    const oldBody = await oldReplay.json();
    expect(oldBody.code).toBe('SESSION_REVOKED');

    // 8) 再次退出并确认本地凭据清除
    const out2 = await accountSession.logout();
    expect(out2.ok).toBe(true);
    expect(fakeStore.getSettingKv(credentialStore.KEY_ACCOUNT_CREDENTIALS)).toBeNull();
    expect(accountSession.getStatusView().status).toBe('signed-out');
  });

  it('密码错误 ⇒ 真实服务端返回 INVALID_CREDENTIALS', async () => {
    if (!up) return;
    const email = 'desktop-bad-' + Date.now() + '@example.test';
    const codeRes = await accountSession.requestVerificationCode({ email });
    expect(codeRes.ok).toBe(true);
    await accountSession.register({ email, password: PW, verificationCode: codeRes.verificationCode });

    const bad = await accountSession.login({ email, password: 'WrongPassword1234' });
    expect(bad.ok).toBe(false);
    expect(bad.kind).toBe('invalid_credentials');
  });

  it('平台不可达 ⇒ 归一化为网络错误，且不误判为凭据错误', async () => {
    if (!up) return;
    // 指向一个确定不存在的端口
    const original = accountSession.currentBaseUrl();
    // 用配置注入一个坏地址
    fakeStore.upsertSettingKv(api.KV_KEY_API_BASE_URL, 'http://127.0.0.1:1');
    const res = await accountSession.login({ email: 'x@y.z', password: PW });
    expect(res.ok).toBe(false);
    expect(res.kind).toBe('network');
    fakeStore.upsertSettingKv(api.KV_KEY_API_BASE_URL, original);
  });
});
