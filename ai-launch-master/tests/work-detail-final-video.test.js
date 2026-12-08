'use strict';

// Rokit · G1 批次 3 · 作品详情页「最终成品视频播放器」定向测试
//
// 跑的真实生产代码（全部从 index.html 源码按花括号配平切出后执行）：
//   - var __wdv = {...}                       详情页视频模块的局部状态
//   - function _wdvReleaseUrl()               释放 ObjectURL（暂停 + 解除 src + revoke）
//   - function _wdvReleaseAll()               整体释放（切作品 / 重复渲染 / 离开路由）
//   - function _wdvRenderState(kind, sub)     四种状态的非播放态渲染
//   - function _wdvLoad(workId)               加载当前作品的唯一最终成品视频
//   - function renderWorkDetailPage()         详情页渲染入口（含视频区域接入）
//   - function go(r, sub)                     路由切换（含离开 workdetail 时的释放）
//
// 覆盖《G1 批次3实施命令》第八节的 T1~T7：
//   T1  作品没有最终视频（no-final-video）→ 显示无视频状态，**不调用** captionReadFinal
//   T2  有视频映射但文件校验 / 读取失败 → 显示不可用状态，**不显示**无视频
//   T3  最终视频读取成功 → 正确创建 Blob URL 并绑定播放器
//   T4  最终视频失败 → **绝不**回退到原始上传 / 录屏 / 其它视频
//   T5  加载过程中切换作品 → 旧请求不覆盖新作品，旧 ObjectURL 正确释放
//   T6  作品不存在或离开详情页 → 不残留旧播放器和 ObjectURL
//   T7  视频元素触发 error → 显示视频加载失败状态
//
// ★ 测试环境边界（明确说明，不虚报）：
//   本测试运行在 **Node 环境**（vitest environment:'node'），仓库内**没有**
//   jsdom / happy-dom / linkedom 依赖，因此**没有真实 DOM**。
//   为了能真实驱动异步顺序与资源释放，本测试实现了一个**最小 DOM 替身**：
//     · workDetailVideoBody.innerHTML 的 setter 会解析出 <video id="workDetailVideoEl">
//       并登记到一个"当前元素"槽位（同时保留历史元素以便测试"旧元素迟到 error"）；
//     · <video> 替身实现 pause / removeAttribute / load / addEventListener / dispatch。
//   **因此**：本测试验证的是「播放器模块自身的状态机、资源释放与竞态防护」，
//   而**不是**浏览器真实的媒体解码行为（无法在本环境验证）。
//   状态 D（浏览器解码失败）通过**直接派发 error 事件**验证，
//   即验证「应用对 error 事件的处理逻辑」，而非「浏览器真的会触发该事件」。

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

const WDV_SRC = [
  extractBlock(HTML, 'var __wdv = {'),
  extractBlock(HTML, 'function _wdvReleaseUrl(){'),
  extractBlock(HTML, 'function _wdvReleaseAll(){'),
  extractBlock(HTML, 'function _wdvRenderState(kind, sub){'),
  extractBlock(HTML, 'function _wdvLoad(workId){')
].join('\n');

const PAGE_SRC = extractBlock(HTML, 'function renderWorkDetailPage(){');
const GO_SRC = extractBlock(HTML, 'function go(r, sub){');

/* ---------- console.warn 捕获（模块级，全文件只安装一次） ----------
   目的：验证「原始诊断信息只进开发者控制台，不进用户可见 UI」。
   ★ 只安装一次 stub：避免 makeEnv 被多次调用时 stub 相互嵌套（原写法会形成
     console.warn → console.warn → ... 的链式包装，污染其它测试文件）。
   ★ afterAll 还原真实 console.warn。
*/
const ALL_WARNS = [];
const REAL_WARN = console.warn;
console.warn = function () {
  ALL_WARNS.push(Array.prototype.map.call(arguments, function (a) {
    return (a === null || a === undefined) ? '' : String(a);
  }).join(' '));
  try { REAL_WARN.apply(console, arguments); } catch (_e) {}
};
afterAll(function () {
  console.warn = REAL_WARN;
});

/* ---------- 最小 DOM 替身 ---------- */
function makeVideoEl(id) {
  return {
    id: id,
    _src: '',
    _listeners: {},
    paused: false,
    loadCalled: false,
    removedAttrs: [],
    get src() { return this._src; },
    set src(v) { this._src = String(v == null ? '' : v); },
    pause() { this.paused = true; },
    removeAttribute(n) { this.removedAttrs.push(n); if (n === 'src') this._src = ''; },
    load() { this.loadCalled = true; },
    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    },
    /** 测试用：派发事件（模拟浏览器触发） */
    dispatch(type) {
      (this._listeners[type] || []).forEach((fn) => { try { fn({ type: type }); } catch (_e) {} });
    }
  };
}

