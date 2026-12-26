# ROKIT-CLEANUP-S3-C2-BOOT-ABORT-IMPLEMENTATION-003

## 0. 本报告的性质与范围

**补充实施报告（第 3 号）**：S3-C2 的最后一项补修 ——
**JSON 数据无法恢复时，显示错误提示后必须阻止主窗口继续启动**，避免用户进入空数据界面。

| 项 | 状态 |
|---|---|
| 结论 | **完成** |
| 修改文件 | `electron/main.js`（生产代码）+ `tests/boot-store-guard.test.js`（测试，扩充） |
| `electron/store.js` | **未改动**（SHA 与上一轮结束时一致） |
| 范围外文件改动 | **无** |
| Git 写操作（提交 / 推送 / 发布） | **无** |
| Electron 主程序启动 | **无**（纯 Node / vm 沙箱 / 源码级断言） |

---

## 1. 问题与修复点

### 1.1 修复前

`electron/main.js` 在 `_storeBootState()` 判定 `json-recovery` 失败并弹出错误框后，
**仍继续执行**到 `createWindow()`（`whenReady` 回调内的第 6852 行）
⇒ 用户会看到一个**空数据界面**，并以为数据丢了。

### 1.2 修复后

```
app.whenReady().then(() => {
  ... store 初始化 ...
  var _bootState = _storeBootState(_storeInfo);
  if (_bootState.broken) {
    ... 记日志 ...
    _dlg.showErrorBox(_bootState.title, _errMsg);   // ① 先提示
    if (_bootState.kind === 'json-recovery') {
      bootAborted = true;                          // ② 置中止标记
      logger.error('[store] 启动中止：本地数据无法恢复，不创建主窗口', {...});
      app.exit(1);                                 // ③ 结束本次启动
      return;                                      // ④ 绝不走到 createWindow()
    }
  }
  ...
  createWindow();                                  // ← 被 ④ 阻断
});
```

---

## 2. 精确修改文件与关键逻辑

### 2.1 `electron/main.js` 的改动（4 处）

| 行（改后） | 位置 | 作用 |
|---|---|---|
| 175 | 模块级状态 | 新增 `let bootAborted = false;` —— 启动中止标记 |
| 317 | `createWindow()` 开头 | **最内层防线**：已中止 ⇒ 抛 `BOOT_ABORTED`，绝不创建窗口 |
| 492 | `ensureMainWindow()` 开头 | **事件路径防线**：已中止 ⇒ 返回 false（挡住 activate / second-instance 重建） |
| 6776 | 启动保护分支 | 错误框之后：置标记 → 记日志 → `app.exit(1)` → `return` |

### 2.2 ★ 为什么用 `app.exit(1)` 而不是 `app.quit()`

仓库已有明确先例与理由（`main.js` 文件头注释，单实例锁处）：

> `app.quit()` 会触发 `before-quit` → `cleanupAiVoiceFiles()` → 误删主实例正在使用的语音文件。
> `app.exit(0)` 不会触发 `before-quit` / `will-quit`。

本轮沿用同一选择（`app.exit(1)`），**不**用 `app.quit()`，
避免在存储故障时连带删除用户的语音文件。
（退出码用 `1` 而非 `0`：这是异常中止，不是正常退出。）

### 2.3 ★ 为什么用 `typeof bootAborted !== 'undefined' && bootAborted`

`tests/single-instance.test.js`（仓库既有测试）会把 `createWindow()` 与
`ensureMainWindow()` **从源码切出**，在 `vm` 沙箱里**单独执行** ——
那个沙箱只声明了 `mainWindow` / `mainWindowCreating` / `pendingMainWindowFocus`，
**没有声明 `bootAborted`**。

直接引用未声明的标识符会抛 `ReferenceError`（已实测确认），
导致该既有测试文件 23 条用例全部失败。

解法：用 `typeof` 安全读取。`typeof` 对未声明标识符安全（取值 `'undefined'`），
生产环境里 `bootAborted` 始终已声明（取值 `'boolean'`）。
**未削弱中止语义** —— 标志为 `true` 时条件依然成立（G-25 有反证断言）。

