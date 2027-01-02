'use strict';

// Phase 2C1 MiniMax Speech T2A v2 (HTTP + WebSocket, Global + China)
// credential/capability integration tests.
// Isolated SQLite, in-memory credential backend, mocked HTTP transport, mocked
// WebSocket factory and virtual clock. Never touches real credentials, real
// keytar storage, network or MiniMax APIs.

const fs = require('fs');
const path = require('path');
const catalog = require('../electron/ai/capability-catalog');
const { createEnv, insertActiveCredential } = require('./helpers/ai-credential-fixture');
const credentials = require('../electron/voice/credentials');
const contracts = require('../electron/voice/contracts');
const minimaxNative = require('../electron/voice/providers/minimax-native-tts');
const minimaxNativeCn = require('../electron/voice/providers/minimax-native-cn-tts');
const minimaxNativeWs = require('../electron/voice/providers/minimax-native-ws-tts');
const onlineCatalog = require('../electron/voice/online-catalog');
const { createOnlineTtsService, CONFIG_FILE_NAME } = require('../electron/voice/online-tts-service');
const p2 = require('./helpers/voice-phase2b-fixtures');
const { EventEmitter } = require('events');

const GLOBAL_SECRET = 'sk-test-minimax-global-phase2c1-0123456789abcdef';
const CN_SECRET = 'sk-test-minimax-cn-phase2c1-9876543210fedcba';
const SUB_SECRET = 'sk-cp-mock-minimax-subscription-phase2c1-11223344';
const LEGACY_GLOBAL_KEY = 'mock-legacy-minimax-global-key-0001';
const LEGACY_CN_KEY = 'mock-legacy-minimax-cn-key-0002';
const LEGACY_WS_KEY = 'mock-legacy-minimax-ws-key-0003';
const LEGACY_CN_WS_KEY = 'mock-legacy-minimax-cn-ws-key-0004';

const WS_A = 'ws-minimax-a';
const WS_B = 'ws-minimax-b';

const CAP_G_HTTP = 'tts:minimax-native.content';
const CAP_CN_HTTP = 'tts:minimax-native-cn.content';
const CAP_G_WS = 'tts:minimax-native-ws.content';
const CAP_CN_WS = 'tts:minimax-native-cn-ws.content';

const PROFILE_G_HTTP = 'minimax-global-t2a-v2-http-v1';
const PROFILE_CN_HTTP = 'minimax-cn-t2a-v2-http-v1';
const PROFILE_G_WS = 'minimax-global-t2a-v2-ws-v1';
const PROFILE_CN_WS = 'minimax-cn-t2a-v2-ws-v1';

const PROD_G_HTTP = 'minimax-t2a-v2';
const PROD_CN_HTTP = 'minimax-t2a-v2-cn';
const PROD_G_WS = 'minimax-t2a-v2-ws';
const PROD_CN_WS = 'minimax-t2a-v2-ws-cn';

function globalHttpConfig(overrides) {
  return Object.assign({
    region: 'global',
    workspaceId: '',
    modelId: 'speech-2.8-hd',
    voiceId: 'male-qn-qingse',
    format: 'mp3',
    sampleRate: 32000
  }, overrides || {});
}

function cnHttpConfig(overrides) {
  return globalHttpConfig(Object.assign({ region: 'cn' }, overrides || {}));
}

function globalWsConfig(overrides) {
  return globalHttpConfig(overrides);
}

function cnWsConfig(overrides) {
  return cnHttpConfig(overrides);
}

function httpJson(payload, statusCode) {
  return {
    statusCode: statusCode || 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(payload), 'utf8'),
    url: 'https://mock.invalid/',
    attempts: 1
  };
}

function miniMaxSuccess(overrides) {
  const o = overrides || {};
  const audio = o.audio || p2.makeMp3(o.frames || 10, o.marker || 3);
  return {
    data: { audio: o.audioText !== undefined ? o.audioText : audio.toString('hex'), status: 2 },
    extra_info: {
      audio_length: 420,
      audio_size: audio.length,
      audio_sample_rate: 32000,
      audio_channels: 1
    },
    trace_id: o.traceId || 'trace-http-mock-1',
    base_resp: { status_code: 0, status_msg: 'success' }
  };
}

function makeMockHttp(state) {
  const st = state || {};
  st.calls = st.calls || [];
  return {
    calls: st.calls,
    request: async function (opts) {
      st.calls.push(opts);
      if (typeof st.onRequest === 'function') await st.onRequest(opts);
      if (st.hang) return new Promise(function () { /* hang until timeout aborts */ });
      if (st.nextError) throw st.nextError;
      if (st.nextPanels && st.nextPanels.length) {
        const p = st.nextPanels.shift();
        if (p && p.hang) return new Promise(function () {});
        return p && p.response ? p.response : httpJson(miniMaxSuccess());
      }
      if (st.next && st.next.response) return st.next.response;
      if (st.next && st.next.hang) return new Promise(function () {});
      return httpJson(miniMaxSuccess());
    },
    downloadAudio: async function () {
      throw new Error('Phase 2C1 tests do not expect a download');
    }
  };
}

function splitAudioFrames() {
  const full = p2.makeMp3(10, 4);
  return [full.slice(0, 417 * 5), full.slice(417 * 5)];
}

function makeMockWsFactory(options) {
  const o = options || {};
  const requests = [];
  const connections = [];
  function factory(req) {
    const r = req || {};
    requests.push({
      url: r.url,
      headers: Object.assign({}, r.headers || {}),
      timeoutMs: r.timeoutMs,
      signal: r.signal || null
    });
    const index = requests.length - 1;
    const conn = new EventEmitter();
    conn.index = index;
    conn.sent = [];
    conn.closeCalls = [];
    conn.readyState = 'connecting';
    conn.send = function (text) {
      const ev = JSON.parse(String(text));
      conn.sent.push(ev);
      if (typeof o.onSend === 'function') o.onSend(ev, conn, index);
    };
    conn.close = function (code, reason) {
      conn.closeCalls.push({ code: code, reason: reason });
      conn.readyState = 'closed';
    };
    conn.open = function () {
      if (conn.readyState !== 'connecting') return;
      conn.readyState = 'open';
      conn.emit('open');
    };
    conn.receive = function (event) {
      conn.emit('message', typeof event === 'string' ? event : JSON.stringify(event), false);
    };
    conn.serverClose = function (code, reason) {
      conn.readyState = 'closed';
      conn.emit('close', code, reason);
    };
    connections.push(conn);
    if (o.autoOpen !== false) {
      queueMicrotask(function () {
        conn.open();
        if (o.autoConnectedEvent !== false) {
          queueMicrotask(function () {
            if (conn.readyState === 'open') {
              conn.receive({
                event: 'connected_success',
                session_id: 'sess-mock-' + index,
                trace_id: 'trace-ws-mock-1'
              });
            }
          });
        }
      });
    }
    return conn;
  }
  factory.requests = requests;
  factory.connections = connections;
  return factory;
}

function makeMiniMaxWsFactory(options) {
  const o = options || {};
  const frames = o.frames || splitAudioFrames();
  const factory = makeMockWsFactory({
    autoOpen: o.autoOpen,
    autoConnectedEvent: o.autoConnectedEvent,
    onSend: function (ev, conn, index) {
      const behavior = factory.nextBehavior;
      if (behavior && behavior.override) {
        if (typeof behavior.onSend === 'function') {
          const skip = behavior.onSend(ev, conn, index);
          if (skip !== false) return;
        } else {
          return;
        }
      }
      if (ev.event === 'task_start') {
        queueMicrotask(function () {
          conn.receive({ event: 'task_started', trace_id: 'trace-ws-mock-1', session_id: 'sess-mock-' + index });
        });
        return;
      }
      if (ev.event === 'task_continue') {
        queueMicrotask(function () {
          let bytes = 0;
          for (let i = 0; i < frames.length; i++) bytes += frames[i].length;
          frames.forEach(function (chunk, i) {
            const msg = {
              data: { audio: chunk.toString('hex') },
              trace_id: 'trace-ws-mock-1',
              session_id: 'sess-mock-' + index,
              extra_info: { audio_length: 420, audio_size: bytes }
            };
            if (i === frames.length - 1) msg.is_final = true;
            conn.receive(msg);
          });
        });
        return;
      }
      if (ev.event === 'task_finish') {
        queueMicrotask(function () {
          conn.receive({ event: 'task_finished', trace_id: 'trace-ws-mock-1' });
        });
      }
    }
  });
  factory.nextBehavior = null;
  return factory;
}

function makeTts(env, options) {
  const o = options || {};
  const legacyBackend = credentials.createMemoryBackend();
  const legacyCredStore = credentials.createVoiceCredentialStore({ backend: legacyBackend });
  const http = o.http || makeMockHttp({});
  const ws = o.ws || makeMiniMaxWsFactory({});
  const tts = createOnlineTtsService({
    userDataDir: env.tmpDir,
    credentialStore: legacyCredStore,
    aiCredentials: env.service,
    httpClient: http,
    webSocketFactory: ws,
    timeoutMs: o.timeoutMs
  });
  return { tts: tts, legacyBackend: legacyBackend, legacyCredStore: legacyCredStore, http: http, ws: ws };
}

