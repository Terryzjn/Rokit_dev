# ROKIT-CLEANUP-M4-1-TASKBOOK-002 · M4-1 任务书（字幕与关联资源清理 · 重派版）

- 日期：2026-12-16
- 发派方：M3（协调）
- 接收方：M4（实施员）
- 基线：分支 `main`，HEAD `30d67d0`
- 关联方案：`Reports/ROKIT-MANUAL-CLEANUP-M3-RESUME-PLAN-001.md` §4 M4-1
- 关联检查点：`.claude/checkpoint.md` §0.0（2026-12-16 核验轮）
- 关联验收脚本：`.bs3-tmp/m3-verify-m41.js`（M3 独立验收闸门）

---

## 0. 为什么重派（必读）

上一轮 M4 曾在 `wip/m4-1-subtitle-linkage.patch` 留下一个 M4-1 补丁。**M3 已实测：该补丁不可用**。

| 事实 | 证据 |
|---|---|
| `git apply --check` 通过 | `git apply --check wip/m4-1-subtitle-linkage.patch` → exit 0 |
| **打上后语法损坏** | 隔离目录 `%TEMP%\opencode\m41chk` 实测 `node --check` → `SyntaxError: Unexpected token '}'` @987 |
| 只覆盖 1 个文件、261 行、7 个 hunk | patch 内仅 1 条 `diff --git` |
| **缺 purge 侧联动删除分支、缺 `index.html` UI、缺测试** | 逐 hunk 复核 |

**⇒ 本任务书要求：以 HEAD `30d67d0` 为基线重新实现 M4-1。**
**⇒ 允许参考该 patch 的**设计思路**（见 §5 设计参考），但**禁止** `git apply` 该 patch。

---

## 1. 授权

| 项 | 内容 |
|---|---|
| `AUTH-M4-1-2026-12-16` | 允许修改「项目源码 / 测试 / 常规工程文件」，允许执行测试与调试命令 |
| `READ_FILES` | `electron/video-cache-cleanup.js`、`electron/video-temp-cleanup.js`、`electron/paths.js`、`electron/caption-burn.js`、`electron/main.js`（IPC 段）、`electron/preload.js`、`index.html`（分区 + 脚本块）、`tests/video-cache-cleanup.test.js`、`tests/caption-save-final.test.js` |
| `WRITE_FILES` | **仅 3 个**：`electron/video-cache-cleanup.js`、`index.html`、`tests/video-cache-cleanup.test.js` |
| `FORBIDDEN_FILES` | `electron/store.js`、`electron/ai-voice-cleanup.js`、`electron/paths.js`、`electron/main.js`、`electron/preload.js`、`electron/video-source.js`、`Reports/**`、`.claude/**`、`.bs3-tmp/**`、任何真实 userData / 数据库文件 / 用户媒体文件 |
| `FORBIDDEN_ACTIONS` | 不得执行 Git 提交 / 推送 / 分支 / stash 等写操作；不得删除 `wip/` 下任何文件；不得修改 `wip/m4-1-subtitle-linkage.patch` |
| Bash 范围 | 仅允许 `npx vitest run ...`、`node --check ...`、`node .bs3-tmp/m3-verify-m41.js`（只读执行验收脚本）、以及只读查看命令（`Get-Content`/`Select-String`/`git diff` 等） |

**明确不做**（本阶段）：
- `savedVideo:` 标记与 `saved-videos/` 分组（= M4-2，另派）
- `store.js` 任何改动（P1-2 / O-1 / O-2 / O-3 全部另派）
- `listInternalAssets` 接线（P1-4，另派）
- `final` 正则单一真源（P1-3，另派）
- `temp/voices/voice-*.wav`（自动清理已覆盖，避免两套机制混淆）

---

## 2. 目标行为（验收标准即本节）

### 2.1 资产模型（已由 M3 逐行核实，无需重新调查）

`caption-burn.js` 在 `temp/videos/final/` 下用**同一个 stamp** 生成三种产物：

| 产物 | 命名规则 | 产生位置 | 扩展名 |
|---|---|---|---|
| 成品视频 | `final-<stamp>.mp4` | `caption-burn.js:294` | `.mp4` |
| 字幕（烧录用 ASS） | `sub-<stamp>.ass` | `caption-burn.js:307` | `.ass` |
| 冻结静帧 | `frz-<stamp>-<i><ext>` | `caption-burn.js:325` | `ext` **只可能是** `.png` 或 `.jpg`（`caption-burn.js:324`） |

`stamp = Date.now() + '-' + Math.random().toString(36).slice(2,8)`（`caption-burn.js:293`）
⇒ **stamp 本身含 `-`** ⇒ 解析 `frz-` 时**必须取最后一个 `-` 之前**的全部内容作为 stamp。

**视频与字幕/静帧的唯一关联手段就是完整 stamp**：无字段、无表、无映射。

