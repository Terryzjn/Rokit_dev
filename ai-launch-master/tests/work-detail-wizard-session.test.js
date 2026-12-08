'use strict';

// Rokit · G1 批次 5 · 批次 D：向导会话保护与完成后清理 —— 定向测试
//
// 跑的真实生产代码（全部从 index.html 源码按花括号配平切出后执行）：
//   - function _wizardSession() / _wizardSessionBegin() / _wizardSessionAlive()
//   - function _wizardToken() / _wizardTokenAlive()
//   - function _wizardResetTempState()
//   - function _wizardCompleteCleanup() / _wizardFinish()
//   - function _republishClear() / _republishComplete()
//   - window.genAll()          ← 异步文案生成（含会话守卫）
//   - window.grabWork()        ← 异步抓取作品信息（含会话守卫）
//   - function _restoreFinalVideoForWork(workId)  ← 异步读回成品视频（含会话守卫）
//   - function pubCtxScope() / _pubCtxSet() / window.markPub()
//   - window.addWork()         ← 进入新建（开启新会话 + 清理）
//   - window.enterRepublishFlow(workId)
//   - window.goNext(n) / window.startOnboardingFlow() ← 首启动入口（仅 token=0 时初始化会话）
//
// 覆盖《G1 批次 5 实施命令》第十节批次 D 的要求：
//    D1  异步任务在会话失效后不得污染新一轮状态
//    D2  上一轮的异步结果不得写进新一轮
//    D3  发布回写不得串到别的会话 / 别的作品
//    D4  完成后主动清理本轮临时状态
//    D5  清理绝不触碰持久化数据
//    D6  再次发布完成后不修改全局当前作品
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

// ---- 再次发布入口 / 向导页渲染 / 首秀页路由切换：真实生产模块 ----
//   （第一批：再次发布入口清空旧聊天记录 —— 全部按花括号配平从 index.html 切出后执行）
const REPUBLISH_SRC = [
  extractBlock(HTML, 'window.enterRepublishFlow=function(workId){'),
  extractBlock(HTML, 'function _republishResolveVideo(workId, session){')
].join('\n');

// 真实 renderFlow：重命名为 __realRenderFlow，避免与 harness 的 renderFlow 探针同名冲突。
const RENDER_SRC = extractBlock(HTML, 'function renderFlow(){')
  .replace('function renderFlow(){', 'function __realRenderFlow(){');

// 真实 ensureFlow：离开详情页进入 flow 路由时触发 renderFlow（= 本轮首次渲染）。
const ENSUREFLOW_SRC = extractBlock(HTML, 'function ensureFlow(){');

// 真实 miniMd：消息文本 → HTML。
const MINIMD_SRC = extractBlock(HTML, 'function miniMd(text){');

// 真实 addWork：进入「登记新作品」入口。
const ADDWORK_SRC = extractBlock(HTML, 'window.addWork=function(){');

// 真实 renderStep：步骤控件渲染（step 0 = 「开始首秀」按钮；step 1 = 作品名称输入表单）。
//   生产源码里就叫 renderStep，与 harness 的同名参数冲突 → 提取后重命名为 __realRenderStep，
//   **仅在 makeEnv({ realRenderStep:true }) 时**把 harness 的空实现替换成真实生产实现。
//   ★ 默认不启用：harness 其它用例刻意使用空 renderStep（它们只关心聊天区）。
const RENDERSTEP_SRC = extractBlock(HTML, 'function renderStep(ctrl){')
  .replace('function renderStep(ctrl){', 'function __realRenderStep(ctrl){');

// 真实 confirmType：确认作品类型 → 1200ms 后把「正在生成诊断」改成「诊断完成」。
//   连同真实的消息追加函数一起切出（pushAI / pushAIHtml / pushUser 均为生产定义）。
//   ★ 只在**独立沙箱**里执行（见 makeConfirmTypeRuntime），不并入 factory ——
//     并入会让生产 pushAI 遮蔽 harness 的 pushAI stub，改变 A/B 组等原有测试的记录行为。
const CONFIRMTYPE_SRC = [
  extractBlock(HTML, 'function pushAI(t){'),
  extractBlock(HTML, 'function pushAIHtml(t){'),
  extractBlock(HTML, 'function pushUser(t){'),
  extractBlock(HTML, 'window.confirmType=function(){')
].join('\n');

// ---- 会话 / 上下文 / 清理 / 再次发布：核心生产模块 ----
const CORE_SRC = [
  extractBlock(HTML, 'function _wizardMode(){'),
  extractBlock(HTML, 'function _isRepublishMode(){'),
  extractBlock(HTML, 'function _wizardSession(){'),
  extractBlock(HTML, 'function _wizardSessionBegin(){'),
  extractBlock(HTML, 'function _wizardSessionAlive(session){'),
  extractBlock(HTML, 'function _wizardToken(){'),
  extractBlock(HTML, 'function _wizardTokenAlive(token){'),
  extractBlock(HTML, 'function _republishCtx(){'),
  extractBlock(HTML, 'function _republishWorkId(){'),
  extractBlock(HTML, 'function _republishProjectOf(workId){'),
  extractBlock(HTML, 'function _republishClear(){'),
  extractBlock(HTML, 'function _republishComplete(){'),
  extractBlock(HTML, 'function _wizardResetTempState(){'),
  extractBlock(HTML, 'function _wizardCompleteCleanup(){'),
  extractBlock(HTML, 'function _wizardFinish(){')
].join('\n');

// ---- 发布作用域与记录：批次 / 归属 / 会话令牌 ----
const PUB_SRC = [
  extractBlock(HTML, 'function newPubKey(pid){'),
  extractBlock(HTML, 'function newBatchId(){'),
  extractBlock(HTML, 'function pubOpBegin(){'),
  extractBlock(HTML, 'function pubOpSetBatch(platformId,batchId){'),
  extractBlock(HTML, 'function pubOpBatchFor(platformId){'),
  extractBlock(HTML, 'var _pubCtx={ batchId:\'\', publishMode:\'\', publishAccount:\'\' };'),
  extractBlock(HTML, 'function _pubCtxSet(scope){'),
  extractBlock(HTML, 'function pubCtxScope(batchId,publishMode,publishAccount){'),
  extractBlock(HTML, 'function _pubCtxSessionAlive(token){'),
  extractBlock(HTML, 'function publishModeOfCall(opts,platformId,status){'),
  extractBlock(HTML, 'function manualScopeId(workId){'),
  extractBlock(HTML, 'function newCopiesBatchId(){'),
  extractBlock(HTML, 'function newManualOpId(){'),
  extractBlock(HTML, 'function isManualMarkPubKey(key){'),
  extractBlock(HTML, 'function manualPubKey(pid,scope,opId){'),
  extractBlock(HTML, 'function pubKeyFor(pid,workId,status,opts,scope){'),
  extractBlock(HTML, 'function findReusablePubKey(pid,workId,scope){'),
  extractBlock(HTML, 'function rememberPendingPub(scope,pubKey){'),
  extractBlock(HTML, 'function persistMarkedPub(payload,rollback){'),
  extractBlock(HTML, 'function pushMilestoneIfFirst(){'),
  extractBlock(HTML, 'function pf(id){'),
  extractBlock(HTML, 'function nowHM(){'),
  extractBlock(HTML, 'function hash(s){'),
  extractBlock(HTML, 'function pick(arr,seed){'),
  extractBlock(HTML, 'window.markPub=function(id){')
].join('\n');

