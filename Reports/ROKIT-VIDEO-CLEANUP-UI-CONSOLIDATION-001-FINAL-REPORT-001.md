# ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001 · 最终交付报告

> **任务**：视频缓存管理与手动清理界面合并及精简
> **执行方**：M3 协调员（审核）+ M4 程序员（实施）
> **日期**：2026-12-17
> **验收结论**：**10 道闸门全部通过 · 零新增回归 · 安全机制完整保留**

---

## 一、删除了哪些重复导航和 UI

### 1.1 左侧导航

| # | 项目 | 处理 |
|---|---|---|
| D-1 | 导航项「🗑️ 手动清理 / 保存的视频 · 保留的录屏」（`cfg-sec-manual-cleanup`） | **整行删除**（非隐藏） |

实测：导航中 `cfgNavJump('cfg-sec-cache')` **恰好 1 处**；`cfgNavJump('cfg-sec-manual-cleanup')` **0 处**；
`>手动清理<` **0 处**。

### 1.2 设置页分区与重复内容

| # | 项目 | 处理 |
|---|---|---|
| D-2 | 整个「🗑️ 手动清理（用户保存的视频）」分区 DOM（`cfg-sec-manual-cleanup`） | **删除** |
| D-3 | 旧「手动录屏缓存（临时目录）」分区（`cfgCacheGroupRecorder` + 按钮 + 统计 + 原因区） | **删除** |
| D-4 | 旧「配音合成临时成品（临时目录）」分区（`cfgCacheGroupFinal` + 按钮 + 统计 + 原因区） | **删除** |
| D-5 | **「字幕与静帧孤儿文件」分区**（`cfgCacheGroupFinalAssets` + `cfgCacheCleanFinalAssets` + 统计 + 原因区）—— *该分区无独立目录，与 final 同目录* | **删除** |
| D-6 | 「重新扫描」按钮（`cfgCacheScanBtn`） | **删除**（扫描在打开页面时自动进行，清理前自动重新检查） |
| D-7 | 旧缓存清理 JS 块（`__cfgCacheState` / `__cfgCacheSetText` / `__cfgCacheRenderGroup` / `window.cfgCacheScan` / `cfgCacheClean` / `cfgCacheConfirmOk` / `cfgCacheConfirmCancel` / `cfgCacheOpenFolder` 等） | **整体替换**为新实现 `__cfgVideo*` / `cfgVideo*` |
| D-8 | 整个「手动清理（第八分区）」JS 块（`__cfgManualState` / `cfgManualScan` / `cfgManualAskConfirm` / `cfgManualConfirmOk` / `cfgManualOpenFolder` / `cfgManualRenderGroup` 等 **185 处引用**） | **全部删除** |
| D-9 | 旧 temp 缓存清理调用（Renderer 侧 `videoCachePurge` / `videoCacheOpenFolder`） | **删除**（后端模块与其 IPC 保留未动） |

**实测 0 命中**（全文件 grep）：`cfg-sec-manual-cleanup` · `cfgManual` · `字幕与静帧孤儿` · `finalAssets` ·
`cfgCacheScanBtn` · `cfgCacheGroupRecorder` · `cfgCacheGroupFinal` · `cfgCacheGroupFinalAssets` ·
`cfgCacheCleanRecorder` · `cfgCacheCleanFinal` · `cfgCacheCleanFinalAssets` ·
`cfgCacheOpenRecorder` · `cfgCacheOpenFinal` · `videoCachePurge` · `videoCacheOpenFolder`。

> ★ 剩余的 31 处旧标识**全部位于两个测试文件**内（属测试断言，生产代码零残留）。

---

## 二、最终页面结构

