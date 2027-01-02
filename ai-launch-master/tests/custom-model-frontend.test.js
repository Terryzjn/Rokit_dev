'use strict';

// ROKIT-AI-PROVIDER-REPAIR-PHASE2-001
// 前端设置页高级配置：保存/测试/重启恢复、额外 Header 仅走安全 IPC、不写入 state.settings 主对象。
// 从 index.html 抽取真实函数，Mock window.api 与 DOM，不启动 Electron、不访问网络、不读写真实凭据。

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scriptBlocks = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
const code = (scriptBlocks[scriptBlocks.length - 1] || '').replace(/<\/?script>/g, '');

function pickFunction(name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'm');
  const m = code.match(re);
  if (!m) throw new Error('未找到函数: ' + name);
  const startIdx = m.index;
  let i = code.indexOf('{', startIdx);
  let depth = 1;
  i++;
  while (i < code.length && depth > 0) {
    const ch = code[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return code.slice(startIdx, i);
}

function pickWindowFn(name) {
  const re = new RegExp('window\\.' + name + '\\s*=\\s*(async\\s+)?function\\s*\\(', 'm');
  const m = code.match(re);
  if (!m) throw new Error('未找到 window.' + name);
  const fnStart = code.indexOf('function', m.index);
  let i = code.indexOf('{', fnStart);
  let depth = 1;
  i++;
  while (i < code.length && depth > 0) {
    const ch = code[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return (m[1] ? 'async ' : '') + code.slice(fnStart, i);
}

function makeElement(id) {
  const classes = new Set();
  const el = {
    id: id,
    value: '',
    innerHTML: '',
    textContent: '',
    style: {},
    classList: {
      add: function () { Array.prototype.forEach.call(arguments, (c) => classes.add(c)); },
      remove: function () { Array.prototype.forEach.call(arguments, (c) => classes.delete(c)); },
      contains: function (c) { return classes.has(c); }
    },
    querySelector: function (sel) {
      if (sel === '.api-status-text') return el._statusText || (el._statusText = { textContent: '' });
      if (sel === '.ai-dot') return el._dot || (el._dot = { style: {} });
      return null;
    },
    querySelectorAll: function () { return []; },
    focus: function () {},
    setAttribute: function () {},
    addEventListener: function () {}
  };
  return el;
}

function createHarness(api, state) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  const document = {
    getElementById: getEl,
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    addEventListener: function () {}
  };
  const calls = { toast: [], closed: 0, noted: 0 };
  const window = { api: api };
  state = state || {
    settings: { provider: 'custom', base_url: 'https://proxy.example/v1', model: 'custom-model', hasApiKey: false },
    messages: [],
    chatContext: []
  };
  const MODEL_PROVIDERS = [
    { id: 'custom', name: '自定义模型', brand: 'OpenAI 兼容端点', base_url: '', model: '' },
    { id: 'deepseek', name: 'DeepSeek', brand: '深度求索', base_url: 'https://api.deepseek.com', model: 'deepseek-flash' }
  ];
  const toast = function (msg, kind) { calls.toast.push({ msg: msg, kind: kind }); };
  const renderFlow = function () {};
  const pushAI = function () {};
  const pushUser = function () {};
  const esc = function (s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  const noteModel = function () { calls.noted++; };
  const closeSettings = function () { calls.closed++; };
  const hideSlashPop = function () {};
  const confirm = function () { return true; };
  const setApiKeyStatus = function () {};
  const _SLASH_CMDS = [];
  const _apiKeyDebounce = null;
  const _apiKeyCur = 0;

  const decls = [
    'cleanAiError', 'normBaseUrl', 'hasApi', 'persistSettings', 'matchProviderId',
    'resolveProviderForBase', 'renderApiKeyStatus', 'refreshApiKeyStatus', 'loadStored', 'setChatSending'
  ].map(pickFunction).join('\n');
  const winFns = ['clearCfgKey', 'saveCfg', 'testCfg'].map(function (n) {
    return 'window.' + n + ' = ' + pickWindowFn(n) + ';';
  }).join('\n');
  const factory = new Function(
    'window', 'document', 'state', 'MODEL_PROVIDERS', 'toast', 'renderFlow', 'pushAI', 'pushUser',
    'esc', 'noteModel', 'closeSettings', 'hideSlashPop', 'confirm', 'setApiKeyStatus',
    '_SLASH_CMDS', '_apiKeyDebounce', '_apiKeyCur',
    decls + '\n' + winFns + '\nreturn { loadStored: loadStored };'
  );
  const helpers = factory(
    window, document, state, MODEL_PROVIDERS, toast, renderFlow, pushAI, pushUser,
    esc, noteModel, closeSettings, hideSlashPop, confirm, setApiKeyStatus,
    _SLASH_CMDS, _apiKeyDebounce, _apiKeyCur
  );
  return {
    window: window,
    state: state,
    calls: calls,
    getEl: getEl,
    helpers: helpers,
    saveCfg: window.saveCfg,
    testCfg: window.testCfg
  };
}

function makeApi(overrides) {
  const api = {
    saveSettings: vi.fn(async function (p) { return p; }),
    getSettings: vi.fn(async function () { return {}; }),
    secretsSetApiKey: vi.fn(async function () { return { ok: true, persisted: true }; }),
    secretsClearApiKey: vi.fn(async function () { return { ok: true }; }),
    secretsStatus: vi.fn(async function () { return { hasApiKey: true }; }),
    llmConfigSetCustomHeaders: vi.fn(async function () { return { ok: true, persisted: true, headerNames: ['X-Trace-Id'] }; }),
    llmConfigClearCustomHeaders: vi.fn(async function () { return { ok: true, headerNames: [] }; }),
    llmConfigStatus: vi.fn(async function () { return { hasNative: true, headerNames: [] }; }),
    generate: vi.fn(async function () { return '连接成功'; })
  };
  return Object.assign(api, overrides || {});
}

function fillAdvanced(h) {
  h.getEl('cfgBase').value = 'https://proxy.example/v1';
  h.getEl('cfgModel').value = 'custom-model';
  h.getEl('cfgApiPath').value = '/v2/chat/completions';
  h.getEl('cfgAuthType').value = 'header';
  h.getEl('cfgAuthHeaderName').value = 'x-api-key';
  h.getEl('cfgAuthQueryParam').value = '';
  h.getEl('cfgMaxTokensField').value = 'max_completion_tokens';
  h.getEl('cfgOmitTemperature').value = '1';
  h.getEl('cfgExtraHeaders').value = 'X-Trace-Id: trace-secret-value';
}

describe('前端设置页 · 高级配置保存与安全边界', () => {
  it('saveCfg 保存可选字段；额外 Header 仅经安全 IPC；state.settings 保持 4 键', async () => {
    const api = makeApi();
    const h = createHarness(api);
    h.state.settings.hasApiKey = true;
    fillAdvanced(h);

    await h.saveCfg({ preventDefault: function () {} });

    expect(api.saveSettings).toHaveBeenCalledTimes(1);
    const payload = api.saveSettings.mock.calls[0][0];
    expect(payload).toEqual({
      provider: 'custom',
      base_url: 'https://proxy.example/v1',
      model: 'custom-model',
      api_path: '/v2/chat/completions',
      auth_type: 'header',
      auth_header_name: 'x-api-key',
      max_tokens_field: 'max_completion_tokens',
      omit_temperature: '1',
      custom_header_names: JSON.stringify(['X-Trace-Id'])
    });
    expect(JSON.stringify(payload)).not.toContain('trace-secret-value');
    expect(api.llmConfigSetCustomHeaders).toHaveBeenCalledTimes(1);
    expect(api.llmConfigSetCustomHeaders).toHaveBeenCalledWith({ 'X-Trace-Id': 'trace-secret-value' });
    expect(h.getEl('cfgExtraHeaders').value).toBe('');
    expect(Object.keys(h.state.settings).sort()).toEqual(['base_url', 'hasApiKey', 'model', 'provider']);
    expect(h.state._cfgAdvanced.api_path).toBe('/v2/chat/completions');
    expect(h.state._cfgAdvanced.custom_header_names).toBe(JSON.stringify(['X-Trace-Id']));
    expect(h.calls.closed).toBe(1);
  });

  it('额外 Header 格式错误时中止保存，不调用安全 IPC 与 saveSettings', async () => {
    const api = makeApi();
    const h = createHarness(api);
    h.state.settings.hasApiKey = true;
    fillAdvanced(h);
    h.getEl('cfgExtraHeaders').value = 'not-a-valid-header-line';

    await h.saveCfg({ preventDefault: function () {} });

    expect(api.llmConfigSetCustomHeaders).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(h.calls.closed).toBe(0);
    expect(h.getEl('cfgStatus').innerHTML).toContain('保存失败');
    expect(h.getEl('cfgStatus').innerHTML).toContain('格式错误');
  });

  it('保留 Header 保存失败时中止保存，不显示成功', async () => {
    const api = makeApi({
      llmConfigSetCustomHeaders: vi.fn(async function () { return { ok: false, persisted: false }; })
    });
    const h = createHarness(api);
    h.state.settings.hasApiKey = true;
    fillAdvanced(h);

    await h.saveCfg({ preventDefault: function () {} });

    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(h.calls.closed).toBe(0);
    expect(h.getEl('cfgStatus').innerHTML).toContain('保存失败');
    expect(h.getEl('cfgStatus').innerHTML).toContain('系统凭据存储不可用');
  });

  it('testCfg 同样携带可选字段与额外 Header 后调用 generate', async () => {
    const api = makeApi();
    const h = createHarness(api);
    h.state.settings.hasApiKey = true;
    fillAdvanced(h);

    await h.testCfg();

    const payload = api.saveSettings.mock.calls[0][0];
    expect(payload.api_path).toBe('/v2/chat/completions');
    expect(payload.auth_type).toBe('header');
    expect(payload.max_tokens_field).toBe('max_completion_tokens');
    expect(payload.omit_temperature).toBe('1');
    expect(api.llmConfigSetCustomHeaders).toHaveBeenCalledWith({ 'X-Trace-Id': 'trace-secret-value' });
    expect(JSON.stringify(payload)).not.toContain('trace-secret-value');
    expect(api.generate).toHaveBeenCalledTimes(1);
    expect(h.getEl('cfgStatus').innerHTML).toContain('连接成功');
    expect(h.getEl('cfgExtraHeaders').value).toBe('');
  });

  it('loadStored 恢复可选字段到 _cfgAdvanced，且不增加 state.settings 键', async () => {
    const api = makeApi({
      getSettings: vi.fn(async function () {
        return {
          provider: 'custom',
          base_url: 'https://proxy.example/v1',
          model: 'custom-model',
          api_path: '/v2/chat/completions',
          auth_type: 'api-key',
          auth_header_name: '',
          auth_query_param: '',
          custom_header_names: JSON.stringify(['X-Trace-Id']),
          max_tokens_field: 'max_tokens',
          omit_temperature: '0'
        };
      }),
      secretsStatus: vi.fn(async function () { return { hasApiKey: true }; })
    });
    const h = createHarness(api);
    await h.helpers.loadStored();

    expect(Object.keys(h.state.settings).sort()).toEqual(['base_url', 'hasApiKey', 'model', 'provider']);
    expect(h.state.settings).toEqual({
      provider: 'custom',
      base_url: 'https://proxy.example/v1',
      model: 'custom-model',
      hasApiKey: true
    });
    expect(h.state._cfgAdvanced).toEqual({
      api_path: '/v2/chat/completions',
      auth_type: 'api-key',
      auth_header_name: '',
      auth_query_param: '',
      custom_header_names: JSON.stringify(['X-Trace-Id']),
      max_tokens_field: 'max_tokens',
      omit_temperature: '0'
    });
  });

  it('未填写可选字段时 saveCfg 的配置入参仍只有 provider/base_url/model（旧配置兼容）', async () => {
    const api = makeApi();
    const h = createHarness(api);
    h.state.settings.hasApiKey = true;
    h.state.settings.provider = 'deepseek';
    h.getEl('cfgBase').value = 'https://api.deepseek.com';
    h.getEl('cfgModel').value = 'deepseek-flash';

    await h.saveCfg({ preventDefault: function () {} });

    expect(api.saveSettings.mock.calls[0][0]).toEqual({
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-flash'
    });
    expect(api.llmConfigSetCustomHeaders).not.toHaveBeenCalled();
  });
});
