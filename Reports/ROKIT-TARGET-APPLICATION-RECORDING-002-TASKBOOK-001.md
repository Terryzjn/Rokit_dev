# 任务书 · ROKIT-TARGET-APPLICATION-RECORDING-002

> 派发方：M3 协调员　　执行方：M4 程序员
> 任务类型：功能增强（录屏前自动激活目标窗口）
> 项目：`C:\workspace\rokit`（Electron 应用在 `ai-launch-master/`）
> 前序：`ROKIT-TARGET-APPLICATION-RECORDING-001`（已完成并通过 M3 验收）

---

## 1. 背景（M3 已实测核查，事实）

T-0 之后，手动录屏已能录制**用户选定的目标窗口**。但仍有一个操作体验缺口：

> 用户点「开始」→ 选择目标窗口后，**还需要自己再点一次目标软件**，它才会显示在屏幕最前方。

### 1.1 现状调用链（T-0 之后的真实代码）

1. `index.html` `window.__manualStart()` → `__manualOpenCaptureStream()`
2. `index.html:6722` `window.api.captureChooseTargetSource()` → IPC `capture:choose-target-source`
3. `electron/main.js` `chooseTargetCaptureSource()` → `chooseCaptureSource(candidates)`
   → 弹出 `electron/capture-picker.html`（`BrowserWindow`，**`modal: true`**、`parent: mainWindow`）
4. 用户点选 → `capture-picker-preload.js` → IPC `capture-source:selected`
   → `main.js:6384` `onSelected` → `resolve(source)` + **`picker.close()`**
5. 回到 renderer → 用 `source.id` 拉流 → 开始录制

**缺什么**：第 4 步之后**没有任何"把目标窗口带到前台"的动作**。

### 1.2 三个关键事实（M3 已实测，勿推翻）

**事实 A：Electron 的 `BrowserWindow.focus()` 对外部应用窗口无效。**
目标窗口是**外部程序**（记事本 / Edge / 浏览器…），不是 Electron 的 `BrowserWindow`。
`BrowserWindow.focus()` / `moveTop()` 只能操作 Electron 自己创建的窗口，
**无法**把 Notepad / Chrome 这类外部窗口激活到前台。必须走 Win32。

**事实 B：Electron 官方文档给出了 source id 的格式，`XX` 就是原生窗口句柄。**

> 来自 `https://www.electronjs.org/docs/latest/api/structures/desktop-capturer-source`（官方原文）：
> > The format of the identifier will be `window:XX:YY` or `screen:ZZ:0`.
> > **XX is the windowID/handle.** YY is 1 for the current process, and 0 for all others.

即 `source.id` = `window:<HWND>:<0|1>`。⇒ **可以从 source id 直接解析出 Win32 HWND**，
这是把 Electron 捕获源与 Win32 窗口对应起来的**唯一可靠途径**。

> ⚠️ 注意：`YY` 为 `1` 表示"当前进程"，`0` 表示"其它进程"。
> Rokit **自身**窗口是 `YY=1`（当前进程）；外部软件窗口是 `YY=0`。
> 但 T-0 已把 Rokit 自身窗口从候选中排除，所以交给激活逻辑的必然是外部窗口。

**事实 C：Win32 激活机制在本机实测可用（M3 已跑通）。**

M3 用 PowerShell + Win32 在本机实测（只读枚举 + 对测试窗口激活）：

| 场景 | 策略 | 结果 |
|---|---|---|
| 目标窗口**未最小化** | `SetForegroundWindow(hwnd)` | ✅ 成功置前台；**窗口几何（位置/尺寸）完全不变** |
| 目标窗口**已最小化** | `ShowWindow(hwnd, 9 /*SW_RESTORE*/)` → `BringWindowToTop` → `SetForegroundWindow` | ✅ 成功恢复并置前台 |

> ⚠️ 最小化窗口的恢复必然改变其几何（这是 Windows 自身语义：不恢复就没法置前台），
> **不是**我们代码改的。任务书 §3.4 的"不改变尺寸/位置"指的是**不得由我们的代码主动调整几何**。

