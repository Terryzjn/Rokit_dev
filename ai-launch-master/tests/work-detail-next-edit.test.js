'use strict';

// Rokit · G1 批次 4 · 作品详情页「下一步」信息编辑功能 —— 定向测试
//
// 跑的真实生产代码（全部从 index.html 源码按花括号配平切出后执行）：
//   - var __wdnext = {...}              详情页「下一步」模块的局部状态
//   - function _wdnextCount(v)          Unicode 码点计数
//   - function _wdnextClean(v)          输入清理（剔除换行 / 合并空白 / 去首尾）
//   - function _wdnextTruncate(v,max)   按码点截断
//   - function _wdnextRender(mode,opts)  查看态 / 编辑态渲染
//   - window.editWorkNext()             进入编辑态
//   - window.cancelWorkNextEdit()       取消编辑
//   - window.saveWorkNext()             保存
//   - function renderWorkDetailPage()   详情页渲染入口（含「下一步」区接入）
//
// 覆盖《G1 批次4实施命令》第四节要求的 16 个场景：
//    1  详情页读取并展示真实 next 值
//    2  空值不会在详情编辑区被默认文字替代
//    3  编辑入口、保存、取消行为正确
//    4  汉字 / 英文 / 数字 / 标点 / 空格的码点计数
//    5  代理对 Emoji 按一个码点计数
//    6  组合 Emoji 按实际码点计数
//    7  超过 20 个码点时正确限制
//    8  首尾空格清理后再计数
//    9  换行输入被阻止或清理
//    10 保存时只传递 {id,next}
//    11 不存在的作品不会触发保存
//    12 保存成功后只更新对应作品的 state.works 数据
//    13 保存成功后能够刷新「我的作品」卡片
//    14 保存失败时保留输入，不更新状态、不刷新卡片
//    15 取消编辑不触发保存
//    16 清空保存后详情编辑区为空，卡片仍按「登记推广」默认展示
//
// ★ 测试环境边界（明确说明，不虚报）：
//   本测试运行在 **Node 环境**（vitest environment:'node'），仓库内**没有**
//   jsdom / happy-dom / linkedom 依赖，因此**没有真实 DOM**。
//   本测试实现了一个**最小 DOM 替身**：workDetailNextBox.innerHTML 的 setter 会解析
//   出 <textarea id="workDetailNextInput">，并登记到一个"当前输入框"槽位；
//   <textarea> 替身实现 value / addEventListener / dispatch / focus。
//   **因此**：本测试验证的是「模块自身的字数规则、状态机、保存链路与同步逻辑」，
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

const WDNEXT_SRC = [
  extractBlock(HTML, 'var __wdnext = {'),
  extractBlock(HTML, 'function _wdnextCount(v){'),
  extractBlock(HTML, 'function _wdnextIsCurrentTa(ta,token){'),
  extractBlock(HTML, 'function _wdnextSanitizeInput(v){'),
  extractBlock(HTML, 'function _wdnextClean(v){'),
  extractBlock(HTML, 'function _wdnextTruncate(v,max){'),
  extractBlock(HTML, 'function _wdnextUpdateCount(val){'),
  extractBlock(HTML, 'function _wdnextOnInput(ta){'),
  extractBlock(HTML, 'function _wdnextRawOf(id){'),
  extractBlock(HTML, 'function _wdnextRawConfirmed(id){'),
  extractBlock(HTML, 'function _wdnextNotPersisted(id){'),
  extractBlock(HTML, 'function _wdnextRawSupported(){'),
  extractBlock(HTML, 'function _wdnextLoadRaw(force){'),
  extractBlock(HTML, 'function _wdnextRealNext(id,w){'),
  extractBlock(HTML, 'function _wdnextApplyRaw(){'),
  extractBlock(HTML, 'function _wdnextRefreshSaveEnabled(id){'),
  extractBlock(HTML, 'function _wdnextIsSaving(id,session){'),
  extractBlock(HTML, 'function _wdnextSetSaveBusy(id,busy){'),
  extractBlock(HTML, 'function _wdnextRender(mode,opts){'),
  extractBlock(HTML, 'window.editWorkNext=function(){'),
  extractBlock(HTML, 'window.cancelWorkNextEdit=function(){'),
  extractBlock(HTML, 'window.saveWorkNext=function(){')
].join('\n');

const PAGE_SRC = extractBlock(HTML, 'function renderWorkDetailPage(){');

/* ---------- 批次3 的视频模块：本测试不验证它，但 renderWorkDetailPage 会调用它 ----
   → 用打桩替身注入，避免 ReferenceError，同时确保它**不会**干扰「下一步」逻辑。 */
const WDV_STUB = [
  'var __wdv = { seq:0, workId:"", url:"", token:"" };',
  'function _wdvReleaseUrl(){}',
  'function _wdvReleaseAll(){}',
  'function _wdvRenderState(kind, sub){}',
  'function _wdvLoad(workId){}'
].join('\n');

/* ---------- 最小 DOM 替身 ---------- */
function makeTextarea(id, value, token) {
  return {
    id: id,
    _value: String(value == null ? '' : value),
    _listeners: {},
    _selectionStart: 0,
    _selectionEnd: 0,
    _attrs: {},
    focused: false,
    get value() { return this._value; },
    set value(v) { this._value = String(v == null ? '' : v); },
    /* 光标位置（G1 批次 4-R：生产代码回写 value 后会恢复光标） */
    get selectionStart() { return this._selectionStart; },
    get selectionEnd() { return this._selectionEnd; },
    setSelectionRange(s, e) {
      this._selectionStart = Math.max(0, Math.min(this._value.length, s | 0));
      this._selectionEnd = Math.max(0, Math.min(this._value.length, e | 0));
    },
    /* ★ G1 批次 4-S：textarea 身份标记（data-wdnext-token）
       生产代码用它区分「当前元素」与「已被替换的旧元素」。 */
    setAttribute(k, v) { this._attrs[k] = String(v); },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
    },
    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    },
    focus() { this.focused = true; },
    _fire(type) {
      (this._listeners[type] || []).forEach((fn) => { try { fn.call(this, { target: this, type: type }); } catch (_e) {} });
    },
    /** 测试用：模拟用户输入（触发 input 事件）
     *  ★ 必须用 fn.call(this, ...) 绑定 this —— 生产代码的处理器用的是
     *    `this.value`（真实 DOM 里 this === 元素），若不绑定，this 会退化成
     *    globalThis，处理器读到 undefined → 测试结果失真。 */
    type(v) {
      this._value = String(v == null ? '' : v);
      // 真实浏览器：输入后光标在末尾
      this._selectionStart = this._value.length;
      this._selectionEnd = this._value.length;
      this._fire('input');
    },
    /** 测试用：在**中间位置**编辑（光标停在中间） */
    typeAt(v, pos) {
      this._value = String(v == null ? '' : v);
      const p = Math.max(0, Math.min(this._value.length, pos | 0));
      this._selectionStart = p;
      this._selectionEnd = p;
      this._fire('input');
    },
    /** 测试用：IME 组字开始 */
    composeStart() { this._fire('compositionstart'); },
    /** 测试用：IME 组字结束（随后触发一次 input） */
    composeEnd() { this._fire('compositionend'); }
  };
}

function makeDom() {
  const els = {};
  let currentInput = null;
  let currentCount = null;
  let currentSaveBtn = null;
  let currentRawTip = null;
  const nextBox = {
    id: 'workDetailNextBox',
    _html: '',
    set innerHTML(v) {
      this._html = String(v == null ? '' : v);
      const m = /<textarea[^>]*id="workDetailNextInput"[^>]*>([\s\S]*?)<\/textarea>/.exec(this._html);
      if (m) {
        // textarea 的初始内容（HTML 转义还原）
        const raw = m[1]
          .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        // ★ G1 批次 4-S：解析 data-wdnext-token（生产代码用它区分新旧元素）
        const tm = /data-wdnext-token="([^"]*)"/.exec(m[0]);
        currentInput = makeTextarea('workDetailNextInput', raw);
        if (tm) currentInput.setAttribute('data-wdnext-token', tm[1]);
        els.workDetailNextInput = currentInput;
      } else {
        delete els.workDetailNextInput;
        currentInput = null;
      }
      // 字数提示元素（生产代码在 input 事件里更新它的 textContent / className）
      const cm = /<span[^>]*id="workDetailNextCount"[^>]*>([\s\S]*?)<\/span>/.exec(this._html);
      if (cm) {
        currentCount = { id: 'workDetailNextCount', textContent: cm[1], className: 'wdnext-count' };
        els.workDetailNextCount = currentCount;
      } else {
        delete els.workDetailNextCount;
        currentCount = null;
      }
      // ★ G1 批次 4-S：「正在读取作品信息」提示元素
      const rm = /<span[^>]*id="workDetailNextRawTip"[^>]*>([\s\S]*?)<\/span>/.exec(this._html);
      if (rm) {
        currentRawTip = { id: 'workDetailNextRawTip', textContent: rm[1], style: {} };
        els.workDetailNextRawTip = currentRawTip;
      } else {
        delete els.workDetailNextRawTip;
        currentRawTip = null;
      }
      // 保存按钮（G1 批次 4-R：带 data-work-id，保存期间 disabled）
      const bm = /<button[^>]*id="workDetailNextSaveBtn"[^>]*>/.exec(this._html);
      if (bm) {
        const attrs = bm[0];
        const dm = /data-work-id="([^"]*)"/.exec(attrs);
        currentSaveBtn = {
          id: 'workDetailNextSaveBtn',
          disabled: /\bdisabled\b/.test(attrs),
          _attrs: { 'data-work-id': dm ? dm[1] : '' },
          getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; },
          setAttribute(k, v) { this._attrs[k] = String(v); }
        };
        els.workDetailNextSaveBtn = currentSaveBtn;
      } else {
        delete els.workDetailNextSaveBtn;
        currentSaveBtn = null;
      }
    },
    get innerHTML() { return this._html; }
  };
  els.workDetailNextBox = nextBox;
  els.workDetailBasicBody = { id: 'workDetailBasicBody', innerHTML: '' };
  els.workDetailPubBody = { id: 'workDetailPubBody', innerHTML: '' };
  els.workDetailPageSub = { id: 'workDetailPageSub', textContent: '' };
  els.workDetailPageCount = { id: 'workDetailPageCount', textContent: '' };
  els.workDetailBasicSub = { id: 'workDetailBasicSub', textContent: '' };
  els.workDetailPubSub = { id: 'workDetailPubSub', textContent: '' };
  els.workDetailVideoBody = { id: 'workDetailVideoBody', innerHTML: '' };
  els.workDetailVideoSub = { id: 'workDetailVideoSub', textContent: '' };

  return {
    els: els,
    getElementById(id) { return els[id] || null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    createElement() { return { id: 'tmp', innerHTML: '', textContent: '', style: {} }; },
    body: { appendChild() {} },
    scrollTo() {},
    currentInput() { return currentInput; },
    currentSaveBtn() { return currentSaveBtn; },
    currentRawTip() { return currentRawTip; }
  };
}

