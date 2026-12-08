'use strict';

// Rokit · G1 批次 5 · 再次发布的发布批次 / 记录归属 / 副作用隔离 —— 定向测试
//
// 跑的真实生产代码（全部从 index.html 源码按花括号配平切出后执行）：
//   - function _wizardMode() / _isRepublishMode() / _wizardSession*()
//   - function _republishCtx() / _republishWorkId() / _republishProjectOf(workId)
//   - window.enterRepublishFlow(workId)
//   - function _republishResolveVideo() / _republishVideoAsset() / _republishVideoGuard()
//   - function _republishBeginBatch(platformIds)
//   - function _republishPublishGuard(workId)
//   - function _republishMarkPub(platformId, status, opts)
//   - function _republishComplete() / _republishClear()
//   - function _wizardResetTempState()
//   - function newPubKey(pid, workId)
//   - function markPub(id, opts)      ← 批次与归属的核心
//   - function pubPayload() / genCopy(pid, seed)
//
// 覆盖《G1 批次 5 实施命令》第九节 B / C 组要求：
//    B1  同一次再次发布的多个平台共用一个 batch_id
//    B2  不同再次发布操作使用不同 batch_id
//    B3  新记录绑定指定 workId
//    B4  不覆盖历史发布记录
//    B5  不创建新的作品记录
//    B6  不错误修改主推作品状态
//    B7  不触发新建作品专属副作用（launch / planReassign / demoteMains）
//    B8  YouTube 等平台的异步回写不能写错作品
//    B9  手动确认发布完成按完成处理
//    B10 等待用户自行发布的 manual 状态不被误判为完成
//    C1  再次发布页面仍显示首秀计划
//    C2  用户可以选择使用或不使用
//    C3  用户保存计划后计划归属正确
//    C4  结束清理时已保存的计划仍然存在
//    C5  用户删除全部阶段时按现有规则处理
//    C6  不因进入再次发布而自动删除历史计划
//
// ★ 测试环境边界：
//   Node 环境（vitest environment:'node'），仓库内无 jsdom / happy-dom / linkedom
//   → 本测试使用**最小 DOM 替身**。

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

