# ROKIT-MANUAL-CLEANUP-003 · 资产生命周期问题收敛与实施路线图

- 日期：2026-12-07
- 阶段：第三阶段 **第一步**（只读：建立问题总清单、核对证据、依赖关系与实施路线图）
- 执行方式：M3 审查员（m3-reviewer）+ 主会话独立复核全部关键结论
- 仓库：C:/workspace/rokit
- **本轮未修改任何代码，未启动 M4 实施**

> **本轮最重要的三个新发现**
> 1. **删除作品时是「直接删除」而非「转移到未关联目录」** —— `main.js` 的 `deleteWorkAndReclaimVideo` 在无其它引用时调用 `_safeUnlinkManagedArchive` 执行 `fs.unlinkSync`，与用户规则「应转移到未关联最终视频目录，而不是直接删除」**直接冲突**。
> 2. **`pubs`（发布记录）表根本没有本地视频路径列** —— 只有 `video_id`（平台侧 videoId，如 YouTube videoId）。因此「发布记录引用」**当前在数据层面无法表达**，规则 D/R2 的修复必然涉及**数据库结构变更**。
> 3. **`settings_kv` 已是理想的持久化载体** —— `store.js:3424` 的 `upsertSettingKv` / `3462` 的 `_listSettingKv(prefix)` 支持前缀扫描，SQLite 与 JSON 双模式均可用。规则 A/D 所需的「用户主动保存」标记**无需新建表**即可落地。

---

## 1. 当前 Git 基线

| 项 | 值 | 取证 |
|---|---|---|
| branch | main | git rev-parse --abbrev-ref HEAD |
| HEAD | 1368642db3ca73d206cd10f420ba5577e9e8ecaa | git rev-parse HEAD |
| status 总条目 | **106** | git status --porcelain=v1 计数 |
| staged | **0** | git diff --cached --name-only |
| modified | **40** | git diff --name-only |
| untracked | **106** | git status 中 ?? 计数（含 Reports/） |

> 与第二阶段基线一致（106 条）⇒ 前两阶段未产生任何工作区副作用。

### 1.1 相关生产文件 SHA256（本轮重新计算）

| 文件 | SHA256 |
|---|---|
| electron/main.js | 1CE603681D9843CCBAA64C2112DD81A17A5A0B326C3594D54C323E1953D6DE7A |
| electron/preload.js | FCC8C95FCBC9585358E293EBAA564F705544AA273B30B76037722914AFC39289 |
| electron/paths.js | F4BA1667BD658D0492F7FC7DA5A936747838101ADBE396C3266200BA38099C2D |
| electron/video.js | A7A521819D3D85B42EF4A0D21911F537C84A511D7528D4BD4CC3F72A4DBA59C6 |
| electron/video-temp-cleanup.js | 919EA77AF39A7BFDB21F1F61EE3F4C581DAB6F08766C4756369AE56CBB88D1D4 |
| electron/video-cache-cleanup.js | F6B126204DE572CE6B27099F8AFD800A6CB5692A37F1E8FE839DE198E21DAC54 |
| electron/video-source.js | 33AF88162A98211977E1E0DB890F15ED71A9C6E3FCF7A8D39CD1F58A610AF67F |
| electron/ai-demo.js | 2D07D3D4049C7638441600FA5E6E16B535A4E28A2ED24DD0413ACFE525D73C2C |
| electron/ai-voice-cleanup.js | DC5CE8F826865D01D7AF310D114C87929DC264D26876D3DA97C96E5614E327B0 |
| electron/store.js | DED7659A5C8B1EBF73B4996DDC7A7712CFCCE6CAFC8111F253BA44CBAB731E9F |
| electron/caption-burn.js | 1198C207FFA61A339BDAF765A3BCC6087770E13915DD050B40CD6D8018796E69 |
| electron/recorder.js | C9AC33929B0BD971F8FD6AE38330B8004520C7AC6A553223A5D248E6D6337EC8 |
| electron/plan-ipc.js | 08044DB45FEB0E2EE3F8402C5A788ED1187D3256D164C26579AED7508ED5EC9E |
| electron/plan-scheduler.js | 0174DF4627F24BD49D78AD86CD7922D91ED39B5EAE4B6C05EDC17E070CD95D3D |
| electron/plan-youtube-executor.js | 9333CC3F0FA2FD0B126C970D7B1A2A2BC2D46F8C0DC3D03629AC5DCCC865E79A |
| electron/plan-wechat-executor.js | 6AEC31611B558C511F32CC3630E67538D54A2AA921926E7247A1B80CF1436A26 |
| electron/plan-github-executor.js | 3914778164560455E18A8286CCBAEF35039EAE0DB508AE387C31ABA30E1498F1 |
| index.html | 1ACB4AAE6BD7990C49E911535661E0159B81222D84761DC5FF139E26F9DE1AF6 |

> 与第一、二阶段哈希逐字一致 ⇒ 三轮审计期间无生产文件被改动。

---

## 2. 第二阶段 10 条结论逐项复核

