# Rokit 项目检查点

> A 类规则：重要决策、进度、未完成事项与授权边界写入检查点。
> **本文件是"恢复工作所需的最小充分信息"，不是历史档案。**
> 详细过程、测试数据、逐项验收证据 → 独立报告（见 §3 索引）；无报告支撑的历史章节 → `Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md`。
> **目标 ≤ 300 行 / ≤ 5k token**（超过时优先检查是否混入了应归档的详细资料）。

**最后更新**：2026-12-26（M3 · ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001 **修复完成**；实机测试启动阻塞已解除）

---

## 1. 当前状态

| 项 | 值 |
|---|---|
| 项目 | Rokit（`C:\workspace\rokit`），Electron 应用在 `ai-launch-master/` |
| 数据中心 | `C:\AgentHubData`（权威；`C:\workspace\AgentHubData` 是**历史遗留空目录**，禁止使用） |
| 当前会话任务 | `ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001` **修复完成，等待用户开始第一批实机测试** |
| **进行中任务** | **无** |
| **未完成任务** | **等待用户创建测试账号**（`rt_ops` / `rt_support` / `rt_user_a` / `rt_user_b`）+ **提供 `localadmin` 密码** |
| 数据中心登记 | Rokit **未登记**（`PROJECT-REGISTRY.json` 只有 `PRJ-AGENTHUB`）⇒ `projects/ROKIT/` 不存在且**未经授权不得创建** |

---

## 2. 任务台账

> 状态口径：`已完成` = 已交付并通过 M3 独立验收；`进行中` = 当前正在做；`未开始` = 已规划待授权。
> **规则：历史任务、检查点、待办清单都不构成自动执行授权。计划 ≠ 授权。**
> ⚠ 状态为 `已完成` 但**仍带验收缺口**的任务，在 §2.1「未完成验收」表中单独列出（不改变其状态）。

| # | 任务 | 状态 | 报告位置 |
|---|---|---|---|
| **T-0l** | `ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001` 实机测试启动前必要修复（`feedback:list` 通道重名 + 行尾敏感测试 + `.gitattributes`） | ✅ **完成**（`857897d`；**未推送**；平台仓库未改）<br>★ **根因**：阶段 6 的 `feedback:list`（账号反馈工单）与旧版 AI 反馈的同名通道**重复注册** ⇒ Electron 抛「Attempted to register a second handler」⇒ **模块加载期**抛异常退出，窗口永不出现；另有 preload 同名键静默覆盖<br>★ **修法**：旧通道**改名**到 `feedback:legacy-ai:*`（**改名而非删除** —— 保留 store 方法与行为测试覆盖）；阶段 6 的 `message-ipc.js` **修改 0 行**<br>★ **顺带修复**：新增 `.gitattributes`（源码类 `eol=lf`）—— `p02` 用例断言 main.js 某函数**首行逐字不变**，而 `core.autocrlf=true` 使工作区为 CRLF ⇒ 纯 HEAD 检出亦**确定性失败**（属既有问题），转回 LF 即通过<br>★ **测试**：新增 `tests/ipc-channel-uniqueness.test.js` 9/9；受影响套件 161/161；全量 4263 通过 / 66 失败（**逐文件与基线一致，净回归 0**）<br>★ **真实目录启动已验证**：5 进程、`Rokit 已启动，版本 0.1.5`、无 `second handler` / `uncaughtException` / store 错误 | `Reports/ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001-M3-DELIVERY-001.md` |
| **T-0k** | `ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001` 阶段 3～7 集中实机测试准备（环境诊断 + 服务检查 + 账号方案 + **40 项**测试清单 + 三批操作指南） | ✅ **准备完成**（**未执行**实机测试；**未提交**代码；**未推送**）<br>★ **诊断结论**：`-2147483645`（`0x80000003`）= **Chromium 沙箱与提权 High 完整性会话不兼容**（`--no-sandbox` 单独可解；GPU 相关开关全部无效；最小无关主进程同样复现 ⇒ 与项目代码无关）<br>★ **另两个阻塞点**：① 单实例锁 `SingletonLock` 需**符号链接**，本会话该特权不可用（`AllowSymlinkCreate`/`EnableDeveloperMode` 均未设置，且 `AdjustTokenPrivileges` 成功但**不传递给子进程**）② ★ **真实代码缺陷**：`feedback:list` 通道**重复注册** —— **✅ 已由 T-0l 修复**<br>★ **清单计数更正**：阶段 7 报告 §13 写作「35 项」但实际 **30 行** ⇒ 本次补齐遗漏条目后为 **40 项**（验收标准未放宽） | `Reports/ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001.md`（含 40 项清单、三批指南、数据风险、**8 项待决事项**） |
| T-0j | `ROKIT-STAGE7-OPERATIONS-STATISTICS-MANAGEMENT-001` 后台运营统计与管理完善（用户/平台/标签/活动统计 + 审计增强 + 公告 + 版本 + 健康状态 + 统计授权隐私机制） | ✅ 已完成（M3 实施并自验；新增 86 项测试全绿（客户端 25 + 服务端 44 + Admin 17）；全量回归 66 失败 = 66 基线，**0 新增**；端到端闭环验收 32/32 真实 HTTP + 真实 MySQL） | 本次会话交付报告（客户端：`electron/stat-consent.js` + `tag-stats.js` + `stage7-ipc.js`；服务端：`server/src/modules/stats/analytics-service.ts` + `modules/system/`；Admin：`admin/src/views/StatisticsView.vue` 等 5 页） |
| T-0i | `ROKIT-STAGE6-MESSAGE-FEEDBACK-001` 消息通知中心与用户反馈系统（桌面端铃铛 + 三分类消息中心 + 反馈双向沟通 + 服务端 API/MySQL + Admin 管理页） | ✅ 已完成（M3 实施并自验；新增 99 项测试全绿（客户端 50 + 服务端 38 + Admin 11）；全量回归 66 失败 = 66 基线，**0 新增**；端到端闭环验收 28/28 真实 HTTP + 真实 MySQL） | 本次会话交付报告（客户端：`electron/message-*.js` + `renderer-utils/message-center.js`；服务端：`server/src/modules/messages/`；Admin：`admin/src/views/MessagesView.vue` + `FeedbackView.vue`） |
| T-0h | `ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001` 发布成功统计与事件上报（9 发布根成功判定 + 本地事件队列 + 异步上报 + 服务端幂等入库） | ✅ 已完成（M3 实施并自验；新增 69 项测试全绿；全量回归 66 失败 = 66 基线，**0 新增**；独立验收脚本 31/31 + 39/39 真实链路） | 本次会话交付报告（客户端：`electron/publish-event-*.js`；服务端：`server/src/modules/stats/`） |
| T-0g | `ROKIT-STAGE4-PUBLISH-PERMISSION-001` 联网发布权限验证与统一保护（统一闸门 + 9 个发布根全覆盖 + 定时发布重验 + 权限缓存） | ✅ 已完成（M3 实施并自验；新增 189 项测试全绿；全量回归 66 失败 = 66 基线，**0 新增**；独立验收脚本 37/37 + 真实 HTTP 8/8） | 本次会话交付报告（闸门模块：`electron/publish-permission*.js`） |
| T-0f | `ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001` Rokit 账号体系接入桌面端（邮箱注册/验证码/登录/退出、Access+Refresh Token 轮换、单设备会话、账号设置分区） | ✅ 已完成（M3 实施并自验；新增 94 项测试全绿；全量回归 66 失败 = 66 基线，**0 新增**；独立验收脚本 32/32） | 本次会话交付报告（账号模块：`electron/account-*.js` + `renderer-utils/account-panel.js`） |
| T-0e | `ROKIT-ROKIT-SELF-RECORDING-001` 录屏选窗**取消对 Rokit 自身窗口的排除**（可录 Rokit 自身界面） | ✅ 已完成（M3 独立验收通过；录屏相关 111/111；独立脚本 22/22；全量回归 66 失败 = 66 基线，**0 新增**） | 报告 `Reports/ROKIT-ROKIT-SELF-RECORDING-001-M3-IMPLEMENTATION-001.md` |
| T-0d | `ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001` 公众号 AppID/AppSecret **本机加密存储**（safeStorage 主存 + keytar 镜像）+ 移除明文回传 Renderer 的 IPC 通道 | ✅ 已完成（M3 独立验收通过；全量回归 66 失败 = 66 基线，**0 新增**；独立脚本 30/30） | 报告 `Reports/ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001-M3-IMPLEMENTATION-001.md` |
| T-0c | `ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001` 作品删除后**看板联动** + **详情删除状态** + **关联视频安全清理** | ✅ 已完成（M3 独立验收通过；全量回归 66 失败 = 66 基线，**0 新增**） | 任务书 `Reports/ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001-TASKBOOK-001.md`；M3 验收 `Reports/ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001-M3-ACCEPTANCE-001.md`；M4 报告 `C:\AgentHubData\collaboration\reports\full\REPORT-rokit-product-deletion-data-consistency--ARC-COLLAB-20261218-0002.md` |
| T-0b | `ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001`「我的作品」GitHub/YouTube 统计**后台异步获取 + 无感更新** | ✅ 已完成（M3 独立验收通过；全量回归 66 失败 = 66 基线，**0 新增**） | 任务书 `Reports/ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001-TASKBOOK-001.md`；M3 验收 `Reports/ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001-M3-ACCEPTANCE-001.md`；M4 报告 `C:\AgentHubData\collaboration\reports\full\REPORT-rokit-product-metrics-background-refresh--ARC-COLLAB-20261218-0001.md` |
| T-0a | `ROKIT-TARGET-APPLICATION-RECORDING-002` 录屏前**自动激活**用户选定的目标窗口（不需用户手动点击） | ✅ 已完成（M3 独立验收 77/77 通过） | 任务书 `Reports/ROKIT-TARGET-APPLICATION-RECORDING-002-TASKBOOK-001.md`；实施报告 `...-IMPLEMENTATION-001.md`；M3 验收 `Reports/ROKIT-TARGET-APPLICATION-RECORDING-002-M3-ACCEPTANCE-001.md` |
| T-0 | `ROKIT-TARGET-APPLICATION-RECORDING-001` 手动录屏改为录**用户指定的目标窗口**（不再录 Rokit 自身） | ✅ 已完成（M3 独立验收 66/66 通过） | 任务书 `Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-TASKBOOK-001.md`；实施报告 `...-IMPLEMENTATION-001.md`；M3 验收 `Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-M3-ACCEPTANCE-001.md` |
| T-1 | `ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001` 视频清理 UI 合并与精简 | ✅ 已完成（**带验收缺口 A-1：Electron 真机点检未做**，见 §2.1） | `Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-FINAL-REPORT-001.md`（另有 M4 任务书 R1/R2 与实施报告） |
| T-2 | `M3-CONTEXT-EFFICIENCY-AUDIT-001` 上下文消耗审计 | ✅ 已完成 | 报告在会话内交付；结论已固化进 M3 Agent 定义（§4） |
| T-3 | `OPENCODE-M3-M4-COLLABORATION-AND-TASK-ARCHIVE-001` M3/M4 协作机制 + 任务档案制度 | ✅ 已完成 | 数据中心 `collaboration/`：`ARC-COLLAB-20261217-0001`（任务档案）/ `0002`（分配）/ `0004`（通信）/ `0005`（状态）/ `0006`（报告）/ `0007`（审核） |
| T-4 | `ROKIT-MANUAL-CLEANUP-COMPLETION-001` 手动清理（`videos/` + `saved-videos/`） | ✅ 已完成 | `Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-FINAL-REPORT-001.md` |
| T-5 | `ROKIT-CLEANUP-M4-1` 字幕/静帧联动清理 | ✅ 已完成 | `Reports/ROKIT-CLEANUP-M4-1-TASKBOOK-002.md` |
| T-6 | `ROKIT-CLEANUP-M4-4` 引用枚举完整性修复 | ⛔ **已中断**（用户叫停） | `Reports/ROKIT-CLEANUP-M4-4-TASKBOOK-001.md`；恢复前置条件见归档文件 §A-2 |
| T-7 | `ROKIT-CLEANUP-S3` 系列 / P0-2 / P1-1 / P1-2 / GAP-A / C2 | ✅ 已完成（部分遗留） | `Reports/ROKIT-CLEANUP-S3-*.md` 等多份 |
| T-8 | `ROKIT-CLAUDE-PERMISSION-ENV-AUDIT-001` / `-ON-IMPLEMENTATION-001` | ✅ 已完成 | `Reports/ROKIT-CLAUDE-PERMISSION-*.md` |
| T-9 | `ROKIT-CLEANUP-PROGRESS-AUDIT-001` / `ROKIT-CLEANUP-DEV-HANDOVER-REPORT-001` | ✅ 已完成 | `Reports/ROKIT-CLEANUP-*.md` |
| T-10 | 项目目录 vs 数据中心长期规则建立 | ✅ 已完成 | `Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md` §A-1 |
| T-11 | OpenCode 全局 Agent `m3-coordinator` / `m4-programmer` 配置 | ✅ 已完成 | `Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md` §A-3 / §A-4 |

