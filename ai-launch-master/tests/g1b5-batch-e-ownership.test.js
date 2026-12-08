'use strict';

// Rokit · G1-5 批次 E · 再次发布归属与跨会话状态 —— 定向测试
//
// 跑的真实生产代码（全部从 index.html / electron/main.js 源码按花括号配平切出后执行，
//   **不复制实现、不改写被测逻辑**）：
//
//   渲染层（index.html）：
//     function _curVideoOwnerKey()            归属键（新建作品的草稿归属规则）
//     function _videoArchiveOwner()            ★ 批次 E 新增：归档归属解析
//     function _archiveFinalVideoAfterPublish()成品视频归档（真正写 finalVideo 映射）
//     function _resolveFinalVideoForManualArchive()
//     function _archiveFinalVideoOnManualSuccess()
//     function _rebindArchiveToSettledWork()
//     function _releaseDraftMappingAfterRebind()
//     window.enterRepublishFlow()              再次发布入口（明确携带 workId）
//     var _pubCtx / function _pubCtxSet() / function _pubCtxSetOwner()
//     function pubCtxScope()                   发布作用域（明确区分三种 workId 语义）
//     function _pubCtxSessionAlive()
//     function _wizardMode() / _isRepublishMode()
//     function _wizardSession() / _wizardSessionBegin() / _wizardSessionAlive()
//     function _wizardToken() / _wizardTokenAlive() / _wizardWriteAlive()
//     function _republishCtx() / _republishWorkId() / _republishProjectOf()
//     function _republishResolveVideo()
//     function _republishBeginBatch() / _republishMarkPub()
//     window.markPub()                         发布记录归属与批次
//     window.savePlan() / window.planTransferAfterSave()
//     function planStagePayload()
//
//   主进程（electron/main.js）：
//     function archiveFinalVideoForWork()      → store.upsertSettingKv('finalVideo:'+id, path)
//
// 覆盖《G1-5 批次 E 实施命令》第九节 E1～E10：
//   E1  A 再次发布 + 全局 curWork 指向 B → 视频只归档到 A
//   E2  B 已有最终视频映射 → B 的映射不被覆盖
//   E3  A 再次发布后进入新建作品 → 新上下文不残留 A 的 workId
//   E4  新建作品执行 markPub → 发布记录归属新建流程上下文（绝不是 A）
//   E5  新建作品后再次发布 B → 发布记录正确关联 B
//   E6  planOwnerId 残留 → 不干扰再次发布视频归档目标
//   E7  旧会话 savePlan 延迟返回 → 不污染新会话的 planDirty 和计划状态
//   E8  旧会话 planTransferAfterSave 延迟返回 → 不产生错误归属或错误 reassign
//   E9  正常新建作品流程 → 原有归属和发布逻辑不退化
//   E10 正常再次发布流程 → 指定 workId、最终视频、batchId 规则不退化
//
// ★ 测试环境边界：
//   Node 环境（vitest environment:'node'），仓库内无 jsdom / happy-dom / linkedom
//   → 本测试使用**最小 DOM 替身**。
//   文件系统写入只发生在 os.tmpdir() 的隔离目录；**绝不**触碰生产 work-videos/
//   与生产数据库 .userdata/ai-launch-master.db。

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
// 默认读仓库里的 index.html；
// ROKIT_INDEX_HTML 仅供「修复前基线复现」使用（把批次 E 的修复反向回退后的副本喂进来，
//   用来证明本文件的新用例确实能抓住这批缺陷）—— 正常回归时**不要**设置该环境变量。
const HTML_PATH = process.env.ROKIT_INDEX_HTML || path.join(ROOT, 'index.html');
const HTML = fs.readFileSync(HTML_PATH, 'utf8').replace(/\r\n/g, '\n');
const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

