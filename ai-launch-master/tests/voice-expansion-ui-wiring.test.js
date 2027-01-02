'use strict';

// Provider-expansion wiring guard: verifies preload/main/renderer wiring for
// Google Gemini TTS, Volcengine Doubao, Aliyun CosyVoice, MiniMax native and
// DeepSeek TTS without launching Electron or calling any real API.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

const GENERIC_IPC = [
  'voice-online:provider-status',
  'voice-online:provider-config',
  'voice-online:provider-save',
  'voice-online:provider-clear-key',
  'voice-online:provider-cancel',
  'voice-online:voices-list',
  'voice-online:voice-clone',
  'voice-online:voice-delete'
];

const GENERIC_PRELOAD = [
  'voiceOnlineProviderStatus',
  'voiceOnlineProviderConfig',
  'voiceOnlineProviderSave',
  'voiceOnlineProviderClearKey',
  'voiceOnlineProviderCancel',
  'voiceOnlineVoicesList',
  'voiceOnlineVoiceClone',
  'voiceOnlineVoiceDelete'
];

const GENERIC_RENDERER_FNS = [
  'window.voiceOnlineGenericSaveConfig',
  'window.voiceOnlineGenericClearKey',
  'window.voiceOnlineGenericRefreshVoices',
  'window.voiceOnlineGenericCloneVoice',
  'window.voiceOnlineGenericDeleteVoice'
];

describe('Provider expansion · main/preload IPC wiring', function () {
  it('main registers all generic online provider IPC channels and validates provider IDs', function () {
    const main = read('electron/main.js');
    for (const ch of GENERIC_IPC) expect(main, ch).toContain("_ipc.handle('" + ch + "'");
    expect(main).toContain('function _onlineProviderId(payload)');
    expect(main).toContain('/^[A-Za-z0-9._:-]{1,64}$/');
    expect(main).toContain('getProviderStatus(pid)');
    expect(main).toContain('getProviderConfig(pid)');
    expect(main).toContain('saveProvider(pid, savePayload)');
    expect(main).toContain('clearProviderKey(pid)');
    expect(main).toContain('cancelRun(payload && payload.runId)');
    expect(main).toContain('listProviderVoices(pid)');
    expect(main).toContain('cloneProviderVoice(pid, cloneInput)');
    expect(main).toContain('deleteProviderVoice(pid, payload && payload.voiceId)');
    // providerId is stripped before being passed to service save/clone.
    expect(main).toContain('delete savePayload.providerId');
    expect(main).toContain('delete cloneInput.providerId');
  });

  it('main preserves legacy Qwen and MiniMax channels and provider gating', function () {
    const main = read('electron/main.js');
    for (const ch of [
      'voice-online:list', 'voice-online:qwen-status', 'voice-online:qwen-save',
      'voice-online:qwen-clear-key', 'voice-online:minimax-status',
      'voice-online:minimax-config', 'voice-online:minimax-save',
      'voice-online:minimax-clear-key', 'voice-online:minimax-cancel'
    ]) {
      expect(main, ch).toContain(ch);
    }
    expect(main).toContain('listOnlineEngines()');
    expect(main).toContain("id === 'aliyun-qwen'");
    expect(main).toContain("id === 'aliyun-minimax'");
  });

  it('preload exposes generic online provider APIs alongside legacy ones without exposing raw keys', function () {
    const preload = read('electron/preload.js');
    for (const name of GENERIC_PRELOAD) expect(preload, name).toContain(name + ':');
    for (const name of [
      'voiceOnlineQwenStatus', 'voiceOnlineQwenSave', 'voiceOnlineQwenClearKey',
      'voiceOnlineMinimaxStatus', 'voiceOnlineMinimaxSave', 'voiceOnlineMinimaxClearKey',
      'voiceEngineTestGenerate'
    ]) {
      expect(preload, name).toContain(name);
    }
    const channelPairs = [
      ['voiceOnlineProviderStatus', 'voice-online:provider-status'],
      ['voiceOnlineProviderConfig', 'voice-online:provider-config'],
      ['voiceOnlineProviderSave', 'voice-online:provider-save'],
      ['voiceOnlineProviderClearKey', 'voice-online:provider-clear-key'],
      ['voiceOnlineProviderCancel', 'voice-online:provider-cancel'],
      ['voiceOnlineVoicesList', 'voice-online:voices-list'],
      ['voiceOnlineVoiceClone', 'voice-online:voice-clone'],
      ['voiceOnlineVoiceDelete', 'voice-online:voice-delete']
    ];
    for (const pair of channelPairs) {
      const idx = preload.indexOf(pair[0] + ':');
      expect(idx).toBeGreaterThan(0);
      const slice = preload.slice(idx, idx + 260);
      expect(slice, pair[0]).toContain(pair[1]);
      expect(slice, pair[0]).toContain('ipcRenderer.invoke');
    }
    expect(preload).not.toMatch(/getApiKeys*:/);
  });
});

