---
type: IMPLEMENTATION-REPORT
task: ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001
role: M4 程序员
round: R2 收尾（仅测试文件）
date: 2026-12-17
status: 已完成，待 M3 复核
supersedes: 本文件上一版（R1 阻塞版报告）
---

# ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001 · M4 实现报告（R2 收尾）

## 1. 进度与状态

**已完成。** 本轮严格按 R2 任务书只改 **2 个测试文件**，`index.html` 与 `electron/` 下所有文件**零改动**。

| 项 | 状态 |
| --- | --- |
| `tests/manual-video-cleanup.test.js` UI 块标记 + 4 条旧 UI 用例改写 | ✅ 完成，44/44 全绿 |
| `tests/video-cache-cleanup.test.js` 渲染层 UI 契约断言改写（38 条失败用例 + 2 处 harness） | ✅ 完成，121/121 全绿 |
| 四文件回归 | ✅ 222/222 全绿（条数未减少） |
| `index.html` / `electron/*` | ✅ 本轮零改动（哈希核验见 §3） |
| 交付报告 | ✅ 本文件 |

## 2. 修改文件（本轮）

| 文件 | 改动要点 |
| --- | --- |
| `ai-launch-master/tests/manual-video-cleanup.test.js` | ① UI 块切片标记由已删除的「手动清理（第八分区）」改为新标记 `/* ===== 视频缓存管理（设置页 · 第七分区）=====` … `/* ===== 视频缓存管理 END ===== */`（保留找不到即 `throw`）；② 改写 `X9` / `T17` / `X10` / `X13` 四条依赖旧 UI（`cfgManual*` / 逐文件勾选）的用例为新 UI 契约 |
| `ai-launch-master/tests/video-cache-cleanup.test.js` | ① harness 迁移：`loadUiBlock` 暴露 `__cfgVideoState` / `__cfgVideoRenderGroup`，`bootUi` 改为桩 `manualCleanupScan` / `manualCleanupOpenFolder` / `manualCleanupPurge`；② 新增「真实生产 `manual-video-cleanup.js`」测试夹具（`makeManualUiSvc` / `manualSavedFile` / `manualRetainedFile`）；③ 改写 38 条与旧 UI 互斥的渲染层 UI 契约用例（E50~E55/E57、G-A1~G-A10、H-A1~H-A3、Q02-A~E + Q02-C2、Q03-A~E、K-U1/K-U3/K-U4/K-U5/K-U6/K-U7/K-U8） |

### `git diff --numstat`（实测，HEAD 仍为 `30d67d041b5ef6e5676083dbfffa7b055c7846c0`）

```
135	0	ai-launch-master/electron/main.js
10	0	ai-launch-master/electron/preload.js
83	1	ai-launch-master/electron/store.js
376	31	ai-launch-master/electron/video-cache-cleanup.js
26	1	ai-launch-master/electron/video-source.js
374	317	ai-launch-master/index.html
43	0	ai-launch-master/tests/caption-save-final.test.js
1272	458	ai-launch-master/tests/video-cache-cleanup.test.js
```

- `index.html` 的 `374/317` 与上一轮 M3 复核通过的数值**完全一致** ⇒ 本轮未再改动。
- `electron/*`、`caption-save-final.test.js` 的数值与任务起点快照**完全一致** ⇒ 未触碰。
- `tests/video-cache-cleanup.test.js` 由任务起点的 `835/0` 变为 `1272/458`（本轮改写）。
- ⚠️ `tests/manual-video-cleanup.test.js` 在 Git 中是**未跟踪文件**（`git status` 显示 `??`，`git ls-files` 报 `did not match any file(s) known to git`），因此不出现在 `git diff --numstat` 中；本轮改动已落盘（见 §4 测试结果）。

## 3. 授权边界核验

任务起点快照 `C:\workspace\rokit\.bs3-tmp\snapshot-taskstart-hashes.txt` 与当前 SHA256 **逐条一致**（7/7）：

