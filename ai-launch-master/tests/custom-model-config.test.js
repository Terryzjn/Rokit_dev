'use strict';

// ROKIT-AI-PROVIDER-REPAIR-PHASE2-001
// 自定义模型基础配置：API 路径拼接、四种认证方式、额外 Header 安全读取与日志/错误脱敏、参数策略。
// 全部离线：fetch 与 secrets 均打桩，不访问外网、不读取真实 OS 凭据。

const secretsMock = require('../electron/secrets');
const getApiKeySpy = vi.spyOn(secretsMock, 'getApiKey').mockResolvedValue('mock-secret-key-12345');
const getCustomHeadersSpy = vi.spyOn(secretsMock, 'getCustomHeaders').mockResolvedValue({});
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

function okResponse(model) {
  return jsonResponse({
    id: 'resp-custom',
    object: 'chat.completion',
    created: 1766730000,
    model: model || 'custom-model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '连接成功' } }],
    usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 }
  });
}

const baseSettings = {
  provider: 'custom',
  base_url: 'https://proxy.example/v1',
  model: 'custom-model'
};

describe('自定义模型 · API 路径拼接', () => {
  it('默认不填 api_path 时拼接 /chat/completions', () => {
    expect(llm.buildChatCompletionsUrl('https://proxy.example/v1')).toBe('https://proxy.example/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://api.deepseek.com')).toBe('https://api.deepseek.com/chat/completions');
  });

  it('Base URL + 相对路径组合（带或不带前导斜杠）', () => {
    expect(llm.buildChatCompletionsUrl('https://proxy.example', { api_path: '/v2/chat/completions' }))
      .toBe('https://proxy.example/v2/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://proxy.example/api', { api_path: 'chat/completions' }))
      .toBe('https://proxy.example/api/chat/completions');
  });

  it('api_path 为完整端点 URL 时不再拼接 Base URL', () => {
    expect(llm.buildChatCompletionsUrl('https://ignored.example/v1', { api_path: 'https://full.example/v3/chat/completions' }))
      .toBe('https://full.example/v3/chat/completions');
    expect(llm.buildChatCompletionsUrl('', { api_path: 'https://full.example/v3/chat/completions/' }))
      .toBe('https://full.example/v3/chat/completions');
  });

  it('Base URL 已含 chat/completions 或同路径时不重复拼接', () => {
    expect(llm.buildChatCompletionsUrl('https://proxy.example/v1/chat/completions')).toBe('https://proxy.example/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://proxy.example/v1/chat/completions', { api_path: '/chat/completions' }))
      .toBe('https://proxy.example/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://proxy.example/v1/chat/completions', { api_path: '/chat/completions/' }))
      .toBe('https://proxy.example/v1/chat/completions');
  });

  it('api_path 为空字符串/仅斜杠时按默认拼接处理', () => {
    expect(llm.buildChatCompletionsUrl('https://proxy.example/v1', { api_path: '   ' })).toBe('https://proxy.example/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://proxy.example/v1', { api_path: '/' })).toBe('https://proxy.example/v1');
  });

  it('MiniMax 根地址特殊规则保持兼容', () => {
    expect(llm.buildChatCompletionsUrl('https://api.minimax.cn')).toBe('https://api.minimax.cn/v1/chat/completions');
    expect(llm.buildChatCompletionsUrl('https://api.minimax.io/')).toBe('https://api.minimax.io/v1/chat/completions');
  });
});

