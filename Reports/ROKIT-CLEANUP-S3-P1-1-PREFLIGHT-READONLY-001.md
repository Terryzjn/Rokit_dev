# ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001

> **P1-1 实施前只读核查报告**
> 本轮**没有实施 P1-1**，**没有授权任何后续代码修改**。所有结论均为只读核查产出。
> 报告落盘动作本身是本任务书 §六 明确要求的唯一工作区写入。

| 项 | 值 |
|---|---|
| 报告 ID | ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001 |
| 任务性质 | **只读核查（preflight）**，非实施 |
| 执行者 | M3 父会话（具备项目文件写入权限） |
| 日期 | 2026-12-09 |
| 核查对象 | `store.collectAssetReferences(path)` 的设计依据 / 引用来源 / 路径规则 / 异常与 `unconfirmed` 语义 / 接入位置 / 测试方案 |
| 工作区写入 | **仅本报告 1 个新文件**（本任务书 §六 指定路径），无其它任何写入 |

**说明**：本报告中所有 Windows 路径统一以**正斜杠**书写（原路径为反斜杠）；代码片段与行号为**逐字实测**结果。

---

## 1. 核查结论

### 1.1 总结论

**READY FOR GPT REVIEW**（可提交根会话审核）。**GPT-1 已由根会话裁定**（选项 A，见 §13.1）；GPT-2 已收敛为可执行口径，其中 (c) 经复核为**误读并已更正**（见 §13.3 / §13.4）；**GPT-3 仍待裁定**（见 §8、§13.5）。

判定理由：

1. 权威设计对 P1-1 的**职责边界、返回三元组、来源集合、fail-closed 原则**均有明确且已裁定的表述（§2 资料清单、§3 引用来源清单），无「无法查清」的部分。
2. 当前生产代码的**四类来源读取位置全部核实完毕**（§3），未发现设计清单与代码事实之间的**冲突**——只发现**时间差**（pubs 列尚未存在、活动资产尚未接入），而该时间差已被权威设计的 D-13 / §7.0.4 收敛路径**明确覆盖**。
3. 路径规范化的现状与四套实现的差异已用**运行时实测**确认（§5），并定位到 2 个此前未被记录的 fail-open 缺口（§5.4），这些缺口在 P1-1 落地后会**直接进入统一判定入口**，必须由根会话裁定处置方式。
4. 测试矩阵已定稿（§7），可直接作为 P1-1 授权后的验收依据。

### 1.2 分项判定

| 核查项（任务书 §三） | 判定 | 说明 |
|---|---|---|
| 3.1 引用来源清单 | ✅ 已查清 | 四类来源逐项核实到文件/函数/行号，见 §3 |
| 3.2 返回结构与 fail-closed 语义 | ✅ 已查清，**GPT-1 已裁定**：返回形状增加第 4 个标志键 | 见 §4.4、§8、§13.1 |
| 3.3 路径规范化与匹配 | ✅ 已查清，**发现 2 个 fail-open 缺口** | 见 §5.4 与 §8 GPT-3 |
| 3.4 调用方及依赖关系 | ✅ 已查清 | 见 §6 |
| 3.5 测试设计核查 | ✅ 已定稿 | 见 §7 |
| 实施 P1-1 | ❌ **未实施** | 见 §12 |

### 1.3 术语约定：本报告的四类标注

| 标注 | 含义 |
|---|---|
| **【事实】** | 当前生产代码的实测事实，可由给出的路径/行号/片段复核 |
| **【设计】** | 权威设计文件的明确要求（附文件与行号） |
| **【判断】** | 本报告基于事实做的风险推断，**非裁定** |
| **【待裁】** | 权威设计未规定，需根会话裁定 |

---

## 2. 权威资料清单（版本、路径、SHA）

### 2.1 仓库外 · M4 工程师 scratch 目录

根路径：`C:/Users/Administrator/.minimax/agents/m4-engineer/scratch/`
（本轮实测：目录内共 19 个 `*.md`；SHA256 与字节数由 `Get-FileHash -Algorithm SHA256` 现场计算）

| 文件 | SHA256 | 字节 | 行 | 权威性 / 用途 |
|---|---|---|---|---|
| `ROKIT-CLEANUP-S2-B-IMPLEMENTATION-DEPENDENCY-PLAN.md` | `ABD2FDB20BF73407E3D77674913A205C21E8345B46DA20EA3CB5B12302BCD059` | 132,775 | 866 | **主计划**。§6.1/§6.2/§6.3/§6.4 层次与不变量；§7 P1-1 任务定义；§8.4 授权矩阵与三条裁决；§10.1 裁定状态 |
| `ROKIT-CLEANUP-S2-B-S2A-CORRECTIONS-SUPPLEMENT.md` | `8417993561F6B0B8CBC7BE8B9B307850BC406E8A0D0FDF6234AD22673170D267` | 73,740 | 346 | **补充报告**。S2B-C23 为 Q-C 的正式裁定原文（6 条要点） |
| `ROKIT-CLEANUP-S2-B-REVISION-001-CHANGELOG.md` | `138EB44AFDF646DE6107E201963AD1861F6D1A9EC292248AD0E7CB67573B3962` | 9,653 | 111 | REVISION-001 变更登记（§1.3 = Q-C 裁定摘要） |
| `ROKIT-CLEANUP-S2-B-REVISION-001-CHANGELOG-CORRECTION-002-REPORT.md` | `110B66F449453ABEAFB739AA4502521CECBA8DD72BDFC7540C591335C8D231BF` | 10,528 | 116 | 上述变更单的勘误报告 |
| `ROKIT-CLEANUP-S2-A-AUTO-CLEANUP-AUDIT.md` | `74384311034B4281E3EDB2787DE5174A68787EAD46C385CE994275918109418A` | 85,295 | 811 | S2-A 自动清理审计（原始缺陷来源 H1–H24） |
| `ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-REPORT.md` | `28AFC2F0E922651805EDC388F6272F471E2ED03884A008139B8FBC50489B0364` | 66,963 | 524 | **S3 阶段分解报告**。§11 依赖矩阵 D-1…D-16；阶段 C = P1-1/P1-4；§13 场景表 |
| `ROKIT-CLEANUP-U-A-ROOT-DECISIONS-FINAL-RECONCILIATION-003-M3-REPORT.md` | `96CCFD676D2FF1A0753334760A59B39A4DBCC031D760BF77F67F38135DA531AE` | 32,273 | 240 | 根会话 U-A 裁定汇总 |
| `ROKIT-CLEANUP-U-A-AUTHORIZATION-STATE-WORDING-CLARIFICATION-005-M3-REPORT.md` | `6C5D71FD3FDE98298EA0E25E1039754F397F5545E2297C7E395E24FFF0FEA2BD` | 12,960 | 141 | 授权状态措辞澄清 |
| `ROKIT-CLEANUP-U-A-FINAL-RECONCILIATION-COUNT-AND-GATE-CLARIFICATION-004-M3-REPORT.md` | `FCB689EE16DD81A929D0BE421B7B28686A4595EDCD38229D6A467DAEC3D1107E` | 25,477 | 209 | 计数与闸门口径澄清 |
| `ROKIT-CLEANUP-U-A-ROOT-DECISION-RECONCILIATION-001-M3-REPORT.md` | `4F0FE6E93EF36A7FE9479ADA38CCE40A267FBF9376B177A525C37D8855823364` | 22,499 | 131 | U-A 早期对账 |
| `ROKIT-CLEANUP-U-A-ROOT-DECISION-RECONCILIATION-002-M3-REPORT.md` | `00C3D28D47455316545F76690BB688A68ECA568291803A4F386AFC024B1E6C0C` | 28,334 | 190 | U-A 二次对账 |
| `ROKIT-CLEANUP-U-A-003-REPORT-CORRECTION-IMPLEMENTATION-001-M3-REVIEW.md` | `387ACCAD8BE1308AD5D8631734E7A61B1DF26AFF00D431D9D0A1CEC226FE966A` | 12,265 | 123 | U-A 勘误复核 |
| `ROKIT-CLEANUP-U-A-003-REPORT-CORRECTION-IMPLEMENTATION-001-M4-REPORT.md` | `4EB28C9BB3812421E9E73150636C429D19A0FF57BD804D25B5238D65DA991F4B` | 24,017 | 251 | U-A 勘误实施 |
| `ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-CODE-INSPECTION.md` | `7CA35480EA66A6C67000D225829C2D92C2DC8EA91BF634B53BBA3ADFAA271FB4` | 52,480 | 785 | S3 代码逐行勘查 |
| `ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-READING-LOG.md` | `9CCAA100348FF2896045188152EFB9B979F0CAF8DA8A353EDA8B498009F3A6FE` | 35,859 | 387 | S3 阅读日志 |
| `ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M3-REVIEW.md` | `6F8710B87BF74701D48AC7BAC0DD28CC7AFF07C824C02A84A0CABFE62F95A5D8` | 12,957 | 122 | S3 M3 复核 |
| `ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-CORRECTION-001-M4-REPORT.md` | `1928A5E54242819393728872038C7613FC727BD2410E0CF1247A2A6E77601FB7` | 17,915 | 173 | S3 勘误一轮 |
| `ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-CORRECTION-001-M3-REVIEW.md` | `3E6C3C8AAB0E8A7BF4744432D79153F7DD868913ED1290092E37C7E14041F3D0` | 12,868 | 128 | S3 勘误一轮复核 |
| `ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-CORRECTION-002-M4-REPORT.md` | `A293C28743423B233D1742F4A8666C89EB03481FE517A739BFE8DC8E4B3576CB` | 13,567 | 190 | S3 勘误二轮 |
| `ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-CORRECTION-002-M3-REVIEW.md` | `3F93090D48CE8F73F3BB435A2AA485DE4F86A15A712DA78BA3BB7C3031A1BA76` | 11,805 | 132 | S3 勘误二轮复核 |

### 2.2 仓库内 · `C:/workspace/rokit/Reports/`

| 文件 | SHA256 | 字节 | 用途 |
|---|---|---|---|
| `ROKIT-CLEANUP-MINIMAX-HANDOFF-BASELINE-001.md` | `35D82B90C78BF67947C968C5922B9149C9B9D1D81A2FECE31C5E12CAB87C8F99` | 47,151 | 交接基线（任务书指定必读） |
| `ROKIT-MANUAL-CLEANUP-S1.5-GPT-DECISIONS.md` | `3A9785BBC580EC544D9B37C3CC8B49155ED2341B5CA73E30A1842AC11C706FAC` | 24,135 | 根会话 D1–D10 裁定原文（ROADMAP-§10-D 系列的真源） |
| `ROKIT-CLEANUP-MANUAL-CLEANUP-003-roadmap.md` | `D2EEC27A13B56C6C33F8C854BBCE38C1427283071EC9AFF5F777A56C7778835F` | 43,715 | 003 路线图（ROADMAP-§10 所在文件） |

### 2.3 当前生产文件基线（本轮结束时实测）

| 文件 | SHA256 | 行 |
|---|---|---|
| `ai-launch-master/electron/store.js` | `14F5F74C307D9DFC4BE5E7D7AB0711E5680CDF4CCCB68BAEB5F06E57011C99E3` | 3,733 |
| `ai-launch-master/electron/main.js` | `B74B6C38B7563604E404C4E0660670B6351CF65A2BCA039B41082616E9910222` | 6,528 |
| `ai-launch-master/electron/video-temp-cleanup.js` | `C471CFAA167B3FC3E29BB42B4D07CA27A257BF71A318CFA2961B76AA5776A7B5` | 218 |
| `ai-launch-master/electron/video-cache-cleanup.js` | `F6B126204DE572CE6B27099F8AFD800A6CB5692A37F1E8FE839DE198E21DAC54` | 760 |
| `ai-launch-master/electron/video-source.js` | `33AF88162A98211977E1E0DB890F15ED71A9C6E3FCF7A8D39CD1F58A610AF67F` | 610 |
| `ai-launch-master/electron/paths.js` | `F4BA1667BD658D0492F7FC7DA5A936747838101ADBE396C3266200BA38099C2D` | 190 |
| `ai-launch-master/electron/preload.js` | `FCC8C95FCBC9585358E293EBAA564F705544AA273B30B76037722914AFC39289` | 322 |

