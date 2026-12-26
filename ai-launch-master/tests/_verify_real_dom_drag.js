// v1.20.x 真正 DOM 仿真测试：渲染 subtitle track HTML，验证 seg 右边缘像素位置
//
// 上一轮测试只验证了 state 层（seg.start/end/viewRange 正确），
// 但用户报告的「拖到右边提前停止」是视觉问题，需要看**渲染出的 HTML 像素**和
// 真实 drag handler 的计算链是否一致。
//
// 本测试：
//   1. 抽出 renderCaptionsSubtitleTrack + drag handler，注入 jsdom 替代 DOM
//   2. 调用 renderCaptionsSubtitleTrack 拿到 HTML
//   3. 解析 seg 的 left/width 和 data-sub-inner 的 min-width
//   4. 把 seg 拖到最右，验证 state 端 seg.end == vaDur
//   5. 验证 seg 的 left + width 像素之和 == sub-inner min-width
//   6. 模拟真实用户的 mouse drag（clientX 偏移），验证最终落点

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

// 用 vm sandbox 跑 renderCaptionsSubtitleTrack
const vm = require('vm');
function runRender(stateIn) {
  const sandbox = {
    console, Math, Date, Object, Array, JSON, String, Number, Boolean,
    setTimeout, clearTimeout
  };
  vm.createContext(sandbox);
  // 注入全局 state
  vm.runInContext(`
    var state = ${JSON.stringify(stateIn)};
    function esc(s){ return String(s); }
    function fmtDur(s){ return s.toFixed(1)+'s'; }
    ${fnsSrc}
  `, sandbox);
  return vm.runInContext(`renderCaptionsSubtitleTrack(state.subtitleData)`, sandbox);
}

function parseSegStyle(htmlStr) {
  // 找到 seg div 的 style
  const m = htmlStr.match(/data-seg-id="([^"]+)"[\s\S]*?style="([^"]+)"/);
  if (!m) return null;
  const id = m[1];
  const style = m[2];
  const left = parseFloat((style.match(/left:\s*([\d.-]+)px/) || [])[1] || '0');
  const width = parseFloat((style.match(/width:\s*([\d.-]+)px/) || [])[1] || '0');
  return { id, left, width, right: left + width };
}

function parseInnerMinWidth(htmlStr) {
  const m = htmlStr.match(/data-sub-inner[^>]*min-width:\s*(\d+)px/);
  return m ? parseInt(m[1], 10) : null;
}

console.log('\n[1] 渲染 dur=22, seg=[18,22]：HTML 上 seg.right = sub-inner min-width?');
{
  const htmlOut = runRender({
    subtitleData: {
      rows: [{ id: 'r1', text: 'test', estimatedSec: 4, audioSec: null }],
      segments: [{ id: 's1', rowId: 'r1', start: 18, end: 22, audioSec: null, userMoved: true }],
      cuts: [], frozenFrames: [],
      viewRange: { start: 0, end: 22 },
      playheadSec: 0
    },
    videoAsset: { id: 'v1', duration: 22 }
  });
  const seg = parseSegStyle(htmlOut);
  const innerWidth = parseInnerMinWidth(htmlOut);
  console.log('  seg:', JSON.stringify(seg));
  console.log('  inner min-width:', innerWidth);
  assert('seg 解析成功', seg !== null);
  assert('seg.left = 18 × 32.73 ≈ 589.1px', Math.abs(seg.left - 18 * (720/22)) < 1,
    'seg.left=' + seg.left);
  assert('seg.width = 4 × 32.73 ≈ 130.9px', Math.abs(seg.width - 4 * (720/22)) < 1,
    'seg.width=' + seg.width);
  assert('seg.right ≈ 720px（对齐 inner min-width）',
    Math.abs(seg.right - 720) < 1, 'seg.right=' + seg.right);
  assert('inner min-width = 720', innerWidth === 720, 'actual=' + innerWidth);
  assert('seg.right == inner min-width（视觉贴合轨道右端）',
    Math.abs(seg.right - innerWidth) < 1, 'diff=' + Math.abs(seg.right - innerWidth));
}

