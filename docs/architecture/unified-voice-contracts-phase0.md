# Rokit 统一语音系统 · Phase 0 技术契约与回归基线

> 任务：`ROKIT-UNIFIED-VOICE-PHASE0-CONTRACT-BASELINE-001`  
> 设计依据：`ARC-COLLAB-20261227-0026`（Rokit 统一语音系统架构设计报告）  
> 日期：2026-12-27  
> 范围：只建立最小必要契约、纯函数、契约测试与现有语音回归基线；不实现 Provider/Bridge、不修改现有语音核心、IPC、preload、Renderer 或 UI，不接入任何在线供应商。

---

## 1. 代码位置

| 文件 | 作用 |
|---|---|
| `ai-launch-master/electron/voice/contracts.js` | 版本、工作流、能力、内容配音请求/音频结果、Provider/Adapter/Session 结构、Realtime 配置/事件/状态校验（纯函数） |
| `ai-launch-master/electron/voice/errors.js` | 统一错误码、可重试默认值、错误构造与安全序列化、HTTP/厂商错误映射、异常分类、已出音频后的部分失败处理 |
| `ai-launch-master/electron/voice/runtime.js` | 重试决策 `decideRetry`、超时/取消辅助 `withTimeoutAndSignal` |
| `ai-launch-master/tests/helpers/voice-contract-mocks.js` | 仅测试用 Mock Provider/Adapter/Session，无网络、无 SDK |
| `ai-launch-master/tests/voice-contracts.test.js` | Provider、能力、内容请求、音频结果、Realtime 边界与工作流隔离测试 |
| `ai-launch-master/tests/voice-errors-runtime.test.js` | 错误映射、重试、超时、取消、部分音频失败测试 |

以上模块均为 CommonJS 纯逻辑，不读写文件、不访问网络、不读取密钥，也未接入 `main.js` / `preload.js` / `index.html`。

---

## 2. 两套工作流边界

统一语音不是单一 TTS 接口，而是两套独立工作流共用基础契约（能力、错误、音频结果、认证与传输策略）：

### 2.1 内容配音（`workflow = contentTts`）

```text
ContentTtsRequest → Provider ContentAdapter.synthesize() → VoiceAudioResult
   → 字幕时间轴 → 混音/成品视频（沿用现有 caption-burn 流程）
```

- 请求结构：`ContentTtsRequest`（`providerId/modelId/voiceId/text` 必填，格式、采样率、指令、SSML、时间戳、AbortSignal、meta 可选）。
- 结果结构：`VoiceAudioResult`（`status='complete'`，音频来源为受控引用/小 buffer/外部 URL/流，附时间戳与用量）。
- 失败通过抛出 `VoiceError` 表达，不返回“伪 complete”。
- 与现有配音链路的兼容桥 `LegacyVoiceBridge` **本阶段未实现**，留待 Phase 1。

### 2.2 Realtime（`workflow = realtimeConversation`）

```text
RealtimeSessionConfig → Provider RealtimeAdapter.createSession() → RealtimeSession
   ← 事件：session.ready / 输入语音 / 音频输出 / 打断 / 工具调用 / error / closed
```

- 配置字段：`providerId/modelId/voiceId/transport('webrtc'|'websocket')` 必填，`instructions/tools/audio` 可选。
- 会话方法：`connect / close / interrupt / on / off`；状态机见 §6。
- Realtime 不接收 `ContentTtsRequest`，内容配音也不接收 Realtime 配置字段；两组校验器互相拒绝对方字段。
- `streaming: 'ws' | 'bidi'` 的流式 TTS **不等于** `realtimeConversation: true`。

### 2.3 分离规则

- 能力检查按 `workflow` 分别要求 `contentTts` 或 `realtimeConversation`。
- 内容配音的 `VoiceAudioResult` 不能通过 Realtime 事件校验；Realtime 事件也不能通过音频结果校验。
- 两者共享：错误模型、凭据独立原则（沿用 `secrets.js` 槽位思路，本阶段未新增凭据）、能力描述、传输/重试策略（Phase 1+ 使用）。

---

## 3. Provider / Model 契约

`validateProvider(provider)` / `assertValidProvider(provider)` 校验以下最小静态结构：

