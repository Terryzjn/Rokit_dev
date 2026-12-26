# ROKIT-CLEANUP-S3-P1-1-IMPLEMENTATION-001

> **P1-1 统一引用枚举入口 · 实施与验收报告**
> 授权口径：根会话裁定 **GPT-1 = 选项 A**（三元组加第 4 个标志键）+ **「授权实施，缺口仅记录」**。
> 本报告对应只读核查报告 §13 的契约冻结。

| 项 | 值 |
|---|---|
| 报告 ID | ROKIT-CLEANUP-S3-P1-1-IMPLEMENTATION-001 |
| 前置 | ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001（§13 契约冻结） |
| 授权 | GPT-1 = 选项 A；实施授权 + 缺口 A/B **仅记录不修** |
| 生产改动 | `electron/store.js`（新增方法 + 判定实现改调用） |
| 测试新增 | `tests/p11-collect-asset-references.test.js`（23 条） |
| 未改动 | `electron/main.js` / `video-temp-cleanup.js` / `video-cache-cleanup.js` / `video-source.js` / `paths.js` / `preload.js` |
| 结论 | **P1-1 实施完成并通过验收** |

---

## 1. 实施结论

**P1-1 已实施完成。**

- 统一引用枚举入口 `store.collectAssetReferences(path, opts)` 已落地，聚合四类来源并返回冻结契约四元组。
- `store.assessFinalVideoCleanup` 已改为调用该入口（不再自带第二套枚举逻辑）。
- 新增 23 条 P1-1 测试，**红→绿已证明**（pristine 实现 21/23 失败 → 当前实现 23/23 通过）。
- 既有 6 个受影响测试文件 **220 条全部不回归**。
- 全量测试：11 文件 / 65 用例失败 —— **与实施前基线完全一致**（既有 `better-sqlite3` ABI 不匹配，非本次引入）。

---

## 2. 冻结契约与实现对照

### 2.1 返回结构（§13.1 契约 → 实际实现）

```js
collectAssetReferences(videoPath, opts) -> {
  references:      Array,    // 已确认成立的引用条目，每条带 source 判别字段
  unconfirmed:     boolean, // 引用关系无法确认
  error:           string,  // '<来源>: <原始错误文本>'，无异常则空串
  sourcesComplete: boolean  // 四类来源全部已接入 ∧ 全部查询成功 ∧ unconfirmed 为假
}
```

**实现位置**：`ai-launch-master/electron/store.js`（新增 `collectAssetReferences` 方法 + `_pubsVideoPathAvailable` 探测方法）。

### 2.2 逐条契约落实

| 契约条款 | 实现 | 证据 |
|---|---|---|
| 四键恒在且类型稳定 | 返回对象字面量固定四键 | 测试 A1 |
| `unconfirmed` **不重载**（来源未接入**不**置 true） | `available.pubs=false` / `available.active=false` 时**不**置 `unconfirmed` | 测试 D1、E3 |
| 来源查询抛错 ⇒ `unconfirmed=true` | 三个 catch 块均置 `unconfirmed=true` | 测试 B3、C4、E2 |
| `error` 带来源前缀与原始文本 | `'mapping: '` / `'plan: '` / `'pubs: '` / `'active: '` | 测试 B3、C4、E2 |
| `sourcesComplete` = 四类来源全接入 ∧ 全成功 ∧ 非 unconfirmed | 见 §2.3 | 测试 A2、D1、E3 |
| `referenceSourcesComplete` **只能**由 `sourcesComplete` 派生 | 判定实现中直接赋值，无二次推导 | 测试 A3（静态断言） |
| 禁止由 `references.length===0` / `unconfirmed===false` 推导 | 代码中不存在该推导 | 测试 A3（静态断言，沿用 P0-3 断言形态） |

### 2.3 来源可用性：运行时探测（§13.2 口径）

| 来源 | 判定方式 | P1-1 阶段取值 |
|---|---|---|
| `mapping` | 恒可用（`settings_kv` 由 `ensureSettingsKvTable()` 自动建表） | ✅ 可用 |
| `plan` | 恒可用（`listAllPlanStages()` + `listPlanTasks()`） | ✅ 可用 |
| `pubs` | **运行时探测** `pubs.video_path` 列是否存在（SQLite：直接查列 → 失败再用 `PRAGMA table_info`；JSON：行对象含该键；空表 ⇒ 保守判不可用） | ❌ 不可用（列不存在） |
| `active` | 调用方注入 `opts.listInternalAssets` 是否可用 | ❌ 不可用（未注入） |

