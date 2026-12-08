'use strict';

// Rokit · G1-5 后续修复定向测试：公众号 session 隔离 + GitHub 批量视频来源一致性
//
// 全部被测代码从 index.html 源码按花括号配平切出后执行（不复制实现）：
//   P2：_wxOpts 真实构造块（_runWechatPublishFlow 内）、markPub、markPubManual、
//       _pubCtxSet / _pubCtxSetOwner / pubCtxScope / 会话令牌系列函数。
//   P1：publishGithubVideo、_republishResolveVideo、_videoArchiveOwner、
//       rocketGo 的 if(pid==='github'){...} 真实分支。
//
// 测试只在内存 + os.tmpdir 隔离目录运行，不触碰生产数据库、不执行真实平台发布。

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

function ex(header) {
  const s = HTML.indexOf(header);
  if (s < 0) throw new Error('源码中找不到：' + header);
  const o = HTML.indexOf('{', s);
  if (o < 0) throw new Error('缺少花括号：' + header);
  let d = 0;
  for (let i = o; i < HTML.length; i++) {
    if (HTML[i] === '{') d++;
    else if (HTML[i] === '}') {
      d--;
      if (!d) return HTML.slice(s, i + 1);
    }
  }
  throw new Error('花括号不配平：' + header);
}
function array(header) {
  const s = HTML.indexOf(header);
  const o = HTML.indexOf('[', s);
  let d = 0;
  for (let i = o; i < HTML.length; i++) {
    if (HTML[i] === '[') d++;
    else if (HTML[i] === ']') {
      d--;
      if (!d) return HTML.slice(s, i + 1);
    }
  }
  throw new Error('方括号不配平：' + header);
}
function slice(startNeedle, endNeedle) {
  const s = HTML.indexOf(startNeedle);
  if (s < 0) throw new Error('找不到起始片段：' + startNeedle);
  const e = HTML.indexOf(endNeedle, s);
  if (e < 0) throw new Error('找不到结束片段：' + endNeedle);
  return HTML.slice(s, e);
}
function branch(header) {
  const s = HTML.indexOf(header);
  const o = HTML.indexOf('{', s);
  let d = 0;
  for (let i = o; i < HTML.length; i++) {
    if (HTML[i] === '{') d++;
    else if (HTML[i] === '}') {
      d--;
      if (!d) return HTML.slice(o + 1, i);
    }
  }
  throw new Error('分支花括号不配平：' + header);
}

const PLATFORMS_SRC = array('var PLATFORMS=[');
const WX_OPTS_SRC = 'function __buildWxOpts(_wxArg){' +
  slice('var _wxOpts = {};', 'if(window._wechatFlowActive') + 'return _wxOpts;}';

const SESSION_SRC = [
  ex('function _wizardMode(){'),
  ex('function _isRepublishMode(){'),
  ex('function _wizardSession(){'),
  ex('function _wizardSessionBegin(){'),
  ex('function _wizardSessionAlive(session){'),
  ex('function _wizardToken(){'),
  ex('function _wizardTokenAlive(token){'),
  ex('function _republishCtx(){'),
  ex('function _republishWorkId(){'),
  ex('var _pubCtx={ batchId:\'\', publishMode:\'\', publishAccount:\'\' };'),
  ex('function _pubCtxSet(scope){'),
  ex('function _pubCtxSetOwner(workId){'),
  ex('function pubCtxScope(batchId,publishMode,publishAccount){'),
  ex('function _pubCtxSessionAlive(token){'),
  ex('function _republishClear(){')
].join('\n');

const MARKPUB_SRC = [
  ex('function newPubKey(pid){'),
  ex('function manualPubKey(pid,scope,opId){'),
  ex('function findReusablePubKey(pid,workId,scope){'),
  ex('function pubKeyFor(pid,workId,status,opts,scope){'),
  ex('window.markPub=function(id){')
].join('\n');

const DEPS_SRC = [
  ex('function pf(id){'), ex('function nowHM(){'), ex('function hash(s){'), ex('function pick(arr,seed){'),
  ex('function publishModeOfCall(opts,platformId,status){'), ex('function manualScopeId(workId){'),
  ex('function newCopiesBatchId(){'), ex('function newManualOpId(){'), ex('function isManualMarkPubKey(key){'),
  ex('function persistMarkedPub(payload,rollback){'), ex('function rememberPendingPub(scope,pubKey){'),
  ex('function pushMilestoneIfFirst(){'), ex('function pubPayload(){'), ex('function genCopy(pid,seed){')
].join('\n');

