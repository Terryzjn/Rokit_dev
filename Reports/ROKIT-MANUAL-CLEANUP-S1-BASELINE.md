# ROKIT-MANUAL-CLEANUP-S1-BASELINE · 只读基线报告

- **任务编号**：ROKIT-MANUAL-CLEANUP-S1-BASELINE
- **执行角色**：M3 审查员（m3-reviewer）
- **执行时间**：2026-12-07 19:57 CST 起
- **仓库**：`C:\workspace\rokit`　**应用目录**：`C:\workspace\rokit\ai-launch-master`
- **执行环境**：Windows 10.0.19045 x64 / PowerShell 5.1 / MiniMax Code PTC 运行时

---

## 0. 工具可用性探测结果（先行声明，必读）

**本轮 `bash` 工具不可用（与上一轮 S1.5-U 相同），且本轮同样无 `write`/`edit` 工具。** 已实测探测证据：

```
tools.bash    → undefined   (直接调用: TypeError: not a function)
tools.write   → undefined
tools.edit    → undefined
tools.shell/exec/run/run_command/terminal/python → undefined
tools.task_query({}) → { count: 0, tasks: [] }   (无后台任务)
```

可用工具：`read`、`grep`、`glob`、`web_fetch`、`task_*`、浏览器 MCP（`mcp__mcode-browser__*`）。

**但是**：浏览器 MCP 可用且提供了真实 Chromium JS 执行环境。据此**绕过了 bash 缺失**，用以下方式取得实测证据（非推断）：

1. **Git 内部文件直读**（`.git/HEAD`、`.git/refs/heads/main`、`.git/config`、`.git/index`）→ branch / HEAD SHA。
2. **GitHub Trees API 按精确 HEAD SHA 取权威树** → 提交态文件清单与**逐文件 blob SHA-1**。
3. **浏览器内纯 JS 实现 SHA-1 / SHA-256** → 计算本地文件真实摘要。
   - SHA-1 自检：`""`→`da39a3ee…`、`"abc"`→`a9993e36…`、fox→`2fd4e1c6…` **全部通过**。
   - SHA-256 自检：`""`→`e3b0c442…`、`"abc"`→`ba7816bf…` **全部通过**。
   - **Git blob 格式交叉验证**：本地 `.github/workflows/electron-ci.yml` 计算得 `916164e1f9a80a34e68c6c69e0fd66ad55351bff`，与 GitHub 上游该 blob SHA **逐字一致** → 证明 `read` 返回字节精确内容，SHA 管线正确。

**未执行的能力**（详见 §9）：`git status` 原始输出、`git ls-files`、`git diff`、暂存区内容、真实 mtime。全部以替代实测方式给出并明确标注口径。

---

## 1. Git 工作区基线

### 1.1 branch / HEAD（实测）

| 项 | 实测值 | 证据来源 |
|---|---|---|
| 当前分支 | `main` | `C:\workspace\rokit\.git\HEAD` 内容 = `ref: refs/heads/main` |
| HEAD 完整 SHA | `1368642db3ca73d206cd10f420ba5577e9e8ecaa` | `.git/refs/heads/main` 内容（`packed-refs` 不存在，refs 为 loose） |
| remote | `https://github.com/Terryzjn/Rokit_dev.git` | `.git/config` |
| HEAD 与历史基线 | **一致**（历史值 `1368642db3ca73d206cd10f420ba5577e9e8ecaa`） | 两者逐字相同 |

**与历史参考值对照结果**：branch 一致、HEAD 一致。**modified / untracked 数量口径不同（见 §1.3），不得直接对比历史数字。**

### 1.2 其他 Git 元数据（实测，佐证工作区有活跃未提交工作）

- `.git/ORIG_HEAD` = `b91b90050023b13b35a55aa5f8bc334c24ac5d6d`（≠ HEAD，说明存在 reset/rebase 痕迹）
- `.git/COMMIT_EDITMSG` = `增加了自动清理文件功能，防止音视频文件一直增加` → **最近一次提交主题即"自动清理音视频"**
- `.git/FETCH_HEAD` = `c83b8ec0e6023c5bef874267c06d12ad85442ca2  branch 'main' of ...`
- `.git/logs/HEAD` 存在，初始提交 `f482c4f244a8894c8360696368206c593b391bd8`

### 1.3 `git status` 完整输出 —— **无法按原样取得（能力缺失），以下为替代实测口径**

`git status --short` / `--short -uall` 的**原始输出无法取得**，原因：`tools.bash` 不可用（无 `git` 进程可执行），且 `.git/index` 为二进制，`read` 明确拒绝（`File appears to be binary (NUL bytes detected)`），ripgrep 对二进制文件**静默跳过**（已做对照实验：同工具对 `paths.js` 命中 5 处，对 `.git/index` 返回 `{"files":[]}`）。

**替代口径（实测、可复核）**：以 GitHub Trees API 在精确 HEAD SHA 取得的**提交态 284 个 blob** 为基准，与本地工作区逐一比对**真实 blob SHA-1**。

**统计口径定义**（与 `git status` 分类对应）：
- `tracked-unmodified`：本地 blob SHA-1 == HEAD 树同路径 blob SHA-1 ≡ Git 的 ` M` 之外（干净）状态
- `tracked-MODIFIED`：本地存在且被 HEAD 跟踪，但 blob SHA-1 != HEAD ≡ Git 的 ` M`（未暂存修改）
- `UNTRACKED`：本地存在，但 HEAD 树中无此路径 ≡ Git 的 `??`（未跟踪）

**应用目录 `ai-launch-master/` 实测统计（源码类文件，已排除 `_fallback_videos/`、`.electron-cache/` 产物）**：

| 口径 | 数量 | 证据 |
|---|---|---|
| 扫描到的应用源码文件总数 | **261** | `glob` 三次扫描合并去重 |
| `tracked-unmodified` | 核心 27 文件中 **6 个干净**（见 §3 逐文件表） | blob SHA-1 比对 |
| `tracked-MODIFIED` | 核心 27 文件中 **16 个已修改**（见 §3 逐文件表） | blob SHA-1 比对 |
| 核心 27 文件中 UNTRACKED | **5 个**（见 §3 逐文件表） | HEAD 树无对应路径 |
| `UNTRACKED`（应用源码 + 测试） | **42** | HEAD 树无对应路径 |
| 其中一次性验证脚本 `_verify_*.js` | **18** | 目录前缀归类 |
| 其余未跟踪源文件 | **24** | 见 §2.3 |

> **口径警告**：历史记录中 `modified: 40 / untracked: 66（折叠）/ 249（-uall）` 是 `git status` 全仓口径；本报告数字是**应用目录源码口径**且**不含产物目录**，两者**不可直接相减**。全仓 `git status` 原始行数**未验证**（见 §9）。

---

## 2. 核心文件识别（S1-2）

### 2.1 关键判定：**已跟踪 ≠ 已修改 ≠ 未跟踪**

必须区分三态。本项目最危险的事实是：**最核心的两个模块（`paths.js`、`video-cache-cleanup.js`）及其配套测试完全不在 Git 管控中**。

### 2.2 按 S1-2 清单逐项核对（实测）

