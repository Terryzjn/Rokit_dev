# 隐私政策 / Privacy Policy

最后更新：2026-10-21 · 适用于 Rokit v1.21（桌面端）

---

## 一、数据本地化承诺

Rokit 以**本地运行**为核心的开源桌面应用：

- ❌ **不收集任何遥测 / 崩溃上报 / 使用统计**
- ❌ **不上传你的作品信息、文案、API Key、录屏文件、GitHub Token**
- ✅ 所有创作数据存于你本机的 SQLite 中（路径见下方「数据存储」）
- ✅ 敏感凭据（API Key / GitHub Token / YouTube OAuth 凭据）自 v1.5 起存于**操作系统原生凭据管理器**（Windows Credential Manager via DPAPI / macOS Keychain / Linux libsecret）

你可以随时通过删除 `%APPDATA%/Rokit/` 目录来彻底擦除所有数据。

### 一点四、Rokit 账号（可选）

自 v1.30 起，Rokit 提供**可选的账号体系**，用于身份识别与功能授权：

- ✅ **登录是可选的**：不登录时，本地创作、作品管理、素材管理等全部本地功能照常可用。
- ✅ **Rokit 账号与你已有的发布平台账号完全无关**：抖音 / 小红书 / 公众号 / YouTube / GitHub 等第三方平台的账号密码、AppID / AppSecret、Cookie、Token **仍然只保存在你本机**，**绝不会**发送到 Rokit 账号服务。
- ✅ **不因注册账号而默认开启任何运营统计**：账号认证所必需的数据，与可选的运营统计数据是分开的；本阶段尚未开启任何统计上报。
- ⚠️ **会发送到 Rokit 账号服务的数据仅限于**：注册邮箱、密码哈希、账号状态、设备 ID（应用生成的随机 ID）、会话与功能授权信息。
- ⚠️ **不会发送到 Rokit 账号服务的数据**：作品标题与正文、视频与图片素材、文件路径、本地创作记录、发布记录详情、第三方平台账号与凭据、自定义标签（除非你之后明确同意统计）。
- ✅ **账号令牌只保存在你本机**：Access Token / Refresh Token 经系统级加密（Electron `safeStorage`）后存入本机数据库，**解密只在 Electron 主进程内进行**；渲染进程无法通过任何 IPC 通道读到令牌明文。
- ✅ **设备 ID 是应用生成的随机标识**，**不采集硬件序列号**，也**不构造硬件指纹**。
- ⚠️ **本机阶段使用的是本机模拟邮件通道**：第一阶段尚未接入真实邮件服务，验证码由本机模拟通道返回；正式接入后行为不变。

> ✅ **关于联网发布的权限校验（v1.31 起）**：所有**真正执行联网发布**的路径，在发布前都会由 **Electron 主进程**向 Rokit 账号服务校验「当前账号是否具备该平台的发布权限」：
> - **校验不通过 ⇒ 拒绝发布**，并向用户说明原因（未登录 / 缺少该平台权限 / 账号被禁用 / 会话失效 / 账号服务不可达）。
> - **账号服务无法验证时 ⇒ 拒绝发布**（不会因为「验证不了」而放行）。
> - 校验结果由服务端判定，**前端无法自行决定**是否放行。
> - **本地创作、作品管理、素材管理等本地功能完全不受影响**；账号服务不可达时，本地功能照常可用。
>
> 覆盖的发布路径包括：单平台发布、批量发射、GitHub 文章 / 视频 / Pages 发布、YouTube 上传、微信公众号草稿 / 正式发表 / 群发 / 素材上传、X (Twitter) 媒体上传、浏览器框架发布，以及**定时发布**（每次实际执行前都会重新校验，不会用旧缓存放行）。
>
> ⚠️ **权限判定完全以服务端数据为准**：管理员在后台禁用账号或撤销平台权限后，最迟一个权限缓存周期（默认 60 秒）内生效；定时发布会在每次执行时强制重新校验。

## 一点五、BYOK 原则（Bring Your Own Login）

Rokit 在推广渠道场景采用 **BYOK（Bring Your Own Login，自带登录态）** 原则：

