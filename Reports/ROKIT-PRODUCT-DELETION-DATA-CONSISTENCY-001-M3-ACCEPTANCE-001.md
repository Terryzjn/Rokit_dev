# ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001 · M3 最终验收报告

> 验收方：M3 协调员
> 实施方：M4 程序员
> 验收日期：2026-12-18
> 结论：✅ **通过**（无白名单偏差，0 新增失败）

---

## 1. 原来删除作品后，为什么数据看板仍然保留数据

**根因（M3 实测定位，非推断）**

| # | 位置 | 问题 |
|---|---|---|
| A | `index.html:24752-24753`（改造前） | 删除成功回调只调用 `renderWorks()` + `go('flow'/'works')`，**从不调用 `renderDash()`** |
| B | `renderer-utils/dashboard-view.js:662` | 看板「首发作品」= `state.works.filter(w => !w.isSample)`，**直接读 `state.works`** |
| C | `index.html:20112,20144-20145,20178,20187,21360` | `state.kpis` 是**渲染期内存缓存快照**，删除作品后不更新 |

**因果链**：
`store.deleteWork()` 真实删除作品行 ✅ → 渲染层 `state.works` 移除该作品 ✅ → **但看板从未被重新渲染**
⇒ 切到看板时 `kpiWorks` DOM 仍是删除前的值，`state.kpis.works` 快照也是旧值。

**重要核查结论（任务书 §二.5「是否存在缓存、汇总表、冗余统计字段」）**：
- `state.kpis` 只是**内存缓存快照**，**不是**持久化汇总表。
- 底层**不存在**需要同步的冗余统计副本 —— 看板所有指标都从 `state.works` / `state.pubLog` **实时计算**。
- ⇒ **本次修复不是"改数字"，而是补上缺失的重算触发点**（数据层本已一致）。

---

## 2. 数据看板各项统计的真实数据来源

| 看板指标 | 真实数据源 | 计算位置 | 口径 | 删除作品后 |
|---|---|---|---|---|
| 总发布次数 `kpiPub` | `state.pubLog`（← DB `pubs` 表 + 本次运行实时记录） | `dashboard-view.js:666,672` | 真实发布成功（ok / manual），失败不计 | **不变** |
| 各渠道发布次数 | 同上，按 `platform_id` 分组 | `dashboard-view.js:727-739` | 同上 | **不变** |
| 首发作品数 `kpiWorks` | `state.works.filter(w => !w.isSample)` | `dashboard-view.js:662,682` | 非示例作品数 | **减 1** ✅ |
| 作品趋势 sparkline | `bucketWorksByDay(realWorks, ...)` | `dashboard-view.js:703` | 按 `created_at` 聚合现存作品 | **随作品减少** ✅ |
| 最近发布 `kpiLastPub` | `filteredSuccess` 末条 | `dashboard-view.js:689-693` | 时间正序最后一条成功发布 | **不变** |
| 启用渠道数 | `state.channels` 的 `enabled` | `dashboard-view.js:663-669` | channels 表 | **不变** |

### ★ 为何「总发布次数 / 各渠道 / 最近发布」在删除作品后**不变**（重要裁定）

发布记录（`pubs`）**不随作品级联删除** —— 既有裁定 U-A / U-1 / Q1（`electron/store.js:1577-1586` 明确注释）：
> 「删除作品**不得**物理删除历史发布记录：发布历史独立于作品生命周期。」

因此**发布次数与最近发布保持不变是正确行为，不是 bug**：
发布记录是**已经发生的发布事实**，删除作品不撤销已发布的事实。
**只有「首发作品数」与「作品趋势」应随作品删除而减少。**

此口径已写入代码注释（`index.html:24763-24765`）与本报告，防止后人误判为回归。

---

## 3. 修改后的数据联动机制

```
用户删除作品
  └─ api.deleteWithVideo(id)  →  main.js deleteWorkAndReclaimVideo()
       ├─ 引用检查（mapping + plan/pubs/active）    ← 在数据删除之前
       ├─ store.deleteWork(id)                      ← 真实删除作品行 / 计划 / 自身映射
       └─ 无其它引用 → _safeUnlinkManagedArchive()  ← 路径校验 + 身份校验后删文件
  └─ 渲染层回调：
       ├─ state.works 移除该作品
       ├─ renderWorks()
       ├─ renderDash()   ★ 新增：立即重算看板（不依赖当前路由）
       └─ go('flow' | 'works')
```

