# ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-AUTH-001

**P1-1 缺口 A 方案 A 窄范围实施报告**

| 项 | 值 |
|---|---|
| 专项编号 | ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-AUTH-001 |
| 授权依据 | `ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-AUTH-001`（GPT 根会话正式授权） |
| 设计依据 | `ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-PLAN-REVISION-001.md` + `-002.md` |
| 实际执行日期 | **2026-12-09** |
| 平台 | win32 / Node v24.21.0 |
| 实施结论 | **完成并通过验收** |

---

## 零、结论摘要

| 项 | 结果 |
|---|---|
| 生产修改 | **仅 `electron/store.js`**，3 处 `norm` 各加 `.trim()` + 1 处注释更新 |
| 测试修改 | **2 个文件**：p11（新增 10 条 + 翻转 G3 1 条）、p03（新增 2 条） |
| 新增独立测试总数 | **恰为 12 条**（p11 10 + p03 2） |
| G3 红灯 → 绿灯 | **已验证**（修复前 1 failed / 22 passed → 修复后 33/33） |
| 相关回归 | **268 passed**（8 个相关测试文件，exit 0） |
| 全量失败集合 | **75 条，与实施前基线逐条一致（DIFF_COUNT=0）** |
| 未授权文件 SHA | **全部逐字未变**（含 `main.js` / `video-temp-cleanup.js` / `paths.js`） |
| staged | **0** |
| Git 写操作 | **无** |
| 实施前基线 HEAD | `36be47fffa854e97b964e760eb1a697ccad51094` —— 与授权书预期**完全一致** |

---

## 一、实施前后 Git 状态与 HEAD

| 项 | 实施前 | 实施后 | 变化 |
|---|---|---|---|
| branch | `main` | `main` | 无 |
| HEAD | `36be47fffa854e97b964e760eb1a697ccad51094` | `36be47fffa854e97b964e760eb1a697ccad51094` | **无** |
| `git status --short` | 56 行 | 56 行 | 无 |
| `git status --short -uall` | 251 行 | 265 行 | **+14**（测试副作用，见 §9.3） |
| staged 文件数 | 0 | **0** | 无 |
| tracked modifications | 8 | **8** | 无（同一批文件） |
| untracked 文件数 | 243 | 257 | **+14**（同上） |

> **HEAD 与授权书预期值一致** ⇒ 未出现基线漂移，无需暂停。

### 1.1 tracked modifications 明细（实施前后**同一组 8 个文件**）

| 文件 | 实施前 | 实施后 | 说明 |
|---|---|---|---|
| `ai-launch-master/electron/store.js` | 已修改 | **已修改（本轮授权改动）** | SHA 变化 |
| `ai-launch-master/electron/main.js` | 已修改 | 已修改（**SHA 未变**） | P0-2/P0-3 既有工作区改动 |
| `ai-launch-master/electron/video-temp-cleanup.js` | 已修改 | 已修改（**SHA 未变**） | P0-3 既有工作区改动 |
| `ai-launch-master/tests/plan-video-lifecycle.test.js` | 已修改 | 已修改（**SHA 未变**） | 既有工作区改动 |
| `ai-launch-master/tests/pubs-changed-notification.test.js` | 已修改 | 已修改（**SHA 未变**） | 既有工作区改动 |
| `ai-launch-master/tests/store-json.test.js` | 已修改 | 已修改（**SHA 未变**） | 既有工作区改动 |
| `ai-launch-master/tests/store.test.js` | 已修改 | 已修改（**SHA 未变**） | 既有工作区改动 |
| `ai-launch-master/tests/video-temp-cleanup.test.js` | 已修改 | 已修改（**SHA 未变**） | 既有工作区改动 |

⇒ **tracked modifications 数量与文件集合均未变**；三个授权文件中的两个测试文件在本工作区本就未被 Git 跟踪（untracked），本轮只修改了它们。

---

## 二、三个授权文件的修改前后 SHA

| 文件 | 实施前 SHA-256 | 实施后 SHA-256 | 变化 |
|---|---|---|---|
| `electron/store.js` | `0331E874226917D9FF11487824126C8D2311EF133A1F1C5163A7EA4153015D15` | `329B8AF4E03B6CB5FA82CA67FEAD46BD4054270A3FF4D5047778629F2CE4EA57` | **已改** |
| `tests/p11-collect-asset-references.test.js` | `21ABA72ACC107D9D5358EB2E7812706C1C1698FF2B47188E76F5EE543A38971E` | `F5FE55030F3DCD00CCE6F8A7C8896E3F2EDE8C0BFB6659E6537EF2A544C97D0B` | **已改** |
| `tests/p03-final-video-cleanup-gate.test.js` | `C0FD2DAA7DA464C07321778F88A85E38FACCE4A073AB53E0721B08197C0DFECC` | `9C2CAFC44D43B1E6E35CC5378F8E7BC4AD87A11511E37103DE2CF5B3FD254152` | **已改** |

### 2.1 改动边界的**可复核证明**

本轮采用「**逆向重建 + SHA 比对**」证明改动边界：对每个授权文件，**只逆转本轮已授权的编辑**（三处 `.trim()`、注释更新、G3 翻转、删除追加块），重建出的文件必须与实施前 SHA **逐字一致**。

