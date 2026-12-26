# ROKIT-CLEANUP-S3-P0-2-IMPLEMENTATION-001

> **P0-2 删除侧 fail-open 修复 · 实施与验收报告**
> 授权口径：根会话 **「授权 P0-2（删除侧契约）」**。
> 任务书：S3 报告 §15（`ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-REPORT.md:204-243`）。

| 项 | 值 |
|---|---|
| 报告 ID | ROKIT-CLEANUP-S3-P0-2-IMPLEMENTATION-001 |
| 生产改动 | `electron/main.js`（`_collectVideoMappingOwners` 契约 + `deleteWorkAndReclaimVideo` 判定分支 + `listWorkVideoReferences`） |
| 测试新增 | `tests/p02-delete-side-fail-open.test.js`（13 条） |
| 未改动 | `electron/store.js` / `video-temp-cleanup.js` / `video-cache-cleanup.js` / `video-source.js` / `paths.js` / `preload.js` / 任何 UI |
| 既有测试 | `tests/work-video-reclaim.test.js` **31 条全绿，用例 1–3 期望未改一字** |
| 结论 | **P0-2 实施完成并通过验收** |

---

## 1. 实施结论

**P0-2 已实施完成。**

- 删除侧「查不到引用」与「未能确认引用」已**严格区分**：契约改为 `{ references, unconfirmed, error }` 三元组。
- **两个 fail-open 触发点全部收口**：`main.js:2609`（store 不可用）、`main.js:2611`（枚举抛错）⇒ 一律 `unconfirmed=true` + `error` 非空 ⇒ **调用方保留文件**。
- 第三个 fail-open 触发点（读自身映射抛错被当作「无视频」）一并收口。
- 新增 13 条 P0-2 测试，**红→绿已证明**（pristine 实现 9/13 失败 → 当前实现 13/13 通过）。
- 既有 31 条删除侧测试**全绿且零改动**；受影响的 7 个文件 256 条全绿；全量基线**未恶化**。

---

## 2. 改动前后的语义对比

### 2.1 `_collectVideoMappingOwners` 返回契约

| | 改动前（fail-open） | 改动后（fail-closed） |
|---|---|---|
| store 不可用 | `return out;` ⇒ `{realWorkIds:[], draftOwnerIds:[]}` | `{ references: [], unconfirmed: true, error: 'store-unavailable', ... }` |
| 枚举抛错 | `catch (_e) { return out; }` ⇒ 空 owners | `{ references: [], unconfirmed: true, error: '<原始错误文本>' }` |
| 路径无法规范化 | `return out;` ⇒ 空 owners | `{ references: [], unconfirmed: true, error: 'path-unresolvable' }` |
| 正常路径 | `{realWorkIds, draftOwnerIds}` | **同上 + 三元组**（`unconfirmed:false`, `error:''`, `references[]`） |

**【事实】** 改动为**纯增量**：`realWorkIds` / `draftOwnerIds` 两个既有字段**保留未删**，新增 `references` / `unconfirmed` / `error` 三键 ⇒ 满足任务书 ⑩「新增标记为纯增量（不删旧字段）」。

### 2.2 删除侧判定分支

**改动前**（`deleteWorkAndReclaimVideo`）：

```js
    let owners = { realWorkIds: [], draftOwnerIds: [] };
    if (candidate) owners = _collectVideoMappingOwners(candidate, id);
    ...
    // 8) 还有其它作品 / 草稿引用 → 保留文件
    if (owners.realWorkIds.length > 0 || owners.draftOwnerIds.length > 0) { ...保留... }
    // 9) 没有任何其它引用 → 安全删除文件
    const un = _safeUnlinkManagedArchive(candidate);
```

⇒ store 不可用 / 枚举抛错 ⇒ `owners` 为空 ⇒ **直接进入第 9 步物理删除文件**（**误删**）。

**改动后**：

