# 实施报告 · ROKIT-TARGET-APPLICATION-RECORDING-002

> 执行方：M4 程序员　　派发方：M3 协调员
> 任务：录屏开始前自动激活用户选定的目标软件窗口
> 前序：`ROKIT-TARGET-APPLICATION-RECORDING-001`（T-0，已通过 M3 验收）
> 日期：2026-12-17

---

## 1. 概述

手动录屏在用户选定目标窗口后，**自动把该外部软件窗口切到前台**，用户不再需要手动再点一次目标软件。

实现要点：

1. **新增独立模块** `electron/target-window-activate.js`：从 Electron source id（`window:XX:YY`）解析出 Win32 HWND，用 **PowerShell + `Add-Type` + `user32.dll`**（与 `electron/oauth.js` 的 `focusNewestBrowserWindow()` 同一技术路线，**未引入任何新第三方依赖**）把窗口激活到前台，并**读回 `GetForegroundWindow()` 复核**；失败一律返回明确结果，**永不 reject、永不静默**。
2. **主进程接线**：`chooseTargetCaptureSource()` 在拿到 `picked` 之后、返回之前插入激活步骤；并让 picker **完全关闭后**再继续（`chooseCaptureSource(candidates, { waitForClose: true })`）。
3. **renderer**：`__manualStart()` 把控制条显示**移到选窗 + 激活成功之后**，且显式 `{ focus:false }`（控制条 `showInactive()`，不抢目标窗口焦点）；激活失败 / 标识无效 / 平台不支持 → 明确中文提示，**不拉流、不开始录制**。
4. **未触碰**：录屏编码 / 保存 / 视频处理（`demoSaveRecording` / `demoExportMp4` / mime 协商）、`getDisplayMedia` 路径、T-0 候选过滤语义 `listTargetCaptureSources`、目录结构。

**红线自检**：F-1 未用 `BrowserWindow.focus()`/`moveTop()` 激活外部窗口（走 Win32）；F-2 脚本与代码中无任何置顶语义（无 `SetAlwaysOnTop` / `TOPMOST`）；F-3 无 `SetWindowPos` / `MoveWindow` / `SetWindowPlacement`（不改几何）；F-4 激活前双重校验目标不是 Rokit 自有窗口；F-5 激活失败不静默继续；F-6/F-7 未改编码保存与候选过滤；F-8 未执行任何 Git 写操作。

---

## 2. 改动文件清单

### 2.1 本任务实际改动

| 文件 | 类型 | 改动 |
|---|---|---|
| `ai-launch-master/electron/target-window-activate.js` | **新增** | 激活模块：`parseWindowHwnd` / `activateTargetWindow` / `buildActivateScript` / `isOwnWindowSourceId` / `listOwnWindowSourceIds` / `mapExitCode` |
| `ai-launch-master/electron/main.js` | 修改 | 引入模块；`chooseCaptureSource(sources, options)` 增加**可选** `waitForClose`；`chooseTargetCaptureSource()` 增加「picked 属于候选」校验 + 激活步骤 + 明确错误码 |
| `ai-launch-master/index.html` | 修改 | `__manualShowControls(opts)`；`__manualStart()` 控制条显示移到选窗+激活成功之后（`{ focus:false }`）；`__manualOpenCaptureStream()` 新增 `activate-failed` / `invalid-source-id` / `unsupported-platform` 明确提示 |
| `ai-launch-master/electron/preload.js` | 修改 | `recorderControlsShow(payload)` 透传 `{ focus }`（默认行为不变） |
| `ai-launch-master/electron/recorder-controls.js` | 修改 | `createControlsWindow(mainWindow, opts)` / `showControls(mainWindow, opts)` / IPC `recorder-controls:show` 支持 `focus:false` → `showInactive()`；**默认仍 `show()` + `focus()`（既有行为不变）** |
| `ai-launch-master/tests/target-window-activate.test.js` | **新增** | 19 条：P1~P5、A1~A6、F-4×2、W1~W6 |
| `ai-launch-master/tests/target-app-recording.test.js` | 修改 | 15 → **23** 条（新增 T-1~T-5、N8、N8b、N9）；既有 15 条全部保留 |
| `ai-launch-master/tests/manual-recorder.test.js` | 修改 | **仅** 1 行 `extractBlock` 头同步为 `function __manualShowControls(opts){`（生产函数签名加参数所致）；条数仍 36，断言未动 |

### 2.2 `git status --short`（原始输出）