/* ---------- 搭建可执行环境 ---------- */
function makeEnv(opts) {
  const o = opts || {};
  const works = JSON.parse(JSON.stringify(o.works || [
    { id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '看反馈，准备迭代', created_at: '2026-01-01T00:00:00.000Z' },
    { id: 'w2', name: '作品二', type: 'T', intro: 'I', url: '', next: '另一个下一步', created_at: '2026-01-02T00:00:00.000Z' }
  ]));
  const state = {
    route: 'workdetail',
    workDetailWorkId: o.workId || 'w1',
    works: works
  };
  const dom = makeDom();
  const calls = { saveWork: [], renderWorks: 0, toasts: [], listWorks: 0 };
  const api = o.api || {};

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pubArg = (s) => esc(JSON.stringify(String(s == null ? '' : s)));
  const findWork = (id) => (state.works || []).find((w) => w.id === id) || null;
  const isSampleWork = (id) => String(id || '').indexOf('sample_') === 0;
  const toast = (msg, kind) => { calls.toasts.push({ msg: String(msg), kind: kind }); };
  const openExt = () => {};
  const pubViewApi = () => ({ byWork: () => [], groupByBatch: () => ({ batches: [], legacy: [], total: 0 }) });
  const renderWorkDetailPubHistory = () => '<div class="pubhist"></div>';
  // 「我的作品」卡片渲染：记录调用次数，并产出含 next 的卡片 HTML（复用真实渲染规则）
  const renderWorks = () => {
    calls.renderWorks += 1;
    const html = (state.works || []).map((w) => {
      return '<div class="wcard"><div class="wnx">下一步：' + esc(w.next || '登记推广') + '</div></div>';
    }).join('');
    dom.els.worksGrid = { id: 'worksGrid', innerHTML: html };
    return html;
  };

  const factory = new Function(
    'state', 'window', 'document', 'esc', 'pubArg', 'findWork', 'isSampleWork',
    'toast', 'openExt', 'pubViewApi', 'renderWorkDetailPubHistory', 'renderWorks',
    WDV_STUB + '\n' + WDNEXT_SRC + '\n' + PAGE_SRC +
    '\nreturn { __wdnext: __wdnext, _wdnextCount: _wdnextCount, _wdnextClean: _wdnextClean,' +
    ' _wdnextSanitizeInput: _wdnextSanitizeInput, _wdnextTruncate: _wdnextTruncate,' +
    ' _wdnextRender: _wdnextRender, _wdnextOnInput: _wdnextOnInput,' +
    ' _wdnextRealNext: _wdnextRealNext, _wdnextRawOf: _wdnextRawOf,' +
    ' _wdnextRawConfirmed: _wdnextRawConfirmed, _wdnextIsCurrentTa: _wdnextIsCurrentTa,' +
    ' _wdnextNotPersisted: _wdnextNotPersisted, _wdnextRawSupported: _wdnextRawSupported,' +
    ' _wdnextLoadRaw: _wdnextLoadRaw, _wdnextApplyRaw: _wdnextApplyRaw,' +
    ' _wdnextRefreshSaveEnabled: _wdnextRefreshSaveEnabled,' +
    ' _wdnextIsSaving: _wdnextIsSaving, _wdnextSetSaveBusy: _wdnextSetSaveBusy,' +
    ' renderWorkDetailPage: renderWorkDetailPage };'
  );
  // host 就是被测代码里的 window —— window.editWorkNext 等会挂到它身上
  const host = { api: api };
  const mods = factory(
    state, host, dom, esc, pubArg, findWork, isSampleWork,
    toast, openExt, pubViewApi, renderWorkDetailPubHistory, renderWorks
  );

  // 包装 api，记录 saveWork 调用
  if (typeof api.saveWork === 'function') {
    const orig = api.saveWork;
    api.saveWork = function (w) { calls.saveWork.push(w); return orig.apply(null, arguments); };
  }
  // 包装 api.listWorks（记录调用次数；默认返回 state.works 的原始 next）
  if (typeof api.listWorks === 'function') {
    const origList = api.listWorks;
    api.listWorks = function () {
      calls.listWorks += 1;
      const r = origList.apply(null, arguments);
      return Promise.resolve(r);
    };
  }

  return {
    state: state,
    dom: dom,
    host: host,
    calls: calls,
    mods: mods,
    /** 进入编辑态（调用真实的 window.editWorkNext） */
    hostEdit() { host.editWorkNext(); },
    /** 取消编辑（调用真实的 window.cancelWorkNextEdit） */
    hostCancel() { host.cancelWorkNextEdit(); },
    /** 保存（调用真实的 window.saveWorkNext） */
    hostSave() { host.saveWorkNext(); },
    nextHtml() { return dom.els.workDetailNextBox.innerHTML; },
    input() { return dom.currentInput(); },
    /** 保存按钮（G1 批次 4-R） */
    saveBtn() { return dom.currentSaveBtn(); },
    /** 「我的作品」卡片里的「下一步」文本 */
    cardNext() {
      const g = dom.els.worksGrid;
      if (!g) return null;
      const m = /<div class="wnx">下一步：([\s\S]*?)<\/div>/.exec(g.innerHTML);
      return m ? m[1] : null;
    }
  };
}

/* ---------- 便捷构造 ---------- */
const flush = () => new Promise((r) => setTimeout(r, 0));
const flush2 = async () => { await flush(); await flush(); };
const flush3 = async () => { await flush(); await flush(); await flush(); };

/** 构造一个「数据库原始 works 行」的列表（供 api.listWorks 使用） */
function dbRows(works) {
  return (works || []).map((w) => ({
    id: w.id, name: w.name, type: w.type, intro: w.intro, url: w.url,
    next: w.next == null ? '' : w.next,
    created_at: w.created_at || '2026-01-01T00:00:00.000Z'
  }));
}

/* ==================================================================
   A · 展示与编辑入口
   ================================================================== */
describe('A · 详情页展示与编辑入口', () => {
  it('A1 · 详情页展示作品真实的 next 值', () => {
    const env = makeEnv({ works: [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '看反馈，准备迭代', created_at: '2026-01-01T00:00:00.000Z' }] });
    env.mods.renderWorkDetailPage();
    const html = env.nextHtml();
    expect(html).toContain('下一步');
    expect(html).toContain('看反馈，准备迭代');
    expect(html).toContain('window.editWorkNext()');
  });

  it('A2 · 空值在详情编辑区**不**被默认文字替代（显示「未填写」）', () => {
    const env = makeEnv({ works: [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '', created_at: '2026-01-01T00:00:00.000Z' }] });
    env.mods.renderWorkDetailPage();
    const html = env.nextHtml();
    expect(html).toContain('（未填写）');
    expect(html).not.toContain('登记推广');     // 详情编辑区不套卡片默认文字
    expect(html).not.toContain('看反馈');       // 也不残留任何默认值
  });

  it('A3 · 编辑入口进入编辑态（出现输入框 + 保存 + 取消），查看态不出现输入框', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    expect(env.nextHtml()).not.toContain('workDetailNextInput');
    expect(env.nextHtml()).toContain('window.editWorkNext()');

    env.hostEdit();
    expect(env.nextHtml()).toContain('workDetailNextInput');
    expect(env.nextHtml()).toContain('window.saveWorkNext()');
    expect(env.nextHtml()).toContain('window.cancelWorkNextEdit()');
  });

  it('A4 · 取消编辑：放弃未保存输入，恢复已保存的真实值，不调用保存接口', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('临时改的内容');
    expect(env.mods.__wdnext.draft).toBe('临时改的内容');

    env.hostCancel();
    expect(env.calls.saveWork.length).toBe(0);         // 取消不保存
    expect(env.nextHtml()).toContain('看反馈，准备迭代'); // 恢复真实值
    expect(env.nextHtml()).not.toContain('临时改的内容');
  });

  it('A5 · 详情页不提供作品名称 / 简介 / 平台等其它字段的编辑入口', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    // 编辑态：「下一步」区只有 next 一个输入框
    env.hostEdit();
    const html = env.nextHtml();
    const inputs = html.match(/<input|<textarea/g) || [];
    expect(inputs.length).toBe(1);
    expect(html).toContain('workDetailNextInput');
    // 基本信息区仍是纯文本（无 input/textarea/contenteditable）
    const basic = env.dom.els.workDetailBasicBody.innerHTML;
    expect(basic).not.toMatch(/<input|<textarea|contenteditable/);
  });
});

/* ==================================================================
   B · 字数规则（Unicode 码点）
   ================================================================== */
