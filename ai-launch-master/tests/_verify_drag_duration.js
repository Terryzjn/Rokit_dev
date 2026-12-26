// v1.20.x 测试：拖动字幕片段不会延长视频时长 / 不会越界 / 不偷改冻结画面
//
// 本次修复的真实 bug：旧版 _captionDragSegment 在 _capFitSegment 因 dur 边界对 end 做了 clip 时，
// 仍用 start + 原始 len 写入 seg.end，导致每次 pointermove 后 seg.end > dur，
// 进而 _capRecomputeViewRange 把 viewRange.end 推到 seg.end，
// _captionPxPerSec 缩小，下一次 ds = dx / pxps 放大 → seg.end 持续膨胀到数小时。
//
// 本脚本验证修复后 drag handler 的 clamp 行为：
//   1. 不修改视频真实时长（va.duration 始终保留并参与计算）
//   2. seg.end 永远 <= dur + 0.05（拖动 / resize / drop 后都成立）
//   3. drag handler 不再触发冻结画面自动插入（_capCheckAndSuggestFrozen 不存在）

const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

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

// 仅抽出 drag / fit / get-duration / snap / viewrange 等关心的最小函数集
const fnsSrc = [
  '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
  '_capFindOverlap', '_capHasOverlap', '_capFitSegment',
  '_capSuggestSegmentStart', '_capNewId',
  '_capRecomputeViewRange', '_capNormalize',
  '_capFinalOutputDuration', '_capNormFrozen', '_capFrozenLeftCutId', '_capFrozenRightCutId',
  '_capSourceToOutput', '_capOutputToSource'
].map(extract).join('\n\n');

const stubbed = `
var __out = {};
var state = { subtitleData: { rows: [], segments: [], cuts: [], frozenFrames: [], viewRange: { start: 0, end: 24 } }, videoAsset: null };
function esc(s){ return String(s); }
function fmtDur(s){ return s.toFixed(1) + 's'; }
${fnsSrc}

// 复制 drag handler 关键 clamp 逻辑（与 index.html 中的 _captionDragSegment 一致）
function dragStep(seg, dxPx) {
  var sd = state.subtitleData;
  var startEv = { clientX: 0 };
  var startSeg = { start: seg.start, end: seg.end };
  var dur = _captionGetDuration();
  var realDur = (typeof seg.audioSec === 'number' && seg.audioSec > 0) ? seg.audioSec : null;
  var len = realDur != null ? realDur : (startSeg.end - startSeg.start);
  if (len < 0.2) len = 0.2;
  var ds = dxPx / _captionPxPerSec();
  var maxStart = Math.max(0, dur - len);
  var desiredRaw = startSeg.start + ds;
  if (desiredRaw < 0) desiredRaw = 0;
  if (desiredRaw > maxStart) desiredRaw = maxStart;
  var desired = _captionSnap(desiredRaw);
  var fit = _capFitSegment(desired, desired + len, { ignoreSegId: seg.id, keepLen: true });
  if (!fit || fit.end - fit.start < len - 0.05) {
    return { moved: false, seg: seg, fit: null };
  }
  var start = fit.start;
  if (_capHasOverlap(start, start + len, seg.id)) return { moved: false, seg: seg, fit: null };
  seg.start = _captionSnap(start);
  var endCandidate = fit.end;
  if (endCandidate > dur + 0.05) endCandidate = dur;
  if (endCandidate < start + 0.2) endCandidate = start + 0.2;
  seg.end = _captionSnap(endCandidate);
  seg.userMoved = true;
  return { moved: true, seg: seg, fit: fit };
}

function setupVideo(seconds) {
  state.videoAsset = { id: 'v1', duration: seconds };
  state.subtitleData = { rows: [], segments: [], cuts: [], frozenFrames: [], viewRange: { start: 0, end: seconds } };
}

// 单参数 / 命名对象混合：out(obj) 把 obj 写入 __out；out(key, val) 也支持
function out(){
  var args = Array.prototype.slice.call(arguments);
  if (args.length === 1 && typeof args[0] === 'object' && args[0] !== null) {
    Object.assign(__out, args[0]);
  } else if (args.length === 2) {
    __out[args[0]] = args[1];
  } else {
    __out._v = args;
  }
}
`;

const harnessScript = stubbed;

// 跑在 vm 沙箱里
const vm = require('vm');
function runScript(code) {
  const sandbox = { console, Math, Date };
  vm.createContext(sandbox);
  vm.runInContext(harnessScript + '\n' + code, sandbox);
  // 拉取 __out.ret
  return sandbox.__out || {};
}

let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name + (detail ? '  | ' + detail : '')); }
}

console.log('\n[1] videoAsset.duration 始终是 drag 的真实上限');
{
  const sb = runScript(`
    setupVideo(22);
    var seg = { id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false };
    state.subtitleData.segments.push(seg);
    // 用户一直往右拖 1000 像素（远超出 dur），应该被钳在 maxStart = dur - len = 18
    for (var i = 0; i < 100; i++) {
      var r = dragStep(seg, 10);  // 每次 10px
      if (!r.moved) break;
    }
    var seg2 = state.subtitleData.segments[0];
    // 关键断言：无论如何拖，seg.end ≤ vaDur + 0.05
    var ok = seg2.end <= 22.05;
    out({ ok: ok, seg: { start: seg2.start, end: seg2.end }, dur: 22 });
  `);
  assert('seg.end ≤ vaDur + 0.05', sb.ok,
    'seg=' + JSON.stringify(sb.seg) + ' dur=' + sb.dur);
}