### 2.2 必须实现的行为

| # | 行为 | 硬约束 |
|---|---|---|
| **B-1** | **联动删除**：final 组 purge 时，主视频 `final-<stamp>.mp4` 删除成功后，删除同 stamp 的 `sub-<stamp>.ass` 与 `frz-<stamp>-*` | stamp 必须**完整字符串精确相等**；禁止前缀 / 子串 / 模糊匹配 |
| **B-2** | **关联资源删除失败必须如实反馈**：记入 `items[]` 且 `failedCount` 递增，**不得静默吞掉**，**不得回滚主视频** | |
| **B-3** | **孤儿资源**：同 stamp 的 `final-*.mp4` 不存在的 `sub-*.ass` / `frz-*` ⇒ 单独成组、可清理 | 存在对应成品 ⇒ **不得**作为孤儿单独发 token（它随成品联动） |
| **B-4** | **无法解析出完整 stamp 的文件**（如 `sub-.ass`、`frz-abc.png`、`frz-x-01.jpg`）⇒ **fail-closed 保留**，不得删除 | 不得因为「看起来像」就删 |
| **B-5** | **扫描面限制**：新增扫描面**只能落在已有白名单根 `temp/videos/final` 内**；**不得新增白名单根** | 渲染层不得能传目录/绝对路径（`video-cache-cleanup.js:155-161`） |
| **B-6** | **沿用全部既有安全约束** | token 化（内存、10 分钟 TTL、一次性、上限 500）、`lstat` + `realpath` + 逐级路径组件检查、删除前身份比对（size + mtime + ino）、错误只回传错误码、组级 fail-closed |
| **B-7** | **不得放宽既有闸门** | `referenceSourcesComplete !== true` ⇒ 仍然 fail-closed 保留；`sourcesComplete` 不得有任何变化 |
| **B-8** | **不得修改 `store.js`** | `available.pubs` / `available.active` 仍恒 false ⇒ final 组整体仍受 L2-1 闸门拦截。**本阶段只做「一旦解封后行为正确」，不负责解封本身** |
| **B-9** | **UI**：final 组展示「关联字幕 N 个 / 关联静帧 N 个」；孤儿资源**单列**；清理结果如实反映联动删除数量 | 用 `textContent`，禁止 `innerHTML` 拼接用户数据 |

### 2.3 明确的安全边界（越界即失败）

```
可删： temp/videos/recorder/  temp/videos/final/（含 sub-/frz-）
永不删： videos/  work-videos/  voice-profiles/  temp/videos/source/  temp/videos/work/  saved-videos/
```
⇒ `saved-videos/` 在本阶段**完全不动**（M4-2 的事）。

---

## 3. 现有代码插入点（M3 已定位，行号基于 HEAD `30d67d0`）

`electron/video-cache-cleanup.js`（820 行）：

| 行号 | 内容 | 你要做什么 |
|---|---|---|
| `:31-33` | `RECORDER_VIDEO_PATTERN` / `FINAL_VIDEO_PATTERN` / `SIDECAR_SUFFIX` | 新增 `sub-` / `frz-` 解析常量与函数（**不改动** `FINAL_VIDEO_PATTERN` 本身，P1-3 另派） |
| `:38` | `const GROUP_KEYS = ['recorder', 'final']` | 扩展分组（孤儿资源独立成组）。⚠️ **每处用到 `GROUP_KEYS` 的地方都要同步**，尤其 `groupRoot` / `groupPattern` / `openFolder` |
| `:122-133` | `isOrphanSidecarName` / `isSidecarName` | 参考其 fail-closed 风格 |
| `:163-172` | `listInternalAssets` 注入 | 参考其「注入依赖」风格（`finalAssets` 若需依赖也走同样注入） |
| `:184-188` | `groupRoot` / `groupPattern` | **必须同步扩展**，否则新分组取不到根目录 |
| `:212-237` | `verifyTarget(group, absPath, expectedName, allowSidecar)` | 建议抽成 `verifyTargetInRoot(root, absPath, expectedName, nameOk)`，供成品与字幕/静帧共用 |
| `:294-297` | `emptyGroupStats` | 扩展新统计字段（关联字幕数 / 关联静帧数 / 孤儿数 / 未知数） |
| `:432-463` | `scanFinal(protectPath)` | ① 扫描 `sub-`/`frz-` 建索引；② 给每个成品条目挂上关联资源摘要 |
| `:465-509+` | `scanFinal` 主循环 | 孤儿资源单独成条 |
| `:655-729` | purge 主循环 | **★ 联动删除的核心落点**：主视频 `unlinkSync` 成功（`:723`）之后，删除同 stamp 关联资源 |
| `:731-754` | sidecar 处理（`group === 'recorder'` 分支） | **这是你最好的模板**：关联资源删除逻辑应与之同构（独立复核 + 独立 `unlink` + 失败只记入 `items[]`） |
| `:766` | `openFolder` 的 `GROUP_KEYS.includes(group)` | ⚠️ **新分组若不在 `main.js` 白名单内，`openFolder` 会取到 `undefined` 根目录**。参见 §5 已知陷阱 |