```
 M ai-launch-master/electron/main.js
 M ai-launch-master/electron/preload.js
 M ai-launch-master/electron/recorder-controls.html
 M ai-launch-master/electron/recorder-controls.js
 M ai-launch-master/electron/store.js
 M ai-launch-master/electron/video-cache-cleanup.js
 M ai-launch-master/electron/video-source.js
 M ai-launch-master/index.html
 M ai-launch-master/tests/caption-save-final.test.js
 M ai-launch-master/tests/manual-recorder.test.js
 M ai-launch-master/tests/video-cache-cleanup.test.js
?? $null
?? --/
?? .agents/
?? .bs3-tmp/
?? .claude/
?? .trae-html-share-packages/
?? .vite/
?? .workbuddy-ai/
?? AGENTS.md
?? Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md
?? Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md.bak-20260717-recon
?? Reports/ROKIT-CLAUDE-PERMISSION-ENV-AUDIT-001.md
?? Reports/ROKIT-CLAUDE-PERMISSION-ON-IMPLEMENTATION-001.md
?? Reports/ROKIT-CLEANUP-DEV-HANDOVER-REPORT-001.md
?? Reports/ROKIT-CLEANUP-M3-CHECKPOINT-001.md
?? Reports/ROKIT-CLEANUP-M4-1-TASKBOOK-002.md
?? Reports/ROKIT-CLEANUP-M4-4-TASKBOOK-001.md
?? Reports/ROKIT-CLEANUP-MINIMAX-HANDOFF-BASELINE-001.md
?? Reports/ROKIT-CLEANUP-PROGRESS-AUDIT-001.md
?? Reports/ROKIT-CLEANUP-S3-C2-BOOT-ABORT-IMPLEMENTATION-003.md
?? Reports/ROKIT-CLEANUP-S3-C2-BOOT-GUARD-IMPLEMENTATION-002.md
?? Reports/ROKIT-CLEANUP-S3-C2-JSON-KILL-RECOVERY-IMPLEMENTATION-001.md
?? Reports/ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-AUTH-001.md
?? Reports/ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md
?? Reports/ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-002.md
?? Reports/ROKIT-CLEANUP-S3-GAP-A-ROOT-CAUSE-ANALYSIS-READONLY-001.md
?? Reports/ROKIT-CLEANUP-S3-IMPLEMENTATION-002.md
?? Reports/ROKIT-CLEANUP-S3-O1-ROOT-CAUSE-ANALYSIS-READONLY-001.md
?? Reports/ROKIT-CLEANUP-S3-O2-ROOT-CAUSE-ANALYSIS-READONLY-001.md
?? Reports/ROKIT-CLEANUP-S3-O3-ROOT-CAUSE-ANALYSIS-READONLY-001.md
?? Reports/ROKIT-CLEANUP-S3-P0-2-IMPLEMENTATION-001.md
?? Reports/ROKIT-CLEANUP-S3-P0-2-POSTIMPLEMENTATION-INDEPENDENT-REVIEW-001.md
?? Reports/ROKIT-CLEANUP-S3-P1-1-IMPLEMENTATION-001.md
?? Reports/ROKIT-CLEANUP-S3-P1-1-POSTIMPLEMENTATION-INDEPENDENT-REVIEW-002.md
?? Reports/ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001.md
?? Reports/ROKIT-CLEANUP-S3-P1-2-DESIGN-REVISION-001.md
?? Reports/ROKIT-CLEANUP-S3-P1-2-DESIGN-REVISION-002.md
?? Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-FINAL-REPORT-001.md
?? Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-M4-IMPLEMENTATION-001.md
?? Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-M4-TASKBOOK-001.md
?? Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-M3-RESUME-PLAN-001.md
?? Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-IMPLEMENTATION-001.md
?? Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-M3-ACCEPTANCE-001.md
?? Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-TASKBOOK-001.md
?? Reports/ROKIT-TARGET-APPLICATION-RECORDING-002-TASKBOOK-001.md
?? Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-FINAL-REPORT-001.md
?? Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-M4-IMPLEMENTATION-001.md
?? Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-M4-TASKBOOK-001-R2.md
?? Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-M4-TASKBOOK-001.md
?? __pycache__/
?? _check.txt
?? _fix.ps1
?? _fix1.ps1
?? _fix_utf16.py
?? _fsck_out.txt
?? _fsck_scan.py
?? _fsck_scan2.py
?? _head_main_fixed.js
?? _head_pubs_test.js
?? _head_store.js
?? _head_store_patch_test.js
?? _head_store_test.js
?? _my_store_backup.js
?? _test.txt
?? ai-launch-master/.electron-cache/
?? ai-launch-master/baseline-phase1.json
?? ai-launch-master/electron/_fallback_videos/
?? ai-launch-master/electron/manual-video-cleanup.js
?? ai-launch-master/electron/target-window-activate.js
?? ai-launch-master/full-phase2.json
?? ai-launch-master/scripts/vm-error.txt
?? ai-launch-master/tests/_verify_add_caption_and_right_edge.js
?? ai-launch-master/tests/_verify_caption_layout.js
?? ai-launch-master/tests/_verify_caption_markers.js
?? ai-launch-master/tests/_verify_caption_overlap.js
?? ai-launch-master/tests/_verify_contextmenu_bug.js
?? ai-launch-master/tests/_verify_drag_data_proof.js
?? ai-launch-master/tests/_verify_drag_duration.js
?? ai-launch-master/tests/_verify_drag_right_edge.js
?? ai-launch-master/tests/_verify_frozen_playback_anchor.js
?? ai-launch-master/tests/_verify_frozen_visibility_and_duration.js
?? ai-launch-master/tests/_verify_inner_width_fix.js
?? ai-launch-master/tests/_verify_paired_frozen.js
?? ai-launch-master/tests/_verify_paired_frozen_render.js
?? ai-launch-master/tests/_verify_playback_state_sync.js
?? ai-launch-master/tests/_verify_playhead_and_timeline.js
?? ai-launch-master/tests/_verify_real_dom_drag.js
?? ai-launch-master/tests/_verify_work_save.js
?? ai-launch-master/tests/manual-video-cleanup.test.js
?? ai-launch-master/tests/target-app-recording.test.js
?? ai-launch-master/tests/target-window-activate.test.js
?? console.log(l.slice(0
?? handoff/
?? l.startsWith('-')
?? "rokit-\345\206\273\347\273\223\345\210\207\347\202\271\344\273\243\347\240\201\346\217\224\345\217\226-20261107.txt"
?? tts-server-help.txt
?? wip/
```