### 2.4 资料版本一致性声明

**【事实】** 权威设计中的行号引用与当前代码存在**行号漂移**（非语义漂移）：

| 设计文档中的引用 | 当前实际位置 | 漂移原因 |
|---|---|---|
| 主计划 §6.1「沿用 `store.js:3486` 现有形状」 | `_collectPlanVideoReferences` 在 **`store.js:3489`**（3486 现为注释行） | 本专项 P0-1 在该函数内新增 3 行注释 |
| 主计划 §6.4「替换 `store.js:3607` 的直接调用」 | 实际调用在 **`store.js:3630`** | P0-1（+3 行）+ P0-3（`assessFinalVideoCleanup` 内 +13 行注释） |
| 主计划 §6.3 INV-1「清理侧满足（`store.js:3611-3623`）」 | 对应返回块现为 **3631–3670** 区间 | 同上 |
| 主计划 §8.4.1「`main.js:2605`」 | **`main.js:2605`** ✅ 未漂移 | — |

**【判断】** 上述漂移全部由**本专项已完成的 P0-1 / P0-3 增量**造成，**不构成设计失效**；实施 P1-1 时应以**当前行号**为准，并建议在授权时同步更新主计划中的行号引用（属文档修改，需单独授权）。

**【事实】** 主计划与本报告对「四类来源」「三元组」「方案 B」的表述**逐字一致**，无冲突。

---

## 3. 引用来源完整清单及逐项代码证据

### 3.0 设计依据（权威原文）

**【设计】** 主计划 §6.1 L1 块（`ROKIT-CLEANUP-S2-B-IMPLEMENTATION-DEPENDENCY-PLAN.md:472-483`）：

```
L1 引用层         资产引用（作品映射 / 计划阶段 / 发布记录 / 活动资产）
     │  ★ 正式采用：store.collectAssetReferences(path) —— **统一引用枚举入口**
     │  ★ 职责边界：只负责统一枚举引用，**不执行删除或转移**
     │  ★ 聚合四类来源：作品映射 / 计划阶段 / 发布记录 / 活动资产
     │  ★ 必须返回 { references[], unconfirmed, error } 三元组（沿用 store.js:3486 现有形状）
     │  ★ **任一来源查询失败、数据不完整或无法确认 ⇒ 调用方必须保留资产**
     │  ★ 自动清理 / 手动清理 / 作品删除 **共用同一份引用结果**
     │  ★ L1 ↔ L2 双向依赖 —— **已裁定采用方案 B**：
     │     活动资产登记的**写入侧**属 L2，**读取侧**属 L1；**L1 只读不改**
```

**【设计】** 补充报告 S2B-C23（`ROKIT-CLEANUP-S2-B-S2A-CORRECTIONS-SUPPLEMENT.md:401`）：

> **正式采用 `store.collectAssetReferences(path)` 作为统一引用枚举入口**：① **只负责统一枚举引用，不执行删除或转移**；② 聚合**作品映射 / 计划阶段 / 发布记录 / 活动资产**四类引用；③ 返回 `{ references, unconfirmed, error }`；④ **任一来源查询失败、数据不完整或无法确认 ⇒ 调用方必须保留资产**；⑤ 自动清理、手动清理、作品删除**共用同一份引用结果**；⑥ **采用方案 B**：L1 引用层只读取和聚合，L2 生命周期层负责活动资产登记的写入（避免 L1 反向管理 L2）。

**【事实】** Q-C 已在主计划 §10.1（`:952-957`）**关闭**，不再是待澄清项。

---

### 3.1 来源一：作品最新成品映射

| 维度 | 内容 |
|---|---|
| **业务含义** | 某个作品当前登记的「最新成品视频」绝对路径 |
| **数据表 / 字段** | `settings_kv` 表，键 `finalVideo:<workId>`，值为成品视频绝对路径 |
| **键前缀常量** | **【事实】** `store.js:174` `const FINAL_VIDEO_KEY_PREFIX = 'finalVideo:';`（`main.js:2110` 另有一份**独立副本**，注释说明是为避免 store ↔ main 循环依赖） |
| **读取位置** | **【事实】** `store.js:3465` `_listSettingKv(prefix)`（只读前缀查询）<br>**【事实】** `store.js:3591` 附近，`assessFinalVideoCleanup` 内部直接调用 `this._listSettingKv('finalVideo:')` |
| **引用成立条件** | 映射值经规范化后**等于**目标规范化路径；键后缀为 workId（可为空则跳过） |
| **状态分类** | 全部映射均为**活动引用**（用户约定：每个作品只维护一个最新成品视频） |
| **数据缺失 / 异常** | **【事实】** 现有实现 `try { ... } catch (_e) { return {..., reason: '读取作品视频映射失败'} }` ⇒ **fail-closed**（返回 `referenceSourcesComplete: false`） |
| **边界情况** | **【事实】** `if (!k || !v) return;` ⇒ 空值行静默跳过（不报错、不置 `unconfirmed`） |

**【事实】** 现有读取代码（`store.js:3465-3477`）：

```
  // settings_kv 前缀查询（只读）。用于「作品最新成品视频」映射（finalVideo:<workId>）。
  _listSettingKv(prefix) {
    const p = String(prefix || '');
    if (!p) return [];
    if (this.mode === 'sqlite') {
      this.ensureSettingsKvTable();
      return this.all('SELECT k, v FROM settings_kv WHERE k LIKE ?', [p + '%']) || [];
    }
    const kv = (this.data && this.data.settings_kv) ? this.data.settings_kv : {};
    return Object.keys(kv)
      .filter(function (k) { return k.indexOf(p) === 0; })
      .map(function (k) { return { k: k, v: kv[k] }; });
  }
```

**【判断】** SQLite 下 `LIKE '<prefix>%'` 的 `%` 是通配符，若 workId 含 `%` 或 `_`，会产生**前缀越界匹配**（多查出非目标行）。因后缀需再经 `k.slice('finalVideo:'.length)` 还原，实际影响是**可能把无关作品算作引用者** ⇒ 偏保守方向（保留文件），**不构成误删风险**；但属于**枚举不精确**。是否在 P1-1 处理 → 并入 §8 GPT-2 的范围问题。

---

### 3.2 来源二：计划阶段引用

| 维度 | 内容 |
|---|---|
| **业务含义** | 计划阶段中「仍在发布的平台」的 `copy[平台].videoPath` 快照指向该视频 |
| **数据表 / 字段** | `plan_stages.copy[platformId].videoPath` + `plan_tasks`（`work_id / stage_id / platform_id / status`） |
| **读取位置** | **【事实】** `store.js:3489` `_collectPlanVideoReferences(target)`<br>内部：`store.js:3501` `(this.listPlanTasks('') || []).forEach(...)`；`store.js:3505` `(this.listAllPlanStages() || []).forEach(...)`<br>**【事实】** `listAllPlanStages` 定义于 `store.js:1705`；`listPlanTasks` 定义于 `store.js:2103` |
| **引用成立条件** | ① `stage.platforms` 包含该 platformId（平台白名单）；② `stage.copy[platformId]` 是普通对象；③ `copy[platformId].videoPath` 非空且**规范化后等于**目标 |
| **状态分类** | **【事实】** `status === 'done'` 或 `'cancelled'` ⇒ **不阻塞清理**；其余（`pending / running / needs_review / failed / unknown`）⇒ **活动引用（未完成）** |
| **不确定引用** | **【事实】** 有 `videoPath` 快照但 `plan_tasks` 中**查不到对应任务行** ⇒ `unconfirmed = true`，并压入一条 `{workId, stageId, platformId, taskId: '', status: 'unknown'}` |
| **异常处理** | **【事实】** `store.js:3552-3556`（catch 块，P0-1 修复后）：`return { references: [], unconfirmed: true, error: String((e && e.message) || e) };` ⇒ **fail-closed** |
| **边界情况** | **【事实】** 平台已移出该阶段 ⇒ 不再算引用（历史残留快照键同理）；`copy` 段非对象 / 无 `videoPath` / `videoPath` 为空 ⇒ **跳过，不报错** |

**【事实】** 引用条目形状（`store.js:3481` 注释 + 实际压栈）：

```
  //     references[] ：每条 { workId, stageId, platformId, taskId, status }
```

**【事实】** 现有实现的完整判定（`store.js:3505-3550` 摘要）：

```
      (this.listAllPlanStages() || []).forEach(function (s) {
        if (!s) return;
        const platforms = Array.isArray(s.platforms) ? s.platforms : [];
        if (!platforms.length) return;
        const copyObj = (s.copy && typeof s.copy === 'object' && !Array.isArray(s.copy)) ? s.copy : {};
        platforms.forEach(function (pid) {
          const key = String(pid || '');
          if (!key) return;
          const c = (copyObj[key] && typeof copyObj[key] === 'object' && !Array.isArray(copyObj[key])) ? copyObj[key] : null;
          if (!c) return;                                   // 段不存在 / 不是对象 → 跳过
          const vp = String(c.videoPath || '');
          if (!vp || norm(vp) !== target) return;           // 无路径 / 路径不指向目标 → 不是引用
          const task = taskByKey[String(s.work_id || '') + '|' + String(s.id || '') + '|' + key];
          if (!task) {
            // 有待执行计划却没有对应任务行 → 引用关系不可确认，保留文件
            unconfirmed = true;
            references.push({
              workId: String(s.work_id || ''), stageId: String(s.id || ''),
              platformId: key, taskId: '', status: 'unknown'
            });
            return;
          }
          references.push({
            workId: String(s.work_id || ''), stageId: String(s.id || ''),
            platformId: key,
            taskId: String(task.id || ''), status: String(task.status || '')
          });
        });
      });
```

**【判断】** 来源二是当前**唯一**已在 `references[]` 中落地的来源，也是 P1-1 必须**沿用其形状**的既有基线。

---

### 3.3 来源三：历史发布记录（pubs）

| 维度 | 内容 |
|---|---|
| **业务含义** | 已发布记录若仍指向该视频 ⇒ 视频在发布链路上仍被使用 ⇒ 不得删除/转移 |
| **数据表 / 字段** | **【事实】** `pubs` 表；**当前 schema 中不存在 `video_path` 列** |
| **证据 1 · 建表** | **【事实】** `store.js:219-222`（v1 迁移）：<br>`CREATE TABLE IF NOT EXISTS pubs (`<br>`  id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT, platform TEXT,`<br>`  title TEXT, body TEXT, tags TEXT, time TEXT, created_at TEXT`<br>`);` |
| **证据 2 · 写入列清单** | **【事实】** `store.js:1431-1436`（`addPub` 的 INSERT）：<br>`INSERT INTO pubs (work_id, platform, title, body, tags, time, platform_id, status, url, error, video_id, batch_id, publish_mode, publish_account, pub_key, created_at)`<br>`VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`<br>⇒ 16 个插入列 + `id` = **17 列**，**无 `video_path`** |
| **证据 3 · schema 版本** | **【事实】** `store.js:153` `const CURRENT_VERSION = 12;` ⇒ **pubs 仍为 v12** |
| **读取位置** | **【事实】** `store.js:1351` `listPubs()` → `SELECT * FROM pubs ORDER BY created_at DESC`（SQLite）／ `this.data.pubs`（JSON） |
| **当前可枚举性** | ❌ **不可枚举** —— 数据层无法表达「发布记录指向哪个视频」 |
| **历史行 video_path 为空** | **【待裁】** **当前无该列 ⇒ 无从谈起**。列在 P1-2 才引入；届时历史行一律为空。**【设计】** 主计划 §6.4 第 2 步：「历史行 video_path 为空 ⇒ **保守保护**（Q1 明确『不能因路径为空就放行清理』）」；**【设计】** §10.2 R-b 明确把「是否一律保守保护（可能永久保留孤儿）」列为**实施期需裁定**，归属 **P1-2**（非 P1-1） |
| **P1-1 的处境** | **【判断】** P1-1 被明确「**禁止改 schema、禁止新增表**」（主计划 §7 P1-1 授权文件范围），因此来源三在 P1-1 阶段**在数据层不可达**。若 P1-1 仍声称「已聚合四类来源」，则与事实不符 → 落入 §4.4 的表达力缺口 |