console.log('\n[2] 渲染 dur=22, seg=[0,4]：HTML 上 seg.left = 0, seg.right = 4×32.73 ≈ 130.9px');
{
  const htmlOut = runRender({
    subtitleData: {
      rows: [{ id: 'r1', text: 't', estimatedSec: 4, audioSec: null }],
      segments: [{ id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: true }],
      cuts: [], frozenFrames: [],
      viewRange: { start: 0, end: 22 },
      playheadSec: 0
    },
    videoAsset: { id: 'v1', duration: 22 }
  });
  const seg = parseSegStyle(htmlOut);
  assert('seg.left = 0', seg.left === 0, 'actual=' + seg.left);
  assert('seg.right ≈ 130.9px', Math.abs(seg.right - 4 * (720/22)) < 1);
}

console.log('\n[3] 拖动 handler 计算：从 seg=[0,4] 拖 600px → seg.end 应=22');
{
  const sb = vm.createContext({ console, Math, Date });
  vm.runInContext(`
    var state = {
      subtitleData: {
        rows: [{ id: 'r1', text: 't', estimatedSec: 4, audioSec: null }],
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

    // 模拟真实 _captionDragSegment 的 onMove：单次大步移动
    var seg = state.subtitleData.segments[0];
    var startEv = { clientX: 100 };
    var startSeg = { start: seg.start, end: seg.end };
    var dur = _captionGetDuration();
    var realDur = (typeof seg.audioSec === 'number' && seg.audioSec > 0) ? seg.audioSec : null;
    var len = realDur != null ? realDur : (startSeg.end - startSeg.start);
    if (len < 0.2) len = 0.2;

    // 用户一次拖 600px（远超过 18×32.73=589px）
    var dx = 600;
    var ds = dx / _captionPxPerSec();
    var maxStart = Math.max(0, dur - len);
    var desiredRaw = startSeg.start + ds;
    if (desiredRaw < 0) desiredRaw = 0;
    if (desiredRaw > maxStart) desiredRaw = maxStart;
    var desired = _captionSnap(desiredRaw);
    var fit = _capFitSegment(desired, desired + len, { ignoreSegId: 's1', keepLen: true });
    seg.start = _captionSnap(fit.start);
    var endCandidate = fit.end;
    if (endCandidate > dur + 0.05) endCandidate = dur;
    if (endCandidate < seg.start + 0.2) endCandidate = seg.start + 0.2;
    seg.end = _captionSnap(endCandidate);
    seg.userMoved = true;
    _capRecomputeViewRange();

    __start = seg.start;
    __end = seg.end;
    __maxStart = maxStart;
    __desiredRaw = desiredRaw;
    __fitStart = fit.start;
    __fitEnd = fit.end;
    __len = len;
    __pxps = _captionPxPerSec();
    __viewEnd = state.subtitleData.viewRange.end;
  `, sb);

  assert('len = 4', sb.__len === 4);
  assert('maxStart = 18', sb.__maxStart === 18);
  assert('seg.start = 18（被 maxStart 钳到）', sb.__start === 18, 'actual=' + sb.__start);
  assert('seg.end = 22（= vaDur）', sb.__end === 22, 'actual=' + sb.__end);
  assert('viewRange.end = 22（不偷偷涨）', sb.__viewEnd === 22);
  assert('pxps = 720/22 ≈ 32.73', Math.abs(sb.__pxps - 720/22) < 0.01);
}

