# ROKIT-MANUAL-CLEANUP-M3-RESUME-PLAN-001 · 手动清理接续方案（M3 调查 + 计划）

- 日期：2026-12-15
- 会话：`rokit-dd`（M3 协调）
- 根会话授权：正式启动 Rokit 设置中的「手动清理」功能开发；授权 M3/M4 正常开发工作（源码/测试/配置/文档修改、常规测试构建修复）；真实用户数据删除、批量清理生产数据、正式发布、Git 破坏性操作 需单独确认。
- 范围裁定（用户已选）：**临时缓存层 + `saved-videos/`**

---

## 0. 结论摘要

「手动清理」**不是从零开发**。设置页入口、后端安全内核、IPC、前端 UI、96 条测试**均已存在**。真正的断点有三个：

| # | 断点 | 事实 |
|---|---|---|
| **B-1** | 配音成品组（final）**一条都删不掉** | `video-cache-cleanup.js:402-408` 的 L2-1 闸门要求 `verdict.referenceSourcesComplete === true`；该标志恒 false（`store.js:4259-4260`），根因是 `pubs` 表缺 `video_path` 列（`store.js:4099-4122`，P1-2 未实施）+ 活动资产未注入（`main.js:83-90`、`video-temp-cleanup.js:192`，P1-4 未实施） |
| **B-2** | **字幕与关联资源完全不在清理范围** | `FINAL_VIDEO_PATTERN`（`video-cache-cleanup.js:32`）只匹配 `final-*.mp4`；`sub-*.ass` / `frz-*` 从不被扫描、不发 token、不删除 |
| **B-3** | `saved-videos/` 不可清理，且缺「用户主动保存」标记 | `savedVideo:` 前缀全仓 0 命中；GPT 裁定 Q8 要求复用 `settings_kv`，不新增表 |

---

## 1. 现有实现盘点（已实现并经过测试）

### 1.1 设置页入口（已存在，无需新建）

| 项 | 位置 |
|---|---|
| 导航项「🧹 视频缓存管理 / 录屏 · 合成成品」 | `index.html:2294` |
| 分区容器 `#cfg-sec-cache`，标题「🧹 视频缓存管理」 | `index.html:2408`、`:2410` |
| 扫描按钮 / 状态 | `cfgCacheScanBtn` `:2415`、`cfgCacheScanStatus` `:2416` |
| recorder 组 | `cfgCacheGroupRecorder` `:2419`、`cfgCacheOpenRecorder` `:2422`、`cfgCacheCleanRecorder` `:2423`、`cfgCacheRecorderStat` `:2424`、`cfgCacheRecorderReasons` `:2426` |
| final 组 | `cfgCacheGroupFinal` `:2429`、`cfgCacheOpenFinal` `:2432`、`cfgCacheCleanFinal` `:2433`、`cfgCacheFinalStat` `:2434`、`cfgCacheFinalReasons` `:2436` |
| 二次确认框 | `cfgCacheConfirm` `:2440`、`cfgCacheConfirmText` `:2441`、`cfgCacheConfirmCancel` `:2443`、`cfgCacheConfirmOk` `:2444` |
| 结果区 | `cfgCacheResult` `:2448` |
| 前端状态 | `__cfgCacheState` `:3403-3419`；原因中文映射 `__cfgCacheReasonLabels` `:3430-3451`；`textContent` 渲染 `__cfgCacheSetText` `:3459-3464`；确认快照失效 `__cfgCacheInvalidateConfirm` `:3469-3478` |
| 自动扫描触发 | `index.html:3337` |

### 1.2 后端 / IPC / preload（已存在）

- `electron/video-cache-cleanup.js`（820 行）：`GROUP_KEYS = ['recorder','final']` `:38`；`RECORDER_VIDEO_PATTERN` `:31`；`FINAL_VIDEO_PATTERN` `:32`；`SIDECAR_SUFFIX` `:33`；`TOKEN_TTL_MS` `:35`；`MAX_PURGE_TOKENS` `:37`；token 机制 `:178-200`/`:648-655`；`classifyFinalVerdict` `:395-430`；组级 fail-closed `:470-542`；删除前身份复核 `:56-102`/`:216-237`/`:688-695`；sidecar 处理 `:731-754`。
- `electron/main.js:6455-6546`：`video-cache:scan` / `video-cache:open-folder` / `video-cache:purge`；错误码收敛 `:6464-6471`；服务工厂 `:68-95`。
- `electron/preload.js:245-254`：窄 API `videoCacheScan` / `videoCacheOpenFolder` / `videoCachePurge`（**不透传 dryRun**）。
- `electron/paths.js:27-37`：`RELATIVE_DIRS` 九类目录唯一真源。

