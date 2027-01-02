'use strict';

// ROKIT-AI-MODEL-SETTINGS-UI-SIMPLIFICATION-001
// 专项测试：AI 模型设置页精简为 Base URL / API Key / 模型名称核心配置；
// 高级配置默认隐藏但保留兼容；测试/保存按钮位于核心区；AI 凭据管理入口隐藏不删除；
// 不自动发起真实 API 请求；API Key 仅走原有安全存储且不回显/不写入设置。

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
  const calls = { toast: [], closed: 0, noted: 0, opened: 0, appliedProvider: '', fillAdvanced: 0, aiCredRefresh: 0 };
  const window = { api: api };
  state = state || {
    settings: { provider: 'custom', base_url: '', model: '', hasApiKey: false },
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
  const applyModelTrigger = function (pid) { calls.appliedProvider = pid; };
  const fillAdvancedSettingsDom = function () { calls.fillAdvanced++; };
  const cfgGhRefreshStatus = function () {};
  const cfgYtRefreshStatus = function () {};
  const cfgVideoCacheScan = function () {};
  const aiCredRefresh = function () { calls.aiCredRefresh++; };
  const openModal = function () { calls.opened++; };
  const _SLASH_CMDS = [];
  const _apiKeyDebounce = null;
  const _apiKeyCur = 0;

  const decls = [
    'cleanAiError', 'normBaseUrl', 'hasApi', 'persistSettings', 'matchProviderId',
    'resolveProviderForBase', 'renderApiKeyStatus', 'refreshApiKeyStatus', 'loadStored', 'setChatSending'
  ].map(pickFunction).join('\n');
  const winFns = ['clearCfgKey', 'saveCfg', 'testCfg', 'openSettings'].map(function (n) {
    return 'window.' + n + ' = ' + pickWindowFn(n) + ';';
  }).join('\n');
  const factory = new Function(
    'window', 'document', 'state', 'MODEL_PROVIDERS', 'toast', 'renderFlow', 'pushAI', 'pushUser',
    'esc', 'noteModel', 'closeSettings', 'hideSlashPop', 'confirm', 'setApiKeyStatus',
    '_SLASH_CMDS', '_apiKeyDebounce', '_apiKeyCur',
    'applyModelTrigger', 'fillAdvancedSettingsDom', 'cfgGhRefreshStatus', 'cfgYtRefreshStatus',
    'cfgVideoCacheScan', 'aiCredRefresh', 'openModal',
    decls + '\n' + winFns + '\nreturn { loadStored: loadStored };'
  );
  const helpers = factory(
    window, document, state, MODEL_PROVIDERS, toast, renderFlow, pushAI, pushUser,
    esc, noteModel, closeSettings, hideSlashPop, confirm, setApiKeyStatus,
    _SLASH_CMDS, _apiKeyDebounce, _apiKeyCur,
    applyModelTrigger, fillAdvancedSettingsDom, cfgGhRefreshStatus, cfgYtRefreshStatus,
    cfgVideoCacheScan, aiCredRefresh, openModal
  );
  return {
    window: window,
    state: state,
    calls: calls,
    getEl: getEl,
    helpers: helpers,
    saveCfg: window.saveCfg,
    testCfg: window.testCfg,
    openSettings: window.openSettings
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

// ---------------------------------------------------------------------------
// 1. UI 结构与入口隐藏
// ---------------------------------------------------------------------------
describe('ROKIT-AI-MODEL-SETTINGS-UI-SIMPLIFICATION-001 · UI 结构与入口隐藏', () => {
  const modelSecIdx = html.indexOf('id="cfg-sec-model"');
  const aiCredSecIdx = html.indexOf('id="cfg-sec-ai-cred"');
  const modelSection = html.slice(modelSecIdx, aiCredSecIdx);
  const modalActsIdx = html.indexOf('<div class="modal-acts">');
  const modalActs = html.slice(modalActsIdx, modalActsIdx + 700);

  it('AI 模型核心配置保留：服务商选择、Base URL、API Key、模型名称', () => {
    expect(modelSection).toContain('id="cfgModelTrigger"');
    expect(modelSection).toContain('onclick="openModelPicker()"');
    expect(modelSection).toContain('id="cfgBase"');
    expect(modelSection).toContain('id="cfgKey"');
    expect(modelSection).toContain('id="cfgModel"');
    expect(modelSection).toContain('id="cfgModelPreset"');
    expect(modelSection).not.toContain('cfg-sec-auto');
  });

  it('高级配置项保留 DOM 但默认隐藏，不破坏旧配置兼容', () => {
    expect(modelSection).toContain('<div id="cfgAdvancedWrap" style="display:none">');
    const advStart = modelSection.indexOf('id="cfgAdvancedWrap"');
    const advEnd = modelSection.indexOf('id="cfg-sec-ai-cred"') >= 0 ? modelSection.length : modelSection.length;
    for (const id of ['cfgApiPath', 'cfgAuthType', 'cfgAuthHeaderName', 'cfgAuthQueryParam', 'cfgExtraHeaders', 'cfgMaxTokensField', 'cfgOmitTemperature']) {
      const idx = modelSection.indexOf('id="' + id + '"');
      expect(idx, id).toBeGreaterThan(advStart);
    }
    expect(modelSection).toContain('id="cfgFinalUrl"');
    expect(modelSection).toContain('id="cfgExtraHeadersStatus"');
    expect(modelSection).toContain('id="cfgAuthHint"');
  });

  it('测试连接按钮位于模型名称下方核心区，结果紧邻按钮，不在页面底部', () => {
    const modelIdx = modelSection.indexOf('id="cfgModel"');
    const testBtnIdx = modelSection.indexOf('onclick="testCfg()"');
    const saveBtnIdx = modelSection.indexOf('id="cfgSaveApiBtn"');
    const resultIdx = modelSection.indexOf('id="cfgTestStatus"');
    expect(testBtnIdx).toBeGreaterThan(modelIdx);
    expect(saveBtnIdx).toBeGreaterThan(modelIdx);
    expect(resultIdx).toBeGreaterThan(testBtnIdx);
    expect(modelSection).toContain('保存 API 配置');
    expect(modelSection).toContain('type="submit" class="btn sm" id="cfgSaveApiBtn"');
    expect(modalActs).not.toContain('onclick="testCfg()"');
    expect(modalActs).toContain('testPublishChannels()');
  });

  it('AI 凭据管理入口与分区隐藏但 DOM/模块/函数保留，不删除数据或服务', () => {
    expect(html).toMatch(/data-section="cfg-sec-ai-cred"[^>]*style="display:none"[^>]*aria-hidden="true"/);
    expect(html).toMatch(/id="cfg-sec-ai-cred" data-section="cfg-sec-ai-cred" style="display:none"[^>]*aria-hidden="true"/);
    expect(html).toContain('onclick="cfgNavJump(\'cfg-sec-ai-cred\')"');
    expect(html).toContain('id="cfg-sec-ai-cred"');
    for (const fn of ['aiCredRefresh', 'aiCredUpdateAuthScheme', 'aiCredAdoptLegacy', 'aiCredCreateSecret', 'aiCredRotate', 'aiCredBind', 'aiCredUnbind', 'aiCredImpact', 'aiCredRevoke', 'aiCredDelete']) {
      expect(html, fn).toContain('window.' + fn + ' = function()');
    }
    expect(html).toContain('id="aiCredCapList"');
    expect(html).toContain('id="aiCredList"');
  });

  it('API Key 输入不触发自动真实 API 校验，仅提示主动点击测试连接', () => {
    const fn = pickWindowFn('onApiKeyInput');
    expect(fn).not.toContain('validateKey');
    expect(fn).not.toContain('generate(');
    expect(fn).not.toContain('setTimeout');
    expect(fn).not.toContain('fetch(');
    expect(fn).toContain('点击「测试连接」');
    expect(html).toContain('id="cfgKey" type="password"');
  });
});

// ---------------------------------------------------------------------------
// 2. 保存 / 重载 / 测试交互 / 密钥安全
// ---------------------------------------------------------------------------
describe('ROKIT-AI-MODEL-SETTINGS-UI-SIMPLIFICATION-001 · 保存、重载与测试交互', () => {
  it('保存 API 配置：写入原有设置存储与安全密钥存储，提示成功并清空密钥输入', async () => {
    const api = makeApi();
    const h = createHarness(api);
    h.state.settings.provider = 'deepseek';
    h.getEl('cfgBase').value = 'https://api.deepseek.com';
    h.getEl('cfgKey').value = 'sk-mock-ui-secret-001';
    h.getEl('cfgModel').value = 'deepseek-v4-pro';

    await h.saveCfg({ preventDefault: function () {} });

    expect(api.saveSettings).toHaveBeenCalledTimes(1);
    const payload = api.saveSettings.mock.calls[0][0];
    expect(payload).toEqual({
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-v4-pro'
    });
    expect(JSON.stringify(payload)).not.toContain('sk-mock-ui-secret-001');
    expect(api.secretsSetApiKey).toHaveBeenCalledTimes(1);
    expect(api.secretsSetApiKey).toHaveBeenCalledWith('sk-mock-ui-secret-001');
    expect(h.getEl('cfgKey').value).toBe('');
    expect(h.calls.closed).toBe(1);
    expect(h.calls.toast.some((t) => String(t.msg).includes('已保存'))).toBe(true);
    expect(Object.keys(h.state.settings).sort()).toEqual(['base_url', 'hasApiKey', 'model', 'provider']);
    expect(h.state.settings.hasApiKey).toBe(true);
  });

  it('保存失败时不关闭设置、不误报已保存', async () => {
    const api = makeApi({
      secretsSetApiKey: vi.fn(async function () { return { ok: false, persisted: false }; })
    });
    const h = createHarness(api);
    h.getEl('cfgBase').value = 'https://api.deepseek.com';
    h.getEl('cfgKey').value = 'sk-mock-ui-secret-002';
    h.getEl('cfgModel').value = 'deepseek-flash';

    await h.saveCfg({ preventDefault: function () {} });

    expect(h.calls.closed).toBe(0);
    expect(h.getEl('cfgStatus').innerHTML).toContain('保存失败');
    expect(h.calls.toast.some((t) => String(t.msg).includes('已保存'))).toBe(false);
  });

  it('重新进入设置页/重启后恢复已保存的 Base URL、模型与已配置状态', async () => {
    const savedPayload = {
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-v4-pro'
    };
    const api = makeApi({
      getSettings: vi.fn(async function () { return savedPayload; }),
      secretsStatus: vi.fn(async function () { return { hasApiKey: true }; })
    });
    const h = createHarness(api);
    await h.helpers.loadStored();

    expect(h.state.settings).toEqual({
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-v4-pro',
      hasApiKey: true
    });

    h.openSettings();
    expect(h.getEl('cfgBase').value).toBe('https://api.deepseek.com');
    expect(h.getEl('cfgModel').value).toBe('deepseek-v4-pro');
    expect(h.getEl('cfgKey').value).toBe('');
    expect(h.calls.appliedProvider).toBe('deepseek');
    expect(h.calls.opened).toBe(1);
    expect(h.calls.fillAdvanced).toBe(1);
  });

  it('测试连接必须主动点击触发：使用当前页面 Base URL/Key/模型，结果显示在按钮附近', async () => {
    const api = makeApi();
    const h = createHarness(api);
    h.state.settings.provider = 'deepseek';
    h.state.settings.hasApiKey = false;
    h.getEl('cfgBase').value = 'https://api.deepseek.com';
    h.getEl('cfgKey').value = 'sk-mock-ui-secret-003';
    h.getEl('cfgModel').value = 'deepseek-v4-pro';

    // 未点击前不自动调用真实接口
    expect(api.generate).not.toHaveBeenCalled();

    await h.testCfg();

    expect(api.generate).toHaveBeenCalledTimes(1);
    expect(api.secretsSetApiKey).toHaveBeenCalledWith('sk-mock-ui-secret-003');
    const saved = api.saveSettings.mock.calls[0][0];
    expect(saved.base_url).toBe('https://api.deepseek.com');
    expect(saved.model).toBe('deepseek-v4-pro');
    expect(saved.provider).toBe('deepseek');
    expect(JSON.stringify(saved)).not.toContain('sk-mock-ui-secret-003');
    expect(h.getEl('cfgKey').value).toBe('');
    expect(h.getEl('cfgTestStatus').innerHTML).toContain('连接成功');
    expect(h.getEl('cfgStatus').innerHTML).toContain('连接成功');
    expect(h.calls.toast.some((t) => String(t.msg).includes('已保存'))).toBe(false);
  });

  it('测试连接失败时在结果区显示明确失败原因，且不误报保存/成功', async () => {
    const api = makeApi({
      generate: vi.fn(async function () { throw new Error('invalid api key'); })
    });
    const h = createHarness(api);
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.deepseek.com';
    h.getEl('cfgModel').value = 'deepseek-flash';

    await h.testCfg();

    const out = h.getEl('cfgTestStatus').innerHTML;
    expect(out).toContain('连接失败：');
    expect(out).toContain('鉴权失败');
    expect(out).not.toContain('连接成功');
    expect(out).not.toContain('sk-mock-ui-secret');
    expect(h.calls.toast.length).toBe(0);
  });

  it('未填写 API Key 时测试连接提示缺少 Key，不调用 generate', async () => {
    const api = makeApi({
      secretsStatus: vi.fn(async function () { return { hasApiKey: false }; })
    });
    const h = createHarness(api);
    h.state.settings.hasApiKey = false;
    h.getEl('cfgBase').value = 'https://api.deepseek.com';
    h.getEl('cfgModel').value = 'deepseek-flash';
    h.getEl('cfgKey').value = '';

    await h.testCfg();

    expect(api.generate).not.toHaveBeenCalled();
    expect(h.getEl('cfgTestStatus').innerHTML).toContain('请先填写 API Key');
    expect(h.getEl('cfgTestStatus').innerHTML).not.toContain('连接成功');
  });

  it('onApiKeyInput 仅本地提示，不调用 validateKey/generate', () => {
    const api = { validateKey: vi.fn(), generate: vi.fn() };
    const elements = new Map();
    const getEl = (id) => {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    };
    getEl('cfgKey').value = 'sk-mock-ui-secret-004';
    const statuses = [];
    const fn = pickWindowFn('onApiKeyInput');
    const factory = new Function(
      'window', 'document', 'state', 'renderApiKeyStatus', 'setApiKeyStatus', '_apiKeyDebounce', '_apiKeyCur',
      'window.onApiKeyInput = ' + fn + '; return window.onApiKeyInput;'
    );
    const onInput = factory(
      { api: api }, { getElementById: getEl }, { settings: { hasApiKey: false } },
      function () {},
      function (kind, msg) { statuses.push({ kind: kind, msg: msg }); },
      null, 0
    );
    onInput();
    expect(api.validateKey).not.toHaveBeenCalled();
    expect(api.generate).not.toHaveBeenCalled();
    expect(statuses.length).toBe(1);
    expect(statuses[0].msg).toContain('点击「测试连接」');
  });
});

// ---------------------------------------------------------------------------
// 3. Provider 默认 Endpoint / 认证 / 请求参数未失效（离线 mock）
// ---------------------------------------------------------------------------
describe('ROKIT-AI-MODEL-SETTINGS-UI-SIMPLIFICATION-001 · Provider 默认能力兼容', () => {
  const secretsMock = require('../electron/secrets');
  const llm = require('../electron/llm');

  it('默认 Endpoint、Bearer 认证与 max_tokens/temperature 参数保持有效（不访问真实网络）', async () => {
    const getApiKeySpy = vi.spyOn(secretsMock, 'getApiKey').mockResolvedValue('sk-mock-provider-key');
    const getCustomHeadersSpy = vi.spyOn(secretsMock, 'getCustomHeaders').mockResolvedValue({});
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async function () {
        return {
          id: 'resp-mock',
          object: 'chat.completion',
          created: 1766730000,
          model: 'deepseek-flash',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '连接成功' } }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }
        };
      },
      text: async function () { return '{}'; }
    });
    const oldFetch = globalThis.fetch;
    globalThis.fetch = fetchMock;
    try {
      expect(llm.buildChatCompletionsUrl('https://api.deepseek.com')).toBe('https://api.deepseek.com/chat/completions');
      const res = await llm.chatCompleteDetailed({
        provider: 'deepseek',
        base_url: 'https://api.deepseek.com',
        model: 'deepseek-flash'
      }, { messages: [{ role: 'user', content: 'hi' }], max_tokens: 20, temperature: 0 });
      expect(res.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('https://api.deepseek.com/chat/completions');
      const headers = fetchMock.mock.calls[0][1].headers;
      expect(headers.Authorization).toBe('Bearer sk-mock-provider-key');
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.model).toBe('deepseek-flash');
      expect(body.max_tokens).toBe(20);
      expect(body.temperature).toBe(0);
    } finally {
      globalThis.fetch = oldFetch;
      getApiKeySpy.mockRestore();
      getCustomHeadersSpy.mockRestore();
    }
  });

  it('Provider 预设列表与顺序未被修改（核心供应商 ID/默认模型保留）', () => {
    expect(html).toContain("id:'deepseek',name:'DeepSeek'");
    expect(html).toContain("base_url:'https://api.deepseek.com',model:'deepseek-flash'");
    expect(html).toContain("id:'gemini',name:'Google Gemini'");
    expect(html).toContain("id:'openai',name:'OpenAI GPT'");
    expect(html).toContain("id:'minimax-cn',name:'MiniMax CN'");
    expect(html).toContain("id:'minimax',name:'MiniMax Global'");
    const start = html.indexOf('var MODEL_PROVIDERS=[');
    const end = html.indexOf('\n  ];', start);
    const providersSrc = html.slice(start, end);
    const ids = Array.from(providersSrc.matchAll(/\{id:'([^']+)',name:/g)).map((m) => m[1]);
    expect(ids.slice(0, 5)).toEqual(['custom', 'deepseek', 'volcengine', 'minimax-cn', 'minimax']);
  });
});
