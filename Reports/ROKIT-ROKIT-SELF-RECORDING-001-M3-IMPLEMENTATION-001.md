# ROKIT-ROKIT-SELF-RECORDING-001 · 录屏窗口筛选：允许选择 Rokit 自身 · M3 实施与验收报告

> 任务：修复 Rokit 录屏功能的窗口筛选逻辑 —— 取消对 Rokit 自身窗口的排除
> 实施方：M3（协调员，M4 保持停用 → 编码由 M3 自行承担）
> 日期：2026-12-18
> 结论：✅ **完成**（自动化验收全绿；**Electron 真机点检缺口**见 §8 L-1）

---

## 1. 原问题定位

录屏选择窗口时，Rokit 自身窗口被**自动排除**。排除逻辑分两层：

| # | 层 | 位置 | 排除依据 |
|---|---|---|---|
| 1 | **候选过滤** | `electron/main.js` → `listTargetCaptureSources()` | ① `BrowserWindow.getAllWindows()` 收集自有窗口的 `getMediaSourceId()`，命中即排除；② 窗口**标题**匹配 `/rokit/i` 即排除 |
| 2 | **激活守卫** | `electron/target-window-activate.js` → `activateTargetWindow()` 的 F-4 保护 | `isOwnWindowSourceId(sourceId)` 为真即**拒绝激活**（返回 `activate-failed`） |

**双重排除的实际后果**：即使从第 1 层漏过，第 2 层仍会拦截；用户**无法**选择 Rokit 自身。

### 1.1 附带的两个**误伤**

| 现象 | 原因 |
|---|---|
| 记事本打开的文件名含 "rokit"（如 `rokit-notes.txt`）也会被排除 | 第 1 层的 `/rokit/i` 标题过滤**不区分窗口归属**，只要标题含 Rokit 就排除 |
| 排除依赖「标题不含 Rokit」这种间接推断 | `recorder-controls.js` 的注释写明：控制条标题「绝不能包含 Rokit」，否则会被当�� Rokit 自有窗口排除 —— 靠**巧合**而非**显式契约**保证不被录进画面 |

---

## 2. 用户决策（实施前确认）

| # | 议题 | 决策 |
|---|---|---|
| D-1 | **录屏控制条窗口**（悬浮置顶小窗，开始/暂停/停止按钮）是否也放进候选？ | **保留排除**。控制条是 `alwaysOnTop` 悬浮小窗，选它当录制目标会把控制条自己录进画面，且置顶会挡住被录内容 ⇒ 录出来必然不可用 |
| D-2 | 是否保留「标题含 Rokit」过滤？ | **一并取消**。该过滤不区分窗口归属，会误伤其它软件 |

---

## 3. 实际改动（4 个文件，只改必要代码）

### 3.1 `electron/main.js` —— `listTargetCaptureSources()`

```diff
-  const ownIds = new Set();
-  try { const wins = BrowserWindow.getAllWindows(); ... ownIds.add(getMediaSourceId()) ... } catch {}
   return list.filter(function (source) {
     if (!source || !source.id) return false;
     const id = String(source.id);
     if (id.indexOf('screen:') === 0) return false;
-    if (ownIds.has(id)) return false;                       // ← 删除：不再排除 Rokit 自有窗口
-    if (/rokit/i.test(name)) return false;                 // ← 删除：不再按标题误伤其它软件
+    if (name === RECORDER_CONTROLS_TITLE) return false;    // ← 新增：只排除录屏控制条
     return true;
   });
```

- 删除：`BrowserWindow.getAllWindows()` 依赖（**主进程选窗不再需要知道哪些是自有窗口**）。
- 删除：`/rokit/i` 标题过滤。
- 新增：**精确**排除录屏控制条（标题 `Recorder Controls`，与 `recorder-controls.js` 的 `CONTROLS_TITLE` 一致）。
- 保留：`screen:` 整屏排除、无 `id` 条目剔除、`screen` 之外的窗口类型不额外猜测。

> **常量位置**：控制条标题常量定义在**函数内部**，使该函数自包含
> （项目既有测试用「按函数块抽取源码」的方式驱动生产代码，模块级常量会落在抽取作用域之外）。

### 3.2 `electron/main.js` —— `chooseTargetCaptureSource()`

- F-4 守卫的**语义**从「不是 Rokit 自有窗口」改为「在候选列表内」。
  候选现在包含 Rokit 自身窗口 ⇒ **不再**把 Rokit 主窗口误判为非法。
