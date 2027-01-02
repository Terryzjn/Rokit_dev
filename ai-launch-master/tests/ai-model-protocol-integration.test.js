'use strict';

// ROKIT-AI-MODEL-VOICE-END-TO-END-INTEGRATION-001 · A/D 专项
// 协议选择、认证 Header、请求体/响应解析、模型身份上下文、设置持久化与前端接线。
// 全部离线：fetch 与 secrets 打桩，不调用真实 API、不读取真实 OS 凭据。

const fs = require('fs');
const path = require('path');
const secretsMock = require('../electron/secrets');
const llm = require('../electron/llm');
const { createEnv } = require('./helpers/ai-credential-fixture');

const ROOT = path.resolve(__dirname, '..');
const TEST_KEY = 'sk-test-protocol-0123456789abcdef';

function jsonResponse(data, status) {
  const code = status == null ? 200 : status;
  return {
    ok: code >= 200 && code < 300,
    status: code,
    json: async function () { return data; },
    text: async function () { return typeof data === 'string' ? data : JSON.stringify(data); }
  };
}

describe('A · API 兼容协议构造与解析', function () {
  let getApiKeySpy;
  let originalFetch;

  beforeEach(function () {
    originalFetch = globalThis.fetch;
    getApiKeySpy = vi.spyOn(secretsMock, 'getApiKey').mockResolvedValue(TEST_KEY);
    llm.setAiCredentialService(null);
  });

  afterEach(function () {
    llm.setAiCredentialService(null);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('协议清单、默认值、未知协议与 System One 不可用标注', function () {
    expect(llm.API_PROTOCOL_DEFAULT).toBe('chat-completions');
    expect(llm.API_PROTOCOLS['chat-completions'].available).toBe(true);
    expect(llm.API_PROTOCOLS['responses'].available).toBe(true);
    expect(llm.API_PROTOCOLS['anthropic-messages'].available).toBe(true);
    expect(llm.API_PROTOCOLS['gemini-native'].available).toBe(true);
    expect(llm.API_PROTOCOLS['system-one'].available).toBe(false);
    expect(llm.API_PROTOCOLS['system-one'].unavailableReason).toMatch(/不可用/);
    expect(llm.normalizeApiProtocol('')).toBe('chat-completions');
    expect(llm.normalizeApiProtocol(null)).toBe('chat-completions');
    expect(llm.normalizeApiProtocol(' Anthropic-Messages ')).toBe('anthropic-messages');
    expect(llm.normalizeApiProtocol('unknown-x')).toBe('unsupported:unknown-x');
    expect(llm.isSupportedApiProtocol('system-one')).toBe(false);
    expect(llm.isSupportedApiProtocol('unsupported:unknown-x')).toBe(false);
    expect(llm.protocolUnavailableMessage('system-one')).toMatch(/System One/);
    expect(llm.protocolUnavailableMessage('unsupported:unknown-x')).toContain('unknown-x');
  });

  it('按协议构造 URL、请求体，并完成认证方式隔离', async function () {
    // Responses
    let fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      id: 'resp_1', object: 'response', model: 'gpt-x', status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'responses ok' }] }],
      usage: { total_tokens: 3 }
    }));
    globalThis.fetch = fetchMock;
    let res = await llm.chatCompleteDetailed({
      provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-x', api_protocol: 'responses'
    }, { messages: [{ role: 'user', content: 'hi' }], max_tokens: 77, temperature: 0.2 });
    expect(res.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer ' + TEST_KEY);
    let body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe('gpt-x');
    expect(body.input).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.max_output_tokens).toBe(77);
    expect(body.temperature).toBe(0.2);
    expect(body.messages).toBeUndefined();
    expect(res.request.protocol).toBe('responses');
    expect(res.response.content).toBe('responses ok');
    expect(res.identity.code).toBe('A');

    // Anthropic Messages：强制 x-api-key + anthropic-version，移除冲突 Authorization
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-x',
      content: [{ type: 'text', text: 'anthropic ok' }], stop_reason: 'end_turn',
      usage: { input_tokens: 2, output_tokens: 3 }
    }));
    globalThis.fetch = fetchMock;
    res = await llm.chatCompleteDetailed({
      provider: 'custom', base_url: 'https://api.anthropic.com', model: 'claude-x',
      api_protocol: 'anthropic-messages', auth_type: 'bearer'
    }, {
      messages: [{ role: 'system', content: 'sys prompt' }, { role: 'user', content: 'hi' }],
      max_tokens: 88, temperature: 0.3
    });
    expect(res.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/messages');
    let headers = fetchMock.mock.calls[0][1].headers;
    expect(headers['x-api-key']).toBe(TEST_KEY);
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect('Authorization' in headers).toBe(false);
    body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.system).toBe('sys prompt');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.max_tokens).toBe(88);
    expect(body.temperature).toBe(0.3);
    expect(res.response.content).toBe('anthropic ok');
    expect(res.identity.protocol).toBe('anthropic-messages');

    // Gemini 原生 generateContent：强制 x-goog-api-key，移除冲突 Authorization
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      responseId: 'gem_1', modelVersion: 'gemini-2.5-flash',
      candidates: [{ content: { parts: [{ text: 'gemini ok' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, totalTokenCount: 3 }
    }));
    globalThis.fetch = fetchMock;
    res = await llm.chatCompleteDetailed({
      provider: 'custom', base_url: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash',
      api_protocol: 'gemini-native', auth_type: 'bearer'
    }, {
      messages: [{ role: 'system', content: 'sys prompt' }, { role: 'user', content: 'hi' }],
      max_tokens: 99, temperature: 0.4
    });
    expect(res.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    headers = fetchMock.mock.calls[0][1].headers;
    expect(headers['x-goog-api-key']).toBe(TEST_KEY);
    expect('Authorization' in headers).toBe(false);
    body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'sys prompt' }] });
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'hi' }] }]);
    expect(body.generationConfig.maxOutputTokens).toBe(99);
    expect(body.generationConfig.temperature).toBe(0.4);
    expect(res.response.content).toBe('gemini ok');
    expect(res.identity.protocol).toBe('gemini-native');

    // 默认 Chat Completions 保持旧行为
    fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      model: 'deepseek-flash', choices: [{ message: { content: 'legacy ok' }, finish_reason: 'stop' }], usage: {}
    }));
    globalThis.fetch = fetchMock;
    res = await llm.chatCompleteDetailed({
      provider: 'deepseek', base_url: 'https://api.deepseek.com', model: 'deepseek-flash'
    }, { messages: [{ role: 'user', content: 'hi' }], max_tokens: 66, temperature: 0.1 });
    expect(res.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.deepseek.com/chat/completions');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer ' + TEST_KEY);
    body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.max_tokens).toBe(66);
    expect(res.response.content).toBe('legacy ok');
    expect(res.identity.protocol).toBe('chat-completions');
  });

  it('URL / payload / response 解析覆盖协议专属结构，异常响应明确失败', function () {
    expect(llm.buildProtocolUrl('responses', 'https://api.openai.com/v1', 'm', '')).toBe('https://api.openai.com/v1/responses');
    expect(llm.buildProtocolUrl('responses', 'https://proxy.example/v1', 'm', '/custom/responses')).toBe('https://proxy.example/v1/custom/responses');
    expect(llm.buildProtocolUrl('anthropic-messages', 'https://api.anthropic.com', 'm', '')).toBe('https://api.anthropic.com/v1/messages');
    expect(llm.buildProtocolUrl('anthropic-messages', 'https://proxy.example/v1', 'm', '')).toBe('https://proxy.example/v1/messages');
    expect(llm.buildProtocolUrl('gemini-native', 'https://generativelanguage.googleapis.com', 'gemini-2.5-flash', ''))
      .toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(llm.buildProtocolUrl('gemini-native', 'https://proxy.example/v1beta', 'gemini-2.5-flash', ''))
      .toBe('https://proxy.example/v1beta/models/gemini-2.5-flash:generateContent');
    expect(llm.buildProtocolUrl('gemini-native', '', 'm', 'https://full.example/v1/models/{model}:generateContent'))
      .toBe('https://full.example/v1/models/m:generateContent');

    const anthropicPayload = llm.buildProtocolPayload('anthropic-messages', 'claude-x', {
      messages: [{ role: 'system', content: 's1' }, { role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' }],
      max_tokens: 12
    });
    expect(anthropicPayload.system).toBe('s1');
    expect(anthropicPayload.messages).toEqual([
      { role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' }
    ]);

    const geminiPayload = llm.buildProtocolPayload('gemini-native', 'gemini-x', {
      messages: [{ role: 'system', content: 's1' }, { role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' }],
      max_tokens: 12
    });
    expect(geminiPayload.systemInstruction.parts[0].text).toBe('s1');
    expect(geminiPayload.contents).toEqual([
      { role: 'user', parts: [{ text: 'u1' }] },
      { role: 'model', parts: [{ text: 'a1' }] }
    ]);

    expect(llm.parseProtocolResponse('responses', {
      output_text: 'direct', model: 'm1'
    }).content).toBe('direct');
    expect(llm.parseProtocolResponse('anthropic-messages', {
      content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], model: 'm2'
    }).content).toBe('ab');
    expect(llm.parseProtocolResponse('gemini-native', {
      candidates: [{ content: { parts: [{ text: 'thought', thought: true }, { text: 'visible' }] }, finishReason: 'STOP' }],
      modelVersion: 'm3'
    }).content).toBe('visible');

    expect(function () { llm.parseProtocolResponse('responses', { model: 'm' }); }).toThrow(/Responses/);
    expect(function () { llm.parseProtocolResponse('responses', { output: [{ content: [{ type: 'output_text', text: '   ' }] }] }); }).toThrow(/未生成可用回复/);
    expect(function () { llm.parseProtocolResponse('anthropic-messages', { content: 'nope' }); }).toThrow(/Anthropic/);
    expect(function () { llm.parseProtocolResponse('gemini-native', { candidates: [] }); }).toThrow(/Gemini/);
  });

  it('System One 与未知协议在发送前明确拒绝，不静默回退、不发请求', async function () {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const r1 = await llm.chatCompleteDetailed({
      provider: 'custom', base_url: 'https://proxy.example/v1', model: 'm', api_protocol: 'system-one'
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(r1.ok).toBe(false);
    expect(r1.error.type).toBe('unsupported_protocol');
    expect(r1.reasonCode).toBe('unsupported_protocol');
    expect(r1.error.message).toMatch(/System One/);
    expect(r1.identity.protocol).toBe('system-one');

    const r2 = await llm.chatCompleteDetailed({
      provider: 'custom', base_url: 'https://proxy.example/v1', model: 'm', api_protocol: 'made-up'
    }, { messages: [{ role: 'user', content: 'hi' }] });
    expect(r2.ok).toBe(false);
    expect(r2.reasonCode).toBe('unsupported_protocol');
    expect(r2.error.message).toContain('made-up');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('模型身份 system 上下文按协议注入，区分配置模型与服务端返回模型，不编造缺失身份', async function () {
    const ctx = {
      provider: 'openai', protocol: 'responses', configuredModel: 'gpt-configured',
      baseUrlHost: 'proxy.example', lastServerModel: 'gpt-server-2026',
      lastIdentityCode: 'B', lastIdentityLabel: '服务端返回模型与配置不一致'
    };
    const cases = [
      { protocol: 'chat-completions', base: 'https://proxy.example/v1', response: { model: 'gpt-server-2026', choices: [{ message: { content: 'ok' } }] } },
      { protocol: 'responses', base: 'https://proxy.example/v1', response: { model: 'gpt-server-2026', output_text: 'ok' } },
      { protocol: 'anthropic-messages', base: 'https://api.anthropic.com', response: { model: 'gpt-server-2026', content: [{ type: 'text', text: 'ok' }] } },
      { protocol: 'gemini-native', base: 'https://generativelanguage.googleapis.com', response: { modelVersion: 'gpt-server-2026', candidates: [{ content: { parts: [{ text: 'ok' }] } }] } }
    ];
    for (const c of cases) {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(c.response));
      globalThis.fetch = fetchMock;
      const res = await llm.chatCompleteDetailed({
        provider: 'openai', base_url: c.base, model: 'gpt-configured', api_protocol: c.protocol
      }, {
        messages: [{ role: 'user', content: '你是什么模型？' }],
        modelContext: Object.assign({}, ctx, { protocol: c.protocol })
      });
      expect(res.ok, c.protocol).toBe(true);
      expect(res.identity.protocol, c.protocol).toBe(c.protocol);
      expect(res.response.model, c.protocol).toBe('gpt-server-2026');
      expect(res.identity.code, c.protocol).toBe('B');
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      let sysText = '';
      if (c.protocol === 'chat-completions') sysText = body.messages[0].content;
      else if (c.protocol === 'responses') sysText = body.input[0].content;
      else if (c.protocol === 'anthropic-messages') sysText = body.system;
      else if (c.protocol === 'gemini-native') sysText = body.systemInstruction.parts[0].text;
      expect(body.messages && body.messages[0].role === 'system' ? true : (c.protocol === 'chat-completions' ? false : true), c.protocol).toBe(true);
      expect(sysText, c.protocol).toContain('当前供应商 Provider：openai');
      expect(sysText, c.protocol).toContain('当前 API 协议：' + c.protocol);
      expect(sysText, c.protocol).toContain('客户端配置的模型：gpt-configured');
      expect(sysText, c.protocol).toContain('最近一次服务端响应返回的模型：gpt-server-2026');
      expect(sysText, c.protocol).toContain('最近一次身份核验结果：B');
      expect(sysText, c.protocol).toMatch(/不得猜测或编造/);
      expect(sysText, c.protocol).toContain('服务端点主机：proxy.example');
    }

    // 无服务端模型时必须明确标注未知，不得编造
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
    globalThis.fetch = fetchMock;
    const res = await llm.chatCompleteDetailed({
      provider: 'openai', base_url: 'https://proxy.example/v1', model: 'gpt-configured'
    }, {
      messages: [{ role: 'user', content: '你是什么模型？' }],
      modelContext: { provider: 'openai', protocol: 'chat-completions', configuredModel: 'gpt-configured', baseUrlHost: 'proxy.example' }
    });
    expect(res.ok).toBe(true);
    expect(res.response.model).toBe(null);
    expect(res.identity.code).toBe('C');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages[0].content).toContain('最近一次服务端响应返回的模型：未知');
    expect(body.messages[0].content).toContain('无法从服务端响应确认实际型号');

    // 未传 modelContext 保持旧请求结构（不注入 system）
    const fetchMock2 = vi.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
    globalThis.fetch = fetchMock2;
    await llm.chatCompleteDetailed({
      provider: 'openai', base_url: 'https://proxy.example/v1', model: 'gpt-configured'
    }, { messages: [{ role: 'user', content: 'hi' }] });
    const body2 = JSON.parse(fetchMock2.mock.calls[0][1].body);
    expect(body2.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('classifyModelIdentity 输出协议且保持 A/B/C/D/E 分类', function () {
    const base = { requestModel: 'm1', provider: 'openai', protocol: 'responses', endpoint: 'https://x/v1/responses', httpStatus: 200 };
    const a = llm.classifyModelIdentity(Object.assign({}, base, { responseModel: 'm1', responseStructureValid: true }));
    expect(a.code).toBe('A'); expect(a.protocol).toBe('responses'); expect(a.proof).toBe(false);
    const b = llm.classifyModelIdentity(Object.assign({}, base, { responseModel: 'm2', responseStructureValid: true }));
    expect(b.code).toBe('B'); expect(b.match).toBe(false);
    const c = llm.classifyModelIdentity(Object.assign({}, base, { responseModel: null, responseStructureValid: true }));
    expect(c.code).toBe('C');
    const d = llm.classifyModelIdentity(Object.assign({}, base, { requestFailed: true, responseStructureValid: false }));
    expect(d.code).toBe('D');
    const e = llm.classifyModelIdentity(Object.assign({}, base, { responseStructureValid: false }));
    expect(e.code).toBe('E');
  });

  it('设置存储持久化并归一化 api_protocol（旧值/非法值回落为空，等价默认协议）', function () {
    const env = createEnv();
    try {
      const store = env.store;
      const initial = store.getSettings();
      expect(initial.api_protocol).toBe('');
      store.saveSettings({ provider: 'custom', base_url: 'https://proxy.example/v1', model: 'm', api_protocol: 'Anthropic-Messages' });
      expect(store.getSettings().api_protocol).toBe('anthropic-messages');
      store.saveSettings({ provider: 'custom', base_url: 'https://proxy.example/v1', model: 'm', api_protocol: 'bogus' });
      expect(store.getSettings().api_protocol).toBe('');
      store.saveSettings({ provider: 'custom', base_url: 'https://proxy.example/v1', model: 'm', api_protocol: 'gemini-native' });
      expect(store.getSettings().api_protocol).toBe('gemini-native');
      // 未传该字段时回落默认空值，不残留上一次值
      store.saveSettings({ provider: 'deepseek', base_url: 'https://api.deepseek.com', model: 'deepseek-flash' });
      expect(store.getSettings().api_protocol).toBe('');
    } finally {
      env.cleanup();
    }
  });
});

describe('A/D · 前端协议与身份链路接线（静态断言）', function () {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  it('协议下拉包含保留协议并明确标注 System One 不可用', function () {
    expect(html).toContain('id="cfgApiProtocol"');
    for (const p of ['chat-completions', 'responses', 'anthropic-messages', 'gemini-native']) {
      expect(html).toContain('value="' + p + '"');
    }
    expect(html).toContain('<option value="system-one" disabled>System One（当前不可用）</option>');
    expect(html).toContain("else if(advProto==='system-one') throw new Error('System One 协议当前不可用");
    expect(html).toContain("else if(tProto==='system-one') throw new Error('System One 协议当前不可用");
  });

  it('保存/恢复/连接测试传递 api_protocol，且 loadStored 仅在已存储时写入以兼容旧形状', function () {
    expect(html).toContain("if(['chat-completions','responses','anthropic-messages','gemini-native'].indexOf(advProto)>=0) advPayload.api_protocol=advProto;");
    expect(html).toContain("if(['chat-completions','responses','anthropic-messages','gemini-native'].indexOf(tProto)>=0) tAdvPayload.api_protocol=tProto;");
    expect(html).not.toContain("api_protocol:s.api_protocol||'chat-completions'");
    expect(html).toContain("if(s.api_protocol) state._cfgAdvanced.api_protocol=s.api_protocol;");
    expect(html).toContain("var reqProto=(r.request&&r.request.protocol)||tAdvPayload.api_protocol||'chat-completions';");
    expect(html).toContain("协议 '+esc(reqProto)+' · 请求模型");
  });

  it('聊天请求传递真实模型上下文并启用详细元数据解析，不硬编码身份回答', function () {
    expect(html).toContain('var rawReply=await window.api.generate({messages:history,temperature:0.7,max_tokens:1200,withMetadata:true,modelContext:modelContext});');
    expect(html).toContain('configuredModel:(state.settings&&state.settings.model)||');
    expect(html).toContain('lastServerModel:lastId&&lastId.responseModel?lastId.responseModel:');
    expect(html).toContain('lastIdentityCode:lastId&&lastId.identityCode?lastId.identityCode:');
    expect(html).toContain('state._lastModelIdentity={');
    expect(html).not.toContain('我是DeepSeek');
  });
});
