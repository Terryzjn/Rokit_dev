# ROKIT-CLEANUP-S3-P1-2-DESIGN-REVISION-001 · P1-2 设计修订（只读分析）

- 日期：2026-12-15
- 执行：M3（`rokit-dd`）
- 目的：核实 P1-2（`pubs.video_path` 落列）的真实范围与前提，纠正既有报告的不完整结论
- 性质：**只读分析，未修改任何源码/测试/配置，未执行测试**
- 结论等级：**发现新阻断点 —— P1-2 按既有报告描述实施后，final 组仍将无法解封**

---

## 0. 一句话结论

**既有报告对 P1-2 的描述不完整。**
`store.js:4142` 与 `ROKIT-CLEANUP-PROGRESS-AUDIT-001.md:378` 都称「P1-2 落列后本段自动生效」，但**读侧 `store.js:4210-4214` 的规则是「`video_path` 为空 ⇒ `unconfirmed = true`」** ⇒ 一旦落列，**每一条历史 pubs 行**（`video_path` 为空）都会把 `sourcesComplete` 打成 false ⇒ **final 组永远解封不了，P1-2 白做**。
⇒ P1-2 必须**同时定义 `video_path` 的空值语义**并调整该规则，否则该阶段达不到其既定目标。

---

## 1. 新阻断点的精确位置

`store.js:4202-4228`（`collectAssetReferences` 的来源 3：历史发布记录）：

```js
4202  available.pubs = this._pubsVideoPathAvailable();      // 落列后 ⇒ true
4203  if (available.pubs) {
4204    try {
4205      const pubs = this.listPubs() || [];
4206      for (let i = 0; i < pubs.length; i++) {
4207        const row = pubs[i];
4208        if (!row || typeof row !== 'object') { unconfirmed = true; continue; }
4209        const vp = String(row.video_path || '');
4210        if (!vp) {
4211          // 历史行路径为空 ⇒ 无法确认该行是否引用了本文件 ⇒ 保守保护
4212          unconfirmed = true;                            // ★★ 新阻断点
4213          continue;
4214        }
4215        if (norm(vp) !== target) continue;
4216        references.push({ source: 'pubs', ... });
```

**推论**：
1. `_pubsVideoPathAvailable()`（`:4099-4122`）在列存在后返回 `true` ⇒ 进入 `if (available.pubs)` 分支。
2. `listPubs()` 在 SQLite 下是 `SELECT *`（`:1600`）⇒ **所有历史行**都带 `video_path = ''`（新列 DEFAULT ''）。
3. 每一条这样的行都命中 `:4210` ⇒ `unconfirmed = true`。
4. `:4259-4260` `sourcesComplete = ... && !unconfirmed` ⇒ **恒 false**。
5. `assessFinalVideoCleanup` ⇒ `referenceSourcesComplete:false` ⇒ 两侧闸门（`video-temp-cleanup.js:204`、`video-cache-cleanup.js:402-408`）继续拒绝 ⇒ **final 组一条都删不掉**。

⇒ **P1-2 单独落地不会解封 final 组；P1-2 + P1-4 落地也不会**（只要 pubs 表里还有任何一条 `video_path` 为空的行）。

### 1.1 JSON 兜底模式同样成立
`:4112-4118`：JSON 模式以「是否存在带该键的行」判定可用性 ⇒ 只要 `addPub` 写出过带 `video_path` 属性的行，`available.pubs` 即为 true ⇒ 同样的 `:4210` 规则同样生效。

---

## 2. 顺带纠正：审计报告 G-11 已过时

`ROKIT-CLEANUP-PROGRESS-AUDIT-001.md:431` 记 G-11「删除作品**级联删除**该作品的发布记录（违反 D10 / Q1）」为未修缺陷，并标注「历史记录 `store.js:1313`（**本轮未复核该行**）」。

**M3 复核结论：G-11 已修复，且修复就在当前 HEAD `30d67d0` 内。**
`store.js:1559-1592`（`deleteWork`）：

```js
1560  // ★ 发布记录（pubs）**不随作品级联删除**（U-A 裁定 U-1 / Q1）。
1561  //   删除作品**不得**物理删除历史发布记录：发布历史独立于作品生命周期。
...
1570  this.run('DELETE FROM works WHERE id = ?', [id]);
1573  this.run('DELETE FROM plan_stages WHERE work_id = ?', [id]);
1574  this.run('DELETE FROM plan_tasks WHERE work_id = ?', [id]);
      // ← 没有 DELETE FROM pubs
```
JSON 分支 `:1582-1588` 同样不删 pubs，并显式注明「发布记录同样**不删**」。
`git log -S "不随作品级联删除"` ⇒ 命中提交 `30d67d0`（当前 HEAD）。

