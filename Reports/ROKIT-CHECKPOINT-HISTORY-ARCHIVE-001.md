# Rokit 检查点历史章节归档（无独立报告支撑者）

> **归档原因**：2026-12-17 检查点精简时，以下章节在 `Reports/` 中**没有对应的独立报告**支撑。
> 为避免精简造成唯一信息丢失，先把原文完整落盘到本文件，再从检查点中移除。
> **本文件是这些章节的权威原文存档**，检查点只保留索引与结论。

**来源**：`.claude/checkpoint.md`（精简前版本，SHA-256 `80A99FB90BF84056…`，61,863 B，407 行）
**归档时间**：2026-12-17
**归档者**：M3（`AGT-MINIMAX-M3`）
**备份**：`C:\workspace\rokit\.claude\checkpoint.md.bak-20260717-precision`

---

## ⚠ 2026-12-17 复核补记（RECONCILIATION）

本次复核（`M3-CONTEXT-EFFICIENCY-OPTIMIZATION-001-RECONCILIATION`）发现：
首版归档**只覆盖了 4 个章节**，但备份中另有 **3 个章节的"实体裁定编号"在任何 `Reports/*.md` 中都查不到**
（`X-1~X-4`、`D-12~D-18`、`K-U2`）⇒ 若不补入，它们将成为**只存在于备份的孤儿信息**。

已按"最小必要"原则补入 §B-1 ~ §B-3（下方），保留**原文逐字**。
补记前的版本已备份为 `ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md.bak-20260717-recon`。

**判定依据**（M3 用脚本对 `Reports/*.md` 全量检索，边界 `(?<![A-Za-z0-9-])CODE(?![0-9])`）：

| 编号 | 原章节 | 检索结果 | 处置 |
|---|---|---|---|
| `X-1` ~ `X-4` | `0.8` UI 合并任务的互斥事实 | **任何报告中均无** | ⇒ 补入 §B-1 |
| `D-15` ~ `D-18` | `0.-2` M4-1 复核裁决 | **任何报告中均无** | ⇒ 补入 §B-2 |
| `D-12` ~ `D-14` | `0.0` S3 阶段裁决 | **任何报告中均无** | ⇒ 补入 §B-3 |
| `K-U2` | `0.8` 旧原因码映射表保护 | 任务书 R2 有语义等价的 `W-E` 条目，但**无 `K-U2` 编号** | ⇒ 补入 §B-1 |

> 其余章节的关键码（`D-19`~`D-24`、`E50`、`K-U3`、`K-U6`、`K-U8`、`F1`、`L2` 等）
> 经检索确认**已在** `ROKIT-MANUAL-CLEANUP-COMPLETION-M4-TASKBOOK-001.md`、
> `ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-M4-TASKBOOK-001-R2.md` 等报告中逐字保存 ⇒ 无需重复归档。

---

## 归档章节清单

| # | 检查点原章节 | 行号范围 | 是否有独立报告 |
|---|---|---|---|
| A-1 | `0.-5` 项目目录 vs 独立数据中心 长期规则建立 | 321–372 | ❌ **无** ⇒ 本文件归档 |
| A-2 | `0.-4` 用户叫停 · M4-4 已中断并归档 | 375–404 | ❌ **无** ⇒ 本文件归档 |
| A-3 | `0.-1.5` OpenCode 全局 Agent `m4-programmer` 配置 | 492–508 | ❌ **无** ⇒ 本文件归档 |
| A-4 | `0.-1` OpenCode 全局 Agent `m3-coordinator` 配置 | 511–546 | ❌ **无** ⇒ 本文件归档 |

> 其余章节（`0.8`/`0.9`/`0.7`/`0.6`/`0.-3`/`0.-2`/`0.0`/`0.`/`1`/`1.1`/`1.2`/`2`/`3`/`4`）均有 `Reports/` 下的独立报告支撑，
> 其详细过程已由那些报告保存，精简时改为在检查点中保留**结论 + 报告路径**，不重复正文。

---

## A-1 · `0.-5` 本轮（2026-12-16 12:00-12:30）· 项目目录 vs 独立数据中心 长期规则建立

**任务性质**：**非开发任务**。只读规范 + 建立长期规则文件。未开发功能、未恢复任何历史任务。

### 核实的关键事实（M3 亲自执行）

