# ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001 · M4 任务书

> 派发方：M3 协调员
> 承接方：M4 程序员
> 授权范围：**仅限本任务书 §2 列出的文件**。不得修改视频录屏、视频清理、配音字幕等无关功能。
> 停止条件：完成 §3 实现 + §4 测试 + §5 汇报即停。**不执行 git commit / push / reset / 工作区清理。**

---

## 1. M3 架构检查结论（已核实，行号为当前事实）

### 1.1 现有调用链

```
用户进入「我的作品」(route='works')
  └─ index.html:5676  renderWorks()                      ← 同步渲染，已立即可用 ✅
  └─ index.html:5679  if(!__ghs.worksFirstLoaded)
        └─ setTimeout(600ms) → window.refreshWorksGithubStats()   ← 渲染层阻塞点 ❌
              └─ renderer-utils/works-stats.js:23  refreshWorksGithubStats()
                    └─ await api.refreshGithubStats(payload)      ← 等待全部网络 ❌
                          └─ electron/preload.js:122 → ipcRenderer.invoke('works:refresh-github-stats')
                                └─ electron/main.js:1572  ipcMain.handle
                                      └─ main.js:914  refreshGithubStats(works)
                                            ├─ GitHub: fetchGithubMeta → stars
                                            ├─ GitHub: fetchGithubReleaseDownloads → dl
                                            └─ YouTube: fetchYoutubeViewCount → yt_views
```

### 1.2 可直接复用的资产（**不要重写**）

| 资产 | 位置 | 复用方式 |
|---|---|---|
| `refreshGithubStats(works)` | `electron/main.js:914` | 已有 `Promise.allSettled`（单作品失败不影响其他）、GitHub/YouTube 分离、失败保留旧值、错误细分（http/network/timeout/parse/no-field）。**逻辑保持不变**。 |
| `fetchGithubMeta` / `fetchGithubReleaseDownloads` | `main.js` | 不动 |
| `fetchYoutubeViewCount` / `parseYoutubeVideoId` | `main.js:1250-1360` | 不动 |
| 数据列 `star` / `dl` / `yt_views` / `yt_updated_at` | `electron/store.js:250,387-389,1473-1480` | 已支持 PATCH 式 `saveWork` 局部更新，**不需要新表 / 新迁移** |
| `works-stats.js` 的增量 DOM 刷新 | `renderer-utils/works-stats.js:130-137` | 已有"只改三栏数字"的局部刷新，改造成后台推送消费端 |
| `ytViewsText(w)` | `index.html:17961` | YouTube 显示规则已正确（无链接→`—`，有链接+0→`0`）。**继续复用，但需按 §3.2 扩展语义** |

### 1.3 已确认的两个缺陷（M3 实测，非推断）

**缺陷 A：Star / 下载列显示规则错误**（违反任务书 §二.1、§二.2）

- `index.html:23819`：`'<div class="wv">Star<b>'+(w.star||0).toLocaleString()+'</b></div>'`
- `index.html:23819`：`'<div class="wv">下载<b>'+(w.dl||0).toLocaleString()+'</b></div>'`
- `renderer-utils/works-stats.js:134-135`：`(w.star || 0)` / `(w.dl || 0)`

→ **没有 GitHub 链接的作品，Star 和下载被显示成 `0`，而不是要求的 `—`。**
→ 且 `w.star || 0` 把「有链接但真实值为 0」和「无链接」混为一谈，无法区分。

**缺陷 B：渲染层阻塞**（违反任务书 §三.2、§四.8）

- `renderer-utils/works-stats.js:57`：`await getApi().refreshGithubStats(payload)` —— 渲染层 `await` 全部网络请求，
  期间 `ghs-loading` 类使卡片 `pointer-events:none`（`index.html:1086`），**用户无法点击卡片**，直到全部请求结束。
- GitHub 超时 9s × 多作品串行段 → 页面可被阻塞数十秒。
- 且 `__ghs.isRefreshing` 为 true 时直接 `return`，**快速切页会丢失请求**（违反 §四.11）。

---

## 2. 授权修改的文件（**白名单**）

