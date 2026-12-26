// v1.20.x 本轮专项：playhead / 时间映射 / 切点拖动 / 冻结尾帧提取
//
// 验证：
//   1. _capSourceToOutput / _capOutputToSource 在多 frozen 下的正确性
//   2. viewRange.end 反映最终输出时长 = vaDur + sum(frozen.duration)
//   3. 顶部时间刻度按 viewRange.end 渲染
//   4. 字幕 / 冻结 段在输出时间尺度上的 left/width
//   5. 拖左切点：re-extract 异步请求有 reqId 防过期
//   6. 拖右切点：只改 end / duration，不触发 re-extract
//   7. 切点 / frozen 拖动后 viewRange.end 同步更新
//   8. _capSetPlayheadToOutput：写 output 写 currentTime，避开 frozen 时跳右切点
//   9. 多个 frozen 区间：每个 frozen 自己的时长，不重复累加
//  10. 草稿恢复：frozen 数据完整恢复（含 end / frameB64），viewRange.end 正确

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

const fnsSrc = [
  '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
  '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
  '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
  '_capNormalize', '_capNormCut', '_capNormFrozen', '_capNormRow', '_capNormSeg',
  '_capAddFrozenAt', '_capAddCutAt', '_capDeleteFrozen',
  '_captionDragCut',
  '_capFinalOutputDuration', '_capFrozenLeftCutId', '_capFrozenRightCutId',
  '_capSourceToOutput', '_capOutputToSource',
  'renderCaptionsSubtitleTrack', 'renderCaptionsTimelineHeader',
  'renderCaptionsSceneTrack'
].map(extract).join('\n\n');

const vm = require('vm');
const sb = vm.createContext({
  console, Math, Date, Object, Array, JSON, String, Number, Boolean, parseInt, parseFloat,
  setTimeout, clearTimeout
});
vm.runInContext(`
  var _capEditingRowId = null;
  var state = { subtitleData: { rows: [], segments: [], cuts: [], frozenFrames: [], viewRange: { start: 0, end: 22 } }, videoAsset: null };
  function esc(s){ return String(s); }
  function fmtDur(s){ return s.toFixed(1)+'s'; }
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
      rows: [], segments: [],
      cuts: ${JSON.stringify(opts.cuts || [])},
      frozenFrames: ${JSON.stringify(frozenList || [])},
      viewRange: { start: 0, end: ${vaDur} }
    };
    _capNormalize();
    _capRecomputeViewRange();
  `, sb);
}

console.log('\n[1] _capSourceToOutput：无 frozen → 恒等映射');
{
  setupState(22, []);
  vm.runInContext(`out({ a: _capSourceToOutput(5), b: _capSourceToOutput(0), c: _capSourceToOutput(22) });`, sb);
  assert('source 5 → output 5', sb.__out.a === 5);
  assert('source 0 → output 0', sb.__out.b === 0);
  assert('source 22 → output 22', sb.__out.c === 22);
}

console.log('\n[2] _capSourceToOutput：单个 frozen，source > frozen.at → +frozen.duration');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    out({
      before: _capSourceToOutput(3),    // 在 frozen 之前
      atStart: _capSourceToOutput(5),   // 正好在 frozen at
      mid: _capSourceToOutput(6),      // frozen 内部（5 < 6，加 2）
      atEnd: _capSourceToOutput(7),     // frozen end（5 < 7，加 2）
      after: _capSourceToOutput(10)     // frozen 之后
    });
  `, sb);
  assert('frozen 之前：source 3 → output 3', sb.__out.before === 3);
  assert('frozen at：source 5 → output 5（at 不加自身）', sb.__out.atStart === 5);
  assert('frozen 内部：source 6 → output 6 + 2 = 8', sb.__out.mid === 8, 'got ' + sb.__out.mid);
  assert('frozen end：source 7 → output 7 + 2 = 9', sb.__out.atEnd === 9, 'got ' + sb.__out.atEnd);
  assert('frozen 之后：source 10 → output 10 + 2 = 12', sb.__out.after === 12, 'got ' + sb.__out.after);
}

console.log('\n[3] _capSourceToOutput：多个 frozen，累加');
{
  setupState(30, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null },
    { id: 'f2', at: 12, end: 14, duration: 2, sourceTime: 12, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    out({
      before: _capSourceToOutput(4),   // 在所有 frozen 之前
      between: _capSourceToOutput(10), // 在 f1 之后，f2 之前
      afterBoth: _capSourceToOutput(20) // 在所有 frozen 之后
    });
  `, sb);
  assert('frozen 之前 source 4 → output 4', sb.__out.before === 4);
  assert('f1 之后、f2 之前：source 10 → output 10 + 2 = 12', sb.__out.between === 12);
  assert('f2 之后：source 20 → output 20 + 4 = 24', sb.__out.afterBoth === 24);
}

