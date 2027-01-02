'use strict';

// ROKIT-ONLINE-VOICE-MULTI-PROVIDER-IMPLEMENTATION-001
// 离线测试：文本 API Key -> 同供应商在线语音能力的自动复用（目录驱动、无硬编码供应商）。
// 覆盖：计划推导、账户类型/区域/产品范围、幂等、既有凭据补齐、多凭据歧义、失败关闭，
// 以及 preload / service / renderer 接线与「不新增凭据输入」约束。
// 全部为纯离线：不联网、不读写真实密钥、不触碰真实数据库（使用内存 fake registry）。

const fs = require('fs');
const path = require('path');
const catalog = require('../electron/ai/capability-catalog');
const { createVoiceAutoReuse } = require('../electron/ai/voice-auto-reuse');

const ROOT = path.resolve(__dirname, '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
const SERVICE = fs.readFileSync(path.join(ROOT, 'electron', 'ai', 'service.js'), 'utf8');
const MODULE_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'ai', 'voice-auto-reuse.js'), 'utf8');

const ALL_LLM_PROVIDERS = ['openai', 'gemini', 'deepseek', 'volcengine', 'siliconflow', 'minimax', 'minimax-cn', 'aliyun', 'bigmodel', 'zhipu', 'kimi-cn', 'kimi', 'tencent', 'tencent-sg', 'byteplus', 'custom'];

function fakeDeps(options) {
  const o = options || {};
  const calls = { adopt: [], update: [] };
  const deps = {
    catalog: catalog,
    registry: {
      available: true,
      listCredentials: function () { return o.credentials || []; }
    },
    adoptLegacy: async function (input) {
      calls.adopt.push(input);
      if (o.adoptResult) return o.adoptResult;
      return { ok: true, credentialId: 'cred_auto_1' };
    },
    updateScope: function (input) {
      calls.update.push(input);
      if (o.updateResult) return o.updateResult;
      return { ok: true };
    },
    legacyReader: o.legacyReader === null ? null : (o.legacyReader || { getLlmProviderId: function () { return o.providerId === undefined ? 'minimax-cn' : o.providerId; } })
  };
  return { deps: deps, calls: calls };
}

function derivedCredential(overrides) {
  return Object.assign({
    credentialId: 'cred_existing_1',
    issuer: 'minimax-cn',
    status: 'active',
    legacyOrigin: { sourceKind: 'llm-api-key' },
    scope: { region: 'cn', accountType: 'payg', apiProducts: ['minimax-cn-chat'], productScope: ['minimax-cn-chat'] }
  }, overrides || {});
}

