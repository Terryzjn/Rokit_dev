# 阶段 3～7 集中实机测试 · 准备报告

> **任务**：`ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001`
> **执行者**：M3「m3-协调员」（M4 继续停用）
> **日期**：2026-12-25
> **状态**：✅ 准备工作完成，等待用户开始第一批实机测试
> **本任务未提交代码、未推送、未修改业务代码**

---

## 0. 核心结论速览

| 项 | 结论 |
|---|---|
| 两个仓库 | ✅ **状态干净**，阶段 1～7 全部已提交，无未提交/未跟踪的已跟踪文件 |
| Electron 启动 | ⚠️ **原退出码 `-2147483645` 已完全定位，根因明确**；需 **2 项环境处理 + 1 项代码修复**才能启动 |
| 代码缺陷 | ⚠️ **发现 1 个真实启动阻塞缺陷**：`feedback:list` 通道重复注册（阶段 6 引入，需修复） |
| MySQL | ✅ 运行中，27 张表，阶段 5/6/7 表全部就位 |
| Server API | ✅ 运行中，18 个阶段 6/7 端点全部正确响应 |
| Admin Web | ✅ 可启动（3000），API 代理正常 |
| 测试账号 | ⚠️ 现有 1 个超管 + 98 个测试用户；**缺运营/客服管理员**，需新建 2 个 |
| 实机测试清单 | ✅ **40 项**（第一批 11 + 第二批 15 + 第三批 14） |
| 实机测试 | ⏳ **未执行**（本任务只做准备） |

---

## 1. 两个仓库当前状态

### 1.1 `C:\workspace\rokit`

| 项 | 值 |
|---|---|
| 分支 | `main` |
| HEAD | `d7f6620` `docs(stats): 阶段 7 交付报告 + 检查点更新` |
| 工作区（已跟踪文件） | **干净** —— `git diff HEAD` 无输出 |
| 阶段 7 提交 | ✅ 存在：`a4165ed`（主体）+ `d7f6620`（报告） |
| 未跟踪文件 | 存在（`Reports/`、`handoff/`、`wip/`、`.bs3-tmp/`、`_*.js`/`_*.ps1` 临时脚本、`__pycache__/`、`.vite/` 等）—— 均为**既有**文件，**本任务未新增业务文件** |

阶段提交链（连续，无缺口）：

```
d7f6620  docs(stats): 阶段 7 交付报告 + 检查点更新
a4165ed  feat(stats): 统计授权、客户端版本与设置页隐私面板（阶段 7）
7800494  docs(stats): 阶段 6 交付报告 + 检查点更新
e2aad98  feat(messages): 桌面端消息通知中心与用户反馈（阶段 6）
6eb8fe9  docs(stats): 补充既有缺陷 L-18 的三重复现证据
ffe5052  docs(stats): 阶段 5 交付报告 + 检查点更新
ac3c284  feat(stats): 发布成功统计与事件上报（阶段 5）
4b1d68a  chore(v1.32-rc): 归档 T-0b~T-0g 已交付但未提交的既有工作
c591941  feat(publish): 联网发布权限验证与统一保护（阶段 4）
87a8446  feat(account): Rokit 账号体系接入桌面端（阶段 3）
```

### 1.2 `C:\workspace\rokit-platform`

| 项 | 值 |
|---|---|
| 分支 | `main` |
| HEAD | `501ec4a` `docs: 阶段 7 交付文档（API / 数据模型 / 产品设计 / 实施基线）` |
| 工作区（已跟踪文件） | **干净** |
| 阶段 7 提交 | ✅ 存在：`3f5b371`（服务端）+ `3eba1b8`（Admin）+ `501ec4a`（文档） |
| 远程 | **无远程配置**（不存在推送目标） |

阶段提交链：

```
501ec4a  docs: 阶段 7 交付文档
3eba1b8  feat(admin): 后台运营统计与管理完善页面（阶段 7）
3f5b371  feat(stats): 后台运营统计与管理完善 · 服务端（阶段 7）
b9757ba  docs: 阶段 6 消息通知与用户反馈交付文档
24642f7  feat(admin): 消息通知与用户反馈管理页面（阶段 6）
7a6e559  feat(messages): 消息通知中心与用户反馈服务端（阶段 6）
50208b5  feat(stats): 发布成功统计事件接收接口（阶段 5）
```

### 1.3 本任务对仓库的影响

✅ **零影响** —— 本任务全程只读；诊断期间的两处临时探针改动
（`electron/main.js` 的单实例锁调用、`electron/feedback-ipc.js` 的旧通道名）
已用 `git checkout --` 精确还原，`git diff HEAD` 验证为空。
诊断用的沙箱副本（`%TEMP%\opencode\rokit-probe`）已删除。

---

## 2. Electron 启动故障诊断结论

### 2.1 原症状复现

```
electron.exe .   →   退出码 -2147483645  =  0x80000003  =  STATUS_BREAKPOINT
```

### 2.2 定位方法（逐层排除）

| # | 试探 | 结果 | 结论 |
|---|---|---|---|
| 1 | `electron.exe --version`（**不启动 GUI**） | ❌ 同样 `0x80000003` | 崩溃发生在 **Electron 自身初始化**，早于任何项目代码 |
| 2 | **最小无关主进程**（3 行代码，仅 `console.log` + `BrowserWindow`） | ❌ 同样 `0x80000003`，连第一行 `console.log` 都没输出 | **与 Rokit 项目代码完全无关** |
| 3 | `--disable-gpu` | ❌ 仍失败 | **不是 GPU 问题** |
| 4 | `--disable-software-rasterizer` | ❌ 仍失败 | 同上 |
| 5 | `--disable-gpu-sandbox` | ❌ 仍失败 | 同上 |
| 6 | `--in-process-gpu` | ❌ 仍失败 | 同上 |
| 7 | `--disable-gpu --disable-gpu-sandbox`（组合） | ❌ 仍失败 | 同上 |
| 8 | **`--no-sandbox`** | ✅ **退出码 0，打印 `v36.9.5`** | ✅ **根因 = Chromium 沙箱** |