function readTtsConfig(env) {
  return JSON.parse(fs.readFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), 'utf8'));
}

function writeTtsCredentialRef(env, providerId, value) {
  const payload = readTtsConfig(env);
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  payload.providers[providerId].credentialRef = value;
  fs.writeFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), JSON.stringify(payload, null, 2), 'utf8');
}

function readTtsConfigRaw(env) {
  try {
    return fs.readFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), 'utf8');
  } catch (_e) {
    return '';
  }
}

function writeTtsBinding(env, providerId, region, workspaceId) {
  const payload = readTtsConfig(env);
  if (!payload.providers) payload.providers = {};
  if (!payload.providers[providerId]) payload.providers[providerId] = {};
  payload.providers[providerId].credentialBinding = {
    workspaceId: workspaceId || '',
    region: region,
    updatedAt: new Date(0).toISOString()
  };
  fs.writeFileSync(path.join(env.tmpDir, CONFIG_FILE_NAME), JSON.stringify(payload, null, 2), 'utf8');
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

async function waitFor(fn, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < (timeoutMs || 1500)) {
    if (fn()) return true;
    await new Promise(function (r) { setTimeout(r, 5); });
  }
  return false;
}

const CTX = {
  gHttp: { region: 'global', endpointProfileId: PROFILE_G_HTTP, endpointHost: 'api.minimax.io' },
  cnHttp: { region: 'cn', endpointProfileId: PROFILE_CN_HTTP, endpointHost: 'api.minimax.cn' },
  gWs: { region: 'global', endpointProfileId: PROFILE_G_WS, endpointHost: 'api.minimax.io' },
  cnWs: { region: 'cn', endpointProfileId: PROFILE_CN_WS, endpointHost: 'api.minimax.cn' },
  gHttpUsWest: { region: 'us-west', endpointProfileId: PROFILE_G_HTTP, endpointHost: 'api-uw.minimax.io' },
  cnHttpNorth: { region: 'cn-north', endpointProfileId: PROFILE_CN_HTTP, endpointHost: 'api-bj.minimaxi.com' }
};

describe('Phase 2C1 MiniMax · A Catalog, endpoint profiles and isolation metadata', function () {
  it('models isolated Global/China HTTP/WS content capabilities, endpoint profiles and non-pilot voice capabilities', function () {
    expect(catalog.assertCatalogIntegrity()).toEqual({ ok: true, issues: [] });
    const pilotIds = catalog.listCapabilities({ pilotOnly: true }).map(function (c) { return c.capabilityId; }).sort();
    expect(pilotIds).toEqual([
      'llm:deepseek.chat', 'llm:gemini.chat', 'llm:openai.chat', 'llm:siliconflow.chat', 'llm:volcengine.chat',
      'tts:aliyun-cosyvoice.content', 'tts:aliyun-qwen.content',
      'tts:bigmodel.content', 'tts:deepseek.content', 'tts:google-gemini.content',
      'tts:minimax-native-cn-ws.content', 'tts:minimax-native-cn.content',
      'tts:minimax-native-ws.content', 'tts:minimax-native.content',
      'tts:openai-gpt.content', 'tts:siliconflow-global.content', 'tts:siliconflow.content',
      'tts:tencent-tokenhub.content', 'tts:volc-doubao.content'
    ]);

    const cases = [
      [CAP_G_HTTP, 'minimax-global', PROD_G_HTTP, 'bearer', PROFILE_G_HTTP, ['global', 'us-west'], ['api.minimax.io', 'api-uw.minimax.io'], 'http', 'https', '/v1/t2a_v2', ['http']],
      [CAP_CN_HTTP, 'minimax-cn', PROD_CN_HTTP, 'bearer', PROFILE_CN_HTTP, ['cn', 'cn-north'], ['api.minimax.cn', 'api-bj.minimaxi.com'], 'http', 'https', '/v1/t2a_v2', ['http']],
      [CAP_G_WS, 'minimax-global', PROD_G_WS, 'bearer', PROFILE_G_WS, ['global', 'us-west'], ['api.minimax.io', 'api-uw.minimax.io'], 'websocket', 'wss', '/ws/v1/t2a_v2', []],
      [CAP_CN_WS, 'minimax-cn', PROD_CN_WS, 'bearer', PROFILE_CN_WS, ['cn', 'cn-north'], ['api.minimax.cn', 'api-bj.minimaxi.com'], 'websocket', 'wss', '/ws/v1/t2a_v2', []]
    ];
    for (const c of cases) {
      const cap = catalog.getCapability(c[0]);
      expect(cap, c[0]).toBeTruthy();
      expect(cap).toMatchObject({
        issuer: c[1],
        apiProduct: c[2],
        authAdapter: 'bearer',
        authScheme: c[3],
        implementationStatus: 'implemented',
        pilot: true,
        reusable: true,
        surface: 'voice-online'
      });
      expect(cap.requirements.regions).toEqual(c[5]);
      expect(cap.requirements.endpointHosts).toEqual(c[6]);
      expect(cap.requirements.allowedAccountTypes).toEqual(['payg', 'subscription']);
      expect(cap.requirements.groupIdRequired).toBe(false);
      expect(cap.requirements.groupIdScopeField).toBe('workspaceId');
      expect(cap.requirements.groupIdAppliesTo).toEqual(c[10]);
      expect(cap.requirements.workspaceRequired).toBe(false);
      expect(cap.endpointProfile).toMatchObject({
        profileId: c[4],
        protocol: c[8],
        transport: c[7],
        path: c[9],
        regionScoped: true,
        workspaceScoped: false,
        groupIdRequired: false,
        confirmed: true
      });
      expect(cap.endpointProfile.hostByRegion).toEqual({ [c[5][0]]: c[6][0], [c[5][1]]: c[6][1] });
      expect(cap).toBeTruthy();
    }
    expect(catalog.listApiProductsForIssuer('minimax-global')).toEqual(expect.arrayContaining([
      PROD_G_HTTP, PROD_G_WS, 'minimax-t2a-v2-bidi', 'minimax-voice-clone', 'minimax-voice-design', 'minimax-voice-management'
    ]));
    expect(catalog.listApiProductsForIssuer('minimax-cn')).toEqual(expect.arrayContaining([
      PROD_CN_HTTP, PROD_CN_WS, 'minimax-t2a-v2-bidi-cn', 'minimax-voice-clone-cn', 'minimax-voice-design-cn', 'minimax-voice-management-cn'
    ]));

    // Global clone stays an existing non-pilot capability; all other voice
    // clone/design/management and Bidi entries are not implemented and not pilot.
    const gClone = catalog.getCapability('tts:minimax-native.clone');
    expect(gClone.pilot).toBe(false);
    expect(gClone.implementationStatus).toBe('implemented');
    for (const id of [
      'tts:minimax-native.design', 'tts:minimax-native.management',
      'tts:minimax-native-cn.clone', 'tts:minimax-native-cn.design', 'tts:minimax-native-cn.management',
      'tts:minimax-native-ws.bidi', 'tts:minimax-native-cn-ws.bidi'
    ]) {
      const cap = catalog.getCapability(id);
      expect(cap, id).toBeTruthy();
      expect(cap.implementationStatus, id).toBe('not_implemented');
      expect(cap.pilot, id).toBe(false);
      expect(cap.reusable, id).toBe(false);
    }
  });

  it('exposes MiniMax engine transport/streaming metadata without inferred voice capabilities and leaves out-of-scope providers unchanged', async function () {
    const env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    try {
      const engines = made.tts.listOnlineEngines();
      const byId = {};
      engines.forEach(function (e) { byId[e.id] = e; });

      const gHttp = byId['minimax-native'];
      const cnHttp = byId['minimax-native-cn'];
      const gWs = byId['minimax-native-ws'];
      const cnWs = byId['minimax-native-cn-ws'];
      expect(gHttp).toMatchObject({ issuer: 'minimax-global', apiProduct: PROD_G_HTTP, authScheme: 'bearer', transport: 'http-whole-response' });
      expect(gHttp.endpointProfile.profileId).toBe(PROFILE_G_HTTP);
      expect(cnHttp).toMatchObject({ issuer: 'minimax-cn', apiProduct: PROD_CN_HTTP, authScheme: 'bearer', transport: 'http-whole-response' });
      expect(cnHttp.endpointProfile.profileId).toBe(PROFILE_CN_HTTP);
      expect(cnHttp.capabilities.streaming).toBe('none');
      expect(cnHttp.voiceClone).toBe(false);
      expect(cnHttp.voiceDesign).toBe(false);
      expect(cnHttp.voiceManagement).toBe(false);
      expect(gWs).toMatchObject({ issuer: 'minimax-global', apiProduct: PROD_G_WS, authScheme: 'bearer', transport: 'websocket', streaming: 'ws' });
      expect(gWs.endpointProfile.profileId).toBe(PROFILE_G_WS);
      expect(gWs.capabilities.streaming).toBe('ws');
      expect(gWs.voiceClone).toBe(false);
      expect(gWs.voiceDesign).toBe(false);
      expect(gWs.voiceManagement).toBe(false);
      expect(cnWs).toMatchObject({ issuer: 'minimax-cn', apiProduct: PROD_CN_WS, authScheme: 'bearer', transport: 'websocket', streaming: 'ws' });
      expect(cnWs.endpointProfile.profileId).toBe(PROFILE_CN_WS);
      expect(cnWs.capabilities.streaming).toBe('ws');
      expect(cnWs.voiceClone).toBe(false);
      expect(cnWs.voiceDesign).toBe(false);
      expect(cnWs.voiceManagement).toBe(false);
      expect(Boolean(gHttp.voiceDesign)).toBe(false);
      expect(Boolean(gHttp.voiceManagement)).toBe(false);
      expect(minimaxNative.CAPABILITIES.streaming).toBe('none');
      expect(minimaxNativeCn.CAPABILITIES.streaming).toBe('none');
      expect(minimaxNativeWs.CAPABILITIES.streaming).toBe('ws');

      // Out-of-scope providers remain present/non-pilot; volc-doubao is a
      // Phase 2C2 pilot but must remain present in the catalog.
      expect(catalog.getCapability('tts:aliyun-minimax.content').pilot).toBe(false);
      expect(catalog.getCapability('tts:volc-doubao.content').pilot).toBe(true);
      const provCatalog = onlineCatalog.createOnlineVoiceCatalog();
      const providerIds = provCatalog.listProviders().map(function (p) { return p.id; });
      expect(providerIds).toEqual(expect.arrayContaining([
        'local-xtts', 'aliyun-minimax', 'volc-doubao', 'aliyun-qwen', 'aliyun-cosyvoice',
        'minimax-native', 'minimax-native-cn', 'minimax-native-ws', 'minimax-native-cn-ws'
      ]));
      expect(providerIds.length).toBe(16);
    } finally {
      env.cleanup();
    }
  });
});

