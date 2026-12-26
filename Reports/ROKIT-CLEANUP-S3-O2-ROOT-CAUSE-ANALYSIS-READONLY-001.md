# ROKIT-CLEANUP-S3-O2-ROOT-CAUSE-ANALYSIS-READONLY-001 · O-2 专项根因分析（只读）

- 日期：2026-12-15
- 执行：只读调查 agent `a1dc43844295caf3b` 产出，M3 复核核实后落盘
- 复核：M3 已逐行核对 `_planParseJson`（`store.js:1865-1872`）、`_planParseJsonSafe`（`:1879-1891`）、`_planStagesRawAll`（`:2056-2080`）、`_planStageOut`（`:2081-2099`）——**论断全部成立**
- 目的：为 P1-2（`pubs.video_path` 落列）提供硬前置结论之一
- 性质：**只读分析，未修改任何源码/测试/配置，未执行测试**

---

## 0. 一句话结论

**O-2 是确证缺陷，且是「一整簇静默丢引用入口」**：`copy` 解析失败 ⇒ 整阶段的多平台快照无声消失 ⇒ `references` 缺项，但 `unconfirmed=false` / `error=''` ⇒ `sourcesComplete` 仍可能为 true ⇒ 系统把**仍被计划引用的成品视频**判为无引用并**允许删除**。
当前代码**无法区分**「copy 解析失败」与「copy 本来就没有 videoPath」；但该区分能力**技术上已具备**（原始列仍可读 + `_planParseJsonSafe` 已能给出精确 reason），**修复不需要新造解析器**。

---

## 1. 精确复核（M3 已逐行核实）

### 1.1 链路

| 步骤 | 位置 | 行为 |
|---|---|---|
| ① | `store.js:2095` | `copy: this._planParseJson(r.copy, {})` —— **fallback 抹平失败信号** |
| ② | `store.js:1865-1872` | `_planParseJson`：`catch (_e) { return fallback; }` —— 解析失败**静默**返回 `{}`，无 reason、无异常 |
| ③ | `store.js:2081-2099` | `_planStageOut` 产出 `platforms`/`copy`，两者都被 fallback 掩盖（`platforms` 在 `:2083`） |
| ④ | `store.js:2160-2169` | `listAllPlanStages()` → 全库行经 `_planStageOut` |
| ⑤ | `store.js:4056` | `_collectPlanVideoReferences` 遍历 `listAllPlanStages()`（**全库、跨作品**） |
| ⑥ | `store.js:4060` | `copyObj = (s.copy && typeof s.copy==='object' && !Array.isArray(s.copy)) ? s.copy : {}` —— 拿到的是**已被 fallback 的 `{}`** |
| ⑦ | `store.js:4064-4065` | `c = copyObj[key]` → `undefined` → `if (!c) return;` —— 该平台静默跳过，**不置 `unconfirmed`** |
| ⑧ | `store.js:4085-4090` | `catch` 只覆盖**抛错**；解析失败不抛 ⇒ 走 `:4091` 返回 `{references, unconfirmed:false, error:''}` |
| ⑨ | `store.js:4183-4186` | `collectAssetReferences` 只从 `scan.unconfirmed` 取标志 ⇒ 保持 false |
| ⑩ | `store.js:4259-4260` | `sourcesComplete = ... && !error && !unconfirmed` ⇒ **可能为 true** |

### 1.2 实际行为 vs 应有行为

| 情形 | 实际行为 | 应有行为 |
|---|---|---|
| `copy` 解析失败（损坏/截断 JSON） | 整阶段所有平台的 `videoPath` 引用**全部消失**，无 `unconfirmed`、无 `error` | 置 `unconfirmed=true`（fail-closed，保留文件） |
| `copy` 顶层是数组/标量 | 同上（`:4060` 判非对象 → `{}`） | 同上 |
| `copy[平台]` 形态非法（非对象） | `:4064-4065` 静默跳过该平台 | 该平台置 `unconfirmed` |
| `copy` 合法但该平台无 `videoPath` | 跳过（**正确**，丢失量=0） | 保持跳过，**不得**置 `unconfirmed` |
| `copy` 缺失/空串/`'{}'` | 跳过 | 同上（可证明不含 videoPath） |

