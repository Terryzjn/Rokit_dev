# ROKIT-MANUAL-CLEANUP-001 · 手动清理与视频资产保护专项 · 第一阶段只读审计报告

- 审计日期：2026-12-07
- 审计范围：只读审计（未实施任何代码修改）
- 执行方式：M3 审查员（`m3-reviewer`）执行分析 + 主会话独立复核全部关键结论
- 仓库：`C:/workspace/rokit`

---

## 1. 当前仓库基线

| 项 | 值 | 取证方式 |
|---|---|---|
| branch | `main` | `git rev-parse --abbrev-ref HEAD` |
| HEAD | `1368642db3ca73d206cd10f420ba5577e9e8ecaa` | `git rev-parse HEAD` |
| HEAD 标题 | 「增加了自动清理文件功能，防止音视频文件一直增加」 | `.git/logs/refs/heads/main:20` |
| staged | **0** | `git diff --cached --name-only | Measure-Object` → 0 |
| modified | **31** | `git diff --name-only | Measure-Object` → 31（工作区均有未提交改动） |
| untracked | **74** | `git status --porcelain=v1` 总计 105 行，其中 untracked 74 |
| git status 总条目 | 105 | `git status --porcelain=v1 | Measure-Object` |
| 生产包版本 | `rokit@0.1.5` | `ai-launch-master/package.json:4` |

> 注意：`ai-launch-master/electron/video-cache-cleanup.js` 与 `ai-launch-master/electron/paths.js` 均为 **untracked**（新增未提交文件）。这意味着本专项的核心清理模块尚未进入版本控制，存在丢失风险。

### 1.1 生产文件 SHA256

| 文件 | SHA256 | 行数 |
|---|---|---|
| `ai-launch-master/electron/main.js` | `1CE603681D9843CCBAA64C2112DD81A17A5A0B326C3594D54C323E1953D6DE7A` | 6523 |
| `ai-launch-master/electron/preload.js` | `FCC8C95FCBC9585358E293EBAA564F705544AA273B30B76037722914AFC39289` | 242 |
| `ai-launch-master/electron/paths.js` | `F4BA1667BD658D0492F7FC7DA5A936747838101ADBE396C3266200BA38099C2D` | 190 |
| `ai-launch-master/electron/video.js` | `A7A521819D3D85B42EF4A0D21911F537C84A511D7528D4BD4CC3F72A4DBA59C6` | 427 |
| `ai-launch-master/electron/video-temp-cleanup.js` | `919EA77AF39A7BFDB21F1F61EE3F4C581DAB6F08766C4756369AE56CBB88D1D4` | 144 |
| `ai-launch-master/electron/video-cache-cleanup.js` | `F6B126204DE572CE6B27099F8AFD800A6CB5692A37F1E8FE839DE198E21DAC54` | 760 |
| `ai-launch-master/electron/video-source.js` | `33AF88162A98211977E1E0DB890F15ED71A9C6E3FCF7A8D39CD1F58A610AF67F` | 610 |
| `ai-launch-master/electron/ai-demo.js` | `2D07D3D4049C7638441600FA5E6E16B535A4E28A2ED24DD0413ACFE525D73C2C` | 417 |
| `ai-launch-master/electron/store.js` | `DED7659A5C8B1EBF73B4996DDC7A7712CFCCE6CAFC8111F253BA44CBAB731E9F` | 3704 |
| `ai-launch-master/electron/caption-burn.js` | `1198C207FFA61A339BDAF765A3BCC6087770E13915DD050B40CD6D8018796E69` | 458 |
| `ai-launch-master/electron/recorder.js` | `C9AC33929B0BD971F8FD6AE38330B8004520C7AC6A553223A5D248E6D6337EC8` | 199 |
| `ai-launch-master/index.html` | `1ACB4AAE6BD7990C49E911535661E0159B81222D84761DC5FF139E26F9DE1AF6` | 19795 |

---

## 2. 手动清理完整调用链

已**完整接入**并可端到端触发。

