# ROKIT-CLEANUP-PROGRESS-AUDIT-001 · 清理功能开发进度调查（只读）

- 任务编号：`ROKIT-CLEANUP-PROGRESS-AUDIT-001`
- 执行角色：M3 协调负责人（只读调查授权）
- 调查日期：2026-12-15
- 调查对象：`C:\workspace\rokit`（Git 仓库根）
- 授权边界：**只读**。未修改任何 Rokit 源码、测试、配置或生产数据；未执行测试；未执行任何 Git 写操作。
- 调查产出：本报告 1 份（`Reports/ROKIT-CLEANUP-PROGRESS-AUDIT-001.md`）。
  ⚠️ 按全局 A 类规则本应另写 `.claude/checkpoint.md` 作为项目检查点，但**项目自身的 deny 规则禁止写入该目录**（`.claude/settings.local.json:8` `Edit(//c/workspace/rokit/.claude/**)`），实测被拒 → 本轮**未创建**检查点文件，项目状态以本报告 §A/§D/§F/§I 为准。

---

## 0. 状态标记约定

| 标记 | 含义 |
|---|---|
| **已实现** | 当前源码中存在完整实现 |
| **已测试** | 存在对应测试文件与用例，且用例断言内容与实现语义吻合（**本轮未实际执行**，见 §H.4） |
| **已验收** | 历史报告记录了独立复核结论或明确验收声明（**注意：验收主体为 M4 自述 + 独立复核报告，非 GPT/根会话正式裁定**，见 §F.4） |
| **未实现** | 当前源码中确认缺失 |
| **待确认** | 证据不足，不做推断 |

---

## A. 当前清理功能整体进度

### A.1 一句话结论

清理功能**不是「未开发」，而是「开发到了安全闸门阶段」**：主体架构（自动侧 + 手动侧 + 统一引用判定骨架 + 存储层容错）已落地并通过独立复核，但**成品视频（final 组）的删除能力被 P0-3 fail-closed 闸门完整封存**——自动侧与手动侧在当前生产代码中**一条成品视频都删不掉**。

### A.2 三条清理链路当前实际能力

| # | 链路 | 生产模块 | 触发方式 | **当前能否真正删文件** |
|---|---|---|---|---|
| 1 | AI 生成语音自动清理 | `ai-launch-master/electron/ai-voice-cleanup.js` | 启动时 + 作品完成时 + before-quit | **能**（按「目录 + 文件名正则」删除） |
| 2 | 临时成品视频自动清理 | `ai-launch-master/electron/video-temp-cleanup.js` | 作品完成时（5 个触发点） | **不能**（final 组恒被闸门保留） |
| 3 | 视频缓存手动清理（设置页） | `ai-launch-master/electron/video-cache-cleanup.js` | 用户手动（设置页第七分区） | recorder 组**能**；final 组**不能** |

### A.3 与 S2-B 主计划状态迁移表的对照

S2-B 主计划 §7.0.2 定义的四态（据 `Reports/ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001.md:340-357` 二手引用；S2-B 原报告不在仓库内）：

| 状态 | 语义 | 当前可达性 | 证据 |
|---|---|---|---|
| ① 有确定引用 | 保留 | **可达** | `store.js:4339-4344` |
| ② 已确认无引用 | 允许删除 | **不可达** | `store.js:4399-4402` + `p03-final-video-cleanup-gate.test.js:212-213` |
| ③ 来源读取失败 | 保留 | **可达** | `store.js:4355-4371` |
| ④ 来源无法完整枚举 | 保留 | **可达** | `store.js:4264-4267` |

`p03-final-video-cleanup-gate.test.js:212-213` 用注释把这一事实钉死在测试里：

> `// ★ 生产 Store 在 P1-1/P1-2/P1-4 完成前不产生 referenceSourcesComplete:true`
> `//   ⇒ 状态②「已确认无引用并允许删除」**不可达**`

### A.4 关键根因链（当前代码逐环复核）

```
store.js:4164   available = { mapping:true, plan:true, pubs:false, active:false }
      │
      ├─ pubs:false    ← store.js:4202 available.pubs = this._pubsVideoPathAvailable()
      │                        store.js:4099-4121 运行时探测 pubs.video_path 列
      │                        ★ 该列在任何迁移中都不存在（迁移最高 version:12，
      │                          全仓 grep `video_path` 只命中 video_cleanup_locks 表
      │                          与探测代码本身）⇒ P1-2 未实施
      │
      └─ active:false  ← store.js:4231 opts.listInternalAssets 未注入
                           ★ main.js:83-90 调 assessFinalVideoCleanup 只传 { managed:true }
                           ★ video-temp-cleanup.js:192 同样只传 { managed:true }
                           ⇒ P1-4 未实施
      ↓
store.js:4259   sourcesComplete = available.pubs && available.active && !error && !unconfirmed
                                       ↑ false ↑ false          ⇒ 恒 false
      ↓
store.js:4399-4402  assessFinalVideoCleanup 返回 eligible:true 但 referenceSourcesComplete:false
      │
      ├─ 自动侧：video-temp-cleanup.js:204-207  P0-3 闸门 ⇒ skip ⇒ 永不删除
      └─ 手动侧：video-cache-cleanup.js:402-408  classifyFinalVerdict ⇒ 'reference-sources-incomplete'
                                                 ⇒ 不发 token ⇒ final 组 eligibleCount 恒为 0
```

**判定**：以上每一环均已在当前源码中逐行复核确认（证据行号见 §B.2 / §C.4 / §D.4）。这不是缺陷，而是 S2-B 主计划的**受控中间态**；但它与「清理功能已开发完成」的直觉印象相反，必须显式记录。

### A.5 总体阶段定位

| 维度 | 状态 |
|---|---|
| 架构与安全骨架 | **已实现** |
| 存储层容错（JSON 强杀恢复 / 启动守卫 / 启动中止） | **已实现** |
| 引用判定统一入口（P1-1） | **已实现** |
| 自动侧 final 删除能力 | **未实现**（P0-3 闸门生效，P1-2 + P1-4 未落地） |
| 手动侧 final 删除能力 | **未实现**（同上） |
| 手动侧 recorder 删除能力 | **已实现** |
| 删除侧改调统一判定（P2-1） | **未实现**（两套引用逻辑并存，INV-3 仍违反） |

---

## B. 自动清理功能实现情况

### B.1 链路 1：AI 生成语音自动清理 — `ai-voice-cleanup.js`（135 行）

| 项 | 状态 | 证据 |
|---|---|---|
| 通用内核 `cleanupGeneratedFiles(groups, opts)`（按目录 + 名称正则，只删普通文件，不删目录，失败不抛） | **已实现** | `ai-voice-cleanup.js:37-65` |
| `cleanupAiVoiceFiles(opts)` 三组模式：`rokit-tts-speaker-` / `rokit-tts-in-` / `rokit-tts-out-` / `voice-*.wav` | **已实现** | `ai-voice-cleanup.js:99-127` |
| 落盘目录收敛到 `<userData>/temp/voices` | **已实现** | `ai-voice-cleanup.js:70-80` + `paths.js:36` |
| 保护 `voice-profiles/**`（用户原始音源）与 `temp/videos/final/**` | **已实现** | `ai-voice-cleanup.js:19-22` |
| 接线：启动时清理 | **已实现** | `main.js:6373-6378` |
| 接线：IPC `ai-voice:cleanup` | **已实现** | `main.js:6396-6406` |
| 接线：`before-quit` 清理 | **已实现** | `main.js:7047-7048` |
| 接线：作品完成时清理 | **已实现** | `index.html:14475-14487` |
| 测试 | **已测试** | `tests/ai-voice-cleanup.test.js`，12 条用例（静态计数），含 main.js 接线源码级断言（`:237`、`:239`） |
| 独立复核 | **已验收** | `Reports/ROKIT-CLEANUP-S3-P1-1-POSTIMPLEMENTATION-INDEPENDENT-REVIEW-002.md` §7.2 |

**缺陷（数据安全）**：
- ⚠️ **符号链接口径与 video-temp-cleanup 不一致**：本模块用 `fs.statSync`（`ai-voice-cleanup.js:54`）**跟随符号链接**，而 `video-temp-cleanup.js:93` 用 `lstatSync` + `isSymbolicLink()` 显式跳过符号链接。两模块对同一类风险的处理策略不同。
- ⚠️ **无引用保护**：纯文件名正则删除，S1.5 生命周期核查将其列为三处关键缺口之一（`Reports/ROKIT-MANUAL-CLEANUP-S1.5-lifecycle-model.md:10-15` 二手引用）。若用户手动把文件命名为 `voice-xxx.wav` 放进 `temp/voices/`，启动时即被删除。

