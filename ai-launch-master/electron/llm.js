// Rokit · BYOK LLM 接入层（OpenAI 兼容 Chat Completions）
// 支持 DeepSeek / OpenAI / 通义 / 本地 Ollama / LM Studio 等任意兼容端点
//
// v1.5 起：API Key 不再依赖 settings.api_key（明文），改为由 secrets.getApiKey()
// 从 OS 凭据管理器（Windows = DPAPI 加密）读取。settings 仅保留 base_url / model。
//
// 结构化调用：chatCompleteDetailed 返回请求参数、HTTP 状态、响应解析结果与模型身份核验；
// 旧 chatComplete 保持「成功返回字符串 / 失败抛错」的兼容行为。

const DEFAULT_TIMEOUT_MS = 30000;

let secretsModule = null;
try {
  secretsModule = require('./secrets');
} catch (_e) {
  // secrets 模块加载失败：仅作降级提示，chatComplete 仍按无 Key 处理
}
const { computeLeaseBoundedTimeoutMs } = require('./ai/lease-manager');
const catalog = require('./ai/capability-catalog');
const { applyAuth, getAuthHeaderName } = require('./ai/auth-adapter');

// Phase 1 AI Capability Registry pilot consumer integration (main process only).
// Only explicit credentialRefs use the resolver; all other providers keep the
// legacy secrets.getApiKey() behavior.
let aiCredentialService = null;
// Provider -> capability mapping for managed credential resolution. Includes
// the Phase 1 pilots and the additional LLM capabilities with a formal
// issuer/apiProduct/authAdapter scope definition. `custom` is intentionally
// absent (no Managed mapping; legacy path only).
const LLM_PILOT_CAPABILITY_BY_PROVIDER = Object.freeze({
  openai: 'llm:openai.chat',
  gemini: 'llm:gemini.chat',
  deepseek: 'llm:deepseek.chat',
  volcengine: 'llm:volcengine.chat',
  siliconflow: 'llm:siliconflow.chat',
  minimax: 'llm:minimax.chat',
  'minimax-cn': 'llm:minimax-cn.chat',
  aliyun: 'llm:aliyun.chat',
  bigmodel: 'llm:bigmodel.chat',
  zhipu: 'llm:zhipu.chat',
  'kimi-cn': 'llm:kimi-cn.chat',
  kimi: 'llm:kimi.chat',
  tencent: 'llm:tencent.chat',
  'tencent-sg': 'llm:tencent-sg.chat',
  byteplus: 'llm:byteplus.chat'
});
const LLM_RESOLVER_CAPABILITY_BY_PROVIDER = LLM_PILOT_CAPABILITY_BY_PROVIDER;

function setAiCredentialService(service) {
  aiCredentialService = service || null;
}

// Explicit credentialRef states:
//   none    -> no reference configured (legacy path stays available)
//   valid   -> resolver + lease required
//   invalid -> an explicit reference exists but is malformed/blank/unrecognized;
//              callers must fail closed and never fall back to legacy credentials.
function readPilotCredentialRef(settings, provider) {
  const p = String(provider || '').toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(LLM_PILOT_CAPABILITY_BY_PROVIDER, p)) return { state: 'none', ref: null };
  const s = settings || {};
  const refs = s.credentialRefs;
  let raw;
  let explicit = false;
  if (refs !== undefined && refs !== null) {
    if (refs && typeof refs === 'object' && !Array.isArray(refs)) {
      if (Object.prototype.hasOwnProperty.call(refs, '__invalidCredentialRefs')) return { state: 'invalid', ref: null };
      if (Object.prototype.hasOwnProperty.call(refs, p)) {
        raw = refs[p];
        explicit = true;
      }
    } else {
      return { state: 'invalid', ref: null };
    }
  }
  if (!explicit && s.credentialRef !== undefined && s.credentialRef !== null) {
    raw = s.credentialRef;
    explicit = true;
  }
  if (!explicit) return { state: 'none', ref: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { state: 'invalid', ref: null };
  const credentialId = typeof raw.credentialId === 'string' ? raw.credentialId.trim() : '';
  const issuer = typeof raw.issuer === 'string' ? raw.issuer.trim() : '';
  if (!credentialId || !issuer) return { state: 'invalid', ref: null };
  return { state: 'valid', ref: { credentialId: credentialId, issuer: issuer } };
}

// 带超时的 fetch 工具
async function fetchWithTimeout(url, opt, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(function () { ctrl.abort(); }, ms || DEFAULT_TIMEOUT_MS);
  try {
    return await fetch(url, Object.assign({ signal: ctrl.signal }, opt || {}));
  } finally {
    clearTimeout(t);
  }
}

function trimUrlTrailingSlash(url) {
  const s = String(url || '').trim();
  const q = s.indexOf('?');
  if (q >= 0) return s.slice(0, q).replace(/\/+$/, '') + s.slice(q);
  return s.replace(/\/+$/, '');
}