| 文件 | 允许的改动 |
|---|---|
| `ai-launch-master/renderer-utils/works-stats.js` | 主要改动：异步化、去阻塞、展示规则、后台任务调度 |
| `ai-launch-master/index.html` | `renderWorks` 的三栏渲染表达式（改用新 helper）；`route('works')` 触发段；新增 helper 定义；注入 `window.__ghs` 相关新 API |
| `ai-launch-master/electron/main.js` | **仅新增**一个后台调度 IPC handler + 一个推送 channel（不改 `refreshGithubStats` 内部逻辑） |
| `ai-launch-master/electron/preload.js` | **仅新增**对应的 API 桥接（不改既有方法签名） |
| `ai-launch-master/tests/works-stats.test.js` | 允许新增用例（**不得删除/弱化既有断言**） |
| `ai-launch-master/tests/yt-views-display.test.js` | 允许新增用例（**不得删除/弱化既有断言**） |
| `ai-launch-master/tests/<新增文件>.test.js` | 允许新增测试文件（建议 `works-stats-async.test.js`） |

**禁止改动**：`electron/store.js`（持久化已满足）、`electron/recorder*.js`、`electron/video-*.js`、`electron/voice*.js`、`electron/caption-burn.js`、任何 `docs/`、`Reports/`。

---

## 3. 实现要求（最小必要改动）

### 3.1 展示规则（最高优先级，必须先做对）

新增一个**唯一**的展示 helper，三处渲染（`renderWorks` 主渲染、`works-stats.js` 局部刷新、作品详情页 `index.html:5155`）统一使用，避免漂移。

建议放在 `index.html` 主 IIFE 中（紧邻现有 `ytViewsText`，`index.html:17961` 附近），并通过 deps 注入给 `works-stats.js`：

```js
// 统计三栏显示规则（链接状态与数据状态**独立**）
// GitHub Star / 下载：
//   无 GitHub 链接            → '—'
//   有 GitHub 链接 + 数据为 0  → '0'
//   有 GitHub 链接 + 无数据    → '0'（有历史成功数据则用历史数据）
// YouTube 播放：
//   无 YouTube 链接            → '—'
//   有 YouTube 链接 + 播放为 0 → '0'
//   有 YouTube 链接 + 无数据    → '0'（有历史成功数据则用历史数据）
function hasGithubLink(w){ ... }   // 判定依据：作品 url 是否为 github.com 链接
function githubStatText(w, field){ // field: 'star' | 'dl'
  if (!w) return '—';
  if (!hasGithubLink(w)) return '—';
  var n = Number(w[field]);
  if (!isFinite(n) || n < 0) return '0';   // 未获取到 / 失败 → 0；有历史数据时 w[field] 已是历史值
  return n.toLocaleString();
}
```

**关键点**：
- `hasGithubLink` 的判定**必须复用 main.js 的同一套语义**（`/github\.com/i.test(w.url)`）。
  main.js:928 的过滤条件是 `typeof w.url === 'string' && /github\.com/i.test(w.url)`。请保持一致，并在代码注释里互相标注。
- 有链接但数据为空 → 显示 `'0'`（任务书明确要求），**不是** `'—'`。
  ⚠️ 这与现有 `ytViewsText` 的语义**不同**（现有 `ytViewsText` 在有视频 ID 但 `yt_views == null` 时返回 `'—'`）。
  **必须按任务书要求改为 `'0'`**，并在报告里说明这是有意的行为变更（`ytViewsText` 的历史测试断言若冲突，需更新测试文件 `tests/yt-views-display.test.js` 中对应断言，但**只能改这一条语义相关的断言**，其余不得弱化；在报告中列出改了哪一条、为什么）。
- `w.star` / `w.dl` 在 store 里是 `DEFAULT 0`，所以「有链接但从未获取成功」时 `w.star === 0` → 显示 `'0'` 天然满足要求。
  **但请确认 store 返回值**：确认 `listWorks` 是否把 `star`/`dl` 读成 `0` 而非 `null`。若为 `0`，则「有链接 + 无数据」和「有链接 + 真实 0」不可区分 —— 两者都显示 `0`，符合任务书要求（§二.1 第三条：有链接但未获取到或失败 → 显示 `0`）。**无需**额外区分。

### 3.2 异步架构

**核心原则：渲染层不得 `await` 网络请求。**