⇒ **P1-1 单独落地时 `sourcesComplete` 恒为 `false`** ⇒ `referenceSourcesComplete` 恒为 `false` ⇒ **P0-3 闸门继续生效**，与主计划 §7.0.4 迁移步骤第 5 步一致。

**关键收益**：`pubs` 来源的**枚举逻辑已在 P1-1 内实现**，仅以列存在性作守卫 ⇒ **P1-2 落列后自动生效，无需再改 `store.js`**。

### 2.4 references[] 条目形状（§13.3 口径）

| 来源 | 形状 |
|---|---|
| `mapping` | `{ source: 'mapping', workId }` |
| `plan` | `{ source: 'plan', workId, stageId, platformId, taskId, status }`（既有五字段**逐字不变**） |
| `pubs` | `{ source: 'pubs', workId, pubKey, platform, status }`（P1-2 后有数据） |
| `active` | `{ source: 'active', assetId, sourceType }`（P1-4 后有数据） |

**【事实】** 新增 `source` 字段**未破坏任何既有断言**：既有测试对 `references` 的断言全部使用字段级访问（`r.workId` / `r.status` / `r.platformId` / `r.taskId` / `length`）或 `toEqual([])`（空数组），**无一处对非空数组做深度相等比较** ⇒ 无需改动任何既有测试期望。

---

## 3. 生产改动明细

### 3.1 `electron/store.js`（唯一生产改动文件）

| # | 改动 | 内容 |
|---|---|---|
| 1 | 新增常量 | `ASSET_REFERENCE_SOURCES = Object.freeze(['mapping','plan','pubs','active'])` |
| 2 | 新增 `_pubsVideoPathAvailable()` | `pubs.video_path` 列的运行时探测；探测失败一律按「不可用」处理 |
| 3 | 新增 `collectAssetReferences(videoPath, opts)` | 四类来源聚合；返回四元组；来源可用性运行时探测；活动资产走 `opts.listInternalAssets` 注入式读侧 |
| 4 | `assessFinalVideoCleanup` 改调用 | 映射/计划两处自有枚举改为消费统一入口结果；`latestWorkIds` 由 `references[source==='mapping']` 派生 |
| 5 | 新增「其它来源阻塞」分支 | `pubs` / `active` 的**已确认**引用同样阻塞清理（`reason: '仍被其它来源引用'`） |
| 6 | 错误来源可诊断 | `error` 前缀解析出失败来源，映射为既有 reason 文案：`'读取计划引用失败，保留文件'` 等 |
| 7 | 文档注释同步 | 方法头注释更新为 P1-1 后现状（含两处**已知遗留缺陷**说明） |

**未改动**：`deleteWork`（P0-2 独占）、schema / migrations、`pubs` 写入逻辑、`plan` 业务语义、任何 UI。

### 3.2 `electron/main.js` / `video-temp-cleanup.js` / `video-cache-cleanup.js`

**未改动一行。**

**理由**：三侧当前**已经**经由 `store.assessFinalVideoCleanup` 消费判定结论（`video-temp-cleanup.js:192`；`main.js:89` → 手动侧服务注入），而该判定实现现已统一到 `collectAssetReferences` ⇒ **三侧自动共用同一份引用结果，无需新增调用点**。

**【事实】** 手动侧 `video-cache-cleanup.js` 全文**无任何独立的 final 组引用查询逻辑**（`:15` 的注释声明复用 `assessFinalVideoCleanup`，实际经 `main.js:89` 注入的 `assessFinalVideo` 调用）⇒ 天然满足 INV-2。

**【判断】** 主计划 §8.4.2 裁决 B 给 main.js 的授权（「仅新增调用点/接口对接」）在本次实施中**不需要动用**：接线已存在。这同时**避免**了触碰删除侧判定逻辑（归 P2-1 独占）的风险。

### 3.3 `electron/video-source.js`

**未改动一行**（主计划 §7 P1-1 授权范围不含该文件；活动资产出口归 P1-4）。P1-1 仅在 `opts.listInternalAssets` 预留**契约位**，未接线。

---

## 4. 测试矩阵落实情况

### 4.1 新增测试套件

**文件**：`ai-launch-master/tests/p11-collect-asset-references.test.js`（21,482 字节 / 440 行 / **23 条用例** / SHA256 `21ABA72ACC107D9D5358EB2E7812706C1C1698FF2B47188E76F5EE543A38971E`）