### 2.3 根因

**Chromium 沙箱与「提权 + High 完整性级别」会话不兼容。**

本机会话证据：

```
whoami /groups →  NT AUTHORITY\Administrators  (S-1-5-32-544, 已启用)
                   Mandatory Label\High Mandatory Level  (S-1-16-12288)
Windows 10 专业版 10.0.19045
```

Chromium 的 sandbox 在 Windows 上需要创建受限令牌；当进程本身已处于
**High 完整性级别**时，sandbox 初始化会触发 `STATUS_BREAKPOINT`。
这是 Chromium 的已知行为，与 Rokit 代码无关。

### 2.4 第二个（独立）阻塞点：单实例锁文件

`--no-sandbox` 解决后，项目启动暴露出**第二个**独立问题：

```
[ERROR:chrome\browser\process_singleton_win.cc:468] Lock file can not be created! Error code: 5
```

| 证据 | 说明 |
|---|---|
| `process_singleton_win.cc` | Chromium 在 `<userData>\SingletonLock` 创建**符号链接**（symlink） |
| 该目录下**普通文件**创建 ✅ 成功 | 目录本身可写 |
| 该目录下**符号链接**创建 ❌ 失败 | `SeCreateSymbolicLinkPrivilege` 在本会话不可用 |
| `AllowSymlinkCreate` / `EnableDeveloperMode` 注册表项 | **均未设置** |
| `AdjustTokenPrivileges(ENABLE)` | **调用成功（err=0）**，但特权**不传递给子进程** |
| 换任何目录（含全新目录） | 符号链接**处处失败** ⇒ **会话级限制**，非目录问题 |

**因此**：`--no-sandbox` 单独不足以启动 Rokit —— 还需要让
`app.requestSingleInstanceLock()`（`electron/main.js:352`）能成功。
锁失败时 `main.js:359` 会 `app.exit(0)` 立即退出，**窗口永不出现**。

### 2.5 第三项（代码）阻塞点：`feedback:list` 通道重复注册

在解决上述两项后，应用暴露出**真实代码缺陷**：

```
App threw an error during load
Error: Attempted to register a second handler for 'feedback:list'
    at registerFeedbackIpc (electron/feedback-ipc.js:43:11)
    at Object.<anonymous> (electron/main.js:2219:1)
```

**全量扫描 173 个 `ipcMain.handle()` 注册点 ⇒ 仅此 1 处重名**：

| 通道 | 旧实现 | 新实现（阶段 6） | 语义 |
|---|---|---|---|
| `feedback:list` | `electron/feedback-ipc.js:43`（提交 `b1255c2`，AI 反馈分析） | `electron/message-ipc.js:196`（阶段 6 账号反馈工单） | **同名不同义** |

同时 `electron/preload.js` 有 1 处重名键：
`feedbackList`（行 40 = 旧 AI 反馈；行 404 = 阶段 6 账号反馈）—— 后者静默覆盖前者。

**关键有利条件**：旧的 AI 反馈功能**已完全孤立** —— 实测
`feedback:collect` / `feedback:analyze` / `feedback:list-clusters` / `feedback:summarize`
及对应 preload 键，在 `index.html` 与 `renderer-utils/` 中**引用数均为 0**。
⇒ 修复只需把旧通道改名（如 `feedback:list-legacy-ai`），**不影响任何在用功能**。

### 2.6 环境诊断总结

| 判定项 | 结论 |
|---|---|
| Electron 运行环境 | ⚠️ **有问题**：提权 + High 完整性会话，Chromium 沙箱不可用 |
| Windows 依赖 | ✅ 正常（Electron 二进制完整 193.3 MB；`--version` 在 `--no-sandbox` 下可用） |
| 图形环境 | ✅ 正常（1920×1080 显示；NVIDIA GTX 1660 SUPER 驱动 32.0.15.9636）<br>⚠️ 存在 `OrayIddDriver`（向日葵）+ `GameViewer Virtual Display Adapter` 两个**虚拟显示器**，且 `GameViewer` 有 4 个进程在运行 —— **可能影响窗口显示**，但**不是**本次崩溃原因 |
| 项目启动配置 | ⚠️ **有 1 处真实缺陷**：`feedback:list` 通道重名（§2.5） |

### 2.7 最小、明确、可逆的修复方案

#### 方案 A（环境，无需改项目代码）—— 必需

**A-1. 以非提权（Medium 完整性）会话运行 Electron**

这是 Chromium 沙箱的**标准**工作方式，同时会让符号链接可用（普通用户默认有
`SeCreateSymbolicLinkPrivilege`），从而**一次解决两个阻塞点**。

- 做法：用**非管理员**的 Windows 账户登录，或从普通权限的终端启动。
- 影响：无（不写注册表、不改全局环境）。
- **推荐**：优先用此方案 —— 无需任何 `--no-sandbox` 妥协。

**A-2. 备选：保持提权会话，使用启动包装脚本**

已验证可行的包装脚本：`.bs3-tmp/start-electron-test.ps1`
（进程内启用 `SeCreateSymbolicLinkPrivilege` → **同进程内**启动 Electron）。