| # | 第二阶段结论 | 复核 | 证据 / 修正 |
|---|---|---|---|
| 1 | 用户主动保存的视频缺少可靠持久化标记 | 成立 | `video-source.js:531-600` 的 `caption:save-final` 只 `fs.copyFileSync` + 返回路径，**无任何 `upsertSettingKv`**；全仓库无 `userSaved` / `savedByUser` / `isUserSaved` 状态字段（唯一命中是 `video-temp-cleanup.js:22` 注释） |
| 2 | 最终视频引用判定未完整纳入发布记录 | 成立，且原因已查明 | `store.js:3486-3540` 的 `_collectPlanVideoReferences` 只遍历 `listPlanTasks()` + `listAllPlanStages()`。**根因**：`pubs` 表（`store.js:218-222` + v6/v12 迁移 `store.js:366-371,567`）只有 `video_id`（平台侧 videoId），**无本地文件路径列**，数据层面无法表达 |
| 3 | 计划任务发送成功后的视频归档逻辑缺失 | 成立 | `plan-youtube-executor.js` / `plan-wechat-executor.js` / `plan-github-executor.js` / `plan-scheduler.js` / `plan-ipc.js` 全量 grep `archive` / `workVideo` / `finalVideo` 均为 **0 匹配** |
| 4 | 删除作品后的最终视频归属处理不完整 | 成立，且比第二阶段判断更严重 | `main.js:2728-2810` 的 `deleteWorkAndReclaimVideo`：无其它引用时调用 `_safeUnlinkManagedArchive` 内部 `fs.unlinkSync` **直接删除**（`main.js:2713`）。与用户规则「转移到未关联目录」**直接冲突** |
| 5 | 未关联最终视频的自动清理逻辑缺失 | 成立 | `store.js:3604-3608`：无任何映射时返回 `eligible:false`（reason「无法确认是 Rokit 管理的成品视频，保留」）⇒ `temp/videos/final/` 中的孤立 `final-*.mp4` **永远不会被清理** |
| 6 | 未保存录屏依赖 `_internalStore`，重启后保护不足 | 成立 | `video-source.js:311` `const _internalStore = new Map()`（纯内存）；`video-cache-cleanup.js:34` `FRESH_WINDOW_MS = 5 * 60 * 1000`；`:363-364` 仅 `active-session` / `recently-modified` 之外才签发删除 token |
| 7 | 异常退出后的临时音视频回收机制不完善 | 成立 | `main.js:6191-6200`（启动）与 `main.js:6757-6768`（before-quit）**只调 `cleanupAiVoiceFiles()`**；全仓库无启动/退出时调用 `videoTempCleanup` 的位置 |
| 8 | 清理界面缺少部分用户资产目录入口 | 成立 | `index.html:2419-2450` 仅 recorder/final 两组；`cfgCacheOpenFolder`（`index.html:3645-3646`）的 group 归一化写死为 `(group === 'final') ? 'final' : 'recorder'` ⇒ 其它 group 被**静默归一化**为 recorder |
| 9 | 目录分组和 IPC 设计存在兼容及安全问题 | 成立 | `preload.js:295-296` 声明 `clipboard:write` / `shell:reveal`，主进程**无 handler**（`main.js:3345` 只有 `shell:openExternal`）⇒ 悬空 API + 潜在任意路径风险 |
| 10 | 自动清理和手动清理的职责边界需要统一 | 成立 | 自动：`video-temp-cleanup.js`（作品完成时触发，判定权在 `store.assessFinalVideoCleanup`）；手动：`video-cache-cleanup.js`（设置页用户触发）。两者**共用**同一判定函数但**白名单与触发时机不同**，边界未成文 |

**复核结论**：第二阶段 10 条**全部成立**，其中第 2、4 条经本轮深挖后**根因更明确、严重度更高**。

---

## 3. 当前仍存在的问题（按 A-G 分组）

### A. 用户主动保存资产识别（6 项）

| ID | 问题 | 生产代码位置 | 状态 |
|---|---|---|---|
| A1 | 主动保存最终成品无持久化标记 | `video-source.js:531-600`（`caption:save-final`） | 未实现 |
| A2 | 主动保存标记在文件移动/复制/重命名后的一致性 | 无（标记机制不存在） | 未实现 |
| A3 | 用户删除资产后标记的清理 | 无 | 未实现 |
| A4 | 应用重启后的主动保存识别 | 依赖目录位置（`videos/`、`saved-videos/`），非状态字段 | 部分实现 |
| A5 | 保存操作失败时的恢复 | `video-source.js:583-599`：复制后校验失败返回错误，但**已复制的半成品不清理** | 存在缺陷 |
| A6 | 主动保存的手动录屏识别 | `ai-demo.js:188-193`（已在 `videos/` 即视为已保留，幂等） | 已实现（目录即状态） |

### B. 最终视频引用关系（7 项）

| ID | 问题 | 生产代码位置 | 状态 |
|---|---|---|---|
| B1 | 作品引用 | `store.js:3568-3574`（`_listSettingKv('finalVideo:')`） | 已实现 |
| B2 | 计划任务引用 | `store.js:3486-3540`（`_collectPlanVideoReferences`） | 已实现（多平台） |
| B3 | 发布记录引用 | `pubs` 表无本地路径列（`store.js:218-222,366-371`） | **未实现（数据层不可表达）** |
| B4 | 编辑流程引用 | `video-temp-cleanup.js:159-167`（`protectPaths` 当前会话路径） | 部分实现（仅内存态） |
| B5 | 其他业务引用（公众号草稿 `finalVideo:draft_*`） | `store.js:3568-3574`；draft 单独识别于 `video-cache-cleanup.js:404` | 已实现 |
| B6 | 多作品共用同一视频 | `main.js:2617-2640`（`_collectVideoMappingOwners`） | 已实现（删除路径）；**清理路径仅取首个**（`store.js:3574` push 首个匹配即返回） |
| B7 | 删除作品后剩余引用的重新判定 | `main.js:2744-2753` | 已实现（删除时重查）；但**与用户规则冲突**（见 D2） |

### C. 最终视频归档（7 项）

| ID | 问题 | 生产代码位置 | 状态 |
|---|---|---|---|
| C1 | 即时发布成功后的归档 | `main.js:2375-2520`（`archiveFinalVideoForWork`） | 已实现（SHA-256 去重、失败不删源） |
| C2 | 计划任务发送成功后的归档 | plan executor grep 0 匹配 | **未实现** |
| C3 | 计划等待/执行/失败/重试期间的保护 | `store.js:3628-3636`（failed 也算未完成） | 已实现 |
| C4 | 转移失败后的恢复 | `main.js:2427-2433`（哈希失败保守放弃）、`2487-2497`（校验失败删半成品）、`2501-2511`（映射写失败源文件不动） | 已实现 |
| C5 | 原始文件与归档文件的一致性 | `main.js:2484-2496`（尺寸校验）+ SHA-256 判重 | 已实现 |
| C6 | 归档成功后业务映射更新 | `main.js:2501-2511`（`upsertSettingKv(finalVideo:<id>)`） | 已实现 |
| C7 | 重启后未完成归档的恢复 | 无持久化「待归档」状态（`state.__lastArchive` 是 renderer 内存态，`index.html:13910`） | **未实现** |

