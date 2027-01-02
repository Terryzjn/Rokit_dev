'use strict';

// ROKIT-ONLINE-AI-VOICE-END-TO-END-AVAILABILITY-REPAIR-001
// End-to-end online AI voice availability tests (A-L). All data is mocked in
// isolated temp directories; no real API, API key, OS credential store or TTS.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const credentials = require('../electron/voice/credentials');
const catalog = require('../electron/ai/capability-catalog');

const qwenMod = require('../electron/voice/providers/qwen-tts');
const cosyMod = require('../electron/voice/providers/cosyvoice-tts');
const minimaxMod = require('../electron/voice/providers/minimax-native-tts');
const minimaxCnMod = require('../electron/voice/providers/minimax-native-cn-tts');
const minimaxWsMod = require('../electron/voice/providers/minimax-native-ws-tts');
const doubaoMod = require('../electron/voice/providers/doubao-tts');
const siliconflowMod = require('../electron/voice/providers/siliconflow-tts');
const deepseekMod = require('../electron/voice/providers/deepseek-tts');
const geminiMod = require('../electron/voice/providers/gemini-tts');
const openaiMod = require('../electron/voice/providers/openai-gpt-tts');
const siliconflowGlobalMod = require('../electron/voice/providers/siliconflow-global-tts');
const zhipuGlmMod = require('../electron/voice/providers/zhipu-glm-tts');
const tencentTokenhubMod = require('../electron/voice/providers/tencent-tokenhub-tts');

const MODULES = {
  'aliyun-qwen': qwenMod,
  'aliyun-cosyvoice': cosyMod,
  'minimax-native': minimaxMod,
  'minimax-native-cn': minimaxCnMod,
  'minimax-native-ws': minimaxWsMod,
  'minimax-native-cn-ws': minimaxWsMod,
  'volc-doubao': doubaoMod,
  'siliconflow': siliconflowMod,
  'deepseek': deepseekMod,
  'google-gemini': geminiMod,
  'openai-gpt': openaiMod,
  'siliconflow-global': siliconflowGlobalMod,
  'bigmodel': zhipuGlmMod,
  'tencent-tokenhub': tencentTokenhubMod
};
const PROVIDER_BY_CAP = {
  'tts:aliyun-qwen.content': 'aliyun-qwen',
  'tts:aliyun-cosyvoice.content': 'aliyun-cosyvoice',
  'tts:minimax-native.content': 'minimax-native',
  'tts:minimax-native-cn.content': 'minimax-native-cn',
  'tts:minimax-native-ws.content': 'minimax-native-ws',
  'tts:minimax-native-cn-ws.content': 'minimax-native-cn-ws',
  'tts:volc-doubao.content': 'volc-doubao',
  'tts:siliconflow.content': 'siliconflow',
  'tts:deepseek.content': 'deepseek',
  'tts:google-gemini.content': 'google-gemini',
  'tts:openai-gpt.content': 'openai-gpt',
  'tts:siliconflow-global.content': 'siliconflow-global',
  'tts:bigmodel.content': 'bigmodel',
  'tts:tencent-tokenhub.content': 'tencent-tokenhub'
};
const CAP_BY_PROVIDER = {};
Object.keys(PROVIDER_BY_CAP).forEach(function (k) { CAP_BY_PROVIDER[PROVIDER_BY_CAP[k]] = k; });

const TEST_SECRET = 'sk-test-voice-repair-0123456789abcdef';

function configFor(providerId) {
  const mod = MODULES[providerId];
  let base;
  if (providerId === 'minimax-native-cn-ws') base = Object.assign({}, mod.CN_DEFAULT_CONFIG);
  else base = Object.assign({}, mod.DEFAULT_CONFIG);
  const cap = catalog.getCapability(CAP_BY_PROVIDER[providerId]);
  const region = cap.requirements.regions[0];
  if (region) base.region = region;
  if (cap.requirements.workspaceRequired) base.workspaceId = 'ws-voice-test-001';
  if (providerId === 'aliyun-qwen') base.workspaceId = 'ws-voice-test-001';
  return base;
}