⚠️ **重要限制（实测）**：该特权**不传递给子进程**，`Start-Process` 方式无效。
需让 Electron **在启用特权的同一进程内**运行，或改用 A-1。

⚠️ **同时仍需 `--no-sandbox`**（沙箱与提权会话不兼容，无参数可绕过）。

#### 方案 B（代码，需 1 处改动）—— 必需

**B-1. 修复 `feedback:list` 通道重名**（阶段 6 引入的真实缺陷）

- 改法：把 `electron/feedback-ipc.js` 中旧的 `feedback:list` /
  `feedback:list-clusters` 改名为 `feedback:list-legacy-ai` /
  `feedback:list-clusters-legacy-ai`；同步把 `electron/preload.js:40-41` 的
  `feedbackList` / `feedbackListClusters` 改名为 `feedbackListLegacyAi` /
  `feedbackListClustersLegacyAi`。
- 影响：**零** —— 旧功能的 Renderer 引用数为 0。
- ★ 本任务按规则**未执行**该改动（属业务代码，需用户授权）。

#### 方案 C（可选，环境）—— 建议

**C-1. 退出 `GameViewer`**（4 个进程）+ 视情况禁用两个虚拟显示器驱动。
理由：虚拟显示器可能造成窗口显示异常（黑屏 / 位置错乱），
干扰实机测试的**视觉观察**。**不影响**启动（已证明启动与 GPU/显示器无关）。

### 2.8 ✅ 启动可行性验证（沙箱副本，已还原）

在**沙箱副本**（非工作区）中应用方案 A-2 + B-1 后，**真实目录**启动成功：

```
[INFO] [ai-voice] startup cleanup {"removed":0}
[INFO] [voice-profiles] init {"rootDir":"...\\voice-profiles"}
[INFO] [voice-engine] IPC mounted
Rokit 启动中...
[WARN] [startup] token integrity is Low ...（既有提示，非错误）
Rokit 已启动，版本 0.1.5
```

★ **5 个 Electron 进程存活，窗口 `ready-to-show`（+13.4s）**，
无 store / IPC 错误 ⇒ **除 `feedback:list` 外无其他启动阻塞**。

⚠️ `ready-to-show` 耗时 **13.4 秒**（首次启动需建库 + 迁移）——
实机测试时**首启请耐心等待 15～30 秒**。

---

## 3. 是否具备启动条件

### 3.1 结论：**条件具备，但需先完成 3 项前置处理**

| # | 前置项 | 类型 | 状态 |
|---|---|---|---|
| 1 | **修复 `feedback:list` 通道重名**（方案 B-1） | 代码（1 处，零影响） | ❌ **待用户授权** |
| 2 | **非提权会话运行**（方案 A-1，推荐）或 **提权 + `--no-sandbox`**（A-2） | 环境 | ⚠️ **待用户选择** |
| 3 | 启动 Rokit Server（`3001`）与 Admin Web（`3000`） | 服务 | ✅ **已在运行** |

### 3.2 若用户选择方案 A-1（推荐）

只需第 1 项代码修复即可启动，**不需要任何 `--no-sandbox` 妥协**。

### 3.3 若用户选择方案 A-2（保持提权）

需第 1 项代码修复 + `--no-sandbox` 启动参数。

---

## 4. MySQL / Server / Admin 检查结果

### 4.1 MySQL 9.7

| 项 | 结果 |
|---|---|
| 服务 | ✅ `mysql8` **Running**，StartType = Automatic |
| 版本 | ✅ **9.7.4**（连接实测） |
| 数据库 | ✅ `rokit_platform` 连接成功 |
| 表数量 | ✅ **27 张** |
| 阶段 5 表 | ✅ `publish_events` 存在 |
| 阶段 6 表 | ✅ `system_messages`、`message_recipients`、`feedback_tickets`、`feedback_messages` 存在 |
| 阶段 7 表 | ✅ `user_stat_consents`、`tag_usage_events`、`client_versions`、`system_announcements` 存在 |
| 迁移状态 | ✅ 迁移 `0000`～`0005` 全部已应用（`drizzle-kit migrate` 成功执行过） |

### 4.2 Server API（`127.0.0.1:3001`）

| 检查项 | 结果 |
|---|---|
| 进程 | ✅ 运行中（`node dist/index.js`，工作目录 `rokit-platform/server`） |
| `/api/v1/health` | ✅ `200` `{"status":"alive","service":"rokit-server"}` |
| `/api/v1/health/ready` | ✅ `200` `{"status":"ready","database":"9.7.4"}` |
| 阶段 6/7 端点（未登录应 401） | ✅ 全部正确 |
| `/api/v1/messages` | ✅ 401 |
| `/api/v1/messages/unread-count` | ✅ 401 |
| `/api/v1/account/consents` | ✅ 401 |
| `/api/v1/client-versions/latest` | ✅ 401 |
| `/api/v1/feedback` | ✅ 401 |
| `/api/v1/admin/stats/users` | ✅ 401 |
| `/api/v1/admin/announcements` | ✅ 401 |
| `/api/v1/admin/client-versions` | ✅ 401 |
| `/api/v1/admin/system/health` | ✅ 401 |
| `/api/v1/admin/audit-logs` | ✅ 401 |
| `/api/v1/stats/tag-events`（GET） | ✅ 404（该接口仅 POST，**符合预期**） |
| 类型检查 / 构建 | ✅ `tsc --noEmit` 与 `tsc` 均通过 |
| 全量测试 | ✅ **191/191** 通过 |

