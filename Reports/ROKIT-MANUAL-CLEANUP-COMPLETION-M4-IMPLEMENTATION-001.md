---
type: REPORT-IMPLEMENTATION
project: ROKIT
task: ROKIT-MANUAL-CLEANUP-COMPLETION-001
role: M4（程序员）
date: 2026-12-16
status: 实现完成，等待 M3 复核（未提交 / 未推送 / 未建分支）
taskbook: Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-M4-TASKBOOK-001.md
---

# Rokit · 手动清理（`saved-videos/` + `videos/`）M4 实现交付报告

> 交付范围严格限定在任务书授权内：**只清理 `<userData>/saved-videos/` 与 `<userData>/videos/` 两个固定目录**。
> 本报告写完即停，不自行进入 M4-4 / 自动清理 / 其它历史任务。

---

## 0. 结论摘要

| 项 | 结果 |
|---|---|
| 新模块 `electron/manual-video-cleanup.js` | 已建（910 行 / 32,164 B），安全内核**独立复制**，不 require、不修改 `video-cache-cleanup.js` |
| `store.js` 标记 API | 只增 3 个方法 + 键口径常量；引用判定逻辑**零改动** |
| `video-source.js` 标记写入点 | 仅 `caption:save-final` 复制 + 校验成功之后 |
| `main.js` IPC（3 通道）/ `preload.js` 窄 API（3 个） | 已加；purge **只接受 tokens** |
| `index.html` 设置分区 + UI 脚本块 | 纯追加（+476/−0），M4-1 的 `cfg-sec-cache` 一字未改 |
| 新测试套件 | `tests/manual-video-cleanup.test.js` **44/44 通过**（要求 ≥22） |
| 8 文件回归基线 | **284/284 通过**（与基线一致，无回退） |
| `m3-verify-m41.js` | **14/14**（M4-1 未回退） |
| 全量套件前后对比 | 失败条数 **66 → 66**（同一批 12 个文件）；通过 3685 → **3731**（+46 = 新套件 44 + caption 追加 2） |
| `node --check` ×5 | 全部 **exit 0** |
| ⚠ 需 M3 裁定 | M3 独立验收脚本 `.bs3-tmp/m3-verify-manual-cleanup.js` 结果 **76/79**；3 条失败全部是**脚本断言口径与磁盘事实/脚本自身目录复用冲突**，详见 §7 |

---

## 1. F-1 ~ F-11 逐项对照

