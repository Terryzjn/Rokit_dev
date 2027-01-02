'use strict';

// P0 在线语音账户类型 / 凭据策略 / 凭据 Registry 离线回归
// 仅使用临时 SQLite、内存密钥后端、Mock HTTP，不调用真实 API，
// 不读取真实 Key，不访问真实用户数据库。

const fs = require('fs');
const pathMod = require('path');
const catalog = require('../electron/ai/capability-catalog');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const credentials = require('../electron/voice/credentials');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const p2 = require('./helpers/voice-phase2b-fixtures');

const MOCK_PAYG_SECRET = 'sk-mock-p0-payg-0123456789abcdef';
const MOCK_SUB_SECRET = 'sk-mock-p0-subscription-9876543210fedcba';
const MOCK_LLM_SECRET = 'sk-mock-p0-llm-key-1122334455667788';

const CAP_G_HTTP = 'tts:minimax-native.content';
const PROD_G_HTTP = 'minimax-t2a-v2';
const PROFILE_G_HTTP = 'minimax-global-t2a-v2-http-v1';
const CTX_G_HTTP = { region: 'global', endpointProfileId: PROFILE_G_HTTP, endpointHost: 'api.minimax.io' };

function globalConfig(overrides) {
  return Object.assign({
    region: 'global', workspaceId: '', modelId: 'speech-2.8-hd',
    voiceId: 'male-qn-qingse', format: 'mp3', sampleRate: 32000
  }, overrides || {});
}

function makeMockHttp() {
  const calls = [];
  return {
    calls: calls,
    request: async function (opts) {
      calls.push(opts);
      const audio = p2.makeMp3(10, 5);
      const payload = {
        data: { audio: audio.toString('hex'), status: 2 },
        extra_info: { audio_length: 420, audio_size: audio.length, audio_sample_rate: 32000, audio_channels: 1 },
        trace_id: 'trace-p0-mock',
        base_resp: { status_code: 0, status_msg: 'success' }
      };
      return {
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(payload), 'utf8'),
        url: 'https://mock.invalid/',
        attempts: 1
      };
    },
    downloadAudio: async function () { throw new Error('unexpected download'); }
  };
}

function makeTts(env) {
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const http = makeMockHttp();
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    httpClient: http,
    timeoutMs: 2000
  });
  return { tts: tts, legacyBackend: legacyBackend, legacyCredStore: legacyCredStore, http: http };
}