// ---- 文案生成（异步） ----
const GEN_SRC = [
  extractBlock(HTML, 'function genCopy(pid,seed){'),
  extractBlock(HTML, 'window.genAll=function(){')
].join('\n');

// ---- 首启动 onboarding 入口（真实生产函数） ----
const ONBOARD_SRC = [
  extractBlock(HTML, 'window.goNext=function(n){'),
  extractBlock(HTML, 'window.startOnboardingFlow=function(){')
].join('\n');

/* ---------- 最小 DOM 替身 ---------- */
function makeDom() {
  const els = {};
  const mk = (id) => { els[id] = { id: id, innerHTML: '', textContent: '', value: '', style: {}, classList: { add() {}, remove() {} }, setAttribute() {}, getAttribute() { return null; }, disabled: false }; return els[id]; };
  mk('ctrlBox');
  mk('chatBody');
  mk('inUrl');
  mk('grabHint');
  mk('aiHint');
  mk('gp0'); mk('gpt0'); mk('gp1'); mk('gpt1');
  return {
    els: els,
    getElementById(id) { return els[id] || null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    createElement() { return { id: 'tmp', innerHTML: '', textContent: '', value: '', style: {} }; },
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
    platforms: { github: false, youtube: false },
    sel: { github: false, youtube: false },
    plan: [], planDirty: false,
    __wizardMode: 'newWork', __wizardSession: 0, __republish: null,
    // 向导聊天记录（生产 state.messages 的同名字段）
    messages: [],
    // 发布记录
    pubLog: [], pubKeyMap: {},
    __pubOp: { batchId: '', accounts: {}, batchByPlatform: {}, accountPromises: {}, single: false },
    // 必须保留的持久化数据
    kpis: { pub: 1 }, pubByPlatform: { github: 1 }, milestones: [], channels: [], settings: {}, voiceProfiles: [{ id: 'vp' }]
  };

  const dom = makeDom();
  const calls = {
    addPub: [], saveWork: [], planSave: [], planReassign: [], planDeleteStage: [],
    setMainWork: [], clearMainWork: [], deleteWork: [], deleteWithVideo: [],
    revokePub: [], deletePubs: [], renderWorks: 0, toasts: [], pushAI: []
  };

  const api = o.api || {};
  api.addPub = (payload) => { calls.addPub.push(payload); return Promise.resolve({ ok: true }); };
  api.saveWork = (w) => { calls.saveWork.push(w); return Promise.resolve({ id: w.id }); };
  api.planSave = (owner, stages) => { calls.planSave.push([owner, stages]); return Promise.resolve({ ok: true }); };
  api.planReassign = (a, b) => { calls.planReassign.push([a, b]); return Promise.resolve({ ok: true }); };
  api.planDeleteStage = (id) => { calls.planDeleteStage.push(id); return Promise.resolve({ ok: true }); };

  const esc = (s) => String(s == null ? '' : s);
  const pubArg = (s) => esc(JSON.stringify(String(s == null ? '' : s)));
  const findWork = (id) => (state.works || []).find((w) => w.id === id) || null;
  const isSampleWork = (id) => String(id || '').indexOf('sample_') === 0;
  const toast = (m, k) => { calls.toasts.push({ msg: String(m), kind: k }); };
  const openExt = () => {};
  const renderWorks = () => { calls.renderWorks += 1; };
  const renderRail = () => {};
  // renderFlow 探针：记录**每一次**渲染瞬间的聊天记录快照，
  //   再调用真实生产 renderFlow（__realRenderFlow）把 state.messages 渲染进 #chatBody。
  //   → 由此可以断言「清空发生在本轮首次 renderFlow() 之前」。
  const renderFlowCalls = [];
  let mods = null;
  const renderFlow = () => {
    renderFlowCalls.push((state.messages || []).map((m) => ({ role: m.role, text: m.text })));
    try { if (mods && typeof mods.__realRenderFlow === 'function') mods.__realRenderFlow(); } catch (_e) {}
  };
  const go = (r) => {
    state.route = r;
    // realGo=true：模拟生产 go('flow') → renderRail() + renderFlow()（见 index.html 的 go()）。
    //   用于复现「从作品详情页进入再次发布」时由 ensureFlow() 触发的本轮首次渲染。
    if (o.realGo && r === 'flow') { renderRail(); renderFlow(); }
  };
  // 聊天消息的 HTML 包装层（生产 msgAI/msgUser 只做包裹，不含业务逻辑；
  //   生产 msgAI 依赖头像资源 av()，故此处用等价包装替代）。
  const msgAI = (t) => '<div class="msg"><div class="bubble">' + t + '</div></div>';
  const msgUser = (t) => '<div class="msg user"><div class="bubble">' + esc(t) + '</div></div>';
  // 步骤控件渲染（生产 renderStep 依赖大量 DOM，此处用空实现；本批次只关心聊天区）
  const renderStep = () => {};
  const notifyPubsChanged = () => {};
  const refreshPubsFromDb = () => {};
  const pubViewApi = () => ({ byWork: () => [], groupByBatch: () => ({ batches: [], legacy: [], total: 0 }) });
  const STEP_DONE = 99;
  const TLINE = { '工具': '轻量好用', '游戏': '好玩' };
  const defaultPlan = () => [];
  const newDraftOwnerId = () => 'draft_test_' + Math.random().toString(36).slice(2, 8);
  const newPlanStageId = () => 'stg_' + Math.random().toString(36).slice(2, 8);
  const newBatchId = () => 'b_' + Math.random().toString(36).slice(2, 10);
  const pubOpBegin = () => { state.__pubOp.batchId = newBatchId(); return state.__pubOp.batchId; };
  const pubOpSetBatch = (pid, b) => { state.__pubOp.batchByPlatform[pid] = b; };
  const pubOpBatchFor = (pid) => String(state.__pubOp.batchByPlatform[pid] || '');
  const pubAccountOf = (pid) => String((state.__pubOp.accounts || {})[pid] || '');
  const pubAccountFetch = (pid) => Promise.resolve('');
  const pubModeOf = (pid) => 'api';
  const pubMarkActionHtml = () => '';
  const hasApi = () => false;
  const pushAI = (t) => { calls.pushAI.push(String(t)); };
  const stopDemo = () => {};

  const factory = new Function(
    'state', 'window', 'document', 'esc', 'pubArg', 'findWork', 'isSampleWork',
    'toast', 'openExt', 'renderWorks', 'go', 'renderFlow', 'renderRail',
    'msgAI', 'msgUser', 'renderStep',
    'notifyPubsChanged', 'refreshPubsFromDb', 'pubViewApi', 'STEP_DONE', 'TLINE',
    'defaultPlan', 'newDraftOwnerId', 'newPlanStageId', 'newBatchId',
    'pubOpBegin', 'pubOpSetBatch', 'pubOpBatchFor',
    'pubAccountOf', 'pubAccountFetch', 'pubModeOf', 'pubMarkActionHtml',
    'hasApi', 'pushAI', 'stopDemo', 'realRenderStepFlag',
    // ★ 可选：把 harness 的 renderStep 空实现换成**真实生产** renderStep（仅 T4-e 显式开启）。
    //   __realRenderStep 是函数声明 → 会被提升，故此处即可安全引用。
    'if (realRenderStepFlag) { renderStep = __realRenderStep; }\n' +
    PLATFORMS_SRC + '\n' + CORE_SRC + '\n' + PUB_SRC + '\n' + GEN_SRC + '\n' + ONBOARD_SRC +
    '\n' + REPUBLISH_SRC + '\n' + RENDER_SRC + '\n' + ENSUREFLOW_SRC + '\n' + MINIMD_SRC + '\n' + ADDWORK_SRC + '\n' + RENDERSTEP_SRC +
    // ★ 生产代码里 markPub / goNext / _pubCtx 是 window 上的标识符，
    //   浏览器中 window.markPub=... 同时创建全局变量 → 其它函数可以裸调。
    //   沙箱里 window 是普通对象 → 这里显式补同名局部绑定，让生产源码原样运行。
    '\nvar markPub=window.markPub;' +
    '\nvar goNext=window.goNext;' +
    '\nreturn { _wizardSession:_wizardSession, _wizardSessionBegin:_wizardSessionBegin,' +
    ' _wizardSessionAlive:_wizardSessionAlive, _wizardToken:_wizardToken,' +
    ' _wizardTokenAlive:_wizardTokenAlive, _wizardMode:_wizardMode,' +
    ' _wizardResetTempState:_wizardResetTempState, _wizardCompleteCleanup:_wizardCompleteCleanup,' +
    ' _wizardFinish:_wizardFinish, _republishCtx:_republishCtx, _republishWorkId:_republishWorkId,' +
    ' _republishClear:_republishClear, _republishComplete:_republishComplete,' +
    ' pubCtxScope:pubCtxScope, _pubCtxSet:_pubCtxSet, _pubCtxSessionAlive:_pubCtxSessionAlive,' +
    ' _pubCtx:_pubCtx,' +
    ' markPub:window.markPub, genAll:window.genAll,' +
    ' enterRepublishFlow:window.enterRepublishFlow, addWork:window.addWork,' +
    ' __realRenderFlow:__realRenderFlow,' +
    ' startOnboardingFlow:window.startOnboardingFlow, goNext:window.goNext };'
  );
  const host = { api: api };
  mods = factory(
    state, host, dom, esc, pubArg, findWork, isSampleWork, toast, openExt,
    renderWorks, go, renderFlow, renderRail, msgAI, msgUser, renderStep,
    notifyPubsChanged, refreshPubsFromDb,
    pubViewApi, STEP_DONE, TLINE, defaultPlan, newDraftOwnerId, newPlanStageId, newBatchId,
    pubOpBegin, pubOpSetBatch, pubOpBatchFor,
    pubAccountOf, pubAccountFetch, pubModeOf, pubMarkActionHtml,
    hasApi, pushAI, stopDemo, o.realRenderStep
  );

  return {
    state: state, dom: dom, host: host, calls: calls, mods: mods,
    renderFlowCalls: renderFlowCalls,
    // 暴露 renderFlow 探针：供 confirmType 独立沙箱复用。
    //   ★ 纯新增字段，不改变任何原有测试的行为。
    renderFlow: renderFlow,
    markPub(id, opts) { mods.markPub(id, opts); },
    scope: (b, m, a) => mods.pubCtxScope(b, m, a)
  };
}

/* ---------- confirmType 独立沙箱 ----------
   目的：在**不改动 factory** 的前提下，执行从 index.html 切出的真实 confirmType 链路，
   以便验证「再次发布清空 state.messages 之后，旧的 1200ms 打字机定时器」的行为。
   · confirmType / pushUser / pushAIHtml / pushAI —— 真实生产源码
   · state —— 与 env.state 是同一个对象（因此能与 env.mods.enterRepublishFlow 联动）
   · renderFlow —— 复用 harness 的探针版（记录渲染快照 + 调用真实 __realRenderFlow）
   · renderRail / stopDemo —— 空实现（只影响侧栏与演示动画，与本竞态无关）
   · esc —— harness 的等价实现（生产 esc 只做 HTML 转义，本用例的断言与转义无关）
*/
function makeConfirmTypeRuntime(env) {
  const win = {};
  const factory = new Function(
    'state', 'window', 'esc', 'stopDemo', 'renderRail', 'renderFlow',
    CONFIRMTYPE_SRC + '\nreturn { confirmType: window.confirmType };'
  );
  return factory(
    env.state, win,
    (s) => String(s == null ? '' : s),
    () => {},
    () => {},
    env.renderFlow
  );
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const flush2 = async () => { await flush(); await flush(); };
const flush4 = async () => { await flush(); await flush(); await flush(); await flush(); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/* ==================================================================
   A · 会话令牌机制
   ================================================================== */
describe('A · 向导会话令牌', () => {
  it('A1 · 会话自增且旧会话立即失效', () => {
    const env = makeEnv();
    const s0 = env.mods._wizardSession();
    const s1 = env.mods._wizardSessionBegin();
    expect(s1).toBe(s0 + 1);
    expect(env.mods._wizardSessionAlive(s0)).toBe(false);
    expect(env.mods._wizardSessionAlive(s1)).toBe(true);
  });

  it('A2 · 令牌 = 当前会话；令牌在会话推进后失效', () => {
    const env = makeEnv();
    env.mods._wizardSessionBegin();
    const t = env.mods._wizardToken();
    expect(env.mods._wizardTokenAlive(t)).toBe(true);
    env.mods._wizardSessionBegin();
    expect(env.mods._wizardTokenAlive(t)).toBe(false);
    expect(env.mods._wizardTokenAlive(env.mods._wizardToken())).toBe(true);
  });

  it('A3 · 空令牌一律视为失效（保守）', () => {
    const env = makeEnv();
    expect(env.mods._wizardSessionAlive(0)).toBe(false);
    expect(env.mods._wizardTokenAlive(0)).toBe(false);
  });

  it('A4 · 首启动「开始首秀」入口从 token=0 建立有效会话并推进到 step 1', () => {
    const env = makeEnv();
    env.state.step = 0;
    env.state.__wizardSession = 0;

    env.mods.startOnboardingFlow();

    expect(env.mods._wizardSession()).toBe(1);
    expect(env.mods._wizardTokenAlive(env.mods._wizardToken())).toBe(true);
    expect(env.state.step).toBe(1);
    expect(env.calls.pushAI.some((t) => t.indexOf('把你的作品交给我') >= 0)).toBe(true);
  });

  it('A5 · onboarding 已有有效会话时不重复 begin，不清空作品归属', () => {
    const env = makeEnv();
    env.state.step = 0;
    env.state.__wizardSession = 7;
    env.mods._pubCtx.workId = 'wA';

    env.mods.startOnboardingFlow();

    expect(env.mods._wizardSession()).toBe(7);
    expect(env.mods._pubCtx.workId).toBe('wA');
    expect(env.state.step).toBe(1);
  });

  it('A6 · onboarding 入口源码只在无会话时初始化，不污染 goNext / 渲染 / step11', () => {
    const buttonMatch = HTML.match(/<button[^>]+onclick="([^"]+)"[^>]*>开始首秀<\/button>/);
    expect(buttonMatch).not.toBe(null);
    expect(buttonMatch[1]).toBe('startOnboardingFlow()');

    const onboardingSrc = extractBlock(HTML, 'window.startOnboardingFlow=function(){');
    expect(onboardingSrc).toContain('if(!_wizardSession()) _wizardSessionBegin();');
    expect(onboardingSrc).toContain('goNext(0);');
    expect(onboardingSrc).not.toContain('state.step=11');

    const goNextSrc = extractBlock(HTML, 'window.goNext=function(n){');
    expect(goNextSrc).not.toContain('_wizardSessionBegin');
    expect(goNextSrc).not.toContain('__wizardSession=');

    const renderFlowSrc = extractBlock(HTML, 'function renderFlow(){');
    expect(renderFlowSrc).not.toContain('startOnboardingFlow');
    expect(renderFlowSrc).not.toContain('_wizardSessionBegin');
  });

  it('A7 · 配音 / 语音引擎 / 字幕下一步均不会重置向导会话', () => {
    [
      'window.proceedFromVoice = function () {',
      'window.voiceEngineNext = function(){',
      'window.playbackNext = function(){',
      'window.skipVoiceInLocalVideo=function(){'
    ].forEach((header) => {
      const src = extractBlock(HTML, header);
      expect(src).not.toContain('_wizardSessionBegin');
      expect(src).not.toContain('__wizardSession=');
    });
  });

  it('A8 · onboarding 建立的有效会话可贯穿到 genAll 并推进 step 12', async () => {
    const env = makeEnv();
    env.state.step = 0;
    env.state.__wizardSession = 0;
    env.mods.startOnboardingFlow();

    env.state.step = 11;
    env.state.sel.github = true;
    const capturedToken = env.mods._wizardToken();
    expect(env.mods._wizardTokenAlive(capturedToken)).toBe(true);

    env.mods.genAll();
    await delay(2500);

    expect(env.state.step).toBe(12);
    expect(Object.keys(env.state.copies).length).toBe(1);
  });

  it('A9 · 顶部「+ 登记新作品」入口仍保留原有 begin 行为', () => {
    const src = extractBlock(HTML, 'window.addWork=function(){');
    expect(src).toContain('_wizardSessionBegin();');
    expect(src).toContain('_wizardResetTempState();');
  });

  it('A10 · 打开已有作品与再次发布入口的会话机制保持不变', () => {
    const openSrc = extractBlock(HTML, 'window.openWork=function(id){');
    expect(openSrc).toContain('_wizardSessionBegin();');

    const republishSrc = extractBlock(HTML, 'window.enterRepublishFlow=function(workId){');
    expect(republishSrc).toContain('var session=_wizardSessionBegin();');
    expect(republishSrc).toContain('state.__wizardMode=\'republish\';');
    expect(republishSrc).toContain('state.copiesOwner=id;');
  });

  it('A11 · T1：所有「开始首秀」按钮均统一调用 startOnboardingFlow', () => {
    const buttons = HTML.match(/<button\b[^>]*>\s*开始首秀\s*<\/button>/g) || [];
    expect(buttons.length).toBe(2);

    buttons.forEach(function (buttonHtml) {
      const onclickMatch = buttonHtml.match(/onclick="([^"]+)"/);
      expect(onclickMatch).not.toBe(null);
      expect(onclickMatch[1]).toBe('startOnboardingFlow()');
    });

    const renderStepSrc = extractBlock(HTML, 'function renderStep(ctrl){');
    expect(renderStepSrc).toContain('onclick="startOnboardingFlow()"');
    expect(renderStepSrc).not.toContain('onclick="goNext(0)"');
  });

  it('A12 · T2：step 0 第二个入口从 token=0 初始化会话并经 goNext 进入 step 1', () => {
    const buttons = HTML.match(/<button\b[^>]*>\s*开始首秀\s*<\/button>/g) || [];
    const step0Button = buttons.find(function (buttonHtml) {
      return buttonHtml.indexOf('class="btn"') >= 0 && buttonHtml.indexOf('开始首秀') >= 0;
    });
    expect(step0Button).toBeTruthy();

    const onclickMatch = step0Button.match(/onclick="([^"]+)"/);
    expect(onclickMatch).not.toBe(null);
    expect(onclickMatch[1]).toBe('startOnboardingFlow()');

    const handlerName = onclickMatch[1].match(/^([A-Za-z_$][\w$]*)\(\)$/)[1];

    const env = makeEnv();
    expect(typeof env.mods[handlerName]).toBe('function');
    env.state.step = 0;
    env.state.__wizardSession = 0;
    expect(env.mods._wizardToken()).toBe(0);

    env.mods[handlerName]();

    expect(env.mods._wizardSession()).toBe(1);
    expect(env.mods._wizardTokenAlive(1)).toBe(true);
    expect(env.state.step).toBe(1);
    expect(env.calls.pushAI.some((t) => t.indexOf('把你的作品交给我') >= 0)).toBe(true);
  });
});

