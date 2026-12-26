# ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-002

**P1-1 缺口 A 实施细案 · 有限勘误（REVISION-001 的修订版）**

| 项 | 值 |
|---|---|
| 专项编号 | ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-002 |
| 性质 | **勘误**：修订 `ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md`；**未实施任何代码修改** |
| 被勘误对象 | `Reports/ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md`（**原样保留，未覆盖 / 未删除 / 未重命名**） |
| 执行会话 | M3 父会话 |
| 实际执行日期 | **2026-12-09**（文件创建时间 `2026/12/9 16:22`–`16:27`；见 §5 说明） |
| 平台 | win32 / Node v24.21.0 |
| 勘误项 | **E-1 / E-2 / E-3 / E-4 / E-5** 五项全部处理 |
| 状态 | **待 GPT 最终审查并单独发布实施授权命令** |

> **本报告不是实施授权。** 本轮未执行任何生产代码或测试代码修改；不得据此自行开始实施。

---

## 零、勘误摘要

| # | 勘误项 | REVISION-001 的问题 | REVISION-002 的处置 |
|---|---|---|---|
| **E-1** | 新增测试数量 | 标题写「12 条」，但实际列出 **13 条**（T1–T8 共 8 + T9a/T9b 共 2 + T10/T11/T12 共 3）；且 §9.2 写「新增 T1–T8、T10–T12 共 **11 条**」与「共 12 条」自相矛盾 | **删除独立 T10**，其断言合并进 T12 ⇒ **新增独立测试恰为 12 条**；P1-1 新增 **10 条**（T1–T8、T11、T12），P0-3 新增 **2 条**（T9a、T9b） |
| **E-2** | T9a 证据不足 | T9a 仅以「文件未删除 + `skippedDetails` 非空」为证据，**无法排除**文件只是因 `sourcesComplete=false` 被闸门保护、而 plan 引用仍漏检 | T9a 重构为**两阶段**：第一阶段直接断言引用被发现（身份字段逐项），第二阶段断言清理拦截；**两阶段证据分别记录** |
| **E-3** | T9b 独立性 | T9b 与 T9a 混列于同一表格行，易被读作「同一断言的两面」 | T9b **独立成条**，明确其四项独立验证点 |
| **E-4** | skippedReasons 证据表述 | §6.1 把「静态核对 `main.js`」与「测试断言 `skippedDetails`」混为一行，**未区分**「清理模块返回值」与「IPC 层映射」两个层级 | 明确**分层**：清理模块 `skippedDetails`（动态）/ IPC 映射 `skippedReasons`（**静态代码核对 + 既有回归**），**不得声称新增测试已动态验证 IPC 透传** |
| **E-5** | 日期与行数 | 首页 `执行日期 2026-09-12` 与实际交付时间不一致；REVISION-001 未记载自己的行数 / 字节 / SHA | 日期修正为 **2026-12-09**；双方行数 / 字节 / SHA **实测并并列**（见 §5） |

---

## 一、勘误基线（本轮实测）

| 项 | 值 |
|---|---|
| Repo | `C:\workspace\rokit` |
| App root | `C:\workspace\rokit\ai-launch-master` |
| branch | `main` |
| HEAD | `36be47fffa854e97b964e760eb1a697ccad51094` |
| `git status --short` | **55** 行 |
| `git status --short -uall` | **250** 行 |
| staged 文件数 | **0** |
| tracked modifications | **8** |
| untracked 文件数 | **242** |

### 1.1 REVISION-001 与关键文件 SHA-256

| 文件 | SHA-256 | 本轮是否改动 |
|---|---|---|
| `Reports/ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md` | `9C64BCC4704D0F37AE000709A66CF620448E9C8D0FAE349A3DB588DB552CBA83` | **未改动** |
| `electron/store.js` | `0331E874226917D9FF11487824126C8D2311EF133A1F1C5163A7EA4153015D15` | **未改动** |
| `electron/main.js` | `7FC032E0B6E9BD09F9D7924693B220B369900711CF1F219538CC0F34BC12C894` | **未改动** |
| `tests/p11-collect-asset-references.test.js` | `21ABA72ACC107D9D5358EB2E7812706C1C1698FF2B47188E76F5EE543A38971E` | **未改动** |
| `tests/p03-final-video-cleanup-gate.test.js` | `C0FD2DAA7DA464C07321778F88A85E38FACCE4A073AB53E0721B08197C0DFECC` | **未改动** |
| `tests/p02-delete-side-fail-open.test.js` | `126C750B29EEFD324EA93B2F185111B88EC6B9896571ECDD4FF2BF74A5650DAA` | **未改动** |
| `tests/plan-video-lifecycle.test.js` | `B735A9BD0F64D98DD1DA08A1768AAA2D4C923CC4AE2578D3D678D65B0CBBA9EC` | **未改动** |

> REVISION-001 的 SHA 与 GPT 任务书引用的值**完全一致** ⇒ REVISION-001 自交付以来**未被改动**。

---

## 二、必须保持不变的既有裁定（勘误不得触碰）

| # | 裁定 | 本轮状态 |
|---|---|---|
| 1 | 生产修改仍仅限 `electron/store.js` 三处 `norm` 增加 `.trim()` | **不变**（§3 完整保留） |
| 2 | 四字段契约 `{ references, unconfirmed, error, sourcesComplete }` 不变 | **不变** |
| 3 | 不修改任何写入路径 | **不变** |
| 4 | 不修改 P0-2、P0-3、P1-1 生产实现 | **不变** |
| 5 | 不实施缺口 B | **不变**（G2 保持现状断言） |
| 6 | O-1/O-2/O-3 不纳入方案 A | **不变** |
| 7 | 缺口 A 必须先于 P1-2 和 P2-1 | **不变** |
| 8 | O-1/O-2/O-3 风险门槛未通过前不得解锁 P1-2 的 `sourcesComplete=true` 阶段 | **不变** |
| 9 | 不清洗历史数据库 | **不变** |
| 10 | Q-4 / Q-5 / Q-6 仍按原报告的待裁定事项处理 | **不变**（§7 原样保留；**未借勘误作出任何新的生产实现决定**） |

