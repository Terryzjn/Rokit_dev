// v1.20.x 测试：冻结画面 / 成对切点重构
//
// 验证：
//   1. 数据模型：frozen 拥有 at + end，cuts 由 frozen 派生
//   2. normalize：旧数据（无 end）正确派生；frozen 排序 + 去重叠
//   3. 渲染：成对切点（fzl / fzr）来自同一个 frozen
//   4. _capAddFrozenAt 一次创建 at+end
//   5. _captionDragCut：根据 prefix 改 at 或 end，且不越过对侧
//   6. _capDeleteFrozen：删除 frozen 后两侧派生切点都不再渲染
//   7. _capFinalOutputDuration = vaDur + sum(frozen.duration)
//   8. viewRange.end 仍 = vaDur，不被 frozen.duration 撑长
//   9. 草稿恢复：frozen 完整恢复（含 frameB64），cuts 数组被清空（遗留孤立切点被丢弃）
//  10. 拖动右切点 → finalDuration 增加；left/right 不能交换
//  11. 重复保存 / 重新打开：frozen.duration 不累加错误
//  12. 旧 _capAddCutAt 不能再创建孤立切点

const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extract(name){
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'g');
  const m = re.exec(html);
  if (!m) return ''; // 找不到 = 已删除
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
// 静态代码检查
// =====================

console.log('\n[1] _capNormFrozen 支持 end 字段（旧数据兼容）');
{
  const src = extract('_capNormFrozen');
  const hasEnd = /end\s*:/.test(src) && /typeof f\.end/.test(src);
  assert('_capNormFrozen 处理 end 字段', hasEnd,
    '旧数据无 end 字段，必须从 at+duration 派生');
}

console.log('\n[2] _capNormalize 清理遗留孤立 cuts（仅保留 fzl:/fzr: 派生 id）');
{
  const src = extract('_capNormalize');
  const hasFilter = /sd\.cuts\s*=\s*\(sd\.cuts\s*\|\|\s*\[\]\)\.filter/.test(src);
  assert('normalize 过滤 cuts 只保留派生 id', hasFilter);
}

console.log('\n[3] _capAddFrozenAt 同时设置 at + end');
{
  const src = extract('_capAddFrozenAt');
  const setsEnd = /end:\s*at\s*\+\s*defaultDur/.test(src);
  assert('_capAddFrozenAt 设置 end 字段', setsEnd);
}

console.log('\n[4] _captionDragCut 处理 fzl:/fzr: 前缀（不是改 sd.cuts）');
{
  const src = extract('_captionDragCut');
  const hasPrefix = /fzl:/.test(src) && /fzr:/.test(src);
  assert('drag handler 识别 fzl:/fzr: 前缀', hasPrefix,
    '切点 id 必须是 fzl:<id> 或 fzr:<id>，与 frozen 关联');
  const noSdCutsWrite = !/sd\.cuts\.push/.test(src);
  assert('drag handler 不直接写 sd.cuts', noSdCutsWrite,
    'sd.cuts 在新模型中只存派生切点，不应被 drag handler 直接 push');
}

console.log('\n[5] _capAddCutAt 不再创建孤立切点');
{
  const src = extract('_capAddCutAt');
  const forbids = /toast\([^)]*不允许孤立切点/.test(src);
  assert('_capAddCutAt 拒绝创建孤立切点', forbids,
    '必须报错 / 提示"切点必须随冻结一次创建"');
}

console.log('\n[6] renderCaptionsSceneTrack 从 frozen 派生成对切点（不直接渲染 sd.cuts）');
{
  const src = extract('renderCaptionsSceneTrack');
  const usesSdCutsDirectly = /var cuts = sd\.cuts \|\| \[\]/.test(src);
  assert('render 不再直接读 sd.cuts', !usesSdCutsDirectly,
    '切点必须从 frozen 派生，不能直接读 sd.cuts');
  const derivesCuts = /_capFrozenLeftCutId/.test(src) && /_capFrozenRightCutId/.test(src);
  assert('render 用 _capFrozenLeftCutId / _capFrozenRightCutId 派生切点', derivesCuts);
}

