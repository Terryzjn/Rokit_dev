# M3 独立验收报告 · ROKIT-TARGET-APPLICATION-RECORDING-002

> 验收方：M3 协调员　　执行方：M4 程序员
> 任务书：`Reports/ROKIT-TARGET-APPLICATION-RECORDING-002-TASKBOOK-001.md`
> M4 实施报告：`Reports/ROKIT-TARGET-APPLICATION-RECORDING-002-IMPLEMENTATION-001.md`
> 前序：`ROKIT-TARGET-APPLICATION-RECORDING-001`（已交付）
> 日期：2026-12-17
> **结论：验收通过。**

---

## 1. 验收方式（不采信自报）

按 **C-5（不采信自报）/ C-6（回归基线不得减少）/ C-7（独立验收脚本）**，M3 全部**独立复跑**：

| 手段 | 结果 |
|---|---|
| **独立验收脚本** `node .bs3-tmp/m3-verify-target-activate.cjs` | **77 PASS / 0 FAIL** |
| **T-0 回归守卫** `node .bs3-tmp/m3-verify-target-recording.cjs` | **66 PASS / 0 FAIL**（详见 §6 说明） |
| 定向回归（任务书 §4.4 原命令，8 文件） | **119 通过 / 0 失败** |
| 全量回归 `npx vitest run --reporter=basic` | **3772 通过 / 67 失败 / 3843（4 skipped）** |
| 全量失败集合逐文件解析（vitest JSON） | **12 文件 / 67 条，与 T-0 基线逐条一致** |
| 语法检查 `node --check`（4 个文件） | 全部 OK |

---

## 2. M3 调查阶段的关键事实（实施前已实测，均被证实）

| # | 事实 | 验证方式 | 实施后确认 |
|---|---|---|---|
| A | **Electron 的 `BrowserWindow.focus()` 对外部应用窗口无效** | 目标窗口是外部程序，非 Electron 窗口 | ✅ 实施**未使用** `focus()`/`moveTop()` 激活目标窗口（B6.8 断言） |
| B | **Electron source id = `window:XX:YY`，`XX` 就是原生 HWND** | 官方 `DesktopCapturerSource` 文档原文 | ✅ `parseWindowHwnd` 正是解析 `XX` |
| C | **Win32 激活机制本机实测可用** | M3 实跑 PowerShell + `user32.dll`：可见窗口 → `SetForegroundWindow` 成功且**几何不变**；最小化窗口 → `ShowWindow(SW_RESTORE)`+`BringWindowToTop`+`SetForegroundWindow` 成功 | ✅ 实施脚本与实测一致（`IsWindow`→`IsIconic?ShowWindow(9)`→`BringWindowToTop`→`SetForegroundWindow`→`GetForegroundWindow` 复核） |
| D | **本项目已有同款实现** | `electron/oauth.js:405` `focusNewestBrowserWindow()` | ✅ 实施沿用同一 spawn 风格，**未引入新依赖** |

> M3 在调查阶段还实测发现：Electron 在本环境**无法启动**（退出码 `-2147483645`），
> 因此无法直接读取 `desktopCapturer` 的真实 id 样本；改用**官方文档原文**（事实 B）
> + **PowerShell 侧 Win32 枚举实测**（事实 C）交叉确认，未凭猜测下结论。

---

## 3. 逐条验收（对照任务书 §2 / §3 / §4）

### 3.1 期望行为（任务书 §2）

| # | 要求 | 验收证据 | 判定 |
|---|---|---|---|
| 1 | 用户点开始录屏 | 既有 `startManualRecording` 流程不变 | ✅ |
| 2 | Rokit 展示可录制的软件窗口列表 | 复用既有 `capture-picker.html` 选择器 | ✅ |
| 3 | 用户选定目标软件窗口 | `chooseCaptureSource(candidates, { waitForClose:true })` | ✅ |
| 4 | **Rokit 自动把目标窗口激活并切到前台** | `activateTargetWindow(pickedId)` → PowerShell + Win32 `SetForegroundWindow` | ✅ |
| 5 | 确认目标窗口有效后自动进入原有录屏流程 | 激活成功 → `captureSourceAlive` 复核 → `getUserMedia` → `MediaRecorder` | ✅ |
| 6 | **用户不需要再手动点击目标软件** | 整条链路无任何"等待用户点击"环节；用户只做"选择"一个动作 | ✅ |

