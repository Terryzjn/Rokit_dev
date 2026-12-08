# ROKIT-S1.5 · 统一媒体资产生命周期状态模型与自动/手动清理安全核查报告

- 日期：2026-12-07
- 任务：`ROKIT-S1.5`（第三阶段第二步 · 严格只读设计核查）
- 执行：M3 审查员（`m3-reviewer`）+ 主会话独立复核
- 依据：`ROKIT-MANUAL-CLEANUP-003-roadmap.md` + GPT 对 D1–D10 的正式裁定
- **本轮未修改任何生产代码、测试代码、数据库或媒体文件**

> **结论摘要**
> 1. 现有两套清理机制（自动 `video-temp-cleanup` / 手动 `video-cache-cleanup`）**在安全取向上是同向的**，都 fail-closed，共用 `store.assessFinalVideoCleanup`。
> 2. 但**三处关键缺口**使得「统一生命周期模型」无法在现有实现上直接成立：**音频资产无任何引用保护**（纯文件名正则删除）、**`_fileSha256` 同步阻塞主进程**、**归档无持久化待归档状态**。
> 3. GPT 的 D5（指纹联合校验）与 D2（持久化生命周期记录）**恰好命中这三处缺口**——这是设计上的收敛，不是巧合。
> 4. 删除作品路径当前是**直接删除**（`main.js:2713` `fs.unlinkSync`），与 D9「转移而非删除」**直接冲突**，且现有测试锁定了删除语义。
> 5. 事务一致性方面，归档路径**顺序正确**（文件先、映射后，映射失败则源文件不动），但**缺少持久化待归档状态** ⇒ 进程中途退出会留下无法识别的孤儿归档。
> 6. **两项新增高风险发现**（M3 审查员独立提出、主会话复核确认）：删除作品会**级联删除该作品的发布记录**（`store.js:1313`）⇒ 违反 D10 且使边界 #2「发布成功的视频不能因作品删除而丢失」当前**不被保证**；两处 `final` 正则**口径分歧** ⇒ 出现「自动删不掉、手动能删」的不一致。

---

## 1. 执行摘要与当前仓库基线

### 1.1 本轮实测基线（不使用历史报告数值）

| 项 | 值 | 取证 |
|---|---|---|
| branch | `main` | `git rev-parse --abbrev-ref HEAD` |
| HEAD | `1368642db3ca73d206cd10f420ba5577e9e8ecaa` | `git rev-parse HEAD` |
| `git status --short` | **106 行** | 本轮实测 |
| `git status --short -uall` | **287 行** | 本轮实测（展开 untracked 目录） |
| staged | **0** | `git diff --cached --name-only` |
| modified | **40** | `git diff --name-only` |
| untracked（short） | **106** | `git status --short` 中 `??*` |
| untracked（-uall） | **287** | `git status --short -uall` 中 `??*` |
| 本报告是否已存在 | **否** | `Test-Path` → False（故本轮可创建，不构成覆盖） |

### 1.2 相关生产文件 SHA256（本轮重新计算）

| 文件 | SHA256 | 与第三阶段基线比对 |
|---|---|---|
| `electron/main.js` | `1CE603681D9843CCBAA64C2112DD81A17A5A0B326C3594D54C323E1953D6DE7A` | 一致 |
| `electron/preload.js` | `FCC8C95FCBC9585358E293EBAA564F705544AA273B30B76037722914AFC39289` | 一致 |
| `electron/paths.js` | `F4BA1667BD658D0492F7FC7DA5A936747838101ADBE396C3266200BA38099C2D` | 一致 |
| `electron/video.js` | `A7A521819D3D85B42EF4A0D21911F537C84A511D7528D4BD4CC3F72A4DBA59C6` | 一致 |
| `electron/video-temp-cleanup.js` | `919EA77AF39A7BFDB21F1F61EE3F4C581DAB6F08766C4756369AE56CBB88D1D4` | 一致 |
| `electron/video-cache-cleanup.js` | `F6B126204DE572CE6B27099F8AFD800A6CB5692A37F1E8FE839DE198E21DAC54` | 一致 |
| `electron/video-source.js` | `33AF88162A98211977E1E0DB890F15ED71A9C6E3FCF7A8D39CD1F58A610AF67F` | 一致 |
| `electron/ai-demo.js` | `2D07D3D4049C7638441600FA5E6E16B535A4E28A2ED24DD0413ACFE525D73C2C` | 一致 |
| `electron/ai-voice-cleanup.js` | `DC5CE8F826865D01D7AF310D114C87929DC264D26876D3DA97C96E5614E327B0` | 一致 |
| `electron/store.js` | `DED7659A5C8B1EBF73B4996DDC7A7712CFCCE6CAFC8111F253BA44CBAB731E9F` | 一致 |
| `electron/caption-burn.js` | `1198C207FFA61A339BDAF765A3BCC6087770E13915DD050B40CD6D8018796E69` | 一致 |
| `electron/recorder.js` | `C9AC33929B0BD971F8FD6AE38330B8004520C7AC6A553223A5D248E6D6337EC8` | 一致 |
| `electron/voice-profiles.js` | `DD8B4C6CBA43285476869EA9E614F6AFBF088EB72C0EAC3FF0B3B5AE6291B544` | 本轮新增采集 |
| `electron/voice-engine.js` | `5A41D5CFB8887E64D03D6BFFCED6EFDCE147BCE7F57F0A6C0E37EC6411EA6FAB` | 本轮新增采集 |
| `electron/plan-ipc.js` | `08044DB45FEB0E2EE3F8402C5A788ED1187D3256D164C26579AED7508ED5EC9E` | 一致 |
| `electron/plan-scheduler.js` | `0174DF4627F24BD49D78AD86CD7922D91ED39B5EAE4B6C05EDC17E070CD95D3D` | 一致 |
| `index.html` | `1ACB4AAE6BD7990C49E911535661E0159B81222D84761DC5FF139E26F9DE1AF6` | 一致 |

⇒ **本轮未修改任何生产文件**（与第三阶段基线逐字一致）。

---

## 2. 当前资产目录与路径真源

### 2.1 唯一真源

`electron/paths.js:27-38` 的 `RELATIVE_DIRS` 是九类目录的唯一定义（`paths.js` 头注释：「九类目录的相对路径在此唯一定义，调用方不得重复硬编码目录名」）。

| 键 | 相对路径 | 用途 | 归属 |
|---|---|---|---|
| `videos` | `videos` | 用户主动保留的手动录屏 | **用户资产**（永久保护） |
| `savedVideos` | `saved-videos` | 用户主动保存的最终成品 | **用户资产**（永久保护） |
| `workVideos` | `work-videos` | 作品关联的归档成品 | 受引用保护 |
| `tempFinalVideos` | `temp/videos/final` | 合成产出（临时成品） | 可清理（D6-A） |
| `tempWorkVideos` | `temp/videos/work` | 转码中间物 | 临时 |
| `tempSourceVideos` | `temp/videos/source` | 用户上传视频工作副本 | 临时（不删原文件） |
| `tempRecorderVideos` | `temp/videos/recorder` | 手动录屏临时文件 | 可清理（D6-A） |
| `voiceProfiles` | `voice-profiles` | 用户录制/导入的原始音源 | **用户资产**（永久保护） |
| `tempVoices` | `temp/voices` | TTS 中间文件与配音段落 | 可清理（见 §5 缺口） |

