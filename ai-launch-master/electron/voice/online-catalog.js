'use strict';

// Rokit unified voice — online catalog extension.
//
// createDefaultVoiceCatalog() intentionally stays local-only (Phase 1 contract).
// This module provides a separate entry that registers all online TTS providers
// (Qwen, Aliyun MiniMax, Google Gemini, Volcengine Doubao, Aliyun CosyVoice,
// MiniMax native, DeepSeek, OpenAI GPT Realtime) and their system voices on top
// of the local catalog.

const catalogModule = require('./catalog');

function _registerSystemVoices(catalog, opts) {
  const o = opts || {};
  const defs = o.voiceDefs || [];
  for (const def of defs) {
    const modelIds = Array.isArray(def.modelIds) && def.modelIds.length > 0 ? def.modelIds : o.modelIds;
    const meta = Object.assign({ vendor: o.providerId }, o.meta || {});
    if (def.language !== undefined) meta.language = String(def.language);
    catalog.registerVoice({
      voiceId: def.voiceId,
      providerId: o.providerId,
      modelId: modelIds[0],
      modelIds: modelIds,
      source: 'system',
      displayName: def.displayName || def.voiceId,
      externalVoiceId: def.voiceId,
      language: def.language || undefined,
      description: o.description || '',
      meta: meta
    });
  }
}

function registerQwenVoices(catalog) {
  const qwen = require('./providers/qwen-tts');
  for (const def of qwen.VOICE_DEFS) {
    catalog.registerVoice({
      voiceId: def.voiceId,
      providerId: qwen.PROVIDER_ID,
      modelId: qwen.MODEL_ID,
      source: 'system',
      displayName: def.displayName,
      externalVoiceId: def.voiceId,
      language: def.language,
      description: 'Qwen 官方系统音色',
      meta: {
        vendor: 'aliyun-qwen',
        regionScoped: 'true',
        regions: qwen.getVoiceRegions(def.voiceId).join(',')
      }
    });
  }
}

function registerMinimaxVoices(catalog) {
  const minimax = require('./providers/minimax-speech');
  const modelIds = minimax.MODEL_IDS.slice();
  for (const def of minimax.VOICE_DEFS) {
    catalog.registerVoice({
      voiceId: def.voiceId,
      providerId: minimax.PROVIDER_ID,
      modelId: modelIds[0],
      modelIds: modelIds,
      source: 'system',
      displayName: def.displayName,
      externalVoiceId: def.voiceId,
      language: def.language,
      description: 'MiniMax 官方系统音色',
      meta: {
        vendor: 'aliyun-minimax',
        regionScoped: true,
        regions: minimax.SUPPORTED_REGIONS.join(',')
      }
    });
  }
}

function registerGeminiVoices(catalog) {
  const gemini = require('./providers/gemini-tts');
  _registerSystemVoices(catalog, {
    providerId: gemini.PROVIDER_ID,
    modelIds: gemini.MODEL_IDS.slice(),
    voiceDefs: gemini.VOICE_DEFS,
    description: 'Gemini 官方预置音色',
    meta: { regionScoped: false, regions: gemini.SUPPORTED_REGIONS.join(',') }
  });
}

function registerDoubaoVoices(catalog) {
  const doubao = require('./providers/doubao-tts');
  _registerSystemVoices(catalog, {
    providerId: doubao.PROVIDER_ID,
    modelIds: doubao.MODEL_IDS.slice(),
    voiceDefs: doubao.VOICE_DEFS,
    description: '豆包 Seed TTS 3.0 系统音色',
    meta: { regionScoped: true, regions: doubao.SUPPORTED_REGIONS.join(',') }
  });
}

function registerCosyvoiceVoices(catalog) {
  const cosy = require('./providers/cosyvoice-tts');
  _registerSystemVoices(catalog, {
    providerId: cosy.PROVIDER_ID,
    modelIds: cosy.MODEL_IDS.slice(),
    voiceDefs: cosy.VOICE_DEFS,
    description: 'CosyVoice 系统音色',
    meta: { regionScoped: true, regions: cosy.SUPPORTED_REGIONS.join(',') }
  });
}

function registerMinimaxNativeVoices(catalog) {
  const native = require('./providers/minimax-native-tts');
  _registerSystemVoices(catalog, {
    providerId: native.PROVIDER_ID,
    modelIds: native.MODEL_IDS.slice(),
    voiceDefs: native.VOICE_DEFS,
    description: 'MiniMax 原生系统音色',
    meta: { regionScoped: true, regions: native.SUPPORTED_REGIONS.join(',') }
  });
}

