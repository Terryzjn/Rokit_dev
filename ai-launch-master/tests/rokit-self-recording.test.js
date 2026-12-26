'use strict';

// Rokit · 录屏窗口筛选 —— 允许选择 Rokit 自身窗口作为录制目标
//
// ★ 任务 ROKIT-ROKIT-SELF-RECORDING-001：
//   录屏选择窗口时，Rokit 自身窗口原先被**自动排除**。本任务取消该排除 ——
//   用户可以选择 Rokit 自身，正常录制 Rokit 的软件界面。
//
// 覆盖：
//   1. 窗口选择列表**包含** Rokit 自身窗口
//   2. 用户可以选择 Rokit 自身作为录制目标（并正常激活 + 正常拉流）
//   3. 其它软件窗口的筛选与录制行为**保持不变**
//   4. 保留「选窗后自动置顶目标窗口」的交互
//   5. **不**取消其它必要的无效窗口过滤（已销毁 / 不可见 / 无法捕获 / 整屏 / 控制条）
//
// ★ 本文件**驱动真实生产代码**：
//   · electron/main.js 的 listTargetCaptureSources / chooseTargetCaptureSource（按函数块抽取）
//   · electron/target-window-activate.js 的 activateTargetWindow / isRecorderControlsSourceId（直接 require）

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const twa = require(path.join(ROOT, 'electron', 'target-window-activate.js'));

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

/* ---------- 主进程侧：跑生产代码 ---------- */
function fakeSrc(id, name) {
  return {
    id: id,
    name: name,
    thumbnail: {
      toDataURL: function () { return 'data:image/png;base64,AA'; },
      getSize: function () { return { width: 240, height: 135 }; }
    }
  };
}
function fakeWin(mediaSourceId, title) {
  return {
    isDestroyed: function () { return false; },
    getMediaSourceId: function () { return mediaSourceId; },
    getTitle: function () { return title; }
  };
}
function loadMainFns(deps) {
  const src = [
    extractBlock(MAIN, 'function listTargetCaptureSources(rawSources) {'),
    extractBlock(MAIN, 'async function chooseTargetCaptureSource() {'),
    extractBlock(MAIN, 'async function isCaptureSourceAlive(sourceId) {')
  ].join('\n');
  const fn = new Function('desktopCapturer', 'BrowserWindow', 'chooseCaptureSource', 'logger', 'targetWindowActivate',
    src + '\nreturn { listTargetCaptureSources: listTargetCaptureSources, chooseTargetCaptureSource: chooseTargetCaptureSource, isCaptureSourceAlive: isCaptureSourceAlive };');
  return fn(deps.desktopCapturer, deps.BrowserWindow, deps.chooseCaptureSource,
    deps.logger || { warn: function () {}, info: function () {} }, deps.targetWindowActivate);
}
function makeMainDeps(rawSources, pickedId) {
  const d = {
    picked: null, pickerCalls: 0, lastCandidates: null, lastPickerOptions: null, getSourcesCalls: [],
    activateCalls: [], activateArgs: [], activateResult: { ok: true, activated: true },
    desktopCapturer: {
      getSources: function (opts) { d.getSourcesCalls.push(opts); return Promise.resolve(rawSources); }
    },
    // ★ 自有窗口里有 Rokit 主窗口 + 控制条 —— 两者**都**应出现在候选里（除控制条）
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
    targetWindowActivate: {
      activateTargetWindow: function (sourceId, opts) {
        d.activateCalls.push(String(sourceId));
        d.activateArgs.push(opts || null);
        const r = (typeof d.activateResult === 'function') ? d.activateResult(sourceId) : d.activateResult;
        return Promise.resolve(r);
      }
    }
  };
  d.fns = loadMainFns(d);
  return d;
}

// 窗口源常量
const ROKIT_MAIN = { id: 'window:1', name: 'Rokit' };
const CONTROLS = { id: 'window:2', name: 'Recorder Controls' };
const NOTEPAD = { id: 'window:3', name: 'Notepad' };
const CHROME = { id: 'window:4', name: 'Chrome' };
const RAW = [fakeSrc(ROKIT_MAIN.id, ROKIT_MAIN.name), fakeSrc(CONTROLS.id, CONTROLS.name),
  fakeSrc(NOTEPAD.id, NOTEPAD.name), fakeSrc(CHROME.id, CHROME.name)];