```js
{
  contractVersion: '1.0.0',
  id: 'lowercase-kebab-id',
  displayName: '...',
  authModes: ['api-key' /* 非空字符串数组 */],
  capabilities: { /* 见 §4，可为部分字段，缺省按不支持处理 */ },
  models: [{
    modelId: '...', displayName: '...',
    lifecycle: 'current' | 'preview' | 'legacy' | 'deprecated' | 'experimental',
    capabilities: { /* 可选，只能收窄 Provider 能力 */ }
  }],
  probe?: async () => ({ ok: boolean }),
  createContentAdapter?: () => ContentAdapter,   // capabilities.contentTts === true 时必填
  createRealtimeAdapter?: () => RealtimeAdapter  // capabilities.realtimeConversation === true 时必填
}
```

- 至少启用一个工作流，且至少声明一个模型；`modelId` 不得重复。
- `ContentAdapter`：`{ synthesize(request, ctx) => Promise<VoiceAudioResult> }`；`ctx` 可带 `signal`。
- `RealtimeAdapter`：`{ createSession(config) => RealtimeSession }`。
- 本阶段不注册任何真实 Provider，不创建 `LocalXttsProvider`。

---

## 4. 能力模型与检查规则

`resolveCapabilities(providerCaps, modelCaps, voiceCaps)` 返回 **provider ∩ model ∩ voice** 的冻结对象，各层只能收窄：

| 字段 | 类型 / 缺省 | 交集规则 |
|---|---|---|
| `contentTts` | boolean / `false` | 全部为 true 才为 true |
| `realtimeConversation` | boolean / `false` | 全部为 true 才为 true |
| `formats` | string[] / `[]`，值域 `wav,pcm,mp3,opus,flac,aac,mulaw,alaw` | 逐层取交集（大小写不敏感） |
| `sampleRates` | 正整数[] / `[]` | 逐层取交集 |
| `streaming` | `none\|http-stream\|sse\|ws\|bidi` / `none` | 层间不一致则为 `none` |
| `timestamps` | `none\|sentence\|word` / `none` | 取较低等级 |
| `ssml / markdownFilter / rateControl / pitchControl / voiceClone / voiceDesign / multiSpeaker / asyncJobs / cancel / languageHints / voiceExpiry` | boolean / `false` | 全部为 true 才为 true |
| `maxCharsPerRequest / maxAudioDurationMs / rpm / concurrency` | 正数或 `null` / `null` | 两边非空取较小值 |

`checkCapabilityRequirements(caps, requirements)` 支持需求：`workflow`、所有布尔能力、`format`、`sampleRate`、`streaming`、`timestamps`、`maxChars`、`maxAudioDurationMs`；返回 `{ ok, missing: [{ capability, required, actual }] }`。  
`assertCapabilityRequirements` 失败时抛出 `unsupported_capability`（`retryable=false`，附 `missing`）。  
`streaming: 'bidi'` 满足 `ws` 需求；反向不成立；需求 `none` 始终满足。

---

## 5. 内容配音请求与音频结果

### 5.1 ContentTtsRequest

```js
{
  workflow?: 'contentTts',      // 必须为 contentTts（缺省时归一化补上）
  providerId, modelId, voiceId,  // 非空字符串，必填
  text,                          // 非空字符串（trim 后非空），必填
  format?: 'wav' (默认) ...,
  sampleRate?: 正整数,
  language?: string, instruction?: string, style?: object,
  ssml?: boolean (默认 false),
  rate?: 正数, pitch?: 有限数, volume?: 非负数,
  timestamps?: 'none'(默认) | 'sentence' | 'word',
  signal?: AbortSignal-like ({ aborted: boolean }),
  meta?: { [key: string]: string }
}
```

- 严格字段白名单：未知字段（如 `session`、`events`、`transport`）直接判为无效。
- `validateContentTtsRequest` 返回 `{ ok, errors, value }`；`assertContentTtsRequest` 抛 `invalid_request`（`stage='validate'`，附 `errors`）。

### 5.2 VoiceAudioResult

