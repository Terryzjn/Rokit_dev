# ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001 · M3 最终验收报告

> 验收方：M3 协调员
> 实施方：M4 程序员
> 验收日期：2026-12-18
> 结论：✅ **通过**（1 项白名单偏差已裁定为可接受，附条件）

---

## 1. 原有阻塞原因（改造前）

M3 架构检查实测确认，阻塞来自三处，**不是**网络本身慢，而是架构把网络等待放进了渲染关键路径：

| # | 位置 | 问题 |
|---|---|---|
| A | `renderer-utils/works-stats.js:57` | `await getApi().refreshGithubStats(payload)` —— 渲染层 `await` **全部**网络请求 |
| B | `index.html:1086` | `.wcard.ghs-loading{...pointer-events:none...}` —— 刷新期间**卡片不可点击**，用户被锁住 |
| C | `renderer-utils/works-stats.js:25` | `__ghs.isRefreshing` 为 true 时直接 `return` —— **快速切页丢请求** |

补充：`index.html:5679` 用 `setTimeout(600ms)` 假装"让 UI 先渲染"，本质仍是同一线程上的串行阻塞。

叠加效应：GitHub 超时 9s × 多作品，页面可被阻塞数十秒；期间用户无法点击任何作品卡片。

---

## 2. 修改后的异步架构

```
进入「我的作品」route('works')            index.html:5680
  ├─ renderWorks()                          ← 同步、立即（读本地 state + 已缓存统计）
  └─ refreshWorksGithubStats()              ← 同步调度器，零 await 网络
       └─ api.scheduleStatsRefresh(payload) ← IPC 立即返回 { ok, scheduled }
            └─ [主进程] setImmediate(...)   ← 后台执行，立即把控制权还给渲染层
                 ├─ refreshGithubStats(accepted)
                 │    ├─ mapWithConcurrency(targets, 3, ...)   ← 并发上限 3
                 │    ├─ store.saveWork(persist)               ← 必定落库（用户已离开也写）
                 │    └─ Promise.allSettled → 单作品失败不影响其他
                 └─ webContents.send('works:stats-updated', { updates, done:true })
                      └─ [渲染层] applyUpdates()               ← 局部刷新三栏数字
```

**关键性质**：
- 渲染层全程**无 `await` 网络**（实测 `refresh()` 1ms 返回）。
- 主进程不阻塞：网络 I/O 在 libuv 线程池；`mapWithConcurrency` 批次间 `await` 让出事件循环。
- 用户已离开页面 → 结果仍由主进程 `store.saveWork` 落库，下次进入直接读到。

### 涉及文件（8 个，均经时间戳核实为本次新增改动）

| 文件 | 改动 |
|---|---|
| `renderer-utils/works-stats.js` | 重写为「调度器 + 推送消费端」；新增 `applyUpdates`；GitHub 1h TTL；去 `ghs-loading` |
| `index.html` | 新增 `hasGithubLink` / `githubStatText`；`ytViewsText` 语义变更；三处渲染统一；`route('works')` 去 `setTimeout(600)` 与一次性门闩；新增 `.ghs-pending` |
| `electron/main.js` | 新增 `mapWithConcurrency` + `STATS_CONCURRENCY=3`；`works:schedule-stats-refresh` IPC；`works:stats-updated` 推送；inflight 去重 + 30s 防抖 |
| `electron/preload.js` | 新增 `scheduleStatsRefresh` / `onStatsUpdated`（**既有 `refreshGithubStats` 签名未改**） |
| `tests/works-stats.test.js` | 改造为新架构行为测试（13→20 项） |
| `tests/yt-views-display.test.js` | **仅改 1 条**语义断言 + 新增 1 条源码同构断言 |
| `tests/works-stats-async.test.js` | **新增** 39 项 |
| `tests/queue-card-display.test.js` / `tests/main-work-uniqueness.test.js` | ⚠️ 白名单外，**仅加法**注入（见 §6） |

---

## 3. 缓存策略