### B.2 链路 2：临时成品视频自动清理 — `video-temp-cleanup.js`（232 行）

| 项 | 状态 | 证据 |
|---|---|---|
| 通用内核 `cleanupManagedFiles`（`lstat` 判符号链接、只删普通文件、`beforeDelete` 钩子、失败收集不抛、目录不存在静默跳过） | **已实现** | `video-temp-cleanup.js:65-105` |
| `cleanupTempFinalVideos(store, opts)` 四层保护：① 会话保护 `protectPaths` ② 受管白名单 `isManaged` ③ 引用资格 `assessFinalVideoCleanup` ④ **P0-3 fail-closed 闸门** | **已实现** | `video-temp-cleanup.js:180-210` |
| 空路径短路（避免 `path.resolve('')` 退化为 cwd 被误当保护路径） | **已实现** | `video-temp-cleanup.js:153-161` |
| 跳过原因可观测 `skippedDetails[]`（`{path, reason}`） | **已实现** | `video-temp-cleanup.js:176-178`、`:221-223` |
| 闸门单点开关 `opts.gateEnabled === false` | **已实现** | `video-temp-cleanup.js:142`、`:204` |
| 接线：IPC `video-temp:cleanup`（`setImmediate` 后台低优先级执行，失败不影响作品完成态） | **已实现** | `main.js:6420-6451` |
| 接线：渲染层 5 个完成态触发点 | **已实现** | `index.html:15631`、`:15669`、`:21284`、`:21311`、`:21346` |
| 保护范围（绝不触碰 `work-videos/` / `saved-videos/` / `videos/` / `voice-profiles/`） | **已实现** | `video-temp-cleanup.js:20-27` + `main.js:6414` |
| **实际删除能力** | **未实现** | `video-temp-cleanup.js:204-207` 闸门恒生效 ⇒ `removedCount` 恒为 0 |
| 测试 | **已测试** | `tests/video-temp-cleanup.test.js` 46 条 + `tests/p03-final-video-cleanup-gate.test.js` 16 条 |
| P0-3 闸门本身 | **已验收** | `Reports/ROKIT-CLEANUP-S3-P0-2-POSTIMPLEMENTATION-INDEPENDENT-REVIEW-001.md:254-312`（`gateEnabled` 默认严格开启；生产 IPC 从不传 `gateEnabled:false`；`skippedReasons` 透传仍在） |

**触发时机缺口**：
- ⚠️ **无周期性/定时清理**：`main.js` 中不存在 `setInterval` + cleanup 组合。⇒ 异常退出后遗留的孤立成品视频**不会**被自动回收，只能靠用户手动清理。此点与 S1.5 核查记录一致（`Reports/ROKIT-MANUAL-CLEANUP-S1.5-lifecycle-model.md:10-15`）。
- 启动时**只**清 AI 语音，**不**清成品视频。

### B.3 自动侧结论

| 状态 | 条目 |
|---|---|
| 已实现 | AI 语音全链路；成品视频清理的安全内核、接线、可观测性 |
| 已测试 | `ai-voice-cleanup.test.js`(12) / `video-temp-cleanup.test.js`(46) / `p03-final-video-cleanup-gate.test.js`(16) |
| 已验收 | P0-3 闸门（独立复核 PASS WITH NON-BLOCKING OBSERVATIONS） |
| **未实现** | **成品视频的实际自动删除**；周期/启动时成品视频回收；音频资产引用保护 |
| 待确认 | 自动侧在真实 Electron 运行时（非单测）下的实际清理行为 |

---

## C. 手动清理功能实现情况

### C.1 后端模块 — `video-cache-cleanup.js`（820 行）

**安全设计清单（逐项已实现）**：

| # | 约束 | 状态 | 证据 |
|---|---|---|---|
| 1 | 固定白名单根目录（recorder / final），渲染层不能传目录/绝对路径/文件名 | **已实现** | `video-cache-cleanup.js:38`、`:155-161` |
| 2 | token 化：扫描发一次性随机 token，删除只接受 token；token→路径映射**只在主进程内存** | **已实现** | `:178-179`、`:198-200`、`:798-806` |
| 3 | token TTL 10 分钟 + **一次性消费**（消费即从 Map 删除，重复提交不再删除） | **已实现** | `:35`、`:648-655` |
| 4 | 单次 purge token 数上限 500 | **已实现** | `:37`、`:584-588` |
| 5 | 活动录屏保护（`video-source.listInternalAssets`）；枚举异常 ⇒ recorder **整组禁止删除**（fail-closed） | **已实现** | `:247-288`、`:317-340` |
| 6 | **删除前批次级再枚举一次**活动资产（扫描后才被登记的文件按单文件跳过；枚举失败 ⇒ 本批次 recorder 全部跳过） | **已实现** | `:603-686` |
| 7 | final 引用保护：复用 `store.assessFinalVideoCleanup` | **已实现** | `:15-16`、`:446-463` |
| 8 | **L2-1 闸门**：`eligible` 放行前必须 `referenceSourcesComplete === true` | **已实现** | `:399-408` |
| 9 | 新鲜度保护：两组统一 5 分钟窗口 | **已实现** | `:34`、`:239-241`、`:363-364`、`:512` |
| 10 | 删除前复核：`lstat` + `realpath` + **逐级路径组件检查**（拒绝 symlink / junction / 逃逸）+ 身份比对（size + mtime + ino，ino 不可用时退化 birthtime） | **已实现** | `:56-102`、`:216-237`、`:688-695` |
| 11 | 错误只回传**错误码**，绝不把含绝对路径的 fs 错误消息泄露给渲染层 | **已实现** | `:202-213` |
| 12 | store 不可用 ⇒ final **整组禁止删除**（`ROKIT_STORE_UNAVAILABLE`） | **已实现** | `:39`、`:446-463` |
| 13 | 组级 fail-closed：任一文件安全评估抛异常 ⇒ 整组 blocked，**撤销本组已发放的全部 token** | **已实现** | `:470-542` |
| 14 | sidecar（`.meta.json`）只在主视频删除成功后处理，且独立复核后才删 | **已实现** | `:731-754` |
| 15 | 最后一次 `lstat` 紧邻 `unlink`（TOCTOU 窗口压到最小但未消除，模块头显式声明） | **已实现** | `:716-729`、`:20-24` |
| 16 | 孤儿 sidecar 只统计不清理（首版范围外） | **已实现** | `:327`、`:347`；前端明示 `index.html:3540` |

### C.2 主进程 IPC — `main.js:6455-6546`

| 项 | 状态 | 证据 |
|---|---|---|
| `video-cache:scan`（无参数，忽略渲染层任何传参） | **已实现** | `main.js:6488-6498` |
| `video-cache:open-folder`（只接受 `'recorder' \| 'final'`） | **已实现** | `main.js:6499-6514` |
| `video-cache:purge`（只接受 `{tokens[], protectPath?, dryRun?}`） | **已实现** | `main.js:6515-6545` |
| `protectPath` 收敛到 final 白名单根目录内（只能**增加**保护） | **已实现** | `main.js:6474-6486` |
| 错误码收敛（`videoCacheErrCode`） | **已实现** | `main.js:6464-6471` |
| preload 窄 API（`videoCacheScan` / `videoCacheOpenFolder` / `videoCachePurge`） | **已实现** | `preload.js:245-249` |
| 测试 | **已测试** | `tests/video-cache-cleanup.test.js` 96 条，含 main.js/preload.js 源码级断言（`:807-964`）与真实 Renderer DOM 集成用例（`:1645+`） |

### C.3 前端设置页第七分区 — `index.html:2404-2448` + `:3395-3796`

| 项 | 状态 | 证据 |
|---|---|---|
| 设置页导航项「视频缓存管理」 | **已实现** | `index.html:2294` |
| 分区 UI：扫描按钮 / 打开文件夹 / 清理 / 统计 / 受保护原因 / 结果区 | **已实现** | `index.html:2404-2448` |
| 二次确认弹窗（`cfgCacheConfirm`）+ 快照失效机制（`__cfgCacheInvalidateConfirm`） | **已实现** | `index.html:3403-3478`、`:2440-2445` |
| 原因中文映射表（20+ 条码值） | **已实现** | `index.html:3430-3451` |
| 全部文件名 / 错误信息用 `textContent` 展示，绝不拼 `innerHTML` | **已实现** | `index.html:3459-3464` |
| 三分支错误处理：L1 整体失败 / L2 部分失败 / L3 完整成功 | **已实现** | `index.html:3585-3620`、`:3544-3561` |
| 扫描请求合并（Q-02，`pendingScan` 补偿扫描） | **已实现** | `index.html:3415-3418`、`:3564-3566` |
| 打开设置页时自动扫描一次（只读） | **已实现** | `index.html:3336` |