### 明确遗留（需用户裁定或后续维护）

| # | 项 | 归属 |
|---|---|---|
| L-1 | `electron/manual-video-cleanup.js` 与 `tests/manual-video-cleanup.test.js` **仍未被 Git 跟踪**（T-4 遗留） | 待授权提交 |
| L-2 | 数据中心 `migration/` 暂存区 **1447 错误 / 830 告警**（历史迁移载荷缺 front-matter 等）；校验基线即此数，**新增文件 0 错误** | 超出历次任务范围 |
| L-3 | `PRJ-ROKIT` 未登记 → `projects/ROKIT/` 未建立 | 待用户授权 |
| L-4 | `lstat`↔`unlink` 的 TOCTOU 窗口（生产模块已压缩但不声称消除） | 已知设计边界 |
| L-5 | **测试基线：全量 `npx vitest run` 既有失败 = 66 条 / 11 个文件 + 1 unhandled error**（2026-12-18 M3 实测）。其中 `store.test.js` 23 + `store-patch.test.js` 7 为 `better-sqlite3` ABI 135 vs 137（环境问题，**不修**，项目纪律：不重建原生模块）；其余 36 条为 publisher/oauth/scheduler/work-detail 等既有失败（同样非任务引入）。**基线数字此前只记了 23，实际是 66 —— 后续任务比对回归须用 66** | 环境问题 + 既有遗留 |
| **L-18** | ⚠️ **`tests/plan-scheduler.test.js` S6「stop() 之后定时器不再触发任务执行」是既有缺陷（非阶段 5 引入）**（2026-12-24 T-0h 实测确认）。根因：`electron/plan-scheduler.js` 的 `start()` 会**立即执行一次** `scanOnce()`（补上关闭期间到期的任务），而该任务的 `scheduled_at` 在 `start()` 之前就已是到期态 ⇒ `stop()` 之前那次初始扫描已把任务执行掉（`calls=1`）⇒ 断言 `calls===0` 失败 ⇒ 用例 10s 超时。<br>**证据**：`electron/plan-scheduler.js` 在 `c591941`（阶段 4）与当前 HEAD **逐字节相同**；在 `c591941` 的 worktree 上同样复现同一失败；阶段 5 的 4 次完整全量回归中该文件失败数均为 **0**（机器负载较轻时 `scheduled_at` 的时序不同）。 | **范围外，未改**。如需修复：要么 `start()` 的初始扫描不执行「已到期且已停止」的任务，要么调整用例的时序假设。**修它会改动调度器语义（可能影响「关闭期间到期的任务要补上」这一既有设计）⇒ 需用户单独授权** |
| **L-19** | ⚠️ **Electron 启动失败 `-2147483645`（`0x80000003` = STATUS_BREAKPOINT）的根因已定位**（2026-12-25 查明，2026-12-26 修复） | **根因 = Chromium 沙箱与「提权 + High 完整性级别」会话不兼容**（本机会话 `S-1-16-12288` + Administrators）。证据链：① `electron.exe --version`（不启 GUI）同样失败 ⇒ 崩在 Electron 自身初始化；② **最小无关主进程**同样失败 ⇒ 与 Rokit 代码无关；③ `--disable-gpu` / `--disable-software-rasterizer` / `--disable-gpu-sandbox` / `--in-process-gpu` **全部无效**；④ **`--no-sandbox` 单独即可成功**（退出码 0）。<br>★ **另两个阻塞点**：① 单实例锁 `SingletonLock` 需创建**符号链接**，本会话该特权不可用（`AllowSymlinkCreate`/`EnableDeveloperMode` 均未设置；`AdjustTokenPrivileges` 调用成功但**不传递给子进程**）⇒ `main.js:359` 会 `app.exit(0)`；② ★ **真实代码缺陷**：`feedback:list` 通道**重复注册**（旧 `feedback-ipc.js:43` vs 阶段 6 `message-ipc.js:196`）—— **✅ 已于 2026-12-26 修复**（`857897d`：旧通道改名到 `feedback:legacy-ai:*`）。<br>★ **真实目录启动已验证**（2026-12-26）：5 进程、`Rokit 已启动，版本 0.1.5`、无 `second handler` / `uncaughtException`。 | **推荐方案**：用**非提权会话**运行 Electron（一并解决沙箱与符号链接）—— **代码侧已全部就绪**。**详见 `Reports/ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001.md` §2.7 / §9 与 `Reports/ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001-M3-DELIVERY-001.md`** |
| **L-21** | ⚠️ **行尾敏感测试 + `core.autocrlf=true` 的组合会让 `tests/p02-delete-side-fail-open.test.js` O1-T6 确定性失败**（2026-12-26 发现并修复） | 该用例断言 `electron/main.js` 某函数**首行逐字不变**；`core.autocrlf=true` 把工作区 LF 转成 CRLF ⇒ 首行末尾多出 `\r` ⇒ 失败。**已验证**：纯 HEAD 检出同样失败（属**既有**问题，非本次引入）；转回 LF ⇒ 17/17 通过。<br>⇒ **已新增 `.gitattributes`**：源码类文件统一 `eol=lf`，批处理保持 `eol=crlf` ⇒ 后续任何检出都不再出现该类失败，也消除「整文件重写」假差异。 | 已修复（`857897d`）。**新增/修改文件时注意保持 LF**（`git add` 前的编辑工具若产出 CRLF 需转回） |
| **L-20** | ⚠️ **本机存在两个虚拟显示器驱动**：`OrayIddDriver`（向日葵）+ `GameViewer Virtual Display Adapter`，且 `GameViewer` 有 **4 个进程**在运行 | **不是** Electron 启动崩溃的原因（已证明启动与 GPU / 显示器无关），但**可能造成窗口显示异常**（黑屏 / 位置错乱），干扰实机测试的**视觉观察**。建议实机测试前退出 `GameViewer`（方案 C-1）。 | 实机测试前处理；不涉及代码 |
| L-6 | **API 端口由桌面应用动态分配**；绑定登记在 `collaboration/registry/M4-SESSION-BINDING-REGISTRY.json`，端口变化时需更新 | 后续维护 |
| L-7 | **手动录屏目标窗口未做真机验证**（受 H-10 约束全程用假 `desktopCapturer`/`getUserMedia`）；真实桌面下的选择器交互与 `getMediaSourceId()` 匹配需人工冒烟一次 | T-0 遗留 |
| L-8 | 手动录屏**只支持窗口、不支持整屏**（候选 `types:['window']`，沿用 v1.20 约束）；目标窗口**最小化后从窗口列表消失**会判定失效并停止录制（"明确反馈优先"取舍，非"最小化自动暂停"） | T-0 遗留（设计边界） |
| L-9 | **目标窗口自动激活未做真机验证**（假 spawn / 假 desktopCapturer）；真实桌面「picker 关闭 → 激活 → 目标窗口到前台」建议人工冒烟（含最小化场景） | T-0a 遗留 |
| L-10 | **Windows 前台锁定策略**可能拒绝置前台（脚本 `exit 3`）⇒ 明确报错且**不开始录制**（不静默降级）；非 Windows 平台返回 `unsupported-platform` | T-0a 遗留（平台边界） |
| L-11 | **统计推送链路未做 Electron 真机验证**（T-0b）：`webContents.send('works:stats-updated')` → 渲染层 `applyUpdates` 链路仅在 vitest 层验证（真实模块抽取实测通过），未在真实 Electron 运行时点检 | T-0b 遗留 |
| L-12 | **GitHub 统计 TTL（1h）不落库**（存渲染层内存 `w.githubUpdatedAt`）⇒ 每次启动应用后首次进入会拉一次 GitHub；`electron/store.js` 未在授权范围，未新增列 | T-0b 遗留（可接受） |
| L-13 | **YouTube 段未加并发上限**（仅 GitHub 段受 `mapWithConcurrency(…, 3)` 约束）；YouTube 超时被归类为 `network` 而非 `timeout` | T-0b 遗留 |
| L-14 | **公众号旧 keytar 明文槽位（`wechat-app-id`/`wechat-app-secret`/`wechat-thumb-media-id`）迁移后仍保留**（用户决策 D-2）。应用已不再读取（仅主存+镜像双失败时兜底），但副本仍在 OS 凭据管理器内 | 彻底清除需 ~3 行改动，**待用户授权** |
| L-15 | **`electron/douyin-credentials.js` 的 `safeStorage.encryptStringAsync` 在 Electron 36.9.5 下不存在**（见 D-19）⇒ 抖音凭据的保存/加载路径大概率不可用。T-0d 发现，**范围外未改** | 建议另立独立改造任务 |
| L-16 | **录屏控制条窗口仍不可被选为录制目标**（T-0e 用户决策 D-1）。它是 `alwaysOnTop` 悬浮小窗，选它会把控制条录进画面且遮挡内容 | 拦截靠**标题精确匹配** `Recorder Controls`；source id 兜底仅在「自有窗口只有 1 个」时生效（正常运行时自有窗口恒 > 1） |
| L-17 | **录 Rokit 自身时，悬浮控制条可能出现在画面内** | 控制条是独立置顶窗口，属「保留控制条功能」的既有设计，不在 T-0e 范围 |