function exMain(header) {
  const s = MAIN.indexOf(header);
  if (s < 0) throw new Error('主进程源码中找不到：' + header);
  const o = MAIN.indexOf('{', s);
  let d = 0;
  for (let i = o; i < MAIN.length; i++) {
    if (MAIN[i] === '{') d++;
    else if (MAIN[i] === '}') {
      d--;
      if (!d) return MAIN.slice(s, i + 1);
    }
  }
  throw new Error('主进程花括号不配平：' + header);
}
function loadMainArchive(store, ud) {
  const src = [
    "const FINAL_VIDEO_KEY_PREFIX = 'finalVideo:';",
    "var logger = { info: function(){}, warn: function(){}, error: function(){} };",
    exMain('function _workVideoDiag(stage, data) {'),
    exMain('function _workVideoDiagError(stage, data) {'),
    exMain('function managedFinalVideoRoots()'),
    exMain('function isInsideManagedFinalDir(resolvedPath, roots)'),
    exMain('function resolveFinalVideoFile(filePath)'),
    exMain('function normalizeVideoOwnerId(workId)'),
    exMain('function workVideosDir()'),
    exMain('function _fileSha256(filePath)'),
    exMain('function _findArchivedBySha256(sha, dir, srcSize)'),
    exMain('function _uniqueArchivePath(dir, fileName)'),
    exMain('function archiveFinalVideoForWork(workId, videoPath)')
  ].join('\n');
  const f = new Function('app', 'fs', 'path', 'store', 'crypto', 'paths',
    src + '\nreturn { archiveFinalVideoForWork: archiveFinalVideoForWork };');
  return f({ getPath: function () { return ud; } }, fs, path, store, crypto,
    require(path.join(ROOT, 'electron', 'paths.js')));
}
function makeStore() {
  const kv = {};
  return {
    kv,
    listWorks: function () { return [{ id: 'wA' }, { id: 'wB' }]; },
    getSettingKv: function (k) { return kv[k] === undefined ? null : kv[k]; },
    upsertSettingKv: function (k, v) { kv[k] = String(v); return true; },
    deleteSettingKv: function (k) { delete kv[k]; return { ok: true }; }
  };
}

