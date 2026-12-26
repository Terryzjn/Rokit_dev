# ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001 · M4 任务书 001

> **任务**：视频缓存管理与手动清理界面合并及精简（UI 整合，**不是**重新开发清理模块）
> **上游**：M3 `ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001`
> **授权日期**：2026-12-16
> **执行方**：M4 程序员（`m4-programmer`）

---

## 0. 目标（一句话）

左侧导航只剩 **一个**「视频缓存管理」入口；该页面只管 **两个**文件夹（`videos/`、`saved-videos/`）；
页面只有 **一个**「清理」按钮 + **两个**「打开文件夹」按钮；**彻底删除**「手动清理」导航与页面、
旧 temp 缓存清理 UI、**以及**「字幕与静帧孤儿文件」分区。

---

## 1. M3 已亲自核实的当前事实（**M4 不要重新推断，直接采信**）

| # | 事实 | 证据 |
|---|---|---|
| F-1 | 左侧导航存在 **两个** 入口：`cfg-sec-cache`（「视频缓存管理」）与 `cfg-sec-manual-cleanup`（「手动清理」） | `index.html:2294-2295` |
| F-2 | `cfg-sec-cache` 页面当前管理的是 **temp 目录**：`temp/videos/recorder`（recorder 组）、`temp/videos/final`（final 组）、以及 **finalAssets 组（字幕/静帧孤儿，与 final 同目录，无独立目录）** | `index.html:2409-2463`；`electron/video-cache-cleanup.js` `GROUP_KEYS` |
| F-3 | `cfg-sec-manual-cleanup` 页面管理的 **正是**用户要求的两个文件夹：`saved-videos/`（savedVideos 组）+ `videos/`（retainedVideos 组） | `index.html:2469-2510`；`electron/manual-video-cleanup.js:46` `GROUP_KEYS = ['savedVideos','retainedVideos']` |
| F-4 | 「字幕与静帧孤儿文件」分区 **没有独立目录**（与 `final` 同目录），后端 `openFolder('finalAssets')` 会被安全拒绝 | `index.html:2444-2451`；`index.html:3776-3778` 显式拦截 |
| F-5 | 真实目录路径（主进程固定白名单，渲染层无法指定）：<br/>`savedVideos` = `<userData>/saved-videos/`（`paths.RELATIVE_DIRS.savedVideos`）<br/>`retainedVideos` = `<userData>/videos/`（`paths.RELATIVE_DIRS.videos`） | `electron/main.js:104-112`；`electron/paths.js:28-29` |
| F-6 | `manual-video-cleanup.js` 的清理范围 **严格只有** 这两个目录；`work-videos/`、任何 temp 目录都不在其中 | `electron/manual-video-cleanup.js:5-12, 46-48` |
| F-7 | 后端三个窄 IPC 已就绪：`manual-cleanup:scan` / `manual-cleanup:open-folder`（只接受 `'savedVideos' \| 'retainedVideos'`）/ `manual-cleanup:purge`（只接受 `{tokens: string[]}`） | `electron/main.js:6598-6681` |
| F-8 | preload 已透传三个窄 API：`manualCleanupScan` / `manualCleanupOpenFolder(group)` / `manualCleanupPurge(tokens)` | `electron/preload.js:255-266` |
| F-9 | 打开文件夹已由主进程 `shell.openPath` 实现，且 **不产生任何删除操作**；打开后该组 token 全部作废 | `electron/manual-video-cleanup.js:843-876`；`electron/main.js` `openPath` 注入 |
| F-10 | 本机 `.userdata/` 实测：`saved-videos/` 存在但为空；**`videos/` 目录当前不存在**（只有用户点「保留录屏」才创建） | `Get-ChildItem .userdata` 实测 |
| F-11 | 既有测试基线：`tests/manual-video-cleanup.test.js` **44/44**；`video-cache-cleanup` + `manual-video-cleanup` + `video-temp-cleanup` + `caption-save-final` 四文件合计 **222/222** | M3 本轮实测 |

---

## 2. 用户已确认的设计裁定（M3 已与用户确认，**M4 直接执行，不得再质疑范围**）

