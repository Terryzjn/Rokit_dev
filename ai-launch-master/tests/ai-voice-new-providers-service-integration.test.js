'use strict';

// ROKIT-ONLINE-VOICE-MULTI-PROVIDER-IMPLEMENTATION-001
// 服务级（online-tts-service）统一集成测试：证明三家新增供应商不是「只把独立文件放进项目」，
// 而是真正进入运行时引擎清单、请求构造、适配器调用、音频保存与失败关闭链路。
// 全部使用内存凭据后端 + mock HTTP transport；不联网、不读取真实密钥、不产生费用。

const fs = require('fs');
const os = require('os');
const path = require('path');
const credentials = require('../electron/voice/credentials');
const { createOnlineTtsService } = require('../electron/voice/online-tts-service');
const siliconflowGlobal = require('../electron/voice/providers/siliconflow-global-tts');
const zhipuGlm = require('../electron/voice/providers/zhipu-glm-tts');
const tencentTokenhub = require('../electron/voice/providers/tencent-tokenhub-tts');
const fx = require('./helpers/voice-expansion-fixtures');

const MOCK_KEY = 'mock-new-provider-service-key-0123456789';
const tempDirs = [];

function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-newprov-svc-'));
  tempDirs.push(d);
  return d;
}

function makeService(opts) {
  const o = opts || {};
  const dir = o.dir || makeTempDir();
  const backend = credentials.createMemoryBackend();
  const credentialStore = credentials.createVoiceCredentialStore({ backend: backend });
  const transport = o.transport || fx.createMockTransport([]);
  const service = createOnlineTtsService({
    userDataDir: dir,
    credentialStore: credentialStore,
    httpClient: transport,
    timeoutMs: 5000
  });
  return { dir: dir, backend: backend, credentialStore: credentialStore, transport: transport, service: service };
}

function globalConfig(overrides) {
  return Object.assign({
    region: 'global',
    workspaceId: '',
    modelId: siliconflowGlobal.DEFAULT_MODEL_ID,
    voiceId: 'alex',
    format: 'wav',
    sampleRate: 24000,
    speed: 1.0,
    gain: 0,
    stream: false
  }, overrides || {});
}

function zhipuConfig(overrides) {
  return Object.assign({
    region: 'cn',
    workspaceId: '',
    modelId: zhipuGlm.DEFAULT_MODEL_ID,
    voiceId: 'tongtong',
    format: 'wav',
    sampleRate: 24000,
    speed: 1.0,
    volume: 1.0
  }, overrides || {});
}

function tencentConfig(overrides) {
  return Object.assign({
    region: 'cn',
    workspaceId: '',
    modelId: tencentTokenhub.DEFAULT_MODEL_ID,
    voiceId: tencentTokenhub.DEFAULT_VOICE_ID,
    format: 'mp3',
    sampleRate: 16000,
    speed: 1.0,
    volume: 0
  }, overrides || {});
}

function bodyOf(call) {
  const b = call && call.body;
  return JSON.parse(Buffer.isBuffer(b) ? b.toString('utf8') : String(b));
}

afterAll(function () {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  }
});