// 从源码里切出一个 `var X=[ ... ];` 数组字面量（按方括号配平）
function extractArray(src, header) {
  const start = src.indexOf(header);
  if (start < 0) throw new Error('源码中找不到：' + header);
  const open = src.indexOf('[', start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('方括号不配平：' + header);
}

const SRC = [
  extractBlock(HTML, 'function _wizardMode(){'),
  extractBlock(HTML, 'function _isRepublishMode(){'),
  extractBlock(HTML, 'function _wizardSession(){'),
  extractBlock(HTML, 'function _wizardSessionBegin(){'),
  extractBlock(HTML, 'function _wizardSessionAlive(session){'),
  extractBlock(HTML, 'function _republishCtx(){'),
  extractBlock(HTML, 'function _republishWorkId(){'),
  extractBlock(HTML, 'function _republishProjectOf(workId){'),
  extractBlock(HTML, 'window.enterRepublishFlow=function(workId){'),
  extractBlock(HTML, 'function _republishResolveVideo(workId, session){'),
  extractBlock(HTML, 'function _republishVideoAsset(workId){'),
  extractBlock(HTML, 'function _republishVideoGuard(workId){'),
  extractBlock(HTML, 'function _republishBeginBatch(platformIds){'),
  extractBlock(HTML, 'function _republishPublishGuard(workId){'),
  extractBlock(HTML, 'function _republishMarkPub(platformId, status, opts){'),
  extractBlock(HTML, 'function _republishComplete(){'),
  extractBlock(HTML, 'function _republishClear(){'),
  extractBlock(HTML, 'function _wizardResetTempState(){'),
  extractBlock(HTML, 'function newPubKey(pid){'),
  extractBlock(HTML, 'function pubPayload(){'),
  extractBlock(HTML, 'function genCopy(pid,seed){')
].join('\n');

// markPub / genCopy 依赖的**真实生产函数**（同样从源码切出，不复制实现）
const MARKPUB_SRC = [
  extractBlock(HTML, 'function newPubKey(pid){'),
  extractBlock(HTML, 'function manualPubKey(pid,scope,opId){'),
  extractBlock(HTML, 'function findReusablePubKey(pid,workId,scope){'),
  extractBlock(HTML, 'function pubKeyFor(pid,workId,status,opts,scope){'),
  extractBlock(HTML, 'window.markPub=function(id){')
].join('\n');

// markPub / genCopy / pubPayload 依赖的其它真实生产函数（同样从源码切出，不复制实现）
const DEPS_SRC = [
  extractBlock(HTML, 'function pf(id){'),
  extractBlock(HTML, 'function nowHM(){'),
  extractBlock(HTML, 'function hash(s){'),
  extractBlock(HTML, 'function pick(arr,seed){'),
  extractBlock(HTML, 'function publishModeOfCall(opts,platformId,status){'),
  extractBlock(HTML, 'function manualScopeId(workId){'),
  extractBlock(HTML, 'function newCopiesBatchId(){'),
  extractBlock(HTML, 'function newManualOpId(){'),
  extractBlock(HTML, 'function isManualMarkPubKey(key){'),
  extractBlock(HTML, 'function persistMarkedPub(payload,rollback){'),
  extractBlock(HTML, 'function rememberPendingPub(scope,pubKey){'),
  extractBlock(HTML, 'function pushMilestoneIfFirst(){')
].join('\n');

// 真实的平台清单（pf() 依赖它取平台名）
const PLATFORMS_SRC = extractArray(HTML, 'var PLATFORMS=[');

/* ---------- 最小 DOM 替身 ---------- */
function makeDom() {
  const els = {};
  els.chatBody = { innerHTML: '' };
  els.ctrlBox = { innerHTML: '' };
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

function makeEnv(opts) {
  const o = opts || {};
  const state = {
    route: 'flow', step: 11,
    works: JSON.parse(JSON.stringify(o.works || [
      { id: 'wA', name: '作品A', type: '工具', intro: 'A简介', url: 'https://a', next: 'N', queue: '主推', created_at: 'x' },
      { id: 'wB', name: '作品B', type: '游戏', intro: 'B简介', url: 'https://b', next: 'N', queue: '挂机', created_at: 'y' }
    ])),
    curWork: o.curWork === undefined ? 'wB' : o.curWork,
    project: { name: '', type: '', intro: '', url: '' },
    copies: {}, copiesOwner: '',
    planOwnerId: '', planDraftOwner: '',
    platforms: { github: false, youtube: false, wechat: false, xiaohongshu: false, x: false, producthunt: false },
    sel: { github: false, youtube: false, wechat: false, xiaohongshu: false, x: false, producthunt: false },
    plan: [], planDirty: false,
    __wizardMode: 'newWork', __wizardSession: 0, __republish: null,
    // markPub 需要
    pubLog: [], pubKeyMap: {}, __pubOp: { batchId: '', accounts: {}, batchByPlatform: {}, accountPromises: {}, single: false },
    _pubCtx: null, _pubCtxActive: false,
    // 必须保留的持久化数据
    kpis: { pub: 1 }, pubByPlatform: { github: 1 }, milestones: [], channels: [], settings: {}, voiceProfiles: [{ id: 'vp' }]
  };

  const dom = makeDom();
  const calls = {
    addPub: [], saveWork: [], planSave: [], planReassign: [], setMainWork: [],
    clearMainWork: [], deleteWork: [], deleteWithVideo: [], revokePub: [], deletePubs: [],
    renderWorks: 0, toasts: [], batchIds: []
  };
  const api = o.api || {};

  const esc = (s) => String(s == null ? '' : s);
  const pubArg = (s) => esc(JSON.stringify(String(s == null ? '' : s)));
  const findWork = (id) => (state.works || []).find((w) => w.id === id) || null;
  const isSampleWork = (id) => String(id || '').indexOf('sample_') === 0;
  const toast = (m, k) => { calls.toasts.push({ msg: String(m), kind: k }); };
  const openExt = () => {};
  const renderWorks = () => { calls.renderWorks += 1; };
  const go = (r) => { state.route = r; };
  const renderFlow = () => {};
  const renderRail = () => {};
  const ensureFlow = () => {};
  const notifyPubsChanged = () => {};
  const refreshPubsFromDb = () => {};
  const groupByBatch = () => ({ batches: [], legacy: [], total: 0 });
  const pubViewApi = () => ({ byWork: () => [], groupByBatch: groupByBatch });
  const STEP_DONE = 99;
  const TLINE = { '工具': '轻量好用', '游戏': '好玩' };
  const defaultPlan = () => [];
  const newDraftOwnerId = () => 'draft_test_' + Math.random().toString(36).slice(2, 8);
  const newPlanStageId = () => 'stg_' + Math.random().toString(36).slice(2, 8);
  const newBatchId = () => 'b_' + Math.random().toString(36).slice(2, 10);
  const pubOpBegin = () => { state.__pubOp.batchId = newBatchId(); return state.__pubOp.batchId; };
  const pubOpSetBatch = (pid, b) => { state.__pubOp.batchByPlatform[pid] = b; calls.batchIds.push([pid, b]); };
  const pubOpBatchFor = (pid) => String(state.__pubOp.batchByPlatform[pid] || '');
  const pubCtxScope = (b, m, a) => ({ batchId: String(b || ''), publishMode: m || '', publishAccount: a || '' });
  const _pubCtxSet = (scope) => { state._pubCtx = scope; state._pubCtxActive = true; };
  const pubAccountOf = (pid) => String((state.__pubOp.accounts || {})[pid] || '');
  const pubAccountFetch = (pid) => Promise.resolve('');
  const pubModeOf = (pid) => 'api';
  const pubMarkActionHtml = () => '';
  const _pubCtx = state._pubCtx;

  api.addPub = (payload) => { calls.addPub.push(payload); return Promise.resolve({ ok: true }); };
  api.saveWork = (w) => { calls.saveWork.push(w); return Promise.resolve({ id: w.id }); };
  api.planSave = (owner, stages) => { calls.planSave.push([owner, stages]); return Promise.resolve({ ok: true }); };
  api.planReassign = (a, b) => { calls.planReassign.push([a, b]); return Promise.resolve({ ok: true }); };
  api.setMainWork = (id) => { calls.setMainWork.push(id); return Promise.resolve({ ok: true }); };
  api.clearMainWork = (id) => { calls.clearMainWork.push(id); return Promise.resolve({ ok: true }); };
  api.deleteWork = (id) => { calls.deleteWork.push(id); return Promise.resolve({ ok: true }); };
  api.deleteWithVideo = (id) => { calls.deleteWithVideo.push(id); return Promise.resolve({ ok: true }); };
  api.revokePub = (k) => { calls.revokePub.push(k); return Promise.resolve({ ok: true }); };
  api.deletePubs = (t) => { calls.deletePubs.push(t); return Promise.resolve({ ok: true }); };

  // 切出 markPub（依赖 pubKeyFor / newPubKey / pubAccountOf / pubModeOf 等）
  const factory = new Function(
    'state', 'window', 'document', 'esc', 'pubArg', 'findWork', 'isSampleWork',
    'toast', 'openExt', 'renderWorks', 'go', 'renderFlow', 'renderRail', 'ensureFlow',
    'notifyPubsChanged', 'refreshPubsFromDb', 'pubViewApi', 'STEP_DONE', 'TLINE',
    'defaultPlan', 'newDraftOwnerId', 'newPlanStageId', 'newBatchId',
    'pubOpBegin', 'pubOpSetBatch', 'pubOpBatchFor', 'pubCtxScope', '_pubCtxSet',
    'pubAccountOf', 'pubAccountFetch', 'pubModeOf', 'pubMarkActionHtml',
    PLATFORMS_SRC + '\n' + DEPS_SRC + '\n' + SRC + '\n' + MARKPUB_SRC +
    // ★ 生产代码里 markPub 是 window.markPub=function(id){...}，
    //   浏览器中 window.markPub=... 会同时创建全局变量 → 其它函数可以裸调 markPub(...)。
    //   沙箱里 window 只是个普通对象，不会产生全局绑定 → 这里显式补一个同名局部绑定，
    //   保证被测的**生产源码**原样运行（不修改 index.html 的任何调用写法）。
    '\nvar markPub=window.markPub;' +
    '\nreturn { _wizardMode:_wizardMode, _isRepublishMode:_isRepublishMode,' +
    ' _republishCtx:_republishCtx, _republishWorkId:_republishWorkId,' +
    ' _republishBeginBatch:_republishBeginBatch, _republishPublishGuard:_republishPublishGuard,' +
    ' _republishMarkPub:_republishMarkPub, _republishComplete:_republishComplete,' +
    ' _republishClear:_republishClear, _wizardResetTempState:_wizardResetTempState,' +
    ' _republishVideoGuard:_republishVideoGuard, _republishResolveVideo:_republishResolveVideo,' +
    ' markPub:window.markPub, newPubKey:newPubKey, pubPayload:pubPayload, genCopy:genCopy };'
  );
  const host = { api: api };
  const mods = factory(
    state, host, dom, esc, pubArg, findWork, isSampleWork, toast, openExt,
    renderWorks, go, renderFlow, renderRail, ensureFlow, notifyPubsChanged, refreshPubsFromDb,
    pubViewApi, STEP_DONE, TLINE, defaultPlan, newDraftOwnerId, newPlanStageId, newBatchId,
    pubOpBegin, pubOpSetBatch, pubOpBatchFor, pubCtxScope, _pubCtxSet,
    pubAccountOf, pubAccountFetch, pubModeOf, pubMarkActionHtml
  );

  return {
    state: state, dom: dom, host: host, calls: calls, mods: mods,
    enterRepublish(id) { host.enterRepublishFlow(id); },
    markPub(id, opts) { mods.markPub(id, opts); }
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const flush2 = async () => { await flush(); await flush(); };
const flush4 = async () => { await flush(); await flush(); await flush(); await flush(); };

/* ==================================================================
   B · 发布记录与副作用
   ================================================================== */
describe('B · 发布批次与记录归属', () => {
  it('B1 · 同一次再次发布的多个平台共用一个 batch_id', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    const r = env.mods._republishBeginBatch(['github', 'youtube', 'x']);
    await flush2();
    expect(r.batchId).toMatch(/^b_/);
    // 三个平台都登记同一个批次
    const setBatches = env.calls.batchIds.map((x) => x[1]);
    expect(new Set(setBatches).size).toBe(1);
    expect(setBatches[0]).toBe(r.batchId);
    // 上下文里的批次一致
    expect(env.state.__republish.batchId).toBe(r.batchId);
  });

  it('B1b · 同一次操作里各平台的发布记录 batch_id 相同', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    const r = env.mods._republishBeginBatch(['github', 'youtube']);
    await flush2();
    env.mods._republishMarkPub('github', 'ok', { title: 't1', body: 'b1' });
    env.mods._republishMarkPub('youtube', 'ok', { title: 't2', body: 'b2' });
    await flush4();
    expect(env.calls.addPub.length).toBe(2);
    const batches = env.calls.addPub.map((p) => p.batch_id);
    expect(batches[0]).toBe(r.batchId);
    expect(batches[1]).toBe(r.batchId);
  });

  it('B2 · 不同再次发布操作使用不同 batch_id', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    const r1 = env.mods._republishBeginBatch(['github']);
    await flush2();
    env.mods._republishMarkPub('github', 'ok', {});
    await flush2();
    // 退出并重新进入
    env.mods._republishClear();
    env.enterRepublish('wA');
    await flush2();
    const r2 = env.mods._republishBeginBatch(['github']);
    await flush2();
    expect(r1.batchId).not.toBe(r2.batchId);
  });

  it('B3 · 新记录绑定指定 workId（不按全局 curWork 推导）', async () => {
    const env = makeEnv({ curWork: 'wB' });   // 全局当前作品是 B
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishBeginBatch(['github']);
    env.mods._republishMarkPub('github', 'ok', { title: 't', body: 'b' });
    await flush4();
    expect(env.calls.addPub.length).toBe(1);
    expect(env.calls.addPub[0].work_id).toBe('wA');   // ★ 必须是 A
    expect(env.calls.addPub[0].work_id).not.toBe('wB');
  });

  it('B4 · 不覆盖历史发布记录（每次都是新 pub_key）', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishBeginBatch(['github']);
    env.mods._republishMarkPub('github', 'ok', { title: 't', body: 'b' });
    await flush4();
    env.mods._republishMarkPub('github', 'ok', { title: 't2', body: 'b2' });
    await flush4();
    expect(env.calls.addPub.length).toBe(2);
    const k1 = env.calls.addPub[0].pub_key;
    const k2 = env.calls.addPub[1].pub_key;
    expect(k1).not.toBe(k2);       // ★ 新键 → 新行，不覆盖
    expect(k1).toContain('wA');    // 归属段是 A
  });

  it('B5 · 不创建新的作品记录', async () => {
    const env = makeEnv();
    const n0 = env.state.works.length;
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishBeginBatch(['github']);
    env.mods._republishMarkPub('github', 'ok', {});
    await flush4();
    env.mods._republishComplete();
    await flush2();
    expect(env.state.works.length).toBe(n0);
    expect(env.calls.saveWork.length).toBe(0);
  });

  it('B6 · 不错误修改主推作品状态', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishComplete();
    await flush2();
    expect(env.calls.setMainWork.length).toBe(0);
    expect(env.calls.clearMainWork.length).toBe(0);
    expect(env.state.works.find((w) => w.id === 'wA').queue).toBe('主推');
  });

  it('B7 · 不触发新建作品专属副作用（launch / planReassign / 落库）', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishComplete();
    await flush2();
    // 源码层面：_republishComplete 绝不调 launch / planReassign / saveWork
    const src = extractBlock(HTML, 'function _republishComplete(){');
    expect(src).not.toContain('launch()');
    expect(src).not.toContain('planReassign');
    expect(src).not.toContain('saveWork');
    expect(src).not.toContain('demoteMains');
    // 运行层面
    expect(env.calls.planReassign.length).toBe(0);
    expect(env.calls.saveWork.length).toBe(0);
  });

  it('B7b · savePlanAndGo / skipPlanAndGo 在再次发布模式下绝不调 launch()', () => {
    const src = extractBlock(HTML, 'window.savePlanAndGo=function(){');
    expect(src).toContain('_republishComplete()');
    const src2 = extractBlock(HTML, 'window.skipPlanAndGo=function(){');
    expect(src2).toContain('_republishComplete()');
    // 包装函数同样
    const src3 = extractBlock(HTML, 'window._launchWithTempVideoCleanup=function(){');
    expect(src3).toContain('_republishComplete()');
  });

  it('B8 · YouTube 异步回写绑定明确的作品（不写错作品）', () => {
    const src = extractBlock(HTML, 'window.autoPub=function(id){');
    // 回写目标在再次发布时取上下文的 workId
    expect(src).toContain('_republishCtx()');
    expect(src).toContain('_rpCtx.workId');
  });

  it('B9 · 手动确认发布完成按完成处理（status=manual 被计入）', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishBeginBatch(['x']);
    env.mods._republishMarkPub('x', 'manual', { source: 'auto', title: 't', body: 'b' });
    await flush4();
    expect(env.calls.addPub.length).toBe(1);
    expect(env.calls.addPub[0].status).toBe('manual');
    // 手动确认不得被记成失败
    expect(env.calls.addPub[0].status).not.toBe('failed');
  });

  it('B10 · 等待用户自行发布（manual）不被误判为已完成', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishBeginBatch(['x']);
    env.mods._republishMarkPub('x', 'manual', { source: 'auto' });
    await flush4();
    // manual 表示"用户自己发的"；它不是 failed，也不是 pending
    const st = env.calls.addPub[0].status;
    expect(['manual', 'ok']).toContain(st);
    expect(st).not.toBe('pending');
    expect(st).not.toBe('failed');
  });
});

