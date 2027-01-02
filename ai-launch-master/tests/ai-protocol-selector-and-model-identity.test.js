'use strict';

// ROKIT-AI-PROTOCOL-SELECTOR-AND-MODEL-IDENTITY-FIX-001
// 协议选择器核心区可见/五选项/System One 禁用/保存与恢复/测试与聊天使用当前协议/
// 模型身份大小写不敏感比较（保留原始模型 ID、真实差异仍警告）。
// 全部离线：Mock window.api / DOM / fetch / secrets，不访问真实网络或真实凭据。

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const secretsMock = require('../electron/secrets');
const llm = require('../electron/llm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scriptBlocks = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
const code = (scriptBlocks[scriptBlocks.length - 1] || '').replace(/<\/?script>/g, '');

function pickFunction(name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'm');
  const m = code.match(re);
  if (!m) throw new Error('missing function ' + name);
  const startIdx = m.index;
  let i = code.indexOf('{', startIdx);
  if (i < 0) throw new Error('no brace ' + name);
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
  if (!m) throw new Error('missing window.' + name);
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
function pickArrayVar(name) {
  const re = new RegExp('var\\s+' + name + '\\s*=\\s*\\[', 'm');
  const m = code.match(re);
  if (!m) throw new Error('missing array ' + name);
  const start = code.indexOf('[', m.index);
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const ch = code[i];
    if (ch === '[') depth++;
    else if (ch === ']') { depth--; if (depth === 0) return code.slice(start, i + 1); }
  }
  throw new Error('unclosed array ' + name);
}