- 13 个内置平台（GitHub / PH / V2EX / 掘金 / X / Facebook / 抖音 / 小红书 / B站 / 即刻 / 知乎 / 公众号 / YouTube）的发布页与自动填表脚本都**写死在程序里**（见 `electron/publishers.js`）。
- Rokit **不要求、不存储**你在这些平台的账号密码。你需要在 Rokit 内嵌的「发布浏览器」（Electron 嵌入的 Chromium 实例，`persist:pub` 分区）里手动登录一次。
- 登录态仅保存在本机：`%APPDATA%/Rokit/Partitions/pub/`，由 Chromium **加密**保存。
- Rokit 主进程**不会**读取 / 转发 / 上传这些 Cookie。
- 自定义渠道的 Webhook URL / API Key 同样仅存本机 SQLite，**仅**用于 Rokit 把文案以 POST JSON 推给你自己的服务（企业微信 / 钉钉 / 飞书机器人 / Discord / 自建 API 等）。

> 这不是妥协，是有意为之：
> 1. 账号不存本机 → 泄露面降低到你电脑磁盘加密 / 本身
> 2. 真实浏览器上下文 → 不容易被平台风控识别为机器人
> 3. 国内平台多数不开放公开发布 API → 浏览器方案是唯一可行路径
>
> 详细答疑见 [docs/channels-faq.md](../docs/channels-faq.md)。

## 二、数据存储

| 数据类型 | 存储位置 | 加密 |
|---|---|---|
| **API Key（BYOK）** | **OS 凭据管理器**（账号名 `llm-api-key`；v0.x 退路为 SQLite 明文） | **Windows DPAPI / macOS Keychain / Linux libsecret** |
| **GitHub Token**（可选） | **OS 凭据管理器**（账号名 `oauth-github`，JSON 记录） | **同上** |
| **YouTube OAuth 凭据**（可选） | **OS 凭据管理器**（账号名 `oauth-youtube`，JSON 记录） | **同上** |
| 公众号 AppID / AppSecret / 封面素材 ID | **本机加密存储**：主存 = `settings_kv` 表 `wechat_credentials`（Electron `safeStorage` 密文）；镜像 = OS 凭据管理器（账号名 `wechat-credentials-blob`，**仅密文**） | **Windows DPAPI / macOS Keychain / Linux libsecret**（`safeStorage`） |
| Rokit 账号令牌（Access / Refresh Token） | **本机加密存储**：`settings_kv` 表 `rokit_account_credentials`（Electron `safeStorage` 密文）；**无**明文副本，**无**凭据管理器镜像 | **Windows DPAPI / macOS Keychain / Linux libsecret**（`safeStorage`） |
| Rokit 设备 ID | 本机 `settings_kv` 表 `rokit_device_id` | 明文（应用生成的随机 ID —— 非凭据、非硬件信息） |
| 作品信息 | `%APPDATA%/Rokit/ai-launch-master.db` 表 `works` | 明文 |
| 发布记录 | 同上，表 `pubs` | 明文 |
| 反馈原始数据 | 同上，表 `feedback` | 明文 |
| 反馈聚类 | 同上，表 `feedback_clusters` | 明文 |
| 推广渠道配置 | 同上，表 `channels` | webhook / api_key 字段明文（仅本机使用） |
| 录制文件 | `%APPDATA%/Rokit/recorder/*.webm`（临时）+ `%APPDATA%/Rokit/video/{mp4,thumbs,trim}/`（转码后） | 明文（仅本地） |
| 自动发布浏览器登录态 | `%APPDATA%/Rokit/Partitions/pub/` | 浏览器标准 Cookies 加密 |
| 应用日志 | `%APPDATA%/Rokit/logs/rokit.log` | 明文 |

