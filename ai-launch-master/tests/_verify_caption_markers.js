const fs=require('fs');
const h=fs.readFileSync('index.html','utf8');
const checks = [
  ['Layout: minmax(0,1.6fr) minmax(0,1fr)', /grid-template-columns:minmax\(0,1\.6fr\) minmax\(0,1fr\)/],
  ['Layout: caption-bottom-grid class', /caption-bottom-grid/],
  ['Layout: media query <=760px', /@media \(max-width:760px\)\{\.caption-bottom-grid\{grid-template-columns:1fr/],
  ['Layout: #captionBank min-width:0', /id="captionBank" style="min-width:0/],
  ['Layout: guide word-break:break-word', /word-break:break-word/],
  ['Layout: guide overflow-wrap:anywhere', /overflow-wrap:anywhere/],
  ['Collision: _capHasOverlap defined', /function _capHasOverlap/],
  ['Collision: _capFitSegment defined', /function _capFitSegment/],
  ['Collision: drag uses _capFitSegment', /var fit = _capFitSegment\(desired, desired \+ len/],
  ['Collision: resize L branch hard check', /if \(_capHasOverlap\(newStart, origR, id\)\) return/],
  ['Collision: resize R branch hard check', /if \(_capHasOverlap\(origL, newEnd, id\)\) return/],
  ['Collision: drop has hard check', /if \(_capHasOverlap\(start, end, null\)\)/],
  ['Collision: normalize de-overlap sort', /sd\.segments\.sort\(function\(a,b\)\{ return a\.start - b\.start; \}\)/],
  ['Width: 8px floor (no 40px hidden overlap)', /var width = Math\.max\(8, \(s\.end - s\.start\) \* pxps\)/],
  ['Width: 40px max removed (must NOT match)', /Math\.max\(40, \(s\.end - s\.start\) \* _captionPxPerSec\(\)\)/]
];
let pass=0,fail=0;
for (const [name,re] of checks){
  const ok = re.test(h);
  if (name.indexOf('must NOT match')>=0){
    if (!ok){ console.log('  ✓ '+name); pass++; }
    else    { console.log('  ✗ '+name); fail++; }
  } else {
    if (ok) { console.log('  ✓ '+name); pass++; }
    else    { console.log('  ✗ '+name); fail++; }
  }
}
console.log('\n=== '+pass+' pass / '+fail+' fail ===');
process.exit(fail===0?0:1);