**【事实】** 已知同名字段陷阱：`store.js:498` 的 `video_path` 属于**已废弃的 `video_cleanup_locks` 表**（v11 迁移遗留，业务零影响），**与 `pubs` 无关**。实施 P1-1 时若以 grep 定位 `video_path` 会命中此表，须避免误判。

---

### 3.4 来源四：活动资产

| 维度 | 内容 |
|---|---|
| **业务含义** | 当前会话中仍在写入/使用中的录屏或视频资产（进程内占用） |
| **存储载体** | **【事实】** `video-source.js:312` `const _internalStore = new Map(); // assetId -> VideoAsset (含 filePath)` —— **纯内存**，重启即失忆 |
| **读取位置** | **【事实】** `video-source.js:345` `function listInternalAssets()` |
| **返回形状** | **【事实】** `Array<{id, filePath, sourceType, fileSize}>`（**新建副本数组**，不暴露内部 Map 与对象引用） |
| **引用成立条件** | `asset.filePath` 规范化后等于目标路径 |
| **异常 / 数据异常** | **【事实】** `video-source.js:345-364`：**纯只读**；条目不是对象 ⇒ 抛错；**枚举失败直接抛 Error，e.code = 'ROKIT_LIST_INTERNAL_ASSETS_FAILED'，绝不 catch 后返回空数组**<br>**【设计】** 该「失败即抛」语义已被明确列为**不可更改的红线**：S3 报告阶段 F「**禁止**改 `listInternalAssets` 的只读语义（**含『失败即抛』语义**）」 |
| **当前接入状况** | **【事实】** 自动侧（`video-temp-cleanup.js`）**0 枚举**；手动侧（`video-cache-cleanup.js`）**仅 recorder 组**枚举（`video-cache-cleanup.js:247` `collectActivePaths(group)`，调用点 `:317`、`:610`）⇒ **final 组两侧都不枚举** |
| **L1/L2 边界** | **【设计】** 方案 B：**L1 只读、L2 写入**。S3 报告 §12.2 补充约束：「P2-5 的落盘载体键格式必须与 P1-1 的 L1 读取路径**共用同一常量定义**，且 **L1 不得承担写入职责**」 |

**【事实】** `video-cache-cleanup.js:247-259` 的现有 fail-closed 实现（可直接作为 P1-1 的**读侧**参照）：

```
  function collectActivePaths(group) {
    let list;
    try {
      list = listInternalAssets();
    } catch (err) {
      return {
        ok: false, reason: 'active-scan-failed',
        error: errCode(err)
      };
    }
    if (!Array.isArray(list)) {
      return { ok: false, reason: 'active-scan-failed', error: 'not-an-array' };
    }
```

**【事实】** 现有**依赖注入**先例：`video-cache-cleanup.js:163-172` 已通过 `opts.listInternalAssets` 注入活动资产枚举器，缺省时 `require('./video-source').listInternalAssets()`。这是代码库中**既有的**「让上层注入读侧依赖」范式。

---

### 3.5 来源清单完整性核对

**【设计】** 主计划 §6.1 与 S2B-C23 一致声明四类来源：作品映射 / 计划阶段 / 发布记录 / 活动资产。

**【事实】** 本轮已逐项回到当前代码确认，**没有发现第五类引用来源**。佐证：

1. 全仓库对 `assessFinalVideoCleanup` 的生产调用点共 **4 处**（§6.1），全部经由 `store.js` 的单一判定实现。
2. `store.js` 中所有与「路径 ↔ 作品/计划/发布/资产」相关联的读取入口已全部定位：`settings_kv`（映射）、`plan_stages`/`plan_tasks`（计划）、`pubs`（发布）、`video-source._internalStore`（活动）。
3. `store.js:498` 的 `video_cleanup_locks.video_path` 属**已废弃表**，无任何代码读写（v11 迁移注释明确「本表不再有任何代码读写」）。

**【判断】** 四类来源清单**完整**。P1-1 实现时**不得**新增或删减来源。

---

## 4. 返回结构与 fail-closed 语义矩阵

### 4.1 既定返回结构

**【设计】** `{ references, unconfirmed, error }` 三元组（主计划 §6.1、§6.4 第 1 步、补充报告 S2B-C23）。

**【事实】** 三元组形状的**既有实现在** `store.js:3489` `_collectPlanVideoReferences`：

```
    return { references: references, unconfirmed: unconfirmed, error: '' };
    // 异常分支：
    return { references: [], unconfirmed: true, error: String((e && e.message) || e) };
```

**【事实】** `store.js:3480-3483` 的字段语义注释（权威口径，原文）：

```
  //   返回 { references, unconfirmed, error }
  //     references[] ：每条 { workId, stageId, platformId, taskId, status }
  //     unconfirmed  ：存在「有快照但查不到任务行」的引用 → 引用关系不可确认
  //     error        ：读取过程抛错（调用方必须按「无法确认」处理，绝不当作无引用）
```

### 4.2 三字段语义（按既有实现 + 权威设计归纳）

| 字段 | 类型 | 语义 | 空/默认语义 |
|---|---|---|---|
| `references` | `Array` | **已确认成立**的引用条目集合。每条描述「谁在引用」 | `[]` = **没有已确认引用**，**不等于**「确认无引用」 |
| `unconfirmed` | `boolean` | 存在**引用关系无法确认**的情形（有快照但查不到任务行；或任一来源不可枚举）⇒ **必须保留资产** | `false` = 本次枚举**未发现**不确定引用，**不等于**「全部来源已完整核实」 |
| `error` | `string` | 读取过程抛错的**真实错误文本**（非错误码、非空串占位） | `''` = 本次枚举**未捕获到异常**，**不等于**「枚举完整」 |

### 4.3 场景 × 预期结果矩阵

**【设计】** 四类状态行为表（主计划 §7.0.3，`:615-628`）与 `referenceSourcesComplete` 的四格定义（S3 报告 §16.2，`:271-276`）：

| # | 场景 | `references` | `unconfirmed` | `error` | `referenceSourcesComplete` | 调用方行为 |
|---|---|---|---|---|---|---|
| ① | **找到一个或多个确定引用** | 非空 | `false` | `''` | `true` | **保留**（不得删） |
| ② | **没有找到引用，且所有应检查来源均已成功、完整核实** | `[]` | `false` | `''` | `true` | **允许**删除/转移 |
| ③ | **任一来源读取失败（抛错）** | 已收集部分（可能 `[]`） | `true` | 真实错误文本 | `false` | **保留** |
| ④ | **任一来源数据结构异常或无法完整枚举** | 已收集部分 | `true` | 真实错误文本 | `false` | **保留** |
| ⑤ | **历史发布记录存在，但 video_path 为空** | 见下 | — | — | — | **【待裁】**（§8 GPT-1） |
| ⑥ | **引用记录存在，但无法确认其对应文件身份或路径** | 可含该条 | `true` | — | `false` | **保留** |
| ⑦ | **部分来源成功、部分来源无法确认** | 已确认部分 | `true` | — | `false` | **保留** |
| ⑧ | **path 本身为空、非法或无法规范化** | `[]` | `true` | 错误文本 | `false` | **保留**（不得进入任何删除路径） |

**【设计】硬性约束（主计划 §7.0.2，`:610-613`）**：

> 1. 该标志位**只能**由统一枚举入口（`store.collectAssetReferences(path)`）产生；在其落地前，P0-3 的临时闸门**必须以「来源不完整」为默认假设**（fail-closed），**不得**以「当前实现里只查了计划」为依据声称「已确认无引用」。
> 2. **禁止**用 `references.length === 0`、`unconfirmed === false`、或任何现有返回字段的组合**推导出** `referenceSourcesComplete === true`。
> 3. P0-3 闸门**只在统一判定完整接入后自动失效**（见 §7.0.4），**不得**演变为「final 组永不自动清理」的业务规则。

**【事实】** P0-3 已把这条约束落进生产代码（`video-temp-cleanup.js:204`）：

```
      if (gateEnabled && verdict.referenceSourcesComplete !== true) {
        skip(filePath, (verdict.reason ? String(verdict.reason) + '；' : '') + '引用来源不完整，保留');
        return false;
      }
```

**【事实】** 场景⑧在当前代码中的**既有守卫**：`store.js:3575-3580`

```
    const raw = String(videoPath == null ? '' : videoPath).trim();
    const norm = function (p) { /* ... */ };
    const target = norm(raw);
    if (!target) {
      return { ok: false, eligible: false, managed: false, latestWorkIds: [], references: [], referenceSourcesComplete: false, reason: '缺少视频路径' };
    }
```

> ⚠️ **【判断】实测发现此守卫存在漏洞**：`norm('')` = `path.resolve('')` = **当前工作目录**（非空串！）。因此 `videoPath = ''` 会通过 `if (!target)` 守卫，把 **cwd 当作真实目标路径**继续枚举。详见 §5.4 缺口 B。**P1-1 必须处理此边界**（否则「空路径」场景⑧的实际行为与设计意图不符）。

### 4.4 三元组的表达力缺口（关键待裁项）

**【待裁】GPT-1** —— **【判断】** 三元组 `{references, unconfirmed, error}` **没有字段可以表达「某个来源尚未实现/不存在」**：

- 场景③/④（来源**查询失败**）可由 `error` 表达。
- 场景⑦（来源**无法确认**）可由 `unconfirmed=true` 表达。
- 但 **P1-1 落地时，来源三（pubs）因无 `video_path` 列而「查不到」、来源四（活动资产）尚未接入** —— 这**不是失败**，不是「无法确认」，而是**该来源不存在**。
- 若 P1-1 对这两类来源返回 `references=[] / unconfirmed=false / error=''`，则**调用方无法区分**「已确认无引用」与「这两个来源还没接入」⇒ 与主计划 §7.0.2 硬性约束 2 **实质冲突**。
- `referenceSourcesComplete` 标志位由 `assessFinalVideoCleanup` 产出（不在三元组内），若它依赖「哪些来源已就绪」的**带外知识**，则该知识在 P1-1 / P1-2 / P1-4 三个落地时点之间会**分三次变化**，存在**漂移风险**。

**【事实】** S3 报告 §11.1 D-13 已明确该时间差并给出结论：

> **D-13** P0-3 → P1-1 完整版；P1-1+P1-2+P1-4 → 取代 P0-3 … **需**：P0-3 必须带**显式标志位** `referenceSourcesComplete`（不得从 `references.length` 推导）+ 单点关闭开关 + 关闭时的迁移证据

**【事实】** 主计划 §7.0.4（`:641-647`）的迁移步骤第 5 步：

> **四者完成后** `referenceSourcesComplete` 才可能为 `true` ⇒ **状态 ②（「已确认无引用」）首次可达**

⇒ 即：**P1-1 单独落地时，`referenceSourcesComplete` 必须恒为 `false`**（= 场景④「部分来源缺失」）。这一点是**设计已定的**，不需要裁定；但**用什么机制表达「哪几个来源缺失」**，设计未规定 → 列入 §8 GPT-1。

---

## 5. 路径规范化现状及未决风险

### 5.1 现有实现的完整清单（4 套语义，6 个实现点）

