'use strict';

// Rokit unified voice — online TTS main-process service.
//
//  - Unified online speech providers: 15 registered provider ids backed by 14
//    modules (Qwen TTS, Aliyun Model Studio MiniMax Speech, Google Gemini TTS,
//    Volcengine Doubao Seed TTS 3.0, Aliyun CosyVoice, MiniMax native Speech
//    API global/CN HTTP + WebSocket, DeepSeek TTS, OpenAI GPT TTS, SiliconFlow
//    TTS CN + Global, Zhipu GLM-TTS and Tencent TokenHub TTS). Each provider
//    owns an independent config record under
//    providers.<providerId>. Managed credentials resolve through the shared AI
//    Credential Registry/Resolver (capability + issuer + apiProduct + scope),
//    while legacy credential slots stay compatible for providers configured
//    before the unification; saving/clearing one provider never touches another
//    (minimax-native and aliyun-minimax are fully separated).
//  - Owns non-sensitive config persisted in userData (plus cloned voice IDs
//    metadata for MiniMax native in voice-online-voices.json) and the credential
//    binding (workspaceId + region). API Keys live only in credentials.js; they
//    are never returned to renderer, persisted in this file, logged, or included
//    in errors.
//  - Local status/config reads never call the online API and never incur cost.
//  - Synthesis resolves provider/model/voice through the online catalog, runs
//    the provider adapter, persists audio into AudioResultStore immediately and
//    returns legacy voice-engine:test-generate compatible fields.
//  - Supports batch cancellation by runId: active requests are aborted and any
//    further request with the same runId returns cancelled immediately.
//  - Voice cloning (MiniMax native only): explicit user action + explicit
//    consent flag; local reference audio is read/uploaded only for that action;
//    no implicit uploads; only the returned Voice ID and non-sensitive metadata
//    are persisted.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const contracts = require('./contracts');
const voiceErrors = require('./errors');
const credentials = require('./credentials');
const httpClientModule = require('./http-client');
const { createAudioResultStore } = require('./audio-result-store');
const qwen = require('./providers/qwen-tts');
const minimax = require('./providers/minimax-speech');
const googleGemini = require('./providers/gemini-tts');
const volcDoubao = require('./providers/doubao-tts');
const aliyunCosy = require('./providers/cosyvoice-tts');
const minimaxNative = require('./providers/minimax-native-tts');
const minimaxNativeCn = require('./providers/minimax-native-cn-tts');
const minimaxNativeWs = require('./providers/minimax-native-ws-tts');
const deepseek = require('./providers/deepseek-tts');
const openaiGpt = require('./providers/openai-gpt-tts');
const siliconflow = require('./providers/siliconflow-tts');
const siliconflowGlobal = require('./providers/siliconflow-global-tts');
const zhipuGlm = require('./providers/zhipu-glm-tts');
const tencentTokenhub = require('./providers/tencent-tokenhub-tts');
const onlineCatalog = require('./online-catalog');
const { computeLeaseBoundedTimeoutMs } = require('../ai/lease-manager');
const aiCapabilityCatalog = require('../ai/capability-catalog');
const {
  createResolver,
  createLegacyLockManager,
  createLegacyVoiceSource,
  readLegacyVoiceStatus,
  isLegacyCompatCapability,
  legacyCompatCapabilityIdForProvider
} = require('../ai/resolver');

const {
  VOICE_ERROR_CODES,
  createVoiceError,
  isVoiceError,
  toVoiceErrorJSON
} = voiceErrors;

const CONFIG_FILE_NAME = 'voice-online-config.json';
const VOICES_FILE_NAME = 'voice-online-voices.json';
const CONFIG_VERSION = 1;
const VOICES_VERSION = 1;
const PROVIDER_ID = qwen.PROVIDER_ID;
const MINIMAX_PROVIDER_ID = minimax.PROVIDER_ID;
const GEMINI_PROVIDER_ID = googleGemini.PROVIDER_ID;
const DOUBAO_PROVIDER_ID = volcDoubao.PROVIDER_ID;
const COSYVOICE_PROVIDER_ID = aliyunCosy.PROVIDER_ID;
const MINIMAX_NATIVE_PROVIDER_ID = minimaxNative.PROVIDER_ID;
const MINIMAX_NATIVE_CN_PROVIDER_ID = minimaxNativeCn.PROVIDER_ID;
const MINIMAX_NATIVE_WS_PROVIDER_ID = minimaxNativeWs.GLOBAL_PROVIDER_ID;
const MINIMAX_NATIVE_CN_WS_PROVIDER_ID = minimaxNativeWs.CN_PROVIDER_ID;
const DEEPSEEK_PROVIDER_ID = deepseek.PROVIDER_ID;
const OPENAI_GPT_PROVIDER_ID = openaiGpt.PROVIDER_ID;
const SILICONFLOW_PROVIDER_ID = siliconflow.PROVIDER_ID;
const SILICONFLOW_GLOBAL_PROVIDER_ID = siliconflowGlobal.PROVIDER_ID;
const ZHIPU_GLM_PROVIDER_ID = zhipuGlm.PROVIDER_ID;
const TENCENT_TOKENHUB_PROVIDER_ID = tencentTokenhub.PROVIDER_ID;
const RUN_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const CANCELLED_RUN_TTL_MS = 30 * 60 * 1000;
const MAX_CANCELLED_RUNS = 200;
const LANGUAGE_ID_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;
const VOICE_ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;

const providersIndex = require('./providers/index');
const onlineProviderRegistry = providersIndex.createOnlineVoiceRegistry();

function _deriveProviderConfigHooks() {
  const out = {};
  for (const descriptor of onlineProviderRegistry.listDescriptors()) {
    const hooks = onlineProviderRegistry.getDescriptorHooks(descriptor.id);
    const svc = (hooks && hooks.service) || {};
    const meta = {
      id: descriptor.id,
      label: svc.label,
      allowEmptyWorkspace: svc.allowEmptyWorkspace
    };
    if (Object.prototype.hasOwnProperty.call(svc, 'supportsClone')) meta.supportsClone = svc.supportsClone;
    meta.allowedConfig = svc.allowedConfig;
    meta.defaults = svc.defaults;
    meta.validate = svc.validate;
    meta.assert = svc.assert;
    meta.isSecretFieldName = svc.isSecretFieldName;
    meta.getCredentialBindingMismatch = svc.getCredentialBindingMismatch;
    out[descriptor.id] = Object.freeze(meta);
  }
  return out;
}

const PROVIDERS = Object.freeze(_deriveProviderConfigHooks());
const ONLINE_PROVIDER_IDS = Object.freeze(Object.keys(PROVIDERS));

// Pilot capability mapping is derived from explicit Descriptor bindings plus
// the capability catalog (the authority for pilot/implementation status).
// legacy-compat bindings (aliyun-minimax) are never exposed as pilot.
const PILOT_CAPABILITY_BY_PROVIDER = Object.freeze(
  onlineProviderRegistry.listDescriptors().reduce(function (acc, descriptor) {
    const bindings = contracts.normalizeDescriptorCapabilityBindings(descriptor);
    for (const binding of bindings) {
      if (binding.mode !== 'managed') continue;
      const cap = aiCapabilityCatalog.getCapability(binding.id);
      if (cap && cap.pilot === true && cap.implementationStatus === 'implemented') {
        acc[descriptor.id] = binding.id;
        break;
      }
    }
    return acc;
  }, {})
);

// Provider metadata snapshot is derived from the capability catalog (issuer,
// apiProduct, authScheme, endpointProfile are catalog-owned metadata).
const PROVIDER_METADATA = Object.freeze(
  Object.keys(PILOT_CAPABILITY_BY_PROVIDER).reduce(function (acc, providerId) {
    const cap = aiCapabilityCatalog.getCapability(PILOT_CAPABILITY_BY_PROVIDER[providerId]);
    if (!cap) return acc;
    acc[providerId] = Object.freeze({
      issuer: cap.issuer,
      apiProduct: cap.apiProduct,
      authScheme: cap.providerAuthScheme || cap.authScheme || null,
      endpointProfile: cap.endpointProfile || null
    });
    return acc;
  }, {})
);

// Scoped metadata (Region/Workspace endpoint-aware providers) derived from
// explicit service hooks + catalog endpoint profiles.
const SCOPED_PROVIDER_METADATA = Object.freeze(
  onlineProviderRegistry.listDescriptors().reduce(function (acc, descriptor) {
    const hooks = onlineProviderRegistry.getDescriptorHooks(descriptor.id);
    if (!hooks || !hooks.service || hooks.service.scopedMetadata !== true) return acc;
    const meta = PROVIDER_METADATA[descriptor.id];
    if (meta && meta.endpointProfile) {
      acc[descriptor.id] = Object.freeze({ endpointProfile: meta.endpointProfile });
    }
    return acc;
  }, {})
);

const WS_GLOBAL_VARIANT = minimaxNativeWs.VARIANTS[MINIMAX_NATIVE_WS_PROVIDER_ID];
const WS_CN_VARIANT = minimaxNativeWs.VARIANTS[MINIMAX_NATIVE_CN_WS_PROVIDER_ID];

function _sameMetadataValue(a, b) {
  const av = a === undefined ? null : a;
  const bv = b === undefined ? null : b;
  if (av && bv && typeof av === 'object' && typeof bv === 'object' && !Array.isArray(av) && !Array.isArray(bv)) {
    const ak = Object.keys(av).sort();
    const bk = Object.keys(bv).sort();
    if (ak.length !== bk.length) return false;
    for (let i = 0; i < ak.length; i++) {
      if (ak[i] !== bk[i]) return false;
      if (String(av[ak[i]]) !== String(bv[bk[i]])) return false;
    }
    return true;
  }
  return JSON.stringify(av) === JSON.stringify(bv);
}

function _providerMetadataMismatch(providerId, capabilityId) {
  const pmeta = PROVIDER_METADATA[providerId];
  if (!pmeta) return 'missing_provider_metadata';
  const capability = aiCapabilityCatalog.getCapability(capabilityId);
  if (!capability) return 'capability_not_found';
  if (pmeta.issuer !== capability.issuer) return 'issuer';
  if (pmeta.apiProduct !== capability.apiProduct) return 'api_product';
  const capScheme = capability.providerAuthScheme || capability.authScheme || null;
  if (pmeta.authScheme !== capScheme) return 'auth_scheme';
  const pProfile = pmeta.endpointProfile || null;
  const cProfile = capability.endpointProfile || null;
  if (!pProfile || !cProfile) return 'endpoint_profile';
  const keys = [
    'profileId', 'protocol', 'transport', 'method', 'hostTemplate', 'hostByRegion',
    'path', 'regionScoped', 'workspaceScoped', 'groupIdRequired', 'confirmed'
  ];
  for (const k of keys) {
    if (!_sameMetadataValue(pProfile[k], cProfile[k])) return 'endpoint_profile:' + k;
  }
  return null;
}

// Build the non-sensitive Region / Workspace / endpoint context used by the
// capability registry. Region/workspace-scoped providers are hard-isolated by
// credential scope; never pass credentials without this context.
function _resolutionContext(providerId, config) {
  const p = PROVIDER_METADATA[providerId];
  if (!p || !_isPlainObject(config)) return {};
  const region = typeof config.region === 'string' ? config.region.trim() : '';
  const workspaceId = typeof config.workspaceId === 'string' ? config.workspaceId.trim() : '';
  const ctx = {};
  if (region) ctx.region = region;
  if (workspaceId) ctx.workspaceId = workspaceId;
  if (region && p.endpointProfile) {
    const profile = p.endpointProfile;
    if (profile.profileId) ctx.endpointProfileId = profile.profileId;
    let host = null;
    if (typeof profile.hostTemplate === 'string' && profile.hostTemplate) {
      host = profile.hostTemplate
        .replace('{workspaceId}', workspaceId)
        .replace('{region}', region);
    } else if (profile.hostByRegion && typeof profile.hostByRegion === 'object' && profile.hostByRegion[region]) {
      host = profile.hostByRegion[region];
    }
    if (host) ctx.endpointHost = String(host).toLowerCase();
  }
  return ctx;
}

function _normalizeCredentialRef(raw) {
  if (!_isPlainObject(raw)) return null;
  const credentialId = typeof raw.credentialId === 'string' ? raw.credentialId.trim() : '';
  const issuer = typeof raw.issuer === 'string' ? raw.issuer.trim() : '';
  if (!credentialId || !issuer) return null;
  return { credentialId: credentialId, issuer: issuer };
}

function _isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function _pickStoredConfig(raw, allowed) {
  const out = {};
  if (!_isPlainObject(raw)) return out;
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) out[key] = raw[key];
  }
  return out;
}

function _normalizeBinding(raw, allowEmptyWorkspace) {
  if (!_isPlainObject(raw)) return null;
  if (typeof raw.workspaceId !== 'string' || typeof raw.region !== 'string') return null;
  if (!allowEmptyWorkspace && !raw.workspaceId) return null;
  if (!raw.region) return null;
  const out = { workspaceId: raw.workspaceId, region: raw.region };
  if (typeof raw.updatedAt === 'string' && raw.updatedAt) out.updatedAt = raw.updatedAt;
  return out;
}

// Mirrors index.html _capDetectLang so legacy UI validation matches.
function detectLegacyLanguageId(text) {
  const s = String(text || '');
  if (!s.trim()) return 'en';
  let cjk = 0;
  let letters = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i);
    if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) ||
        (c >= 0xf900 && c <= 0xfaff) || (c >= 0x3040 && c <= 0x30ff)) {
      cjk++;
      if (c >= 0x10000) i++;
    } else if (/[A-Za-z]/.test(s[i])) {
      letters++;
    }
  }
  const total = cjk + letters;
  if (total > 0 && cjk / total >= 0.15) return 'zh-cn';
  return 'en';
}

function _safeErrorResult(err, providerId) {
  const pid = providerId || PROVIDER_ID;
  const meta = PROVIDERS[pid];
  const label = meta ? meta.label : 'Online';
  const safe = toVoiceErrorJSON(err);
  const out = {
    ok: false,
    error: safe.message || (label + ' synthesis failed'),
    code: safe.code || VOICE_ERROR_CODES.PROTOCOL_ERROR,
    providerId: pid,
    providerCode: safe.providerCode || null,
    providerStatus: safe.providerStatus == null ? null : safe.providerStatus,
    requestId: safe.requestId || null,
    retryable: safe.retryable === true,
    cancelled: safe.code === VOICE_ERROR_CODES.CANCELLED
  };
  if (safe.traceId) out.traceId = safe.traceId;
  return out;
}