| # | 项 | 实现位置（文件:行号） | 实现方式 | 测试用例 |
|---|---|---|---|---|
| F-1 | 扫描 | `electron/manual-video-cleanup.js:625` `scan()`；分组实现 `scanSavedVideos()` / `scanRetainedVideos()` | 重新扫描即作废该组旧 token（`invalidateGroupTokens`）；目录 `ENOENT` 按空处理，其它读取错误 ⇒ `error` 非空 + `ok:false`；子目录等非普通文件不进清单 | T1、T6、T19、T22、T22b、X14 |
| F-2 | 统计 | 同上；`emptyGroupStats()` / `finishItem()` | `totalCount/totalBytes/eligibleCount/eligibleBytes/protectedCount/protectedBytes` 全部按 `lstat` 实测值累加；非法文件名**计入统计**而非跳过 | T19（`totalBytes=15`、`eligibleBytes=15`、删除后重扫 `totalBytes=5`）、T2（`protectedCount`）、X1（整组 blocked 时 eligible 归零、protected 归 total） |
| F-3 | 文件列表（不含绝对路径） | `items[]` 结构：`newItem()`（仅 `name/group/size/mtimeMs/eligible/protected/reason/detail/token`）；`root` 恒为 `null` | 清单与统计里**没有任何绝对路径字段**；错误只回错误码（`errCode()`，`:136`） | X11（`g.root===null`；`JSON.stringify(scan)` 不含临时目录前缀） |
| F-4 | 用户选择 | `index.html:3949-4375` UI 块；`__cfgManualSelectedTokens()` | 每条可清理项渲染一个 checkbox（`createElement`，值只存 token）；受保护项渲染 🔒 + 原因，**不可勾选**；前端只累积 token | T17、X10 |
| F-5 | 删除前确认 | `index.html:4218` `cfgManualAskConfirm()` / `:4248` `cfgManualConfirmCancel()` | 确认框列出「即将删除 N 个文件，共 X」+ 逐个文件名；确认快照 `confirmTokens` 是**独立副本**；「取消」只清快照 + 隐藏框，**绝不调用 purge**；提交前再比对「当前选择 == 确认快照」 | **T17**（真实执行 UI 块：取消后 `purge` 调用次数 = 0；取消后再点确认仍为 0） |
| F-6 | 引用及保护检查 | `manual-video-cleanup.js:356` `checkReferences()`；标记 `:335` `checkMarker()`；sidecar 判定在 `scanRetainedVideos()` | 只认「明确确认有引用」为阻断；查询抛错 / 结果非对象 / `error` 非空 ⇒ `reference-check-failed`；零引用**不单独放行**，仍须通过标记/sidecar/命名 | T11、T11b（删除前复查）、T12、T12b、T12c |
| F-7 | 删除执行 | `manual-video-cleanup.js:643` `purge()` | 只接受 `{tokens: string[]}`；一次性消费；TTL 10 分钟；单批 ≤500；每次删除前**重新**跑 `verifyTargetInRoot` + `identityMatches` + 标记/sidecar + 引用复查 | T20、T21、X3、X4、X12 |
| F-8 | 删除进度 | `index.html:4268` `cfgManualConfirmOk()`（`__cfgManualBatch = 100`） | 每批 ≤100 token 提交，逐批写 `cfgManualProgress`「正在清理：已处理 X / N」，结束写「已处理 N / N」 | **X10**（250 个 → 3 批 100/100/50；进度文本 = `已处理 250 / 250`） |
| F-9 | 成功/失败反馈 | `purge()` 返回 `removedCount/skippedCount/failedCount/bytesFreed/items[]`；UI 结果区 `index.html:2509` | 失败项**逐条**列出「文件名 — 原因（码）— detail」；整批被拒（`too-many-tokens` 等）也记 failed，绝不伪装成功 | T16、T18、T19、T25、X13（结果区含 `失败 1 个` + `f000.mp4` + `delete-failed`） |
| F-10 | 数据库一致性 | `purge()` 末尾 `deleteMarker(key)`；`store.js:4099` `deleteSavedVideoMarkerByKey()` | 文件删除成功后同步删标记；标记删除失败 ⇒ `status:'failed'` + `reason:'marker-delete-failed'`，`failedCount` 递增 | **T23**（真实 store：删除后 `listSavedVideoMarkers().length===0`）、T16（deleteMarker 抛错） |
| F-11 | 异常处理（不泄露路径） | `errCode()`（`:136`）；`main.js` `manualCleanupErrCode()`；`purge/scan` 的 catch 分支 | 一律只回错误码（`EACCES` / `ENOENT` / `unknown-error` …），**绝不**把含绝对路径的 `err.message` 送到渲染层 | T22（`g.error` 不含 base 前缀）、X11、T12（扫描不抛异常） |

补充：`caption:save-final` 标记写入点 —— `electron/video-source.js:615`（复制 + 校验成功之后），注入通道 `:43-49` `setSavedVideoMarkerWriter`，导出 `:670`；测试 `tests/caption-save-final.test.js` 追加用例 **10 / 11**。

---

## 2. 安全保护机制逐条对照

### D-19 · 新建独立模块
- `electron/manual-video-cleanup.js:217` `createManualVideoCleanup(deps)`；导出 `:890`。
- `deps.roots` 缺任一 ⇒ **抛错**（`:225-227`）。
- `deps` 形状：`listSavedVideoMarkers` / `assessReferences` / `deleteMarker` / `openPath` / 可注入 `fs`、`crypto`、`now`（测试用）。
- 与 `video-cache-cleanup.js` **完全独立**：不 require、不改一行（G1/G2 由 M3 脚本验证通过）。

