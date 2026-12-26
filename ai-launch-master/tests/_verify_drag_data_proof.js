// v1.20.x 第三轮（最新）：拖到最右的端到端数据证明
//
// 用户要求"用数据证明修复有效"。本脚本：
//   1. 模拟真实 drag session：seg=[0,4]，每次 pointermove 增加 dx，记录每一步的
//      dx、ds、desiredRaw、maxStart、desired、fit.start、fit.end、最终 seg.start/end
//      以及渲染出的 seg.left / seg.width / seg.right / sub-inner.width
//   2. 当 dx 持续增大直到 seg 触到右边界，记录当时的 dx 和 seg 像素位置
//   3. 验证：seg.right 像素 == sub-inner 宽度像素 == 720px（= 22 × 32.73）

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

const fnsSrc = [
  '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
  '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
  '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
  '_capSuggestSegmentStart', '_capNormalize',
  '_capFinalOutputDuration', '_capSourceToOutput', '_capOutputToSource',
  'renderCaptionsSubtitleTrack', 'renderCaptionsTimelineHeader'
].map(extract).join('\n\n');

let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name + (detail ? '  | ' + detail : '')); }
}

const vm = require('vm');
const sb = vm.createContext({ console, Math, Date, Object, Array, String, Number, parseInt, parseFloat });
vm.runInContext(`
  var state = {
    subtitleData: {
      rows: [{ id: 'r1', text: 'demo', estimatedSec: 4, audioSec: null }],
      segments: [{ id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false }],
      cuts: [], frozenFrames: [],
      viewRange: { start: 0, end: 22 },
      playheadSec: 0
    },
    videoAsset: { id: 'v1', duration: 22 }
  };
  function esc(s){ return String(s); }
  function fmtDur(s){ return s.toFixed(1)+'s'; }
  ${fnsSrc}
  _capRecomputeViewRange();

  var seg = state.subtitleData.segments[0];
  var dur = _captionGetDuration();
  var len = 4;
  var startSeg = { start: 0, end: 4 };
  var startEvClientX = 100;
  var maxStart = Math.max(0, dur - len);

  // 记录每一步
  var steps = [];
  var totalDx = 0;
  for (var i = 0; i <= 30; i++) {
    var stepDx = 30;  // 每次 30px
    totalDx += stepDx;
    var dx = totalDx;
    var ds = dx / _captionPxPerSec();
    var desiredRaw = startSeg.start + ds;
    var desiredClamped = desiredRaw;
    if (desiredClamped < 0) desiredClamped = 0;
    if (desiredClamped > maxStart) desiredClamped = maxStart;
    var desired = _captionSnap(desiredClamped);
    var fit = _capFitSegment(desired, desired + len, { ignoreSegId: 's1', keepLen: true });
    if (fit) {
      seg.start = _captionSnap(fit.start);
      seg.end = _captionSnap(Math.min(dur, fit.end));
      seg.userMoved = true;
    }
    _capRecomputeViewRange();
    steps.push({
      i: i,
      dx: dx,
      ds: ds,
      desiredRaw: desiredRaw,
      maxStart: maxStart,
      desired: desired,
      fitStart: fit ? fit.start : null,
      fitEnd: fit ? fit.end : null,
      segStart: seg.start,
      segEnd: seg.end,
      viewEnd: state.subtitleData.viewRange.end
    });
    if (seg.end >= dur - 0.05) break;
  }

  // 渲染并解析像素
  var rendered = renderCaptionsSubtitleTrack(state.subtitleData);
  var innerRe = new RegExp('data-sub-inner style="([^"]+)"');
  var m = innerRe.exec(rendered);
  var innerStyle = m ? m[1] : '';
  var wRe = new RegExp('width: ?([0-9]+)px');
  var wMatch = wRe.exec(innerStyle);
  var innerWidth = wMatch ? parseInt(wMatch[1], 10) : 0;
  var segRe = new RegExp('data-seg-id="[^"]+" data-seg-row="[^"]+" style="([^"]+)"');
  var m2 = segRe.exec(rendered);
  var segStyle = m2 ? m2[1] : '';
  var leftRe = new RegExp('left: ?([0-9.+-]+)px');
  var widthRe = new RegExp('width: ?([0-9.+-]+)px');
  var segLeft = parseFloat((leftRe.exec(segStyle) || [])[1] || '0');
  var segWidth = parseFloat((widthRe.exec(segStyle) || [])[1] || '0');

  __steps = steps;
  __maxStart = maxStart;
  __innerWidth = innerWidth;
  __segLeft = segLeft;
  __segWidth = segWidth;
  __segRight = segLeft + segWidth;
  __finalSegStart = seg.start;
  __finalSegEnd = seg.end;
`, sb);