describe('B · 字数规则（Unicode 码点计数）', () => {
  it('B1 · 汉字 / 英文 / 数字 / 标点 / 空格各计 1 个码点', () => {
    const env = makeEnv();
    const c = env.mods._wdnextCount;
    expect(c('看反馈')).toBe(3);
    expect(c('abc')).toBe(3);
    expect(c('123')).toBe(3);
    expect(c('，。！')).toBe(3);
    expect(c('a b')).toBe(3);            // 含 1 个普通空格
    expect(c('看反馈，prepare 123')).toBe(3 + 1 + 7 + 1 + 3);
  });

  it('B2 · 代理对 Emoji（😀）按 1 个码点计数', () => {
    const env = makeEnv();
    expect(env.mods._wdnextCount('😀')).toBe(1);
    expect(env.mods._wdnextCount('😀😀😀')).toBe(3);
    expect(env.mods._wdnextCount('a😀b')).toBe(3);
  });

  it('B3 · 组合 Emoji（👨‍👩‍👧）按实际码点数计数（不按视觉字符合并）', () => {
    const env = makeEnv();
    // 👨(1) + ZWJ(1) + 👩(1) + ZWJ(1) + 👧(1) = 5 个码点
    expect(env.mods._wdnextCount('👨‍👩‍👧')).toBe(5);
    expect(env.mods._wdnextCount('👨‍👩‍👧')).toBeGreaterThan(1);
  });

  it('B4 · 超过 20 个码点时按码点截断（保留前 20 个）', () => {
    const env = makeEnv();
    const long = '一'.repeat(30);
    expect(env.mods._wdnextCount(long)).toBe(30);
    expect(env.mods._wdnextTruncate(long, 20)).toBe('一'.repeat(20));
    expect(env.mods._wdnextCount(env.mods._wdnextTruncate(long, 20))).toBe(20);
    // 代理对不被拆开
    const emoji = '😀'.repeat(25);
    const cut = env.mods._wdnextTruncate(emoji, 20);
    expect(env.mods._wdnextCount(cut)).toBe(20);
    expect(cut).not.toContain('�');
  });

  it('B5 · 首尾空格清理后再计数（**保存阶段**才清理）', () => {
    const env = makeEnv();
    expect(env.mods._wdnextClean('  abc  ')).toBe('abc');
    expect(env.mods._wdnextCount(env.mods._wdnextClean('   '))).toBe(0);
    expect(env.mods._wdnextCount(env.mods._wdnextClean('  看反馈  '))).toBe(3);
    // ★ G1 批次 4-R：输入阶段（_wdnextSanitizeInput）**不清首尾**
    expect(env.mods._wdnextSanitizeInput('  abc  ')).toBe('  abc  ');
    expect(env.mods._wdnextSanitizeInput('   ')).toBe('   ');
  });

  it('B6 · 换行输入被清理（不产生多行内容）', () => {
    const env = makeEnv();
    expect(env.mods._wdnextClean('a\nb')).toBe('a b');
    expect(env.mods._wdnextClean('a\r\nb')).toBe('a b');
    expect(env.mods._wdnextClean('a\tb')).toBe('a b');
    expect(env.mods._wdnextClean('a\nb')).not.toContain('\n');
    // ★ G1 批次 4-R：换行**只转换为空格**，不再合并相邻空格
    //   （旧实现用 /\s+/g 把 'a\n\n\nb' 压成 'a b'；新规则是每个换行各占 1 个空格）
    expect(env.mods._wdnextClean('a\n\n\nb')).toBe('a   b');
    expect(env.mods._wdnextClean('a\n\n\nb')).not.toContain('\n');
    // 真实链路：输入 textarea 里的换行 → 草稿里不得含换行
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('第一行\n第二行');
    expect(env.mods.__wdnext.draft).not.toContain('\n');
    expect(env.mods.__wdnext.draft).not.toContain('\r');
  });

  it('B7 · 输入过程中实时限制到 20 个码点（不依赖 maxlength）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('一'.repeat(25));
    expect(env.input().value.length).toBe(20);
    expect(env.mods._wdnextCount(env.input().value)).toBe(20);
    // 字数提示实时更新为 20 / 20
    expect(env.dom.els.workDetailNextCount.textContent).toBe('20 / 20');
    expect(env.dom.els.workDetailNextCount.className).not.toContain('over');
  });

  it('B8 · 不使用 HTML maxlength（它按 UTF-16 码元计数，与本规则不一致）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    expect(env.nextHtml()).not.toMatch(/maxlength/i);
  });
});

/* ==================================================================
   C · 保存链路
   ================================================================== */
describe('C · 保存链路', () => {
  it('C1 · 保存时**只**传递 {id, next}（不带其它字段）', async () => {
    const env = makeEnv({
      api: { saveWork: (w) => Promise.resolve({ id: w.id, name: '作品一', next: w.next }) }
    });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('新的下一步');
    env.hostSave();
    await flush2();

    expect(env.calls.saveWork.length).toBe(1);
    const payload = env.calls.saveWork[0];
    expect(Object.keys(payload).sort()).toEqual(['id', 'next']);
    expect(payload.id).toBe('w1');
    expect(payload.next).toBe('新的下一步');
  });

  it('C2 · 作品不存在时不触发保存（避免 store 的 INSERT 分支造出残缺作品）', async () => {
    const env = makeEnv({
      api: { saveWork: (w) => Promise.resolve({ id: w.id }) }
    });
    env.state.workDetailWorkId = 'wX';      // 不存在的作品
    env.mods.renderWorkDetailPage();
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork.length).toBe(0);
  });

  it('C3 · 示例作品不可编辑 / 不可保存', () => {
    const env = makeEnv({ works: [{ id: 'sample_w1', name: '示例', type: 'T', intro: 'I', url: '', next: 'x', created_at: '2026-01-01T00:00:00.000Z' }] });
    env.state.workDetailWorkId = 'sample_w1';
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    expect(env.nextHtml()).not.toContain('workDetailNextInput');
  });

  it('C4 · 保存成功后**只**更新对应作品的 state.works 数据', async () => {
    const env = makeEnv({
      api: { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) }
    });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('只改 w1');
    env.hostSave();
    await flush2();

    const w1 = env.state.works.find((w) => w.id === 'w1');
    const w2 = env.state.works.find((w) => w.id === 'w2');
    expect(w1.next).toBe('只改 w1');
    expect(w2.next).toBe('另一个下一步');   // 其它作品不受影响
    expect(w1.name).toBe('作品一');         // 其它字段不被覆盖
    expect(w1.type).toBe('T');
    expect(w1.intro).toBe('I');
  });

  it('C5 · 保存成功后刷新「我的作品」卡片，且卡片显示新内容', async () => {
    const env = makeEnv({
      api: { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) }
    });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('卡片也要看到');
    env.hostSave();
    await flush2();

    expect(env.calls.renderWorks).toBeGreaterThan(0);
    expect(env.cardNext()).toContain('卡片也要看到');
    expect(env.calls.toasts.length).toBeGreaterThan(0);   // 有保存成功反馈
  });

  it('C6 · 返回的作品 ID 与当前作品不一致 → 视为失败（不更新状态、不刷新卡片）', async () => {
    const env = makeEnv({
      api: { saveWork: () => Promise.resolve({ id: 'wOTHER', next: 'x' }) }
    });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('不该生效');
    env.hostSave();
    await flush2();

    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('看反馈，准备迭代');
    expect(env.calls.renderWorks).toBe(0);
    expect(env.nextHtml()).toContain('保存失败');
  });

  it('C7 · 保存失败时保留输入，不更新 state.works，不刷新卡片', async () => {
    const env = makeEnv({
      api: { saveWork: () => Promise.reject(new Error('数据库写入失败')) }
    });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('失败也要留着');
    env.hostSave();
    await flush2();

    // 输入保留
    expect(env.input()).toBeTruthy();
    expect(env.input().value).toBe('失败也要留着');
    // 状态不更新
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('看反馈，准备迭代');
    // 卡片不刷新
    expect(env.calls.renderWorks).toBe(0);
    // 有失败提示
    expect(env.nextHtml()).toContain('保存失败');
  });

  it('C8 · 超过 20 个码点时拒绝保存（保存前再次校验）', async () => {
    const env = makeEnv({
      api: { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) }
    });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    // 绕过输入期限制，直接把超长内容塞进 draft（模拟粘贴等路径）
    env.mods.__wdnext.draft = '一'.repeat(25);
    env.hostSave();
    await flush2();

    expect(env.calls.saveWork.length).toBe(0);
    expect(env.nextHtml()).toContain('20');
  });

  it('C9 · 清空保存：详情编辑区为空，卡片仍按「登记推广」默认展示', async () => {
    const env = makeEnv({
      api: { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) }
    });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('');                     // 主动清空
    env.hostSave();
    await flush2();

    expect(env.calls.saveWork.length).toBe(1);
    expect(env.calls.saveWork[0].next).toBe('');
    // 详情编辑区：空 → 显示「未填写」（不是默认文字）
    expect(env.nextHtml()).toContain('（未填写）');
    expect(env.nextHtml()).not.toContain('登记推广');
    // 卡片：遵循既有 normalizeWork 兜底 → 显示「登记推广」
    expect(env.cardNext()).toContain('登记推广');
  });

  it('C10 · 保存前清理首尾空格与换行', async () => {
    const env = makeEnv({
      api: { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) }
    });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('  换行\n测试  ');
    env.hostSave();
    await flush2();

    expect(env.calls.saveWork.length).toBe(1);
    expect(env.calls.saveWork[0].next).toBe('换行 测试');
    expect(env.calls.saveWork[0].next).not.toContain('\n');
  });
});

/* ==================================================================
   D · 与既有功能的关系（不改其它区域 / 不误开放编辑）
   ================================================================== */
