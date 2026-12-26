'use strict';

// Rokit · ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001 —— 目标一 + 目标二 定向测试
// ------------------------------------------------------------------
// 目标一：删除作品后看板必须联动刷新（首发作品数 / 作品趋势减少；
//         总发布次数 / 各渠道发布次数 / 最近发布**保持不变** —— 发布历史独立于作品生命周期）
// 目标二：已删除作品的展示口径 ——
//         · 发布详情页：有 work_id 但作品已不存在 ⇒ 「作品已删除」（区别于「未关联作品」）
//         · 看板发布记录表：同上 ⇒ 标题后追加「（作品已删除）」，**不**渲染详情链接
//         · 作品详情页：已删作品 ⇒ 明确空状态「找不到这个作品」（既有行为，本文件锁定防回归）
//
// 全部驱动**真实生产代码**：
//   · renderer-utils/dashboard-view.js（整体加载，create() 后调用 render()）
//   · index.html 里按花括号配平切出的 renderPubDetailPage / renderWorkDetailPage 及其依赖
// 纯渲染层测试：不触网、不读写用户数据、不依赖 electron。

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

const PLATFORMS = [
  { id: 'github', name: 'GitHub', color: '#24292F' },
  { id: 'youtube', name: 'YouTube', color: '#FF0000' },
  { id: 'x', name: 'X (Twitter)', color: '#000000' },
  { id: 'wechat', name: '微信公众号', color: '#07C160' }
];

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* ---------- 极简 DOM 桩（惰性创建，元素即使"隐藏"也存在）---------- */
function makeDom() {
  const els = {};
  function mk(id) {
    return {
      id: id,
      innerHTML: '',
      textContent: '',
      value: '',
      style: {},
      _bound: false,
      classList: { toggle() {}, add() {}, remove() {} },
      addEventListener() {},
      setAttribute() {},
      getAttribute() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      appendChild() {},
      remove() {}
    };
  }
  return {
    els: els,
    getElementById(id) {
      if (!els[id]) els[id] = mk(id);
      return els[id];
    },
    querySelectorAll() { return []; },
    addEventListener() {},
    createElement() { return mk('tmp'); },
    body: { appendChild() {} }
  };
}

let savedDocument;
let dom;

beforeEach(() => {
  dom = makeDom();
  savedDocument = global.document;
  global.document = dom;   // renderDash 直接操作 document.getElementById
});

afterEach(() => {
  global.document = savedDocument;
});

/* ---------- 加载真实的 dashboard-view ---------- */
function makeView(state) {
  const host = {};
  new Function('window', DASH_SRC)(host);
  const view = host.RokitDashboardView.create({
    state: state,
    esc: esc,
    platforms: PLATFORMS,
    go: () => {},
    toast: () => {},
    findWork: (id) => (state.works || []).find((w) => w.id === id) || null,
    formatRelTime: () => '刚刚'
  });
  return { host: host, view: view };
}

function todayIso(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() - (offsetDays || 0));
  return d.toISOString();
}

function makeState() {
  return {
    kpis: {},
    dashRange: 'all',
    milestones: [],
    channels: [
      { id: 'c1', kind: 'github', name: 'GitHub 渠道', enabled: true },
      { id: 'c2', kind: 'youtube', name: 'YouTube 渠道', enabled: false }
    ],
    works: [
      { id: 'w1', name: '作品一', created_at: todayIso(0) },
      { id: 'w2', name: '作品二', created_at: todayIso(1) },
      { id: 'sample', name: '示例作品', isSample: true, created_at: todayIso(0) }
    ],
    pubLog: [
      {
        session: false, recId: 1, platform: 'GitHub', platform_id: 'github', id: 'github',
        status: 'ok', title: '作品一 · Release', created_at: todayIso(1),
        work_id: 'w1', pub_key: 'gh|w1|1'
      },
      {
        session: false, recId: 2, platform: 'YouTube', platform_id: 'youtube', id: 'youtube',
        status: 'manual', title: '作品二 · 视频', created_at: todayIso(0),
        work_id: 'w2', pub_key: 'yt|w2|1'
      },
      {
        session: false, recId: 3, platform: 'GitHub', platform_id: 'github', id: 'github',
        status: 'failed', title: '作品一 · 失败', created_at: todayIso(0),
        work_id: 'w1', pub_key: 'gh|w1|2'
      }
    ]
  };
}

