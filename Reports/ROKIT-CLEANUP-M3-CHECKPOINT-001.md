# ROKIT-CLEANUP-M3-CHECKPOINT-001 · 清理功能开发检查点

- 更新时间：2026-12-15 18:45
- 会话：`rokit-dd`（M3 协调） / `rokit-a9`（M4 实施员，用户已在该会话确认）
- 关联方案：`Reports/ROKIT-MANUAL-CLEANUP-M3-RESUME-PLAN-001.md`

---

## 1. 目标

正式启动 Rokit 设置中的「手动清理」功能开发。清理范围（用户裁定）：**临时缓存层 + `saved-videos/`**。

## 2. 已完成

| # | 事项 | 产出 |
|---|---|---|
| 1 | 四路并行只读调查（历史报告线 / 生产代码线 / 媒体文件存储线 / 测试与 Git 线） | 结论已并入方案报告 |
| 2 | M3 亲读 `ROKIT-CLEANUP-PROGRESS-AUDIT-001.md` §A/§C/§D.7/§E/§F/§G/§I/§J | 确认「final 组恒删不掉」为**受控中间态**，非缺陷 |
| 3 | M3 亲读 `electron/paths.js` 全文、`electron/store.js` 关键段（`:3990-4110`、`:2200-2270`、`:2320-2480`）、`electron/caption-burn.js` 命名规则 | 建立媒体实体模型与 stamp 关联事实 |
| 4 | O-3 专项根因分析（M3 亲自执行，第三调查 agent 被自动审批拦截） | `Reports/ROKIT-CLEANUP-S3-O3-ROOT-CAUSE-ANALYSIS-READONLY-001.md` |
| 5 | O-2 专项根因分析（调查 agent + M3 逐行复核） | `Reports/ROKIT-CLEANUP-S3-O2-ROOT-CAUSE-ANALYSIS-READONLY-001.md` |
| 6 | O-1 专项根因分析（调查 agent + M3 逐行复核） | `Reports/ROKIT-CLEANUP-S3-O1-ROOT-CAUSE-ANALYSIS-READONLY-001.md` |
| 7 | 制定接续方案（8 阶段路线 + 硬顺序红线） | `Reports/ROKIT-MANUAL-CLEANUP-M3-RESUME-PLAN-001.md` |
| 8 | 验证测试可执行性 | `npx vitest run tests/video-cache-cleanup.test.js` → **96/96 通过**（630ms） |
| 9 | **建立清理回归基线**（此前仓库无完整基线记录） | 8 文件 / **259 用例全绿**（5.22s） |
| 10 | 派发 M4-1（字幕与关联资源清理） | SendMessage `b5d5c06d-5e33-4dc5-904f-cb3aea25621e` |
| 11 | 派发 M4-4（引用枚举完整性修复） | SendMessage `9a5fccb8-30cf-42ca-9e41-220a5f40d588` |

## 3. 进行中的操作

| # | 事项 | 状态 |
|---|---|---|
| A | **M4-1 实施**（M4 会话 `rokit-a9`） | 任务书已入队该会话收件箱，**等待执行** |
| B | **M4-4 实施**（M4 会话 `rokit-a9`） | 任务书已入队该会话收件箱，与 M4-1 文件范围不相交 |

> ⚠️ **阻塞提示**：`rokit-a9` 运行在 **prompting 模式**，跨会话消息需该会话被触发才会执行。**需用户在 `rokit-a9` 会话确认后 M4 才会真正开工。**

## 4. 未完成

- M4-1 实施与复核（字幕与关联资源清理）
- M4-2 `savedVideo:` 标记 + `saved-videos/` 组
- M4-4 实施与复核（O-1 / O-1b / O-2 / O-3 / 缺口 B）
- M4-5 P1-4 活动资产接线
- M4-6 P1-2 `pubs.video_path` 落列 + 停止级联删除
- M4-7 P1-3 正则单一真源
- M4-8 全量回归 + 独立复核 + 最终交付报告

## 4.1 三项 O 分析的核心结论（已落盘，M3 已复核）

| 项 | 定性 | 修法要点 | 关键风险 |
|---|---|---|---|
| **O-1** mapping 源非法行 | **无条件缺陷**（不存在合法的空 mapping 行，`main.js:2196`） | `store.js:4168-4174`：`String()` 前做类型检查 + trim 检查 ⇒ `unconfirmed=true` | 低 |
| **O-1b** active 源空 filePath | 无条件缺陷 | `store.js:4243-4244`：`continue` ⇒ `unconfirmed=true` | 低 |
| **O-2** plan 源 copy 列损坏 | **条件缺陷** | `_collectPlanVideoReferences` 改读 `_planStagesRawAll()`（`:2056`，**至今无生产调用方**）+ `_planParseJsonSafe()`（`:1879`，**只用于写入侧**）按 reason 分级 | 中（漏检整块多平台快照，≤3 条/行，且全库扫描跨作品） |
| **O-3** plan 源 platforms 列 | **条件缺陷**（合法空 platforms 常见） | 判据必须是 **live 任务行存在性**，不是「platforms 是否为空」 | **用错判据 ⇒ 永久卡死 `sourcesComplete`，比不修更糟** |
| **缺口 B** | `norm('')` → cwd | `store.js:4155`/`:4306` 空串直接返回 `''` | 中 |