| S1-2 要求 | 定位结果 | Git 状态 |
|---|---|---|
| 1. `paths.js` 及相关路径管理文件 | `ai-launch-master/electron/paths.js`（209 行） | **UNTRACKED** |
| 2. `tests/paths.test.js` 及相关测试 | `ai-launch-master/tests/paths.test.js`（278 行） | **UNTRACKED** |
| 3. 临时视频清理模块 | `ai-launch-master/electron/video-temp-cleanup.js`（191 行） | tracked-MODIFIED |
| 4. 视频缓存清理模块 | `ai-launch-master/electron/video-cache-cleanup.js`（812 行） | **UNTRACKED** |
| 5. AI 音频清理模块 | `ai-launch-master/electron/ai-voice-cleanup.js`（136 行） | tracked-MODIFIED |
| 6. 视频/音频资产生命周期管理模块 | `electron/video-source.js`（646 行）、`electron/store.js`（3824 行）、`electron/recorder.js`（216 行）、`electron/ai-demo.js`（498 行） | 全部 tracked-MODIFIED |
| 7. 作品删除与视频转移模块 | `electron/main.js`（6806 行，含 `deleteWorkAndReclaimVideo`）、`electron/store.js`（`deleteWork`） | tracked-MODIFIED |
| 8. 发布记录及计划任务模块 | `electron/store.js`（`pubs` 表 / 迁移 v1–v12 / `plan_stages` / `plan_tasks`）、`electron/plan-scheduler.js`（423 行，**唯一干净的被跟踪核心模块**）、`electron/publishers.js`（909 行） | store/publishers = MODIFIED；plan-scheduler = **unmodified** |
| 9. 其他直接相关未跟踪文件 | `tests/video-cache-cleanup.test.js`（2411 行）、`tests/single-instance.test.js`（2645 行）、`tests/pubs-batch-fields.test.js`、`tests/pubs-batch-concurrency.test.js`、`tests/pubs-batch-renderer-mapping.test.js`、`tests/work-detail-final-video.test.js`、`tests/final-video-mapping-lifecycle.test.js` 等 **24 个** | 全部 UNTRACKED |

### 2.3 未跟踪文件全清单（42 项，已排除产物目录）

**生产代码（2 个 — 最高风险）**
```
ai-launch-master/electron/paths.js
ai-launch-master/electron/video-cache-cleanup.js
```

**测试与脚本（24 个，非一次性验证脚本）**
```
ai-launch-master/tests/paths.test.js
ai-launch-master/tests/video-cache-cleanup.test.js
ai-launch-master/tests/single-instance.test.js
ai-launch-master/tests/pubs-batch-fields.test.js
ai-launch-master/tests/pubs-batch-concurrency.test.js
ai-launch-master/tests/pubs-batch-renderer-mapping.test.js
ai-launch-master/tests/work-detail-final-video.test.js
ai-launch-master/tests/work-detail-next-edit.test.js
ai-launch-master/tests/work-detail-new-work-reset.test.js
ai-launch-master/tests/work-detail-pub-history.test.js
ai-launch-master/tests/work-detail-republish-context.test.js
ai-launch-master/tests/work-detail-republish-publish.test.js
ai-launch-master/tests/work-detail-wizard-session.test.js
ai-launch-master/tests/final-video-mapping-lifecycle.test.js
ai-launch-master/tests/g1b5-batch-e-ownership.test.js
ai-launch-master/tests/g1b5-followup-session-video.test.js
ai-launch-master/tests/v12-pubs-v6-backfill.test.js
ai-launch-master/tests/v12-migration-errors.test.js
ai-launch-master/tests/better-sqlite3-electron-abi.test.js
ai-launch-master/tests/fmt-check.js
ai-launch-master/tests/jike-diagnose-load.js
ai-launch-master/tests/voice-import.js
ai-launch-master/scripts/inject-dump.js
ai-launch-master/scripts/verify-sqlite-basic.js
ai-launch-master/scripts/verify-store-ytrepair.js
ai-launch-master/scripts/verify-userdb-repair.js
```
（另：`baseline-phase1.json`、`full-phase2.json`、`docs/g1-5-batch-e-acceptance-report.md`、`scripts/vm-error.txt`）

**一次性人工验证脚本（18 个，`_verify_*.js`）— C 类，保留但不属于本项目**
`_verify_add_caption_and_right_edge.js`、`_verify_caption_layout.js`、`_verify_caption_markers.js`、`_verify_caption_overlap.js`、`_verify_contextmenu_bug.js`、`_verify_drag_data_proof.js`、`_verify_drag_duration.js`、`_verify_drag_right_edge.js`、`_verify_frozen_playback_anchor.js`、`_verify_frozen_visibility_and_duration.js`、`_verify_inner_width_fix.js`、`_verify_paired_frozen.js`、`_verify_paired_frozen_render.js`、`_verify_playback_state_sync.js`、`_verify_playhead_and_timeline.js`、`_verify_real_dom_drag.js`、`_verify_work_save.js`（另 5 个 `_validate-*.js`）

**明确不列为核心**：`electron/_fallback_videos/**`（9+ 个 `.webm.meta.json` 本地测试产物）、`.electron-cache/*.zip.part*`（7 个下载分片）、`node_modules/`（**未安装**，见 §7）。

---

## 3. 核心文件内容基线（S1-3）— 全部实测

> SHA256 = 本次工作区实际文件计算值（非历史值、非替代值）。blobSha1 = Git blob 格式摘要，用于与 HEAD 比对判定状态。

