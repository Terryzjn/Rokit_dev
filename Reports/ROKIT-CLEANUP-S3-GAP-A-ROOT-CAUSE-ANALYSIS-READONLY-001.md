# ROKIT-CLEANUP-S3-GAP-A-ROOT-CAUSE-ANALYSIS-READONLY-001

**P1-1 缺口 A 专项根因分析与修复方案预检（严格只读）**

| 项 | 值 |
|---|---|
| 专项编号 | ROKIT-CLEANUP-S3-GAP-A-ROOT-CAUSE-ANALYSIS-READONLY-001 |
| 执行会话 | M3 父会话 |
| 执行日期 | 2026-09-12 |
| 平台 | win32 / Node v24.21.0 |
| 性质 | **只读分析**：未修改任何生产代码、测试代码、设计文档或既有报告 |
| 最终结论 | **ROOT CAUSE CONFIRMED** |

> 结论用语仅允许 `ROOT CAUSE CONFIRMED` / `ROOT CAUSE PARTIALLY CONFIRMED` / `INSUFFICIENT EVIDENCE` 三选一。

---

## 零、摘要（先读这一节）

| 维度 | 结论 |
|---|---|
| 根因 | **已证实**：`electron/store.js` 两处路径规范化函数对**存储侧**值不做 `trim()`，而对**入参侧**做 `trim()`，两侧口径不一致 |
| 复现 | **已用生产代码端到端复现**（真 `node:sqlite` + 真 `Store` 实例 + 真 `savePlanStages` + 真 `collectAssetReferences`） |
| 触发条件 | `plan_stages.copy[平台].videoPath` 落库值含首/尾空白（含 Tab / 换行） |
| 生产可达性 | **当前不可达**（写入侧全部由机器生成路径，详见 §4）⇒ 属**潜在缺陷 / 防御性缺口**，非现行生产故障 |
| 是否致错误零引用结论 | **是**。`assessFinalVideoCleanup` 会输出 `eligible=true` + `reason='不再是作品最新视频且无未完成计划引用'` |
| 当前是否致误删 | **否**。P0-3 闸门（`referenceSourcesComplete !== true`）当前恒拦住，因 `pubs` 未落列 + `active` 未接线 ⇒ `sourcesComplete` 恒为 `false` |
| 何时变为致命 | **P1-2（pubs.video_path 落列）+ P1-4（活动资产接线）完成后**。届时 `sourcesComplete` 可为 `true`，漏检将**静默**通过（已实测，见 §6.3） |
| 分类 | 任务书 §五 **E（路径匹配不一致导致引用漏检）**，兼带 **C（查询逻辑本身遗漏记录）** 特征 |
| 方向 | **偏保守**：漏检引用 ⇒ 多保留文件，**当前不会误删** |
| 契约盲区 | `sourcesComplete` 只表达「就绪 + 查询成功」，`unconfirmed` 只表达「无法确认」⇒ **「来源成功但结果不完整」当前无字段可表达** |
| 本轮动作 | **仅记录不修**（符合缺口 A/B 授权口径） |

**一句话**：缺口 A 的机制已被生产代码端到端证实，且在 P1-2 + P1-4 完成后会从「被闸门遮住的潜在问题」升级为「静默误判零引用」；因此**必须在 P1-2 之前修复**，但**不需要**改动冻结契约。

---

## 一、基线（实测，非沿用历史数字）

| 项 | 值 |
|---|---|
| Repo | `C:\workspace\rokit` |
| App root | `C:\workspace\rokit\ai-launch-master` |
| branch | `main` |
| HEAD | `36be47fffa854e97b964e760eb1a697ccad51094` |
| `git status --short` | **53** 行 |
| `git status --short -uall` | **248** 行 |
| staged 文件数 | **0** |
| 已跟踪修改 | **8** |
| 未跟踪文件 | **240** |

### 1.1 重点文件 SHA-256

| 文件 | SHA-256 | 行数 |
|---|---|---|
| `electron/store.js` | `0331E874226917D9FF11487824126C8D2311EF133A1F1C5163A7EA4153015D15` | 3,912 |
| `electron/main.js` | `7FC032E0B6E9BD09F9D7924693B220B369900711CF1F219538CC0F34BC12C894` | 6,612 |
| `tests/p11-collect-asset-references.test.js` | `21ABA72A...`（同上轮） | 440 |
| `tests/plan-video-lifecycle.test.js` | `B735A9BD0F64D98DD1DA08A1768AAA2D4C923CC4AE2578D3D678D65B0CBBA9EC` | 585 |
| `tests/p02-delete-side-fail-open.test.js` | `126C750B...`（同上轮） | 316 |

> 与上一轮（P1-1 复核 / P0-2 复核）基线**逐字一致**，本轮未改动任何文件。

---

## 二、缺口 A 的原始定义与本轮复核定位

### 2.1 原始定义（P1-1 预检阶段的既述）

`electron/store.js:3601-3604`（生产代码中的自述注释）：
~~~
//   ★ 已知遗留缺陷（本轮授权范围外，**仅记录不修**）：
~~~

### 2.2 本轮复核定位（精确到行）

| 位置 | 代码 | 是否 trim 存储侧 |
|---|---|---|
| `store.js:3606` | `const raw = String(videoPath == null ? '' : videoPath).trim();`（`collectAssetReferences` 入参侧） | **是** |
| `store.js:3607-3613` | `norm`：`path.resolve(String(p || ''))` + win32 小写 | **否** |
| `store.js:3500-3504` | `_collectPlanVideoReferences` 内的 `norm`：同上 | **否** |
| `store.js:3522` | `const vp = String(c.videoPath || '');`（**存储侧**读取） | **否** |
| `store.js:3757-3760` | `assessFinalVideoCleanup` 内 `raw`（**入参侧**） | **是** |
| `store.js:3758-3764` | `assessFinalVideoCleanup` 内 `norm` | **否** |

**核心不对称**：同一个 `norm` 同时用于比较「入参侧目标路径」和「存储侧记录值」。入参侧已 trim，存储侧未 trim ⇒ 两侧一旦存在空白差异，比较必然失败。

---

## 三、机制复现（隔离环境，工作区外）

### 3.1 实验环境与合规性

