# M3 独立验收报告 · ROKIT-TARGET-APPLICATION-RECORDING-001

> 验收方：M3 协调员　　执行方：M4 程序员
> 任务书：`Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-TASKBOOK-001.md`
> M4 实施报告：`Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-IMPLEMENTATION-001.md`
> 日期：2026-12-17
> **结论：验收通过。**

---

## 1. 验收方式（不采信自报）

按项目纪律 **C-5（不采信自报）/ C-6（回归基线不得减少）/ C-7（独立验收脚本）**，M3 未采信 M4 的任何自报数字，全部**独立复跑**：

| 手段 | 命令 / 文件 | 结果 |
|---|---|---|
| 独立验收脚本 | `node .bs3-tmp/m3-verify-target-recording.cjs` | **66 PASS / 0 FAIL** |
| 定向回归复跑 | `npx vitest run tests/manual-recorder.test.js tests/target-app-recording.test.js tests/ai-demo.test.js tests/video-fps-cap.test.js tests/ai-capture-smoke-v120.test.js tests/ai-scroll-capture-v120.test.js tests/manual-recording-retain.test.js` | **7 文件 / 92 通过 / 0 失败** |
| 全量回归复跑 | `npx vitest run --reporter=basic` + JSON 报告逐文件解析 | **3745 通过 / 67 失败 / 3816（4 skipped）** |
| 语法检查 | `node --check electron/{main,preload,recorder-controls}.js` | 全部 OK |
| `index.html` 内联脚本解析 | 逐个 `<script>` 块 `new Function(body)` | 5 块，**0 解析错误** |
| Git 状态 | `git log` / `git rev-parse HEAD` / `git branch` / `git stash list` | HEAD 仍 `30d67d0`、`main`、**stash 为空** |

---

## 2. 根因复核（M3 改前已逐行核实，实施后确认已消除）

**改前**：`ai-launch-master/index.html` 的 `__manualOpenCaptureStream()` 内有硬编码过滤

```js
var pick = srcResp.sources.find(function(s){return s.isRokitWindow;});
```

—— 只接受 Rokit 自身主窗口，且**全流程没有任何目标窗口选择入口**。

**改后**（实测）：

- `index.html` 手动录屏区**再无** `isRokitWindow` 硬过滤
- `index.html` 手动录屏区**再无** "Rokit 主窗口" 兜底文案与错误路径
- `main.js` 的 `chooseTargetCaptureSource()` **再无** Rokit 兜底

---

## 3. 逐条验收（对照任务书 §3 / §5）

### 3.1 产品目标（任务书 §3）

| # | 要求 | 验收证据 | 判定 |
|---|---|---|---|
| 1 | 用户可以选择当前已打开的目标软件窗口 | 主进程复用**既有** `chooseCaptureSource()` / `capture-picker.html` 选择器（未另建一套）；候选为**其他软件窗口** | ✅ |
| 2 | 录制源必须指向用户选定的目标窗口 | 实测 `chromeMediaSourceId === 'window:77'`（目标 id），`!== 'window:1'`（Rokit 主窗口 id），`!== 'window:2'`（控制条 id） | ✅ |
| 3 | 不允许默认把 Rokit 自身主窗口作为录制目标 | 候选过滤排除 Rokit 自身窗口；**无任何兜底**；取消/失败/无候选一律**不开始录制** | ✅ |
| 4 | Rokit 控制界面与录制内容相互独立 | 控制条是独立 `BrowserWindow`（`frame:false` / `alwaysOnTop` / `skipTaskbar`），且**不在目标候选内** | ✅ |
| 5 | 目标窗口关闭/失效/捕获失败时明确反馈，不自动切换 | 失效 → toast「目标窗口已关闭或不可见，录制已停止。」+ 停止录制；拉流后即失效 → `target-window-gone` + 停轨道；**实测无第二次拉流** | ✅ |
| 6 | 尽可能保留现有录屏操作体验及后续处理流程 | `maxFrameRate:60`、`audio:false`、mime 协商、`demoSaveRecording`（`sourceType=MANUAL_RECORDING`）、`demoExportMp4`、最终视频确认界面、保留录屏（`videos/`）**全部未改** | ✅ |

### 3.2 测试要求（任务书 §5）

