'use strict';
// Rokit · 阶段 7 IPC 注册（统计授权 / 标签统计 / 客户端版本）
//
// ═══ 任务 ═══
// 任务 ROKIT-STAGE7-OPERATIONS-STATISTICS-MANAGEMENT-001 §三 / §六。
//
// ═══ 安全边界 ═══
//   Renderer 只能：
//     · stat:consent-get    查询当前授权状态
//     · stat:consent-set    开启 / 关闭授权（**必须联网**，服务端是权威）
//     · stat:tag-record     记录一次标签使用（未授权 ⇒ Main 直接拒绝，**不发请求**）
//     · version:latest      查询最新可用版本
//   Renderer **不能**：
//     · 拿到任何账号 Token（**没有**任何 load 类通道）
//     · 直接读写本地授权存储（只在 Main 内）
//     · 绕过授权直接上传标签（Main 与服务端**双重**把关）

/**
 * @param {import('electron').IpcMain} ipcMain
 * @param {object} deps
 * @param {object} deps.consent  stat-consent 模块
 * @param {object} deps.tagStats tag-stats 模块
 */
function registerStage7Ipc(ipcMain, deps) {
  deps = deps || {};
  const consent = deps.consent;
  const tagStats = deps.tagStats;

  /** 当前授权状态。 */
  ipcMain.handle('stat:consent-get', async () => {
    try {
      return { ok: true, state: consent.getConsent() };
    } catch (e) {
      return { ok: false, state: consent.getConsent(), message: String((e && e.message) || e) };
    }
  });

  /**
   * 更新授权状态。
   *
   * ★ 服务端是权威；服务端不可达时只更新本地并回报 `synced:false`。
   */
  ipcMain.handle('stat:consent-set', async (_e, payload) => {
    const p = payload || {};
    try {
      const r = await consent.updateConsent({
        analyticsEnabled: p.analyticsEnabled,
        tagStatsEnabled: p.tagStatsEnabled
      });
      return r;
    } catch (e) {
      return { ok: false, state: consent.getConsent(), message: String((e && e.message) || e) };
    }
  });

  /**
   * 记录一次标签使用。
   *
   * ★ 未授权 ⇒ Main **直接拒绝**（不发任何请求）。
   * ★ 失败时如实回报，**绝不**假装成功。
   */
  ipcMain.handle('stat:tag-record', async (_e, payload) => {
    const p = payload || {};
    try {
      return await tagStats.recordTagUse(p.tagName, p.platform, p.occurredAt);
    } catch (e) {
      return { ok: false, message: String((e && e.message) || e) };
    }
  });

  /** 查询最新可用客户端版本（只查版本信息，不下载任何文件）。 */
  ipcMain.handle('version:latest', async (_e, payload) => {
    const p = payload || {};
    try {
      return await consent.fetchLatestVersion(p.channel || 'stable');
    } catch (e) {
      return { ok: false, latest: null, message: String((e && e.message) || e) };
    }
  });
}

module.exports = { registerStage7Ipc };
