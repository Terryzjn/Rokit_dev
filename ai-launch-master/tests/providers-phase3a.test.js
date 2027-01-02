'use strict';

// ROKIT-AI-PROVIDER-INTEGRATION-PHASE3A-001
// Google Gemini / Meta Muse / OpenAI GPT 基础接入测试。
// 全部离线：fetch 与 secrets 均打桩，不访问真实供应商 API、不读取/要求真实 API Key。

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const blocks = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
const code = (blocks[blocks.length - 1] || '').replace(/<\/?script>/g, '');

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

const providers = new Function('return ' + pickArrayVar('MODEL_PROVIDERS'))();
const byId = function (id) { return providers.find(function (p) { return p.id === id; }); };

const secretsMock = require('../electron/secrets');
const getApiKeySpy = vi.spyOn(secretsMock, 'getApiKey').mockResolvedValue('mock-phase3a-key-123456');
const getCustomHeadersSpy = vi.spyOn(secretsMock, 'getCustomHeaders').mockResolvedValue({});
const llm = require('../electron/llm');

function jsonResponse(data, status) {
  const c = status == null ? 200 : status;
  return {
    ok: c >= 200 && c < 300,
    status: c,
    json: async function () { return data; },
    text: async function () { return typeof data === 'string' ? data : JSON.stringify(data); }
  };
}

function okResponse(model, content, extra) {
  return jsonResponse(Object.assign({
    id: 'resp-phase3a',
    object: 'chat.completion',
    created: 1766730000,
    model: model,
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: { role: 'assistant', content: content || '连接成功' }
    }],
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }
  }, extra || {}));
}

const settingsGemini = {
  provider: 'gemini',
  base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
  api_path: 'chat/completions',
  auth_type: 'bearer',
  model: 'gemini-4-hydrogen'
};
const settingsMeta = {
  provider: 'meta',
  base_url: 'https://api.meta.ai/v1',
  api_path: 'chat/completions',
  auth_type: 'bearer',
  model: 'muse-spark-1.3'
};
const settingsOpenAI = {
  provider: 'openai',
  base_url: 'https://api.openai.com/v1',
  api_path: 'chat/completions',
  auth_type: 'bearer',
  model: 'gpt-6.3-astra'
};

beforeEach(() => {
  getApiKeySpy.mockResolvedValue('mock-phase3a-key-123456');
  getCustomHeadersSpy.mockResolvedValue({});
  globalThis.fetch = vi.fn();
});

describe('第三阶段 A · 供应商注册与模型列表', () => {
  it('在原有 18 个预设之后追加 gemini / meta / openai，原顺序不变', () => {
    const ids = providers.map(function (p) { return p.id; });
    expect(ids.slice(0, 18)).toEqual([
      'custom', 'deepseek', 'volcengine', 'minimax-cn', 'minimax', 'bigmodel', 'aliyun',
      'mimo', 'siliconflow', 'zhipu', 'openrouter', 'kimi-cn', 'kimi', 'byteplus',
      'aws', 'tencent', 'modalabs', 'ppio'
    ]);
    expect(ids.slice(18)).toEqual(['gemini', 'meta', 'openai']);
    expect(providers).toHaveLength(21);
  });

  it('三家供应商的 Base URL、API 路径、认证方式与默认模型符合接入要求', () => {
    expect(byId('gemini')).toMatchObject({
      base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
      api_path: 'chat/completions',
      auth_type: 'bearer',
      model: 'gemini-4-hydrogen'
    });
    expect(byId('meta')).toMatchObject({
      base_url: 'https://api.meta.ai/v1',
      api_path: 'chat/completions',
      auth_type: 'bearer',
      model: 'muse-spark-1.3'
    });
    expect(byId('openai')).toMatchObject({
      base_url: 'https://api.openai.com/v1',
      api_path: 'chat/completions',
      auth_type: 'bearer',
      model: 'gpt-6.3-astra'
    });
    ['gemini', 'meta', 'openai'].forEach(function (id) {
      expect(byId(id).hint).toMatch(/Base URL/);
      expect(byId(id).hint).toMatch(/认证/);
      expect(Array.isArray(byId(id).models)).toBe(true);
      expect(byId(id).models.length).toBeGreaterThan(1);
    });
  });

  it('Gemini 模型预设包含官方正式与预览型号，并标注 Gemini 3.1 Pro Preview', () => {
    const ids = byId('gemini').models.map(function (m) { return m.id; });
    expect(ids).toEqual([
      'gemini-4-hydrogen', 'gemini-4-argon', 'gemini-4-neon', 'gemini-4-carbon',
      'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.1-pro-preview'
    ]);
    const preview = byId('gemini').models.find(function (m) { return m.id === 'gemini-3.1-pro-preview'; });
    expect(preview.label).toContain('预览');
    expect(byId('gemini').hint).toContain('非 Vertex AI OAuth');
  });

  it('Meta Muse 模型预设区分正式与预览，且不包含已下线的 Contributor 型号', () => {
    const ids = byId('meta').models.map(function (m) { return m.id; });
    expect(ids).toEqual([
      'muse-spark-1.3', 'muse-spark-1.2', 'muse-spark-1.1',
      'muse-wonder-1.0', 'muse-ember-1.1', 'muse-ember-1.0'
    ]);
    const wonder = byId('meta').models.find(function (m) { return m.id === 'muse-wonder-1.0'; });
    expect(wonder.label).toContain('预览');
    expect(ids.some(function (id) { return /contributor/i.test(id); })).toBe(false);
  });

  it('OpenAI GPT 模型预设仅列出支持 Chat Completions 的文本模型，不含 ChatGPT 专用/已弃用型号', () => {
    const ids = byId('openai').models.map(function (m) { return m.id; });
    expect(ids).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.6-sol']);
    expect(ids.some(function (id) { return /chat-latest|search-preview|audio|realtime/i.test(id); })).toBe(false);
    expect(byId('openai').hint).toContain('ChatGPT');
  });
});

