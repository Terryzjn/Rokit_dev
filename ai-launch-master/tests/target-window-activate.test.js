//
// Rokit · 录屏开始前自动激活目标窗口 —— 定向测试
//
// 覆盖任务书 §4.1 / §4.3：
//   P1~P5  parseWindowHwnd 纯函数（**真跑**，不 mock）
//   A1~A6  activateTargetWindow 激活链路（**假 spawn 执行器**：不真调 PowerShell、不激活任何窗口）
//   W      主进程 / preload / renderer 接线与时序（源码层断言）
//
// **绝不写入活动数据库 .userdata/ai-launch-master.db，不启动真实录屏，
//   不调用平台 API（不 spawn powershell.exe、不调用任何 Win32 API）**。
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const twa = require(path.join(ROOT, 'electron', 'target-window-activate.js'));

const MODULE_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'target-window-activate.js'), 'utf8').replace(/\r\n/g, '\n');
// 去掉注释后的模块代码（注释里会写「不得使用 SetWindowPos / BrowserWindow.focus()」这类说明，
//   源码层断言必须只看**真正的代码**）
const MODULE_CODE = MODULE_SRC
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^[ \t]*\/\/.*$/gm, '')
  .replace(/[ \t]+\/\/[^\n]*/g, '');
const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const AI_DEMO = fs.readFileSync(path.join(ROOT, 'electron', 'ai-demo.js'), 'utf8').replace(/\r\n/g, '\n');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8').replace(/\r\n/g, '\n');
const CONTROLS = fs.readFileSync(path.join(ROOT, 'electron', 'recorder-controls.js'), 'utf8').replace(/\r\n/g, '\n');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');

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

/* ---------- 假 spawn 执行器（永不启动真实进程） ---------- */
function fakeSpawn(behavior) {
  const calls = [];
  const spawn = function (cmd, args, opts) {
    const child = {
      killed: false,
      handlers: {},
      on: function (ev, h) { this.handlers[ev] = h; return this; },
      kill: function () { this.killed = true; return true; }
    };
    const rec = { cmd: cmd, args: args, opts: opts, child: child };
    calls.push(rec);
    if (typeof behavior === 'function') behavior(child, rec);
    return child;
  };
  spawn.calls = calls;
  return spawn;
}
// 延后到「模块已注册完监听器」之后再触发事件
function emitLater(child, ev, arg) {
  setTimeout(function () {
    if (child && child.handlers && typeof child.handlers[ev] === 'function') child.handlers[ev](arg);
  }, 0);
}

const TARGET_ID = 'window:123456:0';

describe('P · parseWindowHwnd（纯函数，真跑）', () => {
  it('P1 window:123456:0 → 123456', () => {
    const h = twa.parseWindowHwnd('window:123456:0');
    expect(h).toBe(123456);
    expect(Number.isInteger(h)).toBe(true);
  });

  it('P2 window:123456:1（当前进程）→ 123456', () => {
    expect(twa.parseWindowHwnd('window:123456:1')).toBe(123456);
  });

  it('P3 screen 类型 → null（不得把屏幕当窗口激活）', () => {
    expect(twa.parseWindowHwnd('screen:0:0')).toBe(null);
    expect(twa.parseWindowHwnd('screen:1:0')).toBe(null);
  });

  it('P4 非法串（空 / abc / window:xyz:0 / window:123 / 多余段 / 非字符串）→ null', () => {
    expect(twa.parseWindowHwnd('')).toBe(null);
    expect(twa.parseWindowHwnd('abc')).toBe(null);
    expect(twa.parseWindowHwnd('window:xyz:0')).toBe(null);
    expect(twa.parseWindowHwnd('window:123')).toBe(null);
    expect(twa.parseWindowHwnd('window:123:0:1')).toBe(null);
    expect(twa.parseWindowHwnd('prefix-window:123:0')).toBe(null);
    expect(twa.parseWindowHwnd(null)).toBe(null);
    expect(twa.parseWindowHwnd(undefined)).toBe(null);
    expect(twa.parseWindowHwnd(123456)).toBe(null);
  });

  it('P5 超大 / 负数 / 非数字 / 非法句柄 → null', () => {
    expect(twa.parseWindowHwnd('window:99999999999999999999:0')).toBe(null);  // 超大数字串
    expect(twa.parseWindowHwnd('window:4294967296:0')).toBe(null);            // > 32 位句柄上限
    expect(twa.parseWindowHwnd('window:-5:0')).toBe(null);                   // 负数
    expect(twa.parseWindowHwnd('window:0:0')).toBe(null);                     // HWND 0 非法
    expect(twa.parseWindowHwnd('window:1.5:0')).toBe(null);                  // 非整数
    expect(twa.parseWindowHwnd('window:1e3:0')).toBe(null);                  // 科学计数法
  });
});