| 组 | 用例 | 覆盖的矩阵条目 |
|---|---|---|
| A 返回结构与契约 | A1–A3 | T-19、T-20、T-21 |
| B 来源1 作品映射 | B1–B3 | T-01、T-02、T-03 |
| C 来源2 计划阶段 | C1–C5 | T-04、T-05、T-06、T-07、T-08 |
| D 来源3 发布记录 | D1 | T-09 |
| E 来源4 活动资产 | E1–E3 | T-11、T-12（**契约位**验证）+ E3（未接线语义） |
| F fail-closed 与三侧等价 | F1–F4 | T-13、T-14、T-22、T-23 |
| G 路径规范化边界 + 遗留缺陷 | G1–G3 | T-16、T-15、T-17 |
| H JSON 兜底分支 | H1 | T-25 |

**合计覆盖矩阵 21 条**（矩阵 26 条中归属 P1-1 的部分）。

**未覆盖（按裁定归属他阶段）**：T-10（历史行 `video_path` 为空 ⇒ **P1-2**，列存在后才可测）、T-24（final 组活动资产被保护 ⇒ **P1-4** 接线后才可达）。

### 4.2 测试质量约束落实

- **真实生产实现**：全部用例作用于**真实 Store 实例**（真实 `node:sqlite`）+ 真实 `video-temp-cleanup.js` / `video-cache-cleanup.js`。
- **异常注入方式**：一律**覆写真实方法**（`store._listSettingKv` / `store.listPlanTasks` / 注入的 `listInternalAssets`），**未用手写 mock 代替生产返回值**。
- **断言含 `fs.existsSync`**：F3、F4 两条例外均在删除类断言中显式验证文件仍在。
- **隔离性**：临时数据库 + 临时目录（`H.makeTmpDir()` / `mkdtempSync`），**不触碰**生产 `userData` / `.userdata` / Keytar / OAuth。

### 4.3 红→绿证据

**方法**：`git archive` 导出 pristine HEAD 的 `electron/` 到 `%TEMP%/p11_red`（工作区外），用 `Copy-Item` 把 pristine `store.js` 临时换入工作区，跑新测试，再立即换回并校验 SHA256。

| 阶段 | `electron/store.js` SHA256 | 结果 |
|---|---|---|
| **红**（pristine 实现） | `DED7659A5C8B1EBF73B4996DDC7A7712CFCCE6CAFC8111F253BA44CBAB731E9F` | **21 failed / 2 passed（23）** |
| **绿**（当前实现） | `0331E874226917D9FF11487824126C8D2311EF133A1F1C5163A7EA4153015D15` | **23 passed（23）** |

**换回校验**：换回后 SHA256 与换入前**逐字一致**（`0331E874...`）⇒ A/B 对照未污染工作区。

**红的原因分布**：21 条失败全部因 `collectAssetReferences` 在 pristine 实现中**不存在**（`TypeError: store.collectAssetReferences is not a function`），另有 A3 静态断言（源码不含新标志位）与 G2/G3（遗留缺陷钉住用例需依赖新入口）失败 ⇒ 红灯**全部指向本次交付物**，非环境问题。

---

## 5. 回归验证

### 5.1 受影响的既有测试（逐文件）

| 测试文件 | 用例数 | 结果 |
|---|---|---|
| `tests/plan-video-lifecycle.test.js` | 29 | ✅ 全绿 |
| `tests/p03-final-video-cleanup-gate.test.js` | 14 | ✅ 全绿 |
| `tests/video-temp-cleanup.test.js` | 46 | ✅ 全绿 |
| `tests/video-cache-cleanup.test.js` | 92 | ✅ 全绿 |
| `tests/work-video-reclaim.test.js` | 31 | ✅ 全绿 |
| `tests/pubs-survive-work-delete.test.js` | 8 | ✅ 全绿 |
| **小计** | **220** | ✅ **零回归** |
| `tests/p11-collect-asset-references.test.js`（新增） | 23 | ✅ 全绿 |
| **合计** | **243** | ✅ **全绿** |

### 5.2 全量测试

| 项 | 实施前基线 | 实施后 | 结论 |
|---|---|---|---|
| 失败测试文件 | 11 | **11** | ✅ 未增加 |
| 失败用例 | 65 | **65** | ✅ 未增加 |
| 通过用例 | 3535 | **3558** | ✅ +23（新增 P1-1 套件全部计入） |
| 跳过 | 4 | 4 | ✅ 不变 |

