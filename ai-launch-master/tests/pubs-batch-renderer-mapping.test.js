'use strict';

// Rokit · G0 第三批 · 发布记录三字段（batch_id / publish_mode / publish_account）
//   从数据库到 renderer 的传递映射 —— 定向测试
//
// 背景：
//   G0 第一、二批已经把 batch_id / publish_mode / publish_account 正确**写进数据库**，
//   但 renderer 侧有两个字段白名单没有映射这三个字段，导致它们在读取时**被丢弃**：
//     ① index.html 的 mergePubRowsFromDb()  → state.pubLog
//     ② renderer-utils/dashboard-view.js 的 normalizePub() → window.__pubView
//   本文件验证两处映射已补齐，且**旧库缺列**时安全降级为空串。
//
// 跑的是**生产代码本身**（从 index.html / dashboard-view.js 按花括号配平切出来执行），
// 不是字符串断言、不是 mock 数据源。
//
// 覆盖：
//   M1  mergePubRowsFromDb：DB 行 → state.pubLog，三字段原值传递
//   M2  mergePubRowsFromDb：旧版 v11 缺列（**键不存在**，不是 NULL）→ 三字段落成 ''
//   M3  normalizePub / window.__pubView：三字段原值保留
//   M4  既有批次保持：DB 回填记录在后续状态更新时能读到既有 batch_id
//
// ★ 全部测试都在内存 / 隔离环境运行，不触碰生产数据库、不做任何真实平台发布。

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const DASH_SRC = fs.readFileSync(path.join(ROOT, 'renderer-utils', 'dashboard-view.js'), 'utf8').replace(/\r\n/g, '\n');

/* ---------- 通用：从源码里按花括号配平切出一个函数 ---------- */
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

/* ==================================================================
   M1 / M2 · mergePubRowsFromDb（index.html 的生产函数）
   ================================================================== */

// 切出真实的 mergePubRowsFromDb（它只用 state，不需要别的依赖）
const MERGE_SRC = extractBlock(HTML, 'function mergePubRowsFromDb(ps){');

function runMerge(dbRows, state) {
  const st = state || { pubLog: [] };
  const fn = new Function('state', MERGE_SRC + '\nreturn mergePubRowsFromDb;');
  const merge = fn(st);
  const out = merge(dbRows || []);
  return { state: st, out: out };
}

// 一条带 v12 三字段的 DB 行（字段名与 store.js 的 pubs 表列名一致）
const DB_ROW_V12 = {
  id: 7, work_id: 'w1', platform: 'GitHub', platform_id: 'github',
  status: 'ok', title: 'v1', body: 'b', tags: 't', time: '10:00',
  url: 'https://example.com/r', error: '', video_id: '',
  pub_key: 'gh|w1|1', created_at: '2026-10-20T02:30:00.000Z',
  batch_id: 'pb_test_001', publish_mode: 'api', publish_account: 'test-account'
};

// 一条**旧版 v11** 的 DB 行：完全没有这三个键（模拟 pubs 表还没有这三列）
const DB_ROW_V11 = {
  id: 8, work_id: 'w2', platform: 'YouTube', platform_id: 'youtube',
  status: 'ok', title: '旧记录', body: 'b', tags: 't', time: '11:00',
  url: '', error: '', video_id: '',
  pub_key: 'yt|w2|1', created_at: '2026-10-21T02:30:00.000Z'
};