### 2.4 ★ 覆盖了**所有**窗口创建路径

| 路径 | 位置 | 是否被挡住 |
|---|---|---|
| 启动主路径 `createWindow()` | `whenReady` 回调内 | ✅ 被 `return` 直接跳过 |
| `ensureMainWindow()` | 模块级函数 | ✅ 新增 `bootAborted` 守卫 |
| `app.on('activate')` → `ensureMainWindow()` | `whenReady` 回调尾部 | ✅ 双重保障（注册被跳过 + 守卫） |
| `app.on('second-instance')` → `ensureMainWindow()` | 模块级 | ✅ 守卫生效 |
| `createWindow()` 直调 | `ensureMainWindow` 内部 | ✅ 函数开头守卫 |

### 2.5 ★ 中止前不触碰任何文件

中止分支体内**零**文件删除 / 改名 / 写盘调用
（G-19 断言该分支体内不含 `unlink` / `rmSync` / `renameSync` / `rmdirSync` / `writeFileSync`）。
正式文件、`.bak-*`、`.tmp-*` 原样保留；计划清理与调度器在中止前**根本不会执行**。

### 2.6 ★ SQLite 失败与正常启动**完全不受影响**

| 情形 | 行为 |
|---|---|
| SQLite 初始化失败（`kind='sqlite-init'`） | **保持原有行为不变** —— 仍弹原错误框、仍按原样继续启动（本轮**未**顺带改动） |
| JSON 恢复成功 | 正常启动，创建主窗口 |
| 全新安装 | 正常启动，创建主窗口 |

---

## 3. 测试结果

### 3.1 新增测试（G-17 ～ G-25，共 9 条）

文件：`tests/boot-store-guard.test.js`（由 16 条扩充为 **25 条**）

| 编号 | 断言 | 实测 |
|---|---|---|
| G-17 | ★ 中止分支位于 `createWindow()` 之前 | ✅ |
| G-18 | ★ 中止发生在错误框之后（先提示，再中止） | ✅ |
| G-19 | ★ 中止分支只针对 `json-recovery`；含 `bootAborted=true` / `app.exit(1)` / `return`；**不含** `app.quit()`；**不含**任何文件删除/改名/写盘 | ✅ |
| G-20 | ★ 中止后 `createWindow()` 与 `ensureMainWindow()` 都拒绝创建窗口（`BOOT_ABORTED` / `return false`） | ✅ |
| G-21 | ★ JSON 恢复失败 ⇒ 提示 + 中止 + 退出码 1，**不**创建主窗口 | ✅ |
| G-22 | ★ 恢复成功 ⇒ 正常启动（不中止、创建窗口、无提示） | ✅ |
| G-23 | ★ 全新安装 ⇒ 正常启动（不中止、创建窗口） | ✅ |
| G-24 | ★ SQLite 初始化失败 ⇒ 保持原有行为（不中止、不退出、仍弹原错误框） | ✅ |
| G-25 | ★ 标志未声明时（vm 沙箱）不抛 `ReferenceError`；反证：标志为 true 时条件成立 | ✅ |

### 3.2 测试手法

- 判定逻辑取自 **`main.js` 真实源码**（花括号配平切出 `_storeBootState`），不复制实现；
- `storeInfo()` 取自 **真实 `store.js`**（JSON 兜底模式，隔离临时目录）；
- G-17～G-20 / G-25 为**源码级断言**（只读 `main.js` 文本，不启动 Electron）；
- G-21～G-24 为**行为测试**：用真实 `storeInfo()` 产物驱动真实判定函数，
  以假 `app` 记录 `exit` / `quit` 调用 —— **不真正退出、不创建 BrowserWindow**；
- **不启动 Electron 主程序**、不 `require('electron')`、不访问真实 `userData` /
  生产数据库 / Keytar / OAuth / 用户文件。

### 3.3 测试运行结果

```bash
npx vitest run tests/boot-store-guard.test.js
```

```
✓ tests/boot-store-guard.test.js (25 tests) 62ms
Test Files  1 passed (1)
     Tests  25 passed (25)
```

