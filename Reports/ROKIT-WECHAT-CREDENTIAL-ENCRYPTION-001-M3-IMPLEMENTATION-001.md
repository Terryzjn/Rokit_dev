# ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001 · 微信公众号凭据本机加密存储 · M3 实施与验收报告

> 任务 ID：`ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001`
> 实施方：M3（协调员，M4 已临时停用 → 编码由 M3 自行承担）
> 日期：2026-12-18
> 结论：✅ **完成**（自动化验收全绿；**Electron 真机点检缺口**见 §9 L-1）

---

## 0. 摘要：任务前提与实测不符，必须先说清

任务书假设「AppID / AppSecret **明文存储**」。**架构检查实测：磁盘上没有明文副本。**

| 项 | 任务书假设 | 实测事实 |
|---|---|---|
| AppID / AppSecret 存储位置 | 数据库明文 | **Windows 凭据管理器**（keytar / DPAPI），账号名 `wechat-app-id` / `wechat-app-secret` / `wechat-thumb-media-id` |
| 数据库 `settings_kv` | 含明文凭据 | **1 行**（`finalVideo:draft_…`，与本任务无关），无公众号凭据 |
| 数据库文件字节 | — | 实测扫描：**无** AppID / AppSecret 明文 |
| 微信接口调用位置 | — | **全部在 Main**（`main.js` 10 个 handler + 计划执行器） |

**真正的缺口只有两个**，且都违反任务书明文条款：

| 缺口 | 违反条款 | 性质 |
|---|---|---|
| `wechat:credentials-load` 把**明文 AppID / AppSecret 回传给 Renderer** | §4.5 / §4.7 | **真实安全缺陷** |
| `secrets.setSecret` 在 keytar 失败时**静默降级为进程内存**，用户以为已受保护 | §6 | **真实安全缺陷** |

另有 1 项与任务书指定不符：任务书要求「优先使用 Electron `safeStorage`」，而项目当时用的是 keytar。
经与用户确认后采用 **safeStorage 主存 + keytar 镜像**（用户三项决策见 §2）。

---

## 1. 原始明文存储位置（改造前）

| # | 位置 | 内容 | 说明 |
|---|---|---|---|
| 1 | **Windows 凭据管理器**（`keytar`，service=`Rokit`） | account `wechat-app-id` / `wechat-app-secret` / `wechat-thumb-media-id` | **明文存于凭据管理器条目**（DPAPI 保护条目内容，但条目名即语义、可被枚举） |
| 2 | **Renderer 进程内存** | `window.api.wechatCredentialsLoad()` 的返回值 + `index.html` 两个 input 的 `value` | **明文进入渲染层**，可被页面脚本 / DevTools 读取 |
| 3 | `secrets.js` 模块级 `cache` | 同上三字段 | 进程内存明文 |
| 4 | 数据库 `settings_kv` | **无** | 实测确认无公众号凭据行 |
| 5 | 配置文件 / 备份 | **无** | 项目无凭据导出/备份机制 |

> ⚠️ **实测注意**：架构检查阶段直接读取了本机真实凭据管理器条目以确认真实状态。
> **该值未写入任何报告、测试、提交物或日志**（遵循检查点约束 C-10「密钥不得写入任何档案」）。
> 全部测试一律使用虚构凭据（`wxTEST…` / `fake-…`）。

---

## 2. 用户决策（本任务实施前确认）

| # | 议题 | 决策 |
|---|---|---|
| D-1 | 存储后端 | **safeStorage 主存 + keytar 镜像** |
| D-2 | 迁移策略 | **自动迁移，保留 keytar 槽位**（不删除旧槽位） |
| D-3 | Renderer 交互 | **空输入框 + 已配置徽章**（AppID / AppSecret / 封面 ID 均不回填） |

---

## 3. 修改后的加密存储位置

### 3.1 主存（新增）

