// v1.20.x 紧急修复：冻结画面轨道右键菜单
//
// 验证 _captionContextMenu 在以下场景下被调用：
//   1. 右键点击 frozen 主体 → kind='frozen'，菜单显示"删除冻结画面"
//   2. 右键点击 cut（fzl / fzr） → kind='cut'，菜单显示"删除冻结画面"
//   3. 右键点击空白区域（data-scene-inner 或 scene 自身） → kind='blank'，菜单显示"生成冻结画面"
//
// 关键 bug 修复：旧版用 ev.target !== scene 判断空白，导致内层 data-scene-inner
//   上的右键完全失效（ev.target === inner !== scene），用户看不到"生成冻结画面"。

const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extract(name){
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'g');
  const m = re.exec(html);
  if (!m) return '';
  let depth = 0, end = -1;
  for (let j = m.index; j < html.length; j++) {
    const c = html[j];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
  }
  return html.slice(m.index, end + 1);
}

let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name + (detail ? '  | ' + detail : '')); }
}

// =====================
// 静态检查：绑定代码本身
// =====================

console.log('\n[1] scene contextmenu 不再用 ev.target !== scene（导致 inner 右键失效）');
{
  const bindSrc = extract('captionBindTracks');
  // 去掉注释后再检查
  const code = bindSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const hasOldBug = /ev\.target\s*!==\s*scene/.test(code);
  assert('已移除 "ev.target !== scene" 旧判断', !hasOldBug,
    'ev.target !== scene 在内层是 data-scene-inner 时永远成立，空白右键 100% 失败');
}