### D. 删除作品后的资产处理（6 项）

| ID | 问题 | 生产代码位置 | 状态 |
|---|---|---|---|
| D1 | 删除作品前检查所有视频引用 | `main.js:2744-2753`（`_collectVideoMappingOwners`） | 已实现（但**只查 `finalVideo:` 映射**，不含计划 `copy[].videoPath`、发布记录） |
| D2 | 无其他引用的视频移动到未关联目录 | `main.js:2792-2799` 调用 `_safeUnlinkManagedArchive` 内部 `fs.unlinkSync`（`main.js:2713`） | **未实现，且行为与规则冲突（直接删除）** |
| D3 | 仍被其他作品/计划引用的视频保留 | `main.js:2770-2781`（`owners.realWorkIds` / `draftOwnerIds`） | 部分实现（**只认映射，不认计划引用**） |
| D4 | 用户主动保存的视频不得移动到待清理目录 | `main.js:2744-2753` 限定候选为 `work-videos/` 内 ⇒ `saved-videos/`、`videos/` 天然不在范围 | 已实现（靠目录边界） |
| D5 | 状态不确定时跳过 | `main.js:2755`（store 不可用直接 return） | 已实现 |
| D6 | 移动失败时原文件和映射保留 | `main.js:2794-2800`：删除失败时**作品数据已删除、映射已清除**，只留孤儿文件 | **存在缺陷**（无法回滚已删的数据库记录） |

### E. 自动清理（8 项）

| ID | 问题 | 生产代码位置 | 状态 |
|---|---|---|---|
| E1 | 临时音频清理 | `ai-voice-cleanup.js:99-121`；触发 `main.js:6191`（启动）/ `6757`（退出）/ `index.html:15627,15665,21256`（作品完成） | 已实现 |
| E2 | 临时视频清理 | `video-temp-cleanup.js:118-180`；触发 `index.html:21267-21286`（**排在归属转正 + 归档补挂之后**） | 已实现（时序正确） |
| E3 | 未保存手动录屏按临时资产处理 | `video-cache-cleanup.js:302-345`（scanRecorder） | 已实现（5 分钟阈值） |
| E4 | 作品发布完成后的临时文件清理 | `index.html:21267-21286` | 已实现 |
| E5 | 未关联最终成品视频的清理 | `store.js:3604-3608` 返回 `eligible:false` | **未实现（永不删除）** |
| E6 | 失败/取消/重试期间的保护 | `store.js:3628-3636` | 已实现 |
| E7 | 异常退出后的遗留文件 | `main.js:6191-6200` / `6757-6768` 只清 AI 语音 | **未实现** |
| E8 | 预览与执行的一致性 | `video-cache-cleanup.js` 的 `scan`/`purge` 共用 token + identity 复核 | 已实现 |

### F. 手动清理和文件夹入口（5 项）

| ID | 问题 | 生产代码位置 | 状态 |
|---|---|---|---|
| F1 | 临时音频/视频分组 | `index.html:2419-2450`（只有 recorder/final） | 部分实现（**缺临时音频分组**） |
| F2 | 用户主动保存的手动录屏分组 + 目录入口 | 无 | **未实现** |
| F3 | 未关联最终成品视频分组 | 无 | **未实现** |
| F4 | 已关联最终成品视频（`work-videos/`）目录入口 | 无 | **未实现** |
| F5 | 用户主动保存的最终成品视频（`saved-videos/`）目录入口 | 无 | **未实现** |

### G. IPC 和兼容性（7 项）

| ID | 问题 | 生产代码位置 | 状态 |
|---|---|---|---|
| G1 | 清理界面 group 归一化逻辑 | `index.html:3646`（写死三元表达式） | **存在缺陷**（静默吞掉新 group） |
| G2 | preload API | `preload.js:245-253`（3 个窄范围 API） | 已实现 |
| G3 | 主进程 handler | `main.js:6308,6319,6335` | 已实现 |
| G4 | renderer 任意路径输入风险 | `main.js:6335` purge 只接受 token；`6294-6306` protectPath 限定 final 根 | 已实现 |
| G5 | 目录不存在时的处理 | `main.js:6328-6332`（返回 `{ok:false,error}`） | 已实现（无专属文案） |
| G6 | 现有悬空 API | `preload.js:295-296`（`clipboard:write` / `shell:reveal` 无 handler） | **存在缺陷** |
| G7 | 新旧目录兼容性 | `paths.js:27-38`（九类目录唯一真源） | 已实现 |

**问题总数：52 项**（A:6 / B:7 / C:7 / D:6 / E:8 / F:5 / G:7）

---

## 4. 相关数据结构与持久化方式

| 结构 | 位置 | 键 / 字段 | 可用于资产标记？ |
|---|---|---|---|
| `settings_kv` | `store.js:326`（SQLite）、`store.js:3424`（JSON 兜底建表） | `k TEXT PRIMARY KEY, v TEXT, updated_at TEXT` | **最佳载体**：`upsertSettingKv`（`3428`）+ `_listSettingKv(prefix)`（`3462`）支持前缀扫描，双模式均可用 |
| `finalVideo:<ownerId>` | `store.js:173`（`FINAL_VIDEO_KEY_PREFIX`） | 值 = 成品视频绝对路径 | 已被作品/草稿引用占用；`draft_*` 前缀表示草稿归属 |
| `plan_stages.copy[平台].videoPath` | `store.js:3486-3540` | JSON 快照，逐平台 | 已是计划引用的事实来源 |
| `plan_tasks` | `store.js:112-134`（v7 迁移） | `status`（pending/running/done/failed/draft_pending/cancelled/needs_review）、`simulated`、`real_only` | 提供任务状态判定；**无视频路径列**（路径只在 stage 的 copy 快照里） |
| `pubs`（发布记录） | `store.js:218-222` + v6/v12 迁移（`store.js:366-371,567`） | `work_id` / `platform_id` / `status` / `url` / `video_id` / `batch_id` / `publish_mode` / `publish_account` / `pub_key` | **无本地视频路径列** ⇒ 需新增列才能表达「发布记录引用视频」 |
| `video_cleanup_locks` | `store.js:478-501`（v11 迁移） | `video_path` PK / `owner` / `expires_at` | **功能已撤销**（注释 `store.js:491-496`：占用锁功能已撤销，本表不再有任何代码读写），仅保留迁移以维持版本号语义 |
| `_internalStore` | `video-source.js:311` | `Map<assetId, VideoAsset>` | **纯内存**，重启即失 |
| `state.__lastArchive` | `index.html:13910` | renderer 内存态 `{owner, source, path}` | 非持久化，重启即失 |