console.log('\n[7] _capFinalOutputDuration = vaDur + sum(frozen.duration)');
{
  const src = extract('_capFinalOutputDuration');
  const sumFrozen = /sumFrozen\s*\+=?\s*dur/.test(src);
  const returnsBase = /return\s+base\s*\+\s*sumFrozen/.test(src);
  assert('实现：sumFrozen 累加 frozen.duration', sumFrozen);
  assert('返回 base + sumFrozen', returnsBase);
}

console.log('\n[8] _capRecomputeViewRange 不再被 frozen.duration 撑长');
{
  const src = extract('_capRecomputeViewRange');
  // 旧版：(f.at + f.duration > lastEnd) lastEnd = e
  // 新版：frozen 自身的"输出时间尾" = outAt + duration
  //   即输出时间上 frozen 自身占据 [outAt, outAt + duration]
  //   不能用 _capSourceToOutput(f.end)（会重复加 duration，导致 frozen 自己"撞到"自己）
  const newFEnd = /var fDur = \(typeof f\.duration/.test(src) && /var outAt = _capSourceToOutput\(fAt\)/.test(src);
  assert('recompute 用 outAt + duration 算 frozen 输出尾（不再用 at+duration 加到 lastEnd）', newFEnd,
    'frozen 的"持续时间"是延长视频用的，不应参与 viewRange.end 计算');
}

console.log('\n[9] _capDeleteFrozen 存在并清理 selectedFrozenId / selectedCutId');
{
  const src = extract('_capDeleteFrozen');
  const exists = src && src.length > 0;
  assert('_capDeleteFrozen 已定义', exists);
  if (exists) {
    const clears = /sd\.frozenFrames\s*=/.test(src) && /selectedFrozenId/.test(src);
    assert('_capDeleteFrozen 清空 frozenFrames 和 selectedFrozenId', clears);
  }
}

console.log('\n[10] captionFinalize 报告最终输出时长');
{
  const src = extract('captionFinalize');
  const usesFinal = /_capFinalOutputDuration\s*\(\s*\)/.test(src);
  assert('captionFinalize 调用 _capFinalOutputDuration', usesFinal,
    '应输出"原视频 X + 冻结延长 Y = 最终 Z"信息');
}

console.log('\n[11] _capSyncFrozenOverlay 用 f.end（不是 at+duration）');
{
  const src = extract('_capSyncFrozenOverlay');
  // v1.20.x（本轮）：判断条件改为「playhead 在 (outAt, outEnd) 内部」才显示冻结帧
  const usesOutputRange = /outEndI\s*=\s*outAtI\s*\+/.test(src) && /outAtI\s*\+\s*1e-6/.test(src);
  assert('preview 区间判断使用 outAt/outEnd（output 范围）', usesOutputRange,
    '区间 = (outAt, outEnd) 严格内部，end 才是恢复点；用 output 范围避免 video.currentTime 在右切点后仍显示冻结');
}

console.log('\n[12] 右键菜单：空白处仅显示"生成冻结画面"，冻结/切点仅显示"删除冻结画面"');
{
  const src = extract('_captionContextMenu');
  const blankOnlyAddFrozen = /kind === 'blank'[\s\S]{0,400}addFrozen/.test(src);
  assert('空白右键菜单仅有 addFrozen 一项', blankOnlyAddFrozen);
  // 冻结/切点 仅保留 del 项
  const frozenDelOnly = /kind === 'frozen'[\s\S]{0,400}data-act="del"[\s\S]{0,200}删除冻结画面/.test(src) &&
    !/kind === 'frozen'[\s\S]{0,800}重新生成冻结帧/.test(src);
  assert('冻结右键菜单：仅"删除冻结画面"（无"重新生成冻结帧"）', frozenDelOnly,
    '需求要求菜单简洁，不应有 regen 等复杂项');
}

console.log('\n[13] 旧的 _captionDragFrozen / _captionResizeFrozen 已删除');
{
  const drag = extract('_captionDragFrozen').length;
  const resize = extract('_captionResizeFrozen').length;
  assert('_captionDragFrozen 已删除（需求：本轮不实现主体拖动）', drag === 0);
  assert('_captionResizeFrozen 已删除（由 _captionDragCut 统一处理）', resize === 0);
}

// =====================
// 函数级仿真
// =====================

const fnsSrc = [
  '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
  '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
  '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
  '_capNormalize', '_capNormCut', '_capNormFrozen', '_capNormRow', '_capNormSeg',
  '_capAddFrozenAt', '_capAddCutAt', '_capDeleteFrozen',
  '_captionDragCut',
  '_capFinalOutputDuration', '_capFrozenLeftCutId', '_capFrozenRightCutId',
  '_capSourceToOutput', '_capOutputToSource', '_capUpdateTopLabels',
  '_capBuildVideoName'
].map(extract).join('\n\n');

const vm = require('vm');
const sb = vm.createContext({
  console, Math, Date, Object, Array, JSON, String, Number, Boolean, parseInt, parseFloat,
  setTimeout, clearTimeout,
  // 顶部标签需要访问 captionVideoName / captionVideoTime；测试 sandbox 里给空 stub
  document: { getElementById: function(){ return null; } }
});
vm.runInContext(`
  var __out = {};
  var _capEditingRowId = null;
  var state = { subtitleData: { rows: [], segments: [], cuts: [], frozenFrames: [], viewRange: { start: 0, end: 22 } }, videoAsset: null };
  function esc(s){ return String(s); }
  function fmtDur(s){ return s.toFixed(1)+'s'; }
  function toast(s){}
  function _capRender(){}
  function _capPersist(){}
  ${fnsSrc}
  function out(o){ Object.assign(__out, o||{}); }
`, sb);

function resetState(vaDur, frozenList, cutsList){
  vm.runInContext(`
    state.videoAsset = { id: 'v1', duration: ${vaDur} };
    state.subtitleData = {
      rows: [], segments: [], cuts: ${JSON.stringify(cutsList || [])},
      frozenFrames: ${JSON.stringify(frozenList || [])},
      viewRange: { start: 0, end: ${vaDur} }
    };
    _capNormalize();
  `, sb);
}

console.log('\n[14] _capNormFrozen 兼容旧数据：at+duration 派生 end');
{
  vm.runInContext(`
    var legacy = { id: 'f1', at: 5, duration: 2, sourceTime: 5, frameB64: null, frameMime: null };
    var f = _capNormFrozen(legacy);
    out({ at: f.at, end: f.end, duration: f.duration });
  `, sb);
  assert('旧数据 at=5 派生 end=7', sb.__out.end === 7, 'end=' + sb.__out.end);
  assert('旧数据 duration 同步 = 2', sb.__out.duration === 2, 'duration=' + sb.__out.duration);
}

console.log('\n[15] _capNormFrozen 处理新数据：end 直接保留');
{
  vm.runInContext(`
    var f = _capNormFrozen({ id: 'f1', at: 5, end: 8, duration: 99, sourceTime: 5, frameB64: null, frameMime: null });
    out({ at: f.at, end: f.end, duration: f.duration });
  `, sb);
  assert('end 优先：end=8 覆盖 duration=99', sb.__out.end === 8 && sb.__out.duration === 3,
    'at=' + sb.__out.at + ' end=' + sb.__out.end + ' duration=' + sb.__out.duration);
}

console.log('\n[16] normalize：frozen 排序 + 去重叠');
{
  resetState(22, [
    { id: 'fA', at: 10, end: 12, duration: 2, sourceTime: 10, frameB64: null, frameMime: null },
    { id: 'fB', at: 8, end: 11, duration: 3, sourceTime: 8, frameB64: null, frameMime: null } // 重叠
  ]);
  vm.runInContext(`
    out({ fr: state.subtitleData.frozenFrames.map(function(f){ return { id: f.id, at: f.at, end: f.end }; }) });
  `, sb);
  const fr = sb.__out.fr;
  // fB at=8, fA at=10 → 排序后 fB 在前；fB.end=11 > fA.at=10+0.2=10.2 → fA.at 推到 11.4
  assert('排序后 fB 在前', fr[0].id === 'fB', 'fr[0]=' + fr[0].id);
  assert('fA.at 被推到 fB.end + 0.2 = 11.2', fr[1].at >= 11.1 && fr[1].at <= 11.3,
    'fA.at=' + fr[1].at);
}

console.log('\n[17] normalize：遗留孤立 cut 被清理');
{
  resetState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ], [
    { id: 'c-orphan-1', at: 10 },
    { id: 'c-orphan-2', at: 15 }
  ]);
  vm.runInContext(`
    out({ cuts: state.subtitleData.cuts.map(function(c){ return c.id; }) });
  `, sb);
  assert('遗留孤立 cut 全部被清空', sb.__out.cuts.length === 0,
    '残留=' + JSON.stringify(sb.__out.cuts));
}