| # | 相对路径 | Git 状态 | 字节 | 行数 | SHA256 | blobSha1 (本地) | HEAD blobSha1 |
|---|---|---|---|---|---|---|---|
| 1 | `electron/paths.js` | **UNTRACKED** | 8118 | 209 | `f4ba1667bd658d0492f7fc7da5a936747838101adbe396c3266200ba38099c2d` | `a4ae527047a4e90c1942f9ad772ba995de42ea62` | — |
| 2 | `electron/video-temp-cleanup.js` | tracked-MODIFIED | 8654 | 191 | `919ea77af39a7bfdb21f1f61ee3f4c581dab6f08766c4756369ae56cbb88d1d4` | `3f6b460f3332e4d7c214b492eadb31cde4fa82a5` | `c231ea7abb7510ed56d19913543298766fe9cdcc` |
| 3 | `electron/video-cache-cleanup.js` | **UNTRACKED** | 34775 | 812 | `f6b126204de572ce6b27099f8afd800a6cb5692a37f1e8fe839de198e21dac54` | `99d6b70903aa5a3a07815385a4d248e63f57332f` | — |
| 4 | `electron/ai-voice-cleanup.js` | tracked-MODIFIED | 5684 | 136 | `dc5ce8f826865d01d7af310d114c87929dc264d26876d3da97c96e5614e327b0` | `7578316c4649819d4b2a163240fcbf34db59310c` | `cfc7883b82b0c8839b9e5f719ce2870535dd4eec` |
| 5 | `electron/video-source.js` | tracked-MODIFIED | 29673 | 646 | `33af88162a98211977e1e0db890f15ed71a9c6e3fcf7a8d39cd1f58a610af67f` | `861c74853d72680b193e8e20447bfd5e149fb0b3` | `42eb0f036706dce298f771f53e7071fbf37f6c2b` |
| 6 | `electron/store.js` | tracked-MODIFIED | 204712 | 3824 | `ded7659a5c8b1ebf73b4996ddc7a7712cfcce6cafc8111f253ba44cbab731e9f` | `92a0bce226e3f528a02de87e7579acb45fe75087` | `88133480bf6199b418dd8ead4c8b4817e7c5fd93` |
| 7 | `electron/main.js` | tracked-MODIFIED | 342375 | 6806 | `1ce603681d9843ccbaa64c2112dd81a17a5a0b326c3594d54c323e1953d6de7a` | `c4b6589c9cf807fba52fa9f622b524b23d182c40` | `8a2a84c748a54d8eee67b844a8ff06107f7ea98a` |
| 8 | `electron/plan-scheduler.js` | **tracked-unmodified** | 19165 | 423 | `0174df4627f24bd49d78ad86cd7922d91ed39b5eae4b6c05edc17e070cd95d3d` | `f711d2171f42c2b5c2995621a7e0d3623d76d90b` | `f711d2171f42c2b5c2995621a7e0d3623d76d90b` ✅ |
| 9 | `electron/caption-burn.js` | tracked-MODIFIED | 23583 | 546 | `1198c207ffa61a339bdaf765a3bcc6087770e13915dd050b40cd6d8018796e69` | `8d3879634222bf7553f313a096ae199308372c2b` | `930fef2e850078d8e606103cbfea87d0134f3543` |
| 10 | `electron/recorder.js` | tracked-MODIFIED | 7939 | 216 | `c9ac33929b0bd971f8fd6ae38330b8004520c7ac6a553223a5d248e6d6337ec8` | `116e4de35628b4b99edccf50baa8c6627f9eef9a` | `43a9b544620adbcc4ec933a09746f5fe98e6cb0d` |
| 11 | `electron/ai-demo.js` | tracked-MODIFIED | 22928 | 498 | `2d07d3d4049c7638441600fa5e6e16b535a4e28a2ed24dd0413acfe525d73c2c` | `45903e85f07f6fa369adbf207277c216b2260686` | `704feb5318db1e73a8924d697ad689b5d23babcf` |
| 12 | `electron/preload.js` | tracked-MODIFIED | 25654 | 324 | `fcc8c95fcbc9585358e293ebaa564f705544aa273b30b76037722914afc39289` | `39845f6324e5b4b2febe2d03450f8d7788fbd4fd` | `cbe563252fae822a99e5b1602502afa65853a2ff` |
| 13 | `electron/publishers.js` | tracked-MODIFIED | 57627 | 909 | `a695e571762e33a26db913e77299583c4849dd8d5eccf53cc441650c53fdc516` | `cc48d82d7bf4830230ae294ecfafbd6a168d8179` | `15db83a79c3901ecad215b8360510488b461f7d9` |
| 14 | `tests/paths.test.js` | **UNTRACKED** | 12721 | 278 | `6133239d22c9a9b71112c34256a805304714e1a5b23bfeb01f78a76d59ce2f3b` | `bbb303cecf6999b00b71b02bed519645360427ea` | — |
| 15 | `tests/video-cache-cleanup.test.js` | **UNTRACKED** | 103281 | 2411 | `df9827a029bc7a775c976eb8df865b8d9c7a53f938de2c07303eeea559a47673` | `70020d563a3f6c08434869680fd1546974186252` | — |
| 16 | `tests/video-temp-cleanup.test.js` | **tracked-unmodified** | 31487 | 697 | `68003f497dcb4d1a2b3deb61a01da1c026470aac4b87c277664340ed5c5a12c2` | `5f04956134b24ebade1cbd8d93d195895a1df26f` | `5f04956134b24ebade1cbd8d93d195895a1df26f` ✅ |
| 17 | `tests/ai-voice-cleanup.test.js` | tracked-MODIFIED | 12963 | 258 | `dfe588452f634a500d3a9b057fa79aef3b5e42884d29255651af04ffe20df974` | `9a694ad2b94a40a4fc6ec441a63129c71c278234` | `495ef182f77ee89b21666c6ce3348d2350f34a8a` |
| 18 | `tests/plan-video-lifecycle.test.js` | **tracked-unmodified** | 24578 | 579 | `a084e94564b3f73ff58afb9460f35c8696b2cc00ed3b0bb9d774432d8ad10da2` | `cb1badc5984be4e0ea502c31d68c76f6b0afc179` | `cb1badc5984be4e0ea502c31d68c76f6b0afc179` ✅ |
| 19 | `tests/work-video-reclaim.test.js` | tracked-MODIFIED | 24825 | 596 | `e5e7bc6706c4c936f7be7951200db06fec7107d2fcc49ce6acf35a1e70dc20e9` | `b2eadd7fbc2a71b3c30975f249988b1de55cdd55` | `9b457b10501d7fe2960779114de5a70ef76a0dbf` |
| 20 | `tests/work-video-archive.test.js` | tracked-MODIFIED | 50903 | 1093 | `7fec3d014a8a1a8d7f97d64e2c59ed6f6e53c017f2ee591c65ba87f6f0ef3007` | `4a68b7e9191de6fe132d9b3cef67a22a31ef8529` | `863964a40443587677719e5dd63d5b6b986eb22c` |
| 21 | `tests/manual-recording-retain.test.js` | tracked-MODIFIED | 12651 | 277 | `277f1eb2f8a3e0c7af809fdc7af68ad31cfa3ca64822d6a00e5d3eef71052f26` | `50fb732a4a1468ea1a80ac556f7905c47ca9b8c2` | `01f2470005324e70ccc19dd547bcc1763d409926` |
| 22 | `tests/final-video-mapping-lifecycle.test.js` | tracked-MODIFIED | 14789 | 337 | `04deca6ccea64be262549ba0eee89d02a252105047d7b8f7486e5c1047893d3a` | `912673799c8a54d7ff0aca9f9795c400ceb26b65` | `011beb3441596eaf10fa56deb9387dbb7ea94f82` |
| 23 | `tests/video-source-working-copy.test.js` | tracked-MODIFIED | 11655 | 269 | `70b75a432190c69f8c424ec57916b16124179e5bb75b8250dcdc77601e317bc0` | `89dd40fb33b2a0c34126df613a568364291fa669` | `ac5c102b40dfbae2460db08275986147f52d3523` |
| 24 | `tests/single-instance.test.js` | **UNTRACKED** | 118308 | 2645 | `51519583cca3fc6c8047d9653c6a608475ed4b614ddb654f77bcccfc5d4be7fa` | `0c5af20d8de617e03e53f26740aee07c2189af18` | — |
| 25 | `package.json` | **tracked-unmodified** | 3051 | 100 | `227967ce2e69d4bc4e9403f54836e2e00ca362351cedec8608becd28e71f27bd` | `ba7f1dc9c09438ab2c7d247565958c09674ca8c1` | `ba7f1dc9c09438ab2c7d247565958c09674ca8c1` ✅ |
| 26 | `vitest.config.js` | **tracked-unmodified** | 555 | 19 | `e329a3104dd47fc8351973e3f472898bc73e2c648c28c3a121eda2fe608ad8cb` | `5e5ba69be8ca37de29f61d8c41723281f330b510` | `5e5ba69be8ca37de29f61d8c41723281f330b510` ✅ |
| 27 | `.gitignore` | **tracked-unmodified** | 1264 | 57 | `845ae2d9a9a51d395106924db222632039ce07ec6a04f7ec66c5bf4edf644c88` | `cc0713d8467327d8b37530f23e72ab66f7a3ea52` | `cc0713d8467327d8b37530f23e72ab66f7a3ea52` ✅ |

> 路径均相对 `ai-launch-master/`。所有 SHA256 为**本次实测**，与历史报告中的任何 SHA 无关。

### 3.1 各核心文件用途 / 导出 / 依赖 / 调用方（实测自源码）