**结构性根因（M3 已 grep 核实）**：写侧已有 reason 级校验（`:2234`/`:2329`/`:4486`/`:4553`），**读侧完全没有**；`_planStagesRawAll()` 注释 `:2051` 明写「O-3 全库扫描专用」—— 即为本次修复预留的钩子，一直未接。
**M3 额外发现的内部不一致**：`collectAssetReferences` 同一函数内，pubs 源对空路径 fail-closed（`:4210-4214`），mapping 源（`:4171`）与 active 源（`:4244`）却是 fail-open。

## 5. 关键技术决策

| # | 决策 | 依据 |
|---|---|---|
| D-1 | **不重建已有功能**：手动清理的 UI/后端/IPC/测试均已存在，只做增量 | 用户「不要重复搭建已有功能」 |
| D-2 | **字幕关联 = 同 stamp 精确匹配**（`sub-<stamp>.ass` / `frz-<stamp>-*` ↔ `final-<stamp>.mp4`） | `caption-burn.js:293-325`，无字段无表无映射，stamp 是唯一关联手段 |
| D-3 | **`temp/voices/voice-*.wav` 手动侧不重复实现** | 已被自动清理 `ai-voice-cleanup.js:99-127` 的 `voice-*.wav` 模式覆盖；用户要求「两套机制不混淆」 |
| D-4 | **新增扫描面只能落在已有白名单根 `temp/videos/final`**，不新增白名单根 | 渲染层不能传目录/绝对路径（`video-cache-cleanup.js:155-161`） |
| D-5 | **O-3 修复判据 = live task 行存在性**，不是「platforms 是否为空」 | 空 platforms + 历史残留是**已文档化的合法形态**（`store.js:4036-4039`）；用错判据会永久卡死 `sourcesComplete` |
| D-6 | **P1-2 必须排在最后** | `GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md:711`：G-1~G-5 全通过前，P1-2 不得进入可能使 `sourcesComplete` 变 true 的实施阶段 |
| D-7 | **禁止由 `references.length===0` 推导 `referenceSourcesComplete`** | S2-B §7.0.2 硬红线，`store.js:4280-4281`/`:4399-4402` 已兑现 |
| D-8 | 本轮**不做**：P3 系列、P2-1、周期回收、孤儿 sidecar 清理 | 依赖 U-A 裁定 / 超出本轮范围 / 首版范围外 |
| D-9 | **P1-2 必须同时定义 `pubs.video_path` 的空值语义**，否则该阶段达不到解封目的 | `store.js:4210-4214` 空值 ⇒ `unconfirmed=true` ⇒ 每条 legacy 行都会压死 `sourcesComplete` |
| D-10 | **`pubs.video_path` 空值 = 「本记录没有本地视频」**（与 plan 来源同族），**非法非空值才 fail-closed**；与 mapping 来源（空值即损坏）分族 | `store.js:4039` plan 空 videoPath 合法 vs `main.js:2196` mapping 空值非法 |
| D-11 | P1-2 迁移时做 **best-effort 回填**：`video_path` ← 该作品的 `finalVideo:` 映射（过保护方向） | 避免 legacy 行成为静默漏检（O 系列同类风险） |

## 5.1 本轮新增的订正与发现（M3 亲自核实）

