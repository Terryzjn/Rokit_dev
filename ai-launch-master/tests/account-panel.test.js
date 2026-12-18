'use strict';

// Rokit · 账号面板 DOM 行为测试
//
// 覆盖（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.1 / §3.5 / §3.6 / §6）：
//   - 未登录 / 已登录 / 会话失效 三种状态的界面切换
//   - 登录、注册、验证码、退出 的交互流程
//   - 错误按 kind 分支（网络不可达 / 密码错误 / 验证码错误 / 账号禁用）
//   - 密码输入框在登录 / 注册后立即清空
//   - 服务端文案一律用 textContent 写入（不拼 innerHTML）
//   - **未登录不影响本地功能**（面板不抛错、不阻断）
//
// 说明（沿用项目既有风格，见 tests/render-flow.test.js）：
//   不引入 jsdom / happy-dom —— 用**最小 DOM stub** 驱动真实生产模块
//   （renderer-utils/account-panel.js），断言的是生产代码路径。

const fs = require('fs');
const path = require('path');

// ---------- 最小 DOM stub ----------
function makeEl(id) {
  const el = {
    id: id,
    _text: '',
    _html: '',
    style: {},
    className: '',
    value: '',
    disabled: false,
    children: [],
    appendChild(child) { el.children.push(child); return child; },
    get textContent() { return el._text; },
    set textContent(v) { el._text = v == null ? '' : String(v); el.children = []; },
    get innerHTML() { return el._html; },
    set innerHTML(v) { el._html = v == null ? '' : String(v); },
    get onclick() { return el._onclick; },
    set onclick(fn) { el._onclick = fn; },
    get onkeyup() { return el._onkeyup; },
    set onkeyup(fn) { el._onkeyup = fn; }
  };
  return el;
}

function setupDom(ids) {
  const els = {};
  for (const id of ids) els[id] = makeEl(id);
  global.document = {
    getElementById: (id) => els[id] || null,
    createElement: (tag) => makeEl('__new_' + tag),
    addEventListener: () => {},
    readyState: 'complete'
  };
  global.window = {};
  return els;
}

// 需要存在的 DOM 元素 id（与 index.html 里的账号分区一致）
const DOM_IDS = [
  'cfgAccountPanel', 'cfgAccountSignedOut', 'cfgAccountSignedIn',
  'cfgAccountStatus', 'cfgAccountBusy', 'cfgAccountService', 'cfgAccountEncWarn',
  'cfgAccountModeHint', 'cfgAccountEmailInput', 'cfgAccountPasswordInput',
  'cfgAccountCodeInput', 'cfgAccountLoginBtn', 'cfgAccountRegisterBtn',
  'cfgAccountCodeBtn', 'cfgAccountLogoutBtn', 'cfgAccountTabLogin',
  'cfgAccountTabRegister', 'cfgAccountEmail', 'cfgAccountId', 'cfgAccountCreated',
  'cfgAccountPerms', 'cfgAccountHint', 'cfgAccountHintSignedIn',
  'cfgAccountLoginForm', 'cfgAccountRegisterForm',
  'cfgAccountRegPasswordInput'
];

// ---------- 加载生产模块（每次重新加载以重置内部状态）----------
const PANEL_PATH = path.join(__dirname, '..', 'renderer-utils', 'account-panel.js');

function loadPanel() {
  const src = fs.readFileSync(PANEL_PATH, 'utf8');
  // 用 new Function 在当前作用域执行（模块是 IIFE，会挂 window.rokitAccountPanel）
  const fn = new Function('window', 'document', src);
  fn(global.window, global.document);
  return global.window.rokitAccountPanel;
}