- 错误提示从「疑似 Rokit 自有窗口」改为「疑似录屏控制条窗口」。
- 激活调用补传窗口名：`activateTargetWindow(pickedId, { sourceName: picked.name })`
  —— 供激活模块**精确识别控制条**（标题唯一且稳定）。

### 3.3 `electron/target-window-activate.js` —— 守卫改造

| 改动 | 说明 |
|---|---|
| `isRecorderControlsSourceId(sourceId, opts)` **新增** | 激活前的**唯一**拦截判据：① 窗口**标题**精确等于 `Recorder Controls`；② source id 兜底（**仅当**自有窗口集合里**只有**控制条一个时才按 id 拦截） |
| `isOwnWindowSourceId()` **保留** | 不再用于拦截，仅作为「哪些是自有窗口」的判定工具（对外导出兼容） |
| 错误文案 | 「目标是 Rokit 自有窗口，已拒绝激活」→「目标是录屏控制条窗口，已拒绝激活」 |
| `deps` 注入点 | 新增 `isRecorderControlsSourceId`（优先）；保留 `isOwnWindowSourceId` 兼容 |

> **为何 source id 兜底要加「自有窗口数量 > 1 就放行」的条件**：
> Rokit 自有窗口通常**不止**一个（主窗口 + 控制条 + 选择器 + 发布窗口…）。
> 只凭 id 无法区分「控制条」与「主窗口」⇒ 若不做此保护，**会误拦 Rokit 主窗口**，
> 等于没完成本任务。宁可放行（放行后录制画面里最多出现控制条，标题可辨），也不能拦掉用户明确选择的 Rokit 主窗口。

### 3.4 `electron/recorder-controls.js` + `index.html` —— 注释与文案

| 文件 | 改动 |
|---|---|
| `recorder-controls.js` | 注释从「标题故意不含 Rokit（靠巧合避免被排除）」改为「标题唯一稳定，主进程据此**精确识别并排除**控制条」。**窗口标题常量值未变**（仍是 `Recorder Controls`） |
| `index.html` | 注释更新（候选**包含** Rokit 自身窗口）；「未找到可录制的目标窗口」文案从「（只有 Rokit 自身窗口）」改为「（没有可捕获的窗口）」 |

---

## 4. 改动后的行为

| 场景 | 改动前 | 改动后 |
|---|---|---|
| 选择 Rokit 主窗口录制 | ❌ 候选里没有 | ✅ **可选择并正常录制 Rokit 界面** |
| 选择其它软件窗口 | ✅ | ✅ **完全不变** |
| 选择标题含 "rokit" 的**其它软件**窗口 | ❌ 被误伤 | ✅ 正常可选 |
| 选择录屏控制条窗口 | ❌ 被排除 | ❌ **仍被排除**（悬浮置顶，录进画面不可用） |
| 选窗后自动置顶目标窗口 | ✅ | ✅ **保留**（含 Rokit 自身窗口） |
| 整屏源 / 无 id 条目 | ❌ 已排除 | ❌ **仍排除** |
| 已销毁 / 不可见 / 无法捕获的窗口 | 由 `desktopCapturer.getSources` 天然不返回 | ✅ **不变**（本模块不再自行猜测） |

---

## 5. 测试结果

### 5.1 新增测试文件

`ai-launch-master/tests/rokit-self-recording.test.js`（**27 例**，驱动**真实生产代码**）：
`main.js` 的 `listTargetCaptureSources` / `chooseTargetCaptureSource`（按函数块抽取真实源码）
+ `target-window-activate.js`（直接 `require` 真实模块）。

覆盖 7 组：

| 组 | 内容 |
|---|---|
| 1 | 窗口选择列表**包含** Rokit 自身窗口（id 与名称均保留原样） |
| 2 | 用户**可以选择** Rokit 自身作为录制目标（返回该源 + 正常激活 + 带上窗口名） |
| 3 | 其它软件窗口的筛选与录制行为**保持不变** |
| 4 | 保留「选窗后自动置顶目标窗口」的交互（`waitForClose:true` + 选窗→激活顺序） |
| 5 | 其它必要的无效窗口过滤仍有效（控制条 / 整屏 / 无 id / 非数组 / 取消 / 存活探测 / 激活失败） |
| 6 | 激活模块只拦控制条、不拦 Rokit 主窗口 |
| 7 | renderer 侧不回退到任何默认窗口；整屏路径仍禁用 |