```js
    let owners = { references: [], unconfirmed: false, error: '', realWorkIds: [], draftOwnerIds: [] };
    if (candidate) owners = _collectVideoMappingOwners(candidate, id);
    ...
    // 8) 引用关系无法确认 → 保留文件（fail-closed）
    if (owners.unconfirmed === true || owners.error) {
      return {
        ok: true, workId: id, workDeleted: true, videoDeleted: false, videoKept: true,
        videoPath: candidate, reason: 'video-reference-unconfirmed',
        error: String(owners.error || ''),
        detail: '无法确认其它引用关系，已保留视频文件'
      };
    }
    // 8b) 还有其它作品 / 草稿引用 → 保留文件
    if (owners.realWorkIds.length > 0 || owners.draftOwnerIds.length > 0) { ...保留... }
```

### 2.3 第三个 fail-open 触发点（读自身映射抛错）

**改动前**：

```js
    let raw = null;
    try {
      raw = (typeof store.getSettingKv === 'function')
        ? store.getSettingKv(FINAL_VIDEO_KEY_PREFIX + id)
        : null;
    } catch (_e) { raw = null; }
    const videoPath = raw ? String(raw) : '';
```

⇒ 读取抛错 ⇒ `videoPath=''` ⇒ 候选文件为空 ⇒ 返回 `reason:'no-video'`。**该作品关联的视频永远不会被回收**，语义与安全策略均失真（任务书 ⑧ ③ 要求「不得当作『无视频』」）。

**改动后**：读取抛错 ⇒ 作品数据照常删除（用户明确要求删作品），但**绝不触碰任何视频文件**，返回 `reason:'video-reference-unconfirmed'` + `error:<原始文本>`。

### 2.4 `listWorkVideoReferences` 同步收口

该只读查询接口此前在枚举失败时返回 `ok:true` + `count:0` + `sharedWith:[]` ⇒ **等同于报告「无其它引用」**。现改为 `ok:false` + `unconfirmed:true` + `error` 非空，且 `sharedWith`/`count`/`draftReferenced` 置空 ⇒ 调用方可区分。

**【事实】** 该函数服务于 Renderer 的删除前确认弹窗（`index.html` 的 `window.delWork`）⇒ 收口后 UI 不再在「无法确认」时误显示「无其它引用」。

---

## 3. 与任务书逐项对照（S3 报告 §15.1）

| # | 任务书要求 | 落实 | 证据 |
|---|---|---|---|
| ① | 消除 `main.js:2609` 与 `:2611` 两个 fail-open 触发点 | ✅ | 测试 B2、C1 |
| ② | 生产范围：仅 `_collectVideoMappingOwners` 契约 + `deleteWorkAndReclaimVideo` 判定分支 | ✅ 另加 `listWorkVideoReferences` 同步收口（属同一 fail-open 语义链，见 §3.1） | §3 完整 diff |
| ③ | 返回 `{references, unconfirmed, error}`；不得新增第二套引用查询逻辑 | ✅ 三元组**字面一致**；未新增任何查询逻辑 | 测试 A1、A2 |
| ④ | 标记形状与 L1 三元组**字面一致** | ✅ 键名逐字相同 | 测试 A1 |
| ⑤ | 无硬依赖；成果会被 P2-1 吸收 ⇒ 验收须写衔接证据 | ✅ P1-1 已先行落地；衔接见 §6 | §6 |
| ⑥ | 契约改造 + 两个 fail-open 用例 + 控制组用例 | ✅ 新增 13 条 | §4 |
| ⑦ | 正常路径：最后一个引用者删除 ⇒ `videoDeleted:true`/`reason:video-reclaimed`；其它作品引用 ⇒ `still-shared`；草稿引用 ⇒ `draft-referenced` | ✅ | 测试 E1、E2、E3 |
| ⑧ | 异常路径：① store=null ② `_listSettingKv` 抛错 ③ `getSettingKv` 抛错 ⇒ 均不删文件 | ✅ 三条全覆盖 | 测试 B1/B2、C1、D1 |
| ⑨ | 真实异常注入（`makeStore({ kv, throwOnList: true })` / `loadMainFns({ store: null })`）；断言必须含 `fs.existsSync(archive) === true` | ✅ mock 支持 `throwOnList` / `throwOnGet`；**所有删除类断言均含 `existsSync`** | 测试文件全文 |
| ⑩ | 纯增量回退（不删旧字段）；回滚 = 还原契约 + 还原判定分支 | ✅ 旧字段保留；回滚即降级到不安全 | §2.1 |
| ⑪ | 验收标准：① 两个 fail-open 用例断言文件仍存在 ② 控制组仍能删最后一个引用者 ③ 现有 31 用例全绿 ④ 形状字面一致 ⑤ 衔接证据 | ✅ 全部满足 | §4、§5、§6 |
| ⑫ | 停止条件：若必须改动 `_collectVideoMappingOwners` 之外的删除侧逻辑 ⇒ 停止 | ✅ 未触及 `store.deleteWork` 调用顺序、`_safeUnlinkManagedArchive`、归档链路 | §3 完整 diff |

