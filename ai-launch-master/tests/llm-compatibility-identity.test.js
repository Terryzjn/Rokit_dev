'use strict';

// MiniMax M3.1-Flash 兼容参数、响应解析、模型身份核验与详细结果行为测试。
// 全部离线：fetch 与 secrets.getApiKey 均打桩，不读取真实凭据、不访问网络。

const secretsMock = require('../electron/secrets');
const getApiKeySpy = vi.spyOn(secretsMock, 'getApiKey').mockResolvedValue('mock-api-key');
const llm = require('../electron/llm');

function jsonResponse(data, status) {
  const code = status == null ? 200 : status;
  return {
    ok: code >= 200 && code < 300,
    status: code,
    json: async function () { return data; },
    text: async function () { return typeof data === 'string' ? data : JSON.stringify(data); }
  };
}

function errorResponse(status, body) {
  return {
    ok: false,
    status: status,
    text: async function () { return body; },
    json: async function () { return JSON.parse(body); }
  };
}

const settingsMiniMax = {
  provider: 'custom',
  base_url: 'https://api.minimax.cn/v1',
  model: 'MiniMax-M3.1-Flash'
};

const sampleResponse = {
  id: 'resp-1',
  object: 'chat.completion',
  created: 1766730000,
  model: 'MiniMax-M3.1-Flash',
  choices: [{
    index: 0,
    finish_reason: 'stop',
    message: {
      role: 'assistant',
      reasoning_content: '想一想，用户要求四个字。',
      content: '连接成功'
    }
  }],
  usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
};

describe('llm · URL 规范化', () => {
  it('MiniMax /v1 与根地址、尾斜杠、已含 chat/completions 均不重复拼接', () => {
    expect(llm.buildChatCompletionsUrl('https://api.minimax.cn/v1')).toBe('https://api.minimax.cn/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://api.minimax.cn/v1///')).toBe('https://api.minimax.cn/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://api.minimax.cn')).toBe('https://api.minimax.cn/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://api.minimax.io/')).toBe('https://api.minimax.io/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://api.minimax.cn/v1/chat/completions')).toBe('https://api.minimax.cn/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://proxy.example/openai/v1')).toBe('https://proxy.example/openai/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('')).toBe('https://api.deepseek.com/chat/completions');
  });
});

