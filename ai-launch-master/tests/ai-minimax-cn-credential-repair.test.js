'use strict';

// ROKIT-ONLINE-VOICE-MINIMAX-CREDENTIAL-REPAIR-001
// 离线测试（临时 SQLite + 内存凭据后端 + Mock HTTP + 前端沙箱），不联网、不读取真实密钥。
// 覆盖：经典 AI 模型保存/测试/清除同步 Registry、现有 llm-api-key 登记无需重输、
// 唯一 auto-reuse 候选、preview/resolveForUse、getProviderStatus 可用性、
// 重新保存轮换、重复保存幂等、同步失败不报成功、fail-closed 矩阵、无明文泄露、
// 旧 llm-api-key 槽位保留。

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

const SECRET_V1 = 'sk-test-minimax-cn-repair-v1-0123456789abcdef';
const SECRET_V2 = 'sk-test-minimax-cn-repair-v2-9876543210fedcba';
const GLOBAL_SECRET = 'sk-test-minimax-global-repair-0123456789abcdef';

const CAP_LLM_CN = 'llm:minimax-cn.chat';
const CAP_LLM_GLOBAL = 'llm:minimax.chat';
const CAP_TTS_CN = 'tts:minimax-native-cn.content';
const PROVIDER_CN = 'minimax-native-cn';
const PRODUCT_LLM_CN = 'minimax-cn-chat';
const PRODUCT_TTS_CN = 'minimax-t2a-v2-cn';
const PRODUCT_LLM_GLOBAL = 'minimax-openai-chat';
const PROFILE_CN_HTTP = 'minimax-cn-t2a-v2-http-v1';
const CTX_CN_HTTP = { region: 'cn', endpointProfileId: PROFILE_CN_HTTP, endpointHost: 'api.minimax.cn' };
const CTX_CN_NORTH = { region: 'cn-north', endpointProfileId: PROFILE_CN_HTTP, endpointHost: 'api.minimax.cn' };

