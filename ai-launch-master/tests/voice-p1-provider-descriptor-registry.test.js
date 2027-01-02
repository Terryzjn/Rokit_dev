'use strict';

// ROKIT-UNIVERSAL-ONLINE-VOICE-P1-IMPLEMENTATION-001
// Provider Descriptor / Registry / Catalog Integration 专项测试（A1–F40，共 40 项）。
// 全部离线：临时目录 + 内存凭据后端 + 假 TTS catalog；不访问真实 API、不读取真实凭据。

const fs = require('fs');
const os = require('os');
const path = require('path');

const contracts = require('../electron/voice/contracts');
const capabilityCatalog = require('../electron/ai/capability-catalog');
const { VOICE_ERROR_CODES } = require('../electron/voice/errors');
const registryModule = require('../electron/voice/registry');
const providersIndex = require('../electron/voice/providers/index');
const onlineCatalog = require('../electron/voice/online-catalog');
const serviceModule = require('../electron/voice/online-tts-service');
const credentials = require('../electron/voice/credentials');

const qwenMod = require('../electron/voice/providers/qwen-tts');
const minimaxMod = require('../electron/voice/providers/minimax-speech');
const geminiMod = require('../electron/voice/providers/gemini-tts');
const doubaoMod = require('../electron/voice/providers/doubao-tts');
const cosyMod = require('../electron/voice/providers/cosyvoice-tts');
const minimaxNativeMod = require('../electron/voice/providers/minimax-native-tts');
const minimaxNativeCnMod = require('../electron/voice/providers/minimax-native-cn-tts');
const minimaxNativeWsMod = require('../electron/voice/providers/minimax-native-ws-tts');
const deepseekMod = require('../electron/voice/providers/deepseek-tts');
const openaiMod = require('../electron/voice/providers/openai-gpt-tts');
const siliconflowMod = require('../electron/voice/providers/siliconflow-tts');
const siliconflowGlobalMod = require('../electron/voice/providers/siliconflow-global-tts');
const zhipuGlmMod = require('../electron/voice/providers/zhipu-glm-tts');
const tencentTokenhubMod = require('../electron/voice/providers/tencent-tokenhub-tts');

const EXPECTED_IDS = [
  'aliyun-qwen', 'aliyun-minimax', 'google-gemini', 'volc-doubao', 'aliyun-cosyvoice',
  'minimax-native', 'minimax-native-cn', 'minimax-native-ws', 'minimax-native-cn-ws',
  'deepseek', 'openai-gpt', 'siliconflow',
  'siliconflow-global', 'bigmodel', 'tencent-tokenhub'
];

const PROVIDER_MODULES = [
  ['qwen-tts', qwenMod],
  ['minimax-speech', minimaxMod],
  ['gemini-tts', geminiMod],
  ['doubao-tts', doubaoMod],
  ['cosyvoice-tts', cosyMod],
  ['minimax-native-tts', minimaxNativeMod],
  ['minimax-native-cn-tts', minimaxNativeCnMod],
  ['minimax-native-ws-tts', minimaxNativeWsMod],
  ['deepseek-tts', deepseekMod],
  ['openai-gpt-tts', openaiMod],
  ['siliconflow-tts', siliconflowMod],
  ['siliconflow-global-tts', siliconflowGlobalMod],
  ['zhipu-glm-tts', zhipuGlmMod],
  ['tencent-tokenhub-tts', tencentTokenhubMod]
];

const MODULES_BY_ID = {
  'aliyun-qwen': qwenMod,
  'aliyun-minimax': minimaxMod,
  'google-gemini': geminiMod,
  'volc-doubao': doubaoMod,
  'aliyun-cosyvoice': cosyMod,
  'minimax-native': minimaxNativeMod,
  'minimax-native-cn': minimaxNativeCnMod,
  'minimax-native-ws': minimaxNativeWsMod,
  'minimax-native-cn-ws': minimaxNativeWsMod,
  'deepseek': deepseekMod,
  'openai-gpt': openaiMod,
  'siliconflow': siliconflowMod,
  'siliconflow-global': siliconflowGlobalMod,
  'bigmodel': zhipuGlmMod,
  'tencent-tokenhub': tencentTokenhubMod
};

const CAP_BY_PROVIDER = {
  'aliyun-qwen': 'tts:aliyun-qwen.content',
  'aliyun-minimax': 'tts:aliyun-minimax.content',
  'google-gemini': 'tts:google-gemini.content',
  'volc-doubao': 'tts:volc-doubao.content',
  'aliyun-cosyvoice': 'tts:aliyun-cosyvoice.content',
  'minimax-native': 'tts:minimax-native.content',
  'minimax-native-cn': 'tts:minimax-native-cn.content',
  'minimax-native-ws': 'tts:minimax-native-ws.content',
  'minimax-native-cn-ws': 'tts:minimax-native-cn-ws.content',
  'deepseek': 'tts:deepseek.content',
  'openai-gpt': 'tts:openai-gpt.content',
  'siliconflow': 'tts:siliconflow.content',
  'siliconflow-global': 'tts:siliconflow-global.content',
  'bigmodel': 'tts:bigmodel.content',
  'tencent-tokenhub': 'tts:tencent-tokenhub.content'
};

const SCOPED_EXPECTED = [
  'aliyun-qwen', 'volc-doubao', 'aliyun-cosyvoice',
  'minimax-native', 'minimax-native-cn', 'minimax-native-ws', 'minimax-native-cn-ws',
  'siliconflow', 'siliconflow-global', 'bigmodel', 'tencent-tokenhub'
];

const tempDirs = [];
const services = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-voice-p1-'));
  tempDirs.push(dir);
  return dir;
}

function makeFakeCatalog(capture) {
  return {
    resolveConfig: function (cfg) { return cfg; },
    createContentAdapter: function (providerId, opts) {
      return {
        synthesize: async function (req) {
          capture.calls.push({ providerId: providerId, req: req });
          return {
            providerId: providerId,
            modelId: opts.config.modelId,
            voiceId: opts.config.voiceId,
            audio: {
              kind: 'buffer', buffer: Buffer.from('RIFF-fake-wav', 'utf8'),
              mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 100
            },
            usage: {}
          };
        }
      };
    }
  };
}

function makeFakeAudioStore() {
  return {
    storeVoiceAudioResult: function () {
      return {
        audioRef: 'aref_fake_p1', storage: 'inline',
        metadata: { mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 100 }
      };
    },
    readBuffer: function () { return Buffer.from('RIFF-fake-wav', 'utf8'); }
  };
}