### C.4 手动侧实际能力

| 分组 | 能否真正删除 | 依据 |
|---|---|---|
| **recorder**（手动录屏缓存） | **能** | 5 分钟新鲜度 + 非活动资产 + 身份复核全通过后即发 token；`video-cache-cleanup.js:343-389` |
| **final**（配音合成临时成品） | **不能** | `classifyFinalVerdict` 在 `eligible===true` 时还要求 `referenceSourcesComplete===true`（`:402-408`）；该标志恒 false ⇒ 全部被判 `'reference-sources-incomplete'` ⇒ **不发任何 token ⇒ `eligibleCount` 恒为 0** |

**手动清理 UI 在 final 分组的实际表现**：所有成品视频都会被计入「受保护」，原因显示「引用来源无法完整确认（已保留）」——用户看到的是「有待清理 0 个 / 受保护 N 个」。

### C.5 手动侧结论

| 状态 | 条目 |
|---|---|
| 已实现 | 后端 16 项安全约束全部落地；IPC 三通道；前端分区完整 |
| 已测试 | `video-cache-cleanup.test.js` 96 条（含源码级与真实 DOM 集成） |
| 已验收 | L2-1 闸门（`Reports/ROKIT-CLEANUP-S3-IMPLEMENTATION-002.md:63`、`:269`）；U-1 UI 文案（`:64`） |
| **未实现** | **final 分组的实际删除能力**；孤儿 sidecar 清理；「用户主动保存」持久化标记 |
| 待确认 | 手动清理在真实 Electron 运行时下的端到端行为（无 GUI 自动化测试证据） |

---

## D. 历史任务逐项核对结果

> 核对方法：历史报告自述状态 ⟷ 当前源码逐行复核 ⟷ 当前测试文件用例数比对。

### D.1 S2-A / S2-B（自动清理审计 / 实施依赖主计划）