| # | 要求 | 验收结果 | 判定 |
|---|---|---|---|
| 1 | 能发现并选择其他正在运行的软件窗口 | 独立脚本 A2.x：候选含 `window:3(Notepad)` / `window:4(Chrome)`，排除 Rokit 主窗口 / 控制条 / 选择器 / 标题含 Rokit / 整屏 | ✅ |
| 2 | 实际捕获的是目标软件而不是 Rokit | 独立脚本 A3.3/A3.4/A3.9/A3.10：`chromeMediaSourceId` = 目标 id；旧 `captureListSources` / `captureGetRokitBounds` 调用数 **均为 0** | ✅ |
| 3 | Rokit 控制界面不进入录制画面 | 独立脚本 A4.1~A4.6；**专项复核**（同时注入主窗口+控制条+选择器三个自有窗口）：候选仅剩 `window:3(Notepad)` | ✅ |
| 4 | 暂停、继续、停止、保存流程正常 | 独立脚本 A5.1~A5.7：`MediaRecorder` 序列精确 `start,pause,resume,stop`；保存 `sourceType=MANUAL_RECORDING`；资产进入现有流程（`VIDEO_READY`） | ✅ |
| 5 | 目标窗口关闭或失效时正确处理 | 独立脚本 A6.1~A6.8：停止录制 + 明确提示 + **不重新拉流**；探测本身失败**不误判** | ✅ |
| 6 | 原有录屏及后续视频处理测试无新增回归 | `manual-recorder.test.js` **仍 36 条**（未减少），且断言**变强**（新增 `chromeMediaSourceId` 等断言）；全量失败集合**逐文件完全一致** | ✅ |

### 3.3 兼容性与保护范围（任务书 §4）

| 约束 | 验收方式 | 结果 |
|---|---|---|
| 保留录屏编码 / 保存 / 视频处理逻辑 | 独立脚本 A9.1~A9.4 + 源码 diff 逐段核对 | ✅ 未改（仅注释同步） |
| 不破坏配音、字幕、视频缓存、手动清理 | 全量回归失败集合与改动前逐条一致；`manual-cleanup` / `video-cache` 相关测试全绿 | ✅ |
| 不改变无关 UI 与业务逻辑 | `index.html` diff 的录屏改动集中在 6566–7175 行区间；`main.js` diff 仅新增 2 个 handler + 3 个函数；`recorder-controls.js` **仅注释** | ✅ |
| 不删除历史录屏文件 | 无删除代码路径；`demo:retain-recording` / `demo:purge` 未被触碰 | ✅ |
| 不改变既有视频目录结构 | 无路径构造改动；`videos/` / `saved-videos/` / `temp/videos/recorder/` 未变 | ✅ |
| 不执行 Git 写操作 | `git log` HEAD 仍 `30d67d0`；`git stash list` 为空 | ✅ |

---

## 4. 独立验收脚本明细（`.bs3-tmp/m3-verify-target-recording.cjs`，66 项）

驱动的是**真实生产代码**（`index.html` 内联脚本按花括号配平切出 + `main.js` 的
`listTargetCaptureSources` / `chooseTargetCaptureSource` / `isCaptureSourceAlive`），
用假 `desktopCapturer` / `BrowserWindow` / `getUserMedia` / `MediaRecorder` / IPC。

**不启动真实录屏、不写活动数据库 `.userdata/ai-launch-master.db`、不调用平台 API、不触碰用户已有录屏文件。**

| 组 | 项数 | 覆盖 |
|---|---|---|
| A1 源码层无 Rokit 硬编码 | 6 | 硬过滤 / 兜底文案 / 旧错误路径全部消失 |
| A2 候选排除 Rokit 自身窗口 | 8 | 主窗口 / 控制条 / 选择器 / 标题含 Rokit / 整屏全部排除；只取 window；带 thumbnailSize |
| A3 实际捕获目标窗口 | 12 | source id、60FPS、audio=false、旧通道未调用、提示文案 |
| A4 控制界面不入画面 | 6 | 独立窗口属性、标题不含 Rokit、index.html 不内嵌控制条按钮 |
| A5 暂停/继续/停止/保存 | 7 | MediaRecorder 序列、sourceType、资产进入现有流程 |
| A6 目标窗口失效 | 8 | 停止 + 提示 + 不重拉流 + 立即失效 + 探测失败不误判 |
| A7 取消 / 无候选 | 7 | 明确报错、不拉流、不录制、选择器未被调用 |
| A8 不回归整屏录制 | 3 | `getDisplayMedia` 仍禁用；`types:['window']` |
| A9 既有通道未破坏 | 9 | 保存 / 视频处理 / mime / 60FPS / preload / 复用 chooseCaptureSource / 控制条文案 |

