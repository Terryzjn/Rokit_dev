// v1.25（ROKIT-LEGACY-TTS-CLEANUP-001）· 旧版独立在线 TTS 清理回归
//   - 配置清理模块幂等、精确、不误伤其它配置
//   - 运行时不再引用旧 TTS 引擎 / 凭据 IPC / 默认值
//   - XTTS-v2（含 /v1/audio/speech 兼容健康路径）与 GPT 文本 Provider 保留

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('legacy-tts-cleanup · 配置清理', () => {
  // 用内存存储替身覆盖 settings_kv 与 settings 行为，避免测试依赖本机 sqlite 原生 ABI。
  function makeMemoryStore(initialKv, initialSettings) {
    const kv = Object.assign({}, initialKv || {});
    let settings = Object.assign({}, initialSettings || {});
    return {
      _kv: kv,
      getSettingKv(key) { return Object.prototype.hasOwnProperty.call(kv, key) ? kv[key] : null; },
      upsertSettingKv(key, value) { kv[key] = value == null ? null : String(value); },
      deleteSettingKv(key) {
        delete kv[key];
        return { ok: true, key };
      },
      saveSettings(s) { settings = Object.assign({}, settings, s || {}); },
      getSettings() { return settings; }
    };
  }

  it('Store 原型保留清理依赖的 KV 读写方法', () => {
    const { Store } = require('../electron/store');
    expect(typeof Store.prototype.getSettingKv).toBe('function');
    expect(typeof Store.prototype.deleteSettingKv).toBe('function');
  });

  it('清理 4 个固定旧键，保留其它配置（包括无关 settings_kv 与 GPT 设置）', () => {
    const { LEGACY_ONLINE_TTS_CONFIG_KEYS, purgeLegacyOnlineTtsConfig } = require('../electron/legacy-tts-cleanup');
    const { Store } = require('../electron/store');
    const store = makeMemoryStore();
    store.upsertSettingKv('onlineTtsConfig.future-provider', '{"keep":true}');
    store.upsertSettingKv('other.setting', 'keep-me');
    store.saveSettings({ provider: 'openai', model: 'gpt-test' });
    LEGACY_ONLINE_TTS_CONFIG_KEYS.forEach((k, i) => store.upsertSettingKv(k, JSON.stringify({ baseUrl: 'https://x' + i })));

    const r = purgeLegacyOnlineTtsConfig(store);
    expect(r.failed).toEqual([]);
    expect(r.cleaned.sort()).toEqual(LEGACY_ONLINE_TTS_CONFIG_KEYS.slice().sort());
    LEGACY_ONLINE_TTS_CONFIG_KEYS.forEach((k) => {
      expect(store.getSettingKv(k)).toBe(null);
    });
    expect(store.getSettingKv('onlineTtsConfig.future-provider')).toBe('{"keep":true}');
    expect(store.getSettingKv('other.setting')).toBe('keep-me');
    expect(store.getSettings().provider).toBe('openai');
    expect(store.getSettings().model).toBe('gpt-test');
  });

  it('幂等：重复执行第二次全部为 absent', () => {
    const { LEGACY_ONLINE_TTS_CONFIG_KEYS, purgeLegacyOnlineTtsConfig } = require('../electron/legacy-tts-cleanup');
    const store = makeMemoryStore();
    store.upsertSettingKv('onlineTtsConfig.openai-tts', '{"a":1}');
    store.upsertSettingKv('onlineTtsConfig.elevenlabs-tts', '{"voiceId":"x"}');
    const first = purgeLegacyOnlineTtsConfig(store);
    expect(first.cleaned).toEqual(expect.arrayContaining(['onlineTtsConfig.openai-tts', 'onlineTtsConfig.elevenlabs-tts']));
    const second = purgeLegacyOnlineTtsConfig(store);
    expect(second.cleaned).toEqual([]);
    expect(second.failed).toEqual([]);
    expect(second.absent.length).toBe(LEGACY_ONLINE_TTS_CONFIG_KEYS.length);
  });

  it('store 不可用或删除失败时不抛异常，返回 failed', () => {
    const { purgeLegacyOnlineTtsConfig } = require('../electron/legacy-tts-cleanup');
    expect(purgeLegacyOnlineTtsConfig(null).failed).toContain('store-unavailable');
    const bad = {
      getSettingKv: () => 'old',
      deleteSettingKv: () => { throw new Error('boom'); }
    };
    const r = purgeLegacyOnlineTtsConfig(bad);
    expect(r.cleaned).toEqual([]);
    expect(r.failed.length).toBeGreaterThan(0);
  });
});

