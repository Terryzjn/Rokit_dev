# ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-001

**P1-1 缺口 A 窄范围实施细案修订（严格只读）**

| 项 | 值 |
|---|---|
| 专项编号 | ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-001 |
| 执行会话 | M3 父会话 |
| 执行日期 | 2026-09-12 |
| 平台 | win32 / Node v24.21.0 |
| 性质 | **细案修订**：未修改任何生产代码、测试代码或既有报告 |
| 依据 | `ROKIT-CLEANUP-S3-GAP-A-ROOT-CAUSE-ANALYSIS-READONLY-001` + GPT 根会话裁定 |
| 状态 | **待 GPT 审查并发布单独的实施授权命令** |

> **本报告不是实施授权。** 本轮未执行任何代码修改；不得据此自行开始生产代码实施。

---

## 零、本轮修订摘要

| 项 | 修订结论 |
|---|---|
| 生产修改范围 | **仍然只有 `electron/store.js` 的三处 `norm`**，无新增生产文件 |
| GPT §2.2「任意外部路径」核查 | **已完成，三处 `norm` 均不处理任意外部用户路径**；证据见 §4.3 |
| 发现的唯一边界例外 | `active` 来源的 `filePath` 来自 `exportMp4` 转码产物时可能继承用户文件名 —— 但该产物**从不进入 `_internalStore`**，因而不进入 `active` 来源（§4.3.3） |
| 测试范围修正（GPT §2.3） | **T10 从通过条件中移除**；改为验证 P1-1 枚举识别 + P0-3 闸门阻止不安全删除；**明确不声称 P0-2 删除侧能识别 plan 引用** |
| O-1/O-2/O-3 | **不纳入方案 A**，不修改；已排出各自专项只读分析需求与 P1-2 解锁门槛（§7） |
| 冻结契约 | **完全不变**：`{ references, unconfirmed, error, sourcesComplete }` |
| 数据库 | **不迁移、不改写、不清洗** |
| 写入路径 | **不修改** |
| P0-2 / P0-3 | **不修改**，仅回归验证 |
| 缺口 B | **不实施**（G2 用例保持现状断言） |
| 预计生产文件 | **1 个**（`electron/store.js`） |
| 预计测试文件 | **1 个**（`tests/p11-collect-asset-references.test.js`）；P0-3 验证在既有 `tests/p03-final-video-cleanup-gate.test.js` 内新增用例 |

---

## 一、修订基线（本轮实测，非沿用）

| 项 | 值 | 与上一轮对比 |
|---|---|---|
| Repo | `C:\workspace\rokit` | 不变 |
| App root | `C:\workspace\rokit\ai-launch-master` | 不变 |
| branch | `main` | 不变 |
| HEAD | `36be47fffa854e97b964e760eb1a697ccad51094` | 不变 |
| `git status --short` | **54** 行 | 53 → 54（+1 = 本轮报告文件） |
| `git status --short -uall` | **249** 行 | 248 → 249（+1 同上） |
| staged 文件数 | **0** | 不变 |
| tracked modifications | **8** | 不变 |
| untracked 文件数 | **241** | 240 → 241（+1 同上） |

### 1.1 重点文件 SHA-256

| 文件 | SHA-256 | 行数 | 与上一轮 |
|---|---|---|---|
| `electron/store.js` | `0331E874226917D9FF11487824126C8D2311EF133A1F1C5163A7EA4153015D15` | 3,912 | **逐字一致** |
| `electron/main.js` | `7FC032E0B6E9BD09F9D7924693B220B369900711CF1F219538CC0F34BC12C894` | 6,612 | **逐字一致** |
| `tests/p11-collect-asset-references.test.js` | `21ABA72ACC107D9D5358EB2E7812706C1C1698FF2B47188E76F5EE543A38971E` | 440 | **逐字一致** |
| `tests/p02-delete-side-fail-open.test.js` | `126C750B29EEFD324EA93B2F185111B88EC6B9896571ECDD4FF2BF74A5650DAA` | 316 | **逐字一致** |
| `tests/p03-final-video-cleanup-gate.test.js` | `C0FD2DAA7DA464C07321778F88A85E38FACCE4A073AB53E0721B08197C0DFECC` | 约 300 | 新增记录（上一轮未取 SHA） |
| `tests/plan-video-lifecycle.test.js` | `B735A9BD0F64D98DD1DA08A1768AAA2D4C923CC4AE2578D3D678D65B0CBBA9EC` | 585 | **逐字一致** |

> **结论：生产代码与测试代码在本轮结束时与上一轮根因分析结束时逐字一致** —— 本轮未改动任何既有文件，唯一新增是本报告。

---

## 二、GPT 裁定逐项落实情况

| GPT 裁定条款 | 落实位置 | 落实状态 |
|---|---|---|
| §2.1 方案 A 原则批准（三处 `norm` 加 `.trim()`） | §4.1 | **已落实为精确修改清单** |
| §2.1 翻转「缺陷现状钉住」测试 | §5.1 | **已落实**（精确定位到 `tests/p11-collect-asset-references.test.js:446-457` 的 **G3** 用例；**G2 是缺口 B，不动**） |
| §2.1 增加首尾空格 / Tab / 换行测试 | §5.2 | **已落实**（T1–T5） |
| §2.1 保持 P1-1 四字段契约不变 | §4.2 | **已落实**：修改不触及返回结构、字段名、字段语义 |
| §2.1 不做数据库迁移 | §6 | **已落实**：无任何 schema / 数据操作 |
| §2.1 不修改写入路径 | §4.4 | **已落实**：三处修改全在**读取/比较**侧 |
| §2.1 不修改 P0-2 删除侧 / P0-3 闸门 / 清理调用方 | §4.5 | **已落实**：预计修改文件仅 `store.js` |
| §2.2 明确三处 `norm` 的输入来源与处理对象 | §4.2 / §4.3 | **已落实** |
| §2.2 核实受管成品白名单、根目录、归档命名规则适用范围 | §4.6 | **已落实** |
| §2.2 明确本次修复不扩展到任意外部资产路径或用户自由命名文件 | §4.3.4 | **已落实** |
| §2.2 不修改文件名白名单、不扩大受管路径范围 | §4.6 | **已落实**（明确列为「不得触碰」清单） |
| §2.2 不单凭文件名白名单宣称所有路径场景无身份风险 | §4.6.2 | **已落实**：给出「白名单覆盖边界」与「白名单之外的风险声明」两段 |
| §2.2 若某处 `norm` 处理任意外部路径 ⇒ 明确影响并提出安全处理方式，交 GPT 裁定 | §4.3.3 | **已落实**：查明**没有**这样的分支；并如实登记一处「表面相关但实际不可达」的边界例外（`exportMp4`），不隐瞒 |
| §2.3 T10 不得作为通过条件 | §5.3 | **已落实**：T10 移除，替换为 T9a/T9b |
| §2.3 验证 P1-1 真实枚举对 plan 引用的识别 | §5.2 T1–T5、T8 | **已落实** |
| §2.3 验证 P0-3 闸门阻止不安全删除 | §5.4 T9a/T9b + §6 | **已落实** |
| §2.3 不得声称 P0-2 删除侧已能识别全部 plan 引用 | §5.3 / §10 | **已落实**：在 §5.3 与 §10 显式声明该限制 |
| §2.3 不得为通过测试修改 P0-2 或提前实施 P2-1 | §4.5 / §9 | **已落实**：预计修改文件不含 `main.js` |
| §2.4 O-1/O-2/O-3 不纳入方案 A、不顺手修改 | §7 | **已落实**：§7 独立成章，逐项列出 |
| §2.4 分别安排专项只读分析 | §7.5 | **已落实**：三个独立专项编号 + 各自核查清单 |
| §2.4 三项风险完成分析前 P1-2 不得进入使 `sourcesComplete` 变 true 的阶段 | §7.6 | **已落实**：P1-2 解锁门槛表 |
| §2.4 若某项能造成静默漏检 ⇒ P1-2 解锁前修复或建等效 fail-closed | §7.4 / §7.6 | **已落实**：每项给出「当前证据」与「P1-2 解锁前必须得到的结论」 |
| §2.5 缺口 A 先于 P1-2 | §9.1 | **已落实**：实施时序门 |
| §2.5 缺口 A 先于 P2-1 | §9.1 | **已落实**：实施时序门 |
| §2.5 O-1/O-2/O-3 门槛先于 P1-2 解锁 | §9.1 | **已落实** |
| §2.5 P1-1 / P0-2 / P0-3 不返工不回退 | §9.3 | **已落实** |
| §2.5 缺口 B 不顺带实施 | §5.1 | **已落实**：G2 用例保持原断言不动 |
| §2.5 历史数据库暂不清洗 | §6 | **已落实** |

---

## 三、缺口 A 根因（承自根因报告，本轮复核确认）

`electron/store.js` 中三处路径规范化函数对**存储侧**值不执行 `trim()`，对**入参侧**执行 `trim()`，两侧口径不一致：

