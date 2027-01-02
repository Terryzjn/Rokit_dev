'use strict';

// Policy evaluation for AI capabilities (Phase 1).
// Hard rules from ARC-COLLAB-20261228-0005 §5.3 / 0006 §7-§8:
// - capability / credential / credentialRef issuers must agree;
// - credential status must be active;
// - apiProduct must be allowed by the credential scope;
// - region / workspace / endpoint host must match capability requirements
//   and the consumer's current context;
// - accountType=unknown is allowed unless the capability explicitly requires
//   a concrete account type, in which case the result is account_type_unconfirmed
//   (never permission_denied);
// - never reads a secret.

const { normalizeScope } = require('./registry');
const catalog = require('./capability-catalog');

const SUPPORTED_AUTH_SCHEMES = Object.freeze(['bearer', 'x-goog-api-key', 'x-api-key']);

function fail(reasonCode, dimensions, extra) {
  return Object.assign({
    ok: false,
    reasonCode: reasonCode,
    message: extra && extra.message ? extra.message : reasonCode,
    dimension: dimensions,
    scopeDetail: extra && extra.scopeDetail ? extra.scopeDetail : null
  }, extra || {});
}

function statusCredentialDimension(status) {
  switch (status) {
    case 'pending_migration': return 'pending_migration';
    case 'active': return 'active';
    case 'revoking': return 'revoking';
    case 'revoked': return 'revoked';
    case 'deleting': return 'deleting';
    case 'delete_pending': return 'delete_pending';
    case 'deleted': return 'deleted';
    default: return 'unknown';
  }
}