**【事实】** 本轮通过 grep + 逐行阅读确认：

| # | 位置 | 函数 / 常量 | 语义 | 严格度 |
|---|---|---|---|---|
| 1 | `store.js:3496`（`_collectPlanVideoReferences` 内 `norm`） | `path.resolve(String(p || ''))` + win32 转小写；catch 返回 `''` | **不 trim**；空串 → **cwd** | 宽松 |
| 2 | `store.js:3579`（`assessFinalVideoCleanup` 内 `norm`） | 同上 | 同上，但**调用前已 trim**（`store.js:3575`） | 略严 |
| 3 | `main.js:2591` `_normVideoPath(p)` | `path.resolve(String(p == null ? '' : p))` + win32 转小写 | 注释称「与 store.assessFinalVideoCleanup 同口径」 | 略严（输入 null 保护） |
| 4 | `video-cache-cleanup.js:41` `normalizeAbs(p)` | 非字符串 **抛 TypeError('path-not-string')**；trim 后空串 **抛 Error('path-empty')**；`path.resolve` | **严格** | 严格 |
| 4b | `video-cache-cleanup.js:50` `pathKey(p)` | **仅小写，不 resolve** | 用于集合键 | 极简 |
| 4c | `video-cache-cleanup.js:64` `tryRealpath(fsMod, p)` | `realpathSync` 失败返回 `null` | **手动侧独有** | — |
| 4d | `video-cache-cleanup.js:72` `checkPathComponents(fsMod, rootReal, targetReal)` | 逐级检查 symlink / junction / 目录 / 逃逸 | **手动侧独有** | — |

**【事实】** 关键不对称（两处 `norm` 逐字对照）：

```
// store.js:3496 —— 计划来源侧（不 trim）
    const norm = function (p) {
      try {
        const r = path.resolve(String(p || ''));
        return process.platform === 'win32' ? r.toLowerCase() : r;
      } catch (_e) { return ''; }
    };
```

```
// store.js:3575 + 3579 —— 判定侧（先 trim）
    const raw = String(videoPath == null ? '' : videoPath).trim();
    ...
    const norm = function (p) {
      try {
        const r = path.resolve(String(p || ''));
        return process.platform === 'win32' ? r.toLowerCase() : r;
      } catch (_e) { return ''; }
    };
```

### 5.2 运行时实测（本轮实际执行）

**【事实】** 探针脚本写入 `%TEMP%/rokit_p11_path_probe.js` 与 `%TEMP%/rokit_p11_path_probe2.js`（**工作区外**），用 node 执行；`platform = win32`，`cwd = C:/workspace/rokit`。

**探针 1 —— store.js 口径 vs video-cache-cleanup.js 口径：**

| 输入 | `storeNorm`（store.js 口径） | `cacheNorm`（cache 口径） |
|---|---|---|
| `''`（空串） | **`C:/workspace/rokit`**（= cwd） | 抛 `path-empty` |
| `'   '`（纯空格） | **`C:/workspace/rokit/   `** | 抛 `path-empty` |
| `null` | **`C:/workspace/rokit`** | 抛 `path-not-string` |
| `undefined` | **`C:/workspace/rokit`** | 抛 `path-not-string` |
| `123`（数字） | `C:/workspace/rokit/123` | 抛 `path-not-string` |
| `'video.mp4'`（相对） | `C:/workspace/rokit/video.mp4` | `C:/workspace/rokit/video.mp4` |
| `'./video.mp4'` | `C:/workspace/rokit/video.mp4` | `C:/workspace/rokit/video.mp4` |
| `'../video.mp4'` | `C:/workspace/video.mp4` | `C:/workspace/video.mp4` |
| `'C:/Users/T/a.mp4'` | `c:/users/t/a.mp4` | `C:/Users/T/a.mp4` |
| `'c:/users/t/A.MP4'` | `c:/users/t/a.mp4` | `C:/Users/T/A.MP4` |
| `'/tmp/a.mp4'`（POSIX 风格） | `c:/tmp/a.mp4` | `C:/tmp/a.mp4` |
| `'C:/Users/T/'`（尾分隔符） | `c:/users/t` | `C:/Users/T` |
| `'C://Users/T/a.mp4'`（双分隔符） | `c:/users/t/a.mp4` | `C:/Users/T/a.mp4` |
| `'C:/Users/T/x/../a.mp4'` | `c:/users/t/a.mp4` | `C:/Users/T/a.mp4` |
| 超长串（5000 个 x） | 正常 resolve（**无长度上限保护**） | 同左 |
| 含 NUL 字符 | **原样保留，未被拒绝** | 同左 |

**探针 2 —— trim 不对称实测：**

| 输入 | 不 trim（计划来源侧） | 先 trim（判定侧） | 相同？ |
|---|---|---|---|
| `'  C:/Users/T/a.mp4'`（首空格） | `C:/workspace/rokit/  C:/users/t/a.mp4` | `c:/users/t/a.mp4` | ❌ **否** |
| `'C:/Users/T/a.mp4  '`（尾空格） | `c:/users/t/a.mp4  ` | `c:/users/t/a.mp4` | ❌ **否** |
| `'  C:/Users/T/a.mp4  '` | `C:/workspace/rokit/  C:/users/t/a.mp4  ` | `c:/users/t/a.mp4` | ❌ **否** |
| `'C:/Users/T/a  .mp4'`（内嵌双空格） | `c:/users/t/a  .mp4` | `c:/users/t/a  .mp4` | ✅ 是 |
| `'C:/Users/T/a.mp4'` | `c:/users/t/a.mp4` | `c:/users/t/a.mp4` | ✅ 是 |

### 5.3 结论：当前路径处理的能力与缺口

| 议题 | 现状 | 标注 |
|---|---|---|
| 相对路径 | `path.resolve` ⇒ 相对 **cwd** 解析 | **【事实】** |
| 绝对路径 | 支持 | **【事实】** |
| 分隔符 | `path.resolve` 统一为平台分隔符 | **【事实】** |
| 大小写 | win32 下**转小写** ⇒ 不区分大小写 | **【事实】** |
| `..` | `path.resolve` 归一化 | **【事实】** |
| **符号链接 / junction** | **store.js 侧完全无 realpath、无分量检查**（仅手动侧有） | **【事实】** |
| **文件不存在时** | 仍能匹配引用（纯字符串比较，不 stat） | **【事实】** |
| **误判同一文件** | symlink 别名 ⇒ 同一文件被判为**不同**（漏检引用，偏保守方向：保留） | **【判断】** |
| **误判不同文件** | `resolve` 归一 + 小写 ⇒ 可能性极低；主要风险来自 §5.4 缺口 B 的 cwd 退化 | **【判断】** |
| **可复用统一实现** | **不存在**。4 套语义各异；最严格的一套在 `video-cache-cleanup.js`（P2-6 范围） | **【事实】** |
| **NUL 字符 / 超长串** | 均未被拒绝 | **【判断】**（影响低：仅由内存中的脏数据触发） |

### 5.4 未决风险：两处 fail-open 缺口（本轮新发现）

> **【判断】** 以下两处是本轮**运行时实测**新发现的缺口，**均不在既有报告的记录中**。

#### 缺口 A（严重）：计划来源的「不 trim」⇒ 引用**静默漏检**

**机制**：`store.js:3512` 的匹配条件是 `norm(vp) !== target`（**存储值**侧），而 `target` 来自 `store.js:3577` `norm(raw)`（**调用方**侧，已 trim）。

**若存储的 `copy[平台].videoPath` 带首/尾空格**：

- 调用方传入真实磁盘路径 `C:/Users/T/a.mp4` ⇒ `target = 'c:/users/t/a.mp4'`
- 存储值 `'  C:/Users/T/a.mp4'` ⇒ 存储侧 `norm` = `'C:/workspace/rokit/  C:/users/t/a.mp4'`（**退化为 cwd 相对路径**）
- ⇒ **两者不相等 ⇒ 该计划引用被静默丢弃**，`unconfirmed` 仍为 `false`，`error` 仍为 `''`

**后果**：**一条真实的、未完成的计划引用被漏检**，而返回的 `unconfirmed=false / error=''` 会让调用方误以为「该来源已完整核实且无引用」。**这与 INV-1 / INV-4 / INV-5 的保护意图直接冲突**。

**影响面**：`copy[平台].videoPath` 的写入点实测为 `store.js:3801`（`plat.videoPath = vp;`）与 `main.js:630 / 2135 / 2156 / 2380 / 2402 / 5606`。**【事实】** 写入侧均未见对空白字符的**显式**裁剪（除 `String(...)==null?'':` 转换）；因此该缺口在当前写入路径下**触发概率低但非零**（历史数据、外部写入、渲染层输入均可能带入）。

**建议**：P1-1 在统一枚举入口内**统一 trim**（或统一采用 `video-cache-cleanup.js` 的严格 `normalizeAbs` 口径）。**【待裁】** 是否属 P1-1 范围 → §8 GPT-3。

#### 缺口 B（中）：空路径 ⇒ cwd 退化

**机制**：`store.js:3577-3580` 的守卫 `if (!target)` **永不成立**，因为 `path.resolve('')` = cwd（非空串）。

**后果**：`assessFinalVideoCleanup('')` 与 `assessFinalVideoCleanup('   ')` 会**以 cwd 为目标**继续枚举。

**【事实】** 缓解证据：`video-temp-cleanup.js:155-164` 已**显式短路**空路径：

```
  const norm = function (p) {
    if (p === null || p === undefined) return '';
    const raw = String(p);
    if (!raw) return '';
    try {
      const r = path.resolve(raw);
      return process.platform === 'win32' ? r.toLowerCase() : r;
    } catch (_e) { return ''; }
  };
```

⇒ **自动清理链路侧已防住**，但 `main.js:2179-2180`（旧成品清理资格）、`main.js:89`（手动侧服务）、`store.js:3574`（`assessFinalVideoCleanup` 本身）**三处仍无同等短路**。

**【待裁】** 是否在 P1-1 内统一收口 → §8 GPT-3。

### 5.5 明确不属于 P1-1 的项

**【设计】** 主计划 §8.4.2 裁决 C 与 S3 报告阶段 F：

- `video-cache-cleanup.js` 的 **realpath 分量检查 / identity 复核 / 新鲜度窗口** ⇒ **P2-6 独占**（「只增检查项，不改枚举逻辑」）。
- `store.js` 侧的 realpath / symlink 分量检查 ⇒ **P2-6 / P2-4** 范围，P1-1 **不应扩展**。
- **【判断】** §5.3 表中「可复用统一实现」一项**在 P1-1 内不应实现**（会把 P2-6 的内容提前拉入 P1-1，破坏 §8.4.2 裁决 C 的 owner 划分）。P1-1 只需**在统一入口内保证口径自洽**。

---

## 6. 生产调用关系与后续依赖图

### 6.1 当前（已实现）生产调用关系

**【事实】** 全仓库 `assessFinalVideoCleanup` 的**生产调用点共 4 处**：

| # | 位置 | 调用形态 | 所属链路 |
|---|---|---|---|
| 1 | `video-temp-cleanup.js:192` | `store.assessFinalVideoCleanup(filePath, { managed: true })` | **自动清理**（final 组） |
| 2 | `main.js:89` | `store.assessFinalVideoCleanup(filePath, { managed: true })`（经 `__videoCacheService.assessFinalVideo`） | **手动清理**（服务注入） |
| 3 | `main.js:2179-2180` | `store.assessFinalVideoCleanup(String(prev), { managed: isInsideFinalVideoDir(prev) })` | **换成品后的旧成品清理资格**（只读诊断） |
| 4 | `main.js:6250` → `video-temp-cleanup.js` | 间接（`cleanupTempFinalVideos(store, {...})`） | **自动清理 IPC 入口** |