function makeService(extra) {
  const capture = { calls: [] };
  const backend = credentials.createMemoryBackend();
  const credentialStore = credentials.createVoiceCredentialStore({ backend: backend });
  const dir = makeTempDir();
  const tts = serviceModule.createOnlineTtsService(Object.assign({
    userDataDir: dir,
    credentialStore: credentialStore,
    catalog: makeFakeCatalog(capture),
    audioStore: makeFakeAudioStore(),
    httpClient: { request: async function () { throw new Error('real network must not be used'); } }
  }, extra || {}));
  const ctx = { tts: tts, calls: capture.calls, backend: backend, dir: dir, credentialStore: credentialStore };
  services.push(ctx);
  return ctx;
}

function configFor(providerId) {
  const mod = MODULES_BY_ID[providerId];
  const base = Object.assign({}, providerId === 'minimax-native-cn-ws' ? mod.CN_DEFAULT_CONFIG : mod.DEFAULT_CONFIG);
  const cap = capabilityCatalog.getCapability(CAP_BY_PROVIDER[providerId]);
  const region = cap.requirements.regions && cap.requirements.regions[0];
  if (region) base.region = region;
  if ((cap.requirements && cap.requirements.workspaceRequired) || providerId === 'aliyun-qwen') {
    base.workspaceId = 'ws-p1-test-001';
  }
  return base;
}

function baseDescriptor(overrides) {
  return Object.assign({
    descriptorVersion: contracts.PROVIDER_DESCRIPTOR_VERSION,
    id: 'synthetic-a',
    displayName: 'Synthetic A',
    kind: contracts.ONLINE_SERVICE_KIND,
    providerKind: contracts.ONLINE_SERVICE_KIND,
    isLocal: false,
    authModes: ['api-key'],
    workflow: contracts.WORKFLOW.CONTENT_TTS,
    capabilities: [{ id: 'tts:aliyun-qwen.content', mode: 'managed' }]
  }, overrides || {});
}

function errorMessages(result) {
  return (result.errors || []).map(function (e) { return String(e.field || '') + ' ' + String(e.message || ''); }).join(' | ');
}

afterEach(function () {
  vi.restoreAllMocks();
  while (services.length > 0) {
    const s = services.pop();
    s.tts = null;
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_e) { /* best effort */ }
  }
});