### ⚠ 未完成验收（**验收缺口**，非"非缺陷"，不可视为已交付）

> ★ **2026-12-25 更新**：A-1～A-8 全部是 **Electron 真机点检**。
> 此前标注为「环境限制（`electron.exe .` 退出码 `-2147483645`）」，现**根因已查明**（见 L-19）：
> **Chromium 沙箱与提权 High 完整性会话不兼容** ⇒ 用**非提权会话**运行即可，
> 另需修复 1 处真实代码缺陷（`feedback:list` 通道重名）。
> ⇒ 全部 A-1～A-8 **统一纳入阶段 3～7 集中实机测试**，
> 清单见 `Reports/ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001.md` §6（**40 项**，逐项标注
> 「自动化已覆盖」与「仍需人工观察确认」）与 §7（三批操作指南）。

| # | 项 | 现状 | 需要什么 |
|---|---|---|---|
| A-1 | **Electron 真机点检**（T-1 视频清理 UI 合并） | ⏸ **待执行**（环境项已可解决，见 L-19）。UI 逻辑已用 DOM stub 实跑验证（`m3-verify-ui-consolidation.cjs` 72 项 + `m3-verify-ui-e2e.cjs` 48 项 + `m3-verify-open-folder.cjs` 27 项全绿），但**未在真实 Electron 运行时点检**页面观感与按钮布局 | 需在真机运行 Rokit → 设置 → 视频缓存管理，确认：① 恰好 1 个「清理」按钮、② 恰好 2 个「打开文件夹」按钮、③ 两个按钮打开的目录正确、④ 二次确认与进度/结果展示正常。**验收依据见 `Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-FINAL-REPORT-001.md` 的 N-2 与 §8 遗留项** |
| A-2 | **Electron 真机点检**（T-0b 统计后台异步推送） | ⏸ **待执行**（环境项已可解决）。异步链路已用真实模块抽取 + DOM stub 实跑验证（M3 自写 `m3-verify-stats-e2e.js` 7 组全绿：1ms 返回 / 推送更新 / 失败保留历史 / 乱序不串位 / 离页只更 state / TTL 生效 / force 绕过），但**未在真实 Electron 运行时点检** `webContents.send` 推送链路 | 需在真机运行 Rokit →「我的作品」，确认：① 页面**立即**可用（不卡顿）、② 刷新期间卡片**仍可点击**（原 `pointer-events:none` 缺陷已修）、③ Star/下载/播放数字在后台完成后**无感自动更新**、④ 无 GitHub 链接的作品显示 `—` 而非 `0`。**验收依据见 `Reports/ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001-M3-ACCEPTANCE-001.md` §8 L-1** |

> **说明**：A-1 是 T-1 的**验收缺口**，不等于 T-1 未完成 —— T-1 的代码与自动化验收均已完成并交付，仅缺真机人工确认。