**M3 复核确认**：`:2095` 语句与描述逐字一致；行号 2095 确认（旧报告 1781 已漂移）。

---

## 2. 影响面

### 2.1 `copy` 解析失败/降级的全部形态（`_planParseJson` 语义，`:1865-1872`）

- 损坏 JSON / 截断写入 / 非法 JSON 字符串 → `:1871` catch → `{}` ⇒ **丢失**
- `'null'` 字面量 → `:1870` → fallback ⇒ **丢失**
- 顶层数组 → 返回数组 → `:4060` 判非普通对象 → `{}` ⇒ **丢失**
- 顶层是数字/字符串/布尔 → 同上 ⇒ **丢失**
- `''` / `null` / `undefined` → `:1866` 直接返回 fallback `{}` ⇒ **与「本来就没有」不可区分**（关键）

### 2.2 生产上如何产生

- 应用自身写路径**不可能**写出坏 copy —— SQLite 分支写 `JSON.stringify(s.copy||{})`（`:2368`、`:2373-2379`），JSON 分支写对象（`:2389`）。
- 现实来源：
  1. `copy TEXT DEFAULT ''`（schema `:411`）+ 历史 ALTER ADD COLUMN ⇒ **存量 legacy 行为空串**（这是「空形态」的主要来源，也正因如此**不能把空串一律当损坏**）；
  2. SQLite 文件损坏 / 磁盘满 / 断电写半条；
  3. 手工/脚本改库、第三方工具共用同一 DB；
  4. JSON 兜底模式下 `copy` 仍是字符串（legacy/手改）⇒ 同样走解析分支（`:1869`）。

### 2.3 影响量化 —— 「整块丢失」确认

- `videoPath` **只存在于** `plan_stages.copy[平台].videoPath`（全仓 grep：读取 `store.js:4066`，写入 `:4498/4501/4568`，`plan-*-executor.js` 读取；**无第二份冗余副本**）。
- 一个 `copy` blob 覆盖该阶段**全部平台**（平台取值 github/youtube/wechat，`store.js:201`；`index.html:2717`）⇒ **1 个坏 copy 静默丢 |platforms|（≤3）条 videoPath 引用**。
- 因 `:4056` 是**全库跨作品**扫描，**任意一行**损坏即可让**任意作品**的对应引用消失。
- 对比 O-1（`:4170` 映射空值）只丢 **1 条** ⇒ O-2 影响面是「整块多平台快照」量级，与 `ROKIT-CLEANUP-PROGRESS-AUDIT-001.md:423` 的定性（G-3「中（整块丢失，影响面大于 O-1）」）一致。

---

## 3. 是否缺陷（三档定性，不可一刀切）

- **档 A —— 确证缺陷**：`copy` **解析失败**或**结构非法**（顶层数组/标量、平台项非对象）⇒ 静默丢引用且不置 `unconfirmed`。
  依据 `:1871` + `:2095` + `:4060` + `:4065` + `:4185` + `:4259-4260`。
  对照：写入侧**已**把同样形态判为非法并整笔拒绝（`:2236-2251` 提交侧、`:2329-2341` 存量侧、`:4486-4494`/`:4553` read-modify-write 侧）⇒ **读侧遇到即为损坏数据，却按「无快照」处理**。
- **档 B —— 不是缺陷**：**可证明不含 videoPath 的合法空形态**（copy 缺失/空串/NULL/`'{}'`/缺平台键/平台项是对象但无 `videoPath`）⇒ 丢失量恒为 0 ⇒ **不得**置 `unconfirmed`。
  注：写入侧把空串判非法（O2-T2），但库内 legacy 行默认就是 `''`（schema `:411`），**读侧必须容忍**。
- **档 C —— 同源第三处静默丢失**：`copy[平台]` 形态非法（`:4064-4065`）⇒ 单平台静默跳过，写入侧已判 `shape-invalid`（`:2247-2249`）⇒ 属损坏。

### 3.1 「必须区分吗？当前能区分吗？」

