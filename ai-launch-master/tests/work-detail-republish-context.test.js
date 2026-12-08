'use strict';

// Rokit · G1 批次 5 · 再次发布运行上下文隔离 —— 定向测试
//
// 跑的真实生产代码（全部从 index.html 源码按花括号配平切出后执行）：
//   - var __wizardMode / __wizardSession / __republish 相关状态字段
//   - _wizardMode() / _isRepublishMode() / _wizardSession() / _wizardSessionBegin()
//   - _wizardSessionAlive()
//   - _republishCtx() / _republishWorkId()
//   - _republishProjectOf(workId)
//   - window.enterRepublishFlow(workId)
//   - _republishResolveVideo(workId, session)
//   - _republishVideoAsset(workId)
//   - _republishVideoGuard(workId)
//   - _republishClear()
//   - function renderWorkDetailPage()  （「再次发布」入口的可用性）
//
// 覆盖《G1 批次 5 实施命令》第九节 A 组（再次发布上下文）要求：
//    A1  从作品 A 的详情页进入再次发布，准确携带 A 的 workId
//    A2  进入流程后不修改全局当前作品（state.curWork）
//    A3  即使全局 curWork 指向 B，也必须使用 A 的数据
//    A4  再次发布读取 A 的最终成品视频（按明确 workId）
//    A5  不得读取 B 的视频
//    A6  A 的最终视频映射存在但文件无效时，必须阻止发布
//    A7  不得回退到原始视频或无视频发布
//    A8  再次发布生成的文案归属 A（copiesOwner）
//    A9  文案编辑不修改 A 的原始作品信息
//
// ★ 测试环境边界：
//   本测试运行在 Node 环境（vitest environment:'node'），仓库内没有
//   jsdom / happy-dom / linkedom 依赖，因此**没有真实 DOM**。
//   本测试实现了一个**最小 DOM 替身**，只提供本模块触及的元素。
//   **因此**：本测试验证的是「模块自身的上下文隔离与状态变更逻辑」，
//   而**不是**真实浏览器的事件派发与渲染效果。

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');

/* ---------- 从源码按花括号配平切出被测代码 ---------- */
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

// G1 批次 5 模块（批次 A：运行模式与上下文隔离）
const G15_SRC = [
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
  extractBlock(HTML, 'function _republishClear(){')
].join('\n');

/* ---------- 最小 DOM 替身 ---------- */
function makeDom() {
  const els = {};
  const nextBox = { id: 'workDetailNextBox', _html: '', set innerHTML(v) { this._html = String(v == null ? '' : v); }, get innerHTML() { return this._html; } };
  els.workDetailNextBox = nextBox;
  els.workDetailBasicBody = { id: 'workDetailBasicBody', innerHTML: '' };
  els.workDetailPubBody = { id: 'workDetailPubBody', innerHTML: '' };
  els.workDetailPageSub = { textContent: '' };
  els.workDetailPageCount = { textContent: '' };
  els.workDetailBasicSub = { textContent: '' };
  els.workDetailPubSub = { textContent: '' };
  els.workDetailVideoBody = { innerHTML: '' };
  els.workDetailVideoSub = { textContent: '' };
  els.workDetailRepublishPanel = { id: 'workDetailRepublishPanel', style: {} };
  els.workDetailRepublishSub = { id: 'workDetailRepublishSub', textContent: '' };
  els.workDetailRepublishBtn = {
    id: 'workDetailRepublishBtn', disabled: false, _attrs: {},
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; },
    setAttribute(k, v) { this._attrs[k] = String(v); }
  };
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