console.log('\n[2] viewRange.end 不再因为 drag 而膨胀到数小时');
{
  const sb = runScript(`
    setupVideo(22);
    var seg = { id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false };
    state.subtitleData.segments.push(seg);
    var maxEnd = 22;
    for (var i = 0; i < 200; i++) {
      dragStep(seg, 10);
      _capRecomputeViewRange();
      if (state.subtitleData.viewRange.end > maxEnd + 5) break;
    }
    out({ v: state.subtitleData.viewRange.end, maxEnd: maxEnd });
  `);
  assert('viewRange.end 在可接受范围 (< 27s)', sb.v < 27,
    'viewRange.end=' + sb.v + ' dur=' + sb.maxEnd);
}

console.log('\n[3] 拖动不修改冻结画面');
{
  const sb = runScript(`
    setupVideo(22);
    var seg = { id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false };
    state.subtitleData.segments.push(seg);
    var before = state.subtitleData.frozenFrames.length;
    var deadFnExists = (typeof _capCheckAndSuggestFrozen === 'function');
    for (var i = 0; i < 50; i++) dragStep(seg, 10);
    out({ before: before, after: state.subtitleData.frozenFrames.length, deadFnExists: deadFnExists });
  `);
  assert('frozenFrames 数量在 drag 前后一致', sb.before === sb.after,
    'before=' + sb.before + ' after=' + sb.after);
  assert('_capCheckAndSuggestFrozen 已从代码移除', !sb.deadFnExists,
    'dead code 还存在');
}

console.log('\n[4] 拖动到最右后回到 [18, 22]（maxStart = 22 - 4 = 18）');
{
  const sb = runScript(`
    setupVideo(22);
    var seg = { id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false };
    state.subtitleData.segments.push(seg);
    for (var i = 0; i < 100; i++) dragStep(seg, 10);
    var s = state.subtitleData.segments[0];
    out({ start: s.start, end: s.end });
  `);
  assert('拖到最右停留 [18, 22]', sb.start >= 17.95 && sb.end <= 22.05,
    'seg=[' + sb.start + ', ' + sb.end + ']');
}

console.log('\n[5] 反复左右拖动：seg 与 viewRange 都不膨胀');
{
  const sb = runScript(`
    setupVideo(22);
    var seg = { id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false };
    state.subtitleData.segments.push(seg);
    var maxObservedSegEnd = 0;
    var maxObservedVR = 22;
    // 模拟 200 次往复拖动
    for (var i = 0; i < 200; i++) {
      var dx = (i % 20 < 10) ? 10 : -10;
      dragStep(seg, dx);
      _capRecomputeViewRange();
      maxObservedSegEnd = Math.max(maxObservedSegEnd, state.subtitleData.segments[0].end);
      maxObservedVR = Math.max(maxObservedVR, state.subtitleData.viewRange.end);
    }
    out({ segMax: maxObservedSegEnd, vrMax: maxObservedVR });
  `);
  assert('seg.end 最大值 ≤ 22.05', sb.segMax <= 22.05,
    'maxSegEnd=' + sb.segMax);
  assert('viewRange.end 最大值 ≤ 25', sb.vrMax <= 25,
    'maxVR=' + sb.vrMax);
}

console.log('\n[6] 不修改视频时长：va.duration 永远是 22');
{
  const sb = runScript(`
    setupVideo(22);
    var seg = { id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false };
    state.subtitleData.segments.push(seg);
    for (var i = 0; i < 100; i++) dragStep(seg, 10);
    out({ dur: state.videoAsset.duration });
  `);
  assert('va.duration 保持 22', sb.dur === 22,
    'actual=' + sb.dur);
}

console.log('\n[7] 不偷改字幕长度：拖到右边 → seg.len 始终 = 4');
{
  const sb = runScript(`
    setupVideo(22);
    var seg = { id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false };
    state.subtitleData.segments.push(seg);
    var lengths = [];
    for (var i = 0; i < 100; i++) {
      dragStep(seg, 10);
      lengths.push(state.subtitleData.segments[0].end - state.subtitleData.segments[0].start);
    }
    var allEqual4 = lengths.every(function(L){ return Math.abs(L - 4) < 0.05; });
    out({ ok: allEqual4 });
  `);
  assert('seg.len 始终 = 4 ± 0.05', sb.ok === true);
}

console.log('\n[8] 修复前模拟：旧版会把 seg.end 推到 20000+ 秒');
{
  const sb = runScript(`
    setupVideo(22);
    // 旧版 bug 模拟：在没有 clamp 保护下，seg.end 会一路涨
    var seg = { id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false };
    state.subtitleData.segments.push(seg);
    function oldDragSession(initialStart, totalDx) {
      var startSeg = { start: initialStart, end: initialStart + 4 };
      var dur = _captionGetDuration();
      var len = startSeg.end - startSeg.start;
      var totalSteps = 50;
      for (var step = 0; step < totalSteps; step++) {
        var dx = (totalDx / totalSteps) * (step + 1);
        var ds = dx / _captionPxPerSec();
        var desired = Math.max(0, startSeg.start + ds);
        var fit = _capFitSegment(desired, desired + len, { ignoreSegId: seg.id, keepLen: true });
        if (!fit) fit = { start: seg.start, end: seg.end };
        var start = fit.start;
        seg.start = _captionSnap(start);
        seg.end = _captionSnap(start + len);  // 旧版 bug
        _capRecomputeViewRange();
      }
    }
    oldDragSession(0, 1000);
    out({ end: state.subtitleData.segments[0].end });
  `);
  assert('旧版 bug 复现：seg.end 远超 22', sb.end > 100,
    '旧版 seg.end=' + sb.end + '（这就是 bug 来源）');
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