### 1.3 媒体实体模型（源码事实）

| 资产 | 目录 | 命名 | 关联 |
|---|---|---|---|
| 手动录屏（临时） | `temp/videos/recorder/` | `<hex24>.<ext>`（`ai-demo.js:26-28,83-87`） | sidecar `<video>.meta.json` |
| 手动录屏（用户保留） | `videos/` | 同 basename，重名 `-1/-2` | **永不清理** |
| 配音成品 | `temp/videos/final/` | `final-<stamp>.mp4`（`caption-burn.js:293-294`） | `finalVideo:<workId>` 映射（`store.js:183`） |
| 字幕（烧录用临时 ASS） | `temp/videos/final/` | `sub-<stamp>.ass`（`caption-burn.js:307`） | **同 stamp** |
| 冻结静帧 | `temp/videos/final/` | `frz-<stamp>-<i>.<ext>`（`caption-burn.js:325`） | **同 stamp** |
| 配音分段 wav | `temp/voices/` | `voice-<stamp>-<i>.wav`（`caption-burn.js:343`） | 同 stamp；**已被自动清理 `ai-voice-cleanup.js:99-127` 的 `voice-*.wav` 模式覆盖 ⇒ 手动侧不重复实现** |
| 用户保存成品 | `saved-videos/` | 源 basename + `.mp4`（`video-source.js:524-601`） | 唯一写入方 = 「保存视频」流程 |
| 发布归档 | `work-videos/` | 同 final basename | **永不清理** |

`stamp = Date.now() + '-' + Math.random().toString(36).slice(2,8)`（`caption-burn.js:293`）—— **视频与字幕/静帧的唯一关联手段就是 stamp，无字段、无表、无映射**。

字幕是**烧录进视频**的（`caption-burn.js:436-439` ffmpeg subtitles 滤镜），正常流程下 `sub-*.ass` 在 ffmpeg 成功后被自清（`caption-burn.js:297-299, 493`），异常中断才会残留。

---

## 2. 清理范围裁定

**可删除**：
```
temp/videos/recorder/   手动录屏缓存（已实现）
temp/videos/final/      配音成品（被闸门封死）+ 字幕/静帧（本次新增）
saved-videos/           用户保存成品副本（本次新增，需 savedVideo: 标记前置）
```

**永不删除**（硬约束，任何阶段不得越界）：
```
videos/  work-videos/  voice-profiles/  temp/videos/source/  temp/videos/work/
```

---

## 3. 实施路线（阶段划分与硬顺序）

> 硬红线（S2-B §7.0.2 + `GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md:711`）：
> **G-1~G-5 全部通过前，P1-2 不得进入可能使 `sourcesComplete` 变为 true 的实施阶段。**
> 另：**禁止**由 `references.length === 0` 推导 `referenceSourcesComplete`（`store.js:4280-4281`、`:4399-4402`）。

| 阶段 | 内容 | 执行者 | 风险 | 前置 |
|---|---|---|---|---|
| **M4-1** | 字幕与关联资源清理：final 组联动删除 `sub-<stamp>.ass` / `frz-<stamp>-*`；新增孤儿字幕/静帧清理项 | M4 | 低（不触碰 `sourcesComplete`） | 无 |
| **M4-2** | `savedVideo:` 标记落地（`settings_kv` 前缀，Q8）+ `saved-videos/` 清理组 | M4 | 中 | M4-1 完成 |
| **M4-3** | O-1 / O-2 / O-3 三份**专项只读分析**（G-2/G-3/G-4） | 调查员 → M3 写报告 | 无（只读） | 无 |
| **M4-4** | 按分析结论修复 O-1/O-2/O-3 + 缺口 B（store 侧 `path.resolve('')` 空路径守卫） | M4 | 中 | M4-3 完成 |
| **M4-5** | P1-4：活动资产枚举接线（`main.js:83-90`、`video-temp-cleanup.js:192` 注入 `listInternalAssets`） | M4 | 低（`sourcesComplete` 仍 false，不翻转） | M4-4 完成 |
| **M4-6** | P1-2：`pubs` 表 v13 加 `video_path` + 停止级联删除（Q1/R16） | M4 | **高**（这是让 `sourcesComplete` 可能变 true 的最后一步） | M4-4 + M4-5 完成 |
| **M4-7** | P1-3：自动/手动 `final` 正则单一真源（R15） | M4 | 低 | 可与 M4-6 串行收尾 |
| **M4-8** | 全量回归 + M3 独立复核 + 交付报告 | M3 | — | 全部完成 |

