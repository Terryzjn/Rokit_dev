// v1.20.x 渲染层验证：成对切点 (fzl:/fzr:) 在 renderCaptionsSceneTrack 的 HTML 中成对出现
//
//   真实拖动链：用户点切点 → _captionDragCut(ev, "fzl:f...") → 改 f.at
//   本测试只验证 HTML 层：每个 frozen 产生两个 data-cut-id (fzl: / fzr:)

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

const fnsSrc = [
  '_captionSnap', '_captionPxPerSec', '_captionRange', '_captionGetDuration',
  '_capRecomputeViewRange', '_capNewId', '_capEstimateSec',
  '_capHasOverlap', '_capFindOverlap', '_capFitSegment',
  '_capNormalize', '_capNormCut', '_capNormFrozen', '_capNormRow', '_capNormSeg',
  '_capAddFrozenAt', '_capAddCutAt', '_capDeleteFrozen',
  '_capFinalOutputDuration', '_capFrozenLeftCutId', '_capFrozenRightCutId',
  '_capSourceToOutput', '_capOutputToSource',
  'renderCaptionsSubtitleTrack', 'renderCaptionsTimelineHeader',
  'renderCaptionsSceneTrack'
].map(extract).join('\n\n');

let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name + (detail ? '  | ' + detail : '')); }
}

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
  function toast(s){}
  function _capRender(){}
  function _capPersist(){}
  ${fnsSrc}
  var __out = {};
  function out(o){ Object.assign(__out, o||{}); }