// 规范化 Chat Completions 端点：
//   - 去尾部斜杠
//   - 已配置 api_path 时：可为完整端点 URL（不再拼接 Base URL），也可为相对路径（Base + 路径）
//   - 未配置 api_path 时保持旧行为：/chat/completions，已含则不重复拼接
//   - api.minimax.cn / api.minimax.io / api.maximax 根地址补 /v1/chat/completions
//   - base 为空回退 DeepSeek 默认端点
function buildChatCompletionsUrl(baseUrl, options) {
  let opts = options;
  if (typeof opts === 'string') opts = { api_path: opts };
  opts = opts || {};
  const rawPath = opts.api_path !== undefined && opts.api_path !== null ? String(opts.api_path).trim() : '';
  if (/^https?:\/\//i.test(rawPath)) return trimUrlTrailingSlash(rawPath);
  let base = trimUrlTrailingSlash(baseUrl);
  if (!base) base = 'https://api.deepseek.com';
  if (rawPath) {
    let path = rawPath;
    if (!/^\//.test(path)) path = '/' + path;
    path = path.replace(/\/+$/, '');
    if (!path) return base;
    // Base 已经是完整端点或已含同一路径 → 不重复拼接
    if (base.toLowerCase().endsWith(path.toLowerCase())) return base;
    if (/\/chat\/completions$/i.test(base) && /\/chat\/completions$/i.test(path)) return base;
    return base + path;
  }
  if (/\/chat\/completions$/i.test(base)) return base;
  let parsed = null;
  try { parsed = new URL(base); } catch (_e) { parsed = null; }
  if (parsed) {
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.replace(/\/+$/, '');
    if ((!path || path === '/') && (/^api\.minimax\.(cn|io)$/.test(host) || /^api\.maximax\./i.test(host))) {
      return parsed.origin + '/v1/chat/completions';
    }
  }
  return base + '/chat/completions';
}

// ===== API 兼容协议选择（增量、可逆；默认 chat-completions 保持旧行为） =====
// 说明：协议决定请求 URL / 认证 Header / 请求体与响应解析。不得只换 URL 或模型 ID。
const API_PROTOCOL_DEFAULT = 'chat-completions';
const API_PROTOCOLS = Object.freeze({
  'chat-completions': Object.freeze({ id: 'chat-completions', label: 'OpenAI 兼容 Chat Completions', available: true }),
  'responses': Object.freeze({ id: 'responses', label: 'OpenAI Responses', available: true }),
  'anthropic-messages': Object.freeze({ id: 'anthropic-messages', label: 'Anthropic Messages 兼容', available: true }),
  'gemini-native': Object.freeze({ id: 'gemini-native', label: 'Google Gemini 原生 generateContent', available: true }),
  'system-one': Object.freeze({ id: 'system-one', label: 'System One', available: false, unavailableReason: 'System One 协议在当前版本不可用（项目内无该协议实现定义）' })
});

function normalizeApiProtocol(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (!raw) return API_PROTOCOL_DEFAULT;
  if (Object.prototype.hasOwnProperty.call(API_PROTOCOLS, raw)) return raw;
  return 'unsupported:' + raw;
}
function isSupportedApiProtocol(protocol) {
  return Object.prototype.hasOwnProperty.call(API_PROTOCOLS, protocol) && API_PROTOCOLS[protocol].available === true;
}
function protocolUnavailableMessage(protocol) {
  if (Object.prototype.hasOwnProperty.call(API_PROTOCOLS, protocol)) {
    return API_PROTOCOLS[protocol].unavailableReason || ('协议 ' + protocol + ' 当前不可用');
  }
  const raw = String(protocol || '').replace(/^unsupported:/, '');
  return '不支持的 API 协议：' + (raw || 'unknown');
}

function joinProtocolUrl(baseUrl, defaultPath, rawPath) {
  const raw = String(rawPath || '').trim();
  if (/^https?:\/\//i.test(raw)) return trimUrlTrailingSlash(raw);
  let base = trimUrlTrailingSlash(baseUrl);
  let p = raw || defaultPath || '';
  if (!p) return base;
  if (!/^\//.test(p)) p = '/' + p;
  p = p.replace(/\/+$/, '');
  if (!base) return p;
  if (base.toLowerCase().endsWith(p.toLowerCase())) return base;
  return base + p;
}

function buildResponsesUrl(baseUrl, apiPath) {
  const raw = String(apiPath || '').trim();
  if (/^https?:\/\//i.test(raw)) return trimUrlTrailingSlash(raw);
  let base = trimUrlTrailingSlash(baseUrl || 'https://api.openai.com/v1');
  if (raw) return joinProtocolUrl(base, '', raw);
  if (/\/responses$/i.test(base)) return base;
  let parsed = null;
  try { parsed = new URL(base); } catch (_e) { parsed = null; }
  if (parsed && (!parsed.pathname || parsed.pathname === '/')) return parsed.origin + '/v1/responses';
  return base + '/responses';
}

function buildAnthropicUrl(baseUrl, apiPath) {
  const raw = String(apiPath || '').trim();
  if (/^https?:\/\//i.test(raw)) return trimUrlTrailingSlash(raw);
  let base = trimUrlTrailingSlash(baseUrl || 'https://api.anthropic.com');
  if (raw) return joinProtocolUrl(base, '', raw);
  if (/\/messages$/i.test(base)) return base;
  let parsed = null;
  try { parsed = new URL(base); } catch (_e) { parsed = null; }
  if (parsed && (!parsed.pathname || parsed.pathname === '/')) return parsed.origin + '/v1/messages';
  if (/\/v1$/i.test(base)) return base + '/messages';
  return base + '/v1/messages';
}

function buildGeminiNativeUrl(baseUrl, model, apiPath) {
  const modelSeg = encodeURIComponent(String(model || ''));
  const raw = String(apiPath || '').trim();
  if (/^https?:\/\//i.test(raw)) {
    return trimUrlTrailingSlash(raw.replace(/\{model\}/g, modelSeg));
  }
  let base = trimUrlTrailingSlash(baseUrl || 'https://generativelanguage.googleapis.com');
  if (raw) {
    const p = raw.replace(/\{model\}/g, modelSeg);
    return joinProtocolUrl(base, '', p);
  }
  if (/:generateContent$/i.test(base)) return base;
  if (/\/models\/[^/]+$/i.test(base)) return base + ':generateContent';
  let parsed = null;
  try { parsed = new URL(base); } catch (_e) { parsed = null; }
  if (parsed && (!parsed.pathname || parsed.pathname === '/')) {
    return parsed.origin + '/v1beta/models/' + modelSeg + ':generateContent';
  }
  return base + '/models/' + modelSeg + ':generateContent';
}

function buildProtocolUrl(protocol, baseUrl, model, apiPath) {
  if (protocol === 'responses') return buildResponsesUrl(baseUrl, apiPath);
  if (protocol === 'anthropic-messages') return buildAnthropicUrl(baseUrl, apiPath);
  if (protocol === 'gemini-native') return buildGeminiNativeUrl(baseUrl, model, apiPath);
  return buildChatCompletionsUrl(baseUrl, { api_path: apiPath || '' });
}

function buildResponsesPayload(model, req, options) {
  req = req || {};
  const adapter = resolveParameterPolicy(model, options);
  const messages = Array.isArray(req.messages) ? req.messages : [];
  const input = messages.map(function (m) {
    const role = (m && (m.role === 'system' || m.role === 'developer')) ? 'system' : ((m && m.role === 'assistant') ? 'assistant' : 'user');
    const content = typeof (m && m.content) === 'string' ? m.content : JSON.stringify(m && m.content != null ? m.content : '');
    return { role: role, content: content };
  });
  const maxOut = req.max_output_tokens != null
    ? req.max_output_tokens
    : (req.max_tokens != null ? req.max_tokens : (req.max_completion_tokens != null ? req.max_completion_tokens : 1200));
  const payload = { model: model, input: input, max_output_tokens: maxOut, stream: false };
  if (!adapter.omitTemperature) payload.temperature = req.temperature != null ? req.temperature : 0.8;
  return payload;
}

function buildAnthropicPayload(model, req, options) {
  req = req || {};
  const adapter = resolveParameterPolicy(model, options);
  const messages = Array.isArray(req.messages) ? req.messages : [];
  const systemParts = [];
  const outMessages = [];
  messages.forEach(function (m) {
    const role = m && m.role;
    const content = typeof (m && m.content) === 'string' ? m.content : JSON.stringify(m && m.content != null ? m.content : '');
    if (role === 'system' || role === 'developer') {
      if (content) systemParts.push(content);
      return;
    }
    outMessages.push({ role: role === 'assistant' ? 'assistant' : 'user', content: content });
  });
  if (!outMessages.length) outMessages.push({ role: 'user', content: '' });
  const maxTokens = req.max_tokens != null
    ? req.max_tokens
    : (req.max_completion_tokens != null ? req.max_completion_tokens : 1200);
  const payload = { model: model, max_tokens: maxTokens, messages: outMessages };
  if (systemParts.length) payload.system = systemParts.join('\n\n');
  if (!adapter.omitTemperature) payload.temperature = req.temperature != null ? req.temperature : 0.8;
  return payload;
}

function buildGeminiPayload(model, req, options) {
  req = req || {};
  const adapter = resolveParameterPolicy(model, options);
  const messages = Array.isArray(req.messages) ? req.messages : [];
  const contents = [];
  const systemParts = [];
  messages.forEach(function (m) {
    const role = m && m.role;
    const text = typeof (m && m.content) === 'string' ? m.content : JSON.stringify(m && m.content != null ? m.content : '');
    if (role === 'system' || role === 'developer') {
      if (text) systemParts.push(text);
      return;
    }
    contents.push({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: text }] });
  });
  if (!contents.length) contents.push({ role: 'user', parts: [{ text: '' }] });
  const payload = { contents: contents };
  if (systemParts.length) payload.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
  const maxTokens = req.max_tokens != null
    ? req.max_tokens
    : (req.max_completion_tokens != null ? req.max_completion_tokens : 1200);
  const generationConfig = { maxOutputTokens: maxTokens };
  if (!adapter.omitTemperature) generationConfig.temperature = req.temperature != null ? req.temperature : 0.8;
  payload.generationConfig = generationConfig;
  return payload;
}

function buildProtocolPayload(protocol, model, req, options) {
  if (protocol === 'responses') return buildResponsesPayload(model, req, options);
  if (protocol === 'anthropic-messages') return buildAnthropicPayload(model, req, options);
  if (protocol === 'gemini-native') return buildGeminiPayload(model, req, options);
  return buildRequestPayload(model, req, options);
}

function parseResponsesResponse(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const err = new Error('缺少响应对象'); err.code = 'invalid_response'; throw err;
  }
  let content = '';
  let foundStructure = false;
  if (typeof data.output_text === 'string') { foundStructure = true; content = data.output_text; }
  if (!content && Array.isArray(data.output)) {
    foundStructure = true;
    const texts = [];
    data.output.forEach(function (item) {
      if (!item || typeof item !== 'object' || !Array.isArray(item.content)) return;
      item.content.forEach(function (c) {
        if (c && typeof c === 'object' && typeof c.text === 'string' && (c.type === 'output_text' || c.type === 'text' || !c.type)) {
          texts.push(c.text);
        }
      });
    });
    content = texts.join('');
  }
  if (!foundStructure) {
    const err = new Error('缺少 Responses 输出结构（output / output_text）'); err.code = 'invalid_response'; throw err;
  }
  if (!content.trim()) {
    const err = new Error('未生成可用回复'); err.code = 'empty_response'; throw err;
  }
  const responseModel = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : null;
  let finishReason = null;
  if (Array.isArray(data.output)) {
    for (let i = 0; i < data.output.length; i++) {
      const it = data.output[i];
      if (it && typeof it.finish_reason === 'string' && it.finish_reason) { finishReason = it.finish_reason; break; }
    }
  }
  if (!finishReason && typeof data.status === 'string') finishReason = data.status;
  const usage = data.usage && typeof data.usage === 'object' && !Array.isArray(data.usage) ? Object.assign({}, data.usage) : null;
  return {
    model: responseModel, content: content, reasoningContent: null, finishReason: finishReason,
    usage: usage, id: typeof data.id === 'string' ? data.id : null,
    object: typeof data.object === 'string' ? data.object : null,
    created: typeof data.created_at === 'number' ? data.created_at : null
  };
}

function parseAnthropicResponse(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const err = new Error('缺少响应对象'); err.code = 'invalid_response'; throw err;
  }
  if (!Array.isArray(data.content)) {
    const err = new Error('缺少 Anthropic content 数组'); err.code = 'invalid_response'; throw err;
  }
  const texts = [];
  data.content.forEach(function (b) {
    if (b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
  });
  const content = texts.join('');
  if (!content.trim()) {
    const err = new Error('未生成可用回复'); err.code = 'empty_response'; throw err;
  }
  const responseModel = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : null;
  const usage = data.usage && typeof data.usage === 'object' && !Array.isArray(data.usage) ? Object.assign({}, data.usage) : null;
  return {
    model: responseModel, content: content, reasoningContent: null,
    finishReason: typeof data.stop_reason === 'string' ? data.stop_reason : null,
    usage: usage, id: typeof data.id === 'string' ? data.id : null,
    object: typeof data.type === 'string' ? data.type : null, created: null
  };
}

function parseGeminiResponse(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const err = new Error('缺少响应对象'); err.code = 'invalid_response'; throw err;
  }
  const candidates = Array.isArray(data.candidates) ? data.candidates : null;
  if (!candidates || !candidates.length || !candidates[0] || typeof candidates[0] !== 'object') {
    const err = new Error('缺少 Gemini candidates 结构'); err.code = 'invalid_response'; throw err;
  }
  const cand = candidates[0];
  const parts = cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : null;
  if (!parts) {
    const err = new Error('缺少 Gemini candidates[0].content.parts'); err.code = 'invalid_response'; throw err;
  }
  const texts = [];
  parts.forEach(function (p) {
    if (p && typeof p === 'object' && p.thought !== true && typeof p.text === 'string') texts.push(p.text);
  });
  const content = texts.join('');
  if (!content.trim()) {
    const err = new Error('未生成可用回复'); err.code = 'empty_response'; throw err;
  }
  let responseModel = null;
  if (typeof data.modelVersion === 'string' && data.modelVersion.trim()) responseModel = data.modelVersion.trim();
  else if (typeof data.model === 'string' && data.model.trim()) responseModel = data.model.trim();
  const um = data.usageMetadata && typeof data.usageMetadata === 'object' ? data.usageMetadata : null;
  const usage = um ? {
    prompt_tokens: typeof um.promptTokenCount === 'number' ? um.promptTokenCount : null,
    completion_tokens: typeof um.candidatesTokenCount === 'number' ? um.candidatesTokenCount : null,
    total_tokens: typeof um.totalTokenCount === 'number' ? um.totalTokenCount : null
  } : null;
  return {
    model: responseModel, content: content, reasoningContent: null,
    finishReason: typeof cand.finishReason === 'string' ? cand.finishReason : null,
    usage: usage, id: typeof data.responseId === 'string' ? data.responseId : null,
    object: 'generateContent', created: null
  };
}

function parseProtocolResponse(protocol, data) {
  if (protocol === 'responses') return parseResponsesResponse(data);
  if (protocol === 'anthropic-messages') return parseAnthropicResponse(data);
  if (protocol === 'gemini-native') return parseGeminiResponse(data);
  return parseChatCompletionResponse(data);
}

// 第二阶段：认证 / 额外 Header 校验与脱敏工具
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+\-.^_|~]+$/;
const FORBIDDEN_AUTH_HEADERS = new Set([
  'host', 'content-length', 'content-type', 'connection', 'cookie', 'set-cookie',
  'transfer-encoding', 'upgrade', 'proxy-authorization'
]);
const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'host', 'content-length', 'content-type',
  'connection', 'cookie', 'set-cookie', 'transfer-encoding', 'upgrade'
]);

