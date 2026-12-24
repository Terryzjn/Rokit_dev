'use strict';

// Rokit · 联网发布权限闸门单元测试
//
// 覆盖（任务 ROKIT-STAGE4-PUBLISH-PERMISSION-001 §九 / §十）：
//   · 未登录不能发布
//   · 登录但没有平台权限不能发布
//   · 有对应权限可以发布
//   · 账号被禁用后不能发布
//   · 会话被吊销后不能发布
//   · Access Token 过期后正常刷新
//   · Refresh Token 失效后不能发布
//   · 平台服务不可用时不能发布（**不得放行**）
//   · 退出登录后缓存失效
//   · 权限撤销后旧缓存不会无限期放行
//   · 未知平台不放行
//
// 说明：safeStorage 用显式注入（检查点 P-5 ⑧）；账号会话与 API 用假实现注入。
'use strict';

const permMap = require('../electron/publish-permission-map');
const gate = require('../electron/publish-permission');

// ---------- 假账号会话 ----------
function makeSession(opts) {
  const o = opts || {};
  return {
    status: o.status || 'signed-in',
    userId: o.userId == null ? 7 : o.userId,
    refreshOk: o.refreshOk !== false,
    refreshCalls: 0,
    getStatusView: function () {
      return {
        status: this.status,
        account: this.status === 'signed-in'
          ? { id: this.userId, email: 'u@e.test', status: 'active', emailVerified: true, createdAt: null, lastLoginAt: null }
          : null,
        sessionId: 's1',
        permissions: [],
        serviceUnavailable: false,
        error: null
      };
    },
    currentBaseUrl: function () { return 'http://127.0.0.1:3001'; },
    refresh: async function () {
      this.refreshCalls++;
      if (!this.refreshOk) return { ok: false, kind: 'session_revoked' };
      this.status = 'signed-in';
      return { ok: true };
    }
  };
}

// ---------- 假账号 API ----------
function makeApi(behaviour) {
  const calls = [];
  return {
    calls: calls,
    DEFAULT_BASE_URL: 'http://127.0.0.1:3001',
    requestOnce: async function (opts) {
      calls.push(opts);
      const b = behaviour || {};
      if (b.networkError) {
        return { ok: false, status: 0, code: 'NETWORK_ERROR', kind: 'network', message: '连不上' };
      }
      if (b.serverError) {
        return { ok: false, status: 500, code: 'INTERNAL_ERROR', kind: 'server', message: '服务端错误' };
      }
      if (b.unauthenticated) {
        return { ok: false, status: 401, code: 'UNAUTHENTICATED', kind: 'unauthenticated', message: '未认证' };
      }
      if (b.accountDisabled) {
        return { ok: false, status: 403, code: 'ACCOUNT_DISABLED', kind: 'account_disabled', message: '账号已禁用' };
      }
      const granted = (b.granted || []).includes(opts.body.permissions[0]);
      return {
        ok: true, status: 200, code: 'OK', kind: '', message: '',
        data: { results: [{ code: opts.body.permissions[0], granted: granted }], granted: granted }
      };
    }
  };
}

let session = null;
let api = null;

beforeEach(() => {
  session = makeSession();
  api = makeApi({ granted: ['publish.github', 'publish.youtube'] });
  gate.setSession(session);
  gate.setApi(api);
  gate.setCacheTtl(60000);
  gate.clearCache();
});

afterEach(() => {
  gate.setSession(null);
  gate.setApi(null);
  gate.clearCache();
});

// ---------------------------------------------------------------------------

