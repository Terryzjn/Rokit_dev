# ROKIT-CLEANUP-S3-C2-BOOT-GUARD-IMPLEMENTATION-002

## 0. 本报告的性质与范围

**补充实施报告（第 2 号）**：针对上一轮 `-001` 报告遗留的最后一项窄幅补修 ——
**让用户能看到「不可恢复」状态，并避免应用把空数据当成正常数据继续运行**。

| 项 | 状态 |
|---|---|
| 结论 | **完成** |
| 授权修改范围 | `electron/main.js`（主进程启动保护）+ 直接相关测试文件；`electron/store.js` 状态字段**未改动** |
| 范围外文件改动 | **无** |
| Git 写操作（提交 / 推送 / 发布） | **无** |
| Electron 主程序启动 | **无**（仅纯 Node / 源码级断言） |

---

## 1. 问题依据与本轮修复点

### 1.1 修复前的状态

- `electron/store.js` 的 `loadJson()` 在所有候选都无效时：设置 `jsonWritable=false`、
  `initError`、`json_recovery.error`，**但仍返回空数据结构**，且 `mode` 保持 `'json'`。
- `electron/main.js` 原判定：`var _storeBroken = (_storeInfo.mode === 'error');`
  —— JSON 恢复失败**不满足**该条件 ⇒ 不弹错误框、不跳过计划清理、调度器照常启动。
- ⇒ 恢复失败时：用户看不到提示；应用以空数据界面继续运行。

### 1.2 修复后的状态

| 判定 | 条件 | 行为 |
|---|---|---|
| `kind: 'sqlite-init'` | `mode === 'error'` | 原有行为**完全保留**（标题「数据库初始化失败」） |
| `kind: 'json-recovery'` | `mode === 'json'` 且 `json_recovery.writable === false` | **新增**：标题「本地数据恢复失败」，说明原始文件与备份已保留、指出数据目录与诊断方式 |
| `kind: 'ok'` | 其余 | 正常启动（恢复成功 / 全新安装 / 正常 SQLite） |

---

## 2. 精确修改文件与关键逻辑

### 2.1 文件清单

| # | 文件 | 类型 | 本轮改动 |
|---|---|---|---|
| 1 | `electron/main.js` | 修改（生产代码） | 5 处，均以 `★ S3-C2` 标注 |
| 2 | `tests/boot-store-guard.test.js` | **新增**（测试） | 16 条测试 |

> `electron/store.js` **本轮未改动** —— 其 `json_recovery.writable` 字段已足够表达「不可恢复」，
> 无需微调状态字段。

### 2.2 `electron/main.js` 的 5 处改动

| 行（改后） | 位置 | 作用 |
|---|---|---|
| 6644 | 新增 `_storeBootState(info)` | **纯函数**：把 `storeInfo()` 翻译成 `{ broken, kind, title, message }`；两种失败**分别措辞** |
| 6701 | 启动保护调用点 | `_storeBroken` 改由 `_storeBootState()` 判定；错误框标题随 `kind` 变化；JSON 恢复失败额外记 `[store] recovery` 诊断日志 |
| 6839 | `purgeOrphanPlans` 分支 | 失败时**跳过**计划清理（原本已由 `!_storeBroken` 守住，此处补明确日志） |
| 6853 | `createPlanScheduler` 分支 | 失败时**不启动调度器**（原本已由 `_storeBroken` 守住，此处把日志措辞改为区分 `kind`） |
| 6818 | `ensureSingleMain` 分支 | **新增**：失败时跳过唯一主推自愈（它可能触发写盘） |

### 2.3 `_storeBootState()` 的判定与措辞

```js
function _storeBootState(info) {
  var si = info || {};
  var rec = si.json_recovery || {};
  if (si.mode === 'error') {
    return { broken: true, kind: 'sqlite-init',
      title: 'Rokit · 数据库初始化失败',
      message: '数据库初始化失败：' + (si.init_error || '未知原因') + ... };
  }
  if (si.mode === 'json' && rec.writable === false) {
    return { broken: true, kind: 'json-recovery',
      title: 'Rokit · 本地数据恢复失败',
      message: '本地数据恢复失败：' + (rec.error || si.init_error || '未知原因')
        + '\n\n原始文件和备份已保留，Rokit 不会删除、改名或覆盖它们。'
        + '\n\n数据目录：' + (si.dir || '(未知)')
        + '\n\n诊断方式：启动日志中的 [store] recovery 记录，'
        + '或直接查看该目录下的 ai-launch-master-data.json 与同目录的 .bak-* / .tmp-* 文件。'
        + '\n\n为避免用空数据覆盖现场，本次不会启动发布计划调度器，也不会清理计划数据。' };
  }
  return { broken: false, kind: 'ok', title: '', message: '' };
}
```