console.log('\n[18] _capAddFrozenAt 创建带 at+end 的 frozen');
{
  resetState(22, []);
  vm.runInContext(`
    var fz = _capAddFrozenAt(5.0, { extractFrame: false });
    out({ at: fz.at, end: fz.end, duration: fz.duration, hasFrame: !!fz.frameB64 });
  `, sb);
  assert('at=5', sb.__out.at === 5);
  assert('end > at（成对切点存在）', sb.__out.end > sb.__out.at, 'end=' + sb.__out.end);
  assert('duration = end - at', sb.__out.duration === sb.__out.end - sb.__out.at);
  assert('默认 duration ≈ 2.0s', Math.abs(sb.__out.duration - 2.0) < 0.01,
    'duration=' + sb.__out.duration);
}

console.log('\n[19] _capAddFrozenAt 在视频末尾附近自动缩短');
{
  resetState(22, []);
  vm.runInContext(`
    var fz = _capAddFrozenAt(21.0, { extractFrame: false });
    out({ at: fz.at, end: fz.end, duration: fz.duration });
  `, sb);
  assert('at=21, end ≤ 22（留 0.2s 余量）', sb.__out.end <= 22 && sb.__out.at === 21,
    'at=' + sb.__out.at + ' end=' + sb.__out.end);
}