**关键结论**：
- 「用户主动保存」标记 **无需数据库迁移** —— `settings_kv` 足够（建议键名 `savedVideo:<sha256>`）
- 「发布记录引用视频」 **需要数据库迁移** —— `pubs` 表需新增列（这是本次唯一必然涉及 schema 变更的需求）

---

## 5. 相关测试与测试缺口

### 5.1 现有测试（第三阶段复测）

| 套件 | 结果 | 覆盖 |
|---|---|---|
| tests/video-cache-cleanup.test.js | PASS（92 项） | 手动清理安全链、token、fail-closed |
| tests/video-temp-cleanup.test.js | PASS | 自动清理判定、videos/saved-videos 保留 |
| tests/work-video-reclaim.test.js | PASS | 删除作品时的引用与回收 |
| tests/work-video-archive.test.js | PASS | 归档、映射、去重、失败恢复 |
| tests/manual-recording-retain.test.js | PASS | 主动保留录屏、重名、回滚 |
| tests/caption-save-final.test.js | PASS | 保存到 saved-videos/ |
| tests/manual-success-video-archive.test.js | PASS | 手动确认成功后的归档 |
| tests/ai-voice-cleanup.test.js | PASS | 临时音频清理 |
| tests/final-video-mapping-lifecycle.test.js | 4 失败 | better-sqlite3 ABI 环境问题（`store.mode === 'error'`），与本专项无关 |

### 5.2 测试缺口（按问题组）

| 缺口 | 对应问题 | 说明 |
|---|---|---|
| 无「主动保存标记」的持久化与重启恢复测试 | A1-A4 | 需覆盖：写入 → 重启（重建 Store）→ 仍能识别 |
| 无「发布记录引用视频」测试 | B3 | 需先有 schema 支撑 |
| 无「删除作品后转移而非删除」测试 | D2 | 现有测试锁定的是**删除**语义，实施时需同步改测试预期 |
| 无「计划发送成功后归档」测试 | C2 | 需先有实现 |
| 无「重启后未完成归档恢复」测试 | C7 | 需先有持久化状态 |
| 无「异常退出后遗留回收」测试 | E7 | 需先有机制 |
| 无「未关联最终视频清理」测试 | E5 | 需先有引用判定修正 |
| 无「新 group 目录入口」测试 | F2-F5 / G1 | 需先有 group 扩展 |
| 无「非法 group 被拒」测试 | G1 | 现有测试只断言禁用通用 API |

---

## 6. 风险等级

| 级别 | 数量 | 代表问题 |
|---|---|---|
| 高（可能误删用户资产） | 5 | B3、D2、D6、E5、A1 |
| 中（功能缺失或行为不符规则） | 12 | C2、C7、E7、F2-F5、G1、G6、B6 |
| 低（增强/健壮性） | 4 | A5、G5、B4 |
| 已实现（仅需回归保护） | 31 | 其余 |

### 高风险明细

| ID | 风险 | 证据 | 可能后果 |
|---|---|---|---|
| **B3** | 发布记录不参与引用判定 | `store.js:3486-3540`；`pubs` 无路径列（`218-222`） | 规则 D 实施后，作品映射与计划引用都丢失但已发布的视频会被误判为「无关联」并清理 |
| **D2** | 删除作品时**直接删除**视频 | `main.js:2713`（`fs.unlinkSync`）、`2792-2799` | 与用户规则「转移到未关联目录」直接冲突；用户失去可回看的成品视频 |
| **D6** | 删除失败无法回滚数据库 | `main.js:2794-2800`（作品数据与映射已删） | 视频删不掉但作品已消失 ⇒ 孤儿文件 + 业务状态不一致 |
| **E5** | 孤立成品永不清理 | `store.js:3604-3608` | 磁盘持续增长；规则 D 名存实亡 |
| **A1** | 主动保存无标记 | `video-source.js:531-600` | 规则 A/D 均无法可靠实现，是整条链路的前置阻塞 |

---

## 7. 问题之间的依赖关系

```
              +-----------------------------------------------+
              | D4  用户主动保存标记机制                        |  基础能力 1
              | (settings_kv: savedVideo:<sha256>)              |
              +----------------------+------------------------+
                                     | 依赖
     +-------------------------------+-------------------------------+
     |                               |                               |
     v                               v                               v
+-----------+            +--------------------+        +------------------+
| A1-A4     |            | B3 发布记录引用    |        | A5 保存失败清理  |
| 标记持久化|            | (pubs 加路径列)   |        | (半成品回收)     |
+-----------+            +---------+----------+        +------------------+
     |                             |
     +--------------+--------------+
                    v
     +-----------------------------------------------+
     | B1-B7 统一最终视频引用判定                      |  基础能力 2
     | (作品 + 计划 + 发布记录 + 编辑态 + 草稿)        |
     +----------------------+------------------------+
                            | 依赖
          +-----------------+------------------+
          |                                    |
          v                                    v
+-------------------+              +------------------------+
| E5 未关联成品清理  |              | D2/D6 删除作品后      |
| (规则 D)          |              | 转移而非删除          |
+---------+---------+              +-----------+------------+
          |                                    |
          +---------------+--------------------+
                          v
     +-----------------------------------------------+
     | E7 异常退出/重启遗留回收                        |
     +----------------------+------------------------+
                            v
     +-----------------------------------------------+
     | E2/E3/E4 自动清理完善                           |
     +----------------------+------------------------+

     +-----------------------------------------------+
     | C2 计划发送成功后归档 / C7 重启后恢复           |
     +-----------------------------------------------+

     +-----------------------------------------------+
     | G1/F2-F5 IPC 与手动清理界面                     |  必须最后做
     | (group 归一化 + 五类目录入口)                    |
     | 依赖 A1/B3 落定，否则 UI 先改必然返工            |
     +-----------------------------------------------+
```

