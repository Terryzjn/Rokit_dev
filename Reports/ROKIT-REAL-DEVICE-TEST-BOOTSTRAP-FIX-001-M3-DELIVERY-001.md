# 阶段 3～7 实机测试启动前修复 · 交付报告

> **任务**：`ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001`
> **执行者**：M3「m3-协调员」（M4 继续停用）
> **日期**：2026-12-26
> **状态**：✅ 修复完成并验证，等待用户开始第一批实机测试
> **未推送 Git · 未修改平台仓库 · 未重置管理员密码 · 未创建测试账号 · 未清理数据库**

---

## 1. 缺陷根因

### 1.1 主缺陷：`feedback:list` 通道重复注册

阶段 6 的 `electron/message-ipc.js` 注册了 `feedback:list`（**账号反馈工单**），
与旧版 AI 反馈的 `electron/feedback-ipc.js` 的 `feedback:list`
（**本地 AI 反馈分析**列表，按 `workId` 过滤）**同名**。

Electron 的 `ipcMain.handle` 对同一通道**只允许注册一次**，第二次注册抛：

```
App threw an error during load
Error: Attempted to register a second handler for 'feedback:list'
    at registerFeedbackIpc (C:\workspace\rokit\ai-launch-master\electron\feedback-ipc.js:43:11)
    at Object.<anonymous> (C:\workspace\rokit\ai-launch-master\electron\main.js:2219:1)
```

该异常发生在 **模块加载期**（`app.whenReady()` **之前**）⇒ 应用立即退出，
**窗口永不出现** ⇒ 实机测试完全无法开始。

### 1.2 第二个表现：preload 同名键静默覆盖

`electron/preload.js` 中 `feedbackList` 键**出现两次**：

| 行 | 定义 | 实际生效 |
|---|---|---|
| 40 | `feedbackList: (workId) => ... 'feedback:list'`（旧 AI 反馈） | ❌ 被覆盖 |
| 404 | `feedbackList: (payload) => ... 'feedback:list'`（阶段 6 账号反馈） | ✅ 生效 |

⇒ 旧 AI 反馈的 preload 入口**已被静默失效**（这是同一个缺陷的第二面）。

### 1.3 全量扫描结论

扫描全部 **173 个** `ipcMain.handle()` 注册点 ⇒ **仅此 1 处**通道重名。

### 1.4 旧 AI 反馈功能的有效调用方核对

| 调用方 | 引用数 | 说明 |
|---|---|---|
| `index.html` | **0** | 无界面入口 |
| `renderer-utils/*.js` | **0** | 无界面入口 |
| `electron/preload.js` | 5 个键 | 其中 `feedbackList` 已被阶段 6 覆盖 |
| `electron/store.js` | 3 个方法 | `upsertFeedback` / `listFeedback` / `listFeedbackClusters` —— **仍存在** |
| `tests/feedback-ipc.test.js` | 26 处引用 | **有行为测试覆盖** |

⇒ 该功能**当前无界面入口**，但**有 store 方法 + 行为测试**。
⇒ 因此采用**改名而非删除** —— 保留既有能力与测试覆盖，同时消除冲突。

---

## 2. 修改文件

### 2.1 修复代码（3 个文件）

| 文件 | 变更 |
|---|---|
| `ai-launch-master/electron/feedback-ipc.js` | 旧版 AI 反馈的 **5 个通道改名**到 `feedback:legacy-ai:*` 命名空间（新增并导出 `LEGACY_NS` 常量）；**行为逻辑零改动** |
| `ai-launch-master/electron/preload.js` | 旧 AI 反馈的 **5 个 preload 键改名**（`feedbackLegacyAiCollect` / `Analyze` / `List` / `ListClusters` / `Summarize`），消除同名键互相覆盖 |
| `ai-launch-master/tests/feedback-ipc.test.js` | **26 处**通道引用同步改名（测试覆盖**不减少**） |

### 2.2 新增测试（1 个文件）

| 文件 | 内容 |
|---|---|
| `ai-launch-master/tests/ipc-channel-uniqueness.test.js` | **9 项**针对性回归守卫（下表） |