describe('llm · 模型参数适配', () => {
  it('MiniMax-M3.1-Flash 省略 temperature，max_tokens 适配为 max_completion_tokens', () => {
    const payload = llm.buildRequestPayload('MiniMax-M3.1-Flash', {
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0,
      max_tokens: 20
    });
    expect(payload.model).toBe('MiniMax-M3.1-Flash');
    expect('temperature' in payload).toBe(false);
    expect('max_tokens' in payload).toBe(false);
    expect(payload.max_completion_tokens).toBe(20);
    expect(payload.stream).toBe(false);
    expect(payload.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('MiniMax 支持 max_completion_tokens 与合法 reasoning_effort，忽略非法 reasoning_effort', () => {
    const p1 = llm.buildRequestPayload('MiniMax-M4', {
      messages: [],
      max_completion_tokens: 321,
      reasoning_effort: 'HIGH'
    });
    expect(p1.max_completion_tokens).toBe(321);
    expect(p1.reasoning_effort).toBe('high');
    expect('temperature' in p1).toBe(false);

    const p2 = llm.buildRequestPayload('MiniMax-M3.1-Flash', {
      messages: [],
      reasoning_effort: 'turbo'
    });
    expect('reasoning_effort' in p2).toBe(false);
    expect(p2.max_completion_tokens).toBe(1200);
  });

  it('其他 OpenAI 兼容模型保持 temperature + max_tokens 回归行为', () => {
    const payload = llm.buildRequestPayload('deepseek-chat', {
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.5,
      max_tokens: 500
    });
    expect(payload.temperature).toBe(0.5);
    expect(payload.max_tokens).toBe(500);
    expect('max_completion_tokens' in payload).toBe(false);
    expect(payload.stream).toBe(false);

    const defaults = llm.buildRequestPayload('gpt-4o-mini', { messages: [] });
    expect(defaults.temperature).toBe(0.8);
    expect(defaults.max_tokens).toBe(1200);
  });
});

describe('llm · 响应解析', () => {
  it('识别 model、content、reasoning_content、finish_reason、usage 且不混淆内容', () => {
    const parsed = llm.parseChatCompletionResponse(sampleResponse);
    expect(parsed.model).toBe('MiniMax-M3.1-Flash');
    expect(parsed.content).toBe('连接成功');
    expect(parsed.reasoningContent).toBe('想一想，用户要求四个字。');
    expect(parsed.content).not.toBe(parsed.reasoningContent);
    expect(parsed.finishReason).toBe('stop');
    expect(parsed.usage).toEqual({ prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 });
  });

  it('只有 reasoning_content 没有 content 时判为结构异常，不以 reasoning 冒充回答', () => {
    const data = {
      model: 'm',
      choices: [{ finish_reason: 'stop', message: { reasoning_content: '这是思考过程' } }]
    };
    expect(() => llm.parseChatCompletionResponse(data)).toThrow(/content/);
    expect(() => llm.parseChatCompletionResponse({
      model: 'm',
      choices: [{ message: { content: '', reasoning_content: '思考' } }]
    })).toThrow(/未生成可用回复/);
  });

  it('响应缺少 model 时不应以请求模型补齐', async () => {
    const noModel = Object.assign({}, sampleResponse);
    delete noModel.model;
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(noModel));
    const r = await llm.chatCompleteDetailed(settingsMiniMax, { messages: [{ role: 'user', content: 'hi' }] });
    expect(r.ok).toBe(true);
    expect(r.request.model).toBe('MiniMax-M3.1-Flash');
    expect(r.response.model).toBeNull();
    expect(r.identity.code).toBe('C');
    expect(r.identity.responseModel).toBeNull();
  });
});

describe('llm · 模型身份核验 A-E', () => {
  beforeEach(() => {
    getApiKeySpy.mockResolvedValue('mock-api-key');
  });

  it('A：请求模型与响应模型一致', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(sampleResponse));
    const r = await llm.chatCompleteDetailed(settingsMiniMax, {
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 20,
      temperature: 0
    });
    expect(r.ok).toBe(true);
    expect(r.http.status).toBe(200);
    expect(r.request.model).toBe('MiniMax-M3.1-Flash');
    expect(r.request.url).toBe('https://api.minimax.cn/v1/chat/completions');
    expect(r.request.provider).toBe('custom');
    expect(r.request.params.temperature).toBeUndefined();
    expect(r.request.params.max_completion_tokens).toBe(20);
    expect(r.response.model).toBe('MiniMax-M3.1-Flash');
    expect(r.response.content).toBe('连接成功');
    expect(r.response.reasoningContent).toBe('想一想，用户要求四个字。');
    expect(r.response.finishReason).toBe('stop');
    expect(r.response.usage.total_tokens).toBe(20);
    expect(r.identity.code).toBe('A');
    expect(r.identity.match).toBe(true);
    expect(r.identity.proof).toBe(false);

    const body = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect('temperature' in body).toBe(false);
    expect(body.max_completion_tokens).toBe(20);
    expect('max_tokens' in body).toBe(false);
    expect(JSON.stringify(r)).not.toContain('mock-api-key');
  });

  it('B：请求模型与响应模型不一致，且不自动换模型', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(Object.assign({}, sampleResponse, { model: 'Other-Model' })));
    const settings = Object.assign({}, settingsMiniMax);
    const r = await llm.chatCompleteDetailed(settings, { messages: [{ role: 'user', content: 'hi' }] });
    expect(r.ok).toBe(true);
    expect(r.request.model).toBe('MiniMax-M3.1-Flash');
    expect(r.response.model).toBe('Other-Model');
    expect(r.identity.code).toBe('B');
    expect(r.identity.match).toBe(false);
    expect(settings.model).toBe('MiniMax-M3.1-Flash');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch.mock.calls[0][0]).toBe('https://api.minimax.cn/v1/chat/completions');
  });

  it('不采信回答中自称的模型身份，仅按响应 model 字段判定', async () => {
    const selfClaim = Object.assign({}, sampleResponse, {
      model: 'MiniMax-M3.1-Flash',
      choices: [{
        finish_reason: 'stop',
        message: { role: 'assistant', content: '我是 GPT-5。' }
      }]
    });
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(selfClaim));
    const r1 = await llm.chatCompleteDetailed(settingsMiniMax, { messages: [] });
    expect(r1.identity.code).toBe('A');

    const mismatch = Object.assign({}, sampleResponse, {
      model: 'MiniMax-M3.1-Flash-Old',
      choices: [{
        finish_reason: 'stop',
        message: { role: 'assistant', content: '我是 MiniMax-M3.1-Flash。' }
      }]
    });
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(mismatch));
    const r2 = await llm.chatCompleteDetailed(settingsMiniMax, { messages: [] });
    expect(r2.identity.code).toBe('B');
  });

  it('D：HTTP 错误与网络异常返回 ok=false / 身份 D，不抛出未捕获异常', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(errorResponse(401, 'unauthorized'));
    const r1 = await llm.chatCompleteDetailed(settingsMiniMax, { messages: [] });
    expect(r1.ok).toBe(false);
    expect(r1.http.status).toBe(401);
    expect(r1.identity.code).toBe('D');
    expect(r1.error.type).toBe('auth_error');
    expect(r1.error.message).toMatch(/鉴权失败.*401/);
    expect(r1.response).toBeNull();

    globalThis.fetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const r2 = await llm.chatCompleteDetailed(settingsMiniMax, { messages: [] });
    expect(r2.ok).toBe(false);
    expect(r2.identity.code).toBe('D');
    expect(r2.error.type).toBe('network');
    expect(r2.error.message).toContain('ECONNREFUSED');
  });

  it('D：缺少 API Key 时不发请求', async () => {
    getApiKeySpy.mockResolvedValueOnce('');
    globalThis.fetch = vi.fn();
    const r = await llm.chatCompleteDetailed(Object.assign({}, settingsMiniMax, { api_key: '' }), { messages: [] });
    expect(r.ok).toBe(false);
    expect(r.identity.code).toBe('D');
    expect(r.error.type).toBe('missing_api_key');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('E：非 JSON、缺少 choices/content、空回答均返回身份 E', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async function () { throw new Error('bad json'); }
    });
    const r1 = await llm.chatCompleteDetailed(settingsMiniMax, { messages: [] });
    expect(r1.ok).toBe(false);
    expect(r1.identity.code).toBe('E');
    expect(r1.error.message).toMatch(/结构异常/);

    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse({ model: 'MiniMax-M3.1-Flash', choices: [{ message: { reasoning_content: '只有思考' } }] }));
    const r2 = await llm.chatCompleteDetailed(settingsMiniMax, { messages: [] });
    expect(r2.ok).toBe(false);
    expect(r2.identity.code).toBe('E');
    expect(r2.response).toBeNull();

    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse({ model: 'MiniMax-M3.1-Flash', choices: [{ message: { content: '   ' } }] }));
    const r3 = await llm.chatCompleteDetailed(settingsMiniMax, { messages: [] });
    expect(r3.ok).toBe(false);
    expect(r3.identity.code).toBe('E');
    expect(r3.error.message).toMatch(/为空/);
  });

  it('classifyModelIdentity 直接分类 A/B/C/D/E', () => {
    const base = {
      provider: 'custom',
      endpoint: 'https://api.minimax.cn/v1/chat/completions',
      requestModel: 'MiniMax-M3.1-Flash',
      httpStatus: 200,
      responseStructureValid: true
    };
    expect(llm.classifyModelIdentity(Object.assign({}, base, { responseModel: 'MiniMax-M3.1-Flash' })).code).toBe('A');
    expect(llm.classifyModelIdentity(Object.assign({}, base, { responseModel: 'Other' })).code).toBe('B');
    expect(llm.classifyModelIdentity(Object.assign({}, base, { responseModel: null })).code).toBe('C');
    expect(llm.classifyModelIdentity(Object.assign({}, base, { responseModel: null, requestFailed: true })).code).toBe('D');
    expect(llm.classifyModelIdentity(Object.assign({}, base, { responseStructureValid: false, responseModel: null })).code).toBe('E');
  });

  it('旧 chatComplete 保持成功返回字符串、失败抛错兼容行为', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(sampleResponse));
    const text = await llm.chatComplete(settingsMiniMax, { messages: [] });
    expect(text).toBe('连接成功');

    globalThis.fetch = vi.fn().mockResolvedValue(errorResponse(404, 'model_not_found'));
    await expect(llm.chatComplete(settingsMiniMax, { messages: [] })).rejects.toThrow(/模型不存在.*404/);
  });
});

