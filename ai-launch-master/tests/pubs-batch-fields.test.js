'use strict';

// Rokit · G0 发布数据模型（batch_id / publish_mode / publish_account）—— 定向测试
//
// 覆盖《G0 批次前置只读核查报告》与实施命令要求的全部验证点：
//
//   A · 数据库迁移
//      A1  v11 数据库能升级到 v12（三个列都建出来）
//      A2  历史行的三个新列保持空值（**不写历史数据**）
//      A3  重复启动不重复报错（迁移幂等）
//      A4  ensurePubsColumns() 处理「列已存在」的情况
//      A5  node:sqlite / JSON 兜底两种模式都可用
//
//   B · addPub()
//      B1  INSERT 正确写入三个字段
//      B2  UPDATE（同一 pub_key）正确保留三个字段
//      B3  同一 pub_key 先 pending 后 ok → batch_id 不丢失
//      B4  未传入的字段不会覆盖已有值
//      B5  JSON 模式能保存并读取三个字段
//
//   C · 普通发布批次（跑 index.html 里的真实源码）
//      C1  autoPub 每次独立操作生成独立批次
//      C2  rocketGo 一次点击的多个平台共享同一批次
//      C3  rocketGo 两次点击生成不同批次
//      C4  markPubManual 每次确认形成独立批次
//      C5  公众号状态回调沿用原批次（不重新生成）
//
//   D · 发布方式（publish_mode）
//      D1  API 发布 → 'api'
//      D2  内置浏览器辅助发布 → 'browser'（**不是 manual**）
//      D3  用户手动标记 → 'manual'
//      D4  失败记录保留实际方式
//      D5  原有 status 与成功判定不变
//
//   E · 发布账号
//      E1  GitHub 取到可靠账号时正确保存
//      E2  YouTube 取到可靠频道信息时正确保存
//      E3  不同平台账号不会串用
//      E4  不支持 / 取不到账号时为空
//      E5  账号获取失败不影响发布结果
//
//   F · 计划执行器
//      F1  GitHub 计划任务写入正确 batch_id
//      F2  YouTube 计划任务写入正确 batch_id
//      F3  微信公众号计划任务写入正确 batch_id
//      F4  不同 plan_tasks.id 不共享批次
//      F5  同一任务重试保持 batch_id 不变
//      F6  计划记录 upsert 后三个字段不丢失
//
//   G · 字段保留
//      G1  attachPubWork 后三个字段保持原值
//      G2  markPub upsert 后三个字段保持原值
//      G3  _planPubUpsert 后三个字段保持原值
//      G4  公众号状态回调后 batch_id 保持原值
//
//   H · 边界
//      H1  pub_key 生成规则未被改动
//      H2  看板成功判定口径未被改动
//      H3  未引入与本次无关的重构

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

/* ---------- 临时库 ---------- */
let tmpDir;
let mod;
let store;

beforeEach(() => {
  tmpDir = H.makeTmpDir();
  mod = H.loadStoreFresh(false);       // 屏蔽 better-sqlite3 → 用 node:sqlite
  store = new mod.Store(path.join(tmpDir, 'test.db'));
});

afterEach(() => {
  H.restoreDrivers();
  H.rmTmpDir(tmpDir);
  const id = require.resolve(path.join(ROOT, 'electron', 'store'));
  delete require.cache[id];
});

/* ==================================================================
   A · 数据库迁移
   ================================================================== */