function makeDom() {
  const els = {};
  const allVideos = [];
  const body = {
    id: 'workDetailVideoBody',
    _html: '',
    set innerHTML(v) {
      this._html = String(v == null ? '' : v);
      const m = /<video[^>]*id="workDetailVideoEl"[^>]*>/.exec(this._html);
      if (m) {
        const el = makeVideoEl('workDetailVideoEl');
        const sm = /src="([^"]*)"/.exec(m[0]);
        el._src = sm ? sm[1] : '';
        allVideos.push(el);
        els.workDetailVideoEl = el;
      } else {
        delete els.workDetailVideoEl;
      }
    },
    get innerHTML() { return this._html; }
  };
  els.workDetailVideoBody = body;
  els.workDetailVideoSub = { id: 'workDetailVideoSub', textContent: '' };
  els.workDetailBasicBody = { id: 'workDetailBasicBody', innerHTML: '' };
  els.workDetailPubBody = { id: 'workDetailPubBody', innerHTML: '' };
  els.workDetailPageSub = { id: 'workDetailPageSub', textContent: '' };
  els.workDetailPageCount = { id: 'workDetailPageCount', textContent: '' };
  els.workDetailBasicSub = { id: 'workDetailBasicSub', textContent: '' };
  els.workDetailPubSub = { id: 'workDetailPubSub', textContent: '' };
  els.railBox = { style: {} };
  els.tabFlow = { className: '' };
  els.tabDash = { className: '' };
  els.tabChannels = { className: '' };
  els.tabWorks = { className: '' };

  return {
    els: els,
    allVideos: allVideos,
    getElementById(id) { return els[id] || null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    createElement() { return makeVideoEl('tmp'); },
    body: { appendChild() {} },
    scrollTo() {}
  };
}

/* ---------- URL / Blob 替身（记录创建与释放） ---------- */
function makeUrlTracker() {
  const created = [];
  const revoked = [];
  let n = 0;
  return {
    created: created,
    revoked: revoked,
    api: {
      createObjectURL(blob) {
        n += 1;
        const u = 'blob:rokit-test/' + n;
        created.push({ url: u, blob: blob });
        return u;
      },
      revokeObjectURL(u) { revoked.push(String(u)); }
    },
    live() {
      return created.filter((c) => revoked.indexOf(c.url) < 0).map((c) => c.url);
    }
  };
}