describe('Phase 2C1 MiniMax · B China/Global isolation, GroupId rules and key types', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('isolates Global and China issuers, hosts, regions and wrong-context resolution', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig() });
    await made.tts.saveProvider('minimax-native-cn', { config: cnHttpConfig() });

    const g = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(g.ok).toBe(true);
    const cn = await createCred(env, {
      capabilityId: CAP_CN_HTTP, secret: CN_SECRET,
      scope: { region: 'cn', accountType: 'payg' }
    });
    expect(cn.ok).toBe(true);
    const gRef = { credentialId: g.credentialId, issuer: 'minimax-global' };
    const cnRef = { credentialId: cn.credentialId, issuer: 'minimax-cn' };

    // Cross-issuer binding / creation fails closed.
    const wrongBind = env.service.bind({ capabilityId: CAP_CN_HTTP, credentialRef: gRef });
    expect(wrongBind.ok).toBe(false);
    expect(wrongBind.reasonCode).toBe('issuer_mismatch');
    const wrongCreate = await createCred(env, {
      capabilityId: CAP_CN_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(wrongCreate.ok).toBe(false);
    expect(wrongCreate.reasonCode).toBe('scope_mismatch');

    // Wrong region / wrong host / wrong endpoint profile fail in policy before lease/secret read.
    const wrongRegion = env.service.preview({
      capabilityId: CAP_G_HTTP, credentialRef: gRef,
      context: Object.assign({}, CTX.gHttp, { region: 'us-west', endpointHost: 'api-uw.minimax.io' })
    });
    expect(wrongRegion.ok).toBe(false);
    expect(wrongRegion.reasonCode).toBe('scope_mismatch');
    expect(wrongRegion.scopeDetail.field).toBe('region');
    const wrongHost = env.service.preview({
      capabilityId: CAP_G_HTTP, credentialRef: gRef,
      context: Object.assign({}, CTX.gHttp, { endpointHost: 'api.minimax.cn' })
    });
    expect(wrongHost.ok).toBe(false);
    expect(wrongHost.reasonCode).toBe('scope_mismatch');
    expect(wrongHost.scopeDetail.field).toBe('endpoint_host');
    const wrongProfile = env.service.preview({
      capabilityId: CAP_G_HTTP, credentialRef: gRef,
      context: Object.assign({}, CTX.gHttp, { endpointProfileId: PROFILE_CN_HTTP })
    });
    expect(wrongProfile.ok).toBe(false);
    expect(wrongProfile.reasonCode).toBe('scope_mismatch');
    expect(wrongProfile.scopeDetail.field).toBe('endpoint_profile');
    const okPreviewG = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: gRef, context: CTX.gHttp });
    expect(okPreviewG.ok).toBe(true);
    const okPreviewCn = env.service.preview({ capabilityId: CAP_CN_HTTP, credentialRef: cnRef, context: CTX.cnHttp });
    expect(okPreviewCn.ok).toBe(true);

    // Global HTTP success.
    expect(made.tts.setCredentialRef('minimax-native', gRef).ok).toBe(true);
    const outG = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'global http' } });
    expect(outG.ok).toBe(true);
    expect(made.http.calls.length).toBe(1);
    expect(made.http.calls[0].url).toBe('https://api.minimax.io/v1/t2a_v2');
    expect(made.http.calls[0].headers.Authorization).toBe('Bearer ' + GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(g.credentialId, env.clock.iso()).length).toBe(0);

    // China HTTP success.
    expect(made.tts.setCredentialRef('minimax-native-cn', cnRef).ok).toBe(true);
    const outCn = await made.tts.generateLegacy({ engineId: 'minimax-native-cn', payload: { text: 'cn http' } });
    expect(outCn.ok).toBe(true);
    expect(made.http.calls.length).toBe(2);
    expect(made.http.calls[1].url).toBe('https://api.minimax.cn/v1/t2a_v2');
    expect(made.http.calls[1].headers.Authorization).toBe('Bearer ' + CN_SECRET);
    expect(env.leaseManager.listValidLeases(cn.credentialId, env.clock.iso()).length).toBe(0);

    // Wrong provider config region fails closed and never falls back.
    const callsBefore = made.http.calls.length;
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig({ region: 'us-west' }) });
    const wrongRegionStatus = await made.tts.getProviderStatus('minimax-native');
    expect(wrongRegionStatus.ready).toBe(false);
    expect(wrongRegionStatus.reason).toBe('scope_mismatch');
    const deniedRegion = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'wrong region' } });
    expect(deniedRegion.ok).toBe(false);
    expect(deniedRegion.providerCode).toBe('scope_mismatch');
    expect(made.http.calls.length).toBe(callsBefore);

    // Alternate official hosts: US West (Global) and North China (China).
    const uw = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'us-west', accountType: 'payg' }
    });
    expect(uw.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native', { credentialId: uw.credentialId, issuer: 'minimax-global' }).ok).toBe(true);
    const outUw = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'us west' } });
    expect(outUw.ok).toBe(true);
    expect(made.http.calls[made.http.calls.length - 1].url).toBe('https://api-uw.minimax.io/v1/t2a_v2');
    expect(env.leaseManager.listValidLeases(uw.credentialId, env.clock.iso()).length).toBe(0);
    const usWestPreview = env.service.preview({
      capabilityId: CAP_G_HTTP,
      credentialRef: { credentialId: uw.credentialId, issuer: 'minimax-global' },
      context: CTX.gHttpUsWest
    });
    expect(usWestPreview.ok).toBe(true);

    const north = await createCred(env, {
      capabilityId: CAP_CN_HTTP, secret: CN_SECRET,
      scope: { region: 'cn-north', accountType: 'payg' }
    });
    expect(north.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native-cn', { credentialId: north.credentialId, issuer: 'minimax-cn' }).ok).toBe(true);
    await made.tts.saveProvider('minimax-native-cn', { config: cnHttpConfig({ region: 'cn-north' }) });
    const outNorth = await made.tts.generateLegacy({ engineId: 'minimax-native-cn', payload: { text: 'north china' } });
    expect(outNorth.ok).toBe(true);
    expect(made.http.calls[made.http.calls.length - 1].url).toBe('https://api-bj.minimaxi.com/v1/t2a_v2');
    expect(env.leaseManager.listValidLeases(north.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('enforces GroupId rules per interface: optional matching HTTP query, rejected on mismatches and never on WebSocket', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig() });

    const withWs = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(withWs.ok).toBe(true);
    const ref = { credentialId: withWs.credentialId, issuer: 'minimax-global' };

    const okCtx = Object.assign({ workspaceId: WS_A }, CTX.gHttp);
    const okPreview = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: ref, context: okCtx });
    expect(okPreview.ok).toBe(true);
    const wrongWs = env.service.preview({
      capabilityId: CAP_G_HTTP, credentialRef: ref,
      context: Object.assign({ workspaceId: WS_B }, CTX.gHttp)
    });
    expect(wrongWs.ok).toBe(false);
    expect(wrongWs.reasonCode).toBe('scope_mismatch');
    expect(wrongWs.scopeDetail.field).toBe('workspace');

    expect(made.tts.setCredentialRef('minimax-native', ref).ok).toBe(true);
    // Config declares a different workspace than credential scope: fail closed.
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig({ workspaceId: WS_B }) });
    const mismatch = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'ws mismatch' } });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.providerCode).toBe('scope_mismatch');
    expect(made.http.calls.length).toBe(0);
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig({ workspaceId: '' }) });
    const emptyCtx = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'no declared workspace' } });
    expect(emptyCtx.ok).toBe(false);
    expect(emptyCtx.providerCode).toBe('scope_mismatch');
    expect(made.http.calls.length).toBe(0);

    // Matching explicit legacy workspace appends ?GroupId on HTTP only.
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig({ workspaceId: WS_A }) });
    const out = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'http group id' } });
    expect(out.ok).toBe(true);
    expect(made.http.calls.length).toBe(1);
    expect(made.http.calls[0].url).toBe('https://api.minimax.io/v1/t2a_v2?GroupId=' + WS_A);
    expect(JSON.stringify(made.http.calls[0].headers)).not.toContain('GroupId');
    expect(env.leaseManager.listValidLeases(withWs.credentialId, env.clock.iso()).length).toBe(0);

    // Credential without workspace + config with workspace fails closed.
    const noWs = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(noWs.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native', { credentialId: noWs.credentialId, issuer: 'minimax-global' }).ok).toBe(true);
    const undeclared = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'undeclared' } });
    expect(undeclared.ok).toBe(false);
    expect(undeclared.providerCode).toBe('scope_mismatch');
    expect(made.http.calls.length).toBe(1);

    // WebSocket never accepts GroupId/workspace, in policy or config.
    const wsWithWorkspace = await createCred(env, {
      capabilityId: CAP_G_WS, secret: GLOBAL_SECRET,
      scope: { region: 'global', workspaceId: WS_A, accountType: 'payg' }
    });
    expect(wsWithWorkspace.ok).toBe(false);
    expect(wsWithWorkspace.reasonCode).toBe('scope_mismatch');
    const wsSave = await made.tts.saveProvider('minimax-native-ws', { config: globalWsConfig({ workspaceId: WS_A }) });
    expect(wsSave.ok).toBe(false);
    expect((wsSave.errors || []).some(function (e) { return e.field === 'workspaceId'; })).toBe(true);
    let endpointError = null;
    try {
      minimaxNativeWs.buildMinimaxNativeWsEndpoint({ region: 'global', workspaceId: WS_A });
    } catch (e) { endpointError = e; }
    expect(endpointError && endpointError.providerCode).toBe('invalid-workspace-id');
    const wsOkCred = await createCred(env, {
      capabilityId: CAP_G_WS, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(wsOkCred.ok).toBe(true);
    const wsSaved = await made.tts.saveProvider('minimax-native-ws', { config: globalWsConfig() });
    expect(wsSaved.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native-ws', { credentialId: wsOkCred.credentialId, issuer: 'minimax-global' }).ok).toBe(true);
    const wsOut = await made.tts.generateLegacy({ engineId: 'minimax-native-ws', payload: { text: 'ws no group' } });
    expect(wsOut.ok).toBe(true);
    const wsReq = made.ws.requests[made.ws.requests.length - 1];
    expect(wsReq.url).toBe('wss://api.minimax.io/ws/v1/t2a_v2');
    expect(wsReq.url).not.toContain('GroupId');
    expect(JSON.stringify(made.ws.connections[made.ws.connections.length - 1].sent)).not.toContain('GroupId');
    expect(JSON.stringify(made.ws.connections[made.ws.connections.length - 1].sent)).not.toContain('workspace');
    expect(env.leaseManager.listValidLeases(wsOkCred.credentialId, env.clock.iso()).length).toBe(0);

    // China HTTP also supports the optional explicitly declared legacy GroupId.
    const cnWsCred = await createCred(env, {
      capabilityId: CAP_CN_HTTP, secret: CN_SECRET,
      scope: { region: 'cn', workspaceId: WS_B, accountType: 'payg' }
    });
    expect(cnWsCred.ok).toBe(true);
    await made.tts.saveProvider('minimax-native-cn', { config: cnHttpConfig({ workspaceId: WS_B }) });
    expect(made.tts.setCredentialRef('minimax-native-cn', { credentialId: cnWsCred.credentialId, issuer: 'minimax-cn' }).ok).toBe(true);
    const cnOut = await made.tts.generateLegacy({ engineId: 'minimax-native-cn', payload: { text: 'cn group' } });
    expect(cnOut.ok).toBe(true);
    expect(made.http.calls[made.http.calls.length - 1].url).toBe('https://api.minimax.cn/v1/t2a_v2?GroupId=' + WS_B);
  });

  it('requires an explicit payg/subscription account type and rejects unknown or unsupported account types', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig() });

    const payg = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(payg.ok).toBe(true);
    const sub = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: SUB_SECRET,
      scope: { region: 'global', accountType: 'subscription' }
    });
    expect(sub.ok).toBe(true);
    const subRef = { credentialId: sub.credentialId, issuer: 'minimax-global' };
    const subPreview = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: subRef, context: CTX.gHttp });
    expect(subPreview.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native', subRef).ok).toBe(true);
    const subOut = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'subscription key' } });
    expect(subOut.ok).toBe(true);
    expect(made.http.calls[0].headers.Authorization).toBe('Bearer ' + SUB_SECRET);
    expect(env.leaseManager.listValidLeases(sub.credentialId, env.clock.iso()).length).toBe(0);

    const enterprise = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'enterprise' }
    });
    expect(enterprise.ok).toBe(false);
    expect(enterprise.reasonCode).toBe('scope_mismatch');
    expect(enterprise.scopeDetail && enterprise.scopeDetail.field).toBe('account_type');

    // Creating a credential with an unknown account type fails closed.
    const unknownCreate = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'unknown' }
    });
    expect(unknownCreate.ok).toBe(false);
    expect(unknownCreate.reasonCode).toBe('account_type_unconfirmed');

    // An unknown-account credential inserted directly must also fail closed
    // at policy preview and generation time.
    const unknown = insertActiveCredential(env, {
      issuer: 'minimax-global',
      scope: {
        region: 'global', workspaceId: null, accountType: 'unknown',
        productScope: [PROD_G_HTTP], apiProducts: [PROD_G_HTTP]
      },
      secret: GLOBAL_SECRET
    });
    const unknownRef = { credentialId: unknown.credentialId, issuer: 'minimax-global' };
    const unknownPreview = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: unknownRef, context: CTX.gHttp });
    expect(unknownPreview.ok).toBe(false);
    expect(unknownPreview.reasonCode).toBe('account_type_unconfirmed');
    expect(unknownPreview.scopeDetail && unknownPreview.scopeDetail.field).toBe('account_type');
    const callsBefore = made.http.calls.length;
    expect(made.tts.setCredentialRef('minimax-native', unknownRef).ok).toBe(true);
    const unknownOut = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'unknown type' } });
    expect(unknownOut.ok).toBe(false);
    expect(unknownOut.providerCode).toBe('account_type_unconfirmed');
    expect(made.http.calls.length).toBe(callsBefore);
    expect(env.leaseManager.listValidLeases(unknown.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('requires explicit binding and product-scope confirmation for cross-capability reuse and never shares across China/Global', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig() });
    await made.tts.saveProvider('minimax-native-ws', { config: globalWsConfig() });

    // Credential scoped to HTTP product only cannot be bound to WebSocket even
    // when the caller explicitly confirms both products.
    const onlyHttp = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      productScopeConfirm: [PROD_G_HTTP],
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(onlyHttp.ok).toBe(true);
    const onlyRef = { credentialId: onlyHttp.credentialId, issuer: 'minimax-global' };
    expect(env.registry.listBindings({ credentialId: onlyHttp.credentialId }).map(function (b) { return b.capabilityId; }))
      .toEqual([CAP_G_HTTP]);
    const noConfirm = env.service.bind({ capabilityId: CAP_G_WS, credentialRef: onlyRef });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.reasonCode).toBe('product_scope_unconfirmed');
    const wrongProduct = env.service.bind({
      capabilityId: CAP_G_WS, credentialRef: onlyRef,
      productScopeConfirm: [PROD_G_HTTP, PROD_G_WS]
    });
    expect(wrongProduct.ok).toBe(false);
    expect(wrongProduct.reasonCode).toBe('scope_mismatch');
    expect(wrongProduct.scopeDetail && wrongProduct.scopeDetail.field).toBe('api_product');
    const wsPreviewOnly = env.service.preview({ capabilityId: CAP_G_WS, credentialRef: onlyRef, context: CTX.gWs });
    expect(wsPreviewOnly.ok).toBe(false);
    expect(wsPreviewOnly.reasonCode).toBe('scope_mismatch');

    // Both products explicitly confirmed on the credential still require an
    // explicit per-capability confirmation when binding the second capability.
    const both = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      productScopeConfirm: [PROD_G_HTTP, PROD_G_WS],
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(both.ok).toBe(true);
    const bothRef = { credentialId: both.credentialId, issuer: 'minimax-global' };
    const bindNoConfirm = env.service.bind({ capabilityId: CAP_G_WS, credentialRef: bothRef });
    expect(bindNoConfirm.ok).toBe(false);
    expect(bindNoConfirm.reasonCode).toBe('product_scope_unconfirmed');
    const bindOneProduct = env.service.bind({
      capabilityId: CAP_G_WS, credentialRef: bothRef,
      productScopeConfirm: [PROD_G_HTTP]
    });
    expect(bindOneProduct.ok).toBe(false);
    expect(bindOneProduct.reasonCode).toBe('product_scope_unconfirmed');
    const bindExplicit = env.service.bind({
      capabilityId: CAP_G_WS, credentialRef: bothRef,
      productScopeConfirm: [PROD_G_HTTP, PROD_G_WS]
    });
    expect(bindExplicit.ok).toBe(true);
    const wsPreview = env.service.preview({ capabilityId: CAP_G_WS, credentialRef: bothRef, context: CTX.gWs });
    expect(wsPreview.ok).toBe(true);

    // Cross-region/issuer reuse is rejected.
    const cnBind = env.service.bind({ capabilityId: CAP_CN_WS, credentialRef: bothRef });
    expect(cnBind.ok).toBe(false);
    expect(cnBind.reasonCode).toBe('issuer_mismatch');
    const cnPreview = env.service.preview({ capabilityId: CAP_CN_HTTP, credentialRef: bothRef, context: CTX.cnHttp });
    expect(cnPreview.ok).toBe(false);

    // Reuse works only after the explicit product confirmation, with the same
    // leased secret routed to the accurate HTTP/WS endpoints.
    expect(made.tts.setCredentialRef('minimax-native', bothRef).ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native-ws', bothRef).ok).toBe(true);
    const httpOut = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'shared http' } });
    expect(httpOut.ok).toBe(true);
    const wsOut = await made.tts.generateLegacy({ engineId: 'minimax-native-ws', payload: { text: 'shared ws' } });
    expect(wsOut.ok).toBe(true);
    expect(made.http.calls[0].url).toBe('https://api.minimax.io/v1/t2a_v2');
    expect(made.http.calls[0].headers.Authorization).toBe('Bearer ' + GLOBAL_SECRET);
    const wsReq = made.ws.requests[made.ws.requests.length - 1];
    expect(wsReq.url).toBe('wss://api.minimax.io/ws/v1/t2a_v2');
    expect(wsReq.headers.Authorization).toBe('Bearer ' + GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(both.credentialId, env.clock.iso()).length).toBe(0);
    expect(JSON.stringify(httpOut)).not.toContain(GLOBAL_SECRET);
    expect(JSON.stringify(wsOut)).not.toContain(GLOBAL_SECRET);
  });
});

