# 阶段 5 交付报告 · 发布成功统计与事件上报

> **任务**：`ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001`
> **执行者**：M3「m3-协调员」（M4 已停用，全程未调用 / 派发 / 恢复 M4）
> **日期**：2026-12-24
> **状态**：✅ 开发完成，已提交，等待 GPT 与用户验收
> **下一阶段**：**未进入**（按任务 §十三，阶段 5 完成后立即停止）

---

## 0. 一句话结论

真实发布成功 → 本地持久化事件队列 → 异步上报 → 服务端幂等入库 → 客户端确认 → 本地队列完成处理。

- **统计系统失败不可能影响发布结果**（见 §11，逐路径论证 + 自动化验证）。
- **不存在「无法可靠判定成功」的发布路径被猜测成功**（见 §12，fail-safe 处理）。
- 两仓库已分别提交，**未推送远程**，**无密钥 / 令牌 / 口令 / 验证码入库**。

---

## 1. 所有发布路径的成功判定清单

阶段 4 清单（9 个真实发布执行根）逐一复核。**判定依据全部是「平台侧已确认」信号**，不是按钮点击、不是任务提交、不是请求发出。

| # | 发布根 | 位置 | 成功判定条件 | 失败 / 部分成功 / 不确定 | 是否产生统计事件 | 产生位置 |
|---|---|---|---|---|---|---|
| 1 | `pubExec`（浏览器自动发布） | `main.js` `pubExec(platformId, stage, payload)` | 平台页面上的 submit 脚本返回 `{status:'ok'}` | `filled` / `confirm` / `manual` / `need_*` **均不是**成功 | ✅ 是 | 渲染层 `markPub(status:'ok')` 落库后上报（Main 创建事件） |
| 2 | `pubExecYouTube`（YouTube Data API v3） | `main.js` `pubExecYouTube` | `result.ok === true` **且**取得真实 `videoId` | `NOT_CONNECTED` / `YOUTUBE_REAUTH_REQUIRED` / `SCOPE_INSUFFICIENT` → `need_login`；`VIDEO_FILE_NOT_FOUND` → `need_file`；其余 → `manual` | ✅ 是 | 渲染层 `markPub` / 首秀计划执行器（`correlationKey`） |
| 3 | `githubPutVideo`（GitHub 视频 + 封面） | `main.js` `githubPutVideo` | MP4 **与** 封面**两次** Contents API 写入都 `ok` | 任一失败即提前 return（`video-upload` / `cover-upload`） | ✅ 是 | 同上 |
| 4 | `githubPutFile`（GitHub 文章） | `main.js` `githubPutFile` | Contents API 返回 `ok` | `no-token` / `no-publish-repo` / `file-exists` / 网络不确定 | ✅ 是 | 同上 |
| 5 | `githubPublishPages`（GitHub Pages 站点） | `main.js` `githubPublishPages` | 视频 / 封面 / 文章 HTML / 首页**全部**上传并校验通过 | 任一上传失败即 return；`deployStatus='errored'`（构建失败但文件已写入）**仍算发布动作成功**，与既有 `pubs` 口径一致 | ✅ 是 | 同上 |
| 6 | `wechat:draft-create`（公众号**草稿**创建） | `main.js` `ipcMain.handle('wechat:draft-create')` | — | `POST /cgi-bin/draft/add` 成功只代表**草稿写入后台**，用户仍需到后台手动群发 | ❌ **否** | —（**草稿 ≠ 发布**，明确不统计） |
| 7 | `wechat:publish`（公众号群发**提交**） | `main.js` `ipcMain.handle('wechat:publish')` | — | `publishDraft` 返回 `status:'publishing'` 只表示微信**已受理**（拿到 `publish_id`），最终成败由微信侧异步判定 | ❌ **否** | —（避免把「提交成功但群发失败」误统计） |
| 8 | `wechat:publish-video`（公众号群发**视频**提交） | `main.js` `ipcMain.handle('wechat:publish-video')` | — | `publishVideoMessage` 返回 `status:'publishing'` 同上 | ❌ **否** | — |
| 9 | `wechat:publish-status`（公众号群发**结果确认**） | `main.js` `ipcMain.handle('wechat:publish-status')` | 微信 `/freepublish/get` 返回 `publish_status === 0` | `pending`（仍在处理）/ `failed`（`fail_list`）/ `unknown` 一律**不**统计 | ✅ 是 | 渲染层 `manualCheckStatus` → `markPub('wechat',{status:'ok'})` → 上报 |

### 1.1 首秀计划（后台发布，渲染层不可见）

计划执行器**直接调用**上述 Main 发布函数（不经渲染层 ⇒ 渲染层的 `markPub` 看不到）：