| 项 | 内容 |
|---|---|
| 报告位置 | **不在仓库内**。位于 M4 执行者 scratch 目录 `C:\Users\Administrator\.minimax\agents\m4-engineer\scratch\`（据 `Reports/ROKIT-CLEANUP-MINIMAX-HANDOFF-BASELINE-001.md:32, 75-88` 记载）。本会话权限范围外，**原始内容待确认** |
| 仓库内证据 | `MINIMAX-HANDOFF-BASELINE-001.md:103-104` 记 S2-A ✅已完成、S2-B ✅已完成；`:79` 记 S2-B 主计划 SHA `ABD2FDB…2BCD059`、132,775 B |
| S2-A 产出 | H1–H24 缺陷清单（源：`S3-P1-1-PREFLIGHT-READONLY-001.md:68`） |
| S2-B 产出 | 实施依赖主计划，含 §6.4 四步迁移阶梯、§7.0.2 四态矩阵与硬约束、§7.0.4 迁移步骤、§8.4 缺陷处置 |
| 核对结论 | **待确认**（原报告不可读）；但主计划的关键约束已被当前代码**逐条兑现**：§7.0.2「禁止由 `references.length===0` 推导 `referenceSourcesComplete`」→ `store.js:4280-4281` + `:4399-4402` ✅；「P0-3 只在统一判定完整接入后自动失效」→ 闸门仍在且默认开启 ✅ |

### D.2 S3（阶段分解 / 路线图 / 生产代码实施）

| 子项 | 历史自述 | 当前代码证据 | 核对结论 |
|---|---|---|---|
| S3 准备与 P0 拆解 | ✅ 已完成（规划） | 报告不在仓库内 | **待确认**（原始内容不可读） |
| S3 路线图（MANUAL-CLEANUP-003 + `Reports/delivery-003/P00-P03`） | 规划，未改代码（`P00:7`） | 仓库内可读 | **已实现**（作为文档）；D1–D10 决策表完整 |
| S3 生产代码实施（`ROKIT-CLEANUP-S3-IMPLEMENTATION-002.md`） | 「达到『可复审』交付状态，但附带两项必须由 GPT 裁定的未决事项」（§6:261） | 4 生产文件 + 4 测试文件；测试计数与当前仓库**完全吻合**（见 §E.2） | **已实现**；**已验收**（独立复核 PASS）；两项未决事项**待 GPT 裁定**（§J.1） |
| S3-C2-001 JSON 强杀恢复 | 「完成」（:14） | `store.js:922` `_jsonRecover()` 调用、`:940` `_jsonRecover()` 实现、`:1120/:1359/:1910` 三处 `JSON_RECOVERY_FAILED` 抛错 | **已实现**（关键锚点已复核；6 处改动未逐行复核） |
| S3-C2-002 启动守卫 | 「完成」（:10） | `main.js:6684` `_storeBootState(info)`、`:6733` 调用点 | **已实现**（锚点已复核） |
| S3-C2-003 启动中止 | 「完成」（:10） | `main.js:175` `let bootAborted = false`、`:317`/`:492` 守卫、`:6776` 置位 | **已实现**（锚点已复核） |

### D.3 O-1 / O-2 / O-3（GAP-A 同族「查询成功但结果不完整」观察项）

**历史自述**：全部**未实施**（`GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md:652`、`GAP-A-IMPLEMENTATION-AUTH-001.md:804`、`:889`、`PLAN-REVISION-002.md:71/73/641`）。

**当前源码逐行复核**：

| ID | 历史行号 | **当前行号** | 当前代码 | 结论 |
|---|---|---|---|---|
| **O-1** | `store.js:3625` | **`store.js:4170`** | `if (!k \|\| !v) return;` —— 映射行值为空串时静默跳过，**不置 `unconfirmed`** | **未实现**（确认，行号已漂移） |
| **O-2** | `store.js:1781` | **`store.js:2095`** | `copy: this._planParseJson(r.copy, {})` —— `copy` 解析失败 ⇒ 整阶段平台快照消失，**不置 `unconfirmed`** | **未实现**（确认，行号已漂移） |
| **O-3** | `store.js:3516` | **`store.js:4059`** | `if (!platforms.length) return;` —— 阶段 `platforms` 为空时整段跳过，**不置 `unconfirmed`** | **未实现**（确认，行号已漂移） |

**额外发现（历史报告 §12.3 已记录，本轮复核）**：O-4（相对路径不匹配）、O-5（执行器侧有 trim、枚举侧无）同样未处理。

**风险门槛状态**：G-1 ✅（GAP-A 方案 A 已实施并验收）；**G-2 / G-3 / G-4 待分析**（三份专项只读分析报告**从未创建**，`Reports/` 下无 `-O1-`/`-O2-`/`-O3-` 文件）；G-5 待定。`PLAN-REVISION-001.md:711` 明确：
> `⇒ G-1 ~ G-5 全部通过前，P1-2 不得进入可能使 sourcesComplete 变为 true 的实施阶段。`

### D.4 L2（手动侧 final 组统一判定闸门 L2-1）

| 项 | 内容 |
|---|---|
| 历史自述 | **已落地**（`S3-IMPLEMENTATION-002.md:63`、`:269`）；测试 `L2-T9b / L2-T10 / L2-T11 / L2-G`（`:73`）；UI 文案 U-1（`:64`） |
| 当前代码 | `video-cache-cleanup.js:399-408` `classifyFinalVerdict` 内 `if (verdict.eligible === true) { if (verdict.referenceSourcesComplete === true) return {code:'',detail:''}; return {code:'reference-sources-incomplete', ...} }` |
| UI 文案 | `index.html:3440` `'reference-sources-incomplete':'引用来源无法完整确认（已保留）'` |
| 核对结论 | **已实现** / **已测试** / **已验收**。⚠️ 附带效果：该闸门使手动 final 组**恒为 0 可删**（见 §A.4） |
| 命名冲突提示 | `L2` 在 `GAP-A-IMPLEMENTATION-PLAN-REVISION-002.md:361-396` 中另指「证据层标签（L1=skippedDetails / L2=skippedReasons）」，与此处 L2-1 **不是同一含义** |

### D.5 S1 / S1.5 / MANUAL-CLEANUP 系列

| 任务 | 历史自述 | 当前核对 | 结论 |
|---|---|---|---|
| S1 核心文件基线 | **CONDITIONAL PASS**（`ROKIT-MANUAL-CLEANUP-S1-BASELINE.md:527`）；S1-1/S1-6 因无 Git 执行能力条件通过 | 4 个核心文件已由 `c66eaf2` 提交入库，R-01 风险**已消解** | **已实现**（基线文档）+ 风险项已闭环 |
| S1-B Git 基线整理 | **PASSED WITH CORRECTIONS**（`ROKIT-CLEANUP-S1-GIT-BASELINE-REPORT.md:474` `M3_S1B_REVIEW_PASSED_WITH_CORRECTIONS`） | `86851ba` / `36be47f` 两个提交存在 | **已验收** |
| S1.5 生命周期核查 | 只读核查，列 3 处关键缺口 | 音频无引用保护 ✅ 仍成立；`_fileSha256` 同步阻塞 ✅ 仍成立；归档无持久化待归档状态 ✅ 仍成立 | **已实现**（文档），**未实现**（三项缺口本身） |
| S1.5 GPT 裁定 Q1–Q8 | 正式裁定，`ROKIT-MANUAL-CLEANUP-S1.5-GPT-DECISIONS.md` + `.sha256` | 文件在仓库内；§7 明确「只是设计决策文件，不构成任何代码实施授权」 | **已验收**（裁定本身） |
| MANUAL-CLEANUP-001 | 只读审计，未改代码 | 审计结论 R1–R6 逐条复核：R3（核心模块未纳入版本控制）**已消解**；R6 TOCTOU ✅ 仍成立且有明确边界声明；R1/R2 ✅ 仍成立 | **已实现**（审计文档） |
| MANUAL-CLEANUP-002 | 只读设计审查 | 规则 B（转移）未实现 ✅ 仍成立；规则 D（无关联成品）未实现 ✅ 仍成立；规则 C 已实现 ✅ 仍成立 | **已实现**（设计文档） |
| MANUAL-CLEANUP-003 | 路线图 + D1–D10 决策表 | 文档在仓库内（`Reports/delivery-003/`）；D1（核心文件未跟踪）**已消解** | **已实现**（路线图文档） |

### D.6 P0-2 / P1-1 / GAP-A（与本调查直接相关的三条已验收主线）

| 任务 | 历史自述 | 当前代码证据 | 结论 |
|---|---|---|---|
| **P0-2** 删除侧 fail-open | 「实施完成并通过验收」（`P0-2-IMPLEMENTATION-001.md:14`）；13 条测试红→绿（`:25`）；256 全绿（`:196-204`） | `main.js:2762-2789` `_collectVideoMappingOwners` 异常 → `unconfirmed=true`、sharedWith 清空、error 非空；`tests/p02-delete-side-fail-open.test.js` 17 条 | **已实现** / **已测试** / **已验收** |
| **P1-1** 统一引用枚举入口 | 「实施完成并通过验收」（`P1-1-IMPLEMENTATION-001.md:15`）；23 条红→绿（`:25`）；**明确记载「P1-1 单独落地时 `sourcesComplete` 恒为 `false` ⇒ P0-3 闸门继续生效」**（`:67`） | `store.js:4151-4268` `collectAssetReferences`（四来源聚合 + 运行时可用性探测 + 四字段契约 `{references, unconfirmed, error, sourcesComplete}`）；`tests/p11-collect-asset-references.test.js` 33 条 | **已实现** / **已测试** / **已验收** |
| **GAP-A 方案 A** | 「完成并通过验收」（`GAP-A-IMPLEMENTATION-AUTH-001.md:12`）；12 条新测试；268 回归通过 | `store.js:4155`、`:4306`、`:4169-4170` 三处 `norm` 统一 `trim()` 后 `path.resolve` | **已实现** / **已测试** / **已验收** |

**注**：P1-1 报告 `:67` 的自述与本轮独立复核结论**完全一致**——这是历史报告与当前代码**吻合度最高**的一项，也是 §A.4 结论的直接依据。

### D.7 历史报告与当前代码的**不一致点**（明确列出）

| # | 不一致 | 依据 |
|---|---|---|
| **D-1** | `MINIMAX-HANDOFF-BASELINE-001.md:510`（U-E）把「P0-3 跳过原因返回形状」列为待决项，实际代码已定型为模块侧 `skippedDetails` + IPC 侧 `skippedReasons` | `video-temp-cleanup.js:221-223`、`main.js:6442-6444` |
| **D-2** | 同报告 `:329` 的待办「P0-3 四类状态逐格断言 → `video-temp-cleanup.test.js`」，实际落在 `tests/p03-final-video-cleanup-gate.test.js`（16 条） | 文件系统实测 |
| **D-3** | **全部历史行号已漂移**：O-1 `:3625`→`:4170`；O-2 `:1781`→`:2095`；O-3 `:3516`→`:4059`；GAP-A 三处 `norm` → `:4155`/`:4306`/`:4169`。历史报告的行号引用**不可直接复用** | 本轮逐行复核 |
| **D-4** | S2-A / S2-B 原报告**不在仓库**，仓库内仅有二手引用（baseline `:32` 已显式警告）。其「已完成」标记**无法由本轮独立验证** | 文件系统实测 |
| **D-5** | **S3-C1 任务 ID 在仓库中不存在**（grep `S3-C1` = 0 命中），仅有 S3-C2 系列三份 | 文件系统实测 |
| **D-6** | `S3-IMPLEMENTATION-002.md:280` 声明 `electron/main.js` **字节级还原未达成**（SHA `C259EEE8…` ≠ 用户版 `7FC032E0…`），`store.js` 守门断言采用「等价 API 引用」解法——两项**未闭环**，且本轮未复算 SHA | 报告原文 |
| **D-7** | S1 报告称核心清理模块未纳入版本控制（R-01 不可恢复风险）——**该风险已消解**：`c66eaf2` 已提交 83 个文件 | `git log` |

---

## E. 已实现、已测试、已验收的具体内容

### E.1 已实现（当前源码确认存在）

**自动侧**
1. AI 语音自动清理全链路（内核 + 4 组正则 + 目录收敛 + 4 个触发点）— `ai-voice-cleanup.js:37-127`、`main.js:6373/6396/7047`、`index.html:14475`
2. 成品视频自动清理安全内核 + 4 层保护 + P0-3 闸门 + `skippedDetails` 可观测 — `video-temp-cleanup.js:65-225`
3. `video-temp:cleanup` IPC（`setImmediate` 后台执行，失败不影响完成态）— `main.js:6420-6451`
4. 渲染层 5 个完成态触发点 — `index.html:15631/15669/21284/21311/21346`

**手动侧**
5. `video-cache-cleanup.js` 全部 16 项安全约束 — 逐项见 §C.1
6. 三个窄 IPC 通道 + `protectPath` 收敛 + 错误码收敛 — `main.js:6455-6546`
7. preload 窄 API — `preload.js:245-249`
8. 设置页第七分区完整 UI（含 L1/L2/L3 三分支、二次确认快照、原因映射表、Q-02 合并扫描）— `index.html:2404-2448`、`:3395-3796`

**数据层**
9. `collectAssetReferences` 统一引用枚举入口（四来源 + 运行时探测 + 四字段契约）— `store.js:4151-4268`
10. `assessFinalVideoCleanup` 显式 `referenceSourcesComplete` 标志位 — `store.js:4270-4403`
11. GAP-A 方案 A（三处 `norm` 统一 trim）— `store.js:4155`、`:4306`
12. P0-2 删除侧 fail-open（`unconfirmed` / `error` 三元组）— `main.js:2762-2789`
13. S3-C2 三件套：`_jsonRecover()` + `JSON_RECOVERY_FAILED` 写门 + `_storeBootState()` + `bootAborted` 中止 — `store.js:922/940/1120/1359/1910`、`main.js:175/317/492/6684/6733/6776`
14. 路径唯一真源 `paths.js` 的 `RELATIVE_DIRS`（`tempFinalVideos` / `tempRecorderVideos` / `tempVoices` 等）— `paths.js:27-40`
15. `video_cleanup_locks` 表结构（v11 迁移）— `store.js:495-522`

### E.2 已测试（测试文件存在，用例数与历史报告记录吻合）

| 测试文件 | 当前用例数（静态计数） | 历史报告记录 | 一致性 |
|---|---|---|---|
| `tests/video-cache-cleanup.test.js` | 96 | 96（S3-IMPLEMENTATION-002 §3.1） | ✅ |
| `tests/p03-final-video-cleanup-gate.test.js` | 16 | 16（同上） | ✅ |
| `tests/p11-collect-asset-references.test.js` | 33 | 33（同上） | ✅ |
| `tests/plan-video-lifecycle.test.js` | 61 | 61（同上） | ✅ |
| `tests/work-video-reclaim.test.js` | 31 | 31（同上） | ✅ |
| `tests/p02-delete-side-fail-open.test.js` | 17 | 17（同上） | ✅ |
| `tests/pubs-survive-work-delete.test.js` | 8 | 8（同上） | ✅ |
| `tests/video-temp-cleanup.test.js` | 46 | 46（P0-2 §5.2） | ✅ |
| `tests/store-json.test.js` | 41 | 41（S3-C2-001） | ✅ |
| `tests/boot-store-guard.test.js` | 25 | 25（S3-C2-003，G-17…G-25） | ✅ |
| `tests/ai-voice-cleanup.test.js` | 12 | 未单列 | — |

**测试覆盖深度**（抽样核实）：
- `p03-final-video-cleanup-gate.test.js` 使用**真实生产 Store**（非假 store）构造场景，并断言「文件仍在 + `removedCount===0` + 跳过原因匹配 `/引用来源不完整/`」（`:101-116`）——直接钉住 §A.4 的结论。
- `video-cache-cleanup.test.js` 含 main.js / preload.js 的**源码级断言**（`:807-964`，如断言 preload 中不存在 `videoCacheDelete` / `videoCacheUnlink` / `videoCacheOpenPath` 等宽 API）、**真实 Renderer DOM 集成用例**（`:1645+`，真实 `bootUi` + 真实 `svc.scan`，仅 stub purge）。
- `p11-collect-asset-references.test.js` 覆盖四来源聚合、`listInternalAssets` 注入与抛错（`:290`、`:305`）。

⚠️ **限制**：`ai-voice-cleanup.test.js:237`、`:239` 等为**源码文本正则断言**（检查 main.js 是否含 `cleanupAiVoiceFiles()` 调用），非行为断言。

### E.3 已验收（历史独立复核结论）

| 项 | 复核结论 | 报告 |
|---|---|---|
| S1-B Git 基线 | `M3_S1B_REVIEW_PASSED_WITH_CORRECTIONS` | `ROKIT-CLEANUP-S1-GIT-BASELINE-REPORT.md:474` |
| P0-2 删除侧 fail-open | **PASS WITH NON-BLOCKING OBSERVATIONS**（3 项非阻断观察） | `ROKIT-CLEANUP-S3-P0-2-POSTIMPLEMENTATION-INDEPENDENT-REVIEW-001.md:13` |
| P1-1 统一枚举入口 | **PASS WITH NON-BLOCKING OBSERVATIONS**（4 项） | `ROKIT-CLEANUP-S3-P1-1-POSTIMPLEMENTATION-INDEPENDENT-REVIEW-002.md:13` |
| GAP-A 方案 A | 「完成并通过验收」 | `ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-AUTH-001.md:12` |
| S3-C2-001/002/003 | 「完成」×3 | 对应三份实施报告首部表格 |
| P0-3 闸门完整性 | 「已验收功能完整保留」 | `ROKIT-CLEANUP-S3-P0-2-POSTIMPLEMENTATION-INDEPENDENT-REVIEW-001.md:27` |
| S3 生产代码实施 | **未完全验收**——「达到『可复审』交付状态，但附带两项必须由 GPT 裁定的未决事项」 | `ROKIT-CLEANUP-S3-IMPLEMENTATION-002.md:261` |
| S1.5 生命周期核查 / Q1–Q8 裁定 | 设计与裁定已交付；明确声明**不构成实施授权** | `ROKIT-MANUAL-CLEANUP-S1.5-*.md` |

---

## F. 尚未实现及待确认事项

### F.1 未实现（当前源码确认缺失）

| # | 项 | 影响 | 依据 |
|---|---|---|---|
| N-1 | **P1-2**：`pubs.video_path` 落列 + 停止级联删除 | `available.pubs` 恒 false ⇒ `sourcesComplete` 恒 false ⇒ **成品视频永不可删** | `store.js:4099-4121`；全仓无该列迁移 |
| N-2 | **P1-4**：活动资产枚举接线（向 `collectAssetReferences` 注入 `listInternalAssets`） | 同上，`available.active` 恒 false | `store.js:4231`；`main.js:83-90`、`video-temp-cleanup.js:192` 均未注入 |
| N-3 | **P1-3**：统一 `final` 正则单一真源 | R15 风险未解 | `S3-P1-1-IMPLEMENTATION-001.md:315` |
| N-4 | **P2-1**：删除侧改调统一判定（`store.assessDeleteWorkVideo`） | **两套引用逻辑并存，INV-3 仍违反** | 生产代码 `assessDeleteWorkVideo` **0 命中**；`main.js:2767` 仍用 `_collectVideoMappingOwners` |
| N-5 | **O-1 / O-2 / O-3**（及 O-4 / O-5） | 「查询成功但结果不完整」静默漏检 | §D.3 三处代码逐行确认 |
| N-6 | **缺口 B**：`path.resolve('') === cwd` | 空路径守卫在 store 侧不生效 | `store.js:4155`、`:4306`；`video-temp-cleanup.js:153-161` 已自修，store 侧未修 |
| N-7 | **P2-2 / P2-4 / P2-6**：异步 SHA-256、`assetRecord:`、`savedVideo:` | 「用户主动保存」无持久化标记 ⇒ 规则 D 无法安全实现 | 全仓 `savedVideo:` / `assetRecord:` / `unlinkedVideos` **0 命中** |
| N-8 | **P3-1~P3-6**：`unlinked-videos/` 目录、转移而非删除、崩溃恢复、字幕/静帧生命周期 | 规则 B 未实现；异常退出残留只能手动清 | `MANUAL-CLEANUP-002-design.md` §5.1 |
| N-9 | **周期/启动时成品视频回收** | 异常退出后的孤儿成品不会自动回收 | `main.js` 无相关定时器 |
| N-10 | **音频资产引用保护** | AI 语音按文件名正则删，无引用判定 | `ai-voice-cleanup.js:99-127` |
| N-11 | **孤儿 sidecar 清理** | 只统计不删 | `index.html:3540` 明示「首版不纳入清理」 |
| N-12 | **O-1/O-2/O-3 三份专项只读分析报告** | 从未创建 | `Reports/` 下无 `-O1-`/`-O2-`/`-O3-` 文件 |

### F.2 未实施但有明确记录的其它项

- `video_cleanup_locks` 表（`store.js:495-522`）**结构已建但无任何 acquire/release 使用点**（全仓 grep `acquireLock` / `releaseLock` / `cleanup_lock` 仅命中表定义与注释）——清理占用锁**只有表，没有锁逻辑**。
- `U-A` 十九项裁定（`MINIMAX-HANDOFF-BASELINE-001.md:110`）：「本文件中**没有任何一个 U-A 裁定被描述为已落地**——它们目前**全部只是裁定**」。
- MANUAL-CLEANUP 路线图 S2 / S4 / S5 / S6 / S7 / S8：**未开始**；S1：**未开始（需单独确认完成状态）**（`ROKIT-MANUAL-CLEANUP-S1.5-GPT-DECISIONS.md:169-235`）。

### F.3 待确认

| # | 项 | 原因 |
|---|---|---|
| C-1 | **本轮未实际执行任何测试** | 只读约束 + 自动模式分类器拦截 `npm test`。所有「已测试」判定基于测试文件存在 + 用例数与历史报告一致 + 断言内容与实现语义吻合。**实际当前通过状态待确认** |
| C-2 | 全量回归基线（历史：3,698 总 / 3,629 通过 / 65 失败 / 4 跳过） | 本轮未复跑 |
| C-3 | 真实 Electron 运行时下的清理行为（含 GUI 弹窗、真实退出） | S3-C2-003 报告自述「未验证真实 GUI 弹窗与真实退出」 |
| C-4 | 生产 userData 中残留清理对象的构成与体积 | 历史报告标注「本专项禁止 ⇒ 永久 UNKNOWN」 |
| C-5 | S2-A / S2-B 原报告原始内容 | 不在仓库内，权限范围外 |
| C-6 | 全局 `C:\Users\Administrator\.claude\settings.json` 内容 | 被项目级 `blockReadsOutsideWorkingDirectories` 挡住（见 §H.5） |
| C-7 | **GPT / 根会话对各批交付的正式验收裁定** | 仓库内只有 M4 自述与独立复核报告，无根会话裁定记录 |

### F.4 验收主体说明

本报告中「已验收」一律指**历史报告记录的独立复核结论**（M4 之外的第二双眼睛）。仓库内**没有** GPT / 根会话的正式验收裁定记录。若任务书要求区分这两层，**正式验收状态整体为「待确认」**。

---

## G. 已知缺陷和遗留风险

### G.1 功能性缺陷

| # | 缺陷 | 严重度 | 现状 | 依据 |
|---|---|---|---|---|
| **G-1** | **成品视频清理能力完全不可用**（自动 + 手动双侧） | 高（功能）/ 低（安全） | 受控中间态，非误删风险 | §A.4 |
| **G-2** | **O-1**：映射行值为空 ⇒ 静默漏检，不置 `unconfirmed` | 中 | 未修 | `store.js:4170` |
| **G-3** | **O-2**：`copy` 解析失败 ⇒ 整阶段快照消失，不置 `unconfirmed` | 中（整块丢失，影响面大于 O-1） | 未修 | `store.js:2095` |
| **G-4** | **O-3**：阶段 `platforms` 为空 ⇒ 整段跳过，不置 `unconfirmed` | 中（可能非缺陷，须先定性） | 未修 | `store.js:4059` |
| **G-5** | **两套引用逻辑并存**（清理侧 `collectAssetReferences` vs 删除侧 `_collectVideoMappingOwners`） | 中 | 未修（P2-1） | `store.js:4317` vs `main.js:2767` |
| **G-6** | **缺口 B**：`path.resolve('')` → cwd | 中 | 未修 | `store.js:4155`、`:4306` |
| **G-7** | `video_cleanup_locks` 表建而不用 | 低 | 无锁逻辑 | `store.js:495-522` |
| **G-8** | AI 语音清理用 `statSync` 跟随符号链接，与 video-temp-cleanup 口径不一致 | 低 | 未修 | `ai-voice-cleanup.js:54` vs `video-temp-cleanup.js:93` |
| **G-9** | 无周期/启动时成品视频回收 | 中 | 未实现 | `main.js` |
| **G-10** | 作品删除时**直接删除**成品视频（与 D9「转移而非删除」冲突） | 中 | 未修 | `main.js:2797-2848` `_safeUnlinkManagedArchive` |
| **G-11** | 删除作品**级联删除该作品的发布记录**（违反 D10 / Q1） | 高 | 未修 | 历史记录 `store.js:1313`（本轮未复核该行） |
| **G-12** | 「用户主动保存」无持久化标记 ⇒ 规则 D 无法安全实现 | 高 | 未修 | 全仓 `savedVideo:` 0 命中 |
| **G-13** | 删除失败无法回滚数据库 ⇒ 视频删不掉但作品已消失 ⇒ 孤儿文件 + 业务状态不一致 | 中 | 未修 | `ROKIT-MANUAL-CLEANUP-003-roadmap.md:228`（D6） |
| **G-14** | `main.js` 字节级还原未达成（SHA 不符） | 低 | 未闭环 | `S3-IMPLEMENTATION-002.md:280` |
| **G-15** | 强杀恢复安全未解决（步骤④⑤之间被强杀 ⇒ `loadJson()` 静默返回空结构 ⇒ **静默丢数据**） | 高 | 未解决 | `S3-IMPLEMENTATION-002.md:226` |
| **G-16** | 损坏数据自动修复未实现（裁定 2.16）⇒ 损坏数据**无法通过应用自身修复** | 中 | 未实现 | `S3-IMPLEMENTATION-002.md:231` |
| **G-17** | 长期运行可能积累 `.bak-*` / `.tmp-*` 遗留文件 | 低 | 已知代价 | `S3-C2-001` §5 |
| **G-18** | 映射层不校验文件存在性 | 中 | 未修 | `ROKIT-MANUAL-CLEANUP-S1.5-lifecycle-model.md:388` |

### G.2 数据安全 / 异常恢复专项评估（任务书重点关注项）

| 关注点 | 评价 | 依据 |
|---|---|---|
| 路径安全 | **优**：白名单根 + 逐级组件检查 + realpath 边界 + 身份比对 + 符号链接拒绝 | `video-cache-cleanup.js:56-102`、`:216-237` |
| 渲染层越权 | **优**：删除目标全部由主进程 token 反查重建；preload 无宽 API（源码级断言钉住） | `video-cache-cleanup.test.js:903-964` |
| 错误信息泄露 | **优**：只回传错误码，绝不回传含绝对路径的 fs 消息 | `video-cache-cleanup.js:202-213`、`main.js:6464-6471` |
| 引用判定不确定 | **优（fail-closed）**：无法确认 ⇒ 一律保留 | `store.js:4399-4402`、`video-temp-cleanup.js:204-207` |
| 活动资产保护 | **优**：扫描 + 删除前双重枚举，失败整组跳过 | `video-cache-cleanup.js:317-340`、`:603-686` |
| 存储层强杀恢复 | **中**：已有 `_jsonRecover()` + 写门 + 启动守卫/中止，但**断电持久性、rename 原子性、并发写入均未验证**，且强杀窗口仍可能静默丢数据 | §G.1 G-15/G-16/G-17 |
| 引用枚举完整性 | **弱**：O-1/O-2/O-3 三类静默漏检未修；「查询成功但结果不完整」**无字段可表达** | §D.3 |
| 删除与数据库一致性 | **弱**：无回滚、无持久化待归档状态 ⇒ 孤儿文件 / 状态不一致 | G-13、G-18 |
| TOCTOU | **已声明可接受**：最后一次 lstat 紧邻 unlink，压缩但未消除窗口；模块头显式声明「不声称彻底消除并发替换风险」 | `video-cache-cleanup.js:20-24`、`:716-729` |

---

## H. 当前项目 Git 状态及调查完整性

### H.1 调查起始状态

```
Git branch : main
HEAD       : 30d67d041b5ef6e5676083dbfffa7b055c7846c0
HEAD 提交  : 30d67d0 fix: harden S3 plan and video cleanup
             36be47f docs: record M3 independent review conclusion in S1 baseline report
             86851ba docs: add S1 Git baseline report
             c66eaf2 feat: develop automatic and manual cleanup features
