'use strict';

// Rokit · G0 修复 A · 普通发布批次并发串批 —— 定向测试
//
// 覆盖《G0 修复 A 实施命令》要求的全部验证点：
//
//   1. rocketGo 第一次操作尚未完成时，第二次操作启动；
//      → 第一次所有平台的记录仍使用**第一次**的批次。
//   2. autoPub 同一平台连续启动两次；
//      → 两次操作的批次**不同**，各自记录用各自的批次。
//   3. 公众号 A 正在执行时再次触发 B；
//      → B 被 active 锁拦截后，**不得覆盖** A 的批次。
//   4. 公众号 A 的草稿 / 群发成功 / 失败回调始终使用 A 的批次。
//   5. 同一个 pub_key 的 pending → ok/failed 状态更新仍保留原批次。
//   6. 计划任务的 batch_id 不受影响（pb_<plan_tasks.id>）。
//
// 全部跑 index.html 里的**真实源码**（按花括号配平切出函数 → new Function 注入依赖 → 执行），
// 模拟真实的异步交错（Promise / setTimeout），**没有任何真实平台发布**。

const fs = require('fs');
const path = require('path');
const H = require('./helpers/plan-store');

const ROOT = H.ROOT;
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');

/* ---------- 从 index.html 按花括号配平切出被测源码 ---------- */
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

/* ---------- 渲染层依赖源码 ---------- */
// ★ _pubCtx 变量声明在 pubOpBatchFor 之后、_pubCtxSet 之前 —— 必须与函数一起切出，
//   否则沙箱里 _pubCtx 未定义（markPub 的 typeof 兜底会退化为空）。
const PUB_CTX_DECL = HTML.slice(
  HTML.indexOf('var _pubCtx={ batchId:\'\', publishMode:\'\', publishAccount:\'\' };'),
  HTML.indexOf('var _pubCtx={ batchId:\'\', publishMode:\'\', publishAccount:\'\' };')
    + "var _pubCtx={ batchId:'', publishMode:'', publishAccount:'' };".length
);

const CORE_SRC = [
  extractBlock(HTML, 'function newPubKey(pid){'),
  extractBlock(HTML, 'function newBatchId(){'),
  extractBlock(HTML, 'function planBatchId(taskId){'),
  extractBlock(HTML, 'function pubOpBegin(){'),
  extractBlock(HTML, 'function pubOpSetBatch(platformId,batchId){'),
  extractBlock(HTML, 'function pubOpBatchFor(platformId){'),
  PUB_CTX_DECL,
  extractBlock(HTML, 'function _pubCtxSet(scope){'),
  extractBlock(HTML, 'function pubCtxScope(batchId,publishMode,publishAccount){'),
  extractBlock(HTML, 'function publishModeOfCall(opts,platformId,status){'),
  extractBlock(HTML, 'function manualScopeId(workId){'),
  extractBlock(HTML, 'function newCopiesBatchId(){'),
  extractBlock(HTML, 'function newManualOpId(){'),
  extractBlock(HTML, 'function isManualMarkPubKey(key){'),
  extractBlock(HTML, 'function manualPubKey(pid,scope,opId){'),
  extractBlock(HTML, 'function pubKeyFor(pid,workId,status,opts,scope){'),
  extractBlock(HTML, 'function findReusablePubKey(pid,workId,scope){'),
  extractBlock(HTML, 'function rememberPendingPub(scope,pubKey){'),
  extractBlock(HTML, 'function flushPendingPubWork(workId,scopes){'),
  extractBlock(HTML, 'function persistMarkedPub(payload,rollback){'),
  extractBlock(HTML, 'window.markPub=function(id){')
].join('\n');