describe('Phase 2C1 MiniMax · C Legacy compatibility and fail-closed credentialRef', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('keeps legacy slots/config reads without auto-migration, rejects plaintext pilot keys, and fails closed on malformed/missing/revoked refs', async function () {
    env = createEnv({
      startMs: Date.now(),
      leaseTtlMs: 1000,
      legacy: new Map([
        ['voice-cred:minimax-native:api-key', LEGACY_GLOBAL_KEY],
        ['voice-cred:minimax-native-cn:api-key', LEGACY_CN_KEY],
        ['voice-cred:minimax-native-ws:api-key', LEGACY_WS_KEY]
      ])
    });
    await env.service.initialize();
    const made = makeTts(env);
    expect(env.service.listCredentials()).toEqual([]);
    expect(env.registry.listBindings()).toEqual([]);
    expect(env.legacyReader.map.get('voice-cred:minimax-native:api-key')).toBe(LEGACY_GLOBAL_KEY);

    await made.legacyCredStore.setApiKey('minimax-native', LEGACY_GLOBAL_KEY);
    await made.legacyCredStore.setApiKey('minimax-native-cn', LEGACY_CN_KEY);
    await made.legacyCredStore.setApiKey('minimax-native-ws', LEGACY_WS_KEY);
    await made.legacyCredStore.setApiKey('minimax-native-cn-ws', LEGACY_CN_WS_KEY);

    // Plaintext apiKey on save is rejected for all four pilot providers.
    const configs = [
      ['minimax-native', globalHttpConfig()],
      ['minimax-native-cn', cnHttpConfig()],
      ['minimax-native-ws', globalWsConfig()],
      ['minimax-native-cn-ws', cnWsConfig()]
    ];
    for (const item of configs) {
      const rejected = await made.tts.saveProvider(item[0], {
        config: item[1], apiKey: 'sk-test-plaintext-reject-' + item[0]
      });
      expect(rejected.ok, item[0]).toBe(false);
      expect(rejected.reasonCode, item[0]).toBe('secure_input_required');
      expect(await made.legacyCredStore.getApiKey(item[0])).toBe(
        item[0] === 'minimax-native' ? LEGACY_GLOBAL_KEY
          : (item[0] === 'minimax-native-cn' ? LEGACY_CN_KEY
            : (item[0] === 'minimax-native-ws' ? LEGACY_WS_KEY : LEGACY_CN_WS_KEY))
      );
    }
    expect(readTtsConfigRaw(env)).not.toContain('sk-test-plaintext-reject');

    // Without credentialRef the old legacy slot path still works and nothing
    // is migrated or auto-bound.
    const savedG = await made.tts.saveProvider('minimax-native', { config: globalHttpConfig() });
    expect(savedG.ok).toBe(true);
    // Simulate a pre-Phase-2C config that persisted the legacy binding metadata.
    writeTtsBinding(env, 'minimax-native', 'global', '');
    const legacyG = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'legacy global' } });
    expect(legacyG.ok).toBe(true);
    expect(made.http.calls[0].headers.Authorization).toBe('Bearer ' + LEGACY_GLOBAL_KEY);
    const savedCn = await made.tts.saveProvider('minimax-native-cn', { config: cnHttpConfig() });
    expect(savedCn.ok).toBe(true);
    const legacyCn = await made.tts.generateLegacy({ engineId: 'minimax-native-cn', payload: { text: 'legacy cn' } });
    expect(legacyCn.ok).toBe(true);
    expect(made.http.calls[1].headers.Authorization).toBe('Bearer ' + LEGACY_CN_KEY);
    const savedWs = await made.tts.saveProvider('minimax-native-ws', { config: globalWsConfig() });
    expect(savedWs.ok).toBe(true);
    const legacyWs = await made.tts.generateLegacy({ engineId: 'minimax-native-ws', payload: { text: 'legacy ws' } });
    expect(legacyWs.ok).toBe(true);
    expect(made.ws.requests[0].headers.Authorization).toBe('Bearer ' + LEGACY_WS_KEY);
    expect(env.service.listCredentials()).toEqual([]);
    expect(env.registry.listBindings()).toEqual([]);
    expect(env.legacyReader.map.get('voice-cred:minimax-native:api-key')).toBe(LEGACY_GLOBAL_KEY);
    expect(env.legacyReader.map.get('voice-cred:minimax-native-cn:api-key')).toBe(LEGACY_CN_KEY);
    expect(readTtsConfig(env).providers['minimax-native'].credentialRef).toBeUndefined();

    const legacyStatus = await made.tts.getProviderStatus('minimax-native');
    expect(legacyStatus.pilot).toBe(true);
    expect(legacyStatus.credentialRef).toBeNull();
    expect(legacyStatus.ready).toBe(true);

    // Malformed persisted reference fails closed and never reads the legacy slot.
    const callsBefore = made.http.calls.length;
    writeTtsCredentialRef(env, 'minimax-native', { credentialId: '   ', issuer: 'minimax-global' });
    const badStatus = await made.tts.getProviderStatus('minimax-native');
    expect(badStatus.ready).toBe(false);
    expect(badStatus.reason).toBe('invalid_credential_ref');
    expect(badStatus.aiCredential && badStatus.aiCredential.blocking).toBe(true);
    const badOut = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'bad ref' } });
    expect(badOut.ok).toBe(false);
    expect(badOut.providerCode).toBe('invalid_credential_ref');
    expect(made.http.calls.length).toBe(callsBefore);
    expect(await made.legacyCredStore.getApiKey('minimax-native')).toBe(LEGACY_GLOBAL_KEY);

    // Invalid setCredentialRef shape is rejected outright.
    const badSet = made.tts.setCredentialRef('minimax-native', { credentialId: '  ', issuer: 'minimax-global' });
    expect(badSet.ok).toBe(false);
    expect(badSet.reasonCode).toBe('invalid_credential_ref');

    // Explicitly clearing is the only way back to legacy behavior.
    expect(made.tts.setCredentialRef('minimax-native', null).ok).toBe(true);
    const legacyAgain = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'legacy again' } });
    expect(legacyAgain.ok).toBe(true);
    expect(made.http.calls[made.http.calls.length - 1].headers.Authorization).toBe('Bearer ' + LEGACY_GLOBAL_KEY);

    // Valid-shaped reference to a missing credential fails closed.
    expect(made.tts.setCredentialRef('minimax-native', {
      credentialId: 'cred_missing_phase2c1', issuer: 'minimax-global'
    }).ok).toBe(true);
    const missingStatus = await made.tts.getProviderStatus('minimax-native');
    expect(missingStatus.ready).toBe(false);
    const callsBeforeMissing = made.http.calls.length;
    const missingOut = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'missing cred' } });
    expect(missingOut.ok).toBe(false);
    expect(String(missingOut.providerCode || '')).toContain('credential_');
    expect(made.http.calls.length).toBe(callsBeforeMissing);
    expect(await made.legacyCredStore.getApiKey('minimax-native')).toBe(LEGACY_GLOBAL_KEY);

    // Valid credential later revoked fails closed without legacy fallback.
    const fresh = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(fresh.ok).toBe(true);
    const freshRef = { credentialId: fresh.credentialId, issuer: 'minimax-global' };
    expect(made.tts.setCredentialRef('minimax-native', freshRef).ok).toBe(true);
    const freshOut = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'fresh ref' } });
    expect(freshOut.ok).toBe(true);
    expect(made.http.calls[made.http.calls.length - 1].headers.Authorization).toBe('Bearer ' + GLOBAL_SECRET);
    const rev = await env.service.revoke({ credentialId: fresh.credentialId });
    expect(rev.ok).toBe(true);
    const callsBeforeRevoked = made.http.calls.length;
    const revokedStatus = await made.tts.getProviderStatus('minimax-native');
    expect(revokedStatus.ready).toBe(false);
    expect(revokedStatus.reason).toBe('credential_revoked');
    const revokedOut = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'revoked' } });
    expect(revokedOut.ok).toBe(false);
    expect(revokedOut.providerCode).toBe('credential_revoked');
    expect(made.http.calls.length).toBe(callsBeforeRevoked);
    expect(JSON.stringify(revokedOut)).not.toContain(GLOBAL_SECRET);
    expect(JSON.stringify(missingOut)).not.toContain(GLOBAL_SECRET);
    expect(await made.legacyCredStore.getApiKey('minimax-native')).toBe(LEGACY_GLOBAL_KEY);
  });
});