function scopeFor(cap, extra) {
  const allowed = cap.requirements.allowedAccountTypes || [];
  const accountType = allowed.indexOf('payg') >= 0 ? 'payg' : allowed[0];
  const scope = Object.assign({ accountType: accountType, region: cap.requirements.regions[0] || 'global' }, extra || {});
  if (cap.requirements.workspaceRequired) scope.workspaceId = 'ws-voice-test-001';
  return scope;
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
        audioRef: 'aref_fake_voice_repair', storage: 'inline',
        metadata: { mime: 'audio/wav', format: 'wav', sampleRate: 24000, channels: 1, durationMs: 100 }
      };
    },
    readBuffer: function () { return Buffer.from('RIFF-fake-wav', 'utf8'); }
  };
}

function setup(options) {
  const o = options || {};
  const holder = { tts: null };
  const env = createEnv({
    startMs: o.startMs === undefined ? Date.now() : o.startMs,
    onCredentialRefChanged: function (change) {
      if (!holder.tts || !change) return;
      holder.tts.setCredentialRef(change.providerId, change.credentialRef);
    }
  });
  const capture = { calls: [] };
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    catalog: makeFakeCatalog(capture),
    audioStore: makeFakeAudioStore(),
    httpClient: { request: async function () { throw new Error('real network must not be used'); } }
  });
  holder.tts = tts;
  return { env: env, holder: holder, tts: tts, capture: capture, legacyBackend: legacyBackend, legacyCredStore: legacyCredStore };
}

async function createCredFor(env, providerId, overrides) {
  const cap = catalog.getCapability(CAP_BY_PROVIDER[providerId]);
  const o = overrides || {};
  const scope = o.scope || scopeFor(cap);
  const res = await env.service.secretInput({
    action: 'create',
    capabilityId: cap.capabilityId,
    newSecret: o.secret || TEST_SECRET,
    productScopeConfirm: true,
    label: 'tts-' + providerId,
    scope: scope
  });
  return res;
}

function writeRef(s, providerId, ref) {
  const file = path.join(s.env.tmpDir, CONFIG_FILE_NAME);
  let payload;
  try { payload = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_e) { payload = { version: 1, providers: {} }; }
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  if (ref === undefined) delete payload.providers[providerId].credentialRef;
  else payload.providers[providerId].credentialRef = ref;
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
}