| # | 位置 | 入参侧 | 存储侧 |
|---|---|---|---|
| 1 | `store.js:3500` `_collectPlanVideoReferences` 的 `norm` | target 来自上层（已 trim） | `store.js:3522` `String(c.videoPath || '')` **不 trim** |
| 2 | `store.js:3607` `collectAssetReferences` 的 `norm` | `store.js:3606` `raw` **已 trim** | mapping / plan / pubs / active 的存储值 **不 trim** |
| 3 | `store.js:3758` `assessFinalVideoCleanup` 的 `norm` | `store.js:3757` `raw` **已 trim** | `store.js:3762` **不 trim** |

⇒ 存储值带首/尾空白（含 Tab / 换行）时：

- 首空格 ⇒ `path.resolve` 把它当相对路径拼到 cwd 之后 ⇒ 与目标绝对路径不匹配；
- 尾空格 ⇒ 保留尾部空格 ⇒ 与目标不匹配；
- 结果：**引用被静默漏检**，且 `unconfirmed=false`、`error=""` —— 查询「成功」但结果不完整。

---

## 四、精确修改清单

### 4.1 生产代码修改（仅 `electron/store.js`，共 3 处）

#### 修改点 A-1 · `_collectPlanVideoReferences` 的 `norm`

| 字段 | 内容 |
|---|---|
| 文件路径 | `ai-launch-master/electron/store.js` |
| 函数名称 | `Store.prototype._collectPlanVideoReferences` |
| 当前代码位置 | **第 3500–3505 行**（`norm` 函数体第 3502 行） |
| 当前规范化表达式 | `const r = path.resolve(String(p || ''));` |
| 拟修改后的表达式 | `const r = path.resolve(String(p || '').trim());` |
| 输入数据来源 | ① `target`（来自 `collectAssetReferences` 的 `norm(raw)`，已 trim）；② `store.js:3522` 的 `vp = String(c.videoPath || '')` —— `plan_stages.copy[平台].videoPath` 的**存储侧**原始值 |
| 处理的路径类别 | **受管成品视频**（`<userData>/temp/videos/final/` 合成产出 + `<userData>/work-videos/` 归档）的引用快照路径 |
| 为什么属于缺口 A 范围 | 存储侧 `vp` 与入参侧 `target` 用**同一个** `norm` 比较，但只有入参侧 trim ⇒ 这正是漏检的**直接发生点** |

#### 修改点 A-2 · `collectAssetReferences` 的 `norm`

| 字段 | 内容 |
|---|---|
| 文件路径 | `ai-launch-master/electron/store.js` |
| 函数名称 | `Store.prototype.collectAssetReferences` |
| 当前代码位置 | **第 3607–3612 行**（`norm` 函数体第 3609 行） |
| 当前规范化表达式 | `const r = path.resolve(String(p || ''));` |
| 拟修改后的表达式 | `const r = path.resolve(String(p || '').trim());` |
| 输入数据来源 | ① `target`（来自 `:3613` `norm(raw)`，已 trim）；② mapping 源 `store.js:3624` 的 `v`（`settings_kv.v`）；③ plan 源委派 `_collectPlanVideoReferences`；④ pubs 源 `store.js:3663` 的 `row.video_path`；⑤ active 源 `store.js:3698` 的 `a.filePath` |
| 处理的路径类别 | **四类来源的受管成品视频 / 活动资产路径**（逐类来源见 §4.3） |
| 为什么属于缺口 A 范围 | 该 `norm` 是**统一引用枚举入口**的唯一比较函数；mapping / pubs / active 三个来源的存储侧值同样未经 trim ⇒ 同一类漏检 |

#### 修改点 A-3 · `assessFinalVideoCleanup` 的 `norm`

| 字段 | 内容 |
|---|---|
| 文件路径 | `ai-launch-master/electron/store.js` |
| 函数名称 | `Store.prototype.assessFinalVideoCleanup` |
| 当前代码位置 | **第 3758–3763 行**（`norm` 函数体第 3760 行） |
| 当前规范化表达式 | `const r = path.resolve(String(p || ''));` |
| 拟修改后的表达式 | `const r = path.resolve(String(p || '').trim());` |
| 输入数据来源 | ① `target`（来自 `:3764` `norm(raw)`，已 trim）；② `:3764` 之后的 `managed` 判定与 `latestWorkIds` 均基于 `references`（由 A-2 委派） |
| 处理的路径类别 | **受管成品视频**（调用方 `video-temp-cleanup.js:192` 传入的候选路径恒来自 `<userData>/temp/videos/final/` 的目录枚举） |
| 为什么属于缺口 A 范围 | 与 A-1 / A-2 同构；三处不改则该函数自身的 `norm` 仍与被委派入口口径不一致 |

**三处修改的等价性**：三处 `norm` 函数体**完全相同**（除行号），改后三者口径一致 ⇒ 入参侧与存储侧使用**同一**规则 ⇒ 缺口 A 的不对称消失。

### 4.2 契约不变性证明

| 契约要素 | 是否受影响 | 说明 |
|---|---|
| 返回结构 `{ references, unconfirmed, error, sourcesComplete }` | **不变** | 三处修改均在 `norm` 内部，不改变返回对象形状 |
| `references` 的类型与内容 | **不变**（只可能多命中） | 条目字段 `source` / `workId` / `stageId` / `platformId` / `taskId` / `status` 全部不动 |
| `unconfirmed` 的设置规则 | **不变** | 仅在 `:3545` / `:3662` / `:3691` 等异常/异常数据路径设置 |
| `error` 的设置与清空规则 | **不变** | 不动任何 catch 分支 |
| `sourcesComplete` 的计算式 | **不变** | `store.js:3713` 的 `available.* && !error && !unconfirmed` 不动 |
| `available.*` 的运行时探测 | **不变** | `_pubsVideoPathAvailable()` 不动 |

⇒ **冻结契约零变更**，无需 GPT 另行裁定。

### 4.3 三处 `norm` 的输入来源逐条核查（GPT §2.2 核心要求）

#### 4.3.1 `norm` 在各来源中的实际处理对象

| 来源 | 存储侧读取点 | 被 `norm` 处理的值 | 路径类别 | 是否受管成品路径 |
|---|---|---|---|---|
| mapping | `store.js:3622-3626` `const v = String((row && row.v) || '')` | `settings_kv` 中 `finalVideo:<workId>` 的值 | 受管成品视频绝对路径 | **是** |
| plan | `store.js:3522` `const vp = String(c.videoPath || '')` | `plan_stages.copy[平台].videoPath` | 受管成品视频绝对路径（快照） | **是** |
| pubs | `store.js:3663` `const vp = String(row.video_path || '')` | `pubs.video_path`（**列尚不存在**） | 待 P1-2 定义；预期为受管成品路径 | 待定 |
| active | `store.js:3698` `const fp = String(a.filePath || '')` | `video-source` 内部资产登记的 `filePath` | **见 §4.3.3 逐类核查** | **见 §4.3.3** |

#### 4.3.2 mapping 与 plan：受管成品路径，已确证

| 项 | 证据 |
|---|---|
| mapping 写入侧受白名单约束 | `main.js:2080-2100` `resolveFinalVideoFile`：白名单根目录 + `.mp4` + `fs.existsSync` + 非空 + `isFile()` 全部通过才返回 `resolved` |
| `path.resolve` 不去空白 ⇒ 空白路径无法通过 `existsSync` | 根因报告实验 2 已实测：`'  ' + abs` → `existsSync` = MISSING |
| mapping 落库值 | `store.js:2163` `upsertSettingKv(FINAL_VIDEO_KEY_PREFIX + own.id, fin.filePath)` —— 存的是**已解析的绝对路径** |
| plan 写入侧（渲染层） | `index.html:13720` `var fv = String(videoPath|| '').trim();` ⇒ W2 路径已 trim |
| plan 写入侧（W1） | `index.html:15550` `_fvPath` ← `state.__captionFinalVideo.path` ← `caption-burn.js:294` `path.join(workDir, 'final-' + stamp + '.mp4')` ⇒ 机器生成名 |

#### 4.3.3 active 来源逐类核查（**GPT §2.2 要求重点核实**）

`active` 来源的 `filePath` 来自 `video-source.js:312` `_internalStore`（纯内存 `Map`），由 `stashInternalAsset(asset)` 写入。全部写入点及其路径性质：

