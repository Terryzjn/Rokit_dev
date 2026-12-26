'use strict';

// ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001 · 异步化与展示规则专项测试
//
// 覆盖任务书 §4 的 17 项要求中的 1~16（17 = 全量 vitest 无新增失败，由 M4 报告实测数字）。
//
// 隔离原则：
//   - **不触网**：所有 IPC / 网络全部 stub。
//   - **不动用户真实作品数据**：不 require electron/store.js，不落库；主进程侧只抽取
//     纯函数 / handler 语句在内存里跑，refreshGithubStats 与 store 全部打桩。
//   - 展示规则直接从 index.html 抽取**真实** helper 源码执行，杜绝「测试副本 vs 实现」漂移。

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const MODULE_SOURCE = fs.readFileSync(path.join(ROOT, 'renderer-utils', 'works-stats.js'), 'utf8');
const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');

// ------------------------------------------------------------
// 源码抽取器：跳过字符串 / 行注释 / 块注释的括号配对
// ------------------------------------------------------------
function extractBlock(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) throw new Error('marker not found: ' + marker);
  let i = src.indexOf('{', start);
  if (i < 0) throw new Error('no body brace: ' + marker);
  let depth = 0;
  let inStr = null;
  let inLine = false;
  let inBlock = false;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    const n = src[j + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; j++; } continue; }
    if (inStr) {
      if (c === '\\') { j++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; j++; continue; }
    if (c === '/' && n === '*') { inBlock = true; j++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error('unbalanced braces: ' + marker);
}

function extractFn(src, name) {
  return extractBlock(src, 'function ' + name + '(');
}

// index.html 的真实展示 helper
const HELPER_SRC = ['parseYoutubeVideoId', 'ytViewsText', 'hasGithubLink', 'githubStatText']
  .map((n) => extractFn(INDEX, n))
  .join('\n\n');
const helpers = new Function(
  HELPER_SRC +
    '\nreturn { parseYoutubeVideoId: parseYoutubeVideoId, ytViewsText: ytViewsText, hasGithubLink: hasGithubLink, githubStatText: githubStatText };'
)();

const VID = 'iI9Ni29NEvU';
const YT_URL = 'https://www.youtube.com/watch?v=' + VID;
const GH_URL = 'https://github.com/acme/alpha';

// ============================================================
// 1~7 · 展示规则（链接状态与数据状态完全独立）
// ============================================================
describe('展示规则 · 无链接 → —', () => {
  it('case 1 · 无 GitHub 链接 → Star 显示 —', () => {
    expect(helpers.githubStatText({ id: 'w', url: '', star: 0 }, 'star')).toBe('—');
    expect(helpers.githubStatText({ id: 'w', url: 'https://example.com/a', star: 123 }, 'star')).toBe('—');
    expect(helpers.githubStatText({ id: 'w', url: YT_URL, star: 123 }, 'star')).toBe('—');
  });

  it('case 2 · 无 GitHub 链接 → 下载显示 —', () => {
    expect(helpers.githubStatText({ id: 'w', url: '', dl: 0 }, 'dl')).toBe('—');
    expect(helpers.githubStatText({ id: 'w', url: 'https://example.com/a', dl: 456 }, 'dl')).toBe('—');
  });

  it('case 3 · 无 YouTube 链接 → 播放显示 —', () => {
    expect(helpers.ytViewsText({ id: 'w', yt_url: '', url: GH_URL, yt_views: 999 })).toBe('—');
    expect(helpers.ytViewsText({ id: 'w', yt_url: 'https://www.youtube.com/feed/subscriptions' })).toBe('—');
  });
});

describe('展示规则 · 有链接 + 真实 0 → 0', () => {
  it('case 4 · 有 GitHub 链接 + star=0 → 显示 0', () => {
    expect(helpers.githubStatText({ id: 'w', url: GH_URL, star: 0 }, 'star')).toBe('0');
  });

  it('case 5 · 有 GitHub 链接 + dl=0 → 显示 0', () => {
    expect(helpers.githubStatText({ id: 'w', url: GH_URL, dl: 0 }, 'dl')).toBe('0');
  });

  it('case 6 · 有 YouTube 链接 + yt_views=0 → 显示 0', () => {
    expect(helpers.ytViewsText({ id: 'w', yt_url: YT_URL, yt_views: 0 })).toBe('0');
  });
});

describe('展示规则 · 有链接但从未取到 / 失败 → 0（有历史数据则用历史数据）', () => {
  it('case 7a · 从未取到（null / undefined / 缺字段）→ 0', () => {
    expect(helpers.githubStatText({ id: 'w', url: GH_URL, star: null }, 'star')).toBe('0');
    expect(helpers.githubStatText({ id: 'w', url: GH_URL }, 'dl')).toBe('0');
    expect(helpers.ytViewsText({ id: 'w', yt_url: YT_URL, yt_views: null })).toBe('0');
    expect(helpers.ytViewsText({ id: 'w', yt_url: YT_URL })).toBe('0');
  });

  it('case 7b · 有历史成功数据 → 直接显示历史值（失败不清零）', () => {
    expect(helpers.githubStatText({ id: 'w', url: GH_URL, star: 1234 }, 'star')).toBe('1,234');
    expect(helpers.githubStatText({ id: 'w', url: GH_URL, dl: 56 }, 'dl')).toBe('56');
    expect(helpers.ytViewsText({ id: 'w', yt_url: YT_URL, yt_views: 1234567 })).toBe('1,234,567');
  });

  it('case 7c · 脏数据（非数字 / 负数）不伪造 0', () => {
    expect(helpers.ytViewsText({ id: 'w', yt_url: YT_URL, yt_views: 'abc' })).toBe('—');
    expect(helpers.ytViewsText({ id: 'w', yt_url: YT_URL, yt_views: -1 })).toBe('—');
    expect(helpers.ytViewsText(undefined)).toBe('—');
    expect(helpers.ytViewsText(null)).toBe('—');
  });

  it('hasGithubLink 与 main.js 的 targets 过滤同语义', () => {
    expect(helpers.hasGithubLink({ url: GH_URL })).toBe(true);
    expect(helpers.hasGithubLink({ url: 'https://GITHUB.com/a/b' })).toBe(true);
    expect(helpers.hasGithubLink({ url: 'https://example.com/github.com' })).toBe(true); // 与 main.js 同为子串匹配
    expect(helpers.hasGithubLink({ url: '' })).toBe(false);
    expect(helpers.hasGithubLink({ url: null })).toBe(false);
    expect(helpers.hasGithubLink(null)).toBe(false);
    // main.js 侧同一条件
    expect(MAIN).toContain("typeof w.url === 'string' && /github\\.com/i.test(w.url)");
  });
});

describe('展示规则 · 三处渲染共用同一 helper（源码断言）', () => {
  it('renderWorks 卡片渲染走 githubStatText / ytViewsText', () => {
    const line = INDEX.split('\n').find((l) => l.includes('<div class="wv">Star<b>'));
    expect(line).toBeTruthy();
    expect(line).toContain("githubStatText(w,'star')");
    expect(line).toContain("githubStatText(w,'dl')");
    expect(line).toContain('ytViewsText(w)');
    // 旧的「无链接也显示 0」写法必须已消失
    expect(line).not.toContain('(w.star||0).toLocaleString()');
    expect(line).not.toContain('(w.dl||0).toLocaleString()');
  });

  it('悬停预览（详情卡）走同一组 helper', () => {
    const starLine = INDEX.split('\n').find((l) => l.includes('<div class="wp-lbl">Star</div>'));
    const dlLine = INDEX.split('\n').find((l) => l.includes('<div class="wp-lbl">下载</div>'));
    const ytLine = INDEX.split('\n').find((l) => l.includes('<div class="wp-lbl">播放</div>'));
    expect(starLine).toContain("githubStatText(work,'star')");
    expect(dlLine).toContain("githubStatText(work,'dl')");
    expect(ytLine).toContain('ytViewsText(work)');
    expect(INDEX).not.toContain('((work.star||0).toLocaleString())');
    expect(INDEX).not.toContain('((work.dl||0).toLocaleString())');
  });

  it('局部 DOM 刷新走同一组 helper（works-stats.js）', () => {
    expect(MODULE_SOURCE).toContain("boxes[0].textContent = githubStatText(w, 'star')");
    expect(MODULE_SOURCE).toContain("boxes[1].textContent = githubStatText(w, 'dl')");
    expect(MODULE_SOURCE).toContain('if (boxes[2]) boxes[2].textContent = ytViewsText(w);');
    // index.html 里不得存在第二份局部刷新实现
    expect(INDEX).not.toContain("boxes[0].textContent = githubStatText(w, 'star')");
  });

  it('index.html 把 helper 注入 works-stats.js（唯一实现，不复制）', () => {
    expect(INDEX).toContain('githubStatText: githubStatText,');
    expect(INDEX).toContain('ytViewsText: ytViewsText,');
    // works-stats.js 不得自带第二份 githubStatText 实现
    expect(MODULE_SOURCE).not.toContain('function githubStatText');
  });
});

// ============================================================
// 8~14 · 异步行为（渲染层不阻塞 / 推送消费 / TTL）
// ============================================================
function loadFactory(root) {
  new Function('window', MODULE_SOURCE)(root);
  return root.RokitWorksStats;
}

function makeCard(id, opts) {
  opts = opts || {};
  const classes = new Set(opts.classes || []);
  const boxes = (opts.boxes || ['0', '0', '-']).map((text) => ({ textContent: text }));
  return {
    id,
    classes,
    boxes,
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); }
    },
    querySelectorAll(selector) {
      return selector === '.wm .wv b' ? this.boxes : [];
    }
  };
}