| 平台 | 调用链 | 关联键 | 事件数 |
|---|---|---|---|
| GitHub | `publishVideo` → `publishPages` → `publishFile`（**三个** Main 根） | 任务 `pub_key` | **1 个**（三个子步骤共用同一 `correlationKey`） |
| YouTube | `publishVideo`（= `pubExecYouTube`） | 任务 `pub_key` | 1 个 |
| 微信公众号 | `createDraftEntry` | — | **0 个**（只创建草稿，不算发布） |

### 1.2 其它平台（V2EX / 掘金 / 小红书 / 即刻 / 知乎 / Facebook / X / 抖音 / B站 / Product Hunt）

这些平台走根 #1（`pubExec` 浏览器路径），成功判定由平台页面的 submit 脚本给出。

**关键区分**：当平台返回 `status:'manual'`（Rokit 已填好、**用户**在平台页面点发布）时，**不统计** —— 因为那不是「平台侧确认的成功」，把它算进去会把「人工发布」冒充成「自动发布成功」。

### 1.3 重复记录风险与消除

| 风险 | 消除方式 |
|---|---|
| 同一发布被多个回调确认 | `correlationKey` → **确定性派生** `event_id`（`evt_c_` + sha256 前 32 位）⇒ 同键只产生一个事件 |
| 首秀计划三子步骤各发一次 | 三处共用同一 `pub_key` 作 `correlationKey` ⇒ 合并为一个事件 |
| Main 与 Renderer 同时发（双计数） | Main 侧**只在调用方显式传 `correlationKey` 时**发事件（即渲染层不可见的计划场景）；渲染层可观察的路径统一由 `markPub` 落库后上报 |
| 应用重启 / 任务重跑 | `event_id` 确定性派生 ⇒ 本地主键 + 服务端唯一索引**双重**去重 |

---

## 2. 每个平台是否产生正确的成功事件

| 平台 | 成功事件 | 说明 |
|---|---|---|
| GitHub | ✅ | 文章 / 视频 / Pages 三条路径各自独立判定；计划任务合并为 1 个 |
| YouTube | ✅ | API 明确返回 `videoId` 才算 |
| 微信公众号 | ⚠️ **条件产生** | **仅**在群发结果被微信确认（`publish_status===0`）时产生；**草稿创建 / 群发提交一律不产生** |
| V2EX / 掘金 / 小红书 / 即刻 / 知乎 / Facebook / X / 抖音 / B站 / Product Hunt | ✅（`status:'ok'` 时） | 平台页面 submit 脚本确认；`manual`（用户自行发布）**不产生** |
| 未知 / 未登记平台 | ❌ | fail-safe：平台代码不在白名单 ⇒ **拒绝入队**（不猜） |

---

## 3. 本地事件队列结构及持久化方案

### 3.1 持久化方案

- **存储**：Electron 主进程既有 SQLite（`electron/store.js`，`better-sqlite3`），**新增 v13 迁移**建表 `publish_event_queue`。
- **不使用** JSON 兜底作为主存；JSON 模式仅在 SQLite 完全不可用时由既有机制兜底（此时 `listPublishEvents()` 返回空列表而**不崩溃**）。
- **迁移幂等**：`CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`；重复初始化实测零影响。

### 3.2 表结构（**只存统计元数据**）

```sql
CREATE TABLE IF NOT EXISTS publish_event_queue (
  event_id        TEXT PRIMARY KEY,   -- 全局唯一事件 ID（与服务端 (user_id,event_id) 唯一索引配合）
  user_id         TEXT DEFAULT '',    -- 事件所属用户（由 Main 从会话确定）
  platform        TEXT NOT NULL,      -- 发布平台代码
  event_type      TEXT NOT NULL,      -- 事件类型（当前只有 publish.succeeded）
  succeeded_at    TEXT NOT NULL,      -- 发布成功时间（ISO）
  event_version   INTEGER DEFAULT 1,  -- 事件数据版本
  status          TEXT DEFAULT 'pending',  -- pending | uploading | done | failed
  attempts        INTEGER DEFAULT 0,  -- 已尝试上传次数
  next_attempt_at TEXT DEFAULT '',    -- 下次可尝试上传的时间戳（退避）
  last_error      TEXT DEFAULT '',    -- 最近失败原因（不含任何凭据）
  created_at, updated_at
);
```

★ **表里没有** `title` / `body` / `url` / `tags` / `file_path` / `app_id` / `app_secret` / `cookie` / `token` / `publish_account` 列 ⇒ **隐私边界由表结构本身保证**（比代码约定更可靠）。已用独立脚本逐列核对。

### 3.3 状态机

```
pending ──► uploading ──► done            （服务端确认）
   ▲            │
   │            └──► failed ──(退避到期)──► uploading
   └────────────────────────────────────────┘
```

- `uploading` 标记用于**避免重复并发上传**。
- 失败事件**绝不被删除**；只有服务端明确确认（`inserted` **或** `duplicate`）才标记 `done`。

