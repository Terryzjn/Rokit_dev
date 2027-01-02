'use strict';

// Rokit · 账号 IPC 契约与安全边界测试
//
// 覆盖（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.2 / §3.3 / §4 / §6）：
//   - IPC 通道清单**不含**任何「读出凭据」的通道
//   - 每个 IPC 返回值**不含** Access Token / Refresh Token
//   - Renderer 无法通过任何通道拿到明文 Token
//   - preload 暴露的账号 API 白名单受约束
//
// 说明：本文件不启动 Electron，而是**静态分析** preload.js 与 account-ipc.js
// 的通道名与返回值 —— 这正是「Renderer 拿不到凭据」这一保证的可验证形式。

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

describe('账号 IPC · 通道白名单', () => {
  it('account-ipc.js 只注册白名单内的 6 个通道', () => {
    const src = readFile('electron/account-ipc.js');
    const channels = [...src.matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)].map((m) => m[1]);
    const expected = [
      'account:status',
      'account:request-code',
      'account:register',
      'account:login',
      'account:logout',
      'account:permissions',
      'account:storage-status'
    ];
    for (const ch of expected) {
      expect(channels).toContain(ch);
    }
    // 不得有多余通道
    expect(channels.length).toBe(expected.length);
  });

  it('**不存在**任何读出凭据的账号通道', () => {
    const src = readFile('electron/account-ipc.js');
    const channels = [...src.matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)].map((m) => m[1]);
    const forbidden = ['account:credentials-load', 'account:load', 'account:get-token',
      'account:token', 'account:credentials', 'account:read-token', 'account:access-token'];
    for (const ch of forbidden) {
      expect(channels).not.toContain(ch);
    }
  });

  it('account-ipc.js 不出现 loadCredentials（明文读取只在 Main 内部）', () => {
    const src = readFile('electron/account-ipc.js');
    expect(src).not.toContain('loadCredentials');
  });
});

describe('账号 IPC · 返回值不含凭据', () => {
  it('每个 handler 的返回值里都不含 accessToken / refreshToken 字段名', () => {
    const src = readFile('electron/account-ipc.js');
    // 只检查**返回对象字面量**里的字段名（不含注释与文档字符串里的说明性提及）
    const handlers = src.split(/ipcMain\.handle\(/).slice(1);
    for (const h of handlers) {
      // 截取到下一个 handler 之前
      const body = h.slice(0, h.indexOf('});') + 2);
      // 去掉注释行
      const code = body.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
      expect(code).not.toMatch(/\baccessToken\b/);
      expect(code).not.toMatch(/\brefreshToken\b/);
    }
  });

  it('status 通道只返回状态视图（不含凭据）', async () => {
    const { registerAccountIpc } = require('../electron/account-ipc');
    const handlers = new Map();
    const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };

    const session = {
      getStatusView: () => ({
        status: 'signed-in',
        account: { id: 1, email: 'u@e.test', status: 'active', emailVerified: true, createdAt: null, lastLoginAt: null },
        sessionId: 'sid-1',
        permissions: ['work.create'],
        serviceUnavailable: false,
        error: null,
        encryptionAvailable: true,
        encryptionBackend: 'Windows DPAPI',
        apiBaseUrl: 'http://127.0.0.1:3001'
      }),
      requestVerificationCode: async () => ({ ok: true }),
      register: async () => ({ ok: true }),
      login: async () => ({ ok: true }),
      logout: async () => ({ ok: true }),
      loadPermissions: async () => ['work.create']
    };
    const credentialStore = {
      getStatus: async () => ({
        hasCredentials: true, persisted: true, encryptionAvailable: true,
        encryptionBackend: 'Windows DPAPI', error: null
      })
    };

    registerAccountIpc(ipcMain, { session, credentialStore });

    for (const [ch, fn] of handlers) {
      const out = await fn(null, { email: 'u@e.test', password: 'p', verificationCode: '123456' });
      const s = JSON.stringify(out);
      expect(s, '通道 ' + ch + ' 的返回值不得含 accessToken').not.toContain('accessToken');
      expect(s, '通道 ' + ch + ' 的返回值不得含 refreshToken').not.toContain('refreshToken');
    }
  });
});