function _voiceParamControlsFor(providerId) {
  if (providerId === GEMINI_PROVIDER_ID) {
    return [
      { key: 'instruction', type: 'textarea', label: '风格指令（可选）', maxLength: 1000 }
    ];
  }
  if (providerId === DOUBAO_PROVIDER_ID) {
    return [
      { key: 'speed', type: 'range', label: '语速', min: 0.5, max: 2, step: 0.05, default: 1 },
      { key: 'volume', type: 'range', label: '音量', min: 0.5, max: 2, step: 0.05, default: 1 },
      { key: 'pitch', type: 'range', label: '音调', min: -12, max: 12, step: 1, default: 0 },
      { key: 'languageCode', type: 'text', label: '语言代码（可选）', placeholder: 'zh-CN' },
      { key: 'instruction', type: 'textarea', label: '风格指令（可选，可选指令列表）', maxLength: 500 }
    ];
  }
  if (providerId === COSYVOICE_PROVIDER_ID) {
    return [
      { key: 'rate', type: 'range', label: '语速', min: 0.5, max: 2, step: 0.05, default: 1 },
      { key: 'pitch', type: 'range', label: '音调', min: 0.5, max: 2, step: 0.05, default: 1 },
      { key: 'volume', type: 'range', label: '音量', min: 0, max: 100, step: 1, default: 50 },
      { key: 'enableSsml', type: 'checkbox', label: '启用 SSML' },
      { key: 'instruction', type: 'textarea', label: '风格指令（可选）', maxLength: 500 }
    ];
  }
  if (providerId === MINIMAX_NATIVE_PROVIDER_ID ||
      providerId === MINIMAX_NATIVE_CN_PROVIDER_ID ||
      providerId === MINIMAX_NATIVE_WS_PROVIDER_ID ||
      providerId === MINIMAX_NATIVE_CN_WS_PROVIDER_ID) {
    return [
      { key: 'speed', type: 'range', label: '语速', min: 0.5, max: 2, step: 0.05, default: 1 },
      { key: 'vol', type: 'range', label: '音量', min: 0.01, max: 10, step: 0.01, default: 1 },
      { key: 'pitch', type: 'range', label: '音调', min: -12, max: 12, step: 1, default: 0 },
      { key: 'emotion', type: 'select', label: '情绪（可选）', options: minimaxNative.SUPPORTED_EMOTIONS.slice() },
      { key: 'languageBoost', type: 'select', label: '语言增强（可选）', options: minimaxNative.LANGUAGE_BOOSTS.slice() }
    ];
  }
  if (providerId === DEEPSEEK_PROVIDER_ID) {
    return [
      { key: 'filterMarkdown', type: 'checkbox', label: '过滤 Markdown 标记' }
    ];
  }
  if (providerId === SILICONFLOW_PROVIDER_ID) {
    return [
      { key: 'speed', type: 'range', label: '语速', min: siliconflow.MIN_SPEED, max: siliconflow.MAX_SPEED, step: 0.05, default: siliconflow.DEFAULT_CONFIG.speed },
      { key: 'gain', type: 'range', label: '增益', min: siliconflow.MIN_GAIN, max: siliconflow.MAX_GAIN, step: 1, default: siliconflow.DEFAULT_CONFIG.gain },
      { key: 'stream', type: 'checkbox', label: '流式请求（仍整段返回）' }
    ];
  }
  if (providerId === OPENAI_GPT_PROVIDER_ID) {
    return [
      { key: 'speed', type: 'range', label: '语速', min: openaiGpt.MIN_SPEED, max: openaiGpt.MAX_SPEED, step: 0.05, default: openaiGpt.DEFAULT_SPEED },
      { key: 'instruction', type: 'textarea', label: '风格指令（可选）', maxLength: openaiGpt.MAX_INSTRUCTION_LENGTH }
    ];
  }
  if (providerId === SILICONFLOW_GLOBAL_PROVIDER_ID) {
    return [
      { key: 'speed', type: 'range', label: '语速', min: siliconflowGlobal.MIN_SPEED, max: siliconflowGlobal.MAX_SPEED, step: 0.05, default: siliconflowGlobal.DEFAULT_CONFIG.speed },
      { key: 'gain', type: 'range', label: '增益', min: siliconflowGlobal.MIN_GAIN, max: siliconflowGlobal.MAX_GAIN, step: 1, default: siliconflowGlobal.DEFAULT_CONFIG.gain },
      { key: 'stream', type: 'checkbox', label: '流式请求（仍整段返回）' }
    ];
  }
  if (providerId === ZHIPU_GLM_PROVIDER_ID) {
    // volume 的官方下界是「大于 0」（排他），range 控件无法表达排他下界，
    // 因此这里不暴露 volume 控件，沿用适配器默认 1.0，避免把非法值写进配置。
    return [
      { key: 'speed', type: 'range', label: '语速', min: zhipuGlm.MIN_SPEED, max: zhipuGlm.MAX_SPEED, step: 0.05, default: zhipuGlm.DEFAULT_CONFIG.speed }
    ];
  }
  if (providerId === TENCENT_TOKENHUB_PROVIDER_ID) {
    return [
      { key: 'speed', type: 'range', label: '语速', min: tencentTokenhub.MIN_SPEED, max: tencentTokenhub.MAX_SPEED, step: 0.1, default: tencentTokenhub.DEFAULT_CONFIG.speed },
      { key: 'volume', type: 'range', label: '音量', min: tencentTokenhub.MIN_VOLUME, max: tencentTokenhub.MAX_VOLUME, step: 1, default: tencentTokenhub.DEFAULT_CONFIG.volume }
    ];
  }
  return [];
}

function _cloneSpecFor(providerId) {
  if (providerId === MINIMAX_NATIVE_PROVIDER_ID) {
    return {
      supported: true,
      requiresConsent: true,
      formats: minimaxNative.CLONE_FORMATS.slice(),
      minDurationMs: minimaxNative.CLONE_MIN_DURATION_MS,
      maxDurationMs: minimaxNative.CLONE_MAX_DURATION_MS,
      maxBytes: minimaxNative.MAX_CLONE_BYTES,
      voiceIdPrefixes: ['mmvoice_', 'mmclone_', 'voice_'],
      note: '参考音频仅在明确执行克隆时上传到供应商；克隆音色 7 天未使用可能被回收（待真实 API 验证）'
    };
  }
  return {
    supported: false,
    requiresConsent: true,
    formats: [],
    note: '本轮未接入该供应商的声音克隆流程'
  };
}