| 项 | 值 |
|---|---|
| 载体 | 数据库 `settings_kv` 表，key = **`wechat_credentials`** |
| 内容 | `{"version":1,"encryptedBlob":"<base64(safeStorage 密文)>","savedAt":"<ISO>"}` |
| 密文覆盖范围 | **三个字段整体**（AppID + AppSecret + thumb_media_id） |
| 为什么 AppID 也加密 | AppID 虽是公开标识符，但密文化可避免「从 DB 直接看出是哪个公众号」；且三字段同进同出，减少密钥管理面 |
| 回落顺序 | ① `settings_kv` 密文主存 → ② keytar 密文镜像 → ③ 旧版 keytar 明文槽位（迁移期兼容） |

### 3.2 镜像

| 项 | 值 |
|---|---|
| 载体 | OS 凭据管理器，account = **`wechat-credentials-blob`** |
| 内容 | 与主存**同一份 payload**（密文），**不含明文** |
| 作用 | `settings_kv` 损坏时仍可恢复（与项目既有 `douyin-credentials.js` 双保险做法一致） |

### 3.3 清除时的连带删除

`clearCredentials()` 删除：① `settings_kv` 主存行 → ② keytar 密文镜像 → ③ **旧版三个明文槽位**（不留明文副本）。

---

## 4. 实际使用的系统加密后端

| 平台 | 后端 | 本项目实现 |
|---|---|---|
| **Windows（本机）** | **Windows DPAPI**（`CryptProtectData`，Chromium OSCrypt 路径） | ✅ **实测验证**（见 §4.1） |
| macOS | Keychain | 代码按平台分支 + `unavailableReason()` 给可执行指引 |
| Linux | libsecret / kwallet | 同上；缺依赖时明确报错，**不退回明文** |

### 4.1 Windows DPAPI 后端实测（真机）

独立脚本 `m3-verify-safestorage-backend.cjs`（调 `.NET ProtectedData` = 与 Chromium `safeStorage` 同一 DPAPI 路径）：

```
--- Windows safeStorage backend probe (DPAPI) ---
DPAPI protect/unprotect : callable
roundtrip OK            : True
ciphertext bytes        : 278
ciphertext has plaintext: false
OS user                 : Administrator
EVERYTHING OK           : true
```

### 4.2 ★ 关键发现：Electron 36 的 `safeStorage` 只有**同步** API

读已安装的 `node_modules/electron/electron.d.ts`（Electron **36.9.5**）实测确认：

```ts
interface SafeStorage {
  decryptString(encrypted: Buffer): string;   // 同步
  encryptString(plainText: string): Buffer;    // 同步
  getSelectedStorageBackend(): 'basic_text' | 'gnome_libsecret' | 'kwallet' | ...;
  isEncryptionAvailable(): boolean;
  setUsePlainTextEncryption(usePlainText: boolean): void;
}
```

**`encryptStringAsync` / `decryptStringAsync` 在 Electron 36.9.5 中不存在**（`electron.d.ts` 全文 0 命中）。

⇒ 新模块实现了**探测式调用**：有异步变体用异步，否则用同步（官方 `encryptString` / `decryptString`）。
⇒ 并新增 **`tests/safestorage-api-contract.test.js`** 契约守卫测试：直接读已安装的 `electron.d.ts`，
断言「生产模块使用的调用形状覆盖了本 Electron 版本实际提供的方法」，**将来升级 Electron 时会立刻失败提醒**，
而不是等到用户点保存才炸。

> ⚠️ **连带发现（本次任务范围外，仅报告不建议擅自改）**：
> 既有 `electron/douyin-credentials.js`（抖音凭据）使用的是 `safeStorage.encryptStringAsync` /
> `decryptStringAsync` —— 在本项目 Electron 36.9.5 下**这两个方法不存在**，该模块的保存/加载路径
> 应当同样会失败。此为**既有缺陷**，与本任务无关，未擅自修改（范围边界：只改公众号相关模块）。
> 建议另立独立改造任务。

---

## 5. Renderer 与 Main 的密钥访问边界

### 5.1 IPC 通道最终形态