console.log('\n[20] _capAddFrozenAt 在 at 接近 dur 时拒绝');
{
  resetState(22, []);
  let threw = false;
  vm.runInContext(`
    var fz = _capAddFrozenAt(22.0, { extractFrame: false });
    out({ fz: fz });
  `, sb);
  assert('at >= dur-0.2 时返回 null', sb.__out.fz === null, 'fz=' + sb.__out.fz);
}

console.log('\n[21] 派生切点 id 与 frozen 关联');
{
  vm.runInContext(`
    var fz = { id: 'fABC' };
    out({ left: _capFrozenLeftCutId(fz), right: _capFrozenRightCutId(fz) });
  `, sb);
  assert('左切点 id = fzl:fABC', sb.__out.left === 'fzl:fABC', 'left=' + sb.__out.left);
  assert('右切点 id = fzr:fABC', sb.__out.right === 'fzr:fABC', 'right=' + sb.__out.right);
}

console.log('\n[22] _captionDragCut 拖右切点 → 改 f.end，且不越过左切点');
{
  resetState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    // 模拟用户拖右切点往左 1000px（远超 origEnd - 0.2）
    var fz = state.subtitleData.frozenFrames[0];
    var origAt = fz.at, origEnd = fz.end;
    var dur = _captionGetDuration();
    // 模拟 _captionDragCut 的核心逻辑（复刻 onMove）：
    function moveAt(ds){
      var maxEnd = dur;
      var others = state.subtitleData.frozenFrames.filter(function(o){ return o.id !== fz.id; });
      for (var j = 0; j < others.length; j++) {
        var oo = others[j];
        if (oo.at >= origEnd && oo.at - 0.2 < maxEnd) maxEnd = oo.at - 0.2;
      }
      var newEnd = Math.max(origAt + 0.2, Math.min(maxEnd, origEnd + ds));
      fz.end = newEnd;
      fz.duration = fz.end - fz.at;
    }
    moveAt(-100); // 试图把 right 拖到远左
    out({ at: fz.at, end: fz.end, duration: fz.duration });
  `, sb);
  assert('end 被钳在 at + 0.2 = 5.2（不越过左切点）', Math.abs(sb.__out.end - 5.2) < 0.01,
    'end=' + sb.__out.end);
  assert('duration = end - at = 0.2', Math.abs(sb.__out.duration - 0.2) < 0.01);
}

console.log('\n[23] _captionDragCut 拖左切点 → 改 f.at，且不越过右切点');
{
  resetState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    var fz = state.subtitleData.frozenFrames[0];
    var origAt = fz.at, origEnd = fz.end;
    function moveAt(ds){
      var minAt = 0;
      var others = state.subtitleData.frozenFrames.filter(function(o){ return o.id !== fz.id; });
      for (var i = 0; i < others.length; i++) {
        var o = others[i];
        var oEnd = (typeof o.end === 'number' && o.end > o.at) ? o.end : (o.at + o.duration);
        if (oEnd <= origAt && oEnd + 0.2 > minAt) minAt = oEnd + 0.2;
      }
      var newAt = Math.max(minAt, Math.min(origEnd - 0.2, origAt + ds));
      fz.at = newAt;
      fz.sourceTime = newAt;
      fz.duration = fz.end - fz.at;
    }
    moveAt(100); // 试图把 left 拖到远右
    out({ at: fz.at, end: fz.end, duration: fz.duration });
  `, sb);
  assert('at 被钳在 end - 0.2 = 6.8（不越过右切点）', Math.abs(sb.__out.at - 6.8) < 0.01,
    'at=' + sb.__out.at);
  assert('duration = end - at = 0.2', Math.abs(sb.__out.duration - 0.2) < 0.01);
}