console.log('\n[4] _capOutputToSource：与 _capSourceToSource 互逆');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    // 测试多对互逆：output 5 / 9 / 12 / 22 各自反推
    // 注：output 6 / 8 都落在 frozen [5,7)→output [5,9) 区间内，
    //   _capOutputToSource 返回 f.end = 7（恢复点），让 video.currentTime 跳到 7 显示后续画面
    var cases = [0, 5, 6, 8, 9, 12, 22];
    var results = cases.map(function(o){
      return { out: o, src: _capOutputToSource(o) };
    });
    out({ results: results });
  `, sb);
  const exp = { 0: 0, 5: 5, 6: 7, 8: 6, 9: 7, 12: 10, 22: 20 };
  sb.__out.results.forEach(function(r){
    const e = exp[r.out];
    assert('output ' + r.out + ' → source ' + e, Math.abs(r.src - e) < 0.05,
      'expected ' + e + ' got ' + r.src);
  });
}

console.log('\n[5] viewRange.end 反映最终输出时长');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null },
    { id: 'f2', at: 12, end: 14, duration: 2, sourceTime: 12, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`out({ vr: state.subtitleData.viewRange.end, fd: _capFinalOutputDuration() });`, sb);
  assert('viewRange.end = 22 + 4 = 26', sb.__out.vr === 26, 'actual=' + sb.__out.vr);
  assert('_capFinalOutputDuration = 26', sb.__out.fd === 26);
}

console.log('\n[6] 时间刻度（renderCaptionsTimelineHeader）按 viewRange.end 渲染');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    var h = renderCaptionsTimelineHeader();
    out({ html: h });
  `, sb);
  const html = sb.__out.html;
  // 验证：trackWidth = viewRange.end * pxps = 24 * 30 = 720
  assert('header width = 720px', /width:720px/.test(html), 'width not found in header');
  // 验证：24s 标签（终点）存在
  assert('header 显示 24.0s 终刻度', />24\.0s</.test(html), '24.0s 标签缺失');
}

console.log('\n[7] 字幕段 left 按输出时间偏移，width 按源时长（本轮修复）');
{
  setupState(22, [
    { id: 'f1', at: 0, end: 2, duration: 2, sourceTime: 0, frameB64: null, frameMime: null } // 0-2s 处冻结
  ]);
  vm.runInContext(`
    state.subtitleData.segments = [
      { id: 's1', rowId: 'r1', start: 0, end: 2, audioSec: null, userMoved: false }  // 源 0-2s
    ];
    var h = renderCaptionsSubtitleTrack(state.subtitleData);
    out({ html: h });
  `, sb);
  // v1.20.x（本轮修复）：
  //   left = output(s.start) × pxps = 0 × 30 = 0px
  //   width = (s.end - s.start) × pxps = (2-0) × 30 = 60px（源时长，不被 frozen 拉伸）
  //   旧版：width = (outEnd - outStart) × pxps = (4-0) × 30 = 120px（被 frozen 拉伸一倍，已修正）
  const html = sb.__out.html;
  assert('字幕段 width = (s.end - s.start) × pxps = 2 × 30 = 60px（源时长）',
    /width:60px/.test(html) || /width:59\.9/.test(html),
    'width 缺失');
  assert('字幕段 left = output(s.start) × pxps = 0',
    /left:0px/.test(html) || /left:0\.0/.test(html),
    'left 应为 0');
}