function makeElement(id) {
  const classes = new Set();
  const el = {
    id: id, value: '', innerHTML: '', textContent: '', title: '', disabled: false,
    onclick: null, style: {}, className: '', children: [], _classes: classes,
    _statusText: { textContent: '' }, _dot: { style: {} },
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
    focus: function () {}, select: function () {}, scrollIntoView: function () {},
    setAttribute: function () {}, addEventListener: function () {},
    appendChild: function () {}, insertBefore: function () {}, contains: function () { return false; }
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
    querySelector: function (sel) { return sel === '.chat-send' ? getEl('__sendBtn') : null; },
    querySelectorAll: function () { return []; },
    addEventListener: function () {},
    createElement: function (tag) { return makeElement('__tag_' + tag); }
  };
  const calls = { toast: [], renders: 0, closed: 0, noted: 0 };
  const api = opts.api || null;
  const window = { api: api };
  const state = opts.state || {
    settings: { provider: 'custom', base_url: 'https://proxy.example/v1', model: 'MiniMax-M3.1-Flash', hasApiKey: true },
    messages: [], chatContext: [], _chatEpoch: 0, _chatSending: false
  };
  const MODEL_PROVIDERS = [
    { id: 'custom', name: '自定义模型', brand: 'OpenAI 兼容端点', base_url: '', model: '' },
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
  const confirm = function () { return true; };
  const setApiKeyStatus = function (kind, msg) {
    var s = getEl('cfgKeyStatus');
    ['validating', 'ok', 'bad', 'show'].forEach(function (c) { s.classList.remove(c); });
    if (kind) s.classList.add(kind, 'show');
    s.querySelector('.api-status-text').textContent = msg || '';
  };
  const _SLASH_CMDS = new Function(
    'state', 'pushAI', 'renderFlow', 'toast', 'openFaq', 'toggleTheme', 'applyTheme', 'openCmdK', 'runAutoEval',
    'return ' + pickArrayVar('_SLASH_CMDS') + ';'
  )(state, pushAI, renderFlow, toast, function () {}, function () {}, function () {}, function () {}, function () {});
  const _apiKeyDebounce = null;
  const _apiKeyCur = 0;
  const updateProviderHint = function () {};
  const onAuthTypeChange = function () {};
  const getSavedHeaderNames = function () { return []; };
  const updateFinalUrlPreview = function () {};

  const decls = [
    'cleanAiError', 'normBaseUrl', 'hasApi', 'persistSettings', 'matchProviderId',
    'resolveProviderForBase', 'renderApiKeyStatus', 'refreshApiKeyStatus', 'loadStored',
    'setChatSending', 'fillAdvancedSettingsDom'
  ].map(pickFunction).join('\n');
  const winFns = ['clearCfgKey', 'saveCfg', 'testCfg', 'sendChatMsg'].map(function (n) {
    return 'window.' + n + ' = ' + pickWindowFn(n) + ';';
  }).join('\n');
  const factory = new Function(
    'window', 'document', 'state', 'MODEL_PROVIDERS', 'toast', 'renderFlow', 'pushAI', 'pushUser',
    'esc', 'noteModel', 'closeSettings', 'hideSlashPop', 'confirm', 'setApiKeyStatus',
    '_SLASH_CMDS', '_apiKeyDebounce', '_apiKeyCur',
    'updateProviderHint', 'onAuthTypeChange', 'getSavedHeaderNames', 'updateFinalUrlPreview',
    decls + '\n' + winFns + '\nreturn { loadStored: loadStored, fillAdvancedSettingsDom: fillAdvancedSettingsDom, renderApiKeyStatus: renderApiKeyStatus };'
  );
  const helpers = factory(
    window, document, state, MODEL_PROVIDERS, toast, renderFlow, pushAI, pushUser,
    esc, noteModel, closeSettings, hideSlashPop, confirm, setApiKeyStatus,
    _SLASH_CMDS, _apiKeyDebounce, _apiKeyCur,
    updateProviderHint, onAuthTypeChange, getSavedHeaderNames, updateFinalUrlPreview
  );
  return {
    window: window, document: document, state: state, calls: calls, getEl: getEl, helpers: helpers,
    saveCfg: window.saveCfg, testCfg: window.testCfg, sendChatMsg: window.sendChatMsg
  };
}

function makeStorage(initial) {
  return {
    settings: Object.assign({ provider: 'custom', base_url: 'https://proxy.example/v1', model: 'MiniMax-M3.1-Flash' }, (initial && initial.settings) || {}),
    hasKey: initial && initial.hasKey !== undefined ? initial.hasKey : true
  };
}
function makeApi(storage, overrides) {
  const api = {
    saveSettings: vi.fn(async function (p) { storage.settings = Object.assign({}, p); return p; }),
    getSettings: vi.fn(async function () { return Object.assign({}, storage.settings); }),
    secretsSetApiKey: vi.fn(async function () { storage.hasKey = true; return { ok: true, persisted: true }; }),
    secretsClearApiKey: vi.fn(async function () { storage.hasKey = false; return { ok: true }; }),
    secretsStatus: vi.fn(async function () { return { hasNative: true, hasApiKey: storage.hasKey, keytarError: '' }; }),
    generate: vi.fn(async function () { return '连接成功'; })
  };
  return Object.assign(api, overrides || {});
}

describe('协议兼容模式选择器 · 界面结构', function () {
  const modelSecIdx = html.indexOf('id="cfg-sec-model"');
  const aiCredSecIdx = html.indexOf('id="cfg-sec-ai-cred"');
  const modelSection = html.slice(modelSecIdx, aiCredSecIdx);

  it('核心配置区可见 API 兼容模式，含五种选项且 System One 禁用', function () {
    expect(modelSection).toContain('<label>API 兼容模式</label>');
    const protoIdx = modelSection.indexOf('id="cfgApiProtocol"');
    const modelIdx = modelSection.indexOf('id="cfgModel"');
    const actionsIdx = modelSection.indexOf('id="cfgCoreActions"');
    const advIdx = modelSection.indexOf('id="cfgAdvancedWrap"');
    expect(protoIdx).toBeGreaterThan(modelIdx);
    expect(protoIdx).toBeLessThan(actionsIdx);
    expect(protoIdx).toBeLessThan(advIdx);
    const advStart = modelSection.indexOf('id="cfgAdvancedWrap"');
    expect(modelSection.indexOf('id="cfgApiProtocol"')).toBeLessThan(advStart);
    // 精确选项值/文案
    expect(modelSection).toContain('<option value="chat-completions">OpenAI 兼容（Chat Completions）</option>');
    expect(modelSection).toContain('<option value="responses">OpenAI Responses</option>');
    expect(modelSection).toContain('<option value="anthropic-messages">Anthropic 兼容</option>');
    expect(modelSection).toContain('<option value="gemini-native">Gemini 兼容</option>');
    expect(modelSection).toContain('<option value="system-one" disabled>System One（当前不可用）</option>');
    // 不重复 id
    expect((html.match(/id="cfgApiProtocol"/g) || []).length).toBe(1);
    // 打开设置调用恢复函数
    expect(code).toContain('fillAdvancedSettingsDom();');
  });

  it('重新进入设置页面时 fillAdvancedSettingsDom 恢复已保存协议；缺省回退 chat-completions', function () {
    let h = createHarness({ api: makeApi(makeStorage({ settings: { api_protocol: 'anthropic-messages' } })) });
    h.state._cfgAdvanced = { api_protocol: 'anthropic-messages' };
    h.helpers.fillAdvancedSettingsDom();
    expect(h.getEl('cfgApiProtocol').value).toBe('anthropic-messages');

    h = createHarness({ api: makeApi(makeStorage()) });
    h.state._cfgAdvanced = {};
    h.helpers.fillAdvancedSettingsDom();
    expect(h.getEl('cfgApiProtocol').value).toBe('chat-completions');
  });
});

describe('协议兼容模式选择器 · 保存 / 恢复 / 测试 / 聊天', function () {
  const PROTOCOLS = ['chat-completions', 'responses', 'anthropic-messages', 'gemini-native'];

  it('四种可用协议均可选择并保存，保存载荷含当前协议且不触碰 Key/其他配置', async function () {
    for (const proto of PROTOCOLS) {
      const storage = makeStorage({ settings: { provider: 'custom', base_url: 'https://proxy.example/v1', model: 'my-model', api_protocol: 'chat-completions' } });
      const api = makeApi(storage);
      const h = createHarness({ api: api });
      h.getEl('cfgBase').value = 'https://proxy.example/v1';
      h.getEl('cfgModel').value = 'my-model';
      h.getEl('cfgKey').value = '';
      h.getEl('cfgApiProtocol').value = proto;

      await h.saveCfg({ preventDefault: function () {} });

      expect(api.saveSettings, proto).toHaveBeenCalledTimes(1);
      const payload = api.saveSettings.mock.calls[0][0];
      expect(payload.api_protocol, proto).toBe(proto);
      expect(payload.base_url, proto).toBe('https://proxy.example/v1');
      expect(payload.model, proto).toBe('my-model');
      expect(api.secretsSetApiKey, proto).not.toHaveBeenCalled();
      expect(api.secretsClearApiKey, proto).not.toHaveBeenCalled();
      expect(h.state._cfgAdvanced.api_protocol, proto).toBe(proto);
      expect(h.calls.closed, proto).toBe(1);
    }
  });

  it('保存后重启恢复：loadStored 保留协议，fillAdvancedSettingsDom 回填下拉框', async function () {
    const storage = makeStorage({ settings: { provider: 'custom', base_url: 'https://proxy.example/v1', model: 'my-model' } });
    const api = makeApi(storage);
    const h1 = createHarness({ api: api });
    h1.getEl('cfgBase').value = 'https://proxy.example/v1';
    h1.getEl('cfgModel').value = 'my-model';
    h1.getEl('cfgApiProtocol').value = 'gemini-native';
    await h1.saveCfg({ preventDefault: function () {} });
    expect(storage.settings.api_protocol).toBe('gemini-native');

    // 模拟重启：新 harness 只从持久化存储读取
    const h2 = createHarness({ api: makeApi(storage) });
    await h2.helpers.loadStored();
    expect(h2.state._cfgAdvanced.api_protocol).toBe('gemini-native');
    expect(h2.state.settings.base_url).toBe('https://proxy.example/v1');
    expect(h2.state.settings.model).toBe('my-model');
    h2.helpers.fillAdvancedSettingsDom();
    expect(h2.getEl('cfgApiProtocol').value).toBe('gemini-native');
  });

  it('测试连接按当前选择的协议持久化并传递给 generate 结果核验', async function () {
    for (const proto of PROTOCOLS) {
      const storage = makeStorage({ settings: { provider: 'custom', base_url: 'https://proxy.example/v1', model: 'my-model' }, hasKey: true });
      const api = makeApi(storage, {
        generate: vi.fn(async function (req) {
          const reqProto = storage.settings.api_protocol || 'chat-completions';
          return {
            ok: true,
            request: { model: storage.settings.model, protocol: reqProto },
            response: { content: '连接成功', model: storage.settings.model },
            identity: { code: 'A', label: '一致' }
          };
        })
      });
      const h = createHarness({ api: api });
      h.getEl('cfgBase').value = 'https://proxy.example/v1';
      h.getEl('cfgModel').value = 'my-model';
      h.getEl('cfgKey').value = '';
      h.getEl('cfgApiProtocol').value = proto;

      await h.testCfg();

      expect(api.saveSettings, proto).toHaveBeenCalledTimes(1);
      expect(api.saveSettings.mock.calls[0][0].api_protocol, proto).toBe(proto);
      expect(api.generate, proto).toHaveBeenCalledTimes(1);
      expect(h.getEl('cfgModelIdentity').innerHTML, proto).toContain('协议 ' + proto);
      expect(h.getEl('cfgModelIdentity').innerHTML, proto).toContain('请求模型 my-model');
      expect(h.getEl('cfgModelIdentity').innerHTML, proto).toContain('服务端返回模型 my-model');
    }
  });

  it('聊天调用按当前选择的协议构造 modelContext，后端协议保持当前选择', async function () {
    for (const proto of PROTOCOLS) {
      const storage = makeStorage({ settings: { provider: 'custom', base_url: 'https://proxy.example/v1', model: 'my-model', api_protocol: proto }, hasKey: true });
      const api = makeApi(storage, {
        generate: vi.fn(async function (req) {
          return {
            ok: true,
            request: { model: 'my-model', protocol: (req.modelContext && req.modelContext.protocol) || proto },
            response: { content: '你好', model: 'my-model' },
            identity: { code: 'A', label: '一致' }
          };
        })
      });
      const h = createHarness({ api: api });
      h.state.settings = { provider: 'custom', base_url: 'https://proxy.example/v1', model: 'my-model', hasApiKey: true };
      h.state._cfgAdvanced = { api_protocol: proto };
      h.getEl('chatInput').value = '你好';

      await h.sendChatMsg();

      expect(api.generate, proto).toHaveBeenCalledTimes(1);
      const req = api.generate.mock.calls[0][0];
      expect(req.withMetadata, proto).toBe(true);
      expect(req.modelContext.protocol, proto).toBe(proto);
      expect(h.state._lastModelIdentity.protocol, proto).toBe(proto);
    }
  });

  it('程序选中 system-one 时保存/测试均拒绝且不发请求、不落库', async function () {
    const storage = makeStorage({ settings: { provider: 'custom', base_url: 'https://proxy.example/v1', model: 'my-model' } });
    const api = makeApi(storage);
    const h = createHarness({ api: api });
    h.getEl('cfgBase').value = 'https://proxy.example/v1';
    h.getEl('cfgModel').value = 'my-model';
    h.getEl('cfgApiProtocol').value = 'system-one';
    await h.saveCfg({ preventDefault: function () {} });
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(h.getEl('cfgStatus').innerHTML).toContain('System One');

    const h2 = createHarness({ api: api });
    h2.state.settings.hasApiKey = true;
    h2.getEl('cfgBase').value = 'https://proxy.example/v1';
    h2.getEl('cfgModel').value = 'my-model';
    h2.getEl('cfgApiProtocol').value = 'system-one';
    await h2.testCfg();
    expect(api.generate).not.toHaveBeenCalled();
    expect(h2.getEl('cfgTestStatus').innerHTML).toContain('System One');
  });
});

describe('模型身份核验 · 大小写不敏感比较', function () {
  it('classifyModelIdentity：仅大小写差异判定为 A，保留原始请求/响应模型 ID', function () {
    const r = llm.classifyModelIdentity({
      provider: 'custom', protocol: 'chat-completions', endpoint: 'https://api.minimax.cn/v1/chat/completions',
      requestModel: 'MiniMax-M3.1-flash', responseModel: 'MiniMax-M3.1-Flash',
      httpStatus: 200, responseStructureValid: true
    });
    expect(r.code).toBe('A');
    expect(r.match).toBe(true);
    expect(r.requestModel).toBe('MiniMax-M3.1-flash');
    expect(r.responseModel).toBe('MiniMax-M3.1-Flash');
    expect(r.requestModel).not.toBe(r.responseModel);
  });

  it('真正不同的模型 ID 仍判 B 并保留原值；缺 model 仍为 C', function () {
    const b = llm.classifyModelIdentity({
      provider: 'custom', requestModel: 'MiniMax-M3.1-flash', responseModel: 'MiniMax-M3.1-Flash-Old',
      httpStatus: 200, responseStructureValid: true
    });
    expect(b.code).toBe('B');
    expect(b.match).toBe(false);
    expect(b.requestModel).toBe('MiniMax-M3.1-flash');
    expect(b.responseModel).toBe('MiniMax-M3.1-Flash-Old');

    const c = llm.classifyModelIdentity({
      provider: 'custom', requestModel: 'MiniMax-M3.1-flash', responseModel: null,
      httpStatus: 200, responseStructureValid: true
    });
    expect(c.code).toBe('C');
  });

  it('chatCompleteDetailed：请求继续使用用户保存的原始模型 ID，大小写差异不误报 B', async function () {
    const originalFetch = globalThis.fetch;
    const getApiKeySpy = vi.spyOn(secretsMock, 'getApiKey').mockResolvedValue('sk-test-identity-0123456789');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      json: async function () {
        return {
          model: 'MiniMax-M3.1-Flash',
          choices: [{ message: { content: '连接成功' }, finish_reason: 'stop' }],
          usage: {}
        };
      }
    });
    globalThis.fetch = fetchMock;
    try {
      llm.setAiCredentialService(null);
      const settings = {
        provider: 'custom', base_url: 'https://api.minimax.cn/v1',
        model: 'MiniMax-M3.1-flash', api_protocol: 'chat-completions'
      };
      const r = await llm.chatCompleteDetailed(settings, {
        messages: [{ role: 'user', content: '只回复：连接成功' }], max_tokens: 20
      });
      expect(r.ok).toBe(true);
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.model).toBe('MiniMax-M3.1-flash');
      expect(settings.model).toBe('MiniMax-M3.1-flash');
      expect(r.request.model).toBe('MiniMax-M3.1-flash');
      expect(r.response.model).toBe('MiniMax-M3.1-Flash');
      expect(r.identity.code).toBe('A');
      expect(r.identity.match).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
      llm.setAiCredentialService(null);
      vi.restoreAllMocks();
    }
  });

  it('真正不同模型仍返回 B 身份警告', async function () {
    const originalFetch = globalThis.fetch;
    vi.spyOn(secretsMock, 'getApiKey').mockResolvedValue('sk-test-identity-0123456789');
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      json: async function () {
        return { model: 'MiniMax-M3.1-Pro', choices: [{ message: { content: 'ok' } }] };
      }
    });
    try {
      llm.setAiCredentialService(null);
      const r = await llm.chatCompleteDetailed({
        provider: 'custom', base_url: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-flash', api_protocol: 'chat-completions'
      }, { messages: [{ role: 'user', content: 'hi' }] });
      expect(r.identity.code).toBe('B');
      expect(r.identity.match).toBe(false);
      expect(r.request.model).toBe('MiniMax-M3.1-flash');
      expect(r.response.model).toBe('MiniMax-M3.1-Pro');
    } finally {
      globalThis.fetch = originalFetch;
      llm.setAiCredentialService(null);
      vi.restoreAllMocks();
    }
  });

  it('设置页身份结果同时展示请求模型与服务端返回模型（静态锚点）', function () {
    expect(html).toContain("模型身份核验 '+esc(code)+'（'+esc(kindText)+'）：协议 '+esc(reqProto)+' · 请求模型 '+esc(reqModel)+' · 服务端返回模型 ");
    expect(html).toContain("模型身份不一致警告（未自动更换模型）");
  });
});