| # | 事实 | 证据 |
|---|---|---|
| F-1 | **`C:\workspace\AgentHubData` 是空目录**（0 项） | 递归计数 = 0 |
| F-2 | **真正数据中心 = `C:\AgentHubData`**，由 `C:\workspace\AGENTHUB\agenthub.data-center.json` 的 `dataCenter.root` 指定（可被 `AGENTHUB_DATA_CENTER_ROOT` 覆盖） | 读该配置文件 |
| F-3 | 数据中心有 **7 个领域**（PROJ/COLLAB/CONV/AGNT/MIG/SYS/TMP）+ `tmp`、**9 份 SPEC**、**23 份模板** | `DATA-CENTER.json` + 目录枚举 |
| F-4 | **M3 / M4 的 Agent ID 与记忆区已存在**：`AGT-MINIMAX-M3` → `agents/memory/minimax-m3/`；`AGT-MINIMAX-M4` → `agents/memory/minimax-m4/` | `AGENT-REGISTRY.json` |
| F-5 | **`projects/ROKIT/` 不存在**；`PROJECT-REGISTRY.json` 只登记 `PRJ-AGENTHUB` | 读登记表 + 目录枚举 |
| F-6 | `projects/README.md` 明写「**Rokit 及其他项目待后续阶段登记**」 | 读该 README |
| F-7 | **`collaboration/audits/` 层级已存在**（full / summaries / evidence），有 claude-permissions 审计先例 | 目录枚举 |
| F-8 | 数据中心校验**基线**：错误 1447 / 告警 830（全部集中在 `migration/` 暂存区的原始迁移载荷，非正规档案） | `node scripts/check-datacenter.mjs` |
| F-9 | 两个项目**原本都没有 `AGENTS.md`**；AGENTHUB 已有成熟档案体系（`FIRST-CONTACT-GUIDE.md` 含权威等级表、`docs/DATA-CENTER.md`、`project-records/`） | 目录枚举 + 读文件 |
| F-10 | Rokit 有 `Reports/`、`wip/`、`.bs3-tmp/` 等**过渡性工作产物**目录 | 目录枚举 |

### 建立的长期规则文件

| # | 路径 | 性质 | 作用 |
|---|---|---|---|
| 1 | `C:\Users\Administrator\.config\opencode\agents\m3-coordinator.md` | 修改（新增「文件存放规则」章） | M3 永久身份：项目 vs 数据中心边界、归档位置确定方法、接手项目的资料查阅顺序 |
| 2 | `C:\Users\Administrator\.config\opencode\agents\m4-programmer.md` | 修改（新增「文件存放规则」章 + 补充边界） | M4 永久身份：项目必需文件留项目内、独立报告入数据中心、汇报文件位置、只做任务书范围 |
| 3 | `C:\workspace\rokit\AGENTS.md` | **新建**（7674 B） | Rokit 项目级开发指引：三目录边界、项目内 vs 数据中心清单、查阅顺序、开发纪律、常用命令 |
| 4 | `C:\workspace\AGENTHUB\AGENTS.md` | **新建**（7609 B） | AgentHub 项目级开发指引：**导航式**（不复制既有档案），§6 明确「与既有档案的关系」避免双份维护 |

**未创建** `projects/ROKIT/`（未经授权，见 F-5/F-6）；**未修改**数据中心任何文件。

### 有效性验证（M3 亲自执行）

| # | 验证项 | 方法 | 结果 |
|---|---|---|---|
| V-1 | **数据中心未被改动** | 改动前后跑 `check-datacenter.mjs` 比对 | ✅ 计数**完全一致**（1447/830/50/69/88/866）⇒ 零改动 |
| V-2 | 历史遗留空目录未被误用 | 递归计数 | ✅ 仍为 **0 项** |
| V-3 | **M4 能正确理解规则** | 真实派发 `m4-programmer` 子代理回答 6 问 | ✅ **6/6 全对**（数据中心路径 / 报告落点 / 项目文件留项目内 / 私有记忆区 / 停止条件 / 相对路径） |
| V-4 | **M3 能正确理解规则** | 真实派发 `m3-coordinator` 子代理回答 6 问 | ✅ **6/6 全对**（含「不可自行创建 `projects/ROKIT/`」） |
| V-5 | 两个 Agent 文件 frontmatter 可解析 | node 解析 | ✅ `name`/`mode`/`model` 完好，body 含新章节 |
| V-6 | OpenCode 服务端热重载 | 日志 `agent.updated` 事件 | ✅ 两次保存均触发 |
| V-7 | **Rokit 项目代码未被本次任务改动** | `git diff --numstat` | ✅ 仍只有 M4-1 的 3 个文件；本次仅新增 `AGENTS.md`（未跟踪） |