describe('A · activateTargetWindow（假 spawn，不真调 PowerShell / Win32）', () => {
  it('A1 激活成功（退出码 0）→ { ok:true, activated:true }；spawn 参数沿用 oauth.js 风格', async () => {
    const spawn = fakeSpawn(function (child) { emitLater(child, 'close', 0); });
    const res = await twa.activateTargetWindow(TARGET_ID, {
      spawn: spawn, platform: 'win32', isOwnWindowSourceId: function () { return false; }
    });
    expect(res).toEqual({ ok: true, activated: true });

    expect(spawn.calls.length).toBe(1);
    const call = spawn.calls[0];
    expect(call.cmd).toBe('powershell.exe');
    expect(call.args[0]).toBe('-NoProfile');
    expect(call.args[1]).toBe('-NonInteractive');
    expect(call.args[2]).toBe('-Command');
    expect(call.args[3]).toContain('[IntPtr]::new(123456)');
    expect(call.opts.stdio).toEqual(['ignore', 'ignore', 'ignore']);
    expect(call.opts.windowsHide).toBe(true);
  });

  it('A2 激活失败 → { ok:false, activated:false, error:"activate-failed" }，且能区分「句柄失效」与「系统拒绝」', async () => {
    const run = async (code) => {
      const spawn = fakeSpawn(function (child) { emitLater(child, 'close', code); });
      return twa.activateTargetWindow(TARGET_ID, {
        spawn: spawn, platform: 'win32', isOwnWindowSourceId: function () { return false; }
      });
    };

    const invalidHandle = await run(2);   // IsWindow 失败 = 窗口已关闭
    expect(invalidHandle.ok).toBe(false);
    expect(invalidHandle.activated).toBe(false);
    expect(invalidHandle.error).toBe('activate-failed');
    expect(invalidHandle.errorMsg).toMatch(/句柄已失效/);

    const refused = await run(3);        // SetForegroundWindow 后前台窗口不是目标
    expect(refused.ok).toBe(false);
    expect(refused.activated).toBe(false);
    expect(refused.error).toBe('activate-failed');
    expect(refused.errorMsg).toMatch(/Windows 拒绝/);
    // 两种失败必须能被区分
    expect(refused.errorMsg).not.toBe(invalidHandle.errorMsg);

    const scriptFailed = await run(4);
    expect(scriptFailed.error).toBe('activate-failed');
    expect(scriptFailed.errorMsg).toMatch(/脚本执行失败/);

    const unknown = await run(1);
    expect(unknown.error).toBe('activate-failed');
    expect(unknown.errorMsg).toMatch(/退出码 1/);
  });

  it('A3 无效 source id → invalid-source-id，且**不 spawn**', async () => {
    const spawn = fakeSpawn();
    const res = await twa.activateTargetWindow('screen:0:0', { spawn: spawn, platform: 'win32' });
    expect(res.ok).toBe(false);
    expect(res.activated).toBe(false);
    expect(res.error).toBe('invalid-source-id');
    expect(spawn.calls.length).toBe(0);
  });

  it('A4 非 Windows 平台 → unsupported-platform，且**不 spawn**', async () => {
    const spawn = fakeSpawn();
    const darwin = await twa.activateTargetWindow(TARGET_ID, { spawn: spawn, platform: 'darwin' });
    expect(darwin.ok).toBe(false);
    expect(darwin.error).toBe('unsupported-platform');
    expect(spawn.calls.length).toBe(0);

    const linux = await twa.activateTargetWindow(TARGET_ID, { spawn: spawn, platform: 'linux' });
    expect(linux.error).toBe('unsupported-platform');
    expect(spawn.calls.length).toBe(0);
  });

  it('A5 spawn 报错 / 抛异常 / 无 child / 超时 → 明确失败，绝不抛未捕获异常', async () => {
    // 1) 子进程 error 事件
    const errSpawn = fakeSpawn(function (child) { emitLater(child, 'error', new Error('ENOENT')); });
    const r1 = await twa.activateTargetWindow(TARGET_ID, {
      spawn: errSpawn, platform: 'win32', isOwnWindowSourceId: function () { return false; }
    });
    expect(r1.ok).toBe(false);
    expect(r1.error).toBe('activate-failed');
    expect(r1.errorMsg).toMatch(/PowerShell 执行出错/);

    // 2) spawn 同步抛异常
    const throwSpawn = fakeSpawn(function () { throw new Error('spawn EACCES'); });
    const r2 = await twa.activateTargetWindow(TARGET_ID, {
      spawn: throwSpawn, platform: 'win32', isOwnWindowSourceId: function () { return false; }
    });
    expect(r2.ok).toBe(false);
    expect(r2.error).toBe('activate-failed');
    expect(r2.errorMsg).toMatch(/调用 PowerShell 失败/);

    // 3) spawn 返回的不是子进程对象
    const badSpawn = function () { return {}; };
    const r3 = await twa.activateTargetWindow(TARGET_ID, {
      spawn: badSpawn, platform: 'win32', isOwnWindowSourceId: function () { return false; }
    });
    expect(r3.ok).toBe(false);
    expect(r3.error).toBe('activate-failed');

    // 4) 永不返回 → 超时兜底 kill 子进程并明确失败（promise 必须 resolve，不 reject）
    const hangSpawn = fakeSpawn(function () { /* 永不触发 close / error */ });
    const p = twa.activateTargetWindow(TARGET_ID, {
      spawn: hangSpawn, platform: 'win32', timeoutMs: 20, isOwnWindowSourceId: function () { return false; }
    });
    await expect(p).resolves.toBeDefined();
    const r4 = await p;
    expect(r4.ok).toBe(false);
    expect(r4.activated).toBe(false);
    expect(r4.error).toBe('activate-failed');
    expect(r4.errorMsg).toMatch(/超时/);
    expect(hangSpawn.calls[0].child.killed).toBe(true);
  });

  it('A6 生成的 PowerShell 脚本：**没有**置顶语义、**没有**改几何的 SetWindowPos', () => {
    const script = twa.buildActivateScript(123456);

    // 必须有的部分（任务书 §3.1）
    expect(script).toMatch(/Add-Type -TypeDefinition \$src/);
    expect(script).toMatch(/IsWindow/);
    expect(script).toMatch(/IsIconic/);
    expect(script).toMatch(/ShowWindow\(\$hwnd, 9\)/);          // 仅最小化时 SW_RESTORE
    expect(script).toMatch(/BringWindowToTop/);
    expect(script).toMatch(/SetForegroundWindow/);
    expect(script).toMatch(/GetForegroundWindow/);              // 激活后复核
    expect(script).toMatch(/\$hwnd = \[IntPtr\]::new\(123456\)/);
    expect(script).toMatch(/try \{/);
    expect(script).toMatch(/\} catch \{/);

    // 严禁出现的部分（F-2 / F-3）
    expect(script).not.toMatch(/SetWindowPos/);                 // 不得改几何
    expect(script).not.toMatch(/MoveWindow/);
    expect(script).not.toMatch(/SetWindowPlacement/);
    expect(script).not.toMatch(/SetAlwaysOnTop/);
    expect(script).not.toMatch(/TOPMOST/i);                     // WS_EX_TOPMOST / HWND_TOPMOST / SWP_TOPMOST
    expect(script).not.toMatch(/SWP_/);

    // 模块**代码**层：不得出现置顶 / 改几何 / Electron 焦点调用（注释里的说明不算）
    expect(MODULE_CODE).not.toMatch(/setAlwaysOnTop/);
    expect(MODULE_CODE).not.toMatch(/WS_EX_TOPMOST/);
    expect(MODULE_CODE).not.toMatch(/\.moveTop\(/);
    expect(MODULE_CODE).not.toMatch(/\.focus\(/);
    expect(MODULE_CODE).not.toMatch(/SetWindowPos/);
    expect(MODULE_CODE).not.toMatch(/MoveWindow/);
    expect(MODULE_CODE).not.toMatch(/SetWindowPlacement/);
  });

  it('F-4 目标是**录屏控制条**窗口 → 拒绝激活，且**不 spawn**', async () => {
    const spawn = fakeSpawn();
    const res = await twa.activateTargetWindow('window:1:1', {
      spawn: spawn, platform: 'win32', isRecorderControlsSourceId: function () { return true; }
    });
    expect(res.ok).toBe(false);
    expect(res.activated).toBe(false);
    expect(res.error).toBe('activate-failed');
    expect(res.errorMsg).toMatch(/录屏控制条/);
    expect(spawn.calls.length).toBe(0);
  });

  it('★ v1.29：目标是 Rokit **主窗口**（非控制条）→ 允许激活（用户可以录 Rokit 自身）', async () => {
    const spawn = fakeSpawn(function (child) { emitLater(child, 'close', 0); });
    const res = await twa.activateTargetWindow('window:1:1', {
      spawn: spawn, platform: 'win32', isRecorderControlsSourceId: function () { return false; }
    });
    expect(res.ok).toBe(true);
    expect(res.activated).toBe(true);
    expect(spawn.calls.length).toBe(1);
  });

  it('★ v1.29：控制条判定按**标题**精确匹配（标题唯一且稳定）', async () => {
    // 标题命中 ⇒ 拦截
    expect(twa.isRecorderControlsSourceId('window:9:1', { name: 'Recorder Controls' })).toBe(true);
    // Rokit 主窗口标题 ⇒ 不拦截
    expect(twa.isRecorderControlsSourceId('window:1:1', { name: 'Rokit' })).toBe(false);
    // 其它软件的窗口（哪怕标题里含 Rokit）⇒ 不拦截
    expect(twa.isRecorderControlsSourceId('window:5:0', { name: 'rokit-notes.txt - 记事本' })).toBe(false);
    // 空标题 ⇒ 不拦截
    expect(twa.isRecorderControlsSourceId('window:5:0', { name: '' })).toBe(false);
  });

  it('★ v1.29：自有窗口数量 > 1 时**不**按 source id 拦截（避免误拦 Rokit 主窗口）', () => {
    // 自有窗口集合里既有控制条也有主窗口 ⇒ 无法仅凭 id 区分 ⇒ 放行
    const many = twa.isRecorderControlsSourceId('window:1:1', {
      listOwnWindowSourceIds: function () { return ['window:1:1', 'window:2:1']; }
    });
    expect(many).toBe(false);
    // 只有控制条一个自有窗口时，按 id 精确拦截
    const only = twa.isRecorderControlsSourceId('window:2:1', {
      listOwnWindowSourceIds: function () { return ['window:2:1']; }
    });
    expect(only).toBe(true);
  });

  it('F-4 自有窗口校验必须比对**完整 source id 字符串**（不能只比 XX 数字）', () => {
    expect(MODULE_CODE).toMatch(/getMediaSourceId/);
    expect(MODULE_CODE).toMatch(/listOwnWindowSourceIds\(\)\.indexOf\(id\) >= 0/);
    // 句柄解析与控制条判定是两个独立步骤
    expect(MODULE_CODE).toMatch(/const controlsCheck/);
  });
});

describe('W · 主进程 / preload / renderer 接线与时序（源码层）', () => {
  const CHOOSE_BLOCK = extractBlock(MAIN, 'async function chooseTargetCaptureSource() {');
  const PICKER_BLOCK = extractBlock(MAIN, 'function chooseCaptureSource(sources, options) {');
  const START_BLOCK = extractBlock(HTML, 'window.__manualStart = async function(){');
  const STREAM_BLOCK = extractBlock(HTML, 'async function __manualOpenCaptureStream(){');

  it('W1 main.js 引入模块，且激活发生在「picker 完全关闭之后」', () => {
    expect(MAIN).toMatch(/require\('\.\/target-window-activate'\)/);
    const iPick = CHOOSE_BLOCK.indexOf('chooseCaptureSource(candidates, { waitForClose: true })');
    const iActivate = CHOOSE_BLOCK.indexOf('targetWindowActivate.activateTargetWindow(pickedId');
    expect(iPick).toBeGreaterThan(-1);
    expect(iActivate).toBeGreaterThan(-1);
    expect(iPick).toBeLessThan(iActivate);          // 先选窗（picker 已关闭），后激活
    // waitForClose：先 close，等 closed 事件再 resolve
    expect(PICKER_BLOCK).toMatch(/const waitForClose = !!\(options && options\.waitForClose\)/);
    expect(PICKER_BLOCK).toMatch(/picker\.on\('closed'/);
    expect(PICKER_BLOCK).toMatch(/resolvePending/);
    // 共用函数默认语义不变（AI demo 路径不受影响）
    expect(PICKER_BLOCK).toMatch(/if \(!waitForClose\) \{/);
  });

  it('W2 激活前校验目标在候选内（picked 必须来自候选列表）', () => {
    const iGuard = CHOOSE_BLOCK.indexOf('candidates.some(');
    const iActivate = CHOOSE_BLOCK.indexOf('targetWindowActivate.activateTargetWindow(pickedId');
    expect(iGuard).toBeGreaterThan(-1);
    expect(iGuard).toBeLessThan(iActivate);
    expect(CHOOSE_BLOCK).toMatch(/error: 'activate-failed'/);
  });

  it('W3 激活失败不得静默继续：main.js 返回明确错误码，renderer 明确提示且不拉流', () => {
    expect(CHOOSE_BLOCK).toMatch(/if \(!activate \|\| !activate\.ok\)/);
    expect(STREAM_BLOCK).toMatch(/activate-failed/);
    expect(STREAM_BLOCK).toMatch(/invalid-source-id/);
    expect(STREAM_BLOCK).toMatch(/unsupported-platform/);
    expect(STREAM_BLOCK).toMatch(/录制未开始/);
  });

  it('W4 手动录屏链路仍然**没有** getDisplayMedia', () => {
    expect(STREAM_BLOCK).not.toMatch(/getDisplayMedia/);
    expect(START_BLOCK).not.toMatch(/getDisplayMedia/);
    expect(CHOOSE_BLOCK).not.toMatch(/getDisplayMedia/);
  });

  it('W5 录屏编码 / 保存 / 视频处理通道未改动', () => {
    // 保存 / 导出仍走既有 IPC
    expect(HTML).toMatch(/window\.api\.demoSaveRecording/);
    expect(HTML).toMatch(/window\.api\.demoExportMp4/);
    expect(AI_DEMO).toMatch(/ipcMain\.handle\('demo:save-recording'/);
    expect(AI_DEMO).toMatch(/ipcMain\.handle\('demo:export-mp4'/);
    // mime 协商逻辑仍在
    expect(HTML).toMatch(/MediaRecorder\.isTypeSupported/);
    // 本任务没有新增任何第三方依赖
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const deps = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {});
    expect(Object.keys(deps)).not.toContain('ffi');
    expect(Object.keys(deps)).not.toContain('koffi');
    expect(Object.keys(deps)).not.toContain('node-ffi');
  });

  it('W6 控制条在「选窗 + 激活成功之后」显示，且显式不抢焦点', () => {
    const iStream = START_BLOCK.indexOf('await __manualOpenCaptureStream()');
    const iShow = START_BLOCK.indexOf('__manualShowControls({ focus:false })');
    const iRecorder = START_BLOCK.indexOf('__manualStartRecorder(');
    expect(iStream).toBeGreaterThan(-1);
    expect(iShow).toBeGreaterThan(-1);
    expect(iRecorder).toBeGreaterThan(-1);
    expect(iStream).toBeLessThan(iShow);
    expect(iShow).toBeLessThan(iRecorder);

    expect(PRELOAD).toMatch(/recorderControlsShow: \(payload\) => ipcRenderer\.invoke\('recorder-controls:show', payload \|\| \{\}\)/);
    expect(CONTROLS).toMatch(/const focus = !\(opts && opts\.focus === false\)/);   // 默认仍抢焦点（既有行为）
    expect(CONTROLS).toMatch(/showInactive\(\)/);                                    // focus:false 时不抢焦点
  });
});
