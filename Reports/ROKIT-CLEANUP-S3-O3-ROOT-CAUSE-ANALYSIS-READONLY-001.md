# ROKIT-CLEANUP-S3-O3-ROOT-CAUSE-ANALYSIS-READONLY-001 · O-3 专项根因分析（只读）

- 日期：2026-12-15
- 执行：M3（`rokit-dd`）亲自执行（第三个调查 agent 因超出授权被拦截，改由 M3 直接分析）
- 目的：为 P1-2（`pubs.video_path` 落列，会让 `sourcesComplete` 可能变 true 的最后一步）提供硬前置结论之一
- 性质：**只读分析，未修改任何源码/测试/配置，未执行测试**

---

## 0. 一句话结论

**O-3 是「条件性缺陷」，不是纯缺陷、也不是纯合法**：
`platforms` 为空时整段跳过，**在「该阶段已无 live 任务、copy 里只剩历史残留快照」这一常见形态下是刻意设计（合法）**，但**在「该阶段仍存在 live 任务行」这一形态下是静默漏检（缺陷）**。
⇒ 修复**必须以 task 行状态为判据**，若简单地把「platforms 为空」一律置 `unconfirmed`，会把大量合法的历史残留永久打成不确定 ⇒ **`sourcesComplete` 永远为 false ⇒ 功能永远解封不了**（与 O-2 共同的陷阱）。

---

## 1. 精确复核

### 1.1 缺陷点

`ai-launch-master/electron/store.js:4056-4059`（函数 `_collectPlanVideoReferences`，`:4040-4092`）：

```js
4056  (this.listAllPlanStages() || []).forEach(function (s) {
4057    if (!s) return;
4058    const platforms = Array.isArray(s.platforms) ? s.platforms : [];
4059    if (!platforms.length) return;          // ← O-3：整段跳过，不置 unconfirmed
4060    const copyObj = (s.copy && typeof s.copy === 'object' && !Array.isArray(s.copy)) ? s.copy : {};
4061    platforms.forEach(function (pid) { ... });
```

- `platforms` 为空数组 → 该阶段**整段跳过**，`copy` 中的 `videoPath` 引用**完全不参与判定**。
- 该早退分支**不置 `unconfirmed`** ⇒ 若其它来源正常，`sourcesComplete` 仍可能为 true ⇒ 系统可能把**仍被计划引用的视频**判定为无引用 ⇒ 允许删除。
- 附带：`s.platforms` **非数组**时（`:4058` 的 `Array.isArray(...) ? ... : []`）同样落到空数组分支 ⇒ 同样漏检。

### 1.2 该函数已文档化的多平台语义（决定了「合法形态」的存在）

`store.js:4036-4039`（函数头注释，原文）：

> ★ 多平台语义（修复 A）：
>   - 以 stage.platforms 为平台白名单逐个平台检查 copy[平台].videoPath；
>   - **平台已被移出该阶段 → 不再算引用（历史残留快照键同理）**；
>   - 段不是有效对象 / 无 videoPath / videoPath 为空 → 跳过，不报错。

⇒ **`platforms` 被定义为权威白名单**；平台被移出阶段后，`copy` 中该平台的键属于**历史残留快照**，**刻意不算引用**。
⇒ 因此「platforms 空 + copy 里有 videoPath」**在设计上不自动等于缺陷** —— 这正是历史报告把它记为「可能不是缺陷」的由来。

---

## 2. 关键问题：这种数据形态在生产上是否出现？出现时算不算活引用？

### 2.1 写入侧：`platforms` 与 `copy` 的校验**相互独立**，组合可达

`store.js:2206-2264`（计划阶段规范化）：

- `:2214-2215` 注释原文：
  > ★ R1：platforms 必须是**数组**（缺失 / 非数组 => structure-invalid）。
  >   **platforms: [] 是合法完整空集合（裁定 2.7）**，**与 copy 的判定无关**。
- `:2217-2218`：非数组 → `structure-invalid`；`:2220-2227`：数组元素去空去重。
- `:2232-2251`：copy 必须是非数组对象；每个平台键的值必须是非数组对象（`shape-invalid`）。

⇒ **写入侧不存在「copy 的键 ⊆ platforms」的交叉校验**。
⇒ `platforms: []` + `copy: { github: { videoPath: 'X' } }` **不被拒绝**，是可写入的合法组合。

### 2.2 任务侧：任务行在平台被移出后**仍然保留**

`store.js:2402-2479`（写完阶段后同步平台执行任务）：