```
左侧导航（唯一入口）
└─ 🧹 视频缓存管理（保存的视频 · 保留的录屏）

设置页 · 视频缓存管理（cfg-sec-cache）
├─ 标题：🧹 视频缓存管理
├─ 说明：只管理 videos/（保留的录屏）与 saved-videos/（保存的成品）两个目录；
│        不会动其它工作目录、任何临时目录与已发布作品。
├─ 操作行
│   ├─ [打开 videos 文件夹]        → cfgVideoOpenFolder('retainedVideos')
│   ├─ [打开 saved-videos 文件夹]  → cfgVideoOpenFolder('savedVideos')
│   ├─ [清理]                     → cfgVideoCleanAskConfirm()        ← 唯一清理按钮
│   └─ 扫描状态文本（cfgCacheScanStatus）
├─ 统计区 · 保留的录屏（videos/）      cfgCacheRetainedStat / cfgCacheRetainedReasons
├─ 统计区 · 保存的成品（saved-videos/）  cfgCacheSavedStat    / cfgCacheSavedReasons
├─ 二次确认区（cfgCacheConfirm）
│   ├─ cfgCacheConfirmText：待清理数量 / 占用空间 / 受保护数量 / 不可恢复警告
│   ├─ [取消]    → cfgVideoConfirmCancel()
│   └─ [确认清理] → cfgVideoConfirmOk()
├─ 进度区（cfgCacheProgress）
└─ 结果区（cfgCacheResult）
```

**实测统计**：分区 DOM 内 `onclick` 含 clean 的调用 **1 处**；含 OpenFolder 的调用 **2 处**。

---

## 三、两个文件夹按钮的实际路径

| 按钮 | 分组 | 真实目录 | 状态 |
|---|---|---|---|
| 打开 videos 文件夹 | `retainedVideos` | `<userData>/videos/` | `paths.RELATIVE_DIRS.videos` |
| 打开 saved-videos 文件夹 | `savedVideos` | `<userData>/saved-videos/` | `paths.RELATIVE_DIRS.savedVideos` |

本机实测解析（`userData` = `C:\workspace\rokit\ai-launch-master\.userdata`）：

- `retainedVideos` = `C:\workspace\rokit\ai-launch-master\.userdata\videos`
- `savedVideos`   = `C:\workspace\rokit\ai-launch-master\.userdata\saved-videos`

> 注：`.userdata/videos/` 目录当前**尚不存在**（只有用户点「保留录屏」才创建），
> 主进程 `openFolder` 会按固定白名单构造并创建该目录（不接收任何渲染层输入）。

**实现链路**（逐段实测，无跳步）：
`onclick cfgVideoOpenFolder(group)` → `window.api.manualCleanupOpenFolder(group)`（preload 只透传 `group`）
→ IPC `manual-cleanup:open-folder`（主进程显式白名单：仅 `savedVideos` / `retainedVideos`，否则 `invalid-group`）
→ `manual-video-cleanup.js` `openFolder()`（`OPEN_FOLDER_GROUPS` 仅 2 项）→ `shell.openPath(dir)`。

**已验证「打开文件夹不产生删除」**：`openFolder` 源码内**无任何删除调用**（`unlink`/`rmdir`/`rmSync` 均 0 命中），
实测调用前后目录文件数不变；`workVideos` 等非白名单分组返回 `invalid-group`。

---

## 四、统一清理按钮调用的具体安全流程

```
用户点【清理】
  └─ cfgVideoCleanAskConfirm()
       ├─ 前置校验：未扫描 ⇒ 提示「请先扫描」并终止
       ├─ 遍历两个分组，收集**全部** eligible 项的 token（不再逐文件勾选）
       │    ★ eligible 判定完全由主进程决定；Renderer 只拿到 token
       ├─ 若某分组 blocked / error ⇒ 标记为「禁止删除」，不纳入
       ├─ 若无可清理项 ⇒ 提示「没有可清理的文件」并终止
       └─ 建立**独立确认快照**（confirmTokens / confirmCount / confirmBytes / confirmValid）
          展示：待清理数量 · 占用空间 · 受保护数量 · 不可恢复警告
          ⇒ 显示二次确认框

用户点【确认清理】
  └─ cfgVideoConfirmOk()
       ├─ 快照一致性校验（confirmValid && 数量匹配）⇒ 失效则拒绝提交
       ├─ 提交前立即失效快照（防重复点击 / 重入）
       ├─ 分批提交：每批 ≤ 100 个 token
       │    └─ window.api.manualCleanupPurge(chunk)
       │         → IPC 'manual-cleanup:purge'（只接受 { tokens: string[] }，上限 500）
       │         → manual-video-cleanup.js purge()
       │              ├─ token 校验（一次性消费 / TTL 10 分钟 / 上限 500）
       │              ├─ verifyTargetInRoot：realpath + 逐级组件校验 + 符号链接拒绝
       │              ├─ identityMatches：size + mtimeMs + ino 复核（扫描后被改动 ⇒ 跳过）
       │              ├─ 身份二次复核：savedVideo: 标记指纹 / .meta.json sidecar
       │              ├─ 引用二次查询：查询失败 ⇒ 受保护（fail-closed）
       │              ├─ 最后一次 lstat 紧邻 unlink（TOCTOU 窗口压到最小）
       │              └─ 删除成功后同步删除数据库标记
       ├─ 逐批更新进度（cfgCacheProgress）
       └─ 汇总结果（cfgCacheResult）：成功 / 跳过 / 失败 / 释放空间 + 失败项逐条列出

用户点【取消】
  └─ cfgVideoConfirmCancel() ⇒ 只清空快照并关闭确认框，**绝不调用 purge**
```