```
设置页 UI（第 7 分区「🧹 视频缓存管理」）
  index.html:2410-2450
    · cfgCacheScan()            → 重新扫描
    · cfgCacheOpenFolder('recorder'|'final') → 打开文件夹
    · cfgCacheClean(group)      → 打开二次确认面板
    · cfgCacheConfirmOk()       → 唯一调用 purge 的入口
    · cfgCacheConfirmCancel()   → 绝不调用 purge
    ▼
preload 窄范围 API（3 个，无通用删除能力）
  preload.js:245-253
    videoCacheScan() / videoCacheOpenFolder(group) / videoCachePurge(payload)
    ★ 测试显式断言禁用 videoCacheDelete/Remove/Unlink/OpenPath/Write/Read
      （tests/video-cache-cleanup.test.js:902）
    ▼
IPC 三个窄范围通道
  main.js:6308  ipcMain.handle('video-cache:scan')         —— 不接受任何参数
  main.js:6319  ipcMain.handle('video-cache:open-folder')  —— 只接受 'recorder'|'final'
  main.js:6335  ipcMain.handle('video-cache:purge')        —— 只接受 { tokens[], protectPath?, dryRun? }
    · protectPath 必须落在 final 白名单根内，否则忽略（main.js:6294-6306）
    · token 数上限 MAX_PURGE_TOKENS = 500（main.js:6342）
    · 错误只回传错误码，绝不回传含绝对路径的原始 err.message（main.js:6284-6292）
    ▼
独立清理模块 electron/video-cache-cleanup.js（812 行）
    createVideoCacheCleanup({ roots, listInternalAssets, assessFinalVideo, openPath })
      roots.recorder = <userData>/temp/videos/recorder   （main.js:74）
      roots.final    = <userData>/temp/videos/final      （main.js:75）
    scan() / purge() / openFolder()
    ▼
依赖判定
  listInternalAssets → video-source.listInternalAssets()   （活动录屏保护）
  assessFinalVideo   → store.assessFinalVideoCleanup(path, { managed: true })  （成品引用保护）
    ▼
shell.openPath(dir)  （main.js:92）
```

### 2.1 清理涉及的文件类型与目录

| 组 | 根目录 | 文件名正则 | 说明 |
|---|---|---|---|
| recorder | `<userData>/temp/videos/recorder` | `/^[a-f0-9]{8,32}\.(webm\|mp4\|mov\|mkv)$/i` | 手动录屏临时文件 |
| recorder（sidecar） | 同上 | `<主视频名>.meta.json` | 仅主视频删除成功后由主进程内部删除 |
| final | `<userData>/temp/videos/final` | `/^final-[^\\/:*?"<>|]*\.mp4$/i` | 配音合成临时成品 |

**不在清理范围内（结构性保证）**：`videos/`、`saved-videos/`、`work-videos/`、`voice-profiles/`、`temp/videos/source/`、`temp/videos/work/`、`temp/voices/`。

证据：
- `video-cache-cleanup.js:38` — `GROUP_KEYS = ['recorder', 'final']`
- `video-cache-cleanup.js:156` — 缺少任一 root 即抛错，只有两个 root
- `main.js:74-75` — 只注入 recorder/final 两个 root
- `video-temp-cleanup.js:21-26` — 自动清理模块同样显式列出 work-videos/saved-videos/videos 为「不碰」
- `main.js:2584`、`main.js:6236`、`preload.js:235` — 三处复述同一保护承诺

### 2.2 删除前的安全校验链（video-cache-cleanup.js）

1. **固定白名单根目录** — 渲染层不能传目录/绝对路径/文件名（模块头注释 1）
2. **token 化** — 扫描生成一次性随机 token（16 字节 hex），删除只接受 token；token→路径映射仅存在于主进程内存（注释 2；`TOKEN_TTL_MS = 10min`；`MAX_PURGE_TOKENS = 500`）
3. **活动录屏保护** — `listInternalAssets()`；枚举异常 ⇒ recorder **整组禁止删除**；删除前再枚举一次（批次级预检）；扫描后新登记的活动资产按**单文件**跳过；再次枚举失败 ⇒ recorder 全部跳过（fail closed）（注释 3；`video-cache-cleanup.js:313-338`）
4. **final 引用保护** — `store.assessFinalVideoCleanup()`；仅 `ok===true && eligible===true` 可删；store 不可用 ⇒ final **整组禁止删除**（注释 4；`video-cache-cleanup.js:440-450`）
5. **新鲜度保护** — 两组统一 5 分钟窗口（`FRESH_WINDOW_MS = 5*60*1000`，`video-cache-cleanup.js:34`）
6. **删除前复核** — 重新 lstat + realpath + 逐级路径分量校验（拒 symlink/junction）+ 身份比对（size/mtime/ino，ino 不可用时退化 birthtimeMs）（`video-cache-cleanup.js:66-118`, `193-220`）
7. **错误信息脱敏** — 只回传错误码（`video-cache-cleanup.js:196-205`）