function adoptPayload(overrides) {
  return Object.assign({
    sourceKind: 'llm-api-key',
    targetCapabilityId: CAP_LLM_CN,
    productScopeConfirm: [PRODUCT_LLM_CN, PRODUCT_TTS_CN],
    scope: { region: 'cn', accountType: 'subscription' }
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
    trace_id: 'trace-cn-repair-1',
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
  // 内存后端仅允许 ai-cred:* 槽位持有明文，不写 llm-api-key 槽位。
  for (const k of env.backend._map.keys()) {
    expect(k.indexOf('Rokit|ai-cred:')).toBe(0);
  }
}

// ---------------------------------------------------------------------------
// 1. 现有 llm-api-key 登记（主进程受控读取，无需重输）与 Scope 完整性
// ---------------------------------------------------------------------------
describe('经典 llm-api-key → AI Credential Registry（离线）', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('现有 keytar llm-api-key 经 adoptLegacy 登记，Scope 准确、旧槽位保留、无明文泄露', async function () {
    env = makeLegacyEnv(SECRET_V1);
    await env.service.initialize();
    const res = await env.service.adoptLegacy(adoptPayload());
    expect(res.ok).toBe(true);
    expect(res.credentialId).toMatch(/^cred_/);
    const cred = env.registry.getCredential(res.credentialId);
    expect(cred.issuer).toBe('minimax-cn');
    expect(cred.status).toBe('active');
    expect(cred.authScheme).toBe('bearer');
    expect(cred.scope.region).toBe('cn');
    expect(cred.scope.accountType).toBe('subscription');
    expect(cred.scope.workspaceId).toBeNull();
    expect(cred.scope.apiProducts).toEqual([PRODUCT_LLM_CN, PRODUCT_TTS_CN]);
    expect(cred.scope.productScope).toEqual([PRODUCT_LLM_CN, PRODUCT_TTS_CN]);
    expect(cred.legacyOrigin.sourceKind).toBe('llm-api-key');
    expect(cred.legacyOrigin.account).toBe('llm-api-key');
    // 旧 keytar 槽位原样保留（仍可供 llm.js 使用）。
    expect(env.legacyReader.map.get('llm-api-key')).toBe(SECRET_V1);
    expect(env.legacyReader.map.size).toBe(1);
    // 登记不复制额外凭据/绑定到语音能力。
    expect(env.registry.listCredentials({}).length).toBe(1);
    expect(env.registry.getBinding('voice:minimax-native-cn', CAP_TTS_CN)).toBeNull();
    assertNoPlaintext(env, SECRET_V1, [res]);
  });

  it('经典保存前端路径：saveCfg 在设置/Key 保存后调用 aiCredentialAdoptLegacy 精确 payload（subscription）', async function () {
    const calls = { adopt: [], closed: 0, toast: [], scopeUpdate: [] };
    const api = makeApi({
      aiCredentialAdoptLegacy: async function (p) {
        calls.adopt.push(p);
        return {
          ok: true,
          credentialId: 'cred_classic_1',
          credential: { scope: { region: 'cn', accountType: 'subscription', apiProducts: [PRODUCT_LLM_CN, PRODUCT_TTS_CN] } }
        };
      },
      aiCredentialUpdateScope: async function (p) { calls.scopeUpdate.push(p); return { ok: true }; }
    });
    const setCalls = [];
    const origSet = api.secretsSetApiKey;
    api.secretsSetApiKey = async function (k) { setCalls.push(k); return origSet(k); };
    const h = createHarness({ api: api });
    h.state.settings.provider = 'minimax-cn';
    h.state.settings.base_url = 'https://api.minimax.cn/v1';
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h.getEl('cfgModel').value = 'MiniMax-M3.1-Flash';
    h.getEl('cfgKey').value = SECRET_V1;
    calls.closed = h.calls.closed;
    await h.saveCfg({ preventDefault: function () {} });
    expect(setCalls).toEqual([SECRET_V1]);
    expect(calls.adopt.length).toBe(1);
    expect(calls.adopt[0]).toEqual({
      sourceKind: 'llm-api-key',
      targetCapabilityId: CAP_LLM_CN,
      productScopeConfirm: [PRODUCT_LLM_CN, PRODUCT_TTS_CN],
      scope: { region: 'cn', accountType: 'subscription' },
      syncSecretIfChanged: true
    });
    expect(calls.scopeUpdate.length).toBe(0);
    expect(h.calls.closed).toBe(1);
    const lastToast = h.calls.toast[h.calls.toast.length - 1];
    expect(lastToast.kind).not.toBe('error');
    expect(lastToast.msg).toContain('已保存');
  });

  it('经典保存/测试路径：同步失败时不报整体成功（不关闭设置 / 不调用 generate）', async function () {
    const apiFail = makeApi({
      aiCredentialAdoptLegacy: async function () { return { ok: false, reasonCode: 'legacy_source_provider_mismatch' }; }
    });
    const h1 = createHarness({ api: apiFail });
    h1.state.settings.provider = 'minimax-cn';
    h1.state.settings.base_url = 'https://api.minimax.cn/v1';
    h1.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    h1.getEl('cfgKey').value = SECRET_V1;
    await h1.saveCfg({ preventDefault: function () {} });
    expect(h1.calls.closed).toBe(0);
    expect(h1.getEl('cfgStatus').innerHTML).toContain('AI 凭据登记失败');
    expect(h1.getEl('cfgStatus').innerHTML).toContain('legacy_source_provider_mismatch');
    expect(h1.calls.toast[h1.calls.toast.length - 1].kind).toBe('error');

    const generate = { called: 0 };
    const apiTest = makeApi({
      generate: async function () { generate.called += 1; return '连接成功'; },
      aiCredentialAdoptLegacy: async function () { return { ok: false, errorCode: 'operation_conflict' }; }
    });
    const h2 = createHarness({ api: apiTest });
    h2.state.settings.provider = 'minimax-cn';
    h2.state.settings.base_url = 'https://api.minimax.cn/v1';
    h2.state.settings.hasApiKey = true;
    h2.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    await h2.testCfg();
    expect(generate.called).toBe(0);
    expect(h2.getEl('cfgStatus').innerHTML).toContain('AI 凭据登记失败');
    expect(h2.getEl('cfgStatus').innerHTML).toContain('operation_conflict');
  });

  it('经典保存测试路径：同步成功后继续连接测试', async function () {
    const calls = { adopt: 0, generate: 0 };
    const api = makeApi({
      generate: async function () { calls.generate += 1; return '连接成功'; },
      aiCredentialAdoptLegacy: async function () {
        calls.adopt += 1;
        return {
          ok: true,
          credentialId: 'cred_x',
          credential: { scope: { region: 'cn', accountType: 'subscription', apiProducts: [PRODUCT_LLM_CN, PRODUCT_TTS_CN] } }
        };
      }
    });
    const h = createHarness({ api: api });
    h.state.settings.provider = 'minimax-cn';
    h.state.settings.base_url = 'https://api.minimax.cn/v1';
    h.state.settings.hasApiKey = true;
    h.getEl('cfgBase').value = 'https://api.minimax.cn/v1';
    await h.testCfg();
    expect(calls.adopt).toBe(1);
    expect(calls.generate).toBe(1);
    expect(h.getEl('cfgStatus').innerHTML).toContain('连接成功');
  });

  it('经典清除路径：撤销 Registry 中 minimax-cn 的 llm-api-key 活跃凭据；撤销失败显示部分失败', async function () {
    const calls = { revoke: [] };
    const api = makeApi({
      aiCredentialList: async function () {
        return {
          ok: true,
          credentials: [
            { credentialId: 'cred_cn_1', issuer: 'minimax-cn', status: 'active', legacyOrigin: { sourceKind: 'llm-api-key' } },
            { credentialId: 'cred_other', issuer: 'minimax-cn', status: 'active', legacyOrigin: { sourceKind: 'voice-legacy' } },
            { credentialId: 'cred_global', issuer: 'minimax-global', status: 'active', legacyOrigin: { sourceKind: 'llm-api-key' } }
          ]
        };
      },
      aiCredentialRevoke: async function (p) { calls.revoke.push(p); return { ok: true }; }
    });
    const h = createHarness({ api: api });
    h.state.settings.provider = 'minimax-cn';
    h.state.settings.hasApiKey = true;
    await h.clearCfgKey();
    expect(calls.revoke).toEqual([{ credentialId: 'cred_cn_1' }]);
    expect(h.calls.toast[h.calls.toast.length - 1].kind).toBe('ok');

    const apiFail = makeApi({
      aiCredentialList: async function () {
        return { ok: true, credentials: [{ credentialId: 'cred_cn_1', issuer: 'minimax-cn', status: 'active', legacyOrigin: { sourceKind: 'llm-api-key' } }] };
      },
      aiCredentialRevoke: async function () { return { ok: false, reasonCode: 'operation_conflict' }; }
    });
    const h2 = createHarness({ api: apiFail });
    h2.state.settings.provider = 'minimax-cn';
    h2.state.settings.hasApiKey = true;
    await h2.clearCfgKey();
    const last = h2.calls.toast[h2.calls.toast.length - 1];
    expect(last.kind).toBe('error');
    expect(last.msg).toContain('清除部分完成');
    expect(last.msg).toContain('operation_conflict');
    expect(last.msg).not.toBe('API Key 已清除');
  });
});

// ---------------------------------------------------------------------------
// 2. consumerStatus / preview / resolveForUse / getProviderStatus
// ---------------------------------------------------------------------------
describe('唯一 auto-reuse 候选 → 在线语音可用性（离线）', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('未知账户类型：不再误报 no-api-key；显式改为 payg 后语音 ready 且 credentialSource=auto-reuse', async function () {
    env = makeLegacyEnv(SECRET_V1);
    await env.service.initialize();
    const adopted = await env.service.adoptLegacy(adoptPayload({ scope: { region: 'cn', accountType: 'unknown' } }));
    expect(adopted.ok).toBe(true);
    const credId = adopted.credentialId;
    const made = makeTts(env);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });

    // 未知账户类型：唯一候选命中 auto-reuse，但被语音能力的账户类型策略阻断。
    const stUnknown = env.service.consumerStatus({
      capabilityId: CAP_TTS_CN,
      providerAuthScheme: 'bearer',
      includeLegacyStatus: true,
      legacyStatus: { configured: false }
    }, CTX_CN_HTTP);
    expect(stUnknown.ok).toBe(true);
    expect(stUnknown.credentialSource).toBe('auto-reuse');
    expect(stUnknown.blocking).toBe(true);
    expect(stUnknown.reasonCode).toBe('account_type_unconfirmed');

    const uiUnknown = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(uiUnknown.ready).toBe(false);
    expect(uiUnknown.reason).toBe('account_type_unconfirmed');
    expect(uiUnknown.reason).not.toBe('no-api-key');
    expect(uiUnknown.credentialSource).toBe('auto-reuse');

    // 显式元数据更新（用户确认账户类型）后：唯一候选、语音 ready。
    const upd = env.service.updateScope({ credentialId: credId, scope: { accountType: 'payg' } });
    expect(upd.ok).toBe(true);
    expect(env.registry.getCredential(credId).scope.accountType).toBe('payg');
    expect(env.registry.getCredential(credId).scope.region).toBe('cn');
    expect(env.registry.getCredential(credId).scope.apiProducts).toEqual([PRODUCT_LLM_CN, PRODUCT_TTS_CN]);

    const stReady = env.service.consumerStatus({
      capabilityId: CAP_TTS_CN,
      providerAuthScheme: 'bearer',
      includeLegacyStatus: true,
      legacyStatus: { configured: false }
    }, CTX_CN_HTTP);
    expect(stReady.ok).toBe(true);
    expect(stReady.blocking).toBe(false);
    expect(stReady.reasonCode).toBeNull();
    expect(stReady.credentialSource).toBe('auto-reuse');
    expect(stReady.credentialRef).toEqual({ credentialId: credId, issuer: 'minimax-cn' });

    const pv = env.service.preview({
      capabilityId: CAP_TTS_CN,
      context: CTX_CN_HTTP,
      providerAuthScheme: 'bearer',
      allowPilotLegacyFallback: true
    });
    expect(pv.ok).toBe(true);
    expect(pv.credentialSource).toBe('auto-reuse');
    expect(pv.credentialRef).toEqual({ credentialId: credId, issuer: 'minimax-cn' });

    const resolved = await env.service.resolveForUse({
      capabilityId: CAP_TTS_CN,
      context: CTX_CN_HTTP,
      providerAuthScheme: 'bearer',
      allowPilotLegacyFallback: true,
      requestKind: 'voice-online-synthesize'
    });
    expect(resolved.ok).toBe(true);
    expect(resolved.credentialSource).toBe('auto-reuse');
    expect(resolved.credentialId).toBe(credId);
    expect(resolved.secretValue).toBe(SECRET_V1);
    await resolved.release();

    const uiReady = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(uiReady.ready).toBe(true);
    expect(uiReady.reason).toBeNull();
    expect(uiReady.credentialSource).toBe('auto-reuse');
    expect(uiReady.aiCredential.credentialRef).toEqual({ credentialId: credId, issuer: 'minimax-cn' });

    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: '你好，修复验证' } });
    expect(out.ok).toBe(true);
    expect(made.httpState.calls.length).toBe(1);
    expect(made.httpState.calls[0].headers.Authorization).toBe('Bearer ' + SECRET_V1);

    // 文本能力本身仍绑定同一凭据且可用。
    const textPv = env.service.preview({
      capabilityId: CAP_LLM_CN,
      credentialRef: { credentialId: credId, issuer: 'minimax-cn' },
      providerId: 'minimax-cn'
    });
    expect(textPv.ok).toBe(true);

    // 自动复用未创建语音绑定、未复制凭据；旧 keytar 槽位未改。
    expect(env.registry.getBinding('voice:minimax-native-cn', CAP_TTS_CN)).toBeNull();
    expect(env.registry.listCredentials({}).length).toBe(1);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(SECRET_V1);
    assertNoPlaintext(env, SECRET_V1, [stUnknown, stReady, pv, resolved, uiUnknown, uiReady, out]);
  });

  it('重新保存轮换：旧槽位新值经 syncSecretIfChanged 轮换同凭据；相同值重复保存幂等不重复创建', async function () {
    env = makeLegacyEnv(SECRET_V1);
    await env.service.initialize();
    const first = await env.service.adoptLegacy(adoptPayload());
    expect(first.ok).toBe(true);
    const credId = first.credentialId;

    // 相同密钥重复保存：alreadyMigrated 且不轮换。
    const dup = await env.service.adoptLegacy(adoptPayload({ syncSecretIfChanged: true }));
    expect(dup.ok).toBe(true);
    expect(dup.alreadyMigrated).toBe(true);
    expect(dup.secretSynced).toBe(false);
    expect(dup.credentialId).toBe(credId);
    expect(env.registry.getCredential(credId).credentialVersion).toBe(1);
    expect(env.registry.listCredentials({}).length).toBe(1);
    expect(env.backend._map.size).toBe(1);

    // 用户修改 Key 后重新保存：轮换同一凭据，不新建。
    env.legacyReader.map.set('llm-api-key', SECRET_V2);
    const synced = await env.service.adoptLegacy(adoptPayload({ syncSecretIfChanged: true }));
    expect(synced.ok).toBe(true);
    expect(synced.alreadyMigrated).toBe(true);
    expect(synced.secretSynced).toBe(true);
    expect(synced.credentialId).toBe(credId);
    const after = env.registry.getCredential(credId);
    expect(after.credentialVersion).toBe(2);
    expect(after.activeSecretVersion).toBe(2);
    expect(env.registry.listCredentials({}).length).toBe(1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v2')).toBe(SECRET_V2);
    expect(env.backend._map.has('Rokit|ai-cred:' + credId + ':v1')).toBe(false);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(SECRET_V2);

    // 再次重复保存：仍幂等。
    const dup2 = await env.service.adoptLegacy(adoptPayload({ syncSecretIfChanged: true }));
    expect(dup2.ok).toBe(true);
    expect(dup2.secretSynced).toBe(false);
    expect(env.registry.getCredential(credId).credentialVersion).toBe(2);
    expect(env.registry.listCredentials({}).length).toBe(1);
    assertNoPlaintext(env, SECRET_V2, [first, dup, synced, dup2]);
  });

  it('同步失败不假报成功：旧槽位缺失或新版本写入失败时返回 ok=false 且不改变活跃版本', async function () {
    env = makeLegacyEnv(SECRET_V1);
    await env.service.initialize();
    const first = await env.service.adoptLegacy(adoptPayload());
    expect(first.ok).toBe(true);
    const credId = first.credentialId;

    // 旧槽位缺失。
    env.legacyReader.map.delete('llm-api-key');
    const missing = await env.service.adoptLegacy(adoptPayload({ syncSecretIfChanged: true }));
    expect(missing.ok).toBe(false);
    expect(missing.reasonCode).toBe('legacy_secret_missing');
    expect(env.registry.getCredential(credId).credentialVersion).toBe(1);

    // 新密钥写入失败。
    env.legacyReader.map.set('llm-api-key', SECRET_V2);
    env.backend._state.failSet = true;
    const failed = await env.service.adoptLegacy(adoptPayload({ syncSecretIfChanged: true }));
    env.backend._state.failSet = false;
    expect(failed.ok).toBe(false);
    expect(env.registry.getCredential(credId).credentialVersion).toBe(1);
    expect(env.registry.getCredential(credId).activeSecretVersion).toBe(1);
    expect(env.backend._map.get('Rokit|ai-cred:' + credId + ':v1')).toBe(SECRET_V1);
    expect(JSON.stringify(failed)).not.toContain(SECRET_V2);
  });
});