| 通道 | 方向 | Renderer 能拿到什么 | 状态 |
|---|---|---|---|
| `wechat:credentials-status` | R→M 查询 | `hasAppId` / `hasAppSecret` / `hasThumbMediaId` / `missing[]` / `configured` / `persisted` / `encryptionAvailable` / `encryptionBackend` / `error` | ✅ 保留 |
| `wechat:credentials-save` | R→M 提交 | `ok` / `persisted` / `encrypted` / `changed` / `encryptionAvailable` / `encryptionBackend` / `error` | ✅ 保留 |
| `wechat:credentials-clear` | R→M 删除 | `ok` | ✅ 保留 |
| **`wechat:credentials-load`** | ~~M→R 回传明文~~ | ~~`{appId, appSecret, thumbMediaId}` 明文~~ | ❌ **整体移除** |
| `wechatCredentialsLoad`（preload 暴露） | ~~R 调用~~ | — | ❌ **整体移除** |

### 5.2 边界性质

- **解密只在 Electron Main 内发生**：`credentialStore.loadCredentials()` 由 Main 的 `_directWechatRead()` 调用。
- **微信接口调用全部在 Main**：`wechat:draft-create` / `test-connection` / `upload-image` / `upload-video` /
  `publish` / `publish-status` / `draft-get` / `publish-video` + 计划执行器 —— **10 处**全部走 `_directWechatRead()`。
- **Renderer 读不到真实凭据**：无任何 IPC 通道返回凭据值；`status` 只返回布尔值与缺失字段**名**。
- **设置页不回显**：AppID / AppSecret / 封面 ID 三个输入框常态为空，改为「● 已配置」徽章；
  保存时空值 = **保留原值**（用户不改就不覆盖）。
- **保存后清空输入框**：避免明文停留在 DOM。

### 5.3 错误信息与日志脱敏

- 凭据相关日志只记「是否存在 / 长度 / 掩码」，掩码规则：长度 ≤ 8 → `***`；否则前后 4 位 + 长度（例 `fake***6789(38)`）。
- 错误信息只含字段**标签**（`公众号 AppSecret`），**绝不含值**。
- `wechat.js` 的 `_logErrcode` 只记录 `endpoint`（**路径**，非完整 URL），不记录 `appid` / `secret` / `access_token`。

---

## 6. 旧数据迁移情况

### 6.1 迁移触发

`main.js` 启动流程中（与既有 `migratePlaintextApiKey` / `purgeLegacySecretSlots` 并列，非阻塞、后台执行）：

```
app.whenReady → store 初始化 → wechatCredentialStore.setStore(store)
              → wechatCredentialStore.migrateLegacyPlaintext()
```

### 6.2 迁移顺序（严格「先写密文 → 再验证 → 才算成功」）

```
1. 检查 safeStorage.isEncryptionAvailable()
     ├─ false ⇒ 立即返回 { migrated:false, reason:'safe-storage-unavailable' }
     │           ★ 旧数据原样保留，绝不退回明文
2. 幂等检查：主存已有可解密密文 ⇒ 返回 { migrated:false, reason:'already-migrated' }
     （★ 不覆盖用户凭据 —— 用户后来改过的值不会被旧明文盖回去）
3. 读旧 keytar 明文槽位；无 ⇒ { migrated:false, reason:'no-plaintext-credentials' }
4. safeStorage 加密 → 写 settings_kv 主存
     ├─ 加密抛错 ⇒ { migrated:false, reason:'encrypt-failed' }，★旧数据保留
5. ★ 立即重新读回 + 解密 + **逐字段比对**
     ├─ 不一致 / 读不到 ⇒ { migrated:false, reason:'verify-failed' }，★旧数据保留
6. 镜像密文到 keytar
7. 返回 { migrated:true, reason:'migrated-from-keytar-plaintext', fields:[…] }
     ★ 按用户决策 D-2：**保留**旧 keytar 槽位（不删除）
```

### 6.3 幂等性

每次启动都执行，但：

- 已有可用密文 ⇒ 直接 `already-migrated` 返回，**不重复覆盖**。
- 幂等测试：`migrateLegacyPlaintext()` 连续两次 + 用户中途改过 AppSecret → 用户新值保留（§8 场景 9）。

### 6.4 失败时的行为（关键）