function isValidHeaderName(name) {
  const s = String(name || '').trim();
  return !!s && s.length <= 128 && HEADER_NAME_RE.test(s);
}

function normalizeAuthType(value) {
  const v = String(value || '').trim().toLowerCase();
  return ['bearer', 'api-key', 'header', 'query'].indexOf(v) >= 0 ? v : 'bearer';
}

// Explicit credentialRef path: settings.auth_type may only be empty or match
// the capability-declared adapter. query/header and any mismatch are rejected
// before acquiring a lease or reading a secret.
function explicitAuthCompatible(settingsAuthType, declaredAdapter) {
  const raw = typeof settingsAuthType === 'string' ? settingsAuthType.trim().toLowerCase() : '';
  if (!raw) return true;
  if (raw === 'query' || raw === 'header') return false;
  if (raw === 'bearer') return declaredAdapter === 'bearer';
  if (raw === 'api-key' || raw === 'x-api-key') return declaredAdapter === 'x-api-key';
  if (raw === 'x-goog-api-key') return declaredAdapter === 'x-goog-api-key';
  return false;
}

function parseConfiguredHeaderNames(raw) {
  if (Array.isArray(raw)) {
    return raw.map(function (x) { return String(x || '').trim(); }).filter(Boolean);
  }
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) {
      return arr.map(function (x) { return String(x || '').trim(); }).filter(Boolean);
    }
  } catch (_e) {}
  return raw.split(',').map(function (x) { return String(x || '').trim(); }).filter(Boolean);
}