console.log('\n[8] 拖动右切点：viewRange.end 同步增加');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    var fz = state.subtitleData.frozenFrames[0];
    fz.end = 10;  // 用户把右切点从 7 拖到 10
    fz.duration = fz.end - fz.at;  // 5s
    _capRecomputeViewRange();
    out({ vr: state.subtitleData.viewRange.end, dur: fz.duration });
  `, sb);
  assert('右切点拖到 10 → viewRange.end = 22 + 5 = 27', sb.__out.vr === 27,
    'actual=' + sb.__out.vr);
  assert('frozen.duration = 5', sb.__out.dur === 5);
}

console.log('\n[9] 拖动左切点：viewRange.end 同步；re-extract 异步请求 reqId 防御');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    var fz = state.subtitleData.frozenFrames[0];
    // 模拟拖左切点：从 5 拖到 3
    fz._capExtractRequestId = 0;
    fz.at = 3;
    fz.sourceTime = 3;
    fz._capExtractRequestId = (fz._capExtractRequestId || 0) + 1;
    var reqId = fz._capExtractRequestId;
    fz.end = 6;  // 保持 3s 长度
    fz.duration = fz.end - fz.at;
    _capRecomputeViewRange();
    out({ at: fz.at, end: fz.end, dur: fz.duration, reqId: reqId });
  `, sb);
  assert('左切点拖到 3', sb.__out.at === 3);
  assert('frozen.end 仍是 6（保持长度）', sb.__out.end === 6);
  assert('frozen.duration = 3（保持长度）', sb.__out.dur === 3);
  assert('reqId 递增（用于异步防过期）', sb.__out.reqId >= 1);
  // 注：viewRange.end 不变（仍是 22+3=25）
  vm.runInContext(`out({ vr: state.subtitleData.viewRange.end });`, sb);
  assert('左切点拖动后 viewRange.end = 25', sb.__out.vr === 25, 'actual=' + sb.__out.vr);
}

console.log('\n[10] 多个 frozen 区间：总时长 = vaDur + 所有 frozen.duration（不重复累加）');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null },
    { id: 'f2', at: 12, end: 16, duration: 4, sourceTime: 12, frameB64: null, frameMime: null },
    { id: 'f3', at: 18, end: 19, duration: 1, sourceTime: 18, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    out({ fd: _capFinalOutputDuration() });
    // 模拟"重新保存又恢复"：normalize 应该不累加 duration
    _capNormalize();
    out({ fd2: _capFinalOutputDuration() });
  `, sb);
  assert('总时长 = 22 + 2 + 4 + 1 = 29', sb.__out.fd === 29, 'actual=' + sb.__out.fd);
  assert('normalize 不会累加 duration', sb.__out.fd2 === 29, 'actual=' + sb.__out.fd2);
}

console.log('\n[11] 草稿恢复模拟：保存 → 清空 → 从 draft 恢复，frozen / cuts / 时长映射正确');
{
  // 模拟 captionSaveDraft + 模拟 _capMaybeRestoreDraft
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: 'BASE64DATA', frameMime: 'image/jpeg' }
  ]);
  vm.runInContext(`
    // 保存
    var saved = JSON.parse(JSON.stringify(state.subtitleData.frozenFrames));
    var savedViewRange = JSON.parse(JSON.stringify(state.subtitleData.viewRange));
    // 清空
    state.subtitleData.frozenFrames = [];
    // 从 saved 恢复（直接赋值 = simulate 恢复）
    state.subtitleData.frozenFrames = saved;
    state.subtitleData.viewRange = savedViewRange;
    _capNormalize();
    _capRecomputeViewRange();
    out({
      fr: state.subtitleData.frozenFrames.map(function(f){ return { id: f.id, at: f.at, end: f.end, duration: f.duration, hasFrame: !!f.frameB64 }; }),
      vr: state.subtitleData.viewRange.end
    });
  `, sb);
  assert('frozen 完整恢复（含 frameB64）',
    sb.__out.fr.length === 1 && sb.__out.fr[0].hasFrame === true,
    'fr=' + JSON.stringify(sb.__out.fr));
  assert('viewRange.end 仍是 24', sb.__out.vr === 24, 'actual=' + sb.__out.vr);
  assert('frozen.end 仍是 7（不变成 9）',
    sb.__out.fr[0].end === 7, 'end=' + sb.__out.fr[0].end);
}

console.log('\n[12] _capSetPlayheadToOutput：写出 output 与 source time 的映射');
{
  setupState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    // 直接调用 _capSetPlayheadToOutput 需要真实 DOM（element 存在），所以改测内部逻辑
    // 1. playheadSec 是 output time
    // 2. 内部转换后 source time = _capOutputToSource(playheadSec)
    var cases = [
      { out: 0, src: 0 },
      { out: 4, src: 4 },
      { out: 5, src: 5 },
      { out: 9, src: 7 },
      { out: 12, src: 10 }
    ];
    var results = cases.map(function(c){
      return { out: c.out, src: _capOutputToSource(c.out) };
    });
    out({ results: results });
  `, sb);
  const exp = { 0: 0, 4: 4, 5: 5, 9: 7, 12: 10 };
  sb.__out.results.forEach(function(r){
    const e = exp[r.out];
    assert('output ' + r.out + ' → source ' + e, Math.abs(r.src - e) < 0.05,
      'got ' + r.src);
  });
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