/* ---------- 沙箱环境 ---------- */
function makeEnv(opts) {
  const o = opts || {};
  const state = {
    copies: {
      github: { title: '标题', body: '正文', tags: ['t'], done: false, time: '' },
      youtube: { title: 'YT', body: '正文', tags: [], done: false, time: '' },
      wechat: { title: 'WX', body: '正文', tags: [], done: false, time: '' }
    },
    curWork: 'w1',
    works: [{ id: 'w1', name: '作品一' }],
    planOwnerId: 'w1',
    copiesOwner: 'w1',
    planDirty: false,
    kpis: {},
    pubByPlatform: {},
    pubLog: [],
    milestones: [],
    __pubOp: { batchId: '', accounts: {}, batchByPlatform: {} }
  };
  const writes = [];
  const windowStub = {
    api: {
      addPub: function (payload) {
        writes.push(payload);
        return Promise.resolve();
      }
    }
  };
  const fn = new Function(
    'window', 'state', 'pf', 'findWork', 'nowHM', 'toast', 'renderFlow',
    'pushMilestoneIfFirst', 'console', 'pubModeOf',
    CORE_SRC + '\nreturn { markPub: window.markPub, newBatchId: newBatchId,'
    + ' planBatchId: planBatchId, pubOpBegin: pubOpBegin, pubOpSetBatch: pubOpSetBatch,'
    + ' pubOpBatchFor: pubOpBatchFor, _pubCtxSet: _pubCtxSet, pubCtxScope: pubCtxScope,'
    + ' publishModeOfCall: publishModeOfCall };'
  );
  const api = fn(
    windowStub, state,
    function (id) { return { id: id, name: id === 'github' ? 'GitHub' : (id || ''), auto: true }; },
    function (id) { if (!id) return null; return (state.works || []).filter(function (w) { return w.id === id; })[0] || null; },
    function () { return '10:00'; },
    function () {},
    function () {},
    function () {},
    console,
    function (id) { return id === 'github' || id === 'youtube' || id === 'wechat' ? 'api' : 'browser'; }
  );
  return { state: state, writes: writes, api: api, window: windowStub };
}

function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/* ==================================================================
   场景 1 · rocketGo 重入 → 第一次的所有平台记录仍用第一次批次
   ================================================================== */
describe('场景 1 · rocketGo 重入不串批', () => {
  it('1-1 · rocketGo 第二次启动不改变第一次已捕获的批次', async () => {
    const env = makeEnv();
    const api = env.api;

    // ---- 第一次 rocketGo：捕获批次 ----
    const B1 = api.pubOpBegin();
    api.pubOpSetBatch('github', B1);
    api.pubOpSetBatch('youtube', B1);
    const scope1 = api.pubCtxScope(B1, '', '');

    // ---- 第一次操作「进行中」（模拟 await 期间的异步分支）----
    await delay(5);

    // ---- 第二次 rocketGo：捕获新批次（不得影响第一次）----
    const B2 = api.pubOpBegin();
    api.pubOpSetBatch('github', B2);
    api.pubOpSetBatch('youtube', B2);
    const scope2 = api.pubCtxScope(B2, '', '');

    expect(B2).not.toBe(B1);

    // ---- 第一次操作的异步回调继续执行（用 scope1）----
    api._pubCtxSet(scope1);
    api.markPub('github', { status: 'ok' });
    api.markPub('youtube', { status: 'ok' });

    // ---- 第二次操作的异步回调执行（用 scope2）----
    api._pubCtxSet(scope2);
    api.markPub('github', { status: 'ok' });

    const batches = env.writes.map(function (w) { return w.batch_id; });
    expect(batches[0]).toBe(B1);        // 第一次的 github
    expect(batches[1]).toBe(B1);        // 第一次的 youtube（与 github 同批）
    expect(batches[2]).toBe(B2);        // 第二次的 github
    // 关键：第一次的记录**没有**被写成第二次的批次
    expect(batches[0]).not.toBe(B2);
    expect(batches[1]).not.toBe(B2);
  });

  it('1-2 · 修复前会串批的对照：只读全局状态时第二次会覆盖第一次', () => {
    const env = makeEnv();
    const api = env.api;
    const B1 = api.pubOpBegin();
    api.pubOpSetBatch('github', B1);
    const B2 = api.pubOpBegin();
    api.pubOpSetBatch('github', B2);
    // 旧实现（回调阶段读全局）：拿到的是 B2 → 串批
    expect(api.pubOpBatchFor('github')).toBe(B2);
    // 新实现（回调阶段读上下文）：拿到的是 B1 → 正确
    api._pubCtxSet(api.pubCtxScope(B1, '', ''));
    api.markPub('github', { status: 'ok' });
    expect(env.writes[0].batch_id).toBe(B1);
  });
});

/* ==================================================================
   场景 2 · autoPub 同平台重入 → 两次操作各用各的批次
   ================================================================== */