### 记录的未解决问题

| # | 问题 | 处置 |
|---|---|---|
| U-1 | **Rokit 未在数据中心登记**（无 `projects/ROKIT/`） | 待用户授权后建立；在此之前 Rokit 报告暂放 `collaboration/reports/full/` |
| U-2 | 数据中心 **1447 错误 / 830 告警**（`migration/` 暂存区原始载荷缺 front-matter 等） | **超出本轮范围，未处理**；属迁移机制遗留问题 |
| U-3 | `migration/90-logs` 缺 `README.md`（校验报错 #1） | 同 U-2，未处理 |
| U-4 | Rokit `Reports/` 下 20+ 份报告仍散在项目根 | 本轮**不迁移**（禁止批量移动）；定稿后按规范归档，保留原件 |
| U-5 | `projects/ROKIT/` 缺 `PROJECT.md` 等 8 类必备档案 | 随 U-1 一并解决 |

---

## A-2 · `0.-4` 本轮（2026-12-16 11:30-11:40）· 用户叫停 · M4-4 已中断并归档

**事件**：用户指示「暂停所有开发和文件修改操作」并选择方案 **A = 立即停止 M4-4**；随后进一步要求归档状态 + 把「任务续接授权规则」写入永久 Agent 配置。

### 执行结果（M3 亲自核实）

| # | 事项 | 结果 |
|---|---|---|
| 1 | **中断 M4-4 子会话** | `session.interrupt` ⇒ `Interrupted session ses_d83419bb2ffeH16Iz60Lfccohg` |
| 2 | **确认已停止** | 会话表 `idle_outcome = **interrupted**`、`time_idle` = 02:51:13Z；`job` 表 **总数 0 / running 0**；最后动作是 `git status --porcelain`（只读），**停在只读调查阶段，未进入写入阶段** |
| 3 | **M4-4 授权范围 2 文件** | ❌ **均未修改** —— `git diff --numstat` 空；mtime 仍是 `store.js` 12/13 09:35、`p11-collect-asset-references.test.js` 12/09 17:01 |
| 4 | **禁改文件** | ❌ `main.js` / `preload.js` / `paths.js` / `video-source.js` / `ai-voice-cleanup.js` / `video-temp-cleanup.js` **全部未修改** |
| 5 | **未回滚任何代码** | 全仓改动仍只有 M4-1 的 3 个文件：`video-cache-cleanup.js` +376/−31、`index.html` +119/−16、`tests/video-cache-cleanup.test.js` +835/−0 |
| 6 | **历史文件全部保留**（未删除任何文件） | M4-4 任务书、M4-1 任务书、O-1/O-2/O-3 三份根因报告、M3 检查点、接续方案、P1-2 设计修订、`m3-verify-m41.js`、`wip/m4-1-subtitle-linkage.patch` —— **10/10 全部在位** |

### ★ 流程教训（已写入永久 Agent 配置）

- M3 在「配置全局 Agent」这类**插入性指令**完成后，**直接接续了上一轮未完成的 M4-4 派发**，未先向用户确认是否继续开发。
- **错在哪**：检查点里的「下一步 = 派 M4-4」是**待批准计划**，不是**已授权动作**；二者不可等同。
- **推广**：任何"检查点记录的下一阶段"，恢复前都必须先确认授权；**计划 ≠ 授权**。

### 恢复 M4-4 所需的前置条件（若将来用户重新授权）

1. 用户明确授权恢复（必需，不可由检查点代替）。
2. 任务书 `Reports/ROKIT-CLEANUP-M4-4-TASKBOOK-001.md` 仍然有效（授权 2 文件、6 条硬红线 R-1~R-6、T1~T15）。
3. 基线已变（相对任务书编写时）：8 文件回归现为 **284 条**（不再是 259），`m3-verify-m41.js` 现为 **14/14**（不再是 13/13）。
4. 验收闸门：8 文件回归 **≥284 且全绿** + `m3-verify-m41.js` 仍 **14/14** + `sourcesComplete` **不得**翻转（R-3）。

---

## A-3 · `0.-1.5` 本轮（2026-12-16 10:38）· OpenCode 全局 Agent `m4-programmer` 配置（M4）

**授权**：用户要求把 M4「程序员」身份配置为 OpenCode 全局永久 Agent；不得改 API Key / Provider / 其他模型配置；不得把临时任务内容固化进身份。

