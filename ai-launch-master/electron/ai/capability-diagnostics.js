'use strict';

// Read-only consistency diagnostics: capability catalog vs runtime provider
// registries (online voice manifest/service and LLM resolver mappings).
// Never reads a secret, never acquires a lease, never calls an external API.

const defaultCatalog = require('./capability-catalog');
const defaultResolver = require('./resolver');

function uniqSorted(values) {
  const out = [];
  for (const v of values || []) {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s && out.indexOf(s) < 0) out.push(s);
  }
  return out.sort();
}

function classifyCapability(cap, resolverModule) {
  const implemented = cap.implementationStatus === 'implemented';
  const pilot = cap.pilot === true;
  const resolverSupported = cap.resolverSupported === true;
  const resolverSupportedEffective = pilot || resolverSupported;
  const legacyCompatible = cap.legacyCompatible === true ||
    !!(resolverModule && typeof resolverModule.isLegacyCompatCapability === 'function' &&
      resolverModule.isLegacyCompatCapability(cap.capabilityId));
  let classification;
  if (!implemented) classification = 'not-implemented';
  else if (pilot) classification = 'pilot';
  else if (resolverSupported) classification = 'resolver-supported';
  else if (legacyCompatible) classification = 'legacy-compatible';
  else if (cap.surface === 'llm') classification = 'implemented-legacy-only';
  else classification = 'implemented-unavailable';

  const availableVia = [];
  if (implemented) {
    if (resolverSupportedEffective) availableVia.push('resolver+lease');
    if (pilot) availableVia.push('pilot-legacy-fallback');
    if (legacyCompatible) availableVia.push('legacy-compat');
    if (classification === 'implemented-legacy-only') availableVia.push('legacy-config');
  }

  let unavailableReason = null;
  if (!implemented) unavailableReason = 'capability_' + cap.implementationStatus;
  else if (classification === 'implemented-unavailable') unavailableReason = 'capability_not_pilot';
  else if (classification === 'implemented-legacy-only') unavailableReason = 'capability_not_pilot_legacy_only';
  const resolutionNote = classification === 'legacy-compatible' ? 'managed_resolution_not_enabled_legacy_only' : null;

  return {
    capabilityId: cap.capabilityId,
    issuer: cap.issuer,
    surface: cap.surface,
    consumerId: cap.consumerId,
    providerId: cap.providerId,
    apiProduct: cap.apiProduct,
    authAdapter: cap.authAdapter,
    authScheme: cap.authScheme || cap.authAdapter || null,
    implementationStatus: cap.implementationStatus,
    implementationNotes: cap.implementationNotes || '',
    pilot: pilot,
    resolverSupported: resolverSupported,
    resolverSupportedEffective: resolverSupportedEffective,
    legacyCompatible: legacyCompatible,
    classification: classification,
    availableVia: availableVia,
    unavailableReason: unavailableReason,
    resolutionNote: resolutionNote
  };
}