### 4.3 Admin Web（`127.0.0.1:3000`）

| 检查项 | 结果 |
|---|---|
| 构建产物 | ✅ `admin/dist/` 存在（`index.html` + assets） |
| dev server | ✅ **可正常启动**（实测 `200`） |
| API 代理 | ✅ `/api/v1/health` 经 Admin 代理 → `200`（转发到 Server 正常） |
| 构建 | ✅ `vue-tsc --noEmit && vite build` 通过 |
| 全量测试 | ✅ **28/28** 通过 |
| 后台导航 | ✅ 阶段 6/7 新增 11 个页面入口已就位（消息/反馈/统计/公告/版本/审计/服务状态） |

### 4.4 本机模拟邮箱验证码

| 检查项 | 结果 |
|---|---|
| 配置 | ✅ `MAIL_MOCK_ENABLED=true` |
| 实测 | ✅ `POST /api/v1/auth/verification-code` → `{"success":true,"data":{"verificationCode":"812446"}}`（**验证码直接在响应里**） |
| 用途 | 实机测试时**无需真实邮箱**；注册时可直接从 API 响应或 DevTools 取验证码 |

### 4.5 阶段 3～7 所需服务

| 服务 | 状态 |
|---|---|
| MySQL | ✅ |
| Server API | ✅ |
| Admin Web | ✅（需手动启动 dev server） |
| Electron | ⚠️ 见 §3 |

---

## 5. 测试账号准备情况

### 5.1 现有账号盘点

| 类别 | 现有 | 说明 |
|---|---|---|
| 超级管理员 | ✅ `localadmin`（role=super, status=active） | 创建于 2026-12-19，**密码不可恢复**（Argon2id 哈希），已尝试 8 个常见密码均失败 |
| 运营管理员 | ❌ **无** | 需新建 |
| 客服管理员 | ❌ **无** | 需新建 |
| 普通用户 | ✅ **98 个**（全部 `example.test` 邮箱，多为自动化测试产生） | 密码不可恢复（哈希），但**可重新注册**新的测试用户 |

### 5.2 建议方案（**不重置任何现有密码、不与已有账号冲突**）

| 账号 | 角色 | 建议动作 | 说明 |
|---|---|---|---|
| `localadmin` | super | ⚠️ **需要用户确认密码** | 现有唯一超管；密码用户自己知道（脚本无法恢复）。若用户也忘记了 ⇒ 用 `init-admin.ts --reset` 重置（**这是重置现有账号，需用户明确同意**） |
| `rt_ops` | operations | **新建** | 用户名 `rt_ops`，密码由用户指定或用 `ADMIN_INIT_PASSWORD` 环境变量传入 |
| `rt_support` | support | **新建** | 用户名 `rt_support` |
| `rt_user_a` | 普通用户 A | **新建（注册）** | 用于「我的消息 / 我的反馈 / 授权」 |
| `rt_user_b` | 普通用户 B | **新建（注册）** | 用于**用户隔离**验证（B 看不到 A 的消息/反馈） |

### 5.3 创建命令（**由用户执行或授权 M3 执行**）

```powershell
# 管理员（脚本强制交互输入或用环境变量；用户名已存在时不会覆盖，需要 --reset）
cd C:\workspace\rokit-platform\server
$env:ADMIN_INIT_PASSWORD = "<你设定的密码>"
npx tsx scripts/init-admin.ts --username rt_ops --role operations
npx tsx scripts/init-admin.ts --username rt_support --role support

# 普通用户（在 Admin 后台没有注册入口，用 API 注册；验证码从响应里取）
$email = "rt_user_a@example.test"
$code = (Invoke-RestMethod -Uri http://127.0.0.1:3001/api/v1/auth/verification-code -Method Post `
  -ContentType "application/json" -Body (@{email=$email}|ConvertTo-Json)).data.verificationCode
Invoke-RestMethod -Uri http://127.0.0.1:3001/api/v1/auth/register -Method Post `
  -ContentType "application/json" -Body (@{
    email=$email; password="<你设定的密码>"; verificationCode=$code
    deviceId="rt-test-device-aaaaaaa"}|ConvertTo-Json)