describe('Provider expansion · renderer wiring and secret handling', function () {
  it('detects generic online providers via provider config/status APIs and stores per-provider state', function () {
    const html = read('index.html');
    expect(html).toContain("var _isGenericDetect = !_isMinimaxDetect && !_isQwenDetect && eng.implemented !== false;");
    expect(html).toContain('window.api.voiceOnlineProviderConfig');
    expect(html).toContain('window.api.voiceOnlineProviderStatus');
    expect(html).toContain('ve.online.providerConfigs[id] = Object.assign({}, cr.config)');
    expect(html).toContain('ve.online.providerBindings[id] = Object.assign({}, cr.credentialBinding)');
    expect(html).toContain('_isGenericDetect ? _cfgApi(id) : _cfgApi()');
    expect(html).toContain('_isGenericDetect ? _stApi(id) : _stApi()');
    expect(html).toContain("credential-binding-mismatch");
    expect(html).toContain('请重新保存 API Key');
  });

  it('allows any implemented online provider through detect, preflight, single and batch generation and cancellation', function () {
    const html = read('index.html');
    expect(html).toContain('var _isOnlinePre = !!(_engOn && _engOn.kind === \'ONLINE_SERVICE\' && _engOn.online === true && _engOn.implemented !== false);');
    expect(html).toContain('else if (_isOnlinePre && typeof window.api.voiceOnlineProviderStatus === \'function\') _preStatusFn = window.api.voiceOnlineProviderStatus;');
    expect(html).toContain('var _isQwenGen = !!(_onEng && _onEng.kind === \'ONLINE_SERVICE\' && _onEng.online === true && _onEng.implemented !== false);');
    expect(html).toContain('var _isQwenOn = !!(_eOn && _eOn.kind === \'ONLINE_SERVICE\' && _eOn.online === true && _eOn.implemented !== false);');
    expect(html).toContain("var _rtQwen = !!(ve.kind === 'ONLINE_SERVICE' && _rtEng && _rtEng.kind === 'ONLINE_SERVICE' && _rtEng.online === true && _rtEng.implemented !== false);");
    // Cancel routes generic providers to the generic provider-cancel channel.
    const cancelIdx = html.indexOf("window.captionCancelVoiceGeneration = function");
    expect(cancelIdx).toBeGreaterThan(0);
    const cancelSlice = html.slice(cancelIdx, cancelIdx + 1800);
    expect(cancelSlice).toContain("_cancelVe.engineId === 'aliyun-minimax'");
    expect(cancelSlice).toContain("_cancelVe.engineId === 'aliyun-qwen'");
    expect(cancelSlice).toContain('window.api.voiceOnlineProviderCancel');
  });

  it('renders the generic descriptor-driven panel with password key input and clone UI only when cloneSpec.supported', function () {
    const html = read('index.html');
    expect(html).toContain('function _veOpFieldId(providerId, key)');
    expect(html).toContain('function _veOpEngine(providerId)');
    expect(html).toContain('function _veOpErrorText(res)');
    expect(html).toContain('function _veOpReadControl(providerId, key, type)');
    for (const fn of GENERIC_RENDERER_FNS) expect(html, fn).toContain(fn + ' = function');

    // Generic panel marker and descriptor-driven rendering.
    expect(html).toContain("var _isGeneric = !!(e && e.kind === 'ONLINE_SERVICE' && e.online === true && e.implemented !== false && e.id !== 'aliyun-qwen' && e.id !== 'aliyun-minimax');");
    expect(html).toContain('e.parameterControls');
    expect(html).toContain('e.supportedBitrates');
    expect(html).toContain('e.supportedChannels');
    expect(html).toContain('e.cloneSpec && e.cloneSpec.supported === true');

    // Password input for the generic API Key + options.
    const keyCall = "_ginp(_gid('apiKey'), '', (_god && _god.keyPresent) ? '已配置（留空表示不修改）' : '请输入该供应商的独立 API Key', 'password', 'autocomplete=\"off\"')";
    expect(html).toContain(keyCall);

    // Clone UI must only exist inside the cloneSpec.supported branch.
    const cloneBranchStart = html.indexOf('if (e.cloneSpec && e.cloneSpec.supported === true) {');
    const cloneBranchEnd = html.indexOf("        return '<div class=\"voicegen-field\">' +", cloneBranchStart);
    expect(cloneBranchStart).toBeGreaterThan(0);
    expect(cloneBranchEnd).toBeGreaterThan(cloneBranchStart);
    const cloneBranch = html.slice(cloneBranchStart, cloneBranchEnd);
    for (const anchor of [
      'CloneName', 'CloneFile', 'CloneConsent', 'CloneBtn',
      'voiceOnlineGenericCloneVoice', 'voiceOnlineGenericRefreshVoices',
      'voiceOnlineGenericDeleteVoice', '上传并克隆', '参考音频只在点击',
      '明确同意与授权', '已保存的克隆音色'
    ]) {
      expect(cloneBranch, anchor).toContain(anchor);
    }
    expect(html).toContain('该在线语音供应商暂不支持声音克隆');
  });

  it('generic save/clear/clone/delete functions never store or render the key and send it only through the dedicated IPC', function () {
    const html = read('index.html');
    const start = html.indexOf('function _veOpFieldId(providerId, key)');
    const end = html.indexOf('window.voiceOnlineQwenSaveConfig = function');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const generic = html.slice(start, end);
    expect(generic.length).toBeGreaterThan(4000);

    // Save: config object built first, key only added as payload.apiKey when non-empty.
    const saveStart = generic.indexOf('window.voiceOnlineGenericSaveConfig = function');
    const clearStart = generic.indexOf('window.voiceOnlineGenericClearKey = function');
    const refreshStart = generic.indexOf('window.voiceOnlineGenericRefreshVoices = function');
    const cloneStart = generic.indexOf('window.voiceOnlineGenericCloneVoice = function');
    const deleteStart = generic.indexOf('window.voiceOnlineGenericDeleteVoice = function');
    expect(saveStart).toBeGreaterThan(0);
    expect(clearStart).toBeGreaterThan(saveStart);
    expect(refreshStart).toBeGreaterThan(clearStart);
    expect(cloneStart).toBeGreaterThan(refreshStart);
    expect(deleteStart).toBeGreaterThan(cloneStart);

    const saveFn = generic.slice(saveStart, clearStart);
    expect(saveFn).toContain('var payload = { config: config };');
    expect(saveFn.indexOf('var payload = { config: config };')).toBeLessThan(saveFn.indexOf('payload.apiKey = keyVal'));
    // IA-03：凭据路径不得写入长期 payload；旧路径仅在 IPC 调用期间短暂持有，调用后立即删除。
    expect(saveFn).toContain('if (keyVal && !_gUseCredentialInput) payload.apiKey = keyVal;');
    expect(saveFn).toContain('delete payload.apiKey;');
    expect(saveFn).toContain('delete _gCredPayload.newSecret;');
    expect(saveFn).toContain('window.api.voiceOnlineProviderSave(pid, payload)');
    expect(saveFn).toContain('if (keyEl) keyEl.value = \'\'');
    expect(saveFn).not.toContain('innerHTML');
    expect(saveFn).not.toMatch(/localStorage|sessionStorage/);
    expect(saveFn).not.toMatch(/state\.(voiceEngine\.)?online[^;]*apiKey\s*=/);
    expect(saveFn).not.toContain('providerConfigs');
    expect(saveFn).not.toContain('apiKey:');
    expect(saveFn).not.toMatch(/console\.(log|info|warn|error)\(/);

    const clearFn = generic.slice(clearStart, refreshStart);
    expect(clearFn).toContain('window.api.voiceOnlineProviderClearKey(pid)');
    expect(clearFn).toContain('if (keyEl) keyEl.value = \'\'');
    expect(clearFn).not.toContain('innerHTML');
    expect(clearFn).not.toMatch(/localStorage|sessionStorage/);

    const refreshFn = generic.slice(refreshStart, cloneStart);
    expect(refreshFn).toContain('window.api.voiceOnlineVoicesList(pid)');
    expect(refreshFn).toContain('ve.online.providerVoices[pid]');
    expect(refreshFn).not.toMatch(/localStorage|sessionStorage/);

    // Clone: checks cloneSpec, file, consent and max size before reading the file;
    // reads it only on click; sends audioBase64 + consent:true; clears inputs after success.
    const cloneFn = generic.slice(cloneStart, deleteStart);
    expect(cloneFn).toContain("if (!cs || cs.supported !== true)");
    expect(cloneFn).toContain("var file = fileEl && fileEl.files && fileEl.files[0];");
    expect(cloneFn).toContain("if (!consentEl || !consentEl.checked)");
    expect(cloneFn).toContain('if (cs.maxBytes && file.size > cs.maxBytes)');
    expect(cloneFn).toContain('new FileReader()');
    expect(cloneFn).toContain('reader.readAsDataURL(file)');
    expect(cloneFn.indexOf('reader.readAsDataURL(file)')).toBeGreaterThan(cloneFn.indexOf('consentEl.checked'));
    expect(cloneFn).toContain('audioBase64: b64');
    expect(cloneFn).toContain('consent: true');
    expect(cloneFn).toContain('fileEl.value = \'\'');
    expect(cloneFn).toContain('consentEl.checked = false');
    expect(cloneFn).toContain('nameEl.value = \'\'');
    expect(cloneFn).not.toContain('innerHTML');
    expect(cloneFn).not.toMatch(/localStorage|sessionStorage/);

    const deleteFn = generic.slice(deleteStart);
    expect(deleteFn).toContain('window.api.voiceOnlineVoiceDelete(pid, vid)');
    expect(deleteFn).toContain('不会删除供应商端音色');
    expect(deleteFn).not.toContain('innerHTML');
  });

  it('keeps legacy Qwen/MiniMax anchors and keeps forbidden provider names out of the renderer', function () {
    const html = read('index.html');
    for (const anchor of [
      'window.voiceOnlineQwenSaveConfig',
      'window.voiceOnlineQwenClearKey',
      'window.voiceOnlineMinimaxSaveConfig',
      'window.voiceOnlineMinimaxClearKey',
      'voiceOnlineMinimaxCancel',
      'veQwenApiKey',
      'veMinimaxApiKey',
      'window.captionCancelVoiceGeneration',
      '当前版本未接入可用的在线语音适配器'
    ]) {
      expect(html, anchor).toContain(anchor);
    }
    expect(html).not.toMatch(/secretsOnlineTtsKey|secretsOnlineTtsSet|secretsOnlineTtsClear|onlineTtsConfig|onlineTtsConfigSave|onlineTtsConfigClear|gpt-4o-mini-tts/i);
    // ElevenLabs may only appear in the legacy-cleanup comment, never in executable renderer code/labels.
    const withoutLineComments = html.replace(/^\s*\/\/.*$/gm, '');
    expect(withoutLineComments).not.toMatch(/elevenlabs/i);
    expect(html).not.toContain('Proivder');
  });
});
