# ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001 · M4 任务书

> 派发方：M3 协调员
> 承接方：M4 程序员
> 授权范围：**仅限本任务书 §2 白名单**。不得重构无关模块，不得删除历史报告与用户数据。
> 停止条件：完成 §3 实现 + §4 测试 + §5 汇报即停。**不执行 git commit / push / reset / checkout -- / 工作区清理。**

---

## 1. M3 架构检查结论（已实测核实，行号为当前事实）

### 1.1 目标一：作品删除 → 数据看板联动

**数据来源（真实链路）**

| 看板指标 | 真实数据源 | 计算位置 |
|---|---|---|
| 总发布次数 `kpiPub` | `state.pubLog`（← DB `pubs` 表 + 本次运行实时记录） | `renderer-utils/dashboard-view.js:666,672` |
| 各渠道发布次数 | 同上，`filteredSuccess` 按 `platform_id` 分组 | `dashboard-view.js:727-739` |
| 首发作品数 `kpiWorks` | `state.works.filter(w => !w.isSample)` | `dashboard-view.js:662,682` |
| 最近发布 `kpiLastPub` | `filteredSuccess` 末条（时间正序最后一条） | `dashboard-view.js:689-693` |
| 作品趋势 sparkline | `bucketWorksByDay(realWorks, ...)` | `dashboard-view.js:703` |
| 启用渠道数 | `state.channels` 的 `enabled` | `dashboard-view.js:663-669` |

**根因（M3 实测确认）**

1. `renderer-utils/dashboard-view.js:662` 的 `realWorks` **直接读 `state.works`**。
   删除作品后 `index.html:24726` 已把作品从 `state.works` 移除 ✅ —— 但**看板没有被重新渲染**。
2. `index.html:24752-24753` 删除成功后只调用：
   ```
   renderWorks();
   if(!state.curWork){go('works');}else{go('flow');}
   ```
   **没有任何一处调用 `renderDash()`**。
3. `state.kpis`（`index.html:20112,20144-20145,20178,20187,21360`）是**缓存快照**，
   删除作品后不会更新；看板页面上已渲染的数字 DOM 也不会更新。
4. 结果：删除作品后切到看板，**「首发作品」仍是删除前的数字**，
   且若看板页**当前可见**，DOM 里的 `kpiWorks` 同样保持旧值。

**发布记录与作品的真实业务关系（重要裁定依据）**

- `electron/store.js:1577-1610` `deleteWork()`：**发布记录（pubs）不随作品级联删除**。
  已有裁定 U-A / U-1 / Q1 明确：发布历史独立于作品生命周期，删除作品**不得**物理删除 pubs 行。
- `pubs.work_id` 保留原值（指向一个已不存在的作品）；渲染层已有安全降级：
  - `index.html:21894-21902` 发布详情页：作品找不到 → 显示「未关联作品」，**不再渲染指向已删作品的链接** ✅
  - `dashboard-view.js:815-816` 看板发布记录表：`title = r.title || (w ? w.name : '') || '未填写标题'` ✅
- ⇒ **各渠道发布次数 / 总发布次数不应因删除作品而减少**：发布历史是真实发生过的发布事实。
  **只有「首发作品数」和「作品趋势图」应随作品删除而减少。**
  ⚠️ 这与任务书「总发布次数及各渠道发布次数必须根据正确的业务规则重新计算」一致 ——
  **正确的业务规则就是"发布历史不随作品删除而消失"**，不是"删作品就抹掉发布历史"。

**方案（M3 裁定）**：保留物理删除作品（**不改软删除**），理由见 §3.1。
修正看板联动 + 明确「已删除」展示口径。

### 1.2 目标二：作品详情的删除状态

**现状（M3 实测）**

| 入口 | 现状 | 结论 |
|---|---|---|
| `renderWorkDetailPage()` `index.html:22928-22961` | 作品找不到 → 「找不到这个作品」空状态 + 隐藏「再次发布」+ 清空「下一步」+ 释放播放器 | ✅ 已正确 |
| 发布详情页「关联作品」 `index.html:21897-21902` | 作品找不到 → 显示「未关联作品」文字，**不渲染链接** | ✅ 已正确 |
| 看板发布记录表标题 `dashboard-view.js:815-816` | 作品找不到 → 回落到记录自带 title | ✅ 已正确 |
| 看板发布记录表「作品标题」列 | **不渲染链接**（只有标题文字） | ✅ 已正确 |
| `openWorkDetail(workId)` `index.html:23195` | 设置 `state.workDetailWorkId` → 详情页走 `findWork` → 空状态 | ✅ 已正确 |