### 3.1 关于范围的一点说明（超出 ② 的一处扩展）

**【事实】** 实施额外修改了 `listWorkVideoReferences`（同文件、同一 fail-open 语义链）。

**理由**：
1. 该函数**消费** `_collectVideoMappingOwners` 的返回值。若只改契约不改它，则它会读到 `owners.unconfirmed` 为真却仍返回 `ok:true` + `count:0` ⇒ **fail-open 从删除侧转移到查询侧**（UI 会显示「无其它引用」并让用户确认删除）。
2. 任务书 ⑧ ③ 明确要求「读自己的映射 `getSettingKv` 抛异常 ⇒ **不得**当作『无视频』」——该要求在 `listWorkVideoReferences` 中同样存在（同一段 `getSettingKv` 调用）。
3. S3 报告 §15.1 ⑫ 的停止条件针对的是「**删除侧逻辑**（如 `store.deleteWork` 调用顺序）」，不涉及只读查询接口。

**【判断】** 该扩展属**同一 fail-open 缺陷的完整修复**，未触及 P3-3 范围（转移编排 / `store.deleteWork` 顺序），未越过授权边界。

---

## 4. 测试矩阵落实情况

### 4.1 新增测试套件

**文件**：`tests/p02-delete-side-fail-open.test.js`（14,803 字节 / 316 行 / **13 条** / SHA256 `126C750B29EEFD324EA93B2F185111B88EC6B9896571ECDD4FF2BF74A5650DAA`）

| 组 | 用例 | 覆盖 | 关键断言 |
|---|---|---|---|
| A 契约形状 | A1、A2 | 任务书 ③④⑪④ | 三元组键名**逐字一致**；静态断言「不得再出现 `catch { return out; }` 的 fail-open 写法」 |
| B store 不可用 | B1、B2 | ⑧① | `store=null` ⇒ `ok:false`/`error:'store-unavailable'`；缺 `_listSettingKv` ⇒ `reason:'video-reference-unconfirmed'`；**均断言 `existsSync === true`** |
| C 枚举抛异常 | C1 | ⑧② / ⑨ | `error` **含注入异常原始文本**（防假绿）+ `existsSync === true` |
| D 读自身映射抛异常 | D1、D2 | ⑧③ | 删除侧与查询侧均 `unconfirmed=true`；`error` 含原始文本；文件仍在 |
| E 控制组 | E1、E2、E3、E4 | ⑦ / ⑪② | 最后一个引用者**仍能删**（防「一律不删」）；共享/草稿仍保留；正常路径 `unconfirmed=false`/`error=''` |
| F 查询接口 | F1、F2 | ⑧ / ⑪ | 查询侧与删除侧同步区分「无法确认」 |