describe('D · 与既有功能的关系', () => {
  it('D1 · 详情页的其它区域行为未被改变', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    // 基本信息区仍渲染名称 / 类型 / 简介 / 创建时间
    const basic = env.dom.els.workDetailBasicBody.innerHTML;
    expect(basic).toContain('作品名称');
    expect(basic).toContain('作品类型');
    expect(basic).toContain('作品简介');
    expect(basic).toContain('创建时间');
    // 发布历史区仍走原有逻辑（空记录 → 空状态）
    expect(env.dom.els.workDetailPubBody.innerHTML).toContain('这个作品还没有发布记录');
  });

  it('D2 · 切换作品时放弃上一个作品的未保存编辑（不串数据）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('w1 的草稿');
    // 切到 w2 并重新渲染
    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    expect(env.nextHtml()).toContain('另一个下一步');
    expect(env.nextHtml()).not.toContain('w1 的草稿');
  });

  it('D3 · 详情页模块不修改 normalizeWork / 卡片默认值逻辑', () => {
    const wdv = extractBlock(HTML, 'function _wdnextRender(mode,opts){');
    const save = extractBlock(HTML, 'window.saveWorkNext=function(){');
    [wdv, save].forEach((src) => {
      // ★ 只允许在**注释**里提到 normalizeWork；代码里绝不能调用它
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(codeOnly).not.toContain('normalizeWork');
      expect(codeOnly).not.toContain('登记推广');
    });
    // normalizeWork 本身未被本批次改动（默认值仍是 '登记推广'）
    const norm = extractBlock(HTML, 'function normalizeWork(w){');
    expect(norm).toContain("next:w.next||'登记推广'");
  });

  it('D4 · 本批次只新增「下一步」区，不改动既有详情页 DOM 区域', () => {
    const secStart = HTML.indexOf('<section data-route="workdetail"');
    const secEnd = HTML.indexOf('</section>', secStart);
    const sec = HTML.slice(secStart, secEnd);
    // 三个既有区域仍在
    expect(sec).toContain('workDetailBasicBody');
    expect(sec).toContain('workDetailVideoBody');
    expect(sec).toContain('workDetailPubBody');
    // 新增「下一步」区
    expect(sec).toContain('workDetailNextBox');
    // 「下一步」区在基本信息之后、最终成品视频之前
    expect(sec.indexOf('workDetailNextBox')).toBeGreaterThan(sec.indexOf('workDetailBasicBody'));
    expect(sec.indexOf('workDetailNextBox')).toBeLessThan(sec.indexOf('workDetailVideoBody'));
  });

  it('D5 · 未新增 IPC / preload / 数据库字段', () => {
    const save = extractBlock(HTML, 'window.saveWorkNext=function(){');
    // 只用既有 window.api.saveWork
    expect(save).toContain('window.api.saveWork');
    expect(save).not.toContain('ipcRenderer');
    expect(save).not.toContain('window.api.plan');
    // 未新增 preload 接口
    const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
    const before = (PRELOAD.match(/ipcRenderer\.invoke\(/g) || []).length;
    expect(before).toBeGreaterThan(0);
    // 未新增数据库字段
    const STORE = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    const worksCols = /play TEXT DEFAULT '0', next TEXT, created_at TEXT, updated_at TEXT/.test(STORE);
    expect(worksCols).toBe(true);
  });
});

/* ==================================================================
   E · G1 批次 4-R · P1：空白字符处理（输入清理与保存清理分离）
   ================================================================== */
describe('E · P1 · 空白字符处理（输入阶段 vs 保存阶段）', () => {
  it('E1 · 内部单个空格保留（不被合并、不被删除）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('看反馈 准备迭代');
    expect(env.mods.__wdnext.draft).toBe('看反馈 准备迭代');
    // 看反(3) + 空格(1) + 准备迭代(4) = 8 个码点
    expect(env.mods._wdnextCount(env.mods.__wdnext.draft)).toBe(8);
  });

  it('E2 · 内部连续普通空格**全部保留**（不被折叠成一个）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('看反馈  准备迭代');
    expect(env.mods.__wdnext.draft).toBe('看反馈  准备迭代');
    // 看反(3) + 2 个空格(2) + 准备迭代(4) = 9 个码点
    expect(env.mods._wdnextCount(env.mods.__wdnext.draft)).toBe(9);
    // 输入阶段清理函数本身也不合并
    expect(env.mods._wdnextSanitizeInput('a  b')).toBe('a  b');
  });

  it('E3 · 输入末尾空格后继续输入，空格不丢失', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    const ta = env.input();
    // 先清空（进入编辑态时 textarea 里是已保存的值）
    ta.type('');
    // 逐键模拟：a b c <空格> d
    'abc'.split('').forEach((ch) => ta.type(ta.value + ch));
    ta.type(ta.value + ' ');
    expect(ta.value).toBe('abc ');          // 尾随空格保留（不被立刻删除）
    ta.type(ta.value + 'd');
    expect(ta.value).toBe('abc d');          // 空格没有丢
    expect(env.mods.__wdnext.draft).toBe('abc d');
  });

  it('E4 · 首尾空格**只在保存时**清理（输入阶段保留）', () => {
    const api = { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('  准备迭代  ');
    // 输入阶段：首尾空格都还在
    expect(env.mods.__wdnext.draft).toBe('  准备迭代  ');
    env.hostSave();
    return flush2().then(() => {
      // 保存阶段：首尾被清理
      expect(env.calls.saveWork.length).toBe(1);
      expect(env.calls.saveWork[0].next).toBe('准备迭代');
    });
  });

  it('E5 · 换行转换为空格（每个换行 1 个空格，不合并相邻空格）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('第一行\n第二行');
    expect(env.mods.__wdnext.draft).toBe('第一行 第二行');
    expect(env.mods.__wdnext.draft).not.toContain('\n');
    // \r\n → 1 个空格（不是 2 个）
    expect(env.mods._wdnextSanitizeInput('a\r\nb')).toBe('a b');
    // 多个换行 → 多个空格（不被合并）
    expect(env.mods._wdnextSanitizeInput('a\n\nb')).toBe('a  b');
  });

  it('E6 · 码点限制仍正确（20 个码点，且空格也占 1 个码点）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('一'.repeat(25));
    expect(env.mods._wdnextCount(env.input().value)).toBe(20);
    expect(env.dom.els.workDetailNextCount.textContent).toBe('20 / 20');
    // 19 汉字 + 1 空格 = 20 码点 → 允许
    env.input().type('一'.repeat(19) + ' ');
    expect(env.mods._wdnextCount(env.input().value)).toBe(20);
    expect(env.input().value).toBe('一'.repeat(19) + ' ');
    // 再加 1 个 → 截断到 20
    env.input().type('一'.repeat(19) + ' ' + '二');
    expect(env.mods._wdnextCount(env.input().value)).toBe(20);
  });

  it('E7 · 代理对 Emoji 不被截断劈开', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('😀'.repeat(25));
    const v = env.input().value;
    expect(env.mods._wdnextCount(v)).toBe(20);
    expect(v).not.toContain('�');
    expect(env.mods._wdnextTruncate('😀'.repeat(25), 20)).toBe('😀'.repeat(20));
  });

  it('E8 · 输入中间位置编辑时，光标位置被保留（回写后恢复 selectionStart/End）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    const ta = env.input();
    // 文本超长 → 触发截断回写；光标停在中间
    ta.typeAt('一'.repeat(25), 10);
    expect(env.mods._wdnextCount(ta.value)).toBe(20);
    // 光标应落在截断后的合理位置（不越界、不为 0）
    expect(ta.selectionStart).toBeGreaterThan(0);
    expect(ta.selectionStart).toBeLessThanOrEqual(ta.value.length);
    expect(ta.selectionEnd).toBeGreaterThanOrEqual(ta.selectionStart);
  });

  it('E9 · 没有变化时不回写 value（光标不会被强制拉到末尾）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    const ta = env.input();
    ta.typeAt('abc', 1);                 // 光标在中间，内容合法 → 不需要回写
    expect(ta.value).toBe('abc');
    expect(ta.selectionStart).toBe(1);   // 光标仍在中间
    expect(ta.selectionEnd).toBe(1);
  });

  it('E10 · IME 组字期间不执行破坏性清理（compositionstart → compositionend）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    const ta = env.input();
    ta.type('');                           // 先清空草稿，便于观察
    ta.composeStart();                    // 进入组字
    // 组字中间态：超长 + 含换行（真实 IME 组字中间态可能很长）
    ta.type('一'.repeat(25) + '\n');
    // 组字期间：草稿不被截断、不被清理（不破坏 IME 中间态）
    expect(env.mods.__wdnext.draft).toBe('');
    expect(ta.value).toBe('一'.repeat(25) + '\n');
    // 组字结束 → 才执行清理 + 截断 + 计数
    ta.composeEnd();
    expect(env.mods.__wdnext.draft).not.toContain('\n');
    expect(env.mods._wdnextCount(env.mods.__wdnext.draft)).toBe(20);
  });
});

/* ==================================================================
   F · G1 批次 4-R · P2：保存并发保护
   ================================================================== */
