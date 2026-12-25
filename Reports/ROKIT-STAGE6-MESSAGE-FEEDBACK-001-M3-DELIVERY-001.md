# 阶段 6 交付报告 · 消息通知中心与用户反馈系统

> **任务**：`ROKIT-STAGE6-MESSAGE-FEEDBACK-001`
> **执行者**：M3「m3-协调员」（M4 继续停用，全程未调用 / 派发 / 恢复）
> **日期**：2026-12-25
> **状态**：✅ 开发完成，已提交，等待 GPT 与用户验收
> **下一阶段**：**未进入**（按任务 §九，阶段 6 完成后立即停止）

---

## 0. 一句话结论

Rokit 桌面端消息通知中心 + Server 消息/反馈 API 与 MySQL 数据模型 + Admin 后台管理页，
形成**真实可用的端到端业务闭环**（无任何硬编码假数据）。

- 端到端闭环验收 **28/28** 通过（真实 HTTP + 真实 MySQL）。
- 新增测试 **99 项**全绿（客户端 50 + 服务端 38 + Admin 11）。
- 全量回归 **66 失败 = 既有基线**，**0 新增**。
- 两个仓库分别提交，**未推送远程**，**无密钥入库**。

---

## 1. 阶段 6 完成情况

| 子项 | 状态 | 说明 |
|---|---|---|
| 桌面端消息入口 | ✅ | 顶栏「设置」旁 🔔 铃铛 + 未读徽章（**不新增第五个一级导航**） |
| 消息中心（三分类） | ✅ | 系统通知 / 我的反馈 / 管理员回复 |
| 系统通知（管理端） | ✅ | 创建草稿 → 编辑 → 发布（全体 / 指定用户）+ 投递统计 |
| 用户反馈系统 | ✅ | 提交 / 列表 / 详情 / 状态 / 管理员回复 / 用户追问（连续沟通） |
| Admin 后台管理 | ✅ | 系统通知管理页 + 用户反馈管理页 |
| 本地缓存与离线浏览 | ✅ | 三张 `cached_*` 表（按 user_id 分区） |
| 轮询与 IPC | ✅ | Main 进程 60s 轮询 + single-flight + IPC 通知 Renderer |
| 退出登录 / 会话失效 | ✅ | 停止同步 + **只清该用户**的缓存 + 通知 Renderer 清零 |
| 权限边界 | ✅ | 4 个新管理员权限代码按基线 §10.4 分配 |

**基线验收 7 项逐条达成**（V1.1 基线 L1186-1194）：

| 验收项 | 达成 |
|---|---|
| 管理员可以发送全体通知 | ✅ 服务端集成 T3 + 闭环验收 §3 |
| 管理员可以定向发送消息 | ✅ 服务端集成 T4 + 闭环验收 §4 |
| 用户可以提交反馈 | ✅ 服务端集成 T17 + 闭环验收 §5 |
| 管理员可以回复 | ✅ 服务端集成 T22 + 闭环验收 §5 |
| Rokit 能收到回复提醒 | ✅ 未读回复计数 + 「管理员回复」分类 |
| 用户可以继续回复 | ✅ 服务端集成 T23 + 闭环验收 §5（3 条连续记录） |
| 离线可以查看已缓存消息 | ✅ 客户端 T11 / T3 + store v14 缓存表 |

---

## 2. 桌面端功能交付

### 2.1 入口

- 顶栏「设置」旁新增 🔔 铃铛（`index.html` 的 `msgBellBtn`）。
- **未读徽章**（`msgBadge`）：无未读时**不显示数字**（`display:none`）；>99 显示 `99+`。
- 点击进入内部路由 `data-route="messages"`（沿用既有 `go()` 机制，**不新增一级导航**）。

### 2.2 消息中心（三个分类）

| 分类 | 内容 | 数据来源 |
|---|---|---|
| 系统通知 | 已发布且已投递给当前用户的通知 | `message:list` |
| 我的反馈 | 自己提交的反馈 | `feedback:list` |
| 管理员回复 | 有未读管理员回复的反馈 | `feedback:list` + `unreadReplyCount` 过滤 |

