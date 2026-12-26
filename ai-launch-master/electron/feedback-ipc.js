// Rokit · 反馈 IPC 注册（旧版 AI 反馈分析）
//
// 从 main.js 抽出的 feedback:* 五个通道；store / collector / analyzer / LLM
// 均由调用方注入，不直接依赖 Electron 或数据库，便于行为测试。
//
// ★ v1.34（ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001）：**通道改名**为
//   `feedback:legacy-ai:*`。
//
//   原因：阶段 6 的「用户反馈系统」（`electron/message-ipc.js`）注册了
//   `feedback:list`（账号反馈工单），与本模块的 `feedback:list`
//   （**本地 AI 反馈分析**列表，按 workId 过滤）**同名**。
//   Electron 的 `ipcMain.handle` 对同一通道**只允许注册一次**，
//   第二次注册会抛：
//     Error: Attempted to register a second handler for 'feedback:list'
//   ⇒ 应用在 `app.whenReady()` 之前就抛异常退出，**窗口永不出现**。
//   （这是阶段 3～7 实机测试前的启动阻塞之一。）
//
//   处理方式（**改名而非删除**）：
//   · 本模块的旧通道整体改名到 `feedback:legacy-ai:` 命名空间；
//   · 阶段 6 的 `feedback:list` **原样保留**（它是当前在用的实现）；
//   · 旧功能的 preload 键同步改名，避免 preload 层出现**同名键互相覆盖**。
//
//   ★ 旧 AI 反馈功能的**有效调用方核对**（2026-12-26 实测）：
//     `index.html` 与 `renderer-utils/*.js` 中对
//     `feedbackCollect` / `feedbackAnalyze` / `feedbackListClusters` /
//     `feedbackSummarize` 的引用数**均为 0** —— 该功能当前**没有界面入口**，
//     但其 store 方法（`upsertFeedback` / `listFeedback` /
//     `listFeedbackClusters`）与本模块的**行为测试**仍然保留，
//     ⇒ 采用改名而非删除，**保留既有能力与测试覆盖**。
'use strict';

/** 旧版 AI 反馈通道的命名空间（避免与阶段 6 的账号反馈通道冲突）。 */
const LEGACY_NS = 'feedback:legacy-ai';

function registerFeedbackIpc(ipcMain, deps) {
  deps = deps || {};
  const getStore = deps.getStore;
  const collector = deps.collector;
  const analyzer = deps.analyzer;
  const chatComplete = deps.chatComplete;

  ipcMain.handle(LEGACY_NS + ':collect', async (_e, payload) => {
    if (!payload || !payload.work) return { ok: false, error: 'no-work' };
    try {
      const r = await collector.collectForWork(payload.work, payload.opts || {});
      const store = getStore();
      if (r.items && r.items.length && store && typeof store.upsertFeedback === 'function') {
        const n = store.upsertFeedback(r.items);
        return { ok: true, inserted: n, notes: r.notes || {} };
      }
      return { ok: true, inserted: 0, notes: r.notes || {} };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle(LEGACY_NS + ':analyze', async (_e, payload) => {
    if (!payload || !payload.workId) return { ok: false, error: 'no-work-id' };
    try {
      const store = getStore();
      const r = await analyzer.analyzeForWork(store, payload.workId, {
        llm: function (req) { return chatComplete(getStore().getSettings(), req); },
        maxItems: payload.maxItems || 100,
        clusterThreshold: payload.clusterThreshold
      });
      return { ok: true, clusters: r.clusters.length, updated: r.updated };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle(LEGACY_NS + ':list', (_e, payload) => {
    const store = getStore();
    if (!store || typeof store.listFeedback !== 'function') return [];
    return store.listFeedback(payload && payload.workId);
  });

  ipcMain.handle(LEGACY_NS + ':list-clusters', (_e, payload) => {
    const store = getStore();
    if (!store || typeof store.listFeedbackClusters !== 'function') return [];
    return store.listFeedbackClusters(payload && payload.workId);
  });

  ipcMain.handle(LEGACY_NS + ':summarize', (_e, payload) => {
    return analyzer.summarizeForIpc(getStore(), payload && payload.workId);
  });
}

module.exports = { registerFeedbackIpc, LEGACY_NS };
