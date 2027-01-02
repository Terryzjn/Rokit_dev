'use strict';

// ROKIT-AI-BASIC-CONNECTION-AND-CHAT-001
// 前端行为测试：从 index.html 抽取真实函数，使用 Mock 的 window.api / DOM，
// 不启动 Electron、不访问真实网络、不读写真实凭据。
// 覆盖：配置保存/provider/重启恢复、空 Key 保留、显式清除、保存失败提示、
//       连接测试错误分类、AI 问答链路、多轮上下文、失败保留输入、/clear、斜杠命令、未配置提示。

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
  if (i < 0) throw new Error('函数 ' + name + ' 没有花括号');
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
  if (i < 0) throw new Error('window.' + name + ' 没有花括号');
  let depth = 1;
  i++;
  while (i < code.length && depth > 0) {
    const ch = code[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  const expr = code.slice(fnStart, i);
  return (m[1] ? 'async ' : '') + expr;
}

function pickArrayVar(name) {
  const re = new RegExp('var\\s+' + name + '\\s*=\\s*\\[', 'm');
  const m = code.match(re);
  if (!m) throw new Error('未找到数组变量: ' + name);
  const start = code.indexOf('[', m.index);
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const ch = code[i];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return code.slice(start, i + 1);
    }
  }
  throw new Error('数组变量未闭合: ' + name);
}

const slashArrayExpr = pickArrayVar('_SLASH_CMDS');

function makeElement(id) {
  const classes = new Set();
  const el = {
    id: id,
    value: '',
    innerHTML: '',
    textContent: '',
    title: '',
    disabled: false,
    onclick: null,
    style: {},
    _classes: classes,
    _statusText: { textContent: '' },
    _dot: { style: {} },
    classList: {
      add: function () { Array.prototype.forEach.call(arguments, function (c) { classes.add(c); }); },
      remove: function () { Array.prototype.forEach.call(arguments, function (c) { classes.delete(c); }); },
      contains: function (c) { return classes.has(c); },
      toggle: function (c, force) {
        if (force === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); }
        else if (force) classes.add(c); else classes.delete(c);
      }
    },
    querySelector: function (sel) {
      if (sel === '.api-status-text') return el._statusText;
      if (sel === '.ai-dot') return el._dot;
      return null;
    },
    querySelectorAll: function () { return []; },
    focus: function () {},
    select: function () {},
    scrollIntoView: function () {},
    setAttribute: function () {},
    addEventListener: function () {},
    contains: function () { return false; }
  };
  return el;
}

