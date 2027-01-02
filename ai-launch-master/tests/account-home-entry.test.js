'use strict';

// Rokit · 首页右上角账号入口交互测试（ROKIT-ACCOUNT-HOME-ENTRY-REDESIGN-001）
// 使用最小 DOM stub 驱动真实生产模块 renderer-utils/account-panel.js：
//   - 未登录入口 / 认证弹窗 / 登录注册切换
//   - 登录成功顶部状态更新 / 菜单与账号信息 / 退出登录
//   - 服务不可用与本地功能不受影响
//   - 只展示真实账号资料（缺失字段隐藏，不虚构）
//   - 所有动态文本用 textContent 写入（防 XSS）

const fs = require('fs');
const path = require('path');

const HTML_SRC = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const PANEL_PATH = path.join(__dirname, '..', 'renderer-utils', 'account-panel.js');
const PANEL_SRC = fs.readFileSync(PANEL_PATH, 'utf8');

function makeEl(id) {
  const classes = new Set();
  const attrs = {};
  const el = {
    id,
    _text: '',
    _html: '',
    style: {},
    className: '',
    value: '',
    disabled: false,
    children: [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => { if (on === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (on) classes.add(c); else classes.delete(c); },
      contains: (c) => classes.has(c)
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    appendChild(child) { el.children.push(child); return child; },
    contains(other) { return other === el || el.children.indexOf(other) >= 0; },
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

const DOM_IDS = [
  'accountBtn', 'accountAvatar', 'accountInitial', 'accountLabel', 'accountChevron', 'accountCaret',
  'accountMenu', 'accountMenuEmail', 'accountMenuState', 'accountMenuStatus',
  'accountMenuEmailRow', 'accountMenuEmailValue', 'accountMenuIdRow', 'accountMenuIdValue',
  'accountMenuCreatedRow', 'accountMenuCreatedValue', 'accountMenuPerms',
  'accountMenuServiceNote', 'accountMenuInfoBtn', 'accountMenuLogoutBtn', 'accountMenuInitial',
  'accountModal', 'accountModalTitle',
  'cfgAccountSignedOut', 'cfgAccountSignedIn', 'cfgAccountStatus', 'cfgAccountBusy',
  'cfgAccountService', 'cfgAccountEncWarn', 'cfgAccountModeHint',
  'cfgAccountEmailInput', 'cfgAccountPasswordInput', 'cfgAccountCodeInput',
  'cfgAccountLoginBtn', 'cfgAccountRegisterBtn', 'cfgAccountCodeBtn', 'cfgAccountLogoutBtn',
  'cfgAccountTabLogin', 'cfgAccountTabRegister',
  'cfgAccountEmail', 'cfgAccountId', 'cfgAccountCreated', 'cfgAccountPerms',
  'cfgAccountHint', 'cfgAccountHintSignedIn',
  'cfgAccountLoginForm', 'cfgAccountRegisterForm', 'cfgAccountRegPasswordInput'
];

function setupDom() {
  const els = {};
  for (const id of DOM_IDS) els[id] = makeEl(id);
  const doc = {
    getElementById: (id) => els[id] || null,
    createElement: (tag) => makeEl('__new_' + tag),
    addEventListener: () => {},
    readyState: 'complete'
  };
  const win = {
    openModal: (id) => { if (els[id]) els[id].classList.add('show'); },
    closeModal: (id) => { if (els[id]) els[id].classList.remove('show'); }
  };
  global.document = doc;
  global.window = win;
  return { els, doc, win };
}

function makeApi(handlers) {
  const pick = (name, fallback) => (...args) => (handlers[name] || fallback)(...args);
  return {
    accountStatus: pick('accountStatus', async () => ({ status: 'signed-out', account: null, permissions: [], serviceUnavailable: false, encryptionAvailable: true })),
    accountRequestCode: pick('accountRequestCode', async () => ({ ok: true, expiresIn: 600, verificationCode: '123456' })),
    accountRegister: pick('accountRegister', async () => ({ ok: true })),
    accountLogin: pick('accountLogin', async () => ({ ok: true })),
    accountLogout: pick('accountLogout', async () => ({ ok: true })),
    accountPermissions: pick('accountPermissions', async () => ({ ok: true, permissions: [] })),
    accountStorageStatus: pick('accountStorageStatus', async () => ({ ok: true })),
    onAccountStatusChanged: pick('onAccountStatusChanged', (cb) => { handlers._push = cb; return () => {}; })
  };
}

function loadPanel() {
  const fn = new Function('window', 'document', PANEL_SRC);
  fn(global.window, global.document);
  return global.window.rokitAccountPanel;
}

let els, handlers;

beforeEach(() => {
  ({ els } = setupDom());
  handlers = {};
  global.window.api = makeApi(handlers);
});

afterEach(() => {
  delete global.window;
  delete global.document;
});

const SIGNED_IN_VIEW = {
  status: 'signed-in',
  account: {
    id: 42,
    email: 'founder@example.test',
    status: 'active',
    emailVerified: true,
    createdAt: '2026-01-02T03:04:05.000Z'
  },
  permissions: ['work.create', 'publish.douyin'],
  serviceUnavailable: false,
  encryptionAvailable: true
};

describe('首页账号入口 · 静态结构与顶栏约束', () => {
  it('顶栏右上角包含账号入口按钮与账号菜单，位置在窗口控制区之前', () => {
    const titleBarStart = HTML_SRC.indexOf('id="titleBar"');
    const wcStart = HTML_SRC.indexOf('id="wcCtrls"');
    const scope = HTML_SRC.slice(titleBarStart, wcStart);
    expect(scope).toContain('id="accountBtn"');
    expect(scope).toContain('登录 / 注册');
    expect(scope).toContain('id="accountMenu"');
    expect(scope).toContain('账号信息');
    expect(scope).toContain('退出登录');
    // 铃铛仍在设置之后，且不新增一级导航
    expect(HTML_SRC.indexOf('id="msgBellBtn"')).toBeGreaterThan(HTML_SRC.indexOf('id="gearBtn"'));
    expect((HTML_SRC.match(/<button id="tab[A-Za-z]+"/g) || []).length).toBe(4);
  });

  it('设置页不含账号登录 / 注册 / 验证码 / 退出入口；账号独立弹窗承载认证与资料', () => {
    const settingsIdx = HTML_SRC.indexOf('id="settingsModal"');
    expect(settingsIdx).toBeGreaterThan(-1);
    expect(HTML_SRC).not.toContain('id="cfg-sec-account"');
    const settingsScope = HTML_SRC.slice(settingsIdx);
    expect(settingsScope).not.toContain('cfgAccountEmailInput');
    expect(settingsScope).not.toContain('cfgAccountPasswordInput');
    expect(settingsScope).not.toContain('cfgAccountCodeInput');
    expect(settingsScope).not.toContain('cfgAccountLogoutBtn');
    expect(HTML_SRC).toContain('id="accountModal"');
    expect(HTML_SRC.indexOf('id="cfgAccountLoginForm"')).toBeGreaterThan(HTML_SRC.indexOf('id="accountModal"'));
  });

  it('账号入口 / 菜单 / 弹窗显式 no-drag，且保留全宽 fixed 顶栏与设置关闭按钮修复', () => {
    expect(HTML_SRC).toMatch(/\.account-btn,\.account-btn \*,\.account-menu,\.account-menu \*\{[^}]*-webkit-app-region:no-drag/);
    expect(HTML_SRC).toMatch(/#accountModal,#accountModal \*\{[^}]*-webkit-app-region:no-drag/);
    expect(HTML_SRC).toMatch(/\.account-menu\{[^}]*pointer-events:auto/);
    expect(HTML_SRC).toMatch(/\.account-menu\{[^}]*z-index:95/);
    expect(HTML_SRC).toContain('#settingsModal .modal-close{-webkit-app-region:no-drag}');
    expect(HTML_SRC).toMatch(/\.topbar\{position:fixed;top:0;left:0;right:0;z-index:80/);
    expect(HTML_SRC).toContain('function syncTitlebarHeight(){');
    expect(HTML_SRC).toContain('new ResizeObserver(syncTitlebarHeight).observe(titleBarEl)');
  });
});

describe('首页账号入口 · 未登录与认证流程', () => {
  it('未登录：顶部入口显示「登录 / 注册」且不显示已登录样式', async () => {
    const panel = loadPanel();
    await panel.refresh();
    expect(els.accountLabel.textContent).toBe('登录 / 注册');
    expect(els.accountBtn.classList.contains('signed-in')).toBe(false);
    expect(els.accountMenu.classList.contains('show')).toBe(false);
    expect(els.cfgAccountSignedOut.style.display).toBe('');
    expect(els.cfgAccountSignedIn.style.display).toBe('none');
  });

  it('点击入口打开认证界面；登录与注册视图可来回切换', async () => {
    const panel = loadPanel();
    await panel.refresh();
    await panel.handleEntry();
    expect(els.accountModal.classList.contains('show')).toBe(true);
    expect(els.accountModalTitle.textContent).toContain('登录 / 注册');
    expect(els.cfgAccountSignedOut.style.display).toBe('');

    els.cfgAccountTabRegister.onclick();
    expect(els.cfgAccountRegisterForm.style.display).toBe('');
    expect(els.cfgAccountLoginForm.style.display).toBe('none');
    els.cfgAccountTabLogin.onclick();
    expect(els.cfgAccountLoginForm.style.display).toBe('');
    expect(els.cfgAccountRegisterForm.style.display).toBe('none');
  });

  it('登录成功后首页入口更新为账号标识、打开账号信息并给出成功反馈', async () => {
    let current = { status: 'signed-out', account: null, permissions: [], serviceUnavailable: false, encryptionAvailable: true };
    handlers.accountLogin = async () => { current = SIGNED_IN_VIEW; return { ok: true }; };
    handlers.accountStatus = async () => current;
    const panel = loadPanel();
    await panel.refresh();
    await panel.handleEntry();

    els.cfgAccountEmailInput.value = 'founder@example.test';
    els.cfgAccountPasswordInput.value = 'Pass12345678';
    await els.cfgAccountLoginBtn.onclick();

    expect(els.accountLabel.textContent).toBe('founder@example.test');
    expect(els.accountBtn.classList.contains('signed-in')).toBe(true);
    expect(els.accountInitial.textContent).toBe('F');
    expect(els.cfgAccountSignedIn.style.display).toBe('');
    expect(els.cfgAccountHintSignedIn.textContent).toContain('登录成功');
    expect(els.cfgAccountEmail.textContent).toBe('founder@example.test');
    expect(els.cfgAccountPasswordInput.value).toBe('');
  });

  it('注册成功后账号状态更新；验证码申请流程仍复用现有 API', async () => {
    let current = { status: 'signed-out', account: null, permissions: [], serviceUnavailable: false, encryptionAvailable: true };
    let codeArg = null, regArg = null;
    handlers.accountRequestCode = async (email) => { codeArg = email; return { ok: true, expiresIn: 600, verificationCode: '654321' }; };
    handlers.accountRegister = async (payload) => { regArg = payload; current = SIGNED_IN_VIEW; return { ok: true }; };
    handlers.accountStatus = async () => current;
    const panel = loadPanel();
    await panel.refresh();
    await panel.handleEntry();

    els.cfgAccountEmailInput.value = 'founder@example.test';
    els.cfgAccountTabRegister.onclick();
    await els.cfgAccountCodeBtn.onclick();
    expect(codeArg).toBe('founder@example.test');
    expect(els.cfgAccountCodeInput.value).toBe('654321');
    expect(els.cfgAccountHint.textContent).toContain('654321');

    els.cfgAccountRegPasswordInput.value = 'Pass12345678';
    await els.cfgAccountRegisterBtn.onclick();
    expect(regArg).toEqual({ email: 'founder@example.test', password: 'Pass12345678', verificationCode: '654321' });
    expect(els.accountLabel.textContent).toBe('founder@example.test');
    expect(els.accountBtn.classList.contains('signed-in')).toBe(true);
    expect(els.cfgAccountRegPasswordInput.value).toBe('');
  });

  it('服务不可用时登录界面与入口仍可用，并明确提示本地功能不受影响', async () => {
    handlers.accountStatus = async () => ({ status: 'signed-out', account: null, permissions: [], serviceUnavailable: true, encryptionAvailable: true });
    handlers.accountLogin = async () => ({ ok: false, kind: 'network', code: 'NETWORK_ERROR', message: 'x' });
    const panel = loadPanel();
    await panel.refresh();
    await panel.handleEntry();
    expect(els.accountModal.classList.contains('show')).toBe(true);
    expect(els.accountLabel.textContent).toBe('登录 / 注册');
    expect(els.cfgAccountService.textContent).toContain('本地');
    expect(els.cfgAccountService.className).toContain('warn');

    els.cfgAccountEmailInput.value = 'founder@example.test';
    els.cfgAccountPasswordInput.value = 'Pass12345678';
    await els.cfgAccountLoginBtn.onclick();
    expect(els.cfgAccountHint.textContent).toContain('本地功能不受影响');
  });
});

describe('首页账号入口 · 已登录状态、菜单与账号信息', () => {
  it('重启恢复已登录：入口显示头像首字母与账号标识，菜单仅展示真实资料', async () => {
    handlers.accountStatus = async () => SIGNED_IN_VIEW;
    const panel = loadPanel();
    await panel.refresh();
    expect(els.accountLabel.textContent).toBe('founder@example.test');
    expect(els.accountBtn.classList.contains('signed-in')).toBe(true);
    expect(els.accountInitial.textContent).toBe('F');

    els.accountBtn.onclick();
    expect(els.accountMenu.classList.contains('show')).toBe(true);
    expect(els.accountMenuStatus.textContent).toContain('已登录');
    expect(els.accountMenuEmailValue.textContent).toBe('founder@example.test');
    expect(els.accountMenuIdValue.textContent).toBe('42');
    expect(els.accountMenuCreatedValue.textContent.length).toBeGreaterThan(0);
    expect(els.accountMenuPerms.children.map((c) => c.textContent)).toEqual(['work.create', 'publish.douyin']);
    expect(els.accountMenuInitial.textContent).toBe('F');

    els.accountBtn.onclick();
    expect(els.accountMenu.classList.contains('show')).toBe(false);
  });

  it('点击菜单「账号信息」打开独立账号信息视图并显示邮箱 / ID / 注册时间 / 权限', async () => {
    handlers.accountStatus = async () => SIGNED_IN_VIEW;
    const panel = loadPanel();
    await panel.refresh();
    await panel.openInfo();
    expect(els.accountModal.classList.contains('show')).toBe(true);
    expect(els.accountModalTitle.textContent).toBe('账号信息');
    expect(els.cfgAccountSignedIn.style.display).toBe('');
    expect(els.cfgAccountSignedOut.style.display).toBe('none');
    expect(els.cfgAccountEmail.textContent).toBe('founder@example.test');
    expect(els.cfgAccountId.textContent).toBe('42');
    expect(els.cfgAccountCreated.textContent.length).toBeGreaterThan(0);
    expect(els.cfgAccountPerms.children.map((c) => c.textContent)).toEqual(['work.create', 'publish.douyin']);
  });

  it('缺失字段不虚构：无 ID / 注册时间时隐藏对应菜单行，无权限时显示真实空状态', async () => {
    handlers.accountStatus = async () => ({
      status: 'signed-in',
      account: { id: null, email: 'only@example.test', createdAt: null },
      permissions: [],
      serviceUnavailable: false,
      encryptionAvailable: true
    });
    const panel = loadPanel();
    await panel.refresh();
    els.accountBtn.onclick();
    expect(els.accountMenuEmailValue.textContent).toBe('only@example.test');
    expect(els.accountMenuIdRow.style.display).toBe('none');
    expect(els.accountMenuCreatedRow.style.display).toBe('none');
    expect(els.accountMenuPerms.children[0].textContent).toContain('尚未分配');
  });

  it('菜单「退出登录」调用账号退出并恢复未登录入口，不触发任何本地数据删除', async () => {
    let logoutCalled = 0;
    let current = SIGNED_IN_VIEW;
    handlers.accountLogout = async () => { logoutCalled++; current = { status: 'signed-out', account: null, permissions: [], serviceUnavailable: false, encryptionAvailable: true }; return { ok: true }; };
    handlers.accountStatus = async () => current;
    const panel = loadPanel();
    await panel.refresh();
    els.accountBtn.onclick();
    expect(els.accountMenu.classList.contains('show')).toBe(true);
    await els.accountMenuLogoutBtn.onclick();
    expect(logoutCalled).toBe(1);
    expect(els.accountLabel.textContent).toBe('登录 / 注册');
    expect(els.accountBtn.classList.contains('signed-in')).toBe(false);
    expect(els.accountMenu.classList.contains('show')).toBe(false);
    expect(els.cfgAccountSignedOut.style.display).toBe('');
    expect(els.cfgAccountSignedIn.style.display).toBe('none');
  });

  it('主进程推送状态变化（session-invalid / signed-out）会同步更新顶栏入口', async () => {
    const panel = loadPanel();
    await panel.refresh();
    handlers._push(Object.assign({}, SIGNED_IN_VIEW));
    expect(els.accountBtn.classList.contains('signed-in')).toBe(true);
    expect(els.accountLabel.textContent).toBe('founder@example.test');
    handlers._push({ status: 'session-invalid', account: null, permissions: [], serviceUnavailable: false, encryptionAvailable: true, error: { code: 'SESSION_REVOKED' } });
    expect(els.accountLabel.textContent).toBe('登录 / 注册');
    expect(els.accountBtn.classList.contains('signed-in')).toBe(false);
    expect(els.cfgAccountHint.textContent).toContain('重新登录');
  });

  it('账号资料以 textContent 渲染，恶意邮箱 / 权限不会注入 HTML', async () => {
    handlers.accountStatus = async () => ({
      status: 'signed-in',
      account: { id: 1, email: '<img src=x onerror=alert(1)>', createdAt: null },
      permissions: ['<script>alert(1)</script>'],
      serviceUnavailable: false,
      encryptionAvailable: true
    });
    const panel = loadPanel();
    await panel.refresh();
    els.accountBtn.onclick();
    expect(els.accountMenuEmailValue.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(els.accountMenuEmailValue.innerHTML).toBe('');
    expect(els.accountMenuPerms.children[0].textContent).toBe('<script>alert(1)</script>');
    expect(els.accountMenuPerms.children[0].innerHTML).toBe('');
  });
});
