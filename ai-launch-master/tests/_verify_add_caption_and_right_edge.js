// v1.20.x 测试：本轮同时修复两个 bug 的回归验证
//
// Bug 1（新建字幕失效）：
//   根因：captionBindTracks 引用了 bank 但未声明，导致 if (bank) 块静默失败。
//        首次进入 step 14 时，点击「新建字幕」无任何反应；只有触发 _capRender
//        之后才能正常工作（_capRender 内原本有同款绑定，但已被移除以避免双重绑定）。
//   修复：在 captionBindTracks 中补上 var bank = document.getElementById('captionBank');
//        同时移除 _capRender 中的重复绑定。
//
// Bug 2（右侧拖动提前停止）：
//   根因：renderCaptionsStep 首次渲染时未调用 _capRecomputeViewRange，
//        导致 state.subtitleData.viewRange.end 停留在初始 24s（或草稿恢复值），
//        而 videoAsset.duration = 22。_captionPxPerSec 用 viewRange.end 计算，
//        因此 pxps = 720/24 = 30（而不是 720/22 ≈ 32.7），拖动落点 seg.end = 22
//        对应像素 22*30 = 660px，距轨道右端 720px 还有 60px（约 8.3%）空隙。
//   修复：在 renderCaptionsStep 渲染轨道前调用 _capRecomputeViewRange()，
//        让 viewRange.end 严格同步到 vaDur。

const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name + (detail ? '  | ' + detail : '')); }
}

// =====================
// 静态代码检查
// =====================