// ---------- 按花括号配平切出函数体 ----------
function extractFn(src, header) {
  const start = src.indexOf(header);
  if (start < 0) throw new Error('源码中找不到：' + header);
  const open = src.indexOf('{', start);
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

// ---------- 可选抽取（批次 E 新增的函数在「修复前基线」里不存在 → 抽不到时留空） ----------
function extractFnOpt(src, header) {
  if (src.indexOf(header) < 0) return '';
  return extractFn(src, header);
}

// ---------- 从源码里切出一个 `var X = [ ... ];` 数组字面量 ----------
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

const PLATFORMS_SRC = extractArray(HTML, 'var PLATFORMS=[');

// =========================================================================
// 被测的渲染层生产源码
// =========================================================================
const CTX_SRC = [
  extractFn(HTML, 'function _wizardMode(){'),
  extractFn(HTML, 'function _isRepublishMode(){'),
  extractFn(HTML, 'function _wizardSession(){'),
  extractFn(HTML, 'function _wizardSessionBegin(){'),
  extractFn(HTML, 'function _wizardSessionAlive(session){'),
  extractFn(HTML, 'function _wizardToken(){'),
  extractFn(HTML, 'function _wizardTokenAlive(token){'),
  extractFnOpt(HTML, 'function _wizardWriteAlive(token){'),
  extractFn(HTML, 'function _republishCtx(){'),
  extractFn(HTML, 'function _republishWorkId(){'),
  extractFn(HTML, 'function _republishProjectOf(workId){'),
  extractFn(HTML, 'function _republishResolveVideo(workId, session){'),
  extractFn(HTML, 'window.enterRepublishFlow=function(workId){'),
  extractFn(HTML, 'function _republishBeginBatch(platformIds){'),
  extractFn(HTML, 'function _republishMarkPub(platformId, status, opts){'),
  // ★ 批次 E：发布上下文（归属语义）
  extractFn(HTML, "var _pubCtx={ batchId:'', publishMode:'', publishAccount:'' };"),
  extractFn(HTML, 'function _pubCtxSet(scope){'),
  extractFnOpt(HTML, 'function _pubCtxSetOwner(workId){'),
  extractFn(HTML, 'function pubCtxScope(batchId,publishMode,publishAccount){'),
  extractFn(HTML, 'function _pubCtxSessionAlive(token){'),
  // ★ 批次 E：成品视频归档
  extractFn(HTML, 'function _curVideoOwnerKey(){'),
  extractFn(HTML, 'function _workVideoDiag(stage, data){'),
  extractFnOpt(HTML, 'function _videoArchiveOwner(explicitOwner){'),
  extractFn(HTML, 'function _archiveFinalVideoAfterPublish(videoPath, ownerKey){'),
  extractFn(HTML, 'function _resolveFinalVideoForManualArchive(){'),
  extractFn(HTML, 'function _archiveFinalVideoOnManualSuccess(){'),
  extractFn(HTML, 'function _rebindArchiveToSettledWork(workId, fromOwner){'),
  extractFn(HTML, 'function _releaseDraftMappingAfterRebind(draftOwner, workId, expectedPath, archiveResult){'),
  // 计划保存（跨会话守卫）
  extractFn(HTML, 'function planStagePayload(it){'),
  extractFn(HTML, 'window.savePlan=function(){'),
  extractFn(HTML, 'window.planTransferAfterSave=function(w,fromOwner,needsMove){')
].join('\n');

// markPub 依赖的**真实生产函数**（同样从源码切出，不复制实现）
const MARKPUB_SRC = [
  extractFn(HTML, 'function newPubKey(pid){'),
  extractFn(HTML, 'function manualPubKey(pid,scope,opId){'),
  extractFn(HTML, 'function findReusablePubKey(pid,workId,scope){'),
  extractFn(HTML, 'function pubKeyFor(pid,workId,status,opts,scope){'),
  extractFn(HTML, 'window.markPub=function(id){')
].join('\n');

const DEPS_SRC = [
  extractFn(HTML, 'function pf(id){'),
  extractFn(HTML, 'function nowHM(){'),
  extractFn(HTML, 'function hash(s){'),
  extractFn(HTML, 'function pick(arr,seed){'),
  extractFn(HTML, 'function publishModeOfCall(opts,platformId,status){'),
  extractFn(HTML, 'function manualScopeId(workId){'),
  extractFn(HTML, 'function newCopiesBatchId(){'),
  extractFn(HTML, 'function newManualOpId(){'),
  extractFn(HTML, 'function isManualMarkPubKey(key){'),
  extractFn(HTML, 'function persistMarkedPub(payload,rollback){'),
  extractFn(HTML, 'function rememberPendingPub(scope,pubKey){'),
  extractFn(HTML, 'function pushMilestoneIfFirst(){'),
  extractFn(HTML, 'function pubPayload(){'),
  extractFn(HTML, 'function genCopy(pid,seed){')
].join('\n');

// ---------- 最小 DOM 替身 ----------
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

const flush = () => new Promise((r) => setTimeout(r, 0));
const flush2 = async () => { await flush(); await flush(); };
const flush4 = async () => { await flush(); await flush(); await flush(); await flush(); };

// 未来时间（计划的执行时间必须晚于当前时间）
function futureIso(hours) {
  return new Date(Date.now() + (hours || 48) * 3600 * 1000).toISOString();
}
function stage(id, title) {
  return {
    id: id,
    title: title || id,
    desc: '',
    scheduledAt: futureIso(48),
    platforms: ['github'],
    copy: {}
  };
}

// =========================================================================
// 通用渲染层环境（含真实的发布上下文 + 归档 + 计划保存 + markPub）
// =========================================================================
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
    planOwnerId: o.planOwnerId === undefined ? '' : o.planOwnerId,
    planDraftOwner: o.planDraftOwner === undefined ? '' : o.planDraftOwner,
    platforms: { github: false, youtube: false, wechat: false, xiaohongshu: false, x: false, producthunt: false },
    sel: { github: false, youtube: false, wechat: false, xiaohongshu: false, x: false, producthunt: false },
    plan: JSON.parse(JSON.stringify(o.plan || [])),
    planDirty: !!o.planDirty,
    __wizardMode: 'newWork', __wizardSession: 0, __republish: null,
    __captionFinalVideo: o.captionFinalVideo || null,
    __lastArchive: null,
    // markPub 需要
    pubLog: [], pubKeyMap: {}, __pubOp: { batchId: '', accounts: {}, batchByPlatform: {}, accountPromises: {}, single: false },
    // 必须保留的持久化数据
    kpis: { pub: 1 }, pubByPlatform: { github: 1 }, milestones: [], channels: [], settings: {}, voiceProfiles: [{ id: 'vp' }]
  };

  const dom = makeDom();
  const calls = {
    addPub: [], saveWork: [], planSave: [], planReassign: [],
    archive: [], getFinalVideo: [], release: [], pending: [], flushPending: [],
    renderPlanCenter: 0, toasts: [], batchIds: []
  };
  const api = o.api || {};

  const esc = (s) => String(s == null ? '' : s);
  const pubArg = (s) => esc(JSON.stringify(String(s == null ? '' : s)));
  const findWork = (id) => (state.works || []).find((w) => w.id === id) || null;
  const isSampleWork = (id) => String(id || '').indexOf('sample_') === 0;
  const toast = (m, k) => { calls.toasts.push({ msg: String(m), kind: k }); };
  const openExt = () => {};
  const renderWorks = () => {};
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
  const pubAccountOf = (pid) => String((state.__pubOp.accounts || {})[pid] || '');
  const pubAccountFetch = (pid) => Promise.resolve('');
  const pubModeOf = (pid) => 'api';
  const pubMarkActionHtml = () => '';
  const renderPlanCenter = () => { calls.renderPlanCenter += 1; };
  const flushPendingPubWork = (workId, scopes) => { calls.flushPending.push({ workId, scopes }); };

  if (!api.addPub) api.addPub = (payload) => { calls.addPub.push(payload); return Promise.resolve({ ok: true }); };
  if (!api.saveWork) api.saveWork = (w) => { calls.saveWork.push(w); return Promise.resolve({ id: w.id }); };
  if (!api.planSave) api.planSave = (owner, stages) => { calls.planSave.push([owner, stages]); return Promise.resolve({ ok: true }); };
  if (!api.planReassign) api.planReassign = (a, b) => { calls.planReassign.push([a, b]); return Promise.resolve({ ok: true }); };
  if (!api.workVideoArchive) {
    api.workVideoArchive = (workId, videoPath) => {
      calls.archive.push({ workId, videoPath });
      return Promise.resolve(o.archiveResult || { ok: true, path: videoPath });
    };
  }
  if (!api.planGetFinalVideo) {
    api.planGetFinalVideo = (id) => {
      calls.getFinalVideo.push(id);
      return Promise.resolve(o.getFinalVideo || { ok: false, error: 'no-final-video' });
    };
  }
  if (!api.workVideoReleaseDraftMapping) {
    api.workVideoReleaseDraftMapping = (draftOwner, workId, expectedPath) => {
      calls.release.push({ draftOwner, workId, expectedPath });
      return Promise.resolve({ ok: true, released: true });
    };
  }

  const factory = new Function(
    'state', 'window', 'document', 'esc', 'pubArg', 'findWork', 'isSampleWork',
    'toast', 'openExt', 'renderWorks', 'go', 'renderFlow', 'renderRail', 'ensureFlow',
    'notifyPubsChanged', 'refreshPubsFromDb', 'pubViewApi', 'STEP_DONE', 'TLINE',
    'defaultPlan', 'newDraftOwnerId', 'newPlanStageId', 'newBatchId',
    'pubOpBegin', 'pubOpSetBatch', 'pubOpBatchFor',
    'pubAccountOf', 'pubAccountFetch', 'pubModeOf', 'pubMarkActionHtml',
    'renderPlanCenter', 'flushPendingPubWork', 'console',
    PLATFORMS_SRC + '\n' + DEPS_SRC + '\n' + CTX_SRC + '\n' + MARKPUB_SRC +
    // ★ 沙箱里 window 只是普通对象 → 显式补一个同名局部绑定，
    //   保证被测的**生产源码**原样运行（不修改 index.html 的任何调用写法）。
    '\nvar markPub=window.markPub;' +
    '\nreturn {'
    + ' _wizardMode:_wizardMode, _isRepublishMode:_isRepublishMode,'
    + ' _wizardSession:_wizardSession, _wizardSessionBegin:_wizardSessionBegin,'
    + ' _wizardToken:_wizardToken,'
    + ' _wizardWriteAlive:(typeof _wizardWriteAlive===\'function\')?_wizardWriteAlive:null,'
    + ' _republishCtx:_republishCtx, _republishWorkId:_republishWorkId,'
    + ' _republishBeginBatch:_republishBeginBatch, _republishMarkPub:_republishMarkPub,'
    + ' _pubCtx:_pubCtx, _pubCtxSet:_pubCtxSet,'
    + ' _pubCtxSetOwner:(typeof _pubCtxSetOwner===\'function\')?_pubCtxSetOwner:null,'
    + ' pubCtxScope:pubCtxScope,'
    + ' archiveOwner:(typeof _videoArchiveOwner===\'function\')?_videoArchiveOwner:null,'
    + ' archive:_archiveFinalVideoAfterPublish,'
    + ' resolveManual:_resolveFinalVideoForManualArchive,'
    + ' manualSuccess:_archiveFinalVideoOnManualSuccess, rebind:_rebindArchiveToSettledWork,'
    + ' markPub:window.markPub, savePlan:window.savePlan,'
    + ' planTransferAfterSave:window.planTransferAfterSave };'
  );
  const host = { api: api };
  const quietConsole = { log: function () {}, warn: function () {}, error: function () {} };
  const mods = factory(
    state, host, dom, esc, pubArg, findWork, isSampleWork, toast, openExt,
    renderWorks, go, renderFlow, renderRail, ensureFlow, notifyPubsChanged, refreshPubsFromDb,
    pubViewApi, STEP_DONE, TLINE, defaultPlan, newDraftOwnerId, newPlanStageId, newBatchId,
    pubOpBegin, pubOpSetBatch, pubOpBatchFor,
    pubAccountOf, pubAccountFetch, pubModeOf, pubMarkActionHtml,
    renderPlanCenter, flushPendingPubWork, quietConsole
  );

  return {
    state, dom, host, calls, mods,
    enterRepublish(id) { host.enterRepublishFlow(id); },
    markPub(id, opts) { return mods.markPub(id, opts); },
    pubCtx() { return mods._pubCtx; }
  };
}