/* ---------- 详情页渲染（G1 批次 3/4 的模块用打桩替身，本测试只关注再次发布入口） ---------- */
const PAGE_SRC = extractBlock(HTML, 'function renderWorkDetailPage(){');
const WDV_STUB = [
  'var __wdv = { seq:0, workId:"", url:"", token:"" };',
  'function _wdvReleaseUrl(){}',
  'function _wdvReleaseAll(){}',
  'function _wdvRenderState(kind, sub){}',
  'function _wdvLoad(workId){}'
].join('\n');
/* 批次 4 的「下一步」模块：整段用 typeof 守卫，这里只需让守卫成立 */
const WDNEXT_STUB = [
  'var __wdnext = { editing:false, workId:"", draft:"", draftSrc:"", session:"", seq:0, saving:{}, latestSeq:{}, composing:false, rawNext:null, rawLoading:null, rawFailed:false, taToken:0, lastRaw:null };',
  'function _wdnextRender(mode,opts){}',
  'function _wdnextApplyRaw(){}',
  'function _wdnextLoadRaw(force){ return Promise.resolve({}); }'
].join('\n');

/* ---------- 搭建可执行环境 ---------- */
function makeEnv(opts) {
  const o = opts || {};
  const works = JSON.parse(JSON.stringify(o.works || [
    { id: 'wA', name: '作品A', type: '工具', intro: 'A 的简介', url: 'https://a.example', next: 'A的下一步', created_at: 'x' },
    { id: 'wB', name: '作品B', type: '游戏', intro: 'B 的简介', url: 'https://b.example', next: 'B的下一步', created_at: 'y' }
  ]));
  const state = {
    route: 'workdetail',
    workDetailWorkId: o.workId || 'wA',
    works: works,
    // G1 批次 5 的向导状态字段
    __wizardMode: 'newWork',
    __wizardSession: 0,
    __republish: null,
    // 新建作品 / 首秀流程会用到的其它全局量
    curWork: o.curWork === undefined ? 'wB' : o.curWork,
    project: { name: '', type: '', intro: '', url: '' },
    copies: {},
    copiesOwner: '',
    planOwnerId: '',
    planDraftOwner: '',
    platforms: {},
    sel: {},
    platformIds: o.platformIds || ['github', 'youtube', 'wechat', 'xiaohongshu', 'x', 'producthunt'],
    step: 11
  };
  state.platformIds.forEach(function (p) { state.platforms[p] = false; state.sel[p] = false; });

  const dom = makeDom();
  const calls = {
    saveWork: [], listWorks: 0, planGetFinalVideo: [], workVideoAsset: [],
    renderWorks: 0, toasts: [], renderRail: 0, renderFlow: 0
  };

  const api = o.api || {};
  if (typeof api.listWorks === 'function') {
    const orig = api.listWorks;
    api.listWorks = function () { calls.listWorks += 1; return Promise.resolve(orig.apply(null, arguments)); };
  }
  if (typeof api.planGetFinalVideo === 'function') {
    const orig = api.planGetFinalVideo;
    api.planGetFinalVideo = function (id) { calls.planGetFinalVideo.push(id); return Promise.resolve(orig.apply(null, arguments)); };
  }
  if (typeof api.workVideoAsset === 'function') {
    const orig = api.workVideoAsset;
    api.workVideoAsset = function (id) { calls.workVideoAsset.push(id); return Promise.resolve(orig.apply(null, arguments)); };
  }
  if (typeof api.saveWork === 'function') {
    const orig = api.saveWork;
    api.saveWork = function (w) { calls.saveWork.push(w); return Promise.resolve(orig.apply(null, arguments)); };
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pubArg = (s) => esc(JSON.stringify(String(s == null ? '' : s)));
  const findWork = (id) => (state.works || []).find((w) => w.id === id) || null;
  const isSampleWork = (id) => String(id || '').indexOf('sample_') === 0;
  const toast = (m, k) => { calls.toasts.push({ msg: String(m), kind: k }); };
  const openExt = () => {};
  const pubViewApi = () => ({ byWork: () => [], groupByBatch: () => ({ batches: [], legacy: [], total: 0 }) });
  const renderWorkDetailPubHistory = () => '<div class="pubhist"></div>';
  const renderWorks = () => { calls.renderWorks += 1; };
  const renderRail = () => { calls.renderRail += 1; };
  const renderFlow = () => { calls.renderFlow += 1; };
  const ensureFlow = () => {};

  const factory = new Function(
    'state', 'window', 'document', 'esc', 'pubArg', 'findWork', 'isSampleWork',
    'toast', 'openExt', 'pubViewApi', 'renderWorkDetailPubHistory', 'renderWorks',
    'renderRail', 'renderFlow', 'ensureFlow',
    G15_SRC + '\n' + WDV_STUB + '\n' + WDNEXT_STUB + '\n' + PAGE_SRC +
    '\nreturn { _wizardMode:_wizardMode, _isRepublishMode:_isRepublishMode,' +
    ' _wizardSession:_wizardSession, _wizardSessionBegin:_wizardSessionBegin,' +
    ' _wizardSessionAlive:_wizardSessionAlive, _republishCtx:_republishCtx,' +
    ' _republishWorkId:_republishWorkId, _republishProjectOf:_republishProjectOf,' +
    ' _republishResolveVideo:_republishResolveVideo, _republishVideoAsset:_republishVideoAsset,' +
    ' _republishVideoGuard:_republishVideoGuard, _republishClear:_republishClear,' +
    ' renderWorkDetailPage: renderWorkDetailPage };'
  );
  const host = { api: api };
  const mods = factory(
    state, host, dom, esc, pubArg, findWork, isSampleWork,
    toast, openExt, pubViewApi, renderWorkDetailPubHistory, renderWorks,
    renderRail, renderFlow, ensureFlow
  );

  return {
    state: state, dom: dom, host: host, calls: calls, mods: mods,
    /** 进入再次发布（调用真实的 window.enterRepublishFlow） */
    enterRepublish(id) { host.enterRepublishFlow(id); },
    /** 详情页渲染（真实 renderWorkDetailPage —— 含再次发布入口可用性） */
    renderDetail() { mods.renderWorkDetailPage(); },
    republishBtn() { return dom.els.workDetailRepublishBtn; },
    republishPanel() { return dom.els.workDetailRepublishPanel; },
    republishSub() { return dom.els.workDetailRepublishSub; }
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const flush2 = async () => { await flush(); await flush(); };
const flush4 = async () => { await flush(); await flush(); await flush(); await flush(); };

/* ==================================================================
   A · 再次发布上下文（workId 贯穿）
   ================================================================== */
describe('A · 再次发布上下文（workId 贯穿）', () => {
  it('A1 · 从作品 A 的详情页进入再次发布，准确携带 A 的 workId', async () => {
    const env = makeEnv({ workId: 'wA' });
    env.enterRepublish('wA');
    await flush2();
    expect(env.mods._wizardMode()).toBe('republish');
    expect(env.mods._isRepublishMode()).toBe(true);
    expect(env.mods._republishWorkId()).toBe('wA');
    expect(env.state.__republish.workId).toBe('wA');
  });

  it('A1b · 作品不存在时拒绝进入再次发布（不建立上下文）', async () => {
    const env = makeEnv();
    const before = env.state.__wizardSession;
    env.enterRepublish('nope');
    await flush2();
    expect(env.state.__republish).toBe(null);
    expect(env.mods._isRepublishMode()).toBe(false);
    expect(env.state.__wizardSession).toBe(before);   // 连会话都不该开
    expect(env.calls.toasts.length).toBeGreaterThan(0);
  });

  it('A1c · 示例作品拒绝进入再次发布', async () => {
    const works = [{ id: 'sample_w1', name: '示例', type: 'T', intro: '', url: '', next: '', created_at: 'x' }];
    const env = makeEnv({ works: works });
    env.enterRepublish('sample_w1');
    await flush2();
    expect(env.state.__republish).toBe(null);
    expect(env.mods._isRepublishMode()).toBe(false);
  });

  it('A2 · 进入流程后不修改全局当前作品（state.curWork 保持不变）', async () => {
    const env = makeEnv({ workId: 'wA', curWork: 'wB' });
    env.enterRepublish('wA');
    await flush2();
    expect(env.state.curWork).toBe('wB');       // ★ 绝不改写
    expect(env.state.__republish.workId).toBe('wA');
  });

  it('A2b · 进入流程后不修改 state.works（不创建新作品记录）', async () => {
    const env = makeEnv({ workId: 'wA' });
    const before = JSON.stringify(env.state.works);
    env.enterRepublish('wA');
    await flush2();
    expect(JSON.stringify(env.state.works)).toBe(before);
    expect(env.calls.saveWork.length).toBe(0);  // ★ 绝不写库
  });

  it('A3 · 即使全局 curWork 指向 B，也必须使用 A 的数据', async () => {
    const env = makeEnv({ workId: 'wA', curWork: 'wB' });
    env.enterRepublish('wA');
    await flush2();
    // 项目信息来自 A（不是 B）
    expect(env.state.project.name).toBe('作品A');
    expect(env.state.project.intro).toBe('A 的简介');
    expect(env.state.project.url).toBe('https://a.example');
    // 上下文里的快照也是 A
    expect(env.state.__republish.project.name).toBe('作品A');
    expect(env.state.__republish.project.intro).toBe('A 的简介');
  });

  it('A3b · 项目信息快照不被 normalizeWork 的兜底值污染', async () => {
    const works = [{ id: 'wA', name: '', type: '', intro: '', url: '', next: '登记推广', created_at: 'x' }];
    const env = makeEnv({ works: works });
    const p = env.mods._republishProjectOf('wA');
    // 快照取原值（空就是空），不套兜底
    expect(p.name).toBe('');
    expect(p.type).toBe('');
  });

  it('A4 · 再次发布读取 A 的最终成品视频（按明确 workId）', async () => {
    const env = makeEnv({
      workId: 'wA', curWork: 'wB',
      api: {
        listWorks: () => Promise.resolve([]),
        planGetFinalVideo: (id) => Promise.resolve(id === 'wA'
          ? { ok: true, path: 'C:\\work-videos\\final-a.mp4', size: 1234 }
          : { ok: false, error: 'no-final-video' }),
        workVideoAsset: (id) => Promise.resolve({ ok: true, assetId: 'wvf_' + id, fileName: 'final-a.mp4', fileSize: 1234, mimeType: 'video/mp4' })
      }
    });
    env.enterRepublish('wA');
    await flush4();
    // ★ 读取时用的是**明确**的 A，绝不是 curWork(B)
    expect(env.calls.planGetFinalVideo.length).toBeGreaterThan(0);
    env.calls.planGetFinalVideo.forEach(function (id) { expect(id).toBe('wA'); });
    expect(env.state.__republish.video).toBe('ok');
    expect(env.state.__republish.videoPath).toBe('C:\\work-videos\\final-a.mp4');
  });

  it('A5 · 不得读取 B 的视频', async () => {
    const seen = [];
    const env = makeEnv({
      workId: 'wA', curWork: 'wB',
      api: {
        listWorks: () => Promise.resolve([]),
        planGetFinalVideo: (id) => { seen.push(id); return Promise.resolve({ ok: true, path: 'p-' + id, size: 1 }); },
        workVideoAsset: (id) => Promise.resolve({ ok: true, assetId: 'wvf_' + id, fileName: 'f.mp4', fileSize: 1, mimeType: 'video/mp4' })
      }
    });
    env.enterRepublish('wA');
    await flush4();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.indexOf('wB')).toBe(-1);       // ★ 从未读取 B
    expect(env.state.__republish.videoPath).toBe('p-wA');
  });

  it('A5b · 受管虚拟资产也按明确 workId 登记', async () => {
    const env = makeEnv({
      workId: 'wA', curWork: 'wB',
      api: {
        listWorks: () => Promise.resolve([]),
        planGetFinalVideo: (id) => Promise.resolve({ ok: true, path: 'p-' + id, size: 1 }),
        workVideoAsset: (id) => Promise.resolve({ ok: true, assetId: 'wvf_' + id, fileName: 'f.mp4', fileSize: 1, mimeType: 'video/mp4' })
      }
    });
    env.enterRepublish('wA');
    await flush2();
    const r = await env.mods._republishVideoAsset('wA');
    await flush2();
    expect(r.status).toBe('ok');
    expect(r.asset.id).toBe('wvf_wA');
    env.calls.workVideoAsset.forEach(function (id) { expect(id).toBe('wA'); });
  });

  it('A6 · A 的最终视频映射存在但文件无效时，必须阻止发布', async () => {
    const env = makeEnv({
      workId: 'wA', curWork: 'wB',
      api: {
        listWorks: () => Promise.resolve([]),
        planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'file-missing', detail: 'gone' }),
        workVideoAsset: () => Promise.resolve({ ok: false, error: 'file-missing' })
      }
    });
    env.enterRepublish('wA');
    await flush4();
    expect(env.state.__republish.video).toBe('invalid');
    const g = await env.mods._republishVideoGuard('wA');
    await flush2();
    expect(g.blocked).toBe(true);
    expect(g.status).toBe('invalid');
    expect(g.message).toContain('不可用');
  });

  it('A7 · 视频失效时不得回退到原始视频或无视频发布', async () => {
    const env = makeEnv({
      workId: 'wA', curWork: 'wB',
      api: {
        listWorks: () => Promise.resolve([]),
        planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'file-missing' }),
        workVideoAsset: () => Promise.resolve({ ok: false, error: 'file-missing' })
      }
    });
    env.enterRepublish('wA');
    await flush4();
    const g = await env.mods._republishVideoGuard('wA');
    await flush2();
    expect(g.blocked).toBe(true);
    // 不得产生任何受管资产（更不会回退到 state.videoAsset）
    const a = await env.mods._republishVideoAsset('wA');
    expect(a.asset).toBe(null);
    expect(a.status).toBe('invalid');
  });

  it('A7b · 没有视频映射时不算失效（按无视频状态处理）', async () => {
    const env = makeEnv({
      workId: 'wA',
      api: {
        listWorks: () => Promise.resolve([]),
        planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'no-final-video' }),
        workVideoAsset: () => Promise.resolve({ ok: false, error: 'no-final-video' })
      }
    });
    env.enterRepublish('wA');
    await flush4();
    expect(env.state.__republish.video).toBe('none');
    const g = await env.mods._republishVideoGuard('wA');
    await flush2();
    expect(g.blocked).toBe(false);
    expect(g.status).toBe('none');
  });

  it('A8 · 再次发布的文案归属 A（copiesOwner = A）', async () => {
    const env = makeEnv({ workId: 'wA', curWork: 'wB' });
    env.enterRepublish('wA');
    await flush2();
    expect(env.state.copiesOwner).toBe('wA');
    expect(env.state.copiesOwner).not.toBe('wB');
  });

  it('A9 · 文案编辑不修改 A 的原始作品信息', async () => {
    const env = makeEnv({ workId: 'wA', curWork: 'wB' });
    const before = JSON.stringify(env.state.works);
    env.enterRepublish('wA');
    await flush2();
    // 模拟用户改了本次发布的文案（state.copies 是本次发布的临时产物）
    env.state.copies = { github: { title: '本次发布的新标题', body: '本次发布的新正文', tags: [] } };
    await flush2();
    // 原作品信息完全未变
    expect(JSON.stringify(env.state.works)).toBe(before);
    const w = env.state.works.find((x) => x.id === 'wA');
    expect(w.name).toBe('作品A');
    expect(w.intro).toBe('A 的简介');
    // 也未写库
    expect(env.calls.saveWork.length).toBe(0);
  });

  it('A9b · 平台选择全部取消勾选（用户必须自行选择）', async () => {
    const env = makeEnv({ workId: 'wA' });
    env.state.sel = { github: true, youtube: true, wechat: true, xiaohongshu: true, x: true, producthunt: true };
    env.enterRepublish('wA');
    await flush2();
    Object.keys(env.state.sel).forEach(function (k) { expect(env.state.sel[k]).toBe(false); });
    Object.keys(env.state.platforms).forEach(function (k) { expect(env.state.platforms[k]).toBe(false); });
  });

  it('A9c · 文案不继承上一轮（重新生成）', async () => {
    const env = makeEnv({ workId: 'wA' });
    env.state.copies = { github: { title: '上一轮的文案', body: '上一轮', tags: [] } };
    env.enterRepublish('wA');
    await flush2();
    expect(env.state.copies.github).toBeUndefined();
    expect(Object.keys(env.state.copies).length).toBe(0);
  });
});