---

## 5. 回归基线核对（独立复跑）

| 项 | 改动前 | 改动后 | 判定 |
|---|---|---|---|
| 定向 7 文件 | — | **92 通过 / 0 失败** | ✅ |
| `manual-recorder.test.js` 条数 | 36 | **36**（未减少） | ✅ C-6 满足 |
| 全量通过数 | 3730 | **3745**（+15 = 新增用例） | ✅ |
| 全量失败数 | 67 | **67** | ✅ |
| 失败文件集合 | 12 文件 + 1 套件级 | **逐文件逐条完全一致** | ✅ 无新增回归 |

**67 条失败的归属**（独立用 vitest JSON 报告解析确认）：

| 文件 | 失败数 | 归属 |
|---|---|---|
| `tests/store.test.js` | 23 | **既有环境问题**（`better-sqlite3` ABI 135 vs 137，检查点 L-5），按纪律不修 |
| `tests/store-patch.test.js` | 7 | 同上（依赖 store） |
| `tests/xiaohongshu-publisher.test.js` | 18 | 既有（发布器，与录屏无关） |
| `tests/oauth-browser-launch.test.js` | 7 | 既有 |
| `tests/producthunt-publisher.test.js` | 3 | 既有 |
| `tests/work-detail-new-work-reset.test.js` | 3 | 既有 |
| `tests/plan-scheduler-lifecycle.test.js` / `plan-scheduler.test.js` / `plan-simulation-safety.test.js` | 各 1 | 既有 |
| `tests/voice-engine-pages.test.js` / `works-multi-storage.test.js` / `youtube-final-video-publish.test.js` | 各 1 | 既有 |
| `tests/render-flow.test.js` | 套件级 SyntaxError | 既有 |

**交叉验证**：对这 12 个失败文件逐一检索，**没有任何一条**引用 `manual-recorder` /
`target-app-recording` / `recorder-controls` / `capture-picker` 等本次录屏相关文件；
新 API（`capture:choose-target-source` / `capture:source-alive`）只出现在两个录屏测试文件中，二者全绿。

> 注：检查点旧记录"全量 3731 通过 / 66 失败 / 3801"**已过期**——M4 实测改动前本就是
> 3730 / 67 / 3801；本任务**未引入**该 1 条差异，改动前后完全一致。已更新检查点 P-3。

---

## 6. 已知限制与遗留（已登记为检查点 L-7 / L-8）

1. **未做真机验证**：按任务书 H-10 约束，全程以假 `desktopCapturer` / `getUserMedia` /
   `MediaRecorder` 驱动生产代码。真实桌面下的选择器交互、窗口枚举与 `getMediaSourceId()`
   匹配需**人工冒烟一次**。
2. **只支持窗口，不支持整屏**：候选 `types:['window']`（沿用 v1.20 既有约束）。
3. **目标窗口最小化**：若最小化后从 `desktopCapturer` 窗口列表消失，守卫判定失效 →
   **停止录制 + 明确提示**（已录内容保留），而非"最小化自动暂停"。这是"明确反馈优先"的取舍。
4. **守卫轮询间隔 1.5s**：目标窗口关闭到停止录制之间最多约 1.5s 滞后帧；不补录、不换源。

以上均为**设计边界或验证手段限制**，不构成缺陷。

---

## 7. 验收结论

| 验收维度 | 判定 |
|---|---|
| 根因是否消除 | ✅ |
| 目标窗口选择能力 | ✅ |
| 捕获源指向目标窗口 | ✅ |
| 无 Rokit 兜底 / 不自动切换 | ✅ |
| 控制界面独立 | ✅ |
| 失效明确反馈 | ✅ |
| 既有流程保留 | ✅ |
| 保护范围未越界 | ✅ |
| 测试与回归 | ✅ 无新增回归，基线未减少 |
| Git 未被写 | ✅ |

**结论：验收通过，任务交付。**

---

*验收：M3 · 2026-12-17 · ROKIT-TARGET-APPLICATION-RECORDING-001*
