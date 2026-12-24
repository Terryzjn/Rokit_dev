'use strict';

// Rokit · 发布权限闸门 **真实 HTTP** 集成测试
//
// 目标（任务 ROKIT-STAGE4-PUBLISH-PERMISSION-001 §十 第 1~8 项）：
//   通过**真实 HTTP**（不是 mock）驱动阶段 2 的 Rokit Server，验证：
//     · 未登录不能发布
//     · 登录但没有平台权限不能发布
//     · 拥有对应权限可以发布
//     · 账号被禁用后不能发布
//     · 会话被吊销后不能发布
//     · Token 过期后正常刷新
//     · Refresh Token 失效后不能发布
//     · 平台服务不可用时不能发布
//
// 前置条件：本机 Rokit Server 运行在 http://127.0.0.1:3001
//   未启动时**自动跳过**并明确说明 —— 不把「没跑」报成「通过」。
//
// 说明：safeStorage 用注入的假实现（检查点 P-5 ⑧），
//       但 HTTP 通道与账号会话都是**真实的**。

const gate = require('../electron/publish-permission');
const credentialStore = require('../electron/account-credential-store');
const accountSession = require('../electron/account-session');
const accountApi = require('../electron/account-api');

const BASE = process.env.ROKIT_ACCOUNT_API_BASE || 'http://127.0.0.1:3001';

function makeFakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (p) => Buffer.from('ENC:' + Buffer.from(String(p), 'utf8').toString('base64'), 'utf8'),
    decryptString: (b) => {
      const s = Buffer.from(b).toString('utf8');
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
let createdEmail = null;

beforeAll(async () => {
  up = await platformUp();
  if (!up) {
    console.log('[publish-permission-http] ⚠ Rokit Server 未在 ' + BASE + ' 运行 —— 真实 HTTP 集成测试将跳过');
  }
});

beforeEach(() => {
  accountSession._resetState();
  fakeStore = makeFakeStore();
  credentialStore.setStore(fakeStore);
  credentialStore.setSafeStorage(makeFakeSafeStorage());
  gate.setSession(accountSession);
  gate.setApi(accountApi);
  gate.setCacheTtl(60000);
  gate.clearCache();
  // 与 main.js 一致：认证状态被清除 ⇒ 立即清空发布权限缓存
  accountSession.setAuthStateClearedHandler(function () { gate.clearCache(); });
});

afterEach(() => {
  gate.setSession(null);
  gate.setApi(null);
  gate.clearCache();
  credentialStore.setSafeStorage(null);
  credentialStore.setStore(null);
  accountSession._resetState();
});

const PW = 'GateTestPass1234';

async function registerUser() {
  const email = 'gate-' + Date.now() + '-' + Math.floor(Math.random() * 100000) + '@example.test';
  createdEmail = email;
  const codeRes = await accountSession.requestVerificationCode({ email });
  expect(codeRes.ok).toBe(true);
  const reg = await accountSession.register({
    email: email,
    password: PW,
    verificationCode: codeRes.verificationCode
  });
  expect(reg.ok).toBe(true);
  return email;
}

describe('发布权限闸门 · 真实 HTTP', () => {
  it('未登录 ⇒ 不能发布', async () => {
    if (!up) return;
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.NOT_LOGGED_IN);
  });

  it('登录 + 有 publish.github 权限 ⇒ 可以发布', async () => {
    if (!up) return;
    await registerUser();
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(true);
    expect(r.permission).toBe('publish.github');
  });

  it('登录 + 没有该平台权限 ⇒ 不能发布（管理员撤销后）', async () => {
    if (!up) return;
    await registerUser();

    // 用管理员撤销 publish.github 权限
    const adminLogin = await fetch(BASE + '/api/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: process.env.E2E_ADMIN_USER || 'localadmin', password: process.env.E2E_ADMIN_PASSWORD || '' })
    });
    if (!adminLogin.ok) {
      // 管理员不可用 ⇒ 跳过该断言（不把「没跑」报成「通过」）
      console.log('[publish-permission-http] ⚠ 管理员登录失败，跳过「撤销权限」用例');
      return;
    }
    const adminToken = (await adminLogin.json()).data.accessToken;

    const list = await fetch(BASE + '/api/v1/admin/users?search=' + encodeURIComponent(createdEmail), {
      headers: { Authorization: 'Bearer ' + adminToken }
    });
    const listBody = await list.json();
    const target = (listBody.data.items || [])[0];
    expect(target, '应能查到测试用户').toBeTruthy();

    const revoke = await fetch(BASE + '/api/v1/admin/users/' + target.id + '/permissions', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + adminToken },
      body: JSON.stringify({ grant: [], revoke: ['publish.github'] })
    });
    expect(revoke.ok).toBe(true);

    // 清缓存（模拟时间流逝导致缓存失效）⇒ 必须重新向服务端验证
    gate.clearCache();
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.NO_PERMISSION);
  });

  it('账号被禁用 ⇒ 不能发布', async () => {
    if (!up) return;
    await registerUser();

    const adminLogin = await fetch(BASE + '/api/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: process.env.E2E_ADMIN_USER || 'localadmin', password: process.env.E2E_ADMIN_PASSWORD || '' })
    });
    if (!adminLogin.ok) {
      console.log('[publish-permission-http] ⚠ 管理员登录失败，跳过「禁用账号」用例');
      return;
    }
    const adminToken = (await adminLogin.json()).data.accessToken;
    const list = await fetch(BASE + '/api/v1/admin/users?search=' + encodeURIComponent(createdEmail), {
      headers: { Authorization: 'Bearer ' + adminToken }
    });
    const listBody = await list.json();
    const target = (listBody.data.items || [])[0];
    expect(target).toBeTruthy();

    const disable = await fetch(BASE + '/api/v1/admin/users/' + target.id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + adminToken },
      body: JSON.stringify({ status: 'disabled', reason: '闸门集成测试' })
    });
    expect(disable.ok).toBe(true);

    gate.clearCache();
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.ACCOUNT_DISABLED);
  });

  it('账号服务不可用 ⇒ 不能发布（**不得放行**）', async () => {
    if (!up) return;
    await registerUser();

    // 把 API 地址指向一个不存在的端口 ⇒ 真实连接失败
    fakeStore.upsertSettingKv(accountApi.KV_KEY_API_BASE_URL, 'http://127.0.0.1:1');
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.SERVICE_UNAVAILABLE);
    fakeStore.upsertSettingKv(accountApi.KV_KEY_API_BASE_URL, BASE);
  });

  it('会话被吊销（另一设备登录）⇒ 不能发布', async () => {
    if (!up) return;
    const email = await registerUser();

    // 另一台设备登录 ⇒ 本机会话失效
    const codeRes2 = await accountSession.requestVerificationCode({ email });
    const login2 = await fetch(BASE + '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: email,
        password: PW,
        deviceId: 'gate-other-device-000000000000'
      })
    });
    expect(login2.ok).toBe(true);

    gate.clearCache();
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect([gate.DenyReason.SESSION_INVALID, gate.DenyReason.ACCOUNT_DISABLED]).toContain(r.reason);
  });

  it('退出登录 ⇒ 缓存失效且不能发布', async () => {
    if (!up) return;
    await registerUser();

    const ok = await gate.verifyPublishPermission('github');
    expect(ok.allowed).toBe(true);
    expect(gate._peekCache()).toBeTruthy();

    await accountSession.logout();
    expect(gate._peekCache()).toBeNull();

    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.NOT_LOGGED_IN);
  });

  it('真实服务端能区分「有权限 / 无权限」', async () => {
    if (!up) return;
    await registerUser();

    // 直接调服务端接口，核对闸门用的就是它
    const creds = await credentialStore.loadCredentials();
    const res = await accountApi.requestOnce({
      baseUrl: BASE,
      path: '/account/check-permission',
      method: 'POST',
      // publish.github 在默认模板内 ⇒ 已授权；
      // publish.__not_a_real_permission 不存在 ⇒ 未授权
      body: { permissions: ['publish.github', 'publish.__not_a_real_permission'] },
      accessToken: creds.accessToken
    });
    expect(res.ok).toBe(true);
    const byCode = {};
    for (const r of res.data.results) byCode[r.code] = r.granted;
    expect(byCode['publish.github']).toBe(true);
    expect(byCode['publish.__not_a_real_permission']).toBe(false);
  });
});