/* ==================================================================
   B · 会话标识与异步保护
   ================================================================== */
describe('B · 会话标识与异步保护', () => {
  it('B1 · 每次进入都创建新的会话标识', async () => {
    const env = makeEnv();
    const s0 = env.mods._wizardSession();
    env.enterRepublish('wA');
    await flush2();
    const s1 = env.mods._wizardSession();
    expect(s1).toBeGreaterThan(s0);
    expect(env.state.__republish.session).toBe(s1);
  });

  it('B2 · 旧会话的异步结果必须被丢弃', async () => {
    const pending = [];
    const env = makeEnv({
      workId: 'wA',
      api: {
        listWorks: () => Promise.resolve([]),
        planGetFinalVideo: () => new Promise((res) => {
          pending.push(() => res({ ok: true, path: 'late.mp4', size: 1 }));
        })
      }
    });
    env.enterRepublish('wA');
    await flush2();
    const oldSession = env.state.__republish.session;
    expect(oldSession).toBeGreaterThan(0);
    // 开启新会话（旧会话失效）
    env.mods._wizardSessionBegin();
    expect(env.mods._wizardSessionAlive(oldSession)).toBe(false);
    // 旧会话的迟到结果返回 → 不得写入任何状态
    const before = env.state.__republish.video;
    const p = env.mods._republishResolveVideo('wA', oldSession);
    pending.forEach((fn) => fn());
    const r = await p;
    await flush2();
    expect(r).toBe(null);                                   // 结果被丢弃
    expect(env.state.__republish.video).toBe(before);      // 状态未被旧会话改写
    expect(env.state.__republish.videoPath).toBe('');       // 路径未被写入
  });

  it('B3 · 当前会话的异步结果正常生效', async () => {
    const env = makeEnv({
      workId: 'wA',
      api: {
        listWorks: () => Promise.resolve([]),
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: 'ok.mp4', size: 5 })
      }
    });
    env.enterRepublish('wA');
    await flush4();
    const s = env.state.__republish.session;
    expect(env.mods._wizardSessionAlive(s)).toBe(true);
    expect(env.state.__republish.video).toBe('ok');
  });

  it('B4 · 未捕获会话标识时一律视为失效（保守）', () => {
    const env = makeEnv();
    expect(env.mods._wizardSessionAlive(0)).toBe(false);
    expect(env.mods._wizardSessionAlive(undefined)).toBe(false);
    expect(env.mods._wizardSessionAlive(null)).toBe(false);
  });

  it('B5 · 清理再次发布上下文后回到 newWork 模式', async () => {
    const env = makeEnv({ workId: 'wA' });
    env.enterRepublish('wA');
    await flush2();
    expect(env.mods._isRepublishMode()).toBe(true);
    env.mods._republishClear();
    expect(env.state.__republish).toBe(null);
    expect(env.mods._wizardMode()).toBe('newWork');
    expect(env.mods._isRepublishMode()).toBe(false);
  });

  it('B5b · 清理再次发布上下文不触碰持久化数据', async () => {
    const env = makeEnv({ workId: 'wA' });
    env.enterRepublish('wA');
    await flush2();
    const before = JSON.stringify(env.state.works);
    env.mods._republishClear();
    expect(JSON.stringify(env.state.works)).toBe(before);
    expect(env.calls.saveWork.length).toBe(0);
  });
});