**`renderDash()` 放在删除之后**（`index.html:24766`）：此时 `state.works` 已移除作品 ⇒ 读到的是删除后的真实值。
**幂等性**：看板页用 `display:none` 切换而非移除 DOM（`index.html:5644`）⇒ `renderDash()` 在隐藏状态下也能正确写入 DOM 数字；
用户切到看板时 `index.html:5663` 会再算一次 ⇒ **刷新与重新打开结果一致**（任务书 §六.12）。

---

## 4. 采用物理删除还是软删除

**采用物理删除**（维持现状），**不引入软删除**。

**理由**
1. 既有架构已是物理删除（`store.js:1588` `DELETE FROM works WHERE id = ?`），且既有裁定 U-A 已把
   「作品删除」与「发布历史保留」分离成清晰语义 —— **语义已足够明确**，不需要改数据模型。
2. 引入软删除需：works 表加 `deleted_at` 列 + **所有** `listWorks` / `findWork` 消费点过滤 +
   唯一约束处理 + 恢复入口 UI。改动面大、回归风险高，**与「最小必要改动、不重构无关模块」冲突**。
3. 任务书 §三已允许「保留历史引用时详情页必须明确显示已删除状态」——
   本方案保留的**历史引用是发布记录**（pubs.work_id 指向已删作品），
   因此按 §三要求在展示层明确标注「作品已删除」（见 §5）。

**发布记录处置**：**保留不删**（既有裁定 U-A / Q1）。删除作品**不得**物理删除历史发布记录：
发布历史独立于作品生命周期，其中可能包含独立的发布历史与审计价值。

---

## 5. 作品详情页如何处理已删除状态

### 现状复核（M3 实测）

| 入口 | 改造前 | 改造后 |
|---|---|---|
| 作品详情页 `index.html:22928-22961` | ✅ 已正确：「找不到这个作品」空状态 + 隐藏「再次发布」+ 清空「下一步」+ 释放播放器 | **未改动**（已补测试锁定） |
| 发布详情页「关联作品」 `index.html:21897-21907` | ⚠️ 只显示「未关联作品」，**无法区分**「本来未关联」与「关联作品已删除」 | ✅ **新增** `else if(r.work_id)` ⇒「作品已删除」 |
| 看板发布记录表「作品标题」 `dashboard-view.js:821-823,839` | ⚠️ 同上，无区分 | ✅ **新增** `deletedMark` ⇒「（作品已删除）」 |

**关键安全点**：
- 已删除作品**不渲染任何可点击的详情链接**（`index.html:21904` 用 `<span>` 而非 `<a>`；`dashboard-view.js:822` 同理）
  ⇒ 点击不会进入空的详情页，**不得把已删作品当作有效作品**。
- **未新增 `work_deleted` 列**（既有裁定 Q1 明确禁止加该标记），只用「记录有 work_id 但作品不存在」这一事实推导。
- **未改数据模型**，纯展示层判定。

---

## 6. 视频文件的引用关系和删除判断机制

### 四类引用来源（`electron/store.js:203-208` 权威定义）

| 来源 | 含义 | 改造前删除链路是否检查 |
|---|---|---|
| `mapping` | 作品最新成品映射（`settings_kv` / `finalVideo:<workId>`） | ✅ 是 |
| `plan` | 计划阶段引用（`plan_stages.copy[平台].videoPath` + `plan_tasks`） | ❌ **否（核心缺口）** |
| `pubs` | 历史发布记录（`pubs.video_path`） | ❌ **否（核心缺口）** |
| `active` | 活动资产（`video-source` 内部资产登记） | ❌ **否（核心缺口）** |

### ★ 核心缺口与修复

**改造前**：`main.js` 删除链路只调用 `_collectVideoMappingOwners()`（`main.js:2860`），该函数**只枚举 `mapping` 一类来源**
⇒ **计划 / 发布记录 / 活动资产仍在使用的视频可能被误删**。

**改造后**：新增 `_collectExtraAssetReferences()`（`main.js:3065`），调用**既有统一枚举入口**
`store.collectAssetReferences()`（`store.js:4228`）—— **不重复实现枚举逻辑**，
并通过 `_listInternalAssetsForRefCheck()`（`main.js:3061`，复用 `main.js:80` 的既有注入模式）覆盖 `active` 来源。

### 完整判定表（M3 独立实测验证）