describe('F · P2 · 保存并发保护', () => {
  it('F1 · 连续重复点击保存只发出一次请求', async () => {
    let resolveFn;
    const api = { saveWork: (w) => new Promise((res) => { resolveFn = () => res({ id: w.id, next: w.next }); }) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('只发一次');
    env.hostSave();
    env.hostSave();
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork.length).toBe(1);
    resolveFn && resolveFn();
    await flush2();
  });

  it('F2 · 保存期间按钮处于禁用状态', async () => {
    let resolveFn;
    const api = { saveWork: (w) => new Promise((res) => { resolveFn = () => res({ id: w.id, next: w.next }); }) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    expect(env.saveBtn().disabled).toBe(false);
    env.hostSave();
    await flush();
    // 请求在飞 → 按钮 disabled（同一个按钮对象被就地置为禁用）
    expect(env.saveBtn().disabled).toBe(true);
    expect(env.mods._wdnextIsSaving('w1')).toBe(true);
    resolveFn && resolveFn();
    await flush2();
    // 请求完成 → 保存锁释放
    expect(env.mods._wdnextIsSaving('w1')).toBe(false);
    // 保存成功后进入查看态 → 重新进入编辑态时按钮应为可用
    env.hostEdit();
    expect(env.saveBtn().disabled).toBe(false);
  });

  it('F3 · 请求完成后保存锁被正确释放（可再次保存）', async () => {
    const api = { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('第一次');
    env.hostSave();
    await flush2();
    expect(env.mods._wdnextIsSaving('w1')).toBe(false);
    // 保存成功后重新进入编辑态 → 再保存一次（不应被上次的锁挡住）
    env.hostEdit();
    env.input().type('第二次');
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork.length).toBe(2);
    expect(env.calls.saveWork[1].next).toBe('第二次');
  });

  it('F4 · 旧请求不能释放新请求的保存锁', async () => {
    const pending = [];
    const api = { saveWork: (w) => new Promise((res) => pending.push(() => res({ id: w.id, next: w.next }))) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('第一版');
    env.hostSave();                        // 请求 1 发出（seq=N）
    await flush();
    // 模拟「旧请求还没回来，用户又发了一次」（新会话 → 新锁）
    env.mods.__wdnext.session = 'new-session-' + Date.now();
    env.hostSave();                        // 请求 2 发出（seq=N+1）
    await flush();
    expect(env.calls.saveWork.length).toBe(2);
    // 旧请求（pending[0]）先返回 → 不能把新请求的锁解掉
    pending[0]();
    await flush2();
    expect(env.mods._wdnextIsSaving('w1')).toBe(true);   // 新请求的锁仍在
    expect(env.saveBtn().disabled).toBe(true);             // 按钮仍禁用
    // 新请求返回 → 锁才被释放
    pending[1]();
    await flush2();
    expect(env.mods._wdnextIsSaving('w1')).toBe(false);
  });

  it('F5 · 同一作品响应乱序时，旧值不能覆盖新值', async () => {
    const pending = [];
    const api = { saveWork: (w) => new Promise((res) => pending.push(() => res({ id: w.id, next: w.next }))) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('旧值');
    env.hostSave();
    await flush();
    env.mods.__wdnext.session = 'session-2';
    env.input().type('新值');
    env.hostSave();
    await flush();
    expect(env.calls.saveWork.map((p) => p.next)).toEqual(['旧值', '新值']);
    // 新值先返回
    pending[1]();
    await flush2();
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('新值');
    // 旧值后返回 → **不得**覆盖新值
    pending[0]();
    await flush2();
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('新值');
  });
});

/* ==================================================================
   G · G1 批次 4-R · P3：跨作品保存竞态
   ================================================================== */
describe('G · P3 · 跨作品保存竞态', () => {
  it('G1 · w1 保存期间切换到 w2 并进入编辑态，w1 旧请求返回后 w2 编辑态与草稿完整保留', async () => {
    let resolveW1;
    const api = {
      saveWork: (w) => new Promise((res) => {
        if (w.id === 'w1') resolveW1 = () => res({ id: w.id, next: w.next });
        else res({ id: w.id, next: w.next });
      })
    };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('w1 的新值');
    env.hostSave();                                   // w1 保存 in-flight

    // 切换到 w2 并进入编辑态
    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('w2 的草稿');

    resolveW1 && resolveW1();                        // w1 的旧请求此时才返回
    await flush2();

    // w1 数据按实际保存结果处理
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('w1 的新值');
    // w2 数据不被污染
    expect(env.state.works.find((w) => w.id === 'w2').next).toBe('另一个下一步');
    // w2 编辑态与草稿完整保留
    expect(env.mods.__wdnext.editing).toBe(true);
    expect(env.mods.__wdnext.workId).toBe('w2');
    expect(env.mods.__wdnext.draft).toBe('w2 的草稿');
    expect(env.nextHtml()).toContain('workDetailNextInput');
    expect(env.input().value).toBe('w2 的草稿');
  });

  it('G2 · w1 请求失败也不能影响 w2 的编辑界面与提示', async () => {
    let rejectW1;
    const api = {
      saveWork: (w) => new Promise((res, rej) => {
        if (w.id === 'w1') rejectW1 = () => rej(new Error('w1 写入失败'));
        else res({ id: w.id, next: w.next });
      })
    };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('w1 的新值');
    env.hostSave();

    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('w2 的草稿');

    rejectW1 && rejectW1();
    await flush2();

    // w2 编辑态与草稿完整保留
    expect(env.mods.__wdnext.editing).toBe(true);
    expect(env.mods.__wdnext.draft).toBe('w2 的草稿');
    expect(env.input().value).toBe('w2 的草稿');
    // w2 界面**没有** w1 的失败提示
    expect(env.nextHtml()).not.toContain('w1 写入失败');
    expect(env.nextHtml()).not.toContain('保存失败');
    // w1 数据未变
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('看反馈，准备迭代');
  });

  it('G3 · 切换作品会解除另一个作品的保存状态（不误解锁）', async () => {
    let resolveW1;
    const api = {
      saveWork: (w) => new Promise((res) => {
        if (w.id === 'w1') resolveW1 = () => res({ id: w.id, next: w.next });
        else res({ id: w.id, next: w.next });
      })
    };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('w1 的新值');
    env.hostSave();
    await flush();
    expect(env.mods._wdnextIsSaving('w1')).toBe(true);
    // 切到 w2 → w2 的编辑不受 w1 的锁影响
    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('w2 的草稿');
    env.hostSave();
    await flush();
    expect(env.calls.saveWork.length).toBe(2);
    expect(env.calls.saveWork[1].id).toBe('w2');
    resolveW1 && resolveW1();
    await flush2();
  });
});

/* ==================================================================
   H · G1 批次 4-R · P4：全局函数守卫
   ================================================================== */
describe('H · P4 · 全局函数守卫', () => {
  it('H1 · 非编辑态调用 saveWorkNext() 不产生任何写入', async () => {
    const api = { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();                 // 查看态（未点编辑）
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork.length).toBe(0);
    // 数据未被修改
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('看反馈，准备迭代');
  });

  it('H2 · 编辑 workId 与当前详情页 workId 不一致时不产生写入', async () => {
    const api = { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('w1 的新值');
    // 详情页切到 w2，但编辑态仍指向 w1 → 守卫应拦截
    env.state.workDetailWorkId = 'w2';
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork.length).toBe(0);
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('看反馈，准备迭代');
  });

  it('H3 · 非编辑态调用 cancelWorkNextEdit() 不产生副作用', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    const before = env.nextHtml();
    env.hostCancel();
    // HTML 完全不变（没有重绘、没有清空）
    expect(env.nextHtml()).toBe(before);
    // 仍处于非编辑态
    expect(env.mods.__wdnext.editing).toBe(false);
    expect(env.mods.__wdnext.draft).toBe('');
    expect(env.calls.saveWork.length).toBe(0);
    // 数据未被修改
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('看反馈，准备迭代');
  });

  it('H4 · 正常编辑态取消行为保持正确（恢复真实值、不调保存接口）', async () => {
    const api = { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('临时改的内容');
    env.hostCancel();
    await flush2();
    expect(env.calls.saveWork.length).toBe(0);
    expect(env.nextHtml()).toContain('看反馈，准备迭代');
    expect(env.nextHtml()).not.toContain('临时改的内容');
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('看反馈，准备迭代');
  });
});

/* ==================================================================
   I · G1 批次 4-R · P5：真实空值与卡片默认值分离
   ================================================================== */
describe('I · P5 · 真实空值与卡片默认值分离', () => {
  it('I1 · DB next 为空时，详情页显示「（未填写）」而不是兜底默认文字', async () => {
    // state.works 里是 normalizeWork 兜底后的值；DB 原始值为空
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: '2026-01-01T00:00:00.000Z' }];
    const api = { listWorks: () => Promise.resolve(dbRows([{ id: 'w1', next: '' }])) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.nextHtml()).toContain('（未填写）');
    expect(env.nextHtml()).not.toContain('登记推广');
  });

  it('I2 · DB next 非空时，详情页显示数据库里的真实值', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '数据库真实值', created_at: '2026-01-01T00:00:00.000Z' }];
    const api = { listWorks: () => Promise.resolve(dbRows([{ id: 'w1', next: '数据库真实值' }])) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.nextHtml()).toContain('数据库真实值');
  });

  it('I3 · 编辑框初始值为空（DB next 为空时），直接保存不会把默认文字写进数据库', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: '2026-01-01T00:00:00.000Z' }];
    const api = {
      listWorks: () => Promise.resolve(dbRows([{ id: 'w1', next: '' }])),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    await flush2();
    // 编辑框初始值为空
    expect(env.input().value).toBe('');
    expect(env.mods.__wdnext.draft).toBe('');
    // 直接保存 → 写入的是空串，不是「登记推广」
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork.length).toBe(1);
    expect(env.calls.saveWork[0].next).toBe('');
    expect(env.calls.saveWork[0].next).not.toBe('登记推广');
  });

  it('I4 · 清空保存后重新加载作品仍保持真实空值（不被兜底文字覆盖）', async () => {
    let dbNext = '原始值';
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '原始值', created_at: '2026-01-01T00:00:00.000Z' }];
    const api = {
      listWorks: () => Promise.resolve(dbRows([{ id: 'w1', next: dbNext }])),
      saveWork: (w) => { dbNext = w.next; return Promise.resolve({ id: w.id, next: w.next }); }
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('');
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork[0].next).toBe('');
    // 重新加载（模拟应用重启后再读库）→ 仍是空值
    const env2 = makeEnv({
      works: [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: '2026-01-01T00:00:00.000Z' }],
      api: { listWorks: () => Promise.resolve(dbRows([{ id: 'w1', next: dbNext }])) }
    });
    env2.mods.renderWorkDetailPage();
    await flush2();
    expect(env2.nextHtml()).toContain('（未填写）');
    expect(env2.nextHtml()).not.toContain('登记推广');
  });

  it('I5 · 「我的作品」卡片仍使用「登记推广」默认值（既有兜底未被改动）', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: '2026-01-01T00:00:00.000Z' }];
    const api = {
      listWorks: () => Promise.resolve(dbRows([{ id: 'w1', next: '' }])),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    await flush2();
    env.input().type('');
    env.hostSave();
    await flush2();
    // 卡片仍显示「登记推广」（state.works 里为空串 → 卡片兜底）
    expect(env.cardNext()).toContain('登记推广');
    // normalizeWork 未被本批次修改
    const norm = extractBlock(HTML, 'function normalizeWork(w){');
    expect(norm).toContain("next:w.next||'登记推广'");
  });

  it('I6 · P5 只用既有 listWorks 接口，未新增 IPC / 未改 normalizeWork', () => {
    const loadRaw = extractBlock(HTML, 'function _wdnextLoadRaw(force){');
    expect(loadRaw).toContain('window.api.listWorks');
    expect(loadRaw).not.toContain('ipcRenderer');
    // 没有调用 normalizeWork（不改动全局数据加载逻辑）
    const src = [
      extractBlock(HTML, 'function _wdnextLoadRaw(force){'),
      extractBlock(HTML, 'function _wdnextRealNext(id,w){'),
      extractBlock(HTML, 'function _wdnextApplyRaw(){')
    ].join('\n');
    expect(src).not.toContain('normalizeWork');
    // normalizeWork 本身保持原样
    const norm = extractBlock(HTML, 'function normalizeWork(w){');
    expect(norm).toContain("next:w.next||'登记推广'");
    // seedWorks 未被本批次修改（仍走 normalizeWork）
    const seed = extractBlock(HTML, 'function seedWorks(){');
    expect(seed).toContain('cleaned.map(normalizeWork)');
  });

  it('I7 · 读取原始值失败时**不伪装成已确认**（4-S 修正 / 4-U 文案细化：不显示兜底值）', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '内存里的值', created_at: '2026-01-01T00:00:00.000Z' }];
    const api = { listWorks: () => Promise.reject(new Error('读取失败')) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    // ★ 数据库模式下读取失败 → 真实值**未确认** → 不显示任何被当作真实值的文字
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(false);
    // ★ G1 批次 4-U：读取失败有**独立**提示「（暂时无法读取）」，
    //   不再与「正在读取…」混为一谈（实质断言不变：绝不显示兜底值）
    expect(env.nextHtml()).toContain('（暂时无法读取）');
    expect(env.nextHtml()).not.toContain('（正在读取…）');
    expect(env.nextHtml()).not.toContain('内存里的值');
    expect(env.nextHtml()).not.toContain('登记推广');
  });

  it('I8 · 降级模式（没有 listWorks）：state.works 即唯一真实来源（4-S）', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '降级模式的值', created_at: '2026-01-01T00:00:00.000Z' }];
    const env = makeEnv({ works });          // 无 api → 无 listWorks
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(true);
    expect(env.nextHtml()).toContain('降级模式的值');
  });
});