**事实 D：本项目已有同款 Win32 激活实现可参考** —— `electron/oauth.js:405` `focusNewestBrowserWindow()`
（用 PowerShell + `Add-Type` + `user32.dll` 的 `SetForegroundWindow` / `ShowWindow` 激活浏览器窗口）。
本任务应沿用同一技术路线与代码风格。

---

## 2. 期望行为

1. 用户点「开始录屏」
2. Rokit 展示可录制的软件窗口列表
3. 用户选定目标软件窗口
4. **Rokit 自动把目标窗口激活并切到屏幕前台**
5. 确认目标窗口有效后，自动进入原有录屏流程
6. 用户**不需要**再手动点击目标软件

---

## 3. 实现方案（M3 已定，M4 按此执行）

> 原则：**复用 T-0 已有的选窗与录屏调用链**，只新增"激活目标窗口"这一步。

### 3.1 新增独立模块 `electron/target-window-activate.js`（**建议**）

> 为什么独立成模块：`oauth.js` 里的 PowerShell 激活逻辑是**浏览器专用**（按进程名找窗口），
> 不能直接复用；抽成独立模块可**单测**，也不把 Win32 细节塞进已经很重的 `main.js`。
> 模块职责单一：给一个 source id → 激活对应窗口 → 返回明确结果。

**对外接口**（由 M4 微调，但语义必须一致）：

```js
module.exports = {
  activateTargetWindow,   // (sourceId) => Promise<{ ok, activated?, error?, errorMsg? }>
  parseWindowHwnd        // (sourceId) => number|null   —— 纯函数，便于单测
};
```

**`parseWindowHwnd(sourceId)`**（纯函数，必须可单测）：
- 输入形如 `window:123456:0`
- 用正则 `/^window:(\d+):(\d+)$/` 解析 `XX` 部分
- 解析失败 / 不是 window 类型 / 句柄非法 → 返回 `null`
- **不得**对 `screen:` 类型返回句柄

**`activateTargetWindow(sourceId)`**：
1. `parseWindowHwnd` → 无效则返回 `{ ok:false, error:'invalid-source-id' }`
2. 非 Windows 平台 → 返回 `{ ok:false, error:'unsupported-platform' }`（本项目是 Windows 桌面端，但要有明确分支而不是崩）
3. 调 PowerShell（**沿用 `oauth.js` 的 spawn 风格**：`powershell.exe -NoProfile -NonInteractive -Command <script>`，
   `stdio: ['ignore','ignore','ignore']`, `windowsHide: true`）执行 Win32：
   - `ShowWindow(hwnd, 9)`（仅当窗口处于最小化时；否则跳过，避免多余副作用）
   - `BringWindowToTop(hwnd)`
   - `SetForegroundWindow(hwnd)`
   - **激活后再读一次 `GetForegroundWindow()` 校验**：等于目标 hwnd ⇒ 成功
4. 成功 → `{ ok:true, activated:true }`
5. 失败 → `{ ok:false, activated:false, error:'activate-failed', errorMsg: '...' }`
   （**必须能区分"句柄无效/窗口已关闭"与"Windows 拒绝了置前台请求"**）

**Win32 脚本要点**：
- 用 `Add-Type -TypeDefinition`（**不要**用文件里的 `@"..."@` 内联写法——已实测在 `-File` 模式下会解析失败；
  用变量 + `-TypeDefinition` 形式即可）
- 必须有**超时**保护（`child_process.spawn` 加 `kill` 兜底，或 `spawnSync` 的 `timeout` 选项）
- 脚本里所有 `Add-Type` / Win32 调用都要 try/catch，单个失败不能炸掉整个进程
- **不得**使用 `SetWindowPos` 改几何；**不得**对目标窗口调 `SetAlwaysOnTop` 之类的置顶属性
  （目标软件不是 Electron 窗口，本来也没有这个属性，但脚本里也不要出现任何置顶语义）