| 文件 | SHA256（任务起点 = 当前，完全一致） |
| --- | --- |
| `electron/manual-video-cleanup.js` | `5DF2BC18C39046E97DAAD38B4D67E18CF8484A3C1FB05CE7DB4F7D622A239DF4` |
| `electron/video-cache-cleanup.js` | `5B54FA6B8D8D8B0A50A1F4A383DA45366AC4DEA0EEDC9B47863363C187ADDBFB` |
| `electron/video-temp-cleanup.js` | `C471CFAA167B3FC3E29BB42B4D07CA27A257BF71A318CFA2961B76AA5776A7B5` |
| `electron/main.js` | `6A6157FF778F3BFCC012FB7993828071AA9EC449720DB153956819B59EAF4D9B` |
| `electron/preload.js` | `F38C64D4D8BD77C13217814F291DB6651FBEDC2134D0E3342BB1848D0A4D6FB4` |
| `electron/store.js` | `E8B8D7D253924C29B678D9801ED3FFB4A9A7B75ED1081F75B20FC3881EB42619` |
| `electron/video-source.js` | `AF253461A39E61554E862E065993830E29562075F4C5C4C97C33AAE22176267A` |

未执行任何 Git 提交 / 推送 / stash / checkout / reset。

## 4. 测试结果（真实数字）

```
cd C:\workspace\rokit\ai-launch-master
npx vitest run tests/manual-video-cleanup.test.js --reporter=basic
npx vitest run tests/video-cache-cleanup.test.js --reporter=basic
npx vitest run tests/video-cache-cleanup.test.js tests/manual-video-cleanup.test.js \
      tests/video-temp-cleanup.test.js tests/caption-save-final.test.js --reporter=basic
```

| 命令 | 结果 | 基线 | 结论 |
| --- | --- | --- | --- |
| `tests/manual-video-cleanup.test.js` | **44 / 44 通过，0 失败** | 44 | ✅ 条数未减少 |
| `tests/video-cache-cleanup.test.js` | **121 / 121 通过，0 失败** | 121 | ✅ 条数未减少（改写前为 38 失败 / 83 通过） |
| 四文件回归 | **222 / 222 通过，0 失败**（caption-save-final 11 / video-temp-cleanup 46 / manual-video-cleanup 44 / video-cache-cleanup 121） | 222 | ✅ 全绿且未减少 |

（以上数字取自 vitest JSON reporter 落盘结果：`mvc-run2.json`、`vcc-run3.json`、`all-run3.json`。）

### M3 独立验收脚本（只读运行，未修改）

| 脚本 | 结果 | 说明 |
| --- | --- | --- |
| `node .bs3-tmp\m3-verify-ui-consolidation.cjs` | **PASS 71 / FAIL 1** | 唯一失败项 `F8`：`tests/video-cache-cleanup.test.js 未被修改（期望 487373F1… 实际 8DDB2EDA…）`。该检查是 **R1 的 R-6 旧约束**，R2 §6.1 已正式授权修改该文件 ⇒ 属**预期失效**，需 M3 更新脚本口径（见 §7 遗留问题 1） |
| `node .bs3-tmp\m3-guard-backend-assertions.cjs` | 基线后端断言行 **207** → 当前 **213**（净 **+6**）；报「消失 33 行 / 新增 42 行」 | 已逐条复核：**消失的 33 行全部是渲染层 UI 契约断言**（旧 UI 状态字段 `st.tokens.recorder/final/finalAssets`、旧 UI 文案、旧 UI e2e 的磁盘断言），**无一条**是后端行为断言（`svc.scan/purge/openFolder`、token 行为、原因码映射表相关断言一条未动；净变化为 **+6**，即后端断言行**只增不减**）。逐条清单见 §5.4 |

## 5. `tests/video-cache-cleanup.test.js` 逐条改写清单

> 改写原则：**只改渲染层 UI 契约断言**；同一 `it()` 内的后端断言原样保留；**不删除任何 `it()`**（121 条条数不变）；改写后一律**正向断言新 UI 的具体契约**（具体 id / 具体文案片段 / 具体计数），不使用恒真或空断言。

### 5.1 测试 harness（2 处，必然冲突）