describe('Phase 2C1 MiniMax · D HTTP leased lifecycle and provider metadata', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('uses the leased secret, bounds timeout by remaining lease, marks HTTP whole-response metadata and releases lease', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const http = makeMockHttp({});
    const made = makeTts(env, { http: http, timeoutMs: 5000 });
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig() });
    const created = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'minimax-global' };
    expect(made.tts.setCredentialRef('minimax-native', ref).ok).toBe(true);

    let leasesDuring = null;
    http.calls.length = 0;
    const originalRequest = http.request;
    http.request = async function (opts) {
      leasesDuring = env.leaseManager.listValidLeases(created.credentialId, env.clock.iso());
      return originalRequest.call(http, opts);
    };
    const out = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'http leased' } });
    expect(out.ok).toBe(true);
    expect(leasesDuring && leasesDuring.length).toBe(1);
    expect(http.calls.length).toBe(1);
    expect(http.calls[0].headers.Authorization).toBe('Bearer ' + GLOBAL_SECRET);
    expect(http.calls[0].timeoutMs).toBeGreaterThan(0);
    expect(http.calls[0].timeoutMs).toBeLessThanOrEqual(990);
    expect(out.mime).toBe('audio/mpeg');
    expect(out.format).toBe('mp3');
    expect(out.audioBytes).toBeGreaterThan(0);
    expect(out.traceId).toBe('trace-http-mock-1');
    expect(JSON.stringify(out)).not.toContain(GLOBAL_SECRET);
    expect(readTtsConfigRaw(env)).not.toContain(GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    // Direct provider adapter exposes accurate HTTP whole-response providerMeta.
    const directHttp = makeMockHttp({});
    const provider = minimaxNative.createMinimaxNativeProvider({
      config: globalHttpConfig(), httpClient: directHttp, timeoutMs: 2000
    });
    const adapter = provider.createContentAdapter({
      credentialStore: { getApiKey: async function () { return GLOBAL_SECRET; } },
      httpClient: directHttp,
      config: globalHttpConfig(),
      timeoutMs: 2000
    });
    const directResult = await adapter.synthesize({
      workflow: contracts.WORKFLOW.CONTENT_TTS,
      providerId: 'minimax-native',
      modelId: 'speech-2.8-hd',
      voiceId: 'male-qn-qingse',
      text: 'direct http metadata',
      format: 'mp3',
      sampleRate: 32000,
      ssml: false
    }, {});
    expect(directResult.providerMeta).toMatchObject({
      transport: 'http-whole-response',
      protocol: 'https',
      contentStreaming: false,
      endpointProfileId: PROFILE_G_HTTP,
      minimaxTraceId: 'trace-http-mock-1',
      audioSource: 'hex'
    });
    expect(directResult.audio.format).toBe('mp3');
    expect(directHttp.calls[0].url).toBe('https://api.minimax.io/v1/t2a_v2');
  });

  it('times out hanging HTTP requests, redacts vendor error secrets, rejects exhausted lease budget and releases leases', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const state = { calls: [] };
    const http = makeMockHttp(state);
    const made = makeTts(env, { http: http, timeoutMs: 70 });
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig() });
    const created = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native', { credentialId: created.credentialId, issuer: 'minimax-global' }).ok).toBe(true);

    state.hang = true;
    const timedOut = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'hang' } });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.code).toBe('timeout');
    expect(state.calls.length).toBe(1);
    expect(state.calls[0].timeoutMs).toBeGreaterThan(0);
    expect(state.calls[0].timeoutMs).toBeLessThanOrEqual(70);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    state.hang = false;
    state.next = {
      response: httpJson({
        base_resp: { status_code: 1004, status_msg: 'bad api key ' + GLOBAL_SECRET }
      })
    };
    const authErr = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'bad key' } });
    expect(authErr.ok).toBe(false);
    expect(authErr.code).toBe('auth_failed');
    expect(JSON.stringify(authErr)).not.toContain(GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);

    // Exhausted lease budget fails before any adapter/network call.
    env.clock.set(Date.parse('2000-01-01T00:00:00.000Z'));
    const old = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(old.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native', { credentialId: old.credentialId, issuer: 'minimax-global' }).ok).toBe(true);
    const callsBefore = state.calls.length;
    const exhausted = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'expired lease' } });
    expect(exhausted.ok).toBe(false);
    expect(exhausted.providerCode).toBe('lease_budget_exhausted');
    expect(state.calls.length).toBe(callsBefore);
    expect(env.leaseManager.listValidLeases(old.credentialId, env.clock.iso()).length).toBe(0);
  });
});