describe('M1/M2 · mergePubRowsFromDb：DB → state.pubLog 字段映射', () => {
  it('M1 · 三字段从 DB 行原样传递到 state.pubLog', () => {
    const r = runMerge([DB_ROW_V12]);
    expect(r.state.pubLog).toHaveLength(1);
    const row = r.state.pubLog[0];
    expect(row.batch_id).toBe('pb_test_001');
    expect(row.publish_mode).toBe('api');
    expect(row.publish_account).toBe('test-account');
    // 既有字段不受影响
    expect(row.recId).toBe(7);
    expect(row.platform_id).toBe('github');
    expect(row.status).toBe('ok');
    expect(row.pub_key).toBe('gh|w1|1');
    expect(row.created_at).toBe('2026-10-20T02:30:00.000Z');
  });

  it('M2 · 旧版 v11 缺列（键不存在）→ 三字段落成空串，不抛异常', () => {
    // 前置确认：夹具确实**没有**这三个键（不是值为 NULL）
    expect('batch_id' in DB_ROW_V11).toBe(false);
    expect('publish_mode' in DB_ROW_V11).toBe(false);
    expect('publish_account' in DB_ROW_V11).toBe(false);

    let r = null;
    expect(function () { r = runMerge([DB_ROW_V11]); }).not.toThrow();
    expect(r.state.pubLog).toHaveLength(1);
    const row = r.state.pubLog[0];
    expect(row.batch_id).toBe('');
    expect(row.publish_mode).toBe('');
    expect(row.publish_account).toBe('');
    // 不是 undefined
    expect(row.batch_id).not.toBe(undefined);
    expect(row.publish_mode).not.toBe(undefined);
    expect(row.publish_account).not.toBe(undefined);
    // 既有字段仍然正常
    expect(row.recId).toBe(8);
    expect(row.platform_id).toBe('youtube');
  });

  it('M2b · 旧记录**不得**被推测出批次（不按平台 / 时间 / 账号反查）', () => {
    // 构造一条与 DB_ROW_V12 **平台、时间、账号完全相同**的旧行，
    // 但它本身没有这三个键 → 映射后仍然必须全是空串。
    //   （若代码按 platform/time/账号反查去"推测"批次，这里就会漏出 'pb_test_001'。）
    const legacy = {
      id: 9, work_id: 'w1', platform: 'GitHub', platform_id: 'github',
      status: 'ok', title: 'v1', body: 'b', tags: 't', time: '10:00',
      url: 'https://example.com/r', error: '', video_id: '',
      pub_key: 'gh|w1|1', created_at: '2026-10-20T02:30:00.000Z'
    };
    expect('batch_id' in legacy).toBe(false);
    const r = runMerge([legacy]);
    const row = r.state.pubLog[0];
    expect(row.batch_id).toBe('');
    expect(row.publish_mode).toBe('');
    expect(row.publish_account).toBe('');
  });

  it('M2c · 键存在但值为 NULL / 空串 → 同样落成空串', () => {
    const r = runMerge([Object.assign({}, DB_ROW_V12, {
      batch_id: null, publish_mode: '', publish_account: undefined
    })]);
    const row = r.state.pubLog[0];
    expect(row.batch_id).toBe('');
    expect(row.publish_mode).toBe('');
    expect(row.publish_account).toBe('');
  });
});

/* ==================================================================
   M3 · normalizePub / window.__pubView（dashboard-view.js 的生产代码）
   ================================================================== */

function loadDashView(state) {
  const host = {};
  new Function('window', DASH_SRC)(host);
  const PLATFORMS = [
    { id: 'github', name: 'GitHub', color: '#24292F' },
    { id: 'youtube', name: 'YouTube', color: '#FF0000' },
    { id: 'x', name: 'X (Twitter)', color: '#000000' },
    { id: 'wechat', name: '微信公众号', color: '#07C160' }
  ];
  host.RokitDashboardView.create({
    state: state,
    esc: (s) => String(s == null ? '' : s),
    platforms: PLATFORMS,
    go: () => {},
    toast: () => {},
    findWork: (id) => (state.works || []).find((w) => w.id === id) || null,
    formatRelTime: () => ''
  });
  return host.__pubView;
}

describe('M3 · normalizePub：三个字段保留到 window.__pubView', () => {
  it('M3 · 带三字段的发布记录在 __pubView 里保留原值', () => {
    const state = {
      pubLog: [
        {
          recId: 7, platform: 'GitHub', platform_id: 'github', status: 'ok',
          title: 'v1', time: '10:00', created_at: '2026-10-20T02:30:00.000Z',
          pub_key: 'gh|w1|1', work_id: 'w1',
          batch_id: 'pb_test_001', publish_mode: 'api', publish_account: 'test-account'
        }
      ],
      works: []
    };
    const view = loadDashView(state);
    const rows = view.records();
    expect(rows).toHaveLength(1);
    expect(rows[0].batch_id).toBe('pb_test_001');
    expect(rows[0].publish_mode).toBe('api');
    expect(rows[0].publish_account).toBe('test-account');
    // 既有字段不受影响
    expect(rows[0].platform_id).toBe('github');
    expect(rows[0].status).toBe('ok');
    expect(rows[0].pub_key).toBe('gh|w1|1');
    expect(rows[0].recId).toBe(7);
  });

  it('M3b · 缺三字段的旧记录 → 归一化后是空串（不是 undefined）', () => {
    const state = {
      pubLog: [
        {
          recId: 8, platform: 'YouTube', platform_id: 'youtube', status: 'ok',
          title: '旧记录', time: '11:00', created_at: '2026-10-21T02:30:00.000Z',
          pub_key: 'yt|w2|1', work_id: 'w2'
        }
      ],
      works: []
    };
    const view = loadDashView(state);
    const rows = view.records();
    expect(rows).toHaveLength(1);
    expect(rows[0].batch_id).toBe('');
    expect(rows[0].publish_mode).toBe('');
    expect(rows[0].publish_account).toBe('');
    expect(rows[0].batch_id).not.toBe(undefined);
  });

  it('M3c · DB → state.pubLog → __pubView 全链路贯通', () => {
    // 先经 mergePubRowsFromDb（生产函数），再经 normalizePub（生产函数）
    const r = runMerge([DB_ROW_V12]);
    const state = { pubLog: r.state.pubLog, works: [] };
    const view = loadDashView(state);
    const rows = view.records();
    expect(rows).toHaveLength(1);
    expect(rows[0].batch_id).toBe('pb_test_001');
    expect(rows[0].publish_mode).toBe('api');
    expect(rows[0].publish_account).toBe('test-account');
  });
});

