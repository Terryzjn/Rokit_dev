//
// Rokit · 目标软件录屏（手动录屏录制用户指定的目标窗口）—— 定向测试
//
// 覆盖任务书 §5.1 的 N1~N7：
//   N1 能发现其他正在运行的软件窗口
//   N2 用户选定后，实际捕获的是目标窗口
//   N3 Rokit 控制界面不进入录制画面
//   N4 暂停 / 继续 / 停止 / 保存流程正常
//   N5 目标窗口关闭/失效 → 明确反馈，不改用 Rokit 源
//   N6 用户取消选择 → 明确报错，不开始录制
//   N7 没有可用目标窗口 → 明确报错 no-target-window，不开始录制
//
// 跑的是**生产代码**：
//   - index.html 的手动录屏核心（extractBlock + new Function 注入）
//   - electron/main.js 的 listTargetCaptureSources / chooseTargetCaptureSource / isCaptureSourceAlive
//   - electron/ai-demo.js 的 capture:list-sources handler（N1）
//
// **绝不写入活动数据库 .userdata/ai-launch-master.db，不启动真实录屏，不调用平台 API**。
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const AI_DEMO = fs.readFileSync(path.join(ROOT, 'electron', 'ai-demo.js'), 'utf8').replace(/\r\n/g, '\n');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
const CONTROLS_HTML = fs.readFileSync(path.join(ROOT, 'electron', 'recorder-controls.html'), 'utf8');

/* ---------- 从源码里按花括号配平切出函数 ---------- */
function extractBlock(src, header) {
  const start = src.indexOf(header);
  if (start < 0) throw new Error('源码中找不到：' + header);
  const open = src.indexOf('{', start + header.length - 1);
  if (open < 0) throw new Error('缺少花括号：' + header);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('花括号不配平：' + header);
}

const SRC = [
  extractBlock(HTML, 'var __manualRec = {'),
  extractBlock(HTML, 'function __manualElapsedSec(){'),
  extractBlock(HTML, 'function __manualPushState(){'),
  extractBlock(HTML, 'function __manualShowControls(opts){'),
  extractBlock(HTML, 'function __manualHideControls(){'),
  extractBlock(HTML, 'async function __manualOpenCaptureStream(){'),
  extractBlock(HTML, 'async function __manualStartRecorder(stream){'),
  extractBlock(HTML, 'function __manualOnMediaStop(){'),
  extractBlock(HTML, 'window.__manualStart = async function(){'),
  extractBlock(HTML, 'window.__manualPause = function(){'),
  extractBlock(HTML, 'window.__manualResume = function(){'),
  extractBlock(HTML, 'window.__manualStop = function(){'),
  extractBlock(HTML, 'window.__manualSave = async function(){'),
  extractBlock(HTML, 'function adoptSavedRecordingAsset(sa, durationSec, defaultSourceType){'),
  extractBlock(HTML, 'function __manualAdoptAsset(asset){'),
  extractBlock(HTML, 'window.__manualDispose = function(){'),
  extractBlock(HTML, 'window.__manualBindControls = function(){'),
  extractBlock(HTML, 'window.startManualRecording = function(){'),
  extractBlock(HTML, 'function __manualNextEnabled(){'),
  extractBlock(HTML, 'function __manualRetainEnabled(){'),
  extractBlock(HTML, 'window.retainManualRecording = async function(){'),
  extractBlock(HTML, 'function __manualRenderStage(ctrl){'),
  extractBlock(HTML, 'window.saveManualRecording = async function(){'),
  extractBlock(HTML, 'window.exportManualRecordingMp4 = async function(){'),
  extractBlock(HTML, 'window.resetManualRecordingForRerecord = function(){'),
  extractBlock(HTML, 'window.closeManualRecordingWorkspace = function(){'),
  extractBlock(HTML, 'window.manualRecordingNext = function(){'),
  extractBlock(HTML, 'function renderRecordingProductBlock(rec, opts){'),
  extractBlock(HTML, 'async function saveRecordingBlobToAsset(rec, opts){'),
  extractBlock(HTML, 'async function exportRecordingToMp4(rec){'),
  'window.__manualRenderStage = __manualRenderStage;',
  'window.__manualNextEnabled = __manualNextEnabled;',
  'window.__manualRetainEnabled = __manualRetainEnabled;'
].join('\n');