⇒ **P1-2 的「停止级联删除」子项已经完成，不需要再做。**
⇒ P1-2 的真实范围收缩为：① 加列 + 迁移；② 写入路径穿线；③ **空值语义调整（新增，见 §3）**。

---

## 3. P1-2 的真实设计（建议）

### 3.1 先定义 `pubs.video_path` 的契约

| 值 | 语义 | 是否构成引用 |
|---|---|---|
| 非空、合法绝对路径 | 该发布记录发布了该本地视频 | **是** |
| `''`（空串） | 该发布记录**没有本地视频**（纯文章 / 未涉及本地视频 / 明确不涉及） | **否** |
| `NULL` | 该字段**从未登记**（legacy 行，来源不明） | **需决策**（见 3.3） |
| 非空但非法（纯空白 / 非字符串） | 数据异常 | **是（fail-closed）** |

### 3.2 三处代码改动

**① 迁移（SQLite + JSON 双模式）**
- 新增 v13 迁移：`ALTER TABLE pubs ADD COLUMN video_path TEXT DEFAULT ''`。
- JSON 兜底模式：`addPub` 写出的行对象增加 `video_path` 字段（默认 `''`）。
- ⚠ SQLite 与 JSON 两种模式的可用性探测口径不同（`:4099-4122`），迁移必须**两种模式都做**，否则 JSON 模式下 `available.pubs` 仍恒 false。

**② 写入路径穿线**
- `store.addPub()`（`:1604-1704`）：`INSERT`（`:1678`）与 `UPDATE`（`:1643`）都是**显式字段列表** ⇒ `video_path` **不加进去会被丢弃**（插入丢、且更新时也会把已有值洗掉）。必须两处都加，且 UPDATE 语义应与 `batch_id` 等「稳定身份」字段一致（**既有值优先**，避免 pending→ok 的状态更新把路径洗空）。
- 写入来源：
  - 计划执行器：`plan-github-executor.js` 在发布时**已经持有** `finalVideoPath`（`:389-401`，来源优先级：计划快照 `copy.github.videoPath` → `finalVideo:<workId>` 映射）⇒ 可直接写入。
  - 手动发布：`pubs:add` IPC（`main.js:1530`）的渲染层载荷需要带上当前成品视频路径。

**③ 空值语义调整（★ 关键）**
`store.js:4210-4214` 改为：
- `video_path` 为空（`''`）⇒ **不是引用，跳过，不置 `unconfirmed`**。
- `video_path` 非空但非法（纯空白 / 非字符串）⇒ 仍 **fail-closed**（置 `unconfirmed = true`）。

**该调整与同族来源的语义一致**：
- plan 来源：`copy[平台].videoPath` 为空 ⇒ 「该平台本来就没配视频」⇒ 跳过、不报错（`store.js:4039` 注释 + `:4066-4067`）。
- mapping 来源：**不存在合法的空值**（`main.js:2196` 明示「不引入『空串代表清除』的语义」）⇒ 空值是损坏 ⇒ fail-closed（这是 O-1 的修法）。
- pubs 来源：新增列，**空值是合法的「本记录没有本地视频」** ⇒ 与 plan 同族，与 mapping 不同族。

⇒ 三种来源的空值语义各自成立，**不矛盾**。

### 3.3 legacy 行（`NULL` vs `''`）的决策

**问题**：迁移前发布的记录**确实发布过本地视频**，但 `video_path` 为空 ⇒ 若一律当「没有本地视频」，就是一次**静默漏检**（O-1/O-2/O-3 同族问题）。

**推荐方案：迁移时做一次 best-effort 回填 + 以空串为「无本地视频」的唯一语义。**

- 回填：对迁移时已存在的每条 pubs 行，若其 `work_id` 在 `settings_kv` 里有 `finalVideo:<workId>` 映射 ⇒ 把该映射值写入 `video_path`。
  - 回填方向是**过保护**（可能指向比实际发布的更新的视频）⇒ 符合安全方向。
  - 作品已删除的行无映射 ⇒ 保持 `''`；这类行的视频同时也不受 mapping 源保护 ⇒ 口径一致。
