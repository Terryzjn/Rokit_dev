// 旧版独立 OpenAI TTS / ElevenLabs TTS 清理（ROKIT-LEGACY-TTS-CLEANUP-001）
//
// 背景：v1.21 曾把 OpenAI TTS 与 ElevenLabs TTS 作为独立 ONLINE_SERVICE 引擎接入，
//   非敏感配置写入 settings_kv 的 onlineTtsConfig.<provider>。
//   v1.25 起旧独立子系统已移除；本模块负责一次性清理对应配置数据。
//
// 约束：
//   - 只清理固定的旧 TTS 配置键，绝不按前缀批量删除，避免误伤其它供应商配置。
//   - 幂等：重复启动/重复执行无副作用。
//   - 不读取、不输出、不记录任何密钥；密钥槽位由 secrets.purgeLegacySecretSlots 清理。
//   - 任何异常都只记日志并继续，不阻断应用启动。

'use strict';

const logger = (() => {
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
})();

// 旧版本实际写入的键（带 -tts 后缀）与任务书中提到的短名均一并清理。
// 仅限这两个旧供应商的固定键，不做前缀通配。
const LEGACY_ONLINE_TTS_CONFIG_KEYS = [
  'onlineTtsConfig.openai-tts',
  'onlineTtsConfig.elevenlabs-tts',
  'onlineTtsConfig.openai',
  'onlineTtsConfig.elevenlabs'
];

function purgeLegacyOnlineTtsConfig(store) {
  const result = { cleaned: [], absent: [], failed: [] };
  if (!store || typeof store.getSettingKv !== 'function' || typeof store.deleteSettingKv !== 'function') {
    result.failed.push('store-unavailable');
    return result;
  }
  LEGACY_ONLINE_TTS_CONFIG_KEYS.forEach(function (key) {
    try {
      const existing = store.getSettingKv(key);
      if (existing == null) {
        result.absent.push(key);
        return;
      }
      const del = store.deleteSettingKv(key);
      if (del && del.ok === false) {
        result.failed.push(key);
        logger.warn('[legacy-tts-cleanup] 清理旧 TTS 配置失败', { key, error: del.error || '' });
        return;
      }
      result.cleaned.push(key);
    } catch (e) {
      result.failed.push(key);
      logger.warn('[legacy-tts-cleanup] 清理旧 TTS 配置异常', { key, error: String((e && e.message) || e) });
    }
  });
  return result;
}

module.exports = {
  LEGACY_ONLINE_TTS_CONFIG_KEYS,
  purgeLegacyOnlineTtsConfig
};