/* ==================================================================
   B · 异步文案生成的会话守卫
   ================================================================== */
describe('B · 文案生成的异步会话守卫', () => {
  it('B2 · genAll 的源码里必须有会话守卫', () => {
    const src = extractBlock(HTML, 'window.genAll=function(){');
    expect(src).toContain('_wizardToken()');
    expect(src).toContain('_wizardTokenAlive');
  });

  it('B3 · 正常会话：文案生成完成并推进到发布清单', async () => {
    const env = makeEnv();
    env.mods._wizardSessionBegin();
    // 勾选两个平台 → 会走两次 finish
    env.state.sel.github = true;
    env.state.sel.youtube = true;
    env.mods.genAll();
    await delay(2500);
    // 复制完成 → 推进到下一步
    expect(env.state.step).toBe(12);
    expect(Object.keys(env.state.copies).length).toBe(2);
  });

  it('B4 · 生成途中开启新会话 → 旧结果整段丢弃（不写文案、不推进步骤）', async () => {
    const env = makeEnv();
    env.mods._wizardSessionBegin();
    env.state.sel.github = true;
    env.state.sel.youtube = true;
    env.mods.genAll();
    // 生成途中用户进入了新一轮 → 会话推进
    await delay(100);
    env.mods._wizardSessionBegin();
    await delay(2500);
    // 旧会话的文案**没有**写进来
    expect(Object.keys(env.state.copies).length).toBe(0);
    // 步骤也没有被旧任务推进
    expect(env.state.step).not.toBe(12);
  });

  it('B5 · 抓取作品信息（grabWork）有会话守卫', () => {
    const src = extractBlock(HTML, 'window.grabWork=function(){');
    expect(src).toContain('_wizardToken()');
    expect(src).toContain('_wizardTokenAlive');
  });

  it('B6 · 读回成品视频（_restoreFinalVideoForWork）有会话守卫', () => {
    const src = extractBlock(HTML, 'function _restoreFinalVideoForWork(workId){');
    expect(src).toContain('_wizardToken()');
    expect(src).toContain('_wizardTokenAlive');
  });

  it('B7 · 计划读取（loadPlanFor）有会话守卫', () => {
    const src = extractBlock(HTML, 'window.loadPlanFor=function(owner){');
    expect(src).toContain('_wizardToken()');
    expect(src).toContain('_wizardTokenAlive');
  });

  it('B8 · 打开已有作品（openWork）开启新会话', () => {
    const src = extractBlock(HTML, 'window.openWork=function(id){');
    expect(src).toContain('_wizardSessionBegin()');
  });
});

