'use strict';

// Rokit · 目标窗口激活（手动录屏开始前，把用户选定的目标软件窗口切到前台）
//
// 背景（任务书 §1.2）：
//   · 目标窗口是**外部程序**（记事本 / Edge / 浏览器…），不是 Electron 的 BrowserWindow，
//     `BrowserWindow.focus()` / `moveTop()` 对它**无效** ⇒ 必须走 Win32。
//   · Electron 官方 desktop-capturer-source 文档：source id 形如 `window:XX:YY`，
//     **XX 就是原生窗口句柄（HWND）**；YY=1 当前进程，0 其它进程。
//   · 本项目已有同款实现 `electron/oauth.js` 的 `focusNewestBrowserWindow()`
//     （PowerShell + Add-Type + user32.dll）⇒ 沿用同一技术路线，**不引入 ffi / koffi 等新依赖**。
//
// 硬性约束（任务书 §3.4）：
//   · **不**给目标窗口设置任何置顶属性（前台激活 ≠ 永久置顶）
//   · **不**改目标窗口尺寸 / 位置（不使用 SetWindowPos）
//   · **不**激活**录屏控制条**窗口（悬浮置顶小窗，激活它会挡住被录内容）
//     ★ v1.29：不再拒绝 Rokit 自身的其它窗口 —— 用户可以选择 Rokit 自身作为录制目标
//   · 激活失败**不**静默继续（返回明确错误，由调用方拒绝开始录制）

const RE_SOURCE_ID = /^window:(\d+):(\d+)$/;
const HWND_MAX = 0xFFFFFFFF;          // Win32 句柄上限（32 位）
const DEFAULT_TIMEOUT_MS = 5000;      // PowerShell 兜底超时

// 纯函数：从 `window:XX:YY` 解析出 HWND；解析不了 / 不是窗口 / 句柄非法 → null
function parseWindowHwnd(sourceId) {
  if (typeof sourceId !== 'string') return null;
  const m = RE_SOURCE_ID.exec(sourceId.trim());
  if (!m) return null;                       // 含 screen: / 非法串 / 缺段 → null
  const digits = m[1];
  if (digits.length > 10) return null;       // 超大数字串（超出 32 位句柄范围）
  const hwnd = Number(digits);
  if (!Number.isSafeInteger(hwnd)) return null;
  if (hwnd <= 0 || hwnd > HWND_MAX) return null;   // 0 / 负数 / 越界 → 非法句柄
  return hwnd;
}

// 列出 Rokit 自有窗口的 media source id（完整字符串，如 `window:123:1`）。
// 注意：Electron 自有窗口的 source id 里的 XX 是 **Electron 内部 id**，**不是** Win32 HWND
//   ⇒ 绝不能拿它当 HWND 用（见 parseWindowHwnd）。
function listOwnWindowSourceIds() {
  try {
    const electron = require('electron');
    const wins = (electron && electron.BrowserWindow && typeof electron.BrowserWindow.getAllWindows === 'function')
      ? (electron.BrowserWindow.getAllWindows() || [])
      : [];
    const ids = [];
    for (let i = 0; i < wins.length; i++) {
      const w = wins[i];
      if (!w) continue;
      try { if (typeof w.isDestroyed === 'function' && w.isDestroyed()) continue; } catch (_e) {}
      try {
        const id = (typeof w.getMediaSourceId === 'function') ? (w.getMediaSourceId() || '') : '';
        if (id) ids.push(String(id));
      } catch (_e) {}
    }
    return ids;
  } catch (_e) {
    return [];
  }
}

// 判断某个 source id 是不是 Rokit 自有窗口（比对**完整 source id 字符串**，
//   不能只比 XX —— 自有窗口的 XX 是 Electron 内部 id，不是 Win32 HWND）。
// ★ v1.29：这个函数**不再**用于"拦截激活"（用户可以录 Rokit 自身），
//   仅作为「哪些是自有窗口」的判定工具保留。
function isOwnWindowSourceId(sourceId) {
  const id = String(sourceId || '');
  if (!id) return false;
  return listOwnWindowSourceIds().indexOf(id) >= 0;
}

// 录屏控制条窗口的标题（见 electron/recorder-controls.js 的 CONTROLS_TITLE）。
// 控制条是悬浮置顶小窗 ⇒ 绝不能被激活成录制目标（会挡住被录内容 / 把自己录进画面）。
const RECORDER_CONTROLS_TITLE = 'Recorder Controls';