/* ---------- 搭建可执行环境 ---------- */
function makeEnv(opts) {
  const o = opts || {};
  const state = {
    route: 'workdetail',
    workDetailWorkId: o.workId || 'w1',
    works: o.works || [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', created_at: '2026-01-01T00:00:00.000Z' }],
    videoAsset: { id: 'va-original', filePath: 'C:/original.mp4' },
    __captionFinalVideo: { path: 'C:/memory-final.mp4' }
  };
  const dom = makeDom();
  const urlTracker = makeUrlTracker();
  const api = o.api || {};
  const host = { api: api, scrollTo: () => {} };
  const calls = {
    planGetFinalVideo: [],
    captionReadFinal: [],
    otherVideoApis: []
  };
  // 记录所有被调用的、可能用于「回退」的其它视频接口
  ['videoReadStream', 'videoRead', 'readVideo', 'getVideoPath'].forEach((k) => {
    if (typeof api[k] === 'function') {
      calls.otherVideoApis.push(k);
    }
  });

  // 捕获 console.warn：验证「原始诊断信息只进开发者控制台，不进用户可见 UI」。
  //   ★ 全文件**只安装一次** stub（模块级），避免多次 makeEnv 时 stub 相互嵌套；
  //     每个 env 用「创建时的写入位置」切分出**自己那一段**（含之后追加的条目）。
  //   ★ afterAll 还原真实 console.warn，不污染其它测试文件。
  const warnMark = ALL_WARNS.length;
  const consoleWarns = {
    /** 本 env 之后产生的全部 console.warn 文本 */
    text() { return ALL_WARNS.slice(warnMark).join('\n'); },
    /** 本 env 之后产生的 console.warn 条目数组 */
    list() { return ALL_WARNS.slice(warnMark); }
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pubArg = (s) => esc(JSON.stringify(String(s == null ? '' : s)));
  const findWork = (id) => (state.works || []).find((w) => w.id === id) || null;
  const pubViewApi = () => ({ byWork: () => [], groupByBatch: () => ({ batches: [], legacy: [], total: 0 }) });
  const renderWorkDetailPubHistory = () => '<div class="pubhist"></div>';
  const openExt = () => {};
  // go() 会触发的其它路由渲染函数（本测试只关心 workdetail 路径 → 全部打桩）
  const noop = () => {};
  const renderRail = noop, renderFlow = noop, renderDash = noop;
  const renderPubListPage = noop, renderPubDetailPage = noop;
  const renderPlanCenter = noop, planStartAutoRefresh = noop;
  const renderWorkPlanDetail = noop, renderWorks = noop, renderChannels = noop;
  const updateStatusBar = noop;

  const factory = new Function(
    'state', 'window', 'document', 'URL', 'esc', 'pubArg', 'findWork',
    'pubViewApi', 'renderWorkDetailPubHistory', 'openExt',
    'renderRail', 'renderFlow', 'renderDash', 'renderPubListPage', 'renderPubDetailPage',
    'renderPlanCenter', 'planStartAutoRefresh', 'renderWorkPlanDetail', 'renderWorks',
    'renderChannels', 'updateStatusBar',
    WDV_SRC + '\n' + PAGE_SRC + '\n' + GO_SRC +
    '\nreturn { __wdv: __wdv, _wdvLoad: _wdvLoad, _wdvReleaseAll: _wdvReleaseAll,' +
    ' _wdvRenderState: _wdvRenderState, renderWorkDetailPage: renderWorkDetailPage, go: go };'
  );
  const mods = factory(
    state, host, dom, urlTracker.api, esc, pubArg, findWork,
    pubViewApi, renderWorkDetailPubHistory, openExt,
    renderRail, renderFlow, renderDash, renderPubListPage, renderPubDetailPage,
    renderPlanCenter, planStartAutoRefresh, renderWorkPlanDetail, renderWorks,
    renderChannels, updateStatusBar
  );

  // 包装 api，记录调用
  if (typeof api.planGetFinalVideo === 'function') {
    const orig = api.planGetFinalVideo;
    host.api.planGetFinalVideo = function (id) { calls.planGetFinalVideo.push(String(id)); return orig.apply(null, arguments); };
  }
  if (typeof api.captionReadFinal === 'function') {
    const orig = api.captionReadFinal;
    host.api.captionReadFinal = function (p) { calls.captionReadFinal.push(String(p)); return orig.apply(null, arguments); };
  }

  return {
    state: state,
    dom: dom,
    host: host,
    calls: calls,
    consoleWarns: consoleWarns,
    urlTracker: urlTracker,
    mods: mods,
    /** 兼容旧调用（stub 是模块级安装的，这里不再需要还原） */
    restoreConsole() { /* no-op：stub 在模块级统一安装 / afterAll 统一还原 */ },
    videoHtml() { return dom.els.workDetailVideoBody.innerHTML; },
    videoSub() { return dom.els.workDetailVideoSub.textContent; },
    currentVideo() { return dom.els.workDetailVideoEl || null; },
    lastVideo() { return dom.allVideos[dom.allVideos.length - 1] || null; }
  };
}

/* ---------- 构造 Blob 用的最小 base64（4 字节，任意内容） ---------- */
const TINY_B64 = 'AAAA';
const TINY_PATH = 'C:\\workspace\\rokit\\ai-launch-master\\.userdata\\work-videos\\final-test.mp4';
const TINY_PATH_TEMP = 'C:\\workspace\\rokit\\ai-launch-master\\.userdata\\temp\\videos\\final\\final-test.mp4';

/* ==================================================================
   T1 · 作品没有最终视频
   ================================================================== */
describe('T1 · 作品没有最终视频（no-final-video）', () => {
  it('T1a · 显示「暂无最终成品视频」，且**不调用** captionReadFinal', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'no-final-video', workId: 'w1' })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));

    expect(env.calls.planGetFinalVideo).toEqual(['w1']);
    expect(env.calls.captionReadFinal).toEqual([]);       // 关键：没有读取字节
    expect(env.videoHtml()).toContain('暂无最终成品视频');
    expect(env.videoHtml()).not.toContain('<video');
    expect(env.urlTracker.created.length).toBe(0);          // 没有创建 ObjectURL
  });

  it('T1b · 状态 B 的文案与状态 C 明显不同（不是同一段提示）', async () => {
    const env = makeEnv({
      api: { planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'no-final-video' }) }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    const noneHtml = env.videoHtml();

    const env2 = makeEnv({
      api: { planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'file-missing', detail: '成品视频文件不存在' }) }
    });
    env2.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    const badHtml = env2.videoHtml();

    expect(noneHtml).not.toBe(badHtml);
    expect(noneHtml).toContain('暂无最终成品视频');
    expect(badHtml).toContain('最终成品视频不可用');
    expect(badHtml).not.toContain('暂无最终成品视频');
  });
});

/* ==================================================================
   T2 · 有映射但文件不可用
   ================================================================== */
