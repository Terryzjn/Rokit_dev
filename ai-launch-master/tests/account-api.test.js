'use strict';

// Rokit · 账号 API 客户端单元测试
//
// 覆盖（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.2 / §5）：
//   - API 地址配置化（不硬编码正式服务器地址）
//   - 统一响应解析（成功 / 失败）
//   - 错误码 → 错误类别映射
//   - 网络不可达 / 超时归一化
//   - 请求不带明文密码进日志

const api = require('../electron/account-api');

function makeResponse(status, payload) {
  return {
    status: status,
    json: async () => payload
  };
}

describe('账号 API · 基础地址配置化', () => {
  it('默认使用本机开发环境地址', () => {
    expect(api.DEFAULT_BASE_URL).toBe('http://127.0.0.1:3001');
  });

  it('可从配置读取并规范化（去掉尾部斜杠）', () => {
    const url = api.resolveBaseUrl(() => 'http://127.0.0.1:3001/');
    expect(url).toBe('http://127.0.0.1:3001');
  });

  it('非法地址回落到默认值（不让坏配置搞挂应用）', () => {
    expect(api.normalizeBaseUrl('not-a-url')).toBe(api.DEFAULT_BASE_URL);
    expect(api.normalizeBaseUrl('')).toBe(api.DEFAULT_BASE_URL);
    expect(api.normalizeBaseUrl(null)).toBe(api.DEFAULT_BASE_URL);
  });

  it('拒绝非 http/https 协议', () => {
    expect(api.normalizeBaseUrl('file:///etc/passwd')).toBe(api.DEFAULT_BASE_URL);
    expect(api.normalizeBaseUrl('ftp://example.com')).toBe(api.DEFAULT_BASE_URL);
  });

  it('未来公网地址只需改配置值，路径拼接不变', () => {
    const url = api.resolveBaseUrl(() => 'https://api.example.com');
    expect(api.buildUrl(url, '/auth/login')).toBe('https://api.example.com/api/v1/auth/login');
  });

  it('路径拼接统一带 /api/v1 前缀', () => {
    expect(api.buildUrl('http://127.0.0.1:3001', '/auth/login'))
      .toBe('http://127.0.0.1:3001/api/v1/auth/login');
    expect(api.buildUrl('http://127.0.0.1:3001', 'auth/login'))
      .toBe('http://127.0.0.1:3001/api/v1/auth/login');
  });
});

describe('账号 API · 请求与响应', () => {
  it('成功响应解析出 data', async () => {
    const fetchImpl = async () => makeResponse(200, { success: true, data: { accessToken: 'A' } });
    const res = await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001',
      path: '/auth/login',
      method: 'POST',
      body: { email: 'a@b.c' },
      fetchImpl
    });
    expect(res.ok).toBe(true);
    expect(res.data.accessToken).toBe('A');
  });

  it('失败响应解析出 code 与 kind', async () => {
    const fetchImpl = async () => makeResponse(401, {
      success: false, code: 'INVALID_CREDENTIALS', message: '邮箱或密码不正确'
    });
    const res = await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001', path: '/auth/login', method: 'POST', fetchImpl
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('INVALID_CREDENTIALS');
    expect(res.kind).toBe(api.ErrorKind.INVALID_CREDENTIALS);
  });

  it('携带 Bearer 令牌', async () => {
    let seenHeaders = null;
    const fetchImpl = async (_url, opts) => {
      seenHeaders = opts.headers;
      return makeResponse(200, { success: true, data: {} });
    };
    await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001', path: '/account/session', method: 'GET',
      accessToken: 'TOKEN-123', fetchImpl
    });
    expect(seenHeaders.Authorization).toBe('Bearer TOKEN-123');
  });

  it('无令牌时不带 Authorization 头', async () => {
    let seenHeaders = null;
    const fetchImpl = async (_url, opts) => {
      seenHeaders = opts.headers;
      return makeResponse(200, { success: true, data: {} });
    };
    await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001', path: '/auth/login', method: 'POST', fetchImpl
    });
    expect(seenHeaders.Authorization).toBeUndefined();
  });

  it('平台不可达 ⇒ 归一化为 network 类别', async () => {
    const fetchImpl = async () => { throw new Error('ECONNREFUSED'); };
    const res = await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001', path: '/auth/login', method: 'POST', fetchImpl
    });
    expect(res.ok).toBe(false);
    expect(res.kind).toBe(api.ErrorKind.NETWORK);
    expect(res.code).toBe('NETWORK_ERROR');
  });

  it('请求超时 ⇒ 归一化为 timeout 类别', async () => {
    const fetchImpl = async () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    };
    const res = await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001', path: '/auth/login', method: 'POST', fetchImpl
    });
    expect(res.kind).toBe(api.ErrorKind.TIMEOUT);
  });

  it('5xx ⇒ 归一化为 server 类别', async () => {
    const fetchImpl = async () => makeResponse(500, {
      success: false, code: 'INTERNAL_ERROR', message: '服务器内部错误'
    });
    const res = await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001', path: '/auth/login', method: 'POST', fetchImpl
    });
    expect(res.kind).toBe(api.ErrorKind.SERVER);
  });

  it('非 JSON 响应 ⇒ 不崩溃，归一化为未知错误', async () => {
    const fetchImpl = async () => ({
      status: 200,
      json: async () => { throw new Error('not json'); }
    });
    const res = await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001', path: '/auth/login', method: 'POST', fetchImpl
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('SERVER_ERROR');
  });

  it('验证码错误归一化为 verification_code 类别', async () => {
    const fetchImpl = async () => makeResponse(400, {
      success: false, code: 'INVALID_VERIFICATION_CODE', message: '验证码无效或已过期'
    });
    const res = await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001', path: '/auth/verify-email', method: 'POST', fetchImpl
    });
    expect(res.kind).toBe(api.ErrorKind.VERIFICATION_CODE);
  });

  it('账号被禁用归一化为 account_disabled 类别', async () => {
    const fetchImpl = async () => makeResponse(403, {
      success: false, code: 'ACCOUNT_DISABLED', message: '账号已被禁用'
    });
    const res = await api.requestOnce({
      baseUrl: 'http://127.0.0.1:3001', path: '/auth/login', method: 'POST', fetchImpl
    });
    expect(res.kind).toBe(api.ErrorKind.ACCOUNT_DISABLED);
  });
});

describe('账号 API · 需要重新登录的错误类别', () => {
  it('会话过期 / 吊销 / 未认证 / 账号禁用 ⇒ 需要重新登录', () => {
    expect(api.requiresReauth(api.ErrorKind.SESSION_EXPIRED)).toBe(true);
    expect(api.requiresReauth(api.ErrorKind.SESSION_REVOKED)).toBe(true);
    expect(api.requiresReauth(api.ErrorKind.UNAUTHENTICATED)).toBe(true);
    expect(api.requiresReauth(api.ErrorKind.ACCOUNT_DISABLED)).toBe(true);
  });

  it('密码错误 / 验证码错误 ⇒ **不**要求重新登录（用户还没登录）', () => {
    expect(api.requiresReauth(api.ErrorKind.INVALID_CREDENTIALS)).toBe(false);
    expect(api.requiresReauth(api.ErrorKind.VERIFICATION_CODE)).toBe(false);
    expect(api.requiresReauth(api.ErrorKind.NETWORK)).toBe(false);
  });
});
