'use strict';

// ROKIT-ONLINE-VOICE-MINIMAX-UX-AND-CREDENTIAL-FIX-002
// 离线测试（临时 SQLite + 内存凭据后端 + Mock HTTP + 前端沙箱）：
// 普通用户可见 UI 精简、MiniMax 中国区账户类型入口、Subscription+CN 元数据登记与更新、
// 旧 keytar 凭据复用（无需重输）、在线语音 Provider 解析、状态检测与 fail-closed。
// 不联网、不读取真实密钥、不调用真实 MiniMax API/TTS/Realtime。

const fs = require('fs');
const path = require('path');
const catalog = require('../electron/ai/capability-catalog');
const { createEnv } = require('./helpers/ai-credential-fixture');
const credentials = require('../electron/voice/credentials');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const p2 = require('./helpers/voice-phase2b-fixtures');

const ROOT = path.resolve(__dirname, '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const scriptBlocks = INDEX.match(/<script>([\s\S]*?)<\/script>/g) || [];
const scriptSrc = (scriptBlocks[scriptBlocks.length - 1] || '').replace(/<\/?script>/g, '');

const SECRET_V1 = 'sk-test-minimax-cn-ux002-v1-0123456789abcdef';
const SECRET_V2 = 'sk-test-minimax-cn-ux002-v2-9876543210fedcba';

const CAP_LLM_CN = 'llm:minimax-cn.chat';
const CAP_TTS_CN = 'tts:minimax-native-cn.content';
const PROVIDER_CN = 'minimax-native-cn';
const PRODUCT_LLM_CN = 'minimax-cn-chat';
const PRODUCT_TTS_CN = 'minimax-t2a-v2-cn';
const PROFILE_CN_HTTP = 'minimax-cn-t2a-v2-http-v1';
const CTX_CN_HTTP = { region: 'cn', endpointProfileId: PROFILE_CN_HTTP, endpointHost: 'api.minimax.cn' };
const CTX_CN_NORTH = { region: 'cn-north', endpointProfileId: PROFILE_CN_HTTP, endpointHost: 'api.minimax.cn' };

function adoptPayload(overrides) {
  return Object.assign({
    sourceKind: 'llm-api-key',
    targetCapabilityId: CAP_LLM_CN,
    productScopeConfirm: [PRODUCT_LLM_CN, PRODUCT_TTS_CN],
    scope: { region: 'cn', accountType: 'subscription' },
    syncSecretIfChanged: true
  }, overrides || {});
}

function makeLegacyEnv(secret) {
  const map = new Map([['llm-api-key', secret || SECRET_V1]]);
  const env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000, legacy: map });
  env.legacyReader.getLlmProviderId = function () { return 'minimax-cn'; };
  return env;
}

function cnHttpConfig() {
  return { region: 'cn', workspaceId: '', modelId: 'speech-2.8-hd', voiceId: 'male-qn-qingse', format: 'mp3', sampleRate: 32000 };
}

function miniMaxSuccess() {
  const audio = p2.makeMp3(10, 3);
  return {
    data: { audio: audio.toString('hex'), status: 2 },
    extra_info: { audio_length: 420, audio_size: audio.length, audio_sample_rate: 32000, audio_channels: 1 },
    trace_id: 'trace-cn-ux002-1',
    base_resp: { status_code: 0, status_msg: 'success' }
  };
}

function makeTts(env) {
  const state = { calls: [] };
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const http = {
    calls: state.calls,
    request: async function (opts) {
      state.calls.push(opts);
      return {
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(miniMaxSuccess()), 'utf8'),
        url: 'https://mock.invalid/',
        attempts: 1
      };
    },
    downloadAudio: async function () { throw new Error('not expected'); }
  };
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    httpClient: http,
    timeoutMs: 5000
  });
  return { tts: tts, legacyBackend: legacyBackend, httpState: state };
}

function readTtsConfigRaw(env) {
  try { return fs.readFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), 'utf8'); } catch (_e) { return ''; }
}

function assertNoPlaintext(env, secret, values) {
  const db = fs.readFileSync(env.dbPath);
  expect(db.includes(Buffer.from(secret, 'utf8'))).toBe(false);
  expect(readTtsConfigRaw(env)).not.toContain(secret);
  for (const v of values || []) {
    expect(JSON.stringify(v)).not.toContain(secret);
  }
  for (const k of env.backend._map.keys()) {
    expect(k.indexOf('Rokit|ai-cred:')).toBe(0);
  }
}

