# ROKIT-CLEANUP-S3-O1-ROOT-CAUSE-ANALYSIS-READONLY-001 · O-1 专项根因分析（只读）

- 日期：2026-12-15
- 执行：只读调查 agent `afa73cf3ab5b2fa97` 产出，M3 复核核实后落盘
- 复核：M3 已逐行核对 `store.js:4151-4268`（`collectAssetReferences` 全文）—— **论断全部成立**，并额外确认「同函数内三来源口径不一致」
- 目的：为 P1-2（`pubs.video_path` 落列）提供硬前置结论之一
- 性质：**只读分析，未修改任何源码/测试/配置，未执行测试**

---

## 0. 一句话结论

**O-1 是真缺陷（读侧 fail-open 契约违规），必须修在 P1-2 之前**：`store.js:4170-4172` 把「结构性非法的 mapping 行」当成「该行无引用」静默跳过，**不置 `unconfirmed`**；而同模块的 pubs 来源、删除侧对应实现、手动清理模块对**完全同型**的数据一律 fail-closed。
P1-2 + P1-4 落地使 `sourcesComplete` 可为 true 后，**一行坏数据即可伪造「已确认无引用」，放行删除仍被引用的成品视频**。

---

## 1. 精确复核（M3 已逐行核实）

```js
4168  this._listSettingKv(FINAL_VIDEO_KEY_PREFIX).forEach(function (row) {
4169    const k = String((row && row.k) || '');   // ← k 用 || 兜底
4170    const v = String((row && row.v) || '');   // ★ O-1 所在
4171    if (!k || !v) return;                     // 静默跳过：不置 unconfirmed / 不写 error
4172    if (norm(v) !== target) return;           // 第二条静默跳过路径
4173    references.push({ source:'mapping', workId: k.slice(FINAL_VIDEO_KEY_PREFIX.length) });
4174  });
```

`:4170` 用 `||` 兜底，把「没有值」与「值非法」压成同一个 `''`；`:4171` 的 `return` 只跳过该行，**完全不影响 `sourcesComplete`（`:4259-4260`）**。

### 1.1 逐形态行为

| `row.v` 形态 | 实际行为 | 应有行为 |
|---|---|---|
| `''` | `:4170`→`''`→`:4171` return，静默跳过 | `unconfirmed=true` |
| `null`（SQLite NULL / JSON null） | 同上 | 同上 |
| `undefined` | 同上 | 同上 |
| `0` / `false` / `NaN` | `||` 兜底成 `''`→`:4171` 静默跳过（**falsy 陷阱**） | 同上 |
| `'   '`（纯空白） | `:4171` 不拦 → `:4172` `norm('   ')`→`path.resolve('')`→**cwd** ≠ target → 静默跳过（走的是另一条分支） | 同上（`main.js:2701` 已把纯空白判为非法行） |
| 非字符串真值（123 / {} / []） | `:4171` 不拦 → `String()`→`'123'`/`'[object Object]'`→norm→cwd/xxx ≠ target → 静默跳过 | 同上（`main.js:2697` 已先做类型检查） |
| 合法路径（含首尾空格） | `:4172` 两侧 trim 命中（缺口 A 已修） | 保持 |

> **M3 核实补充**：`:4172` 走 `norm`（`:4153-4158`）⇒ `path.resolve(String(p||'').trim())` ⇒ 空串/纯空白会**退化为 cwd**。这正是**缺口 B**（`path.resolve('') === cwd`，store 侧空路径守卫不生效）在 O-1 上的具体表现。

### 1.2 O-1b（同源同型，建议一并登记）

active 来源 `store.js:4243-4244`：

```js
4243  const fp = String(a.filePath || '');
4244  if (!fp) continue;                          // ← 同样静默跳过空 filePath
```

而 `video-cache-cleanup.js:264-274` 对**同一现象**是「整组禁止删除」（测试 `tests/video-cache-cleanup.test.js:295-305` A11 钉住 `'   '` 也阻断）。
⇒ **O-1 与 O-1b 是同一类 fail-open，必须一并修**。

### 1.3 ★ M3 复核发现的内部不一致（关键）

在**同一个函数** `collectAssetReferences` 内，三种来源对「非法空值」的处理口径完全不同：