⇒ **目标二的主体已具备**。缺口是**没有显式的「已删除」状态标记**：
用户从发布历史看到一条记录，其关联作品已被删除，界面只显示「未关联作品」，
**无法区分「本来就未关联作品」与「关联作品已被删除」**。

**方案**：在**发布详情页**与**看板发布记录表**里，当记录**有 `work_id` 但作品已不存在**时，
显示明确的「作品已删除」标记（而非笼统的「未关联作品」）。**只改展示，不改数据模型、不加 `work_deleted` 列**
（既有裁定 Q1 明确禁止加该标记，见 `store.js:1581`）。

### 1.3 目标三：关联视频文件的安全处理

**视频引用的四类来源（`electron/store.js:203-208` 权威定义）**

```js
const ASSET_REFERENCE_SOURCES = Object.freeze(['mapping', 'plan', 'pubs', 'active']);
//   mapping 作品最新成品映射（settings_kv / finalVideo:<workId>）
//   plan    计划阶段引用（plan_stages.copy[平台].videoPath + plan_tasks）
//   pubs    历史发布记录（pubs.video_path）
//   active  活动资产（video-source 的内部资产登记）
```

**统一枚举入口（已存在，可直接复用）**

- `electron/store.js:4228` `collectAssetReferences(videoPath, opts)`
  → `{ references[], unconfirmed, error, sourcesComplete }`
  - 四类来源全部枚举；任一来源查询失败 / 枚举不完整 ⇒ `unconfirmed = true`
  - `sourcesComplete` = 四类来源**全部已接入且全部查询成功**
- `electron/store.js:4379` `assessFinalVideoCleanup(videoPath, opts)`
  → `{ ok, eligible, managed, latestWorkIds, references, referenceSourcesComplete, reason }`
  - 语义：**"已确认无引用"** 必须由 `sourcesComplete === true` 支撑，**不能**由 `references.length === 0` 推导
  - `store.js:4470-4475` 注释明确：`pubs.video_path` 列未落地、`active` 未接线 ⇒ `sourcesComplete` 恒为 false

**★ 关键缺口（M3 实测确认）**

`electron/main.js:2860` `_collectVideoMappingOwners(targetPath, excludeWorkId)`
—— 这是**作品删除链路实际使用的**引用检查，**只枚举 `mapping` 一类来源**
（`main.js:2868` 只读 `store._listSettingKv(FINAL_VIDEO_KEY_PREFIX)`）。

`main.js:3104` 在删除流程里调用它：

```js
owners = _collectVideoMappingOwners(candidate, id);
```

⇒ **`plan` / `pubs` / `active` 三类引用在"删除作品"这条路径上完全没被检查。**

**具体风险场景**

| 场景 | 现状 | 要求 |
|---|---|---|
| 视频被**其它作品**的 `finalVideo:` 映射引用 | ✅ 已保护（`realWorkIds`） | 保持 |
| 视频被**草稿映射**引用 | ✅ 已保护（`draftOwnerIds`） | 保持 |
| 视频被**发布计划阶段**引用（`plan_stages.copy[平台].videoPath`） | ❌ **未检查** → 可能误删 | 必须改为**保留** |
| 视频被**历史发布记录**引用（`pubs.video_path`） | ❌ **未检查** → 可能误删 | 必须改为**保留** |
| 视频被**活动资产**引用（video-source） | ❌ **未检查** → 可能误删 | 必须改为**保留** |
| 引用枚举失败 / 库查询失败 | ✅ 已 fail-closed（`unconfirmed`） | 保持 |

⚠️ 注意 `store.deleteWork()` 在删除作品时**会级联删除** `plan_stages` / `plan_tasks`（`store.js:1591-1592`）。
但**其它作品**的计划仍可能引用同一视频文件 —— 而 `main.js:3117` 的 `store.deleteWork(id)` 在
`main.js:3104` 的引用检查**之后**执行，检查时其它作品的计划阶段仍在，可被正确枚举。

