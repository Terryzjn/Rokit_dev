'use strict';
// Rokit · Rokit 账号 IPC 注册
//
// 从 main.js 抽出的 account:* 通道；session / credentialStore 均由调用方注入，
// 不直接依赖 Electron、safeStorage、fetch 或数据库，便于行为测试。
//
// ★ 安全边界（任务 ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001 §3.2 / §3.3 / §4）
//
//   Renderer **只能**表达意图，**拿不到**任何认证凭据：
//     · account:status            —— 查询登录状态（不含 Token）
//     · account:request-code      —— 申请邮箱验证码
//     · account:register          —— 注册
//     · account:login             —— 登录
//     · account:logout            —— 退出登录
//     · account:permissions       —— 当前账号的功能权限
//
//   Renderer **不能**：
//     · 读取 Access Token / Refresh Token（**没有任何** load 类通道）；
//     · 自行构造或修改认证状态（认证状态只在 Main 内，Renderer 只能触发动作）；
//     · 拿到 safeStorage 密文或明文；
//     · 直接访问账号平台（HTTP 全在 Main）。
//
//   返回值统一形状：{ ok, code, kind, message, status, retryable, ... }
//   `kind` 让 Renderer 按错误类别分支，而不是解析文案（与平台侧口径一致）。
//
// 行为约定（与项目既有 IPC 模块一致，勿加额外逻辑）：
//   - handler 不吞异常：真实失败以 rejected Promise 向上传播；
//   - 但**网络 / 服务端错误**由 session 模块归一成 { ok:false, kind, message }
//     返回（不是抛异常）—— 因为这些是**预期的**业务结果，UI 需要展示它们；
//   - 凭据绝不写日志。

/**
 * @param {import('electron').IpcMain} ipcMain
 * @param {object} deps
 * @param {object} deps.session        account-session 模块
 * @param {object} deps.credentialStore account-credential-store 模块
 */
function registerAccountIpc(ipcMain, deps) {
  deps = deps || {};
  const session = deps.session;
  const credentialStore = deps.credentialStore;

  /** 登录状态（不含任何凭据）。 */
  ipcMain.handle('account:status', async () => {
    const view = session.getStatusView();
    return {
      ok: true,
      status: view.status,
      account: view.account,
      sessionId: view.sessionId,
      permissions: view.permissions,
      serviceUnavailable: view.serviceUnavailable,
      error: view.error,
      encryptionAvailable: view.encryptionAvailable,
      encryptionBackend: view.encryptionBackend,
      apiBaseUrl: view.apiBaseUrl
    };
  });

  /** 申请邮箱验证码。 */
  ipcMain.handle('account:request-code', async (_e, payload) => {
    const input = payload || {};
    return session.requestVerificationCode({ email: String(input.email || '') });
  });

  /** 注册（邮箱 + 密码 + 验证码）。 */
  ipcMain.handle('account:register', async (_e, payload) => {
    const input = payload || {};
    return session.register({
      email: String(input.email || ''),
      password: String(input.password || ''),
      verificationCode: String(input.verificationCode || '')
    });
  });

  /** 登录（邮箱 + 密码）。 */
  ipcMain.handle('account:login', async (_e, payload) => {
    const input = payload || {};
    return session.login({
      email: String(input.email || ''),
      password: String(input.password || '')
    });
  });

  /** 退出登录（吊销服务端会话 + 清除本地凭据）。 */
  ipcMain.handle('account:logout', async () => {
    return session.logout();
  });

  /** 当前账号的功能权限（服务端真实判定）。 */
  ipcMain.handle('account:permissions', async () => {
    const permissions = await session.loadPermissions();
    return { ok: true, permissions: permissions };
  });

  /**
   * 账号凭据存储能力（**不含任何凭据**）。
   * 供 UI 判断「本机能否安全保存账号令牌」。
   */
  ipcMain.handle('account:storage-status', async () => {
    const status = await credentialStore.getStatus();
    return {
      ok: true,
      hasCredentials: status.hasCredentials,
      persisted: status.persisted,
      encryptionAvailable: status.encryptionAvailable,
      encryptionBackend: status.encryptionBackend,
      error: status.error
    };
  });
}

module.exports = { registerAccountIpc };