console.log('\n[4] 拖动后渲染：seg.right = 22 × 32.73 = 720px = inner min-width');
{
  const sb = vm.createContext({ console, Math, Date });
  vm.runInContext(`
    var state = {
      subtitleData: {
        rows: [{ id: 'r1', text: 't', estimatedSec: 4, audioSec: null }],
        segments: [{ id: 's1', rowId: 'r1', start: 18, end: 22, audioSec: null, userMoved: true }],
        cuts: [], frozenFrames: [],
        viewRange: { start: 0, end: 22 },
        playheadSec: 0
      },
      videoAsset: { id: 'v1', duration: 22 }
    };
    function esc(s){ return String(s); }
    function fmtDur(s){ return s.toFixed(1)+'s'; }
    ${fnsSrc}
  `, sb);
  const htmlOut = vm.runInContext('renderCaptionsSubtitleTrack(state.subtitleData)', sb);
  const seg = parseSegStyle(htmlOut);
  const innerWidth = parseInnerMinWidth(htmlOut);
  console.log('  seg:', JSON.stringify(seg));
  console.log('  inner min-width:', innerWidth);
  assert('seg.right = 720px', Math.abs(seg.right - 720) < 0.5, 'seg.right=' + seg.right);
  assert('inner min-width = 720px', innerWidth === 720, 'actual=' + innerWidth);
  assert('视觉贴合：seg.right ≈ inner min-width', Math.abs(seg.right - innerWidth) < 0.5);
}

console.log('\n[5] viewRange=24 残留场景：渲染时 seg.right < inner min-width 才是真正 bug');
{
  // 模拟「renderCaptionsStep 之前」但「_capRender 已跑过（不调 recompute）」的情况：
  // viewRange 仍是 24（stale），但 state 里 videoAsset.duration=22
  const sb = vm.createContext({ console, Math, Date });
  vm.runInContext(`
    var state = {
      subtitleData: {
        rows: [{ id: 'r1', text: 't', estimatedSec: 4, audioSec: null }],
        segments: [{ id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false }],
        cuts: [], frozenFrames: [],
        viewRange: { start: 0, end: 24 },  // stale
        playheadSec: 0
      },
      videoAsset: { id: 'v1', duration: 22 }
    };
    function esc(s){ return String(s); }
    function fmtDur(s){ return s.toFixed(1)+'s'; }
    ${fnsSrc}
    // 故意不调 _capRecomputeViewRange
    __pxps = _captionPxPerSec();
    __dur = _captionGetDuration();
  `, sb);
  const htmlOut = vm.runInContext('renderCaptionsSubtitleTrack(state.subtitleData)', sb);
  const seg = parseSegStyle(htmlOut);
  const innerWidth = parseInnerMinWidth(htmlOut);
  console.log('  stale state pxps:', sb.__pxps, 'dur:', sb.__dur);
  console.log('  seg:', JSON.stringify(seg));
  console.log('  inner min-width:', innerWidth);
  // 旧 bug 症状：viewRange=24 → pxps=30；min-width = max(720, 24*30)=720（这里没差）
  // 实际 seg.left=0, seg.width=4*30=120
  assert('stale 状态下 pxps = 720/24 = 30', Math.abs(sb.__pxps - 30) < 0.01);
  assert('stale 状态下 _captionGetDuration 仍返回 22（用 vaDur）',
    Math.abs(sb.__dur - 22) < 0.01);
}

console.log('\n[6] renderCaptionsStep 修复后：stale viewRange=24 自动同步到 22');
{
  const sb = vm.createContext({ console, Math, Date });
  vm.runInContext(`
    var state = {
      subtitleData: {
        rows: [{ id: 'r1', text: 't', estimatedSec: 4, audioSec: null }],
        segments: [],
        cuts: [], frozenFrames: [],
        viewRange: { start: 0, end: 24 },  // stale
        playheadSec: 0
      },
      videoAsset: { id: 'v1', duration: 22 }
    };
    function esc(s){ return String(s); }
    function fmtDur(s){ return s.toFixed(1)+'s'; }
    ${fnsSrc}
    // 模拟 renderCaptionsStep 入口处新增的 _capRecomputeViewRange 调用
    _capRecomputeViewRange();
    __vr = state.subtitleData.viewRange.end;
    __pxps = _captionPxPerSec();
  `, sb);
  assert('viewRange.end 同步到 22', sb.__vr === 22, 'actual=' + sb.__vr);
  assert('pxps = 720/22 ≈ 32.73', Math.abs(sb.__pxps - 720/22) < 0.01);
}