/* ==================================================================
   M4 · 既有批次保持（DB 回填记录 → 后续状态更新仍用原批次）
   ================================================================== */

// 切出 markPub 依赖的最小生产代码集合（沿用 pubs-batch-fields.test.js 的范式）
const RENDERER_SRC = [
  extractBlock(HTML, 'function newPubKey(pid){'),
  extractBlock(HTML, 'function newBatchId(){'),
  extractBlock(HTML, 'function planBatchId(taskId){'),
  extractBlock(HTML, 'function pubOpBegin(){'),
  extractBlock(HTML, 'function pubOpSetBatch(platformId,batchId){'),
  extractBlock(HTML, 'function pubOpBatchFor(platformId){'),
  extractBlock(HTML, 'function pubAccountFetch(platformId,timeoutMs){'),
  extractBlock(HTML, 'function pubAccountReady(platformId){'),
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
  extractBlock(HTML, 'window.markPub=function(id){'),
  extractBlock(HTML, 'window.attachPubWork=function(pubKey,workId){')
].join('\n');

// 构造 markPub 的沙箱环境
//   opts.state.pubLog  —— 模拟「已经从 DB 回填到 state.pubLog 的记录」
//   opts.writes       —— 捕获 addPub 的 payload（观察写入的批次）
function makeMarkPubEnv(opts) {
  const o = opts || {};
  // ★ 传入的 state 若是 mergePubRowsFromDb 产出的（只有 pubLog），
  //   必须补齐 markPub 运行所需的其余状态字段 —— 否则 state.pubByPlatform[id] 会抛错。
  const state = o.state || {};
  const base = {
    copies: { github: { title: '标题', body: '正文', tags: ['t'], done: false, time: '' } },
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
  // 用传入 state 覆盖默认值（保留 mergePubRowsFromDb 产出的 pubLog）
  Object.keys(state).forEach(function (k) { base[k] = state[k]; });
  if (!base.copies) base.copies = {};
  if (!base.copies.github) {
    base.copies.github = { title: '标题', body: '正文', tags: ['t'], done: false, time: '' };
  }
  if (!base.works || !base.works.length) base.works = [{ id: 'w1', name: '作品一' }];
  if (!base.kpis) base.kpis = {};
  if (!base.pubByPlatform) base.pubByPlatform = {};
  if (!base.milestones) base.milestones = [];
  if (!base.__pubOp) base.__pubOp = { batchId: '', accounts: {}, batchByPlatform: {} };
  if (base.curWork === undefined) base.curWork = 'w1';
  if (base.planOwnerId === undefined) base.planOwnerId = 'w1';
  if (base.copiesOwner === undefined) base.copiesOwner = 'w1';
  const writes = [];
  const windowStub = {
    api: {
      addPub: function (payload) {
        writes.push(payload);
        return Promise.resolve(payload);
      }
    },
    attachPubWork: null
  };
  const fn = new Function(
    'window', 'state', 'pf', 'findWork', 'nowHM', 'toast', 'renderFlow',
    'pushMilestoneIfFirst', 'console', 'pubModeOf', 'pubAccountOf',
    RENDERER_SRC + '\nreturn { markPub: window.markPub, attachPubWork: window.attachPubWork,'
    + ' newBatchId: newBatchId, pubOpBegin: pubOpBegin, pubOpSetBatch: pubOpSetBatch,'
    + ' pubOpBatchFor: pubOpBatchFor, publishModeOfCall: publishModeOfCall,'
    + ' pubAccountFetch: pubAccountFetch };'
  );
  const api = fn(
    windowStub, base,
    function (id) { return { id: id, name: id === 'github' ? 'GitHub' : id, auto: true }; },
    function (id) { if (!id) return null; return (base.works || []).filter(function (w) { return w.id === id; })[0] || null; },
    function () { return '10:00'; },
    function () {},
    function () {},
    function () {},
    console,
    function (id) { return id === 'github' || id === 'youtube' || id === 'wechat' ? 'api' : 'browser'; },
    function (id) { return Promise.resolve(''); }
  );
  windowStub.attachPubWork = api.attachPubWork;
  return { state: base, writes: writes, api: api, window: windowStub };
}

describe('M4 · 既有批次保持：DB 回填记录在状态更新时沿用原批次', () => {
  it('M4 · DB 回填记录含 batch_id → 同 pub_key 的状态更新沿用该批次', () => {
    // 模拟：mergePubRowsFromDb 回填后的 state.pubLog 里已有这条记录
    const r = runMerge([Object.assign({}, DB_ROW_V12, { status: 'pending' })]);
    const state = r.state;
    // 记录确实在内存里，且带上了原有批次
    expect(state.pubLog).toHaveLength(1);
    expect(state.pubLog[0].batch_id).toBe('pb_test_001');
    expect(state.pubLog[0].publish_mode).toBe('api');
    expect(state.pubLog[0].publish_account).toBe('test-account');

    // 在同一个沙箱里跑 markPub：同一 pub_key 的 pending → ok 状态更新
    const env = makeMarkPubEnv({ state: state });
    env.api.markPub('github', { status: 'ok', pubKey: 'gh|w1|1' });

    expect(env.writes).toHaveLength(1);
    const w = env.writes[0];
    // ★ 既有批次被沿用（没有重新生成）
    expect(w.batch_id).toBe('pb_test_001');
    // 既有发布方式 / 账号也被沿用
    expect(w.publish_mode).toBe('api');
    expect(w.publish_account).toBe('test-account');
    // pub_key 幂等规则不被破坏：仍是同一个键
    expect(w.pub_key).toBe('gh|w1|1');
    // status 正常更新
    expect(w.status).toBe('ok');
  });

  it('M4b · 对照：修复前 DB 回填行**读不到** batch_id（映射缺失的直接后果）', () => {
    // 这条用例**锁定本批修复的必要性**：
    //   若 mergePubRowsFromDb 不映射 batch_id，state.pubLog 里的 DB 行就没有批次，
    //   markPub 的既有批次优先级链就会落到后面的兜底分支（重新生成批次）。
    //   这里用「手工构造一个没有 batch_id 的 DB 回填行」模拟修复前状态，
    //   验证它与修复后（上面 M4）的行为**确实不同** —— 证明映射是必需的。
    const legacyState = { pubLog: [] };
    // 模拟修复前：DB 行没有 batch_id
    legacyState.pubLog.push({
      recId: 7, platform: 'GitHub', platform_id: 'github', status: 'pending',
      title: 'v1', time: '10:00', created_at: '2026-10-20T02:30:00.000Z',
      pub_key: 'gh|w1|1', work_id: 'w1'
      // ★ 没有 batch_id / publish_mode / publish_account
    });
    const env = makeMarkPubEnv({ state: legacyState });
    env.api.markPub('github', { status: 'ok', pubKey: 'gh|w1|1' });
    expect(env.writes).toHaveLength(1);
    const w = env.writes[0];
    // 没有既有批次可沿用 → 走兜底生成（与 M4 的 'pb_test_001' **不同**）
    expect(w.batch_id).not.toBe('pb_test_001');
    expect(String(w.batch_id || '')).not.toBe('');
    // 但 pub_key 幂等规则依然不被破坏
    expect(w.pub_key).toBe('gh|w1|1');
  });

  it('M4c · 既有记录没有批次时（历史记录）→ 状态更新仍不破坏 pub_key 幂等', () => {
    const r = runMerge([DB_ROW_V11]);   // v11 旧记录：映射后 batch_id === ''
    const env = makeMarkPubEnv({ state: r.state });
    env.api.markPub('youtube', { status: 'ok', pubKey: 'yt|w2|1' });
    expect(env.writes).toHaveLength(1);
    expect(env.writes[0].pub_key).toBe('yt|w2|1');
    expect(env.writes[0].status).toBe('ok');
  });
});