**★ M3 裁定的最小风险方案**

**不重写** `_collectVideoMappingOwners`（它承载了大量既有安全契约与测试），
而是在 `main.js:3104` 处**追加**对统一枚举入口 `store.collectAssetReferences()` 的检查：

```js
// 既有：mapping 来源（其它作品 / 草稿）
owners = _collectVideoMappingOwners(candidate, id);
// ★ 新增：plan / pubs / active 三类来源（统一枚举入口，store.js:4228）
//   · 任何一类被引用 ⇒ 保留文件
//   · 枚举失败 / 不完整（unconfirmed）⇒ 保留文件（fail-closed）
```

**判定表（M3 已裁定，照此实现）**

| 条件 | 结果 |
|---|---|
| 候选路径不在 `work-videos/` 内 | 不删（`video-out-of-scope`） |
| 读自身映射失败 | 不删（`video-reference-unconfirmed`） |
| `_collectVideoMappingOwners` 报 `INVALID_MAPPING_ROWS` / 抛错 | 不删（`video-reference-unconfirmed`） |
| 其它**真实作品**的 mapping 引用 | 不删（`still-shared`） |
| 其它**草稿** mapping 引用 | 不删（`draft-referenced`） |
| **`plan` 来源有未完成引用**（status ≠ done/cancelled） | **不删**（`plan-referenced`） |
| **`pubs` 来源有引用** | **不删**（`pubs-referenced`） |
| **`active` 来源有引用** | **不删**（`active-referenced`） |
| **统一枚举 `unconfirmed === true` 或 `error` 非空** | **不删**（`video-reference-unconfirmed`） |
| 以上全无 | **可删**（走既有 `_safeUnlinkManagedArchive`，含路径校验 + 身份校验） |

**安全红线（任务书 §四）**
- 不得因为删除作品而删除其它作品或计划仍在使用的视频
- 引用检查失败 / 数据库查询失败 / 文件身份校验失败 ⇒ **一律保留**
- 必须复用既有 `_safeUnlinkManagedArchive`（`main.js:2830` 附近），**不得**绕过路径校验与身份校验
- 不得用"文件名相同"／"数据库字段为空"／"references 数组为空"作为唯一删除依据
  ⇒ ⚠️ 注意：`references.length === 0` **不能**单独作为"无引用"结论；
  必须结合 `unconfirmed === false` 且 `error` 为空

---

## 2. 授权修改的文件（白名单）

| 文件 | 允许的改动 |
|---|---|
| `ai-launch-master/index.html` | ① 删除成功后触发看板刷新；② 发布详情页 / 看板发布记录表的「作品已删除」标记；③ 相关 helper |
| `ai-launch-master/renderer-utils/dashboard-view.js` | ① 「作品已删除」标记；②（若需要）看板统计口径的显式化 |
| `ai-launch-master/electron/main.js` | **仅** `deleteWorkAndReclaimVideo()` 内的引用检查增强（追加统一枚举入口调用）+ 返回值新增字段 |
| `ai-launch-master/tests/work-video-reclaim.test.js` | 允许新增用例（**不得删除/弱化既有断言**） |
| `ai-launch-master/tests/pubs-survive-work-delete.test.js` | 允许新增用例（**不得删除/弱化既有断言**） |
| `ai-launch-master/tests/work-deletion-dashboard.test.js` | **新增**（目标一 + 目标二 测试） |

**禁止改动**：
`electron/store.js`（`collectAssetReferences` / `assessFinalVideoCleanup` 已满足需求，**不需要**改 schema）、
`electron/video-cache-cleanup.js`、`electron/video-source.js`、`electron/recorder*`、
`electron/voice*`、`electron/caption-burn.js`、任何 `docs/`、任何 `Reports/`、`.claude/`。

⚠️ 若实现中发现**必须**改白名单外文件，**停下来向 M3 报告**，不要自行扩大范围。

---

## 3. 实现要求

### 3.1 目标一：删除后看板联动

**3.1.1 保留物理删除（不改软删除）— M3 已裁定**

理由：
- 既有架构已是物理删除（`store.js:1588` `DELETE FROM works WHERE id = ?`），且既有裁定 U-A 明确
  「发布记录不随作品级联删除」—— **作品删除与发布历史保留已经是清晰分离的语义**。