### 7.1 任务书硬约束逐条结论

| 约束 | 结论 | 理由 |
|---|---|---|
| 不要在用户资产识别能力尚未可靠之前实施最终视频自动清理 | 成立，必须遵守 | E5 的判定必须先能回答「是否被用户主动保存」，这依赖 A1 |
| 不要在引用判定不完整之前实施删除作品后的孤立视频移动 | 成立，必须遵守 | D2 的「无其他引用」判定依赖 B3（发布记录）+ 计划引用纳入 |
| 不要在归档逻辑未明确之前实施计划视频自动清理 | 成立，必须遵守 | C2 需复用 C1 的归档语义（SHA-256 去重、失败不删源），并明确「发送成功」判定点 |
| 不要先改 UI，再因底层状态模型变化而重复返工 | 成立，必须遵守 | F2-F5 的文案与分组取决于 A1 的状态语义与 B3 的判定结果；G1 的 group 归一化也依赖最终目录分类 |

### 7.2 额外发现的依赖边

- **C7（重启后未完成归档恢复）依赖 A1**：需要一个持久化的「待归档」状态，而该状态与「用户主动保存」标记应使用**同一套键值模型**，避免两套语义
- **E7（异常退出回收）依赖 B（统一引用判定）**：启动时回收必须走完整引用判定，否则会误删
- **D6（删除失败回滚）依赖 D2**：若 D2 改为「移动」语义，失败时只需保留原映射，回滚模型更简单 ⇒ **建议先定 D2 语义再实施 D6**

---

## 8. 建议实施顺序

```
S1  版本控制归位（前置，零代码逻辑）
     |
S2  A1-A4 用户主动保存标记机制        <- 基础能力 1
     |
S3  B1-B7 统一最终视频引用判定         <- 基础能力 2（含 B3 schema 迁移）
     |
     +--> S4  D2/D6 删除作品后转移而非删除 + 失败回滚
     |
     +--> S5  C2/C7 计划发送成功后归档 + 重启恢复
     |
     +--> S6  E5/E7 未关联成品清理 + 异常退出回收
              |
S7  G1/F2-F5 IPC 与手动清理界面（五类分组 + 目录入口）
     |
S8  完整回归测试与独立验收
```

**顺序理由**
- S1 先行：760 行清理逻辑 + 190 行路径真源仍 untracked，任何后续改动都应先有 diff 基线
- S2 先于 S3/S4/S5/S6：标记机制是「用户主动保存优先」这条最高业务约束的落地，且它是 `settings_kv` 级别的低风险改动，可独立验收
- S3 先于 S4/S6：引用判定是 D2 与 E5 的共同前置；S3 含唯一的 schema 迁移（B3），需单独授权与验收
- S4 与 S5 相对独立，可并行评估，但都必须在 S3 之后
- S6 在 S4/S5 之后：清理规则必须建立在正确的引用判定与转移语义之上
- S7 明确**最后**做：界面分组与文案依赖 A1（状态语义）、B3（判定结果）与最终目录分类
- S8 贯穿全程，每个子任务各自跑自己的验收

---

## 9. 子任务定义（修改范围 + 验收标准）

### S1 · 版本控制归位
- **修改范围**：**无代码修改**。仅确认 `ai-launch-master/electron/video-cache-cleanup.js`、`ai-launch-master/electron/paths.js` 的提交归属与时机
- **验收标准**：GPT 明确回答 D1；两份文件纳入版本控制且 `git diff` 可回滚
- **风险**：低（流程动作）

### S2 · 用户主动保存标记机制（A1-A4）
- **修改范围**：
  - `ai-launch-master/electron/store.js` —— 新增 `savedVideo:` 键的写入/查询/失效接口
  - `ai-launch-master/electron/video-source.js` —— `caption:save-final` 成功后写入标记；复制失败时回收半成品（A5）
  - `ai-launch-master/electron/ai-demo.js` —— `retainRecording` 成功后写入录屏标记（若 GPT 要求显式标记而非依赖目录）
  - 新增测试文件 `ai-launch-master/tests/user-saved-asset-marker.test.js`
- **验收标准**
  1. 保存成品后 `settings_kv` 存在 `savedVideo:<指纹>` 记录，值为目标路径
  2. 重启（重建 Store）后仍能查询到该标记
  3. 目标文件被用户删除后，标记可被判定为失效（不永久阻塞清理）
  4. 标记**不**阻止 `saved-videos/`、`videos/` 的现有保护
  5. 新测试全绿；`video-cache-cleanup.test.js`、`caption-save-final.test.js`、`manual-recording-retain.test.js` 回归全绿
- **风险**：中（引入新持久化语义）
- **依赖**：S1

### S3 · 统一最终视频引用判定（B1-B7，含 B3）
- **修改范围**：
  - `ai-launch-master/electron/store.js`
    - `pubs` 表迁移 v13：新增 `video_path TEXT DEFAULT ''`（仅新增列，不改既有行数据）
    - `assessFinalVideoCleanup` 纳入：发布记录引用、计划引用（已有）、作品映射（已有）、草稿映射（已有）
    - 新增「引用来源」分类返回，便于界面展示跳过原因
  - `ai-launch-master/electron/main.js` —— 发布成功写 `pubs` 时同步记录 `video_path`
  - 新增测试 `ai-launch-master/tests/final-video-reference-matrix.test.js`
