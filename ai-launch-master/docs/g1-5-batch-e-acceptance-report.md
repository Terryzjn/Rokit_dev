# Rokit · G1-5 批次 E：再次发布归属与跨会话状态问题修复 —— 验收报告

> 实施范围：P1 / P2 / P3 / P4 修复，P5 不处理。
> 本报告为**实施完成报告**，**不代表 G1-5 正式验收通过**；后续仍需独立复核与授权，才可进入 Electron 实际运行验收。

---

## 一、实际修改文件清单

| # | 文件 | 类型 | 说明 |
|---|---|---|---|
| 1 | `ai-launch-master/index.html` | 生产 | 本批唯一生产文件。14 处生产修改（详见第四节） |
| 2 | `ai-launch-master/tests/g1b5-batch-e-ownership.test.js` | 测试（新增） | 批次 E 定向测试，14 个用例（E1～E10 + E1b/E1c/E6 四值循环/E7b/E8b） |
| 3 | `ai-launch-master/tests/manual-success-video-archive.test.js` | 测试（既有） | 抽取列表补入新增生产函数 `_videoArchiveOwner` |
| 4 | `ai-launch-master/tests/work-video-archive.test.js` | 测试（既有） | 同上 |
| 5 | `ai-launch-master/tests/work-video-diagnostic.test.js` | 测试（既有） | 同上 |
| 6 | `ai-launch-master/tests/work-detail-wizard-session.test.js` | 测试（既有，untracked） | factory 暴露 `_pubCtx`；C6 用例按新的作用域语义重写 |

**未触碰**：`electron/main.js`、`electron/store.js`、三个 platform executor、`renderer-utils/dashboard-view.js`、数据库 schema、其它 10 个用户既有 modified 文件、188 个 untracked 文件。

---

## 二、每个文件修改前后 SHA256

| 文件 | 修改前 SHA256 / bytes | 修改后 SHA256 / bytes |
|---|---|---|
| `ai-launch-master/index.html` | `22D906A695B75FE9A470C7F55786EC9049FB3E71668BAC54BA6EDC1BBBDAF908` / 1353442 | `16F226708AADA3A72C1AA561FF1649583F5E86B1C6587BDF33370C2BEC63900A` / 1362369 |
| `tests/g1b5-batch-e-ownership.test.js` | （本批新增，无修改前） | `8289110F3E58B3B2F5E63F039C84303A31519299BE22D87E06AC7CA17E4F193F` / 38248 |
| `tests/manual-success-video-archive.test.js` | `7A7AF6E2280FD250F1E8995E40CDF88A526A9521267A29652AF7EEE1499D09AE` / 23082 | `24B2E32C5B268A36CBD3F06DA0547E6A4F47DA8803B8E6EA3DA1267B88309EAC` / 23151 |
| `tests/work-video-archive.test.js` | `9093E3006F977FC64F46AE64C0E942550095C224AD32A2D1F00778D19A59F787` / 50770 | `C2444704F33982C200F7B3D8048BF0DB36CBD1660EFEF045C2A65AF626A51451` / 50839 |
| `tests/work-video-diagnostic.test.js` | `3B90549FCC71C8C1271AE9FE4E2A28E4C636741102EFC73D817272C9734254B2` / 23076 | `DFAEB9E390202C11E5B1162C67B922C159662FFB712A39614C8DFE36CD282C75` / 23145 |
| `tests/work-detail-wizard-session.test.js` | `EB1A875A1C11B5D161383E14B2AB08D185493BB8A40B3FA00BC263A79B8A666E` / 27028 | `5118213B421A844E6DF1681FBD72AD75F9DBDAB129736095484E4828FEE0027E` / 27469 |

> 说明：三个既有测试文件的「修改前」由**精确反向补丁重建**得到（各只增加 1 行抽取语句，反向删除后重算 SHA256）；`work-detail-wizard-session.test.js` 的「修改前」由反向删除 factory 暴露行 + 还原 C6 原始断言后重算。所有反向补丁均唯一命中。
> `index.html` 的「修改前」为本批实施开始时实测值（未被本批改动覆盖）。