| 项 | 值 | 落库 | 说明 |
|---|---|---|---|
| GitHub Star / 下载 TTL | **1 小时** | ❌（渲染层内存 `w.githubUpdatedAt`） | `store.js` 在白名单外，不新增列。代价：每次启动后首次进入拉一次 |
| YouTube 播放 TTL | **6 小时**（沿用） | ✅（`yt_updated_at` 已有列） | — |
| 去重 key | `workId|平台` | — | `_statsInflight` Set，同作品同平台不并发重复 |
| 防抖窗口 | **30 秒** | — | `_statsLastScheduled` Map |
| 并发上限 | **3** | — | `mapWithConcurrency`，**实测 max=3**（12 任务） |
| GitHub 请求超时 | 9s（既有 `fetchWithTimeout`） | — | — |
| YouTube 请求超时 | 10s（既有 `AbortController`） | — | 归类为 `network` 而非 `timeout`（已知限制） |

TTL 生效实测：窗口内第二次 `refresh()` **一个 IPC 都不发**；`force:true` 可绕过。

---

## 4. 数据展示规则

**唯一实现**（`index.html:17988` `hasGithubLink` / `index.html:17991` `githubStatText` / `index.html:17970` `ytViewsText`），三处渲染共用：
列表卡片 `index.html:23847` ｜ 局部刷新 `works-stats.js:76-84` ｜ 悬停预览 `index.html:5157-5159`

M3 从 `index.html` **抽取真实生产代码**独立实测 12 组组合，全部通过：

| 场景 | 结果 |
|---|---|
| 无 GitHub 链接 → Star / 下载 | `—` ✅ |
| 无 YouTube 链接 → 播放 | `—` ✅ |
| 有 GitHub 链接 + star/dl = 0 | `0` ✅ |
| 有 YouTube 链接 + views = 0 | `0` ✅ |
| 有链接 + 值为 null/undefined/缺失 | `0` ✅ |
| 有链接 + 有历史成功数据 | 显示历史值（如 `42`、`1,234`）✅ |

**链接状态与数据状态完全独立**：判定依据是链接本身（`hasGithubLink` 用 `/github\.com/i.test(w.url)`，与 `main.js:966` 的 `targets` 过滤**同语义**并互相注释锁定），**不依赖数值是否为 null/0**。

⚠️ **有意的行为变更**：`ytViewsText` 原先"有视频 ID 但 `yt_views == null` → `—`"，现改为 `→ '0'`（任务书 §二.3 明确要求"有链接但尚未获取到数据或获取失败 → 显示 0"）。对应测试断言仅改这一条，并新增源码同构断言防止漂移。

---

## 5. 测试结果（M3 独立实测，非采信自报）

### 全量回归（`npx vitest run`）

| 指标 | 基线（改动前，M3 实测锁定） | 改动后（M3 实测） | 差值 |
|---|---|---|---|
| Test Files | 148（12 失败 / 136 通过） | 149（12 失败 / 137 通过） | +1 新文件 |
| Tests | 3843（**66 失败** / 3773 通过 / 4 skip） | 3890（**66 失败** / 3820 通过 / 4 skip） | **+47 通过，+0 失败** |
| Errors | 1 | 1 | 0 |

**本次新增失败 = 0**。逐文件失败数与基线**完全一致**（store 23、xiaohongshu 18、oauth-browser 7、store-patch 7、producthunt 3、work-detail-reset 3、其余各 1）。

> **基线修正**：项目检查点 L-5 只记录了 23 条（`store.test.js` ABI 问题）。M3 实测真实基线为 **66 条 / 11 个文件**，另有 1 个 unhandled error。检查点记录不完整，已在 §8 提出修正建议。

### 本次相关测试全绿（127/127）

`works-stats-async` 39 ｜ `works-stats` 20 ｜ `yt-views-display` 27 ｜ `queue-card-display` 12 ｜ `main-work-uniqueness` 29

### 任务书 §六 17 项要求逐条核验