/* ==================================================================
   C · 发布回写的会话与归属守卫
   ================================================================== */
describe('C · 发布回写的会话与归属守卫', () => {
  it('C1 · 发布作用域携带作品 ID 与会话令牌', () => {
    const env = makeEnv();
    const sc = env.scope('b_1', 'api', '');
    expect(sc.batchId).toBe('b_1');
    expect(sc.publishMode).toBe('api');
    // 会话令牌存在且等于当前会话
    expect(sc.session).toBe(env.mods._wizardSession());
  });

  it('C2 · 作用域携带的 workId 让记录挂到明确的作品', async () => {
    const env = makeEnv();
    env.mods._wizardSessionBegin();
    // 直接给 scope 补 workId（再次发布的入口会这么做）
    const sc = env.scope('b_1', 'api', '');
    sc.workId = 'wA';
    env.mods._pubCtxSet(sc);
    env.markPub('github', { status: 'ok', title: 't', body: 'b' });
    await flush2();
    expect(env.calls.addPub.length).toBe(1);
    expect(env.calls.addPub[0].work_id).toBe('wA');
  });

  it('C3 · 会话失效后的发布回调被丢弃（不写记录）', async () => {
    const env = makeEnv();
    env.mods._wizardSessionBegin();
    const sc = env.scope('b_1', 'api', '');
    sc.workId = 'wA';
    env.mods._pubCtxSet(sc);
    // 回调到达前用户进入了新一轮 → 会话失效
    env.mods._wizardSessionBegin();
    env.markPub('github', { status: 'ok', title: 't', body: 'b' });
    await flush2();
    expect(env.calls.addPub.length).toBe(0);
  });

  it('C4 · 有效会话的发布回调正常写入', async () => {
    const env = makeEnv();
    env.mods._wizardSessionBegin();
    const sc = env.scope('b_1', 'api', '');
    sc.workId = 'wA';
    env.mods._pubCtxSet(sc);
    env.markPub('github', { status: 'ok', title: 't', body: 'b' });
    await flush2();
    expect(env.calls.addPub.length).toBe(1);
    expect(env.calls.addPub[0].batch_id).toBe('b_1');
  });

  it('C5 · _pubCtxSessionAlive：无令牌视为有效（向后兼容）', () => {
    const env = makeEnv();
    expect(env.mods._pubCtxSessionAlive(0)).toBe(true);
    env.mods._wizardSessionBegin();
    const t = env.mods._wizardToken();
    expect(env.mods._pubCtxSessionAlive(t)).toBe(true);
    env.mods._wizardSessionBegin();
    expect(env.mods._pubCtxSessionAlive(t)).toBe(false);
  });

  it('C6 · 旧调用点（只传 batchId）不会清掉归属与会话', () => {
    const env = makeEnv();
    const sc = env.scope('b_1', 'api', '');
    sc.workId = 'wA';
    sc.session = 7;
    env.mods._pubCtxSet(sc);
    // 旧式作用域：只有 batchId
    env.mods._pubCtxSet({ batchId: 'b_2' });
    // 归属与会话**未被清空**（缺省 → 保持原值）
    expect(env.mods._pubCtx.workId).toBe('wA');   // 作用域没提供 workId 字段 → 保持原值
    expect(env.mods._pubCtx.session).toBe(7);     // 作用域没提供 session 字段 → 保持原值
    // ★ G1 批次 5 · 批次 E：非再次发布模式捕获的作用域**明确**表示「不属于任何作品」
    //   （绝不让「新建作品」沿用上一轮「再次发布」明确指定的作品 ID）
    const again = env.scope('b_1', 'api', '');
    expect(again.workId).toBe('');
  });
});