### 3.2 实现要求（任务书 §3）

| # | 要求 | 验收证据 | 判定 |
|---|---|---|---|
| 1 | 使用合适的 Windows/Electron 窗口激活机制 | Win32 `user32.dll`（`SetForegroundWindow` / `BringWindowToTop` / `ShowWindow`），与 `oauth.js` 同款 | ✅ |
| 2 | **区分前台激活与 Always on Top** | 脚本与模块代码中**无** `SetAlwaysOnTop` / `TOPMOST` / `SWP_`（B6.7 / B6.8 断言） | ✅ |
| 3 | **不得把 Rokit 自身窗口激活到目标软件前面** | **双重校验**：①主进程确认 `picked.id ∈ candidates`（候选已排除自有窗口）；②模块内 `getMediaSourceId()` 收集**完整 id 字符串**整串比对（B7.1~B7.3） | ✅ |
| 4 | **不得改变目标窗口的尺寸/位置/显示比例** | 脚本**无** `SetWindowPos` / `MoveWindow` / `SetWindowPlacement`（B6.5 / B6.6 / B6.9 断言） | ✅ |
| 5 | 激活失败、目标窗口失效时明确提示，**不得悄悄录制错误窗口** | 激活失败 → `ok:false` + 明确中文提示 + **未拉流、未开始录制**（B5.1~B5.5）；区分 `invalid-source-id` / `unsupported-platform` / `activate-failed` | ✅ |
| 6 | **处理好选择器关闭、焦点切换与录屏启动之间的时序** | `waitForClose`（先 `picker.close()` → 等 `closed` 事件（800ms 兜底）→ 再 `resolve`）→ **之后**才激活；控制条移到激活之后并以 `focus:false` 显示（B3.1~B3.12） | ✅ |
| 7 | 尽量复用现有目标窗口选择和录屏调用链 | 复用 `capture-picker.html` / `chooseCaptureSource()` / `captureProbe` / `demoSaveRecording` / `demoExportMp4`；**未新建选择器 UI** | ✅ |

### 3.3 明确禁止项（任务书 §3.4，F-1 ~ F-8）

| # | 禁止项 | 验收结果 |
|---|---|---|
| F-1 | 用 `BrowserWindow.focus()`/`moveTop()` 激活外部窗口 | ✅ 模块代码无 `.focus(` / `.moveTop(` |
| F-2 | 给目标软件设置置顶属性 | ✅ 无 `SetAlwaysOnTop` / `TOPMOST` |
| F-3 | 改目标窗口几何 | ✅ 无 `SetWindowPos` / `MoveWindow` / `SetWindowPlacement` |
| F-4 | 激活 Rokit 自身窗口 | ✅ 双重校验，且拒绝时**不 spawn** |
| F-5 | 激活失败静默继续 | ✅ 失败时不拉流、不录制、状态 FAILED、失败时**不显示控制条** |
| F-6 | 改录屏编码 / 保存 / 视频处理 | ✅ `demoSaveRecording` / `demoExportMp4` / mime 协商 / 60FPS / audio:false 全部保留（B8.3~B8.5） |
| F-7 | 改 T-0 候选过滤语义 | ✅ `ownIds.has(id)` + `/rokit/i.test(name)` 原样保留（B8.11） |
| F-8 | Git 写操作 | ✅ HEAD 仍 `30d67d0`，stash 为空，reflog 无新提交 |

### 3.4 测试要求（任务书 §4）

| # | 要求 | 验收结果 | 判定 |
|---|---|---|---|
| 1 | 选择目标软件后能自动切换到前台 | 独立脚本 B1.11~B1.14（激活成功 + 脚本含目标 HWND + spawn 风格正确） | ✅ |
| 2 | **不需要用户手动点击目标软件** | 整条链路无"等待用户点击"环节 | ✅ |
| 3 | **Rokit 不会重新覆盖目标软件** | B3.1~B3.7（picker 关闭后才激活）+ B3.8~B3.12（控制条后移 + `focus:false`→`showInactive`） | ✅ |
| 4 | 实际录制内容仍是选定的软件 | B2.2（`chromeMediaSourceId` === 目标 id）/ B2.3 / B2.4（≠ Rokit / ≠ 控制条） | ✅ |
| 5 | 暂停、继续、停止及保存流程不受影响 | B4.1~B4.7（序列 `start,pause,resume,stop`；`sourceType=MANUAL_RECORDING`；资产进入现有流程） | ✅ |
| 6 | 激活失败时有正确提示 | B5.1~B5.8（四类错误码各自明确提示，均不录制） | ✅ |
| 7 | **不产生其他录屏功能回归** | T-0 回归守卫 66/66；`manual-recorder.test.js` 仍 **36 条**全绿；全量失败集合与 T-0 **逐条一致** | ✅ |