> 说明：上表中 `M ai-launch-master/electron/{main,preload,recorder-controls}.js`、`M ai-launch-master/index.html`、`M .../tests/manual-recorder.test.js` 含有 T-0 及**其它会话**在本任务开始前就存在的改动；`??` 列表绝大多数是历史遗留未跟踪文件。本任务**新增**的未跟踪文件是 `ai-launch-master/electron/target-window-activate.js` 与 `ai-launch-master/tests/target-window-activate.test.js`（`tests/target-app-recording.test.js` 为 T-0 新增、本任务修改）。

### 2.3 `git diff --stat`（原始输出）

```
 ai-launch-master/electron/main.js                  |  285 +++-
 ai-launch-master/electron/preload.js               |   17 +-
 ai-launch-master/electron/recorder-controls.html   |    2 +-
 ai-launch-master/electron/recorder-controls.js     |   36 +-
 ai-launch-master/electron/store.js                 |   84 +-
 ai-launch-master/electron/video-cache-cleanup.js   |  407 ++++-
 ai-launch-master/electron/video-source.js          |   27 +-
 ai-launch-master/index.html                        |  892 +++++-----
 ai-launch-master/tests/caption-save-final.test.js  |   43 +
 ai-launch-master/tests/manual-recorder.test.js     |   85 +-
 ai-launch-master/tests/video-cache-cleanup.test.js | 1730 ++++++++++++++------
 11 files changed, 2672 insertions(+), 936 deletions(-)
```

> `store.js` / `video-cache-cleanup.js` / `video-source.js` / `caption-save-final.test.js` / `video-cache-cleanup.test.js` / `recorder-controls.html` 的改动**不属于本任务**（其它会话 / T-0 遗留），本任务未触碰这些文件的内容。

---

## 3. 逐处改动「为什么」

### 3.1 新增 `electron/target-window-activate.js`

- **为什么独立成模块**：`oauth.js` 的 PowerShell 激活是**浏览器专用**（按进程名找窗口），无法复用；抽成模块后职责单一（source id → 激活 → 明确结果），可单测，也不把 Win32 细节塞进已经很重的 `main.js`（任务书 §3.1）。
- **`parseWindowHwnd(sourceId)`**：正则 `/^window:(\d+):(\d+)$/`（Electron 官方 source id 格式 `window:XX:YY`，`XX` = 原生窗口句柄）；`screen:` 一律 `null`；额外做**句柄合法性**校验（`0` / 负数 / `> 0xFFFFFFFF` / 超过 10 位数字串 / 非整数）→ `null`，避免把垃圾 id 当 HWND 传给 Win32。
- **`activateTargetWindow(sourceId, deps)`**：顺序为 ① 解析句柄 → ② 平台分支 → ③ **F-4 自有窗口校验** → ④ spawn PowerShell → ⑤ 超时兜底。**永不 reject**：任何失败都 `resolve` 成 `{ ok:false, activated:false, error, errorMsg }`，调用方不可能因为未捕获异常而「静默继续」。
- **`deps` 注入**（`spawn` / `platform` / `timeoutMs` / `isOwnWindowSourceId`）仅供测试使用，生产路径不传。
- **`mapExitCode`**：退出码 0 成功 / 2 **句柄无效（窗口已关闭）** / 3 **Windows 拒绝置前台** / 4 脚本内部失败 / 其它 → 统一 `error:'activate-failed'` 但 `errorMsg` 不同 ⇒ 满足任务书 §3.1-5「必须能区分句柄无效与系统拒绝」。
- **不引入新依赖**：只用 Node 内置 `child_process.spawn`（与 `oauth.js` 一致的 `powershell.exe -NoProfile -NonInteractive -Command <script>`、`stdio:['ignore','ignore','ignore']`、`windowsHide:true`）。

### 3.2 `electron/main.js`

- `const targetWindowActivate = require('./target-window-activate');`（与其它模块同一风格）。
- `chooseCaptureSource(sources, options)` **新增可选 `options.waitForClose`**：
  - `false`（默认）⇒ **原有语义完全不变**（先 `resolve(source)`、后 `picker.close()`），AI demo 的 `setDisplayMediaRequestHandler` 路径**零影响**（任务书 §3.2 的「不改动共用函数对外语义」）。
  - `true` ⇒ 先 `picker.close()`，等 `closed` 事件再 `resolve`；另有 **800ms 兜底** `setTimeout(resolvePending, 800)`，避免极端情况下 `closed` 不触发导致 Promise 挂死。