```
进入「我的作品」
  1. renderWorks()  ← 同步、立即（读取本地 state.works + 已有缓存统计）
  2. 调度后台刷新（不阻塞、不 await）
       └─ 发起 IPC（fire-and-forget 或短超时）
  3. 主进程后台执行 refreshGithubStats()
  4. 主进程通过 webContents.send 推送结果到渲染层
  5. 渲染层收到推送 → 局部更新三栏数字（复用现有 works-stats.js:130-137 逻辑）
  6. 用户已离开页面 → 结果仍由主进程写入 store.saveWork()，下次进入直接读到
```

**主进程侧**（`electron/main.js`）：

- 新增一个**后台调度** IPC（建议 channel 名 `works:schedule-stats-refresh`）：
  - 入参：`{ works: [{id,url,yt_url,name}], force: bool }`
  - 行为：**立即返回** `{ ok:true, scheduled:true }`，不等待网络。
  - 内部：`setImmediate` / `Promise.resolve().then(...)` 启动 `refreshGithubStats(works)`，
    完成后 `store.saveWork(...)` 持久化，并 `mainWindow.webContents.send('works:stats-updated', { updates })`。
  - **不阻塞主进程事件循环**：`refreshGithubStats` 本身是 async + `Promise.allSettled`，
    网络 I/O 在 libuv 线程池，**不会**阻塞 Electron 主界面。继续复用它即可，不要写同步网络调用。
- **并发控制**（任务书 §四.3）：主进程侧对同一批作品的请求做**并发上限**，建议 `CONCURRENCY = 3`。
  - 当前 `main.js:953` 是 `Promise.allSettled(targets.map(...))` —— **全部并发**，N 个作品 = N 组并发请求。
  - **要求**：在 `refreshGithubStats` 内部改为**分批/信号量**并发（并发上限 3），批次间不阻塞主进程（用 `await` 让出事件循环）。
  - ⚠️ 这是对 `main.js:953` 的一处**最小**改动（把 `Promise.allSettled(targets.map(...))` 换成分批 helper），**其余内部逻辑不动**。
- **去重**（§四.6）：主进程维护一个 `inflight` 集合（key = workId + 平台）。
  - 同一个作品已在请求中 → 直接跳过，不重复发起。
  - **防抖**：同一作品在 `DEBOUNCE_MS`（建议 30s）内被再次调度 → 跳过。
- **超时**：GitHub 已有 9s 超时（`fetchGithubMeta` 内），YouTube 需确认有无超时；若没有，M4 需**新增**超时保护
  （建议 9s，`AbortController`），并把超时归类为 `kind:'timeout'`。
- **限流**（§四.4）：GitHub 429 → 记录错误，不清空旧数据；若已有 token 复用 `oauth.getTokenForInternal('github')`（已有，保持）。

**渲染层侧**（`renderer-utils/works-stats.js` + `index.html`）：

- `refreshWorksGithubStats(opts)` 改造为**调度器**，不再 `await` 网络：
  - 立即计算需要刷新的作品集合（TTL 判断），`api.scheduleStatsRefresh(payload)` 发出请求后**立刻 return**。
  - **不阻塞**：不再对卡片加 `ghs-loading`（该类含 `pointer-events:none`，会挡住用户操作，违反 §四.8）。
    如需视觉反馈，用**不阻断交互**的样式（例如单独的 `.ghs-pending` 类，只改透明度/数字，不改 `pointer-events`）。
  - **不 `await` 到结束**：函数同步返回；结果通过推送事件回来。
- **推送消费**：`works-stats.js` 暴露 `applyUpdates(updates)`，由 preload 暴露的
  `api.onStatsUpdated(cb)` 回调触发；`index.html` 在主 IIFE 中注册一次。
  - 收到推送后：更新 `state.works` 中对应作品的 `star` / `dl` / `yt_views` / `yt_updated_at`，
    然后**局部刷新该卡片的三个数字**（复用现有逻辑，但改用 §3.1 的新 helper）。
  - **如果该作品卡片不在当前 DOM（用户已切页）** → 只更新 `state`，不报错，下次 `renderWorks()` 自然带上新值。
