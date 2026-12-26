# ROKIT-CLEANUP-M4-4-TASKBOOK-001 · M4-4 任务书（引用枚举完整性修复 O-1 / O-1b / O-2 / O-3 + 缺口 B）

- 日期：2026-12-16
- 发派方：M3（协调）
- 接收方：M4（实施员）
- 基线：分支 `main`，HEAD `30d67d0`（**M4-1 完成后需 rebase 到 M4-1 的落盘状态**）
- 关联分析：`Reports/ROKIT-CLEANUP-S3-O1-ROOT-CAUSE-ANALYSIS-READONLY-001.md`、`...-O2-...`、`...-O3-...`
- 关联方案：`Reports/ROKIT-MANUAL-CLEANUP-M3-RESUME-PLAN-001.md` §4 M4-4
- 关联检查点：`.claude/checkpoint.md` §0.0

> ⚠️ **派发顺序**：本任务书是**预备件**。**必须等 M4-1 交付并通过 M3 复核后**才正式派发。
> 原因：M4-1 与 M4-4 都触及「引用判定链」，同时推进会让回归失败难以归因。

---

## 0. 结构性根因（已由 M3 亲自 grep 核实）

> **写侧已有 reason 级校验；读侧完全没有。**

| 侧 | 位置 | 行为 |
|---|---|---|
| **写侧** | `store.js:2234` / `:2329` / `:4486` / `:4553` | 用 `_planParseJsonSafe(raw)` 逐级判定 `missing` / `null-literal` / `not-string` / `blank` / `parse-failed`，**分级处理** |
| **读侧** | `store.js:2083` / `:2095` | 用 `_planParseJson(r.platforms, [])` / `_planParseJson(r.copy, {})` —— **解析失败静默回落为默认值**，`reason` 信息完全丢失 |

`store.js:2051` 的注释明写 `_planStagesRawAll()` 是「O-3 全库扫描专用」—— 即为本次修复**预留的钩子，一直未接**。

**M3 额外发现的内部不一致**（同一函数 `collectAssetReferences` 内）：
| 来源 | 空路径处理 | 是否 fail-closed |
|---|---|---|
| pubs（`:4210-4214`） | 空 ⇒ `unconfirmed = true` | ✅ fail-closed |
| mapping（`:4171`） | 空 ⇒ `return`（**静默跳过**） | ❌ **fail-open** |
| active（`:4244`） | 空 ⇒ `continue`（**静默跳过**） | ❌ **fail-open** |

---

## 1. 五项修复（逐项定性）

### O-1 · mapping 源非法行 → **无条件缺陷**

- **位置**：`store.js:4168-4174`
- **事实**：`main.js:2191-2207` 的写入前置断言保证 `finalVideo:` 的值**必须是非空字符串且 trim 后非空** ⇒ **不存在合法的空 mapping 行**。
- **现状缺陷**：`store.js:4171` 的 `if (!k || !v) return;` —— 空值行被**静默跳过**，不置 `unconfirmed` ⇒ 「查询成功但结果不完整」⇒ 可能误判为「已确认无引用」。
- **修法**：`String()` 转换**之前**做类型检查 + trim 检查；命中非法行 ⇒ `unconfirmed = true`（fail-closed），**不得**继续当作合法行跳过。
- **风险**：低。

### O-1b · active 源空 filePath → **无条件缺陷**

- **位置**：`store.js:4243-4244`
- **现状缺陷**：`const fp = String(a.filePath || ''); if (!fp) continue;` —— 空路径资产被静默跳过，不置 `unconfirmed`。
- **对比**：同一函数内 pubs 源对空路径是 fail-closed（`:4210-4214`）⇒ **内部不一致**。
- **修法**：空 `filePath` ⇒ `unconfirmed = true`。
- **风险**：低。

### O-2 · plan 源 copy 列损坏 → **条件缺陷**

- **位置**：`store.js:4056-4065`（读 `listAllPlanStages()`）经 `:2095` 的 `copy: this._planParseJson(r.copy, {})`
- **根因链**：DB 里 `copy` 列 JSON 损坏 ⇒ `_planParseJson` 静默回落 `{}` ⇒ `copyObj = {}` ⇒ `if (!c) return;` ⇒ **整个阶段的所有平台被静默跳过**，且 `unconfirmed` **未置位**。
- **后果**：漏检整块多平台快照（≤3 条/行，且需全库扫描才能暴露，跨作品）。
- **修法**：改读 `_planStagesRawAll()`（`:2056`，**至今无生产调用方**）+ `_planParseJsonSafe()`（`:1879`，**当前只用于写入侧**），按 `reason` **分级**处理：
  - `parse-failed` / `not-string` ⇒ **数据损坏** ⇒ `unconfirmed = true`（fail-closed）。
  - `missing` / `null-literal` / `blank` ⇒ **合法空值**（该阶段确实没配 copy）⇒ 不置 `unconfirmed`，但**该阶段的 platforms 必须被显式排除**，不得当成「已检查过且无引用」。