---

## 4. 时序正确性（M3 重点复核）

实测顺序（M3 从生产代码独立提取，非引用 M4 报告）：

```
__manualStart()
  ├─ __manualOpenCaptureStream()
  │    ├─ capture:choose-target-source
  │    │    ├─ listTargetCaptureSources()                （T-0 候选过滤，未改）
  │    │    ├─ chooseCaptureSource(candidates, { waitForClose:true })
  │    │    │    └─ picker.close() → 等 closed（800ms 兜底）→ resolve(source)
  │    │    ├─ picked ∈ candidates 校验                  （F-4 第一道闸）
  │    │    └─ activateTargetWindow(picked.id)            ← picker 已完全关闭
  │    ├─ captureSourceAlive 复核
  │    └─ getUserMedia(chromeMediaSourceId = 目标 id)
  ├─ 登记 captureSourceId / region / name
  ├─ __manualShowControls({ focus:false })                ← 激活成功之后才显示，且不抢焦点
  └─ __manualStartRecorder(stream)
```

**M3 独立断言（B3 组，12 项全过）**：

- 激活调用位置 **晚于** 选窗调用（源码索引比较）
- 选窗使用 `waitForClose: true`
- `waitForClose` 是 **opt-in**：默认分支仍是「先 `resolve` 后 `close`」，**AI demo 路径逐字未变**（B3.4 / B8.10）
- 控制条显示位置 **晚于** 选窗、**早于** 启动录制器（B3.8 / B3.9）
- 控制条以 `focus:false` 显示；`recorder-controls.js` 支持 `focus:false` → `showInactive()`；**默认仍是 `true`**（B3.10~B3.12，其他入口行为不变）

> **对 M4 超出交付清单的两处改动的裁定**：`electron/preload.js` 与 `electron/recorder-controls.js`
> 不在任务书 §5 交付清单里，但 M4 的理由成立 —— **仅后移控制条显示不足以保证目标窗口留在前台**，
> 因为控制条创建时默认 `win.show()` 会立刻抢焦点，激活等于白做。
> 裁定：**接受**。理由：
> ① 改动是**向后兼容的可选参数**（`focus` 默认 `true`），其它调用点行为不变（B3.12 已断言）；
> ② 不改则任务书 §3.6 的核心要求（"避免目标窗口刚激活就被 Rokit 窗口重新覆盖"）**无法达成**；
> ③ 改动量小、语义清晰、有测试覆盖。
> 这属于**为达成已授权目标所必需**的最小连带改动，不构成功能范围扩张。

---

## 5. 回归基线核对（独立复跑）

| 项 | T-0 基线 | T-0a 后 | 判定 |
|---|---|---|---|
| 定向 8 文件 | 92（7 文件） | **119（8 文件）/ 0 失败** | ✅ |
| `manual-recorder.test.js` 条数 | 36 | **36**（全绿） | ✅ C-6 满足 |
| `target-app-recording.test.js` 条数 | 15 | **23**（既有 15 全保留） | ✅ |
| `target-window-activate.test.js` | — | **19**（新增） | ✅ |
| 全量通过数 | 3745 | **3772**（+27） | ✅ |
| 全量失败数 | 67 | **67** | ✅ |
| 失败文件集合 | 12 文件 | **12 文件，逐条一致** | ✅ 无新增回归 |

**67 条失败归属**（用 vitest JSON 报告逐文件解析确认，与 T-0 完全相同）：