### 2.2 尚不存在的目录（D6 要求新增）

**独立未关联最终视频目录当前不存在**。`RELATIVE_DIRS` 九类中无对应项。D6 要求它是**用户自行管理资产，不参与自动清理** ⇒ 必须作为独立目录新增，且**不得**加入任何清理白名单。

---

## 3. 自动清理完整调用链与安全审查

### 3.1 两条自动清理路径

**路径 A —— 临时成品视频（作品完成时）**

    index.html:21267-21286  launch() 的 _planChain.then(...)
      └─ _rebindArchiveToSettledWork() 完成（归属转正 + 归档补挂）
         └─ _capPurgeTempVideos()                     index.html:14501
            └─ window.api.videoTempCleanup(_keep)   preload.js:237
               └─ ipcMain.handle('video-temp:cleanup')  main.js:6242
                  └─ videoTempCleanup.cleanupTempFinalVideos(store, {...})  main.js:6250
                     └─ cleanupManagedFiles(groups, { beforeDelete })  video-temp-cleanup.js:158
                        └─ beforeDelete:
                           1) protectedPaths 命中 → 不删          video-temp-cleanup.js:159
                           2) isManaged 白名单 → 否则不删          video-temp-cleanup.js:163
                           3) store.assessFinalVideoCleanup(p,{managed:true})
                              verdict.ok!==true || eligible!==true → 不删

**路径 B —— AI 语音（启动 / 退出 / 作品完成）**

    main.js:6191-6200   app.whenReady() → cleanupAiVoiceFiles()      启动
    main.js:6757-6768   before-quit     → cleanupAiVoiceFiles()      退出
    index.html:15627/15665/21256  作品完成 → window.api.aiVoiceCleanup()
      └─ ipcMain.handle('ai-voice:cleanup')  main.js:6218
         └─ cleanupAiVoiceFiles()  ai-voice-cleanup.js:99
            └─ cleanupGeneratedFiles(groups, opts)  ai-voice-cleanup.js:37
               └─ 按「目录 + 名称正则」删除，无任何引用判定

### 3.2 逐项安全核查（12 项）

| # | 核查项 | 结论 | 证据 | 等级 |
|---|---|---|---|---|
| 1 | 清理触发时机 | 视频：仅作品完成后（`index.html:21267`）；语音：启动/退出/作品完成 | `main.js:6191,6757`；`index.html:15627,15665,21256` | 已验证 |
| 2 | 候选如何产生 | 视频：目录扫描 + 正则 + 逐项判定；语音：目录扫描 + **仅名称正则** | `video-temp-cleanup.js:158`；`ai-voice-cleanup.js:37-70` | 已验证 |
| 3 | 候选是否有完整身份识别 | 视频：size+mtime+ino（`identityMatches`）；**语音：仅文件名** | `video-cache-cleanup.js:104-118`；`ai-voice-cleanup.js:58-64` | 已验证 |
| 4 | 是否检查用户主动保存 | **视频：是**（`temp/videos/final` 不含用户目录）；**语音：否**（无标记机制） | `video-cache-cleanup.js:38`；`ai-voice-cleanup.js` 全文无 saved 标记 | 已验证 |
| 5 | 是否检查作品/草稿/计划/发布记录引用 | **视频：是**（覆盖作品+草稿+计划）；**发布记录：否**（`pubs` 无路径列） | `store.js:3551-3640`；`store.js:218-222,366-371` | 已验证 |
| 6 | 是否检查文件仍在使用 | 视频：会话内路径保护 + 活动资产；语音：否 | `video-temp-cleanup.js:159`；`ai-voice-cleanup.js` 无 | 已验证 |
| 7 | 清理失败是否保留原文件与映射 | 视频：是（删除失败仅记录，不改映射）；语音：是（unlink 抛错即记录失败） | `video-temp-cleanup.js:95-100`；`ai-voice-cleanup.js:65-68` | 已验证 |
| 8 | 重启后能否恢复未完成的清理/归档 | 视频：否（无持久化状态）；**归档：否（无待归档状态）** | 全仓库无 `archive_pending` 类键 | 已验证 |
| 9 | 异常退出是否遗留资产 | **是**（视频与音频都遗留；音频靠启动时清理，视频没有） | `main.js:6191-6200` 只清语音 | 已验证 |
| 10 | 是否存在孤立文件永远不清理 | **是**（`temp/videos/final/` 无映射文件因 `eligible:false` 永不删） | `store.js:3604-3608` | 已验证 |
| 11 | 是否有路径规则把有效资产误判为临时 | 视频：否（root 白名单 + 正则严格）；音频：**是**（`voice-*` 前缀 + 任何同名文件都会被删） | `ai-voice-cleanup.js:113-118` | 已验证 |
| 12 | 扫描范围/symlink/穿越/边界 | 视频：严格（逐级拒 symlink/junction + realpath 边界）；**音频：仅 `st.isFile()`，未拒 symlink** | `video-cache-cleanup.js:71-97`；`ai-voice-cleanup.js:59-61` | 已验证 |

### 3.3 自动清理的关键结论

视频侧安全设计相当完整：fail-closed、逐级路径校验、身份比对、引用判定、组级撤销 token 全部到位。

音频侧是最薄弱环节（§5 详述）：`cleanupGeneratedFiles` 是一个**通用内核**，按「目录 + 名称正则」删除，**没有任何引用判定、没有 identity 校验、没有 symlink 拒绝、没有持久化记录**。它能安全仅仅是因为目标目录 `temp/voices/` 与用户资产 `voice-profiles/` 物理分离 —— 这是**目录边界带来的被动安全**，不是主动保护。

---

## 4. 手动清理完整调用链与安全审查

### 4.1 调用链

    index.html:2419-2450  设置页第 7 分区「视频缓存管理」
      ├─ cfgCacheScan()    → videoCacheScan()   → ipc 'video-cache:scan'   main.js:6308
      ├─ cfgCacheOpenFolder(group) → 'video-cache:open-folder'                main.js:6319
      ├─ cfgCacheClean(group) → 二次确认面板（index.html:3681-3710）
      └─ cfgCacheConfirmOk() → videoCachePurge({tokens}) → ipc 'video-cache:purge'  main.js:6335
                                     └─ videoCacheCleanup.purge(opts)  video-cache-cleanup.js:568

### 4.2 逐项核查（10 项）