function appendQueryParam(url, name, value) {
  try {
    const u = new URL(url);
    u.searchParams.set(name, value);
    return u.toString();
  } catch (_e) {
    const sep = url.indexOf('?') >= 0 ? '&' : '?';
    return url + sep + encodeURIComponent(name) + '=' + encodeURIComponent(value);
  }
}

function redactQueryParam(url, name) {
  if (!name) return url;
  const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(url || '').replace(new RegExp('([?&]' + escaped + '=)[^&#\\s"\']*', 'gi'), '$1[REDACTED]');
}

function redactSensitiveText(text, sensitiveValues, queryParamName) {
  let out = String(text == null ? '' : text);
  const vals = Array.isArray(sensitiveValues) ? sensitiveValues : [];
  vals.forEach(function (v) {
    if (typeof v === 'string' && v.length >= 3) out = out.split(v).join('[REDACTED]');
  });
  out = out.replace(/Bearer\s+[^\s"',;]+/gi, 'Bearer [REDACTED]');
  if (queryParamName) {
    const escaped = String(queryParamName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp('([?&]' + escaped + '=)[^&#\\s"\']*', 'gi'), '$1[REDACTED]');
  }
  return out;
}

// 模型能力适配：
// - 官方 MiniMax-M 系列思考模型不支持自定义 temperature（固定为 1），
//   且 max_tokens 已弃用，需改用 max_completion_tokens；
// - Meta Muse（muse-spark / muse-wonder / muse-ember）：Chat Completions 主字段为
//   max_completion_tokens（max_tokens 仅为弃用别名），温度默认 1.0 建议留空，支持 reasoning_effort；
// - OpenAI GPT-6 / GPT-5.6 系列推理模型：max_tokens 已弃用，须用 max_completion_tokens，
//   并省略 temperature 使用模型默认值（官方说明 reasoning 模型自定义 temperature 可能被拒绝）；
// - Gemini 4 / Gemini Helium / 3.6 Flash 及之后 / 3.5 Flash-Lite：官方文档说明会忽略自定义
//   temperature，因此不发送该参数（不按模型名称臆测，仅覆盖官方明确说明的型号）；
// - 其他 OpenAI 兼容模型保持原参数（temperature + max_tokens）。
// 第二阶段允许用户通过可选字段 max_tokens_field / omit_temperature 显式覆盖自动策略。
function getModelAdapter(model) {
  const id = String(model || '');
  const isMiniMaxReasoning = /^MiniMax-M\d/i.test(id);
  const isMetaMuse = /^muse-(?:spark|wonder|ember)-/i.test(id);
  const isOpenAIReasoning = /^gpt-(?:6(?:[.-]|$)|5\.6(?:[.-]|$))/i.test(id);
  const isGeminiIgnoresTemperature = /^gemini-(?:4-|helium|3\.5-flash-lite|3\.[678]-flash)/i.test(id);
  if (isMiniMaxReasoning) {
    return {
      id: 'minimax-reasoning',
      omitTemperature: true,
      maxTokensField: 'max_completion_tokens',
      supportsReasoningEffort: true
    };
  }
  if (isMetaMuse) {
    return {
      id: 'meta-muse',
      omitTemperature: true,
      maxTokensField: 'max_completion_tokens',
      supportsReasoningEffort: true
    };
  }
  if (isOpenAIReasoning) {
    return {
      id: 'openai-reasoning',
      omitTemperature: true,
      maxTokensField: 'max_completion_tokens',
      supportsReasoningEffort: true
    };
  }
  if (isGeminiIgnoresTemperature) {
    return {
      id: 'gemini-reasoning',
      omitTemperature: true,
      maxTokensField: 'max_tokens',
      supportsReasoningEffort: false
    };
  }
  return {
    id: 'openai-compatible',
    omitTemperature: false,
    maxTokensField: 'max_tokens',
    supportsReasoningEffort: false
  };
}

function resolveParameterPolicy(model, options) {
  options = options || {};
  const adapter = getModelAdapter(model);
  let maxTokensField = adapter.maxTokensField;
  if (options.max_tokens_field === 'max_tokens' || options.max_tokens_field === 'max_completion_tokens') {
    maxTokensField = options.max_tokens_field;
  }
  let omitTemperature = adapter.omitTemperature;
  if (options.omit_temperature === '1' || options.omit_temperature === true) omitTemperature = true;
  else if (options.omit_temperature === '0' || options.omit_temperature === false) omitTemperature = false;
  return Object.assign({}, adapter, { maxTokensField: maxTokensField, omitTemperature: omitTemperature });
}

function buildRequestPayload(model, req, options) {
  req = req || {};
  const adapter = resolveParameterPolicy(model, options);
  const messages = Array.isArray(req.messages) ? req.messages : [];
  const payload = { model: model, messages: messages };
  if (adapter.maxTokensField === 'max_completion_tokens') {
    const maxCompletion = req.max_completion_tokens != null
      ? req.max_completion_tokens
      : (req.max_tokens != null ? req.max_tokens : 1200);
    payload.max_completion_tokens = maxCompletion;
  } else {
    const maxTokens = req.max_tokens != null
      ? req.max_tokens
      : (req.max_completion_tokens != null ? req.max_completion_tokens : 1200);
    payload.max_tokens = maxTokens;
  }
  if (adapter.supportsReasoningEffort) {
    if (typeof req.reasoning_effort === 'string' && /^(low|medium|high|xhigh|max)$/i.test(req.reasoning_effort)) {
      payload.reasoning_effort = req.reasoning_effort.toLowerCase();
    }
  }
  if (!adapter.omitTemperature) {
    payload.temperature = req.temperature != null ? req.temperature : 0.8;
  }
  payload.stream = false;
  return payload;
}

// 解析 Chat Completions 响应。只从响应字段读取，不用请求模型补齐响应 model，
// 也不用 reasoning_content 冒充最终回答。
function parseChatCompletionResponse(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const err = new Error('缺少响应对象');
    err.code = 'invalid_response';
    throw err;
  }
  const choices = Array.isArray(data.choices) ? data.choices : null;
  const choice = choices && choices.length > 0 && choices[0] && typeof choices[0] === 'object' ? choices[0] : null;
  const message = choice && choice.message && typeof choice.message === 'object' ? choice.message : null;
  if (!message || typeof message.content !== 'string') {
    const err = new Error('缺少 choices[0].message.content');
    err.code = 'invalid_response';
    throw err;
  }
  if (!message.content.trim()) {
    const err = new Error('未生成可用回复');
    err.code = 'empty_response';
    throw err;
  }
  const responseModel = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : null;
  const reasoningContent = typeof message.reasoning_content === 'string' ? message.reasoning_content : null;
  const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : null;
  const usage = data.usage && typeof data.usage === 'object' && !Array.isArray(data.usage)
    ? Object.assign({}, data.usage)
    : null;
  return {
    model: responseModel,
    content: message.content,
    reasoningContent: reasoningContent,
    finishReason: finishReason,
    usage: usage,
    id: typeof data.id === 'string' ? data.id : null,
    object: typeof data.object === 'string' ? data.object : null,
    created: typeof data.created === 'number' ? data.created : null
  };
}

const IDENTITY_LABELS = {
  A: '一致',
  B: '不一致',
  C: '服务端响应缺少 model 字段',
  D: '请求失败',
  E: '响应结构无法解析'
};

// 模型身份分类：
//   A 请求 model 与响应 model 一致（模型标识大小写不敏感，仅大小写差异视为一致；
//     保留用户配置与服务端返回的原始模型 ID，不自动改写）
//   B 不一致
//   C 响应结构有效但缺少 model
//   D 请求失败（HTTP 错误 / 网络 / 超时 / 缺 Key 等）
//   E 响应结构无法解析或无有效回答
// 仅基于请求服务商 / Base URL、请求 model、响应 model、HTTP 状态与响应结构判断，
// 不采信模型自称身份；结果不构成密码学证明。
function classifyModelIdentity(input) {
  input = input || {};
  const requestModel = typeof input.requestModel === 'string' && input.requestModel.trim() ? input.requestModel.trim() : null;
  const responseModel = typeof input.responseModel === 'string' && input.responseModel.trim() ? input.responseModel.trim() : null;
  const httpStatus = (input.httpStatus !== null && input.httpStatus !== undefined && input.httpStatus !== '' && Number.isFinite(Number(input.httpStatus)))
    ? Number(input.httpStatus)
    : null;
  const base = {
    provider: input.provider || null,
    protocol: input.protocol || null,
    endpoint: input.endpoint || input.url || null,
    requestModel: requestModel,
    responseModel: responseModel,
    httpStatus: httpStatus,
    responseStructureValid: input.responseStructureValid === true,
    proof: false,
    note: '客户端基于请求参数与响应字段的核验，不构成密码学证明'
  };
  if (input.requestFailed === true) {
    return Object.assign({ code: 'D', label: IDENTITY_LABELS.D, match: null }, base);
  }
  if (input.responseStructureValid === false) {
    return Object.assign({ code: 'E', label: IDENTITY_LABELS.E, match: null }, base);
  }
  if (input.error) {
    return Object.assign({ code: 'D', label: IDENTITY_LABELS.D, match: null }, base);
  }
  if (input.responseStructureValid !== true) {
    return Object.assign({ code: 'E', label: IDENTITY_LABELS.E, match: null }, base);
  }
  if (!responseModel) {
    return Object.assign({ code: 'C', label: IDENTITY_LABELS.C, match: null }, base);
  }
  // 模型标识比较不区分大小写（例如 MiniMax-M3.1-flash 与 MiniMax-M3.1-Flash），
  // 但 base 中仍保留请求与响应的原始模型 ID，不自动改写用户配置。
  const requestModelKey = requestModel ? requestModel.toLowerCase() : null;
  const responseModelKey = responseModel.toLowerCase();
  if (requestModelKey && responseModelKey === requestModelKey) {
    return Object.assign({ code: 'A', label: IDENTITY_LABELS.A, match: true }, base);
  }
  return Object.assign({ code: 'B', label: IDENTITY_LABELS.B, match: false }, base);
}

function summarizePayload(payload) {
  const out = {};
  Object.keys(payload || {}).forEach(function (k) {
    if (k === 'messages' || k === 'input' || k === 'contents' || k === 'system' || k === 'systemInstruction') return;
    out[k] = payload[k];
  });
  out.messageCount = Array.isArray(payload && payload.messages)
    ? payload.messages.length
    : (Array.isArray(payload && payload.contents) ? payload.contents.length : (Array.isArray(payload && payload.input) ? payload.input.length : 0));
  return out;
}

// 模型身份上下文：由前端传入真实配置与最近一次服务端响应字段，注入为 system 消息。
// 不硬编码统一回复；无法确认时要求模型明确说明，不得编造。
function buildModelIdentitySystemMessage(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  const parts = [];
  parts.push('你是 Rokit 的 AI 助手。关于“你是什么模型/型号”的身份问题，只能依据以下客户端配置与最近一次服务端响应字段回答，不得猜测或编造：');
  parts.push('- 当前供应商 Provider：' + (ctx.provider || '未配置'));
  parts.push('- 当前 API 协议：' + (ctx.protocol || 'chat-completions'));
  parts.push('- 客户端配置的模型：' + (ctx.configuredModel || '未配置'));
  if (ctx.baseUrlHost) parts.push('- 服务端点主机：' + ctx.baseUrlHost);
  if (ctx.lastServerModel) parts.push('- 最近一次服务端响应返回的模型：' + ctx.lastServerModel);
  else parts.push('- 最近一次服务端响应返回的模型：未知（服务端未返回或尚未建立响应记录）');
  if (ctx.lastIdentityCode) {
    parts.push('- 最近一次身份核验结果：' + ctx.lastIdentityCode + (ctx.lastIdentityLabel ? '（' + ctx.lastIdentityLabel + '）' : ''));
  }
  parts.push('若服务端未返回模型信息，不得编造具体型号；只能说明客户端配置的模型，并明确说明无法从服务端响应确认实际型号。');
  return { role: 'system', content: parts.join('\n') };
}

async function chatCompleteDetailed(settings, req) {
  const startedAt = Date.now();
  settings = settings || {};
  req = req || {};
  const provider = settings.provider || null;
  const baseUrl = settings.base_url || '';
  const model = settings.model || 'deepseek-flash';
  const authType = normalizeAuthType(settings.auth_type);
  const protocol = normalizeApiProtocol(settings.api_protocol);
  const protocolSupported = isSupportedApiProtocol(protocol);
  const policy = resolveParameterPolicy(model, {
    max_tokens_field: settings.max_tokens_field,
    omit_temperature: settings.omit_temperature
  });
  let url;
  try {
    url = protocolSupported
      ? buildProtocolUrl(protocol, baseUrl, model, settings.api_path || '')
      : buildChatCompletionsUrl(baseUrl, { api_path: settings.api_path || '' });
  } catch (e) {
    url = buildChatCompletionsUrl(baseUrl);
  }
  let safeUrl = url;
  let requestUrl = url;
  let queryParamName = null;
  let persistentSensitive = [];
  let timeout = typeof settings.timeout === 'number' && settings.timeout > 0
    ? settings.timeout
    : DEFAULT_TIMEOUT_MS;
  const identitySystemMessage = buildModelIdentitySystemMessage(req.modelContext);
  const payloadReq = identitySystemMessage
    ? Object.assign({}, req, { messages: [identitySystemMessage].concat(Array.isArray(req.messages) ? req.messages : []) })
    : req;
  const payload = buildProtocolPayload(protocol, model, payloadReq, {
    max_tokens_field: settings.max_tokens_field,
    omit_temperature: settings.omit_temperature
  });
  const ignoredParams = [];
  if (req.temperature != null && !Object.prototype.hasOwnProperty.call(payload, 'temperature')) {
    ignoredParams.push('temperature');
  }
  if (protocol === 'chat-completions' && req.reasoning_effort != null && !Object.prototype.hasOwnProperty.call(payload, 'reasoning_effort')) {
    ignoredParams.push('reasoning_effort');
  }
  const requestInfo = {
    url: safeUrl,
    model: model,
    provider: provider,
    protocol: protocolSupported ? protocol : protocol,
    baseUrl: baseUrl || null,
    adapter: getModelAdapter(model).id,
    authType: authType,
    parameterPolicy: {
      maxTokensField: policy.maxTokensField,
      omitTemperature: policy.omitTemperature
    },
    params: summarizePayload(payload)
  };
  if (ignoredParams.length) requestInfo.ignoredParams = ignoredParams.slice();
  const elapsed = function () { return Date.now() - startedAt; };
  const failure = function (code, type, message, httpStatus, extra) {
    const safeMessage = redactSensitiveText(message, persistentSensitive, queryParamName);
    const identity = classifyModelIdentity({
      requestModel: model,
      responseModel: null,
      provider: provider,
      protocol: protocolSupported ? protocol : protocol,
      endpoint: safeUrl,
      httpStatus: httpStatus,
      responseStructureValid: false,
      requestFailed: code === 'D',
      error: { type: type, message: safeMessage }
    });
    return Object.assign({
      ok: false,
      provider: provider,
      request: requestInfo,
      http: { status: httpStatus, ok: httpStatus != null ? (httpStatus >= 200 && httpStatus < 300) : null },
      response: null,
      identity: identity,
      error: { type: type, message: safeMessage, httpStatus: httpStatus },
      durationMs: elapsed()
    }, extra || {});
  };

  if (!protocolSupported) {
    return failure('D', 'unsupported_protocol', protocolUnavailableMessage(protocol), null, { reasonCode: 'unsupported_protocol' });
  }

  const pilotProviderKey = String(provider || '').toLowerCase();
  const pilotCapabilityId = Object.prototype.hasOwnProperty.call(LLM_PILOT_CAPABILITY_BY_PROVIDER, pilotProviderKey)
    ? LLM_PILOT_CAPABILITY_BY_PROVIDER[pilotProviderKey]
    : null;
  const pilotRefInfo = pilotCapabilityId ? readPilotCredentialRef(settings, provider) : { state: 'none', ref: null };
  if (pilotCapabilityId && pilotRefInfo.state === 'invalid') {
    return failure('D', 'credential_unavailable', '显式凭据引用格式无效，拒绝回退旧凭据', null, { reasonCode: 'invalid_credential_ref' });
  }
  const pilotCredentialRef = pilotRefInfo.state === 'valid' ? pilotRefInfo.ref : null;
  let aiLease = null;
  let explicitAdapterType = null;

  // v1.5：API Key 从 secrets（OS 凭据管理器）读取；settings.api_key 已废弃但保留兼容。
  let apiKey = '';
  if (pilotCapabilityId && pilotCredentialRef) {
    const pilotCapability = catalog.getCapability(pilotCapabilityId);
    if (pilotCapability) {
      const declaredAdapter = typeof pilotCapability.authAdapter === 'string' ? pilotCapability.authAdapter.trim() : '';
      const declaredScheme = typeof pilotCapability.authScheme === 'string' ? pilotCapability.authScheme.trim() : '';
      if (!declaredAdapter ||
          ['bearer', 'x-goog-api-key', 'x-api-key'].indexOf(declaredAdapter) < 0 ||
          (declaredScheme && declaredScheme !== declaredAdapter) ||
          !explicitAuthCompatible(settings.auth_type, declaredAdapter)) {
        return failure('D', 'credential_unavailable', '显式凭据认证方式与能力声明不一致，拒绝改用查询参数或自定义 Header', null, { reasonCode: 'auth_scheme_mismatch' });
      }
      explicitAdapterType = declaredAdapter;
    }
    if (!aiCredentialService || typeof aiCredentialService.resolveForUse !== 'function') {
      return failure('D', 'credential_service_unavailable', 'AI 凭据服务不可用，无法解析显式凭据引用', null, { reasonCode: 'credential_service_unavailable' });
    }
    let resolveContext = {};
    try {
      const parsedUrl = new URL(requestUrl);
      if (parsedUrl && parsedUrl.hostname) resolveContext.endpointHost = parsedUrl.hostname.toLowerCase();
    } catch (_e) {}
    let resolved;
    try {
      resolved = await aiCredentialService.resolveForUse({
        capabilityId: pilotCapabilityId,
        credentialRef: pilotCredentialRef,
        context: resolveContext,
        requestKind: 'llm-chat'
      });
    } catch (_e) {
      resolved = { ok: false, reasonCode: 'credential_resolution_failed' };
    }
    if (!resolved || !resolved.ok) {
      const rc = (resolved && (resolved.reasonCode || resolved.errorCode)) || 'credential_unavailable';
      return failure('D', 'credential_unavailable', 'AI 凭据当前不可用：' + rc, null, { reasonCode: rc });
    }
    const resolvedAdapter = typeof resolved.adapterType === 'string' ? resolved.adapterType.trim() : '';
    const resolvedScheme = typeof resolved.authScheme === 'string' ? resolved.authScheme.trim() : '';
    const declaredScheme = pilotCapability
      ? String(pilotCapability.authScheme || pilotCapability.authAdapter || '').trim()
      : '';
    const resolvedAdapterValid = !!explicitAdapterType &&
      ['bearer', 'x-goog-api-key', 'x-api-key'].indexOf(resolvedAdapter) >= 0 &&
      resolvedAdapter === explicitAdapterType &&
      (!declaredScheme || resolvedAdapter === declaredScheme) &&
      (!resolvedScheme || resolvedScheme === resolvedAdapter);
    if (!resolvedAdapterValid) {
      if (resolved && typeof resolved.release === 'function') {
        try { await resolved.release(); } catch (_e) {}
      }
      return failure('D', 'credential_unavailable', '解析后的凭据认证方式与能力声明不一致，已拒绝请求', null, { reasonCode: 'auth_scheme_mismatch' });
    }
    explicitAdapterType = resolvedAdapter;
    requestInfo.authType = resolvedAdapter;
    requestInfo.authScheme = resolvedScheme || resolvedAdapter;
    const resolvedHeaderName = getAuthHeaderName(resolvedAdapter);
    if (resolvedHeaderName) requestInfo.authHeaderName = resolvedHeaderName;
    apiKey = resolved.secretValue || '';
    aiLease = resolved;
    // P2-1: keep the whole protected request (fetch + body read) inside the
    // remaining lease budget with a safety reserve. An invalid or exhausted
    // lease fails closed before any request is sent.
    timeout = computeLeaseBoundedTimeoutMs(resolved.lease, timeout, DEFAULT_TIMEOUT_MS);
    if (!(typeof timeout === 'number' && timeout > 0)) {
      if (aiLease && typeof aiLease.release === 'function') {
        try { await aiLease.release(); } catch (_e) {}
      }
      aiLease = null;
      return failure('D', 'credential_unavailable', 'AI 凭据租约剩余有效期不足，拒绝发起请求', null, { reasonCode: 'lease_budget_exhausted' });
    }
    persistentSensitive = [String(apiKey)];
  } else {
    if (secretsModule && typeof secretsModule.getApiKey === 'function') {
      try {
        apiKey = (await secretsModule.getApiKey()) || '';
      } catch (_e) {
        // 凭据读取失败不抛，降级到 settings.api_key（仅限显式传入，UI 通常为空）
      }
    }
    if (!apiKey && settings.api_key) apiKey = settings.api_key;
    if (!apiKey) {
      return failure('D', 'missing_api_key', '未配置 API Key，请在右上角设置中填写（v1.5 起 Key 仅存于本机 OS 凭据管理器）', null);
    }
    if (/[\r\n]/.test(String(apiKey))) {
      return failure('D', 'invalid_config', 'API Key 含有非法换行字符', null);
    }
    persistentSensitive = [String(apiKey)];
  }

  let requestController = null;
  let requestTimer = null;
  try {
  requestController = new AbortController();
  requestTimer = setTimeout(function () { requestController.abort(); }, timeout);
  if (/[\r\n]/.test(String(apiKey))) {
    return failure('D', 'invalid_config', 'API Key 含有非法换行字符', null, { reasonCode: 'invalid_config' });
  }
  // 额外自定义请求 Header：仅按 settings 中登记的名称从安全存储读取值；不写入结果/日志。
  const customHeaders = {};
  const configuredNames = parseConfiguredHeaderNames(settings.custom_header_names);
  if (configuredNames.length && secretsModule && typeof secretsModule.getCustomHeaders === 'function') {
    try {
      const stored = (await secretsModule.getCustomHeaders()) || {};
      const storedKeys = Object.keys(stored);
      configuredNames.forEach(function (name) {
        if (!isValidHeaderName(name) || FORBIDDEN_CUSTOM_HEADERS.has(name.toLowerCase())) return;
        let value = stored[name];
        if (value === undefined) {
          const lower = name.toLowerCase();
          const hit = storedKeys.find(function (k) { return k.toLowerCase() === lower; });
          if (hit !== undefined) value = stored[hit];
        }
        if (typeof value === 'string' && value && !/[\r\n]/.test(value)) {
          customHeaders[name] = value;
          persistentSensitive.push(value);
        }
      });
    } catch (_e) {}
  }
  let headers = { 'Content-Type': 'application/json' };
  Object.keys(customHeaders).forEach(function (name) { headers[name] = customHeaders[name]; });
  let authHeaderName = null;
  try {
    if (explicitAdapterType) {
      const applied = applyAuth({ adapterType: explicitAdapterType, secret: apiKey, headers: headers });
      if (!applied || !applied.headers || (applied.query && Object.keys(applied.query).length)) {
        throw new Error('认证适配器返回无效配置');
      }
      headers = applied.headers;
      // 协议强制认证优先：Anthropic 必须 x-api-key，Gemini 原生必须 x-goog-api-key；
      // 移除与协议冲突的 Bearer Authorization，避免认证方式混用。
      if (protocol === 'anthropic-messages') {
        delete headers['Authorization'];
        delete headers['authorization'];
        headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
        authHeaderName = 'x-api-key';
      } else if (protocol === 'gemini-native') {
        delete headers['Authorization'];
        delete headers['authorization'];
        headers['x-goog-api-key'] = apiKey;
        authHeaderName = 'x-goog-api-key';
      }
    } else if (protocol === 'anthropic-messages') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
      authHeaderName = 'x-api-key';
    } else if (protocol === 'gemini-native') {
      headers['x-goog-api-key'] = apiKey;
      authHeaderName = 'x-goog-api-key';
    } else if (authType === 'bearer') {
      headers['Authorization'] = 'Bearer ' + apiKey;
    } else if (authType === 'api-key') {
      headers['api-key'] = apiKey;
      authHeaderName = 'api-key';
    } else if (authType === 'header') {
      const name = String(settings.auth_header_name || '').trim() || 'x-api-key';
      if (!isValidHeaderName(name) || FORBIDDEN_AUTH_HEADERS.has(name.toLowerCase())) {
        throw new Error('认证 Header 名称无效');
      }
      headers[name] = apiKey;
      authHeaderName = name;
    } else if (authType === 'query') {
      const param = String(settings.auth_query_param || '').trim() || 'key';
      if (param.length > 128 || /[&=?#\s]/.test(param)) throw new Error('Query 参数名无效');
      queryParamName = param;
      requestUrl = appendQueryParam(url, param, String(apiKey));
      safeUrl = redactQueryParam(requestUrl, param);
      requestInfo.url = safeUrl;
      requestInfo.authQueryParam = param;
    }
  } catch (e) {
    return failure('D', 'invalid_config', '认证配置无效：' + (e && e.message ? e.message : String(e)), null);
  }
  if (authHeaderName) requestInfo.authHeaderName = authHeaderName;
  if (Object.keys(customHeaders).length) {
    requestInfo.customHeaderNames = Object.keys(customHeaders).slice();
  }

  let res;
  try {
    res = await fetch(requestUrl, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(payload),
      signal: requestController.signal
    });
  } catch (e) {
    const detail = redactSensitiveText(e && e.message ? e.message : String(e), persistentSensitive, queryParamName);
    if (e && (e.name === 'AbortError' || /aborted/i.test(String(e.message || '')))) {
      return failure('D', 'timeout', '模型请求超时（' + (timeout / 1000) + 's）：' + safeUrl, null);
    }
    return failure('D', 'network', '网络错误：无法连接模型端点（' + safeUrl + '）：' + detail, null);
  }

  const httpStatus = typeof res.status === 'number' ? res.status : (res.ok ? 200 : null);

  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 300); } catch (_e) {
      if (requestController && requestController.signal.aborted) {
        return failure('D', 'timeout', '模型请求超时（' + (timeout / 1000) + 's）：' + safeUrl, null);
      }
    }
    detail = redactSensitiveText(detail, persistentSensitive, queryParamName);
    const suffix = detail ? '：' + detail : '';
    if (httpStatus === 401 || httpStatus === 403) {
      return failure('D', 'auth_error', '鉴权失败（HTTP ' + res.status + '）：API Key 无效或权限不足' + suffix, httpStatus);
    }
    if (httpStatus === 404 || /model[\s_-]*(?:not[\s_-]*found|does[\s_-]*not[\s_-]*exist|not[\s_-]*exist|unknown)|invalid[\s_-]*model|模型不存在|不存在的模型/i.test(detail)) {
      return failure('D', 'model_not_found', '模型不存在（HTTP ' + res.status + '）：请检查模型名 ' + model + suffix, httpStatus);
    }
    if (httpStatus != null && httpStatus >= 500) {
      return failure('D', 'server_error', '模型服务端错误（HTTP ' + res.status + '）' + suffix, httpStatus);
    }
    return failure('D', 'http_error', '模型请求失败（HTTP ' + res.status + '）' + suffix, httpStatus);
  }

  let data;
  try {
    data = await res.json();
  } catch (e) {
    if (requestController && requestController.signal.aborted) {
      return failure('D', 'timeout', '模型请求超时（' + (timeout / 1000) + 's）：' + safeUrl, null);
    }
    return failure('E', 'invalid_response', '模型返回结构异常：返回内容不是合法 JSON（' + redactSensitiveText(e && e.message ? e.message : String(e), persistentSensitive, queryParamName) + '）', httpStatus);
  }

  let parsed;
  try {
    parsed = parseProtocolResponse(protocol, data);
  } catch (e) {
    const prefix = e && e.code === 'empty_response' ? '模型返回为空：' : '模型返回结构异常：';
    return failure('E', e && e.code ? e.code : 'invalid_response', prefix + (e && e.message ? e.message : String(e)), httpStatus);
  }

  const identity = classifyModelIdentity({
    requestModel: model,
    responseModel: parsed.model,
    provider: provider,
    protocol: protocol,
    endpoint: safeUrl,
    httpStatus: httpStatus,
    responseStructureValid: true
  });

  return {
    ok: true,
    provider: provider,
    request: requestInfo,
    http: { status: httpStatus, ok: true },
    response: {
      model: parsed.model,
      content: parsed.content,
      reasoningContent: parsed.reasoningContent,
      finishReason: parsed.finishReason,
      usage: parsed.usage,
      id: parsed.id,
      object: parsed.object,
      created: parsed.created
    },
    identity: identity,
    error: null,
    durationMs: elapsed()
  };
  } finally {
    if (requestTimer) {
      clearTimeout(requestTimer);
      requestTimer = null;
    }
    if (aiLease && typeof aiLease.release === 'function') {
      try { await aiLease.release(); } catch (_e) {}
      aiLease = null;
    }
  }
}
async function chatComplete(settings, req) {
  const result = await chatCompleteDetailed(settings, req);
  if (!result.ok) {
    const err = new Error(result.error && result.error.message ? result.error.message : '模型请求失败');
    if (result.error) {
      err.code = result.error.type;
      err.status = result.error.httpStatus;
    }
    err.identity = result.identity;
    err.result = result;
    throw err;
  }
  return result.response.content;
}

module.exports = {
  chatComplete,
  chatCompleteDetailed,
  getModelAdapter,
  buildChatCompletionsUrl,
  buildRequestPayload,
  parseChatCompletionResponse,
  classifyModelIdentity,
  fetchWithTimeout,
  setAiCredentialService,
  LLM_PILOT_CAPABILITY_BY_PROVIDER,
  LLM_RESOLVER_CAPABILITY_BY_PROVIDER,
  DEFAULT_TIMEOUT_MS,
  API_PROTOCOLS,
  API_PROTOCOL_DEFAULT,
  normalizeApiProtocol,
  isSupportedApiProtocol,
  protocolUnavailableMessage,
  buildProtocolUrl,
  buildProtocolPayload,
  parseProtocolResponse
};