function buildCapabilityDiagnostics(input) {
  const inp = input && typeof input === 'object' ? input : {};
  const catalogModule = inp.catalog && typeof inp.catalog.listCapabilities === 'function' ? inp.catalog : defaultCatalog;
  const resolverModule = inp.resolver && typeof inp.resolver.isLegacyCompatCapability === 'function' ? inp.resolver : defaultResolver;
  const capabilities = catalogModule.listCapabilities().map(function (c) { return classifyCapability(c, resolverModule); });

  const byClass = {
    pilot: [],
    'resolver-supported': [],
    'legacy-compatible': [],
    'implemented-legacy-only': [],
    'implemented-unavailable': [],
    'not-implemented': []
  };
  const implementedUnavailable = [];
  for (const c of capabilities) {
    if (Object.prototype.hasOwnProperty.call(byClass, c.classification)) byClass[c.classification].push(c.capabilityId);
    if (c.classification === 'implemented-unavailable' || c.classification === 'implemented-legacy-only') {
      implementedUnavailable.push({
        capabilityId: c.capabilityId,
        providerId: c.providerId,
        surface: c.surface,
        classification: c.classification,
        reasonCode: c.unavailableReason,
        implementationNotes: c.implementationNotes
      });
    }
  }

  const issues = [];

  // ---- LLM resolver mapping + issuer mapping consistency ----
  let llmModule = inp.llmModule || null;
  if (!llmModule) {
    try { llmModule = require('../llm'); } catch (_e) { llmModule = null; }
  }
  let coordinatorModule = inp.coordinatorModule || null;
  if (!coordinatorModule) {
    try { coordinatorModule = require('./coordinator'); } catch (_e) { coordinatorModule = null; }
  }
  const llmMapping = (inp.llmMapping && typeof inp.llmMapping === 'object' && !Array.isArray(inp.llmMapping))
    ? inp.llmMapping
    : (llmModule && (llmModule.LLM_RESOLVER_CAPABILITY_BY_PROVIDER || llmModule.LLM_PILOT_CAPABILITY_BY_PROVIDER)) || {};
  const issuerMap = (inp.issuerMap && typeof inp.issuerMap === 'object' && !Array.isArray(inp.issuerMap))
    ? inp.issuerMap
    : (coordinatorModule && coordinatorModule.LLM_PROVIDER_TO_ISSUER) || {};

  const mappedProviderIds = uniqSorted(Object.keys(llmMapping));
  const mappedCapabilityIds = uniqSorted(Object.values(llmMapping));
  const unknownMappingTargets = [];
  const unsupportedMappingTargets = [];
  for (const pid of mappedProviderIds) {
    const capId = llmMapping[pid];
    const cap = catalogModule.getCapability(capId);
    if (!cap) {
      unknownMappingTargets.push({ providerId: pid, capabilityId: capId });
      continue;
    }
    if (cap.surface !== 'llm') {
      issues.push({ code: 'llm_mapping_surface_mismatch', capabilityId: capId, providerId: pid });
    }
    if (cap.implementationStatus !== 'implemented' || !catalogModule.isResolverSupported(cap)) {
      unsupportedMappingTargets.push({ providerId: pid, capabilityId: capId, implementationStatus: cap.implementationStatus });
    }
  }
  for (const u of unknownMappingTargets) {
    issues.push({ code: 'llm_mapping_unknown_capability', providerId: u.providerId, capabilityId: u.capabilityId });
  }
  for (const u of unsupportedMappingTargets) {
    issues.push({ code: 'llm_mapping_unsupported_capability', providerId: u.providerId, capabilityId: u.capabilityId });
  }

  const unmappedImplementedLlm = [];
  for (const c of capabilities) {
    if (c.surface !== 'llm' || c.implementationStatus !== 'implemented') continue;
    if (mappedCapabilityIds.indexOf(c.capabilityId) >= 0) continue;
    const entry = {
      capabilityId: c.capabilityId,
      providerId: c.providerId,
      reason: c.providerId === 'custom' ? 'custom_provider_no_managed_mapping' : 'resolver_mapping_missing'
    };
    unmappedImplementedLlm.push(entry);
    if (entry.reason !== 'custom_provider_no_managed_mapping') {
      issues.push({ code: 'llm_implemented_not_mapped', capabilityId: c.capabilityId, providerId: c.providerId });
    }
  }

  const issuerMismatches = [];
  const missingIssuerMappings = [];
  for (const pid of mappedProviderIds) {
    const capId = llmMapping[pid];
    const cap = catalogModule.getCapability(capId);
    if (!cap) continue;
    const mappedIssuer = issuerMap[pid];
    if (!mappedIssuer) {
      missingIssuerMappings.push({ providerId: pid, capabilityId: capId, expectedIssuer: cap.issuer });
      issues.push({ code: 'llm_issuer_mapping_missing', providerId: pid, capabilityId: capId, expectedIssuer: cap.issuer });
    } else if (mappedIssuer !== cap.issuer) {
      issuerMismatches.push({ providerId: pid, capabilityId: capId, mappingIssuer: mappedIssuer, catalogIssuer: cap.issuer });
      issues.push({ code: 'llm_issuer_mapping_mismatch', providerId: pid, mappingIssuer: mappedIssuer, catalogIssuer: cap.issuer });
    }
  }
  const issuerMappingTargetsNotImplemented = [];
  for (const pid of Object.keys(issuerMap).sort()) {
    const capId = llmMapping[pid];
    if (!capId) {
      const capByProvider = capabilities.find(function (c) { return c.surface === 'llm' && c.providerId === pid; });
      if (capByProvider && capByProvider.implementationStatus !== 'implemented') {
        issuerMappingTargetsNotImplemented.push({ providerId: pid, capabilityId: capByProvider.capabilityId, issuer: issuerMap[pid] });
      }
      continue;
    }
  }

  // ---- Online voice runtime / manifest / catalog consistency ----
  let manifestIds = null;
  if (Array.isArray(inp.providerManifestIds)) {
    manifestIds = uniqSorted(inp.providerManifestIds);
  } else {
    let providersIndex = inp.providersIndex || null;
    if (!providersIndex) {
      try { providersIndex = require('../voice/providers/index'); } catch (_e) { providersIndex = null; }
    }
    if (providersIndex && typeof providersIndex.createOnlineVoiceRegistry === 'function') {
      try {
        manifestIds = uniqSorted(providersIndex.createOnlineVoiceRegistry().listDescriptors().map(function (d) { return d.id; }));
      } catch (_e) { manifestIds = null; }
    }
  }

  let runtimeIds = null;
  let engines = null;
  if (Array.isArray(inp.onlineEngines)) {
    engines = inp.onlineEngines;
    runtimeIds = uniqSorted(engines.map(function (e) { return e && (e.providerId || e.id); }));
  } else if (Array.isArray(inp.runtimeProviderIds)) {
    runtimeIds = uniqSorted(inp.runtimeProviderIds);
  }

  const catalogVoiceProviderIds = uniqSorted(capabilities
    .filter(function (c) { return c.surface === 'voice-online' && c.implementationStatus === 'implemented'; })
    .map(function (c) { return c.providerId; }));

  let missingInRuntime = [];
  let missingInCatalog = [];
  let missingInManifest = [];
  let runtimeNotInManifest = [];
  if (runtimeIds) {
    missingInRuntime = catalogVoiceProviderIds.filter(function (id) { return runtimeIds.indexOf(id) < 0; });
    missingInCatalog = runtimeIds.filter(function (id) { return catalogVoiceProviderIds.indexOf(id) < 0; });
    if (missingInRuntime.length) issues.push({ code: 'voice_provider_missing_in_runtime', providerIds: missingInRuntime });
    if (missingInCatalog.length) issues.push({ code: 'voice_runtime_provider_missing_in_catalog', providerIds: missingInCatalog });
  }
  if (manifestIds && runtimeIds) {
    missingInManifest = runtimeIds.filter(function (id) { return manifestIds.indexOf(id) < 0; });
    runtimeNotInManifest = manifestIds.filter(function (id) { return runtimeIds.indexOf(id) < 0; });
    if (missingInManifest.length) issues.push({ code: 'voice_runtime_provider_missing_in_manifest', providerIds: missingInManifest });
    if (runtimeNotInManifest.length) issues.push({ code: 'voice_manifest_provider_missing_in_runtime', providerIds: runtimeNotInManifest });
  }

  const engineMismatches = [];
  if (engines) {
    for (const e of engines) {
      if (!e) continue;
      const pid = e.providerId || e.id;
      if (!e.pilotCapabilityId) continue;
      const cap = catalogModule.getCapability(e.pilotCapabilityId);
      if (!cap || cap.providerId !== pid || cap.pilot !== true || cap.implementationStatus !== 'implemented') {
        engineMismatches.push({ providerId: pid, capabilityId: e.pilotCapabilityId, field: 'pilotCapabilityId' });
        issues.push({ code: 'voice_engine_pilot_capability_mismatch', providerId: pid, capabilityId: e.pilotCapabilityId });
        continue;
      }
      if ((e.issuer && e.issuer !== cap.issuer) || (e.apiProduct && e.apiProduct !== cap.apiProduct)) {
        engineMismatches.push({
          providerId: pid, capabilityId: cap.capabilityId, field: 'metadata',
          engineIssuer: e.issuer || null, catalogIssuer: cap.issuer,
          engineApiProduct: e.apiProduct || null, catalogApiProduct: cap.apiProduct
        });
        issues.push({ code: 'voice_engine_metadata_mismatch', providerId: pid, capabilityId: cap.capabilityId });
      }
    }
  }

  const voiceProviders = [];
  const allVoiceIds = uniqSorted((runtimeIds || []).concat(manifestIds || []).concat(catalogVoiceProviderIds));
  for (const pid of allVoiceIds) {
    const caps = capabilities.filter(function (c) { return c.surface === 'voice-online' && c.providerId === pid; });
    const primary = caps.find(function (c) { return c.classification === 'pilot'; }) ||
      caps.find(function (c) { return c.classification === 'legacy-compatible'; }) ||
      caps.find(function (c) { return c.implementationStatus === 'implemented'; }) || caps[0] || null;
    voiceProviders.push({
      providerId: pid,
      inRuntime: runtimeIds ? runtimeIds.indexOf(pid) >= 0 : null,
      inManifest: manifestIds ? manifestIds.indexOf(pid) >= 0 : null,
      inCatalogImplemented: catalogVoiceProviderIds.indexOf(pid) >= 0,
      capabilityId: primary ? primary.capabilityId : null,
      classification: primary ? primary.classification : null,
      capabilityIds: caps.map(function (c) { return c.capabilityId; }).sort()
    });
  }

  return {
    ok: issues.length === 0,
    catalogVersion: catalogModule.CATALOG_VERSION || null,
    counts: {
      total: capabilities.length,
      implemented: capabilities.filter(function (c) { return c.implementationStatus === 'implemented'; }).length,
      notImplemented: capabilities.filter(function (c) { return c.implementationStatus !== 'implemented'; }).length,
      pilot: byClass.pilot.length,
      resolverSupported: byClass['resolver-supported'].length,
      resolverSupportedEffective: capabilities.filter(function (c) { return c.resolverSupportedEffective; }).length,
      legacyCompatible: byClass['legacy-compatible'].length,
      implementedUnavailable: byClass['implemented-unavailable'].length + byClass['implemented-legacy-only'].length
    },
    classifications: {
      pilot: byClass.pilot.slice().sort(),
      'resolver-supported': byClass['resolver-supported'].slice().sort(),
      'legacy-compatible': byClass['legacy-compatible'].slice().sort(),
      'implemented-legacy-only': byClass['implemented-legacy-only'].slice().sort(),
      'implemented-unavailable': byClass['implemented-unavailable'].slice().sort(),
      'not-implemented': byClass['not-implemented'].slice().sort()
    },
    implementedUnavailable: implementedUnavailable,
    capabilities: capabilities,
    llm: {
      resolverMapping: {
        providerCount: mappedProviderIds.length,
        capabilityCount: mappedCapabilityIds.length,
        providerIds: mappedProviderIds,
        capabilityIds: mappedCapabilityIds
      },
      unknownMappingTargets: unknownMappingTargets,
      unsupportedMappingTargets: unsupportedMappingTargets,
      unmappedImplementedLlm: unmappedImplementedLlm,
      issuerMapping: {
        providerCount: Object.keys(issuerMap).length,
        missingIssuerMappings: missingIssuerMappings,
        issuerMismatches: issuerMismatches,
        notImplementedTargets: issuerMappingTargetsNotImplemented
      }
    },
    voice: {
      manifestProviderIds: manifestIds,
      runtimeProviderIds: runtimeIds,
      catalogProviderIds: catalogVoiceProviderIds,
      missingInRuntime: missingInRuntime,
      missingInCatalog: missingInCatalog,
      missingInManifest: missingInManifest,
      runtimeNotInManifest: runtimeNotInManifest,
      engineMismatches: engineMismatches,
      providers: voiceProviders
    },
    issues: issues
  };
}

module.exports = {
  buildCapabilityDiagnostics: buildCapabilityDiagnostics,
  classifyCapability: classifyCapability
};