---

## 3. 视频目录及路径关系图

```
<userData>/
├── videos/                     用户主动保留的录屏           【永久保护】
│     └── <id>.webm + <id>.webm.meta.json
├── saved-videos/               用户主动保存的成品视频       【永久保护】
├── work-videos/                与作品关联的归档成品视频     【受引用保护】
├── voice-profiles/             用户原始音源                 【永久保护】
├── temp/
│   ├── videos/
│   │   ├── recorder/           手动录屏临时文件  ← 手动清理组 1
│   │   │     └── <hex8-32>.webm(+.meta.json)
│   │   ├── final/              合成临时成品     ← 手动清理组 2
│   │   │     └── final-*.mp4 / sub-*.ass / frz-*
│   │   ├── source/             用户上传视频的工作副本
│   │   └── work/               转码中间物
│   └── voices/                 临时音频
└── （数据库 settings_kv）
      finalVideo:<workId>       作品 → 最新成品视频
      finalVideo:draft_*        公众号草稿 → 成品视频
      plan_tasks.copy[平台].videoPath   计划阶段 → 成品视频
```

路径常量唯一真源：`electron/paths.js:27-38`（`RELATIVE_DIRS`）。

### 3.1 各目录实际用途与历史兼容目录

| 目录 | 实际用途 | 证据 |
|---|---|---|
| `videos/` | 用户主动点「保留录屏」后的正式保存位置 | `ai-demo.js:35,53,197` |
| `saved-videos/` | 用户点「保存视频」后的成品副本，**不参与任何自动清理** | `video-source.js:524-555` |
| `work-videos/` | 发布成功后归档的成品视频（与作品关联） | `main.js:2264-2289` |
| `temp/videos/recorder/` | 停止录屏即落盘的临时录屏 | `recorder.js:24-29` |
| `temp/videos/final/` | 配音合成产物树 | `caption-burn.js:37-54` |
| `temp/videos/source/` | 用户上传视频的工作副本（不移动/不覆盖/不删除原文件） | `video-source.js:155` |
| `temp/videos/work/` | 转码中间物 | `ai-demo.js:266-284` |

历史兼容目录：`ai-launch-master/electron/_fallback_videos/`（untracked）—— 非 Electron 环境的单测回退目录，**不参与生产清理**，无需处理。

---

## 4. 用户主动保留录屏保护核查 —— ✅ 通过

### 4.1 完整生命周期

| 阶段 | 行为 | 证据 |
|---|---|---|
| 录屏中 | 写入 `<userData>/temp/videos/recorder/` | `recorder.js:24-29` |
| 停止录屏 | 自动落盘到临时目录（不移动） | `ai-demo.js:40-41,492` |
| 用户点「保留录屏」 | `demo:retain-recording` → `retainRecording()` | `ai-demo.js:472-478, 166-261` |
| 移动目标 | `<userData>/videos/` | `ai-demo.js:197` |
| 重名处理 | 自动编号 `-1 / -2 …`，**绝不覆盖**；上限 9999 | `ai-demo.js:200-210` |
| sidecar 同步 | 主文件 + `<file>.meta.json` 一起移动；sidecar 内 `filePath` 更新为目标路径 | `ai-demo.js:213-236` |
| assetId 同步 | 用**原 assetId** 重新登记（`Map.set` 覆盖，id 不变） | `ai-demo.js:238-252` |
| renderer 路径同步 | `d.savedAsset` 更新 fileName/filePath/metaPath/fileSize；`state.videoAsset` 不含 filePath 无需改动 | `index.html:7021-7027` |
| 回滚保证 | 任一步失败 ⇒ 主文件与 sidecar 一起回滚到临时目录，不留半完成状态 | `ai-demo.js:216-251` |