| # | 写入点 | `filePath` 取值 | 所在目录 | 文件名来源 | 是否可能含用户自由命名 |
|---|---|---|---|---|---|
| A-1 | `video-source.js:625`（`handlePickLocalWithStash`） | `r._internalFilePath` | `<userData>/temp/videos/source/` | `video-source.js:181` `path.join(dir, assetId + ext)`，`assetId = 'va-' + 16 hex`（`video-source.js:120-122`） | **否** |
| A-2 | `ai-demo.js:135`（`saveRecording`） | `target` | `<userData>/temp/videos/recorder/` | `ai-demo.js:87` `path.join(dir, id + '.' + ext)`，`id` 为 8–32 位 hex（`ai-demo.js:83` 强校验 `/^[a-f0-9]{8,32}$/i`） | **否** |
| A-3 | `ai-demo.js:253`（`retainRecording` 保留录屏） | `dest` | `<userData>/videos/` | `ai-demo.js:200-206` `path.basename(srcPath)`；`srcPath` 来自 A-2 ⇒ 仍是 hex id 命名 | **否** |
| A-4 | `main.js:732-740`（`work-video:asset` 虚拟成品资产） | `r.path` | `<userData>/temp/videos/final/` 或 `<userData>/work-videos/` | `r.path` 来自 `getWorkFinalVideo` → `resolveFinalVideoFile` 白名单校验后的绝对路径 | **否** |

**逐类结论**：active 来源的四类 `filePath` **全部是机器生成文件名**，不含用户自由命名，也不可能含首尾空白。

#### 4.3.4 边界例外（如实登记）：`exportMp4` 的输出可能继承用户文件名

`ai-demo.js:279-299` `exportMp4`：
~~~
let out = opts.outputPath;
~~~
~~~
if (!out) {
~~~
~~~
  const dir = _transcodeMp4Dir(_app);        // <userData>/temp/videos/work/
~~~
~~~
  const baseName = path.basename(src, path.extname(src));   // ← 继承 src 的 basename
~~~
~~~
  out = path.join(dir, baseName + '.mp4');
~~~
~~~
}
~~~

若 `src` 是用户命名的外部文件（如 `我的 视频 .mp4`），输出的 basename 会继承其**内部**空格（`basename` 不去除内部空格），并在追加 `.mp4` 时使尾空格变为**内部**空格。

**但该路径不进入 `active` 来源**，证据：

| 核查点 | 结论 |
|---|---|
| `exportMp4` 是否调用 `stashInternalAsset` | **否** —— `ai-demo.js:279-299` 全文无此调用；`stashInternalAsset` 在 `ai-demo.js` 中仅出现于 `:135`（saveRecording）与 `:253`（retainRecording） |
| 转码产物是否会被别处登记进 `_internalStore` | **否** —— `_internalStore` 只有一个写入口 `stashInternalAsset`（`video-source.js:313-315`），无其它写入点 |
| 转码产物是否会进入清理候选集 | **否** —— `video-temp-cleanup.js` 的根目录是 `<userData>/temp/videos/final/`，`video-cache-cleanup.js` 的根目录是 `recorder` + `final`；`<userData>/temp/videos/work/` 不在其中 |

⇒ **`exportMp4` 的输出既不进入 `active` 来源，也不进入任何清理候选集**，因此**不受本次三处 `norm` 修改的任何影响**。

#### 4.3.5 GPT §2.2 第 4 款：「如三处 `norm` 中有任何一处实际处理任意外部路径」

**核查结论：没有。**

| `norm` 位置 | 实际处理的路径 | 是否任意外部路径 |
|---|---|---|
| A-1 `store.js:3500` | plan 快照路径（受管成品视频） | **否** |
| A-2 `store.js:3607` | mapping（受管）/ plan（受管）/ pubs（列不存在）/ active（机器命名的受管资产，见 §4.3.3） | **否** |
| A-3 `store.js:3758` | 调用方传入的受管成品候选路径 | **否** |

⇒ **无需就「某处处理任意外部路径」另行提交安全处理方案**；本轮未扩大修改范围。

#### 4.3.6 GPT §2.2 第 3 款：明确本次修复不扩展到任意外部资产路径或用户自由命名文件

本次修改的**唯一语义变化**是：比较路径时，忽略值首/尾的空白字符。

- **不改变**：任何文件名、任何目录名、任何写入内容、任何文件的存在性、任何白名单范围；
- **不新增** trim 调用点 —— 仅修改三处既有 `norm` 函数体，**不触碰**任何其它 `.trim()` 位置（尤其不动 `main.js:6342` `protectPaths` 的既有 trim、`:2723` `_safeUnlinkManagedArchive` 的既有 trim）；
- **不覆盖**任意外部资产路径 —— 见 §4.3.3 / §4.3.4；
- **不修改**文件名白名单（`FINAL_VIDEO_PATTERN`）与受管根目录定义（`paths.RELATIVE_DIRS`）。

### 4.4 写入侧不受影响（GPT §2.1「不修改写入路径」）

| 写入侧 | 位置 | 本次是否触碰 |
|---|---|---|
| `savePlanStages` 的 `copy` 整块落库 | `store.js:1781` / `:1856` | **否** |
| `setPlanStageVideoReference` 的 `plat.videoPath = vp` | `store.js:3975` / `:3990` | **否** |
| `upsertSettingKv` | `store.js:3438-3447` | **否** |
| `resolveFinalVideoFile` | `main.js:2080-2100` | **否** |
| `caption-burn.js` 的 `outPath` | `caption-burn.js:294` | **否** |

⇒ **存储侧值仍可带空白**（持久化层无约束依旧存在）；本次只让**读取/比较侧**能正确识别它们。

### 4.5 明确不触碰的文件（GPT §2.1 / §2.3）

| 文件 | 为何不触碰 |
|---|---|
| `electron/main.js` | 含 P0-2 删除侧（`_collectVideoMappingOwners` / `deleteWorkAndReclaimVideo` / `listWorkVideoReferences`）与 P0-3 `skippedReasons` 透传（`:6352`）；**只读回归验证，不修改** |
| `electron/video-temp-cleanup.js` | P0-3 闸门生产逻辑（`:142` `gateEnabled`、`:204` 闸门判定）；**只读回归验证，不修改** |
| `electron/video-cache-cleanup.js` | 手动侧清理；不修改 |
| `electron/plan-ipc.js` / `plan-github-executor.js` / `plan-youtube-executor.js` | 写入侧与执行器读取侧；不修改 |
| `electron/video-source.js` / `ai-demo.js` | 活动资产登记侧；不修改 |
| `tests/p02-delete-side-fail-open.test.js` | P0-2 回归；只跑不改 |

### 4.6 受管成品白名单 / 根目录 / 归档命名规则的适用范围（GPT §2.2 第 2 款）

#### 4.6.1 白名单与根目录（**不得修改**）

| 约束 | 位置 | 内容 |
|---|---|
| 受管根目录 1 | `main.js:2051-2062` `managedFinalVideoRoots()` | `<userData>/temp/videos/final/`（合成产出）+ `<userData>/work-videos/`（作品归档） |
| 受管根目录 2 | `video-temp-cleanup.js:41-51` `_tempFinalVideoRoot()` | `<userData>/temp/videos/final/` |
| 受管根目录 3 | `main.js:70-76` `videoCacheCleanup` 的 `roots` | `recorder` + `final` |
| 文件名白名单 | `video-temp-cleanup.js:55` `FINAL_VIDEO_PATTERN = /^final-[\w-]+\.mp4$/i` | 只匹配 `final-*.mp4` |
| 目录定义真源 | `paths.js:27-37` `RELATIVE_DIRS` | 九类目录的**分段数组**（`path.join` 规范化，无空白） |

#### 4.6.2 白名单覆盖边界（**不单凭白名单宣称无风险**）

| 事实 | 证据 |
|---|---|
| `FINAL_VIDEO_PATTERN` 排除一切含空白文件名 | 根因报告实验 5 实测：`final-abc .mp4` / `final-abc .mp4 ` / `final- abc.mp4` **均不匹配** |
| 受管根目录名固定，无空白 | `paths.js:31` `['temp','videos','final']` / `:30` `['work-videos']` |
| 归档文件名继承自合成产出的 basename | `main.js:2463` `path.basename(fin.filePath)`，而 `fin.filePath` 来自 `final-<stamp>.mp4` |

**但以下三类路径不在 `FINAL_VIDEO_PATTERN` 覆盖内**，必须单独声明其风险状态：

| 路径类别 | 命名规则 | 是否可能含首尾空白 | 是否进入本次三处 `norm` 的比较 |
|---|---|---|---|
| `<userData>/temp/videos/source/` 工作副本 | `va-<16 hex>.<ext>` | **否**（`\w+` 语义外的 hex 集） | **是**（active 来源 A-1） |
| `<userData>/temp/videos/recorder/` 录屏 | `<8-32 hex>.<ext>` | **否** | **是**（active 来源 A-2/A-3） |
| `<userData>/temp/videos/work/` 转码产物 | 继承用户 basename | **内部空格可能；首尾空白不可能**（`basename` + 追加 `.mp4` 使尾空格变内部空格） | **否**（不进入 `_internalStore`，见 §4.3.4） |
| `<userData>/videos/` 保留录屏 | hex id 或其 basename | **否** | **是**（active 来源 A-3） |

**风险声明（不作绝对化承诺）**：