- **验收标准**
  1. 视频被作品映射引用 → 不清理
  2. 视频被计划 `copy[平台].videoPath` 引用（任意平台）→ 不清理
  3. 视频被发布记录引用（新增列）→ 不清理
  4. 视频被用户主动保存标记命中 → 不清理
  5. 数据库不可用 / 映射异常 → 不清理（fail closed）
  6. 无任何引用且未主动保存 → **可清理**（规则 D 的判定前提成立）
  7. `pubs` 迁移只新增列，**不改历史行数据**、不删行、不合并键（对齐既有迁移风格 `store.js:366-371`）
  8. 新测试 + `final-video-mapping-lifecycle.test.js`、`video-temp-cleanup.test.js`、`video-cache-cleanup.test.js` 回归全绿
- **风险**：**高**（唯一涉及数据库结构变更；引用判定错误 = 误删用户资产）
- **依赖**：S2

### S4 · 删除作品后转移而非删除（D2/D6）
- **修改范围**：
  - `ai-launch-master/electron/main.js` —— `deleteWorkAndReclaimVideo` / `_safeUnlinkManagedArchive` 改为「移动到未关联目录」语义
  - `ai-launch-master/electron/paths.js` —— 如需新增「未关联最终视频」目录常量（**仅新增，不改现有目录**）
  - `ai-launch-master/electron/store.js` —— 删除作品的映射清理与转移结果协调
  - `ai-launch-master/tests/work-video-reclaim.test.js` —— **同步更新预期**（现有测试锁定的是「删除」语义）
- **验收标准**
  1. 无其它引用的视频被**移动**（文件仍存在）而非删除
  2. 仍被其它作品/草稿/计划引用的视频保持原位
  3. `saved-videos/`、`videos/`、`temp/videos/final/` 中的文件**永不被移动**
  4. 引用状态不确定时跳过（不移动、不删除）
  5. 移动失败 ⇒ 原文件与映射均保留，返回明确错误
  6. 现有 `work-video-reclaim.test.js` 预期同步更新并全绿
- **风险**：**高**（改变既有删除语义，涉及用户资产）
- **依赖**：S3

### S5 · 计划发送成功后归档 + 重启恢复（C2/C7）
- **修改范围**：
  - `ai-launch-master/electron/plan-youtube-executor.js` —— 发送成功判定点调用归档
  - `ai-launch-master/electron/plan-wechat-executor.js` —— 同上
  - `ai-launch-master/electron/plan-github-executor.js` —— 同上
  - `ai-launch-master/electron/main.js` —— 复用/暴露 `archiveFinalVideoForWork`；持久化「待归档」状态与重启恢复入口
  - `ai-launch-master/electron/store.js` —— 「待归档」状态键（复用 `settings_kv`）
  - 新增测试 `ai-launch-master/tests/plan-video-archive.test.js`
- **验收标准**
  1. 计划发送成功后视频被归档到 `work-videos/`，且 `copy[平台].videoPath` 更新为归档后路径
  2. 计划**发送成功前**视频绝不被清理（`needs_review` / `failed` / `pending` / `running` 全部保留）
  3. 归档失败 ⇒ **不删源文件**，写「待归档」状态，返回可重试结果
  4. 重启后未完成的归档可被恢复执行
  5. workId 与计划任务关联全部保留
  6. 新测试 + `plan-owner-guard.test.js`、`youtube-final-video-publish.test.js`、`work-video-archive.test.js` 回归全绿
- **风险**：**高**（在自动化发布路径引入文件操作）
- **依赖**：S3

### S6 · 未关联成品清理 + 异常退出回收（E5/E7）
- **修改范围**：
  - `ai-launch-master/electron/video-temp-cleanup.js` —— 规则 D 的清理纳入
  - `ai-launch-master/electron/main.js` —— 启动/退出时的遗留回收（**必须**走完整引用判定）
  - `ai-launch-master/electron/video-cache-cleanup.js` —— 如需扩展 final 组判定
  - 新增测试 `ai-launch-master/tests/orphan-final-video-cleanup.test.js`
- **验收标准**
  1. 无关联且未主动保存的最终成品在作品完成后进入自动清理范围
  2. 有任何引用或主动保存标记的文件**绝不**进入候选
  3. 启动/退出回收**不得**无条件删除 —— 必须走完整引用判定，且判定失败时跳过
  4. 清理失败不阻断作品完成；失败计数准确
  5. 预览与执行规则一致
  6. 新测试 + `video-temp-cleanup.test.js`、`video-cache-cleanup.test.js`、`ai-voice-cleanup.test.js` 回归全绿
- **风险**：**高**（真正的删除行为）
- **依赖**：S3、S4、S5

### S7 · IPC 与手动清理界面（G1/F2-F5）
- **修改范围**：
  - `ai-launch-master/electron/main.js` —— `video-cache:open-folder` 的 group 白名单扩展（固定 group 到目录映射）
  - `ai-launch-master/electron/preload.js` —— 签名不变（group 字符串）
  - `ai-launch-master/index.html` —— 修正 group 归一化（非法 group 明确报错）；新增五类分组 UI；「用户自行管理」组**只提供打开文件夹，无清理按钮**
  - `ai-launch-master/electron/video-cache-cleanup.js` —— **`GROUP_KEYS` 保持 `['recorder','final']` 不变**（打开资格不等于清理资格）
  - 新增测试 `ai-launch-master/tests/video-cache-open-folder-groups.test.js`
- **验收标准**
  1. 每种 group 打开**正确的原有保存位置**（不得改变存储架构）
  2. renderer 无法提交任意路径；非法 group 被明确拒绝（不静默归一化）
  3. 目录不存在 / 打开失败时反馈准确，且**不误报清理成功**
  4. 「用户自行管理」两组**没有**清理按钮，文案明确「Rokit 不会自动删除这些视频」
  5. `video-cache-cleanup.test.js` 92 项回归全绿（`GROUP_KEYS` 未变）
- **风险**：中
- **依赖**：S2、S3（文案依赖状态语义与判定结果）

### S8 · 完整回归与独立验收
- **修改范围**：**无新增功能修改**；仅测试补全与回归
- **验收标准**：资产生命周期相关套件全绿；给出最终 SHA256 与 git diff 摘要，交 GPT 独立验收
- **风险**：低
- **依赖**：S1-S7