| # | 裁定 | 说明 |
|---|---|---|
| **D-1** | **以 `electron/manual-video-cleanup.js` 为唯一后端** | 合并后页面的两个文件夹按钮与统一清理按钮，全部走 manual 清理模块 |
| **D-2** | **旧的 temp 缓存清理 UI 全部从页面移除** | `cfg-sec-cache` 内 recorder / final / finalAssets 三组 DOM + 各自「清理」「打开文件夹」按钮 + 字幕静帧孤儿统计，全部删除 |
| **D-3** | **逐文件勾选改为统一清理全部可清理项** | 不再有复选框；只有一个「清理」按钮，清理该次扫描中**全部** eligible 项 |
| **D-4** | **`electron/video-cache-cleanup.js` 源码与其 IPC 一行不改** | 自动清理可能仍调用它；只删渲染层 UI |
| **D-5** | **保留一个 nav 入口**：`cfg-sec-cache`（「视频缓存管理」） | 标题与副标题需反映新范围 |

---

## 3. 授权范围（**硬边界**）

### 3.1 可修改文件（**仅此 2 个**）

| # | 文件 | 允许的改动 |
|---|---|---|
| 1 | `ai-launch-master/index.html` | 导航项、设置页 DOM、前端 JS 逻辑、相关 CSS（如需） |
| 2 | `ai-launch-master/tests/manual-video-cleanup.test.js` | 更新受影响的 UI 断言 + 新增合并后 UI 断言 |

### 3.2 严禁修改（**红线，违反即验收不通过**）

| # | 文件 / 行为 | 原因 |
|---|---|---|
| R-1 | `ai-launch-master/electron/manual-video-cleanup.js` | M4 刚完成的手动清理模块，**一字不改** |
| R-2 | `ai-launch-master/electron/video-cache-cleanup.js` | M4-1 成果 + 自动清理依赖 |
| R-3 | `ai-launch-master/electron/video-temp-cleanup.js` | 自动清理逻辑 |
| R-4 | `ai-launch-master/electron/main.js` / `preload.js` | 本任务**不需要**改后端：三个窄 IPC 与 preload API 已就绪 |
| R-5 | `ai-launch-master/electron/store.js` / `video-source.js` / `ai-demo.js` / `paths.js` | 标记写入与路径解析已就绪 |
| R-6 | `ai-launch-master/tests/video-cache-cleanup.test.js` | M4-1 测试基线（**G-4 闸门**依赖它） |
| R-7 | 任何自动清理触发点、自动清理判定逻辑 | 用户明令「不得修改自动清理逻辑」 |
| R-8 | Git 提交 / 推送 / stash / checkout / reset | 用户明令「不得提交或推送 Git」 |
| R-9 | `work-videos/`、`temp/videos/**` 等任何目录进入清理范围 | 范围硬边界 |
| R-10 | 任何真实用户视频文件的删除 | 测试必须用 `os.tmpdir()` 隔离数据 |

> **若认为必须改 R-1~R-7 中的任何一项 ⇒ 停下、写明理由、等 M3 裁定，不得自行改动。**

---

## 4. 目标页面结构（D-1~D-5 展开）

### 4.1 导航（左侧）

```
<button class="cfg-nav-item" data-section="cfg-sec-cache" onclick="cfgNavJump('cfg-sec-cache')">
  <span class="ni-icon">🧹</span>
  <span class="ni-text"><div class="ni-title">视频缓存管理</div><div class="ni-sub">保存的视频 · 保留的录屏</div></span>
</button>
```

- **删除** `cfg-sec-manual-cleanup` 导航项（**整行删除**，不是 display:none）。
- `cfg-sec-manual-cleanup` 命名的 DOM 节点、JS 函数、`data-section` 引用 **全部消失**。

### 4.2 设置页分区 `cfg-sec-cache`（唯一分区）

结构自上而下：

1. **标题**：`🧹 视频缓存管理`
2. **说明文字**：明确只管 `videos/` 与 `saved-videos/`，不碰 `work-videos/`、临时目录、已发布作品。
3. **操作行**（同一次 flex 行内）：
   - 按钮 `打开 videos 文件夹` → 打开 `retainedVideos`
   - 按钮 `打开 saved-videos 文件夹` → 打开 `savedVideos`
   - **唯一的清理按钮**：`清理`
   - 状态文本 `cfgCacheScanStatus`（扫描状态）
4. **统计区**（两行，分别对应两个真实目录）：
   - `videos/`（保留的录屏）：待清理 N 个 / 空间；受保护 N 个 / 原因
   - `saved-videos/`（保存的成品）：同上