function evaluatePolicy(input) {
  const inp = input && typeof input === 'object' ? input : {};
  const capability = inp.capability || null;
  const credential = inp.credential || null;
  const credentialRef = inp.credentialRef || null;
  const context = inp.context && typeof inp.context === 'object' ? inp.context : {};

  if (!capability) {
    return fail('capability_not_found', { capability: 'unknown', credential: 'unknown', scope: 'unknown' }, {
      message: '能力目录中不存在该能力'
    });
  }

  const impl = capability.implementationStatus || 'not_implemented';
  const dims = {
    capability: impl,
    credential: credential ? statusCredentialDimension(credential.status) : 'not_configured',
    scope: 'unknown'
  };

  // A dimension first (hard capability block).
  if (impl !== 'implemented') {
    let reason = 'capability_' + impl;
    if (impl === 'not_implemented') reason = 'capability_not_implemented';
    else if (impl === 'deprecated') reason = 'capability_deprecated';
    else if (impl === 'temporarily_unavailable') reason = 'capability_temporarily_unavailable';
    return fail(reason, dims, { message: '能力不可用：' + impl });
  }

  // Pilot is an independent defense-in-depth gate. The authority is the
  // trusted built-in catalog, never a caller-supplied capability flag.
  const trustedCapability = capability.capabilityId ? catalog.getCapability(capability.capabilityId) : null;
  if (!trustedCapability) {
    dims.capability = 'not_found';
    return fail('capability_not_found', dims, { message: '能力目录中不存在该能力' });
  }
  if (!catalog.isResolverSupported(trustedCapability)) {
    dims.capability = 'not_pilot';
    return fail('capability_not_pilot', dims, { message: '能力未处于 Pilot 或 Resolver 支持范围' });
  }

  // B dimension: credential presence and state.
  if (!credential) {
    return fail('credential_not_found', dims, { message: '凭据不存在' });
  }
  if (credential.status !== 'active') {
    return fail('credential_' + credential.status, dims, {
      message: '凭据状态不允许解析：' + credential.status
    });
  }

  const requirements = capability.requirements || {};
  const scope = normalizeScope(credential.scope || {});
  const actorIssuer = String(capability.issuer || '');
  const credIssuer = String(credential.issuer || '');
  const refIssuer = credentialRef && typeof credentialRef === 'object' ? String(credentialRef.issuer || '') : '';

  // Issuer checks (three-way agreement + required/forbidden lists).
  const requiredIssuers = Array.isArray(requirements.requiredIssuers) && requirements.requiredIssuers.length
    ? requirements.requiredIssuers : [actorIssuer];
  const forbiddenIssuers = Array.isArray(requirements.forbiddenIssuers) ? requirements.forbiddenIssuers : [];

  function issuerFail(message, expected, actual) {
    dims.scope = 'mismatch';
    return fail('issuer_mismatch', dims, {
      message: message,
      scopeDetail: { field: 'issuer', expected: expected, actual: actual }
    });
  }

  if (credIssuer !== actorIssuer) {
    return issuerFail('凭据发行方与能力不匹配', actorIssuer, credIssuer);
  }
  if (refIssuer && refIssuer !== actorIssuer) {
    return issuerFail('credentialRef 发行方与能力不匹配', actorIssuer, refIssuer);
  }
  if (requiredIssuers.indexOf(credIssuer) < 0) {
    return issuerFail('凭据发行方不在能力允许列表', requiredIssuers, credIssuer);
  }
  if (forbiddenIssuers.indexOf(credIssuer) >= 0) {
    return issuerFail('凭据发行方被能力禁止共享', actorIssuer, credIssuer);
  }

  function scopeFail(field, message, expected, actual) {
    dims.scope = 'mismatch';
    return fail('scope_mismatch', dims, {
      message: message,
      scopeDetail: { field: field, expected: expected, actual: actual }
    });
  }

  // Product scope: capability.apiProduct must be explicitly allowed.
  const allowedProducts = scope.apiProducts.length ? scope.apiProducts : scope.productScope;
  if (!allowedProducts.length) {
    return scopeFail('api_product', '凭据未确认允许的产品范围', [capability.apiProduct], []);
  }
  if (allowedProducts.indexOf(capability.apiProduct) < 0) {
    return scopeFail('api_product', '凭据作用域不包含当前 API 产品', [capability.apiProduct], allowedProducts);
  }
  const requiredProducts = Array.isArray(requirements.requiredProducts) && requirements.requiredProducts.length
    ? requirements.requiredProducts : [capability.apiProduct];
  for (const p of requiredProducts) {
    if (allowedProducts.indexOf(p) < 0) {
      return scopeFail('required_product', '凭据作用域缺少能力所需产品', p, allowedProducts);
    }
  }

  // Reusable / cross-capability reuse. A credential bound to (or used by)
  // another capability may only be reused for this capability when BOTH
  // capabilities explicitly declare reusable=true and the credential scope
  // authorizes every involved apiProduct. This is never inferred from issuer
  // or provider name alone: callers must supply explicit bindings metadata.
  const otherBindings = Array.isArray(inp.otherBindings) ? inp.otherBindings : [];
  // Controlled automatic reuse (same issuer/scope/auth only): the target
  // capability must still declare reusable=true, but the source binding's own
  // reusable flag is not required because no explicit cross-capability binding
  // is created. Product coverage and issuer checks below still apply.
  const autoReuse = inp.autoReuse === true;
  if (otherBindings.length) {
    if (capability.reusable !== true) {
      return scopeFail('reusable', '能力不允许跨能力复用凭据', true, capability.reusable === undefined ? null : capability.reusable);
    }
    for (const ob of otherBindings) {
      if (!ob || typeof ob !== 'object') continue;
      const otherCapabilityId = ob.capabilityId ? String(ob.capabilityId) : '';
      if (!otherCapabilityId || otherCapabilityId === capability.capabilityId) continue;
      if (ob.issuer && String(ob.issuer) !== actorIssuer) {
        return issuerFail('跨能力绑定的发行方不一致', actorIssuer, ob.issuer);
      }
      if (autoReuse !== true && ob.reusable !== true) {
        return scopeFail('reusable', '其他已绑定能力不允许复用凭据', true, ob.reusable === undefined ? null : ob.reusable);
      }
      if (ob.apiProduct && allowedProducts.indexOf(ob.apiProduct) < 0) {
        return scopeFail('api_product', '凭据作用域未覆盖其他已绑定能力的产品', [ob.apiProduct], allowedProducts);
      }
    }
  }

  // Region.
  const requiredRegions = Array.isArray(requirements.regions) && requirements.regions.length
    ? requirements.regions : ['global'];
  const credRegion = scope.region || 'global';
  if (requiredRegions.indexOf(credRegion) < 0) {
    return scopeFail('region', '凭据区域不在能力允许范围', requiredRegions, credRegion);
  }
  if (context.region !== undefined && context.region !== null && context.region !== '') {
    const ctxRegion = String(context.region);
    if (requiredRegions.indexOf(ctxRegion) < 0) {
      return scopeFail('region', '当前配置区域不在能力允许范围', requiredRegions, ctxRegion);
    }
    if (ctxRegion !== credRegion) {
      return scopeFail('region', '区域不一致', credRegion, ctxRegion);
    }
  }

  // Workspace.
  const workspaceRequired = requirements.workspaceRequired === true;
  const declaredMustMatch = requirements.workspaceDeclaredMustMatch === true;
  const groupIdAppliesTo = Array.isArray(requirements.groupIdAppliesTo) ? requirements.groupIdAppliesTo : null;
  const credWorkspace = scope.workspaceId === undefined ? null : scope.workspaceId;
  const ctxWorkspace = context.workspaceId === undefined || context.workspaceId === null || context.workspaceId === ''
    ? null : String(context.workspaceId);
  // Capabilities that explicitly limit GroupId/workspace to certain transports
  // (MiniMax T2A: HTTP optional legacy GroupId only, WebSocket never) reject any
  // declared workspace that is not applicable to this interface.
  if (groupIdAppliesTo !== null && !groupIdAppliesTo.length && (credWorkspace !== null || ctxWorkspace !== null)) {
    return scopeFail('workspace', 'GroupId/Workspace 不适用于当前接口', null, credWorkspace !== null ? credWorkspace : ctxWorkspace);
  }
  if (workspaceRequired) {
    if (!credWorkspace || !ctxWorkspace || credWorkspace !== ctxWorkspace) {
      return scopeFail('workspace', 'Workspace 不匹配或未配置', credWorkspace, ctxWorkspace);
    }
  } else if (declaredMustMatch) {
    if (credWorkspace !== ctxWorkspace) {
      return scopeFail('workspace', '声明的 GroupId/Workspace 不一致', credWorkspace, ctxWorkspace);
    }
  } else if (credWorkspace !== null && credWorkspace !== ctxWorkspace) {
    return scopeFail('workspace', 'Workspace 不匹配', credWorkspace, ctxWorkspace);
  }

  // Resource ID (service/model-version resource selector, never a second secret).
  // Capabilities that require X-Api-Resource-Id must match the credential scope
  // and any consumer context; capabilities that do not use it fail closed when
  // a resourceId is declared instead of silently ignoring the field.
  const resourceIds = Array.isArray(requirements.resourceIds)
    ? requirements.resourceIds.map(function (r) { return String(r); })
    : [];
  const resourceIdRequired = requirements.resourceIdRequired === true || resourceIds.length > 0;
  const credResourceId = scope.resourceId === undefined ? null : scope.resourceId;
  const ctxResourceId = context.resourceId === undefined || context.resourceId === null || context.resourceId === ''
    ? null : String(context.resourceId);
  if (resourceIdRequired) {
    if (!credResourceId) {
      return scopeFail('resource_id', '凭据未声明当前接口所需的 Resource ID', resourceIds.length ? resourceIds : 'required', null);
    }
    if (resourceIds.length && resourceIds.indexOf(credResourceId) < 0) {
      return scopeFail('resource_id', '凭据 Resource ID 不在当前接口允许范围内', resourceIds, credResourceId);
    }
    if (ctxResourceId !== null) {
      if (ctxResourceId !== credResourceId) {
        return scopeFail('resource_id', 'Resource ID 不一致', credResourceId, ctxResourceId);
      }
      if (resourceIds.length && resourceIds.indexOf(ctxResourceId) < 0) {
        return scopeFail('resource_id', '当前 Resource ID 不在允许范围内', resourceIds, ctxResourceId);
      }
    }
  } else if (credResourceId !== null || ctxResourceId !== null) {
    return scopeFail('resource_id', 'Resource ID 不适用于当前接口', null, credResourceId !== null ? credResourceId : ctxResourceId);
  }

  // Endpoint host (checked when consumer context declares one).
  const endpointHosts = Array.isArray(requirements.endpointHosts) ? requirements.endpointHosts.map(function (h) { return String(h).toLowerCase(); }) : [];
  if (endpointHosts.length && typeof context.endpointHost === 'string' && context.endpointHost.trim()) {
    const host = context.endpointHost.trim().toLowerCase();
    if (endpointHosts.indexOf(host) < 0) {
      return scopeFail('endpoint_host', '端点主机不在能力允许范围', endpointHosts, host);
    }
  }

  // Endpoint profile (checked when capability declares a confirmed profile and
  // consumer context declares profile id / endpoint host). For Aliyun Bailian
  // the host is derived from the credential's Region and Workspace, so a host
  // from another workspace/region fails closed.
  const endpointProfile = capability.endpointProfile || null;
  if (endpointProfile && endpointProfile.confirmed === true) {
    if (context.endpointProfileId !== undefined && context.endpointProfileId !== null && context.endpointProfileId !== '') {
      if (String(context.endpointProfileId) !== String(endpointProfile.profileId || '')) {
        return scopeFail('endpoint_profile', '端点配置档案不一致', endpointProfile.profileId || null, String(context.endpointProfileId));
      }
    }
    if (typeof endpointProfile.hostTemplate === 'string' && endpointProfile.hostTemplate &&
        typeof context.endpointHost === 'string' && context.endpointHost.trim()) {
      const expectedHost = endpointProfile.hostTemplate
        .replace('{workspaceId}', credWorkspace || '')
        .replace('{region}', credRegion)
        .toLowerCase();
      const actualHost = context.endpointHost.trim().toLowerCase();
      if (actualHost !== expectedHost) {
        return scopeFail('endpoint_host', '端点主机与凭据区域/Workspace 不一致', expectedHost, actualHost);
      }
    }
    // Region-mapped hosts: the expected host is derived strictly from the
    // credential's region so Global/China or primary/alternate hosts can never
    // be mixed.
    if (endpointProfile.hostByRegion && typeof endpointProfile.hostByRegion === 'object' &&
        typeof context.endpointHost === 'string' && context.endpointHost.trim()) {
      const mapped = endpointProfile.hostByRegion[credRegion];
      const expectedHost = typeof mapped === 'string' && mapped ? mapped.toLowerCase() : null;
      const actualHost = context.endpointHost.trim().toLowerCase();
      if (!expectedHost || actualHost !== expectedHost) {
        return scopeFail('endpoint_host', '端点主机与凭据区域不一致', expectedHost, actualHost);
      }
    }
  }

  // Account type: unknown is allowed unless explicitly excluded.
  const allowedAccountTypes = Array.isArray(requirements.allowedAccountTypes) ? requirements.allowedAccountTypes : [];
  const accountType = scope.accountType || 'unknown';
  if (allowedAccountTypes.length) {
    if (accountType === 'unknown') {
      if (allowedAccountTypes.indexOf('unknown') < 0) {
        dims.scope = 'account_type_unconfirmed';
        return fail('account_type_unconfirmed', dims, {
          message: '账户类型未确认：该能力要求明确的账户类型',
          scopeDetail: { field: 'account_type', expected: allowedAccountTypes.slice(), actual: 'unknown' }
        });
      }
    } else if (allowedAccountTypes.indexOf(accountType) < 0) {
      return scopeFail('account_type', '账户类型不在能力允许范围', allowedAccountTypes, accountType);
    }
  }

  // AuthScheme consistency (four-way): credential.authScheme,
  // capability.authScheme, capability.authAdapter and the provider's final
  // wire auth method must all agree on a supported single-secret scheme.
  // Missing, unsupported (e.g. HMAC256 / multi-secret) or mismatched values
  // fail closed. This check intentionally runs after issuer/scope/region/
  // workspace/resource/endpoint/account checks so those retain precedence.
  const credSchemeRaw = credential.authScheme;
  if (credSchemeRaw === undefined || credSchemeRaw === null || (typeof credSchemeRaw === 'string' && !credSchemeRaw.trim())) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_missing', dims, {
      message: '凭据未声明认证方案',
      scopeDetail: { field: 'auth_scheme', expected: capability.authScheme || null, actual: null }
    });
  }
  if (typeof credSchemeRaw !== 'string') {
    dims.scope = 'mismatch';
    return fail('auth_scheme_unsupported', dims, {
      message: '凭据认证方案类型无效',
      scopeDetail: { field: 'auth_scheme', expected: SUPPORTED_AUTH_SCHEMES.slice(), actual: typeof credSchemeRaw }
    });
  }
  const credScheme = credSchemeRaw.trim();
  if (SUPPORTED_AUTH_SCHEMES.indexOf(credScheme) < 0) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_unsupported', dims, {
      message: '凭据认证方案不受支持',
      scopeDetail: { field: 'auth_scheme', expected: SUPPORTED_AUTH_SCHEMES.slice(), actual: credScheme }
    });
  }

  const capSchemeRaw = capability.authScheme;
  if (capSchemeRaw === undefined || capSchemeRaw === null || (typeof capSchemeRaw === 'string' && !capSchemeRaw.trim())) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_missing', dims, {
      message: '能力未声明认证方案',
      scopeDetail: { field: 'capability_auth_scheme', expected: SUPPORTED_AUTH_SCHEMES.slice(), actual: null }
    });
  }
  if (typeof capSchemeRaw !== 'string' || SUPPORTED_AUTH_SCHEMES.indexOf(capSchemeRaw.trim()) < 0) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_unsupported', dims, {
      message: '能力认证方案不受支持',
      scopeDetail: { field: 'capability_auth_scheme', expected: SUPPORTED_AUTH_SCHEMES.slice(), actual: typeof capSchemeRaw === 'string' ? capSchemeRaw.trim() : typeof capSchemeRaw }
    });
  }
  const capScheme = capSchemeRaw.trim();
  if (credScheme !== capScheme) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_mismatch', dims, {
      message: '凭据认证方案与能力声明不一致',
      scopeDetail: { field: 'credential_auth_scheme', expected: capScheme, actual: credScheme }
    });
  }

  const capAdapterRaw = capability.authAdapter;
  if (capAdapterRaw === undefined || capAdapterRaw === null || (typeof capAdapterRaw === 'string' && !capAdapterRaw.trim())) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_missing', dims, {
      message: '能力未声明认证适配器',
      scopeDetail: { field: 'capability_auth_adapter', expected: capScheme, actual: null }
    });
  }
  if (typeof capAdapterRaw !== 'string' || SUPPORTED_AUTH_SCHEMES.indexOf(capAdapterRaw.trim()) < 0) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_unsupported', dims, {
      message: '能力认证适配器不受支持',
      scopeDetail: { field: 'capability_auth_adapter', expected: SUPPORTED_AUTH_SCHEMES.slice(), actual: typeof capAdapterRaw === 'string' ? capAdapterRaw.trim() : typeof capAdapterRaw }
    });
  }
  const capAdapter = capAdapterRaw.trim();
  if (capAdapter !== capScheme) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_mismatch', dims, {
      message: '能力认证适配器与认证方案不一致',
      scopeDetail: { field: 'capability_auth_adapter', expected: capScheme, actual: capAdapter }
    });
  }

  function firstProviderScheme() {
    const candidates = [
      inp.providerAuthScheme,
      context.providerAuthScheme,
      capability.providerAuthScheme,
      capability.authScheme
    ];
    for (const c of candidates) {
      if (c === undefined || c === null) continue;
      if (typeof c === 'string' && !c.trim()) continue;
      return c;
    }
    return undefined;
  }
  const providerSchemeRaw = firstProviderScheme();
  if (providerSchemeRaw === undefined) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_missing', dims, {
      message: 'Provider 未声明最终认证方式',
      scopeDetail: { field: 'provider_auth_scheme', expected: capScheme, actual: null }
    });
  }
  if (typeof providerSchemeRaw !== 'string' || SUPPORTED_AUTH_SCHEMES.indexOf(providerSchemeRaw.trim()) < 0) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_unsupported', dims, {
      message: 'Provider 最终认证方式不受支持',
      scopeDetail: { field: 'provider_auth_scheme', expected: SUPPORTED_AUTH_SCHEMES.slice(), actual: typeof providerSchemeRaw === 'string' ? providerSchemeRaw.trim() : typeof providerSchemeRaw }
    });
  }
  const providerScheme = providerSchemeRaw.trim();
  if (providerScheme !== capScheme) {
    dims.scope = 'mismatch';
    return fail('auth_scheme_mismatch', dims, {
      message: 'Provider 最终认证方式与能力声明不一致',
      scopeDetail: { field: 'provider_auth_scheme', expected: capScheme, actual: providerScheme }
    });
  }

  dims.scope = 'matched';
  return {
    ok: true,
    reasonCode: 'ok',
    message: 'ok',
    dimension: dims,
    scopeDetail: null
  };
}

module.exports = {
  evaluatePolicy: evaluatePolicy,
  statusCredentialDimension: statusCredentialDimension,
  SUPPORTED_AUTH_SCHEMES: SUPPORTED_AUTH_SCHEMES
};
