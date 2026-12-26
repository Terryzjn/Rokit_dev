# ROKIT-CLEANUP-MINIMAX-HANDOFF-BASELINE-001 · Minimax Code 实施交接基线

- 任务标识：**ROKIT-CLEANUP-MINIMAX-HANDOFF-BASELINE-001**
- 执行主体：**M3 父会话**（本文件由父会话创建）
- 交接对象：**Minimax Code**（后续实施方）
- 阶段：**HANDOFF BASELINE CREATION**（只读核查 + 本报告写入）
- 授权边界：**未授予生产代码修改授权**。本轮仅新增本报告一个文件。
- 生成日期：2026-12-09

---

## 0. 本文件的定位与使用方法

本文件是给 Minimax Code 的**实施起点**，不是设计书，也不是任务书。

它回答三个问题：

1. 前人已经做完了什么、裁定成了什么（**不要重新审计**）。
2. 现在代码里还差什么、错在哪（**不要凭旧对话记忆改代码**）。
3. 下一步先动哪一处、为什么（**阶段顺序有硬依赖，不可自行并行**）。

**权威来源优先级**（冲突时以此为准）：

| 层级 | 文件 | 说明 |
|---|---|---|
| 1 | 根会话裁定原文 | 最高权威 |
| 2 | `Reports/ROKIT-MANUAL-CLEANUP-S1.5-GPT-DECISIONS.md` | Q1–Q8 正式裁定（仓库内） |
| 3 | `.../m4-engineer/scratch/ROKIT-CLEANUP-U-A-ROOT-DECISIONS-FINAL-RECONCILIATION-003-M3-REPORT.md` | 十九项裁定最终整合（仓库外） |
| 4 | `.../m4-engineer/scratch/ROKIT-CLEANUP-S2-B-IMPLEMENTATION-DEPENDENCY-PLAN.md` | 实施依赖主计划（仓库外） |
| 5 | `.../m4-engineer/scratch/ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-REPORT.md` | 8 阶段路线图 + P0 拆分（仓库外） |

> ⚠️ **重要**：S2-A、S2-B、U-A 系列报告**不在仓库 `Reports/` 目录**，而在 M4 工程执行者的 scratch 目录。路径见 §1.2。Minimax Code 开工前必须能读到这些文件。

---

## 1. 当前仓库真实状态

### 1.1 Git 基线（实测，2026-12-09）

| 项 | 实测值 |
|---|---|
| 分支 | `main` |
| HEAD | `36be47fffa854e97b964e760eb1a697ccad51094` |
| HEAD 提交 | `docs: record M3 independent review conclusion in S1 baseline report` |
| 与 `origin/main` 偏离 | `0 / 0`（完全同步） |
| `git status --short` | **35** 行 |
| `git status --porcelain=v1 -uall` | **208** 行 |
| 已跟踪已修改 | **0**（`git diff --name-only` = 0） |
| 已暂存 | **0** |
| `Reports/` 下文件数 | 8（本文件写入后为 9） |

**清理功能相关的两个已提交 commit**：

- `c66eaf2` — `feat: develop automatic and manual cleanup features`（主实现）
- `1368642` — `增加了自动清理文件功能，防止音视频文件一直增加`（S1-B 报告记录的基线 HEAD）

> **工作区当前无任何已跟踪改动**。208 个未跟踪条目是历史遗留产物（含 `.agents/`、`handoff/`、`ai-launch-master/tests/_verify_*.js` 等），**不属于本专项范围，不得清理**。

### 1.2 权威文档的实际存放位置（实测）