function createOnlineTtsService(options) {
  const o = options || {};
  if (typeof o.userDataDir !== 'string' || !o.userDataDir.trim()) {
    throw new TypeError('createOnlineTtsService requires userDataDir');
  }
  const userDataDir = path.resolve(o.userDataDir);
  const configPath = path.join(userDataDir, CONFIG_FILE_NAME);
  const voicesPath = path.join(userDataDir, VOICES_FILE_NAME);
  const now = typeof o.now === 'function' ? o.now : function () { return Date.now(); };
  const aiCredentials = o.aiCredentials || null;
  const legacyLockTimeoutMs = typeof o.legacyLockTimeoutMs === 'number' && o.legacyLockTimeoutMs > 0
    ? o.legacyLockTimeoutMs
    : 5000;
  const localLegacyLockManager = createLegacyLockManager();

  function acquireLegacyLockKey(key, opts) {
    const lockOpts = opts || { timeoutMs: legacyLockTimeoutMs };
    // When a shared Resolver contract is present, legacy slot mutations must
    // use its Legacy Lock too. A partial bridge (resolveForUse without
    // acquireLegacyLock) fails closed rather than silently using a second
    // unrelated lock manager.
    if (aiCredentials && typeof aiCredentials.resolveForUse === 'function') {
      if (typeof aiCredentials.acquireLegacyLock !== 'function') {
        return Promise.resolve({ ok: false, reasonCode: 'legacy_lock_unavailable' });
      }
      return aiCredentials.acquireLegacyLock(key, lockOpts);
    }
    return localLegacyLockManager.acquire(key, lockOpts);
  }

  function acquireLegacyLockFor(providerId, opts) {
    return acquireLegacyLockKey('voice:' + String(providerId || ''), opts);
  }

  const credentialStore = o.credentialStore || credentials.createVoiceCredentialStore({
    acquireLegacyLock: acquireLegacyLockKey,
    legacyLockTimeoutMs: legacyLockTimeoutMs
  });
  // Stores created above self-coordinate every legacy slot mutation. Avoid
  // acquiring the same non-reentrant key a second time around save/clear.
  const credentialStoreSelfLocks = typeof credentials.storeUsesLegacyLock === 'function' &&
    credentials.storeUsesLegacyLock(credentialStore);
  const httpClient = o.httpClient || httpClientModule.createHttpClient();
  const webSocketFactory = typeof o.webSocketFactory === 'function'
    ? o.webSocketFactory
    : (typeof o.wsFactory === 'function' ? o.wsFactory : null);
  const timeoutMs = typeof o.timeoutMs === 'number' && o.timeoutMs > 0
    ? o.timeoutMs
    : Math.max(
      qwen.DEFAULT_TIMEOUT_MS,
      minimax.DEFAULT_TIMEOUT_MS,
      googleGemini.DEFAULT_TIMEOUT_MS,
      volcDoubao.DEFAULT_TIMEOUT_MS,
      aliyunCosy.DEFAULT_TIMEOUT_MS,
      minimaxNative.DEFAULT_TIMEOUT_MS,
      minimaxNativeCn.DEFAULT_TIMEOUT_MS,
      minimaxNativeWs.DEFAULT_TIMEOUT_MS,
      deepseek.DEFAULT_TIMEOUT_MS,
      openaiGpt.DEFAULT_TIMEOUT_MS,
      siliconflow.DEFAULT_TIMEOUT_MS,
      siliconflowGlobal.DEFAULT_TIMEOUT_MS,
      zhipuGlm.DEFAULT_TIMEOUT_MS,
      tencentTokenhub.DEFAULT_TIMEOUT_MS
    );
  const catalog = o.catalog || onlineCatalog.createOnlineVoiceCatalog(webSocketFactory ? { webSocketFactory: webSocketFactory } : undefined);
  const audioStore = o.audioStore || createAudioResultStore({
    rootDir: path.join(userDataDir, 'voice-audio-results'),
    maxFileBytes: contracts.MAX_INLINE_BUFFER_BYTES
  });

  const activeRuns = new Map(); // runId -> Set<{ controller }>
  const cancelledRuns = new Map(); // runId -> timestamp

  // Legacy compatibility is served through the unified Resolver only. The
  // resolver-owned voice source wraps the legacy credential store; online TTS
  // business code never calls getApiKey/getSecret on the managed path.
  const legacySource = createLegacyVoiceSource(credentialStore);
  const localResolver = createResolver({
    legacyReader: legacySource,
    legacyLockManager: localLegacyLockManager,
    isResolverOpen: function () { return true; }
  });

  function capabilityForProvider(providerId) {
    const pilot = PILOT_CAPABILITY_BY_PROVIDER[providerId] || null;
    if (pilot) return { capabilityId: pilot, kind: 'pilot' };
    const compat = legacyCompatCapabilityIdForProvider(providerId);
    if (compat && isLegacyCompatCapability(compat)) return { capabilityId: compat, kind: 'legacy-compat' };
    return { capabilityId: null, kind: null };
  }

  async function readLegacyStatusMetadata(providerId) {
    return readLegacyVoiceStatus(legacySource, providerId);
  }

  function readProviders() {
    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!_isPlainObject(parsed)) return {};
      return _isPlainObject(parsed.providers) ? parsed.providers : {};
    } catch (_e) {
      return {};
    }
  }

  function readProviderState(providerId) {
    const meta = PROVIDERS[providerId];
    const providers = readProviders();
    const rec = _isPlainObject(providers[providerId]) ? providers[providerId] : {};
    const out = {
      config: Object.assign({}, _pickStoredConfig(rec, meta.allowedConfig)),
      credentialBinding: _normalizeBinding(rec.credentialBinding, meta.allowEmptyWorkspace)
    };
    if (Object.prototype.hasOwnProperty.call(rec, 'credentialRef')) {
      const credentialRef = _normalizeCredentialRef(rec.credentialRef);
      if (credentialRef) {
        out.credentialRef = credentialRef;
        out.credentialRefState = 'valid';
      } else {
        out.credentialRefInvalid = true;
        out.credentialRefState = 'invalid';
      }
    } else if (rec.credentialRefCleared === true) {
      // Explicit clear: the credentialRef property is absent but the user's
      // explicit clear intent is preserved (distinct from never configured).
      out.credentialRefState = 'cleared';
    } else {
      out.credentialRefState = 'absent';
    }
    return out;
  }

  function loadRecord(providerId) {
    const meta = PROVIDERS[providerId];
    const state = readProviderState(providerId);
    const config = Object.assign({}, meta.defaults, state.config || {});
    return {
      config: config,
      credentialBinding: state.credentialBinding || null,
      credentialRef: state.credentialRef || null,
      credentialRefInvalid: state.credentialRefInvalid === true,
      credentialRefState: state.credentialRefState || 'absent'
    };
  }

  function persistRecord(providerId, config, binding, credentialRef) {
    const meta = PROVIDERS[providerId];
    fs.mkdirSync(userDataDir, { recursive: true });
    const providers = readProviders();
    const previous = _isPlainObject(providers[providerId]) ? providers[providerId] : {};
    const persistedConfig = _pickStoredConfig(config, meta.allowedConfig);
    const rec = Object.assign({}, persistedConfig);
    if (binding) rec.credentialBinding = {
      workspaceId: binding.workspaceId,
      region: binding.region,
      updatedAt: binding.updatedAt || new Date(now()).toISOString()
    };
    // Keep or explicitly replace the non-sensitive credential reference. It never
    // contains secret material and is only issued by the main-process service.
    if (credentialRef === undefined) {
      if (Object.prototype.hasOwnProperty.call(previous, 'credentialRef')) {
        const kept = _normalizeCredentialRef(previous.credentialRef);
        // Preserve malformed persisted references verbatim so unrelated config
        // writes never silently drop them into legacy fallback.
        rec.credentialRef = kept || previous.credentialRef;
      }
      if (previous.credentialRefCleared === true) rec.credentialRefCleared = true;
    } else if (credentialRef !== null) {
      const nextRef = _normalizeCredentialRef(credentialRef);
      if (nextRef) rec.credentialRef = nextRef;
      else rec.credentialRef = credentialRef;
      // A valid explicit reference supersedes an explicit-clear marker.
      delete rec.credentialRefCleared;
    } else {
      // Explicit clear: remove the credentialRef property but persist a
      // non-sensitive marker so it stays distinguishable from never-set.
      rec.credentialRefCleared = true;
    }
    providers[providerId] = rec;
    const payload = {
      version: CONFIG_VERSION,
      providers: providers
    };
    const tmp = configPath + '.tmp-' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, configPath);
  }

  // Main-process binding hook: persist or clear the AI credential reference
  // for a pilot provider without exposing or touching secret values.
  function setCredentialRef(providerId, ref, opts) {
    const meta = PROVIDERS[providerId];
    if (!meta) return { ok: false, reasonCode: 'unknown_provider' };
    const o = opts && typeof opts === 'object' ? opts : {};
    const isClear = ref === null || ref === undefined;
    const nextRef = isClear ? null : _normalizeCredentialRef(ref);
    if (!isClear && !nextRef) return { ok: false, reasonCode: 'invalid_credential_ref' };
    const existing = loadRecord(providerId);
    // Binding-hook calls always carry an explicit mirrorConfirm decision; honor
    // fail-closed mismatch protection there. Direct explicit main-process calls
    // without the option remain able to update the mirror deterministically.
    const hasMirrorPolicy = !!opts && typeof opts === 'object' && Object.prototype.hasOwnProperty.call(opts, 'mirrorConfirm');
    if (!isClear && hasMirrorPolicy && o.mirrorConfirm !== true) {
      if (existing.credentialRefState === 'invalid') {
        return { ok: false, reasonCode: 'credential_ref_mirror_mismatch', errorCode: 'credential_ref_mirror_mismatch' };
      }
      if (existing.credentialRefState === 'valid' && existing.credentialRef &&
          (existing.credentialRef.credentialId !== nextRef.credentialId || existing.credentialRef.issuer !== nextRef.issuer)) {
        return { ok: false, reasonCode: 'credential_ref_mirror_mismatch', errorCode: 'credential_ref_mirror_mismatch' };
      }
    }
    try {
      persistRecord(providerId, existing.config, existing.credentialBinding, nextRef);
    } catch (_e) {
      return {
        ok: false,
        providerId: providerId,
        reasonCode: 'credential_ref_mirror_failed',
        errorCode: 'config_persist_failed'
      };
    }
    return { ok: true, providerId: providerId, credentialRef: nextRef ? Object.assign({}, nextRef) : null };
  }

  // Read-only accessor for main-process startup reconciliation. Reads only the
  // persisted non-sensitive voice config and never inspects OS credentials.
  function getStoredCredentialRef(providerId) {
    const meta = PROVIDERS[providerId];
    if (!meta) return { ok: false, reasonCode: 'unknown_provider' };
    const state = readProviderState(providerId);
    return {
      ok: true,
      providerId: providerId,
      credentialRef: state.credentialRef ? Object.assign({}, state.credentialRef) : null,
      credentialRefInvalid: state.credentialRefInvalid === true,
      credentialRefState: state.credentialRefState || 'absent'
    };
  }

  // ---- P2-3 (B-01/B-04/B-05)：主进程能力信息与保存上下文推导 ---------------
  // 仅只读能力目录/Provider 描述符/持久化的非敏感配置，供 main 进程保存门禁
  // 从真实配置推导 scope/context（不信任 Renderer 自报的 context/scope）。
  function getProviderCapabilityInfo(providerId) {
    const pid = typeof providerId === 'string' ? providerId : '';
    const meta = PROVIDERS[pid];
    if (!meta) return null;
    const capInfo = capabilityForProvider(pid);
    const cap = capInfo.capabilityId ? aiCapabilityCatalog.getCapability(capInfo.capabilityId) : null;
    const pmeta = PROVIDER_METADATA[pid] || null;
    const kind = capInfo.kind || (cap && cap.pilot === true ? 'pilot' : null);
    const endpointProfile = (kind === 'pilot' && pmeta && pmeta.endpointProfile)
      ? pmeta.endpointProfile
      : (cap && cap.endpointProfile ? cap.endpointProfile : null);
    const req = (cap && _isPlainObject(cap.requirements)) ? cap.requirements : {};
    const requirements = {
      regions: Array.isArray(req.regions) ? req.regions.slice() : [],
      workspaceRequired: req.workspaceRequired === true,
      allowedAccountTypes: Array.isArray(req.allowedAccountTypes) ? req.allowedAccountTypes.slice() : [],
      endpointHosts: Array.isArray(req.endpointHosts) ? req.endpointHosts.map(function (h) { return String(h); }) : [],
      workspaceDeclaredMustMatch: req.workspaceDeclaredMustMatch === true
    };
    if (Array.isArray(req.groupIdAppliesTo)) requirements.groupIdAppliesTo = req.groupIdAppliesTo.slice();
    let supportedRegions = [];
    try {
      const engines = listOnlineEngines() || [];
      for (const e of engines) {
        if (e && (e.providerId === pid || e.id === pid) && Array.isArray(e.supportedRegions)) {
          supportedRegions = e.supportedRegions.slice();
          break;
        }
      }
    } catch (_e) { supportedRegions = []; }
    return {
      providerId: pid,
      supportedRegions: supportedRegions,
      kind: capInfo.kind,
      capabilityId: capInfo.capabilityId,
      consumerId: cap ? (cap.consumerId || null) : null,
      issuer: (kind === 'pilot' && pmeta ? pmeta.issuer : null) || (cap ? cap.issuer : null),
      apiProduct: (kind === 'pilot' && pmeta ? pmeta.apiProduct : null) || (cap ? cap.apiProduct : null),
      authScheme: (kind === 'pilot' && pmeta ? pmeta.authScheme : null) || (cap ? (cap.authScheme || cap.authAdapter) : null),
      endpointProfile: endpointProfile || null,
      endpointProfileId: endpointProfile && (endpointProfile.profileId || endpointProfile.id)
        ? String(endpointProfile.profileId || endpointProfile.id) : '',
      endpointHost: endpointProfile && endpointProfile.host ? String(endpointProfile.host) : '',
      requirements: requirements,
      allowedRegions: requirements.regions.slice(),
      allowedAccountTypes: requirements.allowedAccountTypes.slice(),
      legacyCompat: capInfo.kind === 'legacy-compat',
      label: meta.label || pid,
      defaults: Object.assign({}, meta.defaults || {})
    };
  }

  function _deriveEndpointHost(info, region, workspaceId) {
    const profile = info && info.endpointProfile ? info.endpointProfile : null;
    let host = '';
    if (profile) {
      if (typeof profile.hostTemplate === 'string' && profile.hostTemplate) {
        host = profile.hostTemplate
          .replace('{workspaceId}', workspaceId || '')
          .replace('{region}', region || '');
      } else if (profile.hostByRegion && typeof profile.hostByRegion === 'object' && region && profile.hostByRegion[region]) {
        host = String(profile.hostByRegion[region]);
      } else if (typeof profile.host === 'string' && profile.host) {
        host = profile.host;
      }
    }
    if (!host && info && Array.isArray(info.requirements && info.requirements.endpointHosts) &&
        info.requirements.endpointHosts.length === 1) {
      host = String(info.requirements.endpointHosts[0]);
    }
    return host ? String(host).toLowerCase() : '';
  }

  // 只读：合并已持久化非敏感配置与本次保存配置，推导权威 scope/context。
  function resolveSaveContext(providerId, configInput, extraScope) {
    const pid = typeof providerId === 'string' ? providerId : '';
    const info = getProviderCapabilityInfo(pid);
    const meta = PROVIDERS[pid];
    if (!info || !meta) return null;
    let record = null;
    try {
      record = loadRecord(pid);
    } catch (_e) {
      record = {
        config: Object.assign({}, meta.defaults || {}),
        credentialBinding: null,
        credentialRef: null,
        credentialRefInvalid: false,
        credentialRefState: 'absent'
      };
    }
    const storedConfig = _isPlainObject(record.config) ? record.config : {};
    const inpCfg = _isPlainObject(configInput) ? configInput : {};
    const scIn = _isPlainObject(extraScope) ? extraScope : {};
    const defaults = _isPlainObject(meta.defaults) ? meta.defaults : {};
    const regions = Array.isArray(info.allowedRegions) ? info.allowedRegions : [];

    const inputRegion = typeof inpCfg.region === 'string' ? inpCfg.region.trim() : '';
    const scopedRegion = typeof scIn.region === 'string' ? scIn.region.trim() : '';
    const storedRegion = typeof storedConfig.region === 'string' ? storedConfig.region.trim() : '';
    let region = inputRegion || scopedRegion || storedRegion;
    if (!region && typeof defaults.region === 'string') region = defaults.region.trim();
    if (!region) region = regions.length ? String(regions[0]) : 'global';

    let workspaceId = '';
    if (Object.prototype.hasOwnProperty.call(inpCfg, 'workspaceId')) {
      workspaceId = typeof inpCfg.workspaceId === 'string' ? inpCfg.workspaceId.trim() : '';
    } else if (typeof scIn.workspaceId === 'string' && scIn.workspaceId.trim()) {
      workspaceId = scIn.workspaceId.trim();
    } else if (typeof storedConfig.workspaceId === 'string') {
      workspaceId = storedConfig.workspaceId.trim();
    }

    const accountType = (typeof scIn.accountType === 'string' && scIn.accountType.trim())
      ? scIn.accountType.trim()
      : ((typeof inpCfg.accountType === 'string' && inpCfg.accountType.trim())
        ? inpCfg.accountType.trim()
        : ((typeof storedConfig.accountType === 'string' && storedConfig.accountType.trim())
          ? storedConfig.accountType.trim()
          : 'unknown'));

    const scope = { accountType: accountType, region: region, workspaceId: workspaceId };
    const endpointHost = _deriveEndpointHost(info, region, workspaceId);
    const context = {};
    if (region) context.region = region;
    if (workspaceId) context.workspaceId = workspaceId;
    if (endpointHost) context.endpointHost = endpointHost;
    if (info.endpointProfileId) context.endpointProfileId = info.endpointProfileId;
    if (accountType && accountType !== 'unknown') context.accountType = accountType;

    return {
      providerId: pid,
      scope: scope,
      context: context,
      info: info,
      storedConfig: Object.assign({}, storedConfig),
      storedCredentialRef: record.credentialRef ? Object.assign({}, record.credentialRef) : null,
      storedCredentialRefInvalid: record.credentialRefInvalid === true,
      storedCredentialRefState: record.credentialRefState || 'absent'
    };
  }

  // ---- Cloned voice persistence (MiniMax native) ---------------------------
  function readStoredVoices() {
    try {
      const raw = fs.readFileSync(voicesPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!_isPlainObject(parsed) || !_isPlainObject(parsed.voices)) return {};
      return parsed.voices;
    } catch (_e) {
      return {};
    }
  }

  function persistStoredVoices(voices) {
    fs.mkdirSync(userDataDir, { recursive: true });
    const payload = { version: VOICES_VERSION, voices: voices };
    const tmp = voicesPath + '.tmp-' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, voicesPath);
  }

  function _registerClonedVoiceEntry(providerId, entry) {
    if (!PROVIDERS[providerId] || !_isPlainObject(entry) || typeof entry.voiceId !== 'string') return false;
    if (!VOICE_ID_RE.test(entry.voiceId)) return false;
    if (typeof catalog.getProvider !== 'function') return false;
    const provider = catalog.getProvider(providerId);
    if (!provider) return false;
    const existing = catalog.getVoice(providerId, entry.voiceId);
    if (existing) return true;
    const modelIds = Array.isArray(entry.modelIds) && entry.modelIds.length > 0
      ? entry.modelIds.filter(function (m) { return typeof m === 'string' && m; })
      : [];
    if (modelIds.length === 0) return false;
    try {
      catalog.registerVoice({
        voiceId: entry.voiceId,
        providerId: providerId,
        modelId: modelIds[0],
        modelIds: modelIds,
        source: 'cloned',
        displayName: typeof entry.displayName === 'string' && entry.displayName.trim()
          ? entry.displayName.trim().slice(0, 80) : entry.voiceId,
        externalVoiceId: entry.voiceId,
        language: typeof entry.language === 'string' ? entry.language : undefined,
        description: '用户克隆音色（供应商 Voice ID）',
        meta: {
          vendor: providerId,
          cloned: 'true',
          region: typeof entry.region === 'string' ? entry.region : '',
          regionScoped: 'true',
          regions: typeof entry.region === 'string' ? entry.region : ''
        }
      });
      return true;
    } catch (_e) {
      return false;
    }
  }

  function _loadStoredClonedVoices() {
    const stored = readStoredVoices();
    for (const providerId of Object.keys(stored)) {
      const list = Array.isArray(stored[providerId]) ? stored[providerId] : [];
      for (const entry of list) _registerClonedVoiceEntry(providerId, entry);
    }
  }

  // Register persisted clone Voice IDs so they resolve on restart.
  _loadStoredClonedVoices();

  function _voicesForProvider(providerId) {
    let cloned = [];
    try {
      cloned = catalog.listVoices({ providerId: providerId, source: 'cloned' });
    } catch (_e) {
      cloned = [];
    }
    return cloned.map(function (v) {
      return {
        voiceId: v.voiceId,
        displayName: v.displayName,
        language: v.language || '',
        source: 'cloned',
        externalVoiceId: v.externalVoiceId || v.voiceId,
        description: v.description || '用户克隆音色'
      };
    });
  }

  function _systemVoices(defs) {
    return defs.map(function (v) {
      return { voiceId: v.voiceId, displayName: v.displayName, language: v.language, source: 'system' };
    });
  }

  function pruneCancelledRuns() {
    const t = now();
    for (const [runId, ts] of cancelledRuns) {
      if (t - ts > CANCELLED_RUN_TTL_MS) cancelledRuns.delete(runId);
    }
    while (cancelledRuns.size > MAX_CANCELLED_RUNS) {
      const oldest = cancelledRuns.keys().next().value;
      if (oldest === undefined) break;
      cancelledRuns.delete(oldest);
    }
  }

  function _qwenEngine() {
    return {
      id: PROVIDER_ID,
      label: '通义千问 Qwen TTS（阿里云百炼）',
      kind: qwen.KIND_ONLINE,
      description: '阿里云百炼 Qwen 语音合成（模型 ' + qwen.MODEL_ID + '）。填写 Workspace ID、服务区域与 API Key 后可用；合成音频会立即下载并保存到本地临时音频库。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: PROVIDER_ID,
      modelId: qwen.MODEL_ID,
      issuer: qwen.ISSUER,
      apiProduct: qwen.API_PRODUCT,
      authScheme: qwen.AUTH_SCHEME,
      endpointProfile: qwen.ENDPOINT_PROFILE,
      voiceDesign: false,
      voiceManagement: qwen.VOICE_MANAGEMENT_SUPPORTED,
      capabilities: {
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: qwen.SUPPORTED_FORMATS.join('/')
      },
      defaults: {
        region: qwen.DEFAULT_CONFIG.region,
        workspaceId: '',
        modelId: qwen.MODEL_ID,
        voiceId: qwen.DEFAULT_CONFIG.voiceId,
        format: qwen.DEFAULT_CONFIG.format,
        sampleRate: qwen.DEFAULT_CONFIG.sampleRate,
        rate: qwen.DEFAULT_CONFIG.rate,
        pitch: qwen.DEFAULT_CONFIG.pitch,
        volume: qwen.DEFAULT_CONFIG.volume
      },
      supportedRegions: qwen.SUPPORTED_REGIONS.slice(),
      supportedFormats: qwen.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: qwen.SUPPORTED_SAMPLE_RATES.slice(),
      models: [{ modelId: qwen.MODEL_ID, displayName: 'Qwen Audio 3.1 TTS Flash' }],
      voices: _systemVoices(qwen.VOICE_DEFS)
    };
  }

  function _minimaxEngine() {
    return {
      id: MINIMAX_PROVIDER_ID,
      label: 'MiniMax Speech（阿里云百炼）',
      kind: minimax.KIND_ONLINE,
      description: '阿里云百炼 MiniMax 语音合成（同步/SSE 流式接口）。仅支持北京地域；Workspace 专属域名可选。填写 API Key 后可用；合成音频会立即保存到本地临时音频库。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: MINIMAX_PROVIDER_ID,
      modelId: minimax.DEFAULT_MODEL_ID,
      capabilities: {
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: minimax.SUPPORTED_FORMATS.join('/')
      },
      defaults: {
        region: minimax.DEFAULT_CONFIG.region,
        workspaceId: '',
        modelId: minimax.DEFAULT_MODEL_ID,
        voiceId: minimax.DEFAULT_CONFIG.voiceId,
        format: minimax.DEFAULT_CONFIG.format,
        sampleRate: minimax.DEFAULT_CONFIG.sampleRate,
        channel: minimax.DEFAULT_CONFIG.channel,
        speed: minimax.DEFAULT_CONFIG.speed,
        vol: minimax.DEFAULT_CONFIG.vol,
        pitch: minimax.DEFAULT_CONFIG.pitch,
        streaming: minimax.DEFAULT_CONFIG.streaming,
        outputFormat: minimax.DEFAULT_CONFIG.outputFormat
      },
      supportedRegions: minimax.SUPPORTED_REGIONS.slice(),
      supportedFormats: minimax.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: minimax.SUPPORTED_SAMPLE_RATES.slice(),
      supportedBitrates: minimax.SUPPORTED_BITRATES.slice(),
      supportedChannels: minimax.SUPPORTED_CHANNELS.slice(),
      supportedEmotions: minimax.SUPPORTED_EMOTIONS.slice(),
      languageBoosts: minimax.LANGUAGE_BOOSTS.slice(),
      models: minimax.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, supportsWhisper: m.supportsWhisper };
      }),
      voices: _systemVoices(minimax.VOICE_DEFS)
    };
  }

  function _geminiEngine() {
    return {
      id: GEMINI_PROVIDER_ID,
      label: 'Google Gemini TTS',
      kind: googleGemini.KIND_ONLINE,
      description: 'Google Gemini 官方 Content TTS（generateContent + AUDIO 模态），支持系统预置音色与风格指令；不含声音克隆。合成音频会立即保存到本地临时音频库。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: GEMINI_PROVIDER_ID,
      modelId: googleGemini.DEFAULT_MODEL_ID,
      capabilities: {
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: googleGemini.SUPPORTED_FORMATS.join('/'),
        voiceClone: false
      },
      voiceClone: false,
      cloneSpec: _cloneSpecFor(GEMINI_PROVIDER_ID),
      defaults: Object.assign({}, googleGemini.DEFAULT_CONFIG),
      supportedRegions: googleGemini.SUPPORTED_REGIONS.slice(),
      supportedFormats: googleGemini.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: googleGemini.SUPPORTED_SAMPLE_RATES.slice(),
      models: googleGemini.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(googleGemini.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(GEMINI_PROVIDER_ID)
    };
  }

  function _doubaoEngine() {
    return {
      id: DOUBAO_PROVIDER_ID,
      label: '火山引擎豆包语音 Seed TTS 3.0',
      kind: volcDoubao.KIND_ONLINE,
      description: '火山引擎豆包语音 Seed TTS 3.0 HTTP 流式接口（JSONL/base64 音频）。需要独立的豆包语音 API Key；本轮不提供克隆与异步长文本。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: DOUBAO_PROVIDER_ID,
      issuer: volcDoubao.ISSUER,
      apiProduct: volcDoubao.API_PRODUCT,
      authScheme: volcDoubao.AUTH_SCHEME,
      endpointProfile: volcDoubao.ENDPOINT_PROFILE,
      modelId: volcDoubao.DEFAULT_MODEL_ID,
      capabilities: {
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: volcDoubao.SUPPORTED_FORMATS.join('/'),
        voiceClone: false
      },
      voiceClone: false,
      cloneSpec: _cloneSpecFor(DOUBAO_PROVIDER_ID),
      defaults: Object.assign({}, volcDoubao.DEFAULT_CONFIG),
      supportedRegions: volcDoubao.SUPPORTED_REGIONS.slice(),
      supportedFormats: volcDoubao.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: volcDoubao.SUPPORTED_SAMPLE_RATES.slice(),
      models: volcDoubao.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(volcDoubao.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(DOUBAO_PROVIDER_ID)
    };
  }

  function _cosyvoiceEngine() {
    return {
      id: COSYVOICE_PROVIDER_ID,
      label: '阿里云百炼 CosyVoice',
      kind: aliyunCosy.KIND_ONLINE,
      description: '阿里云百炼 CosyVoice 独立模型族（与 Qwen 共享百炼协议但独立 Provider 与凭据）。支持 mp3/wav/opus；本轮不提供声音克隆。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: COSYVOICE_PROVIDER_ID,
      modelId: aliyunCosy.DEFAULT_MODEL_ID,
      issuer: aliyunCosy.ISSUER,
      apiProduct: aliyunCosy.API_PRODUCT,
      authScheme: aliyunCosy.AUTH_SCHEME,
      endpointProfile: aliyunCosy.ENDPOINT_PROFILE,
      voiceClone: false,
      voiceDesign: false,
      voiceManagement: aliyunCosy.VOICE_MANAGEMENT_SUPPORTED,
      capabilities: {
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: aliyunCosy.SUPPORTED_FORMATS.join('/'),
        voiceClone: false
      },
      cloneSpec: _cloneSpecFor(COSYVOICE_PROVIDER_ID),
      defaults: Object.assign({}, aliyunCosy.DEFAULT_CONFIG),
      supportedRegions: aliyunCosy.SUPPORTED_REGIONS.slice(),
      supportedFormats: aliyunCosy.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: aliyunCosy.SUPPORTED_SAMPLE_RATES.slice(),
      regionModels: aliyunCosy.REGION_MODELS,
      models: aliyunCosy.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(aliyunCosy.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(COSYVOICE_PROVIDER_ID)
    };
  }

  function _minimaxNativeEngine() {
    return {
      id: MINIMAX_NATIVE_PROVIDER_ID,
      label: 'MiniMax 原生语音 API',
      kind: minimaxNative.KIND_ONLINE,
      description: 'MiniMax 官方原生 Speech API（t2a_v2），支持系统音色与声音克隆（需显式同意授权，音频 10 秒–5 分钟、≤20MB）。与阿里云百炼 MiniMax 完全独立，凭据、配置互不复用。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: MINIMAX_NATIVE_PROVIDER_ID,
      modelId: minimaxNative.DEFAULT_MODEL_ID,
      issuer: minimaxNative.ISSUER,
      apiProduct: minimaxNative.API_PRODUCT,
      authScheme: minimaxNative.AUTH_SCHEME,
      endpointProfile: minimaxNative.ENDPOINT_PROFILE,
      transport: 'http-whole-response',
      capabilities: {
        referenceAudio: 'clone-only',
        languages: 'multi',
        outputFormat: minimaxNative.SUPPORTED_FORMATS.join('/'),
        voiceClone: true
      },
      voiceClone: true,
      cloneSpec: _cloneSpecFor(MINIMAX_NATIVE_PROVIDER_ID),
      defaults: Object.assign({}, minimaxNative.DEFAULT_CONFIG),
      supportedRegions: minimaxNative.SUPPORTED_REGIONS.slice(),
      supportedFormats: minimaxNative.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: minimaxNative.SUPPORTED_SAMPLE_RATES.slice(),
      supportedBitrates: minimaxNative.SUPPORTED_BITRATES.slice(),
      supportedChannels: minimaxNative.SUPPORTED_CHANNELS.slice(),
      supportedEmotions: minimaxNative.SUPPORTED_EMOTIONS.slice(),
      languageBoosts: minimaxNative.LANGUAGE_BOOSTS.slice(),
      models: minimaxNative.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(minimaxNative.VOICE_DEFS).concat(_voicesForProvider(MINIMAX_NATIVE_PROVIDER_ID)),
      parameterControls: _voiceParamControlsFor(MINIMAX_NATIVE_PROVIDER_ID)
    };
  }

  function _minimaxNativeCnEngine() {
    return {
      id: MINIMAX_NATIVE_CN_PROVIDER_ID,
      label: 'MiniMax 原生语音 API（中国区）',
      kind: minimaxNativeCn.KIND_ONLINE,
      description: 'MiniMax 官方中国区 Speech API（t2a_v2 HTTP 整段响应），仅支持系统音色；不含声音克隆、音色设计或音色管理。与中国区 WebSocket、Global 区域及阿里云百炼 MiniMax 完全隔离，凭据、配置互不复用。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: MINIMAX_NATIVE_CN_PROVIDER_ID,
      modelId: minimaxNativeCn.DEFAULT_MODEL_ID,
      issuer: minimaxNativeCn.ISSUER,
      apiProduct: minimaxNativeCn.API_PRODUCT,
      authScheme: minimaxNativeCn.AUTH_SCHEME,
      endpointProfile: minimaxNativeCn.ENDPOINT_PROFILE,
      transport: 'http-whole-response',
      voiceClone: false,
      voiceDesign: false,
      voiceManagement: minimaxNativeCn.VOICE_MANAGEMENT_SUPPORTED,
      capabilities: {
        contentTts: true,
        realtimeConversation: false,
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: minimaxNativeCn.SUPPORTED_FORMATS.join('/'),
        voiceClone: false,
        streaming: 'none',
        timestamps: 'none',
        ssml: false,
        rateControl: true,
        pitchControl: true,
        cancel: true
      },
      cloneSpec: _cloneSpecFor(MINIMAX_NATIVE_CN_PROVIDER_ID),
      defaults: Object.assign({}, minimaxNativeCn.DEFAULT_CONFIG),
      supportedRegions: minimaxNativeCn.SUPPORTED_REGIONS.slice(),
      supportedFormats: minimaxNativeCn.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: minimaxNativeCn.SUPPORTED_SAMPLE_RATES.slice(),
      supportedBitrates: minimaxNativeCn.SUPPORTED_BITRATES.slice(),
      supportedChannels: minimaxNativeCn.SUPPORTED_CHANNELS.slice(),
      supportedEmotions: minimaxNativeCn.SUPPORTED_EMOTIONS.slice(),
      languageBoosts: minimaxNativeCn.LANGUAGE_BOOSTS.slice(),
      models: minimaxNativeCn.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(minimaxNativeCn.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(MINIMAX_NATIVE_CN_PROVIDER_ID)
    };
  }

  function _minimaxNativeWsEngine(providerId, variant, isCn) {
    const mod = minimaxNativeWs;
    return {
      id: providerId,
      label: variant.label,
      kind: mod.KIND_ONLINE,
      description: (isCn ? 'MiniMax 官方中国区' : 'MiniMax 官方 Global') + ' Speech API（t2a_v2 WebSocket 流式），仅支持系统音色；不含声音克隆、音色设计、音色管理，也不包含 Bidi 接口。与另一区域及 HTTP 接口完全隔离，凭据、配置互不复用。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: providerId,
      modelId: mod.DEFAULT_MODEL_ID,
      issuer: variant.issuer,
      apiProduct: variant.apiProduct,
      authScheme: variant.authScheme,
      endpointProfile: variant.endpointProfile,
      transport: 'websocket',
      streaming: 'ws',
      voiceClone: false,
      voiceDesign: false,
      voiceManagement: mod.VOICE_MANAGEMENT_SUPPORTED,
      capabilities: Object.assign({}, mod.CAPABILITIES),
      cloneSpec: _cloneSpecFor(providerId),
      defaults: Object.assign({}, variant.defaultConfig),
      supportedRegions: variant.supportedRegions.slice(),
      supportedFormats: mod.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: mod.SUPPORTED_SAMPLE_RATES.slice(),
      supportedBitrates: mod.SUPPORTED_BITRATES.slice(),
      supportedChannels: mod.SUPPORTED_CHANNELS.slice(),
      supportedEmotions: mod.SUPPORTED_EMOTIONS.slice(),
      languageBoosts: mod.LANGUAGE_BOOSTS.slice(),
      models: mod.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(mod.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(providerId)
    };
  }

  function _deepseekEngine() {
    return {
      id: DEEPSEEK_PROVIDER_ID,
      label: 'DeepSeek TTS',
      kind: deepseek.KIND_ONLINE,
      description: 'DeepSeek 官方 TTS 工具接口（流式二进制音频，wav/pcm）。需要独立 TTS API Key，不复用 LLM Key；不含克隆与语速/音调参数。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: DEEPSEEK_PROVIDER_ID,
      modelId: deepseek.DEFAULT_MODEL_ID,
      capabilities: {
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: deepseek.SUPPORTED_FORMATS.join('/'),
        voiceClone: false
      },
      voiceClone: false,
      cloneSpec: _cloneSpecFor(DEEPSEEK_PROVIDER_ID),
      defaults: Object.assign({}, deepseek.DEFAULT_CONFIG),
      supportedRegions: deepseek.SUPPORTED_REGIONS.slice(),
      supportedFormats: deepseek.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: deepseek.SUPPORTED_SAMPLE_RATES.slice(),
      models: deepseek.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(deepseek.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(DEEPSEEK_PROVIDER_ID)
    };
  }

  function _siliconflowEngine() {
    return {
      id: SILICONFLOW_PROVIDER_ID,
      label: '硅基流动 SiliconFlow',
      kind: siliconflow.KIND_ONLINE,
      description: 'SiliconFlow 中国站在线语音合成（POST /v1/audio/speech，Bearer），支持系统预置音色、mp3/opus/wav/pcm、分格式采样率、语速与增益；stream=true 仍整段收集后保存。国际站与高级音色能力单独建模且未实现。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: SILICONFLOW_PROVIDER_ID,
      modelId: siliconflow.DEFAULT_MODEL_ID,
      issuer: siliconflow.ISSUER,
      apiProduct: siliconflow.API_PRODUCT,
      authScheme: siliconflow.AUTH_SCHEME,
      endpointProfile: siliconflow.ENDPOINT_PROFILE,
      transport: 'http-whole-response',
      voiceClone: false,
      voiceDesign: false,
      voiceManagement: false,
      capabilities: {
        contentTts: true,
        realtimeConversation: false,
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: siliconflow.SUPPORTED_FORMATS.join('/'),
        voiceClone: false,
        streaming: 'none',
        timestamps: 'none',
        ssml: false,
        rateControl: true,
        pitchControl: false,
        cancel: true
      },
      cloneSpec: _cloneSpecFor(SILICONFLOW_PROVIDER_ID),
      defaults: Object.assign({}, siliconflow.DEFAULT_CONFIG),
      supportedRegions: siliconflow.SUPPORTED_REGIONS.slice(),
      supportedFormats: siliconflow.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: siliconflow.SUPPORTED_SAMPLE_RATES.slice(),
      sampleRatesByFormat: Object.assign({}, siliconflow.SAMPLE_RATES_BY_FORMAT),
      models: siliconflow.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(siliconflow.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(SILICONFLOW_PROVIDER_ID)
    };
  }

  function _openaiGptEngine() {
    return {
      id: OPENAI_GPT_PROVIDER_ID,
      label: 'OpenAI GPT',
      kind: openaiGpt.KIND_ONLINE,
      description: 'OpenAI Realtime API（gpt-realtime-2.1-mini）纯文本转语音，主进程 WebSocket 连接，输出 24kHz 单声道音频（wav/pcm，统一封装为 WAV）。需要独立的 OpenAI GPT TTS API Key，不复用 GPT 文本模型 Key；不含语音对话、语音识别、克隆、音调与 SSML。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: OPENAI_GPT_PROVIDER_ID,
      modelId: openaiGpt.DEFAULT_MODEL_ID,
      capabilities: {
        contentTts: true,
        realtimeConversation: false,
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: openaiGpt.SUPPORTED_FORMATS.join('/'),
        voiceClone: false,
        streaming: 'none',
        timestamps: 'none',
        ssml: false,
        rateControl: true,
        pitchControl: false,
        cancel: true
      },
      voiceClone: false,
      cloneSpec: _cloneSpecFor(OPENAI_GPT_PROVIDER_ID),
      defaults: Object.assign({}, openaiGpt.DEFAULT_CONFIG),
      supportedRegions: openaiGpt.SUPPORTED_REGIONS.slice(),
      supportedFormats: openaiGpt.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: openaiGpt.SUPPORTED_SAMPLE_RATES.slice(),
      models: openaiGpt.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(openaiGpt.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(OPENAI_GPT_PROVIDER_ID)
    };
  }

  function _siliconflowGlobalEngine() {
    return {
      id: SILICONFLOW_GLOBAL_PROVIDER_ID,
      label: '硅基流动 SiliconFlow（国际站）',
      kind: siliconflowGlobal.KIND_ONLINE,
      description: 'SiliconFlow 国际站在线语音合成（POST https://api.siliconflow.com/v1/audio/speech，Bearer），模型 FunAudioLLM/CosyVoice2-0.5B，支持 mp3/opus/wav/pcm 与分格式采样率、语速与增益；国际站与中国站凭据槽位硬隔离，不会读取中国站密钥。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: SILICONFLOW_GLOBAL_PROVIDER_ID,
      modelId: siliconflowGlobal.DEFAULT_MODEL_ID,
      issuer: siliconflowGlobal.ISSUER,
      apiProduct: siliconflowGlobal.API_PRODUCT,
      authScheme: siliconflowGlobal.AUTH_SCHEME,
      endpointProfile: siliconflowGlobal.ENDPOINT_PROFILE,
      transport: 'http-whole-response',
      voiceClone: false,
      voiceDesign: false,
      voiceManagement: false,
      capabilities: {
        contentTts: true,
        realtimeConversation: false,
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: siliconflowGlobal.SUPPORTED_FORMATS.join('/'),
        voiceClone: false,
        streaming: 'none',
        timestamps: 'none',
        ssml: false,
        rateControl: true,
        pitchControl: false,
        cancel: true
      },
      cloneSpec: _cloneSpecFor(SILICONFLOW_GLOBAL_PROVIDER_ID),
      defaults: Object.assign({}, siliconflowGlobal.DEFAULT_CONFIG),
      supportedRegions: siliconflowGlobal.SUPPORTED_REGIONS.slice(),
      supportedFormats: siliconflowGlobal.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: siliconflowGlobal.SUPPORTED_SAMPLE_RATES.slice(),
      sampleRatesByFormat: Object.assign({}, siliconflowGlobal.SAMPLE_RATES_BY_FORMAT),
      models: siliconflowGlobal.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(siliconflowGlobal.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(SILICONFLOW_GLOBAL_PROVIDER_ID)
    };
  }

  function _zhipuGlmEngine() {
    return {
      id: ZHIPU_GLM_PROVIDER_ID,
      label: '智谱 GLM-TTS',
      kind: zhipuGlm.KIND_ONLINE,
      description: '智谱开放平台 GLM-TTS 在线语音合成（POST https://open.bigmodel.cn/api/paas/v4/audio/speech，Bearer，与文本模型同一开放平台 Key），模型 glm-tts，仅输出 wav、采样率固定 24000，语速 0.5–2.0。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: ZHIPU_GLM_PROVIDER_ID,
      modelId: zhipuGlm.DEFAULT_MODEL_ID,
      issuer: zhipuGlm.ISSUER,
      apiProduct: zhipuGlm.API_PRODUCT,
      authScheme: zhipuGlm.AUTH_SCHEME,
      endpointProfile: zhipuGlm.ENDPOINT_PROFILE,
      transport: 'http-whole-response',
      voiceClone: false,
      voiceDesign: false,
      voiceManagement: false,
      capabilities: {
        contentTts: true,
        realtimeConversation: false,
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: zhipuGlm.SUPPORTED_FORMATS.join('/'),
        voiceClone: false,
        streaming: 'none',
        timestamps: 'none',
        ssml: false,
        rateControl: true,
        pitchControl: false,
        cancel: true
      },
      cloneSpec: _cloneSpecFor(ZHIPU_GLM_PROVIDER_ID),
      defaults: Object.assign({}, zhipuGlm.DEFAULT_CONFIG),
      supportedRegions: zhipuGlm.SUPPORTED_REGIONS.slice(),
      supportedFormats: zhipuGlm.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: zhipuGlm.SUPPORTED_SAMPLE_RATES.slice(),
      sampleRatesByFormat: Object.assign({}, zhipuGlm.SAMPLE_RATES_BY_FORMAT),
      models: zhipuGlm.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(zhipuGlm.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(ZHIPU_GLM_PROVIDER_ID)
    };
  }

  function _tencentTokenhubEngine() {
    return {
      id: TENCENT_TOKENHUB_PROVIDER_ID,
      label: '腾讯 TokenHub',
      kind: tencentTokenhub.KIND_ONLINE,
      description: '腾讯 TokenHub 语音合成（POST https://tokenhub.tencentmaas.com/v1/tenlai/ttsproxy/text_to_voice，Bearer，使用同一国内站 API Key，无需 SecretId/SecretKey 签名），模型 tenlai-tts-v1.0，支持 mp3/pcm 与 8000/16000/24000 采样率，语速 -2–6、音量 -10–10；需在 TokenHub 控制台开通语音模型后付费。',
      implemented: true,
      online: true,
      isLocal: false,
      providerId: TENCENT_TOKENHUB_PROVIDER_ID,
      modelId: tencentTokenhub.DEFAULT_MODEL_ID,
      issuer: tencentTokenhub.ISSUER,
      apiProduct: tencentTokenhub.API_PRODUCT,
      authScheme: tencentTokenhub.AUTH_SCHEME,
      endpointProfile: tencentTokenhub.ENDPOINT_PROFILE,
      transport: 'http-whole-response',
      voiceClone: false,
      voiceDesign: false,
      voiceManagement: false,
      capabilities: {
        contentTts: true,
        realtimeConversation: false,
        referenceAudio: 'no',
        languages: 'multi',
        outputFormat: tencentTokenhub.SUPPORTED_FORMATS.join('/'),
        voiceClone: false,
        streaming: 'none',
        timestamps: 'none',
        ssml: false,
        rateControl: true,
        pitchControl: false,
        cancel: true
      },
      cloneSpec: _cloneSpecFor(TENCENT_TOKENHUB_PROVIDER_ID),
      defaults: Object.assign({}, tencentTokenhub.DEFAULT_CONFIG),
      supportedRegions: tencentTokenhub.SUPPORTED_REGIONS.slice(),
      supportedFormats: tencentTokenhub.SUPPORTED_FORMATS.slice(),
      supportedSampleRates: tencentTokenhub.SUPPORTED_SAMPLE_RATES.slice(),
      models: tencentTokenhub.MODEL_DEFS.map(function (m) {
        return { modelId: m.modelId, displayName: m.displayName, lifecycle: m.lifecycle };
      }),
      voices: _systemVoices(tencentTokenhub.VOICE_DEFS),
      parameterControls: _voiceParamControlsFor(TENCENT_TOKENHUB_PROVIDER_ID)
    };
  }

  // Qwen-only list preserved for Phase 2B compatibility.
  function listEngines() {
    return [_qwenEngine()];
  }

  // Full list used by the app IPC layer.
  function listOnlineEngines() {
    const engines = [
      _qwenEngine(),
      _minimaxEngine(),
      _geminiEngine(),
      _doubaoEngine(),
      _cosyvoiceEngine(),
      _minimaxNativeEngine(),
      _minimaxNativeCnEngine(),
      _minimaxNativeWsEngine(MINIMAX_NATIVE_WS_PROVIDER_ID, WS_GLOBAL_VARIANT, false),
      _minimaxNativeWsEngine(MINIMAX_NATIVE_CN_WS_PROVIDER_ID, WS_CN_VARIANT, true),
      _deepseekEngine(),
      _openaiGptEngine(),
      _siliconflowEngine(),
      _siliconflowGlobalEngine(),
      _zhipuGlmEngine(),
      _tencentTokenhubEngine()
    ];
    return engines.map(function (e) {
      if (!e) return e;
      const pid = e.providerId || e.id;
      const pilotCapabilityId = PILOT_CAPABILITY_BY_PROVIDER[pid] || null;
      if (!pilotCapabilityId) return e;
      const meta = PROVIDER_METADATA[pid] || {};
      const cap = aiCapabilityCatalog.getCapability(pilotCapabilityId);
      const req = (cap && cap.requirements) ? cap.requirements : {};
      return Object.assign({}, e, {
        pilotCapabilityId: pilotCapabilityId,
        issuer: e.issuer || meta.issuer || null,
        apiProduct: e.apiProduct || meta.apiProduct || null,
        authScheme: e.authScheme || meta.authScheme || null,
        endpointProfile: e.endpointProfile || meta.endpointProfile || null,
        allowedAccountTypes: Array.isArray(req.allowedAccountTypes) ? req.allowedAccountTypes.slice() : null,
        capabilityRegions: Array.isArray(req.regions) ? req.regions.slice() : null
      });
    });
  }

  // Preview/status path: metadata-only through the unified Resolver facade.
  // Never reads secret plaintext, never acquires a real lease.
  function previewProvider(providerId, record, config, legacyStatus) {
    const cap = capabilityForProvider(providerId);
    if (!cap.capabilityId) return null;
    const req = {
      capabilityId: cap.capabilityId,
      context: _resolutionContext(providerId, config),
      providerAuthScheme: (PROVIDER_METADATA[providerId] && PROVIDER_METADATA[providerId].authScheme) || undefined,
      includeLegacyStatus: true,
      legacyStatus: legacyStatus || null
    };
    if (record.credentialRefInvalid) req.credentialRefInvalid = true;
    else if (record.credentialRef) req.credentialRef = record.credentialRef;
    else if (record.credentialRefState === 'cleared') req.credentialRef = null;
    if (cap.kind === 'pilot') req.allowPilotLegacyFallback = true;
    if (cap.kind === 'legacy-compat') req.legacy = true;
    try {
      if (aiCredentials && typeof aiCredentials.preview === 'function') return aiCredentials.preview(req);
      return localResolver.preview(req);
    } catch (_e) {
      return null;
    }
  }

  async function _getProviderStatus(providerId) {
    const meta = PROVIDERS[providerId];
    if (!meta) {
      throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Unknown online provider: ' + String(providerId || ''),
        stage: 'validate',
        providerId: providerId || null
      });
    }
    const record = loadRecord(providerId);
    const config = record.config;
    const validation = meta.validate(config);
    // Metadata-only legacy status (voice-cred-meta:* only; no secret read).
    let legacyStatus = { configured: false, providerId: providerId, slot: credentials.DEFAULT_SLOT, updatedAt: null, rotatedAt: null };
    try {
      const st = await readLegacyStatusMetadata(providerId);
      legacyStatus = {
        configured: st.configured === true,
        providerId: st.providerId || providerId,
        slot: st.slot || credentials.DEFAULT_SLOT,
        updatedAt: st.updatedAt || null,
        rotatedAt: st.rotatedAt || null
      };
    } catch (_e) { legacyStatus.configured = false; }
    const cred = {
      providerId: providerId,
      slot: legacyStatus.slot,
      configured: legacyStatus.configured,
      updatedAt: legacyStatus.updatedAt,
      rotatedAt: legacyStatus.rotatedAt
    };
    let bindingMismatch = null;
    if (cred.configured) {
      if (!validation.ok) {
        bindingMismatch = 'invalid-config';
      } else {
        bindingMismatch = meta.getCredentialBindingMismatch(record.credentialBinding, validation.value);
      }
    }
    let reason = null;
    if (!cred.configured) reason = 'no-api-key';
    else if (!validation.ok) reason = 'incomplete-config';
    else if (bindingMismatch) reason = 'credential-binding-mismatch';
    const cap = capabilityForProvider(providerId);
    const resolutionContext = _resolutionContext(providerId, validation.ok ? validation.value : record.config);
    const providerMeta = PROVIDER_METADATA[providerId] || null;
    const metadataIssue = cap.kind === 'pilot' ? _providerMetadataMismatch(providerId, cap.capabilityId) : null;
    let aiCredential = null;
    let credentialSource = cap.kind === 'legacy-compat' ? 'legacy-compat' : 'unconfigured';
    let credentialRefState = record.credentialRefState || 'absent';
    let ready = false;

    if (cap.kind === 'pilot') {
      if (metadataIssue) {
        // Provider / Capability / Endpoint metadata disagreement fails closed.
        aiCredential = { ok: false, reasonCode: 'provider_metadata_mismatch', blocking: true, detail: metadataIssue };
        reason = 'provider_metadata_mismatch';
        credentialSource = (record.credentialRef || record.credentialRefInvalid) ? 'explicit-ref' : credentialSource;
        ready = false;
      } else if (record.credentialRefInvalid) {
        // Explicit but malformed/blank persisted reference: fail closed instead
        // of reporting the legacy slot as ready.
        aiCredential = { ok: false, reasonCode: 'invalid_credential_ref', blocking: true };
        reason = 'invalid_credential_ref';
        credentialSource = 'explicit-ref';
        credentialRefState = 'invalid';
        ready = false;
      } else {
        let statusRes = null;
        if (aiCredentials && typeof aiCredentials.consumerStatus === 'function') {
          const statusInput = {
            capabilityId: cap.capabilityId,
            providerAuthScheme: providerMeta ? providerMeta.authScheme : undefined,
            includeLegacyStatus: true,
            legacyStatus: legacyStatus
          };
          if (record.credentialRef) statusInput.credentialRef = record.credentialRef;
          else if (record.credentialRefState === 'cleared') statusInput.credentialRef = null;
          try {
            statusRes = aiCredentials.consumerStatus(statusInput, resolutionContext);
          } catch (_e) {
            statusRes = null;
          }
        } else {
          const pv = previewProvider(providerId, record, validation.ok ? validation.value : record.config, legacyStatus);
          if (pv) {
            statusRes = {
              ok: pv.ok === true,
              reasonCode: pv.reasonCode || null,
              blocking: pv.ok !== true,
              credentialSource: pv.credentialSource || null,
              credentialRefState: pv.credentialRefState || null,
              legacy: pv.legacy === true,
              credentialRef: pv.credentialRef || null,
              capabilityId: pv.capabilityId || cap.capabilityId,
              dimensions: {
                capability: 'available',
                credential: pv.legacy ? 'legacy' : (pv.ok ? 'active' : 'not_configured'),
                scope: pv.ok ? 'matched' : 'not_evaluated',
                verification: 'unverified'
              }
            };
          }
        }
        aiCredential = statusRes;
        if (statusRes && statusRes.credentialSource) credentialSource = statusRes.credentialSource;
        if (statusRes && statusRes.credentialRefState) credentialRefState = statusRes.credentialRefState;
        const managed = credentialSource === 'explicit-ref' || credentialSource === 'registry-binding' || credentialSource === 'auto-reuse';
        if (managed) {
          // An explicit reference or Registry binding is authoritative: the
          // legacy slot is never consulted for readiness or failure.
          if (!validation.ok) reason = 'incomplete-config';
          else if (aiCredential && aiCredential.ok && aiCredential.blocking === false) reason = null;
          else reason = (aiCredential && (aiCredential.reasonCode || aiCredential.errorCode)) || 'credential-unavailable';
          ready = !!(validation.ok && aiCredential && aiCredential.ok && aiCredential.blocking === false);
        } else {
          // Controlled legacy fallback (only when no explicit ref and no binding).
          const legacyReady = cred.configured && validation.ok && !bindingMismatch;
          if (!cred.configured) reason = 'no-api-key';
          else if (!validation.ok) reason = 'incomplete-config';
          else if (bindingMismatch) reason = 'credential-binding-mismatch';
          else reason = null;
          ready = legacyReady;
          if (statusRes && statusRes.legacy) aiCredential = statusRes;
        }
      }
    } else {
      // Formal legacy-compat whitelist (e.g. aliyun-minimax): non-Pilot, never
      // exposed as pilot, no fake Registry credential/lease.
      credentialSource = 'legacy-compat';
      if (record.credentialRefInvalid) {
        reason = 'invalid_credential_ref';
        credentialSource = 'explicit-ref';
        credentialRefState = 'invalid';
        ready = false;
      } else {
        const pv = previewProvider(providerId, record, validation.ok ? validation.value : record.config, legacyStatus);
        if (pv) {
          if (pv.credentialRefState) credentialRefState = pv.credentialRefState;
          credentialSource = pv.credentialSource || 'legacy-compat';
        }
        const managed = credentialSource === 'explicit-ref' || credentialSource === 'registry-binding' || credentialSource === 'auto-reuse';
        if (managed) {
          aiCredential = {
            ok: pv ? pv.ok === true : false,
            reasonCode: pv ? (pv.reasonCode || null) : 'credential_unavailable',
            blocking: pv ? pv.ok !== true : true,
            credentialSource: credentialSource,
            credentialRef: pv ? (pv.credentialRef || null) : null
          };
          if (!validation.ok) reason = 'incomplete-config';
          else if (pv && pv.ok === true && pv.blocking !== true) reason = null;
          else reason = (pv && (pv.reasonCode || pv.errorCode)) || 'credential-unavailable';
          ready = !!(validation.ok && pv && pv.ok === true && pv.blocking !== true);
        } else {
          const legacyReady = cred.configured && validation.ok && !bindingMismatch;
          if (!cred.configured) reason = 'no-api-key';
          else if (!validation.ok) reason = 'incomplete-config';
          else if (bindingMismatch) reason = 'credential-binding-mismatch';
          else reason = null;
          ready = legacyReady;
        }
      }
    }
    const status = {
      providerId: providerId,
      slot: cred.slot,
      configured: cred.configured,
      updatedAt: cred.updatedAt,
      rotatedAt: cred.rotatedAt,
      configValid: validation.ok,
      configErrors: validation.ok ? [] : validation.errors.map(function (e) {
        return { field: e.field, message: e.message };
      }),
      credentialBinding: record.credentialBinding ? Object.assign({}, record.credentialBinding) : null,
      bindingMatches: cred.configured ? (validation.ok && !bindingMismatch) : null,
      bindingMismatch: bindingMismatch,
      credentialSource: credentialSource,
      credentialRefState: credentialRefState,
      ready: ready,
      reason: reason,
      // 顶层验证状态：仅当凭据校验真实通过时为 verified，其余一律保留未验证/过期等状态，
      // 避免调用方把「已配置可用」误当成「已完成真实连通性验证」。
      verification: (function () {
        const raw = aiCredential && (aiCredential.verificationState ||
          (aiCredential.dimensions && aiCredential.dimensions.verification));
        const v = raw ? String(raw) : 'unverified';
        return ['verified', 'unverified', 'expired', 'invalidated', 'stale'].indexOf(v) >= 0 ? v : 'unverified';
      })()
    };
    if (cap.kind === 'pilot') {
      status.pilot = true;
      status.credentialRef = record.credentialRef ? Object.assign({}, record.credentialRef) : null;
      if (record.credentialRefInvalid) status.credentialRefInvalid = true;
      status.aiCredential = aiCredential;
    }
    return status;
  }

  async function getQwenStatus() {
    return _getProviderStatus(PROVIDER_ID);
  }

  async function getMinimaxStatus() {
    return _getProviderStatus(MINIMAX_PROVIDER_ID);
  }

  async function getProviderStatus(providerId) {
    return _getProviderStatus(providerId);
  }

  async function _getProviderConfig(providerId, statusFn) {
    const meta = PROVIDERS[providerId];
    if (!meta) {
      return {
        ok: false,
        providerId: providerId,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Unknown online provider: ' + String(providerId || ''),
          stage: 'validate',
          providerId: providerId || null
        }))
      };
    }
    const record = loadRecord(providerId);
    const status = await statusFn();
    return {
      ok: true,
      providerId: providerId,
      config: Object.assign({}, record.config),
      credentialBinding: record.credentialBinding ? Object.assign({}, record.credentialBinding) : null,
      status: status
    };
  }

  async function getQwenConfig() {
    return _getProviderConfig(PROVIDER_ID, getQwenStatus);
  }

  async function getMinimaxConfig() {
    return _getProviderConfig(MINIMAX_PROVIDER_ID, getMinimaxStatus);
  }

  async function getProviderConfig(providerId) {
    if (!PROVIDERS[providerId]) {
      return _getProviderConfig(providerId, async function () { return null; });
    }
    return _getProviderConfig(providerId, async function () {
      return _getProviderStatus(providerId);
    });
  }

  async function _saveProvider(providerId, input, statusFn) {
    const meta = PROVIDERS[providerId];
    const inp = _isPlainObject(input) ? input : {};
    let configInput;
    let apiKeyProvided = false;
    let apiKey = null;
    let credentialRefProvided = false;
    let credentialRefForPersist;
    if (_isPlainObject(inp.config)) {
      configInput = Object.assign({}, inp.config);
      if (Object.prototype.hasOwnProperty.call(inp, 'apiKey')) apiKeyProvided = true;
      apiKey = inp.apiKey;
      if (Object.prototype.hasOwnProperty.call(inp, 'credentialRef')) {
        credentialRefProvided = true;
        credentialRefForPersist = inp.credentialRef;
      } else if (Object.prototype.hasOwnProperty.call(configInput, 'credentialRef')) {
        credentialRefProvided = true;
        credentialRefForPersist = configInput.credentialRef;
        delete configInput.credentialRef;
      }
    } else {
      configInput = Object.assign({}, inp);
      if (Object.prototype.hasOwnProperty.call(configInput, 'apiKey')) {
        apiKeyProvided = true;
        apiKey = configInput.apiKey;
        delete configInput.apiKey;
      }
      if (Object.prototype.hasOwnProperty.call(configInput, 'credentialRef')) {
        credentialRefProvided = true;
        credentialRefForPersist = configInput.credentialRef;
        delete configInput.credentialRef;
      }
    }
    if (credentialRefProvided && credentialRefForPersist !== null && credentialRefForPersist !== undefined) {
      const normalizedRef = _normalizeCredentialRef(credentialRefForPersist);
      if (!normalizedRef) {
        return {
          ok: false,
          providerId: providerId,
          reasonCode: 'invalid_credential_ref',
          errorCode: 'invalid_credential_ref',
          error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: meta.label + ' credential reference is invalid',
            stage: 'credentials',
            providerId: providerId,
            providerCode: 'invalid_credential_ref'
          }))
        };
      }
      credentialRefForPersist = normalizedRef;
    } else if (credentialRefProvided && credentialRefForPersist === null) {
      credentialRefForPersist = null;
    }
    if (PILOT_CAPABILITY_BY_PROVIDER[providerId] && aiCredentials && apiKeyProvided && apiKey !== undefined && apiKey !== null && apiKey !== '') {
      const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Pilot provider API keys must be submitted through the dedicated AI credential secure input',
        stage: 'credentials',
        providerId: providerId,
        providerCode: 'secure_input_required'
      });
      return { ok: false, reasonCode: 'secure_input_required', error: toVoiceErrorJSON(err) };
    }
    let validated;
    try {
      // assert rejects any secret field placed inside config.
      validated = meta.assert(configInput);
    } catch (e) {
      const safe = toVoiceErrorJSON(e);
      return {
        ok: false,
        error: safe,
        errors: e && e.errors ? e.errors : []
      };
    }
    let newKey = null;
    if (apiKeyProvided && apiKey !== undefined && apiKey !== null && apiKey !== '') {
      if (typeof apiKey !== 'string') {
        return {
          ok: false,
          error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: meta.label + ' API Key must be a string',
            stage: 'credentials',
            providerId: providerId
          }))
        };
      }
      const trimmed = apiKey.trim();
      const hasControlChar = Array.from(trimmed).some(function (ch) {
        const code = ch.charCodeAt(0);
        return code < 0x20 || code === 0x7f;
      });
      if (!trimmed || trimmed.length > 4096 || /\s/.test(trimmed) || hasControlChar) {
        return {
          ok: false,
          error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
            message: meta.label + ' API Key format is invalid',
            stage: 'credentials',
            providerId: providerId
          }))
        };
      }
      newKey = trimmed;
    }
    const existing = loadRecord(providerId);
    let binding = existing.credentialBinding;
    let heldLock = null;
    if (newKey && !credentialStoreSelfLocks) {
      try {
        heldLock = await acquireLegacyLockFor(providerId);
      } catch (_e) {
        heldLock = { ok: false, reasonCode: 'legacy_lock_unavailable' };
      }
      if (!heldLock || !heldLock.ok) {
        const lockReason = (heldLock && heldLock.reasonCode) || 'legacy_lock_unavailable';
        return {
          ok: false,
          providerCode: lockReason,
          error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
            message: 'Failed to lock ' + meta.label + ' legacy credential slot',
            stage: 'credentials',
            providerId: providerId,
            providerCode: lockReason
          }))
        };
      }
    }
    try {
      if (newKey) {
        try {
          await credentialStore.setApiKey(providerId, newKey);
        } catch (e) {
          const safe = toVoiceErrorJSON(isVoiceError(e) ? e : createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
            message: 'Failed to store ' + meta.label + ' API Key',
            stage: 'credentials',
            providerId: providerId
          }));
          return { ok: false, providerCode: safe.providerCode || null, error: safe };
        }
        binding = {
          workspaceId: validated.workspaceId || '',
          region: validated.region,
          updatedAt: new Date(now()).toISOString()
        };
      }
      try {
        persistRecord(providerId, validated, binding, credentialRefProvided ? credentialRefForPersist : undefined);
      } catch (_e) {
        return {
          ok: false,
          providerId: providerId,
          reasonCode: 'config_persist_failed',
          errorCode: 'config_persist_failed',
          error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
            message: 'Failed to persist ' + meta.label + ' online configuration',
            stage: 'credentials',
            providerId: providerId,
            providerCode: 'config_persist_failed'
          }))
        };
      }
    } finally {
      if (heldLock && heldLock.ok && typeof heldLock.release === 'function') {
        try { await heldLock.release(); } catch (_e) { /* release failure must not mask result */ }
      }
    }
    const status = await statusFn();
    const persistedRecord = loadRecord(providerId);
    return {
      ok: true,
      providerId: providerId,
      config: Object.assign({}, validated),
      credentialBinding: binding ? Object.assign({}, binding) : null,
      credentialRef: persistedRecord.credentialRef ? Object.assign({}, persistedRecord.credentialRef) : null,
      status: status
    };
  }

  async function saveQwen(input) {
    return _saveProvider(PROVIDER_ID, input, getQwenStatus);
  }

  async function saveMinimax(input) {
    return _saveProvider(MINIMAX_PROVIDER_ID, input, getMinimaxStatus);
  }

  async function saveProvider(providerId, input) {
    if (!PROVIDERS[providerId]) {
      return {
        ok: false,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Unknown online provider: ' + String(providerId || ''),
          stage: 'validate',
          providerId: providerId || null
        }))
      };
    }
    return _saveProvider(providerId, input, async function () {
      return _getProviderStatus(providerId);
    });
  }

  async function _clearProviderKey(providerId, statusFn) {
    const meta = PROVIDERS[providerId];
    if (!meta) {
      return {
        ok: false,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Unknown online provider: ' + String(providerId || ''),
          stage: 'validate',
          providerId: providerId || null
        }))
      };
    }
    let heldLock = null;
    if (!credentialStoreSelfLocks) {
      try {
        heldLock = await acquireLegacyLockFor(providerId);
      } catch (_e) {
        heldLock = { ok: false, reasonCode: 'legacy_lock_unavailable' };
      }
      if (!heldLock || !heldLock.ok) {
        const lockReason = (heldLock && heldLock.reasonCode) || 'legacy_lock_unavailable';
        return {
          ok: false,
          providerCode: lockReason,
          error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
            message: 'Failed to lock ' + meta.label + ' legacy credential slot',
            stage: 'credentials',
            providerId: providerId,
            providerCode: lockReason
          }))
        };
      }
    }
    try {
      try {
        await credentialStore.deleteAll(providerId);
      } catch (e) {
        // Deletion errors are surfaced as unavailable; preserve a lock failure
        // reasonCode (e.g. legacy_lock_timeout) for safe fail-closed callers.
        const safe = toVoiceErrorJSON(isVoiceError(e) ? e : createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
          message: 'Failed to clear ' + meta.label + ' API Key',
          stage: 'credentials',
          providerId: providerId
        }));
        return { ok: false, providerCode: safe.providerCode || null, error: safe };
      }
      const record = loadRecord(providerId);
      persistRecord(providerId, record.config, null);
    } finally {
      if (heldLock && heldLock.ok && typeof heldLock.release === 'function') {
        try { await heldLock.release(); } catch (_e) { /* release failure must not mask result */ }
      }
    }
    const status = await statusFn();
    return {
      ok: true,
      providerId: providerId,
      credentialBinding: null,
      status: status
    };
  }

  async function clearQwenKey() {
    return _clearProviderKey(PROVIDER_ID, getQwenStatus);
  }

  async function clearMinimaxKey() {
    return _clearProviderKey(MINIMAX_PROVIDER_ID, getMinimaxStatus);
  }

  async function clearProviderKey(providerId) {
    if (!PROVIDERS[providerId]) return _clearProviderKey(providerId, async function () { return null; });
    return _clearProviderKey(providerId, async function () {
      return _getProviderStatus(providerId);
    });
  }

  // ---- Voice listing / cloning / deletion ----------------------------------

  function listProviderVoices(providerId) {
    if (!PROVIDERS[providerId]) {
      return {
        ok: false,
        providerId: providerId,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Unknown online provider: ' + String(providerId || ''),
          stage: 'validate',
          providerId: providerId || null
        }))
      };
    }
    const engine = listOnlineEngines().find(function (e) { return e.id === providerId; });
    return {
      ok: true,
      providerId: providerId,
      voices: engine ? engine.voices : []
    };
  }

  function _readCloneAudio(input) {
    if (Buffer.isBuffer(input.audioBuffer)) {
      return { buffer: input.audioBuffer, fileName: typeof input.fileName === 'string' ? input.fileName : undefined };
    }
    if (typeof input.audioFilePath === 'string' && input.audioFilePath.trim()) {
      const filePath = input.audioFilePath.trim();
      let stat;
      try {
        stat = fs.statSync(filePath);
      } catch (_e) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Reference audio file is not readable',
          stage: 'validate', providerId: MINIMAX_NATIVE_PROVIDER_ID,
          providerCode: 'clone-audio-unreadable'
        });
      }
      if (!stat.isFile()) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Reference audio path is not a file',
          stage: 'validate', providerId: MINIMAX_NATIVE_PROVIDER_ID,
          providerCode: 'clone-audio-unreadable'
        });
      }
      if (stat.size > minimaxNative.MAX_CLONE_BYTES) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Reference audio exceeds the 20 MB clone limit',
          stage: 'validate', providerId: MINIMAX_NATIVE_PROVIDER_ID,
          providerCode: 'invalid-clone-audio'
        });
      }
      let buf;
      try {
        buf = fs.readFileSync(filePath);
      } catch (_e) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Reference audio file could not be read',
          stage: 'validate', providerId: MINIMAX_NATIVE_PROVIDER_ID,
          providerCode: 'clone-audio-unreadable'
        });
      }
      return {
        buffer: buf,
        fileName: typeof input.fileName === 'string' && input.fileName.trim()
          ? input.fileName.trim() : path.basename(filePath)
      };
    }
    if (typeof input.audioBase64 === 'string' && input.audioBase64.trim()) {
      const cleaned = input.audioBase64.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Reference audio base64 is invalid',
          stage: 'validate', providerId: MINIMAX_NATIVE_PROVIDER_ID,
          providerCode: 'invalid-clone-audio'
        });
      }
      return { buffer: Buffer.from(cleaned, 'base64'), fileName: typeof input.fileName === 'string' ? input.fileName : undefined };
    }
    throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
      message: 'Reference audio is required for voice cloning',
      stage: 'validate', providerId: MINIMAX_NATIVE_PROVIDER_ID,
      providerCode: 'clone-audio-missing'
    });
  }

  async function cloneProviderVoice(providerId, input) {
    const meta = PROVIDERS[providerId];
    if (!meta) {
      return {
        ok: false,
        providerId: providerId,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Unknown online provider: ' + String(providerId || ''),
          stage: 'validate',
          providerId: providerId || null
        }))
      };
    }
    if (meta.supportsClone !== true) {
      return {
        ok: false,
        providerId: providerId,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
          message: meta.label + ' 暂不支持声音克隆',
          stage: 'validate',
          providerId: providerId,
          providerCode: 'voice-clone-unsupported'
        }))
      };
    }
    const inp = _isPlainObject(input) ? input : {};
    try {
      if (inp.consent !== true) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Voice cloning requires explicit consent/authorization confirmation',
          stage: 'validate',
          providerId: providerId,
          providerCode: 'clone-consent-required'
        });
      }
      const audio = _readCloneAudio(inp);
      const record = loadRecord(providerId);
      let config;
      try {
        config = _mergeConfigOverride(providerId, record.config, inp.config);
      } catch (e) {
        throw isVoiceError(e) ? e : createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Invalid ' + meta.label + ' provider configuration',
          stage: 'validate', providerId: providerId
        });
      }
      // Voice cloning shares the same Resolver credential entrance as content
      // synthesis; explicit refs fail closed and legacy slots stay bounded.
      let cloneResolved;
      try {
        cloneResolved = await resolveProviderCredential(providerId, record, config, 'voice-online-clone');
      } catch (_e) {
        cloneResolved = { ok: false, reasonCode: 'credential_resolution_failed' };
      }
      if (!cloneResolved || !cloneResolved.ok) {
        throw _resolutionError(providerId, meta, cloneResolved);
      }
      let requestedTimeoutMs = typeof inp.timeoutMs === 'number' && inp.timeoutMs > 0 ? inp.timeoutMs : timeoutMs;
      if (cloneResolved.legacy !== true) {
        requestedTimeoutMs = computeLeaseBoundedTimeoutMs(cloneResolved.lease, requestedTimeoutMs);
        if (!(typeof requestedTimeoutMs === 'number' && requestedTimeoutMs > 0)) {
          if (typeof cloneResolved.release === 'function') {
            try { await cloneResolved.release(); } catch (_e) {}
          }
          cloneResolved = null;
          throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
            message: meta.label + ' AI credential lease budget is exhausted',
            stage: 'credentials',
            providerId: providerId,
            providerCode: 'lease_budget_exhausted'
          });
        }
      }
      const cloneSecret = cloneResolved.secretValue;
      const cloneAdapterStore = {
        getApiKey: async function (pid) {
          return pid === providerId ? cloneSecret : null;
        },
        getStatus: async function () {
          return { providerId: providerId, slot: credentials.DEFAULT_SLOT, configured: true, updatedAt: null, rotatedAt: null };
        }
      };
      let cloneBinding = record.credentialBinding;
      if (cloneResolved.legacy !== true && SCOPED_PROVIDER_METADATA[providerId]) {
        const cloneCtx = _resolutionContext(providerId, config);
        cloneBinding = {
          workspaceId: cloneCtx.workspaceId || '',
          region: cloneCtx.region || ''
        };
      }
      const controller = new AbortController();
      let result;
      try {
        result = await minimaxNative.cloneVoice({
          credentialStore: cloneAdapterStore,
          httpClient: httpClient,
          binding: cloneBinding,
          config: config,
          audioBuffer: audio.buffer,
          fileName: audio.fileName,
          consent: true,
          voiceId: typeof inp.voiceId === 'string' && inp.voiceId.trim() ? inp.voiceId.trim() : undefined,
          displayName: typeof inp.displayName === 'string' ? inp.displayName : undefined,
          signal: controller.signal,
          timeoutMs: requestedTimeoutMs
        });
      } finally {
        if (cloneResolved && typeof cloneResolved.release === 'function') {
          try { await cloneResolved.release(); } catch (_e) { /* release must not mask clone result */ }
          cloneResolved = null;
        }
      }
      let voiceId = result.voiceId;
      if (catalog.getVoice(providerId, voiceId)) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Voice ID already exists: ' + voiceId,
          stage: 'validate', providerId: providerId, providerCode: 'voice-id-duplicate'
        });
      }
      const displayName = typeof inp.displayName === 'string' && inp.displayName.trim()
        ? inp.displayName.trim().slice(0, 80)
        : ('克隆音色 ' + voiceId);
      const entry = {
        voiceId: voiceId,
        displayName: displayName,
        modelIds: minimaxNative.MODEL_IDS.slice(),
        region: config.region,
        createdAt: new Date(now()).toISOString()
      };
      const registered = _registerClonedVoiceEntry(providerId, entry);
      if (!registered) {
        throw createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
          message: 'Failed to register cloned voice in local catalog',
          stage: 'response', providerId: providerId, providerCode: 'voice-register-failed'
        });
      }
      const stored = readStoredVoices();
      const list = Array.isArray(stored[providerId]) ? stored[providerId].slice() : [];
      list.push(entry);
      stored[providerId] = list;
      persistStoredVoices(stored);
      return {
        ok: true,
        providerId: providerId,
        voice: {
          voiceId: voiceId,
          displayName: displayName,
          source: 'cloned',
          externalVoiceId: voiceId,
          language: '',
          description: '用户克隆音色（供应商 Voice ID）'
        },
        voices: listProviderVoices(providerId).voices
      };
    } catch (e) {
      const safe = _safeErrorResult(isVoiceError(e) ? e : createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
        message: meta.label + ' voice clone failed',
        stage: 'request', providerId: providerId
      }), providerId);
      return { ok: false, providerId: providerId, error: safe };
    }
  }

  function deleteProviderVoice(providerId, voiceId) {
    if (!PROVIDERS[providerId]) {
      return {
        ok: false,
        providerId: providerId,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Unknown online provider: ' + String(providerId || ''),
          stage: 'validate', providerId: providerId || null
        }))
      };
    }
    if (typeof voiceId !== 'string' || !VOICE_ID_RE.test(voiceId)) {
      return {
        ok: false,
        providerId: providerId,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Invalid voice ID',
          stage: 'validate', providerId: providerId
        }))
      };
    }
    const existing = catalog.getVoice(providerId, voiceId);
    if (!existing) {
      return {
        ok: false,
        providerId: providerId,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Voice is not registered: ' + voiceId,
          stage: 'validate', providerId: providerId
        }))
      };
    }
    if (existing.source !== 'cloned') {
      return {
        ok: false,
        providerId: providerId,
        error: toVoiceErrorJSON(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Only cloned voices can be removed locally',
          stage: 'validate', providerId: providerId, providerCode: 'voice-not-cloned'
        }))
      };
    }
    catalog.unregisterVoice(providerId, voiceId);
    const stored = readStoredVoices();
    const list = Array.isArray(stored[providerId]) ? stored[providerId] : [];
    stored[providerId] = list.filter(function (v) { return v && v.voiceId !== voiceId; });
    persistStoredVoices(stored);
    return {
      ok: true,
      providerId: providerId,
      removedVoiceId: voiceId,
      voices: listProviderVoices(providerId).voices
    };
  }

  function cancelRun(runId) {
    if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
      return { ok: true, cancelled: false, activeCount: 0 };
    }
    pruneCancelledRuns();
    cancelledRuns.set(runId, now());
    pruneCancelledRuns();
    const set = activeRuns.get(runId);
    let activeCount = 0;
    if (set) {
      for (const entry of set) {
        activeCount++;
        try { entry.controller.abort(); } catch (_e) { /* ignore */ }
      }
    }
    return { ok: true, cancelled: true, activeCount: activeCount, runId: runId };
  }

  function _cancelledResult(runId, providerId) {
    const err = createVoiceError(VOICE_ERROR_CODES.CANCELLED, {
      stage: 'request',
      providerId: providerId || PROVIDER_ID
    });
    const out = _safeErrorResult(err, providerId || PROVIDER_ID);
    out.runId = runId || null;
    return out;
  }

  function _mergeConfigOverride(providerId, storedConfig, override) {
    const meta = PROVIDERS[providerId];
    if (!_isPlainObject(override) || Object.keys(override).length === 0) return Object.assign({}, storedConfig);
    // Secret fields are rejected before validation / any network call.
    for (const key of Object.keys(override)) {
      if (meta.isSecretFieldName(key)) {
        throw createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
          message: 'Credentials must not be passed in provider configuration',
          stage: 'validate',
          providerId: providerId,
          providerCode: 'secret-in-config'
        });
      }
    }
    const merged = Object.assign({}, storedConfig, override);
    const res = meta.validate(merged);
    if (!res.ok) {
      const err = createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Invalid ' + meta.label + ' provider configuration: ' + res.errors.map(function (e) {
          return e.field + ' ' + e.message;
        }).join('; '),
        stage: 'validate',
        providerId: providerId,
        providerCode: 'invalid-config'
      });
      err.errors = res.errors;
      throw err;
    }
    return res.value;
  }

  function _languageIdFromPayload(pl, text) {
    if (typeof pl.languageId === 'string' && LANGUAGE_ID_RE.test(pl.languageId)) return pl.languageId;
    return null;
  }

  function _buildRequest(providerId, config, text, pl) {
    if (providerId === MINIMAX_PROVIDER_ID) {
      const req = {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        rate: config.speed,
        pitch: config.pitch,
        volume: config.vol,
        ssml: false
      };
      if (typeof pl.languageId === 'string' && LANGUAGE_ID_RE.test(pl.languageId)) {
        req.language = pl.languageId;
      } else {
        req.language = detectLegacyLanguageId(text);
      }
      return req;
    }
    if (providerId === MINIMAX_NATIVE_PROVIDER_ID ||
      providerId === MINIMAX_NATIVE_CN_PROVIDER_ID ||
      providerId === MINIMAX_NATIVE_WS_PROVIDER_ID ||
      providerId === MINIMAX_NATIVE_CN_WS_PROVIDER_ID) {
      const languageMapper = providerId === MINIMAX_NATIVE_PROVIDER_ID
        ? minimaxNative.mapLanguageToBoost
        : (providerId === MINIMAX_NATIVE_CN_PROVIDER_ID
          ? minimaxNativeCn.mapLanguageToBoost
          : minimaxNativeWs.mapLanguageToBoost);
      const req = {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        rate: config.speed,
        pitch: config.pitch,
        volume: config.vol,
        ssml: false
      };
      const lang = _languageIdFromPayload(pl, text);
      if (lang) {
        const boost = languageMapper(lang);
        if (boost) req.language = boost;
      }
      return req;
    }
    if (providerId === GEMINI_PROVIDER_ID) {
      const req = {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        ssml: false
      };
      if (config.instruction) req.instruction = config.instruction;
      return req;
    }
    if (providerId === DEEPSEEK_PROVIDER_ID) {
      return {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        ssml: false
      };
    }
    if (providerId === OPENAI_GPT_PROVIDER_ID) {
      const req = {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        rate: config.speed,
        ssml: false
      };
      if (config.instruction) req.instruction = config.instruction;
      return req;
    }
    if (providerId === SILICONFLOW_PROVIDER_ID || providerId === SILICONFLOW_GLOBAL_PROVIDER_ID) {
      return {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        rate: config.speed,
        ssml: false
      };
    }
    if (providerId === ZHIPU_GLM_PROVIDER_ID) {
      return {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        rate: config.speed,
        volume: config.volume,
        ssml: false
      };
    }
    if (providerId === TENCENT_TOKENHUB_PROVIDER_ID) {
      return {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        rate: config.speed,
        volume: config.volume,
        ssml: false
      };
    }
    if (providerId === DOUBAO_PROVIDER_ID) {
      const req = {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        rate: config.speed,
        pitch: config.pitch,
        volume: config.volume,
        ssml: false
      };
      if (config.instruction) req.instruction = config.instruction;
      const lang = _languageIdFromPayload(pl, text);
      if (lang) req.language = lang;
      return req;
    }
    if (providerId === COSYVOICE_PROVIDER_ID) {
      const req = {
        workflow: contracts.WORKFLOW.CONTENT_TTS,
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId,
        text: text,
        format: config.format,
        sampleRate: config.sampleRate,
        rate: config.rate,
        pitch: config.pitch,
        volume: config.volume,
        ssml: config.enableSsml === true
      };
      if (config.instruction) req.instruction = config.instruction;
      return req;
    }
    // Qwen (Phase 2B behavior preserved).
    const req = {
      workflow: contracts.WORKFLOW.CONTENT_TTS,
      providerId: providerId,
      modelId: config.modelId,
      voiceId: config.voiceId,
      text: text,
      format: config.format,
      sampleRate: config.sampleRate,
      rate: config.rate,
      pitch: config.pitch,
      volume: config.volume,
      ssml: config.enableSsml === true
    };
    if (config.instruction) req.instruction = config.instruction;
    if (typeof pl.languageId === 'string' && LANGUAGE_ID_RE.test(pl.languageId)) {
      req.language = pl.languageId;
    }
    return req;
  }

  async function resolveProviderCredential(providerId, record, config, requestKind) {
    const cap = capabilityForProvider(providerId);
    if (!cap.capabilityId) return { ok: false, reasonCode: 'capability_not_found' };
    const req = {
      capabilityId: cap.capabilityId,
      context: _resolutionContext(providerId, config),
      providerAuthScheme: (PROVIDER_METADATA[providerId] && PROVIDER_METADATA[providerId].authScheme) ? PROVIDER_METADATA[providerId].authScheme : undefined,
      requestKind: requestKind || 'voice-online-synthesize',
      // The TTS-owned legacy source is supplied explicitly so Resolver reads
      // the same credential store the TTS service owns (and never directly).
      legacyReader: legacySource,
      legacyProviderId: providerId,
      legacyLockTimeoutMs: legacyLockTimeoutMs
    };
    if (record.credentialRefInvalid) req.credentialRefInvalid = true;
    else if (record.credentialRef) req.credentialRef = record.credentialRef;
    else if (record.credentialRefState === 'cleared') req.credentialRef = null;
    if (cap.kind === 'pilot') req.allowPilotLegacyFallback = true;
    if (cap.kind === 'legacy-compat') req.legacy = true;
    try {
      if (aiCredentials && typeof aiCredentials.resolveForUse === 'function') {
        return await aiCredentials.resolveForUse(req);
      }
      return await localResolver.resolveForUse(req);
    } catch (_e) {
      return { ok: false, reasonCode: 'credential_resolution_failed' };
    }
  }

  function _resolutionError(providerId, meta, resolved) {
    const rc = (resolved && (resolved.reasonCode || resolved.errorCode)) || 'credential_unavailable';
    if (resolved && resolved.legacy === true && rc === 'legacy_secret_missing') {
      return createVoiceError(VOICE_ERROR_CODES.AUTH_REQUIRED, {
        message: meta.label + ' API Key is not configured',
        stage: 'credentials',
        providerId: providerId,
        providerCode: 'api-key-missing'
      });
    }
    return createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
      message: meta.label + ' AI credential is not usable',
      stage: 'credentials',
      providerId: providerId,
      providerCode: rc
    });
  }

  async function generateLegacy(input) {
    const inp = _isPlainObject(input) ? input : {};
    const engineId = inp.engineId;
    const pl = _isPlainObject(inp.payload) ? inp.payload : {};
    const runId = typeof pl.runId === 'string' && RUN_ID_RE.test(pl.runId) ? pl.runId : null;
    const providerId = (typeof engineId === 'string' && PROVIDERS[engineId]) ? engineId : null;
    if (!providerId) {
      return _safeErrorResult(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Unknown online engine: ' + String(engineId || ''),
        stage: 'validate',
        providerId: PROVIDER_ID
      }), PROVIDER_ID);
    }
    const meta = PROVIDERS[providerId];
    if (runId) {
      pruneCancelledRuns();
      if (cancelledRuns.has(runId)) return _cancelledResult(runId, providerId);
    }
    if (typeof pl.text !== 'string' || pl.text.trim() === '') {
      return _safeErrorResult(createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Subtitle text is empty',
        stage: 'validate',
        providerId: providerId
      }), providerId);
    }

    let config;
    let binding;
    let record;
    try {
      record = loadRecord(providerId);
      binding = record.credentialBinding;
      config = _mergeConfigOverride(providerId, record.config, inp.config);
    } catch (e) {
      return _safeErrorResult(isVoiceError(e) ? e : createVoiceError(VOICE_ERROR_CODES.INVALID_REQUEST, {
        message: 'Invalid ' + meta.label + ' provider configuration',
        stage: 'validate',
        providerId: providerId
      }), providerId);
    }

    const cap = capabilityForProvider(providerId);
    const resolutionContext = _resolutionContext(providerId, config);
    if (cap.kind === 'pilot') {
      const metadataIssue = _providerMetadataMismatch(providerId, cap.capabilityId);
      if (metadataIssue) {
        return _safeErrorResult(createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
          message: meta.label + ' provider metadata does not match capability metadata',
          stage: 'credentials',
          providerId: providerId,
          providerCode: 'provider_metadata_mismatch'
        }), providerId);
      }
    }
    if (record.credentialRefInvalid) {
      return _safeErrorResult(createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
        message: meta.label + ' explicit credential reference is invalid',
        stage: 'credentials',
        providerId: providerId,
        providerCode: 'invalid_credential_ref'
      }), providerId);
    }

    // Unique trusted credential entrance: all managed / legacy decisions go
    // through Resolver; business code never calls credentialStore.getApiKey.
    let resolved;
    try {
      resolved = await resolveProviderCredential(providerId, record, config, 'voice-online-synthesize');
    } catch (_e) {
      resolved = { ok: false, reasonCode: 'credential_resolution_failed' };
    }
    if (!resolved || !resolved.ok) {
      return _safeErrorResult(_resolutionError(providerId, meta, resolved), providerId);
    }
    let aiResolution = resolved;
    let effectiveTimeoutMs = timeoutMs;
    const resolvedSecret = resolved.secretValue;
    if (resolved.legacy !== true) {
      // P2-1: bound every protected provider request inside the remaining
      // lease budget with a safety reserve. An invalid or exhausted lease
      // fails closed before any request is sent.
      effectiveTimeoutMs = computeLeaseBoundedTimeoutMs(resolved.lease, timeoutMs);
      if (!(typeof effectiveTimeoutMs === 'number' && effectiveTimeoutMs > 0)) {
        if (aiResolution && typeof aiResolution.release === 'function') {
          try { await aiResolution.release(); } catch (_e) {}
        }
        aiResolution = null;
        return _safeErrorResult(createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
          message: meta.label + ' AI credential lease budget is exhausted',
          stage: 'credentials',
          providerId: providerId,
          providerCode: 'lease_budget_exhausted'
        }), providerId);
      }
      // Policy already verified the registry credential's Region/Workspace scope
      // against this exact resolution context. For Aliyun Region/Workspace
      // scoped providers, provide the provider's legacy binding check with the
      // matching non-secret binding derived from that verified context (never
      // from a legacy slot binding). Other pilots keep their existing binding.
      if (SCOPED_PROVIDER_METADATA[providerId]) {
        binding = {
          workspaceId: resolutionContext.workspaceId || '',
          region: resolutionContext.region || ''
        };
      }
    }
    // Adapter receives a controlled credential view backed by the Resolver's
    // in-memory result; it never receives the raw legacy credential store.
    const adapterCredentialStore = {
      getApiKey: async function (pid) {
        return pid === providerId ? resolvedSecret : null;
      },
      getStatus: async function () {
        return { providerId: providerId, slot: credentials.DEFAULT_SLOT, configured: true, updatedAt: null, rotatedAt: null };
      }
    };

    const controller = new AbortController();
    let runEntry = null;
    if (runId) {
      let set = activeRuns.get(runId);
      if (!set) { set = new Set(); activeRuns.set(runId, set); }
      runEntry = { controller: controller };
      set.add(runEntry);
    }

    try {
      // Catalog enforces registered provider/model/voice and capability resolution.
      catalog.resolveConfig({
        providerId: providerId,
        modelId: config.modelId,
        voiceId: config.voiceId
      });

      const req = _buildRequest(providerId, config, pl.text, pl);
      const adapter = catalog.createContentAdapter(providerId, {
        credentialStore: adapterCredentialStore,
        httpClient: httpClient,
        webSocketFactory: webSocketFactory,
        binding: binding,
        config: config,
        timeoutMs: effectiveTimeoutMs
      });
      const result = await adapter.synthesize(req, { signal: controller.signal, timeoutMs: effectiveTimeoutMs });

      // Persist immediately into AudioResultStore; provider never returns temp URLs.
      const stored = audioStore.storeVoiceAudioResult(result);
      const buf = Buffer.isBuffer(result.audio.buffer) ? result.audio.buffer : audioStore.readBuffer(stored.audioRef);
      const durationMs = typeof result.audio.durationMs === 'number' && result.audio.durationMs > 0
        ? result.audio.durationMs
        : ((stored.metadata && stored.metadata.durationMs) || 0);
      const durationSec = durationMs > 0 ? Math.round((durationMs / 1000) * 1000) / 1000 : 0;
      const out = {
        ok: true,
        engineId: providerId,
        providerId: providerId,
        modelId: result.modelId,
        voiceId: result.voiceId,
        mime: result.audio.mime,
        format: result.audio.format,
        durationSec: durationSec,
        audioBase64: buf.toString('base64'),
        audioBytes: buf.length,
        sentTextLength: pl.text.length,
        languageId: detectLegacyLanguageId(pl.text),
        refMime: '',
        refExt: '',
        refSampleRate: 0,
        refChannels: 0,
        audioRef: stored.audioRef,
        audioStorage: stored.storage,
        audioMetadata: stored.metadata,
        usage: result.usage || {},
        requestId: result.providerRequestId || null
      };
      if (result.providerMeta && (result.providerMeta.traceId || result.providerMeta.minimaxTraceId)) {
        out.traceId = result.providerMeta.traceId || result.providerMeta.minimaxTraceId || null;
      }
      return out;
    } catch (e) {
      let err = e;
      if (!isVoiceError(err)) {
        err = createVoiceError(VOICE_ERROR_CODES.PROTOCOL_ERROR, {
          message: meta.label + ' synthesis failed',
          stage: 'request',
          providerId: providerId
        });
      }
      if (controller.signal.aborted) {
        return _cancelledResult(runId, providerId);
      }
      const out = _safeErrorResult(err, providerId);
      out.runId = runId || null;
      return out;
    } finally {
      if (aiResolution && typeof aiResolution.release === 'function') {
        try { await aiResolution.release(); } catch (_e) {}
        aiResolution = null;
      }
      if (runId && runEntry) {
        const set = activeRuns.get(runId);
        if (set) {
          set.delete(runEntry);
          if (set.size === 0) activeRuns.delete(runId);
        }
      }
    }
  }

  return {
    providerId: PROVIDER_ID,
    minimaxProviderId: MINIMAX_PROVIDER_ID,
    minimaxNativeProviderId: MINIMAX_NATIVE_PROVIDER_ID,
    configPath: configPath,
    voicesPath: voicesPath,
    audioStore: audioStore,
    listEngines: listEngines,
    listOnlineEngines: listOnlineEngines,
    getQwenStatus: getQwenStatus,
    getQwenConfig: getQwenConfig,
    saveQwen: saveQwen,
    clearQwenKey: clearQwenKey,
    getMinimaxStatus: getMinimaxStatus,
    getMinimaxConfig: getMinimaxConfig,
    saveMinimax: saveMinimax,
    clearMinimaxKey: clearMinimaxKey,
    getProviderStatus: getProviderStatus,
    getProviderConfig: getProviderConfig,
    saveProvider: saveProvider,
    clearProviderKey: clearProviderKey,
    listProviderVoices: listProviderVoices,
    cloneProviderVoice: cloneProviderVoice,
    deleteProviderVoice: deleteProviderVoice,
    cancelRun: cancelRun,
    generateLegacy: generateLegacy,
    setCredentialRef: setCredentialRef,
    getStoredCredentialRef: getStoredCredentialRef,
    getProviderCapabilityInfo: getProviderCapabilityInfo,
    resolveSaveContext: resolveSaveContext
  };
}