// =========================================================================
// 主进程：真实源码的归档写入（finalVideo:<workId> 映射）
// =========================================================================
function loadArchiveFns(store, ud) {
  const src = [
    "const FINAL_VIDEO_KEY_PREFIX = 'finalVideo:';",
    "var logger = { info: function(){}, warn: function(){}, error: function(){} };",
    extractFn(MAIN, 'function _workVideoDiag(stage, data) {'),
    extractFn(MAIN, 'function _workVideoDiagError(stage, data) {'),
    extractFn(MAIN, 'function managedFinalVideoRoots()'),
    extractFn(MAIN, 'function isInsideManagedFinalDir(resolvedPath, roots)'),
    extractFn(MAIN, 'function resolveFinalVideoFile(filePath)'),
    extractFn(MAIN, 'function normalizeVideoOwnerId(workId)'),
    extractFn(MAIN, 'function workVideosDir()'),
    extractFn(MAIN, 'function _fileSha256(filePath)'),
    extractFn(MAIN, 'function _findArchivedBySha256(sha, dir, srcSize)'),
    extractFn(MAIN, 'function _uniqueArchivePath(dir, fileName)'),
    extractFn(MAIN, 'function archiveFinalVideoForWork(workId, videoPath)')
  ].join('\n');
  const factory = new Function(
    'app', 'fs', 'path', 'store', 'crypto', 'paths',
    src + '\nreturn { archiveFinalVideoForWork: archiveFinalVideoForWork };'
  );
  return factory({ getPath: function () { return ud; } }, fs, path, store, crypto,
    require(path.join(ROOT, 'electron', 'paths.js')));
}