| 文件 | 失败数 | 归属 |
|---|---|---|
| `tests/store.test.js` | 23 | **既有环境问题**（`better-sqlite3` ABI 135 vs 137，检查点 L-5），不修 |
| `tests/store-patch.test.js` | 7 | 同上（依赖 store） |
| `tests/xiaohongshu-publisher.test.js` | 18 | 既有（发布器） |
| `tests/oauth-browser-launch.test.js` | 7 | 既有 |
| `tests/producthunt-publisher.test.js` | 3 | 既有 |
| `tests/work-detail-new-work-reset.test.js` | 3 | 既有 |
| `tests/plan-scheduler-lifecycle.test.js` / `plan-scheduler.test.js` / `plan-simulation-safety.test.js` | 各 1 | 既有 |
| `tests/voice-engine-pages.test.js` / `works-multi-storage.test.js` / `youtube-final-video-publish.test.js` | 各 1 | 既有 |
| `tests/render-flow.test.js` | 套件级 SyntaxError | 既有 |

**交叉验证**：12 个失败文件**无一**引用 `target-window-activate` / `target-app-recording` /
`manual-recorder` / `recorder-controls` 等本次相关文件。

---

## 6. M3 对 T-0 验收脚本的维护（重要）

初次复跑时，T-0 验收脚本 `.bs3-tmp/m3-verify-target-recording.cjs` **失败**。经核查是
**测试脚本自身过期**，**不是产品缺陷**：

| 失败点 | 原因 | M3 处理 |
|---|---|---|
| `源码中找不到：function __manualShowControls(){` | T-0a 把该函数签名改为 `__manualShowControls(opts)` | 更新 extractBlock 头 |
| `A2.1 选窗成功` | T-0a 在选窗后新增了激活步骤，脚本的假依赖未提供激活器 | 注入**假激活器**（`{ ok:true }`），永不动真实窗口 |
| `A9.8 chooseCaptureSource 被复用` | 断言写死了 `chooseCaptureSource(candidates)` 字面量，T-0a 改为 `chooseCaptureSource(candidates, { waitForClose:true })` | 改为**意图式**断言（复用而非另建），不再依赖字面量 |

**修复后 T-0 脚本恢复 66/66 全绿**，继续作为有效的回归守卫。
> ⚠️ **这三条改动全部在 `.bs3-tmp/` 的 M3 验收脚本内，未触碰任何生产代码或既有测试断言。**

---

## 7. 已知限制与遗留（已登记为检查点 L-9 / L-10）

1. **未做真机验证**：受任务书约束，全程以假 spawn / 假 `desktopCapturer` / 假 `getUserMedia` /
   `MediaRecorder` 驱动生产代码。真实桌面下的「picker 关闭 → 激活 → 目标窗口到前台」
   建议**人工冒烟一次**（含目标窗口最小化的场景）。
2. **Windows 前台锁定策略**可能拒绝置前台请求（脚本 `exit 3`）⇒ 按 F-5 **明确报错且不开始录制**
   （不静默降级）。这是"明确反馈优先"的取舍。
3. **`waitForClose` 的 800ms 兜底**仅防挂死；极端情况下（`closed` 事件丢失）激活可能早于
   picker 完全销毁。
4. **只支持 Windows**：非 Windows 平台返回 `unsupported-platform`（明确报错，不崩）。
5. **最小化目标窗口**被恢复时几何会变化 —— 这是 Windows 自身的"取消最小化"语义
   （不恢复就无法置前台），**非本代码主动调整**。

以上均为**验证手段限制或平台设计边界**，不构成缺陷。

---

## 8. 验收结论

| 验收维度 | 判定 |
|---|---|
| 自动激活目标窗口（用户无需手动点击） | ✅ |
| 实际录制内容仍是选定软件 | ✅ |
| Rokit 不重新覆盖目标窗口（时序 + 焦点） | ✅ |
| 不设置置顶属性、不改目标窗口几何 | ✅ |
| 不激活 Rokit 自有窗口 | ✅ |
| 激活失败明确提示、不静默录错窗口 | ✅ |
| 暂停/继续/停止/保存不受影响 | ✅ |
| 既有录屏链路无回归 | ✅ 无新增回归，基线未减少 |
| 保护范围未越界 | ✅（两处连带改动已裁定接受，理由见 §4） |
| Git 未被写 | ✅ |

**结论：验收通过，任务交付。**

---

*验收：M3 · 2026-12-17 · ROKIT-TARGET-APPLICATION-RECORDING-002*