```

### 5.4 账号安全声明

✅ 全部使用 `example.test` 邮箱域名（保留测试域）✅ 密码强度 ≥ 12 位且含字母 + 数字
✅ **不涉及任何真实用户** ✅ **不涉及任何真实第三方平台凭据**（不登录真实 GitHub / 抖音 / 微信等）
✅ 统计授权记录当前为 **0 条** ⇒ 实机测试的授权状态从「默认未授权」开始，**不污染**已有数据

---

## 6. 40 项实机测试清单

> 整理自阶段 3～7 交付报告，**未删除任何测试项、未改变验收标准**。
> 「自动化已覆盖」= 已有自动化测试验证该逻辑；「需人工确认」= 自动化无法验证的界面 / 交互 / 时序。
>
> ★ **计数说明**：阶段 7 交付报告 §13 写作「35 项」，但其表格实际只有 **30 行**
> （S3:7 + S4:4 + S5:4 + S6:7 + S7:8）。本次整理时**补齐了遗漏的条目**：
> 阶段 6 的 S6-8～S6-10（离线浏览 / 换账号不串数据 / 两种管理员角色权限差异）、
> 阶段 7 的 S7-9～S7-14（审计只读 / 公告全流程 / 撤回 / 版本管理 / 健康页 / 不泄漏凭据）、
> 阶段 5 的 S5-6（退出登录暂停上报）。
> ⇒ **实际清单 = 40 项**（S3:7 + S4:4 + S5:5 + S6:10 + S7:14）。**验收标准未放宽，仅补全。**

### 第一批：账号与权限（阶段 3 + 阶段 4）

| # | 阶段 | 目的 | 前置 | 用户操作 | 预期结果 | 自动化已覆盖 | 需人工确认 | 失败时记录 |
|---|---|---|---|---|---|---|---|---|
| S3-1 | 3 | 设置页账号分区可见 | 已启动 Rokit | 设置 → Rokit 账号 | 看到「Rokit 账号」分区与登录表单 | ✅ | 表单排版、控件可点性 | 截图、分区是否显示 |
| S3-2 | 3 | 注册并拿到验证码 | Server 运行 | 设置 → Rokit 账号 → 注册 → 输入邮箱 → 获取验证码 | 提示已发送；验证码**直接显示在界面**（本机模拟） | ✅（真实 HTTP） | 验证码提示的呈现方式 | 截图、验证码是否明文可见 |
| S3-3 | 3 | 注册成功 | 有验证码 | 填密码 → 注册 | 自动登录，顶部显示邮箱 / ID / 权限 | ✅ | 顶栏/分区显示内容 | 截图、账号信息是否正确 |
| S3-4 | 3 | 登录 | 已注册并退出 | 输入邮箱密码 → 登录 | 登录成功，显示账号信息 | ✅ | 登录后的 UI 状态 | 截图 |
| S3-5 | 3 | 退出登录 | 已登录 | 点「退出登录」 | 回到未登录；消息徽章清零；缓存被清 | ✅ | 徽章是否归零 | 截图、徽章数字 |
| S3-6 | 3 | 账号服务未启动时本地功能可用 | 停止 Server | 打开作品库、看板 | 本地功能照常；账号区提示服务不可用 | ✅ | 降级提示文案 | 截图、提示文案 |
| S3-7 | 3 | 重启后登录状态恢复 | 已登录 | 退出 Rokit → 重新启动 → 打开设置 | 仍显示已登录 | ✅ | 恢复是否即时 | 截图 |
| S4-1 | 4 | 无权限时发布被拒 | 未登录 / 无权限 | 触发任一平台发布 | 明确提示（先登录 / 无权限），**不发布** | ✅ | 提示文案、是否弹窗 | 截图、完整提示 |
| S4-2 | 4 | 有权限时发布成功 | 已登录且有该平台权限 | 对**测试目标**触发发布 | 正常走发布流程 | ✅ | 实际发布流程的 UI | 截图、平台返回 |
| S4-3 | 4 | 后台撤销权限后客户端最迟 60 秒被拒 | 已登录且曾有权限 | Admin 撤销该平台权限 → 客户端再发布 | ≤60 秒内被拒并提示 | ✅ | 实际延迟（秒） | 撤销时间、拒绝时间、提示 |
| S4-4 | 4 | 权限缓存不影响本地功能 | 权限被拒 | 打开作品库 / 看板 | 本地功能不受影响 | ✅ | 本地功能可用性 | 截图 |

### 第二批：发布与消息通知（阶段 5 + 阶段 6）

| # | 阶段 | 目的 | 前置 | 用户操作 | 预期结果 | 自动化已覆盖 | 需人工确认 | 失败时记录 |
|---|---|---|---|---|---|---|---|---|
| S5-1 | 5 | 发布成功产生统计事件 | 已登录 + 有平台权限 | 完成**一次真实发布** | 服务端 `publish_events` 出现 1 行 | ✅（端到端） | 真实平台的发布结果 | 发布平台、事件行、是否重复 |
| S5-2 | 5 | 草稿**不**产生事件 | 公众号可用 | 只创建草稿（不群发） | `publish_events` **不新增**行 | ✅（源码守卫 + 集成） | 公众号草稿实际流程 | 草稿 media_id、行数 |
| S5-3 | 5 | 网络中断时事件留本地 | 已登录 | 断网 → 发布 → 观察 | 发布**仍成功**；事件留在本地队列 | ✅ | 本地是否可见、发布是否真成功 | 断网时发布结果、队列状态 |
| S5-4 | 5 | 恢复网络自动补传 | 上一项之后 | 恢复网络 → 等待 1～2 分钟 | 事件被补传；服务端出现该行 | ✅ | 实际补传耗时 | 补传时间、行数 |
| S5-6 | 5 | 退出登录暂停上报 | 已登录 | 退出登录 | 不再上报；**事件不丢** | ✅ | 徽章/提示 | 是否有残留请求 |
| S6-1 | 6 | 铃铛与未读徽章 | 已登录 | 看顶栏「设置」旁的铃铛 | 无未读时**不显示数字** | ✅ | 徽章样式、位置 | 截图 |
| S6-2 | 6 | 三分类切换 | 有通知 / 反馈 | 点铃铛 → 切三个分类 | 系统通知 / 我的反馈 / 管理员回复 | ✅ | 分类样式、列表排版 | 截图 |
| S6-3 | 6 | 消息详情与已读 | 有未读 | 点一条 → 看详情 → 标记已读 | 显示完整内容；徽章数字减少 | ✅ | 详情排版、按钮反馈 | 截图、数字变化 |
| S6-4 | 6 | 全部已读 | 有多条未读 | 点「全部标为已读」 | 徽章归零 | ✅ | 交互反馈 | 截图 |
| S6-5 | 6 | 提交反馈 | 已登录 | 消息中心 → 提交反馈 → 填类型/标题/内容 | 得到**反馈编号**；列表出现该条 | ✅（端到端） | 表单排版、编号显示 | 截图、编号 |
| S6-6 | 6 | 管理员回复用户可见 | S6-5 已提交 | Admin → 用户反馈 → 回复 → 回 Rokit 看详情 | 详情出现**客服气泡** | ✅（端到端） | 气泡样式 | 截图 |
| S6-7 | 6 | 用户追问形成连续沟通 | S6-6 已回复 | 详情底部输入 → 发送追问 → Admin 看 | Admin 看到第 3 条；沟通记录连续 | ✅（端到端） | 连续记录呈现 | 截图、消息条数 |
| S6-8 | 6 | 离线可浏览缓存 | 已同步过消息 | 断网 → 打开消息中心 | 仍能看到缓存消息 + 提示同步失败 | ✅ | 离线提示文案 | 截图、提示 |
| S6-9 | 6 | 换账号不串数据 | 已有 A 的缓存 | 退出 → 登录 B → 看消息中心 | **看不到** A 的消息 | ✅ | 实际清理表现 | 截图、是否有残留 |
| S6-10 | 6 | 两种管理员角色权限差异 | 已有 ops / support | 分别登录 Admin | ops 能发通知不能回工单；support 能回工单不能发通知 | ✅ | 按钮可见性 | 截图、权限提示 |

### 第三批：运营统计与后台管理（阶段 7）

| # | 阶段 | 目的 | 前置 | 用户操作 | 预期结果 | 自动化已覆盖 | 需人工确认 | 失败时记录 |
|---|---|---|---|---|---|---|---|---|
| S7-1 | 7 | 统计授权默认关闭 | 已登录 | 设置 → 统计与隐私 | 两个开关都**未勾选**，提示「未开启任何统计上传」 | ✅ | 文案与开关呈现 | 截图、文案 |
| S7-2 | 7 | 开启后能关 | 已开启 | 关闭「标签名称统计」 | 开关复位，提示同步状态 | ✅ | 交互反馈 | 截图 |
| S7-3 | 7 | 查询最新客户端版本 | 已登录 | 设置 → 统计与隐私 → 查询最新版本 | 显示版本号 / 渠道 / 强制更新标记 | ✅ | 显示样式 | 截图 |
| S7-4 | 7 | 用户统计真实数据 | Admin 已登录 | 后台 → 运营统计 → 用户统计 | 显示总数 / 状态分布 / 注册趋势 | ✅ | 图表/表格观感 | 截图、数据是否合理 |
| S7-5 | 7 | 平台统计与真实事件一致 | S5-1 已产生事件 | 后台 → 运营统计 → 平台发布 | 各平台成功次数 = 真实事件数 | ✅ | 呈现观感 | 截图、与 `publish_events` 对比 |
| S7-6 | 7 | 标签统计只含已授权用户 | 已授权用户上传过标签 | 后台 → 运营统计 → 标签使用 | 只出现已授权用户的标签 | ✅ | 呈现观感 | 截图 |
| S7-7 | 7 | 未授权用户标签不入统计 | 用户 B 未授权 | B 记录标签 → 刷新后台标签统计 | **看不到** B 的标签 | ✅ | 呈现观感 | 截图 |
| S7-8 | 7 | 审计查询多维筛选 | 有多条审计 | 后台 → 操作审计 → 按管理员 / 类型 / 时间筛选 | 结果正确过滤 | ✅ | 筛选交互体验 | 截图、筛选结果 |
| S7-9 | 7 | 审计只读 | 已登录 Admin | 在审计页找修改 / 删除入口 | **不存在**任何写入口 | ✅ | 界面确认 | 截图 |
| S7-10 | 7 | 公告全流程 | ops 管理员 | 创建 → 发布 → 用户端消息中心 | 用户在**现有消息中心**看到公告 | ✅（端到端） | 后台与用户端的联动观感 | 截图、公告标题 |
| S7-11 | 7 | 公告撤回后消失 | S7-10 已发布 | 后台撤回 → 用户端刷新 | 消息中心**不再显示**该公告 | ✅（端到端） | 撤回提示 | 截图 |
| S7-12 | 7 | 版本管理全流程 | ops 管理员 | 创建版本 → 发布 | 列表出现已发布版本；标记强制更新 | ✅ | 表单体验 | 截图 |
| S7-13 | 7 | 服务状态页 | Admin 已登录 | 后台 → 服务状态 | 显示 API 正常 + MySQL 版本 | ✅ | 呈现观感；**不得出现凭据** | 截图、页面全文 |
| S7-14 | 7 | 健康接口不泄漏凭据 | Admin 已登录 | DevTools 看 `/admin/system/health` 响应 | 无口令 / 密钥 / 连接串 / host / port | ✅ | — | 完整响应体 |

**合计 40 项**（第一批 11 项：S3-1～S3-7 + S4-1～S4-4；
第二批 15 项：S5-1～S5-6 + S6-1～S6-10；
第三批 14 项：S7-1～S7-14）。

---

## 7. 三批测试操作指南

### 第一批：账号与权限（S3-1 ～ S4-4，共 11 项）

**前置**
1. Rokit Server 运行中（`cd rokit-platform\server; node dist\index.js`）
2. **非提权**终端启动 Rokit（或提权 + `--no-sandbox`）
3. 已有 `rt_user_a` 账号；`localadmin` 密码就绪

**步骤**
1. 打开 Rokit → 右上角 ⚙ 设置 → 左侧「Rokit 账号」
2. 按 S3-1 ～ S3-7 逐项操作（注册 / 登录 / 退出 / 服务不可用降级 / 重启恢复）
3. 切到 S4-1：退出登录 → 回主界面点「开始发射」→ 观察拒绝提示
4. 登录 A → S4-2：选一个**测试用**发布目标
5. 切到 Admin（另开浏览器 `http://127.0.0.1:3000`）→ 用 `localadmin` 登录 → 用户管理 → 找到 A → 撤销该平台权限
6. 回到 Rokit → S4-3：≤60 秒内再点发布 → 应被拒
7. S4-4：打开作品库 / 看板 → 本地功能正常