| # | 核查项 | 结论 | 证据 | 等级 |
|---|---|---|---|---|
| 1 | UI 候选与执行候选是否一致 | **一致** —— 同一模块 `scan`/`purge`，token 化 + identity 复核 | `video-cache-cleanup.js` 单一 token Map | 已验证 |
| 2 | 预览与执行是否共用同一判定 | **是**（`scan` 签发 token，`purge` 用同模块复核） | `video-cache-cleanup.js:452-455` | 已验证 |
| 3 | 用户主动保存的视频是否始终被保护 | **是** —— `videos/`、`saved-videos/` 不在任何 root | `main.js:74-75`；`video-cache-cleanup.js:38` | 已验证 |
| 4 | 作品/草稿/计划/发布记录关联是否被保护 | 作品/草稿/计划：**是**；**发布记录：否** | `store.js:3551-3640` | 已验证 |
| 5 | 未关联最终视频目录是否被排除 | **目录尚不存在**，故当前无需排除；D6 要求新增时**必须**排除 | `paths.js:27-38` 无该项 | 已验证 |
| 6 | group 是否固定白名单 | **主进程：是**（`GROUP_KEYS = ['recorder','final']`）；**renderer：否** —— `index.html:3646` 写死三元表达式 | `video-cache-cleanup.js:38`；`index.html:3646` | 已验证 |
| 7 | 非法 group 是否明确拒绝 | **主进程：是**；**renderer：否 —— 静默归一化为 recorder** | `main.js:6320-6326`；`index.html:3646` | 已验证 |
| 8 | 失败/部分成功/占用/权限不足处理 | **正确** —— 逐文件记录 status，`removed/skipped/failed` 计数精确 | `video-cache-cleanup.js:600-620`；测试 C30/C31/C37 | 已验证 |
| 9 | UI 规则与主进程规则是否一致 | **一致**（UI 只提交 token，不自行判定） | `index.html:3681-3710` | 已验证 |
| 10 | 手动清理能否绕过自动清理保护 | **不能** —— 共用 `assessFinalVideoCleanup` | `main.js:84-88` | 已验证 |

### 4.3 手动清理结论

手动清理**在安全性上不劣于**自动清理，且**预览与执行规则一致**（同一模块、同一判定）。唯一不一致点在 **renderer 侧 group 归一化**（`index.html:3646`）—— 属于 S7 的必修项，不是安全漏洞（主进程仍会拒绝非法 group）。

---

## 5. 临时音频生命周期表

| 资产类别 | 创建位置 | 创建函数 | 所有权 | 用途 | 使用结束条件 | 清理触发点 | 清理函数 | 持久化记录 | 重启识别 | 失败恢复 | 引用保护 | 可能误删用户资产 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| TTS 参考音频临时文件 | `temp/voices/rokit-tts-speaker-<rand>.<ext>` | `voice-engine.js:671-678` | Rokit 临时 | 供 TTS 引擎读参考音频 | 引擎合成结束 | 启动/退出/作品完成 | `ai-voice-cleanup.js:37` | **无** | 靠文件名正则 | unlink 失败记入 failed | **无引用判定** | 低（目录隔离） |
| TTS 输入中间文件 | `temp/voices/rokit-tts-in-<rand>.<ext>` | `voice-engine.js:565-568` | Rokit 临时 | ffmpeg 输入 | ffmpeg 结束 | 同上 | 同上 | **无** | 文件名正则 | 同上 | **无** | 低 |
| TTS 输出中间文件 | `temp/voices/rokit-tts-out-<rand>.wav` | `voice-engine.js:566` | Rokit 临时 | ffmpeg 输出 | ffmpeg 结束 | 同上 | 同上 | **无** | 文件名正则 | 同上 | **无** | 低 |
| 配音段落盘文件 | `temp/voices/voice-<stamp>-<i>.wav` | `caption-burn.js:334-346` | Rokit 临时 | FFmpeg 混音输入 | 混音结束 | 同上 | 同上 | **无** | 文件名正则 | 同上 | **无** | 低 |
| 用户原始音源 | `voice-profiles/**` | `voice-profiles.js`（saveVersion） | **用户** | TTS 参考音 | 用户删除 | 仅用户显式 `voice:delete-version` / `voice:delete-profile` | `voice-profiles.js:222,243` | 有（档案存储） | 有 | 业务层处理 | 物理隔离于 `temp/voices/` | 不会 |
| AI 语音（内存态） | 内存 base64 | `caption-burn` / renderer | Rokit 临时 | 预览播放 | 作品完成 | 作品完成 | `index.html:14475-14486` | **无** | 不适用 | 静默失败 | 不适用 | 不会 |

### 5.1 音频侧缺口

**缺口 A1（高）—— 音频清理无引用保护、无身份校验**

`ai-voice-cleanup.js:37-70` 的 `cleanupGeneratedFiles` 仅按「目录 + 名称正则」删除。风险点：
- 若用户在 `temp/voices/` 手动放入一个名为 `voice-x-0.wav` 的文件，**会被自动清理删除**（用户对该目录无感知）
- `fs.statSync` **跟随符号链接**（`:59`）⇒ 指向外部文件的 symlink 若名字匹配，**其目标会被删除**。视频侧用 `lstatSync` + `isSymbolicLink()` 显式拒绝（`video-cache-cleanup.js:216-218`），音频侧**没有**

**缺口 A2（中）—— 无持久化记录，重启后仅靠文件名识别**

D2 要求持久化生命周期记录（资产身份/路径/指纹/创建时间/状态）。当前音频资产**全部无持久化记录**，重启后只能靠文件名正则重新识别。

**缺口 A3（中）—— 启动时清理无「仍在使用」判定**

`main.js:6196-6198` 启动即清 `temp/voices/`。若上次会话异常退出时有配音段落仍在被引用（例如归档重试需要），启动清理会误删。视频侧有 `protectedPaths` 保护当前会话路径，音频侧**没有等价机制**。

---

## 6. 临时视频及最终视频生命周期表

| 资产类别 | 创建位置 | 创建函数 | 所有权 | 用途 | 结束条件 | 清理触发点 | 清理函数 | 持久化记录 | 重启识别 | 失败恢复 | 引用保护 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 手动录屏（临时） | `temp/videos/recorder/<hex>.webm` | `recorder.js:24-29` | Rokit 临时 | 录屏素材 | 保留或超期 | 手动（设置页） | `video-cache-cleanup.js` | **无**（仅 `_internalStore` 内存） | 仅 5 分钟窗口 | 单文件跳过 | 活动资产 + 5 分钟新鲜度 |
| 手动录屏（用户保存） | `videos/<id>.webm` | `ai-demo.js:166` `retainRecording` | **用户** | 用户资产 | 用户删除 | **不清理** | — | **无显式标记**（靠目录位置） | 靠目录位置 | 回滚（`ai-demo.js:216-251`） | 目录边界 |
| 上传视频工作副本 | `temp/videos/source/` | `video-source.js:155` | Rokit 临时 | 发布链路 | 作品完成 | 手动 | 不在 final 组 | 无 | **不会被清** | — | **无引用判定** |
| 转码中间物 | `temp/videos/work/` | `ai-demo.js:266-284` | Rokit 临时 | 转码 | 转码结束 | 手动 | 同上 | 无 | **不会被清** | — | **无引用判定** |
| 合成临时成品 | `temp/videos/final/final-<stamp>.mp4` | `caption-burn.js:291-294` | Rokit 临时 | 最终成品（未归档） | 归档或清理 | 作品完成自动 + 手动 | `video-temp-cleanup.js` / `video-cache-cleanup.js` | 无（作品映射仅在归档后） | **孤立文件永不删** | 保留源文件 | 完整引用判定 |
| 字幕 / 静帧 | `temp/videos/final/sub-*.ass`、`frz-*` | `caption-burn.js:325-330` | Rokit 临时 | 字幕/静帧 | 合成结束 | **无自动清理** | — | 无 | **永不删** | — | **无** |
| 归档成品 | `work-videos/<name>.mp4` | `main.js:2375` `archiveFinalVideoForWork` | 作品资产 | 作品最新成品 | 作品删除 | 删除作品时回收 | `main.js:2713` `unlinkSync` | `finalVideo:<ownerId>` | 有 | 见 §10 | 作品+草稿映射 |
| 用户保存成品 | `saved-videos/<name>.mp4` | `video-source.js:531` `caption:save-final` | **用户** | 用户资产 | 用户删除 | **不清理** | — | **无显式标记** | 靠目录位置 | 半成品不回收 | 目录边界 |

