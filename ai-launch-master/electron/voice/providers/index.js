'use strict';

// Rokit unified voice — explicit online Provider manifest (P1).
//
// This file is the ONLY place that maps the 15 public online provider ids
// (backed by 14 provider modules; MiniMax WS international/CN share one module) to
// their modules, factories, voice hooks and config hooks. No directory scan,
// auto-discovery or runtime guessing is performed. Adding a provider requires
// an explicit entry here plus its descriptor/module export.

const registryModule = require('../registry');

const qwen = require('./qwen-tts');
const minimax = require('./minimax-speech');
const gemini = require('./gemini-tts');
const doubao = require('./doubao-tts');
const cosy = require('./cosyvoice-tts');
const minimaxNative = require('./minimax-native-tts');
const minimaxNativeCn = require('./minimax-native-cn-tts');
const minimaxNativeWs = require('./minimax-native-ws-tts');
const deepseek = require('./deepseek-tts');
const openaiGpt = require('./openai-gpt-tts');
const siliconflow = require('./siliconflow-tts');
const siliconflowGlobal = require('./siliconflow-global-tts');
const zhipuGlm = require('./zhipu-glm-tts');
const tencentTokenhub = require('./tencent-tokenhub-tts');

function _voiceHook(registrarName) {
  return function (catalog) {
    const onlineCatalog = require('../online-catalog');
    const registrar = onlineCatalog.getVoiceRegistrar(registrarName);
    if (typeof registrar !== 'function') {
      throw new Error('Voice registrar is not available: ' + registrarName);
    }
    return registrar(catalog);
  };
}

function _entry(descriptor, factory, voiceHookName, service) {
  return Object.freeze({
    id: descriptor.id,
    descriptor: descriptor,
    factory: factory,
    voiceHook: _voiceHook(voiceHookName),
    service: Object.freeze(service)
  });
}