| A-3 | **Electron 真机点检**（T-0d 公众号凭据加密存储） | ⏸ **待执行**（环境项已可解决，见 L-19）。代码与自动化验收全部完成（单元 27 + 集成 9 + IPC 28 + 往返 12 + 契约守卫 4 + 独立脚本 30/30；微信相关 294 例全绿；全量回归 66 失败 = 66 基线）。但**未在真实 Electron 运行时**验证 `safeStorage.isEncryptionAvailable()` 实际返回值与设置页观感 | 需在真机运行 Rokit → 设置 → 公众号草稿，确认：① 三个「已配置」徽章正确显示、② 三个输入框为空（不回显）、③ 保存后提示正确、④ 清除后徽章复位、⑤「测试连接」可用。**依据见 `Reports/ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001-M3-IMPLEMENTATION-001.md` §11 L-1** |
| A-4 | **Electron 真机点检**（T-0e 录屏可选 Rokit 自身） | ⏸ **待执行**（环境项已可解决，见 L-19）。代码与自动化验收全部完成（录屏相关 111/111 + 独立脚本 22/22；全量回归 66 失败 = 66 基线）。但**未在真实 Electron 运行时**点检录屏选窗列表 | 需在真机运行 Rokit → 手动录屏 → 选窗，确认：① 列表中**能看到** Rokit 主窗口、② 选中后能正常录制 Rokit 界面、③ **选不到**录屏控制条、④ 选其它软件仍正常、⑤ 停止与保存正常。**依据见 `Reports/ROKIT-ROKIT-SELF-RECORDING-001-M3-IMPLEMENTATION-001.md` §8 L-1** |
| **A-5** | **Electron 真机点检**（T-0f Rokit 账号接入） | ❌ **未完成（环境限制，非代码问题）**。代码 + 自动化验收全部完成：新增 **94 项**测试（单元 + DOM stub + **真实 HTTP** 集成）+ 独立验收脚本 **32/32**；全量回归 66 失败 = 66 基线，**0 新增**。但**未能在真实 Electron 运行时**点检账号界面 —— 本机 `electron.exe .` 退出码 `-2147483645`；**把本次改动全部 stash 掉后仍然同样失败**（已实测复现）⇒ 纯环境问题 | 需在真机运行 Rokit → 设置 → Rokit 账号，确认：① 未登录时显示「未登录」+ 登录/注册表单、② 注册能拿到验证码并注册成功、③ 登录后显示邮箱/ID/权限、④ 退出后回到未登录、⑤ 设置页**其它分区不受影响**、⑥ 账号服务未启动时本地创作/作品/素材照常可用、⑦ 重启应用后登录状态恢复 |
| **A-5** | **Electron 真机点检**（T-0f Rokit 账号接入） | ⏸ **待执行**（环境项已可解决，见 L-19）。代码 + 自动化验收全部完成：新增 **94 项**测试（单元 + DOM stub + **真实 HTTP** 集成）+ 独立验收脚本 **32/32**；全量回归 66 失败 = 66 基线，**0 新增**。但**未能在真实 Electron 运行时**点检账号界面 | 需在真机运行 Rokit → 设置 → Rokit 账号，确认：① 未登录时显示「未登录」+ 登录/注册表单、② 注册能拿到验证码并注册成功、③ 登录后显示邮箱/ID/权限、④ 退出后回到未登录、⑤ 设置页**其它分区不受影响**、⑥ 账号服务未启动时本地创作/作品/素材照常可用、⑦ 重启应用后登录状态恢复 | 纳入**阶段 3～7 集中实机测试**（准备报告 §6 第一批 S3-1～S3-7） |
| **A-6** | **Electron 真机点检**（T-0g 联网发布权限验证） | ⏸ **待执行**（环境项已可解决，见 L-19）。代码 + 自动化验收全部完成：新增 **189 项**测试（单元 + **静态源码接线守卫** + 真实 HTTP 集成）+ 独立验收脚本 **37/37** + 真实 HTTP 闭环 **8/8**；全量回归 66 失败 = 66 基线，**0 新增**，失败分布逐文件一致。**静态守卫已逐个证明 9 个发布根 + 各 IPC 都在执行前接入闸门**（`tests/publish-permission-wiring.test.js`）。但**未能在真实 Electron 运行时**点检：① 账号服务未启动时点击发布 → 应被拒绝并提示；② 未登录点击发布 → 应提示先登录；③ 有权限 → 应正常发布；④ 管理员后台撤销该平台权限 → 客户端最迟 60 秒内被拒 | 需在真机运行 Rokit → 设置 → Rokit 账号登录 → 触发发布，观察拒绝提示与「本地功能仍可用」；并在 `rokit-platform` 后台禁用该账号后复测。**纳入阶段 3～7 集中实机测试**（准备报告 §6 第一批 S4-1～S4-4） |
| **A-7** | **Electron 真机点检**（T-0h 发布成功统计与事件上报） | ⏸ **待执行**（原标「环境限制未完成」；根因已查明见 L-19，环境项已可解决）。代码 + 自动化验收全部完成：新增 **69 项**测试（单元 36 + **静态接线守卫 24** + **真实 HTTP 端到端 9**）+ 独立验收脚本 **31/31（存储层）** + **39/39（全链路：真实 HTTP + 真实 MySQL + 真实 SQLite）**；全量回归 **阶段 5 净回归 = 0 条**。**接线守卫已逐个证明 9 个发布根的成功判定与事件接线正确**（含「草稿 / 群发已受理 **不**统计」）。待实机点检：① 真机发布一次 → 服务端 `publish_events` 表出现一行；② 断网发布 → 事件留在本地队列、重启后仍在；③ 恢复网络 → 自动补传；④ 退出登录 → 暂停上传但事件不丢 | 纳入**阶段 3～7 集中实机测试**（清单见 `Reports/ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001.md` §6 第二批 S5-1～S5-6） |
| **A-8** | **Electron 真机点检**（T-0j 后台运营统计与管理完善） | ⏸ **待执行**（原标「环境限制未完成」；根因已查明见 L-19）。代码 + 自动化验收全部完成：新增 **86 项**测试（客户端 25 + 服务端 44 + Admin 17）+ 端到端闭环验收 **32/32**（真实 HTTP + 真实 MySQL）；全量回归 **阶段 7 净回归 = 0 条**。待实机点检：① 设置 → 统计与隐私：两个开关 + 明确告知文案；② 关闭授权 → 重新打开 → 状态保持；③ 查询最新客户端版本 → 显示版本号 / 强制更新标记；④ 后台四个统计 Tab / 审计页 / 公告页 / 版本页 / 服务状态页的实际渲染 | 纳入**阶段 3～7 集中实机测试**（清单见准备报告 §6 第三批 S7-1～S7-14） |

---

## 3. 已完成任务报告索引

**查找顺序**：先读本文件 → 按任务号找下表报告 → 必要时再查 `C:\AgentHubData`。

| 位置 | 内容 |
|---|---|
| `Reports/` | 项目内执行报告、审计报告、任务书（**唯一权威正文**，尚未迁入数据中心） |
| `Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md` | 本检查点历史章节的**原文存档**（T-10 / T-11 / T-6 等无独立报告者；2026-12-17 复核追加了 §B-1~B-3） |
| `C:\AgentHubData\collaboration/` | T-3 的 6 份协作档案 + 会话绑定登记表 + 运行期工具 `system/tools/m4-session-client.cjs` |
| `C:\AgentHubData\projects/registry/PROJECT-REGISTRY.json` | 项目登记（**Rokit 未登记**） |
| `C:\AgentHubData\system/specs/SPEC-0{0,1,2,3,7}.md` | 数据中心布局 / 命名 / 项目档案 / 协作记录 / 多 Agent 访问规范 |

**接手本项目时的资料查阅顺序**（`AGENTS.md` §4）：项目 `AGENTS.md` + 本检查点 → `PROJECT-REGISTRY.json` → 项目档案 → 报告索引 → **定向**读取。

---

## 4. 关键技术决策（影响后续实现，勿推翻）