describe('自动复用计划推导（目录驱动）', function () {
  const auto = createVoiceAutoReuse(fakeDeps({}).deps);

  it('模块源码不硬编码任何供应商名', function () {
    expect(/minimax|siliconflow|doubao|qwen|cosyvoice|openai|deepseek|gemini/i.test(MODULE_SRC)).toBe(false);
  });

  it('MiniMax 中国区：带账户类型时推导 LLM + 同 issuer 的 HTTP 与 WS 语音能力，区域与产品范围正确', function () {
    const p = auto.plan('minimax-cn', { accountTypeHint: 'payg' });
    expect(p.ok).toBe(true);
    expect(p.issuer).toBe('minimax-cn');
    expect(p.llmCapabilityId).toBe('llm:minimax-cn.chat');
    expect(p.voiceCapabilities).toContain('tts:minimax-native-cn.content');
    expect(p.voiceCapabilities).toContain('tts:minimax-native-cn-ws.content');
    expect(p.region).toBe('cn');
    expect(p.products).toContain('minimax-cn-chat');
    expect(p.products).toContain('minimax-t2a-v2-cn');
    expect(p.accountType).toBe('payg');
    expect(p.accountTypeSource).toBe('settings-hint');
  });

  it('MiniMax 中国区：无账户类型提示且允许列表不含 unknown 时失败关闭，绝不猜测账户类型', function () {
    const p = auto.plan('minimax-cn', {});
    expect(p.ok).toBe(false);
    expect(p.reasonCode).toBe('account_type_unconfirmed');
    expect(p.issuer).toBe('minimax-cn');
    expect(p.allowedAccountTypes).toEqual(['payg', 'subscription']);
    expect(p.accountType).toBeUndefined();
    expect(p.accountTypeSource).toBeUndefined();
  });

  it('账户类型：合法 hint 生效；非法 hint 不得被静默替换为允许列表首项', function () {
    expect(auto.plan('minimax-cn', { accountTypeHint: 'payg' }).accountType).toBe('payg');
    expect(auto.plan('minimax-cn', { accountTypeHint: 'subscription' }).accountType).toBe('subscription');
    const bad = auto.plan('minimax-cn', { accountTypeHint: 'enterprise' });
    expect(bad.ok).toBe(false);
    expect(bad.reasonCode).toBe('account_type_unconfirmed');
    expect(bad.accountType).toBeUndefined();
  });

  it('允许 unknown 的供应商默认使用 unknown，不猜测账户类型', function () {
    const p = auto.plan('deepseek', {});
    expect(p.ok).toBe(true);
    expect(p.issuer).toBe('deepseek');
    expect(p.voiceCapabilities).toContain('tts:deepseek.content');
    expect(p.accountType).toBe('unknown');
    expect(p.accountTypeSource).toBe('default-unknown');
  });

  it('阿里云：语音能力官方要求 Workspace，自动复用失败关闭并给出准确原因', function () {
    const p = auto.plan('aliyun', {});
    expect(p.ok).toBe(false);
    expect(p.reasonCode).toBe('voice_requires_workspace');
    expect(Array.isArray(p.blockedCapabilities)).toBe(true);
    expect(p.blockedCapabilities.length).toBeGreaterThan(0);
  });

  it('火山方舟 LLM 与豆包语音 issuer 不同：不产生任何自动复用', function () {
    const p = auto.plan('volcengine', {});
    expect(p.ok).toBe(false);
    expect(p.reasonCode).toBe('no_voice_capability_for_issuer');
    expect(p.issuer).toBe('volcengine-ark');
  });

  it('未登记的供应商（例如 custom）不产生自动复用', function () {
    const p = auto.plan('custom', {});
    expect(p.ok).toBe(false);
    expect(p.reasonCode).toBe('llm_capability_not_registered');
  });

  it('全部文本供应商：推导结果必须满足目录约束（区域/账户类型/产品范围）', function () {
    const caps = catalog.listCapabilities({});
    for (const providerId of ALL_LLM_PROVIDERS) {
      const p = auto.plan(providerId, {});
      if (!p.ok) {
        expect(['llm_capability_not_registered', 'no_voice_capability_for_issuer', 'voice_requires_workspace', 'region_conflict', 'account_type_conflict', 'account_type_unconfirmed', 'invalid_product_scope']).toContain(p.reasonCode);
        continue;
      }
      const involved = [p.llmCapabilityId].concat(p.voiceCapabilities).map(function (id) {
        return caps.filter(function (c) { return c.capabilityId === id; })[0];
      });
      for (const c of involved) {
        expect(c).toBeTruthy();
        expect(c.requirements.regions).toContain(p.region);
        expect(c.requirements.allowedAccountTypes).toContain(p.accountType);
        expect(p.products).toContain(c.apiProduct);
        expect(c.issuer).toBe(p.issuer);
      }
      const known = catalog.listApiProductsForIssuer(p.issuer);
      for (const prod of p.products) expect(known).toContain(prod);
    }
  });
});

