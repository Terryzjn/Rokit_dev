# 任务书 · ROKIT-TARGET-APPLICATION-RECORDING-001

> 派发方：M3 协调员　　执行方：M4 程序员
> 任务类型：功能修正（录屏捕获目标）
> 项目：`C:\workspace\rokit`（Electron 应用在 `ai-launch-master/`）

---

## 1. 背景与根因（M3 已核查，事实）

当前**手动录屏**功能录制的是 Rokit 自身主窗口，而不是用户指定的目标软件。

**真实调用链（已逐行核实）**：

1. UI 入口：`index.html:6469` → `onclick="startManualRecording()"`
2. `index.html:7364` `window.startManualRecording` → 显示控制条 → `__manualBindControls()`
3. 控制条窗口 `electron/recorder-controls.html` 点击「开始」→ `recorderControls.sendAction('start')`
   → `electron/recorder-controls-preload.js` → IPC `recorder-controls:action`
   → `electron/recorder-controls.js:405` → 转发给主窗口 renderer
   → `index.html:7350` `window.__manualStart()`
4. `index.html:6862` `window.__manualStart` → `index.html:6710` `__manualOpenCaptureStream()`
5. **`index.html:6719`**（根因点）：
   ```js
   var pick = srcResp.sources.find(function(s){return s.isRokitWindow;});
   ```
   —— **硬编码只接受 Rokit 自身主窗口**。
6. `index.html:6729` `navigator.mediaDevices.getUserMedia({video:{mandatory:{chromeMediaSource:'desktop', chromeMediaSourceId: pick.id, maxFrameRate:60}}})`

**为什么录制 Rokit 自身界面**：第 5 步的过滤器 `isRokitWindow` 只匹配 Rokit 主窗口
（`electron/ai-demo.js:339` 用 `mainWin.getMediaSourceId()` 匹配）。这是 v1.20 时期为
"AI 自动演示录自己的界面" 设计的，**被手动录屏路径复用了**，导致手动录屏也只录 Rokit。

**已有的目标窗口选择机制（不要重复建设）**：
- `electron/capture-picker.html` + `electron/capture-picker-preload.js`：已实现的窗口/屏幕选择器 UI
- `electron/main.js:6359` `chooseCaptureSource(sources)`：已实现的选窗逻辑（`BrowserWindow` + IPC 往返）
- 但它**只**被 `main.js:6742` `session.defaultSession.setDisplayMediaRequestHandler` 使用
  （即 AI demo 的 `getDisplayMedia` 路径），**手动录屏路径从未调用它**。

**其他相关事实**：
- `index.html:6709` 注释与 `electron/recorder-controls.js:5` 注释都明确写着"录制对象是 Rokit 主窗口本身"
- `index.html:6723` / `6823-6833` / `6743` 的**最小化守卫**依赖 `captureGetRokitBounds()`（主窗口边界）→ 最小化时自动暂停
- `electron/recorder-controls.html:89` 开始按钮 title 写死"只录 Rokit 主窗口"
- `getDisplayMedia` 路径被**故意禁用**（`tests/video-fps-cap.test.js:22`、`tests/manual-recorder.test.js:514`
  都断言不得出现 `getDisplayMedia`）⇒ **不得**改回 `getDisplayMedia`

---

## 2. 产品目标

用户可以选择当前已打开的**目标软件窗口**作为录制源，录制内容是目标软件，不是 Rokit。

---

## 3. 实现方案（M3 已定，M4 按此执行）

> 原则：**复用已有的 `chooseCaptureSource` 选窗机制**，只做最小必要改动。

### 3.1 主进程（`electron/main.js`）

新增一个 IPC handler，**复用**既有 `chooseCaptureSource()`：

- 通道名建议：`capture:choose-target-source`
- 行为：
  - 调 `desktopCapturer.getSources({ types: ['window'], thumbnailSize: {width:240,height:160} })`
    （**只取 window，不取 screen** ⇒ 保持 v1.20 的既有约束）
  - **过滤掉 Rokit 自身窗口**（主窗口 + 控制条窗口 + 选择器窗口）：
    - 用 `BrowserWindow.getAllWindows()` 逐个 `getMediaSourceId()` 比对，构造出「自有窗口 id 集合」
    - 同时排除标题匹配 `/rokit/i` 的窗口（主窗口标题含 Rokit）
  - 如果过滤后**没有可选目标窗口** → 返回 `{ ok:false, error:'no-target-window' }`（**明确报错**，
    不得回退成录 Rokit）
  - 否则调用既有 `chooseCaptureSource(filteredSources)`，返回 `{ ok:true, source:{id,name} }`
  - 用户取消 → 返回 `{ ok:false, error:'cancelled' }`