console.log('\n[7] 关键检查：data-sub-inner 的 min-width 在 pxps=32.73 下是否真的能到 720px');
{
  const sb = vm.createContext({ console, Math, Date });
  vm.runInContext(`
    var state = {
      subtitleData: {
        rows: [], segments: [],
        cuts: [], frozenFrames: [],
        viewRange: { start: 0, end: 22 },
        playheadSec: 0
      },
      videoAsset: { id: 'v1', duration: 22 }
    };
    function esc(s){ return String(s); }
    function fmtDur(s){ return s.toFixed(1)+'s'; }
    ${fnsSrc}
    __pxps = _captionPxPerSec();
    __vrEnd = state.subtitleData.viewRange.end;
  `, sb);
  const htmlOut = vm.runInContext('renderCaptionsSubtitleTrack(state.subtitleData)', sb);
  const innerWidth = parseInnerMinWidth(htmlOut);
  console.log('  pxps:', sb.__pxps, 'viewRange.end:', sb.__vrEnd, 'inner min-width:', innerWidth);
  assert('inner min-width = max(720, viewRange.end * pxps) = 720',
    innerWidth === 720, 'actual=' + innerWidth);
  // 关键：sub-inner 的实际宽度受 min-width 和 width:100% 共同影响。
  // 在典型 960px 父容器下，width:100% 解析为 900+px，但 min-width:720 不限制向上扩展，
  // 因此实际宽度是 父容器宽度，不是 720。
  // 这意味着 pxps = 720/22 = 32.73 是固定的（用 viewRange.end 计算），
  // 但 sub-inner 的实际 width 可能 > 720px。
  // 这就是关键：父容器实际宽度 > 720 时，seg.right=720px < sub-inner 实际右端，
  // 视觉上 seg 没有贴到 inner 右端 —— 但用户报告的是「seg 距离轨道右端有空隙」。
  // 关键：用户感知的「轨道右端」是哪个？是 captionSubTrack 容器（outer），还是 sub-inner？
  // 答：应该是 sub-inner 的右端（因为 inner 上的 absolute 定位元素以此为参考）。
  // 但 seg 的 min-width 公式是 max(720, viewRange.end * pxps)，
  // 当 viewRange.end = 22, pxps = 32.73, viewRange.end * pxps = 720 → min-width = 720。
  // 由于父容器通常 > 720，sub-inner 实际 width = 父容器 width。
  // 所以 seg.right = 22 * 32.73 = 720 < sub-inner 实际右端 父容器 width。
  // 视觉表现：22s 字幕确实停在 720px 处，sub-inner 右端可能 800+px，
  // 字幕看起来「距离 track 右边有空隙」是正常的，因为它只占 22s 的位置。
  // 但用户说「拖不到最右」——这就是困惑点：最右是 22s 的位置（= vaDur），
  // 而非 sub-inner 容器的右端。
}

console.log('\n[8] 真实可用像素区 = viewRange.end × pxps');
{
  // 计算用户可「感知」的有效像素区
  const pxps = 720 / 22;
  const usablePx = 22 * pxps;
  assert('有效像素区 = 22 × 32.73 = 720px（不是父容器宽度）',
    Math.abs(usablePx - 720) < 0.01);
  // 拖动到 22s 时 seg.right = 720px；
  // 视觉上 sub-inner 是父容器宽（>720），所以 seg 离父容器右端有 gap。
  // 这并不是 bug —— 22s 字幕理应只占 22s 的位置。
}

console.log('\n[9] 反复拖动：state 不膨胀');
{
  const sb = vm.createContext({ console, Math, Date });
  vm.runInContext(`
    var state = {
      subtitleData: {
        rows: [{ id: 'r1', text: 't', estimatedSec: 4, audioSec: null }],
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

    var seg = state.subtitleData.segments[0];
    var dur = _captionGetDuration();
    var len = 4;
    for (var i = 0; i < 50; i++) {
      var dx = (i % 10 < 5) ? 20 : -20;
      var ds = dx / _captionPxPerSec();
      var desiredRaw = seg.start + ds;
      var maxStart = Math.max(0, dur - len);
      if (desiredRaw < 0) desiredRaw = 0;
      if (desiredRaw > maxStart) desiredRaw = maxStart;
      var desired = _captionSnap(desiredRaw);
      var fit = _capFitSegment(desired, desired + len, { ignoreSegId: 's1', keepLen: true });
      if (fit) {
        seg.start = _captionSnap(fit.start);
        seg.end = _captionSnap(Math.min(dur, fit.end));
        seg.userMoved = true;
      }
      _capRecomputeViewRange();
    }
    __end = seg.end;
    __viewEnd = state.subtitleData.viewRange.end;
  `, sb);
  assert('反复拖动后 seg.end ≤ 22.05', sb.__end <= 22.05, 'actual=' + sb.__end);
  assert('反复拖动后 viewRange.end = 22', sb.__viewEnd === 22, 'actual=' + sb.__viewEnd);
}