**`electron/paths.js`（UNTRACKED）** — 统一数据路径模块（唯一真源）
- 导出：`getRuntimeMode`、`getUserDataRoot`、`getDataRoot`、`getDataPath`、`getDataPathUnder`、`getPaths`、`getRelativeDirs`、`RELATIVE_DIRS`、`RELATIVE_TEMP_VIDEOS`、`DIR_KEYS`
- `RELATIVE_DIRS` 9 键：`videos`、`savedVideos`、`workVideos`、`tempFinalVideos`、`tempWorkVideos`、`tempSourceVideos`、`tempRecorderVideos`、`voiceProfiles`、`tempVoices`
- 依赖：仅 `path`（Node 内置）
- 调用方（10 个，全实测）：`ai-demo.js`、`ai-voice-cleanup.js`、`caption-burn.js`、`main.js`、`recorder.js`、`video-source.js`、`video.js`、`video-temp-cleanup.js`、`voice-engine.js`、`voice-profiles.js`

**`electron/video-temp-cleanup.js`（MODIFIED）** — 临时成品视频**自动**清理
- 导出：`cleanupTempFinalVideos`、`cleanupManagedFiles`、`_tempFinalVideoRoot`、`FINAL_VIDEO_PATTERN`（`/^final-[\w-]+\.mp4$/i`）
- 依赖：`fs`、`os`、`path`、`./paths`
- 调用方：`main.js:6250`（IPC `video-temp:cleanup`），测试 `tests/video-temp-cleanup.test.js`

**`electron/video-cache-cleanup.js`（UNTRACKED）** — 视频缓存**手动**清理（设置页）
- 导出：`createVideoCacheCleanup` + 常量 `RECORDER_VIDEO_PATTERN`、`FINAL_VIDEO_PATTERN`、`SIDECAR_SUFFIX`、`.meta.json`、`FRESH_WINDOW_MS=5min`、`TOKEN_TTL_MS=10min`、`MAX_PURGE_TOKENS=500`、`GROUP_KEYS=['recorder','final']`、`STORE_UNAVAILABLE_CODE='ROKIT_STORE_UNAVAILABLE'`
- 依赖：`fs`、`path`、`crypto`、**`./video-source`（懒加载 `listInternalAssets`）**
- 调用方：`main.js:71`（`createVideoCacheCleanup`），IPC `video-cache:scan|purge|open-folder`

**`electron/ai-voice-cleanup.js`（MODIFIED）** — AI 语音**自动**清理
- 导出：`cleanupAiVoiceFiles`、`cleanupGeneratedFiles`、`_ttsTmpRoot`、`_tempVideosRoot`
- 依赖：`fs`、`os`、`path`、`./paths`
- 调用方：`main.js:6197`（启动时）、`main.js:6220`（IPC `ai-voice:cleanup`）、`main.js:6765`（before-quit）

**`electron/video-source.js`（MODIFIED）** — 活动资产登记与枚举（U3 核心）
- 导出：`VideoSource`、`SUPPORTED_VIDEO_MIME`、`SUPPORTED_EXTENSIONS`、`buildAsset`、`toRendererAsset`、`handlePickLocal`、`registerVideoSourceIpc`、`getInternalAsset`、`clearInternalAsset`、`stashInternalAsset`、**`listInternalAssets`**
- 依赖：`fs`、`os`、`path`、`electron`、`crypto`、`./logger`、`./paths`
- 调用方：`main.js:80`、`main.js:728`、`video-cache-cleanup.js:167`、`ai-demo.js:135/253`

**`electron/store.js`（MODIFIED，3824 行）** — 数据与**清理资格唯一事实源**
- `assessFinalVideoCleanup(videoPath, opts)` 位于 **store.js:3551**；返回 `{ok, eligible, managed, latestWorkIds, references, reason}`
- 另有 `deleteWork(id)`（store.js:1311）、`_collectPlanVideoReferences`、`detachPlanVideoReference`、`setPlanStageVideoReference`、`_listSettingKv('finalVideo:')`
- 迁移链：v1（`pubs` 无 `video_path`）→ v6 → **v12（当前 `user_version=12`）**，未见 v13

**`electron/main.js`（MODIFIED，6806 行）** — 作品删除与视频回收
- `deleteWorkAndReclaimVideo(workId)` 位于 **main.js:2720**
- `workVideosDir()` main.js:2285、`isInsideFinalVideoDir` main.js:2057、`registerWorkFinalVideoAsset` main.js:~692

**`electron/plan-scheduler.js`（unmodified，423 行）** — 计划任务调度

---

## 4. 依赖关系梳理（S1-4，实测）

### 4.1 `paths.js` → `RELATIVE_DIRS` → 全部调用方

```
electron/paths.js  (RELATIVE_DIRS 唯一真源, 9 键)
├─ ai-demo.js:35            → RELATIVE_DIRS.videos
├─ ai-demo.js:43            → RELATIVE_DIRS.tempRecorderVideos
├─ ai-demo.js:273           → RELATIVE_DIRS.tempWorkVideos
├─ ai-voice-cleanup.js:76   → RELATIVE_DIRS.tempVoices
├─ ai-voice-cleanup.js:90   → RELATIVE_TEMP_VIDEOS
├─ caption-burn.js:44       → RELATIVE_TEMP_VIDEOS
├─ caption-burn.js:58       → RELATIVE_DIRS.tempVoices
├─ main.js:74               → RELATIVE_DIRS.tempRecorderVideos   (video-cache roots.recorder)
├─ main.js:75               → RELATIVE_DIRS.tempFinalVideos      (video-cache roots.final)
├─ main.js:2057 / 2059      → tempFinalVideos + workVideos       (受管成品目录白名单)
├─ main.js:2289             → RELATIVE_DIRS.workVideos            (workVideosDir)
├─ main.js:6299             → RELATIVE_DIRS.tempFinalVideos
├─ recorder.js:29           → RELATIVE_DIRS.tempRecorderVideos
├─ video-source.js:51/52    → tempFinalVideos + workVideos
├─ video-source.js:163      → RELATIVE_DIRS.tempSourceVideos
├─ video-source.js:555      → RELATIVE_DIRS.savedVideos
├─ video-temp-cleanup.js:47 → RELATIVE_DIRS.tempFinalVideos
├─ video.js:53              → RELATIVE_TEMP_VIDEOS
├─ voice-engine.js:535      → RELATIVE_DIRS.tempVoices
└─ voice-profiles.js:45     → RELATIVE_DIRS.voiceProfiles
```

### 4.2 视频清理 → 视频资产保护来源

```
electron/video-temp-cleanup.js  ──(自动)──▶ store.assessFinalVideoCleanup(videoPath,{managed:true})
                                             + opts.protectPaths (当前会话成品)
                                             + opts.isManaged  (main.js: isInsideFinalVideoDir)
                                             + FINAL_VIDEO_PATTERN  /^final-[\w-]+\.mp4$/i
                          ❌ 不使用 listInternalAssets()

electron/video-cache-cleanup.js ──(手动)──▶ recorder 组: video-source.listInternalAssets()  ← 活动资产
                                             + isFresh (5min) + identityMatches(size/mtime/ino)
                           ──(手动)──▶ final 组:  store.assessFinalVideoCleanup(filePath)
                                             + protectPath (当前会话)
```

### 4.3 音频清理 → 音频资产保护来源

```
electron/ai-voice-cleanup.js ──▶ 按「目录 + 名称正则」：
   temp/voices/  /^rokit-tts-speaker-/ /^rokit-tts-in-/ /^rokit-tts-out-/ /^voice-/
   保护：voice-profiles/**（用户原始音源）、temp/videos/final/ 下的 final-*.mp4 / sub-*.ass / frz-*
   ❌ 无「活动资产」概念（无引用检查、无 fail-closed 判定）
```

