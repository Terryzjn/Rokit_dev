# ROKIT-MANUAL-CLEANUP-002 · 视频资产生命周期、自动清理与手动管理设计审查报告

- 审计日期：2026-12-07
- 阶段：第二阶段只读设计审查（承接 ROKIT-MANUAL-CLEANUP-001）
- 执行方式：M3 审查员（m3-reviewer）+ 主会话独立复核全部关键结论
- 仓库：C:/workspace/rokit

> **核心结论摘要（先看这里）**
> 1. **「用户主动保存」目前没有可靠的持久化区分机制** —— caption:save-final 只做文件复制到 saved-videos/，**不写任何数据库映射或状态标记**。系统无法区分「用户主动保存的成品」与「自动归档的成品」，两者仅靠**所在目录**区分。这是本次审查最重要的发现。
> 2. **规则 A（用户主动保存的最终成品）当前依赖「目录位置」而非「状态字段」实现保护**，物理上是安全的（saved-videos/ 不在任何清理白名单内），但**逻辑上无法回答「这个无关联视频是不是用户主动保存的」**。
> 3. **规则 D（无关联且未主动保存的最终成品）当前完全未实现** —— 没有任何自动清理入口会处理「既不在 temp/videos/final/、也没有映射」的孤立成品文件。
> 4. **规则 B（计划任务关联）保护完整，但「计划发送成功后转移到关联文件夹」当前未实现** —— 五个 plan executor 中**没有任何一个**调用归档逻辑。
> 5. **临时音频/视频的清理触发时机正确** —— 清理严格排在「归属转正 + 归档补挂」之后，避免了计划快照指向已删文件的时序 bug。

---

## 1. 最终业务规则（本次审查依据的权威口径）

### 1.1 临时音频和视频
自动清理范围：临时音频、临时视频、临时配音/语音文件、临时字幕相关文件、**未被用户主动保存的手动录屏视频**。作品完成发布后按生命周期自动清理。

约束：
- **不得**把「作品发布完成」等同于「所有文件都可以删除」——必须逐项核实引用与使用状态
- 发布成功/失败/取消/重试各状态需分别判定
- 异常退出或重启后不得遗留临时文件
- 临时文件可能存在跨作品引用

### 1.2 用户主动保存的手动录屏
用户资产。不允许自动清理；不允许因超时间/无作品关联/数据库无记录而删除；清理界面应提醒存在这类视频；提供打开原保存目录入口；删除由用户在系统文件管理器自行决定。

### 1.3 最终成品视频（四类）
| 类别 | 规则 |
|---|---|
| **A. 用户主动保存的最终成品** | 用户资产。即使无作品/计划关联也不自动清理；提供原保存目录入口；用户自行决定删除 |
| **B. 计划任务关联的最终成品** | 一旦被计划任务关联必须保护；计划发送成功前不允许自动清理；失败/等待/重试/尚未执行时继续保留；计划发送成功后转移到关联文件夹并保留 workId 与计划任务关联 |
| **C. 即时发布成功的最终成品** | 平台发送成功后转移到关联文件夹；保留作品及发布相关映射；转移失败时不能误删原始视频，必须有明确失败恢复机制 |
| **D. 无关联且未主动保存的最终成品** | 作品完成后检查作品/计划/发布/其他业务关联；确认无有效关联且无进行中流程后纳入自动清理；关联状态不确定时不得清理；**不得仅凭某一个数据库字段缺失就判定为可删除** |

**用户主动保存优先于自动清理规则。** 无关联 ≠ 一定可删除，必须先判断是否被用户主动保存。

### 1.4 三种状态必须区分
① 系统按发布成功自动转移到关联文件夹 ② 用户主动保存 ③ 临时文件等待自动清理。**不得混用一个简单「已保存」标记导致误删。**

---

## 2. 仓库基线

| 项 | 值 | 取证 |
|---|---|---|
| branch | main | git rev-parse --abbrev-ref HEAD |
| HEAD | 1368642db3ca73d206cd10f420ba5577e9e8ecaa | git rev-parse HEAD |
| status 总条目 | **106** | git status --porcelain=v1 计数 |
| staged | **0** | git diff --cached --name-only |
| modified | **40** | git diff --name-only |
| untracked | **106** | git status 中 ?? 计数（含 Reports/） |

> 说明：相比第一阶段（105 条），唯一增量是第一阶段生成的 Reports/ 目录。本轮**未**新增任何工作区改动。

### 2.1 生产文件 SHA256（本轮重新计算）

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
| index.html | 1ACB4AAE6BD7990C49E911535661E0159B81222D84761DC5FF139E26F9DE1AF6 |

> 与第一阶段哈希逐字一致 ⇒ 审计期间无生产文件被改动。

---

## 3. 临时音频和视频生命周期

### 3.1 目录与创建位置