```js
{
  status: 'complete',
  providerId, modelId, voiceId,
  audio: {
    kind: 'file' | 'buffer' | 'external-url' | 'stream',
    mime: 'audio/*', format: 'wav' | ..., sampleRate: 正整数, channels: 正整数,
    durationMs?: 正数, checksum?: string, container?: string, codec?: string,
    // kind=file:         audioRef? | path?（至少一个，优先 audioRef 受控引用）
    // kind=buffer:       buffer: Buffer/Uint8Array，>0 且 <= 25MB（仅小文件兼容路径）
    // kind=external-url: url: http(s) URL，可选 expiresAt(ISO)；主进程必须立即下载，不得当长期资产
    // kind=stream:       stream: object | streamRef: string；由主进程落盘，不逐块 IPC
  },
  timestamps?: [{ text, startMs, endMs, kind: 'sentence' | 'word' }], // endMs >= startMs
  usage?: { [metric]: 非负数 },
  providerRequestId?: string,
  warnings?: string[]
}
```

- 每个结果只能有一种音频来源；file 结果不得携带 buffer/url/stream，反之亦然。
- `audioRef` 是不透明引用；`path` 仅主进程受控路径，Phase 0 不实现文件化系统。
- 校验失败由 `assertVoiceAudioResult` 抛 `protocol_error`（附 `errors`）。
- `MAX_INLINE_BUFFER_BYTES = 25 * 1024 * 1024`，与现有 `main.js` 配音 IPC 25MB 上限一致；本阶段未新增或修改该限制。

---

## 6. 统一错误、重试、取消与超时

### 6.1 错误码（`VOICE_ERROR_CODES`）

| code | 默认可重试 | 典型场景 |
|---|---|---|
| `auth_required` | 否 | 未配置该供应商的语音凭据 |
| `auth_failed` | 否 | 401/403、Key 无效、地域/Workspace 不匹配 |
| `quota_exhausted` | 否 | 配额用尽 |
| `billing_required` | 否 | 余额不足 |
| `rate_limited` | 是 | 429、厂商限流 |
| `invalid_request` | 否 | 参数/长度/格式错误 |
| `unsupported_capability` | 否 | 能力交集不满足 |
| `content_policy` | 否 | 内容审查拒绝 |
| `timeout` | 是 | 连接/TTFB/空闲/总超时 |
| `network_error` | 是 | DNS、连接重置、网络中断 |
| `server_error` | 是 | 5xx、服务端内部错误 |
| `cancelled` | 否 | 用户取消/AbortSignal |
| `partial_audio_failed` | 否 | 音频已开始输出后失败（不得当成功、不得自动重试） |
| `job_failed` | 否 | 异步任务失败/过期（是否重试由调用方按幂等性决定） |
| `provider_unavailable` | 否 | 适配器/服务不可用（Phase 0 补充） |
| `protocol_error` | 否 | 响应格式/流解析异常（Phase 0 补充） |

`createVoiceError(code, details)` 产出 `name='VoiceError'` 的错误，携带 `code, retryable, stage, providerId, providerStatus, providerCode, requestId, retryAfterMs, originalCode?(部分失败来源), errors?(校验明细), missing?(能力缺失)`。`toVoiceErrorJSON(err)` 仅输出安全字段，不包含 `cause`/密钥。

### 6.2 映射与分类

- `mapHttpStatus(status, opts)`：400/404/409/422→`invalid_request`；401/403→`auth_failed`；408→`timeout`；429→`rate_limited`；5xx→`server_error`；其他→`protocol_error`。
- `mapProviderError({ httpStatus, providerCode, vendorCodeMap, ... })`：先查 `vendorCodeMap`（供应商错误码→统一码），未命中再按 HTTP 状态；仅接受已定义错误码。
- `classifyThrownError(err, { signal, stage, providerId, hasAudio })`：`VoiceError` 原样保留；`AbortError`/signal.aborted→`cancelled`；ETIMEDOUT 等→`timeout`；ECONNREFUSED 等→`network_error`；其他→`protocol_error`。  
  **`hasAudio=true` 时，除 `cancelled` 外的失败统一转为 `partial_audio_failed`（`retryable=false`，记录 `originalCode`）。**

### 6.3 重试决策 `decideRetry({ error, attempt, maxAttempts=3, hasAudio })`