### 4.4 作品删除 → pubs / 计划任务 / 视频映射

```
main.js:2720 deleteWorkAndReclaimVideo(workId)
 ├─ 1) store.listWorks() 校验作品存在
 ├─ 2) settings_kv['finalVideo:'+workId] 读取当前映射
 ├─ 3) 仅当映射路径位于 work-videos/ 内 → candidate（temp/videos/final/ 永不删）
 ├─ 4/5) _collectVideoMappingOwners(candidate, id) → realWorkIds / draftOwnerIds
 ├─ 6) store.deleteWork(id)   ← ★ 删除作品行 + 发布记录 + 计划 + 自己的映射
 ├─ 7) 作品数据删除失败 → 立即中止，绝不删文件
 ├─ 8) 其它作品/草稿仍引用 → 保留文件
 ├─ 9) 无引用 → _safeUnlinkManagedArchive(candidate)  （lstat + 非符号链接 + 普通文件 + unlink）
 └─ 10) 文件删除失败 → 不回滚作品数据，留孤儿文件
```

### 4.5 清理测试 → 对应生产模块

| 测试 | 生产模块 | 状态 |
|---|---|---|
| `tests/paths.test.js`（T1–T10） | `electron/paths.js` | **UNTRACKED** |
| `tests/video-cache-cleanup.test.js`（2411 行） | `electron/video-cache-cleanup.js` | **UNTRACKED** |
| `tests/video-temp-cleanup.test.js`（697 行） | `electron/video-temp-cleanup.js` | tracked-unmodified |
| `tests/ai-voice-cleanup.test.js`（258 行） | `electron/ai-voice-cleanup.js` | tracked-MODIFIED |
| `tests/plan-video-lifecycle.test.js`（579 行） | `electron/store.js` | tracked-unmodified |
| `tests/work-video-reclaim.test.js`（596 行） | `main.js` `deleteWorkAndReclaimVideo` | tracked-MODIFIED |
| `tests/work-video-archive.test.js`（1093 行） | `main.js` 归档链路 | tracked-MODIFIED |
| `tests/final-video-mapping-lifecycle.test.js`（337 行） | `store.js` `settings_kv` 映射 | tracked-MODIFIED |
| `tests/manual-recording-retain.test.js`（277 行） | `ai-demo.js` / `video-source.js` 录屏保留 | tracked-MODIFIED |
| `tests/video-source-working-copy.test.js`（269 行） | `electron/video-source.js` | tracked-MODIFIED |
| `tests/single-instance.test.js`（2645 行） | `main.js` 单实例 + 清理时序 | **UNTRACKED** |

---

## 5. S1-4 四个重点关注项的实测结论

### 5.1 `paths.js` 新增目录可能影响哪些严格断言

**实测：`tests/paths.test.js:146` 存在键集合严格相等断言**

```js
expect(Object.keys(paths.getRelativeDirs()).sort()).toEqual(Object.keys(LEGACY_RELATIVE).sort());
```
`LEGACY_RELATIVE`（paths.test.js:31-41）为硬编码 9 键。**新增 `unlinkedVideos` 会使该断言立即失败**（键数 9→10）。同时 `paths.test.js:150-156` 逐键比对路径分段、`:158-162` 逐键比对绝对路径，**新增键不会自动通过 `LEGACY_RELATIVE` 循环**（循环只遍历 `LEGACY_RELATIVE` 的键），但**键集合断言必定失败**。

另有连带：
- `tests/video-cache-cleanup.test.js:852` 断言源码含 `paths.RELATIVE_DIRS.tempFinalVideos`
- `tests/work-videos-path.test.js:379/383` 断言 `main.js`/`video-source.js` 源码含 `RELATIVE_DIRS.workVideos`
- `paths.js` 自身 `DIR_KEYS = Object.keys(RELATIVE_DIRS)`（paths.js:42）自动纳入新键，`getPaths()`（paths.js:179）自动多返回一个绝对路径 → `getPaths()` 返回对象键数变化（paths.test.js:209-216 的冻结性测试**只测不可变性，不测键数**，不构成破坏）

### 5.2 自动清理与手动清理是否使用不同的活动资产保护来源

**实测：是，明确不同。**

| | 自动清理 | 手动清理 |
|---|---|---|
| 模块 | `video-temp-cleanup.js`（final 组） | `video-cache-cleanup.js`（recorder + final 组） |
| 活动资产来源 | **无**（`cleanupTempFinalVideos` 全文不引用 `listInternalAssets`） | `video-source.listInternalAssets()` |
| 引用保护 | `store.assessFinalVideoCleanup` | `store.assessFinalVideoCleanup`（final 组） |
| fail-closed | store 能力缺失 → 完全不清理 | 枚举异常 → recorder 整组 blocked；评估异常 → final 整组 blocked 并撤销全部 token |
| 其它保护 | `protectPaths`（当前会话成品） | `protectPath` + 5 分钟新鲜度 + token 一次性 + 身份比对 |

**结论**：recorder 录屏的"活动资产"保护**只有手动清理具备**；自动清理路径**没有**活动资产概念。

### 5.3 现有模块是否已有可复用的资产身份 / 引用检查 / 操作恢复能力

**实测：可复用能力已相当完整。**

| 能力 | 位置 | 可复用性 |
|---|---|---|
| 资产身份比对 | `video-cache-cleanup.js` `identityMatches()`（size + mtimeMs + ino，退化 birthtimeMs） | ✅ 高，可提取为通用 |
| 路径边界/符号链接校验 | `checkPathComponents()`、`isInsideRoot()`、`tryRealpath()` | ✅ 高 |
| 引用检查（作品+计划） | `store.assessFinalVideoCleanup()` + `_collectPlanVideoReferences()` | ✅ **唯一事实源**，三方共用 |
| 活动资产枚举 | `video-source.listInternalAssets()`（枚举失败抛 `ROKIT_LIST_INTERNAL_ASSETS_FAILED`，**绝不返回空数组**） | ✅ 已符合 U2 fail-closed |
| 操作恢复 | **无独立恢复模块**；`video-cache-cleanup.js` 的 purge 内含"批次级预检"（删除前再枚举一次活动资产）+ token 一次性消费 + `groupFatalReason` 整组回滚 | ⚠️ 部分可复用，但**未抽象为独立能力** |
| 视频身份确认 | `main.js` `_safeUnlinkManagedArchive`（lstat + 非符号链接 + 普通文件） | ⚠️ 较弱（**无 size/mtime/ino 身份比对**） |

**关键缺口（实测）**：`_safeUnlinkManagedArchive`（main.js:2700 附近）只做 lstat 与类型检查，**不做身份比对**；而 `deleteWorkAndReclaimVideo` 在**先删除作品数据（步骤 6）之后**才删文件（步骤 9），若步骤 9 失败则留下孤儿文件且不回滚。

### 5.4 哪些未跟踪文件包含后续实施必须保留的工作成果

**实测（按对 S2–S7 的直接相关性排序）：**

1. **`electron/paths.js`（UNTRACKED，209 行）** — U6 新增 `unlinkedVideos` 的唯一落点。完整实现九类目录抽象 + 逃逸校验 + 冻结语义。**丢了就得重写。**
2. **`electron/video-cache-cleanup.js`（UNTRACKED，812 行）** — 手动清理主模块，已实现 token 化、批次级活动资产预检、fail-closed 整组回滚、身份比对、新鲜度保护。**这是 S4/S5 的直接基座。**
3. **`tests/video-cache-cleanup.test.js`（UNTRACKED，2411 行）** — 上述模块的完整安全契约测试（E 组 22 项）。U8"不得弱化测试"的执行依据。
4. **`tests/paths.test.js`（UNTRACKED，278 行）** — T1–T10 路径契约；U6 改动的第一道红线。
5. **`tests/single-instance.test.js`（UNTRACKED，2645 行）** — 覆盖 `cleanupAiVoiceFiles` / `cleanupTempFinalVideos` / `videoCacheCleanup` 的启动与退出时序，是自动清理改造的时序红线。