| 内容 | 目录 | 证据 |
|---|---|---|
| AI 语音 / TTS 中间文件 / 配音段 | userData/temp/voices/ | ai-voice-cleanup.js:83、caption-burn.js:333 |
| 成品视频 final-*.mp4 | userData/temp/videos/final/ | caption-burn.js:37-54,291-294 |
| 字幕 sub-*.ass、静帧 frz-* | 同上（与成品同目录） | caption-burn.js:54 |
| 手动录屏临时文件 | userData/temp/videos/recorder/ | recorder.js:24-29 |
| 用户上传视频工作副本 | userData/temp/videos/source/ | video-source.js:155 |
| 转码中间物 | userData/temp/videos/work/ | ai-demo.js:266-284 |

### 3.2 清理触发时机与真实判定条件（通过）

**AI 语音清理（ai-voice:cleanup）**
- 作品完成时由 renderer 调用：index.html:15627（launch 正常路径）、index.html:15665（savePlanAndGo）、index.html:21256（完成态）
- 启动时清理上次会话遗留：main.js:6191-6200
- 退出时清理：main.js:6757-6768（before-quit）
- 清除范围：仅 temp/voices/ 下 rokit-tts-speaker-*、rokit-tts-in-*、rokit-tts-out-*、voice-* 前缀（ai-voice-cleanup.js:99-121）
- **不触碰**：voice-profiles/（用户原始音源）、temp/videos/final/ 下的成品与字幕

**临时成品视频清理（video-temp:cleanup）**
- 触发点：作品流程最终完成（launch / savePlanAndGo / skipPlanAndGo / 直接完成发布入口）
- **关键时序（通过）**（index.html:21267-21286）：清理**排在归属转正 + 归档补挂之后**，注释明确说明两个原因：
  1. planTransferAfterSave 的 savePlan() 会把成品路径快照进 plan_stages.copy[平台].videoPath，清理早于它会让快照指向**已删除**的文件
  2. planReassign 会把 finalVideo 映射从草稿键搬到真实作品键，清理必须在迁移之后
- **真实判定条件**：store.assessFinalVideoCleanup(filePath, { managed: true })（store.js:3551）
  - 仍是作品最新成品 → 保留
  - 仍被未完成计划引用（pending/running/needs_review/failed）→ 保留
  - 引用关系无法确认 → 保留
  - 既不是最新、也无未完成引用 → **可删**
- **保护路径**：当前会话内存里的 state.__captionFinalVideo.path 一律保留（index.html:14506-14510、video-temp-cleanup.js:159-167）
- **失败不阻塞**：全程 try/catch，静默失败（index.html:21284）

### 3.3 发布各状态的判定差异

| 状态 | 判定 | 证据 |
|---|---|---|
| 发布成功（自动发送） | 归档 + 清理，排在其后 | index.html:21267-21286 |
| 手动确认发布成功 | 归档 + 清理 | index.html:14012-14060、18759/18789/19088/19102/19711/20542/20584/20605/20614/20633 |
| 计划任务发送成功 | **无归档、无清理**（见 5.3） | plan executor grep 无匹配 |
| needs_review（YouTube 结果不确定） | 任务停在 needs_review，**绝不自动重传**；用户须显式 confirm-published 或 confirm-retry | plan-ipc.js:139-180 |
| 计划失败 | 仍算未完成 → 成品保留 | store.js:3628-3636 |
| 取消 | cancelled 不再阻塞清理 | store.js:3628-3631 |

### 3.4 异常退出 / 重启后的遗留

| 内容 | 启动时 | 退出时 |
|---|---|---|
| AI 语音 | 清理（main.js:6191） | 清理（main.js:6757） |
| 临时成品视频 | **不清理** | **不清理** |
| 手动录屏临时文件 | **不清理** | **不清理** |

> **缺口**：异常退出后 temp/videos/final/ 的孤立成品与 temp/videos/recorder/ 的临时录屏会残留，直到用户手动清理。规则要求「异常退出或重启后是否会遗留临时文件」被明确回答 —— 当前答案是：**会遗留，但有手动清理兜底**（recorder 组 + final 组）。

### 3.5 跨作品共用文件
- 成品视频文件名带时间戳（final-<stamp>.mp4，caption-burn.js:294）⇒ 每次合成独立文件，**不跨作品共用**
- 计划阶段引用是**路径精确匹配**（store.js:3512）⇒ 跨作品引用会被正确识别
- _collectPlanVideoReferences 遍历**全部** listAllPlanStages()（store.js:3506）⇒ 跨作品计划引用不漏
- 但**发布记录（pubLog / pub_records）不参与**引用判定 —— 见风险 R2

---

## 4. 手动录屏生命周期

### 4.1 四阶段状态机

| 阶段 | 目录 | 保护 | 证据 |
|---|---|---|---|
| 正在录制 | temp/videos/recorder/ | 会话级（_internalStore） | recorder.js:24-29 |
| 录制结束未保存 | temp/videos/recorder/ | 5 分钟新鲜度 + 会话级 | video-cache-cleanup.js:34,363 |
| **用户主动保存** | videos/ | **永久保护**（不在清理白名单） | ai-demo.js:197 |
| 已被作品/编辑流程引用 | videos/ 或仍在 recorder | 会话级 + 映射保护 | video-source.js:_internalStore |