function registerMinimaxNativeCnVoices(catalog) {
  const cn = require('./providers/minimax-native-cn-tts');
  _registerSystemVoices(catalog, {
    providerId: cn.PROVIDER_ID,
    modelIds: cn.MODEL_IDS.slice(),
    voiceDefs: cn.VOICE_DEFS,
    description: 'MiniMax 原生中国区系统音色',
    meta: { regionScoped: true, regions: cn.SUPPORTED_REGIONS.join(','), issuer: cn.ISSUER }
  });
}

function registerMinimaxNativeWsVoices(catalog) {
  const ws = require('./providers/minimax-native-ws-tts');
  _registerSystemVoices(catalog, {
    providerId: ws.GLOBAL_PROVIDER_ID,
    modelIds: ws.MODEL_IDS.slice(),
    voiceDefs: ws.VOICE_DEFS,
    description: 'MiniMax 原生 Global WebSocket 系统音色',
    meta: { regionScoped: true, regions: ws.SUPPORTED_REGIONS.join(','), issuer: ws.ISSUER }
  });
}

function registerMinimaxNativeCnWsVoices(catalog) {
  const ws = require('./providers/minimax-native-ws-tts');
  _registerSystemVoices(catalog, {
    providerId: ws.CN_PROVIDER_ID,
    modelIds: ws.MODEL_IDS.slice(),
    voiceDefs: ws.VOICE_DEFS,
    description: 'MiniMax 原生中国区 WebSocket 系统音色',
    meta: { regionScoped: true, regions: ws.CN_SUPPORTED_REGIONS.join(','), issuer: ws.CN_ISSUER }
  });
}

function registerDeepseekVoices(catalog) {
  const deepseek = require('./providers/deepseek-tts');
  _registerSystemVoices(catalog, {
    providerId: deepseek.PROVIDER_ID,
    modelIds: deepseek.MODEL_IDS.slice(),
    voiceDefs: deepseek.VOICE_DEFS,
    description: 'DeepSeek TTS 预置音色',
    meta: { regionScoped: false, regions: deepseek.SUPPORTED_REGIONS.join(',') }
  });
}

function registerSiliconflowVoices(catalog) {
  const siliconflow = require('./providers/siliconflow-tts');
  _registerSystemVoices(catalog, {
    providerId: siliconflow.PROVIDER_ID,
    modelIds: siliconflow.MODEL_IDS.slice(),
    voiceDefs: siliconflow.VOICE_DEFS,
    description: 'SiliconFlow 官方系统音色',
    meta: { regionScoped: true, regions: siliconflow.SUPPORTED_REGIONS.join(','), issuer: siliconflow.ISSUER }
  });
}

function registerSiliconflowGlobalVoices(catalog) {
  const siliconflowGlobal = require('./providers/siliconflow-global-tts');
  _registerSystemVoices(catalog, {
    providerId: siliconflowGlobal.PROVIDER_ID,
    modelIds: siliconflowGlobal.MODEL_IDS.slice(),
    voiceDefs: siliconflowGlobal.VOICE_DEFS,
    description: 'SiliconFlow 国际站官方系统音色',
    meta: { regionScoped: true, regions: siliconflowGlobal.SUPPORTED_REGIONS.join(','), issuer: siliconflowGlobal.ISSUER }
  });
}

function registerZhipuGlmVoices(catalog) {
  const zhipuGlm = require('./providers/zhipu-glm-tts');
  _registerSystemVoices(catalog, {
    providerId: zhipuGlm.PROVIDER_ID,
    modelIds: zhipuGlm.MODEL_IDS.slice(),
    voiceDefs: zhipuGlm.VOICE_DEFS,
    description: '智谱 GLM-TTS 官方系统音色',
    meta: { regionScoped: true, regions: zhipuGlm.SUPPORTED_REGIONS.join(','), issuer: zhipuGlm.ISSUER }
  });
}

function registerTencentTokenhubVoices(catalog) {
  const tencentTokenhub = require('./providers/tencent-tokenhub-tts');
  _registerSystemVoices(catalog, {
    providerId: tencentTokenhub.PROVIDER_ID,
    modelIds: tencentTokenhub.MODEL_IDS.slice(),
    voiceDefs: tencentTokenhub.VOICE_DEFS,
    description: '腾讯 TokenHub Tenlai 官方系统音色',
    meta: { regionScoped: true, regions: tencentTokenhub.SUPPORTED_REGIONS.join(','), issuer: tencentTokenhub.ISSUER }
  });
}

function registerOpenaiGptVoices(catalog) {
  const openai = require('./providers/openai-gpt-tts');
  _registerSystemVoices(catalog, {
    providerId: openai.PROVIDER_ID,
    modelIds: openai.MODEL_IDS.slice(),
    voiceDefs: openai.VOICE_DEFS,
    description: 'OpenAI GPT Realtime 官方预置音色',
    meta: { regionScoped: false, regions: openai.SUPPORTED_REGIONS.join(',') }
  });
}