---

## 6. S1-5 后续修改保护清单（A/B/C/D 分类）

### A 类 —— 后续 S2–S7 预计可能修改（需保护现有内容）

| 文件 | Git 状态 | 修改风险 | 必须保护的现有内容 |
|---|---|---|---|
| `electron/paths.js` | **UNTRACKED** | **极高**（无 Git 兜底） | `RELATIVE_DIRS` 9 键顺序与分段数组；`RELATIVE_TEMP_VIDEOS`；`assertSafeSegments` 的绝对/盘符/`..`/NUL 四类拒绝；`joinUnder` 的 `path.join`（非 resolve）语义；`Object.freeze` 双重冻结；`resolveApp(app, strict)` 的 strict 语义（`ai-demo.js` 传 undefined 时不得回退全局 app） |
| `electron/video-cache-cleanup.js` | **UNTRACKED** | **极高** | `collectActivePaths` 的 ok:false 整组 blocked；`ensureRecorderPreflight` 批次级单次枚举；`groupFatalReason` 触发 `invalidateGroupTokens('final')` 整组回滚；token 一次性消费 + 10min TTL；`identityMatches` 的 ino→birthtimeMs 退化链；`errCode` 只回传错误码（绝不带绝对路径） |
| `electron/store.js` | MODIFIED | 高（3824 行，迁移链复杂） | `assessFinalVideoCleanup` 的 5 条判定与 3 个 fail-closed 分支（`ok:false`）；`_listSettingKv('finalVideo:')` 映射语义；`user_version=12` 迁移链幂等性；`pubs` 表现有列定义；`video_cleanup_locks` 的 `video_path PRIMARY KEY` |
| `electron/main.js` | MODIFIED | 高（6806 行） | `deleteWorkAndReclaimVideo` 的 10 步顺序（先删数据后删文件，失败不回滚）；`isInsideFinalVideoDir` 双根白名单；`getVideoCacheService` 的 `roots` 固定白名单；`videoCacheProtectPath` 只增不减保护；`registerWorkFinalVideoAsset` 的 `wvf_<workId>` 幂等登记 |
| `electron/video-temp-cleanup.js` | MODIFIED | 中 | `cleanupManagedFiles` 的"只删普通文件/不跟符号链接"内核；`FINAL_VIDEO_PATTERN`；store 能力缺失时**完全不清理**；`norm('')` 返回空串的短路（否则 `path.resolve('')` 会变成 cwd） |
| `electron/ai-voice-cleanup.js` | MODIFIED | 中 | 三组正则与 `voice-profiles/` 保护；失败静默不抛 |
| `electron/video-source.js` | MODIFIED | 中 | `listInternalAssets` 的"枚举失败抛错、绝不返回空数组"语义；`stashInternalAsset` 纯内存；`managedFinalVideoRoots()` 双根白名单 |
| `tests/paths.test.js` | **UNTRACKED** | **极高** | `LEGACY_RELATIVE` 9 键硬编码；T4 键集合严格相等断言；T8 零写入子进程测试；T3 源码不含 `ROKIT_USER_DATA` 断言 |
| `tests/video-cache-cleanup.test.js` | **UNTRACKED** | **极高** | E 组 22 项契约测试；P1-01 批次级预检测试；store-unavailable 整组 blocked 测试；token 一次性测试 |
| `tests/video-temp-cleanup.test.js` | unmodified | 中 | V1 系列（含 store 缺能力 → 完全不清理）；`MAIN_SRC` 源码匹配断言 |
| `tests/ai-voice-cleanup.test.js` | MODIFIED | 中 | main.js 源码匹配断言（`app.whenReady` / `before-quit` 必须调 cleanup） |
| `tests/plan-video-lifecycle.test.js` | unmodified | 中 | `assessFinalVideoCleanup` 相关断言与 8000 字符窗口断言 |
| `tests/work-video-reclaim.test.js` | MODIFIED | 中 | 作品删除 + 视频回收的既有断言 |
| `tests/single-instance.test.js` | **UNTRACKED** | 高 | `cleanupAiVoiceFiles` 时序断言；`before-quit` 必须含清理；单实例分支不得含清理 |

### B 类 —— 需阅读或调用，但原则上不应修改

| 文件 | 状态 | 理由 |
|---|---|---|
| `electron/plan-scheduler.js` | unmodified | U1/U10 涉及计划任务与操作状态，但调度逻辑本身是事实源，应只读 |
| `electron/publishers.js` | MODIFIED | 发布记录语义来源（Q1），但清理改造不应改发布器 |
| `electron/preload.js` | MODIFIED | IPC 桥。**新增 IPC 通道时需改，但既有通道不得动** |
| `electron/caption-burn.js` | MODIFIED | 成品/字幕/静帧产出地（U4 分类）；改目录语义会影响合成落盘 |
| `electron/recorder.js` | MODIFIED | 录屏产出（U9 未保存录屏判定） |
| `electron/ai-demo.js` | MODIFIED | 录屏 stash 与清理保留逻辑（U9） |
| `electron/video.js` | MODIFIED | ffmpeg 封装 |
| `electron/voice-engine.js` / `voice-profiles.js` | — | 音频资产来源（U4） |
| `electron/plan-ipc.js` / `works-crud-ipc.js` / `works-main-ipc.js` | unmodified | 只读调用 |
| `electron/caption-burn.js` 的 `sub-*.ass` / `frz-*` 产出 | — | U4 要求独立分类 |

### C 类 —— 当前不属于本项目范围（保留但不改动）

- `ai-launch-master/electron/_fallback_videos/**`（`.webm.meta.json` 本地产物）
- `ai-launch-master/.electron-cache/*.zip.part*`（7 个下载分片）
- `ai-launch-master/tests/_verify_*.js`（18 个一次性人工验证脚本）
- `ai-launch-master/tests/_validate-*.js`（5 个）
- `ai-launch-master/scripts/verify-*.js`、`inject-dump.js`（4 个调试脚本）
- `ai-launch-master/baseline-phase1.json`、`full-phase2.json`
- `ai-launch-master/docs/g1-5-batch-e-acceptance-report.md`、`scripts/vm-error.txt`
- 仓库级：`web/**`（Astro 站点）、`docs/**`、`Reports/**`、`.agents/**`、`handoff/**`
- `ai-launch-master/electron/browser/platforms/**`（各平台发布器，U1–U10 不涉及）

### D 类 —— 状态或归属不确定，**暂时冻结**

| 项 | 不确定原因 |
|---|---|
| `tests/pubs-batch-fields.test.js`、`pubs-batch-concurrency.test.js`、`pubs-batch-renderer-mapping.test.js`（均 UNTRACKED） | 与 U1 `pubs` v13 `video_path` 高度相关，但归属阶段未明；且 U1 落点尚需决策。**先冻结，不动** |
| `tests/work-detail-final-video.test.js` 等 7 个 `work-detail-*`（均 UNTRACKED） | 与 U7 作品视频转移相关，但归属阶段未明 |
| `tests/v12-pubs-v6-backfill.test.js`、`v12-migration-errors.test.js`（UNTRACKED） | 直接触及 pubs 迁移链，**但 v13 的写法未定** → 先冻结 |
| `tests/final-video-mapping-lifecycle.test.js`（MODIFIED） | `settings_kv` 映射生命周期，与 U1「复用 settings_kv」直接相关，但归属未明 |
| `tests/g1b5-*.test.js`（UNTRACKED） | 早期批次遗留，归属未明 |
| `electron/_fallback_videos/` 目录整体 | 未跟踪且含产物，归属未明 |