### D-20 · 文件名白名单
| 组 | 判据 | 实现 | 测试 |
|---|---|---|---|
| `savedVideos` | `*.mp4`（大小写不敏感，裸 `.mp4` 不算）+ **必须有** `savedVideo:` 标记且指纹一致 | `:170` `savedVideoNameOk()` / `:335` `checkMarker()` | T1~T5 |
| `retainedVideos` | `^[a-f0-9]{8,32}\.(webm\|mp4\|mov\|mkv)$` + **必须有**同名 `.meta.json` | `:177` `retainedNameOk()` / `:182` `isSidecarName()` | T6~T8 |
- 非法文件名 ⇒ `name-not-allowed`，**计入统计与展示**（T5 / T8）。

### D-21 · `savedVideo:` 标记机制
- 存储：复用 `settings_kv`（**不新增表**）；前缀常量 `store.js:193`，键函数 `:195`（`path.resolve` + win32 小写 + sha256 hex，与模块 `savedVideoMarkerKey()`（`:198`）**逐字节同口径**，由 T23/X7 交叉验证 `mk.key === MOD.savedVideoMarkerKey(f)`）。
- 值：JSON `{ path, bytes, mtimeMs, savedAt }`；`store.js:4055` `markSavedVideo()`、`store.js:4078` `listSavedVideoMarkers()`（返回 `[{key, path, bytes, mtimeMs}]`）、`store.js:4099` `deleteSavedVideoMarkerByKey()`。
- 值解析失败 / 路径为空 ⇒ **标记损坏**，`path:''`、`bytes:null`，调用方必须按 `marker-corrupt` 保护（T4、X7）。
- 唯一写入点：`video-source.js:615`（`caption:save-final` 复制成功并校验之后）；写失败**不影响保存结果**（caption 用例 11）。
- 删除：文件删除成功后 `deleteMarker(key)`；失败 ⇒ `failed` + `marker-delete-failed`（T16）。

### D-22 · `videos/` 身份保护
- sidecar 缺失 ⇒ `no-sidecar`（T7）。
- 删除顺序：**先主视频、成功后再删 sidecar**（`purge()` 内）；sidecar 删失败 ⇒ **整条 `status:'failed'` + `reason:'sidecar-delete-failed'` + detail「主视频已删除，sidecar 残留（码）」，`removedCount` 不加 1**（T25）。
- 孤儿 sidecar：**不单独删除**，只统计（`sidecarCount` / `orphanSidecarCount`）并展示（X2 断言孤儿文件清理后仍存在）。
- `ai-demo.js` **未修改**：D-22 的 sidecar 判据已足够（任务书允许省略）。

### D-23 · 引用保护
- 主进程注入（`main.js:101` `getManualCleanupService()`）：`store.collectAssetReferences(absPath, { managed: false })` 的**只读**包装。
- 判定：`references.length > 0` ⇒ `referenced`（阻断）；查询抛错 / 结果异常 / `error` 非空 ⇒ `reference-check-failed`；**零引用不据此放行**，继续走标记 / sidecar / 命名判据。
- `sourcesComplete` **未被翻转、也未被用于放行**（包装里只读不判；模块 `checkReferences()` 不读 `complete`）。
- 测试：T11、T11b（删除前复查引用变化）、T12、T12b、T12c。