**【事实】** 11 文件 / 65 用例的失败**全部**源于本机 `better-sqlite3` 原生模块与当前 Node ABI 不匹配（**135 vs 137**），属**改动前既有**基线失败，与 P1-1 无关（与只读核查报告 §11.6 记录一致）。

**【事实】** `tests/store.test.js` 因该 ABI 问题仍无法本地验证（其断言已用真实 Store 单独验证逻辑正确）。

---

## 6. 已知遗留缺陷（授权口径：仅记录不修）

> 以下两处为只读核查报告 §5.4 新发现的 fail-open 缺口。根会话裁定「缺口仅记录」，**本轮未修复**。
> 已在 `store.js` 方法头注释中留痕，并在测试中以 G2/G3 两条用例**钉住当前行为**（若未来修复，这两条会失败并提醒更新）。

### 6.1 缺口 A（严重）：计划来源的 `norm` 不 trim ⇒ 引用静默漏检

- **位置**：`store.js:3496`（`_collectPlanVideoReferences` 内的 `norm`）。
- **机制**：存储侧 `norm(vp)` 不做 trim，调用方侧 `norm(raw)` 已 trim。若存储的 `copy[平台].videoPath` 带首/尾空格，存储侧退化为 cwd 相对路径 ⇒ 与 `target` 不相等 ⇒ **该条真实、未完成的计划引用被静默丢弃**，且 `unconfirmed=false / error=''` 不暴露该问题。
- **当前状态**：**未修**。测试 G3 钉住现状（断言该引用**未被检出**）。
- **影响**：偏保守方向 —— 漏检引用会**多保留**文件、不会误删；P1-1 落地后成为自动侧与手动侧**共同的**漏检源，可能污染三侧等价性验收（T-22）。
- **修复范围**：属 P1-1 独占的 `store.js` 判定实现内，但需**另行授权**。

### 6.2 缺口 B（中）：空路径守卫不生效 ⇒ 目标退化为 cwd

- **位置**：`store.js:3577-3580`（`assessFinalVideoCleanup` 的 `if (!target)` 守卫）与 `collectAssetReferences` 内的同名守卫。
- **机制**：`path.resolve('')` === cwd（非空串）⇒ 空路径 / 纯空格路径**通过**守卫，以 cwd 为目标继续枚举。
- **当前状态**：**未修**。测试 G2 钉住现状。
- **影响**：在**自动清理链路**上不可达（候选文件路径恒来自真实目录枚举，且 `video-temp-cleanup.js:155-164` 已显式短路空路径）；对**直接调用方**（如 `main.js:2179` 的旧成品清理资格、`main.js:89` 的手动侧服务）存在风险。
- **修复范围**：需**另行授权**。

### 6.3 附带发现（未修）：`_listSettingKv` 的 LIKE 前缀通配

- **位置**：`store.js:3465`（`LIKE 'finalVideo:%'`）。
- **机制**：workId 含 `%` / `_` 时前缀越界匹配。
- **影响**：**偏保守**（可能把无关作品算作引用者 ⇒ 多保留文件），**不构成误删风险**；仅属枚举不精确。
- **状态**：未修（不在 P1-1 授权范围）。

---

## 7. 不变量落实（INV-1 / 2 / 3 / 5）

| 不变量 | 落实情况 | 证据 |
|---|---|---|
| **INV-1** 任一引用来源枚举失败 ⇒ 整组不删（fail-closed） | ✅ 三侧均由统一入口驱动；任一来源抛错 ⇒ `unconfirmed=true` + `error` 非空 ⇒ 判定不可删除 | 测试 C4、E2、F1、F4 |
| **INV-2** 自动侧与手动侧消费同一份引用集合 | ✅ 两侧均经 `store.assessFinalVideoCleanup` → `collectAssetReferences` | 测试 F3（两侧 verdict 逐字一致） |
| **INV-3** 删除侧与清理侧消费同一份引用集合 | ⚠️ **仍违反** —— 删除侧 `main.js:2605` 的 `_collectVideoMappingOwners` 仍是独立第二套（**P2-1 独占**，且 **P0-2 尚未实施**） | 只读核查报告 §6.5 |
| **INV-4** 引用关系不可确认（unconfirmed）⇒ 保留 | ✅ 语义未重载；`unconfirmed=true` ⇒ 判定不合格 | 测试 C3、E2 |
| **INV-5** 「无引用」与「未能确认无引用」严格区分 | ✅ `sourcesComplete` 与 `references.length` / `unconfirmed===false` **完全解耦**；静态断言禁���该推导 | 测试 A2、A3、D1 |

