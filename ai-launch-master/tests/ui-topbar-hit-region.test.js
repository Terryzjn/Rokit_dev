// Rokit · 顶栏拖动区 / 命中区回归测试（ROKIT-UI-HIT-TESTING-FIX-001）
// 背景：.topbar 曾为 .shell 内 position:sticky，Chromium 原生 draggable region 在滚动后
// 会错位甚至清空，且顶栏只覆盖 .shell 居中宽度。
// 这里解析 index.html 的最终样式 / 标记 / 同步脚本，校验：
//   1. topbar 全宽 fixed 固定（不随滚动移动、不被滚动后清空）；
//   2. .shell 用 --titlebar-h 为固定顶栏预留高度，视觉布局不被遮挡；
//   3. drag 与 no-drag 边界：品牌区可拖，顶部所有按钮及其图标都可点；
//   4. --titlebar-h 随顶栏高度变化（窄窗口两行 / 窗口缩放）实时同步。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// ---------- 提取 style 与顶栏 DOM ----------
const styleBlocks = [];
const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/g;
let sm;
while ((sm = styleRe.exec(html))) styleBlocks.push(sm[1]);
const css = styleBlocks.join('\n');
const cssClean = css.replace(/\/\*[\s\S]*?\*\//g, '');

const tbStart = html.indexOf('<div class="topbar" id="titleBar">');
const tbEnd = html.indexOf('<div class="rail" id="railBox">', tbStart);
const topbarHtml = tbStart >= 0 && tbEnd > tbStart ? html.slice(tbStart, tbEnd) : '';

function lastRule(selector) {
  // 只匹配顶层规则（源文件顶层规则缩进为 2 个空格），避免误取 @media 里的同名覆盖
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|\\n)  ' + esc + '\\s*\\{([^}]*)\\}', 'g');
  let m;
  let last = null;
  while ((m = re.exec(cssClean))) last = m[1];
  return last || '';
}

function findBraceBlock(text, marker) {
  const start = text.indexOf(marker);
  if (start < 0) return '';
  const open = text.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return '';
}

const topbarRule = lastRule('.topbar');
const shellRule = lastRule('.shell');

// 解析顶栏里所有元素及其祖先链（极简 HTML 解析，仅用于本测试的固定标记）
function parseTopbarElements(src) {
  const clean = src.replace(/<!--[\s\S]*?-->/g, '').replace(/<br\s*\/?>/g, '');
  const stack = [];
  const all = [];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(clean))) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    const attrs = m[3] || '';
    const idMatch = attrs.match(/\bid="([^"]*)"/);
    const classMatch = attrs.match(/\bclass="([^"]*)"/);
    const el = {
      tag,
      id: idMatch ? idMatch[1] : '',
      classes: classMatch ? classMatch[1].split(/\s+/).filter(Boolean) : [],
      ancestors: stack.map((s, idx) => ({
        tag: s.tag,
        id: s.id,
        classes: s.classes.slice(),
        ancestors: stack.slice(0, idx).map((p) => ({ tag: p.tag, id: p.id, classes: p.classes.slice(), ancestors: [] })),
      })),
    };
    all.push(el);
    if (tag !== 'input' && tag !== 'img' && tag !== 'line' && tag !== 'rect' && tag !== 'path' && tag !== 'circle' && tag !== 'polyline') {
      stack.push(el);
    }
  }
  return all;
}

function hasClass(el, cls) { return el.classes.includes(cls); }
function hasAncestor(el, pred) { return el.ancestors.some(pred); }

// 判断元素是否匹配 topbar 的 no-drag 规则（按当前选择器集）
const noDragSelectors = [];
const dragSelectors = [];
const regionRe = /([^{}]+)\{([^}]*)\-webkit-app-region\s*:\s*(drag|no-drag)([^}]*)\}/g;

let rm;
while ((rm = regionRe.exec(cssClean))) {
  const selectors = rm[1].split(',').map((s) => s.trim()).filter(Boolean);
  (rm[3] === 'drag' ? dragSelectors : noDragSelectors).push(...selectors);
}