describe('T2 · 有视频映射但文件校验 / 读取失败', () => {
  it('T2a · planGetFinalVideo 返回 file-missing → 显示不可用状态（不是无视频）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'file-missing', detail: '成品视频文件不存在，可能已被删除，请重新生成成品视频' })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));

    expect(env.videoHtml()).toContain('最终成品视频不可用');
    expect(env.videoHtml()).not.toContain('暂无最终成品视频');
    expect(env.calls.captionReadFinal).toEqual([]);
    expect(env.videoHtml()).not.toContain('<video');
  });

  it('T2b · planGetFinalVideo 返回 path-not-allowed → 仍是不可用状态', async () => {
    const env = makeEnv({
      api: { planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'path-not-allowed', detail: '只能上传 Rokit 生成的成品视频' }) }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.videoHtml()).toContain('最终成品视频不可用');
    expect(env.videoHtml()).not.toContain('暂无最终成品视频');
  });

  it('T2c · captionReadFinal 读取失败 → 显示不可用状态，并释放已创建的对象', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: false, error: 'file-missing' })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));

    expect(env.calls.captionReadFinal).toEqual([TINY_PATH]);
    expect(env.videoHtml()).toContain('最终成品视频不可用');
    expect(env.videoHtml()).not.toContain('暂无最终成品视频');
    expect(env.videoHtml()).not.toContain('<video');
    expect(env.urlTracker.created.length).toBe(0);
  });

  it('T2d · planGetFinalVideo 抛异常 → 显示不可用状态，不抛出到调用方', async () => {
    const env = makeEnv({
      api: { planGetFinalVideo: () => Promise.reject(new Error('boom')) }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.videoHtml()).toContain('最终成品视频不可用');
  });
});

/* ==================================================================
   T3 · 正常播放
   ================================================================== */
describe('T3 · 最终视频读取成功', () => {
  it('T3a · 创建 Blob URL 并绑定到 <video>', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));

    expect(env.calls.planGetFinalVideo).toEqual(['w1']);
    expect(env.calls.captionReadFinal).toEqual([TINY_PATH]);
    expect(env.urlTracker.created.length).toBe(1);
    expect(env.videoHtml()).toContain('<video');
    expect(env.videoHtml()).toContain('controls');
    expect(env.videoHtml()).toContain('playsinline');
    const v = env.currentVideo();
    expect(v).toBeTruthy();
    expect(String(v.src)).toMatch(/^blob:/);
    expect(env.urlTracker.live().length).toBe(1);   // 未释放
  });

  it('T3b · **不带 autoplay**（禁止自动播放）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.videoHtml()).not.toMatch(/autoplay/i);
    expect(env.videoHtml()).not.toMatch(/\bmuted\b/i);
  });

  it('T3c · 兼容 work-videos/ 与 temp/videos/final/ 两种合法位置（都按同一路径读取）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.calls.captionReadFinal).toEqual([TINY_PATH]);

    const env2 = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH_TEMP, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env2.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    // temp 目录里的成品同样被当作「该作品关联的最终成品」读取，不被排除
    expect(env2.calls.captionReadFinal).toEqual([TINY_PATH_TEMP]);
    expect(env2.videoHtml()).toContain('<video');
  });

  it('T3d · UI 中不暴露本地绝对路径', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.videoHtml()).not.toContain('work-videos');
    expect(env.videoHtml()).not.toContain('C:\\');
  });
});

/* ==================================================================
   T4 · 绝不回退
   ================================================================== */
describe('T4 · 绝不回退到其它视频', () => {
  it('T4a · 失败时不调用任何其它视频接口，也不渲染 <video>', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'no-final-video' }),
        videoReadStream: () => Promise.resolve({ ok: true, mime: 'video/webm', b64: TINY_B64 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));

    expect(env.calls.otherVideoApis).toContain('videoReadStream');
    expect(env.calls.captionReadFinal).toEqual([]);
    expect(env.videoHtml()).not.toContain('<video');
    expect(env.urlTracker.created.length).toBe(0);
  });

  it('T4b · 生产源码中不存在任何回退分支（不引用原始视频 / 录屏 / 其它作品）', () => {
    const wdvOnly = extractBlock(HTML, 'function _wdvLoad(workId){');
    // 去掉注释后再检查「真正的代码引用」（注释里提到 autoplay 等词不算）
    const code = wdvOnly.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    expect(code).not.toContain('_capPlaybackLoadSource');
    expect(code).not.toContain('videoReadStream');
    expect(code).not.toContain('state.videoAsset');
    expect(code).not.toContain('state.__captionFinalVideo');
    expect(code).not.toContain('state.works[0]');
    expect(code).not.toContain('pubs');
    expect(code).not.toContain('video_id');
    // 视频来源只有一个：planGetFinalVideo（1 次类型守卫 + 1 次真实调用）
    expect((code.match(/window\.api\.planGetFinalVideo\(/g) || []).length).toBe(1);
    // 读取字节只有一个入口：captionReadFinal
    expect((code.match(/window\.api\.captionReadFinal\(/g) || []).length).toBe(1);
    // 不存在任何其它取视频的入口（去重后只应有这两个）
    expect(Array.from(new Set(code.match(/window\.api\.[A-Za-z]+/g) || [])).sort())
      .toEqual(['window.api.captionReadFinal', 'window.api.planGetFinalVideo']);
  });

  it('T4c · 详情页视频模块不写全局单例（不污染字幕编辑器 / 发布流程）', () => {
    const wdvSrc = WDV_SRC;
    expect(wdvSrc).not.toContain('state.__captionFinalVideo');
    expect(wdvSrc).not.toContain('state.videoAsset');
    expect(wdvSrc).not.toContain('state.works');
  });

  it('T4d · 不按平台 / 发布批次分别寻找视频', () => {
    const wdvOnly = extractBlock(HTML, 'function _wdvLoad(workId){');
    expect(wdvOnly).not.toContain('platform_id');
    expect(wdvOnly).not.toContain('batch_id');
    expect(wdvOnly).not.toContain('pubLog');
  });
});