**⇒ 本轮勘误仅涉及测试设计（第 4、5 节）、证据表述（第 6 节）与报告元数据（第 5 节）；生产修改清单、O-1/O-2/O-3 风险清单、兼容性分析、待裁定事项**全部沿用 REVISION-001**，未作任何实质改动。**

---

## 三、生产修改清单（沿用 REVISION-001，**未勘误**）

### 3.1 三处 `norm`（唯一生产修改，共 3 行代码）

| # | 文件 | 函数 | 行号 | 当前表达式 | 拟修改后 |
|---|---|---|---|---|---|
| A-1 | `ai-launch-master/electron/store.js` | `_collectPlanVideoReferences` | 3500–3505（体 3502） | `path.resolve(String(p || ''))` | `path.resolve(String(p || '').trim())` |
| A-2 | `ai-launch-master/electron/store.js` | `collectAssetReferences` | 3607–3612（体 3609） | 同上 | 同上 |
| A-3 | `ai-launch-master/electron/store.js` | `assessFinalVideoCleanup` | 3758–3763（体 3760） | 同上 | 同上 |

外加 `store.js:3601-3604` 的「已知遗留缺陷」注释更新（约 4 行）：缺口 A 标注为已修复，**缺口 B 保留**。

### 3.2 不触碰清单（不变）

`main.js`（P0-2 三块 + P0-3 `skippedReasons`）、`video-temp-cleanup.js`（闸门）、`paths.js`（目录定义）、`video-source.js` / `ai-demo.js`（资产登记）、任何 executor、任何写入路径、文件名白名单 `FINAL_VIDEO_PATTERN`、受管根目录 `managedFinalVideoRoots()`。

### 3.3 契约不变性（不变）

返回结构、`references` 字段语义、`unconfirmed` 设置规则、`error` 设置规则、`sourcesComplete` 计算式（`store.js:3713`）、`available.*` 运行时探测 —— **全部不变**。

---

## 四、E-1 · 新增测试数量统一为 12 条

### 4.1 REVISION-001 的不一致（勘误依据）

REVISION-001 §5.4 标题写「新增 **12 条**测试逐条设计」，但正文实际列出：

| 组 | 编号 | 条数 |
|---|---|---|
| §5.4.1 引用枚举侧 | T1、T2、T3、T4、T5、T6、T7、T8 | 8 |
| §5.4.2 自动清理闸门侧 | T9a、T9b | 2 |
| §5.4.3 对照组与回归 | T10、T11、T12 | 3 |
| **合计** | | **13** |

且 §9.2 内部自相矛盾：同一张表里既写「新增 T1–T8、T10–T12 共 **11 条**」，又写「新增测试共 **12 条**」。

### 4.2 本轮处置（GPT 裁定 E-1）

| # | 处置 |
|---|---|
| 1 | **保留** T1–T8（8 条） |
| 2 | **保留** T9a、T9b（2 条） |
| 3 | **保留** T11、T12（2 条） |
| 4 | 将原 **T10「两侧都无空白」正常路径对照断言合并进 T12** |
| 5 | T12 仍须覆盖原有关键语义回归，**并新增**正常无空白路径断言 |
| 6 | **删除独立 T10 测试用例**（不得只改编号而仍保留 13 个独立测试） |
| 7 | 既有 P1-1 的 23 条：仅 **G3 翻转 1 条**，其余 22 条不改 |

### 4.3 修订后的测试数量（最终口径）

| 项 | 数量 | 编号 |
|---|---|---|
| **新增独立测试总数** | **12** | T1–T8、T9a、T9b、T11、T12 |
| P1-1 测试文件**新增** | **10** | T1、T2、T3、T4、T5、T6、T7、T8、T11、T12 |
| P0-3 测试文件**新增** | **2** | T9a、T9b |
| P1-1 既有测试**翻转** | **1** | G3（**不计入新增测试数量**） |
| P1-1 既有测试**原样保留** | **22** | 除 G3 外全部 |

⇒ 命名沿用既有编号习惯（保留 T10 的空号不另立新编号），但**不存在独立的 T10 测试用例**。

### 4.4 修订后的完整测试矩阵（12 条）

#### 4.4.1 T1–T8 · 引用枚举侧（写入 `tests/p11-collect-asset-references.test.js`）

| # | 测试目标 | 输入 | 真实生产函数 | 预期 `references` | 预期 `unconfirmed` | 预期 `error` | 预期 `sourcesComplete` | 检查文件保留 | 真 SQLite | 真 FS 目录 |
|---|---|---|---|---|---|---|---|---|---|---|
| T1 | 存储侧带**首空格**、入参侧无空格 → plan 引用必须被识别 | `copy.github.videoPath = '  ' + T`；查询 `collectAssetReferences(T)` | 真 `savePlanStages` + 真 `collectAssetReferences` | plan **1 条**（`workId`/`stageId`/`platformId`/`taskId` 均非空） | false | `''` | false | 否 | 是 | 否 |
| T2 | 存储侧带**尾空格** | `copy.github.videoPath = T + '  '` | 同上 | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| T3 | 存储侧带**首尾空格** | `copy.github.videoPath = '  ' + T + '  '` | 同上 | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| T4 | 存储侧带 **Tab 前缀** | `copy.github.videoPath = '\t' + T` | 同上 | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| T5 | 存储侧带**换行前缀** | `copy.github.videoPath = '\n' + T` | 同上 | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| T6 | **mapping 源**：存储侧带首空格 → mapping 引用必须被识别 | `upsertSettingKv('finalVideo:w1', '  ' + T)`；查询 `collectAssetReferences(T)` | 真 `upsertSettingKv` + 真 `collectAssetReferences` | mapping **1 条**（`workId='w1'`） | false | `''` | false | 否 | 是 | 否 |
| T7 | **写入侧不 trim 的路径**：`setPlanStageVideoReference` 写入带空格值后必须可被枚举到 | `setPlanStageVideoReference('w1','ps_a','github','  ' + T)` | 真 `setPlanStageVideoReference` + 真 `collectAssetReferences` | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| T8 | **判定侧**：`assessFinalVideoCleanup` 不得给出「无未完成计划引用」的错误零引用结论 | 同 T1 的库 | 真 `assessFinalVideoCleanup` | `references` 含 plan 条目 | false | `''` | `referenceSourcesComplete=false` | 否 | 是 | 是 |