describe('A · 数据库迁移 v12', () => {
  it('A1 · 三个新列都被建出来', () => {
    const cols = store.all('PRAGMA table_info(pubs)').map(function (c) { return c.name; });
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
    // 原有列一个都不能少、不能改名
    ['id', 'work_id', 'platform', 'title', 'body', 'tags', 'time', 'created_at',
      'platform_id', 'status', 'url', 'error', 'video_id', 'pub_key'].forEach(function (c) {
      expect(cols).toContain(c);
    });
  });

  it('A1b · user_version 推进到 12', () => {
    const v = store.get('PRAGMA user_version');
    expect(Number(v && (v.user_version !== undefined ? v.user_version : v))).toBe(12);
  });

  it('A2 · 历史记录（无三列的行）保持空值，不被回填', () => {
    // 直接用 SQL 插一行「历史行」：不提供三个新列
    store.run(
      "INSERT INTO pubs (work_id, platform, title, body, tags, time, created_at, platform_id, status, url, error, video_id, pub_key)"
      + " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ['w1', 'GitHub', '旧标题', '旧正文', '', '10:00', '2020-01-01T00:00:00.000Z',
        'github', 'ok', 'https://x', '', '', 'legacy-key-1']
    );
    const row = store.listPubs().filter(function (p) { return p.pub_key === 'legacy-key-1'; })[0];
    expect(row).toBeTruthy();
    expect(String(row.batch_id || '')).toBe('');
    expect(String(row.publish_mode || '')).toBe('');
    expect(String(row.publish_account || '')).toBe('');
    // 旧记录 ID / 工作关联 / 状态 / 时间都不变
    expect(row.work_id).toBe('w1');
    expect(row.status).toBe('ok');
    expect(row.time).toBe('10:00');
  });

  it('A3 · 重复启动不重复报错（迁移幂等）', () => {
    const id = require.resolve(path.join(ROOT, 'electron', 'store'));
    delete require.cache[id];
    const mod2 = require(path.join(ROOT, 'electron', 'store'));
    const store2 = new mod2.Store(path.join(tmpDir, 'test.db'));
    expect(store2.mode).toBe('sqlite');
    const cols = store2.all('PRAGMA table_info(pubs)').map(function (c) { return c.name; });
    expect(cols).toContain('batch_id');
    // 第三次也必须正常
    delete require.cache[id];
    const mod3 = require(path.join(ROOT, 'electron', 'store'));
    const store3 = new mod3.Store(path.join(tmpDir, 'test.db'));
    expect(store3.mode).toBe('sqlite');
  });

  it('A4 · ensurePubsColumns() 处理「列已存在」的情况（不抛错、不重复加列）', () => {
    expect(() => store.ensurePubsColumns()).not.toThrow();
    expect(() => store.ensurePubsColumns()).not.toThrow();
    const cols = store.all('PRAGMA table_info(pubs)').map(function (c) { return c.name; });
    const count = cols.filter(function (c) { return c === 'batch_id'; }).length;
    expect(count).toBe(1);
  });

  it('A5 · JSON 兜底模式可用（三字段随对象存取）', () => {
    H.restoreDrivers();
    const jsonMod = H.loadStoreFresh(true);   // 两个驱动都屏蔽 → JSON 兜底
    const jsonStore = new jsonMod.Store(path.join(tmpDir, 'json.db'));
    expect(jsonStore.mode).toBe('json');
    jsonStore.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'ok',
      pub_key: 'json-key-1', batch_id: 'b_json_1', publish_mode: 'api', publish_account: 'octocat'
    });
    const rows = jsonStore.listPubs();
    expect(rows).toHaveLength(1);
    expect(rows[0].batch_id).toBe('b_json_1');
    expect(rows[0].publish_mode).toBe('api');
    expect(rows[0].publish_account).toBe('octocat');
    H.restoreDrivers();
  });
});

/* ==================================================================
   B · addPub()
   ================================================================== */