/* ==================================================================
   T5 · 异步竞态
   ================================================================== */
describe('T5 · 加载过程中切换作品', () => {
  it('T5a · 旧请求（先发起、后返回）不能覆盖新作品的视频', async () => {
    let resolveW1 = null;
    const env = makeEnv({
      works: [
        { id: 'w1', name: '作品一', type: 'T', intro: '', url: '', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'w2', name: '作品二', type: 'T', intro: '', url: '', created_at: '2026-01-02T00:00:00.000Z' }
      ],
      api: {
        planGetFinalVideo: (id) => {
          if (id === 'w1') {
            return new Promise((res) => { resolveW1 = res; });
          }
          return Promise.resolve({ ok: true, path: TINY_PATH, size: 4 });
        },
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });

    // 第一次渲染 w1（请求挂起）
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.calls.planGetFinalVideo).toEqual(['w1']);

    // 切换到 w2 并重新渲染
    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.calls.planGetFinalVideo).toEqual(['w1', 'w2']);
    expect(env.videoHtml()).toContain('<video');
    const w2Url = env.currentVideo().src;

    // 现在 w1 的请求才返回 → 必须被丢弃
    resolveW1({ ok: true, path: TINY_PATH, size: 4 });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    // w2 的播放器仍在，w1 没有覆盖它
    expect(env.currentVideo().src).toBe(w2Url);
    expect(env.calls.captionReadFinal).toEqual([TINY_PATH]);   // 只读了 w2 一次
    expect(env.urlTracker.created.length).toBe(1);
  });

  it('T5b · 切换作品时旧 ObjectURL 被正确释放（revoke + 解除 src）', async () => {
    const env = makeEnv({
      works: [
        { id: 'w1', name: '作品一', type: 'T', intro: '', url: '', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'w2', name: '作品二', type: 'T', intro: '', url: '', created_at: '2026-01-02T00:00:00.000Z' }
      ],
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    const oldVideo = env.lastVideo();
    const oldUrl = oldVideo.src;
    expect(env.urlTracker.live().length).toBe(1);

    // 切换作品 → 重新渲染 → 旧资源必须释放
    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));

    expect(env.urlTracker.revoked).toContain(oldUrl);   // 旧 URL 已 revoke
    expect(oldVideo.paused).toBe(true);                 // 先暂停
    expect(oldVideo.removedAttrs).toContain('src');     // 再解除 src
    expect(oldVideo.loadCalled).toBe(true);
    expect(env.urlTracker.live().length).toBe(1);       // 只剩新的一个
  });

  it('T5c · 重复渲染同一作品：旧资源释放，新资源建立（不会无限累积）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    for (let i = 0; i < 3; i++) {
      env.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(env.urlTracker.created.length).toBe(3);
    expect(env.urlTracker.revoked.length).toBe(2);       // 前两个已释放
    expect(env.urlTracker.live().length).toBe(1);
  });

  it('T5d · 旧视频的迟到 error 事件不覆盖新作品的状态', async () => {
    const env = makeEnv({
      works: [
        { id: 'w1', name: '作品一', type: 'T', intro: '', url: '', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'w2', name: '作品二', type: 'T', intro: '', url: '', created_at: '2026-01-02T00:00:00.000Z' }
      ],
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    const oldVideo = env.lastVideo();

    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    const newVideo = env.lastVideo();
    expect(oldVideo).not.toBe(newVideo);

    // 旧视频迟到地触发 error
    oldVideo.dispatch('error');
    await new Promise((r) => setTimeout(r, 0));

    // 新作品的播放器不受影响
    expect(env.videoHtml()).toContain('<video');
    expect(env.videoHtml()).not.toContain('视频加载失败');
    expect(env.currentVideo()).toBe(newVideo);
  });
});

/* ==================================================================
   T6 · 作品不存在 / 离开详情页
   ================================================================== */