const ONLINE_PROVIDER_ENTRIES = Object.freeze([
  _entry(
    qwen.PROVIDER_DESCRIPTOR,
    qwen.createQwenTtsProvider,
    'registerQwenVoices',
    {
      label: 'Qwen',
      allowEmptyWorkspace: false,
      scopedMetadata: true,
      allowedConfig: qwen.CONFIG_FIELDS,
      defaults: qwen.DEFAULT_CONFIG,
      validate: qwen.validateQwenConfig,
      assert: qwen.assertQwenConfig,
      isSecretFieldName: qwen.isSecretFieldName,
      getCredentialBindingMismatch: qwen.getCredentialBindingMismatch
    }
  ),
  _entry(
    minimax.PROVIDER_DESCRIPTOR,
    minimax.createMinimaxSpeechProvider,
    'registerMinimaxVoices',
    {
      label: 'MiniMax',
      allowEmptyWorkspace: true,
      allowedConfig: minimax.CONFIG_FIELDS,
      defaults: minimax.DEFAULT_CONFIG,
      validate: minimax.validateMinimaxConfig,
      assert: minimax.assertMinimaxConfig,
      isSecretFieldName: minimax.isSecretFieldName,
      getCredentialBindingMismatch: minimax.getCredentialBindingMismatch
    }
  ),
  _entry(
    gemini.PROVIDER_DESCRIPTOR,
    gemini.createGeminiTtsProvider,
    'registerGeminiVoices',
    {
      label: 'Gemini',
      allowEmptyWorkspace: true,
      allowedConfig: gemini.CONFIG_FIELDS,
      defaults: gemini.DEFAULT_CONFIG,
      validate: gemini.validateGeminiConfig,
      assert: gemini.assertGeminiConfig,
      isSecretFieldName: gemini.isSecretFieldName,
      getCredentialBindingMismatch: gemini.getCredentialBindingMismatch
    }
  ),
  _entry(
    doubao.PROVIDER_DESCRIPTOR,
    doubao.createDoubaoTtsProvider,
    'registerDoubaoVoices',
    {
      label: '豆包',
      allowEmptyWorkspace: true,
      scopedMetadata: true,
      allowedConfig: doubao.CONFIG_FIELDS,
      defaults: doubao.DEFAULT_CONFIG,
      validate: doubao.validateDoubaoConfig,
      assert: doubao.assertDoubaoConfig,
      isSecretFieldName: doubao.isSecretFieldName,
      getCredentialBindingMismatch: doubao.getCredentialBindingMismatch
    }
  ),
  _entry(
    cosy.PROVIDER_DESCRIPTOR,
    cosy.createCosyvoiceTtsProvider,
    'registerCosyvoiceVoices',
    {
      label: 'CosyVoice',
      allowEmptyWorkspace: false,
      scopedMetadata: true,
      allowedConfig: cosy.CONFIG_FIELDS,
      defaults: cosy.DEFAULT_CONFIG,
      validate: cosy.validateCosyvoiceConfig,
      assert: cosy.assertCosyvoiceConfig,
      isSecretFieldName: cosy.isSecretFieldName,
      getCredentialBindingMismatch: cosy.getCredentialBindingMismatch
    }
  ),
  _entry(
    minimaxNative.PROVIDER_DESCRIPTOR,
    minimaxNative.createMinimaxNativeProvider,
    'registerMinimaxNativeVoices',
    {
      label: 'MiniMax 原生',
      allowEmptyWorkspace: true,
      supportsClone: true,
      scopedMetadata: true,
      allowedConfig: minimaxNative.CONFIG_FIELDS,
      defaults: minimaxNative.DEFAULT_CONFIG,
      validate: minimaxNative.validateMinimaxNativeConfig,
      assert: minimaxNative.assertMinimaxNativeConfig,
      isSecretFieldName: minimaxNative.isSecretFieldName,
      getCredentialBindingMismatch: minimaxNative.getCredentialBindingMismatch
    }
  ),
  _entry(
    minimaxNativeCn.PROVIDER_DESCRIPTOR,
    minimaxNativeCn.createMinimaxNativeCnProvider,
    'registerMinimaxNativeCnVoices',
    {
      label: 'MiniMax 原生（中国区）',
      allowEmptyWorkspace: true,
      supportsClone: false,
      scopedMetadata: true,
      allowedConfig: minimaxNativeCn.CONFIG_FIELDS,
      defaults: minimaxNativeCn.DEFAULT_CONFIG,
      validate: minimaxNativeCn.validateMinimaxNativeCnConfig,
      assert: minimaxNativeCn.assertMinimaxNativeCnConfig,
      isSecretFieldName: minimaxNativeCn.isSecretFieldName,
      getCredentialBindingMismatch: minimaxNativeCn.getCredentialBindingMismatch
    }
  ),
  _entry(
    minimaxNativeWs.GLOBAL_PROVIDER_DESCRIPTOR,
    minimaxNativeWs.createMinimaxNativeWsProvider,
    'registerMinimaxNativeWsVoices',
    {
      label: 'MiniMax 原生（Global WebSocket）',
      allowEmptyWorkspace: true,
      supportsClone: false,
      scopedMetadata: true,
      allowedConfig: minimaxNativeWs.CONFIG_FIELDS,
      defaults: minimaxNativeWs.DEFAULT_CONFIG,
      validate: minimaxNativeWs.validateMinimaxNativeWsConfig,
      assert: minimaxNativeWs.assertMinimaxNativeWsConfig,
      isSecretFieldName: minimaxNativeWs.isSecretFieldName,
      getCredentialBindingMismatch: minimaxNativeWs.getCredentialBindingMismatch
    }
  ),
  _entry(
    minimaxNativeWs.CN_PROVIDER_DESCRIPTOR,
    minimaxNativeWs.createMinimaxNativeCnWsProvider,
    'registerMinimaxNativeCnWsVoices',
    {
      label: 'MiniMax 原生（中国区 WebSocket）',
      allowEmptyWorkspace: true,
      supportsClone: false,
      scopedMetadata: true,
      allowedConfig: minimaxNativeWs.CONFIG_FIELDS,
      defaults: minimaxNativeWs.CN_DEFAULT_CONFIG,
      validate: minimaxNativeWs.validateMinimaxNativeCnWsConfig,
      assert: minimaxNativeWs.assertMinimaxNativeCnWsConfig,
      isSecretFieldName: minimaxNativeWs.isSecretFieldName,
      getCredentialBindingMismatch: minimaxNativeWs.getCredentialBindingMismatch
    }
  ),
  _entry(
    deepseek.PROVIDER_DESCRIPTOR,
    deepseek.createDeepseekTtsProvider,
    'registerDeepseekVoices',
    {
      label: 'DeepSeek',
      allowEmptyWorkspace: true,
      allowedConfig: deepseek.CONFIG_FIELDS,
      defaults: deepseek.DEFAULT_CONFIG,
      validate: deepseek.validateDeepseekConfig,
      assert: deepseek.assertDeepseekConfig,
      isSecretFieldName: deepseek.isSecretFieldName,
      getCredentialBindingMismatch: deepseek.getCredentialBindingMismatch
    }
  ),
  _entry(
    openaiGpt.PROVIDER_DESCRIPTOR,
    openaiGpt.createOpenaiGptTtsProvider,
    'registerOpenaiGptVoices',
    {
      label: 'OpenAI GPT',
      allowEmptyWorkspace: true,
      allowedConfig: openaiGpt.CONFIG_FIELDS,
      defaults: openaiGpt.DEFAULT_CONFIG,
      validate: openaiGpt.validateOpenaiGptConfig,
      assert: openaiGpt.assertOpenaiGptConfig,
      isSecretFieldName: openaiGpt.isSecretFieldName,
      getCredentialBindingMismatch: openaiGpt.getCredentialBindingMismatch
    }
  ),
  _entry(
    siliconflow.PROVIDER_DESCRIPTOR,
    siliconflow.createSiliconflowTtsProvider,
    'registerSiliconflowVoices',
    {
      label: '硅基流动',
      allowEmptyWorkspace: true,
      scopedMetadata: true,
      allowedConfig: siliconflow.CONFIG_FIELDS,
      defaults: siliconflow.DEFAULT_CONFIG,
      validate: siliconflow.validateSiliconflowConfig,
      assert: siliconflow.assertSiliconflowConfig,
      isSecretFieldName: siliconflow.isSecretFieldName,
      getCredentialBindingMismatch: siliconflow.getCredentialBindingMismatch
    }
  ),
  _entry(
    siliconflowGlobal.PROVIDER_DESCRIPTOR,
    siliconflowGlobal.createSiliconflowGlobalTtsProvider,
    'registerSiliconflowGlobalVoices',
    {
      label: '硅基流动（国际站）',
      allowEmptyWorkspace: true,
      scopedMetadata: true,
      allowedConfig: siliconflowGlobal.CONFIG_FIELDS,
      defaults: siliconflowGlobal.DEFAULT_CONFIG,
      validate: siliconflowGlobal.validateSiliconflowGlobalConfig,
      assert: siliconflowGlobal.assertSiliconflowGlobalConfig,
      isSecretFieldName: siliconflowGlobal.isSecretFieldName,
      getCredentialBindingMismatch: siliconflowGlobal.getCredentialBindingMismatch
    }
  ),
  _entry(
    zhipuGlm.PROVIDER_DESCRIPTOR,
    zhipuGlm.createZhipuGlmTtsProvider,
    'registerZhipuGlmVoices',
    {
      label: '智谱 GLM-TTS',
      allowEmptyWorkspace: true,
      scopedMetadata: true,
      allowedConfig: zhipuGlm.CONFIG_FIELDS,
      defaults: zhipuGlm.DEFAULT_CONFIG,
      validate: zhipuGlm.validateZhipuGlmConfig,
      assert: zhipuGlm.assertZhipuGlmConfig,
      isSecretFieldName: zhipuGlm.isSecretFieldName,
      getCredentialBindingMismatch: zhipuGlm.getCredentialBindingMismatch
    }
  ),
  _entry(
    tencentTokenhub.PROVIDER_DESCRIPTOR,
    tencentTokenhub.createTencentTokenhubTtsProvider,
    'registerTencentTokenhubVoices',
    {
      label: '腾讯 TokenHub',
      allowEmptyWorkspace: true,
      scopedMetadata: true,
      allowedConfig: tencentTokenhub.CONFIG_FIELDS,
      defaults: tencentTokenhub.DEFAULT_CONFIG,
      validate: tencentTokenhub.validateTencentTokenhubConfig,
      assert: tencentTokenhub.assertTencentTokenhubConfig,
      isSecretFieldName: tencentTokenhub.isSecretFieldName,
      getCredentialBindingMismatch: tencentTokenhub.getCredentialBindingMismatch
    }
  )
]);