describe('自动复用执行（幂等 / 补齐 / 歧义 / 失败关闭）', function () {
  it('无凭据时登记一次：目标恒为 LLM 能力，产品范围覆盖全部语音产品，不含任何密钥', async function () {
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [] });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({ accountTypeHint: 'payg' });
    expect(res.ok).toBe(true);
    expect(res.reused).toBe(true);
    expect(res.action).toBe('adopted');
    expect(f.calls.adopt.length).toBe(1);
    const input = f.calls.adopt[0];
    expect(input.sourceKind).toBe('llm-api-key');
    expect(input.targetCapabilityId).toBe('llm:minimax-cn.chat');
    expect(input.syncSecretIfChanged).toBe(true);
    expect(input.productScopeConfirm).toContain('minimax-cn-chat');
    expect(input.productScopeConfirm).toContain('minimax-t2a-v2-cn');
    expect(input.scope.region).toBe('cn');
    expect(input.scope.accountType).toBe('payg');
    expect(Object.keys(input)).not.toContain('apiKey');
    expect(Object.keys(input)).not.toContain('newSecret');
    expect(JSON.stringify(res)).not.toMatch(/secret|apiKey|authorization/i);
  });

  it('已有文本派生凭据但产品范围不足：只补齐 scope，不新建凭据', async function () {
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [derivedCredential()] });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({});
    expect(res.ok).toBe(true);
    expect(res.action).toBe('scope-updated');
    expect(f.calls.adopt.length).toBe(0);
    expect(f.calls.update.length).toBe(1);
    const upd = f.calls.update[0];
    expect(upd.credentialId).toBe('cred_existing_1');
    expect(upd.scope.apiProducts).toContain('minimax-t2a-v2-cn');
    expect(upd.productScopeConfirm).toContain('minimax-t2a-v2-cn');
    // 授权边界：绝不改写既有凭据的 accountType / region，只提交产品字段
    expect(upd.scope.region).toBeUndefined();
    expect(upd.scope.accountType).toBeUndefined();
    expect(Object.keys(upd.scope).sort()).toEqual(['apiProducts', 'productScope']);
  });

  it('已有凭据已完整：幂等，不产生任何写入', async function () {
    const complete = derivedCredential({
      scope: {
        region: 'cn',
        accountType: 'payg',
        apiProducts: ['minimax-cn-chat', 'minimax-t2a-v2-cn', 'minimax-t2a-v2-ws-cn'],
        productScope: ['minimax-cn-chat', 'minimax-t2a-v2-cn', 'minimax-t2a-v2-ws-cn']
      }
    });
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [complete] });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({});
    expect(res.ok).toBe(true);
    expect(res.action).toBe('unchanged');
    expect(f.calls.adopt.length).toBe(0);
    expect(f.calls.update.length).toBe(0);
  });

  it('同 issuer 存在多条 active 凭据：拒绝写入并报告歧义（不伪造可用）', async function () {
    const other = { credentialId: 'cred_other', issuer: 'minimax-cn', status: 'active', legacyOrigin: { sourceKind: 'voice-legacy' }, scope: { region: 'cn', accountType: 'payg', apiProducts: [] } };
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [derivedCredential(), other] });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({});
    expect(res.ok).toBe(true);
    expect(res.reused).toBe(false);
    expect(res.reasonCode).toBe('auto_reuse_ambiguous');
    expect(f.calls.adopt.length).toBe(0);
    expect(f.calls.update.length).toBe(0);
  });

  it('仅存在非文本派生凭据：不新建凭据，避免制造歧义', async function () {
    const manual = { credentialId: 'cred_manual', issuer: 'minimax-cn', status: 'active', legacyOrigin: { sourceKind: 'voice-legacy' }, scope: { region: 'cn', accountType: 'payg', apiProducts: [] } };
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [manual] });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({});
    expect(res.reused).toBe(false);
    expect(res.reasonCode).toBe('auto_reuse_ambiguous');
    expect(f.calls.adopt.length).toBe(0);
  });

  it('登记失败：返回真实原因码，不写缓存、不伪造成功', async function () {
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [], adoptResult: { ok: false, reasonCode: 'legacy_secret_missing' } });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({ accountTypeHint: 'payg' });
    expect(res.ok).toBe(false);
    expect(res.reused).toBe(false);
    expect(res.reasonCode).toBe('legacy_secret_missing');
  });

  it('scope 补齐失败：返回真实原因码', async function () {
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [derivedCredential()], updateResult: { ok: false, reasonCode: 'scope_integrity_failed' } });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({});
    expect(res.ok).toBe(false);
    expect(res.reasonCode).toBe('scope_integrity_failed');
  });

  it('账户类型未确认且没有既有凭据：失败关闭，不创建凭据、不写入猜测值', async function () {
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [] });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({});
    expect(res.ok).toBe(true);
    expect(res.reused).toBe(false);
    expect(res.action).toBe('none');
    expect(res.reasonCode).toBe('account_type_unconfirmed');
    expect(res.allowedAccountTypes).toEqual(['payg', 'subscription']);
    expect(f.calls.adopt.length).toBe(0);
    expect(f.calls.update.length).toBe(0);
  });

  it('账户类型未确认但已有凭据带出可信值：按既有凭据补齐，不改写 accountType / region', async function () {
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [derivedCredential()] });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({});
    expect(res.ok).toBe(true);
    expect(res.action).toBe('scope-updated');
    expect(res.accountTypeSource).toBe('existing-credential');
    expect(res.accountType).toBe('payg');
    expect(res.region).toBe('cn');
    expect(f.calls.update[0].scope.accountType).toBeUndefined();
    expect(f.calls.update[0].scope.region).toBeUndefined();
  });

  it('既有凭据作用域不满足语音能力：失败关闭，不改写、不补齐任何产品', async function () {
    const wrongRegion = derivedCredential({
      scope: { region: 'global', accountType: 'payg', apiProducts: ['minimax-cn-chat'], productScope: ['minimax-cn-chat'] }
    });
    const f = fakeDeps({ providerId: 'minimax-cn', credentials: [wrongRegion] });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({ accountTypeHint: 'payg' });
    expect(res.ok).toBe(true);
    expect(res.reused).toBe(false);
    expect(res.action).toBe('none');
    expect(res.reasonCode).toBe('existing_scope_incompatible');
    expect(res.existingScope).toEqual({ region: 'global', accountType: 'payg' });
    expect(res.requiredRegions).toContain('cn');
    expect(f.calls.adopt.length).toBe(0);
    expect(f.calls.update.length).toBe(0);

    const wrongAccountType = derivedCredential({
      scope: { region: 'cn', accountType: 'enterprise', apiProducts: ['minimax-cn-chat'], productScope: ['minimax-cn-chat'] }
    });
    const f2 = fakeDeps({ providerId: 'minimax-cn', credentials: [wrongAccountType] });
    const auto2 = createVoiceAutoReuse(f2.deps);
    const res2 = await auto2.run({ accountTypeHint: 'payg' });
    expect(res2.reasonCode).toBe('existing_scope_incompatible');
    expect(res2.allowedAccountTypes).toEqual(['payg', 'subscription']);
    expect(f2.calls.update.length).toBe(0);
  });

  it('缺少 legacy reader 或未配置文本供应商：失败关闭', async function () {
    const noReader = createVoiceAutoReuse(fakeDeps({ legacyReader: null }).deps);
    expect((await noReader.run({})).reasonCode).toBe('legacy_reader_unavailable');
    const noProvider = createVoiceAutoReuse(fakeDeps({ providerId: '' }).deps);
    expect((await noProvider.run({})).reasonCode).toBe('llm_provider_unconfigured');
  });

  it('无语音能力的供应商：reused=false 且给出准确原因，不影响文字生成', async function () {
    const f = fakeDeps({ providerId: 'volcengine', credentials: [] });
    const auto = createVoiceAutoReuse(f.deps);
    const res = await auto.run({});
    expect(res.ok).toBe(true);
    expect(res.reused).toBe(false);
    expect(res.reasonCode).toBe('no_voice_capability_for_issuer');
    expect(f.calls.adopt.length).toBe(0);
  });
});