describe('第三阶段 A · Base URL / API 路径 / 最终请求 URL', () => {
  it('三家供应商按 Base URL + chat/completions 计算最终 URL', () => {
    expect(llm.buildChatCompletionsUrl(byId('gemini').base_url, { api_path: byId('gemini').api_path }))
      .toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(llm.buildChatCompletionsUrl(byId('meta').base_url, { api_path: byId('meta').api_path }))
      .toBe('https://api.meta.ai/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl(byId('openai').base_url, { api_path: byId('openai').api_path }))
      .toBe('https://api.openai.com/v1/chat/completions');
  });

  it('尾斜杠、前导斜杠与完整端点 URL 均不重复拼接', () => {
    expect(llm.buildChatCompletionsUrl('https://api.meta.ai/v1/', { api_path: '/chat/completions' }))
      .toBe('https://api.meta.ai/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://api.openai.com/v1', { api_path: 'chat/completions' }))
      .toBe('https://api.openai.com/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://ignored.example', { api_path: 'https://api.meta.ai/v1/chat/completions' }))
      .toBe('https://api.meta.ai/v1/chat/completions');
  });

  it('chatCompleteDetailed 使用配置后的最终 URL 发起请求', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse('muse-spark-1.3'));
    const r = await llm.chatCompleteDetailed(settingsMeta, { messages: [{ role: 'user', content: 'hi' }] });
    expect(r.ok).toBe(true);
    expect(r.request.url).toBe('https://api.meta.ai/v1/chat/completions');
    expect(globalThis.fetch.mock.calls[0][0]).toBe('https://api.meta.ai/v1/chat/completions');
  });
});