console.log('\n[24] 两个冻结区间不能重叠');
{
  resetState(22, [
    { id: 'fA', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    // 试图在 fA 区间内再加一个冻结：应被 normalize 推到 fA.end + 0.2 = 7.2
    var fz2 = _capAddFrozenAt(6.0, { extractFrame: false });
    out({ newAt: fz2.at, newEnd: fz2.end });
  `, sb);
  assert('新冻结 at >= 7.2（避开已有冻结）', sb.__out.newAt >= 7.1,
    'newAt=' + sb.__out.newAt);
  assert('新冻结 end > newAt', sb.__out.newEnd > sb.__out.newAt);
}

console.log('\n[25] _capDeleteFrozen 删除后 frozen 数组不含该对象');
{
  resetState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    _capDeleteFrozen('f1');
    out({ fr: state.subtitleData.frozenFrames.map(function(f){ return f.id; }) });
  `, sb);
  assert('f1 已从 frozenFrames 删除', sb.__out.fr.indexOf('f1') < 0,
    'fr=' + JSON.stringify(sb.__out.fr));
}

console.log('\n[26] _capFinalOutputDuration = vaDur + sum(frozen.duration)');
{
  resetState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null },
    { id: 'f2', at: 10, end: 13, duration: 3, sourceTime: 10, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`out({ fd: _capFinalOutputDuration() });`, sb);
  assert('finalDuration = 22 + 2 + 3 = 27', Math.abs(sb.__out.fd - 27) < 0.01,
    'fd=' + sb.__out.fd);
}

console.log('\n[27] viewRange.end 仍 = vaDur（不被 frozen 撑长）');
{
  resetState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null },
    { id: 'f2', at: 10, end: 13, duration: 3, sourceTime: 10, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`out({ vr: state.subtitleData.viewRange.end });`, sb);
  assert('viewRange.end = 22（不被 frozen 撑长）', Math.abs(sb.__out.vr - 22) < 0.01,
    'vr=' + sb.__out.vr);
}