/* ==================================================================
   D · 完成后主动清理
   ================================================================== */
describe('D · 完成后主动清理', () => {
  it('D1 · _wizardCompleteCleanup 清临时状态但保留当前作品', () => {
    const env = makeEnv({ curWork: 'wB' });
    env.state.copies = { github: { title: 'x' } };
    env.state.sel.github = true;
    env.state.platforms.github = true;
    env.state.plan = [{ id: 'stg1', title: '旧阶段' }];
    env.state.planDirty = true;
    env.mods._wizardCompleteCleanup();
    // 临时状态已清
    expect(Object.keys(env.state.copies).length).toBe(0);
    expect(env.state.sel.github).toBe(false);
    expect(env.state.platforms.github).toBe(false);
    expect(env.state.plan.length).toBe(0);
    expect(env.state.planDirty).toBe(false);
    expect(env.state.rec.running).toBe(false);
    expect(env.state.videoAsset).toBe(null);
    expect(env.state.voiceProfile).toBe(null);
    // ★ 当前作品与作品信息快照被保留
    expect(env.state.curWork).toBe('wB');
  });

  it('D2 · 清理绝不触碰持久化数据（源码层面不调任何写接口）', () => {
    const src = extractBlock(HTML, 'function _wizardCompleteCleanup(){');
    expect(src).not.toContain('window.api');
    expect(src).not.toContain('ipcRenderer');
    expect(src).not.toContain('deleteWork');
    expect(src).not.toContain('deleteWithVideo');
    expect(src).not.toContain('revokePub');
    expect(src).not.toContain('planSave');
    expect(src).not.toContain('planReassign');
    expect(src).not.toContain('saveWork');
    expect(src).not.toContain('addPub');
    expect(src).not.toContain('planDeleteStage');
  });

  it('D3 · 清理保留 pubLog / kpis / pubByPlatform / milestones / works / voiceProfiles', () => {
    const src = extractBlock(HTML, 'function _wizardResetTempState(){');
    ['state.pubLog', 'state.kpis', 'state.pubByPlatform', 'state.milestones',
      'state.channels', 'state.settings', 'state.works', 'state.voiceProfiles']
      .forEach(function (f) { expect(src).not.toContain(f + '='); });
  });

  it('D4 · 清理保留作品关联的成品视频映射（不碰 settings_kv）', () => {
    const src = extractBlock(HTML, 'function _wizardResetTempState(){');
    expect(src).not.toContain('planSaveFinalVideo');
    expect(src).not.toContain('deleteSettingKv');
    expect(src).not.toContain('upsertSettingKv');
  });

  it('D5 · _wizardFinish 在新建模式下做清理（不调 _republishComplete）', () => {
    const env = makeEnv();
    env.state.copies = { github: { title: 'x' } };
    env.mods._wizardFinish();
    expect(Object.keys(env.state.copies).length).toBe(0);
    expect(env.state.__republish).toBe(null);
    expect(env.mods._wizardMode()).toBe('newWork');
  });

  it('D5b · 三个完成入口都调用了统一收尾 _wizardFinish()', () => {
    // 新建作品完成（launch 的成功与异常两条路径）
    const launchSrc = extractBlock(HTML, 'window.launch=function(){');
    expect(launchSrc).toContain('_wizardFinish()');
    // 「保存并完成发布」
    const saveGo = extractBlock(HTML, 'window.savePlanAndGo=function(){');
    expect(saveGo).toContain('_wizardFinish()');
    // 「跳过首秀计划」
    const skipGo = extractBlock(HTML, 'window.skipPlanAndGo=function(){');
    expect(skipGo).toContain('_wizardFinish()');
    // 直接调用 launch() 的入口
    const wrap = extractBlock(HTML, 'window._launchWithTempVideoCleanup=function(){');
    expect(wrap).toContain('_wizardFinish()');
  });

  it('D5b2 · 正常路径只在 launch() 内部清理一次（不抢在计划保存之前）', () => {
    // launch() 正常路径会在自己的 _planChain 回调里清理（归属转正 + 归档补挂之后），
    //   调用方**不得**无条件再清一次 —— 否则会先清掉 state.copies / state.plan，
    //   导致 planTransferAfterSave 的异步 savePlan() 丢文案快照。
    ['window.savePlanAndGo=function(){', 'window.skipPlanAndGo=function(){',
      'window._launchWithTempVideoCleanup=function(){'].forEach(function (h) {
      const src = extractBlock(HTML, h);
      // _wizardFinish() 必须落在「launch 早退」的分支里（if(!_launchScheduledCleanup) / if(!_scheduled)）
      const guardIdx = src.indexOf('if(!_launchScheduledCleanup){') >= 0
        ? src.indexOf('if(!_launchScheduledCleanup){')
        : src.indexOf('if(!_scheduled){');
      const finishIdx = src.indexOf('_wizardFinish()');
      expect(guardIdx).toBeGreaterThan(-1);
      expect(finishIdx).toBeGreaterThan(guardIdx);
    });
  });

  it('D5c · 收尾入口在再次发布模式下改走 _republishComplete（绝不 launch）', () => {
    const src = extractBlock(HTML, 'function _wizardFinish(){');
    expect(src).toContain('_republishCtx()');
    expect(src).toContain('_republishComplete()');
    expect(src).not.toContain('launch()');
    expect(src).not.toContain('saveWork');
    expect(src).not.toContain('planReassign');
  });

  it('D6 · _wizardFinish 在再次发布模式下走 _republishComplete', () => {
    const env = makeEnv({ curWork: 'wB' });
    env.state.__wizardMode = 'republish';
    env.state.__republish = { workId: 'wA', session: 1, video: 'ok', videoPath: 'p' };
    env.state.copies = { github: { title: 'x' } };
    env.mods._wizardFinish();
    expect(env.state.__republish).toBe(null);
    expect(env.mods._wizardMode()).toBe('newWork');
    expect(Object.keys(env.state.copies).length).toBe(0);
    // ★ 再次发布不改写全局当前作品
    expect(env.state.curWork).toBe('wB');
  });
});