describe('新增在线语音供应商 · 服务级统一集成', function () {
  it('listOnlineEngines 暴露三家新供应商，且元数据来自能力目录而非硬编码猜测', async function () {
    const s = makeService();
    // 先把密钥写入本机凭据库，再取引擎清单：这样「清单不含密钥」才是有效断言。
    const saved = await s.service.saveProvider('bigmodel', { config: zhipuConfig(), apiKey: MOCK_KEY });
    expect(saved.ok).toBe(true);
    const engines = s.service.listOnlineEngines();
    const byId = {};
    for (const e of engines) byId[e.id] = e;

    expect(Object.keys(byId).sort()).toEqual([
      'aliyun-cosyvoice', 'aliyun-minimax', 'aliyun-qwen', 'bigmodel', 'deepseek',
      'google-gemini', 'minimax-native', 'minimax-native-cn', 'minimax-native-cn-ws',
      'minimax-native-ws', 'openai-gpt', 'siliconflow', 'siliconflow-global',
      'tencent-tokenhub', 'volc-doubao'
    ]);

    const expectations = [
      { id: 'siliconflow-global', cap: 'tts:siliconflow-global.content', issuer: 'siliconflow-global', product: 'siliconflow-global-audio-speech', regions: ['global'], formats: ['mp3', 'opus', 'wav', 'pcm'] },
      { id: 'bigmodel', cap: 'tts:bigmodel.content', issuer: 'zhipu-bigmodel', product: 'bigmodel-audio-speech', regions: ['cn'], formats: ['wav'] },
      { id: 'tencent-tokenhub', cap: 'tts:tencent-tokenhub.content', issuer: 'tencent-tokenhub-cn', product: 'tokenhub-tenlai-tts', regions: ['cn'], formats: ['mp3', 'pcm'] }
    ];
    for (const exp of expectations) {
      const e = byId[exp.id];
      expect(e, exp.id).toBeTruthy();
      expect(e.kind, exp.id).toBe('ONLINE_SERVICE');
      expect(e.online, exp.id).toBe(true);
      expect(e.isLocal, exp.id).toBe(false);
      expect(e.implemented, exp.id).toBe(true);
      expect(e.pilotCapabilityId, exp.id).toBe(exp.cap);
      expect(e.issuer, exp.id).toBe(exp.issuer);
      expect(e.apiProduct, exp.id).toBe(exp.product);
      expect(e.authScheme, exp.id).toBe('bearer');
      expect(e.endpointProfile && e.endpointProfile.confirmed, exp.id).toBe(true);
      expect(e.supportedRegions, exp.id).toEqual(exp.regions);
      expect(e.supportedFormats, exp.id).toEqual(exp.formats);
      expect(Array.isArray(e.voices) && e.voices.length > 0, exp.id).toBe(true);
      expect(Array.isArray(e.models) && e.models.length > 0, exp.id).toBe(true);
      expect(e.capabilities.contentTts, exp.id).toBe(true);
      expect(e.capabilities.realtimeConversation, exp.id).toBe(false);
      expect(JSON.stringify(e), exp.id).not.toContain(MOCK_KEY);
    }

    expect(byId['siliconflow-global'].supportedSampleRates).toEqual([8000, 16000, 24000, 32000, 44100, 48000]);
    expect(byId['bigmodel'].supportedSampleRates).toEqual([24000]);
    expect(byId['tencent-tokenhub'].supportedSampleRates).toEqual([8000, 16000, 24000]);
    expect(byId['bigmodel'].parameterControls.map(function (c) { return c.key; })).toEqual(['speed']);
    expect(byId['tencent-tokenhub'].parameterControls.map(function (c) { return c.key; })).toEqual(['speed', 'volume']);
  });

  it('siliconflow-global：走国际站端点 + Bearer + 官方请求体，音频真实落盘', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 2048 });
    const transport = fx.createMockTransport([{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]);
    const s = makeService({ transport: transport });
    const saved = await s.service.saveProvider('siliconflow-global', { config: globalConfig(), apiKey: MOCK_KEY });
    expect(saved.ok).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(MOCK_KEY);

    const out = await s.service.generateLegacy({ engineId: 'siliconflow-global', payload: { text: '国际站服务级测试' } });
    expect(out.ok).toBe(true);
    expect(out.providerId).toBe('siliconflow-global');
    expect(out.format).toBe('wav');
    expect(out.mime).toBe('audio/wav');
    expect(out.audioRef).toBeTruthy();
    expect(Buffer.from(out.audioBase64, 'base64').length).toBe(wav.length);
    expect(fs.existsSync(path.join(s.dir, 'voice-audio-results'))).toBe(true);
    expect(JSON.stringify(out)).not.toContain(MOCK_KEY);

    expect(transport.calls.request.length).toBe(1);
    const call = transport.calls.request[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://api.siliconflow.com/v1/audio/speech');
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    const body = bodyOf(call);
    expect(body.model).toBe(siliconflowGlobal.DEFAULT_MODEL_ID);
    expect(body.input).toBe('国际站服务级测试');
    expect(body.voice).toBe(siliconflowGlobal.DEFAULT_MODEL_ID + ':alex');
    expect(body.response_format).toBe('wav');
    expect(body.sample_rate).toBe(24000);
    expect(body.speed).toBe(1.0);
    expect(body.gain).toBe(0);
    expect(body.stream).toBe(false);
  });

  it('bigmodel（智谱 GLM-TTS）：走开放平台端点，固定 wav/24000，音频真实落盘', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 2048 });
    const transport = fx.createMockTransport([{ response: fx.makeRawResponse(200, wav, 'audio/wav') }]);
    const s = makeService({ transport: transport });
    const saved = await s.service.saveProvider('bigmodel', { config: zhipuConfig(), apiKey: MOCK_KEY });
    expect(saved.ok).toBe(true);

    const out = await s.service.generateLegacy({ engineId: 'bigmodel', payload: { text: '智谱服务级测试' } });
    expect(out.ok).toBe(true);
    expect(out.providerId).toBe('bigmodel');
    expect(out.format).toBe('wav');
    expect(out.audioRef).toBeTruthy();
    expect(JSON.stringify(out)).not.toContain(MOCK_KEY);

    const call = transport.calls.request[0];
    expect(call.url).toBe('https://open.bigmodel.cn/api/paas/v4/audio/speech');
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    const body = bodyOf(call);
    expect(body.model).toBe(zhipuGlm.DEFAULT_MODEL_ID);
    expect(body.input).toBe('智谱服务级测试');
    expect(body.voice).toBe('tongtong');
    expect(body.response_format).toBe('wav');
    expect(body.speed).toBe(1.0);
    expect(body.volume).toBe(1.0);
    expect(body.stream).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(body, 'sample_rate')).toBe(false);
  });

  it('tencent-tokenhub：走 TokenHub 端点，数字 voice_id + 内联 base64 音频真实落盘', async function () {
    const mp3 = fx.makeMp3(6, 3);
    const transport = fx.createMockTransport([{
      response: fx.makeJsonResponse(200, {
        status: 'completed',
        trace_id: 'trace-tokenhub-svc-1',
        data: { audio_url: mp3.toString('base64') },
        usage: { characters: 8 }
      })
    }]);
    const s = makeService({ transport: transport });
    const saved = await s.service.saveProvider('tencent-tokenhub', { config: tencentConfig(), apiKey: MOCK_KEY });
    expect(saved.ok).toBe(true);

    const out = await s.service.generateLegacy({ engineId: 'tencent-tokenhub', payload: { text: '腾讯服务级测试' } });
    expect(out.ok).toBe(true);
    expect(out.providerId).toBe('tencent-tokenhub');
    expect(out.format).toBe('mp3');
    expect(out.mime).toBe('audio/mpeg');
    expect(out.audioRef).toBeTruthy();
    expect(Buffer.from(out.audioBase64, 'base64').length).toBe(mp3.length);
    expect(out.requestId).toBe('trace-tokenhub-svc-1');
    expect(JSON.stringify(out)).not.toContain(MOCK_KEY);

    const call = transport.calls.request[0];
    expect(call.url).toBe('https://tokenhub.tencentmaas.com/v1/tenlai/ttsproxy/text_to_voice');
    expect(call.headers.Authorization).toBe('Bearer ' + MOCK_KEY);
    const body = bodyOf(call);
    expect(body.model).toBe(tencentTokenhub.DEFAULT_MODEL_ID);
    expect(body.text).toBe('腾讯服务级测试');
    expect(body.voice_setting.voice_id).toBe(Number(tencentTokenhub.DEFAULT_VOICE_ID));
    expect(body.voice_setting.speed).toBe(1.0);
    expect(body.voice_setting.volume).toBe(0);
    expect(body.audio_setting.sample_rate).toBe(16000);
    expect(body.output_format).toBe('mp3');
  });

  it('tencent-tokenhub：签名 URL 分支经受控下载通道取回音频并落盘', async function () {
    const mp3 = fx.makeMp3(6, 5);
    const signedUrl = 'https://mock.invalid/tokenhub/audio-2.mp3?sig=abc123';
    const transport = fx.createMockTransport([{
      response: fx.makeJsonResponse(200, {
        status: 'completed',
        trace_id: 'trace-tokenhub-svc-2',
        data: { audio_url: signedUrl }
      }),
      audioBuffer: mp3,
      format: 'mp3'
    }]);
    const s = makeService({ transport: transport });
    const saved = await s.service.saveProvider('tencent-tokenhub', { config: tencentConfig(), apiKey: MOCK_KEY });
    expect(saved.ok).toBe(true);

    const out = await s.service.generateLegacy({ engineId: 'tencent-tokenhub', payload: { text: '签名链接分支' } });
    expect(out.ok).toBe(true);
    expect(out.format).toBe('mp3');
    expect(out.audioRef).toBeTruthy();
    expect(Buffer.from(out.audioBase64, 'base64').length).toBe(mp3.length);
    expect(out.requestId).toBe('trace-tokenhub-svc-2');
    expect(JSON.stringify(out)).not.toContain(MOCK_KEY);

    expect(transport.calls.request.length).toBe(1);
    expect(transport.calls.download.length).toBe(1);
    expect(transport.calls.download[0].url).toBe(signedUrl);
    // 下载通道不得携带 API Key（签名 URL 自身即为授权）。
    expect(JSON.stringify(transport.calls.download[0].opts || {})).not.toContain(MOCK_KEY);
  });

  it('国际站与中国站端点硬隔离：互不越界', async function () {
    const wav = fx.makeWav({ sampleRate: 24000, dataBytes: 1024 });
    const transport = fx.createMockTransport([
      { response: fx.makeRawResponse(200, wav, 'audio/wav') },
      { response: fx.makeRawResponse(200, wav, 'audio/wav') }
    ]);
    const s = makeService({ transport: transport });
    await s.service.saveProvider('siliconflow', { config: fx.siliconflowConfig({ format: 'wav', sampleRate: 24000 }), apiKey: MOCK_KEY });
    await s.service.saveProvider('siliconflow-global', { config: globalConfig(), apiKey: MOCK_KEY });

    const cn = await s.service.generateLegacy({ engineId: 'siliconflow', payload: { text: '中国站' } });
    const global = await s.service.generateLegacy({ engineId: 'siliconflow-global', payload: { text: '国际站' } });
    expect(cn.ok).toBe(true);
    expect(global.ok).toBe(true);
    expect(transport.calls.request[0].url).toContain('api.siliconflow.cn');
    expect(transport.calls.request[0].url).not.toContain('api.siliconflow.com');
    expect(transport.calls.request[1].url).toContain('api.siliconflow.com');
    expect(transport.calls.request[1].url).not.toContain('api.siliconflow.cn');
  });

  it('失败场景全部失败关闭：401、2xx JSON 伪音频、合成失败均不返回音频且不泄漏密钥', async function () {
    const transport = fx.createMockTransport([
      { response: fx.makeJsonResponse(401, { error: { message: 'invalid api key ' + MOCK_KEY } }) },
      { response: fx.makeJsonResponse(200, { error: { code: '1002', message: 'unexpected json body' } }) },
      { response: fx.makeJsonResponse(200, { status: 'failed', trace_id: 'trace-fail-1', data: {} }) }
    ]);
    const s = makeService({ transport: transport });
    await s.service.saveProvider('siliconflow-global', { config: globalConfig(), apiKey: MOCK_KEY });
    await s.service.saveProvider('bigmodel', { config: zhipuConfig(), apiKey: MOCK_KEY });
    await s.service.saveProvider('tencent-tokenhub', { config: tencentConfig(), apiKey: MOCK_KEY });

    const unauthorized = await s.service.generateLegacy({ engineId: 'siliconflow-global', payload: { text: '未授权' } });
    expect(unauthorized.ok).toBe(false);
    expect(unauthorized.code).toBe('auth_failed');
    expect(unauthorized.audioBase64).toBeUndefined();
    expect(JSON.stringify(unauthorized)).not.toContain(MOCK_KEY);

    const fakeAudio = await s.service.generateLegacy({ engineId: 'bigmodel', payload: { text: '伪音频' } });
    expect(fakeAudio.ok).toBe(false);
    expect(fakeAudio.audioBase64).toBeUndefined();
    expect(JSON.stringify(fakeAudio)).not.toContain(MOCK_KEY);

    const failed = await s.service.generateLegacy({ engineId: 'tencent-tokenhub', payload: { text: '合成失败' } });
    expect(failed.ok).toBe(false);
    expect(failed.audioBase64).toBeUndefined();
    expect(JSON.stringify(failed)).not.toContain(MOCK_KEY);
  });
});