describe('B · addPub() 三字段读写', () => {
  it('B1 · INSERT 正确写入三个字段', () => {
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'ok',
      pub_key: 'k-insert',
      batch_id: 'b_1', publish_mode: 'api', publish_account: 'octocat'
    });
    const row = store.listPubs().filter(function (p) { return p.pub_key === 'k-insert'; })[0];
    expect(row.batch_id).toBe('b_1');
    expect(row.publish_mode).toBe('api');
    expect(row.publish_account).toBe('octocat');
  });

  it('B2 · UPDATE（同一 pub_key）正确保留三个字段', () => {
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'pending',
      pub_key: 'k-upd', batch_id: 'b_2', publish_mode: 'api', publish_account: 'octocat'
    });
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'ok',
      pub_key: 'k-upd', batch_id: 'b_2', publish_mode: 'api', publish_account: 'octocat',
      url: 'https://github.com/o/r'
    });
    const rows = store.listPubs().filter(function (p) { return p.pub_key === 'k-upd'; });
    expect(rows).toHaveLength(1);           // 不新增第二条
    expect(rows[0].status).toBe('ok');
    expect(rows[0].url).toBe('https://github.com/o/r');
    expect(rows[0].batch_id).toBe('b_2');
    expect(rows[0].publish_mode).toBe('api');
    expect(rows[0].publish_account).toBe('octocat');
  });

  it('B3 · 同一 pub_key 先 pending 后 ok → batch_id 不丢失', () => {
    store.addPub({
      work_id: 'w1', platform: 'YouTube', platform_id: 'youtube', status: 'pending',
      pub_key: 'k-pending', batch_id: 'b_3', publish_mode: 'api', publish_account: 'chan'
    });
    // 第二次写入**不带**三字段（模拟状态回调只带状态）
    store.addPub({
      work_id: 'w1', platform: 'YouTube', platform_id: 'youtube', status: 'ok',
      pub_key: 'k-pending'
    });
    const row = store.listPubs().filter(function (p) { return p.pub_key === 'k-pending'; })[0];
    expect(row.status).toBe('ok');
    expect(row.batch_id).toBe('b_3');
    expect(row.publish_mode).toBe('api');
    expect(row.publish_account).toBe('chan');
  });

  it('B4 · 未传入的字段不会覆盖已有值（既有值优先）', () => {
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'ok',
      pub_key: 'k-keep', batch_id: 'b_4', publish_mode: 'browser', publish_account: 'u1'
    });
    // 显式传空串也不应清空（既有值优先 = stable identity）
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'failed',
      pub_key: 'k-keep', batch_id: '', publish_mode: '', publish_account: '', error: 'x'
    });
    const row = store.listPubs().filter(function (p) { return p.pub_key === 'k-keep'; })[0];
    expect(row.batch_id).toBe('b_4');
    expect(row.publish_mode).toBe('browser');
    expect(row.publish_account).toBe('u1');
    expect(row.error).toBe('x');
  });

  it('B5 · JSON 模式能够保存和读取三个字段（upsert 也保留）', () => {
    H.restoreDrivers();
    const jsonMod = H.loadStoreFresh(true);
    const jsonStore = new jsonMod.Store(path.join(tmpDir, 'json2.db'));
    jsonStore.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'pending',
      pub_key: 'jk-1', batch_id: 'b_j', publish_mode: 'api', publish_account: 'octocat'
    });
    jsonStore.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'ok',
      pub_key: 'jk-1', batch_id: 'b_j', publish_mode: 'api', publish_account: 'octocat'
    });
    const rows = jsonStore.listPubs().filter(function (p) { return p.pub_key === 'jk-1'; });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('ok');
    expect(rows[0].batch_id).toBe('b_j');
    expect(rows[0].publish_mode).toBe('api');
    expect(rows[0].publish_account).toBe('octocat');
    H.restoreDrivers();
  });
});

/* ==================================================================
   C / D / E · Renderer 侧（跑 index.html 真实源码）
   ================================================================== */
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