#### 4.4.2 T9a / T9b · 自动清理闸门侧（写入 `tests/p03-final-video-cleanup-gate.test.js`）

见 §5（E-2 / E-3 的两阶段重构）。

#### 4.4.3 T11 / T12 · 对照组与回归（写入 `tests/p11-collect-asset-references.test.js`）

| # | 测试目标 | 输入 | 真实生产函数 | 预期 | 检查文件保留 | 真 SQLite | 真 FS 目录 |
|---|---|---|---|---|---|---|---|
| T11 | **不同路径表示不产生额外引用** | 存储值 = `T`；查询入参 = 大写变体 / 双分隔符变体（win32 下） | 真 `collectAssetReferences` | plan 引用条数 **恰好 1**（不多不少） | 否 | 是 | 否 |
| **T12** | **既有语义不被破坏（回归护栏）** **+ 正常无空白路径对照**（吸收原 T10） | ① 正常无空白：`copy.github.videoPath = T` ⇒ plan **1 条**、`unconfirmed=false`、`error=''`、`sourcesComplete=false`；② 缺口 B：空路径 ⇒ `path.resolve('')===cwd`，守卫仍不触发（**钉住现状**）；③ 任务行缺失 ⇒ `unconfirmed=true` 且条目 `status='unknown'`；④ 大小写变体命中；⑤ 双分隔符命中 | 真 `collectAssetReferences` / 真 `assessFinalVideoCleanup` | 按既有断言（与 `p11` 现有 G2 / C3 / G1 完全一致）+ ① 的正常路径断言 | 否 | 是 | 否 |

**T12 的设计理由**：

- ② 显式钉住**缺口 B 的现状不变** —— 证明本次修改没有顺带改变空路径语义（GPT §2.5「缺口 B 不属本任务」）；
- ① 吸收原独立 T10 的**正常无空白对照** —— 保证「修复只影响带空白的存储值，不影响正常路径」。合并后**不新增独立测试条数**。

**T11 的设计理由**（GPT §4.2「不同路径表示是否会产生额外引用」）：trim 使存储侧与入参侧的**空白差异**被归一，但**不会**让两条不同的存储记录同时命中同一目标 —— 因为每条存储记录仍各自与同一个 `target` 比较。必须断言「**恰好 1 条**」而非「至少 1 条」，否则无法排除重复引用。

### 4.5 通用约束（全部 12 条）

| 约束 | 说明 |
|---|---|
| 必须调用真实生产函数 | 一律经 `store.collectAssetReferences` / `store.assessFinalVideoCleanup` / `cleanup.cleanupTempFinalVideos`；**禁止**测试 `norm` 的手写副本 |
| 异常注入方式 | 覆写**真实方法**（如 `store.listPlanTasks = () => { throw ... }`），不手写 mock 代替生产返回值 |
| 真 SQLite 临时库 | 需要真实落库/枚举的用例用 `H.loadStoreFresh(false)` + `H.makeTmpDir()` |
| 真文件系统临时目录 | 需要验证文件实际保留状态的用例用 `fs.existsSync(f)` 断言 |
| 不触碰生产数据 | 全部在 `%TEMP%` 临时目录 + 临时数据库 |

---

## 五、E-2 / E-3 · T9a 两阶段证据设计、T9b 独立化

### 5.1 E-2 的问题与结论

**REVISION-001 的 T9a 缺陷**：其主要证据是「文件未删除 + `skippedDetails` 非空」。

**为什么这不足以证明引用发现成功**：

在 P1-1 阶段，`pubs` 未落列 + `active` 未接线 ⇒ `available.pubs = false`、`available.active = false` ⇒
~~~
sourcesComplete = available.mapping && available.plan && available.pubs && available.active
~~~

⇒ **无论 plan 引用是否被正确发现，`sourcesComplete` 都恒为 `false`** ⇒ P0-3 闸门（`video-temp-cleanup.js:204` `if (gateEnabled && verdict.referenceSourcesComplete !== true) { skip(...); return false; }`）**都会**拦截并保留文件。

**⇒ 因此「文件被保留」这一结果，在 P1-1 阶段与「plan 引用是否漏检」是逻辑无关的 —— 它不能作为引用发现成功的证据。**

**结论**：T9a 必须拆为两阶段，**引用发现必须由第一阶段直接证明**，不得用第二阶段的文件保留结果替代。

### 5.2 T9a · 第一阶段：引用发现（**直接证明**）

| 项 | 内容 |
|---|---|
| 目标 | **直接证明**存储侧带首空格的 plan 引用被 `collectAssetReferences` 正确发现 |
| 真实 Store | 是（`H.loadStoreFresh(false)` 加载真实 `electron/store.js`） |
| 真 SQLite 临时数据库 | **是**（`H.makeTmpDir()` + 临时 `.db`） |
| 真实写入 | 真 `savePlanStages`（存储侧 `copy.github.videoPath = '  ' + T`） |
| 真实读取 | 真 `collectAssetReferences(T)`（入参侧**无**空白） |

**断言清单**（缺一不可）：
~~~
// —— 第一阶段：引用发现（直接证据）——
~~~
~~~
const res = store.collectAssetReferences(T);
~~~
~~~

~~~
~~~
// ① 存在对应的 plan 引用
~~~
~~~
const planHits = res.references.filter(function (r) { return r.source === 'plan'; });
~~~
~~~
expect(planHits).toHaveLength(1);        // ★ 恰好 1 条：不多（重复）不少（漏检）
~~~
~~~

~~~
~~~
// ② 身份字段逐项正确
~~~
~~~
expect(planHits[0].workId).toBe('w1');
~~~
~~~
expect(planHits[0].stageId).toBe('ps_a');
~~~
~~~
expect(planHits[0].platformId).toBe('github');
~~~
~~~
expect(planHits[0].taskId).not.toBe('');  // ★ 任务行确实被关联上
~~~
~~~