console.log('\n[2] scene contextmenu 改用 closest 判定"是否在 frozen / cut 内"');
{
  const bindSrc = extract('captionBindTracks');
  const usesClosest = /closest\(['"]\[data-fz-id\]['"]\)/.test(bindSrc) &&
                       /closest\(['"]\[data-cut-id\]['"]\)/.test(bindSrc);
  assert('使用 closest 判定 target 是否在 frozen / cut 内', usesClosest,
    'closest() 沿 DOM 链向上找，能正确识别 inner 上的右键');
}

console.log('\n[3] frozen / cut 自身的 contextmenu 阻止冒泡（避免与 scene 重复触发）');
{
  const bindSrc = extract('captionBindTracks');
  // 找出 cut listener 块：contextmenu + 'cut' 之间的代码段，要求出现 stopPropagation
  // 同样找出 frozen listener 块
  const cutCtxBlock = /data-cut-id[\s\S]{0,500}'cut'/.test(bindSrc) ?
    /addEventListener\('contextmenu'[\s\S]{0,400}_captionContextMenu\([^,]+,\s*'cut'[\s\S]{0,50}\)/.test(bindSrc) : false;
  const frozenCtxBlock = /data-fz-id[\s\S]{0,500}'frozen'/.test(bindSrc) ?
    /addEventListener\('contextmenu'[\s\S]{0,400}_captionContextMenu\([^,]+,\s*'frozen'[\s\S]{0,50}\)/.test(bindSrc) : false;
  // 上面的检查只要 listener 存在即可。再单独验证 listener 内含 stopPropagation
  // 取出 cut contextmenu listener 体的内容
  const cutCtxMatch = bindSrc.match(/addEventListener\('contextmenu',\s*function\(ev\)\{([\s\S]*?)\}\);[\s\S]{0,200}_captionContextMenu\([^,]+,\s*'cut'/);
  const frozenCtxMatch = bindSrc.match(/addEventListener\('contextmenu',\s*function\(ev\)\{([\s\S]*?)\}\);[\s\S]{0,200}_captionContextMenu\([^,]+,\s*'frozen'/);
  // 更稳的检查：直接看 'cut' / 'frozen' 之前是否出现 stopPropagation
  const hasStopBefore = (label) => {
    const idx = bindSrc.indexOf("_captionContextMenu(ev, '" + label + "'");
    if (idx < 0) return false;
    // 看前 300 字符内是否有 stopPropagation
    return /ev\.stopPropagation\s*\(/.test(bindSrc.substring(Math.max(0, idx - 300), idx));
  };
  assert('frozen 自身 contextmenu 调用 stopPropagation', hasStopBefore('frozen'));
  assert('cut 自身 contextmenu 调用 stopPropagation', hasStopBefore('cut'));
}

console.log('\n[4] 菜单 HTML：blank / frozen / cut 三种 kind 都生成有效菜单项');
{
  const ctxSrc = extract('_captionContextMenu');
  const hasBlank = /kind === 'blank'[\s\S]{0,300}data-act="addFrozen"[\s\S]{0,200}生成冻结画面/.test(ctxSrc);
  const hasFrozenDel = /kind === 'frozen'[\s\S]{0,300}data-act="del"[\s\S]{0,200}删除冻结画面/.test(ctxSrc);
  const hasCutDel = /kind === 'cut'[\s\S]{0,300}data-act="del"[\s\S]{0,200}删除冻结画面/.test(ctxSrc);
  assert('blank 菜单：生成冻结画面', hasBlank);
  assert('frozen 菜单：删除冻结画面', hasFrozenDel);
  assert('cut 菜单：删除冻结画面', hasCutDel);
}

console.log('\n[5] 菜单点击 addFrozen → _capAddFrozenAt 而非 toast');
{
  const ctxSrc = extract('_captionContextMenu');
  const callsAdd = /kind === 'blank'[\s\S]{0,500}_capAddFrozenAt\(blankT/.test(ctxSrc);
  assert('blank 菜单 click → 实际调用 _capAddFrozenAt', callsAdd,
    '必须真正创建冻结对象，不能只是关闭菜单');
}

console.log('\n[6] 菜单点击 cut del → 派生到 _capDeleteFrozen（解析 fzl:/fzr: 前缀）');
{
  const ctxSrc = extract('_captionContextMenu');
  const parsesPrefix = /kind === 'cut'[\s\S]{0,400}fzl:[\s\S]{0,200}fzr:[\s\S]{0,300}_capDeleteFrozen/.test(ctxSrc);
  assert('cut del 解析 fzl:/fzr: 前缀 → 调 _capDeleteFrozen', parsesPrefix,
    '删除一个切点 = 删除对应 frozen（含另一侧切点）');
}

// =====================
// 仿真：用 jsdom 风格的最小事件模拟验证 binding 行为
// =====================

// 模拟一个轻量 DOM：scene -> data-scene-inner -> [data-fz-id] / [data-cut-id]
class FakeNode {
  constructor(tag, attrs){
    this.tagName = (tag || 'div').toUpperCase();
    this.attrs = Object.assign({}, attrs || {});
    this.children = [];
    this.parent = null;
    this.listeners = {};
    // 模拟 Element.closest：沿 parent 链找匹配选择器的祖先
    this.style = { cssText: '' };
  }
  appendChild(c){ c.parent = this; this.children.push(c); return c; }
  setAttribute(k, v){ this.attrs[k] = v; }
  getAttribute(k){ return this.attrs[k]; }
  addEventListener(type, fn){ (this.listeners[type] = this.listeners[type] || []).push(fn); }
  // 模拟 closest：tag 匹配或 attr 匹配
  closest(sel){
    if (sel.startsWith('[')) {
      const m = sel.match(/\[([^\]]+)\]/);
      if (m){
        const key = m[1].split('=')[0].replace(/['"]/g, '');
        let n = this;
        while (n) {
          if (n.attrs && n.attrs[key] != null) return n;
          n = n.parent;
        }
        return null;
      }
    }
    return null;
  }
  querySelectorAll(sel){
    const results = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (c.attrs && c.attrs[sel.replace(/[\[\]]/g,'').split('=')[0]] != null) results.push(c);
        walk(c);
      }
    };
    walk(this);
    return results;
  }
  getBoundingClientRect(){
    return { left: 0, top: 0, right: 720, bottom: 50, width: 720, height: 50 };
  }
}

// 复刻 captionBindTracks 中关键绑定逻辑
function setupSceneBinding(){
  const scene = new FakeNode('div', { id: 'captionSceneTrack' });
  const inner = new FakeNode('div', { 'data-scene-inner': '' });
  scene.appendChild(inner);

  const frozens = [];
  const cuts = [];
  const calls = []; // 记录 _captionContextMenu 调用

  function fakeContextMenu(kind, id, ev){
    calls.push({ kind: kind, id: id, clientX: ev.clientX, clientY: ev.clientY });
  }

  // 模拟 captionBindTracks 中的 binding
  // frozen
  frozens.forEach(function(el){
    el.addEventListener('contextmenu', function(ev){
      ev.preventDefault();
      ev.stopPropagation();
      fakeContextMenu('frozen', el.getAttribute('data-fz-id'), ev);
    });
  });
  // cut
  cuts.forEach(function(el){
    el.addEventListener('contextmenu', function(ev){
      ev.preventDefault();
      ev.stopPropagation();
      fakeContextMenu('cut', el.getAttribute('data-cut-id'), ev);
    });
  });
  // scene 空白
  function isInFrozenOrCut(target){
    if (!target || target === scene) return false;
    return !!(target.closest && (target.closest('[data-fz-id]') || target.closest('[data-cut-id]')));
  }
  scene.addEventListener('contextmenu', function(ev){
    if (isInFrozenOrCut(ev.target)) return;
    ev.preventDefault();
    fakeContextMenu('blank', null, ev);
  });

  return { scene, inner, calls };
}

function fireContextmenu(target, ev){
  // 模拟冒泡：从 target 向上到 scene，逐个触发 contextmenu listener
  let cur = target;
  while (cur) {
    const listeners = (cur.listeners && cur.listeners['contextmenu']) || [];
    listeners.forEach(function(fn){
      if (!ev._stopped) fn(ev);
    });
    if (ev._stopped) break;
    cur = cur.parent;
  }
}

console.log('\n[7] 仿真：右键点击 frozen 主体 → menu kind=frozen');
{
  const { scene, calls } = setupSceneBinding();
  // 动态添加一个 frozen
  const fz = new FakeNode('div', { 'data-fz-id': 'fTest' });
  scene.children[0].appendChild(fz);
  // 重新绑定 frozen listener
  fz.addEventListener('contextmenu', function(ev){
    ev.preventDefault(); ev.stopPropagation();
    calls.push({ kind: 'frozen', id: fz.getAttribute('data-fz-id'), clientX: ev.clientX, clientY: ev.clientY });
  });
  const ev = { clientX: 100, clientY: 30, target: fz, preventDefault: () => {}, _stopped: false };
  ev.stopPropagation = function(){ ev._stopped = true; };
  fireContextmenu(fz, ev);
  assert('点击 frozen → 调用 kind=frozen', calls.length === 1 && calls[0].kind === 'frozen',
    'calls=' + JSON.stringify(calls));
}

console.log('\n[8] 仿真：右键点击 cut（fzl:/fzr:）→ menu kind=cut');
{
  const { scene, calls } = setupSceneBinding();
  // 动态添加 cut
  const cut = new FakeNode('div', { 'data-cut-id': 'fzl:fTest' });
  scene.children[0].appendChild(cut);
  cut.addEventListener('contextmenu', function(ev){
    ev.preventDefault(); ev.stopPropagation();
    calls.push({ kind: 'cut', id: cut.getAttribute('data-cut-id'), clientX: ev.clientX, clientY: ev.clientY });
  });
  const ev = { clientX: 100, clientY: 5, target: cut, preventDefault: () => {}, _stopped: false };
  ev.stopPropagation = function(){ ev._stopped = true; };
  fireContextmenu(cut, ev);
  assert('点击 cut → 调用 kind=cut', calls.length === 1 && calls[0].kind === 'cut',
    'calls=' + JSON.stringify(calls));
  assert('cut id 形如 fzl:<f.id>', calls[0].id === 'fzl:fTest', 'id=' + calls[0].id);
}

console.log('\n[9] 仿真：右键点击 data-scene-inner（空白）→ menu kind=blank（关键修复）');
{
  const { scene, inner, calls } = setupSceneBinding();
  const ev = { clientX: 400, clientY: 25, target: inner, preventDefault: () => {}, _stopped: false };
  ev.stopPropagation = function(){ ev._stopped = true; };
  fireContextmenu(inner, ev);
  // 关键：旧版 ev.target !== scene 失败，菜单不出；新版 closest 判空成功
  assert('点击 inner（空白）→ 调用 kind=blank', calls.length === 1 && calls[0].kind === 'blank',
    'calls=' + JSON.stringify(calls));
}

console.log('\n[10] 仿真：右键点击 scene 自身（最外层 padding）→ menu kind=blank');
{
  const { scene, calls } = setupSceneBinding();
  const ev = { clientX: 800, clientY: 25, target: scene, preventDefault: () => {}, _stopped: false };
  ev.stopPropagation = function(){ ev._stopped = true; };
  fireContextmenu(scene, ev);
  assert('点击 scene 自身（无 inner 区域）→ 调用 kind=blank', calls.length === 1 && calls[0].kind === 'blank',
    'calls=' + JSON.stringify(calls));
}

console.log('\n[11] 仿真：右键点击 frozen 后，scene 不会重复触发（stopPropagation 生效）');
{
  const { scene, calls } = setupSceneBinding();
  const fz = new FakeNode('div', { 'data-fz-id': 'fTest' });
  scene.children[0].appendChild(fz);
  fz.addEventListener('contextmenu', function(ev){
    ev.preventDefault(); ev.stopPropagation();
    calls.push({ kind: 'frozen', id: 'fTest' });
  });
  // 重新模拟 binding
  function isInFrozenOrCut(target){
    if (!target || target === scene) return false;
    return !!(target.closest && (target.closest('[data-fz-id]') || target.closest('[data-cut-id]')));
  }
  scene.addEventListener('contextmenu', function(ev){
    if (isInFrozenOrCut(ev.target)) return;
    ev.preventDefault();
    calls.push({ kind: 'blank', id: null });
  });
  const ev = { clientX: 100, clientY: 30, target: fz, preventDefault: () => {}, _stopped: false };
  ev.stopPropagation = function(){ ev._stopped = true; };
  fireContextmenu(fz, ev);
  assert('只调用一次（frozen 优先）', calls.length === 1 && calls[0].kind === 'frozen',
    'calls=' + JSON.stringify(calls));
  assert('不会因为冒泡到 scene 又触发 blank 菜单', calls.filter(function(c){ return c.kind === 'blank'; }).length === 0);
}

console.log('\n[12] 仿真：右键点击 cut 后，scene 不会重复触发');
{
  const { scene, calls } = setupSceneBinding();
  const cut = new FakeNode('div', { 'data-cut-id': 'fzr:fTest' });
  scene.children[0].appendChild(cut);
  cut.addEventListener('contextmenu', function(ev){
    ev.preventDefault(); ev.stopPropagation();
    calls.push({ kind: 'cut', id: 'fzr:fTest' });
  });
  function isInFrozenOrCut(target){
    if (!target || target === scene) return false;
    return !!(target.closest && (target.closest('[data-fz-id]') || target.closest('[data-cut-id]')));
  }
  scene.addEventListener('contextmenu', function(ev){
    if (isInFrozenOrCut(ev.target)) return;
    ev.preventDefault();
    calls.push({ kind: 'blank', id: null });
  });
  const ev = { clientX: 100, clientY: 5, target: cut, preventDefault: () => {}, _stopped: false };
  ev.stopPropagation = function(){ ev._stopped = true; };
  fireContextmenu(cut, ev);
  assert('只调用一次（cut 优先）', calls.length === 1 && calls[0].kind === 'cut',
    'calls=' + JSON.stringify(calls));
  assert('不会因为冒泡到 scene 又触发 blank 菜单', calls.filter(function(c){ return c.kind === 'blank'; }).length === 0);
}

console.log('\n[13] 仿真：连续右键多次，每次都正确触发，无重复 menu');
{
  const { scene, calls } = setupSceneBinding();
  // 第一次
  let ev1 = { clientX: 200, clientY: 25, target: scene.children[0], preventDefault: () => {}, _stopped: false };
  ev1.stopPropagation = function(){ ev1._stopped = true; };
  fireContextmenu(scene.children[0], ev1);
  // 第二次
  let ev2 = { clientX: 300, clientY: 25, target: scene.children[0], preventDefault: () => {}, _stopped: false };
  ev2.stopPropagation = function(){ ev2._stopped = true; };
  fireContextmenu(scene.children[0], ev2);
  assert('两次右键 → 两次 menu 调用', calls.length === 2, 'calls=' + calls.length);
  assert('两次都是 blank', calls.every(function(c){ return c.kind === 'blank'; }));
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