// =========================================================================
// A · 目标一：删除作品后的看板联动
// =========================================================================
describe('A · 删除作品后看板联动（真实 dashboard-view.js render）', () => {
  it('A1 · 场景1：删除作品后「首发作品」正确减少（示例作品不计入）', () => {
    const state = makeState();
    const { view } = makeView(state);

    view.render();
    expect(String(dom.els.kpiWorks.textContent)).toBe('2');
    expect(state.kpis.works).toBe(2);

    // 模拟 index.html 删除成功后的内存同步（state.works 移除该作品）
    state.works = state.works.filter((w) => w.id !== 'w1');
    view.render();

    expect(String(dom.els.kpiWorks.textContent)).toBe('1');
    expect(state.kpis.works).toBe(1);
    expect(dom.els.kpiWorksSub.textContent).toContain('1');
  });

  it('A2 · 场景1：作品趋势 sparkline 随作品减少而变化', () => {
    const state = makeState();
    const { view } = makeView(state);

    view.render();
    const before = dom.els.kpiWorksSpark.innerHTML;
    expect(before).toContain('<svg');

    state.works = state.works.filter((w) => w.id !== 'w1');
    view.render();
    const after = dom.els.kpiWorksSpark.innerHTML;

    expect(after).toContain('<svg');
    expect(after).not.toBe(before);
  });

  it('A3 · 场景2：删除作品后其它作品统计不变（启用渠道数等）', () => {
    const state = makeState();
    const { view } = makeView(state);

    view.render();
    const chBefore = dom.els.kpiChannels.textContent;
    const chSubBefore = dom.els.kpiChannelsSub.textContent;
    expect(String(chBefore)).toBe('1');

    state.works = state.works.filter((w) => w.id !== 'w1');
    view.render();

    expect(dom.els.kpiChannels.textContent).toBe(chBefore);
    expect(dom.els.kpiChannelsSub.textContent).toBe(chSubBefore);
    // 另一个作品仍在
    expect(state.kpis.works).toBe(1);
  });

  it('A4 · 场景3：删除作品后「总发布次数 / 各渠道 / 最近发布」保持不变（发布历史独立）', () => {
    const state = makeState();
    const { view } = makeView(state);

    view.render();
    const pubBefore = dom.els.kpiPub.textContent;
    const pubSubBefore = dom.els.kpiPubSub.textContent;
    const lastBefore = dom.els.kpiLastPub.textContent;
    const lastSubBefore = dom.els.kpiLastPubSub.textContent;
    const barsBefore = dom.els.barsBox.innerHTML;
    expect(String(pubBefore)).toBe('2');   // ok + manual，failed 不计

    // 删掉 w1（它有 2 条发布记录：1 条成功 + 1 条失败）
    state.works = state.works.filter((w) => w.id !== 'w1');
    view.render();

    // ★ 发布记录不随作品级联删除 ⇒ 这些指标**不变**是正确口径
    expect(dom.els.kpiPub.textContent).toBe(pubBefore);
    expect(dom.els.kpiPubSub.textContent).toBe(pubSubBefore);
    expect(dom.els.kpiLastPub.textContent).toBe(lastBefore);
    expect(dom.els.kpiLastPubSub.textContent).toBe(lastSubBefore);
    expect(dom.els.barsBox.innerHTML).toBe(barsBefore);
  });

  it('A5 · 场景12：删除后刷新与重新打开页面结果一致（幂等）', () => {
    const state = makeState();
    state.works = state.works.filter((w) => w.id !== 'w1');
    const { view } = makeView(state);

    view.render();
    const first = {
      works: dom.els.kpiWorks.textContent,
      pub: dom.els.kpiPub.textContent,
      channels: dom.els.kpiChannels.textContent,
      last: dom.els.kpiLastPub.textContent
    };

    // 再渲染一次（等价于重新打开页面重新计算）
    view.render();
    expect({
      works: dom.els.kpiWorks.textContent,
      pub: dom.els.kpiPub.textContent,
      channels: dom.els.kpiChannels.textContent,
      last: dom.els.kpiLastPub.textContent
    }).toEqual(first);

    // 全新的 view 实例（模拟重新打开页面）结果一致
    const fresh = makeView(state);
    fresh.view.render();
    expect(dom.els.kpiWorks.textContent).toBe(first.works);
    expect(dom.els.kpiPub.textContent).toBe(first.pub);
  });

  it('A6 · 删除成功回调确实调用 renderDash()（且在内存移除之后、路由跳转之前）', () => {
    const fn = extractBlock(HTML, 'window.delWork=function(id){');
    expect(fn).toMatch(/renderWorks\(\)/);
    expect(fn).toMatch(/renderDash\(\)/);
    const removeAt = fn.indexOf('state.works=state.works.filter');
    const dashAt = fn.indexOf('renderDash()');
    const goAt = fn.indexOf("go('works')");
    expect(removeAt).toBeGreaterThan(0);
    expect(dashAt).toBeGreaterThan(removeAt);
    expect(goAt).toBeGreaterThan(dashAt);
    // 口径注释必须留在代码里（防止后人把"发布次数不变"误当 bug 改掉）
    expect(fn).toMatch(/发布记录是已发生的发布事实/);
  });
});