/* ---------- 假 MediaRecorder ---------- */
function makeFakeMediaRecorder(calls) {
  return function (stream, opts) {
    this.state = 'inactive';
    this.mimeType = (opts && opts.mimeType) || 'video/webm';
    this.ondataavailable = null;
    this.onstop = null;
    this.onerror = null;
    this.start = function () { this.state = 'recording'; calls.push({ op: 'start' }); };
    this.pause = function () { this.state = 'paused'; calls.push({ op: 'pause' }); };
    this.resume = function () { this.state = 'recording'; calls.push({ op: 'resume' }); };
    this.stop = function () {
      this.state = 'inactive';
      calls.push({ op: 'stop' });
      if (this.ondataavailable) this.ondataavailable({ data: { size: 100 } });
      if (this.onstop) this.onstop();
    };
  };
}

/* ---------- 固定数据 ---------- */
const ROKIT_SOURCE = { id: 'window:1', name: 'Rokit', isRokitWindow: true, region: { x: 10, y: 20, width: 800, height: 600, isMinimized: false } };
const TARGET_SOURCE = { id: 'window:77', name: 'Notepad' };

/* ---------- 运行环境 ---------- */
function makeEnv(opts) {
  const o = opts || {};
  const calls = {
    media: [], states: [], saved: [], hidden: 0, shown: 0, toasts: [], go: [],
    rendered: [], rail: 0, flow: 0, pushed: [],
    choose: 0, alive: [], list: 0, bounds: 0, gum: 0, constraints: null, probe: null,
    order: [], showPayloads: []
  };
  const state = { videoAsset: null, videoState: 'NO_VIDEO', __captionFinalVideo: { path: '/old/final.mp4' }, step: 5 };
  function makeEl(id) {
    return { id: id, innerHTML: '', getAttribute: function () { return null; }, addEventListener: function () {} };
  }
  const ctrlBox = makeEl('ctrlBox');
  const documentStub = { getElementById: function (id) { return id === 'ctrlBox' ? ctrlBox : null; } };

  const windowStub = {
    api: {
      // 新增：选择目标窗口（主进程复用 chooseCaptureSource）
      captureChooseTargetSource: function () {
        calls.choose++;
        calls.order.push('choose');
        const resp = (typeof o.choose === 'function')
          ? o.choose()
          : (o.choose || { ok: true, source: { id: TARGET_SOURCE.id, name: TARGET_SOURCE.name } });
        return Promise.resolve(resp);
      },
      // 新增：目标窗口是否仍存在
      captureSourceAlive: function (payload) {
        calls.alive.push(payload && payload.sourceId);
        const resp = (typeof o.alive === 'function') ? o.alive(payload) : (o.alive || { ok: true, alive: true });
        return Promise.resolve(resp);
      },
      // 既有：列出捕获源（含 Rokit 主窗口）—— 新流程**不得**用它选源
      captureListSources: function () {
        calls.list++;
        return Promise.resolve({ ok: true, sources: [ROKIT_SOURCE, { id: TARGET_SOURCE.id, name: TARGET_SOURCE.name, isRokitWindow: false }] });
      },
      captureProbe: function (payload) { calls.probe = payload; return Promise.resolve({ ok: true, region: { x: 0, y: 0, width: 640, height: 480 } }); },
      captureGetRokitBounds: function () {
        calls.bounds++;
        return Promise.resolve({ ok: true, contentBounds: { x: 10, y: 20, width: 800, height: 600 }, isMinimized: false });
      },
      recorderControlsShow: function (payload) {
        calls.shown++;
        calls.showPayloads.push(payload || {});
        calls.order.push('show');
        return Promise.resolve({ ok: true });
      },
      recorderControlsHide: function () { calls.hidden++; return Promise.resolve({ ok: true }); },
      recorderControlsSetState: function (s) { calls.states.push(s); return Promise.resolve({ ok: true }); },
      onRecorderControlsCommand: function (cb) { calls.onCommand = cb; return function () {}; },
      demoSaveRecording: function (payload) {
        calls.saved.push(payload);
        return Promise.resolve({
          ok: true,
          asset: {
            id: 'va-manual-1', sourceType: payload.sourceType, fileName: 'va-manual-1.webm',
            filePath: 'C:/tmp/va-manual-1.webm', fileSize: 1234, mimeType: 'video/webm',
            createdAt: '2026-12-17T00:00:00.000Z'
          }
        });
      }
    }
  };

  const fakeStream = {
    getTracks: function () {
      return [{ stop: function () { calls.streamStopped = (calls.streamStopped || 0) + 1; } }];
    }
  };
  const globalNavigator = {
    mediaDevices: {
      getUserMedia: function (constraints) {
        calls.gum++;
        calls.order.push('gum');
        calls.constraints = constraints;
        if (o.gumFails) return Promise.reject(new Error('Could not start video source'));
        return Promise.resolve(fakeStream);
      }
    }
  };

  function FakeBlob(chunks, opts2) { this.size = 1234; this.type = (opts2 && opts2.type) || 'video/webm'; }
  function FakeFileReader() { this.result = null; this.onload = null; this.onerror = null; }
  FakeFileReader.prototype.readAsDataURL = function () {
    this.result = 'data:video/webm;base64,AAA';
    if (this.onload) this.onload();
  };
  const URLStub = { createObjectURL: function () { return 'blob:manual/1'; }, revokeObjectURL: function () {} };

  // 可控定时器：让"目标窗口守卫"这类 interval 能被测试显式触发
  const timers = { intervals: [], timeouts: [] };
  function fakeSetInterval(fn2, ms) { const h = { fn: fn2, ms: ms, cleared: false }; timers.intervals.push(h); return h; }
  function fakeClearInterval(h) { if (h) h.cleared = true; }
  function fakeSetTimeout(fn2, ms) { const h = { fn: fn2, ms: ms }; timers.timeouts.push(h); return h; }

  const fn = new Function(
    'window', 'state', 'navigator', 'MediaRecorder', 'Blob', 'FileReader',
    'toast', 'go', 'console', 'setTimeout', 'clearInterval', 'setInterval',
    'document', 'URL', 'confirm', 'renderRail', 'renderFlow', 'pushAI',
    'reloadVoiceProfiles', 'fmtDur', 'fmtSize', 'esc',
    SRC + '\nreturn { __manualStart: window.__manualStart, __manualPause: window.__manualPause,'
    + ' __manualResume: window.__manualResume, __manualStop: window.__manualStop,'
    + ' __manualSave: window.__manualSave, __manualDispose: window.__manualDispose,'
    + ' __manualBindControls: window.__manualBindControls,'
    + ' __manualOpenCaptureStream: __manualOpenCaptureStream,'
    + ' __manualElapsedSec: __manualElapsedSec, __manualRec: __manualRec };'
  );
  const api = fn(
    windowStub, state, globalNavigator, makeFakeMediaRecorder(calls.media), FakeBlob, FakeFileReader,
    function (m, k) { calls.toasts.push({ msg: String(m), level: k }); },
    function (route) { calls.go.push(route); },
    console,
    fakeSetTimeout, fakeClearInterval, fakeSetInterval,
    documentStub, URLStub,
    function () { return true; },
    function () { calls.rail++; },
    function () {
      calls.flow++;
      if (state.step === 5 && typeof windowStub.__manualRenderStage === 'function') {
        try { windowStub.__manualRenderStage(ctrlBox); } catch (_e) {}
      }
      calls.rendered.push(ctrlBox.innerHTML);
    },
    function (m) { calls.pushed.push(String(m)); },
    function () { return Promise.resolve([]); },
    function (sec) { return String(Math.floor(sec || 0)) + 's'; },
    function (n) { return String(n || 0) + 'B'; },
    function (s) { return String(s == null ? '' : s); }
  );
  return {
    state: state, calls: calls, api: api, window: windowStub, fakeStream: fakeStream, timers: timers, ctrlBox: ctrlBox,
    // 手动触发所有 interval 回调（用于目标窗口守卫）
    runIntervals: function () { timers.intervals.forEach((h) => { if (!h.cleared) h.fn(); }); }
  };
}