### 3.4 直接相关测试文件的运行结果

```bash
npx vitest run tests/boot-store-guard.test.js tests/store-json.test.js \
  tests/single-instance.test.js tests/online-tts-ui-static.test.js \
  tests/online-tts-no-key-boot.test.js tests/work-video-reclaim.test.js \
  tests/plan-video-lifecycle.test.js tests/pubs-changed-notification.test.js
```

| 文件 | 结果 |
|---|---|
| `tests/boot-store-guard.test.js` | ✅ **25 passed**（本轮扩充 16 → 25） |
| `tests/single-instance.test.js` | ✅ **129 passed**（见 §3.5 的回归说明） |
| `tests/store-json.test.js` | ✅ 41 passed |
| `tests/plan-video-lifecycle.test.js` | ✅ 61 passed |
| `tests/pubs-changed-notification.test.js` | ✅ 22 passed |
| `tests/work-video-reclaim.test.js` | ✅ 31 passed |
| `tests/online-tts-ui-static.test.js` | ✅ 38 passed |
| `tests/online-tts-no-key-boot.test.js` | ✅ 11 passed |
| **合计** | ✅ **358 passed / 8 files** |

> 本轮**未重做全量基线**。`tests/store.test.js` 的 23 条**既有**失败
> （前两轮已用基线对照确认为改动前既存）与本轮无关，仍**未处理**。

### 3.5 ★ 一处**本轮引入又已修复**的回归（如实记录）

首次实现时，`createWindow()` / `ensureMainWindow()` 直接引用 `bootAborted`，
导致 `tests/single-instance.test.js` 的 **23 条**用例失败
（该文件把这两个函数切出后在 vm 沙箱里单独执行，沙箱未声明 `bootAborted`
⇒ `ReferenceError: bootAborted is not defined`）。

**修复方式**：改用 `typeof bootAborted !== 'undefined' && bootAborted`（见 §2.3），
**未修改** `tests/single-instance.test.js`（该文件在本轮**未改动**，SHA 与开始一致）。
修复后该文件 **129/129 全部通过**。

---

## 4. 剩余限制（如实列出）

| # | 限制 | 说明 |
|---|---|---|
| 1 | **未验证真实 GUI 弹窗与真实退出** | 按要求**未启动 Electron 主程序**。测的是**判定逻辑 + 接线 + 顺序**，**不是** `dialog.showErrorBox` 的真实呈现，也**不是**真实 `app.exit(1)` 的进程退出。 |
| 2 | **恢复成功 / 全新安装的"正常启动"未经 GUI 验证** | G-22 / G-23 验证的是"不进入中止分支、走到创建窗口这一步"，不等于真实 GUI 正常启动。 |
| 3 | **中止后用户仍需手动处理数据** | 弹窗告知数据目录与诊断方式，但 Rokit **不提供**"选择备份恢复"的 UI；恢复成功后仍**不主动写回**正式文件（直到下一次正常写入）。 |
| 4 | **`app.exit(1)` 退出码 1** | 属异常中止。是否有外部脚本依赖退出码（例如启动器把非 0 当作崩溃弹窗）**未验证**。 |
| 5 | **SQLite 初始化失败仍会继续启动（空库界面）** | **本轮按要求未顺带改动**该既有行为。若也需阻断 SQLite 失败，需单独授权。 |
| 6 | **断电持久性 / rename 原子性** | **本轮未涉及，也未声称**。前两轮 `-001` / `-002` 的同一限制继续适用。 |
| 7 | **恢复逻辑本身的进程级强杀覆盖** | 在 `tests/store-json.test.js`（第一轮已覆盖），本轮**未重复**。 |

---

## 5. Git 状态证据

### 5.1 开始基线

```
branch : main
HEAD   : 36be47fffa854e97b964e760eb1a697ccad51094
tracked modifications : electron/main.js, electron/store.js, electron/video-cache-cleanup.js,
                        electron/video-temp-cleanup.js, index.html,
                        tests/plan-video-lifecycle.test.js, tests/pubs-changed-notification.test.js,
                        tests/store-json.test.js, tests/store.test.js,
                        tests/video-cache-cleanup.test.js, tests/video-temp-cleanup.test.js
staged : 0
```