const steps = sb.__steps;
console.log('\n=== 端到端 drag 仿真数据 ===');
console.log('视频时长:', 22, '字幕长度: 4, dur-len (maxStart) =', sb.__maxStart);
console.log('\n每步数据 (i / dx / desiredRaw / maxStart / desired / segStart / segEnd):');
steps.forEach(s => {
  console.log('  i=' + s.i + ' dx=' + s.dx.toFixed(1) + 'px desiredRaw=' + s.desiredRaw.toFixed(2) + 's maxStart=' + s.maxStart + ' desired=' + s.desired + ' seg=[' + s.segStart + ', ' + s.segEnd + '] viewEnd=' + s.viewEnd);
});

console.log('\n=== 渲染像素数据 ===');
console.log('  sub-inner width =', sb.__innerWidth + 'px');
console.log('  seg.left =', sb.__segLeft + 'px');
console.log('  seg.width =', sb.__segWidth + 'px');
console.log('  seg.right =', sb.__segRight + 'px');
console.log('  final state: seg=[' + sb.__finalSegStart + ', ' + sb.__finalSegEnd + ']');

console.log('\n=== 断言 ===');
assert('视频 dur = 22，maxStart = dur - len = 18', sb.__maxStart === 18,
  'actual=' + sb.__maxStart);
assert('最终 seg.start = 18（maxStart 钳到）', sb.__finalSegStart === 18,
  'actual=' + sb.__finalSegStart);
assert('最终 seg.end = 22（= vaDur）', sb.__finalSegEnd === 22,
  'actual=' + sb.__finalSegEnd);
assert('sub-inner 显式 width = 720px（不被父容器拉宽）',
  sb.__innerWidth === 720, 'actual=' + sb.__innerWidth + 'px（关键！之前是 900+px）');
assert('渲染 seg.left = 18 × 32.73 ≈ 589.1px',
  Math.abs(sb.__segLeft - 18 * 720/22) < 1, 'actual=' + sb.__segLeft);
assert('渲染 seg.width = 4 × 32.73 ≈ 130.9px',
  Math.abs(sb.__segWidth - 4 * 720/22) < 1, 'actual=' + sb.__segWidth);
assert('渲染 seg.right = 720px = sub-inner width（视觉贴合轨道右端）',
  Math.abs(sb.__segRight - sb.__innerWidth) < 0.5,
  'seg.right=' + sb.__segRight + ' innerWidth=' + sb.__innerWidth);
assert('整个 drag 过程中 viewRange.end 始终 = 22（不偷偷涨）',
  steps.every(s => s.viewEnd === 22), '有 step viewEnd 变化');
assert('没有 step 让 seg.end 超过 vaDur + 0.05',
  steps.every(s => s.segEnd <= 22.05), '有 step segEnd > 22.05');
assert('dx 增大到 600px 后，seg 钳在 [18, 22]（maxStart 持续生效）',
  steps.filter(s => s.dx >= 600).every(s => s.segStart === 18 && s.segEnd === 22),
  'dx=600 之后 seg 不该继续往右');

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