~~~
~~~
// ③ 契约字段：确实是「查到了」，不是「无法确认」
~~~
~~~
expect(res.unconfirmed).toBe(false);
~~~
~~~
expect(res.error).toBe('');
~~~
~~~
expect(res.sourcesComplete).toBe(false);  // P1-1 阶段恒 false（pubs/active 未接入）
~~~

**为什么 `sourcesComplete === false` 仍必须断言**：它证明「引用发现」与「来源完整性」是两个**独立变量**（GPT 已冻结的两组变量），修复没有把它们混同 —— 正是 P1-1 契约的关键语义。

### 5.3 T9a · 第二阶段：自动清理保护

| 项 | 内容 |
|---|---|
| 目标 | 证明「已确认存在 plan 引用」时，相关最终视频**不会**被自动清理 |
| 真实 Store | **与第一阶段同一个**真实 Store 实例（不重建、不换库） |
| 真实临时文件 | 是（候选文件位于 `<tmp>/temp/videos/final/final-*.mp4`） |
| 真实清理函数 | 真 `cleanup.cleanupTempFinalVideos(store, { root: finalDir })` |

**断言清单**：
~~~
// —— 第二阶段：自动清理保护（依赖第一阶段已证明的引用发现）——
~~~
~~~
const r = cleanup.cleanupTempFinalVideos(store, { root: finalDir });
~~~
~~~

~~~
~~~
// ① 未被删除
~~~
~~~
expect(r.removedCount).toBe(0);
~~~
~~~
expect(fs.existsSync(f)).toBe(true);
~~~
~~~

~~~
~~~
// ② 跳过原因可观测且非空
~~~
~~~
expect(r.skippedDetails.length).toBeGreaterThan(0);
~~~
~~~
expect(r.skippedDetails[0].reason).toBeTruthy();
~~~

**跳过原因的具体核对**（实施时以实际返回文本为准，不得预设字符串）：

| 候选原因 | 含义 | 本阶段应有的判定 |
|---|---|---|
| 「不再是作品最新视频且无未完成计划引用；引用来源不完整，保留」 | P0-3 闸门因 `referenceSourcesComplete=false` 拦截 | **本阶段实际会命中此原因**（P1-1 阶段 `sourcesComplete` 恒 false） |
| 「仍是作品最新视频，保留」 | mapping 判定该文件仍是某作品的最新视频 | 本用例中**不应**命中（已用 `upsertSettingKv` 让它不再是最新视频） |
| 其它含「未完成计划引用」字样的原因 | plan 引用直接导致的不合格 | 本用例中**不应**作为最终原因出现（P1-1 阶段 plan 引用虽已识别，但 `assessFinalVideoCleanup` 的 eligible 判定路径决定最终 reason） |

**⇒ 实施时必须先实测并如实记录实际 reason 文本**，再确定断言采用「精确匹配」还是「包含关键片段」。**不得**在细案中预设一个未经实测的字符串作为断言。

### 5.4 T9a 的两阶段证据分离声明

| 阶段 | 证明什么 | **不**证明什么 |
|---|---|---|
| 第一阶段 | 存储侧带空白的 plan 引用**确实被 `collectAssetReferences` 发现**，且身份字段正确 | 不证明任何删除/保留行为 |
| 第二阶段 | 在引用已确认存在的前提下，自动清理链路**没有删除**该文件，且给出了可观测的跳过原因 | **不单独证明**引用发现成功 —— 因为 P1-1 阶段 `sourcesComplete=false` 会独立触发闸门保护 |

**⇒ 必须以第一阶段的断言作为「引用发现成功」的唯一证据；第二阶段只能作为「清理链路安全」的第二重证据。**
**⇒ 实施报告须分别记录两阶段的执行输出，不得合并为单一「文件保留 ⇒ 修复生效」的结论。**

### 5.5 E-3 · T9b 独立设计

T9b **独立成条**，与 T9a 无任何断言重叠，验证「闸门语义本身」不变：

| # | 独立验证点 | 验证方式 | 真实生产函数 | 断言 |
|---|---|---|---|---|
| V-a | **不传 `gateEnabled` 时默认开启** | 调用 `cleanupTempFinalVideos(store, { root: finalDir })`，**不传** `gateEnabled` | 真清理函数 | `removedCount === 0`；文件存在 |
| V-b | **`referenceSourcesComplete !== true` 时阻止清理** | 先取 `store.assessFinalVideoCleanup(f, { managed: true })` | 真 `assessFinalVideoCleanup` | `v.referenceSourcesComplete === false` |
| V-c | **真实 Store + 真实临时文件 + 实际保留** | 与 V-a 同一库同一文件 | 真 Store + 真清理函数 | `fs.existsSync(f) === true` |
| V-d | **不修改 P0-3 生产代码** | 静态核对 `video-temp-cleanup.js:142` 的 `gateEnabled` 默认语义与 `:204` 的闸门判定 | 只读 | 生产文件 SHA 与基线一致 |

**T9b 的输入场景**：**无任何引用**（空库），候选文件位于受管目录。⇒ 此时 `sourcesComplete=false` 的唯一来源是「pubs/active 未接入」，与 plan 引用识别无关 ⇒ **T9b 纯粹验证闸门机制**。

**T9a 与 T9b 的分工**：

| | T9a | T9b |
|---|---|---|
| 库内是否有 plan 引用 | **有**（存储侧带首空格） | **无** |
| 第一阶段（引用发现） | **有** | 无 |
| 第二阶段（清理保护） | **有** | **有** |
| 证明目标 | 引用发现成功 **且** 清理安全 | **仅** 闸门机制不变 |
| 是否互相替代 | **否** | **否** |

---

## 六、E-4 · skippedReasons 证据分层

### 6.1 两个层级必须分开

| 层级 | 产物 | 产生位置 | 验证方式 |
|---|---|---|---|
| **L1 · 清理模块返回值** | `skippedDetails[]`（每条 `{ path, reason }`） | `electron/video-temp-cleanup.js` 的 `cleanupTempFinalVideos` 返回 | **动态**：调用真实清理函数后断言返回值 |
| **L2 · IPC 层映射** | `skippedReasons` | `electron/main.js:6352` `skippedReasons: Array.isArray(r.skippedDetails) ? r.skippedDetails : []` | **静态**：读取 `main.js` 源码并匹配 IPC 块 |