**措辞要点**（对照本轮要求）：

| 要求 | 实现 |
|---|---|
| 明确说明「原始文件和备份已保留」 | ✅ 正文含「原始文件和备份已保留，Rokit 不会删除、改名或覆盖它们。」 |
| 指出数据目录 | ✅ 正文含「数据目录：`<dir>`」 |
| 指出查看诊断的方式 | ✅ 正文含「诊断方式：启动日志中的 `[store] recovery` 记录，或直接查看该目录下的 `ai-launch-master-data.json` 与同目录的 `.bak-*` / `.tmp-*` 文件。」 |
| **不得**称为数据库初始化失败 | ✅ 标题与正文均不含「数据库初始化失败」；SQLite 分支才用该措辞 |

### 2.4 ★ 失败状态下的安全阻断（要求 3、4）

| 环节 | 修复前 | 修复后 |
|---|---|---|
| 错误框 | JSON 恢复失败**不弹** | **弹出**，标题「Rokit · 本地数据恢复失败」 |
| 计划清理 `purgeOrphanPlans` | 会执行（可能写盘） | **跳过**（`!_storeBroken`） |
| 计划调度器 `createPlanScheduler` | 会启动 | **不启动**（`_storeBroken`） |
| 唯一主推自愈 `ensureSingleMain` | 会执行（可能写盘） | **跳过**（本轮新增） |
| 空数据界面 | 以正常应用继续运行 | 判定为 `broken` ⇒ 进入既有失败启动保护 |

**恢复成功 / 全新安装不受影响**：`kind: 'ok'` ⇒ `broken === false` ⇒
错误框不弹、清理与调度器照常启动（与修复前完全一致）。

### 2.5 ★ 不删除 / 不改名 / 不覆盖（要求 4）

- `main.js` 的启动保护路径内**零**文件删除 / 改名调用
  （测试 G-16 断言该区间不含 `unlink` / `rmSync` / `renameSync` / `rmdirSync`）。
- `store.js` 的写闸门（上一轮实现）继续生效：失败状态下 `saveJson()` /
  `_planAtomicWrite()` / `_planAtomicWriteJson()` 全部抛 `JSON_RECOVERY_FAILED`。
- 恢复扫描 `_jsonRecover()` 仍**完全只读**。

---

## 3. 测试结果

### 3.1 测试手法

- 判定逻辑取自 **`electron/main.js` 的真实生产源码**（按花括号配平切出 `_storeBootState`，
  实测切出 **1090 字符**的真实函数），**不复制实现**；
- `storeInfo()` 取自 **真实 `store.js`**（JSON 兜底模式，隔离临时目录）；
- 接线断言读 `main.js` **源码文本**，确认保护**确实接在**启动路径上，
  而非测试里孤立存在的判定函数；
- **不启动 Electron 主程序**、不 `require('electron')`、不访问真实 `userData` /
  生产数据库 / Keytar / OAuth / 用户文件。

### 3.2 逐条结果（`tests/boot-store-guard.test.js` · G-1 ～ G-16）