function makeStore() {
  const kv = {};
  return {
    kv,
    listWorks: function () { return [{ id: 'wA' }, { id: 'wB' }]; },
    getSettingKv: function (k) { return kv[k] === undefined ? null : kv[k]; },
    upsertSettingKv: function (k, v) { kv[k] = String(v); return true; },
    deleteSettingKv: function (k) { delete kv[k]; return { ok: true }; },
    _listSettingKv: function (prefix) {
      return Object.keys(kv)
        .filter(function (k) { return k.indexOf(prefix) === 0; })
        .map(function (k) { return { k: k, v: kv[k] }; });
    }
  };
}

// =========================================================================
// E1 / E2 / E6 · 成品视频归档的归属（渲染层真实函数 + 主进程真实函数）
// =========================================================================
describe('E1 / E2 / E6 · 再次发布的成品视频归档归属', () => {
  let ud = '';
  let finalDir = '';
  let workDir = '';
  let srcA = '';
  let srcB = '';

  beforeEach(function () {
    ud = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-g1b5e-archive-'));
    finalDir = path.join(ud, 'temp', 'videos', 'final');
    workDir = path.join(ud, 'work-videos');
    fs.mkdirSync(finalDir, { recursive: true });
    srcA = path.join(finalDir, 'final-A.mp4');
    srcB = path.join(finalDir, 'final-B.mp4');
    fs.writeFileSync(srcA, Buffer.from('BYTES-A-' + 'a'.repeat(64)));
    fs.writeFileSync(srcB, Buffer.from('BYTES-B-' + 'b'.repeat(64)));
  });

  afterEach(function () {
    try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_e) {}
  });

  // 进入「再次发布 A」的真实上下文（全局 curWork 指向 B，planOwnerId 残留）
  function enterRepublishA(env, opts) {
    const o = opts || {};
    env.state.curWork = o.curWork === undefined ? 'wB' : o.curWork;
    env.state.planOwnerId = o.planOwnerId === undefined ? 'draft_stale' : o.planOwnerId;
    env.enterRepublish('wA');
    return env;
  }

  it('E1 · A 再次发布 + 全局 curWork=B + planOwnerId 残留 → 视频只归档到 A', async () => {
    const store = makeStore();
    const { archiveFinalVideoForWork } = loadArchiveFns(store, ud);
    const env = makeEnv({
      curWork: 'wB',
      planOwnerId: 'draft_stale'
    });
    // 渲染层 → 主进程：真实链路（finalVideo:<workId> 映射）
    env.host.api.workVideoArchive = (workId, videoPath) => {
      env.calls.archive.push({ workId, videoPath });
      return Promise.resolve(archiveFinalVideoForWork(workId, videoPath));
    };
    enterRepublishA(env);

    const r = await env.mods.archive(srcA);
    expect(r.ok).toBe(true);
    // ★ 归档归属必须是 A（绝不能是 B / draft_stale）
    expect(env.calls.archive.length).toBe(1);
    expect(env.calls.archive[0].workId).toBe('wA');
    // 主进程写出的映射：finalVideo:wA
    expect(store.getSettingKv('finalVideo:wA')).toBeTruthy();
    expect(String(store.getSettingKv('finalVideo:wA'))).toMatch(/work-videos/);
    // 绝不能写到 B
    expect(store.getSettingKv('finalVideo:wB')).toBe(null);
    expect(store.getSettingKv('finalVideo:draft_stale')).toBe(null);
    // 归档文件确实落在 work-videos/ 下
    const files = fs.readdirSync(workDir).filter((f) => /\.mp4$/.test(f));
    expect(files.length).toBe(1);
  });

  it('E2 · B 已有最终视频映射 → B 的映射不被覆盖', async () => {
    const store = makeStore();
    const { archiveFinalVideoForWork } = loadArchiveFns(store, ud);
    // B 已有自己的成品视频映射
    const bArchived = path.join(workDir, 'final-B-existing.mp4');
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(bArchived, Buffer.from('BYTES-B-EXISTING-' + 'b'.repeat(64)));
    store.upsertSettingKv('finalVideo:wB', bArchived);

    const env = makeEnv({ curWork: 'wB', planOwnerId: 'draft_stale' });
    env.host.api.workVideoArchive = (workId, videoPath) => {
      env.calls.archive.push({ workId, videoPath });
      return Promise.resolve(archiveFinalVideoForWork(workId, videoPath));
    };
    enterRepublishA(env);

    const r = await env.mods.archive(srcA);
    expect(r.ok).toBe(true);
    // B 的映射原样保留
    expect(store.getSettingKv('finalVideo:wB')).toBe(bArchived);
    // A 拿到自己的那一份
    expect(store.getSettingKv('finalVideo:wA')).toBeTruthy();
    expect(store.getSettingKv('finalVideo:wA')).not.toBe(bArchived);
  });

  it('E6 · planOwnerId 残留（残留值 / 空值 / 其它作品）都不干扰再次发布的归档目标', async () => {
    for (const residual of ['draft_stale', '', 'wB', 'wZ']) {
      const store = makeStore();
      const { archiveFinalVideoForWork } = loadArchiveFns(store, ud);
      const env = makeEnv({ curWork: 'wB', planOwnerId: residual });
      env.host.api.workVideoArchive = (workId, videoPath) => {
        env.calls.archive.push({ workId, videoPath });
        return Promise.resolve(archiveFinalVideoForWork(workId, videoPath));
      };
      enterRepublishA(env, { planOwnerId: residual });

      const r = await env.mods.archive(srcA);
      expect(r.ok).toBe(true);
      expect(env.calls.archive[0].workId).toBe('wA');
      expect(store.getSettingKv('finalVideo:wA')).toBeTruthy();
      expect(store.getSettingKv('finalVideo:' + residual)).toBe(null);
      expect(store.getSettingKv('finalVideo:wB')).toBe(null);
    }
  });

  it('E1b · 手动确认发布成功的归档同样落到 A（绝不落到 B）', async () => {
    const store = makeStore();
    const { archiveFinalVideoForWork } = loadArchiveFns(store, ud);
    const env = makeEnv({
      curWork: 'wB',
      planOwnerId: 'draft_stale',
      // 再次发布上下文中解析出的成品视频（A 的那一份）
      getFinalVideo: { ok: true, path: srcA }
    });
    env.host.api.workVideoArchive = (workId, videoPath) => {
      env.calls.archive.push({ workId, videoPath });
      return Promise.resolve(archiveFinalVideoForWork(workId, videoPath));
    };
    enterRepublishA(env);
    await flush2();

    const r = await env.mods.manualSuccess();
    expect(r.ok).toBe(true);
    expect(env.calls.archive.length).toBe(1);
    expect(env.calls.archive[0].workId).toBe('wA');
    expect(env.calls.archive[0].videoPath).toBe(srcA);
    expect(store.getSettingKv('finalVideo:wA')).toBeTruthy();
    expect(store.getSettingKv('finalVideo:wB')).toBe(null);
    // 残留的 planOwnerId 绝不能触发「改挂到别的作品」
    expect(env.calls.release.length).toBe(0);
  });

  it('E1c · 没有明确目标作品时安全阻断归档（不猜测归属）', async () => {
    const env = makeEnv({ curWork: '', planOwnerId: '' });
    const r = await env.mods.archive(srcA);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('no-owner');
    expect(String(r.detail || '')).toBe('no-archive-target-owner');
    expect(env.calls.archive.length).toBe(0);
  });
});