- `:2413` 按 `s.platforms` 逐平台创建/更新任务行。
- `:2465-2478` 原文注释：
  > 平台被移出该阶段 → **未执行任务取消（保留记录）**，已执行历史保留

  实现：`:2467-2478` 遍历 `map`（该阶段已有任务），平台不在 `s.platforms` 里时，若 `status === 'pending' || status === 'needs_review'` → 改为 `cancelled` + `note = PLAN_REMOVED_NOTE`；**任务行本身不删除**。
- `:2439-2452`：用户把平台选回该阶段时，`cancelled` 且 `note === PLAN_REMOVED_NOTE` 的任务会被恢复为 `pending`。

⇒ **阶段 platforms 被清空后，该阶段的历史任务行仍然留在 `plan_tasks` 表里。**

### 2.3 枚举侧对任务状态的处理

`store.js:4068-4082`：命中 `copy[pid].videoPath` 后，按 `(work_id, stage_id, platform_id)` 找任务行：
- 找不到任务行 → `unconfirmed = true`（保守保留），并记一条 `status:'unknown'` 引用（`:4069-4077`）。
- 找到 → 记一条带真实 `task.status` 的引用（`:4078-4082`）。

由调用侧按状态决定是否构成阻塞引用（既有测试 `tests/video-cache-cleanup.test.js` B 组覆盖 `pending/running/needs_review/failed` 阻塞，`tests/p11-collect-asset-references.test.js` 覆盖 `done/cancelled` **不**阻塞）。

### 2.4 形态判定

| # | `platforms` | 该阶段 task 行 | `copy` 含 videoPath | 判定 |
|---|---|---|---|---|
| **F-1** | 空 | 仅 `cancelled`(PLAN_REMOVED_NOTE) / `done` / `failed`(历史结论) | 有 | **合法**：历史残留快照，按 `:4036-4039` 刻意不算引用 |
| **F-2** | 空 | **有 `pending`/`running`/`needs_review`（live）** | 有 | **缺陷**：活引用被静默漏检 |
| **F-3** | 空 | 完全没有 | 有 | **合法**：无任务、无生效平台 |
| **F-4** | 空 | 任意 | 无 | 合法，无影响 |
| **F-5** | 非数组（脏数据） | 任意 | 任意 | 脏数据，读侧无法判定 ⇒ 应 fail-closed |

**F-1 与 F-3 是常态，必须保持静默跳过**；**F-2 是真正需要拦住的**。

---

## 3. 结论与判据

### 3.1 定性

> **O-3 = 条件性缺陷。**
> 缺陷面仅存在于 **F-2（platforms 空但阶段仍有 live 任务行）** 与 **F-5（platforms 字段为非数组脏数据）**。
> F-1 / F-3 是**已文档化的刻意设计**（`:4036-4039` 多平台语义），**修复时不得误伤**。

### 3.2 F-2 在生产上的可达性

正常写路径（`:2402-2479`）保证「平台移出 ⇒ pending 变 cancelled」，因此 F-2 在**一致数据**下不会自然产生。它只能由以下情况产生：
1. **数据损坏 / 脏数据**（`platforms` 列被写成非数组或空，而 `plan_tasks` 仍是 live 状态）；
2. **部分写入 / 崩溃残留**（JSON 模式下阶段与任务不同步）；
3. **旧版本数据**（早期版本的任务/平台同步逻辑与当前不同）。

⇒ **概率低但后果是误删用户视频**，且**当前是静默漏检**（无 `unconfirmed`、无错误码、无可观测性）。这正是 GAP-A 定义的「查询成功但结果不完整」类别。

### 3.3 建议修复（最小方案）

在 `:4059` 的早退分支**之前**插入 task 一致性检查，而不是在早退分支里无条件置 `unconfirmed`：

```
若 platforms 为空：
    查该阶段 (work_id, stage_id) 下是否存在 live 任务
      （status ∈ {pending, running, needs_review, failed} 且 note !== PLAN_REMOVED_NOTE）
    若存在 ⇒ unconfirmed = true（fail-closed，保留文件）
    若不存在 ⇒ 静默跳过（合法历史残留 / 无任务）
若 platforms 非数组（脏数据）：
    ⇒ unconfirmed = true（无法判定）
```

**为什么这个判据不会造成永久卡死**：
- 判据是「live 任务行是否存在」，**不是**「platforms 是否为空」。
- 绝大多数空 platforms 阶段（F-1/F-3）**没有 live 任务** ⇒ 仍然静默跳过 ⇒ `sourcesComplete` 不会被无谓地打成 false。
- 只有真正状态矛盾的脏数据阶段才置 `unconfirmed` ⇒ 该矛盾被人工修好后自动恢复。