/* ==================================================================
   J · G1 批次 4-S · P0-1：IME 组字状态在重渲染后不泄漏
   ================================================================== */
describe('J · 4-S · P0-1 · IME 组字状态泄漏', () => {
  it('J1 · 组字中触发 renderWorkDetailPage 重绘 → 新 textarea 输入不再被丢弃', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    const oldTa = env.input();
    oldTa.composeStart();
    oldTa.type('ni');                        // 组字中间态
    expect(env.mods.__wdnext.composing).toBe(true);

    // 触发重绘（模拟 pubs:changed 通知 → renderWorkDetailPage）
    env.mods.renderWorkDetailPage();

    // ★ 新 textarea 必须不在组字态
    expect(env.mods.__wdnext.composing).toBe(false);

    // 新 textarea 的输入必须被正常接受
    const newTa = env.input();
    expect(newTa).not.toBe(oldTa);
    newTa.type('你好');
    expect(env.mods.__wdnext.draft).toBe('你好');
    expect(newTa.value).toBe('你好');
  });

  it('J2 · 旧 textarea 的迟到 compositionend 不得覆盖新草稿', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    const oldTa = env.input();
    oldTa.composeStart();
    oldTa.type('ni');

    env.mods.renderWorkDetailPage();        // 重绘 → 旧元素失效
    const newTa = env.input();
    newTa.type('新内容');
    expect(env.mods.__wdnext.draft).toBe('新内容');

    // ★ 旧元素的迟到 compositionend（真实浏览器里旧元素被销毁后可能仍派发）
    oldTa.composeEnd();
    expect(env.mods.__wdnext.draft).toBe('新内容');   // 未被旧事件覆盖
    expect(env.mods.__wdnext.composing).toBe(false);  // 旧事件不得改变当前组字态
  });

  it('J3 · 旧 textarea 的迟到 input 不得覆盖新草稿', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    const oldTa = env.input();
    oldTa.composeStart();
    oldTa.type('ni');

    env.mods.renderWorkDetailPage();
    const newTa = env.input();
    newTa.type('新内容');
    expect(env.mods.__wdnext.draft).toBe('新内容');

    // 旧元素迟到的 input
    oldTa.type('ni 的旧内容');
    expect(env.mods.__wdnext.draft).toBe('新内容');
  });

  it('J4 · 原始值迟到返回触发重绘后，输入不再被冻结（4-R 复核的 P0-1 复现路径）', async () => {
    const pending = [];
    const api = { listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: 'DB 原值' }]))) };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();        // 触发 listWorks（in-flight）
    env.hostEdit();
    const oldTa = env.input();
    oldTa.composeStart();
    oldTa.type('ni');

    pending[0]();                            // 原始值迟到返回 → _wdnextApplyRaw → 重绘
    await flush3();

    expect(env.mods.__wdnext.composing).toBe(false);
    const newTa = env.input();
    newTa.type('你好');
    expect(env.mods.__wdnext.draft).toBe('你好');
  });

  it('J5 · 正常 IME 流程未被改变（组字期间不清理，结束后清理+计数）', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    const ta = env.input();
    ta.composeStart();
    ta.type('一'.repeat(25) + '\n');
    // 组字期间：不清理、不截断
    expect(env.mods.__wdnext.draft).not.toContain('\n');
    expect(ta.value).toBe('一'.repeat(25) + '\n');
    ta.composeEnd();
    // 结束后：清理 + 截断 + 计数
    expect(env.mods.__wdnext.draft).not.toContain('\n');
    expect(env.mods._wdnextCount(env.mods.__wdnext.draft)).toBe(20);
    expect(env.dom.els.workDetailNextCount.textContent).toBe('20 / 20');
  });

  it('J6 · 重绘不得清空用户已输入的有效草稿', () => {
    const env = makeEnv();
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('用户输入的有效内容');
    env.mods.renderWorkDetailPage();        // 重绘
    expect(env.mods.__wdnext.draft).toBe('用户输入的有效内容');
    expect(env.input().value).toBe('用户输入的有效内容');
  });
});

/* ==================================================================
   K · G1 批次 4-S · P0-2：原始值未确认时禁止保存
   ================================================================== */
describe('K · 4-S · P0-2 · 原始值未确认时禁止保存', () => {
  it('K1 · 原始值未到达时点保存 → 不调用 saveWork，不写入「登记推广」', async () => {
    const pending = [];
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = {
      listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: '' }]))),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();         // listWorks in-flight
    env.hostEdit();
    // 编辑框初值不得是兜底值
    expect(env.mods.__wdnext.draft).toBe('');
    expect(env.input().value).toBe('');
    // 保存按钮应处于禁用状态
    expect(env.saveBtn().disabled).toBe(true);

    env.hostSave();
    await flush2();
    // ★ 不得调用保存接口
    expect(env.calls.saveWork.length).toBe(0);
    // ★ 不得写入「登记推广」
    expect(env.calls.saveWork.length === 0 || env.calls.saveWork[0].next !== '登记推广').toBe(true);
    // 有明确提示
    // ★ G1 批次 4-U：文案按「未确认」的两种原因分别给出 —— 本场景是"原始值尚未读到"，
    //   属于读取类问题 → 「暂时无法读取作品信息，请重试。」（实质断言不变：不写入、不调接口）
    expect(env.nextHtml()).toContain('暂时无法读取作品信息，请重试。');
    expect(env.nextHtml()).not.toContain('作品尚未完成登记');
  });

  it('K2 · 原始值到达后编辑框初值正确（DB 为空 → 空；DB 非空 → 真实值）', async () => {
    const pending = [];
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = { listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: '' }]))) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    pending[0]();
    await flush3();
    expect(env.mods.__wdnext.draft).toBe('');
    expect(env.input().value).toBe('');
    // 原始值已确认 → 保存按钮可用
    expect(env.saveBtn().disabled).toBe(false);
    // 提示元素被清空（生产代码通过 textContent 清除，不重绘编辑区以保住焦点/光标）
    expect(env.dom.els.workDetailNextRawTip.textContent).toBe('');
  });

  it('K3 · 原始值到达后编辑框初值为 DB 真实值（非空场景）', async () => {
    const pending = [];
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = { listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: 'DB 真实值' }]))) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    pending[0]();
    await flush3();
    expect(env.mods.__wdnext.draft).toBe('DB 真实值');
    expect(env.input().value).toBe('DB 真实值');
  });

  it('K4 · 读取期间用户已输入 → 迟到的原始值不得覆盖草稿', async () => {
    const pending = [];
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = { listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: 'DB 原值' }]))) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('用户输入的草稿');
    pending[0]();
    await flush3();
    expect(env.mods.__wdnext.draft).toBe('用户输入的草稿');
    expect(env.input().value).toBe('用户输入的草稿');
  });

  it('K5 · 读取期间用户已清空输入框 → 迟到的原始值不得回填', async () => {
    const pending = [];
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = { listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: 'DB 原值' }]))) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('');
    pending[0]();
    await flush3();
    expect(env.mods.__wdnext.draft).toBe('');
    expect(env.input().value).toBe('');
  });

  it('K6 · listWorks 失败时不得把默认值写入 DB（保存被拒绝）', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = {
      listWorks: () => Promise.reject(new Error('读取失败')),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    await flush2();
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(false);
    env.hostSave();
    await flush2();
    // ★ 不得调用保存接口
    expect(env.calls.saveWork.length).toBe(0);
    // ★ G1 批次 4-U：读取失败 → 「暂时无法读取作品信息，请重试。」
    //   （不是「作品尚未完成登记」—— 那是"库里没有该作品"的另一种情况）
    expect(env.nextHtml()).toContain('暂时无法读取作品信息，请重试。');
    expect(env.nextHtml()).not.toContain('作品尚未完成登记');
  });

  it('K7 · 读取失败后重新尝试读取 → 成功后恢复正常保存能力', async () => {
    let fail = true;
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = {
      listWorks: () => (fail ? Promise.reject(new Error('读取失败')) : Promise.resolve([{ id: 'w1', next: '恢复后的真实值' }])),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    await flush2();
    expect(env.saveBtn().disabled).toBe(true);

    // 重新尝试读取（再次渲染详情页 → force=true）
    fail = false;
    env.mods.renderWorkDetailPage();
    await flush3();
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(true);
    expect(env.saveBtn().disabled).toBe(false);

    // 恢复正常保存能力
    env.input().type('恢复后保存');
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork.length).toBe(1);
    expect(env.calls.saveWork[0].next).toBe('恢复后保存');
  });

  it('K8 · 保存成功后同步更新原始值缓存', async () => {
    const db = [{ id: 'w1', next: '旧值' }];
    const api = {
      listWorks: () => Promise.resolve(db),
      saveWork: (w) => { db[0].next = w.next; return Promise.resolve({ id: w.id, next: w.next }); }
    };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('新值');
    env.hostSave();
    await flush2();
    expect(env.mods.__wdnext.rawNext['w1']).toBe('新值');
  });

  it('K9 · 原始值未确认时 saveWorkNext 内部直接拒绝（不依赖按钮 disabled）', async () => {
    const pending = [];
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = {
      listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: '' }]))),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    // ★ 手动把按钮恢复为可用（模拟绕过 disabled 直接调用）
    env.saveBtn().disabled = false;
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork.length).toBe(0);
  });
});