- 引入软删除需要：works 表加 `deleted_at` 列 + **所有** `listWorks` / `findWork` 消费点过滤 +
  唯一约束处理 + 恢复入口 UI。改动面大、回归风险高，**与"最小必要改动"冲突**。
- 目标二的要求「如果作品彻底删除，所有正常入口都不能再把它当作有效作品」
  —— 物理删除天然满足；「如果系统采用软删除或保留历史引用，则详情页必须明确显示「已删除」状态」
  —— 本方案保留**发布历史引用**（pubs.work_id），因此**需要**明确「已删除」标记（见 3.2）。

**3.1.2 删除成功后刷新看板**

在 `index.html:24752-24753`（删除成功回调）：

```js
renderWorks();
// ★ 新增：删除会影响看板的「首发作品」与作品趋势 → 立即重算看板
try{ renderDash(); }catch(_e){}
if(!state.curWork){go('works');}else{go('flow');}
```

⚠️ 关键点：
- `renderDash()` 必须在**删除作品后**调用（此时 `state.works` 已移除该作品）。
- `renderDash()` 会重算 `state.kpis.works`（`dashboard-view.js:665`）与 `kpiWorks` DOM。
- **不依赖当前路由**：`renderDash()` 内部直接操作 DOM 元素（`document.getElementById('kpiWorks')` 等），
  元素即使在隐藏的看板页里也存在（`index.html:5644` 用 `display:none` 切换，不是移除）⇒ 切过去时数字已是新的。
- `go('flow')` / `go('works')` 之后若用户再切到看板，`index.html:5663` 的 `renderDash()` 会再算一次 ⇒ 幂等。

**3.1.3 口径必须明确（防止"只改前端数字"）**

在代码注释与报告中明确写出看板各项的口径：

| 指标 | 口径 | 删除作品后 |
|---|---|---|
| 总发布次数 | 真实发布成功（ok/manual）的**发布记录条数**（含已删作品的发布历史） | **不变**（发布历史独立） |
| 各渠道发布次数 | 同上，按 `platform_id` 分组 | **不变** |
| 首发作品数 | `state.works` 中非示例作品数 | **减 1** |
| 作品趋势 sparkline | 按 `created_at` 聚合现存作品 | **随作品减少** |
| 最近发布 | `filteredSuccess` 末条 | **不变**（发布历史独立） |

⚠️ **「总发布次数 / 各渠道发布次数 / 最近发布」在删除作品后保持不变，是正确行为，不是 bug。**
理由：发布记录是**已经发生的发布事实**，删除作品不撤销已发布的事实。
（这与 `store.js:1578-1586` 的既有裁定 U-A 一致。）

**3.1.4 不得只改前端数字**

- 作品行本身由 `store.deleteWork()` 真实删除 ✅（`store.js:1588`）
- `state.works` 内存同步移除 ✅（`index.html:24726`）
- 看板从 `state.works` **实时计算**，不是冗余统计字段 ⇒ **不存在**"看板独立统计表需要同步"的问题。
  M3 已核实：`state.kpis` 只是渲染期缓存快照，**不是**持久化的汇总表。
  ⇒ **底层不存在需要同步的冗余统计副本**（任务书 §二.5 的核查结论：只有 `state.kpis` 内存缓存，无汇总表）。
- 报告须明确写出这一结论。

### 3.2 目标二：「已删除」状态标记

**3.2.1 发布详情页（`index.html:21897-21902`）**

当前：
```js
h+='<div class="k">关联作品</div><div class="v">';
if(w){
  h+='<a ...>openWorkDetail(...)</a>';
}else{
  h+='<span style="color:var(--muted)">未关联作品</span>';
}
```

改为：
```js
if(w){
  h+='<a ...>openWorkDetail(...)</a>';
}else if(r.work_id){
  // ★ 记录指向一个作品，但该作品已不存在 ⇒ 明确「作品已删除」（区别于"从未关联作品"）
  h+='<span style="color:var(--muted)">作品已删除</span>';
}else{
  h+='<span style="color:var(--muted)">未关联作品</span>';
}
```

**3.2.2 看板发布记录表（`renderer-utils/dashboard-view.js:813-836`）**

