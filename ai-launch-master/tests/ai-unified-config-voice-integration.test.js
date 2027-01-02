'use strict';

// ROKIT-AI-UNIFIED-CONFIG-AND-VOICE-INTEGRATION-001
// 离线测试：统一 AI 供应商配置入口、凭据复用与在线语音生成链路。
// 全部使用临时 SQLite + 内存 OS 凭据后端 + 假 TTS 适配器；
// 不访问真实密钥、不调用 keytar/OS 凭据、不联网、不计费。

const fs = require('fs');
const os = require('os');
const path = require('path');
const catalog = require('../electron/ai/capability-catalog');
const llm = require('../electron/llm');
const coordinator = require('../electron/ai/coordinator');
const diagnosticsMod = require('../electron/ai/capability-diagnostics');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const credentials = require('../electron/voice/credentials');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const MAIN = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
const SERVICE_SRC = fs.readFileSync(path.join(ROOT, 'electron/ai/service.js'), 'utf8');
const LLM_SRC = fs.readFileSync(path.join(ROOT, 'electron/llm.js'), 'utf8');

const NEW_RESOLVER_PROVIDERS = [
  'byteplus', 'minimax', 'minimax-cn', 'aliyun', 'bigmodel',
  'zhipu', 'kimi-cn', 'kimi', 'tencent', 'tencent-sg'
];

function scopeFor(cap, overrides) {
  const req = cap.requirements || {};
  const allowedAccounts = req.allowedAccountTypes || ['unknown'];
  const accountType = allowedAccounts.indexOf('payg') >= 0 ? 'payg' : (allowedAccounts[0] || 'unknown');
  const scope = {
    region: (req.regions && req.regions[0]) || 'global',
    workspaceId: req.workspaceRequired ? 'ws-test' : null,
    accountType: accountType,
    productScope: [cap.apiProduct],
    apiProducts: [cap.apiProduct]
  };
  return Object.assign(scope, overrides || {});
}

function contextFor(cap, scope) {
  const req = cap.requirements || {};
  const prof = cap.endpointProfile;
  const ctx = { region: scope.region };
  if (scope.workspaceId) ctx.workspaceId = scope.workspaceId;
  if (prof && prof.confirmed === true) {
    ctx.endpointProfileId = prof.profileId;
    if (prof.hostByRegion && prof.hostByRegion[scope.region]) ctx.endpointHost = prof.hostByRegion[scope.region];
    else if (prof.hostTemplate) {
      ctx.endpointHost = prof.hostTemplate.replace('{workspaceId}', scope.workspaceId || '').replace('{region}', scope.region);
    }
  }
  if (!ctx.endpointHost && Array.isArray(req.endpointHosts) && req.endpointHosts.length) ctx.endpointHost = req.endpointHosts[0];
  return ctx;
}

function listRuntimeEngines() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-unified-diag-'));
  try {
    const svc = createOnlineTtsService({
      userDataDir: dir,
      credentialStore: credentials.createVoiceCredentialStore({ backend: credentials.createMemoryBackend() })
    });
    return svc.listOnlineEngines();
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) {}
  }
}

function fakeCatalog(capture) {
  return {
    resolveConfig: function (cfg) { capture.resolved = cfg; return cfg; },
    createContentAdapter: function (providerId, opts) {
      return {
        synthesize: async function (req) {
          capture.calls.push({ providerId: providerId, req: req });
          capture.keys.push(await opts.credentialStore.getApiKey(providerId));
          if (typeof capture.leaseCheck === 'function') capture.leasesDuringRequest = capture.leaseCheck();
          return {
            providerId: providerId,
            modelId: opts.config.modelId,
            voiceId: opts.config.voiceId,
            audio: {
              kind: 'buffer', buffer: Buffer.from('RIFF-fake-wav', 'utf8'),
              mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 120
            },
            usage: {}
          };
        }
      };
    }
  };
}

function fakeAudioStore() {
  const buf = Buffer.from('RIFF-fake-wav', 'utf8');
  return {
    storeVoiceAudioResult: function () {
      return { audioRef: 'aref_mock_1', storage: 'inline', metadata: { mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 120 } };
    },
    readBuffer: function () { return buf; }
  };
}