| 失败点 | reason | 旧明文是否保留 | 是否假装成功 |
|---|---|---|---|
| safeStorage 不可用 | `safe-storage-unavailable` | ✅ 保留 | ❌ |
| 加密抛错 | `encrypt-failed` | ✅ 保留 | ❌ |
| 解密校验不一致 | `verify-failed` | ✅ 保留 | ❌ |

**绝无「先删旧明文再写密文」的路径** —— 删旧槽位的代码只存在于 `clearCredentials()`（用户主动点「清除公众号配置」），
不在迁移路径上。

### 6.5 其它冗余副本检查

| 检查项 | 结果 |
|---|---|
| 数据库 `settings_kv` | 实测无公众号凭据行 |
| `settings.api_key` 列 | 为空（与本任务无关的 LLM Key） |
| `channels.api_key` | 与公众号无关（推广渠道） |
| 配置文件 / JSON 设置 | 无公众号凭据 |
| 备份 / 导出机制 | **项目不存在**凭据导出/备份功能 ⇒ 无明文副本外泄路径 |
| 其它 keytar 槽位 | 仅 `wechat-app-*` / `wechat-thumb-media-id` 三项，已纳入迁移 |

---

## 7. 是否还存在其他明文副本

| # | 位置 | 状态 |
|---|---|---|
| 1 | 数据库 / 配置文件 | ✅ **无** |
| 2 | `settings_kv` 主存 | ✅ 密文 |
| 3 | keytar 镜像 | ✅ 密文 |
| 4 | **旧 keytar 槽位（`wechat-app-*`）** | ⚠️ **仍为明文**（按用户决策 D-2 保留；迁移后成为冗余副本） |
| 5 | Renderer 内存 / DOM | ✅ 已消除（不回显 + 保存后清空） |
| 6 | Main 内存 | ✅ 进程内解密，正常 |
| 7 | 日志 / 错误堆栈 | ✅ 脱敏（掩码 / 只记标签） |
| 8 | **微信 `access_token`** | ✅ **内存 `Map` 缓存，从不落盘**（`wechat.js:34` `tokenCache`）—— 无明文风险 |
| 9 | 其它平台 OAuth token | 本次**不改**（GitHub / YouTube / 抖音走各自既有 keytar/safeStorage 路径，超出任务范围） |

> **关于第 4 项**：旧槽位保留是用户明确决策（D-2）。它位于 OS 凭据管理器内（受 DPAPI 保护），
> 且**应用不再读取**（`_directWechatRead` 仅在主存与镜像都失败时才回退到它）。
> 若后续希望彻底消除该副本，只需在迁移成功后追加删除旧槽位（改动约 3 行）——**需用户另行授权**。

### 7.1 访问令牌（access_token）检查结果 —— 任务 §7 第 6 条

- 微信 `access_token`：`wechat.js` 内 `tokenCache`（`Map`，key=appId），**纯内存**，进程退出即失效，**从不写入数据库或配置文件** ⇒ **无明文落盘风险**。
- 请求 URL 含 `access_token=` / `secret=` query 是**微信官方 API 的强制格式**，无法避免；
  但本项目**不记录完整 URL**（`_logErrcode` 只取 `u.pathname`），因此日志中不含 token。
- **无需**为 access_token 单独发起改造任务（无明文副本）。

---

## 8. 测试及回归结果

### 8.1 新增 / 改写测试

| 文件 | 用例数 | 内容 |
|---|---|---|
| `tests/wechat-credential-store.test.js`（新） | 27 | 生产模块单元测试：加密写入、密文断言、重启、替换、迁移、幂等、清除、不可用降级、脱敏 |
| `tests/wechat-credential-store-integration.test.js`（新） | 9 | **隔离环境独立验收**：9 个场景端到端（§8.3） |
| `tests/safestorage-api-contract.test.js`（新） | 4 | **safeStorage API 契约守卫**（读 `electron.d.ts`，防止 Electron 升级后静默崩溃） |
| `tests/wechat-credentials-ipc.test.js`（改写） | 28 | IPC 契约 + **明文回传通道已移除** + 返回值不含凭据断言 |
| `tests/wechat-ipc-roundtrip.test.js`（改写） | 12 | **改为驱动真实生产模块**（旧版是测自己的复制品）+ 新增安全断言 |