function makeDoc(cards, btn) {
  return {
    getElementById(id) {
      return id === 'refreshWorksBtn' ? btn : null;
    },
    querySelectorAll(selector) {
      if (selector === '.wcard:not(.wsample)') return cards.filter((c) => !c.classes.has('wsample'));
      if (selector === '.wcard.ghs-pending') return cards.filter((c) => c.classes.has('ghs-pending'));
      if (selector === '.wcard.ghs-loading') return cards.filter((c) => c.classes.has('ghs-loading'));
      return [];
    },
    querySelector(selector) {
      const m = /^\[data-work-id="(.+)"\]$/.exec(selector);
      if (!m) return null;
      return cards.find((c) => c.id === m[1] && !c.classes.has('wsample')) || null;
    }
  };
}

function setup(options) {
  options = options || {};
  const works = options.works || [];
  const cards = options.cards || [];
  const btn = options.btn || { disabled: false, textContent: '↻ 刷新' };
  const doc = makeDoc(cards, btn);
  const toast = vi.fn();
  const root = { document: doc };
  const api = options.api || {
    scheduleStatsRefresh: vi.fn(async () => ({ ok: true, scheduled: true })),
    saveWork: vi.fn(() => Promise.resolve())
  };
  const factory = loadFactory(root);
  const stats = factory.create({
    state: { works },
    findWork: (id) => works.find((w) => w.id === id) || null,
    // 注入**真实** helper（从 index.html 抽取），与生产链路完全一致
    ytViewsText: helpers.ytViewsText,
    githubStatText: helpers.githubStatText,
    toast,
    api,
    document: doc
  });
  return {
    stats,
    refresh: stats.refresh,
    applyUpdates: stats.applyUpdates,
    ghs: stats.ghs,
    toast,
    api,
    doc,
    btn,
    cards,
    works
  };
}