**列表显示**：标题、摘要、类型、时间、已读/未读状态。
**详情**：完整通知正文 / 反馈沟通记录（用户与管理员气泡区分）。

### 2.3 已读

- 单条已读、全部已读（`message:mark-read` 传 `messageIds: []`）。
- **本地立即生效**（离线也能看到已读）+ 同步到服务端（需联网）。
- 服务端同步失败时**如实回报**（提示「已在本机标记，但同步到服务器失败」）。

### 2.4 反馈

- 提交反馈（类型 / 标题 / 内容）—— **需联网**。
- 查看自己的反馈列表、详情、处理状态。
- **管理员回复**以独立气泡显示。
- **用户追问**形成连续沟通记录。
- ★ 提交 / 追问失败 ⇒ 明确提示失败 + `retryable` 标记，**绝不**显示为已提交；
  失败的提交**不**写入本地缓存（不会出现在「我的反馈」里）。

### 2.5 本地缓存与离线

`store.js` **v14 迁移**新增三张表：

| 表 | 用途 |
|---|---|
| `cached_messages` | 已同步的系统通知 |
| `cached_feedback_tickets` | 已同步的反馈摘要 |
| `cached_feedback_messages` | 已同步的反馈沟通记录 |

★ 三张表**主键都含 `user_id`** ⇒ 按账号分区，换账号绝不串数据。
★ 缓存里**只有**通知文本与**用户自己提交**的反馈内容 —— **不含**作品正文 / 标题 / 素材 / 文件路径 / 第三方凭据。

### 2.6 轮询与 IPC

| 机制 | 实现 |
|---|---|
| 轮询 | Main 进程，默认 **60s**，`messageService.start()` |
| 并发保护 | **single-flight**（同一时刻只允许一次同步在飞） |
| 启动 | `accountSession.restoreSession()` 完成后启动并立即拉一次 |
| 登录 | `accountSession.onStatusChange` → `resume()` → 立即同步 |
| 退出 / 失效 | `pause()` → 停止轮询 + **只清该用户**的缓存 + IPC 通知 Renderer 清零徽章 |
| 通知 Renderer | `message:unread-changed`（未读数变化） |

### 2.7 IPC 通道（9 个，Renderer 无 Token 能力）

```
message:list            message:detail          message:unread-count
message:mark-read       message:sync
feedback:list           feedback:detail         feedback:submit
feedback:reply
```

★ **没有**任何 load 类通道；★ 缓存读写只在 Main 内；★ HTTP 全部由 Main 发起。

---

## 3. Server API 与数据库交付

### 3.1 数据表（迁移 `0004_stage6_messages_feedback.sql`）

| 表 | 关键列 | 索引 |
|---|---|---|
| `system_messages` | `title` `summary` `content` `type` `audience` `status` `target_user_id` `created_by_admin_id` `published_at` | status / type / target / published / created |
| `message_recipients` | `message_id` `user_id` `read_at` `delivered_at` | **UNIQUE(message_id, user_id)** / user / (user, read_at) / message |
| `feedback_tickets` | `ticket_no` `user_id` `category` `title` `content` `status` `last_reply_at` `resolved_at` | **UNIQUE(ticket_no)** / user / status / category / created |
| `feedback_messages` | `ticket_id` `sender_type` `sender_admin_id` `content` `read_at` | ticket / (ticket, created_at) |

> **偏离基线 §11 表清单**：基线列了 `message_reads`，本阶段**未建**该表 ——
> 「已读」用 `message_recipients.read_at` 行内字段表达。一条通知对一个用户只有一行投递记录，
> 另建读记录表会产生「读记录与投递记录不一致」的双写问题。已在 §5 记录。

### 3.2 用户端 API（`requireUser` 守卫）

