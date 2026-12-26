# OPENCODE-M4-TEMPORARY-SUSPENSION-001 · 执行报告

> 执行方：M3 协调员
> 日期：2026-12-18
> 结论：✅ **M4 已临时停用并通过全部验证**

---

## 1. 停用方式（核心）

**采用：把 M4 的 Agent 定义文件移出 OpenCode 可加载的 Agent 配置目录。**

| 项 | 值 |
|---|---|
| 原始路径 | `C:\Users\Administrator\.config\opencode\agents\m4-programmer.md` |
| 停用后路径 | `C:\Users\Administrator\.config\opencode\agents-disabled\m4-programmer.md` |
| 文件大小 | 8382 字节（**未修改任何内容**） |
| SHA256 | `6C9B36FAED7BF8267D4611F2DEBB5C21D2E0071C11B7DEAE22C20BEFF8C5E700`（与停用前**完全一致**） |
| 加载目录现状 | `agents/` 仅剩 `m3-coordinator.md` + 3 个 `.bak` 历史备份；**无 `m4-programmer.md`** |

**为什么是「移出加载目录」而不是改名称 / 加标志位** —— 官方文档与本机实测共同确认：

- `hidden: true` 只控制**可见性**，文档明确写 *"This controls visibility, not security."* ⇒ **不满足**「不要只改显示名称假装停用」的要求。
- 曾尝试在 `opencode.json` 加 `"agents": { "m4-programmer": { "disabled": true } }` 作为纵深防御。
  **本机实测结果：该守卫对 Markdown 文件型 Agent 无效** —— 把文件移回 `agents/` 后，`m4-programmer` 立即作为第 9 个 Agent 重新加载（已实测复现并确认）。
  原因：JSON 配置条目与 `agents/` 目录下的 Markdown 文件属于**两个独立的定义来源**，JSON 的 `disabled` 不会覆盖文件型定义。
  ⇒ **移出加载目录是唯一有效手段。**
  该无效守卫已**移除**，`opencode.json` 现已恢复为与停用前**逐字节一致**（避免留下误导性的空配置）。

---

## 2. 保留了什么（未破坏任何东西）

| 保留项 | 状态 |
|---|---|
| M4 Agent 定义内容 | ✅ **字节级完整**（SHA256 校验通过；frontmatter 的 `name`/`model: minimax/MiniMax-M4`/`mode: all`/`description` 全部原样） |
| M4 模型配置（`MiniMax-M4`） | ✅ **未卸载**，仍注册在 `opencode.json` 的 `provider.minimax.models` 中 |
| Provider / API / baseURL | ✅ 未改动 |
| M3 模型配置与上下文窗口 | ✅ 未改动（`model: minimax/MiniMax-M3`、`limit.context: 1000000` 原样） |
| 历史 M4 会话 | ✅ **12 个历史 M4 会话全部保留**，未删除任何会话 |
| M4 历史备份文件 | ✅ `agents/m4-programmer.md.bak-20261217-183000`（12-16，5486 字节）原样保留 |
| M3 记忆档案 / 数据中心 | ✅ 未触碰 |
| Git | ✅ HEAD 仍为 `30d67d0`，**未执行** commit / push / reset / checkout / 工作区清理 |

---

## 3. 执行前检查结果

| 检查项 | 结果 |
|---|---|
| 正在运行的 M4 子 Agent / 独立任务 | ✅ **无**。`GET /api/session/active` 仅返回 **1 个**活动会话 —— 即本 M3 会话（`ses_d7953e530ffeIm5kI8soOC5nu6`，与 `$env:OPENCODE_SESSION_ID` 一致） |
| 自动任务（automation） | ✅ `tools.automation.list` 返回 `automations: []` —— 无任何定时/事件触发任务 |
| M4 是否被其它 Agent 配置引用 | ✅ 仅 `m3-coordinator.md` 引用（已改写为**禁止调用**规则）；`opencode.json` 的 `MiniMax-M4` 只是**模型注册**，不是 Agent 引用；Rokit 项目**无**项目级 `opencode.json` |
| 停用是否影响 M3 | ✅ 不影响 —— `m3-coordinator` 仍正常加载，模型/模式不变 |
| 是否有 M4 进程残留 | ✅ 无。检查到的 `node`/`electron`/`OpenCode` 进程均为 OpenCode 桌面应用自身（2026-12-16 启动）与 Rokit 应用本身，**无** M4 Agent 进程 |

---

## 4. M3 Agent 定义中的暂停规则

在 `C:\Users\Administrator\.config\opencode\agents\m3-coordinator.md` **文首**（最高优先级位置）新增：

### 4.1 硬性禁止
1. **不得**调用 M4 —— 无论通过 `subagent` 工具、独立顶层会话、后台任务、自动任务、数据中心协作通道，还是任何其它间接方式。
2. **不得**把任何代码开发任务派发给 M4。
3. **不得**自动恢复 M4 —— 即使发现 `m4-programmer` 重新出现在 Agent 列表中，也只能如实报告「已被重新加载，但未经用户授权不得调用」，不得自行调用或重建其定义文件。
4. **不得**通过改显示名、改 `description`、改颜色等"伪装"方式绕过。
5. **不得**创建新的 M4 会话，或把现有 M4 会话当作可用目标。

### 4.2 M4 不可用时的替代做法
- **后续代码修改由 M3 自行承担。**
- 若某项工作超出 M3 单会话可承担的合理范围，**必须向用户说明**（卡点 / 影响面 / 所需授权），不得擅自改用 M4 或其它子 Agent 绕过。