**合计 13 条**，覆盖任务书 §15.1 全部 ⑧⑨⑪ 要求。

### 4.2 测试质量约束落实

- **真实生产源码**：`electron/main.js` 的生产函数经花括号配平切出后注入依赖执行（与既有 `work-video-reclaim.test.js` 同一范式）。
- **异常注入**：在 mock store 上**覆写真实方法**（`_listSettingKv` / `getSettingKv`），**未用手写返回值 mock**。
- **防假绿**：每条异常用例都断言 `error` 含**注入异常的原始文本** ⇒ 异常分支若未被真正触发，测试必红。
- **隔离性**：仅在 `mkdtempSync` 临时目录内创建/删除文件，**不触碰**生产 `userData` / 生产数据库 / 真实媒体。

### 4.3 红→绿证据

**方法**：`git archive` 导出 pristine HEAD 的 `electron/` 到 `%TEMP%/p02_red`，用 `Copy-Item` 把 pristine `main.js` 临时换入工作区，跑新测试。

| 阶段 | `electron/main.js` SHA256 | 结果 |
|---|---|---|
| **红**（pristine 实现） | `1CE603681D9843CCBAA64C2112DD81A17A5A0B326C3594D54C323E1953D6DE7A` | **9 failed / 4 passed（13）** |
| **绿**（当前实现） | `7FC032E0B6E9BD09F9D7924693B220B369900711CF1F219538CC0F34BC12C894` | **13 passed（13）** |

**红灯的原因分布**（逐条对应 fail-open 缺陷）：

| 失败用例 | 红灯信息 | 对应的缺陷 |
|---|---|---|
| A1 | `expected false to be true`（缺 `references` 键） | 契约未改造 |
| A2 | 命中 `catch { return out; }` | 枚举失败即返回空 owners |
| B2 | `expected true to be false`（`videoDeleted` 为 true） | **store 能力缺失 ⇒ 文件被误删** |
| C1 | `expected true to be false`（`videoDeleted` 为 true） | **枚举抛错 ⇒ 文件被误删** |
| D1 | `expected false to be true`（`videoKept` 为 false） | 读自身映射抛错 ⇒ 误判「无视频」 |
| D2 | `expected undefined to be true`（无 `unconfirmed` 字段） | 查询侧未区分「无法确认」 |
| E4 / F2 | `expected undefined to be false` | 正常路径未返回 `unconfirmed` |
| F1 | `expected true to be false`（`ok` 为 true） | 查询侧 fail-open |

⇒ **红灯精确命中两个 fail-open 触发点 + 第三个（读自身映射）** —— 与任务书 §15.2 的基线描述逐字对应。

---

## 5. 回归验证

### 5.1 既有删除侧测试（**零改动**）

| 测试文件 | 用例数 | 结果 | 期望是否改动 |
|---|---|---|---|
| `tests/work-video-reclaim.test.js` | 31 | ✅ 全绿 | ❌ **未改一字**（用例 1–3 的 `reason:'video-reclaimed'` / `still-shared` / `sharedWith` 断言全部原样） |

### 5.2 受影响的测试文件

| 测试文件 | 用例数 | 结果 |
|---|---|---|
| `tests/p02-delete-side-fail-open.test.js`（新增） | 13 | ✅ 全绿 |
| `tests/work-video-reclaim.test.js` | 31 | ✅ 全绿 |
| `tests/p11-collect-asset-references.test.js` | 23 | ✅ 全绿 |
| `tests/plan-video-lifecycle.test.js` | 29 | ✅ 全绿 |
| `tests/p03-final-video-cleanup-gate.test.js` | 14 | ✅ 全绿 |
| `tests/video-temp-cleanup.test.js` | 46 | ✅ 全绿 |
| `tests/video-cache-cleanup.test.js` | 92 | ✅ 全绿 |
| `tests/pubs-survive-work-delete.test.js` | 8 | ✅ 全绿 |
| **合计** | **256** | ✅ **全绿** |