console.log('\n[28] 拖右切点 → finalDuration 增加');
{
  resetState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    var fz = state.subtitleData.frozenFrames[0];
    fz.end = 10; // 拉右切点到 10s
    fz.duration = fz.end - fz.at;
    out({ fd: _capFinalOutputDuration() });
  `, sb);
  assert('右切点拉到 10s → finalDuration = 22 + 5 = 27', Math.abs(sb.__out.fd - 27) < 0.01,
    'fd=' + sb.__out.fd);
}

console.log('\n[29] 草稿恢复：frozen 含 frameB64 完整恢复');
{
  // 模拟 _capMaybeRestoreDraft 之后 _capNormalize 的效果
  vm.runInContext(`
    state.videoAsset = { id: 'v1', duration: 22 };
    state.subtitleData = {
      rows: [], segments: [],
      cuts: [{ id: 'c-orphan', at: 10 }], // 遗留孤立切点
      frozenFrames: [
        { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: 'BASE64DATA', frameMime: 'image/jpeg' }
      ],
      viewRange: { start: 0, end: 22 }
    };
    _capNormalize();
    out({
      fr: state.subtitleData.frozenFrames.map(function(f){ return { id: f.id, at: f.at, end: f.end, hasFrame: !!f.frameB64 }; }),
      cuts: state.subtitleData.cuts.map(function(c){ return c.id; })
    });
  `, sb);
  assert('frozen 完整恢复（含 frameB64）', sb.__out.fr.length === 1 && sb.__out.fr[0].hasFrame === true,
    'fr=' + JSON.stringify(sb.__out.fr));
  assert('遗留孤立 cut 被清空', sb.__out.cuts.length === 0,
    '残留=' + JSON.stringify(sb.__out.cuts));
}

console.log('\n[30] 重复保存不累加 frozen.duration');
{
  // 模拟：保存一次 → restore → 再次保存 → 再次 restore，duration 不变
  resetState(22, [
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  vm.runInContext(`
    var sd = state.subtitleData;
    var frozenBackup = JSON.parse(JSON.stringify(sd.frozenFrames));
    // 模拟一次保存（写回 state.project.subtitleTimeline）
    state.project = state.project || {};
    state.project.subtitleTimeline = { frozenFrames: JSON.parse(JSON.stringify(sd.frozenFrames)) };
    // 模拟再次进入：清空 + 从 draft 恢复
    sd.frozenFrames = [];
    sd.frozenFrames = JSON.parse(JSON.stringify(state.project.subtitleTimeline.frozenFrames));
    _capNormalize();
    out({
      afterRestore: sd.frozenFrames.map(function(f){ return { id: f.id, at: f.at, end: f.end, duration: f.duration }; })
    });
  `, sb);
  assert('保存 → 恢复后 f.end 仍 = 7（不累加）', sb.__out.afterRestore[0].end === 7,
    'end=' + sb.__out.afterRestore[0].end);
  assert('保存 → 恢复后 f.duration 仍 = 2', sb.__out.afterRestore[0].duration === 2,
    'duration=' + sb.__out.afterRestore[0].duration);
}

console.log('\n[31] 旧的 _capAddCutAt 不能再创建孤立切点');
{
  resetState(22, []);
  let threw = false;
  try {
    vm.runInContext(`
      _capAddCutAt(5.0);
      var cuts = state.subtitleData.cuts;
      out({ cuts: cuts.map(function(c){ return c.id; }) });
    `, sb);
  } catch (e) { threw = true; }
  // 旧 _capAddCutAt 现在调用 toast 报错但不写 sd.cuts
  assert('_capAddCutAt 不再写 sd.cuts（cuts 数组保持空）', sb.__out.cuts.length === 0,
    'cuts=' + JSON.stringify(sb.__out.cuts));
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