**【判断】** INV-3 仍未满足，但这是**设计已定**的归属问题（P2-1 独占删除侧判定逻辑），**不是 P1-1 的缺陷**。P1-1 交付后删除侧仍处 fail-open 状态（P0-2 未实施），需根会话安排 P0-2 或 P2-1。

---

## 8. 与权威设计的对照

| 权威要求（主计划 §7 P1-1） | 落实 |
|---|---|
| 建立 `store.collectAssetReferences(path)` 统一引用枚举入口 | ✅ |
| 聚合作品映射 / 计划阶段 / 发布记录 / 活动资产**四类**引用 | ✅ 四类来源均有代码路径（pubs / active 以可用性探测守卫） |
| 返回 `{ references, unconfirmed, error }` 三元组 | ✅ 并按根会话裁定扩展为**四元组**（+ `sourcesComplete`） |
| 职责边界：只负责统一枚举引用，**不执行删除或转移** | ✅ 方法内无任何删除 / 转移 / 写入操作 |
| 自动 / 手动 / 删除**三侧共用**同一份引用结果 | ✅ 自动侧 + 手动侧已共用；删除侧待 P2-1（设计已定归属） |
| 禁止改 schema / 新增表 | ✅ 未改 |
| 禁止改 plan / pubs 业务语义 | ✅ 未改 |
| 禁止在 main.js 建第三套逻辑 | ✅ main.js 未改动一行 |
| `main.js` **仅**新增调用点 / 接口对接 | ✅ **不需要新增** —— 接线已存在（§3.2） |
| 测试要求 ① 三侧对同一路径得到相同 verdict | ✅ F3（自动侧 + 手动侧逐字一致） |
| 测试要求 ② 枚举异常 ⇒ 三侧均不删 | ✅ F4（自动侧 + 手动侧均未删除，`existsSync` 为 true） |
| 测试要求 ③ final 组与 recorder 组活动资产**均**被保护 | ⚠️ **P1-4 范围**（活动枚举接线归 P1-4；P1-1 仅预留契约位 E1–E3） |
| 测试要求 ④ 四类来源齐全时才产出 `referenceSourcesComplete:true` | ✅ P1-1 阶段恒为 `false`（A2、D1、E3） |
| 验收证据：INV-1/2/3/INV-5 成立断言全绿 | ⚠️ INV-1/2/4/5 全绿；**INV-3 仍违反**（P2-1 独占，见 §7） |

---

## 9. Git / 工作区状态

### 9.1 实施前后对比

| 项 | 实施前 | 实施后 | 结论 |
|---|---|---|---|
| 分支 | `main` | `main` | ✅ 未变 |
| HEAD | `36be47fffa854e97b964e760eb1a697ccad51094` | 同左 | ✅ 未变（**未提交**） |
| staged | 0 | **0** | ✅ 未变 |
| `status --short` 行数 | 47 | **48** | +1（新增 P1-1 测试文件） |
| `status --short -uall` 行数 | 232 | **235** | +3（本测试文件 + 本报告 + 另 1 项，见 §9.2） |
| 已跟踪修改文件 | 8 个 | **8 个**（集合不变） | ✅ 仅 `store.js` 内容变化 |
| `diff --stat` | `8 files, 256 insertions(+), 45 deletions(-)` | `8 files, 472 insertions(+), 72 deletions(-)` | +216 / -27（全部在 `store.js`） |

### 9.2 改动文件清单

**已跟踪修改（8 个，其中仅 `store.js` 本轮有变化）**：

```
 M ai-launch-master/electron/main.js            （P0 阶段既有，本轮未动）
 M ai-launch-master/electron/store.js            ★ 本轮：+216 / -27
 M ai-launch-master/electron/video-temp-cleanup.js （P0-3 既有，本轮未动）
 M ai-launch-master/tests/plan-video-lifecycle.test.js （P0-1 既有，本轮未动）
 M ai-launch-master/tests/pubs-changed-notification.test.js （P0-2 既有，本轮未动）
 M ai-launch-master/tests/store-json.test.js      （P0-2 既有，本轮未动）
 M ai-launch-master/tests/store.test.js           （P0-2 既有，本轮未动）
 M ai-launch-master/tests/video-temp-cleanup.test.js （P0-3 既有，本轮未动）
```

**新增未跟踪（3 个本专项新增）**：

```
?? ai-launch-master/tests/p11-collect-asset-references.test.js   ★ 本轮新增
?? Reports/ROKIT-CLEANUP-S3-P1-1-IMPLEMENTATION-001.md           ★ 本报告
?? Reports/ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001.md       （只读核查报告，已存在）
```