function writeTtsBinding(env, providerId, region, workspaceId) {
  const file = pathMod.join(env.tmpDir, CONFIG_FILE_NAME);
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  payload.providers[providerId].credentialBinding = {
    workspaceId: workspaceId || '',
    region: region,
    updatedAt: new Date(0).toISOString()
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
}

async function createCred(env, opts) {
  return env.service.secretInput({
    action: 'create',
    capabilityId: opts.capabilityId,
    newSecret: opts.secret,
    productScopeConfirm: opts.productScopeConfirm === undefined ? true : opts.productScopeConfirm,
    scope: opts.scope
  });
}

describe('P0 在线语音 · 账户类型到凭据/Policy/Resolver 的完整路径', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('① MiniMax payg：配置 + 创建成功，accountType 写入非敏感 metadata 并传递到 Policy 与 Resolver', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    const saved = await made.tts.saveProvider('minimax-native', { config: globalConfig() });
    expect(saved.ok).toBe(true);

    // 公共引擎清单从能力目录读取 allowedAccountTypes，仅需要的供应商暴露账户类型
    const engines = made.tts.listOnlineEngines();
    const mm = engines.find(function (e) { return e.id === 'minimax-native'; });
    expect(mm.allowedAccountTypes).toEqual(['payg', 'subscription']);
    const qwen = engines.find(function (e) { return e.id === 'aliyun-qwen'; });
    expect(qwen.allowedAccountTypes).toEqual(['payg', 'unknown']);
    expect(catalog.getCapability(CAP_G_HTTP).requirements.allowedAccountTypes).toEqual(mm.allowedAccountTypes);

    const created = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: MOCK_PAYG_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const cred = env.registry.getCredential(created.credentialId);
    expect(cred.scope.accountType).toBe('payg');
    expect(cred.scope.region).toBe('global');
    // Registry 只存非敏感 metadata，绝不包含明文密钥
    expect(JSON.stringify(cred)).not.toContain(MOCK_PAYG_SECRET);
    expect(JSON.stringify(env.service.listCredentials())).not.toContain(MOCK_PAYG_SECRET);

    const ref = { credentialId: created.credentialId, issuer: 'minimax-global' };
    const status = env.service.consumerStatus({ capabilityId: CAP_G_HTTP, credentialRef: ref }, CTX_G_HTTP);
    expect(status.ok).toBe(true);
    expect(status.blocking).toBe(false);
    expect(status.reasonCode).toBeNull();
    expect(status.dimensions.scope).toBe('matched');

    const preview = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: ref, context: CTX_G_HTTP });
    expect(preview.ok).toBe(true);
    expect(preview.credential.scope.accountType).toBe('payg');

    // Resolver 是唯一解密通路；请求上下文不匹配时在策略层失败关闭，不获取 lease
    const wrongCtx = env.service.preview({
      capabilityId: CAP_G_HTTP, credentialRef: ref,
      context: Object.assign({}, CTX_G_HTTP, { region: 'cn', endpointHost: 'api.minimax.cn' })
    });
    expect(wrongCtx.ok).toBe(false);
    expect(wrongCtx.reasonCode).toBe('scope_mismatch');
    expect(wrongCtx.scopeDetail.field).toBe('region');

    const resolved = await env.service.resolveForUse({ capabilityId: CAP_G_HTTP, credentialRef: ref, context: CTX_G_HTTP });
    expect(resolved.ok).toBe(true);
    expect(resolved.secretValue).toBe(MOCK_PAYG_SECRET);
    expect(Object.keys(resolved)).not.toContain('secretValue');
    expect(JSON.stringify(resolved)).not.toContain(MOCK_PAYG_SECRET);
    await resolved.release();
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    expect(made.tts.setCredentialRef('minimax-native', ref).ok).toBe(true);
    const out = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'payg' } });
    expect(out.ok).toBe(true);
    expect(JSON.stringify(out)).not.toContain(MOCK_PAYG_SECRET);
    expect(made.http.calls.length).toBe(1);
    expect(made.http.calls[0].headers.Authorization).toBe('Bearer ' + MOCK_PAYG_SECRET);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('② MiniMax subscription：配置 + 创建成功并通过 Policy/Resolver 使用', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    expect((await made.tts.saveProvider('minimax-native', { config: globalConfig() })).ok).toBe(true);

    const created = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: MOCK_SUB_SECRET,
      scope: { region: 'global', accountType: 'subscription' }
    });
    expect(created.ok).toBe(true);
    expect(env.registry.getCredential(created.credentialId).scope.accountType).toBe('subscription');
    const ref = { credentialId: created.credentialId, issuer: 'minimax-global' };
    const preview = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: ref, context: CTX_G_HTTP });
    expect(preview.ok).toBe(true);
    expect(preview.credential.scope.accountType).toBe('subscription');
    const resolved = await env.service.resolveForUse({ capabilityId: CAP_G_HTTP, credentialRef: ref, context: CTX_G_HTTP });
    expect(resolved.ok).toBe(true);
    expect(resolved.secretValue).toBe(MOCK_SUB_SECRET);
    await resolved.release();

    expect(made.tts.setCredentialRef('minimax-native', ref).ok).toBe(true);
    const out = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'subscription' } });
    expect(out.ok).toBe(true);
    expect(made.http.calls[0].headers.Authorization).toBe('Bearer ' + MOCK_SUB_SECRET);
  });

  it('③ 缺账户类型 / unknown / 不支持的账户类型均阻止创建，不落库不读取密钥', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();

    const missing = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: MOCK_PAYG_SECRET,
      scope: { region: 'global' }
    });
    expect(missing.ok).toBe(false);
    expect(missing.reasonCode).toBe('account_type_unconfirmed');
    expect(missing.scopeDetail && missing.scopeDetail.field).toBe('account_type');

    const unknown = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: MOCK_PAYG_SECRET,
      scope: { region: 'global', accountType: 'unknown' }
    });
    expect(unknown.ok).toBe(false);
    expect(unknown.reasonCode).toBe('account_type_unconfirmed');

    const enterprise = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: MOCK_PAYG_SECRET,
      scope: { region: 'global', accountType: 'enterprise' }
    });
    expect(enterprise.ok).toBe(false);
    expect(enterprise.reasonCode).toBe('scope_mismatch');
    expect(enterprise.scopeDetail && enterprise.scopeDetail.field).toBe('account_type');

    expect(env.service.listCredentials()).toEqual([]);
    expect(env.registry.listBindings()).toEqual([]);
    expect(Array.from(env.backend._map.keys()).some(function (k) { return k.indexOf('ai-cred:') >= 0; })).toBe(false);
  });

  it('④⑤ accountType 进入 Policy 与 Resolver：unknown / 越权账户类型直接插入的凭据失败关闭且不调用网络', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    expect((await made.tts.saveProvider('minimax-native', { config: globalConfig() })).ok).toBe(true);

    const unknownCred = insertActiveCredential(env, {
      issuer: 'minimax-global',
      scope: {
        region: 'global', workspaceId: null, accountType: 'unknown',
        productScope: [PROD_G_HTTP], apiProducts: [PROD_G_HTTP]
      },
      secret: MOCK_PAYG_SECRET
    });
    const unknownRef = { credentialId: unknownCred.credentialId, issuer: 'minimax-global' };

    const st = env.service.consumerStatus({ capabilityId: CAP_G_HTTP, credentialRef: unknownRef }, CTX_G_HTTP);
    expect(st.blocking).toBe(true);
    expect(st.reasonCode).toBe('account_type_unconfirmed');
    expect(st.scopeDetail && st.scopeDetail.field).toBe('account_type');

    const preview = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: unknownRef, context: CTX_G_HTTP });
    expect(preview.ok).toBe(false);
    expect(preview.reasonCode).toBe('account_type_unconfirmed');

    const beforeLeases = env.leaseManager.listValidLeases(unknownCred.credentialId, env.clock.iso()).length;
    const resolved = await env.service.resolveForUse({ capabilityId: CAP_G_HTTP, credentialRef: unknownRef, context: CTX_G_HTTP });
    expect(resolved.ok).toBe(false);
    expect(resolved.reasonCode).toBe('account_type_unconfirmed');
    expect(Object.prototype.hasOwnProperty.call(resolved, 'secretValue')).toBe(false);
    expect(env.leaseManager.listValidLeases(unknownCred.credentialId, env.clock.iso()).length).toBe(beforeLeases);

    const badTypeCred = insertActiveCredential(env, {
      issuer: 'minimax-global',
      scope: {
        region: 'global', workspaceId: null, accountType: 'enterprise',
        productScope: [PROD_G_HTTP], apiProducts: [PROD_G_HTTP]
      },
      secret: MOCK_PAYG_SECRET
    });
    const badTypeRef = { credentialId: badTypeCred.credentialId, issuer: 'minimax-global' };
    const badPreview = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: badTypeRef, context: CTX_G_HTTP });
    expect(badPreview.ok).toBe(false);
    expect(badPreview.reasonCode).toBe('scope_mismatch');
    expect(badPreview.scopeDetail && badPreview.scopeDetail.field).toBe('account_type');
    const badResolved = await env.service.resolveForUse({ capabilityId: CAP_G_HTTP, credentialRef: badTypeRef, context: CTX_G_HTTP });
    expect(badResolved.ok).toBe(false);

    // Provider 使用该凭据时失败关闭，不发起任何 HTTP 请求
    expect(made.tts.setCredentialRef('minimax-native', unknownRef).ok).toBe(true);
    const callsBefore = made.http.calls.length;
    const out = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'unknown account' } });
    expect(out.ok).toBe(false);
    expect(out.providerCode).toBe('account_type_unconfirmed');
    expect(made.http.calls.length).toBe(callsBefore);
    const status = await made.tts.getProviderStatus('minimax-native');
    expect(status.ready).toBe(false);
    expect(status.reason).toBe('account_type_unconfirmed');
  });

  it('⑦ 仅显式确认后才允许符合策略的 LLM Key 迁移，缺账户类型时失败关闭，旧 Key 保留不删除', async function () {
    env = createEnv({
      startMs: Date.now(), leaseTtlMs: 1000,
      legacy: new Map([['llm-api-key', MOCK_LLM_SECRET]])
    });
    await env.service.initialize();
    env.legacyReader.getLlmProviderId = function () { return 'minimax'; };

    // 未选账户类型：后端策略拒绝，不创建凭据、不做迁移
    const missing = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key',
      targetCapabilityId: CAP_G_HTTP,
      productScopeConfirm: [PROD_G_HTTP],
      scope: { region: 'global' }
    });
    expect(missing.ok).toBe(false);
    expect(missing.reasonCode).toBe('account_type_unconfirmed');
    expect(env.service.listCredentials()).toEqual([]);
    expect(env.legacyReader.map.get('llm-api-key')).toBe(MOCK_LLM_SECRET);

    // unknown 同样失败关闭
    const unknown = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key',
      targetCapabilityId: CAP_G_HTTP,
      productScopeConfirm: [PROD_G_HTTP],
      scope: { region: 'global', accountType: 'unknown' }
    });
    expect(unknown.ok).toBe(false);
    expect(unknown.reasonCode).toBe('account_type_unconfirmed');

    // 明确确认账户类型后才允许迁移
    const ok = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key',
      targetCapabilityId: CAP_G_HTTP,
      productScopeConfirm: [PROD_G_HTTP],
      scope: { region: 'global', accountType: 'subscription' }
    });
    expect(ok.ok).toBe(true);
    expect(ok.credentialId).toBeTruthy();
    const cred = env.registry.getCredential(ok.credentialId);
    expect(cred.scope.accountType).toBe('subscription');
    expect(cred.status).toBe('active');
    expect(JSON.stringify(cred)).not.toContain(MOCK_LLM_SECRET);
    // 旧 LLM Key 与来源均保留，不自动删除
    expect(env.legacyReader.map.get('llm-api-key')).toBe(MOCK_LLM_SECRET);

    const ref = { credentialId: ok.credentialId, issuer: 'minimax-global' };
    const preview = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: ref, context: CTX_G_HTTP });
    expect(preview.ok).toBe(true);
    expect(preview.credential.scope.accountType).toBe('subscription');
    const resolved = await env.service.resolveForUse({ capabilityId: CAP_G_HTTP, credentialRef: ref, context: CTX_G_HTTP });
    expect(resolved.ok).toBe(true);
    expect(resolved.secretValue).toBe(MOCK_LLM_SECRET);
    await resolved.release();
  });

  it('⑧ 旧 voice-cred:* 槽位继续兼容，本阶段不自动迁移也不删除旧 Key', async function () {
    const legacyKey = 'mock-legacy-voice-cred-p0-key-0001';
    env = createEnv({
      startMs: Date.now(), leaseTtlMs: 1000,
      legacy: new Map([['voice-cred:minimax-native:api-key', legacyKey]])
    });
    await env.service.initialize();
    const made = makeTts(env);
    await made.legacyCredStore.setApiKey('minimax-native', legacyKey);
    expect((await made.tts.saveProvider('minimax-native', { config: globalConfig() })).ok).toBe(true);
    // 模拟 Phase 2C 之前已持久化旧绑定元数据的配置
    writeTtsBinding(env, 'minimax-native', 'global', '');

    const out = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'legacy compat' } });
    expect(out.ok).toBe(true);
    expect(made.http.calls[0].headers.Authorization).toBe('Bearer ' + legacyKey);

    // 没有自动创建新凭据、没有自动绑定、旧 Key 未被删除或搬迁
    expect(env.service.listCredentials()).toEqual([]);
    expect(env.registry.listBindings()).toEqual([]);
    expect(env.legacyReader.map.get('voice-cred:minimax-native:api-key')).toBe(legacyKey);
    const status = await made.tts.getProviderStatus('minimax-native');
    expect(status.ready).toBe(true);
    expect(status.credentialRef).toBeNull();
  });
});