describe('自定义模型 · 认证方式', () => {
  beforeEach(() => {
    getApiKeySpy.mockResolvedValue('mock-secret-key-12345');
    getCustomHeadersSpy.mockResolvedValue({});
  });

  it('默认 Bearer：发送 Authorization: Bearer <key>', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(baseSettings, { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(true);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers.Authorization).toBe('Bearer mock-secret-key-12345');
    expect(res.request.authType).toBe('bearer');
  });

  it('api-key Header：发送 api-key: <key>，不发送 Authorization', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, { auth_type: 'api-key' }), {
      messages: [{ role: 'user', content: 'hi' }]
    });
    expect(res.ok).toBe(true);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers['api-key']).toBe('mock-secret-key-12345');
    expect('Authorization' in headers).toBe(false);
    expect(res.request.authHeaderName).toBe('api-key');
  });

  it('自定义认证 Header：使用指定名称；空名称默认 x-api-key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = fetchMock;
    const r1 = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, {
      auth_type: 'header', auth_header_name: 'X-Custom-Auth'
    }), { messages: [{ role: 'user', content: 'hi' }] });
    expect(r1.ok).toBe(true);
    expect(fetchMock.mock.calls[0][1].headers['X-Custom-Auth']).toBe('mock-secret-key-12345');
    expect('Authorization' in fetchMock.mock.calls[0][1].headers).toBe(false);

    const r2 = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, { auth_type: 'header' }), {
      messages: [{ role: 'user', content: 'hi' }]
    });
    expect(r2.ok).toBe(true);
    expect(fetchMock.mock.calls[1][1].headers['x-api-key']).toBe('mock-secret-key-12345');
  });

  it('Query Key：密钥只进请求 URL，展示/结果 URL 脱敏为 [REDACTED]', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, {
      auth_type: 'query', auth_query_param: 'api_key'
    }), { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(true);
    const calledUrl = fetchMock.mock.calls[0][0];
    expect(calledUrl).toBe('https://proxy.example/v1/chat/completions?api_key=mock-secret-key-12345');
    expect(res.request.url).toBe('https://proxy.example/v1/chat/completions?api_key=[REDACTED]');
    expect(JSON.stringify(res)).not.toContain('mock-secret-key-12345');
  });

  it('Query Key 默认参数名为 key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, { auth_type: 'query' }), {
      messages: [{ role: 'user', content: 'hi' }]
    });
    expect(res.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toContain('?key=mock-secret-key-12345');
    expect(res.request.url).toContain('?key=[REDACTED]');
  });

  it('认证 Header 名含空格或非法字符时拒绝请求且不调用 fetch', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, {
      auth_type: 'header', auth_header_name: 'Bad Header'
    }), { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(false);
    expect(res.error.type).toBe('invalid_config');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Query 参数名非法时拒绝请求', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, {
      auth_type: 'query', auth_query_param: 'bad param&x=1'
    }), { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(false);
    expect(res.error.type).toBe('invalid_config');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('自定义模型 · 额外 Header 安全读取与脱敏', () => {
  beforeEach(() => {
    getApiKeySpy.mockResolvedValue('mock-secret-key-12345');
  });

  it('仅按 custom_header_names 登记的 Header 从安全存储读取并发送', async () => {
    getCustomHeadersSpy.mockResolvedValue({ 'X-Trace-Id': 'trace-secret-value', 'X-Unused': 'unused-secret' });
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, {
      custom_header_names: JSON.stringify(['X-Trace-Id'])
    }), { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(true);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers['X-Trace-Id']).toBe('trace-secret-value');
    expect('X-Unused' in headers).toBe(false);
    expect(res.request.customHeaderNames).toEqual(['X-Trace-Id']);
    expect(JSON.stringify(res)).not.toContain('trace-secret-value');
    expect(JSON.stringify(res)).not.toContain('unused-secret');
  });

  it('禁止通过额外 Header 覆盖 Authorization / Content-Type 等保留 Header', async () => {
    getCustomHeadersSpy.mockResolvedValue({ Authorization: 'Bearer attacker', 'X-Ok': 'ok-value' });
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, {
      custom_header_names: JSON.stringify(['Authorization', 'X-Ok'])
    }), { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(true);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers.Authorization).toBe('Bearer mock-secret-key-12345');
    expect(headers['X-Ok']).toBe('ok-value');
  });

  it('未登记 custom_header_names 时不访问额外 Header 安全存储', async () => {
    getCustomHeadersSpy.mockClear();
    getCustomHeadersSpy.mockResolvedValue({});
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(baseSettings, { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(true);
    expect(getCustomHeadersSpy).not.toHaveBeenCalled();
  });

  it('错误响应回显密钥/额外 Header/Query Key 时一律脱敏', async () => {
    getCustomHeadersSpy.mockResolvedValue({ 'X-Trace-Id': 'trace-secret-value' });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async function () {
        return 'bad key mock-secret-key-12345 header trace-secret-value url ?api_key=query-secret-999';
      },
      json: async function () { return {}; }
    });
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, {
      auth_type: 'query', auth_query_param: 'api_key',
      custom_header_names: JSON.stringify(['X-Trace-Id'])
    }), { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(false);
    const text = JSON.stringify(res);
    expect(text).not.toContain('mock-secret-key-12345');
    expect(text).not.toContain('trace-secret-value');
    expect(text).not.toContain('query-secret-999');
    expect(res.error.message).toContain('[REDACTED]');
  });

  it('网络异常消息含密钥时同样脱敏', async () => {
    getCustomHeadersSpy.mockResolvedValue({ 'X-Trace-Id': 'trace-secret-value' });
    const fetchMock = vi.fn().mockRejectedValue(new Error('connect failed: mock-secret-key-12345 trace-secret-value'));
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, {
      custom_header_names: JSON.stringify(['X-Trace-Id'])
    }), { messages: [{ role: 'user', content: 'hi' }] });
    expect(res.ok).toBe(false);
    expect(res.error.type).toBe('network');
    const text = JSON.stringify(res);
    expect(text).not.toContain('mock-secret-key-12345');
    expect(text).not.toContain('trace-secret-value');
  });
});