### 6.2 本轮的如实标记

| 项 | 状态 | 说明 |
|---|---|---|
| L1 `skippedDetails` | **动态验证** | T9a 第二阶段、T9b 调用真实 `cleanupTempFinalVideos` 并断言 `r.skippedDetails` |
| L2 `skippedReasons` | **静态代码核对 + 既有回归证据** | 既有 `tests/p03-final-video-cleanup-gate.test.js:314-322` 用例「12. main.js 的 video-temp:cleanup IPC 返回 skippedReasons」读取 `MAIN_SRC` 并正则匹配 `skippedReasons` 与 `r.skippedDetails` —— 这是**源码静态断言**，**不是**运行时 IPC 调用测试 |

**明确声明（不得省略）**：

> **本轮新增的 12 条测试中，没有任何一条通过真实 `ipcRenderer.invoke` / `ipcMain.handle` 调用级方式动态验证 `skippedReasons` 的 IPC 透传。**
> 
> `skippedReasons` 的 IPC 层证据为：**静态代码核对**（`main.js:6352`）+ **既有回归用例**（`p03-final-video-cleanup-gate.test.js` 用例 12）。
> 
> 不得声称新增测试已经动态验证了 IPC 透传。

### 6.3 为何不新增 IPC 调用级测试

| 原因 | 说明 |
|---|---|
| 任务书禁止 | 「不得为此修改 `main.js` 或扩大测试文件范围」 |
| 既有约定 | 项目的 IPC 边界测试采用**源码静态断言**（`p03` 用例 12、`video-temp-cleanup.test.js` V6-3/V6-4 均如此），这是既有测试风格 |
| 风险收益 | 为一条已由静态断言 + 既有回归双重覆盖的映射引入 Electron IPC 运行时测试，成本与风险不对称 |

### 6.4 修订后的 P0-3 验证表

| GPT §4.3 要求 | 修订后验证方式 | 证据层级 | 用例 | 生产逻辑改动 |
|---|---|---|---|---|
| `gateEnabled` 默认开启 | ① 静态核对 `video-temp-cleanup.js:142`；② T9b-V-a 不传 `gateEnabled` 且文件被保留 | 静态 + **动态** | T9b | **无** |
| `referenceSourcesComplete !== true` 仍阻止清理 | T9b-V-b 直接断言该标志为 false | **动态** | T9b | **无** |
| 修复后真实 plan 引用可被识别时，相关最终视频不会被清理 | T9a 第一阶段（引用发现）+ 第二阶段（清理保护）**分别**断言 | **动态（两阶段）** | T9a | **无** |
| `skippedReasons` IPC 透传仍然保留 | ① **动态**：L1 `skippedDetails` 非空且 `reason` 非空；② **静态**：`main.js:6352` 源码核对 + 既有 `p03` 用例 12 | **L1 动态 / L2 静态** | T9a、T9b + 既有用例 | **无** |

---

## 七、沿用 REVISION-001 的其余章节（未勘误，原样有效）

以下内容在 REVISION-001 中已经确立，本轮勘误**未作任何实质改动**，此处仅作索引确认，避免读者误以为被遗漏：

| REVISION-001 章节 | 内容 | 本轮状态 |
|---|---|---|
| §2 GPT 裁定逐项落实情况 | 30 项裁定条款的落实映射 | **沿用**（其中 §2.3 相关表述按本轮 §4/§5 更新） |
| §3 缺口 A 根因 | 三处 `norm` 的入参侧 / 存储侧不对称 | **沿用** |
| §4.1–§4.2 精确修改清单 + 契约不变性 | 三处 `norm` + 契约证明 | **沿用**（见本报告 §3） |
| §4.3 三处 `norm` 的输入来源逐条核查 | mapping / plan / pubs / active 四类来源 + `exportMp4` 边界例外 | **沿用** |
| §4.4–§4.5 写入侧不受影响 / 不触碰清单 | 5 个写入点 + 8 项不得触碰 | **沿用** |
| §4.6 受管白名单 / 根目录 / 归档命名适用范围 | 含「不单凭白名单宣称无风险」的风险声明 | **沿用** |
| §5.1 G3 翻转方案 | G3 翻转前后完整代码 | **沿用** |
| §5.2 既有 23 条的保留决定 | 仅 G3 翻转、其余 22 条保留 | **沿用** |
| §5.3 GPT §2.3 测试范围修正（P0-2 删除侧能力边界声明） | P0-2 仍看不到 plan 引用 | **沿用** |
| §7 O-1 / O-2 / O-3 独立风险清单 | 三项逐项分析 + 三个专项 + P1-2 解锁门槛 G-1~G-5 | **沿用** |
| §8 历史路径兼容性分析 | 不迁移 / 不改写 / 不清洗 + 方向性分析 + 4 项待确认 | **沿用** |
| §9.2 预计测试文件修改 | **已按 E-1 修订**（见本报告 §8） | **修订** |
| §9.3 实施边界 B-1~B-11 | 11 条硬约束 | **沿用** |
| §10 验收标准 V-1~V-10 | **已按 E-1 修订**（见本报告 §8） | **修订** |
| §11.1 需 GPT 裁定 Q-1~Q-6 | 6 项待裁定 | **沿用**（未借勘误作新决定） |
| §11.2 待只读统计确认 R-1~R-4 | 4 项 | **沿用** |
| §11.3 已解决确认事项 S-1~S-10 | 10 项 | **沿用** |

---

## 八、修订后的文件修改清单与验收标准

### 8.1 生产文件（不变）

| 文件 | 修改内容 | 行数 |
|---|---|---|
| `ai-launch-master/electron/store.js` | 三处 `norm` 各加 `.trim()`；更新 `:3601-3604` 注释（缺口 A 标已修复，缺口 B 保留） | **3 行代码 + 约 4 行注释** |

### 8.2 测试文件（**已按 E-1 修订**）