### 3.4 Store API

`addPublishEvent`（幂等：同 `event_id` 只更新）/ `listPublishEvents` / `listPendingPublishEvents` / `updatePublishEvent` / `deletePublishEvent` / `publishEventQueueStats`。

---

## 4. 自动上传、失败重试和补传机制

模块：`electron/publish-event-reporter.js`（Main 进程内）。

| 机制 | 实现 |
|---|---|
| 触发 | ① 定时轮询（默认 60s，`start()`）② 登录成功 / 会话恢复（`resume()`，**立即**补传一次）③ 应用启动恢复队列 |
| 批量 | 单次最多 **50** 条（与服务端上限一致）⇒ 一条 HTTP 请求上传一批 |
| 退避 | `min(15s × 2^(n-1), 30min)` ⇒ 指数退避 + 上限，**避免持续请求** |
| 并发保护 | **single-flight**（同一时刻只允许一次上传在飞）⇒ 定时轮询 / 登录触发 / 发布触发三条路径不会重复并发上传 |
| 成功判定 | **只有**服务端在 `results` 里确认了该 `eventId` 才标记 `done`；未确认 ⇒ 保留并按退避重试 |
| 重复事件 | 服务端返回 `outcome:'duplicate'` ⇒ **同样**标记完成（服务端已接收），但计入 `duplicates` 而非 `uploaded` |
| 网络失败 / 超时 / 5xx | 事件**保留**在本地队列，标记 `failed` + 写入 `next_attempt_at` |
| 会话失效 | 返回 `session_expired` / `session_revoked` / `unauthenticated` / `account_disabled` ⇒ **暂停上传**，交由既有账号会话机制处理；事件**保留** |
| 退出登录 | `pause()` ⇒ 停止上传；事件**保留**（**不删除**） |
| 重新登录 | `resume()` ⇒ 恢复上传 + 立即补传 |
| **换账号** | **用户归属检查**：只上传 `user_id` **明确等于**当前登录用户的事件；`user_id` 为空（归属未确定）的事件**也不上传**（避免把 A 的事件传到 B 名下）；跳过的事件**保留在队列** |
| 单次上传数量 / 频率限制 | 单批 ≤50 条；轮询间隔 ≥5s（`setTimers` 可注入，测试用） |

---

## 5. 服务端 API 和数据库结构

### 5.1 API

```
POST /api/v1/stats/publish-events
Headers: Authorization: Bearer <accessToken>
Body:    { "events": [ { eventId, platform, eventType, succeededAt, eventVersion? } ] }   // 1..50 条
```

**响应**：
```json
{ "success": true, "data": {
    "accepted": 1,        // 本次新写入
    "duplicates": 0,      // 已被接收过（幂等命中）
    "received": 1,        // 本次服务端已接收总数
    "results": [ { "eventId": "...", "outcome": "inserted" | "duplicate" } ] } }
```

**错误**：`401 UNAUTHENTICATED` / `400 VALIDATION_FAILED` / `429 RATE_LIMITED` / `500 INTERNAL_ERROR`。

### 5.2 校验规则

- 用户 ID：**只**从有效会话取（`requireUser` 守卫：Access Token 签名 + 服务端会话状态 + 账号状态）。请求体里**没有** `userId` 字段（Zod 默认 strip 未知键）⇒ 客户端提交的用户 ID 被**丢弃**。
- `eventId`：8..64 位，`[A-Za-z0-9_-]`。
- `platform`：13 个平台代码白名单。
- `eventType`：只有 `publish.succeeded`。
- `succeededAt`：合法 ISO 时间。
- `eventVersion`：1..100，缺省 1。
- 批量上限 50。

### 5.3 数据库结构