| 位置 | 原内容 | 改写内容 | 理由 |
| --- | --- | --- | --- |
| `loadUiBlock` | 末尾 `return { getState: … __cfgCacheState …, render: __cfgCacheRenderGroup }` | 改为 `__cfgVideoState` / `__cfgVideoRenderGroup` | 旧符号已从 `index.html` 删除，不改则所有 UI 用例 `ReferenceError`（38 条失败的主因之一） |
| `bootUi` | 桩 `videoCacheScan` / `videoCacheOpenFolder` / `videoCachePurge`（`purgeCalls` 记录 `{tokens, protectPath}`） | 桩 `manualCleanupScan` / `manualCleanupOpenFolder` / `manualCleanupPurge`（`purgeCalls` 记录 `{tokens}`）；新增真实生产 `manual-video-cleanup.js` 夹具 `makeManualUiSvc` / `manualSavedFile` / `manualRetainedFile` | 合并后渲染层**只**通过 `manualCleanup*` 三接口通信（`preload.js:262-264`），且只管理 `saved-videos/` + `videos/`；数据源必须是**真实生产** manual 服务，不得用伪造响应弱化 |

### 5.2 R2 §3 清单内（W-1 ~ W-10）

| # | 用例 | 原断言（冲突点） | 改写内容（正向断言新契约） |
| --- | --- | --- | --- |
| W-1 | `E50` | 要求 `cfgCacheScanBtn` / `cfgCacheOpenRecorder` / `cfgCacheOpenFinal` / `cfgCacheCleanRecorder` / `cfgCacheCleanFinal` **必须存在** | 断言新节点 `cfgCacheOpenRetained` / `cfgCacheOpenSaved` / `cfgCacheCleanAllBtn` / `cfgCacheConfirm` / `cfgCacheConfirmText` / `cfgCacheConfirmOkBtn` / `cfgCacheConfirmCancelBtn` / `cfgCacheProgress` / `cfgCacheResult` / `cfgCacheSavedStat` / `cfgCacheRetainedStat` 存在；分区 HTML 内 `onclick` 计数**恰好 2 个 OpenFolder + 恰好 1 个 clean**；并显式断言 9 个旧 id **不存在** |
| W-2 | `H-A1` | `cfgCacheRecorderStat` / `cfgCacheFinalStat` / `cfgCacheFinalReasons` 文案 | 改为 `cfgCacheRetainedStat`（含「待清理」）/ `cfgCacheSavedStat`（不含「扫描失败」）/ `cfgCacheSavedReasons`（含「整组禁止删除」+「标记读取失败」）；数据源改为**真实生产** manual 服务（标记来源抛错 ⇒ savedVideos 整组 blocked） |
| W-3 | `H-A2` | `cfgCacheRecorderStat` / `cfgCacheRecorderReasons` | 改为 `ui.render('savedVideos')` + `cfgCacheSavedStat` / `cfgCacheSavedReasons`（blocked+error 并存时显示「整组禁止删除」「标记存储不可用」，绝不显示「无法读取该目录」） |
| W-4 | `Q03-A` | `待清理 1 个` / `尚未扫描` / `不含待清理`（旧 recorder 节点） | 同语义落到 `cfgCacheRetainedStat`（打开后 `尚未扫描`、不含 `待清理`），另一组 `cfgCacheSavedStat` 仍 `待清理 1 个` |
| W-5 | `Q02-A~E` / `Q02-C2` / `Q03-A~E` | 扫描前后统计不变 / 打开目录后旧状态清除 / 补偿扫描时序 | 语义全部保留，落到新分组（`savedVideos` / `retainedVideos`）与新入口（`cfgVideoCacheScan` / `cfgVideoOpenFolder`），断言强度不变（`busy` / `pendingScan` / `scanCalls` / `order` / `maxInFlight` 全部保留） |
| W-6 | `K-U1` | `cfgCacheFinalStat` / `cfgCacheFinalAssetsStat` / `cfgCacheFinalAssetsReasons` | 改为断言新 UI 两个真实目录统计（`cfgCacheSavedStat` 含 `待清理 1 个 / 受保护 0 个 / 合计 1 个`；`cfgCacheRetainedStat` 含 `待清理 1 个` + `身份文件 1 个`），并**明确断言** `cfgCacheGroupFinalAssets` / `cfgCacheFinalAssetsStat` / `字幕与静帧孤儿` 0 命中 |
| W-7 | `K-U3` | `cfgCacheCleanFinalAssets` **必须存在** | 改为断言 4 个 finalAssets 标识**不存在** + 新 UI 两个打开文件夹入口存在；**后半段后端断言原样保留**（`svc.openFolder('finalAssets')` ⇒ `ok:false` / `error:'invalid-group'`） |
| W-8 | `K-U5` | 4 个 finalAssets DOM id **必须存在** | 改为断言这 4 个 id **不存在**，并正向断言 4 个新统计节点存在；`UI 块内无 innerHTML 赋值` 断言保留 |
| W-9 | `K-U6` | 确认文案必须含「字幕与静帧孤儿文件」 | 改为断言确认文案含**新目录标签** `保存的成品（saved-videos/）` / `保留的录屏（videos/）` / `文件数量：2 个`，且断言旧文案不再出现；并正向断言确认快照一次性收集两组 token |
| W-10 | `K-U8` | 结果必须含「清理类别：字幕与静帧孤儿文件」 | 改为断言**新 UI 的真实清理结果**：`成功 1 个`、可清理项真的从磁盘消失、**受保护文件一个都没动**（`no-marker` / `no-sidecar` 原因如实展示） |