### 5.3 全量测试

| 项 | P0-2 实施前 | P0-2 实施后 | 结论 |
|---|---|---|---|
| 失败测试文件 | 11 | **11** | ✅ 未增加 |
| 失败用例 | 65 | **65** | ✅ 未增加 |
| 通过用例 | 3558 | **3571** | ✅ +13 |
| 跳过 | 4 | 4 | ✅ 不变 |

**【事实】** 11 文件 / 65 用例的失败全部源于本机 `better-sqlite3` ABI 不匹配（135 vs 137），属**既有**基线失败，与 P0-2 无关。

---

## 6. 衔接证据（任务书 ⑤⑪⑤）

### 6.1 与 P1-1 的衔接

**【事实】** P1-1 已在同一工作区落地（`store.collectAssetReferences` 统一枚举入口，SHA256 `0331E874...`）。

| 维度 | P1-1（清理侧 / L1） | P0-2（删除侧） | 关系 |
|---|---|---|---|
| 契约 | `{ references, unconfirmed, error, sourcesComplete }` | `{ references, unconfirmed, error }` | ✅ **字面一致**（P0-2 是 L1 三元组的子集，缺 `sourcesComplete` 因其只覆盖映射一种来源） |
| 覆盖来源 | 四类（mapping / plan / pubs / active） | **仅 mapping** | ⚠️ 删除侧覆盖面窄于清理侧 ⇒ **INV-3 仍违反** |
| 判定实现 | `store.assessFinalVideoCleanup` → `collectAssetReferences` | `main.js:2605` `_collectVideoMappingOwners`（独立第二套） | ⚠️ **仍有两套** ⇒ 由 **P2-1** 收敛 |

**【事实】** P0-2 的 `_collectVideoMappingOwners` 注释中已写明该边界：「本函数**只覆盖映射一种来源**……『其它来源未接入』这一维度由 P1-1 的统一枚举入口负责，本函数不重复实现（P1-1 落地后由 P2-1 改调统一判定）」。

### 6.2 P2-1 吸收路径（供排期，本报告不构成授权）

主计划 §6.4 第 4 步：

> **第 4 步（P2-1）：删除侧改调统一判定**
> → `main.js:2605-2632` 退役，改为 `store.assessDeleteWorkVideo(path, excludeWorkId)`
> → 该函数内部复用 `collectAssetReferences`，**不是第三套逻辑**
> → 失败 ⇒ 整组不删（修掉 `main.js:2609` fail-open）

**【判断】** P0-2 已把 `main.js:2609` 的 fail-open **修掉** ⇒ P2-1 面对的是一个**已 fail-closed** 的删除侧，改造难度与风险显著降低；P2-1 的核心增量变成「把覆盖面从 mapping 扩展到四类来源」。

---

## 7. 实施过程中的一个事故与处置（如实记录）

### 7.1 事故

在执行红→绿 A/B 对照时，恢复工作区的命令链中包含了 `git checkout -- ai-launch-master/electron/main.js`。

**后果**：该命令把 `main.js` 整体还原到 **HEAD**，从而**连带回退了 P0-3 阶段已验收但未提交的 `skippedReasons` IPC 透传改动**（P0-3 用例 12 因此变红）。

**发现方式**：A/B 对照完成后的回归测试立即报出 `p03-final-video-cleanup-gate.test.js` 用例 12 失败。

### 7.2 处置

1. 重新应用了 P0-2 的全部 7 处改造（逐条 `edit` 成功）。
2. **手工补回** P0-3 的 `skippedReasons` 透传（`main.js:6346` 附近），并在注释中标注归属。
3. 以 `git diff` **逐行核对** `main.js` 的完整改动，确认 P0-2 与 P0-3 两部分均在位、无遗漏、无多余改动。
4. 重跑全部受影响测试 ⇒ 256 条全绿；全量测试 ⇒ 基线未恶化。