> 本次修改后的 trim 行为，其影响范围**严格等于**「三处 `norm` 所比较的路径集合」。
> 该集合已被逐条枚举（mapping / plan / pubs / active 四类来源 + `assessFinalVideoCleanup` 的候选路径），其**存储侧文件名全部为机器生成**（§4.3.1 / §4.3.3）。
> 但「白名单已排除含空白文件名」这一论据**只对 `<userData>/temp/videos/final/` 成立**；对其余受管目录，依据是**命名代码本身**（hex id / `va-` 前缀 / `final-` 前缀），**不是**白名单。
> 因此本报告**不宣称**「所有路径场景均不存在身份风险」，而只宣称：**在本仓库当前的生产写入代码下，三处 `norm` 比较的路径不存在首/尾空白文件名**。
> 若未来新增写入路径允许用户自定义文件名（含首尾空白），则该路径会进入 `active` 来源并受 trim 影响 —— 届时须**重新评估**（见 §11 的待裁定事项 Q-4）。

#### 4.6.3 「不得触碰」清单（实施时的硬约束）

| # | 不得触碰 | 位置 |
|---|---|---|
| 1 | `FINAL_VIDEO_PATTERN` 文件名白名单 | `video-temp-cleanup.js:55` |
| 2 | `RELATIVE_DIRS` 九类目录定义 | `paths.js:27-37` |
| 3 | `managedFinalVideoRoots()` 受管根目录 | `main.js:2051-2062` |
| 4 | `isInsideManagedFinalDir()` 边界判定 | `main.js:2071-2079` |
| 5 | `resolveFinalVideoFile()` 白名单校验 | `main.js:2080-2100` |
| 6 | P0-3 闸门判定与 `gateEnabled` 语义 | `video-temp-cleanup.js:142` / `:204` |
| 7 | P0-2 三块 fail-closed 修复 | `main.js:2620` / `:2859` / `:2790` |
| 8 | `skippedReasons` IPC 透传 | `main.js:6352` |

---

## 五、测试修改清单

### 5.1 原「缺陷现状钉住」用例的翻转（GPT §2.1）

**精确定位**：`tests/p11-collect-asset-references.test.js:446-457`，用例 id **G3**。

**当前内容**（缺陷现状钉住）：
~~~
it('G3. 【已知遗留缺陷 A · 本轮仅记录不修】存储的 videoPath 带首尾空格时引用被静默漏检', () => {
~~~
~~~
  const store = newStore();
~~~
~~~
  seedWork(store, 'w1');
~~~
~~~
  seedStage(store, 'w1', 'ps_a', '  ' + SHARED + '  ');
~~~
~~~
  const res = store.collectAssetReferences(SHARED);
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
~~~
  expect(res.error).toBe('');
~~~
~~~
});
~~~

**翻转后的内容**（改为断言「引用被正确发现」）：
~~~
it('G3. 缺口 A 已修复：存储的 videoPath 带首尾空格时引用**必须**被正确发现', () => {
~~~
~~~
  const store = newStore();
~~~
~~~
  seedWork(store, 'w1');
~~~
~~~
  seedStage(store, 'w1', 'ps_a', '  ' + SHARED + '  ');
~~~
~~~
  const res = store.collectAssetReferences(SHARED);
~~~
~~~
  // ★ 修复后：存储侧与入参侧使用同一规范化口径 ⇒ 该计划引用被正确发现
~~~
~~~
  const hit = res.references.filter(function (r) { return r.source === 'plan'; });
~~~
~~~
  expect(hit).toHaveLength(1);
~~~
~~~
  expect(hit[0].workId).toBe('w1');
~~~
~~~
  expect(hit[0].stageId).toBe('ps_a');
~~~
~~~
  expect(hit[0].platformId).toBe('github');
~~~
~~~
  expect(hit[0].taskId).not.toBe('');
~~~
~~~
  // 契约字段不变：「确实查到引用」不等于「无法确认」，也不等于「来源已就绪」
~~~
~~~
  expect(res.unconfirmed).toBe(false);
~~~
~~~
  expect(res.error).toBe('');
~~~
~~~
  expect(res.sourcesComplete).toBe(false);   // P1-1 阶段 pubs 未落列 + active 未接线
~~~
~~~
});
~~~

**翻转要点**：

| 项 | 翻转前 | 翻转后 |
|---|---|---|
| plan 引用断言 | `toEqual([])`（漏检） | `toHaveLength(1)` + 字段逐项断言 |
| `unconfirmed` | `false` | `false`（**不变** —— 修复不引入「无法确认」噪音） |
| `error` | `''` | `''`（**不变**） |
| `sourcesComplete` | 未断言 | `false`（**新增**，钉住 P1-1 阶段完整性语义不变） |
| 用例标题 | 「已知遗留缺陷 A · 本轮仅记录不修」 | 「缺口 A 已修复：…必须被正确发现」 |

### 5.2 既有 23 条 P1-1 测试的保留决定

| 组 | 用例 | 决定 | 理由 |
|---|---|---|---|
| A（契约） | A1 四键恒在且类型稳定 | **全部保留，不改** | 契约不变 |
| A | A2 P1-1 阶段 `sourcesComplete` 恒为 false | **全部保留，不改** | 契约不变 |
| B（mapping） | B1 / B2 / B3 | **全部保留，不改** | mapping 行为不变（B1/B2 仍命中/不命中，B3 异常路径不变） |
| C（plan） | C1–C5 | **全部保留，不改** | C1 正常命中、C2 done/cancelled、C3 无任务行→`unconfirmed=true`、C4 异常、C5 多平台 —— 语义均不依赖 trim |
| D（pubs） | D1 | **全部保留，不改** | 未接入语义不变 |
| E（active） | E1 / E2 / E3 | **全部保留，不改** | 注入式读侧行为不变 |
| F（fail-closed） | F1–F4 | **全部保留，不改** | 三侧等价与 fail-closed 语义不变 |
| G（路径边界） | **G1** 大小写变体 / 双分隔符 | **保留，不改** | `path.resolve` 语义不变 |
| G | **G2** 缺口 B（空路径守卫不生效） | **保留，不改** | **缺口 B 不属本任务**（GPT §2.5）；G2 继续钉住缺口 B 的现状 |
| G | **G3** 缺口 A（存储值带首尾空格漏检） | **翻转** | §5.1 |
| H（JSON 兜底） | H1 | **保留，不改** | JSON 分支同样受益于修复；断言不变即可通过 |

⇒ **23 条中仅 G3 一条翻转，其余 22 条原样保留**。

### 5.3 GPT §2.3 测试范围修正：T10 的处置

**根因报告原 T10**：「手动侧/删除侧：带空格的计划引用 ⇒ 文件必须保留」。

**GPT 裁定**：T10 依赖 P2-1 删除侧引用收敛，目前尚未实施 ⇒ **不得作为本轮通过条件**。

**处置**：

| 项 | 处置 |
|---|---|
| 原 T10 | **从通过条件中移除** |
| 替代 | 新增 **T9a**（P1-1 枚举识别 plan 引用）+ **T9b**（P0-3 闸门阻止不安全删除），见 §5.4 / §5.5 |
| 不得声称 | **明确声明**：P0-2 删除侧（`_collectVideoMappingOwners`）**只查 `finalVideo:` 映射一种来源**，本轮修复后**仍不能**识别 plan 引用；P2-1 收敛后才可能具备该能力 |
| 不得修改 | **不为通过测试修改 P0-2**；**不提前实施 P2-1** |

**新增的显式声明（须写入实施报告）**：
~~~
// ★ 能力边界声明（不得省略）：
~~~

### 5.4 新增 12 条测试逐条设计

**通用约束（全部 12 条）**：

| 约束 | 说明 |
|---|---|
| 必须调用真实生产函数 | 一律经 `store.collectAssetReferences` / `store.assessFinalVideoCleanup` / `cleanup.cleanupTempFinalVideos`；**禁止**测试 `norm` 的手写副本 |
| 异常注入方式 | 覆写**真实方法**（如 `store.listPlanTasks = () => { throw ... }`），不手写 mock 代替生产返回值 |
| 真 SQLite 临时库 | 需要真实落库/枚举的用例用 `H.loadStoreFresh(false)` + `H.makeTmpDir()` |
| 真文件系统临时目录 | 需要验证文件实际保留状态的用例用 `fs.existsSync(f)` 断言 |
| 不触碰生产数据 | 全部在 `%TEMP%` 临时目录 + 临时数据库 |

#### 5.4.1 T1–T8：引用枚举侧（P1-1）