| # | 决策 | 影响 |
|---|---|---|
| D-1 | 视频清理**唯一入口** = 设置页「视频缓存管理」（`cfg-sec-cache`）；只有 **1 个**清理按钮 + **2 个**文件夹按钮（`videos/`、`saved-videos/`）；**无**「字幕与静帧孤儿文件」分区（该分区本就没有独立目录） | 改动 UI 勿重新引入第三个分区或多个清理按钮 |
| D-2 | 手动清理走**独立模块** `electron/manual-video-cleanup.js`（`savedVideos`/`retainedVideos` 两组），**与** `video-cache-cleanup.js`（temp 目录）**完全独立** | 两套机制目录/正则/删除内核/IPC/token 各自一套，勿合并 |
| D-3 | 身份保护 fail-closed：`saved-videos/` 需 `savedVideo:` 标记 + 指纹一致；`videos/` 需 `.meta.json` sidecar + 命名白名单 | 缺任一 ⇒ 受保护，不可删 |
| D-4 | 引用保护**反向判定**：只认"明确确认有引用"为阻断；查询失败 ⇒ 受保护 | `sourcesComplete` 恒 false 时**不可**据此放行 |
| D-5 | 删除一律 token 化：renderer 只提交主进程发放的一次性 token，**绝不**传路径 | 任何"前端算好路径再删"的做法都是回归 |
| D-6 | 清理范围硬边界：仅 `videos/` + `saved-videos/`；`work-videos/`、`temp/**`、`unlinked-videos/`（不存在）一律不纳入 | |
| D-7 | 自动清理与手动清理**分离**，不互相调用；`video-temp-cleanup.js` 依赖保持独立 | |
| D-8 | M3 → M4 **默认用独立 M4 顶层主会话**（非内部子智能体），经 OpenCode 本机 HTTP API 派发 | 规则已固化进 `m3-coordinator.md` |
| D-9 | 任务档案统一走 `SPEC-01` 的 `TSK/ASG/STC/MSG/RVW/ISS/ARC` ID 体系，**不另创体系** | |
| D-10 | 三层归属：源码/配置/测试/正式技术文档 → 项目内；任务档案/协作记录 → 数据中心；过渡产物 → 临时目录 | |
| D-11 | **手动录屏的捕获目标 = 用户选定的目标窗口**，绝不可默认/兜底为 Rokit 主窗口。产品定位：Rokit 是宣传工具，录的是用户的产品而非 Rokit 自身界面 | 影响 `index.html` `__manualOpenCaptureStream()`；既有 `isRokitWindow` 硬过滤是根因 |
| **D-11b** | ★ **T-0e 修订 D-11**：手动录屏**允许**用户主动选择 Rokit 自身窗口作为录制目标 | 「不可默认/兜底为 Rokit 主窗口」**仍然成立**（不得静默回退）；但**不得再排除** Rokit 自身窗口。录屏选窗候选**包含** Rokit 自有窗口；**仅排除录屏控制条**（`Recorder Controls`，alwaysOnTop 悬浮小窗，录进去画面不可用）。同时**取消** `/rokit/i` 标题过滤（曾误伤其它软件，如 `rokit-notes.txt`）。见 `electron/main.js` `listTargetCaptureSources()` + `electron/target-window-activate.js` `isRecorderControlsSourceId()` |
| D-12 | **复用既有选窗机制**（`electron/capture-picker.html` + `main.js` `chooseCaptureSource()`），不重复建设选窗 UI | 既有选择器此前只接在 `setDisplayMediaRequestHandler`（AI demo 路径）上 |
| D-13 | `getDisplayMedia` 路径**保持禁用**（既有测试 `video-fps-cap` / `manual-recorder` 断言禁止） | 手动录屏继续走 `getUserMedia` + `chromeMediaSourceId` |
| D-14 | **Electron source id 格式 = `window:XX:YY`，`XX` 就是原生 Win32 HWND**（Electron 官方 `DesktopCapturerSource` 文档原文）。⇒ 可从 `source.id` 解析 HWND，把 Electron 捕获源对应到 Win32 窗口 | T-0a 激活目标窗口的基础；`YY=1` 是当前进程（Rokit 自身），`YY=0` 是外部进程 |
| D-15 | **激活外部应用窗口必须走 Win32**（`SetForegroundWindow`），`BrowserWindow.focus()`/`moveTop()` 对非 Electron 窗口无效 | T-0a 不可用 Electron 原生聚焦 |
| D-16 | 外部窗口激活的**技术路线 = PowerShell + `Add-Type` + `user32.dll`**（与既有 `electron/oauth.js` 的 `focusNewestBrowserWindow()` 同款）；**不引入 ffi/koffi 等新依赖** | 已被本机实测验证（可见窗口几何不变；最小化窗口需 `ShowWindow(SW_RESTORE)`） |
| D-17 | **前台激活 ≠ 永久置顶**：不得对目标软件设置任何置顶属性，也不得用 `SetWindowPos` 改其几何 | 任务书 F-2 / F-3 |
| D-18 | **公众号凭据 = safeStorage 主存（`settings_kv` 的 `wechat_credentials` 行，密文）+ keytar 密文镜像（`wechat-credentials-blob`）**；解密**只在 Main 内** | Renderer 只能 status/save/clear；`wechat:credentials-load` 与 preload 的 `wechatCredentialsLoad` **已整体移除**（曾把明文回传渲染层） |
| D-18b | **AppSecret 输入框必须始终 `type="password"`**（不提供明文显示/隐藏切换）；已配置时输入框留空 + 「已配置」徽章 + 「如需修改请重新输入」提示；保存后立即清空；空值 = 保留原凭据 | AppID / 封面素材 ID 仍为 `type="text"`（非密钥）。禁止任何代码把已存 AppSecret 写回 DOM / 页面状态 / IPC 返回值 |
| D-19 | **Electron 36.9.5 的 `safeStorage` 只有**同步** `encryptString`/`decryptString`**，**没有** `encryptStringAsync`/`decryptStringAsync`** | `electron/douyin-credentials.js` 用的正是后者 ⇒ **该模块在本 Electron 下大概率不可用**（既有缺陷，范围外未改）；新增 `tests/safestorage-api-contract.test.js` 守卫，防 Electron 升级后静默崩溃 |
| D-20 | 公众号凭据**迁移**顺序固定为「先写密文 → 再解密验证 → 才算成功」；失败时**旧明文槽位原样保留**；迁移后**保留**旧槽位（用户决策） | 幂等：已有可用密文 ⇒ `already-migrated`，不覆盖用户后来改过的值 |
| **D-21** | ★ **发布成功统计事件 = Main 管理**：Renderer 只能经 `publish-event:report-success` **告知**成功，**不能**创建 / 修改 / 确认事件；用户 ID **只**由 Main 从有效会话确定 | 事件队列**不注册任何 IPC 通道**；preload 只暴露「上报」与「队列概览」两个通道 |
| **D-22** | ★ **避免重复计数是接线硬约束**：渲染层可观察的发布路径**统一**由 `markPub(status:'ok')` 落库后统一上报；Main 侧**只在渲染层不可见时**（首秀计划执行器直接调用发布函数，即调用方显式传了 `correlationKey`）才发事件 | 首秀计划的 GitHub 任务会依次走 `githubPutVideo` → `githubPublishPages` → `githubPutFile` **三个** Main 发布根，但它们是**同一次**逻辑发布 ⇒ 三处共用同一 `correlationKey`（任务 `pub_key`）⇒ 只产生一个事件 |
| **D-23** | ★ **关联键 → 事件 ID 确定性派生**（`'evt_c_' + sha256(key).slice(0,32)`） | 同一次逻辑发布即使被重复执行（应用重启 / 任务重跑），派生出的 `event_id` 相同 ⇒ 本地主键 + 服务端 `(user_id,event_id)` 唯一索引**双重**挡住重复计数 |
| **D-24** | ★ **公众号草稿 / 群发「已受理」都不算发布成功**：`wechat:draft-create`（草稿箱）、`wechat:publish`（`status:'publishing'` 仅受理）、`wechat:publish-video`（同）**一律不产生事件**；只有 `wechat:publish-status` 轮询到 `publish_status === 0` 才算 | 公众号群发成功由渲染层 `manualCheckStatus` 判定后走 `markPub` 上报（Main 侧**不**再发事件，否则会统计两次） |
| **D-25** | ★ **`account-session.onStatusChange` 改为多监听器**（原为单槽位，后注册覆盖先注册） | 阶段 5 要注册「统计上传启停」监听器；沿用单槽位会冲掉阶段 3 的「转发状态给 Renderer」监听器 ⇒ 账号面板不再刷新状态（真实回归，已修） |
| **D-26** | ★ **统计链路的一切异常都必须被吞掉**：队列写入 / 上报 / 服务端故障**绝不**上抛、**绝不**改写发布结果 | 作品已发布成功时，即使事件写入或上传失败，用户看到的仍是「发布成功」，**不得**提示失败、**不得**自动重发作品 |
| **D-27** | ★ **消息与反馈的事件由 Main 创建，Renderer 只能「告知」**（阶段 6）：Renderer 走 `message:*` / `feedback:*` 受约束 IPC，**拿不到** Token、**不能**直接读写本地缓存表 | 与阶段 5 的 D-21 同一口径；用户隔离由服务端按会话用户强制执行 |
| **D-28** | ★ **消息本地缓存按 user_id 分区**（阶段 6）：`cached_messages` / `cached_feedback_tickets` / `cached_feedback_messages` 三张表都带 `user_id` 主键分量 | 退出登录 / 换账号只清**自己**那份（`messageService.pause` 内调用 `store.clearMessageCache(uid)`）⇒ 绝不跨账号串数据 |
| **D-29** | ★ **「已读」用 `message_recipients.read_at` 行内字段表达，不另建 `message_reads` 表**（偏离基线 §11 表清单，已在交付报告记录理由） | 一条通知对一个用户只有一行投递记录；另建读记录表会产生「读记录与投递记录不一致」的双写问题 |
| **D-30** | ★ **客服管理员**只有 `admin.feedback.read/write` + `admin.users.read` + `admin.sessions.read`；**没有** `admin.messages.*`（不能发公告），**也没有** `admin.users.write` / `admin.permissions.write` | 基线 §10.4：客服负责「查看反馈、回复用户、处理工单」，运营负责「公告和消息管理」；任务明确禁止因实现方便而扩大客服的账号权限管理能力 |
| **D-31** | ★ **统计授权默认关闭**（阶段 7 / D-08 / D-09）：无 `user_stat_consents` 记录即**未授权**；标签事件**未授权一律 403**（服务端强制校验，客户端本地判断只是第二道保险） | 关闭标签统计 ⇒ **一并清除**该用户已上传的标签事件（用户有权要求不再保留） |
| **D-32** | ★ **平台发布统计直接读阶段 5 的 `publish_events` 表**，不重新实现采集、不做二次成功判定 | 该表只在**真实发布成功**时才有行（草稿不算、已受理不算、人工操作不算）⇒ 统计天然符合阶段 5 的判定规则；去重由 `UNIQUE(user_id,event_id)` 保证 |
| **D-33** | ★ **系统公告复用阶段 6 的消息投递机制**：`system_announcements` 是管理态；发布时建一条 `system_messages` 并调用 `publishSystemMessage` ⇒ 用户端**现有消息中心**即可看到 | 撤回 ⇒ `system_messages.status='withdrawn'` ⇒ 用户端列表（只查 `published`）自动不再显示；重复发布 ⇒ `alreadyPublished`，**不重复物化**投递记录 |
| **D-34** | ★ **阶段 7 的统计 / 公告 / 版本 / 系统状态权限全部划归运营侧**，客服**不获得**任何一项 | 基线 §10.4：运营管理员负责「用户、统计、公告和消息管理」 |
| **D-35** | ★ **审计记录只读**：阶段 7 **不提供**任何修改 / 删除审计记录的接口；审计由**服务端**生成（`writeAdminAudit`），不依赖 Renderer 上报 | 审计内容不含密码 / Token / 密钥 / 作品内容 / 文件路径 |