### 5.2 改写的既有测试

| 文件 | 改动 |
|---|---|
| `tests/target-app-recording.test.js` | ① 原「N1/N3 候选 = 其他软件窗口」→ 改为**新语义**（候选含 Rokit 自身 + 含 Rokit 的其它软件窗口，仅排除控制条）；② 原「N7 全是 Rokit 自身窗口 → no-target-window」→ 改为「**只有控制条**时 → no-target-window」；③ 原「T-4 F-4 疑似 Rokit 自有窗口」→ 改为「疑似**录屏控制条**窗口」；④ 原「T-3 无候选」数据改为控制条窗口；⑤ **新增** renderer 级用例：选 Rokit 自身 → 拉流 / 录制 / 停止 / 保存全流程正常 |
| `tests/target-window-activate.test.js` | ① F-4 用例改为「目标是**录屏控制条**」；② **新增**「Rokit 主窗口 → 允许激活」；③ **新增**「控制条按标题精确识别」；④ **新增**「自有窗口 > 1 时不按 id 拦截（防误拦 Rokit 主窗口）」；⑤ F-4 源码断言 `const ownCheck` → `const controlsCheck`；⑥ W1/W2 激活调用断言适配新签名 |

> **回归基线不减少**（项目纪律 C-6）：既有断言一条未删，只是把「旧的排除语义」改写为「新的允许语义」，
> 并**追加**了 8 条新断言（控制条识别、主窗口放行、id 兜底边界、renderer 全流程等）。

### 5.3 独立验收脚本（真实生产模块）

`m3-verify-rokit-self-recording.cjs`（真实 `main.js` 源码抽取 + 真实 `target-window-activate.js` 模块）：

```
PASS = 22   FAIL = 0
```

覆盖 6 个场景：候选含 Rokit 自身 / 可选可激活（含 `sourceName` 传递、`waitForClose`）/ 其它软件不变 /
无效窗口过滤仍在 / 激活模块只拦控制条 / 取消与激活失败行为不变。

### 5.4 录屏相关测试文件汇总

| 文件 | 用例 | 结果 |
|---|---|---|
| `tests/target-app-recording.test.js` | 24 | ✅ |
| `tests/target-window-activate.test.js` | 23 | ✅ |
| `tests/rokit-self-recording.test.js` | 27 | ✅ |
| `tests/manual-recorder.test.js` | 37 | ✅ |
| **合计** | **111** | ✅ **111/111 全绿** |

### 5.5 全量回归

| 指标 | 基线（检查点 P-3b） | 本次实测 | 判定 |
|---|---|---|---|
| 测试文件 | 153 | **154** | +1（新文件） |
| 用例总数 | 3958 | **3991** | **+33** |
| **失败用例** | **66** | **66** | ✅ **0 新增回归** |
| 失败文件 | 11 | 11 | ✅ 完全一致 |
| 通过 | 3888 | 3921 | +33 |
| 跳过 | 4 | 4 | 一致 |

**逐文件失败分布与基线逐项吻合**：`store` 23 ｜ `xiaohongshu-publisher` 18 ｜ `oauth-browser-launch` 7 ｜
`store-patch` 7 ｜ `producthunt-publisher` 3 ｜ `work-detail-new-work-reset` 3 ｜ `plan-scheduler-lifecycle` 1 ｜
`plan-simulation-safety` 1 ｜ `voice-engine-pages` 1 ｜ `works-multi-storage` 1 ｜ `youtube-final-video-publish` 1。

---

## 6. 验收重点逐条对照

| 验收重点 | 结果 | 证据 |
|---|---|---|
| 选择 Rokit 自身窗口，可以正常录制 Rokit 界面 | ✅ | 新测试组 1/2（候选含 Rokit + 可选可激活）+ renderer 全流程用例（拉流用 `ROKIT_SOURCE.id`、启动/停止/保存正常） |
| 选择其他软件窗口，仍然可以正常录制 | ✅ | 新测试组 3 + 既有 N2/N3/N4 用例全绿 |
| 不影响原有录屏启动、停止和文件保存功能 | ✅ | N4（暂停/继续/停止/保存，`sourceType=MANUAL_RECORDING`）等既有用例全绿；`demo:save-recording` / `demo:export-mp4` 通道**零改动**（W5 断言通过） |