| # | 测试目标 | 输入 | 真实生产函数 | 预期 `references` | 预期 `unconfirmed` | 预期 `error` | 预期 `sourcesComplete` | 检查文件保留 | 真 SQLite | 真 FS 目录 |
|---|---|---|---|---|---|---|---|---|---|---|
| **T1** | 存储侧带**首空格**、入参侧无空格 → plan 引用必须被识别 | `copy.github.videoPath = '  ' + T`；查询 `collectAssetReferences(T)` | 真 `savePlanStages` + 真 `collectAssetReferences` | plan **1 条**（`workId`/`stageId`/`platformId`/`taskId` 均非空） | false | `''` | false | 否 | 是 | 否 |
| **T2** | 存储侧带**尾空格** → 同上 | `copy.github.videoPath = T + '  '` | 同上 | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| **T3** | 存储侧带**首尾空格** → 同上 | `copy.github.videoPath = '  ' + T + '  '` | 同上 | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| **T4** | 存储侧带 **Tab 前缀** → 同上 | `copy.github.videoPath = '\t' + T` | 同上 | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| **T5** | 存储侧带**换行前缀** → 同上 | `copy.github.videoPath = '\n' + T` | 同上 | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| **T6** | **mapping 源**：存储侧带首空格 → mapping 引用必须被识别 | `upsertSettingKv('finalVideo:w1', '  ' + T)`；查询 `collectAssetReferences(T)` | 真 `upsertSettingKv` + 真 `collectAssetReferences` | mapping **1 条**（`workId='w1'`） | false | `''` | false | 否 | 是 | 否 |
| **T7** | **写入侧不 trim 的路径**：`setPlanStageVideoReference` 写入带空格值后必须可被枚举到 | `setPlanStageVideoReference('w1','ps_a','github','  ' + T)`；查询 `collectAssetReferences(T)` | 真 `setPlanStageVideoReference` + 真 `collectAssetReferences` | plan **1 条** | false | `''` | false | 否 | 是 | 否 |
| **T8** | **判定侧**：`assessFinalVideoCleanup` 不得给出「无未完成计划引用」的错误零引用结论 | 同 T1 的库；调用 `assessFinalVideoCleanup(T, { managed: true })` | 真 `assessFinalVideoCleanup` | `references` 含 plan 条目 | false | `''` | `referenceSourcesComplete=false` | 否 | 是 | 是（需真实文件存在） |

**T8 的关键断言**（这是原根因报告 E2E-3 暴露的错误结论）：
~~~
const v = store.assessFinalVideoCleanup(T, { managed: true });
~~~
~~~
// 修复前：v.eligible === true 且 v.reason 含「无未完成计划引用」⇒ 错误的零引用结论
~~~
~~~
expect(v.references.filter(function (r) { return r.source === 'plan'; })).toHaveLength(1);
~~~
~~~
expect(v.reason).not.toMatch(/无未完成计划引用/);   // ★ 不得再出现错误的零引用表述
~~~
~~~
expect(v.referenceSourcesComplete).toBe(false);
~~~

#### 5.4.2 T9a / T9b：自动清理闸门侧（P0-3）

| # | 测试目标 | 输入 | 真实生产函数 | 预期 | 检查文件保留 | 真 SQLite | 真 FS 目录 |
|---|---|---|---|---|---|---|---|
| **T9a** | 修复后，真实 plan 引用被识别时，相关最终视频**不会**被自动清理 | plan 引用指向候选文件（存储值带首空格）；候选文件位于 `<tmp>/temp/videos/final/final-*.mp4` | 真 `savePlanStages` + 真 `cleanup.cleanupTempFinalVideos` | `removedCount === 0`；`skippedDetails` 至少一条且 `reason` 非空 | **是**（`fs.existsSync(f) === true`） | 是 | 是 |
| **T9b** | 闸门语义不变：`referenceSourcesComplete !== true` 仍阻止清理（`gateEnabled` 默认开启） | 无任何引用；候选文件受管 | 真 `store.assessFinalVideoCleanup` + 真 `cleanup.cleanupTempFinalVideos` | `referenceSourcesComplete === false`；`removedCount === 0` | **是** | 是 | 是 |

**T9a 的跳过原因断言**（P0-3 可观测性）：
~~~
const r = cleanup.cleanupTempFinalVideos(store, { root: finalDir });
~~~
~~~
expect(r.removedCount).toBe(0);
~~~
~~~
expect(fs.existsSync(f)).toBe(true);
~~~
~~~
expect(r.skippedDetails.length).toBeGreaterThan(0);
~~~
~~~
expect(r.skippedDetails[0].reason).toBeTruthy();
~~~

#### 5.4.3 T10 / T11 / T12：对照组与回归

| # | 测试目标 | 输入 | 真实生产函数 | 预期 | 检查文件保留 | 真 SQLite | 真 FS 目录 |
|---|---|---|---|---|---|---|---|
| **T10** | **两侧都无空白**：正常路径行为**完全不变** | `copy.github.videoPath = T` | 真 `savePlanStages` + 真 `collectAssetReferences` | plan **1 条**；`unconfirmed=false`；`error=''`；`sourcesComplete=false` | 否 | 是 | 否 |
| **T11** | **不同路径表示不产生额外引用**：同一文件的多种写法只产生**同一条**引用，不重复也不误增 | 存储值 = `T`；查询入参 = 大写变体 / 双分隔符变体（win32 下） | 真 `collectAssetReferences` | plan 引用条数 **恰好 1**（不多不少） | 否 | 是 | 否 |
| **T12** | **既有语义不被破坏**（回归护栏） | ① 缺口 B：空路径 → `path.resolve('')===cwd`，守卫仍不触发（**钉住现状**）；② 任务行缺失 → `unconfirmed=true` 且条目 `status='unknown'`；③ 大小写变体命中；④ 双分隔符命中 | 真 `collectAssetReferences` / 真 `assessFinalVideoCleanup` | 按既有断言（与 `p11` 现有 G2 / C3 / G1 完全一致） | 否 | 是 | 否 |

**T11 的设计理由**（GPT §4.2「不同路径表示是否会产生额外引用」）：trim 使存储侧与入参侧的**空白差异**被归一，但**不会**让两条不同的存储记录同时命中同一目标 —— 因为每条存储记录仍各自与同一个 `target` 比较。必须断言「**恰好 1 条**」而非「至少 1 条」，否则无法排除重复引用。

**T12 的设计理由**（GPT §4.2「文件名身份风险是否被正确限制在本次修复范围」）：T12-① 显式钉住**缺口 B 的现状不变** —— 证明本次修改没有顺带改变空路径语义。

### 5.4.4 12 条新增测试汇总

| # | 覆盖的 GPT §4.2 要求 | 归属 |
|---|---|---|
| T1 | 存储侧带空格、入参侧无空格 | §5.4.1 |
| T2 | 存储侧带空格（尾） | §5.4.1 |
| T3 | 存储侧带空格（首尾） | §5.4.1 |
| T4 | 存储侧带 Tab、入参侧无 Tab | §5.4.1 |
| T5 | 存储侧带换行、入参侧无换行 | §5.4.1 |
| T6 | mapping 源存储侧带空格 | §5.4.1 |
| T7 | 写入侧不 trim 的路径（公开 IPC 边界） | §5.4.1 |
| T8 | 判定侧不得给出错误零引用结论 | §5.4.1 |
| T9a | 修复后真实 plan 引用被识别 ⇒ 不被清理 | §5.4.2 |
| T9b | `referenceSourcesComplete !== true` 仍阻止清理 | §5.4.2 |
| T10 | 两侧都无空白 ⇒ 行为不变 | §5.4.3 |
| T11 | 不同路径表示不产生额外引用 | §5.4.3 |
| T12 | 既有关键语义不被破坏（含缺口 B 现状） | §5.4.3 |

---

## 六、P0-3 验证设计（GPT §4.3）

### 6.1 四项验证要求与落点

| GPT 要求 | 验证方式 | 用例位置 | 生产逻辑改动 |
|---|---|---|---|
| `gateEnabled` 默认开启 | 静态核对 `video-temp-cleanup.js:142` `const gateEnabled = opts.gateEnabled !== false;`；并断言 `cleanupTempFinalVideos(store, { root })`（**不传** `gateEnabled`）时文件被保留 | T9b | **无** |
| `referenceSourcesComplete !== true` 仍阻止最终视频清理 | T9b 直接断言 `v.referenceSourcesComplete === false` 且 `removedCount === 0` 且文件存在 | T9b | **无** |
| 修复后真实 plan 引用可被识别时，相关最终视频不会被清理 | T9a：存储侧带首空格的 plan 引用 → 引用被识别 → 候选文件保留 | T9a | **无** |
| `skippedReasons` IPC 透传仍然保留 | 静态核对 `main.js:6352` `skippedReasons: Array.isArray(r.skippedDetails) ? r.skippedDetails : []`；并在 `p03` 测试中断言 `r.skippedDetails` 非空 | T9a + 既有 p03 用例 | **无** |

### 6.2 `skippedReasons` 透传的现状核对（本轮只读实测）

`main.js:6336-6353`：
~~~
var r = videoTempCleanup.cleanupTempFinalVideos(store, {
~~~
~~~
  isManaged: function (filePath) { return isInsideFinalVideoDir(filePath); },
~~~
~~~
  protectPaths: (String(protectPath || '').trim()) ? [String(protectPath)] : []
~~~
~~~
});
~~~
~~~
resolve({
~~~
~~~
  ok: r.ok !== false,
~~~
~~~
  removedCount: r.removedCount,
~~~
~~~
  skippedCount: r.skipped.length,
~~~
~~~
  failedCount: r.failed.length,
~~~
~~~
  // ★ P0-3：跳过原因**可观测** —— 逐条透传 { path, reason }
~~~
~~~
  skippedReasons: Array.isArray(r.skippedDetails) ? r.skippedDetails : []
~~~
~~~
});
~~~