`electron/main.js:6455-6546`：`video-cache:scan` / `video-cache:open-folder` / `video-cache:purge` 三个 IPC。**本阶段 `main.js` 禁改** ⇒ 新分组必须能被现有 `scan`/`purge` 路径处理，且 `openFolder` 对新分组**必须安全拒绝**（见 §5 陷阱 2）。

`index.html`：分区容器 `#cfg-sec-cache` 在 `:2408`；final 组 `cfgCacheGroupFinal` `:2429` / `cfgCacheOpenFinal` `:2432` / `cfgCacheCleanFinal` `:2433` / `cfgCacheFinalStat` `:2434` / `cfgCacheFinalReasons` `:2436`；前端状态 `__cfgCacheState` `:3403-3419`；原因中文映射 `__cfgCacheReasonLabels` `:3430-3451`；`textContent` 渲染 `__cfgCacheSetText` `:3459-3464`；确认快照失效 `__cfgCacheInvalidateConfirm` `:3469-3478`。

---

## 4. 测试要求

### 4.1 必须新增的用例（`tests/video-cache-cleanup.test.js`）

| # | 用例 | 要求 |
|---|---|---|
| T1 | 关联字幕随成品联动删除 | 删 `final-A.mp4` 后 `sub-A.ass` 不存在 |
| T2 | 关联静帧随成品联动删除 | 删 `final-A.mp4` 后 `frz-A-0.png` / `frz-A-1.jpg` 不存在 |
| T3 | **不同 stamp 不被误伤** | `sub-B.ass`（`final-B.mp4` 不存在）在删 `final-A.mp4` 后**仍然存在** |
| T4 | **前缀陷阱** | `sub-A2.ass` 不得被 `final-A.mp4` 的联动删除误伤（stamp 含 `-`，须精确比对） |
| T5 | 孤儿资源单独成组 | 同 stamp 成品不存在的 `sub-C.ass` 出现在孤儿组，可拿到 token |
| T6 | 孤儿资源可被清理 | purge 后孤儿文件真的从磁盘消失 |
| T7 | **解析失败 fail-closed** | `sub-.ass` / `frz-abc.png` / `frz-x-01.jpg`（非法下标）**不被删除**，且原因可见 |
| T8 | 关联资源删除失败反馈 | 注入删除失败 ⇒ `failedCount` 递增且 `items[]` 有该条；主视频**仍已删除** |
| T9 | 计数正确 | `removedCount` / `failedCount` / `bytesFreed` 与磁盘实际一致 |
| T10 | **token 机制不变** | TTL 10 分钟、一次性、上限 500、跨组不可混用 |
| T11 | **真实场景（修正 stub）** | `tests/video-cache-cleanup.test.js:93-100` 的 `eligibleVerdict()` 是**恒 true 的 stub**，钉不住「生产不可达」。请补**至少一条**用真实 `store` 场景的用例，证明 final 组在 `referenceSourcesComplete !== true` 时**确实被保留** |
| T12 | 白名单根不被扩大 | 新扫描面只落在 `temp/videos/final`；`videos/`、`work-videos/`、`temp/videos/source/`、`temp/videos/work/`、`voice-profiles/`、`saved-videos/` **零误删**（用「文件仍存在」断言） |

### 4.2 必须保持全绿

```
npx vitest run tests/video-cache-cleanup.test.js
```
⇒ 既有 **96 条**必须仍全绿（你新增的是**增量**，不是替换）。

### 4.3 提交前自检（全部必须通过，缺一不可）

```powershell
cd C:/workspace/rokit/ai-launch-master
node --check electron/video-cache-cleanup.js          # 语法，必须 exit 0
npx vitest run tests/video-cache-cleanup.test.js       # 必须 96+ 你的新增，全绿
node ../.bs3-tmp/m3-verify-m41.js                     # 必须 13/13（不是 7/13！）
```

> ⚠️ **`m3-verify-m41.js` 是 M3 的独立验收闸门**：它直接驱动**真实生产模块** `electron/video-cache-cleanup.js`，在 `os.tmpdir()` 隔离目录里验证真实删除行为。
> **基线 = 7/13**（M3 于 2026-12-16 10:32 实测复现）。
> **你必须把它跑到 13/13**。若你跑不到 13/13，说明功能未完成，**不要交付**。
> 该脚本只读，允许执行，但**禁止修改**。

---

## 5. 设计参考（来自已回退的 `wip/m4-1-subtitle-linkage.patch`，**仅供借鉴，不得直接 apply**）