「作品标题」列当前：`title = r.title || (w ? w.name : '') || '未填写标题'`

要求：
- `w` 存在 → 显示作品名（可加链接到详情，保持现状不加链接亦可，**不加更安全**）
- `w` 不存在但 `r.work_id` 非空 → 标题后追加「（作品已删除）」标记
- `w` 不存在且 `r.work_id` 为空 → 维持「未填写标题」

⚠️ **不要**给已删除作品渲染可点击的详情链接（否则点击后进入空的详情页，违反「不得继续把它当作有效作品」）。

**3.2.3 作品详情页（`index.html:22928-22961`）**

现状已正确（「找不到这个作品」空状态 + 隐藏「再次发布」+ 清空「下一步」）。
⇒ **无需改动**，但**必须补一条测试**锁定该行为（防止回归）。

### 3.3 目标三：视频引用检查增强

**3.3.1 在 `main.js:3104` 附近追加统一枚举检查**

在既有 `_collectVideoMappingOwners` 之后、删除作品数据**之前**，追加：

```js
// ★ ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001：
//   既有 _collectVideoMappingOwners 只覆盖 mapping 来源（其它作品 / 草稿映射）。
//   本段追加 store.collectAssetReferences()（store.js:4228）—— 统一枚举入口，
//   覆盖 plan（发布计划阶段）/ pubs（历史发布记录）/ active（活动资产）三类来源。
//   ★ fail-closed：枚举失败 / 不完整 ⇒ 一律保留文件。
```

**判定顺序（M3 裁定，照此实现）**

1. 候选路径不在 `work-videos/` 内 → 不删（既有逻辑，不变）
2. 读自身映射失败 → 不删（既有逻辑，不变）
3. `_collectVideoMappingOwners` 抛错 / `INVALID_MAPPING_ROWS` → 不删（既有逻辑，不变）
4. `owners.realWorkIds.length > 0` → 不删 `still-shared`（既有逻辑，不变）
5. `owners.draftOwnerIds.length > 0` → 不删 `draft-referenced`（既有逻辑，不变）
6. **【新增】** 调用 `store.collectAssetReferences(candidate, opts)`：
   - `collected.error` 非空 → 不删，`reason: 'video-reference-unconfirmed'`
   - `collected.unconfirmed === true` → 不删，`reason: 'video-reference-unconfirmed'`
   - 存在 `source === 'plan'` 且 `status !== 'done' && status !== 'cancelled'` 的引用
     → 不删，`reason: 'plan-referenced'`
   - 存在 `source === 'pubs'` 的引用 → 不删，`reason: 'pubs-referenced'`
   - 存在 `source === 'active'` 的引用 → 不删，`reason: 'active-referenced'`
   - 全无 → **可删**（继续走既有 `_safeUnlinkManagedArchive`）

⚠️ **`collectAssetReferences` 的 `opts`**：
- 需要 `opts.listInternalAssets` 才能覆盖 `active` 来源（`store.js:4308`）。
  `main.js` 侧若能拿到 video-source 的内部资产枚举能力，应注入；**拿不到就不注入**——
  此时 `sourcesComplete` 为 false，但**只要 `unconfirmed === false` 且无 plan/pubs/active 引用命中，
  仍可按判定表放行**。
  ⇒ **务必注意**：`sourcesComplete === false` **不等于**必须保留。
  原因：`pubs.video_path` 列当前未落地（`store.js:4277-4278` 注释）⇒ `available.pubs = false`
  ⇒ `sourcesComplete` **恒为 false**。若把 `sourcesComplete === false` 当作保留条件，
  **视频将永远不会被删除**（功能倒退）。
  ⇒ **正确做法**：以「`unconfirmed` / `error`」作为 fail-closed 判据（查询失败才保留），
  以「plan / pubs / active 实际引用命中」作为保留判据，
  **不用** `sourcesComplete` 作为保留条件。
  ⚠️ 这一点与 `assessFinalVideoCleanup` 的用法**不同**（那里 `sourcesComplete` 是自动清理链路的硬闸门）。
  本次是**显式用户删除**动作，语义不同 —— 必须在代码注释里写清楚这个区别，避免后人误改。

**3.3.2 返回值新增字段（便于渲染层提示）**