describe('settings-ipc · withMetadata 详细结果通道', () => {
  const { registerSettingsIpc } = require('../electron/settings-ipc');

  function harness(deps) {
    const handlers = new Map();
    const registered = [];
    const ipcMain = {
      handle: function (ch, fn) { registered.push(ch); handlers.set(ch, fn); }
    };
    registerSettingsIpc(ipcMain, deps);
    return { handlers: handlers, registered: registered, handler: handlers.get('llm:generate') };
  }

  it('withMetadata=true 且注入 chatCompleteDetailed 时返回结构化结果，不改通道数量', async () => {
    const settings = { provider: 'custom', base_url: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash' };
    const detailedResult = { ok: true, identity: { code: 'A' }, request: { model: settings.model }, response: { content: '连接成功' } };
    const chatComplete = vi.fn();
    const chatCompleteDetailed = vi.fn(async function () { return detailedResult; });
    const h = harness({
      getStore: function () { return { getSettings: function () { return settings; } }; },
      chatComplete: chatComplete,
      chatCompleteDetailed: chatCompleteDetailed
    });
    const req = { messages: [{ role: 'user', content: 'hi' }], withMetadata: true };
    const r = await h.handler(null, req);
    expect(r).toBe(detailedResult);
    expect(chatCompleteDetailed).toHaveBeenCalledTimes(1);
    expect(chatCompleteDetailed.mock.calls[0][0]).toBe(settings);
    expect(chatCompleteDetailed.mock.calls[0][1]).toBe(req);
    expect(chatComplete).not.toHaveBeenCalled();
    expect(h.registered).toEqual(['settings:get', 'settings:save', 'llm:generate']);
  });

  it('不带 withMetadata 时保持旧 chatComplete 字符串路径', async () => {
    const chatComplete = vi.fn(async function () { return 'ok'; });
    const chatCompleteDetailed = vi.fn();
    const h = harness({
      getStore: function () { return { getSettings: function () { return {}; } }; },
      chatComplete: chatComplete,
      chatCompleteDetailed: chatCompleteDetailed
    });
    const req = { messages: [] };
    const r = await h.handler(null, req);
    expect(r).toBe('ok');
    expect(chatComplete).toHaveBeenCalledTimes(1);
    expect(chatCompleteDetailed).not.toHaveBeenCalled();
  });
});