console.log('\n[1] captionBindTracks 必须声明 var bank');
{
  // 抽出 captionBindTracks 函数体
  const re = /function\s+captionBindTracks\s*\([^)]*\)\s*\{/;
  const m = re.exec(html);
  assert('找到 captionBindTracks', !!m);
  if (m) {
    // 找函数体起止
    let depth = 0, end = -1;
    for (let j = m.index + m[0].length - 1; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    const body = html.slice(m.index, end + 1);
    // 必须有 var bank = document.getElementById('captionBank') 或类似声明
    const declared = /var\s+bank\s*=\s*document\.getElementById\(\s*['"]captionBank['"]\s*\)/.test(body);
    assert('captionBindTracks 内已声明 var bank', declared,
      '声明失败——若未声明，下面 if (bank) 块静默失效，导致「新建字幕」首次点击无反应');
  }
}

console.log('\n[2] _capRender 不再重复绑定 addBtn click（避免双击 = 创建两条）');
{
  const re = /function\s+_capRender\s*\(\s*\)\s*\{/;
  const m = re.exec(html);
  assert('找到 _capRender', !!m);
  if (m) {
    let depth = 0, end = -1;
    for (let j = m.index + m[0].length - 1; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    const body = html.slice(m.index, end + 1);
    // 不应再有 bank.querySelector('[data-bank-act="add"]') 之后的 addEventListener('click', ...)
    const hasDup = /data-bank-act\s*=\s*["']add["'][\s\S]{0,400}addEventListener\(\s*['"]click['"]/.test(body);
    assert('_capRender 不再重复 addBtn click 绑定', !hasDup,
      '若重复绑定，一次点击会触发两次 _capOpenAddRowForm，创建两条 row');
  }
}

console.log('\n[3] renderCaptionsStep 在渲染轨道前调用 _capRecomputeViewRange');
{
  const re = /function\s+renderCaptionsStep\s*\([^)]*\)\s*\{/;
  const m = re.exec(html);
  assert('找到 renderCaptionsStep', !!m);
  if (m) {
    let depth = 0, end = -1;
    for (let j = m.index + m[0].length - 1; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    const body = html.slice(m.index, end + 1);
    // 必须包含 _capRecomputeViewRange() 调用；且必须在 ctrl.innerHTML = ... 之前
    const innerIdx = body.indexOf('ctrl.innerHTML');
    const recomputeIdx = body.indexOf('_capRecomputeViewRange(');
    assert('renderCaptionsStep 调用了 _capRecomputeViewRange', recomputeIdx > -1);
    assert('调用在 ctrl.innerHTML 渲染之前（确保 track 用新 viewRange）',
      recomputeIdx > -1 && innerIdx > -1 && recomputeIdx < innerIdx,
      'recomputeIdx=' + recomputeIdx + ' innerIdx=' + innerIdx);
  }
}

// =====================
// 函数级仿真验证
// =====================

function extract(name){
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'g');
  const m = re.exec(html);
  if (!m) throw new Error('not found: ' + name);
  let depth = 0, end = -1;
  for (let j = m.index; j < html.length; j++) {
    const c = html[j];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
  }
  return html.slice(m.index, end + 1);
}

const fnsSrc = [
  '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
  '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
  '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
  '_capSuggestSegmentStart', '_capNormalize', '_capOpenAddRowForm',
  '_capFinalOutputDuration', '_capNormFrozen', '_capFrozenLeftCutId', '_capFrozenRightCutId',
  '_capSourceToOutput', '_capOutputToSource'
].map(extract).join('\n\n');

const stubbed = `
var __out = {};
var _capEditingRowId = null;
var state = { subtitleData: { rows:[], segments:[], cuts:[], frozenFrames:[], viewRange:{ start:0, end:24 }, playheadSec:0 }, videoAsset: null };
function esc(s){ return String(s); }
function fmtDur(s){ return s.toFixed(1)+'s'; }
${fnsSrc}
function _capFlushEditState(){ _capEditingRowId = null; }
function _capPersist(){}
function _capRender(){ _capRecomputeViewRange(); }
function persistWorkSafely(){}
function out(o){ Object.assign(__out, o||{}); }
`;

const vm = require('vm');
function runScript(code) {
  const sandbox = { console, Math, Date, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(stubbed + '\n' + code, sandbox);
  return sandbox.__out || {};
}

console.log('\n[4] 首次进入 step 14：stale viewRange.end=24 在 renderCaptionsStep 入口后被纠正到 vaDur');
{
  const sb = runScript(`
    state.videoAsset = { id:'v1', duration: 22 };
    // 模拟「stale 状态」：subtitleData.viewRange.end = 24
    state.subtitleData.viewRange.end = 24;
    // 模拟 renderCaptionsStep 在渲染轨道前调用 _capRecomputeViewRange
    _capRecomputeViewRange();
    out({ vr: state.subtitleData.viewRange.end, pxps: _captionPxPerSec(), dur: _captionGetDuration() });
  `);
  assert('viewRange.end 被纠正到 vaDur=22', Math.abs(sb.vr - 22) < 0.01, 'actual=' + sb.vr);
  assert('_captionGetDuration 返回 22（不再 24）', Math.abs(sb.dur - 22) < 0.01, 'actual=' + sb.dur);
  assert('pxps = 720/22 ≈ 32.727（而不是 720/24=30）',
    Math.abs(sb.pxps - 720/22) < 0.01, 'actual=' + sb.pxps);
}

console.log('\n[5] 拖动后 seg 像素右边缘 = track 像素右边缘（无 8% 空隙）');
{
  const sb = runScript(`
    state.videoAsset = { id:'v1', duration: 22 };
    _capRecomputeViewRange();
    // 把 4s 字幕拖到最右（maxStart = dur - len = 18）
    var seg = { id:'s1', rowId:'r1', start:18, end:22, audioSec:null, userMoved:true };
    state.subtitleData.segments.push(seg);
    _capRecomputeViewRange();
    var pxps = _captionPxPerSec();
    var segRightPx = seg.end * pxps;
    var trackRightPx = state.subtitleData.viewRange.end * pxps;
    var diffPx = Math.abs(segRightPx - trackRightPx);
    var diffPct = diffPx / trackRightPx;
    out({ segRight: segRightPx, trackRight: trackRightPx, diffPx: diffPx, diffPct: diffPct });
  `);
  assert('像素差 < 0.5px', sb.diffPx < 0.5, 'diffPx=' + sb.diffPx);
  assert('百分比差 < 0.1%', sb.diffPct < 0.001, 'diffPct=' + sb.diffPct);
}

console.log('\n[6] 旧版场景：stale viewRange=24 会产生 ~8.3% 视觉空隙（确认是 bug 根因）');
{
  const sb = runScript(`
    state.videoAsset = { id:'v1', duration: 22 };
    // 故意不调 _capRecomputeViewRange，模拟旧版 renderCaptionsStep 的 bug
    // state.subtitleData.viewRange.end = 24（stale）
    var pxps = _captionPxPerSec();
    var segEnd = 22;
    var segRightPx = segEnd * pxps;
    var trackRightPx = state.subtitleData.viewRange.end * pxps;
    var diffPx = trackRightPx - segRightPx;
    var diffPct = diffPx / trackRightPx;
    out({ diffPx: diffPx, diffPct: diffPct });
  `);
  // 旧版确实会有 60px / 8.3% 空隙（确认这是问题）
  assert('旧版场景确实产生 ~60px 空隙（≈ 8.3%）', sb.diffPx > 50 && sb.diffPct > 0.07,
    'diffPx=' + sb.diffPx + ' diffPct=' + sb.diffPct);
}

console.log('\n[7] 新建字幕：不依赖上方片段，stale 时间轴也能创建独立 row');
{
  const sb = runScript(`
    state.videoAsset = { id:'v1', duration: 22 };
    state.subtitleData.viewRange.end = 24;
    _capRecomputeViewRange();
    var beforeRows = state.subtitleData.rows.length;
    // 模拟首次进入：viewRange 已纠正，segments 为空
    _capOpenAddRowForm();
    var afterRows = state.subtitleData.rows.length;
    var newRow = state.subtitleData.rows[state.subtitleData.rows.length - 1];
    out({ beforeRows: beforeRows, afterRows: afterRows, id: newRow.id, text: newRow.text, dur: _captionGetDuration() });
  `);
  assert('新建 row 数 +1', sb.afterRows === sb.beforeRows + 1, 'before=' + sb.beforeRows + ' after=' + sb.afterRows);
  assert('新 row 有独立 id（不与已有 row 冲突）', !!sb.id && /^r[a-z0-9]+/i.test(sb.id));
  assert('新 row 默认文本 "新字幕"', sb.text === '新字幕', 'text=' + sb.text);
  assert('视频时长仍为 22（未被新建操作影响）', Math.abs(sb.dur - 22) < 0.01);
}

console.log('\n[8] 连续新建 3 条字幕：每条独立 id，互不影响');
{
  const sb = runScript(`
    state.videoAsset = { id:'v1', duration: 22 };
    state.subtitleData.viewRange.end = 24;
    _capRecomputeViewRange();
    var ids = [];
    for (var i = 0; i < 3; i++) {
      var before = state.subtitleData.rows.length;
      _capOpenAddRowForm();
      ids.push(state.subtitleData.rows[state.subtitleData.rows.length - 1].id);
    }
    out({ count: state.subtitleData.rows.length, ids: ids, unique: ids.length === (new Set(ids)).size });
  `);
  assert('连续 3 次新建，rows 总数 +3', sb.count === 3, 'count=' + sb.count);
  assert('3 个 id 互不相同', sb.unique === true, 'ids=' + JSON.stringify(sb.ids));
}

console.log('\n[9] 新建操作不修改其他 row / 已有 segments');
{
  const sb = runScript(`
    state.videoAsset = { id:'v1', duration: 22 };
    _capRecomputeViewRange();
    // 预置已有素材和已放置片段
    state.subtitleData.rows = [
      { id:'rExist1', text:'已存在字幕1', estimatedSec:1.5, audioSec:null, userMoved:false }
    ];
    state.subtitleData.segments = [
      { id:'sExist', rowId:'rExist1', start:0, end:1.5, audioSec:null, userMoved:false }
    ];
    var rowsBefore = JSON.stringify(state.subtitleData.rows);
    var segBefore = JSON.stringify(state.subtitleData.segments);
    _capOpenAddRowForm();
    var rowsAfter = JSON.stringify(state.subtitleData.rows.slice(0, -1)); // 去掉新增
    var segAfter = JSON.stringify(state.subtitleData.segments);
    out({
      sameRows: rowsBefore === rowsAfter,
      sameSegs: segBefore === segAfter,
      vaDur: state.videoAsset.duration
    });
  `);
  assert('已有 row 不被修改', sb.sameRows === true);
  assert('已有 segments 不被修改', sb.sameSegs === true);
  assert('videoAsset.duration 不变', sb.vaDur === 22);
}

console.log('\n[10] 拖到最右：dur=22, len=4, seg 落 [18, 22]，像素对齐 track 右端');
{
  const sb = runScript(`
    state.videoAsset = { id:'v1', duration: 22 };
    _capRecomputeViewRange();
    var seg = { id:'s1', rowId:'r1', start:0, end:4, audioSec:null, userMoved:false };
    state.subtitleData.segments.push(seg);
    // 模拟 drag handler：maxStart = dur - len = 18
    var len = 4, dur = _captionGetDuration();
    var maxStart = Math.max(0, dur - len);
    seg.start = maxStart;
    seg.end = maxStart + len;
    _capRecomputeViewRange();
    var pxps = _captionPxPerSec();
    var segRight = seg.end * pxps;
    var trackRight = state.subtitleData.viewRange.end * pxps;
    out({ start: seg.start, end: seg.end, maxStart: maxStart, pxps: pxps, segRight: segRight, trackRight: trackRight });
  `);
  assert('seg.start = 18（maxStart）', sb.start === 18, 'actual=' + sb.start);
  assert('seg.end = 22（= vaDur）', sb.end === 22, 'actual=' + sb.end);
  assert('maxStart = dur - len = 18', sb.maxStart === 18);
  assert('seg 右边缘像素 = track 右边缘像素', Math.abs(sb.segRight - sb.trackRight) < 0.5,
    'segRight=' + sb.segRight + ' trackRight=' + sb.trackRight);
}

console.log('\n[11] 长字幕（10s）：maxStart = 12, seg.end = 22');
{
  const sb = runScript(`
    state.videoAsset = { id:'v1', duration: 22 };
    _capRecomputeViewRange();
    var seg = { id:'s1', rowId:'r1', start:0, end:10, audioSec:null, userMoved:false };
    state.subtitleData.segments.push(seg);
    var len = 10, dur = _captionGetDuration();
    var maxStart = Math.max(0, dur - len);
    seg.start = maxStart;
    seg.end = maxStart + len;
    _capRecomputeViewRange();
    var pxps = _captionPxPerSec();
    var segRight = seg.end * pxps;
    var trackRight = state.subtitleData.viewRange.end * pxps;
    out({ start: seg.start, end: seg.end, segRight: segRight, trackRight: trackRight });
  `);
  assert('long seg.start = 12', sb.start === 12, 'actual=' + sb.start);
  assert('long seg.end = 22', sb.end === 22);
  assert('long seg 右边缘像素 = track 右边缘像素', Math.abs(sb.segRight - sb.trackRight) < 0.5);
}

console.log('\n[12] 短字幕（1s）：maxStart = 21, seg.end = 22');
{
  const sb = runScript(`
    state.videoAsset = { id:'v1', duration: 22 };
    _capRecomputeViewRange();
    var seg = { id:'s1', rowId:'r1', start:0, end:1, audioSec:null, userMoved:false };
    state.subtitleData.segments.push(seg);
    var len = 1, dur = _captionGetDuration();
    var maxStart = Math.max(0, dur - len);
    seg.start = maxStart;
    seg.end = maxStart + len;
    _capRecomputeViewRange();
    var pxps = _captionPxPerSec();
    var segRight = seg.end * pxps;
    var trackRight = state.subtitleData.viewRange.end * pxps;
    out({ start: seg.start, end: seg.end, segRight: segRight, trackRight: trackRight });
  `);
  assert('short seg.start = 21', sb.start === 21, 'actual=' + sb.start);
  assert('short seg.end = 22', sb.end === 22);
  assert('short seg 右边缘像素 = track 右边缘像素', Math.abs(sb.segRight - sb.trackRight) < 0.5);
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