// ---------------------------------------------------------------------------
// 1. 普通用户 UI：可见面板 + 隐藏内部技术面板（底层诊断保留）
// ---------------------------------------------------------------------------
describe('用户界面精简与 MiniMax 中国区账户入口（静态/沙箱）', function () {
  it('在线语音用户面板可见且位于基础操作后；aiUnifiedPanel 与 ai-cred 面板隐藏但内部 DOM 保留', function () {
    const coreIdx = INDEX.indexOf('id="cfgCoreActions"');
    const voicePanelIdx = INDEX.indexOf('id="cfgVoiceUserPanel"');
    const unifiedIdx = INDEX.indexOf('id="aiUnifiedPanel"');
    expect(coreIdx).toBeGreaterThan(0);
    expect(voicePanelIdx).toBeGreaterThan(coreIdx);
    expect(unifiedIdx).toBeGreaterThan(voicePanelIdx);

    const unifiedTag = INDEX.slice(unifiedIdx - 60, unifiedIdx + 40);
    expect(unifiedTag).toContain('display:none');
    expect(INDEX).toMatch(/<div class="cfg-section" id="cfg-sec-ai-cred"[^>]*style="display:none"[^>]*aria-hidden="true"/);

    const voiceStart = INDEX.indexOf('id="cfgVoiceUserPanel"');
    const voiceSlice = INDEX.slice(voiceStart, unifiedIdx);
    expect(voiceSlice).toContain('id="cfgVoiceUserSummary"');
    expect(voiceSlice).toContain('id="cfgMinimaxCnAccountField"');
    expect(voiceSlice).toContain('id="cfgMinimaxAccountType"');
    expect(voiceSlice).toContain('onchange="cfgMinimaxAccountTypeChange()"');
    expect(voiceSlice).toContain('<option value="subscription" selected>Subscription');
    expect(voiceSlice).toContain('<option value="payg">');
    expect(voiceSlice).toContain('区域：中国区（CN）');
    expect(voiceSlice).toContain('不会修改或要求重新输入 API Key');
    expect(voiceSlice).toContain('onclick="cfgVoiceUserRefresh()"');
    expect(voiceSlice).toContain('onclick="cfgVoiceUserOpenConfig()"');
    expect(voiceSlice).toContain('id="cfgVoiceUserMessage"');

    // 普通用户面板不展示内部技术目录/诊断术语。
    for (const banned of ['Resolver', 'pilot', 'legacy-compatible', 'implemented-unavailable', '能力目录', 'issuer', 'runtime']) {
      expect(voiceSlice.indexOf(banned)).toBe(-1);
    }

    // 隐藏不等于删除：原统一配置面板内部 DOM/ID 仍在。
    const unifiedEnd = INDEX.indexOf('id="cfg-sec-ai-cred"', unifiedIdx);
    const unifiedSlice = INDEX.slice(unifiedIdx, unifiedEnd);
    for (const id of [
      'aiUnifiedSummary', 'aiUnifiedTextCap', 'aiUnifiedTextAccount', 'aiUnifiedTextRegion',
      'aiUnifiedTextSecret', 'aiUnifiedVoiceCap', 'aiUnifiedVoiceAccount', 'aiUnifiedVoiceRegion',
      'aiUnifiedVoiceSecret', 'aiUnifiedDiagnostics', 'aiUnifiedMessage'
    ]) {
      expect(unifiedSlice).toContain('id="' + id + '"');
    }
    expect(unifiedSlice).toContain('能力目录与运行时一致性诊断');
    // 底层诊断 IPC 与实现仍在。
    expect(scriptSrc).toContain('aiUnifiedRefresh');
    expect(fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8')).toContain("'ai-capability:diagnostics'");
  });

  it('静态：保存/测试入口复用统一账户类型同步 helper，不重复输入 Key、不新增独立语音 Key 系统', function () {
    expect(scriptSrc).toContain('function _cfgSyncMinimaxCnCredential(provider, hasKey)');
    expect(scriptSrc).toContain("if(provider !== 'minimax-cn' || !hasKey) return null;");
    expect(scriptSrc).toContain("scope:{region:'cn',accountType:accountType}");
    expect(scriptSrc).toContain('syncSecretIfChanged:true');
    expect(scriptSrc).toContain('window.api.aiCredentialAdoptLegacy');
    expect(scriptSrc).toContain('window.api.aiCredentialUpdateScope');
    expect(scriptSrc).toContain("var wantProducts = ['minimax-cn-chat', 'minimax-t2a-v2-cn'];");
    expect(scriptSrc).toContain('function _cfgMinimaxAccountType()');
    // 不新增独立语音 API Key 表单/配置链路。
    const voiceSlice = scriptSrc.slice(scriptSrc.indexOf('function _cfgSyncMinimaxCnCredential'), scriptSrc.indexOf('window.clearCfgKey'));
    expect(voiceSlice).not.toContain('newSecret');
    expect(voiceSlice).not.toContain('secretInput');
    expect(voiceSlice).not.toContain('localStorage');
    expect(voiceSlice).not.toContain('cfgKey');
  });

  it('账户类型字段仅在 MiniMax 中国区 Provider 显示（沙箱）', function () {
    const h = createHarness();
    h.state.settings.provider = 'minimax-cn';
    h.state.settings.base_url = 'https://api.minimax.cn/v1';
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h.window.cfgMinimaxCnSyncVisibility();
    expect(h.getEl('cfgMinimaxCnAccountField').style.display).toBe('');

    h.state.settings.provider = 'deepseek';
    h.state.settings.base_url = 'https://api.deepseek.com/v1';
    h.getEl('cfgBase').value = 'https://api.deepseek.com/v1';
    h.window.cfgMinimaxCnSyncVisibility();
    expect(h.getEl('cfgMinimaxCnAccountField').style.display).toBe('none');

    // 非法/缺失选择值回退为 subscription。
    h.getEl('cfgMinimaxAccountType').value = '';
    expect(h.getEl('cfgVoiceUserMessage').textContent).toBe('');
    h.window.cfgMinimaxAccountTypeChange();
    expect(h.getEl('cfgVoiceUserMessage').textContent).toContain('Subscription');
    h.getEl('cfgMinimaxAccountType').value = 'payg';
    h.window.cfgMinimaxAccountTypeChange();
    expect(h.getEl('cfgVoiceUserMessage').textContent).toContain('Pay-as-you-go');
  });

  it('刷新在线语音状态：展示当前 Provider/模型/可用性或明确原因，未选择时提示，不写 localStorage', async function () {
    const calls = { list: 0, cfg: 0, st: 0, storage: 0 };
    const api = makeApi({
      voiceOnlineListEngines: async function () {
        calls.list++;
        return { ok: true, engines: [{ id: PROVIDER_CN, label: 'MiniMax 语音（中国区）' }] };
      },
      voiceOnlineProviderConfig: async function () {
        calls.cfg++;
        return { ok: true, config: { modelId: 'speech-2.8-hd' } };
      },
      voiceOnlineProviderStatus: async function () {
        calls.st++;
        return { ok: true, status: { ready: true } };
      }
    });
    const h = createHarness({ api: api });
    h.state.voiceEngine = { engineId: '', kind: '', online: { providerId: '' } };
    await h.window.cfgVoiceUserRefresh();
    expect(h.getEl('cfgVoiceUserSummary').textContent).toContain('尚未选择在线语音服务');
    expect(calls.list).toBe(0);

    h.state.voiceEngine = {
      engineId: PROVIDER_CN, kind: 'ONLINE_SERVICE', online: { providerId: PROVIDER_CN },
      enginesCache: [{ id: PROVIDER_CN, label: 'MiniMax 语音（中国区）' }]
    };
    await h.window.cfgVoiceUserRefresh();
    expect(h.getEl('cfgVoiceUserSummary').textContent).toContain('MiniMax 语音（中国区）');
    expect(h.getEl('cfgVoiceUserSummary').textContent).toContain('speech-2.8-hd');
    expect(h.getEl('cfgVoiceUserSummary').textContent).toContain('可用');
    expect(calls.list).toBe(1);
    expect(calls.storage).toBe(0);

    // 未配置 API Key / 账户类型未确认：明确展示原因，不伪造可用。
    const api2 = makeApi({
      voiceOnlineListEngines: async function () { return { ok: true, engines: [] }; },
      voiceOnlineProviderConfig: async function () { return { ok: true, config: {} }; },
      voiceOnlineProviderStatus: async function () { return { ok: true, status: { ready: false, reason: 'account_type_unconfirmed' } }; }
    });
    const h2 = createHarness({ api: api2 });
    h2.state.voiceEngine = { engineId: PROVIDER_CN, kind: 'ONLINE_SERVICE', online: { providerId: PROVIDER_CN } };
    await h2.window.cfgVoiceUserRefresh();
    expect(h2.getEl('cfgVoiceUserSummary').textContent).toContain('请确认账户类型');

    const api3 = makeApi({
      voiceOnlineListEngines: async function () { return { ok: true, engines: [] }; },
      voiceOnlineProviderConfig: async function () { return { ok: true, config: {} }; },
      voiceOnlineProviderStatus: async function () { return { ok: true, status: { ready: false, reason: 'no-api-key' } }; }
    });
    const h3 = createHarness({ api: api3 });
    h3.state.voiceEngine = { engineId: PROVIDER_CN, kind: 'ONLINE_SERVICE', online: { providerId: PROVIDER_CN } };
    await h3.window.cfgVoiceUserRefresh();
    expect(h3.getEl('cfgVoiceUserSummary').textContent).toContain('未配置 API Key');
    expect(h3.getEl('cfgVoiceUserSummary').textContent).not.toContain('可用');
  });

  it('配置在线语音入口：关闭设置、进入 step=13 在线语音引擎页', function () {
    const closedCalls = { count: 0 };
    const h = createHarness();
    h.window.closeSettings = function () { closedCalls.count++; };
    h.window.cfgVoiceUserOpenConfig();
    expect(closedCalls.count).toBe(1);
    expect(h.state.step).toBe(13);
    expect(h.calls.go).toEqual(['flow']);
  });
});

// ---------------------------------------------------------------------------
// 2. 前端沙箱：保存/测试连接按所选账户类型写入托管凭据元数据
// ---------------------------------------------------------------------------
describe('前端保存/测试连接同步 MiniMax 中国区元数据（沙箱）', function () {
  it('已有 API Key（不重新输入）且选择 Subscription：saveCfg 调用 adoptLegacy 传 subscription+cn，无新增凭据/明文', async function () {
    const calls = { adopt: [], updateScope: [], closed: 0, toast: [], setKey: [] };
    const api = makeApi({
      aiCredentialAdoptLegacy: async function (p) {
        calls.adopt.push(p);
        return {
          ok: true,
          credentialId: 'cred_ux002_1',
          credential: { scope: { region: 'cn', accountType: 'subscription', apiProducts: [PRODUCT_LLM_CN, PRODUCT_TTS_CN] } }
        };
      },
      aiCredentialUpdateScope: async function (p) { calls.updateScope.push(p); return { ok: true }; }
    });
    const h = createHarness({ api: api });
    h.state.settings.provider = 'minimax-cn';
    h.state.settings.base_url = 'https://api.minimax.cn/v1';
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h.getEl('cfgModel').value = 'MiniMax-M3.1-Flash';
    h.getEl('cfgKey').value = '';
    h.getEl('cfgMinimaxAccountType').value = 'subscription';
    await h.saveCfg({ preventDefault: function () {} });

    expect(calls.setKey.length).toBe(0);
    expect(calls.adopt.length).toBe(1);
    expect(calls.adopt[0]).toEqual({
      sourceKind: 'llm-api-key',
      targetCapabilityId: CAP_LLM_CN,
      productScopeConfirm: [PRODUCT_LLM_CN, PRODUCT_TTS_CN],
      scope: { region: 'cn', accountType: 'subscription' },
      syncSecretIfChanged: true
    });
    expect(calls.updateScope.length).toBe(0);
    expect(h.calls.closed).toBe(1);
    expect(h.calls.toast[h.calls.toast.length - 1].kind).not.toBe('error');

    // 选择 Pay-as-you-go 时按用户选择传入 payg，仍不写普通配置。
    const calls2 = { adopt: [] };
    const api2 = makeApi({
      aiCredentialAdoptLegacy: async function (p) {
        calls2.adopt.push(p);
        return {
          ok: true,
          credentialId: 'cred_ux002_2',
          credential: { scope: { region: 'cn', accountType: 'payg', apiProducts: [PRODUCT_LLM_CN, PRODUCT_TTS_CN] } }
        };
      }
    });
    const h2 = createHarness({ api: api2 });
    h2.state.settings.provider = 'minimax-cn';
    h2.state.settings.base_url = 'https://api.minimax.cn/v1';
    h2.state.settings.hasApiKey = true;
    h2.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h2.getEl('cfgMinimaxAccountType').value = 'payg';
    await h2.saveCfg({ preventDefault: function () {} });
    expect(calls2.adopt.length).toBe(1);
    expect(calls2.adopt[0].scope).toEqual({ region: 'cn', accountType: 'payg' });
  });

  it('旧凭据元数据为 unknown：saveCfg 登记后调用 updateScope 更新为 subscription/cn（不重输 Key、不传密钥字段）', async function () {
    const calls = { adopt: [], updateScope: [], closed: 0 };
    const api = makeApi({
      aiCredentialAdoptLegacy: async function (p) {
        calls.adopt.push(p);
        return {
          ok: true,
          alreadyMigrated: true,
          credentialId: 'cred_legacy_unknown',
          credential: { scope: { region: 'cn', accountType: 'unknown', apiProducts: [PRODUCT_LLM_CN, PRODUCT_TTS_CN] } }
        };
      },
      aiCredentialUpdateScope: async function (p) { calls.updateScope.push(p); return { ok: true }; }
    });
    const h = createHarness({ api: api });
    h.state.settings.provider = 'minimax-cn';
    h.state.settings.base_url = 'https://api.minimax.cn/v1';
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h.getEl('cfgKey').value = '';
    h.getEl('cfgMinimaxAccountType').value = 'subscription';
    await h.saveCfg({ preventDefault: function () {} });

    expect(calls.adopt.length).toBe(1);
    expect(calls.updateScope.length).toBe(1);
    expect(calls.updateScope[0]).toEqual({
      credentialId: 'cred_legacy_unknown',
      scope: { accountType: 'subscription', region: 'cn' }
    });
    expect(JSON.stringify(calls.updateScope[0])).not.toContain(SECRET_V1);
    expect(Object.keys(calls.updateScope[0].scope).sort()).toEqual(['accountType', 'region']);
    expect(h.calls.closed).toBe(1);
  });

  it('updateScope 失败：saveCfg 不关闭设置/不报成功；testCfg 不调用 generate', async function () {
    const apiSave = makeApi({
      aiCredentialAdoptLegacy: async function () {
        return {
          ok: true,
          credentialId: 'cred_upd_fail',
          credential: { scope: { region: 'cn', accountType: 'unknown', apiProducts: [PRODUCT_LLM_CN, PRODUCT_TTS_CN] } }
        };
      },
      aiCredentialUpdateScope: async function () { return { ok: false, reasonCode: 'operation_conflict' }; }
    });
    const h = createHarness({ api: apiSave });
    h.state.settings.provider = 'minimax-cn';
    h.state.settings.base_url = 'https://api.minimax.cn/v1';
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    await h.saveCfg({ preventDefault: function () {} });
    expect(h.calls.closed).toBe(0);
    expect(h.getEl('cfgStatus').innerHTML).toContain('AI 凭据账户类型更新失败');
    expect(h.getEl('cfgStatus').innerHTML).toContain('operation_conflict');
    expect(h.calls.toast[h.calls.toast.length - 1].kind).toBe('error');

    const gen = { called: 0 };
    const apiTest = makeApi({
      generate: async function () { gen.called++; return '连接成功'; },
      aiCredentialAdoptLegacy: async function () {
        return {
          ok: true,
          credentialId: 'cred_upd_fail_2',
          credential: { scope: { region: 'cn', accountType: 'unknown', apiProducts: [PRODUCT_LLM_CN, PRODUCT_TTS_CN] } }
        };
      },
      aiCredentialUpdateScope: async function () { return { ok: false, errorCode: 'operation_conflict' }; }
    });
    const h2 = createHarness({ api: apiTest });
    h2.state.settings.provider = 'minimax-cn';
    h2.state.settings.base_url = 'https://api.minimax.cn/v1';
    h2.state.settings.hasApiKey = true;
    h2.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    await h2.testCfg();
    expect(gen.called).toBe(0);
    expect(h2.getEl('cfgStatus').innerHTML).toContain('AI 凭据账户类型更新失败');
    expect(h2.getEl('cfgStatus').innerHTML).toContain('operation_conflict');
  });

  it('testCfg：已有 Key + Subscription 同步成功后继续连接测试；adopt 失败仍不继续', async function () {
    const calls = { adopt: [], generate: 0 };
    const api = makeApi({
      generate: async function () { calls.generate++; return '连接成功'; },
      aiCredentialAdoptLegacy: async function (p) {
        calls.adopt.push(p);
        return {
          ok: true,
          credentialId: 'cred_test_ok',
          credential: { scope: { region: 'cn', accountType: 'subscription', apiProducts: [PRODUCT_LLM_CN, PRODUCT_TTS_CN] } }
        };
      }
    });
    const h = createHarness({ api: api });
    h.state.settings.provider = 'minimax-cn';
    h.state.settings.base_url = 'https://api.minimax.cn/v1';
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h.getEl('cfgMinimaxAccountType').value = 'subscription';
    await h.testCfg();
    expect(calls.adopt.length).toBe(1);
    expect(calls.adopt[0].scope).toEqual({ region: 'cn', accountType: 'subscription' });
    expect(calls.generate).toBe(1);
    expect(h.getEl('cfgStatus').innerHTML).toContain('连接成功');

    const gen2 = { called: 0 };
    const apiFail = makeApi({
      generate: async function () { gen2.called++; return '连接成功'; },
      aiCredentialAdoptLegacy: async function () { return { ok: false, reasonCode: 'legacy_source_provider_mismatch' }; }
    });
    const h2 = createHarness({ api: apiFail });
    h2.state.settings.provider = 'minimax-cn';
    h2.state.settings.base_url = 'https://api.minimax.cn/v1';
    h2.state.settings.hasApiKey = true;
    h2.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    await h2.testCfg();
    expect(gen2.called).toBe(0);
    expect(h2.getEl('cfgStatus').innerHTML).toContain('AI 凭据登记失败');
    expect(h2.getEl('cfgStatus').innerHTML).toContain('legacy_source_provider_mismatch');
  });
});

// ---------------------------------------------------------------------------
// 3. 后端：Subscription+CN 登记/旧凭据复用/在线语音解析/状态检测
// ---------------------------------------------------------------------------
describe('MiniMax 中国区 Subscription 凭据与在线语音状态（离线）', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('subscription+cn 登记：旧 keytar 复用、唯一凭据、在线语音 ready 且 auto-reuse，无绑定/无明文', async function () {
    env = makeLegacyEnv(SECRET_V1);
    await env.service.initialize();
    const res = await env.service.adoptLegacy(adoptPayload());
    expect(res.ok).toBe(true);
    expect(res.credentialId).toMatch(/^cred_/);
    const cred = env.registry.getCredential(res.credentialId);
    expect(cred.issuer).toBe('minimax-cn');
    expect(cred.status).toBe('active');
    expect(cred.scope.region).toBe('cn');
    expect(cred.scope.accountType).toBe('subscription');
    expect(cred.scope.apiProducts).toEqual([PRODUCT_LLM_CN, PRODUCT_TTS_CN]);
    expect(cred.scope.productScope).toEqual([PRODUCT_LLM_CN, PRODUCT_TTS_CN]);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(SECRET_V1);
    expect(env.legacyReader.map.size).toBe(1);
    expect(env.registry.listCredentials({}).length).toBe(1);
    expect(env.registry.getBinding('voice:minimax-native-cn', CAP_TTS_CN)).toBeNull();

    // 重复保存幂等：不重复创建、不复制明文。
    const again = await env.service.adoptLegacy(adoptPayload());
    expect(again.ok).toBe(true);
    expect(again.alreadyMigrated).toBe(true);
    expect(again.credentialId).toBe(res.credentialId);
    expect(again.secretSynced).toBe(false);
    expect(env.registry.listCredentials({}).length).toBe(1);
    expect(env.backend._map.size).toBe(1);

    const made = makeTts(env);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    const st = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(st.ready).toBe(true);
    expect(st.reason).toBeNull();
    expect(st.credentialSource).toBe('auto-reuse');
    expect(st.aiCredential.credentialRef).toEqual({ credentialId: res.credentialId, issuer: 'minimax-cn' });

    const pv = env.service.preview({
      capabilityId: CAP_TTS_CN,
      context: CTX_CN_HTTP,
      providerAuthScheme: 'bearer',
      allowPilotLegacyFallback: true
    });
    expect(pv.ok).toBe(true);
    expect(pv.credentialSource).toBe('auto-reuse');
    expect(pv.credentialRef).toEqual({ credentialId: res.credentialId, issuer: 'minimax-cn' });

    const resolved = await env.service.resolveForUse({
      capabilityId: CAP_TTS_CN,
      context: CTX_CN_HTTP,
      providerAuthScheme: 'bearer',
      allowPilotLegacyFallback: true,
      requestKind: 'voice-online-synthesize'
    });
    expect(resolved.ok).toBe(true);
    expect(resolved.credentialSource).toBe('auto-reuse');
    expect(resolved.credentialId).toBe(res.credentialId);
    expect(resolved.secretValue).toBe(SECRET_V1);
    await resolved.release();

    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: '你好，Subscription 验证' } });
    expect(out.ok).toBe(true);
    expect(made.httpState.calls.length).toBe(1);
    expect(made.httpState.calls[0].headers.Authorization).toBe('Bearer ' + SECRET_V1);
    expect(env.registry.getBinding('voice:minimax-native-cn', CAP_TTS_CN)).toBeNull();
    assertNoPlaintext(env, SECRET_V1, [res, again, st, pv, resolved, out]);
  });

  it('旧凭据元数据 unknown：updateScope 为 subscription 后在线语音 ready，版本/明文不变', async function () {
    env = makeLegacyEnv(SECRET_V1);
    await env.service.initialize();
    const adopted = await env.service.adoptLegacy(adoptPayload({ scope: { region: 'cn', accountType: 'unknown' } }));
    expect(adopted.ok).toBe(true);
    const credId = adopted.credentialId;
    const made = makeTts(env);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });

    const before = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(before.ready).toBe(false);
    expect(before.reason).toBe('account_type_unconfirmed');
    expect(before.reason).not.toBe('no-api-key');
    expect(before.credentialSource).toBe('auto-reuse');

    const upd = env.service.updateScope({ credentialId: credId, scope: { accountType: 'subscription', region: 'cn' } });
    expect(upd.ok).toBe(true);
    const afterCred = env.registry.getCredential(credId);
    expect(afterCred.scope.accountType).toBe('subscription');
    expect(afterCred.scope.region).toBe('cn');
    expect(afterCred.scope.apiProducts).toEqual([PRODUCT_LLM_CN, PRODUCT_TTS_CN]);
    expect(afterCred.credentialVersion).toBe(1);
    expect(afterCred.activeSecretVersion).toBe(1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(SECRET_V1);

    const after = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(after.ready).toBe(true);
    expect(after.reason).toBeNull();
    expect(after.credentialSource).toBe('auto-reuse');
    expect(JSON.stringify({ upd: upd, after: after })).not.toContain(SECRET_V1);
    assertNoPlaintext(env, SECRET_V1, [adopted, before, upd, after]);
  });

  it('重新保存新 Key：轮换同一凭据（subscription 保持），不新建/不复制明文', async function () {
    env = makeLegacyEnv(SECRET_V1);
    await env.service.initialize();
    const first = await env.service.adoptLegacy(adoptPayload());
    expect(first.ok).toBe(true);
    const credId = first.credentialId;

    env.legacyReader.map.set('llm-api-key', SECRET_V2);
    const synced = await env.service.adoptLegacy(adoptPayload());
    expect(synced.ok).toBe(true);
    expect(synced.alreadyMigrated).toBe(true);
    expect(synced.secretSynced).toBe(true);
    expect(synced.credentialId).toBe(credId);
    const cred = env.registry.getCredential(credId);
    expect(cred.credentialVersion).toBe(2);
    expect(cred.activeSecretVersion).toBe(2);
    expect(cred.scope.accountType).toBe('subscription');
    expect(cred.scope.region).toBe('cn');
    expect(env.registry.listCredentials({}).length).toBe(1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v2')).toBe(SECRET_V2);
    expect(env.backend._map.has('Rokit|ai-cred:' + credId + ':v1')).toBe(false);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(SECRET_V2);
    assertNoPlaintext(env, SECRET_V2, [first, synced]);
  });

  it('fail-closed：无凭据 / 区域不符 / 产品不符 / 已撤销均不 ready 且不发起请求', async function () {
    // 无凭据
    env = makeLegacyEnv(SECRET_V1);
    await env.service.initialize();
    const made = makeTts(env);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    const noCred = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(noCred.ready).toBe(false);
    expect(noCred.reason).toBe('no-api-key');
    expect((await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'none' } })).ok).toBe(false);
    expect(made.httpState.calls.length).toBe(0);

    // 区域不符（凭据 cn <-> 上下文 cn-north）
    const adopted = await env.service.adoptLegacy(adoptPayload());
    expect(adopted.ok).toBe(true);
    const pvRegion = env.service.preview({
      capabilityId: CAP_TTS_CN,
      context: CTX_CN_NORTH,
      providerAuthScheme: 'bearer',
      allowPilotLegacyFallback: true
    });
    expect(pvRegion.ok).toBe(false);
    expect(pvRegion.reasonCode).toBe('scope_mismatch');
    expect(pvRegion.scopeDetail.field).toBe('region');

    // 产品不符（未确认语音产品）
    await env.service.revoke({ credentialId: adopted.credentialId, opId: 'op_ux002_rev_1' });
    const narrow = await env.service.adoptLegacy(adoptPayload({ productScopeConfirm: [PRODUCT_LLM_CN] }));
    expect(narrow.ok).toBe(true);
    const prodSt = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(prodSt.ready).toBe(false);
    expect(prodSt.reason).toBe('scope_mismatch');
    expect(prodSt.credentialSource).toBe('auto-reuse');
    expect((await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'product' } })).ok).toBe(false);
    expect(made.httpState.calls.length).toBe(0);

    // 已撤销
    await env.service.revoke({ credentialId: narrow.credentialId, opId: 'op_ux002_rev_2' });
    const revSt = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(revSt.ready).toBe(false);
    const denied = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'revoked' } });
    expect(denied.ok).toBe(false);
    expect(made.httpState.calls.length).toBe(0);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(SECRET_V1);
    assertNoPlaintext(env, SECRET_V1, [noCred, pvRegion, prodSt, revSt, denied]);
  });

  it('能力目录与文字保护：计数不漂移、策略未放宽、llm.js 与文字发送未改', function () {
    expect(catalog.assertCatalogIntegrity()).toEqual({ ok: true, issues: [] });
    expect(catalog.listCapabilities().length).toBe(51);
    expect(catalog.listCapabilities({ pilotOnly: true }).length).toBe(19);
    const tts = catalog.getCapability(CAP_TTS_CN);
    expect(tts.reusable).toBe(true);
    expect(tts.requirements.allowedAccountTypes).toEqual(['payg', 'subscription']);
    const llmCn = catalog.getCapability(CAP_LLM_CN);
    expect(llmCn.reusable).toBe(false);
    expect(llmCn.requirements.allowedAccountTypes).toEqual(['payg', 'subscription', 'unknown']);

    const llmSrc = fs.readFileSync(path.join(ROOT, 'electron', 'llm.js'), 'utf8');
    expect(llmSrc).toContain('secretsModule.getApiKey()');
    const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    expect(mainSrc).not.toMatch(/aiCredentialService\.(adoptLegacy|secretInput)\(/);
    // 首页文字发送路径未被本任务改动（仍走既有 sendChatMsg）。
    expect(scriptSrc).toContain('window.sendChatMsg');
  });
});

