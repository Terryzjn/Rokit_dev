# ROKIT-MANUAL-CLEANUP-COMPLETION-M4-TASKBOOK-001 · 手动清理功能实现任务书

- 日期：2026-12-16
- 发派方：M3（协调）
- 接收方：M4（程序员）
- 基线：分支 `main`，HEAD `30d67d0` + 工作区 M4-1 成果（3 文件未提交修改）
- 上级任务：`ROKIT-MANUAL-CLEANUP-COMPLETION-001`
- 检查点：`.claude/checkpoint.md` §0.6

> ⚠️ **范围硬边界**：本任务只实现**手动清理**（`videos/` + `saved-videos/`）。
> **不得**触碰自动清理（`video-temp-cleanup.js` / `ai-voice-cleanup.js`）、**不得**实现 M4-4 引用枚举修复、**不得**改动 `store.js` 的引用判定逻辑。

---

## 0. 功能范围（严格）

### 0.1 目标目录（**只有这两个**）

| 组 key | 目录 | 来源 |
|---|---|---|
| `savedVideos` | `<userData>/saved-videos/` | 用户点「保存视频」→ `video-source.js:531` `caption:save-final` 复制 |
| `retainedVideos` | `<userData>/videos/` | 用户点「保留录屏」→ `ai-demo.js:166` `retainRecording` 移动 |

### 0.2 明确排除（**绝不删除**，必须用测试钉住）

| 排除项 | 说明 |
|---|---|
| `work-videos/` | 作品关联成品归档，**永不**清理 |
| `unlinked-videos/` | ★ **该目录在仓库中不存在**（`paths.js:27-37` 九类目录里没有它）⇒ 无需实现，但**不得**创造它 |
| `temp/videos/{recorder,final,work,source}/` | 临时目录，属既有自动/手动缓存清理，不属本任务 |
| `voice-profiles/`、`temp/voices/` | 配音相关 |
| 任何 `finalVideo:` 映射指向的文件 | 即使它恰好落在上述两个目录内 |

### 0.3 与既有机制的关系

- `video-cache-cleanup.js`（既有手动缓存清理，3 组 `recorder`/`final`/`finalAssets`）**保持原样，不改一行**。
- 本任务**新建独立模块** `electron/manual-video-cleanup.js`（M3 决策 D-19）—— 目录、正则、删除内核、IPC、token 全部独立，避免污染 M4-1 已验收基线。

---

## 1. 设计裁定（M3 已定，**照做，不自行改口径**）

### D-19 · 新建独立模块

`electron/manual-video-cleanup.js`，导出 `createManualVideoCleanup(deps)`，形状对齐既有 `createVideoCacheCleanup`：
- `deps.roots`：`{ savedVideos, retainedVideos }`（**必填**，缺任一 ⇒ 抛错）
- `deps.listSavedVideoMarkers`：`() => [{ key, path, bytes, mtimeMs }]`
- `deps.listRetainedVideoMarkers`：可选（默认从 `settings_kv` 同前缀读取）
- `deps.assessReferences`：`({ group, absPath }) => { referenced: bool, complete: bool, error }`
- `deps.openPath`：`(dir) => Promise<string>`

### D-20 · 两个组的文件名白名单

| 组 | 允许的文件名 | sidecar | 标记 |
|---|---|---|---|
| `savedVideos` | `*.mp4`（`path.extname === '.mp4'`，大小写不敏感） | 无 | **必须有** `savedVideo:` 标记且指纹一致 |
| `retainedVideos` | `^[a-f0-9]{8,32}\.(webm\|mp4\|mov\|mkv)$`（同 `RECORDER_VIDEO_PATTERN`） | **必须有**同名 `.meta.json` | 无需标记（sidecar 即身份证明） |

**非法文件名** ⇒ 受保护，原因码 `name-not-allowed`，**不是**直接跳过（要计入统计与展示）。

### D-21 · `savedVideo:` 标记机制