⇒ **透传存在且语义正确**。本次修复**不触碰** `main.js`，由既有 `p03` 回归用例 + 新增 T9a 覆盖。

### 6.3 P0-3 相关既有测试（只跑不改）

`tests/p03-final-video-cleanup-gate.test.js` 现有用例覆盖：

| 用例 | 覆盖点 |
|---|---|
| `:95-107` | 「可删除但来源不完整」⇒ 闸门拦住 ⇒ 文件仍在 |
| `:120-132` | 注入异常 ⇒ `ok=false` ⇒ 文件仍在 |
| `:143-155` | 有快照无任务行 ⇒ `referenceSourcesComplete=false` ⇒ 文件仍在 |
| `:184-196` | 确认有引用 ⇒ `eligible=false` ⇒ 不删 |
| `:204-229` | 闸门关闭（`gateEnabled:false`）⇒ 按统一判定删除（**回退行为的既有断言，不得改动**） |

⇒ 本次**不修改** `p03` 文件的任何既有断言；仅**新增** T9a/T9b 两条用例（或以独立 describe 块追加）。

---

## 七、O-1 / O-2 / O-3 独立风险清单（不纳入本次修复）

### 7.1 处置原则（GPT §2.4）

> **本轮不修改 O-1 / O-2 / O-3 中的任何一项。** 缺口 A 方案 A 的完成**不**等于这三项风险的处理完成。

### 7.2 O-1 · mapping 存储值为空时静默跳过

| 字段 | 内容 |
|---|---|
| 具体位置 | `electron/store.js:3625` `if (!k || !v) return;` |
| 已知行为 | `settings_kv` 中 `finalVideo:<id>` 行的 `v` 为空串 ⇒ 该行被**跳过**，不产生引用条目，**且不置 `unconfirmed`** |
| 可能遗漏的引用类型 | **mapping 引用**（作品最新成品视频映射） |
| 当前是否有证据证明会造成错误零引用 | **没有直接证据**。因 `sourcesComplete` 在 P1-1 阶段恒为 false，闸门拦住 ⇒ 当前不产生错误零引用结论。**但**缺少「该行到底引用没引用目标」的任何信号 |
| 后续只读分析应核查什么 | ① 历史库中 `finalVideo:` 键下 `v` 为空串的行数与占比；② 空值行是否可能与「作品曾有成品视频但映射被截断」相关；③ 若 P1-2/P1-4 就绪后 `sourcesComplete` 可为 true，空值行是否会导致「真实存在引用却被判为无引用」；④ 对照 `pubs` 分支（`:3664-3667` 空 `video_path` ⇒ 置 `unconfirmed`）评估是否需要统一策略 |
| P1-2 解锁前必须得到的结论 | **明确判定 O-1 是否可能造成静默漏检**；若可能 ⇒ 须修复或建立经 GPT 批准的等效 fail-closed 保护（候选：空值行 ⇒ 置 `unconfirmed=true`） |
| 风险等级 | 中 |

### 7.3 O-2 · `copy` JSON 解析失败时整块数据消失

| 字段 | 内容 |
|---|---|
| 具体位置 | `electron/store.js:1781` `copy: this._planParseJson(raw.copy, {}) || {}` |
| 已知行为 | `plan_stages.copy` 列的 JSON 解析失败 ⇒ 降级为 `{}` ⇒ 该阶段的**全部平台快照消失**（含所有 `videoPath`）⇒ `_collectPlanVideoReferences` 看到 `copy[pid]` 非对象 ⇒ 跳过，**且不置 `unconfirmed`** |
| 可能遗漏的引用类型 | **plan 引用**（该阶段所有平台的成品视频引用） |
| 当前是否有证据证明会造成错误零引用 | **没有直接证据**。同 O-1：`sourcesComplete` 恒 false ⇒ 闸门拦住。但这是**整块丢失**（比 O-1 更严重） |
| 后续只读分析应核查什么 | ① 历史库中 `copy` 列 JSON 解析失败的行数；② 解析失败的可能成因（写入时的截断 / 手工改写 / 编码问题）；③ `_planParseJson` 的失败是**静默降级**还是**有记录**（核对 `:1781` 附近是否有任何日志/诊断）；④ 解析失败后该阶段是否会因 `platforms` 非空但 `copy` 为空而被判「无引用」；⑤ 是否需要在解析失败时置 `unconfirmed` |
| P1-2 解锁前必须得到的结论 | **明确判定 O-2 是否可能造成静默漏检**；若可能 ⇒ 须修复或建立经 GPT 批准的等效 fail-closed 保护 |
| 风险等级 | 中（整块丢失，潜在影响面大于 O-1） |

### 7.4 O-3 · `platforms` 为空时整个阶段跳过

| 字段 | 内容 |
|---|---|
| 具体位置 | `electron/store.js:3516` `if (!platforms.length) return;` |
| 已知行为 | 阶段 `platforms` 数组为空 ⇒ 整个阶段被跳过 ⇒ 即使其 `copy` 里仍有 `videoPath`，也不会产生引用条目，**且不置 `unconfirmed`** |
| 可能遗漏的引用类型 | **plan 引用** |
| 当前是否有证据证明会造成错误零引用 | **没有直接证据**。同 O-1/O-2。但需注意：此处的**语义设计意图**是「平台已被移出该阶段 ⇒ 不再算引用」（`store.js:3491-3495` 注释明写），因此「跳过」本身**可能是正确设计**，而非缺陷 —— 这一点必须由专项分析区分，不能预设为缺陷 |
| 后续只读分析应核查什么 | ① 历史库中 `platforms` 为空但 `copy` 里仍有 `videoPath` 的行数；② 这些行是「平台被移出后的正常残留」还是「数据异常」；③ 对照 `savePlanStages` 的 `plats` 归一逻辑（`:1765` `const pid = String(p || '').trim(); if (pid && plats.indexOf(pid) < 0) plats.push(pid);`）确认空 `platforms` 的成因；④ 评估「`platforms` 为空 ⇒ 该阶段确实无有效引用」这一假设是否总成立 |
| P1-2 解锁前必须得到的结论 | **明确判定 O-3 是设计语义还是缺陷**；若可能造成静默漏检 ⇒ 须修复或建立等效 fail-closed 保护 |
| 风险等级 | 中（但**可能不是缺陷**，须先定性再定性处理） |

### 7.5 专项只读分析安排（GPT §2.4 第 3 款）

| 专项编号 | 主题 | 范围 | 产出 |
|---|---|---|---|
| `ROKIT-CLEANUP-S3-O1-ROOT-CAUSE-ANALYSIS-READONLY-001` | O-1 mapping 空值行 | 只读 | 根因判定 + 是否致错误零引用 + 修复建议 |
| `ROKIT-CLEANUP-S3-O2-ROOT-CAUSE-ANALYSIS-READONLY-001` | O-2 `copy` 解析失败 | 只读 | 同上 |
| `ROKIT-CLEANUP-S3-O3-ROOT-CAUSE-ANALYSIS-READONLY-001` | O-3 `platforms` 为空 | 只读 | 同上 + **设计意图 vs 缺陷的定性** |

三项均须**独立立项、独立执行、独立验收**，不得合并到缺口 A 实施中。

### 7.6 P1-2 解锁门槛（GPT §2.4 第 4、5 款）

| 门槛项 | 通过条件 | 状态 |
|---|---|---|
| G-1 | 缺口 A 方案 A 已实施并通过验收 | 待实施 |
| G-2 | O-1 专项只读分析完成，且给出「是否可能造成静默漏检」的明确结论 | 待分析 |
| G-3 | O-2 专项只读分析完成，同上 | 待分析 |
| G-4 | O-3 专项只读分析完成，且明确「设计语义 vs 缺陷」定性 | 待分析 |
| G-5 | 若 G-2/G-3/G-4 判定为「可能造成静默漏检」⇒ 该项已修复，或已建立**经 GPT 批准的等效 fail-closed 保护** | 待定 |
| G-6 | 缺口 B 单独处理（不在缺口 A 门内） | 不适用 |

⇒ **G-1 ~ G-5 全部通过前，P1-2 不得进入可能使 `sourcesComplete` 变为 true 的实施阶段。**

---

## 八、历史路径兼容性分析（GPT §4.5）

### 8.1 本轮的兼容性承诺

| 项 | 承诺 |
|---|---|
| 数据库迁移 | **不做** |
| 历史数据改写 | **不做** |
| 历史路径清洗 | **不做** |
| trim 发生位置 | **仅**三处 `norm` 内部的**引用匹配规范化逻辑**；不触碰任何写入路径、不触碰任何文件操作 |
| 额外匹配到引用时的方向 | **增加保护**，不增加删除 —— trim 只可能让原本漏检的引用变为命中 ⇒ 多保留文件 |

### 8.2 历史路径是否可能包含真实文件名首尾空格

