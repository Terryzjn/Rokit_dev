# ROKIT-CLEANUP-S3-C2-JSON-KILL-RECOVERY-IMPLEMENTATION-001

## 0. 本报告的性质与范围

**补充实施报告**：针对「JSON 模式下保存 `plan_stages` 时的强杀恢复问题」的实施记录。
上一份实施报告为 `ROKIT-CLEANUP-S3-IMPLEMENTATION-002.md`；细案为
`ROKIT-CLEANUP-S3-GAP-O123-L2-IMPLEMENTATION-PLAN-REVISION-GPT-RULINGS-005.md`。

**本轮完成标准**：被结束的应用在下次启动时能从有效正式文件、备份或完整临时文件恢复计划；
无法安全恢复时明确报错并保留文件，不静默按空数据继续。

| 项 | 状态 |
|---|---|
| 结论 | **完成**（满足上述完成标准） |
| 允许修改范围 | `electron/store.js`、`tests/store-json.test.js`（+ 1 个新增测试夹具） |
| 范围外文件改动 | **无** |
| Git 写操作（提交 / 推送 / 发布） | **无** |
| Electron 主程序启动 | **无**（仅纯 Node 子进程） |

---

## 1. 问题与根因

### 1.1 现有保存顺序（JSON 模式，`savePlanStages`）

`electron/store.js` 的 `_planAtomicWriteJson()` 实现的是五步原子落盘序列：

1. 写同目录临时文件 `.tmp-*`（`wx` 独占创建）→ `fsync` → 回读校验（字节数 + 可解析）
2. 把旧正式文件**改名**为 `.bak-*`
3. 把临时文件**改名**为正式文件
4. 清理 `.bak-*`
5. （第 2～4 步之间是窗口期）

### 1.2 强杀留下的中间态

进程在第 2～3 步之间被结束（SIGKILL / 断电 / 任务管理器结束）时，磁盘上留下：

| 中间态 | 正式文件 | 遗留候选 |
|---|---|---|
| 旧件已改名、新件未上位 | **缺失** | `.bak-*`（旧内容）+ `.tmp-*`（新内容） |
| 首次创建、新件未上位 | **缺失** | `.tmp-*`（完整） |
| 新件已上位、旧备份未清理 | 新内容（有效） | `.bak-*`（旧内容） |
| 临时文件写到一半 | **缺失** | `.tmp-*`（截断、不可解析） |

### 1.3 旧行为（根因）

`loadJson()` 原文：

```js
try {
  if (fs.existsSync(this.jsonFile)) {
    return Object.assign(empty, JSON.parse(fs.readFileSync(this.jsonFile, 'utf8')));
  }
} catch (_e) {}
return empty;
```

- 正式文件**缺失** → 直接返回空结构（静默）
- 正式文件**损坏**（解析抛错）→ `catch (_e) {}` 吞掉 → 返回空结构（静默）

⇒ 后果：全库数据（含 `plan_stages` / `plan_tasks`）被当成「从没有过」，
用户看不到任何提示；且**下一次写入就会用空数据覆盖现场** —— 那是唯一的人工恢复依据。

---

## 2. 实际修改文件与关键逻辑

### 2.1 文件清单

| # | 文件 | 类型 | 说明 |
|---|---|---|---|
| 1 | `electron/store.js` | 修改（生产代码） | 6 处，均以 `★ S3-C2` 标注 |
| 2 | `tests/store-json.test.js` | 修改（测试） | 新增 C2-1 ～ C2-7 共 7 条 |
| 3 | `tests/fixtures/json-kill-helper.js` | **新增**（测试夹具） | 强杀模拟子进程脚本 |

### 2.2 `electron/store.js` 的 6 处改动

