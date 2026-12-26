// v1.20.x 本轮专项：冻结区间内字幕 / 播放头 / 播放 / 顶部总时长同步
//
// 验证：
//   1. 顶部时间标签 / 文件名使用「最终输出时间 / 最终输出时长」而非 el.duration
//   2. _capUpdateTopLabels / _capBuildVideoName 正确刷新
//   3. _capOutputToSource 在「playhead 越过右切点之后」正确反推到 source
//   4. 字幕片段在 frozen 区间内仍正常显示（渲染层）
//   5. 字幕活跃高亮基于输出时间，不因 frozen 而误判
//   6. 多 frozen 区间总时长正确且不重复累加
//   7. 草稿恢复保持 frozen + 总时长正确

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
console.log('\n[1] _capBuildVideoName / _capUpdateTopLabels 已定义');
{
  const buildSrc = extract('_capBuildVideoName');
  const updateSrc = extract('_capUpdateTopLabels');
  assert('_capBuildVideoName 已定义', buildSrc.length > 0);
  assert('_capUpdateTopLabels 已定义', updateSrc.length > 0);
  if (buildSrc) {
    assert('_capBuildVideoName 拼接源 + 冻结 → 最终',
      /源.*\+.*冻结.*→.*最终/.test(buildSrc) || /源.*\+.*sumFrozen.*→/.test(buildSrc));
  }
  if (updateSrc) {
    assert('_capUpdateTopLabels 写入 captionVideoName',
      /captionVideoName/.test(updateSrc));
    assert('_capUpdateTopLabels 写入 captionVideoTime',
      /captionVideoTime/.test(updateSrc));
    assert('_capUpdateTopLabels 用 _capFinalOutputDuration',
      /_capFinalOutputDuration/.test(updateSrc));
  }
}

console.log('\n[2] captionVideoTime 初始化不再用 el.duration');
{
  // 旧版：onloadedmetadata 直接写 el.currentTime / el.duration
  const attachSrc = extract('captionAttachVideo');
  const hasOldPattern = /timeEl\.textContent\s*=\s*fmtDur\(el\.currentTime\)\s*\+\s*['"`]\s*\/\s*['"`]\s*\+\s*fmtDur\(el\.duration\)/.test(attachSrc);
  assert('onloadedmetadata 不再用 el.currentTime / el.duration', !hasOldPattern,
    'captionVideoTime 现在只走 _capUpdateTopLabels，使用最终输出时间');
}

console.log('\n[3] 字幕片段在 frozen 内仍正常渲染（使用 output 时间尺度）');
{
  // renderCaptionsSubtitleTrack 用 _capSourceToOutput(s.start/end) 算 left/width
  const subSrc = extract('renderCaptionsSubtitleTrack');
  const usesOut = /var outStart = _capSourceToOutput\(s\.start\)/.test(subSrc) &&
    /var outEnd = _capSourceToOutput\(s\.end\)/.test(subSrc);
  assert('字幕片段 left/width 基于 output 时间', usesOut,
    'frozen 区间内的字幕片段也要按 output 渲染，否则位置错乱');
}

console.log('\n[4] 字幕活跃高亮基于 output 时间（含 frozen 延长）');
{
  const subSrc = extract('renderCaptionsSubtitleTrack');
  const hasActiveCls = /caption-seg-active/.test(subSrc) &&
    /playheadOut\s*>=?\s*outStart/.test(subSrc);
  assert('playheadOut 与 outStart/outEnd 比较', hasActiveCls);
  const updateSrc = extract('_capUpdatePlayheadUI');
  const liveUpdate = /caption-seg-active/.test(updateSrc);
  assert('_capUpdatePlayheadUI 实时维护活跃段高亮（不重建 DOM）', liveUpdate);
}

console.log('\n[5] 切点拖动 onMove 触发 _capUpdateTopLabels');
{
  const dragSrc = extract('_captionDragCut');
  const callsUpdate = /_capUpdateTopLabels\(\)/.test(dragSrc);
  assert('拖动切点时实时刷新顶部时长', callsUpdate,
    '用户拖右切点拉长冻结 → 顶部视频总时长应同步增加');
}

console.log('\n[6] _capAddFrozenAt / _capDeleteFrozen 也刷新顶部时长');
{
  const addSrc = extract('_capAddFrozenAt');
  const delSrc = extract('_capDeleteFrozen');
  assert('_capAddFrozenAt 调用 _capUpdateTopLabels', /_capUpdateTopLabels/.test(addSrc));
  assert('_capDeleteFrozen 调用 _capUpdateTopLabels', /_capUpdateTopLabels/.test(delSrc));
}

console.log('\n[7] _capOutputToSource 在「越过右切点之后」正确反推');
// 动态测试
const fnsSrc = [
  '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
  '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
  '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
  '_capNormalize', '_capNormCut', '_capNormFrozen', '_capNormRow', '_capNormSeg',
  '_capAddFrozenAt', '_capAddCutAt', '_capDeleteFrozen',
  '_capFinalOutputDuration', '_capFrozenLeftCutId', '_capFrozenRightCutId',
  '_capSourceToOutput', '_capOutputToSource', '_capUpdateTopLabels',
  '_capBuildVideoName'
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
    state.videoAsset = { id: 'v1', duration: ${vaDur}, fileName: 'test.mp4' };
    state.subtitleData = {
      rows: [], segments: [],
      cuts: ${JSON.stringify(opts.cuts || [])},
      frozenFrames: ${JSON.stringify(frozenList || [])},
      viewRange: { start: 0, end: ${vaDur} }
    };
    _capNormalize();
    _capRecomputeViewRange();
  `, sb);
}

{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    var cases = [
      { out: 0, src: 0 },      // 起点
      { out: 4, src: 4 },      // frozen 之前
      { out: 5, src: 5 },      // outAt 端点（source = f.at）
      { out: 5.5, src: 7 },    // 严格内部（source = f.end）
      { out: 6.9, src: 7 },    // 接近右切点（source = f.end）
      { out: 7, src: 7 },      // outEnd 端点（source = f.end）
      { out: 7.5, src: 5.5 },  // 越过右切点 0.5s（source = 5.5）
      { out: 8, src: 6 },      // 越过右切点 1s（source = 6）
      { out: 9, src: 7 },      // 越过右切点 2s（source = 7）
      { out: 12, src: 10 },    // frozen 之后 3s
      { out: 22, src: 20 }     // 终点
    ];
    var results = cases.map(function(c){
      return { out: c.out, src: _capOutputToSource(c.out) };
    });
    out({ results: results });
  `, sb);
  const exp = { 0: 0, 4: 4, 5: 5, 5.5: 7, 6.9: 7, 7: 7, 7.5: 5.5, 8: 6, 9: 7, 12: 10, 22: 20 };
  sb.__out.results.forEach(function(r){
    const e = exp[r.out];
    assert('output ' + r.out + ' → source ' + e + '（实际=' + r.src + '）',
      Math.abs(r.src - e) < 0.05,
      'got ' + r.src);
  });
}