---

## 三、P1 / P2 / P3 修复方式与证据

### P1 —— 再次发布最终成品视频归档错挂到别的作品

**修复方式**（全部在 [index.html](file:///c:/workspace/rokit/ai-launch-master/index.html)）：

1. 新增统一归属解析函数 [`_videoArchiveOwner(explicitOwner)`](file:///c:/workspace/rokit/ai-launch-master/index.html#L13376)，优先级固定为：
   1. **再次发布上下文中明确的作品 ID**（`_republishWorkId()`）——最高优先级
   2. 调用方显式传入的 `ownerKey`
   3. 新建作品的既有草稿归属规则（`_curVideoOwnerKey()` = `planOwnerId || curWork`）

   核心：**不再允许全局 `curWork` 或残留 `planOwnerId` 单独推导归档目标**。

2. [`_archiveFinalVideoAfterPublish`](file:///c:/workspace/rokit/ai-launch-master/index.html#L13408) 改用 `_videoArchiveOwner(ownerKey)`；4 个平台发布调用点（GitHub 单个/批量、YouTube 批量/单个）**一行未改**，一处函数内改动即覆盖全部调用点。

3. 缺少有效目标 ID 时**安全阻断**（[L13423](file:///c:/workspace/rokit/ai-launch-master/index.html#L13423)）：返回 `{ok:false,error:'no-owner',detail:'no-archive-target-owner'}` + 诊断埋点 + `console.warn`，**绝不猜测目标作品**。保留 `error:'no-owner'` 以兼容既有测试契约。

4. [`_resolveFinalVideoForManualArchive`](file:///c:/workspace/rokit/ai-launch-master/index.html#L13496-L13516)（手动确认发布成功路径）：
   - 再次发布时**跳过** `state.__captionFinalVideo`（可能是别的作品的残留），优先用 `_republishCtx().videoPath`
   - 否则按已解析出的 `owner` 精确 `planGetFinalVideo(owner)`，不再用「当前作品」模糊匹配

5. [`_archiveFinalVideoOnManualSuccess`](file:///c:/workspace/rokit/ai-launch-master/index.html#L13589) 的「改挂到已落库作品」条件加严：只有**归档归属本身是活动草稿**（`/^draft_/i.test(out.owner)`）时才允许改挂。再次发布的归档归属已是明确作品 ID → 绝不改挂。

**证据**：
- E1 / E1b / E2 / E6 全部通过（见第八节）
- 修复前基线复现：E1 `expected 'draft_stale' to be 'wA'`、E2 `expected null to be truthy` → 证明新测试确实能抓住该缺陷
- 主进程 `archiveFinalVideoForWork` 语义未变（`finalVideo:<workId>` → `ON CONFLICT DO UPDATE`），隔离性由 E2 覆盖

### P2 —— 再次发布 → 新建作品切换时 `_pubCtx.workId` 残留

**修复方式**（三层防护，均在 [index.html](file:///c:/workspace/rokit/ai-launch-master/index.html)）：

1. **作用域语义显式化** —— [`pubCtxScope()`](file:///c:/workspace/rokit/ai-launch-master/index.html#L18859) 改为**总是**携带 `scope.workId`：
   - 非空串 = 本次上下文**明确指定**的作品 ID
   - 空串 = **明确不属于任何作品**
   - 字段缺席 = 「没有提供该字段」→ 由 `_pubCtxSet` 保持原值（向后兼容）

   [`_pubCtxSet(scope)`](file:///c:/workspace/rokit/ai-launch-master/index.html#L18830) 保持 `'workId' in scope` 判定（字段缺席 → 不覆盖），并在注释中写明三种语义。

2. **新会话建立干净归属** —— [`_wizardSessionBegin()`](file:///c:/workspace/rokit/ai-launch-master/index.html#L23396) 新增 `_pubCtxSetOwner('')`：新会话开始时把归属重置为「明确不属于任何作品」，**绝不让新会话沿用上一会话的作品 ID**。
   配套新增 [`_pubCtxSetOwner(workId)`](file:///c:/workspace/rokit/ai-launch-master/index.html#L18850)：只改 `_pubCtx.workId` 一个字段，**不动** batchId / publishMode / publishAccount。

3. **再次发布入口明确携带** —— [`enterRepublishFlow(workId)`](file:///c:/workspace/rokit/ai-launch-master/index.html#L23493) 在进入流程时 `_pubCtxSetOwner(id)`，把目标作品 ID 写进发布上下文；公众号作用域 [`_wxOpts`](file:///c:/workspace/rokit/ai-launch-master/index.html#L20105) 同步补 `workId`，避免公众号路径漏带。

**未采用「全局清空所有发布上下文」** —— 只精确重置归属字段，会话令牌 / 批次 / 发布模式 / 账号全部保留。

**额外修复（实施中发现）**：[`_republishBeginBatch()`](file:///c:/workspace/rokit/ai-launch-master/index.html#L23676) 原实现只写 `ctx.batchId`，**从不写 `ctx.scope`**，与 `state.__republish.scope` 字段自身的注释契约（`// 本次操作的批次作用域句柄（_republishBeginBatch 填充）`）矛盾 → `_republishMarkPub` 取不到本轮作用域 → `_pubCtx` 残留上一轮会话令牌 → `markPub` 的会话守卫把本次发布记录**整条丢弃**（记录不落库）。已按字段契约补齐 `ctx.scope=scope`。

**证据**：
- E3 / E4 / E5 全部通过（见第八节）
- 修复前基线复现：E3、E4、E5 三项均失败 → 证明新测试确实能抓住该缺陷
- 反向隔离：新建 → 再发布 B 的链路，E5 断言 `addPub.length===3`、第 3 条 `work_id==='wB'`、`batch_id===本轮 batchId`，且**前两轮历史记录未被覆盖**

### P3 —— `planOwnerId` 残留干扰再次发布归档判断

**核查结论：不需要改 `state.planOwnerId` 的全局状态管理。**

- `state.planOwnerId` 的完整用途（6 个赋值点）：`savePlan` 成功回写、改名派生→新草稿、`planTransferAfterSave` 转正、`openWork`、`addWork`→新草稿、`delWork` 清空。它表达的是「**当前活动草稿/计划归属于谁**」，是新建作品流程的既有业务语义。
- P1 的显式归属参数（`_videoArchiveOwner` 第一优先级 = 再次发布的明确 workId）**已彻底隔离** `planOwnerId` 对归档目标的影响：只要处于再次发布上下文，`planOwnerId` 无论残留什么值都不会参与归档归属决策。
- 因此**没有为让再次发布工作而全局清空 `planOwnerId`** —— 那会破坏新建作品的草稿归属规则（`planReassign` / `copiesOwner` / `planDraftOwner` 的既有语义）。

**证据**：E6 用例对 `planOwnerId` 残留值做 **4 值循环**（`draft_stale` / `''` / `wB` / `wZ`），每种都断言归档目标恒为 `wA`、且 `finalVideo:wB` 不被写入/覆盖 —— 4/4 通过；修复前基线 E6 失败。

---

## 四、index.html 的 14 处生产修改（逐条）

| # | 位置 | 修改 |
|---|---|---|
| 1 | L13376 | 新增 `_videoArchiveOwner(explicitOwner)`：统一归档归属解析（再次发布 workId > 显式 ownerKey > 草稿规则） |
| 2 | L13408 | `_archiveFinalVideoAfterPublish` 改用 `_videoArchiveOwner(ownerKey)` |
| 3 | L13423 | 无归属时安全阻断：`{ok:false,error:'no-owner',detail:'no-archive-target-owner'}` + 诊断 + warn |
| 4 | L13496-L13516 | `_resolveFinalVideoForManualArchive` 改用 `_videoArchiveOwner()`；再次发布时跳过 `state.__captionFinalVideo`，优先 `_republishCtx().videoPath`，否则按 owner 精确取 |
| 5 | L13589 | `_archiveFinalVideoOnManualSuccess` 改挂条件加严：仅当归档归属是活动草稿（`/^draft_/i.test(out.owner)`）时才改挂 |
| 6 | L18830 | `_pubCtxSet` 保留 `'workId' in scope` 判定，注释写明三种语义 |
| 7 | L18850 | 新增 `_pubCtxSetOwner(workId)`：只改 `_pubCtx.workId` |
| 8 | L18859 | `pubCtxScope()` 总是携带 `scope.workId`（空串 = 明确不属于任何作品） |
| 9 | L23396 | `_wizardSessionBegin()` 新会话 → `_pubCtxSetOwner('')`（只重置归属，不动其它字段） |
| 10 | L20105 | 公众号作用域 `_wxOpts.workId=_rpWid` |
| 11 | L23422 | 新增 `_wizardWriteAlive(token)`：token 0 → true（向后兼容），否则委托 `_wizardTokenAlive` |
| 12 | L15127-L15136 | `savePlan()`：调用 `planSave` 前捕获会话令牌；成功回调内仅在会话仍有效时回写 `planDirty` / `planOwnerId` / `copiesOwner` |
| 13 | L20434-L20490 | `planTransferAfterSave()`：捕获令牌 + `_alive()` 守卫；隐式保存分支内守卫（保留「有未保存改动 → 隐式保存」既有行为）；`_reassign` 内仅在会话有效时回写内存归属 |
| 14 | L23676 | `_republishBeginBatch()` 补 `ctx.scope=scope`（兑现字段注释契约） |

---

## 五、P4 核查结论

**结论：P4 存在真实污染，已做最小范围修复。**

### 核查过程（只读 + 行为层探针）

- 污染点定位为**内存状态回写**，而非持久化目标：
  - `savePlan()`：旧会话的 `planSave` 延迟返回后，会把新会话的 `state.planDirty` 清掉、并把 `state.planOwnerId` / `state.copiesOwner` 改写成**旧** owner
  - `planTransferAfterSave()`：旧会话的延迟返回会把 `state.planOwnerId` / `state.copiesOwner` 改写成旧 `_to`，并可能清掉新会话的 `state.planDraftOwner`
- **持久化目标本身正确**：`planSave(owner, stages)`、`planReassign(_from, _to)`、`flushPendingPubWork(_to,[_from])` 三个写库调用的参数在旧会话延迟返回时**依然是正确的**（旧会话的 owner/草稿 ID），不会串库。
- 行为层探针（`%TEMP%\g1b5e_p4_probe.js`）实测证实：旧会话延迟返回后，新会话的 `planDirty` 被清为 false、`planOwnerId` 被改写 → **污染成立**。

### 修复方式（最小范围）

- 复用现有 `_wizardToken()` / `_wizardTokenAlive()`，新增 `_wizardWriteAlive(token)`：
  - token 0 → **true**（向后兼容：没有会话概念的旧调用点不被误杀）
  - 否则委托 `_wizardTokenAlive(token)`
- 仅在**异步回调内部**守卫**内存回写**：
  - `savePlan`：`if(_alive){ planDirty=false; planOwnerId=owner; copiesOwner=owner }` 否则 `console.warn` 丢弃回写
  - `planTransferAfterSave`：隐式保存分支内 `if(_alive())` 才调 `savePlan`；`_reassign` 内 `if(_alive())` 才写 `planOwnerId` / `copiesOwner` / `planDraftOwner`
- **持久化目标未改动**；**未重写计划保存逻辑**；**当前有效会话的正常保存不受影响**（E7b / E8b 通过）。

### 证据

- E7 / E8 通过；E7b / E8b（正常会话不退化）通过
- 修复前基线复现：E7 `expected false to be true`、E8 `expected 'wOLD' to be 'draft_new2'` → 证明测试确实能抓住污染

---

## 六、P5 未处理说明

**P5（`grabWork` 会话保护）本批不扩展处理。**

- `grabWork` 的会话保护属于 **G1-5 批次 D** 已交付范围（批次 D 主题即「向导会话保护与完成后清理」），其守卫已在 `tests/work-detail-wizard-session.test.js` 的 D 组用例中覆盖。
- 本批 P1～P4 的范围严格限定在「再次发布归属」与「跨会话状态污染」；按用户命令「P5 本批不扩展处理」，未对 `grabWork` 做任何改动。
- 批次 E 的完整套件回归中，`work-detail-wizard-session.test.js` 全部通过 → 批次 D 的 `grabWork` 会话保护**未被本批改动破坏**。

---

## 七、index.html 语法与生产库安全

- 语法检查：抽取 index.html 最大 `<script>` 块（952783 字符 / 共 5 个 script 块）做 `new Function` 解析 → **SYNTAX OK**
- 生产数据库：`.userdata/ai-launch-master.db` **mtime 与 SHA256 在本批全程未变**
  - 本批开始前（11-21 13:18:42）：`5FE6C76C29F9BAB9D2DB8717C17712485DF6568A1C4750FF10F0B276A17CE40C` / 200704 bytes
  - 本批结束后（11-22 11:37）：`5FE6C76C29F9BAB9D2DB8717C17712485DF6568A1C4750FF10F0B276A17CE40C` / 200704 bytes → **逐字节一致**
  - `-wal` 文件 0 字节（mtime 11-21 13:21，未变）；`-shm` 为 SQLite 共享内存索引文件，只读连接会更新其 mtime，**不携带业务数据**（`.db` 主文件未变即为无写入证据）
- 只读快照（`node:sqlite` + `readOnly:true`，全程仅 SELECT）：works 5 / pubs 35 / plan_stages 6 / plan_tasks 12 / settings_kv 4
- `finalVideo:*` 映射隔离确认：生产库现有 `finalVideo:w2` `finalVideo:w3` `finalVideo:w4` `finalVideo:w5` 四条，**未被本批触碰**；本批所有归档写入都发生在 `os.tmpdir()` 隔离目录 + 内存 KV store 中（E1/E2 用例）
- **未执行任何真实平台发布 / 上传 / 发送 / 授权**

---

## 八、测试要求 E1～E10 逐项结果

全部 14 个用例在 `tests/g1b5-batch-e-ownership.test.js` 中，**跑的都是真实生产函数**（从 `index.html` / `electron/main.js` 源码按花括号配平切出后 `new Function` 注入执行，不复制实现、不改写被测逻辑）。

| 用例 | 内容 | 结果 | 修复前基线 |
|---|---|---|---|
| **E1** | A 再次发布 + 全局 `curWork`=B + `planOwnerId` 残留 → 视频**只**归档到 A（`finalVideo:wA`），不写/不覆盖 `finalVideo:wB` | ✅ 通过 | ❌ 失败（`expected 'draft_stale' to be 'wA'`） |
| **E2** | B 已有最终视频映射 → B 的映射不被覆盖 | ✅ 通过 | ❌ 失败（`expected null to be truthy`） |
| **E3** | A 再次发布 → 确认关联 A → 退出 → 新建 → 新上下文**不残留** A 的 workId | ✅ 通过 | ❌ 失败 |
| **E4** | 新建作品执行 `markPub` → 记录归属新建流程上下文（绝不是 A） | ✅ 通过 | ✅ 通过（不退化用例） |
| **E5** | 新建后再次发布 B → 记录正确关联 B（且前两轮历史记录不被覆盖） | ✅ 通过 | ❌ 失败 |
| **E6** | `planOwnerId` 残留（`draft_stale` / `''` / `wB` / `wZ` **4 值循环**）→ 都不干扰再次发布归档目标 | ✅ 通过（4/4） | ❌ 失败 |
| **E7** | 旧会话 `savePlan` 延迟返回 → **不污染**新会话的 `planDirty` 和计划状态 | ✅ 通过 | ❌ 失败（`expected false to be true`） |
| **E7b** | 当前有效会话的 `savePlan` 正常回写（守卫不得中断正常保存） | ✅ 通过 | ✅ 通过（不退化用例） |
| **E8** | 旧会话 `planTransferAfterSave` 延迟返回 → 不产生错误归属或错误 reassign | ✅ 通过 | ❌ 失败（`expected 'wOLD' to be 'draft_new2'`） |
| **E8b** | 当前有效会话的 `planTransferAfterSave` 正常转正 | ✅ 通过 | ✅ 通过（不退化用例） |
| **E9** | 正常新建作品流程 → 原有归属与发布逻辑不退化 | ✅ 通过 | ✅ 通过（不退化用例） |
| **E10** | 正常再次发布流程 → 指定 workId、最终视频、batchId 规则不退化 | ✅ 通过 | ✅ 通过（不退化用例） |
| **E1b** | 手动确认发布成功的归档路径同样落到 A（绝不落到 B） | ✅ 通过 | ❌ 失败 |
| **E1c** | 没有明确目标作品时**安全阻断**归档（不猜测归属） | ✅ 通过 | ❌ 失败 |

**定向测试总计**：14 passed / 14。

**基线复现对照**：用「把本批 15 处生产修改精确反向回退」的 `index.html` 副本喂进同一测试文件 → **9 failed / 5 passed**（失败的正是 E1/E1b/E1c/E2/E3/E5/E6/E7/E8；通过的 5 个正是不退化用例）。证明本批新增测试对被修复缺陷具有真实敏感性。

---

## 九、G1-1～G1-5 回归结果

### 本批 + G1-5 直接相关（定向）

```
npx vitest run tests/g1b5-batch-e-ownership.test.js \
  tests/work-detail-republish-publish.test.js \
  tests/work-detail-wizard-session.test.js \
  tests/manual-success-video-archive.test.js \
  tests/work-video-archive.test.js \
  tests/work-video-diagnostic.test.js
→ 182 passed
```

### 计划保存 / 发布归属直接相关

```
npx vitest run tests/g1b5-batch-e-ownership.test.js \
  tests/rename-no-implicit-plan-save.test.js tests/plan-owner-guard.test.js \
  tests/plan-reassign-reschedule.test.js tests/plan-work-plan-visible.test.js \
  tests/manual-pub-work-association.test.js tests/pub-work-id-ownership.test.js
→ 201 passed
```

### 完整套件

| | 用例总数 | 通过 | 失败 | 测试文件数 |
|---|---|---|---|---|
| 基线（`g1b5_full5.json`，G1-5 四批完成时） | 3277 | 3212 | **61** | 135 |
| 当前（`g1b5e_full2.json`，批次 E 完成后） | 3291 | 3226 | **61** | 136 |

**逐项比较：新增失败 = 0；不再失败 = 0。** 61 项失败与基线**完全一致**（文件分布：store.test.js 23、xiaohongshu-publisher.test.js 18、oauth-browser-launch.test.js 7、store-patch.test.js 7、producthunt-publisher.test.js 3、plan-scheduler-lifecycle.test.js 1、voice-engine-pages.test.js 1、works-multi-storage.test.js 1），全部为 Electron ABI / 网络 / 平台发布器等**与本批无关的既有基线失败**，本批既未错误归因也未忽略。

> 实施中途曾出现 1 项新增失败（`rename-no-implicit-plan-save.test.js` P2 白盒断言 `if(state.planDirty&&window.savePlan)` 因守卫被写进 `if(...)` 条件而失配）。已改为**把守卫写入分支内部**（`if(state.planDirty&&window.savePlan){ if(_alive()){...} }`）——既满足既有白盒断言、保留「有未保存改动 → 隐式保存」既有行为、又不中断当前会话的正常保存。修复后该断言恢复通过，且完整套件回到零新增失败。

---

## 十、Git 工作区前后状态对比

| 项 | 本批开始前 | 本批结束后 |
|---|---|---|
| staged（索引区相对 HEAD） | 0 | **0** |
| unstaged / modified | 14 | **17**（+3 = 本批修改的 3 个既有测试文件；`index.html` 本就在其中） |
| untracked（目录折叠） | 53 | **54**（+1 = 本报告文件 `ai-launch-master/docs/g1-5-batch-e-acceptance-report.md`） |
| untracked（`-uall` 展开） | 188 | **189**（+1 = 本报告文件；无其它新增） |
| HEAD | `1368642` | `1368642`（**未变**） |
| reflog | 3 条旧记录 | 3 条旧记录（**无本批写操作**） |
| `.git/index.lock` | 无 | **无** |

**本批触碰范围核验（按文件 mtime）**：
- 2026-11-22 10:30~10:31 → `tests/work-video-diagnostic.test.js`、`tests/work-video-archive.test.js`、`tests/manual-success-video-archive.test.js`
- 2026-11-22 10:33 → `tests/work-detail-wizard-session.test.js`
- 2026-11-22 10:47 → `tests/g1b5-batch-e-ownership.test.js`（新增）
- 2026-11-22 11:20 → `index.html`
- 2026-11-22 11:45 → `docs/g1-5-batch-e-acceptance-report.md`（本报告，新增）

其余 13 个 modified 文件的 mtime 全部停留在 2026-11-18 ~ 2026-11-22 08:04（**本批开始之前**），用户既有改动**逐字节未被覆盖**。

**未执行任何 Git 写操作**（无 commit / checkout / reset / restore / stash / rebase / merge）。全程仅使用 `git status` / `git log` / `git ls-files` / `git show HEAD:<file>` 等只读命令。

---

## 十一、未解决问题与风险

1. **未做 Electron 实际运行验收**（按命令要求，需等授权）。本报告的所有证据来自源码切出的真实生产函数在 Node 沙箱中的执行，**不等于真实 Electron 运行时**。
2. **实施中发现并修复了一处批次 E 范围外的既有缺陷**：`_republishBeginBatch` 从未填充 `ctx.scope`（与字段注释契约矛盾），会导致再次发布的发布记录被会话守卫丢弃。已修复（改动 #14）并由 E5 覆盖。**建议在正式验收时重点回归「再次发布 → 发布记录是否落库」**。
3. **`_pubCtx` 的三种语义依赖调用点自律**：`pubCtxScope()` 现在总是携带 `workId`，但**未来若新增只传 batchId 的旧式调用点**，其作用域会因「字段缺席」而保持原值（向后兼容）。这与批次 D 的既有设计一致，不属本批回归，但**新增调用点时必须显式决定 workId 语义**（空串 = 不属于任何作品）。
4. **`state.planOwnerId` 仍是全局单值**（P3 结论）：它表达「当前活动草稿/计划归属」，在**并发多轮**场景下仍有理论串扰空间。本批按命令要求**未扩展**到该领域；如未来需要并行多轮向导，需另行设计。
5. **`_wizardWriteAlive(token)` 的 token 0 视为有效**是为向后兼容；这意味着**没有会话上下文的旧调用点**（如直接调 `savePlan` 的非向导路径）不会被守卫拦截。这是刻意的取舍（避免误杀正常保存），已在 E7b/E8b 验证。
6. **`planOwnerId` 的 6 个赋值点**未被改动 —— 本批只改了「谁在读它决定归档目标」，未改「谁在写它」。若未来其它读点也依赖它做作品归属判断，需再次核查（本次已全量检索 `planOwnerId` 的读点，仅归档与改挂两处，均已加严）。
7. **61 项基线失败**未在本批处理（Electron ABI / 网络 / 平台发布器），与本批无关。