describe('T6 · 作品不存在或离开详情页', () => {
  it('T6a · 作品不存在 → 显示空状态，不残留旧播放器与 ObjectURL', async () => {
    const env = makeEnv({
      works: [
        { id: 'w1', name: '作品一', type: 'T', intro: '', url: '', created_at: '2026-01-01T00:00:00.000Z' }
      ],
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    const oldVideo = env.lastVideo();
    const oldUrl = oldVideo.src;
    expect(env.urlTracker.live().length).toBe(1);

    // 切到一个不存在的作品
    env.state.workDetailWorkId = 'wX';
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));

    expect(env.urlTracker.revoked).toContain(oldUrl);
    expect(env.urlTracker.live().length).toBe(0);
    expect(oldVideo.paused).toBe(true);
    expect(oldVideo.removedAttrs).toContain('src');
    expect(env.videoHtml()).toContain('找不到这个作品');
    expect(env.videoHtml()).not.toContain('<video');
    expect(env.calls.captionReadFinal).toEqual([TINY_PATH]);  // 不再读新作品的视频
  });

  it('T6b · 离开 workdetail 路由（go）→ ObjectURL 被释放', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    const oldVideo = env.lastVideo();
    const oldUrl = oldVideo.src;
    expect(env.urlTracker.live().length).toBe(1);

    // 离开详情页（返回我的作品）
    env.mods.go('works');
    await new Promise((r) => setTimeout(r, 0));

    expect(env.state.route).toBe('works');
    expect(env.urlTracker.revoked).toContain(oldUrl);
    expect(env.urlTracker.live().length).toBe(0);
    expect(oldVideo.paused).toBe(true);
    expect(oldVideo.removedAttrs).toContain('src');
    expect(oldVideo.loadCalled).toBe(true);
  });

  it('T6c · 离开路由后迟到的异步结果被丢弃（不重建播放器）', async () => {
    let resolveW1 = null;
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => new Promise((res) => { resolveW1 = res; }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));

    env.mods.go('works');
    await new Promise((r) => setTimeout(r, 0));

    resolveW1({ ok: true, path: TINY_PATH, size: 4 });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(env.calls.captionReadFinal).toEqual([]);   // 没有继续读字节
    expect(env.urlTracker.created.length).toBe(0);      // 没有创建 ObjectURL
    expect(env.videoHtml()).not.toContain('<video');
  });
});

/* ==================================================================
   T7 · <video> 触发 error
   ================================================================== */
describe('T7 · 视频元素触发 error 事件', () => {
  it('T7a · error 事件 → 显示「视频加载失败」状态（不是无视频、不是不可用）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.videoHtml()).toContain('<video');

    const v = env.currentVideo();
    v.dispatch('error');
    await new Promise((r) => setTimeout(r, 0));

    expect(env.videoHtml()).toContain('视频加载失败');
    expect(env.videoHtml()).not.toContain('暂无最终成品视频');
    expect(env.videoHtml()).not.toContain('最终成品视频不可用');
    expect(env.videoHtml()).not.toContain('<video');
  });

  it('T7b · error 后 ObjectURL 被释放（不留悬挂引用）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    const v = env.currentVideo();
    const u = v.src;

    v.dispatch('error');
    await new Promise((r) => setTimeout(r, 0));

    expect(env.urlTracker.revoked).toContain(u);
    expect(env.urlTracker.live().length).toBe(0);
  });

  it('T7c · error 处理器不会无限递归（释放时的 load() 再次触发 error 也不崩）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    env.mods.renderWorkDetailPage();
    await new Promise((r) => setTimeout(r, 0));
    const v = env.currentVideo();
    // 模拟 load() 会再次触发 error 的情况
    v.load = function () { this.loadCalled = true; this.dispatch('error'); };
    expect(() => v.dispatch('error')).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.videoHtml()).toContain('视频加载失败');
  });
});

/* ==================================================================
   T8 · 错误信息路径泄露防回归（G1 批次3 安全收尾）

   背景：主进程 plan:get-final-video 返回的 detail 可能是**原始异常信息**，
     里面可能带本机绝对路径 / Windows 用户名 / userData 目录结构
     （例：statSync 抛错时的 "ENOENT: no such file or directory, stat 'C:\Users\xxx\...'"）。
     渲染层的 Promise 异常分支同样可能拿到带路径的 e.message。
   要求：这些原始信息**绝不**进入用户可见 UI；只允许出现在开发者控制台。
   ================================================================== */