- 回填后不再需要区分 `NULL` 与 `''` ⇒ **列定义为 `NOT NULL DEFAULT ''`** 即可，语义单一。

**备选方案（若不接受回填）**：定义 `NULL` = 「从未登记」⇒ fail-closed ⇒ 但**每一条 legacy 行都会永久阻塞全部删除**（直到人工逐行回填）⇒ 等于 P1-2 达不到解封目的。**不推荐**。

### 3.4 `sourcesComplete` 在本阶段之后的表现

P1-2 + P1-4 落地后，若同时满足：
- pubs 表每行的 `video_path` 都是合法的空串或合法绝对路径（无脏数据）；
- O-1 / O-1b / O-2 / O-3 / 缺口 B 已修（**M4-4 阶段**）；
- mapping / plan / active 三源正常；

⇒ `sourcesComplete` **才可能**为 true ⇒ final 组才可能解封。
⇒ **M4-4 仍是 P1-2 的硬前置**（与既有红线一致），且本报告进一步确认：**P1-2 自身还需要补一条空值语义修正**，否则解封不了。

---

## 4. 对既有结论的订正汇总

| 出处 | 原结论 | 订正后 |
|---|---|---|
| `store.js:4142` 注释 | 「pubs 需 pubs.video_path 列存在 ⇒ P1-2 落列后自动生效」 | **不准确**：落列只让来源「可用」，空值规则仍会令 `sourcesComplete` 恒 false |
| `ROKIT-CLEANUP-PROGRESS-AUDIT-001.md:378`（N-1） | P1-2 = 「落列 + 停止级联删除」 | 「停止级联删除」**已完成**（`store.js:1560`，提交 `30d67d0`）；需追加「空值语义调整 + legacy 回填」 |
| `ROKIT-CLEANUP-PROGRESS-AUDIT-001.md:431`（G-11） | 级联删除 pubs 未修 | **已修复**（同上） |
| `ROKIT-CLEANUP-PROGRESS-AUDIT-001.md:4142` 引 `PLAN-REVISION-001.md:711` | G-1~G-5 通过后即可做 P1-2 | 方向正确，但需追加本报告 §3.3 的第三项前置（空值语义） |

---

## 5. 需要 M4 在 M4-6 阶段覆盖的测试

| 编号 | 断言 |
|---|---|
| P12-T1 | 迁移后 `pubs` 表存在 `video_path` 列（SQLite 与 JSON 双模式各一条） |
| P12-T2 | `addPub` 写入带 `video_path` 的行后，`listPubs()` 能读回该值 |
| P12-T3 | **`addPub` 的 UPDATE 分支不会把已有 `video_path` 洗空**（pending→ok 状态更新场景） |
| P12-T4 | `video_path = ''` 的 pubs 行 ⇒ **不**置 `unconfirmed`、**不**产生引用条目 |
| P12-T5 | `video_path` 非空但纯空白 ⇒ **置** `unconfirmed`（fail-closed） |
| P12-T6 | `video_path` 指向目标文件 ⇒ 产生 `source:'pubs'` 引用条目 |
| P12-T7 | 迁移回填：legacy 行若其作品有 `finalVideo:` 映射 ⇒ 回填后该视频受 pubs 源保护 |
| P12-T8 | **端到端解封验证**：P1-2 + P1-4 + M4-4 全部落地后，用**真实 store** 构造「已确认无引用」的 final 成品 ⇒ `referenceSourcesComplete === true` 且**可被删除**（补 `tests/video-cache-cleanup.test.js:93-100` 恒 true stub 留下的空白） |
| P12-T9 | 与 O 系列钉子联动：O1-U1 / O2-E1 / O3-T2 场景下 `sourcesComplete` 仍为 false（**不得**因 P1-2 落地而被绕过） |

---

## 6. 本报告的效力

- 本报告**只提供结论与设计**，**不构成代码实施授权**。
- P1-2 的实施属 **M4-6** 阶段，需 M3 复核 M4-4/M4-5 后另行派发。
- §3.3 的「迁移回填」涉及**对既有用户数据的一次性写入**（仅写 `pubs.video_path` 新列，不触碰任何媒体文件）⇒ 若落地，需在派发时明确授权边界。

---

*报告结束。本轮为只读分析：未修改 Rokit 源码/测试/配置/生产数据，未执行测试，未执行 Git 写操作。*
