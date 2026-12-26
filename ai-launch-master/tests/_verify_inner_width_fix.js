// v1.20.x 本轮专项：sub-inner / scene-inner 显式 width = viewRange.end × pxps
//
// 根因：旧版 data-sub-inner 用 `width:100%` + `min-width:720`，父容器 #captionSubTrack
//   实际宽 ~900px（视口宽度）时，inner 撑到 900px。但时间刻度用 pxps = 720/22 = 32.73，
//   所以 vaDur=22 对应的像素位 = 720px。子元素在 absolute 坐标系下可以漂到 900px，
//   但拖动 handler 用 `maxStart = dur - len` 把 seg.end 钳到 22（= 720px）。
//   视觉上：seg.right 落在 720px，但 inner 实际右端在 900px，
//   用户看到 180px 灰色背景「死区」误以为还能继续拖动 → 「提前停止」bug。
//
// 修复：sub-inner 显式 width = viewRange.end × pxps（= 22*32.73 = 720）。
//   时间轴刻度也改用绝对像素（pxps）而非百分比，对齐到同一坐标系。

const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name + (detail ? '  | ' + detail : '')); }
}

console.log('\n[1] data-sub-inner 不再用 width:100%');
{
  // 抽出 renderCaptionsSubtitleTrack 函数体
  const re = /function\s+renderCaptionsSubtitleTrack\s*\(/;
  const m = re.exec(html);
  assert('找到 renderCaptionsSubtitleTrack', !!m);
  if (m) {
    let depth = 0, end = -1;
    for (let j = m.index + m[0].length - 1; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    const body = html.slice(m.index, end + 1);
    // 不应该再有 'width:100%' 也不应该有 width:100%
    const oldBug = /data-sub-inner[^>]*width:\s*100%/.test(body);
    assert('sub-inner 不再用 width:100%（会被父容器拉宽到 900+px）', !oldBug,
      '旧版 width:100% + min-width:720 → 父容器宽 900 时 inner 也变 900，vaDur×pxps 永远追不上');
    // 必须有 width:Math.max(...) 形式
    const newFix = /data-sub-inner[^>]*width:\s*['"]?\s*\+\s*Math\.max\(/.test(body);
    assert('sub-inner 使用 width = Math.max(720, viewRange.end * pxps)', newFix,
      '期望看到 width 拼接 Math.max(...)');
  }
}

console.log('\n[2] renderCaptionsTimelineHeader 改用绝对像素而非百分比');
{
  const re = /function\s+renderCaptionsTimelineHeader\s*\(/;
  const m = re.exec(html);
  assert('找到 renderCaptionsTimelineHeader', !!m);
  if (m) {
    let depth = 0, end = -1;
    for (let j = m.index + m[0].length - 1; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    const body = html.slice(m.index, end + 1);
    // 不应再用 left:(i*20)% 百分比定位
    const oldBug = /left:\s*\(\s*i\s*\*\s*20\s*\)\s*%/.test(body);
    assert('header 不再用 left:i*20% 百分比', !oldBug,
      '旧版用 % 相对父容器，父容器宽 900 时 100% 刻度跑到 900px 而不是 720px');
    // 应当用 pxps 计算
    const usesPxps = /pxps\s*=\s*_captionPxPerSec\(\)/.test(body);
    assert('header 使用 _captionPxPerSec() 计算绝对像素位置', usesPxps);
    // header 容器应有显式 width
    const hasWidth = /width:\s*['"]?\s*\+\s*trackWidth\s*\+\s*['"]?px/.test(body);
    assert('header 容器显式 width = trackWidth px', hasWidth);
  }
}

console.log('\n[3] data-scene-inner 同样用绝对 width');
{
  const re = /function\s+renderCaptionsSceneTrack\s*\(/;
  const m = re.exec(html);
  assert('找到 renderCaptionsSceneTrack', !!m);
  if (m) {
    let depth = 0, end = -1;
    for (let j = m.index + m[0].length - 1; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    const body = html.slice(m.index, end + 1);
    const oldBug = /data-scene-inner[^>]*width:\s*100%/.test(body);
    assert('scene-inner 不再用 width:100%', !oldBug);
  }
}

console.log('\n[4] captionSubTrack 容器背景透明，dashed 边框迁移到 sub-inner');
{
  const re = /function\s+renderCaptionsSubtitleTrack\s*\(/;
  const m = re.exec(html);
  if (m) {
    let depth = 0, end = -1;
    for (let j = m.index + m[0].length - 1; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    const body = html.slice(m.index, end + 1);
    // captionSubTrack 应该是 background:transparent
    const subTrackTransparent = /captionSubTrack[^>]*background:\s*transparent/.test(body);
    assert('#captionSubTrack 容器背景透明（避免视觉上把死区当成时间轴）', subTrackTransparent);
    // sub-inner 应该有背景和边框
    const innerHasBg = /data-sub-inner[^>]*background:\s*#F4F7F6/.test(body);
    assert('sub-inner 自身带 #F4F7F6 背景 + 虚线边框，定义真正的"时间轴"范围', innerHasBg);
  }
}

console.log('\n[5] 验证拖动后 seg.right = 22 × pxps = 720px，且 sub-inner width = 720px（不再被拉宽）');
{
  const fnsSrc = [
    '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
    '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
    '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
    '_capSuggestSegmentStart', '_capNormalize',
    'renderCaptionsSubtitleTrack', 'renderCaptionsTimelineHeader',
    '_capFinalOutputDuration', '_capNormFrozen', '_capFrozenLeftCutId', '_capFrozenRightCutId',
    '_capSourceToOutput', '_capOutputToSource'
  ].map(name => {
    const re = new RegExp('function\\s+' + name + '\\s*\\(', 'g');
    const mm = re.exec(html);
    if (!mm) throw new Error('not found: ' + name);
    let depth = 0, end = -1;
    for (let j = mm.index; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    return html.slice(mm.index, end + 1);
  }).join('\n\n');

  const vm = require('vm');
  const sb = vm.createContext({ console, Math, Date, Object, Array, JSON, String, Number, Boolean, setTimeout, clearTimeout });
  vm.runInContext(`
    var state = {
      subtitleData: {
        rows: [{ id: 'r1', text: 't', estimatedSec: 4, audioSec: null }],
        segments: [{ id: 's1', rowId: 'r1', start: 0, end: 4, audioSec: null, userMoved: false }],
        cuts: [], frozenFrames: [],
        viewRange: { start: 0, end: 24 },  // 故意 stale
        playheadSec: 0
      },
      videoAsset: { id: 'v1', duration: 22 }
    };
    function esc(s){ return String(s); }
    function fmtDur(s){ return s.toFixed(1)+'s'; }
    ${fnsSrc}
    _capRecomputeViewRange();  // 模拟 renderCaptionsStep 入口
    __out = renderCaptionsSubtitleTrack(state.subtitleData);
  `, sb);
  const htmlOut = sb.__out;

  // 解析 sub-inner width 和 min-width
  const mInner = htmlOut.match(/data-sub-inner[^>]*?style="([^"]+)"/);
  const innerStyle = mInner ? mInner[1] : '';
  console.log('  inner style:', innerStyle.substring(0, 200));
  const wMatch = innerStyle.match(/width:\s*(\d+)px/);
  const minWMatch = innerStyle.match(/min-width:\s*(\d+)px/);
  const innerW = wMatch ? parseInt(wMatch[1], 10) : 0;
  const innerMinW = minWMatch ? parseInt(minWMatch[1], 10) : 0;
  assert('sub-inner 显式 width = 720px（= 22 × 32.73）', innerW === 720, 'actual=' + innerW);
  assert('sub-inner min-width = 720px', innerMinW === 720, 'actual=' + innerMinW);

  // 解析 seg
  const mSeg = htmlOut.match(/data-seg-id="[^"]*"[\s\S]*?style="([^"]+)"/);
  const segStyle = mSeg ? mSeg[1] : '';
  const leftMatch = segStyle.match(/left:\s*([\d.-]+)px/);
  const wMatchSeg = segStyle.match(/width:\s*([\d.-]+)px/);
  const segLeft = leftMatch ? parseFloat(leftMatch[1]) : -1;
  const segWidth = wMatchSeg ? parseFloat(wMatchSeg[1]) : -1;
  assert('seg.left = 0（拖动前）', segLeft === 0, 'actual=' + segLeft);
  assert('seg.width = 4 × 32.73 ≈ 130.9px', Math.abs(segWidth - 4 * (720/22)) < 1,
    'actual=' + segWidth);
  // 把 seg 拖到 [18, 22]，再次渲染，验证 seg.right = 720 = inner right edge
  vm.runInContext(`
    state.subtitleData.segments[0].start = 18;
    state.subtitleData.segments[0].end = 22;
    state.subtitleData.segments[0].userMoved = true;
    __out2 = renderCaptionsSubtitleTrack(state.subtitleData);
  `, sb);
  const htmlOut2 = sb.__out2;
  const mSeg2 = htmlOut2.match(/data-seg-id="[^"]*"[\s\S]*?style="([^"]+)"/);
  const segStyle2 = mSeg2 ? mSeg2[1] : '';
  const left2 = parseFloat((segStyle2.match(/left:\s*([\d.-]+)px/) || [])[1] || '0');
  const w2 = parseFloat((segStyle2.match(/width:\s*([\d.-]+)px/) || [])[1] || '0');
  const segRight = left2 + w2;
  console.log('  拖到 [18,22] 后 seg.left=' + left2 + ' width=' + w2 + ' right=' + segRight);
  assert('拖到最右后 seg.right = 720px = inner width（视觉贴合轨道右端）',
    Math.abs(segRight - innerW) < 1, 'seg.right=' + segRight + ' innerW=' + innerW);
}

console.log('\n[6] 渲染 header：100% 刻度落在 720px（与 sub-inner 右端对齐）');
{
  const fnsSrc = [
    '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
    '_capRecomputeViewRange',
    'renderCaptionsTimelineHeader'
  ].map(name => {
    const re = new RegExp('function\\s+' + name + '\\s*\\(', 'g');
    const mm = re.exec(html);
    if (!mm) throw new Error('not found: ' + name);
    let depth = 0, end = -1;
    for (let j = mm.index; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    return html.slice(mm.index, end + 1);
  }).join('\n\n');

  const vm = require('vm');
  const sb = vm.createContext({ console, Math, Date, Object, Array, String });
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
    __out = renderCaptionsTimelineHeader();
  `, sb);
  const headerHtml = sb.__out;
  // v1.20.x：按 viewRange.end (22) 选 step = 2s，刻度从 0 到 22 = 12 个（含终点）
  // 解析所有 tick
  const ticks = headerHtml.match(/<span[^>]*left:\s*(\d+)px[^>]*>(\d+(?:\.\d+)?s)<\/span>/g) || [];
  console.log('  ticks:', ticks);
  assert('header 渲染出 13 个刻度（12 step + 1 endpoint）', ticks.length === 13, 'actual=' + ticks.length);
  if (ticks.length === 13) {
    // 最后一个 tick：left 应为 720px（22 × 32.73）
    const lastTick = ticks[12];
    const lastLeft = parseInt((lastTick.match(/left:\s*(\d+)px/) || [])[1] || '0', 10);
    assert('最后刻度（22.0s）left = 720px（与 inner right 对齐）', lastLeft === 720,
      'actual=' + lastLeft);
    // 第一个 tick left = 0
    const firstTick = ticks[0];
    const firstLeft = parseInt((firstTick.match(/left:\s*(\d+)px/) || [])[1] || '0', 10);
    assert('第一刻度（0.0s）left = 0', firstLeft === 0, 'actual=' + firstLeft);
    // 中间刻度：ticks[6] = 12s → 12*32.73 ≈ 393px
    const midTick = ticks[6];
    const midLeft = parseInt((midTick.match(/left:\s*(\d+)px/) || [])[1] || '0', 10);
    assert('中段刻度（12.0s）left ≈ 393px', Math.abs(midLeft - 393) < 5,
      'actual=' + midLeft);
  }
}

console.log('\n[7] 拖动后 viewRange 仍 = 22，状态层不膨胀（回归上一轮修复）');
{
  const fnsSrc = [
    '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
    '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
    '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
    '_capFinalOutputDuration', '_capNormFrozen', '_capFrozenLeftCutId', '_capFrozenRightCutId',
    '_capSourceToOutput', '_capOutputToSource', 'renderCaptionsTimelineHeader'
  ].map(name => {
    const re = new RegExp('function\\s+' + name + '\\s*\\(', 'g');
    const mm = re.exec(html);
    if (!mm) throw new Error('not found: ' + name);
    let depth = 0, end = -1;
    for (let j = mm.index; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    return html.slice(mm.index, end + 1);
  }).join('\n\n');

  const vm = require('vm');
  const sb = vm.createContext({ console, Math, Date });
  vm.runInContext(`
    var state = {
      subtitleData: {
        rows: [], segments: [{ id:'s1', rowId:'r1', start:0, end:4, audioSec:null, userMoved:false }],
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
    var maxObservedSegEnd = 0;
    var maxObservedVR = 22;
    for (var i = 0; i < 100; i++) {
      var dx = (i % 20 < 10) ? 20 : -20;
      var ds = dx / _captionPxPerSec();
      var desiredRaw = seg.start + ds;
      var maxStart = Math.max(0, dur - len);
      if (desiredRaw < 0) desiredRaw = 0;
      if (desiredRaw > maxStart) desiredRaw = maxStart;
      var fit = _capFitSegment(desiredRaw, desiredRaw + len, { ignoreSegId: 's1', keepLen: true });
      if (fit) {
        seg.start = _captionSnap(fit.start);
        seg.end = _captionSnap(Math.min(dur, fit.end));
      }
      _capRecomputeViewRange();
      if (seg.end > maxObservedSegEnd) maxObservedSegEnd = seg.end;
      if (state.subtitleData.viewRange.end > maxObservedVR) maxObservedVR = state.subtitleData.viewRange.end;
    }
    __maxSegEnd = maxObservedSegEnd;
    __maxVR = maxObservedVR;
  `, sb);
  assert('100 次反复拖动后 seg.end ≤ 22.05', sb.__maxSegEnd <= 22.05,
    'actual=' + sb.__maxSegEnd);
  assert('100 次反复拖动后 viewRange.end = 22（不偷偷涨）', sb.__maxVR === 22,
    'actual=' + sb.__maxVR);
}

console.log('\n[8] 视觉数据：拖到最右时 seg.right 像素 = sub-inner width 像素 = 720');
{
  const fnsSrc = [
    '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
    '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
    '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
    'renderCaptionsSubtitleTrack',
    '_capFinalOutputDuration', '_capNormFrozen', '_capFrozenLeftCutId', '_capFrozenRightCutId',
    '_capSourceToOutput', '_capOutputToSource'
  ].map(name => {
    const re = new RegExp('function\\s+' + name + '\\s*\\(', 'g');
    const mm = re.exec(html);
    if (!mm) throw new Error('not found: ' + name);
    let depth = 0, end = -1;
    for (let j = mm.index; j < html.length; j++) {
      const c = html[j];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    return html.slice(mm.index, end + 1);
  }).join('\n\n');

  const vm = require('vm');
  const sb = vm.createContext({ console, Math, Date, Object, Array, String, Number, parseInt, parseFloat });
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
    _capRecomputeViewRange();
    var h = renderCaptionsSubtitleTrack(state.subtitleData);
    // vm 沙箱里 regex literal 在模板字符串里会被 \\ 转义掉，所以用 new RegExp
    var m = h.match(/data-sub-inner style="([^"]+)"/);
    var innerStyle = m ? m[1] : '';
    var wRe = new RegExp('width: ?([0-9]+)px');
    var wMatch = wRe.exec(innerStyle);
    var innerW = wMatch ? parseInt(wMatch[1], 10) : 0;
    var segRe = new RegExp('data-seg-id="[^"]+" data-seg-row="[^"]+" style="([^"]+)"');
    var m2 = segRe.exec(h);
    var segStyle = m2 ? m2[1] : '';
    var leftRe = new RegExp('left: ?([0-9.+-]+)px');
    var widthRe = new RegExp('width: ?([0-9.+-]+)px');
    var segLeft = parseFloat((leftRe.exec(segStyle) || [])[1] || '0');
    var segWidth = parseFloat((widthRe.exec(segStyle) || [])[1] || '0');
    __innerW = innerW;
    __segRight = segLeft + segWidth;
  `, sb);
  console.log('  inner width:', sb.__innerW, 'seg.right:', sb.__segRight);
  assert('inner width = 720', sb.__innerW === 720, 'actual=' + sb.__innerW);
  assert('seg.right = 720 = inner width（视觉无空隙）',
    Math.abs(sb.__segRight - 720) < 0.5, 'actual=' + sb.__segRight);
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
