// Voice Studio 导入音频 修复测试 v1.20.4
// 直接用 node 跑：node tests/voice-import.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const idxPath = path.join(__dirname, '..', 'index.html');
const idx = fs.readFileSync(idxPath, 'utf8');
const blocks = idx.match(/<script>([\s\S]*?)<\/script>/g) || [];
// 取最长的那段（主程序），vendor bundle 通常较短
let scriptSrc = '';
for (const b of blocks) {
  const inner = b.replace(/<\/?script>/g, '');
  if (inner.length > scriptSrc.length) scriptSrc = inner;
}

// 提取花括号配对（忽略字符串/注释/template literal）
function findBalance(src, start) {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i++; i++;
      }
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i++;
    } else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractWindowFn(name) {
  const re = new RegExp('window\\.' + name + '\\s*=\\s*function', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('cannot find window.' + name);
  const bs = scriptSrc.indexOf('{', m.index);
  const be = findBalance(scriptSrc, bs);
  if (be < 0) throw new Error(name + ' unbalanced');
  return scriptSrc.substring(m.index, be + 1) + ';';
}

function extractPlainFn(name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('cannot find ' + name);
  const bs = scriptSrc.indexOf('{', m.index);
  const be = findBalance(scriptSrc, bs);
  if (be < 0) throw new Error(name + ' unbalanced');
  return scriptSrc.substring(m.index, be + 1);
}

function extractVar(name) {
  const re = new RegExp('(?:var|let|const)\\s+' + name + '\\s*=\\s*\\{', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('cannot find var ' + name);
  const bs = scriptSrc.indexOf('{', m.index);
  const be = findBalance(scriptSrc, bs);
  if (be < 0) throw new Error(name + ' unbalanced');
  return scriptSrc.substring(m.index, be + 1) + ';';
}

const importSrc = extractWindowFn('importVoiceFile');
const repickSrc = extractWindowFn('repickImportedFile');
const reRecordSrc = extractWindowFn('reRecord');
const probeSrc = extractPlainFn('__probeAudioDuration');
// 不提取原 toast；测试用 sandbox 自带 toast 来捕获调用

function boot(extra) {
  let sb;
  try {
  sb = {
    console,
    setTimeout, clearTimeout,
    URL: { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} },
    File: class File { constructor(b, o) { this.name = (o && o.name) || ''; this.size = (b && b.length) || 0; this.type = (o && o.type) || ''; } },
    Blob: class Blob { constructor(b) { this.size = (b && b.length) || 0; } },
    FileReader: class FileReader {},
    Audio: class Audio { constructor() { this._listeners = {}; } addEventListener(t, fn) { this._listeners[t] = fn; } set src(v) { this._src = v; const fn = this._listeners['loadedmetadata']; if (fn) fn(); } get src() { return this._src; } },
    navigator: {},
    document: { getElementById: () => null, createElement: () => ({}), body: { appendChild: () => {} } },
    String, Number, JSON, Array, Object, Math, Date, RegExp, Error, Promise, Map, Set, Boolean, parseInt, parseFloat, isNaN, isFinite,
    // 注入 __recState 作为顶级变量（var 已被函数闭包直接引用）
    __recState: {
    status: 'idle',
    recordingMode: 'reading',
    importSource: '',
    readOnlyFile: null,
    resultMime: 'audio/webm',
    resultBlob: null,
    resultURL: '',
    resultDuration: 0,
    importedFileName: '',
    importedFileSize: 0,
    resultDurationFailed: false,
    chunks: [],
    elapsedMs: 0,
    startedAt: 0,
    micCheckState: 'unchecked',
    micCheckError: '',
    micDeviceLabel: '',
    audioCtx: null,
    meterGain: null,
    analyser: null,
    stream: null
  },
  state: { voiceProfile: null, voiceCurrentVersionId: null, voiceProfiles: [], project: null, versions: [], curVer: 0, videoAsset: null, aiDemo: null, step: 0, works: [] },
  renderVoiceStudio: function () {},
  // 重写 toast: 不需要完全实现，vm 里的 function toast() 会覆盖这个
  toast: function (m, lvl) { sb.__lastToast = { msg: m, lvl: lvl }; }
};
  if (extra) Object.assign(sb, extra);
  vm.createContext(sb);
  sb.window = sb;
  sb.self = sb;
  sb.global = sb;
  vm.runInContext(probeSrc + importSrc + repickSrc + reRecordSrc, sb);
  return sb;
  } catch (e) {
    console.error('BOOT ERR:', e.message);
    console.error('toastSrc len:', toastSrc.length);
    console.error('probeSrc len:', probeSrc.length);
    console.error('importSrc len:', importSrc.length);
    console.error('repickSrc len:', repickSrc.length);
    console.error('reRecordSrc len:', reRecordSrc.length);
    throw e;
  }
}

function mkFile(sb, type, name, size) {
  return new sb.File(new Array(size).fill(0), { type, name });
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('cancel 不报错', () => {
  const sb = boot();
  assert.strictEqual(typeof sb.importVoiceFile, 'function');
  sb.importVoiceFile({ files: [], value: '' });
  assert.strictEqual(sb.__recState.status, 'idle');
});

test('合法 mp3 后 status=finished', () => {
  const sb = boot();
  const f = mkFile(sb, 'audio/mpeg', 'sample.mp3', 1024 * 100);
  sb.importVoiceFile({ files: [f], value: 'sample.mp3' });
  assert.strictEqual(sb.__recState.status, 'finished');
  assert.strictEqual(sb.__recState.importedFileName, 'sample.mp3');
  assert.strictEqual(sb.__recState.importedFileSize, 1024 * 100);
  assert.strictEqual(sb.__recState.importSource, 'import');
});

test('input.value 被清空', () => {
  const sb = boot();
  const f = mkFile(sb, 'audio/mpeg', 'sample.mp3', 100);
  const inp = { files: [f], value: 'sample.mp3' };
  sb.importVoiceFile(inp);
  assert.strictEqual(inp.value, '');
});

test('type 空但扩展名 wav 通过', () => {
  const sb = boot();
  const f = mkFile(sb, '', 'clip.wav', 1024);
  sb.importVoiceFile({ files: [f], value: '' });
  assert.strictEqual(sb.__recState.status, 'finished');
});

test('非音频文件被拒+toast', () => {
  const sb = boot();
  const bad = mkFile(sb, 'text/plain', 'readme.txt', 10);
  sb.importVoiceFile({ files: [bad], value: 'readme.txt' });
  assert.strictEqual(sb.__recState.status, 'idle');
  assert.ok(sb.__lastToast);
  assert.ok(/音频文件/.test(sb.__lastToast.msg));
});

test('巨大文件被拒——通过替换 f.size 判定', () => {
  // 直接构造一个超大 size 的 file 对象（通过 proxy 拦截 size getter）
  const sb = boot();
  let realSize = 0;
  const f = new sb.File(new Array(8).fill(0), { type: 'audio/mpeg', name: 'big.mp3' });
  Object.defineProperty(f, 'size', { get: function () { return realSize; }, configurable: true });
  realSize = 250 * 1024 * 1024; // >200MB
  sb.importVoiceFile({ files: [f], value: '' });
  assert.strictEqual(sb.__recState.status, 'idle');
  assert.ok(sb.__lastToast);
});

test('时长探测成功→resultDuration', (cb) => {
  const sb = boot();
  sb.__probeAudioDuration = () => Promise.resolve(15.5);
  const f = mkFile(sb, 'audio/mpeg', 'b.mp3', 100);
  sb.importVoiceFile({ files: [f], value: '' });
  setTimeout(() => {
    try {
      assert.strictEqual(sb.__recState.resultDuration, 15.5);
      assert.strictEqual(sb.__recState.resultDurationFailed, false);
      cb();
    } catch (e) { cb(e); }
  }, 30);
});

test('时长探测失败→failed=true', (cb) => {
  const sb = boot();
  sb.__probeAudioDuration = () => Promise.reject(new Error('decode'));
  const f = mkFile(sb, 'audio/wav', 'a.wav', 100);
  sb.importVoiceFile({ files: [f], value: '' });
  setTimeout(() => {
    try {
      assert.strictEqual(sb.__recState.resultDurationFailed, true);
      cb();
    } catch (e) { cb(e); }
  }, 30);
});

test('不覆盖已有 voiceProfile', () => {
  const sb = boot();
  sb.state = { voiceProfile: { id: 'p1' }, voiceCurrentVersionId: 'v1' };
  const f = mkFile(sb, 'audio/mpeg', 'b.mp3', 100);
  sb.importVoiceFile({ files: [f], value: '' });
  assert.strictEqual(sb.state.voiceProfile.id, 'p1');
  assert.strictEqual(sb.state.voiceCurrentVersionId, 'v1');
});

test('repickImportedFile 重置 + click', () => {
  const sb = boot();
  const f = mkFile(sb, 'audio/mpeg', 'c.mp3', 100);
  sb.importVoiceFile({ files: [f], value: '' });
  assert.strictEqual(sb.__recState.status, 'finished');
  sb.__audioFile = { click() { sb.__clicked = true; } };
  sb.document = { getElementById: (id) => id === 'vAudioFile' ? sb.__audioFile : null, createElement: () => ({}), body: { appendChild: () => {} } };
  sb.repickImportedFile();
  assert.strictEqual(sb.__recState.status, 'idle');
  assert.strictEqual(sb.__clicked, true);
});

test('3 个 handler 已定义', () => {
  const sb = boot();
  assert.strictEqual(typeof sb.importVoiceFile, 'function');
  assert.strictEqual(typeof sb.repickImportedFile, 'function');
  assert.strictEqual(typeof sb.reRecord, 'function');
});

let passed = 0, failed = 0;
function runSync(t) {
  try { t.fn(); console.log('  ✓', t.name); passed++; }
  catch (e) { console.error('  ✗', t.name, '-', (e && e.message || e)); failed++; }
}
function runAsync(t) {
  return new Promise((res) => {
    try {
      t.fn((err) => {
        if (err) { console.error('  ✗', t.name, '-', err.message); failed++; }
        else { console.log('  ✓', t.name); passed++; }
        res();
      });
    } catch (e) { console.error('  ✗', t.name, '-', (e && e.message || e)); failed++; res(); }
  });
}

(async () => {
  console.log('voice-import (v1.20.4):');
  for (const t of tests) {
    if (t.fn.length > 0) await runAsync(t);
    else runSync(t);
  }
  console.log(`\nResults: ${passed} passed, ${failed} failed (total ${tests.length})`);
  process.exit(failed ? 1 : 0);
})();
