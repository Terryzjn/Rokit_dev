# Rokit 清理功能开发续接报告

| 项 | 值 |
|---|---|
| 报告文件 | `Reports/ROKIT-CLEANUP-DEV-HANDOVER-REPORT-001.md` |
| 日期 | 2026-12-15 |
| 执行者 | M3（协调员 / 调查） |
| 任务书 | ROKIT-PROJECT-REORIENTATION-AND-CLEANUP-PREP-001 |
| 性质 | **只读调查 + 报告**：未修改任何源码 / 测试 / 配置 / 生产数据；未执行 Git 写操作；未派发 M4 实施任务 |
| 证据口径 | **以当前工作区源码为准**；历史报告仅用于追溯设计与变更，不作为现状依据 |

---

## §0 一句话结论

> 清理功能**不是「没做」，而是「做到了安全闸门就停住了」**：
> **自动侧与手动侧的成品视频（final 组）现在一条都删不掉**（`sourcesComplete` 恒为 false，P1-2 / P1-4 均未实施）；
> 而用户真正要的「手动清理 `videos/` + `saved-videos/`」**在渲染层和后端都完全不存在**——设置页现有的「🧹 视频缓存管理」管的是临时目录，正是用户明确排除的「临时文件管理器」。
>
> **另有一条更紧急的发现：工作区的 `electron/video-cache-cleanup.js` 存在语法错误，`node --check` 不通过，`main.js:63` 顶层 require 它 ⇒ Electron 主进程当前无法启动。**

---

## §1 本轮最重要的三个发现（按严重度）

### 1.1 【P0 · 阻塞】工作区 `video-cache-cleanup.js` 语法错误，主进程无法启动

`ai-launch-master/electron/video-cache-cleanup.js:321-337` 有一段**孤儿代码块**——改造 `verifyTarget()` 时，用新的 `verifyTargetInRoot()` 替换了函数体，但**旧函数体的尾部 10 行 + 一个多余的 `}` 没有删掉**：

```js
321  function verifyFinalAssetTarget(absPath, expectedName, expectedStamp) {
322    return verifyTargetInRoot(roots.final, absPath, expectedName, function (name) {
323      const parsed = parseFinalAssetName(name);
324      return !!parsed && parsed.stamp === expectedStamp;
325    });
326  }
327    const lst = safeLstat(fsMod, absPath);        // ← 孤儿：absPath 不在��作用域
328    if (!lst) return { ok: false, reason: 'file-missing' };
329    if (lst.isSymbolicLink()) return { ok: false, reason: 'symlink' };
330    if (!lst.isFile()) return { ok: false, reason: 'not-regular-file' };
331    const real = tryRealpath(fsMod, absPath);
332    if (!real) return { ok: false, reason: 'path-unresolvable' };
333    if (!isInsideRoot(rootReal, real)) return { ok: false, reason: 'path-escape' };
334    const comp = checkPathComponents(fsMod, rootReal, real);
335    if (!comp.ok) return { ok: false, reason: comp.reason };
336    return { ok: true, stat: lst, real: real, rootReal: rootReal };
337  }                                                 // ← 多余的 }
```

实测：

```
$ node --check electron/video-cache-cleanup.js
SyntaxError: Unexpected token '}'   (line 987)
```

后果链：

- `electron/main.js:63` `const videoCacheCleanup = require('./video-cache-cleanup');` 是**顶层 require** ⇒ 抛错 ⇒ **Electron 主进程根本起不来**。
- `tests/video-cache-cleanup.test.js`（96 例）与 `tests/p11-collect-asset-references.test.js`（33 例）**整文件无法加载**，合计 **129 条用例当前无法运行**。
- 该编辑是**未完成的 M4-1（字幕 / 静帧联动删除）**：`finalAssets` 分组**只声明未实现**——
  - `GROUP_KEYS = ['recorder','final','finalAssets']`（:52）、`batchTokens.finalAssets`（:252）已加；
  - 但 `scan()`（:729-741）**只返回 `{recorder, final}`**，没有 `scanFinalAssets()`；
  - `verifyFinalAssetTarget()`（:321）**零调用点**；
  - `purge()` 里**没有**「final 主视频删成功后联动删除同 stamp 字幕 / 静帧」的分支；
  - 附带缺陷：`openFolder('finalAssets')` 会因 `GROUP_KEYS.includes` 通过而取到 `roots.finalAssets === undefined` ⇒ `mkdirSync(undefined)`（当前被 `main.js:6502` 白名单挡住，不可达）。
- **HEAD 版本（`30d67d0`，820 行）语法正确** ⇒ 直接回退该文件即可恢复运行；M4-1 需要重做。

### 1.2 【P0 · 功能封存】final 组在自动侧与手动侧**一条都删不掉**

根因链（每一环都已逐行复核）：

| 环 | 事实 | 证据 |
|---|---|---|
| 1 | `sourcesComplete = available.mapping && available.plan && available.pubs && available.active && !error && !unconfirmed` | `store.js:4259-4260` |
| 2 | `available.pubs` **恒 false** —— `pubs` 表**没有 `video_path` 列**（只有 `video_id`）。全部迁移已逐条复核，无一条加过 `video_path` | `store.js:235-238`（建表）、`383-388`、`560-563`、`580-585`、`591-593`、`883-885`；探测逻辑 `store.js:4099-4122` |
| 3 | `available.active` **恒 false** —— `listInternalAssets` 只注入了 `video-cache-cleanup`（用于 recorder 组活动保护），**从未注入** `store.assessFinalVideoCleanup` | 注入点 `main.js:79-81`；三个调用点 `main.js:89`、`main.js:2225-2227`、`video-temp-cleanup.js:192` 均**只传 `{managed:...}`** |
| 4 | ⇒ `referenceSourcesComplete` 恒 false | `store.js:4399-4402` |
| 5 | 自动侧闸门恒拦 | `video-temp-cleanup.js:204` `if (gateEnabled && verdict.referenceSourcesComplete !== true) { skip(...) }`（`gateEnabled` 默认 true，生产侧**无人**传 `gateEnabled:false`） |
| 6 | 手动侧恒判不完整 | `video-cache-cleanup.js:567-576` → `code:'reference-sources-incomplete'` ⇒ 不发 token |

**⇒ P1-2（pubs 列）与 P1-4（活动资产接线）均未实施。**

**recorder 组不受影响**——它直接用 `listInternalAssets()`，不经过 `sourcesComplete`。

### 1.3 【P1 · 范围错位】用户要的「手动清理」**完全不存在**

设置页现有的「🧹 视频缓存管理」（`index.html:2404-2449` HTML + `3395-3796` JS + 导航 `:2294`）是**真实可用、真实走 IPC** 的功能，但它管的是：

- `temp/videos/recorder/`（手动录屏**临时**文件）
- `temp/videos/final/`（配音合成**临时**成品）

——**正是用户明确排除的「临时文件管理器」**。它自己的文案就写着「只会删除本机临时目录里的文件，**不会**动已发布作品、已保存视频」（`index.html:2412`）。

针对 `videos/` + `saved-videos/` 的手动清理：**渲染层零代码、IPC 零通道、后端零实现、测试零用例。**

---

## §A 项目整体认识

### A.1 运行时结构

| 层 | 位置 | 规模 | 说明 |
|---|---|---|---|
| 主进程 | `ai-launch-master/electron/main.js` | 352 KB | 全部 IPC 注册、路径白名单、归档/回收逻辑 |
| 预加载桥 | `electron/preload.js` | 25 KB | `contextBridge.exposeInMainWorld('api', {...})`，只暴露窄范围方法 |
| 渲染层 | `index.html` | **1.4 MB** | 单文件应用，JS/CSS 全内联；无构建步骤 |
| 存储 | `electron/store.js` | 247 KB | 驱动顺序：`better-sqlite3` → `node:sqlite` → **JSON 兜底** |
| 路径真源 | `electron/paths.js` | 208 行 | 九类目录的**唯一定义处** |

进程间通信：`preload` 暴露 `window.api.<方法>()` → `ipcRenderer.invoke('<channel>')` → `main.js` 的 `ipcMain.handle`。

### A.2 九类目录与真实业务含义（**全部按源码确认，未按目录名推测**）

`paths.js:27-37` 定义，`RELATIVE_DIRS` 是唯一真源：