- **必须区分**。否则修复会把「合法无 videoPath」（绝大多数行）误判为不确定 ⇒ `unconfirmed` 恒 true ⇒ `sourcesComplete` 恒 false ⇒ 成品视频**永不可删**，把现状缺陷 G-1 固化为永久状态。
- **当前代码不能区分**：`:1871` 的 fallback 抹平了信号，下游 `:4060` 只看到 `{}`。
- **但技术上可以区分**（M3 已核实）：
  - 原始列仍可读 —— `_planStagesRawAll()` `:2056-2080`，返回 `{id, workId, rawPlatforms, rawCopy}`；
  - `_planParseJsonSafe()` `:1879-1891` 已能给出精确 reason：`missing` / `null-literal` / `not-string` / `blank` / `parse-failed`（成功时为空串），且**不抛异常**。

### 3.2 同源兄弟缺口（必须一并修）

`:2083` `platforms: this._planParseJson(r.platforms, [])` 解析失败 ⇒ `[]` ⇒ `:4059` `if (!platforms.length) return;` ⇒ **该阶段整体失联**（比 copy 更严重：平台白名单本身消失）。
**只修 copy 会留下同一个洞。**

> **M3 已核实（grep 全仓）**：
> - `_planStagesRawAll()` —— **无任何生产调用方**，唯一引用是测试 `tests/plan-video-lifecycle.test.js:1027`。
> - `_planParseJsonSafe()` —— **只出现在写入侧**（`:2234`、`:2329`、`:4486`、`:4553`），**枚举侧从未使用**。
>
> ⇒ 结构性根因：**写侧已有 reason 级校验，读侧完全没有**。`_planStagesRawAll` 的注释 `:2051` 明写「**O-3 全库扫描专用**」——它就是为这次修复预留的钩子，一直未接。

---

## 4. 建议修复（最小方案 + 思路对比）

### 思路 1（**推荐**）：枚举侧改读原始列 + 按 reason 分级判定（fail-closed）

只改 `_collectPlanVideoReferences`（`:4040-4092`）一个函数：

1. `:4056` `this.listAllPlanStages()` → `this._planStagesRawAll()`（`:2056`，**当前无生产调用方**，本就是为此预留）。
2. 对每行 `rawCopy` / `rawPlatforms` 调 `_planParseJsonSafe`（`:1879`），按下表分级。
3. 命中「损坏」⇒ 置 `unconfirmed = true`（`:4042` 已有该局部变量）+ 记诊断（stageId/workId/reason）；命中「可证明为空」⇒ **不置**。

| 原始值 | 判定 | 动作 |
|---|---|---|
| `null`/`undefined`/`''`/空白 | 可证明为空 | 跳过，**不置**标志 |
| 解析成 `{}` | 合法空 | 跳过 |
| 合法对象，平台键缺失 | 合法 | 跳过 |
| 合法对象，平台项是对象但无 `videoPath` | 合法 | 跳过 |
| **解析失败（`parse-failed`）** | **损坏** | **`unconfirmed=true`** |
| **解析成非对象（数组/数字/字符串/布尔）** | **损坏** | **`unconfirmed=true`** |
| **平台项非对象（shape-invalid）** | **损坏** | **`unconfirmed=true`** |
| **`rawPlatforms` 解析失败或非数组** | **损坏** | **`unconfirmed=true`**（同源兄弟） |

> **M3 补充的 reason 映射细节**：`_planParseJsonSafe('')` 返回 `{ok:false, reason:'blank'}`——**`blank` 必须归入「可证明为空」**，不能归入「损坏」，否则 legacy 空串行会把全库打成不确定。`null-literal` 同理归入「可证明为空」（`JSON.parse('null')` 得到 null，本就不含 videoPath）。

**置什么标志**：只置 `unconfirmed` ⇒ `:4366-4371` 返回 `ok:false / eligible:false /「计划引用关系无法确认，保留文件」`。
**不要**写进 `error` —— `error` 的契约是「'<来源>: <抛出异常文本>'」（`:4181-4184`），语义是「读取失败」而非「无法确认」。