function matchesNoDrag(el) {
  // 支持本文件的固定选择器形态：.topbar button / .topbar .cls / .topbar .cls *
  if (el.tag === 'button' && noDragSelectors.includes('.topbar button')) return true;
  for (const sel of noDragSelectors) {
    let m = sel.match(/^\.topbar\s+\.([\w-]+)$/);
    if (m && hasClass(el, m[1])) return true;
    m = sel.match(/^\.topbar\s+\.([\w-]+)\s+\*$/);
    if (m && hasAncestor(el, (a) => hasClass(a, m[1]))) return true;
  }
  return false;
}

function effectiveRegion(el) {
  // no-drag 选择器命中自身或任一祖先（按钮内 svg/path 等图标随按钮退出拖动区）
  if (matchesNoDrag(el) || hasAncestor(el, matchesNoDrag)) return 'no-drag';
  // 顶栏及其余空白区域由 .topbar 的 drag 规则覆盖
  if (dragSelectors.includes('.topbar')) return 'drag';
  return 'none';
}

const topbarEls = parseTopbarElements(topbarHtml);
const topbarButtons = topbarEls.filter((e) => e.tag === 'button');
const topbarIcons = topbarEls.filter((e) => e.tag === 'svg' || e.tag === 'path' || e.tag === 'line' || e.tag === 'rect' || e.tag === 'circle' || e.tag === 'polyline');