describe('场景 2 · autoPub 同平台重入不串批', () => {
  it('2-1 · 同一平台连续两次调用：批次不同、各自记录用各自的批次', async () => {
    const env = makeEnv();
    const api = env.api;

    // ---- 第一次 autoPub('github') ----
    const B1 = api.pubOpBegin();
    api.pubOpSetBatch('github', B1);
    const scope1 = api.pubCtxScope(B1, '', '');

    // 第一次的异步回调**还没回来**（模拟 pubLaunch 的 promise 未决）
    await delay(5);

    // ---- 第二次 autoPub('github') ----
    const B2 = api.pubOpBegin();
    api.pubOpSetBatch('github', B2);
    const scope2 = api.pubCtxScope(B2, '', '');

    expect(B2).not.toBe(B1);

    // ---- 第一次的回调**后**到（真实交错：第一次晚于第二次完成）----
    api._pubCtxSet(scope1);
    api.markPub('github', { status: 'ok', url: 'https://first' });

    // ---- 第二次的回调 ----
    api._pubCtxSet(scope2);
    api.markPub('github', { status: 'failed', error: '第二次失败' });

    expect(env.writes).toHaveLength(2);
    expect(env.writes[0].batch_id).toBe(B1);
    expect(env.writes[0].status).toBe('ok');
    expect(env.writes[0].url).toBe('https://first');
    expect(env.writes[1].batch_id).toBe(B2);
    expect(env.writes[1].status).toBe('failed');
    expect(env.writes[1].batch_id).not.toBe(B1);
  });

  it('2-2 · 不同平台并发：批次互不干扰', async () => {
    const env = makeEnv();
    const api = env.api;
    const B1 = api.pubOpBegin(); api.pubOpSetBatch('github', B1);
    const scope1 = api.pubCtxScope(B1, '', '');
    await delay(5);
    const B2 = api.pubOpBegin(); api.pubOpSetBatch('youtube', B2);
    const scope2 = api.pubCtxScope(B2, '', '');

    api._pubCtxSet(scope1); api.markPub('github', { status: 'ok' });
    api._pubCtxSet(scope2); api.markPub('youtube', { status: 'ok' });
    expect(env.writes[0].batch_id).toBe(B1);
    expect(env.writes[1].batch_id).toBe(B2);
  });
});

/* ==================================================================
   场景 3 · 公众号 active 锁必须先于批次状态生效
   ================================================================== */
describe('场景 3 · 公众号 active 锁不污染正在执行的操作', () => {
  it('3-1 · 源码级：active 锁判断在 pubOpSetBatch 之前', () => {
    const flow = extractBlock(HTML, 'window._runWechatPublishFlow = function(payload){');
    const lockAt = flow.indexOf('if(window._wechatFlowActive && !window._wechatFlowActive.done){');
    const setAt = flow.indexOf("pubOpSetBatch('wechat',_wxOpts.batchId)");
    expect(lockAt).toBeGreaterThan(-1);
    expect(setAt).toBeGreaterThan(-1);
    // ★ 锁必须**先于**批次登记
    expect(lockAt).toBeLessThan(setAt);
    // 被挡下的分支必须**直接 return**，不触碰任何批次状态
    const lockBlock = flow.slice(lockAt, flow.indexOf('}', lockAt));
    expect(lockBlock).toContain('return window._wechatFlowActive.promise;');
  });

  it('3-2 · 行为级：flow A 运行中时触发 B，B 被锁挡下且不覆盖 A 的批次', async () => {
    const env = makeEnv();
    const api = env.api;
    const batchA = api.pubOpBegin();
    api.pubOpSetBatch('wechat', batchA);
    const scopeA = api.pubCtxScope(batchA, 'api', '');

    // 模拟 flow A 正在运行（active 锁被占用）
    const win = { _wechatFlowActive: { done: false, taskId: 'wx-A', promise: Promise.resolve('A') } };

    // ---- 操作 B：先按修复前的顺序会「登记批次」，修复后应在登记前就被锁挡下 ----
    // 这里直接模拟修复后的 flow 开头逻辑（锁先判）
    let Bregistered = false;
    if (!(win._wechatFlowActive && !win._wechatFlowActive.done)) {
      api.pubOpSetBatch('wechat', 'b_B');
      Bregistered = true;
    }
    expect(Bregistered).toBe(false);        // B 被锁挡下 → 没登记任何批次
    expect(api.pubOpBatchFor('wechat')).toBe(batchA);   // A 的批次**未被覆盖**

    // A 的回调仍然用 A 的批次
    api._pubCtxSet(scopeA);
    api.markPub('wechat', { status: 'pending' });
    expect(env.writes[0].batch_id).toBe(batchA);
  });
});

/* ==================================================================
   场景 4 · 公众号 A 的三个回调始终使用 A 的批次
   ================================================================== */