| 文件 | 重建后 SHA | 实施前 SHA | 逐字一致 |
|---|---|---|---|
| `store.js` | `0331E874…15D15` | `0331E874…15D15` | **是** |
| `p11-collect-asset-references.test.js` | `21ABA72A…38971E` | `21ABA72A…38971E` | **是** |
| `p03-final-video-cleanup-gate.test.js` | `C0FD2DAA…C0DFECC` | `C0FD2DAA…C0DFECC` | **是** |

⇒ **本轮对这三个文件的改动完全落在授权范围内，无任何附带改动。**

---

## 三、精确 diff

### 3.1 `electron/store.js`（3 行代码 + 1 处注释）

~~~
@@ -3499,7 +3499,7 @@ class Store {
~~~
~~~
     // 路径规范化：解析成绝对路径；Windows 下不区分大小写
~~~
~~~
     const norm = function (p) {
~~~
~~~
       try {
~~~
~~~
-        const r = path.resolve(String(p || ''));
~~~
~~~
+        const r = path.resolve(String(p || '').trim());
~~~
~~~
         return process.platform === 'win32' ? r.toLowerCase() : r;
~~~
~~~
       } catch (_e) { return ''; }
~~~
~~~
     };
~~~
~~~
@@ -3598,15 +3598,17 @@ class Store {
~~~
~~~
-  //   ★ 已知遗留缺陷（本轮授权范围外，**仅记录不修**）：
~~~
~~~
-  //     · 缺口 A：计划来源的 norm 不做 trim ⇒ 存储值带首/尾空格时退化为 cwd 相对路径，
~~~
~~~
-  //       该条计划引用会被**静默漏检**。
~~~
~~~
+  //   ★ 缺口 A **已修复**（方案 A）：三处 norm（_collectPlanVideoReferences / collectAssetReferences /
~~~
~~~
+  //     assessFinalVideoCleanup）的**存储侧**值统一先 trim 再 path.resolve ⇒ 与入参侧口径一致。
~~~
~~~
+  //     修复前：存储值带首/尾空格时退化为 cwd 相对路径 ⇒ 该条计划引用会被**静默漏检**
~~~
~~~
+  //     （查询成功、unconfirmed=false、error 为空 ⇒ 「来源成功但结果不完整」）。
~~~
~~~
+  //   ★ 仍存在的遗留缺陷（**本轮不修**）：
~~~
~~~
   //     · 缺口 B：path.resolve('') === cwd ⇒ 空路径守卫不生效。
~~~
~~~
@@ -3757,7 +3759,7 @@ class Store {
~~~
~~~
-        const r = path.resolve(String(p || ''));
~~~
~~~
+        const r = path.resolve(String(p || '').trim());
~~~

**三处 `norm` 的位置确认**（实施后行号）：

| 函数 | 行号 | 状态 |
|---|---|---|
| `_collectPlanVideoReferences` | **3502** | 已加 `.trim()` |
| `collectAssetReferences` | **3609** | 已加 `.trim()` |
| `assessFinalVideoCleanup` | **3760** | 已加 `.trim()` |

**CRLF 行尾保持**：实施后 `store.js` 含 4043 处 CRLF、0 处裸 LF ⇒ 与原文件一致，未发生行尾格式变更。

### 3.2 `tests/p11-collect-asset-references.test.js`（+230 / −3）

~~~
@@ -445,15 +445,22 @@ describe('P1-1 · G 路径规范化边界与已知遗留缺陷', () => {
~~~
~~~
-  it('G3. 【已知遗留缺陷 A · 本轮仅记录不修】存储的 videoPath 带首尾空格时引用被静默漏检', () => {
~~~
~~~
+  it('G3. 【缺口 A 已修复】存储的 videoPath 带首尾空格时引用必须被正确发现', () => {
~~~
~~~
@@ -474,3 +481,223 @@ describe('P1-1 · H JSON 兜底分支', () => {
~~~
~~~
+  // 新增 describe('缺口 A 修复专项 · 存储侧空白路径引用识别')：T1–T8、T11、T12（10 条）
~~~

### 3.3 `tests/p03-final-video-cleanup-gate.test.js`（+91 / −0）

~~~
@@ -339,0 +340,91 @@
~~~
~~~
+  // 新增 describe('缺口 A 修复专项 · P0-3 闸门与引用识别')：T9a、T9b（2 条）
~~~

---

## 四、G3 红灯与绿灯输出

### 4.1 红灯（**先翻转 G3 预期，生产代码未改**）

执行顺序（严格按授权书 §3.1）：

1. 翻转 `tests/p11-collect-asset-references.test.js` 的 G3 断言（**仅测试文件**）；
2. 运行 `npx vitest run tests/p11-collect-asset-references.test.js`（**`electron/store.js` 尚未修改**）；
3. 记录失败输出。

~~~
cd C:/workspace/rokit/ai-launch-master
~~~
~~~
npx vitest run tests/p11-collect-asset-references.test.js
~~~
~~~

~~~
~~~
  × P1-1 · G 路径规范化边界与已知遗留缺陷 > G3. 【缺口 A 已修复】存储的 videoPath 带首尾空格时引用必须被正确发现 156ms
~~~
~~~
    → expected [] to have a length of 1 but got +0
~~~
~~~

~~~
~~~
 FAIL  tests/p11-collect-asset-references.test.js > P1-1 · G 路径规范化边界与已知遗留缺陷 > G3. …
~~~
~~~
AssertionError: expected [] to have a length of 1 but got +0
~~~
~~~
- Expected
~~~
~~~
+ Received
~~~
~~~

~~~
~~~
 Test Files  1 failed (1)
~~~
~~~
      Tests  1 failed | 22 passed (23)
~~~
~~~
  退出码 1
~~~

**失败原因核实**：失败信息为「expected `[]` to have a length of 1」⇒ plan 引用**未被发现**；且 `unconfirmed=false`、`error=''` ⇒ 正是「查询成功但结果不完整」的静默漏检形态。**与缺口 A 的根因完全吻合，不是其它原因。**

> 红灯期间**未修改任何生产逻辑、测试辅助函数或 mock 结果** —— 生产代码此刻仍是实施前 SHA `0331E874…`。

### 4.2 绿灯（修改三处 `norm` 之后）

~~~
cd C:/workspace/rokit/ai-launch-master
~~~
~~~
npx vitest run tests/p11-collect-asset-references.test.js tests/p03-final-video-cleanup-gate.test.js
~~~
~~~

~~~
~~~
 ✓ tests/p03-final-video-cleanup-gate.test.js (16 tests) 1267ms
~~~
~~~
 ✓ tests/p11-collect-asset-references.test.js (33 tests) 3106ms
~~~
~~~

~~~
~~~
 Test Files  2 passed (2)
~~~
~~~
      Tests  37 passed (37)
~~~
~~~
  退出码 0
~~~

### 4.3 新增测试的「反向有效性」验证（**修复前必须失败**）

为证明 12 条新增测试**确实检测**本次修复（而非恒真断言），临时把三处 `.trim()` 回退（生产代码仅此一处临时改动，随即从备份还原）：

~~~
  FAIL  … > G3. 【缺口 A 已修复】存储的 videoPath 带首尾空格时引用必须被正确发现
~~~
~~~
  FAIL  … > T1. 存储侧带首空格时 plan 引用必须被正确发现（身份字段精确匹配）
~~~
~~~
  FAIL  … > T2. 存储侧带尾空格时 plan 引用必须被正确发现
~~~
~~~
  FAIL  … > T3. 存储侧带首尾空格时 plan 引用必须被正确发现
~~~
~~~
  FAIL  … > T4. 存储侧带 Tab 前缀时 plan 引用必须被正确发现
~~~
~~~
  FAIL  … > T5. 存储侧带换行前缀时 plan 引用必须被正确发现
~~~
~~~
  FAIL  … > T6. mapping 源存储值带首空格时 mapping 引用必须被正确发现
~~~
~~~
  FAIL  … > T7. setPlanStageVideoReference 写入带空格值后必须可被枚举到（写入侧不 trim 的边界）
~~~
~~~
  FAIL  … > T8. assessFinalVideoCleanup 不得给出「无未完成计划引用」的错误零引用结论
~~~
~~~

~~~
~~~
  Tests  9 failed | 24 passed (33)
~~~

| 项 | 结果 |
|---|---|
| 修复前失败 | **9 条**（G3 + T1–T8） |
| 修复前通过 | 24 条（含 **T11、T12** —— 它们是**回归护栏**，理应在两种状态下都通过） |
| 还原后 | `store.js` SHA 恢复为 `329B8AF4…`（与实施后完全一致） |

⇒ **T1–T8 确为本次修复的检测器**；T11/T12 确为不依赖修复的回归护栏。

---

## 五、12 条新增测试：编号、分布、执行命令与结果

### 5.1 分布

| 文件 | 新增编号 | 条数 |
|---|---|---|
| `tests/p11-collect-asset-references.test.js` | T1、T2、T3、T4、T5、T6、T7、T8、T11、T12 | **10** |
| `tests/p03-final-video-cleanup-gate.test.js` | T9a、T9b | **2** |
| | **合计** | **12** |
| `tests/p11-collect-asset-references.test.js` | G3（翻转，**不计入新增**） | 1 |

### 5.2 执行命令与结果

~~~
cd C:/workspace/rokit/ai-launch-master
~~~
~~~
npx vitest run tests/p11-collect-asset-references.test.js
~~~
~~~
  ✓ tests/p11-collect-asset-references.test.js (33 tests) 3106ms
~~~
~~~
  Test Files  1 passed (1)   Tests  33 passed (33)   退出码 0
~~~
~~~

~~~
~~~
npx vitest run tests/p03-final-video-cleanup-gate.test.js
~~~
~~~
  ✓ tests/p03-final-video-cleanup-gate.test.js (16 tests) 1267ms
~~~
~~~
  Test Files  1 passed (1)   Tests  16 passed (16)   退出码 0
~~~

| 验收项 | 预期 | 实测 |
|---|---|---|
| 新增独立测试恰为 12 条 | 12 | **12** |
| 全部通过 | 12/12 | **12/12** |
| 原 P1-1 23 条全部通过 | 23/23 | **23/23**（p11 文件共 33 条 = 23 既有 + 10 新增） |
| p03 文件既有 14 条不受影响 | 14/14 | **14/14**（p03 文件共 16 条 = 14 既有 + 2 新增） |

### 5.3 逐条测试目标与关键断言

| # | 文件 | 测试目标 | 关键断言 |
|---|---|---|---|
| T1 | p11 | 存储侧**首空格** → plan 引用被发现 | 恰好 1 条；`workId='w1'`、`stageId='ps_a'`、`platformId='github'`、`taskId='pt_ps_a_github'`（**精确 ID**）；`unconfirmed=false`；`error=''`；`sourcesComplete=false` |
| T2 | p11 | 存储侧**尾空格** | 恰好 1 条；`stageId='ps_b'`；`taskId='pt_ps_b_github'` |
| T3 | p11 | 存储侧**首尾空格** | 恰好 1 条；`stageId='ps_c'`；`taskId='pt_ps_c_github'` |
| T4 | p11 | 存储侧 **Tab 前缀** | 恰好 1 条；`stageId='ps_d'`；`taskId='pt_ps_d_github'` |
| T5 | p11 | 存储侧**换行前缀** | 恰好 1 条；`stageId='ps_e'`；`taskId='pt_ps_e_github'` |
| T6 | p11 | **mapping 源**存储侧首空格 | mapping 恰好 1 条；`workId='w1'` |
| T7 | p11 | **写入侧不 trim**的公开 IPC 边界 | `setPlanStageVideoReference` 写入 `'  '+T` 后枚举到恰好 1 条；`taskId='pt_ps_f_github'` |
| T8 | p11 | **判定侧**不得给出错误零引用结论 | `reason === '仍被未完成计划引用'`；`reason` 不再匹配「不再是作品最新视频且无未完成计划引用」；`eligible === false`；`referenceSourcesComplete === true` |
| T11 | p11 | 不同路径表示**不产生额外引用** | 大写变体 / 双分隔符变体各查一次，每次**恰好 1 条** |
| T12 | p11 | **既有语义不被破坏** + **正常无空白路径对照** | ① 正常路径恰好 1 条 + 四字段；② 缺口 B 现状钉住（空路径 ⇒ `error=''`/`unconfirmed=false`/`references=[]`）；③ 任务行缺失 ⇒ `unconfirmed=true` + `status='unknown'` + `taskId=''`；④ 大小写命中；⑤ 双分隔符命中 |
| T9a | p03 | **两阶段**：引用发现 + 清理保护 | 见 §6 |
| T9b | p03 | **独立验证**闸门机制 | 见 §7 |

---

## 六、T9a 两阶段分别的实际断言与输出

### 6.1 第一阶段：引用发现的**直接证据**

**执行环境**：真实 Store（`H.loadStoreFresh(false)` 加载真实 `electron/store.js`）+ **真 SQLite 临时数据库**（`H.makeTmpDir()`）+ 真 `savePlanStages` + 真 `collectAssetReferences`。

**输入**：存储侧写入**带首空格**的 plan 视频路径 `'  ' + f`；查询入参为**无空格**的真实路径 `f`。

~~~
// —— 第一阶段：引用发现的直接证据 ——
~~~
~~~
const res = store.collectAssetReferences(f);
~~~
~~~
const planHit = res.references.filter(function (r) { return r.source === 'plan'; });
~~~
~~~
// ★ 恰好 1 条：不多（重复）不少（漏检）
~~~
~~~
expect(planHit).toHaveLength(1);
~~~
~~~
// ★ 身份字段与测试数据中的预期**精确**比较（不用 not.toBe('') 之类的弱断言）
~~~
~~~
expect(planHit[0].workId).toBe('w1');
~~~
~~~
expect(planHit[0].stageId).toBe('ps_a');
~~~
~~~
expect(planHit[0].platformId).toBe('github');
~~~
~~~
expect(planHit[0].taskId).toBe('pt_ps_a_github');   // ← 确定性 ID，精确比较
~~~
~~~
expect(planHit[0].status).toBe('pending');
~~~
~~~
expect(res.unconfirmed).toBe(false);
~~~
~~~
expect(res.error).toBe('');
~~~
~~~
expect(res.sourcesComplete).toBe(false);
~~~
~~~
const verdict = store.assessFinalVideoCleanup(f, { managed: true });
~~~
~~~
expect(verdict.eligible).toBe(false);
~~~
~~~
expect(verdict.reason).toBe('仍被未完成计划引用');
~~~

**实测输出**（隔离脚本 `probe_t9.js`，真实生产函数）：
~~~
[阶段1] plan 引用条数 = 1
~~~
~~~
[阶段1] 引用详情 = [{"source":"plan","workId":"w1","stageId":"ps_a","platformId":"github","taskId":"pt_ps_a_github","status":"pending"}]
~~~
~~~
[阶段1] unconfirmed = false | error = "" | sourcesComplete = false
~~~
~~~
[阶段1] assess reason = "仍被未完成计划引用" | eligible = false | rSC = true
~~~

> **`taskId` 的确定性来源**：生产 `_planTaskId(stageId, platformId)` 返回 `'pt_' + stageId + '_' + platformId`（`store.js`）。因此 T9a/T1–T8 可用**确切 ID** 精确比较，满足授权书「不得只使用 `not.toBe('')`」的要求。

### 6.2 第二阶段：自动清理保护

**沿用第一阶段的同一 Store 实例与同一数据库**（未重建、未换库），真临时文件，真清理函数：
~~~
// —— 第二阶段：自动清理保护 ——
~~~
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
const mine = r.skippedDetails.filter(function (s) { return s.path === f; });
~~~
~~~
expect(mine).toHaveLength(1);
~~~
~~~
expect(mine[0].reason).toBeTruthy();
~~~
~~~
// ★ 实测确认：本场景的跳过原因来自「引用被识别」（不是仅靠闸门兜底）
~~~
~~~
expect(mine[0].reason).toBe('仍被未完成计划引用');
~~~

**实测输出**：
~~~
[阶段2] removedCount = 0 | exists = true
~~~
~~~
[阶段2] skippedDetails = [
~~~
~~~
  {
~~~
~~~
    "path": "...\\temp\\videos\\final\\final-t9.mp4",
~~~
~~~
    "reason": "仍被未完成计划引用"
~~~
~~~
  }
~~~
~~~
]
~~~

### 6.3 两阶段证据分离声明（授权书要求）

| 阶段 | 证明什么 | **不**证明什么 |
|---|---|---|
| 第一阶段 | 存储侧带空白的 plan 引用**确实被 `collectAssetReferences` 发现**，身份字段精确匹配 | 不证明任何删除/保留行为 |
| 第二阶段 | 在引用已确认存在的前提下，自动清理链路**没有删除**该文件，且给出可观测的跳过原因 | **不单独证明**引用发现成功 |

**能力边界声明（必须随报告一并阅读）**：

> **P1-1 阶段 `sourcesComplete` 恒为 `false`**（`pubs` 未落列 + `active` 未接线）⇒ P0-3 闸门会**独立**拦截并保留任何候选文件。
> 
> 因此 T9a 的「文件保留」结果**本身不能**证明 plan 引用已被识别 —— 该结论**必须**由第一阶段的引用断言直接给出。
> 
> 本次实测进一步显示：T9a 场景的跳过原因是 **`'仍被未完成计划引用'`**（来自 `assessFinalVideoCleanup` 的 `eligible=false` 分支，即**引用被识别**直接导致），**而非** T9b 的 `'…；引用来源不完整，保留'`（闸门拦截）。这比授权书预期的「T9a 靠闸门兜底」**更强**：T9a 的保留是由**引用识别**直接造成的。

---

## 七、T9b 的实际闸门原因证据

**执行环境**：**无任何引用**的隔离库（真 Store + 真 SQLite 临时库，未创建任何计划阶段）+ 真临时文件 + 真清理函数。

~~~
// 不传 gateEnabled ⇒ 默认开启（video-temp-cleanup.js:142 `opts.gateEnabled !== false`）
~~~
~~~
const verdict = store.assessFinalVideoCleanup(f, { managed: true });
~~~
~~~
expect(verdict.eligible).toBe(true);        // 无引用 ⇒ 判定为「可删除」
~~~
~~~
expect(verdict.referenceSourcesComplete).toBe(false);   // 但来源不完整 ⇒ 闸门必须拦住
~~~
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
const mine = r.skippedDetails.filter(function (s) { return s.path === f; });
~~~
~~~
expect(mine).toHaveLength(1);
~~~
~~~
expect(mine[0].reason).toContain('引用来源不完整');
~~~

**实测输出**：
~~~
assess: eligible = true | rSC = false | reason = "不再是作品最新视频且无未完成计划引用"
~~~
~~~
removedCount = 0
~~~
~~~
skippedDetails = [
~~~
~~~
  {
~~~
~~~
    "path": "...\\final-t9b.mp4",
~~~
~~~
    "reason": "不再是作品最新视频且无未完成计划引用；引用来源不完整，保留"
~~~
~~~
  }
~~~
~~~
]
~~~

**闸门原因核对**：跳过原因含 **`'引用来源不完整'`** 片段 ⇒ 确认来自 P0-3 闸门（`video-temp-cleanup.js:204` `if (gateEnabled && verdict.referenceSourcesComplete !== true)`）的拦截，**不是**其它保护条件（不是「仍是作品最新视频」，也不是「仍被未完成计划引用」）。

**T9a 与 T9b 的独立性**：二者是两个独立 `it()`；库状态不同（T9a 有带空白的 plan 引用 / T9b 无任何引用）；断言无重叠；**T9a 的保留原因（引用识别）与 T9b 的保留原因（闸门拦截）实测为不同字符串**。

---

## 八、相关回归集合

~~~
cd C:/workspace/rokit/ai-launch-master
~~~
~~~
npx vitest run tests/p11-collect-asset-references.test.js tests/p03-final-video-cleanup-gate.test.js \
~~~
~~~
                tests/plan-video-lifecycle.test.js tests/p02-delete-side-fail-open.test.js \
~~~
~~~
                tests/video-temp-cleanup.test.js tests/video-cache-cleanup.test.js \
~~~
~~~
                tests/work-video-reclaim.test.js tests/pubs-survive-work-delete.test.js
~~~
~~~

~~~
~~~
 Test Files  8 passed (8)
~~~
~~~
      Tests  268 passed (268)
~~~
~~~
  退出码 0
~~~

| 测试文件 | 覆盖的既有能力 | 结果 |
|---|---|---|
| `p11-collect-asset-references.test.js` | P1-1 统一引用枚举入口（23 条既有 + 10 条新增） | 通过 |
| `p03-final-video-cleanup-gate.test.js` | P0-3 自动清理闸门（14 条既有 + 2 条新增） | 通过 |
| `plan-video-lifecycle.test.js` | P0-1 计划视频生命周期 | 通过 |
| `p02-delete-side-fail-open.test.js` | P0-2 删除侧 fail-closed | 通过 |
| `video-temp-cleanup.test.js` | 临时成品视频清理 | 通过 |
| `video-cache-cleanup.test.js` | 视频缓存管理（手动侧） | 通过 |
| `work-video-reclaim.test.js` | 作品视频回收 | 通过 |
| `pubs-survive-work-delete.test.js` | 发布记录存活 | 通过 |

---

## 九、全量测试失败集合逐条对比

### 9.1 实施前基线

~~~
cd C:/workspace/rokit/ai-launch-master
~~~
~~~
npx vitest run
~~~
~~~

~~~
~~~
 Test Files  11 failed | 133 passed (144)
~~~
~~~
     Errors  1 error
~~~

**基线失败清单已落盘**至 `%TEMP%\gapA_20260912\baseline_failures.txt`（75 条唯一 FAIL 行）。

### 9.2 实施后

~~~
npx vitest run
~~~
~~~

~~~
~~~
 Test Files  11 failed | 133 passed (144)
~~~
~~~
     Errors  1 error
~~~

### 9.3 逐条比对结果

~~~
$a = Get-Content baseline_failures.txt | Sort-Object -Unique;
~~~
~~~
$b = Get-Content post_failures.txt   | Sort-Object -Unique;
~~~
~~~
Compare-Object $a $b
~~~

~~~
pre_lines=75   post_lines=75
~~~
~~~
=== NEW in post (not in pre) ===
~~~
~~~
(none)
~~~
~~~
=== FIXED/GONE (in pre, not in post) ===
~~~
~~~
(none)
~~~
~~~
=== IDENTICAL? ===
~~~
~~~
True
~~~

| 项 | 值 |
|---|---|
| 基线唯一 FAIL 行数 | **75** |
| 实施后唯一 FAIL 行数 | **75** |
| **新增失败** | **0 条** |
| **消失的失败** | **0 条** |
| **DIFF_COUNT** | **0** |
| 结论 | **失败集合与实施前基线逐条一致** |

> **未以数量相同掩盖失败用例替换** —— `Compare-Object` 对**完整字符串**（含测试文件路径 + 用例全名）逐条比对，两侧集合**完全相等**，不存在任何替换。

### 9.4 关于 `Errors 1 error` 与 `Test Files` 计数的说明

实施前后均出现 `Errors 1 error`（**Unhandled Rejection**，源自 `tests/logger.test.js` 的既有行为）。

| 运行 | Test Files | Errors |
|---|---|---|
| 实施前 · run A | 11 failed / 133 passed | 1 error |
| 实施前 · run B | 11 failed / 133 passed | 1 error |
| 实施后 · run A | 11 failed / 133 passed | 1 error |
| 实施后 · run B | 11 failed / 133 passed | 1 error |
| 实施后 · run C | 13 failed / 131 passed | 1 error |

**说明**：该 unhandled rejection 是**既有**现象（实施前即存在）。它偶发地会额外拖垮一个测试文件，使 `Test Files` 的 failed 计数在 11 与 13 之间波动 —— 但**实际失败用例集合始终是同样的 75 条**（`DIFF_COUNT=0` 已逐条证实）。

**本报告未因此放宽任何验收条件**：判定依据是**失败用例集合的逐条一致性**，而非文件计数的瞬时值。

### 9.5 untracked +14 的来源

`git status --short -uall` 与 untracked 计数增加 14 —— 全部为**测试运行副作用**：

~~~
ai-launch-master/electron/_fallback_videos/temp/recorder/*.webm.meta.json   (410 bytes × 14)
~~~

| 核查项 | 结果 |
|---|---|
| 文件模式 | `_fallback_videos/temp/recorder/*.webm.meta.json`（测试录屏副作用的 sidecar） |
| 单文件大小 | 410 字节，与既有 168 个同类文件**完全一致** |
| 创建时间 | 16:54:06 – 17:05:52（测试运行时段） |
| 是否本轮手工创建 | **否** —— 由既有测试套件在运行时生成 |
| 是否触碰真实用户数据 | **否** —— 位于仓库内 `electron/_fallback_videos/`（非 Electron `userData`） |

> 该模式在实施前已存在 168 个同类文件 ⇒ 属**既有测试副作用**，不是本轮引入的新代码或新数据。

---

## 十、未授权文件 SHA 不变证明

### 10.1 生产与测试关键文件

| 文件 | 实施前 SHA-256 | 实施后 SHA-256 | 一致 |
|---|---|---|---|
| `electron/main.js` | `7FC032E0B6E9BD09F9D7924693B220B369900711CF1F219538CC0F34BC12C894` | 同左 | **是** |
| `electron/video-temp-cleanup.js` | `C471CFAA167B3FC3E29BB42B4D07CA27A257BF71A318CFA2961B76AA5776A7B5` | 同左 | **是** |
| `electron/paths.js` | `F4BA1667BD658D0492F7FC7DA5A936747838101ADBE396C3266200BA38099C2D` | 同左 | **是** |
| `electron/video-cache-cleanup.js` | `F6B126204DE572CE6B27099F8AFD800A6CB5692A37F1E8FE839DE198E21DAC54` | 同左 | **是** |
| `electron/video-source.js` | `33AF88162A98211977E1E0DB890F15ED71A9C6E3FCF7A8D39CD1F58A610AF67F` | 同左 | **是** |
| `electron/ai-demo.js` | `2D07D3D4049C7638441600FA5E6E16B535A4E28A2ED24DD0413ACFE525D73C2C` | 同左 | **是** |
| `tests/p02-delete-side-fail-open.test.js` | `126C750B29EEFD324EA93B2F185111B88EC6B9896571ECDD4FF2BF74A5650DAA` | 同左 | **是** |
| `tests/plan-video-lifecycle.test.js` | `B735A9BD0F64D98DD1DA08A1768AAA2D4C923CC4AE2578D3D678D65B0CBBA9EC` | 同左 | **是** |
| `tests/video-temp-cleanup.test.js` | `3963ACE85521316DB23AD91A35CACA6F70E7B010F4DB2336C0A88F92ACBB5FD1` | 同左 | **是** |

### 10.2 未修改清单的核对方式

除三个授权文件外，本轮**未对任何文件执行写入**。上表以 SHA-256 逐字比对确认。

**特别确认**（授权书 §四 特别禁止项）：

| 禁止项 | 核对结果 |
|---|---|
| 修改 `electron/main.js` | **未修改**（SHA 未变） |
| 修改 `electron/video-temp-cleanup.js` | **未修改**（SHA 未变） |
| 修改 `electron/paths.js` | **未修改**（SHA 未变） |
| 修改任何写入路径或 executor | **未修改**（`store.js` 的写入函数 `savePlanStages` / `setPlanStageVideoReference` / `upsertSettingKv` 均未触碰） |
| 修改 `FINAL_VIDEO_PATTERN` / 受管根目录 / 目录定义 | **未修改**（`video-temp-cleanup.js` 与 `paths.js` SHA 未变） |
| 修改 P0-2 删除侧 | **未修改**（`main.js` SHA 未变；`p02` 测试 SHA 未变） |
| 修改 P0-3 清理闸门 | **未修改**（`video-temp-cleanup.js` SHA 未变） |
| 修改 P1-1 四字段契约 | **未修改**（`collectAssetReferences` 返回结构、`unconfirmed`/`error`/`sourcesComplete` 规则、`sourcesComplete` 计算式均未触碰） |
| 修改 `sourcesComplete` 计算式 / 来源可用性探测 / 返回结构 | **未修改**（`store.js:3713` 的计算式与 `_pubsVideoPathAvailable()` 未触碰） |
| 实施缺口 B | **未实施**（G2 用例保持现状断言，T12-② 显式钉住缺口 B 现状） |
| 实施 O-1 / O-2 / O-3 | **未实施**（`store.js:3625` / `:1781` / `:3516` 均未触碰） |
| 开始 P1-2 或 P2-1 | **未开始** |
| 执行历史数据库迁移 / 改写 / 清洗 | **未执行**（无任何 schema 或数据写操作） |
| 删除 / 转移 / 清理任何真实用户文件 | **未执行**（全部操作限于 `%TEMP%` 隔离目录与临时数据库） |
| 执行 Git 写操作 | **未执行**（仅 `rev-parse` / `status` / `diff` / `ls-files` / `diff --no-index`（只读比对）） |
| 提交 Git commit | **未提交** |
| 通过浏览器文件系统 API 或系统文件选择器绕行 | **未使用** |

### 10.3 P0-2 删除侧能力边界（不得夸大）

> P0-2 的 `_collectVideoMappingOwners` **只检查 `finalVideo:` mapping 一种来源**，**不具备 plan 引用识别能力**。
> 
> 本轮修复让 `store.collectAssetReferences` 能正确识别带空白的 plan 引用，**但删除侧仍看不到 plan 来源** —— 删除侧收敛属 P2-1，本轮未实施、也不得实施。
> 
> 本报告**不声称** P0-2 删除侧已能识别全部 plan 引用。

### 10.4 IPC 证据口径（REVISION-002 §6 口径保持）

| 层级 | 产物 | 本轮验证方式 |
|---|---|---|
| **L1** | `skippedDetails[]`（清理模块返回值） | **动态** —— T9a 第二阶段、T9b 调用真实 `cleanup.cleanupTempFinalVideos` 后断言返回值 |
| **L2** | `skippedReasons`（IPC 层映射） | **静态代码核对** `main.js:6352` + **既有回归** `p03-final-video-cleanup-gate.test.js` 用例 12 |

> **本轮新增的 12 条测试中，没有任何一条通过真实 `ipcRenderer.invoke` / `ipcMain.handle` 调用级方式动态验证 `skippedReasons` 的 IPC 透传。**
> 
> 既有 `p03` 用例 12 的实现方式为**读取 `MAIN_SRC` 并正则匹配 IPC 块**（静态源码断言），**不是**运行时 IPC 调用测试。
> 
> 未为此修改 `main.js`，未扩大测试文件范围。

---

## 十一、四字段契约不变性

| 契约要素 | 实施后状态 | 证据 |
|---|---|---|
| 返回结构 `{ references, unconfirmed, error, sourcesComplete }` | **不变** | 三处 `norm` 在函数体内部，返回对象未触碰 |
| `references` 类型与内容 | **不变**（只可能多命中） | 条目字段 `source`/`workId`/`stageId`/`platformId`/`taskId`/`status` 未改 |
| `unconfirmed` 设置规则 | **不变** | 仅原异常/异常数据路径设置 |
| `error` 设置与清空规则 | **不变** | 未动任何 catch 分支 |
| `sourcesComplete` 计算式 | **不变** | `store.js:3713` 的 `available.* && !error && !unconfirmed` 未触碰 |
| `available.*` 运行时探测 | **不变** | `_pubsVideoPathAvailable()` 未触碰 |
| `referenceSourcesComplete` 派生方式 | **不变** | `assessFinalVideoCleanup` 仍由 `collected.sourcesComplete === true` 派生 |

**A1 / A2 既有用例**（四键恒在、类型稳定、P1-1 阶段 `sourcesComplete` 恒 false）**全部继续通过**（p11 33/33）。

---

## 十二、实施过程中发现并修正的两处测试作者错误（如实记录）

本轮新增测试初次运行时 **T8 与 T12 失败**。经逐条诊断，**两处均为我的测试断言错误，生产实现行为正确**；已修正测试断言，**未修改任何生产代码以迎合测试**。

### 12.1 T8：误判 `referenceSourcesComplete` 的语义

| 项 | 内容 |
|---|---|
| 初次断言 | `expect(v.reason).not.toMatch(/无未完成计划引用/)` + `expect(v.referenceSourcesComplete).toBe(false)` |
| 失败信息 | `expected true to be false`（第 619 行） |
| **根因** | 修复后判定进入「仍被未完成计划引用」分支（`eligible=false`），该分支**正确地**设置 `referenceSourcesComplete: true` —— 含义是「该路来源已成功查询、**确认有**引用」，与「无引用但来源不完整」是两种不同语义 |
| 修正后断言 | `expect(v.reason).toBe('仍被未完成计划引用')`；`expect(v.reason).not.toMatch(/不再是作品最新视频且无未完成计划引用/)`；`expect(v.eligible).toBe(false)`；`expect(v.referenceSourcesComplete).toBe(true)` |
| 生产代码是否改动 | **否** |

### 12.2 T12：多个 `newStore()` 共享同一数据库导致引用条数翻倍

| 项 | 内容 |
|---|---|
| 初次断言 | `expect(ntHit).toHaveLength(1)` |
| 失败信息 | `expected [ { source: 'plan', …(5) }, …(1) ] to have a length of 1 but got 2`（第 670 行） |
| **根因** | `newStore()` 复用同一个 `dbPath`（`beforeEach` 里 `dbPath = path.join(tmpDir, 'test.db')`）⇒ **同一测试内的多个 `newStore()` 共享同一份数据** ⇒ T12-③ 的 `store2` 里同时存在 `ps_i`（T12-① 建的）与 `ps_j`（T12-③ 建的），两条都指向 `SHARED` |
| 修正 | 新增 `newIsolatedStore()` 辅助函数（独立 dbPath），T12-③ 与 T12-④⑤ 改用它 |
| 生产代码是否改动 | **否** |

> 两者均为**测试作者的实现错误**，与本次修复无关；修正过程未触碰生产代码，也未放宽任何断言（`taskId` 仍为精确 ID 比较，`unconfirmed` / `sourcesComplete` 语义按生产实际语义断言）。

---

## 十三、暂停与交付

**实施已完成并通过验收，现按授权书 §七 立即暂停。**

| 项 | 状态 |
|---|---|
| 生产代码实施 | **完成** |
| 测试实施 | **完成**（12 条新增 + 1 条翻转） |
| 实施报告 | **完成**（本文件） |
| Git commit | **未提交**（授权书禁止） |
| 下一阶段（P1-2 / P2-1 / O-1~O-3 专项） | **未开始** |

**本轮未自行开始任何后续阶段**，等待 GPT 根会话独立验收。

---

## 十四、只读与安全边界声明

本轮实施严格限定在授权书授权的 3 个文件内：

- `ai-launch-master/electron/store.js` —— 3 处 `norm` 各加 `.trim()` + 1 处「已知遗留缺陷」注释更新（缺口 A 标已修复、缺口 B 保留）；
- `ai-launch-master/tests/p11-collect-asset-references.test.js` —— 翻转 G3 + 新增 T1–T8、T11、T12；
- `ai-launch-master/tests/p03-final-video-cleanup-gate.test.js` —— 新增 T9a、T9b。

未执行任何 Git 写操作；未提交 commit；未修改任何写入路径、executor、白名单、受管根目录、P0-2/P0-3 生产逻辑或 P1-1 四字段契约；未实施缺口 B 与 O-1/O-2/O-3；未开始 P1-2 与 P2-1；未执行任何历史数据库迁移、改写或清洗；未删除、转移或清理任何真实用户文件；未触碰生产数据库、Keytar、OAuth 或 Electron `userData`；未通过浏览器文件系统 API 或系统文件选择器绕行项目文件操作。

**唯一新增文件**：本实施报告 `Reports/ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-AUTH-001.md`。