`deleteWorkAndReclaimVideo()` 返回值新增（**只增不改**，既有字段语义不变）：

```js
{
  ...既有字段...,
  videoKeptReason: 'plan-referenced' | 'pubs-referenced' | 'active-referenced' | 'still-shared' | 'draft-referenced' | 'video-reference-unconfirmed' | '',
  extraRefs: [ { source, workId, stageId, taskId, status, pubKey, platform } ]  // 诊断用，不含路径
}
```

⚠️ `extraRefs` **不得**包含绝对路径或文件内容（避免信息泄露到渲染层日志）。

**3.3.3 幂等性（任务书 §五）**

- 重复执行删除：第一次已删 `works` 行 + 自己的 mapping ⇒ 第二次 `store.listWorks()` 找不到该作品
  ⇒ 既有逻辑返回 `{ ok:false, error:'unknown-work' }`，**不会二次删文件** ✅（既有行为，保持）
- 文件删除失败（`main.js:3157-3163`）：既有逻辑返回 `reason:'video-delete-failed'` + `videoKept:true`，
  **数据库已删、文件留作孤儿**。M3 裁定：**现状可接受**（不恢复作品数据，避免"作品复活"），
  但须在报告中如实说明"文件删除失败会留下孤儿文件"这一既有边界。

**3.3.4 顺序一致性（任务书 §五）**

既有顺序已正确，M4 **不得改动**：
```
1) 读自身 mapping（失败 → 删作品、不删文件）
2) 算候选路径（不在 work-videos/ → 不删文件）
3) 引用检查（mapping + plan/pubs/active）  ← 本次在此追加
4) store.deleteWork(id)                    ← 数据删除（失败 → 中止，绝不删文件）
5) 引用检查通过 → _safeUnlinkManagedArchive(candidate)  ← 文件删除
```
⚠️ **引用检查必须在 deleteWork 之前** —— 否则该作品的 `plan_stages` 已被级联删除，
就查不到"本作品的计划也引用了这个文件"这一事实（虽然结论都是保留，但语义会变模糊）。

### 3.4 目标五：删除后的数据一致性

- 数据库更新失败 ⇒ 既有逻辑已"立即中止，绝不删除文件" ✅（`main.js:3124-3130`）
- 文件删除失败 ⇒ 既有逻辑 `videoDeleted:false, videoKept:true, reason:'video-delete-failed'` ✅
- **新增**：删除后 `renderDash()` 重算看板 ⇒ 看板与重新打开页面结果一致 ✅（任务书 §六.12）

---

## 4. 测试要求

### 4.1 测试文件

- 扩展 `tests/work-video-reclaim.test.js`（保留全部既有断言）
- 扩展 `tests/pubs-survive-work-delete.test.js`（保留全部既有断言）
- **新增** `tests/work-deletion-dashboard.test.js`（目标一 + 目标二）

### 4.2 必须覆盖（对应任务书 §六 12 项）

| # | 场景 | 测试层级 |
|---|---|---|
| 1 | 删除作品后看板「首发作品」正确减少 | 驱动真实 `dashboard-view.js` + stub DOM |
| 2 | 删除作品后其它作品统计不变 | 同上 |
| 3 | 删除作品后「最近发布」信息正确更新 | 同上（口径：发布历史独立 ⇒ 最近发布**不变**） |
| 4 | 删除作品后历史入口不错误显示正常作品 | 断言详情页「找不到这个作品」+ 发布详情页「作品已删除」 |
| 5 | 视频只被该作品引用 → 可安全清理 | 驱动真实 `deleteWorkAndReclaimVideo`（或从 main.js 抽取） |
| 6 | 视频被两个作品引用 → 删一个不删视频 | 同上（既有覆盖，保持 + 断言） |
| 7 | 视频被作品**和发布计划**共同引用 → 删作品不删视频 | **新增**（核心缺口） |
| 8 | 视频存在其它业务引用（pubs / active）→ 不删 | **新增** |
| 9 | 引用检查失败 → 视频保留 | 既有覆盖（`unconfirmed` 分支）+ 新增统一枚举失败分支 |
| 10 | 文件删除失败 → 系统正确记录与处理 | 既有覆盖（`video-delete-failed`），保持 |
| 11 | 删除操作重复执行不误删 | 既有覆盖（`unknown-work`），保持 + 断言文件未被二次删除 |
| 12 | 删除后看板刷新与重新打开页面结果一致 | 驱动 `renderDash()` 两次，断言两次结果相同 |