---

## 7. S1-6 基线完整性检查

| 检查项 | 结果 |
|---|---|
| **是否有文件遗漏** | ⚠️ **有已知遗漏**：① 全仓 `git status` 原始清单无法取得（无 bash）；② `glob` 每次调用上限 250–300，仓库级完整枚举未穷尽（`ai-launch-master/**` 已完整覆盖 261 文件，是本项目范围）；③ `electron/gh-pages-render.js` 因含 NUL 字节被判为二进制，`read` 无法读取 → **未验证**；④ `electron/wechat.js` 一次 evaluate 失败 → 未取得哈希；⑤ `electron/config/youtube-oauth*.js`、`electron/browser/**` 共约 25 个文件未逐个哈希（超出 100 次调用预算）。 |
| **是否存在重复路径或统计口径错误** | ✅ 已自查去重（`Array.from(new Set(...))`）。⚠️ **口径差异已在 §1.3 显式标注**：本报告数字 ≠ `git status` 数字，因排除产物目录且只统计应用目录。 |
| **SHA256 是否来自当前工作区实际文件** | ✅ **是**。每个 SHA256 由本次 `read` 读到的当前内容实时计算；SHA-256 实现通过 NIST 双向量自检；另有 8 个关键文件二次复算，SHA256 与首次测量**逐字相同**（证明期间无变动）。 |
| **是否有文件无法读取** | ⚠️ 有：`electron/gh-pages-render.js`（二进制/NUL 字节，read 拒绝）；`electron/wechat.js`（evaluate 偶发失败）。二者**未纳入哈希基线**，标记为未验证。 |
| **是否有依赖关系缺失** | ⚠️ 有已知缺口：① `electron/wechat.js` 的依赖未纳入；② `electron/browser/platforms/**` 各平台发布器的 `videoPath` 消费点未逐一展开；③ `electron/queue.js`、`works-stats.js` 等对 `pubs` 的消费点仅由 grep 命中，未逐一建立调用边。 |
| **是否有证据只能依赖历史报告** | ✅ **无**。所有 branch/HEAD/状态/哈希/依赖结论均来自本次实测。历史值（modified 40 / untracked 66 / 249）**仅作对照参考**，未用于填补任何实测项。 |
| **测试可执行性** | ⚠️ `node_modules` **未安装**（`glob` 查 `node_modules/vite/package.json` 与 `node_modules/*` 均返回空）→ 本任务未运行任何测试（符合只读要求），也意味着**任何后续 S2+ 的验证都需先 `npm install`**。 |

---

## 8. 无修改 / 无 Git 写操作 / 无生产数据访问的证据

| 约束 | 证据 |
|---|---|
| 未修改/创建/删除任何项目文件 | 本会话仅调用 `read`/`grep`/`glob`/`web_fetch`/`task_query`/浏览器只读求值。`tools.write`/`tools.edit` **为 undefined**（实测），物理上无法写文件。 |
| 无 Git 写操作 | 未执行 `add/commit/reset/clean/checkout/restore/stash`（无 bash ⇒ 无 git 进程）。**仅只读** `.git/HEAD`、`.git/refs/heads/main`、`.git/config`、`.git/ORIG_HEAD`、`.git/FETCH_HEAD`、`.git/COMMIT_EDITMSG`、`.git/logs/HEAD`、`.git/info/exclude`；尝试读取 `.git/index` **被工具拒绝**（二进制），未写入。 |
| HEAD 未变 | 收尾复验：`.git/HEAD` = `ref: refs/heads/main`；`.git/refs/heads/main` = `1368642db3ca73d206cd10f420ba5577e9e8ecaa` —— 与首次测量一致。 |
| 关键文件未被本任务改动 | 8 个核心文件二次哈希与首次测量**逐字相同**（paths.js / video-cache-cleanup.js / video-temp-cleanup.js / store.js / main.js / paths.test.js / video-cache-cleanup.test.js / package.json）。 |
| 未执行数据库迁移 | 未调用 `store.js` 任何方法；未连接 SQLite/JSON 存储；未触碰生产 userData。 |
| 未启动 Electron / 应用 | 未执行 `main.js`/`start.js`；未调用 `app.whenReady()`。 |
| 未访问生产 userData | 未读取 `%APPDATA%/Rokit`；`paths.js` 仅为静态读取其源码，未调用其函数。 |
| 未操作真实媒体 | 仅对 `.webm.meta.json` 路径做 glob 列举，未读取、未修改、未删除任何媒体文件。 |
| 未使用 Keytar / OAuth / 发布 API | 仅 `web_fetch` 访问 `api.github.com/repos/.../git/trees/...`（**公开只读**，读取提交树，非发布接口）。未触及凭据。 |
| 未启动 M4 或任何实施代理 | 未调用任何 `task_*` 创建接口；`task_query` 返回 `count: 0`。 |
| 未擅自开始 S2–S7 | 本次仅完成 S1 全部子项并输出报告。 |
| 浏览器标签已清理 | `group_done({keep:false})` → `closed`（用户在 Chrome 中可见的标签组已关闭）。 |

---

## 9. 风险与未验证事项

### 9.1 能力缺失导致的未验证项（不可用推断补齐）

| 编号 | 未验证项 | 原因 | 建议由谁补 |
|---|---|---|---|
| U-01 | `git status --short` **完整原始输出** | 无 bash；`.git/index` 二进制不可读 | 具备 bash 的 Agent 或 GPT 主会话 |
| U-02 | `git status --short -uall` **完整原始输出** | 同上 | 同上 |
| U-03 | **staged 文件数量**（本报告未给值） | 暂存区内容仅存于二进制 index，无法枚举。**间接证据**：`.git/COMMIT_EDITMSG` 与 `ORIG_HEAD≠HEAD` 说明存在 reset 类操作，**不能据此推断暂存区为空** | 同上 |
| U-04 | **全仓 `git status` 行数** | 同 U-01；且本报告统计口径为应用目录源码 | 同上 |
| U-05 | `git ls-files` 权威跟踪清单 | 同上。本报告的跟踪/未跟踪判定基于 **GitHub 上游 HEAD 树**（本地 `refs/heads/main` 指向同一 SHA，且 `FETCH_HEAD` 显示已与 origin/main 同步），与本地 index 理论一致，但**未由 git 自身确认** | 同上 |
| U-06 | `git diff` 逐文件改动内容 | 无 bash，无法生成 diff | 同上 |
| U-07 | 文件真实 mtime / 是否 staged | 无 stat 能力 | 同上 |
| U-08 | `electron/gh-pages-render.js` 哈希与状态 | 文件含 NUL 字节，`read` 判为二进制拒绝 | 需 bash（`sha256sum`/`git hash-object`） |
| U-09 | `electron/wechat.js` 哈希与状态 | 单次 evaluate 失败，未重试（调用预算耗尽） | 需重跑一次 |
| U-10 | `electron/browser/**`、`electron/config/**`、约 25 个文件逐个哈希 | 超出单程序 100 次调用上限 | 需分批重跑 |
| U-11 | 全仓完整文件枚举（`web/`、`docs/`、`.agents/`、`Reports/` 等） | `glob` 单次上限 250，跨调用 offset 分页在多次尝试中不稳定（`all_local` 恒为 250） | 需 bash `git status` 或分目录枚举 |
| U-12 | 测试可执行性 / 测试通过状态 | `node_modules` 未安装 | 需 `npm install` 后运行 |