// ---------------------------------------------------------------------------
// 1. 目录 / Resolver 映射 / 运行时一致性诊断
// ---------------------------------------------------------------------------
describe('统一配置 · 能力目录、LLM 映射与一致性诊断', function () {
  it('15 家文本模型供应商映射到正式 capability 且 issuer 映射与目录完全一致；custom 不入托管映射', function () {
    const mapping = llm.LLM_RESOLVER_CAPABILITY_BY_PROVIDER || llm.LLM_PILOT_CAPABILITY_BY_PROVIDER;
    expect(mapping).toBeTruthy();
    const issuerMap = coordinator.LLM_PROVIDER_TO_ISSUER;
    expect(issuerMap).toBeTruthy();
    const providerIds = Object.keys(mapping).sort();
    expect(providerIds.length).toBe(15);
    expect(providerIds).not.toContain('custom');
    for (const pid of providerIds) {
      const cap = catalog.getCapability(mapping[pid]);
      expect(cap, pid).toBeTruthy();
      expect(cap.surface, pid).toBe('llm');
      expect(cap.implementationStatus, pid).toBe('implemented');
      expect(catalog.isResolverSupported(cap), pid).toBe(true);
      expect(issuerMap[pid], pid).toBe(cap.issuer);
    }
    for (const pid of NEW_RESOLVER_PROVIDERS) {
      expect(providerIds, pid).toContain(pid);
    }
    const custom = catalog.getCapability('llm:custom.chat');
    expect(custom.implementationStatus).toBe('implemented');
    expect(custom.resolverSupported).not.toBe(true);
    expect(catalog.isResolverSupported(custom)).toBe(false);
    expect(LLM_SRC).not.toMatch(/custom\s*:\s*['"]llm:custom\.chat['"]/);
  });

  it('在线语音与 legacy-compatible 分类清晰，不混为一谈', function () {
    const clone = catalog.getCapability('tts:minimax-native.clone');
    expect(clone.implementationStatus).toBe('implemented');
    expect(catalog.isResolverSupported(clone)).toBe(false);
    expect(catalog.isLegacyCompatible(clone)).toBe(false);
    const aliMini = catalog.getCapability('tts:aliyun-minimax.content');
    expect(aliMini.implementationStatus).toBe('implemented');
    expect(catalog.isResolverSupported(aliMini)).toBe(false);
    expect(catalog.isLegacyCompatible(aliMini)).toBe(true);
    for (const id of ['tts:aliyun-qwen.content', 'tts:openai-gpt.content', 'tts:deepseek.content']) {
      const c = catalog.getCapability(id);
      expect(catalog.isResolverSupported(c), id).toBe(true);
      expect(catalog.isLegacyCompatible(c), id).toBe(false);
    }
  });

  it('一致性诊断：ok=true，15 个在线语音 Provider 运行时/清单/目录对齐，implemented 不可用项附原因', function () {
    const engines = listRuntimeEngines();
    const diag = diagnosticsMod.buildCapabilityDiagnostics({ onlineEngines: engines });
    expect(diag.ok).toBe(true);
    expect(diag.issues).toEqual([]);
    expect(diag.counts.total).toBe(51);
    expect(diag.counts.implemented).toBe(32);
    expect(diag.counts.notImplemented).toBe(19);
    expect(diag.counts.pilot).toBe(19);
    expect(diag.counts.resolverSupported).toBe(10);
    expect(diag.counts.resolverSupportedEffective).toBe(29);
    expect(diag.counts.legacyCompatible).toBe(1);
    expect(diag.counts.implementedUnavailable).toBe(2);

    const unavailable = diag.implementedUnavailable.map(function (u) { return u.capabilityId + ':' + u.classification + ':' + u.reasonCode; }).sort();
    expect(unavailable).toEqual([
      'llm:custom.chat:implemented-legacy-only:capability_not_pilot_legacy_only',
      'tts:minimax-native.clone:implemented-unavailable:capability_not_pilot'
    ]);
    const legacy = diag.capabilities.find(function (c) { return c.capabilityId === 'tts:aliyun-minimax.content'; });
    expect(legacy.classification).toBe('legacy-compatible');
    expect(legacy.unavailableReason).toBeNull();
    expect(legacy.availableVia).toContain('legacy-compat');
    expect(legacy.availableVia).not.toContain('resolver+lease');

    expect(diag.llm.resolverMapping.providerCount).toBe(15);
    expect(diag.llm.unknownMappingTargets).toEqual([]);
    expect(diag.llm.unsupportedMappingTargets).toEqual([]);
    expect(diag.llm.issuerMapping.missingIssuerMappings).toEqual([]);
    expect(diag.llm.issuerMapping.issuerMismatches).toEqual([]);
    expect(diag.llm.unmappedImplementedLlm).toEqual([
      { capabilityId: 'llm:custom.chat', providerId: 'custom', reason: 'custom_provider_no_managed_mapping' }
    ]);

    expect(diag.voice.runtimeProviderIds.length).toBe(15);
    expect(diag.voice.catalogProviderIds.length).toBe(15);
    expect(diag.voice.manifestProviderIds).toEqual(diag.voice.runtimeProviderIds);
    expect(diag.voice.catalogProviderIds).toEqual(diag.voice.runtimeProviderIds);
    expect(diag.voice.missingInRuntime).toEqual([]);
    expect(diag.voice.missingInCatalog).toEqual([]);
    expect(diag.voice.missingInManifest).toEqual([]);
    expect(diag.voice.runtimeNotInManifest).toEqual([]);
    expect(diag.voice.engineMismatches).toEqual([]);
    expect(diag.voice.providers.length).toBe(15);
    const legacyProvider = diag.voice.providers.find(function (p) { return p.providerId === 'aliyun-minimax'; });
    expect(legacyProvider.classification).toBe('legacy-compatible');
  });

  it('诊断 IPC 与 preload 通道独立注册，不改变 service 13 通道集合；诊断不读密钥', function () {
    expect(MAIN).toContain("_ipc.handle('ai-capability:diagnostics'");
    const idx = MAIN.indexOf("_ipc.handle('ai-capability:diagnostics'");
    const slice = MAIN.slice(idx, idx + 900);
    expect(slice).toContain('mainWindow.webContents');
    expect(slice).toContain('buildCapabilityDiagnostics');
    expect(slice).toContain('onlineEngines');
    expect(PRELOAD).toContain('aiCapabilityDiagnostics');
    expect(PRELOAD).toContain("ipcRenderer.invoke('ai-capability:diagnostics'");
    expect(SERVICE_SRC).not.toContain('ai-capability:diagnostics');
    const diagSrc = fs.readFileSync(path.join(ROOT, 'electron/ai/capability-diagnostics.js'), 'utf8');
    expect(diagSrc).not.toMatch(/getApiKey|readSecret|resolveForUse|acquireLease/);
    expect(HTML).toContain('aiCapabilityDiagnostics');
  });
});

// ---------------------------------------------------------------------------
// 2. 新增 Resolver-supported 文本供应商：解析、租约、失败关闭、legacy 兼容
// ---------------------------------------------------------------------------
describe('统一凭据 · 新接入 Resolver 的文本供应商', function () {
  it('10 家供应商均可经专用安全输入创建凭据、走 Resolver 解析并持有/释放租约，不泄露密钥', async function () {
    const env = createEnv({ startMs: Date.now() });
    try {
      await env.service.initialize();
      for (const pid of NEW_RESOLVER_PROVIDERS) {
        const capId = llm.LLM_RESOLVER_CAPABILITY_BY_PROVIDER[pid];
        const cap = catalog.getCapability(capId);
        const scope = scopeFor(cap);
        const secret = 'sk-test-unified-' + pid + '-0123456789abcdef';
        const created = await env.service.secretInput({
          action: 'create',
          capabilityId: capId,
          newSecret: secret,
          productScopeConfirm: true,
          scope: { accountType: scope.accountType, region: scope.region, workspaceId: scope.workspaceId }
        });
        expect(created.ok, pid).toBe(true);
        expect(created.credentialId, pid).toBeTruthy();
        expect(JSON.stringify(created)).not.toContain(secret);

        const binding = env.registry.getBinding(cap.consumerId, cap.capabilityId);
        expect(binding && binding.credentialRef.credentialId, pid).toBe(created.credentialId);
        expect(binding.credentialRef.issuer, pid).toBe(cap.issuer);

        const resolved = await env.service.resolveForUse({
          capabilityId: capId,
          context: contextFor(cap, scope),
          requestKind: 'test'
        });
        expect(resolved.ok, pid).toBe(true);
        expect(resolved.secretValue, pid).toBe(secret);
        expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length, pid).toBe(1);
        const released = await resolved.release();
        expect(released.ok, pid).toBe(true);
        expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length, pid).toBe(0);
      }
      const listed = env.service.listCredentials({});
      expect(listed.length).toBe(NEW_RESOLVER_PROVIDERS.length);
      const listedJson = JSON.stringify(listed);
      for (const pid of NEW_RESOLVER_PROVIDERS) {
        expect(listedJson).not.toContain('sk-test-unified-' + pid);
      }
      expect(listedJson).not.toMatch(/secretRef|secretValue/);
    } finally {
      env.cleanup();
    }
  });

  it('显式无效 / 撤销 / issuer 不匹配 fail-closed，不回退其他密钥或 legacy 槽位', async function () {
    const legacyKey = 'sk-legacy-decoy-0123456789abcdef';
    const env = createEnv({ startMs: Date.now(), legacy: new Map([['llm-api-key', legacyKey]]) });
    try {
      await env.service.initialize();
      const cap = catalog.getCapability('llm:zhipu.chat');
      const scope = scopeFor(cap);
      // 无效 / 未知凭据引用
      const missing = env.service.preview({
        capabilityId: cap.capabilityId,
        credentialRef: { credentialId: 'cred_missing_ref', issuer: cap.issuer },
        context: contextFor(cap, scope)
      });
      expect(missing.ok).toBe(false);
      expect(missing.reasonCode).toBe('credential_not_found');
      // issuer 不匹配
      const other = insertActiveCredential(env, {
        issuer: 'zhipu-bigmodel',
        scope: scopeFor(catalog.getCapability('llm:bigmodel.chat')),
        authScheme: 'bearer',
        secret: 'sk-test-other-0123456789abcdef'
      });
      const mismatch = env.service.preview({
        capabilityId: cap.capabilityId,
        credentialRef: { credentialId: other.credentialId, issuer: 'zhipu-bigmodel' },
        context: contextFor(cap, scope)
      });
      expect(mismatch.ok).toBe(false);
      expect(mismatch.reasonCode).toBe('issuer_mismatch');

      // 撤销后 fail-closed 且不回退 legacy 槽位
      const secret = 'sk-test-zhipu-0123456789abcdef';
      const created = await env.service.secretInput({
        action: 'create', capabilityId: cap.capabilityId, newSecret: secret,
        productScopeConfirm: true, scope: { accountType: scope.accountType, region: scope.region }
      });
      expect(created.ok).toBe(true);
      const revoked = await env.service.revoke({ credentialId: created.credentialId });
      expect(revoked.ok).toBe(true);
      const failed = await env.service.resolveForUse({
        capabilityId: cap.capabilityId,
        context: contextFor(cap, scope),
        requestKind: 'test'
      });
      expect(failed.ok).toBe(false);
      expect(failed.secretValue).toBeUndefined();
      expect(JSON.stringify(failed)).not.toContain(legacyKey);
      expect(JSON.stringify(failed)).not.toContain(secret);
    } finally {
      env.cleanup();
    }
  });

  it('未配置 credentialRef 的旧配置保持 legacy 兼容视图（不自动创建或迁移托管凭据）', async function () {
    const env = createEnv({ startMs: Date.now() });
    try {
      await env.service.initialize();
      const cap = catalog.getCapability('llm:bigmodel.chat');
      const st = env.service.consumerStatus({
        capabilityId: cap.capabilityId,
        includeLegacyStatus: true,
        legacyStatus: { configured: true }
      });
      expect(st.ok).toBe(true);
      expect(st.legacy).toBe(true);
      expect(st.blocking).toBe(false);
      expect(st.credentialRef).toBeNull();
      expect(env.service.listCredentials({}).length).toBe(0);
      const noRef = env.service.preview({ capabilityId: cap.capabilityId, context: contextFor(cap, scopeFor(cap)) });
      expect(noRef.ok).toBe(false);
      expect(noRef.reasonCode).toBe('not_configured');
    } finally {
      env.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 3. 文本与在线语音独立选择 / 同供应商复用 / 区域与 API 产品隔离
// ---------------------------------------------------------------------------
describe('统一凭据 · 文本与在线语音复用及隔离（Mock TTS，无网络）', function () {
  let env;
  let legacyBackend;
  let legacyCredStore;

  beforeEach(async function () {
    env = createEnv({ startMs: Date.now() });
    await env.service.initialize();
    legacyBackend = credentials.createMemoryBackend();
    legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  });

  afterEach(function () {
    if (env) { env.cleanup(); env = null; }
  });

  it('deepseek 同供应商：先扩展 API 产品作用域再复用绑定；单段/再次生成语音复用同一凭据、释放租约、不回退旧槽位', async function () {
    const SECRET = 'sk-test-deepseek-reuse-0123456789abcdef';
    const llmCap = catalog.getCapability('llm:deepseek.chat');
    const ttsCap = catalog.getCapability('tts:deepseek.content');
    const created = await env.service.secretInput({
      action: 'create', capabilityId: llmCap.capabilityId, newSecret: SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(created.ok).toBe(true);
    const credId = created.credentialId;

    // 未扩展产品范围时拒绝跨能力复用
    const badBind = env.service.bind({
      capabilityId: ttsCap.capabilityId,
      credentialRef: { credentialId: credId, issuer: 'deepseek' },
      productScopeConfirm: ['deepseek-chat', 'deepseek-tools-tts']
    });
    expect(badBind.ok).toBe(false);
    expect(env.registry.getBinding(ttsCap.consumerId, ttsCap.capabilityId)).toBeFalsy();

    // 未显式确认新增产品时 updateScope 拒绝
    const union = ['deepseek-chat', 'deepseek-tools-tts'];
    const unconfirmed = env.service.updateScope({
      credentialId: credId, scope: { apiProducts: union, productScope: union }
    });
    expect(unconfirmed.ok).toBe(false);
    expect(unconfirmed.reasonCode).toBe('product_scope_unconfirmed');

    const updated = env.service.updateScope({
      credentialId: credId, scope: { apiProducts: union, productScope: union },
      productScopeConfirm: ['deepseek-tools-tts']
    });
    expect(updated.ok).toBe(true);

    const bound = env.service.bind({
      capabilityId: ttsCap.capabilityId,
      credentialRef: { credentialId: credId, issuer: 'deepseek' },
      productScopeConfirm: union
    });
    expect(bound.ok).toBe(true);
    expect(env.registry.getBinding(ttsCap.consumerId, ttsCap.capabilityId).credentialRef.credentialId).toBe(credId);
    expect(env.registry.getBinding(llmCap.consumerId, llmCap.capabilityId).credentialRef.credentialId).toBe(credId);
    expect(env.service.listCredentials({}).length).toBe(1);

    const capture = { calls: [], keys: [] };
    const tts = createOnlineTtsService({
      userDataDir: env.tmpDir,
      credentialStore: legacyCredStore,
      aiCredentials: env.service,
      catalog: fakeCatalog(capture),
      audioStore: fakeAudioStore()
    });
    const saved = await tts.saveProvider('deepseek', {
      config: { region: 'global', modelId: 'deepseek-tts', voiceId: 'stella' }
    });
    expect(saved.ok).toBe(true);
    const refSet = tts.setCredentialRef('deepseek', { credentialId: credId, issuer: 'deepseek' });
    expect(refSet.ok).toBe(true);
    const status = await tts.getProviderStatus('deepseek');
    expect(status.ready).toBe(true);
    expect(status.credentialRef).toEqual({ credentialId: credId, issuer: 'deepseek' });

    capture.leaseCheck = function () { return env.leaseManager.listValidLeases(credId, env.clock.iso()); };
    const out1 = await tts.generateLegacy({ engineId: 'deepseek', payload: { text: '第一段字幕配音' } });
    expect(out1.ok).toBe(true);
    expect(capture.calls.length).toBe(1);
    expect(capture.keys[0]).toBe(SECRET);
    expect(capture.leasesDuringRequest.length).toBe(1);
    expect(env.leaseManager.listValidLeases(credId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(out1)).not.toContain(SECRET);
    expect(legacyBackend.map.size).toBe(0);

    // 切换语音模型参数后仅重新生成语音：同一凭据、无需重新创建/迁移文本凭据
    const saved2 = await tts.saveProvider('deepseek', {
      config: { region: 'global', modelId: 'deepseek-tts', voiceId: 'tide' }
    });
    expect(saved2.ok).toBe(true);
    const out2 = await tts.generateLegacy({ engineId: 'deepseek', payload: { text: '第一段字幕配音' } });
    expect(out2.ok).toBe(true);
    expect(capture.calls.length).toBe(2);
    expect(capture.calls[1].req.voiceId).toBe('tide');
    expect(capture.keys[1]).toBe(SECRET);
    expect(capture.leasesDuringRequest.length).toBe(1);
    expect(env.leaseManager.listValidLeases(credId, env.clock.iso()).length).toBe(0);
    expect(env.service.listCredentials({}).length).toBe(1);

    // 文本模型解析独立保持可用（同一凭据、独立租约）
    const resolvedText = await env.service.resolveForUse({
      capabilityId: llmCap.capabilityId,
      context: contextFor(llmCap, scopeFor(llmCap)),
      requestKind: 'test'
    });
    expect(resolvedText.ok).toBe(true);
    expect(resolvedText.secretValue).toBe(SECRET);
    expect(env.leaseManager.listValidLeases(credId, env.clock.iso()).length).toBe(1);
    await resolvedText.release();
    expect(env.leaseManager.listValidLeases(credId, env.clock.iso()).length).toBe(0);

    const rawCfg = fs.readFileSync(path.join(env.tmpDir, 'voice-online-config.json'), 'utf8');
    expect(rawCfg).not.toContain(SECRET);
    expect(rawCfg).toContain(credId);
  });

  it('不同供应商文本/语音彼此独立；跨供应商与区域错配拒绝复用，不回退其他密钥', async function () {
    const BIGMODEL_SECRET = 'sk-test-bigmodel-0123456789abcdef';
    const DEEPSEEK_SECRET = 'sk-test-deepseek-0123456789abcdef';
    const bigCap = catalog.getCapability('llm:bigmodel.chat');
    const dsLlmCap = catalog.getCapability('llm:deepseek.chat');
    const dsTtsCap = catalog.getCapability('tts:deepseek.content');

    const bigCred = await env.service.secretInput({
      action: 'create', capabilityId: bigCap.capabilityId, newSecret: BIGMODEL_SECRET,
      productScopeConfirm: true, scope: { accountType: 'unknown', region: 'cn' }
    });
    expect(bigCred.ok).toBe(true);
    const dsCred = await env.service.secretInput({
      action: 'create', capabilityId: dsLlmCap.capabilityId, newSecret: DEEPSEEK_SECRET,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'global' }
    });
    expect(dsCred.ok).toBe(true);
    const dsUnion = ['deepseek-chat', 'deepseek-tools-tts'];
    expect(env.service.updateScope({
      credentialId: dsCred.credentialId, scope: { apiProducts: dsUnion, productScope: dsUnion },
      productScopeConfirm: ['deepseek-tools-tts']
    }).ok).toBe(true);
    expect(env.service.bind({
      capabilityId: dsTtsCap.capabilityId,
      credentialRef: { credentialId: dsCred.credentialId, issuer: 'deepseek' },
      productScopeConfirm: dsUnion
    }).ok).toBe(true);

    // 不同供应商不混用：bigmodel 文本凭据不能绑定 deepseek 语音
    const crossBind = env.service.bind({
      capabilityId: dsTtsCap.capabilityId,
      credentialRef: { credentialId: bigCred.credentialId, issuer: 'zhipu-bigmodel' },
      productScopeConfirm: ['bigmodel-chat', 'deepseek-tools-tts']
    });
    expect(crossBind.ok).toBe(false);
    expect(crossBind.reasonCode).toBe('issuer_mismatch');

    // 各自能力解析各自凭据
    const rBig = await env.service.resolveForUse({
      capabilityId: bigCap.capabilityId, context: contextFor(bigCap, scopeFor(bigCap)), requestKind: 'test'
    });
    expect(rBig.ok).toBe(true);
    expect(rBig.secretValue).toBe(BIGMODEL_SECRET);
    await rBig.release();
    const rDs = await env.service.resolveForUse({
      capabilityId: dsTtsCap.capabilityId, context: contextFor(dsTtsCap, scopeFor(dsTtsCap)), requestKind: 'test'
    });
    expect(rDs.ok).toBe(true);
    expect(rDs.secretValue).toBe(DEEPSEEK_SECRET);
    await rDs.release();

    // 不同区域不混用：minimax-global 语音凭据（us-west）不能绑定到要求 global 的文本能力
    const miniTtsCap = catalog.getCapability('tts:minimax-native.content');
    const miniLlmCap = catalog.getCapability('llm:minimax.chat');
    const miniSecret = 'sk-test-minimax-global-0123456789abcdef';
    const miniCred = await env.service.secretInput({
      action: 'create', capabilityId: miniTtsCap.capabilityId, newSecret: miniSecret,
      productScopeConfirm: true, scope: { accountType: 'payg', region: 'us-west' }
    });
    expect(miniCred.ok).toBe(true);
    const regionBind = env.service.bind({
      capabilityId: miniLlmCap.capabilityId,
      credentialRef: { credentialId: miniCred.credentialId, issuer: 'minimax-global' },
      productScopeConfirm: ['minimax-t2a-v2', 'minimax-openai-chat']
    });
    expect(regionBind.ok).toBe(false);
    expect(env.registry.getBinding(miniLlmCap.consumerId, miniLlmCap.capabilityId)).toBeFalsy();

    // 跨区域 issuer（minimax-cn 文本 → minimax-global 语音）同供应商名也不得复用
    const miniCnCap = catalog.getCapability('llm:minimax-cn.chat');
    const miniCnCred = await env.service.secretInput({
      action: 'create', capabilityId: miniCnCap.capabilityId, newSecret: 'sk-test-minimax-cn-0123456789abcdef',
      productScopeConfirm: true, scope: { accountType: 'unknown', region: 'cn' }
    });
    expect(miniCnCred.ok).toBe(true);
    const crossRegion = env.service.bind({
      capabilityId: miniTtsCap.capabilityId,
      credentialRef: { credentialId: miniCnCred.credentialId, issuer: 'minimax-cn' },
      productScopeConfirm: ['minimax-cn-chat', 'minimax-t2a-v2']
    });
    expect(crossRegion.ok).toBe(false);
    expect(crossRegion.reasonCode).toBe('issuer_mismatch');
    // 凭据与绑定状态未被污染
    expect(env.registry.getBinding(miniTtsCap.consumerId, miniTtsCap.capabilityId).credentialRef.credentialId).toBe(miniCred.credentialId);
    expect(env.registry.getBinding(miniLlmCap.consumerId, miniLlmCap.capabilityId)).toBeFalsy();
  });
});

// ---------------------------------------------------------------------------
// 4. 统一入口 UI 静态守卫 / 过时文案 / 渲染进程不接触明文
// ---------------------------------------------------------------------------
describe('统一入口 UI 与安全边界（静态 + 脱敏）', function () {
  it('统一入口位于 AI 模型设置区，密码输入不显示明文，旧隐藏分区与既有函数保留', function () {
    const modelIdx = HTML.indexOf('id="cfg-sec-model"');
    const credIdx = HTML.indexOf('id="cfg-sec-ai-cred"');
    const section = HTML.slice(modelIdx, credIdx);
    for (const id of [
      'aiUnifiedPanel', 'aiUnifiedSummary', 'aiUnifiedMessage',
      'aiUnifiedTextCaps', 'aiUnifiedTextCap', 'aiUnifiedTextAccount', 'aiUnifiedTextRegion',
      'aiUnifiedTextWorkspace', 'aiUnifiedTextSecret', 'aiUnifiedVoiceCaps',
      'aiUnifiedVoiceCap', 'aiUnifiedVoiceAccount', 'aiUnifiedVoiceRegion',
      'aiUnifiedVoiceWorkspace', 'aiUnifiedVoiceSecret', 'aiUnifiedDiagnostics'
    ]) {
      expect(section, id).toContain('id="' + id + '"');
    }
    expect(section).toContain('id="aiUnifiedTextSecret" type="password" autocomplete="new-password"');
    expect(section).toContain('id="aiUnifiedVoiceSecret" type="password" autocomplete="new-password"');
    expect(HTML).toContain('id="cfg-sec-ai-cred"');
    expect(HTML).toContain('window.aiCredRefresh = function()');
    // 不按模型名猜测语音能力、不含旧独立 TTS 字面量
    expect(HTML).not.toContain('openai-gpt');
    expect(HTML).not.toContain('gpt-realtime');
    expect(HTML).not.toContain('secretRef');
    // 过时文案已清理（被既有测试钉死的“当前版本未接入可用的在线语音适配器”保留）
    expect(HTML).not.toContain('在线引擎当前不可用于生成');
    expect(HTML).not.toContain('后续在线语音能力将基于保留的在线引擎框架重新接入');
  });

  it('统一入口保存/复用函数：提交前清空密钥输入、显式确认、无本地存储明文、错误脱敏', function () {
    const saveIdx = HTML.indexOf('window.aiUnifiedSaveSecret = function(prefix)');
    expect(saveIdx).toBeGreaterThan(0);
    const saveSlice = HTML.slice(saveIdx, saveIdx + 3800);
    expect(saveSlice).toContain("secretEl.value = '';");
    expect(saveSlice.indexOf("secretEl.value = '';")).toBeLessThan(saveSlice.indexOf('window.api.aiCredentialSecretInput('));
    expect(saveSlice).toContain('delete payload.newSecret;');
    expect(saveSlice).not.toMatch(/localStorage|sessionStorage/);

    const reuseIdx = HTML.indexOf('window.aiUnifiedReuseTextToVoice = function(capabilityId)');
    expect(reuseIdx).toBeGreaterThan(0);
    const reuseSlice = HTML.slice(reuseIdx, reuseIdx + 6000);
    expect(reuseSlice).toContain('window.confirm(');
    expect(reuseSlice).toContain('aiCredentialUpdateScope(');
    expect(reuseSlice).toContain('aiCredentialBind(');
    expect(reuseSlice).toContain('mirrorConfirm: true');
    expect(reuseSlice).not.toMatch(/newSecret|apiKey:|localStorage|sessionStorage/);
    expect(reuseSlice).toContain('未回退其他密钥');

    const refreshIdx = HTML.indexOf('window.aiUnifiedRefresh = function()');
    expect(refreshIdx).toBeGreaterThan(0);
    const refreshSlice = HTML.slice(refreshIdx, refreshIdx + 2800);
    expect(refreshSlice).toContain('aiCapabilityList({})');
    expect(refreshSlice).toContain('aiCredentialList({})');
    expect(refreshSlice).toContain('aiCapabilityDiagnostics()');
    expect(refreshSlice).toContain('aiCredentialStatus(');

    const unifiedSlice = HTML.slice(HTML.indexOf('var _aiUnifiedState'), HTML.indexOf('/* ===== 视频缓存管理'));
    expect(unifiedSlice).not.toMatch(/localStorage|sessionStorage|console\.log/);
    expect(unifiedSlice).toContain('_rokitRedactSecretText');
    expect(unifiedSlice).toContain('_aiUnifiedRedact');
  });

  it('前端供应商→issuer 映射补齐有正式 Managed 定义的供应商，不含无映射供应商', function () {
    for (const pair of [
      "bigmodel: 'zhipu-bigmodel'", "zhipu: 'zhipu-zai'",
      "'kimi-cn': 'moonshot-cn'", "kimi: 'moonshot-global'",
      "tencent: 'tencent-tokenhub-cn'", "'tencent-sg': 'tencent-tokenhub-sg'",
      "byteplus: 'byteplus-ark'"
    ]) {
      expect(HTML, pair).toContain(pair);
    }
    const start = HTML.indexOf('var _VE_TEXT_PROVIDER_ISSUER = {');
    const end = HTML.indexOf('};', start);
    const block = HTML.slice(start, end);
    for (const unsupported of ['custom', 'mimo', 'openrouter', 'aws', 'modalabs', 'ppio', 'meta']) {
      expect(block, unsupported).not.toMatch(new RegExp('(^|[\\s,{])' + unsupported + '\\s*:'));
    }
  });

  it('单段/批量字幕配音链路复用既有调用链：只重生成语音不改文案，取消/错误契约保留', function () {
    const rowIdx = HTML.indexOf('function _capGenerateVoiceForRow(row)');
    const rowEnd = HTML.indexOf('function _capGenerateVoiceForSeg', rowIdx);
    const rowFn = HTML.slice(rowIdx, rowEnd);
    expect(rowFn).toContain('window.api.voiceEngineTestGenerate');
    expect(rowFn).not.toMatch(/window\.api\.generate\s*\(/);

    const segIdx = HTML.indexOf('function _capGenerateVoiceForSeg');
    const segEnd = HTML.indexOf('function _capVoiceLoadingStart', segIdx);
    const segFn = HTML.slice(segIdx, segEnd);
    expect(segFn).toContain('_capGenerateVoiceForRow(row)');
    expect(segFn).not.toMatch(/window\.api\.generate\s*\(/);

    const finIdx = HTML.indexOf('function captionFinalize()');
    expect(finIdx).toBeGreaterThan(0);
    const finSlice = HTML.slice(finIdx, finIdx + 14000);
    expect(finSlice).toContain('window.api.voiceEngineTestGenerate');
    expect(finSlice).toContain('__captionVoiceCancelled');
    expect(HTML).toContain('onclick="captionCancelVoiceGeneration()"');
    expect(HTML).toContain('window.captionCancelVoiceGeneration = function()');
    for (const code of ['online-adapter-unavailable', 'engine-not-implemented', 'text-mismatch', 'bad-payload']) {
      expect(HTML).toContain(code);
    }
  });

  it('错误与列出结果不含密钥；诊断输出不含任何密钥字段', function () {
    const env = createEnv({ startMs: Date.now() });
    try {
      const secret = 'sk-test-redact-check-0123456789abcdef';
      const cap = catalog.getCapability('llm:aliyun.chat');
      return (async function () {
        await env.service.initialize();
        const created = await env.service.secretInput({
          action: 'create', capabilityId: cap.capabilityId, newSecret: secret,
          productScopeConfirm: true, scope: { accountType: 'unknown', region: 'cn' }
        });
        expect(created.ok).toBe(true);
        const bad = await env.service.secretInput({
          action: 'create', capabilityId: cap.capabilityId, newSecret: '',
          productScopeConfirm: true, scope: { accountType: 'unknown', region: 'cn' }
        });
        expect(bad.ok).toBe(false);
        const outputs = [
          JSON.stringify(created), JSON.stringify(bad),
          JSON.stringify(env.service.listCredentials({})),
          JSON.stringify(env.service.consumerStatus({ capabilityId: cap.capabilityId, context: { region: 'cn' } }))
        ];
        for (const out of outputs) {
          expect(out).not.toContain(secret);
          expect(out).not.toMatch(/secretRef|secretValue/);
        }
        const diagJson = JSON.stringify(diagnosticsMod.buildCapabilityDiagnostics({ onlineEngines: listRuntimeEngines() }));
        expect(diagJson).not.toContain(secret);
        expect(diagJson).not.toMatch(/secretRef|secretValue/);
      })().finally(function () { env.cleanup(); });
    } catch (e) {
      env.cleanup();
      throw e;
    }
  });
});