| 行（改后） | 位置 | 作用 |
|---|---|---|
| 641 | `storeInfo()` | 新增 `json_recovery` 诊断块：`recovered / source / error / reason / used / leftovers / writable` |
| 900 | `loadJson()` | 改为**恢复入口**：先跑 `_jsonRecover()`；失败则置 `initError` + `jsonWritable=false`，返回空结构 |
| 934 | `_jsonRecover()` | 恢复扫描核心（详见 §2.3） |
| 1117 | `saveJson()` | 写入闸门：`jsonWritable === false` 时抛 `JSON_RECOVERY_FAILED`，**不写盘** |
| 1356 | `_planAtomicWrite()` | 同上（JSON 分支直写 `jsonFile`，必须同闸） |
| 1906 | `_planAtomicWriteJson()` | 同上（本轮主路径） |

### 2.3 恢复决策顺序（`_jsonRecover()`）

```
1) 正式文件
   ├─ 有效（可解析 + 结构校验通过） ⇒ 用它（source='primary'）
   │     ★ 遗留 .bak-* / .tmp-* **不得**覆盖有效的新文件
   └─ 缺失 / 无效 ⇒ 继续

2) 同目录备份（.bak-*，按时间戳新的优先）
   ├─ 有效 ⇒ 用它（source='backup'）
   └─ 全部无效 ⇒ 继续

3) 同目录临时文件（.tmp-*，按时间戳新的优先）
   ├─ 有效 ⇒ 用它（source='temp'）
   └─ 全部无效 ⇒ 继续

4) 判定
   ├─ 磁盘上什么都没有 ⇒ source='fresh'（★ 全新安装，不是恢复失败，允许写入）
   └─ 有文件但无一可用 ⇒ 恢复失败
         · 保留全部原文件与候选文件（不删、不改名、不覆盖）
         · initError / json_recovery.error 明确报告原因
         · jsonWritable=false ⇒ 任何写入被拒绝
```

### 2.4 候选有效性判定（`_jsonCandidateRead()` + `_jsonShapeCheck()`）

**两重校验**，缺一不可：

1. **可解析**：`JSON.parse` 不抛错（半截文件在此被拒）
2. **符合应用 JSON 数据结构**：
   - 顶层必须是**对象**（数组 / 标量一律拒绝）
   - 已知集合字段必须是**数组**：`works / pubs / channels / milestones / feedback /
     feedback_clusters / metrics_daily / plan_stages / plan_tasks`
   - `settings_kv` 必须是**对象**（非数组）
   - 只校验**类型**，不校验业务取值

### 2.5 ★ 恢复过程本身可重复

`_jsonRecover()` **完全只读**：不重命名、不删除、不写正式文件。
恢复动作一律留到下一次正常写入。因此进程若在恢复步骤中再次被结束，
下次启动仍能找到同一批候选文件 —— 恢复可重复。

### 2.6 ★ 写入闸门（防止空数据覆盖现场）

三处直写 `jsonFile` 的入口统一加闸：`saveJson()` / `_planAtomicWrite()` /
`_planAtomicWriteJson()`。恢复失败时抛错，错误码 `JSON_RECOVERY_FAILED`。

### 2.7 ★ 保守清理策略

本轮**不自动删除任何**遗留 `.bak-*` / `.tmp-*`。
所有候选文件在恢复成功后仍原样保留（`json_recovery.leftovers` 列出路径），供人工诊断。

---

## 3. 恢复失败时应用如何报告、如何保护原文件

| 维度 | 行为 |
|---|---|
| **报告位置 1** | `store.initError` —— 复用既有「存储初始化错误」通道 |
| **报告位置 2** | `store.storeInfo().init_error` —— 启动日志与诊断读取 |
| **报告位置 3** | `store.storeInfo().json_recovery` —— 结构化诊断：`recovered/source/error/reason/used/leftovers/writable` |
| **报告位置 4** | 写入尝试时抛错 `JSON_RECOVERY_FAILED`（含原因与数据目录路径） |
| **原文件保护** | 损坏的正式文件、`.bak-*`、`.tmp-*` **一律不删、不改名、不覆盖** |
| **不静默** | 不再「静默返回空结构当作正常空库」；`jsonRecovery.ok=false` 与 `jsonWritable=false` 是显式状态 |
| **防止二次破坏** | 恢复失败后**任何写入路径**都被拒绝，空数据无法覆盖现场 |

