# AGENTS.md · Rokit 项目开发指引

> 面向**在本仓库工作的 AI Agent 与开发者**。
> 本文件只写**开发协作规则与文件边界**；产品与技术说明见 [README.md](README.md) 与 [docs/](docs/)。
> 本文件是**规则文件，不是产品文档**，不要往里堆业务内容。

---

## 1. 三个目录的职责边界

| 位置 | 是什么 | 不是什么 |
| --- | --- | --- |
| `C:\workspace\rokit` | **Rokit 真实项目目录**（本仓库） | 不是历史资料仓库 |
| `C:\AgentHubData` | **独立数据中心**（档案 / 记忆 / 协作记录 / 迁移工作区） | 不是软件源码目录 |
| `C:\workspace\AgentHubData` | ⚠️ **历史遗留的空目录** | **不是数据中心，禁止在此存数据** |

> 真正的数据中心路径由 `C:\workspace\AGENTHUB\agenthub.data-center.json` 的 `dataCenter.root` 指定为 `C:/AgentHubData`。
> **不要因为 `C:\workspace\` 下有个同名目录就用它。**

---

## 2. 什么文件放项目内（本仓库）

删除后会影响**开发、构建、运行、测试或维护**的文件，都留在本仓库：

- 源代码（`ai-launch-master/electron/`、`index.html`、`web/`、`src/` 等）
- 项目配置与构建文件（`package.json`、`vite.config.ts`、`tsconfig.json`、`.npmrc`）
- 依赖与构建产物配置
- 测试代码（`ai-launch-master/tests/`、`tests/`）
- 项目运行必需的数据与资源
- **项目正式使用的技术文档**：`README.md`、`CONTRIBUTING.md`、`docs/`、`ai-launch-master/README.md`、`ai-launch-master/CHANGELOG.md`、`ai-launch-master/PRIVACY.md`
- **本 `AGENTS.md`** 及项目专属开发说明

## 3. 什么文件放独立数据中心（`C:\AgentHubData`）

与本项目**运行无直接依赖**的长期资料：

| 资料类型 | 归档位置 |
| --- | --- |
| Agent 记忆与档案（M3 / M4） | `agents/memory/minimax-m3/`、`agents/memory/minimax-m4/` |
| 项目长期进展与项目知识 | `projects/<PROJECT-ID>/` |
| 任务执行报告 | `collaboration/reports/full/`、`collaboration/reports/summary/` |
| 审核与验收记录 | `collaboration/reviews/` |
| 审计报告 / 摘要 / 证据 | `collaboration/audits/full/`、`summaries/`、`evidence/` |
| 跨 Agent 协作记录 | `collaboration/assignments/`、`communications/`、`status-changes/`、`issues/` |
| 历史对话与迁移资料 | `conversations/`、`migration/` |
| 规范 / 模板 / 配置 / 日志 | `system/` |

**不要把大量历史报告长期堆在仓库根目录或 `Reports/`。**
`Reports/`、`wip/`、`.bs3-tmp/` 下的文件是**过渡性工作产物**；定稿后按数据中心规范归档（保留原件，不删除）。

### 归档位置怎么定（不要凭目录名猜）

1. 先读 `C:\AgentHubData\README.md` 与 `DATA-CENTER.json`（领域划分）。
2. 再读**目标目录自己的 `README.md`** —— 每个职责目录都有「用途 / 写入规则 / 退出条件 / 相关规范」，**以它为准**。
3. 查 `C:\AgentHubData\system\specs/`：`SPEC-00`（布局）、`SPEC-01`（命名与元数据）、`SPEC-02`（项目档案）、`SPEC-03`（协作记录）、`SPEC-07`（访问授权）。
4. 按 `SPEC-01` 命名：`<TYPE>-<SLUG>--<ARC-<DOMAIN>-<YYYYMMDD>-<NNNN>>.md`，文件头写完整 YAML front-matter。
5. 档案内用**相对数据中心根**的路径，禁止绝对路径。
6. 校验（只读）：`node C:\workspace\AGENTHUB\scripts\check-datacenter.mjs`。

> **注意**：本项目在数据中心**尚未登记**（`projects/registry/PROJECT-REGISTRY.json` 当前只有 `PRJ-AGENTHUB`）。
> 因此 `projects/ROKIT/` **不存在**，**未经用户明确授权不得自行创建**。
> 需要时先把报告放进 `collaboration/reports/full/`（已有该层级与先例），或先向用户申请建立项目档案。

---

## 4. 接手本项目时怎么读历史资料

**目标：避免重复调查、重复研究、重复开发。**

1. **读本文件** + `.claude/checkpoint.md`（项目检查点：当前状态 / 已完成 / 未完成 / 决策 / 授权边界）。
2. **读项目内文档**：`README.md`、`docs/`、`ai-launch-master/README.md`、`CHANGELOG.md`。
3. **查数据中心**（按需，**不要每次全量扫描**）：
   - `C:\AgentHubData\projects\registry\PROJECT-REGISTRY.json` → 项目 ID → `projects/<PROJECT-ID>/`
   - 该项目的 `progress.md`（当前进展）、`architecture.md`、`decisions/`、`tasks/`
   - `collaboration/reports/index/REPORT-INDEX.json` → 找相关执行报告
   - `collaboration/audits/summaries/AUDIT-INDEX--ARC-MIG-20261214-0033.md` → 找相关审计
   - `migration/00-inbox/MIG-20261214-0001/rokit/Reports/` → 历史迁移进来的 Rokit 旧报告（**只读参考，注意其结论可能已被推翻**）
4. **读最近的相关报告**，不要把整个数据中心的 4,000+ 文件扫一遍。

> ⚠️ **历史报告的结论不自动成立。** 数据中心里 `migration/` 下迁移进来的旧报告（如 `ROKIT-MANUAL-CLEANUP-001/002/003`、`S1.5`）的"已完成"结论**曾被后来的 L2-1 闸门推翻**，行号也已漂移。**引用前先验证当前代码事实。**

---

## 5. 开发纪律

### 5.1 任务授权（硬规则）

- **历史任务、检查点、待办清单和未完成任务不构成自动执行授权。**
- 新会话启动后，**先报告正在运行的任务和未完成任务**，等用户决定。
- **未经用户明确要求，不得自动恢复、派发或继续历史任务。**
- 完成用户当前指定任务后，**立即停止并汇报**，不自动接续其他历史任务。

### 5.2 工作方式

- **先核实再断言**：涉及行号、行为、缺陷的结论，先用命令 / 搜索确认；行号会随改动漂移。
- **区分事实与推断**，不确定就标注为待验证。
- **授权边界是硬约束**：删除真实用户数据、批量清理生产数据、正式发布、Git 提交 / 推送 / 历史破坏性操作等，需单独确认。
- **不擅自扩大任务范围**。

### 5.3 M3 / M4 分工

> ⚠️ **M4 临时停用中（2026-12-18 起）** —— 未经用户明确重新授权，**M3 不得调用 M4**，
> 不得通过子 Agent / 独立会话 / 后台任务等任何间接方式启动 M4，**不得自动恢复**。
> **后续代码修改由 M3 自行承担**；遇到能力或额度限制时向用户说明，不得擅自改用其它子 Agent 绕过。
> 详见本文件末尾「全局 Agent 身份定义」处的停用说明与检查点 §C-13。

- **M3（协调员）**：需求分析、总体规划、任务拆分与派发、进度跟踪、代码审核、最终验收。
  ~~优先把编码派给 M4~~ → **M4 停用期间：编码由 M3 自行承担**（M4 恢复后重新优先派发）。
- **M4（程序员）**：代码编写、功能开发、调试、测试、缺陷修复。**只做任务书明确派发的范围**；任务书的停止条件是硬边界，完成后汇报即停。**当前处于停用状态，定义保留在 `agents-disabled/`。**

### 5.4 验收

- **不采信自报**：M4 说"已完成 / 测试通过"不构成证据；用独立命令复核并给出实际数字。
- **回归基线不得减少**：新增用例可以，删除或弱化既有断言不算通过。
- 涉及删除/清理的功能，必须有**独立验收脚本**（在 `os.tmpdir()` 隔离目录中驱动真实生产模块），不能只靠 UI 断言。

---

## 6. 常用命令

```powershell
# 测试（应用层）
cd C:/workspace/rokit/ai-launch-master
npx vitest run tests/video-cache-cleanup.test.js --reporter=basic