---

## 10. 需要 GPT 决策的具体问题

> 以下每个决策项均按「当前事实 / 方案 A / 方案 B / 影响 / 推荐 / 阻塞关系」格式给出。

### D1 · untracked 核心文件是否先纳入版本控制
- **当前事实**：`git status` 显示 `?? ai-launch-master/electron/video-cache-cleanup.js`（760 行）与 `?? ai-launch-master/electron/paths.js`（190 行）；前者是手动清理的核心安全模块，后者是九类目录的唯一真源
- **方案 A**：先单独提交这两个文件，再开始任何功能改动
- **方案 B**：与后续功能改动一起提交
- **影响**：A ⇒ 每个子任务都有干净的 diff 基线，可逐任务回滚；B ⇒ diff 混杂，验收与回滚粒度变粗
- **推荐**：**A** —— 760 行安全核心代码无版本保护是比任何功能缺陷都更靠前的风险
- **不决策阻塞**：**阻塞 S2-S7 全部子任务**（无 diff 基线则无法提供「精确 diff」证据，违反任务书第六节要求）

### D2 · 未保存手动录屏在重启后的保护策略
- **当前事实**：`_internalStore` 是纯内存 Map（`video-source.js:311`），重启即清空；`video-cache-cleanup.js:34` 的 `FRESH_WINDOW_MS = 5 分钟` 是唯一兜底 ⇒ 重启后超过 5 分钟的未保存录屏进入删除候选
- **方案 A**：`_internalStore` 落盘化（重启后仍能识别活动资产）
- **方案 B**：不落盘；改为「未保存录屏默认保留 7 天」+ 清理界面明确提示
- **影响**：A ⇒ 改动面大（涉及资产存储生命周期与序列化）；B ⇒ 改动小、语义清晰，但 7 天内的录屏仍可能被误删
- **推荐**：**B** —— 改动面小、符合「最小改动」原则；且录屏是短生命周期产物，用户主动保存即可永久保留
- **不决策阻塞**：**阻塞 S6**（自动清理规则必须先确定未保存录屏的保留窗口）

### D3 · 异常退出后临时视频的回收策略
- **当前事实**：`main.js:6191-6200`（启动）与 `main.js:6757-6768`（退出）只清 AI 语音；临时成品视频与临时录屏在异常退出后残留
- **方案 A**：启动时按完整引用判定回收（`assessFinalVideoCleanup` + 主动保存标记）
- **方案 B**：仅在存在「上次会话已确认完成」标记时回收
- **方案 C**：不做自动回收，只靠手动清理
- **影响**：A ⇒ 最彻底，但判定失败时可能误删，必须完全依赖 S3 的统一判定；B ⇒ 兼顾「不遗留」与「不无条件清理」，需新增一个会话完成标记；C ⇒ 最保守，磁盘仍会增长
- **推荐**：**B** —— 直接满足用户规则「应用异常退出或重启后是否会遗留临时文件」的核查要求，同时严守「不能在启动时无条件清理视频」的业务规则
- **不决策阻塞**：**阻塞 S6**

### D4 · 「用户主动保存」持久化标记的实现形式
- **当前事实**：`settings_kv`（`store.js:326`）已有 `k TEXT PRIMARY KEY, v TEXT`；`upsertSettingKv`（`3428`）与 `_listSettingKv(prefix)`（`3462`）支持前缀扫描，SQLite 与 JSON 双模式均可用；`pubs` 表无本地路径列
- **方案 A**：`settings_kv` 新增 `savedVideo:<sha256>` 键，记录用户主动保存的成品/录屏
- **方案 B**：`pubs` 表新增 `video_path` 列，并在其中记录保存事件
- **影响**：A ⇒ **零 schema 迁移**，改动最小，可复用既有前缀扫描；B ⇒ 需要 schema 迁移，且把「用户行为」与「平台发布记录」混在一张表，语义不清
- **推荐**：**A** —— `settings_kv` 本就是 `finalVideo:` 的载体，同类语义放同一处最一致
- **不决策阻塞**：**阻塞 S2、S3、S4、S5、S6**（S2 是整条链路的前置基础能力）

### D5 · 「用户主动保存」标记的失效时机
- **当前事实**：当前无标记。若标记永久保留，用户从 `saved-videos/` 手动删掉副本后，源文件（若仍在 `temp/videos/final/`）将永远无法被清理
- **方案 A**：目标文件不存在时自动失效（判定时检查文件存在性）
- **方案 B**：永久保留
- **方案 C**：用户手动清除
- **影响**：A ⇒ 语义自然（用户已自行决定删除），无需额外 UI；B ⇒ 磁盘持续增长，与「自动清理」目标矛盾；C ⇒ 需要额外 UI 与 IPC，改动面大
- **推荐**：**A** —— 与「用户自行决定是否删除」的业务规则一致
- **不决策阻塞**：**阻塞 S2、S3、S6**

### D6 · 规则 D 的清理范围
- **当前事实**：`temp/videos/final/` 中的孤立 `final-*.mp4` 永不清理（`store.js:3604-3608`）；现有五个目录中，「未关联最终成品」无独立目录
- **方案 A**：仅 `temp/videos/final/` 内的无关联成品纳入自动清理（**不新建物理目录**）
- **方案 B**：新建独立「未关联最终成品」目录，删除作品时把孤立视频移入其中
- **影响**：A ⇒ 零目录变更，符合「禁止擅自改变原保存路径」；B ⇒ 满足「转移而非删除」的语义更直观，但新增目录 + 迁移既有文件，风险更高
- **推荐**：**A + B 的组合**：规则 D 的**清理范围**限定为 `temp/videos/final/`（方案 A），而「删除作品后的转移目标」若 GPT 要求独立目录则采用方案 B。两者可分开决策
- **不决策阻塞**：**阻塞 S4、S6**