**【事实】** 手动侧 `video-cache-cleanup.js:15` 的文档注释声明「final 引用保护：复用 `store.assessFinalVideoCleanup(filePath, { managed: true })`」，实际调用经由 `main.js:89` 注入的 `assessFinalVideo` 服务。

**【事实】** `main.js:82-90`：

```
    // final 引用判定：复用 store.assessFinalVideoCleanup，store 未就绪时抛专用错误码
    assessFinalVideo: function (filePath) {
      if (!store) {
        const e = new Error('store-unavailable');
        e.code = videoCacheCleanup.STORE_UNAVAILABLE_CODE;
        throw e;
      }
      return store.assessFinalVideoCleanup(filePath, { managed: true });
    },
```

**【事实】** 自动清理链路的完整调用链：

```
renderer  index.html:15630 / 15668 / 21283 / 21310 / 21345
          -> window.api.videoTempCleanup(_keep)          [index.html:14511]
          -> preload.js:237  videoTempCleanup: (protectPath) => ipcRenderer.invoke('video-temp:cleanup', protectPath || '')
          -> main.js:6242   ipcMain.handle('video-temp:cleanup', function (_e, protectPath) { ... })
          -> main.js:6250   videoTempCleanup.cleanupTempFinalVideos(store, {...})
          -> video-temp-cleanup.js:192  store.assessFinalVideoCleanup(filePath, { managed: true })
          -> store.js:3630  this._collectPlanVideoReferences(target)
```

**【事实】** `preload.js:237` 是**单位置参数**（只传一个字符串），因此 `opts.gateEnabled` **无法从渲染层注入**；`main.js:6250` 的 opts 只含 `isManaged` / `protectPaths`。⇒ **P0-3 的 `gateEnabled` 开关当前在生产路径上恒为默认（开启）**，与设计意图一致（fail-closed 默认）。

**【事实】** 全仓库 `gateEnabled` 命中：仅 `video-temp-cleanup.js` 4 处（2 注释 + 定义 + 使用）+ `tests/p03-final-video-cleanup-gate.test.js` 3 处；`store.js` **0 命中**；**无 env / 配置文件开关**。

### 6.2 计划中的调用关系（**尚未实现**，仅设计）

**【设计】** 主计划 §6.4 收敛路径：

```
第 1 步（P1-1）：建立唯一枚举入口 store.collectAssetReferences(path)
   -> 内部聚合 4 类来源：finalVideo: 映射 / 计划阶段 copy[].videoPath / pubs.video_path / 活动资产登记
   -> 返回 { references[], unconfirmed, error }（沿用 store.js:3486 的现有形状）
   -> 失败即 error => 调用方一律不删（INV-1）
   -> 消费方：assessFinalVideoCleanup 改为调用它（替换 store.js:3607 的直接调用）

第 2 步（P1-2）：让 pubs 真正可表达 —— v13 加 video_path 列 + 停止级联删除
第 3 步（P1-3/P1-4）：统一「什么是成品文件」+ 统一「活动资产枚举」
第 4 步（P2-1）：删除侧改调统一判定
   -> main.js:2605-2632 退役，改为 store.assessDeleteWorkVideo(path, excludeWorkId)
   -> 该函数内部复用 collectAssetReferences，**不是第三套逻辑**
   -> 失败 => 整组不删（修掉 main.js:2609 fail-open）
```

### 6.3 依赖图

```
              +---------------------------------------------------+
              |  L1  store.collectAssetReferences(path)             |  <- **P1-1 本体**
              |  聚合 4 类来源 / 只读 / 返回 {references,            |
              |           unconfirmed, error}                       |
              +---+-----------+-----------+-----------+-----------+
        来源1 作品映射   来源2 计划阶段  来源3 pubs   来源4 活动资产
        settings_kv      plan_stages/   video_path   _internalStore
        已可读           plan_tasks     P1-2 才存在  P1-4 接入
        (store.js:3465)  (store.js:3489)              (video-source.js:345)
              |               |             |             |
              +---------------+------+------+-------------+
                                     v
              +---------------------------------------------------+
              | L3  store.assessFinalVideoCleanup(path, opts)     |  <- **P1-1 判定实现**
              |  产出 referenceSourcesComplete（显式标志位）        |
              +---+-----------+-----------+-----------------------+
        +---------+          |           |
        v                    v           v
  自动侧              手动侧          删除侧
  video-temp-         video-cache-    main.js:2605
  cleanup.js:192      cleanup.js      _collectVideoMappingOwners
  (P1-1 改调用)       <- main.js:89   **P2-1 独占**
  + P0-3 闸门         (P1-1 改调用)
  (P0-3 已落地)       + P1-4 活动枚举
```

### 6.4 后续子任务对 P1-1 的依赖（**均为计划中，尚未实现**）

**【设计】** S3 报告 §11.6 + §11.1 + 主计划 §6.4：

| 后续子任务 | 依赖 P1-1 的内容 | 依赖不满足的风险（原文） |
|---|---|---|
| **P1-2**（pubs v13） | P1-1 的**接口形态** | P1-2 依赖 P1-1 接口形态确定；**需单独授权 schema 迁移** |
| **P1-4**（活动枚举） | P1-1 | 公共枚举函数可先提取；**接入统一集合需 P1-1** |
| **P2-1**（删除侧改用统一判定） | P1-1 | 「删除侧无判定可调 => 只能继续用只查 finalVideo: 的 _collectVideoMappingOwners => **计划/pubs/活动资产引用的视频被物理删除**（H2）」 |
| **P2-4**（stale 映射） | P1-1 | 「stale 判定与统一引用集合冲突 => 同一文件两套结论」；**须复用 P1-1 的枚举结果，不得另查** |
| **P3-2**（unlinkedVideos） | P1-1 | 「『无其它引用』的判定不全 => 转移把『未被查到引用』误判为『无引用』=> **文件被转移到 unlinked 后仍被活动引用**」；**只加目录键可先做，但启用转移必须等 P1-1** |
| **P3-4**（异常退出回收） | P1-1 + P1-4 | 「启动即误删未完成会话的临时视频」 |
| **P3-6**（换映射处理旧成品） | P1-1 | 「另写一套判定 => 第三套逻辑」；**P3-6 明确「复用 P1-1 判定，无独立逻辑」** |
| **P4-2**（5×5 矩阵契约测试） | P1-1 + P1-2 | 「矩阵缺『发布记录引用』一维 => 该维无覆盖」 |
| **P0-2** | 与 P1-1 **并行** | 「**标记形状必须与 L1 三元组字面一致**（否则 P1-1 落地需二次改造）」 |

### 6.5 P0-2 的现状与 P1-1 的衔接风险（**重要**）

**【事实】** P0-2 **本轮未实施**（工作区未跟踪/修改文件中不含 `main.js:2605` 的契约改造）。当前 `main.js:2605-2626` 仍返回旧形状：

```
function _collectVideoMappingOwners(targetPath, excludeWorkId) {
  const out = { realWorkIds: [], draftOwnerIds: [] };
  const target = _normVideoPath(targetPath);
  if (!target) return out;
  if (!store || typeof store._listSettingKv !== 'function') return out;
  let rows = [];
  try { rows = store._listSettingKv(FINAL_VIDEO_KEY_PREFIX) || []; } catch (_e) { return out; }
  ...
```

**【事实】** 其中 `main.js:2609`（store 不可用）与 `main.js:2611`（枚举抛错）**两处均返回空 owners => fail-open**，与主计划 §6.3 INV-1 / INV-5 的「违反」判定逐字对应。

**【判断】** 因此 **P0-2 尚未实施** ⇒ S3 报告 §11.3 的「P0-2 可与 P1-1 并行」与 §8.4.2 裁决 B 的「P0-2 独占 `_collectVideoMappingOwners` 契约」**均未兑现**。P1-1 授权后若先落地 P1-1 而 P0-2 未落地，则**删除侧仍处于 fail-open 状态**（P1-1 的价值暂时无法在删除侧体现）。这**不是 P1-1 的缺陷**，但**影响 P1-1 的验收口径**：P1-1 的验收证据应聚焦「自动侧 + 手动侧」的一致性，删除侧一致性需等 P2-1（或先行 P0-2）。

**【事实】** 另有一项与 P1-1 直接相关：**S3 报告阶段 C（`ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-REPORT.md:457-466`）把 P1-1 与 P1-4 合并为「阶段 C」**，且授权边界包含 `electron/video-source.js`（活动枚举出口，属 P1-4）与 `tests/work-video-reclaim.test.js` 的 `makeStore` mock 扩展（见 R-A）。而主计划 §7 P1-1 行的授权文件范围**不含** `video-source.js`。⇒ **两份权威文件对「P1-1 是否含 P1-4」的划分不一致** → 列入 §8 GPT-2。

## 7. P1-1 最小充分测试矩阵

### 7.1 测试环境约定

**【事实】** 项目已有的安全隔离测试环境：`ai-launch-master/tests/helpers/plan-store.js`

| API | 用途 |
|---|---|
| `H.loadStoreFresh(blockNodeSqlite)` | 载入**全新**的 `store` 模块实例。`false` => 仅屏蔽 `better-sqlite3`、走 **Node 内置 node:sqlite（真 SQLite）**；`true` => 同时屏蔽 `node:sqlite`、走 **JSON 文件兜底**分支 |
| `H.makeTmpDir()` | `os.tmpdir()` 下 mkdtemp 临时目录 |
| `H.rmTmpDir(dir)` | 递归删除临时目录 |
| `H.seedWork(store, id, name, createdAt)` | 落库一个真实作品 |
| `H.stage(id, opts)` | 构造计划阶段（含 `platforms` / `copy`） |
| `H.FUTURE` | 未来时间常量 |

**【事实】** 该 helper 的头部注释明确：`better-sqlite3` 原生模块与当前 Node ABI 不匹配（135 vs 137）是**改动前既有**的环境问题，**两条路径都是生产代码的真实分支**。

**【事实】** 现有同类测试文件（可直接参照与扩展）：

| 文件 | 用途 | 现用例数 |
|---|---|---|
| `tests/plan-video-lifecycle.test.js` | 计划引用生命周期、P0-1 回归 | 29 |
| `tests/p03-final-video-cleanup-gate.test.js` | P0-3 闸门四类状态 | 14 |
| `tests/work-video-reclaim.test.js` | 删除侧回收（P0-2 目标文件） | 31（设计口径） |
| `tests/video-temp-cleanup.test.js` | 自动清理链路 | — |
| `tests/video-cache-cleanup.test.js` | 手动清理链路 | — |
| `tests/store.test.js` / `tests/store-json.test.js` | SQLite / JSON 双模式 | — |

**【设计】** 红→绿要求（S3 报告阶段 C + P0-1 / P0-3 验收口径）：

- **必须**在**真实 Store 实例**上注入异常（覆写 `store.listPlanTasks` / `store.listAllPlanStages` 使其抛错），**禁止**用手写 mock 替代生产实现（S3 报告 §9.2 缺陷①）。
- **必须**在**临时数据库 + 临时文件目录**上执行；**禁止**触碰生产 `userData` / `.userdata` / Keytar / OAuth。
- **必须**断言 `fs.existsSync(file) === true`（删除类用例的强制断言口径）。

### 7.2 测试矩阵

> 「环境」列：`SQLite+临时库` = `H.loadStoreFresh(false)`；`JSON 兜底` = `H.loadStoreFresh(true)`；`临时目录` = `H.makeTmpDir()`。
> **本轮全部为「设计」，未创建任何测试文件、未执行。**