| 来源 | 位置 | 对空值的处理 | 口径 |
|---|---|---|---|
| mapping | `:4171` | `return` 静默跳过 | **fail-open** |
| plan | `:4066-4067` + 注释 `:4039` | 「无 videoPath ⇒ 跳过，不报错」 | **合法语义**（该平台本来就没配视频） |
| pubs | `:4208-4214` | `unconfirmed = true` + 注释「历史行路径为空 ⇒ 无法确认该行是否引用了本文件 ⇒ 保守保护」 | **fail-closed** |
| active | `:4244` | `continue` 静默跳过 | **fail-open** |

⇒ mapping 与 active 相对于 pubs 是**明确的回退**；plan 则是**合法的另一种语义**（不可混为一谈）。

---

## 2. 影响面（生产上何时会出现空串行）

**三处写入方全部已加 S3-M1 前置断言，当前代码路径不会新写入空/空白/非字符串值**：

- `main.js:2209` `saveWorkFinalVideo` ← 断言 `:2197-2207`
- `main.js:2301` `migrateWorkFinalVideo` ← 断言 `:2296-2300`
- `main.js:2556` `archiveFinalVideoForWork` ← 断言 `:2544-2554`
- 删除方（只删不写空值）：`store.js:1580/1587`、`main.js:2622`

**仍可能存在的来源**：

1. **历史库**：S3-M1 断言是后加的；加断言前 `migrateWorkFinalVideo` 会把源的 null/`''` 原样复制到目标键（现守卫 `:2296-2300` 正为此）。
2. **存储层允许**：`settings_kv.v` 列可空（`store.js:345` `v TEXT` 无 NOT NULL）；`upsertSettingKv(k, null)` 在 SQLite 写 NULL（`:3986`）、JSON 模式原样写 null（`:3989`）。通用 KV 允许 null 是被测试钉死的现状（`tests/plan-video-lifecycle.test.js:1189` O1-T8），但 **O1-T8 只保护「非 finalVideo 键」，未禁止 finalVideo 键的 null 写入**。
3. **外部/损坏**：备份恢复、手改 DB、迁移中断、写入截断。
4. **plan-stages / plan_tasks 不会产生空串 mapping 行**：计划只写 `copy[平台].videoPath`（`setPlanStageVideoReference`），与 `settings_kv` 是两套存储。

⇒ 概率低但不可排除，且一旦发生**无声**（`error=''`、`unconfirmed=false`）。

---

## 3. 是否缺陷 → **是缺陷**（三条独立判据）

1. **模块自述契约**：`store.js:4134` 明写 `unconfirmed` 覆盖「来源结构异常」；`:4129` 明写「任一来源…数据不完整或无法确认 ⇒ 必须保留资产」。非法 mapping 行正是「来源结构异常」⇒ 按契约必须置 `unconfirmed`，当前未置 ⇒ **契约违规**（此判据与生产是否真有空行无关）。
2. **同函数内不一致**：pubs 来源对同型空路径已 fail-closed（`:4210-4214`）。
3. **项目既有裁定**：删除侧 `_collectVideoMappingOwners`（类型检查 `:2695-2697` + 纯空白 `:2701` → `:2717-2726` 抛 `INVALID_MAPPING_ROWS` → `:2769-2771` 转 `unconfirmed`）与手动清理模块（`video-cache-cleanup.js:264-274` 整组阻断）都判为不可确认。统一入口本是删除侧未来要迁移到的对象（`main.js:2672-2673`），却比被迁移方更宽松 ⇒ 属回退。

> **诚实性限定（重要）**：空值行本身不含指向具体文件的路径，**不会直接隐藏一条「指向 P」的路径引用**；真正的危害是它让「已确认无引用」在证据上不成立（`:4399-4402` 输出 `eligible:true` + `referenceSourcesComplete:true`），且被掩盖的真实引用既无法恢复也无法察觉。
> 判据不是「它一定藏了引用」，而是「**完整性结论被伪造**」。

---

## 4. 建议修复（最小方案，只读侧）

改 `store.js:4168-4174` 的 mapping 循环（**照抄删除侧口径 `main.js:2695-2701`**）：

1. `String()` **之前**做类型检查：
   `const rawV = row && row.v; if (typeof rawV !== 'string') { unconfirmed = true; invalidRows++; continue; }`