describe('异步 · 渲染层不阻塞', () => {
  it('case 8 · 网络/IPC 永不返回时，作品页依然立即可用（调度同步发生、卡片无阻断 class）', () => {
    const works = [{ id: 'w1', name: 'Alpha', url: GH_URL, yt_url: YT_URL }];
    const card = makeCard('w1');
    const never = new Promise(() => {}); // 主进程应答永不返回
    const api = {
      scheduleStatsRefresh: vi.fn(() => never),
      saveWork: vi.fn(() => Promise.resolve())
    };
    const h = setup({ works, cards: [card], api });

    const ret = h.refresh(); // **不 await**

    // 调度在调用返回前就已完成（同步）
    expect(api.scheduleStatsRefresh).toHaveBeenCalledTimes(1);
    // 卡片**没有**阻断交互的 class
    expect(card.classes.has('ghs-loading')).toBe(false);
    expect(card.classes.has('ghs-pending')).toBe(true);
    // 没有任何网络结果被应用
    expect(works[0].star).toBeUndefined();
    expect(works[0].yt_views).toBeUndefined();
    expect(h.ghs.isRefreshing).toBe(true);
    expect(typeof ret.then).toBe('function');
  });

  it('case 8b · 渲染层源码中不存在任何 await 网络调用', () => {
    expect(MODULE_SOURCE).not.toMatch(/await\s+getApi\(\)/);
    expect(MODULE_SOURCE).not.toMatch(/await\s+api\./);
    expect(MODULE_SOURCE).not.toMatch(/await\s+Promise\./);
    expect(MODULE_SOURCE).not.toMatch(/=\s*await\b/);
    expect(MODULE_SOURCE).not.toContain('getApi().refreshGithubStats');
    // 阻断交互的 class 不得再被添加
    expect(MODULE_SOURCE).not.toMatch(/classList\.add\(\s*'ghs-loading'\s*\)/);
  });

  it('case 8c · preload 暴露的是后台调度桥，且既有 refreshGithubStats 签名保持兼容', () => {
    expect(PRELOAD).toContain(
      "scheduleStatsRefresh: (payload) => ipcRenderer.invoke('works:schedule-stats-refresh', payload),"
    );
    expect(PRELOAD).toContain(
      "refreshGithubStats: (works) => ipcRenderer.invoke('works:refresh-github-stats', works),"
    );
    expect(PRELOAD).toContain('onStatsUpdated: (cb) => {');
    expect(PRELOAD).toContain("ipcRenderer.on('works:stats-updated', listener);");
  });
});