| # | 用例分组 | 断言要点 | 环境 | 归入 |
|---|---|---|---|---|
| **T-01** | 来源1 作品映射 · 正向命中 | `finalVideo:<workId>` 指向目标 => `references` 含该 workId | SQLite+临时库 | P1-1 |
| **T-02** | 来源1 无引用 · 完整核实 | 无任何映射 => 该来源**不产生** `unconfirmed`、不产生 `error` | SQLite+临时库 | P1-1 |
| **T-03** | 来源1 读取异常 | 覆写 `store._listSettingKv` 抛错 => `error` 含真实错误文本、`unconfirmed=true`、`referenceSourcesComplete=false` | SQLite+临时库 | P1-1 |
| **T-04** | 来源2 计划阶段 · 正向命中（未完成） | `copy[平台].videoPath` 命中 + task.status=`pending` => 引用成立 | SQLite+临时库 | P1-1 |
| **T-05** | 来源2 · 已完成 / 已取消 | status=`done` / `cancelled` => **不构成阻塞**（但仍应出现在 `references[]` 中） | SQLite+临时库 | P1-1 |
| **T-06** | 来源2 · 不确定引用 | 有 `videoPath` 无对应 `plan_tasks` 行 => `unconfirmed=true` 且 `references` 含 `status:'unknown'` 条目 | SQLite+临时库 | P1-1 |
| **T-07** | 来源2 · 读取异常 | 覆写 `store.listPlanTasks` 抛错 => `error` 含真实文本、`unconfirmed=true`；**不抛 ReferenceError**（P0-1 回归守护） | SQLite+临时库 | P1-1 |
| **T-08** | 来源2 · 多平台语义 | 平台已移出 `stage.platforms` => 不算引用；`copy[平台]` 非对象 / 无 `videoPath` => 跳过且**不报错** | SQLite+临时库 | P1-1 |
| **T-09** | 来源3 历史发布记录 | **P1-1 阶段该列不存在** => 断言「pubs 来源被标记为未就绪」，`referenceSourcesComplete=false` | SQLite+临时库 | P1-1（**形态待 GPT-1 裁定**） |
| **T-10** | 来源3 · video_path 为空 | **P1-1 阶段不可测**（列不存在）；列引入后（P1-2）=> 历史行一律**保守保护** | — | **P1-2**（R-b 待裁） |
| **T-11** | 来源4 活动资产 · 正向命中 | 登记为活动资产的 `final-*.mp4` => `references` 含该资产 | 临时目录 + 内存注入 | P1-4（见 §8 GPT-2） |
| **T-12** | 来源4 · 枚举抛错 | `listInternalAssets` 抛 `ROKIT_LIST_INTERNAL_ASSETS_FAILED` => **整组不删**、`error` 含真实文本 | 临时目录 | P1-4 |
| **T-13** | **单一来源异常** | 每次单独注入四类来源各一个异常 => 断言「**三侧均不删**」+ `fs.existsSync(file)===true` | SQLite+临时库 + 临时目录 | P1-1 |
| **T-14** | **多来源部分成功、部分失败** | 来源12 成功、来源34 失败 => `references` 含已确认部分、`unconfirmed=true`、`error` 非空、`referenceSourcesComplete=false` | SQLite+临时库 | P1-1 |
| **T-15** | **空路径** | `collectAssetReferences('')` / `null` / `undefined` => **不得**以 cwd 为目标（§5.4 缺口 B）；断言返回 fail-closed | 无需 DB | P1-1（**范围待 GPT-3**） |
| **T-16** | **非法路径 / 规范化边界** | 相对路径、`..`、双分隔符、POSIX 风格、大小写变体、尾分隔符 => 断言与 `path.resolve` + win32 小写口径一致 | 无需 DB | P1-1 |
| **T-17** | **带空格的路径（缺口 A）** | 存储值 `'  C:/x/a.mp4'` => 断言**该引用被检出**（现状会被漏检） | SQLite+临时库 | P1-1（**范围待 GPT-3**） |
| **T-18** | **引用身份 / 路径不确定** | 引用记录存在但路径无法确认（空值 / 非字符串）=> `unconfirmed=true`，**不得**计入「已确认无引用」 | SQLite+临时库 | P1-1 |
| **T-19** | **返回结构稳定性** | 断言返回对象**恒含** `references` / `unconfirmed` / `error` 三键，且类型稳定（`Array` / `boolean` / `string`） | 无需 DB | P1-1 |
| **T-20** | **不误报完整性** | 断言**不存在**任何「`references.length===0` => `referenceSourcesComplete===true`」的推导路径（静态断言 + 行为断言） | 静态 + SQLite+临时库 | P1-1（**P0-3 硬性约束 2**） |
| **T-21** | **四类来源齐全才为 true** | 仅当四类来源**全部**就绪且**全部**成功返回 => `referenceSourcesComplete===true`；**P1-1 单独落地时该值必须恒为 `false`** | SQLite+临时库 | P1-1（**§7.0.4 第 5 步**） |
| **T-22** | **三侧 verdict 等价** | 同一路径在**自动侧**（`video-temp-cleanup.js`）与**手动侧**（`video-cache-cleanup.js`）得到**相同** verdict | 临时目录 | P1-1（**§7 P1-1 验收 ①**） |
| **T-23** | **枚举异常 => 三侧均不删** | 注入枚举异常 => 自动侧、手动侧**均**不删除该文件 | 临时目录 | P1-1（**§7 P1-1 验收 ②**） |
| **T-24** | **final 组活动资产被保护** | 活动登记的 `final-*.mp4` 在**自动侧**被保留 | 临时目录 | P1-1 / P1-4 |
| **T-25** | **JSON 分支对等** | T-01 ` T-08 的核心断言在 `H.loadStoreFresh(true)`（JSON 兜底）下**同样成立** | JSON 兜底 | P1-1 |
| **T-26** | **INV 断言** | INV-1 / INV-2 / INV-3 / INV-5 四条成立断言全绿 | SQLite+临时库 + 临时目录 | P1-1 |

### 7.3 最小充分性判定

**【判断】** 上表 **26 条**中：

- **必须由 P1-1 覆盖**：T-01 ` T-10、T-13 ` T-23、T-25、T-26（共 **21 条**）—— 其中 T-09 形态待定、T-10 归属 P1-2、T-15 / T-17 范围待定。
- **归属 P1-4**：T-11、T-12、T-24（**3 条**，或随 P1-1 同批，视 §8 GPT-2 裁定）。
- **归属 P1-2**：T-10（**1 条**）。
- **新增文件建议**：`tests/p11-collect-asset-references.test.js`（对应主计划「每阶段可独立验收」）。

**【事实】** 主计划 §7 P1-1 的验收证据要求原文：

> 三侧等价性测试通过；INV-1/2/3/INV-5 成立断言全绿

⇒ **T-22、T-23、T-26 为不可裁减的最小核心里程碑**。

### 7.4 本轮未执行的测试及原因

| 未执行项 | 原因 |
|---|---|
| 全部 26 条设计用例 | **本轮是只读核查**，任务书 §四.1 明令「禁止编辑、创建…任何项目文件」=> **不创建任何测试文件** |
| 既有测试回归（`npx vitest run`） | 本轮**未修改任何生产/测试代码**，回归结果与上一轮基线相同；且已知 11 文件 / 65 用例因 `better-sqlite3` ABI 不匹配而**既有失败**（见 §11.6），重跑不产生新信息 |
| 任何清理 / 删除 / 转移业务操作 | 任务书 §四.4、§四.5 明令禁止 |

---

## 8. 需要 GPT 根会话裁定的问题

### GPT-1 —— 三元组如何表达「来源尚未实现 / 不存在」　**【已裁定：选项 A，见 §13.1】**

**优先级：高（阻塞开工）**

**【判断】** P1-1 落地时，来源3（pubs，无 `video_path` 列）与来源4（活动资产，未接入）**在数据层不存在**，既非「查询失败」也非「无法确认」。若返回 `{[], false, ''}`，调用方无法与「已确认无引用」区分，与主计划 §7.0.2 硬性约束 2 实质冲突。

| 选项 | 做法 | 代价 |
|---|---|---|
| **A** | 三元组增加第 4 键（如 `sourcesComplete: boolean` 或 `sources: {mapping, plan, pubs, active}`） | 主计划要求 P0-2 的标记形状与三元组「字面一致」，**P0-2 尚未实施**（§6.5），此刻扩展**成本最低** |
| **B** | 不改三元组，由 `assessFinalVideoCleanup` 带外维护「已就绪来源集合」常量，随 P1-2 / P1-4 逐次更新 | 三处带外知识分散，漂移风险 |
| **C** | 复用 `unconfirmed=true` 表达「来源不完整」 | 语义重载：「有快照查不到任务行」与「来源没接入」混同，`unconfirmed` 丧失诊断价值 |

**影响**：决定 P1-1 的**接口形态** => 直接决定 P1-2 的前置条件、P0-2 的契约对齐、P2-1 的改调用方式。**不定则 P1-1 无法开工**（方法返回值形状是实现第一步）。

**建议**：**选项 A**（趁 P0-2 未实施，扩展两侧形状的成本最低；且可让 `assessFinalVideoCleanup` 直接消费该标志而非带外知识）。

### GPT-2 —— 来源3/4 的纳入方式、references[] per-source 形状、两份权威文件的「阶段 C」划分

**优先级：高（阻塞开工）**

| 子问题 | 现状 | 影响 |
|---|---|---|
| **来源3/4 是否「纳入但标记未就绪」**，还是**完全留待 P1-2 / P1-4** | 设计未规定 | 若完全留待 => P1-1 落地后 `referenceSourcesComplete` 恒 `false`，P0-3 闸门**继续生效**（符合 D-13），但 P1-1 的**可观测收益**仅限于「自动侧与手动侧口径统一」 |
| **`references[]` 条目的 per-source 形状** | 既有形状 `{workId, stageId, platformId, taskId, status}` **只适配计划来源**；映射/发布/活动三类来源的条目形状**未规定** | 调用方（`video-temp-cleanup.js` 的 reason 文案、手动侧保护集合）无法编码 |
| **P1-1 是否含 P1-4** | **S3 报告「阶段 C」把 P1-1 与 P1-4 合并**且授权含 `electron/video-source.js`；**主计划 §7 把二者分开** | 影响 P1-1 是否需要触碰 `video-source.js`（§8.4.2 裁决 C 的 owner 划分是否被打破） |

**建议**：**裁定主计划 §7 为准**（P1-1 只做入口与判定，活动枚举归 P1-4），并在 P1-1 契约中预留 per-source 条目形状（统一为带 `source` 字段的结构）；**两份文件的「阶段 C」划分需同步修订**（属文档修改，另行授权）。

### GPT-3 —— §5.4 两处 fail-open 缺口是否纳入 P1-1

**优先级：中**

- **缺口 A（严重）**：`store.js:3496` 计划来源侧 `norm` **不 trim** => 存储值带首/尾空格时退化为 cwd 相对路径 => **真实计划引用被静默漏检**，且 `unconfirmed=false / error=''` 不暴露该问题。
- **缺口 B（中）**：`store.js:3577` `if (!target)` **永不成立**（`path.resolve('')` = cwd）=> 空路径被当作 cwd 继续枚举。
- **附带**：`store.js:3465` `_listSettingKv('finalVideo:')` 用 `LIKE 'finalVideo:%'`，workId 含 `%` / `_` 时前缀越界（偏保守，不致误删）。

**影响**：缺口 A 在 P1-1 落地后会**直接进入统一枚举入口**，成为自动侧与手动侧**共同的**漏检源 => **三侧等价性验收（T-22）会被这条缺口污染**。缺口 B 属场景⑧「空路径」的既有实现偏差。

**建议**：**纳入 P1-1**（理由：P1-1 独占 `assessFinalVideoCleanup` 的判定实现与 `store.js` 内新方法；统一 trim 属**收紧**方向，不扩大删除范围；不涉及 P2-6 的 realpath / identity 范围，不破坏 §8.4.2 裁决）。**若不纳入**，须在 P1-1 验收报告中显式记录为**已知遗留缺陷**，并说明其对 T-17 的影响。

### GPT-4 —— 是否同步修订权威文档中的行号引用

**优先级：低**

**【事实】** §2.4 表中的 3 处漂移（`store.js:3486` => 3489、`3607` => 3630、`3611-3623` => 3631-3670），全部由本专项 P0-1 / P0-3 增量造成。

**建议**：随 P1-1 一并修订（属**文档修改**，需单独授权）。

---

## 9. 本轮未修改文件的证据

### 9.1 证据链

| 环节 | 证据 |
|---|---|
| **未执行任何编辑工具** | 本轮全部工具调用为：read / grep / glob / bash（**只读 git 与只读 Node 探针**）/ write（**仅 2 个 %TEMP% 探针脚本** + **1 个本报告**） |
| **未执行 Git 写操作** | 全程 git 命令仅：`rev-parse --abbrev-ref HEAD`、`rev-parse HEAD`、`status --short`、`status --short -uall`、`diff --cached --name-only`、`diff --stat` => **无 add / commit / reset / clean / checkout / restore / stash / rebase / merge** |
| **工作区差异未变化** | §10 的开始 / 结束快照**逐项一致**（branch、HEAD、46 行、231 行、staged 0） |
| **已跟踪修改文件仍是 8 个** | 与 P0-1 / P0-2 / P0-3 阶段的既有集合**完全相同**，本轮**未新增、未删除、未改写**任何一个 |
| **本轮唯一工作区写入** | `Reports/ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001.md`（本报告，任务书 §六 指定路径） |

### 9.2 本轮写入的两个临时探针脚本（**工作区外**）

| 路径 | 用途 | 是否在仓库内 |
|---|---|---|
| `C:/Users/Administrator/AppData/Local/Temp/rokit_p11_path_probe.js` | 路径规范化运行时实测（探针 1） | ❌ **否**（%TEMP%） |
| `C:/Users/Administrator/AppData/Local/Temp/rokit_p11_path_probe2.js` | trim 不对称运行时实测（探针 2） | ❌ **否**（%TEMP%） |

**【事实】** 两者均**不含**任何项目文件写入、不含删除操作、不含数据库或网络访问，仅调用 Node 内置 `path` 模块。

### 9.3 明确未做的事

| 事项 | 状态 |
|---|---|
| 实施 `store.collectAssetReferences` | ❌ **未实施** |
| 修改 `assessFinalVideoCleanup` 判定实现 | ❌ **未修改** |
| 修改 `video-temp-cleanup.js` / `video-cache-cleanup.js` / `main.js` | ❌ **未修改** |
| 新增 / 修改任何测试文件 | ❌ **未创建、未修改** |
| 修复 §5.4 的两处缺口 | ❌ **未修复**（仅记录） |
| 修复 `_listSettingKv` 的 LIKE 前缀通配 | ❌ **未修复**（仅记录） |
| 实施 P1-2 / P1-3 / P1-4 / P2-* / P3-* | ❌ **未实施** |
| 运行任何清理 / 删除 / 转移 / 发布业务操作 | ❌ **未运行** |
| 触碰生产 `userData` / `.userdata` / Keytar / OAuth / 真实用户数据 | ❌ **未触碰** |
| 通过浏览器 File System Access API / 文件选择器 / 网页另存为写文件 | ❌ **未使用**（本专项全面禁用浏览器写文件路径） |
| 启动 Electron / 生产应用流程 | ❌ **未启动** |

---

## 10. Git / 工作区开始与结束状态

> **【事实】** 以下数字均为**本轮现场采集**（不使用历史报告中的基线数字）。

### 10.1 开始状态

| 项 | 值 |
|---|---|
| 当前分支 | `main` |
| HEAD 完整哈希 | `36be47fffa854e97b964e760eb1a697ccad51094` |
| `git status --short` 行数 | **46** |
| `git status --short -uall` 行数 | **231** |
| staged 文件数量 | **0** |

### 10.2 结束状态（采集于本报告落盘之前）

| 项 | 值 |
|---|---|
| 当前分支 | `main` ✅ 一致 |
| HEAD 完整哈希 | `36be47fffa854e97b964e760eb1a697ccad51094` ✅ 一致 |
| `git status --short` 行数 | **46** ✅ 一致 |
| `git status --short -uall` 行数 | **231** ✅ 一致 |
| staged 文件数量 | **0** ✅ 一致 |
| `git diff --stat` | `8 files changed, 256 insertions(+), 45 deletions(-)` ✅ 与本专项 P0 阶段完全一致 |

### 10.3 逐项比对结论

| 比较项 | 开始 | 结束 | 结论 |
|---|---|---|---|
| 分支 | `main` | `main` | ✅ **未变化** |
| HEAD | `36be47ff...51094` | `36be47ff...51094` | ✅ **未变化**（无 commit） |
| `status --short` 行数 | 46 | 46 | ✅ **未变化** |
| `status --short -uall` 行数 | 231 | 231 | ✅ **未变化** |
| staged 数 | 0 | 0 | ✅ **未变化** |
| 已跟踪修改文件 | 8 个 | 8 个 | ✅ **集合完全相同** |

**【事实】** 8 个已跟踪修改文件（**全部为 P0 阶段的既有产物，本轮未触碰**）：

```
 M ai-launch-master/electron/main.js
 M ai-launch-master/electron/store.js
 M ai-launch-master/electron/video-temp-cleanup.js
 M ai-launch-master/tests/plan-video-lifecycle.test.js
 M ai-launch-master/tests/pubs-changed-notification.test.js
 M ai-launch-master/tests/store-json.test.js
 M ai-launch-master/tests/store.test.js
 M ai-launch-master/tests/video-temp-cleanup.test.js