describe('ROKIT online AI voice availability repair · backend and metadata', function () {
  let ctx;
  afterEach(function () {
    vi.restoreAllMocks();
    if (ctx) { ctx.env.cleanup(); ctx = null; }
  });

  it('A: all 14 voice-online pilot providers match capability metadata (issuer/product/auth/endpoint)', function () {
    const pilots = catalog.listCapabilities().filter(function (c) { return c.surface === 'voice-online' && c.pilot === true; });
    expect(pilots.length).toBe(14);
    for (const cap of pilots) {
      const providerId = PROVIDER_BY_CAP[cap.capabilityId];
      expect(providerId, cap.capabilityId).toBeTruthy();
      expect(cap.providerId, cap.capabilityId).toBe(providerId);
      const mod = MODULES[providerId];
      const isCnWs = providerId === 'minimax-native-cn-ws';
      expect(isCnWs ? mod.CN_PROVIDER_ID : mod.PROVIDER_ID, providerId).toBe(providerId);
      expect(isCnWs ? mod.CN_ISSUER : mod.ISSUER, providerId).toBe(cap.issuer);
      expect(isCnWs ? mod.CN_API_PRODUCT : mod.API_PRODUCT, providerId).toBe(cap.apiProduct);
      expect(mod.AUTH_SCHEME, providerId).toBe(cap.providerAuthScheme || cap.authScheme);
      expect(mod.AUTH_SCHEME, providerId).toBe(cap.authScheme);
      expect(isCnWs ? mod.CN_ENDPOINT_PROFILE : mod.ENDPOINT_PROFILE, providerId).toEqual(cap.endpointProfile);
    }
  });

  it('B: non-pilot capabilities fail closed; LLM and TTS capabilities stay separate', async function () {
    ctx = setup();
    await ctx.env.service.initialize();

    expect(catalog.getCapability('llm:openai.chat').surface).toBe('llm');
    expect(catalog.getCapability('llm:openai.chat').capabilityId).not.toBe('tts:openai-gpt.content');
    expect(catalog.getCapability('tts:openai-gpt.content').providerId).toBe('openai-gpt');
    expect(catalog.getCapability('tts:openai-gpt.content').apiProduct).toBe('openai-realtime-content-tts');
    expect(catalog.getCapability('tts:openai-gpt.content').endpointProfile.transport).toBe('websocket');

    const nonPilot = ctx.env.service.consumerStatus({ capabilityId: 'tts:minimax-native.clone' });
    expect(nonPilot.blocking).toBe(true);
    expect(nonPilot.reasonCode).toBe('capability_not_pilot');

    const notImpl = ctx.env.service.consumerStatus({ capabilityId: 'tts:minimax-native.design' });
    expect(notImpl.blocking).toBe(true);
    expect(notImpl.reasonCode).toBe('capability_not_implemented');
  });

  it('C: a TTS provider without credential is configured-capable but not available', async function () {
    ctx = setup();
    await ctx.env.service.initialize();
    const saved = await ctx.tts.saveProvider('openai-gpt', { config: configFor('openai-gpt') });
    expect(saved.ok).toBe(true);
    const st = await ctx.tts.getProviderStatus('openai-gpt');
    expect(st.ready).toBe(false);
    expect(st.configured).toBe(false);
    expect(st.reason).toBe('no-api-key');
  });

  it('D: every pilot provider with a valid credential becomes ready through registry resolution', async function () {
    ctx = setup();
    await ctx.env.service.initialize();
    for (const providerId of Object.keys(CAP_BY_PROVIDER)) {
      const saved = await ctx.tts.saveProvider(providerId, { config: configFor(providerId) });
      expect(saved.ok, providerId).toBe(true);
      const created = await createCredFor(ctx.env, providerId);
      expect(created.ok, providerId + ':' + JSON.stringify(created)).toBe(true);
      const st = await ctx.tts.getProviderStatus(providerId);
      expect(st.pilot, providerId).toBe(true);
      expect(st.ready, providerId + ':' + JSON.stringify(st.aiCredential)).toBe(true);
      expect(st.reason, providerId).toBeNull();
      expect(st.aiCredential && st.aiCredential.ok, providerId).toBe(true);
      expect(st.aiCredential.blocking, providerId).toBe(false);
      expect(st.credentialRef, providerId).toEqual({ credentialId: created.credentialId, issuer: catalog.getCapability(CAP_BY_PROVIDER[providerId]).issuer });
    }
  });

  it('E/F: multiple usable providers are all recognized, selectable and isolated from single failure', async function () {
    ctx = setup();
    await ctx.env.service.initialize();
    const ids = ['openai-gpt', 'deepseek', 'siliconflow'];
    const creds = {};
    for (const id of ids) {
      await ctx.tts.saveProvider(id, { config: configFor(id) });
      const c = await createCredFor(ctx.env, id);
      expect(c.ok, id).toBe(true);
      creds[id] = c;
    }
    for (const id of ids) {
      const st = await ctx.tts.getProviderStatus(id);
      expect(st.ready, id).toBe(true);
      expect(st.reason, id).toBeNull();
    }

    // Revoke one provider: it fails closed, others remain ready and callable.
    const rev = await ctx.env.service.revoke({ credentialId: creds['openai-gpt'].credentialId });
    expect(rev.ok).toBe(true);
    const oa = await ctx.tts.getProviderStatus('openai-gpt');
    expect(oa.ready).toBe(false);
    expect(oa.reason).toBe('credential_revoked');
    expect((await ctx.tts.getProviderStatus('deepseek')).ready).toBe(true);
    expect((await ctx.tts.getProviderStatus('siliconflow')).ready).toBe(true);

    const out = await ctx.tts.generateLegacy({ engineId: 'deepseek', payload: { text: 'still works' } });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(ctx.capture.calls.length).toBe(1);
    expect(ctx.capture.calls[0].providerId).toBe('deepseek');

    const bad = await ctx.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'must fail' } });
    expect(bad.ok).toBe(false);
    expect(String(bad.providerCode || '')).toContain('credential_');
    expect(ctx.capture.calls.length).toBe(1);
  });

  it('G: issuer, region and auth-scheme mismatches fail closed before adapter call', async function () {
    ctx = setup();
    await ctx.env.service.initialize();

    // Issuer mismatch: OpenAI credential explicitly referenced by DeepSeek.
    await ctx.tts.saveProvider('deepseek', { config: configFor('deepseek') });
    const openaiCred = await createCredFor(ctx.env, 'openai-gpt');
    expect(openaiCred.ok).toBe(true);
    writeRef(ctx, 'deepseek', { credentialId: openaiCred.credentialId, issuer: 'openai' });
    const badIssuer = await ctx.tts.getProviderStatus('deepseek');
    expect(badIssuer.ready).toBe(false);
    expect(badIssuer.reason).toBe('issuer_mismatch');
    const callIssuer = await ctx.tts.generateLegacy({ engineId: 'deepseek', payload: { text: 'x' } });
    expect(callIssuer.ok).toBe(false);
    expect(callIssuer.providerCode).toBe('issuer_mismatch');

    // Region mismatch: minimax-cn capability with global-scope credential.
    await ctx.tts.saveProvider('minimax-native-cn', { config: configFor('minimax-native-cn') });
    const wrongRegion = insertActiveCredential(ctx.env, {
      issuer: 'minimax-cn', authScheme: 'bearer', secret: TEST_SECRET,
      scope: { region: 'global', workspaceId: null, accountType: 'payg', productScope: ['minimax-t2a-v2-cn'], apiProducts: ['minimax-t2a-v2-cn'] }
    });
    writeRef(ctx, 'minimax-native-cn', { credentialId: wrongRegion.credentialId, issuer: 'minimax-cn' });
    const badRegion = await ctx.tts.getProviderStatus('minimax-native-cn');
    expect(badRegion.ready).toBe(false);
    expect(String(badRegion.reason)).toMatch(/scope|region/i);
    const callRegion = await ctx.tts.generateLegacy({ engineId: 'minimax-native-cn', payload: { text: 'x' } });
    expect(callRegion.ok).toBe(false);
    expect(ctx.capture.calls.length).toBe(0);

    // Auth-scheme mismatch: openai credential explicitly set to x-goog-api-key.
    await ctx.tts.saveProvider('openai-gpt', { config: configFor('openai-gpt') });
    const wrongScheme = insertActiveCredential(ctx.env, {
      issuer: 'openai', authScheme: 'x-goog-api-key', secret: TEST_SECRET,
      scope: { region: 'global', workspaceId: null, accountType: 'payg', productScope: ['openai-realtime-content-tts'], apiProducts: ['openai-realtime-content-tts'] }
    });
    writeRef(ctx, 'openai-gpt', { credentialId: wrongScheme.credentialId, issuer: 'openai' });
    const badScheme = await ctx.tts.getProviderStatus('openai-gpt');
    expect(badScheme.ready).toBe(false);
    expect(badScheme.reason).toBe('auth_scheme_mismatch');
    const callScheme = await ctx.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'x' } });
    expect(callScheme.ok).toBe(false);
    expect(callScheme.providerCode).toBe('auth_scheme_mismatch');
    expect(ctx.capture.calls.length).toBe(0);
  });

  it('H: create, rotate, revoke and delete refresh readiness; delete clears binding', async function () {
    ctx = setup();
    await ctx.env.service.initialize();
    await ctx.tts.saveProvider('openai-gpt', { config: configFor('openai-gpt') });
    expect((await ctx.tts.getProviderStatus('openai-gpt')).reason).toBe('no-api-key');

    const created = await createCredFor(ctx.env, 'openai-gpt');
    expect(created.ok).toBe(true);
    expect((await ctx.tts.getProviderStatus('openai-gpt')).ready).toBe(true);

    const rotated = await ctx.env.service.secretInput({
      action: 'rotate', credentialId: created.credentialId, newSecret: 'sk-test-voice-repair-rotated-9876543210'
    });
    expect(rotated.ok).toBe(true);
    const afterRotate = await ctx.tts.getProviderStatus('openai-gpt');
    expect(afterRotate.ready).toBe(true);
    expect(afterRotate.credentialRef.credentialId).toBe(created.credentialId);

    const removed = await ctx.env.service.delete({ credentialId: created.credentialId, unbindAllConfirmed: true });
    expect(removed.ok, JSON.stringify(removed)).toBe(true);
    expect(ctx.tts.getStoredCredentialRef('openai-gpt').credentialRef).toBeNull();
    const afterDelete = await ctx.tts.getProviderStatus('openai-gpt');
    expect(afterDelete.ready).toBe(false);
    expect(afterDelete.reason).toBe('no-api-key');

    const again = await createCredFor(ctx.env, 'openai-gpt');
    expect(again.ok).toBe(true);
    expect((await ctx.tts.getProviderStatus('openai-gpt')).ready).toBe(true);
  });

  it('I: MiniMax China subscription and region metadata updates refresh status and stay region-isolated', async function () {
    ctx = setup();
    await ctx.env.service.initialize();
    await ctx.tts.saveProvider('minimax-native-cn', { config: configFor('minimax-native-cn') });
    await ctx.tts.saveProvider('minimax-native', { config: configFor('minimax-native') });

    const cn = await createCredFor(ctx.env, 'minimax-native-cn', {
      scope: { region: 'cn', accountType: 'subscription' }
    });
    expect(cn.ok, JSON.stringify(cn)).toBe(true);
    const st = await ctx.tts.getProviderStatus('minimax-native-cn');
    expect(st.ready).toBe(true);
    expect(st.credentialRef.issuer).toBe('minimax-cn');

    // Metadata update payg <-> subscription keeps provider usable.
    const toPayg = ctx.env.service.updateScope({ credentialId: cn.credentialId, scope: { accountType: 'payg' } });
    expect(toPayg.ok).toBe(true);
    expect((await ctx.tts.getProviderStatus('minimax-native-cn')).ready).toBe(true);
    const toSub = ctx.env.service.updateScope({ credentialId: cn.credentialId, scope: { accountType: 'subscription' } });
    expect(toSub.ok).toBe(true);
    expect((await ctx.tts.getProviderStatus('minimax-native-cn')).ready).toBe(true);

    // Same cn credential explicitly referenced by global provider fails issuer isolation.
    writeRef(ctx, 'minimax-native', { credentialId: cn.credentialId, issuer: 'minimax-cn' });
    const globalSt = await ctx.tts.getProviderStatus('minimax-native');
    expect(globalSt.ready).toBe(false);
    expect(globalSt.reason).toBe('issuer_mismatch');
    writeRef(ctx, 'minimax-native', undefined);
    expect((await ctx.tts.getProviderStatus('minimax-native')).reason).toBe('no-api-key');
  });

  it('J: preflight blocks malformed refs, revoked credentials and metadata mismatches without any call', async function () {
    ctx = setup();
    await ctx.env.service.initialize();
    await ctx.tts.saveProvider('openai-gpt', { config: configFor('openai-gpt') });

    writeRef(ctx, 'openai-gpt', { credentialId: '', issuer: 'openai' });
    const malformed = await ctx.tts.getProviderStatus('openai-gpt');
    expect(malformed.ready).toBe(false);
    expect(malformed.reason).toBe('invalid_credential_ref');
    const outMal = await ctx.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'x' } });
    expect(outMal.ok).toBe(false);
    expect(outMal.providerCode).toBe('invalid_credential_ref');

    const created = await createCredFor(ctx.env, 'openai-gpt');
    expect(created.ok).toBe(true);
    expect((await ctx.tts.getProviderStatus('openai-gpt')).ready).toBe(true);
    await ctx.env.service.revoke({ credentialId: created.credentialId });
    const outRev = await ctx.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'x' } });
    expect(outRev.ok).toBe(false);
    expect(String(outRev.providerCode || '')).toContain('credential_');

    // Metadata mismatch: capability metadata disagrees with provider metadata.
    const origGet = catalog.getCapability;
    vi.spyOn(catalog, 'getCapability').mockImplementation(function (id) {
      const cap = origGet.call(catalog, id);
      if (id === 'tts:openai-gpt.content' && cap) {
        return Object.assign({}, cap, { authScheme: 'x-goog-api-key', providerAuthScheme: 'x-goog-api-key' });
      }
      return cap;
    });
    const badMeta = await ctx.tts.getProviderStatus('openai-gpt');
    expect(badMeta.ready).toBe(false);
    expect(badMeta.reason).toBe('provider_metadata_mismatch');
    const outMeta = await ctx.tts.generateLegacy({ engineId: 'openai-gpt', payload: { text: 'x' } });
    expect(outMeta.ok).toBe(false);
    expect(outMeta.providerCode).toBe('provider_metadata_mismatch');
    expect(ctx.capture.calls.length).toBe(0);
  });

  it('K: frontend entry chooses only ready providers and explains unavailable state', function () {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const blocks = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
    let src = '';
    for (const b of blocks) {
      const inner = b.replace(/<\/?script>/g, '');
      if (inner.length > src.length) src = inner;
    }
    function extract(name) {
      const re = new RegExp('(?:^|\\n)[ \\t]*function[ \\t]+' + name + '[ \\t]*\\(');
      const m = src.match(re);
      if (!m) throw new Error('missing ' + name);
      const start = m.index + m[0].indexOf('function');
      const bs = src.indexOf('{', start);
      let d = 0;
      let i = bs;
      for (; i < src.length; i++) {
        const c = src[i];
        if (c === '"' || c === "'" || c === '`') {
          const q = c; i++;
          while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
        } else if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; }
        else if (c === '{') d++;
        else if (c === '}') { d--; if (d === 0) break; }
      }
      return src.slice(start, i + 1);
    }
    const sb = { console: console };
    vm.createContext(sb);
    vm.runInContext(extract('_veOnlineStatusToDetect') + '\n' + extract('_veModeDetectInfo'), sb);

    expect(sb._veOnlineStatusToDetect('openai-gpt', { ready: true, reason: null }).available).toBe(true);
    expect(sb._veOnlineStatusToDetect('openai-gpt', { ready: false, reason: 'no-api-key' }).code).toBe('no-api-key');
    expect(sb._veOnlineStatusToDetect('openai-gpt', { ready: false, reason: 'invalid_credential_ref' }).code).toBe('invalid-credential-ref');
    expect(sb._veOnlineStatusToDetect('openai-gpt', { ready: false, reason: 'capability_not_pilot' }).code).toBe('credential-policy-blocked');
    expect(sb._veOnlineStatusToDetect('openai-gpt', { ready: false, reason: 'scope_mismatch' }).code).toBe('credential-policy-blocked');
    expect(sb._veOnlineStatusToDetect('openai-gpt', { ready: false, reason: 'provider_metadata_mismatch' }).available).toBe(false);

    const engines = [
      { id: 'openai-gpt', kind: 'ONLINE_SERVICE', implemented: true, online: true },
      { id: 'deepseek', kind: 'ONLINE_SERVICE', implemented: true, online: true },
      { id: 'siliconflow', kind: 'ONLINE_SERVICE', implemented: true, online: true }
    ];
    const several = sb._veModeDetectInfo({
      enginesCache: engines,
      onlineDetect: {
        'openai-gpt': { available: true },
        'deepseek': { available: true },
        'siliconflow': { available: false, reason: 'no-api-key' }
      },
      onlineDetectedAt: Date.now(),
      localDetect: {}, localDetectedAt: 0
    });
    expect(several.online.status).toBe('available');
    expect(several.online.selectable).toBe(true);
    expect(several.online.entrySelectable).toBe(true);

    const none = sb._veModeDetectInfo({
      enginesCache: engines,
      onlineDetect: {
        'openai-gpt': { available: false, reason: 'no-api-key' },
        'deepseek': { available: false, reason: 'credential_revoked' },
        'siliconflow': { available: false, reason: 'scope_mismatch' }
      },
      onlineDetectedAt: Date.now(),
      localDetect: {}, localDetectedAt: 0
    });
    expect(none.online.status).toBe('unavailable');
    expect(none.online.selectable).toBe(false);
    expect(none.online.entrySelectable).toBe(true);
    expect(none.online.reason).toBeTruthy();
  });

  it('L: XTTS-v2 stays untouched and main/index wiring refreshes after credential mutations', function () {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');

    // XTTS-v2 local voice remains present and online catalog does not take it over.
    expect(html).toContain('xtts-v2');
    expect(html).toContain('voiceEngineDetectAllLocal');
    expect(catalog.listCapabilities({ surface: 'local' }).length).toBe(0);
    expect(html).toContain('id="aiCredAdoptWorkspace"');
    expect(html).toContain('id="aiCredCreateWorkspace"');
    expect(html).toContain('_aiCredAssignWorkspace');
    expect(html).toContain('_aiCredRefreshOnlineVoice');
    expect((html.match(/_aiCredRefreshOnlineVoice\(\);/g) || []).length).toBeGreaterThanOrEqual(9);
    expect(html).toContain('onlineRedetectPending');
    expect(html).not.toContain('openai-gpt');

    // Main process late-binds AI credentials and reconciles voice refs before window creation.
    expect(main).toContain('aiCredentialsBridge');
    expect(main).toContain('getStoredCredentialRef');
    expect(main).toContain('reconcileVoiceAiCredentialRefs');
    const initIdx = main.indexOf('await aiCredentialService.initialize()');
    const reconcileIdx = main.indexOf('await reconcileVoiceAiCredentialRefs()', initIdx);
    expect(reconcileIdx).toBeGreaterThan(initIdx);
    expect(main.indexOf('createWindow();', initIdx)).toBeGreaterThan(reconcileIdx);
    expect(main).not.toMatch(/aiCredentialService\.(adoptLegacy|secretInput)\(/);
    expect(main).not.toContain('openai-gpt');
  });

  it('M: provider status exposes top-level verification without overstating readiness', async function () {
    ctx = setup();
    await ctx.env.service.initialize();
    await ctx.tts.saveProvider('minimax-native-cn', { config: configFor('minimax-native-cn') });

    const noKey = await ctx.tts.getProviderStatus('minimax-native-cn');
    expect(noKey.ready).toBe(false);
    expect(noKey.verification).toBe('unverified');

    const created = await createCredFor(ctx.env, 'minimax-native-cn');
    expect(created.ok, JSON.stringify(created)).toBe(true);
    const unverified = await ctx.tts.getProviderStatus('minimax-native-cn');
    expect(unverified.ready).toBe(true);
    expect(unverified.verification).toBe('unverified');

    const rec = ctx.env.service.recordVerification({
      credentialId: created.credentialId,
      capabilityId: CAP_BY_PROVIDER['minimax-native-cn'],
      result: 'passed'
    });
    expect(rec.ok, JSON.stringify(rec)).toBe(true);
    const verified = await ctx.tts.getProviderStatus('minimax-native-cn');
    expect(verified.ready).toBe(true);
    expect(verified.verification).toBe('verified');
  });
});