describe('异步 · 推送消费', () => {
  it('case 9 · 后台成功后前台自动局部更新三栏', async () => {
    const works = [{ id: 'w1', name: 'Alpha', url: GH_URL, yt_url: YT_URL }];
    const card = makeCard('w1');
    const h = setup({ works, cards: [card] });

    await h.refresh();
    expect(card.boxes.map((b) => b.textContent)).toEqual(['0', '0', '-']);

    h.applyUpdates(
      [
        {
          id: 'w1',
          ok: true,
          stars: 12,
          downloads: 34,
          visitors: 0,
          yt_views: 56,
          yt_updated_at: '2026-12-18T00:00:00.000Z'
        }
      ],
      { done: true }
    );

    expect(card.boxes.map((b) => b.textContent)).toEqual(['12', '34', '56']);
    expect(works[0]).toMatchObject({ star: 12, dl: 34, yt_views: 56 });
    expect(h.ghs.isRefreshing).toBe(false);
    expect(card.classes.has('ghs-pending')).toBe(false);
  });

  it('case 9b · 卡片不在当前 DOM（用户已切页）时只更新 state，不报错', async () => {
    const works = [{ id: 'w1', name: 'Alpha', url: GH_URL }];
    const h = setup({ works, cards: [] }); // 没有卡片

    await h.refresh();
    expect(() =>
      h.applyUpdates([{ id: 'w1', ok: true, stars: 7, downloads: 8, visitors: 9 }], { done: true })
    ).not.toThrow();
    expect(works[0]).toMatchObject({ star: 7, dl: 8, visitors: 9 });
  });

  it('case 10 · 网络失败时列表仍可操作：不加阻断 class、不抛错', async () => {
    const works = [{ id: 'w1', name: 'Alpha', url: GH_URL, yt_url: YT_URL }];
    const card = makeCard('w1');
    const h = setup({ works, cards: [card] });

    await h.refresh();
    expect(() =>
      h.applyUpdates(
        [
          {
            id: 'w1',
            ok: false,
            error: 'fetch failed',
            kind: 'network',
            yt_views_error: 'YouTube 网络错误',
            yt_reason: 'network'
          }
        ],
        { done: true }
      )
    ).not.toThrow();

    expect(card.classes.has('ghs-loading')).toBe(false);
    expect(card.classes.has('ghs-pending')).toBe(false);
    expect(h.btn.disabled).toBe(false);
    expect(h.ghs.isRefreshing).toBe(false);
  });

  it('case 11 · 网络失败时历史统计不丢失，且不落库', async () => {
    const works = [
      {
        id: 'w1',
        name: 'Alpha',
        url: GH_URL,
        star: 9,
        dl: 8,
        visitors: 7,
        yt_url: YT_URL,
        yt_views: 50,
        yt_updated_at: '2026-12-01T00:00:00.000Z'
      }
    ];
    const card = makeCard('w1');
    const h = setup({ works, cards: [card] });

    await h.refresh();
    h.applyUpdates(
      [
        {
          id: 'w1',
          ok: false,
          error: 'rate limited',
          kind: 'http',
          status: 429,
          yt_views_error: 'quota',
          yt_reason: 'forbidden'
        }
      ],
      { done: true }
    );

    expect(works[0]).toMatchObject({ star: 9, dl: 8, visitors: 7, yt_views: 50 });
    expect(h.api.saveWork).not.toHaveBeenCalled();
    expect(card.boxes.map((b) => b.textContent)).toEqual(['9', '8', '50']);
  });

  it('case 12 · 多作品乱序返回不串位，未知 id 被忽略', async () => {
    const works = [
      { id: 'w1', name: 'A', url: 'https://github.com/acme/a' },
      { id: 'w2', name: 'B', url: 'https://github.com/acme/b' },
      { id: 'w3', name: 'C', url: 'https://github.com/acme/c' }
    ];
    const cards = [makeCard('w1'), makeCard('w2'), makeCard('w3')];
    const h = setup({ works, cards });

    await h.refresh();
    // 故意乱序 + 混入一个不存在的 id
    h.applyUpdates(
      [
        { id: 'w3', ok: true, stars: 300, downloads: 30, visitors: 3 },
        { id: 'ghost', ok: true, stars: 999, downloads: 999, visitors: 999 },
        { id: 'w1', ok: true, stars: 100, downloads: 10, visitors: 1 },
        { id: 'w2', ok: true, stars: 200, downloads: 20, visitors: 2 }
      ],
      { done: true }
    );

    expect(cards[0].boxes.map((b) => b.textContent)).toEqual(['100', '10', '—']);
    expect(cards[1].boxes.map((b) => b.textContent)).toEqual(['200', '20', '—']);
    expect(cards[2].boxes.map((b) => b.textContent)).toEqual(['300', '30', '—']);
    expect(works.map((w) => w.star)).toEqual([100, 200, 300]);
  });

  it('case 13 · 快速连续调度：请求不被丢弃，无未捕获异常', async () => {
    const works = [{ id: 'w1', name: 'Alpha', url: GH_URL }];
    const card = makeCard('w1');
    const h = setup({ works, cards: [card] });

    const rets = [h.refresh(), h.refresh(), h.refresh(), h.refresh(), h.refresh()];
    // 旧实现会在 isRefreshing 为 true 时直接 return → 只发 1 次（丢请求）
    expect(h.api.scheduleStatsRefresh).toHaveBeenCalledTimes(5);
    expect(h.ghs.scheduledCount).toBe(5);
    expect(card.classes.has('ghs-loading')).toBe(false);

    await Promise.all(rets);
    h.applyUpdates([{ id: 'w1', ok: true, stars: 1, downloads: 2, visitors: 3 }], { done: true });
    expect(h.ghs.isRefreshing).toBe(false);
    expect(card.classes.has('ghs-pending')).toBe(false);
  });
});

