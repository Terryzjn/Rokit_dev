'use strict';

// Rokit unified voice — Phase 1 minimal provider registry (extended in P1).
// Registers LocalXttsProvider as a LOCAL_MODEL provider and exposes lookup +
// adapter creation. Online Providers are registered explicitly through
// providers/index.js; getDefaultRegistry() remains local-only.

const contracts = require('./contracts');
const capabilityCatalog = require('../ai/capability-catalog');
const { VOICE_ERROR_CODES, createVoiceError } = require('./errors');
const {
  PROVIDER_ID,
  MODEL_ID,
  KIND_LOCAL,
  createLocalXttsProvider
} = require('./providers/local-xtts');

const ONLINE_KIND = 'ONLINE_SERVICE';

function _codedError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function _validateHooks(hooks) {
  if (hooks === undefined || hooks === null) return;
  if (typeof hooks !== 'object' || Array.isArray(hooks)) {
    throw _codedError('Provider descriptor hooks must be an object', 'invalid_provider_hooks');
  }
  const functionKeys = ['factory', 'voiceHook'];
  for (const key of functionKeys) {
    if (hooks[key] !== undefined && typeof hooks[key] !== 'function') {
      throw _codedError('Provider descriptor hook ' + key + ' must be a function', 'invalid_provider_hooks');
    }
  }
  if (hooks.service !== undefined && (typeof hooks.service !== 'object' || hooks.service === null || Array.isArray(hooks.service))) {
    throw _codedError('Provider descriptor hook service must be an object', 'invalid_provider_hooks');
  }
}