| 文件 | 修改内容 | 新增条数 |
|---|---|---|
| `ai-launch-master/tests/p11-collect-asset-references.test.js` | ① 翻转 G3（1 条，不计入新增）；② 新增 T1–T8、T11、T12 | **10 条** |
| `ai-launch-master/tests/p03-final-video-cleanup-gate.test.js` | 新增 T9a、T9b（独立 describe 块）；既有断言全部不动 | **2 条** |

⇒ **新增独立测试合计 12 条**；G3 翻转 1 条单列；既有 22 条原样保留。

### 8.3 修订后的验收标准（V-2 与 V-4 相应更新，其余不变）

| # | 验收项 | 修订后通过条件 |
|---|---|---|
| V-1 | 原缺陷用例从失败翻转为通过 | G3 修复前**失败**（红灯记录），修复后**通过** |
| **V-2** | **新增测试全部通过** | **新增独立测试恰为 12 条**（P1-1 文件 10 条 + P0-3 文件 2 条）全部通过；**实施报告须明示条数分布**，不得出现「标题 12 条 / 实际 13 条」式不一致 |
| V-3 | 原 P1-1 23 条测试全部通过 | **23/23**（含翻转后的 G3） |
| **V-4** | **P0-1 / P0-2 / P0-3 相关测试全部通过** | 同上；**另须记录 T9a 两阶段分别的执行输出**（第一阶段引用发现断言、第二阶段清理保护断言），不得合并为单一结论 |
| V-5 | 实施报告声明的相关回归集合全部通过 | 与上一轮基线一致（如 233 条集合） |
| V-6 | 全量测试失败数量及清单与既有基线对比 | 失败文件数与用例数**不高于**既有基线（11 文件 / 65 用例），失败清单**逐条**比对，不得把历史失败冒充新增回归 |
| V-7 | `sourcesComplete` 四字段契约完全不变 | 四键恒在、类型稳定；计算式未改 |
| V-8 | P0-2 三处修复与 P0-3 `skippedReasons` 透传保持不变 | `main.js` SHA 与基线 `7FC032E0...` **完全一致** |
| V-9 | 无未授权文件修改 | 生产改动仅 `store.js`；测试改动仅两个指定文件；其余文件 SHA 不变 |
| V-10 | Git 工作区完整性通过 | 无 Git 写操作；staged=0；diff 仅含授权文件 |

### 8.4 实施报告须额外载明的三项声明

| # | 声明 |
|---|---|
| D-1 | **T9a 两阶段分别记录**：引用发现的直接断言输出 + 清理保护的断言输出，**不得**以「文件保留 ⇒ 修复生效」一句带过 |
| D-2 | **P0-2 删除侧能力边界**：P0-2 只查 `finalVideo:` 映射一种来源，修复后**仍看不到** plan 引用；删除侧收敛属 P2-1，本轮未实施、也不得实施 |
| D-3 | **skippedReasons 证据层级**：L1 `skippedDetails` 为动态验证；L2 `skippedReasons` 为静态代码核对 + 既有回归；**不得声称新增测试已动态验证 IPC 透传** |

---

## 九、E-5 · 日期、行数、字节与 SHA 核实

### 9.1 实际执行日期

| 项 | 值 |
|---|---|
| REVISION-001 文件创建时间 | `2026/12/9 16:22:06` |
| REVISION-001 文件最后修改时间 | `2026/12/9 16:27:20` |
| 本轮（REVISION-002）实际执行日期 | **2026-12-09** |
| REVISION-001 首页记载 | `执行日期 2026-09-12` |
| 判定 | **不一致 —— 系记载错误**。REVISION-001 的实际交付时间为 **2026-12-09**，首页的 `2026-09-12` 属笔误/沿用错误 |

**处置**：

1. REVISION-002 的首页日期为 **2026-12-09**（与实际执行时间一致）；
2. REVISION-001 的首页日期错误**由本报告记录并说明**，**但 REVISION-001 原文件不修改**（任务书要求原报告必须保留）；
3. 同批次更早的 `ROKIT-CLEANUP-S3-GAP-A-ROOT-CAUSE-ANALYSIS-READONLY-001.md` 首页同样记载 `2026-09-12` —— 属**同一批次性笔误**，其文件创建时间同样为 2026-12-09；本轮同样只记录、不修改。

### 9.2 行数、字节与 SHA（双方实测）

**测量口径说明**（两种口径统计对象不同，均列出以免歧义）：

| 口径 | 定义 |
|---|---|
| **口径 A · 逻辑行数** | `Get-Content -Encoding UTF8 \| Measure-Object -Line`（PowerShell 逐行读取计数） |
| **口径 B · 物理行数** | `[System.IO.File]::ReadAllText(f).Split("`n").Count`（按 `\n` 切分的数组长度，含末尾空元素） |

| 文件 | 字节 | 口径 A（逻辑行） | 口径 B（物理行） | SHA-256 |
|---|---|---|---|---|
| REVISION-001 | **61,170** | **757** | **949** | `9C64BCC4704D0F37AE000709A66CF620448E9C8D0FAE349A3DB588DB552CBA83` |
| REVISION-002 | 见 §9.3 | 见 §9.3 | 见 §9.3 | 见 §9.3 |

### 9.3 与任务书引用值的逐项核对

| 任务书 E-5 引用值 | 实测值 | 核对结果 |
|---|---|---|
| REVISION-001 字节 = 61,170 | **61,170** | **一致** |
| REVISION-001 SHA-256 = `9C64BCC4...DB552CBA83` | **完全相同** | **一致** |
| REVISION-001 行数 = 948 | 口径 A = **757**；口径 B = **949** | **口径差异** —— 任务书引用的 948 与口径 B（949，末尾空元素不计则为 948）对应；口径 A 为 757。**两种口径均如实列出，不做单方采信** |

**说明**：任务书的「948 行」与按 `\n` 切分的物理行数（949，扣除末尾空元素后为 948）吻合；REVISION-001 在此前交付时被引述为 761（口径 A，当时文件末行状态与最终略有差异）。**本报告以本轮实测的两种口径并列呈现，避免口径混用。**

### 9.4 REVISION-002 自身的元数据

| 项 | 值 |
|---|---|
| 逻辑行数（口径 A） | 见交付消息（定稿实测） |
| 物理行数（口径 B） | 见交付消息（定稿实测） |
| 字节数 | 见交付消息（定稿实测） |
| SHA-256 | 见交付消息（定稿实测） |