---

## 5. 重要约束与授权边界（**硬约束，违反即需用户重新授权**）

| # | 约束 |
|---|---|
| C-1 | **授权边界是硬约束**：删除真实用户数据、批量清理生产数据、正式发布、Git 提交/推送/历史破坏性操作 ⇒ 需**单独确认** |
| C-2 | **Git**：当前一律**不提交 / 不推送 / 不 stash / 不 checkout / 不 reset**（用户明令） |
| C-3 | **不自动恢复历史任务**：新会话启动后先报告运行中与未完成任务，等用户决定；历史任务、检查点、待办清单**都不构成自动执行授权**（计划 ≠ 授权） |
| C-4 | 完成用户当前指定任务后**立即停止并汇报**，不自动接续其它历史任务；插入性指令（调研/临时协助）同样要停 |
| C-5 | **不采信自报**：M4 说"已完成/测试通过"不构成证据；用独立命令/脚本复核并给实际数字 |
| C-6 | **回归基线不得减少**：新增用例可以，删除或弱化既有断言不算通过 |
| C-7 | 涉及删除/清理的功能必须有**独立验收脚本**（在 `os.tmpdir()` 隔离目录驱动真实生产模块），不能只靠 UI 断言 |
| C-8 | **不得擅自创建 `projects/ROKIT/`**（Rokit 未在数据中心登记） |
| C-9 | 不修改：`opencode.json`（provider/模型/压缩/插件）、Context Indicator 插件、Rokit 业务源码（除非任务明确授权）、AgentHubData 既有 SPEC 与模板 |
| C-10 | 密钥/令牌/私钥**不得写入任何档案**；只记录"存在秘密"与位置 |
| C-11 | `C:\workspace\AgentHubData` 是**历史遗留空目录**，禁止当作数据中心使用 |
| C-12 | 未经必要性证明，**不修改** `m4-programmer.md` 的职责/权限/模型/协作机制 |
| C-13 | ⚠️ **M4（m4-programmer）已于 2026-12-18 临时停用**（任务 `OPENCODE-M4-TEMPORARY-SUSPENSION-001`，为控制模型额度）。**未经用户明确重新授权，M3 不得调用 M4、不得派发开发任务给 M4、不得自动恢复**；后续代码修改由 M3 自行承担，遇到能力/额度限制须向用户说明。停用方式：`m4-programmer.md` 移出 OpenCode 可加载目录 `~/.config/opencode/agents/` → `~/.config/opencode/agents-disabled/`（文件字节未改，SHA256 `6C9B36FA…E700`）。⚠️ 已实测：仅在 `opencode.json` 写 `agents.m4-programmer.disabled=true` **对 Markdown 文件型 Agent 无效**（仍会被加载）⇒ **移出加载目录才是有效手段**。恢复 = 把该文件移回 `agents/`（OpenCode 热重载，无需重启），且**必须**先取得用户明确授权 |

---

## 6. 当前 Git 状态（**全部未提交**）

- 分支 `main`；HEAD **`857897d`**（`fix(ipc): 消除 feedback:list 通道重复注册（实机测试启动阻塞）`）
  —— 前一个提交 `3e36868`（实机测试准备报告）
- ★ **2026-12-26 启动阻塞修复（T-0l）**：
  - 提交 `857897d`（6 文件：4 改 + 2 新增）：旧 AI 反馈通道改名到 `feedback:legacy-ai:*`
    + preload 同名键改名 + 旧测试同步改名 + **新增** `tests/ipc-channel-uniqueness.test.js`（9 项）
    + **新增** `.gitattributes`（源码类 `eol=lf`，消除 `p02` 用例的行尾敏感失败）
  - ★ **阶段 6 的 `message-ipc.js` 与 `message-center.js` 修改 0 行**
  - **真实目录启动已验证**：5 进程、`Rokit 已启动，版本 0.1.5`
  - **本机服务状态**：MySQL ✅ Running（27 表）/ Server API ✅ 运行中（3001）/ Admin Web ✅ 可启动（3000）
- ★ **2026-12-24 提交结构说明（阶段 5 交付）**：
  - 阶段 5 需要改 `electron/main.js`、`electron/store.js`、`index.html`，
    而这三个文件里**同时**含有 T-0b~T-0g 已交付但未提交的成果。
    实测**按 hunk 拆分会让这三个文件语法损坏**（阶段 5 的 hunk 依赖既有 hunk 引入的上下文）。
  - ⇒ 处置：先单独提交「既有已交付工作」（`4b1d68a`，22 文件），
    再叠加提交阶段 5（`ac3c284`，19 文件）。
    **既有工作完整保留、未丢弃、未与阶段 5 混入同一提交。**
  - 两个仓库均**未推送远程**；`rokit-platform` 侧提交 `50208b5`。
- **当前工作区**：`git status` 中**无任何已跟踪文件的未提交修改**；
  剩余条目全部是**未跟踪**的既有文件（`Reports/`、`handoff/`、`wip/`、`.bs3-tmp/`、
  `_*.js`/`_*.ps1`/`_*.py` 临时脚本、`__pycache__/`、`.vite/` 等）
  —— 这些**不属于**阶段 5，**保持未跟踪不动**。
- 未跟踪但**必须保留**（既有）：`electron/manual-video-cleanup.js`、`electron/target-window-activate.js`、
  `electron/wechat-credential-store.js`、`tests/manual-video-cleanup.test.js`、
  `tests/target-app-recording.test.js`、`tests/target-window-activate.test.js`、
  `tests/rokit-self-recording.test.js`、`tests/wechat-credential-store.test.js`、
  `tests/wechat-credential-store-integration.test.js`、`tests/safestorage-api-contract.test.js`、
  `tests/work-deletion-dashboard.test.js`、`tests/works-stats-async.test.js`、
  `AGENTS.md`、`.claude/`、`.bs3-tmp/`
- ⚠️ 阶段 5 期间 `store.js` 的 `CURRENT_VERSION` 由 12 升到 **13**（新增
  `publish_event_queue` 表）⇒ 6 个既有测试文件里的 `toBe(12)` 版本断言已相应更新
  （**加强**而非弱化：`plan-stage-persistence` 另加了 v13 表结构与「不含作品内容列」的断言）。

---

## 7. 关键路径与注意事项（恢复工作必读）