### 4.3 恢复方式（需用户明确授权才可执行）
```
Move-Item  C:\Users\Administrator\.config\opencode\agents-disabled\m4-programmer.md `
           C:\Users\Administrator\.config\opencode\agents\m4-programmer.md
```
OpenCode **热重载**配置，**无需重启**即可生效；移回后确认 Agent 列表出现 `m4-programmer`。

### 4.4 效力范围
本节位于文首，**优先级高于**下文「编码工作委派原则」「独立 M4 主会话协作机制」等章节；这些章节已逐条加注 **「M4 暂停期间本节失效」**，消除自相矛盾的指令。

同时更新了 M3 的 frontmatter `description`，使停用状态在 Agent 列表中**可见**（便于后续会话第一眼就看到）。

### 4.5 项目侧同步（避免后续会话被旧文档误导）
- `C:\workspace\rokit\AGENTS.md` §5.3 —— 加注停用说明，把「优先把编码派给 M4」改为「M4 停用期间：编码由 M3 自行承担」；文末 Agent 索引表同步更新。
- `C:\workspace\rokit\.claude\checkpoint.md` 新增 **§C-13** —— 记录停用事实、路径、SHA256、恢复方法，以及「`disabled:true` 对文件型 Agent 无效」这一实测结论。

---

## 5. 最终验证结果（M3 自写脚本，30/30 全绿）

脚本：`C:\Users\Administrator\AppData\Local\Temp\opencode\verify-suspension.js`
（通过 OpenCode 本机 HTTP API `GET /api/agent` + `GET /api/session/active` 实时查询）

| 要求 | 验证项 | 结果 |
|---|---|---|
| **① OpenCode 不再加载 m4-programmer** | Agent 列表 8 个（原 9 个），无 `m4-programmer`；无任何 Agent 使用 `MiniMax-M4` 模型 | ✅ |
| **② M3 无法正常调用 M4** | 实时 Agent 列表不含 M4；`subagent` 目录无 M4；M3 定义中已写入 5 条硬性禁止 | ✅ |
| **③ M3 已明确记录 M4 暂停规则** | 独立章节 + 任务 ID + 恢复路径 + 禁止调用/自动恢复 + M3 自行承担 + 下游章节标注失效 + frontmatter 完好 | ✅ |
| **④ M4 原始定义完整保留，可恢复** | 文件存在于 `agents-disabled/`；frontmatter 的 name/model/mode 完整；body 4179 字节；**SHA256 与原文件一致** | ✅ |
| **⑤ M3 自身正常运行** | `m3-coordinator` 已加载、model=`MiniMax-M3`、mode=`all`、description 含停用说明 | ✅ |
| **⑥ 没有残留的 M4 后台任务** | 活动会话仅 1 个（本 M3 会话）；automations 为空；12 个历史 M4 会话**保留未删**、其中**无运行中** | ✅ |

**总分：30 pass / 0 fail**

---

## 6. 已知限制与说明

| # | 项 | 说明 |
|---|---|---|
| L-1 | **本会话的 `subagent` 工具目录仍显示 `m4-programmer`** | 该目录是**会话启动时的静态快照**，不会热更新。但**实时 OpenCode 服务端已不再加载 M4**（API 实测），且 M3 定义已禁止调用 ⇒ 双重阻断。若要彻底刷新目录快照，需新开一个会话。 |
| L-2 | **停止按钮不在 M3 定义内** | 任务书 §二.3 的"停止按钮"已按其建议以「**M3 Agent 定义中的明确临时规则**」实现（§4），未修改 OpenCode 插件 / 工具层（避免改动 OpenCode 自身）。 |
| L-3 | `agents/` 目录内的 `m4-programmer.md.bak-20261217-183000`（12-16 遗留备份） | **实测确认不被加载**（OpenCode 只识别 `*.md`）⇒ 无需处理，且保留它可确保定义永不丢失。 |
| L-4 | 恢复操作 | 需**用户明确授权**后由 M3 执行；恢复后应再跑一次本报告 §5 的验证脚本确认。 |

---

## 7. 恢复步骤（备查）

```powershell
# 仅在用户明确重新授权后执行
Move-Item "C:\Users\Administrator\.config\opencode\agents-disabled\m4-programmer.md" `
         "C:\Users\Administrator\.config\opencode\agents\m4-programmer.md"
# OpenCode 热重载，无需重启；随后删除 m3-coordinator.md 文首「M4 暂停规则」章节，
# 并把 AGENTS.md §5.3 与 checkpoint §C-13 的停用说明改回。
```

---

## 8. 边界声明

- ✅ **未**删除 M4 Agent 定义（完整保留，SHA256 一致）
- ✅ **未**卸载 / 删除 `MiniMax-M4` 模型
- ✅ **未**修改 Provider / API / 模型额度配置
- ✅ **未**升级或重装 OpenCode
- ✅ **未**修改 M3 的模型配置与上下文窗口
- ✅ **未**清理任何历史会话（12 个历史 M4 会话全部保留）
- ✅ **未**执行 Git commit / push / reset / checkout / 工作区清理（HEAD 仍为 `30d67d0`）
- ✅ **未**启动任何代码开发任务
- ✅ **未**调用 M4 完成本任务
- ✅ **未**修改任何与本任务无关的文件（`opencode.json` 已恢复至与停用前逐字节一致）