describe('第三阶段 A · 认证 Header / Query Key 与脱敏', () => {
  it('Bearer 认证为三家供应商发送 Authorization Header', async () => {
    for (const [settings, model] of [[settingsGemini, 'gemini-4-hydrogen'], [settingsMeta, 'muse-spark-1.3'], [settingsOpenAI, 'gpt-6.3-astra']]) {
      globalThis.fetch = vi.fn().mockResolvedValue(okResponse(model));
      const r = await llm.chatCompleteDetailed(settings, { messages: [{ role: 'user', content: 'hi' }] });
      expect(r.ok).toBe(true);
      expect(r.request.authType).toBe('bearer');
      expect(globalThis.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer mock-phase3a-key-123456');
      expect(JSON.stringify(r)).not.toContain('mock-phase3a-key-123456');
    }
  });

  it('复用 api-key Header、自定义认证 Header 与 Query Key 认证', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse('gemini-4-hydrogen'));
    const r1 = await llm.chatCompleteDetailed(Object.assign({}, settingsGemini, { auth_type: 'api-key' }), { messages: [] });
    expect(globalThis.fetch.mock.calls[0][1].headers['api-key']).toBe('mock-phase3a-key-123456');
    expect(r1.request.authHeaderName).toBe('api-key');
    expect(JSON.stringify(r1)).not.toContain('mock-phase3a-key-123456');

    globalThis.fetch = vi.fn().mockResolvedValue(okResponse('gemini-4-hydrogen'));
    const r2 = await llm.chatCompleteDetailed(Object.assign({}, settingsGemini, { auth_type: 'header', auth_header_name: 'x-goog-api-key' }), { messages: [] });
    expect(globalThis.fetch.mock.calls[0][1].headers['x-goog-api-key']).toBe('mock-phase3a-key-123456');
    expect(r2.request.authHeaderName).toBe('x-goog-api-key');
    expect(JSON.stringify(r2)).not.toContain('mock-phase3a-key-123456');

    globalThis.fetch = vi.fn().mockResolvedValue(okResponse('gemini-4-hydrogen'));
    const r3 = await llm.chatCompleteDetailed(Object.assign({}, settingsGemini, { auth_type: 'query', auth_query_param: 'key' }), { messages: [] });
    expect(globalThis.fetch.mock.calls[0][0]).toContain('key=mock-phase3a-key-123456');
    expect(r3.request.url).toContain('key=[REDACTED]');
    expect(JSON.stringify(r3)).not.toContain('mock-phase3a-key-123456');
  });

  it('错误响应中的 API Key 会被脱敏', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async function () { return 'invalid key mock-phase3a-key-123456'; },
      json: async function () { return {}; }
    });
    const r = await llm.chatCompleteDetailed(settingsOpenAI, { messages: [] });
    expect(r.ok).toBe(false);
    expect(r.error.message).not.toContain('mock-phase3a-key-123456');
    expect(r.error.message).toContain('[REDACTED]');
  });
});

describe('第三阶段 A · 模型参数适配', () => {
  it('Gemini 4 系列省略 temperature，保留 max_tokens；Gemini 3.1 Pro Preview 保留 temperature', () => {
    const p1 = llm.buildRequestPayload('gemini-4-hydrogen', { messages: [], temperature: 0.2, max_tokens: 64 });
    expect('temperature' in p1).toBe(false);
    expect(p1.max_tokens).toBe(64);
    expect('max_completion_tokens' in p1).toBe(false);
    expect(p1.model).toBe('gemini-4-hydrogen');

    const p2 = llm.buildRequestPayload('gemini-3.8-flash', { messages: [], temperature: 0.5 });
    expect('temperature' in p2).toBe(false);
    const p3 = llm.buildRequestPayload('gemini-3.1-pro-preview', { messages: [], temperature: 0.5, max_tokens: 32 });
    expect(p3.temperature).toBe(0.5);
    expect(p3.max_tokens).toBe(32);
  });

  it('Meta Muse 使用 max_completion_tokens、省略 temperature，支持合法 reasoning_effort', () => {
    ['muse-spark-1.3', 'muse-spark-1.2', 'muse-wonder-1.0', 'muse-ember-1.1'].forEach(function (model) {
      const p = llm.buildRequestPayload(model, { messages: [], temperature: 0, max_tokens: 20, reasoning_effort: 'HIGH' });
      expect('temperature' in p).toBe(false);
      expect('max_tokens' in p).toBe(false);
      expect(p.max_completion_tokens).toBe(20);
      expect(p.reasoning_effort).toBe('high');
      expect(llm.getModelAdapter(model).id).toBe('meta-muse');
    });
    const pBad = llm.buildRequestPayload('muse-spark-1.3', { messages: [], reasoning_effort: 'none' });
    expect('reasoning_effort' in pBad).toBe(false);
  });

  it('OpenAI GPT-6 / GPT-5.6 推理模型使用 max_completion_tokens、省略 temperature；gpt-4o-mini 回归不变', () => {
    ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-5.6-sol'].forEach(function (model) {
      const p = llm.buildRequestPayload(model, { messages: [], temperature: 0, max_tokens: 20 });
      expect('temperature' in p).toBe(false);
      expect('max_tokens' in p).toBe(false);
      expect(p.max_completion_tokens).toBe(20);
      expect(llm.getModelAdapter(model).id).toBe('openai-reasoning');
    });
    const legacy = llm.buildRequestPayload('gpt-4o-mini', { messages: [] });
    expect(legacy.temperature).toBe(0.8);
    expect(legacy.max_tokens).toBe(1200);
  });

  it('MiniMax-M 参数适配回归保持不变', () => {
    const p = llm.buildRequestPayload('MiniMax-M3.1-Flash', { messages: [], temperature: 0, max_tokens: 20 });
    expect('temperature' in p).toBe(false);
    expect(p.max_completion_tokens).toBe(20);
    expect('max_tokens' in p).toBe(false);
    expect(llm.getModelAdapter('MiniMax-M4').id).toBe('minimax-reasoning');
  });
});