### 3.2 主进程接线（`electron/main.js`）

在 `chooseTargetCaptureSource()` 里，**拿到 `picked` 之后、`resolve` 之前**插入激活步骤：

```
candidates = listTargetCaptureSources(raw)
picked = await chooseCaptureSource(candidates)      // ← 用户选定（picker 已 close）
if (!picked) return { ok:false, error:'cancelled' }
activate = await activateTargetWindow(picked.id)     // ← 新增：激活目标窗口
if (!activate.ok) return { ok:false, error:'activate-failed', errorMsg: activate.errorMsg }
return { ok:true, source:{ id, name } }
```

**关键时序（任务书 §3.6 的核心要求）**：

- `chooseCaptureSource` 内部 `picker.close()` 发生在 `resolve(source)` **之后**
  （`main.js:6386-6391`：`resolve(source); if (!picker.isDestroyed()) picker.close();`）
  ⇒ **必须在 picker 完全关闭之后**再激活目标窗口，否则 picker 关闭时会把焦点还给 Rokit 主窗口，
  把刚激活的目标窗口又盖住。
- 因此 **M4 需要调整 `chooseCaptureSource` 的时序**，或在其 `resolve` 前确保 picker 已关闭。
  可选做法（由 M4 选一，理由写进报告）：
  - (a) 在 `onSelected` 里改成**先 `picker.close()`（并等 `closed` 事件）再 `resolve(source)`**；
  - (b) 在 `chooseTargetCaptureSource` 里 `await chooseCaptureSource(...)` 之后**再等一小段**（如等 picker 的 `closed`）再激活。
  - ⚠️ **注意**：`chooseCaptureSource` 是**共用**函数，AI demo 的 `setDisplayMediaRequestHandler` 也在用
    （`main.js:6749`）。改它的时序**会同时影响 AI demo 路径** ⇒
    **优先选 (a) 的最小改法，或在 `chooseTargetCaptureSource` 内做，不改动共用函数的对外语义**。
- 激活**必须发生在 recorder-controls 控制条 `show()`/`focus()` 之前**，否则控制条会抢焦点。
  当前顺序：`__manualStart` → `__manualShowControls()` → `__manualOpenCaptureStream()`（选窗）。
  ⇒ **M4 需要把 `__manualShowControls()` 移到选窗/激活之后**，否则控制条先显示再激活目标窗口，
  目标窗口会被控制条（`alwaysOnTop: true`）盖住或抢焦点。

### 3.3 Renderer（`index.html`）

1. `__manualOpenCaptureStream()`：选窗返回 `ok:false` 且 `error === 'activate-failed'` 时，
   返回**明确的中文错误**（例如「无法把目标窗口「XXX」切换到前台，录制未开始」）。
2. **不得**在激活失败时静默继续录制（任务书 §3.5）。
3. `__manualStart()`：`__manualShowControls()` 的调用时机**调整到选窗+激活成功之后**
   （即移到 `__manualOpenCaptureStream()` 成功之后、`__manualStartRecorder()` 之前）。
   - 这同时满足"控制条不抢焦点"和"控制条出现在目标窗口之上仍可操作"。
   - 控制条是 `alwaysOnTop: true` 的小窗口，**允许**它浮在目标窗口上方（用户要能点暂停/停止），
     但**不得**因此把目标窗口挤到后面或改变其几何。

### 3.4 明确禁止