- `chooseTargetCaptureSource()`：
  - `picked = await chooseCaptureSource(candidates, { waitForClose: true })`（picker 完全关闭后才继续）；
  - **新增** `candidates.some(s => s.id === pickedId)` 校验：picker 只应从传入候选里 `find`，但激活前再确认一次「picked 来自已过滤掉 Rokit 自有窗口的候选」⇒ F-4 的第一道闸；
  - `activate = await targetWindowActivate.activateTargetWindow(pickedId)`；`try/catch` 兜底（模块本身不 reject，这里防的是意外）；
  - 失败 → 按错误码生成**带窗口名**的中文提示并返回 `{ ok:false, error, errorMsg }`（**不返回 source** ⇒ renderer 不可能继续录屏）。
  - **未改动** `listTargetCaptureSources()`（F-7）、`capture:list-sources` / `capture:probe` / `capture:get-rokit-bounds` / `capture:source-alive`。

### 3.3 `index.html`

- `__manualShowControls(opts)`：透传 `{ focus:false }`（默认 `{}` ⇒ 主进程按既有行为抢焦点）。
- `__manualStart()`：`__manualShowControls()` 从「选窗之前」**移到选窗 + 激活成功之后**（见 §5），并改为 `__manualShowControls({ focus:false })`；失败分支（`!capture.stream`）**不显示控制条**。
- `__manualOpenCaptureStream()`：新增 `activate-failed` / `invalid-source-id` / `unsupported-platform` 三个分支，优先使用主进程带出的 `errorMsg`（含窗口名与原因），缺失时兜底文案；**一律返回错误、不拉流**（F-5）。
- **未改动**：mime 协商（`MediaRecorder.isTypeSupported`）、`demoSaveRecording` / `demoExportMp4` 调用、存活守卫（1.5s `captureSourceAlive`）、`target-window-gone` 逻辑。

### 3.4 `electron/preload.js` + `electron/recorder-controls.js`

- `recorderControlsShow: (payload) => ipcRenderer.invoke('recorder-controls:show', payload || {})`。
- `createControlsWindow(mainWindow, opts)` / `showControls(mainWindow, opts)` / IPC handler：`focus = !(opts && opts.focus === false)`；`focus:true`（默认）⇒ 原有 `show()` + `focus()`；`focus:false` ⇒ `showInactive()`（控制条仍可见可点，但**不抢目标窗口焦点**）。
- **为什么必须动这两个文件**：任务书 §3.3 要求「控制条不得把目标窗口挤到后面 / 抢焦点」。若只把显示时机后移但仍 `focus()`，控制条显示瞬间就会把刚激活的目标窗口挤到后面，激活等于白做。改动是**向后兼容的可选参数**，既有调用方（`resetManualRecordingForRerecord` / `closeManualRecordingWorkspace`）不传参数 ⇒ 行为不变。

### 3.5 测试文件

- 新增 `tests/target-window-activate.test.js`（19 条，见 §8.1）。
- `tests/target-app-recording.test.js`：15 → 23 条（见 §8.2）；`makeEnv` 增加 `calls.order` / `calls.showPayloads` 用于断言时序与 `{ focus:false }`；`makeMainDeps` 增加假 `targetWindowActivate`（**不真调 PowerShell、不激活任何窗口**）与 `lastPickerOptions`。
- `tests/manual-recorder.test.js`：**仅**同步 `extractBlock` 头（`function __manualShowControls(opts){`），因为生产函数加了参数，原头字符串会 `throw '源码中找不到'`。**条数仍 36，断言一条未改**。

---

## 4. 时序：picker 关闭 → 激活 → 录屏启动

**实际顺序（生产链路）**

```
__manualStart()
  ├─ __manualPushState()                       （不显示控制条）
  ├─ __manualOpenCaptureStream()
  │    ├─ IPC capture:choose-target-source
  │    │    ├─ getSources({types:['window'],thumbnailSize})
  │    │    ├─ listTargetCaptureSources()      （T-0 候选过滤，未改）
  │    │    ├─ chooseCaptureSource(candidates, { waitForClose:true })
  │    │    │    └─ onSelected → picker.close() → 等 closed 事件（800ms 兜底）→ resolve(source)
  │    │    ├─ picked ∈ candidates 校验         （F-4 第一道闸）
  │    │    ├─ activateTargetWindow(picked.id)  ← **此时 picker 已完全关闭**
  │    │    │    └─ PowerShell + Win32（IsWindow → IsIconic?ShowWindow(9) → BringWindowToTop → SetForegroundWindow → GetForegroundWindow 复核）
  │    │    └─ 成功才返回 { ok:true, source }
  │    ├─ captureSourceAlive 复核（拉流前，目标窗口仍在）
  │    ├─ captureProbe（区域）
  │    └─ getUserMedia({ video:{ mandatory:{ chromeMediaSourceId: 目标 id, maxFrameRate:60 } }, audio:false })
  ├─ 登记 captureSourceId / region / name
  ├─ __manualShowControls({ focus:false })      ← **激活成功之后**才显示，且不抢焦点
  └─ __manualStartRecorder(stream)              ← 开始录制
```

**选了 (a) 还是 (b)：选 (a)（先 `picker.close()` 并等 `closed` 再 `resolve`），但做成「opt-in」，只在目标窗口路径启用。**

理由：