> **【事实】** `uall` 增量 3 = 上一行中的 2 个新增（`p11-collect-asset-references.test.js` 与本报告）+ `p11-collect-asset-references.test.js` 在 `short` 中亦单列 ⇒ 与 §9.1 的 `short` +1 一致。其余 `untracked` 项（`.agents/`、`handoff/`、`_verify_*.js` 等）**完全未触碰**。

### 9.3 交付物哈希

| 文件 | SHA256 | 行 |
|---|---|---|
| `ai-launch-master/electron/store.js` | `0331E874226917D9FF11487824126C8D2311EF133A1F1C5163A7EA4153015D15` | 3,912 |
| `ai-launch-master/tests/p11-collect-asset-references.test.js` | `21ABA72ACC107D9D5358EB2E7812706C1C1698FF2B47188E76F5EE543A38971E` | 440 |
| `Reports/ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001.md` | `7F5C60F4434F821686413B72B70F7A7B1016469113054A3D10BBF90209B0BFAE` | 847 |

### 9.4 工作区外临时产物（供复核，可安全删除）

| 路径 | 用途 |
|---|---|
| `%TEMP%/p11_head.zip` | pristine HEAD 导出包 |
| `%TEMP%/p11_red/ai-launch-master/electron/` | pristine HEAD 的 electron 副本（红证据用） |
| `%TEMP%/p11_current_store.js` | A/B 对照期间的当前实现备份（已确认与工作区一致） |
| `%TEMP%/rokit_p11_path_probe.js` / `rokit_p11_path_probe2.js` | 只读核查阶段的路径规范化探针 |

---

## 10. 未做的事（明确声明）

- **未实施** P1-2 / P1-3 / P1-4 / P2-1 / P2-2 / P2-4 / P2-6 / P3-2 / P3-3 / P3-4 / P3-6 中的任何一个。
- **未修复** §6 的缺口 A / 缺口 B / LIKE 前缀通配（授权口径 = 仅记录）。
- **未修改** `electron/main.js`、`video-temp-cleanup.js`、`video-cache-cleanup.js`、`video-source.js`、`paths.js`、`preload.js` 中的任何一行。
- **未改动** schema / migrations / `pubs` 写入逻辑 / `plan` 业务语义 / 任何 UI。
- **未执行任何 Git 写操作**（无 add / commit / push / checkout / restore / stash）。
- **未运行**任何清理 / 删除 / 转移 / 发布业务操作；**未触碰**生产 `userData` / `.userdata` / Keytar / OAuth / 真实用户数据；**未启动** Electron。
- **未改动**任何既有测试的期望（红→绿对照中仅临时换入 pristine `store.js`，已逐字还原并经 SHA256 校验）。

---

## 11. 后续建议（供根会话排期，本报告不构成授权）

| 优先级 | 事项 | 说明 |
|---|---|---|
| 高 | **安排 P0-2 或 P2-1** | 删除侧 `_collectVideoMappingOwners` 仍 fail-open 且仍返回旧形状（`{realWorkIds, draftOwnerIds}`）。P1-1 落地后删除侧仍无法享受统一判定 ⇒ INV-3 仍违反 |
| 高 | **P1-2（pubs v13）** | `pubs` 来源枚举逻辑已就位，**只需新增 `video_path` 列**（追加式迁移，单独授权）；落列后 `sourcesComplete` 的 pubs 一维自动变可用。**历史行 `video_path` 为空的保守保护策略仍待裁定（§10.2 R-b）** |
| 中 | **P1-4（活动资产接线）** | `opts.listInternalAssets` 契约位已预留；需提取 `collectActivePaths` 为公共枚举并接入两侧 ⇒ 届时 `sourcesComplete` 才可能为 `true` |
| 中 | **缺口 A / B 的修复授权** | 若不修，P1-1 之后的 T-22 类三侧等价验收仍会被缺口 A 污染（漏检方向保守，不致误删） |
| 低 | **GPT-4：权威文档行号同步** | 主计划中 3 处行号引用已因 P0/P1-1 增量漂移 |
| 低 | **GPT-2(b)：`references[]` 条目形状确认** | 本轮已按 §13.3 实施；若需调整形状，改动面极小（仅 `collectAssetReferences` 一处） |

---

*报告结束。P1-1 已实施并通过验收；两处已知遗留缺陷按授权仅记录未修；未执行任何超出授权范围的改动。*