describe('接线与产品原则约束', function () {
  it('preload 暴露自动复用通道且不携带密钥参数', function () {
    expect(PRELOAD).toContain("aiCredentialAutoReuseVoice");
    expect(PRELOAD).toContain("'ai-credential:auto-reuse-voice'");
  });

  it('service 注册自动复用通道，并只允许 accountTypeHint 字段', function () {
    expect(SERVICE).toContain("'ai-credential:auto-reuse-voice'");
    expect(SERVICE).toContain("const AUTO_REUSE_ALLOWED_KEYS = ['accountTypeHint'];");
    expect(SERVICE).toContain('createVoiceAutoReuse');
  });

  it('renderer 在保存/测试/刷新时触发自动复用，且不新增任何密钥输入', function () {
    expect(INDEX).toContain('window.aiAutoReuseVoiceCredentials');
    expect(INDEX).toContain('aiCredentialAutoReuseVoice');
    const calls = INDEX.match(/aiAutoReuseVoiceCredentials\(/g) || [];
    expect(calls.length).toBeGreaterThanOrEqual(4);
    // 自动复用调用不得附带任何明文密钥字段
    const autoReuseSrc = INDEX.slice(INDEX.indexOf('window.aiAutoReuseVoiceCredentials'), INDEX.indexOf('window.aiAutoReuseVoiceCredentials') + 900);
    expect(autoReuseSrc).not.toMatch(/apiKey\s*:/);
    expect(autoReuseSrc).not.toMatch(/newSecret/);
  });

  it('普通用户可见的语音面板只暴露供应商、模型与可用状态', function () {
    expect(INDEX).toContain('_veVisibleModelBlock');
    expect(INDEX).toContain('voiceOnlineSelectModel');
    // 账户类型/复用按钮/治理面板仍保留在隐藏的内部区域
    expect(INDEX).toContain("'<div style=\"display:none\" aria-hidden=\"true\">' +");
  });

  it('模型切换只保存配置，不提交密钥', function () {
    const start = INDEX.indexOf('window.voiceOnlineSelectModel');
    const src = INDEX.slice(start, start + 1600);
    expect(src).toContain('voiceOnlineProviderSave');
    expect(src).toContain('delete next.apiKey');
    expect(src).not.toMatch(/payload\.apiKey\s*=/);
  });
});