describe('平台 → 权限映射', () => {
  it('13 个平台全部有映射', () => {
    const ids = ['github', 'youtube', 'wechat', 'x', 'v2ex', 'juejin', 'facebook',
      'xiaohongshu', 'douyin', 'bili', 'jike', 'zhihu', 'producthunt'];
    for (const id of ids) {
      expect(permMap.permissionForPlatform(id), id + ' 应有权限映射').toBeTruthy();
    }
    expect(ids.length).toBe(13);
  });

  it('权限代码遵循 publish.<platform> 规范', () => {
    for (const id of permMap.allPlatformIds()) {
      const code = permMap.permissionForPlatform(id);
      expect(code.startsWith('publish.')).toBe(true);
    }
  });

  it('公众号映射到 publish.wechat_official', () => {
    expect(permMap.permissionForPlatform('wechat')).toBe('publish.wechat_official');
  });

  it('未知平台返回 null（不放行）', () => {
    expect(permMap.permissionForPlatform('nosuchplatform')).toBeNull();
    expect(permMap.permissionForPlatform('')).toBeNull();
  });

  it('平台 id 大小写不敏感', () => {
    expect(permMap.permissionForPlatform('GitHub')).toBe('publish.github');
  });
});

describe('闸门 · 放行与拒绝', () => {
  it('登录 + 有权限 ⇒ 放行', async () => {
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(true);
    expect(r.permission).toBe('publish.github');
  });

  it('未登录 ⇒ 拒绝', async () => {
    session.status = 'signed-out';
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.NOT_LOGGED_IN);
  });

  it('登录但没有该平台权限 ⇒ 拒绝', async () => {
    const r = await gate.verifyPublishPermission('v2ex');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.NO_PERMISSION);
    expect(r.message).toContain('V2EX');
  });

  it('未知平台 ⇒ 拒绝（绝不放行）', async () => {
    const r = await gate.verifyPublishPermission('nosuchplatform');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.UNKNOWN_PLATFORM);
    // 根本没发请求
    expect(api.calls.length).toBe(0);
  });

  it('账号被禁用 ⇒ 拒绝', async () => {
    api = makeApi({ accountDisabled: true });
    gate.setApi(api);
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.ACCOUNT_DISABLED);
  });

  it('会话失效（服务端 401）⇒ 拒绝', async () => {
    api = makeApi({ unauthenticated: true });
    gate.setApi(api);
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.SESSION_INVALID);
  });

  it('平台服务不可用 ⇒ 拒绝（**不得放行**）', async () => {
    api = makeApi({ networkError: true });
    gate.setApi(api);
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.SERVICE_UNAVAILABLE);
    expect(r.message).toContain('本地功能不受影响');
  });

  it('平台服务 5xx ⇒ 拒绝', async () => {
    api = makeApi({ serverError: true });
    gate.setApi(api);
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.SERVICE_UNAVAILABLE);
  });

  it('闸门自身抛错 ⇒ fail-closed 拒绝', async () => {
    api = makeApi({});
    api.requestOnce = async function () { throw new Error('boom'); };
    gate.setApi(api);
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
  });
});