| 目录 | 真实用途（源码依据） | 谁写 | 谁清 | 生命周期 |
|---|---|---|---|---|
| `temp/videos/recorder/` | 手动录屏的**临时**落盘（`ai-demo.js:44` `recorderTempDir`；`recorder.js:32`）。文件名 `<hex8-32>.<webm\|mp4\|mov\|mkv>` + `.meta.json` sidecar | `ai-demo.js` 录屏流 | 只有**手动**缓存管理会清（`video-cache-cleanup.js` recorder 组）；自动侧**不碰** | 用户点「保留录屏」时**移动**到 `videos/`（`ai-demo.js:198-260` `retainRecording`，非复制） |
| `temp/videos/source/` | 用户本地选择的**原始视频副本**（`video-source.js:163-168`） | `video-source` pick | **零覆盖** | 无清理路径 |
| `temp/videos/work/` | WebM→MP4 **转码中间产物**（`video.js:161/203/233` `outputDir('work')`；`ai-demo.js:275`） | `ai-demo.js` / `video.js` | **零覆盖** | 无清理路径 |
| `temp/videos/final/` | 配音合成产出：`final-<stamp>.mp4` + `sub-<stamp>.ass` + `frz-<stamp>-<i>.(png\|jpg)`（`caption-burn.js`） | `caption-burn.js` | 自动侧只匹配 `final-*.mp4`（`video-temp-cleanup.js:55`）；**`sub-*.ass` / `frz-*` 从不被清** | 合格且非引用中才可删（当前恒不合格） |
| `work-videos/` | 发布成功后**归档**的成品视频副本（`main.js:2315-2500` `archiveFinalVideoForWork`）；`finalVideo:<ownerId>` 映射指向它 | 发布成功时复制 + SHA-256 去重 | 删除作品且为最后引用者时回收（`main.js:2918` `deleteWorkAndReclaimVideo`） | 与作品生命周期绑定 |
| `videos/` | **用户主动保留的录屏**（从 `temp/videos/recorder/` 移动而来，含 `.meta.json` sidecar） | `retainRecording` | **零覆盖**（`video-temp-cleanup.js:23`、`main.js:6414` 均显式排除） | 仅内存登记（`_internalStore`），**重启即失** |
| `saved-videos/` | **用户主动保存的最终视频副本**（`video-source.js:524-600` `caption:save-final`，只复制不移动，源仍在） | `caption:save-final` | **零覆盖** | **无任何 DB 记录** |
| `voice-profiles/` | 用户原始音源 | `voice-profiles` | 永不触碰（`ai-voice-cleanup.js:20`） | 永久 |
| `temp/voices/` | AI 生成语音 + TTS 中间物 | `voice-engine` / `caption-burn` | **唯一有完整自动清理的目录**（`ai-voice-cleanup.js:101-119`） | 启动 / 退出 / 作品完成时清 |

**任务书提到的 `unlinked-videos/` 在全仓库 0 命中**——该目录名不存在，判定为历史误称。

### A.3 清理相关的数据模型

| 载体 | 位置 | 内容 |
|---|---|---|
| `settings_kv` | `store.js:342-348` | 生产上**只有一个键前缀**：`finalVideo:<ownerId>` → 成品视频绝对路径（`store.js:183`）。owner 可以是真实作品 ID 或 `draft_*`（公众号草稿）。**没有** `savedVideo:` / `assetRecord:` / `pendingOp:`（全仓 0 命中） |
| `plan_stages` | `store.js:400-414` | `copy`（JSON）里的 `copy[platformId].videoPath` = 计划阶段引用的视频；`platforms`（JSON）= 该阶段覆盖的平台 |
| `plan_tasks` | `store.js:415-433` | 任务状态。**只有 `done` / `cancelled` 不阻塞清理**；`pending/running/needs_review/failed` 都算未完成 ⇒ 保留 |
| `pubs` | `store.js:235-238` | 发布历史。**无 `video_path` 列** ⇒ 「发布记录引用了某个视频」在数据层**不可表达** |
| `video_cleanup_locks` | `store.js:514-520` | v11 迁移建的表，注释明确「占用锁功能已撤销，本表不再有任何代码读写」——**有意保留的死表**（保持 `user_version=11` 不降级） |

### A.4 清理相关的主要调用链

```
【自动 · 语音】
app.whenReady → main.js:6374 cleanupAiVoiceFiles()        ← 启动清理（崩溃残留）
renderer 作品完成 → ipc 'ai-voice:cleanup' → main.js:6398
app.before-quit → main.js:7047 cleanupAiVoiceFiles()

【自动 · 视频】
renderer 合成/作品完成 → ipc 'video-temp:cleanup' → main.js:6428
   → video-temp-cleanup.js cleanupTempFinalVideos(store, {isManaged, protectPaths})
   → 四层闸门：protectPaths → isManaged(受管目录) → assessFinalVideoCleanup().eligible
                → ★ P0-3 闸门 referenceSourcesComplete===true   ← 恒拦

【手动 · 临时缓存（现有，非用户要的那个）】
renderer 设置页 → ipc 'video-cache:scan' / ':open-folder' / ':purge' → main.js:6488/6499/6515
   → video-cache-cleanup.js scan/purge/openFolder（token 化 + 逐文件复核）

【手动 · 用户保留资产（videos/ + saved-videos/）】
   ★ 不存在任何链路
```

---

## §B 自动清理现状

### B.1 实际存在的自动清理（逐项）

| # | 功能 | 触发位置 | 触发条件 | 保护条件 | 测试 |
|---|---|---|---|---|---|
| 1 | AI 生成语音清理（`temp/voices/`） | `main.js:6374`（`app.whenReady` 内，:6369 起） | **应用启动**——清理上次会话崩溃残留 | 仅文件名匹配 `/^rokit-tts-speaker-\|rokit-tts-in-\|rokit-tts-out-\|^voice-/i`；不动 `voice-profiles/`、不动 `temp/videos/final/`（`ai-voice-cleanup.js:19-22`） | `tests/ai-voice-cleanup.test.js`（12 例，全绿） |
| 2 | AI 生成语音清理 | `main.js:6398`（ipc `ai-voice:cleanup`） | **渲染层**在作品完成时调用 | 同上 | 同上 |
| 3 | AI 生成语音清理 | `main.js:7047`（`app.on('before-quit')`） | **应用正常退出** | 同上；失败静默，不阻塞退出 | 同上 |
| 4 | 临时成品视频清理（`temp/videos/final/final-*.mp4`） | `main.js:6428`（ipc `video-temp:cleanup`） | **渲染层**调用（`index.html:14502 _capPurgeTempVideos`，调用点 `15631/15669/21284/21311/21346`） | 四层：`protectPaths`（当前会话在用）→ `isManaged`（受管成品目录）→ `assessFinalVideoCleanup().ok && .eligible` → **P0-3 闸门 `referenceSourcesComplete===true`** | `tests/video-temp-cleanup.test.js`（46 例，全绿）、`tests/p03-final-video-cleanup-gate.test.js`（16 例，全绿） |
| 5 | 启动中止保护 | `main.js:6764-6787` | JSON 数据无法恢复时 `bootAborted=true` + `app.exit(1)` | **刻意用 `app.exit()` 而非 `app.quit()`**，就是为了避开 `before-quit → cleanupAiVoiceFiles()` 误删（`main.js:173-175`、`:6772-6774`） | `tests/boot-store-guard.test.js`（25 例） |

### B.2 **不存在**的自动清理（任务书点名要求、源码确认缺失）

| 任务书要求 | 实际状态 | 证据 |
|---|---|---|
| 发布成功后的清理 | **不存在**。`work-video:archive`（`main.js:654` → `archiveFinalVideoForWork`）只**复制**到 `work-videos/`，**从不删除**源文件 | `main.js:2422-2500` |
| 计划任务成功后的清理 | **不存在**。`plan-scheduler.js` / `plan-github-executor.js` / `plan-youtube-executor.js` / `plan-wechat-executor.js` 中 `cleanup` / `unlink` **零命中** | 全文件 grep |
| 程序退出时的**视频**清理 | **不存在**。`before-quit` 只做语音 | `main.js:7040-7051` |
| 异常退出后的**视频**临时文件处理 | **不存在**。启动清理只做语音 | `main.js:6369-6379` |
| `temp/videos/source/` 清理 | **不存在** | 全仓 grep |
| `temp/videos/work/` 清理 | **不存在** | 全仓 grep |
| `temp/videos/final/` 下的 `sub-*.ass` / `frz-*` 清理 | **不存在**（清理正则只匹配 `final-*.mp4`） | `video-temp-cleanup.js:55` |
| 可配置的自动清理开关 / 周期 | **不存在**（无任何 IPC / 开关） | 全仓 grep |