| 用例 | 锁定内容 |
|---|---|
| R1 | **全仓 IPC 通道全局唯一**（静态扫描 + 命名空间常量解析） |
| R2 | 旧通道已改名到 `feedback:legacy-ai:*` |
| R3 | 阶段 6 的 `feedback:list` **原样保留**且来自 `message-ipc.js` |
| R4 | 阶段 6 其余 **8 个**通道仍全部注册 |
| R5 | preload 的 `window.api` 键**无重名** |
| R6 | 新旧两套反馈键并存且不重名 |
| R7 | 旧功能的 store 方法仍在（改名不删能力） |
| R8 / R9 | 消息中心调用链未受影响（走新语义、不引用旧键） |

### 2.3 新增 `.gitattributes`（顺带修复的既有不稳定失败）

**发现过程**：修复后全量回归出现 1 条新失败 `tests/p02-delete-side-fail-open.test.js` O1-T6。

| 证据 | 结论 |
|---|---|
| `git diff HEAD -- electron/main.js` = **0 行** | main.js **内容**未被本次修改触碰 |
| 在**纯 HEAD 检出**（无本次任何改动）的 worktree 上跑同一用例 → **同样失败** | 该失败**早已存在**，与本次改动无关 |
| 把工作区 `main.js` 转回 LF → **17/17 通过** | 根因 = 行尾 |
| Git 仓库里各版本 main.js **都是 LF**；工作区是 **CRLF** | `core.autocrlf=true` 在 checkout 时把 LF 转成 CRLF |

该用例断言 `electron/main.js` 中 `_collectVideoMappingOwners` 的**首行逐字不变**：
```js
expect(lines[0]).toBe('function _collectVideoMappingOwners(targetPath, excludeWorkId) {');
```
工作区是 CRLF 时该行末尾带 `\r` ⇒ 断言失败。
（项目还有一批「源码提取式」测试用 `new Function` 抠函数执行，同样对行尾敏感。）

⇒ **新增 `.gitattributes`**：源码类文件统一 `eol=lf`
（`*.js` `*.mjs` `*.cjs` `*.ts` `*.html` `*.css` `*.json` `*.md` `*.vue` `*.yml` `*.yaml`），
Windows 批处理保持 `eol=crlf`。

**效果**（已验证）：
- `git checkout -- electron/main.js` 后仍是 **LF** ⇒ 该用例稳定通过；
- `git status` 不再出现「整文件重写」假差异；
- **后续任何检出**都不会再出现该类失败。

### 2.4 阶段 6 消息中心的正确实现 —— **完全未改动**

`electron/message-ipc.js` **修改了 0 行**；`renderer-utils/message-center.js` **修改了 0 行**。
阶段 6 的 `feedback:list`（账号反馈工单）**原样保留**，仅旧 AI 反馈改名让路。

### 2.5 用户已有工作的保护

- 阶段 6 / 7 的**全部**功能代码**未触碰**。
- 本次仅修改上述 4 个文件 + 新增 2 个文件（`.gitattributes`、新测试）。
- 诊断期间的临时探针改动早已用 `git checkout --` 精确还原。
- **未修改**平台仓库、**未重置**管理员密码、**未创建**测试账号、**未清理**数据库。

---

## 3. 测试结果

### 3.1 新增测试

```
tests/ipc-channel-uniqueness.test.js    9/9 通过
```

### 3.2 受影响套件

| 套件 | 结果 |
|---|---|
| `tests/feedback-ipc.test.js`（旧 AI 反馈，改名后） | ✅ |
| `tests/message-feedback.test.js`（阶段 6 服务与 IPC） | ✅ |
| `tests/message-center-ui.test.js`（阶段 6 界面） | ✅ |
| `tests/oauth-ipc.test.js`（含「oauth 不注册 feedback:list」守卫） | ✅ |
| `tests/publish-event-reporting.test.js`（阶段 5） | ✅ |
| `tests/stage7-statistics.test.js`（阶段 7） | ✅ |
| **合计** | **161/161 通过** |

### 3.3 全量回归