describe('A · Provider Descriptor 契约与单一事实来源', function () {
  it('A1: 15 个在线 Descriptor 均通过契约与能力目录校验且 ID 全局唯一', function () {
    const entries = providersIndex.ONLINE_PROVIDER_ENTRIES;
    expect(entries.length).toBe(15);
    const ids = entries.map(function (e) { return e.descriptor.id; });
    expect(ids).toEqual(EXPECTED_IDS);
    expect(new Set(ids).size).toBe(15);
    for (const entry of entries) {
      const res = contracts.validateProviderDescriptor(entry.descriptor);
      expect(res.ok, entry.descriptor.id + ': ' + errorMessages(res)).toBe(true);
    }
  });

  it('A2: Descriptor 不复制 issuer/apiProduct/authScheme/endpointProfile/regions/pilot/allowedAccountTypes/Policy/凭据槽位', function () {
    const allowedKeys = ['descriptorVersion', 'id', 'displayName', 'kind', 'providerKind', 'isLocal', 'authModes', 'workflow', 'capabilities', 'legacyCompat'];
    for (const entry of providersIndex.ONLINE_PROVIDER_ENTRIES) {
      const text = JSON.stringify(entry.descriptor);
      for (const forbidden of contracts.DESCRIPTOR_FORBIDDEN_FIELDS) {
        expect(text.indexOf('"' + forbidden + '"'), entry.descriptor.id + ' -> ' + forbidden).toBe(-1);
      }
      expect(text.indexOf('voice-cred'), entry.descriptor.id).toBe(-1);
      function walk(node, p) {
        if (!node || typeof node !== 'object') return;
        for (const key of Object.keys(node)) {
          if (p === '' && allowedKeys.indexOf(key) < 0) {
            throw new Error(entry.descriptor.id + ' unexpected descriptor key: ' + key);
          }
          if (node[key] && typeof node[key] === 'object') walk(node[key], p + '.' + key);
        }
      }
      walk(entry.descriptor, '');
    }
  });

  it('A3: 每一个被禁止的 Descriptor 字段都会被契约拒绝', function () {
    for (const field of contracts.DESCRIPTOR_FORBIDDEN_FIELDS) {
      const bad = baseDescriptor();
      bad[field] = field === 'pilot' ? false : (field.indexOf('Slots') >= 0 ? [] : 'x');
      const res = contracts.validateProviderDescriptor(bad);
      expect(res.ok, field).toBe(false);
      expect(errorMessages(res), field).toContain('descriptor_forbidden_field');
    }
  });

  it('A4: Descriptor 拒绝 local-xtts、错误的 kind/providerKind 与 isLocal=true', function () {
    const local = baseDescriptor({ id: 'local-xtts' });
    expect(contracts.validateProviderDescriptor(local).ok).toBe(false);
    const wrongKind = baseDescriptor({ kind: 'LOCAL_MODEL' });
    expect(contracts.validateProviderDescriptor(wrongKind).ok).toBe(false);
    const mislabeled = baseDescriptor({ isLocal: true });
    const res = contracts.validateProviderDescriptor(mislabeled);
    expect(res.ok).toBe(false);
    expect(errorMessages(res)).toContain('isLocal');
  });

  it('A5: Descriptor 拒绝未实现能力、无 Endpoint Profile 的 managed 能力与未知能力', function () {
    const candidateCaps = [
      'tts:minimax-native.design',
      'tts:siliconflow.voice-clone',
      'tts:volc-doubao-ws.content',
      'tts:minimax-native.clone',
      'tts:does-not-exist.content'
    ];
    for (const capId of candidateCaps) {
      const bad = baseDescriptor({ capabilities: [{ id: capId, mode: 'managed' }] });
      const res = contracts.validateProviderDescriptor(bad);
      expect(res.ok, capId).toBe(false);
    }
    // siliconflow-global is now an implemented managed capability with a
    // confirmed Endpoint Profile, so its real Descriptor must validate.
    const globalRes = contracts.validateProviderDescriptor(siliconflowGlobalMod.PROVIDER_DESCRIPTOR);
    expect(globalRes.ok, errorMessages(globalRes)).toBe(true);
  });

  it('A6: 重复注册同一 Provider ID 的 Descriptor 失败关闭且不产生索引重复', function () {
    const reg = registryModule.createVoiceProviderRegistry();
    const d = qwenMod.PROVIDER_DESCRIPTOR;
    reg.registerDescriptor(d);
    let err = null;
    try { reg.registerDescriptor(d); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('descriptor_already_registered');
    expect(reg.listDescriptors().length).toBe(1);
    expect(reg.getDescriptorsByCapability('tts:aliyun-qwen.content').length).toBe(1);
  });

  it('A7: 同一 Provider 重复声明同一 Capability 会被去重忽略', function () {
    const binding = { id: 'tts:aliyun-qwen.content', mode: 'managed' };
    const d = baseDescriptor({ id: 'synthetic-dup', capabilities: [binding, Object.assign({}, binding)] });
    const v = contracts.validateProviderDescriptor(d);
    expect(v.ok, errorMessages(v)).toBe(true);
    const normalized = contracts.normalizeDescriptorCapabilityBindings(d);
    expect(normalized.length).toBe(1);
    const reg = registryModule.createVoiceProviderRegistry();
    reg.registerDescriptor(d);
    expect(reg.getDescriptorsByCapability('tts:aliyun-qwen.content').map(function (x) { return x.id; })).toEqual(['synthetic-dup']);
  });
});

describe('B · Registry 注册、实例与失败关闭', function () {
  it('B8: getDefaultRegistry 仍只注册 local-xtts，且不受在线 Registry 初始化影响', function () {
    registryModule.resetDefaultRegistry();
    const online = providersIndex.createOnlineVoiceRegistry();
    expect(online.listDescriptors().length).toBe(15);
    const def = registryModule.getDefaultRegistry();
    expect(def.listProviders().map(function (p) { return p.id; })).toEqual(['local-xtts']);
    expect(def.listDescriptors().length).toBe(0);
    expect(def.hasProvider('aliyun-qwen')).toBe(false);
    expect(def.hasDescriptor('aliyun-qwen')).toBe(false);
    registryModule.resetDefaultRegistry();
  });

  it('B9: hasDescriptor/hasProvider 语义独立，在线 Registry 只注册 Descriptor 不创建实例', function () {
    const reg = providersIndex.createOnlineVoiceRegistry();
    expect(reg.hasDescriptor('aliyun-qwen')).toBe(true);
    expect(reg.hasProvider('aliyun-qwen')).toBe(false);
    expect(reg.getDescriptor('aliyun-qwen').id).toBe('aliyun-qwen');
    expect(reg.getProvider('aliyun-qwen')).toBeNull();
    expect(reg.listProviders()).toEqual([]);
    expect(reg.getProvider('missing')).toBeNull();
    expect(reg.getDescriptor('missing')).toBeNull();
  });

  it('B10: 在线 Provider 缺少 Descriptor 注册失败关闭；createProviderInstance 也要求 Descriptor 存在', function () {
    const reg = registryModule.createVoiceProviderRegistry();
    const provider = qwenMod.createQwenTtsProvider({});
    let err = null;
    try { reg.register(provider); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('provider_descriptor_missing');
    expect(reg.hasProvider('aliyun-qwen')).toBe(false);
    expect(reg.listProviders().length).toBe(0);

    let instErr = null;
    try { reg.createProviderInstance('aliyun-qwen', {}); } catch (e) { instErr = e; }
    expect(instErr).toBeTruthy();
    expect(instErr.code).toBe(VOICE_ERROR_CODES.PROVIDER_UNAVAILABLE);
    expect(reg.hasProvider('aliyun-qwen')).toBe(false);
  });

  it('B11: 工厂抛错/返回错误 id/缺少工厂均不留部分状态；修复 hooks 后可正常创建', function () {
    const reg = registryModule.createVoiceProviderRegistry();
    reg.registerDescriptor(qwenMod.PROVIDER_DESCRIPTOR, {
      factory: function () { throw new Error('factory boom'); }
    });
    let err1 = null;
    try { reg.createProviderInstance('aliyun-qwen', {}); } catch (e) { err1 = e; }
    expect(err1 && err1.message).toContain('factory boom');
    expect(reg.hasProvider('aliyun-qwen')).toBe(false);

    reg.registerDescriptorHooks('aliyun-qwen', {
      factory: function () { return Object.assign({}, qwenMod.createQwenTtsProvider({}), { id: 'wrong-id' }); }
    });
    let err2 = null;
    try { reg.createProviderInstance('aliyun-qwen', {}); } catch (e) { err2 = e; }
    expect(err2 && err2.code).toBe('provider_factory_mismatch');
    expect(reg.hasProvider('aliyun-qwen')).toBe(false);

    reg.registerDescriptorHooks('aliyun-qwen', {});
    let err3 = null;
    try { reg.createProviderInstance('aliyun-qwen', {}); } catch (e) { err3 = e; }
    expect(err3 && err3.code).toBe('provider_factory_missing');
    expect(reg.hasProvider('aliyun-qwen')).toBe(false);

    reg.registerDescriptorHooks('aliyun-qwen', { factory: qwenMod.createQwenTtsProvider });
    const p = reg.createProviderInstance('aliyun-qwen', {});
    expect(p.id).toBe('aliyun-qwen');
    expect(reg.hasProvider('aliyun-qwen')).toBe(true);
  });

  it('B12: clear() 同步清理 Descriptor、实例、hooks 与能力索引，之后可重新注册', function () {
    const reg = providersIndex.createOnlineVoiceRegistry();
    reg.createProviderInstance('aliyun-qwen', {});
    expect(reg.hasDescriptor('aliyun-qwen')).toBe(true);
    expect(reg.hasProvider('aliyun-qwen')).toBe(true);
    expect(reg.getDescriptorHooks('aliyun-qwen')).toBeTruthy();
    expect(reg.getDescriptorsByCapability('tts:aliyun-qwen.content').length).toBe(1);
    reg.clear();
    expect(reg.listDescriptors()).toEqual([]);
    expect(reg.listProviders()).toEqual([]);
    expect(reg.getDescriptorHooks('aliyun-qwen')).toBeNull();
    expect(reg.getDescriptorsByCapability('tts:aliyun-qwen.content')).toEqual([]);
    expect(reg.getProvidersByCapability('tts:aliyun-qwen.content')).toEqual([]);
    reg.registerDescriptor(qwenMod.PROVIDER_DESCRIPTOR);
    expect(reg.hasDescriptor('aliyun-qwen')).toBe(true);
  });
});

describe('C · 多对多 Capability 索引', function () {
  it('C13: 多个 Descriptor 可合法绑定同一 Capability 与同一 Endpoint Profile，不要求 capability.providerId 等于 descriptor.id', function () {
    const a = baseDescriptor({ id: 'synthetic-qwen-a' });
    const b = baseDescriptor({ id: 'synthetic-qwen-b' });
    const va = contracts.validateProviderDescriptor(a);
    const vb = contracts.validateProviderDescriptor(b);
    expect(va.ok, errorMessages(va)).toBe(true);
    expect(vb.ok, errorMessages(vb)).toBe(true);
    const reg = registryModule.createVoiceProviderRegistry();
    reg.registerDescriptor(a);
    reg.registerDescriptor(b);
    const matches = reg.getDescriptorsByCapability('tts:aliyun-qwen.content');
    expect(Array.isArray(matches)).toBe(true);
    expect(matches.map(function (x) { return x.id; })).toEqual(['synthetic-qwen-a', 'synthetic-qwen-b']);
  });

  it('C14: getUniqueDescriptorByCapability 对零/单/多结果分别返回 null/对象/抛出 capability_ambiguous', function () {
    const reg = registryModule.createVoiceProviderRegistry();
    expect(reg.getUniqueDescriptorByCapability('tts:aliyun-qwen.content')).toBeNull();
    reg.registerDescriptor(baseDescriptor({ id: 'synthetic-one' }));
    expect(reg.getUniqueDescriptorByCapability('tts:aliyun-qwen.content').id).toBe('synthetic-one');
    reg.registerDescriptor(baseDescriptor({ id: 'synthetic-two' }));
    let err = null;
    try { reg.getUniqueDescriptorByCapability('tts:aliyun-qwen.content'); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('capability_ambiguous');
    expect(err.matches.map(function (x) { return x.id; })).toEqual(['synthetic-one', 'synthetic-two']);
  });

  it('C15: 一个 Descriptor 可声明多个 Capability，两个能力索引都包含该 Provider', function () {
    const d = baseDescriptor({
      id: 'synthetic-multi',
      capabilities: [
        { id: 'tts:openai-gpt.content', mode: 'managed' },
        { id: 'tts:google-gemini.content', mode: 'managed' }
      ]
    });
    const v = contracts.validateProviderDescriptor(d);
    expect(v.ok, errorMessages(v)).toBe(true);
    const reg = registryModule.createVoiceProviderRegistry();
    reg.registerDescriptor(d);
    expect(reg.getDescriptorsByCapability('tts:openai-gpt.content').map(function (x) { return x.id; })).toEqual(['synthetic-multi']);
    expect(reg.getDescriptorsByCapability('tts:google-gemini.content').map(function (x) { return x.id; })).toEqual(['synthetic-multi']);
  });

  it('C16: getProvidersByCapability 只返回已创建且匹配能力索引的 Provider 实例', function () {
    const reg = registryModule.createVoiceProviderRegistry();
    reg.registerDescriptor(qwenMod.PROVIDER_DESCRIPTOR, { factory: qwenMod.createQwenTtsProvider });
    reg.registerDescriptor(baseDescriptor({ id: 'synthetic-no-instance' }), { factory: function () { return null; } });
    expect(reg.getProvidersByCapability('tts:aliyun-qwen.content')).toEqual([]);
    reg.createProviderInstance('aliyun-qwen', {});
    const list = reg.getProvidersByCapability('tts:aliyun-qwen.content');
    expect(list.length).toBe(1);
    expect(list[0].id).toBe('aliyun-qwen');
    expect(reg.getProvidersByCapability('tts:google-gemini.content')).toEqual([]);
  });
});

describe('D · Catalog / 显式清单 / Voice Hook 集成', function () {
  it('D17: createOnlineVoiceCatalog 按 Descriptor 顺序注册 15 个在线 Provider 与鉴权音色', function () {
    const catalog = onlineCatalog.createOnlineVoiceCatalog();
    const ids = catalog.listProviders().map(function (p) { return p.id; });
    expect(ids).toEqual(['local-xtts'].concat(EXPECTED_IDS));
    for (const id of EXPECTED_IDS) {
      expect(catalog.getProvider(id).id, id).toBe(id);
      expect(catalog.listVoices(id).length, id).toBeGreaterThan(0);
    }
  });

  it('D18: providers/index 为显式 15 项清单，无目录扫描或自动发现，顺序与 hooks 完整', function () {
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'voice', 'providers', 'index.js'), 'utf8');
    expect(src.indexOf('readdirSync')).toBe(-1);
    expect(src.indexOf('readdir(')).toBe(-1);
    expect(src.indexOf("require('fs')")).toBe(-1);
    expect(src.indexOf('require("fs")')).toBe(-1);
    expect(src).not.toMatch(/require\(['"]glob['"]\)/);
    expect(src).not.toMatch(/from\s+['"]glob['"]/);
    expect(providersIndex.ONLINE_PROVIDER_IDS).toEqual(EXPECTED_IDS);
    expect(providersIndex.ONLINE_PROVIDER_ENTRIES.length).toBe(15);
    for (const entry of providersIndex.ONLINE_PROVIDER_ENTRIES) {
      expect(typeof entry.factory, entry.id).toBe('function');
      expect(typeof entry.voiceHook, entry.id).toBe('function');
      expect(entry.service && typeof entry.service, entry.id).toBe('object');
      const found = providersIndex.getOnlineProviderEntry(entry.id);
      expect(found && found.id).toBe(entry.id);
    }
    expect(providersIndex.getOnlineProviderEntry('nope')).toBeNull();
  });

  it('D19: online-catalog 保留全部 15 个音色注册函数、OpenAI 锚点与 WS global/cn 双实例注册', function () {
    for (const name of [
      'registerQwenVoices', 'registerMinimaxVoices', 'registerGeminiVoices', 'registerDoubaoVoices',
      'registerCosyvoiceVoices', 'registerMinimaxNativeVoices', 'registerMinimaxNativeCnVoices',
      'registerMinimaxNativeWsVoices', 'registerMinimaxNativeCnWsVoices', 'registerDeepseekVoices',
      'registerOpenaiGptVoices', 'registerSiliconflowVoices', 'registerSiliconflowGlobalVoices',
      'registerZhipuGlmVoices', 'registerTencentTokenhubVoices'
    ]) {
      expect(typeof onlineCatalog[name], name).toBe('function');
      expect(typeof onlineCatalog.getVoiceRegistrar(name), name).toBe('function');
    }
    expect(typeof onlineCatalog.createQwenVoiceMetadata).toBe('function');
    expect(onlineCatalog.getVoiceRegistrar('missing')).toBeNull();
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'voice', 'online-catalog.js'), 'utf8');
    expect(src).toContain('registerOpenaiGptVoices(catalog)');
    const catalog = onlineCatalog.createOnlineVoiceCatalog();
    expect(catalog.getProvider('minimax-native-ws').id).toBe('minimax-native-ws');
    expect(catalog.getProvider('minimax-native-cn-ws').id).toBe('minimax-native-cn-ws');
  });
});

describe('E · Service 映射派生、元数据与 legacy-compat', function () {
  it('E20: ONLINE_PROVIDER_IDS 顺序不变（15 项），PILOT 派生为 14 项且排除 aliyun-minimax', function () {
    expect(serviceModule.ONLINE_PROVIDER_IDS).toEqual(EXPECTED_IDS);
    const ctx = makeService();
    const engines = ctx.tts.listOnlineEngines();
    expect(engines.map(function (e) { return e.providerId || e.id; })).toEqual(EXPECTED_IDS);
    const pilots = {};
    for (const e of engines) {
      if (e.pilotCapabilityId) pilots[e.providerId || e.id] = e.pilotCapabilityId;
    }
    expect(Object.keys(pilots).length).toBe(14);
    expect(pilots['aliyun-minimax']).toBeUndefined();
    const expected = Object.assign({}, CAP_BY_PROVIDER);
    delete expected['aliyun-minimax'];
    expect(pilots).toEqual(expected);
  });

  it('E21: 14 个 pilot 引擎元数据逐项等于能力目录中的权威值', function () {
    const ctx = makeService();
    const engines = ctx.tts.listOnlineEngines();
    for (const e of engines) {
      const pid = e.providerId || e.id;
      if (pid === 'aliyun-minimax') continue;
      const cap = capabilityCatalog.getCapability(CAP_BY_PROVIDER[pid]);
      expect(e.pilotCapabilityId, pid).toBe(cap.capabilityId);
      expect(e.issuer, pid).toBe(cap.issuer);
      expect(e.apiProduct, pid).toBe(cap.apiProduct);
      expect(e.authScheme, pid).toBe(cap.providerAuthScheme || cap.authScheme);
      expect(e.endpointProfile, pid).toEqual(cap.endpointProfile);
      expect(e.allowedAccountTypes, pid).toEqual(cap.requirements.allowedAccountTypes.slice());
      expect(e.capabilityRegions, pid).toEqual(cap.requirements.regions.slice());
    }
  });

  it('E22: SCOPED_PROVIDER_METADATA 派生自 service hooks + 目录 endpointProfile，恰为 11 个 provider', function () {
    const reg = providersIndex.createOnlineVoiceRegistry();
    const scoped = [];
    for (const d of reg.listDescriptors()) {
      const hooks = reg.getDescriptorHooks(d.id);
      if (hooks && hooks.service && hooks.service.scopedMetadata === true) scoped.push(d.id);
    }
    expect(scoped.slice().sort()).toEqual(SCOPED_EXPECTED.slice().sort());
    for (const id of SCOPED_EXPECTED) {
      const cap = capabilityCatalog.getCapability(CAP_BY_PROVIDER[id]);
      expect(cap.endpointProfile && typeof cap.endpointProfile, id).toBe('object');
    }
    const engines = makeService().tts.listOnlineEngines();
    for (const e of engines) {
      const pid = e.providerId || e.id;
      if (pid === 'aliyun-minimax') continue;
      if (SCOPED_EXPECTED.indexOf(pid) >= 0) {
        expect(e.endpointProfile && e.endpointProfile.profileId, pid).toBeTruthy();
        expect(e.endpointProfile, pid).toEqual(capabilityCatalog.getCapability(CAP_BY_PROVIDER[pid]).endpointProfile);
      }
      expect(e.pilotCapabilityId, pid).toBe(CAP_BY_PROVIDER[pid]);
    }
  });

  it('E23: aliyun-minimax 为唯一 legacy-compat Descriptor：不伪造 endpointProfile、不标 pilot、不生成 pilotCapabilityId', function () {
    const d = minimaxMod.PROVIDER_DESCRIPTOR;
    expect(d.id).toBe('aliyun-minimax');
    expect(d.capabilities).toEqual([{ id: 'tts:aliyun-minimax.content', mode: 'legacy-compat' }]);
    expect(d.legacyCompat).toEqual({ mode: 'legacy-compat', allowMissingEndpointProfile: true });
    expect(Object.prototype.hasOwnProperty.call(d, 'endpointProfile')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(d, 'pilot')).toBe(false);
    const reg = registryModule.createVoiceProviderRegistry();
    reg.registerDescriptor(d, { factory: minimaxMod.createMinimaxSpeechProvider });
    const p = reg.createProviderInstance('aliyun-minimax', {});
    expect(p.issuer).toBe('aliyun-bailian');
    expect(p.apiProduct).toBe('bailian-minimax-speech');
    expect(p.authScheme).toBe('bearer');
    expect(p.endpointProfile).toBe(null);
    const engines = makeService().tts.listOnlineEngines();
    const mm = engines.find(function (e) { return (e.providerId || e.id) === 'aliyun-minimax'; });
    expect(mm.pilotCapabilityId).toBeUndefined();
    expect(mm.issuer).toBeUndefined();
  });

  it('E24: legacy-compat 白名单仅 aliyun-minimax + tts:aliyun-minimax.content，禁止扩展为通用例外', function () {
    const other = baseDescriptor({ id: 'synthetic-legacy', capabilities: [{ id: 'tts:aliyun-minimax.content', mode: 'legacy-compat' }] });
    expect(contracts.validateProviderDescriptor(other).ok).toBe(false);

    const managedMinimax = baseDescriptor({ id: 'aliyun-minimax', capabilities: [{ id: 'tts:aliyun-minimax.content', mode: 'managed' }] });
    const resManaged = contracts.validateProviderDescriptor(managedMinimax);
    expect(resManaged.ok).toBe(false);
    expect(errorMessages(resManaged)).toContain('invalid_legacy_compat_descriptor');

    const mixed = baseDescriptor({
      id: 'aliyun-minimax',
      capabilities: [
        { id: 'tts:aliyun-minimax.content', mode: 'legacy-compat' },
        { id: 'tts:aliyun-qwen.content', mode: 'managed' }
      ]
    });
    const resMixed = contracts.validateProviderDescriptor(mixed);
    expect(resMixed.ok).toBe(false);
    expect(errorMessages(resMixed)).toContain('mixed managed and legacy-compat');

    const lcDescriptor = { id: 'aliyun-minimax', capabilities: [{ id: 'tts:x', mode: 'legacy-compat' }] };
    const pilotCap = {
      capabilityId: 'tts:x', implementationStatus: 'implemented', surface: 'voice-online',
      pilot: true, endpointProfile: null, requirements: { allowedAccountTypes: ['unknown'] }
    };
    const resPilot = contracts.validateDescriptorCapabilityBinding(lcDescriptor, 'tts:x', { capability: pilotCap, mode: 'legacy-compat' });
    expect(resPilot.ok).toBe(false);
    const endpointCap = Object.assign({}, pilotCap, { pilot: false, endpointProfile: { profileId: 'fake' } });
    const resEndpoint = contracts.validateDescriptorCapabilityBinding(lcDescriptor, 'tts:x', { capability: endpointCap, mode: 'legacy-compat' });
    expect(resEndpoint.ok).toBe(false);
  });

  it('E25: Provider 元数据与 Descriptor/目录不一致时校验与注册失败关闭', function () {
    const badIssuer = Object.assign({}, qwenMod.createQwenTtsProvider({}), { issuer: 'wrong-issuer' });
    const v1 = contracts.validateProviderAgainstDescriptor(badIssuer, qwenMod.PROVIDER_DESCRIPTOR);
    expect(v1.ok).toBe(false);
    expect(errorMessages(v1)).toContain('metadata_mismatch:issuer');

    const badProfile = Object.assign({}, qwenMod.createQwenTtsProvider({}), {
      endpointProfile: { profileId: 'fake-profile', protocol: 'https' }
    });
    const v2 = contracts.validateProviderAgainstDescriptor(badProfile, qwenMod.PROVIDER_DESCRIPTOR);
    expect(v2.ok).toBe(false);
    expect(errorMessages(v2)).toContain('metadata_mismatch:endpoint_profile');

    const reg = registryModule.createVoiceProviderRegistry();
    reg.registerDescriptor(qwenMod.PROVIDER_DESCRIPTOR);
    let err = null;
    try { reg.register(badIssuer); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('provider_descriptor_mismatch');
    expect(reg.hasProvider('aliyun-qwen')).toBe(false);
  });

  it('E26: 运行期 capability metadata 与 provider metadata 不一致时严格失败关闭且不发起适配器调用', async function () {
    const ctx = makeService();
    const saved = await ctx.tts.saveProvider('openai-gpt', { config: configFor('openai-gpt') });
    expect(saved.ok, JSON.stringify(saved)).toBe(true);
    const ref = ctx.tts.setCredentialRef('openai-gpt', { credentialId: 'cred_missing', issuer: 'openai' });
    expect(ref.ok).toBe(true);

    const origGet = capabilityCatalog.getCapability;
    vi.spyOn(capabilityCatalog, 'getCapability').mockImplementation(function (id) {
      const cap = origGet.call(capabilityCatalog, id);
      if (id === 'tts:openai-gpt.content' && cap) {
        return Object.assign({}, cap, { authScheme: 'x-goog-api-key', providerAuthScheme: 'x-goog-api-key' });
      }
      return cap;
    });

    const st = await ctx.tts.getProviderStatus('openai-gpt');
    expect(st.ready).toBe(false);
    expect(st.reason).toBe('provider_metadata_mismatch');
    expect(st.aiCredential && st.aiCredential.reasonCode).toBe('provider_metadata_mismatch');

    const out = await ctx.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: '测试' } });
    expect(out.ok).toBe(false);
    expect(out.providerCode).toBe('provider_metadata_mismatch');
    expect(ctx.calls.length).toBe(0);
  });

  it('E27: aliyun-minimax 保留旧配置/旧 apiKey 输入语义；pilot provider 要求安全输入', async function () {
    const ctx = makeService();
    const savedMinimax = await ctx.tts.saveProvider('aliyun-minimax', {
      config: Object.assign({}, minimaxMod.DEFAULT_CONFIG),
      apiKey: 'sk-test-legacy-input-0123456789abcdef'
    });
    expect(savedMinimax.ok, JSON.stringify(savedMinimax)).toBe(true);
    expect(savedMinimax.providerId).toBe('aliyun-minimax');
    expect(savedMinimax.status.ready).toBe(true);
    expect(savedMinimax.status.pilot).toBeUndefined();

    const ctx2 = makeService({ aiCredentials: {} });
    const savedPilot = await ctx2.tts.saveProvider('aliyun-qwen', {
      config: configFor('aliyun-qwen'),
      apiKey: 'sk-test-pilot-input-0123456789abcdef'
    });
    expect(savedPilot.ok).toBe(false);
    expect(savedPilot.reasonCode).toBe('secure_input_required');

    const mmConfig = await ctx.tts.getProviderConfig('aliyun-minimax');
    expect(mmConfig.ok).toBe(true);
    expect(mmConfig.providerId).toBe('aliyun-minimax');
    expect(mmConfig.config.region).toBe(minimaxMod.DEFAULT_CONFIG.region);
  });
});

describe('F · Provider 模块、实例一致性、兼容语义与源码锚点', function () {
  it('F28: minimax-speech 导出并注入 aliyun-bailian/bailian-minimax-speech/bearer/null 元数据', function () {
    expect(minimaxMod.ISSUER).toBe('aliyun-bailian');
    expect(minimaxMod.API_PRODUCT).toBe('bailian-minimax-speech');
    expect(minimaxMod.AUTH_SCHEME).toBe('bearer');
    expect(minimaxMod.ENDPOINT_PROFILE).toBe(null);
    expect(Array.isArray(minimaxMod.CONFIG_FIELDS)).toBe(true);
    const p = minimaxMod.createMinimaxSpeechProvider({});
    expect(p.issuer).toBe('aliyun-bailian');
    expect(p.apiProduct).toBe('bailian-minimax-speech');
    expect(p.authScheme).toBe('bearer');
    expect(p.endpointProfile).toBe(null);
    expect(p.kind).toBe(contracts.ONLINE_SERVICE_KIND);
    expect(p.providerKind).toBe(contracts.ONLINE_SERVICE_KIND);
    expect(p.isLocal).toBe(false);
  });

  it('F29: minimax-native-ws 正确处理 global/cn 双 Descriptor、双工厂与 VARIANTS', function () {
    expect(minimaxNativeWsMod.PROVIDER_DESCRIPTORS.length).toBe(2);
    expect(minimaxNativeWsMod.GLOBAL_PROVIDER_DESCRIPTOR.id).toBe('minimax-native-ws');
    expect(minimaxNativeWsMod.CN_PROVIDER_DESCRIPTOR.id).toBe('minimax-native-cn-ws');
    expect(Object.keys(minimaxNativeWsMod.VARIANTS).sort()).toEqual(['minimax-native-cn-ws', 'minimax-native-ws']);
    const g = minimaxNativeWsMod.createMinimaxNativeWsProvider({});
    const c = minimaxNativeWsMod.createMinimaxNativeCnWsProvider({});
    expect(g.id).toBe('minimax-native-ws');
    expect(c.id).toBe('minimax-native-cn-ws');
    expect(g.issuer).toBe('minimax-global');
    expect(c.issuer).toBe('minimax-cn');
    expect(g.apiProduct).toBe('minimax-t2a-v2-ws');
    expect(c.apiProduct).toBe('minimax-t2a-v2-ws-cn');
    for (const d of minimaxNativeWsMod.PROVIDER_DESCRIPTORS) {
      const v = contracts.validateProviderDescriptor(d);
      expect(v.ok, d.id + ': ' + errorMessages(v)).toBe(true);
    }
  });

  it('F30: 14 个 Provider 模块全部导出 PROVIDER_DESCRIPTOR 与 CONFIG_FIELDS，15 个 Descriptor 均合法', function () {
    let descriptorCount = 0;
    for (const pair of PROVIDER_MODULES) {
      const name = pair[0];
      const mod = pair[1];
      expect(mod.PROVIDER_DESCRIPTOR, name).toBeTruthy();
      expect(Array.isArray(mod.CONFIG_FIELDS), name).toBe(true);
      const list = mod.PROVIDER_DESCRIPTORS || [mod.PROVIDER_DESCRIPTOR];
      for (const d of list) {
        descriptorCount++;
        const v = contracts.validateProviderDescriptor(d);
        expect(v.ok, name + '/' + d.id + ': ' + errorMessages(v)).toBe(true);
      }
    }
    expect(descriptorCount).toBe(15);
  });

  it('F31: Registry 为 15 个 Descriptor 创建的实例元数据逐项匹配能力目录', function () {
    const reg = providersIndex.createOnlineVoiceRegistry();
    for (const id of EXPECTED_IDS) {
      const p = reg.createProviderInstance(id, {});
      expect(p.id, id).toBe(id);
      const cap = capabilityCatalog.getCapability(CAP_BY_PROVIDER[id]);
      expect(p.issuer, id).toBe(cap.issuer);
      expect(p.apiProduct, id).toBe(cap.apiProduct);
      expect(p.authScheme, id).toBe(cap.providerAuthScheme || cap.authScheme);
      expect(p.endpointProfile, id).toEqual(cap.endpointProfile);
      expect(reg.hasProvider(id), id).toBe(true);
    }
    expect(reg.listProviders().length).toBe(15);
  });

  it('F32: registry.register 拒绝元数据不匹配的在线 Provider，且拒绝无 Descriptor 的在线 Provider', function () {
    const reg = providersIndex.createOnlineVoiceRegistry();
    const bad = Object.assign({}, qwenMod.createQwenTtsProvider({}), { issuer: 'wrong-issuer' });
    let err1 = null;
    try { reg.register(bad); } catch (e) { err1 = e; }
    expect(err1 && err1.code).toBe('provider_descriptor_mismatch');
    expect(reg.hasProvider('aliyun-qwen')).toBe(false);

    const empty = registryModule.createVoiceProviderRegistry();
    let err2 = null;
    try { empty.register(qwenMod.createQwenTtsProvider({})); } catch (e) { err2 = e; }
    expect(err2 && err2.code).toBe('provider_descriptor_missing');
  });

  it('F33: online-tts-service 保留 KIND_ONLINE、_buildRequest、generateLegacy 与 OpenAI 锚点，不含 LOCAL_MODEL', function () {
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'voice', 'online-tts-service.js'), 'utf8');
    expect(src).toContain('KIND_ONLINE');
    expect(src.indexOf('LOCAL_MODEL')).toBe(-1);
    expect(src).toContain('id: OPENAI_GPT_PROVIDER_ID');
    expect(src).toContain('function _buildRequest(');
    expect(src).toContain('async function generateLegacy(');
    expect(src).toContain("const WS_GLOBAL_VARIANT = minimaxNativeWs.VARIANTS[MINIMAX_NATIVE_WS_PROVIDER_ID]");
    expect(src).toContain("const WS_CN_VARIANT = minimaxNativeWs.VARIANTS[MINIMAX_NATIVE_CN_WS_PROVIDER_ID]");
  });

  it('F34: 未新建第二套 Registry；在线 Registry 与默认 Registry 相互独立', function () {
    const voiceDir = path.join(__dirname, '..', 'electron', 'voice');
    const registryFiles = fs.readdirSync(voiceDir).filter(function (f) { return /registry.*\.js$/i.test(f); });
    expect(registryFiles).toEqual(['registry.js']);
    registryModule.resetDefaultRegistry();
    const online = providersIndex.createOnlineVoiceRegistry();
    const def = registryModule.getDefaultRegistry();
    expect(online).not.toBe(def);
    online.clear();
    expect(def.hasProvider('local-xtts')).toBe(true);
    expect(def.listProviders().length).toBe(1);
    registryModule.resetDefaultRegistry();
  });

  it('F35: Registry 在注册时实际查询能力目录（目录声明 not_implemented 时失败关闭）', function () {
    const origGet = capabilityCatalog.getCapability;
    vi.spyOn(capabilityCatalog, 'getCapability').mockImplementation(function (id) {
      const cap = origGet.call(capabilityCatalog, id);
      if (id === 'tts:aliyun-qwen.content' && cap) {
        return Object.assign({}, cap, { implementationStatus: 'not_implemented' });
      }
      return cap;
    });
    const reg = registryModule.createVoiceProviderRegistry();
    let err = null;
    try { reg.registerDescriptor(qwenMod.PROVIDER_DESCRIPTOR); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('invalid_provider_descriptor');
    expect(reg.hasDescriptor('aliyun-qwen')).toBe(false);
    expect(reg.getDescriptorsByCapability('tts:aliyun-qwen.content')).toEqual([]);
  });

  it('F36: WS global/cn 在 Registry 中为独立实例，能力查询分别映射到对应 Descriptor', function () {
    const reg = providersIndex.createOnlineVoiceRegistry();
    const g = reg.createProviderInstance('minimax-native-ws', {});
    const c = reg.createProviderInstance('minimax-native-cn-ws', {});
    expect(g.id).not.toBe(c.id);
    expect(g.issuer).toBe('minimax-global');
    expect(c.issuer).toBe('minimax-cn');
    expect(reg.getDescriptorsByCapability('tts:minimax-native-ws.content').map(function (d) { return d.id; })).toEqual(['minimax-native-ws']);
    expect(reg.getDescriptorsByCapability('tts:minimax-native-cn-ws.content').map(function (d) { return d.id; })).toEqual(['minimax-native-cn-ws']);
    expect(reg.getProvidersByCapability('tts:minimax-native-ws.content').map(function (p) { return p.id; })).toEqual(['minimax-native-ws']);
    expect(reg.getProvidersByCapability('tts:minimax-native-cn-ws.content').map(function (p) { return p.id; })).toEqual(['minimax-native-cn-ws']);
  });

  it('F37: aliyun-minimax 旧链路端到端保持：voice-cred:aliyun-minimax 槽位、旧配置保存、旧输出成功', async function () {
    const ctx = makeService();
    const saved = await ctx.tts.saveProvider('aliyun-minimax', {
      config: Object.assign({}, minimaxMod.DEFAULT_CONFIG),
      apiKey: 'sk-test-legacy-e2e-0123456789abcdef'
    });
    expect(saved.ok, JSON.stringify(saved)).toBe(true);
    expect(ctx.backend.map.has('voice-cred:aliyun-minimax:api-key')).toBe(true);
    expect(ctx.backend.map.get('voice-cred:aliyun-minimax:api-key')).toBe('sk-test-legacy-e2e-0123456789abcdef');

    const st = await ctx.tts.getProviderStatus('aliyun-minimax');
    expect(st.ready).toBe(true);
    expect(st.configured).toBe(true);
    expect(st.slot).toBe('api-key');
    expect(st.pilot).toBeUndefined();

    const out = await ctx.tts.generateLegacy({ engineId: 'aliyun-minimax', payload: { text: '旧链路输出验证' } });
    expect(out.ok, JSON.stringify(out).slice(0, 300)).toBe(true);
    expect(out.providerId).toBe('aliyun-minimax');
    expect(out.engineId).toBe('aliyun-minimax');
    expect(out.audioRef).toBe('aref_fake_p1');
    expect(out.providerCode).toBeUndefined();
    expect(ctx.calls.length).toBe(1);
    expect(ctx.calls[0].providerId).toBe('aliyun-minimax');

    const cfgFile = path.join(ctx.dir, serviceModule.CONFIG_FILE_NAME);
    const payload = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    expect(payload.providers['aliyun-minimax'].region).toBe(minimaxMod.DEFAULT_CONFIG.region);
  });

  it('F38: Registry service hooks 覆盖 15 项且完整；scopedMetadata 恰为 11 项；allowEmptyWorkspace 保持旧值', function () {
    const reg = providersIndex.createOnlineVoiceRegistry();
    const scoped = [];
    for (const id of EXPECTED_IDS) {
      const hooks = reg.getDescriptorHooks(id);
      expect(hooks && hooks.service, id).toBeTruthy();
      const svc = hooks.service;
      expect(typeof svc.label, id).toBe('string');
      expect(typeof svc.allowEmptyWorkspace, id).toBe('boolean');
      expect(Array.isArray(svc.allowedConfig), id).toBe(true);
      expect(svc.defaults && typeof svc.defaults, id).toBe('object');
      expect(typeof svc.validate, id).toBe('function');
      expect(typeof svc.assert, id).toBe('function');
      expect(typeof svc.isSecretFieldName, id).toBe('function');
      expect(typeof svc.getCredentialBindingMismatch, id).toBe('function');
      if (svc.scopedMetadata === true) scoped.push(id);
      if (id === 'aliyun-qwen' || id === 'aliyun-cosyvoice') {
        expect(svc.allowEmptyWorkspace, id).toBe(false);
      } else {
        expect(svc.allowEmptyWorkspace, id).toBe(true);
      }
    }
    expect(scoped.slice().sort()).toEqual(SCOPED_EXPECTED.slice().sort());
    const engines = makeService().tts.listOnlineEngines();
    expect(engines.length).toBe(15);
  });

  it('F39: Descriptor 注册失败（非法 Descriptor 或非法 hooks）不留任何部分状态', function () {
    const reg = providersIndex.createOnlineVoiceRegistry();
    const beforeCount = reg.listDescriptors().length;
    const beforeCap = reg.getDescriptorsByCapability('tts:aliyun-qwen.content').map(function (d) { return d.id; });

    const badDescriptor = baseDescriptor({ id: 'synthetic-bad', issuer: 'forbidden' });
    let err1 = null;
    try { reg.registerDescriptor(badDescriptor, { factory: function () { return null; } }); } catch (e) { err1 = e; }
    expect(err1).toBeTruthy();
    expect(reg.listDescriptors().length).toBe(beforeCount);
    expect(reg.hasDescriptor('synthetic-bad')).toBe(false);
    expect(reg.getDescriptorsByCapability('tts:aliyun-qwen.content').map(function (d) { return d.id; })).toEqual(beforeCap);

    const goodDescriptor = baseDescriptor({ id: 'synthetic-hooks-bad' });
    let err2 = null;
    try { reg.registerDescriptor(goodDescriptor, { factory: 'not-a-function' }); } catch (e) { err2 = e; }
    expect(err2 && err2.code).toBe('invalid_provider_hooks');
    expect(reg.hasDescriptor('synthetic-hooks-bad')).toBe(false);
    expect(reg.listDescriptors().length).toBe(beforeCount);
    expect(reg.getDescriptorsByCapability('tts:aliyun-qwen.content').map(function (d) { return d.id; })).toEqual(beforeCap);
    expect(reg.getDescriptorHooks('synthetic-hooks-bad')).toBeNull();
  });

  it('F40: 创建 Registry/Catalog/Service 与列出 15 引擎不依赖网络，也不读取真实凭据', function () {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    global.fetch = function () { fetchCalls++; throw new Error('fetch must not be called'); };
    try {
      const reg = providersIndex.createOnlineVoiceRegistry();
      expect(reg.listDescriptors().length).toBe(15);
      expect(reg.createProviderInstance('openai-gpt', {}).id).toBe('openai-gpt');
      const catalog = onlineCatalog.createOnlineVoiceCatalog();
      expect(catalog.listProviders().length).toBe(16);
      const ctx = makeService();
      const engines = ctx.tts.listOnlineEngines();
      expect(engines.length).toBe(15);
      expect(ctx.backend.calls.length).toBe(0);
    } finally {
      global.fetch = origFetch;
    }
    expect(fetchCalls).toBe(0);
  });
});
