# ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001 · 实机测试启动前修复与验证报告

**任务**：修复 `feedback:list` 重复注册，并在真实项目目录验证 Electron 正常启动  
**日期**：2026-12-26  
**当前仓库**：`C:\workspace\rokit`  
**本次执行方式**：只读复核与针对性验证；未新增代码改动  
**结论**：代码修复已存在于当前仓库；针对性测试全部通过；当前环境仍无法建立普通非提权桌面会话，因此真实 Electron 启动验证未能完成。

---

## 1. 原始问题与根因

### 1.1 `feedback:list` 重复注册

- 旧版 AI 反馈模块：`ai-launch-master/electron/feedback-ipc.js`
- 阶段 6 正确实现：`ai-launch-master/electron/message-ipc.js`
- 两个模块都曾注册 `feedback:list`，Electron 的 `ipcMain.handle` 不允许同一通道重复注册。
- 结果是应用在模块加载期直接抛出 `Attempted to register a second handler for 'feedback:list'`，导致主进程退出，窗口无法创建。

### 1.2 修复方式

当前仓库已通过提交 `857897d` 完成修复：

- 旧 AI 反馈的 5 个通道整体改名为 `feedback:legacy-ai:*`
- 阶段 6 的 `feedback:list` 原样保留
- `preload.js` 中新旧两套反馈键同步改名，消除同名键互相覆盖
- 新增 `ipc-channel-uniqueness.test.js` 作为全局 IPC 唯一性守卫
- 新增 `.gitattributes`，统一源码行尾，避免既有测试因 CRLF/LF 差异出现不稳定失败

本次验证未再修改代码；当前仓库已包含上述修复。

---

## 2. 修改文件清单

以下为当前仓库中与该修复相关的核心文件：

| 文件 | 目的 |
|---|---|
| `ai-launch-master/electron/feedback-ipc.js` | 旧 AI 反馈通道改名，避免与阶段 6 冲突 |
| `ai-launch-master/electron/preload.js` | 同步更新 preload 暴露键，避免重名覆盖 |
| `ai-launch-master/tests/feedback-ipc.test.js` | 旧反馈通道改名后的行为回归 |
| `ai-launch-master/tests/ipc-channel-uniqueness.test.js` | 新增全局 IPC 唯一性与阶段 6 通道守卫 |
| `.gitattributes` | 统一行尾，避免源码提取式测试因行尾差异失败 |
| `ai-launch-master/electron/message-ipc.js` | 阶段 6 正确实现，未改动 |

---

## 3. 本次执行的测试

### 3.1 IPC 与反馈相关测试

```text
tests/ipc-channel-uniqueness.test.js
tests/feedback-ipc.test.js
tests/message-feedback.test.js
tests/message-center-ui.test.js
tests/oauth-ipc.test.js
```

结果：

- 5 个文件全部通过
- 109/109 tests passed

### 3.2 阶段 5 / 阶段 7 回归

```text
tests/publish-event-reporting.test.js
tests/stage7-statistics.test.js
```

结果：

- 2 个文件全部通过
- 61/61 tests passed

### 3.3 语法检查

以下文件均通过 `node --check`：

- `electron/feedback-ipc.js`
- `electron/preload.js`
- `electron/message-ipc.js`
- `electron/main.js`
- `tests/ipc-channel-uniqueness.test.js`

### 3.4 阶段 6 功能覆盖

- 消息列表 / 详情 / 未读数 / 标记已读 / 手动同步
- 我的反馈列表 / 反馈详情 / 提交反馈 / 用户追问
- 管理员回复显示
- 未登录与离线行为
- preload 键唯一性
- 旧 AI 反馈改名后不与阶段 6 冲突
- Renderer 不接触凭据

---

## 4. Electron 真实项目启动验证

### 4.1 已确认的当前环境

- 当前用户：`ZHANG\QxcSandboxOnlineCN`
- 完整性级别：Medium Mandatory Level
- 令牌权限：仅 `SeChangeNotifyPrivilege`
- 结论：这不是普通桌面用户的完整令牌，而是受限沙箱用户令牌

### 4.2 启动尝试

在真实目录 `C:\workspace\rokit\ai-launch-master` 中，未使用 `--no-sandbox`，尝试启动：

```text
node_modules/electron/dist/electron.exe .
```

结果：

- 直接后台启动：权限不足，退出码 `126`
- 宿主 `Start-Process` 启动：退出码 `-2147483645`
- 对应 `0x80000003`，即 `STATUS_BREAKPOINT`
- 未观察到主进程持续运行
- 未观察到主窗口
- 未触发 `ready-to-show`
- 日志文件为空或仅换行

### 4.3 结论

- 代码侧修复已完成
- 当前环境无法建立普通非提权 Windows 用户会话
- 因此，本次无法在不使用 `--no-sandbox` 的情况下完成真实 Electron 启动验证
- 未使用 `--no-sandbox` 冒充启动成功
- 未修改系统安全策略
- 未修改 Windows 用户权限
- 未重置或创建任何账号

---

## 5. Git 状态

### 5.1 `C:\workspace\rokit`

- 分支：`main`
- HEAD：`8a698fa`
- 远程状态：本地领先 `origin/main` 14 个提交
- 已跟踪文件：干净
- 修复提交：`857897d`
- 推送：未推送
- 本次执行：未新增提交、未修改已跟踪文件

### 5.2 `C:\workspace\rokit-platform`

- 分支：`main`
- HEAD：`501ec4a`
- 工作区：干净
- 未修改、未推送

---

## 6. 是否具备开始第一批实机测试的条件

### 代码侧

- `feedback:list` 唯一注册：已满足
- IPC 全局唯一守卫：已满足
- 阶段 6 功能回归：已满足
- 相关模块测试：已满足
- 无新增回归：已满足

### 环境侧

- 当前 QwenWork 沙箱会话无法提供普通非提权桌面用户令牌
- 因此，当前会话不能作为第一批实机测试的最终启动环境
- 需要在一个真实的、普通非提权 Windows 用户桌面会话中执行启动验证

### 最终判断

- 代码准备度：可以进入实机测试准备
- 环境准备度：当前会话不满足
- 结论：**尚不能在当前环境开始第一批实机测试**

---

## 7. 尚存问题与环境限制

1. 当前会话是受限沙箱用户，不是普通桌面用户完整令牌
2. Electron 在该受限令牌下仍出现 `STATUS_BREAKPOINT`
3. 本次没有创建测试账号，没有重置密码，没有修改系统安全策略
4. 未使用 `--no-sandbox` 作为成功依据
5. 后续需要在真实的普通用户桌面会话中重新执行启动验证
6. 第一批实机测试仍需等待 GPT 验收本报告

---

## 8. 本次未执行的事项

- 未自动创建测试账号
- 未重置管理员密码
- 未清理数据库
- 未推送 Git
- 未开始 40 项实机测试
- 未进入阶段 8
- 未派发其他 Agent

---

## 9. 结论

`feedback:list` 重复注册问题已在当前仓库中完成修复，并有完整测试守卫；本次独立复核全部通过。  
但当前千问办公沙箱环境无法建立普通非提权 Windows 用户会话，Electron 仍在受限令牌下以 `STATUS_BREAKPOINT` 退出，因此不能宣称真实项目启动验证成功。

后续应在普通 Windows 用户桌面会话中执行：

```powershell
cd C:\workspace\rokit\ai-launch-master
.\node_modules\electron\dist\electron.exe .
```

不使用 `--no-sandbox`，确认主进程、主窗口和 `ready-to-show` 后，再开始第一批实机测试。

---

**等待 GPT 审核本报告后再决定下一步。**