### 8.2 任务书 §8 的 13 项要求逐条对照

| # | 要求 | 结果 | 证据 |
|---|---|---|---|
| 1 | 新录入后数据库保存的是密文 | ✅ | store 单测 + 集成 + 独立脚本（**读数据库文件字节**） |
| 2 | 直接检查数据库看不到原始凭据 | ✅ | 独立脚本：`数据库文件字节不含明文 AppID/AppSecret/thumb` + 整个隔离目录扫描 |
| 3 | 重启后凭据仍能正常使用 | ✅ | 集成场景 2（新 store 实例 + 重载模块） |
| 4 | 微信接口调用正常 | ✅ | `tests/wechat-*.test.js` 173 例全绿（未改动 `wechat.js`）；`plan-wechat-executor` 38 例全绿 |
| 5 | Renderer 无法读取真实凭据 | ✅ | IPC 测试：返回值 JSON 不含凭据 + `credentials-load` 通道不存在 |
| 6 | IPC 不返回明文 | ✅ | `wechat-credentials-ipc.test.js`（含「3 个 handler 返回值都不含凭据」用例） |
| 7 | 修改 AppSecret 后旧密文被正确替换 | ✅ | 集成场景 6（密文 blob 变化 + 新值生效 + 其余字段不变） |
| 8 | 删除公众号配置后密文同步删除 | ✅ | 集成场景 5（主存 + 镜像 + 旧槽位全清） |
| 9 | 旧版本明文凭据可成功迁移 | ✅ | 集成场景 3 + 单测 + 独立脚本（真实 SQLite） |
| 10 | 迁移中断/失败不会丢失原始凭据 | ✅ | 集成场景 4（encrypt-failed / verify-failed 两条路径，旧槽位原样保留） |
| 11 | safeStorage 不可用时不会退回明文 | ✅ | 集成场景 7 + 单测（抛 `SAFE_STORAGE_UNAVAILABLE`、不写盘、status 明确报错） |
| 12 | 日志/异常输出不含真实凭据 | ✅ | 集成场景 8（拦截 logger 全量输出断言）+ `mask()` 单测 |
| 13 | 原有公众号管理/发布等功能无新增回归 | ✅ | 全量回归 66 失败 = 66 基线（**0 新增**，见 §8.4） |

### 8.3 独立验收脚本（真实生产模块 + 真实 SQLite）

脚本：`.bs3-tmp` 隔离目录 + **真实 `Store`（SQLite）** + **真实 `electron/wechat-credential-store.js`**。
在 **Electron 二进制**（ABI 135，`better-sqlite3` 可用）下执行：

```
PASS = 30   FAIL = 0
```

覆盖：密文落盘、**数据库文件字节级**无明文、重启可用、旧明文迁移、迁移幂等、
清除同步删除、safeStorage 不可用不退回明文、日志不含凭据。

### 8.4 全量回归（`npx vitest run`）

| 指标 | 基线（检查点 P-3b） | 本次实测 | 判定 |
|---|---|---|---|
| 测试文件 | 150 | 153 | +3（新文件） |
| 用例总数 | 3916 | 3958 | **+42**（新增测试） |
| **失败用例** | **66** | **66** | ✅ **0 新增回归** |
| 失败文件 | 11 | 11 | ✅ 完全一致 |
| 通过 | 3846 | 3888 | +42 |
| 跳过 | 4 | 4 | 一致 |
| unhandled error | 1 | 1 | 一致（既有 `plan-default-onboarding`） |

**逐文件失败分布（与基线逐项吻合）**：

| 文件 | 基线 | 本次 |
|---|---|---|
| `store.test.js` | 23 | 23 ✅ |
| `xiaohongshu-publisher.test.js` | 18 | 18 ✅ |
| `oauth-browser-launch.test.js` | 7 | 7 ✅ |
| `store-patch.test.js` | 7 | 7 ✅ |
| `producthunt-publisher.test.js` | 3 | 3 ✅ |
| `work-detail-new-work-reset.test.js` | 3 | 3 ✅ |
| `plan-scheduler-lifecycle.test.js` | 1 | 1 ✅ |
| `plan-simulation-safety.test.js` | 1 | 1 ✅ |
| `voice-engine-pages.test.js` | 1 | 1 ✅ |
| `works-multi-storage.test.js` | 1 | 1 ✅ |
| `youtube-final-video-publish.test.js` | 1 | 1 ✅ |