**实测证据**：
- 前端 purge 提交内容 = `["TOK_A","TOK_B"]` —— **只传 token 字符串，不含任何路径**（独立脚本实跑捕获）
- 「打开确认」阶段 purge 调用次数 = 0；「取消」后 purge 调用次数 = 0；「确认」后 = 1

---

## 五、修改文件清单

| # | 文件 | 改动 | 说明 |
|---|---|---|---|
| 1 | `ai-launch-master/index.html` | **+374 / −317** | 合并后的唯一页面 + 新前端逻辑 |
| 2 | `ai-launch-master/tests/manual-video-cleanup.test.js` | 未跟踪文件（`??`） | UI 块标记更新 + 4 条 UI 用例改写 |
| 3 | `ai-launch-master/tests/video-cache-cleanup.test.js` | **+1272 / −458** | 渲染层 UI 契约断言迁移（38 条） |

**未修改（SHA-256 与任务开始时快照逐条一致）**：
`electron/manual-video-cleanup.js` · `electron/video-cache-cleanup.js` · `electron/video-temp-cleanup.js` ·
`electron/main.js` · `electron/preload.js` · `electron/store.js` · `electron/video-source.js`

**新增报告**：任务书 R1 / R2 · M4 实施报告 · 本最终报告

---

## 六、测试结果及通过数量

### 6.1 项目测试套件（M3 亲自跑，非采信自报）

| 套件 | 基线 | 交付时 | 判定 |
|---|---|---|---|
| `tests/manual-video-cleanup.test.js` | 44 | **44 / 44** | ✅ 只增不减 |
| `tests/video-cache-cleanup.test.js` | 121 | **121 / 121** | ✅ 只增不减 |
| `tests/video-temp-cleanup.test.js` | 46 | **46 / 46** | ✅ |
| `tests/caption-save-final.test.js` | 11 | **11 / 11** | ✅ |
| **四文件合计** | **222** | **222 / 222 全绿** | ✅ |
| **全量套件** | 3731 通过 / 66 失败 | **3731 通过 / 66 失败 / 3801 总** | ✅ 失败数未增 |

### 6.2 M3 自建独立验收脚本（4 套，均已正向 + 反向验证）

| 脚本 | 项数 | 结果 | 覆盖内容 |
|---|---|---|---|
| `m3-verify-ui-consolidation.cjs` | 72 | **PASS 72 / FAIL 0** | 导航 / 分区 / 删除彻底性 / 按钮唯一性 / 前端交互实跑 / 安全未绕过 / 授权边界 / 范围硬边界 |
| `m3-verify-ui-e2e.cjs` | 48 | **PASS 48 / FAIL 0** | **驱动生产模块** `manual-video-cleanup.js`（隔离 `os.tmpdir()`）：受保护文件存活、token 一次性 + TTL、fail-closed、范围零误删 |
| `m3-verify-open-folder.cjs` | 27 | **PASS 27 / FAIL 0** | 两个按钮 → preload → IPC → 真实目录路径；打开不删除；白名单拒绝 |
| `m3-guard-backend-assertions.cjs` | 207 指纹 | 后端断言 **207 → 213（净 +6）** | 防止静默弱化 M4-1 的后端断言（已用负向用例验证可检出，exit 1） |