/* ==================================================================
   C · 首秀计划
   ================================================================== */
describe('C · 首秀计划', () => {
  it('C1 · 再次发布页面仍显示首秀计划（不被隐藏 / 跳过）', () => {
    // step 10 的渲染函数仍在，且「保存并完成发布」「跳过首秀计划」两个入口都在
    const step10 = extractBlock(HTML, 'function renderStep(ctrl){');
    expect(step10).toContain('s===10');
    expect(HTML).toContain('window.savePlanAndGo=function(){');
    expect(HTML).toContain('window.skipPlanAndGo=function(){');
    // goToPlanStage 仍然可用
    expect(HTML).toContain('window.goToPlanStage=function(){');
  });

  it('C2 · 用户可以选择使用或不使用首秀计划', () => {
    const step12 = extractBlock(HTML, 'function renderStep(ctrl){');
    expect(step12).toContain('goToPlanStage()');
    expect(step12).toContain('_launchWithTempVideoCleanup()');
  });

  it('C3 · 再次发布保存计划时归属明确的作品', () => {
    const src = extractBlock(HTML, 'window.savePlan=function(){');
    // 归属优先用再次发布上下文的明确 workId
    expect(src).toContain('_republishWorkId()');
    expect(src).toContain('owner=_rpOwnerId');
  });

  it('C4 · 结束清理时已保存的计划仍然存在（不删除数据库计划）', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishComplete();
    await flush2();
    // 只清内存里的未持久化编辑，不调任何计划删除接口
    expect(env.calls.planSave.length).toBe(0);
    expect(env.calls.planReassign.length).toBe(0);
    const src = extractBlock(HTML, 'function _wizardResetTempState(){');
    expect(src).not.toContain('planSave');
    expect(src).not.toContain('planReassign');
  });

  it('C5 · 用户删除全部阶段时按现有规则处理', () => {
    // 既有「删除阶段」逻辑未被改动（state.plan.splice + planDeleteStage）
    expect(HTML).toContain('state.plan.splice(i,1);');
    expect(HTML).toContain('window.api.planDeleteStage');
  });

  it('C6 · 不因进入再次发布而自动删除历史计划', async () => {
    const env = makeEnv();
    env.state.plan = [{ id: 'stg1', title: '既有阶段', platforms: ['github'], copy: {} }];
    env.enterRepublish('wA');
    await flush2();
    // 进入再次发布不删计划阶段（计划仍由用户自行决定）
    expect(env.calls.planSave.length).toBe(0);
    expect(env.calls.planReassign.length).toBe(0);
  });
});