// ---------- 假 api ----------
function makeApi(handlers) {
  return {
    accountStatus: handlers.accountStatus || (async () => ({ status: 'signed-out', account: null, permissions: [], serviceUnavailable: false, encryptionAvailable: true })),
    accountRequestCode: handlers.accountRequestCode || (async () => ({ ok: true, expiresIn: 600, verificationCode: '123456' })),
    accountRegister: handlers.accountRegister || (async () => ({ ok: true })),
    accountLogin: handlers.accountLogin || (async () => ({ ok: true })),
    accountLogout: handlers.accountLogout || (async () => ({ ok: true })),
    accountPermissions: handlers.accountPermissions || (async () => ({ ok: true, permissions: [] })),
    accountStorageStatus: handlers.accountStorageStatus || (async () => ({ ok: true })),
    onAccountStatusChanged: handlers.onAccountStatusChanged || ((cb) => { handlers._push = cb; return () => {}; })
  };
}

let els = null;
let handlers = null;

beforeEach(() => {
  els = setupDom(DOM_IDS);
  handlers = {};
  global.window.api = makeApi(handlers);
});

afterEach(() => {
  delete global.window;
  delete global.document;
  delete global.api;
});

// ---------------------------------------------------------------------------

describe('账号面板 · 状态展示', () => {
  it('未登录 ⇒ 显示登录表单，隐藏账号信息', async () => {
    const panel = loadPanel();
    handlers.accountStatus = async () => ({ status: 'signed-out', account: null, permissions: [], serviceUnavailable: false, encryptionAvailable: true });
    global.window.api = makeApi(handlers);
    panel.init();
    await panel.refresh();

    expect(els.cfgAccountSignedOut.style.display).toBe('');
    expect(els.cfgAccountSignedIn.style.display).toBe('none');
    expect(els.cfgAccountStatus.textContent).toContain('未登录');
  });

  it('已登录 ⇒ 显示账号信息与权限，隐藏登录表单', async () => {
    const panel = loadPanel();
    handlers.accountStatus = async () => ({
      status: 'signed-in',
      account: { id: 7, email: 'user@example.test', status: 'active', emailVerified: true, createdAt: '2026-01-02T03:04:05.000Z', lastLoginAt: null },
      permissions: ['work.create', 'publish.douyin'],
      serviceUnavailable: false,
      encryptionAvailable: true
    });
    global.window.api = makeApi(handlers);
    panel.init();
    await panel.refresh();

    expect(els.cfgAccountSignedIn.style.display).toBe('');
    expect(els.cfgAccountSignedOut.style.display).toBe('none');
    expect(els.cfgAccountEmail.textContent).toBe('user@example.test');
    expect(els.cfgAccountId.textContent).toBe('7');
    // 权限以小标签渲染
    expect(els.cfgAccountPerms.children.length).toBe(2);
    expect(els.cfgAccountPerms.children[0].textContent).toBe('work.create');
  });

  it('会话失效 ⇒ 徽章明确提示需要重新登录', async () => {
    const panel = loadPanel();
    handlers.accountStatus = async () => ({
      status: 'session-invalid', account: null, permissions: [],
      serviceUnavailable: false, encryptionAvailable: true,
      error: { code: 'SESSION_REVOKED', kind: 'session_revoked', message: '会话已失效' }
    });
    global.window.api = makeApi(handlers);
    panel.init();
    await panel.refresh();

    expect(els.cfgAccountStatus.textContent).toContain('会话已失效');
    expect(els.cfgAccountSignedOut.style.display).toBe('');
  });

  it('服务不可达 ⇒ 提示本地功能不受影响', async () => {
    const panel = loadPanel();
    handlers.accountStatus = async () => ({
      status: 'signed-out', account: null, permissions: [],
      serviceUnavailable: true, encryptionAvailable: true
    });
    global.window.api = makeApi(handlers);
    panel.init();
    await panel.refresh();

    expect(els.cfgAccountService.textContent).toContain('本地');
    expect(els.cfgAccountService.className).toContain('warn');
  });

  it('safeStorage 不可用 ⇒ 明确告知无法安全保存（不静默降级）', async () => {
    const panel = loadPanel();
    handlers.accountStatus = async () => ({
      status: 'signed-out', account: null, permissions: [],
      serviceUnavailable: false, encryptionAvailable: false
    });
    global.window.api = makeApi(handlers);
    panel.init();
    await panel.refresh();

    expect(els.cfgAccountEncWarn.textContent).toContain('无法安全保存');
  });
});