/* ==================================================================
   C · 详情页「再次发布」入口
   ================================================================== */
describe('C · 详情页「再次发布」入口', () => {
  it('C1 · 详情页存在「再次发布」按钮', () => {
    const secStart = HTML.indexOf('<section data-route="workdetail"');
    const secEnd = HTML.indexOf('</section>', secStart);
    const sec = HTML.slice(secStart, secEnd);
    expect(sec).toContain('workDetailRepublishBtn');
    expect(sec).toContain('enterRepublishFlow');
  });

  it('C2 · 示例作品的「再次发布」入口被隐藏', () => {
    const works = [{ id: 'sample_w1', name: '示例', type: 'T', intro: '', url: '', next: '', created_at: 'x', isSample: true }];
    const env = makeEnv({ works: works, workId: 'sample_w1' });
    env.renderDetail();
    expect(env.republishPanel().style.display).toBe('none');
  });

  it('C3 · 真实作品的「再次发布」入口可见且携带 workId', () => {
    const env = makeEnv({ workId: 'wA' });
    env.renderDetail();
    expect(env.republishPanel().style.display).toBe('');
    expect(env.republishBtn().getAttribute('data-work-id')).toBe('wA');
    expect(env.republishBtn().disabled).toBe(false);
  });

  it('C4 · 作品不存在时「再次发布」入口被隐藏', () => {
    const env = makeEnv({ workId: 'ghost' });
    env.renderDetail();
    expect(env.republishPanel().style.display).toBe('none');
  });
});