- `hasAudio=true` → 不重试（`audio-already-started`）；`cancelled` → 不重试；`partial_audio_failed` / 鉴权 / 参数 / 能力 / 内容策略 / 其他 `retryable!==true` → 不重试；`attempt >= maxAttempts` → 不重试（`max-attempts`）；否则可重试并返回 `retryAfterMs`（默认 0）。
- `attempt` 表示已经失败的尝试次数（1 = 首次失败）。

### 6.4 超时与取消 `withTimeoutAndSignal(work, { timeoutMs, signal, stage, providerId })`

- `work` 可为 Promise 或返回 Promise 的函数；超时抛 `timeout`，取消抛 `cancelled`，并清理计时器与 abort 监听。
- 调用方必须把同一个 `AbortSignal` 传入底层请求，才能真正中断网络/流；本辅助函数只保证上层及时拒绝与资源清理。
- 超时/取消后底层 promise 的迟到结果会被忽略。

---

## 7. Realtime 最小边界

- 状态：`idle → preparing → connecting → ready ↔ listening ↔ speaking → closing → closed`，任意阶段可进入 `error`；`closed` 为终态。
- 合法转移表见 `REALTIME_TRANSITIONS` / `isValidRealtimeTransition(from, to)`。
- 事件类型：`session.ready, session.closed, input.speech_started, input.speech_stopped, response.audio_delta, response.audio_done, response.transcript_delta, response.transcript_done, response.interrupted, tool_call, error`。
- 事件校验：`sessionId` 必填；`error` 必须使用统一错误码且带 `message`；`response.interrupted` 必须带 `itemId` 与 `playedMs`；`tool_call` 必须带 `callId` 与 `name`。
- 本阶段只定义接口、状态与事件校验；WebRTC/WebSocket、临时密钥、打断实现均在 Phase 4。

---

## 8. 与设计报告（ARC-COLLAB-20261227-0026）的差异记录

1. 报告 §4.4 / §13 使用了 TypeScript 风格草案；本阶段按现有项目 CommonJS + vitest 落地为 `electron/voice/contracts.js`、`errors.js`、`runtime.js`，未引入 TypeScript 构建或新依赖。
2. 报告 §7.2 错误表有 14 个码；本阶段补充 `provider_unavailable`、`protocol_error` 两个内部码，用于适配器缺失与响应/流格式异常，其余码与可重试语义一致。
3. 报告字段 `audio.container` 在 Phase 0 以 `audio.format` 为主校验字段（`container/codec` 仍作为可选元数据保留），避免格式字段重复。
4. 报告提到的 `LocalXttsProvider`、`LegacyVoiceBridge`、凭据/配置命名空间、真实 Provider 适配器均**未在本阶段实现**，符合阶段边界。
5. 当前代码 `voice-engine.js` 仍只有 `xtts-v2` 一个真实实现，`KIND_ONLINE` 保留但无在线引擎；与报告 §1 一致。本阶段未修改该文件及任何现有语音流程。
6. 仓库中 `tests/store.test.js` 的当前基线失败原因为 better-sqlite3 原生 ABI 不匹配（详见 §9），与报告记录一致；`voice-engine-ui.test.js` 实测为 70 条（历史记录写 71 条），以当前代码实测为准。

---

## 9. 测试与回归基线（实测日期 2026-12-27）

命令（在 `C:\workspace\rokit\ai-launch-master`）：

```powershell
npx vitest run tests/voice-contracts.test.js tests/voice-errors-runtime.test.js
```

### 9.1 Phase 0 新增契约测试

| 文件 | 通过 | 失败 |
|---|---:|---:|
| `tests/voice-contracts.test.js` | 36 | 0 |
| `tests/voice-errors-runtime.test.js` | 19 | 0 |
| **合计** | **55** | **0** |

### 9.2 现有语音系统回归基线（Phase 0 修改前实测，Phase 0 未触碰这些文件）