### 5.2 结束基线

```
branch : main
HEAD   : 36be47fffa854e97b964e760eb1a697ccad51094      ← 与开始一致
staged : 0                                             ← 与开始一致
tracked modifications : 同开始基线的 11 个文件，**列表完全一致**
```

### 5.3 ★ 未修改范围外文件的证据

| 证据 | 内容 |
|---|---|
| **tracked 改动列表比对** | 开始与结束的 `git diff --name-only` **完全相同的 11 个文件**；本轮只改其中 `electron/main.js`（+ 未跟踪的测试文件 `tests/boot-store-guard.test.js`），其余 **10 个字节未变**。 |
| **store.js 未改动** | SHA 与上一轮结束时**逐字一致**：`FF737429247E26F16A0C7EF7EA0E4580C099FD333828BD38AD5420970ABEAE93`。 |
| **既有测试未被改动** | `tests/single-instance.test.js` **本轮未修改**（§3.5 的回归是用**生产代码**修好的，不是改测试绕过）。 |
| **main.js 改动定位** | 4 处改动均以 `★ S3-C2` 标注（行 175 / 317 / 492 / 6776），**无其它 S3-C2 标记** ⇒ 无夹带改动。 |
| **HEAD 未变** | 开始 = 结束 = `36be47fffa854e97b964e760eb1a697ccad51094` ⇒ 无提交、无 checkout、无 reset、无 stash、无发布。 |
| **工作区既有改动保留** | 11 个既有 tracked 改动**全部保留**，未用 HEAD 版替换任何文件。 |

### 5.4 文件 SHA-256（结束）

| 文件 | SHA-256 |
|---|---|
| `electron/main.js` | `E0E3C7C5A9441E8BDB1C1C42E1D9A8D5ABBC6E6E58FB6EAB0CE3FDEB89D1C614` |
| `tests/boot-store-guard.test.js` | `C45FB545FD78F2019F15BD0C7AA3D3C52281EA57CFB5168FFF4031D60D366A10` |
| `electron/store.js`（未改动，沿用上一轮） | `FF737429247E26F16A0C7EF7EA0E4580C099FD333828BD38AD5420970ABEAE93` |

---

## 6. 本轮绝对未做的事

| 项 | 状态 |
|---|---|
| 修改 `electron/store.js` | **未发生** |
| 修改范围外文件 / 修改既有测试文件 | **未发生** |
| Git 写操作（add / commit / push / tag / publish） | **未发生** |
| 用 HEAD 版替换文件跑基线 | **未发生** |
| `checkout` / `reset` / `clean` / `stash` | **未发生** |
| 启动 Electron 主程序 / 创建窗口 | **未发生** |
| 访问真实 `userData` / 生产数据库 / Keytar / OAuth / 用户文件 | **未发生** |
| 重做全量测试基线 | **未发生**（只跑 8 个直接相关测试文件） |
| 声称验证了真实 GUI 弹窗 | **未声称** |
| 声称修复了断电持久性或 rename 原子性 | **未声称** |
| 删除 / 改名 / 覆盖正式文件、`.bak-*` 或 `.tmp-*` | **未发生** |
| 顺带改动 SQLite 初始化失败的既有行为 | **未发生**（按要求保持原样） |

---

## 7. 结论

**本轮完成。**

- JSON 数据无法恢复时：先弹「Rokit · 本地数据恢复失败」错误框，
  再置中止标记 → 记诊断日志 → `app.exit(1)` → `return`，
  **绝不创建主窗口**（用户不会进入空数据界面）。
- 所有窗口创建路径（启动主路径 / `ensureMainWindow` / `activate` / `second-instance`）
  **均被挡住**。
- 恢复成功、全新安装、SQLite 初始化失败：**行为均保持不变**。
- 中止前不删除 / 不改名 / 不覆盖任何文件；计划清理与调度器根本不会执行。