| # | 要求 | 结果 | 证据 |
|---|---|---|---|
| 1 | 无 GitHub 链接 → Star/下载 `—` | ✅ | case 1/2 + M3 独立抽取实测 |
| 2 | 无 YouTube 链接 → 播放 `—` | ✅ | case 3 |
| 3 | 有 GitHub 链接 + star=0 → `0` | ✅ | case 4 |
| 4 | 有 GitHub 链接 + dl=0 → `0` | ✅ | case 5 |
| 5 | 有 YouTube 链接 + views=0 → `0` | ✅ | case 6 |
| 6 | 网络延迟时页面立即可用 | ✅ | case 8（**M3 实测 `refresh()` 1ms 返回**） |
| 7 | 后台成功后前台自动更新 | ✅ | case 9 + M3 e2e 实测 `w1 → 42/7/0` |
| 8 | 网络失败时列表仍可操作 | ✅ | case 10（无 `pointer-events:none`） |
| 9 | 网络失败时历史统计不丢失 | ✅ | case 11 + M3 e2e 实测（保持 `42/7/0`，未清零） |
| 10 | 多作品不串位 / 错误覆盖 | ✅ | case 12 + M3 e2e 实测（乱序 push → `w1:333/444`, `w3:111/222`） |
| 11 | 快速切页不重复请求 / 无 UI 异常 | ✅ | case 13/14/16 + TTL 实测（窗口内 0 IPC） |
| 12 | 原有功能无回归 | ✅ | 全量 **66 = 66**，0 新增失败 |

**测试隔离**：全部 stub 化，**不触网**、**不动用户真实作品数据**（主进程侧从源码抽取真实函数在内存执行，`store` / `refreshGithubStats` 打桩）。

### M3 独立端到端复核（M3 自写脚本，驱动真实模块）

`m3-verify-stats-e2e.js` 驱动**真实** `works-stats.js` + **真实** `index.html` helper：
`refresh()` 1ms 返回 ✅ ｜ `ghs-loading` 从未施加 ✅ ｜ 推送后前台自动更新 ✅ ｜ 失败保留历史 ✅ ｜ 乱序不串位 ✅ ｜ 用户离开页只更新 state ✅ ｜ TTL 生效 ✅ ｜ force 绕过 ✅

---

## 6. 白名单偏差裁定（1 项）

**偏差**：`tests/queue-card-display.test.js` / `tests/main-work-uniqueness.test.js` 为白名单外文件。

**原因**：两文件会切出 `renderWorks()` 用固定依赖集执行。三栏改造引入 `githubStatText` 后，若不注入即 `ReferenceError`（**实测新增 18 条失败**）。

**M4 的处理**：两文件各**仅加法**——从 `index.html` **抽取真实 helper** 并注入，**既有断言一条未删未弱化**。

**M3 裁定：✅ 接受**。理由：
1. 改动是**加法**且注入的是**真实生产代码**（非副本），比写测试副本更防漂移。
2. 替代方案（在 `renderWorks` 内加 `typeof` 兜底）会在生产代码里留下**第二份显示规则**，直接违反任务书 §3.1「唯一实现」与「不得把没有链接的作品错误显示为 0」的核心意图——为守形式约束而牺牲实质正确性不可取。
3. 已核验 diff：**仅**新增 `GITHUB_STAT_SRC` 抽取块与 `githubStatText` 形参/传参，无任何既有断言变更。

**附带收益**：两文件从"抽取真实 helper"获得防护，未来 helper 改动会被这两处测试自动捕获。

---

## 7. Git 状态

```
 M ai-launch-master/electron/main.js                    ← 本次
 M ai-launch-master/electron/preload.js                  ← 本次
 M ai-launch-master/index.html                           ← 本次
 M ai-launch-master/renderer-utils/works-stats.js        ← 本次
 M ai-launch-master/tests/works-stats.test.js            ← 本次
 M ai-launch-master/tests/yt-views-display.test.js       ← 本次
 M ai-launch-master/tests/queue-card-display.test.js     ← 本次（§6 加法）
 M ai-launch-master/tests/main-work-uniqueness.test.js   ← 本次（§6 加法）
?? ai-launch-master/tests/works-stats-async.test.js      ← 本次新增
```