**并行安排**：M4-1 / M4-2 与 M4-3 的只读分析可并行（前者改 `video-cache-cleanup.js` + `index.html`，后者只读 `store.js`，无文件冲突）。

**明确不做**（本轮）：
- P3 系列（`unlinked-videos/`、转移而非删除、`savedVideo:` 全量语义）—— 依赖 U-A 裁定
- P2-1（删除侧改调统一判定）—— 超出本轮手动清理范围，另案
- 周期/启动时成品回收 —— 属自动清理侧
- 孤儿 sidecar 清理 —— 首版范围外，UI 已明示
- 真实用户数据 / 生产环境清理 —— **需单独确认**

---

## 4. 阶段任务书（详细接口约束见各次 SendMessage 派发）

### M4-1 字幕与关联资源清理

- **READ_FILES**：`electron/video-cache-cleanup.js`、`electron/video-temp-cleanup.js`、`electron/paths.js`、`electron/caption-burn.js`、`electron/main.js`（IPC 段）、`electron/preload.js`、`index.html`（分区 + 脚本块）、`tests/video-cache-cleanup.test.js`
- **WRITE_FILES**：`electron/video-cache-cleanup.js`、`index.html`、`tests/video-cache-cleanup.test.js`
- **FORBIDDEN_FILES**：`electron/store.js`、`electron/ai-voice-cleanup.js`、`electron/paths.js`、`Reports/**`、`.claude/**`、任何真实 userData/数据库
- **必须满足**：
  1. stamp 关联：解析 `final-<stamp>.mp4` 得到 stamp；同根匹配 `sub-<stamp>.ass`、`frz-<stamp>-*`；**不得使用前缀模糊匹配**（`sub-` 与 `sub-<stamp>` 必须精确）
  2. final 组 purge 时，主视频删除成功后删除其关联资源；关联资源删除失败 → 记入 `items[]` 且 `failedCount` 递增，**不得静默**
  3. 孤儿资源（同 stamp 的 `final-*.mp4` 不存在）→ 可单独清理
  4. 新增扫描面**只能落在已有白名单根 `temp/videos/final`** 内；不得新增白名单根
  5. 沿用既有全部安全约束：token 化（内存、10 分钟 TTL、一次性、上限 500）、`lstat`+`realpath`+逐级路径组件检查、身份比对（size+mtime+ino）、错误只回传错误码、组级 fail-closed
  6. `temp/voices/voice-*.wav` **不做**（自动清理已覆盖，避免混淆两套机制）
  7. UI：final 组展示「关联字幕 N 个 / 关联静帧 N 个」，孤儿资源单列；清理结果如实反映联动删除数量
  8. 不得放宽既有闸门、不得修改 `store.js`、不得让 `sourcesComplete` 有任何变化
- **测试要求**：关联删除、孤儿清理、stamp 精确匹配边界（含 `sub-<stamp2>.ass` 不得被 `sub-<stamp>` 误伤）、关联资源删除失败反馈、token 机制不变、既有 96 条用例全绿
- **停止条件**：改完 → 报告变更路径 + 测试结果 → **停下等 M3 复核**，不得继续下一阶段

### M4-2 `savedVideo:` 标记 + `saved-videos/` 组

**已核实的事实基础（M3 逐行核实）**：