/* ==================================================================
   E · 再次发布完成后的边界
   ================================================================== */
describe('E · 再次发布完成后的边界', () => {
  it('E1 · _republishComplete 不修改全局当前作品，也不改原作品信息', () => {
    const env = makeEnv({ curWork: 'wB' });
    const before = JSON.stringify(env.state.works);
    env.state.__wizardMode = 'republish';
    env.state.__republish = { workId: 'wA', session: 1, video: 'ok', videoPath: 'p' };
    env.mods._republishComplete();
    expect(env.state.curWork).toBe('wB');
    expect(JSON.stringify(env.state.works)).toBe(before);
    expect(env.calls.saveWork.length).toBe(0);
    expect(env.calls.planReassign.length).toBe(0);
  });

  it('E2 · _republishComplete 绝不触发新建作品专属副作用', () => {
    const src = extractBlock(HTML, 'function _republishComplete(){');
    expect(src).not.toContain('launch()');
    expect(src).not.toContain('planReassign');
    expect(src).not.toContain('saveWork');
    expect(src).not.toContain('demoteMains');
    expect(src).not.toContain('state.works.push');
  });

  it('E3 · 完成清理不删作品、不删发布记录、不删计划', async () => {
    const env = makeEnv();
    env.state.pubLog = [{ id: 'p1', status: 'ok' }];
    env.state.__wizardMode = 'republish';
    env.state.__republish = { workId: 'wA', session: 1, video: 'ok', videoPath: 'p' };
    env.mods._republishComplete();
    await flush2();
    expect(env.state.pubLog.length).toBe(1);
    expect(env.state.works.length).toBe(2);
    expect(env.calls.planSave.length).toBe(0);
    expect(env.calls.planDeleteStage.length).toBe(0);
    expect(env.calls.deleteWork.length).toBe(0);
    expect(env.calls.deleteWithVideo.length).toBe(0);
  });

  it('E4 · 本批次未新增 IPC / preload 接口 / 数据库字段', () => {
    const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
    const STORE = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    ['__wizardToken', '_wizardCompleteCleanup', '_wizardFinish', '_pubCtxSessionAlive'].forEach(function (k) {
      expect(PRELOAD).not.toContain(k);
      expect(STORE).not.toContain(k);
      expect(MAIN).not.toContain(k);
    });
  });
});

/* ==================================================================
   F · 第一批：再次发布入口清空旧聊天记录
   ------------------------------------------------------------------
   跑的都是**真实生产代码**（从 index.html 源码按花括号配平切出后执行）：
     - window.enterRepublishFlow(workId)   ← 再次发布入口
     - function _republishResolveVideo()   ← 最终成品视频解析
     - function renderFlow()               ← 向导聊天区渲染（重命名为 __realRenderFlow）
     - function ensureFlow()               ← 进入 flow 路由（触发本轮首次渲染）
     - function miniMd()                   ← 消息文本 → HTML
     - window.addWork()                    ← 进入「登记新作品」入口
   harness 只替换渲染**探针**与纯展示层包装（msgAI/msgUser/renderStep）。
   ================================================================== */