**安全设计**：只接受 `assetId`，真实路径一律从主进程 `video-source._internalStore` 取，**绝不信任 Renderer 传入的绝对路径**（否则渲染层可借此移动任意本地文件）—— `ai-demo.js:140-145`。

**幂等性**：若源已在 `videos/`，视为已保留，直接返回当前资产（`alreadyRetained: true`）—— `ai-demo.js:188-193`。

### 4.2 是否可能被手动清理误删 —— ✅ 否（结构性保护）

`videos/` **不在**任何清理白名单内：

- `video-cache-cleanup.js:38` — `GROUP_KEYS = ['recorder', 'final']`，只有两组 root
- `main.js:74-75` — 只注入 recorder/final 两个 root
- `video-cache-cleanup.js:156` — root 缺失即构造失败，无法注入第三个 root

即使文件曾停留在 `temp/videos/recorder/`：
- 被保留 ⇒ 文件已**移出** recorder 目录（移动，不是复制）⇒ recorder 扫描根本看不到它
- sidecar 同理一并移出

### 4.3 未保留录屏是否阻断后续创作 —— ✅ 不阻断

- `index.html:6967-6984` 的 `__manualNextEnabled` 不含 `retained` 条件 ⇒ 未保留可继续配音/字幕/编辑
- `index.html:7021-7027` — 保留失败时 `d.savedAsset` 仍指向临时文件，流程可继续
- `video-source.js:155` — 工作副本不移动/不覆盖/不删除原文件，素材仍可用

---

## 5. 最终成品视频保护核查 —— ✅ 通过

### 5.1 引用关系完整性

| 引用类型 | 键 / 字段 | 判定代码 |
|---|---|---|
| 作品最新成品 | `finalVideo:<workId>` | `store.js:3574-3581` |
| 公众号草稿成品 | `finalVideo:draft_*` | `store.js:3574-3581`（同前缀，draft 单独计数展示） |
| 计划阶段引用 | `copy[平台].videoPath` | `store.js:3486-3540` |

### 5.2 多平台（YouTube）引用遗漏 —— ✅ 已修复

`_collectPlanVideoReferences(target)`（`store.js:3486`）以 `stage.platforms` 为**平台白名单**逐个平台检查 `copy[平台].videoPath`，**不再只扫 GitHub**；平台被移出该阶段后不再算引用（`store.js:3494-3506`）。

### 5.3 fail-closed 语义