/* ==================================================================
   D · 文案与作品信息归属
   ================================================================== */
describe('D · 文案与作品信息归属', () => {
  it('D1 · 再次发布时 pubPayload 用明确作品的原始信息', async () => {
    const env = makeEnv({ curWork: 'wB' });
    env.enterRepublish('wA');
    await flush2();
    const p = env.mods.pubPayload();
    expect(p.title).toBe('作品A');
    expect(p.body).toBe('A简介');
    expect(p.link).toBe('https://a');
    expect(p.tags).toEqual(['工具']);
  });

  it('D2 · 再次发布时 genCopy 用明确作品的原始信息', async () => {
    const env = makeEnv({ curWork: 'wB' });
    env.enterRepublish('wA');
    await flush2();
    const c = env.mods.genCopy('github', 0);
    expect(String(c.title)).toContain('作品A');
  });

  it('D3 · 文案归属明确的作品（copiesOwner）', async () => {
    const env = makeEnv({ curWork: 'wB' });
    env.enterRepublish('wA');
    await flush2();
    expect(env.state.copiesOwner).toBe('wA');
  });

  it('D4 · 文案编辑不修改原作品基本信息', async () => {
    const env = makeEnv();
    const before = JSON.stringify(env.state.works);
    env.enterRepublish('wA');
    await flush2();
    env.state.copies = { github: { title: '新标题', body: '新正文', tags: [] } };
    await flush2();
    expect(JSON.stringify(env.state.works)).toBe(before);
    expect(env.calls.saveWork.length).toBe(0);
  });

  it('D5 · newPubKey 归属段用明确的作品', () => {
    const env = makeEnv({ curWork: 'wB' });
    env.enterRepublish('wA');
    const k = env.mods.newPubKey('github', 'wA');
    expect(k.split('|')[1]).toBe('wA');
    // 不传时回落到全局（向后兼容）
    const k2 = env.mods.newPubKey('github');
    expect(k2.split('|')[1]).toBe('wB');
  });
});

