'use strict';

// ROKIT-ONLINE-VOICE-MULTI-PROVIDER-IMPLEMENTATION-001
// 复用策略边界验证（独立审查 M2 + 用户「部分授权」）：
//   * 目标语音能力必须 reusable === true，即使 autoReuse === true；
//   * 源绑定 reusable === false 仅在 autoReuse === true 时被放宽（用户授权的唯一放宽）；
//   * 该放宽不覆盖 issuer 一致性与产品覆盖校验；
//   * 自动复用计划器绝不选择 reusable === false 的语音能力。
// 纯离线：真实 policy + 真实能力目录 + 构造凭据对象；不读密钥、不联网。

const catalog = require('../electron/ai/capability-catalog');
const { evaluatePolicy } = require('../electron/ai/policy');
const { createVoiceAutoReuse } = require('../electron/ai/voice-auto-reuse');

const VOICE_CAP = 'tts:minimax-native-cn.content';
const LLM_CAP = 'llm:minimax-cn.chat';
const ALL_LLM_PROVIDERS = ['openai', 'gemini', 'deepseek', 'volcengine', 'siliconflow', 'minimax', 'minimax-cn', 'aliyun', 'bigmodel', 'zhipu', 'kimi-cn', 'kimi', 'tencent', 'tencent-sg', 'byteplus', 'custom'];

function cred(overrides) {
  return Object.assign({
    credentialId: 'cred_policy_1',
    issuer: 'minimax-cn',
    status: 'active',
    authScheme: 'bearer',
    scope: {
      region: 'cn',
      accountType: 'payg',
      apiProducts: ['minimax-cn-chat', 'minimax-t2a-v2-cn'],
      productScope: ['minimax-cn-chat', 'minimax-t2a-v2-cn']
    }
  }, overrides || {});
}

function evaluate(opts) {
  const o = opts || {};
  const capability = Object.assign({}, catalog.getCapability(VOICE_CAP), o.capabilityPatch || {});
  const otherBindings = o.otherBindings === undefined
    ? [{ capabilityId: LLM_CAP, issuer: 'minimax-cn', apiProduct: 'minimax-cn-chat', reusable: false }]
    : o.otherBindings;
  return evaluatePolicy({
    capability: capability,
    credential: o.credential || cred(),
    credentialRef: { credentialId: 'cred_policy_1', issuer: 'minimax-cn' },
    providerAuthScheme: 'bearer',
    context: {},
    otherBindings: otherBindings,
    autoReuse: o.autoReuse === true
  });
}

describe('复用策略边界（reusable 语义）', function () {
  it('基线：autoReuse=true 时允许复用 reusable=false 的源文本能力', function () {
    const r = evaluate({ autoReuse: true });
    expect(r.ok, JSON.stringify(r)).toBe(true);
  });

  it('显式绑定路径（autoReuse 不为 true）仍要求源能力 reusable=true', function () {
    const r = evaluate({ autoReuse: false });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('scope_mismatch');
    expect(r.scopeDetail.field).toBe('reusable');
  });

  it('目标语音能力 reusable !== true 时，即使 autoReuse=true 也必须拒绝', function () {
    const r = evaluate({ autoReuse: true, capabilityPatch: { reusable: false } });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('scope_mismatch');
    expect(r.scopeDetail.field).toBe('reusable');
  });

  it('autoReuse 放宽不覆盖产品覆盖校验', function () {
    const r = evaluate({
      autoReuse: true,
      otherBindings: [{ capabilityId: LLM_CAP, issuer: 'minimax-cn', apiProduct: 'minimax-not-in-scope', reusable: false }]
    });
    expect(r.ok).toBe(false);
    expect(r.scopeDetail.field).toBe('api_product');
  });

  it('autoReuse 放宽不覆盖 issuer 一致性校验', function () {
    const r = evaluate({
      autoReuse: true,
      otherBindings: [{ capabilityId: LLM_CAP, issuer: 'other-issuer', apiProduct: 'minimax-cn-chat', reusable: false }]
    });
    expect(r.ok).toBe(false);
    expect(r.reasonCode).toBe('issuer_mismatch');
  });

  it('autoReuse 放宽不覆盖区域校验', function () {
    const r = evaluate({
      autoReuse: true,
      credential: cred({ scope: { region: 'us-west', accountType: 'payg', apiProducts: ['minimax-cn-chat', 'minimax-t2a-v2-cn'], productScope: ['minimax-cn-chat', 'minimax-t2a-v2-cn'] } })
    });
    expect(r.ok).toBe(false);
    expect(r.scopeDetail.field).toBe('region');
  });

  it('autoReuse 放宽不覆盖账户类型校验', function () {
    const r = evaluate({
      autoReuse: true,
      credential: cred({ scope: { region: 'cn', accountType: 'enterprise', apiProducts: ['minimax-cn-chat', 'minimax-t2a-v2-cn'], productScope: ['minimax-cn-chat', 'minimax-t2a-v2-cn'] } })
    });
    expect(r.ok).toBe(false);
  });
});

describe('自动复用计划器不得绕过 reusable / pilot / implemented', function () {
  const auto = createVoiceAutoReuse({
    catalog: catalog,
    registry: { available: false },
    adoptLegacy: async function () { return { ok: true }; },
    updateScope: function () { return { ok: true }; },
    legacyReader: { getLlmProviderId: function () { return ''; } }
  });

  it('任何计划结果里的语音能力都必须 reusable !== false、pilot === true 且 implemented', function () {
    const caps = catalog.listCapabilities({});
    let checked = 0;
    for (const providerId of ALL_LLM_PROVIDERS) {
      const p = auto.plan(providerId, { accountTypeHint: 'payg' });
      if (!p.ok) continue;
      for (const id of p.voiceCapabilities) {
        const c = caps.filter(function (x) { return x.capabilityId === id; })[0];
        expect(c, '未知能力 ' + id).toBeTruthy();
        expect(c.reusable, id + ' 不得为 reusable=false').not.toBe(false);
        expect(c.pilot, id + ' 必须 pilot').toBe(true);
        expect(c.implementationStatus, id + ' 必须 implemented').toBe('implemented');
        expect(c.surface).toBe('voice-online');
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('目录中 reusable === false 的语音能力永远不会被任何计划选中', function () {
    const nonReusable = catalog.listCapabilities({})
      .filter(function (c) { return c.surface === 'voice-online' && c.reusable === false; })
      .map(function (c) { return c.capabilityId; });
    expect(nonReusable.length).toBeGreaterThan(0);
    for (const providerId of ALL_LLM_PROVIDERS) {
      const p = auto.plan(providerId, { accountTypeHint: 'payg' });
      if (!p.ok) continue;
      for (const id of p.voiceCapabilities) {
        expect(nonReusable).not.toContain(id);
      }
    }
  });
});
