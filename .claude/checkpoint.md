# Rokit 项目检查点

> A 类规则：重要决策、进度、未完成事项与授权边界写入检查点。
> **本文件是"恢复工作所需的最小充分信息"，不是历史档案。**
> 详细过程、测试数据、逐项验收证据 → 独立报告（见 §3 索引）；无报告支撑的历史章节 → `Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md`。
> **目标 ≤ 300 行 / ≤ 5k token**（超过时优先检查是否混入了应归档的详细资料）。

**最后更新**：2026-12-29（FreeCode · ROKIT-AI-PROTOCOL-SELECTOR-AND-MODEL-IDENTITY-FIX-001 **API 兼容模式选择器移入核心配置区（五选项，System One 禁用）与模型身份大小写不敏感修复完成；专项 12/12，定向回归 18 文件 239/239 通过；报告归档 ARC-COLLAB-20261229-0011；未调用真实 API/未读取真实 Key/未执行 Git 写操作；已停止**）

---

## 1. 当前状态

| 项 | 值 |
|---|---|
| 项目 | Rokit（`C:\workspace\rokit`），Electron 应用在 `ai-launch-master/` |
| 数据中心 | `C:\AgentHubData`（权威；`C:\workspace\AgentHubData` 是**历史遗留空目录**，禁止使用） |
| 当前会话任务 | `ROKIT-AI-PROTOCOL-SELECTOR-AND-MODEL-IDENTITY-FIX-001` **API 兼容模式选择器与模型身份大小写修复、专项测试/定向回归、报告归档与双检查点更新完成、已停止**（修改 `index.html`：`cfgApiProtocol` 移入核心配置区、五选项文案、System One 禁用、移除高级区旧字段；修改 `electron/llm.js`：`classifyModelIdentity` 大小写不敏感比较并保留原始模型 ID；新增 `tests/ai-protocol-selector-and-model-identity.test.js` 12 项；未改 Provider/模型预设/默认模型与 ID/Base URL/API Key/已保存配置/四种协议适配/凭据语音关联/TTS/字幕配音；未调用真实 API、未读取/输出真实 Key；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/`；报告 `ARC-COLLAB-20261229-0011`，`REPORT-INDEX.json` 41→42，Git 139→140（+1 新增未跟踪测试文件））
| **进行中任务** | **无** |
| **未完成任务** | Phase 3 后续（**待用户明确授权，禁止提前开始**）：**Phase 3 第三步 真实 Provider 业务验证**（需单独授权并准备合规测试凭据与费用/模型/音色/Region/accountType/Workspace 确认；禁止聊天粘贴 Key；本轮未执行任何真实 API）；13 Provider 逐项真实 API 验证（禁止聊天粘贴 Key；先授权费用/模型/参数）；G5 测试钩子陈旧项是否修复待用户裁定（本轮未修改测试，独立 WAL 复核已确认生产正确）；全量测试套件/65 文件回归未跑；Phase 2D 真实 SiliconFlow API 验证、SiliconFlow 国际站与高级语音能力（克隆/音色管理/动态音色）实现、海外备用端点 `api-st.siliconflow.cn` 评估 **待用户明确授权后执行**（禁止在聊天粘贴 Key；本次未提前开始）；Phase 2C2 真实火山引擎方舟/豆包语音 API 验证、豆包 V3 WS 单向/双向 Provider（二进制协议）与豆包克隆/声音设计/长文本异步合成 **待用户明确授权后执行**（禁止在聊天粘贴 Key；本次未提前开始）；Phase 2C1 真实 MiniMax API 验证（中国区/全球区、HTTP/WS、备选 Host、PAYG/M Plan）与 MiniMax 克隆/声音设计/声音管理、Bidi 实现**待用户明确授权后执行**（禁止在聊天粘贴 Key；测试方案已归档 `ARC-COLLAB-20261229-0004`，默认最多 1 次 HTTP/可选 1 次 WS、执行前需用户确认费用/区域/账户权限/音色；AI 凭据 UI 已补齐 `subscription`、区域选择与仅元数据更新 `ARC-COLLAB-20261229-0005`，仍待用户单独授权真实实测）；真实阿里云 DashScope / 百炼 Qwen TTS 与 CosyVoice API 验证、克隆/声音设计/声音管理官方 API 能力确认与实现、真实 keytar/Electron UI 手动冒烟**待用户明确授权后执行**（禁止在聊天粘贴 Key；本次未提前开始）；真实 API 验证（DeepSeek/OpenAI/Gemini 等）同样待授权；另保留原有待用户确认项：AI 配置保存/重启恢复与实机体验、首页账号入口/登录注册账号信息迁移实机体验、设置关闭按钮与顶栏命中体验；等待用户创建测试账号（`rt_ops` / `rt_support` / `rt_user_a` / `rt_user_b`）+ **提供 `localadmin` 密码** |
| 数据中心登记 | Rokit **未登记**（`PROJECT-REGISTRY.json` 只有 `PRJ-AGENTHUB`）⇒ `projects/ROKIT/` 不存在且**未经授权不得创建** |

---

## 2. 任务台账

> 状态口径：`已完成` = 已交付并通过 M3 独立验收；`进行中` = 当前正在做；`未开始` = 已规划待授权。
> **规则：历史任务、检查点、待办清单都不构成自动执行授权。计划 ≠ 授权。**
> ⚠ 状态为 `已完成` 但**仍带验收缺口**的任务，在 §2.1「未完成验收」表中单独列出（不改变其状态）。

| # | 任务 | 状态 | 报告位置 |
|---|---|---|---|
| **T-0z-8** | `ROKIT-AI-PROTOCOL-SELECTOR-AND-MODEL-IDENTITY-FIX-001` AI 协议兼容模式选择器与模型身份大小写修复 | ✅ **完成**（未提交/未推送；已停止）<br>• **选择器**：`cfgApiProtocol` 从隐藏 `cfgAdvancedWrap` 移入核心配置区（`cfgModel` 后、`cfgCoreActions` 前），复用上一任务协议适配器；五选项（OpenAI 兼容 Chat Completions / OpenAI Responses / Anthropic 兼容 / Gemini 兼容 / System One 当前不可用且 `disabled`）；不重复 id，高级区旧字段删除<br>• **调用与恢复**：保存/测试/聊天沿用 `api_protocol` 读写；`loadStored` + `fillAdvancedSettingsDom` 重启/重进恢复，旧配置回落 `chat-completions`；切换协议不改 Base URL/API Key/模型名，不自动切换或静默降级；System One 保存/测试拒绝<br>• **身份**：`classifyModelIdentity` 仅大小写不敏感比较（`MiniMax-M3.1-flash` vs `MiniMax-M3.1-Flash` 判 A），保留原始请求/响应模型与用户保存模型 ID；真实差异仍判 B，缺 model 仍判 C；核验未关闭，界面同时展示请求/服务端模型<br>• **测试**：新专项 `tests/ai-protocol-selector-and-model-identity.test.js` 12/12；定向回归 18 文件 **239/239**（上一任务 17 文件 227/227 基线 + 新专项）；`node --check` 通过；全为离线 Mock/Fixture/Stub，**未做真实 API 测试**<br>• **边界**：未改 Provider/模型预设/默认模型与 ID/已保存配置/四种协议适配/凭据语音关联/TTS/字幕配音；未调用真实 API、未读取/输出真实 Key；未执行 Git 写操作；未调用 M4/子 Agent<br>• **报告**：`collaboration/reports/full/REPORT-rokit-ai-protocol-selector-and-model-identity-fix--ARC-COLLAB-20261229-0011.md`（`ARC-COLLAB-20261229-0011`；`REPORT-INDEX.json` 41→42；Git 139→140） |
| **T-0z-7** | `ROKIT-AI-MODEL-VOICE-END-TO-END-INTEGRATION-001` AI 模型与在线语音端到端集成 | ✅ **完成**（未提交/未推送；已停止）<br>• **协议**：`api_protocol` 可选持久化（默认空≡chat-completions），支持 Responses / Anthropic Messages / Gemini 原生，保留 chat-completions；`system-one` 标注不可用并在保存/测试/调用处拒绝；URL/认证头/请求体/响应解析按协议隔离，未知协议失败关闭不静默回退<br>• **身份**：聊天 `sendChatMsg` 传真实 `modelContext` + `withMetadata`，后端按协议注入模型身份 system（配置模型 vs 服务端返回模型，缺失标未知不编造），记录 `_lastModelIdentity`；`classifyModelIdentity` 带 protocol 保持 A–E<br>• **凭据复用**：前端同供应商 issuer 映射 + 用户显式确认调用既有 `aiCredentialAdoptLegacy`；后端 `coordinator` 加 `LLM_PROVIDER_TO_ISSUER` 与 `getLlmProviderId()` issuer 硬校验（`legacy_source_provider_mismatch`）；旧槽位保留、不自动迁移/覆盖；独立语音 Key 走 `aiCredentialSecretInput` 安全输入后删除明文载荷<br>• **语音链路**：`listOnlineEngines()` 附带 11 个 Pilot 的 capabilityId/issuer/apiProduct/authScheme/endpointProfile；绑定 `credentialRef` 经 Resolver+Lease 调 Mock TTS，租约释放/撤销失败关闭/无密钥泄漏；未改字幕配音与临时文件生命周期<br>• **测试**：新增 A/D 专项 10/10 与 B/C/D 专项 8/8；定向回归 17 文件 **227/227** 通过；`node --check` 通过；全为离线 Mock/Fixture/Stub，**未做真实 API 测试**<br>• **边界**：未调用真实 API/TTS、未读取/输出真实 Key 或无关 OS 凭据、未删除 Registry/能力定义/旧语音工作流、未执行 Git 写操作、未调用 M4/子 Agent<br>• **报告**：`collaboration/reports/full/REPORT-rokit-ai-model-voice-end-to-end-integration--ARC-COLLAB-20261229-0010.md`（`ARC-COLLAB-20261229-0010`；`REPORT-INDEX.json` 40→41；Git 137→139） |
| **T-0z-6** | `ROKIT-AI-MODEL-SETTINGS-UI-SIMPLIFICATION-001` AI 模型设置 UI 精简 | ✅ **完成**（未提交/未推送；已停止）<br>• **UI**：核心区保留模型服务商/Base URL/API Key/模型名称与预设模型；高级请求配置（API 路径/认证方式/Header/Query/额外 Header/max_tokens/temperature）保留 DOM 但包裹在 `cfgAdvancedWrap` 默认隐藏；测试连接按钮移至模型名下方并新增 `cfgTestStatus`；新增 `保存 API 配置`（submit）；移除底部测试模型连接按钮；AI 凭据管理导航与分区加 `display:none/aria-hidden`，模块与数据保留<br>• **安全**：移除 API Key 输入自动 800ms `validateKey` 真实校验，仅本地提示；保存/测试仍走原有 `saveSettings` + `secretsSetApiKey`；Key 不入配置载荷、不回显、保存后清空输入<br>• **测试**：新增专项 `tests/ai-model-settings-ui-simplification.test.js` **14/14**；相关回归 18 文件 **310/310** 通过；`node --check` 通过；关键 id 无重复<br>• **边界**：未改 Provider 协议/模型预设/默认模型/供应商顺序/语音链路/临时文件生命周期；未调用真实 API 或真实 Key/OS 凭据；未执行 Git 写操作；未调用 M4/子 Agent<br>• **报告**：`collaboration/reports/full/REPORT-rokit-ai-model-settings-ui-simplification--ARC-COLLAB-20261229-0009.md`（`ARC-COLLAB-20261229-0009`；`REPORT-INDEX.json` 39→40；Git 136→137） |
| **T-0z-5** | `ROKIT-ONLINE-AI-VOICE-END-TO-END-AVAILABILITY-REPAIR-001` 在线 AI 语音端到端可用性修复 | ✅ **完成**（未提交/未推送；已停止）<br>• **修复**：11 个 voice-online Pilot 全量 `PROVIDER_METADATA` 与 Provider/Capability/Endpoint 一致性 fail-closed；`consumerStatus` 非 Pilot fail-closed、显式 `credentialRef` 优先级与畸形/缺失语义；主进程 `aiCredentialsBridge` 延迟绑定与启动对账 `reconcileVoiceAiCredentialRefs`；前端凭据增改删/迁移后 `_aiCredRefreshOnlineVoice` 刷新在线检测（含 pending 重检）与 Workspace ID 输入<br>• **保留**：MiniMax 中国区 M Plan `subscription`/区域选择/仅元数据更新；XTTS-v2 本地语音；`KIND_ONLINE` 通用在线语音抽象；未恢复旧独立 OpenAI/ElevenLabs TTS<br>• **测试**：新增专项 11/11（A–L）；基线 13 文件 262/262 无回归；AI 扩展 12 文件 201/202、语音扩展 27 文件 382/383（2 项均为历史基线 `ai-voice-cleanup:237`、`voice-engine-pages:89`）；`node --check` 通过<br>• **边界**：未调用真实 API/TTS，未读取/输出/修改真实 API Key 或 OS 凭据，未创建真实凭据，未修改视频/音频临时文件生命周期，未执行清理，未执行 Git 写操作，未调用 M4/子 Agent<br>• **报告**：`collaboration/reports/full/REPORT-rokit-online-ai-voice-availability-repair--ARC-COLLAB-20261229-0008.md`（`ARC-COLLAB-20261229-0008`；`REPORT-INDEX.json` 38→39；Git 135→136） |
| **T-0z-4** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-MINIMAX-SUBSCRIPTION-UI-001` Phase 3 MiniMax M Plan 凭据管理 UI 支持 | ✅ **完成**（仅改 `index.html` + 新增 1 个测试；未提交/未推送；已停止）<br>• **UI**：`aiCredAdoptAccount`/`aiCredCreateAccount` 新增 `subscription`（保留 `unknown/payg/free`）；新增 `aiCredAdoptRegion`/`aiCredCreateRegion`/`aiCredScopeRegion` 按能力 `requirements.regions` 动态填充并默认首区域；adopt/create payload 写入 `scope.region`<br>• **元数据更新**：新增“已有凭据账户类型与区域更新（仅元数据）”区块，显式勾选后调用已有 `window.api.aiCredentialUpdateScope({credentialId, scope})`，仅账户/区域元数据，不触碰密钥/产品范围/Issuer，不自动批量迁移；未改后端/Preload/Catalog/Policy<br>• **已有凭据只读核查**：工作区 `.db/.sqlite` 均无 `ai_*` 表；`.userdata/ai-launch-master.db` 无 AI 凭据注册表；无已保存凭据需迁移，未读密钥列/OS 凭据<br>• **测试**：新增 `tests/ai-minimax-subscription-ui.test.js` 7/7（UI 静态、Preload、IPC 创建/更新、区域/账户负例、PAYG/free/unknown 回归、Policy、未绑定 unknown→subscription 路径）；定向回归 9 文件 161/161；`index.html` 2 个内联脚本语法解析通过；未跑全量/真机 UI/真实 API<br>• **边界**：未调用真实 MiniMax API、未读取/导出真实 API Key、未改/删已有凭据、未改生产 DB、未执行 Git 写操作、未调用 M4/子 Agent；Git 基线 133→134（+1 未跟踪测试；`index.html` 原已为 M）；`REPORT-INDEX.json` 35→36<br>• **报告**：`collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase3-minimax-subscription-ui--ARC-COLLAB-20261229-0005.md` | `ARC-COLLAB-20261229-0005` |
| **T-0z-3** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-MINIMAX-REAL-TEST-PLAN-001` Phase 3 MiniMax 真实 TTS 低额度实机测试方案 | ✅ **完成**（只读调查+方案归档；未调用真实 API、未读取真实 Key/凭据、未改生产代码/配置/DB；未提交/未推送；已停止）<br>• **调查**：确认四个 MiniMax 原生 TTS 能力（Global/China × HTTP/WS）均 Pilot/implemented/Bearer、`allowedAccountTypes:['payg','subscription']`；端点 Global `global:api.minimax.io`/`us-west:api-uw.minimax.io`，China `cn:api.minimax.cn`/`cn-north:api-bj.minimaxi.com`；WS 事件序列/失败关闭/禁止非空 workspaceId；Policy 跨区域/账户/主机/认证方式失败关闭；`generateLegacy` 经 `resolveForUse` → adapter → `audioStore` 并 `finally` 释放租约<br>• **调用链**：通用在线语音页含配置/测试生成 UI；字幕配音 `captionFinalize` → `_voicePreflightForGeneration`（本地只读状态不联网）→ `voice-engine:test-generate` → `generateLegacy` → 音频写入字幕段/成片播放；`_capVoiceDiag()` 可读诊断<br>• **关键 UI 缺口**：Pilot Provider 通用配置页 API Key 保存被 `secure_input_required` 拒绝，需走设置页 AI 凭据安全输入+绑定（绑定事件自动 `setCredentialRef`）；AI 凭据新建/复用下拉仅 `unknown/payg/free`（无 `subscription`），新建只提交 `accountType`、无 region/workspace 输入（默认能力首区域）；M Plan/备用区域当前 UI 无法合规创建，不得伪报或绕过<br>• **方案**：默认最多 1 次 HTTP 极短合成（`你好` 2 字符，单段、单次、不重试/不循环，引擎页测试或单段字幕二选一），确认格式/采样率/时长/播放/凭据绑定/租约释放/错误提示/密钥保护；WS 可选最多 1 次需单独确认；不调用克隆/设计/管理/Bidi；费用无法从源码确定，执行前需用户确认区域/账户类型/权限/额度/音色/入口/是否 WS 及费用接受<br>• **报告**：`collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase3-minimax-real-test-plan--ARC-COLLAB-20261229-0004.md` | `ARC-COLLAB-20261229-0004` |
| **T-0z-2** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-ISOLATED-ELECTRON-VALIDATION-001` Phase 3 Electron 隔离实机验证 | ✅ **完成**（未修改生产代码/测试/生产 DB；未提交/未推送；已停止）<br>• **A Electron 实机**：完整 Electron 36.9.5（ABI 135）经低完整性隔离目录启动（`--no-sandbox --remote-debugging-port`、净化环境变量、未加载 `.env.local`）；CDP 驱动真实 Renderer，**38/38** 通过：窗口/`contextIsolation`/Preload 12 方法无通用 ipcRenderer/16 Pilot 含 `llm:openai.chat`/迁移下拉与未勾选提示/7 项 IPC 负例/同方案幂等/不兼容拒绝/UI 迁移正例（bearer、rev1、指纹、2 条验证失效）/迁移后幂等与冲突/UI 新建 active bearer/生产 keytar 读回一致/IPC 删除 `deleted` 且 OS `secret_not_found`/DOM 与存储无明文/控制台 1 行无明文/页面异常 0/`Browser.close` 退出码 0<br>• **B OS 隔离**：仅专用 `cred_p3iso_*` 与 UI 新建凭据；**9 个**专用凭据已 remove 并逐一 exists 复核 `present:false`/`secret_not_found`；未读写既有真实用户凭据<br>• **C SQLite/ABI**：Electron 内置 Node 22.19.0 ABI 135 正常加载 better-sqlite3 11.10.0；隔离 DB uv=14、WAL、初始化日志 ok；系统 Node 24 ABI 137 不可加载（既有环境事实）<br>• **D G1–G5**：Electron ABI 135 Vitest R0/G1/G2G3/G4 通过，G5 失败 `expected 13 to be 11`（测试 hook 拦截所有 `PRAGMA user_version`，当前迁移含 v12/v13/v14）；独立真实 WAL 复核通过（序列 `[12,13,14]`，v12 原子正确）⇒ 测试陈旧非生产缺陷，未改测试<br>• **E 统一链路**：Electron ABI 135 harness **31/31**（真实 Store/uv=14 + 生产 service/llm + 内存 backend + 全 Mock fetch：成功调用/租约释放、超时中止、端点主机不匹配、指纹篡改、已撤销凭据失败关闭、无秘密回显/落盘）；系统 Node 定向 Vitest 7 文件 **136/136**<br>• **F/G/H/I**：未跑全量/真实 Provider API/真实历史迁移/人工视觉冒烟；未确认新生产缺陷；低完整性目录解决 EPERM，`.bs3-tmp` DENY ACE 不适合作运行数据目录<br>• **J**：隔离验证通过，已具备进入第三步的隔离层基础；**进入 Phase 3 第三步真实 Provider 业务验证仍需用户明确授权与真实凭据/费用确认**<br>• **报告**：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ai-capability-registry-phase3-isolated-electron-validation--ARC-COLLAB-20261229-0003.md` | `ARC-COLLAB-20261229-0003` |
| **T-0z-1** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-AUTHScheme-IPC-WIRING-001` Phase 3 AuthScheme IPC/Preload/Renderer 接线补齐 | ✅ **完成**（未提交/未推送；已停止）<br>• **接线**：`ai-credential:update-auth-scheme` 注册为第 12 个通道；Preload 新增 `aiCredentialUpdateAuthScheme`；Renderer 在现有 AI 凭据管理区新增历史凭据认证方式迁移块（仅列出缺失 authScheme 的非删除凭据；Catalog 动态去重选项；显式选择+确认；仅提交 credentialId/authScheme；不回显明文；不自动批量迁移）<br>• **校验**：`service.updateAuthScheme` 严格键白名单、Credential ID、SUPPORTED_AUTH_SCHEMES、Catalog authScheme===authAdapter 与 Issuer/API 产品兼容、明文拒绝、返回脱敏；复用 `coordinator.updateAuthScheme` 的锁定/绑定 Policy/事务/指纹重算/旧 VerificationRecord 失效<br>• **测试**：专项 `ai-update-auth-scheme-ipc.test.js` 12/12；定向回归 17 文件 274/274 通过；`ai-authscheme-negative-validation` 37/37；5 个文件 `node --check` 通过<br>• **边界**：未读写真实 OS 凭据/真实 Key/真实 API/生产 DB；未修改旧配置兼容；未执行 Git 写操作；未调用 M4/子 Agent；未启动下一阶段<br>• **报告**：`collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase3-authscheme-ipc-wiring--ARC-COLLAB-20261229-0002.md` | `ARC-COLLAB-20261229-0002` |
| **T-0z** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-REAL-ENVIRONMENT-AUDIT-001` Phase 3 真实运行环境只读核查 | ✅ **完成**（未改生产代码；未提交/未推送；已停止）<br>• **环境**：Windows 10 Pro 10.0.19045 x64；Node 24.21.0（ABI 137）；npm 11.19.0；git 2.56.0；Electron 36.9.5（内置 Node 22.19.0、Chrome 136、ABI 135）；better-sqlite3 11.10.0、keytar 7.9.0、ffmpeg-static 5.3.0、vitest 2.1.9；`.env.local` 存在（264 字节，未读取）；生产 `.userdata/ai-launch-master.db` 217,088 字节（未打开）<br>• **静态核查**：启动顺序/单实例锁/userData 解析/窗口 `contextIsolation:true`、`nodeIntegration:false`/11 个 AI IPC 与 `isTrustedSender`/Preload 11 方法/Resolver→Policy→Lease→SecretStore/LLM+TTS 显式引用链路/49 能力 16 Pilot 33 非 Pilot/`assertCatalogIntegrity()` ok<br>• **缺口**：`service.updateAuthScheme` 无 IPC/Preload 暴露，Renderer 无法迁移历史 NULL authScheme 凭据（只记录未修复）<br>• **原生依赖**：Electron ABI 135 下 keep; better-sqlite3 内存建表查询成功、keytar 可加载；Node 24 ABI 137 加载 better-sqlite3 失败（NODE_MODULE_VERSION 135）；Electron 下 vitest ABI 测试因临时目录 EPERM 未跑起（G1–G5 未验证）<br>• **测试**：A 批 6 文件 126/126；B 批 8 文件 110/110；合计 14 文件 236 通过 0 失败；ABI 文件 Node 侧 1 通过/4 跳过；未跑全量回归<br>• **边界**：未读/写真实 Key、未操作 OS Credential Store、未调真实 API/WS/TTS、未授权账号、未执行 Git 写操作、未改生产代码/DB、未调用 M4/子 Agent、未创建 `projects/ROKIT/`<br>• **报告**：`C:\\AgentHubData\\collaboration\\reports\\full\\REPORT-rokit-ai-capability-registry-phase3-real-environment-audit--ARC-COLLAB-20261229-0001.md` | `ARC-COLLAB-20261229-0001` |
| **T-0y** | `ROKIT-AI-CAPABILITY-REGISTRY-CROSS-PROVIDER-REPAIR-001` AI Capability Registry 跨 Provider P1/P2 缺陷修复与专项验证 | ✅ **完成**（未提交/未推送；已停止）<br>• **P1**：`llm.js` 显式 `credentialRef` 以 `resolved.adapterType`/`resolved.authScheme` 为唯一权威，禁止 `settings.auth_type` 覆盖为 query/header，密钥不入 URL，认证不匹配在读取密钥/请求前失败关闭，保留无显式引用旧配置兼容；Credential 独立 `auth_scheme` 持久化（旧记录保持 NULL）并纳入 Scope Integrity/指纹，AuthScheme 变化使旧 VerificationRecord 失效；Policy 四者一致校验（bearer/x-goog-api-key/x-api-key），HMAC256/multi-secret 不得误判支持，缺失/非法/不匹配失败关闭；`updateAuthScheme` 确定性迁移，`adoptLegacy`/`finalizeMigrationActivation` 从目标 capability 补齐，历史 NULL 不从运行时推断<br>• **P2**：Policy 与 Resolver 新增可信 Catalog `capability.pilot` 独立门禁（不信任调用方 `capability.pilot`），直接构造 Credential/ConsumerBinding/Scope 不能绕过，保留 16 Pilot，`not_implemented` 保持明确错误；补齐 6 项 Phase 1 Endpoint Profile 并与实际 Provider 请求一致，不覆盖自定义 Endpoint、不改默认模型/配置、不静默允许未授权 Host<br>• **测试**：P1 专项 37/37；P2 专项 16/16；核心 6 文件合并 113/113；相关统一回归 65 文件 1033 通过/2 既有基线失败（`ai-voice-cleanup.test.js:237`、`voice-engine-pages.test.js:89`）；全量回归 221 文件 4964 通过/69 失败/4 跳过/2 错误（5037 项；206 通过/15 失败文件），未超过上一轮基线、无新增失败<br>• **边界**：未调用真实 API/真实 Key/OS 凭据/真实账号计费/TTS/WS；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/`；未改写历史报告<br>• **报告**：`C:\\AgentHubData\\collaboration\\reports\\full\\REPORT-rokit-ai-capability-registry-cross-provider-repair--ARC-COLLAB-20261228-0020.md` | `ARC-COLLAB-20261228-0020` |
| **T-0x** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2D-SILICONFLOW-INTEGRATION-001` Phase 2D SiliconFlow 硅基流动中国站 LLM/TTS Provider 接入 AI Capability Registry | ✅ **完成**（未提交/未推送；已停止）<br>• **Catalog**：新增 7 项能力——CN Pilot `llm:siliconflow.chat`（issuer `siliconflow-cn`，apiProduct `siliconflow-cn-chat`，Bearer）与 `tts:siliconflow.content`（apiProduct `siliconflow-cn-audio-speech`，Bearer）使 Pilot 14→16；Global `siliconflow-global` 两项与高级语音 3 项（`tts:siliconflow.voice-clone` / `voice-management` / `dynamic-voice`）均 `not_implemented`、`pilot:false`、`reusable:false`；`assertCatalogIntegrity()` 通过，CN apiProducts 5 项<br>• **隔离与复用**：siliconflow.cn 与 siliconflow.com 独立站点/Host/Issuer/Key 严格隔离；CN LLM/TTS 同 issuer 不同 apiProduct 仅显式 `productScopeConfirm` + Policy + 两个 ConsumerBinding + Scope Fingerprint/VerificationRecord 后允许复用；跨站/跨供应方禁止；Policy 当前无独立 authScheme 字段校验，由元数据/Provider Bearer/断言保证<br>• **接入**：新建 `siliconflow-tts.js` Provider（8 系统音色、4 格式分格式采样率、speed/gain/stream 整段收集、PCM→WAV、超时/取消/部分音频、错误映射、403 修复为 `AUTH_FAILED`）；`online-catalog.js` 注册（Provider 13、引擎 12）；`online-tts-service.js` 纳入 Pilot/元数据/参数与请求构造；`llm.js` 显式 `credentialRefs.siliconflow` 走 Resolver+租约；显式引用权威、失败关闭不回退旧槽、无引用保持旧路径、不自动迁移/绑定、Pilot 拒绝明文 `apiKey`、密钥不泄漏<br>• **测试**：专项 `ai-siliconflow-phase2d-integration.test.js` 22/22；定向回归 7 文件 115/115；AI/语音/LLM/凭据/XTTS-v2 相关回归 63 文件 1089 通过/2 既有基线失败（`ai-voice-cleanup.test.js:237`、`voice-engine-pages.test.js:89`）；`node --check` 通过<br>• **边界**：未调用真实 SiliconFlow API、未读取/导出/修改真实凭据或运行数据、未修改 XTTS-v2/Phase 1/2A/2B/2C1/2C2 行为、未实现国际站或高级语音、未执行 Git 写操作、未调用 M4/子 Agent<br>• **报告**：`C:\\AgentHubData\\collaboration\\reports\\full\\REPORT-rokit-ai-capability-registry-phase2d-siliconflow-integration--ARC-COLLAB-20261228-0018.md` | `ARC-COLLAB-20261228-0018` |
| **T-0w** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2C2-VOLCENGINE-INTEGRATION-001` Phase 2C2 火山引擎方舟 LLM 与豆包语音 Provider 接入 AI Capability Registry | ✅ **完成**（未提交/未推送；已停止，不启动 Phase 2D）<br>• **Catalog**：`llm:volcengine.chat`（issuer `volcengine-ark`，apiProduct `ark-chat`，Bearer）与 `tts:volc-doubao.content`（issuer `volcengine-doubao-voice`，apiProduct `doubao-seed-tts-3`，`X-Api-Key`）升级为完整 Pilot（Pilot 12→14）；新增 2 个已确认 Endpoint Profile；`tts:volc-doubao-ws.content`、`tts:volc-doubao-bidi.content` 建模为 `not_implemented` 非 Pilot，普通 HTTP TTS 不隐含 WS 可用性<br>• **隔离与认证**：方舟 LLM、豆包语音、BytePlus issuer/apiProduct/Host/凭据严格隔离；显式 `credentialRef` 为权威，畸形/缺失/撤销/Scope 不匹配/错误 issuer 失败关闭且不回退旧槽；无引用保持旧路径，不自动迁移/绑定；Pilot 拒绝明文 `apiKey`（`secure_input_required`）；目标接口均为单 API Key，无 HMAC256 要求，未实现/未拼接多秘密<br>• **Resource ID**：V3 WS 必选 `X-Api-Resource-Id` 建模为 `Scope.resourceId`（非第二秘密），Policy 校验必填/允许列表/上下文一致，不适用能力声明即拒绝；空/缺省保持旧指纹兼容<br>• **服务接入**：`llm.js` 火山显式引用走 Resolver+租约；`online-tts-service.js` 豆包 HTTP 纳入 Pilot、租约/超时/释放与失败关闭、密钥不泄漏；未新增 WS Provider，在线 Provider 数量保持 12<br>• **测试**：专项 8/8；AI/语音/LLM 相关回归 55 文件 837 通过/2 既有基线失败（`ai-voice-cleanup.test.js:237`、`voice-engine-pages.test.js:89`）；`node --check` 通过<br>• **边界**：未调用真实火山 API、未读取/导出/修改真实凭据或运行数据、未修改 XTTS-v2/Phase 1/2A/2B/2C1 行为、未实现 Phase 2D、未执行 Git 写操作、未调用 M4/子 Agent<br>• **报告**：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ai-capability-registry-phase2c2-volcengine-integration--ARC-COLLAB-20261228-0017.md` | `ARC-COLLAB-20261228-0017` |
| **T-0v** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2C1-MINIMAX-INTEGRATION-001` Phase 2C1 MiniMax 中国区/全球区与 HTTP/WebSocket TTS 接入 AI Capability Registry | ✅ **完成**（未提交/未推送；已停止，不启动 Phase 2C2/2D）<br>• **Catalog**：新增 4 个 Pilot（`tts:minimax-native.content`、`tts:minimax-native-cn.content`、`tts:minimax-native-ws.content`、`tts:minimax-native-cn-ws.content`，Pilot 8→12），issuer=`minimax-global`/`minimax-cn`、独立 apiProduct、authScheme=`bearer`、Regions `global/us-west` 与 `cn/cn-north`、账号类型 `payg/subscription`、4 个已确认 Endpoint Profile；新增 Bidi 非 Pilot/未实现条目；Global clone 保持既有非 Pilot 实现，其余 clone/design/management 未实现未确认<br>• **隔离与策略**：`policy.js` 按 Region 校验 `hostByRegion` Host、`workspaceDeclaredMustMatch`、HTTP 仅接受一致 GroupId/WS 拒绝 workspaceId；`coordinator.js` 的 `evaluationContext` 按 Region 派生 Host（修复 us-west/cn-north 误报）；GroupId 非必需 Scope 且不向 WS 发送；未知键类型失败关闭；跨区/跨 issuer/跨产品默认不共享，仅显式产品确认 + Policy 通过时逐能力授权<br>• **服务接入**：`online-tts-service.js` 新增 4 Provider Pilot 映射（引擎列表 11 项），HTTP 整段响应与 WS 流式元数据准确区分；租约先于读密钥、超时受剩余预算约束、成功/失败/取消均释放；WS 取消关闭 socket；Pilot 拒绝明文 apiKey；旧槽兼容且不自动迁移；显式有效引用失败关闭不回退旧槽<br>• **测试**：专项 16/16；目标回退 6 文件 102/102；广泛回退 38 文件 557 通过/1 既有无关失败（`ai-voice-cleanup.test.js:237` 静态正则与既有 main.js 不一致）；既有基线 `store.test.js` 23（ABI）、`voice-engine-pages.test.js` 1 不变；`node --check` 通过<br>• **边界**：未调用真实 MiniMax API、未读取/导出/修改真实凭据或运行数据、未修改 XTTS-v2/Phase 1/2A/2B 行为、未实现 Phase 2C2/2D、未执行 Git 写操作、未调用 M4/子 Agent<br>• **报告**：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ai-capability-registry-phase2c1-minimax-integration--ARC-COLLAB-20261228-0016.md` | `ARC-COLLAB-20261228-0016` |
| **T-0u** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2B-ALIYUN-DASHSCOPE-INTEGRATION-001` Phase 2B 阿里云 DashScope / Qwen TTS 与 CosyVoice 接入 AI Capability Registry | ✅ **完成**（未提交/未推送；已停止，不启动 Phase 2C/2D）<br>★ **Catalog**：新增 `tts:aliyun-qwen.content`、`tts:aliyun-cosyvoice.content` 两个 Pilot（Pilot 共 8 项），补齐 issuer=`aliyun-bailian`/apiProduct/authScheme=`bearer`/region+workspace 要求/已确认 `endpointProfile`；另为 Qwen/CosyVoice 克隆、声音设计、声音管理分别建模 6 个非 Pilot、未实现、未确认能力（唯一产品/消费者、`officialAvailability.status='unverified'`、`endpointProfile.confirmed=false`）<br>★ **隔离**：凭据创建/绑定/解析强制 Region+Workspace+API Product 精确隔离；跨 Region/Workspace/Product 失败关闭；Qwen↔CosyVoice 默认不共享，仅显式双产品确认 + Policy 通过时逐能力授权；不从模型名推断能力<br>★ **兼容**：保留旧阿里云槽位与配置读取，不自动迁移/不自动创建 ConsumerBinding；显式有效 `credentialRef` 为权威来源，畸形/缺失/撤销/Scope 不匹配失败关闭且不回退旧槽；无引用保持旧路径；`saveProvider` 对 Pilot 拒绝明文 `apiKey`（`secure_input_required`）<br>★ **安全**：Resolver 策略预检→租约→读密钥顺序不变；超时受剩余租约预算约束；成功/失败 `finally` 释放租约；密钥不进入 Renderer/返回值/日志/JSON<br>★ **测试**：专项 11/11；AI/语音定向回归 18 文件 298/298；扩展语音回归 14 文件 134/134；语音引擎/Store 批次 237 通过/24 既有失败（`store.test.js` 23 项 better-sqlite3 ABI 135 vs 137 + `voice-engine-pages.test.js` 1 项既有 step=14 占位断言）；`node --check` 全通过<br>★ **边界**：未调用真实阿里云 API、未读取/导出/修改真实凭据或运行数据、未修改 XTTS-v2/Phase 1/Phase 2A 行为、未实现 Phase 2C/2D、未执行 Git 写操作、未调用 M4/子 Agent<br>★ **报告**：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ai-capability-registry-phase2b-aliyun-dashscope-integration--ARC-COLLAB-20261228-0015.md` | `ARC-COLLAB-20261228-0015` |
| **T-0t** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2A-DEEPSEEK-INTEGRATION-001` Phase 2A DeepSeek LLM/TTS 接入 AI Capability Registry | ✅ **完成**（未提交/未推送；已停止，不启动 Phase 2B）<br>★ **Catalog**：`llm:deepseek.chat` / `tts:deepseek.content` 纳入 Pilot（Pilot 共 6 项），补齐 issuer/apiProduct/authAdapter/models/voices/endpointHosts/regions/implementationNotes/pilot/reusable/officialAvailability；新增 `listApiProductsForIssuer`<br>★ **Registry/Policy**：单产品凭据与显式确认双产品凭据；跨能力须 issuer/apiProduct/Scope/Policy/显式确认/有效状态同时满足；单产品跨用拒绝；`otherBindings` 与 scope 完整性校验；Scope 变化递增 revision 并失效旧验证；不自动迁移或合并旧槽<br>★ **LLM/TTS**：有效 `credentialRef` 走 Resolver+租约+预算超时与失败关闭，不回退旧槽；无引用保持旧路径；TTS 新增 64 KiB 请求体校验、PCM Accept `audio/pcm`、声明仅 HTTP 整段；默认 URL/model 统一为 `https://api.deepseek.com` / `deepseek-flash`（不覆盖已保存配置）<br>★ **测试**：专项 18/18；AI/语音定向 7 文件 118/118；扩展回归 24 文件 420/420；`node --check` 全通过；既有 `store.test.js` 3 通过/23 失败为 better-sqlite3 ABI 135 vs 137 环境基线<br>★ **边界**：未调用真实 API、未读取/修改真实凭据或运行数据、未执行 Git 写操作、未调用 M4/子 Agent、未启动 Phase 2B<br>★ **报告**：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ai-capability-registry-phase2a-deepseek-integration--ARC-COLLAB-20261228-0014.md` | `ARC-COLLAB-20261228-0014` |
| **T-0s** | `ROKIT-AI-CAPABILITY-REGISTRY-PHASE1-IMPLEMENTATION-001` AI Capability Registry 与 Credential Reference Phase 1 实施（OpenAI/Gemini 显式凭据复用试点） | ✅ **完成**（未提交/未推送；已停止，不启动 Phase 2）<br>★ **核心**：`electron/ai/` 10 模块（Capability Catalog、Credential Registry、OS Secret Store、Lease Manager、Policy/Resolver/AuthAdapter、Error Classifier、Coordinator、Service）；`ai_credential_*` 非敏感元数据表与统一操作表；BEGIN IMMEDIATE、有效租约 `status='active' AND expires_at > txNow`、续期过期不可复活、Delete/Revoke/Rotate 并发恢复<br>★ **安全**：已有密钥仅 OS 凭据管理器；SQLite/配置/消费者仅非敏感元数据或 `credentialRef`；Renderer/preload 无读取密钥 API；新密钥仅 `ai-credential:secret-input`（白名单/确认/写入失败回滚）；11 个窄 IPC + `isTrustedSender` + 输出脱敏；启动不自动迁移旧槽位<br>★ **试点**：仅 OpenAI（`openai`↔`openai-gpt`）与 Gemini（`gemini`↔`google-gemini`）TTS/LLM 显式引用走 Resolver+租约；其他在线 TTS/LLM 保持旧行为，XTTS-v2 独立；设置页新增 AI 凭据动态面板<br>★ **测试**：AI 4 文件 **55/55**（1+17+23+14）；相关回归 20 文件 **298/321**，唯一失败为既有 `store.test.js` better-sqlite3 ABI 环境基线（3/23）；`node --check` 全通过<br>★ **边界**：未调用真实 API、未读取/修改真实凭据或运行数据库、未执行 Git 写操作、未新增 Provider、未启动 Phase 2<br>★ **报告**：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ai-capability-registry-phase1-implementation--ARC-COLLAB-20261228-0009.md` | `ARC-COLLAB-20261228-0009` |
| **T-0p** | `ROKIT-AI-BASIC-CONNECTION-AND-CHAT-001` AI 配置持久化/真实连接测试/AI 问答接通 | ✅ **完成**（未提交/未推送；待用户实机确认）<br>★ **配置**：`settings.provider` 纳入持久化（保留 v14，防御性补列）；`settings:get/save` 剥离 `api_key`；`saveCfg` await 保存并显示真实失败；Key 留空保留、输入替换、点击徽章确认后显式清除；启动并行恢复 provider/base/model/hasApiKey，历史缺 provider 按 Base URL 推断<br>★ **凭据**：API Key 统一走 keytar；keytar 失败时 `secrets:set-api-key` 返回失败且保留 SQLite 历史明文、`migratePlaintextApiKey` 不清库；显式 clear 同时清两处<br>★ **连接/问答**：`testCfg` 真实调用 `window.api.generate` 并校验非空字符串、分类提示、移除延时假成功；`sendChatMsg` 接通 `llm:generate → electron/llm.js`，支持多轮 `chatContext`（仅成功回复入上下文）、加载与防重复、失败保留输入可重试、`/clear` 清空对话与上下文并隔离迟到响应、斜杠命令本地执行、未配置提示<br>★ **测试**：定向 6 文件 150/150；相关回归 7 文件 111/111；`index.html` 2 脚本块语法通过；Electron ABI 独立 SQLite 验证 13/13；`store.test.js` 3 通过/23 失败为既有 better-sqlite3 ABI 135 vs 137 基线；未调用真实 API、未读真实 Key<br>★ **报告**：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ai-basic-connection-and-chat--ARC-COLLAB-20261226-0012.md` | `C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ai-basic-connection-and-chat--ARC-COLLAB-20261226-0012.md` |
| **T-0r** | `ROKIT-AI-COMPATIBILITY-AND-MODEL-IDENTITY-VERIFICATION-001` MiniMax 请求兼容、响应解析、模型身份核验与结果捕获修复 | ✅ **完成**（未提交/未推送；已停止）<br>★ **兼容/解析**：`llm.js` URL 规范化；`MiniMax-M\d` 省略 `temperature`、`max_tokens`→`max_completion_tokens`；其他供应商保持原参数；`chatCompleteDetailed` 返回 request/http/response/identity/error；reasoning 与 content 分离；旧 `chatComplete` 兼容<br>★ **身份核验**：A 一致 / B 不一致 / C 缺 model / D 请求失败 / E 响应结构无法解析；基于请求服务商、Base URL、请求/响应 model、HTTP 状态、响应结构；不采信自称身份；非密码学证明<br>★ **UI/IPC**：`llm:generate` 仍 3 通道，仅 `withMetadata:true` 返回详细结果；设置页 `#cfgModelIdentity` 展示请求/响应模型与 A–E，B 警告不自动换模型<br>★ **结果捕获**：新增 `scripts/llm-result-capture.cjs`（preflight/request/exception 分层、原子写入、脱敏）与 `scripts/verify-llm-real.cjs`（隔离 DB 副本、生产链路、单次请求、自动清理）<br>★ **测试**：定向/相关回归 6 文件 **105/105** 通过；离线无真实凭据/网络；未做真实 Electron 视觉点检<br>★ **真实请求**：预检配置 `https://api.minimax.cn/v1` / `MiniMax-M3.1-Flash` / hasApiKey=true；唯一一次请求 **HTTP 200**，请求/响应 model 均 `MiniMax-M3.1-Flash`，`finish_reason=stop`，回答「连接成功」，`reasoning_content` 长度 66 未冒充回答，身份 **A**，耗时 1448ms；临时工作目录已清理<br>★ **报告**：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ai-compatibility-and-model-identity-verification--ARC-COLLAB-20261226-0015.md` | `ARC-COLLAB-20261226-0015` |
| **T-0q** | `ROKIT-MINIMAX-CHAT-IDENTITY-DIAGNOSIS-001` / `ROKIT-MINIMAX-REAL-REQUEST-VERIFICATION-001` MiniMax 身份诊断与真实请求验证 | ⚠️ **诊断完成；真实请求验证结论 D（响应证据缺失）**<br>★ 诊断：聊天「我是 ChatGPT」仅来自 `choices[0].message.content`，非 Rokit 固定文本/fallback；链路无配置覆盖/模型替换/system prompt；`llm.js` 不读取响应 `model`<br>★ 配置：DB `base_url=https://api.minimax.cn/v1`、`model=MiniMax-M3.1-Flash`、`provider=custom`；`secrets:status` `hasApiKey=true`；未读 Key 明文<br>★ 真实请求：仅一次进入生产链路；预检输出后 result JSON 未捕获，临时目录已清理；任务禁止重试 ⇒ **未取得 HTTP 状态/响应 model/回答内容，归入 D**；**未经用户明确授权不得重试**<br>★ 报告：`C:\AgentHubData\collaboration\reports\full\REPORT-rokit-minimax-chat-identity-diagnosis--ARC-COLLAB-20261226-0013.md`；`...\REPORT-rokit-minimax-real-request-verification--ARC-COLLAB-20261226-0014.md` | 两报告：`ARC-COLLAB-20261226-0013` / `0014` |
| **T-0o** | `ROKIT-ACCOUNT-HOME-ENTRY-REDESIGN-001` 登录/注册/账号信息/退出登录迁移到首页右上角独立账号入口 | ✅ **完成**（未提交/未推送；待用户实机确认）<br>★ **改造**：设置页移除 Rokit 账号 nav/分区；顶栏 `.topbar-right` 在消息铃铛后新增 `#accountBtn`（未登录「登录 / 注册」，已登录头像首字 + 邮箱/账号标识 + 下拉）+ `#accountMenu`（状态/邮箱/ID/注册时间/权限/账号信息/退出）；认证与账号资料迁入独立 `#accountModal`，复用全部 `cfgAccount*` 认证/IPC/验证码逻辑；设置关闭按钮 no-drag 与全宽 fixed 顶栏保留<br>★ **交互**：登录/注册 tab 切换、验证码、输入校验与错误提示、成功反馈、重启恢复、退出后恢复未登录且本地作品/向导可用；账号菜单/弹窗均显式 `-webkit-app-region:no-drag`；顶栏紧凑布局使默认 1080 高度 79px、780 窄窗两行 123px 不溢出<br>★ **测试**：新增 `tests/account-home-entry.test.js` 14/14；`account-ipc-security` 更新至 17/17；相关 10 文件 149 通过、`single-instance` 129 通过；全量 **4288 通过 / 66 失败 / 4 skipped / 1 既有错误**（174 文件；较基线 4273 +15、失败不变）<br>★ **隔离真实应用**：真实注册/登录/错误密码/退出、菜单与账号信息、重启恢复、780 窄窗/最大化/还原、顶栏拖动、设置开关与关闭命中、消息中心、退出后本地作品/向导均通过 | `C:\AgentHubData\collaboration\reports\full\REPORT-rokit-account-home-entry-redesign--ARC-COLLAB-20261226-0008.md` |
| **T-0n** | `ROKIT-UI-SETTINGS-CLOSE-REGRESSION-001` 设置页关闭按钮失效回归修复 | ✅ **完成**（未提交/未推送；待用户实机确认）<br>★ **根因**：设置弹窗关闭按钮位于全宽 fixed 顶栏纵向范围内，被 `-webkit-app-region:drag` 原生拖动命中区吞掉真实鼠标事件（`elementFromPoint` 仍返回按钮，`closeSettings` / `closeModal` 事件链完好）<br>★ **修法**：仅新增 `#settingsModal .modal-close{-webkit-app-region:no-drag}`；保留全宽 fixed 顶栏、`--titlebar-h` 与 `syncTitlebarHeight()`，未改其他设置功能/顶部图标/关闭按钮 28×28 命中区<br>★ **测试**：新增 `tests/ui-settings-close-regression.test.js` 3/3；相关 8 文件 200 通过；`single-instance` 129 通过；全量 4273 通过 / 66 失败（基线 4270 / 66 ⇒ 净增 3、0 新回归）<br>★ **隔离真实应用验证**：设置页真实点击「×」两次均完整收到事件并关闭（`show=false/display:none`）；顶栏拖动、滚轮回顶后拖动/顶部按钮/内容按钮命中正常 | `C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ui-settings-close-regression--ARC-COLLAB-20261226-0007.md` |
| **T-0m** | `ROKIT-UI-HIT-TESTING-FIX-001` 顶栏鼠标命中及拖动区域异常 | ✅ **完成**（未提交/未推送；待用户实机确认）<br>★ **根因**：`.topbar` 位于居中 `.shell` 内且 `position:sticky`，Chromium 原生 draggable region 滚动后错位/清空<br>★ **修法**：`.topbar` 改全宽 `position:fixed`，`.shell` 用 `--titlebar-h` 占位，`syncTitlebarHeight()` 随 `resize`/`ResizeObserver` 同步高度；未改按钮/导航/窗口控制/drag 语义<br>★ **测试**：新增 `tests/ui-topbar-hit-region.test.js` 7/7；相关 7 文件 197 通过；`single-instance` 129 通过；全量 4270 通过 / 66 失败（基线 4263 / 66 ⇒ 净增 7、0 新回归）<br>★ **隔离真实应用验证**：滚动/滚轮回顶拖动区稳定、顶栏 10/10 按钮命中、内容控件命中、窄窗两行高度同步、最大化命中 | `C:\AgentHubData\collaboration\reports\full\REPORT-rokit-ui-hit-testing-fix--ARC-COLLAB-20261226-0006.md` |
| **T-0l** | `ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001` 实机测试启动前必要修复（`feedback:list` 通道重名 + 行尾敏感测试 + `.gitattributes`） | ✅ **完成**（`857897d`；**未推送**；平台仓库未改）<br>★ **根因**：阶段 6 的 `feedback:list`（账号反馈工单）与旧版 AI 反馈的同名通道**重复注册** ⇒ Electron 抛「Attempted to register a second handler」⇒ **模块加载期**抛异常退出，窗口永不出现；另有 preload 同名键静默覆盖<br>★ **修法**：旧通道**改名**到 `feedback:legacy-ai:*`（**改名而非删除** —— 保留 store 方法与行为测试覆盖）；阶段 6 的 `message-ipc.js` **修改 0 行**<br>★ **顺带修复**：新增 `.gitattributes`（源码类 `eol=lf`）—— `p02` 用例断言 main.js 某函数**首行逐字不变**，而 `core.autocrlf=true` 使工作区为 CRLF ⇒ 纯 HEAD 检出亦**确定性失败**（属既有问题），转回 LF 即通过<br>★ **测试**：新增 `tests/ipc-channel-uniqueness.test.js` 9/9；受影响套件 161/161；全量 4263 通过 / 66 失败（**逐文件与基线一致，净回归 0**）<br>★ **真实目录启动已验证**：5 进程、`Rokit 已启动，版本 0.1.5`、无 `second handler` / `uncaughtException` / store 错误 | `Reports/ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001-M3-DELIVERY-001.md` |
| **T-0k** | `ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001` 阶段 3～7 集中实机测试准备（环境诊断 + 服务检查 + 账号方案 + **40 项**测试清单 + 三批操作指南） | ✅ **准备完成**（**未执行**实机测试；**未提交**代码；**未推送**）<br>★ **诊断结论**：`-2147483645`（`0x80000003`）= **Chromium 沙箱与提权 High 完整性会话不兼容**（`--no-sandbox` 单独可解；GPU 相关开关全部无效；最小无关主进程同样复现 ⇒ 与项目代码无关）<br>★ **另两个阻塞点**：① 单实例锁 `SingletonLock` 需**符号链接**，本会话该特权不可用（`AllowSymlinkCreate`/`EnableDeveloperMode` 均未设置，且 `AdjustTokenPrivileges` 成功但**不传递给子进程**）② ★ **真实代码缺陷**：`feedback:list` 通道**重复注册** —— **✅ 已由 T-0l 修复**<br>★ **清单计数更正**：阶段 7 报告 §13 写作「35 项」但实际 **30 行** ⇒ 本次补齐遗漏条目后为 **40 项**（验收标准未放宽） | `Reports/ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001.md`（含 40 项清单、三批指南、数据风险、**8 项待决事项**） |
| T-0j | `ROKIT-STAGE7-OPERATIONS-STATISTICS-MANAGEMENT-001` 后台运营统计与管理完善（用户/平台/标签/活动统计 + 审计增强 + 公告 + 版本 + 健康状态 + 统计授权隐私机制） | ✅ 已完成（M3 实施并自验；新增 86 项测试全绿（客户端 25 + 服务端 44 + Admin 17）；全量回归 66 失败 = 66 基线，**0 新增**；端到端闭环验收 32/32 真实 HTTP + 真实 MySQL） | 本次会话交付报告（客户端：`electron/stat-consent.js` + `tag-stats.js` + `stage7-ipc.js`；服务端：`server/src/modules/stats/analytics-service.ts` + `modules/system/`；Admin：`admin/src/views/StatisticsView.vue` 等 5 页） |
| T-0i | `ROKIT-STAGE6-MESSAGE-FEEDBACK-001` 消息通知中心与用户反馈系统（桌面端铃铛 + 三分类消息中心 + 反馈双向沟通 + 服务端 API/MySQL + Admin 管理页） | ✅ 已完成（M3 实施并自验；新增 99 项测试全绿（客户端 50 + 服务端 38 + Admin 11）；全量回归 66 失败 = 66 基线，**0 新增**；端到端闭环验收 28/28 真实 HTTP + 真实 MySQL） | 本次会话交付报告（客户端：`electron/message-*.js` + `renderer-utils/message-center.js`；服务端：`server/src/modules/messages/`；Admin：`admin/src/views/MessagesView.vue` + `FeedbackView.vue`） |
| T-0h | `ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001` 发布成功统计与事件上报（9 发布根成功判定 + 本地事件队列 + 异步上报 + 服务端幂等入库） | ✅ 已完成（M3 实施并自验；新增 69 项测试全绿；全量回归 66 失败 = 66 基线，**0 新增**；独立验收脚本 31/31 + 39/39 真实链路） | 本次会话交付报告（客户端：`electron/publish-event-*.js`；服务端：`server/src/modules/stats/`） |
| T-0g | `ROKIT-STAGE4-PUBLISH-PERMISSION-001` 联网发布权限验证与统一保护（统一闸门 + 9 个发布根全覆盖 + 定时发布重验 + 权限缓存） | ✅ 已完成（M3 实施并自验；新增 189 项测试全绿；全量回归 66 失败 = 66 基线，**0 新增**；独立验收脚本 37/37 + 真实 HTTP 8/8） | 本次会话交付报告（闸门模块：`electron/publish-permission*.js`） |
| T-0f | `ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001` Rokit 账号体系接入桌面端（邮箱注册/验证码/登录/退出、Access+Refresh Token 轮换、单设备会话、账号设置分区） | ✅ 已完成（M3 实施并自验；新增 94 项测试全绿；全量回归 66 失败 = 66 基线，**0 新增**；独立验收脚本 32/32） | 本次会话交付报告（账号模块：`electron/account-*.js` + `renderer-utils/account-panel.js`） |
| T-0e | `ROKIT-ROKIT-SELF-RECORDING-001` 录屏选窗**取消对 Rokit 自身窗口的排除**（可录 Rokit 自身界面） | ✅ 已完成（M3 独立验收通过；录屏相关 111/111；独立脚本 22/22；全量回归 66 失败 = 66 基线，**0 新增**） | 报告 `Reports/ROKIT-ROKIT-SELF-RECORDING-001-M3-IMPLEMENTATION-001.md` |
| T-0d | `ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001` 公众号 AppID/AppSecret **本机加密存储**（safeStorage 主存 + keytar 镜像）+ 移除明文回传 Renderer 的 IPC 通道 | ✅ 已完成（M3 独立验收通过；全量回归 66 失败 = 66 基线，**0 新增**；独立脚本 30/30） | 报告 `Reports/ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001-M3-IMPLEMENTATION-001.md` |
| T-0c | `ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001` 作品删除后**看板联动** + **详情删除状态** + **关联视频安全清理** | ✅ 已完成（M3 独立验收通过；全量回归 66 失败 = 66 基线，**0 新增**） | 任务书 `Reports/ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001-TASKBOOK-001.md`；M3 验收 `Reports/ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001-M3-ACCEPTANCE-001.md`；M4 报告 `C:\AgentHubData\collaboration\reports\full\REPORT-rokit-product-deletion-data-consistency--ARC-COLLAB-20261218-0002.md` |
| T-0b | `ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001`「我的作品」GitHub/YouTube 统计**后台异步获取 + 无感更新** | ✅ 已完成（M3 独立验收通过；全量回归 66 失败 = 66 基线，**0 新增**） | 任务书 `Reports/ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001-TASKBOOK-001.md`；M3 验收 `Reports/ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001-M3-ACCEPTANCE-001.md`；M4 报告 `C:\AgentHubData\collaboration\reports\full\REPORT-rokit-product-metrics-background-refresh--ARC-COLLAB-20261218-0001.md` |
| T-0a | `ROKIT-TARGET-APPLICATION-RECORDING-002` 录屏前**自动激活**用户选定的目标窗口（不需用户手动点击） | ✅ 已完成（M3 独立验收 77/77 通过） | 任务书 `Reports/ROKIT-TARGET-APPLICATION-RECORDING-002-TASKBOOK-001.md`；实施报告 `...-IMPLEMENTATION-001.md`；M3 验收 `Reports/ROKIT-TARGET-APPLICATION-RECORDING-002-M3-ACCEPTANCE-001.md` |
| T-0 | `ROKIT-TARGET-APPLICATION-RECORDING-001` 手动录屏改为录**用户指定的目标窗口**（不再录 Rokit 自身） | ✅ 已完成（M3 独立验收 66/66 通过） | 任务书 `Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-TASKBOOK-001.md`；实施报告 `...-IMPLEMENTATION-001.md`；M3 验收 `Reports/ROKIT-TARGET-APPLICATION-RECORDING-001-M3-ACCEPTANCE-001.md` |
| T-1 | `ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001` 视频清理 UI 合并与精简 | ✅ 已完成（**带验收缺口 A-1：Electron 真机点检未做**，见 §2.1） | `Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-FINAL-REPORT-001.md`（另有 M4 任务书 R1/R2 与实施报告） |
| T-2 | `M3-CONTEXT-EFFICIENCY-AUDIT-001` 上下文消耗审计 | ✅ 已完成 | 报告在会话内交付；结论已固化进 M3 Agent 定义（§4） |
| T-3 | `OPENCODE-M3-M4-COLLABORATION-AND-TASK-ARCHIVE-001` M3/M4 协作机制 + 任务档案制度 | ✅ 已完成 | 数据中心 `collaboration/`：`ARC-COLLAB-20261217-0001`（任务档案）/ `0002`（分配）/ `0004`（通信）/ `0005`（状态）/ `0006`（报告）/ `0007`（审核） |
| T-4 | `ROKIT-MANUAL-CLEANUP-COMPLETION-001` 手动清理（`videos/` + `saved-videos/`） | ✅ 已完成 | `Reports/ROKIT-MANUAL-CLEANUP-COMPLETION-FINAL-REPORT-001.md` |
| T-5 | `ROKIT-CLEANUP-M4-1` 字幕/静帧联动清理 | ✅ 已完成 | `Reports/ROKIT-CLEANUP-M4-1-TASKBOOK-002.md` |
| T-6 | `ROKIT-CLEANUP-M4-4` 引用枚举完整性修复 | ⛔ **已中断**（用户叫停） | `Reports/ROKIT-CLEANUP-M4-4-TASKBOOK-001.md`；恢复前置条件见归档文件 §A-2 |
| T-7 | `ROKIT-CLEANUP-S3` 系列 / P0-2 / P1-1 / P1-2 / GAP-A / C2 | ✅ 已完成（部分遗留） | `Reports/ROKIT-CLEANUP-S3-*.md` 等多份 |
| T-8 | `ROKIT-CLAUDE-PERMISSION-ENV-AUDIT-001` / `-ON-IMPLEMENTATION-001` | ✅ 已完成 | `Reports/ROKIT-CLAUDE-PERMISSION-*.md` |
| T-9 | `ROKIT-CLEANUP-PROGRESS-AUDIT-001` / `ROKIT-CLEANUP-DEV-HANDOVER-REPORT-001` | ✅ 已完成 | `Reports/ROKIT-CLEANUP-*.md` |
| T-10 | 项目目录 vs 数据中心长期规则建立 | ✅ 已完成 | `Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md` §A-1 |
| T-11 | OpenCode 全局 Agent `m3-coordinator` / `m4-programmer` 配置 | ✅ 已完成 | `Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md` §A-3 / §A-4 |

### 明确遗留（需用户裁定或后续维护）

| # | 项 | 归属 |
|---|---|---|
| L-1 | `electron/manual-video-cleanup.js` 与 `tests/manual-video-cleanup.test.js` **仍未被 Git 跟踪**（T-4 遗留） | 待授权提交 |
| L-2 | 数据中心 `migration/` 暂存区 **1447 错误 / 830 告警**（历史迁移载荷缺 front-matter 等）；校验基线即此数，**新增文件 0 错误** | 超出历次任务范围 |
| L-3 | `PRJ-ROKIT` 未登记 → `projects/ROKIT/` 未建立 | 待用户授权 |
| L-4 | `lstat`↔`unlink` 的 TOCTOU 窗口（生产模块已压缩但不声称消除） | 已知设计边界 |
| L-5 | **测试基线：全量 `npx vitest run` 既有失败 = 66 条 / 11 个文件 + 1 unhandled error**（2026-12-18 M3 实测）。其中 `store.test.js` 23 + `store-patch.test.js` 7 为 `better-sqlite3` ABI 135 vs 137（环境问题，**不修**，项目纪律：不重建原生模块）；其余 36 条为 publisher/oauth/scheduler/work-detail 等既有失败（同样非任务引入）。**基线数字此前只记了 23，实际是 66 —— 后续任务比对回归须用 66** | 环境问题 + 既有遗留 |
| **L-18** | ⚠️ **`tests/plan-scheduler.test.js` S6「stop() 之后定时器不再触发任务执行」是既有缺陷（非阶段 5 引入）**（2026-12-24 T-0h 实测确认）。根因：`electron/plan-scheduler.js` 的 `start()` 会**立即执行一次** `scanOnce()`（补上关闭期间到期的任务），而该任务的 `scheduled_at` 在 `start()` 之前就已是到期态 ⇒ `stop()` 之前那次初始扫描已把任务执行掉（`calls=1`）⇒ 断言 `calls===0` 失败 ⇒ 用例 10s 超时。<br>**证据**：`electron/plan-scheduler.js` 在 `c591941`（阶段 4）与当前 HEAD **逐字节相同**；在 `c591941` 的 worktree 上同样复现同一失败；阶段 5 的 4 次完整全量回归中该文件失败数均为 **0**（机器负载较轻时 `scheduled_at` 的时序不同）。 | **范围外，未改**。如需修复：要么 `start()` 的初始扫描不执行「已到期且已停止」的任务，要么调整用例的时序假设。**修它会改动调度器语义（可能影响「关闭期间到期的任务要补上」这一既有设计）⇒ 需用户单独授权** |
| **L-19** | ⚠️ **Electron 启动失败 `-2147483645`（`0x80000003` = STATUS_BREAKPOINT）的根因已定位**（2026-12-25 查明，2026-12-26 修复） | **根因 = Chromium 沙箱与「提权 + High 完整性级别」会话不兼容**（本机会话 `S-1-16-12288` + Administrators）。证据链：① `electron.exe --version`（不启 GUI）同样失败 ⇒ 崩在 Electron 自身初始化；② **最小无关主进程**同样失败 ⇒ 与 Rokit 代码无关；③ `--disable-gpu` / `--disable-software-rasterizer` / `--disable-gpu-sandbox` / `--in-process-gpu` **全部无效**；④ **`--no-sandbox` 单独即可成功**（退出码 0）。<br>★ **另两个阻塞点**：① 单实例锁 `SingletonLock` 需创建**符号链接**，本会话该特权不可用（`AllowSymlinkCreate`/`EnableDeveloperMode` 均未设置；`AdjustTokenPrivileges` 调用成功但**不传递给子进程**）⇒ `main.js:359` 会 `app.exit(0)`；② ★ **真实代码缺陷**：`feedback:list` 通道**重复注册**（旧 `feedback-ipc.js:43` vs 阶段 6 `message-ipc.js:196`）—— **✅ 已于 2026-12-26 修复**（`857897d`：旧通道改名到 `feedback:legacy-ai:*`）。<br>★ **真实目录启动已验证**（2026-12-26）：5 进程、`Rokit 已启动，版本 0.1.5`、无 `second handler` / `uncaughtException`。 | **推荐方案**：用**非提权会话**运行 Electron（一并解决沙箱与符号链接）—— **代码侧已全部就绪**。**详见 `Reports/ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001.md` §2.7 / §9 与 `Reports/ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001-M3-DELIVERY-001.md`** |
| **L-21** | ⚠️ **行尾敏感测试 + `core.autocrlf=true` 的组合会让 `tests/p02-delete-side-fail-open.test.js` O1-T6 确定性失败**（2026-12-26 发现并修复） | 该用例断言 `electron/main.js` 某函数**首行逐字不变**；`core.autocrlf=true` 把工作区 LF 转成 CRLF ⇒ 首行末尾多出 `\r` ⇒ 失败。**已验证**：纯 HEAD 检出同样失败（属**既有**问题，非本次引入）；转回 LF ⇒ 17/17 通过。<br>⇒ **已新增 `.gitattributes`**：源码类文件统一 `eol=lf`，批处理保持 `eol=crlf` ⇒ 后续任何检出都不再出现该类失败，也消除「整文件重写」假差异。 | 已修复（`857897d`）。**新增/修改文件时注意保持 LF**（`git add` 前的编辑工具若产出 CRLF 需转回） |
| **L-20** | ⚠️ **本机存在两个虚拟显示器驱动**：`OrayIddDriver`（向日葵）+ `GameViewer Virtual Display Adapter`，且 `GameViewer` 有 **4 个进程**在运行 | **不是** Electron 启动崩溃的原因（已证明启动与 GPU / 显示器无关），但**可能造成窗口显示异常**（黑屏 / 位置错乱），干扰实机测试的**视觉观察**。建议实机测试前退出 `GameViewer`（方案 C-1）。 | 实机测试前处理；不涉及代码 |
| L-6 | **API 端口由桌面应用动态分配**；绑定登记在 `collaboration/registry/M4-SESSION-BINDING-REGISTRY.json`，端口变化时需更新 | 后续维护 |
| L-7 | **手动录屏目标窗口未做真机验证**（受 H-10 约束全程用假 `desktopCapturer`/`getUserMedia`）；真实桌面下的选择器交互与 `getMediaSourceId()` 匹配需人工冒烟一次 | T-0 遗留 |
| L-8 | 手动录屏**只支持窗口、不支持整屏**（候选 `types:['window']`，沿用 v1.20 约束）；目标窗口**最小化后从窗口列表消失**会判定失效并停止录制（"明确反馈优先"取舍，非"最小化自动暂停"） | T-0 遗留（设计边界） |
| L-9 | **目标窗口自动激活未做真机验证**（假 spawn / 假 desktopCapturer）；真实桌面「picker 关闭 → 激活 → 目标窗口到前台」建议人工冒烟（含最小化场景） | T-0a 遗留 |
| L-10 | **Windows 前台锁定策略**可能拒绝置前台（脚本 `exit 3`）⇒ 明确报错且**不开始录制**（不静默降级）；非 Windows 平台返回 `unsupported-platform` | T-0a 遗留（平台边界） |
| L-11 | **统计推送链路未做 Electron 真机验证**（T-0b）：`webContents.send('works:stats-updated')` → 渲染层 `applyUpdates` 链路仅在 vitest 层验证（真实模块抽取实测通过），未在真实 Electron 运行时点检 | T-0b 遗留 |
| L-12 | **GitHub 统计 TTL（1h）不落库**（存渲染层内存 `w.githubUpdatedAt`）⇒ 每次启动应用后首次进入会拉一次 GitHub；`electron/store.js` 未在授权范围，未新增列 | T-0b 遗留（可接受） |
| L-13 | **YouTube 段未加并发上限**（仅 GitHub 段受 `mapWithConcurrency(…, 3)` 约束）；YouTube 超时被归类为 `network` 而非 `timeout` | T-0b 遗留 |
| L-14 | **公众号旧 keytar 明文槽位（`wechat-app-id`/`wechat-app-secret`/`wechat-thumb-media-id`）迁移后仍保留**（用户决策 D-2）。应用已不再读取（仅主存+镜像双失败时兜底），但副本仍在 OS 凭据管理器内 | 彻底清除需 ~3 行改动，**待用户授权** |
| L-15 | **`electron/douyin-credentials.js` 的 `safeStorage.encryptStringAsync` 在 Electron 36.9.5 下不存在**（见 D-19）⇒ 抖音凭据的保存/加载路径大概率不可用。T-0d 发现，**范围外未改** | 建议另立独立改造任务 |
| L-16 | **录屏控制条窗口仍不可被选为录制目标**（T-0e 用户决策 D-1）。它是 `alwaysOnTop` 悬浮小窗，选它会把控制条录进画面且遮挡内容 | 拦截靠**标题精确匹配** `Recorder Controls`；source id 兜底仅在「自有窗口只有 1 个」时生效（正常运行时自有窗口恒 > 1） |
| L-17 | **录 Rokit 自身时，悬浮控制条可能出现在画面内** | 控制条是独立置顶窗口，属「保留控制条功能」的既有设计，不在 T-0e 范围 |

### ⚠ 未完成验收（**验收缺口**，非"非缺陷"，不可视为已交付）

> ★ **2026-12-25 更新**：A-1～A-8 全部是 **Electron 真机点检**。
> 此前标注为「环境限制（`electron.exe .` 退出码 `-2147483645`）」，现**根因已查明**（见 L-19）：
> **Chromium 沙箱与提权 High 完整性会话不兼容** ⇒ 用**非提权会话**运行即可，
> 另需修复 1 处真实代码缺陷（`feedback:list` 通道重名）。
> ⇒ 全部 A-1～A-8 **统一纳入阶段 3～7 集中实机测试**，
> 清单见 `Reports/ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001.md` §6（**40 项**，逐项标注
> 「自动化已覆盖」与「仍需人工观察确认」）与 §7（三批操作指南）。

| # | 项 | 现状 | 需要什么 |
|---|---|---|---|
| A-1 | **Electron 真机点检**（T-1 视频清理 UI 合并） | ⏸ **待执行**（环境项已可解决，见 L-19）。UI 逻辑已用 DOM stub 实跑验证（`m3-verify-ui-consolidation.cjs` 72 项 + `m3-verify-ui-e2e.cjs` 48 项 + `m3-verify-open-folder.cjs` 27 项全绿），但**未在真实 Electron 运行时点检**页面观感与按钮布局 | 需在真机运行 Rokit → 设置 → 视频缓存管理，确认：① 恰好 1 个「清理」按钮、② 恰好 2 个「打开文件夹」按钮、③ 两个按钮打开的目录正确、④ 二次确认与进度/结果展示正常。**验收依据见 `Reports/ROKIT-VIDEO-CLEANUP-UI-CONSOLIDATION-001-FINAL-REPORT-001.md` 的 N-2 与 §8 遗留项** |
| A-2 | **Electron 真机点检**（T-0b 统计后台异步推送） | ⏸ **待执行**（环境项已可解决）。异步链路已用真实模块抽取 + DOM stub 实跑验证（M3 自写 `m3-verify-stats-e2e.js` 7 组全绿：1ms 返回 / 推送更新 / 失败保留历史 / 乱序不串位 / 离页只更 state / TTL 生效 / force 绕过），但**未在真实 Electron 运行时点检** `webContents.send` 推送链路 | 需在真机运行 Rokit →「我的作品」，确认：① 页面**立即**可用（不卡顿）、② 刷新期间卡片**仍可点击**（原 `pointer-events:none` 缺陷已修）、③ Star/下载/播放数字在后台完成后**无感自动更新**、④ 无 GitHub 链接的作品显示 `—` 而非 `0`。**验收依据见 `Reports/ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001-M3-ACCEPTANCE-001.md` §8 L-1** |

> **说明**：A-1 是 T-1 的**验收缺口**，不等于 T-1 未完成 —— T-1 的代码与自动化验收均已完成并交付，仅缺真机人工确认。

| A-3 | **Electron 真机点检**（T-0d 公众号凭据加密存储） | ⏸ **待执行**（环境项已可解决，见 L-19）。代码与自动化验收全部完成（单元 27 + 集成 9 + IPC 28 + 往返 12 + 契约守卫 4 + 独立脚本 30/30；微信相关 294 例全绿；全量回归 66 失败 = 66 基线）。但**未在真实 Electron 运行时**验证 `safeStorage.isEncryptionAvailable()` 实际返回值与设置页观感 | 需在真机运行 Rokit → 设置 → 公众号草稿，确认：① 三个「已配置」徽章正确显示、② 三个输入框为空（不回显）、③ 保存后提示正确、④ 清除后徽章复位、⑤「测试连接」可用。**依据见 `Reports/ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001-M3-IMPLEMENTATION-001.md` §11 L-1** |
| A-4 | **Electron 真机点检**（T-0e 录屏可选 Rokit 自身） | ⏸ **待执行**（环境项已可解决，见 L-19）。代码与自动化验收全部完成（录屏相关 111/111 + 独立脚本 22/22；全量回归 66 失败 = 66 基线）。但**未在真实 Electron 运行时**点检录屏选窗列表 | 需在真机运行 Rokit → 手动录屏 → 选窗，确认：① 列表中**能看到** Rokit 主窗口、② 选中后能正常录制 Rokit 界面、③ **选不到**录屏控制条、④ 选其它软件仍正常、⑤ 停止与保存正常。**依据见 `Reports/ROKIT-ROKIT-SELF-RECORDING-001-M3-IMPLEMENTATION-001.md` §8 L-1** |
| **A-5** | **Electron 真机点检**（T-0f Rokit 账号接入） | ❌ **未完成（环境限制，非代码问题）**。代码 + 自动化验收全部完成：新增 **94 项**测试（单元 + DOM stub + **真实 HTTP** 集成）+ 独立验收脚本 **32/32**；全量回归 66 失败 = 66 基线，**0 新增**。但**未能在真实 Electron 运行时**点检账号界面 —— 本机 `electron.exe .` 退出码 `-2147483645`；**把本次改动全部 stash 掉后仍然同样失败**（已实测复现）⇒ 纯环境问题 | 需在真机运行 Rokit → 设置 → Rokit 账号，确认：① 未登录时显示「未登录」+ 登录/注册表单、② 注册能拿到验证码并注册成功、③ 登录后显示邮箱/ID/权限、④ 退出后回到未登录、⑤ 设置页**其它分区不受影响**、⑥ 账号服务未启动时本地创作/作品/素材照常可用、⑦ 重启应用后登录状态恢复 |
| **A-5** | **Electron 真机点检**（T-0f Rokit 账号接入） | ⏸ **待执行**（环境项已可解决，见 L-19）。代码 + 自动化验收全部完成：新增 **94 项**测试（单元 + DOM stub + **真实 HTTP** 集成）+ 独立验收脚本 **32/32**；全量回归 66 失败 = 66 基线，**0 新增**。但**未能在真实 Electron 运行时**点检账号界面 | 需在真机运行 Rokit → 设置 → Rokit 账号，确认：① 未登录时显示「未登录」+ 登录/注册表单、② 注册能拿到验证码并注册成功、③ 登录后显示邮箱/ID/权限、④ 退出后回到未登录、⑤ 设置页**其它分区不受影响**、⑥ 账号服务未启动时本地创作/作品/素材照常可用、⑦ 重启应用后登录状态恢复 | 纳入**阶段 3～7 集中实机测试**（准备报告 §6 第一批 S3-1～S3-7） |
| **A-6** | **Electron 真机点检**（T-0g 联网发布权限验证） | ⏸ **待执行**（环境项已可解决，见 L-19）。代码 + 自动化验收全部完成：新增 **189 项**测试（单元 + **静态源码接线守卫** + 真实 HTTP 集成）+ 独立验收脚本 **37/37** + 真实 HTTP 闭环 **8/8**；全量回归 66 失败 = 66 基线，**0 新增**，失败分布逐文件一致。**静态守卫已逐个证明 9 个发布根 + 各 IPC 都在执行前接入闸门**（`tests/publish-permission-wiring.test.js`）。但**未能在真实 Electron 运行时**点检：① 账号服务未启动时点击发布 → 应被拒绝并提示；② 未登录点击发布 → 应提示先登录；③ 有权限 → 应正常发布；④ 管理员后台撤销该平台权限 → 客户端最迟 60 秒内被拒 | 需在真机运行 Rokit → 设置 → Rokit 账号登录 → 触发发布，观察拒绝提示与「本地功能仍可用」；并在 `rokit-platform` 后台禁用该账号后复测。**纳入阶段 3～7 集中实机测试**（准备报告 §6 第一批 S4-1～S4-4） |
| **A-7** | **Electron 真机点检**（T-0h 发布成功统计与事件上报） | ⏸ **待执行**（原标「环境限制未完成」；根因已查明见 L-19，环境项已可解决）。代码 + 自动化验收全部完成：新增 **69 项**测试（单元 36 + **静态接线守卫 24** + **真实 HTTP 端到端 9**）+ 独立验收脚本 **31/31（存储层）** + **39/39（全链路：真实 HTTP + 真实 MySQL + 真实 SQLite）**；全量回归 **阶段 5 净回归 = 0 条**。**接线守卫已逐个证明 9 个发布根的成功判定与事件接线正确**（含「草稿 / 群发已受理 **不**统计」）。待实机点检：① 真机发布一次 → 服务端 `publish_events` 表出现一行；② 断网发布 → 事件留在本地队列、重启后仍在；③ 恢复网络 → 自动补传；④ 退出登录 → 暂停上传但事件不丢 | 纳入**阶段 3～7 集中实机测试**（清单见 `Reports/ROKIT-STAGE3-7-REAL-DEVICE-TEST-PREPARATION-001.md` §6 第二批 S5-1～S5-6） |
| **A-8** | **Electron 真机点检**（T-0j 后台运营统计与管理完善） | ⏸ **待执行**（原标「环境限制未完成」；根因已查明见 L-19）。代码 + 自动化验收全部完成：新增 **86 项**测试（客户端 25 + 服务端 44 + Admin 17）+ 端到端闭环验收 **32/32**（真实 HTTP + 真实 MySQL）；全量回归 **阶段 7 净回归 = 0 条**。待实机点检：① 设置 → 统计与隐私：两个开关 + 明确告知文案；② 关闭授权 → 重新打开 → 状态保持；③ 查询最新客户端版本 → 显示版本号 / 强制更新标记；④ 后台四个统计 Tab / 审计页 / 公告页 / 版本页 / 服务状态页的实际渲染 | 纳入**阶段 3～7 集中实机测试**（清单见准备报告 §6 第三批 S7-1～S7-14） |

---

## 3. 已完成任务报告索引

**查找顺序**：先读本文件 → 按任务号找下表报告 → 必要时再查 `C:\AgentHubData`。

| 位置 | 内容 |
|---|---|
| `Reports/` | 项目内执行报告、审计报告、任务书（**唯一权威正文**，尚未迁入数据中心） |
| `Reports/ROKIT-CHECKPOINT-HISTORY-ARCHIVE-001.md` | 本检查点历史章节的**原文存档**（T-10 / T-11 / T-6 等无独立报告者；2026-12-17 复核追加了 §B-1~B-3） |
| `C:\AgentHubData\collaboration/` | T-3 的 6 份协作档案 + 会话绑定登记表 + 运行期工具 `system/tools/m4-session-client.cjs` |
| `C:\AgentHubData\projects/registry/PROJECT-REGISTRY.json` | 项目登记（**Rokit 未登记**） |
| `C:\AgentHubData\system/specs/SPEC-0{0,1,2,3,7}.md` | 数据中心布局 / 命名 / 项目档案 / 协作记录 / 多 Agent 访问规范 |

**接手本项目时的资料查阅顺序**（`AGENTS.md` §4）：项目 `AGENTS.md` + 本检查点 → `PROJECT-REGISTRY.json` → 项目档案 → 报告索引 → **定向**读取。

---

## 4. 关键技术决策（影响后续实现，勿推翻）

| # | 决策 | 影响 |
|---|---|---|
| D-1 | 视频清理**唯一入口** = 设置页「视频缓存管理」（`cfg-sec-cache`）；只有 **1 个**清理按钮 + **2 个**文件夹按钮（`videos/`、`saved-videos/`）；**无**「字幕与静帧孤儿文件」分区（该分区本就没有独立目录） | 改动 UI 勿重新引入第三个分区或多个清理按钮 |
| D-2 | 手动清理走**独立模块** `electron/manual-video-cleanup.js`（`savedVideos`/`retainedVideos` 两组），**与** `video-cache-cleanup.js`（temp 目录）**完全独立** | 两套机制目录/正则/删除内核/IPC/token 各自一套，勿合并 |
| D-3 | 身份保护 fail-closed：`saved-videos/` 需 `savedVideo:` 标记 + 指纹一致；`videos/` 需 `.meta.json` sidecar + 命名白名单 | 缺任一 ⇒ 受保护，不可删 |
| D-4 | 引用保护**反向判定**：只认"明确确认有引用"为阻断；查询失败 ⇒ 受保护 | `sourcesComplete` 恒 false 时**不可**据此放行 |
| D-5 | 删除一律 token 化：renderer 只提交主进程发放的一次性 token，**绝不**传路径 | 任何"前端算好路径再删"的做法都是回归 |
| D-6 | 清理范围硬边界：仅 `videos/` + `saved-videos/`；`work-videos/`、`temp/**`、`unlinked-videos/`（不存在）一律不纳入 | |
| D-7 | 自动清理与手动清理**分离**，不互相调用；`video-temp-cleanup.js` 依赖保持独立 | |
| D-8 | M3 → M4 **默认用独立 M4 顶层主会话**（非内部子智能体），经 OpenCode 本机 HTTP API 派发 | 规则已固化进 `m3-coordinator.md` |
| D-9 | 任务档案统一走 `SPEC-01` 的 `TSK/ASG/STC/MSG/RVW/ISS/ARC` ID 体系，**不另创体系** | |
| D-10 | 三层归属：源码/配置/测试/正式技术文档 → 项目内；任务档案/协作记录 → 数据中心；过渡产物 → 临时目录 | |
| D-11 | **手动录屏的捕获目标 = 用户选定的目标窗口**，绝不可默认/兜底为 Rokit 主窗口。产品定位：Rokit 是宣传工具，录的是用户的产品而非 Rokit 自身界面 | 影响 `index.html` `__manualOpenCaptureStream()`；既有 `isRokitWindow` 硬过滤是根因 |
| **D-11b** | ★ **T-0e 修订 D-11**：手动录屏**允许**用户主动选择 Rokit 自身窗口作为录制目标 | 「不可默认/兜底为 Rokit 主窗口」**仍然成立**（不得静默回退）；但**不得再排除** Rokit 自身窗口。录屏选窗候选**包含** Rokit 自有窗口；**仅排除录屏控制条**（`Recorder Controls`，alwaysOnTop 悬浮小窗，录进去画面不可用）。同时**取消** `/rokit/i` 标题过滤（曾误伤其它软件，如 `rokit-notes.txt`）。见 `electron/main.js` `listTargetCaptureSources()` + `electron/target-window-activate.js` `isRecorderControlsSourceId()` |
| D-12 | **复用既有选窗机制**（`electron/capture-picker.html` + `main.js` `chooseCaptureSource()`），不重复建设选窗 UI | 既有选择器此前只接在 `setDisplayMediaRequestHandler`（AI demo 路径）上 |
| D-13 | `getDisplayMedia` 路径**保持禁用**（既有测试 `video-fps-cap` / `manual-recorder` 断言禁止） | 手动录屏继续走 `getUserMedia` + `chromeMediaSourceId` |
| D-14 | **Electron source id 格式 = `window:XX:YY`，`XX` 就是原生 Win32 HWND**（Electron 官方 `DesktopCapturerSource` 文档原文）。⇒ 可从 `source.id` 解析 HWND，把 Electron 捕获源对应到 Win32 窗口 | T-0a 激活目标窗口的基础；`YY=1` 是当前进程（Rokit 自身），`YY=0` 是外部进程 |
| D-15 | **激活外部应用窗口必须走 Win32**（`SetForegroundWindow`），`BrowserWindow.focus()`/`moveTop()` 对非 Electron 窗口无效 | T-0a 不可用 Electron 原生聚焦 |
| D-16 | 外部窗口激活的**技术路线 = PowerShell + `Add-Type` + `user32.dll`**（与既有 `electron/oauth.js` 的 `focusNewestBrowserWindow()` 同款）；**不引入 ffi/koffi 等新依赖** | 已被本机实测验证（可见窗口几何不变；最小化窗口需 `ShowWindow(SW_RESTORE)`） |
| D-17 | **前台激活 ≠ 永久置顶**：不得对目标软件设置任何置顶属性，也不得用 `SetWindowPos` 改其几何 | 任务书 F-2 / F-3 |
| D-18 | **公众号凭据 = safeStorage 主存（`settings_kv` 的 `wechat_credentials` 行，密文）+ keytar 密文镜像（`wechat-credentials-blob`）**；解密**只在 Main 内** | Renderer 只能 status/save/clear；`wechat:credentials-load` 与 preload 的 `wechatCredentialsLoad` **已整体移除**（曾把明文回传渲染层） |
| D-18b | **AppSecret 输入框必须始终 `type="password"`**（不提供明文显示/隐藏切换）；已配置时输入框留空 + 「已配置」徽章 + 「如需修改请重新输入」提示；保存后立即清空；空值 = 保留原凭据 | AppID / 封面素材 ID 仍为 `type="text"`（非密钥）。禁止任何代码把已存 AppSecret 写回 DOM / 页面状态 / IPC 返回值 |
| D-19 | **Electron 36.9.5 的 `safeStorage` 只有**同步** `encryptString`/`decryptString`**，**没有** `encryptStringAsync`/`decryptStringAsync`** | `electron/douyin-credentials.js` 用的正是后者 ⇒ **该模块在本 Electron 下大概率不可用**（既有缺陷，范围外未改）；新增 `tests/safestorage-api-contract.test.js` 守卫，防 Electron 升级后静默崩溃 |
| D-20 | 公众号凭据**迁移**顺序固定为「先写密文 → 再解密验证 → 才算成功」；失败时**旧明文槽位原样保留**；迁移后**保留**旧槽位（用户决策） | 幂等：已有可用密文 ⇒ `already-migrated`，不覆盖用户后来改过的值 |
| **D-21** | ★ **发布成功统计事件 = Main 管理**：Renderer 只能经 `publish-event:report-success` **告知**成功，**不能**创建 / 修改 / 确认事件；用户 ID **只**由 Main 从有效会话确定 | 事件队列**不注册任何 IPC 通道**；preload 只暴露「上报」与「队列概览」两个通道 |
| **D-22** | ★ **避免重复计数是接线硬约束**：渲染层可观察的发布路径**统一**由 `markPub(status:'ok')` 落库后统一上报；Main 侧**只在渲染层不可见时**（首秀计划执行器直接调用发布函数，即调用方显式传了 `correlationKey`）才发事件 | 首秀计划的 GitHub 任务会依次走 `githubPutVideo` → `githubPublishPages` → `githubPutFile` **三个** Main 发布根，但它们是**同一次**逻辑发布 ⇒ 三处共用同一 `correlationKey`（任务 `pub_key`）⇒ 只产生一个事件 |
| **D-23** | ★ **关联键 → 事件 ID 确定性派生**（`'evt_c_' + sha256(key).slice(0,32)`） | 同一次逻辑发布即使被重复执行（应用重启 / 任务重跑），派生出的 `event_id` 相同 ⇒ 本地主键 + 服务端 `(user_id,event_id)` 唯一索引**双重**挡住重复计数 |
| **D-24** | ★ **公众号草稿 / 群发「已受理」都不算发布成功**：`wechat:draft-create`（草稿箱）、`wechat:publish`（`status:'publishing'` 仅受理）、`wechat:publish-video`（同）**一律不产生事件**；只有 `wechat:publish-status` 轮询到 `publish_status === 0` 才算 | 公众号群发成功由渲染层 `manualCheckStatus` 判定后走 `markPub` 上报（Main 侧**不**再发事件，否则会统计两次） |
| **D-25** | ★ **`account-session.onStatusChange` 改为多监听器**（原为单槽位，后注册覆盖先注册） | 阶段 5 要注册「统计上传启停」监听器；沿用单槽位会冲掉阶段 3 的「转发状态给 Renderer」监听器 ⇒ 账号面板不再刷新状态（真实回归，已修） |
| **D-26** | ★ **统计链路的一切异常都必须被吞掉**：队列写入 / 上报 / 服务端故障**绝不**上抛、**绝不**改写发布结果 | 作品已发布成功时，即使事件写入或上传失败，用户看到的仍是「发布成功」，**不得**提示失败、**不得**自动重发作品 |
| **D-27** | ★ **消息与反馈的事件由 Main 创建，Renderer 只能「告知」**（阶段 6）：Renderer 走 `message:*` / `feedback:*` 受约束 IPC，**拿不到** Token、**不能**直接读写本地缓存表 | 与阶段 5 的 D-21 同一口径；用户隔离由服务端按会话用户强制执行 |
| **D-28** | ★ **消息本地缓存按 user_id 分区**（阶段 6）：`cached_messages` / `cached_feedback_tickets` / `cached_feedback_messages` 三张表都带 `user_id` 主键分量 | 退出登录 / 换账号只清**自己**那份（`messageService.pause` 内调用 `store.clearMessageCache(uid)`）⇒ 绝不跨账号串数据 |
| **D-29** | ★ **「已读」用 `message_recipients.read_at` 行内字段表达，不另建 `message_reads` 表**（偏离基线 §11 表清单，已在交付报告记录理由） | 一条通知对一个用户只有一行投递记录；另建读记录表会产生「读记录与投递记录不一致」的双写问题 |
| **D-30** | ★ **客服管理员**只有 `admin.feedback.read/write` + `admin.users.read` + `admin.sessions.read`；**没有** `admin.messages.*`（不能发公告），**也没有** `admin.users.write` / `admin.permissions.write` | 基线 §10.4：客服负责「查看反馈、回复用户、处理工单」，运营负责「公告和消息管理」；任务明确禁止因实现方便而扩大客服的账号权限管理能力 |
| **D-31** | ★ **统计授权默认关闭**（阶段 7 / D-08 / D-09）：无 `user_stat_consents` 记录即**未授权**；标签事件**未授权一律 403**（服务端强制校验，客户端本地判断只是第二道保险） | 关闭标签统计 ⇒ **一并清除**该用户已上传的标签事件（用户有权要求不再保留） |
| **D-32** | ★ **平台发布统计直接读阶段 5 的 `publish_events` 表**，不重新实现采集、不做二次成功判定 | 该表只在**真实发布成功**时才有行（草稿不算、已受理不算、人工操作不算）⇒ 统计天然符合阶段 5 的判定规则；去重由 `UNIQUE(user_id,event_id)` 保证 |
| **D-33** | ★ **系统公告复用阶段 6 的消息投递机制**：`system_announcements` 是管理态；发布时建一条 `system_messages` 并调用 `publishSystemMessage` ⇒ 用户端**现有消息中心**即可看到 | 撤回 ⇒ `system_messages.status='withdrawn'` ⇒ 用户端列表（只查 `published`）自动不再显示；重复发布 ⇒ `alreadyPublished`，**不重复物化**投递记录 |
| **D-34** | ★ **阶段 7 的统计 / 公告 / 版本 / 系统状态权限全部划归运营侧**，客服**不获得**任何一项 | 基线 §10.4：运营管理员负责「用户、统计、公告和消息管理」 |
| **D-35** | ★ **审计记录只读**：阶段 7 **不提供**任何修改 / 删除审计记录的接口；审计由**服务端**生成（`writeAdminAudit`），不依赖 Renderer 上报 | 审计内容不含密码 / Token / 密钥 / 作品内容 / 文件路径 |
| **D-36** | ★ **Rokit 账号入口独立于设置页**（T-0o）：设置页不再含 Rokit 登录/注册/退出/账号分区；认证与资料弹窗为独立 `#accountModal`（保留 `cfgAccount*` id 与既有认证逻辑），账号菜单/弹窗必须显式 `-webkit-app-region:no-drag` | 保留 Token/会话仅 Main 管理、Renderer 仅走 preload 白名单；退出不删除本地作品/素材/发布记录 |
| **D-37** | ★ **顶栏紧凑布局**（T-0o）：`.brand .name small` 隐藏、缩小 `gap`、导航按钮 `min-width:70px`、账号标签截断；**禁止对顶栏元素加 `display:none`**（`ui-topbar-hit-region.test.js` 守卫）；窄窗允许两行并同步 `--titlebar-h` | 默认 1080 顶栏 79px、780 窄窗 123px；铃铛保持在设置后、一级导航 4 个不变 |

---

## 5. 重要约束与授权边界（**硬约束，违反即需用户重新授权**）

| # | 约束 |
|---|---|
| C-1 | **授权边界是硬约束**：删除真实用户数据、批量清理生产数据、正式发布、Git 提交/推送/历史破坏性操作 ⇒ 需**单独确认** |
| C-2 | **Git**：当前一律**不提交 / 不推送 / 不 stash / 不 checkout / 不 reset**（用户明令） |
| C-3 | **不自动恢复历史任务**：新会话启动后先报告运行中与未完成任务，等用户决定；历史任务、检查点、待办清单**都不构成自动执行授权**（计划 ≠ 授权） |
| C-4 | 完成用户当前指定任务后**立即停止并汇报**，不自动接续其它历史任务；插入性指令（调研/临时协助）同样要停 |
| C-5 | **不采信自报**：M4 说"已完成/测试通过"不构成证据；用独立命令/脚本复核并给实际数字 |
| C-6 | **回归基线不得减少**：新增用例可以，删除或弱化既有断言不算通过 |
| C-7 | 涉及删除/清理的功能必须有**独立验收脚本**（在 `os.tmpdir()` 隔离目录驱动真实生产模块），不能只靠 UI 断言 |
| C-8 | **不得擅自创建 `projects/ROKIT/`**（Rokit 未在数据中心登记） |

---

## 8. 最近增量（2026-12-26 · ROKIT-AI-PROVIDER-REPAIR-PHASE2-001）

| 项 | 内容 |
|---|---|
| 状态 | ✅ 第二阶段完成并归档（未提交/未推送；未调用 M4） |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-provider-repair-phase2--ARC-COLLAB-20261226-0017.md`（archive_id `ARC-COLLAB-20261226-0017`） |
| 已完成 | 14 个 P0 + 3 个 P1 预设 Base URL / 模型 ID 修复与提示；自定义模型 API 路径、认证方式（Bearer / api-key / 自定义认证 Header / Query Key）、额外请求 Header 安全存储（仅名称入 settings，值入 secrets 槽位 `llm-custom-headers`）、参数策略（max_tokens_field / omit_temperature，保留 MiniMax 适配与 reasoning_effort）、设置页字段与最终请求 URL 预览、错误与日志脱敏 |
| 测试 | 14 个相关测试文件 270 项全部通过；`store.test.js` 23 项因本机 better-sqlite3 ABI（编译 Node 135 vs 当前 Node 137）环境性失败，非本次改动；node --check 与 index.html 脚本编译检查通过 |
| 真实 API | 未取得供应商真实凭据，未执行真实 API 调用；结论为“代码及配置验证通过，真实 API 尚未验证” |
| 未完成 / 后续 | 第三阶段（新增 Gemini / Meta Muse / OpenAI GPT、统一 Adapter 等）需用户另行授权；真实 API 实测待有凭据后执行 |
| 授权边界 | 未执行 Git commit / push / reset / checkout / clean / stash；未修改 `rokit-platform`；既有工作区修改与未跟踪文件保留 |


---

## 9. 最近增量（2026-12-26 · ROKIT-AI-PROVIDER-INTEGRATION-PHASE3A-001）

| 项 | 内容 |
|---|---|
| 状态 | 第三阶段 A 基础接入完成并归档（未提交、未推送；未调用 M4；未开始第三阶段 B） |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-provider-integration-phase3a--ARC-COLLAB-20261226-0018.md`（archive_id `ARC-COLLAB-20261226-0018`） |
| 已完成 | 在 `MODEL_PROVIDERS` 末尾追加 Google Gemini / Meta Muse / OpenAI GPT 三个预设（原 18 个 ID 与顺序不变）；设置页新增预设模型下拉与 Base URL/API 路径/认证方式/配置说明展示；`pickProvider` 同步填入 api_path/auth_type；`llm.js` 扩展 `getModelAdapter` 支持 Meta Muse、OpenAI GPT-6/GPT-5.6、Gemini 4/3.6+ 参数适配；保留 `chatComplete` 契约、第二阶段自定义配置与 MiniMax-M 适配 |
| 测试 | 新增 `tests/providers-phase3a.test.js` 24 项全部通过；18 个定向测试文件合计 320/320 通过；`node --check electron/llm.js` 与 index.html 脚本检查通过。真实供应商 API 测试：未执行 / 未验证（未读取/使用真实 Key） |
| 环境基线 | `store.test.js` / `store-patch.test.js` 33 项中 30 失败，实测 `Store.initError` 为 better-sqlite3 ABI 135 vs 当前 Node 137 不匹配，非本次代码回归；未重编译 |
| 授权边界 | 未执行 Git commit / push / reset / checkout / clean / stash；未修改 `rokit-platform`；未读取/保存真实 API Key；既有工作区修改与未跟踪文件全部保留 |
| 下一步 | 真实 API 实测待有凭据与授权后执行；第三阶段 B（Responses/Native API、工具调用、结构化输出、多模态等）需用户另行授权，当前停止 |


---

## 10. 最近增量（2026-12-27 · ROKIT-VOICE-SYSTEM-AUDIT-001）
| 项 | 内容 |
|---|---|
| 状态 | ✅ 只读核查完成并归档；**未进入开发/迁移**；未提交、未推送；未调用 M4 |
| 报告 | `collaboration/reports/full/REPORT-rokit-voice-system-audit--ARC-COLLAB-20261226-0019.md`（archive_id `ARC-COLLAB-20261226-0019`） |
| 已核查 | 本地 XTTS-v2 调用链（`voice-engine.js` 探测 `/locales`/`/api/tts` 等、`xttsTestGenerate` 参考音频临时 WAV + form POST）；在线 TTS（OpenAI TTS `gpt-4o-mini-tts` / ElevenLabs `eleven_multilingual_v2`，独立 Key 槽位 `openai-tts-api-key`/`elevenlabs-tts-api-key`，独立配置页 `#cfg-sec-voice`）；声音档案 `<userData>/voice-profiles/<profileId>/<versionId>/recording.<ext>` 原始录音版本实现；字幕批量配音/`resolveRefAudio`/`caption-burn.js` 合成；占位引擎 `f5-tts/openvoice/gpt-sovits/cosyvoice`（真实生成 `engine-not-implemented`，后两者占位契约与上游 API 不符）；`_capGenerateVoiceForRow` 单段生成仍走旧本地路径（在线会失败，待修） |
| 关键结论 | 当前源码无“已安装”文案/安装状态持久化；`适配器已实现` 是目录能力标签，非安装检测；换机无法合成高置信原因＝新机无本地 `tts-server`、无旧机声音档案/参考音频（`no-reference-audio`）、无旧机环境且 `voiceEngine`/baseUrl 不持久化；XTTS 探测不验证模型加载且有重复健康请求；旧机路径示例 `C:\AI-Voice-Test\xtts-venv` 硬编码在说明中 |
| 外部核实（2026-12-27，官方页面，未调用 API） | OpenAI：`tts-1`/`tts-1-hd`/`gpt-4o-mini-tts` 已弃用、2027-01-06 关闭，迁移 Realtime `gpt-realtime-2.1-mini`；Custom Voices 录音创建需 Sales 资格/逐字同意录音/≤60s/最多20个、prompt 声音最多100个、不兼容 ZDR。ElevenLabs：IVC 建议1–2分钟、PVC 需 Creator+建议30–180分钟、默认留存且 ZRM 不覆盖克隆样本、Default voices 2026-12-31 到期。Gemini：`gemini-3.8-flash-tts/lite` 需 `v1beta`，支持 Voice Design/Replication（Tier 1+、10–30s 同意音频、store True/False 策略）。Meta Muse 为实时语音到语音，不适合批处理旁白。本地：Qwen3-TTS（Apache-2.0、3s 克隆、1.7B/0.6B）、GPT-SoVITS（bilibili 主仓 MIT、9880 `/tts`、Windows 整合包约4.4–8.4GB）、CosyVoice（Apache-2.0、50000 `/inference_*`、CosyVoice3 约9GB仓库）、Piper（piper1-gpl GPL-3.0、5000 `/synthesize`、中文 medium 约60MB/个、无运行时克隆） |
| 待用户决策 | ElevenLabs 去留；OpenAI 语音是否迁移 Realtime/是否用 Custom Voices；是否纳入 Gemini TTS；本地新引擎优先级与硬件基线；在线克隆上传授权 UI 与供应商 Voice ID 绑定；后续是否允许修改设置页/移除独立 Key 槽位与旧测试断言 |
| 只读声明 | 未修改任何项目源码/配置/测试/依赖；仅追加本检查点 §10 与数据中心归档报告；未执行 Git 写操作；未调用真实供应商 API；未读取/输出/上传真实 Key 或录音；未修改 `rokit-platform`；未调用 M4；未运行测试/启动模型 |
| 下一步 | **无自动下一步**；等待用户对产品方向与待决策项作出授权后再制定实施任务书 |

---

## 11. 最近增量（2026-12-27 · ROKIT-LOCAL-TTS-AVAILABILITY-DETECTION-001）
| 项 | 内容 |
|---|---|
| 状态 | ✅ 已授权实施完成并归档报告；未提交、未推送；未调用 M4；已停止并等待用户下一步 |
| 报告 | `collaboration/reports/full/REPORT-rokit-local-tts-availability-detection--ARC-COLLAB-20261227-0020.md`（archive_id `ARC-COLLAB-20261227-0020`） |
| 修改文件 | `ai-launch-master/electron/voice-engine.js`（统一 `detectLocalAvailability` + 字段/错误分类/模型状态信号提取 + `xttsProbe` 并发单次探测 + `timeoutMs`）；`electron/main.js`（IPC `voice-engine:detect-local` / `detect-local-all`，无配置日志）；`electron/preload.js`（暴露两个检测 API）；`index.html`（step13 自动检测、选引擎即时复检、可用性视图与标签去误导、`resolveRefAudio`、`_voicePreflightForGeneration`、`_voiceShowBlockedReason`、批量/单段/测试语音生成统一预检、在线隔离）；新增 `tests/voice-engine-local-availability.test.js`（31 用例） |
| 关键实现 | 检测状态：连接 `not_configured/connected/refused/timeout/dns_error/connection_failed`、响应 `ok/auth_required/unknown_service/no_response`、模型 `loaded/not_loaded/unknown`；模型状态只来自服务真实响应信号，无信号一律 `unknown`（绝不因 HTTP 可达/implemented 伪造 loaded）；失败码 `no-baseUrl/service-not-started/connection-timeout/dns-error/connection-failed/unknown-service/auth-required/engine-not-implemented/model-not-loaded`。预检阻断弹窗「重新检测 / 返回引擎选择」，不静默切换；在线只校验 Key/Voice ID，不调用本地检测。本地真实测试生成成功才记录「已通过真实生成验证」。 |
| 测试结果 | 新测试 `voice-engine-local-availability.test.js` 31/31 通过；定向回归 14 文件 **315 passed / 1 failed**（唯一失败为 `voice-engine-pages.test.js` 旧断言 `字幕编辑界面尚未实现`，HEAD 即缺失，既有基线失败与本任务无关）；`node --check` voice-engine/main/preload 通过；index.html 主脚本语法通过（1045882 字符） |
| Mock / 真实范围 | 全部自动化测试使用本机 Node `http.createServer` Mock 替身（含 XTTS 路径、加载/未加载/无信号、挂起超时、非 XTTS 服务、关闭服务）；未启动真实 XTTS 服务/模型、未调用真实在线 API、未做真实 Electron 窗口端到端；真实 Coqui 服务通常无模型状态信号，实际显示「无法确认」并由测试语音生成验证 |
| 保留项 | XTTS-v2 既有探测/合成/参考音频/音源字幕/声音档案/合成流程与 5 本地 + 2 在线引擎目录及端口全部保留；旧 probe 兼容；Qwen3-TTS/GPT-SoVITS/CosyVoice 仅预留统一检测扩展位，未接入未部署 |
| 授权边界 | 仅改 `C:\workspace\rokit` 内文件；未改 `rokit-platform`；未调用 M4；未读取/输出/上传真实 Key/Token/录音；未调用真实在线语音 API；未安装/下载模型；未执行 Git commit/push/reset/checkout/clean/stash；未清理既有无关改动 |
| 未解决 / 限制 | 既有基线测试失败 1 项未修（与本任务无关）；无真实本地服务与真实模型端到端验证；真实服务异常可能因网络错误类型归类为 `connection-failed` 而非 `service-not-started`，但都会阻止生成；检测无持久缓存 |
| 下一步 | **无自动下一步**；已按任务要求汇报并停止，等待用户后续指令 |
---

## 12. 最近增量（2026-12-27 · ROKIT-VOICE-WORKFLOW-UX-DETECTION-002）
| 项 | 内容 |
|---|---|
| 状态 | 已授权实施完成并归档报告；未提交、未推送；未调用 M4；已停止并等待用户下一步 |
| 报告 | `collaboration/reports/full/REPORT-rokit-voice-workflow-ux-detection--ARC-COLLAB-20261227-0021.md`（archive_id `ARC-COLLAB-20261227-0021`） |
| 修改文件 | `ai-launch-master/electron/voice-engine.js`（`detectLocalAvailability` 以 `probeCfg` 传入默认 `baseUrl`）；`ai-launch-master/index.html`（进入方式页前自动检测、方式卡片状态与下一步阻断/重新检测、点击引擎卡片实时复检、用户可读状态映射与底部状态区/详情折叠、在线仅本地配置检测、生成前预检默认地址回退、右键单段统一检测、通用启动命令）；新增 `tests/voice-workflow-ux-detection.test.js`（21 用例）；同步 `tests/voice-engine-local-availability.test.js`、`tests/voice-engine-ui.test.js` |
| 测试结果 | 5 个相关测试文件合计 **169 passed / 0 failed**：新测试 21/21、local-availability 31/31、engine-ui 71/71、online-tts-ui-static 38/38、ai-demo-voice-flow 8/8；`node --check`（voice-engine/main/preload）通过；`index.html` 脚本检查 `scripts 2 bad 0` |
| 真实 XTTS 验证 | 对真实 `127.0.0.1:5002` 调用 `detectLocalAvailability('xtts-v2', {})`：`baseUrl=http://127.0.0.1:5002`、`connectionStatus=connected`、`responseStatus=ok`、`ready=true`、`modelStatus=unknown`、`failureCode=null`，不误报地址未配置/未启动，也不伪称模型已加载 |
| 根因与修复 | 渲染层未保存地址发送空串，且主进程计算默认地址后仍把原始空配置传给 `probe` → 改为传入带默认地址的 `probeCfg`，渲染层按 `saved || cur || defaults.baseUrl` 回退；显式空字符串仍保留 `not_configured` 兼容旧测试 |
| 未真实验证项 | 未做真实 Electron 窗口人工端到端；在线 TTS 仅验证本地配置不联网、不调用真实 API；真实 XTTS 仅验证探测层，未真实合成音频；XTTS 停止/模型未加载分支由 Mock 覆盖 |
| 授权边界 | 仅改 `C:\workspace\rokit` 内文件；未改 `rokit-platform`；未调用 M4；未读取/输出真实 Key/Token/录音；未调用真实在线语音 API；未安装/下载模型；未执行 Git commit/push/reset/checkout/clean/stash；未清理既有无关改动 |
| 下一步 | **无自动下一步**；已按任务要求汇报并停止，等待用户后续指示 |

---

## 13. 最近增量（2026-12-27 · ROKIT-VOICE-ENGINE-SELECTION-GUARD-003）
| 项 | 内容 |
|---|---|
| 状态 | 已授权实施完成并归档报告；未提交、未推送；未调用 M4；已停止并等待用户下一指示 |
| 报告 | `collaboration/reports/full/REPORT-rokit-voice-engine-selection-guard--ARC-COLLAB-20261227-0022.md`（archive_id `ARC-COLLAB-20261227-0022`） |
| 修改文件 | `ai-launch-master/index.html`（`_veEngineUnavailableReason` 统一禁选判定；禁用态 CSS 与真实 radio disabled；方式/引擎卡片禁用属性与原因；`voiceEnginePickKind`/`voiceEnginePickEngine`/`_nextBlockedReason`/`voiceEngineNext`/`_voicePreflightForGeneration` 多层守卫；XTTS 状态简化为「服务运行中」/底部「已连接」；`_statusBadge`/`_localPanel` 文案）；新增 `tests/voice-engine-selection-guard.test.js`（20 用例）；同步 `tests/voice-workflow-ux-detection.test.js`、`tests/voice-engine-local-availability.test.js`、`tests/online-tts-ui-static.test.js` |
| 禁选实现 | 渲染层 disabled 类/data-ve-selectable/aria-disabled/tabindex/-onclick return false + radio disabled；事件与状态层 pickEngine/pickKind 任何变更前校验并拒绝；下一步 `_nextBlockedReason`/`voiceEngineNext` 校验；生成前预检在线配置/本地实时检测拒绝不可用引擎 |
| 测试结果 | 6 个相关测试文件合计 **189 passed / 0 failed**：selection-guard 20/20（新增）、local-availability 31/31、engine-ui 71/71、online-tts-ui-static 38/38、ai-demo-voice-flow 8/8、workflow-ux-detection 21/21；`node --check` 通过；`index.html` 脚本检查 `scripts 2 bad 0` |
| 真实 XTTS 验证 | 真实 `127.0.0.1:5002`：`connectionStatus=connected, responseStatus=ok, ready=true, modelStatus=unknown, failureCode=null`；渲染映射为 `cls=ok / 服务运行中`、底部 `已连接`、方式 `local.status=available, selectable=true`、禁选原因为空 |
| UI 验证说明 | 通过渲染层真实函数输出验证卡片/方式卡片/底部状态 HTML 与普通 UI 无 unknown 警告/技术码；**未做**真实 Electron 窗口截图或人工端到端点击 |
| 授权边界 | 仅改 `C:\workspace\rokit` 内文件；未改 `rokit-platform`；未调用 M4；未读取/输出真实 Key/Token/录音；未调用真实在线语音 API；未安装/下载模型；未执行 Git commit/push/reset/checkout/clean/stash；未清理既有无关改动 |
| 下一步 | **无自动下一步**；已按任务要求汇报并停止，等待用户后续指示 |


---

## 14. 只读调查记录（2026-12-27 · Rokit AI 供应商、模型及多模态能力完整盘点）

| 项 | 内容 |
|---|---|
| 状态 | ✅ 只读调查完成并归档报告；**未修改任何项目文件/配置**、未提交、未推送、未调用 M4、未调用真实在线 API、未读取/输出真实密钥 |
| 任务 | `ROKIT-AI-PROVIDER-MODEL-INVENTORY-001` |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-provider-model-inventory--ARC-COLLAB-20261227-0023.md`（archive_id `ARC-COLLAB-20261227-0023`） |
| 盘点结果 | LLM 预设 20 家 + custom（`index.html` `MODEL_PROVIDERS`），预设模型 ID 共 35 个；独立语音引擎 7 个（本地 5：仅 `xtts-v2` 已实现，`f5-tts`/`gpt-sovits`/`openvoice`/`cosyvoice` 为目录占位；在线 2：`openai-tts`、`elevenlabs-tts` 已实现）；全部 LLM 调用仅 OpenAI 兼容 Chat Completions（`stream:false`，无 tools/多模态字段） |
| 凭据 | LLM 用 `llm-api-key`；OpenAI TTS 用 `openai-tts-api-key`；ElevenLabs TTS 用 `elevenlabs-tts-api-key`；自定义 Header 用 `llm-custom-headers`。LLM Key 与在线 TTS Key **不共用**；在线 TTS 非敏感配置存 `settings_kv` 的 `onlineTtsConfig.<provider>` |
| 能力标记 | Chat/Text Generation：全部 LLM 预设与 custom 为 B；TTS：`openai-tts`/`elevenlabs-tts`/`xtts-v2` 为 B，4 个本地占位为 C；OpenAI 品牌级 TTS 为独立引擎 B（非 GPT 文本模型能力）；其余供应商/模型的能力（TTS、克隆、预设/自定义声音、声音设计、音频理解、STT、图/视频生成与理解、实时音频、工具调用）仓库无依据，统一标 E，列入 K 待核实 |
| 废弃/遗留 | `voice-engine.js` 头注释仍保留 `ONLINE_SERVICE` 占位描述、`probe` 保留 `online-service-pending-key` 兜底分支、`state.voiceEngine.online` 注释写「尚未实现」；`settings.api_key` 明文已废弃但兼容读取；`settings` 默认 `deepseek-chat` 不在预设列表；旧凭据槽位 `github-pat`/`youtube-api-key` 已迁移清理；Meta Contributor 已下线未列入；腾讯旧地址迁移 TokenHub；OpenAI TTS 默认 `gpt-4o-mini-tts` |
| 未核实 | 各供应商非 Chat 官方能力、MiniMax/Gemini/Meta 及其余 17 家 TTS 细节与权限、OpenAI/ElevenLabs 克隆/自定义声音/订阅门槛、OpenAI `instructions` 未暴露、用户本机真实配置与本地服务状态、真实 API 行为；Rokit 未在数据中心项目注册表登记，未创建 `projects/ROKIT/` |
| 授权边界 | 仅只读检查 `C:\workspace\rokit`；除本报告归档与本节末尾追加外未写任何文件；未读取/输出真实 Key；未调用真实 API；未安装模型/依赖；未执行 Git 写操作；未调用 M4 |
| 下一步 | **不自动进入开发**；等待用户对语音能力接入方案的后续指示 |

---

## 15. 清理执行记录（2026-12-27 · ROKIT-LEGACY-TTS-CLEANUP-001）

| 项 | 内容 |
|---|---|
| 状态 | 已按授权完成清理、测试验收与报告归档；未提交、未推送、未调用 M4；已停止，不进入在线语音接入阶段 |
| 报告 | `collaboration/reports/full/REPORT-rokit-legacy-tts-cleanup-execution--ARC-COLLAB-20261227-0025.md`（archive_id `ARC-COLLAB-20261227-0025`） |
| 依据 | `collaboration/reports/full/REPORT-rokit-legacy-tts-cleanup--ARC-COLLAB-20261227-0024.md` |
| 删除文件 | `ai-launch-master/tests/online-tts-ui-static.test.js`、`tests/voice-engine-online-tts.test.js`、`tests/online-tts-no-key-boot.test.js` |
| 新增文件 | `ai-launch-master/electron/legacy-tts-cleanup.js`（固定 4 键、幂等、异常不抛）；`tests/legacy-tts-cleanup.test.js`（10 用例） |
| 修改文件 | `electron/voice-engine.js` 删除两在线引擎/适配器/MP3 逻辑，保留 `KIND_ONLINE`、通用 `probe()`、XTTS-v2 与 `/v1/audio/speech`；`electron/secrets.js` 删除旧 TTS 读写接口并扩展 `purgeLegacySecretSlots()` 清理两槽位；`electron/preload.js` 删除 6 个旧 TTS API；`electron/main.js` 删除旧 IPC 与配置读写并在启动调用配置清理；`index.html` 删除旧在线 TTS 设置分区/面板/默认值/旧 IPC 调用，在线方式保留通用不可用框架；同步更新多个语音/凭据/配置测试与 `docs/architecture/structure-refactor-plan-2026-10-23.md` |
| 凭据与配置清理 | keytar 删除 `openai-tts-api-key` / `elevenlabs-tts-api-key`（不迁移、不影响 `llm-api-key`，返回 `dropped`/`absent`）；settings_kv 精确删除 `onlineTtsConfig.openai-tts` / `onlineTtsConfig.elevenlabs-tts` / `onlineTtsConfig.openai` / `onlineTtsConfig.elevenlabs`，保留其他键；幂等且异常不抛 |
| 测试结果 | 重点 5 个语音测试文件 **172 passed / 0 failed**；语音相关扩展 11 文件 **241 passed / 1 failed**（唯一失败为 `voice-engine-pages.test.js` 的字幕页占位历史基线断言，与本次清理无关）；secrets/secrets-ipc/cfg-nav-dom/video-cache-cleanup/legacy-tts-cleanup 合计 **194 passed / 0 failed**；`llm.test.js` **17 passed / 0 failed**；`node --check`（main/preload/secrets/voice-engine/legacy-tts-cleanup）通过 |
| 保留验证 | `MODEL_PROVIDERS` / `llm.js` / `llm-api-key` 未改动且 GPT 测试通过；`KIND_ONLINE` 与通用在线框架保留；XTTS-v2 完整实现、健康探测、克隆与工作流及 `/v1/audio/speech` 健康路径保留；公共配音工作流断言保留 |
| 已知基线失败 | `tests/store.test.js` 因 better-sqlite3 原生 ABI 不匹配（NODE_MODULE_VERSION 135 vs 137）存在既有失败；本次未扩大范围修复 |
| 授权边界 | 仅改 `C:\workspace\rokit` 内文件；未改 AgentHubData 既有报告；未触碰 `--/` 与 `_head_main_fixed.js`；未读取/输出真实密钥明文；未调用真实供应商 API；未执行 Git commit/push/reset/checkout/clean/stash；未调用 M4；未自动开始在线语音接入 |
| 下一步 | **无自动下一步**；等待用户后续指示 |


---

## 16. 只读设计记录（2026-12-27 · ROKIT-UNIFIED-VOICE-ARCHITECTURE-DESIGN-001）

| 项 | 内容 |
|---|---|
| 状态 | 只读调查与架构设计完成并归档；未修改项目源码/配置/测试；未提交、未推送、未调用 M4；未进入阶段 1 |
| 报告 | `collaboration/reports/full/REPORT-rokit-unified-voice-architecture-design--ARC-COLLAB-20261227-0026.md`（archive_id `ARC-COLLAB-20261227-0026`） |
| 调查范围 | 基于当前代码核查 voice-engine/KIND_ONLINE/XTTS-v2/选择守卫/secrets/settings_kv/preload/main/caption-burn 公共配音链路；逐一核实 MiniMax Speech、阿里云 Qwen-Audio-TTS 与 CosyVoice、Google Gemini TTS、DeepSeek TTS、火山引擎豆包语音（3.0 与旧 2.0/V3）、OpenAI GPT Voice/Realtime 官方文档（核实日期 2026-12-27） |
| 核心结论 | 保留 XTTS-v2 不改造为在线 Provider；内容配音与 Realtime 分两工作流；不依赖供应商 SDK；统一 Provider/Model/Voice/Capability、通信/错误/重试/限流、VoiceAudioResult、独立凭据与配置；XTTS 与现有公共配音/字幕/混音流程经兼容桥保持 |
| 文档关键事实 | OpenAI 旧 Speech 模型 tts-1/tts-1-hd/gpt-4o-mini-tts 已弃用并计划 2027-01-06 关停，Realtime 模型 gpt-realtime-2.1/2.1-mini 不支持 /v1/audio/speech；GPT-Live 为独立 API 不混用。阿里云 Qwen 与 CosyVoice 共享端点但模型/音色/设计/价格不同；音色复刻/设计绑定 target_model，账号总配额 1000。MiniMax 同步 <10k 字符、异步 100k/1M、60 RPM、$60–100/M 字符。Gemini 3.8 TTS 必须 v1beta，unary WAV / streaming raw PCM，200 自定义音色/1 年 TTL，精确 TTS RPM 待核实。DeepSeek 仅 stella/tide 两音色，无调速/续传，音频开始后失败视为失败。火山 3.0 与旧 2.0/V3 的端点/鉴权/模型/资源 ID 不同，3.0 部分页面受反爬未完全核实 |
| 分阶段建议 | Phase 0 契约与回归基线 → Phase 1 XTTS 本地兼容包装 → Phase 2 凭据配置 + 阿里云 Qwen-Audio-TTS 内容适配 → Phase 3 MiniMax/CosyVoice 及更多内容供应商 → Phase 4 OpenAI Realtime → Phase 5 音频文件化与大文件优化 |
| 待核实 | 火山 3.0 同步/异步/错误/复刻/设计/计费；Gemini TTS 专属限流与 Interactions 流封装/错误体；阿里云单请求文本上限/完整错误码；MiniMax 异步取消与克隆音色回收；所有供应商账户实际配额与价格 |
| 授权边界 | 未修改 `C:\workspace\rokit` 任何源码/配置/测试/项目文件；未安装依赖；未读取/输出真实密钥；未调用真实供应商 API；未执行 Git 写操作；未调用 M4；未创建 `projects/ROKIT/`；仅新增本报告、追加报告索引与本检查点记录 |
| 下一步 | **不自动开始**；等待用户明确授权后再进入 Phase 0 或指定后续工作 |


---

## 17. Phase 0 执行记录（2026-12-27 · ROKIT-UNIFIED-VOICE-PHASE0-CONTRACT-BASELINE-001）

| 项 | 内容 |
|---|---|
| 状态 | Phase 0 契约与回归基线完成；未进入 Phase 1；未接入在线供应商；未修改现有语音核心/IPC/preload/Renderer/UI |
| 报告 | `collaboration/reports/full/REPORT-rokit-unified-voice-phase0-contract-baseline--ARC-COLLAB-20261227-0027.md`（archive_id `ARC-COLLAB-20261227-0027`） |
| 新增代码 | `ai-launch-master/electron/voice/contracts.js`（工作流/能力/ContentTtsRequest/音频结果/Provider/Realtime 契约）、`errors.js`（统一错误码/映射/异常分类/部分失败）、`runtime.js`（decideRetry/withTimeoutAndSignal） |
| 新增测试 | `tests/helpers/voice-contract-mocks.js`、`tests/voice-contracts.test.js`（36）、`tests/voice-errors-runtime.test.js`（19），合计 55 passed / 0 failed |
| 新增文档 | `docs/architecture/unified-voice-contracts-phase0.md` |
| 回归基线 | 现有 20 个语音相关测试文件 369 passed / 24 failed；加新契约测试后 22 文件 424 passed / 24 failed，失败数与基线一致 |
| 历史基线 | `tests/store.test.js` 3/23（better-sqlite3 ABI 135 vs 137）；`tests/voice-engine-pages.test.js` 11/1（“字幕编辑界面尚未实现”历史占位断言）；均未删除断言、未扩大修改范围 |
| 约束核对 | 未实现 LocalXttsProvider/LegacyVoiceBridge/在线适配器；未改 voice-engine/voice-profiles/main/preload/index/caption-burn/secrets/store；未安装依赖；未调用真实供应商 API；未读取/输出真实密钥；未执行 Git 写操作；未调用 M4；未创建 projects/ROKIT/ |
| 与设计报告差异 | TS 草案改为 CommonJS 纯模块；错误码增加 provider_unavailable/protocol_error；音频字段以 audio.format 为主；voice-engine-ui 实测 70 条；详见报告 §5 |
| 下一步 | **不自动开始**；等待用户明确授权后再进入 Phase 1（LocalXttsProvider + LegacyVoiceBridge 包装，不重写 XTTS） |

---

## 18. Phase 1 完成状态只读审计记录（2026-12-27 · ROKIT-UNIFIED-VOICE-PHASE1-COMPLETION-AUDIT-001）

| 项 | 内容 |
|---|---|
| 状态 | 只读审计完成；结论 **NOT EXECUTED**（未发现 Phase 1 实际实施证据）；未修改项目源码/配置/测试；未执行 Git 写操作；未调用 M4；未进入 Phase 2 |
| 报告 | collaboration/reports/full/REPORT-rokit-unified-voice-phase1-completion-audit--ARC-COLLAB-20261227-0029.md（archive_id ARC-COLLAB-20261227-0029） |
| 审计对象 | ROKIT-UNIFIED-VOICE-PHASE1-LOCAL-XTTS-ADAPTER-001 |
| 核心发现 | electron/voice/ 仅有 Phase 0 contracts.js/errors.js/runtime.js；无 LocalXttsProvider/LegacyVoiceBridge/local-xtts/legacy-bridge 实现及测试；checkpoint §17 仍为 Phase 0 完成未进入 Phase 1；无 Phase 1 报告或最终视频端到端证据 |
| 测试结果 | Phase 0 两契约文件 55/0；20 个回归文件 369/24；22 文件合计 424/24，与 Phase 0 基线完全一致；历史失败仍为 store.test.js 23 项 ABI + voice-engine-pages.test.js 1 项历史占位断言 |
| XTTS 实测 | 127.0.0.1:5002 LISTEN，GET /locales HTTP 200；detectLocalAvailability 返回 connected/ok/ready=true、modelStatus=unknown、modelLoaded=null；未执行真实合成/最终视频 |
| 范围核对 | 未发现 Phase 1 新增/修改文件、Renderer/UI/在线供应商/API Key/Realtime/XTTS 核心改动或 Git 写操作；仓库历史未提交状态为既有现场 |
| 附件说明 | 用户附件 Pasted text.txt 为较早的 ROKIT-AI-MODEL-NATIVE-SPEECH-CAPABILITY-AUDIT-001 任务，非 Phase 1 任务书；按本轮审计指令及 Phase 0 报告 §7 / 设计报告 Phase 1 边界核查 |
| 结论 | 未达到 Phase 1 验收标准：NOT EXECUTED（非 FAIL、非 CONDITIONAL PASS、非 PASS） |
| 下一步 | 不自动修复或进入 Phase 2；等待用户提供 Phase 1 原始任务书并明确授权开发/验收 |


---

## 19. Phase 1 实施记录（2026-12-27 · ROKIT-UNIFIED-VOICE-PHASE1-LOCAL-XTTS-ADAPTER-002）
| 项 | 内容 |
|---|---|
| 状态 | 已授权实施、自动化测试、真实本地 XTTS 合成与最终视频链路验证完成并归档；未提交、未推送；未调用 M4；未接入在线供应商；已停止，不进入 Phase 2 |
| 报告 | `collaboration/reports/full/REPORT-rokit-unified-voice-phase1-local-xtts-adapter--ARC-COLLAB-20261227-0030.md`（archive_id `ARC-COLLAB-20261227-0030`，任务 ID `ROKIT-UNIFIED-VOICE-PHASE1-LOCAL-XTTS-ADAPTER-002`） |
| 新增代码 | `ai-launch-master/electron/voice/providers/local-xtts.js`（LocalXttsProvider：委托 voice-engine XTTS-v2、能力、请求/结果/WAV 元数据/错误映射、取消超时、25MB）、`electron/voice/registry.js`（最小注册表、强制 LOCAL_MODEL、拒绝 ONLINE_SERVICE）、`electron/voice/workflows/legacy-bridge.js`（旧请求/返回/IPC 转换、旧错误与 25MB 保留） |
| 修改代码 | `ai-launch-master/electron/main.js` 仅最小接线：`voice-engine:test-generate` 经 `LegacyVoiceBridge` → `LocalXttsProvider` → 现有 `voice-engine.js`（约 7429/7495 行），保留返回字段、25MB 与测试锚点；未改 `voice-engine.js` 核心、`preload.js`、`index.html`、`caption-burn.js`、`voice-profiles.js` |
| 新增测试 | `ai-launch-master/tests/voice-phase1-local-xtts.test.js` 39 条全部通过（注册/隔离、能力、probe、请求/结果/错误映射、取消/超时/异常、25MB、Bridge 双向、旧 IPC/静态兼容） |
| 测试结果 | Phase 0 契约测试 55/0；Phase 1 39/0；20 个回归文件 369/24 与 Phase 0 基线完全一致（历史失败：store.test.js 23 项 better-sqlite3 ABI + voice-engine-pages.test.js 1 项 step=14 占位）；合计 22 文件 424/24，加 Phase 1 后 463/24，无新增失败；`node --check` 5 文件与 ESLint 4 文件通过；修正能力采样率后复跑 Phase 1+Phase 0 共 94/94 通过 |
| 真实 XTTS 验证 | 127.0.0.1:5002 探测 connected/ok/ready=true、modelStatus=unknown；真实合成经 Bridge→Provider→voice-engine 成功（18,567ms，audio/wav，7.4195s，327,244 B RIFF/WAVE，zh-cn，IPC 字段一致）；批量两段真实合成 seg1 4.238s/186,956 B、seg2 8.534s/376,396 B |
| 最终视频验证 | 隔离临时 userData，用真实 FFmpeg 6.1.1（ffmpeg-static）跑 `caption-burn.burnFinalVideo`：1280x720@25fps 源视频 + 背景音 + 两段真实 XTTS 配音（originalAudio=duck）→ 14.2s MP4 490,963 B，subtitlesBurned=2、voiceTracks=2；h264+aac 流、完整解码退出 0 无错误、volumedetect mean=-22.1dB/max=-2.6dB；抽帧确认两条中文字幕实际烧录；临时 voice 文件已清理 |
| 证据路径 | 临时目录 `C:\Users\Administrator\AppData\Local\Temp\opencode\phase1-video-verify\`（final mp4、抽帧、ASS、seg1/seg2 WAV、source、verify-result.json）、`phase1-xtts-out.wav`；项目内验证临时目录已删除 |
| 差异/限制 | 能力声明 sampleRates 由 [24000] 按实测输出修正为 [22050]；cancel=false（adapter 边界支持预中止/在途中止拒绝）；modelStatus=unknown（服务无状态信号）；未做 Electron GUI 人工播放与用户真实素材验证；历史基线失败未修；任务开始前既有工作区改动保留 |
| 授权边界 | 仅改 C:\workspace\rokit 内本任务文件；未接入在线供应商/API Key/在线 API/克隆/Realtime；未调用 M4；未改 Renderer/UI；未执行 Git commit/push/reset/checkout/clean/stash；未创建 projects/ROKIT/；未泄露凭据 |
| 下一项 | **无自动下一项**；已停止并汇报，等待用户明确指示后再考虑 Phase 2 |
---

## 20. Phase 2A 实施记录（2026-12-27 · ROKIT-UNIFIED-VOICE-PHASE2A-ONLINE-VOICE-INFRASTRUCTURE-001）
| 项 | 内容 |
|---|---|
| 状态 | 已授权实施、Mock 自动化测试与回归验证完成并归档；未提交、未推送；未调用 M4；未接入任何真实在线供应商/API Key/真实请求；已停止，不进入 Phase 2B |
| 报告 | `collaboration/reports/full/REPORT-rokit-unified-voice-phase2a-online-voice-infrastructure--ARC-COLLAB-20261227-0031.md`（archive_id `ARC-COLLAB-20261227-0031`，任务 ID `ROKIT-UNIFIED-VOICE-PHASE2A-ONLINE-VOICE-INFRASTRUCTURE-001`） |
| 新增代码 | `ai-launch-master/electron/voice/credentials.js`（独立命名空间凭据存储、主进程限制、轮换、配置迁移）、`catalog.js`（Provider/Model/Voice 注册、能力交集、UI 越权拒绝、音色元数据）、`audio-result-store.js`（落盘/受控引用/清理/格式识别/旧形式兼容）、`http-client.js`（超时/取消/重试/错误映射、日志脱敏、SSRF 安全下载） |
| 新增测试 | `ai-launch-master/tests/voice-phase2a-credentials.test.js` 9、`voice-phase2a-catalog.test.js` 12、`voice-phase2a-audio-store.test.js` 15、`voice-phase2a-http.test.js` 16；合计 52 条全部通过（全 Mock：内存后端/本地临时目录/127.0.0.1 Mock server/注入 DNS 与策略） |
| 未修改 | `main.js`、`preload.js`、`index.html`、`voice-engine.js`、`voice-profiles.js`、`caption-burn.js`、`secrets.js`、`store.js`、Phase 0/Phase 1 文件及任何既有测试断言；未安装依赖 |
| 测试结果 | Phase 0 契约 55/0；Phase 1 39/0；20 个既有回归文件 369/24 与历史基线完全一致（store.test.js 23 项 ABI + voice-engine-pages.test.js 1 项 step=14）；含 Phase 2A 合计 27 文件 515/24，无新增失败；`node --check` 8 文件与 ESLint 8 文件通过（0 error / 0 warning） |
| 过程修正 | catalog 初次调用未导出的 `contracts.normalizeCapabilities`（未改 Phase 0 文件），改用已导出 `contracts.resolveCapabilities` 单层规范化；修正 1 条测试自身用已注册引用做“未注册”断言的错误数据 |
| 授权边界 | 仅新增/修改 `C:\workspace\rokit` 内本任务文件与归档所需文档/索引；未执行 Git 写操作；未接入 Qwen/MiniMax/CosyVoice/Gemini/OpenAI；未索取/写入 API Key；未实现克隆上传/Realtime；未改页面交互；未调用 M4；未创建 `projects/ROKIT/` |
| 风险/待办 | SSRF 依赖注入的 DNS/地址策略与连接 pin（后续若经代理需复核）；AudioResultStore 为单目录无跨进程锁，接入主进程时宜单例；目录注册表为内存态；历史基线失败未修；未做 Electron 真机验证（本轮范围外） |
| 下一项 | **无自动下一项**；已停止并汇报，等待用户明确指示后再考虑 Phase 2B（首个在线内容适配器） |

---

## 21. Phase 2B 实施记录（2026-12-27 · ROKIT-UNIFIED-VOICE-PHASE2B-QWEN-TTS-INTEGRATION-001）
| 项 | 内容 |
|---|---|
| 状态 | 已授权实施、Mock 自动化测试（39/39）与真实 FFmpeg 导出验证完成并归档；**真实 Qwen API 未调用（无真实 Key、无真实请求、无费用）**；未提交、未推送；未调用 M4；已停止，不进入 Phase 3 |
| 报告 | `collaboration/reports/full/REPORT-rokit-unified-voice-phase2b-qwen-tts-integration--ARC-COLLAB-20261227-0032.md`（archive_id `ARC-COLLAB-20261227-0032`，任务 ID `ROKIT-UNIFIED-VOICE-PHASE2B-QWEN-TTS-INTEGRATION-001`） |
| 新增代码 | `ai-launch-master/electron/voice/providers/qwen-tts.js`（Provider ID `aliyun-qwen`，模型 `qwen-audio-3.1-tts-flash`，kind ONLINE_SERVICE/isLocal false，区域 cn-beijing/ap-southeast-1/eu-central-1，8 个系统音色，配置白名单与 secret 拒绝，凭据绑定，非流式 HTTP 合成，错误映射，临时 URL 安全下载，音频格式/元数据校验）；`electron/voice/online-catalog.js`（在线目录合并、cloned/designed 元数据预留）；`electron/voice/online-tts-service.js`（本地状态、非敏感配置持久化、保存/清除 Key、generateLegacy、runId 取消、AudioResultStore 落盘） |
| 修改代码 | `electron/voice/http-client.js`（供应商错误体解析）、`audio-result-store.js`（MP3/Opus 识别与元数据）、`electron/main.js`（6 个 `voice-online:*` IPC + `aliyun-qwen` 分支走 generateLegacy，保留旧 bridge 与锚点）、`electron/preload.js`（6 个 `voiceOnline*` API，保留旧 API）、`index.html`（Qwen 在线配置面板、本地状态预检、单条/批量放行、runId 取消与取消按钮，不改整体交互） |
| 新增测试 | `tests/helpers/voice-phase2b-fixtures.js`、`voice-phase2b-provider.test.js` 21、`voice-phase2b-service.test.js` 13、`voice-phase2b-export.test.js` 1（真实 FFmpeg + Mock Qwen，wav/mp3/opus 混音+字幕烧录导出 final-*.mp4，2s，h264+aac，临时文件清理）、`voice-phase2b-ui-wiring.test.js` 4；合计 39 条全部 Mock（loopback 仅本地 Mock server） |
| 测试结果 | Phase 2B 39/39；统一语音 Phase 0 55/0（contracts 36 + errors-runtime 19）、Phase 1 39/0、Phase 2A 52/0、Phase 2B 39/0，合计 11 文件 185/0；20 个回归文件 369/24 与基线完全一致（store 23 项 ABI + voice-engine-pages 1 项 step=14）；全部合计 31 文件 554/24，无新增失败 |
| 静态检查 | 全部新增/改动 JS `node --check` 通过；index.html 内联脚本 `scripts 8 bad 0`；ESLint 语音模块/测试 10 文件 0 error 0 warning，preload 无问题，main 告警均为历史既有项 |
| 环境/过程 | ffmpeg-static 在本环境对系统临时目录写入受限，导出测试临时目录用工作区 `.tmp-phase2b-export-*`（afterAll 清理）；凭据检查顺序修正为先 api-key-missing 再 binding-mismatch；重定向测试改用自定义 isBlockedAddress 放行回环起始地址仅拦截元数据地址；移除 ESLint 控制字符正则与未使用导入 |
| 真实 API 状态 | **未执行真实 Qwen 合成**：全部为 Mock；机器凭据未读取未使用；按任务要求待用户确认计费与测试文本后再发起最小真实验证 |
| 授权边界 | 仅改 C:workspaceokit 内本任务文件与归档文档/索引；未接入其他供应商；未实现 Realtime/克隆/音色设计上传；未改无关 LLM Provider；未重写 XTTS；未改旧 IPC 兼容；未执行 Git 写操作；未调用 M4；未创建 `projects/ROKIT/`；未泄露凭据 |
| 风险/待办 | 真实 API 未验证（错误码/429/流式响应未实测，当前按已核实非流式协议+状态回退+Mock 覆盖）；原始 pcm 被下载识别限制已收窄为 mp3/wav/opus；Electron 真机 UI 人工验收未做；历史基线失败未修；SSRF 依赖 DNS/地址 pin 若引入代理需复核 |
| 下一项 | **无自动下一项**；已停止并汇报，等待用户明确指示（含后续真实 API 验证或 Phase 3 授权） |



---

## 22. Phase 3 实施记录（2026-12-27 · ROKIT-UNIFIED-VOICE-PHASE3-MINIMAX-SPEECH-INTEGRATION-001）

| 项 | 内容 |
|---|---|
| 状态 | 授权实施完成；Mock 自动化测试（Phase 3 49/49；Phase 0–3 合计 234/234）与真实 FFmpeg 导出验证通过并归档；**未发起任何真实在线 API 请求，未使用真实 Key，全部为 Mock**；未提交、未推送；未调用 M4；已停止，未进入 CosyVoice / Realtime |
| 报告 | `collaboration/reports/full/REPORT-rokit-unified-voice-phase3-minimax-speech-integration--ARC-COLLAB-20261227-0033.md`（archive_id `ARC-COLLAB-20261227-0033`，任务 ID `ROKIT-UNIFIED-VOICE-PHASE3-MINIMAX-SPEECH-INTEGRATION-001`） |
| Qwen 核查修正 | 官方一致项保持；明确差异为 flash 精品中文音色 `yuxiaoyun_v3.1`/`qiaoxiaojiao_v3.1` 仅明确北京，`getVoiceRegions` 排除新加坡（返回 `['cn-beijing','eu-central-1']`）；其余 6 个精选音色支持 3 地域；保持 8 个音色不扩充；补充测试；`eu-central-1` 官方未列音色矩阵记为风险 |
| MiniMax 接口/注册 | 使用阿里云百炼 Model Studio MiniMax 同步语音合成接口（不混用原生 MiniMax API/SDK）；Provider ID `aliyun-minimax`（ONLINE_SERVICE）；仅 `cn-beijing`；模型 `MiniMax/speech-2.8-hd`（默认）/`speech-02-hd`/`speech-2.8-turbo`/`speech-02-turbo`；14 个安全官方音色（全部 4 模型可用，默认 `male-qn-qingse`）；格式 mp3/wav/flac；采样率 8000/16000/22050/24000/32000/44100；码率仅 MP3 32000/64000/128000/256000；声道 1/2；speed 0.5–2.0、vol (0,10]、pitch 整数 -12–12；emotion 8 值（2.8 禁用 whisper）；文本上限 10000；`outputFormat` hex（默认）/url，流式仅 hex；`excludeAggregatedAudio`、`forceCbr` 仅流式约束 |
| 新增生产代码 | `ai-launch-master/electron/voice/providers/minimax-speech.js`（Endpoint/Workspace 子域、同步与 SSE 请求、`base_resp`/HTTP 错误映射与 `trace_id` 保留、URL 安全下载、hex/流式聚合、格式/元数据校验） |
| 修改生产代码 | `qwen-tts.js`（音色地域）、`catalog.js`（音色多模型 `modelIds`）、`errors.js`（可选 `traceId`）、`http-client.js`（`createSseParser`/`streamSse`）、`online-catalog.js`（MiniMax 注册）、`online-tts-service.js`（`listOnlineEngines`、MiniMax 状态/配置/保存/清除/取消/生成、语言回退、`traceId` 错误输出）、`electron/main.js`（5 个 MiniMax IPC + `aliyun-minimax` 分支，保留旧 bridge/Qwen 锚点）、`electron/preload.js`（5 个 `voiceOnlineMinimax*` API + 保留旧 API）、`index.html`（同风格 MiniMax 配置面板，Key 输入 password、保存/清除后清空且不写 state） |
| 新增测试 | `tests/helpers/voice-phase3-fixtures.js`；`voice-phase3-provider.test.js` 26、`voice-phase3-service.test.js` 16、`voice-phase3-export.test.js` 2（真实 FFmpeg 单条 url MP3 + 批量 SSE MP3/WAV/FLAC 含 1042 失败，经 `caption-burn.burnFinalVideo` 导出）、`voice-phase3-ui-wiring.test.js` 5；Phase 3 合计 49/49，全部 Mock |
| 测试结果 | Phase 0 55/0、Phase 1 39/0、Phase 2A 52/0、Phase 2B 39/0、Phase 3 49/0，合计 15 文件 234/234；20 个历史回归文件 369 passed / 24 failed，与基线完全一致（`store.test.js` 23 项 better-sqlite3 ABI + `voice-engine-pages.test.js` 1 项 step=14 历史占位）；全量 200 文件 187 passed / 13 failed，用例 4689 passed / 67 failed / 4 skipped，失败均在本次未修改模块，属既有/无关失败 |
| 导出与静态检查 | `voice-phase3-export.test.js` 2/2：source.mp4 2s，h264+aac，Duration 00:00:02，单条 voiceTracks 1/1、批量 4/3（1042 失败项不落盘），临时文件清理，无 Key/临时 URL 泄漏；14 个新增/修改 JS `node --check` 通过；index.html 内联脚本 `scripts 2 bad 0`；临时文件已清理 |
| 凭据/安全 | MiniMax 凭据独立命名空间（`voice-cred:aliyun-minimax:api-key`），不复用/硬拒绝 `llm-api-key`；Key 仅主进程读写，不返回 Renderer、不写配置文件/日志/错误；配置变更绑定不匹配需重存 Key；URL 模式下载不带 Authorization，SSRF/重定向/大小/格式校验沿用；临时 URL 不暴露 Renderer；secret 配置字段拒绝 |
| 授权边界 | 仅在 `C:\\workspace\\rokit` 内改动与本任务相关文件并归档；未调用真实在线 API/真实 Key/计费；未接入 CosyVoice/Realtime/声音克隆上传；未改无关 LLM Provider；未重写 XTTS；未改既有测试断言/回归基线；未新增 SDK；未执行 Git 写操作；未调用 M4；未创建 `projects/ROKIT/` |
| 未验证/风险 | 无真实 MiniMax/Qwen API 验证（同步/SSE/429/超时/临时 URL 有效期未实测）；Qwen `eu-central-1` 精品中文音色官方矩阵缺失；原生 MiniMax API 未接入；打包后 Electron 真机 UI 人工验证未做；全量历史失败未修复；SSE 真实大文本分块/聚合与 SSRF DNS pin 需复核 |
| 下一步 | **不自动继续**；已停止并归档，等待用户审阅 Phase 3 报告与决定是否进行真实 API 验证或后续 Phase 授权 |

---

## 23. Provider 扩展实施记录（2026-12-28 · ROKIT-ONLINE-TTS-PROVIDER-EXPANSION-001）

| 项 | 内容 |
|---|---|
| 状态 | ✅ 完成归档并停止，等待 GPT 审阅；**未调用真实在线收费 API / 真实 Key**，全部 Mock；未提交/未推送；未调用 M4；未创建 `projects/ROKIT/` |
| 报告 | `collaboration/reports/full/REPORT-rokit-online-tts-provider-expansion--ARC-COLLAB-20261228-0001.md`（archive_id `ARC-COLLAB-20261228-0001`） |
| 已接 Provider | `google-gemini`（2 模型 / 30 音色）、`volc-doubao`（Seed TTS 3.0 / 4 音色）、`aliyun-cosyvoice`（v3-plus/v3-flash/v2 / 11 音色）、`minimax-native`（6 模型 / 14 音色 / 克隆）、`deepseek`（1 模型 / 2 音色）；与既有 `aliyun-qwen`、`aliyun-minimax` 共 7 在线引擎，系统音色共 83 |
| 未接入 | OpenAI GPT 本轮不接入（旧 TTS 已弃用并计划 2027-01-06 停服；Realtime 不做） |
| 核心实现 | 新增 5 个 Provider 适配器 + `providers/online-provider-kit.js`；泛化 `online-tts-service.js`（7 Provider、独立凭据槽位、批量/取消/克隆/自定义音色）；`online-catalog.js` 注册；`catalog.js` 增加 `unregisterVoice`；main/preload 新增通用 `voice-online:provider-*` / `voices-*` 通道并保留旧 Qwen/MiniMax 通道；`index.html` 通用在线面板、检测、预检、单条/批量生成、descriptor 配置面板与仅支持克隆时显示的克隆入口 |
| 克隆与安全 | 仅 `minimax-native` 声明 `voiceClone:true`；克隆需显式同意、格式 mp3/m4a/wav、10 秒–5 分钟、≤20MB；仅显式克隆动作读取并上传本地参考音频，合成不隐式上传；本地仅持久化元数据到 `voice-online-voices.json`；删除仅本地注销映射，不调用供应商端删除；独立凭据槽位，`minimax-native` 与 `aliyun-minimax` 完全分离；Key 仅主进程读取、password 输入保存后清空、不进普通配置/日志/错误；错误中 Key 用 `[REDACTED]` 脱敏；凭据绑定 `workspaceId`/`region` |
| 测试 | 新增 4 文件 46/46：`voice-expansion-provider` 26、`voice-expansion-service` 11、`voice-expansion-ui-wiring` 8、`voice-expansion-export` 1；相关回归 36 文件 34 通过 / 2 个既有基线失败（`render-flow.test.js` 注释提取语法、`voice-engine-pages.test.js` 过时占位断言，均 HEAD 复现），581 项 580 通过；修复 `online-catalog.js` 中 `regionScoped` 类型回归后 Phase 3 provider 26/26、expansion 相关 71/71 通过 |
| 导出验证 | 真实 bundled FFmpeg：3 秒源视频 + 真实 WAV/MP3；5 家新 Provider Mock 响应经统一 `generateLegacy` 生成 5 段音频，`caption-burn.burnFinalVideo()` 烧录 5 条字幕 + 混音 5 条音轨导出 MP4；校验 h264/AAC、Duration `00:00:03.`、临时 voice/ASS 清理、结果/元数据/配置不含 Key/mock URL/签名参数；Phase 2B/3 导出基线通过 |
| 静态检查 | `electron/voice/` 递归全部 JS 及 `electron/main.js`、`electron/preload.js` 均 `node --check` 通过（`NODE_CHECK_ALL_OK`） |
| 证据与限制 | 新 Provider 最高 C 级（Mock），官方文档/示例 A/B，**无 D 级真实 API 验证**；豆包 4 个 3.0 音色 ID 与错误码、CosyVoice 音色 ID/部分区域模型组合为 C/E 待复核；HTTP 响应整包缓冲（`streaming:'none'`），未实现增量流式；克隆删除仅本地映射；未做真实 Electron 视觉点检 |
| 授权边界 | 未执行 Git commit/push/reset/clean/stash；未改 XTTS/Qwen/`aliyun-minimax` 适配器与 `caption-burn`；未调用 M4；未访问授权目录外文件；未删除用户数据或旧配置；未创建 `projects/ROKIT/` |
| 下一步 | **已停止，等待 GPT 审阅**；审阅后优先按报告 §10 在用户明确授权下用用户已有 MiniMax 原生 Key 实测（不在聊天粘贴 Key，不自动接续其他历史任务） |

---

## 24. OpenAI GPT Realtime TTS 接入记录（2026-12-28 · ROKIT-OPENAI-GPT-TTS-INTEGRATION-001）

| 项 | 内容 |
|---|---|
| 状态 | ✅ 完成归档并停止，等待 GPT 审阅；**未调用真实 OpenAI/MiniMax/其他收费 API**，全部 Mock；未提交/未推送；未调用 M4；未创建 `projects/ROKIT/` |
| 报告 | `collaboration/reports/full/REPORT-rokit-openai-gpt-tts-integration--ARC-COLLAB-20261228-0002.md`（archive_id `ARC-COLLAB-20261228-0002`） |
| 新增 Provider | 独立 `openai-gpt`（显示名 `OpenAI GPT`），`ONLINE_SERVICE` / `contentTts:true` / `realtimeConversation:false`；在线引擎共 8，系统音色共 93 |
| API 与音色 | GA `wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini` + `Authorization: Bearer`；`session.update` → `session.updated` → `conversation.item.create(input_text)` → `response.create`；收集 `response.output_audio.delta` 并等待 `response.done(status=completed)`；不恢复旧 `/v1/audio/speech`；10 个官方音色 `alloy/ash/ballad/coral/echo/sage/shimmer/verse/marin/cedar`（默认 `marin`） |
| 音频与参数 | 始终请求 24kHz 单声道 PCM；`wav` 经 `wrapPcmToWav`，`pcm` 经 `finalizeAudioResult`，最终统一 WAV；`speed` 0.25–1.5 → `session.audio.output.speed`；`instruction` ≤1000 → `session.instructions`；pitch/volume/ssml/timestamps/style/language 等明确拒绝 |
| 凭据与 UI | 独立槽位并绑定 `region`/`workspaceId`；Key 仅主进程读取、不回填 Renderer、配置/日志/错误/结果脱敏；复用 main/preload/index 既有通用 `voice-online:provider-*` 与 descriptor 面板，无 OpenAI 专属通道/会话 UI/克隆入口 |
| 核心实现 | 新增 `electron/voice/websocket-client.js`（主进程 RFC6455，仅 wss、Authorization 头、帧/分片/控制帧/超时/AbortSignal、`WS_INVALID_URL`）与 `electron/voice/providers/openai-gpt-tts.js`；修改 `online-catalog.js`、`online-tts-service.js`；同步两处既有精确 Provider 列表断言加入 `openai-gpt`（未弱化断言） |
| 测试 | 新增 5 文件 29/29：provider 12、websocket 6、service 7、UI 接线 3、真实 FFmpeg 导出 1；OpenAI + 上一任务扩展 9 文件 75/75；既有 voice 相关回归 35 文件 553 项 **552 通过 / 1 失败**（`voice-engine-pages.test.js` 既有旧占位文案断言）；`render-flow.test.js` 既有 0 test 加载失败未改；4 个源文件 `node --check` 通过 |
| 导出验证 | 真实 bundled FFmpeg：Mock Realtime 返回 24kHz 单声道 PCM（多 base64 delta 分块）→ 统一 `generateLegacy`/WAV/`AudioResultStore` → 2 条字幕对齐 → `caption-burn.burnFinalVideo()` 混音+字幕烧录 MP4；校验 h264/AAC、Duration `00:00:03.`、临时 voice/ASS 清理、结果/元数据/配置不含 Key |
| 证据与限制 | 最高 C 级（Mock），官方文档 A/B，**无 D 级真实 OpenAI API 验证**；真实账号/模型权限/错误码/限流/计费未实测；UI 真机视觉点检未做；`streaming:'none'` 整段收集；时长按 24kHz 单声道 16-bit PCM 长度换算 |
| 授权边界 | 未执行 Git commit/push/reset/clean/stash；未改 GPT 文本模型 Provider、`llm-api-key` 或其他 Provider 配置/凭据；未删除/弱化既有测试断言；未访问授权目录外文件；未提前开始 MiniMax 真实 API 测试 |
| 下一步 | **已停止，等待 GPT 审阅与下一步明确指示**；不自动开展真实 API 测试或下一阶段任务 |

---

## 25. MiniMax 原生语音凭据状态只读审计记录（2026-12-28 · ROKIT-MINIMAX-NATIVE-CREDENTIAL-STATUS-AUDIT-001）

| 项 | 内容 |
|---|---|
| 状态 | ✅ 只读审计完成并归档、已停止；**未修改源码/测试/配置/数据库/凭据，未读取或输出 Key 明文，未调用真实 API，未执行 Git 写操作，未调用 M4，未创建 `projects/ROKIT/`** |
| 报告 | `collaboration/reports/full/REPORT-rokit-minimax-native-credential-status-audit--ARC-COLLAB-20261228-0003.md`（archive_id `ARC-COLLAB-20261228-0003`） |
| 根因层级 | **配置入口 / 凭据槽位层**；不是 Provider 注册、Provider ID、主进程读取或就绪判定故障 |
| 已证实根因 | 全局「设置 → AI 模型」的 `MiniMax CN` / `MiniMax Global` 是 LLM 预设（`index.html:3507-3508`），`saveCfg` 经 `secrets:set-api-key` 写入 `Rokit/llm-api-key`（`secrets.js:21`）；语音页「MiniMax 原生语音 API」使用通用面板与独立槽位 `voice-cred:minimax-native:api-key`（`credentials.js:17-19,155`），`_getProviderStatus` 只读该槽位（`online-tts-service.js:794-854`） |
| 现象链路 | 未在语音槽位保存 Key → `configured:false / reason:'no-api-key' / ready:false` → Renderer 默认 `code:'no-api-key'`（`index.html:9902-9915`）→ `_veOnlineStatusView` 渲染「暂不可用 / 尚未配置在线服务凭据。」（`index.html:9638-9658`） |
| 环境只读证据 | `ROKIT_USER_DATA` 未设置；`%APPDATA%\Rokit` 无 `voice-online-config.json`；`cmdkey /list` 仅见 `Rokit/llm-api-key` 等 4 项，无任何 `voice-cred:*` / `minimax` 目标；未读取 Key 明文 |
| 隔离验证 | 临时目录 + 内存后端 + dummy Key：预置 `llm-api-key` 时 `minimax-native` 仍 `no-api-key`；按通用面板保存后立即 `configured:true/ready:true`；配置文件与返回体无 Key；仅更改 region 不重存 Key → `credential-binding-mismatch/region-mismatch`；重存恢复；清除回 `no-api-key`；仅触及 `voice-cred:minimax-native:api-key` 与 `voice-cred-meta:minimax-native` |
| 既有专项测试 | `npx vitest run tests/voice-expansion-service.test.js tests/voice-expansion-ui-wiring.test.js --reporter=basic` → **2 文件 19/19 通过**（service 11、UI wiring 8） |
| 测试缺口 | UI wiring 以静态断言为主；缺 Renderer 保存后由「未配置」变「可使用」的模拟回归；缺批量检测与保存后单次检测并发顺序保护测试 |
| 是否确认“设置页保存成功但语音选择页未识别” | **条件性确认（高可信）**：若 Key 保存于全局 AI 模型设置，则必然出现；当前机器证据高度一致。用户具体点击路径未直接观察（禁止读明文/改配置），不能写成已直接验证 |
| 最小修复建议（未实施） | 在全局 AI 模型设置和/或语音页增加明确提示：LLM Key 与 MiniMax 原生语音 Key 独立，需在「MiniMax 原生语音 API」面板单独填写并保存；**不得自动复用或迁移 `llm-api-key`**；可选增加检测结果请求序号/最新结果保护 |
| Renderer 刷新结论 | 保存成功会调用 `voiceEngineDetectOnlineEngine(pid)` 重新检测并重绘；未发现永久缓存故障；仅存在理论并发竞态，与当前稳定显示未配置无已证实关联 |
| 授权边界 | 本次仅只读检查、写入审计报告/索引/检查点；未修改任何项目文件；不自动修复、不重存 Key、不发布后续任务 |
| 下一步 | **无自动下一步**；已停止并汇报，等待用户明确授权后再考虑入口提示文案与回归测试实施 |

---

## 26. AI 能力目录与凭据引用架构只读调查记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-AND-CREDENTIAL-REUSE-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 只读调查完成、已归档并停止。**未修改任何项目源码/测试/配置/数据库/凭据，未读取或输出 Key 明文，未调用真实供应商 API/产生费用，未执行 Git 写操作，未调用 M4，未创建 `projects/ROKIT/`**；仅写入报告、`REPORT-INDEX.json`、本检查点 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-and-credential-reuse--ARC-COLLAB-20261228-0004.md`（archive_id `ARC-COLLAB-20261228-0004`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-AND-CREDENTIAL-REUSE-001`） |
| 推荐架构 | **静态、版本化 AI Capability Registry + Credential Reference（仅主进程解析的元数据引用）+ Resolver/Policy + AuthAdapter**。消费者只保存 `credentialRef`；密钥只在 OS 凭据管理器存一份，不复制 Key；UI 分离「凭据存在 / 作用域匹配 / 能力权限未验证 / 已验证」 |
| 是否值得实施 | **值得实施，但必须先做引用层再做复用**；不得把 `llm-api-key` 复制到所有 `voice-cred:*` 槽位 |
| 现状事实 | 21 个 LLM 预设共用单一 `llm-api-key` 槽位（`index.html:3503-3546`、`secrets.js:20-21`）；8 个在线 TTS Provider + `local-xtts`，系统音色合计 93；语音独立 `voice-cred:<providerId>:api-key` 且禁止 `llm-api-key`（`credentials.js:20-24`）；无统一凭据/能力状态接口 |
| 严格隔离 | `minimax-native` 与 `aliyun-minimax` 永不合并发行方/认证/区域/配置；`volcengine-ark` 与 `volcengine-doubao-voice` 不可复用；`minimax-cn`/`minimax` 仅 Global 为 `minimax-native` 候选；`bigmodel`/`zhipu`、`kimi-cn`/`kimi`、`volcengine`/`byteplus` 各自独立；`custom` 不自动绑定任何能力；`local-xtts` 不进入在线凭据层 |
| 允许候选 | Phase 1 试点：`openai` ↔ `openai-gpt`（Bearer，需 Realtime 权限）、`gemini` ↔ `google-gemini`（Bearer / `x-goog-api-key`，需 Key 允许 TTS）；Phase 2：`deepseek`、MiniMax Global、阿里云百炼（需先有 region/workspace scope）；SiliconFlow 官方 TTS 存在但 Rokit 未接入，延后 |
| 最小可行阶段 | Phase 1：静态目录 v1 + Credential Registry/Resolver + 旧槽位按引用接纳（不复制密钥）+ OpenAI/Gemini 试点 + 只读状态 IPC/UI + 负向隔离测试；其他 Provider 保持旧行为 |
| 主要待核实 | `minimax-native` 的 `us-west` host（代码 `api-uw.minimax.io` vs 官方摘要 `api-us.minimax.io`）；MiniMax 订阅 Key 对语音模型权限；阿里云百炼默认 LLM endpoint 的 workspace/region 语义；SiliconFlow .cn/.com 账户隔离；多个 LLM-only 供应商官方 TTS 能力 |
| 待用户决定 | ① 共享凭据删除/吊销：全局 + 影响清单（建议）或按消费者解绑；② 显式挂接（建议）或自动复用；③ 阿里云百炼 LLM 是否加 region/workspace 选择器（建议 Phase 2）；④ 是否支持 MiniMax 中国站语音；⑤ 能力测试是否仅显式点击（建议是）；⑥ 同发行方不同产品是否允许在明示「权限未验证」后绑定 |
| 授权边界 | 本次仅只读检查与归档；未修改项目文件、未修复缺陷、未实施 Phase 1、未接续其他历史任务 |
| 下一步 | **无自动下一步**；已停止并汇报，等待用户回答产品问题并明确授权后再决定是否实施 Phase 1 |

---

## 27. AI 能力目录与凭据引用 Phase 1 技术方案修订记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PLAN-REVISION-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 技术方案修订完成并归档、已停止。**只修订方案，未修改任何源码/测试/运行配置/数据库/凭据/用户数据，未调用真实 API，未执行 Git 写操作，未调用 M4，未创建 `projects/ROKIT/`，未启动 Phase 1 开发**；仅写入本报告、`REPORT-INDEX.json`、本检查点 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-plan-revision--ARC-COLLAB-20261228-0005.md`（archive_id `ARC-COLLAB-20261228-0005`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PLAN-REVISION-001`；基础报告 `ARC-COLLAB-20261228-0004`） |
| 核心修订 | ① 旧 `Rokit/llm-api-key` 不再作为长期引用，必须显式一次性迁移/固定到独立 `credentialId` 与版本化 keytar 账户 `ai-cred:<id>:vN`；② 同发行方支持多份 Credential，消费者只保存 `credentialRef={credentialId, issuer}`，LLM Provider 切换不改变既有语音引用；③ 迁移写新账户→回读校验→元数据/绑定，失败补偿回滚并保留旧槽位，不复制到多个 Provider 槽位；④ 明确解绑/删除/吊销/轮换语义与确认/影响清单；⑤ VerificationRecord 绑定 Credential 版本、Provider、API 产品、作用域、模型/端点/测试时间，变化即失效；⑥ 七类错误分类保留原始错误码与脱敏原因；⑦ Capability 增加 `implementationStatus`，四轴分离（官方能力/账号权限/Rokit 实现/真实 API 验证） |
| Phase 1 范围 | 静态 Capability Catalog v1（21 LLM 预设 + 8 在线 TTS Provider + `local-xtts` 独立记录）+ Credential Registry/Resolver/Policy/AuthAdapter + 旧 `llm-api-key` 显式迁移/回滚/兼容 + 生命周期/验证记录/错误分类 + 只读状态 IPC/UI（八类状态，允许未验证显式挂接但明确标识）；试点仅 `openai` ↔ `openai-gpt`、`gemini` ↔ `google-gemini`；其余 19 个 LLM 预设与 6 个在线 TTS Provider 保持旧行为；XTTS-v2 独立运行 |
| 隔离规则 | `minimax-native` 与 `aliyun-minimax` 不共享；火山方舟与豆包语音不自动共享；MiniMax CN/Global 不自动共享；智谱不同站点、Kimi 不同站点、火山与 BytePlus、腾讯国内/新加坡均不自动共享；`custom` 不自动绑定；`local-xtts` 不进入在线凭据层；阿里云 Region/Workspace 与 MiniMax 中国站语音放 Phase 2 |
| 测试验收 | 测试矩阵覆盖：稳定 ID/多凭据；旧 `llm-api-key` 迁移成功/失败回滚/兼容；Provider/Region/Workspace/产品范围隔离；解绑/删除/吊销/轮换；版本变化后验证失效；IPC/配置/日志/错误明文泄漏；8 个在线 TTS Provider 回归；XTTS-v2 完整工作流回归；OpenAI/Gemini 两组显式挂接；dummy Key 安全；错误分类与 UI 状态。CI/普通自动化禁止调用真实供应商 API；真实测试须用户显式发起并另行取得费用授权 |
| 授权边界 | 本次仅方案修订与归档；未修改项目文件、未修复缺陷、未实施 Phase 1、未接续其他历史任务；原报告 `ARC-COLLAB-20261228-0004` 保留未覆盖 |
| 下一步 | **无自动下一步**；已停止并汇报，等待用户审阅修订方案并明确授权后再决定是否启动 Phase 1 开发 |

---

## 28. AI 能力目录与凭据引用 Phase 1 技术方案第二轮修订记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PLAN-REVISION-002）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 第二轮增量修订完成并归档、已停止。**只修订方案（含只读源码核实），未修改任何源码/测试/运行配置/SQLite 业务库/凭据/用户数据，未调用真实 API，未执行 Git 写操作，未调用 M4，未创建 `projects/ROKIT/`，未启动 Phase 1 开发**；仅写入新报告、`REPORT-INDEX.json`、本检查点 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-plan-revision-2--ARC-COLLAB-20261228-0006.md`（archive_id `ARC-COLLAB-20261228-0006`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PLAN-REVISION-002`；基础报告 `ARC-COLLAB-20261228-0005`，原报告 `0004` 均保留未覆盖） |
| 七项修订 | P0-1 Migration Journal（`ai_credential_migrations` 持久字段/状态机/启动恢复/故障恢复矩阵/崩溃注入方案；明确 keytar 与 SQLite 无跨存储原子事务，激活与绑定同一 SQLite 事务，未激活不可解析，旧槽位不丢）；P0-2 `credentialVersion`/`scopeRevision`/`scopeFingerprint` 职责与递增规则、VerificationRecord 全字段与失效矩阵；P0-3 配置兼容/凭据兼容/旧版运行时兼容三层边界，源码核实旧读取路径，LLM Provider 切换可能覆盖 `llm-api-key`，不承诺旧版恢复原凭据、禁止复制密钥到多槽位；P0-4 Operation Coordinator 覆盖 unbind/delete/revoke/rotate，条件更新+串行队列+Journal+在途租约+绑定引用计数，`delete_pending` 不伪装成功；P1-5 修正 Renderer 密钥边界矛盾，专用安全输入 IPC 短暂经过 Renderer 后主进程写入 keytar 并清空输入，不读已有密钥、不返回已有密钥、禁止通用 IPC 传明文；P1-6 取消八互斥枚举，改为 A 能力/B 凭据/C 作用域/D 验证四维独立状态与组合/优先级/硬阻断（含 OpenAI TTS、Gemini TTS、MiniMax 原生语音示例）；P1-7 `accountType=unknown` 允许保存与显式挂接，无要求不阻断，有要求显示未确认，不推断无权限 |
| 自检与测试 | 完成 13 项交叉一致性自检（均闭合，7 项待源码核实/实现期确认列于报告 §12.2）；新增 A–H 测试方案（迁移崩溃注入、迁移幂等、生命周期并发、版本失效、安全、Policy 全量负向隔离、UI 四维状态组合、原有在线 TTS/XTTS 回归）；仅制定方案，未执行真实 API 测试 |
| 范围边界 | Phase 1 仍仅 `openai` ↔ `openai-gpt`、`gemini` ↔ `google-gemini` 两组显式挂接；其余 19 个 LLM 预设与 6 个在线 TTS Provider 保持不变；XTTS-v2 独立；阿里云 Region/Workspace 与 MiniMax 中国站语音留 Phase 2 |
| 审阅结论 | 方案完整、自洽、可独立阅读，**具备进入最终架构审阅条件**；待用户/架构审阅后另行明确授权才启动 Phase 1 开发 |
| 授权边界 | 本次仅方案修订与归档；未修改项目文件、未修复缺陷、未实施 Phase 1、未接续其他历史任务 |
| 下一步 | **无自动下一步**；已停止并汇报，等待用户与架构审阅确认后再决定是否另立 Phase 1 开发任务 |

---

## 29. AI 能力目录与凭据引用最终架构修正记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PLAN-REVISION-003）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 最终架构定向修正完成并归档、已停止。**仅修订架构方案文档，未修改任何源码/测试代码或配置/运行配置/SQLite 数据库/运行数据/凭据，未读取修改迁移删除创建真实凭据，未执行任何真实 API 请求，未启动 Phase 1 开发，未创建修改实际 Capability Registry 或 Credential Registry，未执行 Git 写操作，未调用 M4**；仅写入本报告、`REPORT-INDEX.json`、本检查点 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-final-architecture-revision--ARC-COLLAB-20261228-0007.md`（archive_id `ARC-COLLAB-20261228-0007`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PLAN-REVISION-003`；基础报告 `0006`，历史 `0004`/`0005`/`0006` 均保留未覆盖） |
| 修正一（P0 租约竞争窗口） | 请求必须先取得持久化租约再读取密钥；`ai_credential_leases` 记录 leaseId/credentialId/credentialVersion/processInstanceId/acquiredAt/expiresAt/status；租约获取与状态检查在同一 `BEGIN IMMEDIATE` SQLite 写事务中原子完成；仅 `active` 且无阻塞操作可取得新租约；删除/吊销同机制先阻塞（`deleting`/`revoking`）再等待有效租约归零后清理；TTL/续期/异常退出/重启清理及多实例 `processInstanceId` 区分；不使用内存计数作为安全依据 |
| 修正二（P1 Journal 统一） | 唯一正式表 `ai_credential_operations`（operationId/kind/credentialId/sourceCredentialId/targetCredentialVersion/phase/status/operationSnapshot/completedActions/pendingActions/lastError/createdAt/updatedAt/completedAt）；kind 支持 migration/delete/revoke/rotate；各 kind 完整合法 phase、进入条件、已完成动作、失败处理、可重试/需补偿/人工处理、允许新请求规则统一；删除流程 `secret_deleting` 已纳入统一枚举；无表名混用与未定义 phase |
| 修正三（P1 生命周期恢复） | 统一启动恢复顺序（初始化 SQLite/Registry → 检查上一进程遗留租约 → 加载所有未完成操作 → Coordinator 按 kind+phase+status+snapshot+completedActions+pendingActions 幂等恢复 → 一致性校验 → 才开放 Resolver）；分别定义 migration/delete/revoke/rotate 恢复规则；恢复失败保留 Journal 与脱敏错误并保持安全阻断，不静默 active，不影响无关 Credential；revoke 清理失败绝不恢复授权；rotate 已切换不得因旧清理失败回退 |
| 故障注入 | 新增 13 类场景矩阵（租约前后并发删除/吊销、deleting 在途请求、删除中途崩溃、多版本部分删除失败、吊销提交后/清理失败崩溃、轮换切换前/切换后/旧清理失败崩溃、重复恢复、遗留租约与未完成操作并存、不同 Credential 互不干扰），列明初始状态/故障位置/重启后状态/是否允许新请求/密钥状态/Journal 最终状态；本轮仅测试设计不执行 |
| 完整性自检 | 12 项全部通过设计检查：租约与状态变更原子化、无先读密钥后租约、无内存计数安全依赖、唯一表名、全 kind phase 定义、示例字段一致、删除/吊销/轮换均有恢复、启动恢复覆盖所有未完成操作、恢复幂等、失败安全阻断、13 类故障覆盖、未改变已通过架构与 Phase 1 范围 |
| 范围与保留 | 保留静态版本化 Capability Registry、独立 Credential Registry、Resolver/Policy/AuthAdapter、OS 凭据管理器+SQLite 非敏感元数据、Renderer 不读/不返回已有密钥、三版本字段、VerificationRecord 绑定、三层兼容、`accountType=unknown` 策略、隔离规则；Phase 1 仍仅 `openai` ↔ `openai-gpt`、`gemini` ↔ `google-gemini`，其余在线 TTS 保持旧行为，XTTS-v2 独立，真实 API 测试仅用户显式发起并单独授权费用 |
| 审阅结论 | **建议进入最终架构审阅**；无阻止架构方向/Phase 1 规划的问题；§7 列出明确限制与 Phase 1 开工前/实现期待定项（单实例/多实例策略、TTL/续期、事务配置等） |
| 下一步 | **无自动下一步**；已停止并汇报，等待用户与最终架构审阅确认后再决定是否另行明确授权启动 Phase 1 开发 |

---

## 30. AI 能力目录与凭据引用租约续期与删除阶段原子性增量修订记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PLAN-REVISION-004）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 增量修订完成并归档、已停止。**仅修订架构方案文档与 AgentHub 档案**；未修改任何源码/测试/配置/数据库/运行数据/真实凭据，未执行真实 API 请求、Git 写操作、M4 调用或 Phase 1 开发 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-lease-renewal-revision--ARC-COLLAB-20261228-0008.md`（archive_id `ARC-COLLAB-20261228-0008`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PLAN-REVISION-004`；基础 `0007`，历史 `0004`–`0007` 均保留未覆盖） |
| P0-1 续期 SQL | 增加 `AND expires_at > ?`，最后参数为续期事务内取得的 `txNow`；过期租约不可续期复活；影响行数 0 即失败；失败后停止使用原租约，继续只能重新走完整 `acquireLease` 流程 |
| P0-2 续期事务 | 续期必须在单个 `BEGIN IMMEDIATE` 事务内完成租约存在/上下文一致/`status='active'`/未过期/Credential 状态与版本/无阻塞 delete/revoke 检查、条件更新、影响行数检查、提交或回滚 |
| P0-3 删除阶段推进 | `waiting_for_leases` → `secret_deleting` 必须在同一 `BEGIN IMMEDIATE` 事务内检查操作状态、按统一谓词统计有效租约并在为零时推进阶段；提交后方可执行 OS 凭据管理器密钥删除 |
| P0-4 并发时序 | 明确续期先提交与删除先提交两种时序；SQLite 写事务串行化保证删除要么看到续期后的有效租约并继续等待，要么在删除阶段提交后旧租约续期必失败 |
| 新增故障注入 | 新增场景 14–20：已过期租约续期失败、未过期续期成功、续期先提交、删除先提交、`secret_deleting` 后旧租约续期失败、续期事务中断不复活、续期失败后重新申请在删除/吊销阻断下失败；每项含前置状态/故障点/数据库与操作状态/读密钥与执行请求许可/不变量 |
| 完整性自检 | 10 项全部通过设计检查；保留原架构、四类操作恢复、兼容与隔离规则、Phase 1 仅 OpenAI/Gemini 两组试点、其余在线 TTS 旧行为与 XTTS-v2 独立 |
| 一致性提醒 | Revoke `secret_deleting` 与 Rotate `old_secret_deleting` 清理前也应复用同一有效租约谓词，属既有规则实现一致性要求，不扩展本轮设计；无其他阻塞架构问题 |
| 审阅结论 | 具备进入最终架构审阅/确认条件 |
| 下一步 | **无自动下一步**；已停止并汇报，等待用户与最终架构审阅确认后再决定是否另行明确授权启动 Phase 1 开发 |

---

## 31. AI 能力目录与凭据引用 Phase 1 实施记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE1-IMPLEMENTATION-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ Phase 1 实施完成并归档、已停止（未提交/未推送；不启动 Phase 2、不扩大 Provider、不自行真实 API 验证） |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase1-implementation--ARC-COLLAB-20261228-0009.md`（archive_id `ARC-COLLAB-20261228-0009`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PHASE1-IMPLEMENTATION-001`；依据 `0004`–`0008`，历史报告保留） |
| 核心模块 | `electron/ai/`：`capability-catalog.js`、`secret-store.js`、`registry.js`、`lease-manager.js`、`error-classifier.js`、`policy.js`、`auth-adapter.js`、`resolver.js`、`coordinator.js`、`service.js` |
| 主进程接入 | `main.js` 创建服务、11 IPC（`ai-capability:list` / `ai-credential:*`）与 `isTrustedSender`、初始化顺序 `recoverLeases → recoverAllOperations → validateConsistency` 后才创建窗口；无自动迁移；`preload.js` 仅暴露 11 个窄方法；`index.html` 设置页新增 AI 凭据管理动态面板（密码输入、提交前清空、显式确认） |
| 数据与安全 | 非敏感元数据表 `ai_credentials` / `ai_credential_bindings` / `ai_credential_verifications` / `ai_credential_operations` / `ai_credential_leases` / `ai_process_instances`；密钥仅 OS 凭据管理器 `Rokit/ai-cred:<credentialId>:v<n>`；SQLite 与配置文件仅非敏感引用；`credentialVersion`/`scopeRevision`/`scopeFingerprint` 分离；VerificationRecord 绑定上下文 |
| 租约与操作 | 统一 `BEGIN IMMEDIATE`；有效租约 `status='active' AND expires_at > txNow`；续期含全部上下文与 `expires_at > ?`（最后参数事务 `txNow`）、影响行数 1、过期不可复活；Delete `waiting_for_leases→secret_deleting` 与有效租约统计同事务、提交后删密钥；Revoke/Rotate 清理复用有效租约谓词；四类操作崩溃恢复与只读一致性校验 |
| 试点 | 在线 TTS：`openai-gpt`→`tts:openai-gpt.content`、`google-gemini`→`tts:google-gemini.content`；LLM：`openai`→`llm:openai.chat`、`gemini`→`llm:gemini.chat`；仅显式 `credentialRef`/显式引用走 Resolver+租约，失败关闭且不泄漏密钥；旧槽位/无引用/非试点保持旧行为；XTTS-v2 独立 |
| 测试 | 新增 AI 4 文件 **55/55**（`ai-smoke` 1、`ai-capability-registry` 17、`ai-lease-coordinator` 23、`ai-integration-ipc` 14）；相关既有回归 20 文件 **298/321**，唯一失败 `tests/store.test.js` 3/23 为既有 better-sqlite3 ABI 135 vs 137 环境基线；`node --check` 全通过；未减少既有断言 |
| 真实 API / 真实凭据 | 未调用真实 OpenAI/Gemini API，未产生费用；未读取/导出/修改/迁移真实用户密钥、配置或运行数据库；测试均为临时 SQLite、内存凭据后端、mock fetch/WebSocket |
| Git | 未执行 commit/push/reset/checkout/clean/stash；仅只读 `git status`/`git diff`；不覆盖既有工作区修改/未跟踪文件 |
| 下一步 | **无自动下一步**；等待用户决定是否另行授权 Phase 2、真实 API 验证或实机 UI/keytar 点检 |

---

## 32. AI 能力目录与凭据引用 Phase 1 独立验收核查记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE1-ACCEPTANCE-AUDIT-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 严格只读独立验收核查完成并归档、已停止；未修改项目源码/测试/配置/依赖，未重建原生模块，未访问真实凭据/真实 API，未执行 Git 写操作，未调用 M4，未启动 Phase 2 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase1-acceptance-audit--ARC-COLLAB-20261228-0010.md`（archive_id `ARC-COLLAB-20261228-0010`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PHASE1-ACCEPTANCE-AUDIT-001`；历史 `0004`–`0009` 保留未覆盖） |
| 场景 20 | **源码逻辑满足，但无独立 20a/20b 自动化测试**（P1-1）：`lease-manager.js:51-86` acquire 在 `BEGIN IMMEDIATE` 内先按 Credential 状态返回 `credential_*`；`renewLease`（89-138）含 `expires_at > txNow` 与 `changes===1` 防复活；`resolver.js:133-235` 策略→租约→读密钥。现有测试仅部分重叠，不能替代场景 20 |
| store.test.js | **23 项失败根因＝既有 better-sqlite3 ABI 不匹配**（非 Phase 1 回归）：Node v24.21.0（ABI 137）加载按 ABI 135 编译的 better-sqlite3@11.10.0 原生模块，`new Database` 抛 `ERR_DLOPEN_FAILED`；Store 捕获后置 `mode=error`，首项断言与其余 22 项级联失败；`tests/helpers/plan-store.js` 已有记载；`store.js`/`store.test.js` 为 Phase 1 前既有未提交修改 |
| 生产接线 | **核心成立，未发现 P0**：Resolver/租约/四类操作/IPC 11 通道/Preload 窄 API/主进程初始化顺序均源码证实；相关 AI 测试本轮复核 **54/54 通过**（lease-coordinator 23、capability-registry 17、integration-ipc 14） |
| 发现问题 | **P1-1** 场景 20 缺独立测试；**P1-2** 显式畸形/空白 `credentialRef` 在 LLM（`llm.js:32-43,453,481`）与 TTS（`online-tts-service.js:181-187,368-379,1649`）归一化为 null 后回退旧凭据路径而非失败关闭；**P2-1** 生产 LLM/TTS 未调用续期，依赖 120s TTL；**P2-2** 场景 16 第二用例断言偏弱；**P2-3** better-sqlite3 ABI 既有环境基线 |
| 验收建议 | **有条件通过**（非无条件通过）：补齐 P1-1/P1-2 并确认 P2-1 后，再申请最终验收确认；store 失败作为独立环境事项处理，不以弱化测试掩盖 |
| 下一步 | **无自动下一步**；已停止并汇报，等待用户决定下一步（是否补测/修复/授权处理 ABI 等） |

---

## 33. AI 能力目录与凭据引用 Phase 1 验收问题修复实施记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE1-ACCEPTANCE-FIX-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 四项验收问题最小修复完成并归档、已停止；未调用真实 API/未访问或迁移真实凭据、未重建依赖/原生模块、未执行 Git 写操作、未调用 M4/子 Agent、未启动 Phase 2 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase1-acceptance-fix--ARC-COLLAB-20261228-0011.md`（archive_id `ARC-COLLAB-20261228-0011`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PHASE1-ACCEPTANCE-FIX-001`；依据 `0010`，历史 `0004`–`0010` 保留未覆盖） |
| P1-1 场景 20 | 在 `tests/ai-lease-coordinator.test.js` 新增独立 `Scenario 20`（20a/20b）：覆盖 deleting/delete_pending/revoked/revoking + 未完成操作 + 过期旧租约，验证 renew 返回 `lease_expired`、重新 acquire 被对应 `credential_*` 阻断、租约行/数量/操作 phase/status/updatedAt/凭据状态/密钥保持不变且未读密钥；未改生产并发语义 |
| P1-2 失败关闭 | `llm.js` 新增 `readPilotCredentialRef` 三态（none/valid/invalid），invalid 在 Resolver 前返回 `credential_unavailable`/`invalid_credential_ref`；`settings-ipc.js` 保留畸形条目/损坏 KV 标记；`main.js` KV 读写与绑定变更不静默丢弃畸形引用；`online-tts-service.js` 持久化 `credentialRefInvalid`，status/synthesis 失败关闭，`setCredentialRef` 拒绝畸形且保留已有引用；未配置仍走旧路径 |
| P2-1 请求预算 | `lease-manager.js` 新增 `computeLeaseBoundedTimeoutMs`（保留 120s TTL；预留 `min(floor(ttl*0.1),10000)`，默认最大 110000ms）；LLM 将 `settings.timeout` 夹到预算且定时器覆盖 fetch+body，`finally` 清理并释放租约；TTS 将预算传给 adapter/synthesize 并在 `finally` 释放；未引入续期或无限延长 TTL |
| P2-2 场景 16 | 增强第二用例：reasonCode/validLeases、操作 phase/status/updatedAt、租约行不变、租约总数、凭据状态、密钥保留，以及旧租约过期后同一 delete 恢复完成清理；场景 16 与 20 保持独立 |
| 测试 | 新增 `tests/ai-credential-ref-fail-closed.test.js` 10/10；修改 `tests/ai-lease-coordinator.test.js` 25/25（原 23 + 新 2）；既有 `ai-capability-registry` 17 + `ai-integration-ipc` 14 + `settings-ipc` 23 = 54/54；相关 LLM/TTS/Provider 16 文件 197/197；本轮 21 文件合计 **286/286 通过**；7 文件 `node --check` 通过。`tests/store.test.js` 未重跑，既知 better-sqlite3 ABI 135 vs Node ABI 137 基线不变 |
| 工作区 | 修改 `electron/ai/lease-manager.js`、`electron/llm.js`、`electron/settings-ipc.js`、`electron/main.js`、`electron/voice/online-tts-service.js`、`tests/ai-lease-coordinator.test.js`；新增 `tests/ai-credential-ref-fail-closed.test.js`；既有未提交/未跟踪文件均保留 |
| 残余风险 | 超过租约预算的请求会被主动超时而非续期；TTS 状态对从未创建凭据的有效显式引用返回 `not_configured` 并阻断，实际合成返回 `credential_not_found`；store ABI 为独立环境基线 |
| 结论/下一步 | 四项范围内未发现新增 P0/P1/P2，不建议放宽断言；**建议进入最终验收**。**无自动下一任务**；已停止并汇报，等待用户最终验收或另行授权 |

---

## 34. AI 能力目录与凭据引用 Phase 1 租约剩余有效期预算审计与修复记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE1-LEASE-REMAINING-TIME-AUDIT-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 缺陷确认、最小修复、回归与归档完成并已停止；未调用真实 API/真实凭据或生产数据库，未修改依赖或重建原生模块，未执行 Git 写操作，未调用 M4/子 Agent，未启动 Phase 2 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase1-lease-remaining-time-audit--ARC-COLLAB-20261228-0012.md`（archive_id `ARC-COLLAB-20261228-0012`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PHASE1-LEASE-REMAINING-TIME-AUDIT-001`；依据 `0011`，历史 `0004`–`0011` 保留未覆盖） |
| 缺陷确认 | 原 `computeLeaseBoundedTimeoutMs` 使用完整 TTL（`expiresAt - acquiredAt`），未减请求开始前已消耗时间；晚启动请求仍可能得到 110000ms；无效/缺失租约回退原始超时 |
| 预算修复 | `electron/ai/lease-manager.js` 17–35 行：新增可选 `nowMs`；按 `remaining = min(expiresAt - now, ttl)` 计算，维持 `reserve = min(floor(ttl*0.1),10000)` 与默认 120s TTL；缺失/无效/过期/余量不足返回 0 失败关闭，不回退原始超时 |
| LLM/TTS | `electron/llm.js` 502–515 行、`electron/voice/online-tts-service.js` 1714–1733 行：预算非正数时在发请求前拒绝（`lease_budget_exhausted`）并显式释放已取得租约；LLM 的 `AbortController` 覆盖 fetch+响应体、TTS 将同一 `effectiveTimeoutMs` 传给 `createContentAdapter` 与 `adapter.synthesize`，均在 `finally` 释放租约 |
| adapter 核查 | OpenAI GPT Realtime 定时器 + `cleanup/closeSocket`；Gemini `runtime.withTimeoutAndSignal` + `httpClient.request({timeoutMs, retries:0})`；未忽略超时，未修改 adapter 代码；既有 provider/service 超时测试通过 |
| 测试 | `tests/ai-credential-ref-fail-closed.test.js` 更新/新增 A–D 预算与 E 端到端共 17/17 通过；`tests/ai-integration-ipc.test.js` 4 个既有租约集成测试仅将 fixture 时钟对齐 `Date.now()`（不放宽断言）后 14/14 通过；相关回归 23 文件 **331/331 通过**；5 个改动/测试文件 `node --check` 通过 |
| 工作区 | 修改 `electron/ai/lease-manager.js`、`electron/llm.js`、`electron/voice/online-tts-service.js`、`tests/ai-credential-ref-fail-closed.test.js`、`tests/ai-integration-ipc.test.js`；既有未提交/未跟踪修改均保留 |
| 残余风险 | 不续期且默认 120s TTL 不变，超预算请求会在发起前拒绝或主动超时；未调用真实 API；GPU/网络与真实凭据未验证；`tests/store.test.js` ABI 环境基线未变 |
| 结论/下一步 | 缺陷已修复且验证通过，**建议进入 Phase 1 最终验收**。**无自动下一任务**；已停止并汇报，等待用户验收或另行授权 |

---

## 35. AI 能力目录与凭据引用 Phase 2 架构与实施规划修订稿归档记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE2-ARCHITECTURE-ARCHIVE-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 纯文档归档完成并已停止。未修改源码/测试/配置/依赖/运行数据库，未读取/迁移/修改真实凭据，未调用真实 API，未执行 Git 写操作，未调用 M4，未启动 Phase 2A 或任何代码实施任务，未覆盖/删除既有历史报告 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase2-architecture-revision--ARC-COLLAB-20261228-0013.md`（archive_id `ARC-COLLAB-20261228-0013`；归档任务 `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2-ARCHITECTURE-ARCHIVE-001`；规划任务 `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2-ARCHITECTURE-REVISION-001`；历史 `0004`–`0012` 保留未覆盖） |
| 阶段状态 | Phase 1 已正式验收通过；**Phase 2 目前处于规划阶段**；**Phase 2A 尚未启动** |
| 规划要点 | Provider 顺序：DeepSeek → 阿里云 → MiniMax / 火山引擎 → SiliconFlow；SiliconFlow 独立评估；跨产品凭据严格隔离（官方认证关系明确 + 用户明确授权 + Rokit 策略检查通过）；不自动迁移旧凭据；不自动执行真实 API 测试；每个子阶段完成后停止等待验收 |
| 归档内容 | 完整保留规划修订稿 §0–§9：规划决定、总体架构原则、官方能力与认证调查结论、Credential Registry 增量规范、AuthAdapter 增量规范、VerificationRecord 增量规范、Phase 2 实施路线图、统一测试与验收标准、开发权限与执行边界、当前阶段结论 |
| 索引与校验 | `REPORT-INDEX.json` 实际维护路径 `collaboration/reports/index/REPORT-INDEX.json` 已追加至 24 条并可正常解析；报告文件存在且包含完整必需章节与状态声明；本检查点已追加 §35 |
| 下一步 | 等待用户审阅与下一步指示；**不得自动启动 Phase 2A 或任何代码开发任务** |

---

## 36. AI 能力目录与凭据引用 Phase 2B 阿里云 DashScope / Qwen TTS 与 CosyVoice 接入实施记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE2B-ALIYUN-DASHSCOPE-INTEGRATION-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 实施、测试、安全审查与归档完成并已停止；未调用真实阿里云/百炼/DashScope API，无费用；未读取/导出/迁移/修改真实 API Key、OS 凭据或运行数据库；未修改 XTTS-v2、Phase 1 OpenAI/Gemini 与 Phase 2A DeepSeek 行为；未实现 Phase 2C/2D；未执行 Git 写操作；未调用 M4/子 Agent |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase2b-aliyun-dashscope-integration--ARC-COLLAB-20261228-0015.md`（archive_id `ARC-COLLAB-20261228-0015`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2B-ALIYUN-DASHSCOPE-INTEGRATION-001`；关联 `0014`/`0013`/`0012`/`0009`，历史保留未覆盖） |
| Catalog / Provider | `electron/ai/capability-catalog.js` 新增 Pilot `tts:aliyun-qwen.content`、`tts:aliyun-cosyvoice.content`（Pilot 6→8），含 issuer=`aliyun-bailian`、独立 apiProduct（`bailian-qwen-tts`/`bailian-cosyvoice-tts`）、authScheme=`bearer`、Regions `cn-beijing/ap-southeast-1/eu-central-1`、`workspaceRequired=true`、账号类型 `payg/unknown`、已确认 `endpointProfile`（Host `{workspaceId}.{region}.maas.aliyuncs.com`，路径 `/api/v1/services/audio/tts/SpeechSynthesizer`）；另新增 Qwen/CosyVoice 克隆、声音设计、声音管理 6 个**非 Pilot、未实现、未确认**能力（唯一 apiProduct/consumerId、`officialAvailability.status='unverified'`、`endpointProfile.confirmed=false`、`reusable=false`），不可创建/绑定/解析；既有 `tts:aliyun-minimax.content`、`llm:aliyun.chat` 保持非 Pilot/非复用并仅补 `authScheme='bearer'`；Provider `qwen-tts.js`/`cosyvoice-tts.js` 导出 issuer/apiProduct/authScheme/workspaceRequired/endpointProfile/voiceManagement 元数据，明确 `voiceDesign=false`、`voiceManagement=false`、不实现克隆/设计/管理 |
| 隔离与策略 | `electron/ai/policy.js` 新增 `endpointProfileId` 与按凭据 Region+Workspace 派生的 `endpointHost` 校验，不匹配返回 `scope_mismatch`（`endpoint_profile`/`endpoint_host`）；创建凭据要求显式 Region 与 Workspace（缺 Workspace/非法 Region 拒绝）；绑定校验 issuer/capability/consumer/apiProduct；跨产品绑定须显式 `productScopeConfirm` 且覆盖已绑定能力（否则 `product_scope_unconfirmed`）；Qwen↔CosyVoice 默认不共享，仅显式确认双产品 + Policy 通过时逐能力授权；克隆/设计/管理不可借用在线合成凭据；`updateScope` 改变 Region/Workspace 重算 `scopeFingerprint`、递增 `scopeRevision` 并使旧 VerificationRecord 失效 |
| 服务接入 | `electron/voice/online-tts-service.js` 将 `aliyun-qwen`/`aliyun-cosyvoice` 加入 Pilot 映射；新增 Region/Workspace/endpointProfileId/endpointHost 非敏感解析上下文并传入 status/resolve；Pilot 经 `saveProvider` 提交明文 `apiKey` 拒绝（`secure_input_required`）；显式有效 `credentialRef` 经 Resolver/策略/租约解析并作为权威状态来源，畸形引用 `credentialRefInvalid` 失败关闭，缺失/撤销/Scope 不匹配均失败关闭且不回退旧槽；无引用保持旧路径；仅对阿里云 Provider 在显式引用路径补充由已验证上下文派生的非敏感绑定以通过 Provider 既有校验（其他 Pilot 绑定行为不变）；租约先于读取密钥、超时受剩余预算约束（`lease_budget_exhausted`）、成功/失败 `finally` 释放租约；`service.js`/`resolver.js` 公开能力元数据补 `authScheme`/`endpointProfile` 且维持 `secretValue` 不可枚举 |
| 测试 | 新增 `tests/ai-aliyun-phase2b-integration.test.js` 11/11（Catalog/Provider 元数据、Region/Workspace 创建绑定与解析隔离、API Product 隔离、显式跨能力确认、克隆/设计/管理拒绝、畸形/缺失/撤销引用失败关闭、旧槽兼容且不自动迁移/绑定、租约超时/并发、真实 Qwen Provider + Mock HTTP、Scope 指纹与验证失效）；更新 3 个既有 Pilot 计数断言（6→8）；AI/语音定向回归 18 文件 **298/298**；扩展语音回归 14 文件 **134/134**；语音引擎/Store 批次 10 文件 237 通过 / 24 失败为既有基线（`store.test.js` 23 项 better-sqlite3 ABI 135 vs 137；`voice-engine-pages.test.js` 1 项既有 step=14 占位断言，未改相关文件）；`node --check` 全部通过 |
| 工作区 / 索引 | 修改 `electron/ai/{capability-catalog,policy,service,resolver}.js`、`electron/voice/providers/{qwen-tts,cosyvoice-tts}.js`、`electron/voice/online-tts-service.js`、`tests/ai-aliyun-phase2b-integration.test.js`、`tests/ai-{capability-registry,integration-ipc,deepseek-integration}.test.js`；`REPORT-INDEX.json` 追加至 26 条；既有工作区未提交/未跟踪修改全部保留；未创建 `projects/ROKIT/` |
| 未实现/未确认 | 真实阿里云 API 验证未执行；克隆/声音设计/声音管理官方 API 产品/路径/权限/端点未确认、仅建模；真实 keytar/Electron UI 手动冒烟未执行；无专用 UI 页面；Phase 2C/2D 未开始 |
| 下一步 | **无自动下一任务**；已停止并汇报，等待用户决定是否授权 Phase 2C2、真实 API 验证或其他工作 |

---

## 37. AI 能力目录与凭据引用 Phase 2C1 MiniMax 中国区/全球区 HTTP/WebSocket TTS 接入实施记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE2C1-MINIMAX-INTEGRATION-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 实施、测试、安全审查与归档完成并已停止；未调用真实 MiniMax API，无费用；未读取/导出/迁移/修改真实 API Key、OS 凭据或运行数据库；未修改 XTTS-v2、Phase 1 OpenAI/Gemini、Phase 2A DeepSeek、Phase 2B 阿里云行为；未实现 Phase 2C2/2D；未执行 Git 写操作；未调用 M4/子 Agent |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase2c1-minimax-integration--ARC-COLLAB-20261228-0016.md`（archive_id `ARC-COLLAB-20261228-0016`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2C1-MINIMAX-INTEGRATION-001`；关联 `0015`/`0014`/`0013`/`0012`/`0009`，历史保留未覆盖） |
| 官方核验 | Global 默认 `api.minimax.io` / 备选 `api-uw.minimax.io`（US West）；China 默认 `api.minimax.cn` / 备选 `api-bj.minimaxi.com`（North China）；旧 `api.minimaxi.com` 可用但未静默选用；HTTP `/v1/t2a_v2`、WS `/ws/v1/t2a_v2`、Bidi `/ws/v1/t2a_v2_bidi`；认证均为 `Authorization: Bearer <API_key>`；当前 T2A v2 文档无 GroupId（Admin API 说明无需 `group_id`，M Plan 留空），旧中国区 FAQ/错误 1003 存在 GroupId 歧义；PAYG 与 M Plan 订阅 Key（常 `sk-cp-`）均支持 Speech 但独立不可互换 |
| Catalog / Endpoint Profile | `electron/ai/capability-catalog.js` 新增 4 个 Pilot（Pilot 8→12）：`tts:minimax-native.content`/`minimax-native-cn.content`/`minimax-native-ws.content`/`minimax-native-cn-ws.content`；独立 apiProduct（`minimax-t2a-v2`/`-cn`/`-ws`/`-ws-cn`）、`authScheme:'bearer'`、`allowedAccountTypes:['payg','subscription']`、`reusable:true`；4 个已确认 Endpoint Profile（`minimax-global-t2a-v2-http-v1`、`minimax-cn-t2a-v2-http-v1`、`minimax-global-t2a-v2-ws-v1`、`minimax-cn-t2a-v2-ws-v1`），`regionScoped:true`、`workspaceScoped:false`、`groupIdRequired:false`、`confirmed:true`；GroupId 策略 `groupIdScopeField:'workspaceId'`、`workspaceDeclaredMustMatch:true`、`groupIdAppliesTo:['http']` 或 `[]`（WS）；新增 Bidi 非 Pilot/`not_implemented`；Global clone 保持既有非 Pilot 实现，China clone 与 Global/China design/management 为 `not_implemented`、未确认 profile |
| 隔离与策略 | `electron/ai/policy.js` 支持 `hostByRegion` 按凭据 Region 推导并校验 `endpointHost`，HTTP 声明 `workspaceId` 必须一致，WS 声明即拒绝；`electron/ai/coordinator.js` 的 `evaluationContext` 改为按 `endpointProfile.hostByRegion[region]` 派生 Host（修复 us-west/cn-north 创建/绑定误报 `scope_mismatch`/`endpoint_host`）；中国区/全球区 issuer/Region/Host/产品严格隔离，跨能力复用须显式 `productScopeConfirm` + 逐能力 Policy；未知账号类型创建与直接插入凭据的预览/合成都失败关闭；不自动迁移旧凭据/不自动建 ConsumerBinding；`scopeFingerprint`/`scopeRevision`/VerificationRecord 语义保持 |
| Provider / 服务接入 | 新增 `electron/voice/providers/minimax-native-cn-tts.js`（China HTTP）与 `minimax-native-ws-tts.js`（Global/China WS，官方事件顺序 `connected_success`→`task_start`/`task_started`→`task_continue`→音频分片+`is_final`→`task_finish`/`task_finished`，`task_failed`/非零 `base_resp`/提前关闭/缺最终音频失败关闭）；`minimax-native-tts.js` 补 `providerMeta`；`online-catalog.js` 注册；`online-tts-service.js` 四 Provider 纳入 Pilot 映射、引擎列表 11 项、HTTP 整段响应 vs WS 流式元数据准确、租约覆盖请求生命周期且超时受剩余预算约束、成功/失败/取消释放租约、WS 取消关闭 socket、Pilot 拒绝明文 `apiKey`、显式有效引用失败关闭不回退旧槽、无引用保持旧路径；错误与供应链回显密钥均脱敏 |
| 测试 | 新增 `tests/ai-minimax-phase2c1-integration.test.js` **16/16**（Catalog/元数据、中国区/全球区隔离、GroupId 正负向、键类型、显式绑定/跨能力、畸形/缺失/撤销引用失败关闭、旧槽不自动迁移、HTTP 租约/超时/元数据、WS 事件顺序/失败/超时/取消/元数据、非 Pilot/Bidi、密钥不泄漏、out-of-scope 保留）；更新 `ai-capability-registry`、`ai-deepseek-integration`、`ai-integration-ipc`、`voice-phase3-provider`、`voice-phase3-service` 断言；目标回退集 6 文件 **102/102**；AI/语音广泛回退 38 文件 **557 通过 / 1 失败**（唯一失败 `ai-voice-cleanup.test.js:237` 静态正则期望 `app.whenReady().then(() => {` 而既有 `electron/main.js` 为 `then(async () => {`，本任务未改 `main.js`，属既有无关基线）；既有 `store.test.js` 23（ABI）、`voice-engine-pages.test.js` 1（UI 占位）不变；`node --check` 通过 |
| 工作区 / 索引 | 修改 `electron/ai/{capability-catalog,policy,coordinator}.js`、`electron/voice/online-catalog.js`、`electron/voice/online-tts-service.js`、`electron/voice/providers/{minimax-native-tts,minimax-native-cn-tts,minimax-native-ws-tts}.js`、`tests/ai-minimax-phase2c1-integration.test.js` 及 5 个既有测试断言；`REPORT-INDEX.json` 追加至 27 条；既有工作区未提交/未跟踪修改全部保留；未创建 `projects/ROKIT/` |
| 未实现/未确认 | 真实 MiniMax API 验证未执行；GroupId 历史歧义与备选 Host 区域映射待官方复核；M Plan vs PAYG 可用性细分未建模；Bidi/中国区克隆/声音设计/声音管理未实现；真实 keytar/Electron UI 手动冒烟未执行；Phase 2C2/2D 未开始 |
| 下一步 | **无自动下一任务**；已停止并汇报，等待用户决定是否授权 Phase 2C2、真实 API 验证或其他工作 |

---

## 38. AI 能力目录与凭据引用 Phase 2C2 火山引擎方舟 LLM 与豆包语音 Provider 接入实施记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE2C2-VOLCENGINE-INTEGRATION-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 实施、测试、安全审查与归档完成并已停止；未调用真实火山引擎/方舟/豆包 API，无费用；未读取/导出/迁移/修改真实 API Key、OS 凭据或运行数据库；未修改 XTTS-v2、Phase 1 OpenAI/Gemini、Phase 2A DeepSeek、Phase 2B 阿里云、Phase 2C1 MiniMax 行为；未实现 Phase 2D；未执行 Git 写操作；未调用 M4/子 Agent |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase2c2-volcengine-integration--ARC-COLLAB-20261228-0017.md`（archive_id `ARC-COLLAB-20261228-0017`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2C2-VOLCENGINE-INTEGRATION-001`；关联 `0016`/`0015`/`0014`/`0013`/`0009`，历史保留未覆盖） |
| 官方核验 | 方舟 LLM：`https://ark.cn-beijing.volces.com/api/v3/chat/completions`，`Authorization: Bearer <API Key>`，Model ID/Endpoint ID 为请求级 `model` 非凭据 Scope；豆包 Seed TTS 3.0 HTTP：`POST https://voice.cn-beijing.volces.com/api/v3/text-to-speech/{voice_id}/streaming`，`X-Api-Key`，不使用 `X-Api-Resource-Id`，JSONL/base64 响应；豆包 V3 WS 单向 `wss://openspeech.bytedance.com/api/v3/tts/unidirectional/stream` 与双向 `.../api/v3/tts/bidirection` 均 `X-Api-Key` + 必选 `X-Api-Resource-Id`（`seed-tts-2.0`/`seed-icl-2.0`）与二进制协议；目标接口均不要求 HMAC256 |
| Catalog / Endpoint Profile | `electron/ai/capability-catalog.js` 将 `llm:volcengine.chat`（issuer `volcengine-ark`、apiProduct `ark-chat`、`bearer`、profile `volcengine-ark-chat-v3`、Region `cn`）与 `tts:volc-doubao.content`（issuer `volcengine-doubao-voice`、apiProduct `doubao-seed-tts-3`、`x-api-key`、profile `volc-doubao-seed-tts-3-http-v1`、Region `cn-beijing`）升级为完整 Pilot（Pilot 12→14）；新增 `tts:volc-doubao-ws.content`（`doubao-seed-tts-2-ws`）与 `tts:volc-doubao-bidi.content`（`doubao-seed-tts-2-bidi`）为 `not_implemented`、`pilot:false`、`reusable:false`；`buildEntry` 冻结 `requirements.resourceIds`；补齐与 `byteplus-ark` 的隔离 |
| 凭据隔离 / 认证 / Policy | 方舟 LLM、豆包语音、BytePlus 不共用 issuer/apiProduct/Host/凭据；显式 `credentialRef` 经 Resolver+Policy+租约，畸形/缺失/撤销/Scope 不匹配/错误 issuer 失败关闭且不回退旧槽；无引用保持旧路径，不自动迁移/不自动创建 ConsumerBinding；`volc-doubao` 进入 Pilot 后 `saveProvider` 拒绝明文 `apiKey`（`secure_input_required`）；`Scope.resourceId` 纳入 `normalizeScope`/`validateScopeShape`/`evaluationContext`/create/adopt，仅在非空时纳入 `computeScopeFingerprint` 保持旧指纹兼容；Policy 校验 `resourceIds`/`resourceIdRequired`，不适用能力声明即 `scope_mismatch`（field `resource_id`）；未实现 HMAC256/多秘密 |
| Provider / 服务接入 | `electron/voice/providers/doubao-tts.js` 导出 `ISSUER`/`API_PRODUCT`/`AUTH_SCHEME`/`ENDPOINT_PROFILE` 元数据且不改变 HTTP/JSONL 行为；`electron/voice/online-tts-service.js` 将 `volc-doubao` 纳入 `PILOT_CAPABILITY_BY_PROVIDER` 与 `SCOPED_PROVIDER_METADATA`，`_doubaoEngine` 注入同一元数据，租约先于读密钥、超时受剩余预算约束、成功/失败/异常释放、状态预览与错误脱敏、显式引用失败关闭；`electron/llm.js` 将 `volcengine` 纳入 `LLM_PILOT_CAPABILITY_BY_PROVIDER`，显式 `credentialRefs.volcengine` 走 Resolver+租约，无引用保持旧 `llm-api-key` 路径；未新增 WS Provider，在线 Provider 数量保持 12 |
| 测试 | 新增 `tests/ai-volcengine-phase2c2-integration.test.js` **8/8**（Catalog/Endpoint Profile/隔离、方舟 LLM 显式引用与失败关闭、豆包 HTTP TTS 明文拒绝/状态/租约/Mock HTTP/失败关闭、跨领域隔离/Resource ID/指纹/验证失效）；更新 `ai-capability-registry`、`ai-integration-ipc`、`ai-minimax-phase2c1-integration`、`ai-deepseek-integration` 既有断言；AI/语音/LLM 相关回归 55 文件 **837 通过 / 2 失败**，两处均为既有基线（`ai-voice-cleanup.test.js:237`、`voice-engine-pages.test.js:89`）；`node --check` 全部通过 |
| 工作区 / 索引 | 修改 `electron/ai/{capability-catalog,policy,coordinator,registry}.js`、`electron/voice/providers/doubao-tts.js`、`electron/voice/online-tts-service.js`、`electron/llm.js`、`tests/ai-volcengine-phase2c2-integration.test.js` 及 4 个既有测试断言；`REPORT-INDEX.json` 追加至 28 条；只读 `git status --porcelain` 129 条（24 M、3 D、102 ??），均为既有现场 + 本任务叠加，未执行任何 Git 写操作；既有未提交/未跟踪修改全部保留；未创建 `projects/ROKIT/` |
| 未实现/未确认 | 豆包 V3 WS 单向/双向 Provider（二进制协议）、豆包克隆/声音设计/长文本异步合成等未实现/未确认；真实火山引擎/方舟/豆包 API 验证未执行；真实 keytar/Electron UI 手动冒烟未执行；Phase 2D SiliconFlow 未开始 |
| 下一步 | **无自动下一任务**；已停止并汇报，等待用户审阅与明确授权后再决定是否进入真实 API 验证、WS 实现或 Phase 2D |

---

## 39. AI 能力目录与凭据引用 Phase 2D SiliconFlow 硅基流动 LLM/TTS 接入实施记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE2D-SILICONFLOW-INTEGRATION-001）

| 项目 | 内容 |
|---|---|
| 状态 | ✅ 实施、测试、安全审查与归档完成并已停止；未调用真实 SiliconFlow API，无费用；未读取/导出/迁移/修改真实 API Key、OS 凭据或运行数据库；未修改 XTTS-v2、Phase 1 OpenAI/Gemini、Phase 2A DeepSeek、Phase 2B 阿里云、Phase 2C1 MiniMax、Phase 2C2 火山引擎行为；未执行 Git 写操作；未调用 M4/子 Agent |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase2d-siliconflow-integration--ARC-COLLAB-20261228-0018.md`（archive_id `ARC-COLLAB-20261228-0018`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-PHASE2D-SILICONFLOW-INTEGRATION-001`；关联 `0017`/`0016`/`0015`/`0014`/`0013`/`0009`，历史保留未覆盖） |
| 官方核验 | `siliconflow.cn` 与 `siliconflow.com` 为独立站点，账号与 API Key 不互通；release notes（2025-03-11）`api.siliconflow.com` 将逐步淘汰、建议 GTM `api.siliconflow.cn`、海外备用 `api-st.siliconflow.cn`；安全公告（2026-12-10）Key 基础设施升级仅影响 `.cn`、旧 Key 2027-01-01 停用、新 Key 支持 Owner/有效期且明文仅创建时一次；Chat `POST /v1/chat/completions` 与 Speech `POST /v1/audio/speech` 均为 `Authorization: Bearer`；Rate Limits 按账户；403 常见于实名/权限；TTS 二进制/chunked、`stream` boolean、格式 mp3/opus/wav/pcm 与分格式采样率、speed 0.25–4.0、gain -10–10、`voice`/`references` 互斥、8 系统音色需 `model:voice` 前缀、`input` 1–128000；高级能力上传 `/v1/uploads/audio/voice`（需实名）、列表 `/v1/audio/voice/list`、删除 `/v1/audio/voice/deletions`、动态音色 `references` |
| Catalog / Endpoint Profile | `electron/ai/capability-catalog.js` 新增 7 项：CN Pilot `llm:siliconflow.chat`（issuer `siliconflow-cn`、apiProduct `siliconflow-cn-chat`、Bearer、profile `siliconflow-cn-chat-v1`、Region `cn`）与 `tts:siliconflow.content`（`siliconflow-cn-audio-speech`、Bearer、`siliconflow-cn-audio-speech-v1`、Region `cn`），Pilot 14→16；Global `llm:siliconflow-global.chat` / `tts:siliconflow-global.content`（issuer/providerId `siliconflow-global`、Region `global`、Host `api.siliconflow.com`）与高级语音 `tts:siliconflow.voice-clone` / `voice-management` / `dynamic-voice` 均 `not_implemented`、`pilot:false`、`reusable:false`；CN apiProducts 5 项；`assertCatalogIntegrity()` 返回 `{"ok":true,"issues":[]}` |
| 凭据隔离 / 复用 / 失败关闭 | CN LLM/TTS 同 issuer 不同 apiProduct，`reusable:true`，仅显式 `productScopeConfirm` + Policy 通过 + 两个 ConsumerBinding 分别建立 + Scope Fingerprint/VerificationRecord 正确时允许复用；单产品、未确认、跨站/跨供应方一律拒绝；Global 与 CN 互相 `forbiddenIssuers`；Scope 更新重算指纹、递增 `scopeRevision`、使旧 VerificationRecord 失效并记录 `scope_changed`，轮换同样失效；显式 `credentialRef` 权威，畸形/缺失/撤销/Scope 不匹配/错误 issuer/错误 Host 失败关闭且不回退旧槽；无引用保持旧路径，不自动迁移/绑定；Pilot `saveProvider` 拒绝明文 `apiKey`（`secure_input_required`）；Policy 当前无独立 authScheme 字段校验（由元数据/Provider Bearer/断言保证） |
| Provider / 服务接入 | 新建 `electron/voice/providers/siliconflow-tts.js`（Bearer、`model:voice`、mp3/opus/wav/pcm 分格式采样率、speed/gain/stream 整段收集、PCM→WAV、`voice`/`references` 互斥、`input` 长度、超时/取消/`partial_audio_failed`、错误映射与脱敏、凭据绑定检查；修正 403 映射为 `AUTH_FAILED`）；`electron/voice/online-catalog.js` 注册 Provider 与 8 系统音色并导出 `registerSiliconflowVoices`（在线 Provider 13 项）；`electron/voice/online-tts-service.js` 接入 Pilot 映射、SCOPED 元数据、`_siliconflowEngine()`、控件 speed/gain/stream 与请求构造、租约/超时/释放与失败关闭；`electron/llm.js` 增加 `siliconflow: 'llm:siliconflow.chat'`，显式引用走 Resolver+租约（调用需显式传 `base_url: 'https://api.siliconflow.cn/v1'`，`buildChatCompletionsUrl` 空 base_url 回退 `https://api.deepseek.com` 为既有实现；国际站 Host 被 `endpoint_host` Policy 拒绝）；引擎列表 12 项 |
| 测试 | 新增 `tests/ai-siliconflow-phase2d-integration.test.js` **22/22**（A Catalog/Endpoint Profile/隔离 3；B 绑定/显式跨产品复用/Scope 更新 6；C Resolver 完整性/租约 2；D LLM 集成 4；E Provider 请求/响应语义 4；F TTS 服务集成/租约生命周期/旧配置兼容 3）；更新 `ai-capability-registry`、`ai-deepseek-integration`、`ai-integration-ipc`、`ai-minimax-phase2c1-integration`、`ai-volcengine-phase2c2-integration`、`voice-phase3-provider`、`voice-phase3-service` 精确断言与 `voice-expansion-fixtures`；核心定向回归 7 文件 **115/115**；AI/语音/LLM/凭据/XTTS-v2 相关回归 63 文件 **1089 通过 / 2 失败**（均为既有基线 `ai-voice-cleanup.test.js:237`、`voice-engine-pages.test.js:89`；更早 `store.test.js` better-sqlite3 ABI 23 项为既有环境基线）；`node --check` 全部通过 |
| 工作区 / 索引 | 修改 `electron/ai/capability-catalog.js`、`electron/voice/providers/siliconflow-tts.js`（新建）、`electron/voice/online-catalog.js`、`electron/voice/online-tts-service.js`、`electron/llm.js`、`tests/ai-siliconflow-phase2d-integration.test.js`（新建）与 7 个既有测试/1 个 fixture；`REPORT-INDEX.json` 追加至 29 条；数据中心只读校验未对本任务新增文件报错（既有全库错误/告警为历史基线）；只读 `git status --porcelain` 130 条，均为既有现场 + 本任务叠加，未执行任何 Git 写操作；既有未提交/未跟踪修改全部保留；未创建 `projects/ROKIT/` |
| 未实现/未确认 | SiliconFlow 国际站 LLM/TTS、用户预置音色上传/克隆、音色列表/删除管理、动态音色（`references`）保持 `not_implemented` 非 Pilot；海外备用端点 `api-st.siliconflow.cn` 未纳入 Endpoint Profile；真实 SiliconFlow API 验证、真实 keytar/Electron UI 手动冒烟未执行 |
| 下一步 | **无自动下一任务**；已停止并汇报，等待用户审阅与明确授权后再决定是否进入真实 API 验证、国际站/高级能力实现或其他工作 |



---

## 40. AI 能力目录与凭据引用 跨 Provider 集中验证与架构一致性审计记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-CROSS-PROVIDER-VALIDATION-001）
| 项目 | 内容 |
|---|---|
| 状态 | 只读验证与证据收集、报告、索引与检查点更新完成并已停止；未修改生产代码；仅新增 2 个测试文件；未调用真实 AI API；未读取/导出/修改真实 API Key；未操作 OS 凭据或真实账号；未发起真实在线 TTS/WebSocket；未执行 Git 写操作；未调用 M4/子 Agent |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-cross-provider-validation--ARC-COLLAB-20261228-0019.md`（archive_id `ARC-COLLAB-20261228-0019`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-CROSS-PROVIDER-VALIDATION-001`；关联 `0018`–`0012`/`0009`，历史保留未覆盖） |
| Catalog 审计 | 49 能力（16 Pilot / 33 非 Pilot：20 not_implemented、13 implemented 且全部 reusable:false）；`assertCatalogIntegrity()` 返回 ok:true/issues:[]；无重复 ID 与重复 issuer|apiProduct；49/49 `authScheme===authAdapter`；仅使用 bearer/x-goog-api-key/x-api-key；30 个唯一 Endpoint Profile，已确认档案无协议/主机/区域矛盾；6 个 Phase 1 Pilot 无 endpointProfile（llm:openai.chat、tts:openai-gpt.content、llm:gemini.chat、tts:google-gemini.content、llm:deepseek.chat、tts:deepseek.content） |
| AuthScheme 独立结论 | **不统一/缺口**：`policy.js` 无 authScheme 校验，credential 模型/表不持久化 authScheme；与 0013 规划“不匹配 AuthScheme 拒绝解析”不符；当前每个 apiProduct 仅一种认证方式，未发现仅凭 Policy 的跨产品认证绕过，但无法对不匹配失败关闭；HMAC256 与 multi-secret bundle 架构不支持且 Catalog 未使用 |
| 主要问题 | **P1-1**：`llm.js` 显式 credentialRef 忽略 `resolved.adapterType`，实际认证由 `settings.auth_type` 决定，query 模式将密钥放入 URL 查询参数（泄露面），header 可偏离 capability bearer；**P1-2**：AuthScheme 独立 Policy 缺失；**P2-1**：Policy/Resolver 无 `capability.pilot` 门禁，正常 create/bind 拒绝非 Pilot，但直接构造匹配 Scope 的无绑定凭据可 preview/resolve 非 Pilot implemented 能力（正常流程不可达）；**P2-2**：6 个 Phase 1 Pilot 缺 Endpoint Profile；**P3**：HMAC256/multi-secret 不支持、高负载测试偶发。无确认 P0 |
| 测试 | 新增 `tests/ai-authscheme-negative-validation.test.js`(7) 与 `tests/ai-cross-provider-boundary-validation.test.js`(3) 共 **10/10 通过**（部分断言有意刻画缺口）；核心定向 5 文件 **95/95**、Provider 专项 6 文件 **87/87**；AI/语音/LLM/凭据/XTTS-v2 相关集 **968 通过 / 2 既有基线失败**（口径不含 video-cache-cleanup）；最终全量 221 文件 **205 通过 / 16 失败**，4994 项 **4920 通过 / 70 失败 / 4 跳过 / 2 未处理错误**；AI 相关失败仅 ai-voice-cleanup（既有基线）、voice-engine-pages（既有基线）、voice-phase3-export（Windows EPERM 偶发，单独 2/2 通过）；ai-volcengine 首轮全量偶发 1 项，单独 8/8 与第二轮全量 8/8 通过 |
| 工作区 / 索引 | 仅新增 2 个测试文件；只读 `git status --porcelain` 132 条（24 M、3 D、105 ??），未执行任何 Git 写操作；`REPORT-INDEX.json` 追加至 30 条；未创建 `projects/ROKIT/`；`C:/workspace/AgentHubData` 未使用；数据中心只读校验结果见报告 §10（既有全库历史错误/告警为基线） |
| 下一阶段 | 建议优先 P1（LLM 认证方式覆盖、AuthScheme 独立校验），其次 P2（非 Pilot 门禁、Phase 1 Endpoint Profile）；**无自动下一任务**，等待用户明确授权后再决定是否发布修复任务 |

---

## 41. AI 能力目录跨 Provider P1/P2 缺陷修复与专项验证记录（2026-12-28 · ROKIT-AI-CAPABILITY-REGISTRY-CROSS-PROVIDER-REPAIR-001）

| 项目 | 内容 |
|---|---|
| 状态 | P1/P2 生产修复、测试、报告、索引与检查点更新完成并已停止；未调用真实 API/真实 Key/OS 凭据/真实账号计费/TTS/WS 连接；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/`；未改写历史报告 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-cross-provider-repair--ARC-COLLAB-20261228-0020.md`（archive_id `ARC-COLLAB-20261228-0020`；task_id `ROKIT-AI-CAPABILITY-REGISTRY-CROSS-PROVIDER-REPAIR-001`；相关 `0019`–`0012`/`0009`） |
| P1 修复 | `llm.js` 显式引用认证以 Resolver 结果为唯一权威、禁止 `settings.auth_type` 覆盖为 query/header、密钥不入 URL、不匹配在读取密钥/请求前失败关闭、旧配置兼容；`registry.js` `ai_credentials.auth_scheme` 持久化与指纹；`policy.js` Credential/Capability/AuthAdapter/Provider 四者一致校验（bearer、x-goog-api-key、x-api-key），HMAC256/multi-secret 不支持；`resolver.js`/`coordinator.js`/`service.js` 同步；`updateAuthScheme` 迁移失效旧验证，`adoptLegacy`/`finalizeMigrationActivation` 从目标 capability 补齐；历史 NULL 不从运行时推断 |
| P2 修复 | `policy.js` 在 implementationStatus 检查后按 capabilityId 查询可信内置 Catalog 执行 Pilot 门禁（不存在 `capability_not_found`，非 Pilot `capability_not_pilot`，不信任调用方 `capability.pilot`）；`resolver.js` `capabilityGate` 在解析后、credentialRef 检查前执行（不读密钥/不占租约）；6 项 Phase 1 Endpoint Profile 补齐并与实际请求一致（OpenAI chat `/v1/chat/completions` https POST、OpenAI TTS wss `/v1/realtime` GET、Gemini chat `/v1beta/openai/chat/completions` https POST、Gemini TTS `/v1beta/models/{model}:generateContent` https POST、DeepSeek chat `/chat/completions` https POST、DeepSeek TTS `/v1/tools/tts` https POST；均 regionScoped:true、workspaceScoped:false、confirmed:true） |
| Catalog 不变量 | 49 能力/16 Pilot/33 非 Pilot（20 not_implemented、13 implemented 全部 reusable:false）；36 个唯一 profileId（16 Pilot 均 confirmed，11 个 MiniMax/阿里云非 Pilot 为 unconfirmed）；issuer/apiProduct 身份关系、跨产品复用规则、XTTS-v2 工作流不变；`assertCatalogIntegrity()` ok:true/issues:[] |
| 测试 | P1 专项 `ai-authscheme-negative-validation.test.js` 37/37；P2 专项 `ai-cross-provider-boundary-validation.test.js` 16/16（重写覆盖 Pilot preview/resolve、非 Pilot 拒绝、not_implemented、直接构造绕过、Renderer 不可改 Pilot、6 项 Profile 一致性、错误/未授权 Host 拒绝、旧自定义配置不覆盖、Catalog 完整性、16 Pilot ID/数量、非 Pilot 状态/数量不变）；核心 6 文件合并 113/113；相关统一回归 65 文件 1033 通过/2 既有基线失败；全量回归 221 文件 4964 通过/69 失败/4 跳过/2 错误（5037 项；206 通过/15 失败文件），较上一轮 4920 通过/70 失败/16 失败文件未新增失败 |
| 夹具适配 | `ai-capability-registry.test.js` 改用真实 Pilot `llm:openai.chat`；`ai-volcengine-phase2c2-integration.test.js` 合成 `wsPolicyCap` 改为基于真实 Pilot `catalog.getCapability('tts:volc-doubao.content')` 克隆并叠加 WS Resource ID 约束，原断言全部保留；`ai-authscheme-negative-validation.test.js` 非 Pilot implemented 断言更高优先级 `capability_not_pilot`，未放宽 |
| 历史基线 | AI 相关失败仅 2 项既有基线 `ai-voice-cleanup.test.js:237`、`voice-engine-pages.test.js:89`；其余全量失败为非 AI 模块既有/环境基线（better-sqlite3 ABI 135 vs 137、publisher/oauth/scheduler/single-instance/work-detail 等），本任务未处理 |
| 工作区 / 索引 | 只读 `git status --porcelain` 132 条（24 M / 3 D / 105 ??）；改动仅 `electron/ai/*`、`electron/llm.js`、`electron/voice/online-tts-service.js` 与 4 个测试文件；`REPORT-INDEX.json` 追加至 31 条；未创建 `projects/ROKIT/`；未使用 `C:/workspace/AgentHubData` |
| 下一阶段 | **无自动下一任务**；等待用户审阅与明确授权 |

---

## 42. AI 能力目录 Phase 3 真实运行环境只读核查记录（2026-12-29 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-REAL-ENVIRONMENT-AUDIT-001）

| 项目 | 内容 |
|---|---|
| 状态 | 只读核查、选定测试、报告归档、索引与双检查点更新完成并停止；未改生产代码/生产数据库；未读/导出/操作真实凭据或 API Key；未调真实 API/WS/TTS；未执行真实账号授权；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/`；未开始第二步 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase3-real-environment-audit--ARC-COLLAB-20261229-0001.md`（archive_id `ARC-COLLAB-20261229-0001`；`REPORT-INDEX.json` 第 32 条） |
| 环境 | Windows 10 Pro 10.0.19045 x64；系统 Node v24.21.0（ABI 137）；npm 11.19.0；git 2.56.0；Electron 36.9.5（内置 Node 22.19.0 / Chrome 136.0.7103.177 / ABI 135 / napi 10 / sqlite 3.50.4）；better-sqlite3 11.10.0；keytar 7.9.0；ffmpeg-static 5.3.0；vitest 2.1.9；electron-builder 25.1.8；package 0.1.5；`electron.cmd --version` 退出码异常，版本以 electron.exe FileVersion 与 process.versions 为准 |
| 敏感文件/userData（仅元信息） | `.env.local` 264 字节、`.env.example` 1460 字节（未读取内容）；`ai-launch-master/.userdata/ai-launch-master.db` 217,088 字节 + `-shm`/`-wal`（未打开）；`%APPDATA%/Rokit` 仅见 Chromium 缓存目录；`scripts/start.js` 会清 `NODE_OPTIONS`、默认 `ROKIT_USER_DATA=.userdata`、加载 `.env.local`/`.env` 后 spawn `electron . --no-sandbox` |
| Electron 启动 / IPC | `prepareUserDataPath` → `requestSingleInstanceLock` → `migrateLegacyUserData`（override 早退）→ whenReady → logger/缓存修复 → `Store(<userData>/ai-launch-master.db)` → `createAiCredentialService({store, legacyReader, onCredentialRefChanged})` → `setAiCredentialService` → `registerIpc`（11 通道，`isTrustedSender` 仅主窗口、统一 `stripSensitive`、`assertNoPlaintext`、secret-input 白名单）→ `initialize()`（recoverLeases → recoverAllOperations → validateConsistency → 开放 Resolver）→ `createWindow()`；窗口 `contextIsolation:true`/`nodeIntegration:false`/`sandbox:false`；Preload 11 个 AI 方法，无读取密钥通道 |
| **缺口（只记录未修复）** | `service.updateAuthScheme` 存在且 `coordinator.updateAuthScheme` 已实现，但 `registerIpc` 无 `ai-credential:update-auth-scheme`、`preload.js` 无对应暴露；仅测试直接调用 `env.service.updateAuthScheme`。影响：Renderer 无法迁移历史 `auth_scheme=NULL` 凭据（按失败关闭不可解析），需后续授权任务补 IPC/Preload |
| OS 凭据 | `electron/ai/secret-store.js`：keytar service `Rokit`、account `ai-cred:<id>:v<n>`、仅主进程、可注入 backend、内存 backend 可测；旧槽位 `llm-api-key` 与 `voice-cred:<providerId>:api-key` 只读兼容、不自动迁移。Electron 内仅验证 `require('keytar')` 可加载（未调用任何 get/set/find/delete）；真实 Windows Credential Manager 未验证 |
| SQLite / ABI | `store.js` 驱动 better-sqlite3 → node:sqlite → JSON；registry 要求 `store.mode==='sqlite'`；AI 表含 `auth_scheme`/`scope_fingerprint`/`scope_revision` 等；`BEGIN IMMEDIATE`/`busy_timeout=5000`。Electron ABI 135 下 better-sqlite3 内存库建表/插入/查询成功；Node 24 ABI 137 加载失败（NODE_MODULE_VERSION 135）；`better-sqlite3-electron-abi.test.js` Node 侧 1 通过（R0）/4 跳过；Electron 下 vitest 因临时目录 `EPERM mkdir` 未跑起（G1–G5 未验证） |
| 统一凭据链路 | Resolver：`capabilityGate`（可信 Catalog implemented/pilot）→ `scopeIntegrity`（含 authScheme 指纹）→ `evaluatePolicy`（issuer/产品/reusable/Region/Workspace/ResourceId/Host/Profile/AccountType/AuthScheme 四者一致）→ `acquireLease`（TTL 120s）→ `readSecret` → 非枚举 secretValue + release/renew。LLM 5 Pilot provider（openai/gemini/deepseek/volcengine/siliconflow）与在线 TTS 11 Pilot provider 均显式引用走 Resolver；`settings.auth_type` 不得覆盖；租约预算限制超时；失败/超时/finally 释放；无引用保留旧路径兼容 |
| 13 Provider 准备表 | 已写入报告 §7：OpenAI GPT、Google Gemini、DeepSeek、阿里云 Qwen TTS、阿里云 CosyVoice、MiniMax Global/China HTTP、MiniMax Global/China WS、火山引擎 Ark LLM、豆包 Seed TTS HTTP、SiliconFlow CN LLM/TTS；逐项列出能力 ID、issuer、认证、端点 Profile、Region/Workspace/Account/Reuse 约束、请求入口与缺失条件；**13 项均缺真实 Key 与授权，未执行真实 API**；13 项 implemented 非 Pilot 与 20 项 not_implemented 明确排除 |
| 自动化测试 | A 批 6 文件 `ai-authscheme-negative-validation`(37)/`ai-cross-provider-boundary-validation`(16)/`ai-capability-registry`/`ai-lease-coordinator`(25)/`ai-credential-ref-fail-closed`(17)/`ai-integration-ipc` = **126/126**；B 批 8 文件 `ai-smoke`/`ai-deepseek-integration`/`ai-aliyun-phase2b-integration`/`ai-minimax-phase2c1-integration`(16)/`ai-volcengine-phase2c2-integration`/`ai-siliconflow-phase2d-integration`(22)/`ai-basic-connection-chat`/`ai-adapter` = **110/110**；合计 14 文件 **236 通过 0 失败**；未跑全量/65 文件回归 |
| 未验证（按规则或环境限制） | 完整 Electron 应用启动与窗口 IPC 实机；真实 OS Credential Store；真实 Provider API/WS/TTS；Electron ABI 下 G1–G5 迁移回归（EPERM）；全量回归 |
| 工作区 / Git | 只读 `git status --porcelain` 132 条（24 M / 3 D / 105 ??），与进入前一致；未修改生产代码；未执行 Git 写操作；临时脚本仅在 `C:/Users/Administrator/AppData/Local/Temp/opencode/` |
| 后续（待授权） | ① 是否修复 `ai-credential:update-auth-scheme` IPC/Preload 缺口；② 是否授权隔离 Electron 启动/OS 凭据实机；③ 是否逐 Provider 授权真实 API 验证（禁止聊天粘贴 Key，先确认费用/模型/音色/Workspace/Region/accountType）；④ Electron ABI 135 下补跑 ABI 测试；**无自动下一任务** |

---

## 43. AI 能力目录 Phase 3 AuthScheme IPC/Preload/Renderer 接线补齐记录（2026-12-29 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-AUTHScheme-IPC-WIRING-001）

| 项目 | 内容 |
|---|---|
| 状态 | 实施、专项测试、定向回归、报告归档与双检查点更新完成并停止；未提交/未推送；未读写真实 OS Credential Store、未读取/展示真实 API Key、未调用真实 Provider API、未修改生产 SQLite DB 或旧配置兼容逻辑；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/`；未启动下一阶段 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase3-authscheme-ipc-wiring--ARC-COLLAB-20261229-0002.md`（archive_id `ARC-COLLAB-20261229-0002`；`REPORT-INDEX.json` 第 33 条；相关 `ARC-COLLAB-20261229-0001` / `ARC-COLLAB-20261228-0020`） |
| 修复范围 | 仅补齐 `updateAuthScheme` 的 IPC/Preload/Renderer 接线；未重新设计 Credential Registry，未重做 P1/P2，未改 `updateAuthScheme` 之外的无关服务逻辑；49 能力 / 16 Pilot 不变 |
| 调用链 | Renderer `window.aiCredUpdateAuthScheme()`（仅 `!cred.authScheme` 凭据、显式 scheme、勾选确认、仅 `{credentialId,authScheme}`）→ Preload `window.api.aiCredentialUpdateAuthScheme` → `ai-credential:update-auth-scheme`（`isTrustedSender` + `assertNoPlaintext` + `stripSensitive`）→ `service.updateAuthScheme` 严格校验 → `coordinator.updateAuthScheme`（锁定/绑定 Policy/事务/指纹/旧 VerificationRecord 失效） |
| 测试 | 新增专项 `ai-update-auth-scheme-ipc.test.js` 12/12（覆盖 16 项要求，含真实 Preload vm 加载、Mock IPC、隔离 SQLite/内存 backend/虚拟凭据）；定向回归 17 文件 274/274 全部通过（含 `ai-authscheme-negative-validation` 37/37、IPC/Preload、Catalog、Registry/Lease/Resolver、P1/P2 Provider、设置页）；5 个文件 `node --check` 通过 |
| 测试适配 | `ai-capability-registry.test.js` 通道清单追加新通道；`ai-integration-ipc.test.js` 通道数 11→12、Preload 映射与 UI 函数列表追加新项；均为补齐新契约，未删除/放宽既有断言 |
| 工作区 / 归档 | 只读 `git status --porcelain` 133 条（进入前 132 条，新增 1 个未跟踪专项测试文件）；修改 `electron/ai/service.js`、`electron/preload.js`、`index.html` 与 2 个既有测试，新增 1 个专项测试；`REPORT-INDEX.json` 追加至 33 条；未创建 `projects/ROKIT/`；未使用 `C:/workspace/AgentHubData` |
| 未验证 / 风险 | 完整 Electron 实机启动与窗口 IPC/UI 手动冒烟、真实 OS 凭据读写、真实 Provider API/WS/TTS、真实历史凭据迁移、Electron ABI 135 下 G1–G5（上轮临时目录 EPERM）、全量与 65 文件回归均未执行；Renderer scheme 选项为 Catalog 全量去重列表，实际兼容性由主进程失败关闭校验；历史空产品范围凭据可能先由 Policy 返回 `scope_mismatch`（未改既有 Policy） |
| 下一步 | **无自动下一任务**；已停止并交付，等待用户审阅与明确授权（隔离实机、真实 OS 凭据、逐 Provider 真实 API、ABI 迁移回归等） |

---

## 44. AI 能力目录 Phase 3 Electron 隔离实机验证记录（2026-12-29 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-ISOLATED-ELECTRON-VALIDATION-001）

| 项目 | 内容 |
|---|---|
| 状态 | 隔离实机验证、报告归档、索引与双检查点更新完成并停止；**未修改生产代码/测试/生产 SQLite/依赖**；未迁移真实历史凭据；未读取/操作/导出既有真实 OS 凭据；未读取/展示/使用真实 API Key；未调用真实 Provider API；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/`；未启动第三步 |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase3-isolated-electron-validation--ARC-COLLAB-20261229-0003.md`（archive_id `ARC-COLLAB-20261229-0003`；`REPORT-INDEX.json` 第 34 条；相关 `ARC-COLLAB-20261229-0002`/`0001`） |
| 隔离方式 | 低完整性临时目录 `.../Temp/opencode/rokit-p3-electron-20261229`（`icacls /setintegritylevel Low`）；直接 spawn 项目内 Electron 36.9.5（ABI 135，内置 Node 22.19.0）`--remote-debugging-port --remote-allow-origins=* --no-sandbox .`，隔离 `ROKIT_USER_DATA`/`TEMP/TMP/TMPDIR`，净化 `ELECTRON_RUN_AS_NODE`/`NODE_OPTIONS`/Key 类环境变量；**未经 `scripts/start.js`**（避免加载 `.env.local`/真实 Key），偏差已写入报告 §2；CDP 驱动真实 Renderer |
| A Electron 实机 | **38/38 通过**（`run-session3`）：窗口加载 `index.html`；`contextIsolation` 生效（无 require/process/module/electron/ipcRenderer）；Preload 12 个 AI 方法（`window.api` 共 228 键）；`aiCapabilityList` 16 Pilot 含 `llm:openai.chat`；种子 legacy NULL/existing bearer；迁移下拉仅 legacy、方案下拉 bearer/x-api-key/x-goog-api-key、未勾选提示不迁移；7 项 IPC 负例（`credential_not_found`/`auth_scheme_missing`/`auth_scheme_unsupported`×2/`auth_scheme_mismatch`/`unexpected_field`×2）均拒绝且无明文回显/状态不变；existing 同方案幂等与冲突拒绝；UI 迁移正例 bearer/rev1/预期指纹/2 条验证失效、确认框复位、legacy 从下拉移除；迁移后幂等与冲突拒绝；UI 新建凭据 `cred_886201d972a1b8bde5130d95` active bearer/unverified、输入框清空、响应无密钥；独立 Electron-as-Node 经生产 keytar 读回一致；IPC 删除（确认解绑）成功，OS `secret_not_found`、DB `deleted`；DOM/localStorage/sessionStorage/控制台/页面异常无测试 secret 明文；`Browser.close` exit code 0 |
| 数据库/日志核对 | 独立 `verify-db.cjs`：`user_version=14`、`journal_mode=wal`、`secretPrefixHits=[]`；legacy `bearer/rev1/预期指纹`；existing `bearer/rev0` 未变；app-created `deleted` 有 `deleted_at`；2 条 VerificationRecord `invalidated_at` 非空、`invalidated_reason=auth_scheme_changed`；`bindings=[]`；operations migration/delete `completed`；日志含 `[ai-credential] initialized {"ok":true,"reason":"ok","available":true}` |
| B OS 隔离/清理 | 仅专用凭据：9 个（3 轮 ×2 种子 + 1 UI 新建）全部 remove，`ok:true`、`absentAfter:true`；逐一 exists 复核 9/9 `present:false`/`secret_not_found`（`existsAllAbsent:true`）。未操作既有真实凭据；统一链路用内存 backend，清理后无新增 OS 凭据 |
| C SQLite/ABI | Electron 36.9.5 内置 Node 22.19.0 ABI 135 正常加载 better-sqlite3 11.10.0；隔离 SQLite WAL 真实持久化；系统 Node 24.21.0 ABI 137 加载 ABI 135 原生模块失败（既有环境事实，未重建原生模块） |
| D G1–G5 | Electron ABI 135 Vitest `better-sqlite3-electron-abi.test.js`：R0/G1/G2G3/G4 通过；G5 失败 `AssertionError: expected 13 to be 11`（`tests/better-sqlite3-electron-abi.test.js:368`）——hook 拦截所有 `PRAGMA user_version = ...`，当前迁移含 v12/v13/v14，最后停在 v14 写入前；**独立真实 WAL 复核**（`g5-independent.cjs`）：`ok:true`、写入序列 `[12,13,14]`、v12 写入瞬间第二连接看到 uv=11 且无 `batch_id/publish_mode/publish_account`、最终 uv=14/17 列/旧行保留/WAL；判定**测试陈旧非生产缺陷**，未修改测试 |
| E 统一链路 | Electron ABI 135 harness `p3-unified-pipeline.cjs` **31/31 通过**：真实 Store（uv=14）+ 生产 `createAiCredentialService` + 内存 secret backend + 生产 `electron/llm.js` + 全 Mock fetch；成功调用返回 `p3iso-ok`/HTTP 200/bearer/单次 POST 到 `https://api.openai.com/v1/chat/completions`/带 abort signal/租约 released/有效租约 0；超时 120ms 失败关闭 `timeout`/租约均 released；错误主机 `scope_mismatch` 无 fetch 无新租约；指纹篡改 `scope_mismatch` 无 fetch 无新租约后恢复；revoke 后 `credential_revoked` 无 fetch 无新租约；控制台 0 行、结果/磁盘无 secret。系统 Node 定向 Vitest 7 文件 **136/136**（`ai-update-auth-scheme-ipc` 12、`ai-authscheme-negative-validation` 37、`ai-credential-ref-fail-closed` 17、`ai-lease-coordinator` 25、`ai-capability-registry` 17、`ai-adapter` 12、`ai-cross-provider-boundary-validation` 16） |
| 失败/缺陷 | 未确认新生产代码缺陷；harness 首轮 34/38、第二轮 37/38、统一链路首版 25/31 均为 harness 自身断言/竞态/固定时钟问题，修正后通过；G5 为测试陈旧；既有无关基线 `ai-voice-cleanup.test.js:237`、`voice-engine-pages.test.js:89` 未触发/未修改 |
| 工作区 / 校验 | 只读 `git status --porcelain=v1` **133 条**（与进入前一致）；本任务无生产代码/测试修改；仅新增报告、更新索引（33→34）与双检查点；数据中心只读校验归档前基线错误 1745/告警 830，归档后复跑一致（新增文件 0 命中）；历史报告保留未覆盖；未创建 `projects/ROKIT/` |
| 第三步结论 | **Phase 3 隔离实机验证通过，已具备进入第三步的隔离层基础**；进入真实 Provider 业务验证需用户**单独明确授权**并提供合规测试凭据、费用上限、模型/音色/Region/accountType/Workspace/Endpoint 与请求次数等确认，本轮未执行任何真实 API |
| 下一步 | **无自动下一任务**；已停止并交付，等待用户审阅与明确授权 |

---

## 45. AI 能力目录 Phase 3 MiniMax 真实 TTS 低额度实机测试方案记录（2026-12-29 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-MINIMAX-REAL-TEST-PLAN-001）

| 项目 | 内容 |
|---|---|
| 状态 | 只读调查、正式测试方案归档、索引与双检查点更新完成并停止；**未调用真实 MiniMax API（HTTP/WS 均未调用）**；未读取/创建/修改真实 API Key、真实 OS 凭据、生产 DB、`.env.local`；未修改生产代码/测试/配置/数据库；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/` |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase3-minimax-real-test-plan--ARC-COLLAB-20261229-0004.md`（archive_id `ARC-COLLAB-20261229-0004`；`REPORT-INDEX.json` 第 35 条） |
| Provider/能力 | 四个能力均 `pilot:true`/`implemented`/`bearer`、`allowedAccountTypes:['payg','subscription']`：Global HTTP `tts:minimax-native.content`（`minimax-t2a-v2`，`global:api.minimax.io`/`us-west:api-uw.minimax.io`）；China HTTP `tts:minimax-native-cn.content`（`minimax-t2a-v2-cn`，`cn:api.minimax.cn`/`cn-north:api-bj.minimaxi.com`）；Global WS `tts:minimax-native-ws.content`（`minimax-t2a-v2-ws`）；China WS `tts:minimax-native-cn-ws.content`（`minimax-t2a-v2-ws-cn`）；HTTP `POST /v1/t2a_v2`，WS `wss://<host>/ws/v1/t2a_v2`；默认 `speech-2.8-hd`/`male-qn-qingse`/`mp3`/`32000`/`128000`/单声道；`retries:0`；旧 `api.minimaxi.com` 不静默选用；WS 禁止非空 `workspaceId`/GroupId |
| 认证与策略 | PAYG 与 M Plan（subscription）共用 Bearer 但不可互换，具体权限/额度/模型音色可用性需用户在官方账户核实；`unknown` 会 `account_type_unconfirmed`；区域/主机/能力/认证方式不一致 `scope_mismatch`/`auth_scheme_*` 失败关闭；`resolveForUse` 租约预算耗尽 `lease_budget_exhausted`；`generateLegacy` 在 `finally` 释放租约并清 activeRuns |
| 调用链 | 通用在线语音页含配置/测试生成 UI（`voiceOnlineGenericSaveConfig`/`voiceEngineTestGenerate`）；字幕配音 `captionFinalize` → `_voicePreflightForGeneration`（本地只读状态，不联网不计费）→ 单段/批量 `voiceEngineTestGenerate` → 主进程 `voice-engine:test-generate` → `generateLegacy` → adapter → `audioStore.storeVoiceAudioResult`；写回 `seg.audioB64/audioMime/audioSec` 并成片播放；`_capVoiceDiag()` 可读诊断；取消走 `voiceOnlineProviderCancel({runId})` |
| 关键 UI 缺口 | 通用语音页对 Pilot 明文 API Key 保存返回 `secure_input_required`（Key 留空保存配置，凭据走设置页 AI 凭据管理安全输入+绑定，绑定事件 `applyAiCredentialRefChange` 自动 `setCredentialRef`）；AI 凭据新建/复用下拉仅 `unknown/payg/free`（无 `subscription`、`free` 不在 TTS allowedAccountTypes），新建只提交 `scope:{accountType}`、无 region/workspace 输入，默认能力首区域（Global `global`/China `cn`）⇒ 当前 UI 仅可直接覆盖 PAYG+默认区域，M Plan 或备用区域需先解决 UI 缺口，不得伪报/绕过 |
| 测试方案 | 默认上限 **1 次 HTTP** 极短合成（推荐 `你好` 2 字符，单段单次不重试不循环不批量；方案 A 引擎页测试隔离最简 / 方案 B 单段字幕端到端，二选一）；核对 `sentTextLength=2`、`mime/format/sampleRate/durationSec`、`requestId/traceId/audioRef`、页面试听、凭据绑定一致、租约释放、密钥不回显/不落盘、失败提示不泄露且不自动重试/降级；不调用克隆/设计/管理/Bidi；WS 单独可选项最多 1 次（需单独费用/协议确认，含事件顺序/`transport=websocket`/`protocol=wss`/`audioChunkCount`/`finalAudioSeen`/失败关闭/取消租约检查）；费用无法确定，执行前必须由用户完成区域/账户类型与权限/额度/音色/入口/是否 WS/费用接受确认；禁止聊天或报告提交 Key |
| 工作区/校验 | 只读 `git status --porcelain=v1` 与进入前一致 **133 条**；仅新增报告、更新索引（34→35）与双检查点；数据中心只读校验归档后与基线一致（历史遗留 1745 错误 / 830 告警）；历史报告保留；临时产物未清理/未新增生产修改 |
| 下一步 | **已停止，等待用户与 ChatGPT 审核**；真实 MiniMax API 实测须用户单独明确授权并完成费用/账户/区域/音色确认；当前未授权、未执行 |


---

## 46. AI 能力目录 Phase 3 MiniMax M Plan 凭据管理 UI 支持记录（2026-12-29 · ROKIT-AI-CAPABILITY-REGISTRY-PHASE3-MINIMAX-SUBSCRIPTION-UI-001）
| 项目 | 内容 |
|---|---|
| 状态 | 实施、专项测试、定向回归、报告归档、索引与双检查点更新完成并停止；未调用真实 MiniMax API、未读取/导出真实 API Key 或 OS 密钥明文、未修改/删除已有凭据、未改生产 DB、未执行 Git 写操作、未调用 M4/子 Agent、未创建 `projects/ROKIT/` |
| 报告 | `collaboration/reports/full/REPORT-rokit-ai-capability-registry-phase3-minimax-subscription-ui--ARC-COLLAB-20261229-0005.md`（archive_id `ARC-COLLAB-20261229-0005`；`REPORT-INDEX.json` 36 条） |
| 后端核查 | `coordinator.ACCOUNT_TYPES` 含 `subscription`；`createWithSecret`/`adoptLegacy` 接受 `scope.region`；`service/registerIpc` 有 `ai-credential:update-scope` 且白名单/脱敏/可信发送方校验完备；`preload.js` 有 `aiCredentialUpdateScope`；MiniMax China `regions:['cn','cn-north']`、`allowedAccountTypes:['payg','subscription']`；Policy 对 region/accountType/hostByRegion/authScheme 强校验；本次未改后端 |
| 已有凭据只读检查 | 仅只读非敏感元数据；系统 Node 24 `node:sqlite` 扫描工作区全部 `.db/.sqlite/.sqlite3`：无任何 `ai_*` 表；`.userdata/ai-launch-master.db` 仅普通业务表，无 `ai_credentials`/`ai_credential_bindings` ⇒ 当前无已保存 Registry 凭据需迁移/复用；未打开/读取密钥列或 OS 凭据 |
| UI 改动 | `index.html`：新建/复用下拉新增 `subscription`（保留 unknown/payg/free）；新增 `aiCredAdoptRegion`/`aiCredCreateRegion`/`aiCredScopeRegion` 与动态填充函数（读能力 `requirements.regions`，默认首区域）；adopt/create `scope` 发送 `region`；新增“已有凭据账户类型与区域更新（仅元数据）”区块，显式勾选后调用 `aiCredentialUpdateScope({credentialId, scope})`，不触摸密钥/产品范围/Issuer、不自动批量迁移；保持 `secretEl.value=''` 早于 IPC |
| 测试 | 新增 `tests/ai-minimax-subscription-ui.test.js` **7/7**（UI 静态、Preload 映射、IPC 创建 China subscription+cn、preview/consumerStatus、不可信发送方拒绝、错误区域/unknown/free 拒绝、PAYG/cn-north 回归、update-scope 元数据更新不改密钥/版本、绑定 unknown→subscription 路径、明文拒绝、Policy 直接校验）；定向回归 9 文件 **161/161** 通过；`index.html` 2 个内联脚本语法解析通过 |
| 工作区/校验 | `git status --porcelain=v1` 任务前 **133** → 完成后 **134**（+1 未跟踪测试文件；`index.html` 原本已在 M 列表，本轮追加修改）；未执行 Git 写操作；报告与索引已更新；历史报告保留未覆盖 |
| 未覆盖/下一步 | 未做完整 Electron 实机 UI 手动冒烟、真实 OS 凭据、真实 MiniMax API/WS/TTS、全量回归；`free` 仍保留且后端返回 `invalid_scope`（既有行为，未改）；**无自动下一任务**，真实实测仍待用户单独明确授权与费用/账户/区域/音色确认 |

---

## 47. 在线 AI 语音入口与临时视频副本生命周期只读核查（2026-12-29 · ROKIT-ONLINE-VOICE-ENTRY-AND-TEMP-FILE-LIFECYCLE-AUDIT-001）

| 项目 | 内容 |
|---|---|
| 状态 | 只读核查、报告归档、索引与双检查点更新完成并停止；**未修改生产代码/测试/配置/数据库/依赖**；未删除/移动/重命名/覆盖任何现有临时媒体或用户素材；未运行录屏/配音/转码/合成/清理流程；未调用真实 Provider/TTS；未读取/输出真实 API Key；未执行 Git 写操作；未调用 M4/子 Agent；未创建 projects/ROKIT/ |
| 报告 | collaboration/reports/full/REPORT-rokit-online-voice-entry-and-temp-file-lifecycle-audit--ARC-COLLAB-20261229-0006.md（archive_id ARC-COLLAB-20261229-0006；REPORT-INDEX.json 36 → 37 条） |
| 问题 A 结论（高/P0 先修） | 在线语音入口不可点击根因：未配置在线凭据 → onlineDetect[id].available=false（no-api-key）→ _veModeDetectInfo().online.selectable=false → _kindCard('ONLINE_SERVICE') 渲染 onclick="return false"+disabled+aria-disabled+tabindex=-1，且 voiceEnginePickKind 再次拒绝；而 _onlinePanel 仅在 kind==='ONLINE_SERVICE' && engineId 时渲染，state.voiceEngine.kind 初始为空且仅由 voiceEnginePickKind 赋值 ⇒ “无凭据不能选在线 → 无法进入配置表单 → 无法配置凭据”闭环，影响全部 12 个在线 Provider。属入口不可点击（前置状态门控），非 CSS 遮挡/非点击后 IPC 失败；旁路为设置页 AI 凭据管理（仅 Pilot 能力），Pilot Provider 在线面板明文 Key 保存仍会被 secure_input_required 拒绝（选中后的另一层后续失败）。最近 MiniMax subscription UI 改动使用 aiCred* 命名空间，未发现与本链路冲突 |
| 问题 B 结论（高/P1） | 选择本地视频即在 electron/video-source.js handlePickLocal() 无条件 _createSourceWorkingCopy() → fs.copyFileSync 到 <userData>/temp/videos/source/va-<hex>.<ext>，asset.filePath 指向副本；tests/video-source-working-copy.test.js 锁定该行为（当前有意设计）。全仓库无清理 source 的实现（video-temp-cleanup.js 明确保护 source/recorder/work，仅清 temp/videos/final 且受 P0-3 referenceSourcesComplete===true 闸门；ai-voice-cleanup.js 仅全局清 temp/voices）。清理触发点 _capPurgeAiVoice/_capPurgeTempVideos 位于 savePlanAndGo/skipPlanAndGo/launch 流程完成/早退而非平台发送成功；真实成功收敛于 _archiveFinalVideoAfterPublish/_archiveFinalVideoOnManualSuccess（仅归档不删临时源）；取消/异常退出无对应清理；AI 语音清理全局无作品隔离，存在跨作品误删风险 |
| 磁盘只读事实 | 实际 userData 数据位于 C:/workspace/rokit/ai-launch-master/.userdata（Roaming/Rokit 无 temp）；temp/videos/source 12 个 .webm（10×10,201,687 + 2×19,729,459 = 141,475,788 字节），recorder 14 文件（7 webm + 7 meta，含与 source 大小对应的 2 个录屏），final 7 个 final-*.mp4，work 6 文件，voices 0 文件。支持“录屏被反复选择为本地视频、每次复制一份 source”，但不能仅凭截图/磁盘断言 12 个全部由某一次操作产生；本轮未改动、未清理 |
| 最小修复拆分 | FIX-A-1：拆分配置入口与生成门禁，无凭据仍可进入在线 Provider 列表/配置表单，保存后重新检测，但未配置仍禁止继续生成；FIX-B-1：handlePickLocal 改为直接引用原文件不再复制 source（同步调整测试）；FIX-B-2：建立按作品临时资源清单，清理仅在真实发送成功/取消时按作品执行，失败保留，移除流程完成即全局清理；FIX-B-3（可选，需用户明确授权）：历史 source 副本（及 recorder/final/work 残留）清理 |
| 未确认事项 | 未直接查看用户截图；用户是否曾配置在线凭据/使用的 Provider；manual“确认已成功”是否等同发送成功口径；取消创作入口范围；历史遗留文件清理授权；修复后需隔离/实机回归（本轮未运行任何相关流程） |
| 工作区/校验 | git status --porcelain=v1 核查前后均为 **134 条**；REPORT-INDEX.json 36 → 37；数据中心只读校验核查前/归档后均为 **错误 1745 / 告警 830**（Markdown 档案 156 → 157，无新增错误/告警）；历史报告保留未覆盖 |
| 下一步 | **无自动下一任务；未自行修复**；等待用户审阅报告并明确授权后续修复（FIX-A-1/FIX-B-1/FIX-B-2）及是否清理历史临时文件（FIX-B-3） |

---

## 48. 在线 AI 语音服务入口进入条件修复（2026-12-29 · ROKIT-ONLINE-VOICE-ENTRY-ENABLEMENT-FIX-001）

| 项目 | 内容 |
|---|---|
| 状态 | 实施、专项测试、定向回归、报告归档、索引与双检查点更新完成并停止；**未调用真实 Provider API/TTS**；未读取/输出/修改真实 API Key；未修改 Credential Registry/Policy/认证/凭据隔离；未修改视频/音频临时文件生命周期代码及 `temp/videos/source`；未执行清理；未扩大到 FIX-B-1/2/3；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/` |
| 报告 | `collaboration/reports/full/REPORT-rokit-online-voice-entry-enablement-fix--ARC-COLLAB-20261229-0007.md`（archive_id `ARC-COLLAB-20261229-0007`；REPORT-INDEX.json 37 → 38 条） |
| 实现摘要 | `index.html`：新增 `_veIsRegisteredOnlineEngine` 与 `_veOnlineStatusToDetect`；`_veModeDetectInfo` 新增 `online.entrySelectable`（`selectable` 仍仅在 available 时为 true）；`_kindCard`/`_engineCard`/`voiceEnginePickKind`/`voiceEnginePickEngine` 对已注册在线 Provider 放行进入配置表单并保留「暂不可用」原因；`_nextBlockedReason` 对已注册在线引擎返回明确配置提示并保留旧 `online-stub` 行为；`_veOnlineStatusView` 新增 invalid-credential-ref/credential-policy-blocked/credential-unavailable 映射；`_applyQwenOnline` 与 `_voicePreflightForGeneration` 统一状态映射并在失败时更新 onlineDetect/modeDetect/apiKeyPresent；另修正通用在线面板 `pid`→`_gpid` 未定义引用（当前基线已存在，阻塞通用 Provider 配置表单渲染） |
| 执行门禁 | `voiceEngineNext`、`voiceEngineRunTest`（在线 `available!==true` 时拦截，不调用 `voiceEngineTestGenerate`）、`_voicePreflightForGeneration` 仍严格拦截；未配置凭据不能发起真实在线合成/检测；三个保存 handler 保存成功后重新调用 `voiceEngineDetectOnlineEngine` 刷新界面；密钥不回显/不写入前端 state |
| 12 Provider | `aliyun-qwen`、`aliyun-minimax`、`google-gemini`、`volc-doubao`、`aliyun-cosyvoice`、`minimax-native`、`minimax-native-cn`、`minimax-native-ws`、`minimax-native-cn-ws`、`deepseek`、`openai-gpt`、`siliconflow` 全部通过未配置 Key 入口/配置表单/不发起真实调用/拦截检查 |
| 测试 | 新增 `tests/voice-online-entry-enablement.test.js` **20/20** 通过；三个既有沙箱测试仅补充 `FN_NAMES`；定向回归 7 文件 **180 通过 / 1 失败**（失败为 `voice-engine-pages.test.js` 既有字幕占位断言，HEAD 即不存在该字符串，与本轮无关） |
| 工作区/校验 | `git status --porcelain=v1` 任务前 **134** → 完成后 **135**（+1 新增未跟踪测试文件；`index.html` 原已在 M 列表）；未执行 Git 写操作；REPORT-INDEX.json 37 → 38；数据中心只读校验前/后均 **错误 1745 / 告警 830**（Markdown 档案 157 → 158，无新增错误/告警）；历史报告保留未覆盖 |
| 下一步 | **无自动下一任务；已停止**；等待用户审阅报告；FIX-B-1/FIX-B-2/FIX-B-3 及能否清理历史临时文件仍待用户单独明确授权；真实 API 实测仍待单独授权与费用/区域/音色确认 |

---

## 49. MiniMax 在线语音运行时链路只读诊断（2026-12-29 · ROKIT-MINIMAX-ONLINE-VOICE-RUNTIME-DIAGNOSTIC-001）

| 项目 | 内容 |
|---|---|
| 状态 | 只读诊断、报告归档、索引与双检查点更新完成并停止；**未修改任何项目代码/配置/测试/数据库**；未读取/输出真实 API Key；未调用真实 API；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/` |
| 报告 | `collaboration/reports/full/REPORT-rokit-minimax-online-voice-runtime-diagnostic--ARC-COLLAB-20261229-0012.md`（archive_id `ARC-COLLAB-20261229-0012`；REPORT-INDEX.json 42→43 条） |
| 结论 | ① AI 模型 Key 不自动成为语音凭据，无显式复用/对账则检测 `no-api-key`；② 页内复用/新建固定 `accountType:'unknown'`，MiniMax TTS 仅允许 `payg`/`subscription`，Policy 以 `account_type_unconfirmed` 拒绝预检，绑定不建立；③ 在线入口 `entrySelectable` 仅基于已注册 Provider、与 `onlineReady` 无关，未就绪仍允许选择（ARC-COLLAB-20261229-0007 有意设计，与当前产品规则冲突）；④ `saveCfg`/页内复用刷新链路存在竞态缺口；⑤ provider 落 `custom` 时复用被拒；已排除 `minimax-native-cn` 元数据不一致 |
| 最小修复建议（未实施） | 在线页增加账户类型选择并传 `payg`/`subscription`；在线方式可选性改由检测结果 `online.selectable` 门控（保留显式配置入口）；补齐保存/复用后重检与 pending；明确 AI Key 不自动用于语音的提示；`custom` 情形明确阻断 |
| 验证分工 | 离线 Mock：入口门控、`accountType` 载荷、Policy 正负例、刷新触发、元数据一致性；用户真实环境/真实 API：本机 `settings.provider`、实际检测 `reason`、凭据/绑定状态、真实 TTS 合成（需单独授权与费用确认） |
| 下一步 | **无自动下一任务；已停止**；等待用户审阅并明确授权修复；真实 API 实测需用户单独授权与费用确认 |

---

## 50. 通用多供应商在线 AI 语音架构改造方案只读设计（2026-12-29 · ROKIT-UNIVERSAL-ONLINE-VOICE-ARCHITECTURE-PLAN-001）


| 项目 | 内容 |
|---|---|
| 状态 | 只读架构调查与方案设计、报告归档、索引与双检查点更新完成并停止；**未修改/创建/删除/覆盖任何项目代码、配置、测试、数据库或用户数据**；未读取/输出真实 API Key；未调用真实 Provider API；未执行 Git 写操作；未调用 M4/子 Agent；未创建 `projects/ROKIT/`；未开始任何实施 |
| 报告 | `collaboration/reports/full/REPORT-rokit-universal-online-voice-architecture-plan--ARC-COLLAB-20261229-0013.md`（ARC-COLLAB-20261229-0013；REPORT-INDEX.json 43→44 条） |
| 现状结论 | 在线语音主路径未接入 `voice/contracts.js` 与 `voice/registry.js`（仅 local-xtts）；供应商目录由 `online-tts-service.js` 三份手写静态表 + 12 个手写 `_xxxEngine()` 维护；凭据双轨（`voice-cred:*` 旧槽位 vs Registry）且页内固定 `accountType:'unknown'` 被 Policy 拒绝；检测仅 `available+reason` 无分层状态；入口 `entrySelectable` 与 `onlineReady` 无关（0007 有意）；刷新/并发缺 pending；`custom` 映射落空 |
| 方案要点 | ① Provider 描述符 + 注册表（`providers/index.js`）取代静态表，启用 `contracts` 校验；② CredentialResolver 唯一解析链（Registry 优先→旧槽位回退），账户类型从 capability-catalog 读取，不硬编码、不放宽 Policy；③ 六层状态机（ready/not_configured/credential_invalid/policy_blocked/unavailable/detecting + stale）与原因码；④ 配置入口 configSelectable 与使用入口 useSelectable 分离；⑤ 统一 ProviderAdapter 契约、协议差异保留各 provider；⑥ 检测 requestId + pending 防竞态 |
| 分阶段 | P0 修复阻断缺陷（账户类型控件 + 入口门控）；P1 注册表与契约接入（行为保持）；P2 统一凭据解析与复用体验；P3 状态机/刷新/竞态；P4 迁移兼容与文档。每阶段含目标/文件/改动/前置/离线测试/回归/验收/回退，测试矩阵覆盖 13 类 |
| 待用户决定 | AI Key 是否自动用于语音；未就绪是否禁止选中在线方式（改 0007 断言）；账户类型控件位置；旧槽位迁移策略；是否批准 P0–P4 及是否先只做 P0；注册表发现方式；真实 API 验证授权；`custom` 复用方式 |
| 工作区/校验 | 只读设计，未修改项目文件；仅新增报告、REPORT-INDEX.json 43→44、更新双 checkpoint |
| 下一步 | **无自动下一任务；已停止**；等待用户与 ChatGPT 审阅后再决定实施授权 |

---

## 51. 通用多供应商在线 AI 语音 P0 缺陷修复（2026-12-29 · ROKIT-UNIVERSAL-ONLINE-VOICE-P0-REPAIR-001）

| 项目 | 内容 |
|---|---|
| 状态 | 仅 P0 实施完成、定向/广域离线回归通过、正式归档、双 checkpoint 更新后停止。**未进入 P1–P4**；未调用真实 MiniMax/TTS API；未读取/输出/记录真实 API Key 或 OS 凭据；未修改真实凭据/数据库；未修改 policy.js / capability-catalog.js / ai/service.js / ai/coordinator.js；未新增供应商；未做任何 Git 写操作；未调用 M4/子 Agent；未创建 projects/ROKIT/ |
| 归档 | collaboration/reports/full/REPORT-rokit-universal-online-voice-p0-repair--ARC-COLLAB-20261229-0014.md（ARC-COLLAB-20261229-0014），REPORT-INDEX.json 44→45 条 |
| 改动 | ai-launch-master/electron/voice/online-tts-service.js（listOnlineEngines() 从能力目录附加 allowedAccountTypes / capabilityRegions）；ai-launch-master/index.html（账户类型 helper/字段、_veReadScopeForReuse 与复用/Generic/Qwen/MiniMax 保存清除的阻止+stale+重检、_aiCredExplicitAccountBlock、_aiCredRefreshOnlineVoice 重写、_veModeDetectInfo/_kindCard/_engineCard/voiceEnginePickKind/voiceEnginePickEngine/_nextBlockedReason/_veEngineUnavailableReason 配置入口与使用入口分离、_veOnlineStatusView/_veOnlineStatusToDetect 状态细分、voiceEngineDetectOnlineEngine/AllOnline 请求版本号+pending+detect-failed、_voicePreflightForGeneration pending/stale/detect-failed 防护）；测试 tests/voice-online-entry-enablement.test.js（20→25）、tests/ai-model-voice-credential-integration.test.js（8→9）、新增 tests/voice-p0-account-type-registry.test.js（6 用例） |
| 判定 | configSelectable = entrySelectable = 存在已注册已实现在线引擎（未配置/检测中/失败/陈旧可进入配置）；useSelectable = selectable = onlineStatus 为 available 且 !onlineStale 且 !onlineBusy（仅真实检测成功且非 pending/非 stale 可使用）；onlineStatus 新增 stale；0007 入口放行已正式修正为配置入口语义 |
| 安全边界 | Registry 只存非敏感 metadata；Resolver resolveForUse 唯一解密通路（secretValue 非枚举、串行化不含密钥）；Renderer 不回显/不写 state Key；llm-api-key 仅显式确认后经 adoptLegacy 按策略迁移；旧 voice-cred:* 兼容且不自动迁移/删除；custom 按 issuer 硬隔离不误复用 |
| 检测竞态 | ve.onlineDetectReq[pid] 递增请求号 + ve.onlineDetectPending[pid]；非最新结果丢弃；失败/异常映射 detect-failed 覆盖旧成功；保存/复用/清除/账户变更后 _veMarkOnlineDetectStale+刷新；检测中保存置 onlineRedetectPending |
| 测试 | ① P0 定向+后端/凭据/文本模型 16 文件 **231/231 通过**（含 voice-online-entry-enablement 25/25、ai-model-voice-credential-integration 9/9、voice-p0-account-type-registry 6/6、ai-minimax-phase2c1 16/16、ai-minimax-subscription-ui 7/7、ai-voice-availability-repair 11/11、voice-workflow-ux-detection 21/21、voice-engine-selection-guard 20/20、voice-expansion-ui-wiring 8/8、ai-credential-ref-fail-closed 17/17、ai-capability-registry 17/17、ai-cross-provider-boundary-validation 16/16、AI 文本 4 文件 58/58）；② 广域语音/XTTS/导出 29 文件 **482/482 通过**（含 xtts-xtts-v2-ref 18/18、voice-phase1-local-xtts 39/39、voice-engine-local-availability 31/31、voice-engine-ui 70/70）；③ node --check 通过，index.html 脚本块 vm.Script 解析通过（length=1162993）；④ 历史失败 tests/ai-voice-cleanup.test.js:237、tests/voice-engine-pages.test.js:89 原状复现（2 文件 22 通过/2 失败，位置原因未变，未删改/未弱化） |
| 统计/校验 | git status --porcelain 实施前 **140** 条 → 完成后 **141** 条（+1 为新增测试文件）；未暂存/提交/推送，未执行任何 Git 写操作 |
| 下一步 | **不自动接续任何任务，立即停止**；等待 ChatGPT 审阅报告与用户下一步指令（P1–P4 授权另行确认） |


---

### 项目检查点

- 任务：`ROKIT-UNIVERSAL-ONLINE-VOICE-P0-FOLLOWUP-AUDIT-001`
- 报告：`collaboration/reports/full/REPORT-rokit-universal-online-voice-p0-followup-audit--ARC-COLLAB-20261229-0015.md`（`ARC-COLLAB-20261229-0015`；REPORT-INDEX.json 45 → 46 条）
- 判定：A **发现问题**（账户类型 UI/设置页静态写死 payg/subscription，假设 free/enterprise 无法正确选择或提交）；B **发现问题**（旧成功响应在 `_isLatest` 检查前写回 config/binding）；C **发现问题**（C-1 账户类型变更只标 stale 不重检、C-2 失败 AI 凭据操作触发全量 stale/重检、C-3 创建凭据成功但 provider 保存失败未刷新，均 P1）；D **已确认通过（静态/离线范围内）**
- 测试：本次离线 10 文件 **171/171 通过**（含 voice-online-entry-enablement 25、ai-model-voice-credential-integration 9、voice-p0-account-type-registry 6、ai-minimax-subscription-ui 7、ai-minimax-phase2c1-integration 16、ai-voice-availability-repair 11、voice-engine-selection-guard 20、ai-credential-ref-fail-closed 17、voice-phase1-local-xtts 39、voice-workflow-ux-detection 21）；已有测试未覆盖 free/enterprise、旧响应回写 config/binding、失败操作刷新
- 四问结论：P0 **不能正式关闭**；必须先修 A（P0-A，A-1 + A-2）与 B（P0-B，B-1）；C 项、B 次要展示/防御项、专用面板未来适配及测试扩展可留 P1；**暂不建议进入 P1**，先完成 A/B 补修并回归
- 边界：只读审计；未修改项目代码/测试/配置/文档/数据；未调用真实 API/真实 Key/OS 凭据；未执行 Git 写操作；未调用 M4/子 Agent；未进入 P1–P4；未覆盖原 ARC-COLLAB-20261229-0014
- 下一步：**立即停止**，等待 ChatGPT 审阅与用户下一步指令

---

## 52. 通用多供应商在线 AI 语音 P0 修复后只读审计（2026-12-29 · ROKIT-UNIVERSAL-ONLINE-VOICE-P0-FOLLOWUP-AUDIT-001）
| 项目 | 内容 |
|---|---|
| 状态 | 只读审计、报告归档、索引与双 checkpoint 更新完成并停止；未修改项目代码/测试/配置/文档/数据；未调用真实 API；未读取/输出真实 API Key 或 OS 凭据；未执行 Git 写操作；未调用 M4/子 Agent；未进入 P1–P4 |
| 报告 | `collaboration/reports/full/REPORT-rokit-universal-online-voice-p0-followup-audit--ARC-COLLAB-20261229-0015.md`（`ARC-COLLAB-20261229-0015`；REPORT-INDEX.json 45 → 46 条）；关联 `ARC-COLLAB-20261229-0014`，未覆盖原报告 |
| A 账户类型通用性 | **发现问题**：`_veAccountTypeFieldHtml`（index.html:12166-12179）硬编码过滤 payg/subscription 且空结果回退；假设 `['free']` 仅渲染 payg/subscription、`_veAccountTypeForScope` 返回空串阻塞保存；`['enterprise']`/`['payg','free']` 等无法完整选择；设置页 `aiCredScopeAccount`/`aiCredAdoptAccount`/`aiCredCreateAccount`（2669/2679/2690）静态选项缺 enterprise（scope 缺 free）。MiniMax payg/subscription、后端目录读取/Policy 校验已通过 |
| B 批量检测竞态 | **发现问题**：`_applyQwenOnline`（10680-10706）在 `if (!_isLatest) return`（10724）之前写回 config/binding；时序 t0 req1、t1 批量/新检 req2、t2 新结果 B 写入、t3 旧 req1 晚到把 config/binding 回退为旧 A，检测状态仍为新结果。状态/pending 最新性防护、失败映射 detect-failed、批量递增请求号与 `onlineRedetectPending` 已通过 |
| C 凭据变更刷新 | **发现问题（P1）**：保存/清除/显式复用成功路径与 `_aiCredRefreshOnlineVoice` 基本通过；C-1 `voiceOnlineAccountTypeChange`（12200-12210）仅标 stale 不自动重检；C-2 设置页 AI 凭据 handler 失败也刷新全量在线检测（4498/4529/4574/4600/4616/4631/4643/4681/4701）；C-3 Generic/Qwen 创建凭据成功但 provider 保存失败未标 stale/未重检；以上均失败关闭/不误报成功 |
| D 安全与架构约束 | **已确认通过（静态/离线范围内）**：llm-api-key 显式确认迁移；旧 voice-cred:* 兼容不自动迁移/删除；issuer/custom 隔离；Renderer 不持久化/不回显 Key；Registry 仅 metadata、Resolver 唯一解密；Policy/catalog 未放宽；KIND_ONLINE 与 XTTS/realtime 独立保留；真实 Electron/OS 凭据/真实 API 未测，**证据不足，无法确认** |
| 测试 | 离线 10 文件 **171/171 通过**（voice-online-entry-enablement 25/25、ai-model-voice-credential-integration 9/9、voice-p0-account-type-registry 6/6、ai-minimax-subscription-ui 7/7、ai-minimax-phase2c1-integration 16/16、ai-voice-availability-repair 11/11、voice-engine-selection-guard 20/20、ai-credential-ref-fail-closed 17/17、voice-phase1-local-xtts 39/39、voice-workflow-ux-detection 21/21）；未跑全量/历史失败 |
| 结论（四问） | ① P0 **不能正式关闭**；② 存在必须先修 P0 问题：A（A-1+A-2）与 B（B-1）；③ C-1/C-2/C-3、B 次要展示/防御边界、专用面板未来适配、测试扩展可留 P1；④ **暂不建议进入 P1**，先完成 A/B 补修、回归与复核 |
| 下一步 | **立即停止**，不自动接续任务；等待 ChatGPT 审阅与用户下一步指令 |


---

## 53. 通用多供应商在线 AI 语音 P0 最终补修（2026-12-29 · ROKIT-UNIVERSAL-ONLINE-VOICE-P0-FINAL-REPAIR-001）
| 项目 | 内容 |
|---|---|
| 状态 | 实施与离线验收完成、报告归档、索引与双 checkpoint 更新完成并停止；未调用真实 API/真实 Key/OS 凭据；未执行 Git 写操作；未调用 M4/子 Agent；未进入 P1–P4 |
| 报告 | `collaboration/reports/full/REPORT-rokit-universal-online-voice-p0-final-repair--ARC-COLLAB-20261229-0016.md`（`ARC-COLLAB-20261229-0016`；REPORT-INDEX.json 46 → 47 条）；关联 `ARC-COLLAB-20261229-0014`、`ARC-COLLAB-20261229-0015`，未覆盖原报告 |
| P0-A | 已修复：在线面板 `_veAllowedAccountTypes/_veRequiresAccountType/_veAccountTypeForScope/_veAccountTypeFieldHtml/_veAccountTypeSelection` 与设置页 `aiCredScopeAccount/aiCredAdoptAccount/aiCredCreateAccount` 均按 Capability `requirements.allowedAccountTypes` 动态生成与校验；空列表中性 unknown 不强制、含 unknown 不强制且保留其它选项、必选加占位符、非法值返回空阻断；常见类型友好标签、自定义合法类型可选可提交；文案去除 payg/subscription 全集；Qwen/MiniMax 面板接入字段；后端 policy/coordinator/registry 未改动、Policy 未弱化（虚拟能力克隆验证） |
| P0-B | 已修复：`_applyQwenOnline` 共享写入（providerConfigs/providerBindings/旧 config/binding/onlineDetect/pending/UI 副作用）全部后移至最新 requestId 检查之后；`voiceEngineDetectAllOnline` 对全部在线引擎递增 `onlineDetectReq`；`_aiCredRefreshOnlineVoice` 对全部在线引擎递增版本并清 pending，仅已实现引擎写 stale；真实异步时序测试覆盖旧响应早晚到、A 成功 B 失败/异常、单引擎批量交错、保存重检、凭据刷新重检、连续 4 请求乱序仅最新提交 |
| 测试 | 新增 `tests/voice-p0-final-repair.test.js` 27/27；0015 所列 10 文件 171/171；其他相关回归 23 文件 450/450；合计 **35 文件 648/648 通过**；`ai-minimax-subscription-ui.test.js` 静态 option 断言同步为动态逻辑断言（仍 7/7，不弱化）；`index.html` 最大内嵌脚本 vm.Script 语法检查通过（bytes=1170371）；历史失败 ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89 未触碰 |
| P0 关闭条件 | 0015 要求先修的 A（A-1+A-2）与 B（B-1）均已修复并有专项证据；C-1/C-2/C-3 等保持可留 P1；**P0 关闭条件满足，可正式关闭 P0**；是否进入 P1 待用户明确授权 |
| 统计/校验 | git status --porcelain 基线 141 条 → 完成后 **142** 条（+1 新增专项测试文件；另修改 index.html 与 ai-minimax-subscription-ui.test.js）；未暂存/提交/推送；数据中心只读校验写入前错误 1745/告警 830（历史遗留） |
| 下一步 | **不自动接续任何任务，立即停止**；等待用户下一步指令（P1–P4 授权另行确认） |

---

## 2026-12-29 通用多供应商在线 AI 语音 P1 实施方案只读调查与归档（ROKIT-UNIVERSAL-ONLINE-VOICE-P1-IMPLEMENTATION-PLAN-001）
> 本段追加于末尾，不修改上方已有 checkpoint。

| 项目 | 内容 |
|---|---|
| 状态 | 只读调查与 P1 实施设计完成，已归档并更新双 checkpoint 后停止。未修改任何 Rokit 代码/测试/配置/用户数据（仅本 checkpoint 记录）；未读取/输出真实 API Key 或 OS 凭据；未调用真实 API；未执行 Git 写操作；未调用 M4/子 Agent；未开始 P1 实施，未进入 P2–P4；未创建 projects/ROKIT/。 |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P1-IMPLEMENTATION-PLAN-001；ARC-COLLAB-20261229-0017；collaboration/reports/full/REPORT-rokit-universal-online-voice-p1-implementation-plan--ARC-COLLAB-20261229-0017.md；REPORT-INDEX.json 47→48。关联 0013–0016，均未覆盖。 |
| 现状结论 | registry.js 仅注册 local-xtts，在线未接入；online-tts-service.js 手写 PROVIDERS(12)/PILOT(11)/SCOPED(8)/PROVIDER_METADATA(11) 与 11 个 _xxxEngine 工厂（生成 12 引擎）、_buildRequest 分支；contracts.js 只有 provider/model/adapter 契约且已接入生产校验，无 Descriptor/冲突校验；online-catalog.js 手写 12 个 Provider 与系统音色注册；P0-A 账户类型动态化来自 capability-catalog，P0-B requestId 竞态保护在 index.html。 |
| 特别兼容边界 | aliyun-minimax：能力目录 tts:aliyun-minimax.content 存在（pilot=false、allowedAccountTypes=['unknown']、endpointProfile=undefined、endpointHosts=[]、issuer=aliyun-bailian/apiProduct=bailian-minimax-speech/authScheme=bearer），provider 模块未导出这些元数据且无 CONFIG_FIELDS；P1 以唯一 legacy-compat Descriptor 接入，endpointProfile=null 白名单，不进入 pilot 映射，不改变旧槽/旧 UI/旧输出。 |
| 方案要点 | 扩展现有 registry.js 不建第二套 Registry；每个在线模块导出纯数据 PROVIDER_DESCRIPTOR；新增 providers/index.js 显式列 12 项；contracts.js 新增 Descriptor/Capability 绑定/实例一致性校验；registry.js 新增 registerDescriptor 与重复 ID/Capability/EndpointProfile/产品面冲突检查，禁止 Descriptor 覆盖 allowedAccountTypes/policy；online-catalog 与 online-tts-service 从 registry 派生；保留旧配置/旧 IPC/旧 voice-cred:* /旧源码锚点。 |
| 改动范围（设计） | 修改：contracts.js、registry.js、qwen-tts.js、minimax-speech.js、其余 9 个在线 Provider 模块、online-catalog.js、online-tts-service.js；新增：providers/index.js、建议 2 个 P1 专项测试；不改：policy.js/coordinator.js/service.js/capability-catalog.js/main.js/preload.js/index.html/credentials.js/legacy-bridge.js 及全部既有测试。 |
| 测试矩阵 | 22 类：注册成功、ID 重复/冲突、未知 Capability、Descriptor 缺字段、Endpoint 不匹配、Region 不匹配、AuthScheme 不匹配、AccountType 规则、issuer 隔离、custom 隔离、旧配置兼容、旧入口兼容、Adapter 错误、多 Provider 并存、P0 动态账户类型回归、P0 requestId 竞态回归、入口分离、XTTS-v2、KIND_ONLINE、内容配音、Realtime、AI 文本模型与四种兼容协议。本任务未运行新全量测试；P0 基线为 0016 的 35 文件 648/648。 |
| 验收/回滚 | 12 项注册、11 pilot/8 scoped/11 metadata 与 listOnlineEngines 输出快照一致；旧行为与安全边界回归通过；历史失败 ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89 保持原状；P1 无数据/配置格式变更，回滚为代码回滚。 |
| 统计/校验 | git status --porcelain 基线/结束均为 142 条；REPORT-INDEX 48 条。数据中心只读校验写入前历史基线错误 1745 / 告警 830；写入后复核结果以本轮最终汇报为准。 |
| 待确认 | aliyun-minimax 是否接受 legacy-compat 保留；Descriptor 纯数据+hooks 位置；源码锚点测试是否同意保留锚点完全不改；内部映射是否先派生不删除；是否允许 online-provider-kit 纯函数 helper；注册失败是否直接抛错（不加旧硬编码回退开关）；P1 验收是否仅离线 Mock；真实端到端另行授权。 |
| 下一步 | 仅完成 P1 只读方案归档，立即停止；不自动实施 P1，不进入 P2–P4；等待用户/ChatGPT 明确授权。 |


---

## 2026-12-29 通用多供应商在线 AI 语音 P1 实施与归档（ROKIT-UNIVERSAL-ONLINE-VOICE-P1-IMPLEMENTATION-001）
> 本段追加于末尾，不修改上方已有 checkpoint。

| 项目 | 内容 |
|---|---|
| 状态 | P1 Provider Descriptor / Registry / Catalog Integration 实施与离线验收完成，报告归档、索引与双 checkpoint 更新后停止；未进入 P2–P4；未调用真实供应商 API；未读取/输出真实 API Key、真实凭据或 OS 凭据；未修改真实凭据/数据库；未执行任何 Git 写操作；未调用 M4/子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P1-IMPLEMENTATION-001；ARC-COLLAB-20261229-0018；collaboration/reports/full/REPORT-rokit-universal-online-voice-p1-implementation--ARC-COLLAB-20261229-0018.md；REPORT-INDEX.json 48→49。关联 0017/0016/0015/0014，均未覆盖。 |
| 关键实现 | Descriptor 单一事实来源（仅身份/显示名/类型/工作流/Capability 关联，禁止复制 issuer/apiProduct/authScheme/endpointProfile/regions/pilot/allowedAccountTypes/Policy/凭据槽位）；原 registry.js 扩展 Descriptor/hooks/索引/实例创建/失败关闭，默认 Registry 仍仅 local-xtts 且与在线 Registry 独立；新增 providers/index.js 显式 12 项清单（无目录扫描/自动发现）；online-catalog 经 Registry 创建并按 Descriptor 顺序调用 Voice Hook；online-tts-service 的 PROVIDERS/ONLINE_PROVIDER_IDS/PILOT/PROVIDER_METADATA/SCOPED 全部由 Registry + service hooks + capability-catalog 派生，保留 12 顺序、旧配置、旧输出、generateLegacy、KIND_ONLINE 与 OpenAI 锚点 |
| 多对多/兼容 | 支持 Provider↔Capability 多对多、同 Endpoint Profile 多 Provider 合法引用、同 Provider 重复 Capability 去重、唯一查询多结果抛 capability_ambiguous；aliyun-minimax 为唯一 legacy-compat（不伪造 endpointProfile、不标 pilot、不生成 pilotCapabilityId、白名单不扩展、保留旧配置/旧 UI/voice-cred:aliyun-minimax/旧输出）；minimax-native-ws-tts 正确处理 global/cn 双 Descriptor/双工厂/双实例 |
| 修改文件 | 允许范围内：contracts.js、registry.js、providers/index.js（新增）、11 个在线 Provider 模块、online-catalog.js、online-tts-service.js；新增 tests/voice-p1-provider-descriptor-registry.test.js；online-provider-kit.js 未修改；禁止修改文件均未触碰 |
| 测试 | P1 专项 40/40；批次1（P0 8 + P1 1 + 服务/集成 9，共18文件）276/276（P0 115 + P1 40 + 服务/集成 121）；批次2（31文件）548通过/2历史失败；批次3（7文件）138/138；node --check 17文件全部 exit 0；历史失败 tests/ai-voice-cleanup.test.js 第8项(:237)、tests/voice-engine-pages.test.js step=14(:89) 保持原状，未删除/跳过/弱化/伪装通过；未沿用 0016 历史数字，已重新执行相关 P0 测试 |
| _buildRequest 结论 | 新增 Provider 仍可能需要修改 online-tts-service.js 的 _buildRequest()：该函数仍按 providerId 分支且 Qwen 为兜底，请求语义不同的新 Provider 必须增分支；本阶段不宣称完全插件化 |
| 统计/校验 | git status --porcelain 基线 142 条 → 完成时 143 条（+1 新增专项测试文件）；未暂存/提交/推送；数据中心只读校验归档后 exit=1，错误 1745 / 告警 830（历史迁移资料基线），未命中 ARC-COLLAB-20261229-0018 / 本档案路径 |
| 下一步 | 立即停止；不自动进入 P2/P3/P4；不执行 Git commit/push；等待 ChatGPT 审阅与用户下一步指令 |

---

## 2026-12-29 通用多供应商在线 AI 语音 P2 实施方案只读调查与归档（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-IMPLEMENTATION-PLAN-001）
> 本段追加于末尾，不修改上方已有 checkpoint。

| 项目 | 内容 |
|---|---|
| 状态 | 只读调查与 P2 方案设计完成，已归档并更新双 checkpoint 后停止；未修改任何 Rokit 项目代码、测试、配置或真实数据；未读取/输出真实 API Key 或 OS 凭据；未调用真实供应商 API、真实 TTS 或真实网络；未执行 Git 写操作；未调用 M4/任何子 Agent；未开始 P2 实施，未进入 P3/P4；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-IMPLEMENTATION-PLAN-001；ARC-COLLAB-20261229-0019；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-implementation-plan--ARC-COLLAB-20261229-0019.md；REPORT-INDEX.json 49→50。关联 0018/0017/0016/0015/0014，均未覆盖。 |
| 现状结论 | 新体系 electron/ai/*（Registry/SecretStore/Policy/Resolver/Lease/Service/Coordinator）已存在且能力完整；旧 voice/credentials.js 管理 voice-cred:* 与 voice-cred-meta:*；online-tts-service.js 有显式 credentialRef 时走 Resolver/Policy/Lease/SecretStore/失败关闭，但无 ref 时仍直接使用旧 credentialStore，是 P2 关键缺口；启动时仅镜像非敏感 credentialRef，不触碰 OS 凭据、不迁移旧槽；preload 无读取密钥通道 |
| 关键边界 | 保持 P1 Descriptor/Registry/Catalog：12 Provider、11 pilot、1 唯一 legacy-compat（aliyun-minimax）、原始显式清单、多对多索引、_buildRequest() 仍有 Provider 分支、不宣称完全插件化；默认 Registry 仍仅 local-xtts；llm-api-key 不自动用于在线语音，仅显式接纳/迁移且确认后仍需完整兼容性校验；不同供应商隔离、custom 仅 issuer 一致可复用、协议相同不推断供应商相同；复用必须显式确认；MiniMax 账户类型规则不写死公共凭据模块；严禁启动自动复制/迁移真实密钥、严禁新凭据验证可用前删除旧凭据；继承 P0-B requestId/pending/stale |
| 方案要点 | 本报告为 P2-0 方案：P2-1 Resolver 唯一入口与 legacy 受控兼容；P2-2 生命周期治理与显式迁移/新建接线；P2-3 Renderer 状态与 P0 并发保护继承；P2-4 失败恢复与一致性强化；P2-5 四条工作流回归；P2-6 最终离线验收与归档关闭；每阶段独立门禁、独立验收/归档并停止，不自动进入下一阶段；报告含 A–P 章节、12 张 Mermaid 架构图（含真实密钥流向图）、28 项测试矩阵 M01–M28、文件修改清单、验收/回滚与 10 项待用户确认 O-1 至 O-10 |
| 工作流边界 | 内容配音与 OpenAI Realtime 属于不同业务工作流，可共享底层 Resolver/存储/错误处理，不强行统一业务接口；XTTS-v2 保持独立且不强迫使用在线 API Key；不修改 AI 文本模型现有配置/Provider/四种兼容协议/调用链；不改变现有 TTS 请求协议和音频生成流程 |
| 测试基线 | 本轮离线执行 11 文件共 230/230 通过（临时 SQLite + 内存凭据后端/Mock，未接触真实 keytar、真实 DB 或网络）；历史失败保持 tests/ai-voice-cleanup.test.js 第 8 项(:237) 与 tests/voice-engine-pages.test.js step=14(:89)，未修复/未跳过/未弱化 |
| 统计/校验 | git status --porcelain 基线/结束均应保持 143 条（未修改项目代码/测试/配置，仅更新报告/索引/双 checkpoint）；数据中心只读校验以本轮最终复核为准，历史基线约 exit=1、错误 1745 / 告警 830，需确认未命中 ARC-COLLAB-20261229-0019 / 本档案路径 |
| 待确认 | O-1 旧槽保留；O-2 legacy 兼容读取是否允许无 Registry lease；O-3 创建成功但配置保存失败处理；O-4 旧槽删除单独确认；O-5 是否允许最小 UI 适配；O-6 内容配音/Realtime 边界；O-7 幂等恢复策略；O-8 仅离线验收；O-9 aliyun-minimax 保持 legacy-compat；O-10 扩展 Resolver/Service 受控 legacy 兼容接口 |
| 未验证风险 | 未调用真实 API/TTS/WS；未接触真实 OS 凭据/keytar/真实 DB；未运行全量测试；未验证真实 Electron UI；未验证真实生产迁移、断电/多实例并发；真实端到端需另行任务、单独授权并确认费用/凭据 |
| 下一步 | 立即停止；不自动开始 P2 实施，不进入 P3/P4；不执行 Git commit/push；等待 ChatGPT 审阅与用户下一次明确授权 |

---

## 2026-12-29 通用多供应商在线 AI 语音 P2-1 实施与归档（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-IMPLEMENTATION-001）
> 本段追加于末尾，不修改上方已有 checkpoint。

| 项目 | 内容 |
|---|---|
| 状态 | P2-1 Resolver 唯一入口与在线语音 Legacy 受控兼容实施与离线验收完成；报告归档、索引与双 checkpoint 更新后立即停止；未进入 P2-2 至 P2-6/P3/P4；未读取/输出/复制/修改真实 API Key、keytar/OS 凭据、真实用户数据或生产数据库；未调用真实 API/TTS/WebSocket/计费；未执行任何 Git 写操作；未调用 M4/任何子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-IMPLEMENTATION-001；ARC-COLLAB-20261229-0020；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-implementation--ARC-COLLAB-20261229-0020.md；REPORT-INDEX.json 50→51。关联 0019/0018/0017/0016/0015，均未覆盖 |
| 修订 A（Managed/Legacy 分离） | 11 个 voice-online Pilot 保持完整 Gate/Policy/Lease/SecretStore/失败关闭；正式 legacy=true 白名单仅 tts:aliyun-minimax.content 且非 Pilot，不伪造 pilot=true/endpointProfile/pilotCapabilityId/Registry Credential/Lease；非白名单 legacy=true 返回 legacy_compat_not_allowed；Pilot 迁移回退仅内部 allowPilotLegacyFallback=true 且先过能力元数据 Gate |
| 修订 B（Legacy Read Coordination） | Resolver 新增 createLegacyLockManager；Service 共享 legacyLockManager/legacyAudit/withLegacyLock 并包装 coordinatorLegacyReader；TTS _saveProvider/_clearProviderKey 全程持锁并 finally 释放；main.js bridge 仅非敏感转发 acquireLegacyLock/legacyAudit；支持超时/取消/幂等释放/审计脱敏；锁为当前主进程内共享锁，不是跨进程锁，不创建 Registry Lease |
| 修订 C（来源与失败关闭） | 来源语义 explicit-ref > registry-binding > legacy-compat > unconfigured；显式 ref 权威，畸形/缺失/撤销/策略失败失败关闭且不回退 Binding 或旧槽；显式 credentialRef:null 标记 cleared 并抑制 Binding，TTS 写 credentialRefCleared:true 且不写 credentialRef；畸形 ref 原样保留；preview/consumerStatus metadata-only 不读明文不申请 Lease；stripSensitive 递归覆盖嵌套/数组/循环/Error/Authorization/Bearer/query |
| 修订 D（幂等与恢复） | 复用既有 electron/ai/coordinator.js operation 状态机、稳定 operationId/幂等 alreadyProcessed、启动 recoverAllOperations() 与 validateConsistency()；本轮未修改 coordinator.js；未新增生命周期 UI/显式迁移/新建 IPC（P2-2 未授权未进入）；既有 Coordinator/显式 ref 回归通过 |
| 修订 E（工作流边界） | 在线 TTS generateLegacy/cloneProviderVoice 统一经 Resolver，Managed lease 成功/失败 finally 释放，adapter 仅受控 getApiKey/getStatus 视图，保留请求/音频/字幕时间轴/取消/结果结构；Realtime 未改协议/调用链；XTTS-v2 本地独立、默认 Registry 仍仅 local-xtts；AI 文本 Provider/Base URL/模型/四协议/调用链未改，llm-api-key 不自动用于语音、不自动迁移/删除 |
| 修改文件 | ai-launch-master/electron/ai/resolver.js；ai-launch-master/electron/ai/service.js；ai-launch-master/electron/voice/online-tts-service.js；ai-launch-master/electron/main.js；新增 ai-launch-master/tests/voice-p2-1-resolver-legacy-compat.test.js；归档附加本报告、REPORT-INDEX.json、双 checkpoint |
| 测试 | node --check 5 个改动文件全部 exit 0；P2-1 专项 14/14；定向三文件（cross-provider-boundary/siliconflow-phase2d/aliyun-phase2b）49/49；语音回归 31 文件 459/459；AI 回归 21 文件 432/432；全部使用临时目录/临时 SQLite/内存 Secret Backend/Mock，未接触真实 keytar/真实 DB/真实网络 |
| 历史失败 | tests/ai-voice-cleanup.test.js 第 8 项（约 :237）与 tests/voice-engine-pages.test.js step=14（约 :89）保持原状；历史两文件命令结果 22 通过 / 2 失败；未删除/跳过/弱化/伪装通过 |
| 统计/校验 | git status --porcelain 基线 143 条→代码与专项测试完成后 144 条（+1 新增专项测试；项目侧 checkpoint 原已存在修改，追加不增加条目数），未暂存/提交/推送/执行任何 Git 写操作；数据中心只读校验归档后 exit=1、错误 1745、告警 830（历史迁移基线），未命中 ARC-COLLAB-20261229-0020 或本档案路径 |
| 未验证风险 | 未调用真实 API/TTS/WS；未接触真实 OS 凭据/keytar/真实 DB；未跑全量测试；未验证真实 Electron UI 与 P0-B requestId/pending/stale 联调；Legacy Lock 跨进程/多实例并发未验证；P2-2 至 P2-6/P3/P4 未进入 |
| 下一步 | 立即停止；不自动进入 P2-2 或任何后续阶段；不执行 Git commit/push；等待用户下一次明确授权 |


---

## 2026-12-29 P2-1 Legacy Lock 与 Coordinator 完整操作范围专项只读核查（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-1-LEGACY-LOCK-AUDIT-001）

> 本段追加于末尾，不修改上方已有 checkpoint。

| 项目 | 内容 |
|---|---|
| 状态 | 只读审计完成并归档后立即停止；未修改任何 Rokit 业务代码/测试/配置/凭据/用户数据；未读取/输出真实 API Key 或 OS 凭据；未调用真实供应商/TTS/WebSocket/计费；未执行 Git 写操作；未调用 M4/任何子 Agent；未进入 P2-2 至 P2-6、P3/P4；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-1-LEGACY-LOCK-AUDIT-001；ARC-COLLAB-20261229-0021；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-1-legacy-lock-audit--ARC-COLLAB-20261229-0021.md；REPORT-INDEX.json 51→52 条；关联 0020/0019，未覆盖历史报告 |
| 判定 | **B. 存在实现缺口，但可以最小修复** |
| Q1 | **否**：adoptLegacy 仅在 coordinatorLegacyReader 单次旧槽读取期间持共享 Legacy Lock（service.js:189-216 withLegacyLock finally 立即释放；coordinator.js:736-752,830）；读取后 coordinator.js:854-1001 的写 SecretStore/验证/激活/绑定与 :1078 补偿均不持锁；恢复 :2114 续跑同样只锁单次读取 |
| Q2 | **否**：Coordinator operation_lock 仅锁定新 Managed Credential 的 operation（coordinator.js:321/329/537/652），不覆盖旧槽，也不被 TTS save/clear 或 secrets IPC 查询；不能阻止旧槽修改 |
| Q3 | **否**：TTS 保存/清空与 Resolver/Coordinator 单次读取使用共享锁；但迁移全流程未持锁；llm-api-key 旧槽 secrets:set-api-key/clear-api-key（secrets-ipc.js:14-32）无锁；voice/credentials.js rotateSecret/deleteSecret/deleteAll 自身无锁（当前生产仅 TTS 包装 setApiKey/deleteAll）；Coordinator Managed rotate/revoke/delete 不访问旧槽，只走 operation lock + Lease，不可混淆 |
| Q4 | **是**：存在未覆盖路径：① adoptLegacy/recoverOperation 单次读取后的迁移全过程；② llm-api-key 旧槽 secrets IPC 写入/清除；③ credentials.js 直接导出的 rotate/delete API；④ 状态 metadata 读取仅非明文不涉及 |
| Q5 | **是**：窗口“旧 Key 已读取→Legacy Lock 已释放→新 Credential 尚未写入/验证/激活/绑定”可触发；TTS saveProvider/clearProviderKey 或 secrets IPC 可在窗口修改/清空旧 Key，导致清空失效/旧或已轮换 Key 被迁移激活/与用户最新凭据不一致；触发条件见报告 §2 Q5、§3 |
| Q6 | **否**：现有测试仅覆盖锁工具（T05/T06）、Resolver 持锁（T07）、Coordinator 顺序迁移/崩溃恢复（ai-lease-coordinator:910-1045）；6 个并发场景均无完整竞态测试 |
| 共享实例 | 单主进程内成立：Service 仅创建一个 legacyLockManager（service.js:166-170），同实例用于 Resolver(:220)、withLegacyLock/Coordinator reader(:172-216)、导出 acquireLegacyLock(:927)；main.js:7564-7597 bridge 转发同一 aiCredentialService；TTS 保存/清空(:1503/:1593)经 bridge 用同一锁；localLegacyLockManager 仅回退；当前无实例分裂，但注入契约脆弱（F-4） |
| 报告/实际差异 | ARC-COLLAB-20261229-0020 §C.2/§F 将 Coordinator 旧槽迁移/轮换/吊销/删除表述为由同一共享锁包装；实际仅包装单次读取，Managed rotate/revoke/delete 不访问旧槽 |
| 最小修复建议（未实施） | 1) Service 层将 adoptLegacy 与 recovery 全程按 voice:<pid>/llm-api-key 持共享锁（处理 Lock 非重入，避免 reader 再次同键 acquire 自锁超时）；2) secrets-ipc 的 llm-api-key 写入/清除接入同一共享锁；3) 明确 credentials.js rotate/delete API 必须经持锁包装；4) 补齐 6 个并发测试与锁定实例契约断言 |
| 测试 | 只读运行现有测试：npx vitest run tests/voice-p2-1-resolver-legacy-compat.test.js tests/ai-lease-coordinator.test.js → 2 文件 **39/39 通过**（14+25）；仅临时目录/内存后端，未接触真实数据；未跑全量 |
| 统计/校验 | git status --porcelain 核查前 144 条（与 0020 基线一致）；本次未修改业务代码/测试；仅归档报告、索引、双 checkpoint；未执行任何 Git 写操作；数据中心校验结果以最终汇报为准 |
| 未验证风险 | 多 Electron 实例/跨进程并发不受锁保护；未测真实 keytar 延迟/失败；未调用真实 API/TTS/WS；未跑全量；未新增测试复现真实竞争（按只读要求） |
| 下一步 | **立即停止**；不自动修复 F-1–F-4，不进入 P2-2 至 P2-6/P3/P4，不执行 Git commit/push；等待用户与 ChatGPT 独立审阅报告后再决定是否授权最小修复 |

---

## 2026-12-29 P2-1 Legacy Lock 缺口最小修复与并发验收（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-1-LEGACY-LOCK-FIX-001）
> 本段追加于末尾，不修改上方已有 checkpoint。

| 项目 | 内容 |
|---|---|
| 状态 | 最小范围修复、离线验收、报告归档、索引追加与双 checkpoint 更新完成；**立即停止等待 ChatGPT 审阅**；未进入 P2-2–P2-6/P3/P4；未读取/输出/复制/修改真实 API Key、OS 凭据/keytar、真实用户数据或生产数据库；未调用真实供应商 API/TTS/WebSocket/计费；未执行任何 Git 写操作；未调用 M4/任何子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-1-LEGACY-LOCK-FIX-001；ARC-COLLAB-20261229-0022；`collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-1-legacy-lock-fix--ARC-COLLAB-20261229-0022.md`；`REPORT-INDEX.json` 52→53；关联 0021/0020/0019，未覆盖历史报告 |
| 依据 | ARC-COLLAB-20261229-0021 判定 B（存在 Legacy Lock 缺口，可最小修复）；以当前代码为准 |
| 需求 A/B | `adoptLegacy` 与迁移 `recoverOperation` 从来源归一化/操作快照推导共享锁键 `voice:<pid>`/`llm-api-key`，覆盖旧槽读取、来源/凭据校验、幂等检查、SecretStore 写入、读回验证、激活、Binding、失败补偿与可恢复状态，完成/异常/取消后释放；恢复锁内重读 operation 状态后走 `continueMigration` |
| 需求 C | `service.js` 创建唯一共享 `legacyLockManager` 并注入 Resolver/Coordinator；`coordinatorLegacyReader` 改为原始不加锁 reader 避免非重入自锁；禁止任何 `alreadyLocked` 类外部持锁声明；TTS 对缺少 `acquireLegacyLock` 的部分 bridge 失败关闭 `legacy_lock_unavailable` |
| 需求 D/E | TTS save/clear 与迁移互斥；`voice/credentials.js` 公开写 API（setSecret/setApiKey/rotateSecret/deleteSecret/deleteAll）经共享 `voice:<pid>` 锁，读 API 不加锁，`storeUsesLegacyLock` 供 TTS 避免双锁；`secrets-ipc` 的 set/clear 对 `llm-api-key` 持同一共享锁并失败关闭，不自动迁移到语音、不改 AI 文本 Provider/四种协议/调用链；`main.js` late-bound 注入同一 Service 锁 |
| 需求 F | Legacy Lock、Coordinator operation lock、Registry Lease 严格区分未混用；异常/超时/取消/补偿均 finally 释放且无 Secret 泄漏；锁审计仅非敏感元数据 |
| 需求 G/新增专项 | `ai-launch-master/tests/voice-p2-1-legacy-lock-concurrency.test.js` 16 个 `it`（T11/T12、T15/T16 合并）覆盖 T01–T18：**1 文件 16/16 通过** |
| 修改文件 | `electron/ai/coordinator.js`、`electron/ai/service.js`、`electron/voice/credentials.js`、`electron/voice/online-tts-service.js`、`electron/secrets-ipc.js`、`electron/main.js`、`tests/helpers/ai-credential-fixture.js`、新增专项测试；归档附加报告/索引/双 checkpoint |
| 回归测试 | 语音相关（新增专项 + 原 31 文件）**32 文件 475/475 通过**；AI/Coordinator/secrets 相关 **22 文件 464/464 通过**；`node --check` 全部改动文件 exit 0；全部为临时目录/临时 SQLite/内存后端/Mock |
| 历史基线 | `tests/ai-voice-cleanup.test.js:237` 与 `tests/voice-engine-pages.test.js:89` 保持原状：**22 通过 / 2 失败**；未删除/跳过/弱化/伪装通过 |
| 统计/校验 | `git status --porcelain` 144→**145**（+1 新增专项测试，未暂存/提交/推送，无任何 Git 写操作）；归档前数据中心只读校验 exit=1、错误 1745 / 告警 830（历史迁移基线，未命中本次文件）；归档后复核结果见最终汇报 |
| 未验证风险 | 未调用真实 API/TTS/WS；未接触真实 keytar/DB；未跑全量；未验证真实 Electron UI；Legacy Lock 为单主进程内存锁，不跨进程/多实例 |
| 下一步 | **立即停止**；等待 ChatGPT 审阅；不自动恢复历史任务、不进入后续阶段、不执行 Git commit/push |


---

## 2026-12-30 通用多供应商在线 AI 语音 P2-2 统一凭据生命周期治理与显式迁移/新建接线（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-IMPLEMENTATION-001）
> 本段追加于末尾，不修改上方已有 checkpoint。
| 项目 | 内容 |
|---|---|
| 状态 | P2-2 实施完成，等待独立审阅；完成后立即停止；未进入 P2-3–P2-6/P3/P4；未读取/输出/复制/修改真实 API Key、keytar/OS 凭据、真实用户数据或生产数据库；未调用真实供应商 API/TTS/WebSocket/计费；未执行任何 Git 写操作；未调用 M4/任何子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-IMPLEMENTATION-001；ARC-COLLAB-20261230-0023；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-lifecycle-governance--ARC-COLLAB-20261230-0023.md；REPORT-INDEX.json 53→54；关联 0022/0020/0019，未覆盖历史报告 |
| 修改文件 | electron/ai/service.js；electron/ai/coordinator.js；electron/main.js；electron/voice/online-tts-service.js；index.html；新增 tests/voice-p2-2-lifecycle-governance.test.js；归档附加本报告/索引/双 checkpoint |
| 生命周期 | 复用既有 Coordinator bind/unbind/rotate/revoke/delete/updateScope/updateAuthScheme/impact/adoptLegacy/createWithSecret/recoverOperation 与持久化 operation/幂等/Lease/Policy/Capability Gate，不重建第二套 Registry/Resolver/SecretStore/状态机；不混用 Legacy Lock、Coordinator operation lock、Registry Lease |
| 显式迁移与新建 | 仅显式选择来源并确认后 adoptLegacy；voice-cred:* 仅显式迁移，llm-api-key 不自动读取/复制/迁移；createWithSecret 经安全输入仅主进程持明文；显式校验 issuer/apiProduct/region/workspace/动态 accountType/authScheme/scope；custom 严格 issuer；aliyun-minimax 仍唯一 Legacy Compatibility，不伪造 Pilot/Endpoint/Lease |
| Binding/镜像 | Registry Binding 权威，credentialRef 仅非敏感镜像；镜像失败返回 credential_ref_mirror_failed（recoverable/bindingCommitted/retryAction/mirrorReason）不伪报完成；mismatch 不静默覆盖，支持显式 mirrorConfirm 重试恢复且不重复创建凭据；unbind 只移 Binding 清镜像不删凭据 |
| 删除策略 | 永不自动删除旧 voice-cred:*/llm-api-key；旧槽删除独立明确且本阶段不实现 UI；Managed 删除遵守 Lease 归零与 Coordinator 且需 unbindAllConfirmed；UI 区分解绑/吊销/删除 Managed/删除旧 Legacy，高级生命周期可折叠 |
| 安全边界 | 12 IPC 通道不变、无新增读取已有 API Key IPC；trusted sender；所有返回 stripSensitive（嵌套/数组/Error/循环）不返回 secretValue/newSecret/apiKey/Authorization/Bearer；Renderer 不直连 OS Secret Store、不持久保存、不展示明文/SecretStore ref；锁状态不接受 Renderer 参数；legacyAuditLog 与错误脱敏 |
| 新增专项 | tests/voice-p2-2-lifecycle-governance.test.js 28 用例覆盖 T01–T28，1 文件 28/28 通过（exit 0）；全部临时目录/临时 SQLite/createMemoryBackend/Mock |
| 回归测试 | 核心批 18 文件 363/363 通过；语音/TTS/AI 供应商批 37 文件 557/557 通过；两批合计 55 文件 920/920 通过；node --check 10 文件全部 exit 0 |
| 历史基线 | tests/ai-voice-cleanup.test.js:237 与 tests/voice-engine-pages.test.js:89 保持原状：22 通过 / 2 失败；未删除/跳过/弱化/伪装通过 |
| 统计/校验 | git status --porcelain 146 条（P2-1 后 145 + 新增专项测试 1；未暂存/提交/推送，无任何 Git 写操作）；数据中心只读校验归档前 exit=1、错误 1745 / 告警 830（历史基线，未命中本次文件）；归档后复核结果见最终汇报 |
| 未验证风险 | 未调用真实 API/TTS/WS；未接触真实 keytar/OS 凭据/生产 DB；未跑全量；未验证真实 Electron 实机 UI 与 P0-B 全链路；Legacy Lock 为单主进程锁不跨进程/多实例；未进入 P2-3 并发治理 |
| 下一步 | 立即停止；等待独立审阅；不自动恢复历史任务、不进入后续阶段、不执行 Git commit/push |


## 2026-12-30 通用多供应商在线 AI 语音 P2-2 生命周期 IPC、Operation Identity 与安全输入链路只读独立核查（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-INDEPENDENT-AUDIT-001）
> 本段追加于末尾，不修改上方已有 checkpoint。

| 项目 | 内容 |
|---|---|
| 状态 | P2-2 只读独立审计完成并归档；**完成后立即停止等待 ChatGPT 审阅**；未修改任何 Rokit 业务代码/测试/配置/凭据/用户数据；未读取/输出真实 API Key、OS 凭据或生产数据；未调用真实供应商 API/TTS/WebSocket/计费；未执行任何 Git 写操作；未调用 M4/任何子 Agent；未进入 P2-3 及后续阶段；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-INDEPENDENT-AUDIT-001；ARC-COLLAB-20261230-0024；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-independent-audit--ARC-COLLAB-20261230-0024.md；REPORT-INDEX.json 54→55；关联 0023/0022/0020/0019，未覆盖历史报告 |
| 总体判定 | **C. 存在实际功能缺口；未发现 D 级安全边界违反**（A 0 项、B 7 项、C 4 项、D 0 项） |
| 逐项判定 | `recoverOperation` **C**（无 Renderer/Preload/IPC/Service 暴露，仅 Coordinator 与启动自动恢复）；`rotate` **C**（经 `ai-credential:secret-input` action `rotate` 实际可达，但治理区无入口、UI 不传 opId、waiting 误报成功、会话内无法恢复）；`createWithSecret` **C**、`adoptLegacy` **C**（同 opId 幂等存在，但刷新丢失内存 pending、新 opId 无服务端去重，可重复创建 Credential）；`bind/unbind/revoke/delete/updateScope/updateAuthScheme/impact` 均 **B**（实现存在，缺真实 Electron IPC+Preload+Renderer 集成测试） |
| 12 通道核对 | **A**：实际 12 个通道（`ai-capability:list` + 11 个 `ai-credential:*`），注册于 `electron/ai/service.js:879-931`，`main.js:8298-8305` 以 trusted sender 注册，Preload `electron/preload.js:462-473` 暴露 12 个方法；无 `ai-credential:rotate`/`recover`/读取密钥通道 |
| Operation Identity | **C**：opId 由 Coordinator `inp.opId || registry.newId('op_')` 生成；同 opId 幂等（`alreadyProcessed`/`alreadyMigrated`）；但 `_veVoiceGovPending` 仅内存、`ai-credential:status` 不返回 pending operation、设置页不传 opId，刷新后 create/migration 新 opId 可重复创建 Credential；rotate pending 新 opId 遇 `operation_conflict` 且无 UI 恢复 |
| 安全输入 | **B（stripSensitive 覆盖 A）**：明文首现于 Renderer 密码框/JS 局部量，invoke 前清空 DOM；`secret-input` 严格字段白名单（create 12 字段、rotate 4 字段）；主进程局部处理；`stripSensitive` 覆盖字符串/对象/数组/Error/循环/深度 12；日志未发现明文/认证头；未发现 D；缺真实 Electron 端到端及 rotate 清空顺序测试 |
| 测试复核 | P2-2 专项 `tests/voice-p2-2-lifecycle-governance.test.js` **28/28 通过**（exit 0，约 5.6s）；历史基线两文件 **22 通过 / 2 失败**（`ai-voice-cleanup.test.js:237`、`voice-engine-pages.test.js:89`，未修改/跳过/弱化）；28 用例均为 Service/Coordinator、伪 `ipcMain` 桩（T22）或静态源码测试（T27/T28），**无真实 Electron IPC+Preload+Renderer 端到端** |
| 统计/校验 | `git status --porcelain` **146 条**（未暂存/提交/推送）；归档前数据中心只读校验 exit=1、错误 1745 / 告警 830；归档后复核结果见最终汇报；本次仅新增审计报告、追加索引与双 checkpoint |
| 最小修复建议（未实施） | 1) 暴露窄 recoverOperation IPC/Preload/Renderer 或等价受控动作，并让状态查询返回非敏感 pending operation 元数据；2) create/migration 服务端按 capability/source/binding 复用活跃 pending op，所有 UI 操作传稳定 opId；3) rotate 补治理区入口、传递并持久化 opId、正确处理 `waiting_for_leases` 且可恢复；4) 补真实 Electron 调用链测试与 rotate 白名单/T24 原 opId 复用断言 |
| 未验证风险 | 未启动真实 Electron/未做真实 UI 冒烟；未接触真实 keytar/OS 凭据/生产 DB；未调用真实 API/TTS/WS；未跑全量测试；Legacy Lock 为单主进程锁；JS 字符串无法可靠零化 |
| 下一步 | **立即停止**；等待 ChatGPT 审阅；不自动修复 C 项、不自动恢复历史任务、不进入 P2-3 及后续阶段、不执行 Git commit/push |

## 2026-12-30 通用多供应商在线 AI 语音 P2-2 生命周期恢复修复（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-LIFECYCLE-RECOVERY-FIX-001）
> 本段追加于末尾，不修改上方已有内容。

| 项目 | 内容 |
|---|---|
| 状态 | 定向最小修补与离线集成测试完成并归档；**完成后立即停止**；未进入 P2-3–P2-6/全局 Renderer 并发治理；未重构 Registry/Resolver/Policy/SecretStore/Coordinator；未调用真实供应商 API/TTS/WS；未读取/输出/访问真实 API Key、keytar/OS 凭据或生产数据库；未执行任何 Git 写操作；未调用 M4/任何子 Agent；未修改 AGENTHUB/AgentHubData 业务代码；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-LIFECYCLE-RECOVERY-FIX-001；ARC-COLLAB-20261230-0025；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-lifecycle-recovery-fix--ARC-COLLAB-20261230-0025.md；REPORT-INDEX.json 55→56；关联 0024/0023/0022，未覆盖历史报告 |
| 修改文件 | electron/ai/service.js（非敏感 pending 摘要 + recoverOperation + 第 13 通道 `ai-credential:recover-operation`）；electron/preload.js（aiCredentialRecoverOperation，13 方法）；index.html（设置页/治理区 pending 展示、原 opId 复用、恢复入口、Rotate 区块、waiting 非成功文案、安全退化 guard）；新增 tests/voice-p2-2-lifecycle-recovery.test.js；同步 ai-integration-ipc / ai-update-auth-scheme-ipc / ai-capability-registry / voice-p2-2-lifecycle-governance 计数与清单 |
| 四项 C 修复 | A：list/status 返回固定非敏感 pendingOperations，刷新后原 opId 保持；B：recover 窄通道白名单/opId 正则/归属校验/并发拒绝/已完成 alreadyCompleted/不可恢复 ok:false/递归 stripSensitive/异常脱敏，Coordinator→Service→IPC→Preload→Renderer 全链路；C：createWithSecret/adoptLegacy 以主进程 pending 为准复用原 opId，不重复创建，失败不可恢复不入复用，llm-api-key 仍绝不自动读取/复制/迁移；D：治理区 Rotate 入口复用 action:'rotate' 经 Coordinator，保留激活→Binding→旧 Secret 清理顺序，waiting 返回 ok:true,waiting:true,completed:false 且 UI 不伪报成功、显示等待原因/opId/恢复建议 |
| 测试 | 新增专项 tests/voice-p2-2-lifecycle-recovery.test.js **11/11**（R01–R11，真实 Preload VM→IPC→Service/Coordinator/Registry 临时 SQLite 与 memory backend，覆盖刷新原 opId、create/adopt 不重复、recover 白名单/归属/并发/异常脱敏、rotate waiting 不重写 Secret 且仅删旧版本、UI 静态守卫）；18 文件方向回归 **337/337**；8 文件 UI 接线回归 **138/138**；node --check 3 文件通过 |
| 历史基线 | tests/ai-voice-cleanup.test.js:237 与 tests/voice-engine-pages.test.js:89（step=14）保持原状：2 文件 **22 通过 / 2 失败**（exit 1）；未删除/跳过/弱化/伪装通过 |
| 统计/校验 | git status --porcelain **147 条**（审计后基线 146 + 新增未跟踪测试 1）；未暂存/提交/推送；归档前数据中心只读校验 exit=1、错误 1745 / 告警 830；归档后复核结果见最终汇报 |
| 未验证风险 | 未做真实 Electron 进程 E2E/实机 UI 冒烟；未接触真实 keytar/OS 凭据/生产 DB；未调用真实 API/TTS/WS；未跑全仓库全量测试；Legacy Lock 仍为单主进程锁；JS 字符串无法可靠零化 |
| 下一步 | **立即停止**；不自动恢复历史任务、不进入 P2-3、不执行 Git commit/push |

## 2026-12-30 通用多供应商在线 AI 语音 P2-2 恢复修复独立审计（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-RECOVERY-FIX-INDEPENDENT-AUDIT-001）
> 本段追加于末尾，不修改上方已有内容。

| 项目 | 内容 |
|---|---|
| 状态 | 独立只读审计完成并归档；**完成后立即停止**，不实施修补、不启动 P2-3、不安排下一阶段；未修改项目业务代码/测试/配置；未调用真实 API；未读取真实 API Key/Token/Bearer/OS 凭据/keytar；未执行凭据写入/Git 写操作；未调用 M4/任何子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-RECOVERY-FIX-INDEPENDENT-AUDIT-001；ARC-COLLAB-20261230-0026；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-recovery-fix-independent-audit--ARC-COLLAB-20261230-0026.md；REPORT-INDEX.json 56→57；关联 0025/0024/0023，未覆盖历史报告 |
| 总体评级 | **C（不能关闭，需最小修补）**；A=C、B=C、C=B、D=C、E=C、F=A |
| 原四项 C 复核 | createWithSecret/adoptLegacy/rotate/recoverOperation 均已实质修补；rotate 治理入口与 waiting 语义已实质修复；仍遗留 A-1 多候选 pending 静默取第一条（C）、B-1 adoptLegacy 二次确认仅 Renderer、主进程未强制/未持久化（C）、D-1 recover-operation 归属字段可省略仅凭 opId 跨消费者恢复（C）、D-2 非 migration 摘要仅取首个 binding（B 限制） |
| 新发现问题 | A-1 Pending 多候选歧义无处理且无测试（C）；B-1 二次确认可被直接 IPC 调用绕过，R05 证明无确认字段直接成功（C）；D-1 省略归属字段可恢复任意消费者 pending（C）；D-2 多 binding 摘要上下文不完整（B）；C-1 Rotate 双击/刷新 UI 自动化不足（B）；E-1 无真实 Electron E2E/实机 UI/真实 OS 凭据（已知限制） |
| 测试复核 | Recovery 专项 **11/11**；18 文件方向回归 **337/337**；8 文件 UI 接线回归 **138/138**；node --check 3 文件通过；历史基线 tests/ai-voice-cleanup.test.js:237 与 tests/voice-engine-pages.test.js:89(step=14) 保持 **22 通过 / 2 失败**（exit 1）。全部离线 Mock/Fixture/VM/临时 SQLite，非 Electron E2E |
| 统计/校验 | git status --porcelain 保持 147 条；未执行 Git 写操作；归档后数据中心只读校验结果见最终汇报 |
| 最小修补建议 | 待用户决策：Pending 唯一匹配/歧义状态+用例；adoptLegacy 主进程强制确认或持久化确认状态+拒绝用例；recover 归属必填/强校验+跨消费者用例；多 binding 摘要一致性+用例；Rotate 并发/刷新用例；均不进入 P2-3 |
| 下一步 | **立即停止**；等待用户决定是否授权最小修补 |

## 2026-12-30 通用多供应商在线 AI 语音 P2-2 定向安全与 Pending 匹配修补（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-SECURITY-AND-PENDING-MATCH-FIX-001）
> 本段追加于末尾，不修改上方已有内容。

| 项目 | 内容 |
|---|---|
| 状态 | 定向最小修补与离线验证完成并归档；**完成后立即停止**；未进入 P2-3；未调用真实 API；未读取/输出真实 API Key/Token/OS 凭据/keytar；未执行真实凭据写入；未执行 Git 写操作；未调用 M4/任何子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-SECURITY-AND-PENDING-MATCH-FIX-001；ARC-COLLAB-20261230-0027；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-security-and-pending-match-fix--ARC-COLLAB-20261230-0027.md；REPORT-INDEX.json 57→58；关联 0026/0025/0024/0023，未覆盖历史报告 |
| 修改文件 | electron/ai/coordinator.js（hasPersistedMigrationConfirmation、migrationConfirmed:true 持久化、continueMigration/recoverOperationLocked 无确认返回 confirmation_required、rotate 快照 operationBindings）；electron/ai/service.js（summarizeOperation 多 Binding 摘要与 matchState、listPendingOperations 全上下文歧义、recoverOperation 归属强制与确认校验）；index.html（设置页/治理区歧义阻断、权威 binding 恢复入口、_aiCredHandleRotatePend 等）；tests/voice-p2-2-lifecycle-recovery.test.js（R12–R20 新增，R05/R15 适配强化） |
| 四项修补 | A-1：全上下文分组 >1 候选 ambiguous_pending，UI 禁止自动任选，显式原 opId 恢复；B-1：adoptLegacy 确认持久化 migrationConfirmed:true，主进程无确认证据 confirmation_required（早于读旧凭据/写 Secret），伪造确认字段被 IPC 拒绝；D-1：recoverOperation 强制 credentialId+capabilityId+consumerId，缺失/失配/跨消费者/归属不可用分别拒绝且先于 Coordinator；D-2：摘要暴露完整 ownershipBindings/ownershipState，按每个权威 binding 过滤展示与恢复 |
| 测试 | 专项 tests/voice-p2-2-lifecycle-recovery.test.js **20/20**（R01–R20）；18 文件方向回归 **346/346**；8 文件 UI 接线回归 **138/138**；node --check 4 文件通过；历史基线两文件 **22 通过 / 2 失败（exit 1）**保持：ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89（step=14），与 0026 基线一致，未新增失败 |
| 统计/校验 | git status --porcelain 保持 **147 条**；未暂存/提交/推送；归档前数据中心校验基线 exit=1、错误 1745 / 告警 830；归档后复核结果见最终汇报 |
| 未验证风险 | 未做真实 Electron E2E/实机 UI 冒烟；未接触真实 keytar/OS 凭据/生产 DB；未调用真实 API/TTS/WS；未跑全仓库全量测试；Legacy Lock 仍为单主进程锁；JS 字符串无法可靠零化 |
| 下一步 | **立即停止**；等待用户下一步指示；不自动审计、不进入 P2-3、不执行 Git commit/push |

## 2026-12-30 通用多供应商在线 AI 语音 P2-2 安全与 Pending 匹配修补独立审计（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-SECURITY-AND-PENDING-MATCH-INDEPENDENT-AUDIT-001）
> 本段追加于末尾，不修改上方已有内容。

| 项目 | 内容 |
|---|---|
| 状态 | 独立只读审计完成并归档；**完成后立即停止**；未进入 P2-3；未调用真实 API；未读取/输出真实 API Key/Token/OS 凭据/keytar；未执行真实凭据写入；未执行 Git 写操作；未调用 M4/任何子 Agent；未修改项目业务代码/测试/配置；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-SECURITY-AND-PENDING-MATCH-INDEPENDENT-AUDIT-001；ARC-COLLAB-20261230-0028；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-security-and-pending-match-independent-audit--ARC-COLLAB-20261230-0028.md；REPORT-INDEX.json 58→59；关联 0027/0026/0025/0024/0023，未覆盖历史报告 |
| 审计对象 | ARC-COLLAB-20261230-0027（P2-2 安全与 Pending 匹配定向修补） |
| 评级 | 总体 **C（不能关闭，需要最小修补）**；A Pending 唯一匹配与恢复 **C**；B adoptLegacy 主进程确认 **B**；C recoverOperation 强制归属 **A**；D 多 Binding 摘要 **A**；E 测试真实性与完整性 **B**；F 架构兼容性回归 **A** |
| 原三个 C 结论 | 原 A-1（Pending 多候选静默取第一条）**部分解决未完全关闭**：摘要/UI 已修补，但启动自动恢复不尊重歧义；原 B-1（adoptLegacy 二次确认仅 Renderer）**已解决**；原 D-1（recover 归属可省略）**已解决**；原 D-2 多 Binding 摘要 **已解决** |
| 新发现（C） | 启动自动恢复路径未尊重歧义：service.initialize() → coordinator.recoverAllOperations() 遍历全部可恢复 operation 逐个恢复，不检查 matchState/autoMatchable/ownershipState；隔离临时 SQLite probe 证实两条同上下文 ambiguous_pending createWithSecret pending 被全部自动 completed、两 credential 均 active、Binding 被后完成者覆盖；无 Binding 的 delete/revoke 启动路径同样可推进。coordinate 仅对无确认证据的 adoptLegacy 返回 confirmation_required |
| 新发现（B） | 启动歧义场景、真实 adoptLegacy 创建路径写入 migrationConfirmed:true 后全新 Service initialize()、R15 未调用 initialize()、无 Binding 启动路径缺少测试；ai-credential:list 无过滤返回全局 pending 摘要（仅非敏感字段，观察）；migrationConfirmationPersisted 兼容旧快照 confirmedProducts（观察）；无真实 Electron E2E |
| 测试/校验 | 专项 voice-p2-2-lifecycle-recovery.test.js **20/20**；18 文件方向回归 **346/346**；8 文件 UI 接线回归 **138/138**；node --check 4 文件通过；历史基线两文件 **22 通过 / 2 失败（exit 1）**保持：ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89（step=14），无新增失败。全部为离线 Mock/Fixture/VM/临时 SQLite，不是真实 Electron E2E |
| 最小修补建议 | 让 recoverAllOperations/initialize 在恢复前按全上下文分组尊重 ambiguous_pending/unmatchable，多候选时跳过全部候选、不自动执行任何一条且不改变 operation 状态；显式 recover-operation 按原 opId 恢复保持可用；补启动歧义与真实 adoptLegacy 创建→新实例启动测试 |
| 下一步 | **立即停止**；是否授权最小修补由用户决定；不自动修复、不进入 P2-3、不执行 Git commit/push |

## 2026-12-30 通用多供应商在线 AI 语音 P2-2 启动恢复歧义修补（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-STARTUP-RECOVERY-AMBIGUITY-FIX-001）
> 本段追加于末尾，不修改上方已有内容。

| 项目 | 内容 |
|---|---|
| 状态 | 定向最小修补、离线验证与归档完成；**完成后立即停止**；不自动启动独立审计、不修复后续问题、不进入 P2-3；未调用真实 API；未读取/输出真实 API Key/Token/Bearer/OS 凭据/keytar；未执行真实凭据迁移/轮换/吊销/删除/写入；未执行 Git 写操作；未调用 M4/任何子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-STARTUP-RECOVERY-AMBIGUITY-FIX-001；ARC-COLLAB-20261230-0029；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-startup-recovery-ambiguity-fix--ARC-COLLAB-20261230-0029.md；REPORT-INDEX.json 59→60；关联 0028/0027/0026/0025/0024/0023，未覆盖历史报告 |
| 修补依据 | 0028 C-1：启动自动恢复不尊重 ambiguous_pending/unmatchable（多条同上下文候选被全部自动执行，无 Binding delete/revoke 可推进）；E-1/B-1 测试缺口 |
| 修改文件 | 新增 electron/ai/pending-match.js（RECOVERABLE_PHASES、resolveOwnershipContext、markAmbiguity、pendingContextKeys、operationTypeFor、migrationConfirmationPersisted）；electron/ai/coordinator.js（recoverAllOperations 启动门禁）；electron/ai/service.js（summarizeOperation/listPendingOperations 改用共享模块，recoverOperation 手动路径与归属/确认校验保持）；tests/voice-p2-2-lifecycle-recovery.test.js（新增 R21–R25）；tests/ai-lease-coordinator.test.js（仅将 bad fixture 改为真正无关上下文，未弱化断言） |
| 修补要点 | 启动自动恢复前在主进程按权威归属+确认证据+全上下文分组判定：ambiguous_pending 全部候选跳过、unmatchable/无 Binding 跳过、adoptLegacy 无持久化确认跳 confirmation_required、非法 phase 跳过，返回 skipped:true 且无任何副作用；仅权威上下文+唯一匹配+（adoptLegacy）已确认时自动恢复；不按首/末/排序绕过歧义；覆盖 createWithSecret/adoptLegacy/rotate/delete/revoke 与无 Binding；手动 recoverOperation 仍可按原 opId+完整归属恢复指定候选，与自动恢复保持清晰权限边界；既有安全边界（Managed/Legacy 分离、llm-api-key 不自动读取、旧 voice-cred:* 不自动迁移/删除、Binding 权威、credentialRef fail-closed、Legacy Lock 单主进程）保持 |
| 测试 | 专项 voice-p2-2-lifecycle-recovery.test.js **25/25**（R01–R25，新增 R21–R25 覆盖 createWithSecret/adoptLegacy/rotate/delete/revoke/无 Binding/真实 adoptLegacy 跨 Service 实例）；18 文件方向回归 **351/351**（0028 基线 346 + 新增 5，无回归）；8 文件 UI 接线回归 **138/138**；node --check 6 文件全部 exit 0；历史基线两文件 **22 通过 / 2 失败（exit 1）**保持：ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89（step=14），未修改/跳过/弱化，无新增失败。全部为离线真实模块/临时 SQLite/memory SecretStore/Preload VM/IPC 与静态源码守卫，不是真实 Electron E2E |
| 统计/校验 | git status --porcelain **147 条**（与 0028 基线一致；pending-match.js 位于既有未跟踪目录 ai-launch-master/electron/ai/ 内）；未执行 Git commit/push；只读归档校验结果见最终汇报 |
| 剩余限制 | 未做真实 Electron E2E/实机 UI 冒烟；未接触真实 keytar/OS 凭据/生产 DB；未调用真实 API/TTS/WS；未跑全仓库全量测试；Legacy Lock 单主进程边界；ai-credential:list 全局 pending 摘要（仅非敏感字段）与旧快照 confirmedProducts 兼容观察保留；历史失败两处仍存在 |
| 下一步 | **立即停止**；不自动启动独立审计、不修复后续问题、不启动 P2-3、不执行 Git 写操作；等待用户下一步指示 |

## 2026-12-30 通用多供应商在线 AI 语音 P2-2 启动恢复歧义修补独立审计（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-STARTUP-RECOVERY-AMBIGUITY-INDEPENDENT-AUDIT-001）
> 本段追加于末尾，不修改上方已有内容。

| 项目 | 内容 |
|---|---|
| 状态 | 独立只读审计完成并归档；**完成后立即停止**；未修改项目代码/测试/配置；未实施修复；未进入 P2-3；未调用真实 API；未读取/输出真实 API Key/Token/Bearer/OS 凭据/keytar；未执行真实凭据写入；未执行 Git 写操作；未调用 M4/任何子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-STARTUP-RECOVERY-AMBIGUITY-INDEPENDENT-AUDIT-001；ARC-COLLAB-20261230-0030；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-startup-recovery-ambiguity-independent-audit--ARC-COLLAB-20261230-0030.md；REPORT-INDEX.json 60→61；关联 0029/0028/0027/0026/0025/0024/0023，未覆盖历史报告 |
| 审计对象 | ARC-COLLAB-20261230-0029（启动恢复歧义修补：pending-match.js、coordinator.js、service.js、R21–R25） |
| 总体评级 | 总体 **C（不能关闭，需要最小修补）**；A 启动门禁/覆盖 **C**；B 歧义分组 **B**；C 手动恢复边界 **A/B**；D adoptLegacy 确认持久化 **C**；E 五类操作与无 Binding **A**；F R21–R25 测试真实性 **B**；G 回归与兼容 **A**；H 未覆盖场景/限制 **B**；**P2-2 不能关闭** |
| 核心发现 | N-1（C，阻断）：pending-match.js:20-25 将非 new-secret migration 归为 adoptLegacy，但 :69-73 仅对 llm-api-key/voice-legacy 检查确认，缺失/未知 sourceKind 被设 confirmationPersisted=true；隔离 probe 证实缺失/未知 sourceKind 无确认 migration 在 initialize() 被自动完成、credential active、Binding 写入（对照 voice-legacy 正确 confirmation_required 跳过）；coordinator.js:1058/2321 同样只认两个 legacy 字符串。建议以 sourceKind==='new-secret' 为唯一免确认来源，其余一律校验 migrationConfirmationPersisted，并同步 coordinator；补缺失/未知 sourceKind 启动测试 |
| 其他观察 | N-2（B/设计观察）：pendingContextKeys 含 operationType/sourceKind，同目标上下文的 createWithSecret 与已确认 adoptLegacy 不互相构成歧义；probe 证实两条均自动完成、两 credential active、Binding 后写覆盖（符合 0027 上下文定义，是否纳入需用户决定）；N-3（B/观察）：coordinator.js:1436-1443 revoke 与 1675-1682 deleteCredential 内部直接 recoverOperation 绕过 service 归属/歧义门禁（显式凭证路径，非启动）；N-4（B/观察）：确认判定在 pending-match.js:33-38 与 coordinator.js:857-862 重复且来源判断不一致 |
| 已确认成立项 | service.initialize→coordinator.recoverAllOperations 为唯一生产启动入口；合法快照下 ambiguous_pending/unmatchable/confirmation_required 均 fail-closed 且无副作用；R21–R25 真实（Service/Coordinator/Registry+临时 SQLite+memory SecretStore+Preload VM/IPC），25/25 通过；手动 recoverOperation 完整归属强制与显式选择成立；真实 adoptLegacy 确认持久化与跨 Service 自动完成成立（R25） |
| 回归结果 | 专项 voice-p2-2-lifecycle-recovery.test.js **25/25**；18 文件方向 **351/351**；8 文件 UI **138/138**；node --check 6 文件全部 exit 0；历史基线两文件 **22 通过 / 2 失败（exit 1）**保持：ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89（step=14），未修改/跳过/弱化，无新增失败 |
| 统计/校验 | git status --porcelain **147 条**（与基线一致）；projects/ROKIT 不存在；只读归档校验 exit 1 / 错误 1745 / 告警 830（历史基线一致、无新增）；未执行 Git commit/push |
| 剩余限制 | 未做真实 Electron E2E/实机 UI；未接触真实 keytar/OS 凭据/生产 DB；未调用真实 API/TTS/WS；未跑全仓库全量测试；未做多进程并发压力测试；Legacy Lock 单主进程边界；ai-credential:list 全局 pending 摘要与旧快照 confirmedProducts 兼容观察保留；历史失败两处仍存在 |
| 下一步 | **立即停止**；是否授权 N-1 最小修补、是否纳入 N-2/N-3 由用户决定；不自动修复、不进入 P2-3、不执行 Git 写操作 |
## 2026-12-30 通用多供应商在线 AI 语音 P2-2 最终安全与恢复修补（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-FINAL-SECURITY-AND-RECOVERY-REPAIR-001）
> 本段追加于末尾，不修改上方已有内容。

| 项目 | 内容 |
|---|---|
| 状态 | 修复完成，等待独立审计；**完成后立即停止**；不自动执行独立审计、不关闭 P2-2、不进入 P3/P4；未调用真实 API；未读取/输出真实 API Key/Token/OS 凭据/keytar；未接触生产数据库；未执行 Git 写操作；未调用 M4/任何子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-FINAL-SECURITY-AND-RECOVERY-REPAIR-001；ARC-COLLAB-20261230-0031；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-final-security-and-recovery-repair--ARC-COLLAB-20261230-0031.md；REPORT-INDEX.json 61→62；关联 0030/0029/0028/0027/0025/0023/0019，未覆盖历史报告 |
| 修补依据 | 0030 独立审计 N-1（sourceKind 确认绕过，C/阻断）、N-2（跨操作类型同目标歧义，B/观察）、N-3（revoke/delete 内部恢复绕过门禁，B/观察）、N-4（确认判定重复实现，B/观察） |
| 修改文件 | electron/ai/pending-match.js（MIGRATION_SOURCE_KINDS 严格白名单、isValidSourceKind、唯一 migrationConfirmationPersisted、resolveOwnershipContext、analyzeOperationSecurity、classifyOperation、仅真实资源键的 pendingContextKeys、markAmbiguity、classifyPendingOperations）；electron/ai/coordinator.js（authorizeOperationSecurity/lockAuthorizesNonMigration、continueMigration 前置 gate、recoverPendingForCredential、revoke/delete 入口 opId 归属与 kind 校验、recoverOperation 统一 gate + 全局歧义、recoverOperationLocked 锁内复核、recoverAllOperations 共享分类）；electron/ai/service.js（summarizeOperation 共享分类与 sourceKindValid/invalid_source_kind、recoverOperation 传 explicitSelection/source）；新增 tests/voice-p2-2-final-security-and-recovery-repair.test.js |
| N-1 修复 | sourceKind 白名单仅 new-secret/llm-api-key/voice-legacy；缺失/null/空/未知/大小写/空格/非字符串一律 sourceKindValid=false、operationType=null、confirmationPersisted=false、invalid_source_kind fail-closed；仅合法 new-secret 免确认；合法 legacy 必须通过严格 confirmedProducts（非空纯字符串无首尾空格去重且含目标 apiProduct，若存在 migrationConfirmed 必须严格 true）；未知来源不能激活、不能写 Binding、不能改有效 Credential/Secret；正常 createWithSecret/rotate/delete/revoke/已确认 adoptLegacy 保持可用 |
| N-2 修复 | 资源冲突键仅为 credential|id 与 binding|providerId|capabilityId|consumerId，不使用 operationType/sourceKind；共享任一真实键即全部 ambiguous_pending/autoMatchable=false，不自动选第一条；歧义保持 Pending 无任何副作用；仅 unique/authoritative/确认满足者允许恢复；不同目标唯一操作与无关操作不阻塞 |
| N-3 修复 | revoke/delete 内部恢复改走 recoverPendingForCredential：按 credentialId+kind 唯一候选，0 条 none，>1 条 ambiguous_pending；唯一候选调用 recoverOperation(explicitSelection:false, expectedCredentialId, expectedKind)，执行统一 gate 与 checkGlobalAmbiguity；入口先校验调用方 opId 的 credentialId/kind，防跨凭据/跨类型；不静默推进，合法唯一 revoke/delete 仍可完成，无 pending 返回明确 alreadyRevoked/credential_deleting |
| N-4 修复 | 仅 pending-match.js 保留唯一 sourceKind/确认/归属/安全 gate 实现；coordinator.js 已删除本地 hasPersistedMigrationConfirmation 与分散 legacy 来源判定；service summary、手动恢复、Coordinator 直接/内部/启动恢复及 revoke/delete 内部恢复共用同一分类与 gate 结果 |
| 测试结果 | 新增专项 voice-p2-2-final-security-and-recovery-repair.test.js **12/12**（N1-01~05、N2-01~03、N3-01~02、N4-01~02）；既有专项 voice-p2-2-lifecycle-recovery.test.js **25/25**、governance **28/28**；18 文件方向回归 **351/351**；8 文件 UI 接线回归 **138/138**；node --check 修改 3 源码 + 新增 1 测试全部 exit 0；历史基线两文件 **22 通过 / 2 失败（exit 1）** 保持：ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89（step=14），未修改/删除原断言，无新增失败。全部使用临时 SQLite、Memory SecretStore/legacy reader、Preload VM 与离线 Mock/Fixture，不调用真实 API/不读取真实 OS 凭据 |
| 统计/校验 | 仅修改 3 源码文件 + 新增 1 测试文件；未执行任何 Git commit/push/reset/checkout/clean/stash；只读归档校验结果与 Git 状态见报告 §8.1 回填 |
| 剩余限制 | 未做真实 Electron E2E/实机 UI；未接触真实 keytar/OS 凭据/生产 DB；未跑全仓库全量测试；Legacy Lock 单主进程边界；ai-credential:list 全局 pending 摘要与旧快照 confirmedProducts 兼容观察保留；历史两处失败仍存在 |
| 下一步 | **立即停止**；等待用户与 ChatGPT 审阅、等待独立审计；不自行执行独立审计、不关闭 P2-2、不进入 P3/P4、不执行 Git 写操作或 LAN 改造任务 |


## 2026-12-30 通用多供应商在线 AI 语音 P2-2 最终修复独立审计（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-FINAL-INDEPENDENT-AUDIT-001）
> 本段追加于末尾，不修改上方已有内容。

| 项目 | 内容 |
|---|---|
| 状态 | 独立只读审计完成并归档；**完成后立即停止**；未修改项目代码/测试/配置；未实施修复；未进入 P3/P4；未调用真实 API；未读取/输出真实 API Key/Token/Bearer/OS 凭据/keytar；未执行真实凭据写入；未执行 Git 写操作；未调用 M4/任何子 Agent；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-FINAL-INDEPENDENT-AUDIT-001；ARC-COLLAB-20261230-0032；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-2-final-independent-audit--ARC-COLLAB-20261230-0032.md；REPORT-INDEX.json 62→63；关联 0031/0030/0029/0027/0025/0019，未覆盖历史报告 |
| 审计对象 | ARC-COLLAB-20261230-0031（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-2-FINAL-SECURITY-AND-RECOVERY-REPAIR-001：pending-match.js/coordinator.js/service.js 与 N 专项测试） |
| 总体评级 | **A**；N-1 **通过**、N-2 **通过**、N-3 **通过**、N-4 **通过（附非阻断展示漂移 O-2）** |
| 四项问题结论 | 四项全部解决；未发现阻断/高危新增问题；不存在未覆盖恢复入口（启动自动恢复、Service 手动恢复、Coordinator 直接恢复、revoke/delete 内部恢复、continueMigration、Legacy Lock 锁内复核均已枚举并统一门禁）；建议可正式关闭 P2-2（最终由 ChatGPT 与用户确认）；具备进入下一阶段条件（P3/P4/LAN 需另行授权） |
| 非阻断观察 | O-1 coordinator.js:871-881 lockAuthorizesNonMigration 为内部恢复专用兼容兜底（启动跳过，凭据 lock 与 opId/kind/status 精确匹配才放行）；O-2 service.js:415-434 对 ownership-unavailable 的 revoke/delete 摘要显示 needs_confirmation/confirmation_required，与共享 operation_ownership_unavailable 不一致（执行入口仍 fail-closed，UI 以 matchState/ownershipState 守卫）；O-3 cred.status==='revoking' 重复调用 revoke() 返回 operation_conflict/既有结果不推进（既有行为） |
| 独立探针 | 项目外临时目录 2 个只读探针（p2p2-audit-probe.js、p2p2-audit-probe2.js）：0030 N-1 原始攻击场景失效（invalid_source_kind、零副作用、原 Credential/Binding/Secret 不变）；同目标 createWithSecret+adoptLegacy 与 rotate+delete 均 ambiguous_pending 且启动零副作用，显式选择后仅选中项完成；跨凭证 opId → operation_ownership_mismatch，错误 kind → operation_kind_mismatch；无 Binding revoke → operation_ownership_unavailable；唯一合法 delete/revoke 可完成且不受无关未确认 adoptLegacy 阻塞；P4 六类操作 Service/Coordinator 分类矩阵一致；同凭证第二条 pending op 被 UNIQUE 索引拒绝 |
| 测试结果 | 新增 N 专项 **12/12**、P2-2 专项 **25/25**、治理 **28/28**（3 文件 65/65）；跨模块 5 文件 **81/81**（ai-credential-ref-fail-closed、voice-p2-1-legacy-lock-concurrency、voice-p2-1-resolver-legacy-compat、ai-lease-coordinator、voice-phase2a-credentials）；UI 8 文件 **138/138**；node --check 4 文件全部 exit 0；历史基线两文件 **22 通过 / 2 失败（exit 1）**保持：ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89（step=14），未修改/跳过/弱化，无新增失败 |
| 统计/校验 | git status --porcelain 保持 **149 条**（只读审计，未增加）；projects/ROKIT 不存在；只读归档校验结果见最终汇报；未执行 Git commit/push |
| 剩余限制 | 未做真实 Electron E2E/实机 UI；未接触真实 keytar/OS 凭据/生产 DB；未调用真实 API/TTS/WS；未跑全仓库全量测试；Legacy Lock 单主进程边界；O-1/O-2/O-3 保留观察；历史失败两处仍存在 |
| 下一步 | **立即停止**；不修复 O-1/O-2/O-3、不进入 P3/P4、不执行 Git 写操作；等待 ChatGPT 与用户审阅 |

## 2026-12-30 通用多供应商在线 AI 语音 P2-3 实施与 P2-2 关闭记录（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-IMPLEMENTATION-001）> 本段追加于末尾，不修改上方已有内容。

| 项目 | 内容 |
|---|---|
| 状态 | 实施与指定验证完成并归档；**完成后立即停止**；未进入 P2-4/P3/P4；未调用真实 API；未读取/输出/修改真实 API Key/OS 凭据；未执行 Git 写操作；未调用 M4/子 Agent；未修改历史报告；未创建 projects/ROKIT/ |
| 任务/归档 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-IMPLEMENTATION-001；ARC-COLLAB-20261230-0033；collaboration/reports/full/REPORT-rokit-universal-online-voice-p2-3-implementation--ARC-COLLAB-20261230-0033.md；REPORT-INDEX.json 63→64（archive_id 唯一）；关联 0032/0031/0029/0027/0025/0023 |
| 工作包 A · P2-2 关闭 | 依据 ARC-COLLAB-20261230-0032 独立审计评级 A（N-1~N-4 通过、无阻断/高危新增、无未覆盖恢复入口、O-1/O-2/O-3 非阻断保留）；正式记录 P2-2 关闭；不新增重复归档条目、不创建 projects/ROKIT/ |
| 修改文件 | ai-launch-master/index.html（唯一生产修改）；新增 ai-launch-master/tests/voice-p2-3-renderer-state-concurrency.test.js（23 tests）；preload.js 与主进程未改 |
| 关键实现 | _aiCredRefreshSeq 单调序号守卫（caps/creds/逐能力状态/渲染/错误）；_veVoiceGovRefreshSeq 按 provider 序号守卫（含 caps 等待后复核）；_rokitRedactSecretText 接入消息/toast/保存失败/异常/复用凭据提示；Generic/Qwen/MiniMax 保存前清空输入并释放 keyVal；Managed 新建/轮换读取后立即清空且所有分支不回填；复用凭据/治理刷新后同步刷新 aiCredRefresh；_finishOnlineBatch pending 重检先置 onlineDetectedAt=0 再启动新一轮；_voicePreflightForGeneration onlineDetectReq 快照守卫 |
| 测试结果 | 专项 voice-p2-3-renderer-state-concurrency.test.js **23/23**（M18 乱序/并发/检测批次/预检竞争、M20 无明文、M21 脱敏）；指定回归 18 文件 **355/355**（含 P0-A、P0-B、P1、P2-1、P2-2 lifecycle recovery 25 + governance 28、凭据集成、fail-closed、lease、xtts、UI 接线）；node --check 修改/新增文件退出码 0 |
| 历史失败对比 | ai-voice-cleanup.test.js:237 与 voice-engine-pages.test.js:89（step=14）保持 **22 通过 / 2 既有失败（exit 1）**，未修复/跳过/弱化，无新增失败 |
| 自查 | 7 项通过：无凭据明文泄露路径、旧请求不覆盖新请求、pending 错误与展示一致、主进程/Renderer 一致、IPC/Preload 兼容、P0/P1/P2 边界保留、无新增历史回归失败 |
| 归档校验 | 只读 check-datacenter：基线 exit 1 / 错误 1745 / 告警 830；归档后结果与本报告 §8.1 一致（无新增错误/告警）；git status --porcelain 149→150（+1 新增测试文件） |
| 剩余风险 | 未做真实 Electron E2E/实机 UI；未接触真实 keytar/OS 凭据/在线 API；未跑全仓库全量测试；历史两处既有失败仍存在；P2-2 O-1/O-2/O-3 保留观察 |
| 下一步 | **立即停止**；等待 ChatGPT 与用户审阅并安排 P2-3 独立审计；不自行宣布 P2-3 正式关闭、不进入 P2-4/P3/P4、不执行 Git 写操作 |

---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-AUDIT-001（独立只读审计 · 2026-12-30）

| 项目 | 记录 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-AUDIT-001（独立只读审计 ARC-COLLAB-20261230-0033） |
| 归档 | 报告 ARC-COLLAB-20261230-0034：`collaboration/reports/full/REPORT-rokit-online-voice-p2-3-independent-audit--ARC-COLLAB-20261230-0034.md`；REPORT-INDEX.json 64→65（唯一追加 0034） |
| 总体评级 | **C（需修复后复审）**：未发现阻断级（无密钥落盘/回传），但发现 2 高危 + 4 中危缺口；0033「无阻断/高危」结论不成立 |
| A 刷新序号 | **A 通过**：`_aiCredRefreshSeq` / `_veVoiceGovRefreshSeq` 经探针确认旧响应不覆盖新状态、跨 provider 独立 |
| B 明文生命周期/分支 | **C 需修复**：Generic/Qwen/MiniMax 同步抛错时按钮永久 disabled 且无 toast（12685-12717/13870-13878/14012-14020）；payload 异步等待及失败分支保留明文引用（12685/13833/13975、13406-13420、13577-13578） |
| C 脱敏覆盖 | **C 需修复**：预检 reason（17700-17702/17743-17763）与 clear-key/refresh/clone/delete catch（12767/13919/14061/12787/12854/12875）未脱敏；`_rokitRedactSecretText` 对 JSON 引号键、大小写、短 token、空格键名等绕过并误删 desk-/mysecret= |
| D 检测 pending 重检 | **C 需修复**：旧批次 Promise 在新批次 pending 时提前 resolve、`initialDetecting` 提前 false、并发 detectAllOnline 立即返回 null（11138-11191）；最终状态正确 |
| E 预检快照 | **C 需修复**：旧成功响应仍 ok:true/available:true 放行（17707-17722）；连续并发预检共享同一快照互相覆盖（17691-17742）；预检错误 reason 明文进 toast/modal |
| 独立探针 | 项目外临时目录 `Temp/opencode/p23-indep-probe.js` + `p23-probe-result.json`，纯 Mock/deferred，未接触真实密钥/API |
| 测试独立重跑 | 专项 23/23；指定回归 17 文件 332/332；合计 18 文件 355/355；历史基线 22 通过/2 既有失败（ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89） |
| 历史兼容 | P0-A/P0-B/P1/P2-1/P2-2/XTTS-v2/OpenAI GPT 文本 Provider/KIND_ONLINE 未见回归失败；未跑全仓库全量测试 |
| 归档校验 | 只读 check-datacenter：exit 1 / 错误 1745 / 告警 830 不变；Markdown 184→185；JSON 868 不变；本报告未入错误/告警；git status 150 不变 |
| 是否建议关闭 P2-3 | **否**：建议修复 P2-3-IA-01~06 并补齐专项测试后复审；不进入 P2-4/P3/P4 |
| 下一步 | **立即停止**；未修改生产代码/测试/0033 报告；未修复发现项；未执行 Git 写操作；等待 ChatGPT 与用户审阅 |


---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-FINAL-REPAIR-001（P2-3 IA-01~07 最终修复 · 2026-12-30）

| 项目 | 记录 |
| --- | --- |
| 任务/状态 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-FINAL-REPAIR-001；修复实施与本地测试验收完成，**完成后立即停止**；仅为修复实施，不代表 P2-3 正式关闭；等待 ChatGPT 审阅决定是否独立复审 |
| 归档 | ARC-COLLAB-20261230-0035；collaboration/reports/full/REPORT-rokit-online-voice-p2-3-final-repair--ARC-COLLAB-20261230-0035.md；REPORT-INDEX.json 65→66（唯一追加，archive_id 唯一）；关联 0034/0033/0032/0031/0029/0027/0025 |
| 修改文件 | ai-launch-master/index.html（唯一生产修改）；7 个测试文件本轮编辑：voice-p2-3-renderer-state-concurrency、voice-p0-final-repair、voice-online-entry-enablement、voice-workflow-ux-detection、voice-expansion-ui-wiring、ai-model-voice-credential-integration、voice-engine-local-availability |
| IA-01 预检 | 逐请求序号+快照；旧响应返回 ok:false/superseded:true/code=preflight-superseded/availability=null 且不写共享状态；失败/reject reason 脱敏 |
| IA-02 同步抛错 | Generic/Qwen/MiniMax 凭据调用与旧路径保存 IPC 增加同步 try/catch；同步异常/异步拒绝/校验失败/成功均恢复按钮、清空输入、脱敏提示 |
| IA-03 明文生命周期 | 凭据路径不设 payload.apiKey；旧路径仅调用瞬间持有并在调用后 delete；短期凭据对象 newSecret 同步异常与调用后立即 delete；Managed Create/Rotate 同样释放 |
| IA-04 展示层脱敏 | _veVoiceGovSafeText/_veVoiceGovToast/_veVoiceGovReason 统一脱敏；预检 reason、clear-key/刷新音色/克隆/移除 catch、pending message 均脱敏 |
| IA-05 脱敏规则 | 覆盖 JSON 引号键/大小写/短 token/空格键名/短 sk-/小写 akia/嵌套或字符串化 JSON/多 Key；不误删 desk-organization-update、mysecret=、普通文本 |
| IA-06 批次链 | 检测中重复调用返回同一链 Promise；pending 重检先启下一批并保持旧 Promise 未决；整链完成清理 pending/设置 onlineDetectedAt；initialDetecting 等待整链，重复调用返回同一 Promise |
| IA-07 测试补齐 | 修订旧 M18 缺陷固化断言；新增真实生产函数+deferred 专项用例；Managed 沙箱改用真实 _veVoiceGovReason；回归沙箱注入真实 _rokitRedactSecretText；保留原断言并新增释放/未提前完成断言 |
| 专项测试 | voice-p2-3-renderer-state-concurrency.test.js：38/38 passed，exit 0 |
| 回归测试 | 原 17 文件 17/17 files、332/332 tests passed，exit 0；专项+17 文件 18 files、370/370 tests passed，exit 0；补充相关回归 7 文件 7/7 files、206/206 tests passed，exit 0 |
| 历史失败对比 | ai-voice-cleanup.test.js:237:21、voice-engine-pages.test.js:89:38 保持 2 files / 2 failed / 22 passed，exit 1；与既有基线一致，非新增；未修改/跳过/弱化；历史基线两文件未出现在 git diff --name-only |
| 语法检查 | index.html 两个内联 script 抽取后 node --check 均 exit 0；7 个本轮测试文件 node --check 均 exit 0；修复 _rokitRedactSecretText 后多余右括号语法错误 |
| 安全/兼容 | 未修改主进程/preload/Credential Registry/Resolver；明文不入 state/localStorage/sessionStorage/toast/pending/最终 payload；P0-A/P0-B/P1/P2-1/P2-2/XTTS/OpenAI GPT/KIND_ONLINE 回归通过；未执行真实 API/凭据/Git 写操作；未调用 M4/子 Agent；未创建 projects/ROKIT/ |
| 归档校验 | 只读 check-datacenter 归档后结果见报告 §8.1；git status --porcelain 保持 150 条；未执行 Git commit/push/reset/checkout/clean/stash |
| 下一步 | **立即停止**；不进入 P2-4/P3/P4；不自行宣布 P2-3 正式关闭；等待 ChatGPT 与用户审阅决定是否独立复审 |
---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-002（P2-3 独立复审 · 2026-12-30）

| 项目 | 记录 |
| --- | --- |
| 任务/状态 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-002；独立只读复审完成，**完成后立即停止**；不修复问题、不代表 P2-3 自动关闭；等待 ChatGPT 审阅 |
| 归档 | ARC-COLLAB-20261230-0036；collaboration/reports/full/REPORT-rokit-online-voice-p2-3-independent-review--ARC-COLLAB-20261230-0036.md；REPORT-INDEX.json 66→67（唯一追加，archive_id 唯一） |
| 总体评级 | **C（需修复后复审）**：无 A 阻断、无 B 高危；新增 3 项中危（N-1/N-2/N-3）+ 2 项低危（N-4/N-5） |
| IA-01~03 | IA-01 原缺陷、IA-02、IA-03 **已验证通过**；IA-01 同域部分失败失效缺口见 N-3 |
| IA-04 脱敏 | **部分通过**：原列点已修复；新增 N-1 单引擎检测失败 reason 未脱敏、N-2 _aiCredShowImpact 错误文本未脱敏 |
| IA-05~07 | IA-05 脱敏规则、IA-06 批次链、IA-07 原测试问题 **已验证通过**；IA-06 并发本地检测边界低危 N-4；新增路径尚无专项用例属残余观察 |
| 新增问题 | C：N-1 单引擎检测失败文案明文（index 11030-11035/10722-10731）；N-2 _aiCredShowImpact 未脱敏（4987-4991/5010）；N-3 凭据创建并镜像后配置保存失败未标记检测陈旧/不递增 onlineDetectReq/不刷新治理（12773-12829、13978-14032、14147-14200；service.js 1154-1160、main.js 334-349、online-tts-service.js 571-596）；D：N-4 已有本地检测时 initialDetecting 提前 false（10928、11231-11235）；N-5 Managed 同步抛错 pending 残留（13484-13497、13573-13578、13671-13680、13720-13725） |
| 测试重跑 | 专项 1 file/38 passed exit 0；18 文件 18 passed/370 passed exit 0；补充 7 文件 7 passed/206 passed exit 0；历史基线 2 failed/22 passed exit 1（ai-voice-cleanup.test.js:237:21、voice-engine-pages.test.js:89:38，与基线一致） |
| 安全/边界 | 未修改项目文件/测试/配置/Credential Registry/Resolver/Lease Coordinator/历史报告/既有索引条目；未执行 Git 写操作；未调用真实 API/TTS/OS 凭据/Keytar；未调用 M4/子 Agent；未启动 P2-4/P3/P4 |
| 是否建议关闭 P2-3 | **否，暂不建议关闭**：至少 N-1/N-2/N-3 修复并复审后再关闭；N-4/N-5 建议同批修复但非阻断 |
| 下一步 | **立即停止**；等待 ChatGPT 与用户审阅；不自行修复、不自行宣布关闭、不进入下一阶段 |

---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-REMAINING-ISSUES-FIX-001（P2-3 N-1~N-5 剩余问题修复 · 2026-12-30）
| 项目 | 记录 |
| --- | --- |
| 任务/状态 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-REMAINING-ISSUES-FIX-001；N-1~N-5 修复实施、测试与归档完成，**完成后立即停止**；不代表 P2-3 正式关闭；等待 ChatGPT/用户审阅决定是否独立复审 |
| 归档 | ARC-COLLAB-20261230-0037；collaboration/reports/full/REPORT-rokit-online-voice-p2-3-remaining-issues-fix--ARC-COLLAB-20261230-0037.md；REPORT-INDEX.json 67→68（唯一追加，archive_id 唯一）；关联 0036/0035/0034/0033 |
| 修改文件 | ai-launch-master/index.html（N-1~N-5 生产修改）；tests/voice-p2-3-renderer-state-concurrency.test.js（既有断言适配 + 新增 30 条）；tests/ai-model-voice-credential-integration.test.js（静态提取窗口适配，保留断言） |
| N-1 | 检测失败 _fmsg 全量脱敏后写入 onlineDetect[id].reason；_veOnlineStatusView/_veOnlineStatusToDetect 出口兜底脱敏；普通业务文本保留 |
| N-2 | _aiCredShowImpact 失败原因与 window.aiCredImpact catch 异常文案统一脱敏；无绕过脱敏直写 #aiCredImpact |
| N-3 | 明确凭据创建失败/绑定镜像失败/凭据成功但配置保存失败/全成功语义；创建成功后无论保存成败递增 onlineDetectReq 并刷新检测/治理/凭据；精确部分成功提示；pendingCredentialRefs 仅存非敏感引用；重试（含带新密钥）不重复 create；三 Provider 分别处理且无明文入 state/存储/toast/配置 |
| N-4 | voiceEngineDetectAllLocal 复用真实 Promise 或等待标志结束，不返回 Promise.resolve(null) 冒充完成、不重复启动；initialDetecting 等待本地+在线整链；旧批次不清理新批次状态；失败正常收尾 |
| N-5 | Managed Create/Rotate 同步 throw 按 stage/action+opId 身份回滚本次预置 pending，恢复原真实 pending 或不误清并发更新；保留输入清空与脱敏提示 |
| 专项测试 | voice-p2-3-renderer-state-concurrency.test.js：1 file / 68 passed / 0 failed，exit 0（原 38 + 新增 30） |
| 回归测试 | 专项+原 17 文件 18 files / 400 passed / 0 failed，exit 0；补充相关 7 文件 7 files / 206 passed / 0 failed，exit 0 |
| 历史失败对比 | ai-voice-cleanup.test.js:237:21、voice-engine-pages.test.js:89:38 保持 2 failed / 22 passed，exit 1；与基线一致，非新增；未修改/跳过/弱化 |
| 语法/禁词 | index.html 2 个内联 script 抽取 node --check exit 0；相关测试文件 node --check exit 0；专项无 skip/only/todo |
| 安全/边界 | 未修改主进程/Credential Registry/Resolver/Lease Coordinator；未创建第二套 Registry；未触碰真实 API/TTS/凭据/Keytar；未执行 Git 写操作；未调用 M4/子 Agent；未启动 P2-4/P3/P4；未创建 projects/ROKIT/ |
| Git 状态 | git status --porcelain 验证前后均 150 条，未新增删除；本轮编辑 1 个生产文件与 2 个测试文件 |
| 归档校验 | 归档后只读 check-datacenter 结果见报告 §9.1；未覆盖 0033/0034/0035/0036 |
| 下一步 | **立即停止**；不自行宣布 P2-3 正式关闭、不进入下一阶段；等待 ChatGPT 与用户审阅 |


---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-003（P2-3 剩余问题修复独立复审 · 2026-12-30）

| 项目 | 记录 |
| --- | --- |
| 任务/状态 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-003；对 0037 修复的只读独立复审完成，**完成后立即停止**；不修复问题、不代表 P2-3 自动关闭；等待 ChatGPT 审阅 |
| 归档 | ARC-COLLAB-20261230-0038；collaboration/reports/full/REPORT-rokit-online-voice-p2-3-remaining-issues-independent-review--ARC-COLLAB-20261230-0038.md；REPORT-INDEX.json 68→69（唯一追加，archive_id 唯一）；关联 0037/0036/0035/0034/0033 |
| 总体评级 | **B（高危，阻断 P2-3 关闭）**：无 A 阻断；N-3 为 B 高危；N-1 为 C 中危；N-4 为 D 低危；N-2/N-5 已修复通过 |
| N-1 | **未完全修复（C）**：_veOnlineStatusView/_veOnlineStatusToDetect 已脱敏，但 _veModeDetectInfo（10832-10839/10866）与 _veEngineUnavailableReason（10649-10674）直接使用历史/外部 od.reason，探针复现明文泄露 |
| N-2 | **通过**：_aiCredShowImpact 失败分支与 aiCredImpact catch 均脱敏，_aiCredSetMessage 统一兜底，无绕过路径 |
| N-3 | **未真正解决（B，核心阻断）**：pendingCredentialRefs 仅内存，_wizardResetTempState/重载丢失后重试再次 create（探针 N3_RESET_CREATE_CALLS=2）；新密钥/作用域被静默忽略（N3_NEWKEY_CREATE_CALLS=1）；能力不匹配无恢复入口卡死；保存前未与 Registry/Resolver 核验本地引用 |
| N-4 | **主路径修复，边界残留（D）**：真实 Promise 复用有效；API 同步 throw 后标志卡 true；仅标志等待约 12s 返回 null 且标志仍 true；initialDetecting 无 Promise 提前 settle |
| N-5 | **通过**：stage/action+opId 身份回滚、并发不误清、旧 pending 恢复、异步失败保留、输入清空与提示脱敏符合 |
| 测试重跑 | 专项 1 file/68 passed exit 0；18 文件 18 passed/400 passed exit 0；补充 7 文件 7 passed/206 passed exit 0；历史基线 2 failed/22 passed exit 1（ai-voice-cleanup.test.js:237:21、voice-engine-pages.test.js:89:38，与基线一致） |
| 测试质量 | 新增 30 条真实生产函数抽取 + VM/deferred，无 skip/only/todo；但未覆盖 reset/重载重复 create、新密钥/作用域语义、能力不匹配恢复、Registry 失效校验、N-1 mode/unavailable、N-4 同步 throw/超时/flag-only 同一性/initialDetecting 无 Promise；两个测试文件为 untracked，无法对 HEAD 独立 diff |
| 兼容性 | 18+7 文件回归全部通过；P0/P1/P2-1/P2-2、XTTS-v2、GPT 文本/TTS、KIND_ONLINE、旧 Qwen/MiniMax 通道、内容配音与 Realtime 边界未发现本轮破坏；未跑真实 E2E/实机/真实 API/TTS/凭据 |
| 安全/边界 | 仅新增 0038 报告、唯一追加索引、双 checkpoint 末尾追加；未修改项目生产/测试/配置、历史报告或既有索引条目；未执行 Git 写操作；未调用真实 API/TTS/OS 凭据/Keytar；未调用 M4/子 Agent；未启动 P2-4/P3/P4；未创建 projects/ROKIT/ |
| 下一步 | **立即停止**；不修复、不自行宣布 P2-3 关闭；等待 ChatGPT 与用户审阅决定 N-3/N-1 返工与再次复审 |


---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-001（P2-3 N-1/N-3/N-4 综合修复 · 2026-12-30）

| 项目 | 记录 |
| --- | --- |
| 任务/状态 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-001；N-3/N-1/N-4 综合修复实施、测试、回归与归档完成，**完成后立即停止**；不代表 P2-3 正式关闭；等待 ChatGPT/用户审阅 |
| 归档 | ARC-COLLAB-20261230-0039；collaboration/reports/full/REPORT-rokit-online-voice-p2-3-consolidated-repair--ARC-COLLAB-20261230-0039.md；REPORT-INDEX.json 69→70（唯一追加，archive_id 唯一）；关联 0038/0037/0036/0035/0034/0033 |
| N-3 稳定身份与状态机 | 新增 electron/voice/online-voice-operation.js 主进程唯一权威管理器；创建前生成稳定唯一 operationId 并持久化非敏感状态到 settings_kv: voiceOnlineOperations；覆盖 not_created/creating/created/mirror_succeeded/config_saved/failed_pending_recovery/terminated；不依赖 Renderer 内存；刷新/重载/reset/Provider 切换可恢复 |
| N-3 幂等/校验/清理 | 同身份并发共享 in-flight Promise；响应丢失/异常/重试不重复 create；身份变化不静默沿用旧引用；保存前校验 Registry 凭据存在/active/issuer/Provider/Capability/scope/consumerStatus；不建第二套 Registry、不绕过 Lease/pending-match；terminate/replace 复用 revoke+delete 门禁，任一失败不清状态；本轮修复 inflight 清理、reconcile 状态语义、保存校验顺序与 Renderer pending credentialId 回填 |
| N-1 全路径脱敏 | _veModeDetectInfo、_veEngineUnavailableReason、_veOnlineStatusView、_veOnlineStatusToDetect、_veApplyAvailability、_veNormalizeProbeToAvailability、_veMarkOnlineDetectStale 与 renderVoiceEngineStep 最终 UI 出口均脱敏；保留正常业务文本与 _rokitRedactSecretText 误报防护 |
| N-4 检测一致性 | voiceEngineDetectAllLocal、voiceEngineDetectAllOnline、voiceEngineStartAvailabilityDetection 使用真实 Promise 链；同步 throw/异步 reject/正常 resolve 均收尾；孤儿标志修复启动真实检测不返回 null 冒充完成；令牌/链身份隔离旧批次晚到、页面切换与并发新批次 |
| 不重复修改 | N-2/N-5 已通过未修改；P2-0/P2-1/P2-2 已关闭行为未改动；未扩展无关功能 |
| 修改文件 | electron/voice/online-voice-operation.js（新增）；electron/voice/online-tts-service.js；electron/main.js；electron/preload.js；index.html；tests/voice-p2-3-n1-n3-n4-repair.test.js（新增 41 条）；tests/voice-p2-3-renderer-state-concurrency.test.js（适配）；tests/ai-model-voice-credential-integration.test.js（适配） |
| 测试证据 | 新增综合专项 41 passed/0 failed exit 0；现有专项 1 file/68 passed exit 0；原 18 文件+新增专项 19 files/441 passed exit 0；补充 7 文件 7 files/206 passed exit 0 |
| 历史失败基线 | ai-voice-cleanup.test.js:237:21、voice-engine-pages.test.js:89:38 保持 2 failed/22 passed，exit 1；与基线一致，非新增；未修改/跳过/弱化 |
| 语法/禁词 | 相关生产/测试 JS node --check 通过；index.html 2 个内联 script 抽取 node --check 通过；新增与既有专项无 skip/only/todo |
| 未验证场景 | 未执行真实 Electron E2E、实机 UI、真实在线 API/收费 TTS、真实 keytar/OS 凭据；未跑全仓库全量测试；并发/恢复场景为 Mock/deferred 验证 |
| 安全/边界 | 未执行 Git 写操作；未调用 M4/子 Agent；未触碰真实 API/TTS/凭据/Keytar；未自动迁移 llm-api-key；未创建第二套 Registry；未进入 P2-4/P3/P4；未创建 projects/ROKIT/ |
| 归档校验 | 归档后只读 check-datacenter 结果见报告 §9.1；未覆盖 0033~0038 |
| 下一步 | **立即停止**；不自行宣布 P2-3 正式关闭、不进入下一阶段；等待 ChatGPT 与用户审阅 |

---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-003（P2-3 N-1/N-3/N-4 综合修复独立复审）— 2026-12-31

| 项目 | 记录 |
| --- | --- |
| 任务/状态 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-003：只读独立复审完成并归档，**完成后立即停止**；不修复、不关闭 P2-3、不进入 P2-4，等待用户/ChatGPT 审阅 |
| 审计对象 | ARC-COLLAB-20261230-0039（实际路径无 universal；用户提及的 universal 路径不存在，已记录差异，未修改旧报告） |
| 归档 | ARC-COLLAB-20261231-0001；collaboration/reports/full/REPORT-rokit-online-voice-p2-3-independent-review-003--ARC-COLLAB-20261231-0001.md；REPORT-INDEX.json 70→71 唯一追加；双 checkpoint 末尾追加；未创建 projects/ROKIT/ |
| 复审结论 | **阻断关闭**；0039 的 N-3 核心修复与保存门禁不成立；N-1 脱敏与 N-4 并发基本成立（仅低危注意）；高危 9、中危 5、低危 6 |
| 评级 | A（N-3）D 不通过阻断；B（保存门禁）D 不通过阻断；C（N-1 脱敏）A 通过；D（N-4 并发）B 基本通过；E（回归/边界）B 有条件通过 |
| 关键缺陷 | A-01 terminate 未对账漏删；A-02 waiting_for_leases 误判成功；A-03 已删除凭据卡死；A-04 config_saved 可覆盖重开；A-05 replace 先删旧无回退；B-01 无 op/ref 跳过校验且配置保存保留旧 ref；B-02 纯 credentialRef 不验 scope/binding/Resolver；B-03 service 缺失 fail-open；B-04 空 context 误拒真实 workspace 策略；B-05 MiniMax 未走 N-3 直传 apiKey |
| 测试证据 | 新增专项 41/41；现有专项 68/68；19 文件 441 passed exit 0；补充 7 文件 206 passed exit 0；历史基线 2 failed/22 passed exit 1（断言不变）；关键文件 node --check exit 0 |
| 关键实测 | 探针复现：terminate waiting/deleted/本地 credentialId 缺失；closed operationId 覆盖；纯 credentialRef scope 伪造 ok；service 缺失 ok:true；真实 policy Qwen workspace 策略 context:{} → scope_mismatch |
| 能力边界 | OpenAI GPT 内容 TTS 已实现且 pilot（走 N-3）；realtimeConversation=false 未实现；GPT 文本 Provider/Realtime 测试不得冒充；MiniMax Bidi/字幕配音 not_implemented；XTTS-v2、KIND_ONLINE 保留 |
| 只读边界 | 未修改项目源码/测试/配置；未执行 Git 写操作；未调用真实 API/TTS；未读取真实 Key/Keytar；未调用 M4/子 Agent；未进入 P2-4；未关闭 P2-3 |
| 归档校验 | 只读 check-datacenter 结果见报告 §12.1；未覆盖 0033~0039 |
| 下一步 | **立即停止**；等待按报告 §11 的 FreeCode 修复任务命令执行修复后复审；不进入 P2-4 |


---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-002（P2-3 A/B/C/D 综合修复实施）— 2026-12-31

| 项目 | 记录 |
| --- | --- |
| 任务/状态 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-002：依据 0001 复审修复 A-01~A-10、B-01~B-08、C-01、D-01；实施、测试、回归、归档与只读校验完成，**完成后立即停止**；不宣布 P2-3 关闭、不进入 P2-4/P3/P4 |
| 归档 | ARC-COLLAB-20261231-0002；collaboration/reports/full/REPORT-rokit-online-voice-p2-3-consolidated-repair-002--ARC-COLLAB-20261231-0002.md；REPORT-INDEX.json 71→72 唯一追加；双 checkpoint 末尾追加；未创建 projects/ROKIT/ |
| 归档路径差异 | 0001 与指令中曾出现带 universal 的 0039 报告路径，实际 0039 文件无 universal；本轮仅记录差异，未修改历史报告 |
| 修改文件 | electron/voice/online-voice-operation.js（状态机重写 + A-09 补强，1372 行）；electron/voice/online-tts-service.js（getProviderCapabilityInfo/resolveSaveContext）；electron/main.js（保存门禁与 IPC schema/绑定校验）；index.html（C-01 baseUrl 脱敏+esc；D-01 redetectAll 真实 Promise 链）；新增 tests/voice-p2-3-consolidated-repair.test.js（44 tests） |
| 修复要点 | A 组：terminate 对账 Registry/身份合并/waiting 不终止/deleted 收敛；关闭保护；replace 两阶段回滚；reconcile 降级失效引用；mark* 返回值检查；单活与 operationId 绑定；Registry 不可用 fail-closed；持久化失败不污染 cache。B 组：全保存入口统一门禁，pilot 缺 op/ref 不 skip，config-only 校验 stored ref；纯 credentialRef 完整校验 + getBinding + 真实 policy；consumerStatus fail-closed；主进程推导 context/scope 修复 Qwen/CosyVoice workspaceRequired 误拒；MiniMax 明确 legacy-compat 保留 Legacy Lock；IPC schema 与稳定脱敏错误。C/D：baseUrl 同时脱敏与转义；redetectAll 复用真实 Promise 链并保留 token/批次隔离 |
| 能力边界 | 12 在线 Provider = 11 pilot + 1 legacy-compat（aliyun-minimax，不迁移旧凭据/llm-api-key、不绕过 Legacy Lock、不冒充 Managed）；OpenAI GPT 内容 TTS 已实现且 pilot，Realtime 对话未实现；GPT 文本 Provider 不描述为 GPT TTS 已验证；MiniMax Bidi/字幕配音 not_implemented；XTTS-v2/KIND_ONLINE 保留 |
| 测试证据 | 新增专项 44/44（A10/B26/C2/D6）；既有专项 n1-n3-n4 41/41、renderer 68/68；19 文件关联回归 441 passed / 0 failed，exit 0；补充 7 文件 206 passed / 0 failed，exit 0；历史基线 ai-voice-cleanup.test.js + voice-engine-pages.test.js 2 failed / 22 passed，exit 1（位置/断言不变，未修改/跳过/弱化） |
| 语法/静态 | 修改的 electron/*.js 与新增专项 node --check exit 0；index.html 2 个内联 script（143 / 1,308,200 字符）抽取 node --check exit 0；main.js 字面量 openai-gpt 0 命中；新专项 skip/only/todo 0 命中；IPC schema/错误输出静态检查通过 |
| 未验证事项 | 未做真实 Electron E2E/实机 UI、真实在线 API/收费 TTS/语音生成、真实 Keytar/OS 凭据；未跑全仓库全量测试；Registry/Service 为内存 fake（consumerStatus 走真实 policy.evaluatePolicy，catalog 用真实生产实现） |
| 尚存风险 | 旧 fake harness 兼容分支（缺元数据跳过相应校验）仅服务既有 41 条；validateForSave 以 getBinding + consumerStatus/真实 policy 为校验路径，未额外直调 resolveForUse；legacy 无 ref 旧 apiKey 路径为明确兼容边界；历史基线 2 failed 与 check-datacenter 历史错误/告警未修复 |
| 安全/边界 | 未执行 Git 写操作；未调用 M4/子 Agent/独立会话/后台任务；未读取/输出/修改真实 API Key/Keytar/OS 凭据；未自动迁移 llm-api-key/旧凭据；未修改 0033~0039 历史报告；未覆盖 REPORT-INDEX/历史 checkpoint；未创建第二套 Registry；未修改 policy.js/registry.js/capability-catalog.js/ai/service.js/coordinator.js；临时输出仅写系统 temp |
| 归档校验 | 只读 check-datacenter 结果见报告 §12.1；未覆盖历史归档 |
| 下一步 | **立即停止**；等待独立复审；不进入 P2-4/P3/P4；不自行宣布 P2-3 关闭 |


---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-002（复审 0002 · 2026-12-31 · ARC-COLLAB-20261231-0003）

| 项 | 内容 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-002（独立、只读复审，针对修复 002） |
| 归档 | ARC-COLLAB-20261231-0003 · collaboration/reports/full/REPORT-rokit-online-voice-p2-3-independent-review-002--ARC-COLLAB-20261231-0003.md；REPORT-INDEX.json 72→73（唯一追加） |
| 复审对象 | ARC-COLLAB-20261231-0002（综合修复 002）及对应生产代码/测试，不采信其自述 |
| 逐项结论 | A-01 FAIL、A-02 PASS、A-03 PASS、A-04 PASS、A-05 FAIL、A-06 PASS、A-07 FAIL、A-08 PASS、A-09 FAIL（部分修复，terminate fail-open）、A-10 PASS；B-01~B-08 均 PASS（带遗留风险/表述偏差）；C-01 PASS；D-01 PASS |
| 阻断缺陷 | ① A-01/A-09：terminate 在 state=creating 且无本地凭据（或 getOperation 抛错）+ Registry 不可用时仍返回 ok:true/terminated（online-voice-operation.js:1088-1116，1103 死条件 regOp===undefined）；② A-05：replace 终止旧操作失败后回滚删除新凭据会移除旧 consumer 绑定且不恢复，旧凭据 active 但 binding=null、validateForSave 失败（1363-1381）；③ A-07：同 operationId 并发保存无串行化，saveCalls=2，且 main.js:8092 忽略 markSaveFailed 的 operation_closed 返回 |
| 独立探针证据 | PROBE1/PROBE1B terminate fail-open；PROBE2 replace 后 bindingAfter=null、validateAfter=credential_ref_mirror_incomplete；PROBE3/PROBE3B 并发保存与 markFailedReturn=operation_closed（脚本与输出位于 C:/Users/Administrator/AppData/Local/Temp/opencode/rv-*.js / rv-*.json） |
| 测试复核 | 新增专项 44/44；n1-n3-n4 41/41；renderer 68/68；19 文件 441/441；补充 7 文件 206/206；历史基线 2 failed / 22 passed（exit 1，失败点与基线一致） |
| 测试真实性 | 无伪造/跳过/弱化，既有测试未修改；但新专项存在覆盖缺口：A-01/A-09 未测 terminate，A-05 未断言 binding 恢复与 validateForSave，A-07 无并发用例，B-07 标题与测试内容不符且未测 markSaveFailed 关闭返回 |
| 语法/静态 | online-voice-operation.js / online-tts-service.js / main.js / 新专项 node --check exit 0；index.html 2 个内联脚本（143 / 1,308,200 字符）check exit 0；新专项 skip/only/todo 0 命中；main.js 字面量 openai-gpt 0 命中 |
| 结论 | **不建议关闭 P2-3**；存在 3 项阻断缺陷，不进入 P2-4/P3/P4 |
| 集中整改命令 | 已写入报告 §8：ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-003（本轮未执行） |
| 边界 | 全程只读复审，未修改/创建/删除项目源文件、测试、历史报告；未执行 Git 写操作；未调用真实 API/TTS/凭据/收费服务；未调用 M4/子 Agent/独立会话/后台任务；仅新增本报告，REPORT-INDEX 唯一追加 72→73，双 checkpoint 末尾追加 |
| 归档校验 | 只读 check-datacenter 结果见报告 §10.1；未覆盖历史归档 |
| 下一步 | **立即停止**；等待用户授权执行整改 003 或后续独立复审；不自动继续历史任务，不宣布 P2-3 关闭 |

---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-003（整改 003 · 2026-12-31 · ARC-COLLAB-20261231-0004）
| 项 | 内容 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-003（针对 002 复审确认的 3 个阻断缺陷整改） |
| 归档 | ARC-COLLAB-20261231-0004 · collaboration/reports/full/REPORT-rokit-online-voice-p2-3-consolidated-repair-003--ARC-COLLAB-20261231-0004.md；REPORT-INDEX.json 73→74（唯一追加） |
| 修改文件 | ai-launch-master/electron/voice/online-voice-operation.js（terminate 约 1068-1125、replace 约 1296-1645）、ai-launch-master/electron/main.js（保存锁约 7682-7712、验证失败 closed 保护约 8068-8080、_onlineSaveFailStructuredResult/_handleOnlineSaveCore/_handleOnlineSave 约 8089-8158）、新增 ai-launch-master/tests/voice-p2-3-consolidated-repair-003.test.js |
| A-01/A-09 修复 | terminate 在 Registry 不可用 / getOperation 抛错时 fail-closed 返回 registry_unavailable（retryable=true，不写 terminated）；Registry 返回操作但解析不出 credentialId 返回 operation_uncertain；仅确认无操作/无凭据才幂等终止；alreadyTerminated 保持幂等 |
| A-05 修复 | replace 在 prepare 前快照旧操作记录与旧凭据绑定；旧 terminate 失败后 rollbackNewCredential（revoke/delete、Registry 实际状态校验、清理新凭据残留绑定、新操作收敛或失败保持 failed_pending_recovery/requiresVerification 并返回 replace_rollback_failed）+ restoreOldState（优先 service.bind，回退 registry.bindConsumer，getBinding 校验，恢复旧记录并 reconcile）；结果含 rollback/oldRestore |
| A-07 修复 | main.js 按 schema 合法 payload.operationId 串行化保存门禁（_onlineSaveLocks/_onlineSaveOperationKey/_runWithOnlineSaveLock），覆盖 validate→callSave→markSaved/markFailed，异常/reject 释放锁，不同 operationId 不互斥；_onlineSaveFailStructuredResult 显式处理 markSaveFailed 的 operation_closed/operation_terminated/operation_not_found/operation_state_persist_failed；验证失败分支先确认未关闭再调用 markSaveFailed |
| 新增专项 | tests/voice-p2-3-consolidated-repair-003.test.js 17/17 通过，0 skip/only/todo；每缺陷含原始复现回归与失败/异常分支 |
| 探针复核 | PROBE1/PROBE1B → registry_unavailable（不再 fail-open）；PROBE2 原始最小 fake 缺绑定写 API，等价探针 rv-probe-a-003.js 补齐 bindConsumer 后 bindingAfter 指向 cred_1、oldState=mirror_succeeded、validateAfter.ok=true、新凭据 deleted；PROBE3 → saveCalls:1、r2 operation_closed、state=config_saved；PROBE3B 第二路被锁后校验拒绝，markSaveFailed 关闭类返回由新专项覆盖 |
| 回归结果 | 002 专项 44/44；n1-n3-n4 41/41；renderer 68/68；19 文件 441/441；补充 7 文件 206/206；历史基线 2 failed / 22 passed（ai-voice-cleanup.test.js IPC 断言、voice-engine-pages.test.js step=14 字幕页占位，与基线一致，非新增） |
| 语法/静态 | main.js、online-voice-operation.js、新专项 node --check exit 0；index.html 两个内联脚本（143 / 1,308,200 字符）抽检 exit 0；新专项 skip/only/todo 0；main.js 字面量 openai-gpt 0 命中 |
| 安全/边界 | 未执行 Git 写操作；未调用真实 API/TTS/Realtime/Keytar/OS 凭据；未启用 M4/子 Agent；未修改项目外文件；未覆盖/修改 002 及之前历史报告；未弱化/删除/跳过既有测试；保留现有 KIND_ONLINE/Registry/Resolver/Lease/Legacy Lock/pending-match/revoke-delete/CredentialRef 架构 |
| 归档校验 | 只读 check-datacenter 结果见报告 §10.1；未覆盖历史归档 |
| 下一轮 | **立即停止**；不进入 P2-4/P3/P4，不宣布 P2-3 关闭；是否授权下一轮独立复审由用户决定 |

---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-003（第三轮复审 0005 · 2026-12-31 · ARC-COLLAB-20261231-0005）

| 项 | 内容 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-INDEPENDENT-REVIEW-003（独立、只读第三轮复审，针对整改 003） |
| 归档 | ARC-COLLAB-20261231-0005 · collaboration/reports/full/REPORT-rokit-online-voice-p2-3-independent-review-003--ARC-COLLAB-20261231-0005.md；REPORT-INDEX.json 74→75（唯一追加） |
| 复审对象 | ARC-COLLAB-20261231-0004（综合整改 003）及对应生产代码/测试，不采信自述 |
| 最终结论 | **FAIL**；不建议关闭 P2-3；不进入 P2-4 |
| 通过项 | A-01/A-09（terminate fail-closed 目标修复成立）、A-02、A-03、A-04、A-06、A-08、A-10；B-01~B-08；C-01；D-01（含保留风险，不扩大为阻断） |
| 失败项 | **A-05 FAIL**、**A-07 FAIL** |
| 阻断缺陷 | ① A-05 真实创建链路：online-voice-operation.js:619-620 把空 workspaceId 写成自有属性 undefined，真实 coordinator.validateScopeShape（coordinator.js:161-172，hasOwn+typeof）返回 invalid_scope，11 个 pilot Provider 中 9 个真实 create 失败；② A-05 崩溃恢复快照缺口：replace 1316-1318 未先合并 Registry getOperation(old.opId).credentialId，本地凭据字段缺失时 oldBindingsSnapshot=[]，回滚删除新凭据并清除共享绑定后不恢复旧绑定，oldRestore 误报 bindingsRestored:true；③ A-07 保存/终止并发：main.js 保存锁仅包裹 _handleOnlineSave，credential-terminate/replace IPC 未共用锁，manager terminate 在 await revoke/delete 期间持克隆旧记录且 _commit 无版本校验，最终覆盖已提交 config_saved |
| 独立探针证据 | rv3-probe-provider-create.js（qwen/cosyvoice 成功，9 pilot invalid_scope）；rv3-probe-a05-real.js（qwen 正常回滚成功，service.bind 恢复）；rv3-probe-a05-gap.js（bindingAfter:null, validateOk:false, oldRestore bindingsAttempted:0/bindingsRestored:true）；rv3-probe-a07-race.js（midState:config_saved, finalState:terminated, finalConfigSaved:false, credStatus:deleted, bindingAfter:null） |
| 测试复核 | 003 专项 17/17；002 专项 44/44；n1-n3-n4 41/41；renderer 68/68；19 文件 441/441；补充 7 文件 206/206；历史基线 2 failed/22 passed（exit 1，与基线一致）；相关测试 .skip/.only/.todo 0 命中 |
| 测试真实性 | 无伪造/跳过/弱化，既有测试未修改；但 003 harness 的 secretInput 为 fake（未走真实 service/coordinator scope 校验），A-05 未覆盖崩溃快照，A-07 未覆盖 terminate 晚于 markConfigSaved 完成的交错 |
| 语法/静态 | online-voice-operation.js、online-tts-service.js、main.js、coordinator.js、service.js、registry.js、003 专项 node --check 全部 exit 0 |
| 集中整改方案 | 见报告 §10：P0-1 修复真实 scope 构造（11/11 pilot 真实创建成功）；P0-2 修复 replace 崩溃恢复快照并证明旧绑定恢复；P0-3 保存与终止/替换统一共享锁或版本 CAS |
| 边界 | 全程只读复审，未修改/创建/删除项目源文件、测试、配置；未执行 Git 写操作；未调用真实 API/TTS/Realtime/OS 凭据/收费服务；未调用 M4/子 Agent/独立会话/后台任务；仅新增本报告、REPORT-INDEX 唯一追加 74→75、双 checkpoint 末尾追加、回填本报告校验结果 |
| 归档校验 | 只读 check-datacenter 结果见报告 §12.2；未覆盖历史归档 |
| 下一步 | **立即停止**；等待用户决定是否授权集中整改与下一轮独立复审；不自动继续历史任务，不宣布 P2-3 关闭 |

---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-004（综合整改 004 · 2026-12-31 · ARC-COLLAB-20261231-0006）

| 项 | 内容 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-004（整改复审 0005 的三个阻断项） |
| 归档 | ARC-COLLAB-20261231-0006 · collaboration/reports/full/REPORT-rokit-online-voice-p2-3-consolidated-repair-004--ARC-COLLAB-20261231-0006.md；REPORT-INDEX.json 75→76（唯一追加） |
| 依据 | ARC-COLLAB-20261231-0005（独立复审 003，FAIL）：P0-1 A-05 workspaceId、P0-2 A-05 replace 崩溃恢复快照、P0-3 A-07 保存/terminate/replace 并发与 §10.1 |
| P0-1 | createCredential 构造 secretScope 仅写非空 region/workspaceId，accountType 恒为字符串；未改 coordinator.validateScopeShape；真实生产探针 11/11 pilot createOk/mirror/validateForSave 全 true（aliyun-minimax 为 legacy-compat） |
| P0-2 | _resolveOldForReplace 合并本地记录与 Registry getOperation/getCredential/getBinding/listBindings，缺失/冲突/抛错/结构异常 fail-closed；持久化 replaceRecovery 快照；_rollbackNewCredentialRecord / _restoreOldSnapshotBindings 逐条真实 service.bind（回退 registry.bindConsumer）+ getBinding 实际验证；bindingsRestored 仅全部验证后为 true；部分失败 failed_pending_recovery 可重试幂等；新增 recoverReplace 导出与 IPC voice-online:credential-recover-replace（preload voiceOnlineCredentialRecoverReplace） |
| P0-3 | 统一 operation 级队列锁 _runWithOpLock（同 ALS 重入、空闲同步启动、异常/reject 必释放、不同 op 并行）+ manager revision CAS（_commit 递增、_guardCommit 基于 fresh 持久化副本，冲突 operation_state_changed、持久化失败 operation_state_persist_failed）；terminate 用 expectedRev；main _runWithOnlineSaveLock 委托 manager 锁并透传 operation_state_changed；prepare/validate/markConfigSaved/markSaveFailed/reconcile/terminate/create/replace/recoverReplace 全纳入锁 |
| 额外修复 | terminated 收敛清零 configSaved/saveFailed（空操作终止与 finalizeTerminated 两处） |
| 新增专项 | tests/voice-p2-3-consolidated-repair-004.test.js：44 passed / 0 failed / 0 skipped（A–I 19 含 11 pilot、B1–B8 8、并发 1–17 17）；.skip/.only/.todo 0 命中 |
| 回归 | 003 专项 17/17；002 专项 44/44；004 专项 44/44（三文件合并 105/105）；n1-n3-n4 41/41；renderer 68/68；19 文件 441/441；补充 7 文件 206/206；历史基线 22 passed / 2 failed（exit 1：ai-voice-cleanup.test.js:237、voice-engine-pages.test.js:89，未修改/跳过/弱化） |
| 真实链路探针 | probe004-pilot.js 11/11 pilot 全通过；probe004-replace.js aliyun-qwen/deepseek 本地身份字段丢失 + revoke_denied → 回滚成功、oldRestore ok/bindingsRestored/attempted 1/recordRestored/by service.bind、旧凭据 active、validateForSave ok |
| 语法 | node --check：electron/main.js、electron/preload.js、electron/voice/online-voice-operation.js、新增专项测试全部 exit 0 |
| 未验证 | 真实 Electron 窗口 IPC/Preload 实机、真实进程 kill/重启恢复（现为重新初始化模拟）、真实在线 API/TTS/Realtime、真实 OS keytar/用户凭据、多窗口实机竞争、全仓库全量测试 |
| 边界 | 未执行 Git 写操作；未调用真实 API/TTS/Realtime/OS 凭据；未调用 M4/子 Agent；未修改项目外源码/配置（授权归档写入除外）；未恢复旧 TTS、未改 GPT 文本 Provider、未破坏 XTTS-v2、未启动 P2-4、未宣布 P2-3 关闭 |
| 归档校验 | 只读 check-datacenter 结果见报告 §20.1；未覆盖历史归档 |
| 下一步 | **立即停止**；不启动第四轮独立复审，等待用户决定 |

---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-005 收尾记录（2026-12-31）

| 项 | 结果 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-005 剩余收尾：补强 P0-2 replaceRecovery / P0-3 存储层原子 CAS、真实子进程故障注入与双 Manager 并发、启动接线、完整回归、报告归档 |
| 生产改动 | `electron/store.js`：`compareAndSwapSettingKv`（SQLite BEGIN IMMEDIATE + busy_timeout=5000）；新建 `electron/voice/online-voice-operation-storage.js`；`electron/voice/online-voice-operation.js`：初始快照先持久化 fail-closed、七类状态恢复、回滚/前向收敛/双绑定恢复、`recoverPendingReplacements` 的 `ok = failed===0 && pending===0`；`electron/main.js`：storage 注入、`onlineVoicePendingReplaceRecovery` 接入 `app.whenReady`（`reconcileVoiceAiCredentialRefs()` 之后）、IPC `voice-online:credential-recover-replace`；`preload.js` 核对既有通道且不暴露 `recoverPendingReplacements` |
| 新增测试 | `tests/voice-p2-3-consolidated-repair-005.test.js`：15 passed / 0 failed / 0 skipped，exit 0（8 条真实独立 Node 子进程 process.exit(41..46) 崩溃恢复 + 新进程重载 SQLite/文件凭据恢复；3 条跨进程双 Manager barrier 并发 CAS（6+3+3 轮）；4 条启动接线/IPC/preload/恢复与 replace 并发）；helper：`repair-005-env.js`、`repair-005-child.js`、`repair-005-cas-worker.js`；无 .skip/.only/.todo |
| 回归 | 004 专项 44/44；003 专项 17/17；002 专项 44/44；三文件合并 105/105；n1-n3-n4 41/41；renderer 68/68；19 文件 441/441；补充 7 文件 206/206；全部 exit 0，与 004 基线一致 |
| 历史基线 | ai-voice-cleanup.test.js + voice-engine-pages.test.js：22 passed / 2 failed / exit 1；失败仍为 ai-voice-cleanup.test.js:237 与 voice-engine-pages.test.js:89，未修改/跳过/弱化，不冒充新增失败 |
| 语法/静态 | node --check 9 个本轮文件全部 exit 0；005 专项 rg skip/only/todo 0 命中 |
| 修复过程要点 | 修正 `recoverPendingReplacements` 存在 retryable pending 时汇总 ok:false；helper newId 改全局序号避免同进程重复 operationId；崩溃测试从后续 recover 子进程 `result.before` 读取崩溃后状态；CAS worker 用 `mgr.list({})` 只读预热并直接读持久化文档；CAS 测试使用真实创建凭据与不同 provider 轮次 |
| 未验证项 | 真实 Electron 实机窗口 IPC/Preload、真实主进程 kill -9/断电、真实在线 API/TTS/Realtime、真实 OS keytar/用户凭据、真实多窗口实机竞争、全仓库全量测试；main.js/preload 为 VM sandbox 等效；SQLite CAS 跨进程有效而 JSON 兜底仅单进程 |
| 归档 | 报告 `collaboration/reports/full/REPORT-rokit-online-voice-p2-3-consolidated-repair-005--ARC-COLLAB-20261231-0007.md`；REPORT-INDEX 唯一追加 ARC-COLLAB-20261231-0007（76 → 77）；双 checkpoint 仅末尾追加；只读 check-datacenter 结果见报告 §15.1（不宣称 exit 0） |
| 边界 | 未执行 Git 写操作；未调用 M4/子 Agent/独立会话/后台任务；未读取/导出/显示/修改真实 API Key/keytar/用户凭据；未调用真实收费 TTS/API；未启动第四轮独立复审；未宣布 P2-3 关闭；未启动 P2-4/P3/P4 |
| 下一步 | **立即停止**；不自动接续历史任务，等待用户决定 |

---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-006 收尾记录（2026-12-31）

| 项 | 结果 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-006（依据 ARC-COLLAB-20261231-0008 第四轮独立复审 R1–R8 集中修复、专项故障注入测试、回归与报告归档） |
| 归档 | ARC-COLLAB-20261231-0009；collaboration/reports/full/REPORT-rokit-online-voice-p2-3-consolidated-repair-006--ARC-COLLAB-20261231-0009.md；REPORT-INDEX.json 78→79 唯一追加；双 checkpoint 仅末尾追加；未创建 projects/ROKIT/ |
| R1/R2 | store.js：compareAndSwapSettingKv SQLite BEGIN/读/写/COMMIT/ROLLBACK 失败返回 persistFailed/rollbackFailed 且停止兜底；仅真实嵌套事务允许单语句兜底；saveJson 普通写异常抛 JSON_WRITE_FAILED；upsert/delete/CAS JSON 写失败回滚内存并明确持久化失败；JSON 无跨进程原子保证已记录 |
| R3/R4 | online-voice-operation.js：新增 _convergeReplaceFailure；创建失败/镜像失败/bindingCommitted 基于 Registry 实态前向收敛或删除新凭据+恢复旧绑定；所有 recovery 写结果检查；terminating_old 失败不终止旧凭据；committed 失败不返回 ok:true 而返回 replace_recovery_pending/retryable；_markReplaceRecoveryPending 检查 _guardCommit 且仅排除 config_saved；持久化 pending 结果补 retryable |
| R5/R8 | 新建 online-voice-recovery-coordination.js：isCompletedRecoveryValid 校验 completed:true；listPendingReplacements 不跳过错误 completed（completedInvalid 回恢复）；恢复幂等判断加旧凭据非 active；旧凭据 deleted/missing/revoked/revoking/deleting/delete_pending 且新凭据 active（含旧 operation 缺失）前向收敛；未知非 active 状态保留 pending old_credential_state_uncertain |
| R6/R7 | coordinator.js createCoordinator 支持 store，recoverAllOperations 对未完成/错误 completed replaceRecovery defer（replace_recovery_pending/waiting）；Coordinator 与 Manager 共用 runWithRecoveryMutex（ALS 可重入）；main.js 新增 startupRecoveryGate/startupRecoveryPendingRequest 门闩，ensureMainWindow 恢复前拒绝建窗并挂起 second-instance/activate，失败在 createWindow 前 return；whenReady 保持同步签名 + 内部 async IIFE + 沙箱兼容守卫 |
| 新增测试 | tests/voice-p2-3-consolidated-repair-006.test.js：25 passed / 0 failed / 0 skipped，exit 0（覆盖 SQLite BEGIN/写/COMMIT/ROLLBACK 失败、JSON 写失败与内存一致、创建失败已提交、镜像失败 bindingCommitted、terminating_old/committed 持久化失败、旧绑定恢复失败重试、错误 completed、Coordinator defer/并发交错/互斥重入、门闩与源码顺序、旧凭据 missing+旧 operation 缺失+新凭据 active、未知非 active pending、真实子进程重启与冲突重试）；helper repair-006-child.js |
| 回归 | 17 文件合并：507 passed / 1 failed / 0 skipped（16 文件通过、1 文件失败），exit 1；唯一失败为既有历史基线 voice-engine-pages.test.js step=14（11 passed/1 failed）；ai-voice-cleanup.test.js 单独 12 passed/0 failed exit 0（恢复 whenReady 同步签名后既有正则失败自然消除，未修改测试）；store.test.js 3 passed/23 failed 为系统 Node ABI 137 与 better-sqlite3 ABI 135 不匹配的环境原因；node --check 8 文件全部 exit 0 |
| 历史基线 | voice-engine-pages.test.js 1 项既有失败原样保留；test 文件/断言未删除、跳过、弱化；store.test.js 环境失败如实记录 |
| 未验证项 | 真实 Electron 实机窗口 IPC/Preload 与 second-instance/activate、真实 kill -9/断电、真实在线 API/TTS/Realtime、真实 OS keytar/用户凭据、真实多窗口并发、全仓库全量测试；main.js 门闩为 VM sandbox 等效；JSON 模式无跨进程 CAS；内存互斥为单进程边界 |
| Git 状态 | 分支 main，HEAD a0f9d3adea4a26de1ac5ecf5a3b37610251d2a87；git status --porcelain 160 条（24 M / 3 D / 133 ??，含大量历史未提交改动）；本轮未执行任何 Git 写操作 |
| 边界 | 未执行 Git 写操作；未调用 M4/子 Agent/独立会话/后台任务；未读取/导出/修改真实 API Key/keytar/OS 凭据；未调用真实收费在线 API/TTS/Realtime；未修改/弱化历史测试；未创建 projects/ROKIT/；未宣布 P2-3 关闭 |
| 下一步 | **立即停止，等待独立复审**；不自动接续历史任务，不宣布 P2-3 关闭，不进入 P2-4/P3/P4 |
---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-007 收尾记录（2027-01-01）

| 项 | 结果 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-007（处理 Repair 006 第五轮独立复审问题 R8-006-01/R8-006-02/R6-006-01/CAS-006-01/LOCK-006-01） |
| 归档 | ARC-COLLAB-20270101-0010；collaboration/reports/full/REPORT-rokit-online-voice-p2-3-consolidated-repair-007--ARC-COLLAB-20270101-0010.md；REPORT-INDEX.json 79→80 唯一追加；双 checkpoint 仅末尾追加；未创建 projects/ROKIT/ |
| R8-006-01/02 | online-voice-recovery-coordination.js：新增 TRUSTED_OLD_CREDENTIAL_GONE_STATUSES=['deleted','missing','revoked'] 与 isTrustedOldCredentialGoneStatus；isCompletedRecoveryValid committed 分支仅可信终态通过；online-voice-operation.js 的 _recoverReplaceUnlocked completed 幂等与 _convergeReplaceFailure 共用该 helper；pending/unknown/error/未知枚举/revoking/deleting/delete_pending 均保留 pending，不删新凭据/不破坏新绑定 |
| R6-006-01 | readOperations 返回 {ok,operations,reasonCode}，区分成功空、operation_state_store_unavailable、operation_state_read_failed、operation_state_parse_failed、operation_state_corrupt；collectReplaceCoordinationTargets 读取失败返回 ok:false/readFailed:true；coordinator.js recoverAllOperationsImpl 读取失败或抛错时全部候选 operation defer 且顶层 ok:false；正常无记录启动仍 ok:true |
| CAS-006-01 | store.js compareAndSwapSettingKv：SQLite 嵌套事务识别兼容 db.inTransaction 与 db.isTransaction（node-sqlite）；singleStatementFallback 改箭头函数保留 this；expected=null 先更新 NULL 行再 INSERT OR IGNORE；非空 expected 严格匹配（审核发现误匹配 NULL 行反例已修复并加断言）；online-voice-operation-storage.js load 检测损坏、compareAndSwapOperation 统一 operation_state_persist_failed 与冲突重试；online-voice-operation.js _commitRecord 兼容回退 load 异常/损坏不 save 覆盖 |
| LOCK-006-01 | 恢复入口共用 runWithRecoveryMutex（ALS 可重入）；异常/reject 后释放锁且不毒化；单进程内存互斥边界与跨进程依赖 SQLite CAS/JSON 无跨进程原子保证已记录 |
| 新增测试 | tests/voice-p2-3-consolidated-repair-007.test.js：26 passed / 0 failed / 0 skipped，exit 0；无 .skip/.only/.todo；覆盖 R8 状态矩阵与真实子进程崩溃恢复、R6 失败分类与 Coordinator 实际 defer、CAS 适配器/Store 嵌套事务/Manager 兼容回退、恢复互斥异常释放 |
| 回归结果 | 005+006+007 合并 66/66（15+25+26），exit 0；54 voice + 6 关联文件共 60 文件：1274 passed / 3 failed / 0 skipped，exit 1；3 失败为既有 UI 静态断言/历史基线（voice-engine-pages.test.js step=14、voice-openai-ui-wiring.test.js、voice-phase3-ui-wiring.test.js 对 index.html 的 'if (keyVal) payload.apiKey = keyVal;' 断言；本轮未改相关 UI/测试，无关本轮 5 个 electron JS 修改）；store.test.js 3 passed/23 failed 为既有 Node ABI 137 与 better-sqlite3 ABI 135 不匹配环境失败，未掩盖 |
| 语法/静态 | node --check 6 个修改/新增文件全部 exit 0；007 专项 .skip/.only/.todo 0 命中、无 console.log |
| 独立审核 | FreeCode 第一轮独立审核（报告 B 部分）：通过，含已记录非阻断边界与既有基线失败；审核提出嵌套事务 CAS 非空 expected 误匹配 NULL 行反例，已在 A 阶段修复并重跑验证，B 阶段未改代码 |
| 未验证项 | 真实 Electron 实机窗口 IPC/Preload/second-instance/activate、真实 kill -9/断电、真实在线 API/TTS/Realtime、真实 OS keytar/用户凭据、真实多窗口并发、全仓库全量测试；Manager 只读 _readFreshOperations/_loadState 缓存回退边界列为后续复审关注项 |
| Git 状态 | 分支 main，HEAD a0f9d3adea4a26de1ac5ecf5a3b37610251d2a87；工作树为既有未提交/未跟踪状态；本轮未执行任何 Git 写操作 |
| 边界 | 未执行 Git 写操作；未调用 M4/子 Agent/独立会话/后台任务；未读取/导出/修改真实 API Key/keytar/OS 凭据；未调用真实收费在线 API/TTS/Realtime；未修改历史测试/跳过断言；未创建 projects/ROKIT/；未宣布 P2-3 关闭 |
| 最终状态 | **Repair 007 已完成，等待 WorkBuddy 第二轮独立审核及 ChatGPT 综合复核。** |---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-REPAIR-007-GAP-VERIFICATION-AND-TARGETED-FIX-001 收尾记录（2027-01-01）

| 项 | 内容 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-REPAIR-007-GAP-VERIFICATION-AND-TARGETED-FIX-001：按任务书 WorkBuddy Repair 006 九项问题 ISS-001..ISS-009 做 Repair 007 缺口核查、最小定点补修与故障注入测试 |
| 归档 | ARC-COLLAB-20270101-0011；`collaboration/reports/full/REPORT-rokit-online-voice-p2-3-repair-007-gap-verification-and-targeted-fix-001--ARC-COLLAB-20270101-0011.md`；REPORT-INDEX.json 80→81 唯一追加；未创建 projects/ROKIT/ |
| 归类 | ISS-001 FIXED、ISS-002 VERIFIED、ISS-003 VERIFIED、ISS-004 FIXED、ISS-005 FIXED、ISS-006 FIXED、ISS-007 VERIFIED、ISS-008 VERIFIED、ISS-009 FIXED；OPEN/BLOCKED 无（代码与故障注入测试层面）；证据来源限制：未找到 WorkBuddy Repair 006 原文与编号对照文件，以任务书九项定义逐项核查 |
| ISS-001 | online-voice-operation.js 读取层 `_readStoredState`/`_loadStateResult`/`_readFreshOperationsResult`/`_commitRecord`；读取失败（operation_state_read_failed/parse_failed/corrupt）返回 ok:false + retryable + readFailed，不写缓存、无副作用，listPending/recover/recoverReplace/get/list/reconcile 不再静默空集；恢复后重试成功；真实空存储仍 ok:true scanned:0 |
| ISS-004 | service.js initialize() 在 coordinator.recoverAllOperations() 返回 ok:false 时显式失败（retryable:true）并保持 Resolver 关闭，生产调用链实际使用协调 fail-closed 结果，坏 JSON/结构损坏不改写持久化 |
| ISS-005 | main.js 启动门闩分级：ready / degraded（可重试 pending，安全降级建窗 + startupRecoveryDiagnostic + retryAction，禁止冲突自动恢复）/ failed（硬失败不建窗 + recoveryPath）；ensureMainWindow 允许 ready/degraded，pending/failed 拒绝并挂起；保留 Repair 006 精确源码断言 |
| ISS-006 | online-voice-operation.js terminate 失败分支按 Registry 实态：旧凭据可信终态+新凭据 active→前向收敛 replaced（补充 replacedOperationId/credentialId/credentialRef）；旧凭据可信终态但新凭据非 active→pending；旧凭据未决状态→pending；Registry 不可用→pending；仅旧凭据仍 active/无旧凭据→原回滚流程；已注入 committed 持久化失败验证 pending/retryable 与修复后收敛 |
| ISS-009 | main.js createWindow() 开头增加二次门闩守卫（ready/degraded 放行，其余抛 STARTUP_RECOVERY_GATE_BLOCKED 不建窗，typeof 兼容独立 VM 沙箱）；核实 ensureMainWindow/启动 IIFE/同步预检入口均受门闩约束；为 VM 等效测试，非真实 Electron 实机 |
| 新增测试 | tests/voice-p2-3-repair-007-gap-verification.test.js，27 项（ISS-001=3、ISS-003=5、ISS-004=2、ISS-005=7、ISS-006=2、ISS-007=2、ISS-008=3、ISS-009=3）；无 .skip/.only/.todo；27 passed / 0 failed / 0 skipped，exit 0 |
| 回归结果 | 005 专项 15/0/0 exit 0；006 专项 25/0/0 exit 0；007 专项 26/0/0 exit 0；005+006+007 合并 66/0/0 exit 0；61 文件 voice+关联回归 58 passed/3 failed 文件，1301 passed / 3 failed / 0 skipped exit 1（3 项为既有 UI 静态断言基线：voice-engine-pages step=14、voice-openai-ui-wiring、voice-phase3-ui-wiring），本轮引入失败 0；store.test.js 3 passed / 23 failed 为既有 Node ABI 137 vs better-sqlite3 ABI 135 环境失败 |
| 语法/边界 | 8 文件 node --check 全部 exit 0；未执行任何 Git 写操作；未调用 M4/子 Agent/独立会话/后台任务；未读取/使用真实 API Key/keytar/OS 凭据；未调用真实收费 TTS/Realtime/在线 API；未恢复旧独立 OpenAI/ElevenLabs TTS；未修改 GPT 文本 Provider；未修改/跳过/弱化既有断言；未创建 projects/ROKIT/ |
| 限制 | 真实 Electron 实机与 second-instance/activate 端到端未验证；真实 kill -9/断电未验证；真实收费 API 未调用；JSON 兜底模式无跨进程原子保证；未运行全仓库全量测试；WorkBuddy 原文未找到 |
| 最终状态 | **Repair 007缺口核查与定点补修已完成，等待WorkBuddy第二轮独立审核及ChatGPT综合复核。** 不宣布 P2-3 关闭，未自动接续历史任务 |
---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-008 收尾记录（2027-01-01）
| 项 | 内容 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-008：按任务书 NEW-001～NEW-005 定点修复并新增独立故障注入专项 |
| 归档 | ARC-COLLAB-20270101-0012；`collaboration/reports/full/REPORT-rokit-online-voice-p2-3-consolidated-repair-008--ARC-COLLAB-20270101-0012.md`；REPORT-INDEX.json 81→82 唯一追加；本 checkpoint 仅末尾追加；未创建 projects/ROKIT/ |
| NEW-001 | 新增 online-voice-startup-recovery.js + main/preload/index 接线：只读诊断 IPC、无 operationId 显式批量重试 IPC（isTrustedSender/复用协调互斥门闩/重读权威持久化/仅用户点击/inFlight 合并），Renderer 仅 degraded/failed/待恢复显示；aiCredRefresh 诊断调用加函数存在守卫兼容 VM 沙箱 |
| NEW-002 | main.js initialize() ok:false 且 retryable!==true（含 registry_unavailable/consistency_failed）→ failed 硬失败不建窗保诊断；仅可重试→degraded；createWindow/ensureMainWindow/second-instance/activate 门闩不可绕过 |
| NEW-003 | online-voice-recovery-coordination.js 双 ALS + per-parent childTails/outstanding：同上下文兄弟严格串行、合法 awaited 嵌套不死锁、异常后恢复；仅进程内互斥，不宣称跨进程安全 |
| NEW-004 | online-voice-operation.js _commitRecord CAS 成功后改用 _readStoredState()，失败 cache=null；不丢其他 operation、不回滚 CAS、不改冲突/持久化失败语义 |
| NEW-005 | coordinator.js 去掉 if(store) 守卫，无条件 collectReplaceCoordinationTargets；store=null/缺方法/抛错/坏数据 fail-closed 候选全 defer（ok:false/deferred:true/waiting:true）；正常路径不回归 |
| 新增测试 | tests/voice-p2-3-consolidated-repair-008.test.js：18 项（NEW-001 5、NEW-002 5、NEW-003 4、NEW-004 2、NEW-005 2），18 passed / 0 failed / exit 0 |
| 回归 | 005/006/007/gap/008 分项全部 exit 0；五合并 5 files / 111 tests passed；37 文件 AI/Store/IPC exit 1（7 failed / 640 passed，7 项全为既有 store-patch ABI 环境失败）；62 文件 voice+关联 exit 1（3 failed / 59 passed 文件，3 failed / 1319 passed 用例，3 项为既有 UI 静态断言基线；本轮引入 M18 回归已修复且新增失败 0）；store.test.js 3 passed / 23 failed（Node v24.21.0 ABI 137 vs better-sqlite3 原生 ABI 135） |
| 语法/快照 | 7 个修改/新增 JS 文件 node --check 全 exit 0；实施前快照 repair008-before-20270101、实施后 repair008-after-20270101 与 repair008.patch（83396 字节 / 1694 行 / SHA256 5EF7524A1DF326942E82783673142596DF4FE2B86C86AF2249252C0BFAF10421） |
| 数据中心校验 | 只读 check-datacenter.mjs：exit 1，错误 1745、告警 830（与 0011 记录一致，未称通过） |
| 未验证/限制 | 真实 Electron 实机窗口 IPC/Preload/second-instance/activate、真实 kill -9/断电、真实收费 API/TTS/Realtime、真实 OS keytar/用户凭据、全仓库全量测试；JSON 模式无跨进程原子保证；未找到 WorkBuddy 第二轮审核报告原文，以任务书定义核查 |
| 边界 | 未执行任何 Git 写操作（HEAD a0f9d3adea4a26de1ac5ecf5a3b37610251d2a87 未变）；未调用 M4/子 Agent/独立会话/后台任务；未读取/输出/复制/修改真实 API Key/keytar/OS 凭据；未调用真实收费 API；未修改 GPT 文本 Provider/XTTS-v2/KIND_ONLINE；未删改弱化既有断言；未创建 projects/ROKIT/；未宣布 P2-3 关闭 |
| 下一步 | **立即停止**；建议 WorkBuddy 独立复审，等待用户决定，不自动接续历史任务 |

---

## ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-REPAIR-008-FINAL-GAP-VERIFICATION-AND-TARGETED-FIX-001 收尾记录（2027-01-01）
| 项 | 内容 |
| --- | --- |
| 任务 | ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-REPAIR-008-FINAL-GAP-VERIFICATION-AND-TARGETED-FIX-001：按 ChatGPT 独立审查剩余疑点（NEW-001～NEW-005）最终缺口核查与定点补强 |
| 归档 | ARC-COLLAB-20270101-0013；`collaboration/reports/full/REPORT-rokit-online-voice-p2-3-repair-008-final-gap-verification-and-targeted-fix-001--ARC-COLLAB-20270101-0013.md`（29,705 字节 / SHA256 15F9493762E61F7AD91350BD73A8D35072F93109F350AF4BA2254CE77534B5CB）；REPORT-INDEX.json 82→83 唯一追加；本 checkpoint 仅末尾追加；未创建 projects/ROKIT/ |
| NEW-002（A） | main.js initialize() fail-closed：`_aiInitRecognized` + `_aiInitExplicitSuccess = recognized && ok === true`，仅明确成功 ready；undefined/null/{}/缺 ok/ok:false+retryable:false/ok:false 无 retryable/字符串/数组/抛异常 → failed 不建窗；仅 ok:false+retryable:true → degraded；门闩经 second-instance/activate/直调 createWindow 不可绕过；既有断言未弱化 |
| NEW-001（B） | online-voice-startup-recovery.js：`sanitizeSafeText` 内容级脱敏 note/recoveryPath（sk-/Bearer/Basic/key=value/URL userinfo+query/Windows/POSIX/UNC/~/cid/cred/vop/op ID/控制字符/300 截断）；`classifyRetryException` 硬异常→failed、软异常→retryable_failure 且不泄露 e.message；`isIpcAvailable`/`ipcUnavailableRejected`；诊断新增 pendingReadFailed。main.js：`_onlineStartupRecoveryIpcState` + getState ipcAvailable/ipcReasonCode，注册失败 fallback 可观察拒绝，成功置可用，isTrustedSender 保留。index.html：ok!==true 诊断不可用文案、pendingReadFailed 读取失败文案（不显示 0 项）、retryable===false 隐藏重试、刷新/重试异常不显示 e.message 并刷新诊断、保留 var show/if(!show) 断言文本与 voiceOnlineCredentialRecoverPending 恰好 2 次、无自动重试定时器 |
| NEW-004（C） | 核查无缺陷，未修改 online-voice-operation.js / preload.js / coordinator.js；CAS 成功后 _readStoredState() 失败保持 cache=null、不构造空缓存、后续操作重读、不丢其他 operation；既有故障注入测试保留并通过 |
| NEW-003（D） | online-voice-recovery-coordination.js：_runInRecoveryContext 记录祖先并检查 state.closed!==true；后代 settled 追加到所有祖先 childTails；新增 per-task waitDescendants()，settled 等待整棵后代子树排空后再释放 outstanding（防未 await 孙/曾孙与后续兄弟并发）；顶层 seq:1 避免嵌套 ID 冲突自锁；drain 后 closed=true 清 childTails/drainWaiters；脱离已关闭会话 ALS 残留上下文回落全局 recoveryTail；后代异常不毒化队列 |
| NEW-005 | 复核 coordinator.js 上一轮改动无新缺陷，本轮未修改 |
| 本轮新增问题 | 3 项均为本轮发现并已修复：FG-001 seq:0→1 修复顶层/嵌套 taskId 冲突自锁；FG-002 增加 waitDescendants() 修复深后代未排空；FG-003 测试夹具 throwOnce 与窗口重建模拟修正 |
| 新增测试 | tests/voice-p2-3-repair-008-final-gap-20270101.test.js 30 项（A=13、B=13、D=4），41,824 字节 / SHA256 CFF7FDBA0E6DBB773574E6699523536D0151B1B96B7C04A2C308E870BA5B66DA；30 passed / 0 failed / 0 skipped，exit 0；无 skip/弱化 |
| 回归结果 | 合并专项（005=15、006=25、007=26、gap=27、008=18、新=30）6 files / 141 passed，exit 0（merged-111-plus-30.log）；62 文件回归 exit 1：3 failed / 59 passed 文件，3 failed / 1319 passed 用例（1322），仍为 voice-engine-pages step=14、voice-openai-ui-wiring、voice-phase3-ui-wiring，本轮新增失败 0；37 文件 AI/Store/IPC exit 1：1 failed / 36 passed 文件，7 failed / 640 passed（647），全为既有 store-patch.test.js ABI 环境失败；store.test.js 23 failed / 3 passed（26） |
| ABI 证据 | Node v24.21.0，process.versions.modules=137；better-sqlite3 原生模块编译于 NODE_MODULE_VERSION 135；实测 new Database 抛 NODE_MODULE_VERSION 135 vs 137；new Store 返回 mode:error / driver:better-sqlite3 / initError 含同一 ABI 错误；脚本 abi-store-probe.js 与日志 abi-probe-after.log |
| 语法/快照/补丁 | node --check 4 文件全部 exit 0（index.html 不适用，由 VM 切片覆盖）；实施前快照 repair008-final-gap-before-20270101；实施后快照 repair008-final-gap-20270101/after-snapshot（9 文件前后 SHA256：main.js 308CEAD8…→897B469C…；coordination BFCF25B4…→B8457A6D…；startup-recovery C645E123…→0753F94E…；index.html F79D70A2…→0BE52F3A…；新测试 CFF7FDBA…；preload/operation/coordinator/repair-008.test 未变）；补丁 repair-008-final-gap.patch 68,449 字节 / 1,342 行 / SHA256 832D8A4241B22216783A5DD13566710E9AFBEA19063F93F4AC4614AE44E8D76D |
| 正式报告目录/上一轮 | 正式目录 C:/AgentHubData/collaboration/reports/full/（C:/AgentData 不存在）；上一轮 0012 报告 28,468 字节 / SHA256 7747AA6B…2EC3C5 / 244 行；上一轮补丁 repair008.patch 83,396 字节 / 1,694 行 / SHA256 5EF7524A…F10421 |
| 尚存问题 | 无 P0/P1 新增；P2：gate=failed && diagnostic.retryable=true 组合当前仍放行显式重试（既有语义，Renderer 仍安全展示，记录待复核裁定）；P3：真实 Electron 实机/second-instance/activate、真实 kill -9/断电、真实收费 API、真实 OS keytar 凭据、多窗口并发、全仓库全量测试均 UNVERIFIED；JSON 模式无跨进程原子保证；WorkBuddy 第二轮审核原文缺失 |
| 边界 | 未执行任何 Git 写操作（HEAD a0f9d3adea4a26de1ac5ecf5a3b37610251d2a87 未变）；未调用 M4/其他子 Agent；未读取/输出/复制真实 API Key/keytar/OS 凭据；未调用真实收费 TTS/Realtime/AI；未恢复旧 OpenAI/ElevenLabs TTS；未修改 GPT 文本 Provider/XTTS-v2/无关功能；未删除已有测试或历史报告；未创建 projects/ROKIT/；未宣布 P2-3 关闭 |
| 最终状态 | **Repair 008 最终缺口核查与定点补强已完成；具备进入最终独立复核条件（限代码/离线测试层面）；不宣布 P2-3 关闭，立即停止，不自动接续历史任务** |


---

## 2027-01-01T09:46:27.558Z · ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-REPAIR-008-FINAL-ACCEPTANCE-GAP-RECHECK-002（FreeCode 执行）
- 任务状态：已完成并停止；不宣布 P2-3 关闭，不启动 Repair009，不自动接续历史任务。
- 报告：`collaboration/reports/full/REPORT-rokit-online-voice-p2-3-repair-008-final-acceptance-gap-recheck-002--ARC-COLLAB-20270101-0014.md`（ARC-COLLAB-20270101-0014）；REPORT-INDEX 83 → 84；交付目录 `artifacts/repair-008-final-acceptance-gap-recheck-002/`。
- 问题 A（已修复）：`electron/voice/online-voice-startup-recovery.js` 新增 normalizeGate；failed/非法 gate 一律拒绝显式重试，移除 `diagnostic.retryable=true` 绕过；非法/缺失 gate fail-closed 为 `startup_recovery_invalid_gate`；degraded 仍为可显式重试的权威 gate；main.js/index.html 未改（现有 Renderer 规则一致）。
- 问题 B（已修复）：`electron/voice/online-voice-recovery-coordination.js` 为任务创建带 `active` 的上下文；settled（等待后代子树排空后）置 `active=false`；仅 `current.active !== false && state.closed !== true` 可重入，否则回退全局 `recoveryTail` 排队。
- 修复前后探针：`startedWhileS2Active=true` → `false`；最终事件 `P-start,S1-start,S1-end,S2-start,detached-fire,detached-start,detached-end,S2-end,P-end` → `P-start,S1-start,S1-end,S2-start,detached-fire,S2-end,P-end,detached-start,detached-end`。
- 新增测试：`tests/voice-p2-3-repair-008-final-acceptance-gap-recheck-002.test.js` 14 项（A=8、B=6），14 passed / 0 failed / 0 skipped，exit 0；真实生产模块 + main.js/index.html 源码切片 VM（非 Electron 实机）。
- 合并专项：7 files / 155 passed，exit 0；53 个 voice 测试文件回归：3 failed / 50 passed 文件，3 failed / 1084 passed（1087），3 项失败与既有基线一致，无新增失败。
- 语法：4 文件 `node --check` 全部 exit 0。
- 快照/补丁：after `online-voice-startup-recovery.js` CC40A48B1EA9F20339670FDC7AF4EBEAA86CE3FC98B84DB17CDAFC9F541CAF40；`online-voice-recovery-coordination.js` DC82B92EC72722F87FFD9997EEE947DDCC8D96006673F6B0BAAA98B56FE1D568；main.js 897B469C…40A8 未变；index.html 0BE52F3A…D72A 未变；patch 15,032 字节 / 143 行 / SHA256 F90D2A0178C4FCFFFF2F3CBE22DA03E40F95E27395135BBF9FA701753E07D968。
- 未验证/残余风险：真实 Electron/Chromium、真实 IPC/keytar/OS 凭据、真实网络/收费 API、真实 kill/断电、多窗口并发、ABI/store 相关测试、全仓库全量测试均未验证；ABI 环境问题（Node modules=137 vs better-sqlite3 135）仍在；顶层主动等待旧上下文延迟回调可能构造依赖死锁，本轮未改。
- 边界：无 Git 写操作（HEAD a0f9d3adea4a26de1ac5ecf5a3b37610251d2a87 未变）；未读取/输出真实凭据；未调用真实收费 API；未调用 M4；仅修改上述 2 个文件。

---

## 2027-01-01T12:30:00.000Z · ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-FINAL-SOURCE-AUDIT-003（FreeCode 只读独立审核）
- 任务状态：已完成并停止；只读审核，未修改生产代码/测试/配置；不宣布 P2-3 关闭，不启动 Repair009，不自动接续历史任务。
- 报告：`collaboration/reports/full/REPORT-rokit-online-voice-p2-3-final-source-audit-003--ARC-COLLAB-20270101-0015.md`（ARC-COLLAB-20270101-0015，49,684 字节 / 289 行，SHA256 `3453FD36E47733929B16E057E6CBB67ADFA65B34614B83BCFD7C77D843B01EA9`）；REPORT-INDEX 84 → 85；未创建 projects/ROKIT/。
- 源码基线：Git HEAD `a0f9d3adea4a26de1ac5ecf5a3b37610251d2a87` 未变；operation.js `3F24C980…2B05`、coordination.js `DC82B92E…D568`、startup-recovery.js `CC40A48B…CAF40`、operation-storage.js `EBA9F884…283A`、main.js `897B469C…40A8`、preload.js `D90B81DC…6E66`、index.html `0BE52F3A…D72A`、service.js `A4EDC162…C1D5`、coordinator.js `60E24CC5…74A7`、registry.js `2FD3AD9E…DF71`、store.js `D6E71D27…F1E1`、online-tts-service.js `FA2AEBF0…9036`。
- 测试事实：12 个 `tests/voice-p2-3-*.test.js` 真实执行 exit 0，12 files passed / 369 tests passed (369)；10 个生产 JS 文件 `node --check` exit 0；临时只读探针确认 P1/P2/P2b/P3/P4/P5。
- 问题 A：新控制器 normalizeGate/getDiagnostic/retryPending 符合要求（failed/invalid 一律拒绝、diagnostic.retryable 无绕过、非法/缺失 gate fail-closed）；但旧 `voice-online:credential-recover-replace`（main.js 8582-8602）与旧 voice 凭据 IPC 无 startupRecoveryGate 且无 isTrustedSender，`ai-credential:recover-operation` 无启动门禁，preload 均暴露 → 整体 PARTIAL，N-A P1。
- 问题 B：协调模块后代子树排空、context.active 关闭、延迟回调失重入资格、无兄弟并发/毒化/清理、seq:1 均正确（主缺陷 PASS）；残余构造性依赖死锁已用探针复现（顶层 await 旧上下文延迟回调重入，500ms 超时）→ N-B P2。
- 新发现：N1 `_readStoredState` 第 217 行静默丢弃缺 operationId/providerId 的对象记录（探针 listPendingReplacements 返回 ok:true scanned:1，隐藏 2 条）→ P2；N2 `_terminateUnlocked` 在 delete 成功或 revoke credential_deleted 后 Registry getCredential 抛错时 fail-open 返回 terminated/credentialDeleted:true → P2；N3 `markVerificationFailure` 吞 CAS 持久化失败、`_recoverOrphanPrepared` 不确定态写入未检查非冲突失败 → P3；手动 `recoverOperation` 不检查 replace 协调目标 → P3 待定级残余风险。
- 历史映射：ISS-001..009（候选，编号对应关系未核实，附件 Pasted text.txt 未找到）、NEW-001..005、FG-001..003、Recheck 002 A（PARTIAL）/B（PASS+残余）均逐项列出代码位置、状态、测试边界。
- 未验证/限制：真实 Electron/Chromium 实机、真实 IPC/keytar/OS 凭据、真实网络/收费 API、真实 kill/断电、多窗口、better-sqlite3 ABI 相关测试、全仓库全量测试均未执行；Node modules 137 vs better-sqlite3 135 不匹配如实记录；附件缺失。
- 边界：无 Git 写操作；未读取/输出真实凭据；未调用真实收费 API；未调用 M4/子 Agent；仅追加本报告/REPORT-INDEX/checkpoint。

---

## 2027-01-01T21:00:00+08:00 · ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-CONSOLIDATED-REPAIR-009（FreeCode 执行）
- 任务状态：已完成并停止；不宣布 P2-3 关闭，不启动 Repair010，不自动接续历史任务。
- 报告：`collaboration/reports/full/REPORT-rokit-online-voice-p2-3-consolidated-repair-009--ARC-COLLAB-20270101-0016.md`（ARC-COLLAB-20270101-0016）；REPORT-INDEX 85 → 86；交付目录 `artifacts/repair-009/`（before/after 快照、repair-009.patch 90,822 B / 1,768 行 / 10 文件 / 26 hunks / SHA256 792ae1015b24dc91c26bffaad007b029e12a40b7b3ab30557b3c5b64988ae26d、logs、新测试副本、MANIFEST.json）。
- N-A（P1，已修复）：main.js 集中 `_onlineRawIpc/_onlineTrustedIpcSender/_onlineStartupGateValue/_onlineIpcChannelCategory/_onlineStartupGateDecision/_onlineIpcGuard` 包装 `_ipc.handle`；read/recovery/write 通道分类，ready 全放行、degraded 仅 read+recovery（write 拒绝 `startup_recovery_degraded`）、failed/pending/非法缺失/异常分别拒绝（`startup_recovery_failed`/`startup_recovery_pending`/`startup_recovery_gate_invalid`），诊断与 credential-recover-pending 由控制器自校验保留；service.js `registerIpc` 可选 `checkStartupGate`（trusted sender 后、handler 前，异常 fail-closed，未注入保持旧行为），main.js 注入 read 白名单其余拒绝；N-A-01～06 通过。
- N1（P2，已修复）：`_readStoredState` 对非对象/缺 operationId/providerId/key 不匹配/重复 ID 返回 `{ok:false,operations:{},reasonCode:operation_state_corrupt,retryable:true}`，不写缓存、不改原始数据、不清空正常记录；N1-01/02 通过。
- N2（P2，已修复）：`_terminateUnlocked` 新增 `verifyCredentialGone()`，无 getCredential/抛错/非对象/status 非法→`registry_unavailable`（retryable），null/deleted→confirmed，其他 status→`credential_not_deleted`（waiting+retryable）；统一用于 revoke credential_deleted、delete credential_deleted 与 delete 后确认，不反向回滚，恢复可读后重试前向收敛；N2-01～03 通过。
- N3（P3，已修复）：`markVerificationFailure` 与 `_recoverOrphanPrepared` 检查所有持久化返回值，区分 CAS 冲突（operation_state_changed/conflict）与非冲突失败（显式 persistFailed/retryable/causeReasonCode，不推进状态机、不吞异常、可重试无重复副作用）；N3-01～03 通过。
- 手动 recoverOperation × replace 协调（确认缺陷 + 最小修复）：coordinator.js recoverOperationImpl 在副作用前调用 collectReplaceCoordinationTargets；非 ok/异常与命中 target 均返回 publicError 并带 operationId/deferred:true/waiting:true（命中为 replace_recovery_pending）；3 项测试通过。
- 问题 B 死锁边界（保留队列语义 + 记录 API 限制 + 诊断/测试）：coordination.js 既有后代排空/active 关闭/延迟回调失重入资格/兄弟串行/异常不毒化/清理保持；新增契约注释、recoveryDiagnostics 计数与 getRecoveryMutexDiagnostics 导出；顶层 await 旧上下文延迟回调重入的构造性死锁未消除（选择任务允许的记录限制方案，避免改变互斥契约引入新死锁/绕过队列），B-01/B-02 确定性 setImmediate barrier 测试通过。
- 测试事实：新专项 tests/voice-p2-3-consolidated-repair-009.test.js 19 项（N-A 6、N1 2、N2 3、N3 3、手动协调 3、B 2）；run1 12 passed/7 failed exit 1、run2 18 passed/1 failed exit 1（N3-03 冲突状态模拟为终态 config_saved，改为非终态 created 并保留断言强度）、run3 19 passed/0 failed exit 0；完整 tests/voice-p2-3 13 files / 388 tests passed（388），exit 0（基线 12 files/369 + 新增 19）；4 个旧 VM 夹具仅补 gate/mainWindow/trusted sender 事件，未弱化断言；node --check 10 文件全部 exit 0。
- 快照/哈希：before 快照 repair-009-before 与 artifacts/repair-009/before；源码修改后 SHA256：main.js 6746577121fd47a4f3445d10d074e8d96f3bade267a5a94dd9bda3a90bebe85a、service.js 340d9059f2ea79c2652353a7c9499f5007ecaa2556de8088e30815d5e3c41c48、coordinator.js da16e5f359e834575331e2b4a7c352289defceb712c55364ac2a40ccb58e9d16、online-voice-operation.js 74273fec0d62b5feca8243b4d5f48b50dd4c0a4bf5bf4cdea0b7ed4fe32acac0、online-voice-recovery-coordination.js 213e1659e807323bf9899e3fb110b21c1334b5d751282b24485b83b202a690c7；新测试 a1d462a38dcf53765b91262e23bf952c8efc0683454c1bfd50641342303c6ded；index.html/preload/store/registry/startup-recovery/operation-storage/online-tts-service 与 0015 基线一致未改。
- 数据中心校验：只读 check-datacenter.mjs exit 1，错误 1745 / 告警 830（既有 migration/历史索引问题，未处理、未称通过）；日志 artifacts/repair-009/logs/check-datacenter.log。
- 未验证项/限制：真实 Electron/Chromium 实机、真实 IPC/preload、真实 keytar/OS 凭据、真实在线/收费 API、真实 kill/断电、多窗口并发、全仓库全量测试、better-sqlite3 ABI 相关测试（Node modules 137 vs ABI 135）均为 R 类未执行；附件 Pasted text.txt 未找到，ISS-006-REV-001..009 原始定义未核实、不编造。
- 边界：未执行任何 Git 写操作（HEAD a0f9d3adea4a26de1ac5ecf5a3b37610251d2a87 未变）；未调用 M4/其他子 Agent/独立会话/后台任务；未读取/输出/复制真实 API Key/keytar/OS 凭据；未调用真实收费 API；未修改 GPT 文本 Provider/旧 OpenAI-ElevenLabs TTS/无关模块；未删除或弱化既有断言；未创建 projects/ROKIT/；未宣布 P2-3 关闭。
- 下一步：立即停止，等待 ChatGPT 独立复审与用户决定，不自动接续历史任务。

---

## 2027-01-02T15:20:00+08:00 · ROKIT-MINIMAX-CODE-PROJECT-ONBOARDING-001（Minimax Code 只读接手与熟悉）

- 任务状态：第一阶段（熟悉项目、建立完整认知）已完成并停止；**未修改任何业务代码**；不自动接续历史任务。
- 报告：`collaboration/reports/full/REPORT-rokit-minimax-code-project-onboarding-001--ARC-COLLAB-20270102-0001.md`（ARC-COLLAB-20270102-0001）；`REPORT-INDEX.json` 86 → 87 唯一追加；未创建 `projects/ROKIT/`。
- 交付内容：整体架构 / AI 文字生成链路 / 在线 AI 语音链路 / MiniMax 中国区凭据保存-登记-读取-复用流程 / Repair002 当前实现核查 / 8 项阻碍问题（K1–K8）/ 5 项最小改动建议（M1–M5）/ 实施步骤与测试方案 / 7 项待用户授权（U1–U7）。
- 关键结论（静态证据，**未实机复现**）：① 自动凭据登记仅覆盖 `minimax-cn`（`index.html:4146-4147`），其余 14 家文本供应商保存 Key 后不产生 AI 凭据；② 语音能力账户类型仅允许 `payg/subscription`，文本允许 `unknown`（`capability-catalog.js:337` vs `307`），`unknown` 触发 `account_type_unconfirmed`；③ `auto-reuse` 要求同 issuer 唯一 active 候选，否则 `auto_reuse_ambiguous` 且不回退 legacy（`resolver.js:396-425`）；④ 自动登记仅在保存/测试 API 配置时触发（`index.html:6578,7063`），老用户不重存即无凭据；⑤ AI 凭据管理与统一凭据面板均 `display:none`（`index.html:2657,2698`），用户无手动登记/修正入口；⑥ 语音页要求手工选择账户类型（`index.html:13732-13790`），与「界面简单」长期原则冲突；⑦ 历史 Repair 005–009 与 Phase 2/3 全部为离线 Mock，**从未做真实 TTS 验证**。
- 历史任务核查：五个点名任务在 `C:\AgentHubData` **无同名正式归档报告**，仅仓库内有测试文件与 `artifacts/`；`ROKIT-ONLINE-VOICE-MINIMAX-CREDENTIAL-DIAGNOSIS-001` 的结论已被后续修复推翻；其余四个任务在当前代码中成立。
- 边界：未执行任何 Git 写操作；未读取/输出真实 API Key、keytar、OS 凭据、`.env.local`、生产 DB；未调用真实收费 API/TTS；未启动 Electron 实机；未运行测试套件；**未调用 M4**（`AGENTS.md` 记录停用中），仅使用 4 个只读调查子 Agent；未登记 MCode 的 AgentHub 身份（报告 `created_by` 使用描述性字符串，属 SPEC-01 偏离，已在报告内声明）。
- 待用户授权：U1 只读检查本机凭据注册表元数据；U2 确认供应商/账户类型/区域/凭据条数；U3 一次真实 TTS 最小调用；U4 第二阶段是否调用 M4；U5 是否登记 MCode 身份；U6 是否创建 `projects/ROKIT/`；U7 是否允许改动 `coordinator.js` 迁移幂等键。
- 最终状态：**第一阶段完成并停止，等待用户决定第二阶段。**

---

## 2027-01-02T15:32:00+08:00 · ROKIT-ONLINE-VOICE-MULTI-PROVIDER-IMPLEMENTATION-001（在线 AI 语音多供应商全面接通 · 第二阶段）

- 任务状态：第二阶段（实施 + 统一集成 + 两轮独立审查 + 归档）已完成并停止；**未执行任何真实 API 调用**；不自动接续历史任务。
- 归档：报告 `collaboration/reports/full/REPORT-rokit-online-voice-multi-provider-implementation-001--ARC-COLLAB-20270102-0002.md`；审查记录 `collaboration/reviews/REVIEW-rokit-online-voice-multi-provider-implementation-001--ARC-COLLAB-20270102-0003.md`；`REPORT-INDEX.json` 87 → 88 唯一追加；未创建 `projects/ROKIT/`。
- 实施：在线语音引擎 **12 → 15**（新增 `siliconflow-global` / `bigmodel` / `tencent-tokenhub`）；能力目录 49 → 51、Pilot 16 → 19；**发现并修复真实集成缺口**——`online-tts-service.js` 的 `listOnlineEngines()` 是硬编码 12 项清单，三家新供应商原本不会出现在运行时与 UI；修复后 `diag.ok === true`、runtime = catalog = manifest = 15。新增 `electron/ai/voice-auto-reuse.js`、IPC `ai-credential:auto-reuse-voice`、preload 通道与 `index.html` 可见「语音模型」下拉（只写 `modelId`）。
- 关键结论：可自动复用 **10 家**；不可自动复用 **5 家**（`aliyun-qwen` / `aliyun-cosyvoice` = `voice_requires_workspace`，`aliyun-minimax` = 非 pilot，`volc-doubao` = `no_voice_capability_for_issuer`，`siliconflow-global` = `llm_capability_not_registered`）；账户类型绝不猜测；产品范围扩展不改写既有 `accountType` / `region`；阿里云 MiniMax 目录区域 `cn` → `cn-beijing`（官方依据核实后修复）。
- 测试：最终完整回归 **suite8 = 1452 套件 / 5897 用例，5820 通过 / 73 失败 / 4 pending**；既有基线 67 断言 + `render-flow` 套件加载错误；并行抖动 6 断言（suite7 与 suite8 抖动文件集合不同，两次抖动文件均逐个串行复测通过）；**本任务新增真实失败 0 项**。归档前定向复验 22 文件 87 套件 / 380 用例全通过；审查 F1 注释修正后 12 文件 59 套件 / 240 用例全通过。
- 独立审查：两轮 `verifier` 子任务，结论均 **PASS WITH FINDINGS**，无 Critical / 无 Major。第一轮 M1–M4、O4 已修；第二轮 F1（`online-tts-service.js` 头注释 12/11 → 15/14）已修，但**该修复未再经独立复核**。
- 文字链路保护：`electron/llm.js` 未改（mtime 2027-01-01 21:32:51，SHA256 `ACBCE77308BF1CA91F0B5B952058CEEF28E54D22DF22D65AC6A9AD968E5216C3`）；`electron/main.js` 未改；5 个文字链路测试全绿；首页 `sendChatMsg` 未改。
- 未验证项：15 家**全部**缺少真实 Key / 真实调用验证；字幕配音、批量配音、重新配音、视频合成链路未做端到端验证；真实 UI 未实机点测。
- 边界：未执行任何 Git 写操作；未读取 / 输出真实 API Key、keytar、OS 凭据、生产 DB；未调用真实收费 API；未删除或弱化既有断言；未创建 `projects/ROKIT/`；M4 角色由内置 `worker` / `explore` 子任务承担（OpenCode 的 M4 定义文件无法在本运行时加载）。
- 待用户确认：O2（源绑定 `reusable=false` 在 `autoReuse=true` 时被放宽，是否为已批准语义）；A1 真实 API 调用授权；U1 只读检查凭据注册表元数据；U2 确认文本供应商 / 账户类型 / 区域 / 凭据条数；U5 是否登记 MCode 的 AgentHub 身份；U6 是否创建 `projects/ROKIT/`；U7 是否允许改 `coordinator.js` 迁移幂等键；D1 早前审查 Minor m1 / m3 与「可见账户类型下拉」是否处理。
- 最终状态：**第二阶段完成并停止，等待用户决定真实接通验证与上述授权项。**

---

## 2027-01-02T16:05:00+08:00 · ROKIT-ONLINE-VOICE-REAL-CALL-ATTEMPT-001（授权 1 家真实 TTS 最小调用 · 被环境网络阻断）

- 授权：用户授权「1 家真实 TTS 最小调用」；供应商 `minimax-native-cn`；账户类型由用户确认为 **M Plan 订阅（subscription）**。
- 真实生产路径（Electron + 真实 `.userdata` + 真实注册表 + keytar）只读探针：存储 sqlite/OK；AI 服务 initialize ok、Resolver open；遗留 `llm-api-key` **存在**（文本供应商 `minimax-cn`，模型 `MiniMax-M3.1-flash`）；AI 凭据注册表 **0 条**；15 家语音引擎全部 `no-api-key`；无已保存语音配置。
- 准备步骤（**已写入生产库**）：`autoReuseVoice({accountTypeHint:"subscription"})` → `reused=true / action=adopted`，新增凭据 `cred_2451ba66db07e9b30ae54c85`（issuer `minimax-cn`、region `cn`、accountType `subscription`），绑定 `tts:minimax-native-cn.content` 与 `tts:minimax-native-cn-ws.content`；两者状态变为 `ready=true`（credential `active` / scope `matched` / verification `unverified`）。
- 真实调用结果：**失败关闭，零请求、零费用、零音频**。`generateLegacy` 在 15 ms 内返回 `invalid_request` / `Blocked untrusted or private destination address: resolved private ip`（生产 SSRF 守卫）。
- 根因：**本机无真实互联网出网**（`Test-NetConnection 1.1.1.1:443 = False`，无代理环境变量），且默认 DNS 被沙箱拦截到私有地址（`api.minimaxi.com → 127.98.2.231`、`example.com → 127.98.2.235`）；公网 DNS 可解析真实地址（CNAME `openplatform-api.xaminim.com` → `139.196.165.158` 等）。守卫拒绝向私有地址发包是正确行为；**未绕过**（绕过只会打到沙箱拦截器，构成伪造验证）。
- 更正：`ARC-COLLAB-20270102-0002` §5.2「本机无真实凭据」实为**空内存后端**探针，只证明判定逻辑，不代表本机真实状态；§8「15/15 未做真实调用验证」仍成立。
- 归档：`collaboration/reports/full/REPORT-rokit-online-voice-real-call-attempt-001--ARC-COLLAB-20270102-0004.md`；`REPORT-INDEX.json` 88 → 89。
- 边界：未读取 / 输出 / 记录任何密钥明文；未绕过任何安全策略；未修改 `electron/llm.js` 与首页文字链路；未执行 Git 写操作；真实调用**未完成**。
- 待用户决定：R1 是否保留本次创建的凭据（回滚需显式授权）；R2 在具备真实出网的环境完成验证；R3 是否需要「真实网络一键验证脚本 + 判定标准」。
- 最终状态：**授权已尝试但无法在本环境行使；真实接通仍未验证；等待用户决定 R1 / R2 / R3。**

---

## 2027-01-02T16:00:00+08:00 · ROKIT-ONLINE-VOICE-REAL-CALL-ATTEMPT-001 · 用户决定（保留凭据）

- 用户决定：**保留**本次自动复用创建的凭据 `cred_2451ba66db07e9b30ae54c85`（issuer `minimax-cn`、region `cn`、accountType `subscription`），使其在具备真实出网的环境可直接使用；**未执行任何删除 / 回滚**。
- 复核（只读元数据）：注册表仍为 1 条 active 凭据；`minimax-native-cn` 与 `minimax-native-cn-ws` 保持 `ready=true`（credential `active` / scope `matched` / verification `unverified`），其余 13 家仍 `no-api-key`。
- 副作用范围：`.userdata` 内仅 `ai-launch-master.db` 发生变更；**未产生音频文件、未写入语音供应商配置文件、无任何 API 请求与费用**。
- 未完成：真实 `/v1/t2a_v2` 调用仍未验证（本机无真实出网，DNS 被沙箱拦截到私有地址，生产 SSRF 守卫失败关闭）；未产出「真实网络一键验证脚本」（用户未选择该项）。