| 测试文件 | 通过 | 失败 | 备注 |
|---|---:|---:|---|
| `tests/voice-engine.test.js` | 15 | 0 | XTTS-v2 目录/探测/未实现本地引擎 |
| `tests/voice-engine-v1.20.10.test.js` | 30 | 0 | XTTS-v2 生成、探测与兼容 |
| `tests/voice-engine-local-availability.test.js` | 31 | 0 | 本地可用性检测 |
| `tests/voice-engine-selection-guard.test.js` | 20 | 0 | 方式/引擎选择守卫 |
| `tests/voice-engine-ui.test.js` | 70 | 0 | 语音引擎 UI 静态与逻辑 |
| `tests/voice-engine-pages.test.js` | 11 | 1 | 历史基线：`字幕编辑界面尚未实现` 占位断言 |
| `tests/voice-workflow-ux-detection.test.js` | 21 | 0 | 工作流 UX 与检测 |
| `tests/ai-demo-voice-flow.test.js` | 8 | 0 | AI 演示配音流程 |
| `tests/ai-voice-cleanup.test.js` | 12 | 0 | 临时语音清理 |
| `tests/xtts-xtts-v2-ref.test.js` | 18 | 0 | XTTS 参考音色 |
| `tests/voice-profiles.test.js` | 17 | 0 | 用户录音档案（未改存储语义） |
| `tests/caption-burn-voice-dir.test.js` | 6 | 0 | 配音 WAV 落盘与 FFmpeg 混音 |
| `tests/caption-save-final.test.js` | 11 | 0 | 字幕保存/成品 |
| `tests/legacy-tts-cleanup.test.js` | 10 | 0 | 旧 TTS 配置/槽位清理 |
| `tests/secrets.test.js` | 20 | 0 | 凭据槽位与清理 |
| `tests/secrets-ipc.test.js` | 32 | 0 | 凭据 IPC |
| `tests/store.test.js` | 3 | 23 | 历史基线：better-sqlite3 ABI 不匹配（NODE_MODULE_VERSION 135 vs 137） |
| `tests/caption-frozen-cut-drag.test.js` | 11 | 0 | 字幕时间轴拖拽 |
| `tests/caption-frozen-right-edge.test.js` | 12 | 0 | 字幕时间轴右边界 |
| `tests/caption-segment-drag.test.js` | 11 | 0 | 字幕段拖拽 |
| **合计（20 文件）** | **369** | **24** | 2 个文件存在既有失败，均非 Phase 0 引入 |

### 9.3 已知历史基线问题（未修复、未删除断言）

1. `tests/store.test.js`：23 条失败。根因是 `better-sqlite3` 原生模块按 NODE_MODULE_VERSION 135 编译，当前 Node 需要 137，`Store` 初始化进入 `mode='error'`（`initError` 指向 `better_sqlite3.node`）。属于环境依赖基线，本阶段未安装/重编译依赖。
2. `tests/voice-engine-pages.test.js`：1 条失败，`step=14` 期望页面仍含“字幕编辑界面尚未实现”占位文字，属于既有历史断言；本阶段未修改页面，不得删除该断言制造通过。

### 9.4 约束核对

- 未新增/修改 XTTS-v2 核心实现、`voice-profiles.js`、`main.js`、`preload.js`、`index.html`、`caption-burn.js`、`secrets.js`、`store.js`。
- 未实现 `LocalXttsProvider`、`LegacyVoiceBridge` 或任何在线供应商适配器。
- 未安装新依赖；未调用真实供应商 API；未读取/输出真实密钥；未执行 Git 写操作；未调用 M4；未创建 `projects/ROKIT/`。

---

## 10. Phase 1 建议入口

1. 以 `contracts.js` / `errors.js` / `runtime.js` 为唯一契约来源，在 `electron/voice/providers/local-xtts.js` 实现 `LocalXttsProvider`：**只包装/委托现有 `voice-engine.js`**，不搬迁 XTTS、不改成 `KIND_ONLINE`。
2. 在 `electron/voice/workflows/legacy-bridge.js` 实现 `LegacyVoiceBridge`：把 `VoiceAudioResult` 转为现有 `{ audio: base64, mime }`，保留 25MB 限制与旧 IPC 语义。
3. 为包装层补充契约测试（验证返回结果通过 `validateVoiceAudioResult`、旧路径结果与改造前一致），并重跑 §9 的 20 个回归文件，确保 369/24 基线不下降。
4. 不在 Phase 1 接入任何在线供应商或 Realtime；在线凭据、配置命名空间与供应商适配器在后续阶段按报告 §11 分阶段实施。
