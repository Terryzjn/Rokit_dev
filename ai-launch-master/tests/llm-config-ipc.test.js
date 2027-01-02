'use strict';

// ROKIT-AI-PROVIDER-REPAIR-PHASE2-001
// llm-config IPC 与 settings IPC 安全边界：Header 值仅存安全存储、设置只存名称、错误不泄露值。

const { registerLlmConfigIpc } = require('../electron/llm-config-ipc');
const { registerSettingsIpc } = require('../electron/settings-ipc');

function createIpcMain() {
  const handlers = Object.create(null);
  return {
    handlers: handlers,
    handle: function (channel, fn) { handlers[channel] = fn; }
  };
}

function makeSecrets(options) {
  options = options || {};
  let map = {};
  if (options.initial) map = Object.assign({}, options.initial);
  return {
    _dump: function () { return Object.assign({}, map); },
    hasNative: function () { return true; },
    getCustomHeaders: async function () { return Object.assign({}, map); },
    setCustomHeaders: async function (headers, opts) {
      if (options.fail) return false;
      const merge = !(opts && opts.merge === false);
      const next = merge ? Object.assign({}, map) : {};
      Object.keys(headers || {}).forEach(function (k) {
        if (typeof headers[k] === 'string' && headers[k]) next[k] = headers[k];
      });
      map = next;
      return true;
    },
    clearCustomHeaders: async function () { map = {}; return true; }
  };
}

function makeStore() {
  let settings = {
    provider: 'custom',
    base_url: 'https://proxy.example/v1',
    model: 'custom-model',
    api_path: '/chat/completions',
    auth_type: 'bearer',
    auth_header_name: '',
    auth_query_param: '',
    custom_header_names: '',
    max_tokens_field: '',
    omit_temperature: ''
  };
  return {
    getSettings: function () { return Object.assign({}, settings); },
    saveSettings: function (s) {
      Object.keys(s || {}).forEach(function (k) {
        if (k !== 'api_key') settings[k] = s[k];
      });
      return Object.assign({}, settings);
    }
  };
}

describe('llm-config IPC · 额外请求 Header', () => {
  it('status 只返回 Header 名称与状态，不返回任何 Header 值', async () => {
    const secrets = makeSecrets({ initial: { 'X-Trace-Id': 'trace-secret' } });
    const store = makeStore();
    store.saveSettings({ custom_header_names: JSON.stringify(['X-Trace-Id']) });
    const ipc = createIpcMain();
    registerLlmConfigIpc(ipc, { secrets: secrets, getStore: function () { return store; } });

    const st = await ipc.handlers['llm-config:status']();
    expect(st.hasNative).toBe(true);
    expect(st.headerNames).toEqual(['X-Trace-Id']);
    expect(st.hasCustomHeaders).toBe(true);
    expect(JSON.stringify(st)).not.toContain('trace-secret');
  });

  it('set-custom-headers 写入安全存储与名称列表，返回值不含 Header 值', async () => {
    const secrets = makeSecrets();
    const store = makeStore();
    const ipc = createIpcMain();
    registerLlmConfigIpc(ipc, { secrets: secrets, getStore: function () { return store; } });

    const r = await ipc.handlers['llm-config:set-custom-headers'](null, { 'X-Trace-Id': 'trace-secret' });
    expect(r.ok).toBe(true);
    expect(r.persisted).toBe(true);
    expect(r.headerNames).toEqual(['X-Trace-Id']);
    expect(JSON.stringify(r)).not.toContain('trace-secret');
    expect(secrets._dump()).toEqual({ 'X-Trace-Id': 'trace-secret' });
    expect(JSON.parse(store.getSettings().custom_header_names)).toEqual(['X-Trace-Id']);
    expect(JSON.stringify(store.getSettings())).not.toContain('trace-secret');
  });

  it('重复设置会合并新旧名称', async () => {
    const secrets = makeSecrets();
    const store = makeStore();
    const ipc = createIpcMain();
    registerLlmConfigIpc(ipc, { secrets: secrets, getStore: function () { return store; } });

    await ipc.handlers['llm-config:set-custom-headers'](null, { 'X-A': 'v1' });
    const r2 = await ipc.handlers['llm-config:set-custom-headers'](null, { 'X-B': 'v2' });
    expect(r2.headerNames).toEqual(['X-A', 'X-B']);
    expect(secrets._dump()).toEqual({ 'X-A': 'v1', 'X-B': 'v2' });
    expect(JSON.parse(store.getSettings().custom_header_names)).toEqual(['X-A', 'X-B']);
  });

  it('非法 Header 名 / 保留 Header / 换行值被拒绝且不写入', async () => {
    const secrets = makeSecrets();
    const store = makeStore();
    const ipc = createIpcMain();
    registerLlmConfigIpc(ipc, { secrets: secrets, getStore: function () { return store; } });

    for (const bad of [
      { 'Bad Header': 'v' },
      { Authorization: 'Bearer x' },
      { 'Content-Type': 'text/plain' },
      { 'X-Bad': 'line1\nline2' }
    ]) {
      const r = await ipc.handlers['llm-config:set-custom-headers'](null, bad);
      expect(r.ok).toBe(false);
      expect(r.persisted).toBe(false);
    }
    expect(secrets._dump()).toEqual({});
    expect(store.getSettings().custom_header_names).toBe('');
  });

  it('安全存储写入失败时返回失败且不更新名称列表', async () => {
    const secrets = makeSecrets({ fail: true });
    const store = makeStore();
    const ipc = createIpcMain();
    registerLlmConfigIpc(ipc, { secrets: secrets, getStore: function () { return store; } });

    const r = await ipc.handlers['llm-config:set-custom-headers'](null, { 'X-A': 'v1' });
    expect(r.ok).toBe(false);
    expect(r.persisted).toBe(false);
    expect(r.error).toBe('keytar-unavailable');
    expect(store.getSettings().custom_header_names).toBe('');
  });

  it('clear-custom-headers 清空安全存储与名称列表', async () => {
    const secrets = makeSecrets({ initial: { 'X-A': 'v1' } });
    const store = makeStore();
    store.saveSettings({ custom_header_names: JSON.stringify(['X-A']) });
    const ipc = createIpcMain();
    registerLlmConfigIpc(ipc, { secrets: secrets, getStore: function () { return store; } });

    const r = await ipc.handlers['llm-config:clear-custom-headers']();
    expect(r.ok).toBe(true);
    expect(r.headerNames).toEqual([]);
    expect(secrets._dump()).toEqual({});
    expect(store.getSettings().custom_header_names).toBe('[]');
  });

  it('空对象输入不写入也不清除已有 Header', async () => {
    const secrets = makeSecrets({ initial: { 'X-A': 'v1' } });
    const store = makeStore();
    store.saveSettings({ custom_header_names: JSON.stringify(['X-A']) });
    const ipc = createIpcMain();
    registerLlmConfigIpc(ipc, { secrets: secrets, getStore: function () { return store; } });

    const r = await ipc.handlers['llm-config:set-custom-headers'](null, {});
    expect(r.ok).toBe(true);
    expect(r.headerNames).toEqual(['X-A']);
    expect(secrets._dump()).toEqual({ 'X-A': 'v1' });
  });
});