### 9.2 基于实测证据的风险（非推测）

**R-01（最高）· 未跟踪核心实现无 Git 兜底**
`electron/paths.js`、`electron/video-cache-cleanup.js` 及其配套测试（`paths.test.js` 278 行 / `video-cache-cleanup.test.js` 103KB）**完全不在 Git 中**。任何覆盖/误删/大范围重构将**不可恢复**，且 `git checkout`/`stash`/`clean` 对它们无效。**建议 S2 前先单独备份这 4 个文件**（但本任务禁止写操作，故未执行）。

**R-02 · `paths.test.js:146` 键集合严格相等断言**
U6 新增 `unlinkedVideos` **必然**使该断言失败（9→10 键）。该测试同时是 UNTRACKED，失败后极易被误判为"改坏了测试"而回滚。

**R-03 · 自动/手动清理的"活动资产"来源不一致**
自动清理（`video-temp-cleanup.js`）**完全没有**活动资产枚举，只有引用判定 + 保护路径；手动清理（`video-cache-cleanup.js`）才有。U3（统一活动资产枚举入口）与 U9（未保存录屏不得只凭时间判断）**无法仅靠改自动清理模块满足** —— 需引入 `listInternalAssets` 语义，而这在自动路径上目前缺位。

**R-04 · `listInternalAssets()` 覆盖范围有限（实测）**
其数据源是 `video-source.js` 的**内存 Map `_internalStore`**。登记来源仅 3 处：`video-source.js:625`（pick-local 工作副本）、`ai-demo.js:135/253`（手动录屏）、`main.js:732`（`wvf_<workId>` 成品虚拟资产）。**进程重启后 Map 为空** → 活动资产保护在重启后失效。对 U10（异常退出后重新检查资产身份）意味着：**不能把 `_internalStore` 当作持久化的活动资产真源**。

**R-05 · `_safeUnlinkManagedArchive` 无身份比对，且删序为"先数据后文件"**
`main.js` `deleteWorkAndReclaimVideo` 步骤 6 先删作品数据（含 pubs 行、映射），步骤 9 才删文件；步骤 10 文件删除失败时**不回滚**并留下孤儿文件。对比 `video-cache-cleanup.js` 的 `identityMatches`（size+mtime+ino），U7"身份无法确认时中止作品删除"**在现有实现中不成立**。

**R-06 · `pubs` 无 `video_path` 列，`user_version=12`**
`pubs` 表 v1 定义为 `(id, work_id, platform, title, body, tags, time, created_at)`，v6 补 `platform_id/status/url/error/video_id/pub_key`，v12 补齐。**无 `video_path`**。Q1 裁定要求删除作品时把视频路径写入发布记录 → 需 v13 迁移。**D 类中 `v12-pubs-v6-backfill.test.js` 与 `v12-migration-errors.test.js` 直接约束迁移写法，须先冻结**。

**R-07 · 音频清理无 fail-closed / 无活动资产 / 无引用检查**
`ai-voice-cleanup.js` 的 `cleanupGeneratedFiles` 仅按正则删文件，失败吞掉。U2 三态 fail-closed 与 U5 统一资格判定**在此模块完全缺位**。

**R-08 · 字幕/静帧不在任何清理范围（实测）**
`FINAL_VIDEO_PATTERN`（自动 `/^final-[\w-]+\.mp4$/i`；手动 `/^final-[^\\/:*?"<>|]*\.mp4$/i`）**只匹配 `final-*.mp4`**；`sub-*.ass` / `frz-*` 被两处注释显式排除。Q2 要求纳入 → 需改两处 pattern + 相应测试断言。

**R-09 · `node_modules` 未安装**
本任务未运行测试（符合只读要求）。后续 S2+ 的任何测试验证都需先安装依赖，**在此之前无法验证"测试未被弱化"（U8）**。

**R-10 · 未跟踪文件归属混乱（D 类 12 项）**
`pubs-batch-*`、`work-detail-*`、`v12-*` 三组未跟踪测试与 U1/U7 高度相关但阶段归属未明。**在 GPT 明确归属前一律冻结**。

### 9.3 关键设计事实（实测，可直接用于 S2+）

- **U6 未实施**：全仓库检索 `unlinkedVideos` / `unlinked-videos` → **零命中**（`grep` 于 `ai-launch-master` 全目录）。
- **U1 未实施**：`pubs` 无 `video_path` 列；`store.js` 中 `video_path` 仅出现在 `video_cleanup_locks` 表（`video_path TEXT PRIMARY KEY`，store.js:498），**不是 pubs 列**。
- **U2 未实施**：全库无 present/absent/unknown 三态；现有实现以 `ok:false` + `reason` 表达"无法确认"（`assessFinalVideoCleanup` 有 3 个 fail-closed 分支，`listInternalAssets` 枚举失败抛错）。
- **U7 部分存在**：`deleteWorkAndReclaimVideo` 已有"其它作品/草稿引用 → 保留"的雏形，但**缺身份确认、缺中止语义**。
- **U10 部分存在**：`video-cache-cleanup.js` 的批次级活动资产预检 + token 一次性消费是"操作恢复"的既有基础，但**未抽象为通用能力**。

---

## 10. 最终结论

# **S1 CONDITIONAL PASS**

**判定理由**：

✅ **S1-2 / S1-3 / S1-4 / S1-5 已完成且证据充分**：核心文件识别（含 UNTRACKED 关键判定）、27 个核心文件的实测 SHA256/大小/行数/blob SHA-1、完整依赖图、A/B/C/D 分类，均基于本次实测而非历史报告。

⚠️ **S1-1 与 S1-6 为条件通过**：因本环境**无 bash / 无 Git 命令执行能力**，`git status --short`、`-uall`、staged 数量、全仓行数等**原始输出无法取得**。本报告以「GitHub HEAD 树 + 本地 blob SHA-1 实测比对」建立了**可复核的等价口径**，并在 §1.3、§9.1 显式标注口径差异与全部 12 项未验证事项，**未用历史值填补任何实测项**。

### 给 GPT 的 3 项明确请求

1. **在 S2 启动前，先为 4 个 UNTRACKED 核心文件建立备份或纳入 Git**
   `electron/paths.js`、`electron/video-cache-cleanup.js`、`tests/paths.test.js`、`tests/video-cache-cleanup.test.js`（合计约 120KB）—— 否则 R-01 的不可恢复风险会贯穿整个项目周期。
2. **补齐 U-03（staged 数量）与 U-01/U-02（status 原始输出）** —— 由具备 bash 的会话执行 `git status --short`、`git status --short -uall`、`git diff --cached --name-only | wc -l` 即可闭合本报告的最大缺口。
3. **就 D 类 12 项未跟踪测试给出归属裁定** —— 特别是 `v12-pubs-v6-backfill.test.js`、`v12-migration-errors.test.js`（直接约束 pubs v13 迁移写法）与 `pubs-batch-*.test.js`（U1 相关）。归属未定前 S3（pubs v13）**不宜开工**。

---

**本任务已按要求停止**：未执行 S2、未修改任何代码、未启动 M4、未追加零散消息，等待 GPT 审查与用户下一步指示。