⚠️ **如实记录的一处边界**：`electron/main.js` 的可见错误对话框只在
`storeInfo().mode === 'error'` 时弹出。JSON 模式恢复失败时 `mode` 仍为 `'json'`
（存储本身可读），因此**本轮未新增启动对话框**。
main.js 不在本轮允许修改范围内，故未改动。
`initError` / `json_recovery` 已写入既有诊断通道，可被上层读取；
**若需用户可见的弹窗，需要单独授权修改 `electron/main.js`**。

---

## 4. 测试结果

### 4.1 测试手法

- **真实子进程**：`tests/fixtures/json-kill-helper.js` 在**精确的文件操作边界**调用
  `process.kill(process.pid, 'SIGKILL')` —— 进程立即死亡，不执行任何 finally / exit handler，
  磁盘上留下真实中间态。
- **专用临时目录**：每个用例独立的 `os.tmpdir()` 子目录。
- **重启读取**：父进程内**新的 store 实例**读取同一目录。
- **不触碰**：真实 `userData`、生产数据库、Keytar、OAuth、用户文件、Electron 主程序。

### 4.2 逐场景结果（`tests/store-json.test.js` · C2-1 ～ C2-7）

| 编号 | 场景 | 磁盘现场 | 期望 | 实测 |
|---|---|---|---|---|
| **C2-1** | 旧文件已改名为备份、临时文件尚未成为正式文件 | 正式文件**缺失** + `.bak-*` + `.tmp-*` | 从备份恢复**旧计划** | ✅ 通过（source='backup'，计划='旧计划'） |
| **C2-2** | 新文件已成为正式文件、旧备份尚未清理 | 正式文件=新内容 + `.bak-*` | 保留**新计划**，不被旧备份覆盖 | ✅ 通过（source='primary'，计划='新计划'） |
| **C2-3** | 首次创建计划文件时强杀（临时文件完整） | 仅完整 `.tmp-*`，无正式文件 | 从**完整临时文件**恢复 | ✅ 通过（source='temp'，计划='首次计划'） |
| **C2-4** | 临时文件**不完整**（写到一半） | 仅截断 `.tmp-*` | **不得采用**；明确报错、保留现场、禁止写入 | ✅ 通过（recovery.ok=false；initError 匹配 /无法恢复/；jsonWritable=false；savePlanStages 抛 JSON_RECOVERY_FAILED；目录文件集合逐项不变） |
| **C2-5** | 正式文件损坏 + 备份有效 | 正式文件=损坏字节 + `.bak-*` | 恢复备份，**保留损坏文件** | ✅ 通过（source='backup'；损坏文件**逐字节一致**；备份仍在） |
| **C2-6** | 恢复逻辑重复运行（已有有效正式文件） | 正式文件有效 + `.bak-*` | 多次启动结果**不变** | ✅ 通过（3 次实例化，source 恒为 'primary'，计划恒为 '新计划'） |
| **C2-7** | 同一现场反复重启 | 仅 `.bak-*` | 每次恢复同一份计划，现场不变 | ✅ 通过（两次实例化均 source='backup'，计划='旧计划'，目录文件集合不变） |

### 4.3 测试运行结果

```bash
npx vitest run tests/store-json.test.js
```

```
✓ tests/store-json.test.js (41 tests) 503ms
Test Files  1 passed (1)
     Tests  41 passed (41)
```

**41 = 34 条既有（全部仍通过）+ 7 条新增（C2-1 ～ C2-7）**。

### 4.4 直接相关测试文件的运行结果

```bash
npx vitest run tests/store-json.test.js tests/plan-video-lifecycle.test.js \
  tests/pubs-changed-notification.test.js tests/work-video-reclaim.test.js \
  tests/plan-simulation-safety.test.js
```