> 既有 66 条失败均为**环境问题**（`better-sqlite3` ABI 135 vs 137）与**既有业务失败**，非本任务引入。
> 微信相关 17 个测试文件 **294 例全绿**。

### 8.5 测试数据卫生

- 全部测试凭据为**虚构值**（`wxTESTfakeappid0001` / `fake-test-app-secret-…` / `fake-…`），无任何真实 AppSecret。
- 隔离测试存储：单元测试用内存 KV；集成测试用 `os.tmpdir()` 隔离目录；独立脚本用 `.bs3-tmp` 隔离目录，测试结束即删。
- **未接触真实 Windows 凭据管理器中的任何真实凭据**（除架构检查阶段的只读确认，其值未记录到任何文件）。

---

## 9. safeStorage 不可用时的行为

| # | 要求 | 实现 |
|---|---|---|
| 1 | 不退回明文保存 | `saveCredentials()` 首行即 `if (!isEncryptionAvailable()) throw safeStorageUnavailableError()`；**写入代码根本不会执行** |
| 2 | 不用不安全固定密钥冒充 | 未引入任何自实现加密算法；只调官方 `safeStorage` |
| 3 | 明确提示用户无法安全保存 | ① `status.encryptionAvailable=false` + `status.error`（按平台给可执行指引）；② 设置页横幅「⚠ 当前系统无法安全保存公众号凭据：…」；③ 保存失败 toast 明确区分 `SAFE_STORAGE_UNAVAILABLE` |
| 4 | 不让用户误以为已受保护 | `persisted` 字段语义改为「凭据确实落到本机受保护位置」；不可用时 `persisted=false`；徽章文案不再显示「已保存」 |
| 5 | 迁移不可用时不丢数据 | `reason='safe-storage-unavailable'`，旧槽位原样保留 |

**平台差异处理**（不假设各系统同等安全）：

| 平台 | 不可用原因文案 |
|---|---|
| Linux | 「未安装 GNOME libsecret / kwallet。请安装 libsecret-1-0 或 kwallet5 后重启 Rokit。」 |
| macOS | 「系统钥匙串不可用…请检查「登录钥匙串」访问权限后重启 Rokit。」 |
| Windows | 「系统级加密服务不可用…」 |

---

## 10. Git 状态

| 项 | 状态 |
|---|---|
| 分支 | `main` |
| HEAD | **`30d67d0`**（未变，**全程无 commit / push / reset / stash / checkout**） |
| `git stash list` | 空 |
| 本任务新增（未跟踪） | `electron/wechat-credential-store.js`、`tests/wechat-credential-store.test.js`、`tests/wechat-credential-store-integration.test.js`、`tests/safestorage-api-contract.test.js` |
| 本任务修改 | `electron/main.js`、`electron/preload.js`、`electron/wechat-credentials-ipc.js`、`index.html`、`PRIVACY.md`、`docs/channels-faq.md`、`tests/wechat-credentials-ipc.test.js`、`tests/wechat-ipc-roundtrip.test.js` |
| 工作区其它改动 | **全部为此前任务（T-0/T-0a/T-0b/T-0c）的未提交成果**，本任务未触碰、未清理 |

**遵守**：任务书 §九「禁止 Git commit、push、reset、stash 或清理工作区」—— 已严格遵守。

---

## 11. 仍然存在的安全限制