| 项 | 值 |
|---|---|
| 文件 | `C:\Users\Administrator\.config\opencode\agents\m4-programmer.md`（2458 B，与 `m3-coordinator.md` 同目录） |
| Agent ID | `m4-programmer`（frontmatter `name` 显式声明） |
| mode | `all` |
| model | `minimax/MiniMax-M4` |
| color | `#3fb950` |

- **未改动**：`opencode.json`（SHA-256 `1C8B4FAC…327F4`，写入前后一致，613 B）、`service.json`、项目代码。
- **验证**：`GET /api/agent` 列出 `m4-programmer`（mode=all，model=minimax/MiniMax-M4）；日志 `02:38:06Z` 出现 `agent.updated`；真实子代理自检 `ses_d8347860bffebI4mN4LsHkdRxS`（agent=m4-programmer，model=minimax/MiniMax-M4）自述身份正确。
- **未做**：未加权限规则（继承全局/项目权限）；未提交 Git。
- **观察（只读核实，未干预）**：M3 本会话派发的 M4-1 子代理 `ses_d834da34…`（agent=`general`）与 `ses_d83486c9…`（agent=`m3-coordinator`）都跑在 `minimax/MiniMax-M3` 上，**不是**用本 Agent。

> 注：M4 Agent 定义此后已被多次更新（2026-12-16 12:00「文件存放规则」章；2026-12-17「独立 M4 主会话身份」与「任务档案记录职责」两节），
> 实际内容以 `~/.config/opencode/agents/m4-programmer.md` 当前版本为准。

---

## A-4 · `0.-1` 本轮（2026-12-16 10:36）· OpenCode 全局 Agent `m3-coordinator` 配置

**授权**：用户要求把 M3「协调员」身份正式配置为 OpenCode **全局永久 Agent**，并明确要求「直接完成配置，不要只给操作教程」。

### 产出

| 项 | 值 |
|---|---|
| 文件 | `C:\Users\Administrator\.config\opencode\agents\m3-coordinator.md`（3245 B） |
| Agent ID | `m3-coordinator`（frontmatter `name` 显式声明，与路径派生 ID 一致） |
| mode | `all`（可作主 Agent，也可用作 subagent） |
| model | `minimax/MiniMax-M3` |
| color | `#4a9eff` |

### 未改动项（已核实）

- `opencode.json` **未改**（mtime 仍 `2026-12-16 10:26:14`，613 B）⇒ API Key / Provider / baseURL / 模型定义全部原样保留。
  - `provider.minimax.options.baseURL` = `https://api.minimaxi.com/anthropic/v1` ✓
  - `provider.minimax.models` = `MiniMax-M3,MiniMax-M4` ✓
  - 配置文件内**不含** API Key（Key 由环境注入）✓

### 有效性验证（M3 亲自执行）

| # | 验证项 | 方法 | 结果 |
|---|---|---|---|
| V-1 | frontmatter 可解析 | node 正则解析 + 逐字段打印 | ✅ 5 个字段全部正确 |
| V-2 | `opencode.json` 仍是合法 JSON | `require()` 加载 | ✅ VALID JSON |
| V-3 | **OpenCode 实际发现该 agent** | 日志 `~/.local/share/opencode/log/opencode.log` | ✅ `02:36:15`（= 文件创建时刻）出现 `event.type=agent.updated`，`location.directory="C:\Users\Administrator"`（全局目录） |
| V-4 | **功能验证** | 以 `agent: "m3-coordinator"` 派发子代理，令其自述身份 | ✅ 4/4 全部正确：名称、角色定位、模型 `minimax/MiniMax-M3`、默认派发 M4 编码 |

### 身份规则内容（固化到全局文件，**不含**本项目临时任务）

固定职责：需求分析 / 总体规划 / 任务拆分与派发 / 进度跟踪 / 代码审核 / 最终验收；
编码委派原则（优先交给 M4）、独立验收原则（不采信自报，用独立命令核实）、上下文延续（写项目检查点，不固化到 Agent 文件）、工作纪律（先核实再断言、区分事实与推断、授权边界是硬约束）、报告风格。

**遵守「不把当前会话的临时任务内容固化成永久身份规则」**：Rokit 的清理功能任务上下文**只**写在 `Reports/` 与本检查点，Agent 文件内不含任何 Rokit 专属内容。