### B.3 清理失败的处理与日志

| 项 | 实现 |
|---|---|
| 自动侧 | `cleanupManagedFiles` 把失败收进 `failed[]`，**绝不抛异常影响调用方**（`video-temp-cleanup.js:99-101`）；`ok: failed.length === 0` |
| 自动侧日志 | `main.js:6436` `logger.info('[video-temp] cleanup', {removed, skipped, failed})`；失败 `logger.warn` |
| 自动侧可观测性 | `skippedDetails[]`（每条 `{path, reason}`）经 IPC 透传为 `skippedReasons`（`main.js:6444`）——P0-3 的可观测输出要求 |
| 手动侧日志 | `main.js:6494/6511/6535/6539` `logger.info/warn('[video-cache] …')` |
| 手动侧错误码纪律 | **不回传含绝对路径的原始 err.message**（`main.js:6462-6471` `videoCacheErrCode`；`video-cache-cleanup.js:274-284` `errCode`） |

---

## §C 手动清理现状

### C.1 现有的「视频缓存管理」≠ 用户要的手动清理

| 维度 | 现状 |
|---|---|
| 设置页入口 | **有**：`index.html:2294` 导航项 `data-section="cfg-sec-cache"`；分区块 `:2404-2449` |
| 扫描后端 | **有**：`video-cache:scan` → `main.js:6488` → `video-cache-cleanup.js scan()` |
| 打开文件夹 | **有**：`video-cache:open-folder` → `main.js:6499`，白名单只有 `'recorder' \| 'final'` |
| 删除 | **有**：`video-cache:purge` → `main.js:6515`，token 化 + 逐文件全量复核 |
| 二次确认 | **有**（整组级）：`index.html:2440-2446` |
| 结果 / 失败反馈 | **有**：`__cfgCacheRenderPurgeResult`（`index.html:3722-3765`）——**这是本项目最值得复用的前端模板** |
| 原因码中文化 | **有**：`__cfgCacheReasonLabels`（`index.html:3430-3451`，21 个码，含 `work-mapped` / `plan-referenced` / `reference-sources-incomplete`） |
| 自动扫描 | **有**：打开设置页时自动扫一次（`index.html:3336-3337`） |
| **文件级列表** | **无** —— 只有聚合计数（「待清理 N 个 · X / 受保护 N 个 · X」），**没有文件行、没有文件名** |
| **逐文件选择** | **无** —— 整组全删；设置页唯一的 `type="checkbox"` 是频道弹窗的 `chEnabled`（`index.html:2593`） |

**关键错位**：该功能清的是 `temp/videos/recorder` + `temp/videos/final`，即**临时目录**。用户明确说「手动清理不是临时文件管理器」。

### C.2 逐项核对任务书的手动清理要求

| # | 要求 | 状态 | 证据 / 说明 |
|---|---|---|---|
| 1 | 设置页面有手动清理入口 | **未实现** | 7 个设置分区里没有手动清理分区（`index.html:2287-2294`）；`index.html:2412` 的文案明确说该分区不动已保存视频 |
| 2 | 前端页面和交互已实现 | **未实现** | `videos/` / `saved-videos/` 在渲染层**零出现**（`savedVideos` 标识符 0 命中；`saved-videos` 仅在 `index.html:14500` 的一句注释里） |
| 3 | 后端扫描、统计、列表接口已实现 | **未实现** | 现有 `video-cache:*` 三个通道只服务两个 temp 目录；没有任何通道扫描 `videos/` / `saved-videos/` |
| 4 | 能识别用户保存的录屏和最终视频 | **未实现** | `paths.js:28-29` 定义了目录，但无人扫描 |
| 5 | 能显示文件名称和必要信息 | **未实现** | 现有 UI 只给聚合数；文件名只在删除**之后**的结果文本里出现 |
| 6 | 有打开原保存目录的入口 | **未实现** | `video-cache:open-folder` 白名单只有 `recorder`/`final`；无 `videos/` / `saved-videos/` 入口 |
| 7 | 支持用户选择文件 | **未实现** | 整组全删，无勾选 |
| 8 | 有清理前确认 | **部分（对象错误）** | 整组确认框存在，但对 temp 目录生效；`videos/` / `saved-videos/` 无确认 |
| 9 | 有删除结果和失败反馈 | **部分（模板可复用）** | `__cfgCacheRenderPurgeResult` 结构完整（已删/跳过/失败三分类 + 逐条明细 + ⚠/ℹ/✅ 结尾），但绑定 temp 通道 |
| 10 | 已接入统一引用保护机制 | **未实现** | `videos/` / `saved-videos/` **不在任何引用源的覆盖范围内**（见下） |
| 11 | 有相应测试 | **未实现** | 无任何测试涉及 `videos/` / `saved-videos/` 清理 |

### C.3 候选范围与引用保护：现有机制对 `videos/` / `saved-videos/` 的实际覆盖

| 引用源 | `store.collectAssetReferences` 是否覆盖 | 说明 |
|---|---|---|
| 作品最新成品映射（`finalVideo:<workId>`） | ⚠ 部分 | 映射值指向 `work-videos/` 或 `temp/videos/final/`，**通常不指向 `videos/` / `saved-videos/`** |
| 计划阶段引用（`copy[platform].videoPath`） | ⚠ 部分 | 只有当计划恰好指向该路径时才命中 |
| 发布记录（`pubs.video_path`） | ❌ **恒不可用** | 列不存在 |
| 活动资产（`listInternalAssets`） | ❌ **恒不可用** | 未注入 |
| **用户主动保存状态** | ❌ **完全缺失** | 没有任何持久化标记（`savedVideo:` / `assetRecord:` / `pendingOp:` 全仓 0 命中） |

**这意味着**：如果现在直接给 `videos/` / `saved-videos/` 加一个删除入口，**没有任何机制能判断该文件是否还在被使用**——`videos/` 的录屏只在**内存** `_internalStore` 登记（应用重启即失），`saved-videos/` 的副本则**完全没有记录**。

---

## §D 统一安全保护机制

### D.1 机制骨架（已落地且质量高）

**`store.collectAssetReferences(videoPath, opts)`**（`store.js:4151-4268`）返回冻结四元组 `{ references, unconfirmed, error, sourcesComplete }`：

| 来源 | 可用性判定 | 产出 | 现状 |
|---|---|---|---|
| `mapping` | 恒可用（`settings_kv`） | `{source:'mapping', workId}` | ✅ |
| `plan` | 恒可用（`_collectPlanVideoReferences`，`store.js:4040-4097`） | `{source:'plan', workId, stageId, platformId, taskId, status}` | ✅ |
| `pubs` | **运行时探测** `_pubsVideoPathAvailable()`（`store.js:4099-4122`） | `{source:'pubs', workId, pubKey, platform, status}` | ❌ 列不存在 → 恒不可用 |
| `active` | 调用方注入 `opts.listInternalAssets` | `{source:'active', assetId, sourceType}` | ❌ 未注入 → 恒不可用 |

**`store.assessFinalVideoCleanup(videoPath, opts)`**（`store.js:4302-4403`）返回 `{ ok, eligible, managed, latestWorkIds, references, referenceSourcesComplete, reason }`，10 步判定顺序见源码。

### D.2 任务书 13 项安全要求逐条核对