```
GET  /api/v1/messages              消息列表（分页 + onlyUnread）
GET  /api/v1/messages/unread-count 未读数量
POST /api/v1/messages/read         标记已读（单条 / 全部）
POST /api/v1/feedback              提交反馈
GET  /api/v1/feedback              我的反馈列表
GET  /api/v1/feedback/:id          反馈详情（含沟通记录）
POST /api/v1/feedback/:id/reply    用户追问
```

### 3.3 管理端 API（`createAdminGuard` + 角色权限）

```
POST  /api/v1/admin/messages             创建通知（草稿）
PATCH /api/v1/admin/messages/:id         编辑未发布通知
POST  /api/v1/admin/messages/:id/publish 发布（全体 / 指定用户）
GET   /api/v1/admin/messages             通知列表
GET   /api/v1/admin/messages/:id         通知详情 + 投递统计
GET   /api/v1/admin/feedback             反馈列表（编号/用户/类型/状态）
GET   /api/v1/admin/feedback/:id         反馈详情
PATCH /api/v1/admin/feedback/:id         修改状态
POST  /api/v1/admin/feedback/:id/reply   管理员回复
```

### 3.4 幂等与一致性

| 场景 | 机制 |
|---|---|
| 通知重复发布 | `status='published'` 时直接返回现有投递统计（`alreadyPublished: true`），**不重复物化** |
| 投递重复 | `UNIQUE(message_id, user_id)` + `ON DUPLICATE KEY UPDATE` |
| 反馈编号 | `UNIQUE(ticket_no)` + 分配时查重（并发下重试 5 次 + 时间戳兜底） |
| 批量投递 | 分批 500 条插入（避免单条 SQL 超过 `max_allowed_packet`） |

### 3.5 审计

`message.create` / `message.update` / `message.publish` / `feedback.status` / `feedback.reply`
五个动作码写入 `admin_audit_logs`。

---

## 4. Admin 后台交付

| 文件 | 内容 |
|---|---|
| `admin/src/views/MessagesView.vue` | 通知列表（状态/类型过滤）+ 创建草稿 + 编辑草稿 + 发布（全体/定向）+ 详情与投递统计 |
| `admin/src/views/FeedbackView.vue` | 反馈列表（编号/用户/类型/状态查询）+ 详情与沟通记录 + 改状态 + 管理员回复 |
| `admin/src/api/client.ts` | 9 个接口封装 + 全部类型 |
| `admin/src/router/index.ts` | `/messages` 与 `/feedback` 路由 |
| `admin/src/layouts/AdminLayout.vue` | 两个导航项（沿用现有菜单样式，**无关 UI 未重构**） |

★ 页面按钮按 `auth.hasPermission` 显示，但**真正的权限判定在服务端**
（基线 §六：前端隐藏按钮不算权限控制）。

---

## 5. 安全与权限检查结果

### 5.1 用户数据隔离

| 检查 | 结果 | 证据 |
|---|---|---|
| 用户 A 看不到 B 的定向通知 | ✅ | 服务端 T4 + 闭环验收 §4 |
| 用户 B 读 A 的反馈 | ✅ 404 | 服务端 T19 + 闭环验收 §6 |
| 用户 B 追问 A 的反馈 | ✅ 404 | 服务端 T20 + 闭环验收 §6 |
| 用户列表只含自己的反馈 | ✅ | 服务端 T18 + 闭环验收 §7 |
| 用户不能标记他人消息已读 | ✅ `updated=0` | 服务端 T14 + 客户端 T11 |

### 5.2 管理员角色权限

| 权限 | super | operations | support |
|---|---|---|---|
| `admin.messages.read` | ✅ | ✅ | ❌ |
| `admin.messages.write` | ✅ | ✅ | ❌ |
| `admin.feedback.read` | ✅ | ✅ | ✅ |
| `admin.feedback.write` | ✅ | ❌ | ✅ |
| `admin.users.write` | ✅ | ✅ | ❌ |
| `admin.permissions.write` | ✅ | ✅ | ❌ |