### 5.3 R2 §3 清单外「必然冲突」的改写（R2 §6.6 要求逐条列出）

| 用例 | 冲突点 | 改写内容 | 理由 |
| --- | --- | --- | --- |
| `E51` | 断言 `function __cfgCacheSetText` 存在 | 改为 `function __cfgVideoSetText` + 整块 UI 无 `.innerHTML` | 旧符号已删除 |
| `E52` | 断言 `window.cfgCacheConfirmCancel` 与 `cfgCacheConfirmOk` 之间不含 `videoCachePurge` | 改为 `window.cfgVideoConfirmCancel` / `cfgVideoConfirmOk` 之间不含 `manualCleanupPurge`，且必须走 `__cfgVideoInvalidateConfirm` | 旧符号 / 旧 IPC 名已删除 |
| `E53` | 断言 `window.cfgCacheClean` 段不含 `videoCachePurge` | 改为 `window.cfgVideoCleanAskConfirm` 段：不含 `manualCleanupPurge`、含 `document.getElementById('cfgCacheConfirm')` 与 `confirmTokens` | 旧逐组清理入口已删除 |
| `E54` | 断言 `cfgCacheConfirmOk` 段含 `videoCachePurge` + `cfgCacheScan()` | 改为 `cfgVideoConfirmOk` 段含 `manualCleanupPurge` + `cfgVideoCacheScan()` | 旧符号已删除 |
| `E55` | 断言 `window.cfgCacheScan` 段含 `扫描失败` + `__cfgCacheState.groups = null` | 改为 `window.cfgVideoCacheScan` 段含 `扫描失败` + `__cfgVideoState.groups = null` | 旧符号已删除 |
| `E57` | 断言 `cfgCacheConfirmOk` 段含 `tokens: tokens` | 改为 `cfgVideoConfirmOk` 段含 `manualCleanupPurge(chunk)` + `tokens = snap`，仍断言不含 `absPath` / `filePath` | 旧符号已删除 |
| `G-A1 ~ G-A10`（10 条） | 全部通过 `cfgCacheScan` / `cfgCacheClean('recorder')` 驱动 UI，并断言 `st.tokens.recorder` / `st.confirmGroup` | 全部迁移到 `cfgVideoCacheScan` / `cfgVideoCleanAskConfirm` / `cfgVideoConfirmOk` / `cfgVideoConfirmCancel` 与 `st.tokens.retainedVideos`；快照 / 失效 / 防重入 / 取消不 purge / 自动重扫 / 打开文件夹失效 / 「恰好提示一次」语义**逐条保留**；`st.confirmGroup`（旧逐组确认字段）已随旧 UI 删除，改为断言 `confirmCount` / `confirmTokens` / `confirmBytes` | 新 UI 无逐组清理入口，旧分组 key 与旧函数必然冲突 |
| `H-A1` / `H-A2` / `H-A3` | 数据源为 temp 缓存 `makeSvc()`（recorder / final 分组） | 数据源改为**真实生产** manual 服务（blocked / 部分失败 / `groups:null` 三种真实形状），语义不变 | 新 UI 只对接 manual 后端 |
| `Q02-A~E` / `Q02-C2` / `Q03-A~E`（11 条） | 依赖 `svc.getGroupRoot('recorder'/'final')` + 旧分组 key + 旧 UI 入口 | 改为 manual 夹具 + 新分组 key + 新入口；`Q02-B` 的 `expect(r.ok).toBe(true)` 改为 `expect(r.removed).toBe(1)`（新 `cfgVideoConfirmOk` 返回聚合对象 `{removed, skipped, failed, bytes, items}`） | 旧分组与旧返回形状必然冲突 |
| `K-U4` | 断言结果含 `已删除 3 个文件` / `关联字幕 / 静帧` / `删除成功 2 个` | 改为断言新 UI 结果：`清理完成：成功 1 个，跳过 1 个，失败 1 个` + 失败项 / 跳过项**逐条列出**（文件名 + 中文原因 + 后端 detail） | 旧联动文案随 finalAssets 分区删除；「结果如实反映」语义保留并加强 |
| `K-U7` | 旧 UI e2e：真实 temp 缓存 purge 删除成品 + 关联字幕 / 静帧 | 改为新 UI e2e：**真实生产** `svc.purge({tokens})`（真实 unlink）删除 `saved-videos/` + `videos/` 各 1 个，断言 `成功 2 个` 且磁盘文件确实消失 | 新 UI 只清理两个真实目录；「走真实生产 purge、结果如实反映」语义保留 |