describe('legacy-tts-cleanup · 运行时代码静态检查', () => {
  it('index.html 不再有旧 TTS 配置面板 / 旧引擎 ID / 旧 IPC 调用', () => {
    const html = read('index.html');
    ['openai-tts', 'elevenlabs-tts', 'gpt-4o-mini-tts', 'ONLINE_TTS', 'cfgVoice', 'cfg-sec-voice', '线上配音',
      'secretsOnlineTtsKey', 'secretsSetOnlineTtsKey', 'secretsClearOnlineTtsKey',
      'onlineTtsConfig', 'onlineTtsSaveConfig', 'onlineTtsClearConfig', 'eleven_multilingual_v2', 'mp3_44100_128']
      .forEach((s) => { expect(html).not.toContain(s); });
  });

  it('main.js / preload.js 不再注册或暴露旧 TTS 凭据及配置 IPC', () => {
    const main = read('electron/main.js');
    const preload = read('electron/preload.js');
    ['secrets:online-tts-key', 'secrets:set-online-tts-key', 'secrets:clear-online-tts-key',
      'online-tts:config', 'online-tts:save-config', 'online-tts:clear-config',
      '_onlineTtsKeyTarget', '_onlineTtsConfigLoad', '_onlineTtsConfigSave']
      .forEach((s) => { expect(main).not.toContain(s); });
    ['secretsOnlineTtsKey', 'secretsSetOnlineTtsKey', 'secretsClearOnlineTtsKey',
      'onlineTtsConfig', 'onlineTtsSaveConfig', 'onlineTtsClearConfig']
      .forEach((s) => { expect(preload).not.toContain(s); });
  });

  it('secrets.js 不再导出旧 TTS 读写接口，但保留槽位清理与 llm-api-key', () => {
    const src = read('electron/secrets.js');
    ['getOpenaiTtsKey', 'setOpenaiTtsKey', 'clearOpenaiTtsKey',
      'getElevenlabsTtsKey', 'setElevenlabsTtsKey', 'clearElevenlabsTtsKey']
      .forEach((s) => { expect(src).not.toContain(s + '('); });
    expect(src).toContain("'llm-api-key'");
    expect(src).toContain('purgeLegacySecretSlots');
    expect(src).toContain("'openai-tts-api-key'");
    expect(src).toContain("'elevenlabs-tts-api-key'");
  });

  it('voice-engine.js 不再包含旧在线适配器与 MP3 逻辑', () => {
    const src = read('electron/voice-engine.js');
    ['openai-tts', 'elevenlabs-tts', 'gpt-4o-mini-tts',
      'openaiTtsGenerate', 'elevenlabsTtsGenerate', 'onlineProbe', 'mp3DurationSec', '_looksLikeMp3', '_onlineErrorHint']
      .forEach((s) => { expect(src).not.toContain(s); });
  });

  it('XTTS-v2 完整保留（引擎、共享健康路径 /v1/audio/speech、探测与生成接口）', () => {
    const src = read('electron/voice-engine.js');
    expect(src).toContain("'xtts-v2'");
    expect(src).toContain('xttsProbe');
    expect(src).toContain('xttsTestGenerate');
    expect(src).toContain('/v1/audio/speech');
    const ve = require('../electron/voice-engine');
    const xtts = ve.listEnginesFull().filter((e) => e.id === 'xtts-v2')[0];
    expect(xtts).toBeTruthy();
    expect(xtts.implemented).toBe(true);
    expect(xtts.healthPaths).toContain('/api/tts');
    expect(xtts.healthPaths).toContain('/v1/audio/speech');
    expect(typeof ve._xtts.probe).toBe('function');
    expect(typeof ve._xtts.testGenerate).toBe('function');
    expect(typeof ve.detectLocalAvailability).toBe('function');
    expect(ve.KIND_ONLINE).toBe('ONLINE_SERVICE');
    expect(ve.listEngines().filter((e) => e.kind === ve.KIND_ONLINE)).length === 0;
  });

  it('GPT 文本 Provider 保留（MODEL_PROVIDERS / llm.js / llm-api-key）', () => {
    const html = read('index.html');
    expect(html).toContain('MODEL_PROVIDERS');
    expect(html).toContain("id:'openai'");
    expect(html).toContain('https://api.openai.com/v1');
    const llm = read('electron/llm.js');
    expect(llm.length).toBeGreaterThan(100);
    const secrets = read('electron/secrets.js');
    expect(secrets).toContain('getApiKey');
    expect(secrets).toContain('setApiKey');
    expect(secrets).toContain('clearApiKey');
  });
});