describe('异步 · TTL 缓存', () => {
  function mkWork(overrides) {
    return Object.assign({ id: 'w1', name: 'Alpha', url: GH_URL }, overrides || {});
  }

  it('case 14a · GitHub TTL 1h：新鲜 → 不调度；过期 → 再次调度', async () => {
    const now = Date.now();
    const fresh = setup({ works: [mkWork({ githubUpdatedAt: now - 30 * 60 * 1000 })] });
    await fresh.refresh();
    expect(fresh.api.scheduleStatsRefresh).not.toHaveBeenCalled();

    const stale = setup({ works: [mkWork({ githubUpdatedAt: now - 61 * 60 * 1000 })] });
    await stale.refresh();
    expect(stale.api.scheduleStatsRefresh).toHaveBeenCalledTimes(1);
    expect(stale.api.scheduleStatsRefresh.mock.calls[0][0].works[0].wantGh).toBe(true);
  });

  it('case 14b · 手动 force 刷新绕过 TTL', async () => {
    const h = setup({ works: [mkWork({ githubUpdatedAt: Date.now() })] });
    await h.refresh({ force: true });
    expect(h.api.scheduleStatsRefresh).toHaveBeenCalledTimes(1);
    expect(h.api.scheduleStatsRefresh.mock.calls[0][0].force).toBe(true);
    expect(h.api.scheduleStatsRefresh.mock.calls[0][0].works[0].wantGh).toBe(true);
  });

  it('case 14c · YouTube TTL 6h 保留', async () => {
    const now = Date.now();
    const fresh = setup({
      works: [
        mkWork({
          githubUpdatedAt: now,
          yt_url: YT_URL,
          yt_views: 5,
          yt_updated_at: new Date(now - 5 * 3600 * 1000).toISOString()
        })
      ]
    });
    await fresh.refresh();
    expect(fresh.api.scheduleStatsRefresh).not.toHaveBeenCalled();

    const stale = setup({
      works: [
        mkWork({
          githubUpdatedAt: now,
          yt_url: YT_URL,
          yt_views: 5,
          yt_updated_at: new Date(now - 7 * 3600 * 1000).toISOString()
        })
      ]
    });
    await stale.refresh();
    expect(stale.api.scheduleStatsRefresh).toHaveBeenCalledTimes(1);
    expect(stale.api.scheduleStatsRefresh.mock.calls[0][0].works[0].wantYt).toBe(true);
  });

  it('case 14d · GitHub TTL 时间戳只在渲染层内存，不落库', () => {
    expect(MODULE_SOURCE).toContain('w.githubUpdatedAt = Date.now();');
    expect(MODULE_SOURCE).toContain('var GITHUB_CACHE_TTL = 60*60*1000;');
    // 落库 payload 里不得出现 githubUpdatedAt（store.js 不在授权范围，无对应列）
    expect(MODULE_SOURCE).not.toContain('persist.githubUpdatedAt');
    expect(MODULE_SOURCE).not.toContain('github_updated_at');
  });
});