| # | 要求 | 状态 | 证据 |
|---|---|---|---|
| 1 | 文件身份识别 | ✅ **已实现（stat 型，非 SHA-256）** | `video-cache-cleanup.js:162-173` `identityMatches`：size + mtimeMs 必需，ino 可用则必需，否则退化为 birthtimeMs |
| 2 | SHA-256 **异步**流式计算**及持久化** | ⚠ **部分且与描述不符** | `main.js:2347-2368` `_fileSha256` 是**同步**、1 MB 分块流式（`fs.readSync`），**不是异步**；**完全没有持久化**——`store.js` 中 `sha256` **零命中**，无列、无表、无 KV 键，每次归档重算全文 |
| 3 | 当前任务引用 | ⚠ **部分** | 自动侧 `protectPaths` ✅；手动侧 `protectPath` **只在 purge 生效**——`main.js:6492` `svc.scan({})` **不传 protectPath** ⇒ 扫描期的 `current-session` 原因永远不会出现（`video-cache-cleanup.js:644-647, 667-668`） |
| 4 | 其他作品引用 | ✅ | mapping 源；删除侧另有 `_collectVideoMappingOwners`（`main.js:2674-2729`） |
| 5 | 计划任务引用 | ✅ | plan 源，按平台逐个查 `copy[pid].videoPath` + `plan_tasks.status` |
| 6 | 发布、编辑、重试等后续用途 | ⚠ **枚举逻辑已写好，但被门控** | `store.js:4203-4228` 完整实现，被 `available.pubs=false` 挡住 |
| 7 | 用户主动保存状态 | ❌ **完全缺失** | 无任何持久化标记；`videos/` 仅内存登记、`saved-videos/` 零记录 |
| 8 | 引用来源完整性 | ✅ **已实现** | `sourcesComplete` 显式标志，运行时探测 + `!error && !unconfirmed` |
| 9 | 正在使用状态 | ⚠ **枚举器已存在，注入点未接** | `video-source.js:345 listInternalAssets()` 实现完整（枚举失败**抛错**而非返回空数组，语义正确），但只接给了 recorder 组 |
| 10 | 符号链接、目录、非普通文件 | ✅ **已实现且严格** | `verifyTargetInRoot`（`video-cache-cleanup.js:287-304`）：lstat 判 symlink / 非普通文件；`checkPathComponents`（:144-159）逐级检查中间组件不得是 symlink/junction |
| 11 | 路径越界及路径异常 | ✅ **已实现且严格** | `isInsideRoot` 用 `path.relative` 而非字符串前缀；`realpath` 二次校验；`pathKey` 在 win32 小写化 |
| 12 | DB 读取失败、解析失败、权限错误 | ✅ **全部 fail-closed** | `collectError` → `ok:false`；`unconfirmed` → `ok:false`；store 不可用 → 抛 `ROKIT_STORE_UNAVAILABLE` ⇒ **整组 blocked + 撤销已发 token**（`video-cache-cleanup.js:708-721`） |
| 13 | SQLite 与 JSON store 行为一致性 | ✅ **双模式已对齐** | `collectAssetReferences` 用 `_listSettingKv` / `_collectPlanVideoReferences` / `listPubs` 三个跨模式 API；`deleteWork` 两分支语义一致（`store.js:1569-1589`） |

### D.3 任务书点名的具体断言——逐条核对

| 断言 | 结论 | 证据 |
|---|---|---|
| `managed: true` 不等于可以删除 | ✅ **成立**。`managed` 只表示「在 Rokit 受管目录白名单内」（`store.js:4332-4337`、`main.js:6430`），删除资格另需 `eligible === true` **且** `referenceSourcesComplete === true` | `video-temp-cleanup.js:192-207`；`video-cache-cleanup.js:570-576` |
| `platforms: []` 可以是合法的完整空集合 | ✅ **当前代码按合法空处理**（`store.js:4058` `if (!platforms.length) return;`）。**但**：O-3 分析指出——若该阶段仍有 `pending/running/needs_review` 的活任务行，则这是**条件性缺陷**（静默丢引用）。修复**必须**以「活任务行是否存在」为判据，**不能**简单地把 platforms 空一律置 `unconfirmed`（否则历史残留永久卡死，`sourcesComplete` 永远 false，功能永远解封不了） | `Reports/ROKIT-CLEANUP-S3-O3-ROOT-CAUSE-ANALYSIS-READONLY-001.md` |
| 引用信息不完整时不能把空结果当成无引用 | ✅ **成立且被显式钉住**。硬约束写在 `store.js:4280-4281`：「**不得**由 `references.length === 0` 或 `unconfirmed === false` 推导出 `referenceSourcesComplete === true`」 | `store.js:4393-4402` |
| `sourcesComplete` 等完整性信息必须正确传递 | ✅ **传递链完整**：`collectAssetReferences` → `assessFinalVideoCleanup`（`store.js:4317-4322`）→ 两侧闸门 | `video-temp-cleanup.js:204`；`video-cache-cleanup.js:570-572` |
| 身份未完成时不能删除 | ✅ **成立**。`identityMatches` + `changed-since-scan` + 删除前最后一次 lstat 紧邻 unlink | `video-cache-cleanup.js:872-875, 896-900` |
| 状态不明时必须保留文件 | ✅ **成立**。`store-unavailable` / `assessment-error` / `unconfirmed` / `active-scan-failed` 全部 ⇒ 保留 | `video-cache-cleanup.js:623-642, 679-687`；`video-temp-cleanup.js:145-147, 204-207` |

### D.4 自动侧与手动侧**共用**统一判定的现状

| 侧 | 是否调用 `store.assessFinalVideoCleanup` | 是否调用 `store.collectAssetReferences` | 是否注入活动资产枚举器 |
|---|---|---|---|
| 自动（`video-temp-cleanup`） | ✅ `video-temp-cleanup.js:192` | ✅ 间接（经上者） | ❌ |
| 手动（`video-cache-cleanup` final 组） | ✅ `main.js:89` | ✅ 间接（经上者） | ❌ |
| 手动（`video-cache-cleanup` recorder 组） | ❌ 不适用 | ❌ 不适用 | ✅ `main.js:79-81` |
| **作品删除**（`main.js` `_collectVideoMappingOwners`） | ❌ **第二套独立实现** | ❌ | ❌ |

**⇒ 三处清理/删除入口里，`collectAssetReferences` 只被两处调用；作品删除侧仍是独立的第二套映射枚举逻辑（历史编号 INV-3 / N-4 / P2-1，至今未收敛）。**

---

## §E 历史问题核对

### E.1 任务书点名的历史任务

| 任务 | 原始问题 | 当时措施 | **当前源码是否落实** | 测试证明 | 遗留 |
|---|---|---|---|---|---|
| **S2-A** 自动清理审计 | 产出 H1–H24 缺陷清单 | 审计报告 | **原报告不在仓库**（在 M4 scratch 目录，权限范围外），无法独立复核 | — | 可复核性缺口 |
| **S2-B** 实施依赖主计划 | 定义 P1-1…P1-4 与四步迁移阶梯 | 计划文档 | **原报告不在仓库**。但其**核心硬约束已在源码中兑现**：统一入口唯一产出 `referenceSourcesComplete`；禁止由 `references.length===0` 推导；闸门只在统一判定完整接入后失效 | `tests/p11-collect-asset-references.test.js`（33 例，**当前因语法错误无法加载**） | — |
| **S3** 生产实施 | 落地 L2-1 闸门、U-1 文案、R4 原子写、M-1/M-2 删除侧断言、R1/R2/R3/R6 计划阶段校验 | `ROKIT-CLEANUP-S3-IMPLEMENTATION-002.md` | ✅ **主体已落地**（L2-1 见 `video-cache-cleanup.js:567-576`；U-1 见 `index.html:3430-3451`） | 历史自述全量 3,629 通过 | 报告自身记录 2 项待裁定：`main.js` 字节级还原未达成；`store.js` 守门断言用 `fs['unlink'+'Sync']` 等价引用变通（`store.js:16` — **本轮已确认仍在**） |
| **O-1** mapping 源非法行 | `store.js:4168-4173` 用 `String(row.v \|\| '')` 后 `if(!k\|\|!v) return;` ⇒ 非法行被静默跳过，**不置 `unconfirmed`** | 只读分析报告，未实施 | ❌ **缺陷仍在**（本轮逐行确认 `store.js:4169-4172` 逻辑未变） | ❌ 无测试 | **真缺陷（无条件）**，须在 P1-2 之前修 |
| **O-2** plan 源 `copy` 列损坏 | `store.js:2095` `copy: this._planParseJson(r.copy, {})` 抹掉失败信号 ⇒ 整个阶段的多平台引用静默消失 | 只读分析报告，未实施 | ❌ **缺陷仍在** | ❌ 无测试 | **确证缺陷，一整簇静默丢引用入口**；`_planStagesRawAll()`（`store.js:2056`）已预留但**零生产调用方** |
| **O-3** plan 源 `platforms` 列 | `store.js:4058` 空 platforms 整段跳过，不置 `unconfirmed` | 只读分析报告，未实施 | ❌ **缺陷仍在** | ❌ 无测试 | **条件性缺陷**；修复判据必须是「活任务行存在与否」，不能简单置 `unconfirmed` |
| **L2** 手动侧 final 组统一判定闸门 | 手动侧不能只看 `eligible===true` 就放行 | `classifyFinalVerdict` 加闸门 + UI 文案 | ✅ **已落实**（`video-cache-cleanup.js:567-576`） | `tests/video-cache-cleanup.test.js` 的 L2-T9b / L2-T10 / L2-T11 / L2-G（**当前因语法错误无法运行**） | ⚠ **附带效果：final 组恒为 0 可删** |