`, sb);

function render(frozenList){
  vm.runInContext(`
    state.videoAsset = { id: 'v1', duration: 22 };
    state.subtitleData = {
      rows: [], segments: [], cuts: [],
      frozenFrames: ${JSON.stringify(frozenList)},
      viewRange: { start: 0, end: 22 }
    };
    _capNormalize();
    _capRecomputeViewRange();  // 同步 viewRange.end = vaDur + sum(frozen.duration)
    __out.html = renderCaptionsSceneTrack(state.subtitleData, state.videoAsset);
  `, sb);
  return sb.__out.html;
}

console.log('\n[1] 单个冻结：HTML 中有 2 个 data-cut-id（fzl + fzr）');
{
  const htmlOut = render([
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  // 找所有 data-cut-id="..." 的内容
  const cutsRe = new RegExp('data-cut-id="([^"]+)"', 'g');
  const ids = [];
  let m;
  while ((m = cutsRe.exec(htmlOut)) !== null) ids.push(m[1]);
  // 由于每个切点渲染 2 个 div（line + top），每个 cut id 会出现 2 次
  // 但我们只关心 unique ids
  const unique = Array.from(new Set(ids));
  console.log('  unique cut ids:', unique);
  assert('渲染出 2 个唯一切点 id（fzl + fzr）', unique.length === 2,
    'unique=' + JSON.stringify(unique));
  assert('其中 1 个 fzl: 开头', unique.some(function(id){ return id.indexOf('fzl:') === 0; }));
  assert('其中 1 个 fzr: 开头', unique.some(function(id){ return id.indexOf('fzr:') === 0; }));
}

console.log('\n[2] 两个冻结：HTML 中有 4 个 data-cut-id（每 frozen 2 个）');
{
  const htmlOut = render([
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null },
    { id: 'f2', at: 10, end: 12, duration: 2, sourceTime: 10, frameB64: null, frameMime: null }
  ]);
  const cutsRe = new RegExp('data-cut-id="([^"]+)"', 'g');
  const ids = [];
  let m;
  while ((m = cutsRe.exec(htmlOut)) !== null) ids.push(m[1]);
  const unique = Array.from(new Set(ids));
  assert('两个冻结 → 4 个唯一切点 id', unique.length === 4, 'unique=' + JSON.stringify(unique));
  // 验证 fzl/fzr 成对：fzl:f1, fzr:f1, fzl:f2, fzr:f2
  const f1l = unique.indexOf('fzl:f1') >= 0;
  const f1r = unique.indexOf('fzr:f1') >= 0;
  const f2l = unique.indexOf('fzl:f2') >= 0;
  const f2r = unique.indexOf('fzr:f2') >= 0;
  assert('f1: fzl + fzr 都在', f1l && f1r);
  assert('f2: fzl + fzr 都在', f2l && f2r);
}

console.log('\n[3] 切点 left 像素 = at × pxps');
{
  const htmlOut = render([
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  // v1.20.x：切点位置在输出时间尺度上
  //   f.at=5 → output=5（之前没有 frozen）
  //   f.end=7 → output=7+2=9（frozen 自身贡献 2s）
  //   viewRange.end = 22 + 2 = 24 → pxps = 720/24 = 30
  const fzlRe = new RegExp('data-cut-id="fzl:f1"[^>]*?left:([0-9.]+)px');
  const fzrRe = new RegExp('data-cut-id="fzr:f1"[^>]*?left:([0-9.]+)px');
  const fzlMatch = fzlRe.exec(htmlOut);
  const fzrMatch = fzrRe.exec(htmlOut);
  console.log('  fzl:f1 left =', fzlMatch && fzlMatch[1], 'px');
  console.log('  fzr:f1 left =', fzrMatch && fzrMatch[1], 'px');
  const pxps = 720 / 24; // viewRange.end = 22 + 2 = 24
  assert('fzl:f1 left ≈ 5 × 30 = 150px（输出时间）', fzlMatch && Math.abs(parseFloat(fzlMatch[1]) - 5 * pxps) < 1);
  assert('fzr:f1 left ≈ 9 × 30 = 270px（输出时间 = 7 + 2s frozen）', fzrMatch && Math.abs(parseFloat(fzrMatch[1]) - 9 * pxps) < 1);
}

console.log('\n[4] 冻结主体 div 渲染了 caption-frozen class');
{
  const htmlOut = render([
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  // class="caption-frozen" 在 data-fz-id 之前
  const hasFrozen = /class="caption-frozen"[^>]*?data-fz-id="f1"/.test(htmlOut);
  assert('caption-frozen div 渲染', hasFrozen);
}

console.log('\n[5] 切点不能跨 frozen 重复（不渲染 sd.cuts 中残留的孤立 cut）');
{
  // 即使 sd.cuts 还有遗留 cut，渲染也不应包含这些 id
  vm.runInContext(`
    state.videoAsset = { id: 'v1', duration: 22 };
    state.subtitleData = {
      rows: [], segments: [],
      cuts: [{ id: 'c-orphan', at: 10 }], // 遗留孤立 cut
      frozenFrames: [{ id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }],
      viewRange: { start: 0, end: 22 }
    };
    _capNormalize();
    __out.html2 = renderCaptionsSceneTrack(state.subtitleData, state.videoAsset);
  `, sb);
  const htmlOut2 = sb.__out.html2;
  const hasOrphan = /data-cut-id="c-orphan"/.test(htmlOut2);
  assert('遗留孤立 cut 不被渲染', !hasOrphan,
    'HTML 中不应出现 c-orphan（已从 sd.cuts 中过滤）');
  // 但 sd.cuts 已被 normalize 清空
  vm.runInContext(`out({ cuts: state.subtitleData.cuts.length });`, sb);
  assert('sd.cuts 已清空', sb.__out.cuts === 0);
}

console.log('\n[6] 底部标签：成对切点计数 = frozen × 2');
{
  const htmlOut = render([
    { id: 'f1', at: 5, end: 7, duration: 2, sourceTime: 5, frameB64: null, frameMime: null },
    { id: 'f2', at: 10, end: 13, duration: 3, sourceTime: 10, frameB64: null, frameMime: null }
  ]);
  // 找 "共 X 个冻结 · Y 个成对切点"
  const m = /共\s*(\d+)\s*个冻结\s*·\s*(\d+)\s*个成对切点/.exec(htmlOut);
  assert('底部标签显示 X 个冻结 · Y 个成对切点', !!m, 'm=' + (m && m[0]));
  if (m) {
    assert('冻结数 = 2', m[1] === '2', 'got ' + m[1]);
    assert('成对切点数 = 4', m[2] === '4', 'got ' + m[2]);
  }
}

console.log('\n[7] 旧数据（无 end）正确渲染：at=5, duration=2 → end 自动 = 7');
{
  const htmlOut = render([
    { id: 'fLegacy', at: 5, duration: 2, sourceTime: 5, frameB64: null, frameMime: null }
  ]);
  // v1.20.x：fzr 在 output 时间上：f.end=at+duration=7，output(7)=7+2=9
  //   viewRange.end = 22 + 2 = 24 → pxps = 30
  const fzrMatch = new RegExp('data-cut-id="fzr:fLegacy"[^>]*?left:([0-9.]+)px').exec(htmlOut);
  const pxps = 720 / 24;
  assert('fzr left ≈ 9 × 30 = 270px（旧数据派生 + 输出时间偏移）',
    fzrMatch && Math.abs(parseFloat(fzrMatch[1]) - 9 * pxps) < 1,
    'left=' + (fzrMatch && fzrMatch[1]));
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
