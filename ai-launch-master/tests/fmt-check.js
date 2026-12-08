const fs = require('fs');
const path = require('path');
const acorn = require(path.join(process.cwd(), 'node_modules', 'acorn'));

const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
const re = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g;
let m, n = 0, failed = 0;
while ((m = re.exec(html)) !== null) {
  n++;
  const src = m[1];
  try {
    acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
    console.log('script #' + n + ': OK (' + src.length + ' bytes)');
  } catch (e) {
    failed++;
    console.log('script #' + n + ': FAIL — ' + e.message);
  }
}

// 额外检查：fmtMMSS 不再出现
const fmtMMSSHits = (html.match(/fmtMMSS/g) || []).length;
console.log('---');
console.log('scanned', n, 'script blocks,', failed, 'failed');
console.log('fmtMMSS hits in file:', fmtMMSSHits);

// 简易仿真：两个 fmtDur 的 last-wins；找最后定义位置
const lastIdx = html.lastIndexOf('function fmtDur(');
console.log('last fmtDur definition at offset:', lastIdx, '(HTML chars)');
console.log('should contain 3600:', lastIdx >= 0 && html.substr(lastIdx, 200).includes('3600'));
process.exit(failed ? 1 : 0);
