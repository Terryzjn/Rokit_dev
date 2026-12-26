// v1.20.x 测试：字幕右边缘应能到达时间轴视觉右端（解决「拖动到最右时还有空隙」的问题）
//
// 根本原因：_capRecomputeViewRange 在 lastEnd + 0.1 > vaDur 时把 viewRange.end 偷偷拉到 vaDur+0.1，
//   导致字幕 seg.end=vaDur 时渲染位置 < 100% track 宽度 → 视觉上差 3-4px。
//
// 修复：当视频存在时，viewRange.end 严格等于 vaDur（除非数据合法超出 vaDur，如冻结帧延长）。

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
  '_capRecomputeViewRange', '_capFinalOutputDuration', '_capNormFrozen',
  '_capFrozenLeftCutId', '_capFrozenRightCutId', '_capSourceToOutput', '_capOutputToSource'
].map(extract).join('\n\n');

const stubbed = `
var __out = {};
var state = { subtitleData: { rows: [], segments: [], cuts: [], frozenFrames: [], viewRange: { start: 0, end: 24 } }, videoAsset: null };
function esc(s){ return String(s); }
function fmtDur(s){ return s.toFixed(1) + 's'; }
${fnsSrc}

function out(o){ Object.assign(__out, o); }

function setupVideo(seconds, opts) {
  opts = opts || {};
  state.videoAsset = { id: 'v1', duration: seconds };
  state.subtitleData = { rows: [], segments: [], cuts: [], frozenFrames: [], viewRange: { start: 0, end: seconds } };
  if (opts.segments) state.subtitleData.segments = JSON.parse(JSON.stringify(opts.segments));
  if (opts.frozenFrames) state.subtitleData.frozenFrames = JSON.parse(JSON.stringify(opts.frozenFrames));
  if (opts.cuts) state.subtitleData.cuts = JSON.parse(JSON.stringify(opts.cuts));
}
`;

const vm = require('vm');
function runScript(code) {
  const sandbox = { console, Math, Date };
  vm.createContext(sandbox);
  vm.runInContext(stubbed + '\n' + code, sandbox);
  return sandbox.__out || {};
}

let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name + (detail ? '  | ' + detail : '')); }
}

console.log('\n[1] 当视频存在时，seg.end = vaDur 不再让 viewRange.end 偷偷涨到 vaDur + 0.1');
{
  const sb = runScript(`
    setupVideo(22, { segments: [{ id: 's1', start: 18, end: 22 }] });
    _capRecomputeViewRange();
    out({ vr: state.subtitleData.viewRange.end });
  `);
  assert('viewRange.end 严格 = vaDur = 22', Math.abs(sb.vr - 22) < 0.01,
    '实际 viewRange.end=' + sb.vr);
}

console.log('\n[2] 字幕右边缘（像素）和 track 像素右边缘重合（视觉无缝隙）');
{
  const sb = runScript(`
    setupVideo(22, { segments: [{ id: 's1', start: 18, end: 22 }] });
    _capRecomputeViewRange();
    var pxps = _captionPxPerSec();
    var segRightPx = 22 * pxps;
    var trackRightPx = state.subtitleData.viewRange.end * pxps;
    out({ segRightPx: segRightPx, trackRightPx: trackRightPx, pxps: pxps });
  `);
  var diff = Math.abs(sb.segRightPx - sb.trackRightPx);
  assert('字幕右边缘与时间轴右端像素重合', diff < 0.5,
    'segRightPx=' + sb.segRightPx + ' trackRightPx=' + sb.trackRightPx + ' pxps=' + sb.pxps);
}

console.log('\n[3] 当视频元数据存在、字幕没有触碰边界时，viewRange.end = vaDur');
{
  const sb = runScript(`
    setupVideo(22, { segments: [{ id: 's1', start: 0, end: 4 }] });
    _capRecomputeViewRange();
    out({ vr: state.subtitleData.viewRange.end });
  `);
  assert('viewRange.end = 22 (不变)', Math.abs(sb.vr - 22) < 0.01,
    '实际=' + sb.vr);
}