### D-24 + §1 保护表
| 保护 | 实现位置 | 证据 |
|---|---|---|
| 路径保护（严格子目录 + realpath 复判 + 逐级组件非 symlink） | `manual-video-cleanup.js:60-167`（`normalizeAbs` / `pathKey` / `isInsideRoot` / `tryRealpath` / `safeLstat` / `checkPathComponents` / `verifyTargetInRoot`），**本文件内独立复制** | T14（token 篡改为根外路径 ⇒ `path-escape`，根外文件仍在）、T14b（`name-mismatch`） |
| 符号链接 | `:87` `safeLstat` + `verifyTargetInRoot`；扫描阶段 `collectCandidates` 标 `symlink` | T15（根内 symlink 指向根外 ⇒ `symlink`，外部文件仍在） |
| 非普通文件 / 子目录 | `collectCandidates()` 只收普通文件与符号链接；`verifyTargetInRoot` 复核 `isFile()` | X14（子目录不进清单、永不删除） |
| 身份复核（size + mtimeMs + ino 可用则必比） | `:110` `identityMatches()` / `:123` `snapshotOf()`；`purge()` 删除前再 `lstat` 一次 | T13（`changed-since-scan`）、T21 |
| token 化 | 内存 `Map`；`TOKEN_TTL_MS=10min`；一次性消费；`MAX_PURGE_TOKENS=500` | T20、T21、X3、X4、X12、X5（打开文件夹作废） |
| 权限保护（只接受 token） | `purge()` 首行只读 `o.tokens`；`main.js:6658` IPC 只透传 `tokens`；`preload.js:264` | X8（purge 段不含 `filePath` 参数；preload 行不含 `dryRun`） |
| DB 保护 | `purge()` 末尾同步删标记 | T16、T23 |
| Fail-closed | 扫描异常 ⇒ `error` + `ok:false`；标记来源不可用 / `deleteMarker` 未注入 ⇒ **整组禁止删除**（`blocked`） | T22、X1 |
| 排除目录零误删 | 根目录由 `paths.RELATIVE_DIRS` 固定；模块不接受任何目录参数 | **T9**（`work-videos/`、`temp/videos/recorder`、`temp/videos/final` 清理后仍存在）、T10（`paths.js` 无 `unlinked-videos`） |

---

## 3. 实际执行的命令与数字

```powershell
cd C:/workspace/rokit/ai-launch-master
node --check electron/manual-video-cleanup.js   # exit 0
node --check electron/store.js                  # exit 0
node --check electron/main.js                   # exit 0
node --check electron/preload.js                # exit 0
node --check electron/video-source.js           # exit 0
```

| 命令 | 基线（任务书 / 改动前） | 改动后实测 | 结论 |
|---|---|---|---|
| `npx vitest run tests/manual-video-cleanup.test.js` | —（新文件） | **44 passed / 0 failed**（1 file） | ✅ 要求 ≥22 |
| 8 文件回归（video-cache / video-temp / p03 / p11 / p02 / work-video-reclaim / ai-voice / pubs-survive） | **284 全绿** | **284 passed / 0 failed**（8 files） | ✅ 无回退 |
| `npx vitest run tests/caption-save-final.test.js` | 9 | **11 passed**（+2 追加，未减少/未弱化） | ✅ |
| `npx vitest run tests/manual-recording-retain.test.js` | 13 | **13 passed** | ✅ |
| `npx vitest run tests/paths.test.js` | 21 | **21 passed** | ✅ |
| `npx vitest run tests/cfg-nav-dom.test.js`（本次新增导航项受影响） | 11 | **11 passed** | ✅ |
| `node C:/workspace/rokit/.bs3-tmp/m3-verify-m41.js` | **14/14** | **14/14** | ✅ M4-1 未回退 |
| `npx vitest run tests/store.test.js` | 23 failed / 1 passed（既有 ABI 问题） | **23 failed / 1 passed** | ✅ 失败条数不变 |
| 全量 `npx vitest run` | **66 failed / 3685 passed / 4 skipped**（改动前实测，见 §3.1） | **66 failed / 3731 passed / 4 skipped**（146 files） | ✅ 失败条数与失败文件集合**完全一致**，通过 +46 |
| `node C:/workspace/rokit/.bs3-tmp/m3-verify-manual-cleanup.js` | — | **76/79**（A2 / A9 / C1 三条失败，见 §7） | ⚠ 需 M3 裁定 |

### 3.1 「改动前」对照是怎么取的（不采信自报）
- 任务书确认：本任务之前工作区只有 3 个未提交文件（`video-cache-cleanup.js`、`index.html`、`tests/video-cache-cleanup.test.js`），`main.js` / `preload.js` / `store.js` / `video-source.js` / `tests/caption-save-final.test.js` **零修改**。
- 因此在**临时目录**（`%LOCALAPPDATA%\Temp\opencode\before-check\ai-launch-master`，`node_modules` 用目录联接）构造「本任务之前」的副本：上述 5 个文件取 `git show HEAD:<path>`，删除本任务新增的 2 个文件，`index.html` 保留 M4-1 改动、仅剥掉本任务的 3 处插入（导航行 / 分区 / UI 脚本块）。
- 在该副本上跑全量：`Test Files 12 failed | 133 passed (145)`、`Tests 66 failed | 3685 passed | 4 skipped (3755)`；与改动后逐条比对，**失败文件集合与失败条数完全相同**（差异仅是耗时数字）。
- 另单独验证 `tests/render-flow.test.js`（套件级 SyntaxError）：把 `index.html` 里的手动清理代码整段剥离后**同样失败**，证明与本任务无关。