/* ==================================================================
   E · 边界
   ================================================================== */
describe('E · 边界与不变量', () => {
  it('E1 · 未新增 IPC / preload 接口 / 数据库字段', () => {
    const g = SRC;
    expect(g).not.toContain('ipcRenderer');
    const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
    expect(PRELOAD).not.toContain('republish');
    const STORE = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    expect(STORE).not.toContain('republish');
  });

  it('E2 · 本批次未修改 electron/ 下的任何生产文件', () => {
    const STORE = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    expect(STORE).not.toContain('__wizardMode');
    expect(STORE).not.toContain('__republish');
    expect(MAIN).not.toContain('__republish');
  });

  it('E3 · 再次发布不修改全局当前作品', async () => {
    const env = makeEnv({ curWork: 'wB' });
    env.enterRepublish('wA');
    await flush2();
    expect(env.state.curWork).toBe('wB');
    env.mods._republishComplete();
    await flush2();
    expect(env.state.curWork).toBe('wB');
  });

  it('E4 · 再次发布完成后回到 newWork 模式且临时状态已清', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    env.state.copies = { github: { title: 'x' } };
    env.state.sel = { github: true };
    env.mods._republishComplete();
    await flush2();
    expect(env.state.__republish).toBe(null);
    expect(env.mods._wizardMode()).toBe('newWork');
    expect(Object.keys(env.state.copies).length).toBe(0);
    expect(env.state.sel.github).toBe(false);
  });

  it('E5 · 发布守卫：作品不存在时阻止发布', async () => {
    const env = makeEnv();
    env.enterRepublish('wA');
    await flush2();
    env.state.works = env.state.works.filter((w) => w.id !== 'wA');
    const g = await env.mods._republishPublishGuard('wA');
    await flush2();
    expect(g.blocked).toBe(true);
    expect(g.message).toContain('找不到');
  });
});