// F-4 保护（v1.29 调整）：目标是不是**录屏控制条**窗口。
//   ★ v1.29 之前这里排除的是「所有 Rokit 自有窗口」；现改为只排除控制条 ——
//     用户现在**可以**选择 Rokit 自身窗口作为录制目标（录 Rokit 的软件界面）。
//   判定方式：先按**标题**精确匹配控制条标题（该标题唯一且稳定）；
//   再按**完整 source id 字符串**兜底比对（不能只比 XX —— 自有窗口的 XX 是 Electron 内部 id，不是 Win32 HWND）。
function isRecorderControlsSourceId(sourceId, opts) {
  const o = opts || {};
  const id = String(sourceId || '');
  if (!id) return false;
  // 1) 标题精确匹配控制条
  try {
    const name = String(o.name || '');
    if (name && name === RECORDER_CONTROLS_TITLE) return true;
  } catch (_e) {}
  // 2) source id 兜底：控制条是自有 BrowserWindow，其 media source id 也在自有窗口集合里
  const ownIds = (typeof o.listOwnWindowSourceIds === 'function') ? o.listOwnWindowSourceIds() : listOwnWindowSourceIds();
  if (!ownIds || !ownIds.length) return false;
  // 自有窗口集合里不止控制条 ⇒ 无法仅凭 id 区分 ⇒ 不拦截（宁可放行，也不能误拦 Rokit 主窗口）
  if (ownIds.length > 1) return false;
  return ownIds.indexOf(id) >= 0;
}

// 生成 Win32 激活脚本（PowerShell）。
//   · 变量 + `Add-Type -TypeDefinition`（不用 oauth.js 那种 `Add-Type @"..."@` 直接内联写法）
//   · 仅当窗口处于最小化（IsIconic）时才 ShowWindow(SW_RESTORE=9)，否则跳过
//   · BringWindowToTop + SetForegroundWindow，再用 GetForegroundWindow() 复核
//   · 退出码：0 成功 / 2 句柄无效（窗口已关闭）/ 3 Windows 拒绝置前台 / 4 脚本内部失败
//   · **没有** SetWindowPos（不改几何）、**没有**任何置顶属性语义
function buildActivateScript(hwnd) {
  const n = Number(hwnd);
  const lines = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$src = @'",
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class RokitTargetWin32 {',
    '  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
    '  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '}',
    "'@",
    '$hwnd = [IntPtr]::new(' + n + ')',
    'try {',
    '  Add-Type -TypeDefinition $src -ErrorAction SilentlyContinue',
    '  if (-not [RokitTargetWin32]::IsWindow($hwnd)) { exit 2 }',
    '  if ([RokitTargetWin32]::IsIconic($hwnd)) { [RokitTargetWin32]::ShowWindow($hwnd, 9) | Out-Null }',
    '  [RokitTargetWin32]::BringWindowToTop($hwnd) | Out-Null',
    '  [RokitTargetWin32]::SetForegroundWindow($hwnd) | Out-Null',
    '  $fg = [RokitTargetWin32]::GetForegroundWindow()',
    '  if ($fg -ne [IntPtr]::Zero -and $fg.ToInt64() -eq $hwnd.ToInt64()) { exit 0 }',
    '  exit 3',
    '} catch {',
    '  exit 4',
    '}'
  ];
  return lines.join('\n');
}

// PowerShell 退出码 → 明确结果（必须能区分「句柄失效」与「系统拒绝置前台」）
function mapExitCode(code) {
  if (code === 0) return { ok: true, activated: true };
  if (code === 2) {
    return { ok: false, activated: false, error: 'activate-failed', errorMsg: '目标窗口句柄已失效（窗口可能已关闭）' };
  }
  if (code === 3) {
    return { ok: false, activated: false, error: 'activate-failed', errorMsg: 'Windows 拒绝了置前台请求' };
  }
  if (code === 4) {
    return { ok: false, activated: false, error: 'activate-failed', errorMsg: 'Win32 脚本执行失败' };
  }
  return { ok: false, activated: false, error: 'activate-failed', errorMsg: 'Win32 激活失败（退出码 ' + String(code) + '）' };
}