describe('settings IPC · 可选字段透传且不泄露密钥', () => {
  function makeSettingsIpc(initial) {
    const ipc = createIpcMain();
    let current = Object.assign({
      provider: 'custom',
      base_url: 'https://proxy.example/v1',
      model: 'custom-model',
      api_key: 'legacy-plain-key',
      api_path: '/chat/completions',
      auth_type: 'header',
      auth_header_name: 'x-api-key',
      auth_query_param: '',
      custom_header_names: JSON.stringify(['X-Trace-Id']),
      max_tokens_field: 'max_tokens',
      omit_temperature: '1',
      updated_at: ''
    }, initial || {});
    const store = {
      getSettings: function () { return Object.assign({}, current); },
      saveSettings: function (s) { current = Object.assign({}, current, s); return Object.assign({}, current); }
    };
    registerSettingsIpc(ipc, { getStore: function () { return store; } });
    return { ipc: ipc, getCurrent: function () { return current; } };
  }

  it('settings:get 不返回 api_key，也不返回任何额外 Header 值', async () => {
    const h = makeSettingsIpc();
    const out = await h.ipc.handlers['settings:get']();
    expect('api_key' in out).toBe(false);
    expect(out.api_path).toBe('/chat/completions');
    expect(out.auth_type).toBe('header');
    expect(out.custom_header_names).toBe(JSON.stringify(['X-Trace-Id']));
    expect(JSON.stringify(out)).not.toContain('legacy-plain-key');
  });

  it('settings:save 剥离 api_key 并保留第二阶段可选字段', async () => {
    const h = makeSettingsIpc();
    await h.ipc.handlers['settings:save'](null, {
      provider: 'custom',
      base_url: 'https://proxy.example/v2',
      model: 'm2',
      api_key: 'should-strip',
      api_path: 'https://full.example/v1/chat/completions',
      auth_type: 'query',
      auth_header_name: '',
      auth_query_param: 'api_key',
      custom_header_names: '[]',
      max_tokens_field: 'max_completion_tokens',
      omit_temperature: '0'
    });
    const cur = h.getCurrent();
    expect(cur.api_path).toBe('https://full.example/v1/chat/completions');
    expect(cur.auth_type).toBe('query');
    expect(cur.auth_query_param).toBe('api_key');
    expect(cur.max_tokens_field).toBe('max_completion_tokens');
    expect(cur.omit_temperature).toBe('0');
    expect(cur.api_key).not.toBe('should-strip');
  });
});