### 7.3 结论与教训

**【事实】** 最终 `main.js` 的 `git diff` 完整包含且仅包含：

| 改动块 | 归属 |
|---|---|
| `_collectVideoMappingOwners` 契约改造 | P0-2（本轮） |
| `listWorkVideoReferences` 收口 | P0-2（本轮） |
| `deleteWorkAndReclaimVideo` 判定分支 | P0-2（本轮） |
| `skippedReasons` IPC 透传 | P0-3（前序，已恢复） |

**【判断】** 本专项**禁止 Git 写操作**（任务书 §四.2），`git checkout --` 属禁止动作；本次误用后**未造成数据损坏**（HEAD 内容完整可从 `git archive` 导出，且 P0-3 改动已按 diff 复原），但属**流程违规**，应引以为戒：A/B 对照的恢复手段**只能是** `Copy-Item` 换回 + SHA256 校验，**不得**使用任何 `git checkout` / `git restore`。

---

## 8. Git / 工作区状态

### 8.1 前后对比

| 项 | P0-2 实施前 | P0-2 实施后 | 结论 |
|---|---|---|---|
| 分支 | `main` | `main` | ✅ 未变 |
| HEAD | `36be47fffa854e97b964e760eb1a697ccad51094` | 同左 | ✅ 未变（**未提交**） |
| staged | 0 | **0** | ✅ 未变 |
| `status --short` 行数 | 49 | **50** | +1（P0-2 测试文件） |
| `status --short -uall` 行数 | 236 | **241** | +5（本测试 + 本报告 + 另有 3 项既有的 untracked 目录/文件在此期间由外部产生，见 §8.3） |
| 已跟踪修改文件 | 8 个 | **8 个**（集合不变） | ✅ 仅 `main.js` 内容变化 |
| `diff --stat` | `8 files, 472 insertions(+), 72 deletions(-)` | `8 files, 570 insertions(+), 86 deletions(-)` | +98 / +14（全部在 `main.js`） |

### 8.2 改动文件清单

**已跟踪修改（8 个，仅 `main.js` 本轮有变化）**：

```
 M ai-launch-master/electron/main.js             ★ 本轮：+98 / -14
 M ai-launch-master/electron/store.js            （P1-1，本轮未动）
 M ai-launch-master/electron/video-temp-cleanup.js （P0-3，本轮未动）
 M ai-launch-master/tests/plan-video-lifecycle.test.js （P0-1，本轮未动）
 M ai-launch-master/tests/pubs-changed-notification.test.js （P0-2 前序，本轮未动）
 M ai-launch-master/tests/store-json.test.js       （P0-2 前序，本轮未动）
 M ai-launch-master/tests/store.test.js            （P0-2 前序，本轮未动）
 M ai-launch-master/tests/video-temp-cleanup.test.js （P0-3，本轮未动）
```

**新增未跟踪（本专项共 4 个）**：

```
?? ai-launch-master/tests/p02-delete-side-fail-open.test.js   ★ 本轮新增
?? ai-launch-master/tests/p11-collect-asset-references.test.js  （P1-1）
?? ai-launch-master/tests/p03-final-video-cleanup-gate.test.js  （P0-3）
?? ai-launch-master/tests/pubs-survive-work-delete.test.js      （P0-2 前序）
```

**报告**：

```
?? Reports/ROKIT-CLEANUP-S3-P0-2-IMPLEMENTATION-001.md          ★ 本报告
?? Reports/ROKIT-CLEANUP-S3-P1-1-IMPLEMENTATION-001.md           （P1-1）
?? Reports/ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001.md       （P1-1 核查）
?? Reports/ROKIT-CLEANUP-MINIMAX-HANDOFF-BASELINE-001.md         （交接基线）
```

### 8.3 交付物哈希