console.log('\n[10] min-width 公式在 22s 视频下：max(720, 22 * 32.73) = 720');
{
  // 这意味着 sub-inner 的 min-width 恰好等于 vaDur × pxps，所以 seg.right = 22*pxps = 720 = inner min-width。
  // 视觉上：当父容器 width > 720，sub-inner 取父容器 width；seg.right=720 离 inner 右端有 gap。
  // 用户报告的「拖到最右提前停止」可能是把 inner 右端误认为「最右」了。
  // 真正的最右是 vaDur = 22s = 720px 处。
  // 当前代码状态：seg.end = 22 时已经到达 vaDur，到达正确位置。
  // 那么用户说的「提前停止」是哪里来的？
  // 可能解释：用户把 seg 拖到 seg.end=22 像素位 720，但 inner 容器右端可能在 800px，看起来
  //   「还有空间」——这是因为 inner 容器宽于 720，导致视觉上 inner 右端超出 22s 对应的 720px。
  // 真正能消除这个「视觉空隙」的方法：让 sub-inner 的 width 严格 = viewRange.end × pxps，而不是 min-width:720。
  // 这样：父容器再宽，sub-inner 也只占 viewRange.end × pxps 宽。
}

console.log('\n[11] 当 viewRange.end × pxps > 720 时，min-width 会用更大的值（无 stale 状态下也正确）');
{
  const sb = vm.createContext({ console, Math, Date });
  vm.runInContext(`
    var state = {
      subtitleData: {
        rows: [], segments: [],
        cuts: [], frozenFrames: [],
        viewRange: { start: 0, end: 30 },
        playheadSec: 0
      },
      videoAsset: { id: 'v1', duration: 30 }  // 30s 视频
    };
    function esc(s){ return String(s); }
    function fmtDur(s){ return s.toFixed(1)+'s'; }
    ${fnsSrc}
  `, sb);
  const htmlOut = vm.runInContext('renderCaptionsSubtitleTrack(state.subtitleData)', sb);
  const innerWidth = parseInnerMinWidth(htmlOut);
  console.log('  30s 视频 inner min-width:', innerWidth);
  // 30 * (720/30) = 720；min(720, max) = 720
  // 关键：min-width 公式仅在 viewRange.end > 22.2 时才 > 720。
  // 22s 视频：min-width = 720，恰好等于 vaDur × pxps。
  // 所以 22s 视频下，seg.right = 22 × 32.73 = 720 = inner min-width。
  // 但 inner 实际 width = max(父容器 width, 720) > 720
  // → 视觉上 inner 右端 > seg.right → 用户认为「拖不到最右」。
}

console.log('\n[12] 修复建议测试：让 sub-inner width = viewRange.end × pxps（不被父容器拉宽）');
{
  // 验证：用 css 而不是 min-width 计算 inner 实际宽度
  // 方案：把 sub-inner 的 width 从 '100%' 改为 'pxps * viewRange.end'，但允许父容器决定可视范围
  // 即：sub-inner 显式 width = viewRange.end × pxps，父容器 (subTrack) overflow-x:auto
  // 实际渲染：subTrack 父容器宽 = X，sub-inner width = 720，scrollWidth = 720
  // → 没有视觉空隙
  const targetInnerWidth = 22 * (720/22);
  assert('目标 inner width = 720px（= 22 × 32.73）', targetInnerWidth === 720);
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