- **风险**：中。

### O-3 · plan 源 platforms 列 → **条件缺陷**

- **位置**：`store.js:4058-4059` 的 `if (!platforms.length) return;`
- **事实**：**合法空 platforms 常见**（`store.js:4036-4039` 附近语义）。空 platforms + 历史残留是**已文档化的合法形态**。
- **★ 致命陷阱（务必读）**：
  > **判据必须是「live 任务行是否存在」，不是「platforms 是否为空」。**
  > 用错判据（把「platforms 为空」当成「有历史残留 ⇒ unconfirmed」）⇒ **永久卡死 `sourcesComplete`** ⇒ 比不修更糟。
- **修法**：对每个阶段，检查是否存在**对应的 live 任务行**（`plan_tasks` 中该 `work_id|stage_id|platform_id` 有行）：
  - 有 live 任务行但 `platforms` 为空 ⇒ 结构异常 ⇒ `unconfirmed = true`。
  - 无 live 任务行且 `platforms` 为空 ⇒ 合法（历史残留）⇒ **不置 `unconfirmed`**。
  - **具体实现与判据归属需 M4 在实施前先读 `Reports/ROKIT-CLEANUP-S3-O3-ROOT-CAUSE-ANALYSIS-READONLY-001.md` 全篇**，该报告已给出完整的判据表与边界。
- **风险**：中～高（判据用错 ⇒ 永久卡死）。

### 缺口 B · `norm('')` → cwd → **条件缺陷**

- **位置**：`store.js:4155`（`collectAssetReferences`）与 `:4306`（`assessFinalVideoCleanup`）
- **事实（M3 已实测）**：`path.resolve('')` 返回**当前工作目录**（本机实测 = `C:\workspace\rokit`），不是空串 ⇒ 空路径守卫**完全失效**，且 `norm('')` 的返回值是个**看起来合法的绝对路径**。
- **修法**：空串 / 纯空白 ⇒ **直接返回 `''`**（不 resolve），由调用方按「空值语义」处理。
- **风险**：中。

---

## 2. 授权边界

| 项 | 内容 |
|---|---|
| `AUTH-M4-4-2026-12-16` | 允许修改「项目源码 / 测试 / 常规工程文件」，允许执行测试与调试命令 |
| `READ_FILES` | `electron/store.js`、`electron/main.js`（IPC 段，只读）、`electron/video-cache-cleanup.js`、`electron/video-temp-cleanup.js`、`tests/p11-collect-asset-references.test.js`、`tests/p03-final-video-cleanup-gate.test.js`、`tests/store.test.js`、`tests/video-cache-cleanup.test.js`、`tests/video-temp-cleanup.test.js` |
| `WRITE_FILES` | **仅 2 个**：`electron/store.js`、`tests/p11-collect-asset-references.test.js` |
| `FORBIDDEN_FILES` | `electron/main.js`、`electron/preload.js`、`electron/paths.js`、`electron/video-source.js`、`electron/ai-voice-cleanup.js`、`electron/video-cache-cleanup.js`、`electron/video-temp-cleanup.js`、`index.html`、`Reports/**`、`.claude/**`、`.bs3-tmp/**`、任何真实 userData / 数据库 / 用户媒体文件 |
| `FORBIDDEN_ACTIONS` | 不得执行 Git 提交 / 推送 / 分支 / stash；**不得做数据库迁移**（P1-2 的活）；不得删除任何用户数据 |
| Bash 范围 | 仅允许 `npx vitest run ...`、`node --check ...`、只读查看命令 |

**明确不做**：
- **P1-2**（`pubs.video_path` 落列 + 空值语义）—— 另派，且**必须在 G-5 全通过后**。
- **P1-4**（`listInternalAssets` 接线）—— 另派。
- **P1-3**（正则单一真源）—— 另派。
- 任何 schema / migration 变更。

---

## 3. 硬红线（**违反即判不通过**）

| # | 红线 | 说明 |
|---|---|---|
| R-1 | **禁止**由 `references.length === 0` 推导 `referenceSourcesComplete` | `store.js:4280-4281` / `:4399-4402` 已兑现，**不得回退** |
| R-2 | **禁止**由 `unconfirmed === false` 推导 `referenceSourcesComplete === true` | 同上 |
| R-3 | **禁止**让 `sourcesComplete` 在本阶段**变 true** | `available.pubs` 仍 false（P1-2 未做）、`available.active` 仍 false（P1-4 未做）⇒ 本阶段**不得**翻转它 |
| R-4 | **禁止**放宽 fail-closed | 所有「无法确认」的情形必须继续 fail-closed |
| R-5 | **禁止**用「platforms 为空」作为 O-3 判据 | 会永久卡死 `sourcesComplete`，比不修更糟 |
| R-6 | **禁止**为了让测试通过而删除既有断言 | 既有测试语义不得弱化 |