### 6.1 关键发现

**缺口 V1（高）—— 字幕与静帧文件永远不会被清理**

`video-temp-cleanup.js:158-161` 的 groups 只有 `patterns: [FINAL_VIDEO_PATTERN]`（`final-*.mp4`）。`sub-*.ass` 与 `frz-*` 落在同一个 `temp/videos/final/` 目录但**永远不被清理**。`video-cache-cleanup.js:34` 的 `FINAL_VIDEO_PATTERN` 同理。⇒ 磁盘持续增长的隐藏来源。

**缺口 V2（高）—— `temp/videos/source/` 与 `temp/videos/work/` 无任何清理路径**

`video-cache-cleanup.js` 的两个 root 是 recorder 与 final；`video-temp-cleanup.js` 只扫 final。⇒ source/work 目录**只增不减**。

**缺口 V3（中）—— 用户保存成品无显式标记**

`caption:save-final`（`video-source.js:531-600`）只 `fs.copyFileSync`，**不写任何 `upsertSettingKv`**。与 GPT 裁定 D4 要求一致：需补 `savedVideo:<sha256>`。

**缺口 V5（高，M3 审查员独立发现，主会话已复核）—— 两个 `final` 正则口径分歧**

两处常量**不一致**：
- `video-temp-cleanup.js:56` → `/^final-[\w-]+\.mp4$/i`（`\w` = 字母数字下划线）
- `video-cache-cleanup.js:32` → `/^final-[^\\/:*?"<>|]*\.mp4$/i`（排除路径非法字符）

后果：**同一个文件可能出现「自动清理删不掉、手动清理能删掉」的不一致**。例如含空格或中文的 `final-中文 名称.mp4`：
- 自动清理 `\w` 不匹配 ⇒ 永不删
- 手动清理 `[^\\/:*?"<>|]` 匹配 ⇒ 可删

⇒ 两套清理机制对「什么算 final 成品」的认知不同，违反 D6「两类目录两种生命周期，但判定口径必须统一」的一致性要求。

**缺口 V6（高，M3 审查员独立发现，主会话已复核）—— 删除作品级联删除发布记录**

`store.js:1313`（SQLite 模式）：
    this.run('DELETE FROM pubs WHERE work_id = ?', [id]);

JSON 模式 `store.js:1332` 同样：
    this.data.pubs = this.data.pubs.filter(p => p.work_id !== id);

⇒ **作品删除 ⇒ 该作品的发布记录被物理删除**。这直接导致两个后果：
1. 违反 GPT 裁定 D10「**不得删除、合并或重写历史发布记录**」
2. 更严重：发布记录是「该视频已发布成功」的**唯一持久化痕迹**。作品删除后它随之消失 ⇒ 即使 D10 给 `pubs` 加了 `video_path`，**在删除作品的同一事务里它也会被一起抹掉**，保护依据自我消亡。

⇒ 业务边界 #2「**发布成功的视频不能因作品删除而丢失**」当前**不被保证** —— 这正是 §16-Q1 必须由 GPT 裁定的问题（软删除 vs 级联删除）。
**缺口 V4（中）—— 半成品回收缺失**

`video-source.js:583-599`：复制成功但校验失败时返回错误，**已复制的目标文件不清理** ⇒ 残留半成品。

---

## 7. 用户主动保存机制现状与设计

### 7.1 现状

| 资产 | 当前识别机制 | 是否持久化标记 | 重启后识别 | 满足 GPT D4/D5？ |
|---|---|---|---|---|
| 手动录屏 | **目录位置**（`videos/`） | 否 | 是（靠目录） | 目录即状态，可靠但非显式 |
| 最终成品 | **目录位置**（`saved-videos/`） | 否 | 是（靠目录） | **不满足 D4/D5** |

全仓库 grep `userSaved` / `savedByUser` / `isUserSaved` / `savedVideo:` → 生产代码**零命中**（仅 `video-temp-cleanup.js:22` 注释提及）。

### 7.2 设计建议（对应 D4 + D5）

**存储**：`settings_kv` 新前缀 `savedVideo:<sha256>`，值建议为 JSON：

    { "path": "<绝对路径>", "sha256": "<内容指纹>", "size": 123456,
      "kind": "final"|"recording", "savedAt": "<ISO>" }

- 复用 `store.upsertSettingKv`（`store.js:3428`）与 `store._listSettingKv('savedVideo:')`（`store.js:3462`）—— **零 schema 迁移**（符合 D4）
- 用 `_listSettingKv` 前缀扫描实现「批量判定某路径是否被用户保存」

**写入点**：
- `video-source.js` `caption:save-final` 成功后（`:596` 附近）
- `ai-demo.js` `retainRecording` 成功后（`:260` 附近）

**校验（D5 三态）**：

| 条件 | 判定 | 动作 |
|---|---|---|
| 文件不存在 | 标记失效 | 不再保护；可清理该映射 |
| 文件存在 + 指纹匹配 | 有效保护 | 永久保护 |
| 文件存在 + 指纹不匹配 | **旧标记不保护新文件** | 按「未被主动保存」处理（需谨慎：原资产已被替换） |
| 指纹计算异常 | **不确定** | **fail-closed：继续保护** |

**存储结构的两表建议（M3 审查员提出，主会话认同）**

| 表 | 用途 | 必要性 |
|---|---|---|
| `asset_records` | 资产身份/路径/指纹/创建时间/状态/是否主动保存/引用摘要 | D2 要求；⚠️ **不得通过序列化 `_internalStore` 实现** —— 那会把「活动会话资产」误当「持久资产」，且丢失「是否主动保存」「是否有其他有效引用」两个必需字段 |
| `pending_ops` | 未完成的归档/转移操作（workId、srcPath、dstDir、state） | D7 重启恢复 + §10 八种事务情形自愈 |

注意：这两张表是**设计建议（尚未实现）**，且 D4 明确「不为此单独增加数据库 schema」指的是**不新增「保存标记」专用表** —— `savedVideo:` 走 `settings_kv`。`asset_records` / `pending_ops` 是否需要独立表，需 GPT 裁定（§16-Q8）。