---

## 4. `node --check` 结果

| 文件 | exit code |
|---|---|
| `electron/manual-video-cleanup.js` | **0** |
| `electron/store.js` | **0** |
| `electron/main.js` | **0** |
| `electron/preload.js` | **0** |
| `electron/video-source.js` | **0** |

---

## 5. 已知局限 / 未覆盖情形（如实声明，不夸大）

1. **TOCTOU 窗口**：路径校验与 `unlinkSync` 之间仍有窗口；实现把最后一次 `lstat` 紧邻 `unlink` 并复核 size/mtime/ino 以压缩窗口，但**不声称彻底消除**并发替换风险。
2. **孤儿 sidecar 不清理**：首版只统计展示（`orphanSidecarCount`），不删除。
3. **`sourcesComplete` 恒为 false**（`available.pubs` / `available.active` 未接入）：因此本功能**永远无法给出「已确认无引用」**结论；删除放行依赖的是「标记 / sidecar / 命名 + 明确无引用 + 查询无错误」这一组合，而不是引用完整性。本任务未翻转该标志（G-8）。
4. **标记写入依赖注入**：`setSavedVideoMarkerWriter` 由 `main.js` 注入；未注入或 DB 不可用时保存照常成功，但该文件在手动清理中因 `no-marker` **永久受保护**（fail-closed 的预期代价，未做补救路径）。
5. **符号链接创建受环境限制**：T15 在不允许创建 symlink 的环境会 `return` 跳过该断言（不放宽任何保护）。
6. **Windows 文件锁**：`purge` 单文件 `EPERM` 记 `delete-failed`，不重试。
7. **未做 UI 真机验证**：UI 行为用「源码块 + jsdom-free DOM stub 真实执行」验证（T17 / X10 / X13），**未**在真实 Electron 窗口里点过。
8. **首版不清理 `saved-videos/` 里的非 `.mp4` 文件**：只标记 `name-not-allowed` 并展示，永不删除。

---

## 6. 授权边界遵守声明

### 6.1 实际改动文件清单（全部在授权内）
| 文件 | 改动 | 授权依据 |
|---|---|---|
| `ai-launch-master/electron/manual-video-cleanup.js` | **新建**（910 行） | WRITE_FILES |
| `ai-launch-master/electron/store.js` | **+83/−1**（新增标记常量/键函数 + `markSavedVideo` / `listSavedVideoMarkers` / `deleteSavedVideoMarkerByKey`；唯一删除行是 `module.exports` 单行→多行） | WRITE_FILES（仅新增标记 API） |
| `ai-launch-master/electron/video-source.js` | **+26/−1**（注入通道 + `caption:save-final` 成功后写标记；唯一删除行是 `module.exports`） | WRITE_FILES |
| `ai-launch-master/electron/main.js` | **+135/−0**（服务工厂 + 3 个 IPC 通道 + 标记写入器注入） | WRITE_FILES（仅新增 IPC 段） |
| `ai-launch-master/electron/preload.js` | **+10/−0**（3 个窄 API） | WRITE_FILES |
| `ai-launch-master/index.html` | **+595/−16**（本任务部分 **+476/−0**：导航项 + 设置分区 + UI 脚本块） | WRITE_FILES（仅新增分区，追加） |
| `ai-launch-master/tests/manual-video-cleanup.test.js` | **新建**（981 行 / 44 用例） | WRITE_FILES（测试） |
| `ai-launch-master/tests/caption-save-final.test.js` | **+43/−0**（追加用例 10 / 11） | WRITE_FILES（测试，可追加） |