| 条件 | 结果 | `reason` |
|---|---|---|
| 候选路径不在 `work-videos/` 内 | 不删 | `video-out-of-scope` |
| 读自身映射失败 | 不删 | `video-reference-unconfirmed` |
| `_collectVideoMappingOwners` 抛错 / `INVALID_MAPPING_ROWS` | 不删 | `video-reference-unconfirmed` |
| 其它**真实作品**的 mapping 引用 | 不删 | `still-shared` |
| 其它**草稿** mapping 引用 | 不删 | `draft-referenced` |
| **统一枚举 `unconfirmed===true` 或 `error` 非空** | 不删 | `video-reference-unconfirmed` |
| **`plan` 来源有未完成引用**（status ≠ done/cancelled） | 不删 | `plan-referenced` |
| **`pubs` 来源有引用** | 不删 | `pubs-referenced` |
| **`active` 来源有引用** | 不删 | `active-referenced` |
| 以上全无 | **删**（走 `_safeUnlinkManagedArchive`） | `video-reclaimed` |

### ★★ `sourcesComplete` 为何**不**作为保留条件（本次最易做错的点）

- `pubs.video_path` 列**当前不存在**（`store.js` 中 533 行的 `video_path TEXT PRIMARY KEY` 属于 `asset_locks` 表，**不是** pubs）
  ⇒ `available.pubs = false` ⇒ `sourcesComplete` **恒为 false**
- `active` 来源在本链路已接线，但 `pubs` 未落地 ⇒ `sourcesComplete` 仍为 false。
- **若把 `sourcesComplete === false` 当作保留条件 ⇒ 视频将永远不会被删除（功能倒退）。**
- ⇒ 正确判据是 **`unconfirmed` / `error`（= 查询失败才保留）+ plan/pubs/active 实际命中引用**。
- 这与 `assessFinalVideoCleanup()` 的用法**不同**：那里 `sourcesComplete` 是**自动清理链路**的硬闸门；
  本处是**显式用户删除**动作，语义不同。已在 `main.js:3270-3274` 写明，防止后人照搬。

### 安全红线遵守情况

| 红线 | 落实 |
|---|---|
| 不得因删除作品而删除其它作品/计划仍在使用的视频 | ✅ `still-shared` / `plan-referenced` / `pubs-referenced` / `active-referenced` 四类拦截 |
| 引用检查失败 / 查询失败 / 身份校验失败 ⇒ 一律保留 | ✅ `unconfirmed` / `error` 分支 fail-closed |
| 必须用项目现有安全删除机制 | ✅ 仍走 `_safeUnlinkManagedArchive`（`main.js:3310`），路径校验 + 身份校验**未被绕过** |
| 不得用"文件名相同"/"字段为空"/"references 为空"作唯一删除依据 | ✅ 判定依赖 `unconfirmed`/`error` + 实际命中引用，**不依赖** `references.length === 0` |
| 引用检查必须在 `deleteWork` 之前 | ✅ 实测顺序：mapping 检查(67) → plan/pubs/active 检查(86) → `store.deleteWork`(115) → `_safeUnlinkManagedArchive`(205) |

---

## 7. 哪些情况下会删除视频，哪些情况下必须保留

**会删除**（全部条件同时满足）：
1. 路径在 `work-videos/` 内（其它目录永远不删）
2. 自身映射读取成功
3. 无其它作品 / 草稿的 mapping 引用
4. `plan` 来源**无未完成**引用（done / cancelled 视为终态，不阻塞）
5. `pubs` 来源无引用
6. `active` 来源无引用
7. 统一枚举**无错误**且 `unconfirmed === false`
8. 作品数据删除成功
9. `_safeUnlinkManagedArchive` 的路径校验 + 身份校验通过

**必须保留**（任一命中即保留）：
- 其它作品或草稿仍引用（`still-shared` / `draft-referenced`）
- 计划阶段有未完成引用（`plan-referenced`）
- 历史发布记录引用（`pubs-referenced`）
- 活动资产引用（`active-referenced`）
- 任何引用枚举失败 / 结果不完整（`video-reference-unconfirmed`）
- 路径不在 `work-videos/` 内（`video-out-of-scope`）
- 文件删除失败（`video-delete-failed`，留下孤儿文件）

---

## 8. 修改文件、测试结果与回归情况

### 修改文件（白名单内 6 个）