| 项 | 值 |
|---|---|
| 文件数 | 171 |
| 用例数 | **4263 通过 / 66 失败 / 4 skipped** |
| 失败分布 | 与既有基线**逐文件完全一致**（`store` 23 ｜ `xiaohongshu-publisher` 18 ｜ `oauth-browser-launch` 7 ｜ `store-patch` 7 ｜ `producthunt-publisher` 3 ｜ `work-detail-new-work-reset` 3 ｜ `plan-scheduler-lifecycle` 1 ｜ `plan-simulation-safety` 1 ｜ `voice-engine-pages` 1 ｜ `works-multi-storage` 1 ｜ `youtube-final-video-publish` 1） |
| **本阶段净回归** | **0 条** |

★ 66 条失败全部是**既有**问题：`store` / `store-patch` 的 30 条为 `better-sqlite3` ABI
环境问题（项目纪律：不重建原生模块）；其余 36 条为既有 publisher / oauth / scheduler 失败。

### 3.4 语法检查

`node --check`：`feedback-ipc.js` / `preload.js` / `main.js` / `ipc-channel-uniqueness.test.js`
/ `feedback-ipc.test.js` —— 全部通过。

---

## 4. Electron 真实目录启动结果

### 4.1 启动命令（当前提权会话，验证用）

```powershell
cd C:\workspace\rokit\ai-launch-master
$env:ROKIT_USER_DATA = "<隔离目录>"     # 可选：隔离 userData
.\node_modules\electron\dist\electron.exe . --no-sandbox
```

### 4.2 启动日志

```
[2026-12-26 08:16:22] [INFO] [ai-voice] startup cleanup {"removed":0}
[2026-12-26 08:16:22] [INFO] [voice-profiles] init {"rootDir":"...\\voice-profiles"}
[2026-12-26 08:16:22] [INFO] [voice-engine] IPC mounted
Rokit 启动中...
[2026-12-26 08:16:22] [WARN] [startup] token integrity is Low (S-1-16-4096)：...（既有提示，非错误）
Rokit 已启动，版本 0.1.5
```

### 4.3 逐项核对

| 验证项 | 结果 |
|---|---|
| Electron 正常启动 | ✅ |
| 主进程初始化成功 | ✅ `[voice-engine] IPC mounted` |
| **5 个进程正常运行** | ✅ PID 504 / 2676 / 16108 / 21512 / 23680（工作集 49～157 MB） |
| `ready-to-show` 触发 | ✅ |
| 版本号正确 | ✅ `0.1.5` |
| ★ **消息中心 IPC 不再重复注册** | ✅ 日志中**无** `Attempted to register a second handler` |
| 无加载异常 | ✅ 无 `App threw an error during load` |
| 无未捕获异常 | ✅ 无 `uncaughtException` |
| 无 store / IPC 错误 | ✅ 日志中无 `TypeError: Cannot read properties of undefined` |

### 4.4 退出状态

- 进程由验证脚本在检查完成后**主动结束**（`Stop-Process`），**非异常退出**。
- 唯一残留提示是**既有**的 `token integrity is Low` 警告
  （`C:\workspace\rokit` 所在目录带低完整性标签 ⇒ `shell.openExternal` 无法自动调起浏览器，
  OAuth 会改走剪贴板手动粘贴）—— **与本次修复无关**，但实机测试 OAuth 流程时需知晓。

### 4.5 仍需的环境条件（非代码问题）

| 条件 | 说明 |
|---|---|
| **非提权会话**（推荐） | 本次验证在**提权 + High 完整性**会话下进行，**必须**加 `--no-sandbox`（Chromium 沙箱在提权会话下不可用，已实测所有 GPU 相关开关均无效）。<br>★ **非提权会话下无需任何参数**（沙箱与符号链接都可用）。 |
| 符号链接权限 | 单实例锁 `SingletonLock` 需**符号链接**；本会话该特权不可用（`AdjustTokenPrivileges` 成功但**不传递给子进程**）⇒ 非提权会话可自然解决。 |

⚠️ **本次执行环境无法建立普通非提权会话** ——
本机低权限账户（`QxcSandboxOnline*CN` 等）**无已知密码**，
且 `runas` / 计划任务均需凭据交互。
**未擅自修改任何系统安全配置**（`AllowSymlinkCreate` / `EnableDeveloperMode` / 本地安全策略
均**未改动**）。

---

## 5. Git 工作区状态

### 5.1 `C:\workspace\rokit`