// ---------------------------------------------------------------------------
// 前端沙箱辅助
// ---------------------------------------------------------------------------
function pickFunction(name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('未找到函数: ' + name);
  const startIdx = m.index;
  let i = scriptSrc.indexOf('{', startIdx);
  let depth = 1;
  i++;
  while (i < scriptSrc.length && depth > 0) {
    const ch = scriptSrc[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return scriptSrc.slice(startIdx, i);
}

function pickWindowFn(name) {
  const re = new RegExp('window\\.' + name + '\\s*=\\s*(async\\s+)?function\\s*\\(', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('未找到 window.' + name);
  const fnStart = scriptSrc.indexOf('function', m.index);
  let i = scriptSrc.indexOf('{', fnStart);
  let depth = 1;
  i++;
  while (i < scriptSrc.length && depth > 0) {
    const ch = scriptSrc[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return (m[1] ? 'async ' : '') + scriptSrc.slice(fnStart, i);
}

function makeEl(id) {
  const classes = new Set();
  const el = {
    id: id, value: '', innerHTML: '', textContent: '', title: '', disabled: false,
    onclick: null, style: {}, _classes: classes, _statusText: { textContent: '' }, _dot: { style: {} },
    classList: {
      add: function () { Array.prototype.forEach.call(arguments, function (c) { classes.add(c); }); },
      remove: function () { Array.prototype.forEach.call(arguments, function (c) { classes.delete(c); }); },
      contains: function (c) { return classes.has(c); },
      toggle: function () {}
    },
    querySelector: function (sel) {
      if (sel === '.api-status-text') return el._statusText;
      if (sel === '.ai-dot') return el._dot;
      return null;
    },
    querySelectorAll: function () { return []; },
    focus: function () {}, select: function () {}, scrollIntoView: function () {},
    setAttribute: function () {}, addEventListener: function () {}, contains: function () { return false; }
  };
  return el;
}

function makeApi(overrides) {
  const storage = { key: '', hasKey: false };
  const api = {
    saveSettings: async function (p) { return { base_url: p.base_url, model: p.model, provider: p.provider }; },
    getSettings: async function () { return {}; },
    secretsSetApiKey: async function (k) { storage.key = k; storage.hasKey = true; return { ok: true, persisted: true }; },
    secretsClearApiKey: async function () { storage.key = ''; storage.hasKey = false; return { ok: true }; },
    secretsStatus: async function () { return { hasNative: true, hasApiKey: storage.hasKey, keytarError: '' }; },
    generate: async function () { return '连接成功'; }
  };
  return Object.assign(api, overrides || {});
}

function createHarness(opts) {
  opts = opts || {};
  const elements = new Map();
  function getEl(id) {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  }
  const document = {
    getElementById: getEl,
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    addEventListener: function () {}
  };
  const calls = { toast: [], closed: 0, go: [], flow: 0 };
  const api = opts.api || null;
  const window = { api: api };
  const state = {
    settings: { provider: '', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hasApiKey: false },
    messages: [], chatContext: [], _chatEpoch: 0, _chatSending: false, _cfgAdvanced: {},
    step: 0, voiceEngine: null
  };
  const MODEL_PROVIDERS = [
    { id: 'custom', name: '自定义', brand: 'OpenAI 兼容端点', base_url: '', model: '' },
    { id: 'deepseek', name: 'DeepSeek', brand: '深度求索', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    { id: 'minimax-cn', name: 'MiniMax 中国区', brand: 'MiniMax', base_url: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash' }
  ];
  const toast = function (msg, kind) { calls.toast.push({ msg: msg, kind: kind }); };
  const esc = function (s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  const noop = function () {};
  const go = function (r) { calls.go.push(r); };
  const renderFlow = function () { calls.flow++; };
  const setApiKeyStatus = function (kind, msg) {
    var s = getEl('cfgKeyStatus');
    ['validating', 'ok', 'bad', 'show'].forEach(function (c) { s.classList.remove(c); });
    if (kind) s.classList.add(kind, 'show');
    var t = s.querySelector('.api-status-text');
    if (t) t.textContent = msg || '';
  };
  const decls = [
    'cleanAiError', 'normBaseUrl', 'hasApi', 'persistSettings', 'matchProviderId',
    'resolveProviderForBase', 'renderApiKeyStatus', 'refreshApiKeyStatus', 'loadStored', 'setChatSending',
    '_cfgMinimaxProviderNow', '_cfgMinimaxCnSyncVisibility', '_cfgMinimaxAccountType'
  ].map(pickFunction).join('\n') + '\n' + 'async ' + pickFunction('_cfgSyncMinimaxCnCredential');
  const winFns = [
    'saveCfg', 'testCfg', 'cfgMinimaxCnSyncVisibility', 'cfgMinimaxAccountTypeChange',
    'cfgVoiceUserRefresh', 'cfgVoiceUserOpenConfig'
  ].map(function (n) {
    return 'window.' + n + ' = ' + pickWindowFn(n) + ';';
  }).join('\n');
  const factory = new Function(
    'window', 'document', 'state', 'MODEL_PROVIDERS', 'toast', 'renderFlow', 'pushAI', 'pushUser',
    'esc', 'noteModel', 'closeSettings', 'hideSlashPop', 'confirm', 'setApiKeyStatus',
    '_SLASH_CMDS', '_apiKeyDebounce', '_apiKeyCur', 'go',
    decls + '\n' + winFns + '\nreturn { saveCfg: window.saveCfg, testCfg: window.testCfg };'
  );
  factory(
    window, document, state, MODEL_PROVIDERS, toast, renderFlow, noop, noop,
    esc, noop, function () { calls.closed++; }, noop, function () { return true; }, setApiKeyStatus,
    [], null, 0, go
  );
  return {
    window: window, document: document, state: state, calls: calls, getEl: getEl,
    saveCfg: window.saveCfg, testCfg: window.testCfg, onGo: go
  };
}