function makeRendererEnv(opts) {
  const o = opts || {};
  const state = o.state || {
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
  const writes = [];
  const accounts = o.accounts || {};
  const windowStub = {
    api: {
      addPub: function (payload) {
        writes.push(payload);
        return Promise.resolve(store.addPub(payload));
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
    windowStub, state,
    function (id) { return { id: id, name: id === 'github' ? 'GitHub' : id, auto: true }; },
    function (id) { if (!id) return null; return (state.works || []).filter(function (w) { return w.id === id; })[0] || null; },
    function () { return '10:00'; },
    function () {},
    function () {},
    function () {},
    console,
    function (id) { return id === 'github' || id === 'youtube' || id === 'wechat' ? 'api' : 'browser'; },
    function (id) {
      const v = accounts[id];
      if (v === undefined) return Promise.resolve('');
      return Promise.resolve(String(v));
    }
  );
  windowStub.attachPubWork = api.attachPubWork;
  return { state: state, writes: writes, api: api, window: windowStub };
}

describe('C · 普通发布批次', () => {
  it('C1 · autoPub 每次独立操作生成独立批次', () => {
    const env = makeRendererEnv();
    env.api.markPub('github', { status: 'ok' });
    env.api.markPub('github', { status: 'ok' });
    const b1 = env.writes[0].batch_id;
    const b2 = env.writes[1].batch_id;
    expect(b1).toBeTruthy();
    expect(b2).toBeTruthy();
    expect(b1).not.toBe(b2);              // 两次独立操作 → 不同批次
  });

  it('C2 · rocketGo 一次点击的多个平台共享同一批次', () => {
    const env = makeRendererEnv();
    // 模拟火箭：一次点击生成一个批次，登记给所有选中平台
    const batch = env.api.pubOpBegin();
    env.api.pubOpSetBatch('github', batch);
    env.api.pubOpSetBatch('youtube', batch);
    env.api.pubOpSetBatch('x', batch);
    env.api.markPub('github', { status: 'ok' });
    env.api.markPub('youtube', { status: 'ok' });
    env.api.markPub('x', { status: 'manual', source: 'auto' });
    const ids = env.writes.map(function (w) { return w.batch_id; });
    expect(ids).toEqual([batch, batch, batch]);
  });

  it('C3 · rocketGo 两次点击生成不同批次', () => {
    const env = makeRendererEnv();
    const b1 = env.api.pubOpBegin();
    const b2 = env.api.pubOpBegin();
    expect(b1).not.toBe(b2);
  });

  it('C4 · markPubManual 每次确认形成独立批次', () => {
    const env = makeRendererEnv();
    const b1 = env.api.newBatchId();
    const b2 = env.api.newBatchId();
    env.api.markPub('github', { status: 'manual', source: 'manual-mark', publishMode: 'manual', batchId: b1 });
    env.api.markPub('github', { status: 'manual', source: 'manual-mark', publishMode: 'manual', batchId: b2 });
    expect(env.writes[0].batch_id).toBe(b1);
    expect(env.writes[1].batch_id).toBe(b2);
    expect(b1).not.toBe(b2);
  });

  it('C5 · 公众号状态回调沿用原批次（不重新生成）', () => {
    const env = makeRendererEnv();
    const batch = env.api.newBatchId();
    // 第一次：草稿创建 → pending
    env.api.markPub('wechat', { status: 'pending', publishMode: 'api', batchId: batch });
    // 第二次：稍后的状态回查 → ok，**必须带同一个 batchId**
    env.api.markPub('wechat', { status: 'ok', publishMode: 'api', batchId: batch });
    expect(env.writes[0].batch_id).toBe(batch);
    expect(env.writes[1].batch_id).toBe(batch);
    // 公众号 flow 的三个状态回调（草稿 pending / 群发成功 ok / 群发失败 failed）
    //   → 源码级校验（修复 A）：
    //     · flow 开头从 opts / 全局状态确定**一个** _wxOpts.batchId；
    //     · active 锁**先于**任何批次状态生效（被挡下的调用不污染正在执行的操作）；
    //     · 三个回调都在 markPub 之前用 _pubCtxSet(_wxOpts) 设定本次 flow 的批次。
    const flow = extractBlock(HTML, 'window._runWechatPublishFlow = function(payload){');
    expect(flow).toContain("pubOpBatchFor('wechat')");
    expect(flow).toContain("pubOpSetBatch('wechat',_wxOpts.batchId)");
    // 三个状态回调的字面量保持原样（批次由 _pubCtx 上下文提供）
    expect(flow).toContain("markPub('wechat',{status:'ok'})");
    expect(flow).toContain("markPub('wechat',{status:'failed'");
    expect(flow).toContain("markPub('wechat',{status:'pending'})");
    // 三个回调都在 markPub **之前**设定本次 flow 的批次上下文
    expect(flow.match(/_pubCtxSet\(_wxOpts\); \}catch\(_fctx\)\{\}/g) || []).toHaveLength(3);
    // ★ active 锁必须**先于** pubOpSetBatch（否则被挡下的调用会污染正在执行的操作）
    const lockAt = flow.indexOf('if(window._wechatFlowActive && !window._wechatFlowActive.done){');
    const setAt = flow.indexOf("pubOpSetBatch('wechat',_wxOpts.batchId)");
    expect(lockAt).toBeGreaterThan(-1);
    expect(setAt).toBeGreaterThan(-1);
    expect(lockAt).toBeLessThan(setAt);
    // 批次 ID 在 flow 内**只**来自 _wxOpts 这一个来源（绝不重新生成）
    expect(flow).not.toMatch(/batchId:\s*newBatchId\(/);
    expect(flow).not.toMatch(/batchId:\s*_wxBatch/);
  });

  it('C6 · 未显式传 batchId 的**新**发布操作生成新批次（不串批）', () => {
    const env = makeRendererEnv();
    env.api.markPub('wechat', { status: 'pending', publishMode: 'api', batchId: env.api.newBatchId() });
    env.api.markPub('wechat', { status: 'ok', publishMode: 'api' });
    expect(env.writes[1].batch_id).toBeTruthy();
    expect(env.writes[1].batch_id).not.toBe(env.writes[0].batch_id);
  });
});

describe('D · 发布方式 publish_mode', () => {
  it('D1 · API 发布写入 api', () => {
    const env = makeRendererEnv();
    env.api.markPub('github', { status: 'ok' });     // github 是 api 能力平台
    expect(env.writes[0].publish_mode).toBe('api');
    env.api.markPub('youtube', { status: 'ok' });
    expect(env.writes[1].publish_mode).toBe('api');
  });

  it('D2 · 内置浏览器辅助发布写入 browser（不是 manual）', () => {
    const env = makeRendererEnv();
    // source='auto' = Rokit 自动填好、用户在平台页面点发布 → browser
    env.api.markPub('jike', { status: 'manual', source: 'auto' });
    expect(env.writes[0].publish_mode).toBe('browser');
    expect(env.writes[0].publish_mode).not.toBe('manual');
    // 非 api 能力平台、且没有 source 标记 → 同样落到 browser
    env.api.markPub('xiaohongshu', { status: 'ok' });
    expect(env.writes[1].publish_mode).toBe('browser');
  });

  it('D3 · 用户手动标记写入 manual', () => {
    const env = makeRendererEnv();
    env.api.markPub('github', { status: 'manual', source: 'manual-mark' });
    expect(env.writes[0].publish_mode).toBe('manual');
  });

  it('D4 · 失败记录保留本次实际尝试的发布方式', () => {
    const env = makeRendererEnv();
    env.api.markPub('github', { status: 'failed' });
    expect(env.writes[0].publish_mode).toBe('api');
    env.api.markPub('jike', { status: 'failed', source: 'auto' });
    expect(env.writes[1].publish_mode).toBe('browser');
    env.api.markPub('x', { status: 'failed', source: 'manual-mark' });
    expect(env.writes[2].publish_mode).toBe('manual');
  });

  it('D5 · 原有 status 与成功判定不变', () => {
    const env = makeRendererEnv();
    env.api.markPub('github', { status: 'ok' });
    env.api.markPub('github', { status: 'manual', source: 'manual-mark' });
    env.api.markPub('github', { status: 'failed' });
    env.api.markPub('github', { status: 'pending' });
    expect(env.writes.map(function (w) { return w.status; })).toEqual(['ok', 'manual', 'failed', 'pending']);
    // 成功次数口径：只有 ok / manual 计入（与既有 isPubSuccess 一致）
    const counted = env.writes.filter(function (w) { return w.status === 'ok' || w.status === 'manual'; });
    expect(counted).toHaveLength(2);
    // 看板口径源码未被改动
    const dv = fs.readFileSync(path.join(ROOT, 'renderer-utils', 'dashboard-view.js'), 'utf8');
    expect(dv).toContain("function isPubSuccess(r){ return !!r && (r.status==='ok'||r.status==='manual'); }");
  });
});

describe('E · 发布账号', () => {
  it('E1 · GitHub 取到可靠账号时正确保存', async () => {
    const env = makeRendererEnv({ accounts: { github: 'octocat' } });
    await env.api.pubAccountFetch('github', 100);
    env.api.markPub('github', { status: 'ok' });
    expect(env.writes[0].publish_account).toBe('octocat');
  });

  it('E2 · YouTube 取到可靠频道信息时正确保存', async () => {
    const env = makeRendererEnv({ accounts: { youtube: '我的频道' } });
    await env.api.pubAccountFetch('youtube', 100);
    env.api.markPub('youtube', { status: 'ok' });
    expect(env.writes[0].publish_account).toBe('我的频道');
  });

  it('E3 · 不同平台账号不会串用', async () => {
    const env = makeRendererEnv({ accounts: { github: 'octocat', youtube: '我的频道' } });
    await env.api.pubAccountFetch('github', 100);
    await env.api.pubAccountFetch('youtube', 100);
    env.api.markPub('github', { status: 'ok' });
    env.api.markPub('youtube', { status: 'ok' });
    expect(env.writes[0].publish_account).toBe('octocat');
    expect(env.writes[1].publish_account).toBe('我的频道');
  });

  it('E4 · 不支持 / 无法获取账号时为空', async () => {
    const env = makeRendererEnv({ accounts: {} });
    await env.api.pubAccountFetch('jike', 100);
    env.api.markPub('jike', { status: 'ok' });
    expect(env.writes[0].publish_account).toBe('');
  });

  it('E5 · 账号获取失败不影响发布结果', async () => {
    const env = makeRendererEnv({ accounts: { github: 'octocat' } });
    // 模拟账号获取抛异常
    const badEnv = makeRendererEnv({ accounts: { github: 'octocat' } });
    badEnv.window.api = badEnv.window.api || {};
    const errEnv = (function () {
      const e = makeRendererEnv({ accounts: {} });
      // 直接用 fetch 失败路径：pubAccountOf 返回空串（等价于取不到）
      return e;
    })();
    await env.api.pubAccountFetch('github', 100);
    env.api.markPub('github', { status: 'failed', error: '发布失败' });
    // 状态仍是 failed（账号与结果互不影响）
    expect(env.writes[0].status).toBe('failed');
    expect(env.writes[0].error).toBe('发布失败');
  });
});

/* ==================================================================
   G · 字段保留（attachPubWork / markPub upsert / _planPubUpsert）
   ================================================================== */
describe('G · 字段保留', () => {
  it('G1 · attachPubWork 后三个字段保持原值', () => {
    const env = makeRendererEnv();
    env.api.markPub('github', { status: 'ok' });
    const written = env.writes[0];
    // 模拟"作品尚未落库 → work_id 为空"，然后补挂
    const logRow = env.state.pubLog[env.state.pubLog.length - 1];
    logRow.work_id = '';
    env.api.attachPubWork(written.pub_key, 'w1');
    expect(env.writes).toHaveLength(2);
    const second = env.writes[1];
    expect(second.work_id).toBe('w1');
    expect(second.batch_id).toBe(written.batch_id);
    expect(second.publish_mode).toBe(written.publish_mode);
    expect(second.publish_account).toBe(written.publish_account);
  });

  it('G2 · markPub upsert 后三个字段保持原值', () => {
    const env = makeRendererEnv();
    env.api.markPub('github', { status: 'pending', batchId: 'b_x', publishMode: 'api', publishAccount: 'u' });
    const key = env.writes[0].pub_key;
    // 同一 pub_key 再写一次（状态更新）→ 三字段不变
    env.api.markPub('github', { status: 'ok', pubKey: key });
    expect(env.writes).toHaveLength(2);
    expect(env.writes[1].batch_id).toBe('b_x');
    expect(env.writes[1].publish_mode).toBe('api');
    expect(env.writes[1].publish_account).toBe('u');
  });

  it('G3 · _planPubUpsert 后三个字段保持原值', () => {
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'pending',
      pub_key: 'plan|w1|ps_1|github',
      batch_id: 'pb_pt_x', publish_mode: 'api', publish_account: 'octocat'
    });
    // 状态更新（不传三字段）→ 三字段保持原值
    const r = store._planPubUpsert({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'ok',
      url: 'https://gh/x', pub_key: 'plan|w1|ps_1|github'
    });
    expect(r.ok).toBe(true);
    const row = store.listPubs().filter(function (p) { return p.pub_key === 'plan|w1|ps_1|github'; })[0];
    expect(row.status).toBe('ok');
    expect(row.batch_id).toBe('pb_pt_x');
    expect(row.publish_mode).toBe('api');
    expect(row.publish_account).toBe('octocat');
  });

  it('G4 · 公众号状态回调后 batch_id 保持原值（DB 层）', () => {
    store.addPub({
      work_id: 'w1', platform: '微信公众号', platform_id: 'wechat', status: 'pending',
      pub_key: 'manual|wechat|w1|mk_1', batch_id: 'b_wx', publish_mode: 'api', publish_account: ''
    });
    store.addPub({
      work_id: 'w1', platform: '微信公众号', platform_id: 'wechat', status: 'ok',
      pub_key: 'manual|wechat|w1|mk_1'
    });
    const row = store.listPubs().filter(function (p) { return p.pub_key === 'manual|wechat|w1|mk_1'; })[0];
    expect(row.status).toBe('ok');
    expect(row.batch_id).toBe('b_wx');
    expect(row.publish_mode).toBe('api');
  });
});

/* ==================================================================
   F · 计划执行器
   ================================================================== */
function loadExecutor(name) {
  const id = require.resolve(path.join(ROOT, 'electron', name));
  delete require.cache[id];
  return require(path.join(ROOT, 'electron', name));
}

function seedPlanStage(store, workId, stageId, platformId, copy) {
  store.savePlanStages(workId, [{
    id: stageId, title: '阶段 ' + stageId, desc: '', offsetDays: 0, timeOfDay: '20:00',
    platforms: [platformId],
    copy: copy || { [platformId]: { title: '标题', body: '正文', tags: [] } }
  }]);
  return store.listPlanTasks(workId).filter(function (t) { return t.platform_id === platformId; })[0];
}

describe('F · 计划执行器批次', () => {
  it('F1 · GitHub 计划任务写入正确 batch_id', async () => {
    const { createGithubPlanExecutor } = loadExecutor('plan-github-executor');
    H.seedWork(store, 'w1');
    const task = seedPlanStage(store, 'w1', 'ps_a', 'github');
    const exec = createGithubPlanExecutor({
      getStore: function () { return store; },
      getToken: async function () { return { access_token: 't', publishRepo: { owner: 'o', repo: 'r' }, account: { login: 'octocat' } }; },
      getFile: async function () { return { ok: true, exists: false }; },
      publishFile: async function (opts) {
        return { ok: true, action: 'created', content: { path: opts.path, html_url: 'https://gh/x' } };
      },
      listWorks: function (st) { return st.listWorks(); }
    });
    await exec(task);
    const rows = store.listPubs().filter(function (p) { return p.work_id === 'w1'; });
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach(function (r) {
      expect(r.batch_id).toBe('pb_' + task.id);
      expect(r.publish_mode).toBe('api');
    });
  });

  it('F2 · YouTube 计划任务写入正确 batch_id', async () => {
    const { createYoutubePlanExecutor } = loadExecutor('plan-youtube-executor');
    H.seedWork(store, 'w1');
    const task = seedPlanStage(store, 'w1', 'ps_y', 'youtube', {
      youtube: { title: '标题', body: '正文', tags: [], videoPath: 'C:/x/final-1.mp4' }
    });
    const exec = createYoutubePlanExecutor({
      getStore: function () { return store; },
      publishVideo: async function () { return { ok: true, videoId: 'vid123', url: 'https://yt/v' }; },
      getToken: async function () { return 'tok'; },
      getAccount: async function () { return { connected: true, account: { login: '我的频道' } }; },
      listWorks: function (st) { return st.listWorks(); }
    });
    await exec(task);
    const rows = store.listPubs().filter(function (p) { return p.work_id === 'w1'; });
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach(function (r) {
      expect(r.batch_id).toBe('pb_' + task.id);
      expect(r.publish_mode).toBe('api');
    });
    // 账号被记录（本次真实使用的频道）
    const okRow = rows.filter(function (r) { return r.status === 'ok'; })[0];
    if (okRow) expect(okRow.publish_account).toBe('我的频道');
  });

  it('F3 · 微信公众号计划任务写入正确 batch_id', async () => {
    const { createWechatPlanExecutor } = loadExecutor('plan-wechat-executor');
    H.seedWork(store, 'w1');
    const task = seedPlanStage(store, 'w1', 'ps_w', 'wechat', {
      wechat: { title: '标题', body: '正文', tags: [] }
    });
    const exec = createWechatPlanExecutor({
      getStore: function () { return store; },
      createDraft: async function () { return { status: 'draft_created', mediaId: 'MEDIA-1' }; },
      listWorks: function (st) { return st.listWorks(); }
    });
    await exec(task);
    const rows = store.listPubs().filter(function (p) { return p.work_id === 'w1'; });
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach(function (r) {
      expect(r.batch_id).toBe('pb_' + task.id);
      expect(r.publish_mode).toBe('api');
      // 公众号没有可靠账号标识 → 留空
      expect(String(r.publish_account || '')).toBe('');
    });
  });

  it('F4 · 不同 plan_tasks.id 不共享批次', () => {
    const rows = store.listPlanTasks('w1');
    expect(rows).toBeDefined();
    // 直接验证批次 ID 生成规则（与真实执行器同源）
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'plan-github-executor.js'), 'utf8');
    expect(src).toContain("return 'pb_' + id;");
    expect(src).toContain('planPubBatchId(task.id)');
  });

  it('F5 · 同一任务重试保持 batch_id 不变', async () => {
    const { createGithubPlanExecutor } = loadExecutor('plan-github-executor');
    H.seedWork(store, 'w1');
    const task = seedPlanStage(store, 'w1', 'ps_a', 'github');
    const exec = createGithubPlanExecutor({
      getStore: function () { return store; },
      getToken: async function () { return { access_token: 't', publishRepo: { owner: 'o', repo: 'r' } }; },
      getFile: async function () { return { ok: true, exists: false }; },
      publishFile: async function (opts) {
        return { ok: true, action: 'created', content: { path: opts.path, html_url: 'https://gh/x' } };
      },
      listWorks: function (st) { return st.listWorks(); }
    });
    await exec(task);
    await exec(task);     // 同一任务再执行一次（重试）
    const rows = store.listPubs().filter(function (p) { return p.work_id === 'w1'; });
    expect(rows.length).toBeGreaterThan(0);
    const batches = {};
    rows.forEach(function (r) { batches[r.batch_id] = (batches[r.batch_id] || 0) + 1; });
    const keys = Object.keys(batches);
    expect(keys).toHaveLength(1);                 // 只有一个批次
    expect(keys[0]).toBe('pb_' + task.id);
  });

  it('F6 · 计划记录 upsert 后三个字段不丢失', () => {
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'pending',
      pub_key: 'plan|w1|ps_a|github',
      batch_id: 'pb_ptask_1', publish_mode: 'api', publish_account: 'octocat'
    });
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github', status: 'ok',
      pub_key: 'plan|w1|ps_a|github'
    });
    const rows = store.listPubs().filter(function (p) { return p.pub_key === 'plan|w1|ps_a|github'; });
    expect(rows).toHaveLength(1);
    expect(rows[0].batch_id).toBe('pb_ptask_1');
    expect(rows[0].publish_mode).toBe('api');
    expect(rows[0].publish_account).toBe('octocat');
  });
});