describe('录屏窗口筛选 · 允许选择 Rokit 自身窗口（v1.29）', () => {
  describe('1. 窗口选择列表必须包含 Rokit 自身窗口', () => {
    it('★ 候选列表包含 Rokit 主窗口', () => {
      const d = makeMainDeps(RAW, null);
      const candidates = d.fns.listTargetCaptureSources(RAW);
      const ids = candidates.map(function (s) { return s.id; });
      expect(ids).toContain(ROKIT_MAIN.id);
      expect(ids).toContain(NOTEPAD.id);
      expect(ids).toContain(CHROME.id);
    });

    it('★ 列表里也能看到 Rokit（名称保留原样，不被改写）', () => {
      const d = makeMainDeps(RAW, null);
      const candidates = d.fns.listTargetCaptureSources(RAW);
      const rokit = candidates.find(function (s) { return s.id === ROKIT_MAIN.id; });
      expect(rokit).toBeTruthy();
      expect(rokit.name).toBe('Rokit');
    });

    it('★ 源码层：不再按自有窗口 id 排除，也不再按标题 /rokit/i 过滤', () => {
      const block = extractBlock(MAIN, 'function listTargetCaptureSources(rawSources) {');
      expect(block).not.toMatch(/ownIds/);
      expect(block).not.toMatch(/getAllWindows/);
      expect(block).not.toMatch(/\/rokit\/i/);
      expect(block).not.toMatch(/getMediaSourceId/);
    });
  });

  describe('2. 用户可以选择 Rokit 自身作为录制目标', () => {
    it('★ 选择 Rokit 主窗口 → 返回该源并正常激活', async () => {
      const d = makeMainDeps(RAW, ROKIT_MAIN.id);
      const res = await d.fns.chooseTargetCaptureSource();
      expect(res.ok).toBe(true);
      expect(res.source).toEqual({ id: ROKIT_MAIN.id, name: ROKIT_MAIN.name });
      expect(d.activateCalls).toEqual([ROKIT_MAIN.id]);
    });

    it('★ 选择 Rokit 自身时，激活调用**带上窗口名**（供控制条精确识别）', async () => {
      const d = makeMainDeps(RAW, ROKIT_MAIN.id);
      await d.fns.chooseTargetCaptureSource();
      expect(d.activateArgs[0]).toBeTruthy();
      expect(d.activateArgs[0].sourceName).toBe(ROKIT_MAIN.name);
    });

    it('★ 选择 Rokit 自身 → 不被任何"疑似自有窗口"守卫拦下', async () => {
      const d = makeMainDeps(RAW, ROKIT_MAIN.id);
      const res = await d.fns.chooseTargetCaptureSource();
      expect(res.ok).toBe(true);
      expect(res.error).toBeUndefined();
    });
  });

  describe('3. 其它软件窗口的筛选与录制行为保持不变', () => {
    it('★ 选择其它软件窗口（Notepad）→ 行为与改动前一致', async () => {
      const d = makeMainDeps(RAW, NOTEPAD.id);
      const res = await d.fns.chooseTargetCaptureSource();
      expect(res.ok).toBe(true);
      expect(res.source).toEqual({ id: NOTEPAD.id, name: NOTEPAD.name });
      expect(d.activateCalls).toEqual([NOTEPAD.id]);
    });

    it('★ 其它软件窗口照旧在候选里', async () => {
      const d = makeMainDeps(RAW, null);
      const ids = d.fns.listTargetCaptureSources(RAW).map(function (s) { return s.id; });
      expect(ids).toContain(NOTEPAD.id);
      expect(ids).toContain(CHROME.id);
    });

    it('★ 标题含 Rokit 的**其它软件**窗口不再被误排除', () => {
      const other = fakeSrc('window:5', 'rokit-notes.txt - 记事本');
      const d = makeMainDeps(RAW, null);
      const ids = d.fns.listTargetCaptureSources(RAW.concat([other])).map(function (s) { return s.id; });
      expect(ids).toContain('window:5');
    });
  });

  describe('4. 保留选窗后自动置顶目标窗口的交互', () => {
    it('★ picker 以 { waitForClose:true } 调用（激活发生在 picker 关闭之后）', async () => {
      const d = makeMainDeps(RAW, NOTEPAD.id);
      await d.fns.chooseTargetCaptureSource();
      expect(d.lastPickerOptions).toEqual({ waitForClose: true });
    });

    it('★ 选窗 → 激活的先后顺序保持不变', async () => {
      const order = [];
      const base = makeMainDeps(RAW, NOTEPAD.id);
      base.chooseCaptureSource = function (sources, options) {
        order.push('pick');
        base.lastCandidates = sources;
        return Promise.resolve(sources.find(function (s) { return s.id === NOTEPAD.id; }));
      };
      base.targetWindowActivate.activateTargetWindow = function () { order.push('activate'); return Promise.resolve({ ok: true }); };
      base.fns = loadMainFns(base);
      await base.fns.chooseTargetCaptureSource();
      expect(order).toEqual(['pick', 'activate']);
    });

    it('★ 选 Rokit 自身时同样会激活（置顶 Rokit 窗口）', async () => {
      const d = makeMainDeps(RAW, ROKIT_MAIN.id);
      await d.fns.chooseTargetCaptureSource();
      expect(d.activateCalls).toEqual([ROKIT_MAIN.id]);
    });
  });

  describe('5. 其它必要的无效窗口过滤仍然有效', () => {
    it('★ 录屏控制条窗口仍被排除（悬浮置顶小窗，录进去画面不可用）', () => {
      const d = makeMainDeps(RAW, null);
      const ids = d.fns.listTargetCaptureSources(RAW).map(function (s) { return s.id; });
      expect(ids).not.toContain(CONTROLS.id);
    });

    it('★ 整屏源仍被排除（只录窗口，不录屏幕）', () => {
      const screen = { id: 'screen:0:0', name: 'Entire Screen' };
      const d = makeMainDeps(RAW, null);
      const ids = d.fns.listTargetCaptureSources(RAW.concat([screen])).map(function (s) { return s.id; });
      expect(ids).not.toContain('screen:0:0');
    });

    it('★ 无 id / 空源的条目仍被剔除', () => {
      const d = makeMainDeps(RAW, null);
      const ids = d.fns.listTargetCaptureSources(
        RAW.concat([{ name: 'no id' }, null, { id: '', name: 'empty id' }])
      ).map(function (s) { return s.id; });
      expect(ids.length).toBe(3);   // 只剩 Rokit 主窗口 + Notepad + Chrome（控制条被排除）
      expect(ids.every(function (id) { return !!id; })).toBe(true);
    });

    it('★ 非数组输入不炸，返回空数组', () => {
      const d = makeMainDeps(RAW, null);
      expect(d.fns.listTargetCaptureSources(null)).toEqual([]);
      expect(d.fns.listTargetCaptureSources(undefined)).toEqual([]);
      expect(d.fns.listTargetCaptureSources('not-array')).toEqual([]);
    });

    it('★ 用户取消选择 → cancelled，不激活任何窗口', async () => {
      const d = makeMainDeps(RAW, null);
      const res = await d.fns.chooseTargetCaptureSource();
      expect(res.ok).toBe(false);
      expect(res.error).toBe('cancelled');
      expect(d.activateCalls.length).toBe(0);
    });

    it('★ 目标窗口存活探测保持原样（存在 → alive:true）', async () => {
      const d = makeMainDeps(RAW, null);
      expect(await d.fns.isCaptureSourceAlive(NOTEPAD.id)).toEqual({ ok: true, alive: true });
      expect(await d.fns.isCaptureSourceAlive('window:999:0')).toEqual({ ok: true, alive: false });
    });

    it('★ 激活失败 → 明确错误码 + 中文提示含窗口名，不静默继续', async () => {
      const d = makeMainDeps(RAW, NOTEPAD.id);
      d.activateResult = { ok: false, activated: false, error: 'activate-failed', errorMsg: 'Windows 拒绝了置前台请求' };
      const res = await d.fns.chooseTargetCaptureSource();
      expect(res.ok).toBe(false);
      expect(res.error).toBe('activate-failed');
      expect(res.errorMsg).toMatch(/Notepad/);
      expect(res.errorMsg).toMatch(/录制未开始/);
    });
  });

  describe('6. 激活模块：只拦控制条，不拦 Rokit 主窗口', () => {
    it('★ 控制条标题 → 拦截', () => {
      expect(twa.isRecorderControlsSourceId('window:2:1', { name: 'Recorder Controls' })).toBe(true);
    });

    it('★ Rokit 主窗口标题 → 放行', () => {
      expect(twa.isRecorderControlsSourceId('window:1:1', { name: 'Rokit' })).toBe(false);
    });

    it('★ 其它软件 → 放行', () => {
      expect(twa.isRecorderControlsSourceId('window:3:0', { name: 'Notepad' })).toBe(false);
    });

    it('★ 源层：激活前的守卫用的是 controlsCheck（不再是 ownCheck）', () => {
      const src = fs.readFileSync(path.join(ROOT, 'electron', 'target-window-activate.js'), 'utf8');
      expect(src).toMatch(/const controlsCheck/);
      expect(src).toMatch(/isRecorderControlsSourceId/);
    });

    it('★ 源层：不再出现"目标是 Rokit 自有窗口，已拒绝激活"的文案', () => {
      const src = fs.readFileSync(path.join(ROOT, 'electron', 'target-window-activate.js'), 'utf8');
      expect(src).not.toMatch(/目标是 Rokit 自有窗口/);
      expect(src).toMatch(/目标是录屏控制条窗口/);
    });
  });

  describe('7. renderer 侧：不因本改动而回退到任何默认窗口', () => {
    it('★ 手动录屏链路仍然没有 getDisplayMedia（整屏路径保持禁用）', () => {
      const block = extractBlock(HTML, 'async function __manualOpenCaptureStream(){');
      expect(block).not.toMatch(/getDisplayMedia/);
      expect(block).toMatch(/window\.api\.captureChooseTargetSource/);
    });

    it('★ 拉流用的是选中的 source id（含 Rokit 自身）', () => {
      const block = extractBlock(HTML, 'async function __manualOpenCaptureStream(){');
      expect(block).toMatch(/chromeMediaSourceId:\s*pick\.id/);
    });

    it('★ 「未找到可录制窗口」提示文案不再假设"只有 Rokit 自身窗口"', () => {
      expect(HTML).not.toMatch(/只有 Rokit 自身窗口/);
    });
  });
});
