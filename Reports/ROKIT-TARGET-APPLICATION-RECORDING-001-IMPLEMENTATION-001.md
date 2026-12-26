# 实施报告 · ROKIT-TARGET-APPLICATION-RECORDING-001

> 执行方：M4 程序员　　派发方：M3 协调员
> 任务书：`Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-TASKBOOK-001.md`
> 日期：2026-12-17

---

## 1. 结论摘要

- 手动录屏现在录制**用户选定的目标窗口**（主进程复用既有 `chooseCaptureSource()` 选择器），**不再**硬编码只录 Rokit 主窗口。
- **无任何 Rokit 兜底**：主进程候选过滤（自有窗口 `getMediaSourceId()` 集合 + 标题 `/rokit/i`）+ renderer 只接受 `capture:choose-target-source` 的返回值；目标窗口失效时**明确报错 / 停止录制**，绝不改录 Rokit。
- 未使用 `getDisplayMedia`；未改动 MediaRecorder mime 协商、`demo:save-recording`、`demo:export-mp4`；未改动任何目录结构；未删除任何文件。
- 定向回归（任务书 §5.3 命令）：**7 个文件 / 92 条用例全部通过，0 失败**（其中 `manual-recorder.test.js` 仍为 **36 条**，未减少）。
- 全量测试：改动前 **3730 通过 / 67 失败 / 3801**（另 4 skipped），改动后 **3745 通过 / 67 失败 / 3816**（另 4 skipped）——**失败集合逐文件完全一致，无新增回归**；新增 15 条全部通过。
- 未执行任何 Git 写操作（commit / push / reset / checkout / stash / clean）。

---

## 2. 实际改动文件清单

### 2.1 本任务产生的改动（7 个文件）

| 文件 | 类型 | 说明 |
|---|---|---|
| `ai-launch-master/electron/main.js` | 修改 | 新增 3 个函数 + 2 个 IPC handler（目标窗口选择 / 存活探测） |
| `ai-launch-master/electron/preload.js` | 修改 | 新增 `captureChooseTargetSource` / `captureSourceAlive` |
| `ai-launch-master/index.html` | 修改 | 拉流改为「选目标窗口 → 拉流」；守卫改为目标窗口存活；文案与注释同步 |
| `ai-launch-master/electron/recorder-controls.html` | 修改 | 开始按钮 `title` 文案（1 行） |
| `ai-launch-master/electron/recorder-controls.js` | 修改 | **仅注释**（文件头 2-5 / 9-11 行、第 31 行、第 311 行），逻辑未改 |
| `ai-launch-master/tests/manual-recorder.test.js` | 修改 | `makeEnv` 补桩 + 4 条用例按新语义更新（条数仍 36） |
| `ai-launch-master/tests/target-app-recording.test.js` | **新增** | N1~N7 定向测试（15 条） |

> ⚠️ `main.js` / `preload.js` / `index.html` 在本任务**开始前**工作区就已处于未提交修改状态（其它会话的改动），因此 2.3 的 `git diff --stat` 中这三个文件的行数**大于**本任务的实际改动量。
> 本任务**没有**触碰 `store.js` / `video-cache-cleanup.js` / `video-source.js` / `caption-save-final.test.js` / `video-cache-cleanup.test.js`。