**性能约束（GPT 明确要求核查）**：`_fileSha256`（`main.js:2296-2322`）使用**同步** `fs.readSync` 循环，1MB 分块。视频可达数百 MB ⇒ **主进程阻塞数秒**。标记校验若在每次扫描时对全部候选计算指纹，将造成明显卡顿。

建议：
1. 指纹**只在写入标记时计算一次**并落库（发布/保存时刻，用户已在等待）
2. 判定时**先比 size + mtimeMs**（廉价）——不一致才计算完整指纹
3. 若必须异步化，则用 `crypto.createHash` + `fs.createReadStream`（异步），并把判定移出主线程同步路径

---

## 8. 统一资产状态转换表

| # | 原状态 | 触发事件 | 新状态 | 持久化记录 | 文件操作 | 保护条件 | 失败恢复 |
|---|---|---|---|---|---|---|---|
| 1 | （无） | 录屏开始 | 创建中 | 无 | 写 `temp/videos/recorder/` | — | 失败无残留（recorder 内部处理） |
| 2 | 创建中 | 录屏停止 | 临时生成完成 | 仅 `_internalStore`（内存） | 文件已在盘 | — | 进程退出即失身份 |
| 3 | 临时生成完成 | 合成完成 | 正在使用 | 无 | 写 `temp/videos/final/final-*.mp4` | 会话内 `protectPaths` | 失败删半成品（`caption-burn` 内部） |
| 4 | 正在使用 | 用户点「保留录屏」 | **用户主动保存** | 当前无（D4 建议补 `savedVideo:`） | **移动** `recorder/` → `videos/` | 移动前校验源在 recorder 根内 | 回滚主文件+sidecar（`ai-demo.js:216-251`） |
| 5 | 正在使用 | 用户点「保存视频」 | **用户主动保存** | 当前无（D4 建议补） | **复制** `final/` → `saved-videos/` | 源须在受管目录内且非空 | 半成品不回收（缺口 V4） |
| 6 | 正在使用 | 即时发布成功 | **归档成功** | `finalVideo:<ownerId>` | **复制** → `work-videos/` | SHA-256 去重；映射写入前不删源 | 映射写失败 ⇒ 源文件不动 |
| 7 | 正在使用 | 计划真实发送成功 | **等待归档** | 当前无（D7 要求持久化） | 尚未转移 | `simulated=0` + 真实回执 + 归属可确认 | **无持久化重试状态（缺口 T1）** |
| 8 | 等待归档 | 归档成功 | **归档成功** | `finalVideo:<ownerId>` | 复制 → `work-videos/` | 同上 | 需重启恢复（D7 要求） |
| 9 | 临时生成完成（草稿归属） | 作品落库 | 关联作品 | `finalVideo:draft_*` → `finalVideo:<workId>` | 映射迁移 | 草稿映射也构成保护 | `releaseDraftFinalVideoMapping` 可释放孤儿草稿键 |
| 10 | 关联作品 | 计划创建 | **关联计划任务** | `plan_stages.copy[平台].videoPath` | 无 | 计划引用即保护 | 未完成计划 ⇒ 保留 |
| 11 | 关联计划任务 | 计划真实发送成功 | **等待归档** | 同上 + 需新增待归档 | 转移 | 同 #7 | 缺口 T1 |
| 12 | 关联作品 | 作品删除，无其它引用且未主动保存 | **删除作品后未关联** | 当前是**直接删除** | **当前 `unlinkSync`**（D9 要求改为移动） | 其它作品/草稿引用 ⇒ 保持原位 | 移动失败时映射已删（缺口 D1） |
| 13 | 删除作品后未关联 | —— | （保持，用户管理） | 无 | 无 | **永久保护（D6-B）** | —— |
| 14 | 临时生成完成 | 作品完成 + 完整引用判定通过 | **清理候选** | 无（内存 token） | 无 | 5 分钟新鲜度 + 活动资产 | 扫描即撤销 token |
| 15 | 清理候选 | 用户确认 | **清理执行中** | 一次性 token（10 分钟 TTL） | `unlink` | 重新 lstat+realpath+identity | 失败按单文件跳过 |
| 16 | 清理执行中 | unlink 成功 | **清理成功** | 无 | 文件已删 | — | —— |
| 17 | 清理执行中 | unlink 失败 | **清理失败** | 无 | 文件仍在 | —— | 计入 failed，不影响其它 |
| 18 | 任何 | 判定异常/DB 不可用/指纹失败/路径无法确认 | **状态不确定** | —— | **绝不删除** | fail-closed | —— |

### 8.1 状态分类归属

| 类别 | 状态 |
|---|---|
| **永久保护** | 用户主动保存（录屏/成品）、删除作品后未关联、归档成功、关联作品/草稿/计划 |
| **只允许移动** | 关联作品 → 删除作品后未关联（唯一允许的跨目录移动） |
| **可进入自动清理** | 临时生成完成（经完整判定）、清理候选、临时音频类 |
| **只能由用户主动删除** | 用户主动保存（录屏/成品）、删除作品后未关联 |
| **任何不确定必须跳过** | 状态不确定、清理失败（保留待重试） |

---

## 9. 统一引用保护矩阵

| 引用来源 | 保护规则 | 当前实现 | 缺口 | 建议 |
|---|---|---|---|---|
| 作品 `finalVideo:<workId>` | 有效引用即保护 | `store.js:3568-3581` | 无 | 保留 |
| 草稿映射 `finalVideo:draft_*` | 有效引用即保护 | `store.js:3568-3581` + `video-cache-cleanup.js:404` | 无 | 保留 |
| 计划任务 `copy[平台].videoPath` | 有效引用即保护 | `store.js:3486-3540`（多平台） | 未覆盖发布记录 | 保留 + 补发布记录 |
| **发布记录 `pubs`** | 有效引用即保护 | **完全不参与判定** | **表无本地路径列** | D10：v13 加 `video_path`；历史记录借 `work_id` 反查 |
| **用户主动保存标记** | 有效标记即保护 | **无标记机制**（仅目录位置） | **D4/D5 未实现** | 新增 `savedVideo:<sha256>`（`settings_kv`，零迁移） |
| 正在使用的资产 | 保护 | 视频：`protectPaths` + 活动资产；**音频：完全无** | **音频侧缺口 A3** | 音频侧补会话内保护集合 |
| 待归档资产 | 保护 | **无此状态** | **D7 要求** | 新增持久化待归档记录 |
| 未关联最终视频目录 | 不参与自动清理 | 目录尚不存在 | D6 要求新增 | 新增时**禁止**加入清理白名单 |
| 字幕 / 静帧 | — | 无引用判定，且**永不清理** | 缺口 V1 | 纳入或显式排除并说明 |
| `source/` `work/` 工作副本 | — | 无引用判定，且**永不清理** | 缺口 V2 | 明确归属与清理时机 |

### 9.1 GPT 指定的特别情形