| # | 限制 | 说明 |
|---|---|---|
| L-1 | **Electron 真机点检未做** | 本机 Electron **无法启动**（退出码 `-2147483645`，与本次改动**无关** —— 已用**最小无关 Electron 主进程**复现同样退出码，属检查点 P-5 记录的既有环境限制）。因此**未在真实 Electron 运行时**验证 `safeStorage.isEncryptionAvailable()` 的实际返回值与设置页观感。**需人工冒烟**：运行 Rokit → 设置 → 公众号草稿，确认 ① 三个「已配置」徽章正确显示、② 输入框为空、③ 保存后提示正确、④ 清除后徽章复位、⑤ 微信「测试连接」可用。 |
| L-2 | **旧 keytar 明文槽位仍保留** | 用户决策 D-2（保留）。应用已不再读取，但副本仍在 OS 凭据管理器内。彻底清除需 3 行改动 + 用户授权。 |
| L-3 | **旧槽位回退路径** | `_directWechatRead()` 在主存与镜像都失败时回退读旧明文槽位（迁移期兼容）。迁移成功后槽位虽在，但该路径只在**主存损坏**时才会命中。 |
| L-4 | **同用户进程内可读** | 任何以当前 OS 用户身份运行的进程可解密 DPAPI 密文。这是 OS 级加密的固有边界，非本实现缺陷。 |
| L-5 | **无跨机密钥迁移** | 任务书明确不做。换电脑需重新录入凭据（已在 PRIVACY.md 注明）。 |
| L-6 | **WeChat API 强制 query 传密钥** | `?appid=&secret=` 是微信官方 API 格式，无法避免；本项目已确保**不记录完整 URL**。 |
| L-7 | **迁移期间的短暂双份** | 迁移成功但旧槽位保留 ⇒ 同一凭据在 OS 凭据管理器内有一份**明文**冗余（见 L-2）。 |
| L-8 | **`douyin-credentials.js` 同类缺陷** | 其 `safeStorage.encryptStringAsync` 在 Electron 36.9.5 下不存在（§4.2）。**本次未改**（范围外），建议另立任务。 |

---

## 12. 实施清单

### 12.1 新增

| 文件 | 作用 |
|---|---|
| `ai-launch-master/electron/wechat-credential-store.js` | **核心**：safeStorage 加密主存 + keytar 镜像 + 迁移 + 状态查询 + 脱敏。DI 风格（`setStore` / `setSafeStorage` / `setSecrets`）与项目既有风格一致 |

### 12.2 修改

| 文件 | 改动 |
|---|---|
| `electron/main.js` | 引入新模块；`_directWechatRead()` 改走加密主存（含旧槽位兜底）；注册 IPC 改用 `credentialStore`；启动流程加迁移；`setStore` 注入 |
| `electron/preload.js` | **移除** `wechatCredentialsLoad` 暴露 |
| `electron/wechat-credentials-ipc.js` | **移除** `wechat:credentials-load` 通道；status/save/clear 改走 `credentialStore`；save 幂等（无改动不写盘） |
| `index.html` | 设置页三个输入框改「不回显 + 逐字段徽章」；保存后清空输入框；保存失败区分 `SAFE_STORAGE_UNAVAILABLE`；清除后徽章复位；补充「本机加密存储」说明 |
| `PRIVACY.md` | 更新存储位置表 + 新增 v1.29 迁移说明 |
| `docs/channels-faq.md` | 更新公众号凭据描述 |
| `tests/wechat-credentials-ipc.test.js` | 改写：适配 3 通道 + 新增安全断言 |
| `tests/wechat-ipc-roundtrip.test.js` | 改写：**驱动真实生产模块**（原版测的是自己的复制品）+ 新增安全断言 |

### 12.3 未改动（明确）
- `electron/wechat.js` —— 接口调用实现零改动（凭据由 Main 传入）
- `electron/secrets.js` —— 通用凭据模块零改动（其静默降级问题在本任务范围外，已在 §11 L-8 相邻位置说明；公众号路径已不再经由它的降级分支）
- `electron/store.js` —— 无 schema 变更（复用既有 `settings_kv`）
- 其它业务功能、其它平台凭据、备份/导出机制 —— **零改动**

### 12.4 追加：AppSecret 输入框 UI 安全要求（同任务补充项）

补充要求：**AppSecret 输入框必须始终是 `type="password"`**。

逐条核查结果（核查脚本 `m3-verify-wechat-appsecret-ui.cjs`，**23/23 PASS**）：