# 语法检查
node --check electron/store.js

# 数据中心一致性校验（只读）
node C:/workspace/AGENTHUB/scripts/check-datacenter.mjs
```

---

## 7. 相关规范索引

| 需要知道 | 去读 |
| --- | --- |
| 数据中心整体结构 | `C:\AgentHubData\README.md`、`DATA-CENTER.json`、`system/specs/SPEC-00` |
| 档案命名与元数据 | `system/specs/SPEC-01` |
| 项目档案结构 | `system/specs/SPEC-02` |
| 协作记录结构 | `system/specs/SPEC-03` |
| 访问与授权模型 | `system/specs/SPEC-07` |
| Agent 记忆管理 | `system/specs/SPEC-08` |
| 全局 Agent 身份定义 | `C:\Users\Administrator\.config\opencode\agents\m3-coordinator.md` |

> ⚠️ **M4 临时停用（2026-12-18）**：`m4-programmer.md` 已移出 OpenCode 可加载目录，
> 现存放于 `C:\Users\Administrator\.config\opencode\agents-disabled\m4-programmer.md`（文件内容未改）。
> 未经用户明确重新授权，**不得调用 M4、不得把开发任务派发给 M4、不得自动恢复**。
> 后续代码修改由 M3 自行承担；遇到能力或额度限制须向用户说明。
> 停用指令任务 ID：`OPENCODE-M4-TEMPORARY-SUSPENSION-001`。