### 4.2 主动保存的真实代码路径（通过）

```
UI「保留录屏」按钮
  → index.html:7010 retainManualRecording()
      只传 assetId，不传路径
  → preload.js:67 demoRetainRecording(assetId)
  → ai-demo.js:474 ipcMain.handle('demo:retain-recording')
  → ai-demo.js:166 retainRecording(opts)
      1. 从 videoSource.getInternalAsset(assetId) 取真实路径（不信任 Renderer）
      2. 校验源必须位于 recorderTempDir() 内
      3. 目标 userData/videos/，重名自动编号 -1/-2…（绝不覆盖）
      4. 移动主文件 + sidecar（<file>.meta.json）
      5. 更新 sidecar 内 filePath
      6. 用原 assetId 重新登记（Map.set 覆盖，id 不变）
      7. 任一步失败 → 主文件与 sidecar 一起回滚
  → 返回 { ok, asset, retained: true }
  → index.html:7021 同步 renderer 路径信息 + 按钮置「已保留」禁用
  → index.html:7049 toast「录屏已保留到 <绝对路径>」（5 秒）
```

### 4.3 重启后状态恢复（不完整）
- _internalStore 是**纯内存 Map**（video-source.js:311）⇒ **重启后全部丢失**
- 「已保留」的判定只依赖**文件是否位于 videos/** ⇒ 已保留资产**能**正确识别（目录即状态）
- 「录制结束未保存」的判定：重启后既无 _internalStore 记录，也无持久化标记 ⇒ 只能靠 5 分钟时间阈值
- **风险 R1**：重启后，录制结束但未保存、且已超过 5 分钟的录屏，会被当作普通临时垃圾进入删除候选

---

## 5. 最终成品视频生命周期

### 5.1 完整链路（规则 A/B/C/D 判定表）

| 规则 | 类别 | 当前状态 | 证据 |
|---|---|---|---|
| **A** | 用户主动保存的最终成品 | **物理安全，逻辑缺失** —— saved-videos/ 不在任何清理白名单内；但**无任何持久化标记**记录「此文件被用户主动保存」 | video-source.js:524-600、video-temp-cleanup.js:22、main.js:2584 |
| **B** | 计划任务关联的最终成品 | **保护完整，转移未实现** —— 保护判定覆盖 copy[平台].videoPath 全平台；但 plan executor 不做任何归档 | store.js:3486-3540、plan executor grep 无匹配 |
| **C** | 即时发布成功的最终成品 | **已实现** —— 归档到 work-videos/ + 写 finalVideo:<workId> 映射；失败不删源文件 | main.js:2375-2520、index.html:13849-13927 |
| **D** | 无关联且未主动保存的最终成品 | **未实现** —— 无任何清理入口处理「既不在 temp/videos/final/、也无映射」的孤立成品 | 全仓库无对应实现 |

### 5.2 规则 C（即时发布成功）的真实实现（通过）

**归档函数 archiveFinalVideoForWork(workId, videoPath)**（main.js:2375-2520）

1. normalizeVideoOwnerId(workId) 归属校验（main.js:2388-2398）
2. resolveFinalVideoFile(videoPath) 白名单 + .mp4 + 存在 + 非空（main.js:2401-2412）
3. 目标目录 work-videos/（main.js:2289）
4. **内容去重**：SHA-256 判重，命中则复用已有归档，不产生第二份副本（main.js:2424-2441）
   - 指纹算不出来 ⇒ **保守失败**：不写映射、不删源文件（main.js:2427-2433）
5. 复制（不覆盖）→ 校验存在/普通文件/非空/与源同尺寸（main.js:2443-2497）
   - 校验失败 ⇒ unlinkSync(dest) 删除半成品并返回失败（main.js:2487-2497）
6. **校验通过后才写映射** finalVideo:<workId>（main.js:2501-2511）
   - 写映射失败 ⇒ **源文件保持不动**，返回 archive-map-failed
7. **原文件保留**（copy 而非 move）⇒ 转移失败绝不失原视频

**失败恢复机制（通过）**
- 归档失败 ⇒ toast「成品视频归档失败（不影响本次发布结果，可稍后重试）」（index.html:13920-13924）
- 归档异常 ⇒ toast「成品视频归档异常」（index.html:13928-13931）
- **草稿键孤儿释放**：releaseDraftFinalVideoMapping（main.js:2523+）—— 只删草稿键，不删任何视频文件；需同时传真实 workId + 预期归档路径，且主进程二次校验路径一致
- **补挂**：_rebindArchiveToSettledWork(workId, fromOwner)（index.html:14070+）—— 作品落库后把草稿归属改挂到真实作品 ID；三重守卫（fromOwner 非空 / last.owner === fromOwner / 不用 last.source 回退）

### 5.3 规则 B（计划任务关联）—— 保护通过 / 转移未实现

**保护判定**（store.js:3486-3540 + 3551-3640）
- _collectPlanVideoReferences(target)：遍历全部 listAllPlanStages()，以 stage.platforms 为平台白名单逐个平台检查 copy[平台].videoPath（store.js:3506-3536）
- 有计划段但无对应任务行 ⇒ unconfirmed=true ⇒ 保留（store.js:3525-3535）
- 未完成引用（pending/running/needs_review/failed）⇒ 保留（store.js:3628-3636）
- **计划发送成功前不会清理**（通过）

**转移未实现**

对 plan-youtube-executor.js / plan-wechat-executor.js / plan-github-executor.js / plan-scheduler.js / plan-ipc.js 全量 grep archive|workVideo|finalVideo：

| 文件 | 匹配数 |
|---|---|
| plan-youtube-executor.js | **0** |
| plan-wechat-executor.js | **0** |
| plan-scheduler.js | **0** |

⇒ **计划任务发送成功后不会把最终视频转移到 work-videos/**。视频仍留在 temp/videos/final/，仅靠 copy[平台].videoPath 快照保护。

> **这在当前是安全的**（保护判定覆盖计划引用），但不符合用户规则 B 的「计划发送成功后转移到关联文件夹」要求。**风险 R3**。

---

## 6. 「用户主动保存」是否有可靠持久化区分机制 —— 没有

这是本次审查最关键的结论。

### 6.1 事实核验

全仓库 grep userSaved|user_saved|manuallySaved|savedByUser|isUserSaved|userAsset|用户主动保存，生产代码中**唯一**匹配是 video-temp-cleanup.js:22 的注释：

```javascript
//   - <userData>/saved-videos/**        用户主动保存的成品
```

⇒ **没有任何状态字段、没有数据库映射、没有持久化标记**。

### 6.2 caption:save-final 的实际行为

```javascript
// video-source.js:531 ipcMain.handle('caption:save-final')
//   · 只做文件复制，不重新执行视频合成，**不移动**原成品（源目录里的原件仍在）
//   · 目标固定 <userData>/saved-videos/
//   · 同名不覆盖：自动追加 -1 / -2 …
   fs.copyFileSync(resolved, dest);     // 只复制
   return { ok: true, path: dest, bytes: destStat.size };   // 只返回路径
```

**写入了什么？**
- 一个文件副本到 saved-videos/
- **没有**任何 store.upsertSettingKv(...)
- **没有**任何「此文件被用户主动保存」的状态记录
- **没有**任何源文件 → 目标文件的关联记录

### 6.3 后果

| 场景 | 当前行为 | 是否符合规则 |
|---|---|---|
| 用户保存成品后，源文件（temp/videos/final/）被清理 | 副本仍在 saved-videos/，用户资产安全 | 物理安全 |
| 系统需要判断「这个无关联视频是否被用户主动保存」 | **无法判断** —— 只能看它是否位于 saved-videos/ | 目录即状态，非显式状态 |
| 用户保存了成品，但随后手动从 saved-videos/ 删掉副本 | 系统无感知，源文件若仍在 temp/videos/final/ 会被清理 | 符合（用户已自行决定删除） |
| 规则 D 需要「先判断是否被用户主动保存」再决定是否清理 | **逻辑上不可实现** | **规则 D 阻塞** |

> **关键结论**：规则 D（无关联且未主动保存 → 纳入自动清理）**无法安全实现**，因为缺少可靠的状态字段来判断「是否被用户主动保存」。这直接支撑了 12 的 M2 建议。

---

## 7. 当前目录结构与理想分类对照表

| # | 理想分类 | 现有物理目录 | 状态 | 评估 |
|---|---|---|---|---|
| 1 | 临时音频、视频目录（含未保存录屏） | temp/voices/、temp/videos/{final,recorder,source,work}/ | 已有（拆分为音频/视频两个根） | 无需新建 |
| 2 | 用户主动保存的手动录屏目录 | videos/ | 已有独立目录 | 无需新建；缺「打开目录」入口 |
| 3 | 未关联的最终成品视频目录 | 无独立目录 | 可与 temp/videos/final/ 共用 | 孤立成品当前仍留在 temp/videos/final/；**规则 D 未实现** |
| 4 | 已关联的最终成品视频目录 | work-videos/ | 已有独立目录 | 无需新建 |
| 5 | 用户主动保存的最终成品视频目录 | saved-videos/ | 已有独立目录 | 无需新建；缺「打开目录」入口 |

### 7.1 结论

**五个理想分类中已有四个独立物理目录**（videos/、saved-videos/、work-videos/、temp/）。**唯一缺的是第 3 类「未关联的最终成品」**。

**最小改动路径**：第 3 类**不需要新建物理目录** —— 它就是 temp/videos/final/ 里那些「无映射、无计划引用、无用户保存标记」的 final-*.mp4。实现规则 D 只需**扩展 assessFinalVideoCleanup 的判定 + 在清理时纳入这类文件**，而非新建目录。

> 禁止行为：不得为了符合目录示意图而移动现有文件或改变保存位置。本报告**不建议**任何目录迁移。

### 7.2 历史兼容路径 / 别名

| 路径 | 性质 | 建议 |
|---|---|---|
| electron/_fallback_videos/ | 非 Electron 环境的单测回退目录（untracked） | 不涉及生产清理，无需处理 |
| os.tmpdir()/rokit-temp/videos/ | 非 Electron 环境回退根 | 单测专用，无需处理 |
| temp/videos/source/、temp/videos/work/ | 现行有效目录 | 保持 |

---

## 8. 手动清理界面建议

### 8.1 现状

当前设置页第 7 分区（index.html:2410-2450）只有两组：

| 分组 | 打开文件夹 | 清理 | 数据源 |
|---|---|---|---|
| 手动录屏缓存（临时目录） | 有 index.html:2422 | 有 | temp/videos/recorder/ |
| 配音合成临时成品（临时目录） | 有 index.html:2432 | 有 | temp/videos/final/ |

已具备：扫描预览、文件数量与容量、跳过原因、二次确认面板、执行结果与失败提示（index.html:3645-3710、2419-2450）。
**缺失**：临时音频分组、用户资产分组、已保留录屏目录入口、已保存成品目录入口。

### 8.2 建议的目标结构

```
视频与音频资产
├─【自动清理】Rokit 会在作品完成后自动清理下列内容
│   ├─ 临时音频（TTS 中间文件、配音段）          新增分组
│   ├─ 未保存的手动录屏（临时目录）                已有
│   ├─ 无关联的最终成品视频                        规则 D 实现后新增
│   └─ [重新扫描] [打开文件夹] [清理]  （按组独立）
│
└─【用户自行管理】Rokit 永远不会自动删除这些视频
    ├─ 已保留的手动录屏（videos/）                新增只读分组
    │   └─ [打开文件夹]   （不提供清理按钮）
    ├─ 已保存的最终成品（saved-videos/）          新增只读分组
    │   └─ [打开文件夹]   （不提供清理按钮）
    └─ 已归档的成品（work-videos/）                可选
        └─ [打开文件夹]   （不提供清理按钮）
```

### 8.3 用户资产分组的强制文案要求
- 明确写「Rokit 不会自动删除这些视频」
- 明确写「请先检查并保存需要保留的文件，再自行在系统文件管理器中删除」
- **绝不**在这两组出现「清理」按钮，避免用户误认为自动清理会删掉自己的资产
- 显示文件数量与占用容量（只读统计）

---

## 9. IPC 安全设计

### 9.1 现状（通过）

video-cache:open-folder（main.js:6319-6333）已经是正确的窄范围模式：
- 只接受 'recorder' | 'final' 两个固定字符串
- 主进程映射到固定目录后 shell.openPath
- **不接受** renderer 传入任意路径
- 失败返回 { ok:false, error }，**不静默打开其他目录**

### 9.2 新增目录入口的建议设计

**扩展现有 video-cache:open-folder 的 group 白名单**，而不是新建通道：

```javascript
// main.js:6319 附近
const VIDEO_CACHE_OPEN_GROUPS = Object.freeze({
  recorder:    paths.RELATIVE_DIRS.tempRecorderVideos,   // 可清理
  final:       paths.RELATIVE_DIRS.tempFinalVideos,      // 可清理
  videos:      paths.RELATIVE_DIRS.videos,               // 只读·用户资产
  savedVideos: paths.RELATIVE_DIRS.savedVideos,       // 只读·用户资产
  workVideos:  paths.RELATIVE_DIRS.workVideos         // 只读·已归档
});
```

强制约束：
1. **renderer 只能提交固定 group 字符串**；非法值直接拒绝并返回明确错误
2. 主进程用 paths.getDataPathUnder(userData, RELATIVE_DIRS[group]) 自行解析路径
3. **目录不存在时明确反馈**（ENOENT → 「目录不存在，可能尚未保存过视频」），**不得静默打开其他目录**
4. **打开失败不得误报清理成功** —— 打开文件夹与清理是两个独立动作，UI 状态需分离
5. video-cache-cleanup.js 的 GROUP_KEYS（清理白名单）**必须保持** ['recorder','final'] 不变 —— **打开目录资格 ≠ 清理资格**，不得混用

### 9.3 禁止复用 shell:reveal
- preload.js:296 声明了 revealInFolder: (p) => ipcRenderer.invoke('shell:reveal', p)
- 全仓库 grep ipcMain.handle('shell:reveal' → **无匹配**（悬空 API）
- main.js:3345 只注册了 shell:openExternal
- **若实现它且 renderer 传路径，等于给渲染层任意本地文件访问能力**

⇒ 第二阶段**绝不**复用该通道；沿用 9.2 的固定 group 白名单模式。

---

## 10. 测试现状、缺口和建议

### 10.1 本轮实测

| 套件 | 结果 |
|---|---|
| tests/video-cache-cleanup.test.js | PASS |
| tests/video-temp-cleanup.test.js | PASS |
| tests/manual-recording-retain.test.js | PASS |
| tests/work-video-archive.test.js | PASS |
| tests/caption-save-final.test.js | PASS |
| tests/manual-success-video-archive.test.js | PASS |
| tests/ai-voice-cleanup.test.js | PASS |
| **合计** | **7 suites / 253 tests 全部通过** |

另有 tests/final-video-mapping-lifecycle.test.js 4 个失败，归因 **better-sqlite3 原生模块 ABI 不可用**（store.mode === 'error'），与本专项无关。

### 10.2 测试缺口（对照 7 的要求）

| # | 要求的测试 | 现状 | 缺口 |
|---|---|---|---|
| T1 | 用户主动保存的录屏永远不进入自动清理候选 | 部分（video-cache-cleanup.test.js 覆盖目录不在白名单） | 缺「显式断言 videos/ 不可删除」的显式用例 |
| T2 | 重启后仍能正确区分用户保存资产与临时资产 | **无测试** | 需模拟清空 _internalStore 后重扫 |
| T3 | 跨作品引用文件不得误删 | 部分（store.js:3486 逻辑有） | 缺「A 作品的 plan 引用 B 作品视频」用例 |
| T4 | 计划发送成功后转移到关联目录 | **无实现、无测试** | 规则 B 转移 |
| T5 | 即时发布成功后转移到关联目录 | 有（work-video-archive.test.js） | — |
| T6 | 转移失败时原文件不丢失 | 有（work-video-archive.test.js） | — |
| T7 | 无关联、未主动保存的最终视频在作品完成后进入自动清理范围 | **无实现、无测试** | 规则 D |
| T8 | 用户主动保存的无关联最终视频不进入自动清理范围 | **无机制、无测试** | 依赖 6 的状态字段 |
| T9 | 发布记录存在时不清理 | **无实现** | 发布记录未参与引用判定 |
| T10 | 数据库不可用或映射异常时不清理 | 有（video-cache-cleanup.test.js 组级 fail-closed） | — |
| T11 | 正在生成/复制/移动的视频不清理 | **无显式测试** | 需 mtime + 活动资产联合断言 |
| T12 | 每种目录类型打开正确的原有保存位置 | **无测试**（只有 recorder/final 两种 group） | 扩展 group 后必补 |
| T13 | renderer 不能提交任意路径 / 非法类型被拒绝 | 有（preload.js:902 断言禁用通用 API） | 需补「非法 group 值被拒」 |
| T14 | 预览与执行规则一致 | 有（同一模块 scan/purge） | — |
| T15 | 用户主动保存的视频不可能因时间阈值或映射缺失进入删除候选 | **无测试** | 依赖 6 的状态字段 |

### 10.3 测试设计原则（沿用现有做法）

既有 tests/video-cache-cleanup.test.js:22-38 明确要求「**全部使用真实生产源码**（electron/video-cache-cleanup.js）执行」，并通过 pickAnonymousFn 抽取真实 handler（tests/work-videos-path.test.js:102-109）。
⇒ **新增测试必须同样抽取真实生产 handler / 真实 Store，不得复制一份模拟实现**。建议沿用 tests/helpers/plan-store.js 的 store fixture。

---

## 11. 风险分级与证据

### R1（高）—— 「用户主动保存」缺少持久化状态标记，规则 D 无法安全实现
- **证据**：video-source.js:531-600 的 caption:save-final 只 fs.copyFileSync，**无任何 upsertSettingKv**；全仓库无 userSaved|savedByUser|isUserSaved 等状态字段（仅 video-temp-cleanup.js:22 注释命中）
- **影响**：规则 D「先判断是否被用户主动保存」在逻辑上不可实现；规则 A 的保护仅靠目录位置
- **建议**：见 12 M2

### R2（高）—— 发布记录（pubLog / pub_records）不参与引用判定
- **证据**：store.js:3486-3540 的 _collectPlanVideoReferences 只遍历 listPlanTasks() + listAllPlanStages()；assessFinalVideoCleanup 只查 finalVideo: 映射 + 计划引用，**无发布记录扫描**
- **影响**：已发布成功但作品映射/计划引用都丢失时，发布记录仍指向该视频，但系统认为「无关联」⇒ 规则 D 实施后可能误删已发布作品的视频
- **建议**：规则 D 实施时**必须**把发布记录纳入引用扫描

### R3（高）—— 计划任务发送成功后不转移视频到关联文件夹（规则 B 未实现）
- **证据**：plan-youtube-executor.js / plan-wechat-executor.js / plan-scheduler.js grep archive|workVideo|finalVideo → **0 匹配**
- **影响**：不符合用户规则 B；视频长期滞留 temp/videos/final/；仅靠路径快照保护，快照一旦丢失即失去保护
- **建议**：见 12 M3

### R4（中）—— 清理界面无「用户资产」分组与目录入口
- **证据**：index.html:2419-2450 只有 recorder/final 两组；cfgCacheOpenFolder 的 group 归一化写死为 (group === 'final') ? 'final' : 'recorder'（index.html:3646）—— **传入任何其它 group 都会被静默归一化为 recorder**
- **影响**：用户无法打开 videos/、saved-videos/；且该静默归一化是新增 group 时的陷阱
- **建议**：见 12 M1（**必须**修正归一化逻辑）

### R5（中）—— 重启后 _internalStore 丢失，未保存录屏仅靠 5 分钟阈值
- **证据**：video-source.js:311 const _internalStore = new Map()（纯内存）；video-cache-cleanup.js:34 FRESH_WINDOW_MS = 5min
- **影响**：重启后录制结束未保存、超过 5 分钟的录屏进入删除候选
- **建议**：见 12 M4

### R6（中）—— 临时成品视频与临时录屏在异常退出后残留
- **证据**：main.js:6191-6200（启动）与 main.js:6757-6768（退出）**只清 AI 语音**；无 videoTempCleanup 调用
- **影响**：异常退出后遗留孤立成品与录屏；有手动清理兜底，但与规则「异常退出后是否遗留」的要求不匹配
- **建议**：见 12 M5（需 GPT 决策，见 13-D3）

### R7（低）—— shell:reveal / clipboard:write 悬空 preload API
- **证据**：preload.js:295-296 声明；主进程无 handler；main.js:3345 只有 shell:openExternal
- **影响**：Product Hunt 面板按钮静默失败；**存在被误用为任意路径通道的安全隐患**
- **建议**：本专项不动（用户明确要求不顺手扩大范围），但**第二阶段新增打开目录功能绝不可复用它**

### R8（低）—— 核心文件仍为 untracked
- **证据**：git status 中 ?? ai-launch-master/electron/video-cache-cleanup.js、?? ai-launch-master/electron/paths.js
- **影响**：760 行清理逻辑 + 190 行路径真源无版本控制保护
- **建议**：见 13-D1

### R9（低）—— final-*.mp4 在 temp/videos/final/ 的孤立文件无回收路径
- **证据**：video-temp-cleanup.js:158-161 的 groups 只扫 FINAL_VIDEO_PATTERN，但删除前要求 assessFinalVideoCleanup(...).eligible === true；而 assessFinalVideoCleanup 对「无任何映射」的文件返回 eligible:false（store.js:3604-3608）⇒ **孤立文件永远不会被删**
- **影响**：规则 D 实际上处于「永不删除」状态 —— 安全但不符合规则
- **建议**：见 12 M2

---

## 12. 推荐的最小改动实施方案（建议，本轮不实施）

### M1（对应 R4）—— 打开目录入口 + 修正 group 归一化
- **主进程** main.js:6319：新增固定 group → paths.RELATIVE_DIRS 映射（**只读目录，不进清理白名单**）
- **renderer** index.html:3646：**必须**替换掉写死的 (group === 'final') ? 'final' : 'recorder'，改为「不在白名单就明确报错」，杜绝静默归一化
- **renderer** index.html:2419-2450：新增「用户自行管理」只读分组（仅「打开文件夹」按钮，**无「清理」按钮**）
- **preload** preload.js:246：签名不变
- video-cache-cleanup.js 的 GROUP_KEYS **保持** ['recorder','final']

### M2（对应 R1 + R9）—— 建立「用户主动保存」的持久化状态
**这是规则 A/D 的前置条件，建议第一优先。**
- **新增映射键**（建议 settings_kv，与 finalVideo: 同级）：savedVideo:<sha256或路径指纹> → 记录用户主动保存的成品
- **写入点**：video-source.js 的 caption:save-final 在复制成功后写入该映射（同时记录源路径与目标路径）
- **读取点**：store.js 的 assessFinalVideoCleanup 增加判定 —— 若命中「用户主动保存」记录 ⇒ eligible:false（保留）
- **同时实现规则 D**：把「无关联且未被用户主动保存」纳入可清理范围（需先完成 R2 的发布记录纳入）
- 需谨慎设计：保存映射的**清理时机**（用户手动删掉 saved-videos/ 副本后，映射应失效而不是永久阻止清理）

### M3（对应 R3）—— 计划任务发送成功后转移视频
- 在 plan executor 的**发送成功判定点**调用与 archiveFinalVideoForWork 相同的归档逻辑
- 必须保留 workId 与计划任务关联（copy[平台].videoPath 更新为归档后路径）
- 转移失败 ⇒ **不删源文件**，记录可重试状态
- 需确认 YouTube executor 的「发送成功」判定点（与 needs_review 的边界）

### M4（对应 R5）—— 未保存录屏的会话级保护
- 方案 A：_internalStore 落盘化（改动面大）
- 方案 B：未保存录屏文件写入时间戳约定 + 清理时采用更长默认窗口（如 7 天）+ UI 明确提示
- **建议 B**（改动面小、语义清晰），需 GPT 决策（13-D2）

### M5（对应 R6）—— 异常退出后的临时文件回收
- 启动时复用既有 videoTempCleanup 机制，但**必须**走完整的 assessFinalVideoCleanup 判定（不无条件清）
- **不能**在启动时无条件清理视频（用户业务规则明确禁止）；需要额外的「上次会话已确认完成」标记
- 需 GPT 决策（13-D3）

### M6 —— 临时音频加入手动清理界面
- 新增只读统计分组（temp/voices/），复用 cleanupGeneratedFiles 的前缀规则
- 不改变现有自动清理行为

### M7 —— 补齐 10.2 的 T1–T15 测试缺口
- 优先：T2（重启区分）、T4（计划转移）、T7/T8/T15（规则 D + 主动保存保护）
- 沿用「抽取真实生产 handler」模式

---

## 13. 需要 GPT 决策的事项

| ID | 决策项 | 选项 | 建议 |
|---|---|---|---|
| **D1** | video-cache-cleanup.js / paths.js 仍为 untracked，是否先纳入版本控制再做改动？ | (a) 先单独提交；(b) 与功能改动一起提交 | **(a)** —— 便于 diff 回滚与审计 |
| **D2** | 未保存手动录屏在重启后的保护策略 | (a) _internalStore 落盘化；(b) 更长默认窗口（7 天）+ UI 提示；(c) 维持现状 | **(b)** —— 改动面小、语义清晰 |
| **D3** | 异常退出后临时视频的回收策略 | (a) 启动时按完整引用判定回收；(b) 仅在有「上次会话已确认完成」标记时回收；(c) 不做自动回收，只靠手动清理 | **(b)** —— 兼顾「异常退出不遗留」与「不在启动时无条件清理视频」 |
| **D4** | 「用户主动保存」持久化标记的实现形式 | (a) settings_kv 新键（与 finalVideo: 同级）；(b) 文件系统标记（sidecar）；(c) 独立表 | **(a)** —— 复用既有 upsertSettingKv 基础设施，改动最小 |
| **D5** | 「用户主动保存」映射的失效时机 | (a) 目标文件不存在时自动失效；(b) 永久保留；(c) 用户手动清除 | **(a)** —— 避免用户删掉副本后映射永久阻塞清理 |
| **D6** | 规则 D 的清理范围 | (a) 仅 temp/videos/final/ 内的无关联成品；(b) 扩展到全盘扫描无关联成品 | **(a)** —— 改动小、边界清晰，符合「禁止擅自删除旧目录/历史文件」 |
| **D7** | 计划任务发送成功后的转移时机 | (a) 在 executor 发送成功点立即转移；(b) 调度器批量补偿；(c) 延后到作品完成时统一转移 | **(a)** —— 最贴合用户规则 B |
| **D8** | 是否同批处理 shell:reveal 悬空 API（R7） | (a) 同批；(b) 单独排期 | **(b)** —— 属 Product Hunt 路径且有安全面改动 |

---

## 14. 本轮「没有修改代码 / 没有删除文件 / 没有改变数据库」的证据

### 14.1 未修改任何代码
- 本轮**唯一**写操作是创建本报告 Reports/ROKIT-MANUAL-CLEANUP-002-design.md
- 所有生产/测试文件均为只读操作（read / grep / glob）
- 2.1 的 SHA256 在本轮重新计算，与第一阶段**逐字一致** ⇒ 无生产文件被改动

### 14.2 未删除任何文件
- 未执行任何 rm / del / Remove-Item / fs.unlink / fs.rm
- 未执行真实视频清理：video-cache:purge 的真实主进程实现从未被调用；既有测试全部使用 stub（tests/video-cache-cleanup.test.js:1285-1310）
- 未执行 git clean / git checkout / git restore / git stash / git reset
- git status --porcelain 条目数 105 → 106，**唯一增量**是 Reports/ 目录（第一阶段报告），本轮未新增任何工作区改动

### 14.3 未改变数据库
- 未启动 Electron 实例（未执行 npm start / electron .），未触碰生产 userData
- 未执行任何 SQL / SQLite 写操作；未运行 verify-sqlite-basic.js / verify-store-ytrepair.js / verify-userdb-repair.js
- 未操作 Keytar / OAuth / 发布 API（未触碰 oauth-ipc.js、douyin-ipc.js、secrets-ipc.js 的任何 handler）

### 14.4 本轮唯一的文件写入

| 操作 | 路径 |
|---|---|
| 新建 | Reports/ROKIT-MANUAL-CLEANUP-002-design.md |

### 14.5 命令执行记录（全部只读）
```
git rev-parse --abbrev-ref HEAD
git rev-parse HEAD
git status --porcelain=v1
git diff --cached --name-only
git diff --name-only
Get-FileHash -Algorithm SHA256 <16 个生产文件>
npx jest tests/video-cache-cleanup.test.js tests/video-temp-cleanup.test.js \
           tests/manual-recording-retain.test.js tests/work-video-archive.test.js \
           tests/caption-save-final.test.js tests/manual-success-video-archive.test.js \
           tests/ai-voice-cleanup.test.js
```
未执行任何安装、写盘测试、清理、Electron 启动或数据库操作。

---

## 15. 停止声明

本轮**第二阶段只读设计审查**已完成，报告与 SHA256 已提交。

**立即停止**：不实施 M1–M7 任何修复，不自行开始第三阶段，等待 GPT 审核与用户批准。