### E.2 其他已核实的历史条目

| 条目 | 结论 |
|---|---|
| **G-11**（删除作品级联删除 pubs） | ✅ **已修复，且在 HEAD `30d67d0` 内**。`store.js:1559-1592` 两分支均无 `DELETE FROM pubs`；`pubs.work_id` 保留原值；不发 `pubs:changed`。**历史审计中的 G-11 表述已过时** |
| **缺口 A**（存储侧 `norm` 未 trim） | ✅ **已修复**。`store.js:4155`、`4169`、`4306` 三处 `norm` 均先 `trim()` 再 `path.resolve()` |
| **缺口 B**（`path.resolve('') === cwd`） | ⚠ **仍在**（`store.js:4149-4150` 自述「本轮不修」）。后果：空路径守卫在 `assessFinalVideoCleanup` 的首行不可达 |
| **P1-3**（统一 `final` 正则单一真源） | ❌ **未实施**。两处正则仍不一致：`video-temp-cleanup.js:55` `/^final-[\w-]+\.mp4$/i`（`\w` 不含中文空格）vs `video-cache-cleanup.js:43` `/^final-[^\/:*?"<>|]*\.mp4$/i`（允许中文空格） |
| **P1-4**（活动资产接线） | ❌ **未实施**（见 §1.2） |
| **P1-2**（`pubs.video_path` 落列） | ❌ **未实施**。且历史报告已自我修正：**不能按旧描述实施**——旧设计的「`video_path` 为空 ⇒ `unconfirmed=true`」规则会让每条历史 pubs 行都把 `sourcesComplete` 打成 false，P1-2 白做 |
| **O-4 / O-5**（相对路径不匹配；执行器侧有 trim、枚举侧无） | ❌ 未处理 |
| **INV-3 / N-4 / P2-1**（删除侧与清理侧共用同一份引用结果） | ❌ **仍违反**。`main.js:2674` `_collectVideoMappingOwners` 是独立第二套 |
| **`video_cleanup_locks`** | ✅ **有意撤销的死表**（`store.js:508-510` 明确注释），保留迁移仅为维持 `user_version=11` |

### E.3 历史报告之间的**冲突**（已逐条裁决）

| 冲突 | 裁决 |
|---|---|
| 进度审计称「O-1/O-2/O-3 三份报告**从未创建**」 | **过时**——三份报告现已存在（2026-12-15）。⇒ G-2/G-3/G-4 **已满足**，只剩 **G-5** |
| P1-1 报告称「pubs 列落列后**自动生效**，无需再改 store.js」 vs P1-2 修订报告称「**落列后仍解封不了**」 | **P1-2 修订报告正确**（较晚且经 M3 复核）。`store.js:4142` 的代码注释「P1-2 落列后本段自动生效」**至今仍是错的**，需一并修正 |
| 历史文档（001/002/003/S1.5）称「已完成 / final 可删」 | **已被 L2-1 闸门推翻**。且 `reference-sources-incomplete` 这个原因码在那四份文档里 **0 命中**——它是 S3 阶段新增的。**这些文档的行号引用全部漂移，不可复用** |
| 进度审计「本轮未实际执行任何测试」 vs 续接计划「M3 已实测 96/96 通过」 | **后者为准**（较晚且有执行权限）。但**该基线现在已失效**——见 §F.2 |
| 交接基线（2026-12-09）称「S3 未开始」「`collectAssetReferences` 全仓 0 命中」 | **纯陈旧**（按日期）。只应取其**裁定**（U-1…U-8、S-1…S-7、Q-1…Q-4、R-a…R-i）与**红线**，不取其现状表 |

### E.4 仍然成立的三条红线

1. **不得**为了让 final 组「看起来能删」而放松 `referenceSourcesComplete` 判定 —— 这会直接违反 S2-B §7.0.2 硬约束。
2. **不得**由 `references.length === 0` / `unconfirmed === false` 推导完整性结论。
3. 自动侧与手动侧**必须注入同一个活动资产枚举器**（R17），否则两套机制的保护输入不等价。

---

## §F 当前工作区情况

### F.1 检查开始与结束时**一致**（本轮全程只读，未产生任何 Git 变更）

| 项 | 值 |
|---|---|
| 分支 | `main`（`[origin/main: ahead 1]`） |
| HEAD | `30d67d0` — `fix: harden S3 plan and video cleanup` |
| 最近提交 | `30d67d0` → `36be47f`（docs: record M3 independent review conclusion）→ `86851ba`（docs: add S1 Git baseline report）→ `c66eaf2`（feat: develop automatic and manual cleanup features）→ `1368642` |
| **已修改（未提交）** | `ai-launch-master/electron/video-cache-cleanup.js`（+197 / −18）—— **即 §1.1 的语法错误来源** |
| 未跟踪（主要） | `Reports/` 下约 20 份 `ROKIT-CLEANUP-*.md`；`.claude/`（本轮新增 `checkpoint.md`）；`.agents/`、`.bs3-tmp/`、`.vite/`、`.workbuddy-ai/`、`.trae-html-share-packages/`；根目录临时脚本 `_head_*.js` / `_fix*.ps1` / `_fsck_*.py` / `_check.txt` 等；`ai-launch-master/tests/_verify_*.js`（8 个）；`ai-launch-master/electron/_fallback_videos/`；`ai-launch-master/baseline-phase1.json`、`full-phase2.json` |
| 未跟踪（需注意） | 仓库根有 `console.log(l.slice(0` 与 `l.startsWith('-')` 两个**被误建的目录**；`$null` 文件；`__pycache__/` |
| `index.html` | **未修改**（git diff 为空） |
| `ai-launch-master/CHANGELOG.md` | **清理功能零条目**——整个清理特性未进 changelog |

### F.2 测试基线（本轮实测，与历史基线对比）

```
$ npx vitest run
Test Files  15 failed | 130 passed (145)
     Tests  67 failed | 3530 passed | 4 skipped (3601)
     Errors 2 errors
  Duration  20.02s
```

失败文件明细（15 个）：

| 文件 | 失败用例数 | 归因 |
|---|---|---|
| `tests/video-cache-cleanup.test.js` | 0（**整文件无法加载**） | **本轮语法错误**（96 例未运行） |
| `tests/p11-collect-asset-references.test.js` | 0（**整文件无法加载**） | **本轮语法错误**（33 例未运行） |
| `tests/store.test.js` | 23 | 既有失败 |
| `tests/xiaohongshu-publisher.test.js` | 18 | 既有失败 |
| `tests/oauth-browser-launch.test.js` | 7 | 既有失败 |
| `tests/store-patch.test.js` | 7 | 既有失败 |
| `tests/producthunt-publisher.test.js` | 3 | 既有失败 |
| `tests/work-detail-new-work-reset.test.js` | 3 | 既有失败 |
| `tests/plan-scheduler.test.js` / `plan-scheduler-lifecycle.test.js` / `plan-simulation-safety.test.js` / `voice-engine-pages.test.js` / `works-multi-storage.test.js` / `youtube-final-video-publish.test.js` | 各 1 | 既有失败 |
| `tests/render-flow.test.js` | 0（**整文件无法加载**） | **既有失败**：`index.html:5782` 有一句注释 `// 删除此处的 function esc(...) 定义…`，测试的朴素文本提取器 `pickFunction('esc')` 匹配到了**注释**而非函数声明 ⇒ `new Function` 抛 `Unexpected token ')'`。该注释由 commit `3bcd66f` 引入，**与清理工作无关** |

**与历史基线对比**（历史自述：3,698 总 / 3,629 通过 / 65 失败 / 4 跳过）：