// =========================================================================
// E3 / E4 / E5 / E9 / E10 · 跨会话的发布记录归属
// =========================================================================
describe('E3 / E4 / E5 / E9 / E10 · 再次发布与新建作品的发布记录归属', () => {
  it('E3 · A 再次发布 → 上下文关联 A → 退出 → 进入新建 → 新上下文不残留 A 的 workId', async () => {
    const env = makeEnv({ curWork: 'wB' });
    // ① 再次发布 A（真实入口 + 真实批次发布）
    env.enterRepublish('wA');
    await flush2();
    const batch = env.mods._republishBeginBatch(['github']);
    await flush2();
    env.mods._republishMarkPub('github', 'ok', { title: 't', body: 'b' });
    await flush4();
    expect(env.calls.addPub.length).toBe(1);
    expect(env.calls.addPub[0].work_id).toBe('wA');
    // 发布上下文已明确关联 A
    expect(env.pubCtx().workId).toBe('wA');
    expect(env.mods._republishWorkId()).toBe('wA');
    expect(batch.batchId).toMatch(/^b_/);

    // ② 退出再次发布
    env.state.__republish = null;
    env.state.__wizardMode = 'newWork';
    // ③ 进入新建作品（addWork 的真实行为：开启新会话）
    env.mods._wizardSessionBegin();
    // 新上下文**不残留** A 的 workId
    expect(env.pubCtx().workId).toBe('');
    // 新建流程捕获的作用域也明确表示「不属于任何作品」
    const scope = env.mods.pubCtxScope('b_new', 'api', '');
    expect(scope.workId).toBe('');
    env.mods._pubCtxSet(scope);
    expect(env.pubCtx().workId).toBe('');
  });

  it('E4 · 新建作品执行 markPub → 记录归属新建流程的草稿上下文（绝不是 A）', async () => {
    const env = makeEnv({ curWork: 'wB' });
    // ① 再次发布 A（真实入口 + 真实批次发布 → 上下文明确关联 A）
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishBeginBatch(['github']);
    await flush2();
    env.mods._republishMarkPub('github', 'ok', { title: 't', body: 'b' });
    await flush4();
    expect(env.calls.addPub.length).toBe(1);
    expect(env.calls.addPub[0].work_id).toBe('wA');

    // ② 退出再次发布 → 进入新建作品
    env.state.__republish = null;
    env.state.__wizardMode = 'newWork';
    env.mods._wizardSessionBegin();
    // 新建作品的活动草稿归属
    env.state.planOwnerId = 'draft_new';
    env.state.planDraftOwner = 'draft_new';
    env.state.curWork = null;

    const scope = env.mods.pubCtxScope('b_new', 'api', '');
    env.mods._pubCtxSet(scope);
    env.markPub('github', { status: 'ok', title: 't', body: 'b' });
    await flush4();

    expect(env.calls.addPub.length).toBe(2);
    const rec = env.calls.addPub[1];
    // ★ 绝不能挂到 A（上一轮再次发布的作品）
    //   修复前的实际表现：work_id === 'wA'
    expect(rec.work_id).not.toBe('wA');
    // 草稿尚未落库 → work_id 留空，交给既有待回填机制处理
    expect(rec.work_id).toBe('');
    // A 的历史记录不被修改 / 覆盖
    expect(env.calls.addPub[0].work_id).toBe('wA');
  });

  it('E5 · 新建作品后再次发布 B → 发布记录正确关联 B', async () => {
    const env = makeEnv({ curWork: 'wB' });
    // ① 先来一轮「再次发布 A」（制造上一轮的归属）
    env.enterRepublish('wA');
    await flush2();
    env.mods._republishBeginBatch(['github']);
    await flush2();
    env.mods._republishMarkPub('github', 'ok', { title: 'a', body: 'b' });
    await flush4();
    expect(env.calls.addPub.length).toBe(1);
    expect(env.calls.addPub[0].work_id).toBe('wA');

    // ② 新建作品流程
    env.state.__republish = null;
    env.state.__wizardMode = 'newWork';
    env.mods._wizardSessionBegin();
    env.state.planOwnerId = 'draft_new';
    env.state.planDraftOwner = 'draft_new';
    env.state.curWork = null;
    const scope = env.mods.pubCtxScope('b_new', 'api', '');
    env.mods._pubCtxSet(scope);
    env.markPub('github', { status: 'ok', title: 'new', body: 'b' });
    await flush4();
    expect(env.calls.addPub.length).toBe(2);
    expect(env.calls.addPub[1].work_id).toBe('');

    // ③ 再次发布 B
    env.state.__republish = null;
    env.state.__wizardMode = 'newWork';
    env.enterRepublish('wB');
    await flush2();
    const batch = env.mods._republishBeginBatch(['github']);
    await flush2();
    env.mods._republishMarkPub('github', 'ok', { title: 'again', body: 'b' });
    await flush4();

    expect(env.calls.addPub.length).toBe(3);
    // ★ 再次发布 B 的记录必须关联 B（绝不是 A，也不是新建那一轮的草稿）
    expect(env.calls.addPub[2].work_id).toBe('wB');
    expect(env.calls.addPub[2].batch_id).toBe(batch.batchId);
    // 前两轮的历史记录不被修改 / 覆盖
    expect(env.calls.addPub[0].work_id).toBe('wA');
    expect(env.calls.addPub[1].work_id).toBe('');
  });

  it('E9 · 正常新建作品流程：原有归属与发布逻辑不退化', async () => {
    const env = makeEnv({ curWork: '' });
    env.mods._wizardSessionBegin();
    // 新建作品的活动草稿
    env.state.planOwnerId = 'draft_flow';
    env.state.planDraftOwner = 'draft_flow';
    env.state.curWork = null;

    // 草稿阶段发布 → work_id 留空（待回填）
    env.markPub('github', { status: 'ok', title: 't', body: 'b' });
    await flush4();
    expect(env.calls.addPub.length).toBe(1);
    expect(env.calls.addPub[0].work_id).toBe('');

    // 作品落库后 → 归属切到真实作品 ID
    env.state.planOwnerId = 'wNEW';
    env.state.curWork = 'wNEW';
    env.state.works.push({ id: 'wNEW', name: '新作品', type: '工具', intro: '', url: '', next: '', queue: '', created_at: 'z' });
    env.markPub('youtube', { status: 'ok', title: 't2', body: 'b2' });
    await flush4();
    expect(env.calls.addPub.length).toBe(2);
    expect(env.calls.addPub[1].work_id).toBe('wNEW');
    // 历史记录不被改写
    expect(env.calls.addPub[0].work_id).toBe('');
  });

  it('E10 · 正常再次发布流程：指定 workId、最终视频、batchId 规则不退化', async () => {
    const env = makeEnv({ curWork: 'wB', planOwnerId: 'draft_stale' });
    env.enterRepublish('wA');
    await flush2();

    const batch = env.mods._republishBeginBatch(['github', 'youtube']);
    await flush2();
    expect(batch.batchId).toMatch(/^b_/);
    // 同批多平台共用一个批次
    const setBatches = env.calls.batchIds.map((x) => x[1]);
    expect(new Set(setBatches).size).toBe(1);
    expect(setBatches[0]).toBe(batch.batchId);

    env.mods._republishMarkPub('github', 'ok', { title: 't1', body: 'b1' });
    env.mods._republishMarkPub('youtube', 'ok', { title: 't2', body: 'b2' });
    await flush4();

    expect(env.calls.addPub.length).toBe(2);
    expect(env.calls.addPub[0].work_id).toBe('wA');
    expect(env.calls.addPub[1].work_id).toBe('wA');
    expect(env.calls.addPub[0].batch_id).toBe(batch.batchId);
    expect(env.calls.addPub[1].batch_id).toBe(batch.batchId);
    // 再次发布**不改写**全局 curWork
    expect(env.state.curWork).toBe('wB');
  });
});