function makeEnv(opts) {
  const o = opts || {};
  const state = {
    route: 'flow', step: 11,
    works: [{ id: 'wA', name: 'A', type: '工具', intro: '', url: 'https://a', next: '', queue: '', created_at: 'x' },
            { id: 'wB', name: 'B', type: '游戏', intro: '', url: 'https://b', next: '', queue: '', created_at: 'y' }],
    curWork: o.curWork === undefined ? 'wB' : o.curWork,
    project: { name: '', type: '', intro: '', url: '' },
    copies: {}, copiesOwner: o.copiesOwner || '',
    planOwnerId: o.planOwnerId || '', planDraftOwner: o.planDraftOwner || '',
    platforms: { github: false, youtube: false, wechat: false, x: false },
    sel: { github: false, youtube: false, wechat: false, x: false },
    plan: [], planDirty: false,
    __wizardMode: 'newWork', __wizardSession: 0, __republish: null,
    pubLog: [], pubKeyMap: {}, milestones: [], channels: [], settings: {},
    kpis: { pub: 1 }, pubByPlatform: { github: 1 }, voiceProfiles: [{ id: 'vp' }],
    __pubOp: { batchId: '', accounts: {}, batchByPlatform: {}, accountPromises: {}, single: false }
  };
  const calls = { addPub: [], warns: [], archive: [], uploads: [] };
  const api = {
    addPub: (p) => { calls.addPub.push(p); return Promise.resolve({ ok: true }); },
    saveWork: (w) => Promise.resolve({ id: w.id })
  };
  const quiet = { log() {}, warn(m) { calls.warns.push(String(m)); }, error() {} };
  const f = new Function(
    'state', 'window', 'document', 'api', 'console', 'esc', 'pubArg', 'findWork', 'isSampleWork',
    'toast', 'go', 'renderFlow', 'renderRail', 'ensureFlow', 'notifyPubsChanged', 'refreshPubsFromDb',
    'pubViewApi', 'STEP_DONE', 'TLINE', 'defaultPlan', 'newDraftOwnerId', 'newPlanStageId', 'newBatchId',
    'pubOpBegin', 'pubOpSetBatch', 'pubOpBatchFor', 'pubAccountOf', 'pubAccountFetch', 'pubModeOf',
    'pubMarkActionHtml', 'renderPlanCenter', 'flushPendingPubWork', 'pf',
    PLATFORMS_SRC + '\n' + DEPS_SRC + '\n' + SESSION_SRC + '\n' + MARKPUB_SRC + '\n' + WX_OPTS_SRC +
    '\nvar markPub=window.markPub;' +
    '\nreturn { b:_wizardSessionBegin, setOwner:_pubCtxSetOwner, set:_pubCtxSet, scope:pubCtxScope,' +
    ' guard:_pubCtxSessionAlive, ctx:_pubCtx, sess:_wizardSession, token:_wizardToken,' +
    ' clear:_republishClear, markPub:window.markPub, buildWx:__buildWxOpts };'
  );
  const win = { api };
  const m = f(
    state, win, { getElementById() { return null; }, querySelectorAll() { return []; } }, api, quiet,
    (s) => String(s == null ? '' : s), (s) => JSON.stringify(String(s == null ? '' : s)),
    (id) => state.works.find((w) => w.id === id) || null,
    (id) => String(id || '').indexOf('sample_') === 0,
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {},
    99, {}, () => [], () => 'draft_test_' + Math.random().toString(36).slice(2, 8),
    () => 'stg_' + Math.random().toString(36).slice(2, 8), () => 'b_' + Math.random().toString(36).slice(2, 10),
    () => 'b_' + Math.random().toString(36).slice(2, 10),
    (pid, b) => { state.__pubOp.batchByPlatform[pid] = b; },
    (pid) => String(state.__pubOp.batchByPlatform[pid] || ''),
    () => '', () => Promise.resolve(''), () => 'api', () => '', () => {},
    (id, scopes) => {}, () => ({ name: '平台' })
  );
  return { state, api, calls, m, win };
}
function enterRepublish(env, id) {
  env.state.__wizardMode = 'republish';
  env.state.__republish = { workId: id, video: 'none', videoPath: '', videoError: '' };
  const s = env.m.b();
  env.m.setOwner(id);
  return s;
}
function exitRepublish(env) { env.m.clear(); }
function newWork(env) {
  env.m.b();
  env.m.setOwner('');
  env.state.planOwnerId = 'draft_new';
  env.state.planDraftOwner = 'draft_new';
  env.state.copiesOwner = 'draft_new';
  env.state.curWork = null;
}

describe('P2 · 公众号 session 隔离（真实 _wxOpts 构造块 + markPub）', () => {
  it('P2-1 · 再次发布 A → 新建作品 → 公众号发布：两个入口均不因旧 session 丢弃记录', async () => {
    for (const entry of [{ batchId: 'b_rocket' }, { batchId: 'b_auto' }]) {
      const env = makeEnv();
      enterRepublish(env, 'wA');
      env.m.set(env.m.scope('bA', 'api', ''));
      expect(env.m.ctx.session).toBe(1);
      exitRepublish(env);
      newWork(env);
      expect(env.m.sess()).toBe(2);
      const wx = env.m.buildWx(entry);
      expect(Object.prototype.hasOwnProperty.call(wx, 'session')).toBe(true);
      expect(wx.session).toBe(2);
      env.m.set(wx);
      expect(env.m.guard(env.m.ctx.session)).toBe(true);
      expect(env.m.markPub('wechat', { status: 'pending' })).not.toBe(null);
      expect(env.calls.addPub.length).toBe(1);
      expect(env.calls.addPub[0].work_id).toBe('');
    }
  });

  it('P2-2 · 新建作品 → 再次发布 A：旧回调被拒绝，A 的上下文有效', () => {
    const env = makeEnv();
    const oldSession = env.m.b();
    const oldScope = env.m.scope('bOld', 'api', '');
    env.m.set(oldScope);
    enterRepublish(env, 'wA');
    const rp = env.m.scope('bA', 'api', '');
    env.m.set(rp);
    env.m.set(oldScope);
    expect(env.m.guard(env.m.ctx.session)).toBe(false);
    expect(oldSession).toBe(1);
    env.m.set(rp);
    expect(env.m.ctx.workId).toBe('wA');
    expect(env.m.guard(env.m.ctx.session)).toBe(true);
  });

  it('P2-3b · 普通公众号发布的 session 在异步前后保持一致', async () => {
    const env = makeEnv();
    enterRepublish(env, 'wA');
    env.m.set(env.m.scope('bA', 'api', ''));
    exitRepublish(env);
    newWork(env);
    const wx = env.m.buildWx({ batchId: 'b_async' });
    const sessionAtStart = wx.session;
    await Promise.resolve(); await Promise.resolve();
    env.m.set(wx);
    expect(wx.session).toBe(2);
    expect(wx.session).toBe(sessionAtStart);
    expect(env.m.ctx.session).toBe(sessionAtStart);
    expect(env.m.guard(env.m.ctx.session)).toBe(true);
  });

  it('P2-3 · 旧会话 callback 不能借新 session 绕过守卫（显式 session 优先）', () => {
    const env = makeEnv();
    env.m.b();
    const old = env.m.buildWx({ batchId: 'bOld' });
    env.m.b();
    expect(env.m.markPub('wechat', { status: 'ok', session: old.session })).toBe(null);
    expect(env.calls.addPub.length).toBe(0);
  });
});