- 现在 3,601 总 / 3,530 通过 / **67 失败** / 4 跳过。
- **失败数 +2**、**收集到的用例少 97 条**——差异主要来自两个文件因语法错误无法收集（129 例）与其他提交间的用例增减。
- ⚠️ **历史「259 例全绿」基线（8 文件 / 5.22s，2026-12-15 18:27）现在已经不成立**：`video-cache-cleanup.test.js` + `p11-collect-asset-references.test.js` 当前是**红的**。

---

## §G 功能完成度表

> 严格区分「已实现 / 已测试 / 已验收 / 未实现 / 待确认」。
> **「已验收」在本表中指：有独立复核记录且结论为通过。仓库内不存在 GPT / 根会话的正式验收裁定记录**（历史审计 `:411` 已明确），故本表中不存在「已验收」项。

### G.1 自动清理

| 功能 | 已实现 | 已测试 | 已验收 | 备注 |
|---|:---:|:---:|:---:|---|
| 启动时语音残留清理 | ✅ | ✅ | — | `main.js:6374`；12 例全绿 |
| 退出时语音清理 | ✅ | ✅ | — | `main.js:7047` |
| 作品完成时语音清理 | ✅ | ✅ | — | `main.js:6398` |
| 自动清理 `temp/voices/` | ✅ | ✅ | — | — |
| 自动清理 `temp/videos/final/final-*.mp4` | ✅ | ✅ | — | **但实际删除数为 0**（闸门恒拦） |
| 自动清理 `temp/videos/final/sub-*.ass` / `frz-*` | ❌ | ❌ | — | 正则不匹配；M4-1 未完成 |
| 自动清理 `temp/videos/recorder/` | ❌ | ❌ | — | 只有手动路径 |
| 自动清理 `temp/videos/source/` | ❌ | ❌ | — | 零覆盖 |
| 自动清理 `temp/videos/work/` | ❌ | ❌ | — | 零覆盖 |
| 发布成功后视频清理 | ❌ | ❌ | — | 归档只复制不删 |
| 计划成功后视频清理 | ❌ | ❌ | — | 执行器零 cleanup 调用 |
| 异常退出后视频清理 | ❌ | ❌ | — | 启动清理只做语音 |
| 清理可配置开关 | ❌ | ❌ | — | — |
| 清理失败日志 | ✅ | ✅ | — | `logger.info/warn` + `skippedReasons` 透传 |
| 跳过原因可观测 | ✅ | ✅ | — | P0-3 `skippedDetails[]` |

### G.2 手动清理（临时目录版 —— 现有）

| 功能 | 已实现 | 已测试 | 已验收 | 备注 |
|---|:---:|:---:|:---:|---|
| 设置页入口 | ✅ | ❌ | — | `index.html:2294` |
| 扫描接口 | ✅ | ⚠ | — | 测试存在但**当前无法运行** |
| 打开文件夹 | ✅ | ⚠ | — | 白名单 `recorder`/`final` |
| 删除执行（token 化 + 全量复核） | ✅ | ⚠ | — | 同上 |
| 二次确认 | ✅ | ❌ | — | 整组级 |
| 结果 / 失败反馈 | ✅ | ❌ | — | 模板可复用 |
| 原因码中文化 | ✅ | ❌ | — | 21 个码 |
| **文件级列表** | ❌ | ❌ | — | 只有聚合计数 |
| **逐文件选择** | ❌ | ❌ | — | 整组全删 |
| 字幕 / 静帧分组（`finalAssets`） | ⚠ | ❌ | — | **声明未实现**，且当前**语法错误** |

### G.3 手动清理（用户要的：videos/ + saved-videos/）

| 功能 | 已实现 | 已测试 | 已验收 | 备注 |
|---|:---:|:---:|:---:|---|
| 设置页入口 | ❌ | ❌ | — | — |
| 前端页面与交互 | ❌ | ❌ | — | — |
| 后端扫描 / 统计 / 列表接口 | ❌ | ❌ | — | — |
| 识别用户保留的录屏 | ❌ | ❌ | — | — |
| 识别用户保存的最终视频 | ❌ | ❌ | — | — |
| 显示文件名与必要信息 | ❌ | ❌ | — | — |
| 打开原保存目录 | ❌ | ❌ | — | — |
| 用户选择文件 | ❌ | ❌ | — | — |
| 清理前确认 | ❌ | ❌ | — | — |
| 删除结果与失败反馈 | ❌ | ❌ | — | — |
| 接入统一引用保护 | ❌ | ❌ | — | 现有机制覆盖不到这两个目录 |
| 测试 | ❌ | ❌ | — | — |

### G.4 统一安全机制

| 能力 | 已实现 | 已测试 | 已验收 | 备注 |
|---|:---:|:---:|:---:|---|
| 统一引用枚举入口 `collectAssetReferences` | ✅ | ⚠ | — | 33 例**当前无法运行** |
| `assessFinalVideoCleanup` 判定 | ✅ | ⚠ | — | 同上 |
| `sourcesComplete` / `referenceSourcesComplete` 显式标志 | ✅ | ⚠ | — | 同上 |
| L2-1 手动侧闸门 | ✅ | ⚠ | — | 同上 |
| P0-3 自动侧闸门 | ✅ | ✅ | — | 16 例全绿 |
| 删除侧 fail-closed（P0-2 三元组） | ✅ | ✅ | — | `main.js:2762-2789` |
| 路径白名单 / 越界 / symlink / 目录 | ✅ | ⚠ | — | — |
| 身份复核（size/mtime/ino） | ✅ | ⚠ | — | — |
| token 化 + TTL + 一次性 + 数量上限 | ✅ | ⚠ | — | — |
| store 不可用 ⇒ 整组 blocked | ✅ | ⚠ | — | — |
| 活动资产枚举器（recorder 组） | ✅ | ⚠ | — | — |
| 活动资产枚举器（引用源） | ❌ | ❌ | — | **P1-4** |
| pubs 引用源可用 | ❌ | ❌ | — | **P1-2** |
| 用户主动保存状态标记 | ❌ | ❌ | — | **完全缺失** |
| SHA-256 异步流式 + 持久化 | ❌ | ❌ | — | 现状：同步流式 + **不持久化**；仅用于归档去重 |
| 作品删除侧改调统一判定（INV-3） | ❌ | ❌ | — | **P2-1** |
| O-1 mapping 非法行 | ❌ | ❌ | — | 真缺陷 |
| O-2 plan `copy` 列损坏 | ❌ | ❌ | — | 真缺陷 |
| O-3 plan `platforms` 空 | ❌ | ❌ | — | 条件性缺陷 |

---

## §H 后续开发建议

### H.1 下一阶段最应该完成的功能（按优先级）

| 序 | 事项 | 为什么排这个位置 | 性质 |
|---|---|---|---|
| **0** | **修复 `video-cache-cleanup.js` 语法错误** | 当前主进程起不来，129 条用例无法运行，**它阻塞其余一切** | 阻塞项，分钟级 |
| **1** | **P1-4**：把 `listInternalAssets` 注入 `assessFinalVideoCleanup`（自动侧与手动侧**同一个**枚举器——R17 红线） | 一步就把 `available.active` 变 true；是 final 解封的必要条件之一 | 实施 |
| **2** | **O-1 / O-2 / O-3 修复**（G-5 门槛） | 三个都是**真/条件性缺陷**，且是「静默丢引用」类；**G-5 未过则 P1-2 不得进入可能使 `sourcesComplete` 变 true 的阶段**（GAP-A §7.6 硬门槛） | 实施 |
| **3** | **P1-2**：`pubs.video_path` 落列 + **空值语义改写** | 解封 final 的最后一块拼图。⚠️ **不能按旧报告描述实施**（空值 ⇒ `unconfirmed` 会让功能永远解封不了）；需先过 G-5 | 实施（需 GPT 裁定空值语义） |
| **4** | **手动清理新功能**（`videos/` + `saved-videos/`） | 用户真正要的东西。**与 1-3 可并行**，因为候选范围不同、删除资格判据不同 | 新功能 |
| **5** | M4-1 收尾：`finalAssets` 分组（字幕 / 静帧） | 当前是半成品声明 + 语法错误 | 实施 |
| **6** | P1-3（统一 `final` 正则）、P2-1（删除侧改调统一判定）、`render-flow` 提取器修复 | 收敛技术债 | 实施 |

### H.2 可直接复用的既有实现

