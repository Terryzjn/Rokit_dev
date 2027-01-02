'use strict';

// Automatic, catalog-driven reuse of the already saved AI model API Key for
// same-issuer online speech capabilities.
//
// Design rules (see ROKIT-ONLINE-VOICE-MULTI-PROVIDER-IMPLEMENTATION-001):
//   * The user never re-enters a key: the existing legacy `llm-api-key` slot is
//     the only source. No plaintext ever crosses IPC or reaches the renderer.
//   * Nothing is hardcoded per vendor: the plan is derived from the Capability
//     Catalog (issuer / apiProduct / regions / allowedAccountTypes / reusable /
//     workspaceRequired / pilot / implementationStatus).
//   * Security boundaries are preserved: issuer, region, product scope and
//     account-type policy are still enforced by Resolver/Policy at call time.
//     This module only registers the credential scope; it never relaxes policy.
//   * An existing credential is never rewritten: only missing apiProducts are
//     added. Its accountType and region are read, validated and reported, but
//     never written back (user-confirmed authorization boundary). When the
//     existing scope cannot satisfy the voice capability the run fails closed
//     with `existing_scope_incompatible` and writes nothing.
//   * Fail-closed: when the plan cannot be computed safely (region conflict,
//     account-type conflict, unconfirmed account type, workspace required,
//     ambiguous existing credentials) nothing is written and an accurate
//     reasonCode is returned. The account type is never guessed: it comes only
//     from the settings hint, an existing credential, or an explicit
//     `unknown` allow-list entry.

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function uniq(list) {
  const out = [];
  for (const v of list) { if (out.indexOf(v) < 0) out.push(v); }
  return out;
}

function intersect(a, b) {
  return a.filter(function (x) { return b.indexOf(x) >= 0; });
}

function normalizeAccountType(v) {
  const s = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  if (!s) return '';
  if (s === 'pay-as-you-go' || s === 'payg') return 'payg';
  if (s === 'subscription' || s === 'm-plan' || s === 'mplan') return 'subscription';
  if (s === 'free' || s === 'enterprise' || s === 'unknown') return s;
  return '';
}

function isTextKeyDerived(cred) {
  if (!cred || !isPlainObject(cred.legacyOrigin)) return false;
  const src = cred.legacyOrigin.sourceKind || cred.legacyOrigin.source || '';
  return String(src) === 'llm-api-key';
}

function scopeProducts(scope) {
  const s = isPlainObject(scope) ? scope : {};
  const a = Array.isArray(s.apiProducts) ? s.apiProducts : [];
  const p = Array.isArray(s.productScope) ? s.productScope : [];
  return uniq(a.concat(p).map(function (x) { return String(x); }));
}