describe('F · 再次发布入口清空旧聊天记录', () => {
  const OLD_AI = '上一轮旧对话：今天天气不错';
  const OLD_USER = '上一轮旧用户消息：帮我写个文案';
  const OLD_LAUNCH = '发射成功 上一轮卡片';

  // 造出「上一轮」的聊天记录（含一条 html:true 的「发射成功」卡片）。
  function seedOldChat(env) {
    env.state.messages = [
      { role: 'ai', text: OLD_AI },
      { role: 'user', text: OLD_USER },
      { role: 'ai', text: OLD_LAUNCH, html: true }
    ];
  }

  it('T1 · 再次发布入口清空旧聊天记录，且清空早于本轮首次 renderFlow()', () => {
    const env = makeEnv({ realGo: true });
    env.state.route = 'workdetail';   // 从作品详情页进入（与产品路径一致）
    env.state.step = 3;
    seedOldChat(env);

    const ok = env.mods.enterRepublishFlow('wA');
    expect(ok).toBe(true);

    // 旧聊天记录已清空
    expect(env.state.messages).toEqual([]);

    // 本轮确实发生过渲染
    expect(env.renderFlowCalls.length).toBeGreaterThan(0);
    // ★ 每一次渲染瞬间的聊天记录都是空的
    //   → 清空确实发生在本轮**首次** renderFlow() 之前
    env.renderFlowCalls.forEach(function (snap) {
      expect(snap.length).toBe(0);
    });
  });

  it('T2 · 聊天 UI 不再显示上一轮内容', () => {
    const env = makeEnv({ realGo: true });
    env.state.route = 'workdetail';
    seedOldChat(env);

    env.mods.enterRepublishFlow('wA');

    const html = env.dom.els.chatBody.innerHTML;
    expect(html).not.toContain(OLD_AI);
    expect(html).not.toContain(OLD_USER);
    expect(html).not.toContain(OLD_LAUNCH);
    // ★ 正向断言：证明 renderFlow() **确实执行成功**并生成了本轮的步骤控件。
    //   否则上面三条 not.toContain 在「渲染管线整体坏掉」时也会假性通过（innerHTML 恒为空）。
    expect(html).toContain('ctrlBox');
  });

  it('T3 · 清空聊天记录不破坏再次发布上下文', async () => {
    const env = makeEnv({ realGo: true });
    env.state.route = 'workdetail';
    env.state.curWork = 'wB';
    env.state.copies = { github: '上一轮的旧文案' };
    env.state.platforms.github = true;
    env.state.sel.github = true;
    seedOldChat(env);

    let askedId = null;
    env.host.api.planGetFinalVideo = (id) => {
      askedId = id;
      return Promise.resolve({ ok: true, path: 'C:/videos/final/wA.mp4' });
    };

    const ok = env.mods.enterRepublishFlow('wA');
    expect(ok).toBe(true);
    await flush2();

    // 再次发布上下文保留
    expect(env.state.__republish).not.toBe(null);
    expect(env.state.__republish.workId).toBe('wA');
    expect(env.state.__republish.project.name).toBe('作品A');
    expect(env.state.__wizardMode).toBe('republish');
    expect(env.mods._wizardMode()).toBe('republish');

    // 当前向导会话：旧会话失效、已开启新会话
    expect(env.mods._wizardSession()).toBe(1);
    expect(env.state.__republish.session).toBe(1);
    expect(env.mods._wizardSessionAlive(1)).toBe(true);

    // 原作品只读信息 + 全局当前作品不受影响
    expect(env.state.project.name).toBe('作品A');
    expect(env.state.curWork).toBe('wB');
    expect(env.state.works.length).toBe(2);

    // 最终视频解析流程照常触发，归属键 = 明确的 workId
    expect(askedId).toBe('wA');
    expect(env.state.__republish.video).toBe('ok');
    expect(env.state.__republish.videoPath).toBe('C:/videos/final/wA.mp4');

    // 既有行为未被破坏：平台选择重置、文案清空、归属指向目标作品
    expect(env.state.platforms.github).toBe(false);
    expect(env.state.sel.github).toBe(false);
    expect(env.state.copies).toEqual({});
    expect(env.state.copiesOwner).toBe('wA');
    expect(env.state.step).toBe(11);

    // ★ 本批次的唯一目标：聊天记录被清空
    expect(env.state.messages).toEqual([]);
  });

  it('T4 · 新建作品入口行为不受影响（仍写入原有欢迎消息）', () => {
    const env = makeEnv({ realGo: true });
    env.state.route = 'workdetail';
    env.state.step = 11;
    seedOldChat(env);

    env.mods.addWork();

    // 新建流程仍写入**原有**的欢迎消息（文案未被改动）
    expect(env.state.messages.length).toBe(1);
    expect(env.state.messages[0].role).toBe('ai');
    expect(env.state.messages[0].text).toBe('登记一个新作品吧！先告诉我它叫什么名字。');

    // 新建流程的既有行为不变
    //   ★ addWork() 现在直接进入作品名称输入步骤（step 1）：
    //     不再停在 step 0 —— 那里还要再点一次「开始首秀」，
    //     而这一次点击会经 goNext(0) 再追加第二条名称提示。
    expect(env.state.step).toBe(1);
    expect(env.state.curWork).toBe(null);
    expect(env.state.route).toBe('flow');
    expect(env.calls.renderWorks).toBe(1);
    expect(env.mods._wizardSession()).toBe(1);

    // 欢迎消息确实被渲染进了聊天区
    expect(env.dom.els.chatBody.innerHTML).toContain('登记一个新作品吧！先告诉我它叫什么名字。');
  });

  /* ------------------------------------------------------------------
     T4-b ~ T4-e：新建作品入口「直接进入名称输入 + 不重复提示」
       ------------------------------------------------------------------
       实机现象：从「我的作品」点「+ 登记新作品」进入向导后，再点一次「开始首秀」，
       聊天区会连续出现两条询问作品名称的提示：
         ① 「登记一个新作品吧！先告诉我它叫什么名字。」   ← addWork() 直接写入 state.messages
         ② 「好，把你的作品交给我吧。先告诉我，它叫什么名字？」 ← goNext(0) 经 pushAI 追加
       修复：addWork() 直接进入 step 1（名称输入），页面不再存在 step 0 的「开始首秀」按钮，
             因此 ② 不再可能被触发。
     ------------------------------------------------------------------ */

  // harness 的 pushAI 是**记录器**（真实生产 pushAI 会把消息 push 进 state.messages），
  //   因此「本轮产生的名称提示条数」= state.messages 中的条数 + calls.pushAI 中的条数。
  function namePromptCount(env) {
    const fromMessages = (env.state.messages || []).filter(function (m) {
      return typeof m.text === 'string' && m.text.indexOf('叫什么名字') >= 0;
    });
    const fromPushAI = (env.calls.pushAI || []).filter(function (t) {
      return String(t).indexOf('叫什么名字') >= 0;
    });
    return fromMessages.length + fromPushAI.length;
  }

  it('T4-b · 新建入口不产生第二条名称提示（goNext(0) 未被触发）', () => {
    const env = makeEnv({ realGo: true });
    env.state.route = 'workdetail';
    seedOldChat(env);

    env.mods.addWork();

    // 唯一一条消息仍是 addWork 写入的原有提示（文案未被改动）
    expect(env.state.messages.length).toBe(1);
    expect(env.state.messages[0].role).toBe('ai');
    expect(env.state.messages[0].text).toBe('登记一个新作品吧！先告诉我它叫什么名字。');

    // 不存在 goNext(0) 追加的「好，把你的作品交给我吧…」这条提示
    expect(env.state.messages.some(function (m) {
      return String(m.text).indexOf('把你的作品交给我') >= 0;
    })).toBe(false);
    expect(env.calls.pushAI.some(function (t) {
      return String(t).indexOf('把你的作品交给我') >= 0;
    })).toBe(false);

    // 全轮只产生 1 条名称提示
    expect(namePromptCount(env)).toBe(1);
  });

  it('T4-c · 两个新建入口等价：都直接进入 step 1，名称提示各恰好一条', () => {
    // 入口 A：首页「开始首秀」→ startOnboardingFlow()（经 goNext(0)）
    const envA = makeEnv();
    envA.state.step = 0;
    envA.state.__wizardSession = 0;
    envA.mods.startOnboardingFlow();

    expect(envA.state.step).toBe(1);
    expect(namePromptCount(envA)).toBe(1);

    // 入口 B：「我的作品」→「+ 登记新作品」→ addWork()
    const envB = makeEnv({ realGo: true });
    envB.state.route = 'workdetail';
    seedOldChat(envB);
    envB.mods.addWork();

    expect(envB.state.step).toBe(1);
    expect(namePromptCount(envB)).toBe(1);

    // ★ 两条提示允许保留各自入口的上下文文案，不要求文字完全一致：
    //   入口 A = 「好，把你的作品交给我吧。先告诉我，它叫什么名字？」
    //   入口 B = 「登记一个新作品吧！先告诉我它叫什么名字。」
    //   但两者**条数必须都是 1**，且入口 B 不得再触发 goNext(0)（pushAI 调用数为 0）。
    expect(envB.calls.pushAI.length).toBe(0);
  });

  it('T4-d · addWork 源码结构防回归：直接进 step 1，且不再触发 goNext(0)/开始首秀', () => {
    const src = extractBlock(HTML, 'window.addWork=function(){');
    // ★ 只对**代码**做断言（先剥掉注释）—— 注释里允许出现函数名，
    //   否则一次无害的措辞调整就会误报。
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');

    // 直接进入作品名称输入步骤
    expect(code).toContain('state.step=1;');
    expect(code).not.toContain('state.step=0');

    // 不再调用 goNext(0) / startOnboardingFlow —— 那正是第二条名称提示的来源
    expect(code).not.toContain('goNext(0)');
    expect(code).not.toContain('startOnboardingFlow');

    // 原有清理 / 初始化逻辑必须仍在
    expect(code).toContain('_wizardSessionBegin();');
    expect(code).toContain('_wizardResetTempState();');
    expect(code).toContain("state.messages=[{role:'ai',text:'登记一个新作品吧！先告诉我它叫什么名字。'}]");
    expect(code).toContain("renderWorks();go('flow');");
  });

  it('T4-e · UI 验证：addWork 后直接渲染名称输入表单，且不再出现「开始首秀」按钮', () => {
    // realRenderStep:true → 沙箱使用**真实生产** renderStep（非 harness 空实现）
    const env = makeEnv({ realGo: true, realRenderStep: true });
    env.state.route = 'workdetail';
    seedOldChat(env);

    env.mods.addWork();

    expect(env.state.step).toBe(1);

    // 名称输入表单已渲染（真实生产 renderStep 的 step 1 分支）
    const ctrl = env.dom.els.ctrlBox.innerHTML;
    expect(ctrl).toContain('id="inName"');
    expect(ctrl).toContain('submitName(event)');

    // step 0 的「开始首秀」按钮不再渲染 → 用户无法再触发第二条提示
    expect(ctrl).not.toContain('开始首秀');
    expect(ctrl).not.toContain('startOnboardingFlow');

    // 聊天区只有一条名称提示
    const chat = env.dom.els.chatBody.innerHTML;
    expect(chat).toContain('登记一个新作品吧！先告诉我它叫什么名字。');
    expect(chat).not.toContain('把你的作品交给我');
    expect(namePromptCount(env)).toBe(1);
  });

  /* ------------------------------------------------------------------
     收尾修复：confirmType 的 1200ms 打字机定时器 与 再次发布入口
       清空 state.messages 之间的竞态。
     跑的是**真实生产源码**（从 index.html 切出的 confirmType / pushUser / pushAIHtml）
       + **真实生产** enterRepublishFlow（经 env.mods）+ harness 的 renderFlow 探针。
     时间推进由 vitest 假定时器控制（vi.useFakeTimers）→ 精确、可复现、无真实等待。
     ------------------------------------------------------------------ */
  it('T5 · confirmType 的打字机定时器在正常路径下仍按原文案更新目标消息', () => {
    const env = makeEnv();
    env.state.project = { name: '作品A', type: '工具', intro: '', url: '' };
    const rt = makeConfirmTypeRuntime(env);

    vi.useFakeTimers();
    try {
      rt.confirmType();

      // 用户消息 + 「正在为《作品A》生成诊断……」卡片
      expect(env.state.messages.length).toBe(2);
      const diag = env.state.messages[env.state.messages.length - 1];
      expect(diag.text).toContain('生成诊断');
      expect(env.state.step).toBe(4);

      // 1200ms 后按**原有**文案改成「诊断完成」
      vi.advanceTimersByTime(1200);
      expect(diag.text).toBe('诊断完成。你的作品画像如下——');
      expect(env.state.messages.length).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T6 · 再次发布清空聊天记录后，旧的诊断定时器不再访问不存在的消息（不抛异常）', () => {
    const env = makeEnv({ realGo: true });
    env.state.project = { name: '作品A', type: '工具', intro: '', url: '' };
    const rt = makeConfirmTypeRuntime(env);

    vi.useFakeTimers();
    try {
      rt.confirmType();
      const oldDiag = env.state.messages[env.state.messages.length - 1];
      expect(oldDiag.text).toContain('生成诊断');

      // 同一 1200ms 窗口内：从作品详情页进入「再次发布」→ 清空聊天记录 + 推进 Session
      env.state.route = 'workdetail';
      expect(env.mods.enterRepublishFlow('wA')).toBe(true);
      expect(env.state.messages).toEqual([]);
      expect(env.mods._wizardSession()).toBe(1);

      // 旧定时器到期：state.messages 为空数组 → 不得抛异常
      expect(() => vi.advanceTimersByTime(1200)).not.toThrow();

      // 聊天区保持为空（新会话尚未产生消息）
      expect(env.state.messages).toEqual([]);
      // 旧消息对象未被改写
      expect(oldDiag.text).toContain('生成诊断');
    } finally {
      vi.useRealTimers();
    }
  });

  it('T7 · 再次发布清空聊天记录并写入新消息后，旧定时器不改写新会话的消息', () => {
    const env = makeEnv({ realGo: true });
    env.state.project = { name: '作品A', type: '工具', intro: '', url: '' };
    const rt = makeConfirmTypeRuntime(env);

    vi.useFakeTimers();
    try {
      rt.confirmType();
      const oldDiag = env.state.messages[env.state.messages.length - 1];
      expect(oldDiag.text).toContain('生成诊断');

      // 同一 1200ms 窗口内进入「再次发布」（清空聊天记录 + 推进 Session）
      env.state.route = 'workdetail';
      expect(env.mods.enterRepublishFlow('wA')).toBe(true);
      expect(env.state.messages).toEqual([]);

      // 新会话写入一条新消息
      env.state.messages.push({ role: 'ai', text: '新一轮的欢迎消息' });

      // 旧定时器到期：不得抛异常
      expect(() => vi.advanceTimersByTime(1200)).not.toThrow();

      // ★ 新会话的消息没有被旧定时器当成「原任务目标」改写
      expect(env.state.messages.length).toBe(1);
      expect(env.state.messages[0].text).toBe('新一轮的欢迎消息');
      // 旧消息对象也未被改写（旧定时器整体跳过）
      expect(oldDiag.text).toContain('生成诊断');
    } finally {
      vi.useRealTimers();
    }
  });
});