| 项 | 值 |
|---|---|
| 分支 | `main` |
| HEAD | **`857897d`** `fix(ipc): 消除 feedback:list 通道重复注册（实机测试启动阻塞）` |
| 本次提交 | 1 个（6 个文件：4 改 + 2 新增） |
| 已跟踪文件工作区 | ✅ **干净**（`git status` 无 `M` / `MM`） |
| 推送 | ❌ **未推送**（本地领先 `origin/main`） |

提交内容：

```
A  .gitattributes                                          （新增）
M  ai-launch-master/electron/feedback-ipc.js
M  ai-launch-master/electron/preload.js
M  ai-launch-master/tests/feedback-ipc.test.js
A  ai-launch-master/tests/ipc-channel-uniqueness.test.js    （新增）
```

### 5.2 `C:\workspace\rokit-platform`

| 项 | 值 |
|---|---|
| HEAD | `501ec4a`（**未改动**） |
| 工作区 | ✅ 干净 |
| 推送 | 无远程配置 |

---

## 6. 是否可以开始第一批实机测试

### **结论：可以。代码侧已全部就绪。**

| 前置条件 | 状态 |
|---|---|
| ① `feedback:list` 重复注册修复 | ✅ **已完成**（`857897d`），真实目录启动已验证 |
| ② IPC 通道全局唯一守卫 | ✅ 已加（9 项测试），防回归 |
| ③ 阶段 6 消息中心功能完整 | ✅ **未改动**，161/161 测试通过 |
| ④ 阶段 1～7 无回归 | ✅ 净回归 **0 条** |
| ⑤ MySQL / Server / Admin | ✅ 运行中 / 可启动 |
| ⑥ 测试账号 | ⚠️ **仍需用户创建**（`rt_ops` / `rt_support` / `rt_user_a` / `rt_user_b`）—— 本任务按规则**未创建** |
| ⑦ `localadmin` 密码 | ⚠️ **需用户提供**（不可恢复） |
| ⑧ 非提权会话 | ⚠️ **需用户操作**（或在提权会话加 `--no-sandbox`） |

### 6.1 建议的启动方式

**方式 A（推荐，最接近真实用户环境）**：
用**非提权**的 Windows 账户 / 普通权限终端：

```powershell
cd C:\workspace\rokit\ai-launch-master
.\node_modules\electron\dist\electron.exe .
```

无需 `--no-sandbox`，且符号链接可用 ⇒ 单实例锁正常。

**方式 B（当前提权会话）**：

```powershell
cd C:\workspace\rokit\ai-launch-master
$env:ROKIT_USER_DATA = "$PWD\.bs3-tmp\ud-run"   # 隔离 userData，避免动到真实数据
.\node_modules\electron\dist\electron.exe . --no-sandbox
```

### 6.2 第一批测试项（11 项，S3-1～S4-4）

见 `Reports/ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001.md` §6 第一批 与 §7 第一节。

★ **注意**：第一次启动需建库 + 迁移，`ready-to-show` 实测约 **13 秒** ⇒ 请耐心等待 **15～30 秒**。

---

## 7. 遗留与建议

| # | 项 | 说明 |
|---|---|---|
| 1 | **token integrity is Low 警告** | `C:\workspace\rokit` 目录带低完整性标签 ⇒ `shell.openExternal` 无法自动调起系统浏览器，OAuth 改走剪贴板手动粘贴。<br>★ **实机测试阶段 3 的 OAuth 流程时需知晓**（不影响其它功能）。彻底解决需把应用移到未被标记的目录（如 `C:\Rokit`）—— **超出本任务范围，未执行**。 |
| 2 | **非提权会话** | 本次执行环境无法建立（无低权限账户凭据）⇒ 实机测试请用**非提权终端**，或方式 B 的 `--no-sandbox`。 |
| 3 | **`GameViewer` 虚拟显示器** | 4 个进程在跑 + 2 个虚拟显示器驱动 ⇒ 可能造成**窗口显示异常**（黑屏 / 位置错乱），干扰**视觉观察**。建议实机测试前退出。 |
| 4 | 平台仓库 | 本任务**未改动**，仍为 `501ec4a`。 |

---

*修复完成 · 等待用户开始第一批实机测试 · **未自动开始 40 项测试***