function createVoiceAutoReuse(deps) {
  const d = deps || {};
  const catalog = d.catalog;
  const registry = d.registry;
  const adoptLegacy = d.adoptLegacy;
  const updateScope = d.updateScope;
  const legacyReader = d.legacyReader || null;

  function allCapabilities() {
    try { return catalog.listCapabilities({}) || []; } catch (_e) { return []; }
  }

  function llmCapabilityForProvider(providerId) {
    const pid = String(providerId || '').trim();
    if (!pid) return null;
    const caps = allCapabilities().filter(function (c) {
      return c && c.surface === 'llm' && String(c.providerId || '') === pid;
    });
    if (!caps.length) return null;
    const supported = caps.filter(function (c) {
      return c.implementationStatus === 'implemented' && catalog.isResolverSupported(c) === true;
    });
    return supported[0] || null;
  }

  // Compute what could be registered. Pure: no registry / secret access.
  function plan(providerId, options) {
    const o = isPlainObject(options) ? options : {};
    const llmCap = llmCapabilityForProvider(providerId);
    if (!llmCap) {
      return { ok: false, reasonCode: 'llm_capability_not_registered', providerId: String(providerId || '') };
    }
    const issuer = llmCap.issuer;
    const voiceCaps = allCapabilities().filter(function (c) {
      return c && c.surface === 'voice-online' && c.issuer === issuer &&
        c.pilot === true && c.implementationStatus === 'implemented' &&
        catalog.isResolverSupported(c) === true && c.reusable !== false;
    });
    if (!voiceCaps.length) {
      return { ok: false, reasonCode: 'no_voice_capability_for_issuer', issuer: issuer, llmCapabilityId: llmCap.capabilityId, voiceCapabilities: [] };
    }
    const blocked = [];
    const usable = [];
    for (const c of voiceCaps) {
      if (c.requirements && c.requirements.workspaceRequired === true) {
        blocked.push({ capabilityId: c.capabilityId, providerId: c.providerId, reasonCode: 'voice_requires_workspace' });
      } else {
        usable.push(c);
      }
    }
    if (!usable.length) {
      return {
        ok: false,
        reasonCode: 'voice_requires_workspace',
        issuer: issuer,
        llmCapabilityId: llmCap.capabilityId,
        voiceCapabilities: [],
        blockedCapabilities: blocked
      };
    }

    // Region: the credential scope must satisfy the LLM capability AND every
    // usable voice capability. An empty intersection cannot be registered.
    let regions = llmCap.requirements.regions.slice();
    for (const c of usable) regions = intersect(regions, c.requirements.regions);
    if (!regions.length) {
      return { ok: false, reasonCode: 'region_conflict', issuer: issuer, llmCapabilityId: llmCap.capabilityId, voiceCapabilities: usable.map(function (c) { return c.capabilityId; }), blockedCapabilities: blocked };
    }
    const region = llmCap.requirements.regions.filter(function (r) { return regions.indexOf(r) >= 0; })[0] || regions[0];

    // Account type: intersection of every involved capability's allow-list.
    let allowed = llmCap.requirements.allowedAccountTypes.slice();
    for (const c of usable) allowed = intersect(allowed, c.requirements.allowedAccountTypes);
    if (!allowed.length) {
      return { ok: false, reasonCode: 'account_type_conflict', issuer: issuer, llmCapabilityId: llmCap.capabilityId, voiceCapabilities: usable.map(function (c) { return c.capabilityId; }), blockedCapabilities: blocked };
    }

    const products = uniq([llmCap.apiProduct].concat(usable.map(function (c) { return c.apiProduct; })));
    const known = (catalog.listApiProductsForIssuer(issuer) || []).map(String);
    const unknownProducts = products.filter(function (p) { return known.indexOf(String(p)) < 0; });
    if (unknownProducts.length) {
      return { ok: false, reasonCode: 'invalid_product_scope', issuer: issuer, llmCapabilityId: llmCap.capabilityId, unknownProducts: unknownProducts };
    }

    const hint = normalizeAccountType(o.accountTypeHint);
    const existing = normalizeAccountType(o.existingAccountType);
    let accountType = '';
    let accountTypeSource = '';
    if (hint && allowed.indexOf(hint) >= 0) { accountType = hint; accountTypeSource = 'settings-hint'; }
    else if (existing && allowed.indexOf(existing) >= 0) { accountType = existing; accountTypeSource = 'existing-credential'; }
    else if (allowed.indexOf('unknown') >= 0) { accountType = 'unknown'; accountTypeSource = 'default-unknown'; }
    else {
      // 账户类型无法确认：绝不猜测并写入持久层。真实可用性优先于自动接通，
      // 语音侧按真实状态显示不可用，直到用户提供账户类型或已有凭据带出该值。
      return {
        ok: false,
        reasonCode: 'account_type_unconfirmed',
        issuer: issuer,
        llmCapabilityId: llmCap.capabilityId,
        voiceCapabilities: usable.map(function (c) { return c.capabilityId; }),
        voiceProviderIds: usable.map(function (c) { return c.providerId; }),
        blockedCapabilities: blocked,
        regions: regions,
        allowedAccountTypes: allowed,
        products: products
      };
    }

    return {
      ok: true,
      issuer: issuer,
      llmCapabilityId: llmCap.capabilityId,
      voiceCapabilities: usable.map(function (c) { return c.capabilityId; }),
      voiceProviderIds: usable.map(function (c) { return c.providerId; }),
      blockedCapabilities: blocked,
      regions: regions,
      region: region,
      accountType: accountType,
      accountTypeSource: accountTypeSource,
      allowedAccountTypes: allowed,
      products: products
    };
  }

  function activeCredentialsForIssuer(issuer) {
    if (!registry || !registry.available || typeof registry.listCredentials !== 'function') return [];
    let rows = [];
    try { rows = registry.listCredentials({ issuer: issuer, status: 'active' }) || []; } catch (_e) { rows = []; }
    return rows.filter(function (c) {
      return c && String(c.issuer || '') === String(issuer) && String(c.status || '') === 'active';
    });
  }

  // Execute the plan. Never returns or logs secret material.
  async function run(input) {
    const inp = isPlainObject(input) ? input : {};
    if (!legacyReader || typeof legacyReader.getLlmProviderId !== 'function') {
      return { ok: false, reasonCode: 'legacy_reader_unavailable' };
    }
    let providerId = '';
    try { providerId = String(legacyReader.getLlmProviderId() || ''); } catch (_e) { providerId = ''; }
    if (!providerId) return { ok: false, reasonCode: 'llm_provider_unconfigured' };

    const pre = plan(providerId, { accountTypeHint: inp.accountTypeHint });
    // 账户类型未确认时不能直接放弃：已有凭据上的 accountType 是可信来源，
    // 必须先看过既有凭据再决定是否失败关闭。
    const accountTypeUnconfirmed = pre.ok !== true && pre.reasonCode === 'account_type_unconfirmed';
    if (!pre.ok && !accountTypeUnconfirmed) {
      return {
        ok: true,
        reused: false,
        action: 'none',
        reasonCode: pre.reasonCode,
        issuer: pre.issuer || null,
        llmCapabilityId: pre.llmCapabilityId || null,
        voiceCapabilities: pre.voiceCapabilities || [],
        blockedCapabilities: pre.blockedCapabilities || []
      };
    }

    const creds = activeCredentialsForIssuer(pre.issuer);
    const derived = creds.filter(isTextKeyDerived);
    const others = creds.filter(function (c) { return !isTextKeyDerived(c); });

    if (derived.length > 1 || (derived.length >= 1 && others.length > 0) || (derived.length === 0 && others.length > 0)) {
      // More than one active credential of this issuer would make Resolver
      // auto-reuse ambiguous. Never create or widen anything in that state.
      return {
        ok: true,
        reused: false,
        action: 'none',
        reasonCode: 'auto_reuse_ambiguous',
        issuer: pre.issuer,
        llmCapabilityId: pre.llmCapabilityId,
        voiceCapabilities: pre.voiceCapabilities,
        blockedCapabilities: pre.blockedCapabilities,
        activeCredentialCount: creds.length
      };
    }

    if (derived.length === 1) {
      const cred = derived[0];
      const scope = isPlainObject(cred.scope) ? cred.scope : {};
      const existingRegion = String(scope.region || 'global');
      const existingAccountType = String(scope.accountType || 'unknown');
      // 授权边界（用户书面确认）：绝不改写既有凭据的 accountType / region，
      // 只补齐缺失的语音产品。既有作用域不满足语音能力要求时失败关闭并如实报告。
      const regionOk = Array.isArray(pre.regions) && pre.regions.indexOf(existingRegion) >= 0;
      const accountTypeOk = Array.isArray(pre.allowedAccountTypes) && pre.allowedAccountTypes.indexOf(existingAccountType) >= 0;
      if (!regionOk || !accountTypeOk) {
        return {
          ok: true,
          reused: false,
          action: 'none',
          reasonCode: 'existing_scope_incompatible',
          issuer: pre.issuer,
          credentialId: cred.credentialId,
          llmCapabilityId: pre.llmCapabilityId,
          voiceCapabilities: pre.voiceCapabilities || [],
          blockedCapabilities: pre.blockedCapabilities || [],
          existingScope: { region: existingRegion, accountType: existingAccountType },
          requiredRegions: pre.regions || [],
          allowedAccountTypes: pre.allowedAccountTypes || []
        };
      }
      const missing = (pre.products || []).filter(function (x) { return scopeProducts(scope).indexOf(String(x)) < 0; });
      if (!missing.length) {
        return {
          ok: true,
          reused: true,
          action: 'unchanged',
          issuer: pre.issuer,
          credentialId: cred.credentialId,
          llmCapabilityId: pre.llmCapabilityId,
          voiceCapabilities: pre.voiceCapabilities || [],
          voiceProviderIds: pre.voiceProviderIds || [],
          blockedCapabilities: pre.blockedCapabilities || [],
          region: existingRegion,
          accountType: existingAccountType,
          accountTypeSource: 'existing-credential'
        };
      }
      const merged = uniq(scopeProducts(scope).concat(pre.products || []));
      // 只提交产品字段：coordinator 以 Object.assign(cred.scope, inp.scope) 合并，
      // 因此既有 region / accountType 保持原值，不会被本模块改写。
      const upd = await updateScope({
        credentialId: cred.credentialId,
        scope: { apiProducts: merged, productScope: merged },
        productScopeConfirm: pre.products
      });
      if (!upd || upd.ok !== true) {
        return {
          ok: false,
          reused: false,
          action: 'scope-update-failed',
          reasonCode: (upd && (upd.reasonCode || upd.errorCode)) || 'scope_update_failed',
          issuer: pre.issuer,
          credentialId: cred.credentialId
        };
      }
      return {
        ok: true,
        reused: true,
        action: 'scope-updated',
        issuer: pre.issuer,
        credentialId: cred.credentialId,
        llmCapabilityId: pre.llmCapabilityId,
        voiceCapabilities: pre.voiceCapabilities || [],
        voiceProviderIds: pre.voiceProviderIds || [],
        blockedCapabilities: pre.blockedCapabilities || [],
        addedProducts: missing,
        region: existingRegion,
        accountType: existingAccountType,
        accountTypeSource: 'existing-credential'
      };
    }

    if (!pre.ok) {
      // 没有既有凭据可提供账户类型，且设置页也没有可信值：失败关闭，
      // 不创建凭据、不写入任何猜测的 accountType / region。
      return {
        ok: true,
        reused: false,
        action: 'none',
        reasonCode: pre.reasonCode,
        issuer: pre.issuer,
        llmCapabilityId: pre.llmCapabilityId,
        voiceCapabilities: pre.voiceCapabilities || [],
        blockedCapabilities: pre.blockedCapabilities || [],
        allowedAccountTypes: pre.allowedAccountTypes || []
      };
    }

    // No credential yet for this issuer: adopt the legacy text key once,
    // always targeting the LLM capability so repeated calls stay idempotent
    // and only one credential per issuer is ever created by this path.
    const res = await adoptLegacy({
      sourceKind: 'llm-api-key',
      targetCapabilityId: pre.llmCapabilityId,
      productScopeConfirm: pre.products,
      scope: { region: pre.region, accountType: pre.accountType },
      syncSecretIfChanged: true
    });
    if (!res || res.ok !== true) {
      return {
        ok: false,
        reused: false,
        action: 'adopt-failed',
        reasonCode: (res && (res.reasonCode || res.errorCode)) || 'adopt_failed',
        issuer: pre.issuer,
        llmCapabilityId: pre.llmCapabilityId
      };
    }
    return {
      ok: true,
      reused: true,
      action: 'adopted',
      issuer: pre.issuer,
      credentialId: res.credentialId || null,
      llmCapabilityId: pre.llmCapabilityId,
      voiceCapabilities: pre.voiceCapabilities,
      voiceProviderIds: pre.voiceProviderIds,
      blockedCapabilities: pre.blockedCapabilities,
      region: pre.region,
      accountType: pre.accountType,
      accountTypeSource: pre.accountTypeSource
    };
  }

  return { plan: plan, run: run };
}

module.exports = { createVoiceAutoReuse: createVoiceAutoReuse };