**合计独立验收：147 项全绿。**

### 6.3 ★ 零新增回归的 A/B 对照证明（M3 实测）

在真实仓库内就地做 A/B 对照（结束时 **必定还原**，还原后 SHA-256 校验一致）：

| 指标 | 对照组（HEAD 版 `index.html`） | 当前（合并后 `index.html`） | 判定 |
|---|---|---|---|
| 失败测试数 | 66 | 66 | 一致 |
| 失败文件数 | 11 | 11 | 一致 |
| 失败用例名集合 | 68 | 68 | **完全一致** |

⇒ 本轮 `index.html` 改动对既有套件**零影响**。

### 6.4 断言质量核验（防止「改弱」）

| 检查 | 结果 |
|---|---|
| 敷衍式断言（`expect(true).toBe(true)` 等） | **0 处**（两个测试文件，与 HEAD 基线同为 0） |
| `describe` 组结构 | 11 个既有组 `it()` 数量 **逐组完全一致**（12/10/16/8/11/8/10/3/3/11/4）；总 `it()` 96 → **121** |
| 用例删除 | **0 条**。仅 `E50` **改名并重写**（原用途是断言旧 UI 的 9 个 DOM id） |
| 后端断言 | **207 → 213，净 +6**；33 处「消失行」逐条复核：30 处为旧渲染层符号（`st.tokens.recorder/final/finalAssets`），3 处为等价替换（`tokens: tokens` → `tokens = snap`；`purgeCalls[0].tokens` → `submitted` 变量；`sub-A.ass`/`frz-A-0.png` 磁盘断言在 K-T1/K-T2 后端用例中**仍然存在且未改动**） |

### 6.5 后端能力未被削弱（重点复核项）

`electron/video-cache-cleanup.js` 的 `finalAssets` 分组、字幕/静帧联动删除、token 机制**全部原样保留**——
删掉的是**页面上的分区与按钮**，不是后端能力。K-T1/K-T2（真实 `fs.existsSync` 磁盘断言）**逐字未改**。

---

## 七、Git 状态

| 项 | 状态 |
|---|---|
| 分支 | `main` |
| HEAD | **`30d67d0`**（`fix: harden S3 plan and video cleanup`）—— **未变** |
| 提交 / 推送 | **无** |
| stash / checkout / reset | **无** |
| 已修改（未提交） | `main.js` +135/−0 · `preload.js` +10/−0 · `store.js` +83/−1 · `video-cache-cleanup.js` +376/−31 · `video-source.js` +26/−1 · `index.html` **+374/−317** · `caption-save-final.test.js` +43/−0 · `video-cache-cleanup.test.js` **+1272/−458** |
| 未跟踪 | `electron/manual-video-cleanup.js` · `tests/manual-video-cleanup.test.js` · 任务书 R1/R2 · M4 实施报告 · 本报告 |

> ★ `tests/manual-video-cleanup.test.js` 与 `electron/manual-video-cleanup.js` **至今未被 Git 跟踪**
> —— 这是上一轮手动清理任务的遗留状态，本轮**未做任何 Git 写操作**（用户明令不得提交）。

---

## 八、是否存在尚未解决的问题

**功能性缺陷：0。** 以下为**非缺陷**的说明与待用户裁定项：

| # | 项 | 说明 |
|---|---|---|
| N-1 | `tests/manual-video-cleanup.test.js` 与 `electron/manual-video-cleanup.js` 未纳入 Git | 上一轮遗留。本轮禁止 Git 写操作，**未处理**。建议后续单独授权提交 |
| N-2 | 未做 Electron 真机点检 | UI 逻辑已用 DOM stub 实跑验证（147 项），但**仍建议用户在真机确认一次**页面观感与按钮布局 |
| N-3 | `videos/` 目录在本机尚不存在 | 符合设计（只有用户点「保留录屏」才创建）。主进程按白名单构造并创建，不影响功能 |
| N-4 | 全量套件仍有 **66 条既有失败** | **与本任务无关**（`store` 的 better-sqlite3 ABI 135 vs 137、小红书 / ProductHunt 发布器、oauth 剪贴板等）。A/B 对照已证明本轮**零新增** |
| N-5 | `lstat`↔`unlink` 存在 TOCTOU 窗口 | 生产模块已压缩但**不声称消除**（沿用上一轮设计，本轮未改动后端） |