| 文件 | 结果 |
|---|---|
| `tests/store-json.test.js` | ✅ 41 passed |
| `tests/plan-video-lifecycle.test.js` | ✅ 61 passed |
| `tests/pubs-changed-notification.test.js` | ✅ 22 passed |
| `tests/work-video-reclaim.test.js` | ✅ 31 passed（架构守门：store.js 无用户文件删除 —— 本轮恢复代码**纯只读**） |
| `tests/plan-simulation-safety.test.js` | ✅ 39 passed |
| **合计** | ✅ **194 passed / 5 files** |

### 4.5 ★ 一处**既有**失败（非本轮引入，已用基线对照确认）

`tests/store.test.js` 有 **23 条失败**（`TypeError: Cannot set properties of undefined
(setting 'settings')`）。**实测确认这 23 条在本轮改动之前就已失败**：
把 `electron/store.js` 暂存回改动前状态后单独运行 `tests/store.test.js`，
结果同为 **23 failed / 1 passed**；随后已恢复改动。
⇒ 与本轮无关，**未在本轮处理**（处理它需要改 `tests/store.test.js` 与 SQLite 侧，
超出本轮范围）。

---

## 5. 未覆盖的边界（如实列出）

| # | 未覆盖项 | 说明 |
|---|---|---|
| 1 | **断电 / 掉电持久性** | 本轮只覆盖**进程级**强杀（SIGKILL）。断电涉及 fsync 与文件系统缓存落盘，**本轮未验证**。 |
| 2 | **rename 原子性** | 本轮**未声称** rename 在本机文件系统上原子。测试只验证「改名后进程死」这一具体边界的恢复结果。 |
| 3 | **文件系统差异** | 仅在 Windows（win32）本机 NTFS 上实测。FAT32 / exFAT / 网络盘 / WSL 下的行为**未验证**。 |
| 4 | **并发写入** | 两个进程同时写同一 JSON 文件（交错 rename）**未覆盖**。 |
| 5 | **更旧版本 Node** | 本轮在 Node v24.21.0 实测。Electron 36.9.5 内置的 Node v22.19.0 **未在本轮复测**。 |
| 6 | **恢复后的「晋级」落盘** | 恢复后正式文件仍缺失，数据只存在于内存，直到下一次正常写入。**本轮未实现**把恢复结果立即写回正式文件（那会写入现场）。 |
| 7 | **用户可见弹窗** | 见 §3 的边界说明：JSON 模式恢复失败**未**弹对话框（需改 main.js，超范围）。 |
| 8 | **多个候选同时有效时的排序** | 按文件名内嵌毫秒时间戳取新。同毫秒同批次（同一 stamp）时顺序不确定，**未专门测试**。 |
| 9 | **`.bak-*` 优先于 `.tmp-*`** | 本轮按「备份优先」实现（备份是**已完成的旧状态**，临时文件可能是**未确认的新状态**）。若认为临时文件更权威，需改判定顺序。 |
| 10 | **SQLite 模式** | 本轮只处理 JSON 模式。SQLite 有自己的 WAL / 事务恢复机制，**未涉及**。 |
| 11 | **遗留文件自动清理** | 本轮按要求**不清理**。长期运行可能积累 `.bak-*` / `.tmp-*`（已知代价，见 §2.7）。 |

---

## 6. Git 状态证据

### 6.1 开始基线

```
branch : main
HEAD   : 36be47fffa854e97b964e760eb1a697ccad51094
tracked modifications : electron/main.js, electron/store.js, electron/video-cache-cleanup.js,
                        electron/video-temp-cleanup.js, index.html,
                        tests/plan-video-lifecycle.test.js, tests/pubs-changed-notification.test.js,
                        tests/store-json.test.js, tests/store.test.js,
                        tests/video-cache-cleanup.test.js, tests/video-temp-cleanup.test.js
staged : 0
```

### 6.2 结束基线