// =========================================================================
// E7 / E8 · 跨会话的计划保存与归属转正
// =========================================================================
describe('E7 / E8 · 旧会话的异步返回不污染新会话', () => {
  function deferred() {
    let resolve = null;
    let reject = null;
    const p = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { p, resolve, reject };
  }

  it('E7 · 旧会话 savePlan 延迟返回 → 不污染新会话的 planDirty 和计划状态', async () => {
    const d = deferred();
    const api = {
      planSave: (owner, stages) => { env0.calls.planSave.push([owner, stages]); return d.p; }
    };
    const env0 = makeEnv({ api: api, curWork: '', plan: [stage('stg_old', '旧阶段')], planDirty: true });
    const env = env0;

    // ① 旧会话（会话 1）：草稿归属 draft_old
    env.mods._wizardSessionBegin();
    env.state.planOwnerId = 'draft_old';
    env.state.planDraftOwner = 'draft_old';
    env.state.plan = [stage('stg_old', '旧阶段')];
    env.state.planDirty = true;
    const saving = env.mods.savePlan();

    // ② 用户切换到新一轮（会话 2）：新会话的草稿归属 draft_new
    env.mods._wizardSessionBegin();
    env.state.planOwnerId = 'draft_new';
    env.state.planDraftOwner = 'draft_new';
    env.state.plan = [stage('stg_new', '新阶段')];
    env.state.planDirty = true;
    env.state.copiesOwner = '';

    // ③ 旧会话的保存此刻才返回
    d.resolve({ ok: true });
    await saving;
    await flush2();

    // 持久化目标正确：旧会话按旧归属落库
    expect(env.calls.planSave.length).toBe(1);
    expect(env.calls.planSave[0][0]).toBe('draft_old');
    expect(env.calls.planSave[0][1][0].id).toBe('stg_old');

    // ★ 新会话的内存状态不被污染
    expect(env.state.planDirty).toBe(true);
    expect(env.state.planOwnerId).toBe('draft_new');
    expect(env.state.copiesOwner).toBe('');
    expect(env.state.plan.length).toBe(1);
    expect(env.state.plan[0].id).toBe('stg_new');
  });

  it('E7b · 当前有效会话的 savePlan 正常回写（守卫不得中断正常保存）', async () => {
    const env = makeEnv({ curWork: '', plan: [stage('stg_ok', '阶段')], planDirty: true });
    env.mods._wizardSessionBegin();
    env.state.planOwnerId = 'draft_ok';
    env.state.planDraftOwner = 'draft_ok';
    env.state.planDirty = true;

    const ok = await env.mods.savePlan();
    expect(ok).toBe(true);
    expect(env.calls.planSave.length).toBe(1);
    expect(env.calls.planSave[0][0]).toBe('draft_ok');
    // 正常回写
    expect(env.state.planDirty).toBe(false);
    expect(env.state.planOwnerId).toBe('draft_ok');
    expect(env.state.copiesOwner).toBe('draft_ok');
  });

  it('E8 · 旧会话 planTransferAfterSave 延迟返回 → 不产生错误归属或错误 reassign', async () => {
    const d = deferred();
    const api = {
      saveWork: (w) => { env0.calls.saveWork.push(w); return d.p; }
    };
    const env0 = makeEnv({ api: api, curWork: '' });
    const env = env0;

    // ① 旧会话（会话 1）：草稿 draft_old 正在转正成 wOLD
    env.mods._wizardSessionBegin();
    env.state.planOwnerId = 'draft_old';
    env.state.planDraftOwner = 'draft_old';
    env.state.planDirty = false;
    const transferring = env.mods.planTransferAfterSave({ id: 'wOLD' }, 'draft_old', true);

    // ② 用户切换到新一轮（会话 2）
    env.mods._wizardSessionBegin();
    env.state.planOwnerId = 'draft_new2';
    env.state.planDraftOwner = 'draft_new2';
    env.state.copiesOwner = 'copies_new2';
    env.state.planDirty = true;

    // ③ 旧会话的转正此刻才返回
    d.resolve({ id: 'wOLD' });
    const r = await transferring;
    await flush2();

    expect(r.ok).toBe(true);
    // 持久化目标正确：旧会话的草稿 → 旧会话的作品
    expect(env.calls.planReassign.length).toBe(1);
    expect(env.calls.planReassign[0][0]).toBe('draft_old');
    expect(env.calls.planReassign[0][1]).toBe('wOLD');
    // 回填作用域也正确
    expect(env.calls.flushPending.length).toBe(1);
    expect(env.calls.flushPending[0].workId).toBe('wOLD');
    expect(env.calls.flushPending[0].scopes).toEqual(['draft_old']);

    // ★ 新会话的内存归属不被污染
    expect(env.state.planOwnerId).toBe('draft_new2');
    expect(env.state.copiesOwner).toBe('copies_new2');
    expect(env.state.planDraftOwner).toBe('draft_new2');
    // ★ 旧会话的迟到返回**不得**触发新会话的计划保存
    expect(env.calls.planSave.length).toBe(0);
  });

  it('E8b · 当前有效会话的 planTransferAfterSave 正常转正（守卫不得中断正常流程）', async () => {
    const env = makeEnv({ curWork: '' });
    env.mods._wizardSessionBegin();
    env.state.planOwnerId = 'draft_ok';
    env.state.planDraftOwner = 'draft_ok';
    env.state.copiesOwner = 'draft_ok';

    const r = await env.mods.planTransferAfterSave({ id: 'wOK' }, 'draft_ok', true);
    expect(r.ok).toBe(true);
    expect(env.calls.planReassign.length).toBe(1);
    expect(env.calls.planReassign[0][0]).toBe('draft_ok');
    expect(env.calls.planReassign[0][1]).toBe('wOK');
    // 正常回写归属
    expect(env.state.planOwnerId).toBe('wOK');
    expect(env.state.copiesOwner).toBe('wOK');
    expect(env.state.planDraftOwner).toBe('');
  });
});