describe('P2 · markPubManual 异步 session 捕获', () => {
  function makeManualEnv() {
    const env = makeEnv();
    const manualSrc = ex('window.markPubManual=function(id){');
    const f = new Function(
      'window', 'state', 'console', 'confirmModal', 'pubAccountOf', 'newBatchId', 'pf',
      'markPub', '_archiveFinalVideoOnManualSuccess', '_wizardToken', '_wizardTokenAlive',
      manualSrc + '\nreturn window.markPubManual;'
    );
    let confirmResolve = null;

    const confirmModal = () => new Promise((r) => { confirmResolve = r; });
    const manual = f(
      env.win, env.state, { warn(m) { env.calls.warns.push(String(m)); }, log() {}, error() {} },
      confirmModal, () => Promise.resolve('acct'), () => 'b_manual_1',
      () => ({ name: '平台' }),
      (id, opts) => {
        if (opts.session && typeof env.m.token === 'function') {
          // 让测试中的 markPub 与生产同语义：用显式 session 走一次真实守卫
          const alive = opts.session === env.m.sess();
          if (!alive) return null;
        }
        env.calls.addPub.push(Object.assign({ id }, opts));
        return 'key';
      },
      () => {}, () => env.m.token(), (t) => t === env.m.sess()
    );
    return { env, manual, confirm: (v) => confirmResolve(v) };
  }

  it('P2-4 · 用户确认后进入新会话：旧手动确认不得写入新作品', async () => {
    const h = makeManualEnv();
    h.env.m.b();
    h.manual('github');
    h.env.m.b();
    h.confirm({ value: '' });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(h.env.calls.addPub.length).toBe(0);
    expect(h.env.calls.warns.some((w) => w.indexOf('手动确认所属会话已失效') >= 0)).toBe(true);
  });

  it('P2-5 · 同一会话内手动确认正常写入', async () => {
    const h = makeManualEnv();
    h.env.m.b();
    h.manual('github');
    h.confirm({ value: 'https://x' });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(h.env.calls.addPub.length).toBe(1);
    expect(h.env.calls.addPub[0].session).toBe(1);
  });

  function makePendingEnv() {
    const env = makeEnv();
    env.state.copies.github = { title: 'T', body: 'B' };
    const manualSrc = ex('window.markPubManual=function(id){');
    const confirmDeferred = [];
    const accountDeferred = [];
    const f = new Function(
      'window', 'state', 'console', 'confirmModal', 'pubAccountOf', 'newBatchId', 'pf',
      'markPub', '_archiveFinalVideoOnManualSuccess', '_wizardToken', '_wizardTokenAlive',
      manualSrc + '\nreturn window.markPubManual;'
    );
    const confirmModal = () => {
      const d = {};
      d.promise = new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; });
      confirmDeferred.push(d);
      return d.promise;
    };
    const pubAccountOf = () => {
      const d = {};
      d.promise = new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; });
      accountDeferred.push(d);
      return d.promise;
    };
    const warns = [];
    const addPubOptions = [];
    const realMarkPub = env.m.markPub;
    const manual = f(
      env.win, env.state, { warn(m) { warns.push(String(m)); }, log() {}, error() {} },
      confirmModal, pubAccountOf, () => 'b_manual_' + confirmDeferred.length,
      () => ({ name: '平台' }),
      (id, opts) => { addPubOptions.push(Object.assign({ id }, opts)); return realMarkPub(id, opts); },
      () => {}, () => env.m.token(), (t) => t === env.m.sess()
    );
    const flush = () => new Promise((r) => setTimeout(r, 0));
    return { env, manual, confirmDeferred, accountDeferred, warns, addPubOptions, flush };
  }

  it('T1 · 旧会话回调不能清除新会话 pending', async () => {
    const h = makePendingEnv();
    h.env.m.b();
    h.manual('github');
    h.confirmDeferred[0].resolve({ value: 'old' });
    await h.flush();
    const oldCopy = h.env.state.copies.github;
    expect(oldCopy.manualMarkPending).toBe(true);

    h.env.m.b();
    h.env.state.copies.github = { title: 'T2', body: 'B2' };
    h.manual('github');
    h.confirmDeferred[1].resolve({ value: 'new' });
    await h.flush();
    const newCopy = h.env.state.copies.github;
    expect(newCopy.manualMarkPending).toBe(true);

    h.accountDeferred[0].resolve('acct-old');
    await h.flush(); await h.flush();
    expect(newCopy.manualMarkPending).toBe(true);
    expect(h.addPubOptions.length).toBe(0);
    expect(h.warns.some((w) => w.indexOf('已丢弃本次记录') >= 0)).toBe(true);
  });

  it('T2 · 旧回调返回时不存在新 pending', async () => {
    const h = makePendingEnv();
    h.env.m.b();
    h.manual('github');
    h.confirmDeferred[0].resolve({ value: '' });
    await h.flush();
    const oldCopy = h.env.state.copies.github;
    expect(oldCopy.manualMarkPending).toBe(true);

    h.env.m.b();
    h.env.state.copies.github = { title: 'T2', body: 'B2' };
    h.accountDeferred[0].resolve('');
    await h.flush(); await h.flush();
    expect(h.env.state.copies.github.manualMarkPending).toBeFalsy();
    expect(h.addPubOptions.length).toBe(0);
  });

  it('T3 · 当前会话确认成功：写入记录且按正常路径结束 pending', async () => {
    const h = makePendingEnv();
    h.env.m.b();
    h.manual('github');
    h.confirmDeferred[0].resolve({ value: 'https://ok' });
    await h.flush();
    h.accountDeferred[0].resolve('acct');
    await h.flush(); await h.flush(); await h.flush();
    expect(h.addPubOptions.length).toBe(1);
    expect(h.addPubOptions[0].session).toBe(1);
    expect(h.addPubOptions[0].batchId).toBe('b_manual_1');
    expect(h.env.calls.addPub.length).toBe(1);
    expect(h.env.state.copies.github.manualMarkPending).toBe(false);
  });

  it('T4 · 当前会话账号查询失败：清理本次 pending，不写记录', async () => {
    const h = makePendingEnv();
    h.env.m.b();
    h.manual('github');
    h.confirmDeferred[0].resolve({ value: '' });
    await h.flush();
    h.accountDeferred[0].reject(new Error('account-query-failed'));
    await h.flush(); await h.flush();
    expect(h.env.state.copies.github.manualMarkPending).toBe(false);
    expect(h.addPubOptions.length).toBe(0);
    expect(h.warns.some((w) => w.indexOf('查询账号失败') >= 0)).toBe(true);
  });

  it('T5 · 同平台两个异步确认交错：真实入口阻止重复，替换对象后新旧操作互不清理', async () => {
    const h = makePendingEnv();
    h.env.m.b();
    h.manual('github');
    const firstCopy = h.env.state.copies.github;
    h.manual('github');
    expect(h.confirmDeferred.length).toBe(1);
    expect(firstCopy.manualMarkPending).toBe(true);
    h.confirmDeferred[0].resolve({ value: 'old' });
    await h.flush();

    h.env.m.b();
    h.env.state.copies.github = { title: 'T2', body: 'B2' };
    h.manual('github');
    h.confirmDeferred[1].resolve({ value: 'new' });
    await h.flush();
    const secondCopy = h.env.state.copies.github;
    expect(secondCopy.manualMarkPending).toBe(true);

    h.accountDeferred[0].resolve('acct-old');
    await h.flush(); await h.flush();
    expect(h.addPubOptions.length).toBe(0);
    expect(secondCopy.manualMarkPending).toBe(true);

    h.accountDeferred[1].resolve('acct-new');
    await h.flush(); await h.flush(); await h.flush();
    expect(h.addPubOptions.length).toBe(1);
    expect(h.addPubOptions[0].session).toBe(2);
    expect(h.env.state.copies.github).toBe(secondCopy);
    expect(secondCopy.manualMarkPending).toBe(false);
  });

  it('T6 · 非手动 markPub 数据库失败不能清除手动 pending', async () => {
    const h = makePendingEnv();
    h.env.m.b();
    h.manual('github');
    const copy = h.env.state.copies.github;
    const ownerMap = h.env.win.markPubManual.__pendingOwners;
    const token = ownerMap.get(copy);
    expect(copy.manualMarkPending).toBe(true);
    expect(token).toBeTruthy();

    h.env.api.addPub = () => Promise.reject(new Error('db-fail-non-manual'));
    h.env.m.markPub('github', { status: 'failed', source: 'auto', error: 'auto-failed' });
    await h.flush(); await h.flush(); await h.flush();

    expect(copy.manualMarkPending).toBe(true);
    expect(ownerMap.get(copy)).toBe(token);
  });

  it('T7 · 手动确认自身数据库写入失败：真实 rollback 清理自己的 pending 和 token', async () => {
    const h = makePendingEnv();
    const persistedPayloads = [];
    h.env.m.b();
    h.env.api.addPub = (p) => { persistedPayloads.push(p); return Promise.reject(new Error('db-fail-manual')); };
    h.manual('github');
    const copy = h.env.state.copies.github;
    const ownerMap = h.env.win.markPubManual.__pendingOwners;
    expect(ownerMap.get(copy)).toBeTruthy();

    h.confirmDeferred[0].resolve({ value: '' });
    await h.flush();
    h.accountDeferred[0].resolve('acct');
    await h.flush(); await h.flush(); await h.flush();

    expect(h.addPubOptions.length).toBe(1);
    expect(h.addPubOptions[0].__pendingToken).toBeTruthy();
    expect(copy.manualMarkPending).toBe(false);
    expect(ownerMap.get(copy)).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(copy, '__pendingToken')).toBe(false);
    expect(persistedPayloads.length).toBe(1);
    expect(JSON.stringify(persistedPayloads[0])).not.toContain('__pendingToken');
  });

  it('T8 · 旧手动操作 rollback 不得清除新会话 pending', async () => {
    const h = makePendingEnv();
    const addDeferred = [];
    h.env.api.addPub = () => {
      const d = {};
      d.promise = new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; });
      addDeferred.push(d);
      return d.promise;
    };
    h.env.m.b();
    h.manual('github');
    h.confirmDeferred[0].resolve({ value: 'old' });
    await h.flush();
    h.accountDeferred[0].resolve('acct-old');
    await h.flush(); await h.flush();
    expect(addDeferred.length).toBe(1);
    const oldCopy = h.env.state.copies.github;
    const ownerMap = h.env.win.markPubManual.__pendingOwners;
    const oldToken = ownerMap.get(oldCopy);

    h.env.m.b();
    h.env.state.copies.github = { title: 'T2', body: 'B2' };
    h.manual('github');
    h.confirmDeferred[1].resolve({ value: 'new' });
    await h.flush();
    h.accountDeferred[1].resolve('acct-new');
    await h.flush(); await h.flush();
    expect(addDeferred.length).toBe(2);
    const newCopy = h.env.state.copies.github;
    const newToken = ownerMap.get(newCopy);
    expect(newCopy.manualMarkPending).toBe(true);
    expect(newToken).toBeTruthy();

    addDeferred[0].reject(new Error('old-db-fail'));
    await h.flush(); await h.flush(); await h.flush();

    expect(newCopy.manualMarkPending).toBe(true);
    expect(ownerMap.get(newCopy)).toBe(newToken);
    expect(ownerMap.get(oldCopy)).toBeUndefined();
  });

  it('T9 · confirmModal rejection 只清理本次 pending 与 token', async () => {
    const h = makePendingEnv();
    h.env.m.b();
    h.manual('github');
    const copy = h.env.state.copies.github;
    const ownerMap = h.env.win.markPubManual.__pendingOwners;
    const token = ownerMap.get(copy);
    expect(token).toBeTruthy();

    h.confirmDeferred[0].reject(new Error('modal-fail'));
    await h.flush(); await h.flush();

    expect(copy.manualMarkPending).toBe(false);
    expect(ownerMap.get(copy)).toBeUndefined();
    expect(h.addPubOptions.length).toBe(0);
    expect(h.warns.some((w) => w.indexOf('弹窗异常') >= 0)).toBe(true);
  });

  it('T10 · 新操作先完成、旧操作后返回：不改变新会话结果', async () => {
    const h = makePendingEnv();
    const addDeferred = [];
    h.env.api.addPub = () => {
      const d = {};
      d.promise = new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; });
      addDeferred.push(d);
      return d.promise;
    };
    h.env.m.b();
    h.manual('github');
    h.confirmDeferred[0].resolve({ value: 'old' });
    await h.flush();
    h.accountDeferred[0].resolve('acct-old');
    await h.flush(); await h.flush();
    const oldCopy = h.env.state.copies.github;

    h.env.m.b();
    h.env.state.copies.github = { title: 'T2', body: 'B2' };
    h.manual('github');
    h.confirmDeferred[1].resolve({ value: 'new' });
    await h.flush();
    h.accountDeferred[1].resolve('acct-new');
    await h.flush(); await h.flush();
    const newCopy = h.env.state.copies.github;
    const ownerMap = h.env.win.markPubManual.__pendingOwners;
    expect(ownerMap.get(newCopy)).toBeTruthy();

    addDeferred[1].resolve({ ok: true });
    await h.flush(); await h.flush(); await h.flush();
    const writtenOp = newCopy.manualMarkOp;
    expect(newCopy.manualMarkPending).toBe(false);
    expect(writtenOp).toBeTruthy();
    expect(ownerMap.get(newCopy)).toBeUndefined();

    addDeferred[0].reject(new Error('old-late-fail'));
    await h.flush(); await h.flush(); await h.flush();

    expect(h.env.state.copies.github).toBe(newCopy);
    expect(newCopy.manualMarkPending).toBe(false);
    expect(newCopy.manualMarkOp).toBe(writtenOp);
    expect(ownerMap.get(newCopy)).toBeUndefined();
    expect(ownerMap.get(oldCopy)).toBeUndefined();
  });
});