function createHarness(opts) {
  opts = opts || {};
  const elements = new Map();
  function getEl(id) {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  }
  const document = {
    getElementById: getEl,
    querySelector: function (sel) {
      if (sel === '.chat-send') return getEl('__sendBtn');
      return null;
    },
    querySelectorAll: function () { return []; },
    addEventListener: function () {}
  };
  const calls = { toast: [], renders: 0, closed: 0, noted: 0, confirmations: [] };
  const api = opts.api || null;
  const window = { api: api };
  const state = opts.state || {
    settings: { provider: '', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hasApiKey: false },
    messages: [],
    chatContext: [],
    _chatEpoch: 0,
    _chatSending: false
  };
  const MODEL_PROVIDERS = [
    { id: 'custom', name: '自定义', brand: 'OpenAI 兼容端点', base_url: '', model: '' },
    { id: 'deepseek', name: 'DeepSeek', brand: '深度求索', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }
  ];
  const toast = function (msg, kind) { calls.toast.push({ msg: msg, kind: kind }); };
  const renderFlow = function () { calls.renders++; };
  const pushAI = function (t) { state.messages.push({ role: 'ai', text: t }); };
  const pushUser = function (t) { state.messages.push({ role: 'user', text: t }); };
  const esc = function (s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  const noteModel = function () { calls.noted++; };
  const closeSettings = function () { calls.closed++; };
  const hideSlashPop = function () { var p = getEl('slashPop'); p.classList.remove('show'); };
  const openFaq = function () {};
  const toggleTheme = function () {};
  const applyTheme = function () {};
  const openCmdK = function () {};
  const runAutoEval = function () {};
  const confirm = opts.confirm || function () { return true; };
  const setApiKeyStatus = function (kind, msg) {
    calls.apiKeyStatus = { kind: kind, msg: msg };
    var s = getEl('cfgKeyStatus');
    ['validating', 'ok', 'bad', 'show'].forEach(function (c) { s.classList.remove(c); });
    if (kind) { s.classList.add(kind, 'show'); }
    var t = s.querySelector('.api-status-text');
    if (t) t.textContent = msg || '';
  };
  const _apiKeyDebounce = null;
  const _apiKeyCur = 0;
  const _SLASH_CMDS = new Function(
    'state', 'pushAI', 'renderFlow', 'toast', 'openFaq', 'toggleTheme', 'applyTheme', 'openCmdK', 'runAutoEval',
    'return ' + slashArrayExpr + ';'
  )(state, pushAI, renderFlow, toast, openFaq, toggleTheme, applyTheme, openCmdK, runAutoEval);

  const decls = [
    'cleanAiError', 'normBaseUrl', 'hasApi', 'persistSettings', 'matchProviderId',
    'resolveProviderForBase', 'renderApiKeyStatus', 'refreshApiKeyStatus', 'loadStored', 'setChatSending'
  ].map(pickFunction).join('\n');
  const winFns = ['clearCfgKey', 'saveCfg', 'testCfg', 'sendChatMsg'].map(function (n) {
    return 'window.' + n + ' = ' + pickWindowFn(n) + ';';
  }).join('\n');
  const factory = new Function(
    'window', 'document', 'state', 'MODEL_PROVIDERS', 'toast', 'renderFlow', 'pushAI', 'pushUser',
    'esc', 'noteModel', 'closeSettings', 'hideSlashPop', 'confirm', 'setApiKeyStatus',
    '_SLASH_CMDS', '_apiKeyDebounce', '_apiKeyCur',
    decls + '\n' + winFns + '\nreturn { cleanAiError: cleanAiError, resolveProviderForBase: resolveProviderForBase, loadStored: loadStored, renderApiKeyStatus: renderApiKeyStatus };'
  );
  const helpers = factory(
    window, document, state, MODEL_PROVIDERS, toast, renderFlow, pushAI, pushUser,
    esc, noteModel, closeSettings, hideSlashPop, confirm, setApiKeyStatus,
    _SLASH_CMDS, _apiKeyDebounce, _apiKeyCur
  );
  return {
    window: window,
    document: document,
    state: state,
    calls: calls,
    getEl: getEl,
    helpers: helpers,
    clearCfgKey: window.clearCfgKey,
    saveCfg: window.saveCfg,
    testCfg: window.testCfg,
    sendChatMsg: window.sendChatMsg
  };
}

function makeStorage(initial) {
  return {
    settings: Object.assign({ provider: '', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }, (initial && initial.settings) || {}),
    hasKey: !!(initial && initial.hasKey),
    key: (initial && initial.key) || ''
  };
}

function makeApi(storage, overrides) {
  overrides = overrides || {};
  const api = {
    saveSettings: vi.fn(async function (p) { storage.settings = Object.assign({}, p); return { base_url: p.base_url, model: p.model, provider: p.provider }; }),
    getSettings: vi.fn(async function () { return Object.assign({}, storage.settings); }),
    secretsSetApiKey: vi.fn(async function (k) { storage.key = k; storage.hasKey = true; return { ok: true, persisted: true }; }),
    secretsClearApiKey: vi.fn(async function () { storage.key = ''; storage.hasKey = false; return { ok: true }; }),
    secretsStatus: vi.fn(async function () { return { hasNative: true, hasApiKey: storage.hasKey, keytarError: '' }; }),
    generate: vi.fn(async function () { return '连接成功'; })
  };
  return Object.assign(api, overrides);
}

describe('AI 配置保存 / 恢复 / 凭据安全（前端 Mock）', () => {
  it('saveCfg 保存 provider/base_url/model，Key 只经 secretsSetApiKey，成功后清空输入并显示已配置', async () => {
    const storage = makeStorage();
    const api = makeApi(storage);
    const h = createHarness({ api: api });
    h.getEl('cfgBase').value = 'https://api.deepseek.com/v1';
    h.getEl('cfgModel').value = 'deepseek-chat';
    h.getEl('cfgKey').value = 'sk-mock-save';

    await h.saveCfg({ preventDefault: function () {} });

    expect(api.saveSettings).toHaveBeenCalledTimes(1);
    const saved = api.saveSettings.mock.calls[0][0];
    expect(saved).toEqual({ provider: 'deepseek', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });
    expect('api_key' in saved).toBe(false);
    expect(api.secretsSetApiKey).toHaveBeenCalledWith('sk-mock-save');
    expect(api.secretsClearApiKey).not.toHaveBeenCalled();
    expect(h.state.settings.provider).toBe('deepseek');
    expect(h.state.settings.hasApiKey).toBe(true);
    expect(h.getEl('cfgKey').value).toBe('');
    expect(h.calls.closed).toBe(1);
    expect(h.calls.apiKeyStatus.kind).toBe('ok');
    expect(h.calls.apiKeyStatus.msg).toContain('已配置');
    expect(h.calls.apiKeyStatus.msg).toContain('留空保留');
  });

  it('重启恢复：loadStored 恢复 provider/base/model/Key 已配置状态，历史缺 provider 时按 Base URL 推断', async () => {
    const storage = makeStorage({
      settings: { provider: '', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
      hasKey: true
    });
    const api = makeApi(storage);
    const h1 = createHarness({ api: api });
    await h1.helpers.loadStored();
    expect(h1.state.settings).toEqual({
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      hasApiKey: true
    });
    expect(h1.calls.apiKeyStatus.kind).toBe('ok');
    expect(h1.calls.apiKeyStatus.msg).toContain('已配置');

    storage.settings = { provider: 'custom', base_url: 'https://my-proxy.example/v1', model: 'my-model' };
    const h2 = createHarness({ api: api });
    await h2.helpers.loadStored();
    expect(h2.state.settings.provider).toBe('custom');
    expect(h2.state.settings.base_url).toBe('https://my-proxy.example/v1');
    expect(h2.state.settings.model).toBe('my-model');
    expect(h2.state.settings.hasApiKey).toBe(true);
  });

  it('输入框留空且已有 Key 时保存保留原 Key，不调用 set/clear', async () => {
    const storage = makeStorage({ hasKey: true });
    const api = makeApi(storage);
    const h = createHarness({ api: api });
    h.state.settings = { provider: 'deepseek', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hasApiKey: true };
    h.getEl('cfgBase').value = 'https://api.deepseek.com/v1';
    h.getEl('cfgModel').value = 'deepseek-chat';
    h.getEl('cfgKey').value = '';

    await h.saveCfg({ preventDefault: function () {} });

    expect(api.secretsSetApiKey).not.toHaveBeenCalled();
    expect(api.secretsClearApiKey).not.toHaveBeenCalled();
    expect(h.state.settings.hasApiKey).toBe(true);
    expect(h.calls.closed).toBe(1);
    expect(h.calls.apiKeyStatus.msg).toContain('留空保留');
  });

  it('keytar/安全存储失败时 saveCfg 报错、不关闭设置、不更新成功状态', async () => {
    const storage = makeStorage();
    const api = makeApi(storage, {
      secretsSetApiKey: vi.fn(async function () { return { ok: false, persisted: false, error: 'keytar-unavailable' }; })
    });
    const h = createHarness({ api: api });
    h.getEl('cfgBase').value = 'https://api.deepseek.com/v1';
    h.getEl('cfgModel').value = 'deepseek-chat';
    h.getEl('cfgKey').value = 'sk-mock-fail';

    await h.saveCfg({ preventDefault: function () {} });

    expect(api.secretsSetApiKey).toHaveBeenCalledTimes(1);
    expect(api.secretsClearApiKey).not.toHaveBeenCalled();
    expect(h.calls.closed).toBe(0);
    expect(h.state.settings.hasApiKey).toBe(false);
    expect(h.getEl('cfgStatus').innerHTML).toContain('保存失败');
    expect(h.getEl('cfgStatus').innerHTML).toContain('系统凭据存储不可用');
    expect(h.calls.toast.some(function (t) { return t.kind === 'error' && t.msg.indexOf('保存失败') >= 0; })).toBe(true);
  });

  it('saveSettings 失败时显示真实失败结果且不关闭设置', async () => {
    const storage = makeStorage();
    const api = makeApi(storage, {
      saveSettings: vi.fn(async function () { throw new Error('database is locked'); })
    });
    const h = createHarness({ api: api });
    h.getEl('cfgBase').value = 'https://api.deepseek.com/v1';
    h.getEl('cfgModel').value = 'deepseek-chat';
    h.getEl('cfgKey').value = '';
    h.state.settings.hasApiKey = true;

    await h.saveCfg({ preventDefault: function () {} });

    expect(h.calls.closed).toBe(0);
    expect(h.getEl('cfgStatus').innerHTML).toContain('保存失败');
    expect(h.getEl('cfgStatus').innerHTML).toContain('database is locked');
    expect(api.secretsSetApiKey).not.toHaveBeenCalled();
  });

  it('显式清除操作才调用 secretsClearApiKey，并清除 Key 已配置状态；取消确认不删除', async () => {
    const storage = makeStorage({ hasKey: true });
    const api = makeApi(storage);
    const h = createHarness({ api: api, confirm: function () { return true; } });
    h.state.settings.hasApiKey = true;
    h.helpers.renderApiKeyStatus();

    await h.clearCfgKey();

    expect(api.secretsClearApiKey).toHaveBeenCalledTimes(1);
    expect(h.state.settings.hasApiKey).toBe(false);
    expect(h.calls.apiKeyStatus.kind).toBe('bad');
    expect(h.calls.apiKeyStatus.msg).toBe('未配置');

    const storage2 = makeStorage({ hasKey: true });
    const api2 = makeApi(storage2);
    const h2 = createHarness({ api: api2, confirm: function () { return false; } });
    h2.state.settings.hasApiKey = true;
    await h2.clearCfgKey();
    expect(api2.secretsClearApiKey).not.toHaveBeenCalled();
    expect(h2.state.settings.hasApiKey).toBe(true);
  });
});

describe('AI 连接测试（前端 Mock）', () => {
  it('有 Key 输入时经 secretsSetApiKey 保存成功后调用 generate，显示真实返回', async () => {
    const storage = makeStorage();
    const api = makeApi(storage, {
      generate: vi.fn(async function () { return '连接成功'; })
    });
    const h = createHarness({ api: api });
    h.getEl('cfgBase').value = 'https://api.deepseek.com/v1';
    h.getEl('cfgModel').value = 'deepseek-chat';
    h.getEl('cfgKey').value = 'sk-mock-test';

    await h.testCfg();

    expect(api.secretsSetApiKey).toHaveBeenCalledWith('sk-mock-test');
    const saved = api.saveSettings.mock.calls[0][0];
    expect(saved).toEqual({ provider: 'deepseek', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });
    expect('api_key' in saved).toBe(false);
    expect(api.generate).toHaveBeenCalledTimes(1);
    const req = api.generate.mock.calls[0][0];
    expect(Array.isArray(req.messages)).toBe(true);
    expect(h.getEl('cfgStatus').innerHTML).toContain('连接成功');
    expect(h.state.settings.hasApiKey).toBe(true);
  });

  it('输入框留空时使用已配置 Key 测试；无已配置 Key 时提示填写且不请求模型', async () => {
    const storage = makeStorage({ hasKey: true });
    const api = makeApi(storage);
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.deepseek.com/v1';
    h.getEl('cfgModel').value = 'deepseek-chat';
    h.getEl('cfgKey').value = '';

    await h.testCfg();
    expect(api.secretsSetApiKey).not.toHaveBeenCalled();
    expect(api.generate).toHaveBeenCalledTimes(1);
    expect(h.getEl('cfgStatus').innerHTML).toContain('连接成功');

    const storage2 = makeStorage({ hasKey: false });
    const api2 = makeApi(storage2);
    const h2 = createHarness({ api: api2 });
    h2.getEl('cfgKey').value = '';
    await h2.testCfg();
    expect(api2.secretsSetApiKey).not.toHaveBeenCalled();
    expect(api2.generate).not.toHaveBeenCalled();
    expect(h2.getEl('cfgStatus').innerHTML).toContain('请先填写 API Key');
  });

  it('Key 保存失败时不调用 generate，显示失败原因', async () => {
    const storage = makeStorage();
    const api = makeApi(storage, {
      secretsSetApiKey: vi.fn(async function () { return { ok: false, persisted: false, error: 'keytar-unavailable' }; })
    });
    const h = createHarness({ api: api });
    h.getEl('cfgKey').value = 'sk-mock-fail';
    await h.testCfg();
    expect(api.generate).not.toHaveBeenCalled();
    expect(h.getEl('cfgStatus').innerHTML).toContain('连接失败');
    expect(h.getEl('cfgStatus').innerHTML).toContain('系统凭据存储不可用');
  });

  it('连接测试对鉴权失败 / 模型不存在 / 网络错误 / 服务端错误 / 超时给出明确分类', async () => {
    const cases = [
      [new Error('鉴权失败（HTTP 401）：API Key 无效或权限不足'), '鉴权失败'],
      [new Error('模型不存在（HTTP 404）：请检查模型名 m'), '模型不存在'],
      [new Error('网络错误：无法连接模型端点'), '网络错误'],
      [new Error('模型服务端错误（HTTP 500）'), '服务端错误'],
      [new Error('模型请求超时（30s）'), '超时']
    ];
    for (const [err, expected] of cases) {
      const storage = makeStorage({ hasKey: true });
      const api = makeApi(storage, {
        generate: vi.fn(async function () { throw err; })
      });
      const h = createHarness({ api: api });
      h.state.settings.hasApiKey = true;
      h.getEl('cfgKey').value = '';
      await h.testCfg();
      expect(h.getEl('cfgStatus').innerHTML).toContain('连接失败');
      expect(h.getEl('cfgStatus').innerHTML).toContain(expected);
    }
  });

  it('generate 返回空串或非字符串时视为结构异常失败（去掉假成功）', async () => {
    for (const bad of ['', '   ', null, undefined, { text: 'x' }]) {
      const storage = makeStorage({ hasKey: true });
      const api = makeApi(storage, {
        generate: vi.fn(async function () { return bad; })
      });
      const h = createHarness({ api: api });
      h.state.settings.hasApiKey = true;
      h.getEl('cfgKey').value = '';
      await h.testCfg();
      expect(h.getEl('cfgStatus').innerHTML).toContain('连接失败');
      expect(h.getEl('cfgStatus').innerHTML).toContain('模型返回为空或结构异常');
    }
  });

  it('连接测试请求元数据并展示 A：请求模型与服务端返回模型一致', async () => {
    const storage = makeStorage({ hasKey: true });
    const api = makeApi(storage, {
      generate: vi.fn(async function () {
        return {
          ok: true,
          request: { model: 'MiniMax-M3.1-Flash' },
          http: { status: 200 },
          response: { model: 'MiniMax-M3.1-Flash', content: '连接成功', reasoningContent: '思考过程' },
          identity: { code: 'A', label: '一致' },
          error: null
        };
      })
    });
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h.getEl('cfgModel').value = 'MiniMax-M3.1-Flash';
    h.getEl('cfgKey').value = '';

    await h.testCfg();

    expect(api.generate).toHaveBeenCalledTimes(1);
    const req = api.generate.mock.calls[0][0];
    expect(req.withMetadata).toBe(true);
    expect(h.getEl('cfgStatus').innerHTML).toContain('连接成功');
    const idHtml = h.getEl('cfgModelIdentity').innerHTML;
    expect(idHtml).toContain('核验 A');
    expect(idHtml).toContain('一致');
    expect(idHtml).toContain('请求模型 MiniMax-M3.1-Flash');
    expect(idHtml).toContain('服务端返回模型 MiniMax-M3.1-Flash');
    expect(idHtml).not.toContain('思考过程');
  });

  it('连接测试 B：模型身份不一致显示警告但不自动更换模型', async () => {
    const storage = makeStorage({ hasKey: true });
    const api = makeApi(storage, {
      generate: vi.fn(async function () {
        return {
          ok: true,
          request: { model: 'MiniMax-M3.1-Flash' },
          http: { status: 200 },
          response: { model: 'Other-Model', content: '连接成功' },
          identity: { code: 'B', label: '不一致' },
          error: null
        };
      })
    });
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h.getEl('cfgModel').value = 'MiniMax-M3.1-Flash';
    h.getEl('cfgKey').value = '';

    await h.testCfg();

    expect(api.generate).toHaveBeenCalledTimes(1);
    expect(api.saveSettings.mock.calls[0][0].model).toBe('MiniMax-M3.1-Flash');
    expect(h.state.settings.model).toBe('MiniMax-M3.1-Flash');
    expect(h.getEl('cfgStatus').innerHTML).toContain('连接成功');
    expect(h.getEl('cfgStatus').innerHTML).toContain('模型身份不一致警告');
    const idHtml = h.getEl('cfgModelIdentity').innerHTML;
    expect(idHtml).toContain('核验 B');
    expect(idHtml).toContain('不一致');
    expect(idHtml).toContain('请求模型 MiniMax-M3.1-Flash');
    expect(idHtml).toContain('服务端返回模型 Other-Model');
    expect(idHtml).toContain('未自动更换模型');
  });

  it('连接测试 C：服务端未返回 model 时明确提示缺少字段', async () => {
    const storage = makeStorage({ hasKey: true });
    const api = makeApi(storage, {
      generate: vi.fn(async function () {
        return {
          ok: true,
          request: { model: 'MiniMax-M3.1-Flash' },
          http: { status: 200 },
          response: { model: null, content: '连接成功' },
          identity: { code: 'C', label: '服务端响应缺少 model 字段' },
          error: null
        };
      })
    });
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h.getEl('cfgModel').value = 'MiniMax-M3.1-Flash';
    h.getEl('cfgKey').value = '';

    await h.testCfg();

    expect(h.getEl('cfgStatus').innerHTML).toContain('连接成功');
    const idHtml = h.getEl('cfgModelIdentity').innerHTML;
    expect(idHtml).toContain('核验 C');
    expect(idHtml).toContain('服务端返回模型 （未返回）');
    expect(idHtml).toContain('缺少 model');
  });

  it('连接测试 D/E：结构化失败显示对应核验结果，且不用 reasoning 冒充回答', async () => {
    const cases = [
      {
        res: {
          ok: false,
          request: { model: 'MiniMax-M3.1-Flash' },
          http: { status: 401 },
          response: null,
          identity: { code: 'D', label: '请求失败' },
          error: { type: 'auth_error', message: '鉴权失败（HTTP 401）：API Key 无效或权限不足' }
        },
        code: 'D',
        text: '鉴权失败'
      },
      {
        res: {
          ok: false,
          request: { model: 'MiniMax-M3.1-Flash' },
          http: { status: 200 },
          response: null,
          identity: { code: 'E', label: '响应结构无法解析' },
          error: { type: 'invalid_response', message: '模型返回结构异常：缺少 choices[0].message.content' }
        },
        code: 'E',
        text: '结构异常'
      },
      {
        res: {
          ok: true,
          request: { model: 'MiniMax-M3.1-Flash' },
          http: { status: 200 },
          response: { model: 'MiniMax-M3.1-Flash', content: '', reasoningContent: '这是思考过程而非回答' },
          identity: { code: 'A', label: '一致' },
          error: null
        },
        code: 'E',
        text: '模型返回为空或结构异常'
      }
    ];

    for (const c of cases) {
      const storage = makeStorage({ hasKey: true });
      const api = makeApi(storage, {
        generate: vi.fn(async function () { return c.res; })
      });
      const h = createHarness({ api: api });
      h.state.settings.hasApiKey = true;
      h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
      h.getEl('cfgModel').value = 'MiniMax-M3.1-Flash';
      h.getEl('cfgKey').value = '';
      await h.testCfg();
      expect(h.getEl('cfgStatus').innerHTML).toContain('连接失败');
      expect(h.getEl('cfgStatus').innerHTML).toContain('核验 ' + c.code);
      expect(h.getEl('cfgStatus').innerHTML).toContain(c.text);
      expect(h.getEl('cfgStatus').innerHTML).not.toContain('思考过程');
      expect(h.getEl('cfgModelIdentity').innerHTML).toContain('核验 ' + c.code);
    }
  });
});

describe('AI 问答 sendChatMsg（前端 Mock）', () => {
  function readyHarness(overrides) {
    const storage = makeStorage({ hasKey: true });
    const api = makeApi(storage, overrides);
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    return h;
  }

  it('成功链路：携带当前用户消息调用 generate，回复进入聊天区与上下文', async () => {
    const api = makeApi(makeStorage({ hasKey: true }), {
      generate: vi.fn(async function () { return '你好，这是模型回复'; })
    });
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    h.getEl('chatInput').value = '你好';

    await h.sendChatMsg();

    expect(api.generate).toHaveBeenCalledTimes(1);
    const req = api.generate.mock.calls[0][0];
    expect(req.messages).toEqual([{ role: 'user', content: '你好' }]);
    expect(req.stream).toBeUndefined();
    expect(h.state.chatContext).toEqual([
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '你好，这是模型回复' }
    ]);
    const last = h.state.messages[h.state.messages.length - 1];
    expect(last.role).toBe('ai');
    expect(last.text).toBe('你好，这是模型回复');
    expect(last.pending).toBe(false);
    expect(h.getEl('chatInput').value).toBe('');
    expect(h.getEl('__sendBtn').disabled).toBe(false);
  });

  it('多轮上下文：第二轮携带上一轮 user/assistant 以及本轮 user', async () => {
    const replies = ['第一轮回复', '第二轮回复'];
    let n = 0;
    const api = makeApi(makeStorage({ hasKey: true }), {
      generate: vi.fn(async function () { return replies[n++]; })
    });
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;

    h.getEl('chatInput').value = '第一问';
    await h.sendChatMsg();
    h.getEl('chatInput').value = '第二问';
    await h.sendChatMsg();

    expect(api.generate).toHaveBeenCalledTimes(2);
    expect(api.generate.mock.calls[1][0].messages).toEqual([
      { role: 'user', content: '第一问' },
      { role: 'assistant', content: '第一轮回复' },
      { role: 'user', content: '第二问' }
    ]);
    expect(h.state.chatContext).toHaveLength(4);
  });

  it('失败时明确提示、保留用户输入与上下文（仅成功回复入上下文）、可重试', async () => {
    let fail = true;
    const api = makeApi(makeStorage({ hasKey: true }), {
      generate: vi.fn(async function () {
        if (fail) throw new Error('模型服务端错误（HTTP 500）');
        return '重试成功';
      })
    });
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    h.getEl('chatInput').value = '请回答';

    await h.sendChatMsg();

    expect(h.state.chatContext).toEqual([]);
    const failed = h.state.messages[h.state.messages.length - 1];
    expect(failed.error).toBe(true);
    expect(failed.text).toContain('服务端错误');
    expect(failed.text).toContain('已保留');
    expect(h.getEl('chatInput').value).toBe('请回答');
    expect(h.getEl('__sendBtn').disabled).toBe(false);

    fail = false;
    await h.sendChatMsg();
    expect(api.generate).toHaveBeenCalledTimes(2);
    expect(h.state.chatContext).toEqual([
      { role: 'user', content: '请回答' },
      { role: 'assistant', content: '重试成功' }
    ]);
    expect(h.getEl('chatInput').value).toBe('');
  });

  it('发送中显示加载状态并防止重复发送', async () => {
    let resolveReply;
    const pending = new Promise(function (resolve) { resolveReply = resolve; });
    const api = makeApi(makeStorage({ hasKey: true }), {
      generate: vi.fn(function () { return pending; })
    });
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    h.getEl('chatInput').value = '慢问题';

    const p1 = h.sendChatMsg();
    expect(h.state._chatSending).toBe(true);
    expect(h.getEl('__sendBtn').disabled).toBe(true);
    expect(h.getEl('__sendBtn').textContent).toBe('思考中…');
    const pendingMsg = h.state.messages[h.state.messages.length - 1];
    expect(pendingMsg.text).toBe('正在思考…');
    expect(pendingMsg.pending).toBe(true);

    await h.sendChatMsg();
    expect(api.generate).toHaveBeenCalledTimes(1);

    resolveReply('完成');
    await p1;
    expect(h.state._chatSending).toBe(false);
    expect(h.getEl('__sendBtn').disabled).toBe(false);
    expect(h.state.messages[h.state.messages.length - 1].text).toBe('完成');
  });

  it('/clear 清空对话与上下文；斜杠命令不发送模型', async () => {
    const api = makeApi(makeStorage({ hasKey: true }), {
      generate: vi.fn(async function () { return '回复'; })
    });
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    h.getEl('chatInput').value = '先问一句';
    await h.sendChatMsg();
    expect(h.state.chatContext).toHaveLength(2);

    h.getEl('chatInput').value = '/clear';
    await h.sendChatMsg();
    expect(h.state.chatContext).toEqual([]);
    expect(h.state.messages.some(function (m) { return m.role === 'ai' && m.text.indexOf('对话已清空') >= 0; })).toBe(true);

    h.getEl('chatInput').value = '/help';
    await h.sendChatMsg();
    expect(api.generate).toHaveBeenCalledTimes(1); // 只有第一次普通问答发送过模型

    h.getEl('chatInput').value = '/unknown-cmd';
    await h.sendChatMsg();
    expect(api.generate).toHaveBeenCalledTimes(1);
  });

  it('未配置 Key 时给出明确提示且不调用模型', async () => {
    const storage = makeStorage({ hasKey: false });
    const api = makeApi(storage);
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = false;
    h.getEl('chatInput').value = '你好';

    await h.sendChatMsg();

    expect(api.generate).not.toHaveBeenCalled();
    const last = h.state.messages[h.state.messages.length - 1];
    expect(last.role).toBe('ai');
    expect(last.text).toContain('尚未配置');
    expect(last.text).toContain('API Key');
    expect(h.state.chatContext).toEqual([]);
  });

  it('/clear 后迟到的旧响应不会污染新上下文', async () => {
    let resolveOld;
    const oldPromise = new Promise(function (resolve) { resolveOld = resolve; });
    const api = makeApi(makeStorage({ hasKey: true }), {
      generate: vi.fn(function () { return oldPromise; })
    });
    const h = createHarness({ api: api });
    h.state.settings.hasApiKey = true;
    h.getEl('chatInput').value = '旧问题';
    const p = h.sendChatMsg();
    h.getEl('chatInput').value = '/clear';
    await h.sendChatMsg();
    resolveOld('迟到的回复');
    await p;
    expect(h.state.chatContext).toEqual([]);
    expect(h.state.messages.some(function (m) { return m.text === '迟到的回复'; })).toBe(false);
  });
});