---

## 7. 改动范围核对

| 允许范围 | 本次实际改动 |
|---|---|
| 录屏窗口筛选相关模块 | ✅ `electron/main.js`（选窗逻辑）、`electron/target-window-activate.js`（激活守卫）、`electron/recorder-controls.js`（注释） |
| 相关设置/UI | ✅ `index.html`（注释 + 一处错误文案） |
| 对应测试 | ✅ `tests/rokit-self-recording.test.js`（新）、`tests/target-app-recording.test.js`（改写+新增）、`tests/target-window-activate.test.js`（改写+新增） |

**未触碰**：`electron/wechat.js`、`electron/wechat-credential-store.js`、`electron/wechat-credentials-ipc.js`、
`electron/preload.js`、`electron/store.js`、`electron/ai-demo.js`、数据库与 schema、其它业务功能、
凭据加密相关全部代码（上一任务成果保持原样）。

**边界遵守**：未改无关业务；未引入新依赖；未修改用户数据；无 Git 写操作；未安装/升级任何软件；M4 保持停用且未被调用。

---

## 8. Git 状态与遗留

### 8.1 Git

| 项 | 状态 |
|---|---|
| 分支 | `main` |
| HEAD | **`30d67d0`**（未变，**全程无 commit / push / reset / stash / checkout**） |
| `git stash list` | 空 |
| 本任务修改 | `electron/main.js`、`electron/target-window-activate.js`、`electron/recorder-controls.js`、`index.html`、`tests/target-app-recording.test.js`、`tests/target-window-activate.test.js` |
| 本任务新增（未跟踪） | `tests/rokit-self-recording.test.js` |

### 8.2 遗留限制

| # | 限制 | 说明 |
|---|---|---|
| **L-1** | **Electron 真机点检未做** | 本机 Electron **无法启动**（退出码 `-2147483645`，与本改动**无关** —— 已用**最小无关 Electron 主进程**复现同样退出码，属检查点 P-5 记录的既有环境限制）。**需人工冒烟**：启动 Rokit → 手动录屏 → 选窗列表中确认 ① 能看到 Rokit 主窗口、② 选中后能正常录制 Rokit 界面、③ 选不到录屏控制条、④ 选其它软件仍正常。 |
| L-2 | 录屏控制条窗口仍被排除 | 用户决策 D-1。它是 `alwaysOnTop` 悬浮小窗，选它会把控制条录进画面且遮挡内容。 |
| L-3 | 激活模块的 id 兜底在「自有窗口只有 1 个」时才生效 | 正常运行时自有窗口恒 > 1 ⇒ 实际拦截靠**标题**精确匹配。该兜底是为「测试/异常场景下自有窗口只有一个」准备的保守分支。 |
| L-4 | 录 Rokit 自身时，控制条仍会浮在 Rokit 窗口之上 | 控制条是独立置顶窗口，录制 Rokit 主窗口时它可能出现在画面内。这是「保留控制条功能」的既有设计，不属本任务范围。 |

---

## 9. 验收结论

| 要求 | 结论 |
|---|---|
| 1. 取消对 Rokit 自身窗口的排除 | ✅ 候选过滤 + 激活守卫**两层**同时取消 |
| 2. 窗口选择列表必须包含 Rokit 自身窗口 | ✅ 已实测断言（含 id 与名称） |
| 3. 用户可以选择 Rokit 自身作为录制目标，正常录制 Rokit 界面 | ✅ 已实测（选中 → 激活 → 拉流 → 录制 → 停止 → 保存全流程） |
| 4. 其他软件窗口的筛选和录制行为保持不变 | ✅ 已实测；另**修复**了「标题含 Rokit 的其它软件被误伤」的附带缺陷 |
| 5. 保留现有窗口选择后自动置顶目标窗口的交互 | ✅ 已实测（`waitForClose:true` + 选窗→激活顺序 + Rokit 自身同样会被置顶） |
| 6. 不因此取消其他必要的无效窗口过滤 | ✅ 整屏 / 无 id / 控制条 / 已销毁·不可见·无法捕获（由 `desktopCapturer` 天然不返回）**全部保留** |

**结论：✅ 通过。** 自动化验收 111/111 + 独立脚本 22/22 + 全量回归 0 新增失败。
**唯一遗留**：L-1 Electron 真机点检需人工冒烟。

本任务完成后已停止，未接续其他开发任务。