describe('preload · 账号 API 白名单', () => {
  it('只暴露受约束的账号操作', () => {
    const src = readFile('electron/preload.js');
    const exposed = [...src.matchAll(/^\s*(account[A-Za-z]*|onAccountStatusChanged):\s/gm)].map((m) => m[1]);
    const allowed = [
      'accountStatus', 'accountRequestCode', 'accountRegister', 'accountLogin',
      'accountLogout', 'accountPermissions', 'accountStorageStatus', 'onAccountStatusChanged'
    ];
    for (const name of exposed) {
      expect(allowed, 'preload 不应暴露 ' + name).toContain(name);
    }
    // 不得有读出凭据的入口
    for (const forbidden of ['accountGetToken', 'accountTokens', 'accountCredentials', 'accountLoadCredentials']) {
      expect(exposed).not.toContain(forbidden);
    }
  });

  it('账号相关 preload 方法只调用 account:* IPC 通道', () => {
    const src = readFile('electron/preload.js');
    const accountLines = src.split(/\r?\n/).filter((l) => /account[A-Za-z]*:\s*\(|onAccountStatusChanged:\s*\(/.test(l));
    for (const line of accountLines) {
      const channels = [...line.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)].map((m) => m[1]);
      for (const ch of channels) {
        expect(ch.startsWith('account:')).toBe(true);
      }
    }
  });

  it('preload 不直接访问账号平台地址（HTTP 全在 Main）', () => {
    const src = readFile('electron/preload.js');
    expect(src).not.toContain('127.0.0.1:3001');
    expect(src).not.toMatch(/fetch\s*\(/);
  });
});

describe('账号模块 · 不硬编码正式服务器地址', () => {
  it('业务模块里只有"本机开发默认地址"，没有正式域名', () => {
    const src = readFile('electron/account-api.js');
    // 默认地址允许是本机回环
    expect(src).toContain('http://127.0.0.1:3001');
    // 不得出现任何公网域名
    expect(src).not.toMatch(/https:\/\/[a-z0-9.-]+\.(com|net|org|cn|io)/i);
  });

  it('账号模块不触碰第三方平台凭据（不读取公众号 / 抖音 / GitHub 凭据）', () => {
    const files = [
      'electron/account-api.js',
      'electron/account-session.js',
      'electron/account-ipc.js',
      'electron/account-credential-store.js'
    ];
    for (const f of files) {
      const src = readFile(f);
      // 只检查**实际代码**（去掉注释行），避免把「说明为什么不复用第三方凭据」的注释误判
      const code = src.split(/\r?\n/)
        .filter((l) => !/^\s*\/\//.test(l) && !/^\s*\*/.test(l))
        .join('\n');
      expect(code, f + ' 不应 require 第三方凭据模块').not.toMatch(/wechat-credential|douyin-credential|require\('\.\/secrets'\)/);
      expect(code, f + ' 不应出现第三方凭据字段').not.toMatch(/appSecret|thumbMediaId/);
    }
  });
});

describe('账号模块 · 日志不含凭据', () => {
  it('账号模块的日志调用不打印 password / verificationCode / token 值', () => {
    const files = [
      'electron/account-api.js',
      'electron/account-session.js',
      'electron/account-credential-store.js'
    ];
    for (const f of files) {
      const src = readFile(f);
      const logLines = src.split(/\r?\n/).filter((l) => /logger\.(info|warn|error)\(/.test(l) || /logger\(\)\.(info|warn|error)\(/.test(l));
      for (const line of logLines) {
        // 日志对象里不得直接出现 password / code / token 的**值**字段
        expect(line).not.toMatch(/password\s*:/);
        expect(line).not.toMatch(/verificationCode\s*:/);
        expect(line).not.toMatch(/\baccessToken\s*:/);
        expect(line).not.toMatch(/\brefreshToken\s*:/);
      }
    }
  });

  it('凭据模块只记录掩码，不记录明文', () => {
    const src = readFile('electron/account-credential-store.js');
    expect(src).toContain('accessTokenMask');
    expect(src).toContain('refreshTokenMask');
  });
});

describe('账号分区 DOM · 结构完整性', () => {
  it('账号分区涉及的 id **全局唯一**（重复 id 会让 getElementById 取错元素）', () => {
    const html = readFile('index.html');
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    const acctIds = ids.filter((i) => i.startsWith('cfgAccount'));
    const seen = new Set();
    const dups = [];
    for (const id of acctIds) {
      if (seen.has(id)) dups.push(id);
      seen.add(id);
    }
    expect(dups, '重复 id: ' + dups.join(',')).toEqual([]);
  });

  it('设置页不再包含账号 nav item / section（ROKIT-ACCOUNT-HOME-ENTRY-REDESIGN-001）', () => {
    const html = readFile('index.html');
    const sections = [...new Set([...html.matchAll(/data-section="(cfg-sec-[^"]+)"/g)].map((m) => m[1]))];
    const navs = [...new Set([...html.matchAll(/data-section="(cfg-sec-[^"]+)" onclick="cfgNavJump/g)].map((m) => m[1]))];
    expect(sections).not.toContain('cfg-sec-account');
    expect(navs).not.toContain('cfg-sec-account');
    // 设置页每个 nav 仍须有对应 section，反之亦然
    for (const n of navs) expect(sections).toContain(n);
    for (const s of sections) expect(navs).toContain(s);
  });

  it('账号认证 / 资料 DOM 位于独立 accountModal，设置页不再承担登录注册退出入口', () => {
    const html = readFile('index.html');
    const accountModalIdx = html.indexOf('id="accountModal"');
    const settingsIdx = html.indexOf('id="settingsModal"');
    expect(accountModalIdx).toBeGreaterThan(-1);
    expect(settingsIdx).toBeGreaterThan(accountModalIdx);
    const accountScope = html.slice(accountModalIdx, settingsIdx);
    for (const id of ['cfgAccountSignedOut', 'cfgAccountLoginForm', 'cfgAccountRegisterForm', 'cfgAccountCodeBtn', 'cfgAccountSignedIn', 'cfgAccountLogoutBtn']) {
      expect(accountScope).toContain('id="' + id + '"');
    }
    // 设置弹窗及其后的页面中不得再出现账号登录 / 注册 / 验证码 / 退出入口
    const settingsScope = html.slice(settingsIdx);
    for (const id of ['cfgAccountEmailInput', 'cfgAccountPasswordInput', 'cfgAccountCodeInput', 'cfgAccountRegisterBtn', 'cfgAccountLoginBtn', 'cfgAccountLogoutBtn', 'cfg-sec-account']) {
      expect(settingsScope).not.toContain(id);
    }
  });

  it('首页顶栏右上角提供未登录「登录 / 注册」入口与账号下拉菜单', () => {
    const html = readFile('index.html');
    const topbarStart = html.indexOf('id="titleBar"');
    const wcStart = html.indexOf('id="wcCtrls"');
    expect(topbarStart).toBeGreaterThan(-1);
    expect(wcStart).toBeGreaterThan(topbarStart);
    const topbarScope = html.slice(topbarStart, wcStart);
    expect(topbarScope).toContain('id="accountBtn"');
    expect(topbarScope).toContain('id="accountLabel"');
    expect(topbarScope).toContain('登录 / 注册');
    expect(topbarScope).toContain('id="accountMenu"');
    expect(topbarScope).toContain('账号信息');
    expect(topbarScope).toContain('退出登录');
    expect(topbarScope).toContain('id="accountMenuPerms"');
    // 账号菜单/弹窗均显式退出拖动区
    expect(html).toMatch(/\.account-btn,\.account-btn \*,\.account-menu,\.account-menu \*\{[^}]*-webkit-app-region:no-drag/);
    expect(html).toMatch(/#accountModal,#accountModal \*\{[^}]*-webkit-app-region:no-drag/);
  });

  it('账号面板脚本已引入', () => {
    const html = readFile('index.html');
    expect(html).toContain('renderer-utils/account-panel.js');
  });
});
