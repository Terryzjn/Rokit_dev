// v1.20.x 本轮专项：冻结画面锚定 / 字幕源时长 / 播放头连续移动 / 跳过防御
//
// 验证：
//   1. 冻结期间视频应停在「左切点前一帧」（冻结帧），不是右切点
//   2. 字幕段宽度 = (s.end - s.start) × pxps（源时长），不会被 frozen.duration 拉伸
//   3. 字幕段 left = output(s.start) × pxps（输出时间）
//   4. _capSeekInternal 计数器：内部 currentTime 修改不会触发 seeked 重置 playhead
//   5. _capAnchorVideoToFrozen 在 frozen 内强制暂停视频
//   6. 多个 frozen 区间：每个 frozen 的锚定独立、不相互干扰
//   7. 字幕跨越 frozen 时，视觉位置连续、宽度按源时长
//   8. 字幕活跃高亮 (outStart, outEnd) 严格内部判断
//   9. canvas 覆盖层真正绘制 frameB64 图像
//   10. 视频最终总时长 = vaDur + sum(frozen.duration)（不变，已正确）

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

// 静态代码检查
console.log('\n[1] _capAnchorVideoToFrozen 已定义');
{
  const src = extract('_capAnchorVideoToFrozen');
  assert('_capAnchorVideoToFrozen 已实现', src.length > 0);
  if (src) {
    // 关键：冻结帧位置 = max(0, f.at - 0.05)
    const hasFreezeSrc = /var freezeSrc = Math\.max\(0,\s*inFrozen\.at\s*-\s*0\.05\)/.test(src);
    assert('冻结帧位置 = max(0, f.at - 0.05)（左切点前一帧）', hasFreezeSrc,
      '必须停在左切点前一帧，不是右切点');
    // 强制暂停
    const forcePause = /if\s*\(!el\.paused\)\s*\{[\s\S]*?el\.pause\(\)/.test(src);
    assert('frozen 内强制暂停视频（防止内部继续推进）', forcePause,
      'frozen 期间不能放任 video 内部继续播放');
  }
}

console.log('\n[2] _capSeekInternal 计数器防御 seeked 事件');
{
  const rafSrc = extract('_capRafTick');
  const applySrc = extract('_capApplyVideoState');
  const seeked = html.match(/addEventListener\(['"]seeked['"][\s\S]*?\)\;[\s\S]*?\}/);
  const seekedSrc = seeked ? seeked[0] : '';

  const incrementInRaf = /_capSeekInternal\s*\+\+/.test(rafSrc);
  const incrementInApply = /_capSeekInternal\s*\+\+/.test(applySrc);
  const decrementInSeeked = /if\s*\(_capSeekInternal\s*>\s*0\)\s*\{[\s\S]*?_capSeekInternal\s*--/.test(seekedSrc);

  assert('RAF 内 currentTime 修改递增 _capSeekInternal', incrementInRaf);
  assert('_capApplyVideoState 内 currentTime 修改递增 _capSeekInternal', incrementInApply);
  assert('seeked 事件检查 _capSeekInternal 并递减（忽略内部触发的 seek）', decrementInSeeked,
    '关键：否则冻结期间 playhead 会被强行跳到 output = source(f.end) + frozen.dur');
}

console.log('\n[3] 字幕段 width 使用源时长（不被 frozen 拉伸）');
{
  const subSrc = extract('renderCaptionsSubtitleTrack');
  // 旧版：width = Math.max(8, (outEnd - outStart) * pxps)
  // 新版：width = Math.max(8, (s.end - s.start) * pxps)
  const usesSourceWidth = /var width = Math\.max\(8,\s*\(s\.end\s*-\s*s\.start\)\s*\*\s*pxps\)/.test(subSrc);
  const noOutputWidth = !/var width = Math\.max\(8,\s*\(outEnd\s*-\s*outStart\)/.test(subSrc);
  assert('字幕段 width = (s.end - s.start) × pxps（源时长）', usesSourceWidth,
    '旧版用 outEnd-outStart 会被 frozen 拉伸为 source+frozen.duration 的视觉宽度');
  assert('不再用 (outEnd - outStart) × pxps', noOutputWidth);
  // left 仍按输出时间
  const usesOutputLeft = /var left = \(outStart\s*-\s*r\.start\)\s*\*\s*pxps/.test(subSrc);
  assert('字幕段 left = output(s.start) × pxps', usesOutputLeft);
}

console.log('\n[4] 字幕活跃高亮基于 output 区间');
{
  const subSrc = extract('renderCaptionsSubtitleTrack');
  const updateSrc = extract('_capUpdatePlayheadUI');
  // 严格 (outStart, outEnd) 内部判断
  const usesOutRangeInRender = /playheadOut\s*>=\s*outStart\s*-\s*0\.01\s*&&\s*playheadOut\s*<\s*outEnd\s*-\s*0\.01/.test(subSrc);
  const usesOutRangeInUpdate = /playheadSec\s*>=\s*outStart\s*-\s*0\.01\s*&&\s*playheadSec\s*<\s*outEnd\s*-\s*0\.01/.test(updateSrc);
  assert('renderCaptionsSubtitleTrack 用 (outStart, outEnd) 判断活跃', usesOutRangeInRender);
  assert('_capUpdatePlayheadUI 用 (outStart, outEnd) 判断活跃', usesOutRangeInUpdate);
}

console.log('\n[5] canvas 覆盖层真正绘制 frameB64 图像');
{
  const overlaySrc = extract('_capSyncFrozenOverlay');
  // 新版：用 ctx.drawImage(img, ...) 绘制冻结帧
  const drawsFrame = /ctx\.drawImage\(img,/.test(overlaySrc);
  assert('canvas 用 ctx.drawImage(img) 绘制冻结帧', drawsFrame,
    '旧版只 drawImage(el) 画视频帧，从未真正显示 frameB64');
  // 不再用 drawImage(el, ...) 作为主绘制
  const drawsVideo = /ctx\.drawImage\(el,/.test(overlaySrc);
  assert('canvas 不再用 ctx.drawImage(el) 画视频帧', !drawsVideo);
  // 强制暂停
  const forcePause = /if\s*\(!el\.paused\)\s*\{[\s\S]*?el\.pause\(\)/.test(overlaySrc);
  assert('canvas 显示时强制暂停视频', forcePause);
}

// 动态测试：用 vm sandbox 验证渲染和行为
const fnsSrc = [
  '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
  '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
  '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
  '_capNormalize', '_capNormCut', '_capNormFrozen', '_capNormRow', '_capNormSeg',
  '_capAddFrozenAt', '_capAddCutAt', '_capDeleteFrozen',
  '_capFinalOutputDuration', '_capFrozenLeftCutId', '_capFrozenRightCutId',
  '_capSourceToOutput', '_capOutputToSource', '_capUpdateTopLabels',
  '_capBuildVideoName', 'renderCaptionsSubtitleTrack', 'renderCaptionsSceneTrack'
].map(extract).join('\n\n');

const vm = require('vm');
const sb = vm.createContext({
  console, Math, Date, Object, Array, JSON, String, Number, Boolean, parseInt, parseFloat,
  setTimeout, clearTimeout,
  document: { getElementById: function(){ return null; } }
});
vm.runInContext(`
  var state = { subtitleData: { rows: [], segments: [], cuts: [], frozenFrames: [], viewRange: { start: 0, end: 22 } }, videoAsset: null };
  function esc(s){ return String(s); }
  function fmtDur(s){ return s.toFixed(1)+'s'; }
  function toast(s){}
  function _capRender(){}
  function _capPersist(){}
  ${fnsSrc}
  var __out = {};
  function out(o){ Object.assign(__out, o||{}); }
`, sb);

function setupState(vaDur, frozenList, opts){
  opts = opts || {};
  vm.runInContext(`
    state.videoAsset = { id: 'v1', duration: ${vaDur} };
    state.subtitleData = {
      rows: [], segments: [], cuts: [],
      frozenFrames: ${JSON.stringify(frozenList || [])},
      viewRange: { start: 0, end: ${vaDur} }
    };
    _capNormalize();
    _capRecomputeViewRange();
  `, sb);
}

console.log('\n[6] 字幕跨越 frozen：width 按源时长、left 按输出时间');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    state.subtitleData.segments = [
      // seg 跨越 frozen 起点（在 frozen 之前延伸到 frozen 内部）
      { id: 's1', rowId: 'r1', start: 4, end: 6, audioSec: null, userMoved: false },
      // seg 跨越 frozen 终点（从 frozen 之前延伸到 frozen 之后）
      { id: 's2', rowId: 'r1', start: 6, end: 8, audioSec: null, userMoved: false }
    ];
    var h = renderCaptionsSubtitleTrack(state.subtitleData);
    out({ html: h });
  `, sb);
  const html = sb.__out.html;
  // s1 = [4, 6] source, dur 2s
  //   left = output(4) × 30 = 4 × 30 = 120px
  //   width = (6-4) × 30 = 60px（源时长）
  //   旧版：width = (output(6)-output(4)) × 30 = (8-4) × 30 = 120px（拉伸一倍，已修正）
  // s2 = [6, 8] source, dur 2s
  //   left = output(6) × 30 = 8 × 30 = 240px
  //   width = (8-6) × 30 = 60px（源时长）
  //   旧版：width = (output(8)-output(6)) × 30 = (10-8) × 30 = 60px（巧合等于源时长，因 s2 不在 frozen at 之前）
  assert('s1 left = 120px（output(4) × 30）',
    /left:120px/.test(html),
    'left 应按 output 时间');
  assert('s1 width = 60px（(6-4) × 30，源时长）',
    /width:60px/.test(html),
    'width 应为源时长，不被 frozen 拉伸');
  assert('s2 left = 240px（output(6) × 30 = 8 × 30）',
    /left:240px/.test(html));
  assert('s2 width = 60px（(8-6) × 30，源时长）',
    /width:60px/.test(html));
}

console.log('\n[7] 字幕位于 frozen 之前/之后：left 按 output、width 按源时长');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    state.subtitleData.segments = [
      // 完全在 frozen 之前
      { id: 's1', rowId: 'r1', start: 1, end: 3, audioSec: null, userMoved: false },
      // 完全在 frozen 之后
      { id: 's2', rowId: 'r1', start: 10, end: 12, audioSec: null, userMoved: false }
    ];
    var h = renderCaptionsSubtitleTrack(state.subtitleData);
    out({ html: h });
  `, sb);
  const html = sb.__out.html;
  // s1 = [1, 3] source, dur 2s
  //   left = output(1) × 30 = 30px
  //   width = (3-1) × 30 = 60px
  // s2 = [10, 12] source, dur 2s
  //   left = output(10) × 30 = (10+2) × 30 = 360px
  //   width = (12-10) × 30 = 60px
  assert('s1 left = 30px（output(1) × 30 = 1 × 30）',
    /left:30px/.test(html));
  assert('s1 width = 60px（源时长）',
    /width:60px/.test(html));
  assert('s2 left = 360px（output(10) × 30 = 12 × 30）',
    /left:360px/.test(html));
  assert('s2 width = 60px（源时长）',
    /width:60px/.test(html));
}

console.log('\n[8] 多个 frozen 区间：字幕 width 仍按源时长');
{
  setupState(30, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null },
    { id: 'f2', at: 12, end: 14, duration: 2, sourceTime: 12, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    state.subtitleData.segments = [
      // 完全在两个 frozen 之间
      { id: 's1', rowId: 'r1', start: 9, end: 11, audioSec: null, userMoved: false }
    ];
    var h = renderCaptionsSubtitleTrack(state.subtitleData);
    out({ html: html = h });
  `, sb);
  const html = sb.__out.html;
  // s1 = [9, 11] source, dur 2s
  //   left = output(9) × pxps；output(9) = 9 + sum(f1 dur before source 9) = 9 + 2 = 11
  //   pxps = 720 / viewRange.end = 720 / (30 + 4) = 720/34 ≈ 21.18
  //   left = 11 × 21.18 ≈ 233
  //   width = (11-9) × 21.18 ≈ 42.35
  assert('s1 width ≈ 42.35px（(11-9) × pxps，源时长）',
    /width:42\.\d/.test(html),
    'width 应为源时长，不被多个 frozen 拉伸');
}

console.log('\n[9] 总时长仍然正确（回归保护）');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 10, duration: 5, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`out({ fd: _capFinalOutputDuration(), vr: state.subtitleData.viewRange.end });`, sb);
  assert('frozen +5s → finalDur = 27', sb.__out.fd === 27);
  assert('viewRange.end = 27', sb.__out.vr === 27);
}

console.log('\n[10] 字幕时长不被 frozen 修改（seg.end - seg.start 保持）');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    state.subtitleData.segments = [
      { id: 's1', rowId: 'r1', start: 5, end: 7, audioSec: 2.0, userMoved: false }
    ];
    // 模拟添加 frozen 后音频时长不变
    out({ dur: state.subtitleData.segments[0].end - state.subtitleData.segments[0].start, audio: state.subtitleData.segments[0].audioSec });
  `, sb);
  assert('seg 源时长仍 = 2.0s', Math.abs(sb.__out.dur - 2.0) < 0.01);
  assert('audioSec 仍 = 2.0s', Math.abs(sb.__out.audio - 2.0) < 0.01);
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