| 情形 | 结论 |
|---|---|
| 历史发布记录无 `video_path` | **当前无保护**。D10 要求：借 `work_id` + 作品映射 + 计划映射反查；**无法可靠识别 ⇒ 保护候选，不得当作无引用** |
| 作品删除后发布记录是否仍保护 | **当前不保护**（`pubs` 不参与判定）。GPT 裁定答案：**继续保护**。且 `store.deleteWork` 会**删除该作品的发布记录**（`main.js:2760` 注释「作品行 + 发布记录 + 计划 + 自己的映射」）⇒ 删除作品后发布记录本身即消失，保护依据被一并抹除 |
| 指纹计算失败 | 视频侧已正确处理：`_fileSha256` 返回空串 ⇒ `main.js:2427-2433` 保守失败（不写映射、不删源）。**音频侧无指纹概念** |
| 数据库不可用 | 已正确处理：`main.js:84-88` 抛 `ROKIT_STORE_UNAVAILABLE` ⇒ final 整组禁止删除；`video-cache-cleanup.js:461-470` 组级 fail-closed + 撤销全部 token |
| 部分引用扫描失败 | 已正确处理：`store.js:3609-3615` `scan.error` ⇒ `ok:false` ⇒ 保留 |
| 引用信息不完整 | 已正确处理：`store.js:3525-3535` 有计划无任务行 ⇒ `unconfirmed=true` ⇒ 保留 |

**统一原则「不能证明无引用，就不能认定无引用」—— 视频侧已贯彻；音频侧、发布记录侧、用户保存侧三处尚未贯彻。**

---

## 10. 文件移动与数据库一致性分析

### 10.1 八个事务边界的逐一结论

| # | 情形 | 当前行为 | 证据 | 评价 |
|---|---|---|---|---|
| 1 | 文件操作成功、数据库更新失败 | **归档**：复制成功但 `upsertSettingKv` 抛错 ⇒ 返回 `archive-map-failed`，**源文件不动**；**删除作品**：作品数据已删、文件删除失败 ⇒ 留孤儿文件，**映射已丢失无法回滚** | `main.js:2501-2511`；`main.js:2794-2800` | 归档可 / 删除不可 |
| 2 | 数据库更新成功、文件操作失败 | 归档路径不适用（**文件在前、映射在后**，顺序正确）；删除作品路径：文件删除失败但作品+映射已删 | 同上 | 有风险 |
| 3 | 文件复制成功、源文件删除失败 | 归档用 `copyFileSync` **不删源**，天然规避；`retainRecording` 用 rename，跨卷时 copy+unlink（`ai-demo.js:151-159`）失败会回滚 | `main.js:2461`；`ai-demo.js:151-159,216-221` | 可 |
| 4 | 进程在文件操作中途退出 | 归档：文件已复制但映射未写 ⇒ **归档成孤儿**，且 `_findArchivedBySha256` 下次会**复用**它；删除作品：作品已删、文件未删 ⇒ 孤儿文件永久残留 | `main.js:2425-2441`；`main.js:2792-2800` | 中 |
| 5 | 重启后原路径与目标路径同时存在 | 归档场景正常（源本就保留）；**无自动检测机制** —— 映射指向目标时，源文件成为未受管的重复副本 | `main.js:2443-2497` | 中 |
| 6 | 重启后两个路径都不存在 | 映射指向已消失文件 ⇒ `assessFinalVideoCleanup` 仍返回「仍是作品最新成品视频」⇒ **永久保护一个不存在的路径** | `store.js:3598-3602`（不检查文件存在性） | **高** |
| 7 | 目标文件已存在且内容不同 | 归档：`_uniqueArchivePath` 生成 `-1/-2` 编号，**不覆盖**；删重按 SHA-256，内容不同 ⇒ 不命中，复制新文件 | `main.js:2360-2370`；`main.js:2424-2441` | 可 |
| 8 | 数据库与实际文件状态不一致 | 视频侧部分处理（size/mtime/ino 比对）；**映射层不校验文件存在性** ⇒ 情况 6 未覆盖 | `video-cache-cleanup.js:104-118`；`store.js:3598-3602` | **高** |

### 10.2 推荐的可恢复操作顺序

**归档（当前顺序基本正确，建议补充待归档记录）**

    1. 写持久化「待归档」记录 {workId, srcPath, state:'pending'}   ← 缺失
    2. 校验源（白名单 + .mp4 + 存在 + 非空）
    3. 内容去重（SHA-256）
    4. 复制到 work-videos/（唯一编号，不覆盖）
    5. 校验目标（存在 + 普通文件 + 非空 + 同尺寸）
    6. 写映射 finalVideo:<workId>
    7. 删除「待归档」记录
    8. 失败 ⇒ 保留「待归档」记录，不删源文件

**删除作品后转移（D9 要求的正确顺序）**

    1. 完整引用判定（作品+草稿+计划+发布记录+主动保存标记）
    2. 若有引用或状态不确定 ⇒ 保持原位，结束
    3. 写「待转移」记录 {workId, srcPath, dstDir}
    4. 移动文件到未关联目录（不覆盖）
    5. 校验目标
    6. 删除作品的 finalVideo 映射（不是先删作品数据！）
    7. 删除「待转移」记录
    8. 失败 ⇒ 保留源文件与映射，回滚「待转移」记录

**幂等规则**：
- 所有转移/归档必须先写「待处理」记录，再动文件
- 重启时扫描待处理记录：目标存在且源不存在 ⇒ 补写映射后清记录；两者都在 ⇒ 校验指纹后决定保留哪个；两者都不在 ⇒ 标记失败待人工

### 10.3 三个必须进入设计的原子性问题

| 问题 | 现状 | 风险 | 建议 |
|---|---|---|---|
| **Q1 SHA-256 性能** | `main.js:2296` 同步 `readSync` 循环，1MB 分块 | 数百 MB 视频 ⇒ 主进程阻塞数秒 | 写入时算一次并落库；判定时先比 size+mtime，不一致才全量算；必要时改异步流 |
| **Q2 发布记录 vs 作品引用优先级** | `pubs` 不参与判定；`store.deleteWork` 会删该作品的发布记录 | 作品删除 ⇒ 发布记录消失 ⇒ 保护依据被抹除 | GPT 裁定：**继续保护**。需确认删除作品时发布记录是否应保留或转存 |
| **Q3 归档与映射更新原子性** | 顺序正确但**无持久化待归档状态** | 进程中途退出 ⇒ 孤儿归档无法识别 | 补「待归档」持久化记录 + 重启恢复 |

---

## 11. 重启和异常退出恢复分析

| 资产类别 | 重启后能否识别 | 依据 | 异常退出是否遗留 | 是否会自动清理 |
|---|---|---|---|---|
| 临时音频 | 仅文件名正则 | `ai-voice-cleanup.js:99-121` | 遗留 | 启动时清（`main.js:6196`） |
| 临时录屏 | **仅 5 分钟窗口** | `video-cache-cleanup.js:34` | 遗留 | 否（无启动清理） |
| `temp/videos/final` 孤立成品 | **永不清理** | `store.js:3604-3608` | 遗留 | 否 |
| `temp/videos/final` 字幕/静帧 | **永不清理** | `video-temp-cleanup.js:158-161` | 遗留 | 否 |
| `temp/videos/source` / `work` | **永不清理** | 无清理入口 | 遗留 | 否 |
| 归档成品（`work-videos/`） | 靠 `finalVideo:` 映射 | `store.js:3568` | 遗留 | 仅删除作品时回收 |
| 用户保存成品 | 靠目录位置 | `saved-videos/` | 遗留 | 否（正确） |
| 用户保存录屏 | 靠目录位置 | `videos/` | 遗留 | 否（正确） |
| 待归档中间态 | 无此状态 | 无持久化记录 | 遗留 | 否 |