- 存储：`settings_kv`，键前缀 **`savedVideo:`**（**不新增表**）。复用既有 `store.js:3982` `upsertSettingKv` / `:3993` `getSettingKv` / `:4002` `deleteSettingKv` / `:4016` `_listSettingKv(prefix)`。
- **键**：`savedVideo:` + 规范化绝对路径的 **sha256 hex**（避免 Windows 路径含 `\`、`:` 直接作键）。
  - 规范化口径必须与 `manual-video-cleanup.js` 的 `pathKey()` **完全一致**（win32 小写 + `path.resolve`）。
  - ⚠ 键里存的是**哈希**，所以 `listSavedVideoMarkers()` 必须返回**明文 path** 供比对 ⇒ **值**里存 JSON：`{ path, bytes, mtimeMs, savedAt }`。
- **写入点（唯一）**：`video-source.js` `caption:save-final` 复制成功（`:587` `fs.copyFileSync` 之后、`:590-594` 校验之后）。
  - 指纹取**目标文件**的 `stat`（`size` / `mtimeMs`）。
- **读取**：`store.js` 新增**公开**方法 `listSavedVideoMarkers()`，返回 `[{ key, path, bytes, mtimeMs }]`。
  - ⚠ `_listSettingKv` 在 JSON 兜底模式下返回 `[{k, v}]`，在 sqlite 模式返回 `[{k, v}]` —— **两种模式字段名一致**，可用。
  - ⚠ **值解析失败 / 路径为空 / 非字符串 ⇒ 该标记视为损坏**，对应文件受保护（原因码 `marker-corrupt`），**不得**静默跳过。
- **删除**：文件删除成功后删除对应标记（`deleteSettingKv`）。标记删除失败 ⇒ 记入 `items[]`，`failedCount` 递增，**不得**静默。

### D-22 · `videos/` 的身份保护

- `retainRecording` 产出的文件**必然**带同名 `.meta.json` sidecar（`ai-demo.js:213` `destMeta = dest + '.meta.json'`）。
- **sidecar 缺失 ⇒ 无法确认身份 ⇒ 受保护**，原因码 `no-sidecar`。
- 删除主视频成功后，**同时删除 sidecar**（sidecar 是它的附属物）；sidecar 删除失败 ⇒ 记入 `items[]` 并 `failedCount` 递增。
  - ⚠ 删除顺序：**先删主视频，成功后再删 sidecar**。sidecar 删失败 ⇒ 主视频已删、sidecar 残留 ⇒ 记为 **partial**（`status: 'failed'` + `detail`），**不得**报成功。
- 反之，**孤儿 sidecar**（有 `.meta.json` 但主视频不在）⇒ **不单独删除**（首版不做孤儿 sidecar 清理），只统计展示。

### D-23 · 引用保护（对这两个目录）

- 因这两个目录**从不**被 `finalVideo:` 映射引用（F-7），且不参与计划 `copy[].videoPath` ⇒ 引用检查的**预期结果**是「无引用」。
- **但仍必须真实查询**：`deps.assessReferences` 由主进程注入，内部调用 `store.collectAssetReferences(absPath, { managed: false })`。
  - 该函数的 `sourcesComplete` **恒为 false**（`available.pubs`=false、`available.active`=false，F-11）⇒ **不能**用它直接放行。
  - 因此判定口径：**只认「明确确认有引用」为阻断**（`references.length > 0` ⇒ 受保护，原因码 `referenced`）。
  - `references.length === 0` **不**等于「已确认无引用」⇒ **不据此放行**，而是继续走其它判据（标记 / sidecar / 命名）。
  - ⚠ **查询抛错 ⇒ 该文件受保护**（原因码 `reference-check-failed`），**不得**放行。
- ⇒ 净效果：引用检查的作用是「**发现引用就保护**」，不是「无引用就放行」。这符合 fail-closed。

### D-24 · 其它必须落实的保护

| 保护 | 实现 |
|---|---|
| **路径保护** | 目标必须落在 `roots[group]` 之内（严格子目录判定，非字符串前缀比较）；`realpath` 后再判一次；逐级路径组件不得是 symlink/junction。**复用** `video-cache-cleanup.js:127-199` 的 `normalizeAbs` / `pathKey` / `isInsideRoot` / `tryRealpath` / `safeLstat` / `checkPathComponents`（**复制到新模块**，不改原模块） |
| **符号链接** | `lstat.isSymbolicLink()` ⇒ 拒绝（`symlink`） |
| **目录** | 非普通文件 ⇒ 拒绝（`not-regular-file`） |
| **身份复核** | 删除前重新 `lstat`，比对 `size` + `mtimeMs`（+ `ino` 可用则必比）—— **复用** `identityMatches`（`video-cache-cleanup.js:177-188`）；不匹配 ⇒ `changed-since-scan` |
| **token 化** | 扫描时发一次性 token（内存 Map）；TTL **10 分钟**；一次性消费（用后即删）；单批上限 **500**。**渲染层绝不传路径** |
| **权限保护** | 删除目标**只能**来自 token 反查；`purge` 只接受 `tokens: string[]` |
| **DB 保护** | 删除成功后同步删除标记；标记删除失败 ⇒ 记失败（见 D-21） |
| **Fail-closed** | 扫描失败 ⇒ 该组 `error` 非空且 `ok:false`，**绝不**返回空目录当正常；枚举异常 ⇒ 该组全部受保护 |

---

## 2. 功能完整性清单（逐项必须有实现 + 测试）

| # | 项 | 实现位置 | 验收 |
|---|---|---|---|
| F-1 | **扫描** | 新模块 `scan()` | 列出两个目录全部普通文件 + 统计 |
| F-2 | **统计** | `totalCount` / `totalBytes` / `eligibleCount` / `eligibleBytes` / `protectedCount` / `protectedBytes` | 数字与磁盘实际一致 |
| F-3 | **文件列表展示** | `scan()` 返回 `items[]`：`{ name, group, size, mtimeMs, eligible, reason }`（**不含绝对路径**） | UI 能逐条渲染 |
| F-4 | **用户选择** | UI 复选框；前端只累积 **token** | 选中项 = token 数组 |
| F-5 | **删除前确认** | UI 二次确认框：显示「将删除 N 个文件 / 共 X MB」，列出文件名；「取消」**绝不**调用 purge | 测试断言取消后 purge 未被调用 |
| F-6 | **引用及保护检查** | D-21/D-22/D-23 | 受保护项带原因码 |
| F-7 | **删除执行** | `purge({ tokens })` | token 化，一次性 |
| F-8 | **删除进度** | UI 分批提交（每批 ≤ 100 token）后更新进度文本 | 进度数值 = 已处理 / 总数 |
| F-9 | **成功与失败结果反馈** | `purge` 返回 `removedCount` / `skippedCount` / `failedCount` / `bytesFreed` / `items[]`（每条含 `status` / `reason` / `detail`） | ★ 失败**必须**显示，**不得**伪装成成功 |
| F-10 | **数据库一致性** | D-21（标记同步删除） | 标记与文件状态同步 |
| F-11 | **异常处理** | 扫描/删除异常 ⇒ `ok:false` + 错误码（**绝不**泄露绝对路径） | 错误消息不含路径 |

---

## 3. 授权边界

| 项 | 内容 |
|---|---|
| `READ_FILES` | `electron/video-cache-cleanup.js`（**只读**，参考安全内核）、`electron/store.js`（**只读**，参考 `settings_kv` API 与 `collectAssetReferences`）、`electron/main.js`（IPC 段只读）、`electron/preload.js`、`electron/paths.js`、`electron/ai-demo.js`、`electron/video-source.js`、`index.html`（设置页分区 + 脚本块）、`tests/video-cache-cleanup.test.js`、`tests/caption-save-final.test.js`、`tests/manual-recording-retain.test.js` |
| `WRITE_FILES` | **7 个**：`electron/manual-video-cleanup.js`（**新建**）、`electron/store.js`（**仅**新增 `listSavedVideoMarkers()` + 标记写入/读取辅助，**不得**改引用判定逻辑）、`electron/video-source.js`（**仅** `caption:save-final` 成功后写标记）、`electron/ai-demo.js`（**仅** `retainRecording` 成功后写标记 —— 若 D-22 的 sidecar 判据已足够，**可省略**）、`electron/main.js`（**仅**新增 IPC 段）、`electron/preload.js`（**仅**新增窄 API）、`index.html`（**仅**新增设置页分区） |
| `WRITE_FILES`（测试） | `tests/manual-video-cleanup.test.js`（**新建**）、`tests/caption-save-final.test.js`（可追加标记相关用例） |
| `FORBIDDEN_FILES` | `electron/video-cache-cleanup.js`（★ **禁止修改** —— M4-1 已验收成果）、`electron/video-temp-cleanup.js`（★ 自动清理，禁止）、`electron/ai-voice-cleanup.js`（★ 自动清理，禁止）、`electron/paths.js`、`electron/recorder.js`、`electron/caption-burn.js`、`electron/plan-github-executor.js`、`electron/plan-wechat-executor.js`、`electron/plan-youtube-executor.js`、`Reports/**`、`.claude/**`、`.bs3-tmp/**`、任何真实 userData / 数据库 / 用户媒体文件 |
| `FORBIDDEN_ACTIONS` | 不得 Git 提交 / 推送 / 分支 / stash / checkout；不得做数据库迁移；不得删除任何用户真实数据；**不得**改动 `video-cache-cleanup.js` 的 `GROUP_KEYS` 或 `roots`；**不得**让 `sourcesComplete` 发生任何变化 |
| Bash 范围 | `npx vitest run ...`、`node --check ...`、只读查看命令 |

### ★ 不得覆盖或丢弃的既有未提交修改

当前工作区有 **3 个文件**的未提交修改（M4-1 成果）：
`electron/video-cache-cleanup.js`（+376/−31）、`index.html`（+119/−16）、`tests/video-cache-cleanup.test.js`（+835/−0）。

- `index.html` **在允许修改范围内**，但改动必须**追加**，**不得**回退 M4-1 的既有改动（`git diff --numstat` 只会变大，绝不能变小）。
- `electron/video-cache-cleanup.js` 与 `tests/video-cache-cleanup.test.js` **禁止修改**。

---

## 4. 实现要点（照做）

### 4.1 新模块骨架

```js
'use strict';
// Rokit · 手动清理（用户主动保存的视频）
//   · 只清理 <userData>/saved-videos/ 与 <userData>/videos/ 两个固定目录
//   · 渲染层永不提交路径，只提交主进程扫描阶段发放的一次性 token
//   · 安全内核与 electron/video-cache-cleanup.js 保持同构（独立复制，不共用文件）

const GROUP_KEYS = ['savedVideos', 'retainedVideos'];
const TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_PURGE_TOKENS = 500;
const SAVED_VIDEO_MARKER_PREFIX = 'savedVideo:';
const RECORDER_VIDEO_PATTERN = /^[a-f0-9]{8,32}\.(webm|mp4|mov|mkv)$/i;
const SIDECAR_SUFFIX = '.meta.json';

function createManualVideoCleanup(deps) { /* ... */ }
module.exports = {
  createManualVideoCleanup, GROUP_KEYS, TOKEN_TTL_MS, MAX_PURGE_TOKENS,
  SAVED_VIDEO_MARKER_PREFIX, RECORDER_VIDEO_PATTERN, SIDECAR_SUFFIX
};
```

### 4.2 `scan()` 返回形状

```js
{
  ok: true,
  scannedAt: <ms>,
  groups: {
    savedVideos:    { group, root: null, exists, blocked, blockedReason, error,
                       totalCount, totalBytes, eligibleCount, eligibleBytes,
                       protectedCount, protectedBytes, items: [ { name, size, mtimeMs, eligible, reason, token } ] },
    retainedVideos: { ...同上... }
  }
}
```
- `root` **一律为 `null`**（不泄露绝对路径）。
- `items[].token` 只在 `eligible === true` 时有值。

### 4.3 `purge()` 返回形状

```js
{ ok: true, removedCount, skippedCount, failedCount, bytesFreed,
  items: [ { name, group, status: 'removed'|'skipped'|'failed', reason, bytes, detail } ] }