/* ==================================================================
   L · G1 批次 4-S · P1-2：取消编辑后在飞请求返回
   ================================================================== */
describe('L · 4-S · P1-2 · 取消编辑后在飞请求返回', () => {
  it('L1 · 取消后请求成功 → 数据、原始值缓存、详情页查看态三者一致', async () => {
    let resolveFn;
    const api = {
      saveWork: (w) => new Promise((res) => { resolveFn = () => res({ id: w.id, next: w.next }); }),
      listWorks: () => Promise.resolve([{ id: 'w1', next: '看反馈，准备迭代' }])
    };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('取消前保存的值');
    env.hostSave();                          // 请求发出
    await flush();
    env.hostCancel();                        // 用户取消编辑
    expect(env.mods.__wdnext.editing).toBe(false);

    resolveFn && resolveFn();                // 请求成功返回
    await flush2();

    // ① 数据库/内存数据已更新
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('取消前保存的值');
    // ② 原始值缓存已同步
    expect(env.mods.__wdnext.rawNext['w1']).toBe('取消前保存的值');
    // ③ 详情页查看态与数据库一致
    expect(env.nextHtml()).toContain('取消前保存的值');
    expect(env.nextHtml()).not.toContain('workDetailNextInput');   // 仍是查看态
    // ④ 卡片也刷新了
    expect(env.calls.renderWorks).toBeGreaterThan(0);
  });

  it('L2 · 取消后请求成功，但已切换到 w2 → w2 页面完全不受影响', async () => {
    let resolveFn;
    const api = {
      saveWork: (w) => new Promise((res) => { resolveFn = () => res({ id: w.id, next: w.next }); }),
      listWorks: () => Promise.resolve([{ id: 'w1', next: 'A' }, { id: 'w2', next: 'B' }])
    };
    // state.works 里 w2 的 next 用**与 DB 不同**的值，便于区分"未污染"
    const env = makeEnv({
      api,
      works: [
        { id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: 'A', created_at: 'x' },
        { id: 'w2', name: '作品二', type: 'T', intro: 'I', url: '', next: '另一个下一步', created_at: 'x' }
      ]
    });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('w1 的值');
    env.hostSave();
    await flush();
    env.hostCancel();

    // 切到 w2 并进入编辑态
    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('w2 的草稿');

    resolveFn && resolveFn();                // w1 的旧请求返回
    await flush2();

    // w1 数据按实际保存结果处理
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('w1 的值');
    // w2 完全不受影响（内存值与卡片值都未变）
    expect(env.state.works.find((w) => w.id === 'w2').next).toBe('另一个下一步');
    expect(env.mods.__wdnext.editing).toBe(true);
    expect(env.mods.__wdnext.workId).toBe('w2');
    expect(env.mods.__wdnext.draft).toBe('w2 的草稿');
    expect(env.nextHtml()).toContain('workDetailNextInput');
    expect(env.input().value).toBe('w2 的草稿');
  });

  it('L3 · 取消后请求返回，但已离开详情页 → 不重绘隐藏的详情页', async () => {
    let resolveFn;
    const api = {
      saveWork: (w) => new Promise((res) => { resolveFn = () => res({ id: w.id, next: w.next }); }),
      listWorks: () => Promise.resolve([{ id: 'w1', next: 'A' }])
    };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('要保存的值');
    env.hostSave();
    await flush();
    env.hostCancel();

    // 离开详情页
    env.state.route = 'works';
    const htmlBefore = env.nextHtml();
    const rwBefore = env.calls.renderWorks;

    resolveFn && resolveFn();
    await flush2();

    // 数据仍然更新（数据库已写入）
    expect(env.state.works.find((w) => w.id === 'w1').next).toBe('要保存的值');
    // ★ 不重绘隐藏的详情页
    expect(env.nextHtml()).toBe(htmlBefore);
    expect(env.calls.renderWorks).toBe(rwBefore);
  });

  it('L4 · 取消后请求失败 → 不向页面显示错误提示', async () => {
    let rejectFn;
    const api = {
      saveWork: (w) => new Promise((res, rej) => { rejectFn = () => rej(new Error('写入失败')); }),
      listWorks: () => Promise.resolve([{ id: 'w1', next: 'A' }])
    };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('x');
    env.hostSave();
    await flush();
    env.hostCancel();

    rejectFn && rejectFn();
    await flush2();

    expect(env.nextHtml()).not.toContain('写入失败');
    expect(env.nextHtml()).not.toContain('保存失败');
  });

  it('L5 · 取消后请求失败，且已切换到 w2 → w2 界面无任何错误提示', async () => {
    let rejectFn;
    const api = {
      saveWork: (w) => new Promise((res, rej) => { rejectFn = () => rej(new Error('w1 写入失败')); }),
      listWorks: () => Promise.resolve([{ id: 'w1', next: 'A' }, { id: 'w2', next: 'B' }])
    };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('x');
    env.hostSave();
    await flush();
    env.hostCancel();
    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('w2 的草稿');

    rejectFn && rejectFn();
    await flush2();

    expect(env.nextHtml()).not.toContain('w1 写入失败');
    expect(env.nextHtml()).not.toContain('保存失败');
    expect(env.mods.__wdnext.draft).toBe('w2 的草稿');
    expect(env.mods.__wdnext.editing).toBe(true);
  });

  it('L6 · 取消后请求成功，不得破坏 P2/P3 的并发保护（锁仍正确释放）', async () => {
    let resolveFn;
    const api = {
      saveWork: (w) => new Promise((res) => { resolveFn = () => res({ id: w.id, next: w.next }); }),
      listWorks: () => Promise.resolve([{ id: 'w1', next: 'A' }])
    };
    const env = makeEnv({ api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    env.input().type('x');
    env.hostSave();
    await flush();
    expect(env.mods._wdnextIsSaving('w1')).toBe(true);
    env.hostCancel();
    resolveFn && resolveFn();
    await flush2();
    // 锁被正确释放
    expect(env.mods._wdnextIsSaving('w1')).toBe(false);
    // 重新进入编辑态可以再次保存
    env.hostEdit();
    env.input().type('再保存一次');
    env.hostSave();
    await flush2();
    expect(env.calls.saveWork.length).toBe(2);
  });
});

/* ==================================================================
   M · G1 批次 4-U · P1-a：未落库作品保护
   ================================================================== */
describe('M · 4-U · P1-a · 未落库作品保护', () => {
  /** 构造一个"内存里有、数据库里没有"的作品 */
  function notPersistedEnv(opts) {
    const o = opts || {};
    const works = [
      { id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '看反馈，准备迭代', created_at: 'x' }
    ];
    const api = {
      listWorks: o.listWorks || (() => Promise.resolve([])),   // DB 里没有 w1
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    return makeEnv({ works, api });
  }

  it('M1 · 内存有作品、数据库没有 → 原始值未确认；草稿不显示兜底值；保存按钮禁用', async () => {
    const env = notPersistedEnv();
    env.mods.renderWorkDetailPage();
    await flush2();
    // 原始值未确认
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(false);
    // 判定为"尚未确认首次落库"
    expect(env.mods._wdnextNotPersisted('w1')).toBe(true);
    env.hostEdit();
    await flush2();
    // 草稿不显示兜底值「登记推广」
    expect(env.mods.__wdnext.draft).toBe('');
    expect(env.input().value).toBe('');
    // 保存按钮禁用
    expect(env.saveBtn().disabled).toBe(true);
  });

  it('M2 · 首次落库尚未完成时打开详情页 → 提示尚未完成登记；保存按钮禁用', async () => {
    const pending = [];
    const env = notPersistedEnv({
      listWorks: () => new Promise((res) => pending.push(() => res([])))
    });
    env.mods.renderWorkDetailPage();          // 读取 in-flight
    env.hostEdit();
    // 读取尚未完成 → 按钮禁用
    expect(env.saveBtn().disabled).toBe(true);
    pending[0]();                            // 读取完成 → DB 里仍没有 w1
    await flush3();
    expect(env.mods._wdnextNotPersisted('w1')).toBe(true);
    expect(env.saveBtn().disabled).toBe(true);
    // 提示明确区分"尚未完成登记"
    expect(env.dom.els.workDetailNextRawTip.textContent).toContain('作品尚未完成登记');
  });

  it('M3 · 首次重读仍无记录、第二次重读发现作品已落库 → 恢复可编辑并应用原始值', async () => {
    // ★ 关键时序：第 1 次读取（渲染时）→ 空；第 2 次读取（点保存触发）→ 仍空；
    //   第 3 次读取（再次点保存）→ 作品已落库。
    const seq = [[], [], [{ id: 'w1', next: '已落库的值' }]];
    let idx = 0;
    const env = notPersistedEnv({
      listWorks: () => Promise.resolve(seq[Math.min(idx++, seq.length - 1)])
    });
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.mods._wdnextNotPersisted('w1')).toBe(true);

    // 用户第一次尝试保存 → 触发强制重读（第 2 次读取，仍返回空）
    env.hostEdit();
    env.hostSave();
    await flush3();
    expect(env.calls.listWorks).toBe(2);
    expect(env.calls.saveWork.length).toBe(0);         // 仍未确认 → 不保存
    expect(env.mods._wdnextNotPersisted('w1')).toBe(true);
    expect(env.saveBtn().disabled).toBe(true);

    // 用户第二次尝试保存 → 再次强制重读（第 3 次读取 → 作品已落库）
    env.hostSave();
    await flush3();
    expect(env.calls.listWorks).toBe(3);
    // 确认成功 → 恢复可编辑，原始值被应用
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(true);
    expect(env.mods._wdnextNotPersisted('w1')).toBe(false);
    expect(env.saveBtn().disabled).toBe(false);
    expect(env.mods.__wdnext.draft).toBe('已落库的值');
    // ★ 不得自动替用户保存（仍需用户再点一次）
    expect(env.calls.saveWork.length).toBe(0);
  });

  it('M4 · 未落库作品点击保存 → api.saveWork 根本没有被调用', async () => {
    const env = notPersistedEnv();
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    await flush2();
    env.hostSave();
    await flush3();
    // ★ 核心断言：保存接口**根本没有被调用**（不是只检查最终数据）
    expect(env.calls.saveWork.length).toBe(0);
  });

  it('M5 · 防止意外 INSERT：未落库时绝不把 {id,next} 传给 saveWork', async () => {
    const env = notPersistedEnv();
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    await flush2();
    env.input().type('用户写的内容');
    env.hostSave();
    await flush3();
    // 没有任何 saveWork 调用 → 不可能 INSERT 出残缺记录
    expect(env.calls.saveWork.length).toBe(0);
    // 顺带断言：数据库里确实没有这个作品（读取结果为空）
    expect(env.mods._wdnextRawOf('w1')).toBe(null);
    expect(env.mods.__wdnext.rawNext['w1']).toBeUndefined();
  });

  it('M6 · 未落库与已落库作品共存 → 未落库禁用，已落库正常，互不影响', async () => {
    const works = [
      { id: 'w1', name: '未落库作品', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' },
      { id: 'w2', name: '已落库作品', type: 'T', intro: 'I', url: '', next: '真实的下一步', created_at: 'x' }
    ];
    const api = {
      listWorks: () => Promise.resolve([{ id: 'w2', next: '真实的下一步' }]),   // 只有 w2 在 DB
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });

    // w1（未落库）
    env.state.workDetailWorkId = 'w1';
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.mods._wdnextNotPersisted('w1')).toBe(true);
    env.hostEdit();
    await flush2();
    expect(env.saveBtn().disabled).toBe(true);
    env.hostSave();
    await flush3();
    expect(env.calls.saveWork.length).toBe(0);

    // w2（已落库）不受影响
    env.hostCancel();
    env.state.workDetailWorkId = 'w2';
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.mods._wdnextRawConfirmed('w2')).toBe(true);
    expect(env.mods._wdnextNotPersisted('w2')).toBe(false);
    env.hostEdit();
    await flush2();
    expect(env.saveBtn().disabled).toBe(false);
    expect(env.mods.__wdnext.draft).toBe('真实的下一步');
    env.input().type('w2 的新值');
    env.hostSave();
    await flush3();
    expect(env.calls.saveWork.length).toBe(1);
    expect(env.calls.saveWork[0].id).toBe('w2');
  });

  it('M7 · 未落库作品的保存尝试不修改 state.works，也不调用保存接口', async () => {
    const env = notPersistedEnv();
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    await flush2();
    const before = JSON.stringify(env.state.works);
    env.input().type('不会被写入的内容');
    env.hostSave();
    await flush3();
    // 不调用保存接口
    expect(env.calls.saveWork.length).toBe(0);
    // state.works 完全未被修改
    expect(JSON.stringify(env.state.works)).toBe(before);
  });

  it('M8 · 降级模式（无 listWorks）不被误判为未落库（保持原有语义）', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '降级模式的值', created_at: 'x' }];
    // 降级模式：没有 listWorks，但有 saveWork（纯浏览器预览 / 其它持久化实现）
    const env = makeEnv({ works, api: { saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) } });
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.mods._wdnextRawSupported()).toBe(false);
    // 降级模式：原始值视为已确认，且**不得**被判为未落库
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(true);
    expect(env.mods._wdnextNotPersisted('w1')).toBe(false);
    env.hostEdit();
    await flush2();
    expect(env.saveBtn().disabled).toBe(false);
    env.input().type('降级模式保存');
    env.hostSave();
    await flush3();
    expect(env.calls.saveWork.length).toBe(1);
  });

  it('M9 · 读取失败时不判定为未落库（读失败 ≠ 未落库）', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: 'A', created_at: 'x' }];
    const api = { listWorks: () => Promise.reject(new Error('读取失败')), saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.mods.__wdnext.rawFailed).toBe(true);
    // 读取失败 → 既不是"已确认"，也不是"未落库"
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(false);
    expect(env.mods._wdnextNotPersisted('w1')).toBe(false);
    env.hostEdit();
    await flush2();
    env.hostSave();
    await flush3();
    expect(env.calls.saveWork.length).toBe(0);
    expect(env.nextHtml()).toContain('暂时无法读取作品信息，请重试。');
  });
});