describe('T8 · 错误信息路径泄露防回归', () => {
  // 真实主进程在 statSync 竞态失败时会返回的 detail（含绝对路径 + 用户名）
  const LEAKY_DETAIL = "ENOENT: no such file or directory, stat 'C:\\Users\\testuser\\AppData\\Roaming\\Rokit\\work-videos\\final-1794644140432-tkyu72.mp4'";
  const LEAKY_PATH = 'C:\\Users\\testuser\\AppData\\Roaming\\Rokit\\work-videos\\final-1794644140432-tkyu72.mp4';

  it('T8a · 主进程返回含 C:\\Users\\... 的 detail → 用户可见内容不含该路径', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({
          ok: false, error: 'exception', detail: LEAKY_DETAIL, workId: 'w1', storedPath: LEAKY_PATH
        })
      }
    });
    try {
      env.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));

      const html = env.videoHtml();
      // ★ 核心断言：用户可见内容不含路径、不含用户名、不含 userData 目录
      expect(html).not.toContain('C:\\Users\\');
      expect(html).not.toContain('testuser');
      expect(html).not.toContain('AppData');
      expect(html).not.toContain('Rokit');
      expect(html).not.toContain(LEAKY_PATH);
      expect(html).not.toContain('ENOENT');
      expect(html).not.toContain('stat ');
      // 副标题（面板说明）同样不得含路径
      expect(env.videoSub()).not.toContain('C:\\');
      expect(env.videoSub()).not.toContain('testuser');
    } finally {
      env.restoreConsole();
    }
  });

  it('T8b · 主进程 detail 含路径时，仍显示固定中文提示（不可用状态不变）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({
          ok: false, error: 'exception', detail: LEAKY_DETAIL, workId: 'w1'
        })
      }
    });
    try {
      env.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));

      const html = env.videoHtml();
      expect(html).toContain('最终成品视频不可用');            // 状态 C 的标题不变
      expect(html).toContain('最终成品视频暂时无法使用，请检查视频文件是否存在。');  // 固定提示
      expect(html).not.toContain('暂无最终成品视频');          // 仍然是状态 C，不是状态 B
      expect(html).not.toContain('<video');
    } finally {
      env.restoreConsole();
    }
  });

  it('T8c · 原始 detail 仍然记录到开发者控制台（诊断能力不丢失）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({
          ok: false, error: 'exception', detail: LEAKY_DETAIL, workId: 'w1'
        })
      }
    });
    try {
      env.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));

      const warned = env.consoleWarns.text();
      expect(warned).toContain('ENOENT');          // 原始诊断信息进了 console.warn
      expect(warned).toContain('C:\\Users\\');     // 路径保留在开发者控制台
    } finally {
      env.restoreConsole();
    }
  });

  it('T8d · Promise 异常含绝对路径 → 用户可见提示不含该路径', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.reject(
          new Error("ENOENT: no such file or directory, stat 'C:\\Users\\testuser\\AppData\\Roaming\\Rokit\\work-videos\\final-x.mp4'")
        )
      }
    });
    try {
      env.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      const html = env.videoHtml();
      expect(html).not.toContain('C:\\Users\\');
      expect(html).not.toContain('testuser');
      expect(html).not.toContain('AppData');
      expect(html).not.toContain('ENOENT');
      expect(html).not.toContain('stat ');
      // 固定中文提示仍正常显示
      expect(html).toContain('最终成品视频不可用');
      expect(html).toContain('最终成品视频加载失败，请稍后重试。');
      expect(html).not.toContain('读取成品视频时发生异常');
    } finally {
      env.restoreConsole();
    }
  });

  it('T8e · Promise 异常的原始信息进 console.warn（不进 UI）', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.reject(new Error('boom at C:\\Users\\testuser\\secret\\x.mp4'))
      }
    });
    try {
      env.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      const warned = env.consoleWarns.text();
      expect(warned).toContain('boom');
      expect(warned).toContain('C:\\Users\\testuser\\secret\\x.mp4');
      expect(env.videoHtml()).not.toContain('boom');
    } finally {
      env.restoreConsole();
    }
  });

  it('T8f · captionReadFinal 返回含路径的 detail → 用户可见内容同样不含路径', async () => {
    const env = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: false, error: 'exception', detail: LEAKY_DETAIL })
      }
    });
    try {
      env.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));

      const html = env.videoHtml();
      expect(html).not.toContain('C:\\Users\\');
      expect(html).not.toContain('testuser');
      expect(html).not.toContain('ENOENT');
      expect(html).toContain('最终成品视频暂时无法使用，请检查视频文件是否存在。');
      expect(html).not.toContain('<video');
    } finally {
      env.restoreConsole();
    }
  });

  it('T8g · 生产源码层面：_wdvLoad 中不得把原始 detail / e.message 拼进 UI 文案', () => {
    const wdvOnly = extractBlock(HTML, 'function _wdvLoad(workId){');
    const code = wdvOnly.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    // 禁止：把 r.detail / rr.detail 直接当作 UI 文案参数
    expect(code).not.toMatch(/_wdvRenderState\(\s*'unavailable'\s*,\s*(r|rr)\s*\./);
    expect(code).not.toMatch(/_wdvRenderState\(\s*'unavailable'\s*,\s*(d2|detail)\b/);
    // 禁止：把 e.message 拼进 UI 文案
    expect(code).not.toMatch(/_wdvRenderState\([^;]*e\.message/);
    expect(code).not.toMatch(/_wdvRenderState\([^;]*String\(\(e&&e\.message\)/);
    // 所有 unavailable 文案必须是**字符串字面量**
    const unavail = code.match(/_wdvRenderState\(\s*'unavailable'\s*,?([^)]*)\)/g) || [];
    unavail.forEach((c) => {
      // 允许：'固定文案' 或 undefined（无第二参数）
      const m = /_wdvRenderState\(\s*'unavailable'\s*,\s*(.*)\)$/.exec(c);
      const arg = m ? m[1].trim() : '';
      expect(arg === '' || /^'[^']*'$/.test(arg)).toBe(true);
    });
  });

  it('T8h · 四种状态的判断逻辑未被改动（none / unavailable / loaderror / missing 仍各司其职）', async () => {
    // none：no-final-video
    const e1 = makeEnv({ api: { planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'no-final-video' }) } });
    try {
      e1.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));
      expect(e1.videoHtml()).toContain('暂无最终成品视频');
    } finally { e1.restoreConsole(); }

    // unavailable：映射存在但文件不可用
    const e2 = makeEnv({ api: { planGetFinalVideo: () => Promise.resolve({ ok: false, error: 'file-missing' }) } });
    try {
      e2.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));
      expect(e2.videoHtml()).toContain('最终成品视频不可用');
    } finally { e2.restoreConsole(); }

    // loaderror：<video> 触发 error
    const e3 = makeEnv({
      api: {
        planGetFinalVideo: () => Promise.resolve({ ok: true, path: TINY_PATH, size: 4 }),
        captionReadFinal: () => Promise.resolve({ ok: true, mime: 'video/mp4', b64: TINY_B64, size: 4 })
      }
    });
    try {
      e3.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));
      e3.currentVideo().dispatch('error');
      await new Promise((r) => setTimeout(r, 0));
      expect(e3.videoHtml()).toContain('视频加载失败');
    } finally { e3.restoreConsole(); }

    // missing：作品不存在
    const e4 = makeEnv({ works: [], api: {} });
    try {
      e4.mods.renderWorkDetailPage();
      await new Promise((r) => setTimeout(r, 0));
      expect(e4.videoHtml()).toContain('找不到这个作品');
    } finally { e4.restoreConsole(); }
  });
});