### 2.2 `git status --short`（原始输出，粘贴）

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
?? Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-FINAL-REPORT-001.md
?? Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-M4-IMPLEMENTATION-001.md
?? Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-M4-TASKBOOK-001.md
?? Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-M3-RESUME-PLAN-001.md
?? Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-TASKBOOK-001.md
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
?? console.log(l.slice(0
?? handoff/
?? l.startsWith('-')
?? "rokit-\345\206\265\347\273\223\345\210\207\347\202\271\344\273\243\347\240\201\346\217\224\345\217\226-20261107.txt"
?? tts-server-help.txt
?? wip/
```

> 本任务**新增**的未跟踪文件只有 `ai-launch-master/tests/target-app-recording.test.js`（以及本报告）。其余 `??` 条目在任务开始前就已存在。

### 2.3 `git diff --stat`（原始输出，粘贴）

```
 ai-launch-master/electron/main.js                  |  224 +++
 ai-launch-master/electron/preload.js               |   14 +
 ai-launch-master/electron/recorder-controls.html   |    2 +-
 ai-launch-master/electron/recorder-controls.js     |   13 +-
 ai-launch-master/electron/store.js                 |   84 +-
 ai-launch-master/electron/video-cache-cleanup.js   |  407 ++++-
 ai-launch-master/electron/video-source.js          |   27 +-
 ai-launch-master/index.html                        |  874 +++++-----
 ai-launch-master/tests/caption-save-final.test.js  |   43 +
 ai-launch-master/tests/manual-recorder.test.js     |   83 +-
 ai-launch-master/tests/video-cache-cleanup.test.js | 1730 ++++++++++++++------
 11 files changed, 2580 insertions(+), 921 deletions(-)
```

本任务**独占**的三个文件（本任务开始前它们是干净的）的 diff 规模：

```
 ai-launch-master/electron/recorder-controls.html   |  2 +-
 ai-launch-master/electron/recorder-controls.js     | 13 ++--
 ai-launch-master/tests/manual-recorder.test.js     | 83 +++++++++++++++++-------
 3 files changed, 68 insertions(+), 30 deletions(-)
```

---

## 3. 每处改动的「为什么」

### 3.1 `electron/main.js`（新增 3 函数 + 2 个 IPC）

| 新增 | 为什么 |
|---|---|
| `listTargetCaptureSources(rawSources)` | 把 `desktopCapturer` 的原始窗口源过滤成「可录制的目标窗口」候选：① 排除 `screen:` 前缀（只录窗口，保持 v1.20 约束）；② 排除 **Rokit 自有窗口**（`BrowserWindow.getAllWindows()` 逐个 `getMediaSourceId()` 构造 id 集合，覆盖主窗口 / 控制条 / 选择器 / 发布窗口）；③ 排除标题匹配 `/rokit/i` 的窗口。→ 直接满足 H-2（不得以 Rokit 作为默认/兜底目标）与 N3（Rokit 界面不进画面）。 |
| `chooseTargetCaptureSource()` | ① `getSources({ types:['window'], thumbnailSize:{width:240,height:160} })`——只取 window；**必须**带 `thumbnailSize`，因为既有 `chooseCaptureSource()` 内部要 `source.thumbnail.toDataURL()`；② 过滤后无候选 → `{ ok:false, error:'no-target-window' }`（**不弹选择器、不回退**）；③ 否则 `chooseCaptureSource(candidates)` 复用既有选择器 UI（不新建 UI）；④ 用户取消 / 关闭选择器 → `{ ok:false, error:'cancelled' }`；⑤ 成功 → `{ ok:true, source:{ id, name } }`。`chooseCaptureSource` 只会从传入的候选数组里 `find` 命中，因此**不可能**返回 Rokit 窗口。 |
| `isCaptureSourceAlive(sourceId)` | 目标窗口存活探测：`getSources({ types:['window'] })`（**不带 thumbnailSize**，轻量）后比对 id。空 id → `{ ok:false, error:'no-source-id' }`；异常 → `{ ok:false, error:'list-sources-failed' }`。 |
| `ipcMain.handle('capture:choose-target-source')` / `('capture:source-alive')` | 任务书 §3.1 建议通道名；注册在模块顶层，与本文件其它 `ipcMain.handle` 一致。 |

> 未改动 `setDisplayMediaRequestHandler`（AI demo 的 `getDisplayMedia` 路径），未改动 `chooseCaptureSource` 本体。

### 3.2 `electron/preload.js`

在 `captureGetRokitBounds` 之后新增两行（`captureListSources` / `captureProbe` 附近）：

```js
captureChooseTargetSource: () => ipcRenderer.invoke('capture:choose-target-source'),
captureSourceAlive: (payload) => ipcRenderer.invoke('capture:source-alive', payload || {}),
```

理由：renderer 需要「选目标窗口」和「目标窗口是否还在」两个能力；沿用既有 `invoke` 封装风格，不新增权限边界（仍是 renderer → main 的普通 invoke，不暴露路径、不暴露缩略图以外的系统信息）。

### 3.3 `index.html`

| 位置 | 改动 | 为什么 |
|---|---|---|
| 手动录屏区块注释（原 6622-6637） | 改写为「录制对象是用户选定的目标窗口；绝不以 Rokit 主窗口作为默认/兜底」；复用清单改为 `captureChooseTargetSource` / `captureSourceAlive` / `captureProbe` | 任务书 §3.3-5：注释不得再宣称「只捕获 Rokit 主窗口」 |
| `__manualRec` | 新增 `captureSourceId: ''` | 录制守卫需要「当前录的是哪个源」 |
| `__manualOpenCaptureStream()` | **重写**：① 先调 `captureChooseTargetSource()`，`ok:false` 按 `no-target-window` / `cancelled` / 其它分别给出明确中文错误并**直接返回**（绝不继续）；② 用返回的 `source.id` 作为 `chromeMediaSourceId` 拉流（`maxFrameRate:60`、`audio:false` **不变**）；③ 拉流后立刻 `captureSourceAlive` 复核，失效则停掉轨道并返回 `target-window-gone`；④ 区域改用既有 `captureProbe`；⑤ **删除** `sources.find(s => s.isRokitWindow)` 硬编码与 `captureGetRokitBounds` 依赖；⑥ 函数体内**无** `getDisplayMedia`、**无** Rokit 兜底 | 任务书 §3.3-1/2 + 根因点（`index.html:6719`）；H-1 / H-2 |
| `__manualStartRecorder()` 守卫 | 由「Rokit 主窗口最小化 → `__manualPause()`」改为「目标窗口消失 → toast + `__manualStop()`」；探测 `ok !== true` 时**不误判**（保持录制） | 任务书 §3.3-3 + H-8（明确反馈、绝不自动切换到 Rokit） |
| `__manualStart()` | 目标窗口 id / 区域 / 类型 / 名称在**启动录制器之前**登记（守卫要用）；失败兜底文案「无法捕获 Rokit 主窗口」→「无法捕获目标窗口」；成功 toast 改为 `已开始录制「<目标窗口名>」窗口（控制条在窗口外侧）` | 任务书 §3.3-4 |
| 完成页「录制来源」兜底文案 | `esc(d.captureSource || 'Rokit 主窗口')` → `'目标窗口'` | 该兜底文案在新行为下会误导用户（来源已不可能是 Rokit） |

### 3.4 `electron/recorder-controls.html`

第 89 行开始按钮 `title="开始录制（只录 Rokit 主窗口）"` → `title="开始录制（录你选择的目标窗口）"`（任务书 §3.4）。

### 3.5 `electron/recorder-controls.js`

**只改注释，逻辑一行未动**（任务书 §3.5）：文件头「录制对象是主窗口本身」→「录制对象是用户选择的目标窗口」；第 9-11 行「靠 `/rokit/i` 匹配主窗口 → 被误判成要录的窗口」改为「候选由主进程过滤（自有窗口 id 集合 + `/rokit/i` 双重排除）」；第 31 行与第 311 行注释同步。

---

## 4. §3.3-3「最小化守卫改造」的方案选择与理由

**选择：新增轻量 IPC `capture:source-alive`（传入 `sourceId`，返回 `{ ok, alive }`），不采用「轮询 `captureListSources()`」。**

理由：

1. **开销**：`capture:list-sources`（`ai-demo.js:316`）每次都会 `getSources({ types:['window'], thumbnailSize:{width:240,height:160} })`，并对每个源做 `thumbnail.toDataURL()` + Rokit 主窗口 bounds 拼装；守卫 1.5s 一次 ⇒ 录制期间持续产生缩略图开销（任务书 §3.3-3 已提示）。新 IPC 只做 `getSources({ types:['window'] })`（**不取缩略图**）+ id 比对，负载小得多。
2. **语义清晰**：只回答「目标窗口还在不在」，不把整份源列表（含其它窗口信息）反复传给 renderer。
3. **不动既有通道**：不需要给 `capture:list-sources` 加「跳过缩略图」的可选参数 ⇒ 不影响 AI 演示 / preview 等既有调用方（H-4 / H-9）。
4. **失败不误判**：`ok !== true`（IPC 异常）时保持录制，避免抖动导致误停；只有明确 `alive === false` 才停止。
5. **行为**：目标窗口消失 → `toast('目标窗口已关闭或不可见，录制已停止。')` + `__manualStop()`（已录内容保留，进入确认界面）——满足 H-8「明确反馈、不自动切换到 Rokit」，且不丢用户数据。

> 附：拉流成功后还会**立刻**复核一次（`__manualOpenCaptureStream` 内），覆盖「用户在选择器停留期间关掉了目标窗口」的情况，此时直接停轨道并返回 `target-window-gone`，不启动 MediaRecorder。

---

## 5. 测试

### 5.1 新增 `tests/target-app-recording.test.js`（15 条，全通过）

沿用 `tests/manual-recorder.test.js` 的 `extractBlock` + `new Function` 生产代码注入模式；**不写 `.userdata/ai-launch-master.db`、不启动真实录屏、不调用平台 API**（全部用假 `desktopCapturer` / `BrowserWindow` / `getUserMedia` / `MediaRecorder`）。

| 用例 | 覆盖 | 关键断言 |
|---|---|---|
| N1 | 既有 `capture:list-sources` 能发现其它软件窗口 | 非 Rokit 源 `isRokitWindow === false`，Rokit 源为 `true` |
| N1/N3 | 主进程候选过滤 | 候选 id 精确等于 `['window:3','window:4']`；不含 Rokit 主窗口 / 控制条窗口 / 标题含 Rokit 的窗口；`types === ['window']`；带 `thumbnailSize` |
| N6 | 用户取消 | `{ ok:false, error:'cancelled' }`，无 `source` |
| N7 | 无可用目标窗口 | `{ ok:false, error:'no-target-window' }`，**选择器未被调用** |
| 存活探测 | `isCaptureSourceAlive` | 存在 → `{ok:true,alive:true}`；关闭 → `{ok:true,alive:false}`；空 id → `ok:false` |
| N2/N3 | renderer 实际拉流 | `chromeMediaSourceId === 目标 id` 且 `!== Rokit id`；`maxFrameRate === 60`；`audio === false`；未调用 `captureListSources` / `captureGetRokitBounds`；源码中**无** `isRokitWindow`、**无** `getDisplayMedia` |
| N4 | 暂停/继续/停止/保存 | `media` 调用序列精确为 `['start','pause','resume','stop']`；`demoSaveRecording` 收到 `sourceType === 'MANUAL_RECORDING'` |
| N5 | 录制中目标窗口关闭 | 触发 `stop` + 明确 toast；**没有第二次拉流**；登记源 id 仍是目标窗口 |
| N5b | 探测失败 | 不误判、不停止，状态保持 `RECORDING` |
| N5c | 拉流后立刻失效 | `target-window-gone`、轨道被停、未启动 MediaRecorder |
| N6（renderer） | 取消选择 | `ok:false`、未拉流、状态 `FAILED`、明确 toast |
| N7（renderer） | 无目标窗口 | `error === 'no-target-window'`、未拉流、未开始录制 |
| 接线 | preload / main / 文案 | `capture:choose-target-source`、`capture:source-alive`、复用 `chooseCaptureSource(candidates)`、`types:['window']`、控制条文案不再写死「只录 Rokit 主窗口」 |

### 5.2 `tests/manual-recorder.test.js` 的更新（**只改因行为变更必然失效的断言**）

- `makeEnv`：新增 `captureChooseTargetSource` / `captureSourceAlive` 两个桩（任务书 §5.2 明确要求），`getUserMedia` 桩加调用计数（用于断言「没有重新拉流」）。**原有桩全部保留**。
- 4 条用例按新语义更新（**条数仍为 36，未删任何用例**）：
  1. `R8 主窗口最小化时：暂停录制而不是继续录黑屏` → `R8 目标窗口关闭 / 失效时：明确提示并停止录制（不切换到 Rokit 源）`：断言 `stop` 被调用、明确 toast、`gumCalls` 未增加、`captureSourceId` 仍是目标窗口（**比原断言更强**）。
  2. `开始前主窗口就已最小化 → 明确报错，不开始录制` → `开始前目标窗口就已失效 → 明确报错，不开始录制`：新增 `res.error === 'target-window-gone'` 与 toast 断言。
  3. `只捕获 Rokit 主窗口，且保持 60 FPS 上限` → `只捕获用户选定的目标窗口，且保持 60 FPS 上限`：**保留** `maxFrameRate === 60`、`audio === false`、`not.toMatch(/getDisplayMedia/)` 三条断言，并新增「录的是目标 id、不是 Rokit id」与「走 `captureChooseTargetSource`」。
  4. `找不到 Rokit 主窗口源时明确报错，不静默退回全屏` → `未选择目标窗口 / 选择失败时明确报错，不静默退回全屏，也不退回录 Rokit`：分别覆盖 `cancelled` 与 `no-target-window`，断言**根本没有拉流**（`constraints` 为 `undefined`）。
- `复用既有 capture / save IPC，不另起一套录屏服务`：`__manualOpenCaptureStream` 已不再调用 `captureListSources` / `captureGetRokitBounds`（原断言必然失效），改为断言 `captureChooseTargetSource` / `captureSourceAlive` / `captureProbe`（断言数量 2 → 3，强度未降低）；`demoSaveRecording` 与「无自定义 save 通道」断言保留。
- 文件头 R8 说明注释同步。

### 5.3 定向回归（任务书 §5.3 命令，实际输出）

```powershell
cd C:/workspace/rokit/ai-launch-master
npx vitest run tests/manual-recorder.test.js tests/target-app-recording.test.js tests/ai-demo.test.js tests/video-fps-cap.test.js tests/ai-capture-smoke-v120.test.js tests/ai-scroll-capture-v120.test.js tests/manual-recording-retain.test.js --reporter=basic
```

```
 Test Files  7 passed (7)
      Tests  92 passed (92)
```

明细：`manual-recorder` 36 / `target-app-recording` 15 / `ai-demo` 5 / `video-fps-cap` 14 / `ai-capture-smoke-v120` 5 / `ai-scroll-capture-v120` 4 / `manual-recording-retain` 13 = **92 通过，0 失败**。

### 5.4 全量测试（实际输出）

改动**前**（`npx vitest run --exclude tests/target-app-recording.test.js --reporter=basic`）：

```
 Test Files  13 failed | 133 passed (146)
      Tests  67 failed | 3730 passed | 4 skipped (3801)
     Errors  2 errors
```

改动**后**（`npx vitest run --reporter=basic`）：

```
 Test Files  13 failed | 134 passed (147)
      Tests  67 failed | 3745 passed | 4 skipped (3816)
     Errors  2 errors
```

**失败集合逐文件比对（改动前 vs 改动后，完全一致，合计 67 条）**：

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
ONLY-IN-BASELINE: []   ONLY-IN-AFTER: []
```

- **无新增回归**：失败文件与条数在改动前后完全相同；新增的 `target-app-recording.test.js` 15 条全部通过（3745 = 3730 + 15）。
- `tests/store.test.js` 的 23 条 `better-sqlite3` ABI 失败为**既有环境问题**，按任务书要求不修、不算回归。

---

## 6. 已知限制与遗留问题

1. **未做真机验证**：按任务书约束（不启动真实录屏、不调用平台 API），全部验证基于生产代码注入 + 假 `desktopCapturer` / `BrowserWindow` / `getUserMedia` / `MediaRecorder`。真实桌面下的选择器交互、窗口枚举与 `getMediaSourceId()` 匹配需人工冒烟一次。
2. **目标窗口最小化 / 被系统隐藏**：`isCaptureSourceAlive` 依据 `desktopCapturer` 的窗口列表判断；若目标窗口最小化后从列表消失，守卫会判定失效并**停止录制 + 明确提示**（不会改录 Rokit、不会静默录黑屏）。已录内容保留在确认界面，用户可继续保存。这是「明确反馈优先」的取舍，未做「最小化自动暂停」的特殊处理。
3. **守卫轮询间隔 1.5s**：目标窗口关闭到停止录制之间可能有最多约 1.5s 的滞后帧；不做补录、不做源切换。
4. **只支持窗口，不支持整屏**：候选 `types:['window']`（保持 v1.20 约束），用户无法通过手动录屏录制整个屏幕。
5. **与任务书记录的全量基线差 1 条**：任务书记录 3731 通过 / 66 失败，本次实测改动**前**为 3730 通过 / 67 失败（差异在改动前就存在，且改动前后失败集合完全一致），未定位、未修复该单条差异（不在本任务范围）。
6. **既有失败未修**：`store.test.js`（23 条 better-sqlite3 ABI）、`render-flow.test.js`（套件级 SyntaxError）、各 publisher / plan-scheduler 等失败均为改动前既有，按任务书不修。
7. **未改动**：`MediaRecorder` mime 协商、`demo:save-recording`、`demo:export-mp4`、`capture:list-sources` / `capture:probe` / `capture:get-rokit-bounds` 的既有行为、配音 / 字幕 / 视频缓存 / 手动清理、`videos/` `saved-videos/` `temp/videos/recorder/` 目录结构。

---

## 7. Git 状态

- **未执行**任何 Git 写操作：无 `commit` / `push` / `reset` / `checkout` / `stash` / `clean`。
- 工作区仍为**未提交**状态；本任务的改动见 §2.1，其余 `M` / `??` 条目为任务开始前已存在的其它会话改动，**未触碰、未清理**。
- 未删除任何历史录屏文件，未改动目录结构。

---

## 8. 停止说明

按任务书 §7：代码改动 + 测试 + 本报告已完成，**到此停止**，不接续其他任务。
未触发任何需要扩大授权的停止条件（未改编码 / 保存 / 视频处理逻辑，未改 `getDisplayMedia` 路径，未扩大 IPC 权限边界或目录结构，既有测试冲突均在「不弱化断言」前提下修正完毕）。

*执行：M4 · 2026-12-17 · ROKIT-TARGET-APPLICATION-RECORDING-001-IMPLEMENTATION-001*