describe('第三阶段 A · Mock 响应解析、多轮上下文与身份核验', () => {
  it('三家供应商 Mock 响应解析成功，身份 A 且 proof:false', async () => {
    const cases = [[settingsGemini, 'gemini-4-hydrogen'], [settingsMeta, 'muse-spark-1.3'], [settingsOpenAI, 'gpt-6.3-astra']];
    for (const [settings, model] of cases) {
      globalThis.fetch = vi.fn().mockResolvedValue(okResponse(model, '你好，我是' + model, {
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: '你好，我是' + model, reasoning_content: '内部思考' }
        }]
      }));
      const r = await llm.chatCompleteDetailed(settings, { messages: [{ role: 'user', content: 'hi' }], max_tokens: 30, temperature: 0 });
      expect(r.ok).toBe(true);
      expect(r.http.status).toBe(200);
      expect(r.response.model).toBe(model);
      expect(r.response.content).toBe('你好，我是' + model);
      expect(r.response.reasoningContent).toBe('内部思考');
      expect(r.response.finishReason).toBe('stop');
      expect(r.response.usage.total_tokens).toBe(14);
      expect(r.identity.code).toBe('A');
      expect(r.identity.proof).toBe(false);
      expect(r.identity.note).toContain('不构成密码学证明');
    }
  });

  it('多轮上下文 messages 原样传入请求体', async () => {
    const messages = [
      { role: 'system', content: '你是助手' },
      { role: 'user', content: '第一问' },
      { role: 'assistant', content: '第一答' },
      { role: 'user', content: '第二问' }
    ];
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse('gemini-4-hydrogen'));
    const r = await llm.chatCompleteDetailed(settingsGemini, { messages: messages, max_tokens: 20, temperature: 0 });
    expect(r.ok).toBe(true);
    const body = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(body.messages).toEqual(messages);
    expect(body.messages).toHaveLength(4);
    expect(r.request.params.messageCount).toBe(4);
    expect(r.request.params.max_tokens).toBe(20);
    expect('temperature' in body).toBe(false);
  });

  it('Mock 响应结构异常时身份 E，模型不一致时身份 B 且不自动换模型', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse({ choices: [] }));
    const r1 = await llm.chatCompleteDetailed(settingsMeta, { messages: [] });
    expect(r1.ok).toBe(false);
    expect(r1.identity.code).toBe('E');
    expect(r1.identity.proof).toBe(false);

    globalThis.fetch = vi.fn().mockResolvedValue(okResponse('gpt-6.2-sol'));
    const r2 = await llm.chatCompleteDetailed(settingsOpenAI, { messages: [] });
    expect(r2.ok).toBe(true);
    expect(r2.identity.code).toBe('B');
    expect(r2.identity.proof).toBe(false);
    expect(settingsOpenAI.model).toBe('gpt-6.3-astra');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('第三阶段 A · 配置保存与重启恢复、缺少 API Key', () => {
  const { registerSettingsIpc } = require('../electron/settings-ipc');

  function makeIpc() {
    const handlers = {};
    return { handlers: handlers, handle: function (name, fn) { handlers[name] = fn; } };
  }
  function makeStore(initial) {
    let current = Object.assign({}, initial || {});
    return {
      getSettings: function () { return Object.assign({}, current); },
      saveSettings: function (patch) { current = Object.assign({}, current, patch); return true; }
    };
  }

  it('settings:save / settings:get 持久化三家供应商配置并模拟重启恢复，且剥离 api_key', async () => {
    for (const settings of [settingsGemini, settingsMeta, settingsOpenAI]) {
      const ipc1 = makeIpc();
      const store1 = makeStore();
      registerSettingsIpc(ipc1, { getStore: function () { return store1; }, chatComplete: vi.fn(), chatCompleteDetailed: vi.fn() });
      await ipc1.handlers['settings:save'](null, Object.assign({}, settings, { api_key: 'secret-should-not-persist' }));
      const persisted = store1.getSettings();
      expect(persisted).toMatchObject(settings);
      expect(persisted).not.toHaveProperty('api_key');
      expect(JSON.stringify(persisted)).not.toContain('secret-should-not-persist');

      // 模拟重启：用同一持久化数据创建新的 store 与 IPC 注册
      const ipc2 = makeIpc();
      const store2 = makeStore(persisted);
      registerSettingsIpc(ipc2, { getStore: function () { return store2; }, chatComplete: vi.fn(), chatCompleteDetailed: vi.fn() });
      const restored = await ipc2.handlers['settings:get'](null);
      expect(restored).toMatchObject(settings);
      expect(restored).not.toHaveProperty('api_key');
    }
  });

  it('缺少 API Key 时返回明确提示、不发请求、身份 D 且 proof:false', async () => {
    getApiKeySpy.mockResolvedValue('');
    for (const [settings, model] of [[settingsGemini, 'gemini-4-hydrogen'], [settingsMeta, 'muse-spark-1.3'], [settingsOpenAI, 'gpt-6.3-astra']]) {
      globalThis.fetch = vi.fn();
      const r = await llm.chatCompleteDetailed(settings, { messages: [{ role: 'user', content: 'hi' }] });
      expect(r.ok).toBe(false);
      expect(r.error.type).toBe('missing_api_key');
      expect(r.error.message).toContain('未配置 API Key');
      expect(r.http.status).toBeNull();
      expect(r.identity.code).toBe('D');
      expect(r.identity.proof).toBe(false);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
    getApiKeySpy.mockResolvedValue('');
    globalThis.fetch = vi.fn();
    await expect(llm.chatComplete(settingsGemini, { messages: [] })).rejects.toThrow(/未配置 API Key/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('chatComplete 既有契约保持：成功返回字符串、失败抛错带 code', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse('gpt-6.3-astra', 'ok'));
    const text = await llm.chatComplete(settingsOpenAI, { messages: [{ role: 'user', content: 'hi' }] });
    expect(text).toBe('ok');
    getApiKeySpy.mockResolvedValue('');
    await expect(llm.chatComplete(settingsOpenAI, { messages: [] })).rejects.toMatchObject({ code: 'missing_api_key' });
  });
});

describe('第三阶段 A · 设置页 UI（预设模型、配置说明、无 Key 不伪造成功）', () => {
  function makeElement(id) {
    return {
      id: id,
      value: '',
      innerHTML: '',
      textContent: '',
      style: {},
      classList: { add: function () {}, remove: function () {}, contains: function () { return false; } },
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      focus: function () {},
      select: function () {},
      setAttribute: function () {},
      addEventListener: function () {}
    };
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  it('设置页标记包含预设模型选择器与供应商配置说明容器', () => {
    expect(html).toContain('id="cfgModelPreset"');
    expect(html).toContain('id="cfgModelPresetField"');
    expect(html).toContain('id="cfgProviderInfo"');
    expect(html).toContain('onModelPresetChange()');
  });

  it('选择供应商填入 Base URL / API 路径 / 认证方式；预设模型可切换并保留手动输入', () => {
    const els = new Map();
    const getEl = function (id) { if (!els.has(id)) els.set(id, makeElement(id)); return els.get(id); };
    const document = { getElementById: getEl };
    const state = { settings: { provider: 'custom' } };
    const deps = { window: {}, document: document, state: state, MODEL_PROVIDERS: providers, esc: esc };
    const fnNames = ['syncModelPresetSelect', 'updateProviderHint'];
    const decls = fnNames.map(pickFunction).join('\n');
    const winFns = 'window.onModelPresetChange = ' + pickWindowFn('onModelPresetChange') + ';'
      + 'window.pickProvider = ' + pickWindowFn('pickProvider') + ';';
    const body = decls + '\n' + winFns + '\nreturn { updateProviderHint: updateProviderHint, syncModelPresetSelect: syncModelPresetSelect };';
    // 通过真实 updateProviderHint 同步预设选择
    const factory = new Function(
      'window', 'document', 'state', 'MODEL_PROVIDERS', 'esc',
      'applyModelTrigger', 'updateFinalUrlPreview', 'closeModelPicker', 'onAuthTypeChange',
      body
    );
    const helpers = factory(
      deps.window, document, state, providers, esc,
      function (pid) { helpers.updateProviderHint(pid); },
      function () {}, function () {}, function () {}
    );

    // 模拟用户选中 Gemini
    deps.window.pickProvider('gemini');
    expect(state.settings.provider).toBe('gemini');
    expect(getEl('cfgBase').value).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
    expect(getEl('cfgApiPath').value).toBe('chat/completions');
    expect(getEl('cfgAuthType').value).toBe('bearer');
    expect(getEl('cfgModel').value).toBe('gemini-4-hydrogen');
    expect(getEl('cfgProviderInfo').textContent).toContain('Base URL：https://generativelanguage.googleapis.com/v1beta/openai');
    expect(getEl('cfgProviderInfo').textContent).toContain('API 路径：chat/completions');
    expect(getEl('cfgProviderInfo').textContent).toContain('Authorization: Bearer');
    expect(getEl('cfgProviderHint').textContent).toContain('非 Vertex AI OAuth');
    expect(getEl('cfgModelPresetField').style.display).toBe('');
    expect(getEl('cfgModelPreset').innerHTML).toContain('gemini-4-hydrogen');
    expect(getEl('cfgModelPreset').value).toBe('gemini-4-hydrogen');

    // 切换预设模型
    getEl('cfgModelPreset').value = 'gemini-3.1-pro-preview';
    deps.window.onModelPresetChange();
    expect(getEl('cfgModel').value).toBe('gemini-3.1-pro-preview');

    // 手动输入模型 ID：保存时以输入框为准，预设不匹配也不覆盖
    getEl('cfgModel').value = 'gemini-custom-id';
    deps.window.pickProvider('meta');
    expect(getEl('cfgModel').value).toBe('muse-spark-1.3');
    expect(getEl('cfgProviderHint').textContent).toContain('muse-wonder-1.0 为预览版');
    expect(getEl('cfgModelPreset').innerHTML).toContain('muse-wonder-1.0');
    getEl('cfgModel').value = 'my-manual-model';
    getEl('cfgModelPreset').value = '';
    deps.window.onModelPresetChange();
    expect(getEl('cfgModel').value).toBe('my-manual-model');

    // 自定义模型隐藏预设与配置说明
    deps.window.pickProvider('custom');
    expect(getEl('cfgModelPresetField').style.display).toBe('none');
    expect(getEl('cfgProviderInfo').style.display).toBe('none');
    expect(getEl('cfgApiPath').value).toBe('');
  });

  it('未配置 API Key 时 testCfg 显示缺少 Key 提示，不调用 generate，不伪造连接成功', async () => {
    const els = new Map();
    const getEl = function (id) { if (!els.has(id)) els.set(id, makeElement(id)); return els.get(id); };
    const document = { getElementById: getEl };
    const state = { settings: { provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-6.3-astra', hasApiKey: false } };
    const api = {
      generate: vi.fn(async function () { return '不应被调用'; }),
      secretsStatus: vi.fn(async function () { return { hasApiKey: false }; }),
      saveSettings: vi.fn(async function () { return true; })
    };
    const window = { api: api };
    const fn = pickWindowFn('testCfg');
    const factory = new Function(
      'window', 'document', 'state', 'esc', 'cleanAiError',
      'resolveProviderForBase', 'persistSettings', 'renderApiKeyStatus', 'noteModel',
      'window.testCfg = ' + fn + ';'
    );
    factory(
      window, document, state, esc,
      function (e) { return String((e && e.message) || e || ''); },
      function () { return 'openai'; },
      function () { return Promise.resolve(true); },
      function () {},
      function () {}
    );
    getEl('cfgBase').value = 'https://api.openai.com/v1';
    getEl('cfgModel').value = 'gpt-6.3-astra';
    getEl('cfgKey').value = '';
    await window.testCfg();
    expect(api.generate).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(getEl('cfgStatus').innerHTML).toContain('请先填写 API Key');
    expect(getEl('cfgStatus').innerHTML).not.toContain('连接成功');
  });
});