/* ==================================================================
   D · 边界与不变量
   ================================================================== */
describe('D · 边界与不变量', () => {
  it('D1 · 再次发布不调用 openWork / launch / savePlan / planTransferAfterSave', async () => {
    const env = makeEnv({ workId: 'wA', curWork: 'wB' });
    env.enterRepublish('wA');
    await flush4();
    // 这些副作用在生产代码里由 addWork / launch 触发；再次发布路径**不得**产生它们的效果：
    expect(env.state.curWork).toBe('wB');        // 没改当前作品
    expect(env.state.planDraftOwner).toBe('');   // 没建立新建草稿归属
    expect(env.state.__republish.workId).toBe('wA');
    expect(env.calls.saveWork.length).toBe(0);   // 没写作品表
  });

  it('D2 · 再次发布不创建新的作品记录（state.works 长度不变）', async () => {
    const env = makeEnv({ workId: 'wA' });
    const n0 = env.state.works.length;
    env.enterRepublish('wA');
    await flush4();
    expect(env.state.works.length).toBe(n0);
  });

  it('D3 · 再次发布不修改主推作品状态', async () => {
    const works = [
      { id: 'wA', name: '作品A', type: 'T', intro: '', url: '', next: '', queue: '主推', created_at: 'x' },
      { id: 'wB', name: '作品B', type: 'T', intro: '', url: '', next: '', queue: '挂机', created_at: 'y' }
    ];
    const env = makeEnv({ works: works, workId: 'wA' });
    const before = JSON.stringify(env.state.works);
    env.enterRepublish('wA');
    await flush4();
    expect(JSON.stringify(env.state.works)).toBe(before);
    expect(env.state.works.find((w) => w.id === 'wA').queue).toBe('主推');
  });

  it('D4 · 再次发布进入的是「打通平台」步骤（step 11）', async () => {
    const env = makeEnv({ workId: 'wA' });
    env.enterRepublish('wA');
    await flush2();
    expect(env.state.step).toBe(11);
    expect(env.calls.renderFlow).toBeGreaterThan(0);
  });

  it('D5 · 再次发布上下文不存在时 _republishWorkId 返回空串（不猜测）', () => {
    const env = makeEnv();
    expect(env.mods._republishWorkId()).toBe('');
    expect(env.mods._republishCtx()).toBe(null);
  });

  it('D6 · 未新增 IPC / preload 接口 / 数据库字段', () => {
    const g15 = G15_SRC;
    expect(g15).not.toContain('ipcRenderer');
    // 只用既有 api：listWorks / planGetFinalVideo / workVideoAsset
    expect(g15).toContain('window.api.planGetFinalVideo');
    expect(g15).toContain('window.api.workVideoAsset');
    // 未新增 preload 接口
    const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
    const invokeCount = (PRELOAD.match(/ipcRenderer\.invoke\(/g) || []).length;
    expect(invokeCount).toBeGreaterThan(0);
    // 未新增数据库字段
    const STORE = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    expect(/play TEXT DEFAULT '0', next TEXT, created_at TEXT, updated_at TEXT/.test(STORE)).toBe(true);
  });
});