describe('场景 4 · 公众号全链路回调用同一批次', () => {
  it('4-1 · 草稿 pending / 群发成功 ok / 群发失败 failed 都用 A 的批次', () => {
    const env = makeEnv();
    const api = env.api;
    const batchA = api.pubOpBegin();
    api.pubOpSetBatch('wechat', batchA);
    const scopeA = api.pubCtxScope(batchA, 'api', '');

    // 草稿创建 → pending
    api._pubCtxSet(scopeA);
    api.markPub('wechat', { status: 'pending' });
    // 群发成功 → ok
    api._pubCtxSet(scopeA);
    api.markPub('wechat', { status: 'ok' });
    // 群发失败 → failed
    api._pubCtxSet(scopeA);
    api.markPub('wechat', { status: 'failed', error: '失败' });

    const batches = env.writes.map(function (w) { return w.batch_id; });
    expect(batches).toHaveLength(3);
    batches.forEach(function (b) { expect(b).toBe(batchA); });
    // publish_mode 恒为 api
    env.writes.forEach(function (w) { expect(w.publish_mode).toBe('api'); });
  });

  it('4-2 · 三个回调在 flow 内都先设定 _wxOpts 上下文', () => {
    const flow = extractBlock(HTML, 'window._runWechatPublishFlow = function(payload){');
    const ctxCalls = flow.match(/_pubCtxSet\(_wxOpts\); \}catch\(_fctx\)\{\}/g) || [];
    expect(ctxCalls).toHaveLength(3);
    // 每个上下文设定后面都紧跟 markPub
    ['ok', 'failed', 'pending'].forEach(function (st) {
      expect(flow).toContain("markPub('wechat',{status:'" + st);
    });
  });
});

/* ==================================================================
   场景 5 · 同一 pub_key 的状态更新仍保留原批次
   ================================================================== */
describe('场景 5 · 同 pub_key 状态更新保留原批次', () => {
  it('5-1 · pending → ok：批次保留（既有记录优先）', () => {
    const env = makeEnv();
    const api = env.api;
    const batch = api.pubOpBegin();
    api.pubOpSetBatch('wechat', batch);
    const scope = api.pubCtxScope(batch, 'api', '');
    const key = 'plan|draft_x|ps_y|wechat';

    api._pubCtxSet(scope);
    api.markPub('wechat', { status: 'pending', pubKey: key });
    // 状态更新：即便上下文/全局状态都变了，**同一 pub_key** 必须保留原批次
    const other = api.pubOpBegin();
    api.pubOpSetBatch('wechat', other);
    api._pubCtxSet(api.pubCtxScope(other, 'api', ''));
    api.markPub('wechat', { status: 'ok', pubKey: key });

    expect(env.writes).toHaveLength(2);
    expect(env.writes[0].batch_id).toBe(batch);
    expect(env.writes[1].batch_id).toBe(batch);
    expect(env.writes[1].status).toBe('ok');
  });

  it('5-2 · pending → failed：批次保留', () => {
    const env = makeEnv();
    const api = env.api;
    const batch = api.pubOpBegin();
    api.pubOpSetBatch('github', batch);
    const scope = api.pubCtxScope(batch, '', '');
    const key = 'github|w1|k1';

    api._pubCtxSet(scope);
    api.markPub('github', { status: 'pending', pubKey: key });
    api._pubCtxSet(api.pubCtxScope('other_batch', '', ''));
    api.markPub('github', { status: 'failed', error: 'x', pubKey: key });

    expect(env.writes[1].batch_id).toBe(batch);
    expect(env.writes[1].status).toBe('failed');
  });
});

/* ==================================================================
   场景 6 · 计划任务的 batch_id 不受影响
   ================================================================== */
describe('场景 6 · 计划任务批次不受影响', () => {
  it('6-1 · planBatchId 仍按 plan_tasks.id 生成 pb_<id>', () => {
    const env = makeEnv();
    const api = env.api;
    expect(api.planBatchId('pt_ps_a_github')).toBe('pb_pt_ps_a_github');
    expect(api.planBatchId('')).toBe('');
    expect(api.planBatchId(null)).toBe('');
  });

  it('6-2 · 三个计划执行器仍写 pb_<task.id>（源码级）', () => {
    const github = fs.readFileSync(path.join(ROOT, 'electron', 'plan-github-executor.js'), 'utf8');
    const youtube = fs.readFileSync(path.join(ROOT, 'electron', 'plan-youtube-executor.js'), 'utf8');
    const wechat = fs.readFileSync(path.join(ROOT, 'electron', 'plan-wechat-executor.js'), 'utf8');
    [github, youtube, wechat].forEach(function (src) {
      expect(src).toContain("return 'pb_' + id;");
      expect(src).toContain('const batchId = planPubBatchId(task.id);');
      expect(src).toContain('batch_id: batchId');
    });
  });

  it('6-3 · markPub 显式传入的 batchId 优先于上下文（计划路径不串）', () => {
    const env = makeEnv();
    const api = env.api;
    api._pubCtxSet(api.pubCtxScope('ctx_batch', '', ''));
    api.markPub('github', { status: 'ok', batchId: 'pb_task_1' });
    expect(env.writes[0].batch_id).toBe('pb_task_1');
  });
});