| 可复用资产 | 位置 | 复用方式 |
|---|---|---|
| **token 化删除内核**（一次性 token、TTL、批量上限、token→路径只存主进程内存） | `video-cache-cleanup.js:249-271, 749-936` | 手动清理新功能**照搬同一模式**：扫描发 token，删除只认 token，渲染层永远不能传路径 |
| **固定白名单根 + 逐文件全量复核**（`verifyTargetInRoot` + `checkPathComponents` + `identityMatches`） | `video-cache-cleanup.js:287-304, 144-173` | 新目录（`videos/` / `saved-videos/`）直接复用同一套安全复核 |
| **前端结果渲染模板** `__cfgCacheRenderPurgeResult` | `index.html:3722-3765` | 已删/跳过/失败三分类 + 逐条明细 + ⚠/ℹ/✅ 结尾，**结构完整可直接复用** |
| **前端原因码表** `__cfgCacheReasonLabels` / `__cfgCacheReasonText` | `index.html:3430-3464` | 扩展新原因码即可 |
| **`__cfgCacheBytes`** | `index.html:3421-3427` | 体积格式化 |
| **`paths.RELATIVE_DIRS`** | `paths.js:27-37` | 目录名唯一定义处，新功能**必须**走它，不得硬编码目录名 |
| **`store.collectAssetReferences`** | `store.js:4151-4268` | 新功能共用同一份引用结果（**不得**再写第三套） |
| **`store.assessFinalVideoCleanup`** | `store.js:4302-4403` | final 组直接用 |
| **`paths.getDataPathUnder` + `assertSafeSegments`** | `paths.js` | 路径拼装 + 逃逸兜底 |
| **`video-source.listInternalAssets`** | `video-source.js:345` | 活动资产枚举（**必须**与自动侧共用同一实例） |
| **`_fileSha256` + `_findArchivedBySha256`** | `main.js:2347-2406` | 若要为 `saved-videos/` 做内容级去重/身份识别，可复用；注意它是**同步**的，需要改异步版 |
| **`main.js` 错误码纪律** `videoCacheErrCode` | `main.js:6464-6471` | 任何新通道都必须遵守「不回传含绝对路径的原始错误」 |
| **`works:delete-with-video` 的回收范式** | `main.js:2918+` | 「最后一引用者才回收 + 引用不可确认就保留」的现成写法 |

### H.3 需要补充或修复的地方

| # | 问题 | 位置 | 严重度 |
|---|---|---|---|
| 1 | 语法错误（孤儿代码块） | `video-cache-cleanup.js:327-337` | **P0 阻塞** |
| 2 | `finalAssets` 声明未实现；`verifyFinalAssetTarget` 零调用；purge 无联动删除 | `video-cache-cleanup.js:51-52, 252, 321-326, 729-741` | P1 |
| 3 | `available.pubs` 恒 false（无 `video_path` 列） | `store.js:235-238` + 全部迁移 | P0（功能封存） |
| 4 | `available.active` 恒 false（未注入枚举器） | `main.js:89` / `video-temp-cleanup.js:192` | P0（功能封存） |
| 5 | `store.js:4142` 注释错误（「P1-2 落列后自动生效」**不成立**） | `store.js:4142` | P2（误导） |
| 6 | O-1 / O-2 / O-3 三个真缺陷未修 | `store.js:4169-4172` / `2095` / `4058` | P1 |
| 7 | `final` 正则两处不一致（P1-3） | `video-temp-cleanup.js:55` vs `video-cache-cleanup.js:43` | P2 |
| 8 | `scan` 不传 `protectPath` ⇒ 扫描期 `current-session` 永不出现 | `main.js:6492` | P2 |
| 9 | `dryRun` 被 preload 丢弃 ⇒ 从渲染层不可达 | `preload.js:247-254` | P3 |
| 10 | `setImmediate` 注释与实现不符（注释说「立即返回」，实际 `resolve()` 在回调内） | `main.js:6417-6422` | P3 |
| 11 | `store.js:16` `fs['unlink'+'Sync']` 变通（历史裁定遗留） | `store.js:16` | P2 |
| 12 | `render-flow.test.js` 提取器匹配到注释 | `tests/render-flow.test.js:45` + `index.html:5782` | P2（测试脆） |
| 13 | 缺口 B：`path.resolve('') === cwd` 使空路径守卫不可达 | `store.js:4149-4150` | P3 |
| 14 | `temp/videos/source/`、`temp/videos/work/` 零清理覆盖 | — | P1（磁盘增长） |
| 15 | `saved-videos/` / `videos/` **无任何持久化标记** | — | P1（阻碍手动清理） |
| 16 | `video_cleanup_locks` 死表 | `store.js:514-520` | P3（已注释说明） |
| 17 | 清理功能零 changelog 条目 | `ai-launch-master/CHANGELOG.md` | P3 |
| 18 | `openFolder('finalAssets')` 会取到 `roots.finalAssets === undefined` | `video-cache-cleanup.js:945-956` | P2（当前不可达） |

### H.4 建议的开发顺序

```
阶段 0（阻塞解除，分钟级）
  └─ 修 video-cache-cleanup.js:327-337（或回退 HEAD 后重做 M4-1）
     ⇒ 验：node --check 通过；video-cache-cleanup.test.js + p11 重新可加载

阶段 1（解封前置，依赖阶段 0）
  ├─ 1a P1-4：注入 listInternalAssets（自动侧 + 手动侧同一枚举器）
  ├─ 1b O-1 修复（mapping 非法行 → 类型检查 + 计数 + unconfirmed）
  ├─ 1c O-2 修复（plan copy 原始列读取 + reason 分级）
  └─ 1d O-3 修复（判据 = 活任务行存在与否，不得简单置 unconfirmed）
     ⇒ 验：G-5 通过；sourcesComplete 仍为 false（因 pubs 未落列）但不再有「静默丢引用」

阶段 2（解封，依赖阶段 1 + GPT 裁定 pubs 空值语义）
  └─ 2a P1-2：pubs.video_path 落列 + 写入穿线 + 空值语义改写
     ⇒ 验：端到端构造「已确认无引用」的 final ⇒ referenceSourcesComplete===true 且可删
            （补上 tests/video-cache-cleanup.test.js:93-100 恒 true stub 留下的空白）

阶段 3（用户真正要的功能，可与阶段 1-2 并行）
  ├─ 3a 裁定后端契约：扫描/列表/删除通道 + 候选范围 + 引用保护口径
  ├─ 3b 实现后端（复用 token 化 + 白名单 + 全量复核 + collectAssetReferences）
  ├─ 3c 实现前端（复用 __cfgCacheRenderPurgeResult + 原因码表；新增文件行 + 勾选 + 逐文件确认）
  └─ 3d 测试

阶段 4（收敛）
  ├─ 4a M4-1 收尾：finalAssets 分组 + 联动删除 + 孤儿字幕/静帧清理
  ├─ 4b P1-3 正则统一；P2-1 删除侧改调统一判定（INV-3）
  └─ 4c temp/videos/source|work 清理覆盖；changelog 补条目
```

### H.5 预计需要修改的文件与模块

| 文件 | 阶段 0 | 阶段 1 | 阶段 2 | 阶段 3 | 阶段 4 |
|---|:---:|:---:|:---:|:---:|:---:|
| `electron/video-cache-cleanup.js` | ✅ | | | ✅（新增组） | ✅ |
| `electron/store.js` | | ✅ | ✅ | ⚠（若需新标记键） | ✅ |
| `electron/main.js` | | ✅ | | ✅（新通道） | ✅ |
| `electron/preload.js` | | | | ✅ | ✅ |
| `electron/video-temp-cleanup.js` | | ✅ | | | ✅（正则） |
| `index.html`（设置页） | | | | ✅ | ✅ |
| `electron/video-source.js` | | | | ⚠（若需枚举 `videos/`） | |
| `electron/paths.js` | | | | ⚠（若新增目录类别） | |
| `tests/*` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `ai-launch-master/CHANGELOG.md` | | | | | ✅ |

> 预计需要**新增**的后端模块：`electron/manual-cleanup.js`（或作为 `video-cache-cleanup.js` 的第三个分组族扩展——**推荐后者**，可复用全部安全内核）。

### H.6 M4 适合承担的具体实施任务