2. `const v = rawV.trim(); if (!v) { unconfirmed = true; invalidRows++; continue; }`（覆盖 `''` / 纯空白）
3. 保留 `:4172` 的 norm 比较；`!k` 分支建议一并计入 `unconfirmed`（正常库不可能空 key，误报成本为零）。
4. 可选：循环后若 `invalidRows > 0` 置 `error = 'mapping: invalid mapping row(s): N'`（会使 assess 走 `:4329-4331`「读取作品视频映射失败，保留文件」分支，与 deleteWork 前置口径一致）。**仅置 `unconfirmed` 亦足够**（`:4366-4371` 直接返回 `eligible:false`）。
5. **同步修 O-1b**：`store.js:4243-4244` 空 `filePath` 由 `continue` 改为 `unconfirmed = true; continue;`（对齐 `video-cache-cleanup.js:264-274`）。

**行为影响**：会且应当把 `sourcesComplete` 打成 false → `referenceSourcesComplete:false`（`:4399-4402`）→ 两条删除闸门（`video-temp-cleanup.js:204`、`video-cache-cleanup.js:402-408`）同时跳过。
**不会永久卡死**：触发条件是「数据非法」，修好/删掉那几行即恢复；正常库（每行都是合法绝对路径）永不触发 ⇒ 对绝大多数用户零影响。

**「空行是否合法」的排除论证**：`finalVideo:<workId>` 行的唯一合法形态是「非空字符串 + 指向受管目录的 .mp4 绝对路径」；项目明确「不引入『空串代表清除』的语义，清除继续采用物理删除」（`main.js:2196`）⇒ **不存在合法的空 mapping 行** ⇒ O-1 可**无条件**定性为缺陷，不需条件判定。

### 4.1 与缺口 B 的关系（必须一并修）

`store.js:4155`（本函数内的 `norm`）与 `:4306`（`assessFinalVideoCleanup` 内的 `norm`）都有 `path.resolve(String(p||'').trim())` ⇒ **空串退化为 cwd**。
⇒ 修 O-1 时若只在 `:4171` 加空值检查，**`:4172` 的 norm 仍可能把某些畸形值解析成 cwd**（当 target 恰为 cwd 时更危险）。
⇒ 建议在两处 `norm` 中补：**入参为空/纯空白 ⇒ 直接返回 `''`**，绝不 `path.resolve('')`。
（`video-temp-cleanup.js:153-161` 已自修此缺口，store 侧未修 —— 这是 store 侧落后于自动侧的一处。）

---

## 5. 需要新增的测试

### 已有覆盖（**不要重造**）

- 写入侧：`tests/plan-video-lifecycle.test.js:1156` O1-T7 / `:1189` O1-T8
- 删除侧：`tests/p02-delete-side-fail-open.test.js:369` O1-T5（null 行 ⇒ `INVALID_MAPPING_ROWS` ⇒ 文件保留）/ `:405` O1-T6 / `:412` G-2 / `:447` G-2b（`'   '` 与 `123` 算非法行）
- 统一入口：`tests/p11-collect-asset-references.test.js` B1/B2/B3、G2（钉住缺陷 B：目标退化 cwd）、T6（合法带首空格值）
- 闸门：`tests/p03-final-video-cleanup-gate.test.js` T9a

⇒ **缺口：没有任何一条用例覆盖 `collectAssetReferences` 的 mapping 源遇到非法行。**

### 新增（放 `tests/p11-collect-asset-references.test.js`，新 describe「O-1 · mapping 源非法行 fail-closed」，6 条；命名用 **O1-U1..U6** 以免与 O1-T5..T8 混淆）

| 编号 | 场景 | 断言 |
|---|---|---|
| **O1-U1** | `upsertSettingKv('finalVideo:bad', null)`（SQLite→NULL） | `unconfirmed===true`、`sourcesComplete===false`、references 无 mapping 条目 |
| **O1-U2** | 空串 `''` | 同上 |
| **O1-U3** | 纯空白 `'   '` | 同上（覆盖 `:4172` 那条不同分支） |
| **O1-U4** | 非字符串（JSON 模式直接写 `store.data.settings_kv['finalVideo:num']=123`） | 同上（含 falsy 陷阱：`0` / `false`） |
| **O1-U5** | 控制组：非法行 + 1 条合法命中行 | 合法行**仍被枚举**（对齐 S3 裁定 1.5 / G-2b），同时 `unconfirmed===true`、`sourcesComplete===false` |
| **O1-U6** | 闸门联动 | 非法行存在时 `assessFinalVideoCleanup(f,{managed:true})` ⇒ `eligible===false` 且 `referenceSourcesComplete===false`；`cleanupTempFinalVideos` ⇒ `removedCount===0` 且文件仍在（复用 p11 已有脚手架 `makeFinalDir`/`makeVideo`，`:29-30` 已 require `cleanupTempFinalVideos`） |

