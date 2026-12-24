// Rokit · 微信凭据 IPC 注册
// 从 main.js 抽出的 wechat:credentials-* 通道；
// credentialStore / directWechatRead / secretKeys 均由调用方注入，
// 不直接依赖 Electron、safeStorage、keytar 或数据库，便于行为测试。
//
// ★ 安全边界（任务 ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001 §4）
//   Renderer **只能**：
//     · wechat:credentials-save   —— 提交新凭据
//     · wechat:credentials-clear  —— 删除凭据
//     · wechat:credentials-status —— 查询「是否已配置」
//   Renderer **不能**读到真实 AppID / AppSecret：
//     · `wechat:credentials-load` 通道**已整体移除**（它曾把明文回传给 Renderer，违反 §4.5 / §4.7）。
//     · status 只返回布尔值 / 缺失字段名，绝不返回真实值。
//     · 解密只在 Electron Main 内进行（credentialStore.loadCredentials），微信接口调用也在 Main。
//
// 行为约定（与拆分前保持一致，勿加额外逻辑）：
//   - handler 原本都没有 try/catch：异常继续以 rejected Promise 向上传播
//     （唯一例外：safeStorage 不可用时 save 会抛 code='SAFE_STORAGE_UNAVAILABLE'，
//       由上层转换成用户可读提示 —— 不是静默降级，明文不会被写入）
//   - 不写日志（凭据相关日志一律脱敏，且只在本模块之外的 store 层记录）
'use strict';

function registerWechatCredentialsIpc(ipcMain, deps) {
  deps = deps || {};
  const credentialStore = deps.credentialStore;
  // 主进程内部读凭据（供微信接口调用）—— 绝不跨 IPC 边界返回给 Renderer
  const directWechatRead = deps.directWechatRead;
  const secretKeys = deps.secretKeys;

  ipcMain.handle('wechat:credentials-status', async () => {
    // 只暴露「是否已配置」+ 加密能力状态，不含任何真实凭据
    const status = await credentialStore.getStatus();
    return {
      hasAppId: status.hasAppId,
      hasAppSecret: status.hasAppSecret,
      hasThumbMediaId: status.hasThumbMediaId,
      missing: status.missing,
      configured: status.configured,
      // persisted = 凭据确实落到本机受保护的位置（safeStorage 密文）
      persisted: status.persisted,
      // encryptionAvailable=false ⇒ 当前系统无法安全保存凭据（任务 §6）
      encryptionAvailable: status.encryptionAvailable,
      encryptionBackend: status.encryptionBackend,
      error: status.error
    };
  });

  // ★ `wechat:credentials-load` 已移除 —— 它会把明文 AppID / AppSecret 回传给 Renderer。
  //   需要真实凭据的调用方（微信接口）一律在 Main 内部走 directWechatRead()。

  ipcMain.handle('wechat:credentials-save', async (_e, values) => {
    const input = values || {};
    // 空字段 = 保留原值（Renderer 不再回填明文，用户不改就不该覆盖）
    const patch = {};
    for (const field of Object.keys(secretKeys)) {
      const value = String(input[field] || '').trim();
      if (value) patch[field] = value;
    }
    if (!patch.appId && !patch.appSecret && !patch.thumbMediaId) {
      // 没有任何字段被修改 ⇒ 不写盘（幂等，避免无谓的加密 / 落库）
      const status = await credentialStore.getStatus();
      return {
        ok: true,
        persisted: status.persisted,
        encrypted: true,
        changed: false,
        encryptionAvailable: status.encryptionAvailable,
        encryptionBackend: status.encryptionBackend,
        error: status.error
      };
    }
    // safeStorage 不可用时 credentialStore.saveCredentials 抛 SAFE_STORAGE_UNAVAILABLE
    //   ⇒ 明文不会被写入，异常向上传播，由 main 层转成用户可读提示。
    const r = await credentialStore.saveCredentials(patch);
    return {
      ok: true,
      persisted: r.persisted,
      encrypted: r.encrypted === true,
      changed: true,
      encryptionAvailable: true,
      encryptionBackend: credentialStore.encryptionBackendName(),
      error: null
    };
  });

  ipcMain.handle('wechat:credentials-clear', async () => {
    // 主存密文 + keytar 镜像 + 旧明文槽位一并删除（任务 §4.9）
    await credentialStore.clearCredentials();
    return { ok: true };
  });

  // 供 main.js 内部其它链路使用（例如计划执行器）—— 不注册为 IPC 通道。
  // 暴露在返回对象上只是为了让调用方能复用同一份读取实现；它**不会**被 preload 暴露。
}

module.exports = { registerWechatCredentialsIpc };