describe('顶栏命中修复 · 全宽固定顶栏与占位', () => {
  it('顶栏使用全宽 position:fixed 固定在视口顶部（不再使用 sticky）', () => {
    expect(topbarRule).toBeTruthy();
    expect(topbarRule).toMatch(/(?:^|;)position:fixed(?:;|$)/);
    expect(topbarRule).not.toMatch(/position:sticky/);
    expect(topbarRule).toMatch(/(?:^|;)top:0(?:;|$)/);
    expect(topbarRule).toMatch(/(?:^|;)left:0(?:;|$)/);
    expect(topbarRule).toMatch(/(?:^|;)right:0(?:;|$)/);
    // 跨滚动保持更稳定的层级与不透明背景，避免内容透出影响拖动 / 点击
    expect(topbarRule).toMatch(/(?:^|;)z-index:80(?:;|$)/);
    expect(topbarRule).toMatch(/background:var\(--bg\)/);
    // 横向内容区与原 .shell 内容宽 928px 对齐；窄窗口保留 16px 边距
    expect(topbarRule).toMatch(/padding:28px\s+max\(16px,\s*calc\(\(100% - 928px\)\s*\/\s*2\)\)\s+8px/);
  });

  it('顶栏在任意滚动位置几何不变（fixed top:0；媒体查询不改回 sticky）', () => {
    const mediaBlock = findBraceBlock(cssClean, '@media (max-width:900px)');
    expect(mediaBlock).toContain('grid-template-areas');
    const mediaTopbarRe = /\.topbar\s*\{([^}]*)\}/g;
    let mm;
    let mediaTopbarRules = 0;
    while ((mm = mediaTopbarRe.exec(mediaBlock))) {
      mediaTopbarRules++;
      expect(mm[1]).not.toMatch(/position\s*:/);
      expect(mm[1]).not.toMatch(/-webkit-app-region/);
    }
    expect(mediaTopbarRules).toBeGreaterThanOrEqual(1);
    // 模拟不同 scrollY：fixed top:0 的落点始终为视口 y=0
    const topCss = topbarRule.match(/(?:^|;)top:(-?\d+(?:\.\d+)?)(?:px)?(?:;|$)/);
    expect(topCss && Number(topCss[1])).toBe(0);
    for (const scrollY of [0, 100, 500, 986, 0]) {
      const viewportTop = Number(topCss[1]) + (topbarRule.includes('position:fixed') ? 0 : scrollY);
      expect(viewportTop).toBe(0);
    }
  });

  it('滚动返回顶部后顶栏按钮仍处于最上层且可点击（fixed + z-index + 绑定未丢失）', () => {
    // fixed + z-index:80：内容滚动经过顶栏下方时不会盖住按钮命中区
    expect(topbarRule).toMatch(/(?:^|;)z-index:80(?:;|$)/);
    // 顶栏永不隐藏 / 不关闭指针事件；按钮无 disabled
    expect(cssClean).not.toMatch(/\.topbar[^{}]*\{[^}]*pointer-events\s*:\s*none/);
    expect(cssClean).not.toMatch(/\.topbar[^{}]*\{[^}]*display\s*:\s*none/);
    expect(cssClean).not.toMatch(/\.topbar[^{}]*\{[^}]*visibility\s*:\s*hidden/);
    expect(topbarHtml).not.toMatch(/<button[^>]*\bdisabled\b/);
    // 模拟「滚动到底再回顶」的序列：顶栏视口顶部恒为 0，按钮命中区不随 scrollY 清空
    const topV = Number(topbarRule.match(/(?:^|;)top:(-?\d+(?:\.\d+)?)(?:px)?(?:;|$)/)[1]);
    for (const scrollY of [0, 896, 0]) {
      expect(topV).toBe(0);
      expect(topbarRule).toContain('position:fixed');
      expect(scrollY).toBeGreaterThanOrEqual(0);
    }
    // 窗口控制按钮的 click 绑定在初始化时完成，不依赖滚动状态
    expect(html).toMatch(/minBtn\s*&&\s*minBtn\.addEventListener\('click'/);
    expect(html).toMatch(/maxBtn\s*&&\s*maxBtn\.addEventListener\('click'/);
    expect(html).toMatch(/closeBtn\s*&&\s*closeBtn\.addEventListener\('click'/);
    expect(html).toContain('initWindowControls();');
  });

  it('.shell 用 --titlebar-h 为固定顶栏预留高度，且有 118px 回退值', () => {
    expect(shellRule).toBeTruthy();
    expect(shellRule).toMatch(/padding:calc\(var\(--titlebar-h,\s*118px\)\s*\+\s*16px\)\s+16px\s+64px/);
    expect(shellRule).not.toMatch(/position\s*:/);
    // fixed 定位不能被祖先的 transform/filter/perspective/contain 改变包含块
    expect(shellRule).not.toMatch(/transform|filter|perspective|contain|will-change/);
    expect(lastRule('body')).not.toMatch(/transform\s*:|filter\s*:|perspective\s*:|contain\s*:/);
  });

  it('--titlebar-h 同步脚本随启动、resize 与顶栏尺寸变化实时更新', () => {
    const startIdx = html.indexOf('function syncTitlebarHeight(){');
    expect(startIdx).toBeGreaterThan(0);
    const endMarker = '} catch(_e){}\n  }\n';
    const endIdx = html.indexOf(endMarker, startIdx);
    expect(endIdx).toBeGreaterThan(startIdx);
    const code = html.slice(startIdx, endIdx + endMarker.length);
    expect(code).toContain('syncTitlebarHeight();');
    expect(code).toContain("addEventListener('resize', syncTitlebarHeight)");
    expect(code).toContain('new ResizeObserver(syncTitlebarHeight).observe(titleBarEl)');

    function runSync(initialHeight, barExists = true) {
      let height = initialHeight;
      let prop = { name: null, value: null };
      const listeners = {};
      const observed = [];
      let observerCb = null;
      const bar = { getBoundingClientRect: () => ({ height }) };
      const sandbox = {
        document: {
          getElementById: (id) => (barExists && id === 'titleBar' ? bar : null),
          documentElement: { style: { setProperty: (name, value) => { prop = { name, value }; } } },
        },
        window: { addEventListener: (type, fn) => { listeners[type] = fn; } },
        ResizeObserver: function (cb) { observerCb = cb; this.observe = (el) => observed.push({ cb, el }); },
      };
      vm.runInNewContext(code, sandbox);
      return {
        get prop() { return prop; },
        listeners,
        observed,
        setHeight: (h) => { height = h; },
        triggerResize: () => listeners.resize && listeners.resize(),
        triggerObserver: () => observerCb && observerCb(),
      };
    }

    const env = runSync(118.46875);
    expect(env.prop).toEqual({ name: '--titlebar-h', value: '118.46875px' });
    expect(env.observed).toHaveLength(1);

    // 窗口变窄进入 ≤900px 两行顶栏，高度变大
    env.setHeight(146.5);
    env.triggerObserver();
    expect(env.prop.value).toBe('146.5px');

    // 窗口尺寸变化时 resize 也兜底同步
    env.setHeight(118.46875);
    env.triggerResize();
    expect(env.prop.value).toBe('118.46875px');

    // 顶栏不存在 / 高度为 0 时不写属性、不抛错
    const missing = runSync(100, false);
    expect(missing.prop).toEqual({ name: null, value: null });
    const zero = runSync(0);
    expect(zero.prop).toEqual({ name: null, value: null });
  });
});

describe('顶栏命中修复 · drag / no-drag 边界与顶部按钮可点', () => {
  it('drag 规则覆盖 topbar 与品牌区；no-drag 规则覆盖按钮、导航、右侧区与窗口控制区', () => {
    expect(dragSelectors).toEqual(expect.arrayContaining(['.topbar', '.topbar .brand', '.topbar .brand *']));
    expect(noDragSelectors).toEqual(expect.arrayContaining([
      '.topbar button',
      '.topbar .wc-ctrls', '.topbar .wc-ctrls *',
      '.topbar .navtab', '.topbar .navtab *',
      '.topbar .topbar-right', '.topbar .topbar-right *',
    ]));
    // topbar 本身与 brand 不得被设为 no-drag，否则空白处拖不动
    expect(topbarRule).not.toMatch(/-webkit-app-region\s*:\s*no-drag/);
    const dragRuleMatch = cssClean.match(/\.topbar,\.topbar \.brand,\.topbar \.brand \*\{[^}]*-webkit-app-region:drag[^}]*\}/);
    expect(dragRuleMatch).toBeTruthy();
  });

  it('顶部全部 10 个带 id 按钮 + 命令面板按钮都在 #titleBar 内，且实际命中元素均为 no-drag', () => {
    const ids = topbarButtons.map((b) => b.id).filter(Boolean);
    expect(ids).toEqual(expect.arrayContaining([
      'tabFlow', 'tabDash', 'tabChannels', 'tabWorks',
      'themeToggle', 'gearBtn', 'msgBellBtn', 'wcMin', 'wcMax', 'wcClose',
    ]));
    expect(topbarButtons.length).toBeGreaterThanOrEqual(11);

    for (const btn of topbarButtons) {
      // 按钮本身有独立命中区
      expect(effectiveRegion(btn)).toBe('no-drag');
      // 按钮内部的 svg / path / line 等图标也必须是 no-drag，否则点到图标会变成拖窗（见下方循环）
    }

    const nonBrandIcons = topbarIcons.filter((i) => !hasAncestor(i, (a) => hasClass(a, 'brand')));
    expect(nonBrandIcons.length).toBeGreaterThan(0);
    for (const icon of nonBrandIcons) {
      expect(effectiveRegion(icon)).toBe('no-drag');
    }

    // 品牌区（含 logo 与标题）保持可拖动
    const brand = topbarEls.find((e) => hasClass(e, 'brand'));
    expect(brand).toBeTruthy();
    expect(effectiveRegion(brand)).toBe('drag');
    const brandIcons = topbarIcons.filter((i) => hasAncestor(i, (a) => hasClass(a, 'brand')));
    expect(brandIcons.length).toBeGreaterThan(0);
    for (const icon of brandIcons) expect(effectiveRegion(icon)).toBe('drag');

    // topbar 空白间隙可拖动
    const topbarSelf = topbarEls.find((e) => e.classes.includes('topbar'));
    expect(effectiveRegion(topbarSelf)).toBe('drag');

    // 右侧区 / 窗口控制区里的非按钮元素不误拖
    const dot = topbarEls.find((e) => hasClass(e, 'byok-dot'));
    expect(dot).toBeTruthy();
    expect(effectiveRegion(dot)).toBe('no-drag');
  });
});