| 事实 | 证据 |
|---|---|
| `saved-videos/` 的**唯一**写入方 = `caption:save-final` IPC 处理器 | `video-source.js:531-601`；渲染层入口 `index.html:15031-15048` `window.saveFinalVideo()` |
| 复制成功的确切代码行 | `video-source.js:587` `fs.copyFileSync(resolved, dest)` |
| 文件名取用户提供的 basename（`defaultPath`），无扩展名补 `.mp4`，同名加 `-1/-2` | `video-source.js:563-584` |
| **`finalVideo:` 映射的白名单只有 `temp/videos/final` 与 `work-videos`** ⇒ **`saved-videos/` 从不被任何映射引用** | `main.js:2135-2136` + `resolveFinalVideoFile` `main.js:2109-2130` |
| ⇒ 删除 `saved-videos/` 里的副本**不会**让 `finalVideo:` 映射悬空 | 同上 |
| 既有锁定用例 9 条 | `tests/caption-save-final.test.js`（含「saved-videos/ 不在 AI 语音清理范围」`:182`） |
| KV 接口齐备 | `store.js:3982` `upsertSettingKv` / `:3993` `getSettingKv` / `:4002` `deleteSettingKv` / `:4016` `_listSettingKv(prefix)` |

**设计**：

1. **标记写入（唯一写入点）**：`video-source.js:587` 复制成功后，写 `store.upsertSettingKv('savedVideo:' + <key>, <JSON 字符串>)`。
   - `<key>`：建议 `savedVideo:` + 规范化绝对路径的 sha256 hex（避免 Windows 路径含 `\`、`:` 直接作键；`_listSettingKv` 用 `LIKE 'savedVideo:%'` 扫描，与键格式无关）。
   - value：JSON 字符串，含 `path` / `bytes` / `mtimeMs` / `savedAt`。
   - **不得**复用 `finalVideo:` 前缀（那套有独立的 S3-M1 写入断言与生命周期）。
2. **读取**：清理服务新增注入依赖 `listSavedVideoMarkers()`，返回 `[{path, bytes, mtimeMs}]`（与 `listInternalAssets` 同款注入模式，`main.js:79-81`）。
3. **清理规则（新 group `saved`，白名单根 = `saved-videos/`）**：
   - **有** `savedVideo:` 标记 **且** 指纹（size + mtimeMs）与当前文件一致 ⇒ 可删。
   - 无标记 ⇒ **受保护**，原因码 `no-saved-marker`（无法证明是 Rokit 保存的产物，fail-closed）。
   - 有标记但指纹不符（文件被改过/替换过）⇒ **受保护**，原因码 `saved-marker-stale`。
   - 标记存在但文件已不存在 ⇒ stale 标记，**只统计不删**（与既有孤儿 sidecar 首版口径一致）。
   - 无论如何都要再查一次作品/计划/发布引用（虽然按事实它们从不指向 `saved-videos/`，仍做防御）。
4. **删除成功后**：物理删除对应 `settings_kv` 标记（遵循项目「不引入『空串代表清除』的语义」约定，`main.js:2196`）。
5. **UI**：设置页新增分组「用户保存成品」，展示数量/大小；无标记与指纹不符的文件单独显示为「受保护」并给出原因。

**WRITE_FILES（建议）**：`electron/video-source.js`、`electron/video-cache-cleanup.js`、`electron/main.js`、`electron/store.js`（仅新增一个公开的 `listSavedVideoMarkers()` 包装，优先复用既有 `upsertSettingKv`/`deleteSettingKv`）、`index.html`、`tests/caption-save-final.test.js`、`tests/video-cache-cleanup.test.js`。

**测试要求**：
- 保存成功后**确实写入了标记**（读 `settings_kv` 断言）。
- 标记内容含 path/bytes/mtimeMs，且与磁盘实际一致。
- 有标记 + 指纹一致 ⇒ 可删，文件真的从磁盘消失，标记同步清除。
- 无标记 ⇒ 受保护，`eligibleCount` 不含它。
- 指纹不符（改文件大小/时间）⇒ 受保护。
- 既有 `tests/caption-save-final.test.js` 9 条**全部保持通过**。
- 既有 `tests/video-cache-cleanup.test.js` 96 条**全部保持通过**（新增分组后 `GROUP_KEYS` 扩展处每处都要同步）。

### M4-5 · P1-4 活动资产枚举接线（**改动极小，风险低**）

**事实**：`assessFinalVideoCleanup(videoPath, opts)` 在 `store.js:4317` 已把 `opts` **原样透传**给 `collectAssetReferences(videoPath, opts)`（`:4231` 读 `opts.listInternalAssets`）⇒ **store 侧无需任何改动**，只需调用方把枚举器放进 `opts`。

| 位置 | 现状 | 改法 |
|---|---|---|
| `main.js:83-90`（手动侧 `assessFinalVideo`） | `store.assessFinalVideoCleanup(filePath, { managed: true })` | 改为 `{ managed: true, listInternalAssets: <本文件 `:79-81` 已注入的那个函数> }` |
| `video-temp-cleanup.js:192`（自动侧） | `store.assessFinalVideoCleanup(filePath, { managed: true })` | 同样注入 `listInternalAssets`（自动侧需自行 `require('./video-source')` 或经 `opts` 注入） |

**R17 红线**：自动侧与手动侧**必须注入同一个枚举器**，否则两套机制的保护输入不等价（历史裁定 R17：「不得仅因共用判定函数就宣称安全能力一致」）。

**安全性**：本阶段单独落地时，`available.pubs` 仍为 false（P1-2 未做）⇒ `sourcesComplete` 仍恒 false ⇒ **不翻转任何行为**。

**WRITE_FILES**：`electron/main.js`、`electron/video-temp-cleanup.js`、（如需）`tests/video-temp-cleanup.test.js`、`tests/video-cache-cleanup.test.js`。
**测试**：断言两侧调用 `assessFinalVideoCleanup` 时**都带了 `listInternalAssets`**（可用注入 spy 断言参数）；断言注入后 `available.active` 变 true 且活动资产命中的视频被保护。

### M4-6 · P1-2 `pubs.video_path` 落列（**最危险阶段**）

> ⚠️ **必读**：`Reports/ROKIT-CLEANUP-S3-P1-2-DESIGN-REVISION-001.md` —— 本阶段**不能**按旧报告描述实施，否则 final 组仍解封不了。

**真实范围**（旧报告有误，以设计修订报告为准）：
- ✅ 读侧 `row.video_path` **早已实现**（`store.js:4209`）⇒ 不需重写。
- ✅ 「停止级联删除」**已完成**（`store.js:1560`，提交 `30d67d0`）⇒ 不需再做。
- ❗ 新增：**空值语义调整**（`store.js:4210-4214`）—— 这是解封的**真正必要条件**。
- ❗ 新增：**迁移回填**（可选但推荐）。

**改动清单**：
1. **迁移**：SQLite `ALTER TABLE pubs ADD COLUMN video_path TEXT NOT NULL DEFAULT ''`（v13）；JSON 兜底模式同步（`addPub` 写出的行对象带 `video_path` 字段）。
   ⚠ `_pubsVideoPathAvailable()`（`:4099-4122`）**两种模式的探测口径不同**，迁移必须两种模式都做。
2. **写入穿线**：`store.addPub()` 的 `INSERT`（`:1678`）与 `UPDATE`（`:1643`）都是**显式字段列表** ⇒ 必须两处都加 `video_path`；UPDATE 语义应为**既有值优先**（与 `batch_id` 等稳定身份字段一致），避免 pending→ok 状态更新把路径洗空。
   写入来源：计划执行器已持有 `finalVideoPath`（`plan-github-executor.js:389-401`）；手动发布（`pubs:add` IPC，`main.js:1530`）需渲染层带上当前成品视频路径。
3. **空值语义调整**（★）：`store.js:4210-4214` 改为
   - `video_path` 为空 ⇒ **不是引用，跳过，不置 `unconfirmed`**（与 plan 来源 `copy[平台].videoPath` 语义同族）；
   - `video_path` 非空但非法（纯空白 / 非字符串）⇒ 仍 **fail-closed**（置 `unconfirmed = true`）。
   > 该调整**不违反**红线「禁止由 `references.length===0` 推导 `referenceSourcesComplete`」—— 它改的是「空值是否构成不确定」，不是从引用条数推导完整性。
4. **迁移回填**（推荐）：迁移时对已存在的每条 pubs 行，若其 `work_id` 有 `finalVideo:<workId>` 映射 ⇒ 把该映射值写入 `video_path`（**过保护**方向，安全）。
   ⚠ 这是对既有用户数据的一次性写入（仅新列，不触碰任何媒体文件）⇒ 派发时需明确授权。

**测试**：见设计修订报告 §5 的 P12-T1..T9。

### M4-7 · P1-3 `final` 正则单一真源（R15）

**现状分歧**：
- 自动侧 `video-temp-cleanup.js:55`：`/^final-[\w-]+\.mp4$/i`
- 手动侧 `video-cache-cleanup.js:32`：`/^final-[^\\/:*?"<>|]*\.mp4$/i`

⇒ 同一文件被两侧判定不一致（自动侧**不**匹配含中文/空格的名字，手动侧匹配）。

**要求**：
1. 提取到**单一真源**（建议新建极小模块 `electron/final-video-naming.js`，导出 `FINAL_VIDEO_PATTERN` + stamp 解析函数；`caption-burn.js:293-294` 是命名的产生处，可作口径依据）。
2. 两侧 `require` 同一常量，**不得各自硬编码**。
3. 统一后的模式必须**排除路径分隔符与 Windows 非法字符**（防路径穿越），并对「中文 / 空格 / 特殊字符」有一致判定。
4. **不得**因统一而放宽任何一侧的安全检查（两侧的白名单根、符号链接拒绝、身份比对等保持各自独立）。
5. 测试须覆盖：中文名、空格名、特殊字符名、大小写、`final-.mp4`（空 stem）、路径穿越形态。

---

## 5. 验收标准（最终交付必须满足）

1. **正确识别**：手动录屏、配音成品、字幕与关联资源、用户保存成品，四类各自准确入组；`videos/`、`work-videos/`、`voice-profiles/`、`temp/videos/{source,work}/` **零误删**（用「文件仍存在」断言，不接受只断言 UI）。
2. **字幕两种情况**：开启字幕 → 删成品时关联字幕一并删；未开启字幕 → 不产生误删、不产生虚假计数。
3. **失败反馈**：任一删除失败 → 结果区明确显示失败项与原因码；`removedCount`/`failedCount`/`bytesFreed` 与实际磁盘一致。
4. **数据一致性**：删除中断不产生「DB 有记录但文件已删」的错配；`savedVideo:` 记录与文件状态同步。
5. **展示真实**：数量与大小以实际文件为准；孤儿资源、关联资源分别计数。
6. **测试证据**：目标测试文件与回归套件**实际执行**，给出通过/失败数字（不接受「用例存在」作为通过证据）。
7. **自动/手动边界清晰**：两套机制不混淆，各自触发路径与保护规则保持独立。

---

## 6. 测试执行

```
cd C:/workspace/rokit/ai-launch-master
npx vitest run tests/video-cache-cleanup.test.js --reporter=basic
npx vitest run tests/video-cache-cleanup.test.js tests/video-temp-cleanup.test.js \
  tests/p03-final-video-cleanup-gate.test.js tests/p11-collect-asset-references.test.js \
  tests/p02-delete-side-fail-open.test.js tests/work-video-reclaim.test.js \
  tests/ai-voice-cleanup.test.js tests/pubs-survive-work-delete.test.js --reporter=basic
```

**M3 已实测**：`npx vitest run tests/video-cache-cleanup.test.js` → **96 passed / 96**（2026-12-15 18:27，耗时 630ms）。测试执行权限在本会话可用；`%TEMP%` 可写（`vit.err.log` 记录的 EPERM 未复现）。

---

## 7. 历史遗留与矛盾（供 M4 不要踩坑）

- 历史文档 `ROKIT-MANUAL-CLEANUP-001/002/003/S1.5` 的「已完成 / final 可删」结论**已被后期 L2-1 闸门推翻**，其行号引用**全部漂移**（`PROGRESS-AUDIT-001.md:301` D-3）。
- `reference-sources-incomplete` 这个原因码在 001/002/003/S1.5 四份历史文档中 **0 命中** —— 它是 S3 阶段新增的。
- `tests/video-cache-cleanup.test.js:93-100` 的 `eligibleVerdict()` 是 stub，恒返回 `referenceSourcesComplete: true` ⇒ **final 组「可删」路径在生产不可达，也无测试钉住**。任何让 final 真正可删的改动，必须补真实 store 场景的测试。
- 自动侧与手动侧**共用** `store.assessFinalVideoCleanup()` 与 `store.collectAssetReferences()`，但目录、正则、删除内核、IPC、token 各自独立 —— 保持这种分离。
- `electron/recorder.js` 是死模块（无调用方），其 `rec_*` 命名不匹配 `RECORDER_VIDEO_PATTERN` —— 不要动它，也不要把它当清理目标。

---

*本文件由 M3 编写，M4 只读不改。M3 保留全部报告与验收职责。*
