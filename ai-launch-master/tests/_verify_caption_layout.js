// 验证问题一（右侧说明栏布局）修复：
//   1. 主布局 grid 列已用 minmax(0, ...)
//   2. 两个 grid item 都设置 min-width:0
//   3. 说明栏每行的文字 div 加了 word-break + overflow-wrap
//   4. 媒体查询覆盖窄窗口
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

let pass = 0, fail = 0;
function expect(cond, msg){
  if (cond) { console.log('  ✓', msg); pass++; }
  else      { console.log('  ✗', msg); fail++; }
}

console.log('\n[layout] 修复点逐项检查');

expect(/grid-template-columns:minmax\(0,1\.6fr\) minmax\(0,1fr\)/.test(html),
  '主网格使用 minmax(0, ...) 防止列被内容撑爆');
expect(/id="captionBank"[^>]*style="[^"]*min-width:0/.test(html),
  '#captionBank 设置 min-width:0');
expect(/caption-bottom-grid/.test(html),
  'class="caption-bottom-grid" 用于媒体查询 hook');
expect(/@media \(max-width:760px\)\{\.caption-bottom-grid\{grid-template-columns:1fr !important;/.test(html),
  '窄窗口（≤760px）媒体查询把两栏叠加为单列');

const guideMatch = html.match(/function renderCaptionsGuide\(\)[\s\S]{0,3500}/);
expect(guideMatch !== null, 'renderCaptionsGuide 函数存在');
if (guideMatch) {
  expect(/word-break:break-word/.test(guideMatch[0]),
    '说明文字使用 word-break:break-word 避免逐字换行');
  expect(/overflow-wrap:anywhere/.test(guideMatch[0]),
    '说明文字使用 overflow-wrap:anywhere 强化换行');
  expect(/min-width:0/.test(guideMatch[0]),
    '说明栏内每行容器带 min-width:0');
}

console.log('\n========');
console.log(`通过 ${pass} / 失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);