```

**【事实】** 本专项相关的 3 个未跟踪文件（**本轮未触碰**）：

```
?? Reports/ROKIT-CLEANUP-MINIMAX-HANDOFF-BASELINE-001.md
?? ai-launch-master/tests/p03-final-video-cleanup-gate.test.js
?? ai-launch-master/tests/pubs-survive-work-delete.test.js
```

> **注意**：另有 40 个与本专项无关的既有 untracked 项（如 `.agents/`、`handoff/`、`ai-launch-master/.electron-cache/`、若干 `_verify_*.js`、若干以特殊字符命名的文件），本轮**完全未触碰**。

### 10.4 报告落盘后的**预期**唯一增量

**【事实】** 本报告写入后，`git status --short -uall` 的行数将从 **231 => 232**，新增的唯一一行是：

```
?? Reports/ROKIT-CLEANUP-S3-P1-1-PREFLIGHT-READONLY-001.md
```

这是**任务书 §六 明确要求的报告落盘**所致，是本轮**唯一**的工作区状态变化，除此之外**零变化**。§10.3 的「开始 vs 结束」对比之所以取 231，是因为结束快照**采集于报告落盘之前**，从而保证上表的「未变化」结论**不被本报告自身的存在干扰**。

---

## 11. 核查所用命令、测试及其结果

### 11.1 Git 只读命令（全部成功）

| 命令 | 结果 |
|---|---|
| `git -C C:/workspace/rokit rev-parse --abbrev-ref HEAD` | `main` |
| `git -C C:/workspace/rokit rev-parse HEAD` | `36be47fffa854e97b964e760eb1a697ccad51094` |
| `git -C C:/workspace/rokit status --short` | 46 行（开始 / 结束各一次，内容一致） |
| `git -C C:/workspace/rokit status --short -uall` | 231 行（开始 / 结束各一次） |
| `git -C C:/workspace/rokit diff --cached --name-only` | 空（staged = 0） |
| `git -C C:/workspace/rokit diff --stat` | `8 files changed, 256 insertions(+), 45 deletions(-)` |

### 11.2 文件哈希命令（全部成功）

| 命令 | 用途 |
|---|---|
| `Get-ChildItem <scratch> -Filter *.md -File` + `Get-FileHash -Algorithm SHA256` + `Get-Content | Measure-Object -Line` | §2.1 全部 19 份权威资料的 SHA256 / 字节 / 行数 |
| 同上，作用于 `ai-launch-master/electron/*.js` | §2.3 七个生产文件的 SHA256 / 行数 |

### 11.3 运行时探针（全部成功，退出码 0）

| 命令 | 结果 |
|---|---|
| `node C:/Users/Administrator/AppData/Local/Temp/rokit_p11_path_probe.js` | 16 组输入的 `storeNorm` / `cacheNorm` 对照，见 §5.2 探针 1 |
| `node C:/Users/Administrator/AppData/Local/Temp/rokit_p11_path_probe2.js` | 5 组输入的 trim 不对称对照，见 §5.2 探针 2 |

### 11.4 检索命令（全部成功）

| 工具 | 用途 | 命中 |
|---|---|---|
| grep（scratch 目录） | `collectAssetReferences` | 定位主计划 §6.1 / §6.2 / §6.4 / §7 / §8.4、补充报告 S2B-C23、REVISION-001 changelog §1.3 |
| grep（主计划） | 章节标题正则 `6.1 6.2 6.3 6.4 8.4 7.0` | §6.1(465) / §6.2(498) / §6.3(515) / §6.4(532) / §7.0(573) / §7.0.2(593) / §7.0.3(615) / §7.0.4(630) / §7.0.5(652) / §8.4(817) / §8.4.1(821) / §8.4.2(833) / §8.4.3(856) / §8.4.4(868) |
| grep（S3 报告） | `P1-1` | §11.1 D-1 / D-2 / D-4 / D-9 / D-10 / D-12 / D-13、§11.3、§11.6、§12.2、阶段 C(:457-466)、§13 场景表(:312-322) |
| grep（ai-launch-master/electron） | `assessFinalVideoCleanup` / `cleanupTempFinalVideos` / `video-temp:cleanup` / `listInternalAssets` / `collectActivePaths` / `CREATE TABLE IF NOT EXISTS pubs` / `listPlanTasks(` / `listAllPlanStages(` | 全部调用点与定义点（见 §3、§6.1） |
| grep（全仓库） | 全部关键锚点正则 | 确认 §3 / §6 引用的**每个行号** |
| grep（ai-launch-master） | `videoPath[ ]*[:=]` | 定位 `videoPath` 写入点（§5.4 缺口 A 的影响面评估） |

### 11.5 **未执行**的测试及原因

| 未执行 | 原因 |
|---|---|
| `npx vitest run`（全量） | 本轮**未修改任何生产/测试代码** => 回归结果必然与上一轮基线相同；且已知存在**既有基线失败**（见 §11.6），重跑不产生新信息。**若根会话要求刷新基线，可单独授权执行。** |
| 任何新增测试用例 | 任务书 §四.1：**禁止创建任何项目文件** => 26 条设计用例全部**只给设计不执行** |
| 任何清理 / 删除 / 转移业务操作 | 任务书 §四.4 / §四.5：**明令禁止** |
| Electron 启动 / 生产流程 | 任务书 §四.5：**明令禁止** |
| 浏览器 File System Access API 写文件 | 任务书 §四.8：**明令禁止**（本报告由 M3 父会话用 write 工具直接落盘） |

### 11.6 已知既有基线失败（**与本轮无关**，如实报告）

**【事实】** 本机 `better-sqlite3` 原生模块与当前 Node ABI 不匹配（**135 vs 137**）：

- 全量测试基线：**11 个测试文件 / 65 个用例失败**，**改动前后完全相同**，属**既有**基线失败，**不是**本专项引入。
- `tests/helpers/plan-store.js` 通过屏蔽驱动走**真实 node:sqlite** 或 **JSON 兜底**两条生产分支 => P1-1 的测试**不受此影响**（设计已按此安排，见 §7.1）。
- `tests/store.test.js` 因该 ABI 问题**无法本地验证**（其断言已用真实 Store 单独验证逻辑正确）。

---

## 12. 明确声明

### 12.1 未实施 P1-1

**本轮没有实施 P1-1。** 具体地：

- **没有**在 `ai-launch-master/electron/store.js` 中创建 `collectAssetReferences` 方法（当前该标识符在**整个仓库 0 命中**）。
- **没有**修改 `assessFinalVideoCleanup` 的判定实现（`store.js:3574-3671` 保持 P0-3 完成时的原样）。
- **没有**修改 `video-temp-cleanup.js` / `video-cache-cleanup.js` / `main.js` / `video-source.js` / `paths.js` / `preload.js` 中的任何一行。
- **没有**创建或修改任何测试文件。
- **没有**实施 P1-2 / P1-3 / P1-4 / P2-1 / P2-4 / P2-6 / P3-2 / P3-3 / P3-4 / P3-6 中的任何一个。
- **没有**修复本报告记录的 §5.4 两处 fail-open 缺口，也**没有**修复 `_listSettingKv` 的 LIKE 前缀通配问题。
- **没有**运行任何删除、转移、清理、发布等业务操作。
- **没有**连接或操作生产数据库，**没有**触碰 Electron 生产 `userData` / `.userdata` / Keytar / OAuth / 真实用户数据。

### 12.2 没有授权任何后续代码修改

**本报告不构成对任何后续代码修改的授权。** 报告中出现的所有代码片段、测试矩阵、修复建议，均为**核查产出与设计建议**，需由 GPT 根会话**另行发布明确的授权命令**后方可执行。

**本轮已完成并即停**：按任务书 §七「暂停规则」，报告完成后**立即暂停**，不进入 P1-1 实施，不让任何 Agent 顺手修复或补测试，不继续 P1-2 或其他阶段。

> **后续状态（根会话裁定后补充）**：根会话已裁定 GPT-1（选项 A），契约细化见 §13。**实施仍未启动，仍待根会话的明确授权命令。**

**待根会话裁定事项**（详见 §8）：

| # | 问题 | 优先级 |
|---|---|---|
| GPT-1 | 三元组如何表达「来源尚未实现 / 不存在」（决定 P1-1 接口形态） | **高（阻塞开工）** |
| GPT-2 | 来源3/4 的纳入方式与 `references[]` per-source 形状；两份权威文件的「阶段 C」划分不一致 | **高（阻塞开工）** |
| GPT-3 | §5.4 两处 fail-open 缺口是否纳入 P1-1 | 中 |
| GPT-4 | 是否同步修订权威文档中的行号漂移 | 低 |

---

---

## 13. 根会话裁定记录与契约细化

> 本节记录根会话对本报告 §8 问题的裁定结果，以及由裁定派生的实施口径。
> **仍未实施 P1-1**；实施仍待根会话的**明确授权命令**。

### 13.1 GPT-1 裁定（已闭合）

**裁定：选项 A —— 在既有三元组基础上增加第 4 个标志键。**

**冻结后的返回契约**：

```js
collectAssetReferences(path, opts) -> {
  references:      Array,    // 已确认成立的引用条目
  unconfirmed:     boolean, // 引用关系无法确认（有快照无任务行 / 来源查询失败 / 结构异常）
  error:           string,  // 读取过程抛错的真实错误文本；无异常则空串
  sourcesComplete: boolean  // 四类来源全部已接入，且本次全部查询成功、结果完整
}
```

| 键 | 语义 | 与既有语义的关系 |
|---|---|---|
| `references` | 已确认成立的引用集合 | 沿用既有 `{workId, stageId, platformId, taskId, status}` 形状（见 13.3） |
| `unconfirmed` | 引用关系无法确认 | **沿用既有口径，不重载**（选项 C 已被否决）：仅在「有快照查不到任务行 / 来源查询抛错 / 结构异常」时为 `true`；**「来源尚未接入」不置 `unconfirmed`** |
| `error` | 真实错误文本 | 沿用既有口径 |
| `sourcesComplete` | **新增**：来源完备性标志 | 见下 |

**关键派生约束（必须遵守）**：

1. **`assessFinalVideoCleanup` 的 `referenceSourcesComplete` 只能由 `sourcesComplete` 直接派生**，即 `referenceSourcesComplete === sourcesComplete`。
2. **禁止**对 `referenceSourcesComplete` 做任何二次推导，**禁止**由 `references.length === 0` 或 `unconfirmed === false` 推导（主计划 §7.0.2 硬性约束 2）。
3. `sourcesComplete === true` 的充要条件：**四类来源全部已接入** ∧ **本次所有可用来源查询均成功** ∧ **`unconfirmed === false`**。
   - 第三项与既有行为一致：现有 `store.js:3650-3655` 在 `unconfirmed` 为真时即返回 `referenceSourcesComplete: false`。冻结后两者恒等，不改既有语义。

**P1-1 单独落地时的必然取值**：`mapping` 与 `plan` 可用；`pubs` 因无 `video_path` 列不可用；`active` 未接入 ⇒ **`sourcesComplete` 恒为 `false`**，`referenceSourcesComplete` 亦恒为 `false` ⇒ **P0-3 闸门继续生效**。这与主计划 §7.0.4 迁移步骤第 5 步「四者完成后 `referenceSourcesComplete` 才可能为 `true`」**完全一致**，不构成矛盾。

### 13.2 由 GPT-1 派生的实施口径（无需再裁定）

**（a）来源可用性必须「运行时探测」，不得使用「按阶段硬编码的来源集合」。**

理由：选项 B（带外维护已就绪来源集合）的漂移风险正来自「该集合需在 P1-1 / P1-2 / P1-4 三个落地时点分三次改动」。选择选项 A 后，可用性应可由**运行时事实**判定，从而 P1-2 只需加列、P1-4 只需接入注入点，**`store.js` 的接口不再变动**。

| 来源 | 可用性判定（运行时探测） | 备注 |
|---|---|---|
| `mapping`（作品映射） | **恒可用** | `settings_kv` 由 `ensureSettingsKvTable()` 自动建表 |
| `plan`（计划阶段） | **恒可用** | `listAllPlanStages()` + `listPlanTasks()` |
| `pubs`（发布记录） | `pubs.video_path` **列存在** | SQLite：查列元数据；JSON 兜底：行对象含 `video_path` 键；**pubs 为空时保守判为不可用**（fail-closed） |
| `active`（活动资产） | 调用方**注入的活动资产枚举器可用** | 方案 B：L2 写、L1 读；P1-1 阶段**不实现**该注入点（归 P1-4） |

**（b）P1-1 内实现 pubs 来源的枚举逻辑，但以列存在性作守卫。**
即：读取 `pubs` 行的 `video_path` 字段；列不存在 ⇒ 该来源判为**不可用**（不计错误、不置 `unconfirmed`，仅使 `sourcesComplete=false`）。
⇒ **P1-2 落地时只需新增该列，无需再改 `store.js` 的枚举逻辑**（schema 迁移仍按主计划要求单独授权）。
**（c）`active` 来源的注入缝隙在 P1-1 内只保留契约位（`opts.listInternalAssets`），不接线。**
接线与两侧接入归 P1-4（主计划 §8.4.2 裁决 C：`video-cache-cleanup.js` 的 `collectActivePaths` 提取归 P1-4）。

### 13.3 references[] 条目形状口径

**原则：既有计划来源条目的五个字段逐字不变**（不破坏既有 `tests/plan-video-lifecycle.test.js` 的断言），**新增 `source` 判别字段**：

| 来源 | 条目形状 |
|---|---|
| `mapping` | `{ source: 'mapping', workId }`（映射键后缀 `finalVideo:` 之后的部分） |
| `plan` | `{ source: 'plan', workId, stageId, platformId, taskId, status }`（五个既有字段**逐字不变**） |
| `pubs` | `{ source: 'pubs', workId, pubKey, platform, status }`（P1-2 后有数据） |
| `active` | `{ source: 'active', assetId, sourceType }`（P1-4 后有数据） |

**【待确认】** 给计划来源条目**新增** `source` 字段会改变既有条目的形状，**可能**影响既有断言（如 `toEqual` 深度比较）。处理原则（与主计划 Q-F 同源口径）：**禁止先改测试期望**；实施时须先跑既有断言确认实际影响面，再决定是否需要同步更新受影响断言。

### 13.4 更正：本报告 §8 GPT-2 子问题 (c) 的误读

**更正内容**：§8 原述「S3 报告『阶段 C』把 P1-1 与 P1-4 合并、主计划 §7 把二者分开 ⇒ 两份权威文件划分不一致」—— **该判断有误，特此更正**。

**实测原文**（`ROKIT-CLEANUP-S3-PREPARATION-AND-P0-DECOMPOSITION-001-M4-REPORT.md:457-466`）：

> 阶段 C —— P1-1 统一引用接口（枢纽阶段）
> | **对应原任务 ID** | **P1-1**、**P1-4**（P1-4 依赖 P1-1） |
> | **授权边界** | `electron/store.js`（新增 `collectAssetReferences` 方法 + `assessFinalVideoCleanup` 改为调用）；`electron/video-temp-cleanup.js`、`electron/video-cache-cleanup.js`（改为调用统一枚举）；`electron/main.js`（**仅新增调用点/接口对接**…）。**禁止**改 schema、禁止新增表、禁止改 plan/pubs 业务语义、禁止在 main.js 建第三套逻辑 |
> | **允许修改的文件** | 同上 + `electron/video-source.js`（活动枚举出口，P1-4）+ `tests/**` |

**更正结论**：S3 报告的「阶段 C」是**阶段**（含 P1-1 与 P1-4 **两个子任务**），其「允许修改的文件」是二者**并集**（含 `video-source.js` 是因为 P1-4 需要）。主计划 §7 将 P1-1 与 P1-4 **分列为两个子任务、各自授权范围**。⇒ **两者并不矛盾**，此前判断属本报告误读。

**保留的有效结论**：**P1-1 自身不得触碰 `electron/video-source.js`**（主计划 §7 P1-1 授权范围不含该文件）；活动资产枚举出口归 P1-4。

### 13.5 剩余待裁定状态

| # | 事项 | 状态 | 优先级 |
|---|---|---|---|
| GPT-1 | 三元组表达「来源未就绪」的机制 | ✅ **已裁定：选项 A**（§13.1） | — |
| GPT-2(a) | 来源③④ 是否纳入但标记未就绪 | ✅ **已由 GPT-1 派生**：纳入 + 运行时可用性探测（§13.2） | — |
| GPT-2(b) | `references[]` per-source 形状 | ⚠️ **已给出口径，待确认**（§13.3） | 中 |
| GPT-2(c) | 两份权威文件划分不一致 | ✅ **已更正为非问题**（§13.4） | — |
| GPT-3 | §5.4 缺口 A / 缺口 B 是否纳入 P1-1 | ❌ **仍待裁定** | 中 |
| GPT-4 | 权威文档行号同步修订 | ❌ **仍待裁定**（低） | 低 |

### 13.6 P1-1 实施前置状态

- **契约已冻结**：返回形状（§13.1）、来源可用性探测口径（§13.2）、条目形状（§13.3）均已确定，**P1-2 / P1-4 落地时无需再改接口**。
- **唯一剩余阻塞**：GPT-3 的范围裁定 + 根会话的**明确实施授权命令**。
- **授权边界不变**（主计划 §7 + §8.4.2）：`electron/store.js`（新增方法本体 + `assessFinalVideoCleanup` 判定实现）、`electron/video-temp-cleanup.js`、`electron/video-cache-cleanup.js`（改为调用统一枚举）、`electron/main.js`（**仅**新增调用点/接口对接，**不得**变更删除侧判定逻辑 —— 归 P2-1 独占）；**禁止**改 schema、禁止新增表、禁止改 plan/pubs 业务语义、禁止在 main.js 建第三套逻辑。
- **验收基线不变**（主计划 §7 P1-1 验收证据）：三侧等价性测试通过；INV-1/2/3/INV-5 成立断言全绿。

*报告结束。核查期间工作区未发生任何超出本报告自身落盘之外的变化。*