### 5.4 guard 脚本「消失的 33 行」逐条归类（全部为渲染层 UI 契约断言）

| 类别 | 行数 | 具体消失行 | 归类与去向 |
| --- | --- | --- | --- |
| A · 旧 UI 状态字段 | 28 | `expect(st.tokens.recorder.length)…` / `expect(st.tokens.final.length)…` / `expect(st.tokens.finalAssets…)…` / `expect(st.confirmTokens).toEqual(st.tokens.recorder)` / `expect(st.confirmCount).toBe(st.tokens.recorder.length)` / `expect(st.tokens.recorder).toEqual(tokensBefore)` / `expect(st.tokens.final).toEqual(finalTokensBefore)` 等 | **渲染层状态对象**（`__cfgVideoState.tokens`）的断言，不是后端 token 行为。全部迁移为 `st.tokens.savedVideos` / `st.tokens.retainedVideos`（新增 42 行中已覆盖） |
| B · 旧 UI 源码断言 | 1 | `expect(seg).toContain('tokens: tokens');`（`E57`） | 断言的是 `index.html` 旧函数源码片段；迁移为 `manualCleanupPurge(chunk)` + `tokens = snap` |
| C · 旧 UI 提交断言 | 1 | `expect(ui.purgeCalls[0].tokens).toEqual(recTokens);`（`H-A1`） | 迁移为 `expect(ui.purgeCalls[0].tokens).toEqual(retainedTokens);`（语义不变） |
| D · 旧 UI 文案 | 1 | `expect(reasons).toContain('数据库未就绪');`（`H-A2`） | 该文案对应 temp 缓存后端 `store-unavailable`；新 UI 对接 manual 后端，改为真实 blocked 原因「标记存储不可用」 |
| E · 旧 UI e2e 磁盘断言 | 2 | `expect(fs.existsSync(path.join(root, 'sub-A.ass'))).toBe(false);` / `…'frz-A-0.png'…`（`K-U7`） | 旧 UI e2e（temp 缓存 final 组联动资源）。新 `K-U7` 改为**真实生产 manual purge** 的磁盘断言（`savedFile` / `retainedFile` 消失）；旧联动删除的**后端**行为由 `K-T1` / `K-T2` 等后端用例覆盖，**一条未动** |

**净变化：后端断言行 207 → 213（+6），即后端断言只增不减。**

## 6. `tests/manual-video-cleanup.test.js` 改写清单（5 处）