```
- `status` 三态严格区分。`failed` ⇒ `reason` 必须是**非空**的原因码。
- `bytesFreed` 只累加真正删除成功的字节。

### 4.4 原因码（统一，前端做中文映射）

| 原因码 | 含义 | 受保护 |
|---|---|---|
| `no-marker` | `saved-videos/` 文件无 `savedVideo:` 标记 | ✅ |
| `marker-stale` | 标记指纹与当前文件不符 | ✅ |
| `marker-corrupt` | 标记内容损坏 / 解析失败 | ✅ |
| `no-sidecar` | `videos/` 文件缺 `.meta.json` sidecar | ✅ |
| `name-not-allowed` | 文件名不在白名单 | ✅ |
| `referenced` | 被 `finalVideo:` 映射 / 计划引用 | ✅ |
| `reference-check-failed` | 引用查询异常 | ✅ |
| `path-escape` | 路径越界 | ✅ |
| `symlink` / `not-regular-file` | 符号链接 / 非普通文件 | ✅ |
| `changed-since-scan` | 扫描后文件被改动 | ✅ |
| `token-expired` / `invalid-or-expired-token` | token 失效 | ✅ |
| `marker-delete-failed` | 文件已删但标记清理失败 | ❌（记 failed） |

### 4.5 主进程接线（`main.js`）

```js
// 新增 IPC（窄 API）：
//   manual-cleanup:scan        —— 无参数
//   manual-cleanup:open-folder —— 只接受 'savedVideos' | 'retainedVideos'
//   manual-cleanup:purge       —— 只接受 { tokens: string[] }
```
- `roots` 由 `paths.getDataPathUnder(userData, paths.RELATIVE_DIRS.savedVideos / .videos)` 计算。
- `listSavedVideoMarkers` ⇒ 注入 `store.listSavedVideoMarkers()`。
- `assessReferences` ⇒ 注入 `store.collectAssetReferences(absPath, { managed: false })` 的包装（**只读**）。
- `openPath` ⇒ `shell.openPath(dir)`。
- ★ 错误只回传错误码，**绝不**把含绝对路径的 `err.message` 送到渲染层（对齐 `main.js:6464-6471` 既有做法）。

### 4.6 preload（`preload.js`）

```js
manualCleanupScan: () => ipcRenderer.invoke('manual-cleanup:scan'),
manualCleanupOpenFolder: (group) => ipcRenderer.invoke('manual-cleanup:open-folder', { group: String(group || '') }),
manualCleanupPurge: (tokens) => ipcRenderer.invoke('manual-cleanup:purge', { tokens: Array.isArray(tokens) ? tokens.map(String) : [] })
```
- **不透传** `dryRun`（对齐既有 `videoCachePurge` 的做法）。

### 4.7 前端（`index.html`）

- 新增设置页分区（**追加**，不动 M4-1 的 `cfg-sec-cache` 内容）：
  - 分区容器 `id="cfg-sec-manual-cleanup"`；标题「🗑️ 手动清理（用户保存的视频）」。
  - 说明文字必须写明：**只清理 `videos/`（保留的录屏）与 `saved-videos/`（保存的成品）；不会动 `work-videos/`、临时目录与已发布作品。**
  - 「重新扫描」按钮 + 状态文本。
  - 两个分组块（`savedVideos` / `retainedVideos`）：统计行 + **文件清单**（复选框 + 文件名 + 大小 + 状态/原因）。
  - 「清理所选」按钮 → 弹出**二次确认框**（列出将删除的文件名与总字节）→ 「确认清理」才调用 purge。
  - 「取消」**绝不**调用 purge。
  - 结果区：显示 `removedCount` / `skippedCount` / `failedCount` / `bytesFreed`；**失败项必须逐条列出**（文件名 + 原因），**不得**只显示成功数。
  - ★ 所有文件名 / 原因**一律用 `textContent`** 写入，绝不拼 `innerHTML`（对齐既有 M4-1 的做法）。
  - 分批删除：每批 ≤ 100 token，逐批更新进度文本「已处理 X / N」。

---

## 5. 测试要求

### 5.1 新建 `tests/manual-video-cleanup.test.js`

- ⚠ **一切文件系统写入必须在 `os.tmpdir()` 下的隔离目录**（沿用既有 `tests/video-cache-cleanup.test.js` 的隔离模式）。**绝不**触碰真实 userData / 用户视频。

### 5.2 必须覆盖的用例（≥ 22 条）

| # | 用例 | 断言要点 |
|---|---|---|
| T1 | 扫描 `saved-videos/`：有标记 + 指纹一致 | `eligibleCount` 含它；有 token |
| T2 | 扫描 `saved-videos/`：**无标记** | 受保护，`reason === 'no-marker'`，**无 token** |
| T3 | `saved-videos/` 标记指纹**不符**（改 size/mtime） | 受保护，`reason === 'marker-stale'` |
| T4 | `saved-videos/` 标记**内容损坏**（非法 JSON） | 受保护，`reason === 'marker-corrupt'` |
| T5 | `saved-videos/` 文件名**非 .mp4** | 受保护，`reason === 'name-not-allowed'` |
| T6 | 扫描 `videos/`：有 sidecar | 可删，有 token |
| T7 | 扫描 `videos/`：**无 sidecar** | 受保护，`reason === 'no-sidecar'` |
| T8 | 扫描 `videos/`：文件名不符白名单 | 受保护，`reason === 'name-not-allowed'` |
| T9 | **排除目录零误删**：`work-videos/` / `temp/videos/{recorder,final}` 里的文件 | 清理后**文件仍存在**（用"文件仍存在"断言，不接受只断言 UI） |
| T10 | `unlinked-videos/` | 该目录**不存在于** `paths.RELATIVE_DIRS`（断言源码不含它） |
| T11 | **被引用文件不能删**：注入 `assessReferences` 返回有引用 | 受保护，`reason === 'referenced'`；purge 后文件仍存在 |
| T12 | **引用查询异常** | 受保护，`reason === 'reference-check-failed'`；文件仍存在 |
| T13 | **身份异常时拒绝删除**：扫描后修改文件内容 | purge 时 `skipped`，`reason === 'changed-since-scan'`；文件仍存在 |
| T14 | **路径逃逸**：token 指向根目录外的文件 | 拒绝（`path-escape`）；根外文件仍存在 |
| T15 | **符号链接拒绝**：根内放一个指向根外的 symlink | 受保护，`reason === 'symlink'`；**外部文件仍存在** |
| T16 | **数据库异常时安全终止**：标记删除抛错 | `failedCount === 1`，`status === 'failed'`，`reason === 'marker-delete-failed'`；**不得**报成功 |
| T17 | **用户取消确认** | （前端层）取消后 purge 未被调用 —— 用源码/逻辑断言实现 |
| T18 | **部分删除失败**：让其中一个目标 unlink 抛错 | `removedCount` 与 `failedCount` 分开计；失败项有原因；成功项真被删 |
| T19 | **删除进度与最终结果准确性** | `removedCount` / `skippedCount` / `failedCount` / `bytesFreed` 与磁盘实际一致 |
| T20 | **token 一次性**：同一 token 提交两次 | 第二次 `skipped`，`reason === 'invalid-or-expired-token'`；文件只删一次 |
| T21 | **token 过期** | `reason === 'token-expired'` |
| T22 | **扫描失败 fail-closed** | 目录读取抛错 ⇒ 该组 `ok:false` / `error` 非空，**不返回空目录当正常** |
| T23 | **删除后 DB 一致**：删除 `saved-videos/` 文件后 | 对应 `savedVideo:` 标记已被删除 |
| T24 | **`videos/` sidecar 一致**：删除主视频 | sidecar 一并删除 |
| T25 | **部分删除（sidecar 删失败）** | `status === 'failed'` + detail 说明主视频已删、sidecar 残留；**不得**报成功 |

### 5.3 必须保持全绿

```powershell
cd C:/workspace/rokit/ai-launch-master
node --check electron/manual-video-cleanup.js
node --check electron/store.js
node --check electron/main.js
node --check electron/preload.js
node --check electron/video-source.js
npx vitest run tests/manual-video-cleanup.test.js
# 既有套件一条不许少、不许弱化：
npx vitest run tests/video-cache-cleanup.test.js tests/video-temp-cleanup.test.js \
  tests/p03-final-video-cleanup-gate.test.js tests/p11-collect-asset-references.test.js \
  tests/p02-delete-side-fail-open.test.js tests/work-video-reclaim.test.js \
  tests/ai-voice-cleanup.test.js tests/pubs-survive-work-delete.test.js \
  tests/caption-save-final.test.js tests/manual-recording-retain.test.js \
  tests/paths.test.js