5. **二次确认区**：`cfgCacheConfirm`（显示/隐藏）+ `cfgCacheConfirmText` + 取消 / 确认清理 两个按钮
6. **进度区**：`cfgCacheProgress`
7. **结果区**：`cfgCacheResult`（成功 / 失败 / 跳过 明细）

> **禁止**出现第三个分区（字幕与静帧孤儿文件 / 手动录屏缓存 / 配音合成临时成品 等标签一律不得出现在页面 DOM）。

### 4.3 交互流程（严格按此顺序）

```
页面打开（openSettings）
   → 自动 scan（只读，不删除）           [不需要独立「重新扫描」按钮]

用户点「清理」
   → 重新 scan（拿最新 token）           [执行前必须重新检查]
   → 展示待清理文件数量 + 空间占用
   → 展示受保护文件数量 + 保护原因
   → 弹出二次确认（列出数量/空间/受保护数）
   → 用户点「确认清理」
   → 调用 purge（分批，每批 ≤ 100，MAX_PURGE_TOKENS = 500）
   → 展示进度 / 成功数 / 失败数 / 跳过明细 / 最终结果
   → 清理后自动重新 scan（token 已一次性消费）

用户点「取消」
   → 关闭确认框，**绝不**调用 purge
```

### 4.4 删除清单（必须彻底移除，不得只是隐藏）

| # | 删除对象 | 位置 |
|---|---|---|
| D-1 | `cfg-sec-manual-cleanup` 导航项 | `index.html:2295` |
| D-2 | `cfg-sec-manual-cleanup` 整个分区 DOM | `index.html:2465-2510` |
| D-3 | `cfg-sec-cache` 内 recorder 分区 DOM（`cfgCacheGroupRecorder` / `cfgCacheOpenRecorder` / `cfgCacheCleanRecorder` / `cfgCacheRecorderStat` / `cfgCacheRecorderReasons`） | `index.html:2420-2428` |
| D-4 | `cfg-sec-cache` 内 final 分区 DOM（`cfgCacheGroupFinal` / `cfgCacheOpenFinal` / `cfgCacheCleanFinal` / `cfgCacheFinalStat` / `cfgCacheFinalReasons`） | `index.html:2430-2438` |
| D-5 | `cfg-sec-cache` 内 **finalAssets 分区 DOM**（`cfgCacheGroupFinalAssets` / `cfgCacheCleanFinalAssets` / `cfgCacheFinalAssetsStat` / `cfgCacheFinalAssetsReasons`）—— **「字幕与静帧孤儿文件」分区** | `index.html:2440-2451` |
| D-6 | `cfgCacheScanBtn`（「重新扫描」按钮） | `index.html:2416` |
| D-7 | 旧 JS：`__cfgCacheState` / `__cfgCacheBytes` / `__cfgCacheReasonLabels` / `__cfgCacheReasonText` / `__cfgCacheSetText` / `__cfgCacheInvalidateConfirm` / `__cfgCacheGroupLabel` / `__cfgCacheAggregate` / `__cfgCacheFormatReasons` / `__cfgCacheGroupCap` / `__cfgCacheRenderGroup` / `__cfgCachePartialFailText` / `__cfgCacheGroupKeys` / `__cfgCacheNormalizeGroup` / `window.cfgCacheScan` / `window.cfgCacheOpenFolder` / `window.cfgCacheClean` / `window.cfgCacheConfirmCancel` / `__cfgCacheRenderPurgeResult` / `window.cfgCacheConfirmOk` —— **整体替换为新的统一实现** | `index.html:3456-3947` |
| D-8 | 旧 JS：整个「手动清理（第八分区）」块 —— `__cfgManualState` / `__cfgManualBatch` / `__cfgManualSetText` / `__cfgManualClearNode` / `__cfgManualBytes` / `__cfgManualReasonText` / `__cfgManualResetSelection` / `__cfgManualSelectedTokens` / `__cfgManualUpdateSelStat` / `__cfgManualRenderGroup` / `__cfgManualRenderAll` / `__cfgManualResetScanView` / `window.cfgManualScan` / `window.cfgManualOpenFolder` / `window.cfgManualAskConfirm` / `window.cfgManualConfirmCancel` / `__cfgManualSameTokens` / `window.cfgManualConfirmOk` | `index.html:3949-4375` |
| D-9 | `openSettings` 中的 `window.cfgCacheScan()` 自动扫描调用 —— 改为调用**新的**统一扫描函数 | `index.html:3397-3398` |