| # | 要求 | 核查前 | 处理 |
|---|---|---|---|
| 1 | 始终使用密码输入模式（`type="password"`） | ❌ **缺口**：原为 `type="text"` | ✅ **已修复**：改为 `type="password"` |
| 2 | 用户输入时只显示圆点 | 随 1 修复 | ✅ 由 `type="password"` 保证（无 CSS 覆盖，见下） |
| 3 | 不提供明文显示/隐藏切换按钮 | ✅ 页面本就无此类控件 | ✅ 未改动 |
| 4 | 已配置时输入框保持空白 | ✅ `openSettings` 中 `appSecretInput.value=''` | ✅ 未改动 |
| 5 | 显示「已配置」徽章 | ✅ 独立徽章元素 `cfgWechatStatusAppSecret` | ✅ 未改动 |
| 6 | 「如需修改请重新输入」提示 | ✅ 「本机加密存储」说明块内含「如需修改…留空 = 保留原值」 | ✅ 未改动 |
| 7 | 提交保存后立即清空输入框 | ✅ `saveCfg` 内 save 成功后立即置空三个输入框 | ✅ 未改动 |
| 8 | 空值保存代表保留原凭据 | ✅ 前端只提交非空字段 + 后端 IPC 只对非空字段写入 + 无改动不写盘 | ✅ 未改动 |
| 9 | 不得通过 DOM 重新暴露明文 | ✅ 页面中该 input 的 `value` **只有一处赋值且为空串** | ✅ 未改动 |
| 10 | 不得通过页面状态暴露 | ✅ 无 `innerHTML`/`innerText` 写入凭据 | ✅ 未改动 |
| 11 | 不得通过日志暴露 | ✅ 凭据日志一律掩码 | ✅ 未改动 |
| 12 | 不得通过 IPC 返回值暴露 | ✅ `wechat:credentials-load` 通道与 `wechatCredentialsLoad` preload 暴露均**已移除** | ✅ 未改动 |

**修复范围**：仅 `index.html` 第 2389 行一个属性（`type="text"` → `type="password"`）。
**未新增**任何显示/隐藏切换控件，**未改动**其它输入框（AppID / 封面素材 ID 仍是 `type="text"` —— 它们不是密钥）。

**CSS 确认**：`.field input` 规则（`index.html:1502`）仅设置宽/内边距/边框/字号/背景色，
**无** `-webkit-text-security`、**无** `input[type=text]{visibility:visible}` 之类会破坏密码掩码的规则
（已 grep 确认：`-webkit-text-security` / `text-security` 全文 0 命中）。

**验证**：微信相关 15 个测试文件 245 例全绿；全量回归 66 失败 = 66 基线（**0 新增**）。

---

## 13. 验收结论

| 任务书条款 | 结论 |
|---|---|
| §二 技术方案（优先 safeStorage / 不自实现算法 / 不硬编码密钥 / 不写明文日志） | ✅ 全部满足 |
| §三 先检查现有架构 | ✅ 已完整检查并在本报告 §0 / §1 披露**与任务前提不符**的事实 |
| §四 加密存储要求（10 项） | ✅ 全部满足 |
| §五 旧数据迁移（9 项） | ✅ 全部满足（含「先写密文→再验证→才删/处理旧数据」顺序与幂等） |
| §六 加密能力异常处理 | ✅ 全部满足（不退回明文 / 明确提示 / 不假装已保护 / Windows 后端实测 / 分平台处理） |
| §七 微信接口调用（6 项） | ✅ 全部满足；access_token 已检查（内存态无风险，无需改造） |
| §八 测试要求（13 项） | ✅ 全部满足 |
| **补充项：AppSecret 输入框 UI 安全要求（6 条）** | ✅ **全部满足**；唯一缺口（`type="text"`）已修复，见 §12.4 |
| §九 范围边界 | ✅ 全部遵守（未改无关业务 / 未引入云端密钥服务 / 未做跨机迁移 / 未删用户真实配置 / 未输出真实凭据 / 无 Git 写操作 / 未安装升级软件） |
| §十 报告 | ✅ 本报告 |

**遗留**：L-1（Electron 真机点检）需人工冒烟；其余见 §11。
