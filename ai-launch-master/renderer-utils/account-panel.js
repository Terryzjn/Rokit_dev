/* Rokit · Rokit 账号面板（设置 → Rokit 账号）
 *
 * 任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.1 / §3.6
 *
 * 设计要点：
 *   1. **Renderer 不持有任何 Token** —— 所有认证动作都通过 window.api.account* 发往
 *      Electron Main；本文件只负责表单交互与状态展示。
 *   2. **不新增一级导航** —— 账号入口是设置页里的一个分区（cfg-sec-account），
 *      沿用既有 cfg-nav-item + cfg-section 结构。
 *   3. **登录可选** —— 账号区只是设置页的一个分区；未登录不影响任何本地功能。
 *   4. 所有用户输入 / 服务端文案一律用 textContent 写入，**绝不**拼进 innerHTML
 *      （与服务端返回的 message 可能含用户输入，必须防 XSS）。
 *   5. 错误按 `kind` 分支（不解析文案），与平台侧口径一致。
 */
(function () {
  'use strict';

  // ---- 面板内部状态（**不含任何凭据**）----
  var acct = {
    status: 'signed-out',      // signed-out | signed-in | session-invalid
    account: null,
    permissions: [],
    serviceUnavailable: false,
    lastError: null,
    encryptionAvailable: true,
    apiBaseUrl: '',
    busy: false,
    // 当前处于哪个表单：login | register
    mode: 'login'
  };

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }

  /** 统一的状态提示条（用 textContent，绝不 innerHTML）。 */
  function setHint(id, text, kind) {
    var e = $(id);
    if (!e) return;
    e.textContent = text == null ? '' : String(text);
    e.className = 'cfg-pat-hint' + (kind ? ' ' + kind : '');
  }

  /**
   * 写提示条到「当前可见的那一块」。
   * 登录态与未登录态各有一个提示元素（不能用同一个 id —— 那是无效 HTML）。
   */
  function setActiveHint(text, kind) {
    var signedIn = acct.status === 'signed-in';
    setHint(signedIn ? 'cfgAccountHintSignedIn' : 'cfgAccountHint', text, kind);
  }

  function setBusy(on) {
    acct.busy = !!on;
    var ids = ['cfgAccountLoginBtn', 'cfgAccountRegisterBtn', 'cfgAccountCodeBtn', 'cfgAccountLogoutBtn'];
    for (var i = 0; i < ids.length; i++) {
      var b = $(ids[i]);
      if (b) b.disabled = acct.busy;
    }
    var s = $('cfgAccountBusy');
    if (s) s.textContent = acct.busy ? '处理中…' : '';
  }

  /** 错误类别 → 用户可读提示（Renderer 只按 kind 分支，不解析文案）。 */
  function friendlyError(res) {
    if (!res) return '操作失败，请重试。';
    switch (res.kind) {
      case 'network':
        return '无法连接 Rokit 账号服务。请确认 Rokit Server 已在本机启动（默认 127.0.0.1:3001）。本地功能不受影响。';
      case 'timeout':
        return '连接 Rokit 账号服务超时。请确认服务已启动后重试。本地功能不受影响。';
      case 'invalid_credentials':
        return '邮箱或密码不正确。';
      case 'verification_code':
        return '验证码无效、已过期或错误次数过多，请重新获取。';
      case 'email_registered':
        return '该邮箱已被注册，请直接登录。';
      case 'account_disabled':
        return '账号已被禁用，请联系 Rokit 管理员。';
      case 'email_not_verified':
        return '邮箱尚未完成验证。';
      case 'session_expired':
      case 'session_revoked':
        return '登录会话已失效，请重新登录。';
      case 'unauthenticated':
        return '需要登录后才能访问该资源。';
      case 'rate_limited':
        return '请求过于频繁，请稍后再试。';
      case 'server':
        return '账号服务暂时不可用，请稍后再试。本地功能不受影响。';
      default:
        return (res.message && String(res.message)) || '操作失败，请重试。';
    }
  }

  // -------------------------------------------------------------------------
  // 渲染
  // -------------------------------------------------------------------------

  function render() {
    var signedIn = acct.status === 'signed-in';

    var signedOutBox = $('cfgAccountSignedOut');
    var signedInBox = $('cfgAccountSignedIn');

    if (signedOutBox) signedOutBox.style.display = signedIn ? 'none' : '';
    if (signedInBox) signedInBox.style.display = signedIn ? '' : 'none';

    // ---- 已登录态：账号信息 ----
    if (signedIn && acct.account) {
      var emailEl = $('cfgAccountEmail');
      if (emailEl) emailEl.textContent = String(acct.account.email || '');
      var idEl = $('cfgAccountId');
      if (idEl) idEl.textContent = acct.account.id != null ? String(acct.account.id) : '—';
      var regEl = $('cfgAccountCreated');
      if (regEl) {
        regEl.textContent = acct.account.createdAt
          ? new Date(acct.account.createdAt).toLocaleString('zh-CN')
          : '—';
      }
      var permEl = $('cfgAccountPerms');
      if (permEl) {
        permEl.textContent = '';
        var perms = acct.permissions || [];
        if (!perms.length) {
          permEl.appendChild(el('div', 'cfg-pat-hint', '尚未分配功能权限'));
        } else {
          perms.forEach(function (p) {
            permEl.appendChild(el('span', 'cfg-chip', p));
          });
        }
      }
    }

    // ---- 状态徽章 ----
    var badge = $('cfgAccountStatus');
    if (badge) {
      var text, cls;
      if (acct.status === 'signed-in') {
        text = acct.serviceUnavailable ? '● 已登录（账号服务当前不可达）' : '● 已登录';
        cls = 'ok';
      } else if (acct.status === 'session-invalid') {
        text = '⚠ 会话已失效，请重新登录';
        cls = 'warn';
      } else {
        text = '○ 未登录';
        cls = '';
      }
      badge.textContent = text;
      badge.className = 'cfg-pat-hint' + (cls ? ' ' + cls : '');
    }

    // ---- 服务不可达提示 ----
    var svcEl = $('cfgAccountService');
    if (svcEl) {
      if (acct.serviceUnavailable) {
        svcEl.textContent = 'Rokit 账号服务当前不可达。**本地创作、作品与素材管理不受影响**，可稍后重试登录。';
        svcEl.className = 'cfg-pat-hint warn';
      } else {
        svcEl.textContent = '';
        svcEl.className = 'cfg-pat-hint';
      }
    }

    // ---- 加密存储不可用提示 ----
    var encEl = $('cfgAccountEncWarn');
    if (encEl) {
      if (!acct.encryptionAvailable) {
        encEl.textContent = '⚠ 当前系统无法安全保存账号令牌（系统级加密服务不可用）。为避免明文落盘，登录将被拒绝。请检查系统密钥服务后重试。';
        encEl.className = 'cfg-pat-hint warn';
      } else {
        encEl.textContent = '';
        encEl.className = 'cfg-pat-hint';
      }
    }

    // ---- 表单模式切换 ----
    var loginForm = $('cfgAccountLoginForm');
    var regForm = $('cfgAccountRegisterForm');
    if (loginForm) loginForm.style.display = acct.mode === 'login' ? '' : 'none';
    if (regForm) regForm.style.display = acct.mode === 'register' ? '' : 'none';

    var modeHint = $('cfgAccountModeHint');
    if (modeHint) {
      modeHint.textContent = acct.mode === 'login'
        ? '使用邮箱与密码登录 Rokit 账号。'
        : '还没有 Rokit 账号？填写邮箱获取验证码并注册。';
    }
  }

  // -------------------------------------------------------------------------
  // 与 Main 通信
  // -------------------------------------------------------------------------

  function refreshStatus() {
    if (!window.api || typeof window.api.accountStatus !== 'function') return Promise.resolve();
    return window.api.accountStatus().then(function (s) {
      acct.status = (s && s.status) || 'signed-out';
      acct.account = (s && s.account) || null;
      acct.permissions = (s && s.permissions) || [];
      acct.serviceUnavailable = !!(s && s.serviceUnavailable);
      acct.encryptionAvailable = !(s && s.encryptionAvailable === false);
      acct.apiBaseUrl = (s && s.apiBaseUrl) || '';
      acct.lastError = (s && s.error) || null;
      render();
      return s;
    }).catch(function (e) {
      // 账号服务不可用**不应**影响设置页其它部分
      acct.serviceUnavailable = true;
      render();
    });
  }

  function onActionResult(res, okMsg) {
    setBusy(false);
    if (res && res.ok) {
      setActiveHint(okMsg || '操作成功。', 'ok');
      return refreshStatus();
    }
    setActiveHint(friendlyError(res), 'warn');
    return refreshStatus();
  }

  // ---- 申请验证码 ----
  function requestCode() {
    var email = ($('cfgAccountEmailInput') && $('cfgAccountEmailInput').value || '').trim();
    if (!email) {
      setActiveHint('请先填写邮箱。', 'warn');
      return;
    }
    setBusy(true);
    setActiveHint('正在获取验证码…');
    window.api.accountRequestCode(email).then(function (res) {
      setBusy(false);
      if (res && res.ok) {
        var msg = '验证码已发送。';
        // 本机模拟邮件通道：服务端会直接把验证码一并返回，如实展示给用户。
        if (res.verificationCode) {
          msg += '（本机模拟邮件服务）验证码：' + res.verificationCode;
        }
        setActiveHint(msg, 'ok');
        var codeInput = $('cfgAccountCodeInput');
        if (codeInput && res.verificationCode) codeInput.value = res.verificationCode;
      } else {
        setActiveHint(friendlyError(res), 'warn');
      }
    }).catch(function () {
      setBusy(false);
      setActiveHint('获取验证码失败，请稍后重试。', 'warn');
    });
  }

  // ---- 注册 ----
  function doRegister() {
    var email = ($('cfgAccountEmailInput') && $('cfgAccountEmailInput').value || '').trim();
    var pw = ($('cfgAccountRegPasswordInput') && $('cfgAccountRegPasswordInput').value || '');
    var code = ($('cfgAccountCodeInput') && $('cfgAccountCodeInput').value || '').trim();
    if (!email) { setActiveHint('请填写邮箱。', 'warn'); return; }
    if (!pw) { setActiveHint('请填写密码。', 'warn'); return; }
    if (!code) { setActiveHint('请填写邮箱验证码。', 'warn'); return; }

    setBusy(true);
    setActiveHint('正在注册…');
    window.api.accountRegister({ email: email, password: pw, verificationCode: code }).then(function (res) {
      // 密码输入框立即清空（不留在 DOM 里）
      var pwEl = $('cfgAccountRegPasswordInput');
      if (pwEl) pwEl.value = '';
      onActionResult(res, '注册成功，已登录。');
    }).catch(function () {
      setBusy(false);
      var pwEl = $('cfgAccountRegPasswordInput');
      if (pwEl) pwEl.value = '';
      setActiveHint('注册失败，请稍后重试。', 'warn');
    });
  }

  // ---- 登录 ----
  function doLogin() {
    var email = ($('cfgAccountEmailInput') && $('cfgAccountEmailInput').value || '').trim();
    var pw = ($('cfgAccountPasswordInput') && $('cfgAccountPasswordInput').value || '');
    if (!email) { setActiveHint('请填写邮箱。', 'warn'); return; }
    if (!pw) { setActiveHint('请填写密码。', 'warn'); return; }

    setBusy(true);
    setActiveHint('正在登录…');
    window.api.accountLogin({ email: email, password: pw }).then(function (res) {
      var pwEl = $('cfgAccountPasswordInput');
      if (pwEl) pwEl.value = '';
      onActionResult(res, '登录成功。');
    }).catch(function () {
      setBusy(false);
      var pwEl = $('cfgAccountPasswordInput');
      if (pwEl) pwEl.value = '';
      setActiveHint('登录失败，请稍后重试。', 'warn');
    });
  }

  // ---- 退出登录 ----
  function doLogout() {
    setBusy(true);
    setActiveHint('正在退出…');
    window.api.accountLogout().then(function (res) {
      setBusy(false);
      var pwEl = $('cfgAccountPasswordInput');
      if (pwEl) pwEl.value = '';
      onActionResult(res, '已退出登录。');
    }).catch(function () {
      setBusy(false);
      onActionResult(null, '已退出登录。');
    });
  }

  // ---- 模式切换 ----
  function switchMode(mode) {
    acct.mode = (mode === 'register') ? 'register' : 'login';
    render();
  }

  // -------------------------------------------------------------------------
  // 绑定
  // -------------------------------------------------------------------------

  function bind() {
    var btnLogin = $('cfgAccountLoginBtn');
    if (btnLogin) btnLogin.onclick = doLogin;
    var btnReg = $('cfgAccountRegisterBtn');
    if (btnReg) btnReg.onclick = doRegister;
    var btnCode = $('cfgAccountCodeBtn');
    if (btnCode) btnCode.onclick = requestCode;
    var btnOut = $('cfgAccountLogoutBtn');
    if (btnOut) btnOut.onclick = doLogout;

    var tabLogin = $('cfgAccountTabLogin');
    if (tabLogin) tabLogin.onclick = function () { switchMode('login'); };
    var tabReg = $('cfgAccountTabRegister');
    if (tabReg) tabReg.onclick = function () { switchMode('register'); };

    // 回车快捷：登录表单回车 = 登录；注册表单回车 = 注册
    var emailEl = $('cfgAccountEmailInput');
    if (emailEl) {
      emailEl.onkeyup = function (e) {
        if (e.key !== 'Enter') return;
        if (acct.mode === 'register') doRegister(); else doLogin();
      };
    }
    var pwEl = $('cfgAccountPasswordInput');
    if (pwEl) {
      pwEl.onkeyup = function (e) {
        if (e.key !== 'Enter') return;
        doLogin();
      };
    }
    // 注册表单的密码框有独立 id（页面不允许重复 id）→ 单独绑定回车
    var regPwEl = $('cfgAccountRegPasswordInput');
    if (regPwEl) {
      regPwEl.onkeyup = function (e) {
        if (e.key !== 'Enter') return;
        doRegister();
      };
    }
    var codeEl = $('cfgAccountCodeInput');
    if (codeEl) {
      codeEl.onkeyup = function (e) {
        if (e.key !== 'Enter') return;
        doRegister();
      };
    }
  }

  // ---- 主进程推送状态变化（会话失效 / 被吊销 / 账号禁用）----
  function listenStatusPush() {
    if (!window.api || typeof window.api.onAccountStatusChanged !== 'function') return;
    window.api.onAccountStatusChanged(function (view) {
      if (!view) return;
      acct.status = view.status || acct.status;
      acct.account = view.account || null;
      acct.permissions = view.permissions || [];
      acct.serviceUnavailable = !!view.serviceUnavailable;
      acct.encryptionAvailable = !(view.encryptionAvailable === false);
      if (view.error) acct.lastError = view.error;
      render();
      // 会话失效 ⇒ 明确提示用户重新登录
      if (acct.status === 'session-invalid') {
        setActiveHint('登录会话已失效（可能已在其它设备登录，或账号状态有变化），请重新登录。', 'warn');
      }
    });
  }

  function init() {
    bind();
    listenStatusPush();
    render();
    refreshStatus();
  }

  // 暴露给 index.html（设置页打开时调用刷新）
  window.rokitAccountPanel = {
    refresh: refreshStatus,
    render: render,
    init: init
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