---

## 九、最终确认（逐条回答用户要求）

### ✅ 1. 现在是否只有一个视频清理入口？
**是。** 左侧导航中 `cfgNavJump('cfg-sec-cache')` 恰好 **1 处**；「手动清理」导航项已整行删除（`>手动清理<` 0 命中）。

### ✅ 2. 是否只有一个清理按钮？
**是。** 分区内含 clean 的 `onclick` 调用 **1 处**（`cfgVideoCleanAskConfirm()`）；旧的三组清理按钮（recorder / final / finalAssets）已全部删除。

### ✅ 3. 是否只有两个文件夹打开按钮？
**是。** 含 OpenFolder 的 `onclick` 调用 **2 处**：`cfgVideoOpenFolder('retainedVideos')`（打开 videos 文件夹）与 `cfgVideoOpenFolder('savedVideos')`（打开 saved-videos 文件夹）。

### ✅ 4. 是否彻底删除了重复的手动清理页面？
**是。** `cfg-sec-manual-cleanup` 分区 DOM **0 命中**；`cfgManual*` 相关标识 **185 处全部删除**（0 命中）；旧 temp 缓存 UI 与「字幕与静帧孤儿文件」分区同样彻底删除（**不是** `display:none`、**不是**注释保留 —— 已用「旧 id 必须 `indexOf(...) === -1`」的正向断言防止假性隐藏）。

### ✅ 5. 原有清理安全机制是否完整保留？
**是，完整保留。**
- `electron/manual-video-cleanup.js` **字节级未改**（SHA-256 与任务开始时一致）
- 引用保护 / 文件身份保护 / 路径 realpath + 逐级组件校验 / Token 化删除授权 / 数据库一致性 / Fail-closed / 用户确认后执行 / 失败准确反馈 —— **全部由主模块执行，Renderer 无法绕过**
- 未使用 `fs.unlink` 替代安全流程；Renderer 只提交 token（实测 `["TOK_A","TOK_B"]`）；token 一次性 + TTL 生效；受保护文件零删除（独立 E2E 48/48）；取消确认不删除
- 清理范围严格限定 `videos/` + `saved-videos/`；`work-videos/` 与任何 `temp/` 目录零误删（E2E C1/C2 实测）

---

## 十、过程要点（一页速览）

1. **事实核实**：发现「视频缓存管理」实际管理的是 **temp 目录**，而「手动清理」管理的正是用户要的两个文件夹；「字幕与静帧孤儿文件」**无独立目录**（与 final 同目录）—— 按用户要求以真实目录为准，删除该虚构分区。
2. **设计裁定**（问过用户 3 个问题后确认）：以 `manual-video-cleanup.js` 为唯一后端；旧 temp 缓存 UI 全部从页面移除但后端不动；逐文件勾选改为统一清理。
3. **★ 关键裁定**：任务书 R1 存在**逻辑互斥**（M4 正确停手并如实上报）—— M4-1 的测试文件把用户要求删除的 DOM id 与文案写成了断言，且模块顶层 `throw`。M3 亲自复核 29 处冲突断言的精确边界后，签发任务书 **R2** 受控放宽，并限定「仅改渲染层 UI 契约断言、后端断言一条不动」。
4. **中断与续接**：M4 第二轮**因 Token Plan 上限中断**，但 `index.html` 改动已成功落盘并通过 M3 全部验收；M3 续派 M4 完成测试收尾。
5. **不采信自报**：M3 建立 4 套独立验收脚本（147 项 + 207 指纹），全部正向与反向验证，并做了 A/B 对照证明零新增回归。