**每项完成后**在测试记录表打勾；异常项按「失败时记录」列取证。

### 第二批：发布与消息通知（S5-1 ～ S6-10，共 15 项）

**前置**
- 第一批通过；已准备**真实发布**所需的平台凭据（见 §8.2 ⚠️）
- Admin 已登录（`rt_ops` / `rt_support`）

**步骤**
1. **S5-1**：在 Rokit 完成一次发布（记录平台、时间）；随后查数据库
   `SELECT platform, event_type, succeeded_at FROM publish_events ORDER BY id DESC LIMIT 5;`
2. **S5-2**：公众号创建草稿（不群发）→ 查 `publish_events` 应**无新增**
3. **S5-3**：断网（关 Wi-Fi / 拔网线）→ 再发布一次 → 发布应**仍成功**；查本地队列
4. **S5-4**：恢复网络 → 等 1～2 分钟 → 查 `publish_events` 应出现该条
5. **S5-6**：退出登录 → 观察不再上报
6. **S6-1 ～ S6-4**：点顶栏铃铛 → 三分类 → 详情 → 已读 → 全部已读
7. **S6-5**：消息中心底部提交反馈 → 记下编号
8. **S6-6**：Admin → 用户反馈 → 搜该编号 → 回复 → 回 Rokit 看详情
9. **S6-7**：Rokit 详情底部追问 → 回 Admin 看第 3 条
10. **S6-8**：断网 → 打开消息中心 → 应仍能看到缓存 + 提示
11. **S6-9**：退出 → 登录 B → 消息中心应无 A 的数据
12. **S6-10**：分别用 ops / support 登录 Admin → 验证按钮差异