> Windows 默认 `%APPDATA%` 为 `C:\Users\<你>\AppData\Roaming\`。
>
> **v1.5 迁移说明**：升级后首次启动会自动把 SQLite 中的明文 API Key 写入凭据管理器，然后清空 SQLite 字段。卸载时建议手动删除 `%APPDATA%/Rokit/` 目录以彻底清除；如要连同凭据一起删，Windows 可在「凭据管理器 → Windows 凭据」中删除以 `Rokit` 开头的条目。详细：[docs/MIGRATION.md](../docs/MIGRATION.md)。
>
> **v1.21 槽位清理说明**：旧版本曾在独立凭据槽位 `github-pat` 与 `youtube-api-key` 中保存 GitHub Token 与 YouTube Data API Key。自 v1.21 起：
> - GitHub Token 统一改由「设置 → GitHub 发布」写入 `oauth-github` 记录；升级后首次启动会把旧的 `github-pat` 内容**自动迁移**到该记录后删除原槽位（若已有 `oauth-github` 记录，则旧槽位视为冗余直接删除）。
> - YouTube 改用 Google 官方 OAuth 授权（`oauth-youtube` 记录），`youtube-api-key` 槽位在首次启动时被直接删除。
> - 播放量统计的 YouTube Data API Key 改为**仅**支持环境变量 `ROKIT_YOUTUBE_API_KEY` 提供。
>
> **v1.29 公众号凭据加密存储说明**：公众号 AppID / AppSecret / 封面素材 ID 改为经 Electron `safeStorage`（Windows DPAPI / macOS Keychain / Linux libsecret）**系统级加密**后存储：
> - 主存 = 数据库 `settings_kv` 表的 `wechat_credentials` 行（内容为 `safeStorage` 密文，**不是明文**）；镜像 = OS 凭据管理器 `wechat-credentials-blob`（**同样只有密文**）。
> - **解密只在 Electron 主进程内进行**。设置页只显示「已配置 / 未配置」，**不回显**真实 AppID / AppSecret；渲染进程无法通过任何 IPC 通道读到明文凭据。
> - 升级后首次启动会自动把旧版凭据管理器槽位（`wechat-app-id` / `wechat-app-secret` / `wechat-thumb-media-id`）中的明文迁移为 `safeStorage` 密文；迁移失败时**保留旧数据**，不丢失凭据。
> - 若当前系统无法提供系统级加密（Windows 正常环境不会发生；Linux 缺 libsecret/kwallet 时可能发生），Rokit **不会退回明文保存**，而是在设置页明确提示「无法安全保存凭据」。
> - 换电脑后请重新录入公众号凭据（本期不支持跨机迁移密钥）。

## 三、网络请求

应用主动发起的网络请求**仅限以下场景**，全部由用户操作触发：

1. **BYOK 模型调用**：用户配置 Base URL 后，每次生成文案时向该 URL 发送 `POST /chat/completions`。请求体仅含作品名 / 介绍 / 用户提示词，**不携带用户身份信息**。
2. **抓取作品信息**：用户输入 GitHub / 普通网址后，向 `api.github.com` 或该网址发送一次 `GET` 请求以读取公开仓库元数据。
3. **反馈采集**：用户点击「采集反馈」时，向 `api.github.com/repos/{owner}/{repo}/issues` 与 `v2ex.com/feed/topic/{id}.xml` 发送公开查询。
4. **GitHub 凭据连通性测试**：用户在设置页点击「测试发布通道」时，向 `api.github.com/user` 发送一次 `GET`（携带 `Authorization` 头，仅用于验证 Token 是否有效）。
5. **GitHub L1 直发**：用户点击「创建 Release」时向 `api.github.com/repos/{owner}/{repo}/releases` 发送 `POST`。请求携带 Token，**仅存本机凭据管理器，不上传到任何其他服务器**。
6. **YouTube 账号授权（v1.21）**：用户在「设置 → YouTube 发布」点击「添加 YouTube 账号」时，打开系统浏览器跳转 Google 官方授权页。授权码回本机后换取向 `oauth2.googleapis.com` 发起的 Token 交换请求。**Rokit 永远接触不到你的 Google 密码**。
7. **YouTube 视频发布**：用户执行 YouTube 发布时，向 `www.googleapis.com/upload/youtube/v3/videos` 上传视频文件。
8. **YouTube 播放量统计**：仅当配置了环境变量 `ROKIT_YOUTUBE_API_KEY` 时，向 `www.googleapis.com/youtube/v3/videos` 发送公开的只读查询。
9. **打开第三方平台**：用户在「发布队列」点击「打开平台」时，调用系统默认浏览器打开对应平台发布页。
10. **Rokit 账号服务（v1.30）**：用户在「设置 → Rokit 账号」执行注册 / 登录 / 退出时，由 **Electron 主进程**向本机 Rokit 账号服务（本机阶段默认 `http://127.0.0.1:3001`）发送认证请求。请求体**仅含**邮箱、密码、邮箱验证码与设备 ID；响应中的账号令牌经系统级加密后**只存本机**。除用户主动触发账号操作、以及应用启动时确认会话是否仍有效之外，**不会**发起任何账号请求。地址可配置，迁移到自有服务器时只需改配置值。
11. **Rokit 账号服务 · 发布权限校验（v1.31）**：每次执行联网发布前，由 **Electron 主进程**向同一账号服务发送 `POST /api/v1/account/check-permission`，请求体**仅含**要校验的平台权限代码（如 `publish.github`），并附带 `Authorization` 头。响应**只含**该权限是否授予，**不含**任何作品内容。校验结果在主进程内短暂缓存（默认 60 秒），缓存由主进程管理、前端无法读写。