// 激活目标窗口。**永不 reject**：任何失败都 resolve 成明确的 { ok:false, ... }。
//   deps（可选，仅测试注入用）：{ spawn, platform, timeoutMs, isOwnWindowSourceId }
function activateTargetWindow(sourceId, deps) {
  const d = deps || {};
  return new Promise(function (resolve) {
    let settled = false;
    let timer = null;
    const done = function (res) {
      if (settled) return;
      settled = true;
      if (timer) { try { clearTimeout(timer); } catch (_e) {} timer = null; }
      resolve(res);
    };
    try {
      // 1) 源 id 必须能解析出窗口句柄
      const hwnd = parseWindowHwnd(sourceId);
      if (hwnd === null) {
        return done({ ok: false, activated: false, error: 'invalid-source-id', errorMsg: '源 id 无法解析出窗口句柄' });
      }
      // 2) 平台分支（非 Windows 明确报错，不崩）
      const platform = d.platform || process.platform;
      if (platform !== 'win32') {
        return done({ ok: false, activated: false, error: 'unsupported-platform', errorMsg: '当前系统不支持自动切换窗口' });
      }
      // 3) F-4：拒绝激活**录屏控制条**窗口
      //    ★ v1.29：不再拒绝 Rokit 自身的其它窗口（用户可以录 Rokit 自身界面）
      const controlsCheck = (typeof d.isRecorderControlsSourceId === 'function')
        ? d.isRecorderControlsSourceId
        : (typeof d.isOwnWindowSourceId === 'function' ? d.isOwnWindowSourceId : isRecorderControlsSourceId);
      let isControls = false;
      try { isControls = !!controlsCheck(String(sourceId), { name: d.sourceName }); } catch (_e) { isControls = false; }
      if (isControls) {
        return done({ ok: false, activated: false, error: 'activate-failed', errorMsg: '目标是录屏控制条窗口，已拒绝激活' });
      }
      // 4) PowerShell + Win32（沿用 oauth.js 的 spawn 风格）
      const spawnFn = d.spawn || require('child_process').spawn;
      const timeoutMs = (typeof d.timeoutMs === 'number' && d.timeoutMs > 0) ? d.timeoutMs : DEFAULT_TIMEOUT_MS;
      const script = buildActivateScript(hwnd);
      let child = null;
      try {
        child = spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
          stdio: ['ignore', 'ignore', 'ignore'],
          windowsHide: true
        });
      } catch (spawnErr) {
        return done({
          ok: false, activated: false, error: 'activate-failed',
          errorMsg: '调用 PowerShell 失败：' + String((spawnErr && spawnErr.message) || spawnErr)
        });
      }
      if (!child || typeof child.on !== 'function') {
        return done({ ok: false, activated: false, error: 'activate-failed', errorMsg: 'PowerShell 进程不可用' });
      }
      // 5) 超时兜底：kill 子进程并明确失败
      timer = setTimeout(function () {
        try { if (typeof child.kill === 'function') child.kill(); } catch (_e) {}
        done({ ok: false, activated: false, error: 'activate-failed', errorMsg: '激活目标窗口超时（' + timeoutMs + 'ms）' });
      }, timeoutMs);
      child.on('error', function (err) {
        done({
          ok: false, activated: false, error: 'activate-failed',
          errorMsg: 'PowerShell 执行出错：' + String((err && err.message) || err)
        });
      });
      child.on('close', function (code) {
        done(mapExitCode(code));
      });
    } catch (e) {
      done({
        ok: false, activated: false, error: 'activate-failed',
        errorMsg: '激活目标窗口异常：' + String((e && e.message) || e)
      });
    }
  });
}

module.exports = {
  activateTargetWindow: activateTargetWindow,
  parseWindowHwnd: parseWindowHwnd,
  buildActivateScript: buildActivateScript,
  // ★ v1.29：isOwnWindowSourceId 保留给「哪些是自有窗口」的判定用途；
  //   激活前的**拦截**判据改为 isRecorderControlsSourceId（只拦控制条）。
  isOwnWindowSourceId: isOwnWindowSourceId,
  isRecorderControlsSourceId: isRecorderControlsSourceId,
  listOwnWindowSourceIds: listOwnWindowSourceIds,
  mapExitCode: mapExitCode,
  RECORDER_CONTROLS_TITLE: RECORDER_CONTROLS_TITLE,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS
};