**建议追加 O1-U7（O-1b）**：注入 `listInternalAssets` 返回 `[{id:'a1', filePath:''}]` ⇒ `unconfirmed===true`。
**建议追加 O1-U8（缺口 B）**：`collectAssetReferences('')` 与 `collectAssetReferences('   ')` ⇒ 不得把 cwd 当作目标。

---

## 6. 风险（不修的放大效应）

- **放大链**：P1-2（pubs.video_path 落列）+ P1-4（active 接线）⇒ `available.pubs/active` 变 true ⇒ 四要素齐 ⇒ 坏行不置 `unconfirmed` ⇒ `sourcesComplete` 仍 true ⇒ `assessFinalVideoCleanup` 输出 `eligible:true + referenceSourcesComplete:true`（`:4399-4402`）⇒ **两道闸门同时放行 ⇒ 误删**。
- **量化**：
  - **触发门槛 = 1 行**，且该行可以是**任意 workId**（如 `finalVideo:zz`），与被删视频毫无关系也生效 ⇒ 故障**全局性**：一次污染 ⇒ 之后所有候选 final 视频的「仍是作品最新成品视频」保护同时失效，直至该行被修复。
  - **受影响文件**：仅 `temp/videos/final`（`work-videos/` 等永不触碰，`video-temp-cleanup.js:20-23`）⇒ 被删的是「仍被作品/计划引用的成品视频」；删除后该作品再次发布拿不到视频（`index.html:17925`「已有关联记录但文件失效 → 明确失败」）⇒ **用户可见功能损坏且不可自动恢复**（已 unlink）。
  - **可观测性**：`error=''`、`unconfirmed=false` ⇒ 日志/UI 无任何异常 ⇒ 事后无法从日志判定当时是否发生误删，取证困难。
  - **概率**：当前写入侧被三重断言堵住（`main.js:2197/2298/2544`），**新增**空行概率≈0；残留风险来自历史库/备份/外部改动/null 通用写入（`store.js:3986/3989`，O1-T8 未保护 finalVideo 键）。概率低，后果为「静默误删用户成品视频 + 作品无法再发布」且不可逆 ⇒ 期望损失不为零。
  - **与 P1-2 的次序关系**：P1-2 是打开 `sourcesComplete` 的最后一把钥匙；不先关 O-1 就做 P1-2，等于把「恒 false 的安全标志」换成「可能 true 的不安全标志」⇒ **O-1 必须先于 P1-2 落地**。

---

## 7. 与 O-2 / O-3 的关系（M3 裁定）

三者**互不相同、但同属「枚举侧 fail-open」一族**，修复位置不同：

| 项 | 位置 | 性质 | 修法要点 |
|---|---|---|---|
| **O-1** | `store.js:4168-4174`（mapping 源） | **无条件缺陷**（不存在合法的空 mapping 行） | 类型检查 + trim 检查 → `unconfirmed=true` |
| **O-1b** | `store.js:4243-4244`（active 源） | 无条件缺陷 | 空 `filePath` → `unconfirmed=true` |
| **O-2** | `store.js:4040-4092`（plan 源 · copy 列） | **条件缺陷**（须区分损坏 vs 合法空） | 改读原始列 + reason 分级 |
| **O-3** | `store.js:4056-4059`（plan 源 · platforms 列） | **条件缺陷**（合法空 platforms 常见） | task 状态判据 |
| **缺口 B** | `store.js:4155`、`:4306` | 判定退化 | `norm('')` ⇒ 返回 `''`，不得 resolve 成 cwd |

⇒ 修复集中在 **`store.js` 一个文件**，可分两批：
- **批 1（无条件、无条件、无条件 + 缺口 B）**：O-1、O-1b、缺口 B —— 改动小、判据确定、不会永久卡死。
- **批 2（条件性）**：O-2 + O-3 —— 改 `_collectPlanVideoReferences` 读原始列并分级；**必须带 O3-T1 / O3-T3 两根防回归钉子**（合法空形态不得置标志，防永久卡死 + 防误伤）。

> 详见 `Reports/ROKIT-CLEANUP-S3-O2-ROOT-CAUSE-ANALYSIS-READONLY-001.md` §7 与 `Reports/ROKIT-CLEANUP-S3-O3-ROOT-CAUSE-ANALYSIS-READONLY-001.md` §3.3。

---

*报告结束。本轮为只读分析：未修改 Rokit 源码/测试/配置/生产数据，未执行测试，未执行 Git 写操作。*