> 注：M3 Agent 定义此后已被多次更新（2026-12-16 12:00「文件存放规则」章；2026-12-17「独立 M4 主会话协作机制」「任务档案与全过程记录」两章与工作规范章节）。
> 实际内容以 `~/.config/opencode/agents/m3-coordinator.md` 当前版本为准。


---

## B. 复核补记：备份中「无任何报告支撑」的裁定（2026-12-17 复核追加）

> 以下内容在 `Reports/` 全量检索中**无任何命中**，且首版归档遗漏 ⇒ 属只存在于备份的孤儿信息，现按原文补入。

## B-1 · `0.8` 节 · UI 合并任务的互斥事实与旧原因码映射表保护

原章节：`## 0.8 本轮（2026-12-16）· ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001 接手 + 事实核实 + 互斥裁定`

|---|---|---|
| X-1 | 模块顶层用 `/* ===== 视频缓存管理（设置页 · 第七分区）=====` … `END ===== */` 切 `UI_BLOCK`，**找不到即 `throw`** ⇒ 删 UI 块 ⇒ 121 条全失败 | `:1246-1253` |
| X-2 | E50 要求 `cfgCacheScanBtn` / `cfgCacheOpenRecorder` / `cfgCacheCleanRecorder` 等 id **必须存在** ⇔ 用户要求删除 | `:928-932` |
| X-3 | K-U3 / K-U6 / K-U8 要求 `cfgCacheCleanFinalAssets` / 确认文案含「字幕与静帧孤儿文件」**必须存在** ⇔ 用户要求删除 | `:3177-3178` / `:3263` / `:3314` |
| X-4 | 受影响的**渲染层 UI 契约断言行共 29 行**（M3 脚本精确枚举，边界明确） | M3 枚举结果 |
**M3 裁定 = 选项 A（受控放宽 R-6）**：
- **不得删用例 / 不得弱化为恒真断言**；改写后必须**正向断言新 UI 的具体契约**。
- **不得删旧原因码中文映射表**（`K-U2` / `K-U2b` 校验后端原因码映射 ⇒ W-E）。
- `UI_BLOCK` 切片标记必须与 `index.html` 同步更新，**不得**删 throw 绕过。
- 任务书版本：`Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-M4-TASKBOOK-001-R2.md`（取代 R1）。

## B-2 · `0.-2` 节 · M4-1 复核裁决

原章节：`## 0.-2 本轮（2026-12-16 10:45-11:00）· M4-1 子代理被取消后的 M3 复核`

- **D-15**：M4-1 **核心逻辑已达标**（14/14 + 259/259 + 语法正确 + 两个陷阱规避正确）⇒ **不返工重做**。
- **D-16**：剩余缺口只有 **2 项**（`index.html` UI + 增量测试用例）⇒ 派**续作任务**补齐，不重复已完成部分。
- **D-17**：验收脚本夹具缺陷已修正并留证（脚本内已写明修正原因），**M4-1 的完成标准仍为 14/14**。
- **D-18**：派发 **M4-1 续作子代理**（`ses_d83486c93ffetFXH0zSFbQpEIk`），范围**仅 2 个文件**：`index.html`（UI）+ `tests/video-cache-cleanup.test.js`（T1~T12 增量用例）。**明确禁止改动已完成的 `electron/video-cache-cleanup.js`**。
  - 续作验收闸门：96 条 + 新增全绿 / 8 文件 259 条**只增不减** / `m3-verify-m41.js` 14/14 / `node --check` exit 0。
  - 完成标准达成后，M4-1 整体才算交付；随后才派 **M4-4**（任务书 `Reports/ROKIT-CLEANUP-M4-4-TASKBOOK-001.md` 已就绪）。

## B-3 · `0.0` 节 · S3 阶段裁决

原章节：`## 0.0 本轮（2026-12-16 10:25-10:40）· 清理功能开发恢复 · 事实核验`

- **D-12**：**不应用** `wip/m4-1-subtitle-linkage.patch`。它是语法损坏的半成品；M4-1 重新派发，以 HEAD `30d67d0` 为基线重做，M4 可参考该 patch 的设计但不得直接 apply。
- **D-13**：**M3 不承担编码**。M4-1 全部实现交 M4；M3 负责任务书、验收闸门、复核。
- **D-14**：**M3 验收闸门不放宽**：`node .bs3-tmp/m3-verify-m41.js` 必须从 **7/13 → 13/13**；同时 259 条回归基线不得有任何减少。
### 派发状态

---

*本文件为归档存档，不进入数据中心（属项目内文档）。检查点中的对应位置保留一行索引指向本文件。*