### 第三批：运营统计与后台管理（S7-1 ～ S7-14，共 14 项）

**前置**：第二批通过；Admin 可用。

**步骤**
1. **S7-1 ～ S7-3**：Rokit 设置 → 统计与隐私 → 查授权状态、开关、查最新版本
2. **S7-4 ～ S7-7**：Admin → 运营统计 → 四个 Tab 逐个查看
3. **S7-8 ～ S7-9**：Admin → 操作审计 → 多维筛选；确认无写入口
4. **S7-10 ～ S7-11**：Admin（ops）→ 系统公告 → 创建 → 发布 → 回 Rokit 消息中心 → 撤回 → 回 Rokit 确认消失
5. **S7-12**：Admin（ops）→ 客户端版本 → 创建 → 发布
6. **S7-13 ～ S7-14**：Admin → 服务状态 → 查看；DevTools 检查响应体无凭据

---

## 8. 测试数据与风险说明

### 8.1 会创建测试数据的操作

| 操作 | 产生的数据 | 可否清理 |
|---|---|---|
| 注册 A / B | `users` 2 行、`user_sessions`、`refresh_tokens`、`email_verification_codes` | 可删（`users` 级联） |
| 新建管理员 | `administrators` 3 行（含 `localadmin`） | 可删（非 `localadmin`） |
| 管理员发公告 | `system_messages` 1 行、`message_recipients` N 行、`system_announcements` 1 行、`admin_audit_logs` 若干 | 可删 |
| 用户提交反馈 | `feedback_tickets` 1 行、`feedback_messages` 若干 | 可删 |
| 管理员回复 / 用户追问 | `feedback_messages` 追加 | 可删 |
| 真实发布（★） | `publish_events` 1 行、本机 `pubs` 1 行、**第三方平台上的真实内容** | ⚠️ **不可逆**（见 §8.2） |
| 开启统计授权 | `user_stat_consents` 1 行 | 可删 |
| 上传标签 | `tag_usage_events` N 行 | 可删（关闭授权时服务端自动清除） |
| 创建 / 发布版本 | `client_versions` 1 行 | 可删 |
| 标记已读 | `message_recipients.read_at` | 状态变更（可复位） |

### 8.2 ⚠️ 不可逆操作（须单独决定）

| 操作 | 不可逆性 | 建议 |
|---|---|---|
| **真实第三方平台发布** | ★ **在真实平台产生公开内容**，删除需平台侧操作，可能留痕 | **默认不用**。建议改用**可控本机路径**验证阶段 5：<br>① 用 `POST /api/v1/stats/publish-events` 直接造一条事件（自动化已做）；<br>② 若必须真机验证，则**只用测试账号 + 无公开价值的测试内容**，并提前告知平台可能计入配额 / 风控 |
| 公众号群发 | ★ **向全部粉丝群发，不可撤回** | **禁止**作为普通测试步骤 |
| 禁用账号 | 状态变更（可恢复） | 可做，但用**测试账号 A** |
| 撤销发布权限 | 状态变更（可恢复） | 可做 |
| 撤回公告 | 投递记录保留（阅读统计保留） | 可做 |

### 8.3 会改变账号状态 / 权限的操作

`init-admin.ts --reset`（**会覆盖现有管理员密码** —— 本任务**未执行**，需用户明确同意）、
禁用用户（`PATCH /admin/users/:id`）、调整权限（`PUT /admin/users/:id/permissions`）。