- **TTL / 缓存有效期**（§四.2）：
  - YouTube 已有 TTL = 6h（`works-stats.js:42`）。**保留**。
  - GitHub Star / 下载**新增** TTL：建议 **1 小时**（`GITHUB_CACHE_TTL = 60*60*1000`）。
    新增字段 `github_updated_at`（ISO 字符串）到 work 对象，**内存态即可**（不必落库，最小改动）。
    ⚠️ 若不落库，则每次启动应用都要重新拉一次 GitHub —— 这是可接受的（一次），但要在报告中说明。
    **优先**：先尝试在 `store.js` 复用现有列？ —— **不行**，`store.js` 是白名单外文件。
    ⇒ **决定：GitHub TTL 时间戳保存在渲染层内存（`w.githubUpdatedAt`），不落库。**
      `works-stats.js:91` 已有 `w.githubUpdatedAt = Date.now();` 这一行，**正好可复用**，无需新增字段。
      启动后首次进入会拉一次 GitHub，之后 1 小时内不再重复。符合 §四.1「避免每次进入页面都重复请求」。
- **失败语义**（§四.5、§四.9）：
  - 任一作品失败 → **只影响该作品**，其他作品正常更新（main.js 的 `Promise.allSettled` 已保证）。
  - 失败**绝不清零**已有历史数据：现有逻辑已做到（`typeof u.stars === 'number'` 才回写），**保持不变**。
  - 网络失败**不得**让作品列表不可操作：去掉 `ghs-loading` 的 `pointer-events:none` 即解决。

**`index.html` 侧**：
- `route('works')` 的触发段（`index.html:5676-5685`）：
  - 去掉 `setTimeout(600ms)` 的"延迟让 UI 先渲染" hack —— 既然已真正异步，无需延迟。
  - `__ghs.worksFirstLoaded` 的"仅一次"逻辑改为：**每次进入 works 页都调度一次**，
    但由 **TTL + 主进程去重/防抖** 保证不会重复请求（§四.1、§四.11）。
    这同时修复「快速切页丢失请求」的问题。
- `renderWorks` 的三栏（`index.html:23819`）改用 §3.1 的 helper。
- 作品详情页 `index.html:5155` 的播放量也改用统一 helper（三处共用，避免漂移）。

### 3.3 preload 桥接（`electron/preload.js`）

新增（**不改动既有 `refreshGithubStats` 签名**，保留向后兼容）：
```js
scheduleStatsRefresh: (payload) => ipcRenderer.invoke('works:schedule-stats-refresh', payload),
onStatsUpdated: (cb) => { /* 订阅 'works:stats-updated'，返回取消订阅函数 */ }
```

---

## 4. 测试要求

**测试文件**：
- 扩展 `tests/works-stats.test.js`（保留全部既有断言）
- 扩展 `tests/yt-views-display.test.js`（保留全部既有断言，仅允许修改 §3.1 提到的 `ytViewsText` 语义断言）
- 新增 `tests/works-stats-async.test.js`（建议）

**必须覆盖（对应任务书 §六）**：

| # | 用例 | 建议测试层级 |
|---|---|---|
| 1 | 无 GitHub 链接 → Star 显示 `—` | 纯函数（helper） |
| 2 | 无 GitHub 链接 → 下载显示 `—` | 纯函数 |
| 3 | 无 YouTube 链接 → 播放显示 `—` | 纯函数 |
| 4 | 有 GitHub 链接 + star=0 → 显示 `0` | 纯函数 |
| 5 | 有 GitHub 链接 + dl=0 → 显示 `0` | 纯函数 |
| 6 | 有 YouTube 链接 + yt_views=0 → 显示 `0` | 纯函数 |
| 7 | 有链接但从未获取到数据 → 显示 `0`（有历史数据则用历史值） | 纯函数 |
| 8 | **网络延迟时作品页立即可用** | `works-stats.js`：断言 `refreshWorksGithubStats()` **同步返回**（不 await 网络）；断言未对卡片加阻断交互的 class |
| 9 | **后台成功后前台自动更新** | `works-stats.js`：模拟 `onStatsUpdated` 回调 → 断言 DOM 三栏被更新 |
| 10 | **网络失败时列表仍可操作** | 断言失败路径不加 `pointer-events:none` 类；断言不抛错 |
| 11 | **网络失败时历史统计不丢失** | 断言失败回调后 `w.star` / `w.dl` / `w.yt_views` 保持原值 |
| 12 | **多作品并发不串位** | `works-stats.js`：2+ 作品乱序返回 → 断言各自数值落到正确卡片/作品 |
| 13 | **快速切换页面不重复请求 / 无 UI 异常** | 连续调用 `refreshWorksGithubStats()` 多次 → 断言调度次数符合 TTL 预期；断言无未捕获异常 |
| 14 | **TTL 生效** | 刚更新过 → 不再调度；`githubUpdatedAt` 过期 → 再次调度 |
| 15 | **主进程并发上限 ≤ 3** | 若能直接驱动 `main.js` 的 helper 则测；否则用源码断言 + 逻辑副本测试 |
| 16 | **去重 / 防抖** | 同作品短时间重复调度 → 主进程只发一次请求 |
| 17 | **原有功能无回归** | 运行全部既有测试（`npx vitest run`）必须全绿（既有 `tests/store.test.js` 的 23 条 ABI 失败是**已知环境问题**，非本次引入，不得新增失败） |