const ONLINE_PROVIDER_IDS = Object.freeze(ONLINE_PROVIDER_ENTRIES.map(function (e) { return e.id; }));

const ONLINE_PROVIDER_MODULE_IDS = Object.freeze([
  'qwen-tts', 'minimax-speech', 'gemini-tts', 'doubao-tts', 'cosyvoice-tts',
  'minimax-native-tts', 'minimax-native-cn-tts', 'minimax-native-ws-tts',
  'deepseek-tts', 'openai-gpt-tts', 'siliconflow-tts', 'siliconflow-global-tts', 'zhipu-glm-tts',
  'tencent-tokenhub-tts'
]);

function getOnlineProviderEntry(id) {
  return ONLINE_PROVIDER_ENTRIES.find(function (e) { return e.id === id; }) || null;
}

function registerOnlineProviderDescriptors(registry) {
  const reg = registry || registryModule.createVoiceProviderRegistry();
  for (const entry of ONLINE_PROVIDER_ENTRIES) {
    reg.registerDescriptor(entry.descriptor, {
      factory: entry.factory,
      voiceHook: entry.voiceHook,
      service: entry.service
    });
  }
  return reg;
}

function createOnlineVoiceRegistry() {
  return registerOnlineProviderDescriptors(registryModule.createVoiceProviderRegistry());
}

module.exports = {
  ONLINE_PROVIDER_ENTRIES: ONLINE_PROVIDER_ENTRIES,
  ONLINE_PROVIDER_IDS: ONLINE_PROVIDER_IDS,
  ONLINE_PROVIDER_MODULE_IDS: ONLINE_PROVIDER_MODULE_IDS,
  getOnlineProviderEntry: getOnlineProviderEntry,
  registerOnlineProviderDescriptors: registerOnlineProviderDescriptors,
  createOnlineVoiceRegistry: createOnlineVoiceRegistry
};