// =========================================================================
// B · 目标二：已删除作品的展示口径
// =========================================================================
describe('B · 已删除作品的展示（真实 index.html 渲染函数）', () => {
  const DETAIL_SRC = [
    extractBlock(HTML, 'function pubViewApi(){'),
    extractBlock(HTML, 'function pubKeyOf(r){'),
    extractBlock(HTML, 'function pubRecordTitle(r){'),
    extractBlock(HTML, 'function pubRecordUrl(r){'),
    extractBlock(HTML, 'function pubRecordPlatformName(r){'),
    extractBlock(HTML, 'function pubStatusBadge(r){'),
    extractBlock(HTML, 'function pubStatusText(r){'),
    extractBlock(HTML, 'function pubTimeText(r){'),
    extractBlock(HTML, 'function pubArg(s){'),
    extractBlock(HTML, 'function pubPlatMeta(r){'),
    extractBlock(HTML, 'function renderPubDetailPage(){')
  ].join('\n');

  function makeDetailEnv(state) {
    const { host, view } = makeView(state);
    const findWork = (id) => (state.works || []).find((w) => w.id === id) || null;
    const factory = new Function(
      'state', 'PLATFORMS', 'esc', 'window', 'document', 'findWork',
      DETAIL_SRC + '\nreturn { renderPubDetailPage: renderPubDetailPage };'
    );
    const api = factory(state, PLATFORMS, esc, host, dom, findWork);
    return { api: api, host: host, view: view };
  }

  it('B1 · 场景4：发布详情页 —— 记录有 work_id 但作品已删除 ⇒ 显示「作品已删除」且不给链接', () => {
    const state = makeState();
    state.works = state.works.filter((w) => w.id !== 'w1');   // w1 已删除
    state.pubDetailKey = 'gh|w1|1';
    const env = makeDetailEnv(state);

    env.api.renderPubDetailPage();
    const html = dom.els.pubDetailPageBody.innerHTML;

    expect(html).toContain('作品已删除');
    expect(html).not.toContain('未关联作品');
    // ★ 不给已删作品渲染可点击的详情链接
    expect(html).not.toContain('openWorkDetail(');
  });

  it('B2 · 发布详情页 —— 记录本来就没有 work_id ⇒ 仍是「未关联作品」', () => {
    const state = makeState();
    state.pubLog.push({
      session: false, recId: 9, platform: 'GitHub', platform_id: 'github', id: 'github',
      status: 'ok', title: '历史记录 · 无关联', created_at: todayIso(0), pub_key: 'gh|none|1'
    });
    state.pubDetailKey = 'gh|none|1';
    const env = makeDetailEnv(state);

    env.api.renderPubDetailPage();
    const html = dom.els.pubDetailPageBody.innerHTML;

    expect(html).toContain('未关联作品');
    expect(html).not.toContain('作品已删除');
  });

  it('B3 · 发布详情页 —— 作品仍在 ⇒ 正常渲染详情链接（不受影响）', () => {
    const state = makeState();
    state.pubDetailKey = 'gh|w1|1';
    const env = makeDetailEnv(state);

    env.api.renderPubDetailPage();
    const html = dom.els.pubDetailPageBody.innerHTML;

    expect(html).toContain('openWorkDetail(');
    expect(html).not.toContain('作品已删除');
    expect(html).not.toContain('未关联作品');
  });

  it('B4 · 场景4：看板发布记录表 —— 已删作品追加「（作品已删除）」且不渲染详情链接', () => {
    const state = makeState();
    // 记录自带标题为空 ⇒ 标题回落占位；作品已删 ⇒ 必须有明确标记
    state.pubLog.push({
      session: false, recId: 10, platform: 'GitHub', platform_id: 'github', id: 'github',
      status: 'ok', title: '', created_at: todayIso(0), work_id: 'w-deleted', pub_key: 'gh|wd|1'
    });
    state.works = state.works.filter((w) => w.id !== 'w1');
    const { view } = makeView(state);

    view.render();
    const html = dom.els.pubLogBox.innerHTML;

    expect(html).toContain('（作品已删除）');
    expect(html).toContain('未填写标题');
    // ★ 表里只有「查看」（openPubDetail），绝不出现指向已删作品的详情入口
    expect(html).not.toContain('openWorkDetail(');
    expect(html).not.toContain('openDashWork(');
  });

  it('B5 · 看板发布记录表 —— 本来就没有 work_id ⇒ 不加「已删除」标记', () => {
    const state = makeState();
    state.pubLog.push({
      session: false, recId: 11, platform: 'GitHub', platform_id: 'github', id: 'github',
      status: 'ok', title: '', created_at: todayIso(0), pub_key: 'gh|none|2'
    });
    const { view } = makeView(state);

    view.render();
    const html = dom.els.pubLogBox.innerHTML;

    expect(html).toContain('未填写标题');
    expect(html).not.toContain('（作品已删除）');
  });

  it('B6 · 场景4：作品详情页 —— 已删作品显示明确空状态（锁定既有行为）', () => {
    const PAGE_SRC = extractBlock(HTML, 'function renderWorkDetailPage(){');
    const state = { workDetailWorkId: 'w-deleted', works: [] };
    const findWork = () => null;
    let released = 0;
    let renderedState = '';
    const factory = new Function(
      'state', 'document', 'findWork', 'esc', 'pubArg', '_wdvReleaseAll', '_wdvRenderState',
      PAGE_SRC + '\nreturn { renderWorkDetailPage: renderWorkDetailPage };'
    );
    const api = factory(
      state, dom, findWork, esc, (s) => esc(JSON.stringify(String(s == null ? '' : s))),
      function () { released += 1; },
      function (st) { renderedState = String(st); }
    );

    api.renderWorkDetailPage();

    expect(dom.els.workDetailBasicBody.innerHTML).toContain('找不到这个作品');
    expect(dom.els.workDetailPubBody.innerHTML).toContain('没有可展示的发布记录');
    expect(dom.els.workDetailPageSub.textContent).toContain('无法定位这个作品');
    // 「再次发布」入口被隐藏 + 「下一步」清空 + 播放器资源释放
    expect(dom.els.workDetailRepublishPanel.style.display).toBe('none');
    expect(dom.els.workDetailNextBox.innerHTML).toBe('');
    expect(released).toBe(1);
    expect(renderedState).toBe('missing');
  });
});