### 4.3 隔离要求（红线）

- **严禁**使用用户真实作品和真实视频做破坏性测试。
- 必须用 `os.tmpdir()` 下的**隔离目录**驱动真实生产模块（`store` / `deleteWorkAndReclaimVideo`）。
- 测试**不得触网**。
- 若测试需要驱动 `electron/main.js`（require 会拉起 electron），沿用既有做法：
  **从源码抽取被测函数 + 注入 stub 依赖**（既有 `tests/work-video-reclaim.test.js` 已是此模式）。
  ⚠️ 抽取时**必须**抽真实实现，不得写测试副本。

### 4.4 回归基线

- 执行 `cd ai-launch-master && npx vitest run` 全量。
- **基线（2026-12-18 M3 实测锁定）**：
  `Test Files 149（12 失败 / 137 通过）｜ Tests 3890（**66 失败** / 3820 通过 / 4 skipped）｜ Errors 1`
- **既有失败文件与条数（不得变化）**：
  `store.test.js` 23 ｜ `xiaohongshu-publisher.test.js` 18 ｜ `oauth-browser-launch.test.js` 7
  ｜ `store-patch.test.js` 7 ｜ `producthunt-publisher.test.js` 3 ｜ `work-detail-new-work-reset.test.js` 3
  ｜ `plan-scheduler-lifecycle.test.js` 1 ｜ `plan-simulation-safety.test.js` 1
  ｜ `voice-engine-pages.test.js` 1 ｜ `works-multi-storage.test.js` 1 ｜ `youtube-final-video-publish.test.js` 1
- **本次新增失败必须为 0**。
- ⚠️ 若发现既有失败条数变化，**立即报告**，不要自行调整既有断言。

---

## 5. M4 汇报要求（要实测数字）

1. **修改文件清单**（逐文件 + 一句话）
2. **根因说明**：删除后看板为何保留数据（引用具体行号）
3. **看板各项统计的真实数据源 + 口径表**（含"删除作品后是否变化"）
4. **物理删除 vs 软删除的结论与理由**
5. **「已删除」标记的实现位置**（行号）+ 三类入口的展示效果
6. **视频引用判定表**：实现后的完整判定逻辑 + 每条对应的 `reason` 值
7. **`sourcesComplete` 为何不作为保留条件**的说明（这是本次最易做错的点）
8. **测试实测数字**：总数 / 通过 / 失败 / 既有失败基线 / **本次新增失败（必须 0）**
9. **`git status --short`**（只报告，不提交）
10. **遗留问题与已知限制**（如实列出）
11. 明确声明：未改白名单外文件、未删历史数据/报告、未执行 git commit/push/reset

---

## 6. 硬性边界

- **不执行** `git commit` / `push` / `reset` / `checkout --` / 工作区清理。
- **不删除**任何历史数据、历史报告、历史代码。
- **不修改**白名单外文件（尤其 `electron/store.js`）。
- **不重构**无关模块。
- **不采信自报**：M3 将独立复核代码与测试数字。
- 完成后**立即停止并汇报**，不自动接续其它任务。

---

## 7. M3 验收要点（自查用）

- [ ] 删除成功后**确实调用**了 `renderDash()`
- [ ] 「首发作品」数随删除减少；「总发布次数 / 各渠道 / 最近发布」**按业务口径保持不变**并有注释说明
- [ ] 发布详情页 + 看板记录表能区分「作品已删除」与「未关联作品」
- [ ] 作品详情页对已删作品仍显示明确空状态（既有行为，**加测试锁定**）
- [ ] 删除链路的引用检查**新增**覆盖 plan / pubs / active 三类来源
- [ ] 引用检查失败 ⇒ 一律保留文件
- [ ] 文件删除仍走 `_safeUnlinkManagedArchive`（路径 + 身份校验未被绕过）
- [ ] `sourcesComplete` **未**被误用作保留条件（否则视频永远删不掉）
- [ ] 重复删除不二次误删
- [ ] 全量 vitest **0 新增失败**
- [ ] 测试隔离、**不触网**、**不动用户真实数据**