> **M4 可自由决定新函数命名**（例如 `cfgVideoCleanScan` / `cfgVideoCleanAskConfirm` / …），但必须：
> - **不再存在** `cfgManual*` / `cfgCacheClean*` / `cfgCacheOpen*` 旧入口；
> - 页面 DOM 中**不再存在** `cfg-sec-manual-cleanup`、字幕与静帧孤儿相关文字。

---

## 5. 安全红线（**绝对不得降低**）

| # | 红线 |
|---|---|
| S-1 | **绝不使用 `fs.unlink`**（或任何 Renderer 侧删除）替代既有安全删除流程 |
| S-2 | **Renderer 绝不决定删除路径**：只提交 scan 发放的一次性 token |
| S-3 | **绝不取消 token 校验**：token 一次性消费、TTL 10 分钟、单批上限 500 |
| S-4 | **绝不把受保护文件纳入可清理列表**：eligible 判定完全由主进程 `manual-video-cleanup.js` 决定 |
| S-5 | **绝不绕过身份保护**：`savedVideo:` 标记 / `.meta.json` sidecar / 命名白名单 / 引用保护 / realpath / 逐级组件校验全部由主进程执行 |
| S-6 | **绝不扩大清理范围**：只能是 `videos/` 与 `saved-videos/`；`work-videos/`、`temp/**` 一律不得出现 |
| S-7 | **绝不 fail-open**：扫描失败 / 引用查询失败 / 标记枚举失败 ⇒ 受保护，绝不静默放行 |
| S-8 | **取消确认绝不调用 purge** |
| S-9 | **打开文件夹绝不触发删除**：只调 `manualCleanupOpenFolder` |
| S-10 | **所有文件名 / 原因码一律用 `textContent`** 写入，绝不拼 `innerHTML`（XSS 防护不得降低） |
| S-11 | **绝不在 UI 中泄露绝对路径** |

---

## 6. 测试要求（T1~T14）

在 `ai-launch-master/tests/manual-video-cleanup.test.js` 中更新/新增。**所有涉及删除的用例必须使用 `os.tmpdir()` 隔离目录**（该文件已有 `TMP` 夹具，沿用）。

| # | 用例 | 期望 |
|---|---|---|
| T-1 | HTML 中**不存在** `cfg-sec-manual-cleanup` | 断言 `not.toContain` |
| T-2 | HTML 中**不存在** `cfgManual` 字样 | 断言 `not.toContain` |
| T-3 | HTML 中**不存在**「字幕与静帧孤儿文件」 | 断言 `not.toContain` |
| T-4 | HTML 中**不存在** `cfgCacheGroupFinalAssets` / `cfgCacheGroupRecorder` / `cfgCacheGroupFinal` | 断言 `not.toContain` |
| T-5 | HTML 中**不存在** `cfgCacheCleanRecorder` / `cfgCacheCleanFinal` / `cfgCacheCleanFinalAssets` | 断言 `not.toContain` |
| T-6 | HTML 中**不存在** `cfgCacheScanBtn`（无独立重新扫描按钮） | 断言 `not.toContain` |
| T-7 | 左侧导航**恰好一个**「视频缓存管理」 | 断言出现次数 === 1，且 `cfgNavJump('cfg-sec-cache')` 恰好一次 |
| T-8 | 页面**恰好两个**「打开文件夹」按钮，分别对应 videos / saved-videos | 断言两个按钮 id 存在，且分别绑定 `retainedVideos` / `savedVideos` |
| T-9 | 页面**恰好一个**清理按钮 | 断言页面上清理入口只出现一次 |
| T-10 | 统一清理按钮：先重新 scan → 弹确认 → 确认后调用 `manualCleanupPurge` | 断言调用顺序与 token 集合 |
| T-11 | **取消确认不调用 purge** | 断言 purge 未被调用 |
| T-12 | 清理后展示成功 / 失败 / 跳过 / 进度 | 断言结果文本 |
| T-13 | 受保护文件仍受保护、不可清理 | 沿用既有 44 条用例，**一条不得删除或弱化** |
| T-14 | 自动清理 / M4-1 相关测试不受影响 | `tests/video-cache-cleanup.test.js` 仍全绿 |