// ============================================================
// 15~16 · 主进程侧：并发上限 / 去重 / 防抖
//   main.js require 会拉起 electron，因此按任务书 §4 的建议：
//   **从 main.js 源码抽取真实实现**在内存中执行（不复制逻辑、不触网、不落库）。
// ============================================================
const mapWithConcurrency = new Function(
  extractBlock(MAIN, 'async function mapWithConcurrency(') + '\nreturn mapWithConcurrency;'
)();
const mainParseYoutubeVideoId = new Function(
  extractFn(MAIN, 'parseYoutubeVideoId') + '\nreturn parseYoutubeVideoId;'
)();
const mainStatsKey = new Function(extractFn(MAIN, '_statsKey') + '\nreturn _statsKey;')();
const STATS_CONCURRENCY = Number(/const STATS_CONCURRENCY = (\d+);/.exec(MAIN)[1]);
const STATS_DEBOUNCE_MS = Number(/const STATS_DEBOUNCE_MS = (\d+);/.exec(MAIN)[1]);
const HANDLER_SRC =
  extractBlock(MAIN, "ipcMain.handle('works:schedule-stats-refresh'") + ');';

function makeSchedulerHarness(options) {
  options = options || {};
  const calls = { refresh: [], pushed: [] };
  const inflight = new Set();
  const last = new Map();
  let gate = null;
  const refreshGithubStats = vi.fn(async (works) => {
    calls.refresh.push((works || []).map((w) => w.id));
    if (options.hold) await new Promise((res) => { gate = res; });
    return (works || []).map((w) => ({ id: w.id, ok: true, stars: 1, downloads: 2 }));
  });
  const _sendStatsUpdated = (payload) => { calls.pushed.push(payload); return true; };
  const silentConsole = { warn: () => {}, log: () => {}, error: () => {} };
  let handler = null;
  const ipcMain = {
    handle(channel, fn) {
      if (channel === 'works:schedule-stats-refresh') handler = fn;
    }
  };
  new Function(
    'ipcMain', 'parseYoutubeVideoId', 'refreshGithubStats', '_sendStatsUpdated',
    '_statsInflight', '_statsLastScheduled', '_statsKey', 'STATS_DEBOUNCE_MS', 'console',
    HANDLER_SRC
  )(
    ipcMain, mainParseYoutubeVideoId, refreshGithubStats, _sendStatsUpdated,
    inflight, last, mainStatsKey, STATS_DEBOUNCE_MS, silentConsole
  );
  if (!handler) throw new Error('schedule handler was not registered');
  return {
    handler,
    calls,
    inflight,
    last,
    refreshGithubStats,
    release: () => { if (gate) { const g = gate; gate = null; g(); } }
  };
}