| 编号 | 断言 | 实测 |
|---|---|---|
| G-1 | SQLite 失败 ⇒ broken，kind='sqlite-init' | ✅ |
| G-2 | JSON 恢复失败 ⇒ broken，kind='json-recovery' | ✅ |
| G-3 | ★ JSON 恢复失败的标题与正文**均不含**「数据库初始化失败」 | ✅ |
| G-4 | ★ 提示含「原始文件和备份已保留」+ 数据目录 + 诊断方式 + `.bak-*`/`.tmp-*` + 「不会删除」 | ✅ |
| G-5 | 正常 SQLite 模式 ⇒ 不 broken | ✅ |
| G-6 | 恢复成功的 JSON 模式（writable=true）⇒ 不 broken | ✅ |
| G-7 | ★ **真实 store** 的不可恢复现场 ⇒ broken / kind='json-recovery' | ✅ |
| G-8 | ★ **真实 store** 的恢复成功现场 ⇒ 不 broken，数据可读 | ✅ |
| G-9 | ★ **真实 store** 的全新安装（source='fresh'）⇒ 不 broken | ✅ |
| G-10 | ★ 失败状态拒绝写入（`JSON_RECOVERY_FAILED`），现场文件集合逐项未变 | ✅ |
| G-11 | ★ `_storeBroken` 由 `_storeBootState` 判定；旧的 `mode === 'error'` 单独判定已移除 | ✅ |
| G-12 | ★ 错误框标题随 `kind` 变化（`showErrorBox(_bootState.title, ...)`） | ✅ |
| G-13 | ★ `purgeOrphanPlans` 在 `!_storeBroken` 分支内 | ✅ |
| G-14 | ★ `createPlanScheduler` 在 `_storeBroken` 分支内 | ✅ |
| G-15 | ★ `ensureSingleMain` 在 `_storeBroken` 分支内 | ✅ |
| G-16 | ★ 启动保护区间内无 `unlink` / `rmSync` / `renameSync` / `rmdirSync` | ✅ |

### 3.3 测试运行结果

```bash
npx vitest run tests/boot-store-guard.test.js
```

```
✓ tests/boot-store-guard.test.js (16 tests) 40ms
Test Files  1 passed (1)
     Tests  16 passed (16)
```

### 3.4 直接相关测试文件的运行结果

```bash
npx vitest run tests/boot-store-guard.test.js tests/store-json.test.js \
  tests/plan-video-lifecycle.test.js tests/pubs-changed-notification.test.js \
  tests/work-video-reclaim.test.js
```

| 文件 | 结果 |
|---|---|
| `tests/boot-store-guard.test.js` | ✅ 16 passed（本轮新增） |
| `tests/store-json.test.js` | ✅ 41 passed（上一轮 41 条全部仍通过） |
| `tests/plan-video-lifecycle.test.js` | ✅ 61 passed |
| `tests/pubs-changed-notification.test.js` | ✅ 22 passed |
| `tests/work-video-reclaim.test.js` | ✅ 31 passed |
| **合计** | ✅ **171 passed / 5 files** |

另跑 `main.js` 源码扫描类测试（确认改动未破坏既有源码级断言）：

| 文件 | 结果 |
|---|---|
| `tests/single-instance.test.js` | ✅ 129 passed |
| `tests/online-tts-ui-static.test.js` | ✅ 38 passed |
| `tests/online-tts-no-key-boot.test.js` | ✅ 11 passed |
| **合计** | ✅ **178 passed / 3 files** |

> 本轮**未重做全量基线**。`tests/store.test.js` 的 23 条**既有**失败
> （上一轮已用基线对照确认为改动前既存）与本轮无关，仍**未处理**。

---

## 4. 仍存限制（如实列出）

| # | 限制 | 说明 |
|---|---|---|
| 1 | **弹窗是模态错误框，不是可交互的恢复界面** | 用户看到提示后仍需**手动**去数据目录处理（Rokit 不提供"选择备份恢复"的 UI）。本轮只保证「看得见」与「不覆盖现场」。 |
| 2 | **不阻止窗口创建** | 沿用既有失败启动保护：弹错误框 + 跳过计划清理 + 不启动调度器，但**主窗口仍会创建**。要求 3 说「沿用现有失败启动保护，或提供等效的安全阻断」⇒ 本轮沿用既有保护，**未**新增「整个应用不启动」的阻断。若要求窗口也不创建，需单独授权。 |
| 3 | **恢复成功后仍不主动「晋级」落盘** | 数据恢复到内存，正式文件仍缺失，直到下一次正常写入（与上一轮一致）。 |
| 4 | **`_storeBootState` 依赖 `json_recovery.writable` 这一约定** | 判定依赖 store.js 暴露的字段名；store.js 本轮未改动，两侧靠该字段契约对齐。 |
| 5 | **测试未启动真实 Electron** | 未验证 `dialog.showErrorBox` 在真实 Electron 下的实际弹窗行为（按要求不启动主程序）。测的是**判定与接线**，不是 GUI 呈现。 |
| 6 | **断电持久性 / rename 原子性** | **本轮未涉及，也未声称**。上一轮 `-001` 的同一限制继续适用。 |
| 7 | **恢复逻辑本身的进程级强杀覆盖** | 在 `tests/store-json.test.js`（上一轮已覆盖），本轮**未重复**。 |