★ **客服没有**发公告权限（不能发全体通知）—— 服务端 T29/T30/T31。
★ **运营没有**回复反馈权限（工单处理归客服）—— 服务端 T33。
★ **客服没有**账号权限管理能力（`users.write` / `permissions.write`）—— 服务端 T35/T36。
★ **普通用户访问任何 `/admin/*`** ⇒ 401 —— 服务端 T37。

### 5.3 输入校验与越权

- 全部输入经 Zod 白名单校验（类型、长度、数量上限、ID 正整数）。
- 未知字段被 Zod **默认 strip**（客户端提交 `userId` 会被丢弃）。
- 无效 Token ⇒ 401；会话失效 ⇒ 401；未知平台/事件类型 ⇒ 400。

### 5.4 隐私边界

| 检查项 | 结果 |
|---|---|
| 上报 / 存储含作品正文 / 标题 / 素材 / 路径 / 第三方凭据 | ❌ **完全没有** |
| 消息表含作品内容列 | ❌ 没有（只有管理员撰写的通知文本） |
| 反馈表含作品内容列 | ❌ 没有（只有用户**主动提交**的反馈文本） |
| 本地缓存表含作品内容列 | ❌ 没有 |
| 客户端读取凭据的通道 | ❌ 没有 |
| 设备硬件指纹采集 | ❌ 未新增 |

---

## 6. 测试结果及历史失败对比

### 6.1 新增测试（99 项，全绿）

| 套件 | 项数 | 结果 |
|---|---|---|
| `server/tests/message-feedback.integration.test.ts`（真实 HTTP + 真实 MySQL） | 38 | ✅ 全绿 |
| `tests/message-feedback.test.js`（客户端单元 + IPC） | 27 | ✅ 全绿 |
| `tests/message-center-ui.test.js`（DOM 级界面 + 接线守卫） | 23 | ✅ 全绿 |
| `admin/src/views/messages-feedback.test.ts`（真实 Element Plus 组件） | 11 | ✅ 全绿 |
| **合计** | **99** | ✅ |

### 6.2 端到端业务闭环验收（独立脚本，28/28）

`.bs3-tmp/m3-verify-stage6-e2e.cjs` —— **真实 HTTP + 真实 MySQL**，不走任何 mock：

```
✅ 管理员创建通知（草稿）→ ✅ 发布 → ✅ 投递数 > 0
✅ 用户 A 收到通知 → ✅ 未读数 +1 → ✅ 标记已读 → ✅ 未读数回落
✅ 定向通知：A 收到 / ★ B 没有收到
✅ 用户提交反馈 → ✅ 唯一编号 → ✅ 管理员看到
✅ 管理员回复 → ✅ 用户看到回复 → ✅ 用户追问 → ✅ 连续 3 条记录（顺序 user,admin,user）
✅ 管理员修改状态为已解决
✅ ★ B 读 A 的反馈被拒（404）→ ✅ ★ B 追问被拒（404）→ ✅ ★ 普通用户访问管理端被拒（401）
✅ 用户侧闭环（提交 → 查询 → 隔离）
```

### 6.3 全量回归对比

| 仓库 | 阶段 5 基线 | 阶段 6 结果 | 结论 |
|---|---|---|---|
| `rokit`（Electron） | 66 失败 / 11 文件 | **66 失败 / 11 文件** | ✅ **逐文件完全一致，0 新增** |
| `rokit-platform/server` | 109 通过 | **147 通过**（109 + 38） | ✅ 0 失败 |
| `rokit-platform/admin` | 0 测试（`--passWithNoTests`） | **11 通过** | ✅ |

★ 66 条失败的分布（与检查点 §L-5 / 阶段 5 报告 §9.3 一致）：
`store` 23 ｜ `xiaohongshu-publisher` 18 ｜ `oauth-browser-launch` 7 ｜ `store-patch` 7
｜ `producthunt-publisher` 3 ｜ `work-detail-new-work-reset` 3 ｜ `plan-scheduler-lifecycle` 1
｜ `plan-simulation-safety` 1 ｜ `voice-engine-pages` 1 ｜ `works-multi-storage` 1
｜ `youtube-final-video-publish` 1
（`store` / `store-patch` 的 30 条是既有 `better-sqlite3` ABI 环境问题，按项目纪律不重建原生模块；
其余 36 条为既有 publisher / oauth / scheduler 失败。）