| 情形 | 结果 | 证据 |
|---|---|---|
| 空路径 | `{ ok:false, eligible:false, reason:'缺少视频路径' }` ⇒ 保留 | `store.js:3566-3569` |
| 读取作品映射抛错 | `ok:false` ⇒ 保留 | `store.js:3582-3585` |
| 计划引用读取抛错 | `ok:false` ⇒ 保留 | `store.js:3609-3615` |
| 有计划无对应任务行 | `unconfirmed=true` ⇒ 保留 | `store.js:3525-3535` |
| store 整体不可用 | final 整组禁止删除 | `main.js:84-88` + `video-cache-cleanup.js:440-450` |
| 仍是作品最新成品 | `eligible:false` ⇒ 保留 | `store.js:3598-3602` |
| 被未完成计划引用（pending/running/needs_review/**failed**） | `eligible:false` ⇒ 保留 | `store.js:3628-3636` |
| 已完成(done)/已取消(cancelled) | 不再阻塞清理 | `store.js:3628-3631` |
| 无法确认是 Rokit 管理文件 | `eligible:false` ⇒ 保留 | `store.js:3604-3608` |

**failed 也算未完成 ⇒ 宁可保留**，这是正确的保守取向。

### 5.4 启动/退出时是否无条件清视频 —— ✅ 否

- 启动：`main.js:6191-6200`（`ai-voice:cleanup`）只清 AI 语音，**不清视频**
- 退出：`main.js:6757-6768` 同理
- 临时成品自动清理是**显式触发**的 `video-temp:cleanup` IPC（`main.js:6242`），由主进程在作品流程完成时调用，且判定权完全交给 `store.assessFinalVideoCleanup()`

### 5.5 清理失败是否阻断作品完成 —— ✅ 否

- `video-temp:cleanup` IPC 内部 `try/catch` 包裹，异常时 `resolve({ ok:false, error })` 而非抛出（`main.js:6265-6271`）
- `video-cache:purge` 同样全 try/catch（`main.js:6357-6362`）
- 清理失败不抛向创作链路

---

## 6. 文件夹打开功能核查 —— ⚠️ 部分实现

### 6.1 已实现

| 目标 | 入口 | 证据 |
|---|---|---|
| 临时录屏目录 | 设置页 `cfgCacheOpenFolder('recorder')` | `index.html:2422`, `main.js:6319` |
| 临时成品目录 | 设置页 `cfgCacheOpenFolder('final')` | `index.html:2432`, `main.js:6319` |
| 作品成品视频 | `work-video:reveal` IPC | `main.js:788-813` |

### 6.2 未实现 —— 需在第二阶段补齐

| 目标 | 状态 | 建议新增位置 |
|---|---|---|
| **已保留录屏目录 `videos/`** | ❌ 缺失 | `main.js:6319` 的 `video-cache:open-folder` 增加第三个 group（**只读分组，不提供清理按钮**）；`preload.js:246` 保持 group 字符串白名单；`index.html:2422-2436` 增加只读分组 UI |
| **用户保存目录 `saved-videos/`** | ❌ 缺失 | 同上 |
| **归档目录 `work-videos/`** | ❌ 缺失 | 同上（可选，视 GPT 决策） |

**现状**：用户保留录屏后，唯一能看到路径的方式是一次性 toast「录屏已保留到 <绝对路径>」（`index.html:7049`，5 秒后消失）。错过即无法定位文件。

**重要约束**：新增打开目录能力**必须复用 `video-cache:open-folder` 的固定 group 白名单模式**，由主进程把 group 映射到固定目录。**严禁**复用 `shell:reveal`（见风险 R2）。

---

## 7. 历史问题复查

| # | 历史问题 | 状态 | 证据 |
|---|---|---|---|
| H1 | 清理时序（作品未完成即清理） | ✅ 已修复 | 删除资格完全由 `assessFinalVideoCleanup` 判定；未完成计划引用 ⇒ 保留；`store.js:3628-3636` |
| H2 | YouTube 引用遗漏（只扫 GitHub） | ✅ 已修复 | 多平台白名单扫描 `store.js:3494-3512` |
| H3 | 空路径被 `path.resolve('')` 规范成 cwd | ✅ 已修复 | `store.js:3566`；`main.js:6259` 注释明确「空串会被 path.resolve('') 规范化成 cwd」并显式过滤 |
| H4 | 重复调用 / 幂等 | ✅ 已修复 | 一次性 token + 批次 token 集合 + TTL；`invalidateGroupTokens`；已保留录屏幂等 `alreadyRetained` |
| H5 | sidecar 移动后 `filePath` 不同步 | ✅ 已修复 | `ai-demo.js:213-236` 更新 sidecar 内 filePath |
| H6 | sidecar 移动失败导致半完成状态 | ✅ 已修复 | 回滚主文件 `ai-demo.js:216-221`；注释明确记录了早期 bug（先 unlink destMeta 再判断 srcMeta ⇒ sidecar 丢失）及其修复 |
| H7 | 早期实现先 unlink destMeta 再判断 srcMeta 是否存在 ⇒ sidecar 丢失 | ✅ 已修复（代码中留有明确警示注释） | `ai-demo.js:228-233` |
| H8 | 渲染层可传任意路径 | ✅ 已修复 | token 化 + 固定 root；`preload.js:245-253`；测试 `tests/video-cache-cleanup.test.js:902` 显式断言禁用通用删除 API |
| H9 | 错误信息泄露绝对路径到渲染层 | ✅ 已修复 | `main.js:6284-6292` + `video-cache-cleanup.js:196-205` 只回传错误码 |
| H10 | Windows junction / symlink 逃逸 | ✅ 已缓解 | 逐级分量检查 + realpath 边界 + lstat 拒 symlink（`video-cache-cleanup.js:71-97`）；模块头明确声明不声称彻底消除 TOCTOU |
| H11 | 删除作品时误删成品视频 | ✅ 已修复 | `main.js:2583-2584`：只回收 `work-videos/` 内普通文件；`temp/videos/final/`、`saved-videos/`、`videos/`、`voice-profiles/` 永不范围内 |
| H12 | 缺侧提示用户先备份 | ✅ 已实现 | `index.html:2413`：「建议先「打开文件夹」把想保留的视频复制到其它位置，再回来清理」 |

**遗留（未修复，但有明确边界声明）**：TOCTOU 窗口（Node 路径检查与 unlink 之间）。模块头 `video-cache-cleanup.js:19-26` 已明确声明「不声称彻底消除并发替换风险」，属可接受的风险披露。

---

## 8. 当前测试情况

### 8.1 本轮实测

| 套件 | 结果 | 命令 |
|---|---|---|
| `tests/video-cache-cleanup.test.js` | ✅ **92 passed / 92** | `npx jest tests/video-cache-cleanup.test.js` |
| `tests/manual-recording-retain.test.js` | ✅ 通过 | 合并运行 |
| `tests/work-video-reclaim.test.js` | ✅ 通过 | 合并运行 |
| `tests/work-video-archive.test.js` | ✅ 通过 | 合并运行 |
| `tests/final-video-mapping-lifecycle.test.js` | ❌ **4 failed / 114 passed**（合并运行共 118） | 见下 |

### 8.2 4 个失败的归因 —— 环境问题，非本专项缺陷

失败原因**全部**是 `store.mode === 'error'` 与随后的 `this.data.works` undefined（`store.js:1265`）：

- 用例 1a：`expect(store.mode).toBe('sqlite')` — 实际为 `error`（`tests/final-video-mapping-lifecycle.test.js:59`）
- 用例 1b/1c/1d：`TypeError: Cannot read properties of undefined (reading 'works')`（`store.js:1265`）

根因：`better-sqlite3` 原生模块在当前 Node/Electron ABI 下不可用，Store 降级为 JSON 兜底模式前先落入了 error 分支。该套件依赖 SQLite 模式，与手动清理功能本身无关。

**佐证**：仓库自带 `ai-launch-master/tests/better-sqlite3-electron-abi.test.js`（untracked）正是针对该 ABI 问题的专项测试。

### 8.3 基线记录

`ai-launch-master/baseline-phase1.json` 首字段记录：`numFailedTestSuites: 27, numFailedTests: 63, success: false`。
因此**不能断言本专项测试全绿**；本专项相关的 `video-cache-cleanup.test.js` 单独运行是全绿的（92/92）。

---

## 9. 风险分级及具体证据

### 🔴 R1 —— 「打开已保留录屏目录」完全缺失

- **证据**：`index.html:2419-2436` 仅 recorder/final 两组；全仓库 grep 无 `RELATIVE_DIRS.videos` 的打开入口（`paths.js:27` 定义了 `videos`，仅 `ai-demo.js:35` 用于移动目标）
- **影响**：用户保留录屏后只能靠一次性 toast（`index.html:7049`）定位文件，错过即无法找回
- **建议**：新增**只读**分组（只可打开，**绝不提供清理**）

### 🔴 R2 —— `shell:reveal` / `clipboard:write` 是悬空 preload API

- **证据**：`preload.js:295-296` 声明了 `writeClipboard` / `revealInFolder` 通道；全仓库 grep `ipcMain.handle('shell:reveal'` 与 `handle('clipboard:write'` **均无匹配**；`main.js:3345` 只注册了 `shell:openExternal`
- **影响**：Product Hunt 面板按钮（`index.html:18459-18465`）调用会静默失败
- **与本专项的关联**：⚠️ 第二阶段若要补「打开文件夹」，**绝不可复用这条无防护通道**——渲染层传路径 = 任意本地文件访问能力
- **建议**：沿用 `video-cache:open-folder` 的固定 group 白名单模式

### 🟠 R3 —— 核心清理模块与路径模块均未纳入版本控制

- **证据**：`git status --porcelain` 中 `?? ai-launch-master/electron/video-cache-cleanup.js` 与 `?? ai-launch-master/electron/paths.js` 为 untracked
- **影响**：760 行核心清理逻辑 + 190 行路径唯一真源存在丢失/不可回滚风险
- **建议**：第二阶段动代码前先确认这两个文件的提交归属（需 GPT 决策，见 §11-D1）

### 🟠 R4 —— recorder 组会删除「未保留且超 5 分钟」的临时录屏

- **证据**：`video-cache-cleanup.js:34` `FRESH_WINDOW_MS = 5min`；`video-cache-cleanup.js:363-364` 仅在 `active-session` 与 `recently-modified` 之外才签发删除 token
- **影响**：会话重启后 `_internalStore` 清空（`video-source.js` 的内存 Map），活动资产保护同时失效 ⇒ 用户可能失去**仍在创作中、但尚未点保留**的录屏
- **缓解**：`recorder.js:24-29` 临时目录本身是会话级的，重启后旧录屏本就不再自动关联当前会话
- **建议**：第二阶段可考虑在 recorder 组提供「本会话录屏」只读保护或明确提示（需 GPT 决策，见 §11-D2）

### 🟡 R5 —— `work-videos/` 在「删除作品」路径下可被回收

- **证据**：`main.js:2744-2753`、`main.js:2792-2799`（仅当为「最后引用者」时）
- **说明**：这是**用户主动删除作品**触发的显式回收，不是临时清理误删，与业务规则的「临时清理不得误删」不冲突
- **口径冲突**：与「最终成品视频必须保护」的绝对化措辞可能冲突 ⇒ 需 GPT 明确口径（见 §11-D3）

### 🟡 R6 —— TOCTOU 窗口

- **证据**：模块头 `video-cache-cleanup.js:19-26` 自行声明
- **说明**：已通过「最后一次 lstat 紧邻 unlink」压缩窗口，Windows junction 另有 realpath 边界兜底。属可接受风险，已诚实披露

---

## 10. 推荐的最小修改方案（第二阶段，本次不实施）

按「最小改动、逐条对应风险」原则排序：

### M1（对应 R1）—— 新增「打开已保留录屏目录 / 用户保存目录」
- **主进程** `main.js:6319`：`video-cache:open-folder` 的 group 白名单扩展为 `recorder` / `final` / `videos` / `saved-videos`
- **实现方式**：group → `paths.RELATIVE_DIRS` 固定映射（与 `main.js:74-75` 同一模式），**不接受任何路径参数**
- **preload** `preload.js:246`：签名不变（仍是 group 字符串）
- **renderer** `index.html:2419-2436`：新增一个**只读**分组 UI（按钮「打开文件夹」+ 说明文案），**不提供「清理」按钮**
- **必须**：`video-cache-cleanup.js` 的 `GROUP_KEYS` **保持** `['recorder','final']` 不变 —— 打开目录与清理资格是两件事，不得混用

### M2（对应 R2）—— 清理悬空 preload API
- 二选一：补齐 `shell:reveal` / `clipboard:write` 的主进程 handler，**或**删除 `preload.js:295-296` 的声明
- ⚠️ 若补齐 `shell:reveal`，必须做路径白名单校验（只允许落在受管目录内），否则等于给渲染层任意文件访问能力
- **建议**：本专项不做（属 Product Hunt 路径），单独排期；如 GPT 要求同批处理，则必须加白名单

### M3（对应 R3）—— 版本控制归位
- 确认 `video-cache-cleanup.js` / `paths.js` 的提交归属后再改代码
- **本轮不执行任何 git 写操作**

### M4（对应 R4）—— recorder 组的会话级保护
- 若 GPT 认可：在 recorder 组增加「本会话内录屏」只读标记，或在清理确认文案中显式提示「5 分钟前未保留的录屏将被删除」
- **不改** `videos/` 的保护逻辑

### M5 —— 补齐「打开归档目录 `work-videos/`」
- 可选，取决于 §11-D3 决策

---

## 11. 需要 GPT 决策的事项

| ID | 决策项 | 选项 | 建议 |
|---|---|---|---|
| **D1** | `video-cache-cleanup.js` / `paths.js` 是未跟踪新文件 —— 是否在第二阶段开始前先纳入版本控制？ | (a) 先单独提交这两个文件再做功能修改；(b) 与第二阶段改动一起提交 | (a) 先提交，便于 diff 回滚与审计 |
| **D2** | recorder 组删除「超 5 分钟且未保留」的临时录屏是否符合业务预期？ | (a) 保持现状（仅会话级保护）；(b) 增加更长的默认保留窗口；(c) 清理前显式提示用户 | (c) —— 提示成本最低，且不牺牲清理能力 |
| **D3** | 「最终成品视频必须保护」的口径是否覆盖「用户主动删除作品时回收 `work-videos/` 归档视频」？ | (a) 覆盖 → 需改删除作品流程；(b) 不覆盖（视为用户显式删除的合理连带回收） | (b) —— 这是用户主动操作，且已有「最后引用者」判定 |
| **D4** | 第二阶段是否同批处理 R2 的悬空 preload API？ | (a) 同批；(b) 单独排期 | (b) —— 属 Product Hunt 路径，且有安全面改动 |
| **D5** | 「打开文件夹」新增分组的范围 | (a) 仅 `videos/`；(b) `videos/` + `saved-videos/`；(c) 再加 `work-videos/` | (b) —— 覆盖用户两个主动保存动作；`work-videos/` 与 D3 联动 |

---

## 12. 本轮「没有修改代码 / 没有删除文件 / 没有改变数据库」的证据

### 12.1 未修改任何代码

- 本轮**唯一的写操作**是创建本报告文件 `Reports/ROKIT-MANUAL-CLEANUP-001-audit.md`（§12.4）
- 所有生产文件均为**只读**操作（`tools.read` / `tools.grep` / `tools.grep` / `tools.glob`）
- SHA256 清单（§1.1）在审计**结束时**重新计算，可与后续任何修改做逐一比对
- M3 审查员子会话的`write` / `edit` / `bash` 工具均不可用（已探测确认 `undefined`），它**未能**写入任何文件；其全部产出仅以文本形式返回

### 12.2 未删除任何文件

- 未执行任何 `rm` / `del` / `Remove-Item` / `fs.unlink` / `fs.rm` / `fs.rmdir` 命令
- 未执行真实视频清理（`video-cache:purge` 的**真实**主进程实现从未被调用；相关测试全部使用 stub —— `tests/video-cache-cleanup.test.js:1285-1310`）
- 未执行 `git clean` / `git checkout` / `git restore` / `git stash` / `git reset`（`git stash list` 确认为空，全程未运行 stash 命令）
- `git status --porcelain` 的 105 个条目在审计前后**完全一致**（均为审计开始前既有的工作区状态）

### 12.3 未改变数据库

- 未启动 Electron 实例（未执行 `npm start` / `electron .`），故未触碰生产 `userData`
- 未执行任何 SQL / SQLite 写操作
- 未运行 `ai-launch-master/scripts/verify-sqlite-basic.js`、`verify-store-ytrepair.js`、`verify-userdb-repair.js` 等脚本
- 未操作 Keytar / OAuth / 发布 API（未触碰 `oauth-ipc.js`、`douyin-ipc.js`、`secrets-ipc.js` 的任何 handler）

### 12.4 本轮唯一的文件写入

| 操作 | 路径 | 说明 |
|---|---|---|
| 新建 | `Reports/ROKIT-MANUAL-CLEANUP-001-audit.md` | 本报告文件（`Reports/` 目录本轮一并创建） |

除此之外**无任何文件创建、修改、移动、重命名或删除**。

### 12.5 命令执行记录（全部只读）

```
git rev-parse --abbrev-ref HEAD
git rev-parse HEAD
git status --porcelain=v1
git diff --cached --name-only
git diff --name-only
git stash list
Get-FileHash -Algorithm SHA256 <12 个生产文件>
npx jest tests/video-cache-cleanup.test.js
npx jest tests/final-video-mapping-lifecycle.test.js
npx jest tests/manual-recording-retain.test.js tests/work-video-reclaim.test.js tests/final-video-mapping-lifecycle.test.js tests/work-video-archive.test.js
Get-ChildItem -Force -Name
```

未执行任何安装、写盘测试、清理、Electron 启动或数据库操作。

---

## 13. 停止声明

本轮**第一阶段只读审计**已完成，报告与 SHA256 已提交。

**立即停止**：不自行开始第二阶段，不实施 M1–M5 任何修复，不继续扩展任务范围，等待 GPT 审核与用户批准。