1. **(b)（在 `chooseTargetCaptureSource` 里 `await` 之后「再等一小段」）无法保证顺序**：`chooseCaptureSource` 内部是「先 `resolve`、后 `close()`」，`await` 返回时 picker 可能**还没关**；靠「再等一小段」是竞态 + 魔法数字，且 modal picker 关闭时把焦点还给 Rokit 主窗口的时刻不确定 ⇒ 可能把刚激活的目标窗口又盖住。
2. **(a) 能从结构上保证顺序**：`closed` 事件触发时 picker 已真正销毁，此时再激活目标窗口，Rokit 主窗口不会在之后重新抢焦点。
3. **共用函数不能被破坏**：`chooseCaptureSource` 还被 AI demo 的 `setDisplayMediaRequestHandler` 使用（任务书 §3.2 已警告）。因此用 `options.waitForClose`（默认 `false`）把新时序**限定在目标窗口路径**：
   - 默认分支代码与改前**逐字相同**（`resolve(source); if (!picker.isDestroyed()) picker.close();`）；
   - AI demo 路径不传参数 ⇒ 行为、时序、异常面都不变。
4. **兜底**：`waitForClose` 分支加了 800ms `setTimeout(resolvePending)`，即使 `closed` 事件异常丢失也不会挂死（只影响「激活可能早于 picker 完全关闭」这一极端情况，不会卡住录制流程）。

---

## 5. 控制条显示时机调整

**调整前**：`__manualStart()` → `__manualShowControls()` → `__manualOpenCaptureStream()`（选窗）→ `__manualStartRecorder()`。
**调整后**：`__manualStart()` → `__manualOpenCaptureStream()`（选窗 + **激活**）→ 登记 source → `__manualShowControls({ focus:false })` → `__manualStartRecorder()`。

理由：

1. **控制条是 `alwaysOnTop: true` 的独立小窗口**：若先显示再激活目标窗口，控制条 `show()/focus()` 会抢走前台，目标窗口被挤到后面 ⇒ 激活失效。
2. **仅后移还不够**：控制条创建时默认 `win.show()`（会抢焦点）。因此额外加 `{ focus:false }` → 主进程用 `showInactive()` 显示：控制条**仍然浮在目标窗口之上、用户可点暂停/停止**（任务书 §3.3 允许），但**不抢焦点、不改目标窗口几何**。
3. **失败路径不显示控制条**：选窗取消 / 无候选 / 激活失败时 `__manualStart()` 直接返回错误，控制条不会被唤起 ⇒ 避免「界面显示录制控件但实际没录」的误导。
4. **不影响其它入口**：`resetManualRecordingForRerecord()` / `closeManualRecordingWorkspace()` 仍调用无参 `__manualShowControls()`（默认抢焦点，行为不变）。

---

## 6. Rokit 自有窗口保护（F-4）

**实现方式：双重校验**

1. **主进程（第一道闸，结构性保证）**：`chooseTargetCaptureSource()` 在激活前确认 `picked.id` **属于 `listTargetCaptureSources()` 的输出**（该函数已排除 `screen:`、全部 `BrowserWindow.getMediaSourceId()` 自有窗口 id、以及标题匹配 `/rokit/i` 的窗口）：
   ```js
   if (!candidates.some(function (s) { return !!s && s.id === pickedId; })) {
     return { ok:false, error:'activate-failed', errorMsg:'目标窗口不在可录制候选中（疑似 Rokit 自有窗口），录制未开始。' };
   }
   ```
   ⇒ 天然安全：能进入激活步骤的 id，必然是「非 Rokit 自有窗口」候选（任务书 §3.5 推荐的「最稳妥做法」）。
2. **模块内（第二道闸，纵深防御）**：`isOwnWindowSourceId(sourceId)` 用 `BrowserWindow.getAllWindows()` 逐个 `getMediaSourceId()` 收集**完整 source id 字符串**，与目标 id 做**整串比对**（`listOwnWindowSourceIds().indexOf(id) >= 0`）；命中则**拒绝激活**并返回 `activate-failed`（「目标是 Rokit 自有窗口，已拒绝激活」），且**不 spawn**。

**为什么必须比对完整字符串**：Rokit 自有窗口的 `getMediaSourceId()` 也是 `window:XX:1` 形式，但其中的 `XX` 是 **Electron 内部 id，不是 Win32 HWND**；只比 `XX` 数字可能误判（把外部窗口当自有窗口拒绝，或反之）。整串比对既不会误杀外部窗口，也不会漏判自有窗口。

**为什么两道都要**：第一道闸依赖「候选过滤 + picker 只从候选里 find」这一不变式；第二道闸在模块边界独立成立，即使将来有人绕过 `chooseTargetCaptureSource()` 直接调 `activateTargetWindow()`，也不会把 Rokit 自己的窗口激活到目标软件前面。

---

## 7. Win32 脚本内容与超时保护

### 7.1 完整脚本（`buildActivateScript(123456)` 的实际输出，原样贴出）