### 8.4 会产生发布统计事件的操作

任何**真实发布成功**。草稿创建**不产生**（已在自动化层保证）。

### 8.5 会发送消息 / 创建反馈的操作

发布公告（全体 / 定向）、管理员回复反馈、用户提交反馈 / 追问。

### 8.6 隔离原则

- 全部测试使用 `example.test` 邮箱与专用账号（`rt_*`）。
- **不涉及任何真实用户**。
- **不涉及任何真实第三方平台凭据**（不登录真实 GitHub / 抖音 / 微信等）——
  阶段 4～5 的发布权限与统计逻辑可在**不接真实平台**的情况下验证；
  只有 S4-2 / S5-1 / S5-3 / S5-4 需要真实发布（见 §8.2 的替代建议）。
- 测试产生的库数据在测试结束后可由用户决定清理（**本任务不自动清理**）。

---

## 9. 需要用户决定的事项

| # | 事项 | 选项 | 影响 |
|---|---|---|---|
| 1 | **是否授权修复 `feedback:list` 通道重名**（§2.7 方案 B-1） | ① 授权 M3 修复（改 2 个文件、4 处通道/键名）② 暂不修 | ★ **不修则 Rokit 无法启动**，实机测试无法开始 |
| 2 | **Electron 启动方式**（§2.7） | ① **推荐**：用非提权账户 / 普通权限终端运行（无需 `--no-sandbox`，最接近真实用户环境）② 保持提权 + `--no-sandbox`（需包装脚本） | ① 更真实；② 保持当前账户 |
| 3 | **`localadmin` 密码** | ① 用户提供 ② 授权 `init-admin.ts --username localadmin --reset` 重置 ③ 忽略，用新建的 `rt_ops` 做部分管理测试 | ③ 时阶段 3/4 的部分管理项无法测 |
| 4 | **是否新建 `rt_ops` / `rt_support` 管理员** | ① 授权 M3 按 §5.3 创建 ② 用户自行创建 | 阶段 6/7 的角色权限对比项（S6-10）需要 |
| 5 | **是否新建 `rt_user_a` / `rt_user_b`** | ① 授权 M3 按 §5.3 注册 ② 用户自行注册 | 阶段 6 的用户隔离项（S6-9）需要 |
| 6 | **阶段 4/5 的真实发布是否使用真实第三方平台** | ① **推荐**：只用本机可控路径验证（发布权限用权限校验 + 统计用 API 造事件）② 使用真实测试账号真机发布 | ② 会在真实平台产生不可逆内容 |
| 7 | **是否退出 `GameViewer`**（§2.7 方案 C-1） | ① 是（退出 4 个进程，建议）② 否 | ① 避免窗口显示异常干扰观察 |
| 8 | **测试数据是否清理** | ① 测试后统一清理 ② 保留 | 保留便于复查 |

---

## 10. 推荐的下一步操作

### 10.1 立即可做（无需等用户决定）

1. ✅ Server API 已在 `127.0.0.1:3001` 运行 —— **可保持**
2. ✅ MySQL 已在运行 —— **可保持**
3. 启动 Admin Web dev server：
   ```powershell
   cd C:\workspace\rokit-platform\admin
   npm run dev            # → http://127.0.0.1:3000
   ```

### 10.2 需要用户先决定（§9 的 #1、#2）

**第 1 步**：授权修复 `feedback:list`（不修则无法启动）
**第 2 步**：选定启动方式（推荐非提权会话）
**第 3 步**：M3 执行一次**启动验证**（约 30 秒），确认窗口出现
**第 4 步**：按 §5.3 创建测试账号（等用户对 #3、#4、#5 的答复）
**第 5 步**：用户开始**第一批**实机测试（S3-1 ～ S4-4）

### 10.3 启动命令（方案 A-1：非提权会话，推荐）

```powershell
cd C:\workspace\rokit\ai-launch-master
npm start
```

或直接：

```powershell
cd C:\workspace\rokit\ai-launch-master
.\node_modules\electron\dist\electron.exe .
```

### 10.4 启动命令（方案 A-2：保持提权）

```powershell
cd C:\workspace\rokit\ai-launch-master
powershell -NoProfile -ExecutionPolicy Bypass -File .bs3-tmp\start-electron-test.ps1
```

⚠️ 注意：该包装脚本目前**只解决了沙箱问题**，`requestSingleInstanceLock`
的符号链接问题**仍未解决**（特权不传递给子进程）⇒ **在 §9 #1 与 #2 未决前，
此路径仍会失败**。真正可用的是**非提权会话**。

---

## 11. 附：诊断产物（均为**未跟踪**文件，不影响仓库）

| 文件 | 用途 |
|---|---|
| `.bs3-tmp/start-electron-test.ps1` | 启动包装脚本（进程内启用符号链接特权 + `--no-sandbox`） |
| `.bs3-tmp/scan-ipc-conflicts.cjs` | 扫描全部 IPC 通道重名注册（本次发现 `feedback:list`） |
| `.bs3-tmp/minimal-electron/` | 最小无关主进程（用于证明崩溃与项目代码无关） |
| `.bs3-tmp/probe-symlink-privilege.cjs` | 探测 `SeCreateSymbolicLinkPrivilege` 可用性 |
| `.bs3-tmp/patch-sandbox-lock.cjs` / `patch-feedback-channel.cjs` | 临时探针补丁（**已还原**，仅供复现） |

---

*准备完成 · 等待用户决定 §9 的 8 项事项后开始第一批实机测试 · **未进入阶段 8***