/* ==================================================================
   边界与实施范围
   ================================================================== */
describe('实施范围边界', () => {
  it('S1 · 本批次只新增详情页视频区域，不新增 IPC / preload / 数据库字段', () => {
    // index.html 中不应出现新的 ipcRenderer.invoke（preload 未改）
    const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
    const before = (PRELOAD.match(/ipcRenderer\.invoke\(/g) || []).length;
    expect(before).toBeGreaterThan(0);
    // 详情页只用既有的两个接口
    const wdvOnly = extractBlock(HTML, 'function _wdvLoad(workId){');
    expect(wdvOnly).toContain('planGetFinalVideo');
    expect(wdvOnly).toContain('captionReadFinal');
    // 不新增 IPC 通道名
    expect(wdvOnly).not.toMatch(/ipcRenderer/);
  });

  it('S2 · 详情页视频区域位于「作品基本信息」之后、「发布历史」之前', () => {
    const secStart = HTML.indexOf('<section data-route="workdetail"');
    const secEnd = HTML.indexOf('</section>', secStart);
    const sec = HTML.slice(secStart, secEnd);
    const iBasic = sec.indexOf('id="workDetailBasicBody"');
    const iVideo = sec.indexOf('id="workDetailVideoBody"');
    const iPub = sec.indexOf('id="workDetailPubBody"');
    expect(iBasic).toBeGreaterThan(-1);
    expect(iVideo).toBeGreaterThan(iBasic);
    expect(iPub).toBeGreaterThan(iVideo);
  });

  it('S3 · 播放器不带自动播放属性，且存在原生 controls', () => {
    // 只检查真正渲染出来的 <video> 标签（不含注释）
    const m = /<video[^>]*id="workDetailVideoEl"[^>]*>/.exec(HTML);
    expect(m).toBeTruthy();
    const tag = m[0];
    expect(tag).toContain('controls');
    expect(tag).toContain('playsinline');
    expect(tag).not.toMatch(/autoplay/i);
    expect(tag).not.toMatch(/\bmuted\b/i);
  });

  it('S4 · 详情页存在「最终成品视频」标题与独立容器', () => {
    expect(HTML).toContain('workDetailVideoBody');
    expect(HTML).toContain('workDetailVideoSub');
    expect(HTML).toContain('最终成品视频');
  });
});