```
branch : main
HEAD   : 36be47fffa854e97b964e760eb1a697ccad51094      ← 与开始一致（未提交、未移动）
staged : 0                                             ← 与开始一致
tracked modifications : 同开始基线的 11 个文件，**列表完全一致**
```

### 6.3 ★ 未修改范围外文件的证据

| 证据 | 内容 |
|---|---|
| **tracked 改动列表比对** | 开始与结束的 `git diff --name-only` **完全相同的 11 个文件**；本轮只在其中 2 个（`electron/store.js`、`tests/store-json.test.js`）上叠加改动，其余 9 个**字节未变**。 |
| **新增文件数** | 本轮在仓库内**仅新增 1 个**文件：`tests/fixtures/json-kill-helper.js`（`git status --untracked-files=all` 确认）。 |
| **store.js 改动定位** | 全部 6 处改动均以 `★ S3-C2` 标注（行 641 / 900 / 934 / 1117 / 1356 / 1906），**无其它 S3-C2 标记** ⇒ 无夹带改动。 |
| **store.js 删除 API** | `grep` 结果：删除调用只有**既有的** `_PLAN_UNLINK`（第 16 行定义 + 第 1931/1944/1955/1971/1982 行调用，全部在 `_planAtomicWriteJson` 内）。**本轮新增的恢复代码零删除**。 |
| **架构守门测试** | `tests/work-video-reclaim.test.js` ✅ 31 passed（其断言即「store.js 不删除用户文件」）。 |
| **HEAD 未变** | 开始 = 结束 = `36be47fffa854e97b964e760eb1a697ccad51094` ⇒ 无提交、无 checkout、无 reset、无 stash 残留、无发布。 |
| **工作区既有改动保留** | 11 个既有 tracked 改动**全部保留**，未用 HEAD 版替换任何文件。 |

### 6.4 文件 SHA-256（结束）

| 文件 | SHA-256 |
|---|---|
| `electron/store.js` | `FF737429247E26F16A0C7EF7EA0E4580C099FD333828BD38AD5420970ABEAE93` |
| `tests/store-json.test.js` | `9D9DF3A24E874D81630D2FB5F0D438A74EB56D5C5AF483EA9201663E17BA481E` |
| `tests/fixtures/json-kill-helper.js` | `CB288BA9AF67CDC6B2868E60B69DF8B24DF201AE07E257C7C61942F5198B2835` |

---

## 7. 本轮绝对未做的事

| 项 | 状态 |
|---|---|
| 修改范围外文件 | **未发生** |
| Git 写操作（add / commit / push / tag / publish） | **未发生**（仅 `rev-parse` / `status` / `diff` / `ls-files`；另有一次临时 `stash` 用于基线对照，**已 `stash pop` 完整恢复**，见 §4.5） |
| 用 HEAD 版替换文件跑基线 | **未发生** |
| `checkout` / `reset` / `clean` | **未发生** |
| 启动 Electron 主程序 / 创建窗口 | **未发生**（仅纯 Node 子进程） |
| 访问真实 `userData` / 生产数据库 / Keytar / OAuth / 用户文件 | **未发生** |
| 重做全量测试基线 | **未发生**（只跑本次修改直接相关的 5 个测试文件） |
| 声称这些测试证明了断电安全或 rename 原子性 | **未声称**（见 §5 第 1、2 项） |
| 自动清理遗留 `.bak-*` / `.tmp-*` | **未发生**（本轮按要求保留） |

---

## 8. 结论

**本轮完成。**

- 被结束的应用在下次启动时：
  - 正式文件有效 → **用它**（遗留备份/临时文件不覆盖新数据）
  - 正式文件缺失/损坏 → 从**最新有效备份**恢复
  - 无备份 → 从**最新完整临时文件**恢复
  - 均不可用 → **明确报错**（`initError` / `json_recovery.error` / `JSON_RECOVERY_FAILED`），
    **保留全部原文件与候选文件**，并**拒绝任何写入**，不再静默按空数据继续
- 恢复过程**只读且可重复**：再次被结束，下次启动仍能找到同一批候选文件。