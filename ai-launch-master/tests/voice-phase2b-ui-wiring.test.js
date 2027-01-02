'use strict';

// Phase 2B online wiring guard: verifies preload/main/index wiring for the
// Qwen online TTS path without executing Electron or the renderer.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

describe('Phase 2B online TTS · preload/main/renderer wiring', function () {
  it('preload exposes online APIs while keeping legacy voice-engine APIs', function () {
    const preload = read('electron/preload.js');
    for (const name of [
      'voiceOnlineListEngines', 'voiceOnlineQwenStatus', 'voiceOnlineQwenConfig',
      'voiceOnlineQwenSave', 'voiceOnlineQwenClearKey', 'voiceOnlineQwenCancel',
      'voiceEngineTestGenerate'
    ]) {
      expect(preload).toContain(name);
    }
  });

  it('main registers online IPC channels and routes aliyun-qwen through generateLegacy', function () {
    const main = read('electron/main.js');
    for (const ch of [
      'voice-online:list', 'voice-online:qwen-status', 'voice-online:qwen-config',
      'voice-online:qwen-save', 'voice-online:qwen-clear-key', 'voice-online:qwen-cancel'
    ]) {
      expect(main).toContain(ch);
    }
    expect(main).toContain("id === 'aliyun-qwen'");
    expect(main).toContain('generateLegacy');
    expect(main).toContain('createLegacyVoiceBridge({ voiceEngine: voiceEngine })');
  });

  it('renderer exposes Qwen config save / clear / batch cancel and keeps legacy forbidden names out', function () {
    const html = read('index.html');
    expect(html).toContain('window.voiceOnlineQwenSaveConfig');
    expect(html).toContain('window.voiceOnlineQwenClearKey');
    expect(html).toContain('window.captionCancelVoiceGeneration');
    expect(html).toContain('voiceOnlineQwenCancel');
    expect(html).toContain('veQwenApiKey');
    expect(html).toMatch(/type="password"/);
    expect(html).not.toMatch(/secretsOnlineTtsKey|secretsOnlineTtsSet|secretsOnlineTtsClear|onlineTtsConfig|onlineTtsConfigSave|onlineTtsConfigClear|gpt-4o-mini-tts/);
    // Existing XTTS flow must remain intact.
    expect(html).toContain("ve.kind !== 'LOCAL_MODEL'");
  });

  it('renderer never renders or stores the API key value', function () {
    const html = read('index.html');
    const saveFn = html.slice(html.indexOf('window.voiceOnlineQwenSaveConfig = function'), html.indexOf('window.voiceOnlineQwenClearKey = function'));
    expect(saveFn.length).toBeGreaterThan(100);
    // Key input is cleared after save and is never written into state.
    expect(saveFn).toContain("keyEl.value = ''");
    expect(saveFn).not.toMatch(/state\.(voiceEngine\.)?online[^;]*apiKey\s*=/);
    expect(saveFn).not.toContain('innerHTML');
  });
});