| 文件 | 改动 |
|---|---|
| `index.html` | ① 删除成功后新增 `try{ renderDash(); }catch(_e){}`（**24766**）+ 口径注释（24758-24765）；② 发布详情页「作品已删除」分支（**21900-21904**） |
| `renderer-utils/dashboard-view.js` | 看板记录表「（作品已删除）」标记（`deletedMark` **818-823**，单元格 **839**），不渲染已删作品链接 |
| `electron/main.js` | 新增 `_listInternalAssetsForRefCheck()`（3061-3063）、`_collectExtraAssetReferences()`（3065-3098）；`deleteWorkAndReclaimVideo()` 新增 5b 段（3182-3216，**在 `store.deleteWork` 之前**）与 8c 段（3263-3308）；各返回分支只增不改地补 `videoKeptReason` / `extraRefs`；文件删除仍走 `_safeUnlinkManagedArchive`（3310） |
| `tests/work-video-reclaim.test.js` | 装置升级（绑定真实 `store.js` 枚举函数）+ 新增 D1–D10（31 → 41 条） |
| `tests/pubs-survive-work-delete.test.js` | 新增用例 9–12（8 → 12 条） |
| `tests/work-deletion-dashboard.test.js` | **新增** 12 条（A1–A6 目标一、B1–B6 目标二） |

### 测试结果（M3 独立实测，非采信自报）

| 指标 | 基线 | 改动后 | 差值 |
|---|---|---|---|
| Test Files | 149（12 失败 / 137 通过） | **150（12 失败 / 138 通过）** | +1 文件 |
| Tests | 3890（**66 失败** / 3820 通过 / 4 skip） | **3916（66 失败 / 3846 通过 / 4 skip）** | **+26 通过，+0 失败** |
| Errors | 1 | 1 | 0 |

**本次新增失败 = 0**。逐文件失败数与基线**完全一致**（store 23、xiaohongshu 18、oauth-browser 7、store-patch 7、producthunt 3、work-detail-new-work-reset 3、其余各 1）。

**定向测试**：82/82 全绿（`work-video-reclaim` 41 ｜ `pubs-survive-work-delete` 12 ｜ `work-deletion-dashboard` 12 ｜ `p02-delete-side-fail-open` 17）

**既有断言完整性**：对两个既有测试文件做 `git diff` 过滤，**没有任何 `it(...)` 或 `expect(...)` 被删除**（输出为空）⇒ 未删除/弱化既有断言。

### M3 独立验证脚本（`m3-verify-deletion.js`，驱动真实生产代码）

从 `main.js` / `store.js` **抽取真实实现**（非测试副本）执行，**22/22 全绿**：

| 用例 | 期望 | 实测 | 结果 |
|---|---|---|---|
| A 计划阶段 pending 引用 | 保留 | `plan-referenced` | ✅ |
| B 计划阶段 done 引用 | 删除 | `video-reclaimed` | ✅ |
| C 唯一 mapping 持有者 | 删除 | `video-reclaimed` | ✅ |
| D 枚举抛错 | 保留 | `video-reference-unconfirmed` | ✅ |
| E 重复删除 | 拒绝、不二次删文件 | `unknown-work` | ✅ |
| F `sourcesComplete=false` | **仍删除** | `video-reclaimed` | ✅ |
| G 两个作品共享 | 保留 | `still-shared` | ✅ |

隔离性：临时目录 `os.tmpdir()`，**不触网**，**不动用户真实数据**。

---

## 9. Git 状态

```
 M ai-launch-master/electron/main.js                    ← 本次
 M ai-launch-master/index.html                           ← 本次
 M ai-launch-master/renderer-utils/dashboard-view.js     ← 本次
 M ai-launch-master/tests/work-video-reclaim.test.js     ← 本次
 M ai-launch-master/tests/pubs-survive-work-delete.test.js ← 本次
?? ai-launch-master/tests/work-deletion-dashboard.test.js ← 本次新增
```
（其余 `M` 文件属**前序任务**未提交改动：`store.js`、`video-source.js`、`video-cache-cleanup.js`、
`recorder-controls.*`、`works-stats.js`、`works-stats.test.js`、`yt-views-display.test.js`、
`queue-card-display.test.js`、`main-work-uniqueness.test.js` 等。）

**白名单合规性（M3 用文件时间戳独立核实）**：
- 白名单外文件最后写入时间：`store.js` **12-16 15:34**、`video-source.js` **12-16 15:35**、
  `video-cache-cleanup.js` **12-16 10:35**、`main-work-uniqueness.test.js` **09:15**、
  `queue-card-display.test.js` **09:15** ⇒ **均早于本任务（09:35 起），未触碰** ✅
- 本次文件写入时间：`main.js` 09:35、`dashboard-view.js` 09:37、`work-video-reclaim.test.js` 09:37、
  `work-deletion-dashboard.test.js` 09:39、`pubs-survive-work-delete.test.js` 09:40、`index.html` 09:42