★ 另有 `tests/plan-scheduler.test.js` S6 是**已记录的既有缺陷**（检查点 L-18）——
在 `c591941`（阶段 4）上同样复现，`plan-scheduler.js` 逐字节未改 ⇒ **非阶段 6 引入**。

### 6.4 类型检查与构建

| 项 | 结果 |
|---|---|
| `rokit`：8 个改动文件 `node --check` | ✅ 通过 |
| `rokit-platform/server`：`tsc --noEmit` / `tsc` 构建 | ✅ 通过 |
| `rokit-platform/admin`：`vue-tsc --noEmit && vite build` | ✅ 通过 |
| MySQL 迁移 `drizzle-kit migrate` | ✅ 已应用（表结构已核对） |
| `npm run db:seed` | ✅ 已执行（新增 4 个管理员权限 + 角色关联） |

---

## 7. 两个仓库的 Git 提交编号

### `rokit`（`C:\workspace\rokit`）

| 提交 | 内容 |
|---|---|
| **`e2aad98`** | `feat(messages): 桌面端消息通知中心与用户反馈（阶段 6）` —— 16 文件 / +2885 / −25 |

新增：`electron/message-service.js`、`electron/message-ipc.js`、`renderer-utils/message-center.js`、
`tests/message-feedback.test.js`、`tests/message-center-ui.test.js`
修改：`electron/main.js`、`electron/preload.js`、`electron/store.js`（v14 迁移）、
`index.html`（铃铛 + 区块 + CSS + 脚本）、8 个测试文件的版本断言

### `rokit-platform`（`C:\workspace\rokit-platform`）

| 提交 | 内容 |
|---|---|
| **`7a6e559`** | `feat(messages): 消息通知与用户反馈服务端（阶段 6）` —— 10 文件 |
| **`24642f7`** | `feat(admin): 消息通知与用户反馈管理页面（阶段 6）` —— 9 文件 |

新增：`server/src/modules/messages/{service,routes,admin-routes}.ts`、
`server/tests/message-feedback.integration.test.ts`、
`admin/src/views/{MessagesView,FeedbackView}.vue`、
`admin/src/views/messages-feedback.test.ts`、`admin/vitest.config.ts`
修改：`server/src/db/schema.ts`、`server/src/modules/auth/admin-permissions.ts`、
`server/src/app.ts`、`server/src/lib/schemas.ts`、`admin/src/api/client.ts`、
`admin/src/router/index.ts`、`admin/src/layouts/AdminLayout.vue`、`admin/package.json`

### 合规

- ✅ 分别检查两个仓库状态、分别提交。
- ✅ **未推送远程**（`rokit-platform` 本身无远程配置）。
- ✅ 提交内容经扫描：**无任何真实凭据**（DB 口令 / JWT 密钥 / pepper / 验证码通道）。
- ✅ **未混入**原有未提交工作（两个仓库在阶段 6 开始前工作区均干净）。

---

## 8. 未完成项目及原因

| # | 项 | 原因 |
|---|---|---|
| 1 | **Electron 真机点检** | 本机 `electron.exe .` 退出码 `-2147483645`（与本次改动无关，已用最小无关主进程复现，见检查点 P-12）。代码 + 自动化验收全部完成，但**未在真实 Electron 运行时**点检消息中心界面。 |
| 2 | **`message_reads` 表未建** | **有意的设计偏离**：已读用 `message_recipients.read_at` 行内字段表达，避免「读记录与投递记录不一致」的双写问题。已在 §3.1 与检查点 D-29 记录理由。 |
| 3 | **通知正文在列表中不返回** | 列表接口只返回 `title` / `summary`（详情才返回 `content`）—— 减少传输量；Admin 端编辑草稿时单独拉详情。 |
| 4 | **未提供用户端「删除 / 清空通知」** | 基线未要求；且「未读计数」语义下删除会引入计数一致性问题。 |
| 5 | **Admin 通知未做草稿箱独立页面** | 草稿与已发布在**同一个列表**里用状态过滤区分（基线只要求「编辑尚未发送的通知」，未要求独立页面）。 |
| 6 | **阶段 7 的统计图表、公告版本管理** | **明确不在本阶段**（任务 §六）。 |
| 7 | **真实邮件服务 / WebSocket / 复杂工单 / 附件存储** | **明确不在本阶段**（任务 §六）。 |