git status --short      : 52 条（全部为 ?? 未跟踪）
git status --short -uall: 289 条（全部为 ?? 未跟踪）
已修改（tracked, unstaged）：0
已暂存（staged）           ：0
已删除                     ：0
```

未跟踪项分布：`ai-launch-master/` 224、`Reports/` 14、`.agents/` 20、`handoff/` 3、`.claude/` 3、仓库根散落文件 25。

### H.2 调查结束状态

```
Git branch : main                      ← 不变
HEAD       : 30d67d041b5ef6e5676083dbfffa7b055c7846c0   ← 不变
git status --short      : 53 条       ← 起始 52 条 + 1（本报告文件）
git status --short -uall: 290 条      ← 起始 289 条 + 1（本报告文件）
已修改 / 已暂存 / 已删除 tracked 文件 : 0 / 0 / 0   ← 不变
```

**结论：无任何 tracked 文件变更、无任何 Git 写操作；唯一的数量变化是本报告文件本身（+1 未跟踪项）。**

### H.3 本轮新增文件（仅 1 份）

| 文件 | 性质 |
|---|---|
| `Reports/ROKIT-CLEANUP-PROGRESS-AUDIT-001.md` | 本调查报告（任务编号命名，遵循既有 `Reports/ROKIT-CLEANUP-*.md` 约定） |

**未在项目内留下任何临时文件**；调查期间的临时输出写在仓库外（`/tmp/rokit-status-start-uall.txt`）。

**项目检查点未创建**：按全局 A 类规则应写入 `.claude/checkpoint.md`，但项目自身 deny 规则 `Edit(//c/workspace/rokit/.claude/**)`（`.claude/settings.local.json:8`）禁止写入该目录，实测 Write 被拒 → **未创建**，项目状态以本报告为准。若需落盘检查点，需先由用户裁定是否放宽该 deny 规则（不建议）或改存 `Reports/`。

**经验记录**：全局 A 类规则要求经验写入 `~/.claude/memory/经验.md`，但该路径位于工作目录外，`Read` 被 `blockReadsOutsideWorkingDirectories` 拒绝（写入前需先读，故无法落盘）→ 改写入会话托管的项目记忆目录 `~/.claude/projects/C--workspace-rokit/memory/`（`rokit-permissions-blockreads.md`、`rokit-cleanup-progress-audit-001.md`，并更新 `MEMORY.md` 索引）。

### H.4 调查完整性说明

| 项 | 说明 |
|---|---|
| 源码依据 | `ai-voice-cleanup.js`(135) / `video-temp-cleanup.js`(232) / `video-cache-cleanup.js`(820) 全文读取；`store.js` 相关区段精读（`:4090-4460`）；`main.js` 接线区段精读（`:50-95`、`:2259-2275`、`:2762-2856`、`:6369-6546`）；`index.html` UI 区段精读（`:2294`、`:2404-2448`、`:3380-3630`）；`paths.js:27-40` |
| 测试依据 | 145 个测试文件的 `it(`/`test(` 静态计数；5 个清理相关测试文件的关键断言逐条核对 |
| 历史依据 | 仓库内 20 份清理相关报告的要点提取 + 报告间交叉一致性检查（由只读子代理完成，49 次工具调用） |
| **未执行** | **测试套件**（`npm test` 被自动模式分类器以「只读约束」拦截）——「已测试」判定为静态证据级 |
| **未执行** | 真实 Electron 启动、GUI 验证、生产数据库访问、用户数据目录访问 |
| 未覆盖 | `ai-launch-master/electron/_backup/` 备份目录内容（未纳入结论）；`_fallback_videos/` 等未跟踪运行时产物 |

### H.5 调查期间处理的权限配置问题（附）

| 项 | 结论 |
|---|---|
| 会话工作目录 | `C:\workspace\rokit`（环境声明 + 记忆目录编码 + `git -C` 实测，三方一致） |
| `blockReadsOutsideWorkingDirectories` 来源 | **项目级** `C:\workspace\rokit\.claude\settings.local.json:3`（`:4` 为 `blockWritesOutsideWorkingDirectories`）；项目内**无** `.claude/settings.json` / `CLAUDE.md` / `.mcp.json` |
| 全局来源 | `C:\Users\Administrator\.claude\settings.json` **无法在会话内读取**（被上述项目级开关挡住整个 `C:\Users\Administrator\.claude` 目录）→ **待确认**，需用户用 `! cat "C:/Users/Administrator/.claude/settings.json"` 自查 |
| `additionalDirectories` | 项目 `settings.local.json:70-72` **已含** `C:\workspace\rokit` → 项目根已注册 |
| 重复提示根因 | 提示来自 **Bash**，不是文件读取。allow 表只放行 4 条 `git -C C:/workspace/rokit status\|log\|diff\|show *`（`:76-79`）；`cd <相对路径> && node -e ...`、`find .` 不在白名单，且 MSYS 写法 `/c/workspace/...` 与白名单前缀 `C:/workspace/rokit` 拼写不同，在 block 开启时被判为「工作目录外读取」 |
| 已验证可行 | 原生 Read / Grep / Glob 读 `C:\workspace\rokit\**` **零提示通过**（`Read(//c/workspace/rokit/**)`，`:74`）；`git -C C:/workspace/rokit status --short` **零提示通过** |
| 保留的保护 | deny 规则 `**/.env*`、`.claude/**`、`.git/**`、`**/userData/**`、`**/*.db|sqlite|sqlite3|db-wal|db-shm` 全部有效，未改动 |
| Claude Code 版本 | `2.1.337 (Claude Code)`（billing header `cc_version=2.1.337.ad8`） |
| 是否需重启 | **不需要**：工作目录与 `additionalDirectories` 已正确注册，allow 规则已生效 |
| 建议（未执行） | 本轮调查后续**无需任何权限改动**。若要为后续开发加 Bash 白名单，建议在项目 `settings.local.json` 的 `permissions.allow` 追加**具体前缀**（如 `Bash(npm --prefix C:/workspace/rokit/ai-launch-master test)`）；**不要**改全局 `blockReadsOutsideWorkingDirectories`，**不要**加宽泛规则 |

---

## I. 下一阶段建议开发计划

> 依据：S2-B 主计划 §6.4 迁移阶梯 + GAP-A §7.2 风险门槛（G-1~G-5）+ 本轮源码复核结论。

### I.0 排序原则（关键）

**G-2/G-3/G-4 三项专项只读分析必须排在 P1-2 之前。**
依据 `GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md:517`：
> 「**必须在 P1-2 之前修复**，否则 P1-2 的『落列即自动生效』设计 … 会在无人察觉的情况下把缺陷升级为误删风险。」

同时 `:711`：
> 「⇒ **G-1 ~ G-5 全部通过前，P1-2 不得进入可能使 `sourcesComplete` 变为 true 的实施阶段。**」

**因此「先做 P1-2 让功能能用」是错误顺序**——那会在 O-1/O-2/O-3 静默漏检仍未修的前提下把系统从「永不删」直接翻转为「会删」，风险敞口从 0 跳到高。

### I.1 建议阶段划分

| 阶段 | 目标 | 交付物 | 前置 | 授权级别 |
|---|---|---|---|---|
| **P4-0（新增）** | O-1 / O-2 / O-3 三份**专项只读分析**（G-2/G-3/G-4） | `Reports/ROKIT-CLEANUP-S3-O{1,2,3}-ROOT-CAUSE-ANALYSIS-READONLY-001.md` ×3 | 无 | 只读，无需实施授权 |
| **P4-1** | 按 O-1/O-2/O-3 定性结论**实施修复**（G-5） | 改 `store.js` + 定向测试 | P4-0 完成 + GPT 裁定 | 需实施授权 |
| **P4-2** | 缺口 B 修复（`path.resolve('')` 空路径守卫，store 侧） | 改 `store.js:4155/4306` + 测试 | GPT 授权 | 需实施授权 |
| **P4-3** | **P1-2**：`pubs` v13 加 `video_path` + 停止级联删除 | 改 `store.js` 迁移 + `main.js` + 测试 | **P4-1 + P4-2 完成** | 需实施授权 |
| **P4-4** | **P1-4**：活动资产枚举接线（向 `collectAssetReferences` 注入 `listInternalAssets`） | 改 `main.js:83-90` + `video-temp-cleanup.js:192` + 测试 | P4-3 | 需实施授权 |
| **P4-5** | **P2-1**：删除侧改调统一判定，下线 `_collectVideoMappingOwners` 双逻辑 | 改 `main.js:2762-2789` + 测试 | P4-4 | 需实施授权 |
| **P4-6** | P0-3 闸门**降级/退役**：P1-1+P1-2+P1-4 全通后，由统一判定取代 | 改 `video-temp-cleanup.js:204` + `video-cache-cleanup.js:402` | P4-3 + P4-4 | 需实施授权 |
| **P4-7** | P1-3 统一 `final` 正则单一真源 | 改 2 处正则 | 可与 P4-3 并行 | 需实施授权 |
| **P4-8** | 周期/启动时成品视频回收（补齐异常退出残留） | 改 `main.js` + 测试 | P4-6 | 需实施授权 |

### I.2 不建议现在做的事

- ❌ **不建议先做 P3 系列**（`unlinked-videos/` / 转移而非删除 / `savedVideo:` 标记）——依赖 P2-1 之后的统一判定，且涉及「用户主动保存」语义裁定（U-A），范围远大于当前卡点。
- ❌ **不建议先做 P2-2 异步 SHA-256**——与「统一引用判定能否真正开放」无因果关系。
- ❌ **不建议为让 final 组「看起来能删」而放松 `referenceSourcesComplete` 判定**——这会直接违反 S2-B §7.0.2 的硬约束（「禁止由 `references.length===0` 推导」），是本项目最明确的一条红线。

### I.3 并行建议（与主线无依赖）

| 项 | 说明 |
|---|---|
| 复核 `main.js` 字节级还原 SHA | 消除 D-6 / G-14 |
| 决定 `video_cleanup_locks` 表的归属 | 建表不用是 G-7；要么实现锁，要么删表 |
| 统一符号链接口径（`statSync` → `lstatSync`） | 消除 G-8，改动小、风险低 |
| 为「已测试」补一次真实回归 | 本轮未能执行测试（§F.3 C-1）；建议在下一轮有实施授权时补跑全量并记录基线 |

---

## J. 需要 GPT 决策的事项

| # | 事项 | 背景 | 建议 |
|---|---|---|---|
| **J-1** | `electron/main.js` 字节级还原未达成（SHA `C259EEE8…` ≠ `7FC032E0…`）；`store.js` 守门断言采用「等价 API 引用」解法 | `S3-IMPLEMENTATION-002.md:280-281` 明确列为「必须由 GPT 裁定的未决事项」 | 裁定：接受语义等价（并入本轮已验收），或要求字节级还原（需额外授权与基线 SHA 复核） |
| **J-2** | **是否授权 O-1/O-2/O-3 三份专项只读分析立项** | `PLAN-REVISION-001.md:829` Q-3：「属新增任务，需授权」；三份报告**从未创建** | **强烈建议立即授权**——它们是 P1-2 的硬前置（§I.0） |
| **J-3** | **O-3 的定性**：「阶段 `platforms` 为空但 `copy` 仍有 `videoPath`」是**缺陷**还是**合法数据形态** | `PLAN-REVISION-001.md` 记录 O-3 风险等级中，但「**可能不是缺陷**，须先定性再定性处理」 | 裁定定性方向，或授权 P4-0 专项分析后由其给结论 |
| **J-4** | 「用户主动保存」的持久化机制（`savedVideo:` 标记 / `asset_records` 表） | Q8 裁定「优先复用 `settings_kv`，**不新增** `asset_records`/`pending_ops` 两表」；U-A 十九项裁定**全部只是裁定、无一落地** | 裁定是否落地 U-A 全部条目；否则规则 D 永久无法安全实现 |
| **J-5** | `U-C`：是否在 `index.html` 暴露「未关联目录（`unlinked-videos/`）」入口 | `MINIMAX-HANDOFF-BASELINE-001.md:504-512` | 裁定（依赖 P3-3，建议推迟但需登记） |
| **J-6** | `U-6`：`unlinkedVideos` 键名与相对路径口径 | 同上 | 裁定（依赖 P3-3） |
| **J-7** | `U-D`：P3-4 完成标记载体 | 同上 | 裁定（依赖 P3-4） |
| **J-8** | **S2-A / S2-B 原报告的获取** | 原报告不在仓库内（scratch 目录），本轮无法独立验证其「已完成」标记 | 裁定：是否将 S2-A/S2-B 报告正式归档进 `Reports/`，以便后续审计可追溯 |
| **J-9** | **正式验收主体** | 仓库内只有 M4 自述 + 独立复核，无根会话裁定记录 | 裁定：后续任务是否需要根会话出具显式验收记录（本报告 §F.4 的「已验收」只能理解为复核层） |
| **J-10** | **`video_cleanup_locks` 表的归属** | G-7：表已建但无任何锁逻辑 | 裁定：实现锁（P2 阶段）／删除表／保留为预留 |
| **J-11** | **是否允许在本项目开启测试执行权限** | 本轮因只读约束 + 分类器拦截，`npm test` 无法执行，「已测试」结论只到静态证据级 | 裁定：下一轮实施授权中是否包含「运行测试套件」 |
| **J-12** | **全局 `C:\Users\Administrator\.claude\settings.json` 复核** | 被项目级 `blockReadsOutsideWorkingDirectories` 挡住，内容未知 | 请用户执行 `! cat "C:/Users/Administrator/.claude/settings.json"` 或裁定是否调整全局设置（**不建议**：会削弱工作目录外保护） |

---

## 附录 1 · 关键代码位置索引

| 主题 | 文件:行 |
|---|---|
| 自动侧成品视频清理内核 | `ai-launch-master/electron/video-temp-cleanup.js:65-105` |
| P0-3 fail-closed 闸门 | `ai-launch-master/electron/video-temp-cleanup.js:197-208` |
| 自动侧跳过原因可观测 | `ai-launch-master/electron/video-temp-cleanup.js:176-178`、`:221-223` |
| 手动侧安全内核 | `ai-launch-master/electron/video-cache-cleanup.js:56-102` |
| 手动侧 token 机制 | `ai-launch-master/electron/video-cache-cleanup.js:178-200`、`:648-655` |
| 手动侧 L2-1 闸门 | `ai-launch-master/electron/video-cache-cleanup.js:399-408` |
| 手动侧活动资产双枚举 | `ai-launch-master/electron/video-cache-cleanup.js:317-340`、`:603-686` |
| 手动侧组级 fail-closed | `ai-launch-master/electron/video-cache-cleanup.js:470-542` |
| 统一引用枚举入口（P1-1） | `ai-launch-master/electron/store.js:4151-4268` |
| 四来源可用性探测 | `ai-launch-master/electron/store.js:4099-4121`、`:4164`、`:4202`、`:4231` |
| `sourcesComplete` 合成 | `ai-launch-master/electron/store.js:4259-4260` |
| 清理资格判定 | `ai-launch-master/electron/store.js:4302-4403` |
| GAP-A 修复（norm trim） | `ai-launch-master/electron/store.js:4155`、`:4306` |
| O-1 / O-2 / O-3 | `ai-launch-master/electron/store.js:4170` / `:2095` / `:4059` |
| 缺口 B | `ai-launch-master/electron/store.js:4155`、`:4306` |
| 删除侧双逻辑 | `ai-launch-master/electron/main.js:2762-2789` |
| 作品删除直删归档 | `ai-launch-master/electron/main.js:2797-2848` |
| 主进程接线（自动） | `ai-launch-master/electron/main.js:6373-6378`、`:6396-6406`、`:6420-6451`、`:7047-7048` |
| 主进程接线（手动） | `ai-launch-master/electron/main.js:6455-6546`、`:68-95` |
| preload 窄 API | `ai-launch-master/electron/preload.js:234-249` |
| 渲染层 UI（手动） | `ai-launch-master/index.html:2294`、`:2404-2448`、`:3395-3796` |
| 渲染层触发（自动） | `ai-launch-master/index.html:14475-14517`、`:15631`、`:15669`、`:21284`、`:21311`、`:21346` |
| 路径唯一真源 | `ai-launch-master/electron/paths.js:27-40` |
| JSON 强杀恢复 | `ai-launch-master/electron/store.js:922`、`:940`、`:1120`、`:1359`、`:1910` |
| 启动守卫 / 中止 | `ai-launch-master/electron/main.js:175`、`:317`、`:492`、`:6684`、`:6733`、`:6776` |
| 闸门不可达性的测试钉子 | `ai-launch-master/tests/p03-final-video-cleanup-gate.test.js:202-217` |

## 附录 2 · 报告清单（仓库内，20 份）

**清理主线**：`ROKIT-CLEANUP-MINIMAX-HANDOFF-BASELINE-001.md` / `ROKIT-CLEANUP-S1-GIT-BASELINE-REPORT.md`
**S3 主线**：`ROKIT-CLEANUP-S3-IMPLEMENTATION-002.md`
**P0-2**：`ROKIT-CLEANUP-S3-P0-2-IMPLEMENTATION-001.md` / `ROKIT-CLEANUP-S3-P0-2-POSTIMPLEMENTATION-INDEPENDENT-REVIEW-001.md`
**P1-1**：`ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001.md` / `ROKIT-CLEANUP-S3-P1-1-IMPLEMENTATION-001.md` / `ROKIT-CLEANUP-S3-P1-1-POSTIMPLEMENTATION-INDEPENDENT-REVIEW-002.md`
**GAP-A**：`ROKIT-CLEANUP-S3-GAP-A-ROOT-CAUSE-ANALYSIS-READONLY-001.md` / `-IMPLEMENTATION-PLAN-REVISION-001.md` / `-IMPLEMENTATION-PLAN-REVISION-002.md` / `-IMPLEMENTATION-AUTH-001.md`
**S3-C2**：`ROKIT-CLEANUP-S3-C2-JSON-KILL-RECOVERY-IMPLEMENTATION-001.md` / `-BOOT-GUARD-IMPLEMENTATION-002.md` / `-BOOT-ABORT-IMPLEMENTATION-003.md`
**手动清理**：`ROKIT-MANUAL-CLEANUP-001-audit.md` / `-002-design.md` / `-003-roadmap.md` / `-S1-BASELINE.md` / `-S1.5-lifecycle-model.md` / `-S1.5-GPT-DECISIONS.md` (+`.sha256`) / `Reports/delivery-003/P00-P03,P02a,P02b-decisions`

**不在仓库内（待确认）**：S2-A 自动清理审计、S2-B 实施依赖主计划、S3 准备与 P0 拆解 —— 位于 M4 scratch 目录。

---

*报告结束。本轮为只读调查，未修改 Rokit 源码/测试/配置/生产数据，未执行测试，未执行 Git 写操作。等待下一步授权。*