module.exports = {
  CONFIG_FILE_NAME: CONFIG_FILE_NAME,
  VOICES_FILE_NAME: VOICES_FILE_NAME,
  PROVIDER_ID: PROVIDER_ID,
  MINIMAX_PROVIDER_ID: MINIMAX_PROVIDER_ID,
  GEMINI_PROVIDER_ID: GEMINI_PROVIDER_ID,
  DOUBAO_PROVIDER_ID: DOUBAO_PROVIDER_ID,
  COSYVOICE_PROVIDER_ID: COSYVOICE_PROVIDER_ID,
  MINIMAX_NATIVE_PROVIDER_ID: MINIMAX_NATIVE_PROVIDER_ID,
  MINIMAX_NATIVE_CN_PROVIDER_ID: MINIMAX_NATIVE_CN_PROVIDER_ID,
  MINIMAX_NATIVE_WS_PROVIDER_ID: MINIMAX_NATIVE_WS_PROVIDER_ID,
  MINIMAX_NATIVE_CN_WS_PROVIDER_ID: MINIMAX_NATIVE_CN_WS_PROVIDER_ID,
  DEEPSEEK_PROVIDER_ID: DEEPSEEK_PROVIDER_ID,
  OPENAI_GPT_PROVIDER_ID: OPENAI_GPT_PROVIDER_ID,
  SILICONFLOW_PROVIDER_ID: SILICONFLOW_PROVIDER_ID,
  SILICONFLOW_GLOBAL_PROVIDER_ID: SILICONFLOW_GLOBAL_PROVIDER_ID,
  ZHIPU_GLM_PROVIDER_ID: ZHIPU_GLM_PROVIDER_ID,
  TENCENT_TOKENHUB_PROVIDER_ID: TENCENT_TOKENHUB_PROVIDER_ID,
  ONLINE_PROVIDER_IDS: ONLINE_PROVIDER_IDS,
  detectLegacyLanguageId: detectLegacyLanguageId,
  createOnlineTtsService: createOnlineTtsService
};