| 任务 | 适合的原因 | 交付物 | 验收标准 |
|---|---|---|---|
| **M4-A：阶段 0 语法修复** | 单文件、单点、低风险 | `video-cache-cleanup.js` 修复 + `node --check` 证据 | 129 条用例恢复可运行且全绿 |
| **M4-B：P1-4 接线** | 改动小、语义明确，但**必须**自动侧手动侧同实例 | `main.js` + `video-temp-cleanup.js` + `store.js` 注入 + 定向测试 | `available.active` 在两侧均为 true；R17 红线有测试钉住 |
| **M4-C：O-1 / O-2 / O-3 修复** | 三个独立缺陷，可拆三份，各自需"红→绿"证明 | `store.js` + `tests/p11-*.test.js` | 每个缺陷先写复现红测再修绿；**O-3 必须同时钉住「不永久卡死」与「不误伤合法残留」两根钉子**（O3-T1 / O3-T3） |
| **M4-D：P1-2 落列 + 空值语义** | 涉及 schema 迁移 + 双模式 + 写入穿线 | `store.js` 迁移 + `addPub` 写入 + 测试 | 双模式（SQLite / JSON）行为一致；空值语义符合 GPT 裁定；**迁移回填属对既有用户数据的一次性写入，派发时须明确授权** |
| **M4-E：手动清理后端** | 新模块，可复用度高 | `electron/manual-cleanup.js`（或第三分组）+ `main.js` 通道 + `preload.js` | 候选范围只含 `videos/` + `saved-videos/`；token 化；删除前全量复核；引用保护接入统一枚举；无绝对路径外泄 |
| **M4-F：手动清理前端** | 复用模板明确 | `index.html` 设置页新分区 + JS | 文件列表 + 逐文件勾选 + 逐文件确认 + 结果反馈 + 打开目录 |
| **M4-G：M4-1 收尾（finalAssets）** | 上一轮半成品，接续成本低 | `video-cache-cleanup.js` 完整实现 + 测试 | `sub-*.ass` / `frz-*` 可单独清理；同 stamp 联动删除；stamp 完整精确比对 |

**建议派发顺序与并行度**：M4-A → (M4-B ‖ M4-E后端 ‖ M4-F前端) → M4-C → M4-D → M4-G。
⚠️ **M4-D 必须在 M4-C 之后**（G-5 门槛）。⚠️ **M4-F 依赖 M4-E 的接口契约**，需先冻结契约。

### H.7 预计需要增加的测试

| 类别 | 具体 | 数量级 |
|---|---|---|
| 回归恢复 | `video-cache-cleanup.test.js` + `p11` 重新加载后全绿 | 129（已存在，需跑通） |
| P1-4 | 自动侧与手动侧**注入同一枚举器实例**的断言（R17）；枚举器抛错 ⇒ 两侧都 fail-closed | ~6 |
| O-1 | mapping 源非法行（null/undefined/非字符串/空白）⇒ `unconfirmed=true`；**1 行坏记录不得阻止后续合法记录** | ~8 |
| O-2 | plan 源 `copy` 解析失败 / 结构非法 ⇒ `unconfirmed=true` + reason 分级；**合法空形态不得误判** | ~8 |
| O-3 | 空 platforms + **有活任务行** ⇒ 不漏检；空 platforms + **无活任务行** ⇒ 不误伤（O3-T1 / O3-T3 两根钉子）；非数组脏数据 | ~7 |
| P1-2 | 列探测（SQLite / JSON 双模式）；空值语义；`addPub` 写入穿线；历史行不影响新行 | ~10 |
| 端到端解封 | **用真实 store** 构造「已确认无引用」的 final ⇒ `referenceSourcesComplete===true` 且**可被删除**（补 `tests/video-cache-cleanup.test.js:93-100` 恒 true stub 留下的空白） | ~4 |
| 手动清理后端 | 候选范围只含两目录；token 化；越界/symlink/目录/非普通文件拒绝；身份复核；数量上限；store 不可用整组 blocked；错误码不含绝对路径 | ~20 |
| 手动清理前端 | 列表渲染；勾选状态；逐文件确认；结果与失败渲染；部分失败 | ~8 |
| M4-1 | `finalAssets` 孤儿判定（同名 stamp 存在 ⇒ 保留）；stamp 完整精确比对（**绝不做前缀/子串匹配**）；联动删除失败不回滚主视频 | ~10 |

**总量估计：新增 ~80-100 条用例。**

### H.8 需要用户（及 GPT）先确定的产品行为

> 以下每一项都会**直接改变实现**，不宜由 M4 自行决定。

| # | 待定问题 | 选项 | 影响 |
|---|---|---|---|
| **Q1** | **手动清理的删除语义**：用户点「删除」是**真删**还是「移入回收站」？ | (a) 直接 unlink；(b) 移到 `<userData>/.trash/`；(c) 先删后留墓碑 | 决定是否需要回收站目录、是否可撤销 |
| **Q2** | **`videos/` 里正在被当前会话使用、或仍被作品/计划引用的录屏，如何提示？** | 现有 `reason` 码体系可扩展 | 决定 UI 文案与保护粒度 |
| **Q3** | **删掉 `saved-videos/` 的副本，是否要同步处理 `work-videos/` 里的原件？** | (a) 完全独立；(b) 若该 saved 副本是某作品 `finalVideo:` 指向的文件则连带 | 决定是否引入「副本—原件」关联记录 |
| **Q4** | **是否需要为 `videos/` / `saved-videos/` 建立持久化「用户保存」标记**（如 `savedVideo:` / `assetRecord:` 前缀）？ | (a) 需要（可精确知道「用户主动保存的」）；(b) 不需要（目录即语义） | 决定后端是否要新增 KV 键与迁移 |
| **Q5** | **`videos/` 的 `.meta.json` sidecar**：删主视频时是否连带删 sidecar？ | recorder 组已有「主视频删成功后才连带删 sidecar」的实现范式（`video-cache-cleanup.js:911-933`），可照搬 | 决定实现细节 |
| **Q6** | **手动清理的入口位置**：设置页新开一个分区（第八个），还是并入现有「视频缓存管理」？ | 两者语义不同（用户明确区分），**建议新开分区** | 决定 `index.html` 结构 |
| **Q7** | **是否保留现有「视频缓存管理」（临时文件管理器）？** | (a) 保留并改名/加说明；(b) 移除 | 决定是否要迁移既有用户认知 |
| **Q8** | **`temp/videos/source/` 与 `temp/videos/work/` 是否纳入自动清理？** 纳入需先定保留期与引用口径 | (a) 纳入；(b) 保持现状 | 决定阶段 4 的范围 |
| **Q9** | **final 解封的顺序**：是先让 final 能删（阶段 1-2），还是先做手动清理（阶段 3）？ | 建议**并行**；但若资源紧张，手动清理（用户可感知）优先 | 决定派发排期 |
| **Q10** | **M4-1（字幕/静帧）是否必须本轮收尾？** | (a) 必须（当前是半成品）；(b) 可后置 | 决定阶段 4 是否进本轮 |

---

## 附：本轮执行的检查清单（可复现）

```
# 语法与加载
node --check ai-launch-master/electron/video-cache-cleanup.js          # ✗ SyntaxError
git show HEAD:ai-launch-master/electron/video-cache-cleanup.js > /tmp/x.js && node --check /tmp/x.js   # ✓

# 测试
npx vitest run                                                       # 3601 总 / 3530 通过 / 67 失败 / 4 跳过
npx vitest run tests/video-cache-cleanup.test.js tests/p11-collect-asset-references.test.js \
                 tests/video-temp-cleanup.test.js tests/p03-final-video-cleanup-gate.test.js \
                 tests/ai-voice-cleanup.test.js                        # 2 文件整文件无法加载

# 关键事实核对
grep -n "video_path" electron/store.js        # pubs 表无 video_path 列
grep -rn "listInternalAssets" electron/*.js    # 只注入 video-cache-cleanup，未注入 assessFinalVideoCleanup
grep -rn "unlinked" electron/                 # 0 命中（目录不存在）
grep -rn "savedVideo:\|assetRecord:\|pendingOp:" electron/ index.html   # 0 命中
grep -n "DELETE FROM pubs" electron/store.js  # 仅 deletePubs，无级联
```

---

*报告结束。本轮为只读调查：未修改 Rokit 源码 / 测试 / 配置 / 生产数据，未执行 Git 写操作，未派发 M4 实施任务。唯一写入为 `Reports/ROKIT-CLEANUP-DEV-HANDOVER-REPORT-001.md`（本文件）与 `.claude/checkpoint.md`（项目检查点）。*