// Explicit voice registrar map referenced by providers/index.js hooks. Each
// entry delegates to the named registrar function so existing exports/anchors
// stay intact and no directory scanning or dynamic lookup is needed.
const VOICE_REGISTRARS = Object.freeze({
  registerQwenVoices: function (catalog) { return registerQwenVoices(catalog); },
  registerMinimaxVoices: function (catalog) { return registerMinimaxVoices(catalog); },
  registerGeminiVoices: function (catalog) { return registerGeminiVoices(catalog); },
  registerDoubaoVoices: function (catalog) { return registerDoubaoVoices(catalog); },
  registerCosyvoiceVoices: function (catalog) { return registerCosyvoiceVoices(catalog); },
  registerMinimaxNativeVoices: function (catalog) { return registerMinimaxNativeVoices(catalog); },
  registerMinimaxNativeCnVoices: function (catalog) { return registerMinimaxNativeCnVoices(catalog); },
  registerMinimaxNativeWsVoices: function (catalog) { return registerMinimaxNativeWsVoices(catalog); },
  registerMinimaxNativeCnWsVoices: function (catalog) { return registerMinimaxNativeCnWsVoices(catalog); },
  registerDeepseekVoices: function (catalog) { return registerDeepseekVoices(catalog); },
  registerOpenaiGptVoices: function (catalog) { return registerOpenaiGptVoices(catalog); },
  registerSiliconflowVoices: function (catalog) { return registerSiliconflowVoices(catalog); },
  registerSiliconflowGlobalVoices: function (catalog) { return registerSiliconflowGlobalVoices(catalog); },
  registerZhipuGlmVoices: function (catalog) { return registerZhipuGlmVoices(catalog); },
  registerTencentTokenhubVoices: function (catalog) { return registerTencentTokenhubVoices(catalog); }
});

function getVoiceRegistrar(name) {
  if (!Object.prototype.hasOwnProperty.call(VOICE_REGISTRARS, name)) return null;
  return VOICE_REGISTRARS[name];
}

function createOnlineVoiceCatalog(options) {
  const catalog = catalogModule.createDefaultVoiceCatalog();
  const opts = options || {};
  const providersIndex = require('./providers/index');
  const registry = providersIndex.createOnlineVoiceRegistry();
  const descriptors = registry.listDescriptors();
  for (const descriptor of descriptors) {
    const provider = registry.createProviderInstance(descriptor.id, opts);
    catalog.registerProvider(provider);
    const hooks = registry.getDescriptorHooks(descriptor.id);
    if (hooks && typeof hooks.voiceHook === 'function') {
      hooks.voiceHook(catalog);
    }
  }
  return catalog;
}

// Future cloned/designed voice metadata helper. It validates through the same
// catalog rules (source/externalVoiceId/expiresAt) without registering or
// uploading anything.
function createQwenVoiceMetadata(overrides) {
  const o = overrides || {};
  const qwen = require('./providers/qwen-tts');
  const meta = {
    providerId: qwen.PROVIDER_ID,
    modelId: qwen.MODEL_ID,
    source: o.source === 'cloned' || o.source === 'designed' ? o.source : 'system',
    displayName: o.displayName || o.voiceId
  };
  if (o.voiceId !== undefined) meta.voiceId = o.voiceId;
  if (o.externalVoiceId !== undefined) meta.externalVoiceId = o.externalVoiceId;
  if (o.expiresAt !== undefined) meta.expiresAt = o.expiresAt;
  if (o.language !== undefined) meta.language = o.language;
  if (o.meta !== undefined) meta.meta = o.meta;
  return catalogModule.assertVoiceMetadata(meta);
}

module.exports = {
  registerQwenVoices: registerQwenVoices,
  registerMinimaxVoices: registerMinimaxVoices,
  registerGeminiVoices: registerGeminiVoices,
  registerDoubaoVoices: registerDoubaoVoices,
  registerCosyvoiceVoices: registerCosyvoiceVoices,
  registerMinimaxNativeVoices: registerMinimaxNativeVoices,
  registerMinimaxNativeCnVoices: registerMinimaxNativeCnVoices,
  registerMinimaxNativeWsVoices: registerMinimaxNativeWsVoices,
  registerMinimaxNativeCnWsVoices: registerMinimaxNativeCnWsVoices,
  registerDeepseekVoices: registerDeepseekVoices,
  registerOpenaiGptVoices: registerOpenaiGptVoices,
  registerSiliconflowVoices: registerSiliconflowVoices,
  registerSiliconflowGlobalVoices: registerSiliconflowGlobalVoices,
  registerZhipuGlmVoices: registerZhipuGlmVoices,
  registerTencentTokenhubVoices: registerTencentTokenhubVoices,
  getVoiceRegistrar: getVoiceRegistrar,
  createOnlineVoiceCatalog: createOnlineVoiceCatalog,
  createQwenVoiceMetadata: createQwenVoiceMetadata
};