---

## 4. 测试要求

### 4.1 新增用例（写在 `tests/p11-collect-asset-references.test.js`）

| # | 用例 | 断言要点 |
|---|---|---|
| T1 | O-1：mapping 源存在**空值行** | `unconfirmed === true`（当前实现会静默跳过 ⇒ 此用例当前应失败） |
| T2 | O-1：mapping 源存在**非字符串值**（数字 / 对象） | `unconfirmed === true` |
| T3 | O-1：mapping 源**全部合法** | `unconfirmed === false`，引用正确枚举 |
| T4 | O-1b：active 源含**空 filePath** | `unconfirmed === true` |
| T5 | O-1b：active 源全部合法 | `unconfirmed === false` |
| T6 | O-2：`copy` 列 JSON **损坏** | `unconfirmed === true`（**当前实现会静默漏检 ⇒ 此用例当前应失败**） |
| T7 | O-2：`copy` 列为 **NULL**（合法空） | **不**置 `unconfirmed`，且该阶段不产生引用 |
| T8 | O-2：`copy` 列为 **合法 JSON** | 引用正确枚举 |
| T9 | O-3：阶段**有 live 任务行**但 `platforms` 为空 | `unconfirmed === true` |
| T10 | O-3：阶段**无 live 任务行**且 `platforms` 为空（合法历史残留） | **不**置 `unconfirmed`（★ 回归护栏：防止永久卡死） |
| T11 | 缺口 B：`videoPath` 为**空串** / **纯空白** | `norm` 不得产出 cwd；调用方按空值语义处理 |
| T12 | 缺口 B：`videoPath` 为**合法路径** | 规范化行为不变 |
| T13 | **红线 R-1 护栏** | 构造「零引用 + 来源完整」场景，断言 `sourcesComplete` 仍**不**由 `references.length` 推导 |
| T14 | **红线 R-3 护栏** | 本阶段结束后，`sourcesComplete` 仍为 `false`（`available.pubs` / `available.active` 仍 false） |
| T15 | **内部一致性** | 同函数内 pubs / mapping / active 三源对「空值」的处理口径一致（pubs 的空值语义属 P1-2，此处只断言 mapping / active 与之对齐） |

> T1 / T6 / T9 属于**当前实现应当失败**的用例 —— M4 需先确认它们在改动前失败、改动后通过（可先写断言、跑一次、确认红，再实现）。

### 4.2 必须保持全绿

```
npx vitest run tests/p11-collect-asset-references.test.js tests/p03-final-video-cleanup-gate.test.js \
  tests/store.test.js tests/video-cache-cleanup.test.js tests/video-temp-cleanup.test.js
```
⇒ **既有用例一条不许少、不许弱化**。

### 4.3 提交前自检

```powershell
cd C:/workspace/rokit/ai-launch-master
node --check electron/store.js                              # 语法，必须 exit 0
npx vitest run tests/p11-collect-asset-references.test.js    # 全绿
```

---

## 5. 报告要求

写 `Reports/ROKIT-CLEANUP-M4-4-IMPLEMENTATION-001.md`：
1. **逐项对照** O-1 / O-1b / O-2 / O-3 / 缺口 B —— 每项写：**改了哪一行、改前行为、改后行为、对应哪条测试用例**。
2. O-3 **判据**的详细说明（你采用的「live 任务行存在性」判据如何落地）。
3. 实际执行的测试命令 + **通过/失败数字**。
4. `node --check electron/store.js` 的 exit 0。
5. **已知局限 / 未覆盖情形**（明确声明，不夸大）。
6. 授权边界遵守声明（只改了 2 个文件）。

**停下，等 M3 复核。** 不得自行进入 P1-2 / P1-3 / P1-4 / M4-2。

---

## 6. M3 侧验收闸门

| # | 闸门 | 期望 |
|---|---|---|
| G-1 | `git diff --numstat` | 只改 `electron/store.js` + `tests/p11-collect-asset-references.test.js` |
| G-2 | `node --check electron/store.js` | exit 0 |
| G-3 | `npx vitest run tests/p11-collect-asset-references.test.js` | 全绿 |
| G-4 | 8 文件 259 条回归 | **259 全绿**，一条不许少 |
| G-5 | `node .bs3-tmp/m3-verify-m41.js` | **13/13**（M4-1 已达成，不得回退） |
| G-6 | 人工审阅：R-1~R-6 六条红线逐条确认 | 逐条打勾 |
| G-7 | `sourcesComplete` 未被翻转 | 断言 `available.pubs` / `available.active` 仍 false |

**G-1~G-5 任一不过 ⇒ 不得进入 P1-2。**

---

*本任务书由 M3 编写。M4 只读不改本文件。*