| 数据 | 历史值是否可能含首尾空白 | 依据 | trim 后是否改变文件身份 |
|---|---|---|---|
| `settings_kv` 的 `finalVideo:*` 值 | **不可能** | 写入必经 `resolveFinalVideoFile`（白名单 + `.mp4` + `existsSync` + 非空 + `isFile()`），而 `path.resolve` 不去空白 ⇒ 带空白值无法通过 `existsSync` | 否 |
| `plan_stages.copy[平台].videoPath` | **当前写入路径不可能**，但**持久化层无约束**（理论可被外部改写） | W2 渲染层已 trim（`index.html:13720`）；W1 值来自 `caption-burn.js:294` 的机器生成名 | 若存在这样的历史值，trim 会把它重写成「指向不存在文件的新路径」⇒ 该历史行**不再被识别为引用** |
| `pubs.video_path` | **列不存在** | `store.js:219` / `:544` 建表语句无该列 | 不适用 |
| 活动资产 `filePath` | **不可能**（内存态，非持久化） | §4.3.3：四类均为机器生成名 | 否 |

### 8.3 对 `plan_stages.copy.videoPath` 历史值的方向性分析

这是唯一需要认真对待的方向性问题。设历史值为 `V = '  ' + P`（P 为真实受管成品路径）：

| 情形 | 修复前 | 修复后 | 方向 |
|---|---|---|---|
| V 是**合法**受管成品路径的空白变体（P 真实存在） | `norm(V)` = cwd 相对路径 ⇒ **漏检** | `norm(V)` = `norm(P)` ⇒ **命中** | **更保护**（正确） |
| V 是**无效**值（trim 后指向不存在的文件） | 漏检 | 仍不命中（除非恰好等于某个真实目标） | 不变 |
| V 是**另一个真实文件**的空白变体（该文件不是清理候选） | 漏检 | 命中该文件 ⇒ **该文件受保护** | **更保护**（不会导致误删） |

⇒ **不存在 trim 导致「原本能命中的引用变成不命中」的方向** —— 因为 trim 是幂等归一，且真实受管路径（受 `FINAL_VIDEO_PATTERN` 约束）本身不含首尾空白，其规范形式不因 trim 而改变。

### 8.4 无法证明覆盖的分支（**列为待裁定事项**）

| 分支 | 现状 | 为何无法在本轮证明 |
|---|---|---|
| 未来新增允许用户自定义文件名的写入路径 | 当前不存在 | 属未来变更；本轮只覆盖当前生产代码 |
| 历史库被外部工具（非 Rokit）改写 | 无法访问生产 DB 验证 | 禁止访问生产数据库 |
| `pubs.video_path` 落列后的取值来源 | P1-2 未实施 | 需 P1-2 任务书明确 |
| `<userData>/temp/videos/work/` 转码产物 | 不进入 `active` 来源（§4.3.4） | 已确证不进入；但若未来被登记进 `_internalStore`，则需重新评估 |

⇒ 四项均列为 §11 的待裁定/待确认事项，**不得**在本轮自行扩大修改。

---

## 九、预计文件修改清单与实施边界

### 9.1 生产文件

| 文件 | 修改内容 | 行数 | 备注 |
|---|---|---|---|
| `ai-launch-master/electron/store.js` | 三处 `norm` 函数体各加 `.trim()`；更新 `:3601-3604` 的「已知遗留缺陷」注释（缺口 A 标注为已修复，缺口 B 保留） | **3 行代码 + 约 4 行注释** | **唯一生产文件** |

**无需其它生产文件**：不修改 `main.js`（P0-2 / P0-3 / `skippedReasons`）、`video-temp-cleanup.js`（闸门）、`paths.js`（目录定义）、`video-source.js` / `ai-demo.js`（资产登记）、任何 executor。

### 9.2 测试文件

| 文件 | 修改内容 |
|---|---|
| `ai-launch-master/tests/p11-collect-asset-references.test.js` | ① 翻转 G3（§5.1）；② 新增 T1–T8、T10–T12 共 **11 条**；③ 既有 22 条原样保留 |
| `ai-launch-master/tests/p03-final-video-cleanup-gate.test.js` | 新增 T9a、T9b 共 **2 条**（独立 describe 块）；既有断言全部不动 |

⇒ **新增测试共 12 条**（T1–T12），分布在 2 个测试文件。

### 9.3 实施边界（硬约束）

| # | 约束 |
|---|---|
| B-1 | 缺口 A 实施**必须先于** P1-2 与 P2-1 |
| B-2 | 缺口 B **不实施**；G2 用例保持现状断言 |
| B-3 | O-1 / O-2 / O-3 **不修改**；其 P1-2 解锁门槛（§7.6）独立跟踪 |
| B-4 | P1-1 / P0-2 / P0-3 **不返工、不回退** |
| B-5 | 四字段契约 **完全不变** |
| B-6 | 不做数据库迁移、不改写历史数据、不清洗 |
| B-7 | 不修改任何写入路径 |
| B-8 | 不修改 P0-2 删除侧、P0-3 闸门、任何清理调用方 |
| B-9 | 不修改文件名白名单、受管根目录、目录定义 |
| B-10 | 不得为让测试通过而修改 P0-2 或提前实施 P2-1 |
| B-11 | 不得声称 P0-2 删除侧已能识别全部 plan 引用 |

---

## 十、验收标准（GPT §4.6）

| # | 验收项 | 通过条件 | 证据来源 |
|---|---|---|---|
| V-1 | 原缺陷用例从失败翻转为通过 | G3 在修复前**失败**（红灯记录），修复后**通过** | 实施报告记录红灯→绿灯两次执行 |
| V-2 | 新增测试全部通过 | T1–T12 共 **12 条**全部通过 | 实施报告记录执行命令与计数 |
| V-3 | 原 P1-1 23 条测试全部通过 | **23/23**（含翻转后的 G3） | `npx vitest run tests/p11-collect-asset-references.test.js` |
| V-4 | P0-1 / P0-2 / P0-3 相关测试全部通过 | `p03-final-video-cleanup-gate.test.js`、`p02-delete-side-fail-open.test.js`、`plan-video-lifecycle.test.js` 全部通过 | 同上 |
| V-5 | 实施报告声明的相关回归集合全部通过 | 与上一轮基线一致（如 233 条集合） | 实施报告记录命令、退出码、计数 |
| V-6 | 全量测试失败数量及清单与既有基线对比 | 失败文件数与用例数 **不高于**既有基线（基线：11 文件 / 65 用例失败），且**失败清单逐条比对**，**不得把历史失败冒充新增回归** | 实施报告附全量执行结果 + 与基线的逐条差异表 |
| V-7 | `sourcesComplete` 四字段契约完全不变 | `{ references, unconfirmed, error, sourcesComplete }` 四键恒在、类型稳定；`sourcesComplete` 计算式未改 | A1 / A2 既有用例 + 代码 diff 复核 |
| V-8 | P0-2 三处修复与 P0-3 `skippedReasons` 透传保持不变 | `main.js` 的 `_collectVideoMappingOwners`（`:2620`）/ 删除侧判定（`:2859`）/ 自身映射读取（`:2790`）/ `skippedReasons`（`:6352`）**逐字未改** | `main.js` SHA-256 与本轮基线 `7FC032E0...` **完全一致** |
| V-9 | 无未授权文件修改 | 生产改动仅 `store.js`；测试改动仅两个指定文件；其余文件 SHA 不变 | 实施报告的文件级 SHA 对照表 |
| V-10 | Git 工作区完整性通过 | 无 Git 写操作；staged=0；tracked_mod 数量与基线一致；diff 仅含授权文件 | 实施报告的 Git 只读证据 |

**V-6 的补充要求**：既有基线为「11 个文件 / 65 条用例失败」（Node v24.21.0 ABI 137 与项目内 `better-sqlite3` 不匹配 ⇒ `store.js` 初始化落到 `mode='error'`）。实施时必须：

1. 先复测**实施前**的全量基线（本轮修订时实测：11 文件 / 65 用例失败，3640 用例中 3571 通过 / 65 失败 / 4 跳过）；
2. 实施后复测全量；
3. 逐条比对失败清单，**只允许**失败集合**不增不减**；任何新增失败必须归因并修复。

---

## 十一、未解决问题与需 GPT 进一步裁定的事项

### 11.1 需 GPT 裁定（本轮无法自行决定）