**测试隔离要求**：
- **不得修改用户真实作品数据**。测试必须使用**隔离的临时目录 / 内存 stub**。
  - `works-stats.js` 的测试：注入 `api` stub（`vi.fn`），不触网、不落库。**沿用现有 harness 模式**（`tests/works-stats.test.js` 已有 `makeCard`/`makeDoc`/`setup`，直接扩展）。
  - `store` 相关测试：若必须落库，用 `os.tmpdir()` 下的隔离目录。
- 不允许测试真实触网（GitHub / YouTube API）。

**回归基线**：
- 执行 `cd ai-launch-master && npx vitest run` 全量。
- 记录：总数、既有失败数（基线）、本次新增失败数（必须为 0）。
- 既有失败基线：**已知 `tests/store.test.js` 23 条失败（better-sqlite3 ABI 135 vs 137）**，属环境问题，不在本次范围。
  M4 需在报告中给出**实测数字**，不得自报。

---

## 5. M4 汇报要求（完成后）

必须提供（**含实测数字**，不接受"应该通过"）：

1. **修改文件清单**（逐文件：一句话说明改了什么）
2. **改动前后调用链对比**（阻塞 → 异步）
3. **展示规则实现位置**（helper 名称 + 行号）+ 三处渲染是否统一
4. **缓存策略**（GitHub TTL / YouTube TTL / 落库与否 / 去重窗口 / 并发上限）
5. **主进程推送 channel 名**与 preload API 名
6. **测试结果实测数字**：总数 / 通过 / 失败 / 既有失败基线 / 本次新增失败
7. **Git 状态**：`git status --short`（**只报告，不提交**）
8. **遗留问题与已知限制**（如实列出，不掩饰）
9. 明确声明：未修改白名单外文件、未删除历史数据、未执行 git commit/push/reset

---

## 6. 硬性边界

- **不执行** `git commit` / `git push` / `git reset` / `git checkout --` / 工作区清理。
- **不删除**任何历史数据或历史报告。
- **不修改**白名单外文件（含 `electron/store.js`、`docs/`、其它 `Reports/`）。
- **不重构**无关模块。
- **不采信自报**：M3 将独立复核测试数字与代码事实。
- 完成后**立即停止并汇报**，不自动接续其它任务。

---

## 7. M3 验收要点（供 M4 自查）

- [ ] 显示规则：链接状态与数据状态**完全独立**，6 种组合全部正确
- [ ] 渲染层**无** `await` 网络
- [ ] 卡片**无** `pointer-events:none` 阻断
- [ ] 失败**不清零**历史数据
- [ ] 单作品失败**不影响**其他作品
- [ ] 存在**并发上限**与**去重/防抖**
- [ ] 用户已离开页面时，结果**仍落库**
- [ ] 快速切页**不丢请求**、**不重复请求**
- [ ] 三处渲染（列表 / 局部刷新 / 详情页）**共用同一 helper**
- [ ] 测试**不触网**、**不动用户真实数据**
- [ ] 全量 vitest **无新增失败**