function flush(times) {
  const n = times || 3;
  let p = Promise.resolve();
  for (let i = 0; i < n; i++) p = p.then(() => new Promise((r) => setTimeout(r, 0)));
  return p;
}

/* ---------- 主进程侧：跑生产代码（main.js 的目标窗口选择 / 存活探测） ---------- */
function fakeSrc(id, name) {
  return { id: id, name: name, thumbnail: { toDataURL: function () { return 'data:image/png;base64,AA'; }, getSize: function () { return { width: 240, height: 135 }; } } };
}
function fakeWin(mediaSourceId, title) {
  return { isDestroyed: function () { return false; }, getMediaSourceId: function () { return mediaSourceId; }, getTitle: function () { return title; } };
}
function loadMainFns(deps) {
  const src = [
    extractBlock(MAIN, 'function listTargetCaptureSources(rawSources) {'),
    extractBlock(MAIN, 'async function chooseTargetCaptureSource() {'),
    extractBlock(MAIN, 'async function isCaptureSourceAlive(sourceId) {')
  ].join('\n');
  const fn = new Function('desktopCapturer', 'BrowserWindow', 'chooseCaptureSource', 'logger', 'targetWindowActivate',
    src + '\nreturn { listTargetCaptureSources: listTargetCaptureSources, chooseTargetCaptureSource: chooseTargetCaptureSource, isCaptureSourceAlive: isCaptureSourceAlive };');
  return fn(deps.desktopCapturer, deps.BrowserWindow, deps.chooseCaptureSource, deps.logger || { warn: function () {}, info: function () {} }, deps.targetWindowActivate);
}
function makeMainDeps(rawSources, pickedId) {
  const d = {
    picked: null, pickerCalls: 0, lastCandidates: null, lastPickerOptions: null, getSourcesCalls: [],
    activateCalls: [], activateResult: { ok: true, activated: true },
    desktopCapturer: {
      getSources: function (opts) { d.getSourcesCalls.push(opts); return Promise.resolve(rawSources); }
    },
    BrowserWindow: {
      getAllWindows: function () { return [fakeWin('window:1', 'Rokit'), fakeWin('window:2', 'Recorder Controls')]; }
    },
    chooseCaptureSource: function (sources, options) {
      d.pickerCalls++;
      d.lastCandidates = sources;
      d.lastPickerOptions = options || null;
      const found = (sources || []).find(function (s) { return s.id === pickedId; });
      return Promise.resolve(found || null);
    },
    // 新增：激活目标窗口（假实现；不真调 PowerShell、不激活任何窗口）
    targetWindowActivate: {
      activateTargetWindow: function (sourceId) {
        d.activateCalls.push(String(sourceId));
        const r = (typeof d.activateResult === 'function') ? d.activateResult(sourceId) : d.activateResult;
        return Promise.resolve(r);
      }
    }
  };
  d.fns = loadMainFns(d);
  return d;
}