describe('账号面板 · 登录 / 注册 / 退出', () => {
  it('登录成功 ⇒ 刷新状态并清空密码框', async () => {
    let loginArgs = null;
    handlers.accountLogin = async (payload) => { loginArgs = payload; return { ok: true }; };
    handlers.accountStatus = async () => ({
      status: 'signed-in',
      account: { id: 1, email: 'user@example.test', status: 'active', emailVerified: true, createdAt: null },
      permissions: [], serviceUnavailable: false, encryptionAvailable: true
    });
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();

    els.cfgAccountEmailInput.value = 'user@example.test';
    els.cfgAccountPasswordInput.value = 'MySecret1234';
    await els.cfgAccountLoginBtn.onclick();

    expect(loginArgs).toEqual({ email: 'user@example.test', password: 'MySecret1234' });
    // 密码不得留在 DOM
    expect(els.cfgAccountPasswordInput.value).toBe('');
  });

  it('登录失败（密码错误）⇒ 提示友好文案，且不显示服务端原文之外的内容', async () => {
    handlers.accountLogin = async () => ({ ok: false, kind: 'invalid_credentials', code: 'INVALID_CREDENTIALS', message: '邮箱或密码不正确' });
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();

    els.cfgAccountEmailInput.value = 'user@example.test';
    els.cfgAccountPasswordInput.value = 'WrongPass1234';
    await els.cfgAccountLoginBtn.onclick();

    expect(els.cfgAccountHint.textContent).toContain('邮箱或密码不正确');
    expect(els.cfgAccountPasswordInput.value).toBe('');
  });

  it('服务不可达 ⇒ 提示本地功能不受影响', async () => {
    handlers.accountLogin = async () => ({ ok: false, kind: 'network', code: 'NETWORK_ERROR', message: 'x' });
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();

    els.cfgAccountEmailInput.value = 'user@example.test';
    els.cfgAccountPasswordInput.value = 'Pass123456';
    await els.cfgAccountLoginBtn.onclick();

    expect(els.cfgAccountHint.textContent).toContain('本地功能不受影响');
  });

  it('注册成功 ⇒ 清空密码框并刷新', async () => {
    let regArgs = null;
    handlers.accountRegister = async (payload) => { regArgs = payload; return { ok: true }; };
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();

    els.cfgAccountEmailInput.value = 'new@example.test';
    els.cfgAccountRegPasswordInput.value = 'Pass12345678';
    els.cfgAccountCodeInput.value = '123456';
    await els.cfgAccountRegisterBtn.onclick();

    expect(regArgs).toEqual({ email: 'new@example.test', password: 'Pass12345678', verificationCode: '123456' });
    expect(els.cfgAccountRegPasswordInput.value).toBe('');
  });

  it('验证码错误 ⇒ 提示重新获取', async () => {
    handlers.accountRequestCode = async () => ({ ok: false, kind: 'verification_code', code: 'INVALID_VERIFICATION_CODE', message: 'x' });
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();

    els.cfgAccountEmailInput.value = 'user@example.test';
    await els.cfgAccountCodeBtn.onclick();

    expect(els.cfgAccountHint.textContent).toContain('验证码');
  });

  it('本机模拟通道返回验证码 ⇒ 如实展示并回填输入框', async () => {
    handlers.accountRequestCode = async () => ({ ok: true, expiresIn: 600, verificationCode: '654321' });
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();

    els.cfgAccountEmailInput.value = 'user@example.test';
    await els.cfgAccountCodeBtn.onclick();

    expect(els.cfgAccountHint.textContent).toContain('654321');
    expect(els.cfgAccountCodeInput.value).toBe('654321');
  });

  it('退出登录 ⇒ 调用退出并刷新状态', async () => {
    let called = false;
    handlers.accountLogout = async () => { called = true; return { ok: true }; };
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();

    await els.cfgAccountLogoutBtn.onclick();
    expect(called).toBe(true);
  });

  it('账号被禁用 ⇒ 提示联系管理员', async () => {
    handlers.accountLogin = async () => ({ ok: false, kind: 'account_disabled', code: 'ACCOUNT_DISABLED', message: 'x' });
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();

    els.cfgAccountEmailInput.value = 'user@example.test';
    els.cfgAccountPasswordInput.value = 'Pass123456';
    await els.cfgAccountLoginBtn.onclick();

    expect(els.cfgAccountHint.textContent).toContain('禁用');
  });
});