**注意**：`chooseCaptureSource` 内部会把 `source.thumbnail.toDataURL()` 传给 picker，
`getSources` 必须带 `thumbnailSize`（否则 thumbnail 为空会抛错）。既有调用点 `main.js:6744`
已经带了 `thumbnailSize: { width: 240, height: 135 }`，沿用同样参数即可。

### 3.2 Preload（`electron/preload.js`）

在 `captureListSources` / `captureProbe` 附近新增一行：

```js
captureChooseTargetSource: () => ipcRenderer.invoke('capture:choose-target-source'),
```

### 3.3 Renderer（`index.html`）

改 `__manualOpenCaptureStream()`（`index.html:6710`）：

1. **第一步**：调 `window.api.captureChooseTargetSource()` 拿用户选定的目标窗口。
   - `ok:false` → 返回明确的 `error` / `errorMsg`（如「未找到可录制的目标窗口」「已取消选择」），
     **不得**继续录 Rokit。
2. **第二步**：用返回的 `source.id` 直接作为 `chromeMediaSourceId` 拉流。
   - **删除** `sources.find(s => s.isRokitWindow)` 这个硬编码过滤。
   - **不得**再以 Rokit 主窗口作为兜底。
3. **最小化守卫改造**：现有守卫轮询 `captureGetRokitBounds()`（Rokit 主窗口），
   现在录制的是目标窗口 ⇒ 该守卫对目标窗口**无效**。需要：
   - 改为主进程提供一个「目标窗口是否仍存在/可见」的检查；或
   - 复用 `captureListSources()` 轮询，确认 `source.id` 仍在列表中（源消失 ⇒ 目标窗口已关闭）。
   - 目标窗口失效时：**明确反馈**（toast + 状态置 FAILED 或停止录制），
     **绝不自动切换到 Rokit 窗口**。
   - 若采用轮询 `captureListSources()`，注意它**每 1.5s 调一次**会拉缩略图，注意开销；
     建议给 `capture:list-sources` 增加可选参数跳过缩略图，或新增一个轻量 IPC
     `capture:source-alive`（传入 sourceId，返回 `{ok, alive}`）。**由 M4 选其一，理由写进报告。**
4. **启动提示文案**：`index.html:6886` 的 `toast('已开始录制 Rokit 主窗口（控制条在窗口外侧）')`
   改成录制**目标窗口名**（如 `已开始录制「XXX」窗口`）。
5. **注释同步**：更新 `index.html:6622-6637` 区块注释、`index.html:6707` 函数注释，
   不再宣称"只捕获 Rokit 主窗口"。

### 3.4 控制条窗口文案（`electron/recorder-controls.html`）

- `index 89` 行 开始按钮 `title="开始录制（只录 Rokit 主窗口）"` → 改成
  `title="开始录制（录你选择的目标窗口）"` 之类。

### 3.5 `electron/recorder-controls.js` 注释

文件头注释（第 2-5 行、第 9-11 行）声称"录制对象是主窗口本身"⇒ 同步更新为
"录制对象是用户选择的目标窗口"。**代码逻辑不必改**（控制条窗口确实不在目标窗口里）。

---

## 4. 硬性约束（违反即需重新授权）

| # | 约束 |
|---|---|
| H-1 | **不得**改回 `getDisplayMedia` 路径（现有测试断言禁止） |
| H-2 | **不得**以 Rokit 主窗口作为默认/兜底录制目标 |
| H-3 | **不得**修改录屏编码（MediaRecorder mime 协商）、文件保存（`demo:save-recording`）、视频处理（`demo:export-mp4`）逻辑 |
| H-4 | **不得**破坏配音、字幕、视频缓存、手动清理功能 |
| H-5 | **不得**改变既有视频目录结构（`videos/`、`saved-videos/`、`temp/videos/recorder/`） |
| H-6 | **不得**删除历史录屏文件 |
| H-7 | **不得**执行 Git commit / push / reset / checkout / stash / 工作区清理 |
| H-8 | 目标窗口关闭/失效 ⇒ **明确反馈**，**不自动切换**到 Rokit 窗口 |
| H-9 | 不擅自扩大范围（不动与录屏目标无关的 UI 与业务逻辑） |
| H-10 | 不写入活动数据库 `.userdata/ai-launch-master.db`；不启动真实录屏；不调用平台 API（测试约束） |

---

## 5. 测试要求

### 5.1 新增测试文件