**仓库内** —— `C:\workspace\rokit\Reports\`：

| 文件 | 字节 | 状态 |
|---|---|---|
| `ROKIT-MANUAL-CLEANUP-001-audit.md` | 28,873 | S1 只读审计，已完成 |
| `ROKIT-MANUAL-CLEANUP-002-design.md` | 38,563 | S2 设计，已完成 |
| `ROKIT-MANUAL-CLEANUP-003-roadmap.md` | 43,715 | S3 路线图 + D1–D10，已完成 |
| `ROKIT-MANUAL-CLEANUP-S1-BASELINE.md` | 48,747 | S1 只读基线，结论 **CONDITIONAL PASS** |
| `ROKIT-MANUAL-CLEANUP-S1.5-lifecycle-model.md` | 49,320 | S1.5 生命周期核查，已完成 |
| `ROKIT-MANUAL-CLEANUP-S1.5-GPT-DECISIONS.md` | 24,135 | **Q1–Q8 正式裁定** |
| `ROKIT-MANUAL-CLEANUP-S1.5-GPT-DECISIONS.sha256` | 194 | Q1–Q8 权威副本旁证：`bytes=24135` / `lines=167` / `branch=main` / `head=1368642` / md5 指纹 `3a9785bb…c706fac` |
| `ROKIT-CLEANUP-S1-GIT-BASELINE-REPORT.md` | 30,779 | S1-B Git 基线整理，已完成并经 M3 复核 |
| `delivery-003/P00–P03.md` | — | S3 路线图分片投递（P02b/P03 内容重叠） |

**仓库外** —— `C:\Users\Administrator\.minimax\agents\m4-engineer\scratch\`（**关键，实施前必须读**）：

| 文件 | 字节 | SHA256 | 状态 |
|---|---|---|---|
| `ROKIT-CLEANUP-S2-B-IMPLEMENTATION-DEPENDENCY-PLAN.md` | 132,775 | `ABD2FDB…2BCD059` | **已确认存在**，1083 行 |
| `ROKIT-CLEANUP-S2-B-S2A-CORRECTIONS-SUPPLEMENT.md` | 73,740 | `84179935…70D267` | **已确认存在**，458 行 |
| `ROKIT-CLEANUP-U-A-ROOT-DECISIONS-FINAL-RECONCILIATION-003-M3-REPORT.md` | 32,273 | `96CCFD676D2FF1A0753334760A59B39A4DBCC031D760BF77F67F38135DA531AE` | **已完成**，313 行 |
| `ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-REPORT.md` | 66,963 | `28AFC2F0…9B0364` | **已完成**，658 行（8 阶段路线图来源） |
| `ROKIT-CLEANUP-U-A-ROOT-DECISION-RECONCILIATION-001/002-M3-REPORT.md` | 22,499 / 28,334 | — | 已完成（CORRECTION-003 的前置轮次） |
| `ROKIT-CLEANUP-U-A-FINAL-RECONCILIATION-COUNT-AND-GATE-CLARIFICATION-004-M3-REPORT.md` | 25,477 | — | 已完成 |
| `ROKIT-CLEANUP-U-A-AUTHORIZATION-STATE-WORDING-CLARIFICATION-005-M3-REPORT.md` | 12,960 | — | 已完成 |
| `ROKIT-CLEANUP-S3-PREPARATION-...-CORRECTION-001/002-M3-REVIEW.md` | 12,868 / 11,805 | — | 已完成（M3 复核） |

> **CORRECTION-003 的 SHA256 与任务书给定值逐字一致**（`96CCFD67…531AE`），文件位于仓库外的 m4-engineer scratch 目录。**它不是"未完成"，而是"已完成但不在仓库内"**。同目录还有 `_backup_U-A-003-CORRECTION-001/002/` 两份历史备份，无需处理。

---

## 2. 已完成阶段与证据来源

| 阶段 | 状态 | 证据文件 | 关键产出 |
|---|---|---|---|
| **S1** 只读审计 | ✅ 已完成 | `001-audit.md` | 52 项问题总清单、调用链与风险基线 |
| **S1-B** Git 基线 | ✅ 已完成（M3 复核通过并勘误） | `ROKIT-CLEANUP-S1-GIT-BASELINE-REPORT.md` | Git 基线、单点脱敏、产物级排除项哈希 |
| **S1** 核心文件基线 | ⚠️ **CONDITIONAL PASS** | `S1-BASELINE.md` | A/B/C/D 分类修改保护清单；3 项待 GPT 确认 |
| **S1.5** 生命周期核查 | ✅ 已完成 | `S1.5-lifecycle-model.md` | 临时资产生命周期模型 |
| **S1.5** 正式裁定 | ✅ 已完成 | `S1.5-GPT-DECISIONS.md` | **Q1–Q8 八项裁定**（权威） |
| **S2** 设计审查 | ✅ 已完成 | `002-design.md` | 业务规则口径来源 |
| **S3** 路线图 | ✅ 已完成 | `003-roadmap.md` + `delivery-003/` | D1–D10 决策项 |
| **S2-A** 自动清理审计 | ✅ 已完成 | `scratch/ROKIT-CLEANUP-S2-A-AUTO-CLEANUP-AUDIT.md` | 自动侧审计结论 |
| **S2-B** 实施依赖计划 | ✅ 已完成 | `scratch/...-S2-B-IMPLEMENTATION-DEPENDENCY-PLAN.md` | 主计划（P1-1/P1-2/P1-3/P1-4…） |
| **S2-B** S2-A 勘误补充 | ✅ 已完成 | `scratch/...-S2-B-S2A-CORRECTIONS-SUPPLEMENT.md` | 对 S2-A 的逐条勘误 |
| **U-A** 根裁定整合 | ✅ 已完成 | `scratch/...-U-A-ROOT-DECISIONS-FINAL-RECONCILIATION-003-M3-REPORT.md` | **十九项裁定**（U-1…U-8 + S-1…S-7 + Q-1…Q-4） |
| **S3** 准备与 P0 拆解 | ✅ 已完成（规划） | `scratch/...-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-REPORT.md` | **8 阶段路线图** + P0 三子任务 12 项拆分 + 17 场景矩阵 |
| **S3 生产代码实施** | ❌ **未开始** | — | — |

> **标注纪律**：未实施的阶段一律标"未开始"。本文件中**没有任何一个 U-A 裁定被描述为已落地**——它们目前**全部只是裁定**。

---

## 3. 已通过的设计裁定摘要（实施必须继承）

### 3.1 U-A 十九项裁定（CORRECTION-003 最终整合版）

**U-A 原八项**：

| # | 裁定 |
|---|---|
| **U-1** | 删除作品**不得**级联删除 `pubs` 发布记录 |
| **U-2** | 历史 `video_path=''` 必须视为 unconfirmed，**不得**解释为"无引用" |
| **U-3** | 无法确认历史路径 ⇒ 相关成品视频清理必须 **fail-closed** |
| **U-4** | **不得**用当前 `finalVideo:<workId>` 映射冒充历史发布路径的完整证明 |
| **U-5** | **不得**把保护扩大到有独立完整证据证明无关的临时音频、字幕等资产 |
| **U-6** | `pubs` v13 新增 `video_path`，但**不得伪造或推测历史路径**；历史空值保持未确认 |
| **U-7** | 发布顺序：**确认身份路径 → 写入 `pubs.video_path` → 确认持久化 → 才能清理/更新 `finalVideo:` 映射** |
| **U-8** | P1-2 与 P1-2b **同批或严格串行**；P1-2b 独立落实 `S1.5-ROOT-GPT-D2` |

**七项补充裁定**：

| # | 裁定 |
|---|---|
| **S-1** | 存在未解决历史空路径记录 ⇒ 所有受管理最终成品视频**暂时禁止**自动删除或转移 |
| **S-2** | 保护范围**限定最终成品视频**，不扩至临时音频、字幕、静帧 |
| **S-3** | `finalVideo:<workId>` 仅为**候选资产线索**，不得作历史发布路径完整性证明 |
| **S-4** | **不得**自动猜测、推测或回填历史路径 |
| **S-5** | 取得可信的历史记录、文件身份及路径对应证据后才允许解除 |
| **S-6** | 未完成可信核实或经单独授权明确处置前，删除与转移**均** fail-closed |
| **S-7** | v13 迁移成功、新发布记录写入路径**均不能自动解除**历史保护 |

**Q-1 ~ Q-4（本轮根会话裁定，CORRECTION-003 新增）**：

| # | 裁定 |
|---|---|
| **Q-1** | 采用**消费层方案 B**。`collectAssetReferences(path)` 保持路径级枚举职责；历史空路径是**全局未解决状态**，**不得**伪装成具体 path 的引用；最终成品视频专用消费层增加**全局保护闸门**；**四类消费方**（自动清理 / 手动清理 / 作品删除回收 / 未来成品视频转移）**均须服从** |
| **Q-2** | 保护范围含**两个**受管根目录：`temp/videos/final/` 与 `work-videos/`，**以当前 `managedFinalVideoRoots()` 生产代码判定为依据** |
| **Q-3** | 只要仍有一条历史空路径记录未解决 ⇒ 两个受管根中**所有**最终成品视频继续受保护；**逐条核实 ≠ 逐条解除** |
| **Q-4** | 解除**必须人工审核并明确授权**；程序可辅助收集校验证据但**不得自动解除**；**本任务不设计/实施历史路径回填与历史数据修复** |

**全局保护闸门的解除条件（Q-3 + Q-4 合取，fail-closed）**：

```
受管成品视频（两受管根内）允许删除或转移 ⟺
   ① 全部历史 pubs.video_path='' 记录均已【逐条核实完毕 或 经明确授权处置完毕】
   AND ② 不存在【其他任何身份或路径未确认的历史发布记录】
   AND ③ 已完成【可审计的人工审核】
   AND ④ 已获得【明确授权解除全局保护】
   （任一不满足 ⇒ 保持保护；『未解决记录数 = 0』不得单独作为自动解除条件）