**优点**：改动约 25 行、单函数、**不改变任何公开输出形状**（`listPlanStages`/`listAllPlanStages` 经 `electron/plan-ipc.js:62` 直送渲染层），复用现成的 `_planParseJsonSafe` 与已备好的 `_planStagesRawAll`。
**缺点**：`unconfirmed` 是**全局**布尔 ⇒ 库中任意一行损坏会阻断**所有**删除（可用性代价，但语义上正是「无法确认 ⇒ 保留」）。

### 思路 2（**辅助，不可单独使用**）：损坏行登记 + 启动期体检

写侧守卫已齐（`:2234`/`:2329`/`:4486`/`:4553`），可在拒绝分支把 `(stageId, reason)` 登记进 `settings_kv`（新键前缀）；枚举侧只读登记表 ⇒ 只针对真损坏行置标志，可用性更好。
**致命短板**：只能捕获登记**之后**的损坏；**存量损坏行**仍需一次全量体检才能发现；且登记与损坏之间存在时间窗。

### 思路 3（**不推荐**）：改 `_planParseJson` / 给 `_planStageOut` 加损坏标记

`_planParseJson` 仅 2 个调用点（`:2083`、`:2095`），改造成本低；但标记若挂在 `_planStageOut` 输出上，会**改变 `listPlanStages`/`listAllPlanStages` 的公开形状** ⇒ 需同步渲染层与契约测试。风险高于思路 1。

**对比**：思路 1 = 精度最高、隔离性最好、无公开契约影响、无需新存储结构 ⇒ **推荐**；思路 2 = 可用性最好但覆盖不全 ⇒ 补充；思路 3 = 改动集中但动公开契约 ⇒ 备选。

---

## 5. 需要的测试

> **关键结论（先回答任务问题）：O2-T1～O2-T13 与 G-3～G-7 全部只覆盖「写入侧」，枚举侧 O-2 零覆盖。**
>
> - `tests/plan-video-lifecycle.test.js:696-820`（O2-T1～T13）：全部断言 `savePlanStages` 的 `ok/error/invalidStages` 与落库结果，**无一条**调用 `collectAssetReferences` / `_collectPlanVideoReferences` / `assessFinalVideoCleanup`。
> - `tests/plan-video-lifecycle.test.js:823-891`（G-3～G-7）：断言 `detachPlanVideoReference`/`setPlanStageVideoReference` 返回 `error='invalid-stage-copy'` 且**原始字节逐字不变** —— **仍是写入侧**。
> - `tests/p11-collect-asset-references.test.js`（33 条，**枚举侧专档**）：所有阶段都由 `makeStage`/`seedStage`（`:57-71`）**正常写入**；全文件 grep `copy` 仅命中 `:59/:61/:65` 的构造代码 —— **没有任何一条把库里的 copy 改坏**。
>
> ⇒ 现有测试只证明「坏数据进不来」，**不证明「坏数据已在库里时枚举侧会 fail-closed」**。

新增用例（放 `tests/p11-collect-asset-references.test.js`；需新增「改坏库中 copy」的 helper —— `plan-video-lifecycle.test.js:686-693` 的 `corruptRawCopy` 可移植，p11 需等价物：`UPDATE plan_stages SET copy=?`）：

| 编号 | 名称 | 断言要点 |
|---|---|---|
| E1 | copy 解析失败 ⇒ fail-closed | `collectAssetReferences(target).unconfirmed === true`；`sourcesComplete === false`；`references` 不含该阶段；`assessFinalVideoCleanup(target,{managed:true}).eligible === false` |
| E2 | copy 顶层数组 ⇒ fail-closed | `copy='[]'` 与 `copy='[{"github":{"videoPath":"C:/v/a.mp4"}}]'` 均 `unconfirmed=true` |
| E3 | 平台项形态非法 ⇒ fail-closed | `copy='{"github":"not-an-object"}'` + `platforms=['github']` ⇒ `unconfirmed=true` |
| E4 | **整块丢失量化** | 一个阶段 3 个平台全部指向同一 target，坏 copy ⇒ 断言丢失 **3 条**引用（不是 1 条） |
| E5 | **合法空形态不得置标志（防回归）** | `copy=''` / `'{}'` / `'{"github":{"title":"x"}}'` ⇒ `unconfirmed === false`（须用桩注入其它来源后再断言） |
| E6 | platforms 列损坏 ⇒ fail-closed | `UPDATE platforms='{bad'` ⇒ `unconfirmed=true`（同源兄弟缺口） |
| E7 | JSON 兜底模式等价 | jsonMode 下同样 `unconfirmed=true` |
| E8 | 三侧等价（不删除） | 自动侧 `cleanupTempFinalVideos` 与手动侧对同一坏数据路径都**不删除**（`fs.existsSync` 断言），风格对齐 p11 的 F3/F4（`:352`/`:386`） |