describe('P1 · GitHub 批量再次发布上传/归档必须同源', () => {
  const GH_BRANCH = branch("if(pid==='github'){");

  function runGh(opts) {
    const o = opts || {};
    const calls = { archive: [], upload: [] };
    const archiveImpl = o.archiveImpl || ((p) => { calls.archive.push(p); return Promise.resolve({ ok: true }); });
    const state = {
      copies: { github: { title: 'T', body: 'B' } },
      project: { name: 'Demo', intro: 'Intro' },
      __wizardMode: o.republish ? 'republish' : 'newWork',
      __republish: o.republish ? { workId: 'wA' } : null,
      __wizardSession: 1,
      __publishFinalVideo: o.globalFv === undefined ? { status: 'ok', path: 'B-final.mp4' } : o.globalFv,
      __captionFinalVideo: o.globalCaption === undefined ? { path: 'B-caption.mp4' } : o.globalCaption
    };
    const warns = [];
    const win = {
      publishGithubVideo: () => {
        const video = o.video === undefined
          ? { sourcePath: 'A-final.mp4', videoPath: 'videos/a.mp4' }
          : o.video;
        calls.upload.push(video);
        return Promise.resolve({ ok: true, video });
      },
      publishGithubPages: () => Promise.resolve({ ok: true, pages: null }),
      buildGithubArticleBody: (b) => b,
      api: { githubPutFile: () => Promise.resolve({ ok: true, content: { html_url: 'https://gh/x' } }) }
    };
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const f = new AsyncFunction(
      'state', 'window', 'console', 'esc', 'pf', 'genCopy', 'buildArticlePath', 'toast', 'markPub',
      '_republishWorkId', '_pubCtxSet', '_rocketScope', '_workVideoDiag', '_archiveFinalVideoAfterPublish',
      'githubPagesLive', 'githubPagesStatusText', 'githubVideoFailureText', 'okCount', 'pid', 'box',
      'do { ' + GH_BRANCH + ' } while(false);'
    );
    // inject explicit values as a single object to avoid positional drift
    const rp = () => (o.republish ? 'wA' : '');
    const pcset = () => {};
    const rocket = { batchId: 'b1' };
    const diag = () => {};
    const archive = (p) => archiveImpl(p);
    return f(
      state, win, { warn(m) { warns.push(String(m)); }, log() {}, error() {} },
      (s) => String(s), () => ({ name: 'GitHub' }), () => null, () => 'posts/demo.md', () => {},
      () => {}, rp, pcset, rocket, diag, archive,
      () => false, () => '网页', () => '视频失败', 0, 'github', { innerHTML: '' }
    ).then(() => ({ calls, state, warns }));
  }

  it('P1-1 · 再次发布 A：全局残留 B 时，上传与归档都使用 A 的 sourcePath', async () => {
    const r = await runGh({ republish: true });
    expect(r.calls.upload[0].sourcePath).toBe('A-final.mp4');
    expect(r.calls.archive.length).toBe(1);
    expect(r.calls.archive[0]).toBe('A-final.mp4');
    expect(r.calls.archive[0]).not.toBe('B-final.mp4');
  });

  it('P1-2 · 再次发布缺少 sourcePath：安全阻断，不使用全局 B 残留', async () => {
    const r = await runGh({ republish: true, video: { videoPath: 'videos/a.mp4' } });
    expect(r.calls.upload[0].sourcePath).toBeUndefined();
    expect(r.calls.archive.length).toBe(0);
    expect(r.warns.some((w) => w.indexOf('再次发布 GitHub 批量归档已阻断') >= 0)).toBe(true);
  });

  it('P1-3 · 新建作品：保留原有全局 fallback，不因 sourcePath 缺失而中断', async () => {
    const r = await runGh({ republish: false, video: { videoPath: 'videos/a.mp4' } });
    expect(r.calls.archive.length).toBe(1);
    expect(r.calls.archive[0]).toBe('B-final.mp4');
  });

  it('P1-4 · publishGithubVideo 返回对象包含 sourcePath 且来自实际上传路径', () => {
    const body = ex('window.publishGithubVideo = async function(articlePath){');
    expect(body).toMatch(/sourcePath:\s*fv\.path/);
    expect(body).toMatch(/finalVideoPath:\s*fv\.path/);
  });

  it('P1-5 · 真实 finalVideo 映射：wA 指向 A 视频，wB 完全不变', async () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-followup-map-'));
    try {
      const finalDir = path.join(ud, 'temp', 'videos', 'final');
      const workDir = path.join(ud, 'work-videos');
      fs.mkdirSync(finalDir, { recursive: true });
      fs.mkdirSync(workDir, { recursive: true });
      const srcA = path.join(finalDir, 'A-final.mp4');
      const srcB = path.join(finalDir, 'B-final.mp4');
      fs.writeFileSync(srcA, Buffer.from('VIDEO-A-' + 'a'.repeat(96)));
      fs.writeFileSync(srcB, Buffer.from('VIDEO-B-' + 'b'.repeat(96)));
      const bArchived = path.join(workDir, 'B-existing.mp4');
      fs.writeFileSync(bArchived, Buffer.from('VIDEO-B-EXISTING-' + 'c'.repeat(96)));

      const store = makeStore();
      store.upsertSettingKv('finalVideo:wB', bArchived);
      const realArchive = loadMainArchive(store, ud).archiveFinalVideoForWork;
      const archiveCalls = [];
      const r = await runGh({
        republish: true,
        video: { sourcePath: srcA, videoPath: 'videos/a.mp4' },
        globalFv: { status: 'ok', path: srcB },
        globalCaption: { path: srcB },
        archiveImpl: (p) => {
          archiveCalls.push(p);
          return Promise.resolve(realArchive('wA', p));
        }
      });
      expect(r.calls.upload[0].sourcePath).toBe(srcA);
      expect(archiveCalls).toEqual([srcA]);
      const mappedA = store.getSettingKv('finalVideo:wA');
      expect(mappedA).toBeTruthy();
      expect(String(mappedA)).toContain('work-videos');
      expect(fs.readFileSync(String(mappedA)).equals(fs.readFileSync(srcA))).toBe(true);
      expect(fs.readFileSync(String(mappedA)).equals(fs.readFileSync(srcB))).toBe(false);
      expect(store.getSettingKv('finalVideo:wB')).toBe(bArchived);
    } finally {
      try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_e) {}
    }
  });
});
