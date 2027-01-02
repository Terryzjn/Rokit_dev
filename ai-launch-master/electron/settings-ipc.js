// Rokit · 设置 / LLM IPC 注册
// 从 main.js 抽出的 settings:get / settings:save / llm:generate 三个通道；
// store 与 chatComplete 由调用方注入，不直接依赖 Electron 或数据库，便于行为测试。
//
// 行为约定：
//   - store 必须在每次 handler 调用时经 getStore() 读取：注册发生在 store 创建之前
//   - settings:get / settings:save 保持同步；llm:generate 保持 async
//   - 安全边界：settings:get 永不把 api_key 明文返回渲染层；settings:save 不接收 api_key
//   - 不写日志，不新增异常捕获（异常原样传播给渲染层）
'use strict';

function stripSecretFromSettings(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return s;
  const out = Object.assign({}, s);
  // API Key 只能经 secrets:set-api-key 写入 keytar；设置通道不接受/不回传明文 Key。
  delete out.api_key;
  return out;
}

// Phase 1: non-sensitive AI credential references for OpenAI / Gemini pilots are
// stored in settings_kv (never in the settings row, never containing secrets).
function readCredentialRefs(store) {
  if (!store || typeof store.getSettingKv !== 'function') return null;
  let raw;
  try {
    raw = store.getSettingKv('aiCredentialRefs');
  } catch (_e) {
    return { __invalidCredentialRefs: true };
  }
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_e) {
    return { __invalidCredentialRefs: true };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { __invalidCredentialRefs: true };
  }
  const out = {};
  Object.keys(parsed).forEach(function (k) {
    const v = parsed[k];
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      // Preserve malformed explicit entries so consumers fail closed instead of
      // silently treating the provider as unconfigured and using legacy keys.
      out[k] = v;
      return;
    }
    const credentialId = typeof v.credentialId === 'string' ? v.credentialId.trim() : '';
    const issuer = typeof v.issuer === 'string' ? v.issuer.trim() : '';
    if (credentialId && issuer) out[k] = { credentialId: credentialId, issuer: issuer };
    else out[k] = v;
  });
  return Object.keys(out).length ? out : null;
}

function withCredentialRefs(store, settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings;
  const refs = readCredentialRefs(store);
  if (!refs) return settings;
  const out = Object.assign({}, settings);
  out.credentialRefs = refs;
  return out;
}

function registerSettingsIpc(ipcMain, deps) {
  deps = deps || {};
  const getStore = deps.getStore;
  const chatComplete = deps.chatComplete;
  const chatCompleteDetailed = deps.chatCompleteDetailed;

  ipcMain.handle('settings:get', () => {
    const store = getStore();
    return stripSecretFromSettings(withCredentialRefs(store, store.getSettings()));
  });

  ipcMain.handle('settings:save', (_e, s) => getStore().saveSettings(stripSecretFromSettings(s)));

  ipcMain.handle('llm:generate', async (_e, req) => {
    // v1.5：不再依赖 settings.api_key；llm.chatComplete 内部已统一走 secrets
    const store = getStore();
    const settings = withCredentialRefs(store, store.getSettings());
    // 只有显式请求元数据且注入了详细实现时才返回结构化结果；
    // 既有调用方（不带 withMetadata）仍走 chatComplete -> 字符串/抛错。
    if (req && req.withMetadata === true && typeof chatCompleteDetailed === 'function') {
      return chatCompleteDetailed(settings, req);
    }
    return chatComplete(settings, req);
  });
}

module.exports = { registerSettingsIpc };