function createVoiceProviderRegistry() {
  const providers = new Map();
  const descriptors = new Map();
  const hooksById = new Map();
  const capabilityIndex = new Map();

  function registerDescriptor(descriptor, hooks) {
    contracts.assertValidProviderDescriptor(descriptor, { catalog: capabilityCatalog });
    if (descriptors.has(descriptor.id)) {
      throw _codedError('Voice provider descriptor already registered: ' + descriptor.id, 'descriptor_already_registered');
    }
    _validateHooks(hooks);
    const bindings = contracts.normalizeDescriptorCapabilityBindings(descriptor);
    const pendingIndexUpdates = [];
    for (const binding of bindings) {
      const current = capabilityIndex.get(binding.id) || [];
      if (current.indexOf(descriptor.id) < 0) {
        pendingIndexUpdates.push([binding.id, current.concat([descriptor.id])]);
      }
    }
    // Commit only after every check succeeded (fail closed, no partial state).
    descriptors.set(descriptor.id, descriptor);
    if (hooks && Object.keys(hooks).length > 0) hooksById.set(descriptor.id, hooks);
    for (const update of pendingIndexUpdates) capabilityIndex.set(update[0], update[1]);
    return descriptor;
  }

  function registerDescriptorHooks(id, hooks) {
    if (!descriptors.has(id)) {
      throw _codedError('Voice provider descriptor is not registered: ' + id, 'descriptor_not_registered');
    }
    _validateHooks(hooks);
    hooksById.set(id, hooks || {});
    return hooksById.get(id);
  }

  function getDescriptorHooks(id) {
    return hooksById.get(id) || null;
  }

  function getDescriptor(id) {
    return descriptors.get(id) || null;
  }

  function hasDescriptor(id) {
    return descriptors.has(id);
  }

  function listDescriptors() {
    return Array.from(descriptors.values());
  }

  function getDescriptorsByCapability(capabilityId) {
    const ids = capabilityIndex.get(capabilityId) || [];
    const out = [];
    for (const id of ids) {
      const d = descriptors.get(id);
      if (d) out.push(d);
    }
    return out;
  }

  function getUniqueDescriptorByCapability(capabilityId) {
    const matches = getDescriptorsByCapability(capabilityId);
    if (matches.length === 0) return null;
    if (matches.length > 1) {
      const err = _codedError('Multiple descriptors implement capability: ' + capabilityId, 'capability_ambiguous');
      err.matches = matches.slice();
      throw err;
    }
    return matches[0];
  }

  function getProvidersByCapability(capabilityId) {
    const ids = capabilityIndex.get(capabilityId) || [];
    const out = [];
    for (const id of ids) {
      const p = providers.get(id);
      if (p) out.push(p);
    }
    return out;
  }

  function register(provider) {
    contracts.assertValidProvider(provider);
    if (providers.has(provider.id)) {
      throw new Error('Voice provider already registered: ' + provider.id);
    }
    if (provider.id === PROVIDER_ID) {
      const markedOnline = provider.kind === ONLINE_KIND || provider.providerKind === ONLINE_KIND;
      const markedLocal = provider.kind === KIND_LOCAL && provider.providerKind === KIND_LOCAL && provider.isLocal === true;
      if (markedOnline || !markedLocal) {
        throw new Error('Local XTTS provider must be registered as LOCAL_MODEL, never ONLINE_SERVICE');
      }
    }
    const descriptor = descriptors.get(provider.id);
    const markedOnline = provider.kind === ONLINE_KIND || provider.providerKind === ONLINE_KIND;
    if (markedOnline) {
      if (!descriptor) {
        throw _codedError('Online provider requires a registered descriptor: ' + provider.id, 'provider_descriptor_missing');
      }
      contracts.assertProviderAgainstDescriptor(provider, descriptor, { catalog: capabilityCatalog });
    } else if (descriptor) {
      throw _codedError('Local provider cannot match an online descriptor: ' + provider.id, 'provider_descriptor_mismatch');
    }
    providers.set(provider.id, provider);
    return provider;
  }

  function createProviderInstance(id, options) {
    if (!descriptors.has(id)) {
      throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
        message: 'Voice provider descriptor is not registered: ' + id,
        stage: 'validate',
        providerId: id || null
      });
    }
    if (providers.has(id)) {
      throw _codedError('Voice provider already registered: ' + id, 'provider_already_registered');
    }
    const hooks = hooksById.get(id);
    if (!hooks || typeof hooks.factory !== 'function') {
      throw _codedError('No factory hook registered for voice provider: ' + id, 'provider_factory_missing');
    }
    // Factory failures propagate without touching registry state.
    const provider = hooks.factory(options || {});
    if (!provider || provider.id !== id) {
      throw _codedError('Provider factory returned mismatched id for ' + id, 'provider_factory_mismatch');
    }
    contracts.assertProviderAgainstDescriptor(provider, descriptors.get(id), { catalog: capabilityCatalog });
    return register(provider);
  }

  function getProvider(id) {
    return providers.get(id) || null;
  }

  function hasProvider(id) {
    return providers.has(id);
  }

  function listProviders() {
    return Array.from(providers.values());
  }

  function isLocalProvider(id) {
    const p = providers.get(id);
    if (!p) return false;
    return p.kind === KIND_LOCAL && p.isLocal === true;
  }

  function getModel(providerId, modelId) {
    const p = providers.get(providerId);
    if (!p) return null;
    return (p.models || []).find(function (m) { return m.modelId === modelId; }) || null;
  }

  function createContentAdapter(providerId, adapterOptions) {
    const p = providers.get(providerId);
    if (!p) {
      throw createVoiceError(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE, {
        message: 'Voice provider is not registered: ' + providerId,
        stage: 'validate',
        providerId: providerId || null
      });
    }
    if (typeof p.createContentAdapter !== 'function') {
      throw createVoiceError(VOICE_ERROR_CODES.UNSUPPORTED_CAPABILITY, {
        message: 'Provider does not support content TTS: ' + providerId,
        stage: 'validate',
        providerId: providerId
      });
    }
    return p.createContentAdapter(adapterOptions);
  }

  function clear() {
    providers.clear();
    descriptors.clear();
    hooksById.clear();
    capabilityIndex.clear();
  }

  return {
    registerDescriptor: registerDescriptor,
    registerDescriptorHooks: registerDescriptorHooks,
    getDescriptorHooks: getDescriptorHooks,
    getDescriptor: getDescriptor,
    hasDescriptor: hasDescriptor,
    listDescriptors: listDescriptors,
    getDescriptorsByCapability: getDescriptorsByCapability,
    getUniqueDescriptorByCapability: getUniqueDescriptorByCapability,
    getProvidersByCapability: getProvidersByCapability,
    createProviderInstance: createProviderInstance,
    register: register,
    getProvider: getProvider,
    hasProvider: hasProvider,
    listProviders: listProviders,
    isLocalProvider: isLocalProvider,
    getModel: getModel,
    createContentAdapter: createContentAdapter,
    clear: clear
  };
}

function registerDefaultProviders(registry, options) {
  const reg = registry || createVoiceProviderRegistry();
  if (!reg.hasProvider(PROVIDER_ID)) {
    reg.register(createLocalXttsProvider(options || {}));
  }
  return reg;
}

let defaultRegistry = null;

function getDefaultRegistry(options) {
  if (!defaultRegistry) {
    defaultRegistry = registerDefaultProviders(createVoiceProviderRegistry(), options || {});
  }
  return defaultRegistry;
}

function resetDefaultRegistry() {
  if (defaultRegistry) defaultRegistry.clear();
  defaultRegistry = null;
}

module.exports = {
  PROVIDER_ID: PROVIDER_ID,
  MODEL_ID: MODEL_ID,
  createVoiceProviderRegistry: createVoiceProviderRegistry,
  registerDefaultProviders: registerDefaultProviders,
  getDefaultRegistry: getDefaultRegistry,
  resetDefaultRegistry: resetDefaultRegistry
};