// ---------------------------------------------------------------------------
// 3. Fail-closed 矩阵
// ---------------------------------------------------------------------------
describe('Minimax 中国区凭据 fail-closed（离线）', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('无凭据：语音不 ready、不发起请求', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    const st = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(st.ready).toBe(false);
    expect(st.reason).toBe('no-api-key');
    const pv = env.service.preview({ capabilityId: CAP_TTS_CN, context: CTX_CN_HTTP, providerAuthScheme: 'bearer', allowPilotLegacyFallback: true });
    expect(pv.ok).toBe(false);
    const out = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'no cred' } });
    expect(out.ok).toBe(false);
    expect(made.httpState.calls.length).toBe(0);
  });

  it('凭据撤销后 fail-closed；撤销后重新保存可重新登记新凭据且旧槽位保留', async function () {
    env = makeLegacyEnv(SECRET_V1);
    await env.service.initialize();
    const first = await env.service.adoptLegacy(adoptPayload());
    expect(first.ok).toBe(true);
    env.service.updateScope({ credentialId: first.credentialId, scope: { accountType: 'payg' } });
    const made = makeTts(env);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });
    expect((await made.tts.getProviderStatus(PROVIDER_CN)).ready).toBe(true);

    const rev = await env.service.revoke({ credentialId: first.credentialId, opId: 'op_rev_repair_1' });
    expect(rev.ok).toBe(true);
    expect(env.registry.getCredential(first.credentialId).status).toBe('revoked');

    const textSt = env.service.consumerStatus({ capabilityId: CAP_LLM_CN, context: {} });
    expect(textSt.ok).toBe(true);
    expect(textSt.blocking).toBe(true);
    expect(textSt.reasonCode).toBe('credential_revoked');

    const voiceSt = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(voiceSt.ready).toBe(false);
    const denied = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'revoked' } });
    expect(denied.ok).toBe(false);
    expect(made.httpState.calls.length).toBe(0);
    expect(JSON.stringify(denied)).not.toContain(SECRET_V1);
    // 旧 keytar 槽位未被撤销流程删除。
    expect(env.legacyReader.map.get('llm-api-key')).toBe(SECRET_V1);

    // 重新保存：重新创建活跃凭据（不会复用 revoked 凭据）。
    const again = await env.service.adoptLegacy(adoptPayload({ syncSecretIfChanged: true }));
    expect(again.ok).toBe(true);
    expect(again.credentialId).not.toBe(first.credentialId);
    expect(env.registry.getCredential(first.credentialId).status).toBe('revoked');
    const active = env.registry.listCredentials({ issuer: 'minimax-cn', status: 'active' });
    expect(active.length).toBe(1);
    expect(active[0].credentialId).toBe(again.credentialId);
    expect(active[0].scope.accountType).toBe('subscription');
    expect(env.registry.listCredentials({}).length).toBe(2);
  });

  it('跨 issuer 不复用；跨区域、产品不匹配、多候选均 fail-closed', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    await made.tts.saveProvider(PROVIDER_CN, { config: cnHttpConfig() });

    // 跨 issuer：Global 凭据不得被中国区语音复用（无中国区凭据前）。
    const g = await env.service.secretInput({
      action: 'create',
      capabilityId: CAP_LLM_GLOBAL,
      newSecret: GLOBAL_SECRET,
      productScopeConfirm: [PRODUCT_LLM_GLOBAL],
      scope: { region: 'global', accountType: 'payg' },
      opId: 'op_global_repair_1'
    });
    expect(g.ok).toBe(true);
    expect((await made.tts.getProviderStatus(PROVIDER_CN)).ready).toBe(false);
    const deniedGlobal = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'cross issuer' } });
    expect(deniedGlobal.ok).toBe(false);
    expect(made.httpState.calls.length).toBe(0);
    expect(JSON.stringify(deniedGlobal)).not.toContain(GLOBAL_SECRET);
    await env.service.revoke({ credentialId: g.credentialId, opId: 'op_global_rev_1' });

    // 跨区域：凭据 region=cn，语音上下文 cn-north。
    env.legacyReader.getLlmProviderId = function () { return 'minimax-cn'; };
    env.legacyReader.map.set('llm-api-key', SECRET_V1);
    const cnAdopt = await env.service.adoptLegacy(adoptPayload());
    expect(cnAdopt.ok).toBe(true);
    const pvRegion = env.service.preview({
      capabilityId: CAP_TTS_CN,
      context: CTX_CN_NORTH,
      providerAuthScheme: 'bearer',
      allowPilotLegacyFallback: true
    });
    expect(pvRegion.ok).toBe(false);
    expect(pvRegion.reasonCode).toBe('scope_mismatch');
    expect(pvRegion.scopeDetail.field).toBe('region');
    env.service.updateScope({ credentialId: cnAdopt.credentialId, scope: { accountType: 'payg' } });
    expect((await made.tts.getProviderStatus(PROVIDER_CN)).ready).toBe(true);
    // 撤销并清理，继续产品不匹配场景。
    await env.service.revoke({ credentialId: cnAdopt.credentialId, opId: 'op_rev_region_repair' });

    // 产品不匹配：只确认文本产品，未覆盖语音产品。
    const narrow = await env.service.adoptLegacy(adoptPayload({
      productScopeConfirm: [PRODUCT_LLM_CN],
      scope: { region: 'cn', accountType: 'payg' }
    }));
    expect(narrow.ok).toBe(true);
    const stProduct = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(stProduct.ready).toBe(false);
    expect(stProduct.reason).toBe('scope_mismatch');
    expect(stProduct.credentialSource).toBe('auto-reuse');
    const deniedProduct = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'product mismatch' } });
    expect(deniedProduct.ok).toBe(false);
    expect(made.httpState.calls.length).toBe(0);
    await env.service.revoke({ credentialId: narrow.credentialId, opId: 'op_rev_narrow_repair' });

    // 多候选：两个同 issuer 且都满足语音策略的活跃凭据 → ambiguous fail-closed。
    const second = await env.service.secretInput({
      action: 'create',
      capabilityId: CAP_LLM_CN,
      newSecret: SECRET_V2,
      productScopeConfirm: [PRODUCT_LLM_CN, PRODUCT_TTS_CN],
      scope: { region: 'cn', accountType: 'payg' },
      opId: 'op_cn_second_repair'
    });
    expect(second.ok).toBe(true);
    const third = await env.service.secretInput({
      action: 'create',
      capabilityId: CAP_LLM_CN,
      newSecret: SECRET_V1,
      productScopeConfirm: [PRODUCT_LLM_CN, PRODUCT_TTS_CN],
      scope: { region: 'cn', accountType: 'payg' },
      opId: 'op_cn_third_repair'
    });
    expect(third.ok).toBe(true);
    const stAmb = await made.tts.getProviderStatus(PROVIDER_CN);
    expect(stAmb.ready).toBe(false);
    expect(stAmb.reason).toBe('auto_reuse_ambiguous');
    const deniedAmb = await made.tts.generateLegacy({ engineId: PROVIDER_CN, payload: { text: 'ambiguous' } });
    expect(deniedAmb.ok).toBe(false);
    expect(made.httpState.calls.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 4. 明文 / 旧槽位 / 目录完整性 / 前端静态约束
// ---------------------------------------------------------------------------
describe('安全与兼容约束（静态/沙箱）', function () {
  it('旧 llm-api-key 读取链路保持不变，未修改 llm.js 调用逻辑', function () {
    const llmSrc = fs.readFileSync(path.join(ROOT, 'electron', 'llm.js'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    expect(llmSrc).toContain("secretsModule.getApiKey()");
    expect(mainSrc).toContain('readLlmApiKey: function () { return secrets.getApiKey(); }');
    expect(mainSrc).not.toMatch(/aiCredentialService\.(adoptLegacy|secretInput)\(/);
    // 经典路径用主进程已有 ai-credential:adopt-legacy 通道，不新增 IPC 通道。
    expect(scriptSrc).toContain("sourceKind:'llm-api-key'");
    expect(scriptSrc).toContain("targetCapabilityId:'llm:minimax-cn.chat'");
    expect(scriptSrc).toContain("var wantProducts = ['minimax-cn-chat', 'minimax-t2a-v2-cn'];");
    expect(scriptSrc).toContain('productScopeConfirm: wantProducts.slice()');
    expect(scriptSrc).toContain('scope:{region:\'cn\',accountType:accountType}');
    expect(scriptSrc).toContain('var accountType = _cfgMinimaxAccountType();');
    expect(scriptSrc).toContain('syncSecretIfChanged:true');
  });

  it('能力目录完整性不漂移且账户类型策略未放宽', function () {
    expect(catalog.assertCatalogIntegrity()).toEqual({ ok: true, issues: [] });
    expect(catalog.listCapabilities().length).toBe(51);
    expect(catalog.listCapabilities({ pilotOnly: true }).length).toBe(19);
    const llm = catalog.getCapability(CAP_LLM_CN);
    expect(llm.requirements.regions).toEqual(['cn']);
    expect(llm.requirements.allowedAccountTypes).toEqual(['payg', 'subscription', 'unknown']);
    expect(llm.reusable).toBe(false);
    const tts = catalog.getCapability(CAP_TTS_CN);
    expect(tts.issuer).toBe('minimax-cn');
    expect(tts.apiProduct).toBe(PRODUCT_TTS_CN);
    expect(tts.requirements.allowedAccountTypes).toEqual(['payg', 'subscription']);
    expect(tts.reusable).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 前端沙箱（抽取 index.html 真实函数，Mock window.api / DOM）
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
  const calls = { toast: [], closed: 0 };
  const api = opts.api || null;
  const window = { api: api };
  const state = {
    settings: { provider: '', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hasApiKey: false },
    messages: [], chatContext: [], _chatEpoch: 0, _chatSending: false, _cfgAdvanced: {}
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
    '_cfgMinimaxAccountType'
  ].map(pickFunction).join('\n') + '\n' + 'async ' + pickFunction('_cfgSyncMinimaxCnCredential');
  const winFns = ['clearCfgKey', 'saveCfg', 'testCfg'].map(function (n) {
    return 'window.' + n + ' = ' + pickWindowFn(n) + ';';
  }).join('\n');
  const factory = new Function(
    'window', 'document', 'state', 'MODEL_PROVIDERS', 'toast', 'renderFlow', 'pushAI', 'pushUser',
    'esc', 'noteModel', 'closeSettings', 'hideSlashPop', 'confirm', 'setApiKeyStatus',
    '_SLASH_CMDS', '_apiKeyDebounce', '_apiKeyCur',
    decls + '\n' + winFns + '\nreturn { saveCfg: window.saveCfg };'
  );
  factory(
    window, document, state, MODEL_PROVIDERS, toast, noop, noop, noop,
    esc, noop, function () { calls.closed++; }, noop, function () { return true; }, setApiKeyStatus,
    [], null, 0
  );
  return {
    window: window, document: document, state: state, calls: calls, getEl: getEl,
    saveCfg: window.saveCfg, testCfg: window.testCfg, clearCfgKey: window.clearCfgKey
  };
}