async function waitFor(predicate, ms) {
  const limit = ms || 500;
  const t0 = Date.now();
  while (!predicate()) {
    if (Date.now() - t0 > limit) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('主进程 · 并发上限', () => {
  it('case 15a · 并发上限常量 = 3，且 refreshGithubStats 已改用分批 helper', () => {
    expect(STATS_CONCURRENCY).toBe(3);
    expect(MAIN).toContain('await mapWithConcurrency(targets, STATS_CONCURRENCY,');
    // 旧的「全并发」写法必须已消失
    expect(MAIN).not.toContain('await Promise.allSettled(targets.map(');
  });

  it('case 15b · 实测最大并发 ≤ 3', async () => {
    const items = Array.from({ length: 12 }, (_, i) => i);
    let active = 0;
    let max = 0;
    const worker = async (item) => {
      active++;
      if (active > max) max = active;
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return item * 2;
    };
    const out = await mapWithConcurrency(items, STATS_CONCURRENCY, worker);
    expect(max).toBe(3);
    expect(out).toHaveLength(12);
  });

  it('case 15c · 结果保序 + allSettled 语义（单点失败不影响其他）', async () => {
    const items = [0, 1, 2, 3, 4, 5];
    const worker = async (item) => {
      if (item === 2) throw new Error('boom-' + item);
      return item * 10;
    };
    const out = await mapWithConcurrency(items, STATS_CONCURRENCY, worker);
    expect(out.map((r) => r.status)).toEqual([
      'fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled'
    ]);
    expect(out[0].value).toBe(0);
    expect(out[1].value).toBe(10);
    expect(String(out[2].reason.message)).toBe('boom-2');
    expect(out[3].value).toBe(30);
    expect(out[5].value).toBe(50);
  });

  it('case 15d · 空输入与 limit 大于条目数都安全', async () => {
    expect(await mapWithConcurrency([], 3, async () => 1)).toEqual([]);
    const out = await mapWithConcurrency([1, 2], 10, async (x) => x);
    expect(out.map((r) => r.value)).toEqual([1, 2]);
  });
});

describe('主进程 · 去重 / 防抖', () => {
  const GH_WORK = { id: 'w1', name: 'Alpha', url: GH_URL, wantGh: true, wantYt: false };

  it('case 16a · 同作品短时间重复调度 → 主进程只发一次请求', async () => {
    const h = makeSchedulerHarness();
    const r1 = await h.handler(null, { works: [GH_WORK], force: false });
    expect(r1).toMatchObject({ ok: true, scheduled: true, count: 1 });

    const r2 = await h.handler(null, { works: [GH_WORK], force: false });
    expect(r2).toMatchObject({ ok: true, scheduled: false, count: 0 });

    await waitFor(() => h.calls.pushed.length >= 2);
    expect(h.refreshGithubStats).toHaveBeenCalledTimes(1);
    expect(h.calls.refresh[0]).toEqual(['w1']);
  });

  it('case 16b · 防抖窗口（30s）内即使上一批已结束也不再重复请求', async () => {
    const h = makeSchedulerHarness();
    await h.handler(null, { works: [GH_WORK], force: false });
    await waitFor(() => h.calls.pushed.length >= 1);
    expect(h.calls.pushed[0]).toMatchObject({ done: true });

    const r2 = await h.handler(null, { works: [GH_WORK], force: false });
    expect(r2.scheduled).toBe(false);
    expect(h.refreshGithubStats).toHaveBeenCalledTimes(1);
    expect(STATS_DEBOUNCE_MS).toBe(30000);
  });

  it('case 16c · 超过防抖窗口后可以再次调度', async () => {
    const h = makeSchedulerHarness();
    await h.handler(null, { works: [GH_WORK], force: false });
    await waitFor(() => h.calls.pushed.length >= 1);

    h.last.forEach((v, k) => h.last.set(k, v - (STATS_DEBOUNCE_MS + 1000)));
    const r2 = await h.handler(null, { works: [GH_WORK], force: false });
    expect(r2).toMatchObject({ ok: true, scheduled: true, count: 1 });
    await waitFor(() => h.calls.refresh.length === 2);
  });

  it('case 16d · 请求在途（inflight）时重复调度被跳过', async () => {
    const h = makeSchedulerHarness({ hold: true });
    const r1 = await h.handler(null, { works: [GH_WORK], force: false });
    expect(r1.scheduled).toBe(true);
    await waitFor(() => h.calls.refresh.length === 1);

    // 批次仍在途 → 第二次调度被 inflight 拦截（防抖窗口也还没过）
    const r2 = await h.handler(null, { works: [GH_WORK], force: false });
    expect(r2.scheduled).toBe(false);

    h.release();
    await waitFor(() => h.calls.pushed.some((p) => p.done && p.scheduled !== false));
    expect(h.refreshGithubStats).toHaveBeenCalledTimes(1);
  });

  it('case 16e · 不同作品互不影响（去重键 = workId + 平台）', async () => {
    const h = makeSchedulerHarness();
    const r = await h.handler(null, {
      works: [
        GH_WORK,
        { id: 'w2', name: 'Beta', url: 'https://github.com/acme/beta', wantGh: true, wantYt: false }
      ],
      force: false
    });
    expect(r).toMatchObject({ ok: true, scheduled: true, count: 2 });
    await waitFor(() => h.calls.refresh.length === 1);
    expect(h.calls.refresh[0].sort()).toEqual(['w1', 'w2']);
    expect(mainStatsKey('w1', 'gh')).toBe('w1|gh');
    expect(mainStatsKey('w1', 'yt')).toBe('w1|yt');
  });

  it('case 16f · 全部被跳过时也推送完成信号（渲染层据此恢复按钮）', async () => {
    const h = makeSchedulerHarness();
    const r = await h.handler(null, {
      works: [{ id: 'w1', url: GH_URL, wantGh: false, wantYt: false }],
      force: false
    });
    expect(r).toMatchObject({ ok: true, scheduled: false, count: 0 });
    expect(h.refreshGithubStats).not.toHaveBeenCalled();
    expect(h.calls.pushed).toHaveLength(1);
    expect(h.calls.pushed[0]).toMatchObject({ updates: [], done: true, scheduled: false });
  });

  it('case 16g · 批次结束后必定推送 { updates, done:true }', async () => {
    const h = makeSchedulerHarness();
    await h.handler(null, { works: [GH_WORK], force: false });
    await waitFor(() => h.calls.pushed.length >= 1);
    expect(h.calls.pushed[0].done).toBe(true);
    expect(Array.isArray(h.calls.pushed[0].updates)).toBe(true);
    expect(h.calls.pushed[0].updates[0]).toMatchObject({ id: 'w1', ok: true });
    // inflight 已清理
    expect(h.inflight.size).toBe(0);
  });

  it('case 16h · 用户已离开页面时结果仍落库（主进程侧 store.saveWork 与渲染层无关）', () => {
    expect(MAIN).toContain('store.saveWork(persist)');
    expect(MAIN).toContain(
      'store.saveWork({ id: w.id, yt_views: yr.views, yt_updated_at: entry.yt_updated_at })'
    );
    // 推送通道与调度 channel 名称
    expect(MAIN).toContain("const STATS_PUSH_CHANNEL = 'works:stats-updated';");
    expect(MAIN).toContain("ipcMain.handle('works:schedule-stats-refresh'");
    // 主进程后台执行不依赖窗口是否可见 / 页面是否还在
    expect(HANDLER_SRC).toContain('setImmediate(');
  });
});