---

## 5. Git 状态证据

### 5.1 开始基线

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

### 5.2 结束基线

```
branch : main
HEAD   : 36be47fffa854e97b964e760eb1a697ccad51094      ← 与开始一致
staged : 0                                             ← 与开始一致
tracked modifications : 同开始基线的 11 个文件，**列表完全一致**
```

### 5.3 ★ 未修改范围外文件的证据

| 证据 | 内容 |
|---|---|
| **tracked 改动列表比对** | 开始与结束的 `git diff --name-only` **完全相同的 11 个文件**；本轮只改其中 `electron/main.js`，其余 10 个**字节未变**。 |
| **store.js 未改动** | 本轮**未**修改 `electron/store.js`（其 SHA 与上一轮结束时一致：`FF737429247E26F16A0C7EF7EA0E4580C099FD333828BD38AD5420970ABEAE93`）。 |
| **main.js 改动定位** | 5 处改动均以 `★ S3-C2` 标注（行 6644 / 6701 / 6718 / 6839 / 6853），**无其它 S3-C2 标记** ⇒ 无夹带改动。 |
| **新增文件** | 本轮**仅新增 1 个**：`tests/boot-store-guard.test.js`。 |
| **HEAD 未变** | 开始 = 结束 = `36be47fffa854e97b964e760eb1a697ccad51094` ⇒ 无提交、无 checkout、无 reset、无 stash、无发布。 |
| **工作区既有改动保留** | 11 个既有 tracked 改动**全部保留**，未用 HEAD 版替换任何文件。 |

### 5.4 文件 SHA-256（结束）

| 文件 | SHA-256 |
|---|---|
| `electron/main.js` | `684E149F55D1F54BF217FF5A8B8721E32EF474F437DC1831AC03B2CBC1C5A3E2` |
| `tests/boot-store-guard.test.js` | `E392A36F825A1636E8623B8EF293B362DE5C591AEB17709DA1D819F3B5FE8EA0` |
| `electron/store.js`（未改动，沿用上一轮） | `FF737429247E26F16A0C7EF7EA0E4580C099FD333828BD38AD5420970ABEAE93` |

---

## 6. 本轮绝对未做的事

| 项 | 状态 |
|---|---|
| 修改 `electron/store.js` | **未发生**（状态字段已足够） |
| 修改范围外文件 | **未发生** |
| Git 写操作（add / commit / push / tag / publish） | **未发生** |
| 用 HEAD 版替换文件跑基线 | **未发生** |
| `checkout` / `reset` / `clean` / `stash` | **未发生** |
| 启动 Electron 主程序 / 创建窗口 | **未发生** |
| 访问真实 `userData` / 生产数据库 / Keytar / OAuth / 用户文件 | **未发生** |
| 重做全量测试基线 | **未发生**（只跑 8 个直接相关测试文件） |
| 声称修复了断电持久性或 rename 原子性 | **未声称** |
| 删除 / 改名 / 覆盖正式文件、备份或临时文件 | **未发生** |

---

## 7. 结论

**本轮完成。**

- 主进程现在**明确识别两种失败**：SQLite 初始化失败（`kind='sqlite-init'`）与
  JSON 恢复失败（`kind='json-recovery'`），二者**措辞分离**。
- JSON 恢复失败时弹出「Rokit · 本地数据恢复失败」，正文说明**原始文件和备份已保留**、
  指出**数据目录**与**诊断方式**，**不**称其为数据库初始化失败。
- 失败状态下**不**以空数据界面继续作为正常应用运行：沿用既有失败启动保护
  （错误框 + 跳过计划清理 + 不启动调度器），并**额外**跳过唯一主推自愈（可能触发写盘）。
- 失败状态下**不**删除 / 改名 / 覆盖正式文件、备份与临时文件。
- 恢复成功与全新安装**不受影响**，正常启动。