那个补丁的**思路**是对的，值得沿用：
- 抽出 `stampOfFinalName(name)`：从 `final-<stamp>.mp4` 取完整 stamp。
- 抽出 `parseFinalAssetName(name)`：返回 `{ kind: 'subtitle' | 'frame', stamp }`。
  - `sub-` 分支：取 `sub-` 与 `.ass` 之间的**全部**内容。
  - `frz-` 分支：取**最后一个 `-` 之前**的全部内容（因 stamp 含 `-`），其后必须是 `^(?:0|[1-9]\d*)\.(png|jpg)$`（`caption-burn.js:324` 只产 `.png`/`.jpg`，下标是十进制数组下标、无前导零）。
- `STAMP_PATTERN = /^[^\\/:*?"<>|]+$/`：stamp 不得含路径分隔符与 Windows 非法字符。
- `looksLikeFinalAssetName(name)`：**看起来像**但解析不出 stamp ⇒ fail-closed 保留（而不是静默忽略）。
- 抽出 `verifyTargetInRoot(root, absPath, expectedName, nameOk)`，让成品与字幕/静帧共用同一套复核（`lstat` + `realpath` + 逐级组件检查 + 边界检查）。
- 孤儿组**复用 `roots.final` 白名单根**，不新增白名单目录。

### ⚠️ 已知陷阱（那个补丁踩了或没处理的）

1. **补丁本身语法损坏**（`node --check` 不通过）⇒ 从 HEAD 重做。
2. **`openFolder` 的 `GROUP_KEYS` 陷阱**：`video-cache-cleanup.js:766` 用 `GROUP_KEYS.includes(group)` 取根目录。新分组若加入 `GROUP_KEYS` 但 `roots` 里没有对应项 ⇒ `roots[group]` 为 `undefined` ⇒ `mkdirSync(undefined)` 抛错。
   **本阶段 `main.js` 禁改**（`main.js` 的 open-folder 白名单只有 `recorder`/`final`）⇒ 新分组**要么**不进 `GROUP_KEYS`（改用独立常量 + 显式分发），**要么**在 `openFolder` 里显式拒绝。
   **无论哪种，必须保证 `openFolder('finalAssets')` 安全失败，不得抛未捕获异常。**
3. **`scan()` 的返回结构**：新分组要出现在 `scan()` 返回里 ⇒ `index.html` 侧要能渲染 ⇒ 前后端**分组键名必须一致**（`GROUP_KEYS` 的新增项名就是线协议）。
4. **`GROUP_KEYS` 每处扩展都要同步**：`groupRoot` / `groupPattern` / `openFolder` / `scan` / `purge` / `batchTokens` 初始化 / `emptyGroupStats` / 导出对象（`:812-818`）。

---

## 6. 停止条件（**重要**）

1. 实现完成 → 自跑 §4.3 三条命令，全绿。
2. **写交付报告** `Reports/ROKIT-CLEANUP-M4-1-IMPLEMENTATION-001.md`，内容包含：
   - 变更文件清单 + 每个文件的**变更要点**（不是贴全量 diff）
   - **实际执行的测试命令 + 通过/失败数字**（不接受「用例存在」作为通过证据）
   - `m3-verify-m41.js` 的 **13/13** 输出
   - `node --check` 的 exit 0
   - **已知局限 / 未覆盖情形**（明确声明，不夸大）
   - 授权边界遵守声明（只改了 3 个文件，未改 `store.js` / `main.js` 等）
3. **停下，等 M3 复核。** 不得自行进入 M4-2 / M4-4 / M4-5 / M4-6 / M4-7。

> M3 复核不通过 ⇒ M4 按复核意见返工，仍**不得**推进到下一阶段。

---

## 7. M3 侧验收闸门（M3 独立执行，不采信自报）

| # | 闸门 | 期望 |
|---|---|---|
| G-1 | `git diff --numstat` 确认**只改了 3 个文件** | `video-cache-cleanup.js` / `index.html` / `tests/video-cache-cleanup.test.js` |
| G-2 | `node --check electron/video-cache-cleanup.js` | exit 0 |
| G-3 | `npx vitest run tests/video-cache-cleanup.test.js` | ≥ 96 且**全绿** |
| G-4 | **8 文件 259 条回归**（§4.2 同款命令 + `video-temp-cleanup` 等） | **259 全绿**，一条不许少 |
| G-5 | `node .bs3-tmp/m3-verify-m41.js` | **13/13** |
| G-6 | 人工审阅：白名单根是否被扩大；`openFolder` 新分组是否安全失败；关联资源删除失败是否如实反馈 | 逐条确认 |

**G-1~G-5 任一不过 ⇒ 不得进入 M4-2。**

---

*本任务书由 M3 编写。M4 只读不改本文件。*