### 6.2 `git diff --numstat`（工作区实测）
```
135	0	ai-launch-master/electron/main.js
10	0	ai-launch-master/electron/preload.js
83	1	ai-launch-master/electron/store.js
376	31	ai-launch-master/electron/video-cache-cleanup.js   ← M4-1，未触碰
26	1	ai-launch-master/electron/video-source.js
595	16	ai-launch-master/index.html                        ← M4-1 基线 +119/−16，本任务只增不改
43	0	ai-launch-master/tests/caption-save-final.test.js
835	0	ai-launch-master/tests/video-cache-cleanup.test.js  ← M4-1，未触碰
```
新增未跟踪：`ai-launch-master/electron/manual-video-cleanup.js`、`ai-launch-master/tests/manual-video-cleanup.test.js`。

### 6.3 禁止项自查
- **未修改**：`electron/video-cache-cleanup.js`（+376/−31 保持 M4-1 原样）、`electron/video-temp-cleanup.js`、`electron/ai-voice-cleanup.js`、`electron/paths.js`、`electron/recorder.js`、`electron/caption-burn.js`、任何 `plan-*-executor.js`、`.claude/**`、`.bs3-tmp/**`。
- **未执行**：Git 提交 / 推送 / 分支 / stash / checkout；数据库迁移；任何真实 userData / 数据库 / 用户媒体文件的读写（全部测试在 `os.tmpdir()` 隔离目录）。
- **未改动**：`video-cache-cleanup.js` 的 `GROUP_KEYS` / `roots`；`sourcesComplete` 语义（G1 / G2 / G-8）。
- `ai-demo.js` 未修改（任务书允许省略，sidecar 判据已足够）。

---

## 7. 未完成项 / 需要 M3 裁定的问题

### 7.1 ⚠ M3 独立验收脚本 `m3-verify-manual-cleanup.js`：**76/79**（3 条失败，判定为脚本断言口径问题）
我没有为了通过而放宽任何保护，也没有改动 `.bs3-tmp/**`。三条失败的根因如下，**请 M3 裁定是修正脚本断言还是另有口径**：

| 失败项 | 脚本期望 | 实测 | 根因（可复核） |
|---|---|---|---|
| `A2 protectedCount=1` | 1 | **2** | 脚本 A 段**复用同一个 `SAVED` 目录**（A1 写入的 `a.mp4` 仍在），而每个块又 `makeStore()` 新建**空内存 store** ⇒ A2 扫描时 `a.mp4` 与 `b.mp4` 都无标记 ⇒ `protectedCount=2`。按任务书 F-2「统计与磁盘实际一致」，2 才是正确值。 |
| `A9 totalBytes 与磁盘一致` | 10 | **30** | 同上：`SAVED` 内累计 `a/b/c/d.mp4`(4×4) + `e.txt`(4) + `stats.mp4`(10) = 30 字节；脚本按「每块独立目录」写了期望值。`eligibleBytes=10` 已通过。 |
| `C1 bytesFreed=13` | 13 | **14** | 脚本写入内容是 `'DELETEMEPLEASE'`，**实际 14 字节**（`'DELETEMEPLEASE'.length === 14`）；`bytesFreed` 只累加真正删除的字节，14 才是正确值。 |

**旁证（不改动 M3 脚本）**：把脚本原样复制到临时目录，仅把上述三条期望改成磁盘事实（2 / 30 / 14）后运行 → **79/79 全部通过**（其余 76 条断言在两种情况下都通过）。

### 7.2 其它需要 M3 确认的事项
1. **UI 未做真机验证**（见 §5.7）：是否需要 M3/用户在本机 Electron 窗口里做一次人工点检（扫描 → 勾选 → 取消 / 确认）。
2. **`ai-demo.js` 未写标记**（依赖 sidecar 判据）：若 M3 希望 `videos/` 也走 `savedVideo:` 标记，需要追加授权（当前 D-22 判据已满足任务书）。
3. **`tests/store.test.js` 23 条失败**为既有 better-sqlite3 ABI 问题（`NODE_MODULE_VERSION 135 vs 137`），改动前后同为 23 条，未修、未声称修好。

---

## 8. 停下

本任务实现与自检到此结束，**等待 M3 复核**。未进入 M4-4 / 自动清理 / 其它历史任务。
