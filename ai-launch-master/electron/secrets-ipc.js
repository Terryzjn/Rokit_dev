// Rokit · 通用 API Key 凭据 IPC 注册
// 从 main.js 抽出的 secrets:set-api-key / secrets:clear-api-key / secrets:status 三个通道；
// secrets 与 getStore 由调用方注入，不直接依赖 Electron、keytar 或数据库，便于行为测试。
//
// 行为约定（与拆分前保持一致，勿加额外逻辑）：
//   - store 必须在每次 handler 调用时经 getStore() 读取：注册发生在 store 创建之前
//   - 三个 handler 均为 async，除局部 try/catch 外不新增异常捕获
//   - 不写日志
'use strict';

function resolveLegacyLockProvider(deps) {
  if (deps && typeof deps.acquireLegacyLock === 'function') {
    return function (key, opts) { return deps.acquireLegacyLock(key, opts); };
  }
  const provider = deps && (deps.legacyLockManager || deps.legacyLock) || null;
  if (provider && typeof provider.acquire === 'function') {
    return function (key, opts) { return provider.acquire(key, opts); };
  }
  if (typeof provider === 'function') {
    return function (key, opts) { return provider(key, opts); };
  }
  return null;
}

function registerSecretsIpc(ipcMain, deps) {
  deps = deps || {};
  const secrets = deps.secrets;
  const getStore = deps.getStore;
  // The llm-api-key legacy slot has its own lock key ('llm-api-key') in the
  // same shared Legacy Lock Manager used by Resolver/Coordinator migrations.
  // It never relaxes or widens voice-cred:* semantics; voice migration may
  // read llm-api-key only when the user explicitly confirms it.
  const acquireLegacyLock = resolveLegacyLockProvider(deps);
  const legacyLockTimeoutMs = typeof deps.legacyLockTimeoutMs === 'number' && deps.legacyLockTimeoutMs > 0
    ? deps.legacyLockTimeoutMs
    : undefined;

  async function withLlmLegacyLock(fn) {
    if (!acquireLegacyLock) return fn();
    const acquireOpts = {};
    if (legacyLockTimeoutMs !== undefined) acquireOpts.timeoutMs = legacyLockTimeoutMs;
    let lock = null;
    try {
      lock = await acquireLegacyLock('llm-api-key', acquireOpts);
    } catch (_e) {
      lock = null;
    }
    if (!lock || !lock.ok) {
      return { ok: false, persisted: false, error: (lock && lock.reasonCode) || 'legacy_lock_unavailable' };
    }
    try {
      return await fn();
    } finally {
      if (typeof lock.release === 'function') {
        try { await lock.release(); } catch (_e) { /* release must not mask result */ }
      }
    }
  }

  ipcMain.handle('secrets:set-api-key', async (_e, value) => {
    if (!value) return { ok: false, error: 'empty-key' };
    return withLlmLegacyLock(async () => {
      const persisted = !!(await secrets.setApiKey(String(value)));
      // 安全约束：只有确认写入 OS 凭据管理器成功后才清空 SQLite 历史明文。
      // keytar 不可用/写入失败时必须保留旧值，并且不得返回成功。
      if (!persisted) {
        return { ok: false, persisted: false, error: 'keytar-unavailable' };
      }
      const store = getStore();
      if (store && typeof store.clearPlaintextApiKey === 'function') {
        try { store.clearPlaintextApiKey(); } catch (_e) {}
      }
      return { ok: true, persisted: true };
    });
  });

  ipcMain.handle('secrets:clear-api-key', async () => {
    return withLlmLegacyLock(async () => {
      await secrets.clearApiKey();
      // 显式清除 Key：同时清掉 SQLite 中可能遗留的旧明文，避免清空后又被回退读取。
      const store = getStore();
      if (store && typeof store.clearPlaintextApiKey === 'function') {
        try { store.clearPlaintextApiKey(); } catch (_e) {}
      }
      return { ok: true };
    });
  });

  // keytar 加载失败时的错误文案。
  // 注意：keytar **正常加载**时 secrets._keytarError() 返回 null（secrets.js 里
  // keytarLoadError 初值就是 null），旧写法直接读 `.message` 会抛 TypeError，
  // 使 secrets:status 这个 IPC 每次都失败，渲染端因此拿不到「已配置 / 未配置」状态。
  // 这里做空值 + 异常双重兜底。
  function keytarErrorMessage() {
    try {
      const err = typeof secrets._keytarError === 'function' ? secrets._keytarError() : null;
      if (!err) return '';
      return String(err.message || err);
    } catch (_e) { return ''; }
  }

  ipcMain.handle('secrets:status', async () => {
    const hasNative = secrets.hasNative();
    const apiKey = await secrets.getApiKey();
    return {
      hasNative: hasNative,
      hasApiKey: !!apiKey,
      keytarError: keytarErrorMessage()
    };
  });
}

module.exports = { registerSecretsIpc };