其余 `M` 标记文件（`store.js`、`recorder-controls.*`、`video-cache-cleanup.js`、`video-source.js`、`caption-save-final.test.js`、`manual-recorder.test.js`、`video-cache-cleanup.test.js`）经**文件时间戳核实为 12-16 / 12-17，早于本任务开始**，本次**未触碰**。

**未执行** `git commit` / `push` / `reset` / `checkout --` / 工作区清理。未删除任何历史数据或历史报告。未修改 `electron/store.js`（持久化已满足需求，无需迁移）。

---

## 8. 遗留问题与已知限制（如实列出）

| # | 问题 | 影响 | 处置建议 |
|---|---|---|---|
| L-1 | **未做 Electron 真机端到端验证**，`webContents.send` 链路仅在 vitest 层验证 | 推送链路在真实 Electron 运行时未点检 | 建议人工冒烟：进入「我的作品」→ 观察 Star/下载/播放数字在后台刷新后无感变化 |
| L-2 | GitHub TTL **不落库** | 每次启动后首次进入会拉一次 GitHub | 可接受（任务书已预判）。若需优化，可在 `store.js` 增列（需另行授权） |
| L-3 | YouTube 段**未加并发上限** | YouTube 作品多时仍全并发 | 任务书仅授权改 `main.js:953`（GitHub 段）。建议后续统一 |
| L-4 | YouTube 超时被归类为 `network` 而非 `timeout` | 错误提示不够精确 | `fetchYoutubeViewCount` 属"不动"资产，影响轻微 |
| L-5 | `_statsLastScheduled` Map 只增不删 | 极小内存增长 | 可忽略 |
| L-6 | 批次在途时「↻ 刷新」按钮仍禁用 | 不影响列表可用性 | 可接受（主进程每批必推 `done:true`） |
| L-7 | `renderWorks` 第三栏 `title` 提示仍用旧的宽松 YouTube 判定 | 仅影响 tooltip 文案 | 纯文案，不影响数值 |
| L-8 | `ghs-loading` CSS 残留（已不再使用，附废弃注释） | 死代码 | 无功能影响 |
| L-9 | `main.js` 除 `:953` 外还有第 2 处改动（`targets` 加 `wantGh !== false`） | 否则 GitHub TTL 形同虚设 | 向后兼容，旧 IPC 行为不变 |
| L-10 | **项目检查点 L-5 基线记录不完整**（记 23，实为 66 / 11 文件 + 1 error） | 后续任务可能误判回归 | 建议修正检查点 |

---

## 9. 验收结论

| 维度 | 结论 |
|---|---|
| 展示规则（6 种组合） | ✅ 独立实测 12/12 通过 |
| 渲染层不阻塞 | ✅ 实测 1ms 返回，无 `pointer-events:none` |
| 后台异步 + 无感更新 | ✅ 推送 → 局部刷新实测通过 |
| 失败不清零 / 单作品隔离 | ✅ 实测通过 |
| 缓存 / 并发 / 去重 | ✅ TTL 生效、并发实测 max=3、30s 防抖 |
| 回归 | ✅ **66 = 66，0 新增失败** |
| 白名单 | ⚠️ 1 项偏差，已裁定接受（§6） |
| Git | ✅ 仅报告，未提交 |

**总评：✅ 验收通过，任务交付。** 遗留 L-1（真机冒烟）建议在 Electron 运行时人工确认一次推送链路。

---

## 10. 相关文件

- 任务书：`Reports/ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001-TASKBOOK-001.md`
- M4 实施报告：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-product-metrics-background-refresh--ARC-COLLAB-20261218-0001.md`
- M3 复核脚本（临时）：`C:\Users\Administrator\AppData\Local\Temp\opencode\m3-verify-stats-e2e.js`
- M3 基线快照（临时）：`C:\Users\Administrator\AppData\Local\Temp\opencode\rokit-baseline.json`