```sql
CREATE TABLE `publish_events` (
  `id`            BIGINT NOT NULL AUTO_INCREMENT,
  `user_id`       BIGINT NOT NULL,           -- 服务端从会话确定
  `event_id`      VARCHAR(64) NOT NULL,      -- 客户端生成的全局唯一事件 ID
  `platform`      VARCHAR(32) NOT NULL,
  `event_type`    VARCHAR(48) NOT NULL,
  `succeeded_at`  TIMESTAMP    NOT NULL,
  `event_version` INT NOT NULL DEFAULT 1,
  `received_at`   TIMESTAMP NOT NULL DEFAULT (now()),   -- 服务端接收时间
  `created_at`    TIMESTAMP NOT NULL DEFAULT (now()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_publish_events_user_event` (`user_id`,`event_id`),  -- ★ 幂等核心
  KEY `ix_publish_events_user`     (`user_id`),
  KEY `ix_publish_events_platform` (`platform`),
  KEY `ix_publish_events_type`     (`event_type`),
  KEY `ix_publish_events_succeeded`(`succeeded_at`),
  KEY `ix_publish_events_received` (`received_at`)
);
```

★ 表结构**没有** `title` / `body` / `url` / `tags` / `path` / `account` / `app_secret` / `cookie` / `token` 列。

### 5.4 普通用户不能改别人的数据

- 本接口只有**追加**语义，无更新 / 删除端点。
- `user_id` 由会话确定 ⇒ 事件只能归属于当前认证用户。
- 不同账号提交**同一** `event_id` ⇒ 各自 `(user_id, event_id)` 组合独立 ⇒ 各存一行，互不覆盖（已测）。

---

## 6. 幂等及去重机制

**四道防线**：

| 层 | 机制 | 作用 |
|---|---|---|
| ① 客户端事件生成 | `correlationKey` → **确定性** `event_id`（`evt_c_` + sha256 前 32 位） | 同一次逻辑发布即使重复执行（重启 / 重跑）也得到**同一** `event_id` |
| ② 客户端本地队列 | `event_id` 是**主键**，`addPublishEvent` 用 `ON CONFLICT DO UPDATE` | 同键重复入队只**更新**，不新增第二行 |
| ③ 客户端上报 | 服务端未确认的事件**不**标记完成 | 未确认 ⇒ 保留 + 退避重试 |
| ④ 服务端数据库 | `UNIQUE (user_id, event_id)` + 逐条 INSERT 冲突即忽略 | 重复提交只计一次 |

★ 幂等实现细节：服务端采用**逐条 INSERT**（而非多值 INSERT）—— 冲突只影响冲突的那一条，其余事件仍能入库（多值 INSERT 会整批失败）。冲突判定用**数据库唯一索引错误码**，且**逐层检查 Drizzle 的 `cause` 链**（Drizzle 会把驱动错误包进 `DrizzleQueryError.cause`；不检查 cause 链会把重复提交误判成 500 —— 这是实施中实测发现并修复的真实缺陷）。

---

## 7. 隐私字段检查

### 7.1 上报体（真实 HTTP 抓包实测）

```json
{ "events": [ { "eventId": "...", "platform": "github",
                "eventType": "publish.succeeded",
                "succeededAt": "...", "eventVersion": 1 } ] }
