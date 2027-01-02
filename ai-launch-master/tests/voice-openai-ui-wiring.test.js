'use strict';

// OpenAI GPT TTS wiring guard: verifies the new provider is wired only through
// the existing generic online-provider IPC/preload/renderer paths, with no
// dedicated OpenAI workflow UI, microphone/conversation UI or legacy speech API.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

describe('OpenAI GPT TTS · generic IPC and preload wiring', function () {
  it('exposes openai-gpt through existing generic provider channels and preload APIs', function () {
    const main = read('electron/main.js');
    const preload = read('electron/preload.js');
    const channels = [
      ['voice-online:provider-status', 'voiceOnlineProviderStatus'],
      ['voice-online:provider-config', 'voiceOnlineProviderConfig'],
      ['voice-online:provider-save', 'voiceOnlineProviderSave'],
      ['voice-online:provider-clear-key', 'voiceOnlineProviderClearKey'],
      ['voice-online:provider-cancel', 'voiceOnlineProviderCancel'],
      ['voice-online:voices-list', 'voiceOnlineVoicesList']
    ];
    for (const pair of channels) {
      expect(main, pair[0]).toContain("_ipc.handle('" + pair[0] + "'");
      const idx = preload.indexOf(pair[1] + ':');
      expect(idx, pair[1]).toBeGreaterThan(0);
      const slice = preload.slice(idx, idx + 260);
      expect(slice, pair[1]).toContain(pair[0]);
      expect(slice, pair[1]).toContain('ipcRenderer.invoke');
    }
    // Generic provider ID validation stays strict; OpenAI GPT needs no custom channel.
    expect(main).toContain('function _onlineProviderId(payload)');
    expect(main).toContain('/^[A-Za-z0-9._:-]{1,64}$/');
    expect(main).not.toMatch(/voice-online:openai/i);
    expect(preload).not.toMatch(/voiceOnlineOpenai/i);
    expect(main).not.toContain('openai-gpt');
    expect(preload).not.toContain('openai-gpt');
  });
});

describe('OpenAI GPT TTS · descriptor-driven renderer wiring', function () {
  it('uses the generic online panel for openai-gpt with dynamic parameter controls and safe key input', function () {
    const html = read('index.html');
    expect(html).not.toContain('openai-gpt');
    expect(html).not.toContain('gpt-realtime-2.1-mini');
    expect(html).toContain("var _isGeneric = !!(e && e.kind === 'ONLINE_SERVICE' && e.online === true && e.implemented !== false && e.id !== 'aliyun-qwen' && e.id !== 'aliyun-minimax');");
    expect(html).toContain('var _gControls = Array.isArray(e.parameterControls) ? e.parameterControls : [];');
    expect(html).toContain("if (pc.type === 'textarea')");
    expect(html).toContain("if (pc.type === 'range' || pc.type === 'number')");
    expect(html).toContain("if (e.cloneSpec && e.cloneSpec.supported === true)");
    expect(html).toContain('该在线语音供应商暂不支持声音克隆');
    expect(html).toContain("_ginp(_gid('apiKey'), '', (_god && _god.keyPresent) ? '已配置（留空表示不修改）' : '请输入该供应商的独立 API Key', 'password', 'autocomplete=\"off\"')");
    expect(html).toContain('window.api.voiceOnlineProviderSave(pid, payload)');
    expect(html).toContain('if (keyVal) payload.apiKey = keyVal;');
    expect(html).toContain("if (keyEl) keyEl.value = ''");
    // No OpenAI-specific realtime conversation / microphone UI branch was added.
    expect(html).not.toMatch(/openai.{0,40}(microphone|语音对话|语音识别)/i);
    expect(html).not.toMatch(/gpt-realtime/i);
  });

  it('registers OpenAI GPT with official voices but exposes no realtime conversation adapter or legacy speech endpoint', function () {
    const providerPath = path.join(ROOT, 'electron', 'voice', 'providers', 'openai-gpt-tts.js');
    const source = fs.readFileSync(providerPath, 'utf8');
    const provider = require(providerPath);
    expect(provider.PROVIDER_ID).toBe('openai-gpt');
    const instance = provider.createOpenaiGptTtsProvider({});
    expect(typeof instance.createContentAdapter).toBe('function');
    expect(instance.createRealtimeAdapter).toBeUndefined();
    expect(provider.createRealtimeAdapter).toBeUndefined();
    expect(source).not.toMatch(/api\.openai\.com\/v1\/audio\/speech/);
    expect(source).not.toMatch(/tts-1|tts-1-hd|gpt-4o-mini-tts/);
    expect(source).not.toContain('OpenAI-Beta');
    expect(source).toContain("wss://api.openai.com/v1/realtime");
    expect(provider.VOICE_IDS.slice().sort()).toEqual([
      'alloy', 'ash', 'ballad', 'cedar', 'coral',
      'echo', 'marin', 'sage', 'shimmer', 'verse'
    ]);

    const catalogSource = read('electron/voice/online-catalog.js');
    expect(catalogSource).toContain('function registerOpenaiGptVoices');
    expect(catalogSource).toContain('registerOpenaiGptVoices(catalog)');
    expect(catalogSource).not.toMatch(/api\.openai\.com\/v1\/audio\/speech/);

    const serviceSource = read('electron/voice/online-tts-service.js');
    expect(serviceSource).toContain("require('./providers/openai-gpt-tts')");
    expect(serviceSource).toContain('OPENAI_GPT_PROVIDER_ID');
    expect(serviceSource).toContain("id: OPENAI_GPT_PROVIDER_ID");
    expect(serviceSource).not.toMatch(/api\.openai\.com\/v1\/audio\/speech/);
  });
});