console.log('\n[8] 多个 frozen 不重复累加总时长');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null },
    { id: 'f2', at: 12, end: 16, duration: 4, sourceTime: 12, frameB64: null, frameMime: null },
    { id: 'f3', at: 18, end: 19, duration: 1, sourceTime: 18, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    out({ fd: _capFinalOutputDuration() });
    out({ vr: state.subtitleData.viewRange.end });
  `, sb);
  assert('3 个 frozen 总时长 = 22 + 2 + 4 + 1 = 29', sb.__out.fd === 29);
  assert('viewRange.end 同步 = 29', sb.__out.vr === 29);
}

console.log('\n[9] 草稿恢复保持 frozen + 总时长正确');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: 'BASE64DATA', frameMime: 'image/jpeg' }
  ]);
  vm.runInContext(`
    var saved = JSON.parse(JSON.stringify(state.subtitleData.frozenFrames));
    var savedVR = JSON.parse(JSON.stringify(state.subtitleData.viewRange));
    state.subtitleData.frozenFrames = [];
    state.subtitleData.frozenFrames = saved;
    state.subtitleData.viewRange = savedVR;
    _capNormalize();
    _capRecomputeViewRange();
    out({
      fr: state.subtitleData.frozenFrames.map(function(f){ return { id: f.id, end: f.end, duration: f.duration, hasFrame: !!f.frameB64 }; }),
      vr: state.subtitleData.viewRange.end,
      fd: _capFinalOutputDuration()
    });
  `, sb);
  assert('frozen 完整恢复（含 frameB64）',
    sb.__out.fr.length === 1 && sb.__out.fr[0].hasFrame === true);
  assert('viewRange.end 保持 24', sb.__out.vr === 24);
  assert('f.end 仍是 7（不重复累加）', sb.__out.fr[0].end === 7);
  assert('最终输出时长 24', sb.__out.fd === 24);
}

console.log('\n[10] _capBuildVideoName 反映冻结延长');
{
  vm.runInContext(`
    var va = { fileName: 'demo.mp4', duration: 22 };
    var noFrozen = _capBuildVideoName(va);
    state.subtitleData.frozenFrames = [
      { id: 'f1', at: 5, end: 10, duration: 5, sourceTime: 5 }
    ];
    var withFrozen = _capBuildVideoName(va);
    out({ noFrozen: noFrozen, withFrozen: withFrozen });
  `, sb);
  assert('无 frozen 时仅显示源时长', /22\.0s/.test(sb.__out.noFrozen));
  assert('有 frozen 时显示源 + 冻结 → 最终',
    /源 22\.0s.*冻结 5\.0s.*最终 27\.0s/.test(sb.__out.withFrozen),
    'actual=' + sb.__out.withFrozen);
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