| # | 禁止项 |
|---|---|
| F-1 | 用 `BrowserWindow.focus()` / `moveTop()` 激活**外部**目标窗口（无效，见事实 A） |
| F-2 | 给目标软件设置**任何置顶属性**（`setAlwaysOnTop` / `WS_EX_TOPMOST` 之类）——**前台激活 ≠ 永久置顶** |
| F-3 | 改目标窗口的尺寸 / 位置 / 缩放比例（不得调 `SetWindowPos` 改几何） |
| F-4 | 把 **Rokit 自身**窗口激活到目标软件前面（激活前必须校验目标句柄不是 Rokit 自有窗口） |
| F-5 | 激活失败时静默继续录制 |
| F-6 | 改动录屏编码 / 保存 / 视频处理逻辑（T-0 的 `demoSaveRecording` / `demoExportMp4` / mime 协商） |
| F-7 | 改动 T-0 的目标窗口选择候选过滤（`listTargetCaptureSources`）语义 |
| F-8 | 执行 `git commit` / `push` / `reset` / `checkout` / `stash` / `git clean` |

### 3.5 Rokit 自有窗口保护（对应 F-4）

激活前必须确认目标句柄**不是 Rokit 自己的窗口**：

- 复用 T-0 已有的 `listTargetCaptureSources()` 逻辑思路：用
  `BrowserWindow.getAllWindows()` 逐个 `getMediaSourceId()` 取出**自有窗口的 media source id 集合**，
  与要激活的 `sourceId` 比对；命中则**拒绝激活**并返回明确错误。
- 注意 `getMediaSourceId()` 对 Rokit 自有窗口返回的也是 `window:XX:1` 形式（`XX` 是 Electron 内部 id，
  **不是** Win32 HWND）⇒ **不能**只靠 `XX` 数字相等来判断，必须**比对完整 source id 字符串**。
- **最稳妥的做法**：在 `chooseTargetCaptureSource()` 里，激活前先确认 `picked.id` 属于
  `listTargetCaptureSources` 的输出（它已被过滤掉 Rokit 自有窗口）⇒ 天然安全。
  M4 若采用此法，需在报告里写明理由。

### 3.6 错误码约定

| error | 含义 | 用户可见提示（建议） |
|---|---|---|
| `invalid-source-id` | 源 id 格式无法解析出窗口句柄 | 「目标窗口标识无效，录制未开始」 |
| `unsupported-platform` | 非 Windows | 「当前系统不支持自动切换窗口，录制未开始」 |
| `activate-failed` | Win32 激活失败（含句柄已失效 / 系统拒绝） | 「无法把目标窗口「XXX」切换到前台，录制未开始」 |
| `cancelled` | 用户取消选择 | 沿用 T-0 文案「已取消选择目标窗口，录制未开始。」 |
| `no-target-window` | 无可选目标窗口 | 沿用 T-0 文案 |

---

## 4. 测试要求

### 4.1 新增测试文件 `ai-launch-master/tests/target-window-activate.test.js`

**纯函数 `parseWindowHwnd` 必须真跑**（不 mock）：

| # | 用例 | 期望 |
|---|---|---|
| P1 | `window:123456:0` | 解析出 `123456` |
| P2 | `window:123456:1`（当前进程） | 解析出 `123456` |
| P3 | `screen:0:0` | 返回 `null`（**不得**把屏幕当窗口激活） |
| P4 | 非法串（空 / `abc` / `window:xyz:0` / `window:123`） | 返回 `null` |
| P5 | 超大 / 负数 / 非数字 | 返回 `null` |

**激活链路用假依赖测**（spawn 假执行器，不真调 PowerShell、不激活任何窗口）：

| # | 用例 | 期望 |
|---|---|---|
| A1 | 激活成功 → 返回 `{ ok:true, activated:true }` | ✅ |
| A2 | 激活失败 → `{ ok:false, activated:false, error:'activate-failed' }` | ✅ |
| A3 | 无效 source id → `invalid-source-id`，**不 spawn** | ✅ |
| A4 | 非 Windows → `unsupported-platform`，**不 spawn** | ✅ |
| A5 | spawn 报错 / 超时 → 明确失败，**不抛未捕获异常** | ✅ |
| A6 | **生成的 PowerShell 脚本里不得出现 `SetAlwaysOnTop` / 置顶语义 / 改几何的 `SetWindowPos`** | ✅（源码断言） |

### 4.2 更新 `ai-launch-master/tests/target-app-recording.test.js`（T-0 的 15 条）

