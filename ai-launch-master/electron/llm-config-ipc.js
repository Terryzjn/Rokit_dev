'use strict';

// Rokit · LLM 自定义请求配置 IPC（第二阶段）
// 独立模块，避免改动既有 settings-ipc / secrets-ipc 的严格 3 频道契约。
// 通道只处理额外自定义请求 Header：
//   - 值只写入 secrets（OS 凭据管理器），永不返回给渲染层；
//   - 设置表只保存 Header 名称列表（custom_header_names），用于过滤与状态展示；
//   - 任何返回值、错误与日志都不包含 Header 值明文。

const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+\-.^_|~]+$/;
const RESERVED_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'content-type', 'content-length',
  'host', 'connection', 'cookie', 'set-cookie', 'transfer-encoding', 'upgrade'
]);

function normalizeHeaderName(name) {
  const s = String(name || '').trim();
  if (!s || s.length > 128 || !HEADER_NAME_RE.test(s)) return '';
  if (RESERVED_HEADERS.has(s.toLowerCase())) return '';
  return s;
}

function normalizeHeaders(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { headers: {}, names: [] };
  const headers = {};
  const names = [];
  const entries = Object.keys(input);
  if (entries.length > 32) return { headers: {}, names: [], error: 'too-many-headers' };
  for (const rawName of entries) {
    const name = normalizeHeaderName(rawName);
    const value = input[rawName];
    if (!name) return { headers: {}, names: [], error: 'invalid-header-name' };
    if (typeof value !== 'string' || /[\r\n]/.test(value) || value.length > 4096) {
      return { headers: {}, names: [], error: 'invalid-header-value' };
    }
    if (!value) continue;
    headers[name] = value;
    names.push(name);
  }
  return { headers: headers, names: names };
}

function parseHeaderNames(raw) {
  if (Array.isArray(raw)) raw = raw.join(',');
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map(function (x) { return normalizeHeaderName(x); }).filter(Boolean);
    }
  } catch (_e) {}
  return raw.split(',').map(function (x) { return normalizeHeaderName(x); }).filter(Boolean);
}

function mergeHeaderList(a, b) {
  const out = [];
  const seen = new Set();
  (a || []).concat(b || []).forEach(function (name) {
    const n = normalizeHeaderName(name);
    const k = n.toLowerCase();
    if (!n || seen.has(k)) return;
    seen.add(k);
    out.push(n);
  });
  return out;
}

function persistHeaderNamesToSettings(getStore, names) {
  const store = getStore && getStore();
  if (!store || typeof store.getSettings !== 'function' || typeof store.saveSettings !== 'function') return false;
  const current = store.getSettings() || {};
  const next = {};
  ['provider', 'base_url', 'model', 'api_path', 'auth_type', 'auth_header_name',
    'auth_query_param', 'custom_header_names', 'max_tokens_field', 'omit_temperature'
  ].forEach(function (k) { if (current[k] !== undefined && current[k] !== null) next[k] = current[k]; });
  next.custom_header_names = JSON.stringify(names || []);
  store.saveSettings(next);
  return true;
}

function registerLlmConfigIpc(ipcMain, deps) {
  deps = deps || {};
  const secrets = deps.secrets;
  const getStore = deps.getStore;

  ipcMain.handle('llm-config:status', async () => {
    const store = getStore && getStore();
    const settings = store && typeof store.getSettings === 'function' ? (store.getSettings() || {}) : {};
    const headerNames = parseHeaderNames(settings.custom_header_names);
    let hasNative = false;
    if (secrets && typeof secrets.hasNative === 'function') {
      try { hasNative = !!secrets.hasNative(); } catch (_e) {}
    }
    return { hasNative: hasNative, headerNames: headerNames, hasCustomHeaders: headerNames.length > 0 };
  });

  ipcMain.handle('llm-config:set-custom-headers', async (_e, input) => {
    if (!secrets || typeof secrets.setCustomHeaders !== 'function') {
      return { ok: false, persisted: false, error: 'secrets-unavailable', headerNames: [] };
    }
    const norm = normalizeHeaders(input);
    if (norm.error) return { ok: false, persisted: false, error: norm.error, headerNames: [] };
    if (!norm.names.length) {
      const store = getStore && getStore();
      const settings = store && typeof store.getSettings === 'function' ? (store.getSettings() || {}) : {};
      return { ok: true, persisted: true, headerNames: parseHeaderNames(settings.custom_header_names || '') };
    }
    const persisted = !!(await secrets.setCustomHeaders(norm.headers, { merge: true }));
    if (!persisted) {
      return { ok: false, persisted: false, error: 'keytar-unavailable', headerNames: [] };
    }
    let mergedNames = norm.names;
    if (secrets && typeof secrets.getCustomHeaders === 'function') {
      try {
        const all = await secrets.getCustomHeaders();
        mergedNames = mergeHeaderList(Object.keys(all || {}), []);
      } catch (_e) {}
    }
    persistHeaderNamesToSettings(getStore, mergedNames);
    return { ok: true, persisted: true, headerNames: mergedNames };
  });

  ipcMain.handle('llm-config:clear-custom-headers', async () => {
    if (!secrets || typeof secrets.clearCustomHeaders !== 'function') {
      return { ok: false, error: 'secrets-unavailable' };
    }
    await secrets.clearCustomHeaders();
    persistHeaderNamesToSettings(getStore, []);
    return { ok: true, headerNames: [] };
  });
}

module.exports = { registerLlmConfigIpc };