**HEAD 仍为 `30d67d0`，未执行 `git commit` / `push` / `reset` / `checkout --` / 工作区清理。**
未删除任何历史数据、历史报告、历史代码。

---

## 10. 遗留问题与已知限制（如实列出）

| # | 问题 | 影响 | 处置建议 |
|---|---|---|---|
| L-1 | `pubs.video_path` 列未落地 ⇒ 生产中 `pubs` 来源当前不会命中 | `pubs-referenced` 分支已实现并有测试覆盖，列落地后**自动生效** | 后续落列即可，无需改本链路 |
| L-2 | 新增检查带 `typeof _collectExtraAssetReferences === 'function'` 守卫 | 生产必然存在；仅兼容"按函数清单抽取源码"的测试装置。若将来该函数移出 `main.js`，新检查会**静默跳过** | 移动该函数时须同步移除守卫或更新测试抽取清单 |
| L-3 | `plan` 判定偏保守（status 空值 / `unknown` 也算未完成 ⇒ 保留） | 可能保留本可删除的视频 | 偏安全方向，可接受 |
| L-4 | 文件删除失败会留下**孤儿文件**（DB 已删、文件留） | 既有行为，任务书已裁定可接受（不恢复作品数据以免"作品复活"） | 既有视频清理模块可兜底 |
| L-5 | `videoKeptReason` / `extraRefs` 未接入渲染层 UI | 主进程已返回，但前端 toast 未区分"因计划引用而保留" | 任务书只要求主进程返回字段；如需更好提示可后续接入 |
| L-6 | 目标一/二为渲染层测试（真实 `dashboard-view.js` + 抽取的真实 `index.html` 函数 + stub DOM），非浏览器 E2E | 未在真实浏览器中点检 | 建议人工冒烟一次（见 §11） |
| L-7 | M4 过程中曾出现一次临时新增失败（67 条） | 因 `index.html` 注释里写了 `store.js` 字面量触发 `rail-platform-fix.test.js` 断言；仅改写注释措辞即回到 66，**代码逻辑零改动** | 已确认最终基线 66，无残留 |
| L-8 | 未做 Electron 真机点检 | 同 L-6 | 见 §11 |

---

## 11. 建议的人工冒烟（未做，非阻塞）

1. 删除一个作品 → 切到数据看板 → 「首发作品」数**立即减少**，「总发布次数 / 各渠道发布次数 / 最近发布」**保持不变**（发布历史独立）
2. 打开该作品的发布记录 → 发布详情页「关联作品」显示「**作品已删除**」；看板记录表标题显示「（作品已删除）」
3. 删除一个**仍被发布计划引用**成品视频的作品 → toast 提示「关联的视频已保留」，磁盘文件仍在

---

## 12. 验收结论

| 维度 | 结论 |
|---|---|
| 目标一 · 看板联动 | ✅ 根因已修（`renderDash()` 补位），口径正确且有注释 |
| 目标一 · 底层一致性 | ✅ 无冗余统计副本；作品行真实删除；非"只改前端数字" |
| 目标二 · 删除状态 | ✅ 「作品已删除」与「未关联作品」已区分；不渲染已删作品链接 |
| 目标三 · 引用检查 | ✅ 补齐 plan/pubs/active 三类来源（**核心缺口已闭合**） |
| 目标三 · 安全红线 | ✅ fail-closed 全部落实；`_safeUnlinkManagedArchive` 未被绕过 |
| 顺序一致性 | ✅ 引用检查 → 数据删除 → 文件删除 |
| 幂等性 | ✅ 重复删除返回 `unknown-work`，不二次删文件 |
| 回归 | ✅ **66 = 66，0 新增失败** |
| 白名单 | ✅ 零偏差（时间戳独立核实） |
| Git | ✅ 仅报告，未提交 |

**总评：✅ 验收通过，任务交付。** 遗留 L-1（`pubs.video_path` 落列）、L-6/L-8（真机冒烟）为后续事项。

---

## 13. 相关文件

- 任务书：`Reports/ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001-TASKBOOK-001.md`
- M4 实施报告：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-product-deletion-data-consistency--ARC-COLLAB-20261218-0002.md`（`archive_id: ARC-COLLAB-20261218-0002`）
- M3 复核脚本（临时）：`C:\Users\Administrator\AppData\Local\Temp\opencode\m3-verify-deletion.js`
- M3 基线快照（临时）：`C:\Users\Administrator\AppData\Local\Temp\opencode\rokit-after.json`（前序任务基线，本任务基线同上）