| 位置 | 原内容 | 改写内容 |
| --- | --- | --- |
| `UI_START` / `UI_END`（`:774-781`） | `/* ===== 手动清理（设置页 · 第八分区）=====` … `/* ===== 手动清理 END ===== */`，找不到即 `throw` | 改为 `/* ===== 视频缓存管理（设置页 · 第七分区）=====` … `/* ===== 视频缓存管理 END ===== */`；**保留** `throw`（仅改提示文案） |
| `X9` | 断言 `cfg-sec-manual-cleanup` / `cfgManualScanBtn` / `cfgManualConfirm` / `cfgManualResult` / `cfgManualConfirmOk` / `cfgManualConfirmCancel` / `cfgManualProgress` 存在 | 改为断言新 id：`cfg-sec-cache` / `cfgCacheOpenRetained` / `cfgCacheOpenSaved` / `cfgCacheCleanAllBtn` / `cfgCacheConfirm` / `cfgCacheConfirmText` / `cfgCacheConfirmOkBtn` / `cfgCacheConfirmCancelBtn` / `cfgCacheProgress` / `cfgCacheResult` / `cfgCacheScanStatus` / `cfgCacheSavedStat` / `cfgCacheSavedReasons` / `cfgCacheRetainedStat` / `cfgCacheRetainedReasons`；**新增断言** `cfg-sec-manual-cleanup` 与 `cfgManual` 在 HTML 中 **0 命中**；两个打开文件夹按钮分别绑定 `retainedVideos` / `savedVideos`；UI 块与分区 HTML 内无 `.innerHTML` |
| `T17` | `cfgManualScan` + 逐文件勾选 + `cfgManualAskConfirm` / `cfgManualConfirmCancel` / `cfgManualConfirmOk` | 改为 `cfgVideoCacheScan()` → `cfgVideoCleanAskConfirm()` → `cfgVideoConfirmCancel()` → `cfgVideoConfirmOk()`；不再有逐文件勾选（一次性收集全部可清理项）；断言确认文案含 `文件数量：2 个` 与两个新目录标签；取消后 `purge` 调用数 0 且确认框 `display:none` |
| `X10` | 勾选 250 项 + `cfgManualAskConfirm` / `cfgManualConfirmOk` | 改为新流程：扫描 250 个可清理项 → `cfgVideoCleanAskConfirm()`（确认文案 `文件数量：250 个`）→ `cfgVideoConfirmOk()`；断言 `calls.length === 3`（100+100+50）、每批 ≤ 100、合计 250 且去重后 250、进度 `已处理 250 / 250`、结果 `成功 250 个` |
| `X13` | `cfgManualScan` / `cfgManualScanStatus` / `cfgManualResult` / `cfgManualSavedStat` + 勾选 | 改为 `cfgVideoCacheScan` / `cfgCacheScanStatus` / `cfgCacheResult`（含 `EACCES`）/ `cfgCacheSavedStat` / `cfgCacheRetainedStat`（均 `尚未扫描`）；失败项逐条列出断言保留（`失败 1 个` / `f000.mp4` / `delete-failed`） |

条数：**44 → 44**（未删除任何 `it()`）。

## 7. 遗留问题 / 需 M3 裁定

1. **`m3-verify-ui-consolidation.cjs` 的 `F8` 失败（71/72）**：该项断言 `tests/video-cache-cleanup.test.js 未被修改`，属于 **R1 的 R-6 旧约束**；R2 §6.1 已正式授权修改该文件，故该项**预期失效**。请 M3 决定是更新脚本口径（改为校验后端文件未改）还是忽略该项。
2. **guard 脚本提示「有后端断言行消失」**：消失的 33 行已逐条归类（§5.4），全部为渲染层 UI 契约断言；净变化 +6。请 M3 复核确认。
3. **`tests/manual-video-cleanup.test.js` 是 Git 未跟踪文件**（`??`），`git diff` 无法呈现其改动；本轮未执行任何 Git 写操作。是否纳入版本控制请 M3 / 用户裁定。
4. **本轮未修改 `index.html`**；未发现需要报告的 `index.html` 缺陷。
5. 无未解决的测试失败；无被删除或弱化的断言。