describe('账号面板 · 模式切换', () => {
  it('切到注册 ⇒ 显示注册表单与验证码输入', async () => {
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();
    await panel.refresh();

    els.cfgAccountTabRegister.onclick();
    expect(els.cfgAccountRegisterForm.style.display).toBe('');
    expect(els.cfgAccountLoginForm.style.display).toBe('none');

    els.cfgAccountTabLogin.onclick();
    expect(els.cfgAccountLoginForm.style.display).toBe('');
    expect(els.cfgAccountRegisterForm.style.display).toBe('none');
  });
});

describe('账号面板 · 主进程推送状态变化', () => {
  it('收到 session-invalid 推送 ⇒ 提示重新登录', async () => {
    const panel = loadPanel();
    global.window.api = makeApi(handlers);
    panel.init();
    await panel.refresh();

    // 模拟 Main 推送
    handlers._push({
      status: 'session-invalid',
      account: null,
      permissions: [],
      serviceUnavailable: false,
      encryptionAvailable: true,
      error: { code: 'SESSION_REVOKED', kind: 'session_revoked', message: '会话已失效' }
    });

    expect(els.cfgAccountStatus.textContent).toContain('会话已失效');
    expect(els.cfgAccountHint.textContent).toContain('重新登录');
  });
});

describe('账号面板 · 安全：服务端文案不拼 innerHTML', () => {
  it('账号信息用 textContent 写入（不会被注入 HTML）', async () => {
    const panel = loadPanel();
    handlers.accountStatus = async () => ({
      status: 'signed-in',
      account: { id: 1, email: '<img src=x onerror=alert(1)>', status: 'active', emailVerified: true, createdAt: null },
      permissions: ['<script>alert(1)</script>'],
      serviceUnavailable: false, encryptionAvailable: true
    });
    global.window.api = makeApi(handlers);
    panel.init();
    await panel.refresh();

    // 邮箱原样作为文本，不解析为 HTML
    expect(els.cfgAccountEmail.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(els.cfgAccountEmail.innerHTML).toBe('');
    // 权限标签也是文本节点
    expect(els.cfgAccountPerms.children[0].textContent).toBe('<script>alert(1)</script>');
    expect(els.cfgAccountPerms.children[0].innerHTML).toBe('');
  });
});

describe('账号面板 · 未登录不影响本地功能', () => {
  it('accountStatus 调用失败时面板不抛错（静默降级）', async () => {
    const panel = loadPanel();
    global.window.api = makeApi({
      accountStatus: async () => { throw new Error('IPC down'); }
    });
    panel.init();
    await panel.refresh(); // 不应抛出
    expect(els.cfgAccountSignedOut.style.display).toBe('');
  });

  it('账号 API 完全缺失时（老版本 preload）面板仍可初始化', async () => {
    global.window.api = {};
    const panel = loadPanel();
    panel.init();
    await panel.refresh();
    expect(els.cfgAccountStatus).toBeTruthy();
  });
});