---

## 9. 需要用户实机测试的项目

建议与 A-1~A-6 一起集中做真机测试。阶段 6 重点验证：

1. **铃铛与徽章**：登录后点铃铛 ⇒ 进入消息中心；无未读时**不显示数字**；有未读时显示数字。
2. **三个分类**：系统通知能看到管理员发的通知；我的反馈能看到自己提交的反馈；管理员回复能单独筛出来。
3. **已读**：单条已读 / 全部已读 ⇒ 徽章数字立即变化。
4. **反馈闭环**：提交反馈 ⇒ 得到编号 ⇒ 后台回复 ⇒ 桌面端看到回复气泡 ⇒ 追问 ⇒ 后台再看到。
5. **离线**：断网后进入消息中心 ⇒ **仍能看到已缓存的消息**（提示同步失败）。
6. **退出登录**：退出后 ⇒ 徽章清零、消息中心清空；**重新登录另一账号不会看到上一个账号的缓存**。
7. **后台**：运营账号能发通知但不能回复反馈；客服账号能回复反馈但不能发通知。

---

## 10. 阶段 6 是否达到代码验收标准

### **结论：达到。**

| 判据 | 结论 |
|---|---|
| 端到端真实业务闭环（无假数据） | ✅ 28/28 真实 HTTP + 真实 MySQL 验收通过 |
| 桌面端功能完整 | ✅ 入口 / 徽章 / 三分类 / 列表 / 详情 / 已读 / 反馈 / 追问 / 缓存 / 轮询 / IPC / 退出处理 |
| Server API 与数据模型 | ✅ 9 用户端 + 9 管理端接口；4 张表 + 迁移 + 索引 |
| Admin 后台 | ✅ 两个管理页 + 路由 + 导航 + API 封装 |
| 安全与权限 | ✅ 用户隔离 5 项、角色权限 8 项、越权 6 项全部验证通过 |
| 隐私边界 | ✅ 表结构与请求体均不含作品内容 / 凭据；无新增设备指纹采集 |
| 测试 | ✅ 新增 99 项全绿；全量回归 0 新增 |
| 类型检查 / 构建 | ✅ 服务端 tsc、Admin vue-tsc + vite build 全通过 |
| Git 交付 | ✅ 两仓库分别提交、未推送、无密钥 |
| 范围红线 | ✅ 阶段 7 图表 / 公网部署 / 真实邮件 / WebSocket / 复杂工单 / 作品云存储 / 账号重构 / 无关 UI 重构**均未混入** |

**唯一未达成的是「实机点检」** —— 属**环境限制**（本机 Electron 无法启动，已在检查点 P-12 记录并用最小无关主进程复现），
非代码缺陷。所有可在自动化层面验证的环节均已验证。

---

## 11. 附：阶段 6 实施中的两个真实缺陷（已修复）

1. **服务端 `countAffected` 误判**：Drizzle 的 mysql2 驱动 `update().set().where()` 返回的是**元组**
   `[ResultSetHeader, fields]`，直接在元组上读 `affectedRows` 得到 `undefined` ⇒
   「标记已读」永远返回 `updated: 0`。已改为逐层解包。
2. **客户端缓存字段命名不一致**：IPC 传 `sender_type`（snake）而 store 期望 `senderType`（camel）
   ⇒ 管理员回复的 `senderType` 丢失。已统一为 camelCase 入参、snake_case 落库。

两者均由自动化测试捕获并修复。

---

*报告完 · 阶段 6 已交付，等待 GPT 与用户验收；**不自动进入阶段 7***
