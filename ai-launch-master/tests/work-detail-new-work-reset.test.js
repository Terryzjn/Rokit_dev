'use strict';

// Rokit · G1 批次 5 · 新建作品的状态重置 —— 定向测试
//
// 跑的真实生产代码（全部从 index.html 源码按花括号配平切出后执行）：
//   - function _wizardResetTempState()   统一清理向导临时状态
//   - window.addWork()                    新建作品导航入口（内部调用上面的清理）
//   - function _wizardSessionBegin() / _wizardSessionAlive()
//   - function _republishClear()
//   - function defaultPlan() / newDraftOwnerId()
//
// 覆盖《G1 批次 5 实施命令》第九节 D 组（新建作品清理）要求：
//    D1  上一轮已经完成 → 重新点击新建 → 状态全部清除
//    D2  上一轮尚未完成 → 重新点击新建 → 状态全部清除
//    D3  上一轮已经进入平台连接步骤 → 重新点击新建 → 状态全部清除
//    D4  上一轮已经生成文案 → 重新点击新建 → 状态全部清除
//    D5  上一轮已经加载视频 → 重新点击新建 → 状态全部清除
//    D6  上一轮已经产生字幕数据 → 重新点击新建 → 状态全部清除
//    D7  上一轮已经设置配音选项 → 重新点击新建 → 状态全部清除
//    D8  上一轮已经选择平台 → 重新点击新建 → 状态全部清除
//    D9  上一轮存在临时发布状态 → 重新点击新建 → 状态全部清除
//    D10 清理不会删除数据库中的作品 / 发布记录 / 成品视频 / 语音配置 / 已保存首秀计划
//
// ★ 测试环境边界：
//   Node 环境（vitest environment:'node'），仓库内无 jsdom / happy-dom / linkedom
//   → 本测试使用**最小 DOM 替身**。验证的是「模块自身的清理逻辑与状态变更」。

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');

function extractBlock(src, header) {
  const start = src.indexOf(header);
  if (start < 0) throw new Error('源码中找不到：' + header);
  const open = src.indexOf('{', start + header.length - 1);
  if (open < 0) throw new Error('缺少花括号：' + header);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('花括号不配平：' + header);
}

const SRC = [
  extractBlock(HTML, 'function newPlanStageId(){'),
  extractBlock(HTML, 'function defaultPlan(){'),
  extractBlock(HTML, 'function newDraftOwnerId(){'),
  extractBlock(HTML, 'function _wizardSession(){'),
  extractBlock(HTML, 'function _wizardSessionBegin(){'),
  extractBlock(HTML, 'function _wizardSessionAlive(session){'),
  extractBlock(HTML, 'function _republishClear(){'),
  extractBlock(HTML, 'function _wizardResetTempState(){'),
  extractBlock(HTML, 'window.addWork=function(){')
].join('\n');