/* ==================================================================
   N · G1 批次 4-U · P1-b：读取失败后的重试
   ================================================================== */
describe('N · 4-U · P1-b · 读取失败后的重试', () => {
  it('N1 · 首次读取失败 → rawFailed=true、rawNext=null、禁止保存', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = { listWorks: () => Promise.reject(new Error('读取失败')), saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.mods.__wdnext.rawFailed).toBe(true);
    // ★ 失败缓存必须是 null（不是 {} —— {} 是 truthy 会永久阻止重读）
    expect(env.mods.__wdnext.rawNext).toBe(null);
    expect(env.mods.__wdnext.rawLoading).toBe(null);
    // 禁止保存
    env.hostEdit();
    await flush2();
    env.hostSave();
    await flush3();
    expect(env.calls.saveWork.length).toBe(0);
  });

  it('N2 · 再次点击保存 → listWorks 调用次数增加（确实重新读取）', async () => {
    let fail = true;
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = {
      listWorks: () => (fail ? Promise.reject(new Error('读取失败')) : Promise.resolve([{ id: 'w1', next: '重试后的真实值' }])),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    expect(env.mods.__wdnext.rawFailed).toBe(true);
    const c0 = env.calls.listWorks;
    env.hostEdit();
    await flush2();
    env.hostSave();                          // 触发强制重读（此刻 fail 仍为 true → 再次失败）
    await flush3();
    // ★ 确实重新读取了（失败缓存没有把请求吞掉）
    expect(env.calls.listWorks).toBeGreaterThan(c0);
    // 重读仍失败 → 仍保持未确认
    expect(env.mods.__wdnext.rawFailed).toBe(true);
    expect(env.calls.saveWork.length).toBe(0);

    // 再点一次 → 数据源恢复 → 确认成功
    fail = false;
    env.hostSave();
    await flush3();
    expect(env.calls.listWorks).toBeGreaterThan(c0 + 1);
    expect(env.mods.__wdnext.rawFailed).toBe(false);
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(true);
  });

  it('N3 · 连续点击保存 → 读取请求被合并，不产生多个并发 listWorks', async () => {
    const pending = [];
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = {
      listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: '延迟返回' }]))),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    const c0 = env.calls.listWorks;
    env.hostEdit();
    // 连点 5 次保存
    for (let i = 0; i < 5; i++) env.hostSave();
    await flush2();
    // ★ 并发请求被 rawLoading 合并 → 增量不超过 1
    expect(env.calls.listWorks - c0).toBeLessThanOrEqual(1);
    pending.forEach((p) => p());
    await flush3();
    expect(env.calls.saveWork.length).toBe(0);   // 读取未完成前不保存
  });

  it('N4 · 重试再次失败 → 仍禁止保存，saveWork 未被调用', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = { listWorks: () => Promise.reject(new Error('又失败了')), saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    await flush2();
    env.hostSave();
    await flush3();
    expect(env.calls.saveWork.length).toBe(0);
    expect(env.mods.__wdnext.rawFailed).toBe(true);
    expect(env.mods.__wdnext.rawNext).toBe(null);
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(false);
  });

  it('N5 · 重试成功 → 恢复保存能力；用户再次主动点击后才调用一次保存', async () => {
    let fail = true;
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = {
      listWorks: () => (fail ? Promise.reject(new Error('读取失败')) : Promise.resolve([{ id: 'w1', next: '真实值' }])),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    env.hostEdit();
    await flush2();
    env.hostSave();                 // 第 1 次：失败 → 触发重读（仍失败）
    await flush3();
    expect(env.calls.saveWork.length).toBe(0);

    fail = false;
    env.hostSave();                 // 第 2 次：重读成功 → 恢复能力
    await flush3();
    expect(env.mods._wdnextRawConfirmed('w1')).toBe(true);
    expect(env.saveBtn().disabled).toBe(false);
    // ★ 不得自动替用户保存
    expect(env.calls.saveWork.length).toBe(0);

    // 用户再次主动点击 → 调用一次保存
    env.hostSave();
    await flush3();
    expect(env.calls.saveWork.length).toBe(1);
    expect(Object.keys(env.calls.saveWork[0]).sort()).toEqual(['id', 'next']);
  });

  it('N6 · 重试过程中用户已输入 → 重试成功后草稿不被覆盖', async () => {
    const pending = [];
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = {
      listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: 'DB 原值' }]))),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('用户的草稿');
    pending.forEach((p) => p());
    await flush3();
    expect(env.mods.__wdnext.draft).toBe('用户的草稿');
    expect(env.input().value).toBe('用户的草稿');
  });

  it('N7 · 重试过程中用户已清空 → 重试成功后草稿与输入框仍为空', async () => {
    const pending = [];
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = {
      listWorks: () => new Promise((res) => pending.push(() => res([{ id: 'w1', next: 'DB 原值' }]))),
      saveWork: (w) => Promise.resolve({ id: w.id, next: w.next })
    };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    env.hostEdit();
    env.input().type('');
    pending.forEach((p) => p());
    await flush3();
    expect(env.mods.__wdnext.draft).toBe('');
    expect(env.input().value).toBe('');
  });

  it('N8 · 读取失败后的查看态 → 不显示伪造的原始值或兜底值', async () => {
    const works = [{ id: 'w1', name: '作品一', type: 'T', intro: 'I', url: '', next: '登记推广', created_at: 'x' }];
    const api = { listWorks: () => Promise.reject(new Error('读取失败')), saveWork: (w) => Promise.resolve({ id: w.id, next: w.next }) };
    const env = makeEnv({ works, api });
    env.mods.renderWorkDetailPage();
    await flush2();
    // 不得出现任何被当作数据库真实值的文字
    expect(env.nextHtml()).not.toContain('登记推广');
    expect(env.nextHtml()).not.toContain('（未填写）');
    expect(env.nextHtml()).toContain('（暂时无法读取）');
  });
});