**结论**：异常退出后遗留是**普遍现象**，但当前只有音频有启动清理。视频侧全部依赖用户手动清理（D3 已裁定本阶段不做自动恢复，故这是**已知且被接受的状态**，不是缺陷）。

**真正的缺陷**是那些**连手动清理都覆盖不到**的：`final/` 的孤立成品、字幕/静帧、`source/`、`work/` —— 缺口 V1、V2。

---

## 12. 现有测试覆盖与缺口

### 12.1 本轮执行的测试

    cd ai-launch-master
    npx jest tests/video-cache-cleanup.test.js tests/video-temp-cleanup.test.js \
               tests/ai-voice-cleanup.test.js tests/work-video-reclaim.test.js \
               tests/work-video-archive.test.js tests/manual-recording-retain.test.js \
               tests/caption-save-final.test.js

**结果：7 suites / 261 tests 全部通过**（环境：Windows / PowerShell 5.1 / Node.js / Jest；未启动 Electron；未访问生产 userData；未操作 Keytar/OAuth/发布 API；未执行真实删除/移动/归档；未修改数据库）。

### 12.2 覆盖情况（测试确实调用真实生产源码）

`tests/video-cache-cleanup.test.js`（92 项）—— 真实 `require` 生产模块（`:38`），断言密集：
- recorder 组 A1–A12（活动资产保护、5 分钟窗口、孤儿 sidecar、枚举异常整组禁止）
- final 组 B13–B22（作品映射/pending/running/needs_review/failed/草稿/会话 protectPath/DB 异常/孤立可清）
- 文件系统安全 C23–C38（symlink、junction、目录、路径穿越、token 失效、EPERM/EBUSY/EACCES、部分失败、dryRun）
- IPC 契约 D39–D41（三个窄范围通道、scan 忽略一切参数、open-folder 只接受 recorder/final）

`tests/work-video-reclaim.test.js`（约 30 项）—— 覆盖删除作品的引用判定与回收，含：
- 用例 6「`temp/videos/final/` 中的视频绝不删除」、用例 7「`saved-videos/` 与 `videos/` 绝不删除」
- 用例 12「文件删除失败：作品数据仍保持已删除，并返回明确结果」⇒ **现有测试锁定的是「删除」语义，与 D9「转移」冲突，S4 实施时必须同步改预期**

### 12.3 测试缺口

| 缺口 | 对应问题 | 建议 |
|---|---|---|
| 无音频 symlink 拒绝测试 | 缺口 A1 | `ai-voice-cleanup.test.js` 补 symlink 用例 |
| 无音频「用户同名文件被删」测试 | 缺口 A1 | 补「同名但非 Rokit 生成」用例 |
| 无 `savedVideo:` 标记持久化/重启测试 | D4/D5 | S2 新增 |
| 无指纹不匹配 / 计算失败测试 | D5 三态 | S2 新增三态用例 |
| 无发布记录引用测试 | D10 | S3 新增（需先有 schema） |
| 无「映射指向不存在文件」测试 | 情况 6 | S3 新增 |
| 无「待归档」重启恢复测试 | D7 | S5 新增 |
| 无 `final/` 孤立成品清理测试 | 缺口 V1/E5 | S3/S6 新增 |
| 无字幕/静帧清理归属测试 | 缺口 V1 | S6 明确 |
| 无 `source/`/`work/` 清理归属测试 | 缺口 V2 | S6 明确 |
| 无 SHA-256 大文件性能测试 | Q1 | S2 补性能断言或改异步 |

---

## 13. 风险清单（按严重程度排序）

| # | 风险 | 严重度 | 证据 | 影响 |
|---|---|---|---|---|
| R1 | 映射指向**已不存在的文件**时仍永久保护 | 高 | `store.js:3598-3602` 不校验文件存在性 | 磁盘无法回收；与 D5「文件不存在→标记可失效」冲突 |
| R2 | 删除作品后**发布记录被一并删除** | 高 | `main.js:2760` 注释「作品行 + 发布记录 + 计划 + 自己的映射」 | 保护依据被抹除，违反 GPT「发布记录仍保护」裁定 |
| R3 | 音频清理**跟随符号链接** | 高 | `ai-voice-cleanup.js:59` 用 `fs.statSync` | 外部文件可能被删；视频侧已用 `lstatSync` 拒绝 |
| R4 | 删除作品路径**直接删除**而非转移 | 高 | `main.js:2713` `fs.unlinkSync` | 与 D9 直接冲突；现有测试锁定删除语义 |
| R5 | 删除失败时**作品与映射已删**，无法回滚 | 高 | `main.js:2794-2800` | 孤儿文件 + 业务状态不一致 |
| R6 | `final/` 中**字幕/静帧永不清理** | 中 | `video-temp-cleanup.js:158-161` | 磁盘持续增长 |
| R7 | `source/`/`work/` 工作副本**永不清理** | 中 | 无清理入口 | 磁盘持续增长 |
| R8 | `_fileSha256` **同步阻塞主进程** | 中 | `main.js:2296-2322` 同步 `readSync` | 大视频导致 UI 卡顿数秒 |
| R9 | 音频资产**无持久化记录/无引用保护** | 中 | `ai-voice-cleanup.js:37-70` | 重启后仅靠文件名识别；用户同名文件被删 |
| R10 | **无待归档持久化状态** | 中 | 全仓库无 `archive_pending` 类键 | 进程中断 ⇒ 孤儿归档 |
| R11 | `final/` 孤立成品**永不清理** | 中 | `store.js:3604-3608` | 规则 D 名存实亡 |
| R12 | renderer group **静默归一化** | 低 | `index.html:3646` | 新 group 会被吞（非安全漏洞，主进程仍拒绝） |
| R13 | 用户保存成品**半成品不回收** | 低 | `video-source.js:583-599` | 残留无效文件 |
| R14 | 悬空 `shell:reveal`/`clipboard:write` | 低 | `preload.js:295-296` 无 handler | D8 裁定本专项不处理 || R15 | **两个 `final` 正则口径分歧** | 高 | `video-temp-cleanup.js:56` vs `video-cache-cleanup.js:32` | 自动删不掉、手动能删；两套清理对同一资产的定义不同 |
| R16 | **删除作品级联删除 `pubs`** | 高 | `store.js:1313`（SQLite）/ `store.js:1332`（JSON） | 违反 D10「不得删除历史发布记录」；发布成功视频的唯一痕迹消失，边界 #2 不被保证 || R17 | 自动清理**仅单路径 `protectPaths`**，无活动资产枚举 | 中 | `video-temp-cleanup.js:139-141`（单路径）对比 `video-cache-cleanup.js:250-283`（`collectActivePaths` 完整枚举） | 多成品并行或用户正观看时，自动清理可能删除正在使用的文件；手动清理有完整枚举保护而自动清理没有 |