> **为何不内嵌具体数值**：本文件同时描述**自身**的行数 / 字节 / SHA。任何一次写入这些数值都会改变文件本身，使刚写入的数值立即失真（自引用悖论）。因此本表统一指向交付消息中的**定稿实测值** —— 交付消息中的数值对应本文件定稿后的内容，可用 `Get-FileHash` / `Get-Item` 独立复核。
>
> 同理，REVISION-001 的行数在 §9.2 采用**双口径并列**（口径 A / 口径 B），正是因为该数值来自对**另一个**文件的实测，可安全内嵌。

---

## 十、与 REVISION-001 的逐项差异清单

### 10.1 差异总表

| # | REVISION-001 的位置 | REVISION-001 原内容 | REVISION-002 的内容 | 性质 |
|---|---|---|---|---|
| D-01 | 首页 `执行日期` | `2026-09-12` | `2026-12-09`（并说明原值系笔误，REVISION-001 不改） | **勘误** |
| D-02 | §5.4 标题 | 「新增 12 条测试逐条设计」 | 标题改为「新增 **12 条**测试逐条设计」并在正文明确「**恰为 12 条**」 | **勘误（口径澄清）** |
| D-03 | §5.4.3 标题 | 「T10 / T11 / T12：对照组与回归」 | 「**T11 / T12**：对照组与回归（原 T10 已合并入 T12）」 | **勘误** |
| D-04 | §5.4.3 表内 T10 行 | 独立一行：两侧都无空白 ⇒ 行为不变 | **删除该行**；断言并入 T12 的 ① | **勘误（删除独立用例）** |
| D-05 | §5.4.3 表内 T12 行 | 4 项既有语义回归 | **5 项**：① 正常无空白路径（吸收原 T10）+ ②③④⑤ 既有语义回归 | **勘误** |
| D-06 | §5.4.4 汇总表 | 列 T1…T12 共 13 行 | 列 T1…T8、T9a、T9b、T11、T12 共 **12 行**；并注明「**无独立 T10**」 | **勘误** |
| D-07 | §5.4.2 T9a 行 | 单行断言：`removedCount===0` + `skippedDetails` 非空 | 拆为**两阶段**（§5.2 第一阶段引用发现 / §5.3 第二阶段清理保护），两阶段分别记录证据 | **勘误（证据强度）** |
| D-08 | §5.4.2 T9b 行 | 单行断言 | **独立成条**，四个独立验证点 V-a~V-d（§5.5） | **勘误** |
| D-09 | §6.1 表末行 | 「`skippedReasons` IPC 透传仍然保留 … 静态核对 + 在 p03 测试中断言 `skippedDetails` 非空」（**混为一行**） | 拆为 **L1 动态**（`skippedDetails`）/ **L2 静态**（`skippedReasons`）两层，并加**不得声称动态验证 IPC 透传**的声明 | **勘误（证据表述）** |
| D-10 | §6.2 结论 | 「由既有 p03 回归用例 + 新增 T9a 覆盖」 | 改为分层表述：L1 由 T9a/T9b 动态覆盖；L2 由静态核对 + 既有 `p03` 用例 12 覆盖 | **勘误** |
| D-11 | §9.2 测试文件表 | 「新增 T1–T8、T10–T12 共 **11 条**」 | 「新增 T1–T8、T11、T12 共 **10 条**」 | **勘误** |
| D-12 | §9.2 结论行 | 「新增测试共 12 条（T1–T12）」 | 「新增独立测试共 **12 条**（T1–T8、T9a、T9b、T11、T12）；G3 翻转 1 条**不计入**新增」 | **勘误** |
| D-13 | §10 V-2 | 「T1–T12 共 12 条全部通过」 | 「新增独立测试**恰为 12 条**（P1-1 文件 10 条 + P0-3 文件 2 条）全部通过；实施报告须明示条数分布」 | **勘误** |
| D-14 | §10 V-4 | 「P0-1/P0-2/P0-3 相关测试全部通过」 | 追加「**另须记录 T9a 两阶段分别的执行输出**」 | **勘误（证据要求）** |
| D-15 | §13 结论第 4 点 | 「原 T10 移除；新增 T9a…T9b…」 | 「原**独立** T10 移除（其正常路径断言**并入 T12**）；新增测试恰为 **12 条**」 | **勘误** |
| D-16 | §11.3 S-10 | 「原 T10 的处置：移除，替换为 T9a/T9b」 | 「原**独立** T10 用例移除；其正常无空白对照断言**并入 T12**；新增总数 **12 条**」 | **勘误** |

### 10.2 未改动的部分（明确声明）

| 范围 | 状态 |
|---|---|
| §4.1–§4.2 三处 `norm` 修改清单 + 契约不变性 | **未改动** |
| §4.3 输入来源逐条核查（含 `exportMp4` 边界例外） | **未改动** |
| §4.4–§4.5 写入侧不受影响 / 不触碰清单 | **未改动** |
| §4.6 受管白名单 / 根目录 / 归档命名适用范围 + 风险声明 | **未改动** |
| §5.1 G3 翻转方案（代码） | **未改动** |
| §5.2 既有 23 条的保留决定 | **未改动** |
| §5.3 P0-2 删除侧能力边界声明 | **未改动** |
| §7 O-1/O-2/O-3 独立风险清单 + 三个专项 + G-1~G-5 门槛 | **未改动** |
| §8 历史路径兼容性分析 | **未改动** |
| §9.1 生产文件 / §9.3 实施边界 B-1~B-11 | **未改动** |
| §11.1 Q-1~Q-6 / §11.2 R-1~R-4 / §11.3 S-1~S-9 | **未改动**（**未借勘误作出任何新的生产实现决定**） |

### 10.3 勘误对实施的实际影响

