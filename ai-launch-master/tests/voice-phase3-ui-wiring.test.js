'use strict';

// Phase 3 MiniMax online TTS wiring guard: verifies preload/main/index wiring
// for the Aliyun Model Studio MiniMax Speech path without executing Electron.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

describe('Phase 3 MiniMax Speech · preload/main/renderer wiring', function () {
  it('preload exposes MiniMax online APIs while keeping Qwen and legacy voice-engine APIs', function () {
    const preload = read('electron/preload.js');
    for (const name of [
      'voiceOnlineListEngines', 'voiceOnlineQwenStatus', 'voiceOnlineQwenConfig',
      'voiceOnlineQwenSave', 'voiceOnlineQwenClearKey', 'voiceOnlineQwenCancel',
      'voiceOnlineMinimaxStatus', 'voiceOnlineMinimaxConfig', 'voiceOnlineMinimaxSave',
      'voiceOnlineMinimaxClearKey', 'voiceOnlineMinimaxCancel',
      'voiceEngineTestGenerate'
    ]) {
      expect(preload).toContain(name);
    }
    expect(preload).not.toMatch(/apiKeys*:s*[^,}\n]*getApiKey|getApiKey\s*:/);
  });

  it('main registers MiniMax IPC channels, lists both online engines and preserves Qwen bridge anchors', function () {
    const main = read('electron/main.js');
    for (const ch of [
      'voice-online:list',
      'voice-online:qwen-status', 'voice-online:qwen-config', 'voice-online:qwen-save',
      'voice-online:qwen-clear-key', 'voice-online:qwen-cancel',
      'voice-online:minimax-status', 'voice-online:minimax-config', 'voice-online:minimax-save',
      'voice-online:minimax-clear-key', 'voice-online:minimax-cancel'
    ]) {
      expect(main).toContain(ch);
    }
    expect(main).toContain('listOnlineEngines()');
    expect(main).toContain('saveMinimax');
    expect(main).toContain('clearMinimaxKey');
    expect(main).toContain('getMinimaxStatus');
    expect(main).toContain('getMinimaxConfig');
    expect(main).toContain("id === 'aliyun-qwen'");
    expect(main).toContain("id === 'aliyun-minimax'");

    // Legacy voice-engine bridge anchors must remain untouched.
    for (const anchor of [
      'createLegacyVoiceBridge({ voiceEngine: voiceEngine })',
      'legacyVoiceBridge.generate({ engineId: id, config: cfg, payload: pl })',
      'audio-too-large:',
      '25 * 1024 * 1024',
      "refMime: r.refMime || ''",
      "refExt: r.refExt || ''",
      'audioBase64: r.audio.toString(\'base64\')',
      'audioBytes: r.audio.length',
      "id === 'aliyun-qwen'"
    ]) {
      expect(main, anchor).toContain(anchor);
    }
  });

  it('renderer renders the MiniMax panel with the existing design and password API key input', function () {
    const html = read('index.html');
    for (const id of [
      'veMinimaxRegion', 'veMinimaxWorkspace', 'veMinimaxModel', 'veMinimaxVoice',
      'veMinimaxFormat', 'veMinimaxSampleRate', 'veMinimaxChannel', 'veMinimaxSpeed',
      'veMinimaxVol', 'veMinimaxPitch', 'veMinimaxBitRate', 'veMinimaxEmotion',
      'veMinimaxLanguageBoost', 'veMinimaxStreaming', 'veMinimaxExcludeAgg',
      'veMinimaxForceCbr', 'veMinimaxOutputFormat', 'veMinimaxTextNorm',
      'veMinimaxLatexRead', 'veMinimaxPronunciationTone', 'veMinimaxApiKey',
      'veMinimaxSaveBtn'
    ]) {
      expect(html, id).toContain(id);
    }
    expect(html).toContain("onclick=\"voiceOnlineMinimaxSaveConfig()\"");
    expect(html).toContain("onclick=\"voiceOnlineMinimaxClearKey()\"");
    expect(html).toContain("window.voiceOnlineMinimaxSaveConfig");
    expect(html).toContain("window.voiceOnlineMinimaxClearKey");
    expect(html).toContain('window.api.voiceOnlineMinimaxSave');
    expect(html).toContain('window.api.voiceOnlineMinimaxClearKey');
    expect(html).toContain('window.api.voiceOnlineMinimaxCancel');

    // API key input is created as type="password" via the shared _minp helper.
    const keySlice = html.slice(html.indexOf("_minp('veMinimaxApiKey'"), html.indexOf("_minp('veMinimaxApiKey'") + 220);
    expect(keySlice).toContain("'password'");
    expect(html).toContain("type=\"' + (type || 'text') + '\"");

    // The field is never persisted to state / localStorage / URLs.
    expect(html).not.toMatch(/localStorage\.setItem\([^)]*[Mm]inimaxApiKey/);
    expect(html).not.toMatch(/state\.(voiceEngine\.)?online[^;]*minimaxApiKey\s*=/i);
  });

  it('renderer save/clear functions never render or store the MiniMax key', function () {
    const html = read('index.html');
    const saveStart = html.indexOf('window.voiceOnlineMinimaxSaveConfig = function');
    const clearStart = html.indexOf('window.voiceOnlineMinimaxClearKey = function');
    const endStart = html.indexOf('window.voiceEngineRunTest = function');
    expect(saveStart).toBeGreaterThan(0);
    expect(clearStart).toBeGreaterThan(saveStart);
    expect(endStart).toBeGreaterThan(clearStart);

    const saveFn = html.slice(saveStart, clearStart);
    expect(saveFn.length).toBeGreaterThan(500);
    expect(saveFn).toContain('keyEl.value = \'\'');
    expect(saveFn).toContain('if (keyVal) payload.apiKey = keyVal;');
    expect(saveFn).toContain('window.api.voiceOnlineMinimaxSave(payload)');
    expect(saveFn).not.toContain('innerHTML');
    expect(saveFn).not.toMatch(/state\.(voiceEngine\.)?online[^;]*apiKey\s*=/);
    expect(saveFn).not.toMatch(/localStorage|sessionStorage/);

    const clearFn = html.slice(clearStart, endStart);
    expect(clearFn).toContain('window.api.voiceOnlineMinimaxClearKey()');
    expect(clearFn).toContain('keyEl.value = \'\'');
    expect(clearFn).not.toContain('innerHTML');

    // The key is only sent through the dedicated IPC call, never via config save/state.
    expect(saveFn.indexOf('var payload = { config: config };')).toBeLessThan(saveFn.indexOf('payload.apiKey = keyVal'));
  });

  it('keeps Qwen and XTTS anchors intact and keeps legacy forbidden names out', function () {
    const html = read('index.html');
    expect(html).toContain('window.voiceOnlineQwenSaveConfig');
    expect(html).toContain('window.voiceOnlineQwenClearKey');
    expect(html).toContain('window.captionCancelVoiceGeneration');
    expect(html).toContain('voiceOnlineQwenCancel');
    expect(html).toContain('voiceOnlineMinimaxCancel');
    expect(html).toContain('veQwenApiKey');
    expect(html).toContain("ve.kind !== 'LOCAL_MODEL'");
    expect(html).toContain('当前版本未接入可用的在线语音适配器');
    expect(html).not.toMatch(/secretsOnlineTtsKey|secretsOnlineTtsSet|secretsOnlineTtsClear|onlineTtsConfig|onlineTtsConfigSave|onlineTtsConfigClear|gpt-4o-mini-tts/);
  });
});