---

## 14. S2–S8 的依赖关系和前置条件

    S1  版本控制基线（D1：不擅自提交）
         |
    S1.5 本报告（只读设计，已完成）
         |
    S2  主动保存标记（D4/D5）
        前置：R3 音频 symlink 修复策略、R8 指纹性能方案
         |
    S3  统一引用判定（D10）
        前置：pubs v13 schema 迁移、R1 映射存在性校验、R2 发布记录保留策略
         |
    S4  删除作品后转移（D9）
        前置：S3 完成、R5 回滚模型确定、work-video-reclaim.test.js 预期同步更新
         |
    S5  计划归档 + 重启恢复（D7）
        前置：S3 完成、待归档持久化设计确定、needs_review 边界确认
         |
    S6  自动清理完善
        前置：S3/S4/S5 完成、R6/R7/R9/R11 归属明确、音频侧保护补齐
         |
    S7  IPC 与界面（D6/D8）
        前置：S2/S3 状态语义确定（否则 UI 返工）
         |
    S8  回归与独立验收

---

## 15. 推荐的最小改动实施顺序

1. **先补保护面缺口（不改架构）**：音频 symlink 拒绝（R3）、映射存在性校验（R1）—— 纯加固，风险低、收益高。
2. **S2 主动保存标记**：`savedVideo:<sha256>` 写入 + 三态校验 + 廉价比对（size/mtime 优先，指纹兜底）。
3. **S3 统一引用判定**：pubs v13 + 发布记录纳入 + 映射存在性校验 + 历史记录反查。
4. **S4 删除作品转移**：先写「待转移」记录再动文件，移动失败保留源与映射；同步更新既有测试预期。
5. **S5 计划归档**：复用 S4 的待处理记录模式。
6. **S6 自动清理**：把 R6/R7/R11 明确归属；音频侧补会话内保护。
7. **S7 界面**：最后做。

---

## 16. 仍需 GPT 或用户决定的问题

| ID | 问题 | 背景 | 建议 |
|---|---|---|---|
| **Q1** | 删除作品时，其**发布记录是否应保留**（转移到独立记录）？ | `store.js:1313` `DELETE FROM pubs WHERE work_id = ?` 级联删除 ⇒ R2/R16。GPT 已裁定「发布记录仍保护视频」且 D10「不得删除历史发布记录」，但当前实现直接物理删除 | 建议改**软删除**（加 `work_deleted` 标记，保留 `video_path` 以维持保护）。若维持级联删除，则作品删除后视频**无任何保护依据**，边界 #2 必然被破坏 |
| **Q2** | 字幕 `sub-*.ass` 与静帧 `frz-*` 是否纳入自动清理？ | 缺口 V1。当前永不清理 | 建议纳入（它们是纯临时产物） |
| **Q3** | `temp/videos/source/` 与 `temp/videos/work/` 的清理归属？ | 缺口 V2。当前永不清理 | 需明确生命周期终点；work 可在转码完成即清，source 需等引用解除 |
| **Q4** | 音频资产是否需要与视频同等的「引用保护 + identity 校验」？ | 缺口 A1/A3 | 建议至少补 symlink 拒绝 + 会话内保护集合 |
| **Q5** | 指纹计算是否允许在主进程同步执行？ | Q1、R8 | 建议：写入时算一次落库；判定时先比 size+mtime |
| **Q6** | 未关联最终视频目录的**具体路径名**？ | D6 要求新增独立目录 | 建议 `unlinked-videos/`（在 `RELATIVE_DIRS` 新增，不改任何现有目录） |
| **Q7** | 「映射指向不存在文件」应如何处理？ | R1 | 建议：判定时校验文件存在性；不存在则映射不构成保护（与 D5 一致） || **Q8** | 资产生命周期记录与待处理操作，是否需要**两张独立表**（`asset_records` + `pending_ops`）？ | D2 要求持久化生命周期记录；D4 只免除了「保存标记专用表」。§10 八种事务情形的自愈需要 pending 记录 | 建议：pending_ops 独立表（有事务性需求）；asset_records 可用 `settings_kv` 前缀承载以**避免 schema 迁移**。需 GPT 在「零迁移」与「结构化」之间裁定 |

---

## 17. 只读执行与无副作用证据

### 17.1 未修改任何代码
- 本轮**唯一**写操作是创建本报告 `Reports/ROKIT-MANUAL-CLEANUP-S1.5-lifecycle-model.md`
- 所有生产/测试文件均为只读操作（read / grep / glob）
- §1.2 的 17 个文件 SHA256 与第三阶段基线**逐字一致** ⇒ 无生产文件被改动

### 17.2 未删除任何文件
- 未执行任何 `rm` / `del` / `Remove-Item` / `fs.unlink` / `fs.rm`
- 未执行真实视频清理、归档或作品删除
- 未执行 `git add` / `commit` / `reset` / `clean` / `checkout` / `restore` / `stash`
- `git status --short` 106 行 → 106 行（仅新增 `Reports/` 目录）

### 17.3 未改变数据库
- 未启动 Electron 实例，未触碰生产 userData
- 未执行任何 SQL 写入或迁移（**未**实施 D10 的 v13）
- 未运行 `verify-sqlite-basic.js` / `verify-store-ytrepair.js` / `verify-userdb-repair.js`
- 未操作 Keytar / OAuth / 真实发布 API

### 17.4 未启动 M4、未实施任何修复
- 本轮仅派发 M3 只读审查；未派发 M4
- 所有修复建议均在 §15 标注为「建议」，未实施任何一项

### 17.5 执行的命令与测试

    git rev-parse --abbrev-ref HEAD / git rev-parse HEAD
    git status --short / git status --short -uall
    git diff --cached --name-only / git diff --name-only
    Get-FileHash -Algorithm SHA256 <17 个生产文件>
    npx jest tests/video-cache-cleanup.test.js tests/video-temp-cleanup.test.js \
               tests/ai-voice-cleanup.test.js tests/work-video-reclaim.test.js \
               tests/work-video-archive.test.js tests/manual-recording-retain.test.js \
               tests/caption-save-final.test.js

### 17.6 结论

**S1.5 只读核查已完成，等待用户和 GPT 审阅。未经明确授权，不得继续任何实施任务。**

---

## 18. 证据等级说明

本报告所有结论按下列等级标注，未标注者为**已由当前源码验证**：

| 等级 | 含义 |
|---|---|
| 已由当前源码验证 | 直接读到生产代码并给出 `文件:行号` |
| 已由测试验证 | 有对应测试用例且本轮实测通过 |
| 仅从代码推断 | 由调用链推导，未直接实测 |
| 尚未验证 | 需实机或进一步只读验证 |
| 设计建议 | **GPT/本报告的建议，尚未实现** |

---

**S1.5 只读核查已完成，等待用户和 GPT 审阅。未经明确授权，不得继续任何实施任务。**