| # | 项 | 说明 |
|---|---|---|
| P-1 | **视频清理的真实目录** | `<userData>/videos/`（保留的录屏）、`<userData>/saved-videos/`（保存的成品）。本机 `userData` = `ai-launch-master/.userdata/`；实测 `saved-videos/` 存在且为空，`videos/` **尚不存在**（只有用户点「保留录屏」才创建，主进程按白名单构造） |
| P-2 | **独立验收脚本**（本机已有，可直接跑） | `node .bs3-tmp/m3-verify-ui-consolidation.cjs`（72 项）· `m3-verify-ui-e2e.cjs`（48 项）· `m3-verify-open-folder.cjs`（27 项）· `m3-guard-backend-assertions.cjs`（207 指纹）· `m3-verify-m41.js`（14/14）· **`m3-verify-target-recording.cjs`（T-0 录屏目标基线 66/66）** · **`m3-verify-target-activate.cjs`（T-0a 自动激活基线 77/77）** · **`m3-verify-wechat-cred-store.cjs`（T-0d 公众号凭据 30/30；★须用 Electron 二进制跑：`$env:ELECTRON_RUN_AS_NODE='1'; & ".\node_modules\electron\dist\electron.exe" <script>`，因 `better-sqlite3` 在系统 Node 下 ABI 不匹配）** · **`m3-verify-safestorage-backend.cjs`（T-0d DPAPI 后端实测）** · **`m3-verify-wechat-appsecret-ui.cjs`（T-0d AppSecret 输入框 UI 安全核查 23/23）** · **`m3-verify-rokit-self-recording.cjs`（T-0e 录屏可选 Rokit 自身 22/22）** |
| P-3 | **测试基线** | 手动清理 44/44；M4-1 121/121；自动清理 46/46；字幕 11/11；**四文件合计 222/222**；录屏相关 119/119；全量 **3772 通过 / 67 失败 / 3843（4 skipped）**（T-0a 后实测；67 条失败 = `store` 23 + `store-patch` 7（better-sqlite3 ABI，L-5）+ publisher/oauth/scheduler 等既有） |
| P-3b | **测试基线（2026-12-18 最新，T-0b/T-0c/T-0d/T-0e 后）** | 全量 **154 文件（11 失败 / 143 通过）｜3991 用例（66 失败 / 3921 通过 / 4 skipped）｜Errors 1**（T-0e 后实测；用例数 3958→3991，新增 33 条录屏测试）。**66 条既有失败分布（不得变化）**：`store.test.js` 23 ｜ `xiaohongshu-publisher` 18 ｜ `oauth-browser-launch` 7 ｜ `store-patch` 7 ｜ `producthunt-publisher` 3 ｜ `work-detail-new-work-reset` 3 ｜ `plan-scheduler-lifecycle` 1 ｜ `plan-simulation-safety` 1 ｜ `voice-engine-pages` 1 ｜ `works-multi-storage` 1 ｜ `youtube-final-video-publish` 1 |
| P-4 | **M3 → M4 通信** | OpenCode 本机 HTTP API（桌面应用启动时分配端口；从 `~/AppData/Roaming/ai.opencode.desktop/logs/*/main.log` 的 `url:` 读取；鉴权 `~/.config/opencode/service.json` 的 `password` + Basic）。端点与状态语义见数据中心 `collaboration/registry/M4-SESSION-BINDING-REGISTRY.json`；客户端 `C:\AgentHubData\system\tools\m4-session-client.cjs` |
| P-5 | **踩过的坑**（勿重犯） | ① 判"正在运行"要用 `GET /api/session/active`，**不能**用 `time.busy`（历史时间戳）② 消息列表**倒序**且结构为扁平 `{id,type,content:[{type,text}]}`，**无** `parts` ③ PowerShell 内联 `node -e` 易被引号转义破坏 ⇒ 长脚本写 `.cjs` 文件执行 ④ `>` 重定向会写 UTF-16LE ⇒ 校验类脚本用 node 写盘 ⑤ JS 注释里出现 `/*` 会提前闭合 ⑥ **Electron 在本机无法启动**（退出码 `-2147483645`，与任何改动无关 —— 已用最小无关主进程复现）⇒ 真机验证需人工；改用 PowerShell + Win32 侧实测 ⑦ **PowerShell here-string `@"`…"@` 在 `-File` 模式下会解析失败** ⇒ 用 `$code = @'…'@` + `Add-Type -TypeDefinition $code` ⑧ ★ **vitest 里 `vi.mock('electron')` 无效** —— node_modules 的 `electron` 包只是导出「exe 路径字符串」的壳，被 vitest externalize，`server.deps.inline:['electron']` 也无效 ⇒ 测 safeStorage 必须走**显式注入**（模块暴露 `setSafeStorage()` / `setSecrets()`）⑨ ★ `vi.mock` 工厂被**提升**到文件顶部 ⇒ 工厂闭包捕获的状态必须用 `vi.hoisted()` 声明，否则撞 const TDZ（表现为「mock 永远拿到 undefined」）⑩ ★ Electron Node 模式（`ELECTRON_RUN_AS_NODE=1`）**不能写 `%TEMP%`**（EPERM）但可写工作区 ⇒ 隔离目录放 `.bs3-tmp/` |
| P-6 | **PowerShell `>` 重定向陷阱** | `git diff > file` 得 UTF-16LE，后续 node 读取会出错 ⇒ 用 `node -e` 写盘或 `Out-File -Encoding utf8` |
| P-7 | 常用命令 | `cd ai-launch-master; npx vitest run tests/<file> --reporter=dot`（★ vitest 5 已移除 `basic` reporter）· `node --check electron/<file>.js` · `node C:\workspace\AGENTHUB\scripts\check-datacenter.mjs`（只读） |
| **P-16** | ★ **发布成功统计事件链路（v1.32 / T-0h）** | 客户端：`electron/publish-event-queue.js`（本地队列，SQLite `publish_event_queue` 表，v13 迁移）· `electron/publish-event-emitter.js`（事件发射 + 关联键派生）· `electron/publish-event-reporter.js`（批量上报 + 指数退避 + single-flight + 补传）<br>服务端：`rokit-platform/server/src/modules/stats/`（`POST /api/v1/stats/publish-events`）+ `publish_events` 表（唯一索引 `(user_id,event_id)`）<br>★ **队列 API 永不抛异常**（统计故障不影响发布结果，见 D-26）<br>★ **`account-session.onStatusChange` 是多监听器**（D-25）<br>★ 独立验收脚本：**`.bs3-tmp/m3-verify-stage5-store.cjs`（31/31 存储层）** 与 **`.bs3-tmp/m3-verify-stage5-accept.cjs`（39/39 全链路，须先启动 Rokit Server）** —— 两者都**须用 Electron 二进制**跑（better-sqlite3 ABI，见 P-5 ⑧）<br>★ 真实 HTTP 端到端测试：`tests/publish-event-e2e.test.js`（9 项，服务未启动时**跳过**而非失败） |
| **P-18** | ★ **阶段 7 运营统计与管理链路（v1.34 / T-0j）** | 客户端：`electron/stat-consent.js`（授权状态，本地持久化 + 服务端对齐；**默认关闭**）· `electron/tag-stats.js`（标签事件上报；**未授权 ⇒ 根本不发请求**）· `electron/stage7-ipc.js`（4 个通道）· `renderer-utils/settings-stats-panel.js`（设置页「统计与隐私」分区）<br>服务端：`server/src/modules/stats/analytics-service.ts`（四个统计聚合）· `server/src/modules/stats/consent-service.ts` · `server/src/modules/system/service.ts`（公告 + 版本）· `server/src/modules/system/{user-routes,admin-routes}.ts`<br>Admin：`admin/src/views/{StatisticsView,AuditLogsView,AnnouncementsView,ClientVersionsView,SystemHealthView}.vue`<br>★ **平台统计直接读阶段 5 的 `publish_events`**（D-32）—— 不重新实现采集<br>★ **公告复用阶段 6 的消息投递机制**（D-33）—— 用户端现有消息中心即可看到<br>★ 独立验收脚本：**`.bs3-tmp/m3-verify-stage7-e2e.cjs`（32/32 全链路，须先启动 Rokit Server）**<br>★ 新增测试：客户端 `tests/stage7-statistics.test.js`（25）· 服务端 `tests/stage7-operations.integration.test.ts`（44）· Admin `src/views/stage7-operations.test.ts`（17） |
| **P-11** | ⚠️ **行尾陷阱（2026-12-18 T-0f 实测踩坑，必读）** | 本仓库 `core.autocrlf=true` ⇒ **git stash push/pop 会把工作区文件重新检出为 CRLF**。而用户原始未提交状态是 **LF**（用 LF 编辑器改的）。`tests/p02-delete-side-fail-open.test.js` 的「O1-T6 函数首行逐字不变」断言**依赖 LF**（CRLF 时 `lines[0]` 带 `\r` ⇒ 失败）⇒ **一次 stash 往返就会让基线凭空多出 1 条失败**（67 vs 66），且 `git diff --stat` 会出现「整文件重写」（694 insertions / 29 deletions 而非实际改动行数）。**规避**：① 在本仓库**尽量不用 `git stash`**（改用 `git worktree add` 到临时目录做对照实验）；② 若已用 stash，先把受影响文件转回 LF（`fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n')`）再跑测试；③ 判定「是否我引入的回归」时，**必须对照 `git diff --stat` 的增删行数是否与实际改动相符** |
| **P-12** | ⚠️ **Electron GUI 在本机启动 —— 根因已查明，代码侧已修复（2026-12-26 更新）** | 退出码 `-2147483645`（`0x80000003`）= **Chromium 沙箱与「提权 + High 完整性级别」会话不兼容**。**不是** GPU 问题（`--disable-gpu` 等全部无效），**不是**项目代码问题（最小无关主进程同样复现）。<br>★ **代码侧阻塞已修复**（`857897d`）：`feedback:list` 通道重复注册（旧 `feedback-ipc.js` vs 阶段 6 `message-ipc.js`）⇒ 旧通道改名到 `feedback:legacy-ai:*`；新增 `.gitattributes` 固定 LF（消除 `p02` 用例的行尾敏感失败）。<br>★ **真实目录启动已验证**（2026-12-26）：5 进程、`Rokit 已启动，版本 0.1.5`、无 `second handler` / `uncaughtException` / store 错误。<br>★ **仍需环境配合**：**非提权会话**运行（则无需任何参数）；提权会话须加 `--no-sandbox`（Chromium 沙箱在提权下不可用，且单实例锁的符号链接权限也不可用）。<br>⇒ **A-1～A-8 实机点检项状态由「环境限制未完成」改为「待执行（代码已就绪）」**。 |
| **P-13** | Rokit 账号模块（v1.30 / T-0f） | `electron/account-credential-store.js`（safeStorage 密文存 Access/Refresh Token；**解密只在 Main 内**；safeStorage 不可用⇒明确失败不降级明文）· `electron/account-api.js`（API 地址**配置化**，默认 `http://127.0.0.1:3001`；错误码→kind 映射）· `electron/account-session.js`（登录/注册/退出/**刷新 single-flight**；会话失效⇒清凭据；**平台不可达⇒保留凭据不登出**）· `electron/account-ipc.js`（7 个 `account:*` 通道，**无任何读凭据通道**）· `renderer-utils/account-panel.js`（设置页账号分区）<br>★ **刷新必须 single-flight** —— 平台 Refresh Token 是**轮换**的，重复刷新会被判**重放**并吊销整条会话链<br>★ 平台 Access Token 是 JWT，同一秒内刷新会签出**字节相同**的 Token（正常行为，**不可**断言 accessToken 变化） |
| **P-14** | 发布权限闸门（v1.31 / T-0g） | `electron/publish-permission.js`（闸门核心：登录态→Token 刷新→服务端校验→**不可验证即拒绝**；权限缓存 60s，带 userId+permission 双重校验）· `electron/publish-permission-map.js`（13 平台 → 13 个 `publish.*` 权限代码，**唯一映射源**）· `electron/publish-permission-bridge.js`（globalThis 桥接，见 P-15）<br>★ **实际有 9 个独立发布执行根**，只给 `pubExec()` 加检查**不够** —— 计划任务调度器会**直接调用**发布函数（不经 IPC）<br>★ 定时发布每次真实执行前用 `skipCache:true` **强制重验**（任务可能排队很久，期间权限可能已被撤销）<br>★ 平台侧权限定义已补齐到 13 个 `publish.*`（`rokit-platform/server/scripts/seed.ts`） |
| **P-15** | ⚠️ **源码提取式测试与「函数内 require/globalThis 标识符」冲突** | 项目有一批测试用 `new Function` 把**单个函数**从 main.js 源码里抠出来单独执行（`tests/youtube-final-video-publish.test.js`、`tests/xiaohongshu-publisher.test.js` 等）。那种上下文里**没有 `require`**、**没有 main.js 的模块级变量** ⇒ 函数体内直接 `require('...')` 或引用裸模块变量都会 `ReferenceError`。**解法**：把跨模块能力挂到 `globalThis`（本项目用 `__rokitPublishGate` / `__rokitPublishDeniedResult` 桥接），并在调用点做 `typeof` 守卫 + fail-closed 默认值；测试侧显式装替身（见 `installPermissiveGate()`）。<br>★ 副作用：这类测试的**失败会级联**（一个 `ReferenceError` 会让同文件后续多个用例一起挂）⇒ 看到「某文件失败数突然变多」要先查**第一个**失败的真实原因 |
| P-8 | **作品 / 发布记录 / 看板的真实数据关系**（T-0c 实测，后续勿重新推导） | ① `store.deleteWork()`（`electron/store.js:1577`）**物理删除**作品行 + 级联删 `plan_stages`/`plan_tasks` + 自身 `finalVideo:` 映射；**不删** `pubs`（既有裁定 U-A/Q1）。② 发布历史独立于作品生命周期 ⇒ 删作品后**总发布次数 / 各渠道发布次数 / 最近发布保持不变**（正确行为，非 bug）；**只有「首发作品数」与作品趋势减少**。③ 看板无持久化汇总表，`state.kpis` 只是**内存缓存快照**；全部指标从 `state.works` / `state.pubLog` 实时计算 ⇒ 删作品后必须**显式 `renderDash()`** 才刷新（`index.html:24766`）。④ 已删作品在发布详情页/看板记录表显示「作品已删除」，**不渲染可点击链接**，且**不加 `work_deleted` 列**（Q1 禁止） |
| P-9 | **视频引用的四类来源**（`electron/store.js:203-208`） | `mapping`（`settings_kv`/`finalVideo:<workId>`）｜`plan`（`plan_stages.copy[平台].videoPath` + `plan_tasks`）｜`pubs`（`pubs.video_path`）｜`active`（`video-source.listInternalAssets()`）。**统一枚举入口 = `store.collectAssetReferences()`**（`store.js:4228`）⇒ 返回 `{references[], unconfirmed, error, sourcesComplete}`。`store.assessFinalVideoCleanup()`（`store.js:4379`）是其上层闸门 |
| P-10 | **★ `sourcesComplete` 恒为 false（重要）** | `pubs.video_path` 列**不存在**（`store.js:533` 那个 `video_path TEXT PRIMARY KEY` 属于 `asset_locks` 表，不是 pubs）⇒ `available.pubs=false`；`active` 需调用方注入 `opts.listInternalAssets`（`main.js:80` 有现成写法）⇒ `sourcesComplete` 恒 false。⇒ **在「显式用户删除」链路中不可用 `sourcesComplete===false` 作保留条件**（会让视频永远删不掉）；正确判据是 `unconfirmed===true`/`error` 非空 + plan/pubs/active **实际命中引用**。这与 `assessFinalVideoCleanup`（**自动清理**链路，`sourcesComplete` 是硬闸门）语义不同，勿照搬 |
| **P-17** | ★ **测试基线（2026-12-25 T-0j 后实测）** | 全量 **169 文件（12 失败 / 157 通过）｜4279 用例（67 失败 / 4254 通过 / 4 skipped）** —— **66 条基线失败分布与既有基线逐文件完全一致，0 新增**；第 67 条 = `plan-scheduler.test.js` S6 的**既有缺陷**（见 L-18，已在 `c591941` 复现，`plan-scheduler.js` 逐字节未改 ⇒ **非本阶段引入**）：<br>`store.test.js` 23 ｜ `xiaohongshu-publisher` 18 ｜ `oauth-browser-launch` 7 ｜ `store-patch` 7 ｜ `producthunt-publisher` 3 ｜ `work-detail-new-work-reset` 3 ｜ `plan-scheduler-lifecycle` 1 ｜ `plan-simulation-safety` 1 ｜ `voice-engine-pages` 1 ｜ `works-multi-storage` 1 ｜ `youtube-final-video-publish` 1 ｜（+ `plan-scheduler.test.js` 1，既有，见 L-18）<br>★ 阶段 5 用例 69 项 ｜ 阶段 6 用例 99 项 ｜ **阶段 7 用例 86 项**（客户端 25 + 服务端 44 + Admin 17）<br>★ 服务端 `rokit-platform/server`：**8 文件 / 191 用例全绿**（阶段 2 的 109 + 阶段 6 的 38 + 阶段 7 的 44）<br>★ Admin `rokit-platform/admin`：**2 文件 / 28 用例全绿**（阶段 6 的 11 + 阶段 7 的 17）<br>★ **阶段 6 / 阶段 7 净回归均为 0 条** |

---

## 8. 本检查点的维护规则

1. 只保留**恢复工作所需的最小充分信息**；详细过程 / 测试数据 / 工具清单 / 逐项验收证据 → 独立报告。
2. 写入前**先检查是否已有对应记录**，避免重复追加。
3. 每次更新时**同步压缩**已过时的历史内容（历史细节移入 `Reports/`）。
4. **不得为精简而删除唯一存在的历史信息** —— 无报告支撑的内容先归档再移除。
5. **目标 ≤ 300 行 / ≤ 5k token**；超出时优先检查是否混入了应归档的详细资料。
6. 工具输出过滤后再入上下文；长日志留文件、报告路径、按需读取。
7. 详情见全局 `m3-coordinator.md` 的「上下文与工具调用效率」章节。

---

*归档细节：`Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md`（本文件 2026-12-17 精简前的完整历史原文备份：`.claude/checkpoint.md.bak-20260717-precision`）。*
