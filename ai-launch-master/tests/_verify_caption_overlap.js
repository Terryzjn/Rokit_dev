// 完整验证脚本：从 index.html 抽出关键函数跑独立场景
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
  '_capFindOverlap', '_capHasOverlap', '_capFitSegment',
  '_capSuggestSegmentStart', '_capNormRow', '_capNormSeg', '_capNormCut',
  '_capNormFrozen', '_capNormalize', '_capNewId', 'renderCaptionsSubtitleTrack',
  '_capRecomputeViewRange', '_capFinalOutputDuration', '_capFrozenLeftCutId', '_capFrozenRightCutId',
  '_capSourceToOutput', '_capOutputToSource'
].map(extract).join('\n\n');

const stubbed = `
var state = { subtitleData: { rows: [], segments: [], cuts: [], frozenFrames: [], viewRange: { start: 0, end: 24 } }, videoAsset: null };
function esc(s){ return String(s); }
function fmtDur(s){ return s.toFixed(1) + 's'; }
${fnsSrc}
`;
const sandbox = {};
new Function('sandbox', stubbed + `
  sandbox.state = state;
  sandbox._captionSnap = _captionSnap;
  sandbox._captionPxPerSec = _captionPxPerSec;
  sandbox._captionGetDuration = _captionGetDuration;
  sandbox._capFindOverlap = _capFindOverlap;
  sandbox._capHasOverlap = _capHasOverlap;
  sandbox._capFitSegment = _capFitSegment;
  sandbox._capSuggestSegmentStart = _capSuggestSegmentStart;
  sandbox._capNormalize = _capNormalize;
  sandbox.renderCaptionsSubtitleTrack = renderCaptionsSubtitleTrack;
`)(sandbox);

const sd = sandbox.state.subtitleData;
const resetSegments = (arr) => { sd.segments = arr; };
function makeSeg(id, s, e){
  return { id, rowId: 'r'+id, start: s, end: e, audioSec: null, generated: false, userMoved: false };
}

let pass = 0, fail = 0;
function expect(cond, msg){
  if (cond) { console.log('  ✓', msg); pass++; }
  else      { console.log('  ✗', msg); fail++; }
}
function expectNoOverlap(start, end, ignoreId, label){
  const others = sd.segments.filter(function(s){ return s.id !== ignoreId; });
  for (const o of others) {
    if (start < o.end - 0.05 && end > o.start + 0.05) {
      fail++; console.log('  ✗', label, '与 '+o.id+'@['+o.start+','+o.end+'] 重叠');
      return false;
    }
  }
  pass++; console.log('  ✓', label, '不重叠');
}

console.log('\n[1] _capHasOverlap 半开区间判定');
resetSegments([ makeSeg('s1', 1, 2) ]); sd.viewRange = { start: 0, end: 24 };
expect(sandbox._capHasOverlap(2, 3, null) === false, '不接触');
expect(sandbox._capHasOverlap(1.5, 2.1, null) === true, '深入 0.1');
expect(sandbox._capHasOverlap(0.5, 1, null) === false, '完全左邻');
expect(sandbox._capHasOverlap(1.05, 1.95, null) === true, '深入两边');
expect(sandbox._capHasOverlap(1.95, 2.05, null) === false, '容差内不重叠');
resetSegments([ makeSeg('s1', 1, 2), makeSeg('s2', 4, 5) ]);
expect(sandbox._capHasOverlap(1.5, 2, 's1') === false, '忽略 s1');

console.log('\n[2] _capSuggestSegmentStart 不创建重叠');
resetSegments([ makeSeg('s1', 0, 2) ]);
let s = sandbox._capSuggestSegmentStart(0, 3);
expect(s === 2.2, '撞前段 → 推 2.2s');
expectNoOverlap(s, s+3, null, '落盘后');
resetSegments([ makeSeg('s1', 0, 2), makeSeg('s2', 10, 14) ]);
s = sandbox._capSuggestSegmentStart(12, 4);
expect(s === 14.2, '撞后段 → 推 14.2s');
expectNoOverlap(s, s+4, null, '落盘后');