```

**恰好 5 个字段**（+ 服务端自行确定的 `user_id`，客户端**不传**）。

### 7.2 逐项核对

| 禁止上传项 | 上报体 | 本地队列表 | 服务端表 | 结论 |
|---|---|---|---|---|
| 作品标题 | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| 作品正文 | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| 视频 / 图片 / 音频 | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| 素材文件 | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| 本地文件路径 | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| 第三方平台账号名 | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| AppID / AppSecret | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| Cookie / Token | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| 作品链接 | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| 无关个人信息 | ❌ 无 | ❌ 无列 | ❌ 无列 | ✅ |
| 标签统计 | ❌ 不实现 | ❌ 不实现 | ❌ 不实现 | ✅ 本阶段不含 |

★ **事件 ID 与用户 ID 之外，不采集任何作品相关数据。** 隐私边界由**表结构 + 上报体白名单**双重保证（不依赖代码自觉）。

★ **发布统计与未来标签统计保持独立**：本阶段**不**实现自定义标签统计；本地队列表与 `pubs` 表**完全独立**（不复用 `pubs` 的 `title`/`body`/`url` 等列）。

---

## 8. 修改文件与 Git 提交

### 8.1 `rokit-platform`（HEAD `50208b5`，7 文件 +249 / −0）

| 文件 | 变更 |
|---|---|
| `server/src/db/schema.ts` | 新增 `publishEvents` 表 + `PUBLISH_EVENT_TYPES` + 类型导出 |
| `server/src/modules/stats/routes.ts` | 新增：`POST /api/v1/stats/publish-events` + Zod 白名单校验 |
| `server/src/modules/stats/service.ts` | 新增：幂等入库（逐条 INSERT + cause 链冲突判定） |
| `server/src/app.ts` | 注册 stats 路由 |
| `server/drizzle/meta/0003_snapshot.json`、`_journal.json` | Drizzle 迁移快照 |
| `server/tests/publish-events.integration.test.ts` | 16 项真实 HTTP + 真实 MySQL 集成测试 |

> `server/drizzle/*.sql` 按仓库既有约定被 `.gitignore` 排除（`*.sql`），与前三个迁移一致。

### 8.2 `rokit`（两次提交）

**提交 1 · `4b1d68a`**（22 文件 +4719 / −1625）：归档 T-0b~T-0g 已交付但未提交的既有工作。

> **为什么单独一个提交**：阶段 5 要改 `electron/main.js`、`electron/store.js`、`index.html`，而这三个文件**同时**含有 T-0b~T-0g 成果。**实测按 hunk 拆分会让这三个文件语法损坏**（阶段 5 的 hunk 依赖既有 hunk 引入的上下文，例如 `registerSecretsIpc` 被既有改动移动过位置）。⇒ 先单独提交既有工作（**完整保留、未丢弃、未与阶段 5 混入同一提交**），阶段 5 再叠加其上。

**提交 2 · `ac3c284`**（19 文件 +2793 / −45）：阶段 5 主体。

| 文件 | 变更 |
|---|---|
| `electron/publish-event-queue.js` | **新增** 323 行：本地事件队列（状态机 + 持久化 + 白名单构造） |
| `electron/publish-event-emitter.js` | **新增** 188 行：事件发射器（用户 ID 由会话确定 + 关联键派生 + 永不抛异常） |
| `electron/publish-event-reporter.js` | **新增** 481 行：异步上报器（批量 + 退避 + single-flight + 归属检查） |
| `electron/store.js` | v13 迁移（`publish_event_queue` 表）+ 6 个队列 API |
| `electron/main.js` | 3 处发布根接发射器（仅计划场景）+ `publish-event:report-success` / `queue-status` 两个 IPC + 依赖注入 + 账号状态钩子 + 启动补传 |
| `electron/account-session.js` | ★ **修复真实回归**：`onStatusChange` 单槽位 → 多监听器 |
| `electron/preload.js` | 暴露「上报成功」与「队列概览」两个通道 |
| `electron/plan-github-executor.js` | 三处子步骤传 `correlationKey: pubKey` |
| `electron/plan-youtube-executor.js` | 传 `correlationKey: pubKey` |
| `index.html` | `persistMarkedPub` 落库成功后上报（**尽力而为**、不 await、不影响发布结果） |
| `tests/publish-event-reporting.test.js` | **新增** 654 行：36 项单元测试 |
| `tests/publish-event-wiring.test.js` | **新增** 270 行：24 项接线守卫（成功判定正确性） |
| `tests/publish-event-e2e.test.js` | **新增** 322 行：9 项真实 HTTP 端到端 |
| `tests/v12-migration-errors.test.js` 等 6 个 | `CURRENT_VERSION` 12 → 13 版本断言更新（**加强**：`plan-stage-persistence` 另加 v13 表结构与「不含作品内容列」断言） |

### 8.3 Git 合规

- ✅ 两个仓库分别检查状态、分别提交。
- ✅ **未推送远程**。
- ✅ 提交内容经脚本扫描：**无任何真实凭据**（DB 口令 / JWT 密钥 / pepper / 验证码通道）。唯一命中项 `ghp_xxx` 是隐私测试里的**假令牌**，用于证明服务端会**丢弃**它。
- ✅ 用户既有未提交修改**完整保留**（见 §8.2 提交 1）。

---

## 9. 测试、构建和回归结果

### 9.1 新增测试

| 套件 | 数量 | 结果 |
|---|---|---|
| `tests/publish-event-reporting.test.js`（单元） | 36 | ✅ 全绿 |
| `tests/publish-event-wiring.test.js`（静态接线守卫） | 24 | ✅ 全绿 |
| `tests/publish-event-e2e.test.js`（真实 HTTP 端到端） | 9 | ✅ 全绿 |
| `server/tests/publish-events.integration.test.ts`（真实 HTTP + 真实 MySQL） | 16 | ✅ 全绿 |
| **合计新增** | **85** | ✅ |

### 9.2 独立验收脚本（项目规则 C-7：在隔离目录驱动真实生产模块）

| 脚本 | 项数 | 结果 | 说明 |
|---|---|---|---|
| `.bs3-tmp/m3-verify-stage5-store.cjs` | 31 | ✅ 31/31 | 存储层（v13 迁移 / 幂等 / 状态机 / 重启恢复 / 隐私列核对） |
| `.bs3-tmp/m3-verify-stage5-accept.cjs` | 39 | ✅ 39/39 | **全链路**：真实 HTTP + 真实 MySQL + 真实 SQLite |

> 两个脚本均**须用 Electron 二进制**跑（`better-sqlite3` ABI，见既有限制 L-5）：
> `$env:ELECTRON_RUN_AS_NODE='1'; & ".\node_modules\electron\dist\electron.exe" <script>`

★ 验收脚本在实施中**实测发现并修复了两个真实缺陷**：
① 上报器因对象别名导致 `attempts` 每次重试多加一次（已改为快照计数）；
② 服务端因未检查 Drizzle `cause` 链，把重复提交误判成 500（已修复）。

### 9.3 全量回归

| 仓库 | 结果 |
|---|---|
| `rokit`（Electron 应用） | 167 文件（12 失败 / 155 通过）｜**4249 用例（67 失败 / 4178 通过 / 4 skipped）** |
| `rokit-platform/server` | 6 文件 / **109 用例全绿** |

★ **66 条基线失败分布与既有基线逐文件完全一致，0 新增回归**：

```
store.test.js 23 | xiaohongshu-publisher 18 | oauth-browser-launch 7 | store-patch 7
producthunt-publisher 3 | work-detail-new-work-reset 3
plan-scheduler-lifecycle 1 | plan-simulation-safety 1 | voice-engine-pages 1
works-multi-storage 1 | youtube-final-video-publish 1
```

（`store` / `store-patch` 的 30 条是既有 `better-sqlite3` ABI 环境问题，按项目纪律不重建原生模块；其余 36 条为既有 publisher / oauth / scheduler 失败。）

#### ⚠️ 第 67 条：`tests/plan-scheduler.test.js` S6 —— **既有缺陷，非阶段 5 引入**

最终回归中该文件出现 1 条超时失败。已用三重复现实验**确证与阶段 5 无关**：

| 证据 | 结论 |
|---|---|
| `electron/plan-scheduler.js` 在 `c591941`（阶段 4）与当前 HEAD **逐字节相同**（`git diff` 无输出） | 我的改动**未触碰**该文件 |
| 在 `c591941` 的 worktree 上运行同一用例 → **同样超时失败** | 该失败在阶段 5 之前**已存在** |
| 阶段 5 期间的 **4 次**完整全量回归中，该文件失败数均为 **0** | 失败与否取决于机器负载下的时序 |
| 根因定位：`start()` 会**立即执行一次** `scanOnce()`（补「关闭期间到期的任务」），而该任务在 `start()` 之前就已是到期态 ⇒ `stop()` 之前那次初始扫描已把任务执行掉（实测 `calls=1`）⇒ 断言 `calls===0` 失败 ⇒ 10s 超时 | 属**调度器语义**问题（修它会动到「关闭期间到期的任务要补上」这一既有设计）⇒ **范围外，未改**，已记入检查点 L-18 |

⇒ **结论：阶段 5 的净回归 = 0 条。**

### 9.4 类型检查与构建

| 项 | 结果 |
|---|---|
| `rokit`：9 个改动文件 `node --check` | ✅ 全部通过 |
| `rokit-platform/server`：`tsc --noEmit` | ✅ 通过 |
| `rokit-platform/server`：`tsc` 构建 | ✅ 通过（`dist/` 已更新） |
| MySQL 迁移 | ✅ `drizzle-kit migrate` 已应用，表结构已核对 |

### 9.5 任务 §十 逐项覆盖

| # | 要求 | 覆盖 |
|---|---|---|
| 1 | 正常发布成功产生事件 | ✅ T1 + 验收 §3 + E2E-1 |
| 2 | 发布失败不产生成功事件 | ✅ T2 + W20（计划失败分支写 `failed`/`pending`） |
| 3 | 草稿创建不误计为正式发布成功 | ✅ **W7 / W8 / W9 / W11**（源码守卫，逐条证明无发射器接线） |
| 4 | 同一发布成功回调不会产生重复事件 | ✅ T4 / T4b（确定性派生） + E2E-2 |
| 5 | 网络不可用时事件进入本地队列 | ✅ T9 + 验收 §7 |
| 6 | 应用重启后待上报事件保留 | ✅ T18 + 验收 §13（真实 SQLite） |
| 7 | 网络恢复后自动补传 | ✅ T15 + 验收 §7（真实断端口 → 恢复） |
| 8 | 服务端重复接收同一事件只计数一次 | ✅ 服务端测试「★ 同一事件重复提交只计数一次」 + E2E-2 |
| 9 | 上传超时不会丢失事件 | ✅ T9b |
| 10 | 退出登录后暂停上传 | ✅ T10 + 验收 §8 |
| 11 | 不同账号不能上传或确认其他账号的事件 | ✅ T11 / T11b / T11c + 验收 §9 |
| 12 | Token 失效时不绕过认证 | ✅ T12 + 服务端 401 测试 + 验收 §10 |
| 13 | 统计数据库故障不影响已完成的发布 | ✅ T6 / T6b / T13 + 验收 §11 |
| 14 | 各平台的成功判定符合真实发布结果 | ✅ **W1~W20**（24 项接线守卫，逐个发布根核对） |
| 15 | 阶段 3 / 阶段 4 功能不回归 | ✅ 全量回归**净回归 = 0 条**（67 失败 = 66 基线 + 1 条 `plan-scheduler.test.js` 既有缺陷，见 §9.3）；阶段 3 账号测试 56/56；阶段 4 权限测试全绿 |

---

## 10. 尚未解决的问题及风险

| # | 项 | 性质 | 说明 / 建议 |
|---|---|---|---|
| R-1 | **Electron 真机点检未做** | 验收缺口（环境限制） | 本机 `electron.exe .` 退出码 `-2147483645`（与本次改动无关，已用最小无关主进程复现）。代码 + 自动化验收全部完成，但**未在真实 Electron 运行时**点检：① 真机发布一次 → 服务端 `publish_events` 出现一行；② 断网发布 → 事件留本地、重启后仍在；③ 恢复网络 → 自动补传；④ 退出登录 → 暂停上传但事件不丢。**建议与 A-1~A-6 一起集中做真机测试。** |
| R-2 | 微信公众号正常流程**不产生**发布成功事件 | **设计取舍（已知）** | 公众号主流程在 v1.6 起改为「**草稿即结束**」（因正式发布接口受 IP 白名单阻挡）⇒ 用户在 Rokit 里的常规操作**只创建草稿**，发布由用户在公众号后台手动完成 ⇒ **没有可自动确认的发布成功信号**。<br>⇒ 公众号的统计事件**只在**「Rokit 内触发群发**且**微信确认 `publish_status===0`」时产生（当前渲染层该路径未接线）⇒ **实际公众号统计量会显著偏低**。<br>⇒ 建议：若需要公众号统计，须在公众号后台侧提供发布回执 / 开放平台回调，或改用「草稿创建」作为**另一种**统计口径（**本阶段明确不做**，见 §11 范围外）。**不得**把草稿数冒充发布数。 |
| R-3 | 浏览器类平台的「用户手动点发布」不统计 | 设计取舍（已知） | `status:'manual'` 表示 Rokit 已填好、**用户**在平台页面完成发布 ⇒ 平台侧未向 Rokit 确认 ⇒ 不统计（否则会把人工发布冒充自动发布）。<br>⇒ 浏览器类平台的统计量会**低于**用户实际发布次数。彻底解决需要各平台提供发布回执 API，超出本阶段范围。 |
| R-4 | 部分平台**没有**可用于确认成功的 API | 能力缺口 | V2EX / 掘金 / 即刻 / 知乎 / Facebook / X / 抖音 / B站 / Product Hunt 等在当前实现下走浏览器路径，成功判定依赖页面脚本返回值。这是**现状能力边界**，已按 fail-safe 处理（不猜成功）。 |
| R-5 | `pubs` 表与事件队列表**双写** | 一致性（可接受） | 发布记录（`pubs`，含作品元数据）与统计事件（`publish_event_queue`，不含作品元数据）是**两个独立表**。发布记录写成功但事件写失败（或反之）都可能发生 —— 统计是**旁路**，不影响发布语义。若将来要求严格一致，需要引入事务或补偿对账（**本阶段不做**）。 |
| R-6 | 事件队列**无上限** | 长期运行 | 持续离线时事件会累积。当前每条事件约 200 字节 ⇒ 长期离线（数月）也仅数 MB。可接受；如需上限策略，应在**未来**加「超过 N 天 / N 条则丢弃最旧」并**明确告知用户**（本阶段未实现）。 |
| R-7 | 退避上限 30 分钟 | 设计取舍 | 网络长时间不可用时，每 30 分钟会重试一次（事件保留）。可接受。 |
| R-8 | 服务端事件表**无归档 / 清理策略** | 运维 | `publish_events` 会随发布次数线性增长。当前无统计查询端点（**本阶段不含后台统计图表**）⇒ 短期内无需处理。 |
| R-9 | `tests/plan-scheduler.test.js` S6 **既有缺陷** | 既有遗留（非阶段 5 引入） | 该用例断言「`stop()` 后定时器不再触发任务执行」，但 `start()` 会**立即执行一次** `scanOnce()`（补「关闭期间到期的任务」），在任务已到期时会把任务执行掉 ⇒ 断言失败 + 10s 超时。**已在 `c591941`（阶段 4）复现**，且 `plan-scheduler.js` 逐字节未改 ⇒ **非阶段 5 引入**。修它会改动调度器语义 ⇒ **范围外，未改**，已记入检查点 L-18，建议另立任务。 |

---

## 11. 明确说明：统计故障是否可能影响发布结果

### **结论：不可能。**

### 论证

| 环节 | 隔离机制 | 证据 |
|---|---|---|
| **事件入队** | `queue.safeRecordPublishSuccess()` 包在 try/catch 里，**永不抛异常**；`emitter.emitPublishSuccess()` 同样永不抛异常 | T6 / T6b；验收 §11「队列写入故障时发射器**不抛异常**」 |
| **Renderer 上报** | `reportPublishSuccessEvent()` 全程 try/catch、**不 await**、`.catch(function(){})` 吞掉 | W15（源码守卫） |
| **IPC 通道** | `publish-event:report-success` 全程 try/catch，**永不 reject** | W12（源码守卫） |
| **Main 侧发射点** | 每个发射点都独立 try/catch（`catch (_e) { /* 统计异常绝不影响发布结果 */ }`） | W2~W5（源码守卫） |
| **上传请求** | `sendEvents()` 包在 try/catch；超时 / 网络失败 / 5xx 全部转成「保留事件 + 退避重试」 | T9 / T9b / T13 |
| **存储层故障** | `store.mode='error'` 时 `listPublishEvents()` 返回 `[]` 而非崩溃；`addPublishEvent` 抛错被上层捕获 | 存储层验收 §9 |
| **最坏情况** | 事件**丢失**（统计少一条），而**发布结果毫发无损** | 全链路验收 §11 |

### 明确回答

- 作品**已经发布成功**时，即使事件写入失败、上传失败、或服务端存储失败：
  - 用户看到的仍是「发布成功」；
  - **不会**提示发布失败；
  - **不会**自动重发作品；
  - **不会**回滚任何发布动作。
- 反向也不成立：统计模块的**任何**故障都不会**制造**虚假的发布成功（事件只由真实成功判定点产生）。

★ 已用自动化测试逐条覆盖：T6、T6b、T9、T9b、T13、W12、W15，以及独立验收脚本 §11。

---

## 12. 明确说明：是否存在无法可靠判定成功的发布路径

### **存在，但已按 fail-safe 处理 —— 不猜成功。**

### 逐项列出

| 路径 | 能否可靠判定成功 | 处理 |
|---|---|---|
| `pubExec`（浏览器） | ⚠️ **部分**。平台 submit 脚本返回 `ok` 才算；但脚本本身是启发式（找按钮、点按钮），不是平台 API 回执 | 只有脚本明确返回 `ok` 才统计；`confirm` / `manual` 一律不统计 |
| `pubExecYouTube` | ✅ **能**。YouTube API 返回 `videoId` | 有 `videoId` 才统计 |
| `githubPutVideo` | ✅ **能**。两次 Contents API 写入都返回 `ok` | 两次都成功才统计 |
| `githubPutFile` | ✅ **能**。Contents API 返回 `ok` 且返回真实 `html_url` | `ok` 才统计；`file-exists` / 网络不确定 ⇒ 不统计 |
| `githubPublishPages` | ✅ **能**（文件层面）。`deployStatus` 可能是 `errored`（构建失败） | 计入发布（文件已写入仓库），与既有 `pubs` 口径一致 |
| `wechat:draft-create` | ❌ **不能**（且它不是发布） | **不统计** |
| `wechat:publish` / `publish-video`（提交） | ❌ **不能**（仅「已受理」） | **不统计** |
| `wechat:publish-status`（结果确认） | ✅ **能**。微信 `publish_status === 0` | 确认后才统计 |
| 首秀计划 GitHub | ⚠️ **部分**。`createOnly` 冲突 / 网络不确定 ⇒ 转 `needs_review`（结果不确定） | 转 `needs_review` 的分支**不**统计（`r.ok !== true`） |
| 首秀计划 YouTube | ⚠️ **部分**。`NETWORK` / `API_5XX` / `TOKEN_REFRESH_FAILED` / `UNEXPECTED` ⇒ 结果不确定 | 转 `needs_review` 的分支**不**统计 |
| 首秀计划微信公众号 | ❌ **不能**（只创建草稿） | **不统计** |
| 浏览器类平台的「用户手动点发布」 | ❌ **不能**（平台未向 Rokit 确认） | `status:'manual'` **不统计** |

### 明确回答

- **没有任何路径在「无法可靠判定成功」时被猜测为成功。**
- 所有不确定分支一律选择**不产生事件**（fail-safe：宁可少统计，绝不虚增）。
- 具体缺口已在 §10 R-2 / R-3 / R-4 列出，并给出后续解决方向（需平台侧回执 / 回调，超出本阶段范围）。

---

## 13. 明确不包含（阶段边界）

以下**均未实施**，与任务 §十一一致：

- ❌ 自定义标签统计
- ❌ 作品标题 / 正文 / 素材统计
- ❌ 用户活跃度复杂分析
- ❌ 后台统计图表和排行榜
- ❌ 消息通知中心
- ❌ 用户反馈与管理员回复
- ❌ 系统公告管理
- ❌ 客户端版本管理
- ❌ 真实邮件服务（继续使用**本机模拟邮箱验证码**）
- ❌ 公网服务器部署
- ❌ Linux VPS 迁移
- ❌ 重新设计阶段 4 发布权限系统

★ 发布统计与未来标签统计**保持独立**（独立表、独立模块、独立事件类型白名单）。

---

## 14. 后续建议（需用户授权）

1. **真机点检**（R-1）：与 A-1~A-6 一起集中做，重点验证「发布 → 服务端入库」与「断网 → 补传」两条主链路。
2. **公众号统计口径**（R-2）：需产品决策 —— 是接受「公众号统计量偏低」，还是引入草稿作为独立口径，或等待平台侧回执能力。
3. **浏览器类平台统计口径**（R-3）：同上，需产品决策。
4. **事件表归档策略**（R-8）：待有统计查询端点时一并设计。

---

*报告完 · 阶段 5 已交付，等待 GPT 与用户验收；**不自动进入阶段 6***