```

#### ★ 基线数字（2026-12-16 M3 亲自实测，作为验收基线）

| 套件 | 基线 | 说明 |
|---|---|---|
| 8 文件回归（video-cache / video-temp / p03 / p11 / p02 / work-video-reclaim / ai-voice / pubs-survive） | **284 条全绿** | ★ 交付后必须仍是 284 条全绿 |
| `node .bs3-tmp/m3-verify-m41.js` | **14/14** | ★ M4-1 不得回退 |
| `tests/caption-save-final.test.js` | **9 条全绿** | 可追加标记用例，不得减少 |
| `tests/manual-recording-retain.test.js` | **13 条全绿** | 不得减少 |
| `tests/paths.test.js` | **21 条全绿** | 不得减少 |
| `tests/store.test.js` | **24 条中 23 条失败（既有环境问题，见下）** | ⚠ **不是本任务引入** |

#### ⚠ `tests/store.test.js` 的既有失败（M3 已核实，**不是本任务的锅**）

- **根因**：`better-sqlite3` 原生模块是按 Electron ABI（`NODE_MODULE_VERSION 135`）编译的，而本机 Node.js 需要 `137` ⇒ `new Store(dbPath)` 时 `mode === 'error'` ⇒ 23 条依赖 SQLite 的用例失败。
- **证据**：`electron/store.js` 的 `initError` 字段原文 = `The module '...better_sqlite3.node' was compiled against a different Node.js version using NODE_MODULE_VERSION 135. This version of Node.js requires NODE_MODULE_VERSION 137.`
- **`store.js` 工作区零修改**（`git diff --numstat -- electron/store.js` 为空，HEAD `30d67d0` 未变）⇒ 与本任务无关。
- **项目既有处置**：不重建原生模块；改用 `tests/helpers/plan-store.js` 的 `loadStoreFresh(blockNodeSqlite)` —— 屏蔽 `better-sqlite3` 后走 Node 内置 `node:sqlite`（**同样是真 SQLite**），或两个都屏蔽走 JSON 兜底。两条都是**生产代码的真实分支**。
- ★ **M4 的新测试文件若要碰 store，必须复用 `tests/helpers/plan-store.js`**（`loadStoreFresh` / `restoreDrivers` / `makeTmpDir` / `rmTmpDir`），**不要**直接 `require('../electron/store')` —— 否则会踩同一个 ABI 坑，得出「实现有缺陷」的假结论。
- **交付报告要求**：把 `tests/store.test.js` 的 23 条失败作为**既有基线**如实列出，并给出「改动前后失败条数相同」的证据（预期 23 → 23）。**不得**声称修好了它（本任务不碰自动清理 / 迁移 / 原生模块重建）。

---

## 6. 交付报告

写 `Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-M4-IMPLEMENTATION-001.md`：
1. **逐项对照** F-1 ~ F-11：每项写「实现位置（文件:行号）/ 实现方式 / 对应测试用例编号」。
2. **安全保护机制逐条对照** D-19 ~ D-24 + §1 的保护表：每条写「实现位置 + 证据（代码片段或测试断言）」。
3. **实际执行的命令 + 通过/失败数字**（既有套件给**前后对比**）。
4. `node --check` 五个文件的 exit 0。
5. **已知局限 / 未覆盖情形**（明确声明，不夸大）。
6. **授权边界遵守声明**（列出实际改动的文件清单 + `git diff --numstat`）。
7. **未完成项 / 需要 M3 裁定的问题**。

**停下，等 M3 复核。** 不得自行进入 M4-4 / 自动清理 / 其它历史任务。

---

## 7. M3 侧验收闸门

| # | 闸门 | 期望 |
|---|---|---|
| G-1 | `git diff --numstat` | `video-cache-cleanup.js` 与 `tests/video-cache-cleanup.test.js` **零变化**；`index.html` 增量**只增不减** |
| G-2 | `node --check` × 5 文件 | 全部 exit 0 |
| G-3 | `npx vitest run tests/manual-video-cleanup.test.js` | **全绿**，用例数 ≥ 22 |
| G-4 | 8 文件回归 + 5 个既有套件 | **284 条 + 既有条数**，一条不许少 |
| G-5 | `node .bs3-tmp/m3-verify-m41.js` | **14/14**（M4-1 不得回退） |
| G-6 | 人工审阅：§1 全部保护项逐条打勾 | 逐条确认 |
| G-7 | **人工验收脚本**：在 `os.tmpdir()` 隔离目录驱动真实生产模块，验证「引用保护 / 身份保护 / 路径保护 / fail-closed」 | 独立脚本全通过 |
| G-8 | `sourcesComplete` 未被翻转 | 断言 `available.pubs` / `available.active` 仍 false |
| G-9 | **人工审查 `index.html` 增量** | 无 innerHTML 拼接；取消确认不调 purge；失败项逐条展示 |

**G-1 ~ G-5 任一不过 ⇒ 不得交付。**

---

*本任务书由 M3 编写。M4 只读不改本文件。*