应用主进程**不会**主动向任何地址上报任何数据。

## 四、媒体录制权限

应用使用浏览器标准的 `getDisplayMedia` / `getUserMedia` API：

- 录屏：用户每次点击「开始录屏」时，操作系统会弹出授权对话框，**未经授权不会录制任何内容**。
- 麦克风：配音环节需要麦克风权限，仅在用户点击「开始配音」时申请。
- 录制的 WebM 视频**仅存于本机临时文件**（`%APPDATA%/Rokit/recorder/`），**不会上传任何服务器**。
- 转码后的 MP4 / 封面图保存到 `%APPDATA%/Rokit/video/{mp4,thumbs,trim}/`，**仅本机**。
- 停止录制或关闭应用时，相关 stream track 会被 `stop()`，内存被回收。

## 五、第三方字体

界面使用了飞书提供的 Noto Sans SC / Space Grotesk 字体（CDN 加载）。首次访问时会请求字体文件，浏览器会缓存。如你处于离线环境，可手动替换为本地字体。

## 六、未成年人

本应用**不设账号、不验证年龄**。但请注意：

- 使用 BYOK 模型时，调用的是用户自配的第三方服务，相关使用条款由该服务方约束。
- 录屏 / 配音时请遵守当地法律法规，**未经授权请勿录制他人内容**。

## 七、协议变更

本协议如有变更，会在 CHANGELOG 中记录。我们**不会**在未明确告知的情况下变更数据收集范围（目前为零）。

## 八、联系方式

如有隐私相关疑问，请在 GitHub Issues 提交。

## 九、关键凭据说明

为避免误导，补充以下技术细节：

### API Key 流向
1. 用户在设置弹窗「AI 模型」区域填入 Key → 写入 **OS 凭据管理器**（服务名 `Rokit`，账号名 `llm-api-key`）
2. 文案生成时，主进程 `llm.chatComplete()` 调用 `secrets.getApiKey()` 读取
3. 拼成 `Authorization: Bearer sk-...` 发到 BYOK 端点
4. SQLite 中 `settings.api_key` 字段被 `store.clearPlaintextApiKey()` 清空
5. **任何时刻都不会被写到任何其他文件**

### GitHub Token 流向（v1.21 起）
1. 用户在设置弹窗「GitHub 发布」区域填入 Token（需 `repo` 作用域）→ 主进程调用 GitHub `/user` 验证有效性 → 写入 **OS 凭据管理器**（账号名 `oauth-github`，值为含 `access_token` / `account` / `publishRepo` 的 JSON）
2. 发布时，主进程 `oauth.getTokenForInternal('github')` 读取，GitHub Publisher 经 `publisher-extensions.githubCreateRelease()` 使用
3. 拼成 `Authorization: token ghp_...` 发到 `api.github.com`
4. **设置弹窗再次打开时，Token 输入框自动留空**（防止旁路偷看），下方显示「✓ 已连接 @用户名 · 发布仓库：owner/repo」
5. SQLite 中**不存** Token 明文
6. 旧版 `github-pat` 槽位在 v1.21 首次启动时自动迁移/删除（见「数据存储」小节说明）

### YouTube OAuth 凭据流向（v1.21 起）
1. 用户在设置弹窗「YouTube 发布」点击「添加 YouTube 账号」→ 打开系统浏览器跳转 Google 官方授权页
2. 授权码回本机后，主进程用**应用级开发者凭据**（`electron/config/youtube-oauth.local.js`，**不在 UI 中暴露**）换取 Token，写入 **OS 凭据管理器**（账号名 `oauth-youtube`）
3. 发布视频时读取该记录，拼成 `Authorization: Bearer ...` 发到 `www.googleapis.com`
4. **设置弹窗再次打开时只显示「✓ 已连接」与账号名，不显示 Token**
5. Client ID / Client Secret 存在本机配置文件，**Renderer 永远拿不到**

### keytar 不可用时
- 降级为进程内存单例（重启即丢）
- UI 顶部状态点仍显示「● 已配置」，但**重启后需要重新填一次**
- 日志里会有 `keytar 模块加载失败` 警告
- Linux 上需要 `apt install libsecret-1-dev`；macOS 上需允许钥匙串访问对话框

---

**TL;DR**：本应用 = 「你的数据你的电脑」，不联网、不上传、不收集。要彻底删除只需删除 `%APPDATA%/Rokit/` 目录。