describe('Phase 2C1 MiniMax · E WebSocket leased lifecycle, metadata, failures and cancellation', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('streams Global and China WebSocket synthesis with the official event order, leased auth, alternate hosts and accurate provider metadata', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env, { timeoutMs: 2000 });
    await made.tts.saveProvider('minimax-native-ws', { config: globalWsConfig() });
    await made.tts.saveProvider('minimax-native-cn-ws', { config: cnWsConfig() });

    const g = await createCred(env, {
      capabilityId: CAP_G_WS, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(g.ok).toBe(true);
    const gRef = { credentialId: g.credentialId, issuer: 'minimax-global' };
    expect(made.tts.setCredentialRef('minimax-native-ws', gRef).ok).toBe(true);
    const outG = await made.tts.generateLegacy({ engineId: 'minimax-native-ws', payload: { text: 'global websocket' } });
    expect(outG.ok).toBe(true);
    expect(outG.traceId).toBe('trace-ws-mock-1');
    expect(made.ws.requests.length).toBe(1);
    const gReq = made.ws.requests[0];
    expect(gReq.url).toBe('wss://api.minimax.io/ws/v1/t2a_v2');
    expect(gReq.url).not.toContain('GroupId');
    expect(gReq.headers.Authorization).toBe('Bearer ' + GLOBAL_SECRET);
    const gConn = made.ws.connections[0];
    expect(gConn.sent.map(function (e) { return e.event; })).toEqual(['task_start', 'task_continue', 'task_finish']);
    expect(gConn.sent[0]).toMatchObject({
      event: 'task_start',
      model: 'speech-2.8-hd',
      voice_setting: { voice_id: 'male-qn-qingse' },
      audio_setting: { format: 'mp3', sample_rate: 32000, channel: 1 }
    });
    expect(gConn.sent[1].text).toBe('global websocket');
    expect(JSON.stringify(gConn.sent)).not.toContain('GroupId');
    expect(JSON.stringify(gConn.sent)).not.toContain('workspaceId');
    expect(JSON.stringify(outG)).not.toContain(GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(g.credentialId, env.clock.iso()).length).toBe(0);

    const cn = await createCred(env, {
      capabilityId: CAP_CN_WS, secret: CN_SECRET,
      scope: { region: 'cn', accountType: 'payg' }
    });
    expect(cn.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native-cn-ws', { credentialId: cn.credentialId, issuer: 'minimax-cn' }).ok).toBe(true);
    const outCn = await made.tts.generateLegacy({ engineId: 'minimax-native-cn-ws', payload: { text: '中国区 WebSocket', languageId: 'zh-cn' } });
    expect(outCn.ok).toBe(true);
    const cnReq = made.ws.requests[made.ws.requests.length - 1];
    expect(cnReq.url).toBe('wss://api.minimax.cn/ws/v1/t2a_v2');
    expect(cnReq.headers.Authorization).toBe('Bearer ' + CN_SECRET);
    const cnConn = made.ws.connections[made.ws.connections.length - 1];
    expect(cnConn.sent.map(function (e) { return e.event; })).toEqual(['task_start', 'task_continue', 'task_finish']);
    expect(cnConn.sent[0].language_boost).toBe('Chinese');
    expect(env.leaseManager.listValidLeases(cn.credentialId, env.clock.iso()).length).toBe(0);

    const north = await createCred(env, {
      capabilityId: CAP_CN_WS, secret: CN_SECRET,
      scope: { region: 'cn-north', accountType: 'payg' }
    });
    expect(north.ok).toBe(true);
    await made.tts.saveProvider('minimax-native-cn-ws', { config: cnWsConfig({ region: 'cn-north' }) });
    expect(made.tts.setCredentialRef('minimax-native-cn-ws', { credentialId: north.credentialId, issuer: 'minimax-cn' }).ok).toBe(true);
    const outNorth = await made.tts.generateLegacy({ engineId: 'minimax-native-cn-ws', payload: { text: '华北 WebSocket' } });
    expect(outNorth.ok).toBe(true);
    expect(made.ws.requests[made.ws.requests.length - 1].url).toBe('wss://api-bj.minimaxi.com/ws/v1/t2a_v2');
    expect(env.leaseManager.listValidLeases(north.credentialId, env.clock.iso()).length).toBe(0);

    // Direct adapter exposes WebSocket streaming transport metadata.
    const directWs = makeMiniMaxWsFactory({});
    const provider = minimaxNativeWs.createMinimaxNativeWsProvider({
      config: globalWsConfig(), webSocketFactory: directWs, timeoutMs: 2000
    });
    const adapter = provider.createContentAdapter({
      credentialStore: { getApiKey: async function () { return GLOBAL_SECRET; } },
      webSocketFactory: directWs,
      config: globalWsConfig(),
      timeoutMs: 2000
    });
    const directResult = await adapter.synthesize({
      workflow: contracts.WORKFLOW.CONTENT_TTS,
      providerId: 'minimax-native-ws',
      modelId: 'speech-2.8-hd',
      voiceId: 'male-qn-qingse',
      text: 'direct ws metadata',
      format: 'mp3',
      sampleRate: 32000,
      ssml: false
    }, {});
    expect(directResult.providerMeta).toMatchObject({
      transport: 'websocket',
      protocol: 'wss',
      contentStreaming: true,
      streaming: 'ws',
      endpointProfileId: PROFILE_G_WS,
      minimaxTraceId: 'trace-ws-mock-1',
      sessionId: 'sess-mock-0',
      audioChunkCount: 2,
      finalAudioSeen: true
    });
    expect(directResult.audio.format).toBe('mp3');
    expect(directResult.audio.buffer.length).toBeGreaterThan(0);
    expect(directWs.requests[0].url).toBe('wss://api.minimax.io/ws/v1/t2a_v2');
    expect(directWs.requests[0].headers.Authorization).toBe('Bearer ' + GLOBAL_SECRET);
    expect(JSON.stringify(directResult)).not.toContain(GLOBAL_SECRET);
  });

  it('fails closed on task_failed, non-zero base_resp and early close with secret redaction and lease release', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env, { timeoutMs: 2000 });
    await made.tts.saveProvider('minimax-native-ws', { config: globalWsConfig() });

    async function freshRef() {
      const cred = await createCred(env, {
        capabilityId: CAP_G_WS, secret: GLOBAL_SECRET,
        scope: { region: 'global', accountType: 'payg' }
      });
      expect(cred.ok).toBe(true);
      expect(made.tts.setCredentialRef('minimax-native-ws', {
        credentialId: cred.credentialId, issuer: 'minimax-global'
      }).ok).toBe(true);
      return cred;
    }

    // task_failed with vendor auth error containing the key -> auth_failed + redaction.
    const c1 = await freshRef();
    made.ws.nextBehavior = {
      override: true,
      onSend: function (ev, conn) {
        if (ev.event !== 'task_continue') return false;
        queueMicrotask(function () {
          conn.receive({
            event: 'task_failed',
            base_resp: { status_code: 1004, status_msg: 'auth failed for ' + GLOBAL_SECRET },
            trace_id: 'trace-ws-mock-1'
          });
        });
        return true;
      }
    };
    const r1 = await made.tts.generateLegacy({ engineId: 'minimax-native-ws', payload: { text: 'task failed' } });
    expect(r1.ok).toBe(false);
    expect(r1.code).toBe('auth_failed');
    expect(JSON.stringify(r1)).not.toContain(GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(c1.credentialId, env.clock.iso()).length).toBe(0);

    // Non-zero base_resp on an audio-shaped message -> rate_limited.
    const c2 = await freshRef();
    made.ws.nextBehavior = {
      override: true,
      onSend: function (ev, conn) {
        if (ev.event !== 'task_continue') return false;
        queueMicrotask(function () {
          conn.receive({
            data: { audio: '' },
            base_resp: { status_code: 1002, status_msg: 'rate limited ' + GLOBAL_SECRET },
            trace_id: 'trace-ws-mock-1'
          });
        });
        return true;
      }
    };
    const r2 = await made.tts.generateLegacy({ engineId: 'minimax-native-ws', payload: { text: 'rate limited' } });
    expect(r2.ok).toBe(false);
    expect(r2.code).toBe('rate_limited');
    expect(JSON.stringify(r2)).not.toContain(GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(c2.credentialId, env.clock.iso()).length).toBe(0);

    // Early server close 1011 -> server_error with redacted reason.
    const c3 = await freshRef();
    made.ws.nextBehavior = {
      override: true,
      onSend: function (ev) {
        if (ev.event !== 'task_start') return false;
        const conn = made.ws.connections[made.ws.connections.length - 1];
        queueMicrotask(function () { conn.serverClose(1011, 'upstream failure ' + GLOBAL_SECRET); });
        return true;
      }
    };
    const r3 = await made.tts.generateLegacy({ engineId: 'minimax-native-ws', payload: { text: 'early close' } });
    expect(r3.ok).toBe(false);
    expect(r3.code).toBe('server_error');
    expect(r3.providerCode).toBe('connection-closed-early');
    expect(JSON.stringify(r3)).not.toContain(GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(c3.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('times out when connected_success never arrives, closes the socket and releases the lease', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const ws = makeMiniMaxWsFactory({ autoConnectedEvent: false });
    const made = makeTts(env, { ws: ws, timeoutMs: 50 });
    await made.tts.saveProvider('minimax-native-ws', { config: globalWsConfig() });
    const cred = await createCred(env, {
      capabilityId: CAP_G_WS, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(cred.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native-ws', {
      credentialId: cred.credentialId, issuer: 'minimax-global'
    }).ok).toBe(true);
    const out = await made.tts.generateLegacy({ engineId: 'minimax-native-ws', payload: { text: 'no connected event' } });
    expect(out.ok).toBe(false);
    expect(out.code).toBe('timeout');
    expect(ws.requests.length).toBe(1);
    expect(ws.requests[0].url).toBe('wss://api.minimax.io/ws/v1/t2a_v2');
    expect(ws.connections[0].closeCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(out)).not.toContain(GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('times out when audio never arrives after task_continue and releases the lease', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env, { timeoutMs: 60 });
    await made.tts.saveProvider('minimax-native-ws', { config: globalWsConfig() });
    const cred = await createCred(env, {
      capabilityId: CAP_G_WS, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(cred.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native-ws', {
      credentialId: cred.credentialId, issuer: 'minimax-global'
    }).ok).toBe(true);
    made.ws.nextBehavior = {
      override: true,
      onSend: function (ev) { return ev.event === 'task_continue'; }
    };
    const out = await made.tts.generateLegacy({ engineId: 'minimax-native-ws', payload: { text: 'no audio' } });
    expect(out.ok).toBe(false);
    expect(out.code).toBe('timeout');
    expect(made.ws.connections[0].sent.map(function (e) { return e.event; })).toEqual(['task_start', 'task_continue']);
    expect(made.ws.connections[0].closeCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(out)).not.toContain(GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(0);
  });

  it('cancels an in-flight WebSocket run, closes the socket and releases the lease', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 5000 });
    await env.service.initialize();
    const made = makeTts(env, { timeoutMs: 5000 });
    await made.tts.saveProvider('minimax-native-ws', { config: globalWsConfig() });
    const cred = await createCred(env, {
      capabilityId: CAP_G_WS, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(cred.ok).toBe(true);
    expect(made.tts.setCredentialRef('minimax-native-ws', {
      credentialId: cred.credentialId, issuer: 'minimax-global'
    }).ok).toBe(true);
    made.ws.nextBehavior = {
      override: true,
      onSend: function (ev) { return ev.event === 'task_continue'; }
    };
    const runId = 'run-minimax-ws-cancel-1';
    const pending = made.tts.generateLegacy({
      engineId: 'minimax-native-ws',
      payload: { text: 'cancel pending run', runId: runId }
    });
    const reachedContinue = await waitFor(function () {
      const conn = made.ws.connections[0];
      return !!(conn && conn.sent.some(function (e) { return e.event === 'task_continue'; }));
    }, 1500);
    expect(reachedContinue).toBe(true);
    expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(1);
    const cancel = made.tts.cancelRun(runId);
    expect(cancel).toMatchObject({ ok: true, cancelled: true, activeCount: 1, runId: runId });
    const out = await pending;
    expect(out.ok).toBe(false);
    expect(out.code).toBe('cancelled');
    expect(out.cancelled).toBe(true);
    expect(out.runId).toBe(runId);
    expect(made.ws.connections[0].closeCalls.length).toBeGreaterThan(0);
    expect(made.ws.connections[0].closeCalls[0].code).toBe(1000);
    expect(JSON.stringify(out)).not.toContain(GLOBAL_SECRET);
    expect(env.leaseManager.listValidLeases(cred.credentialId, env.clock.iso()).length).toBe(0);
  });
});

describe('Phase 2C1 MiniMax · F Non-pilot voice capabilities, non-leakage and out-of-scope preservation', function () {
  let env;
  afterEach(function () { if (env) { env.cleanup(); env = null; } });

  it('keeps clone/design/management/Bidi non-pilot and blocks not_implemented entries while preserving out-of-scope providers', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env);

    const nonPilot = [
      ['tts:minimax-native.design', 'minimax-global', 'not_implemented'],
      ['tts:minimax-native.management', 'minimax-global', 'not_implemented'],
      ['tts:minimax-native.clone', 'minimax-global', 'implemented'],
      ['tts:minimax-native-cn.clone', 'minimax-cn', 'not_implemented'],
      ['tts:minimax-native-cn.design', 'minimax-cn', 'not_implemented'],
      ['tts:minimax-native-cn.management', 'minimax-cn', 'not_implemented'],
      ['tts:minimax-native-ws.bidi', 'minimax-global', 'not_implemented'],
      ['tts:minimax-native-cn-ws.bidi', 'minimax-cn', 'not_implemented']
    ];
    for (const item of nonPilot) {
      const id = item[0];
      const issuer = item[1];
      const cap = catalog.getCapability(id);
      expect(cap, id).toBeTruthy();
      expect(cap.pilot, id).toBe(false);
      expect(cap.implementationStatus, id).toBe(item[2]);

      const create = await createCred(env, {
        capabilityId: id,
        secret: GLOBAL_SECRET,
        productScopeConfirm: true,
        scope: { region: issuer === 'minimax-cn' ? 'cn' : 'global', accountType: 'payg' }
      });
      expect(create.ok, id).toBe(false);
      expect(create.reasonCode, id).toBe('capability_not_pilot');

      const bind = env.service.bind({
        capabilityId: id,
        credentialRef: { credentialId: 'cred_nonpilot_precheck', issuer: issuer }
      });
      expect(bind.ok, id).toBe(false);
      expect(bind.reasonCode, id).toBe('capability_not_pilot');

      const status = env.service.consumerStatus({ capabilityId: id }, issuer === 'minimax-cn' ? CTX.cnHttp : CTX.gHttp);
      if (item[2] === 'not_implemented') {
        expect(status.ok, id).toBe(true);
        expect(status.blocking, id).toBe(true);
        expect(status.reasonCode, id).toBe('capability_not_implemented');
        expect(status.dimensions && status.dimensions.capability, id).toBe('not_implemented');
      } else {
        expect(status.reasonCode, id).not.toBe('capability_not_implemented');
      }
    }

    const engines = made.tts.listOnlineEngines();
    const byId = {};
    engines.forEach(function (e) { byId[e.id] = e; });
    // Legacy Global HTTP clone stays implemented but non-pilot; no other
    // MiniMax provider claims clone/design/management or Bidi.
    expect(byId['minimax-native'].voiceClone).toBe(true);
    expect(Boolean(byId['minimax-native'].voiceDesign)).toBe(false);
    expect(Boolean(byId['minimax-native'].voiceManagement)).toBe(false);
    for (const id of ['minimax-native-cn', 'minimax-native-ws', 'minimax-native-cn-ws']) {
      expect(byId[id].voiceClone, id).toBe(false);
      expect(byId[id].voiceDesign, id).toBe(false);
      expect(byId[id].voiceManagement, id).toBe(false);
      expect(byId[id].capabilities && byId[id].capabilities.voiceClone, id).toBe(false);
    }
    expect(engines.some(function (e) { return String(e.id).toLowerCase().indexOf('bidi') >= 0; })).toBe(false);

    // Out-of-scope providers and local XTTS remain present and unchanged.
    const provCatalog = onlineCatalog.createOnlineVoiceCatalog();
    const providers = provCatalog.listProviders();
    const providerIds = providers.map(function (p) { return p.id; });
    expect(providerIds).toEqual(expect.arrayContaining(['local-xtts', 'aliyun-minimax', 'volc-doubao']));
    expect(providers.some(function (p) { return p.id === 'local-xtts'; })).toBe(true);
    expect(catalog.getCapability('tts:aliyun-minimax.content').pilot).toBe(false);
    expect(catalog.getCapability('tts:volc-doubao.content').pilot).toBe(true);
    expect(byId['aliyun-minimax']).toBeTruthy();
    expect(byId['volc-doubao']).toBeTruthy();
    expect(engines.map(function (e) { return e.id; })).toEqual([
      'aliyun-qwen', 'aliyun-minimax', 'google-gemini', 'volc-doubao', 'aliyun-cosyvoice',
      'minimax-native', 'minimax-native-cn', 'minimax-native-ws', 'minimax-native-cn-ws',
      'deepseek', 'openai-gpt', 'siliconflow',
      'siliconflow-global', 'bigmodel', 'tencent-tokenhub'
    ]);
  });

  it('never leaks leased secrets through status, config, preview, credential listing, save errors or results', async function () {
    env = createEnv({ startMs: Date.now(), leaseTtlMs: 1000 });
    await env.service.initialize();
    const made = makeTts(env, { timeoutMs: 2000 });
    await made.tts.saveProvider('minimax-native', { config: globalHttpConfig() });
    const created = await createCred(env, {
      capabilityId: CAP_G_HTTP, secret: GLOBAL_SECRET,
      scope: { region: 'global', accountType: 'payg' }
    });
    expect(created.ok).toBe(true);
    const ref = { credentialId: created.credentialId, issuer: 'minimax-global' };
    expect(made.tts.setCredentialRef('minimax-native', ref).ok).toBe(true);

    const status = await made.tts.getProviderStatus('minimax-native');
    const preview = env.service.preview({ capabilityId: CAP_G_HTTP, credentialRef: ref, context: CTX.gHttp });
    const listed = env.service.listCredentials();
    const out = await made.tts.generateLegacy({ engineId: 'minimax-native', payload: { text: 'secret scan' } });
    const rejected = await made.tts.saveProvider('minimax-native', {
      config: globalHttpConfig(), apiKey: GLOBAL_SECRET
    });
    expect(out.ok).toBe(true);
    expect(rejected.ok).toBe(false);
    const configRaw = readTtsConfigRaw(env);
    const surfaces = [
      JSON.stringify(status),
      JSON.stringify(preview),
      JSON.stringify(listed),
      JSON.stringify(out),
      JSON.stringify(rejected),
      configRaw
    ];
    for (const text of surfaces) {
      expect(text).not.toContain(GLOBAL_SECRET);
      expect(text).not.toContain(LEGACY_GLOBAL_KEY);
    }
    expect(configRaw).toContain(created.credentialId);
    expect(env.leaseManager.listValidLeases(created.credentialId, env.clock.iso()).length).toBe(0);
  });
});