**测试总数只增不减**（基线 44）。

---

## 7. 验收闸门（M3 亲自复核，**全部必须通过**）

| # | 闸门 | 标准 |
|---|---|---|
| **G-1** | 授权边界 | `git diff --numstat` 只显示 `index.html` + `tests/manual-video-cleanup.test.js` 两个文件变化；R-1~R-10 零违反 |
| **G-2** | 语法 | `node --check` 对改动的 JS 块（用 M3 既有的 DOM stub 方式验证）全部 exit 0；`index.html` 内嵌脚本可被 `new Function` 解析 |
| **G-3** | 手动清理测试 | `tests/manual-video-cleanup.test.js` **≥ 44 且全绿**（只增不减） |
| **G-4** | M4-1 基线 | `tests/video-cache-cleanup.test.js` **全绿（基线 121/121 或更多，不得减少）** |
| **G-5** | 自动清理 | `tests/video-temp-cleanup.test.js` **全绿** |
| **G-6** | 四文件回归 | `video-cache-cleanup` + `manual-video-cleanup` + `video-temp-cleanup` + `caption-save-final` **≥ 222 且全绿** |
| **G-7** | UI 事实 | `index.html` 中 `cfg-sec-manual-cleanup` / `cfgManual` / 「字幕与静帧孤儿文件」/ `finalAssets` DOM **全部 0 命中**；「视频缓存管理」nav 恰好 1 个；清理按钮恰好 1 个；打开文件夹按钮恰好 2 个 |
| **G-8** | 安全机制 | 后端 `manual-video-cleanup.js` **字节级未变**（`git diff` 无该文件）；`preload.js` / `main.js` 未变 |
| **G-9** | 范围 | 页面与前端逻辑中**不出现** `work-videos` / `temp/videos` / `recorder` / `finalAssets` 作为清理目标 |
| **G-10** | Git | **未提交、未推送**；`git log` HEAD 不变（`30d67d0`） |

---

## 8. 交付物

1. **代码改动**：仅 `index.html` + `tests/manual-video-cleanup.test.js`
2. **交付报告**：`Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-M4-IMPLEMENTATION-001.md`
   - 格式：进度 / 修改文件（带 `git diff --numstat` 实测输出）/ 测试结果（带真实数字）/ 遗留问题
3. **停止条件**：写完交付报告**立即停止**，等 M3 复核。**不得**自行接续其他任务、不得提交 Git。

---

## 9. 参考：现有后端 API 契约（M4 直接调用，无需改后端）

```js
// preload 已暴露
window.api.manualCleanupScan()            // → { ok, scannedAt, groups: { savedVideos, retainedVideos } }
// groups[g] = { group, ok, root(null), exists, blocked, blockedReason, error,
//               totalCount, totalBytes, eligibleCount, eligibleBytes,
//               protectedCount, protectedBytes, sidecarCount, orphanSidecarCount,
//               items: [{ name, group, size, mtimeMs, eligible, protected, reason, detail, token }] }
window.api.manualCleanupOpenFolder(group)  // group ∈ {'savedVideos','retainedVideos'} → { ok, group, error? }
window.api.manualCleanupPurge(tokens)      // tokens: string[] → { ok, removedCount, skippedCount,
//                                                   failedCount, bytesFreed, items: [...] }
```

**注意**：`manualCleanupPurge` 的 `items[].status ∈ {'removed','skipped','failed'}`，
`items[].reason` 可能是 `no-marker` / `marker-stale` / `no-sidecar` / `referenced` / `reference-check-failed` /
`changed-since-scan` / `delete-failed` / `sidecar-delete-failed` / `marker-delete-failed` 等。

---

## 10. 给 M4 的提醒

1. **不要重新设计后端**。后端已经过 M3 验收（44/44 + 独立验收脚本 79/79 + E2E 17/17），一个字都不要改。
2. **不要「顺手」重构**无关模块。`index.html` 有 25000+ 行，只碰设置页这一块。
3. **不要**引入新的第三方依赖、新的构建步骤、新的 CSS 框架。
4. **保留 `textContent` 写入约定**，绝不改成 `innerHTML` 拼字符串。
5. **删除要彻底**：不是 `display:none`，不是注释掉，是从文件里移除。
6. 改完后**自己先跑一遍 G-3~G-6 的测试命令**，把真实数字写进交付报告。