| # | 事项 | 背景 | 本报告的建议 | 需裁定的理由 |
|---|---|---|---|---|
| **Q-1** | 是否**授权实施**本细案（三处 norm + 12 条测试） | GPT §2.1 已「原则批准」，但**未发布实施授权命令** | **建议授权** | 本轮是细案修订，明确不是实施授权 |
| **Q-2** | 缺口 A 实施的**强制时序**（先于 P1-2 / P2-1） | GPT §2.5 已明确「必须先于」 | 维持 GPT 裁定，实施报告须显式声明 | 实施报告需写入门禁 |
| **Q-3** | O-1/O-2/O-3 三个专项只读分析的**立项与执行授权** | GPT §2.4 第 3 款要求「必须分别安排专项只读分析」 | **建议按 §7.5 的三个编号分别立项** | 属新增任务，需授权 |
| **Q-4** | active 来源的**未来扩展护栏**：是否需要在 stashInternalAsset 侧增加「文件名不得含首尾空白」的写入侧守卫 | 本轮已确证当前四类 active 路径均为机器生成名；但未来新增允许用户自定义文件名的写入路径时，trim 会影响其身份 | **建议列为独立待办**，**不在本次缺口 A 范围内实施** | 属新增写入侧校验，超出缺口 A 范围 |
| **Q-5** | 历史库中 plan_stages.copy 是否存在带空白的历史行，以及**是否需要一次性清洗** | GPT §2.5「历史数据库暂不清洗；后续另行只读统计并由 GPT 裁定」 | **建议先只读统计再定**；倾向**不清洗**，靠方案 A 在读取侧兼容 | 涉及生产数据读写 |
| **Q-6** | pubs.video_path 落列后的**写入侧口径**（是否 trim） | 与 plan 源保持同一口径，否则制造新的存储侧不一致 | **建议写入侧 trim** | 属 P1-2 任务书内容 |

### 11.2 本轮无法验证、需后续只读统计确认的事项

| # | 待确认项 | 验证方法 | 门槛 |
|---|---|---|---|
| R-1 | 生产库 plan_stages.copy 是否存在带首/尾空白/Tab/换行的值 | 只读 SQL：扫描 copy 列以空格/Tab 开头或结尾的行 | 关联 Q-5 |
| R-2 | plan_stages.copy 列有无 JSON 解析失败行 | 只读扫描逐行 JSON.parse 并统计异常数 | O-2 专项（G-3） |
| R-3 | plan_stages.platforms 为空但 copy 仍有 videoPath 的行数 | 只读 SQL：统计 platforms 为空/null 的行 | O-3 专项（G-4） |
| R-4 | settings_kv 中 finalVideo 前缀键下 v 为空串的行数 | 只读 SQL：统计该前缀下 v 为空/null 的行 | O-1 专项（G-2） |

### 11.3 已解决、无需裁定的确认事项

| # | 事项 | 结论 |
|---|---|---|
| S-1 | 三处 norm 是否处理**任意外部路径** | **否**（§4.3.5） |
| S-2 | 本次修复是否扩展到任意外部资产路径或用户自由命名文件 | **否**（§4.3.6） |
| S-3 | exportMp4 的用户命名产物是否进入 active 来源 | **否**（§4.3.4） |
| S-4 | 是否需要修改文件名白名单或扩大受管路径范围 | **否**（§4.6.1 列明「不得触碰」清单） |
| S-5 | 是否触碰冻结契约 | **否**（§4.2） |
| S-6 | 是否需要数据库迁移 | **否**（§8.1） |
| S-7 | 是否需要修改写入路径 | **否**（§4.4） |
| S-8 | 是否需要修改 P0-2 / P0-3 | **否**（§4.5 / §6） |
| S-9 | 是否需要新增生产文件 | **否**（§9.1） |
| S-10 | 原 T10 的处置 | **移除**，替换为 T9a / T9b（§5.3） |

---

## 十二、工作区只读证明

### 12.1 本轮结束时的 Git 状态（实测）

| 项 | 值 |
|---|---|
| branch | main |
| HEAD | 36be47fffa854e97b964e760eb1a697ccad51094 |
| git status --short | **54** 行（基线 53 + 本报告） |
| git status --short -uall | **249** 行（基线 248 + 本报告） |
| staged | **0** |
| tracked modifications | **8**（与基线一致） |
| untracked | **241**（基线 240 + 本报告） |

### 12.2 生产与测试文件 SHA-256 未变证明

| 文件 | SHA-256 | 与本轮开始时 |
|---|---|---|
| electron/store.js | 0331E874226917D9FF11487824126C8D2311EF133A1F1C5163A7EA4153015D15 | **一致** |
| electron/main.js | 7FC032E0B6E9BD09F9D7924693B220B369900711CF1F219538CC0F34BC12C894 | **一致** |
| tests/p11-collect-asset-references.test.js | 21ABA72ACC107D9D5358EB2E7812706C1C1698FF2B47188E76F5EE543A38971E | **一致** |
| tests/p02-delete-side-fail-open.test.js | 126C750B29EEFD324EA93B2F185111B88EC6B9896571ECDD4FF2BF74A5650DAA | **一致** |
| tests/p03-final-video-cleanup-gate.test.js | C0FD2DAA7DA464C07321778F88A85E38FACCE4A073AB53E0721B08197C0DFECC | **一致** |
| tests/plan-video-lifecycle.test.js | B735A9BD0F64D98DD1DA08A1768AAA2D4C923CC4AE2578D3D678D65B0CBBA9EC | **一致** |

### 12.3 本轮执行的操作清单（全部只读）

| 类别 | 操作 |
|---|---|
| Git 只读 | rev-parse（branch/HEAD）、status（两种）、diff --cached --name-only、diff --name-only、ls-files --others --exclude-standard |
| 文件只读 | read（store.js / main.js / video-source.js / ai-demo.js / paths.js / video-temp-cleanup.js / 各测试文件）、grep（只读搜索） |
| 哈希 | Get-FileHash -Algorithm SHA256（只读） |
| 隔离实验 | %TEMP%\gapA_20260912\probe6.js（**工作区之外**，新增文件，非工作区文件）；验证 active 来源命名规则 |
| 新增文件 | 本报告 Reports/ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md |

### 12.4 安全边界遵守情况

| 边界 | 遵守 |
|---|---|
| 未修改生产代码 | 是 |
| 未修改测试代码 | 是 |
| 未修改 P0-2 / P0-3 / P1-1 既有实现 | 是 |
| 未修改冻结契约 | 是 |
| 未实施 O-1/O-2/O-3 或缺口 B | 是 |
| 未开始 P1-2 或 P2-1 | 是 |
| 未执行任何真实删除 / 转移 / 自动清理 | 是 |
| 未执行 Git 写操作 | 是（仅 rev-parse / status / diff / ls-files） |
| 未覆盖 / 删除 / 移动 / 重命名任何现有工作区文件 | 是 |
| 未通过浏览器文件系统 API 或系统文件选择器绕行 | 是 |

---

## 十三、结论

本轮为**窄范围实施细案修订**，未实施任何代码修改。

修订后的细案要点：

1. **生产修改范围不变且已精确定位**：仅 electron/store.js 的三处 norm（:3500 / :3607 / :3758），各加一处 .trim()，共 3 行代码 + 约 4 行注释。
2. **GPT §2.2 的「任意外部路径」顾虑已核查完毕**：三处 norm 均**不处理任意外部用户路径** —— mapping / plan 是受管成品路径；active 来源的四类 filePath 全部为机器生成名（va-<hex> / <hex> / final-<stamp>）；唯一边界例外 exportMp4 的用户命名转码产物**从不进入 _internalStore**，因而不进入任何来源。
3. **不单凭白名单宣称无风险**：明确区分「FINAL_VIDEO_PATTERN 只覆盖 <userData>/temp/videos/final/>」与「其余受管目录靠命名代码本身保证」，并登记未来扩展的重新评估义务（Q-4）。
4. **测试范围已按 GPT §2.3 修正**：原 T10 移除；新增 T9a（枚举识别 + 文件保留）与 T9b（闸门语义）；并在细案中**显式声明 P0-2 删除侧仍看不到 plan 引用**（P2-1 收敛后才可能具备）。
5. **既有缺陷钉住用例已精确定位**：是 tests/p11-collect-asset-references.test.js:446-457 的 **G3**（**G2 是缺口 B，不动**）。
6. **O-1/O-2/O-3 独立成章**：逐项给出位置、已知行为、可能遗漏的引用类型、当前证据状态、后续核查清单、P1-2 解锁前必须得到的结论，并安排三个独立专项。
7. **兼容性与边界清晰**：不迁移、不改写、不清洗；trim 只发生在引用匹配规范化逻辑；额外命中方向是**增加保护**。

**待 GPT 审查并发布单独的实施授权命令。** 本报告不构成实施授权，不得据此自行开始生产代码实施。

---

## 十四、只读声明

本轮为**细案修订**，全程只读：

- 未修改任何生产代码、测试代码、设计文档或既有报告；
- 未修改 P0-2、P0-3、P1-1 既有实现；
- 未修改冻结契约；
- 未实施 O-1 / O-2 / O-3，未实施缺口 B；
- 未开始 P1-2 或 P2-1；
- 未执行任何真实删除、转移或自动清理；
- 未执行任何 Git 写操作；
- 未覆盖 / 删除 / 移动 / 重命名任何现有工作区文件；
- 未通过浏览器文件系统 API 或系统文件选择器绕行项目文件操作。

**唯一新增文件**：本报告 Reports/ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md。

**本轮完成后立即暂停**，等待 GPT 根会话审查并发布单独的实施授权命令。