### D7 · 计划任务发送成功后的转移时机与「发送成功」判定
- **当前事实**：plan executor 全部无归档调用（grep 0 匹配）；YouTube 存在 `needs_review` 状态（`plan-ipc.js:139-180`），表示「上传结果不确定」；`plan_tasks` 有 `simulated` / `real_only` 标记（`store.js:125-134`）
- **方案 A**：在 executor 的「真实发送成功」判定点立即转移（`simulated=0` 且 `status='done'` 且有平台回执）
- **方案 B**：由调度器在下一轮批量补偿转移
- **方案 C**：延后到作品完成时统一转移（与即时发布路径合并）
- **影响**：A ⇒ 最贴合规则 B「计划发送成功后转移到关联文件夹」，但需精确识别「真实成功 vs 模拟成功 vs 待核实」；B ⇒ 延迟但容错；C ⇒ 最简单但视频会在 `temp/videos/final/` 滞留更久
- **推荐**：**A** —— 但需 GPT 明确 `needs_review` 的处理：建议 `needs_review` **不转移**（结果不确定），由用户 `confirm-published` 后再转移
- **不决策阻塞**：**阻塞 S5**

### D8 · 悬空 preload API（`shell:reveal` / `clipboard:write`）是否同批处理
- **当前事实**：`preload.js:295-296` 声明了两条通道，主进程**无 handler**（`main.js:3345` 只有 `shell:openExternal`）；Product Hunt 面板按钮（`index.html:18459-18465`）依赖它们
- **方案 A**：同批补齐主进程 handler（`shell:reveal` 必须加路径白名单）
- **方案 B**：单独排期，本专项不动；S7 新增的打开目录功能**绝不复用**该通道
- **影响**：A ⇒ 修复悬空按钮，但引入任意路径访问的安全面；B ⇒ 本专项边界清晰，悬空按钮继续失效
- **推荐**：**B** —— 任务书明确要求「不要顺手扩大本次任务范围」；S7 已明确走固定 group 白名单模式
- **不决策阻塞**：**不阻塞**任何子任务

### D9 · 「删除作品时转移而非删除」的语义变更（本轮新发现）
- **当前事实**：`main.js:2713` 的 `_safeUnlinkManagedArchive` 执行 `fs.unlinkSync`；`main.js:2792-2799` 在无其它引用时调用它。用户规则明确要求「删除作品后，没有其他有效引用的视频**应转移到未关联最终视频目录，而不是直接删除**」
- **方案 A**：改为移动到「未关联最终视频」目录（新建或复用 `temp/videos/final/`）
- **方案 B**：维持直接删除，仅在界面上提示
- **影响**：A ⇒ 符合用户规则，用户可回看已删除作品的视频；但改变既有删除语义，`work-video-reclaim.test.js` 的现有预期需同步更新；B ⇒ 与用户规则直接冲突
- **推荐**：**A** —— 用户规则是明文要求；且若目标目录为新建，需注意「不擅自清理旧目录/历史文件」
- **不决策阻塞**：**阻塞 S4**

### D10 · 「发布记录引用」的数据结构方案（本轮新发现）
- **当前事实**：`pubs` 表只有 `video_id`（平台侧 videoId，`store.js:98`），**无本地文件路径列**；`_collectPlanVideoReferences` 不扫描 `pubs`
- **方案 A**：`pubs` 表迁移 v13 新增 `video_path TEXT DEFAULT ''`（只新增列，不改历史行），发布成功时写入本地成品路径，引用判定纳入扫描
- **方案 B**：不改 schema，改用 `settings_kv` 新增 `pubVideo:<pub_key>` 键记录
- **影响**：A ⇒ 语义正确（发布记录自带视频字段），但涉及唯一一次 schema 迁移，需谨慎处理历史行；B ⇒ 零迁移，但发布记录与视频分处两处，一致性维护成本更高
- **推荐**：**A** —— 发布记录表本就是「一次发布」的完整记录，视频是其固有属性；且既有迁移风格明确支持「只新增列不改历史行」（`store.js:366-371`）
- **不决策阻塞**：**阻塞 S3**（进而阻塞 S4/S5/S6）

---

## 11. 本轮「没有修改代码 / 没有删除文件 / 没有改变数据库」的证据

### 11.1 未修改任何代码
- 本轮**唯一**写操作是创建本报告 `Reports/ROKIT-MANUAL-CLEANUP-003-roadmap.md`
- 所有生产/测试文件均为只读操作（read / grep / glob）
- §1.1 的 SHA256 与第一、二阶段**逐字一致** ⇒ 无生产文件被改动

### 11.2 未删除任何文件
- 未执行任何 rm / del / Remove-Item / fs.unlink / fs.rm
- 未执行真实视频清理；未调用 `video-cache:purge` 的真实主进程实现
- 未执行 git clean / git checkout / git restore / git stash / git reset / git add / git commit
- `git status --porcelain` 条目数 106（含本报告目录），生产文件内容零变化

### 11.3 未改变数据库
- 未启动 Electron 实例，未触碰生产 userData
- 未执行任何 SQL / SQLite 写操作；未运行 verify-sqlite-basic.js / verify-store-ytrepair.js / verify-userdb-repair.js
- 未操作 Keytar / OAuth / 真实发布 API

### 11.4 本轮唯一的文件写入

| 操作 | 路径 |
|---|---|
| 新建 | Reports/ROKIT-MANUAL-CLEANUP-003-roadmap.md |

### 11.5 命令执行记录（全部只读）
```
git rev-parse --abbrev-ref HEAD
git rev-parse HEAD
git status --porcelain=v1
git diff --cached --name-only
git diff --name-only
Get-FileHash -Algorithm SHA256 <18 个生产文件>
```

---

## 12. 停止声明

第三阶段**第一步**已完成：问题总清单（52 项）、第二阶段 10 条结论逐项复核、依赖关系图、8 个子任务（S1-S8）的修改范围与验收标准、10 项 GPT 决策问题（D1-D10）。

**立即停止**：不实施任何修复、不启动 M4 实施、不自行决定 D1-D10 的方案。

等待用户将本报告与决策问题转交当前 GPT，由 GPT 审查并确定第一个实施子任务。