describe('自定义模型 · 参数适配策略', () => {
  it('普通模型默认发送 temperature 与 max_tokens', () => {
    const p = llm.buildRequestPayload('custom-model', {
      messages: [], temperature: 0.3, max_tokens: 88
    });
    expect(p.temperature).toBe(0.3);
    expect(p.max_tokens).toBe(88);
    expect('max_completion_tokens' in p).toBe(false);
  });

  it('可选 max_tokens_field 显式覆盖字段', () => {
    const p = llm.buildRequestPayload('custom-model', {
      messages: [], max_tokens: 64
    }, { max_tokens_field: 'max_completion_tokens' });
    expect(p.max_completion_tokens).toBe(64);
    expect('max_tokens' in p).toBe(false);
  });

  it('可选 omit_temperature=1 省略 temperature，并在详细结果记录 ignoredParams', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed(Object.assign({}, baseSettings, {
      omit_temperature: '1'
    }), { messages: [{ role: 'user', content: 'hi' }], temperature: 0.7 });
    expect(res.ok).toBe(true);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect('temperature' in body).toBe(false);
    expect(res.request.parameterPolicy).toEqual({ maxTokensField: 'max_tokens', omitTemperature: true });
    expect(res.request.ignoredParams).toContain('temperature');
  });

  it('MiniMax-M 系列默认省略 temperature、使用 max_completion_tokens 且保留 reasoning_effort', () => {
    const p = llm.buildRequestPayload('MiniMax-M4', {
      messages: [], temperature: 0.7, max_tokens: 50, reasoning_effort: 'HIGH'
    });
    expect('temperature' in p).toBe(false);
    expect('max_tokens' in p).toBe(false);
    expect(p.max_completion_tokens).toBe(50);
    expect(p.reasoning_effort).toBe('high');
  });

  it('MiniMax 可选 omit_temperature=0 可显式发送 temperature', () => {
    const p = llm.buildRequestPayload('MiniMax-M4', {
      messages: [], temperature: 0.2, max_tokens: 30
    }, { omit_temperature: '0' });
    expect(p.temperature).toBe(0.2);
    expect(p.max_completion_tokens).toBe(30);
  });
});