```powershell
$ErrorActionPreference = 'SilentlyContinue'
$src = @'
using System;
using System.Runtime.InteropServices;
public class RokitTargetWin32 {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$hwnd = [IntPtr]::new(123456)
try {
  Add-Type -TypeDefinition $src -ErrorAction SilentlyContinue
  if (-not [RokitTargetWin32]::IsWindow($hwnd)) { exit 2 }
  if ([RokitTargetWin32]::IsIconic($hwnd)) { [RokitTargetWin32]::ShowWindow($hwnd, 9) | Out-Null }
  [RokitTargetWin32]::BringWindowToTop($hwnd) | Out-Null
  [RokitTargetWin32]::SetForegroundWindow($hwnd) | Out-Null
  $fg = [RokitTargetWin32]::GetForegroundWindow()
  if ($fg -ne [IntPtr]::Zero -and $fg.ToInt64() -eq $hwnd.ToInt64()) { exit 0 }
  exit 3
} catch {
  exit 4
}
```

调用方式（与 `oauth.js` 一致）：

```js
spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true })
```

设计说明：

- **用变量 + `Add-Type -TypeDefinition $src`**（不是把 here-string 直接内联给 `Add-Type`）—— 任务书 §3.1 已指出内联写法在实测中会解析失败。
- **`ShowWindow(hwnd, 9 /*SW_RESTORE*/)` 只在 `IsIconic()` 为真时执行** ⇒ 未最小化的窗口不会被多余地动一下；最小化窗口的恢复是 Windows 自身语义（不恢复无法置前台），**不是**我们主动改几何。
- **`GetForegroundWindow()` 复核**：不信任 `SetForegroundWindow` 的返回值，激活后读回前台窗口句柄，与目标 `hwnd.ToInt64()` 比对；相等才 `exit 0`，否则 `exit 3`（系统拒绝）—— 避免「调用成功但窗口没到前台」被误判为成功。
- **无置顶、无改几何**：脚本中**没有** `SetWindowPos` / `MoveWindow` / `SetWindowPlacement` / `SetAlwaysOnTop` / 任何 `TOPMOST` 语义（测试 A6 对生成脚本与模块代码双层断言）。`BringWindowToTop` 是任务书 §3.1 明确要求且 M3 实测通过的调用，不属于「置顶属性」。
- **退出码语义**：`0` 成功 / `2` 句柄无效（`IsWindow` 为假，窗口已关闭）/ `3` Windows 拒绝置前台 / `4` 脚本内部异常（整体 `try/catch`，单个失败不会炸掉进程）。

### 7.2 超时保护

- `activateTargetWindow` 内 `setTimeout(..., timeoutMs)`（默认 `DEFAULT_TIMEOUT_MS = 5000`）兜底：到期即 `child.kill()` 并 `resolve({ ok:false, activated:false, error:'activate-failed', errorMsg:'激活目标窗口超时（5000ms）' })`。
- `settled` 标志保证**只 resolve 一次**：`error` / `close` / 超时任一先到者生效，后到者被忽略；超时后 `clearTimeout` 清理定时器，不会泄漏。
- `spawn` 同步抛异常、返回非子进程对象（无 `on`）、`child` 触发 `error` 事件 —— 三种情况都转成明确失败结果，**永不 reject**（测试 A5 覆盖四种失败形态，并断言 promise 一定 resolve）。

---

## 8. 测试

### 8.1 新增 `tests/target-window-activate.test.js`（19 条，全部通过）

- **P1~P5（5 条）**：`parseWindowHwnd` **真跑**（不 mock）：`window:123456:0`→`123456`；`window:123456:1`→`123456`；`screen:0:0` / `screen:1:0`→`null`；空 / `abc` / `window:xyz:0` / `window:123` / `window:123:0:1` / `prefix-window:123:0` / 非字符串→`null`；超大数字串 / `>0xFFFFFFFF` / 负数 / `window:0:0` / `1.5` / `1e3`→`null`。
- **A1~A6（6 条）**：假 `spawn` 执行器（**不真调 PowerShell、不激活任何窗口**）：
  - A1 退出码 0 → `{ ok:true, activated:true }`，并断言 `powershell.exe` + `-NoProfile -NonInteractive -Command` + `stdio:['ignore','ignore','ignore']` + `windowsHide:true` + 脚本含 `[IntPtr]::new(123456)`；
  - A2 退出码 2 / 3 / 4 / 1 → 均为 `{ ok:false, activated:false, error:'activate-failed' }`，且**句柄失效**与**系统拒绝**的 `errorMsg` 不同（可区分）；
  - A3 无效 source id → `invalid-source-id`，**spawn 调用 0 次**；
  - A4 `darwin` / `linux` → `unsupported-platform`，**spawn 调用 0 次**；
  - A5 子进程 `error` / `spawn` 抛异常 / 返回非子进程 / **永不返回（超时 20ms）** → 四种都明确失败、promise 一定 resolve、超时分支断言 `child.killed === true`；
  - A6 生成的 PowerShell 脚本：含 `Add-Type -TypeDefinition $src` / `IsWindow` / `IsIconic` / `ShowWindow($hwnd, 9)` / `BringWindowToTop` / `SetForegroundWindow` / `GetForegroundWindow` / `try…catch`；**不含** `SetWindowPos` / `MoveWindow` / `SetWindowPlacement` / `SetAlwaysOnTop` / `TOPMOST`(忽略大小写) / `SWP_`；模块**代码**（去注释后）不含 `setAlwaysOnTop` / `WS_EX_TOPMOST` / `.moveTop(` / `.focus(` / `SetWindowPos` / `MoveWindow` / `SetWindowPlacement`。