| 项 | 影响 |
|---|---|
| 生产代码 | **零影响** —— 三处 `norm` 的修改内容、行号、理由全部不变 |
| 测试条数 | 从「实际 13 条 / 声称 12 条」修正为「**实际 12 条 / 声称 12 条**」，且分布明示 |
| T9a 证据 | **增强** —— 从「间接证据」升级为「引用发现的直接断言 + 清理保护的独立断言」两阶段 |
| T9b | **独立化** —— 明确其只验证闸门机制，与 T9a 不互相替代 |
| skippedReasons | **表述准确化** —— 明确 L1 动态 / L2 静态，杜绝夸大声明 |
| 报告元数据 | 日期修正；行数 / 字节 / SHA 实测并列 |

---

## 十一、工作区完整性证据

### 11.1 本轮结束时的 Git 状态（实测）

| 项 | 值 | 与本轮开始时 |
|---|---|---|
| branch | `main` | 不变 |
| HEAD | `36be47fffa854e97b964e760eb1a697ccad51094` | 不变 |
| `git status --short` | **56** 行 | 55 → 56（+1 = 本报告） |
| `git status --short -uall` | **251** 行 | 250 → 251（+1 同上） |
| staged | **0** | 不变 |
| tracked modifications | **8** | 不变 |
| untracked | **243** | 242 → 243（+1 同上） |

### 11.2 未改动证明

| 文件 | SHA-256 | 状态 |
|---|---|---|
| `Reports/...REVISION-001.md` | `9C64BCC4704D0F37AE000709A66CF620448E9C8D0FAE349A3DB588DB552CBA83` | **未改动**（与 GPT 引用值一致） |
| `electron/store.js` | `0331E874226917D9FF11487824126C8D2311EF133A1F1C5163A7EA4153015D15` | **未改动** |
| `electron/main.js` | `7FC032E0B6E9BD09F9D7924693B220B369900711CF1F219538CC0F34BC12C894` | **未改动** |
| `tests/p11-collect-asset-references.test.js` | `21ABA72ACC107D9D5358EB2E7812706C1C1698FF2B47188E76F5EE543A38971E` | **未改动** |
| `tests/p03-final-video-cleanup-gate.test.js` | `C0FD2DAA7DA464C07321778F88A85E38FACCE4A073AB53E0721B08197C0DFECC` | **未改动** |
| `tests/p02-delete-side-fail-open.test.js` | `126C750B29EEFD324EA93B2F185111B88EC6B9896571ECDD4FF2BF74A5650DAA` | **未改动** |
| `tests/plan-video-lifecycle.test.js` | `B735A9BD0F64D98DD1DA08A1768AAA2D4C923CC4AE2578D3D678D65B0CBBA9EC` | **未改动** |

### 11.3 本轮执行的操作清单（全部只读 + 一份新增报告）

| 类别 | 操作 |
|---|---|
| Git 只读 | `rev-parse`（branch / HEAD）、`status`（两种）、`diff --cached --name-only`、`diff --name-only`、`ls-files --others --exclude-standard` |
| 文件只读 | `read` / `grep`（REVISION-001、两处 `norm`、相关测试、`video-temp-cleanup.js`） |
| 哈希与行数 | `Get-FileHash`、`Get-Item`、`Measure-Object -Line`、`ReadAllText().Split()` |
| 新增文件 | **仅** `Reports/ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-002.md` |

### 11.4 安全边界遵守情况

| 边界 | 遵守 |
|---|---|
| 未修改生产代码或测试代码 | 是 |
| 未修改 REVISION-001 原报告 | 是（SHA 与 GPT 引用值逐字一致） |
| 只允许新增 REVISION-002 报告 | 是（工作区 untracked 恰好 +1） |
| 未执行 Git 写操作 | 是（仅 rev-parse / status / diff / ls-files） |
| 未覆盖 / 删除 / 移动 / 重命名任何现有文件 | 是 |
| 未触碰生产数据库 / Keytar / OAuth / Electron userData | 是 |
| 未执行真实删除 / 转移 / 自动清理 | 是 |
| 未开始生产代码实施 | 是 |

---

## 十二、结论

本轮为**有限勘误**，仅修订实施计划文档，未实施任何代码修改。

五项勘误的完成情况：

| # | 勘误项 | 完成情况 |
|---|---|---|
| E-1 | 新增测试数量统一为 12 条 | **完成** —— 删除独立 T10（断言并入 T12）；新增恰为 12 条（P1-1 10 条 + P0-3 2 条）；G3 翻转 1 条单列不计入 |
| E-2 | T9a 分别证明引用发现与闸门拦截 | **完成** —— 两阶段设计；明确「P1-1 阶段 `sourcesComplete=false` 会独立触发闸门保护，故文件保留不单独证明引用发现」 |
| E-3 | T9b 保持独立 | **完成** —— 四个独立验证点，与 T9a 无断言重叠 |
| E-4 | skippedReasons 证据表述准确 | **完成** —— L1（动态）/ L2（静态）分层；明确不得声称新增测试已动态验证 IPC 透传 |
| E-5 | 日期与行数 | **完成** —— 日期修正为 2026-12-09；行数按两种口径并列；字节与 SHA 已核对 |

**十项必须保持不变的既有裁定全部保持不变**（§2）：生产修改仍仅三处 `norm`、四字段契约不变、不改写入路径、不改 P0-2/P0-3/P1-1、不实施缺口 B、O-1/O-2/O-3 不纳入、先于 P1-2 与 P2-1、风险门槛未过不解锁 P1-2、不清洗历史库、Q-4/Q-5/Q-6 仍为待裁定。

**本报告完成后立即暂停。不得开始生产代码实施，等待 GPT 根会话最终审查并单独发布实施授权。**

---

## 十三、只读声明

本轮为**有限勘误**，全程只读（唯一新增是 REVISION-002 报告）：

- 未修改任何生产代码、测试代码或既有报告；
- REVISION-001 原报告**未覆盖、未删除、未重命名**；
- 未修改 P0-2、P0-3、P1-1 既有实现；
- 未修改冻结契约；
- 未实施 O-1 / O-2 / O-3，未实施缺口 B；
- 未开始 P1-2 或 P2-1；
- 未执行任何真实删除、转移或自动清理；
- 未触碰生产数据库、Keytar、OAuth 或 Electron userData；
- 未执行任何 Git 写操作；
- 未覆盖 / 删除 / 移动 / 重命名任何现有工作区文件。