**对比两种错误做法**：
- ❌ 「platforms 为空一律置 unconfirmed」⇒ 合法历史残留全部变不确定 ⇒ `sourcesComplete` 恒 false ⇒ **final 组永远解封不了**，等于回到当前状态且更糟（还会让所有清理变成 no-op）。
- ❌ 「不管 platforms，继续遍历 copy 的全部键」⇒ 会把**已移除平台的历史快照**当成活引用（违反 `:4038` 已文档化语义），导致已发布完的阶段永远保护视频 ⇒ 同样解封不了，且语义错误。

### 3.4 补充建议（可选，非 O-3 本体）

`:4058` 的 `Array.isArray(s.platforms) ? s.platforms : []` 把**非数组**与**空数组**混为一谈。建议拆开：非数组 ⇒ `unconfirmed = true`（脏数据 fail-closed）；空数组 ⇒ 走 3.3 的 task 检查。

---

## 4. 需要的测试

> **注意**：先确认现有覆盖，避免重复造用例。已核实的既有覆盖：
> - `tests/p11-collect-asset-references.test.js`（33 条）C 组「计划阶段引用」覆盖：pending 阻塞 / done·cancelled 不阻塞 / 不确定引用 / 读异常不抛 ReferenceError / 多平台语义。
> - `tests/plan-video-lifecycle.test.js`（61 条）O2 系列与 M/L2 系列。
> - **缺口**：上述覆盖均未构造「`platforms` 为空但仍有 live 任务行」这一形态 ⇒ **F-2 无覆盖**。

建议新增（放 `tests/p11-collect-asset-references.test.js`，与既有 plan 来源用例同风格）：

| 用例名 | 断言 |
|---|---|
| `O3-T1 空 platforms + 无任务 ⇒ 正常跳过` | `references` 不含该阶段、`unconfirmed === false`、`sourcesComplete` 不因该阶段变 false（**防永久卡死的回归钉子**） |
| `O3-T2 空 platforms + pending 任务 ⇒ unconfirmed` | `unconfirmed === true`、目标视频被保护、**不被删除** |
| `O3-T3 空 platforms + cancelled(PLAN_REMOVED_NOTE) 任务 ⇒ 正常跳过` | `unconfirmed === false`（F-1 合法形态不被误伤） |
| `O3-T4 空 platforms + done 任务 ⇒ 正常跳过` | 同上（F-1） |
| `O3-T5 platforms 非数组 ⇒ unconfirmed` | `unconfirmed === true`（F-5 脏数据 fail-closed） |
| `O3-T6 空 platforms + live 任务但 copy 无 videoPath ⇒ 不置 unconfirmed` | 判据只针对「有 videoPath 的 live 任务」，避免无关阶段拖累全局 |
| `O3-T7 修复后 final 组删除能力可达（真实 store 场景）` | 补上现有空白：**用真实 store 构造「已确认无引用」场景**，断言 `referenceSourcesComplete === true` 且 final 成品**可被删除**（现有 `tests/video-cache-cleanup.test.js:93-100` 的 `eligibleVerdict()` 是恒 true 的 stub，钉不住生产不可达这一事实） |

**O3-T1 与 O3-T3 是本方案的两根钉子**：前者防「永久卡死」，后者防「误伤合法历史残留」。

---

## 5. 风险评估

| 项 | 评估 |
|---|---|
| 不修 O-3 的风险 | 概率低（需脏数据/部分写入）、后果高（可能误删仍被计划引用的用户视频）。**且当前无任何可观测性**——不置 `unconfirmed`、不记 error、无跳过原因码，问题完全静默。 |
| 误修的风险 | 若按「platforms 空一律置 unconfirmed」实现 ⇒ **必然永久卡死** ⇒ final 组永远删不掉 ⇒ 手动清理功能等于没做。**这是比不修更坏的结果。** |
| 本方案（task 状态判据）的风险 | 极低：判据精确、不误伤合法形态、不永久卡死；仍需 O3-T1/T3 两根钉子防止回归。 |

---

## 6. 与整体路线的关系

- O-3 是 **P1-2（`pubs.video_path` 落列）** 的硬前置之一。O-3 不修 ⇒ P1-2 一旦让 `sourcesComplete` 变 true，就可能在「脏数据阶段存在 live 任务」时误删视频。
- **本报告不构成代码实施授权**，仅提供结论与建议。实施属 M4-4 阶段（P4-1）。
- 另见同族：`O-1`（`store.js:4170` 映射行空串）、`O-2`（`store.js:2095` copy 解析失败）—— 二者由并行调查产出。

---

*报告结束。本轮为只读分析：未修改 Rokit 源码/测试/配置/生产数据，未执行测试，未执行 Git 写操作。*