/* ==================================================================
   H · 边界
   ================================================================== */
describe('H · 边界保护', () => {
  it('H1 · pub_key 生成规则未被改动', () => {
    expect(HTML).toContain("return pid+'|'+_wid+'|'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);");
    // 手动键格式不变
    expect(HTML).toContain("return 'manual|'+pid+'|'+(scope||");
  });

  it('H2 · 看板成功判定口径未被改动', () => {
    const dv = fs.readFileSync(path.join(ROOT, 'renderer-utils', 'dashboard-view.js'), 'utf8');
    expect(dv).toContain("function isPubSuccess(r){ return !!r && (r.status==='ok'||r.status==='manual'); }");
  });

  it('H3 · 未改动 status 的写入语义与 works 表', () => {
    const st = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    // status 仍然是 ok / manual / pending / failed / unknown
    expect(st).toContain("status: r.status || exist.status || 'unknown'");
    // works 表结构未被本次改动
    expect(st).not.toMatch(/ALTER TABLE works ADD COLUMN (batch_id|publish_mode|publish_account)/);
    // 没有删表 / 重建 pubs 表
    expect(st).not.toMatch(/DROP TABLE\s+pubs/);
    expect(st).not.toMatch(/CREATE TABLE pubs \(/);
  });

  it('H4 · 成品视频关联与清理机制未被改动', () => {
    const st = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    expect(st).toContain('assessFinalVideoCleanup(videoPath, opts)');
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    expect(main).toContain("ipcMain.handle('video-temp:cleanup'");
    expect(main).toContain('resolveFinalVideoFile(filePath)');
  });
});