- **F-4（2 条）**：自有窗口 → 拒绝激活且不 spawn；自有窗口校验必须用 `getMediaSourceId()` + **整串** `indexOf(id) >= 0` 比对。
- **W1~W6（6 条，主进程 / preload / renderer 接线源码断言）**：main.js 引入模块且 `chooseCaptureSource(candidates, { waitForClose:true })` 在 `activateTargetWindow(pickedId)` **之前**；`waitForClose` 默认分支保留（共用函数语义不变）；激活前 `candidates.some(` 校验；激活失败不静默（main + renderer 都有明确错误码与「录制未开始」文案）；手动录屏链路**仍无 `getDisplayMedia`**；`demoSaveRecording` / `demoExportMp4` / `demo:save-recording` / `demo:export-mp4` / `MediaRecorder.isTypeSupported` 仍在；`package.json` 无 `ffi` / `koffi` / `node-ffi`；控制条顺序 `__manualOpenCaptureStream()` < `__manualShowControls({ focus:false })` < `__manualStartRecorder(`，preload 透传 payload，recorder-controls 默认 `focus` 仍为 true 且 `focus:false` 走 `showInactive()`。

### 8.2 更新 `tests/target-app-recording.test.js`（15 → 23 条，0 失败）

**既有 15 条全部保留**（仅 1 处断言因行为变更必然失效而**加强**：`/chooseCaptureSource\(candidates\)/` → `/chooseCaptureSource\(candidates, \{ waitForClose: true \}\)/`，同时验证了「picker 关闭后再继续」）。

新增 8 条：

| 用例 | 断言要点 |
|---|---|
| T-1 | `chooseCaptureSource` 以 `{ waitForClose:true }` 调用；激活在选窗之后；返回目标源 |
| T-2 | 激活失败 → `{ ok:false, error:'activate-failed' }`、无 `source`、提示含窗口名 / 「切换到前台」/「录制未开始」/ 具体原因 |
| T-3 | 取消 / 无候选时**不调用激活**（`activateCalls.length === 0`） |
| T-4 | picker 返回不在候选里的源（疑似 Rokit 自有窗口）→ 拒绝激活，**不调用激活函数** |
| T-5 | `invalid-source-id` / `unsupported-platform` 各自错误码与提示 |
| **N8** | 选窗成功但激活失败 → 明确报错；**不拉流**（`gum === 0`）、**不启动 MediaRecorder**、**不显示控制条**（`shown === 0`）、状态 `FAILED`、toast 含窗口名与「录制未开始」 |
| N8b | `invalid-source-id` / `unsupported-platform` → 明确报错、不拉流、不录制 |
| **N9** | 选窗 + 激活成功 → 正常录制：`chromeMediaSourceId` 仍是目标 id、MediaRecorder `start`、`captureSourceId` 登记；**时序 `['choose','gum','show']`**；控制条显示 1 次且 payload 为 `{ focus:false }` |

### 8.3 `tests/manual-recorder.test.js`

**36 条不变、0 失败、断言未改**；唯一改动是 `extractBlock` 头字符串同步（`function __manualShowControls(){` → `function __manualShowControls(opts){`），否则模块加载即抛 `源码中找不到`。

### 8.4 语法检查

```powershell
cd C:/workspace/rokit/ai-launch-master
node --check electron/main.js; node --check electron/preload.js; node --check electron/recorder-controls.js;
node --check electron/target-window-activate.js; node --check tests/target-window-activate.test.js;
node --check tests/target-app-recording.test.js; node --check tests/manual-recorder.test.js
# → syntax-ok（7 个文件全部通过）
```

### 8.5 定向回归（任务书 §4.4 原命令，实际输出）

```powershell
cd C:/workspace/rokit/ai-launch-master
npx vitest run tests/target-window-activate.test.js tests/target-app-recording.test.js tests/manual-recorder.test.js tests/ai-demo.test.js tests/video-fps-cap.test.js tests/ai-capture-smoke-v120.test.js tests/ai-scroll-capture-v120.test.js tests/manual-recording-retain.test.js --reporter=basic
```

```
 Test Files  8 passed (8)
      Tests  119 passed (119)
```

明细（实际输出逐行）：`target-window-activate` **19** / `target-app-recording` **23** / `manual-recorder` **36** / `ai-demo` 5 / `video-fps-cap` 14 / `ai-capture-smoke-v120` 5 / `ai-scroll-capture-v120` 4 / `manual-recording-retain` 13 = **119 通过，0 失败**（T-0 基线 92 + 新增 27）。

### 8.6 全量测试（实际输出）

```powershell
cd C:/workspace/rokit/ai-launch-master
npx vitest run --reporter=basic
```

```
 Test Files  13 failed | 135 passed (148)
      Tests  67 failed | 3772 passed | 4 skipped (3843)
     Errors  2 errors
```

对比 T-0 基线（`13 failed | 134 passed (147)`，`67 failed | 3745 passed | 4 skipped (3816)`）：