console.log('\n[3] _capFitSegment 拖动后无重叠');
resetSegments([ makeSeg('a', 0, 2), makeSeg('b', 5, 7), makeSeg('c', 10, 12) ]);
let fit = sandbox._capFitSegment(4, 6, { ignoreSegId: 'a', keepLen: true });
expect(fit !== null, 'a 拖到 4,6 有合法位置');
expectNoOverlap(fit.start, fit.end, 'a', 'a → 4,6 后');
fit = sandbox._capFitSegment(4, 6, { ignoreSegId: 'c', keepLen: true });
expect(fit !== null, 'c 拖到 4,6 有合法位置');
expectNoOverlap(fit.start, fit.end, 'c', 'c → 4,6 后');
fit = sandbox._capFitSegment(2.5, 4.5, { ignoreSegId: 'a', keepLen: true });
expect(fit && fit.start === 2.5 && fit.end === 4.5, '贴近不撞 → 落 [2.5, 4.5]');

console.log('\n[4] _capFitSegment 极端无空位 → null');
resetSegments([ makeSeg('a', 0, 4), makeSeg('b', 4.5, 8), makeSeg('c', 8.5, 12), makeSeg('d', 12.5, 16), makeSeg('e', 16.5, 20), makeSeg('f', 20.5, 23.5) ]);
fit = sandbox._capFitSegment(0, 24, { keepLen: true });
expect(fit === null, 'dur=24 已满 → null');

console.log('\n[5] _capNormalize 还原去重叠');
resetSegments([ makeSeg('s1', 1, 4), makeSeg('s2', 3, 5), makeSeg('s3', 6, 7) ]);
sandbox._capNormalize();
expect(sd.segments[0].start === 1 && sd.segments[0].end === 4, 's1 保留');
expect(sd.segments[1].start === 4.2, 's2 推到 4.2');
expect(sd.segments[2].start === 6, 's3 不变');
expect(sd.segments[0].end <= sd.segments[1].start && sd.segments[1].end <= sd.segments[2].start, '全部不重叠');

console.log('\n[6] 渲染宽度 = duration × pxps（不再 40px）');
sd.rows = [{ id: 'r1', text: 'A', estimatedSec: 1, audioSec: null }];
resetSegments([ makeSeg('s1', 0, 1) ]);
let out = sandbox.renderCaptionsSubtitleTrack(sd);
let expectedPx = 1 * sandbox._captionPxPerSec();
expect(new RegExp('width:' + expectedPx + 'px').test(out), '1s 段 = ' + expectedPx + 'px');
resetSegments([ makeSeg('s1', 0, 1), makeSeg('s2', 2, 2.2) ]);
out = sandbox.renderCaptionsSubtitleTrack(sd);
expect(/width:8px/.test(out), '0.2s 段最小 8px（不再是 40px）');

console.log('\n[7] 10 段连续 drop 后无重叠');
resetSegments([]); sd.viewRange = { start: 0, end: 24 };
const segsToDrop = [1.0, 1.5, 0.8, 2.0, 1.2, 1.7, 0.6, 1.3, 0.9, 2.5];
let lastEnd = 0, ok = true;
for (let i = 0; i < segsToDrop.length; i++) {
  const len = segsToDrop[i];
  const start = sandbox._capSuggestSegmentStart(lastEnd, len);
  if (start === null) { ok = false; break; }
  sd.segments.push(makeSeg('x' + i, start, start + len));
  lastEnd = start + len;
}
expect(ok, '10 段 drop 全部成功');
let overlapFound = null;
for (let i = 0; i < sd.segments.length && !overlapFound; i++) {
  for (let j = i + 1; j < sd.segments.length; j++) {
    const a = sd.segments[i], b = sd.segments[j];
    if (a.start < b.end - 0.05 && a.end > b.start + 0.05) overlapFound = [i, j];
  }
}
expect(overlapFound === null, '10 段无重叠');

console.log('\n[8] 移动到完全无空间：拖动保持原位不重叠');
resetSegments([ makeSeg('a', 0, 2), makeSeg('b', 2.5, 4.5), makeSeg('c', 5, 7), makeSeg('d', 7.5, 10) ]);
// 拖 d 到 desired [2, 12] 会撞 a/b/c；找合法位置
fit = sandbox._capFitSegment(2, 12, { ignoreSegId: 'd', keepLen: true });
if (fit) expectNoOverlap(fit.start, fit.end, 'd', 'd 拖动后');
else expect(true, 'd 无合法位置时返回 null（调用方 fallback）');

console.log('\n========');
console.log(`通过 ${pass} / 失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);