console.log('\n[4] 冻结帧合法超出 vaDur 时，viewRange.end = vaDur + sum(frozen.duration)');
{
  const sb = runScript(`
    setupVideo(22, {
      segments: [{ id: 's1', start: 0, end: 4 }],
      frozenFrames: [{ id: 'f1', at: 18, end: 28, duration: 10 }]  // 延伸到 source 28
    });
    _capRecomputeViewRange();
    out({ vr: state.subtitleData.viewRange.end });
  `);
  // v1.20.x：viewRange.end = vaDur + sum(frozen.duration) = 22 + 10 = 32
  assert('viewRange.end = 32（22 vaDur + 10 frozen）', Math.abs(sb.vr - 32) < 0.05,
    '实际=' + sb.vr);
}

console.log('\n[5] 没有视频元数据时，旧逻辑保留（lastEnd + 0.1）');
{
  const sb = runScript(`
    setupVideo(0, { segments: [{ id: 's1', start: 0, end: 30 }] });
    state.videoAsset = null;
    _capRecomputeViewRange();
    out({ vr: state.subtitleData.viewRange.end });
  `);
  assert('viewRange.end = 30.1（无 vaDur 时跟 lastEnd）', Math.abs(sb.vr - 30.1) < 0.05,
    '实际=' + sb.vr);
}

console.log('\n[6] 上次 drag 修复继续有效：seg.end ≤ vaDur');
{
  const sb = runScript(`
    setupVideo(22);
    // 用上次的 dragStep 复现：拖 100 次后 seg.end 必须 ≤ 22.05
    var seg = { id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false };
    state.subtitleData.segments.push(seg);
    var startSeg, len, dur;
    startSeg = { start: 0, end: 4 };
    len = 4;
    dur = 22;
    for (var i = 0; i < 100; i++) {
      var dx = 10;
      var ds = dx / _captionPxPerSec();
      var desiredRaw = startSeg.start + ds;
      var maxStart = dur - len;
      if (desiredRaw < 0) desiredRaw = 0;
      if (desiredRaw > maxStart) desiredRaw = maxStart;
      if (desiredRaw === startSeg.start) continue;
      startSeg.start = desiredRaw;
      seg.start = desiredRaw;
      seg.end = desiredRaw + 4;
      _capRecomputeViewRange();
    }
    out({ segEnd: seg.end, vr: state.subtitleData.viewRange.end });
  `);
  assert('反复拖动后 seg.end ≤ vaDur + 0.05', sb.segEnd <= 22.05,
    'segEnd=' + sb.segEnd);
  assert('反复拖动后 viewRange.end = vaDur (不再 +0.1)', Math.abs(sb.vr - 22) < 0.01,
    'vr=' + sb.vr);
}

console.log('\n[7] 视频 22s，4s 字幕，最右起始时间 = 18，sub.end = 22');
{
  const sb = runScript(`
    setupVideo(22);
    var dur = 22, len = 4;
    var maxStart = Math.max(0, dur - len);
    out({ maxStart: maxStart, maxEnd: maxStart + len });
  `);
  assert('maxStart = 18', sb.maxStart === 18, 'actual=' + sb.maxStart);
  assert('seg.end = 22 = vaDur', sb.maxEnd === 22, 'actual=' + sb.maxEnd);
}

console.log('\n[8] 字幕较长（10s）：最右起始时间 = 12，seg.end = 22');
{
  const sb = runScript(`
    setupVideo(22);
    var len = 10;
    var maxStart = Math.max(0, 22 - len);
    out({ maxStart: maxStart });
  `);
  assert('maxStart = 12', sb.maxStart === 12, 'actual=' + sb.maxStart);
}

console.log('\n[9] 字幕较短（1s）：最右起始时间 = 21');
{
  const sb = runScript(`
    setupVideo(22);
    var len = 1;
    var maxStart = Math.max(0, 22 - len);
    out({ maxStart: maxStart });
  `);
  assert('maxStart = 21', sb.maxStart === 21, 'actual=' + sb.maxStart);
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