- 通过数 **3745 → 3772（+27 = 新增 19 + 新增 8）**；
- **失败数 67 → 67，未增加**；
- 失败文件集合**逐条比对完全一致**（脚本比对 `ONLY-IN-T0: []` / `ONLY-IN-T1: []`）：

```
tests/oauth-browser-launch.test.js (8 tests | 7 failed)
tests/plan-scheduler-lifecycle.test.js (26 tests | 1 failed)
tests/plan-scheduler.test.js (34 tests | 1 failed)
tests/plan-simulation-safety.test.js (39 tests | 1 failed)
tests/producthunt-publisher.test.js (63 tests | 3 failed)
tests/store-patch.test.js (7 tests | 7 failed)
tests/store.test.js (24 tests | 23 failed)
tests/voice-engine-pages.test.js (12 tests | 1 failed)
tests/work-detail-new-work-reset.test.js (21 tests | 3 failed)
tests/works-multi-storage.test.js (11 tests | 1 failed)
tests/xiaohongshu-publisher.test.js (58 tests | 18 failed)
tests/youtube-final-video-publish.test.js (13 tests | 1 failed)
+ 套件级失败 1 个：tests/render-flow.test.js（SyntaxError: Unexpected token ')'，loadFns tests/render-flow.test.js:45）
```

- **失败文件集合中没有录屏相关文件**；`store.test.js`（23 条）与 `store-patch.test.js`（7 条）为既有 `better-sqlite3` ABI 环境问题，按任务书不修、不算回归。

---

## 9. 已知限制与遗留问题

1. **未做真机验证**：按任务书约束，测试全部使用假 `spawn` / 假 `desktopCapturer` / 假 `getUserMedia` / 假 `MediaRecorder`，**未真实启动 PowerShell、未真实激活任何窗口**。真实桌面下「picker 关闭 → 激活 → 目标窗口确实到前台」的端到端效果需要人工冒烟一次（含最小化窗口场景）。
2. **`SetForegroundWindow` 的系统限制**：Windows 对「非前台进程请求置前台」有前台锁定策略（`ForegroundLockTimeout`）。若用户在极短时间内切换了前台进程，系统可能拒绝置前台 —— 此时脚本 `exit 3`，本任务按红线 F-5 **明确报错且不开始录制**（不静默降级为「照常录但不激活」）。
3. **激活只是「置前台」，不是「置顶」**：目标窗口被用户再次切走后不会被拉回（符合 F-2）；录屏仍继续录该窗口（窗口源捕获不受前台状态影响）。
4. **`waitForClose` 的 800ms 兜底**：极端情况下 `closed` 事件丢失时，最多 800ms 后继续；若此时 picker 尚未真正销毁，激活可能被 picker 关闭动作覆盖。该路径仅为防挂死，正常路径走 `closed` 事件。
5. **超时 5s**：PowerShell 冷启动 + `Add-Type` 编译在慢机器上可能接近上限；超时即明确失败、不开始录制（未做重试，避免卡住用户）。
6. **仅支持 Windows**：非 Windows 返回 `unsupported-platform` 并明确提示（不崩、不静默）。
7. **控制条 `showInactive()` 的行为依赖 Electron 版本**：当前 Electron 支持 `showInactive()`；`recorder-controls.js` 中对 `showInactive()` 做了 `try/catch` 兜底（失败则退回 `show()`，此时控制条可能抢焦点 —— 仅在极端环境出现）。
8. **既有失败未修**：`store.test.js` / `store-patch.test.js`（better-sqlite3 ABI）、`render-flow.test.js`（套件级 SyntaxError）、各 publisher / plan-scheduler 失败均为改动前既有，按任务书不修。
9. **未改动**：`MediaRecorder` mime 协商、`demo:save-recording`、`demo:export-mp4`、`capture:list-sources` / `capture:probe` / `capture:get-rokit-bounds` / `capture:source-alive`、T-0 候选过滤 `listTargetCaptureSources`、配音 / 字幕 / 视频缓存 / 手动清理、`videos/` `saved-videos/` `temp/videos/recorder/` 目录结构；**未删除任何历史录屏**。

---

## 10. Git 状态

- **未执行任何 Git 写操作**：无 `commit` / `push` / `reset` / `checkout` / `stash` / `clean`。
- 工作区仍为**未提交**状态；本任务改动见 §2.1，其余 `M` / `??` 条目为任务开始前已存在的其它会话改动与历史遗留未跟踪文件，**未触碰、未清理**。
- 未删除任何历史录屏文件，未改动目录结构，未引入任何第三方依赖。

---

## 11. 停止说明

按任务书 §6：代码改动 + 测试 + 本报告已完成，**到此停止**，不接续其他任务。
未触发需要扩大授权的停止条件（未改编码 / 保存 / 视频处理逻辑，未动 `getDisplayMedia` 路径，未改 T-0 候选过滤语义，未给目标窗口设置任何置顶属性，未引入新第三方依赖；既有测试冲突仅 1 处断言按「不弱化」原则**加强**后修正）。

*执行：M4 · 2026-12-17 · ROKIT-TARGET-APPLICATION-RECORDING-002-IMPLEMENTATION-001*