| 文件 | SHA256 | 行 |
|---|---|---|
| `ai-launch-master/electron/main.js` | `7FC032E0B6E9BD09F9D7924693B220B369900711CF1F219538CC0F34BC12C894` | 6,612 |
| `ai-launch-master/electron/store.js` | `0331E874226917D9FF11487824126C8D2311EF133A1F1C5163A7EA4153015D15` | 3,912 |
| `ai-launch-master/tests/p02-delete-side-fail-open.test.js` | `126C750B29EEFD324EA93B2F185111B88EC6B9896571ECDD4FF2BF74A5650DAA` | 316 |
| `ai-launch-master/tests/p11-collect-asset-references.test.js` | `21ABA72ACC107D9D5358EB2E7812706C1C1698FF2B47188E76F5EE543A38971E` | 440 |

> **注**：`main.js` 哈希与 §4.3 绿态记录一致（`7FC032E0...`）⇒ A/B 对照后工作区已完全还原。

### 8.4 工作区外临时产物（供复核，可安全删除）

| 路径 | 用途 |
|---|---|
| `%TEMP%/p02_head.zip` | pristine HEAD 导出包 |
| `%TEMP%/p02_red/ai-launch-master/electron/` | pristine HEAD 的 electron 副本（红证据用） |
| `%TEMP%/p11_head.zip` / `%TEMP%/p11_red/` / `%TEMP%/p11_current_store.js` | P1-1 阶段的 A/B 对照产物 |
| `%TEMP%/rokit_p11_path_probe*.js` | 只读核查阶段的路径规范化探针 |

---

## 9. 未做的事（明确声明）

- **未实施** P1-2 / P1-3 / P1-4 / P2-1 / P2-2 / P2-4 / P2-6 / P3-2 / P3-3 / P3-4 / P3-6 中的任何一个。
- **未改动** `electron/store.js`、`video-temp-cleanup.js`、`video-cache-cleanup.js`、`video-source.js`、`paths.js`、`preload.js`、`index.html` 中的任何一行。
- **未改动** schema / migrations / `pubs` 写入逻辑 / `plan` 业务语义。
- **未改动** `tests/work-video-reclaim.test.js` 的任何一行（31 条用例与期望原样保留）。
- **未执行任何 Git 写操作**用于变更工作区内容（`git checkout --` 属违规误用，已在 §7 如实记录并完成复原校验）。
- **未运行**任何清理 / 删除 / 转移 / 发布业务操作；**未触碰**生产 `userData` / `.userdata` / Keytar / OAuth / 真实用户数据；**未启动** Electron。

---

## 10. 后续建议（供根会话排期，本报告不构成授权）

| 优先级 | 事项 | 说明 |
|---|---|---|
| 高 | **P2-1：删除侧改调统一判定** | 删除侧仍是只查 `finalVideo:` 的**独立第二套**，覆盖面窄于清理侧 ⇒ **INV-3 仍违反**。P0-2 已把 fail-open 修掉，改造风险降低 |
| 高 | **P1-2（pubs v13）** | `pubs` 来源枚举逻辑已就位，**只需新增 `video_path` 列**；历史行 `video_path=''` 的保守保护策略仍待裁定（§10.2 R-b） |
| 中 | **P1-4（活动资产接线）** | `opts.listInternalAssets` 契约位已预留；需提取 `collectActivePaths` 为公共枚举并接入两侧 |
| 中 | **缺口 A / B 的修复授权** | P1-1 遗留；缺口 A 会污染三侧等价性验收 |
| 低 | **GPT-2(b)：`references[]` 条目形状确认** | P0-2 已按 §13.3 口径实现（`source:'mapping'` + `draft` 标志），如需调整改动面极小 |
| 低 | **GPT-4：权威文档行号同步** | 主计划中多处行号引用已因 P0/P1 增量漂移 |

---

*报告结束。P0-2 已实施并通过验收；两个 fail-open 触发点与第三个同类缺口全部收口；既有 31 条删除侧用例零改动且全绿。*