新建 `ai-launch-master/tests/target-app-recording.test.js`，**跑生产代码**（沿用
`tests/manual-recorder.test.js` 的 `extractBlock` + `new Function` 注入模式），至少覆盖：

| # | 用例 | 期望 |
|---|---|---|
| N1 | 能发现其他正在运行的软件窗口 | `captureListSources` 返回含 `isRokitWindow:false` 的非 Rokit 窗口源 |
| N2 | 用户选定后，实际捕获的是目标窗口 | `getUserMedia` 的 `chromeMediaSourceId` === 目标源 id，**且 ≠** Rokit 源 id |
| N3 | Rokit 控制界面不进入录制画面 | 拉流的 source id 不是 Rokit 主窗口 id；控制条窗口 id 也不在候选里 |
| N4 | 暂停 / 继续 / 停止 / 保存流程正常 | `MediaRecorder.pause/resume/stop` 被真实调用；`demoSaveRecording` 被调用且 `sourceType=MANUAL_RECORDING` |
| N5 | 目标窗口关闭/失效 | 源消失时给出明确错误（toast / FAILED），**不**改用 Rokit 源 |
| N6 | 用户取消选择 | 明确报错，**不**开始录制 |
| N7 | 没有可用目标窗口 | 明确报错 `no-target-window`，**不**开始录制 |

### 5.2 既有测试修正（**只允许改「因行为变更而必然失效」的断言**）

`tests/manual-recorder.test.js` 里以下断言与新行为**直接冲突**，必须更新（不得删用例、
不得弱化断言强度）：

- `it('只捕获 Rokit 主窗口，且保持 60 FPS 上限')` → 改为「只捕获用户选定的目标窗口，且保持 60 FPS 上限」
  （**保留** `maxFrameRate === 60`、`audio === false`、`not.toMatch(/getDisplayMedia/)` 三条断言）
- `it('找不到 Rokit 主窗口源时明确报错，不静默退回全屏')` → 改为「未选择目标窗口 / 选择失败时明确报错，
  不静默退回全屏，也**不**退回录 Rokit」
- 最小化守卫相关用例（R8 / 「开始前主窗口就已最小化 → 明确报错，不开始录制」）：
  语义变成「**目标窗口**失效 → 明确报错 / 停止，不开始或继续录」，**用例保留**，断言按新语义更新。
- `makeEnv` 里的 `captureListSources` 桩需补 `captureChooseTargetSource` 桩。

**回归基线要求**：`manual-recorder.test.js` 原 36 条用例**条数不得减少**，失败数必须为 0。

### 5.3 回归范围

必须跑并给出实际数字：

```powershell
cd C:/workspace/rokit/ai-launch-master
npx vitest run tests/manual-recorder.test.js tests/target-app-recording.test.js tests/ai-demo.test.js tests/video-fps-cap.test.js tests/ai-capture-smoke-v120.test.js tests/ai-scroll-capture-v120.test.js tests/manual-recording-retain.test.js --reporter=basic
```

另需跑全量测试确认无新增回归（对照基线 **3731 通过 / 66 失败 / 3801**；
注意 `tests/store.test.js` 的 23 条 `better-sqlite3` ABI 失败是**既有环境问题，不修、不算回归**）。

---

## 6. 交付物

1. 代码改动（见 §3）
2. 新增测试 `tests/target-app-recording.test.js`
3. 更新后的 `tests/manual-recorder.test.js`
4. **实施报告**：`Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-IMPLEMENTATION-001.md`，必须含：
   - 实际改动文件清单（`git status --short` / `git diff --stat` 输出粘贴）
   - 每处改动的「为什么」说明
   - §3.3 第 3 点「最小化守卫改造」的**方案选择与理由**
   - 测试命令 + **实际输出数字**（通过数 / 失败数）
   - 已知限制与遗留问题
   - **Git 状态**（确认未 commit / 未 push）
5. **不得**执行 `git commit` / `push` / `reset` / `checkout` / `stash` / `git clean`

---

## 7. 停止条件

完成上述改动 + 测试 + 实施报告后**立即停止并汇报**，不接续其他任务。
遇到下列情况**停下并向 M3 报告**，不要自行扩大范围：
- 需要改动录屏编码 / 保存 / 视频处理逻辑才能实现
- 需要改动 `getDisplayMedia` 相关路径
- 需要扩大 IPC 权限边界或改目录结构
- 既有测试出现无法在"不弱化断言"前提下修正的冲突

---

*派发：M3 · 2026-12-17 · ROKIT-TARGET-APPLICATION-RECORDING-001*