---

## 6. 风险（不修 O-2 对 P1-2 的放大）

**今天误删尚不可达**：P1-2 未落列 ⇒ `available.pubs=false`；P1-4 未接线 ⇒ `sourcesComplete` 恒 false ⇒ 两侧闸门（`video-temp-cleanup.js:204`、`video-cache-cleanup.js:402-408`）一律保留。
**这正是 O-2 必须先于 P1-2 的原因**（`ROKIT-CLEANUP-PROGRESS-AUDIT-001.md:261` 引 `GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md:711`）。

**P1-2 + P1-4 落地后**：

- **触发门槛极低**：库中**任意一行** `plan_stages.copy` 损坏（**无需与目标作品相关**，因 `:4056` 是全库扫描）⇒ 该行 |platforms|（≤3）条 `videoPath` 引用从 `references` 中消失，且**无任何信号**（`unconfirmed=false`、`error=''`、`sourcesComplete` 仍 true）。
- **后果链**：引用消失 ⇒ `:4374-4382` 的 `unfinished` 为空 ⇒ `:4384-4392` 的 `otherRefs` 为空 ⇒ 走到 `:4399-4402` 返回 `eligible:true` **且** `referenceSourcesComplete:true` ⇒ 自动侧删除（`video-temp-cleanup.js:193-208`）、手动侧放行（`video-cache-cleanup.js:402-408`）⇒ **误删用户成品视频**。
- **静默放大**：误删过程**不留痕**（`unconfirmed`/`error` 皆空 ⇒ 连 `skippedDetails` 原因都不会记录），用户只看到「视频莫名消失」；final 组常被多阶段/多平台共享，一次损坏可连带放行多个作品。
- **门槛建议**：O-2（连同 `platforms` 同源缺口）修复必须**与 P1-2 同批或先行**。

---

## 7. 与 O-3 的合并结论（M3 裁定）

O-2 与 O-3 的根因**同源**：枚举侧消费的是**已被 fallback 掩盖的** `listAllPlanStages()` 输出，而原始列读取器 `_planStagesRawAll()` 与 reason 级解析器 `_planParseJsonSafe()` 都已存在却**只被写入侧使用**。

⇒ **O-2 + O-3 应在 `_collectPlanVideoReferences`（`store.js:4040-4092`）这一个函数内一并修复**（即思路 1），而不是分两个补丁。
⇒ 两者合并后的判据分级：

| 条件 | 动作 |
|---|---|
| `rawCopy` 解析失败 / 非对象 / 平台项非法 | `unconfirmed = true`（损坏） |
| `rawPlatforms` 解析失败 / 非数组 | `unconfirmed = true`（损坏） |
| `rawCopy` 空形态（missing/blank/null-literal/`{}`）/ 平台项无 `videoPath` | 跳过，**不置**标志（合法） |
| `rawPlatforms` 为合法空数组 | **按 O-3 报告 §3.3 的 task 状态判据**决定：存在 live 任务行 ⇒ `unconfirmed = true`；否则跳过 |

> 详见 `Reports/ROKIT-CLEANUP-S3-O3-ROOT-CAUSE-ANALYSIS-READONLY-001.md` §3.3。
> **合并修复的两根防回归钉子**：O3-T1（合法空 platforms + 无 live 任务 ⇒ 不置标志，防永久卡死）与 O3-T3（合法历史残留 ⇒ 不置标志，防误伤）。

---

*报告结束。本轮为只读分析：未修改 Rokit 源码/测试/配置/生产数据，未执行测试，未执行 Git 写操作。*