- `makeEnv` 的 `captureChooseTargetSource` 桩需要模拟"激活失败"场景；
- **新增**用例：
  | # | 用例 | 期望 |
  |---|---|---|
  | N8 | 选窗成功但**激活失败** → 明确报错，**不拉流、不开始录制** | ✅ |
  | N9 | 选窗 + 激活成功 → 正常开始录制，`chromeMediaSourceId` 仍是目标 id | ✅ |
- **既有 15 条必须全部保留**（条数不得减少，断言不得弱化）。

### 4.3 主进程接线断言（源码层）

- `main.js` 在选窗之后调用了激活函数（且**在 picker 关闭之后**）
- `activateTargetWindow` 在**激活前**校验目标不是 Rokit 自有窗口
- **`getDisplayMedia` 仍不存在**（`video-fps-cap` / `manual-recorder` 既有断言必须继续通过）
- 录屏编码 / 保存 / 视频处理通道未改（`demoSaveRecording` / `demoExportMp4` / mime 协商）

### 4.4 回归范围

```powershell
cd C:/workspace/rokit/ai-launch-master
npx vitest run tests/target-window-activate.test.js tests/target-app-recording.test.js tests/manual-recorder.test.js tests/ai-demo.test.js tests/video-fps-cap.test.js tests/ai-capture-smoke-v120.test.js tests/ai-scroll-capture-v120.test.js tests/manual-recording-retain.test.js --reporter=basic
```

**回归基线（实测，T-0 之后）**：
- 定向 8 文件（T-0 的 7 文件 + 新增 1）应 **≥ 92 + 新增用例数**，**0 失败**
- 全量：**3745 通过 / 67 失败 / 3816（4 skipped）** —— 失败数**不得增加**，
  失败文件集合不得出现录屏相关文件

> ⚠️ `tests/store.test.js` 的 23 条 + `tests/store-patch.test.js` 的 7 条 `better-sqlite3` ABI 失败
> 是**既有环境问题**（检查点 L-5），**不修、不算回归**。

---

## 5. 交付物

1. `electron/target-window-activate.js`（新模块）
2. `electron/main.js`（接线 + 时序调整）
3. `index.html`（错误提示 + 控制条显示时机）
4. `ai-launch-master/tests/target-window-activate.test.js`（新增）
5. `ai-launch-master/tests/target-app-recording.test.js`（更新：+N8/N9）
6. **实施报告** `Reports/ROKIT-TARGET-APPLICATION-RECORDING-002-IMPLEMENTATION-001.md`，必须含：
   - 实际改动文件清单（`git status --short` / `git diff --stat` 原始输出）
   - 每处改动的「为什么」
   - **picker 关闭 → 激活 → 录屏启动 的时序说明**（含选了 (a) 还是 (b)、理由）
   - **控制条显示时机调整**的说明与理由
   - **Rokit 自有窗口保护**的实现方式与理由
   - Win32 脚本内容（完整贴出）与超时保护说明
   - 测试命令 + **实际输出数字**
   - 已知限制与遗留问题（含"未做真机验证"）
   - **Git 状态**（确认未 commit / 未 push）

---

## 6. 停止条件

完成改动 + 测试 + 实施报告后**立即停止并汇报**，不接续其他任务。

遇到下列情况**停下并向 M3 报告**，不要自行扩大范围：
- 需要改动录屏编码 / 保存 / 视频处理逻辑
- 需要改动 `getDisplayMedia` 相关路径
- 需要改变 T-0 的目标窗口候选过滤语义
- 需要给目标窗口设置任何置顶属性才能达成效果
- 既有测试出现无法在"不弱化断言"前提下修正的冲突
- 需要引入新的第三方依赖（如 ffi / koffi）—— **优先用现有 PowerShell + Win32 路线**（与 `oauth.js` 一致）

---

*派发：M3 · 2026-12-17 · ROKIT-TARGET-APPLICATION-RECORDING-002*