/* ---------- 最小 DOM 替身 ---------- */
function makeDom() {
  const els = {};
  els.chatBody = { innerHTML: '' };
  els.ctrlBox = { innerHTML: '' };
  els.onboardCta = { style: {} };
  els.worksGrid = { innerHTML: '' };
  return {
    els,
    getElementById(id) { return els[id] || null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    createElement() { return { id: 'tmp', innerHTML: '', textContent: '', style: {} }; },
    body: { appendChild() {} },
    scrollTo() {}
  };
}

/* ---------- 搭建可执行环境 ---------- */
function makeEnv(opts) {
  const o = opts || {};
  const state = {
    route: 'works',
    step: 0,
    works: JSON.parse(JSON.stringify(o.works || [
      { id: 'w1', name: '已存在作品', type: 'T', intro: 'I', url: '', next: 'N', created_at: 'x' }
    ])),
    // 上一轮可能残留的全部向导临时状态（默认给一份"上一轮很脏"的状态）
    curWork: 'w1',
    project: { name: '上一轮作品', type: 'T', intro: '上一轮简介', url: 'https://old' },
    rec: { running: true, blob: {}, url: 'blob:old', dur: 99, stepIdx: 3 },
    videoAsset: { id: 'va-old', fileName: 'old.mp4' },
    videoState: 'VIDEO_READY',
    shots: [{ id: 's1' }],
    curVer: '60h',
    linked: 5,
    ck: { a: true, b: true, c: true, d: true },
    __captionFinalVideo: { path: 'C:\\final\\old.mp4', bytes: 100 },
    __publishFinalVideo: { status: 'ok', path: 'C:\\final\\old.mp4' },
    __finalVideoRestorePromise: Promise.resolve('old'),
    __lastArchive: { owner: 'w1', source: 's', path: 'p' },
    subtitleData: {
      rows: [{ id: 'r1', text: '旧字幕' }],
      segments: [{ id: 'sg1' }], cuts: [{ id: 'c1' }], frozenFrames: [{ id: 'f1' }],
      viewRange: { start: 0, end: 99 }, playheadSec: 50,
      selectedSegmentId: 'sg1', selectedFrozenId: 'f1'
    },
    genSubtitle: false,
    copies: { github: { title: '旧文案', body: '旧正文', tags: [] } },
    copiesOwner: 'w1',
    _copiesBatchId: 'batch_old',
    platforms: { github: true, youtube: true, wechat: true, x: true, xiaohongshu: true, producthunt: true },
    sel: { github: true, youtube: true, wechat: true, x: true, xiaohongshu: true, producthunt: true },
    __pubOp: { batchId: 'b_old', accounts: { github: 'old@x' }, batchByPlatform: { github: 'b_old' }, accountPromises: {}, single: false },
    _launchBatchToken: 'tk_old',
    _launchedInBatch: { 'tk_old|github': 1 },
    voiceProfiles: [{ id: 'vp1', name: '用户的声音档案' }],
    voiceProfile: { id: 'vp1' },
    voiceCurrentVersionId: 'v1',
    voiceSkip: true,
    voiceSource: 'manualRec',
    voiceReturnStep: 5,
    voiceNextStep: 13,
    voicePrevSource: 'localVideo',
    voiceEngine: { kind: 'LOCAL_MODEL', engineId: 'e1', tested: true, skipTest: true, enginesCache: ['x'] },
    plan: [{ id: 'old-stage', title: '旧阶段', platforms: ['github'], copy: {} }],
    planDirty: true,
    planOwnerId: 'w1',
    planDraftOwner: 'w1',
    messages: [{ role: 'ai', text: '上一轮的消息' }],
    // ★ 必须保留的持久化 / 用户数据
    pubLog: [{ pub_key: 'k1', platform_id: 'github', status: 'ok' }],
    kpis: { pub: 3, channelsEnabled: 2, works: 1, lastPub: 'GitHub', lastPubAt: '10:00' },
    pubByPlatform: { github: 3 },
    milestones: [{ title: 'm' }],
    channels: [{ id: 'ch1', kind: 'github' }],
    settings: { base_url: 'u', api_key: 'k', model: 'm' },
    // G1 批次 5 的向导状态
    __wizardMode: 'republish',
    __wizardSession: 5,
    __republish: { workId: 'w1', project: {}, session: 5, seq: 0, video: 'ok', videoPath: 'p', videoAsset: null, videoError: '', batchId: 'b' }
  };

  const dom = makeDom();
  const calls = { saveWork: [], addPub: [], deleteWork: [], deleteWithVideo: [], revokePub: [], deletePubs: [], planSave: [], renderWorks: 0, toasts: [] };
  const api = o.api || {};

  const esc = (s) => String(s == null ? '' : s);
  const pubArg = (s) => esc(JSON.stringify(String(s == null ? '' : s)));
  const findWork = (id) => (state.works || []).find((w) => w.id === id) || null;
  const isSampleWork = (id) => String(id || '').indexOf('sample_') === 0;
  const toast = (m, k) => { calls.toasts.push({ msg: String(m), kind: k }); };
  const openExt = () => {};
  const stopDemo = () => {};
  const renderWorks = () => { calls.renderWorks += 1; };
  const go = (r) => { state.route = r; };
  const renderFlow = () => {};
  const renderRail = () => {};

  // 把所有可能的写入 / 删除接口都做成"会污染 calls"的探针
  const apiProbe = {
    listWorks: () => Promise.resolve([]),
    saveWork: (w) => { calls.saveWork.push(w); return Promise.resolve({ id: w.id }); },
    addPub: (p) => { calls.addPub.push(p); return Promise.resolve({}); },
    deleteWork: (id) => { calls.deleteWork.push(id); return Promise.resolve({ ok: true }); },
    deleteWithVideo: (id) => { calls.deleteWithVideo.push(id); return Promise.resolve({ ok: true }); },
    revokePub: (k) => { calls.revokePub.push(k); return Promise.resolve({ ok: true }); },
    deletePubs: (t) => { calls.deletePubs.push(t); return Promise.resolve({ ok: true }); },
    planSave: (o2, s) => { calls.planSave.push([o2, s]); return Promise.resolve({ ok: true }); }
  };
  Object.keys(apiProbe).forEach(function (k) { if (!api[k]) api[k] = apiProbe[k]; });

  const factory = new Function(
    'state', 'window', 'document', 'esc', 'pubArg', 'findWork', 'isSampleWork',
    'toast', 'openExt', 'stopDemo', 'renderWorks', 'go', 'renderFlow', 'renderRail',
    SRC +
    '\nreturn { _wizardResetTempState:_wizardResetTempState, _wizardSessionBegin:_wizardSessionBegin,' +
    ' _wizardSessionAlive:_wizardSessionAlive, _republishClear:_republishClear };'
  );
  const host = { api: api };
  const mods = factory(state, host, dom, esc, pubArg, findWork, isSampleWork, toast, openExt, stopDemo, renderWorks, go, renderFlow, renderRail);

  return {
    state: state, dom: dom, host: host, calls: calls, mods: mods,
    /** 点击「+ 登记新作品」导航入口（真实 addWork） */
    addWork() { host.addWork(); }
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const flush2 = async () => { await flush(); await flush(); };

/* ==================================================================
   D · 新建作品的清理
   ================================================================== */
describe('D · 新建作品导航入口的清理', () => {
  // 统一的"上一轮很脏"状态检查
  function assertClean(env) {
    const s = env.state;
    // 作品身份
    expect(s.curWork).toBe(null);
    expect(s.project.name).toBe('');
    expect(s.project.intro).toBe('');
    expect(s.project.url).toBe('');
    // 录屏 / 原始视频 / 镜头
    expect(s.rec.running).toBe(false);
    expect(s.videoAsset).toBe(null);
    expect(s.videoState).toBe('NO_VIDEO');
    expect(s.shots).toBe(null);
    expect(s.curVer).toBe('30v');
    expect(s.linked).toBe(0);
    expect(s.ck).toEqual({ a: false, b: false, c: false, d: false });
    // 成品视频的内存引用
    expect(s.__captionFinalVideo).toBe(null);
    expect(s.__publishFinalVideo).toBe(null);
    expect(s.__finalVideoRestorePromise).toBe(null);
    expect(s.__lastArchive).toBe(null);
    // 字幕
    expect(s.subtitleData.segments).toEqual([]);
    expect(s.subtitleData.cuts).toEqual([]);
    expect(s.subtitleData.frozenFrames).toEqual([]);
    expect(s.subtitleData.rows).toEqual([]);
    expect(s.subtitleData.playheadSec).toBe(0);
    expect(s.genSubtitle).toBe(true);
    // 文案
    expect(Object.keys(s.copies).length).toBe(0);
    expect(s._copiesBatchId).toBe(null);
    // 平台选择
    Object.keys(s.sel).forEach(function (k) { expect(s.sel[k]).toBe(false); });
    Object.keys(s.platforms).forEach(function (k) { expect(s.platforms[k]).toBe(false); });
    // 发布操作状态
    expect(s.__pubOp.batchId).toBe('');
    expect(Object.keys(s.__pubOp.accounts).length).toBe(0);
    expect(Object.keys(s.__pubOp.batchByPlatform).length).toBe(0);
    expect(s._launchBatchToken).toBe(null);
    expect(Object.keys(s._launchedInBatch).length).toBe(0);
    // 配音临时选择
    expect(s.voiceProfile).toBe(null);
    expect(s.voiceCurrentVersionId).toBe(null);
    expect(s.voiceSkip).toBe(false);
    expect(s.voiceSource).toBe('');
    expect(s.voiceReturnStep).toBe(null);
    expect(s.voiceNextStep).toBe(null);
    expect(s.voicePrevSource).toBe('');
    expect(s.voiceEngine.kind).toBe('');
    expect(s.voiceEngine.tested).toBe(false);
    expect(s.voiceEngine.skipTest).toBe(false);
    // 再次发布上下文
    expect(s.__republish).toBe(null);
    expect(s.__wizardMode).toBe('newWork');
  }

  it('D1 · 上一轮已完成 → 重新点击新建 → 全部临时状态清除', async () => {
    const env = makeEnv();
    env.addWork();
    await flush2();
    assertClean(env);
    expect(env.state.step).toBe(0);
    expect(env.state.messages.length).toBe(1);
  });

  it('D2 · 上一轮尚未完成 → 重新点击新建 → 全部临时状态清除', async () => {
    const env = makeEnv();
    env.state.step = 7;                    // 上一轮停在视频/字幕步骤
    env.state.messages = [{ role: 'ai', text: '进行中' }];
    env.addWork();
    await flush2();
    assertClean(env);
    expect(env.state.step).toBe(0);
  });

  it('D3 · 上一轮已进入平台连接步骤 → 重新点击新建 → 全部临时状态清除', async () => {
    const env = makeEnv();
    env.state.step = 11;
    env.state.sel = { github: true, youtube: true };
    env.addWork();
    await flush2();
    assertClean(env);
    expect(env.state.step).toBe(0);        // 回到登记起点
  });

  it('D4 · 上一轮已生成文案 → 重新点击新建 → 文案清除', async () => {
    const env = makeEnv();
    env.state.copies = { github: { title: 'T', body: 'B', tags: [] } };
    env.addWork();
    await flush2();
    assertClean(env);
    expect(env.state.copies.github).toBeUndefined();
  });

  it('D5 · 上一轮已加载视频 → 重新点击新建 → 视频相关临时状态清除', async () => {
    const env = makeEnv();
    env.state.videoAsset = { id: 'va-x', fileName: 'x.mp4' };
    env.state.__captionFinalVideo = { path: 'p' };
    env.state.__publishFinalVideo = { status: 'ok' };
    env.addWork();
    await flush2();
    assertClean(env);
  });

  it('D6 · 上一轮已产生字幕数据 → 重新点击新建 → 字幕状态清除', async () => {
    const env = makeEnv();
    env.state.subtitleData.segments = [{ id: 'x' }];
    env.state.subtitleData.frozenFrames = [{ id: 'y' }];
    env.state.subtitleData.rows = [{ id: 'z', text: 't' }];
    env.state.genSubtitle = false;
    env.addWork();
    await flush2();
    assertClean(env);
  });

  it('D7 · 上一轮已设置配音选项 → 重新点击新建 → 配音临时状态清除', async () => {
    const env = makeEnv();
    env.state.voiceEngine = { kind: 'ONLINE_SERVICE', engineId: 'e', tested: true, skipTest: true, enginesCache: ['a'], enginesCacheAt: 1 };
    env.state.voiceProfile = { id: 'vp1' };
    env.state.voiceSkip = true;
    env.state.voiceSource = 'manualRec';
    env.addWork();
    await flush2();
    assertClean(env);
  });

  it('D8 · 上一轮已选择平台 → 重新点击新建 → 平台选择清除', async () => {
    const env = makeEnv();
    env.state.sel = { github: true, youtube: true, wechat: true };
    env.state.platforms = { github: true, youtube: true, wechat: true };
    env.addWork();
    await flush2();
    assertClean(env);
    expect(env.state.sel.github).toBe(false);
  });

  it('D9 · 上一轮存在临时发布状态 → 重新点击新建 → 发布批次与账号缓存清除', async () => {
    const env = makeEnv();
    env.state.__pubOp = { batchId: 'b_x', accounts: { github: 'a@b' }, batchByPlatform: { github: 'b_x' }, accountPromises: {}, single: false };
    env.state._launchBatchToken = 'tk';
    env.state._launchedInBatch = { 'tk|github': 1 };
    env.addWork();
    await flush2();
    assertClean(env);
  });

  it('D10 · 连续两次点击新建 → 每次都得到干净状态', async () => {
    const env = makeEnv();
    env.addWork();
    await flush2();
    // 第一轮里"弄脏"状态
    env.state.copies = { github: { title: 'x' } };
    env.state.sel = { github: true };
    env.state.videoAsset = { id: 'va' };
    env.state.subtitleData.segments = [{ id: 's' }];
    env.state.__pubOp.batchId = 'b';
    env.addWork();
    await flush2();
    assertClean(env);
  });

  it('D11 · 清理不删除任何持久化数据', async () => {
    const env = makeEnv();
    const worksBefore = JSON.stringify(env.state.works);
    const pubLogBefore = JSON.stringify(env.state.pubLog);
    const kpisBefore = JSON.stringify(env.state.kpis);
    const pubByPlatformBefore = JSON.stringify(env.state.pubByPlatform);
    const milestonesBefore = JSON.stringify(env.state.milestones);
    const channelsBefore = JSON.stringify(env.state.channels);
    const settingsBefore = JSON.stringify(env.state.settings);
    const voiceProfilesBefore = JSON.stringify(env.state.voiceProfiles);

    env.addWork();
    await flush2();

    // 作品 / 发布记录 / 看板统计 / 渠道 / 设置 / 语音档案 —— 全部原样保留
    expect(JSON.stringify(env.state.works)).toBe(worksBefore);
    expect(JSON.stringify(env.state.pubLog)).toBe(pubLogBefore);
    expect(JSON.stringify(env.state.kpis)).toBe(kpisBefore);
    expect(JSON.stringify(env.state.pubByPlatform)).toBe(pubByPlatformBefore);
    expect(JSON.stringify(env.state.milestones)).toBe(milestonesBefore);
    expect(JSON.stringify(env.state.channels)).toBe(channelsBefore);
    expect(JSON.stringify(env.state.settings)).toBe(settingsBefore);
    // ★ 用户的语音档案（voiceProfiles）**保留** —— 它是用户资产，不是本轮临时数据
    expect(JSON.stringify(env.state.voiceProfiles)).toBe(voiceProfilesBefore);
  });

  it('D11b · 清理绝不调用任何写入 / 删除接口', async () => {
    const env = makeEnv();
    env.addWork();
    await flush2();
    expect(env.calls.saveWork.length).toBe(0);
    expect(env.calls.addPub.length).toBe(0);
    expect(env.calls.deleteWork.length).toBe(0);
    expect(env.calls.deleteWithVideo.length).toBe(0);
    expect(env.calls.revokePub.length).toBe(0);
    expect(env.calls.deletePubs.length).toBe(0);
    expect(env.calls.planSave.length).toBe(0);
  });

  it('D12 · 清理后建立新的草稿归属（新建作品专属）', async () => {
    const env = makeEnv();
    env.addWork();
    await flush2();
    expect(env.state.planOwnerId).toMatch(/^draft_/);
    expect(env.state.planDraftOwner).toBe(env.state.planOwnerId);
    expect(env.state.copiesOwner).toBe(env.state.planOwnerId);
    // 两次点击 → 草稿归属不同（不会覆盖已有作品的计划）
    const d1 = env.state.planOwnerId;
    env.addWork();
    await flush2();
    expect(env.state.planOwnerId).not.toBe(d1);
  });

  it('D13 · 清理后开启新的向导会话（旧会话失效）', async () => {
    const env = makeEnv();
    const s0 = env.state.__wizardSession;
    env.addWork();
    await flush2();
    expect(env.state.__wizardSession).toBeGreaterThan(s0);
    expect(env.mods._wizardSessionAlive(s0)).toBe(false);
    expect(env.mods._wizardSessionAlive(env.state.__wizardSession)).toBe(true);
  });

  it('D14 · 再次发布后直接进入新建 → 再次发布上下文被清除', async () => {
    const env = makeEnv();
    // 模拟"先再次发布"
    env.state.__wizardMode = 'republish';
    env.state.__republish = { workId: 'w1', session: 5, video: 'ok', videoPath: 'p' };
    env.addWork();
    await flush2();
    expect(env.state.__republish).toBe(null);
    expect(env.state.__wizardMode).toBe('newWork');
    expect(env.state.curWork).toBe(null);
  });

  it('D15 · 首秀计划：只清未持久化的编辑状态（不碰已保存的计划）', async () => {
    const env = makeEnv();
    env.state.plan = [{ id: 'old-stage', title: '旧阶段', platforms: ['github'], copy: {} }];
    env.state.planDirty = true;
    env.addWork();
    await flush2();
    // 未持久化的编辑被重置为默认计划
    expect(env.state.planDirty).toBe(false);
    expect(env.state.plan.some(function (p) { return p.id === 'old-stage'; })).toBe(false);
    // ★ 但**不调用**任何计划删除接口
    expect(env.calls.planSave.length).toBe(0);
  });
});

/* ==================================================================
   E · 清理机制本身的边界
   ================================================================== */
describe('E · 清理机制本身的边界', () => {
  it('E1 · _wizardResetTempState 只做内存赋值（源码层面不调 window.api）', () => {
    const src = extractBlock(HTML, 'function _wizardResetTempState(){');
    expect(src).not.toContain('window.api');
    expect(src).not.toContain('ipcRenderer');
    expect(src).not.toContain('deleteWork');
    expect(src).not.toContain('deleteWithVideo');
    expect(src).not.toContain('revokePub');
    expect(src).not.toContain('planSave');
    expect(src).not.toContain('saveWork');
    expect(src).not.toContain('addPub');
  });

  it('E2 · 清理保留 voiceProfiles（用户的声音档案）', () => {
    const src = extractBlock(HTML, 'function _wizardResetTempState(){');
    // voiceProfiles 是用户资产，源码里**不得**被赋值
    expect(src).not.toContain('state.voiceProfiles=');
  });

  it('E3 · 清理保留 pubLog / kpis / pubByPlatform / milestones / channels / settings', () => {
    const src = extractBlock(HTML, 'function _wizardResetTempState(){');
    ['state.pubLog', 'state.kpis', 'state.pubByPlatform', 'state.milestones', 'state.channels', 'state.settings', 'state.works']
      .forEach(function (f) { expect(src).not.toContain(f + '='); });
  });

  it('E4 · 清理保留作品关联的成品视频映射（不碰 settings_kv）', () => {
    const src = extractBlock(HTML, 'function _wizardResetTempState(){');
    // 只清内存引用，绝不写 / 删映射
    expect(src).not.toContain('planSaveFinalVideo');
    expect(src).not.toContain('deleteSettingKv');
    expect(src).not.toContain('upsertSettingKv');
  });

  it('E5 · addWork 内部确实调用了统一清理与会话开启', () => {
    const src = extractBlock(HTML, 'window.addWork=function(){');
    expect(src).toContain('_wizardSessionBegin()');
    expect(src).toContain('_wizardResetTempState()');
  });
});