describe('闸门 · Token 刷新', () => {
  it('Access Token 过期 ⇒ 先刷新再重试，成功则放行', async () => {
    let first = true;
    api.requestOnce = async function (opts) {
      if (first) {
        first = false;
        return { ok: false, status: 401, code: 'SESSION_EXPIRED', kind: 'session_expired', message: '过期' };
      }
      return { ok: true, status: 200, code: 'OK', kind: '', message: '', data: { results: [{ code: opts.body.permissions[0], granted: true }], granted: true } };
    };
    gate.setApi(api);

    const r = await gate.verifyWithRefresh('github');
    expect(r.allowed).toBe(true);
    expect(session.refreshCalls).toBe(1);
  });

  it('Refresh Token 失效 ⇒ 刷新失败 ⇒ 拒绝发布', async () => {
    session.refreshOk = false;
    api.requestOnce = async function () {
      return { ok: false, status: 401, code: 'SESSION_EXPIRED', kind: 'session_expired', message: '过期' };
    };
    gate.setApi(api);

    const r = await gate.verifyWithRefresh('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.SESSION_INVALID);
    expect(session.refreshCalls).toBe(1);
  });
});

describe('闸门 · 权限缓存', () => {
  it('命中缓存 ⇒ 不再发请求', async () => {
    await gate.verifyPublishPermission('github');
    expect(api.calls.length).toBe(1);
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(true);
    expect(api.calls.length).toBe(1); // 没再请求
    expect(r.source).toBe('cache');
  });

  it('skipCache ⇒ 强制重新向服务端验证', async () => {
    await gate.verifyPublishPermission('github');
    expect(api.calls.length).toBe(1);
    await gate.verifyPublishPermission('github', { skipCache: true });
    expect(api.calls.length).toBe(2);
  });

  it('缓存过期 ⇒ 必须重新向服务端验证', async () => {
    gate.setCacheTtl(1);
    await gate.verifyPublishPermission('github');
    expect(api.calls.length).toBe(1);
    // 等过期
    await new Promise((r) => setTimeout(r, 12));
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(true);
    expect(api.calls.length).toBe(2);
  });

  it('权限被撤销后，旧缓存不会无限期放行（缓存到期后重新验证 ⇒ 拒绝）', async () => {
    gate.setCacheTtl(20);
    await gate.verifyPublishPermission('github');
    expect(gate._peekCache()).toBeTruthy();

    // 管理员撤销了 publish.github 权限
    api = makeApi({ granted: [] });
    gate.setApi(api);

    // 缓存还在 ⇒ 命中（这是设计内的短窗口）
    const cached = await gate.verifyPublishPermission('github');
    expect(cached.allowed).toBe(true);

    // 缓存到期后 ⇒ 重新验证 ⇒ 拒绝
    await new Promise((r) => setTimeout(r, 30));
    const after = await gate.verifyPublishPermission('github');
    expect(after.allowed).toBe(false);
    expect(after.reason).toBe(gate.DenyReason.NO_PERMISSION);
  });

  it('验证失败 ⇒ 清空缓存（不沿用旧缓存）', async () => {
    await gate.verifyPublishPermission('github');
    expect(gate._peekCache()).toBeTruthy();
    api = makeApi({ granted: [] });
    gate.setApi(api);
    const r = await gate.verifyPublishPermission('v2ex');
    expect(r.allowed).toBe(false);
    expect(gate._peekCache()).toBeNull(); // 失败即清空
  });

  it('退出登录 ⇒ 缓存立即失效', async () => {
    await gate.verifyPublishPermission('github');
    expect(gate._peekCache()).toBeTruthy();
    gate.clearCache();
    expect(gate._peekCache()).toBeNull();
    // 清缓存后必须重新向服务端验证
    await gate.verifyPublishPermission('github');
    expect(api.calls.length).toBe(2);
  });

  it('换账号后旧缓存不可能命中（缓存带 userId 校验）', async () => {
    await gate.verifyPublishPermission('github');
    expect(gate._peekCache()).toBeTruthy();
    // 换成另一个用户
    session.userId = 999;
    const r = await gate.verifyPublishPermission('github');
    expect(api.calls.length).toBe(2); // 重新验证
    expect(r.allowed).toBe(true);
  });

  it('不同平台的缓存互不串用', async () => {
    await gate.verifyPublishPermission('github');
    await gate.verifyPublishPermission('youtube');
    expect(api.calls.length).toBe(2);
    expect(gate._peekCache().permission).toBe('publish.youtube');
  });
});

describe('闸门 · fail-closed', () => {
  it('未注入会话模块 ⇒ 拒绝', async () => {
    gate.setSession(null);
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.SERVICE_UNAVAILABLE);
  });

  it('未注入 API 模块 ⇒ 拒绝', async () => {
    gate.setApi(null);
    const r = await gate.verifyPublishPermission('github');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(gate.DenyReason.SERVICE_UNAVAILABLE);
  });

  it('未登录状态下不会向服务端发请求', async () => {
    session.status = 'signed-out';
    await gate.verifyPublishPermission('github');
    expect(api.calls.length).toBe(0);
  });
});