- 目录：`%TEMP%\gapA_20260912\`（**工作区之外**），文件 `probe.js` / `probe2.js` / `probe3.js` / `probe4.js` / `probe5.js`
- 退出码 0（五个 probe 全部成功）
- 未触碰生产数据库、Electron `userData`、Keytar、OAuth、真实用户数据
- 未执行任何 Git 写操作；未覆盖/删除/移动/重命名任何工作区文件

### 3.2 实验 1：`norm` vs `norm+trim` 对照（复刻 store.js 两处 `norm` 语义）

| 输入 | `norm` 匹配 | `trim` 匹配 |
|---|---|---|
| 无空格 | 是 | 是 |
| **首空格** | **否** | 是 |
| **尾空格** | **否** | 是 |
| **首尾空格** | **否** | 是 |
| **Tab 前缀** | **否** | 是 |
| **换行前缀** | **否** | 是 |
| 相对路径 vs 绝对路径 | **否** | **否** |
| 大小写差异 | 是 | 是 |
| `..` 归一 | 是 | 是 |
| 重复分隔符 | 是 | 是 |

> **相对路径问题独立于 trim**：相对路径在两种口径下都匹配失败（`path.resolve` 以 cwd 为基准）。这是一个**独立的、尚未被记录**的观察项，见 §12.3 的 O-4。

### 3.3 实验 2：`path.resolve` 是否会自行去除首尾空白（关键前置）

~~~
plain          "C:\...\gapA_ws_LHVLBo\a.mp4"           | exists: exists
~~~
~~~
leading space  "C:\workspace\rokit\  C:\...\a.mp4"  | exists: MISSING
~~~
~~~
trailing space "C:\...\gapA_ws_LHVLBo\a.mp4 "          | exists: MISSING
~~~
~~~
both           "C:\workspace\rokit\  C:\...\a.mp4  " | exists: MISSING
~~~
~~~
tab prefix     "C:\workspace\rokit\<TAB>C:\...\a.mp4" | exists: MISSING
~~~

**结论：Node 的 `path.resolve`（win32）不会去除首尾空白，也不会去除 Tab / 换行。**

首空格 ⇒ 退化为 **cwd 相对路径**（`C:\workspace\rokit\  C:\...`），因为 `  C:\...` 不是绝对路径，被当作相对路径拼到 cwd 之后。
尾空格 ⇒ 保留尾部空格，成为一个**指向不存在文件的路径**。

### 3.4 实验 3：端到端生产复现（真 `node:sqlite` + 真 `Store`）

实验脚本 `probe3.js` 屏蔽 `better-sqlite3`（与 `tests/helpers/plan-store.js` 同口径），走 Node 内置 `node:sqlite`（真 SQLite），加载**真实生产** `electron/store.js`。

**E2E-1 · `savePlanStages` 写入带首空格的 `copy.github.videoPath`**
~~~
savePlanStages ok = true
~~~
~~~
DB videoPath raw = "  C:\Users\...\final-target.mp4"
~~~
~~~
collectAssetReferences(target):
~~~
~~~
  references  = []
~~~
~~~
  unconfirmed = false | error = "" | sourcesComplete = false
~~~
~~~
  plan 漏检?  = true
~~~
~~~
  => norm(stored) = "c:\workspace\rokit\  c:\users\...\final-target.mp4"
~~~
~~~
  => norm(target) = "c:\users\...\final-target.mp4"
~~~

**E2E-2 · 尾空格**：`plan refs = []`，`unconfirmed = false`。

**E2E-3 · `assessFinalVideoCleanup` 受影响面**
~~~
eligible = true | reason = 不再是作品最新视频且无未完成计划引用
~~~
~~~
references = []
~~~
~~~
referenceSourcesComplete = false
~~~
~~~
ok = true
~~~

> ⇒ **错误的零引用结论已产生**：`eligible=true` 且 `reason` 明写「无未完成计划引用」，而实际上有一条 `pending` 的 GitHub 计划任务正引用该文件。

**E2E-4 · `setPlanStageVideoReference` 写入带空格值**
~~~
setPlanStageVideoReference ok = true
~~~
~~~
DB videoPath = "  C:\Users\...\final-target4.mp4"
~~~
~~~
plan refs = []
~~~
~~~
unconfirmed = false | sourcesComplete = false
~~~

**E2E-5 · 对照组（无空格）**
~~~
plan refs = [{"source":"plan","workId":"w1","stageId":"ps_5","platformId":"github","taskId":"pt_ps_5_github","status":"pending"}]
~~~
~~~
unconfirmed = false | sourcesComplete = false
~~~

⇒ **机制确认，且对照组证明这不是普遍性失效**：同样的代码路径在无空白时正常命中。

---

## 四、生产写入路径追踪（决定「数据库中是否真会出现带空白值」）

这是本轮最关键的一节：**若所有写入路径都不可能产生空白值，缺口 A 就只是理论假设；若有，则需要评估历史数据兼容性。**

### 4.1 `plan_stages.copy[平台].videoPath` 的全部写入点

| # | 写入点 | 是否 trim | 值的来源 | 能否带首尾空白 |
|---|---|---|---|---|
| W1 | `store.js:1781` `savePlanStages`：`copy: this._planParseJson(raw.copy, {}) || {}` ⇒ `:1856` `JSON.stringify(s.copy)` **整块原样落库** | **否** | Renderer `plan:save` 的 `stages[]` 载荷 | 见下 |
| W2 | `store.js:3975` `setPlanStageVideoReference`：`const vp = String(videoPath || '');` ⇒ `:3990` `plat.videoPath = vp` | **否** | Renderer `planSetStageVideoRef` | 见下 |

**W1 的值来源**（`index.html:15550`）：
~~~
var _fvPath=(state.__captionFinalVideo&&state.__captionFinalVideo.path)?String(state.__captionFinalVideo.path):'';
~~~
~~~
//   ^ 注意：String(...) 而非 String(...).trim()  => 此处不 trim
~~~
~~~
if(_rpOwnerId){
~~~
~~~
  var _rpFv='';
~~~
~~~
  try{
~~~
~~~
    var _rpc=(typeof _republishCtx!=='undefined')?_republishCtx():null;
~~~
~~~
    if(_rpc&&_rpc.videoPath) _rpFv=String(_rpc.videoPath);
~~~
~~~
  }catch(_e){}
~~~
~~~
  if(_rpFv) _fvPath=_rpFv;
~~~
~~~
}
~~~

`state.__captionFinalVideo.path` 的全部赋值点：

| 位置 | 来源 | 是否可能带空白 |
|---|---|---|
| `index.html:14544-14545` | `state.__captionFinalVideo = { path: r.path, ... }`，`r` 来自 `window.api.captionBurnFinal(payload)` | **否**（见 4.2） |
| `index.html:13987` | `state.__captionFinalVideo={path:out.path, ...}`，`out.path = String(r.path)`，`r` 来自主进程 `plan:get-final-video` | **否**（见 4.3） |
| `index.html:14225-14229` | `path:String(r.path)`，来自 `works:final-video-refs` | **否**（见 4.3） |
| `index.html:14326` | `path:out.path`，来自「作品最新成品视频」读回 | **否**（见 4.3） |

**W2 的值来源**（`index.html:13720` / `:13767`）：
~~~
var fv=String(videoPath||'').trim();   // * 有 trim
~~~
~~~
...
~~~
~~~
var _owner=owner, _videoPath=fv;          // -> planSetStageVideoRef(owner, stageId, platformId, fv)
~~~

⇒ **W2 路径的渲染层已 trim**，虽然 `store.js` 侧不 trim，但当前渲染层不会传入空白值。

### 4.2 合成产出路径（`caption-burn.js:291-294`）
~~~
const workDir = outputDir('final');
~~~
~~~
ensureDir(workDir);
~~~
~~~
const stamp = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
~~~
~~~
const outPath = path.join(workDir, 'final-' + stamp + '.mp4');
~~~

- `workDir` = `<userData>/temp/videos/final`（`paths.getDataPathUnder`，由固定目录名拼成）
- 文件名 = `final-<时间戳>-<随机串>.mp4` ⇒ **机器生成，字符集 `[0-9a-z-]`，不可能含空白**
- `path.join` 不会引入空白

### 4.3 映射来源（`settings_kv` / `finalVideo:<workId>`）

`main.js:2080-2100` `resolveFinalVideoFile`：
~~~
function resolveFinalVideoFile(filePath) {
~~~
~~~
  if (!filePath || typeof filePath !== 'string') { return { ok:false, error:'no-final-video', ... }; }
~~~
~~~
  const resolved = path.resolve(filePath);      // * 不 trim（但见下方）
~~~
~~~
  const allowedRoots = managedFinalVideoRoots();
~~~
~~~
  if (!allowedRoots.length) return { ok:false, error:'no-allowed-root' };
~~~
~~~
  if (!isInsideManagedFinalDir(resolved, allowedRoots)) { return { ok:false, error:'path-not-allowed', ... }; }
~~~
~~~
  if (path.extname(resolved).toLowerCase() !== '.mp4') { return { ok:false, error:'not-mp4', ... }; }
~~~
~~~
  if (!fs.existsSync(resolved)) { return { ok:false, error:'file-missing', ... }; }
~~~
~~~
  const st = fs.statSync(resolved);
~~~
~~~
  if (!st.isFile() || st.size <= 0) { return { ok:false, error:'file-empty', ... }; }
~~~
~~~
  return { ok: true, filePath: resolved, size: st.size };
~~~
~~~
}
~~~

**关键推论（已由实验 2 证实）**：由于 `path.resolve` 不去空白，`  C:\...\a.mp4` 会被解析成 `C:\workspace\rokit\  C:\...\a.mp4`，`fs.existsSync` 返回 false ⇒ `resolveFinalVideoFile` **拒绝**该路径 ⇒ 映射来源（`store.js:2163` `upsertSettingKv(FINAL_VIDEO_KEY_PREFIX + own.id, fin.filePath)`）**不可能写入带空白值**。

归档路径（`main.js:2463`）：`const fileName = path.basename(fin.filePath);` ⇒ 同样是已通过白名单校验的机器生成名。

### 4.4 `pubs` 来源（`pubs.video_path`）

- P1-1 阶段 `pubs` 表**无 `video_path` 列**（`store.js:219` / `:544` 建表语句均无该列；`CURRENT_VERSION = 12`）
- ⇒ `_pubsVideoPathAvailable()` 返回 false ⇒ 该来源判为「未接入」，**当前不产生任何漏检**
- P1-2 落列后，**写入侧是否 trim 需由 P1-2 任务书明确规定**（本轮不实施，仅记录）

### 4.5 `active` 来源（`opts.listInternalAssets`）

- `video-source.js:312` `_internalStore = new Map()`，`stashInternalAsset(asset)` 存 `asset.filePath`
- `video-source.js:345-360` `listInternalAssets()`：「失败即抛」红线（`ROKIT_LIST_INTERNAL_ASSETS_FAILED`），**不 catch 后返回空数组**
- `store.js:3693-3700`：`active` 来源的 `filePath` 读取为 `String(a.filePath || '')`（**不 trim**）
- 该来源当前**未接线**（`available.active` 初始为 false，需调用方注入 `opts.listInternalAssets`）
- `filePath` 来源为用户选择的外部文件路径或受管目录路径；P1-4 接线时是否 trim 需明确

### 4.6 生产可达性结论

| 来源 | 存储值能否含首尾空白 | 依据 |
|---|---|---|
| mapping | **否** | `resolveFinalVideoFile` 白名单校验 + `existsSync` 双重把关（§4.3） |
| plan | **当前否** | 渲染层 `_persistFinalVideoForWork` 的 `fv` 已 trim（W2）；`savePlanStages`（W1）的值来自机器生成的 `final-<stamp>.mp4`（§4.2） |
| pubs | **不适用** | 列不存在 |
| active | **未接线** | P1-4 未实施 |

> **⇒ 缺口 A 在当前生产代码中不可达（not currently reachable）。**
> 
> 但它是一个**真实的、非纯理论的缺陷**，因为：
> 1. `store.js` 的**持久化层不 trim**，任何未来新增的写入路径（或 IPC 直接调用方、或历史库中被外部工具改写的行）都可能引入空白值；
> 2. `plan:set-stage-video-ref` 是**公开 IPC**（`preload.js:144` 暴露给渲染层），`store.setPlanStageVideoReference` **不 trim**，只依赖渲染层自律 —— 这是一条**没有服务端校验的写入边界**；
> 3. `savePlanStages` 的 `copy` 是**整块 JSON 原样落库**，任何未来扩展 `copy` 结构的功能都会继承这一行为。

---

## 五、四类来源数据完整性逐类分析

### 5.1 来源 1 · mapping（作品最新成品映射）

| 维度 | 事实 |
|---|---|
| 数据结构 | `settings_kv(k TEXT PRIMARY KEY, v TEXT, updated_at TEXT)`（`store.js:3434`） |
| 查询语句 | `SELECT k, v FROM settings_kv WHERE k LIKE ?`，参数 `'finalVideo:%'`（`store.js:3476-3478`） |
| 是否只含部分记录 | 否。`LIKE 'finalVideo:%'` 覆盖全部映射键 |
| 分页限制 | 无（一次性全取） |
| 过滤/去重 | `if (!k || !v) return;` ⇒ **空值行被跳过**（`store.js:3625`） |
| 提前返回 | 无 |
| 格式异常 | `k`/`v` 经 `String(...)` 转换，非字符串不会抛错 |
| 字段缺失 | `v` 缺失 ⇒ 跳过该行（**不置 unconfirmed**） |
| 空路径 | `!v` ⇒ 跳过（**不置 unconfirmed**） |
| 别名路径 | `norm(v) !== target` ⇒ 不命中 |
| 历史格式 | 无版本化；键前缀固定 |
| 规范化不一致 | **有**（与 plan 源共用 `norm`，存储侧不 trim） |
| **完整性判据** | **不充分**：无「本次枚举覆盖了 N 条映射」的计数校验；`v` 为空的行被静默跳过，`sourcesComplete` 仍可为 true |

> ⚠ **观察 O-1（新增，非缺口 A）**：`store.js:3625` `if (!k || !v) return;` —— 若某映射行的值为空串，该行被跳过且**不置 `unconfirmed`**。这属于「查询成功但结果不完整」的一种，与缺口 A 同族。P1-2 落 `pubs.video_path` 时应统一处理（`pubs` 分支对空 `video_path` **有**置 `unconfirmed`，见 `store.js:3664-3667`）。

### 5.2 来源 2 · plan（计划阶段引用）—— **缺口 A 所在**

| 维度 | 事实 |
|---|---|
| 数据结构 | `plan_stages(copy TEXT, platforms TEXT)` + `plan_tasks` |
| 查询语句 | `listAllPlanStages()`（`SELECT * FROM plan_stages ORDER BY ...`，`store.js:1714`）+ `listPlanTasks('')`（`store.js:2116`） |
| 是否只含部分记录 | 否。全表扫描 |
| 分页限制 | 无 |
| 过滤/去重 | ① `platforms` 为空 ⇒ 整个阶段跳过（`store.js:3516`）；② `copy[pid]` 非对象 ⇒ 跳过；③ `vp` 为空 ⇒ 跳过（`store.js:3523`） |
| 提前返回 | 无 |
| 格式异常 | `copy` 解析失败 ⇒ `_planParseJson(raw.copy, {})` 返回 `{}` ⇒ **整块 copy 消失，阶段静默变为「无引用」** |
| 字段缺失 | 同上 |
| 空路径 | `!vp` ⇒ 跳过（**不置 unconfirmed**） |
| 别名路径 | `norm(vp) !== target` ⇒ 不命中 |
| 历史格式 | `copy` 是无 schema 的 JSON ⇒ 结构演进无版本标记 |
| 规范化不一致 | **有（缺口 A）** |
| **完整性判据** | **不充分**：① `platforms` 为空的阶段被跳过且不置 `unconfirmed`；② `copy` 解析失败被降级为 `{}` 且不置 `unconfirmed`；③ `vp` 为空被跳过且不置 `unconfirmed`；④ **缺口 A：存储值带空白 ⇒ 静默漏检** |

> ⚠ **观察 O-2（新增，非缺口 A）**：`copy` 解析失败 ⇒ `_planParseJson` 返回 `{}` ⇒ 该阶段的所有平台快照消失，`_collectPlanVideoReferences` 不置 `unconfirmed` ⇒ **静默漏检**。这与缺口 A 同族，属于「查询成功但结果不完整」。
> 
> ⚠ **观察 O-3（新增，非缺口 A）**：`platforms` 为空的阶段（`store.js:3516` `if (!platforms.length) return;`）被整体跳过。若历史数据中某阶段 `platforms` 为空但 `copy` 里仍有 `videoPath`，该引用会被静默漏检。

### 5.3 来源 3 · pubs（历史发布记录）

| 维度 | 事实 |
|---|---|
| 数据结构 | `pubs` 表，**P1-1 阶段无 `video_path` 列**（`store.js:219` / `:544`） |
| 查询语句 | `listPubs()`（全部行） |
| 可用性探测 | `_pubsVideoPathAvailable()`（`store.js:3555-3577`）：SQLite 先试 `SELECT video_path FROM pubs LIMIT 1`，失败再查 `PRAGMA table_info(pubs)`；JSON 兜底查是否存在带该键的行；**探测失败一律判为不可用**（fail-closed） |
| 当前行为 | `available.pubs = false` ⇒ 整个来源跳过，**不计错误、不置 `unconfirmed`**，仅使 `sourcesComplete=false` |
| 空路径处理 | P1-1 阶段不适用；`store.js:3663-3667` 已有「`video_path` 为空 ⇒ `unconfirmed = true`」的保守保护 |
| 格式异常 | `store.js:3662` `if (!row || typeof row !== 'object') { unconfirmed = true; continue; }` |
| 规范化不一致 | P1-1 阶段不适用；落列后同样受 `norm` 不 trim 影响 |
| **完整性判据** | 落列后为：行数完整性 OK、空值 OK（置 unconfirmed）、非对象 OK（置 unconfirmed）、**规范化 不通过** |

### 5.4 来源 4 · active（活动资产）

| 维度 | 事实 |
|---|---|
| 数据结构 | `video-source.js:312` `const _internalStore = new Map()`（**纯内存**，`assetId -> VideoAsset`） |
| 查询方式 | 由调用方注入 `opts.listInternalAssets`；生产实现是 `video-source.js:345` `listInternalAssets()` |
| 查询失败行为 | 「失败即抛」：`ROKIT_LIST_INTERNAL_ASSETS_FAILED`（`video-source.js:337-343` 明确禁止 catch 后返回空数组） |
| `store.js` 侧处理 | `store.js:3693-3712`：非数组 ⇒ `unconfirmed=true` + `error='active: 活动资产枚举结果不是数组'`；条目非对象 ⇒ `unconfirmed=true`；`filePath` 为空 ⇒ **静默跳过**；枚举抛错 ⇒ `unconfirmed=true` + `error='active: ' + msg` |
| 当前行为 | `available.active = false`（未注入枚举器）⇒ 跳过，不计错误、不置 `unconfirmed` |
| 规范化不一致 | `store.js:3698` `const fp = String(a.filePath || '')` **不 trim** |
| **完整性判据** | 枚举失败 OK、非数组 OK、条目异常 OK；**`filePath` 为空 ⇒ 静默跳过（不置 unconfirmed）不通过**；**规范化 不通过** |

### 5.5 「查询成功但看似完整」8 类情形逐条排查

| # | 情形 | 行号 | 触发条件 | 可能遗漏的引用类型 | 能否导致错误零引用 | P1-1 是否识别 | 风险 |
|---|---|---|---|---|---|---|---|
| 1 | **SQL 条件漏记录** | `store.js:3477` | `LIKE 'finalVideo:%'` 只覆盖 `finalVideo:` 前缀 | 非该前缀的映射 | 否（其它键本就不是映射） | 不适用 | 低 |
| 2 | **只查最新映射** | 不存在 | 不存在此问题：全前缀扫描 | 无 | 不适用 | 不适用 | 无 |
| 3 | **过滤空路径** | `store.js:3625` / `:3523` / `:3664` / `:3698` | 存储值为空串 | 未知该行是否引用目标 | **mapping/plan/active：能**；pubs：已置 unconfirmed | **不识别**（前三者静默跳过） | **中**（O-1） |
| 4 | **关联不一致** | `store.js:3524-3534` | 有快照但查不到任务行 | 计划引用 | **能**，但**已正确置 `unconfirmed=true`** | **识别** | 已处理 |
| 5 | **提前返回** | `store.js:3516` / `:3519-3521` | 阶段 platforms 为空 / 平台段缺失 | 计划引用 | **能** | **不识别** | **中**（O-3） |
| 6 | **规范化不一致** | `store.js:3500-3504` / `:3607-3613` | 存储值带首尾空白 | 计划引用 | **能** | **不识别** | **中高（缺口 A）** |
| 7 | **格式异常** | `store.js:1781` `_planParseJson(raw.copy, {})` | `copy` JSON 损坏 | 计划引用（整块消失） | **能** | **不识别** | **中**（O-2） |
| 8 | **历史格式** | `store.js:1780` `platforms` 解析、`copy` 无 schema | 历史阶段结构差异 | 视具体差异 | 可能 | 部分识别 | 低-中 |

> **第 6 类即为缺口 A。第 3 / 5 / 7 类是本轮新发现的同族问题（O-1 / O-3 / O-2），均未在既有报告中记录。**

---

## 六、安全影响评估（fail-closed 现状）

### 6.1 P0-3 闸门当前有效拦截

`video-temp-cleanup.js:204`：
~~~
if (gateEnabled && verdict.referenceSourcesComplete !== true) {
~~~
~~~
  skip(filePath, (verdict.reason ? String(verdict.reason) + '；' : '') + '引用来源不完整，保留');
~~~
~~~
  return false;
~~~
~~~
}
~~~

实验 4（`probe4.js`）实测：

| 场景 | removedCount | 文件仍存在 | 结论 |
|---|---|---|---|
| **GATE-1** 闸门开启（生产默认） | **0** | **true** | 缺口 A 的错误零引用结论**被闸门拦住**，文件保留（安全） |
| **GATE-2** `gateEnabled:false` | **1** | **false** | 闸门关闭时确实会删 ⇒ 缺口 A 在此配置下变为真实删除风险 |

GATE-1 的 `skippedDetails`：
~~~
[{"path":"...\final-gate1.mp4","reason":"不再是作品最新视频且无未完成计划引用；引用来源不完整，保留"}]
~~~

> 注意 reason 前半段仍是**错误表述**「无未完成计划引用」—— 闸门靠后半段「引用来源不完整，保留」兜住了，但**可观测性与日志会误导运维**。

### 6.2 生产调用未关闭闸门

`main.js:6336-6343` 的 `cleanupTempFinalVideos(store, { isManaged, protectPaths })` —— **未传 `gateEnabled:false`** ⇒ 闸门生效。`video-temp-cleanup.js:142` `const gateEnabled = opts.gateEnabled !== false;` ⇒ 默认开启。

### 6.3 致命窗口：P1-2 + P1-4 完成后（已实测）

实验 4 · GATE-4（人为补上 `pubs.video_path` 列 + 注入 `listInternalAssets`，模拟 P1-2/P1-4 完成）：
~~~
references = []
~~~
~~~
unconfirmed = false | error = "" | sourcesComplete = true
~~~
~~~
=> 全部来源就绪时，缺口 A 导致 sourcesComplete 仍为 true（静默漏检，无任何信号）
~~~
~~~
assess: eligible= true referenceSourcesComplete= true reason= 不再是作品最新视频且无未完成计划引用
~~~

**这是本轮最重要的结论**：

| 阶段 | `sourcesComplete` | 缺口 A 后果 | 是否误删 |
|---|---|---|---|
| 当前（P1-1） | **恒 false**（pubs 未落列 + active 未接线） | 漏检发生，但被闸门拦住 | **否** |
| P1-2 + P1-4 完成后 | **可能 true** | 漏检 + `sourcesComplete=true` ⇒ **静默通过** | **是** |

> ⇒ **缺口 A 必须在 P1-2 之前修复**，否则 P1-2 的「落列即自动生效」设计（`store.js:3554` 注释明写「P1-2 落列后本方法自动返回 true，**无需再改 store.js**」）会在无人察觉的情况下把缺陷升级为误删风险。

### 6.4 方向性结论

缺口 A 的方向是**偏保守**（漏检引用 ⇒ 多保留文件 ⇒ 不会误删），这与 P0-2 修复的 fail-open（误删方向）**性质相反**。

**唯一的 fail-open 路径**是 §6.3 的「静默通过」：一旦 `sourcesComplete=true`，漏检就不再有任何保护。这是缺口 A 真正的风险所在。

---

## 七、路径规范化全链路评估

### 7.1 全链路对照表

| 环节 | 位置 | 入参侧 | 存储侧 | 是否一致 |
|---|---|---|---|---|
| `collectAssetReferences` | `store.js:3605` | **trim**（`:3606`） | **不 trim**（`:3607` norm） | **不一致** |
| `_collectPlanVideoReferences` | `store.js:3496` | target 来自上层（已 trim） | **不 trim**（`:3522`） | **不一致** |
| `assessFinalVideoCleanup` | `store.js:3757` | **trim**（`:3757`） | **不 trim**（`:3758` norm） | **不一致** |
| `resolveFinalVideoFile`（主进程） | `main.js:2084` | **不 trim** | 不适用（但 `existsSync` 兜住） | 自洽 |
| `_safeUnlinkManagedArchive` | `main.js:2723` | **trim** | 不适用 | 与删除语义对齐 |
| 计划执行器读取 | `plan-github-executor.js:389` | **trim** | 不适用 | 与枚举侧**不一致** |
| 计划执行器读取 | `plan-youtube-executor.js:231` | **trim** | 不适用 | 与枚举侧**不一致** |
| `plan-ipc.js:284` 读取 | `plan-ipc.js:284` | 不 trim，但下游走 `checkFinalVideoPath` 白名单校验 | 不适用 | 自洽 |

> 执行器侧（`plan-github-executor.js:389` / `plan-youtube-executor.js:231`）**有 trim**，与枚举侧**没有 trim** —— 同一个存储值在「执行」和「枚举」两条路径上的解释不一致。这是一个独立的不一致点（见 §12.3 的 O-5）。

### 7.2 「文件名本身含首尾空格」的兼容性评估（**关键：禁止仅凭 trim 看起来合理就建议全局 trim**）

实验 5（`probe5.js`）实测：

| 场景 | `norm` | `norm+trim` | `norm === normTrim` | 兼容性影响 |
|---|---|---|---|---|
| 文件名**中间**有空格（`final-abc .mp4`） | `...\final-abc .mp4` | 同左 | **true** | **无影响** |
| 文件名**以空格结尾**（`final-xyz .mp4 `） | `...\final-xyz .mp4 ` | `...\final-xyz .mp4` | **false** | **有影响**：trim 后路径**不再指向真实文件**（实测 `existsSync(normTrim) = false`，`existsSync(norm) = true`） |
| 目录名以空格结尾 | 两者均指向真实文件 | 同左 | **true** | **无影响**（空格在路径内部，trim 不改变末段） |

**「以空格结尾的文件名」是否可能进入本项目的清理范围？**

`video-temp-cleanup.js:55`：
~~~
const FINAL_VIDEO_PATTERN = /^final-[\w-]+\.mp4$/i;
~~~

实测各候选名是否匹配该规则：

| 文件名 | 匹配 `FINAL_VIDEO_PATTERN` |
|---|---|
| `final-abc.mp4` | **true** |
| `final-abc .mp4` | **false** |
| `final-abc .mp4 ` | **false** |
| `final- abc.mp4` | **false** |

⇒ **结论：受管成品目录的文件名规则 `^final-[\w-]+\.mp4$` 排除了任何含空白的文件名**，因此「文件名以空格结尾的文件」**永远不是自动清理候选**。

其它两类目录同样受白名单约束：
- `main.js:2085-2089` `managedFinalVideoRoots()`：根目录由 `paths.getDataPathUnder(ud, RELATIVE_DIRS.tempFinalVideos / workVideos)` 拼成 ⇒ 固定目录名，无空白；
- `main.js:2583` 删除侧只回收 `<userData>/work-videos/` 内的普通文件，而该目录下的文件名来自 `path.basename(fin.filePath)`（机器生成的 `final-<stamp>.mp4` 或归档重名 `-1`/`-2` 后缀）⇒ 无空白。

### 7.3 历史数据库路径兼容性评估

| 数据 | 现有值是否可能带空白 | trim 后是否改变身份 | 兼容性风险 |
|---|---|---|---|
| `settings_kv` / `finalVideo:*` | **否**（§4.3 白名单 + existsSync 双重把关） | 否 | **无风险** |
| `plan_stages.copy[平台].videoPath` | 当前写入路径均不产生空白，但**持久化层无约束**（历史库或未来写入可能含） | 会改变身份（§7.2 场景 2） | **需谨慎**：trim 后旧值会「变成」另一个不存在的路径 |
| `pubs.video_path` | 列不存在 | 不适用 | 不适用 |
| 活动资产 `filePath` | 未接线 | 同上 | **需谨慎** |

**关键判断**：对**已存在的历史数据**做 trim，会把「带空白的旧值」重写成「指向不存在文件的新值」。但由于：
1. 受管成品目录的文件名规则排除了含空白文件名；
2. `plan_stages.copy.videoPath` 的写入源全部是机器生成路径；

⇒ **历史上不存在「合法但带空白」的成品视频路径**。trim 不会破坏任何真实存在的文件的引用关系；它只会让「本就不该存在的空白变体」被正确识别（或被正确地判为不匹配）。

### 7.4 相对路径问题（独立于 trim，观察 O-4）

实验 1 显示：**相对路径 vs 绝对路径**在 `norm` 与 `trim` 两种口径下**都匹配失败**。

- `path.resolve('C:\x\a.mp4')` → 绝对路径（win32 盘符）
- `path.resolve('relative/a.mp4')` → `C:\workspace\rokit\relative\a.mp4`（以 cwd 为基准）

⇒ 若历史库中存有相对路径的 `videoPath`，枚举侧会把它解析成 cwd 相对路径，与目标的绝对路径不匹配 ⇒ 同样漏检。

> 本项目**所有**成品视频路径都来自 `caption-burn.js` 的 `path.join(workDir, ...)`（绝对）或 `resolveFinalVideoFile` 的 `path.resolve`（绝对）⇒ 当前不可达。**但这是与缺口 A 独立的第二个潜在缺陷**，本轮仅记录，不并入缺口 A 的修复范围。

---

## 八、契约表达能力评估

### 8.1 任务书 §五 A~F 分类

| 类别 | 名称 | 缺口 A 归属 | 说明 |
|---|---|---|---|
| A | 查询未覆盖全部引用来源 | **不属于** | 四类来源均已枚举 |
| B | 来源未就绪被当作已就绪 | **不属于** | `available.*` 与 `unconfirmed` 分离，语义正确 |
| C | 查询逻辑本身遗漏记录 | **兼带** | `copy` 解析失败 / `platforms` 为空 / `videoPath` 为空 三处静默跳过 |
| D | 查询抛错被吞掉 | **不属于** | 异常路径全部 fail-closed（`store.js:3545` / `:3662` / `:3691`） |
| **E** | **路径匹配不一致导致引用漏检** | **主分类** | 存储侧不 trim，入参侧 trim |
| F | 外部状态竞态 | **不属于** | 不适用 |

### 8.2 六问逐条回答

**问 1：`sourcesComplete` 是否可能在 C/D/E 下被误判为 `true`？**

| 缺陷类 | `sourcesComplete` 是否误为 true | 说明 |
|---|---|---|
| D（抛错被吞） | **否** | 异常路径已置 `unconfirmed=true` 并写入 `error` |
| E（缺口 A，规范化不一致） | **是** | 实测 GATE-4：`sourcesComplete=true` + `references=[]`，**漏检完全静默** |
| C（遗漏记录：空值/格式异常/platforms 空） | **是** | O-1 / O-2 / O-3 三处静默跳过均不置 `unconfirmed` |

⇒ **`sourcesComplete` 对 E 与 C 完全没有防护能力。**

**问 2：`unconfirmed` 能否表达「来源成功但结果不完整」？**

**不能。** `unconfirmed` 的语义是「引用关系**无法确认**」——即「不知道有没有引用」。而缺口 A 的情形是「**知道**有引用，但**没查出来**」。语义相反，无法复用。

**问 3：仅加异常捕获是否够？**

**完全不够。** 缺口 A 的路径**不抛错**（实测 `error=""`、`unconfirmed=false`），异常捕获永远不会触发。

**问 4：是否需要来源级判据？**

**需要（可选加强）。** 若只为修缺口 A，则**不需要**新增字段 —— 修 `norm` 即可。但若要覆盖 O-1/O-2/O-3（以及未来的同类问题），则需要「本次枚举是否覆盖了全部候选记录」的来源级判据（例如「跳过的行数 > 0 ⇒ 该来源不完整」）。

**问 5：是否需要区分「可用」与「完整」？**

**当前已区分且正确**：`available.*`（可用性）、`unconfirmed`（无法确认）、`sourcesComplete`（就绪 + 成功 + 无未确认）。

**但缺失第三层：「已查询成功且结果可信」**。缺口 A 属于「查询成功、结果不可信」，现有三层都表达不了。

**问 6：P2-1 复用时如何不误放行？**

P2-1（INV-3 收敛）会把删除侧统一到 `collectAssetReferences`。届时若缺口 A 未修：

| 阶段 | `collectAssetReferences` 的表现 | 误删风险 |
|---|---|---|
| P2-1 实施前 | P0-2 的 `_collectVideoMappingOwners` 只查 mapping 一种来源 ⇒ **天然看不到缺口 A**（它根本不查 plan） | 低 |
| P2-1 实施后 | 删除侧开始依赖 `sourcesComplete` ⇒ **缺口 A 进入删除路径** | **高** |

⇒ **P2-1 之前必须修缺口 A**，否则 P2-1 会把一个「被闸门遮住」的缺陷提升为「删除侧直接依赖」的缺陷。

### 8.3 契约变更评估

| 方案 | 是否变更冻结契约 | 授权状态 |
|---|---|---|
| 修 `norm`（trim 存储侧） | **否** —— 返回结构、字段名、字段语义全部不变 | **不需裁定** |
| 新增「结果可信」标志 | **是** —— 变更四元组契约 | **需要 GPT 根会话另行裁定** |

**本报告的推荐是「修 `norm`」方向 ⇒ 不触碰冻结契约 ⇒ 不需要额外裁定。**

---

## 九、修复方案

### 9.1 方案 A（最小修复）—— **推荐**

**思路**：让**存储侧**与**入参侧**使用同一套规范化口径。对「参与路径比较的存储侧值」先 `trim()` 再 `resolve()`。

**最小改动点**（3 处，同一文件的 3 个函数）：

| # | 位置 | 现状 | 建议 |
|---|---|---|---|
| A-1 | `store.js:3500-3504`（`_collectPlanVideoReferences` 的 `norm`） | `path.resolve(String(p || ''))` | `path.resolve(String(p || '').trim())` |
| A-2 | `store.js:3607-3613`（`collectAssetReferences` 的 `norm`） | 同上 | 同上 |
| A-3 | `store.js:3758-3764`（`assessFinalVideoCleanup` 的 `norm`） | 同上 | 同上 |

**为什么这是最小且正确的**：

1. `norm` 是**唯一**的路径比较入口 —— 三处都改可保证「入参侧」与「存储侧」口径完全一致；
2. **不改变** `collectAssetReferences` 的返回结构、字段名、字段语义 ⇒ **不触碰冻结契约** ⇒ 不需要 GPT 裁定；
3. **不改变**任何写入路径 ⇒ **不改历史数据**，不需要数据迁移；
4. 方向安全：trim 只会让「本来该命中的引用」命中（**增加**保护），不会让「不该命中的引用」误命中（`  C:\x` trim 后仍不等于其它任何真实路径）；
5. 兼容 §7.2 的文件名空格场景：受管成品目录规则 `^final-[\w-]+\.mp4$` 已排除含空白文件名 ⇒ trim 不改变任何真实文件的身份。

**必须同步更新的既有测试**（**这是方案 A 的必要组成部分**）：

`tests/p11-collect-asset-references.test.js:449-455`：
~~~
seedStage(store, 'w1', 'ps_a', '  ' + SHARED + '  ');
~~~
~~~
// ★ 现状（缺陷）：存储值未 trim ⇒ 规范化后退化为 cwd 相对路径 ⇒ 该引用未被发现
~~~
~~~
expect(res.references.filter(function (r) { return r.source === 'plan'; })).toEqual([]);
~~~
~~~
expect(res.unconfirmed).toBe(false);
~~~

该用例是**「已知缺陷现状钉住」测试**（非行为契约）。修复后必须**翻转断言**为「引用被正确发现」，否则测试会红。

**方案 A 的已知残留**（须在实施报告中如实声明）：

| 残留 | 说明 | 是否阻断 |
|---|---|---|
| O-1（mapping 空值行静默跳过） | 方案 A 不覆盖 | 否（当前不产生错误零引用，因 `sourcesComplete` 恒 false） |
| O-2（`copy` 解析失败 ⇒ 整块消失） | 方案 A 不覆盖 | 否 |
| O-3（`platforms` 为空的阶段被跳过） | 方案 A 不覆盖 | 否 |
| O-4（相对路径） | 方案 A 不覆盖（独立缺陷） | 否 |

### 9.2 方案 B（更稳健）

**思路**：在方案 A 之上，再引入「**本次枚举是否覆盖了全部候选记录**」的来源级完整性判据，把 O-1/O-2/O-3 一并纳入 fail-closed。

**要素**：

1. 方案 A 的三处 `norm` 修复；
2. 在每个来源内统计「因空值 / 格式异常 / 结构缺失被跳过」的记录数；
3. 若任一来源有跳过 ⇒ 该来源置 `unconfirmed = true`（或置 `error`）；
4. 与之配套，需要**扩展返回契约**（例如新增 `skipped` 计数或 `trusted` 标志）。

**方案 B 的代价与风险**：

| 维度 | 评估 |
|---|---|
| 契约变更 | **是** —— 变更已冻结的四元组契约 ⇒ **需要 GPT 根会话另行裁定** |
| 行为影响面 | 大。`unconfirmed` 的触发条件放宽 ⇒ `sourcesComplete` 更难为 true ⇒ 自动清理会更晚解锁（更保守，但可能长期不解锁） |
| 数据影响 | 需评估历史库中「确实有空 `video_path` / 空 `platforms` 的历史行」的数量，否则可能导致 `sourcesComplete` 永不为 true |
| 实施复杂度 | 高（三来源 × 计数 + 契约 + 全量回归） |

**本轮不推荐实施方案 B**：它需要契约裁定，且会把 P1-2/P1-4 的解锁时间进一步推后。

### 9.3 推荐

**推荐方案 A**，理由如下（六项依据）：

| # | 依据 |
|---|---|
| 1 | **不触碰冻结契约** —— 返回结构、字段名、字段语义全部不变 ⇒ 无需 GPT 另行裁定 |
| 2 | **最小改动** —— 3 行代码 + 1 个测试断言翻转 |
| 3 | **fail-closed 方向正确** —— 只增加引用命中（多保护），绝不减少（不误删） |
| 4 | **无数据迁移** —— 不改写入路径、不改历史数据 |
| 5 | **有明确验收标准** —— 现有 23 条 P1-1 测试 + 233 条既有回归可作为基线；新增 12 条定向用例 |
| 6 | **时序正确** —— 必须在 P1-2 之前完成（§6.3），方案 A 实施成本低，可接受 |

**推荐方案 A + 记录 O-1/O-2/O-3/O-4/O-5 为后续独立任务**（不在本轮修）。

### 9.4 预计文件级修改范围（**仅建议，本轮不实施**）

| 文件 | 修改 | 预估行数 |
|---|---|---|
| `electron/store.js` | 3 处 `norm` 加 `.trim()` | 3 行（+ 3 处注释） |
| `tests/p11-collect-asset-references.test.js` | 翻转 G2 缺陷钉住用例的断言 + 新增定向用例 | 约 +90 / 约 -8 |
| `electron/store.js` 注释区（`:3601-3604`） | 缺口 A 的「已知遗留缺陷」注释改为「已修复」并注明修复方式 | 约 4 行 |

**明确不涉及**：`electron/main.js`、任何写入路径、`collectAssetReferences` 返回结构、P0-2 删除侧、P0-3 闸门、任何清理调用方。

---

## 十、修复测试方案（12 项）

所有用例必须使用**真实生产实现**（真 `Store` 实例 + 真 `node:sqlite`），异常注入一律**覆写真实方法**而非手写 mock。

| # | 用例 | 输入 | 预期 `references` | 预期 `unconfirmed` | 预期 `error` | 预期 `sourcesComplete` | 是否必须保留文件 | 真函数 / mock |
|---|---|---|---|---|---|---|---|---|
| T1 | plan 源：存储值带**首空格** | `copy.github.videoPath = '  ' + T` | **命中 1 条** `{source:'plan', platformId:'github'}` | false | `''` | false（P1-1 阶段） | **是** | 真 `savePlanStages` + 真 `collectAssetReferences` |
| T2 | plan 源：存储值带**尾空格** | `copy.github.videoPath = T + '  '` | **命中 1 条** | false | `''` | false | **是** | 同上 |
| T3 | plan 源：存储值带**首尾空格** | `'  ' + T + '  '` | **命中 1 条** | false | `''` | false | **是** | 同上 |
| T4 | plan 源：存储值带 **Tab 前缀** | `'\t' + T` | **命中 1 条** | false | `''` | false | **是** | 同上 |
| T5 | plan 源：存储值带**换行前缀** | `'\n' + T` | **命中 1 条** | false | `''` | false | **是** | 同上 |
| T6 | mapping 源：存储值带**首空格** | `upsertSettingKv('finalVideo:w1', '  ' + T)` | **命中 1 条** `{source:'mapping'}` | false | `''` | false | **是** | 真 `upsertSettingKv` + 真 `collectAssetReferences` |
| T7 | `setPlanStageVideoReference` 写入带空格值后**必须可被枚举到** | `setPlanStageVideoReference(w1, ps, 'github', '  ' + T)` | **命中 1 条** | false | `''` | false | **是** | 真 `setPlanStageVideoReference` |
| T8 | `assessFinalVideoCleanup` **不得**给出错误零引用 | 同 T1 的库 | `references` 含 plan 条目 | 不适用 | 不适用 | `referenceSourcesComplete=false` | **是**（`eligible` 不得为 true） | 真 `assessFinalVideoCleanup` |
| T9 | **自动侧**：闸门开启时文件**必须保留** | 同 T1 + `cleanupTempFinalVideos` | 不适用 | 不适用 | 不适用 | 不适用 | **是**（`fs.existsSync(f) === true`） | 真 `cleanupTempFinalVideos` |
| T10 | **手动侧/删除侧**：带空格的计划引用 ⇒ 文件**必须保留** | 同 T1 + 删除侧判定 | 不适用 | 不适用 | 不适用 | 不适用 | **是** | 真删除侧函数 |
| T11 | **对照组**：无空白的正常路径**行为不变** | `copy.github.videoPath = T` | **命中 1 条** | false | `''` | false | 是 | 真实现 |
| T12 | **回归**：既有关键语义**不被破坏** | ① 空路径守卫（缺口 B 现状）② 大小写变体 ③ 双分隔符 ④ 任务行缺失 ⇒ `unconfirmed=true` | 按既有断言 | 按既有断言 | 按既有断言 | 按既有断言 | 按既有断言 | 真实现 |

**T12 说明**：缺口 B（`path.resolve('') === cwd`）**本轮不修**，T12 只断言其**现状不变**，防止方案 A 意外改变它。

**红灯预期**：实施前 T1–T10 应失败（引用未被发现），T11/T12 应通过。

---

## 十一、下游影响与实施边界

### 11.1 P1-2 / P2-1 暂不开始

本轮**未实施**任何修复。P1-2（`pubs.video_path` 落列）与 P2-1（INV-3 收敛）**均不在本轮范围**。

### 11.2 对 P1-2 的硬性前置要求（**需 GPT 根会话裁定**）

| # | 事项 | 说明 |
|---|---|---|
| D-1 | **缺口 A 必须在 P1-2 之前修复** | 否则 P1-2 的「落列即自动生效」会使 `sourcesComplete` 可为 true，缺口 A 静默通过（§6.3） |
| D-2 | P1-2 的 `pubs.video_path` **写入侧是否 trim** 必须明确规定 | 与 plan 源保持同一口径，否则制造新的存储侧不一致 |
| D-3 | P1-4 的活动资产 `filePath` 读取侧是否 trim 必须明确规定 | 同上 |

### 11.3 对 P2-1 的硬性前置要求（**需 GPT 根会话裁定**）

| # | 事项 | 说明 |
|---|---|---|
| D-4 | **P2-1 不得在缺口 A 未解决前把当前 `collectAssetReferences` 当作删除侧完整安全依据** | §8.2 问 6：P2-1 后删除侧直接依赖 `sourcesComplete`，缺口 A 进入删除路径 |
| D-5 | P2-1 复用时，`unconfirmed` / `sourcesComplete` 的语义**不得**被弱化 | 两组独立变量必须保持分离 |

### 11.4 P0-2 / P0-3 成果保留

| 阶段 | 状态 | 本轮结论 |
|---|---|---|
| P0-2（删除侧 fail-closed） | 已验收 | **完全保留**，不受缺口 A 影响（`_collectVideoMappingOwners` 只查 mapping 源，不查 plan） |
| P0-3（自动清理闸门） | 已验收 | **完全保留**。P0-3 闸门是缺口 A 当前唯一的实际防线 |
| P1-1（统一枚举入口） | 已验收 | 保留；缺口 A 是其**已知遗留缺陷**，修复不改变其契约 |

### 11.5 本轮安全边界遵守情况

| 边界 | 遵守 |
|---|---|
| 未修改任何生产代码 / 测试代码 / 设计文档 / 既有报告 | 是 |
| 未修改 `norm` 或其他路径规范化逻辑 | 是（仅**分析**其行为，未改） |
| 未修改 `collectAssetReferences` 返回结构或字段语义 | 是 |
| 未修改 P0-2 删除侧 / P0-3 闸门 / 任何清理调用方 | 是 |
| 未开始 P1-2 / P2-1；未修复缺口 B | 是 |
| 未执行真实作品删除 / 视频删除 / 转移 / 自动清理 | 是（所有实验均在 `%TEMP%` 临时目录中） |
| 未访问生产数据库 / Electron `userData` / Keytar / OAuth / 真实用户数据 | 是 |
| 未执行 Git 写操作（`checkout`/`restore`/`reset`/`clean`/`stash`/`add`/`commit`） | 是（仅 `rev-parse` / `status` / `diff` / `ls-files`） |
| 未覆盖 / 删除 / 移动 / 重命名任何现有工作区文件 | 是 |
| 需要改代码才能验证的假设 → 停止实验、记录验证方法 | 是（全部假设均用 `%TEMP%` 隔离脚本或只读手段验证） |
| 未使用浏览器文件系统 API 或系统文件选择器绕行 | 是 |

---

## 十二、发现汇总（按证据强度分层）

### 12.1 已由代码 / 测试 / 实验证实的事实

| # | 事实 | 证据 |
|---|---|---|
| F-1 | `store.js` 三处 `norm` 对存储侧值不 trim，对入参侧 trim | `store.js:3500` / `:3607` / `:3758` vs `:3606` / `:3757`；实测 E2E-1 |
| F-2 | `path.resolve`（win32）不去除首/尾空白、Tab、换行 | 实验 2（`probe2.js`） |
| F-3 | 存储值带首空格 ⇒ 规范化为 cwd 相对路径 ⇒ 引用漏检 | E2E-1，`norm(stored)` = `c:\workspace\rokit\  c:\...` |
| F-4 | 漏检时 `unconfirmed=false`、`error=""`（**查询「成功」**） | E2E-1 / E2E-2 |
| F-5 | `assessFinalVideoCleanup` 给出 `eligible=true` + 错误 reason | E2E-3 |
| F-6 | P0-3 闸门当前拦住 ⇒ 当前不会误删 | 实验 4 GATE-1 |
| F-7 | P1-2+P1-4 就绪后 `sourcesComplete` 可为 true ⇒ 漏检静默通过 | 实验 4 GATE-4 |
| F-8 | `savePlanStages` 整块 JSON 原样落库（不 trim） | `store.js:1781` + `:1856` |
| F-9 | `setPlanStageVideoReference` 不 trim（仅渲染层自律） | `store.js:3975` / `:3990`；`index.html:13720` |
| F-10 | 映射来源不可能写入带空白值 | `main.js:2084` + `existsSync`；§4.3 |
| F-11 | `copy.github.videoPath` 当前写入源为机器生成路径 | `caption-burn.js:294` |
| F-12 | 受管成品文件名规则排除一切含空白文件名 | `video-temp-cleanup.js:55`；实验 5 |
| F-13 | 「文件名以空格结尾」的文件被 trim 会改变身份 | 实验 5 场景 2 |
| F-14 | 已有测试钉住了缺口 A 的缺陷现状 | `tests/p11-collect-asset-references.test.js:449-455` |

### 12.2 复核报告提出、但本轮仍未验证的假设

| # | 假设 | 状态 |
|---|---|---|
| H-1 | 生产数据库中可能已存在带空白的 `copy.videoPath` 历史行 | **未验证** —— 禁止访问生产 DB。本报告只给出**检测方法**（见 §13 R-1），不宣称存在 |
| H-2 | 未来 P1-2 / P1-4 的写入侧是否 trim | **未验证** —— 任务尚未实施，见 §11.2 D-2 / D-3 |
| H-3 | `_normVideoPath`（`main.js:2591`）是否与 store 侧口径一致 | **部分核实** —— 删除侧只查 mapping 源，**当前不影响缺口 A**；待 P2-1 收敛时须一并对齐 |

### 12.3 本轮新增发现（既有两轮复核均未记录）

| # | 发现 | 位置 | 风险 | 建议阶段 |
|---|---|---|---|---|
| **O-1** | mapping 源 `v` 为空的行被静默跳过，**不置 `unconfirmed`** | `store.js:3625` | 中 | 与 P1-2 同批处理（统一空值策略） |
| **O-2** | `copy` JSON 解析失败 ⇒ `_planParseJson` 降级为 `{}` ⇒ 整块快照消失，**不置 `unconfirmed`** | `store.js:1781` | 中 | 独立任务 |
| **O-3** | `platforms` 为空的阶段被整体跳过，**不置 `unconfirmed`** | `store.js:3516` | 中 | 独立任务 |
| **O-4** | 相对路径与绝对路径不匹配（**独立于 trim**），历史相对路径会被漏检 | `store.js:3500` / `:3607` | 低（当前不可达） | 独立任务 |
| **O-5** | 执行器侧（`plan-github-executor.js:389` / `plan-youtube-executor.js:231`）**有 trim**，与枚举侧不一致 | 两个 executor | 低 | 随方案 A 一并对齐（或明确记录差异） |

---

## 十三、未解决问题与需 GPT 根会话裁定事项

### 13.1 未解决问题

| # | 问题 | 现有验证方法 |
|---|---|---|
| R-1 | 生产库中是否**已存在**带空白的 `plan_stages.copy` 值 | 只读 SQL：`SELECT id, work_id, copy FROM plan_stages WHERE copy LIKE ' %' OR copy LIKE '% ' OR copy LIKE '%' || char(9) || '%';`（**本轮未执行**，禁止访问生产 DB） |
| R-2 | `copy` 字段在历史库中有无解析失败行 | 只读 SQL 扫描 `copy` 是否为合法 JSON；或用只读脚本逐行 `JSON.parse` 并统计异常数 |
| R-3 | `platforms` 为空的阶段行数 | 只读 SQL：`SELECT COUNT(*) FROM plan_stages WHERE platforms IS NULL OR platforms IN ('','[]');` |
| R-4 | `pubs.video_path` 落列后的历史行填充来源 | P1-2 任务书须明确：是**回填**历史发布记录，还是只对**新发布**记录 |

### 13.2 需 GPT 根会话裁定的事项

| # | 事项 | 为什么需要裁定 | 建议 |
|---|---|---|---|
| C-1 | 是否授权实施**方案 A**（3 处 `norm` 加 `.trim()` + 翻转 1 个缺陷钉住测试 + 新增 12 条用例） | 属生产代码变更，超出本轮只读授权 | **建议授权**（不触碰冻结契约，成本低） |
| C-2 | 方案 A 的实施**时序**：是否强制排在 P1-2 之前 | §6.3 显示 P1-2 会把缺口 A 升级为静默误删 | **建议强制前置** |
| C-3 | O-1 / O-2 / O-3 是否纳入方案 B（契约变更）或作为独立任务 | 涉及返回契约扩展 ⇒ 需裁定 | **建议独立任务**，不与方案 A 混做 |
| C-4 | P1-2 的 `pubs.video_path` **写入侧口径** | 若不统一口径，会制造新的存储侧不一致 | **建议写入侧 trim**（与读取侧同口径） |
| C-5 | P2-1 是否必须在缺口 A 修复之后 | §8.2 问 6 | **建议强制前置** |
| C-6 | 若生产库扫描（R-1）发现历史带空白行，是否需要一次性数据清洗 | 数据写操作，超出只读授权 | **建议先只读统计再定**；倾向**不清洗**，靠方案 A 在读取侧兼容 |

---

## 十四、测试执行记录（本轮）

~~~
命令（工作区 ai-launch-master）：
~~~
~~~
  npx vitest run tests/p11-collect-asset-references.test.js
~~~
~~~

~~~
~~~
结果：
~~~
~~~
  RUN v2.1.9  C:/workspace/rokit/ai-launch-master
~~~
~~~
  ✓ tests/p11-collect-asset-references.test.js (23 tests) 3012ms
~~~
~~~
  Test Files  1 passed (1)
~~~
~~~
       Tests  23 passed (23)
~~~
~~~
  退出码 0
~~~

**隔离实验（工作区之外，`%TEMP%\gapA_20260912\`，全部退出码 0）**：

| 文件 | 用途 | 结果 |
|---|---|---|
| `probe.js` | `norm` vs `norm+trim` 对照矩阵 | 10 组输入，结论符合预期 |
| `probe2.js` | `path.resolve` 空白语义 + 相对路径 | 确认不去空白 |
| `probe3.js` | **端到端生产复现**（真 `node:sqlite` + 真 `Store`） | E2E-1 ~ E2E-5 全部符合预期 |
| `probe4.js` | P0-3 闸门 + P1-2/P1-4 就绪后致命性 | GATE-1 ~ GATE-4 全部符合预期 |
| `probe5.js` | 文件名含空格的兼容性评估 | 4 个场景全部符合预期 |

**未执行**：任何会修改生产数据或工作区的测试；任何真实删除 / 转移 / 自动清理。

---

## 十五、结论

**ROOT CAUSE CONFIRMED**

缺口 A 的根因已被生产代码端到端证实：`electron/store.js` 的三处路径规范化函数（`:3500` / `:3607` / `:3758`）对**存储侧**路径值不做 `trim()`，而对**入参侧**目标路径做 `trim()`（`:3606` / `:3757`），两侧口径不一致，导致存储值含首/尾空白（含 Tab / 换行）时**引用被静默漏检**，且 `unconfirmed` 保持 `false`、`error` 保持空串 —— 查询「成功」但结果不完整。

关键判定：

1. **当前生产不可达** —— 所有写入路径要么被白名单校验 + `existsSync` 拦截（mapping），要么来自机器生成的 `final-<stamp>.mp4`（plan），要么尚未接线（pubs / active）。缺口 A 目前是**防御性缺口**，不是现行生产故障。
2. **当前不会误删** —— P0-3 闸门实测拦住（GATE-1：`removedCount=0`，文件保留）。
3. **P1-2 + P1-4 完成后会变为致命** —— 实测 GATE-4：`sourcesComplete=true` + `references=[]` ⇒ 漏检完全静默，自动清理与删除侧都会误判「已确认无引用」。**必须在 P1-2 之前修复。**
4. **推荐方案 A**（3 处 `norm` 加 `.trim()`）—— **不触碰冻结契约**、无数据迁移、方向安全（只增加保护）、成本低；并同步翻转 `tests/p11-collect-asset-references.test.js:449-455` 这条「缺陷现状钉住」用例。
5. **本轮新增发现 O-1 / O-2 / O-3 / O-4 / O-5**（既有两轮复核均未记录），均为「查询成功但结果不完整」同族问题，建议独立任务处理，不与方案 A 混做。

---

## 十六、只读声明

本轮为**严格只读分析**：

- 未修改任何生产代码、测试代码、设计文档或既有报告；
- 未修改 `norm` 或其他路径规范化逻辑；
- 未修改 `collectAssetReferences` 的返回结构或字段语义；
- 未修改 P0-2 删除侧、P0-3 闸门或任何清理调用方；
- 未开始 P1-2 / P2-1；未修复缺口 B；
- 未执行真实作品删除、视频删除、转移或自动清理；
- 未访问生产数据库、Electron `userData`、Keytar、OAuth 或真实用户数据；
- 未执行任何 Git 写操作；
- 未覆盖 / 删除 / 移动 / 重命名任何现有工作区文件；
- 全部实验均在**工作区之外的 `%TEMP%\gapA_20260912\`** 隔离目录中进行；
- 未使用浏览器文件系统 API 或系统文件选择器绕行。

**唯一新增文件**：本报告 `Reports/ROKIT-CLEANUP-S3-GAP-A-ROOT-CAUSE-ANALYSIS-READONLY-001.md`。

**本报告完成后立即暂停**，提交根会话由 GPT 独立审查后再决定是否授权方案 A 的实施。