describe('目标软件录屏 · 主进程选窗（N1 / N3 / N6 / N7）', () => {
  const RAW = [
    fakeSrc('window:1', 'Rokit'),
    fakeSrc('window:2', 'Recorder Controls'),
    fakeSrc('window:3', 'Notepad'),
    fakeSrc('window:4', 'Chrome')
  ];

  it('N1 既有 capture:list-sources 能发现其他正在运行的软件窗口（isRokitWindow:false）', async () => {
    const full = extractBlock(AI_DEMO, "ipcMain.handle('capture:list-sources', async function ()");
    const inner = full.replace(/^ipcMain\.handle\(\s*'[^']*'\s*,\s*/, '');
    const handler = new Function('require', 'return ' + inner)(
      function () {
        return {
          desktopCapturer: { getSources: function () { return Promise.resolve(RAW); } },
          BrowserWindow: { getAllWindows: function () { return [fakeWin('window:1', 'Rokit')]; } }
        };
      }
    );
    const res = await handler();
    expect(res.ok).toBe(true);
    const notepad = res.sources.find(function (s) { return s.id === 'window:3'; });
    const chrome = res.sources.find(function (s) { return s.id === 'window:4'; });
    expect(notepad).toBeTruthy();
    expect(notepad.name).toBe('Notepad');
    expect(notepad.isRokitWindow).toBe(false);
    expect(chrome.isRokitWindow).toBe(false);
    expect(res.sources.find(function (s) { return s.id === 'window:1'; }).isRokitWindow).toBe(true);
  });

  it('★ v1.29：目标窗口候选**包含 Rokit 自身窗口**；只排除录屏控制条与标题含 Rokit 的其它软件窗口不再被排除', async () => {
    const raw = RAW.concat([fakeSrc('window:5', 'rokit-notes.txt - 记事本')]);
    const d = makeMainDeps(raw, 'window:3');
    const res = await d.fns.chooseTargetCaptureSource();
    expect(res.ok).toBe(true);
    expect(res.source).toEqual({ id: 'window:3', name: 'Notepad' });
    expect(d.pickerCalls).toBe(1);
    const ids = d.lastCandidates.map(function (s) { return s.id; });
    // ★ Rokit 主窗口（window:1）**在候选里** —— 用户可以选择 Rokit 自身录制
    expect(ids).toContain('window:1');
    // ★ 标题含 Rokit 的**其它软件**窗口（window:5）也**在候选里** —— 不再按标题误伤
    expect(ids).toContain('window:5');
    // 其它软件窗口照旧
    expect(ids).toContain('window:3');
    expect(ids).toContain('window:4');
    // ★ 只有「录屏控制条」窗口被排除（悬浮置顶小窗，录进去画面不可用）
    expect(ids).not.toContain('window:2');
    // 只取 window，不取 screen；带 thumbnailSize（chooseCaptureSource 需要 thumbnail）
    expect(d.getSourcesCalls[0].types).toEqual(['window']);
    expect(d.getSourcesCalls[0].thumbnailSize.width).toBeGreaterThan(0);
  });

  it('★ v1.29：用户可以选择 Rokit 自身窗口作为录制目标，并正常激活', async () => {
    const d = makeMainDeps(RAW, 'window:1');   // 选 Rokit 主窗口
    const res = await d.fns.chooseTargetCaptureSource();
    expect(res.ok).toBe(true);
    expect(res.source).toEqual({ id: 'window:1', name: 'Rokit' });
    // 激活照常发生（保持「选窗后自动置顶目标窗口」交互）
    expect(d.activateCalls).toEqual(['window:1']);
  });

  it('★ v1.29：录屏控制条窗口**不进入候选**，即使它是 Rokit 自有窗口', async () => {
    const d = makeMainDeps(RAW, 'window:2');
    const res = await d.fns.chooseTargetCaptureSource();
    // window:2 = 'Recorder Controls' ⇒ 不在候选 ⇒ 不会成为目标
    expect(res.ok).toBe(false);
    const ids = d.lastCandidates ? d.lastCandidates.map(function (s) { return s.id; }) : [];
    expect(ids).not.toContain('window:2');
  });

  it('N6 用户取消选择 → { ok:false, error:"cancelled" }，不返回任何源', async () => {
    const d = makeMainDeps(RAW, null);
    const res = await d.fns.chooseTargetCaptureSource();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('cancelled');
    expect(res.source).toBeUndefined();
  });

  it('★ v1.29 N7：只有录屏控制条窗口时（无其它可录窗口）→ 明确报错 no-target-window，不弹选择器', async () => {
    const d = makeMainDeps([fakeSrc('window:2', 'Recorder Controls')], 'window:2');
    const res = await d.fns.chooseTargetCaptureSource();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no-target-window');
    expect(d.pickerCalls).toBe(0);
  });

  it('目标窗口存活探测：存在 → alive:true；关闭 → alive:false；缺 sourceId → ok:false', async () => {
    const d = makeMainDeps(RAW, 'window:3');
    expect(await d.fns.isCaptureSourceAlive('window:3')).toEqual({ ok: true, alive: true });
    expect(await d.fns.isCaptureSourceAlive('window:9')).toEqual({ ok: true, alive: false });
    const bad = await d.fns.isCaptureSourceAlive('');
    expect(bad.ok).toBe(false);
  });

  it('T-1 激活发生在 picker 完全关闭之后：chooseCaptureSource 以 { waitForClose:true } 调用，激活在选窗之后', async () => {
    const d = makeMainDeps(RAW, 'window:3');
    const res = await d.fns.chooseTargetCaptureSource();
    expect(res.ok).toBe(true);
    expect(d.lastPickerOptions).toEqual({ waitForClose: true });
    expect(d.activateCalls).toEqual(['window:3']);
    expect(res.source).toEqual({ id: 'window:3', name: 'Notepad' });
  });

  it('T-2 激活失败 → { ok:false, error:"activate-failed" }，明确中文提示含窗口名，不返回任何源', async () => {
    const d = makeMainDeps(RAW, 'window:3');
    d.activateResult = { ok: false, activated: false, error: 'activate-failed', errorMsg: 'Windows 拒绝了置前台请求' };
    const res = await d.fns.chooseTargetCaptureSource();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('activate-failed');
    expect(res.source).toBeUndefined();
    expect(res.errorMsg).toMatch(/Notepad/);
    expect(res.errorMsg).toMatch(/切换到前台/);
    expect(res.errorMsg).toMatch(/录制未开始/);
    expect(res.errorMsg).toMatch(/Windows 拒绝了置前台请求/);
  });

  it('T-3 取消 / 无候选时**不**调用激活（不激活任何窗口）', async () => {
    const cancelled = makeMainDeps(RAW, null);
    const r1 = await cancelled.fns.chooseTargetCaptureSource();
    expect(r1.error).toBe('cancelled');
    expect(cancelled.activateCalls.length).toBe(0);

    const none = makeMainDeps([fakeSrc('window:2', 'Recorder Controls')], 'window:2');
    const r2 = await none.fns.chooseTargetCaptureSource();
    expect(r2.error).toBe('no-target-window');
    expect(none.activateCalls.length).toBe(0);
  });

  it('★ v1.29 T-4：picker 返回不在候选里的源（疑似录屏控制条窗口）→ 拒绝激活，不调用激活函数', async () => {
    const base = makeMainDeps(RAW, 'window:3');
    const rogue = Object.assign({}, base, {
      chooseCaptureSource: function (sources, options) {
        rogue.pickerCalls++;
        rogue.lastCandidates = sources;
        rogue.lastPickerOptions = options || null;
        return Promise.resolve({ id: 'window:2', name: 'Recorder Controls' });   // 不在候选里
      }
    });
    rogue.fns = loadMainFns(rogue);
    const res = await rogue.fns.chooseTargetCaptureSource();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('activate-failed');
    expect(res.source).toBeUndefined();
    expect(res.errorMsg).toMatch(/录屏控制条/);
    expect(rogue.activateCalls.length).toBe(0);
  });

  it('T-5 激活返回 invalid-source-id / unsupported-platform → 各自明确错误码与提示', async () => {
    const d1 = makeMainDeps(RAW, 'window:3');
    d1.activateResult = { ok: false, activated: false, error: 'invalid-source-id', errorMsg: '源 id 无法解析出窗口句柄' };
    const r1 = await d1.fns.chooseTargetCaptureSource();
    expect(r1.ok).toBe(false);
    expect(r1.error).toBe('invalid-source-id');
    expect(r1.errorMsg).toMatch(/目标窗口标识无效/);

    const d2 = makeMainDeps(RAW, 'window:3');
    d2.activateResult = { ok: false, activated: false, error: 'unsupported-platform', errorMsg: '当前系统不支持自动切换窗口' };
    const r2 = await d2.fns.chooseTargetCaptureSource();
    expect(r2.ok).toBe(false);
    expect(r2.error).toBe('unsupported-platform');
    expect(r2.errorMsg).toMatch(/不支持自动切换窗口/);
  });
});

/* ================================================================== */

describe('目标软件录屏 · renderer 拉流（N2 / N3 / N5 / N6 / N7）', () => {
  it('N2/N3 用户选定后：实际拉流的是目标窗口，不是 Rokit 主窗口 / 控制条窗口', async () => {
    const env = makeEnv();
    const res = await env.api.__manualStart();
    await flush();

    expect(res.ok).toBe(true);
    const c = env.calls.constraints;
    expect(c.video.mandatory.chromeMediaSource).toBe('desktop');
    expect(c.video.mandatory.chromeMediaSourceId).toBe(TARGET_SOURCE.id);
    expect(c.video.mandatory.chromeMediaSourceId).not.toBe(ROKIT_SOURCE.id);
    expect(c.video.mandatory.maxFrameRate).toBe(60);
    expect(c.audio).toBe(false);

    // 选窗只走主进程新通道；不再用 captureListSources 挑 Rokit 源，也不再依赖 Rokit 边界
    expect(env.calls.choose).toBe(1);
    expect(env.calls.list).toBe(0);
    expect(env.calls.bounds).toBe(0);
    // 状态登记的是目标窗口
    expect(env.api.__manualRec.captureSourceId).toBe(TARGET_SOURCE.id);
    expect(env.api.__manualRec.captureSource).toBe(TARGET_SOURCE.name);
    // 启动提示写的是目标窗口名（不再是「Rokit 主窗口」）
    expect(env.calls.toasts.some((t) => t.msg.indexOf(TARGET_SOURCE.name) >= 0)).toBe(true);
    expect(env.calls.toasts.some((t) => /Rokit 主窗口/.test(t.msg))).toBe(false);

    // 源码层面：硬编码的 isRokitWindow 过滤已删除；没有整屏路径
    const src = extractBlock(HTML, 'async function __manualOpenCaptureStream(){');
    expect(src).not.toMatch(/isRokitWindow/);
    expect(src).not.toMatch(/getDisplayMedia/);
    expect(src).toMatch(/window\.api\.captureChooseTargetSource/);
  });

  it('★ v1.29：用户选择 **Rokit 自身窗口**作为录制目标 → 正常拉流、正常录制、正常停止与保存', async () => {
    // 选窗结果 = Rokit 主窗口（此前该路径被主进程排除，根本选不到）
    const env = makeEnv({
      choose: { ok: true, source: { id: ROKIT_SOURCE.id, name: ROKIT_SOURCE.name } }
    });

    const res = await env.api.__manualStart();
    await flush();

    // 正常开始录制
    expect(res.ok).toBe(true);
    expect(env.calls.gum).toBe(1);
    // 拉流用的正是 Rokit 自身的 source id（不是别处的窗口）
    expect(env.calls.constraints.video.mandatory.chromeMediaSourceId).toBe(ROKIT_SOURCE.id);
    expect(env.calls.constraints.video.mandatory.chromeMediaSource).toBe('desktop');
    expect(env.calls.constraints.video.mandatory.maxFrameRate).toBe(60);
    // 状态登记的是 Rokit 自身
    expect(env.api.__manualRec.captureSourceId).toBe(ROKIT_SOURCE.id);
    expect(env.api.__manualRec.captureSource).toBe(ROKIT_SOURCE.name);
    // 没有走 capture:list-sources 选源、没有走 Rokit bounds 兜底
    expect(env.calls.list).toBe(0);
    expect(env.calls.bounds).toBe(0);

    // 启动 / 停止 / 保存全流程正常
    expect(env.calls.media.some((c) => c.op === 'start')).toBe(true);
    expect(env.api.__manualStop().ok).toBe(true);
    await flush();
    const saved = await env.api.__manualSave();
    expect(saved.ok).toBe(true);
    expect(env.calls.saved.length).toBe(1);
    expect(env.calls.saved[0].sourceType).toBe('MANUAL_RECORDING');
    expect(env.state.videoState).toBe('VIDEO_READY');
  });

  it('N4 暂停 / 继续 / 停止 / 保存流程正常（MediaRecorder 原生调用 + sourceType=MANUAL_RECORDING）', async () => {
    const env = makeEnv();
    await env.api.__manualStart();
    await flush();
    expect(env.api.__manualPause().ok).toBe(true);
    expect(env.api.__manualResume().ok).toBe(true);
    expect(env.api.__manualStop().ok).toBe(true);
    await flush();
    const saved = await env.api.__manualSave();
    expect(saved.ok).toBe(true);

    expect(env.calls.media.map((c) => c.op)).toEqual(['start', 'pause', 'resume', 'stop']);
    expect(env.calls.saved.length).toBe(1);
    expect(env.calls.saved[0].sourceType).toBe('MANUAL_RECORDING');
    expect(env.calls.saved[0].blobBase64).toBe('AAA');
    expect(env.state.videoAsset.sourceType).toBe('MANUAL_RECORDING');
    expect(env.state.videoState).toBe('VIDEO_READY');
  });

  it('N5 目标窗口在录制中关闭 → 明确提示并停止录制，绝不改用 Rokit 源', async () => {
    let alive = { ok: true, alive: true };
    const env = makeEnv({ alive: function () { return alive; } });
    await env.api.__manualStart();
    await flush();
    expect(env.calls.media.some((c) => c.op === 'start')).toBe(true);
    const gumBefore = env.calls.gum;

    alive = { ok: true, alive: false };
    env.runIntervals();     // 手动触发目标窗口守卫（生产代码每 1.5s 轮询）
    await flush();

    expect(env.calls.media.some((c) => c.op === 'stop')).toBe(true);
    expect(env.calls.toasts.some((t) => /目标窗口已关闭或不可见/.test(t.msg))).toBe(true);
    expect(env.api.__manualRec.errorMsg).toMatch(/目标窗口已关闭或不可见/);
    // 绝不改用 Rokit 源：没有重新拉流，登记的源 id 仍是目标窗口
    expect(env.calls.gum).toBe(gumBefore);
    expect(env.calls.constraints.video.mandatory.chromeMediaSourceId).toBe(TARGET_SOURCE.id);
    expect(env.api.__manualRec.captureSourceId).toBe(TARGET_SOURCE.id);
  });

  it('N5b 存活探测本身失败（IPC 异常）→ 不误判，不停止录制', async () => {
    const env = makeEnv({ alive: { ok: false, error: 'list-sources-failed' } });
    await env.api.__manualStart();
    await flush();
    env.runIntervals();
    await flush();

    expect(env.calls.media.some((c) => c.op === 'stop')).toBe(false);
    expect(env.api.__manualRec.status).toBe('RECORDING');
  });

  it('N5c 目标窗口在拉流后立刻失效 → 停掉轨道并明确报错，不开始录制', async () => {
    const env = makeEnv({ alive: { ok: true, alive: false } });
    const res = await env.api.__manualStart();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('target-window-gone');
    expect(env.calls.media.length).toBe(0);
    expect(env.calls.streamStopped).toBeGreaterThan(0);
    expect(env.calls.toasts.some((t) => /已关闭或不可见/.test(t.msg))).toBe(true);
  });

  it('N6 用户取消选择 → 明确报错，不开始录制', async () => {
    const env = makeEnv({ choose: { ok: false, error: 'cancelled' } });
    const res = await env.api.__manualStart();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('cancelled');
    expect(env.calls.gum).toBe(0);
    expect(env.calls.media.length).toBe(0);
    expect(env.api.__manualRec.status).toBe('FAILED');
    expect(env.calls.toasts.some((t) => /已取消选择目标窗口/.test(t.msg))).toBe(true);
  });

  it('N7 没有可用目标窗口 → 明确报错 no-target-window，不开始录制', async () => {
    const env = makeEnv({ choose: { ok: false, error: 'no-target-window' } });
    const res = await env.api.__manualStart();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no-target-window');
    expect(env.calls.gum).toBe(0);
    expect(env.calls.media.length).toBe(0);
    expect(env.api.__manualRec.status).toBe('FAILED');
    expect(env.calls.toasts.some((t) => /未找到可录制的目标窗口/.test(t.msg))).toBe(true);
  });

  it('N8 选窗成功但**激活失败** → 明确报错，不拉流、不开始录制，也不显示控制条', async () => {
    const env = makeEnv({
      choose: {
        ok: false,
        error: 'activate-failed',
        errorMsg: '无法把目标窗口「Notepad」切换到前台，录制未开始。（Windows 拒绝了置前台请求）'
      }
    });
    const res = await env.api.__manualStart();
    expect(res.ok).toBe(false);
    expect(res.error).toBe('activate-failed');
    expect(env.calls.gum).toBe(0);                     // 没有拉流
    expect(env.calls.media.length).toBe(0);             // 没有启动 MediaRecorder
    expect(env.calls.shown).toBe(0);                    // 控制条未显示（选窗+激活成功之后才显示）
    expect(env.api.__manualRec.status).toBe('FAILED');
    expect(env.api.__manualRec.errorMsg).toMatch(/切换到前台/);
    expect(env.calls.toasts.some((t) => /切换到前台/.test(t.msg) && /Notepad/.test(t.msg))).toBe(true);
    expect(env.calls.toasts.some((t) => /录制未开始/.test(t.msg))).toBe(true);
  });

  it('N8b 激活返回 invalid-source-id / unsupported-platform → 明确报错，不拉流、不开始录制', async () => {
    const invalid = makeEnv({ choose: { ok: false, error: 'invalid-source-id' } });
    const r1 = await invalid.api.__manualStart();
    expect(r1.ok).toBe(false);
    expect(r1.error).toBe('invalid-source-id');
    expect(invalid.calls.gum).toBe(0);
    expect(invalid.calls.media.length).toBe(0);
    expect(invalid.calls.toasts.some((t) => /目标窗口标识无效/.test(t.msg))).toBe(true);

    const unsupported = makeEnv({ choose: { ok: false, error: 'unsupported-platform' } });
    const r2 = await unsupported.api.__manualStart();
    expect(r2.ok).toBe(false);
    expect(r2.error).toBe('unsupported-platform');
    expect(unsupported.calls.gum).toBe(0);
    expect(unsupported.calls.media.length).toBe(0);
    expect(unsupported.calls.toasts.some((t) => /不支持自动切换窗口/.test(t.msg))).toBe(true);
  });

  it('N9 选窗 + 激活成功 → 正常开始录制；控制条在选窗/激活**之后**显示且不抢焦点', async () => {
    const env = makeEnv();   // 默认桩 = 选窗 + 激活成功
    const res = await env.api.__manualStart();
    await flush();

    expect(res.ok).toBe(true);
    expect(env.calls.constraints.video.mandatory.chromeMediaSourceId).toBe(TARGET_SOURCE.id);
    expect(env.calls.media.some((c) => c.op === 'start')).toBe(true);
    expect(env.api.__manualRec.status).toBe('RECORDING');
    expect(env.api.__manualRec.captureSourceId).toBe(TARGET_SOURCE.id);

    // 时序：选窗 → 拉流 → 显示控制条（控制条不得在激活之前显示 / 抢焦点）
    expect(env.calls.order).toEqual(['choose', 'gum', 'show']);
    expect(env.calls.shown).toBe(1);
    // 显示控制条时显式要求"不抢焦点"（目标窗口必须留在前台）
    expect(env.calls.showPayloads[0]).toEqual({ focus: false });
  });
});

describe('目标软件录屏 · 主进程接线与文案', () => {
  it('preload 暴露 captureChooseTargetSource / captureSourceAlive', () => {
    expect(PRELOAD).toMatch(/captureChooseTargetSource:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('capture:choose-target-source'\)/);
    expect(PRELOAD).toMatch(/captureSourceAlive:/);
    expect(PRELOAD).toMatch(/capture:source-alive/);
  });

  it('main.js 注册 capture:choose-target-source / capture:source-alive，并复用既有 chooseCaptureSource', () => {
    expect(MAIN).toMatch(/ipcMain\.handle\('capture:choose-target-source'/);
    expect(MAIN).toMatch(/ipcMain\.handle\('capture:source-alive'/);
    const fnSrc = extractBlock(MAIN, 'async function chooseTargetCaptureSource() {');
    // 复用既有 chooseCaptureSource，且要求「picker 完全关闭后再继续」
    // （激活目标窗口必须发生在 picker 关闭之后，否则焦点会被还给 Rokit 主窗口）
    expect(fnSrc).toMatch(/chooseCaptureSource\(candidates, \{ waitForClose: true \}\)/);
    expect(fnSrc).toMatch(/types:\s*\['window'\]/);
    expect(fnSrc).toMatch(/thumbnailSize/);
    // 只取 window，不取 screen
    expect(fnSrc).not.toMatch(/'screen'/);
    // 没有 Rokit 兜底
    expect(fnSrc).not.toMatch(/isRokitWindow/);
  });

  it('控制条开始按钮文案不再写死「只录 Rokit 主窗口」', () => {
    expect(CONTROLS_HTML).not.toMatch(/只录 Rokit 主窗口/);
    expect(CONTROLS_HTML).toMatch(/目标窗口/);
  });
});