| # | 内容 | 证据 |
|---|---|---|
| **N-1** | **新阻断点**：P1-2 按既有报告实施后 **final 组仍解封不了** —— `store.js:4210-4214` 的空值规则会让每条 legacy pubs 行置 `unconfirmed=true` | `Reports/ROKIT-CLEANUP-S3-P1-2-DESIGN-REVISION-001.md` |
| **N-2** | **审计 G-11 已过时**：「删除作品级联删除 pubs」**已在 HEAD `30d67d0` 修复** | `store.js:1560-1592`；`git log -S "不随作品级联删除"` ⇒ `30d67d0` |
| **N-3** | **审计 `store.js:4142` 的「P1-2 落列后自动生效」不准确**：落列只让来源「可用」，不解决空值规则 | 同 N-1 |
| **N-4** | **读侧 `row.video_path` 早已实现**（`store.js:4209`）⇒ P1-2 真实缺口只剩「加列 + 写入穿线 + 空值语义」 | `store.js:4209` |
| **N-5** | `addPub` 的 INSERT（`:1678`）与 UPDATE（`:1643`）均为**显式字段列表** ⇒ `video_path` 不加进去会被丢弃，且状态更新会把已有值洗空 | `store.js:1604-1704` |
| **N-6** | 计划执行器在发布时**已持有** `finalVideoPath`（快照优先 → `finalVideo:` 映射回退）⇒ 可直接写入 `pubs.video_path` | `plan-github-executor.js:389-401` |
| **N-7** | `finalVideo:` 映射白名单只有 `temp/videos/final` 与 `work-videos` ⇒ **`saved-videos/` 从不被任何映射引用** | `main.js:2135-2136` |
| **N-8** | `saved-videos/` **唯一**写入方 = `caption:save-final`（`video-source.js:587`）⇒ `savedVideo:` 标记写入点唯一 | `video-source.js:531-601`；`index.html:15031-15048` |

## 5.2 M3 独立验证脚本（不依赖 M4 自报结果）

`.bs3-tmp/m3-verify-m41.js` —— 直接驱动**真实生产模块** `electron/video-cache-cleanup.js`，在 `os.tmpdir()` 隔离目录中验证「成品 + 关联字幕 + 关联静帧 + 孤儿字幕」的真实删除行为。

**改造前基线（2026-12-15，M4-1 落地前）：7/13 通过**
- 分组键 = `["recorder","final"]`（无字幕分组）
- `removedCount = 1`（只删成品视频本身）
- 关联字幕 `subA.ass`、关联静帧 `frzA-0.png` **残留**
- 孤儿字幕 `subC.ass` **删不掉**

⇒ **M4-1 落地后同一脚本必须达到 13/13**，方视为通过。这是与 M4 自报测试相互独立的验收证据。

## 6. 授权边界

**已授权**：项目源码、测试、配置、文档的常规修改；常规测试/构建/调试/修复；删除开发过程中的普通项目文件。

**需单独确认**（本轮均未做）：
- 删除真实用户数据或生产环境媒体文件
- 批量清理真实用户数据
- 正式发布
- Git 历史破坏性操作、提交与推送

**M4 额外限制**：`AUTH-M4-1-2026-12-15`；WRITE_FILES 仅 3 个文件（`video-cache-cleanup.js` / `index.html` / `tests/video-cache-cleanup.test.js`）；FORBIDDEN 含 `store.js`、自动侧两个模块、`paths.js`、`main.js`、`preload.js`、`Reports/**`、真实 userData/DB；Bash 仅授权执行 vitest 测试命令。

## 7. M3/M4 任务与通信状态

| 项 | 状态 |
|---|---|
| M4 角色绑定 | ✅ 用户已在 `rokit-a9` 会话直接确认其为 M4 实施员 |
| M4-1 任务书 | ✅ 已派发（msg `b5d5c06d`），含 AUTH/READ/WRITE/FORBIDDEN/目的/停止条件/报告格式 |
| M4 阶段边界 | 每阶段交付报告 → M3 独立复核 → 再派发下一阶段。**M4 不得自行进入 M4-2** |
| 首次派发被拦截 | ⚠️ 自动审批以「需先确认 peer 是本会话的 M4 worker」为由拦截一次；经 peer 回报用户已确认后重派成功 |
| 调查 agent 被拦截 | ⚠️ 第三个 O-3 调查 agent 以「超出授权的额外 agent」被拦；O-3 改由 M3 亲自分析 |

## 8. 问题与风险

| # | 问题 | 状态 |
|---|---|---|
| Q-1 | 历史文档（001/002/003/S1.5）的「已完成 / final 可删」结论**已被 L2-1 闸门推翻**，且行号全面漂移 | 已在方案 §7 记录，禁止复用其结论与行号 |
| Q-2 | `tests/video-cache-cleanup.test.js:93-100` 的 `eligibleVerdict()` 是恒 true 的 stub，钉不住「生产不可达」 | 已在 M4-1 任务书要求补真实场景用例（O3-T7） |
| Q-3 | `pubs.video_path` 落列会触及**发布记录与作品删除的级联语义**（Q1/R16/G-11） | M4-6 阶段单独处理，须独立复核 |
| Q-4 | `docs`/`Reports` 写入受限：`.claude/**` 被 deny，项目状态记录一律写 `Reports/` | 已遵守 |

## 9. 下一步

1. 等待 M4-1 交付报告 → M3 复核代码与测试结果 → 派发 M4-2。
2. 汇总 O-1 / O-2 调查结论，与 O-3 报告一起写出 M4-4 的实施依据。
3. 每阶段结束更新本检查点。

---

*本文件由 M3 维护。M4 只读不改。*
