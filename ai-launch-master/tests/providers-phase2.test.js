'use strict';

// ROKIT-AI-PROVIDER-REPAIR-PHASE2-001
// 预设静态核对：14 个 P0 + 3 个 P1 预设 ID 保留、Base URL / 模型 ID / 最终请求 URL 与官方核对结论一致。
// 全部离线：只读取 index.html 与本地 llm 纯函数，不访问网络、不读取真实凭据。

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

const providers = new Function('return ' + pickArrayVar('MODEL_PROVIDERS'))();
const llm = require('../electron/llm');

const EXPECTED = {
  deepseek: { base_url: 'https://api.deepseek.com', model: 'deepseek-flash' },
  volcengine: { base_url: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed-2-2-turbo-261215' },
  'minimax-cn': { base_url: 'https://api.minimax.cn/v1', model: 'MiniMax-M4' },
  minimax: { base_url: 'https://api.minimax.io/v1', model: 'MiniMax-M4' },
  zhipu: { base_url: 'https://api.z.ai/api/paas/v4', model: 'glm-5.4' },
  tencent: { base_url: 'https://tokenhub.tencentmaas.com/v1', model: 'hy4' },
  'kimi-cn': { base_url: 'https://api.moonshot.cn/v1', model: 'kimi-k3.1-pro' },
  kimi: { base_url: 'https://api.moonshot.ai/v1', model: 'kimi-k3.1-pro' },
  modalabs: { base_url: 'https://api.moark.com/v1', model: 'DeepSeek-R1' },
  ppio: { base_url: 'https://api.ppio.com/openai/v1', model: 'deepseek/deepseek-v4-pro' },
  openrouter: { base_url: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-5.6' },
  byteplus: { base_url: 'https://ark.ap-southeast.bytepluses.com/api/v3', model: 'dola-seed-2-1-turbo-260628' },
  aws: { base_url: 'https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1', model: 'openai.gpt-oss-120b-1:0' },
  mimo: { base_url: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.6-pro' },
  bigmodel: { base_url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.4' },
  aliyun: { base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus' },
  siliconflow: { base_url: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V4-Flash' }
};

const ORIGINAL_IDS = [
  'custom', 'deepseek', 'volcengine', 'minimax-cn', 'minimax', 'bigmodel', 'aliyun',
  'mimo', 'siliconflow', 'zhipu', 'openrouter', 'kimi-cn', 'kimi', 'byteplus',
  'aws', 'tencent', 'modalabs', 'ppio'
];

const P0 = ['deepseek', 'volcengine', 'minimax-cn', 'minimax', 'zhipu', 'tencent', 'kimi-cn', 'kimi',
  'modalabs', 'ppio', 'openrouter', 'byteplus', 'aws', 'mimo'];
const P1 = ['bigmodel', 'aliyun', 'siliconflow'];

describe('第二阶段 · 预设列表与 ID 兼容性', () => {
  it('原有 18 个预设的 ID 与顺序保持不变（第三阶段 A 仅在末尾追加新供应商）', () => {
    expect(providers.slice(0, 18).map(function (p) { return p.id; })).toEqual(ORIGINAL_IDS);
    expect(providers.length).toBeGreaterThanOrEqual(18);
  });

  it('自定义模型预设保持空 Base URL 与空模型名', () => {
    const custom = providers.find(function (p) { return p.id === 'custom'; });
    expect(custom.base_url).toBe('');
    expect(custom.model).toBe('');
  });

  it('P0 与 P1 预设均覆盖', () => {
    const ids = providers.map(function (p) { return p.id; });
    P0.forEach(function (id) { expect(ids).toContain(id); });
    P1.forEach(function (id) { expect(ids).toContain(id); });
    expect(P0).toHaveLength(14);
    expect(P1).toHaveLength(3);
  });
});

describe('第二阶段 · Base URL / 模型 ID / 最终请求 URL 逐项核对', () => {
  it.each(Object.keys(EXPECTED))('%s 的 Base URL 与模型 ID 符合官方核对结论', function (id) {
    const p = providers.find(function (x) { return x.id === id; });
    expect(p).toBeDefined();
    expect(p.base_url).toBe(EXPECTED[id].base_url);
    expect(p.model).toBe(EXPECTED[id].model);
  });

  it.each(Object.keys(EXPECTED))('%s 最终请求 URL 仅拼接一次 /chat/completions', function (id) {
    const p = providers.find(function (x) { return x.id === id; });
    const finalUrl = llm.buildChatCompletionsUrl(p.base_url);
    expect(finalUrl).toBe(EXPECTED[id].base_url.replace(/\/+$/, '') + '/chat/completions');
    expect(finalUrl).not.toMatch(/chat\/completions\/chat\/completions/);
  });

  it('腾讯预设提示 TokenHub 地域与旧接口迁移关系', () => {
    const p = providers.find(function (x) { return x.id === 'tencent'; });
    expect(p.hint).toContain('tokenhub-intl.tencentmaas.com');
    expect(p.hint).toContain('不互通');
    expect(p.hint).toContain('api.hunyuan.cloud.tencent.com');
    expect(p.hint).toContain('TokenHub');
  });

  it('AWS 预设提示仅 Bearer、不支持 SigV4 且区分模型 ID/推理配置文件/区域', () => {
    const p = providers.find(function (x) { return x.id === 'aws'; });
    expect(p.hint).toContain('Bearer');
    expect(p.hint).toContain('SigV4');
    expect(p.hint).toContain('推理配置文件');
    expect(p.hint).toContain('区域');
  });

  it('阿里云预设提示 API Key 需匹配地域与计费方案', () => {
    const p = providers.find(function (x) { return x.id === 'aliyun'; });
    expect(p.hint).toContain('地域');
    expect(p.hint).toContain('计费');
  });

  it('MiMo 预设提示官方支持 Bearer 与 api-key', () => {
    const p = providers.find(function (x) { return x.id === 'mimo'; });
    expect(p.hint).toContain('Bearer');
    expect(p.hint).toContain('api-key');
  });

  it('DeepSeek 与 PPIO 不再出现 /v1/v1 或重复路径', () => {
    const deepseek = providers.find(function (x) { return x.id === 'deepseek'; });
    const ppio = providers.find(function (x) { return x.id === 'ppio'; });
    expect(llm.buildChatCompletionsUrl(deepseek.base_url)).toBe('https://api.deepseek.com/chat/completions');
    expect(llm.buildChatCompletionsUrl(ppio.base_url)).toBe('https://api.ppio.com/openai/v1/chat/completions');
  });
});