```

**三个不得自动解除的触发**（Q-4）：① 当前 `finalVideo:` 映射存在；② `pubs` v13 迁移成功；③ 新发布记录已写入路径。

### 3.2 枚举层与消费层的职责边界（Q-1 方案 B，不可违反）

```
┌─ 枚举层  store.collectAssetReferences(path) ─────────────────┐
│   职责：按 path 枚举四类引用                                  │
│   返回：{ references, unconfirmed, error }                    │
│   ★ 只负责统一枚举引用，不执行删除或转移                      │
│   ★ 历史空路径【不得】伪装成具体 path 的引用                   │
│   ★ 本接口【不得】承载全局历史保护状态                        │
└───────────────────────────────────────────────────────────────┘
                            ↓
┌─ 消费层  最终成品视频专用闸门（方案 B · Q-1）────────────────┐
│   闸门条件：∃ 任何未解决的历史发布记录，包括：                 │
│             ① 历史 pubs.video_path='' 记录；                  │
│             ② 其他身份或路径未确认的历史发布记录              │
│   作用域：managedFinalVideoRoots() 的两个受管根（Q-2）         │
│            ① temp/videos/final/   ② work-videos/             │
│   不作用于：临时音频 / 字幕 / 静帧 / 录屏等非成品资产（S-2）  │
│   四类消费方必须一致：自动清理·手动清理·删除回收·未来转移      │
└───────────────────────────────────────────────────────────────┘
```

> **重要澄清**（实测代码依据，见 §3.4）：S-2"不扩散到临时音频/字幕"**不需要新增字段或新表**。成品视频与其余资产在代码层已天然分离 —— `assessFinalVideoCleanup` 仅被成品视频路径调用；自动侧只有一个组；手动侧 `scanFinal` 与 `scanRecorder` 独立扫描。

### 3.3 S1.5 Q1–Q8 正式裁定（仓库内权威）

| # | 裁定要点 | 落点 |
|---|---|---|
| **Q1** | 发布记录独立于作品删除；删除作品时**先**将可确认的本地视频路径写入发布记录，**再**处理作品映射；无法确定路径时**必须保守保护**，不能因路径为空就放行；**不得**简单标记为"已删除" | S3 / S4 |
| **Q2** | `temp/videos/final/` 下的 `sub-*.ass`、`frz-*` **纳入**清理；必须确认所属合成任务已结束；正在被编辑器/FFmpeg 使用的**必须保护**；清理失败**保留文件并记录失败**；受白名单限制；**不得**清理用户原始字幕或导入素材 | S6 |
| **Q3** | `temp/videos/work/`（转码中间物）与 `temp/videos/source/`（上传工作副本）**分开处理**，**不得共用同一清理时机**；转码完成不代表 source 可删；原始用户文件不得因工作副本清理而被删除；引用状态不明时**保留** | S6 |
| **Q4** | 音频采用与视频**同等级**安全原则：拒绝符号链接和越界路径；识别文件身份，不能只靠文件名正则；正在生成/混音/播放/被作品引用的音频**必须保护**；用户原始音源与 `voice-profiles/` **永久保护**；**fail-closed** | S2 / S6 |
| **Q5** | **禁止**同步 SHA-256 计算大文件；用**异步流**；结果**持久化**；普通扫描先做元数据快速筛选；严格确认身份时再异步计算完整指纹；**指纹未完成或失败 ⇒ 不得认定资产可删除**；`size+mtime` 不能替代内容身份确认 | S2 |
| **Q6** | 未关联目录采用 **`unlinked-videos/`**；在 `RELATIVE_DIRS` **新增独立目录定义**，**不改变现有目录**；**不加入**自动/手动清理白名单；**不在**启动/退出/作品完成时自动清理；用户可通过受控打开功能查看管理；**"未关联"不代表用户不再需要** | S4 / S7 |
| **Q7** | 映射指向不存在文件：区分「**确实不存在**」→ 可标 `stale`；「权限不足/检查失败/无法确认」→ **fail-closed**；**不得仅因文件不存在立即删除映射记录**；**保留 stale 记录**用于诊断恢复；路径后来出现不同内容时**不得仅凭路径相同**认定同一视频 | S3 |
| **Q8** | **优先复用 `settings_kv`**，不新增 `asset_records` / `pending_ops` 两张表。键前缀：`savedVideo:` / `assetRecord:` / `pendingOp:`；`pendingOp:` 必须有唯一 ID、操作类型、源路径、目标路径、资产指纹、当前阶段、创建时间；**文件操作前持久化，完成后清除**；操作**可恢复、可幂等**；KV 不等于可忽略事务一致性 | S2 / S4 / S5 |

> ⚠️ **Q6 的目录名是 `unlinked-videos/`（中划线），不是 `unlinkedVideos`。** 后者是 `RELATIVE_DIRS` 中的**键名**，两者不可混用：键名待定（见 §9 U-6），目录名已裁定为 `unlinked-videos/`。

### 3.4 已裁定的"不扩散"与"不自动解除"的代码级依据（实测）

| 事实 | 位置 | 意义 |
|---|---|---|
| `assessFinalVideoCleanup` **仅**被成品视频路径调用 | `video-temp-cleanup.js:166`、`main.js:89`、`video-cache-cleanup.js` `scanFinal` | 临时音频/字幕/静帧**不经过**该判定 |
| 自动侧只有**一个**组 | `video-temp-cleanup.js:149-152` | final 组独立于 recorder/voice 组 |
| 手动侧 `scanFinal` / `scanRecorder` **独立扫描** | `video-cache-cleanup.js:423` / `:303` | 成品与录制分属不同 scan |
| **两个受管根**已由生产代码给出 | `main.js:2051-2063` `managedFinalVideoRoots()` → `tempFinalVideos` + `workVideos` | **Q-2 范围无需新定义** |
| 成品目录范围判别器已存在 | `main.js:2216-2222` `isInsideFinalVideoDir()` | 可作"受管理最终成品视频"判定 |
| 清理侧已有 `isManaged` 回调 | `video-temp-cleanup.js:159-164` | 路径范围已在删除前判定 |

---

## 4. 尚未实施的功能与已确认缺陷（**本轮不修复**）

### 4.1 U-A 裁定的落地状态：**零实施**

| 裁定要求 | 当前代码实测 | 状态 |
|---|---|---|
| `store.collectAssetReferences(path)` | **全仓库无此方法**（`grep` 零命中） | ❌ 未实现 |
| `unlinkedVideos` 目录键 | **全仓库无此标识符**（`grep` 零命中） | ❌ 未实现 |
| `pubs.video_path` 列 | `pubs` 表**无该列**；`store.js` 中 `video_path` 仅出现在**无关的**视频占用锁表（`store.js:498`） | ❌ 未实现 |
| `pubs` schema v13 | `store.js:152` `const CURRENT_VERSION = 12;` | ❌ 未实现 |
| `settings_kv` 的 `savedVideo:` / `assetRecord:` / `pendingOp:` 前缀 | 仅 `finalVideo:` 存在（`store.js:173`） | ❌ 未实现 |
| 全局保护闸门（消费层） | 无 | ❌ 未实现 |
| `RELATIVE_DIRS` 九键 | `paths.js:27-37` 九键**原样未动**（`videos`/`savedVideos`/`workVideos`/`tempFinalVideos`/`tempWorkVideos`/`tempSourceVideos`/`tempRecorderVideos`/`voiceProfiles`/`tempVoices`） | ✅ 保持原状（符合 Q6 要求） |

### 4.2 已确认的真实代码缺陷（逐条实测复核）

#### 缺陷 ① —— `store.js:3531-3532`：catch 块引用未声明变量

```js
3531:    } catch (_e) {
3532:      return { references: [], unconfirmed: true, error: String((e && e.message) || e) };
```

catch 绑定名是 `_e`，但函数体引用 `e` → **`e` 未声明 → 抛 `ReferenceError`**。

**影响**：`_collectPlanVideoReferences` 的异常分支**根本走不通**。本应 fail-closed 返回 `{references:[], unconfirmed:true, error:<真实错误>}`，实际抛出未捕获的 `ReferenceError`。`assessFinalVideoCleanup` 依赖该函数不抛错（主计划 §5.3 汇总判定明确指出 P1-1 依赖此项先修）。

**当前状态**：**未修复**。修复范围仅 `:3531-3532` 两行，把绑定名与引用名改为一致，**不得改变返回形状**。

#### 缺陷 ② —— `main.js:2792-2799`：删除作品时直接删除成品视频

```js
2792:    // 9) 没有任何其它引用 → 安全删除文件
2793:    const un = _safeUnlinkManagedArchive(candidate);
```

`_safeUnlinkManagedArchive`（`main.js:2671`）内部执行 `fs.unlinkSync`。

**影响**：与 U-A「删除作品后，若成品视频无其他引用，**应转移至未关联目录而不是直接删除**」**直接冲突**。用户在删除作品后**无法回看该视频**。

**当前状态**：**未修复**。转移目标目录 `unlinked-videos/` 尚不存在，且转移需要 `pendingOp:` 写前落库机制（S4），因此此项**不能单独修**，必须在 P3-3 阶段整体落地。

#### 缺陷 ③ —— `store.js:1316` / `store.js:1331`：删除作品级联删除发布记录

```js
1316:      const pubRes = this.run('DELETE FROM pubs WHERE work_id = ?', [id]);   // SQLite
1331:      this.data.pubs = this.data.pubs.filter(p => p.work_id !== id);        // JSON
```

**影响**：直接违反 **U-1**（删除作品不得级联删除 `pubs` 历史发布记录）与 **Q1**（发布历史独立于作品生命周期）。同时导致 `deleteWork` 在 `store.js:1327/1336` 释放 `finalVideo:` 映射后，该视频**既无发布记录保护、也无映射保护**，形成误删窗口。

**当前状态**：**未修复**。需在 P1-2 + P1-2b 阶段处理（SQLite 与 JSON 双模式均须覆盖），且**禁止**加 `work_deleted` 标记（Q1 禁止）、**禁止**删历史行。

#### 缺陷 ④ —— `main.js:2609` / `main.js:2611`：删除侧 fail-open（两处）

```js
2606:  const out = { realWorkIds: [], draftOwnerIds: [] };
2609:  if (!store || typeof store._listSettingKv !== 'function') return out;   // store 不可用 → 返回"无引用"
2611:  try { rows = store._listSettingKv(FINAL_VIDEO_KEY_PREFIX) || []; } catch (_e) { return out; }  // 查询抛错 → 同样返回"无引用"
```

**影响**：**"查不到引用"与"未能确认引用"被混为一谈**。store 不可用或查询抛错时，返回空引用集合 ⇒ 删除侧按"确实无引用"处理 ⇒ **删除仍被引用的成品视频**。

**当前状态**：**未修复**。须改为返回 `{references, unconfirmed, error}` 三元组，且 `unconfirmed:true` + `error` 非空是与"无引用"区分的唯一手段。

#### 缺陷 ⑤ —— R15：自动侧与手动侧 `final` 正则不一致

| 位置 | 正则 | 差异 |
|---|---|---|
| `video-temp-cleanup.js:55` | `/^final-[\w-]+\.mp4$/i` | `\w` 不含中文、空格 |
| `video-cache-cleanup.js:32` | `/^final-[^\\/:*?"<>|]*\.mp4$/i` | 排除非法字符，**允许中文与空格** |

**影响**：同一个文件在自动清理与手动清理下**判定结果不同**。例如 `final-你好世界.mp4`：手动侧匹配、自动侧不匹配。

**当前状态**：**未修复**。须统一为**单一真源常量**，但**禁止**把三类资产规则合并为一个多模式正则、**禁止**把 `sub-*.ass` / `frz-*` 纳入成品判定。

#### 缺陷 ⑥ —— R17：自动侧活动资产保护不足

自动侧 `video-temp-cleanup.js:143` **仅消费单路径 `opts.protectPaths`**；手动侧 `video-cache-cleanup.js:247` 有完整 `collectActivePaths(group)` 枚举。

**影响**：自动清理**只保护一个**当前会话路径，**未枚举**全部活动资产 ⇒ 活动中的录屏/成品可能被自动删除。

**当前状态**：**未修复**。必须做到"自动与手动清理的**保护输入等价**"——**不能仅仅因为两者调用同一判定函数就宣称安全能力一致**。

#### 缺陷 ⑦ —— R1：`assessFinalVideoCleanup` 不校验文件存在性

`store.js:3594-3600` 判定"无法确认是 Rokit 管理的成品视频 → 保留"，但**全程未检查目标文件是否真实存在**。

**影响**：违反 **Q7**。需区分「确实不存在」→ 可标 `stale`；「权限不足/检查失败」→ **fail-closed**。

#### 缺陷 ⑧ —— R3：音频侧使用 `statSync`（跟随符号链接）

`ai-voice-cleanup.js:54` 使用 `fs.statSync`（**跟随符号链接**），而视频侧用 `lstatSync` + `isSymbolicLink()` 显式拒绝。

**影响**：违反 **Q4**「拒绝符号链接和越界路径」。

### 4.3 现有测试现状（实测用例数）

| 测试文件 | `it()` 数 | 字节 | 状态 |
|---|---|---|---|
| `tests/work-video-reclaim.test.js` | **31** | 24,825 | 现有；**用例 1–3 的期望与新转移语义冲突**，P3-3 需同步改写 |
| `tests/video-temp-cleanup.test.js` | 46 | 31,487 | 现有 |
| `tests/plan-video-lifecycle.test.js` | 26 | 24,578 | 现有；P0-1 回归用例加在此处 |
| `tests/paths.test.js` | 21 | 12,721 | 现有；**`:146` 键集合精确相等断言**，P3-2 必须更新 |
| `tests/video-cache-cleanup.test.js` | 92 | 103,281 | 现有 |
| `tests/final-video-mapping-lifecycle.test.js` | 16 | 14,789 | 现有；**已知 4 项失败（疑 ABI）** |
| `tests/ai-voice-cleanup.test.js` | 12 | — | 现有 |

**尚未编写的新增测试**（规划中，Minimax Code 需按阶段补齐）：

- `store.js:3531-3532` 缺陷回归用例（真实 Store + 注入异常，**非 mock**）→ `plan-video-lifecycle.test.js`
- 删除侧两个 fail-open 用例 + 控制组（断言含 `fs.existsSync`）→ `work-video-reclaim.test.js`
- P0-3 四类状态逐格断言（`referenceSourcesComplete` 四态）→ `video-temp-cleanup.test.js`
- 正则一致性测试（≥20 样本，含 `final-你好世界.mp4`、`final-my video.mp4`）
- `pubs` v13 迁移与双模式断言 → 建议新增 `tests/pubs-migration.test.js`
- 场景 A 顺序断言（映射清理在持久化成功之后）
- `unlinkedVideos` 目录定义断言 + 两侧白名单排除 grep 断言
- 5×5 引用矩阵集成套件（P4-2）

**测试基线风险（须在阶段 A 首次运行时确认）**：U-9 —— 上一轮 **181 用例**基线**未复跑**（纯静态分析），须在阶段 A 的第一次测试运行时验证是否仍成立。U-10 —— `extractFn` 夹具在引入新依赖后的行为未验证。

> **R-A 风险（务必先读）**：`extractFn` 夹具未跟上时，测试会以 `ReferenceError` 失败，容易被**误判为实现回归**。每个改动 `_collectVideoMappingOwners` / `deleteWorkAndReclaimVideo` 的任务，**必须同步扩展 `loadMainFns` 的 `src` 数组与 `makeStore` mock**。

### 4.4 尚未实施的功能清单（按裁定归位）

| 功能 | 归属裁定 | 阶段 |
|---|---|---|
| 异步 SHA-256 指纹 + `assetRecord:` 持久化 | Q5 / Q8 | F |
| 音频身份校验与活动保护（symlink 拒绝） | Q4 | F |
| `savedVideo:` 用户主动保存标记 | Q8 / D4 | F |
| `pendingOp:` 可恢复、幂等的待处理操作 | Q8 | F |
| `sub-*.ass` / `frz-*` 纳入自动清理 | Q2 | H |
| `source` / `work` 分离的生命周期清理 | Q3 | H |
| 异常退出后的临时视频回收（会话完成标记） | D3 | H |
| 计划任务归档与重启恢复 | D7 / Q8 | H |
| `unlinkedVideos` 目录 + 成品视频转移 | Q6 / D9 | F / G |
| 未关联目录的受控打开入口（UI） | Q6 | H |
| 手动清理 UI 的最终形态 | — | H |

---

## 5. Minimax Code 后续实施阶段与依赖关系

> 阶段划分源自 `S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-REPORT.md` §20（8 阶段）与 §21（实施顺序）。**本节不推翻该划分**，仅在交接层面补充说明。**不得把多个阶段打包成一次性授权**——逐段授权、逐段验收、逐段停止。

### 5.1 依赖图

```
阶段 A（P0-1 / P0-2 / P0-3 止血）──┐
                                     ├─→ 阶段 C（P1-1 / P1-4 统一引用接口）──→ 阶段 D（P1-2 + P1-2b 数据层保护）
阶段 B（P1-3 正则真源）────────────┘              │
                                                     ├─→ 阶段 E（P2-1 / P2-4 删除侧统一判定）
                                                     │         │
                                                     │         └─→ 阶段 G（P3-3 / P3-6 转移语义）★
                                                     │                    │
阶段 F（P2-2/3/5/6/7 + P3-1 + P3-2）────────────────┘                    ↓
                                                                        阶段 H（P3-4/P3-5a/P3-5b/P4 收尾）
```

- **可并行**：阶段 B（正则）与阶段 A（P0）互不依赖，可同时开工；阶段 F 中的 P2-2 / P2-3 亦可先行。
- **关键路径**：**A → C → D → E → G → H**。D-16 使 P3-1 成为 P3-3 的硬前置，故 F 中的 P3-1 必须早于 G。
- ★ **阶段 G 是最高风险阶段**。

### 5.2 阶段明细

| 阶段 | 目标 | 主要模块 | 必要依赖 | 预期普通场景 | 数据损失风险 | 建议测试 | 交付证据 |
|---|---|---|---|---|---|---|---|
| **A** P0 止血 | 修 3532 缺陷；删除侧 fail-closed；自动侧临时闸门 | `store.js`(2行)、`main.js`(契约+判定分支+IPC 形状)、`video-temp-cleanup.js`(闸门) | 无（P0-3 受 D-13 约束） | 正常作品流程行为不变 | **中** —— P0-2 若只改契约不改判定分支，**比不改更危险** | 红→绿；异常注入必须含 `fs.existsSync` 断言 | 三个 P0 子任务各自的 12 项验收证据 |
| **B** P1-3 正则真源 | 统一自动/手动 `final` 正则 | `paths.js`(新增常量)、两侧清理文件 | 无（可与 A 并行） | 中文/空格文件名两側判定一致 | 低 | ≥20 样本一致性 + 三常量**独立性**断言 | 一致性测试全绿（20 分歧→0） |
| **C** P1-1 / P1-4 | 统一引用接口 + 活动资产枚举出口 | `store.js`(新增 `collectAssetReferences` + `assessFinalVideoCleanup` 改调用)、两侧清理文件、`video-source.js` | 依赖 A（P0-1） | 三侧对同一路径结论一致 | **高** —— 判定中枢，改错导致三方误删 | 契约测试（三侧同 verdict）+ 枚举异常⇒三方均不删 | 契约测试 + 等价性成立 + `referenceSourcesComplete` 语义确定 |
| **D** P1-2 + P1-2b | `pubs` v13 + `video_path` + 停止级联删除 | `store.js`（迁移 + `ensurePubsColumns` + `deleteWork` 分支） | 依赖 C 的接口形态；**需单独授权迁移** | 删除作品后发布历史仍在 | **高** —— 迁移 + 删除语义 | 双模式各一份；场景 A 顺序断言；迁移**幂等** | 列数 17→18、版本 12→13；双模式断言全绿 |
| **E** P2-1 / P2-4 | 删除侧改用统一判定（根治 fail-open） | `main.js`（独占）、`store.js`(存在性校验) | 依赖 C | 计划/发布引用存在 ⇒ 不删文件 | **高** | 探针复现「清理侧 eligible=false ⇒ 删除侧也保留」 | 两侧结论一致 + P0-2 衔接证据 |
| **F** P2-2/3/5/6/7 + P3-1 + P3-2 | 安全强度 + 基础设施 + `unlinkedVideos` 一键 | `main.js`(`_fileSha256`)、`store.js`、`video-source.js`、两侧清理、`paths.js`(**仅加一键**) | P2-6 依赖 B+C；P2-7 依赖 P2-3+C；P3-1 依赖 P2-2；P3-2 依赖 C | 音频/录屏/中间物不再误删 | **中** —— P3-2 若 `DIR_KEYS` 消费点自动纳入新键 ⇒ 停 | 指纹失败 fail-closed；symlink 双断言；重启可读 | 各项 12 项验收 + 两侧保护强度**等价性**断言 |
| **G** P3-3 / P3-6 | **转移语义**（最高风险） | `main.js`、`store.js`、`work-video-reclaim.test.js`(**同步改写**) | 依赖 C + E + **F 的 P3-1** | 删除作品后视频出现在未关联目录 | **最高** —— 转移失败可能丢失源文件或映射 | 断言源不存在**且**目标存在；转移失败⇒源与映射均保留；**用例数不得减少**（现 31） | 转移测试全绿 + 共享引用用例仍在 |
| **H** P3-4/P3-5a/P3-5b/P4 | 重启回收 + 字幕/静帧/source-work 生命周期 + 集成验收 | `main.js`(whenReady)、两侧清理、`paths.js`、`caption-burn.js`、`video-source.js`、`tests/**` | P3-4 依赖 C+`P1-4`；P3-5 依赖 B+C；P4-2 依赖 C+D；P4-4 依赖 F+G | 字幕/静帧随任务生命周期回收；异常退出后不留垃圾 | **中** —— P3-5a 退化为"按文件名或年龄删除"⇒ 停 | 5×5 矩阵每格断言真实文件未被删除；**每条删除类用例含 `existsSync`**；E2E + `.userdata/` 未被写入证明 | 全部 P4 验收证据 + 断言覆盖率 100% |

### 5.3 各阶段的明确停止条件（触发即停，不得就地扩权）

| 阶段 | 停止条件 |
|---|---|
| A | ① 需改动授权外文件；② 现有测试出现**无法解释**的回归（特别 `ReferenceError` ⇒ 优先怀疑 `extractFn` 夹具，R-A） |
| B | 若实现需要**把三类规则合并**才能满足一致性要求 ⇒ 停（违反裁定 1.7） |
| C | ① 需在 L1 内写活动资产登记 ⇒ 停（破坏解环）；② 必须改 schema ⇒ 停；③ `makeStore` mock 扩展后出现 `ReferenceError` ⇒ 先查 `extractFn` 的 `src` 数组 |
| D | ① 迁移中断后版本号未回退 ⇒ 停；② SQLite 分支因 ABI 无法验证 ⇒ **不得声称通过**；③ 需改动 `deleteWork` 以外的函数 ⇒ 停 |
| E | ① 发现删除侧还需改 `store.deleteWork` 调用顺序 ⇒ 停（属 G）；② 三侧 verdict 仍不一致 ⇒ 停并回 C |
| F | ① P2-5 需改 `listInternalAssets` 的「失败即抛」语义 ⇒ 停；② P3-2 发现 `DIR_KEYS` 消费点会纳入新键 ⇒ 停并先修消费点（R-G）；③ P2-6 需放宽 realpath 边界 ⇒ 停 |
| G | ① 用例 1–3 的改写必须**先于**实现 ⇒ 停；② 转移需新增 DB 表 ⇒ 停；③ `extractFn` 夹具缺新依赖 ⇒ 先补夹具，**不得放宽断言** |
| H | ① P3-4 导致启动变慢或阻断 ⇒ 停；② P3-5a 退化为「按文件名或年龄删除」⇒ 停；③ P4 发现必须改生产代码才能让测试通过 ⇒ 停 |

---

## 6. 必须遵守的数据安全约束（**红线，违反即阻断验收**）

### 6.1 资源安全原则

1. **资源身份无法确认时，不得冒险删除。**
2. **引用关系无法确认时，采取保守保护。**
3. **活动状态无法确认时，不得删除可能仍在使用的资源。**
4. **发布成功的视频必须保护。**
5. **计划任务关联的视频必须保护。**
6. **删除作品后，成品视频若无其他引用，应转移至 `unlinked-videos/`，不得直接删除。**
7. **历史发布记录不能因为删除作品而级联删除。**
8. **清理失败不能被当成清理成功**（必须保留文件并记录失败）。
9. **不允许通过静默回退到其他目录的方式掩盖存储路径问题。**

### 6.2 全局保护闸门（Q-1/Q-3/Q-4，实施时不得弱化）

- 闸门条件必须覆盖**两类形态**：① 历史 `pubs.video_path=''`；② **其他任何身份或路径未确认的历史发布记录（不限于空路径）**。
- 判定输入**不得窄化为单一布尔量**。
- **不得**仅因「未解决记录数 = 0」自动解除。
- **不得**因 `finalVideo:` 映射存在、v13 迁移成功、或新发布记录写入路径而自动解除。
- **不得**自动猜测、推测或回填历史路径。
- **不得**把全局保护扩展到临时音频、字幕、静帧、录屏。
- **不得**因普通删除作品操作自动解除历史保护。

### 6.3 实施期强制约束

- **禁止**在 `main.js` 建第三套引用查询逻辑。
- **禁止**新增 `asset_records` / `pending_ops` 专用表（Q8）。
- **禁止**在 `pubs` 加 `work_deleted` 标记（Q1）。
- **禁止**在发布记录持久化成功前清理 `finalVideo:` 映射（U-7）。
- **禁止**合并三类资产的正则规则；**禁止**把 `sub-*.ass` / `frz-*` 纳入成品判定。
- **禁止**只改测试不改实现；**禁止**先改期望后改实现（避免假绿）。
- **禁止**删除既有测试；**禁止**为让测试通过而修改生产代码。
- **禁止**触碰生产 userData、Keytar、OAuth、真实账号；**禁止**启动 Electron 做验收。
- **禁止**删除或清理现有未跟踪文件（208 项）。

### 6.4 务实验收标准

**必须解决的阻断问题**：可能误删用户视频/音频/重要文件；可能删除仍被发布记录、计划任务或其他作品引用的资源；删除作品导致历史发布记录损坏；普通使用场景下清理功能无法正常运行；清理失败后应用状态错误或资源无法恢复；核心流程可复现的严重 Bug。

**通常不应阻止通过**：不影响功能的轻微文档格式问题；不影响普通用户使用的非关键代码风格问题；不必要的测试覆盖率追求；不影响现有功能的低风险边界情况；不影响项目整体走向的轻微优化建议。

> **不得为追求理论上的绝对完美而反复要求修改。** 但涉及文件删除、资源引用、发布记录及数据持久化的安全问题**不能以降低标准为理由放过**。

---

## 7. 建议开始的第一个最小实施子任务

### **P0-1**（修复 `store.js:3531-3532`）

**为什么是它**：无任何技术前置；风险最低；改动仅 **2 行**；且它是 P1-1 统一判定接口的**硬前置**（主计划 §5.3：判定函数自身若会抛 `ReferenceError`，P1-1 无法验证）。先用它建立"红→绿"回归证据，为后续所有阶段确立可信的测试基线。

**做什么**：
- 文件：`ai-launch-master/electron/store.js`，**仅 `:3531-3532` 两行**
- 把 catch 绑定名与引用名改为一致（`_e` ↔ `e` 二者等价）
- **不得**改变返回形状 `{ references, unconfirmed, error }`
- **不得**触碰 `assessFinalVideoCleanup` 的任何语义

**怎么验证**（独立验证方法，取自 M4 报告 §14.2）：

```
正常路径：真实 Store + 正常计划数据
        → assessFinalVideoCleanup 返回 ok:true, eligible:false,
          reason:"仍被未完成计划引用"（与改动前逐字比对）
异常路径：真实 Store + 覆写 store.listPlanTasks 使其抛 "注入故障-abc"
        → _collectPlanVideoReferences 返回 { references: [], unconfirmed: true,
                                            error: "注入故障-abc" }
        → 断言：未出现 ReferenceError；error 含 "注入故障-abc"
        → 回归：assessFinalVideoCleanup 返回 ok:false, eligible:false,
                reason:"读取计划引用失败，保留文件"
```

**测试文件**：`ai-launch-master/tests/plan-video-lifecycle.test.js`（现有 26 用例，新增 1 条回归用例）。**不得**改 `work-video-reclaim.test.js`。

**交付证据**：① 注入异常用例**红→绿**（实施前必须能复现失败，实施后转绿）；② 断言不抛 `ReferenceError`；③ 断言 `error` 含真实错误文本；④ grep 该位置显示已用一致变量名；⑤ 现有 26 用例不回归。

> ⚠️ **退化风险**：若注入的异常未被真正触发（例如方法名写错导致未走到该分支），测试可能"绿"但缺陷未修复 ⇒ **必须断言 `error` 字段含注入的原始文本**，否则不予采信。

**回滚策略**：单行还原。回滚后行为回到"抛 `ReferenceError`"，**仍为 fail-closed**（不产生误删风险）。

**停止条件**：若发现该 catch 块还需处理**其它**异常类型，或需改动 `_collectPlanVideoReferences` 的判定语义 ⇒ **立即停止并回到计划**，不得就地扩权。

---

## 8. 需要 GPT 根会话进一步裁定的事项

### 8.1 阻塞项（**阻塞阶段 D 开工**）

| # | 事项 | 最小提问 |
|---|---|---|
| **U-A** | **`pubs` 历史行 `video_path` 为空的保护策略** | 「pubs 历史行 `video_path` 为空是否**一律保守保护**（可能永久保留孤儿）？」 |

> ⚠️ **注意**：CORRECTION-003 的 **Q-3 / Q-4 已实质回答了 U-A 的方向**（未解决历史记录 ⇒ 全局保护；解除须人工审核 + 明确授权）。但 **U-A 的具体措辞**（是否一律保守保护、是否允许永久保留孤儿）仍需根会话**显式确认**，因为主计划 §10.2 R-b 未裁定此项，且**阶段 D 以此为进入条件**。
>
> **Q-1 的四项合取条件**已给出"任一不满足 ⇒ 保持保护"的 fail-closed 默认答案；若根会话确认 Q-3/Q-4 即为 U-A 的最终答案，则 U-A 可视为解除。

### 8.2 非阻塞项（可并行推进，但需在对应阶段前裁定）

| # | 事项 | 阻塞对象 | 最小提问 |
|---|---|---|---|
| **U-C** | P3-2 是否需在 `index.html` 暴露「未关联目录」入口 | 阶段 F（P3-2）+ 阶段 G | 「用户转移到 `unlinked-videos/` 后的文件，是否需要在设置页提供入口查看？若需要，`index.html` 的改动是否在本次授权范围？」 |
| **U-D** | P3-4 的「上次会话已确认完成」标记载体是否与 `pendingOp:` 共用 | 阶段 F/H（P3-4） | 「P3-4 的完成标记是否复用 P3-1 的 `pendingOp:` 键空间，还是另设独立键？」 |
| **U-E** | P0-3「可观测跳过原因」的返回形状 | 阶段 A（P0-3） | 「跳过原因是把 `skipped` 改为 `{path, reason}` 对象数组，还是新增并列的 `skippedDetails` 数组？」 |
| **U-F** | DR-1 / DR-2 权威文档修订是否在本次范围内 | 无 | 「R-a 的两项文档修订是否另行授权？本任务一律不改。」 |
| **U-6** | `unlinked-videos/` 在 `RELATIVE_DIRS` 中的**键名**（目录名已裁定为 `unlinked-videos/`） | 阶段 F（P3-2） | 「键名用 `unlinkedVideos`（camelCase，与既有九键风格一致）还是其它命名？注意 Q6 只裁定了**目录名** `unlinked-videos/`，**未指定键名**。」 |

### 8.3 已裁定、无需再问（**实施时直接引用**）

| # | 裁定内容 |
|---|---|
| **U-B** | `pubs` 列数口径 **17→18**（基线 17 列 = 8 base CREATE 含 `created_at` + v6 的 6 + v12 的 3）。M4 原写的 16→17 **是错误**（漏计 `created_at`），**已撤销**。主计划原值 17→18 **正确，不修改**。 |
| **U-G** | 迁移目标 = **`pubs` v13**；**schema 版本 12→13**；**schema 列数 17→18**。⚠️ **两个概念不得混淆**：「版本号 12→13」指 `CURRENT_VERSION` / `PRAGMA user_version`；「列数 17→18」指 `pubs` 表列数。**本裁定仅确认规划目标，不授权执行迁移。** |
| **D-13** | P0-3 临时闸门在 P1-1 + P1-2 + P1-4 全部完成后由统一判定取代。**若三者已同批落地，P0-3 不得实施。** |
| **D-14** | P1-2 与 P1-2b **必须同批或严格串行**。 |
| **D-8 / U-7** | preload 悬空 API（`clipboard:write` / `shell:reveal` 无主进程 handler）**明确排除**，不在本专项范围。 |

---

## 9. 实施前必须知道的 UNKNOWN 与风险清单

| # | 未知项 | 缺什么证据 | 何时可补 |
|---|---|---|---|
| **U-1** | SQLite 模式下级联删除是否与 JSON 逐字一致 | SQLite 运行时实测 | 需先解决 better-sqlite3 ABI（135 vs 137） |
| **U-2** | `final-video-mapping-lifecycle.test.js` 的 4 项失败是否仅 ABI 问题 | 运行该套件 | 同上 |
| **U-3** | 计划/发布记录相关套件是否全绿 | 运行这些套件 | 阶段 D 验收时 |
| **U-4** | 生产 userData 残留文件构成与体积 | 访问生产 userData | **本专项禁止** ⇒ 永久 UNKNOWN |
| **U-5** | FFmpeg 与 `ai-voice:cleanup` 的竞态窗口 | 并发压测 | 阶段 F（P2-7） |
| **U-6** | Windows junction 在自动侧的行为 | 建 junction 实测 | 阶段 F（P2-6） |
| **U-7** | preload 悬空 API 是否构成路径越权面 | 已知裁定不处理 | **永久 UNKNOWN**（已裁定） |
| **U-8** | 删除侧在 SQLite 模式下的行为 | SQLite 运行时实测 | 同 U-1 |
| **U-9** | 上一轮的 181 用例测试基线是否仍成立 | **本轮未复跑**（纯静态分析） | **阶段 A 的第一次测试运行** |
| **U-10** | `extractFn` 夹具在引入新依赖后的行为 | 实际运行改造后的测试 | 阶段 A/C/G 各自验收时 |
| **U-11** | `paths.js` 与 `video-cache-cleanup.js` 的**行号引用稳定性** —— 二者仍为 **untracked**（`git status` 显示 `??`），S1.5 决策文件 §8.7 已明示「本决策文件中对这两份文件的行号引用依赖当前未提交的内容，需在 S1 确认基线后复核」。本报告 §4.2 缺陷⑤ 与 §3.4 引用的 `video-cache-cleanup.js:32/247/303/423` 行号同受影响 | 两个核心文件纳入版本控制后的基线确认 | **阶段 A 开工前**须先确认；否则本报告涉及这两份文件的行号须重新定位 |

**技术风险（须写入实施约束）**：

| # | 风险 | 缓解约束 |
|---|---|---|
| **R-A** | `extractFn` 夹具未跟上 ⇒ 测试以 `ReferenceError` 失败，被误判为实现回归 | 改动 `_collectVideoMappingOwners` / `deleteWorkAndReclaimVideo` 的任务**必须同步扩展 `loadMainFns` 的 `src` 数组与 `makeStore` mock** |
| **R-B** | `paths.test.js:146` 键集合精确相等断言失败 | P3-2 必须补 `tests/paths.test.js` 授权与更新 |
| **R-D** | 自动侧跳过原因不可观测（`skipped` 是纯路径数组；IPC 只透传 3 个计数） | P0-3 必须**同时改模块内与 IPC 两处** |
| **R-E** | `deleteWork` 无条件释放 `finalVideo:` 映射 | P3-3 必须重排顺序（**先转移成功、后释放映射**） |
| **R-F** | mock `deleteWork` 不删 pubs/plan ⇒ 覆盖不到 H3/H13 | 依赖 P4-1 的真实 store 集成，**不得靠放宽 mock** |
| **R-G** | `DIR_KEYS` 自动纳入新键 | P3-2 实施前先核查 `DIR_KEYS` 全部消费点 |
| **R-H** | JSON 模式不迁移 | `pubs.video_path` 的 JSON 分支**必须容错缺字段** |
| **R-I** | 自愈补列不在事务内 | v13 必须**同时实现**迁移内 ALTER 与 `ensurePubsColumns` 扩展 |

---

## 10. 本轮工作区保护声明

### 10.1 本轮对项目仓库的写入

| 项 | 次数 |
|---|---|
| `C:\workspace\rokit` 内文件**创建** | **1**（本文件 `Reports/ROKIT-CLEANUP-MINIMAX-HANDOFF-BASELINE-001.md`） |
| `C:\workspace\rokit` 内文件**修改** | 0 |
| `C:\workspace\rokit` 内文件**删除** | 0 |
| 生产代码（`ai-launch-master/electron/**`）修改 | 0 |
| 测试代码（`ai-launch-master/tests/**`）修改 | 0 |
| 数据库 / 用户数据 / Electron userData 修改 | 0 |
| Git 写操作（add/commit/push/reset/clean/checkout/restore/stash/…） | **0** |
| 真实清理 / 删除 / 转移 / 发布操作 | 0 |
| Keytar / OAuth / 真实账号操作 | 0 |
| 浏览器文件系统 API / 目录选择 / 文件保存（用于创建项目文件） | **0** |
| MCP / relay / 浏览器配置修改 | 0 |

### 10.2 本轮 Git 状态（写入后实测）

- 分支 `main`，HEAD `36be47fffa854e97b964e760eb1a697ccad51094`
- `git status --short` = **36** 行（35 行 + 本文件）
- `git diff --name-only` = **0**（本文件为未跟踪新增，未暂存）
- `git diff --cached --name-only` = **0**

### 10.3 已知遗留物（本轮**未处理**，按任务书要求保留）

| 项 | 位置 | 说明 |
|---|---|---|
| `__M3_CHUNK_TEST.txt` (40,960 B) | `C:\Users\Administrator\.minimax\` | 前次故障的写入探针 |
| `__M3_MED_TEST.txt` (8,192 B) | `C:\Users\Administrator\.minimax\` | 前次故障的写入探针 |
| `默认项目\`（空目录） | `C:\Users\Administrator\Documents\` | 前次故障的浏览器沙箱产物，2026-12-09 10:05:53 创建 |
| example.com 标签页 | 用户 Chrome 的 MiniMax Code 标签组 | 前次故障的自建测试页 |

> 这四项**不在仓库内**，不影响 Rokit 项目状态。是否清理由 GPT 根会话决定。

### 10.4 停止声明

本轮为**只读核查 + 交接报告创建**任务。已完成：① 仓库 Git 基线实测；② 仓库内外权威文档定位与 SHA256 复核（含 CORRECTION-003 逐字匹配）；③ 八项代码事实**独立实测复核**（非仅凭行号）；④ 现有测试用例数实测；⑤ 8 阶段依赖路线整理。

**未进入实施阶段**：未修改任何生产代码 / 测试代码 / schema / 配置；未执行任何测试、迁移、清理、删除或转移操作；未启动 Electron；未触碰生产 userData、Keytar、OAuth 或真实业务 API；未执行任何 Git 写操作；未使用浏览器创建或验证任何项目文件。

**现停止，等待 GPT 根会话审查本交接基线并发布 Minimax Code 的第一个正式实施子任务。**

---

*报告生成：M3 父会话 · 2026-12-09 · READ-ONLY HANDOFF BASELINE*
