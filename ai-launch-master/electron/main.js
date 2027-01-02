// Rokit · Electron 主进程（v1.5）
// v1.5 增量：
//   - 凭据：secrets（keytar）+ 明文 API Key 一次性迁移
//   - 主推队列：queue.schedule() 启动时跑一次
//   - 反馈：collectForWork + analyzeForWork
//   - 录制 / 视频：recorder + video IPC
//   - 推广渠道扩展：checkHealth + GitHub L1 直发
// v1.6 增量：
//   - YouTube 视频发布：走 YouTube Data API v3（resumable upload）而非浏览器
const { app, BrowserWindow, ipcMain, shell, Menu, session, desktopCapturer } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Store, onPubsChanged } = require('./store');
const { chatComplete, chatCompleteDetailed, setAiCredentialService } = require('./llm');
const { adapters } = require('./publishers');
const wechat = require('./wechat');
const oauth = require('./oauth');
const oauthNet = require('./oauth-net');
const logger = require('./logger');
const platformContext = require('./platform-context');
const paths = require('./paths');
const youtubePublisher = require('./youtube-publisher');

// v1.5 新增模块
const secrets = require('./secrets');
// v1.25（ROKIT-LEGACY-TTS-CLEANUP-001）：旧版独立在线 TTS 配置遗留清理
const legacyTtsCleanup = require('./legacy-tts-cleanup');
const queue = require('./queue');
const collector = require('./feedback-collector');
const analyzer = require('./feedback-analyzer');
const { registerFeedbackIpc } = require('./feedback-ipc');
const { registerWorksCrudIpc } = require('./works-crud-ipc');
const { registerWorksMainIpc } = require('./works-main-ipc');
const { registerPlanIpc } = require('./plan-ipc');
const { registerOauthIpc } = require('./oauth-ipc');
const { registerWechatCredentialsIpc } = require('./wechat-credentials-ipc');
// v1.29（ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001）：公众号凭据本机加密存储
//   主存 = Electron safeStorage（Windows DPAPI / macOS Keychain / Linux libsecret）
//   镜像 = keytar（只存密文 blob）
//   明文只在 Main 内解密，绝不跨 IPC 回传 Renderer。
const wechatCredentialStore = require('./wechat-credential-store');
// v1.30（ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001）：Rokit 账号体系接入。
//   账号令牌（Access / Refresh Token）只以 Electron safeStorage 密文存本机，
//   解密只在 Main 内进行；Renderer 拿不到任何凭据，只有「登录状态 / 账号信息」。
//   与公众号凭据（上面的 wechatCredentialStore）是**两个独立槽位**，语义不混淆。
const accountCredentialStore = require('./account-credential-store');
const accountSession = require('./account-session');
const { registerAccountIpc } = require('./account-ipc');
// v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：联网发布统一权限闸门。
//   实际代码里有 9 个独立的发布执行根，计划任务调度器还**直接调用**这些函数
//   （不经 IPC）⇒ 闸门必须挂在**函数级**入口，而不是只挂某个 IPC。
const publishPermission = require('./publish-permission');
const publishPermissionMap = require('./publish-permission-map');
// v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：发布成功统计事件链路。
//   · publishEventQueue    本地持久化事件队列（只存统计元数据，不存作品内容）
//   · publishEventEmitter  事件发射器（Main 内创建事件；用户 ID 由会话确定）
//   · publishEventReporter 异步上报器（批量上传 + 退避重试 + 补传）
const publishEventQueue = require('./publish-event-queue');
const publishEventEmitter = require('./publish-event-emitter');
const publishEventReporter = require('./publish-event-reporter');
// v1.33（ROKIT-STAGE6-MESSAGE-FEEDBACK-001）：消息通知中心与用户反馈。
//   · messageService 同步逻辑（拉取 → 写本地缓存 → 计算未读 → 通知 Renderer）
//   · messageIpc     IPC 通道注册（message:* / feedback:*）
//   ★ 复用阶段 3 的 accountSession 做认证请求，**不**另建 Token 管理机制。
const messageService = require('./message-service');
const { registerMessageIpc } = require('./message-ipc');
// v1.34（ROKIT-STAGE7-OPERATIONS-STATISTICS-MANAGEMENT-001）：统计授权与客户端版本。
//   · statConsent  统计授权状态（默认关闭；用户明确同意后启用）
//   · tagStats     标签使用事件上报（未授权 ⇒ 根本不���请求）
//   ★ 复用阶段 3 的 account-session，不新建账号认证体系。
const statConsent = require('./stat-consent');
const tagStats = require('./tag-stats');
const { registerStage7Ipc } = require('./stage7-ipc');
const { registerSecretsIpc } = require('./secrets-ipc');
const { registerSettingsIpc } = require('./settings-ipc');
const { registerLlmConfigIpc } = require('./llm-config-ipc');
const recorder = require('./recorder');
const video = require('./video');
const pubex = require('./publisher-extensions');

// v1.7：通用浏览器框架（内置 Session 持久化 + Publisher 适配器）
// 与现有的 pubWin 单实例 BrowserWindow（persist:pub）完全独立
// —— 老逻辑（11 个平台字符串脚本注入）继续走 pub:launch/submit，
// 新框架走 browser:* IPC，每个平台使用独立 persist:platform-{id}。
const { BrowserManager } = require('./browser/BrowserManager');
const { registerBrowserIpc } = require('./browser/browser-ipc');
const recorderControls = require('./recorder-controls');
const targetWindowActivate = require('./target-window-activate');
require('./browser/platforms'); // 把 BrowserTestPublisher 等注册到 PublisherRegistry

// v1.20.3：声音档案（用户录音 + 本地声音档案管理）
const voiceProfiles = require('./voice-profiles');
const voiceEngine = require('./voice-engine');
// AI 生成语音的自动清除（只清 AI 生成物；用户原始音源在 voice-profiles/ 下，不动）
const aiVoiceCleanup = require('./ai-voice-cleanup');
// 临时成品视频的自动清除（只清 temp/videos/final/ 下不再被需要的 final-*.mp4；
//   删除资格完全由 store.assessFinalVideoCleanup() 判定，含已验收的多平台引用保护）
const videoTempCleanup = require('./video-temp-cleanup');
// 视频缓存管理（设置页手动清理）：**独立模块**，只处理两个固定白名单目录
//   <userData>/temp/videos/recorder（手动录屏临时文件）
//   <userData>/temp/videos/final（配音合成临时成品）
// 与既有自动清理（video-temp-cleanup）完全无关，互不影响。
const videoCacheCleanup = require('./video-cache-cleanup');

// 视频缓存管理服务实例（懒创建：app.getPath('userData') 需要 app ready）
//   ★ 只在主进程持有；token → 路径的映射绝不进入渲染层。
let __videoCacheService = null;
function getVideoCacheService() {
  if (__videoCacheService) return __videoCacheService;
  const userData = paths.getUserDataRoot(app);
  __videoCacheService = videoCacheCleanup.createVideoCacheCleanup({
    // 固定白名单根目录：只认这两个目录，渲染层无法指定任何目录
    roots: {
      recorder: paths.getDataPathUnder(userData, paths.RELATIVE_DIRS.tempRecorderVideos),
      final: paths.getDataPathUnder(userData, paths.RELATIVE_DIRS.tempFinalVideos)
    },
    // 活动录屏资产：来自 video-source 的既有只读导出接口
    //   （枚举抛错 ⇒ recorder 整组禁止删除，由模块内部处理）
    listInternalAssets: function () {
      return require('./video-source').listInternalAssets();
    },
    // final 引用判定：复用 store.assessFinalVideoCleanup，store 未就绪时抛专用错误码
    assessFinalVideo: function (filePath) {
      if (!store) {
        const e = new Error('store-unavailable');
        e.code = videoCacheCleanup.STORE_UNAVAILABLE_CODE;
        throw e;
      }
      return store.assessFinalVideoCleanup(filePath, { managed: true });
    },
    // 打开目录：Electron shell.openPath（失败时返回错误字符串，不是抛异常）
    openPath: function (dir) { return shell.openPath(dir); }
  });
  return __videoCacheService;
}

// 手动清理服务实例（懒创建：app.getPath('userData') 需要 app ready）
//   ★ 只在主进程持有；token → 路径的映射绝不进入渲染层。
//   ★ 与 video-cache-cleanup 完全独立：目录、正则、删除内核、IPC、token 各自一套。
let __manualCleanupService = null;
function getManualCleanupService() {
  if (__manualCleanupService) return __manualCleanupService;
  const userData = paths.getUserDataRoot(app);
  __manualCleanupService = require('./manual-video-cleanup').createManualVideoCleanup({
    // 固定白名单根目录：只有这两个，渲染层无法指定任何目录
    roots: {
      savedVideos: paths.getDataPathUnder(userData, paths.RELATIVE_DIRS.savedVideos),
      retainedVideos: paths.getDataPathUnder(userData, paths.RELATIVE_DIRS.videos)
    },
    // savedVideo: 标记枚举（settings_kv 前缀）；store 未就绪 ⇒ 抛错 ⇒ 整组禁止删除
    listSavedVideoMarkers: function () {
      if (!store) {
        const e = new Error('store-unavailable');
        e.code = 'ROKIT_STORE_UNAVAILABLE';
        throw e;
      }
      return store.listSavedVideoMarkers();
    },
    // 引用保护（D-23）：只认「明确确认有引用」为阻断；sourcesComplete 恒为 false
    //   ⇒ **绝不**用它放行。查询异常 / error 非空 ⇒ 受保护（reference-check-failed）。
    //   ★ 只回传错误码，绝不把可能含绝对路径的原始错误文本送到渲染层。
    assessReferences: function (ctx) {
      if (!store) {
        const e = new Error('store-unavailable');
        e.code = 'ROKIT_STORE_UNAVAILABLE';
        throw e;
      }
      const r = store.collectAssetReferences(ctx && ctx.absPath, { managed: false }) || {};
      const refs = Array.isArray(r.references) ? r.references : [];
      return {
        referenced: refs.length > 0,
        complete: r.sourcesComplete === true,
        error: r.error ? 'reference-query-failed' : ''
      };
    },
    // 文件删除成功后同步删除标记；失败 ⇒ 记 failed（绝不静默）
    deleteMarker: function (key) {
      if (!store) {
        const e = new Error('store-unavailable');
        e.code = 'ROKIT_STORE_UNAVAILABLE';
        throw e;
      }
      return store.deleteSavedVideoMarkerByKey(key);
    },
    openPath: function (dir) { return shell.openPath(dir); }
  });
  return __manualCleanupService;
}

// 尽早安装全局异常兜底（在 app.whenReady 之前也要能捕获）
logger.installGlobalHandlers({ stage: 'pre-app-ready' });

// ---------- v1.22.7 成品视频归档链路诊断日志 ----------
//
// 目的：让「发布成功后归档最终成品视频」这条链路在真实运行时**可观测**，
//   下次真实运行能准确定位断在哪个阶段（本批只加日志，不改任何业务逻辑）。
//
// 设计约定：
//   1. 统一前缀 `[work-video-diagnostic]`，与既有日志（如 [XHS-DIAG]）同一套检索方式。
//   2. Renderer 的诊断日志**必须能落到 rokit.log**，不能只留在 DevTools 控制台：
//      主窗口挂 console-message 监听，把带该前缀的页面日志转发到主 logger
//      （复用 electron/main.js 里 XHS 发布窗口已有的同一套转发机制，不新增 preload API）。
//   3. 只记录 owner / 作品 ID / 文件路径 / 阶段 / 错误码；
//      **不记录** OAuth Token、Cookie、Authorization 等敏感数据。
//   4. 日志失败绝不影响业务：所有日志调用都包在 try/catch 里，失败静默。
const WORK_VIDEO_DIAG_PREFIX = '[work-video-diagnostic]';

// 主进程侧诊断日志（写 rokit.log）
function _workVideoDiag(stage, data) {
  try {
    const payload = data && typeof data === 'object' ? data : { value: String(data == null ? '' : data) };
    logger.info(WORK_VIDEO_DIAG_PREFIX + ' ' + stage, payload);
  } catch (_e) { /* 日志失败绝不影响业务 */ }
}

// 主进程侧诊断日志（错误级）
function _workVideoDiagError(stage, data) {
  try {
    const payload = data && typeof data === 'object' ? data : { value: String(data == null ? '' : data) };
    logger.error(WORK_VIDEO_DIAG_PREFIX + ' ' + stage, payload);
  } catch (_e) { /* 日志失败绝不影响业务 */ }
}

// 主窗口页面日志 → rokit.log 的转发（把 renderer 的诊断日志持久化）
//   只转发带 [work-video-diagnostic] 前缀的行，其它页面日志一律不转发（避免噪音）。
//   Electron 36 的 console-message 回调有两种签名：
//     新版 (details) → details.message / details.level
//     旧版 (event, level, message) → 第三参数是文本
//   这里两种都兼容，取到文本即可。
function _attachWorkVideoDiagForwarder(win) {
  try {
    if (!win || !win.webContents) return;
    const wc = win.webContents;
    if (!wc || typeof wc.on !== 'function') return;
    wc.on('console-message', function () {
      try {
        const args = Array.prototype.slice.call(arguments);
        let text = '';
        let level = 0;
        // 新版签名：第一个参数是 details 对象
        const d = args[0];
        if (d && typeof d === 'object' && typeof d.message === 'string') {
          text = d.message;
          level = d.level === 'error' ? 3 : (d.level === 'warning' ? 2 : 1);
        } else if (typeof args[2] === 'string') {
          // 旧版签名：(event, level, message, line, sourceId)
          text = args[2];
          level = Number(args[1]) || 0;
        }
        if (!text || text.indexOf(WORK_VIDEO_DIAG_PREFIX) !== 0) return;
        const lv = level >= 3 ? 'error' : (level === 2 ? 'warn' : 'info');
        try { logger[lv](text); } catch (_e) {}
      } catch (_e) { /* 转发失败绝不影响业务 */ }
    });
  } catch (_e) { /* 监听失败绝不影响业务 */ }
}

let store = null;
let mainWindow = null;

// ---------- Phase 1 AI Capability Registry / Credential Reference（主进程单例）----------
// OpenAI（openai <-> OpenAI GPT 在线语音）与 Gemini（google-ai-studio <-> google-gemini）试点。
// 只持有非敏感元数据与稳定 credentialRef；密钥仅由 OS 凭据管理器保存。
const { createAiCredentialService } = require('./ai/service');
const { readLegacyVoiceStatusFromStore } = require('./ai/resolver');
let aiCredentialService = null;
let onlineTtsServiceAccessor = null;
let onlineVoicePendingReplaceRecovery = null;
let voiceLegacyCredentialStore = null;

function readAiCredentialRefsKv() {
  try {
    if (!store || typeof store.getSettingKv !== 'function') return {};
    const raw = store.getSettingKv('aiCredentialRefs');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    // Preserve every persisted entry verbatim (including malformed ones) so
    // later writes do not silently drop explicit references and cause legacy fallback.
    const out = {};
    Object.keys(parsed).forEach(function (k) { out[k] = parsed[k]; });
    return out;
  } catch (_e) { return null; }
}

function writeAiCredentialRef(providerId, ref, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  try {
    const pid = String(providerId || '');
    if (!pid) return { ok: false, reasonCode: 'invalid_provider', errorCode: 'invalid_provider' };
    const refs = readAiCredentialRefsKv();
    // Corrupt/unreadable KV is left untouched so reads stay fail-closed.
    if (refs === null) return { ok: false, reasonCode: 'credential_ref_store_unreadable', errorCode: 'credential_ref_store_unreadable' };
    if (ref === null || ref === undefined) {
      delete refs[pid];
    } else {
      if (Object.prototype.hasOwnProperty.call(refs, pid) && o.mirrorConfirm !== true) {
        const prev = refs[pid];
        const prevId = prev && typeof prev === 'object' && !Array.isArray(prev) ? prev.credentialId : prev;
        const prevIssuer = prev && typeof prev === 'object' && !Array.isArray(prev) ? prev.issuer : undefined;
        const nextId = ref && typeof ref === 'object' && !Array.isArray(ref) ? ref.credentialId : ref;
        const nextIssuer = ref && typeof ref === 'object' && !Array.isArray(ref) ? ref.issuer : undefined;
        if (prevId !== nextId || prevIssuer !== nextIssuer) {
          return { ok: false, reasonCode: 'credential_ref_mirror_mismatch', errorCode: 'credential_ref_mirror_mismatch' };
        }
      }
      if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
        // Persist even malformed/blank explicit objects unchanged; never normalize
        // them into an absent binding that would fall back to legacy credentials.
        refs[pid] = ref;
      } else {
        refs[pid] = ref;
      }
    }
    if (!store || typeof store.upsertSettingKv !== 'function') {
      return { ok: false, reasonCode: 'credential_ref_store_unavailable', errorCode: 'credential_ref_store_unavailable' };
    }
    if (Object.keys(refs).length) store.upsertSettingKv('aiCredentialRefs', JSON.stringify(refs));
    else if (typeof store.deleteSettingKv === 'function') store.deleteSettingKv('aiCredentialRefs');
    else store.upsertSettingKv('aiCredentialRefs', '{}');
    return { ok: true };
  } catch (_e) {
    return { ok: false, reasonCode: 'credential_ref_mirror_failed', errorCode: 'credential_ref_mirror_failed' };
  }
}

function applyAiCredentialRefChange(change) {
  if (!change || typeof change !== 'object') {
    return { ok: false, reasonCode: 'invalid_change', errorCode: 'invalid_change' };
  }
  const surface = String(change.surface || '');
  const capabilityId = String(change.capabilityId || '');
  const providerId = String(change.providerId || '');
  const mirrorConfirm = change.mirrorConfirm === true;
  const raw = change.credentialRef;
  const isUnbind = raw === null || raw === undefined;
  let ref = null;
  if (!isUnbind) {
    ref = (raw && typeof raw === 'object' && !Array.isArray(raw))
      ? { credentialId: raw.credentialId, issuer: raw.issuer }
      : raw;
  }
  if (surface === 'voice-online' || capabilityId.indexOf('tts:') === 0) {
    try {
      const svc = typeof onlineTtsServiceAccessor === 'function' ? onlineTtsServiceAccessor() : null;
      if (!svc || typeof svc.setCredentialRef !== 'function') {
        return { ok: false, reasonCode: 'online_tts_unavailable', errorCode: 'online_tts_unavailable' };
      }
      return svc.setCredentialRef(providerId, ref, { mirrorConfirm: mirrorConfirm });
    } catch (_e) {
      return { ok: false, reasonCode: 'credential_ref_mirror_failed', errorCode: 'credential_ref_mirror_failed' };
    }
  }
  if (surface === 'llm' || capabilityId.indexOf('llm:') === 0) {
    return writeAiCredentialRef(providerId, ref, { mirrorConfirm: mirrorConfirm });
  }
  return { ok: true };
}

// Non-sensitive startup reconciliation: if the credential registry already has
// a voice-online binding, mirror its stable credentialRef into the voice config.
// Reads only persisted config metadata; never touches OS credentials, never
// auto-migrates legacy slots and never overrides a malformed explicit ref.
async function reconcileVoiceAiCredentialRefs() {
  try {
    const svc = typeof onlineTtsServiceAccessor === 'function' ? onlineTtsServiceAccessor() : null;
    if (!svc || typeof svc.getStoredCredentialRef !== 'function' || typeof svc.setCredentialRef !== 'function') {
      return { ok: false, reasonCode: 'online_tts_unavailable' };
    }
    if (!aiCredentialService || !aiCredentialService.available ||
        !aiCredentialService.registry || typeof aiCredentialService.registry.getBinding !== 'function') {
      return { ok: false, reasonCode: 'ai_credential_unavailable' };
    }
    const caps = typeof aiCredentialService.listCapabilities === 'function'
      ? aiCredentialService.listCapabilities({ surface: 'voice-online', pilot: true })
      : [];
    let updated = 0;
    let mismatches = 0;
    const mismatchProviders = [];
    for (let i = 0; i < caps.length; i++) {
      const cap = caps[i];
      const providerId = cap && cap.providerId;
      if (!providerId) continue;
      const binding = aiCredentialService.registry.getBinding(cap.consumerId, cap.capabilityId);
      if (!binding || !binding.credentialRef) continue;
      const credId = binding.credentialRef.credentialId;
      const issuer = binding.credentialRef.issuer;
      if (typeof credId !== 'string' || !credId || typeof issuer !== 'string' || !issuer) continue;
      const stored = svc.getStoredCredentialRef(providerId);
      if (!stored || !stored.ok) continue;
      if (stored.credentialRefInvalid) continue;
      const cur = stored.credentialRef;
      const state = stored.credentialRefState || (cur ? 'valid' : 'absent');
      // Never overwrite an explicit user clear or a deliberately different
      // config mirror; surface mismatches as non-sensitive counters only.
      if (state === 'cleared' || state === 'invalid') continue;
      if (cur && cur.credentialId === credId && cur.issuer === issuer) continue;
      if (cur) {
        mismatches++;
        if (mismatchProviders.length < 20) mismatchProviders.push(providerId);
        continue;
      }
      // Only fill a missing config mirror from a valid Registry binding.
      const applied = svc.setCredentialRef(providerId, { credentialId: credId, issuer: issuer });
      if (applied && applied.ok) updated++;
    }
    return { ok: true, updated: updated, mismatches: mismatches, mismatchProviders: mismatchProviders };
  } catch (_e) {
    return { ok: false, reasonCode: 'reconcile_failed' };
  }
}
// ★ S3-C2：启动中止标记。
//   JSON 数据无法恢复时（json-recovery 失败）必须**中止启动**、不创建主窗口。
//   该标记置位后：
//     · createWindow() / ensureMainWindow() 一律拒绝创建主窗口（挡住 activate /
//       second-instance 等**后续事件**可能触发的重建路径）；
//     · 应用以 app.exit() 结束本次启动。
//   ★ 用 app.exit()（**不是** app.quit()）：app.quit() 会触发 before-quit →
//     cleanupAiVoiceFiles() → 误删语音文件（与单实例锁同款理由，见下方注释）。
let bootAborted = false;
// Repair 006 / R7：启动恢复统一门闩。
//   pending：正在执行启动恢复（AI 凭据 / Coordinator / replaceRecovery），拒绝建窗；
//   ready：恢复完成，允许建窗并刷新挂起请求；
//   failed：恢复失败，保持 fail-closed，不得无条件放行建窗。
let startupRecoveryGate = 'pending';
let startupRecoveryPendingRequest = false;
// Repair 007 / ISS-005：可重试 pending（degraded）状态与诊断；硬 failed 仍保持 fail-closed。
let startupRecoveryDegraded = false;
let startupRecoveryDiagnostic = null;
// v1.27（批次 1c · Electron 单实例锁）：主窗口聚焦状态
//   pendingMainWindowFocus：第二实例通知早于主窗口就绪时的待聚焦标记（最多消费一次）
//   mainWindowCreating：createWindow() 执行期间为 true（窗口对象已建但尚未完成既有初始化）
let pendingMainWindowFocus = false;
let mainWindowCreating = false;
// v1.25：首秀计划调度器（普通任务本地模拟执行；勾选「自动发布」的 GitHub 任务真实执行）
let planScheduler = null;
// 计划调度器常驻真实发布模式（v1.26：移除全局自动发布总开关）。
//   真实执行资格只看用户在该阶段显式勾选的「自动发布」：只有 real_only=1 的任务
//   + 已注册适配器的平台（当前仅 GitHub）会真实执行，其余任务仍只做本地模拟执行。
// v1.X: 主进程 BrowserManager（在 app.whenReady 内构造；供 runXLoginPhase 等专用流程复用）
let browserManager = null;

// 启动阶段耗时埋点：定位启动慢/卡在 Chromium 缓存初始化的具体阶段。
// 标记函数本体始终存在（避免分支内调用 NPE），实际行为在 logger.init 之后激活。
let startupT0 = 0;
function stageMark(name) {
  if (!startupT0) return;
  try { logger.info('[startup] ' + name + ' (+' + (Date.now() - startupT0) + 'ms)'); } catch (_e) {}
}

// 固定 userData 目录（品牌更名后路径稳定），并一次性迁移旧数据
// 支持 ROKIT_USER_DATA 环境变量覆盖（用于沙箱环境或便携运行）
//
// v1.27（批次 1c · Electron 单实例锁）：原 ensureUserData() 拆成 B1 / B2 两段 ——
//   B1 prepareUserDataPath()：只确定并设置 userData 路径（顺带建目录）。
//       必须在申请单实例锁**之前**执行：Electron 的单实例锁作用域跟随 userData 路径，
//       若锁落在默认路径上，ROKIT_USER_DATA 覆盖场景下锁域会与实际数据目录错配。
//   B2 migrateLegacyUserData(dir, override)：旧目录（AI推广大师 / 推广火箭）的一次性数据库迁移。
//       只在**主实例成功取得单实例锁之后**执行 —— 锁失败的第二实例绝不参与旧库复制。
//   拆分必须保持**零行为变更**，拆分前后语义逐条对齐：
//     · override 场景（ROKIT_USER_DATA 覆盖 = 沙箱 / 便携运行）：拆分前是
//       `if (override) { app.setPath(...); return; }` 提前返回，**不参与旧库迁移**；
//       B2 必须保留该早退，否则会把 %APPDATA% 下的旧生产库复制进沙箱目录。
//     · 非 override 场景：源目录判断 / 目标文件存在判断 / db + wal + shm 三件套处理 /
//       异常吞掉语义，逐项与拆分前一致。
//     · 唯一允许的顺序调整：app.setPath('userData', dir) 从"迁移之后"提前到"迁移之前"
//       （迁移代码只读 appData 与局部 dir，不读 userData，故迁移结果不变）。
function prepareUserDataPath() {
  // 相对路径基于应用目录解析，保证从任意 cwd 启动都指向同一位置
  const override = process.env.ROKIT_USER_DATA
    ? path.resolve(app.getAppPath(), process.env.ROKIT_USER_DATA)
    : null;
  const dir = override || path.join(app.getPath('appData'), 'Rokit');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_e) {}
  app.setPath('userData', dir);
  return { dir: dir, override: override };
}

function migrateLegacyUserData(dir, override) {
  // 拆分前的 ensureUserData() 在 override 场景下是「设置路径后立即 return」，
  // 即**不参与旧库迁移**（沙箱 / 便携目录始终从空库开始）。
  // 这里必须显式保留该早退，否则 B2 会把 %APPDATA% 下的旧生产库复制进沙箱目录 ——
  // 那属于超出「拆分」范围的未经授权行为变更。
  if (override) return false;
  const olds = ['AI推广大师', '推广火箭'];
  try {
    olds.forEach(function (oldName) {
      const old = path.join(app.getPath('appData'), oldName);
      if (!fs.existsSync(path.join(dir, 'ai-launch-master.db')) && fs.existsSync(path.join(old, 'ai-launch-master.db'))) {
        fs.mkdirSync(dir, { recursive: true });
        ['ai-launch-master.db', 'ai-launch-master.db-wal', 'ai-launch-master.db-shm'].forEach(function (f) {
          const s = path.join(old, f), d = path.join(dir, f);
          if (fs.existsSync(s)) { try { fs.copyFileSync(s, d); } catch (_e) {} }
        });
      }
    });
  } catch (_e) {}
  return true;
}

// —— B1：确定并设置 userData 路径（先于单实例锁，保证锁作用域与数据目录一致）——
const _userData = prepareUserDataPath();

// v1.27（批次 1c · Electron 单实例锁）：申请主实例锁
//   · 位置要求：必须在 B1（userData 路径确定）之后，且早于任何业务副作用 ——
//     模块级 IPC 注册、app.whenReady() 初始化、logger.init()、Chromium 缓存修复、
//     Store 打开数据库、主窗口创建、scheduler 启动、语音/视频清理。
//   · 锁失败的第二实例：立即退出，**绝不**使用 app.quit()
//     （app.quit() 会触发 before-quit → cleanupAiVoiceFiles() → 误删主实例正在使用的语音文件）。
//     app.exit(0) 不会触发 before-quit / will-quit；再以 process.exit(0) 兜底，
//     保证第二实例后续的模块级初始化一行都不执行。
let gotSingleInstanceLock = false;
try {
  gotSingleInstanceLock = !!(app && typeof app.requestSingleInstanceLock === 'function'
    ? app.requestSingleInstanceLock()
    : true);
} catch (_e) {
  // 极端环境（Electron API 不可用 / 抛错）→ 放行启动，保持既有可用性
  // （此时无法提供单实例保护，属于已知的降级路径）
  gotSingleInstanceLock = true;
}
if (!gotSingleInstanceLock) {
  try { app.exit(0); } catch (_e) {}
  try { process.exit(0); } catch (_e) {}
  return; // 模块级提前返回：后续所有业务初始化一行都不执行
}

// —— B2：旧数据迁移（仅主实例执行；锁失败的第二实例到不了这里）——
migrateLegacyUserData(_userData.dir, _userData.override);

// 启动阶段兼容：预创建 Chromium 期望的纯缓存子目录 + 处理"同名文件占位导致 mv 失败"。
//   背景：Windows CMD 下偶发 `net/disk_cache/cache_util_win.cc:20 Unable to move the cache` /
//   `Gpu Cache Creation failed: -2`。根因是上一次异常退出后，某些子目录被 Windows
//   残留为同名文件（被 AV 扫描占用、或上一进程没及时释放），Chromium 启动时执行
//   `mv Cache_tmp -> Cache` 或创建 GPUCache 子目录失败。
//   仅处理 Chromium 自动管理的纯缓存子目录；不动 LocalStorage/IndexedDB/Partitions/
//   Service Worker Database/video 等业务目录（OAuth 凭证 / 登录态 / 视频资产）。
//   修复策略：存在但不是目录 → 加时间戳重命名为 .bak 备份 + 让 Chromium 重建；
//             不存在 → 预创建空目录，让 Chromium 不用 mv。
//   失败一律降级为日志，不影响启动主流程。
function repairChromiumCacheDirs(userDataDir) {
  const safe = [
    'Cache', 'Code Cache', 'GPUCache',
    'DawnGraphiteCache', 'DawnWebGPUCache',
    'Dictionaries', 'Shared Dictionary',
    'shared_proto_db', 'VideoDecodeStats'
  ];
  for (const rel of safe) {
    const abs = path.join(userDataDir, rel);
    let st = null;
    try { st = fs.statSync(abs); } catch (_e) { st = null; }
    if (st && st.isDirectory()) continue;
    if (st) {
        // 损坏：存在但不是目录（同名的文件占位）
        const bak = abs + '.bak-' + Date.now();
        try { fs.renameSync(abs, bak); stageMark('repaired-cache ' + rel); }
        catch (_e) { /* rename 失败也继续 mkdir，让 Chromium 自己重试 */ }
    }
    try { fs.mkdirSync(abs, { recursive: true }); } catch (_e2) {}
  }
}

function createWindow() {
  // ★ S3-C2：启动已中止（JSON 数据无法恢复）⇒ **绝不**创建主窗口。
  //   最内层防线：ensureMainWindow() 已挡住事件路径，这里再挡一次直调路径。
  //   抛错而不是静默返回 null：让调用方（ensureMainWindow）明确知道"创建被拒绝"。
  //   ★ 用 typeof 读取：createWindow() 会被仓库测试从源码切出后在 vm 沙箱里单独执行，
  //     那个沙箱没有声明 bootAborted —— 直接引用会抛 ReferenceError。
  //     typeof 对**未声明**的标识符安全，取值为 'undefined'（=> 不中止），
  //     生产环境里 bootAborted 始终已声明，取值为 'boolean'。
  if (typeof bootAborted !== 'undefined' && bootAborted) {
    const _abortErr = new Error('启动已中止：本地数据无法恢复，已拒绝创建主窗口');
    _abortErr.code = 'BOOT_ABORTED';
    throw _abortErr;
  }
  // ★ Repair 007 / ISS-009：启动恢复门闩二次守卫。直调 createWindow() 同样必须受门闩约束：
  //   ready / degraded 允许建窗；pending / failed 拒绝并抛出明确错误。
  //   用 typeof 读取：createWindow() 会被仓库测试从源码切出后在无门闩变量的 vm 沙箱中执行。
  if (typeof startupRecoveryGate !== 'undefined' &&
      startupRecoveryGate !== 'ready' && startupRecoveryGate !== 'degraded') {
    const _gateErr = new Error('启动恢复未完成：已拒绝创建主窗口（' + String(startupRecoveryGate) + '）');
    _gateErr.code = 'STARTUP_RECOVERY_GATE_BLOCKED';
    throw _gateErr;
  }
  // v1.27（批次 1c）：标记主窗口正在创建 —— 期间到达的第二实例通知只挂起聚焦标记，
  // 不会重复创建窗口、不会重复注册 IPC、不会重复初始化 Store / scheduler。
  mainWindowCreating = true;
  // v1.27（批次 1c · 任务 2 · 阶段 D-A）：无论下方哪一步同步抛错，
  //   mainWindowCreating 都必须在退出本函数时复位为 false。
  //   否则该标志会永久停在 true：后续第二实例聚焦请求会被 requestMainWindowFocus()
  //   误判为"主窗口正在创建"而持续挂起（pendingMainWindowFocus 永不复位）；
  //   macOS activate 的 `if (mainWindow || mainWindowCreating)` 也会恒真，
  //   导致永远不再重建主窗口。
  //   · 异常仍原样向上抛出（finally 不吞异常），失败语义保持不变；
  //   · 窗口对象已创建且 mainWindow 已赋值时**不清空** mainWindow，
  //     保留仍然有效的窗口引用，避免"窗口还在、主窗口引用丢了"的错位状态；
  //   · 正常路径的语句顺序与既有语义完全不变（try 内的复位仍在原位置）。
  try {
    const win = new BrowserWindow({
      width: 1080,
      height: 780,
      icon: path.join(__dirname, '..', 'assets', 'icon.png'),
      minWidth: 780,
      minHeight: 600,
      title: 'Rokit',
      // v1.5：自定义无边框顶栏（macOS 仍保留 traffic-light 阴影，Windows 完整接管）
      frame: false,
      resizable: true,
      maximizable: true,
      titleBarStyle: 'hidden',
      backgroundColor: '#F4F7F6',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });
    mainWindow = win;
    // v1.22.7：把 renderer 的成品视频归档诊断日志转发到主 logger（落 rokit.log）。
    //   诊断日志不能只留在 DevTools 控制台，否则线上无法定位归档链路的断点。
    try { _attachWorkVideoDiagForwarder(win); } catch (_e) {}
    // 启动耗时埋点：标记 BrowserWindow 创建完成的时刻，区分"创建耗时"与"首屏渲染耗时"
    win.once('ready-to-show', () => {
      stageMark('ready-to-show');
      // 启动完成提示（用户友好输出，绕过 logger 的 ROKIT_DEBUG 控制，确保普通用户也能看到）
      try {
        var ver = (typeof app !== 'undefined' && app.getVersion) ? app.getVersion() : '0.0.0';
        // eslint-disable-next-line no-console
        console.log('Rokit 已启动，版本 ' + ver + '。');
      } catch (_e) { /* 取版本失败不阻塞 */ }
      // 调试开关：dev 模式（npm start / electron .）默认打开 DevTools，打包后不打开。
      //  - 不再依赖 ROKIT_DEBUG：之前绑在 logger.isDebugConsole() 时，未设环境变量就不会开，
      //    用户反馈「项目启动了 DevTools 还是不出现」，根因即此处。
      //  - 仍保留 ROKIT_DEBUG=1 的原有作用（控制 logger info/debug 是否同步到 stdout）。
      //  - 用 app.isPackaged 区分 dev / 打包环境：开发模式打开 DevTools，打包构建不打开。
      try {
        var shouldOpen = (typeof app !== 'undefined' && app.isPackaged === false);
        if (shouldOpen) {
          var wc = win.webContents;
          if (wc && !wc.isDestroyed() && typeof wc.openDevTools === 'function') {
            wc.openDevTools({ mode: 'detach' });
          }
          try { logger.info('[devtools] DevTools 已打开（dev 模式，isPackaged=false）'); } catch (_e) {}
        } else {
          try { logger.info('[devtools] DevTools 已跳过（打包环境，isPackaged=true）'); } catch (_e) {}
        }
      } catch (_e) { /* DevTools 打开失败不阻塞启动 */ }
    });
    win.on('closed', () => { mainWindowCreating = false; if (mainWindow === win) mainWindow = null; });
    // ---- R6 M-3：主窗口初始导航 attempt（归属锚点 + 唯一终态仲裁）----
    //   · gen 令牌单调递增，是"这次导航属于谁"的唯一依据；
    //   · 完成屏障：loadFile() 的 Promise resolve ⟺ did-finish-load、
    //     reject ⟺ did-fail-load（electron.d.ts 文档级保证）——不使用超时/延时/定时器；
    //   · pending 期间不得向任何调用方报告"窗口已就绪"。
    const navAttempt = startNavAttempt(win, 'file://' + path.join(__dirname, '..', 'index.html'), undefined, 'main-initial-only');
    attachNavEvidenceListeners(win);
    // owner 退役 → attempt 收敛到 'retired'（**不改**上面 :366 的既有身份校验逻辑）
    win.on('closed', function () {
      try { settleNavAttempt(navAttempt, { kind: 'owner-retired', ownerRetired: true }); } catch (_e) {}
      try {
        cleanupNavAttempt(navAttempt, function () {
          if (typeof navAttempt.dispose === 'function') navAttempt.dispose();
        });
      } catch (_e) {}
    });
    const navLoadPromise = win.loadFile(path.join(__dirname, '..', 'index.html'));
    if (navLoadPromise && typeof navLoadPromise.then === 'function') {
      navLoadPromise.then(function () {
        try { settleNavAttempt(navAttempt, { kind: 'promise-resolve' }); } catch (_e) {}
      }).catch(function (navLoadErr) {
        try {
          settleNavAttempt(navAttempt, {
            kind: 'promise-reject',
            error: String((navLoadErr && navLoadErr.message) || navLoadErr || '')
          });
        } catch (_e) {}
      });
    }
    // v1.5：无边框顶栏需要窗口控制 IPC——必须在 createWindow 内部挂载，
    // 否则 macOS activate 重开新窗口时 control handler 仍是旧窗口闭包，新窗口的
    // min/max/close 全部失效。
    attachWindowControls(win);
    // v1.27（批次 1c）：主窗口既有初始化已完成 → 消费第二实例通知的待聚焦标记（最多一次）
    mainWindowCreating = false;
    try { consumePendingMainWindowFocus(); } catch (_e) {}
    return win;
  } finally {
    // 异常路径兜底复位（正常路径在 try 内已复位过一次，这里是幂等的第二次赋值）：
    //   保证 new BrowserWindow() / win.loadFile() / attachWindowControls() 任一同步抛错后，
    //   mainWindowCreating 都不会永久停留在 true。
    //   注意：此处**不**清空 mainWindow —— 窗口对象已创建时该引用仍然有效。
    mainWindowCreating = false;
  }
}

// ---------- v1.27（批次 1c · Electron 单实例锁）：主窗口恢复 / 显示 / 聚焦 ----------
// 恢复并聚焦已有主窗口（幂等，可重复调用）。
//   · 窗口不存在或已销毁 → 不做任何事，返回 false
//   · 最小化 → restore()
//   · 隐藏 → show()
//   · 置顶 + 聚焦（每步独立异常保护，任何一步失败都不影响其它步骤）
// 不影响发布窗口 pubWin 的既有聚焦逻辑（_focusPubWin 保持原样）。
function focusMainWindow() {
  const win = mainWindow;
  if (!win) return false;
  try { if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false; } catch (_e) { return false; }
  try {
    if (typeof win.isMinimized === 'function' && win.isMinimized()) {
      try { win.restore(); } catch (_e) {}
    }
    if (typeof win.isVisible === 'function' && !win.isVisible()) {
      try { win.show(); } catch (_e) {}
    }
    try { win.show(); } catch (_e) {}
    try { if (typeof win.moveTop === 'function') win.moveTop(); } catch (_e) {}
    try { win.focus(); } catch (_e) {}
    return true;
  } catch (_e) { return false; }
}

// 聚焦入口（第二实例通知 / macOS activate 共用）：
//   · 主窗口尚未创建或正在创建 → 只置待聚焦标记（最多消费一次）
//   · 主窗口已就绪 → 直接聚焦
function requestMainWindowFocus() {
  if (!mainWindow || mainWindowCreating) {
    pendingMainWindowFocus = true;
    return false;
  }
  return focusMainWindow();
}

// 消费待聚焦标记（最多一次）；供 createWindow() 完成既有初始化后调用。
function consumePendingMainWindowFocus() {
  if (!pendingMainWindowFocus) return false;
  pendingMainWindowFocus = false;
  return focusMainWindow();
}

// v1.27（批次 1c-E-FIX）：主窗口恢复共享入口
//   activate（macOS 点 dock 图标）与 second-instance（Windows 再次启动）共用同一判据：
//   · 主窗口正在创建 → 只挂起待聚焦标记，不重复创建
//   · 主窗口有效     → 只聚焦，不重复创建
//   · 主窗口不存在 / 已销毁 / 判定抛错 → 重新创建主窗口
//   · createWindow() 抛错 → 只在本函数内局部捕获并记录，不外泄、不退出进程；
//     后续事件可再次尝试恢复（修复前 Windows 上第二实例永远唤不回主窗口）。
//   主窗口存在性一律以 mainWindow 引用为准，不以辅助窗口总数为准：
//   独立辅助窗口（pubWin 等）存活不应阻止主窗口恢复。
//   source 仅用于日志前缀标识事件来源，缺省为 'main-window'。
function ensureMainWindow(source) {
  // ★ S3-C2：启动已中止（JSON 数据无法恢复）⇒ **绝不**创建主窗口。
  //   否则 macOS activate / second-instance 等后续事件会把空数据界面拉起来。
  //   ★ 用 typeof 读取：ensureMainWindow() 会被仓库测试从源码切出后在 vm 沙箱里
  //     单独执行，那个沙箱没有声明 bootAborted（详见 createWindow 处的同款说明）。
  if (typeof bootAborted !== 'undefined' && bootAborted) {
    try { logger.warn('[' + (source || 'main-window') + '] 主窗口未创建：启动已中止（存储不可用）'); } catch (_e) {}
    return false;
  }
  // ★ Repair 006（R7）：启动恢复完成前（pending）或恢复失败（failed）拒绝建窗；
  //   second-instance / activate 触发的请求挂起，待恢复 ready 后统一刷新。
  //   同样用 typeof 读取，保持 ensureMainWindow 在测试沙箱中可独立执行。
  if (typeof startupRecoveryGate !== 'undefined' && startupRecoveryGate !== 'ready' && startupRecoveryGate !== 'degraded') {
    if (typeof startupRecoveryPendingRequest !== 'undefined') startupRecoveryPendingRequest = true;
    try {
      logger.warn('[' + (source || 'main-window') + '] 主窗口未创建：启动恢复未完成（' + String(startupRecoveryGate) + '）');
    } catch (_e) {}
    return false;
  }
  if (mainWindowCreating) {
    try { requestMainWindowFocus(); } catch (_e) {}
    return false;
  }

  let mainAlive = false;

  if (mainWindow) {
    try {
      mainAlive = !(
        typeof mainWindow.isDestroyed === 'function' &&
        mainWindow.isDestroyed()
      );
    } catch (_e) {
      mainAlive = false;
    }
  }

  if (mainAlive) {
    try { requestMainWindowFocus(); } catch (_e) {}
    return true;
  }

  try {
    // 必须写成赋值形式：仓库测试用「行首缩进 + 独立 createWindow 调用行」的正则定位首次创建入口，
    // 此处若写成独立缩进行会干扰该定位。
    const win = createWindow();
    return !!win;
  } catch (err) {
    try {
      logger.error(
        '[' + (source || 'main-window') + '] 主窗口创建失败：' +
        String((err && err.message) || err).slice(0, 200)
      );
    } catch (_e) {}

    return false;
  }
}

// v1.27（批次 1c · Electron 单实例锁）：第二实例通知
//   · 目标：确保主窗口可用 —— 有效则唤到前台（恢复 / 显示 / 置顶 / 聚焦）；
//     不存在或已销毁则重新创建主窗口。
//     修复前只做聚焦：主窗口已关闭而 parent-less 辅助窗口仍存活时，
//     Windows 上第二次启动程序既唤不回主窗口也不会重建。
//   · 重建判据统一走 ensureMainWindow()，与 activate 共用同一套判定，避免平台盲区。
//   · 本轮不解析 argv、不处理深链接、不触碰 Store / scheduler / IPC / 清理
//   · 注册一次即固定（模块级注册，锁失败分支根本走不到这里）
app.on('second-instance', function () {
  try { ensureMainWindow('second-instance'); } catch (_e) {}
});

// ---------- v1.5：自定义顶栏窗口控制（无边框 frame:false） ----------
// 全部共享的 IPC channel 名集中定义，避免 register/cleanup 时遗漏
const WIN_CTRL_CHANNELS = ['window:minimize', 'window:maximize-toggle', 'window:close', 'window:is-maximized'];

function attachWindowControls(win) {
  if (!win || win.isDestroyed()) return;

  // 幂等保护：先反注册避免重复调用（macOS activate / HMR / 单测）报
  // "Attempted to register a second handler for ..." 后直接挂进程
  for (const ch of WIN_CTRL_CHANNELS) {
    try { ipcMain.removeHandler(ch); } catch (_e) {}
  }

  ipcMain.handle('window:minimize', () => { try { win.minimize(); } catch (_e) {} });
  ipcMain.handle('window:maximize-toggle', () => {
    try {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return win.isMaximized();
    } catch (_e) { return false; }
  });
  ipcMain.handle('window:close', () => { try { win.close(); } catch (_e) {} });
  ipcMain.handle('window:is-maximized', () => {
    try { return !!win.isMaximized(); } catch (_e) { return false; }
  });

  // 去重推送：避免与渲染进程主动 windowIsMaximized() 查询双轨同步
  // 造成的 aria-label / icon 闪烁
  let lastIsMax = null;
  const push = (isMax) => {
    if (win.isDestroyed()) return;
    if (lastIsMax === isMax) return;
    lastIsMax = isMax;
    win.webContents.send('window:maximize-changed', isMax);
  };
  win.on('maximize', () => push(true));
  win.on('unmaximize', () => push(false));

  // 窗口关闭时反注册 handler，释放闭包对 win 的引用，避免 channel 名被僵尸 handler 占用
  win.on('closed', () => {
    for (const ch of WIN_CTRL_CHANNELS) {
      try { ipcMain.removeHandler(ch); } catch (_e) {}
    }
  });
}

// ---------- IPC ----------
registerSettingsIpc(ipcMain, {
  getStore: function () { return store; },
  chatComplete: chatComplete,
  chatCompleteDetailed: chatCompleteDetailed
});

registerLlmConfigIpc(ipcMain, {
  secrets: secrets,
  getStore: function () { return store; }
});

// ---------- 作品增删改查 ----------
registerWorksCrudIpc(ipcMain, {
  getStore: function () { return store; }
});

// ---------- 删除作品时的关联视频引用（只读）与安全回收 ----------
//   works:final-video-refs   只读查询：该作品关联视频是否被其它作品 / 草稿引用
//   works:delete-with-video  删除作品 + 回收「最后引用」的 work-videos 归档视频
//   · 两者都是**新增**通道，原有 works:delete 完全保留（参数与返回语义不变）。
//   · 引用判断与文件删除全部在主进程完成，Renderer 不读磁盘、不数引用数量。
ipcMain.handle('works:final-video-refs', (_e, workId) => {
  try {
    return listWorkVideoReferences(workId);
  } catch (e) {
    return { ok: false, error: 'exception', detail: String((e && e.message) || e), hasVideo: false, sharedWith: [], count: 0, draftReferenced: false };
  }
});

ipcMain.handle('works:delete-with-video', (_e, workId) => {
  try {
    return deleteWorkAndReclaimVideo(workId);
  } catch (e) {
    return { ok: false, error: 'exception', detail: String((e && e.message) || e), workDeleted: false, videoDeleted: false };
  }
});

// ---------- 唯一主推（同一时刻最多一个主推作品）----------
// 唯一性在 store 层用单条原子 UPDATE 保证，IPC 只做转发。
registerWorksMainIpc(ipcMain, {
  getStore: function () { return store; }
});

// ---------- 首秀计划（计划配置 + 平台执行任务）----------
// v1.25：调度器状态通道是**只读**的（供页面显示模拟调度器是否在运行）。
// 页面没有任何手动触发执行的入口。
registerPlanIpc(ipcMain, {
  getStore: function () { return store; },
  getScheduler: function () { return planScheduler; },
  // 作品最新成品视频映射（settings_kv）：写入 / 读取 / 转正迁移 / 路径校验
  //   全部在主进程做 userData/temp/videos/final 白名单校验，渲染层拿不到任意文件能力。
  // v1.22.7 诊断：saveWorkFinalVideo() 内部已记录「IPC 收到请求 + 返回结果」
  //   （plan:save-final-video handler 是它的唯一调用方）→ 无需改动 plan-ipc.js。
  saveWorkFinalVideo: saveWorkFinalVideo,
  getWorkFinalVideo: getWorkFinalVideo,
  migrateWorkFinalVideo: migrateWorkFinalVideo,
  checkFinalVideoPath: checkFinalVideoPath
});

// ---------- 成品视频归档 IPC ----------
//   发布成功后，把本次实际使用的最终成品视频归档到 <userData>/work-videos/，
//   归档成功并验证有效后才更新该作品的 finalVideo: 映射。
//   独立通道（不塞进 markPub / 发布链路）：
//     · 发布结果与归档结果**互不影响** —— 归档失败不会把已成功的发布改成失败；
//     · 归档失败不删除源视频，用户可重试。
ipcMain.handle('work-video:archive', (_e, workId, videoPath) => {
  try {
    // v1.22.7 诊断：IPC 收到请求（证明 renderer 确实把归档请求送到了主进程）
    _workVideoDiag('ipc.work-video.archive.received', {
      workId: String(workId == null ? '' : workId),
      videoPath: String(videoPath == null ? '' : videoPath)
    });
    const r = archiveFinalVideoForWork(workId, videoPath);
    _workVideoDiag('ipc.work-video.archive.returned', {
      workId: String(workId == null ? '' : workId),
      ok: !!(r && r.ok),
      error: String((r && r.error) || ''),
      finalPath: String((r && r.path) || ''),
      copied: !!(r && r.copied),
      deduplicated: !!(r && r.deduplicated)
    });
    return r;
  } catch (e) {
    _workVideoDiagError('ipc.work-video.archive.exception', {
      workId: String(workId == null ? '' : workId),
      error: String((e && e.message) || e)
    });
    return { ok: false, error: 'exception', detail: String((e && e.message) || e) };
  }
});

// ---------- 草稿映射释放 IPC ----------
//   作品落库后，补挂已把归档写进真实作品的 finalVideo:<workId>，
//   这时草稿键（finalVideo:<draft_*>）就成了没人引用的孤儿映射。
//   本通道**只删草稿键**，且必须先确认真实作品映射 == 预期归档路径。
//   · 只删数据库映射，不删任何视频文件；
//   · 目标映射不存在 / 路径不匹配 / 删除失败 → 保留草稿映射；
//   · 释放失败不影响已成功的发布或已成功的补挂。
ipcMain.handle('work-video:release-draft-mapping', (_e, draftOwner, workId, expectedPath) => {
  try {
    // v1.22.7 诊断：IPC 收到请求
    _workVideoDiag('ipc.work-video.release-draft.received', {
      draftOwner: String(draftOwner == null ? '' : draftOwner),
      workId: String(workId == null ? '' : workId),
      expectedPath: String(expectedPath == null ? '' : expectedPath)
    });
    const r = releaseDraftFinalVideoMapping(draftOwner, workId, expectedPath);
    _workVideoDiag('ipc.work-video.release-draft.returned', {
      ok: !!(r && r.ok),
      released: !!(r && r.released),
      error: String((r && r.error) || '')
    });
    return r;
  } catch (e) {
    _workVideoDiagError('ipc.work-video.release-draft.exception', {
      error: String((e && e.message) || e)
    });
    return { ok: false, error: 'exception', detail: String((e && e.message) || e) };
  }
});

// ---------- 作品关联成品视频 → 受管虚拟 VideoAsset（只读登记） ----------
//
// 目的：让「再次发布」（重新打开作品后再次发布）时，小红书 / 即刻 / Product Hunt / X
//   这四个平台也能复用该作品关联的**最终成品视频**，而不是原始视频工作副本。
//
// 安全约定（与既有通道完全一致）：
//   1. 入参**只有 workId** —— Renderer 无法传入任何文件路径，
//      因此不可能借这条通道读取任意本地文件。
//   2. 真实路径**只**来自 settings_kv 的 finalVideo:<workId> 映射，
//      再经既有 getWorkFinalVideo() → resolveFinalVideoFile() 校验：
//      受管目录白名单（temp/videos/final 与 work-videos）+ .mp4 + 存在 + 非空。
//   3. **只登记内存引用**（stashInternalAsset → _internalStore.set）：
//      不复制、不移动、不删除任何视频文件，也不创建任何媒体文件。
//   4. 固定 ID `wvf_<workId>`：同一作品重复调用是 Map.set 覆盖（幂等、内存不增长）。
//   5. 返回给 Renderer 的只有 assetId / fileName / fileSize / mimeType，
//      **不含 filePath** —— 与普通 VideoAsset 的暴露口径一致。
//
// 与普通 va-* 资产的关系：
//   · 普通资产来自 video:pick-local，id 前缀 `va-`，走的是 temp/videos/source/ 工作副本；
//   · 本通道的虚拟资产 id 前缀 `wvf_`，指向受管成品目录里的最终成品；
//   · 两者共用同一个 _internalStore（主进程统一按 assetId 反查 filePath），
//     但**互不影响**：本通道不修改、不删除任何 va-* 条目。
//
// 不允许虚拟资产被普通清理流程误删：
//   · deleteWorkAndReclaimVideo() 只按 settings_kv 映射判断引用与回收文件，
//     不读 _internalStore → 虚拟资产登记不会影响任何视频文件的删除决策；
//   · clearInternalAsset() 只在 video:clear-internal-asset（用户主动"重新选择/删除视频"）
//     里被调用，且入参是 Renderer 传来的 assetId —— 本通道的虚拟资产不会被自动清理；
//   · 本通道自身不做任何删除动作。
function registerWorkFinalVideoAsset(workId) {
  const id = String(workId == null ? '' : workId).trim();
  if (!id) return { ok: false, error: 'missing-work-id' };
  try {
    // 1) 复用既有只读读取能力：映射读取 + 白名单 + 存在性 + .mp4 + 非空 全在里面
    const r = getWorkFinalVideo(id);
    if (!r || r.ok !== true || !r.path) {
      return {
        ok: false,
        error: (r && r.error) || 'no-final-video',
        detail: String((r && r.detail) || ''),
        workId: id
      };
    }
    // 2) 固定 ID：同一作品重复登记是覆盖（幂等），不会在 _internalStore 里堆积
    const assetId = 'wvf_' + id;
    const fileName = path.basename(r.path);
    const fileSize = Number(r.size) || 0;
    if (!videoSource || typeof videoSource.stashInternalAsset !== 'function') {
      return { ok: false, error: 'video-source-unavailable', workId: id };
    }
    // 3) 只登记内存引用：零文件 IO，不复制、不移动、不创建媒体文件
    videoSource.stashInternalAsset({
      id: assetId,
      sourceType: 'FINAL_PRODUCT',
      filePath: r.path,
      fileName: fileName,
      fileSize: fileSize,
      mimeType: 'video/mp4',
      createdAt: Date.now()
    });
    _workVideoDiag('ipc.work-video.asset.registered', {
      workId: id, assetId: assetId, fileName: fileName, fileSize: fileSize
    });
    // 4) 返回值不含 filePath（与普通 VideoAsset 的暴露口径一致）
    return {
      ok: true,
      workId: id,
      assetId: assetId,
      fileName: fileName,
      fileSize: fileSize,
      mimeType: 'video/mp4'
    };
  } catch (e) {
    _workVideoDiagError('ipc.work-video.asset.exception', {
      workId: id, error: String((e && e.message) || e)
    });
    return { ok: false, error: 'exception', detail: String((e && e.message) || e), workId: id };
  }
}

ipcMain.handle('work-video:asset', (_e, workId) => {
  try {
    _workVideoDiag('ipc.work-video.asset.received', { workId: String(workId == null ? '' : workId) });
    const r = registerWorkFinalVideoAsset(workId);
    _workVideoDiag('ipc.work-video.asset.returned', {
      workId: String(workId == null ? '' : workId),
      ok: !!(r && r.ok),
      assetId: String((r && r.assetId) || ''),
      error: String((r && r.error) || '')
    });
    return r;
  } catch (e) {
    _workVideoDiagError('ipc.work-video.asset.exception', { error: String((e && e.message) || e) });
    return { ok: false, error: 'exception', detail: String((e && e.message) || e) };
  }
});

// ---------- 在系统文件管理器中定位「作品关联成品视频」所在文件夹 ----------
//
// 用途：Product Hunt 的发布助手面板需要让用户「打开文件所在文件夹」，
//   好让用户手动把最终成品视频拖到 Product Hunt 表单里。
//
// 安全约定（与 work-video:asset 同源）：
//   1. 入参**只有 workId** —— Renderer 拿不到、也传不了任何路径；
//   2. 真实路径只来自 finalVideo:<workId> 映射，再经 resolveFinalVideoFile() 校验
//      （受管目录白名单 + .mp4 + 存在 + 非空）；
//   3. 只做「在文件管理器中选中该文件」，**绝不**把绝对路径返回给 Renderer。
ipcMain.handle('work-video:reveal', (_e, workId) => {
  try {
    const id = String(workId == null ? '' : workId).trim();
    if (!id) return { ok: false, error: 'missing-work-id' };
    const r = getWorkFinalVideo(id);
    if (!r || r.ok !== true || !r.path) {
      return {
        ok: false,
        error: (r && r.error) || 'no-final-video',
        detail: String((r && r.detail) || ''),
        workId: id
      };
    }
    try {
      shell.showItemInFolder(r.path);
    } catch (e) {
      return { ok: false, error: 'reveal-failed', detail: String((e && e.message) || e), workId: id };
    }
    _workVideoDiag('ipc.work-video.asset.revealed', { workId: id, fileName: path.basename(r.path) });
    // 只回文件名，绝不回绝对路径
    return { ok: true, workId: id, fileName: path.basename(r.path) };
  } catch (e) {
    _workVideoDiagError('ipc.work-video.asset.reveal-exception', { error: String((e && e.message) || e) });
    return { ok: false, error: 'exception', detail: String((e && e.message) || e) };
  }
});

// v1.8：「我的作品」GitHub 数据刷新（v1.10：仅 Star）
//   - 只刷新"url 是 GitHub"的真实作品（示例作品 isSample 跳过）
//   - Promise.allSettled：单 repo 失败不影响其他
//   - 404 / 403 / 网络异常 → 保留旧数据（前端不做清空）
//   - 失败时输出 [GitHub Stats][Stars] 结构化日志，**绝不打印完整 Token**
//
// Star 数据来源（按需求清单）：
//   - GET https://api.github.com/repos/{owner}/{repo} → stargazers_count
//   - 公开仓库无 token 也可访问；优先复用当前 Token 提升 rate limit（5000/h vs 60/h）
//   - owner / repo 来自作品链接 URL 解析（ghRepoPart），与 GitHub Publisher 的
//     publishRepo 完全独立——发布仓库用哪个账号 / 哪个仓库，Star 永远看作品链接
//
// 隔离原则：
//   - 这里只读 oauth-github record 里的 Token 用于 Star 限流提升；Token 仅作 Authorization 头
//   - 不写回 publisher / 不修改 Token 存储 / 不要求用户重新绑定
//   - 复用既有 fetchGithubMeta：它已支持可选 Authorization header
// ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001：主进程侧并发上限（任务书 §四.3）。
//   改造前 refreshGithubStats 是 Promise.allSettled(targets.map(...)) = N 个作品全并发。
const STATS_CONCURRENCY = 3;

// allSettled 语义 + **保序** + 并发上限的 map：
//   - 返回数组与 items 一一对应（refreshGithubStats 后续用 `results[i] / targets[i]` 配对，
//     顺序**必须**保持不变）；
//   - 每个元素形如 { status:'fulfilled', value } 或 { status:'rejected', reason }，
//     与 Promise.allSettled 完全同构；
//   - 任意单个失败不影响其他（各自 try/catch 到 rejected，不中断整批）；
//   - 批次之间用 await 让出事件循环，**不阻塞**主进程界面。
async function mapWithConcurrency(items, limit, worker) {
  var list = Array.isArray(items) ? items : [];
  var out = new Array(list.length);
  var idx = 0;
  function next() {
    if (idx >= list.length) return Promise.resolve();
    var i = idx++;
    return Promise.resolve()
      .then(function () { return worker(list[i], i); })
      .then(
        function (v) { out[i] = { status: 'fulfilled', value: v }; },
        function (e) { out[i] = { status: 'rejected', reason: e }; }
      )
      .then(next);
  }
  var runners = [];
  var n = Math.max(1, Math.min(limit || 1, list.length));
  for (var k = 0; k < n; k++) runners.push(next());
  await Promise.all(runners);
  return out;
}

async function refreshGithubStats(works) {
  // v1.10：先全量记录每个作品的预处理路径（按需求六/十），再过滤 targets
  //   这样作品链接为空 / 不是 GitHub URL 的情况也能在日志里看到
  try {
    console.warn('[GitHub Stats][Stars] === refresh start === workCount=' + ((works||[]).length));
    (works || []).forEach(function(w) {
      if (!w || !w.id) return;
      var looksLikeGh = typeof w.url === 'string' && /github\.com/i.test(w.url || '');
      var parsed = looksLikeGh ? ghRepoPart(w.url) : null;
      console.warn('  [pre-check] workId=' + w.id + ' workName="' + (w.name || '') + '" workLink="' + (w.url || '') + '" looksLikeGitHub=' + looksLikeGh + ' parsedOwner=' + (parsed ? parsed.split('/')[0] : '<n/a>') + ' parsedRepo=' + (parsed ? parsed.split('/')[1] : '<n/a>'));
    });
  } catch(_e) {}

  var targets = (works || []).filter(function(w){
    // ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001：新增 `w.wantGh !== false`。
    //   渲染层按 1h TTL 判定「这个作品的 GitHub 数据还新鲜」时会传 wantGh:false，
    //   这里据此**跳过** GitHub 请求（否则 TTL 形同虚设，每次进入页面都会重复请求）。
    //   向后兼容：旧 IPC 'works:refresh-github-stats' 的入参不带 wantGh（undefined !== false）
    //   → 行为与改造前完全一致。
    return w && w.id && typeof w.url === 'string' && /github\.com/i.test(w.url) && w.wantGh !== false;
  });
  // 无 GitHub 目标时**不再 return** —— 早期版本在这里 return [] 会让
  // 「只发布到 YouTube、没有 GitHub 链接」的作品永远走不到下面的 YouTube 段，
  // 播放量永远查不到（且 updates 为空，前端连失败原因都收不到）。
  // 现在只跳过 GitHub 查询与其后续处理（results 为空数组，forEach 自然空转）。
  if (!targets.length) {
    try { console.warn('[GitHub Stats][Stars] === no GitHub targets, skip GitHub stats only ==='); } catch(_e) {}
  }

  // 有 token 就带上 Authorization（公开仓库访问 + 提升 rate limit：60/h → 5000/h）
  // 不打印 token 任何字符
  // v1.21：Token 统一来自 oauth-github record（设置 → GitHub 发布 写入）
  var optToken = '';
  if (targets.length) {
    try {
      var _ghRec = await oauth.getTokenForInternal('github');
      optToken = (_ghRec && _ghRec.access_token) || '';
    } catch (_e) {}
  }
  var hasToken = !!optToken;
  if (targets.length) {
    try { console.warn('[GitHub Stats][Stars] tokenStatus=' + (hasToken ? 'configured (auth header will be sent)' : 'empty (公开仓库仍可访问)')); } catch(_e) {}
  }

  var results = await mapWithConcurrency(targets, STATS_CONCURRENCY, async function(w){
    var repo = ghRepoPart(w.url);
    if (!repo) throw new Error('invalid github url: ' + w.url);

    // ---------- Stars ----------
    var stars = null;
    var starsError = null;
    var starsHttpStatus = null;
    var starsGhMessage = null;
    var starsErrorKind = null; // 'http' | 'network' | 'parse' | 'no-field'
    var starsErrorCode = null; // e.g. 'ECONNRESET' / 'ENOTFOUND'
    var starsErrorName = null; // e.g. 'TypeError' / 'AbortError'
    var fullName = repo;
    try {
      var meta = await fetchGithubMeta(repo, optToken || null);
      if (!meta || typeof meta.stars !== 'number') {
        starsErrorKind = 'no-field';
        throw new Error('no stars field in response');
      }
      stars = meta.stars;
      fullName = meta.title || repo;
      starsHttpStatus = 200;
    } catch (e1) {
      starsError = String((e1 && e1.message) || e1);
      starsErrorName = (e1 && e1.name) || null;
      // fetch failed（Node 22+）会把底层 cause 暴露在 error.cause
      if (e1 && e1.cause) {
        var cause = e1.cause;
        if (cause.code) starsErrorCode = String(cause.code);
        if (!starsErrorCode && cause.message) {
          // 例如 "fetch failed" 的 cause 可能是 AggregateError 或一个 errno-like 对象
          starsErrorCode = cause.message.split(/[\n:]/)[0] || null;
        }
      }
      // v1.10：fetchGithubMeta 把 HTTP status / GitHub message 挂在 err.* 属性上（避免重复拼接）
      if (e1 && typeof e1.httpStatus === 'number') starsHttpStatus = e1.httpStatus;
      if (e1 && typeof e1.ghMessage === 'string' && e1.ghMessage) starsGhMessage = e1.ghMessage;
      // 推断错误类型
      if (starsHttpStatus != null) {
        starsErrorKind = 'http';
      } else if (starsErrorName === 'AbortError') {
        starsErrorKind = 'timeout';
      } else if (starsErrorCode || /fetch failed|Failed to fetch|ECONNRESET|ENOTFOUND|ETIMEDOUT|ERR_NETWORK|net::ERR_/i.test(starsError || '')) {
        starsErrorKind = 'network';
      } else {
        starsErrorKind = 'parse';
      }
    }

    // ---------- Downloads (releases assets download_count 累加；带分页) ----------
    var downloads = null;
    var downloadsError = null;
    var downloadsHttpStatus = null;
    var downloadsErrorKind = null;
    var downloadsErrorCode = null;
    var downloadsErrorName = null;
    var downloadsGhMessage = null;
    var downloadsReleaseCount = 0;
    var downloadsAssetCount = 0;
    var downloadsPages = 0;
    var downloadsSkippedSourceCode = 0;
    var downloadsSkippedNonInstaller = 0;
    try {
      var dl = await fetchGithubReleaseDownloads(repo, optToken || null);
      downloads = dl.sum;
      downloadsReleaseCount = dl.releaseCount;
      downloadsAssetCount = dl.assetCount;
      downloadsPages = dl.pages;
      downloadsSkippedSourceCode = dl.skippedSourceCodeCount || 0;
      downloadsSkippedNonInstaller = dl.skippedNonInstallerCount || 0;
    } catch (e2) {
      downloadsError = String((e2 && e2.message) || e2);
      downloadsErrorName = (e2 && e2.name) || null;
      if (e2 && e2.cause) {
        var cause2 = e2.cause;
        if (cause2.code) downloadsErrorCode = String(cause2.code);
        if (!downloadsErrorCode && cause2.message) {
          downloadsErrorCode = cause2.message.split(/[\n:]/)[0] || null;
        }
      }
      if (e2 && typeof e2.httpStatus === 'number') downloadsHttpStatus = e2.httpStatus;
      if (e2 && typeof e2.ghMessage === 'string' && e2.ghMessage) downloadsGhMessage = e2.ghMessage;
      if (downloadsHttpStatus != null) downloadsErrorKind = 'http';
      else if (downloadsErrorName === 'AbortError') downloadsErrorKind = 'timeout';
      else if (downloadsErrorCode || /fetch failed|Failed to fetch|ECONNRESET|ENOTFOUND|ETIMEDOUT|ERR_NETWORK|net::ERR_/i.test(downloadsError || '')) downloadsErrorKind = 'network';
      else downloadsErrorKind = 'parse';
    }

    return {
      id: w.id,
      workName: w.name || '',
      workLink: w.url,
      owner: repo.split('/')[0],
      repo: repo.split('/')[1],
      full_name: fullName,
      hasToken: hasToken,
      stars: stars,
      stars_error: starsError,
      stars_http_status: starsHttpStatus,
      stars_gh_message: starsGhMessage,
      stars_error_kind: starsErrorKind,
      stars_error_code: starsErrorCode,
      stars_error_name: starsErrorName,
      downloads: downloads,
      downloads_error: downloadsError,
      downloads_http_status: downloadsHttpStatus,
      downloads_gh_message: downloadsGhMessage,
      downloads_error_kind: downloadsErrorKind,
      downloads_error_code: downloadsErrorCode,
      downloads_error_name: downloadsErrorName,
      downloads_release_count: downloadsReleaseCount,
      downloads_asset_count: downloadsAssetCount,
      downloads_pages: downloadsPages,
      downloads_skipped_source_code_count: downloadsSkippedSourceCode,
      downloads_skipped_non_installer_count: downloadsSkippedNonInstaller,
      visitors: null,
      visitors_error: 'disabled-by-v1.10-only-stars'
    };
  });

  var updates = [];
  (function () {
  if (!targets.length) return;   // 无 GitHub 目标 → 跳过 GitHub 结果组装；YouTube 段仍会继续
  results.forEach(function(r, i){
    var w = targets[i];
    if (r.status === 'fulfilled'){
      var v = r.value;
      // 统一日志：[GitHub Stats][Stars] 格式（按需求六）
      try {
        console.warn('[GitHub Stats][Stars]');
        console.warn('  workId: ' + (w.id || ''));
        console.warn('  workName: ' + (v.workName || w.name || ''));
        console.warn('  workLink: ' + (v.workLink || ''));
        console.warn('  parsedOwner: ' + (v.owner || ''));
        console.warn('  parsedRepo: ' + (v.repo || ''));
        console.warn('  request: GET /repos/' + (v.owner || '') + '/' + (v.repo || ''));
        console.warn('  hasToken: ' + (v.hasToken ? 'true' : 'false'));
        console.warn('  HTTP status: ' + (v.stars_http_status == null ? 'n/a' : v.stars_http_status));
        if (typeof v.stars === 'number') {
          console.warn('  stargazers_count: ' + v.stars);
        } else {
          console.warn('  stargazers_count: <failed>');
          console.warn('  error: ' + (v.stars_error || 'unknown'));
          if (v.stars_gh_message) console.warn('  gh_message: ' + v.stars_gh_message);
        }
      } catch(_e) {}

      // v1.10 整体更新结果：stars 或 downloads 任何一个成功就算 ok:true
      //   （前端按字段 saveWork，PATCH 语义不会覆盖 name/type/url 等基础字段）
      //   - 单独看 stars：null 表示这次拉取失败 → 前端保留旧值
      //   - 单独看 downloads：null 表示这次拉取失败 → 前端保留旧值
      var starsOk = v.stars != null;
      var downloadsOk = v.downloads != null;
      var anyOk = starsOk || downloadsOk;

      if (anyOk) {
        // 构造更新 payload（仅包含真正成功的字段 + 状态文本）
        var u = {
          id: w.id,
          ok: true,
          full_name: v.full_name
        };
        if (starsOk) {
          u.stars = v.stars;
          u.stars_error = null;
        } else {
          u.stars_error = v.stars_error;
        }
        if (downloadsOk) {
          u.downloads = v.downloads;
          u.downloads_release_count = v.downloads_release_count;
          u.downloads_asset_count = v.downloads_asset_count;
          u.downloads_pages = v.downloads_pages;
          u.downloads_error = null;
        } else {
          u.downloads_error = v.downloads_error;
        }
        u.visitors = null;
        u.visitors_error = 'disabled-by-v1.10-only-stars';
        updates.push(u);
        // 持久化成功的字段（PATCH 语义：只传 id+star+dl，不会覆盖 name/type/url）
        var persist = { id: w.id };
        if (starsOk) persist.star = v.stars;
        if (downloadsOk) persist.dl = v.downloads;
        if (starsOk || downloadsOk) {
          try { store.saveWork(persist); } catch(_e){}
        }
        // 单字段失败在 console 留痕
        if (!starsOk) {
          try {
            console.warn('[GitHubStats]', (w.id || w.url || ''), 'stars failed:',
              'kind=' + (v.stars_error_kind || '?'),
              'code=' + (v.stars_error_code || '-'),
              'name=' + (v.stars_error_name || '-'),
              'http=' + (v.stars_http_status == null ? '-' : v.stars_http_status),
              'msg=' + (v.stars_error || 'unknown')
            );
          } catch(_e) {}
        }
        if (!downloadsOk) {
          try {
            console.warn('[GitHubStats]', (w.id || w.url || ''), 'downloads failed:',
              'kind=' + (v.downloads_error_kind || '?'),
              'code=' + (v.downloads_error_code || '-'),
              'name=' + (v.downloads_error_name || '-'),
              'http=' + (v.downloads_http_status == null ? '-' : v.downloads_http_status),
              'msg=' + (v.downloads_error || 'unknown')
            );
          } catch(_e) {}
        }
      } else {
        // stars + downloads 都失败 → ok:false
        var failParts = [];
        if (v.stars_error) failParts.push('Star: ' + v.stars_error);
        if (v.downloads_error) failParts.push('Downloads: ' + v.downloads_error);
        var failMsg = failParts.length ? failParts.join(' / ') : 'unknown';
        if (v.stars_gh_message) failMsg += '（GitHub stars: ' + v.stars_gh_message + '）';
        if (v.downloads_gh_message) failMsg += '（GitHub downloads: ' + v.downloads_gh_message + '）';
        try { console.warn('[GitHubStats]', (w.id || w.url || ''), 'all failed:', failMsg); } catch(_e){}
        updates.push({
          id: w.id,
          ok: false,
          error: failMsg,
          status: v.stars_http_status != null ? v.stars_http_status : v.downloads_http_status,
          kind: v.stars_error_kind || v.downloads_error_kind,
          code: v.stars_error_code || v.downloads_error_code,
          errorName: v.stars_error_name || v.downloads_error_name,
          gh_message: v.stars_gh_message || v.downloads_gh_message
        });
      }
    } else {
      var msg = String((r.reason && r.reason.message) || r.reason || 'unknown error');
      try { console.warn('[GitHubStats]', (w.id || w.url || ''), 'refresh failed:', msg); } catch(_e){}
      updates.push({ id: w.id, ok: false, error: msg });
    }
  });
  })();
  try { console.warn('[GitHub Stats][Stars] === refresh done === ok=' + updates.filter(function(u){return u.ok;}).length + ' failed=' + updates.filter(function(u){return !u.ok;}).length); } catch(_e) {}

  // ---------- YouTube 播放量（独立于 GitHub 统计；单作品失败不影响其他，绝不伪造 0） ----------
  // 前端按作品逐个决定是否要拉（wantYt）：无有效缓存 / 缓存过期 / 手动刷新时才为 true。
  var ytTargets = (works || []).filter(function (w) {
    if (!w || !w.id) return false;
    if (w.wantYt === false) return false;
    return !!(parseYoutubeVideoId(w.yt_url) || parseYoutubeVideoId(w.url));
  });
  if (ytTargets.length) {
    var ytToken = await resolveYoutubeAccessToken();
    try { console.warn('[YouTube Stats] === refresh start === targetCount=' + ytTargets.length + ' hasOAuthToken=' + (ytToken ? 'true' : 'false')); } catch (_e) {}
    var byId = {};
    updates.forEach(function (u) { if (u && u.id) byId[u.id] = u; });
    await Promise.allSettled(ytTargets.map(async function (w) {
      var vid = parseYoutubeVideoId(w.yt_url) || parseYoutubeVideoId(w.url);
      var entry = byId[w.id];
      if (!entry) { entry = { id: w.id, ok: true, ytOnly: true }; updates.push(entry); byId[w.id] = entry; }
      if (!ytToken) {
        // 未授权 / 缺少 readonly scope：不是数据错误，返回明确原因让前端提示去授权
        entry.yt_views_error = 'no-youtube-auth';
        entry.yt_reason = 'no-auth';
        try { console.warn('[YouTube Stats]', (w.id || ''), 'skipped: YouTube OAuth not authorized'); } catch (_e) {}
        return;
      }
      try {
        var yr = await fetchYoutubeViewCount(vid, ytToken);
        entry.yt_views = yr.views;
        entry.yt_updated_at = new Date().toISOString();
        // 主进程侧持久化（与 GitHub 一致的双保险；失败时前端保留旧缓存）
        try { store.saveWork({ id: w.id, yt_views: yr.views, yt_updated_at: entry.yt_updated_at }); } catch (_e) {}
        try { console.warn('[YouTube Stats]', (w.id || ''), 'videoId=' + vid, 'viewCount=' + yr.views); } catch (_e) {}
      } catch (ye) {
        entry.yt_views_error = String((ye && ye.message) || ye);
        entry.yt_reason = (ye && ye.ytReason) || 'unknown';
        if (ye && typeof ye.httpStatus === 'number') entry.yt_http_status = ye.httpStatus;
        try { console.warn('[YouTube Stats]', (w.id || ''), 'failed reason=' + entry.yt_reason, 'msg=' + entry.yt_views_error); } catch (_e) {}
      }
    }));
  }
  // GitHub 与 YouTube 都没有目标时返回空数组（前端 updates.forEach 空转，显示保持原值）。
  return updates;
}

// ============================================================
// YouTube 播放量统计（「我的作品」卡片第三栏「播放」）
//   - 只读公开数据：YouTube Data API v3 videos.list?part=statistics
//   - 认证：复用发布链路的 OAuth 凭证（Authorization: Bearer <access_token>），
//     令牌由 oauth.getValidAccessToken('youtube') 获取（过期自动 refresh）。
//     不再使用 ROKIT_YOUTUBE_API_KEY，也不新增任何配置项。
//   - 视频链接来源：作品 yt_url 字段优先；为空且作品 url 本身是 YouTube 链接时兜底解析
//   - 失败语义：抛错 / 返回 error，绝不伪造 0；前端保留旧缓存
//   - 私有视频拿不到 statistics 属于正常情况（video-not-found），不代表授权失效
// ============================================================

// 从常见 YouTube 链接中解析 videoId；非 YouTube 链接（如 GitHub 仓库）返回 null
// 支持：
//   https://www.youtube.com/watch?v=VIDEO_ID
//   https://youtu.be/VIDEO_ID
//   https://www.youtube.com/shorts/VIDEO_ID
//   https://www.youtube.com/embed/VIDEO_ID
function parseYoutubeVideoId(rawUrl) {
  if (!rawUrl) return null;
  var s = String(rawUrl).trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  var u;
  try { u = new URL(s); } catch (_e) { return null; }
  var host = String(u.hostname || '').toLowerCase();
  var id = '';
  if (host === 'youtu.be') {
    id = u.pathname.replace(/^\/+|\/+$/g, '').split('/')[0] || '';
  } else if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') {
    var parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    if (parts[0] === 'watch') {
      id = u.searchParams.get('v') || '';
    } else if (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') {
      id = parts[1] || '';
    }
  } else {
    return null; // 明确不是 YouTube 域名（GitHub 仓库链接等）—— 不得误识别
  }
  // YouTube videoId 规范：11 位 [A-Za-z0-9_-]
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  return id;
}

// 查询单个公开视频的总播放次数
// 认证：复用发布链路的 OAuth access_token（Authorization: Bearer），不再使用 API Key。
//   - URL 不带 key 参数；令牌只出现在请求头，绝不进 URL / 日志 / 返回值
//   - 沿用 fetchWithTimeout（googleOAuthFetch 不支持 AbortSignal，会丢失 10s 超时保护）
// 返回 { ok:true, views:Number }；失败抛错（err.httpStatus / err.ytReason 挂属性）
async function fetchYoutubeViewCount(videoId, accessToken) {
  if (!videoId) throw new Error('no-video-id');
  if (!accessToken) { var e0 = new Error('no-youtube-auth'); e0.ytReason = 'no-auth'; throw e0; }
  // part=statistics 是播放量的唯一来源；额外加 status 只是为了在诊断日志里读回
  //   视频**实际生效**的可见性（判断 public 是否被降级为 private），两者同属一次调用，
  //   YouTube Data API 仍只计 1 unit 配额，不改变播放量来源，也不新增任何请求。
  var api = 'https://www.googleapis.com/youtube/v3/videos?part=statistics,status&id='
    + encodeURIComponent(videoId);
  var res;
  try {
    res = await fetchWithTimeout(api, {
      headers: {
        'Accept': 'application/json',
        'Authorization': 'Bearer ' + accessToken
      }
    }, 10000);
  } catch (netErr) {
    var name = (netErr && netErr.name) || '';
    var msg = String((netErr && netErr.message) || netErr);
    var code = (netErr && netErr.cause && netErr.cause.code) ? String(netErr.cause.cause && netErr.cause.code || netErr.cause.code) : '';
    try { console.warn('[YouTube Stats] NETWORK ERROR videoId=' + videoId + ' name=' + name + ' msg=' + msg + ' code=' + (code || '-')); } catch (_e) {}
    var en = new Error('YouTube 网络错误（' + name + '）：' + msg + (code ? ' · code=' + code : ''));
    en.ytReason = 'network';
    throw en;
  }
  if (!res.ok) {
    // 400 → key 无效 / 请求非法；403 → 配额耗尽 / key 未启用 Data API（reason 在 error.errors[0].reason）
    var ytReason = '';
    var ytMsg = '';
    try {
      var eb = await res.json();
      if (eb && eb.error) {
        ytMsg = String(eb.error.message || '').slice(0, 200);
        var errs = eb.error.errors;
        if (Array.isArray(errs) && errs[0] && errs[0].reason) ytReason = String(errs[0].reason);
      }
    } catch (_e) {}
    try { console.warn('[YouTube Stats] HTTP ' + res.status + ' videoId=' + videoId + ' reason=' + (ytReason || '-') + ' msg=' + (ytMsg || '-')); } catch (_e) {}
    var eh = new Error('YouTube API HTTP ' + res.status + (ytReason ? '（' + ytReason + '）' : ''));
    eh.httpStatus = res.status;
    eh.ytReason = ytReason || (res.status === 403 ? 'forbidden' : 'http-' + res.status);
    eh.ytMessage = ytMsg;
    throw eh;
  }
  var j = await res.json().catch(function () { return null; });
  if (!j || !Array.isArray(j.items)) {
    var ep = new Error('YouTube 响应解析失败');
    ep.ytReason = 'parse';
    throw ep;
  }
  if (!j.items.length) {
    // 视频不存在 / 已删除 / 非公开 —— 不是 0，是无数据
    var enf = new Error('YouTube 视频不存在或不可公开访问');
    enf.ytReason = 'video-not-found';
    throw enf;
  }
  var stats = j.items[0] && j.items[0].statistics;
  var vc = stats && stats.viewCount;
  // 脱敏诊断日志：只记录 videoId / HTTP 状态 / items 数 / viewCount 原始值与类型 /
  //   视频实际可见性。**绝不**记录 access_token / refresh_token / client_secret，
  //   也不记录 Authorization 请求头。目的是区分「API 真的返回 0」与「响应结构异常」。
  try {
    var _it = j.items[0] || {};
    var _ps = (_it.status && _it.status.privacyStatus) || '<absent>';
    console.warn('[YouTube Stats] response ok'
      + ' videoId=' + videoId
      + ' http=' + res.status
      + ' items=' + j.items.length
      + ' returnedId=' + (_it.id || '<absent>')
      + ' privacyStatus=' + _ps
      + ' viewCountRaw=' + (vc === undefined ? '<undefined>' : String(vc))
      + ' viewCountType=' + (vc === undefined ? '<undefined>' : typeof vc)
    );
  } catch (_e) {}
  if (vc === undefined || vc === null || vc === '') {
    var env2 = new Error('YouTube 响应缺 viewCount 字段');
    env2.ytReason = 'no-field';
    throw env2;
  }
  var views = Number(vc);
  if (!isFinite(views) || views < 0) {
    var eb2 = new Error('YouTube viewCount 非法：' + String(vc).slice(0, 40));
    eb2.ytReason = 'parse';
    throw eb2;
  }
  return { ok: true, views: Math.floor(views) };
}

// 取当前可用的 YouTube access_token（复用发布链路的 OAuth 凭证）
//   - 直接调用 oauth.getValidAccessToken('youtube')：过期自动 refresh，失败返回 null
//   - 不再依赖 ROKIT_YOUTUBE_API_KEY，也不再新增任何配置项
//   - 令牌只在 Main 进程内流转，绝不写入日志 / 返回值 / 配置文件
//   - 作用域校验：仅做只读诊断，缺失时如实上报，**不自动触发重新授权**
async function resolveYoutubeAccessToken() {
  var tok = null;
  try {
    tok = await oauth.getValidAccessToken('youtube');
  } catch (_e) {
    tok = null;
  }
  if (!tok || typeof tok !== 'string') return null;

  // 只读诊断：确认令牌是否带 youtube.readonly（读 statistics 需要）。
  // 注意：这里只判断并记录，绝不因为缺失而发起授权或刷新。
  var hasReadonly = true;
  try {
    var rec = await oauth.getTokenForInternal('youtube');
    var scopeText = (rec && rec.scope) ? String(rec.scope) : '';
    // 拿不到 scope 字段时不做悲观判断，避免误报
    if (scopeText) hasReadonly = /youtube\.readonly/.test(scopeText);
  } catch (_e) { /* 忽略：诊断失败不影响取数 */ }
  try {
    console.warn('[YouTube Stats] OAuth token ready (readonly scope present=' + hasReadonly + ')');
  } catch (_e) {}
  if (!hasReadonly) return null;
  return tok;
}


// v1.10：fetchGithubReleaseDownloads
//   - 累加所有 Release 的 assets[].download_count（按需求一）
//   - 必须带分页（GitHub 每页最多 100 条；很多项目 > 100 个 release）
//   - 公开仓库无 token 也能访问
//   - 错误响应把 status / ghMessage / requestUrl 挂在 err 属性上（与 fetchGithubMeta 一致）
//   - 401/403/404 → err.httpStatus；不重试、不 fallback
//   - 至少给每个 release / asset 输出可定位的日志
async function fetchGithubReleaseDownloads(ownerRepo, token) {
  var slash = String(ownerRepo || '').indexOf('/');
  var owner = slash >= 0 ? String(ownerRepo).slice(0, slash) : String(ownerRepo);
  var repo  = slash >= 0 ? String(ownerRepo).slice(slash + 1) : '';
  var baseHeaders = { 'User-Agent': 'tuiguang-huojian/1.0', 'Accept': 'application/vnd.github+json' };
  var authedHeaders = token ? Object.assign({}, baseHeaders, { 'Authorization': 'Bearer ' + token }) : baseHeaders;
  var perPage = 100;
  var maxPages = 20; // 防御性上限：避免分页循环失控（100 × 20 = 2000 releases）

  // 识别 GitHub 自动生成的 "Source code"——这是 GitHub UI 上不算用户下载的内部产物
  // 用户也可能手动上传名字相近的 .zip/.tar.gz（例如便携包），白名单扩展名优先
  function isGithubAutoSourceCode(name) {
    if (!name) return false;
    var n = String(name);
    return /source[\s_.-]*code/i.test(n);
  }
  // 安装包扩展名白名单（大小写不敏感；不含 "Source code" 才算）
  function isInstallerAsset(name) {
    if (!name) return false;
    if (isGithubAutoSourceCode(name)) return false;
    return /\.(exe|msi|dmg|appimage|pkg|deb|rpm|apk|zip|tar\.gz|tar\.bz2|tar\.xz|7z|rar)$/i.test(String(name));
  }

  var sum = 0;
  var releaseCount = 0;
  var installerAssetCount = 0;
  var skippedSourceCodeCount = 0;
  var skippedNonInstallerCount = 0;
  var pages = 0;
  var lastUrl = '';

  for (var page = 1; page <= maxPages; page++) {
    var api = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/releases?per_page=' + perPage + '&page=' + page;
    lastUrl = api;
    var res;
    try {
      res = await fetchWithTimeout(api, { headers: authedHeaders }, 15000);
    } catch (netErr) {
      var name = (netErr && netErr.name) || '';
      var msg = String((netErr && netErr.message) || netErr);
      var code = '';
      if (netErr && netErr.cause && netErr.cause.code) code = String(netErr.cause.code);
      try {
        console.warn('[GitHub Stats][Downloads] NETWORK ERROR');
        console.warn('  requestUrl: ' + api);
        console.warn('  name: ' + name);
        console.warn('  message: ' + msg);
        console.warn('  code: ' + (code || '-'));
      } catch(_e) {}
      var tail = code ? (' · code=' + code) : '';
      var errN = new Error('GitHub 网络错误（' + name + '）：' + msg + tail);
      errN.requestUrl = api;
      throw errN;
    }
    pages = page;
    if (res.status === 404) {
      // 仓库没有 release / 私有仓库匿名 → 视为 0（不是错误）
      try {
        console.warn('[GitHub Stats][Downloads] 404 - treating as 0 downloads');
        console.warn('  requestUrl: ' + api);
      } catch(_e) {}
      return { sum: 0, releaseCount: 0, assetCount: 0, pages: page };
    }
    if (!res.ok) {
      var ghMsg = '';
      var ghDocUrl = '';
      try {
        var errBody = await res.text();
        try {
          var errJson = JSON.parse(errBody);
          if (errJson && typeof errJson.message === 'string') ghMsg = errJson.message;
          if (errJson && typeof errJson.documentation_url === 'string') ghDocUrl = errJson.documentation_url;
        } catch (_e) {
          ghMsg = String(errBody || '').slice(0, 200);
        }
      } catch (_e) {}
      try {
        console.warn('[GitHub Stats][Downloads] ERROR BODY');
        console.warn('  status: ' + res.status);
        console.warn('  message: ' + (ghMsg || '(none)'));
        console.warn('  documentation_url: ' + (ghDocUrl || '(none)'));
      } catch(_e) {}
      var errH = new Error('GitHub API HTTP ' + res.status);
      errH.httpStatus = res.status;
      errH.ghMessage = ghMsg || '';
      errH.ghDocUrl = ghDocUrl || '';
      errH.requestUrl = api;
      throw errH;
    }
    var arr = await res.json().catch(function () { return null; });
    if (!Array.isArray(arr) || arr.length === 0) {
      // 第一页就是空 → 没有更多 release，停止
      break;
    }
    // 累加本页（仅 installer 资产；排除自动 source code 和非安装包扩展名）
    for (var i = 0; i < arr.length; i++) {
      releaseCount++;
      var relAssets = (arr[i] && arr[i].assets) || [];
      for (var j = 0; j < relAssets.length; j++) {
        var asset = relAssets[j];
        if (!asset || !asset.name) continue;
        if (isGithubAutoSourceCode(asset.name)) {
          skippedSourceCodeCount++;
          continue;
        }
        if (!isInstallerAsset(asset.name)) {
          skippedNonInstallerCount++;
          continue;
        }
        var c = Number(asset.download_count) || 0;
        if (c > 0) sum += c;
        installerAssetCount++;
      }
    }
    // 第一页日志详细输出（按需求二）
    if (page === 1) {
      try {
        console.warn('[GitHub Stats][Downloads]');
        console.warn('  owner: ' + owner);
        console.warn('  repo: ' + repo);
        console.warn('  requestUrl: ' + api);
        console.warn('  HTTP status: ' + res.status);
        console.warn('  releaseCount (page 1): ' + arr.length);
        arr.forEach(function (r, idx) {
          var a = (r.assets || []);
          var inst = a.filter(function (x) { return isInstallerAsset(x && x.name); });
          var sub = inst.reduce(function (s, x) { return s + (Number(x && x.download_count) || 0); }, 0);
          console.warn('  release#' + idx + ' tag=' + (r.tag_name || '(no tag)') + ' name="' + (r.name || '') + '" assets=' + a.length + ' (installer=' + inst.length + ' sum=' + sub + ')');
          a.forEach(function (x) {
            var tag = isGithubAutoSourceCode(x.name) ? ' [SKIP: source code]' : (isInstallerAsset(x.name) ? ' [INSTALLER]' : ' [skip: not installer]');
            console.warn('    - ' + (x.name || '(no name)') + ' download_count=' + (Number(x.download_count) || 0) + tag);
          });
        });
        var page1Sum = arr.reduce(function (s, r) {
          return s + ((r.assets || []).reduce(function (ss, x) {
            if (!isInstallerAsset(x && x.name)) return ss;
            return ss + (Number(x && x.download_count) || 0);
          }, 0));
        }, 0);
        console.warn('  sum (page 1, installer only): ' + page1Sum);
      } catch(_e) {}
    }
    // 不足一页说明没有更多 release 了，停止
    if (arr.length < perPage) break;
  }
  if (pages >= maxPages) {
    try { console.warn('[GitHub Stats][Downloads] reached maxPages=' + maxPages + ' safety cap'); } catch(_e) {}
  }
  try {
    console.warn('[GitHub Stats][Downloads] done: sum=' + sum + ' releaseCount=' + releaseCount + ' installerAssetCount=' + installerAssetCount + ' skippedSourceCode=' + skippedSourceCodeCount + ' skippedNonInstaller=' + skippedNonInstallerCount + ' pages=' + pages + ' lastUrl=' + lastUrl);
  } catch(_e) {}
  return {
    sum: sum,
    releaseCount: releaseCount,
    assetCount: installerAssetCount,
    skippedSourceCodeCount: skippedSourceCodeCount,
    skippedNonInstallerCount: skippedNonInstallerCount,
    pages: pages
  };
}

// v1.10：fetchGithubTrafficVisitors 已废弃（"我的作品" 不再计算访客指标）。
//   保留注释以备未来回滚。
//   它们本身的功能正确性，便于未来回滚时不需要重写。
ipcMain.handle('works:refresh-github-stats', async (_e, works) => {
  try {
    var updates = await refreshGithubStats(works || []);
    return { ok: true, updates: updates };
  } catch (e) {
    var em = String((e && e.message) || e);
    try { console.warn('[GitHubStats] IPC handler error:', em); } catch(_e){}
    return { ok: false, error: em };
  }
});

// ============================================================
// ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001：后台调度刷新
//   渲染层只「发起」，主进程后台执行，完成后通过 webContents.send 推送回渲染层。
//   - **立即返回** { ok:true, scheduled:true|false }，不等待任何网络；
//   - 去重：同一作品已在请求中（inflight）→ 跳过；
//   - 防抖：同一作品在 STATS_DEBOUNCE_MS（30s）内被再次调度 → 跳过；
//   - 结果**一定落库**（refreshGithubStats 内部 store.saveWork），用户已离开页面也照写，
//     下次进入页面直接读到；
//   - 每个批次结束**必定**推送一次 { updates, done:true }，渲染层据此恢复按钮/非阻断视觉。
// ============================================================
const STATS_DEBOUNCE_MS = 30000;
const STATS_PUSH_CHANNEL = 'works:stats-updated';
const _statsInflight = new Set();      // key: workId + '|' + 平台
const _statsLastScheduled = new Map(); // workId|平台 -> 上次调度时间戳

function _statsKey(workId, platform) { return String(workId) + '|' + platform; }

function _sendStatsUpdated(payload) {
  try {
    var win = mainWindow;
    if (!win || win.isDestroyed()) return false;
    var wc = win.webContents;
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return false;
    wc.send(STATS_PUSH_CHANNEL, payload);
    return true;
  } catch (e) {
    try { console.warn('[GitHubStats] push failed:', String((e && e.message) || e)); } catch (_e) {}
    return false;
  }
}

ipcMain.handle('works:schedule-stats-refresh', async (_e, payload) => {
  try {
    var req = payload || {};
    var works = Array.isArray(req.works) ? req.works : (Array.isArray(payload) ? payload : []);
    var now = Date.now();
    var accepted = [];
    var skipped = 0;

    works.forEach(function (w) {
      if (!w || !w.id) { skipped++; return; }
      var wants = [];
      // GitHub 目标：与 refreshGithubStats 的 targets 过滤同语义
      if (typeof w.url === 'string' && /github\.com/i.test(w.url) && w.wantGh !== false) wants.push('gh');
      // YouTube 目标：与 refreshGithubStats 的 ytTargets 过滤同语义
      if (w.wantYt !== false && !!(parseYoutubeVideoId(w.yt_url) || parseYoutubeVideoId(w.url))) wants.push('yt');
      if (!wants.length) { skipped++; return; }

      var fresh = [];
      wants.forEach(function (p) {
        var key = _statsKey(w.id, p);
        if (_statsInflight.has(key)) return;
        var last = _statsLastScheduled.get(key) || 0;
        if (last && (now - last) < STATS_DEBOUNCE_MS) return;
        fresh.push({ key: key, platform: p });
      });
      if (!fresh.length) { skipped++; return; }

      fresh.forEach(function (f) { _statsInflight.add(f.key); _statsLastScheduled.set(f.key, now); });
      accepted.push(w);
    });

    if (!accepted.length) {
      // 全部被去重/防抖/无需刷新跳过 → 仍然推一次完成信号，让渲染层恢复 UI
      _sendStatsUpdated({ updates: [], done: true, skipped: skipped, scheduled: false });
      return { ok: true, scheduled: false, count: 0, skipped: skipped };
    }

    // 后台执行，**不等待**：立即把控制权还给渲染层
    setImmediate(function () {
      var keys = [];
      accepted.forEach(function (w) {
        keys.push(_statsKey(w.id, 'gh'));
        keys.push(_statsKey(w.id, 'yt'));
      });
      var updates = [];
      var err = null;
      refreshGithubStats(accepted).then(function (r) { updates = r || []; }, function (e) {
        err = String((e && e.message) || e);
        try { console.warn('[GitHubStats] background refresh failed:', err); } catch (_e) {}
      }).then(function () {
        keys.forEach(function (k) { _statsInflight.delete(k); });
        _sendStatsUpdated({ updates: updates, done: true, error: err });
      });
    });

    return { ok: true, scheduled: true, count: accepted.length, skipped: skipped };
  } catch (e) {
    var em2 = String((e && e.message) || e);
    try { console.warn('[GitHubStats] schedule handler error:', em2); } catch (_e) {}
    return { ok: false, error: em2 };
  }
});

ipcMain.handle('pubs:list', () => store.listPubs());
ipcMain.handle('pubs:add', (_e, r) => store.addPub(r));
// 删除发布记录：只接受渲染层传来的**稳定唯一标识**（pubs.id / pub_key）列表。
// 删除范围仅限本机 pubs 表；不删除作品、视频文件、平台授权，也不调用任何外部平台删除 API。
ipcMain.handle('pubs:delete', (_e, targets) => {
  const list = Array.isArray(targets) ? targets : [];
  if (!list.length) return { deleted: 0, ids: [], keys: [] };
  if (list.length > 1000) return { deleted: 0, ids: [], keys: [], error: '一次最多删除 1000 条记录' };
  const clean = list.map(function (t) {
    if (t === null || t === undefined) return null;
    if (typeof t === 'object') {
      return { id: (t.id === null || t.id === undefined) ? '' : String(t.id), pub_key: t.pub_key ? String(t.pub_key) : '' };
    }
    return { id: String(t), pub_key: '' };
  }).filter(Boolean);
  try {
    return store.deletePubs(clean);
  } catch (e) {
    const msg = (e && e.message) ? e.message : String(e);
    try { console.warn('[pubs:delete] failed:', msg); } catch (_e) {}
    return { deleted: 0, ids: [], keys: [], error: msg };
  }
});

// 撤销「标记已发布」：只删除**本次手动标记对应的那一条**发布记录。
//   - 只接受**完整的新格式四段式手动键** manual|<platform_id>|<scope>|<op_id>；
//     自动发布键（<platform_id>|<work_id>|<ts>）、首秀计划键（plan|...）、
//     旧三段式历史键（manual|<platform_id>|<scope>）以及其它非法键一律拒绝。
//   - 只调用 store.deleteManualPub(pubKey)（按完整 pub_key 精确删一条），
//     **不**走 pubs:delete（那是按 id / pub_key 批量删，不区分记录来源，
//     用它撤销会误删自动发布与首秀计划记录）。
//   - 删除范围仅限本机 pubs 表：不删除作品、视频文件、平台授权，
//     也不调用任何外部平台删除 API（撤销的是 Rokit 本地的"手动标记"记录）。
ipcMain.handle('pubs:revoke', (_e, pubKey) => {
  // ① Store 可用性：未初始化 / 数据库初始化失败（mode='error'）→ 直接失败，不碰 Store
  if (!store) return { ok: false, deleted: 0, error: '存储尚未初始化，无法撤销发布记录' };
  if (store.mode === 'error') return { ok: false, deleted: 0, error: '数据库初始化失败，无法撤销发布记录' };
  // ② 参数：必须是非空字符串
  if (typeof pubKey !== 'string') return { ok: false, deleted: 0, error: '缺少发布记录标识（pub_key 必须是字符串）' };
  const key = pubKey.trim();
  if (!key) return { ok: false, deleted: 0, error: '缺少发布记录标识（pub_key 不能为空）' };
  // ③ 键格式：只接受新格式四段式手动键。
  //    这里先做一层与 store 层一致的校验，好处是**非法键不会进入 Store**，
  //    错误信息更明确；store.deleteManualPub 内部仍有同样的兜底校验。
  const segs = key.split('|');
  const isManualOpKey = segs.length >= 4
    && segs[0] === 'manual'
    && !!segs[1]
    && segs[segs.length - 1].indexOf('mk_') === 0;
  if (!isManualOpKey) {
    return { ok: false, deleted: 0, error: '只能撤销手动标记的发布记录（需要完整的 manual|<platform_id>|<scope>|<op_id> 键）' };
  }
  // ④ 执行删除（Store 内部对异常/不存在/拒绝都会给出明确返回）
  try {
    const res = store.deleteManualPub(key) || {};
    // rejected=true：键不是新格式手动键（自动发布 / 首秀计划 / 旧三段式历史键）
    if (res.rejected === true) {
      return { ok: false, deleted: 0, error: '只能撤销手动标记的发布记录（该记录不是手动标记）' };
    }
    // deleted=0：键合法但记录不存在（重复撤销安全返回，不视为成功）
    if (!res.deleted) {
      return { ok: false, deleted: 0, error: '未找到对应的手动标记发布记录' };
    }
    return { ok: true, deleted: res.deleted, id: (res.id === undefined ? null : res.id), key: key };
  } catch (e) {
    const msg = (e && e.message) ? e.message : String(e);
    try { console.warn('[pubs:revoke] failed:', msg); } catch (_e) {}
    return { ok: false, deleted: 0, error: msg };
  }
});

// ---------- 推广渠道（增删改 + 连通性测试） ----------
ipcMain.handle('channels:list', () => store.listChannels());
ipcMain.handle('channels:save', (_e, c) => store.saveChannel(c));
ipcMain.handle('channels:delete', (_e, id) => store.deleteChannel(id));

// 自定义渠道连通性测试：仅对 kind='custom' 的渠道生效
//   - 优先尝试 webhook（POST JSON）；空则用 api_base（POST JSON）
//   - 发送最小 payload：{test:true, title, body, ts}
ipcMain.handle('channels:test', async (_e, payload) => {
  const url = payload && (payload.webhook || payload.api_base);
  if (!url || !/^https?:\/\//i.test(url)) {
    return { ok: false, error: '未填写有效的 API 地址或 Webhook URL' };
  }
  try {
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(payload.api_key ? { 'Authorization': 'Bearer ' + payload.api_key } : {})
      },
      body: JSON.stringify({
        test: true,
        title: 'Rokit 连接测试',
        body: '这是一条来自 Rokit 的测试消息，用于验证你的渠道接入是否成功。',
        ts: new Date().toISOString()
      })
    }, 9000);
    return {
      ok: res.ok,
      status: res.status,
      // 部分 webhook 服务会返回纯文本，仅截取前 200 字符避免日志爆炸
      preview: (await res.text().catch(function () { return ''; })).slice(0, 200)
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

// v1.5：渠道健康度批量探测（涵盖内置平台 + 自定义 webhook）
ipcMain.handle('channels:health', async (_e, channels) => {
  try { return await pubex.checkAllHealth(channels || store.listChannels()); }
  catch (e) { return { _error: String((e && e.message) || e) }; }
});

// ============================================================
// v1.5 新增 IPC：secrets / queue / feedback / recorder / video / github-release
// ============================================================

// ---------- 凭据 ----------
registerSecretsIpc(ipcMain, {
  secrets: secrets,
  getStore: function () { return store; },
  // Late-bound: aiCredentialService is created later during startup. Sharing
  // its Legacy Lock Manager serializes llm-api-key mutations against explicit
  // legacy migration without changing the AI provider call chain.
  acquireLegacyLock: function (key, opts) {
    if (!aiCredentialService || typeof aiCredentialService.acquireLegacyLock !== 'function') {
      return Promise.resolve({ ok: false, reasonCode: 'legacy_lock_unavailable' });
    }
    return aiCredentialService.acquireLegacyLock(key, opts);
  }
});

// v1.21：secrets:set-github-pat / secrets:clear-github-pat /
//   secrets:set-youtube-api-key / secrets:clear-youtube-api-key 已移除。
//   GitHub Token 改由 oauth:save-credential 写入（设置 → GitHub 发布）；
//   YouTube 改用 Google 官方 OAuth 授权（设置 → YouTube 发布）。
//   hasGithubPat / hasYoutubeApiKey 字段随之移除（前者依赖已被清理的 PAT 槽位，
//   后者依赖已删除的 Data API Key 输入框）—— GitHub 状态请改用 oauth:status('github')。

// v1.25（ROKIT-LEGACY-TTS-CLEANUP-001）：旧版独立在线 TTS（OpenAI TTS / ElevenLabs TTS）
//   的凭据 IPC、配置读写 IPC 已全部移除；遗留数据由启动清理处理（见 legacy-tts-cleanup.js）。

const WECHAT_SECRET_KEYS = {
  appId: 'wechat-app-id',
  appSecret: 'wechat-app-secret',
  thumbMediaId: 'wechat-thumb-media-id'
};

// 主进程内部读取公众号凭据（safeStorage 解密，只在 Main 内使用）。
// ★ 绝不把这里的结果通过 IPC 返回给 Renderer —— 微信接口调用全部在 Main 完成。
// v1.29：原先直接 require('keytar').getPassword 读明文槽位；现改为：
//   1) 优先读 safeStorage 密文主存（settings_kv）；
//   2) 回退到 keytar 密文镜像；
//   3) 再回退到旧版 keytar 明文槽位（迁移期兼容，迁移成功后即为空）。
//   任何一步失败都返回空对象（不抛），让调用方按「未配置」处理。
async function _directWechatRead() {
  const out = { appId: '', appSecret: '', thumbMediaId: '' };
  try {
    const creds = await wechatCredentialStore.loadCredentials();
    if (creds) {
      out.appId = creds.appId || '';
      out.appSecret = creds.appSecret || '';
      out.thumbMediaId = creds.thumbMediaId || '';
      return out;
    }
  } catch (e) {
    // safeStorage 不可用 / 主存损坏 —— 尝试旧版明文槽位兜底（迁移尚未完成时的过渡态）
    if (e && e.code === 'SAFE_STORAGE_UNAVAILABLE') {
      logger.warn('[wechat] safeStorage 不可用，公众号凭据无法安全解密', {
        error: String((e && e.message) || e)
      });
    } else {
      logger.warn('[wechat] 读取公众号凭据失败', { error: String((e && e.message) || e) });
    }
  }
  try {
    const legacy = await wechatCredentialStore.readLegacyPlaintextSlots();
    out.appId = legacy.appId || '';
    out.appSecret = legacy.appSecret || '';
    out.thumbMediaId = legacy.thumbMediaId || '';
  } catch (_e) { /* 兜底也失败 ⇒ 按未配置处理 */ }
  return out;
}

registerWechatCredentialsIpc(ipcMain, {
  credentialStore: wechatCredentialStore,
  directWechatRead: _directWechatRead,
  secretKeys: WECHAT_SECRET_KEYS
});

// v1.30（Rokit 账号接入）：注册 account:* IPC 通道。
//   Renderer 只能表达意图（申请验证码 / 注册 / 登录 / 退出 / 查询状态），
//   **拿不到** Access Token / Refresh Token —— 没有任何 load 类通道。
registerAccountIpc(ipcMain, {
  session: accountSession,
  credentialStore: accountCredentialStore
});

// 账号会话状态变化 → 转发给 Renderer（**只含非凭据字段**）。
//   会话失效 / 被吊销 / 账号被禁用时，Renderer 据此提示用户重新登录。
accountSession.onStatusChange((view) => {
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
      mainWindow.webContents.send('account:status-changed', view);
    }
  } catch (_e) { /* 主窗口可能已关闭 */ }
});

// v1.33（ROKIT-STAGE6-MESSAGE-FEEDBACK-001）：注册 message:* / feedback:* IPC 通道。
//   · Renderer 只能表达意图与读取展示数据，**拿不到**任何账号 Token；
//   · 消息与反馈的本地缓存读写只在 Main 内（Renderer 无法直接访问缓存表）。
registerMessageIpc(ipcMain, {
  service: messageService,
  store: store,
  // 消息变化 / 未读数变化 → 通知 Renderer（基线 §9.5）
  notifyRenderer: function (channel, payload) {
    try {
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
        mainWindow.webContents.send(channel, payload || {});
      }
    } catch (_e) { /* 主窗口可能已关闭 */ }
  }
});

// v1.34（阶段 7）：注册统计授权 / 标签统计 / 客户端版本 IPC 通道。
//   · Renderer 只能查询 / 切换授权、记录标签使用、查询最新版本；
//   · **拿不到**任何账号 Token，**不能**绕过授权直接上传标签。
registerStage7Ipc(ipcMain, {
  consent: statConsent,
  tagStats: tagStats
});

ipcMain.handle('wechat:draft-create', async (_e, payload) => {
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：公众号草稿创建的真实发布根
  //   （POST /cgi-bin/draft/add —— 写入公众号内容后台）。
  var wcGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'wechat', 'wechat:draft-create');
  if (!wcGate.allowed) {
    logger.warn('[wechat:draft-create] 发布被权限闸门拒绝', { reason: wcGate.reason, permission: wcGate.permission });
    return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('wechat', wcGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'wechat' });
  }
  // v1.29：凭据走 safeStorage 密文主存（解密只发生在 Main 内），与 status 显示的是同一份数据
  // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：**草稿创建绝不产生成功事件**。
  //   /draft/add 只把内容写入公众号「草稿箱」—— 用户还需要到后台手动群发。
  //   把它统计成「发布成功」会把草稿数冒充成发布数（任务 §五明确要求区分）。
  const direct = await _directWechatRead();
  return wechat.createDraft(direct, payload, (url, options) => fetchWithTimeout(url, options, 15000));
});

// 公众号连通性测试（只调 /token，不消耗写入配额）
ipcMain.handle('wechat:test-connection', async () => {
  const direct = await _directWechatRead();
  return wechat.testConnection(direct, (url, options) => fetchWithTimeout(url, options, 15000));
});

// 公众号图片上传（type=image）
// payload: { assetId?: string, filePath?: string, mime?: string }
//   - 如果给 assetId：与发布队列的 videoSource 同源（内部已注册的视频/图片资产）
//   - 如果给 filePath：直接读
// 设计：buffer 只在 main 内读完直接走 wechat.uploadImageMaterial，绝不出 main 边界。
ipcMain.handle('wechat:upload-image', async (_e, payload) => {
  const data = payload || {};
  let filePath = data.filePath || '';
  if (!filePath && data.assetId && videoSource && typeof videoSource.getInternalAsset === 'function') {
    var internal = videoSource.getInternalAsset(data.assetId);
    if (internal && internal.filePath) filePath = internal.filePath;
  }
  if (!filePath) return { ok: false, note: '缺少图片文件路径' };
  if (!fs.existsSync(filePath)) return { ok: false, note: '图片文件不存在：' + filePath };
  var stat = fs.statSync(filePath);
  var MAX_IMAGE = 10 * 1024 * 1024; // 公众号图文 image 素材：≤10MB
  if (stat.size > MAX_IMAGE) {
    return { ok: false, note: '图片超过 10MB 上限（公众号要求）', size: stat.size, max: MAX_IMAGE };
  }
  var buf = fs.readFileSync(filePath);
  var filename = path.basename(filePath);
  var mime = data.mime || guessImageMime(filename);
  var direct = await _directWechatRead();
  return wechat.uploadImageMaterial(
    direct,
    { buffer: buf, filename: filename, mime: mime },
    function (url, options) { return fetchWithTimeout(url, options, 60000); }
  );
});

ipcMain.handle('wechat:publish', async (_e, mediaId) => {
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：公众号正式发表
  //   （POST /cgi-bin/freepublish/submit）。当前渲染层未接线，但通道仍对外暴露
  //   ⇒ 闸门必须在这里，避免日后接线时绕过。
  var wcpGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'wechat', 'wechat:publish');
  if (!wcpGate.allowed) {
    logger.warn('[wechat:publish] 发布被权限闸门拒绝', { reason: wcpGate.reason, permission: wcpGate.permission });
    return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('wechat', wcpGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'wechat' });
  }
  const direct = await _directWechatRead();
  // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：**这里不产生成功事件**。
  //   publishDraft 返回的 status='publishing' 只表示微信**已受理**这次群发提交，
  //   最终成败由微信侧异步判定（/freepublish/get 的 publish_status）。
  //   ⇒ 成功事件只在「状态轮询确认 success」时产生（见 wechat:publish-status），
  //     否则会把「提交成功但群发失败」误统计成一次成功发布。
  return wechat.publishDraft(direct, mediaId, (url, options) => fetchWithTimeout(url, options, 15000));
});

ipcMain.handle('wechat:publish-status', async (_e, publishId) => {
  const direct = await _directWechatRead();
  // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：**这里不直接产生成功事件**。
  //   原因：公众号群发的成功判定由渲染层完成（它轮询本通道并据 publish_status 判定），
  //   渲染层确认成功后经 markPub → publish-event:report-success 上报，
  //   由 Main 统一创建事件（用户 ID 由会话确定、关联键用 pub_key 幂等去重）。
  //   ⇒ 若这里也发事件，同一次群发会被统计**两次**（关联键不同）。
  //   ★ 判定依据仍是微信 /freepublish/get 的 publish_status === 0（服务端确认群发成功），
  //     「提交成功」（status='publishing'）只代表**已受理**，绝不算成功。
  return wechat.getPublishStatus(direct, publishId, (url, options) => fetchWithTimeout(url, options, 15000));
});

function guessImageMime(filename) {
  var lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

// 按草稿 media_id 拉详情（不修改；用于 UI 验证「草稿确实写入了」）
ipcMain.handle('wechat:draft-get', async (_e, mediaId) => {
  const direct = await _directWechatRead();
  return wechat.getDraft(direct, mediaId, (url, options) => fetchWithTimeout(url, options, 15000));
});

// v1.21：secrets:migrate-plaintext IPC 已移除 —— renderer 从未调用它。
//   启动时的一次性明文迁移由 main 进程直接调 secrets.migratePlaintextApiKey(store)，
//   不经过 IPC 通道。

// ---------- OAuth（Phase 1：GitHub） ----------
// 不暴露任何读 token 的 channel；Renderer 只能触发流程 / 查询连接状态 / 断开
registerOauthIpc(ipcMain, {
  oauth: oauth,
  oauthNet: oauthNet,
  logger: logger
});

// ---------- 主推队列 ----------
ipcMain.handle('queue:schedule', async () => {
  try { return await queue.schedule(store); }
  catch (e) { return { error: String((e && e.message) || e) }; }
});

// ---------- 反馈：采集 + 分析 ----------
registerFeedbackIpc(ipcMain, {
  getStore: function () { return store; },
  collector: collector,
  analyzer: analyzer,
  chatComplete: chatComplete
});

// ---------- 录制 ----------
recorder.attachIpc(ipcMain);

// ---------- 手动录屏控制条（独立窗口） ----------
//   控制条是**独立 BrowserWindow**，不是主窗口的一部分 → 不会进入录制画面。
//   它只负责展示状态 + 转发点击；真正的录屏执行在主窗口 renderer 侧。
recorderControls.registerIpc(ipcMain, {
  getMainWindow: function () { return mainWindow; }
});

// ---------- 视频处理 ----------
video.attachIpc(ipcMain);

// ---------- GitHub L1 直发 ----------
// 找用户最近推送的仓库（兜底目标，给 step 2 没填链接时用）
ipcMain.handle('github:pick-repo', async () => {
  // v1.21：GitHub Token 只存在于 oauth-github record（设置 → GitHub 发布 写入）。
  //   旧的 github-pat 槽位已被 purgeLegacySecretSlots 清理，不再需要兜底读取。
  let token = null;
  try {
    const oauthRec = await oauth.getTokenForInternal('github');
    if (oauthRec && oauthRec.access_token) token = oauthRec.access_token;
  } catch (_e) {}
  if (!token) return { ok: false, error: 'no-token' };
  const r = await pubex.githubPickRepo(token);
  if (!r) return { ok: false, error: 'no-repos' };
  return { ok: true, owner: r.owner, repo: r.repo };
});

// v1.10：从已保存的 token record 读取 publishRepo（强约束发布目标）
//   - v1.21：GitHub Token 与发布仓库统一存在 oauth-github record 里
//   - 返回 null 表示「未配置发布仓库」
async function readPublishRepo() {
  try {
    const oauthRec = await oauth.getTokenForInternal('github');
    if (oauthRec && oauthRec.publishRepo && oauthRec.publishRepo.owner && oauthRec.publishRepo.repo) {
      return oauthRec.publishRepo;
    }
  } catch (_e) {}
  return null;
}

// 普通 GitHub 自动发布的文章提交入口（渲染层 window.autoPubGithub → github:put-file）。
// 首秀计划执行器复用同一个函数（由 createGithubPlanExecutor 注入），不另起一套提交逻辑。
async function githubPutFile(opts) {
  if (!opts) return { ok: false, error: 'no-opts' };
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：GitHub 文章提交的真实发布根。
  //   首秀计划执行器直接注入本函数（publishFile: githubPutFile）⇒ 闸门挂这里。
  var ghGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'github', 'githubPutFile');
  if (!ghGate.allowed) {
    logger.warn('[githubPutFile] 发布被权限闸门拒绝', { reason: ghGate.reason, permission: ghGate.permission });
    return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('github', ghGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'github' });
  }
  // v1.21：Token 统一来自 oauth-github record（设置 → GitHub 发布 写入）
  let token = null;
  let tokenSource = null;
  try {
    const oauthRec = await oauth.getTokenForInternal('github');
    if (oauthRec && oauthRec.access_token) {
      token = oauthRec.access_token;
      tokenSource = 'oauth';
    }
  } catch (_e) {}
  if (!token) {
    return {
      ok: false,
      error: 'no-token',
      detail: '未配置 GitHub Token。请到「设置 → GitHub 发布」添加 Personal Access Token（推荐，需勾选 Contents: Read and write）并填写发布仓库。'
    };
  }

  // v1.10：强制使用绑定时保存的 publishRepo 作为发布目标
  //   - 绝不根据作品链接 / 电脑 Git / 最近推送仓库猜测
  //   - 若未在绑定界面指定发布仓库，直接拒绝并提示用户去设置
  const publishRepo = await readPublishRepo();
  if (!publishRepo || !publishRepo.owner || !publishRepo.repo) {
    return {
      ok: false,
      error: 'no-publish-repo',
      detail: '请先在「推广渠道 → GitHub → 添加 Personal Access Token」时填写「发布仓库」并保存。Rokit 必须用你指定的仓库发布文章，不会根据其它线索猜测。'
    };
  }
  // 强制覆盖 opts.owner/repo：忽略前端传的 / 作品链接的解析结果
  const safeOpts = Object.assign({}, opts, {
    owner: publishRepo.owner,
    repo: publishRepo.repo
  });

  // v1.10：发布前安全诊断日志（绝不打印 token / Authorization）
  //   - 让你能直接看到：当前 token 属于哪个 GitHub 用户、本次实际目标 owner/repo
  //   - 这能确认"作品链接"和"发布目标"是否一致；不会改写 publisher 数据流
  try {
    const tokenKind = tokenSource === 'oauth' ? 'OAuth' : 'PAT';
    const tokenPrefix = String(token).slice(0, 4) + '***';
    let authedUser = '<probe-failed>';
    try {
      const probe = await fetchWithTimeout('https://api.github.com/user', {
        headers: {
          'Authorization': tokenSource === 'oauth' ? ('Bearer ' + token) : ('token ' + token),
          'Accept': 'application/vnd.github+json',
          'User-Agent': 'Rokit-L1/1.5'
        }
      }, 6000);
      if (probe.ok) {
        const j = await probe.json().catch(function () { return null; });
        authedUser = j && j.login ? String(j.login) : ('<HTTP ' + probe.status + '>');
      } else {
        authedUser = '<HTTP ' + probe.status + '>';
      }
    } catch (_e) { /* keep authedUser = '<probe-failed>' */ }
    const targetOwner = publishRepo.owner || '<missing>';
    const targetRepo = publishRepo.repo || '<missing>';
    let targetFullName = '<probe-failed>';
    try {
      const repoRes = await fetchWithTimeout(
        'https://api.github.com/repos/' + encodeURIComponent(targetOwner) + '/' + encodeURIComponent(targetRepo),
        {
          headers: {
            'Authorization': tokenSource === 'oauth' ? ('Bearer ' + token) : ('token ' + token),
            'Accept': 'application/vnd.github+json',
            'User-Agent': 'Rokit-L1/1.5'
          }
        },
        6000
      );
      if (repoRes.ok) {
        const j = await repoRes.json().catch(function () { return null; });
        if (j && j.full_name) targetFullName = String(j.full_name);
        else targetFullName = '<no full_name>';
      } else {
        targetFullName = '<HTTP ' + repoRes.status + '>';
      }
    } catch (_e) { /* keep targetFullName = '<probe-failed>' */ }
    try {
      logger.info('[GitHub Publisher] pre-flight', {
        tokenSource: tokenSource,
        tokenKind: tokenKind,
        tokenPrefix: tokenPrefix,
        authenticatedUser: authedUser,
        targetOwner: targetOwner,
        targetRepo: targetRepo,
        targetFullName: targetFullName,
        path: safeOpts.path || '',
        branch: safeOpts.branch || 'main'
      });
    } catch (_e) { /* logger 不可用也不影响发布 */ }
    // v1.10 兼容：受限环境（日志写不到 userData）也保证用户能看到诊断段
    try {
      console.error('[GitHub Publisher] pre-flight ' + JSON.stringify({
        tokenSource: tokenSource,
        tokenKind: tokenKind,
        tokenPrefix: tokenPrefix,
        authenticatedUser: authedUser,
        targetOwner: targetOwner,
        targetRepo: targetRepo,
        targetFullName: targetFullName,
        path: safeOpts.path || '',
        branch: safeOpts.branch || 'main'
      }));
    } catch (_e) { /* console 也不可用就放弃 */ }
  } catch (_e) { /* 诊断段绝不能影响发布主路径 */ }

  try {
    const r = await pubex.githubPutFile(token, safeOpts);
    if (r && r.ok) r.tokenSource = tokenSource;
    if (r && typeof r === 'object') {
      // 把实际发布的目标回传给 renderer（即使后端覆盖了 owner/repo，也告知前端真实去向）
      r.targetOwner = publishRepo.owner;
      r.targetRepo = publishRepo.repo;
      r.targetFullName = publishRepo.full_name || (publishRepo.owner + '/' + publishRepo.repo);
    }
    // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：GitHub 文章提交成功。
    //   ★ 判定依据 = GitHub Contents API 返回 ok（文件确实写进了仓库）。
    //   ★ **只在渲染层不可见时**才发事件（首秀计划执行器直接调用本函数）。
    //     普通自动发布走渲染层 ⇒ 由 markPub 落库后统一上报（避免重复计数）。
    //   ★ 注意：计划执行器在 createOnly 冲突时会走 needs_review 分支（那里 r.ok !== true），
    //     因此**不会**被误记为成功。
    if (r && r.ok && safeOpts.correlationKey) {
      try {
        publishEventEmitter.emitPublishSuccess('github', 'githubPutFile', { correlationKey: safeOpts.correlationKey });
      } catch (_e) { /* 统计异常绝不影响发布结果 */ }
    }
    return r;
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}
ipcMain.handle('github:put-file', (_e, opts) => githubPutFile(opts));

// ---------- GitHub 成品视频 + 封面上传 ----------
//
// 安全约束（与 video-source.js 的 caption:read-final / caption:save-final 完全一致）：
//   只接受 **受管成品视频目录** 里的文件（见 managedFinalVideoRoots()），
//   渲染层无法借此读取或上传任意本地文件。
//   最终成品视频没有 assetId（它不是 videoAsset 里的原始视频），所以只能用路径白名单约束。
//
// v1.22.3（受管成品目录）：受管目录有两个 ——
//   1) <userData>/temp/videos/final/   合成产出（临时产物，语义不变）
//   2) <userData>/work-videos/         与作品关联的成品视频（归档目录）
//   两个目录**任一**通过既有 path.relative 安全校验即接受；
//   校验规则本身完全不变（路径穿越防护 / 不接受目录本身 / 仅 .mp4 / 必须存在 / 必须非空）。
function managedFinalVideoRoots() {
  const roots = [];
  try {
    const ud = paths.getUserDataRoot(app);
    if (ud) {
      // 1) 合成产出的临时成品目录（原有语义，保持不变）
      roots.push(path.resolve(paths.getDataPathUnder(ud, paths.RELATIVE_DIRS.tempFinalVideos)));
      // 2) 与作品关联的成品视频目录（归档）
      roots.push(path.resolve(paths.getDataPathUnder(ud, paths.RELATIVE_DIRS.workVideos)));
    }
  } catch (_e) { /* 非 Electron 环境 / app 未就绪 → 无根 */ }
  return roots;
}

// 判断某个已解析路径是否落在**任一**受管成品目录之内（不要求文件存在）。
//   复用与既有校验完全一致的安全判定：
//     · 相对路径非空（目录本身不算合法文件）
//     · 不能以 '..' 开头（路径穿越）
//     · 不能是绝对路径
function isInsideManagedFinalDir(resolvedPath, roots) {
  const list = roots || managedFinalVideoRoots();
  for (let i = 0; i < list.length; i++) {
    const rel = path.relative(list[i], resolvedPath);
    if (!rel || rel.indexOf('..') === 0 || path.isAbsolute(rel)) continue;
    return true;
  }
  return false;
}

function resolveFinalVideoFile(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return { ok: false, error: 'no-final-video', detail: '尚未生成成品视频，请先完成字幕与配音生成' };
  }
  const resolved = path.resolve(filePath);
  const allowedRoots = managedFinalVideoRoots();
  if (!allowedRoots.length) return { ok: false, error: 'no-allowed-root' };
  if (!isInsideManagedFinalDir(resolved, allowedRoots)) {
    return { ok: false, error: 'path-not-allowed', detail: '只能上传 Rokit 生成的成品视频' };
  }
  if (path.extname(resolved).toLowerCase() !== '.mp4') {
    return { ok: false, error: 'not-mp4', detail: '成品视频必须是 .mp4' };
  }
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: 'file-missing', detail: '成品视频文件不存在，可能已被删除，请重新生成成品视频' };
  }
  const st = fs.statSync(resolved);
  if (!st.isFile() || st.size <= 0) {
    return { ok: false, error: 'file-empty', detail: '成品视频文件为空，无法上传' };
  }
  return { ok: true, filePath: resolved, size: st.size };
}

// ---------- 作品最新成品视频映射（settings_kv，不新增数据库表） ----------
//   键：finalVideo:<workId>   值：成品视频绝对路径
//   约定：每个作品只维护一个「最新成品视频」；多个计划可以引用同一个视频。
//   - 只允许写入/读取**受管成品视频目录**下的 .mp4（复用 resolveFinalVideoFile 白名单：
//     temp/videos/final 与 work-videos 两个目录）
//   - 必须通过 workId 精确关联；绝不扫描目录 / 取最新文件来推断作品归属
//   - 读取时再次校验路径与文件是否存在，避免文件被删除后静默降级
const FINAL_VIDEO_KEY_PREFIX = 'finalVideo:';

// 校验视频映射的归属键。新作品尚未落库时计划归属是 draft_*，允许作为键
//   （转正时由 plan:reassign 迁移到真实作品 ID）；真实作品必须存在于 works 表。
function normalizeVideoOwnerId(workId) {
  const id = String(workId == null ? '' : workId).trim();
  if (!id || id.length > 64) return { ok: false, error: 'bad-work-id' };
  if (!/^[a-z0-9_-]+$/i.test(id)) return { ok: false, error: 'bad-work-id' };
  if (/^draft_/i.test(id)) return { ok: true, id: id, draft: true };
  let exists = false;
  try {
    const ws = (store && typeof store.listWorks === 'function') ? (store.listWorks() || []) : [];
    exists = ws.some(w => w && String(w.id) === id);
  } catch (_e) { exists = false; }
  if (!exists) return { ok: false, error: 'unknown-work' };
  return { ok: true, id: id, draft: false };
}

// 写入作品最新成品视频（白名单校验通过后才落库；不删除旧映射文件）
function saveWorkFinalVideo(workId, videoPath) {
  try {
    // v1.22.7 诊断：入口（不改变任何判定）
    //   注：plan:save-final-video 是本函数的唯一调用方 → 这里即等价于「IPC 收到请求」。
    _workVideoDiag('ipc.plan.save-final-video.received', {
      workId: String(workId == null ? '' : workId),
      videoPath: String(videoPath == null ? '' : videoPath)
    });
    const own = normalizeVideoOwnerId(workId);
    if (!own.ok) {
      _workVideoDiagError('main.save-final-video.owner-rejected', {
        workId: String(workId == null ? '' : workId),
        error: String(own.error || '')
      });
      return own;
    }
    _workVideoDiag('main.save-final-video.owner-ok', { workId: own.id, draft: !!own.draft });
    if (!store || typeof store.upsertSettingKv !== 'function' || typeof store.getSettingKv !== 'function') {
      _workVideoDiagError('main.save-final-video.store-unavailable', { workId: own.id });
      return { ok: false, error: 'store-unavailable' };
    }
    const fin = resolveFinalVideoFile(videoPath);
    if (!fin.ok) {
      _workVideoDiagError('main.save-final-video.path-rejected', {
        workId: own.id,
        error: String(fin.error || 'invalid-final-video'),
        detail: String(fin.detail || ''),
        videoPath: String(videoPath == null ? '' : videoPath)
      });
      return { ok: false, error: fin.error || 'invalid-final-video', detail: String(fin.detail || ''), workId: own.id };
    }
    _workVideoDiag('main.save-final-video.path-ok', { workId: own.id, resolvedPath: fin.filePath, size: fin.size });
    const prev = store.getSettingKv(FINAL_VIDEO_KEY_PREFIX + own.id);
    // ★ S3-M1：写入前置断言 —— 值必须是非空字符串且 trim 后非空。
    //   ★ 诚实性标注：全仓当前**没有任何代码以空串写入 `finalVideo:`**
    //     ⇒ 本断言是**防御性加固**（防未来写入），**不是**修复现存 bug。
    //   ★ 只约束 `finalVideo:` 这一**具体键**的写入点，不改 upsertSettingKv 本体；
    //     `upsertSettingKv(k, null)` 仍是通用 KV 接口的合法用法。
    //   ★ 不引入「空串代表清除」的语义；清除继续采用物理删除。
    if (typeof fin.filePath !== 'string' || fin.filePath.trim() === '') {
      _workVideoDiagError('main.save-final-video.map-value-rejected', {
        workId: own.id, error: 'final-video-map-value-invalid',
        detail: typeof fin.filePath !== 'string' ? '映射值必须是非空字符串' : '映射值不得为空或纯空白'
      });
      return {
        ok: false, error: 'final-video-map-value-invalid',
        detail: typeof fin.filePath !== 'string' ? '映射值必须是非空字符串' : '映射值不得为空或纯空白',
        workId: own.id
      };
    }
    try {
      store.upsertSettingKv(FINAL_VIDEO_KEY_PREFIX + own.id, fin.filePath);
    } catch (e) {
      _workVideoDiagError('main.save-final-video.map-write-failed', {
        workId: own.id, resolvedPath: fin.filePath, error: String((e && e.message) || e)
      });
      throw e;
    }
    _workVideoDiag('ipc.plan.save-final-video.returned', {
      workId: own.id, ok: true, resolvedPath: fin.filePath
    });
    // 旧视频的清理资格（只读判断，**不删除任何文件**）：
    //   仅当它不再是作品最新视频、且没有任何未完成计划引用时才 eligible；
    //   非 Rokit 白名单目录内的文件一律不合格。
    let previousCleanup = null;
    if (prev && String(prev) !== fin.filePath) {
      try {
        previousCleanup = (typeof store.assessFinalVideoCleanup === 'function')
          ? store.assessFinalVideoCleanup(String(prev), { managed: isInsideFinalVideoDir(prev) })
          : { ok: false, eligible: false, reason: '缺少清理资格判断能力，保留文件' };
      } catch (_e) {
        previousCleanup = { ok: false, eligible: false, reason: '清理资格判断失败，保留文件' };
      }
    }
    return {
      ok: true, workId: own.id, path: fin.filePath,
      previous: prev ? String(prev) : '', previous_cleanup: previousCleanup
    };
  } catch (e) {
    return { ok: false, error: 'exception', detail: String((e && e.message) || e) };
  }
}

// 读取作品最新成品视频（读取时再次校验路径与存在性）
function getWorkFinalVideo(workId) {
  const id = String(workId == null ? '' : workId).trim();
  if (!id) return { ok: false, error: 'missing-work-id' };
  try {
    if (!store || typeof store.getSettingKv !== 'function') return { ok: false, error: 'store-unavailable' };
    const raw = store.getSettingKv(FINAL_VIDEO_KEY_PREFIX + id);
    if (!raw) return { ok: false, error: 'no-final-video', workId: id };
    const fin = resolveFinalVideoFile(String(raw));
    if (!fin.ok) {
      return { ok: false, error: fin.error || 'file-missing', detail: String(fin.detail || ''), workId: id, storedPath: String(raw) };
    }
    return { ok: true, workId: id, path: fin.filePath, size: fin.size };
  } catch (e) {
    return { ok: false, error: 'exception', detail: String((e && e.message) || e), workId: id };
  }
}

// 路径是否位于 Rokit 受管成品视频目录（不要求文件存在；仅用于「是否受 Rokit 管理」判定）。
//   v1.22.3：受管目录有两个 —— temp/videos/final（合成产出）与 work-videos（作品关联归档）。
//   两个目录都算「Rokit 管理的成品视频」；目录之外的路径一律不算。
function isInsideFinalVideoDir(filePath) {
  try {
    const roots = managedFinalVideoRoots();
    if (!roots.length) return false;
    return isInsideManagedFinalDir(path.resolve(String(filePath || '')), roots);
  } catch (_e) { return false; }
}

// 只校验一个成品视频路径是否可用（不改动映射）
function checkFinalVideoPath(filePath) {
  const fin = resolveFinalVideoFile(filePath);
  if (!fin.ok) return { ok: false, error: fin.error || 'invalid-final-video', detail: String(fin.detail || '') };
  return { ok: true, path: fin.filePath, size: fin.size };
}

// 草稿归属转正：把 finalVideo:<draft> 迁移到真实作品 ID。
//   目标已有映射时不覆盖（避免把另一条视频写到这个作品名下）。
//   v1.22.2（映射生命周期）：迁移**成功**后清理源草稿映射。
//     · 只在「目标原本不存在 + 目标写入成功」时才删源键；
//     · 目标已有映射 → 目标与源**都保留**（目标绝不覆盖，源也保守留存，
//       因为该草稿的视频可能正被别的作品复用）；
//     · 写入抛错 → 源键保留（异常分支不删任何东西）。
//     · 删除映射**只动数据库**，不触碰任何磁盘视频文件。
function migrateWorkFinalVideo(fromOwner, toOwner) {
  try {
    const from = String(fromOwner == null ? '' : fromOwner).trim();
    const to = String(toOwner == null ? '' : toOwner).trim();
    if (!from || !to || from === to) return { ok: true, migrated: false };
    if (!store || typeof store.getSettingKv !== 'function' || typeof store.upsertSettingKv !== 'function') {
      return { ok: false, error: 'store-unavailable' };
    }
    const val = store.getSettingKv(FINAL_VIDEO_KEY_PREFIX + from);
    if (!val) return { ok: true, migrated: false };
    if (!store.getSettingKv(FINAL_VIDEO_KEY_PREFIX + to)) {
      // ★ S3-M1：写入前置断言 —— 值必须是非空字符串且 trim 后非空
      const _mapVal = String(val);
      if (typeof _mapVal !== 'string' || _mapVal.trim() === '') {
        return { ok: false, error: 'final-video-map-value-invalid', detail: '映射值不得为空或纯空白' };
      }
      store.upsertSettingKv(FINAL_VIDEO_KEY_PREFIX + to, _mapVal);
      // 目标已成功写入 → 源草稿映射不再需要，安全清理（失败静默，不影响迁移结论）。
      if (typeof store.deleteSettingKv === 'function') {
        try { store.deleteSettingKv(FINAL_VIDEO_KEY_PREFIX + from); } catch (_e) {}
      }
      return { ok: true, migrated: true };
    }
    // 目标已有映射：不覆盖目标，也不删除源映射（两边都保留）。
    return { ok: true, migrated: false };
  } catch (e) {
    return { ok: false, error: 'exception', detail: String((e && e.message) || e) };
  }
}

// ---------- 作品成品视频归档（发布成功后把最终成品复制到 work-videos/） ----------
//
// v1.22.4：发布成功后，**本次实际使用的**最终成品视频归档到 <userData>/work-videos/，
//   归档成功并验证有效后才更新 finalVideo:<workId> 映射。
//   这样「重新打开作品」时能从作品关联目录读回可复用的成品视频，供再次发布使用。
//
// v1.22.5（内容去重）：同一份成品视频**只归档一次**，多个作品 / 多次发布复用同一文件。
//   去重判据 = **内容 SHA-256**（流式计算），不是文件名、不是大小、不是修改时间。
//   · 来源已在 work-videos/ → 直接复用该路径，不复制到自身；
//   · 来源是临时目录里的文件，但已有归档的**内容**与之完全相同 → 复用那份归档，不复制；
//   · 没有内容相同的归档 → 按现有逻辑复制 + 校验（同名不覆盖）。
//
// 安全 / 正确性约定：
//   1. 来源必须是受管成品目录里的文件（resolveFinalVideoFile 校验：白名单 + .mp4 + 存在 + 非空）
//   2. 来源已经位于 work-videos/ → **直接复用该路径**，不复制到自身
//   3. 同名不覆盖：追加 -1 / -2 … 直到不冲突（绝不覆盖其它作品的视频）
//   4. 复制后校验：目标存在、是普通文件、非空、且与源**同尺寸**（复制完整）
//   5. 校验通过后才写映射；复制或写映射失败 → **不删源文件**、**不建无效映射**
//   6. 同一个最终成品允许被多个作品引用：不同 workId 各自写自己的映射，指向同一个文件
//   7. 去重只**复用**已有归档，绝不删除 / 覆盖 / 移动任何已有视频文件
//   8. SHA-256 计算失败 → 不写映射、不删源文件（保守失败，不猜内容）
function workVideosDir() {
  try {
    const ud = paths.getUserDataRoot(app);
    if (!ud) return '';
    return paths.getDataPathUnder(ud, paths.RELATIVE_DIRS.workVideos);
  } catch (_e) { return ''; }
}

// 流式计算文件的 SHA-256（内容指纹）。
//   · 用流式读取，避免把上百 MB 的视频整个读进内存；
//   · 计算失败（文件不存在 / 读失败）→ 返回空串（调用方按「无法判断内容」处理）。
function _fileSha256(filePath) {
  try {
    const p = String(filePath || '').trim();
    if (!p) return '';
    if (!fs.existsSync(p)) return '';
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.alloc(1024 * 1024);   // 1MB 分块
      for (;;) {
        const n = fs.readSync(fd, buf, 0, buf.length, null);
        if (n <= 0) break;
        hash.update(buf.slice(0, n));
      }
    } finally {
      try { fs.closeSync(fd); } catch (_e) {}
    }
    return hash.digest('hex');
  } catch (_e) {
    return '';
  }
}

// 查找「内容与给定 SHA-256 相同」的既有归档文件。
//   · 只在 finalVideo: 映射里找（不扫描整个 work-videos/ 目录）：
//     这样既不触碰历史孤儿文件，也不会误复用无人引用的文件；
//   · 只认位于 work-videos/ 内、且当前真实存在的普通文件；
//   · 指纹算不出来（读失败）→ 跳过该候选，绝不猜。
//   · srcSize 只是**预筛**（跳过大小明显不同的候选，避免无谓的全文件读取）；
//     最终「内容相同」的判定**只认 SHA-256**，大小永远不是判定依据。
function _findArchivedBySha256(sha, dir, srcSize) {
  const target = String(sha || '').trim();
  if (!target) return '';
  if (!store || typeof store._listSettingKv !== 'function') return '';
  let rows = [];
  try { rows = store._listSettingKv(FINAL_VIDEO_KEY_PREFIX) || []; } catch (_e) { return ''; }
  const resolvedDir = path.resolve(dir);
  const wantSize = Number(srcSize);
  for (const row of rows) {
    const v = String((row && row.v) || '').trim();
    if (!v) continue;
    let resolved;
    try { resolved = path.resolve(v); } catch (_e) { continue; }
    // 只在归档目录内
    if (!isInsideManagedFinalDir(resolved, [resolvedDir])) continue;
    // 必须仍然存在且是普通文件
    let size = 0;
    try {
      const st = fs.statSync(resolved);
      if (!st.isFile() || st.size <= 0) continue;
      size = st.size;
    } catch (_e) { continue; }
    // 预筛：大小不同 → 内容必然不同（SHA-256 相同必然同长），直接跳过
    if (wantSize > 0 && size !== wantSize) continue;
    const s = _fileSha256(resolved);
    if (!s) continue;          // 指纹算不出来 → 跳过，不猜
    if (s === target) return resolved;
  }
  return '';
}

// 目标文件名去冲突：<base>.mp4 → <base>-1.mp4 → <base>-2.mp4 …
function _uniqueArchivePath(dir, fileName) {
  let dest = path.join(dir, fileName);
  if (!fs.existsSync(dest)) return dest;
  const base = fileName.replace(/\.mp4$/i, '');
  let n = 1;
  for (;;) {
    const candidate = path.join(dir, base + '-' + n + '.mp4');
    if (!fs.existsSync(candidate)) return candidate;
    n++;
    if (n > 9999) return '';
  }
}

// 归档一个最终成品视频到 work-videos/，成功后更新作品映射。
//   workId    作品 ID（必须能通过归属校验）
//   videoPath 本次实际使用的最终成品视频绝对路径
//   返回 { ok, path?, size?, error?, detail?, copied?, reused?, deduplicated? }
function archiveFinalVideoForWork(workId, videoPath) {
  try {
    // v1.22.7 诊断：入口（不改变任何判定）
    _workVideoDiag('main.archive.enter', {
      workId: String(workId == null ? '' : workId),
      videoPath: String(videoPath == null ? '' : videoPath)
    });
    const own = normalizeVideoOwnerId(workId);
    if (!own.ok) {
      _workVideoDiagError('main.archive.owner-rejected', {
        workId: String(workId == null ? '' : workId),
        error: String(own.error || '')
      });
      return own;
    }
    _workVideoDiag('main.archive.owner-ok', { workId: own.id, draft: !!own.draft });
    if (!store || typeof store.upsertSettingKv !== 'function') {
      _workVideoDiagError('main.archive.store-unavailable', { workId: own.id });
      return { ok: false, error: 'store-unavailable' };
    }
    // 1) 来源校验（白名单 + .mp4 + 存在 + 非空）
    const fin = resolveFinalVideoFile(videoPath);
    if (!fin.ok) {
      _workVideoDiagError('main.archive.path-rejected', {
        workId: own.id,
        error: String(fin.error || 'invalid-final-video'),
        detail: String(fin.detail || ''),
        videoPath: String(videoPath == null ? '' : videoPath)
      });
      return { ok: false, error: fin.error || 'invalid-final-video', detail: String(fin.detail || '') };
    }
    _workVideoDiag('main.archive.path-ok', { workId: own.id, resolvedPath: fin.filePath, size: fin.size });

    const dir = workVideosDir();
    if (!dir) {
      _workVideoDiagError('main.archive.no-archive-dir', { workId: own.id });
      return { ok: false, error: 'no-archive-dir', detail: '无法确定作品视频归档目录' };
    }

    // 2) 来源已在 work-videos/ → 直接复用，不复制到自身
    const alreadyArchived = isInsideManagedFinalDir(fin.filePath, [path.resolve(dir)]);
    let finalPath = fin.filePath;
    let copied = false;
    let deduplicated = false;
    _workVideoDiag('main.archive.dir-resolved', { workId: own.id, archiveDir: dir, alreadyArchived: alreadyArchived });

    if (!alreadyArchived) {
      // 2b) 内容去重：来源是临时文件，但已有归档的**内容**与它完全相同 → 复用那份归档
      //   · 判据是 SHA-256，不是文件名 / 大小 / 修改时间；
      //   · 来源指纹算不出来 → **保守失败**：不写映射、不删源文件（绝不猜内容）。
      const srcSha = _fileSha256(fin.filePath);
      if (!srcSha) {
        _workVideoDiagError('main.archive.hash-failed', { workId: own.id, resolvedPath: fin.filePath });
        return {
          ok: false, error: 'archive-hash-failed',
          detail: '无法计算成品视频内容指纹，已放弃本次归档（未写入映射，源文件保持不动）'
        };
      }
      _workVideoDiag('main.archive.hash-ok', { workId: own.id, sha256: srcSha, size: fin.size });
      const hit = _findArchivedBySha256(srcSha, dir, fin.size);
      _workVideoDiag('main.archive.dedup-checked', { workId: own.id, deduplicated: !!hit, hitPath: hit || '' });
      if (hit) {
        finalPath = hit;
        copied = false;
        deduplicated = true;
      }
    }

    if (!alreadyArchived && !deduplicated) {
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {
        _workVideoDiagError('main.archive.mkdir-failed', {
          workId: own.id, archiveDir: dir, error: String((e && e.message) || e)
        });
        return { ok: false, error: 'archive-dir-failed', detail: '归档目录创建失败：' + String((e && e.message) || e) };
      }
      _workVideoDiag('main.archive.mkdir-ok', { workId: own.id, archiveDir: dir });
      const fileName = path.basename(fin.filePath);
      const dest = _uniqueArchivePath(dir, fileName);
      if (!dest) {
        _workVideoDiagError('main.archive.name-conflict', { workId: own.id, fileName: fileName });
        return { ok: false, error: 'too-many-same-name', detail: '归档目录中同名文件过多' };
      }
      _workVideoDiag('main.archive.copy-target', { workId: own.id, source: fin.filePath, dest: dest });
      // 3) 复制（不覆盖：dest 由 _uniqueArchivePath 保证不存在）
      try {
        fs.copyFileSync(fin.filePath, dest);
      } catch (e) {
        _workVideoDiagError('main.archive.copy-failed', {
          workId: own.id, source: fin.filePath, dest: dest, error: String((e && e.message) || e)
        });
        return { ok: false, error: 'archive-copy-failed', detail: '归档复制失败：' + String((e && e.message) || e) };
      }
      // 4) 复制后校验：存在 + 普通文件 + 非空 + 与源同尺寸（复制完整）
      let dst;
      try { dst = fs.statSync(dest); } catch (e) {
        try { fs.unlinkSync(dest); } catch (_e) {}
        _workVideoDiagError('main.archive.verify-missing', { workId: own.id, dest: dest });
        return { ok: false, error: 'archive-verify-failed', detail: '归档校验失败：目标文件未生成' };
      }
      if (!dst.isFile() || dst.size <= 0) {
        try { fs.unlinkSync(dest); } catch (_e) {}
        _workVideoDiagError('main.archive.verify-invalid', { workId: own.id, dest: dest, size: dst.size });
        return { ok: false, error: 'archive-verify-failed', detail: '归档校验失败：目标文件无效或为空' };
      }
      if (dst.size !== fin.size) {
        try { fs.unlinkSync(dest); } catch (_e) {}
        _workVideoDiagError('main.archive.verify-size-mismatch', {
          workId: own.id, dest: dest, destSize: dst.size, srcSize: fin.size
        });
        return { ok: false, error: 'archive-verify-failed', detail: '归档校验失败：目标文件大小不一致' };
      }
      _workVideoDiag('main.archive.copy-verified', { workId: own.id, dest: dest, size: dst.size });
      finalPath = dest;
      copied = true;
    }

    // 5) 校验通过后才写映射（失败则不建无效映射，源文件保持不动）
    // ★ S3-M1：写入前置断言 —— 值必须是非空字符串且 trim 后非空
    if (typeof finalPath !== 'string' || finalPath.trim() === '') {
      _workVideoDiagError('main.archive.map-value-rejected', {
        workId: own.id, error: 'final-video-map-value-invalid',
        detail: typeof finalPath !== 'string' ? '映射值必须是非空字符串' : '映射值不得为空或纯空白'
      });
      return {
        ok: false, error: 'archive-map-rejected',
        detail: typeof finalPath !== 'string' ? '映射值必须是非空字符串' : '映射值不得为空或纯空白',
        path: String(finalPath == null ? '' : finalPath)
      };
    }
    try {
      store.upsertSettingKv(FINAL_VIDEO_KEY_PREFIX + own.id, finalPath);
    } catch (e) {
      _workVideoDiagError('main.archive.map-write-failed', {
        workId: own.id, finalPath: finalPath, error: String((e && e.message) || e)
      });
      return { ok: false, error: 'archive-map-failed', detail: '作品视频映射写入失败：' + String((e && e.message) || e), path: finalPath };
    }
    _workVideoDiag('main.archive.map-written', {
      workId: own.id, finalPath: finalPath, copied: copied, deduplicated: deduplicated
    });
    return {
      ok: true, workId: own.id, path: finalPath, size: fin.size,
      copied: copied, reused: !copied, deduplicated: deduplicated
    };
  } catch (e) {
    _workVideoDiagError('main.archive.exception', {
      workId: String(workId == null ? '' : workId),
      error: String((e && e.message) || e)
    });
    return { ok: false, error: 'exception', detail: String((e && e.message) || e) };
  }
}

// ---------- 草稿映射释放（补挂成功后清掉草稿归属的 finalVideo 键） ----------
//
// 背景：发布成功时作品可能还没落库，归档先落在草稿归属键（finalVideo:<draft_*>）上。
//   作品落库后由 plan:reassign 的 migrateWorkFinalVideo 迁移该映射；渲染层在迁移
//   没赶上时还会补挂一次。补挂成功后，草稿键就成了没人引用的孤儿 —— 它会让那份归档
//   在 assessFinalVideoCleanup 里永远被判为"仍是作品最新视频"而受保护、永不清理。
//   这里提供一条**只删草稿键**的窄通道，把它释放掉。
//
// 安全约束：
//   1. 只允许删除明确符合草稿 ID 格式的 key（draft_ 前缀 + store 的命名规则）；
//   2. 不允许删除真实作品 ID 对应的映射（真实作品由 deleteWork 自行清理）；
//   3. 调用必须同时传入真实 workId 与**预期归档路径**；
//   4. 主进程先确认 finalVideo:<workId> 当前值 == 预期归档路径，才允许删草稿键；
//   5. 只删数据库映射，**不删任何视频文件**；
//   6. 目标映射不存在 / 路径不匹配 / 删除失败 → 保留草稿映射。
function releaseDraftFinalVideoMapping(draftOwner, workId, expectedPath) {
  try {
    const draft = String(draftOwner == null ? '' : draftOwner).trim();
    const real = String(workId == null ? '' : workId).trim();
    const expected = String(expectedPath == null ? '' : expectedPath).trim();
    // 1) 草稿 ID 格式校验（与 store 的 PLAN_DRAFT_OWNER_RE 同一套规则）
    if (!draft) return { ok: false, error: 'missing-draft-owner' };
    if (!/^draft_[0-9a-z]+(_[0-9a-z]+)*$/.test(draft)) {
      return { ok: false, error: 'not-a-draft-owner' };
    }
    // 2) 不允许拿真实作品 ID 走这条通道
    if (!real) return { ok: false, error: 'missing-work-id' };
    if (/^draft_/i.test(real)) return { ok: false, error: 'work-id-is-draft' };
    if (real === draft) return { ok: false, error: 'same-owner' };
    if (!store || typeof store.getSettingKv !== 'function' || typeof store.deleteSettingKv !== 'function') {
      return { ok: false, error: 'store-unavailable' };
    }
    // 3) 必须先确认真实作品映射存在且与预期归档路径一致
    const cur = store.getSettingKv(FINAL_VIDEO_KEY_PREFIX + real);
    if (!cur) return { ok: false, error: 'no-target-mapping' };
    if (String(cur) !== expected) return { ok: false, error: 'target-path-mismatch', current: String(cur) };
    // 4) 草稿键存在才删；不存在视为「已释放」，不报错
    const draftKey = FINAL_VIDEO_KEY_PREFIX + draft;
    const draftVal = store.getSettingKv(draftKey);
    if (!draftVal) return { ok: true, released: false, reason: 'draft-mapping-absent' };
    // 5) 只删数据库映射，不碰任何磁盘文件
    let res = null;
    try {
      res = store.deleteSettingKv(draftKey);
    } catch (e) {
      return { ok: false, error: 'draft-release-failed', detail: String((e && e.message) || e) };
    }
    if (!res || res.ok === false) {
      return { ok: false, error: 'draft-release-failed', detail: String((res && res.error) || '') };
    }
    return { ok: true, released: true, draftOwner: draft, workId: real, path: expected };
  } catch (e) {
    return { ok: false, error: 'exception', detail: String((e && e.message) || e) };
  }
}

// ---------- 删除作品时的关联视频引用检查与安全回收 ----------
//
// v1.22.6：删除作品时判断它关联的最终成品视频是否仍被其它作品引用：
//   · 还有其它作品引用 → 只删作品数据，视频保留；
//   · 当前作品是最后一个引用者 → 连同 <userData>/work-videos/ 里的视频一起删除；
//   · 没有关联视频 → 只删作品数据。
//
// 设计约定：
//   1. 引用判断与文件删除**全部在主进程**完成 —— Renderer 不读磁盘、不数引用数量。
//   2. 规范化路径比较规则与 store.assessFinalVideoCleanup() 完全一致：
//      path.resolve() → Windows 下转小写（同一份视频的不同写法必须判为同一文件）。
//   3. **只回收 <userData>/work-videos/ 里的普通文件**：
//      temp/videos/final/、saved-videos/、videos/、voice-profiles/ 等目录永远不在范围内。
//   4. 不按文件名推断归属；只认 finalVideo: 映射里精确指向该路径的引用。
//   5. 草稿映射（finalVideo:draft_*）同样构成引用保护 —— 没有真实作品引用它时也保留文件。
//   6. 不清理历史孤儿文件（没有映射的文件一律不碰）。
//   7. store.deleteWork() 的参数与返回值语义完全不变；文件回收在它之后独立进行。

// 规范化路径（与 store.assessFinalVideoCleanup 同口径）
function _normVideoPath(p) {
  try {
    const r = path.resolve(String(p == null ? '' : p));
    return process.platform === 'win32' ? r.toLowerCase() : r;
  } catch (_e) { return ''; }
}

// 判断一个映射键里的归属 ID 是「真实作品」还是「草稿」
function _isDraftOwnerKey(ownerId) {
  return /^draft_/i.test(String(ownerId || ''));
}

// 列出全部 finalVideo: 映射里指向同一规范化路径的归属 ID（可排除某个作品）
//   返回 { references: [], unconfirmed: false, error: '', realWorkIds: [], draftOwnerIds: [] }
//
//   ★ P0-2：引用关系**无法确认**时（store 不可用 / 枚举抛错 / 路径无法规范化），
//     必须置 unconfirmed=true 且 error 非空 —— 调用方据此**保留文件**，
//     **绝不**把「读不到」当成「没有引用」。
//   本函数**只覆盖映射一种来源**……「其它来源未接入」这一维度由 P1-1 的统一枚举入口负责，
//   本函数不重复实现（P1-1 落地后由 P2-1 改调统一判定）。
function _collectVideoMappingOwners(targetPath, excludeWorkId) {
  const out = { references: [], unconfirmed: false, error: '', realWorkIds: [], draftOwnerIds: [] };
  const target = _normVideoPath(targetPath);
  // R1：路径无法规范化 ⇒ 无法确认引用关系
  if (!target) { out.unconfirmed = true; out.error = 'path-unresolvable'; return out; }
  // R2：store 不可用 / 缺少枚举接口 ⇒ 无法确认引用关系
  if (!store || typeof store._listSettingKv !== 'function') { out.unconfirmed = true; out.error = 'store-unavailable'; return out; }
  let rows = [];
  try { rows = store._listSettingKv(FINAL_VIDEO_KEY_PREFIX) || []; }
  catch (e) {
    // R3：枚举抛错 ⇒ 无法确认引用关系（保留**原始错误文本**）
    out.unconfirmed = true;
    out.error = String((e && e.message) || e);
    return out;
  }
  const excl = String(excludeWorkId == null ? '' : excludeWorkId).trim();
  // ★ S3-M2（裁定 1.7）：循环内**累计**无效行计数，循环**结束后**再抛 ——
  //   一行坏记录**不阻止**后续合法记录继续处理（裁定 1.5）。
  let invalidRows = 0;
  for (const row of rows) {
    // 类型检查在 String() 之前 —— 一次性排除 null / undefined / 0 / false / [] / {} / 123
    const rawK = row && row.k;
    const rawV = row && row.v;
    if (typeof rawK !== 'string' || typeof rawV !== 'string') { invalidRows += 1; continue; }
    const k = rawK;
    const v = rawV;
    // 纯空白判定用 .trim()（非字符串已在上一步排除）
    if (!k.trim() || !v.trim()) { invalidRows += 1; continue; }
    if (k.indexOf(FINAL_VIDEO_KEY_PREFIX) !== 0) continue;
    const ownerId = k.slice(FINAL_VIDEO_KEY_PREFIX.length);
    if (!ownerId) continue;
    if (excl && ownerId === excl) continue;              // 排除当前作品自身
    if (_normVideoPath(v) !== target) continue;          // 规范化后必须完全一致
    const isDraft = _isDraftOwnerKey(ownerId);
    if (isDraft) out.draftOwnerIds.push(ownerId);
    else out.realWorkIds.push(ownerId);
    out.references.push({ source: 'mapping', workId: ownerId, draft: isDraft });
  }
  // ★ S3-M2：循环结束后若存在无效行 => 抛**稳定错误码**错误，
  //   并携带本次已枚举到的合法引用（R2：**仅供诊断**）。
  //   ★ R2 硬约束：err.references / err.realWorkIds / err.draftOwnerIds 只用于日志与诊断，
  //     调用方**不得**用它们断言「引用枚举完整」；err.partial = true 是显式标记。
  //   ★ 这些属性只存在于**内部错误对象**上，不进入任何公开返回结构。
  if (invalidRows > 0) {
    const err = new Error('invalid mapping row(s): ' + invalidRows);
    err.code = 'INVALID_MAPPING_ROWS';
    err.invalidRows = invalidRows;
    err.references = out.references.slice();
    err.realWorkIds = out.realWorkIds.slice();
    err.draftOwnerIds = out.draftOwnerIds.slice();
    err.partial = true;
    throw err;
  }
  // R4：正常路径 —— 枚举成功且完成（无论是否为空，"确实无引用"是正确结论）
  return out;
}
// 只读查询：某个作品关联的成品视频及其引用情况（不修改任何数据或文件）
//   返回 { hasVideo, sharedWith, count, videoPath, draftReferenced }
//     hasVideo         该作品是否有 finalVideo: 映射
//     sharedWith       其它**真实作品**的 ID 列表（用于确认界面提示）
//     count            其它真实作品引用数量
//     draftReferenced  是否有草稿映射也指向同一文件（true 时文件受保护，不可删）
function listWorkVideoReferences(workId) {
  try {
    const id = String(workId == null ? '' : workId).trim();
    if (!id) return { ok: false, error: 'missing-work-id', hasVideo: false, sharedWith: [], count: 0, draftReferenced: false };
    if (!store || typeof store.getSettingKv !== 'function') {
      return { ok: false, error: 'store-unavailable', hasVideo: false, sharedWith: [], count: 0, draftReferenced: false };
    }
    let raw = null;
    let ownMapError = '';
    try {
      raw = store.getSettingKv(FINAL_VIDEO_KEY_PREFIX + id);
    } catch (e) {
      // ★ P0-2：读自身映射抛错 ⇒ **不得**当成「无视频」
      ownMapError = String((e && e.message) || e);
      raw = null;
    }
    if (ownMapError) {
      return {
        ok: false, workId: id, error: ownMapError, unconfirmed: true,
        hasVideo: false, videoPath: '', sharedWith: [], count: 0, draftReferenced: false
      };
    }
    if (!raw) {
      return { ok: true, workId: id, hasVideo: false, sharedWith: [], count: 0, videoPath: '', draftReferenced: false };
    }
    const videoPath = String(raw);
    // ★ S3-M-2a：INVALID_MAPPING_ROWS 分支 —— 映射行存在非法记录 ⇒ 枚举结果不完整。
    //   ⇒ 归入 unconfirmed，sharedWith / count / draftReferenced 保持保守值（[] / 0 / false）。
    //   ★ err.references 等部分引用**只用于诊断**，不得当作完整清单。
    let owners = { references: [], unconfirmed: false, error: '', realWorkIds: [], draftOwnerIds: [] };
    try {
      owners = _collectVideoMappingOwners(videoPath, id);
    } catch (e) {
      if (e && e.code === 'INVALID_MAPPING_ROWS') {
        owners.unconfirmed = true;
        owners.error = String((e && e.message) || e);
      } else {
        throw e;                       // 其它错误仍交由外层通用 catch
      }
    }
    // ★★ P0-2：无法确认引用关系时，**不得**报告「无其它引用」
    //   sharedWith / count 置空 + unconfirmed=true + error 非空 ⇒ 调用方可区分。
    const unconfirmed = owners.unconfirmed === true || !!owners.error;
    return {
      ok: !unconfirmed,
      workId: id,
      hasVideo: true,
      videoPath: videoPath,
      sharedWith: unconfirmed ? [] : owners.realWorkIds,
      count: unconfirmed ? 0 : owners.realWorkIds.length,
      draftReferenced: unconfirmed ? false : owners.draftOwnerIds.length > 0,
      unconfirmed: unconfirmed,
      error: unconfirmed ? String(owners.error || '') : ''
    };
  } catch (e) {
    return {
      ok: false, error: 'exception', detail: String((e && e.message) || e),
      hasVideo: false, sharedWith: [], count: 0, draftReferenced: false
    };
  }
}
// 安全删除 <userData>/work-videos/ 内的**普通文件**
//   1) 只接受 work-videos/ 内的路径（其它目录一律拒绝）
//   2) path.resolve() + path.relative() 做边界校验（拒绝穿越、拒绝目录本身）
//   3) fs.lstatSync() 检查（**不跟随符号链接**）：必须是普通文件
//   4) 删除前再次检查目标路径（防止检查与删除之间被替换）
//   5) 只删文件，不删目录
//   返回 { ok, error?, detail? }
function _safeUnlinkManagedArchive(filePath) {
  try {
    const raw = String(filePath == null ? '' : filePath).trim();
    if (!raw) return { ok: false, error: 'no-path' };
    const dir = workVideosDir();
    if (!dir) return { ok: false, error: 'no-archive-dir', detail: '无法确定作品视频归档目录' };
    const root = path.resolve(dir);
    const resolved = path.resolve(raw);
    // 1) 边界校验：必须在 work-videos/ 之内；目录本身、穿越路径、其它目录全部拒绝
    const rel = path.relative(root, resolved);
    if (!rel) return { ok: false, error: 'path-is-directory-root', detail: '拒绝删除归档目录本身' };
    if (rel.indexOf('..') === 0 || path.isAbsolute(rel)) {
      return { ok: false, error: 'path-not-allowed', detail: '拒绝删除归档目录之外的文件' };
    }
    // 2) lstat 检查（不跟随符号链接）
    let st;
    try { st = fs.lstatSync(resolved); } catch (e) {
      return { ok: false, error: 'file-missing', detail: String((e && e.message) || e) };
    }
    if (st.isSymbolicLink()) {
      return { ok: false, error: 'is-symlink', detail: '拒绝删除符号链接' };
    }
    if (st.isDirectory()) {
      return { ok: false, error: 'is-directory', detail: '拒绝删除目录' };
    }
    if (!st.isFile()) {
      return { ok: false, error: 'not-regular-file', detail: '拒绝删除非普通文件' };
    }
    // 3) 删除前再次确认目标仍是同一个普通文件（防止检查与删除之间被替换）
    let st2;
    try { st2 = fs.lstatSync(resolved); } catch (e) {
      return { ok: false, error: 'file-missing', detail: String((e && e.message) || e) };
    }
    if (st2.isSymbolicLink() || st2.isDirectory() || !st2.isFile()) {
      return { ok: false, error: 'target-changed', detail: '删除前目标已变化，已放弃删除' };
    }
    // 4) 只删这一个文件
    try { fs.unlinkSync(resolved); } catch (e) {
      return { ok: false, error: 'unlink-failed', detail: String((e && e.message) || e) };
    }
    return { ok: true, path: resolved };
  } catch (e) {
    return { ok: false, error: 'exception', detail: String((e && e.message) || e) };
  }
}

// ---------- ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001：plan / pubs / active 三类引用来源 ----------
//
// ★ 为什么需要这一层：
//   既有 `_collectVideoMappingOwners()` 只枚举 **mapping** 一类来源（其它作品 / 草稿的
//   finalVideo: 映射）。删除作品这条链路上，**plan（发布计划阶段）/ pubs（历史发布记录）/
//   active（活动资产）** 三类引用此前完全没有被检查 ⇒ 存在误删仍在使用的视频的风险。
//   本函数复用 store 侧既有的统一枚举入口 `store.collectAssetReferences()`（store.js:4228），
//   **不重复实现**枚举逻辑、**不改** store.js。
//
// ★ active 来源接线：与 main.js 顶部「视频缓存管理」的既有写法一致，
//   通过 `require('./video-source').listInternalAssets()` 注入 `opts.listInternalAssets`
//   ⇒ active 来源真正被覆盖（而不是「拿不到就跳过」留下未覆盖的引用来源）。
//
// ★ 判定口径（详见 deleteWorkAndReclaimVideo 的 8c 段）：
//   · `unconfirmed === true` / `error` 非空（= 查询失败 / 结果不完整）⇒ **保留文件**（fail-closed）
//   · plan / pubs / active **实际命中引用** ⇒ **保留文件**
//   · ★ **不**把 `sourcesComplete === false` 当作保留条件！
//     原因：`pubs.video_path` 列当前未落地（store.js:4277-4278 注释）⇒ available.pubs 恒为 false
//     ⇒ `sourcesComplete` 恒为 false。若用它做保留条件，视频将**永远删不掉**（功能倒退）。
//     这与 `assessFinalVideoCleanup()` 的用法**不同** —— 那里 sourcesComplete 是**自动清理链路**的
//     硬闸门；本次是**显式用户删除**动作，语义不同，请勿照搬。
//
// ★ 返回 { checked, references, unconfirmed, error, sourcesComplete }
//   checked=false 只可能出现在「本函数未被装载」的场景（见调用方的 typeof 守卫），
//   调用方据此**跳过**新增检查、沿用既有 mapping-only 判定（不改变既有行为）。
function _listInternalAssetsForRefCheck() {
  return require('./video-source').listInternalAssets();
}

function _collectExtraAssetReferences(candidatePath) {
  const out = { checked: true, references: [], unconfirmed: false, error: '', sourcesComplete: false };
  // R1：store 不可用 / 不提供统一枚举入口 ⇒ 引用关系无法确认 ⇒ 调用方必须保留文件
  if (!store || typeof store.collectAssetReferences !== 'function') {
    out.unconfirmed = true;
    out.error = 'collect-asset-references-unavailable';
    return out;
  }
  // R2：注入 active 来源枚举能力（拿不到就不注入 ⇒ active 来源未覆盖，见文件头注释）
  const opts = {};
  if (typeof _listInternalAssetsForRefCheck === 'function') {
    opts.listInternalAssets = _listInternalAssetsForRefCheck;
  }
  let collected = null;
  try {
    collected = store.collectAssetReferences(candidatePath, opts);
  } catch (e) {
    // R3：枚举抛错 ⇒ fail-closed（绝不把「读不到」当成「没有引用」）
    out.unconfirmed = true;
    out.error = 'collect-threw: ' + String((e && e.message) || e);
    return out;
  }
  // R4：返回结构不合法（references 不是数组）⇒ 同样无法确认
  if (!collected || typeof collected !== 'object' || !Array.isArray(collected.references)) {
    out.unconfirmed = true;
    out.error = 'collect-invalid-result';
    return out;
  }
  out.references = collected.references;
  out.unconfirmed = collected.unconfirmed === true;
  out.error = String(collected.error || '');
  out.sourcesComplete = collected.sourcesComplete === true;
  return out;
}

// 删除作品 + 安全回收最后引用的归档视频
//   执行时**重新检查**当前映射与全部引用关系（不依赖 Renderer 之前的查询结果）。
//   返回 { ok, workId, workDeleted, videoDeleted, videoKept, videoPath, reason?, error?, detail? }
//   ★ 本次新增（只增不改，既有字段语义不变）：
//     videoKeptReason  视频被保留的原因码（'' = 未保留 / 不适用）
//     extraRefs        plan / pubs / active 命中引用的诊断列表（**不含任何路径或文件内容**）
function deleteWorkAndReclaimVideo(workId) {
  try {
    const id = String(workId == null ? '' : workId).trim();
    if (!id) return { ok: false, error: 'missing-work-id', workDeleted: false, videoDeleted: false };
    if (!store || typeof store.deleteWork !== 'function') {
      return { ok: false, error: 'store-unavailable', workDeleted: false, videoDeleted: false };
    }
    // 1) 作品必须存在（真实作品）
    let exists = false;
    try {
      const ws = (typeof store.listWorks === 'function') ? (store.listWorks() || []) : [];
      exists = ws.some(function (w) { return w && String(w.id) === id; });
    } catch (_e) { exists = false; }
    if (!exists) {
      return { ok: false, error: 'unknown-work', workId: id, workDeleted: false, videoDeleted: false };
    }
    // 2) 读取当前作品的 finalVideo: 映射
    let raw = null;
    let ownMapError = '';
    try {
      raw = (typeof store.getSettingKv === 'function')
        ? store.getSettingKv(FINAL_VIDEO_KEY_PREFIX + id)
        : null;
    } catch (e) {
      // ★ P0-2：读自身映射抛错 ⇒ **不得**当成「无视频」
      ownMapError = String((e && e.message) || e);
      raw = null;
    }
    if (ownMapError) {
      // 无法确认本作品是否关联视频 ⇒ 作品数据照常删除（用户明确要求删作品），
      // 但**绝不**触碰任何视频文件（连「没有关联视频」这一结论都不能断言）
      let delOkOwn = false;
      try { delOkOwn = store.deleteWork(id) !== false; } catch (e) {
        return {
          ok: false, error: 'work-delete-failed', workId: id, workDeleted: false, videoDeleted: false,
          detail: String((e && e.message) || e)
        };
      }
      return {
        ok: delOkOwn, workId: id, workDeleted: delOkOwn, videoDeleted: false, videoKept: true,
        reason: 'video-reference-unconfirmed', error: ownMapError,
        detail: '读取作品视频映射失败，无法确认引用关系，已保留视频文件',
        videoKeptReason: 'video-reference-unconfirmed', extraRefs: []
      };
    }
    const videoPath = raw ? String(raw) : '';
    // 3) 只有映射路径位于 work-videos/ 内时，才列为候选删除文件
    //    （temp/videos/final/ 等其它目录的文件**永远不删**）
    let candidate = '';
    if (videoPath) {
      const dir = workVideosDir();
      if (dir) {
        const root = path.resolve(dir);
        const resolved = path.resolve(videoPath);
        const rel = path.relative(root, resolved);
        if (rel && rel.indexOf('..') !== 0 && !path.isAbsolute(rel)) candidate = resolved;
      }
    }
    // 4) + 5) 检查其它真实作品 / 草稿映射是否引用同一路径
    //   ★ P0-2：三元组契约 —— references / unconfirmed / error
    let owners = { references: [], unconfirmed: false, error: '', realWorkIds: [], draftOwnerIds: [] };
    // ★ S3-M-2b：INVALID_MAPPING_ROWS 分支 —— 映射行存在非法记录 ⇒ 枚举结果不完整。
    //   ⇒ 归入 unconfirmed ⇒ 走下方既有 unconfirmed 分支 ⇒ videoKept:true + 文件保留（R2 硬要求）。
    //   ★ err.references 等部分引用**只用于诊断**，不得用于放行删除。
    if (candidate) {
      try {
        owners = _collectVideoMappingOwners(candidate, id);
      } catch (e) {
        if (e && e.code === 'INVALID_MAPPING_ROWS') {
          owners.unconfirmed = true;
          owners.error = String((e && e.message) || e);
        } else {
          throw e;
        }
      }
    }
    // 5b) ★ ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001：追加 plan / pubs / active 三类来源检查
    //   · 统一枚举入口 store.collectAssetReferences()（store.js:4228），**不重复实现**枚举逻辑
    //   · **必须在 store.deleteWork() 之前执行**：deleteWork 会级联删除本作品的 plan_stages /
    //     plan_tasks（store.js:1591-1592），检查晚了就查不到「计划也引用了这个文件」这一事实
    //   · typeof 守卫：本函数是同文件模块级函数，生产运行时必然存在；
    //     守卫只为兼容「按函数清单抽取源码」的既有测试装置（未抽取时不得抛 ReferenceError）
    let extra = null;
    if (candidate && typeof _collectExtraAssetReferences === 'function') {
      try {
        extra = _collectExtraAssetReferences(candidate);
      } catch (e) {
        extra = {
          checked: true, references: [], unconfirmed: true,
          error: 'extra-collect-exception: ' + String((e && e.message) || e), sourcesComplete: false
        };
      }
    }
    // 诊断列表（只取 plan / pubs / active 三类；**绝不含路径或文件内容**，避免泄露到渲染层）
    const extraRefs = [];
    if (extra && Array.isArray(extra.references)) {
      for (let i = 0; i < extra.references.length; i++) {
        const r = extra.references[i] || {};
        const src = String(r.source || '');
        if (src !== 'plan' && src !== 'pubs' && src !== 'active') continue;
        extraRefs.push({
          source: src,
          workId: String(r.workId == null ? '' : r.workId),
          stageId: String(r.stageId == null ? '' : r.stageId),
          taskId: String(r.taskId == null ? '' : r.taskId),
          status: String(r.status == null ? '' : r.status),
          pubKey: String(r.pubKey == null ? '' : r.pubKey),
          platform: String(r.platform == null ? '' : r.platform)
        });
      }
    }
    // 6) 删除作品数据（作品行 + 发布记录 + 计划 + 自己的映射）
    let delOk = false;
    try {
      delOk = store.deleteWork(id) !== false;
    } catch (e) {
      return {
        ok: false, error: 'work-delete-failed', workId: id, workDeleted: false, videoDeleted: false,
        detail: String((e && e.message) || e)
      };
    }
    if (!delOk) {
      // 7) 作品数据删除失败 → 立即中止，**绝不删除文件**
      return {
        ok: false, error: 'work-delete-failed', workId: id, workDeleted: false, videoDeleted: false,
        detail: '作品数据删除失败，已放弃删除视频文件'
      };
    }
    // 作品数据已删除
    if (!candidate) {
      // 没有关联视频（或不在可回收范围内）→ 只删作品数据
      return {
        ok: true, workId: id, workDeleted: true, videoDeleted: false, videoKept: false,
        videoPath: videoPath, reason: videoPath ? 'video-out-of-scope' : 'no-video',
        videoKeptReason: '', extraRefs: []
      };
    }
    // 8) 引用关系无法确认 → 保留文件（fail-closed）
    if (owners.unconfirmed === true || owners.error) {
      return {
        ok: true, workId: id, workDeleted: true, videoDeleted: false, videoKept: true,
        videoPath: candidate, reason: 'video-reference-unconfirmed',
        error: String(owners.error || ''),
        detail: '无法确认其它引用关系，已保留视频文件',
        videoKeptReason: 'video-reference-unconfirmed', extraRefs: extraRefs
      };
    }
    // 8b) 还有其它作品 / 草稿引用 → 保留文件
    if (owners.realWorkIds.length > 0 || owners.draftOwnerIds.length > 0) {
      const keepReason = owners.realWorkIds.length > 0 ? 'still-shared' : 'draft-referenced';
      return {
        ok: true, workId: id, workDeleted: true, videoDeleted: false, videoKept: true,
        videoPath: candidate, sharedWith: owners.realWorkIds, draftReferenced: owners.draftOwnerIds.length > 0,
        reason: keepReason,
        videoKeptReason: keepReason, extraRefs: extraRefs
      };
    }
    // 8c) ★ ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001：plan / pubs / active 三类来源判定
    //   判定顺序（照 M3 裁定）：
    //     ① 枚举失败 / 结果不完整（error 非空 或 unconfirmed === true）⇒ 保留（fail-closed）
    //     ② plan 来源存在**未完成**引用（status ≠ done / cancelled）⇒ 保留
    //     ③ pubs 来源存在引用 ⇒ 保留
    //     ④ active 来源存在引用 ⇒ 保留
    //     ⑤ 全无 ⇒ 继续走既有 _safeUnlinkManagedArchive（路径校验 + 身份校验不被绕过）
    //   ★★ 绝不使用 `sourcesComplete === false` 作为保留条件：
    //     pubs.video_path 列未落地 ⇒ available.pubs 恒为 false ⇒ sourcesComplete 恒为 false，
    //     用它做保留条件会让视频**永远删不掉**（功能倒退）。
    //     与 assessFinalVideoCleanup() 的差别：那里 sourcesComplete 是**自动清理链路**的硬闸门，
    //     本处是**显式用户删除**动作，语义不同 —— 后人请勿照搬。
    if (extra) {
      if (extra.unconfirmed === true || extra.error) {
        return {
          ok: true, workId: id, workDeleted: true, videoDeleted: false, videoKept: true,
          videoPath: candidate, reason: 'video-reference-unconfirmed',
          error: String(extra.error || ''),
          detail: '无法确认计划 / 发布记录 / 活动资产引用关系，已保留视频文件',
          videoKeptReason: 'video-reference-unconfirmed', extraRefs: extraRefs
        };
      }
      let planHit = false;
      let pubsHit = false;
      let activeHit = false;
      for (let i = 0; i < extraRefs.length; i++) {
        const r = extraRefs[i];
        if (r.source === 'plan') {
          // status 为空 / unknown / 任何非终态都算「未完成」⇒ 保守保留
          if (r.status !== 'done' && r.status !== 'cancelled') planHit = true;
        } else if (r.source === 'pubs') {
          pubsHit = true;
        } else if (r.source === 'active') {
          activeHit = true;
        }
      }
      const hitReason = planHit ? 'plan-referenced' : (pubsHit ? 'pubs-referenced' : (activeHit ? 'active-referenced' : ''));
      if (hitReason) {
        return {
          ok: true, workId: id, workDeleted: true, videoDeleted: false, videoKept: true,
          videoPath: candidate, reason: hitReason,
          detail: '该视频仍被计划 / 发布记录 / 活动资产引用，已保留视频文件',
          videoKeptReason: hitReason, extraRefs: extraRefs
        };
      }
    }
    // 9) 没有任何其它引用 → 安全删除文件
    const un = _safeUnlinkManagedArchive(candidate);
    if (!un.ok) {
      // 10) 删除失败：不恢复已删除的作品数据与映射，留下文件作为孤儿
      return {
        ok: true, workId: id, workDeleted: true, videoDeleted: false, videoKept: true,
        videoPath: candidate, reason: 'video-delete-failed', error: un.error, detail: un.detail,
        videoKeptReason: '', extraRefs: extraRefs
      };
    }
    return {
      ok: true, workId: id, workDeleted: true, videoDeleted: true, videoKept: false,
      videoPath: candidate, reason: 'video-reclaimed',
      videoKeptReason: '', extraRefs: []
    };
  } catch (e) {
    return {
      ok: false, error: 'exception', detail: String((e && e.message) || e),
      workDeleted: false, videoDeleted: false
    };
  }
}

// 取 GitHub 发布目标：token + 绑定的 publishRepo（与 github:put-file 同一数据源）。
//   owner/repo 一律来自绑定配置，绝不采用前端传值。
async function resolveGithubTarget() {
  let token = null;
  let tokenSource = null;
  try {
    const oauthRec = await oauth.getTokenForInternal('github');
    if (oauthRec && oauthRec.access_token) {
      token = oauthRec.access_token;
      tokenSource = 'oauth';
    }
  } catch (_e) {}
  if (!token) {
    return {
      ok: false,
      error: 'no-token',
      detail: '未配置 GitHub Token。请到「设置 → GitHub 发布」添加 Personal Access Token（推荐，需勾选 Contents: Read and write）并填写发布仓库。'
    };
  }
  const publishRepo = await readPublishRepo();
  if (!publishRepo || !publishRepo.owner || !publishRepo.repo) {
    return {
      ok: false,
      error: 'no-publish-repo',
      detail: '请先在「推广渠道 → GitHub → 添加 Personal Access Token」时填写「发布仓库」并保存。Rokit 必须用你指定的仓库发布文章，不会根据其它线索猜测。'
    };
  }
  return { ok: true, token: token, tokenSource: tokenSource, publishRepo: publishRepo };
}

// 上传成品 MP4 + 封面 JPEG 到同一仓库的 videos/ 目录。
//   payload: { finalVideoPath, videoPath, coverPath, atSeconds? }
//     finalVideoPath  渲染层当前合成出的成品 MP4 绝对路径（主进程做白名单校验）
//     videoPath       仓库内目标路径，如 videos/demo-20260101.mp4
//     coverPath       仓库内封面路径，如 videos/demo-20260101-cover.jpg
//   执行顺序：校验最终视频 → 提取封面 → 上传 MP4 → 上传封面。
//   任何一步失败都返回 ok:false，绝不把部分成功报告为成功。
// 普通自动发布的视频上传入口（渲染层 window.publishGithubVideo → github:put-video）。
// 首秀计划执行器复用同一个函数（由 createGithubPlanExecutor 注入），不复制第二套上传实现。
async function githubPutVideo(payload) {
  const p = payload || {};
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：GitHub 视频 + 封面上传的真实发布根。
  var ghvGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'github', 'githubPutVideo');
  if (!ghvGate.allowed) {
    logger.warn('[githubPutVideo] 发布被权限闸门拒绝', { reason: ghvGate.reason, permission: ghvGate.permission });
    return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('github', ghvGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'github' });
  }
  try {
    // 1) 校验最终成品视频（必须是真实存在、非空、位于白名单目录的 .mp4）
    const fin = resolveFinalVideoFile(p.finalVideoPath);
    if (!fin.ok) return { ok: false, stage: 'final-video', ...fin };
    // 大小预检：超限时在读进内存之前就报错，避免白读一次大文件
    if (fin.size > pubex.GH_MAX_FILE_BYTES) {
      return {
        ok: false,
        stage: 'final-video',
        error: 'file-too-large',
        size: fin.size,
        max: pubex.GH_MAX_FILE_BYTES,
        detail: '成品视频 ' + (fin.size / 1024 / 1024).toFixed(1) + 'MB 超过 GitHub Contents API 上限 100MB，请压缩后再发布'
      };
    }
    if (!p.videoPath || !p.coverPath) {
      return { ok: false, stage: 'final-video', error: 'missing-params', detail: 'videoPath / coverPath 必填' };
    }

    // 2) 从最终视频提取封面（复用 video.generateThumbnail，不重复实现解码逻辑）
    const atSeconds = Number(p.atSeconds) || 0;
    let coverBuf;
    try {
      const thumb = await video.generateThumbnail(fin.filePath, { atSeconds: atSeconds, width: 1280 });
      if (!thumb || !thumb.ok || !thumb.path || !fs.existsSync(thumb.path)) {
        return { ok: false, stage: 'cover', error: 'cover-extract-failed', detail: '封面提取失败，未发布视频' };
      }
      coverBuf = fs.readFileSync(thumb.path);
    } catch (e) {
      return {
        ok: false,
        stage: 'cover',
        error: 'cover-extract-failed',
        detail: '封面提取失败（' + String((e && e.message) || e) + '），未发布视频'
      };
    }
    if (!coverBuf || coverBuf.length <= 0) {
      return { ok: false, stage: 'cover', error: 'cover-empty', detail: '封面文件为空，未发布视频' };
    }

    // 3) 取发布目标（token + 绑定仓库）
    const target = await resolveGithubTarget();
    if (!target.ok) return { ok: false, stage: 'auth', ...target };

    const branch = 'main';
    const base = { owner: target.publishRepo.owner, repo: target.publishRepo.repo, branch: branch };

    // 4) 上传 MP4（二进制，绝不当 UTF-8 文本编码）
    let videoBuf;
    try {
      videoBuf = fs.readFileSync(fin.filePath);
    } catch {
      return { ok: false, stage: 'video-upload', error: 'video-read-failed', detail: '读取成品视频失败' };
    }
    const vr = await pubex.githubPutBinary(target.token, Object.assign({}, base, {
      path: p.videoPath,
      buffer: videoBuf,
      message: 'Publish video via Rokit'
    }));
    if (!vr || !vr.ok) {
      // 不回传 base64 / 绝对路径，只回错误码与可展示的 detail
      return { ok: false, stage: 'video-upload', error: vr && vr.error, status: vr && vr.status, detail: vr && vr.detail };
    }

    // 5) 上传封面
    const cr = await pubex.githubPutBinary(target.token, Object.assign({}, base, {
      path: p.coverPath,
      buffer: coverBuf,
      message: 'Publish video cover via Rokit'
    }));
    if (!cr || !cr.ok) {
      return {
        ok: false,
        stage: 'cover-upload',
        error: cr && cr.error,
        status: cr && cr.status,
        detail: cr && cr.detail,
        videoPath: p.videoPath,
        videoHtmlUrl: vr.content && vr.content.html_url
      };
    }

    try {
      logger.info('[GitHub Publisher] video uploaded', {
        path: String(p.videoPath),
        cover: String(p.coverPath),
        bytes: videoBuf.length,
        coverBytes: coverBuf.length
      });
    } catch (_e) {}

    // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：GitHub 视频 + 封面都上传成功。
    //   ★ 判定依据 = MP4 与封面**两次** GitHub Contents API 写入都返回 ok
    //     （任一失败都会在上面的分支提前 return，因此走到这里说明两者都成功）。
    //   ★ **只在渲染层不可见时**才发事件（首秀计划执行器直接调用本函数）。
    //     普通自动发布走渲染层 ⇒ 由 markPub 落库后统一上报（避免重复计数）。
    if (p.correlationKey) {
      try {
        publishEventEmitter.emitPublishSuccess('github', 'githubPutVideo', { correlationKey: p.correlationKey });
      } catch (_e) { /* 统计异常绝不影响发布结果 */ }
    }

    // 6) 回传仓库内真实路径，供渲染层拼相对引用（不含本地绝对路径）
    return {
      ok: true,
      videoPath: String(p.videoPath).replace(/^\/+/, ''),
      coverPath: String(p.coverPath).replace(/^\/+/, ''),
      videoHtmlUrl: vr.content && vr.content.html_url,
      coverHtmlUrl: cr.content && cr.content.html_url,
      videoBytes: videoBuf.length,
      coverBytes: coverBuf.length,
      targetFullName: target.publishRepo.full_name || (target.publishRepo.owner + '/' + target.publishRepo.repo),
      targetOwner: target.publishRepo.owner,
      targetRepo: target.publishRepo.repo,
      tokenSource: target.tokenSource
    };
  } catch (e) {
    return { ok: false, stage: 'exception', error: 'exception', detail: String((e && e.message) || e) };
  }
}
ipcMain.handle('github:put-video', (_e, payload) => githubPutVideo(payload || {}));

// ---------- GitHub Pages：站点文章页 + 视频 ----------
//
// 目录约定（Pages 发布源硬限制：source.path 只允许 '/' 或 '/docs'）：
//   docs/index.html              站点首页
//   docs/posts/<slug>.html       文章页
//   docs/assets/<slug>.mp4       最终成片
//   docs/assets/<slug>-cover.jpg 封面
//
// 权限：读 Pages 需 Pages:read；创建/改配置需 Pages:write + Administration:write。
//   Contents 权限**不足以**改 Pages 设置，权限不足时如实告知用户，不假装成功。
ipcMain.handle('github:pages-status', async () => {
  const target = await resolveGithubTarget();
  if (!target.ok) return target;
  const info = await pubex.githubGetPages(target.token, target.publishRepo.owner, target.publishRepo.repo);
  return Object.assign({}, info, {
    owner: target.publishRepo.owner,
    repo: target.publishRepo.repo,
    // 项目站点 URL 形如 https://owner.github.io/repo（用户站点则是 https://owner.github.io）
    siteUrl: 'https://' + target.publishRepo.owner + '.github.io/'
      + (target.publishRepo.owner === target.publishRepo.repo ? '' : target.publishRepo.repo),
    repoPath: target.publishRepo.owner + '/' + target.publishRepo.repo
  });
});

// 发布站点：视频 + 封面 + 文章 HTML + 首页，然后请求构建。
//   payload: { finalVideoPath, slug, title, body, date? }
//   流程：校验视频 → 提取封面 → 查 Pages → 传视频/封面 → 生成并传 HTML → 传首页 → 请求构建
//   只有「文件都上传并校验通过」才返回 uploaded；页面是否已上线由 deployStatus 表达。
// 普通自动发布（渲染层 window.publishGithubPages → github:publish-pages）的页面发布入口。
// 首秀计划执行器复用同一个函数（由 createGithubPlanExecutor 注入 publishPages），不复制第二套页面逻辑。
async function githubPublishPages(payload) {
  const p = payload || {};
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：GitHub Pages 站点发布的真实发布根。
  var ghpGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'github', 'githubPublishPages');
  if (!ghpGate.allowed) {
    logger.warn('[githubPublishPages] 发布被权限闸门拒绝', { reason: ghpGate.reason, permission: ghpGate.permission });
    return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('github', ghpGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'github' });
  }
  try {
    // 1) 必须是真实存在的最终成品视频
    const fin = resolveFinalVideoFile(p.finalVideoPath);
    if (!fin.ok) return { ok: false, stage: 'final-video', ...fin };
    if (fin.size > pubex.GH_MAX_FILE_BYTES) {
      return {
        ok: false, stage: 'final-video', error: 'file-too-large',
        size: fin.size, max: pubex.GH_MAX_FILE_BYTES,
        detail: '成品视频 ' + (fin.size / 1024 / 1024).toFixed(1) + 'MB 超过 GitHub 上限 100MB'
      };
    }
    const slug = String(p.slug || '').trim();
    if (!/^[a-z0-9._-]{1,60}$/i.test(slug)) {
      return { ok: false, stage: 'params', error: 'bad-slug', detail: 'slug 非法' };
    }

    // 2) 提取封面（复用 video.generateThumbnail）
    let coverBuf;
    try {
      const thumb = await video.generateThumbnail(fin.filePath, { atSeconds: 0, width: 1280 });
      if (!thumb || !thumb.ok || !thumb.path || !fs.existsSync(thumb.path)) {
        return { ok: false, stage: 'cover', error: 'cover-extract-failed', detail: '封面提取失败，未发布网页' };
      }
      coverBuf = fs.readFileSync(thumb.path);
    } catch {
      return { ok: false, stage: 'cover', error: 'cover-extract-failed', detail: '封面提取失败，未发布网页' };
    }

    // 3) 取绑定目标 + Pages 状态
    const target = await resolveGithubTarget();
    if (!target.ok) return { ok: false, stage: 'auth', ...target };
    const owner = target.publishRepo.owner;
    const repo = target.publishRepo.repo;
    const branch = 'main';

    let pages = await pubex.githubGetPages(target.token, owner, repo);
    // 未启用时尝试自动启用；失败（多为权限不足）如实返回，让用户去 Settings 处理
    if (!pages.enabled && pages.error === 'pages-not-enabled') {
      const en = await pubex.githubEnablePages(target.token, owner, repo, branch);
      if (!en.ok) {
        return {
          ok: false, stage: 'pages-enable', error: en.error, status: en.status,
          needsPermission: !!en.needsPermission,
          detail: en.detail || '',
          repoUrl: 'https://github.com/' + owner + '/' + repo + '/settings/pages'
        };
      }
      pages = await pubex.githubGetPages(target.token, owner, repo);
    }
    if (!pages.enabled) {
      return {
        ok: false, stage: 'pages-status',
        error: pages.error || 'pages-unavailable',
        needsPermission: !!pages.needsPermission,
        detail: '无法读取 GitHub Pages 状态',
        repoUrl: 'https://github.com/' + owner + '/' + repo + '/settings/pages'
      };
    }
    // Pages 存在但发布源不是 docs/：如实提示，不擅自改用户站点配置
    if (pages.servesDocs === false) {
      return {
        ok: false, stage: 'pages-source',
        error: 'pages-source-mismatch',
        detail: '该仓库的 Pages 发布源是 ' + (pages.sourcePath || '/') + '，不是 /docs。请在 Settings → Pages 中改为 main 分支 /docs 目录后再发布。',
        repoUrl: 'https://github.com/' + owner + '/' + repo + '/settings/pages'
      };
    }

    const base = { owner: owner, repo: repo, branch: branch };
    const assetDir = pubex.GH_PAGES_ASSET_DIR;
    const videoPath = assetDir + '/' + slug + '.mp4';
    const coverPath = assetDir + '/' + slug + '-cover.jpg';
    const pagePath = pubex.GH_PAGES_POST_DIR + '/' + slug + '.html';

    // 4) 上传 MP4 + 封面，并校验远端确实存在
    let videoBuf;
    try { videoBuf = fs.readFileSync(fin.filePath); }
    catch (_e) { return { ok: false, stage: 'video-upload', error: 'video-read-failed', detail: '读取成品视频失败' }; }

    const vr = await pubex.githubPutBinary(target.token, Object.assign({}, base, {
      path: videoPath, buffer: videoBuf, message: 'Publish site video via Rokit'
    }));
    if (!vr || !vr.ok) {
      return { ok: false, stage: 'video-upload', error: vr && vr.error, status: vr && vr.status, detail: vr && vr.detail };
    }
    const vVerify = await pubex.githubVerifyFile(target.token, owner, repo, videoPath, branch);
    if (!vVerify.ok) {
      return { ok: false, stage: 'video-verify', error: 'video-verify-failed', detail: '视频上传后校验失败' };
    }

    const cr = await pubex.githubPutBinary(target.token, Object.assign({}, base, {
      path: coverPath, buffer: coverBuf, message: 'Publish site cover via Rokit'
    }));
    if (!cr || !cr.ok) {
      return { ok: false, stage: 'cover-upload', error: cr && cr.error, status: cr && cr.status, detail: cr && cr.detail, videoPath: videoPath };
    }

    // 5) 生成文章页 HTML（仓库内路径前缀 → 兼容 https://owner.github.io/repo/）
    const repoPath = owner + '/' + repo;
    const renderer = require('./gh-pages-render');
    const html = renderer.renderPostPage({
      title: p.title || '文章',
      body: p.body || '',
      videoUrl: videoPath,
      repoPath: repoPath,
      date: p.date || ''
    });
    const pr = await pubex.githubPutPagesHtml(target.token, Object.assign({}, base, {
      path: pagePath, message: 'Publish site page via Rokit', html: html
    }));
    if (!pr || !pr.ok) {
      return { ok: false, stage: 'page-upload', error: pr && pr.error, detail: pr && pr.detail, videoPath: videoPath };
    }
    const pVerify = await pubex.githubVerifyFile(target.token, owner, repo, pagePath, branch);
    if (!pVerify.ok) {
      return { ok: false, stage: 'page-verify', error: 'page-verify-failed', detail: '页面上传后校验失败' };
    }

    // 6) 首页（列出当前文章）
    const siteBase = 'https://' + owner + '.github.io/' + (owner === repo ? '' : repo + '/');
    const indexHtml = renderer.renderIndexPage({
      title: 'Rokit 发布',
      items: [{ href: 'posts/' + slug + '.html', title: p.title || '文章', date: p.date || '' }]
    });
    await pubex.githubPutPagesHtml(target.token, Object.assign({}, base, {
      path: pubex.GH_PAGES_DIR + '/index.html', message: 'Update site index via Rokit', html: indexHtml
    }));

    // 7) 请求一次构建；构建未完成不算"网页已发布"
    let deploy = 'unknown';
    const br = await pubex.githubRequestPagesBuild(target.token, owner, repo);
    if (br.ok) {
      deploy = 'building';
      // 轮询几次确认最终状态
      for (let i = 0; i < 3; i++) {
        await new Promise(function (r) { setTimeout(r, 2500); });
        const lb = await pubex.githubGetLatestPagesBuild(target.token, owner, repo);
        if (!lb.ok) break;
        if (lb.status === 'built') { deploy = 'built'; break; }
        if (lb.status === 'errored') { deploy = 'errored'; break; }
      }
    }

    // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：GitHub Pages 站点文件全部上传成功。
    //   ★ 判定依据 = 视频 / 封面 / 文章 HTML / 首页**全部**上传并校验通过（走到这里说明都成功）。
    //   ★ deployStatus='errored' 表示 Pages 构建失败 —— 文件已写入仓库，
    //     但站点未上线。这**仍算一次发布动作成功**（内容已发布到仓库），
    //     与既有 pubs 记录口径一致（publish_mode='browser'）。
    //   ★ **只在渲染层不可见时**才发事件（首秀计划执行器直接调用本函数）。
    if (p.correlationKey) {
      try {
        publishEventEmitter.emitPublishSuccess('github', 'githubPublishPages', { correlationKey: p.correlationKey });
      } catch (_e) { /* 统计异常绝不影响发布结果 */ }
    }

    return {
      ok: true,
      uploaded: true,
      deployStatus: deploy,                       // built | building | errored | unknown
      pageUrl: siteBase + 'posts/' + slug + '.html',
      siteUrl: siteBase,
      videoUrl: siteBase + videoPath,
      coverUrl: siteBase + coverPath,
      videoPath: videoPath, coverPath: coverPath, pagePath: pagePath,
      videoBytes: videoBuf.length,
      targetFullName: repoPath
    };
  } catch (e) {
    return { ok: false, stage: 'exception', error: 'exception', detail: String((e && e.message) || e) };
  }
}
ipcMain.handle('github:publish-pages', (_e, payload) => githubPublishPages(payload || {}));

ipcMain.handle('github:probe', async () => {
  // 仅验证凭据是否有效（用 /user 端点）
  // v1.21：Token 统一来自 oauth-github record（设置 → GitHub 发布 写入）
  let token = null;
  try {
    const oauthRec = await oauth.getTokenForInternal('github');
    if (oauthRec && oauthRec.access_token) token = oauthRec.access_token;
  } catch (_e) {}
  if (!token) return { ok: false, error: 'missing-github-token' };
  try {
    const res = await fetchWithTimeout('https://api.github.com/user', {
      headers: {
        'Authorization': 'token ' + token,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'Rokit-L1/1.5'
      }
    }, 9000);
    if (!res.ok) return { ok: false, status: res.status, error: res.status === 401 ? 'Token 失效或权限不足' : ('HTTP ' + res.status) };
    const j = await res.json().catch(function () { return null; });
    return { ok: true, login: j && j.login, avatar: j && j.avatar_url };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

// ---------- 作品信息抓取（GitHub 仓库 / 普通网址） ----------
function decodeHtml(v) {
  return String(v)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, function (_, n) { try { return String.fromCharCode(+n); } catch (_e) { return ''; } });
}
// v1.9：GitHub URL → "owner/repo" 解析
//   - 支持 https/http/无协议（自动补 https://）
//   - 尾斜杠、?query、#fragment、.git 后缀都被剥离
//   - /issues/123、/releases 等子路径仍能解析出 base repo
//   - 拒绝非仓库路径（owner in 黑名单）：/settings, /login, /explore, /pricing 等
//   - GitHub 用户名/仓库名做粗略合法性校验（避免把 `foo/bar/` 这种被错误拆分的脏数据放过去）
//   - 返回 null 表示「不是 GitHub 仓库」
var __GH_OWNER_BLACKLIST = /^(settings|login|logout|signup|join|explore|topics|trending|collections|events|sponsors|orgs|marketplace|pricing|features|enterprise|customer-stories|security|team|jobs|sitemap|mobile|contact|about|notifications|search|new|home|privacy|terms|pulls|issues|discussions|wiki|projects)$/i;
function ghRepoPart(rawUrl) {
  if (!rawUrl) return null;
  var s = String(rawUrl).trim();
  if (!s) return null;
  // 补协议
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  var u;
  try { u = new URL(s); } catch (_e) { return null; }
  // 只接受 github.com 顶级域（允许 www.）
  if (!/^(www\.)?github\.com$/i.test(u.hostname)) return null;
  // 拆 path
  var parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (parts.length < 2) return null;
  var owner = parts[0];
  var repo  = (parts[1] || '').replace(/\.git$/i, '').replace(/[?#].*$/i, '');
  if (!owner || !repo) return null;
  // 黑名单：owner 是 GitHub 站点保留路径（不是用户/组织）
  if (__GH_OWNER_BLACKLIST.test(owner)) return null;
  // 用户名规则粗校验：字母数字 + . _ -，首尾不能是 . _ -
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(owner)) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(repo)) return null;
  return owner + '/' + repo;
}
async function fetchWithTimeout(url, opt, ms) {
  var ctrl = new AbortController();
  var t = setTimeout(function () { ctrl.abort(); }, ms || 9000);
  try { return await fetch(url, Object.assign({ signal: ctrl.signal }, opt || {})); }
  finally { clearTimeout(t); }
}
// v1.10：fetchGithubMeta 接受可选 token；为 null 时不附加 Authorization header
//   - Star 统计 / 作品元数据抓取复用本函数
//   - 公开仓库无 token 也能访问；带 token 提升 rate limit（60/h → 5000/h）
//   - v1.10：错误响应会把 GitHub 的 JSON `message` 字段拼进 Error.message，便于前端/日志看到真实原因
async function fetchGithubMeta(ownerRepo, token) {
  // v1.10 fix：必须分别 encode owner / repo，**不能**对整个 "owner/repo" 字符串 encode，
  //   否则 owner 和 repo 之间的 '/' 会被编码成 %2F，GitHub 收到的是字面
  //   `repos/Terryzjn%2FRokit_dev`（单段路径含 %2F），不展开 → 永远 404。
  var slash = String(ownerRepo || '').indexOf('/');
  var owner = slash >= 0 ? String(ownerRepo).slice(0, slash) : String(ownerRepo);
  var repo  = slash >= 0 ? String(ownerRepo).slice(slash + 1) : '';
  var api = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo);
  var baseHeaders = { 'User-Agent': 'tuiguang-huojian/1.0', 'Accept': 'application/vnd.github+json' };
  var authedHeaders = token ? Object.assign({}, baseHeaders, { 'Authorization': 'Bearer ' + token }) : baseHeaders;
  var hasAuth = !!token;
  // v1.10：精确请求日志（按需求二/三/七）—— 绝不打 token，仅显示 "hasToken"
  try {
    console.warn('[GitHub Stars] request');
    console.warn('  requestUrl: ' + api);
    console.warn('  hasToken: ' + hasAuth);
  } catch(_e) {}
  var res;
  try {
    res = await fetchWithTimeout(api, { headers: authedHeaders });
  } catch (netErr) {
    // 网络层异常（fetch failed / AbortError / DNS 等），**绝不吞**
    var name = (netErr && netErr.name) || '';
    var msg = String((netErr && netErr.message) || netErr);
    var code = '';
    if (netErr && netErr.cause && netErr.cause.code) code = String(netErr.cause.code);
    try {
      console.warn('[GitHub Stars] NETWORK ERROR');
      console.warn('  requestUrl: ' + api);
      console.warn('  name: ' + name);
      console.warn('  message: ' + msg);
      console.warn('  code: ' + (code || '-'));
    } catch(_e) {}
    var tail = code ? (' · code=' + code) : '';
    throw new Error('GitHub 网络错误（' + name + '）：' + msg + tail);
  }
  // 成功拿到响应（不论 2xx 还是 4xx/5xx）
  try {
    console.warn('[GitHub Stars] response');
    console.warn('  requestUrl: ' + api);
    console.warn('  status: ' + res.status);
    console.warn('  statusText: ' + (res.statusText || ''));
    console.warn('  ok: ' + (res.ok ? 'true' : 'false'));
  } catch(_e) {}
  if (!res.ok) {
    // 提取 GitHub JSON `message` + documentation_url（按需求三）
    var ghMsg = '';
    var ghDocUrl = '';
    try {
      var errBody = await res.text();
      try {
        var errJson = JSON.parse(errBody);
        if (errJson && typeof errJson.message === 'string') ghMsg = errJson.message;
        if (errJson && typeof errJson.documentation_url === 'string') ghDocUrl = errJson.documentation_url;
      } catch (_e) {
        // 非 JSON 响应（如 5xx HTML）保留 raw 文本前 200 字
        ghMsg = String(errBody || '').slice(0, 200);
      }
    } catch (_e) {}
    try {
      console.warn('[GitHub Stars] ERROR BODY');
      console.warn('  message: ' + (ghMsg || '(none)'));
      console.warn('  documentation_url: ' + (ghDocUrl || '(none)'));
    } catch(_e) {}
    // 抛出一个"干净"的 Error，message 只含 HTTP 状态；GitHub message 放在 .ghMessage
    // 属性里，refreshGithubStats 据此组装前端 toast（避免重复拼接）
    var err = new Error('GitHub API HTTP ' + res.status);
    err.httpStatus = res.status;
    err.ghMessage = ghMsg || '';
    err.ghDocUrl = ghDocUrl || '';
    err.requestUrl = api;
    throw err;
  }
  var j = await res.json();
  var readme = '';
  try {
    var rr = await fetchWithTimeout(api + '/readme', { headers: authedHeaders });
    if (rr.ok) readme = String(await rr.text()).slice(0, 1500);
  } catch (_e) {}
  return {
    kind: 'github',
    url: j.html_url || ('https://github.com/' + ownerRepo),
    title: j.full_name || ownerRepo,
    description: j.description || '',
    stars: j.stargazers_count || 0,
    forks: j.forks_count || 0,
    language: j.language || '',
    topics: Array.isArray(j.topics) ? j.topics : [],
    readme: readme
  };
}
async function fetchWebMeta(url) {
  var res = await fetchWithTimeout(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36' } });
  if (!res.ok) throw new Error('页面无法访问（HTTP ' + res.status + '）');
  var html = await res.text();
  var head = html.slice(0, 30000);
  var pick = function (pats) {
    for (var i = 0; i < pats.length; i++) {
      var x = head.match(pats[i]);
      if (x && x[1] && x[1].trim()) return decodeHtml(x[1].trim());
    }
    return '';
  };
  var title = pick([/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i, /<title[^>]*>([^<]*)<\/title>/i]);
  var desc = pick([/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i]);
  return { kind: 'web', url: url, title: title, description: desc };
}
async function fetchPageMeta(url) {
  var g = ghRepoPart(url);
  if (g) return await fetchGithubMeta(g);
  if (/^https?:\/\//i.test(url)) return await fetchWebMeta(url);
  throw new Error('请输入有效的网址（http/https 开头）');
}

ipcMain.handle('shell:openExternal', (_e, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    return shell.openExternal(url);
  }
  return false;
});

ipcMain.handle('fetch:meta', async (_e, url) => fetchPageMeta(String(url || '').trim()));

// ---------- 自动发布浏览器（内置持久化登录态，按平台自动填表/发布） ----------
// =====================================================================
// R6 · 导航 attempt 状态机（纯函数组）
// -----------------------------------------------------------------
// 目的：把散落在各处的 load 回调，收敛为**一个唯一的终态仲裁入口**：
//       settleNavAttempt(a, evidence) → arbitrateNavTerminal(a, evidence)
//
// 硬约束（不得违反）：
//   1. 禁止用 errorCode 参与终态裁决 —— errorCode 仅作诊断记录。
//      （Chromium net error 数值映射无法由 electron.d.ts 证明，故从设计依赖中剔除。）
//   2. 禁止用固定延时 / 超时 / 定时器 / last-event-wins 代替完成屏障。
//      完成屏障的唯一依据是 electron.d.ts 的文档级保证：
//        loadFile() / loadURL() 的 Promise resolve ⟺ did-finish-load，
//                                            reject  ⟺ did-fail-load。
//   3. 禁止把 attempt 终态（a.terminal）与资源释放状态（a.cleanup.state）互相覆盖。
//   4. 终态不可逆：已有终态时，新到达的证据只进 a.diag，不重新裁决、不重复退役。
//   5. 本组函数必须保持为**可被 tests/single-instance.test.js 的 extractFunction
//      独立抽取的纯函数**：不依赖 Electron、不依赖 DOM、不读全局可变状态
//      （唯一例外是模块级 generation 计数器 navGenerationState）。
// =====================================================================

// 模块级 generation 计数器（单调递增）。仅 nextNavGeneration 使用。
var navGenerationState = { counter: 0 };

// 归属锚点：窗口实例 → 该窗口当前的导航 attempt。
// 这是"导航归属"的唯一依据（Electron 不提供导航 ID）。
var navOwnerAttempts = new WeakMap();

// 返回单调递增的 generation 令牌（归属锚点）。
function nextNavGeneration() {
  navGenerationState.counter += 1;
  return navGenerationState.counter;
}

// 创建一次导航 attempt 的初始对象。
//   terminal : null 表示"非终态"（判定终态的唯一依据）
//   state    : 'pending' → 终态后镜像 terminal 取值
//   cleanup  : **独立于终态**的资源释放状态（R3/R4 模型）
//              pending / cleaned / failed；cleanupInFlight 用于单飞保护。
//   evidence : 已累积的证据集合（归属与完成屏障的唯一依据）
//   diag     : 迟到证据的诊断记录（只增不改终态）
function createNavAttempt(opts) {
  var o = opts || {};
  var gen = typeof o.gen === 'number' ? o.gen : 0;
  return {
    gen: gen,
    attemptId: o.attemptId || ('nav-' + gen),
    owner: o.owner || null,
    url: o.url || '',
    // navigationScope：本轮有效枚举只有两个值（见 R7 §6.4）。
    // 'main-initial-only' = 主窗口创建时的初始 loadFile(index.html)；
    // 'window-local' = 窗口局部导航（既有行为）。默认值取保守值 'window-local'。
    navigationScope: o.navigationScope || 'window-local',
    state: 'pending',
    terminal: null,
    cleanup: { state: 'pending', cleanupInFlight: false, lastError: null },
    diag: [],
    evidence: {
      started: false,
      finish: false,
      fail: false,
      provisionalFail: false,
      promise: null,
      secondMainFrame: false,
      redirected: false,
      ownerRetired: false,
      mainFrameNavCount: 0
    },
    dispose: null
  };
}

// 是否已有终态（六种终态一视同仁：loaded / failed / aborted / superseded / conflict / retired）。
function isTerminalAttempt(a) {
  return !!(a && typeof a.terminal === 'string' && a.terminal !== '');
}

// attempt 是否已达成 'loaded'（调用方据此判断"窗口初始加载已完成"）。
// pending 与其它终态一律返回 false —— 不得把"等待时间较长"当成就绪。
function isNavAttemptReady(a) {
  return !!(a && a.terminal === 'loaded');
}

// 迟到证据只进诊断记录，不改变终态。
function recordNavDiagnostic(a, evidence) {
  if (!a) return null;
  if (!Array.isArray(a.diag)) a.diag = [];
  var ev = evidence || {};
  var entry = {
    kind: ev.kind || 'unknown',
    terminal: isTerminalAttempt(a) ? a.terminal : null,
    detail: ev
  };
  a.diag.push(entry);
  return entry;
}

// 把 did-start-navigation 的 details 归类。
// 只使用 details 字段（url / isSameDocument / isMainFrame），**不使用弃用位置参数**。
// seenMainFrameNavCount：当前 attempt 已经历的主框架跨文档导航次数（由调用方累计）。
// isRedirect 是**应用侧**标记（用于 did-redirect-navigation 事件），不是 Electron 字段。
// 返回：'initial' | 'same-document' | 'sub-frame' | 'redirect' | 'second-main-frame'
//   注意：同 URL 与不同 URL 走同一分支 —— 区分依据是 isSameDocument，不是 URL 相等性。
function classifyNavEvidence(details, seenMainFrameNavCount) {
  var d = details || {};
  var seen = typeof seenMainFrameNavCount === 'number' ? seenMainFrameNavCount : 0;
  if (d.isRedirect === true) return 'redirect';
  if (d.isSameDocument === true) return 'same-document';
  if (d.isMainFrame === false) return 'sub-frame';
  if (seen <= 0) return 'initial';
  return 'second-main-frame';
}

// 唯一写入 a.terminal 的地方。返回 { changed, from, to, reason }。
// 四级优先级（R6 §5.2）：
//   1. 已有终态 → 保持原终态，新证据只记诊断；
//   2. owner 已退役且 attempt 未终态 → 'retired'；
//   3. 归属无法证明 → 'conflict'；但已证明第二次独立主框架导航 → 'superseded'（例外优先）；
//   4. 归属已证明 ∧ 完成屏障已满足 → 正常裁决表。
function arbitrateNavTerminal(a, evidence) {
  if (!a) return { changed: false, from: null, to: null, reason: 'no-attempt' };
  var ev = evidence || {};
  var kind = ev.kind || '';
  var cls = ev.classify || null;
  var from = isTerminalAttempt(a) ? a.terminal : null;

  // ---- 优先级 1：已有终态 → 保持原终态；新证据只记诊断 ----
  if (from) {
    recordNavDiagnostic(a, ev);
    return { changed: false, from: from, to: from, reason: 'terminal-already-set' };
  }

  var E = a.evidence;
  if (!E || typeof E !== 'object') {
    E = {
      started: false, finish: false, fail: false, provisionalFail: false,
      promise: null, secondMainFrame: false, redirected: false,
      ownerRetired: false, mainFrameNavCount: 0
    };
    a.evidence = E;
  }

  // ---- 排除类证据：同文档导航 / 子框架导航 / 重定向 → 不改变终态 ----
  if (cls === 'same-document' || cls === 'sub-frame' || (kind === 'did-start-navigation' && ev.isMainFrame === false)) {
    recordNavDiagnostic(a, ev);
    return { changed: false, from: null, to: null, reason: 'excluded-navigation-class' };
  }
  if (cls === 'redirect' || kind === 'did-redirect-navigation') {
    E.redirected = true;
    recordNavDiagnostic(a, ev);
    return { changed: false, from: null, to: null, reason: 'redirect-observed' };
  }

  // ---- 证据合并 ----
  if (ev.classify === 'second-main-frame' || ev.secondMainFrame === true) {
    E.secondMainFrame = true;
  }
  if (kind === 'did-start-navigation' && (cls === 'initial' || cls === 'second-main-frame')) {
    E.started = true;
    E.mainFrameNavCount = (typeof E.mainFrameNavCount === 'number' ? E.mainFrameNavCount : 0) + 1;
  }
  if (kind === 'did-finish-load') E.finish = true;
  if (kind === 'did-fail-load') E.fail = true;
  if (kind === 'did-fail-provisional-load') E.provisionalFail = true;
  if (kind === 'promise-resolve') E.promise = 'resolve';
  if (kind === 'promise-reject') E.promise = 'reject';
  if (kind === 'owner-retired' || ev.ownerRetired === true) E.ownerRetired = true;

  // ---- 优先级 2：owner 已退役 ∧ attempt 尚未终态 → 'retired' ----
  //   owner 自身的退役状态与 attempt 的 retired 终态分别记录，不合并为同一字段。
  if (E.ownerRetired === true) {
    a.terminal = 'retired';
    a.state = 'retired';
    recordNavDiagnostic(a, ev);
    return { changed: true, from: null, to: 'retired', reason: 'owner-retired' };
  }

  // ---- 优先级 3：归属无法证明 → 'conflict'；已证明第二次独立主框架导航 → 'superseded'（例外优先）----
  if (E.secondMainFrame === true) {
    a.terminal = 'superseded';
    a.state = 'superseded';
    recordNavDiagnostic(a, ev);
    return { changed: true, from: null, to: 'superseded', reason: 'second-main-frame-navigation' };
  }
  if (ev.attributable === false) {
    a.terminal = 'conflict';
    a.state = 'conflict';
    recordNavDiagnostic(a, ev);
    return { changed: true, from: null, to: 'conflict', reason: 'attribution-unprovable' };
  }

  // ---- 优先级 4：归属已证明 ∧ 完成屏障已满足 → 正常裁决表 ----
  //   完成屏障：Promise 已 settle **且** 对应主框架终态事件已取得。
  //   Promise 与事件缺一不可 —— 不得假定事件缺失，也不得把 resolve 直接当成 loaded。
  var P = E.promise;
  var F = E.finish;
  var FL = E.fail;
  var PF = E.provisionalFail;
  if (!P || !(F || FL || PF)) {
    recordNavDiagnostic(a, ev);
    return { changed: false, from: null, to: null, reason: 'barrier-not-satisfied' };
  }
  // 矛盾证据：成功事件与失败事件并存 → conflict（不猜先后）
  if ((F && (FL || PF)) || (FL && PF)) {
    a.terminal = 'conflict';
    a.state = 'conflict';
    recordNavDiagnostic(a, ev);
    return { changed: true, from: null, to: 'conflict', reason: 'contradictory-evidence' };
  }
  var terminal = null;
  var reason = '';
  if (P === 'resolve') {
    if (F) {
      terminal = 'loaded';
      reason = 'promise-resolve+did-finish-load';
    } else {
      terminal = 'conflict';
      reason = 'promise-resolve+failure-event';
    }
  } else {
    if (PF) {
      terminal = 'aborted';
      reason = 'promise-reject+did-fail-provisional-load';
    } else if (FL) {
      terminal = 'failed';
      reason = 'promise-reject+did-fail-load';
    } else {
      terminal = 'conflict';
      reason = 'promise-reject+did-finish-load';
    }
  }
  a.terminal = terminal;
  a.state = terminal;
  recordNavDiagnostic(a, ev);
  return { changed: true, from: null, to: terminal, reason: reason };
}

// Promise resolve/reject 与导航事件的**统一入口** → arbitrateNavTerminal。
function settleNavAttempt(a, evidence) {
  if (!a) return { changed: false, from: null, to: null, reason: 'no-attempt' };
  return arbitrateNavTerminal(a, evidence);
}

// 幂等的资源释放（R3/R4 模型）。
//   · cleanupInFlight：单飞保护，防止同一资源并发重复清理；
//   · 清理失败 → state='failed'，保留残留与 lastError，**不伪装成功**；
//   · 清理重试**不得**重新执行 Promise/Event 裁决（本函数不触碰 a.terminal）。
function cleanupNavAttempt(a, doCleanup) {
  if (!a) return { state: 'failed', changed: false, reason: 'no-attempt' };
  var c = a.cleanup;
  if (!c || typeof c !== 'object') {
    c = { state: 'pending', cleanupInFlight: false, lastError: null };
    a.cleanup = c;
  }
  if (c.state === 'cleaned') return { state: 'cleaned', changed: false, reason: 'already-cleaned' };
  if (c.cleanupInFlight === true) return { state: c.state, changed: false, reason: 'cleanup-in-flight' };
  c.cleanupInFlight = true;
  var r = null;
  try {
    r = typeof doCleanup === 'function' ? doCleanup() : null;
  } catch (e) {
    c.state = 'failed';
    c.cleanupInFlight = false;
    c.lastError = String((e && e.message) || e);
    return { state: 'failed', changed: true, reason: 'cleanup-failed', error: c.lastError };
  }
  if (r && typeof r.then === 'function') {
    return r.then(
      function () {
        c.state = 'cleaned';
        c.cleanupInFlight = false;
        c.lastError = null;
        return { state: 'cleaned', changed: true, reason: 'cleaned' };
      },
      function (e) {
        c.state = 'failed';
        c.cleanupInFlight = false;
        c.lastError = String((e && e.message) || e);
        return { state: 'failed', changed: true, reason: 'cleanup-failed', error: c.lastError };
      }
    );
  }
  c.state = 'cleaned';
  c.cleanupInFlight = false;
  c.lastError = null;
  return { state: 'cleaned', changed: true, reason: 'cleaned' };
}

// ---- 归属锚点：窗口 → 当前 attempt ----

function bindNavAttempt(win, attempt) {
  try { if (win && attempt) navOwnerAttempts.set(win, attempt); } catch (_e) {}
  return attempt;
}

function currentNavAttempt(win) {
  try { return navOwnerAttempts.get(win) || null; } catch (_e) { return null; }
}

// 为窗口的**一次新导航**建立 attempt。
// 若该窗口已有未终态的 attempt → 新的独立主框架导航即将开始 → 原 attempt 进入 'superseded'。
// carryMainFrameNavCount：承接上一 attempt 的主框架导航计数（自发导航被替代时使用）。
function startNavAttempt(win, url, carryMainFrameNavCount, navigationScope) {
  var prev = currentNavAttempt(win);
  if (prev && !isTerminalAttempt(prev)) {
    settleNavAttempt(prev, { kind: 'second-main-frame', classify: 'second-main-frame', url: url || '' });
  }
  var gen = nextNavGeneration();
  var attempt = createNavAttempt({ gen: gen, attemptId: 'nav-' + gen, owner: win, url: url || '', navigationScope: navigationScope });
  if (typeof carryMainFrameNavCount === 'number') {
    attempt.evidence.mainFrameNavCount = carryMainFrameNavCount;
  }
  bindNavAttempt(win, attempt);
  return attempt;
}

// 给窗口挂上"导航终态"标准监听：webContents 级事件 → 该窗口的**当前 attempt**。
// 归属依据：窗口级"唯一活动导航链"——同一时刻该窗口只有一个进行中的 attempt；
//           第二次独立主框架导航一旦出现，原 attempt 立即 superseded 并换新 attempt。
function attachNavEvidenceListeners(win) {
  if (!win) return false;
  try {
    var wc = win.webContents;
    if (!wc || typeof wc.on !== 'function') return false;
    wc.on('did-start-navigation', function (details) {
      var cur = currentNavAttempt(win);
      if (!cur) return;
      var cls = classifyNavEvidence(details, cur.evidence.mainFrameNavCount);
      settleNavAttempt(cur, {
        kind: 'did-start-navigation',
        classify: cls,
        url: (details && details.url) || '',
        isSameDocument: !!(details && details.isSameDocument),
        isMainFrame: !(details && details.isMainFrame === false)
      });
      if (cls === 'second-main-frame' && cur.navigationScope === 'window-local') {
        // 原 attempt 已被第二次独立主框架导航替代 → 后续必须使用新的 attempt
        // scope 例外：只有 'window-local' 允许为第二次主框架导航创建新 attempt；
        // 'main-initial-only' 及任何未知取值一律不进入创建路径（保守失败）。
        startNavAttempt(win, (details && details.url) || '', cur.evidence.mainFrameNavCount, cur.navigationScope);
      }
    });
    wc.on('did-finish-load', function () {
      var cur = currentNavAttempt(win);
      if (!cur) return;
      settleNavAttempt(cur, { kind: 'did-finish-load' });
    });
    wc.on('did-fail-load', function (_event, errorCode, errorDescription, validatedURL, isMainFrame) {
      var cur = currentNavAttempt(win);
      if (!cur) return;
      if (isMainFrame === false) {
        recordNavDiagnostic(cur, { kind: 'did-fail-load', subFrame: true, errorCode: errorCode, errorDescription: errorDescription, validatedURL: validatedURL });
        return;
      }
      settleNavAttempt(cur, { kind: 'did-fail-load', errorCode: errorCode, errorDescription: errorDescription, validatedURL: validatedURL, isMainFrame: true });
    });
    wc.on('did-fail-provisional-load', function (_event, errorCode, errorDescription, validatedURL, isMainFrame) {
      var cur = currentNavAttempt(win);
      if (!cur) return;
      if (isMainFrame === false) {
        recordNavDiagnostic(cur, { kind: 'did-fail-provisional-load', subFrame: true, errorCode: errorCode, errorDescription: errorDescription, validatedURL: validatedURL });
        return;
      }
      settleNavAttempt(cur, { kind: 'did-fail-provisional-load', errorCode: errorCode, errorDescription: errorDescription, validatedURL: validatedURL, isMainFrame: true });
    });
    return true;
  } catch (_e) {
    return false;
  }
}

let pubWin = null;

// 生命周期安全：判断 BrowserWindow + webContents 是否仍可访问
// 关键：每次 await 之后都可能销毁，必须重新检查
function isPubWinAlive(win) {
  return !!(win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed());
}

// 把 Electron C++ 层抛出的 "Object has been destroyed" 识别出来
// 这些错误不应该走"系统浏览器兜底"分支（用户是主动关闭窗口，不是网络/加载失败）
function isDestroyedError(e) {
  if (!e) return false;
  var msg = String((e && e.message) || e);
  return /has been destroyed/i.test(msg);
}

// v1.5：把发布窗口强制拉到最前 —— 无论最小化 / 被 mainWindow 遮挡 / 正在加载
//   - 先 restore（如果最小化），再 show（如果隐藏），再 moveTop，再 focus
//   - 跨平台：Linux 没有 moveTop；macOS 的 show() 已经包含 un-minimize
//   - 安全：每个调用都 try/catch，单步失败不影响后续步骤
//   - 不创建窗口：调用方必须自己先 ensurePubWin
function _focusPubWin(win) {
  try {
    if (!win || win.isDestroyed()) return false;
    if (typeof win.isMinimized === 'function' && win.isMinimized()) {
      try { win.restore(); } catch (_e) {}
    }
    if (typeof win.isVisible === 'function' && !win.isVisible()) {
      try { win.show(); } catch (_e) {}
    }
    // 重复 show/focus 是安全的（Electron 会去重）
    try { win.show(); } catch (_e) {}
    try { if (typeof win.moveTop === 'function') win.moveTop(); } catch (_e) {}
    try { win.focus(); } catch (_e) {}
    return true;
  } catch (_e) { return false; }
}

function ensurePubWin() {
  if (pubWin && !pubWin.isDestroyed()) return pubWin;
  pubWin = new BrowserWindow({
    width: 1220,
    height: 880,
    show: true,
    title: 'Rokit · 自动发布浏览器',
    backgroundColor: '#F4F7F6',
    webPreferences: {
      // 独立持久化分区：登录态落盘到 %APPDATA%\Rokit\Partitions\pub
      session: session.fromPartition('persist:pub'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  const contents = pubWin.webContents;
  // R6 M-4：把本窗口实例的导航事件绑定到**创建时**的那个窗口，
  //          避免旧窗口的迟到事件被算到新窗口（pubWin）头上。
  const pubWinOwner = pubWin;
  const browserUserAgent = contents.getUserAgent()
    .replace(/\s[^\s/]+\/[\d.]+(?=\s+Chrome\/)/i, '')
    .replace(/\sElectron\/[\d.]+/i, '');
  contents.setUserAgent(browserUserAgent);
  contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // R6 M-4：先做导航终态仲裁（带 attempt 归属），再执行既有诊断逻辑
    try {
      var navCurFail = currentNavAttempt(pubWinOwner);
      if (navCurFail) {
        if (isMainFrame === false) {
          recordNavDiagnostic(navCurFail, { kind: 'did-fail-load', subFrame: true, errorCode: errorCode, errorDescription: errorDescription, validatedURL: validatedURL });
        } else {
          settleNavAttempt(navCurFail, { kind: 'did-fail-load', errorCode: errorCode, errorDescription: errorDescription, validatedURL: validatedURL, isMainFrame: true });
        }
      }
    } catch (_e) {}
    if (isMainFrame) logger.error('publisher page failed to load', { errorCode, errorDescription, url: validatedURL });
    // v1.1：小红书发布页加载失败专项输出（无论谁触发 loadURL，只过 win 页）
    try {
        if (isMainFrame && _isXhsPublishUrl(validatedURL || '')) {
          var fu = '';
          var ft = '';
          try { fu = contents.getURL() || ''; } catch (_e) {}
          try { ft = contents.getTitle() || ''; } catch (_e) {}
          _outputXhsPublishLoadFailed(validatedURL, fu, ft, errorCode, errorDescription);
          _clearXhsPublishLoadExpected();
        }
      } catch (_e) {}
  });
  contents.on('did-finish-load', () => {
    // R6 M-4：先做导航终态仲裁（带 attempt 归属），再执行既有诊断与 XHS 自动跳转逻辑
    try {
      var navCurOk = currentNavAttempt(pubWinOwner);
      if (navCurOk) settleNavAttempt(navCurOk, { kind: 'did-finish-load' });
    } catch (_e) {}
    logger.info('publisher page loaded', { url: contents.getURL(), title: contents.getTitle() });
    // v1.2：小红书发布页加载成功 → 由这里（主进程）统一输出 XHS PUBLISH WINDOW 块
    //   - 此时 wc.getURL() / wc.getTitle() 已经稳定，不再是 loadURL().then() 解析太早的旧 URL
    //   - setWindowOpenHandler 路径也会自然走这里（loadURL 后触发 did-finish-load）
    //   - 用 _xhsPublishLoadExpected 标记 + 1500ms 去重，避免 SPA / 多次 did-finish-load 重复刷屏
    try {
      var finishedUrl = '';
      try { finishedUrl = contents.getURL() || ''; } catch (_e) {}
      // v1.6：小红书首页加载完成 → 自动跳转发布页（不再等用户点「发布」）
      //   - 仅当 URL 是 www.xiaohongshu.com 且不在登录页时触发
      //   - 同窗口同会话只触发一次（SPA 多次 did-finish-load 由 _xhsHomeAutoNavDone 去重）
      //   - 在 creator 子域上的 did-finish-load 由下面 if (_isXhsPublishUrl(...)) 分支处理
      if (/^https?:\/\/www\.xiaohongshu\.com/i.test(finishedUrl)
          && !/\/(login|signin|signup|register)\b/i.test(finishedUrl)) {
        if (_xhsScheduleAutoNavFromHome(pubWin, finishedUrl)) {
          try { logger.info('[XHS] 小红书首页已加载'); } catch (_e) {}
          // 立刻把窗口拉到最前，确保用户看到的是首页（不等到 2.5s 后再 focus）
          try { _focusPubWin(pubWin); } catch (_e) {}
        }
      }
      if (_isXhsPublishUrl(finishedUrl)) {
        // v1.4：默认仅输出一行 [XHS] 发布页加载完成：<title>
        try { logger.info('[XHS] 发布页加载完成：' + (contents.getTitle() || '')); } catch (_e) {}
        // v1.5：小红书 SPA 加载过程中经常自己抢焦点（iframe / 浮层 / 模态弹窗脚本），
        //   在 did-finish-load 之后再拉一次焦点，确保发布页真的在用户眼前
        try { _focusPubWin(pubWin); } catch (_e) {}
        // 等 SPA / 异步组件挂载完再统计计数 / 输出 "已显示"（页面端实际渲染通常 < 1s）
        setTimeout(function () { _emitXhsPublishWindowBlock(pubWin, finishedUrl); }, 350);
      }
    } catch (_e) {}
  });
  // 小红书「观察者模式」专属监听（仅在 URL 命中时打印 / 转发）
  try { installXhsObserverHooks(pubWin); } catch (e) { logger.warn('installXhsObserverHooks failed', { error: String((e && e.message) || e) }); }
  pubWin.on('closed', function () {
    // R6 M-4：身份校验式置空（对齐 main.js:5632/5644 的既有写法）
    //   旧窗口的迟到 closed 不得抹掉新窗口的全局引用。
    if (pubWin === pubWinOwner) pubWin = null;
    // R6 M-4：owner 退役 → 该窗口当前的 attempt 收敛到 'retired'
    try {
      var navCurClosed = currentNavAttempt(pubWinOwner);
      if (navCurClosed) settleNavAttempt(navCurClosed, { kind: 'owner-retired', ownerRetired: true });
    } catch (_e) {}
    // v1.6：清理首页→发布页自动跳转状态，确保下次重建窗口能重新触发
    _xhsResetHomeAutoNav();
  });
  return pubWin;
}

// =====================================================================
// installXhsObserverHooks
// -----------------------------------------------------------------
// 在 pubWin 创建时挂载小红书专属观察者模式监听器。
// 这些监听器：
//   - 永不阻止用户操作（绝不调 event.preventDefault）
//   - 永不点击任何按钮
//   - 仅当 URL 命中「xiaohongshu」时打印 / 转发日志
//   - 所有「详细观察日志」默认静音（受 XHS_DEBUG=1 控制）
//
// v1.4 行为：
//   1) webContents 导航类事件 → XHS NAVIGATION 日志（仅 DEBUG）
//   2) page-title-updated   → XHS NAVIGATION 日志（仅 DEBUG）
//   3) did-finish-load      → 仅 DEBUG 输出 NAVIGATION；任何时候都重新注入页面端观察器
//   4) new-window / setWindowOpenHandler → 仅 DEBUG 输出 XHS NEW WINDOW；
//      setWindowOpenHandler 命中 creator publish URL 时，输出 [XHS] 检测到发布请求 / 发布页：<url>
//   5) console-message      → [XHS-PAGE] 前缀的页面日志仅在 DEBUG 时转发到主 logger
//   6) session.web-contents-created → 仅 DEBUG 输出 XHS NEW WEB CONTENTS
//
// v1.5 增量（仅"窗口显示"相关，不影响观察者）：
//   - setWindowOpenHandler 命中 publish URL 时：pubWin 为空自动 ensurePubWin() 创建
//     （不再 WINDOW_UNAVAILABLE deny）；同步 + setImmediate + loadURL().then + did-finish-load
//     四处调用 _focusPubWin()（restore/show/moveTop/focus），确保用户真的看到窗口
//   - 日志序列（命中 publish URL）：
//       [XHS] 检测到发布请求
//       [XHS] 发布页：<url>
//       [XHS] 正在打开发布页
//       [XHS] 发布页加载完成：<title>
//       [XHS] 发布页已显示
//
// 默认输出（业务关键日志）：
//   [XHS] 检测到发布请求
//   [XHS] 发布页：<url>
//   [XHS] 正在打开发布页                （setImmediate，进入 loadURL 之前）
//   [XHS] 发布页加载完成：<title>      （did-finish-load，命中 publish URL）
//   [XHS] 发布页已显示                （SPA settle 后，仅一行；v1.5 由「已就绪」改名）
// 失败时另输出：
//   [XHS] 发布页加载失败 {...}
// =====================================================================
function _xhsUrlMatch(url) {
  if (!url || typeof url !== 'string') return false;
  return /xiaohongshu\.com|xhslink\.com/i.test(url);
}
// v1.4：详细观察日志门控 —— 默认关闭，仅 XHS_DEBUG=1 时开启
//   - 详细导航事件、元素统计、REINJECT、OBSERVER_MODE 等都走 DEBUG
//   - 默认仅输出 5 条关键业务日志：[XHS] 检测到发布请求 / 发布页：<url> / 正在打开发布页 / 发布页加载完成：<title> / 发布页已显示
//   - 真实失败（loadURL 失败 / pubWin 不可用）保留为 warn 行
function _xhsDebug() {
  try {
    var v = process.env.XHS_DEBUG;
    return v === '1' || v === 'true' || v === 'TRUE' || v === 'yes';
  } catch (_e) { return false; }
}
// v1.1：识别「小红书创作平台发布页」(creator.xiaohongshu.com/publish/publish)
function _isXhsPublishUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return /^https?:\/\/creator\.xiaohongshu\.com\/publish\/publish(?:\?|$|#|\/)/i.test(url)
      || /^https?:\/\/creator\.xiaohongshu\.com\/publish\/publish/i.test(url);
}
// v1.1：标记「我们刚主动 loadURL 触发的发布页导航」以便 did-finish-load 输出诊断块
let _xhsPublishLoadExpected = null; // { url, requestedAt } | null
function _markXhsPublishLoadExpected(url) {
  _xhsPublishLoadExpected = { url: String(url || ''), requestedAt: Date.now() };
}
function _consumeXhsPublishLoadExpected(url) {
  if (!_xhsPublishLoadExpected) return false;
  if (url && _xhsPublishLoadExpected.url && _xhsPublishLoadExpected.url === url) {
    _xhsPublishLoadExpected = null;
    return true;
  }
  return false;
}
function _clearXhsPublishLoadExpected() { _xhsPublishLoadExpected = null; }
// v1.1：XHS PUBLISH WINDOW 块去重（同一进程内 1500ms 只输出一次，避免 SPA / 多次 did-finish-load 重复刷屏）
let _xhsLastPublishBlockAt = 0;
function _tryConsumePublishBlockDedup() {
  var now = Date.now();
  if (now - _xhsLastPublishBlockAt < 1500) return false;
  _xhsLastPublishBlockAt = now;
  return true;
}

// v1.6：小红书首页加载完成后，主动跳转到发布页（不再等用户点「发布」）
//   - 触发条件：did-finish-load 时 URL 是 www.xiaohongshu.com 且不在登录页
//   - 延迟：XHS_HOME_AUTO_NAV_DELAY_MS（默认 2500ms）—— 让 SPA 自己水合完
//   - 去重：同窗口同次会话只跳一次；窗口销毁后由 _xhsResetHomeAutoNav 重置
//   - 不依赖 setWindowOpenHandler（该路径保留为用户手动点「发布」的 fallback）
//   - 不影响其他平台：仅匹配 www.xiaohongshu.com
//   - 不修改 session / 不清除 cookies / 不强制跳转到 creator 登录页
const XHS_PUBLISH_URL_AUTO = 'https://creator.xiaohongshu.com/publish/publish?source=official';
const XHS_HOME_AUTO_NAV_DELAY_MS = 800;
let _xhsHomeAutoNavTimer = null;
let _xhsHomeAutoNavDone = false;
let _xhsHomeAutoNavWinId = null;
function _xhsResetHomeAutoNav() {
  try {
    if (_xhsHomeAutoNavTimer) { clearTimeout(_xhsHomeAutoNavTimer); _xhsHomeAutoNavTimer = null; }
    _xhsHomeAutoNavDone = false;
    _xhsHomeAutoNavWinId = null;
  } catch (_e) {}
}
// 在首页 did-finish-load 后安排一次性的"2.5s 后自动跳转到发布页"定时器。
//   返回 true 表示本次成功安排了定时器（应当输出 [XHS] 小红书首页已加载）；
//   返回 false 表示该窗口已跳过一次 / 当前在登录页 / 窗口已销毁等，无需重复触发。
function _xhsScheduleAutoNavFromHome(win, currentUrl) {
  try {
    if (!win || win.isDestroyed()) return false;
    var wc = win.webContents;
    if (!wc || wc.isDestroyed()) return false;
    var url = String(currentUrl || '');
    if (!url) return false;
    // 已在 creator 子域 / 已在登录页 → 不自动跳转
    if (/creator\.xiaohongshu\.com/i.test(url)) return false;
    if (/\/(login|signin|signup|register)\b/i.test(url)) return false;
    // 同窗口已经跳过一次 → 不再重复（避免 SPA 内部多次 did-finish-load 反复触发）
    if (_xhsHomeAutoNavTimer) return false;
    if (_xhsHomeAutoNavDone && _xhsHomeAutoNavWinId === win.id) return false;
    _xhsHomeAutoNavWinId = win.id;
    _xhsHomeAutoNavTimer = setTimeout(function () {
      _xhsHomeAutoNavTimer = null;
      try {
        if (!win || win.isDestroyed()) return;
        var curUrl = '';
        try { curUrl = win.webContents.getURL() || ''; } catch (_e) {}
        // 二次校验：仍应在 www 首页且不在登录页
        if (!/^https?:\/\/www\.xiaohongshu\.com/i.test(curUrl)) return;
        if (/\/(login|signin|signup|register)\b/i.test(curUrl)) {
          // 用户在登录页 → 等用户登录后由下一次 did-finish-load 再次触发
          _xhsHomeAutoNavDone = false;
          return;
        }
        // 已被 setWindowOpenHandler 抢先跳到 creator 子域 → 不重复跳
        if (/creator\.xiaohongshu\.com/i.test(curUrl)) return;
        _xhsHomeAutoNavDone = true;
        try { logger.info('[XHS] 准备自动打开发布页'); } catch (_e) {}
        try { logger.info('[XHS] 正在打开发布页：' + XHS_PUBLISH_URL_AUTO); } catch (_e) {}
        try { _focusPubWin(win); } catch (_e) {}
        _markXhsPublishLoadExpected(XHS_PUBLISH_URL_AUTO);
        // R6 M-5：接入统一终态仲裁（既有诊断与聚焦逻辑全部保留）
        var xhsNavAttempt = startNavAttempt(win, XHS_PUBLISH_URL_AUTO);
        win.loadURL(XHS_PUBLISH_URL_AUTO).then(function () {
          try { settleNavAttempt(xhsNavAttempt, { kind: 'promise-resolve' }); } catch (_e) {}
          _consumeXhsPublishLoadExpected(XHS_PUBLISH_URL_AUTO);
          if (isPubWinAlive(win)) _focusPubWin(win);
        }).catch(function (loadErr) {
          try { settleNavAttempt(xhsNavAttempt, { kind: 'promise-reject', error: String((loadErr && loadErr.message) || loadErr || '') }); } catch (_e) {}
          var msg = String((loadErr && loadErr.message) || loadErr || '');
          try { logger.warn('[XHS] 发布页加载失败', { url: XHS_PUBLISH_URL_AUTO, code: 'LOAD_URL_REJECTED', error: msg }); } catch (_e) {}
          _clearXhsPublishLoadExpected();
        });
      } catch (innerErr) {
        try { logger.warn('[XHS] auto navigate error', { error: String((innerErr && innerErr.message) || innerErr) }); } catch (_e) {}
      }
    }, XHS_HOME_AUTO_NAV_DELAY_MS);
    return true;
  } catch {
    return false;
  }
}

// v1.7：小红书 payload 富化（仅 xiaohongshu 平台）
//   - 把 videoAssetId → 在 main 里查 filePath → fs.readFileSync 转 base64 dataUrl
//   - 注意：视频可能较大（数百MB），此路径目前只支持小文件；超过 ~80MB 时跳过，由用户在发布页手动选
//   - 不修改其他平台；title/body 由 renderer 自己 setTitle/setBody 写入 payload
function _enrichXhsPayloadForFill(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  try {
    var assetId = payload.videoAssetId;
    if (!assetId || !videoSource || typeof videoSource.getInternalAsset !== 'function') return payload;
    var internal = videoSource.getInternalAsset(assetId);
    if (!internal || !internal.filePath) {
      logger.warn('[XHS] 视频文件不存在（未找到 assetId 对应的 filePath）', { videoAssetId: assetId });
      return payload;
    }
    if (!fs.existsSync(internal.filePath)) {
      logger.warn('[XHS] 视频文件不存在', { filePath: internal.filePath });
      return payload;
    }
    var stat = fs.statSync(internal.filePath);
    // v1.29：移除既有的 80MB 跳过上限。
    //   原因：作品关联的**最终成品视频**通常比原始视频更大，80MB 上限会让
    //   「再次发布」时的成品视频被静默跳过（videoUploadSkipped=true）→ 平台不带视频。
    //   不新增任何其它大小限制或预先拦截；读取 / base64 / 上传链路完全保持原样。
    var buf = fs.readFileSync(internal.filePath);
    var mime = payload.videoMime || (internal.mimeType) || 'video/mp4';
    var base64 = Buffer.from(buf).toString('base64');
    payload.videoDataUrl = 'data:' + mime + ';base64,' + base64;
    payload.videoUploadSkipped = false;
    logger.info('[XHS] 视频文件读取完成', { size: stat.size, mime: mime });
  } catch (e) {
    logger.warn('[XHS] 视频文件读取失败', { error: String((e && e.message) || e) });
  }
  return payload;
}

// =====================================================================
// v2.1-DIAG：小红书发布页【只读诊断探针】
// -----------------------------------------------------------------
// 不上传、不修改 DOM、不点击按钮、不调用 setFileInputFiles
// 只读检查：
//   1) Electron / Chrome / 当前 URL
//   2) 当前 videoAssetId → filePath 是否存在
//   3) 所有 input[type="file"] 的完整结构（accept/multiple/name/id/class/hidden/disabled/outerHTML/parentOuterHTML）
//   4) 所有 iframe（）
//   5) Shadow DOM 中是否存在
//   6) 上传相关按钮（不点，只是验证 XHS 页面是否真的提供了上传点）
//   7) CDP 可用性 + DOM.getDocument / DOM.querySelector / DOM.describeNode 是否返回正确 nodeId
//   8) 关键上传关键词在页面文本里的位置（上传 / 选择 / 拖拽）
// -----------------------------------------------------------------
// 输出统一以 [XHS DIAG] 前缀，与 v2.1 上传日志严格区分
// 触发点：pubExec 在调用 _xhsUploadVideoViaCdp 之前先调用本探针
// =====================================================================
async function _runXhsDiagnosticProbe(win, payload) {
  var startedAt = Date.now();
  function _log(level, msg, extra) {
    try { (level === 'error' ? logger.error : level === 'warn' ? logger.warn : logger.info)('[XHS DIAG] ' + msg, extra || {}); } catch (_e) {}
  }
  _log('info', '========== DIAGNOSTIC START ==========');
  _log('info', 'Electron 版本', {
    electron: process.versions.electron || '?',
    chrome:   process.versions.chrome   || '?',
    node:     process.versions.node     || '?'
  });

  if (!win || win.isDestroyed()) { _log('error', '窗口不可用'); return; }
  var wc = win.webContents;
  if (!wc || wc.isDestroyed()) { _log('error', 'webContents 不可用'); return; }

  var url = '';
  try { url = wc.getURL(); } catch (_e) {}
  _log('info', '当前页面 URL', { url: url });

  // ---- (1) videoAssetId → filePath 路径 ----
  payload = payload || {};
  var assetId = payload.videoAssetId || '';
  _log('info', 'payload.videoAssetId', { assetId: assetId || '(空)' });

  var filePath = '';
  var fileExists = false;
  var fileSize = 0;
  var fileExt = '';
  if (assetId && videoSource && typeof videoSource.getInternalAsset === 'function') {
    var internal = videoSource.getInternalAsset(assetId);
    if (internal && internal.filePath) {
      filePath = internal.filePath;
      fileExt = (filePath.match(/\.([a-z0-9]+)$/i) || ['',''])[1] || '';
      try {
        var stat = fs.statSync(filePath);
        fileExists = true;
        fileSize = stat.size;
      } catch (_e) {}
    }
  }
  _log('info', '视频路径解析结果', {
    filePath: filePath || '(空)',
    exists: fileExists ? '是' : '否',
    size: fileExists ? fileSize : 0,
    sizeMB: fileExists ? +(fileSize / (1024 * 1024)).toFixed(2) : 0,
    extension: fileExt
  });

  // ---- (2) 所有 input[type="file"] 结构 ----
  var fileInputs;
  try {
    fileInputs = await wc.executeJavaScript(
      '(function(){\n' +
      '  var list=document.querySelectorAll(\'input[type="file"]\');\n' +
      '  var out=[];\n' +
      '  for(var i=0;i<list.length;i++){\n' +
      '    var inp=list[i];\n' +
      '    var p=inp.parentElement;\n' +
      '    var pp=p?p.parentElement:null;\n' +
      '    var ppp=pp?pp.parentElement:null;\n' +
      '    var rect=inp.getBoundingClientRect();\n' +
      '    out.push({\n' +
      '      index:i,\n' +
      '      accept:inp.accept||"",\n' +
      '      multiple:inp.multiple,\n' +
      '      required:inp.required,\n' +
      '      name:inp.name||"",\n' +
      '      id:inp.id||"",\n' +
      '      className:inp.className||"",\n' +
      '      hidden:inp.hidden,\n' +
      '      disabled:inp.disabled,\n' +
      '      visible:rect.width>0&&rect.height>0,\n' +
      '      style:inp.style.display||"",\n' +
      '      rectW:rect.width,rectH:rect.height,\n' +
      '      outerHTML:inp.outerHTML.substring(0,400),\n' +
      '      parentTag:p?p.tagName:"",\n' +
      '      parentClass:p?p.className||"":"",\n' +
      '      parentOuterHTML:p?p.outerHTML.substring(0,400):"",\n' +
      '      gpTag:pp?pp.tagName:"",\n' +
      '      gpClass:pp?pp.className||"":"",\n' +
      '      ggpTag:ppp?ppp.tagName:"",\n' +
      '      ggpClass:ppp?ppp.className||"":"",\n' +
      '      dataAttrs: (function(){var a={};for(var j=0;j<inp.attributes.length;j++){var n=inp.attributes[j];if(n.name.indexOf("data-")===0)a[n.name]=n.value;}return a;})(),\n' +
      '      ariaAttrs: (function(){var a={};for(var j=0;j<inp.attributes.length;j++){var n=inp.attributes[j];if(n.name.indexOf("aria-")===0||n.name==="role")a[n.name]=n.value;}return a;})()\n' +
      '    });\n' +
      '  }\n' +
      '  return {count:list.length,items:out};\n' +
      '})()',
      true
    );
  } catch (e) { fileInputs = null; _log('error', 'executeJavaScript(file inputs) 失败', { error: String(e.message || e) }); }
  if (fileInputs) {
    _log('info', '所有 input[type=file] 结构', { count: fileInputs.count, items: fileInputs.items });
    if (fileInputs.count === 0) {
      _log('warn', '页面里完全没有 input[type=file]。可能是：');
      _log('warn', '  - SPA 还没 hydrate 完成；');
      _log('warn', '  - 上传组件藏在 iframe 内（见下方 iframe 检测）；');
      _log('warn', '  - 上传组件用 Shadow DOM（见下方 Shadow 检测）；');
      _log('warn', '  - 上传组件是 div + click 触发隐藏的 picker，根本不用 <input>。');
    }
  }

  // ---- (3) iframe ----
  var iframes;
  try {
    iframes = await wc.executeJavaScript(
      '(function(){\n' +
      '  var list=document.querySelectorAll(\'iframe\');\n' +
      '  var out=[];\n' +
      '  for(var i=0;i<list.length;i++){\n' +
      '    var f=list[i];\n' +
      '    var src=f.src||"";\n' +
      '    try{\n' +
      '      var sameOrigin=false;\n' +
      '      try{sameOrigin=f.contentDocument!==null;}catch(_e){sameOrigin=false;}\n' +
      '      var innerFiles=null;\n' +
      '      if(sameOrigin){\n' +
      '        try{\n' +
      '          var innerInputs=f.contentDocument.querySelectorAll(\'input[type="file"]\');\n' +
      '          innerFiles=innerInputs.length;\n' +
      '        }catch(_e){}\n' +
      '      }\n' +
      '      out.push({index:i,src:src.substring(0,300),id:f.id,name:f.name,className:f.className,sameOrigin:sameOrigin,innerFileInputsCount:innerFiles});\n' +
      '    }catch(_e){\n' +
      '      out.push({index:i,src:src.substring(0,300),id:f.id,name:f.name,className:f.className,sameOrigin:false,error:String(_e.message||_e)});\n' +
      '    }\n' +
      '  }\n' +
      '  return {count:list.length,items:out};\n' +
      '})()',
      true
    );
  } catch (e) { iframes = null; _log('error', 'executeJavaScript(iframes) 失败', { error: String(e.message || e) }); }
  if (iframes) {
    _log('info', 'iframe 列表', { count: iframes.count, items: iframes.items });
    var xhsFrame = (iframes.items || []).filter(function (it) { return (it.src || '').indexOf('xiaohongshu.com') >= 0; });
    if (xhsFrame.length) {
      _log('info', '小红书域 iframe 中 file input 数量', { items: xhsFrame });
    }
  }

  // ---- (4) Shadow DOM ----
  var shadowList;
  try {
    shadowList = await wc.executeJavaScript(
      '(function(){\n' +
      '  function walk(root,depth,out){\n' +
      '    if(depth>8)return out;\n' +
      '    var all=root.querySelectorAll(\'*\');\n' +
      '    for(var i=0;i<all.length;i++){\n' +
      '      var n=all[i];\n' +
      '      if(n.shadowRoot){\n' +
      '        var innerFiles=n.shadowRoot.querySelectorAll(\'input[type="file"]\').length;\n' +
      '        out.push({tag:n.tagName,id:n.id||"",className:n.className||"",innerFileInputsCount:innerFiles,childCount:n.shadowRoot.children.length});\n' +
      '        walk(n.shadowRoot,depth+1,out);\n' +
      '      }\n' +
      '    }\n' +
    '    return out;\n' +
      '  }\n' +
      '  return walk(document,0,[]);\n' +
      '})()',
      true
    );
  } catch (e) { shadowList = null; _log('error', 'executeJavaScript(shadow DOM) 失败', { error: String(e.message || e) }); }
  if (shadowList) {
    _log('info', 'Shadow DOM 中存在自定义元素的节点', { count: shadowList.length, items: shadowList });
    var shadowWithInputs = (shadowList || []).filter(function (it) { return it.innerFileInputsCount > 0; });
    if (shadowWithInputs.length) {
      _log('error', '【关键】 file input 在 Shadow DOM 内 —— 主查询 \"document.querySelector(\'input[type=file]\')\" 看不到这些', { items: shadowWithInputs });
    }
  }

  // ---- (5) 上传相关按钮（不点击） ----
  var buttons;
  try {
    buttons = await wc.executeJavaScript(
      '(function(){\n' +
      '  var kw=["上传","视频","添加","选择","发布","拖拽","导入","点击上传","选择文件","upload video","add video","choose","drop","import","select"];\n' +
      '  var btns=document.querySelectorAll(\'button,[role="button"],label,a,.upload,[class*="upload" i],[class*="upload-area" i],[class*="upload-zone" i],[class*="picker" i]\');\n' +
      '  var out=[];\n' +
      '  for(var i=0;i<btns.length;i++){\n' +
      '    var b=btns[i];\n' +
      '    var txt=(b.innerText||b.textContent||"").trim();\n' +
      '    var html=(b.outerHTML||"").substring(0,200);\n' +
      '    var matched=null;\n' +
      '    for(var k=0;k<kw.length;k++){\n' +
      '      if(txt.indexOf(kw[k])>=0||html.toLowerCase().indexOf(kw[k].toLowerCase())>=0){matched=kw[k];break;}\n' +
      '    }\n' +
      '    if(matched){\n' +
      '      out.push({tag:b.tagName,className:(b.className||"").substring(0,200),text:txt.substring(0,100),matchedKeyword:matched,htmlSnippet:html});\n' +
      '    }\n' +
      '  }\n' +
      '  return out;\n' +
      '})()',
      true
    );
  } catch (e) { buttons = null; _log('error', 'executeJavaScript(buttons) 失败', { error: String(e.message || e) }); }
  if (buttons) {
    _log('info', '上传相关按钮（不点击）', { count: buttons.length, items: buttons });
  }

  // ---- (6) 页面文本关键上传词 ----
  var pageText;
  try {
    pageText = await wc.executeJavaScript(
      '(function(){\n' +
      '  var t=(document.body&&document.body.innerText)||"";\n' +
      '  var kw=["上传视频","选择视频","点击上传","拖拽视频","添加视频","上传","选择文件","拖拽到此处","upload video","choose video"];\n' +
      '  var found=[];\n' +
      '  for(var i=0;i<kw.length;i++){\n' +
      '    var idx=t.indexOf(kw[i]);\n' +
      '    if(idx>=0)found.push({keyword:kw[i],pos:idx,snippet:t.substring(Math.max(0,idx-15),idx+kw[i].length+15)});\n' +
      '  }\n' +
      '  return {bodyTextLength:t.length,found:found,sample:t.substring(0,500)};\n' +
      '})()',
      true
    );
  } catch { pageText = null; }
  if (pageText) {
    _log('info', '页面文本关键上传词', pageText);
  }

  // ---- (7) CDP 可用性 + DOM.getDocument / DOM.querySelector / DOM.describeNode ----
  _log('info', '开始 CDP 可用性自检（不调用 setFileInputFiles）');
  var dbg = wc.debugger;
  var attachedHere = false;
  try {
    if (!dbg.isAttached()) { dbg.attach('1.3'); attachedHere = true; _log('info', 'CDP attach 成功', { version: '1.3' }); }
    else { _log('info', 'CDP 已被占用，复用'); }

    var rootResp = await dbg.send('DOM.getDocument', { depth: -1, pierce: true });
    var rootId = rootResp && rootResp.root && rootResp.root.nodeId;
    _log('info', 'CDP DOM.getDocument 结果', { rootId: rootId, rootHasChildren: rootResp && rootResp.root && rootResp.root.children ? rootResp.root.children.length : null });

    if (rootId) {
      var probeRoot = await dbg.send('DOM.querySelector', { nodeId: rootId, selector: 'input[type="file"]' });
      _log('info', 'CDP DOM.querySelector(input[type="file"]) 结果', { nodeId: probeRoot.nodeId, found: probeRoot.nodeId > 0 });
      if (probeRoot.nodeId > 0) {
        var descResp = await dbg.send('DOM.describeNode', { nodeId: probeRoot.nodeId, depth: 1 });
        var attrs = (descResp.node && descResp.node.attributes) || [];
        var accept = ''; var multiple = ''; var name = ''; var id = ''; var cls = '';
        for (var i = 0; i < attrs.length; i++) {
          var a = attrs[i];
          if (a.name === 'accept') accept = a.value;
          if (a.name === 'multiple') multiple = a.value;
          if (a.name === 'name') name = a.value;
          if (a.name === 'id') id = a.value;
          if (a.name === 'class') cls = a.value;
        }
        _log('info', 'CDP DOM.describeNode(input) 属性', { accept: accept, multiple: multiple, name: name, id: id, className: cls });
      }
      // 二次查询：上传区域容器（XHS 通常包在 .upload 之类）
      try {
        var probeUpload = await dbg.send('DOM.querySelector', { nodeId: rootId, selector: '.upload-area,.upload-zone,.upload-container,[class*="upload" i]' });
        _log('info', 'CDP DOM.querySelector(.upload-area) 结果', { nodeId: probeUpload.nodeId });
      } catch (e) {
        _log('warn', 'CDP DOM.querySelector(.upload-area) 失败', { error: String(e.message || e) });
      }
      // 二次查询：video
      var probeVideo = await dbg.send('DOM.querySelector', { nodeId: rootId, selector: 'video' });
      _log('info', 'CDP DOM.querySelector(video) 结果', { nodeId: probeVideo.nodeId });
    }
  } catch (cdpErr) {
    _log('error', 'CDP 可用性自检失败', { error: String((cdpErr && cdpErr.message) || cdpErr) });
  } finally {
    if (attachedHere && dbg && dbg.isAttached && dbg.isAttached()) {
      try { dbg.detach(); _log('info', 'CDP detach（自检用）'); } catch (_e) {}
    }
  }

  // ---- (8) 总结 ----
  _log('info', '========== DIAGNOSTIC END ==========', { elapsedMs: Date.now() - startedAt });
}

// =====================================================================
// v2.1：小红书发布页视频上传 —— CDP Page.setFileInputFiles 直传本地文件路径
// -----------------------------------------------------------------
// 替代 v1.1 的 base64 → fetch → File → DataTransfer 链路：
//   - 直接传 videoSource.getInternalAsset(assetId).filePath 给 <input type="file">
//   - 不读 base64、不读 fs.readFileSync，节省内存和 CPU
//   - 文件注入由 Chromium 内核完成，绕过 input.value = "..." 的安全限制
//   - 真实上传：XHS 会通过 input.files 读取 File 对象并上传
//
// 流程：
//   1) 拿到 videoAssetId → videoSource.getInternalAsset → filePath
//   2) fs.existsSync + 80MB 阈值（避免当帧式往返大文件）
//   3) webContents.debugger.attach('1.3')
//   4) DOM.getDocument → DOM.querySelector('input[type="file"]')，最多轮询 15s
//   5) Page.setFileInputFiles({ nodeId, files: [filePath] })
//   6) 手动 dispatch change 事件（CDP 不一定自动触发 React onChange）
//   7) 验证 input.files.length > 0（关键：必须真正有文件才算成功）
//   8) 轮询 DOM 等上传完成（最多 180s）：
//      progress 不可见 && (出现 <video> / 「上传成功」文本 / progressbar aria-valuenow=100)
//   9) detach
//
// 失败：立即返回 ok=false + error=...，不假装成功
// 成功：ok=true && domDone={...}，停留页面，由用户手动点发布
// =====================================================================

// v2.2-DIAG：点击事件诊断（只读，不上传、不点击、不修改 DOM）
//   目的：排查「手动点『上传文件』但 Electron 没有任何 [XHS] 日志」的原因。
//   主进程端：监听 BrowserWindow / webContents 关键事件
//     - did-start-navigation / did-navigate / did-navigate-in-page / did-frame-navigate
//       did-finish-load / page-title-updated
//       （这 6 个已被 installXhsObserverHooks 覆盖，本函数不再重复）
//     - 本函数**新增**3 个：render-process-gone / unresponsive / responsive
//     - **不监听** webContents.on('select-file', ...)：Electron 36 没有此 API。
//       <input type=file> 由 Chromium 内部直接打开系统文件选择框，Electron 不暴露
//       对应 webContents 事件。
//   页面端（通过 executeJavaScript 注入）：
//     - 立即 dump 当前 input[type=file]（接受属性 / multiple / 可见性 / outerHTML）
//     - MutationObserver(childList + subtree)：监听动态创建的 file input
//     - click capture listener（不 preventDefault）：定位用户点击的元素
//     - label / input 关系探测
//   日志全部以 [XHS-DIAG] 前缀输出，由 console-message 监听器转发到主 logger。
// =====================================================================
function _xhsAttachClickDiag(win) {
  if (!win || win.isDestroyed()) return;
  if (win.__xhsClickDiagInstalled) return;
  win.__xhsClickDiagInstalled = true;
  var wc = win.webContents;
  if (!wc || wc.isDestroyed()) return;
  // 输出窗口 / webContents / URL 三元组，后续日志能区分是哪个窗口触发的
  try {
    logger.info('[XHS-DIAG] BrowserWindow id=' + (win.id || '?') +
      ' webContents id=' + (wc.id || '?') +
      ' url=' + (wc.getURL() || ''));
  } catch (_e) {}

  // ---- 监听未覆盖的 3 个事件（render-process-gone / unresponsive / responsive）----
  try {
    wc.on('render-process-gone', function (_e, details) {
      try {
        var reason = (details && details.reason) || '?';
        logger.warn('[XHS-DIAG] render-process-gone reason=' + reason, { details: details || {} });
      } catch (_e) {}
    });
  } catch (_e) {}
  try {
    wc.on('unresponsive', function () {
      try { logger.warn('[XHS-DIAG] unresponsive'); } catch (_e) {}
    });
  } catch (_e) {}
  try {
    wc.on('responsive', function () {
      try { logger.info('[XHS-DIAG] responsive'); } catch (_e) {}
    });
  } catch (_e) {}
}

// 每次页面整体替换时（did-finish-load），重新注入页面端观察器
//   注意：注入脚本**只读不写**，不调用任何上传 API、不点击按钮
function _xhsReinjectsClickDiag(win) {
  if (!win || win.isDestroyed()) return;
  var wc = win.webContents;
  if (!wc || wc.isDestroyed()) return;
  try {
    var url = wc.getURL() || '';
    // 仅对 XHS 域注入（避免给无关页面带来噪音）
    if (url.indexOf('xiaohongshu.com') < 0 && url.indexOf('xhslink.com') < 0) return;
    var script = _getXhsClickDiagPageScript();
    if (!script) return;
    wc.executeJavaScript(script, true).then(function () {
      // 注入完成不打印（会被 console-message 监听器自动转发）
    }).catch(function (err) {
      try { logger.warn('[XHS-DIAG] 注入页面端脚本失败（不影响发布）', { error: String((err && err.message) || err) }); } catch (_e) {}
    });
  } catch (e) {
    try { logger.warn('[XHS-DIAG] 注入页面端脚本同步失败', { error: String(e) }); } catch (_e) {}
  }
}

// 注入到 renderer 的页面端脚本（**只读**）
//   - 立即 dump 当前 input[type=file]
//   - MutationObserver 监听动态创建
//   - click capture listener 记录与上传相关的点击
//   - 暴露 window.__xhsDiagDump() / window.__xhsDiagDumpLabels() 供手动调用
function _getXhsClickDiagPageScript() {
  // 通过数组 join 构造，避免转义噩梦
  var src = [
    "(function(){",
    "if (window.__xhsClickDiagInstalled) { try { console.info('[XHS-DIAG] page-script 已存在，跳过重复注入'); } catch(_e){} return; }",
    "window.__xhsClickDiagInstalled = true;",
    "function _trim(s){ try { return (s==null?'':String(s)).slice(0,160); } catch(_e){ return ''; } }",
    "function _dumpInputs(reason){",
    "  try {",
    "    var list = document.querySelectorAll('input[type=\"file\"]');",
    "    var rows = [];",
    "    for (var i = 0; i < list.length; i++) {",
    "      var inp = list[i];",
    "      var rect = inp.getBoundingClientRect();",
    "      var visible = false;",
    "      try { visible = !inp.hidden && rect.width > 0 && rect.height > 0 && inp.offsetParent !== null; } catch(_e){}",
    "      rows.push({",
    "        idx: i,",
    "        accept: _trim(inp.accept),",
    "        multiple: !!inp.multiple,",
    "        name: _trim(inp.name),",
    "        id: _trim(inp.id),",
    "        hidden: !!inp.hidden,",
    "        disabled: !!inp.disabled,",
    "        visible: visible,",
    "        rectW: Math.round(rect.width),",
    "        rectH: Math.round(rect.height),",
    "        dataAttrs: Object.keys(inp.dataset || {}).slice(0,12),",
    "        ariaLabel: _trim(inp.getAttribute && inp.getAttribute('aria-label')),",
    "        parentTag: inp.parentElement ? inp.parentElement.tagName : '',",
    "        parentClass: inp.parentElement ? _trim(String(inp.parentElement.className)) : '',",
    "        outerHTML: _trim(inp.outerHTML)",
    "      });",
    "    }",
    "    try { console.info('[XHS-DIAG] file-inputs '+reason+' count=' + list.length + ' rows=' + JSON.stringify({rows: rows}).slice(0, 8000)); } catch(_e){}",
    "  } catch(e) { try { console.info('[XHS-DIAG] _dumpInputs error', String(e)); } catch(_e){} }",
    "}",
    "function _findRelatedLabel(input){",
    "  try {",
    "    if (input.id) {",
    "      var l = document.querySelector('label[for=\"'+input.id+'\"]');",
    "      if (l) return { via: 'for', text: _trim(l.innerText), outer: _trim(l.outerHTML) };",
    "    }",
    "    var p = input.parentElement;",
    "    while (p) {",
    "      if (p.tagName === 'LABEL') return { via: 'ancestor', text: _trim(p.innerText), outer: _trim(p.outerHTML) };",
    "      p = p.parentElement;",
    "    }",
    "    return null;",
    "  } catch(e) { return null; }",
    "}",
    "// 初次 dump（页面刚加载完成时的状态）",
    "_dumpInputs('init');",
    "// MutationObserver：监听动态创建的 file input",
    "try {",
    "  var _mo = new MutationObserver(function(records){",
    "    for (var i=0;i<records.length;i++){",
    "      var r = records[i];",
    "      if (!r.addedNodes) continue;",
    "      Array.prototype.forEach.call(r.addedNodes, function(n){",
    "        if (!n || n.nodeType !== 1) return;",
    "        var tag = n.tagName;",
    "        if (tag === 'INPUT' && (n.type||'').toLowerCase() === 'file') {",
    "          try {",
    "            try { console.info('[XHS-DIAG] NEW-FILE-INPUT accept=' + _trim(n.accept) + ' multiple=' + !!n.multiple + ' visible=' + (!n.hidden && n.offsetParent !== null) + ' outer=' + JSON.stringify({outer: _trim(n.outerHTML)}).slice(0, 8000)); } catch(_e){}",
    "          } catch(_e){}",
    "        } else if (tag === 'DIV' || tag === 'SPAN' || tag === 'SECTION' || tag === 'LABEL' || tag === 'BUTTON' || tag === 'A') {",
    "          try {",
    "            var inner = (n.querySelectorAll && n.querySelectorAll('input[type=\"file\"]').length) || 0;",
    "            if (inner > 0) try { console.info('[XHS-DIAG] NEW-CONTAINER tag=' + tag + ' innerFileInputs=' + inner + ' outer=' + JSON.stringify({outer: _trim(n.outerHTML)}).slice(0, 8000)); } catch(_e){}",
    "          } catch(_e){}",
    "        }",
    "      });",
    "    }",
    "    _dumpInputs('after-mutation');",
    "  });",
    "  _mo.observe(document.documentElement || document.body, { childList: true, subtree: true });",
    "  console.info('[XHS-DIAG] MutationObserver 已挂载（childList+subtree）');",
    "} catch(e) { try { console.info('[XHS-DIAG] MutationObserver 失败', String(e)); } catch(_e){} }",
    "// click capture listener：不阻止默认行为，只记录",
    "try {",
    "  document.addEventListener('click', function(ev){",
    "    try {",
    "      var t = ev.target;",
    "      if (!t || t.nodeType !== 1) return;",
    "      var txt = ((t.innerText || t.textContent || '')+'').trim();",
    "      var tag = t.tagName;",
    "      var role = t.getAttribute && t.getAttribute('role');",
    "      var cls = (t.className && t.className.toString) ? t.className.toString() : '';",
    "      var aria = t.getAttribute && (t.getAttribute('aria-label') || t.getAttribute('aria-labelledby'));",
    "      var isUploadRelated = (txt.indexOf('上传') >= 0) || (txt.indexOf('视频') >= 0) || (txt.indexOf('选择') >= 0) || (txt.indexOf('添加') >= 0) || (txt.indexOf('拖拽') >= 0) || (txt.indexOf('文件') >= 0) || (txt.toLowerCase().indexOf('upload') >= 0) || (txt.toLowerCase().indexOf('video') >= 0) || (txt.toLowerCase().indexOf('select') >= 0) || (role === 'button' && cls.toLowerCase().indexOf('upload') >= 0);",
    "      var hasFileInputInTarget = false;",
    "      try { hasFileInputInTarget = !!(t.querySelector && t.querySelector('input[type=\"file\"]')); } catch(_e){}",
    "      var fileInputsAll = document.querySelectorAll('input[type=\"file\"]').length;",
    "      try { console.info('[XHS-DIAG] CLICK isUpload=' + isUploadRelated + ' fileInputsAll=' + fileInputsAll + ' hasFileInputInTarget=' + hasFileInputInTarget + ' detail=' + JSON.stringify({tag: tag, role: role || '', class: _trim(cls), aria: _trim(aria || ''), text: _trim(txt)}).slice(0, 1500)); } catch(_e){}",
    "      if (isUploadRelated) { _dumpInputs('after-click'); }",
    "    } catch(e) { try { console.info('[XHS-DIAG] click listener error', String(e)); } catch(_e){} }",
    "  }, true);",
    "  console.info('[XHS-DIAG] click capture listener 已挂载（capture phase）');",
    "} catch(e) { try { console.info('[XHS-DIAG] click listener 失败', String(e)); } catch(_e){} }",
    "// 暴露手动调用 API，方便在 DevTools console 里 dump",
    "window.__xhsDiagDump = function() { _dumpInputs('manual'); };",
    "window.__xhsDiagDumpLabels = function() {",
    "  try {",
    "    var labels = document.querySelectorAll('label');",
    "    var rows = [];",
    "    for (var i = 0; i < labels.length; i++) {",
    "      var l = labels[i];",
    "      rows.push({ idx: i, htmlFor: l.htmlFor || '', text: _trim(l.innerText), outer: _trim(l.outerHTML) });",
    "    }",
    "    try { console.info('[XHS-DIAG] labels count=' + labels.length + ' rows=' + JSON.stringify({rows: rows}).slice(0, 8000)); } catch(_e){}",
    "  } catch(e) { try { console.info('[XHS-DIAG] labels dump error', String(e)); } catch(_e){} }",
    "};",
    "})();"
  ];
  return src.join("\n");
}

function _xhsCdpExtractAttr(attrs, name) {
  if (!Array.isArray(attrs)) return '';
  for (var i = 0; i < attrs.length; i++) {
    var a = attrs[i];
    if (a && a.name === name) return String(a.value || '');
  }
  return '';
}

async function _xhsUploadVideoViaCdp(win, payload) {
  var startedAt = Date.now();
  // =====================================================================
  // [XHS-UPLOAD] v3.0 详细诊断：1-8（参数 / 窗口 / 当前页面）
  // 不破坏现有 [XHS] 业务日志节奏，只新增 [XHS-UPLOAD] 详细诊断
  // 目的：定位上传失败卡在哪一级（A-E）
  // =====================================================================
  try {
    var _u_wc0 = (win && win.webContents && !win.webContents.isDestroyed()) ? win.webContents : null;
    var _u_title0 = '';
    try { _u_title0 = _u_wc0 ? (_u_wc0.getTitle() || '') : ''; } catch(_e){}
    var _u_payload0 = payload || {};
    var _u_assetId0 = _u_payload0.videoAssetId || '';
    logger.info('[XHS-UPLOAD] 5. 当前 BrowserWindow 是否存在', {
      windowExists: !!(win && !win.isDestroyed()),
      windowId: (win && !win.isDestroyed()) ? (win.id || '?') : '?',
      webContentsExists: !!_u_wc0
    });
    logger.info('[XHS-UPLOAD] 6. 当前 webContents.id', {
      webContentsId: _u_wc0 ? (_u_wc0.id || '?') : '?',
      webContentsIsDestroyed: _u_wc0 ? !!_u_wc0.isDestroyed() : true
    });
    logger.info('[XHS-UPLOAD] 7. 当前页面 URL', {
      url: _u_wc0 ? (_u_wc0.getURL() || '') : '',
      electronVersion: process.versions.electron || '',
      chromeVersion: process.versions.chrome || ''
    });
    logger.info('[XHS-UPLOAD] 8. 当前页面 title', { title: _u_title0 });
    logger.info('[XHS-UPLOAD] 1. 当前准备上传的视频 videoAssetId（绝对路径稍后查表）', {
      videoAssetId: _u_assetId0 || '(空)',
      note: 'assetId 仅是 ID；真实绝对路径由 videoSource.getInternalAsset(assetId).filePath 解析'
    });
    logger.info('[XHS-UPLOAD] 2-4. 文件路径/大小/扩展名（稍后 fs.existsSync/fs.statSync 后回填）', { pending: true });
  } catch (e) {
    try { logger.warn('[XHS-UPLOAD] 1-8 诊断快照异常', { error: String((e && e.message) || e) }); } catch (_e) {}
  }
  var result = {
    status: 'manual',
    platformId: 'xiaohongshu',
    ok: false,
    found: false,
    pickedCount: 0,
    elapsedMs: 0,
    attempts: 0,
    error: '',
    fileInputs: [],
    fileName: '',
    fileSize: 0,
    filePath: '',
    domDone: null,
    videoUploadSkipped: false,
    skipped: false,
    method: 'cdp:Page.setFileInputFiles',
    electronVersion: process.versions.electron || '',
    chromeVersion: process.versions.chrome || '',
    nodeVersion: process.versions.node || '',
    currentUrl: ''
  };
  function _fail(why, extra) {
    try { logger.error('[XHS] 视频上传失败：' + why, extra || {}); } catch (_e) {}
    result.ok = false;
    result.error = why;
    result.elapsedMs = Date.now() - startedAt;
    return result;
  }

  // (0) 参数 / 窗口校验
  if (!win || win.isDestroyed()) return _fail('window-unavailable');
  var wc = win.webContents;
  if (!wc || wc.isDestroyed()) return _fail('webcontents-unavailable');
  payload = payload || {};
  result.currentUrl = (function () { try { return wc.getURL(); } catch (_e) { return ''; } })();

  // (2) videoAssetId → filePath
  var assetId = payload.videoAssetId;
  if (!assetId) {
    result.videoUploadSkipped = true;
    result.skipped = 'no-asset-id';
    result.elapsedMs = Date.now() - startedAt;
    try { logger.warn('[XHS] 没有视频资产，跳过自动上传（请手动选择）'); } catch (_e) {}
    return result;
  }
  if (!videoSource || typeof videoSource.getInternalAsset !== 'function') {
    return _fail('video-source-module-missing');
  }
  var internal = videoSource.getInternalAsset(assetId);
  if (!internal || !internal.filePath) {
    result.videoUploadSkipped = true;
    result.skipped = 'no-internal-asset';
    result.elapsedMs = Date.now() - startedAt;
    try { logger.warn('[XHS] 视频文件不存在（未找到 assetId 对应的 filePath）', { videoAssetId: assetId }); } catch (_e) {}
    return result;
  }
  var filePath = internal.filePath;
  result.filePath = filePath;

  // (3) 文件存在性 / 大小检查
  if (!fs.existsSync(filePath)) {
    result.videoUploadSkipped = true;
    result.skipped = 'file-not-found';
    result.elapsedMs = Date.now() - startedAt;
    try { logger.error('[XHS] 视频文件不存在', { filePath: filePath }); } catch (_e) {}
    return result;
  }
  var stat;
  try { stat = fs.statSync(filePath); }
  catch (e) { return _fail('stat-failed:' + String((e && e.message) || e)); }
  result.fileName = path.basename(filePath);
  result.fileSize = stat.size;
  var mime = internal.mimeType || payload.videoMime || 'video/mp4';
  try { logger.info('[XHS] 当前视频路径', { filePath: filePath, size: stat.size, mime: mime, duration: internal.duration || null, width: internal.width || null, height: internal.height || null }); } catch (_e) {}
  // [XHS-UPLOAD] 1-4：权威值（已确认文件存在）
  try {
    var _u_ext2 = (filePath.match(/\.([a-z0-9]+)$/i) || ['',''])[1] || '';
    logger.info('[XHS-UPLOAD] 1. 当前准备上传的视频绝对路径', { filePath: filePath });
    logger.info('[XHS-UPLOAD] 2. 文件是否存在', { exists: true, filePath: filePath });
    logger.info('[XHS-UPLOAD] 3. 文件大小', { bytes: stat.size, MB: +(stat.size / (1024*1024)).toFixed(2) });
    logger.info('[XHS-UPLOAD] 4. 文件扩展名', { ext: _u_ext2, mime: mime, fileName: path.basename(filePath) });
  } catch (e) {
    try { logger.warn('[XHS-UPLOAD] 1-4 诊断异常', { error: String((e && e.message) || e) }); } catch (_e) {}
  }
  try { logger.info('[XHS] 视频文件大小', { bytes: stat.size, MB: +(stat.size / (1024 * 1024)).toFixed(2) }); } catch (_e) {}

  var MAX_BYTES = 80 * 1024 * 1024;
  if (stat.size > MAX_BYTES) {
    result.videoUploadSkipped = true;
    result.skipped = 'file-too-large';
    result.elapsedMs = Date.now() - startedAt;
    try { logger.warn('[XHS] 视频文件过大，跳过自动上传', { size: stat.size, max: MAX_BYTES, filePath: filePath }); } catch (_e) {}
    return result;
  }

  // (4) attach debugger
  var dbg = wc.debugger;
  var attached = false;
  try {
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
      attached = true;
      try { logger.info('[XHS] webContents.debugger 已连接', { version: '1.3' }); } catch (_e) {}
    } else {
      try { logger.info('[XHS] webContents.debugger 已处于 attached 状态，复用现有会话'); } catch (_e) {}
    }
  } catch (e) {
    return _fail('cdp-attach-failed:' + String((e && e.message) || e));
  }

  try {
    // (5) 探测 file input（轮询，最多 15s）
    var nodeId = null;
    var inputInfo = null;
    var attempts = 0;
    var deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      attempts++;
      try {
        var rootResp = await dbg.send('DOM.getDocument', { depth: -1, pierce: true });
        var rootId = rootResp && rootResp.root && rootResp.root.nodeId;
        if (rootId) {
          var q = await dbg.send('DOM.querySelector', {
            nodeId: rootId,
            selector: 'input[type="file"]'
          });
          if (q && q.nodeId) {
            nodeId = q.nodeId;
            // 探测属性
            try {
              var desc = await dbg.send('DOM.describeNode', { nodeId: nodeId, depth: 1 });
              var attrs = (desc.node && desc.node.attributes) || [];
              inputInfo = {
                selector: 'input[type="file"]',
                accept: _xhsCdpExtractAttr(attrs, 'accept'),
                multiple: _xhsCdpExtractAttr(attrs, 'multiple'),
                name: _xhsCdpExtractAttr(attrs, 'name'),
                type: 'file'
              };
            } catch (_e) { inputInfo = { selector: 'input[type="file"]', accept: '', multiple: '', name: '', type: 'file' }; }
            break;
          }
        }
      } catch {
        // 偶发"Could not find node with given id" —— 等下一轮
      }
      await new Promise(function (r) { setTimeout(r, 500); });
    }
    if (!nodeId) {
      try { logger.error('[XHS] 视频上传 input 未找到', { attempts: attempts, url: currentUrl }); } catch (_e) {}
      return _fail('no-file-input', { attempts: attempts, url: (function () { try { return wc.getURL(); } catch (_e) { return ''; } })() });
    }
    result.attempts = attempts;
    result.fileInputs = [inputInfo];
    try { logger.info('[XHS] 视频上传 input 数量：1'); } catch (_e) {}
    try { logger.info('[XHS] 视频文件 input 已找到', { accept: inputInfo.accept, multiple: inputInfo.multiple, name: inputInfo.name }); } catch (_e) {}
    // [XHS-UPLOAD] 9-13：file input 详细结构（数量/accept/disabled/visible/iframe）
    try {
      var _u_inputsAll = null;
      var _u_inputState = null;
      var _u_inIframe = false;
      try {
        _u_inputsAll = await wc.executeJavaScript(
          "(function(){try{return document.querySelectorAll('input[type=\"file\"]').length;}catch(e){return -1;}})()", true);
      } catch(_e){}
      try {
        _u_inputState = await wc.executeJavaScript(
          "(function(){try{var inp=document.querySelector('input[type=\"file\"]');if(!inp)return null;" +
          "var rect=inp.getBoundingClientRect();" +
          "return {disabled:!!inp.disabled,visible:(rect.width>0&&rect.height>0)," +
          "accept:inp.accept||'',multiple:!!inp.multiple,name:inp.name||'',id:inp.id||''," +
          "rectW:Math.round(rect.width),rectH:Math.round(rect.height)," +
          "offsetParent:inp.offsetParent?'yes':'null'," +
          "className:inp.className||'',outerHTML:(inp.outerHTML||'').slice(0,300)};" +
          "}catch(e){return {error:String(e.message||e)};}})()", true);
      } catch(_e){}
      try {
        // 探测 file input 是否在 iframe：查主文档所有 iframe 的 contentDocument
        var _u_inFrame = await wc.executeJavaScript(
          "(function(){try{var fs=document.querySelectorAll('iframe');for(var i=0;i<fs.length;i++){" +
          "var d=null;try{d=fs[i].contentDocument;}catch(_e){continue;}" +
          "if(d&&d.querySelectorAll('input[type=\"file\"]').length>0){" +
          "return {inIframe:true,iframeSrc:(fs[i].src||'').slice(0,200),iframeIdx:i};}" +
          "}return {inIframe:false};}catch(e){return {inIframe:false,error:String(e.message||e)};}})()", true);
        if (_u_inFrame && _u_inFrame.inIframe) _u_inIframe = true;
      } catch(_e){}
      logger.info('[XHS-UPLOAD] 9. 找到的 file input 数量', {
        totalInputs: _u_inputsAll,
        cdpFoundInputs: 1,
        attempts: attempts
      });
      logger.info('[XHS-UPLOAD] 10. file input 的 accept 属性', {
        accept: (_u_inputState && _u_inputState.accept) || inputInfo.accept || '',
        multiple: (_u_inputState && _u_inputState.multiple) || false
      });
      logger.info('[XHS-UPLOAD] 11. file input 是否 disabled', {
        disabled: _u_inputState ? !!_u_inputState.disabled : null
      });
      logger.info('[XHS-UPLOAD] 12. file input 是否 visible', {
        visible: _u_inputState ? !!_u_inputState.visible : null,
        rectW: (_u_inputState && _u_inputState.rectW) || 0,
        rectH: (_u_inputState && _u_inputState.rectH) || 0,
        offsetParent: (_u_inputState && _u_inputState.offsetParent) || '?',
        note: 'visible = rectW>0 && rectH>0；offsetParent=null 不代表不可用（Vue/React 经常用 opacity:0 包裹）'
      });
      logger.info('[XHS-UPLOAD] 13. file input 是否位于 iframe', {
        inIframe: _u_inIframe,
        note: '在主文档 querySelector 已经能拿到 input，CDP DOM.querySelector 也返回 nodeId>0 → 主文档判定'
      });
    } catch (e) {
      try { logger.warn('[XHS-UPLOAD] 9-13 诊断异常', { error: String((e && e.message) || e) }); } catch (_e) {}
    }

    // (6) 检查是否已经上传过（避免重复上传）
    var already;
    try {
      already = await wc.executeJavaScript(
        '(function(){\n' +
        '  var inp=document.querySelector(\'input[type="file"]\');\n' +
        '  if(!inp||!inp.files||inp.files.length===0)return null;\n' +
        '  return inp.files[0].name+"\\|"+(inp.files[0].size||0)+"|"+(inp.files[0].type||"");\n' +
        '})()',
        true
      );
    } catch (_e) { already = null; }

    if (already && typeof already === 'string' && already.indexOf('|') >= 0) {
      var parts = already.split('|');
      try { logger.info('[XHS] 检测到视频已经存在，跳过重复上传', { name: parts[0], size: Number(parts[1]), type: parts[2] }); } catch (_e) {}
      // [XHS-UPLOAD] 15-20：页面侧 input.files 已存在
      try {
        logger.info('[XHS-UPLOAD] 15. 文件选择事件最终返回的路径（页面侧 input.files 已存在）', {
          name: parts[0],
          size: Number(parts[1]),
          type: parts[2]
        });
        logger.info('[XHS-UPLOAD] 16. 文件已设置到 file input（之前用户已选过）', { alreadyUploaded: true });
        logger.info('[XHS-UPLOAD] 17. file input.files.length', { length: 1 });
        logger.info('[XHS-UPLOAD] 18. file input.files[0].name', { name: parts[0] });
        logger.info('[XHS-UPLOAD] 19. file input.files[0].size', { size: Number(parts[1]) });
        logger.info('[XHS-UPLOAD] 20. file input.files[0].type', { type: parts[2] });
      } catch(_e){}
      result.found = true;
      result.pickedCount = 1;
      result.fileName = parts[0];
      result.fileSize = Number(parts[1]);
      result.skipped = 'already-uploaded';
    } else {
      // (7) CDP Page.setFileInputFiles —— 关键调用
      try {
        logger.info('[XHS-UPLOAD] 14. 点击上传按钮后是否触发文件选择事件', {
          trigger: 'CDP Page.setFileInputFiles（绕过原生 picker / 不弹系统对话框）',
          note: 'CDP 路径下没有用户点击；文件由 Chromium 内核直接写入 <input type=file>.files'
        });
        logger.info('[XHS-UPLOAD] 15. 文件选择事件最终返回的路径', {
          files: [filePath],
          note: 'CDP setFileInputFiles 调用参数；真实落盘到 input.files 由下方 ver 验证'
        });
        await dbg.send('Page.setFileInputFiles', {
          nodeId: nodeId,
          files: [filePath]
        });
        try { logger.info('[XHS] CDP Page.setFileInputFiles 已设置', { filePath: filePath, nodeId: nodeId }); } catch (_e) {}
        try {
          logger.info('[XHS-UPLOAD] 16. 文件是否真正设置到了 file input', {
            cdpReturn: 'ok（无 exception）',
            filesParam: [filePath]
          });
        } catch(_e){}
      } catch (setErr) {
        try {
          logger.error('[XHS-UPLOAD] 16. 文件是否真正设置到了 file input', {
            cdpReturn: 'FAILED',
            error: String((setErr && setErr.message) || setErr)
          });
        } catch(_e){}
        return _fail('cdp-set-files-failed:' + String((setErr && setErr.message) || setErr));
      }

      // (8) 手动 dispatch change 事件（React/Vue onChange 依赖 DOM 事件）
      try {
        var dispatched = await wc.executeJavaScript(
          '(function(){\n' +
          '  var inp=document.querySelector(\'input[type="file"]\');\n' +
          '  if(!inp)return "no-input";\n' +
          '  try { inp.dispatchEvent(new Event("input",  { bubbles: true, cancelable: true })); } catch(_e){}\n' +
          '  try { inp.dispatchEvent(new Event("change", { bubbles: true, cancelable: true })); } catch(_e){}\n' +
          '  return "dispatched";\n' +
          '})()',
          true
        );
        try { logger.info('[XHS] 已触发 input/change 事件', { dispatched: dispatched }); } catch (_e) {}
        // [XHS-UPLOAD] 21：dispatch 状态 + 17-20：dispatch 后 100ms 再 dump 一次 input.files
        try {
          logger.info('[XHS-UPLOAD] 21. 设置文件后是否触发 change/input 事件', {
            dispatched: dispatched,
            note: 'CDP setFileInputFiles 默认不派发 DOM 事件；这里手动 dispatchEvent(input) + dispatchEvent(change) 来唤醒 React/Vue onChange'
          });
          await new Promise(function (r) { setTimeout(r, 100); });
          var _u_after100 = await wc.executeJavaScript(
            "(function(){try{var inp=document.querySelector('input[type=\"file\"]');" +
            "if(!inp)return null;" +
            "var f=(inp.files&&inp.files[0])||null;" +
            "return f?{len:inp.files.length,name:f.name,size:f.size,type:f.type}:{len:0};" +
            "}catch(e){return {error:String(e.message||e)};}})()", true);
          logger.info('[XHS-UPLOAD] 17. file input.files.length（dispatch 后 100ms）', {
            length: _u_after100 && typeof _u_after100.len === 'number' ? _u_after100.len : '?'
          });
          logger.info('[XHS-UPLOAD] 18. file input.files[0].name', {
            name: (_u_after100 && _u_after100.name) || '(空)'
          });
          logger.info('[XHS-UPLOAD] 19. file input.files[0].size', {
            size: (_u_after100 && _u_after100.size) || 0
          });
          logger.info('[XHS-UPLOAD] 20. file input.files[0].type', {
            type: (_u_after100 && _u_after100.type) || '(空)'
          });
        } catch(_e){}
      } catch (e) {
        try { logger.warn('[XHS] dispatch change 异常（inner 未持久化；React 可能未触发）', { error: String((e && e.message) || e) }); } catch (_e) {}
      }

      // (9) 验证 input.files
      var ver;
      try {
        ver = await wc.executeJavaScript(
          '(function(){\n' +
          '  var inp=document.querySelector(\'input[type="file"]\');\n' +
          '  if(!inp)return {ok:false,reason:"no-input"};\n' +
          '  if(!inp.files||!inp.files.length)return {ok:false,reason:"no-files"};\n' +
          '  var f=inp.files[0];\n' +
          '  return {ok:true,name:f.name||"",size:f.size||0,type:f.type||""};\n' +
          '})()',
          true
        );
      } catch (_e) { ver = null; }
      if (!ver || !ver.ok) {
        try { logger.error('[XHS] input.files 验证失败', { ver: ver }); } catch (_e) {}
        return _fail('input-files-empty:' + (ver && ver.reason || 'unknown'));
      }
      try { logger.info('[XHS] 已注入视频文件', { name: ver.name, size: ver.size, type: ver.type }); } catch (_e) {}
      // [XHS-UPLOAD] 17-20：权威值（来源 ver，来自 CDP 调用后页面侧 querySelector）
      try {
        logger.info('[XHS-UPLOAD] 17. file input.files.length', { length: 1 });
        logger.info('[XHS-UPLOAD] 18. file input.files[0].name', { name: ver.name || '' });
        logger.info('[XHS-UPLOAD] 19. file input.files[0].size', { size: ver.size || 0 });
        logger.info('[XHS-UPLOAD] 20. file input.files[0].type', { type: ver.type || '' });
      } catch(_e){}
      result.found = true;
      result.pickedCount = 1;
      result.fileName = ver.name;
      result.fileSize = ver.size;
    }

    // (10) 等真实上传完成（DOM 信号，不依赖 setTimeout 单纯等 N 秒）
    try { logger.info('[XHS] 小红书视频上传已开始，等待页面 DOM 完成信号'); } catch (_e) {}
    try { logger.info('[XHS] 视频上传中'); } catch (_e) {}
    var deadline2 = Date.now() + 180000;
    var doneInfo = null;
    var _u_pollTick = 0;
    var _u_lastSnap = 0;
    while (Date.now() < deadline2) {
      var signal;
      _u_pollTick++;
      // [XHS-UPLOAD] 22 / 23：每 5 秒一次 DOM 状态快照（首次立即）
      var _u_now = Date.now();
      if (_u_now - _u_lastSnap >= 5000 || _u_pollTick === 1) {
        _u_lastSnap = _u_now;
        try {
          var _u_snap = await wc.executeJavaScript(
            "(function(){try{" +
            "var busy=document.querySelectorAll('[class*=\"progress\" i],[class*=\"uploading\" i],[class*=\"loading\" i],[class*=\"percent\" i]');" +
            "var busyVis=0;var busySample='';" +
            "for(var b=0;b<busy.length;b++){var r=busy[b].getBoundingClientRect();if(r.width>0&&r.height>0){busyVis++;if(!busySample)busySample=(busy[b].className||'').slice(0,80)+':'+(busy[b].innerText||'').slice(0,80);}}" +
            "var videos=document.querySelectorAll('video');" +
            "var hasVid=false;var vidSrc='';" +
            "for(var v=0;v<videos.length;v++){var s=videos[v].currentSrc||videos[v].src||'';if(s){vidSrc=s.slice(0,200);if(s.indexOf('blob:')!==0){hasVid=true;break;}}}" +
            "var aria100=document.querySelector('[role=\"progressbar\"][aria-valuenow=\"100\"]')!==null;" +
            "var successText=/上传成功|上传完成|已上传/i.test(document.body&&document.body.innerText||'');" +
            "return {busyVis:busyVis,busySample:busySample,hasVid:hasVid,vidSrc:vidSrc,aria100:aria100,successText:successText};" +
            "}catch(e){return {error:String(e.message||e)};}})()", true);
          logger.info('[XHS-UPLOAD] 22. 设置文件后页面是否出现视频预览', {
            hasVid: !(_u_snap && _u_snap.error) && !!(_u_snap && _u_snap.hasVid),
            vidSrc: (_u_snap && _u_snap.vidSrc) || '',
            snapError: (_u_snap && _u_snap.error) || '',
            pollTick: _u_pollTick
          });
          logger.info('[XHS-UPLOAD] 23. 是否出现上传进度/上传中状态', {
            busyVis: (_u_snap && _u_snap.busyVis) || 0,
            busySample: (_u_snap && _u_snap.busySample) || '',
            aria100: (_u_snap && _u_snap.aria100) || false,
            successText: (_u_snap && _u_snap.successText) || false,
            pollTick: _u_pollTick
          });
        } catch(_e){}
      }
      try {
        signal = await wc.executeJavaScript(
          '(function(){\n' +
          '  var busy=document.querySelectorAll(\'[class*="progress" i],[class*="uploading" i],[class*="loading" i],[class*="percent" i]\');\n' +
          '  var busyVis=0;\n' +
          '  for(var b=0;b<busy.length;b++){\n' +
          '    var r=busy[b].getBoundingClientRect();\n' +
          '    if(r.width>0 && r.height>0) busyVis++;\n' +
          '  }\n' +
          '  var videos=document.querySelectorAll("video");\n' +
          '  var hasVid=false;\n' +
          '  for(var v=0;v<videos.length;v++){\n' +
          '    var s=videos[v].currentSrc||videos[v].src||"";\n' +
          '    if(s && s.indexOf("blob:")!==0) { hasVid=true; break; }\n' +
          '  }\n' +
          '  var successText=/上传成功|上传完成|已上传/i.test(document.body && document.body.innerText || "");\n' +
          '  var aria100=document.querySelector(\'[role="progressbar"][aria-valuenow="100"]\')!==null;\n' +
          '  if(busyVis===0 && (hasVid||successText||aria100)){\n' +
          '    return {done:true, hasVid:hasVid, successText:successText, aria100:aria100, busyVis:busyVis};\n' +
          '  }\n' +
          '  return {done:false, busyVis:busyVis};\n' +
          '})()',
          true
        );
      } catch (_e) { signal = null; }
      if (signal && signal.done) { doneInfo = signal; break; }
      await new Promise(function (r) { setTimeout(r, 600); });
    }
    if (!doneInfo) {
      try { logger.error('[XHS] 视频上传失败：DOM 未在 180s 内显示预览/完成信号'); } catch (_e) {}
      try {
        logger.error('[XHS-UPLOAD] 24. 是否出现上传完成状态', {
          done: false,
          timeout: '180s',
          note: 'progress/uploading/loading 全部不可见 && (hasVid || successText || aria100) 始终为 false'
        });
      } catch (_e) {}
      return _fail('upload-not-confirmed');
    }

    // (11) 成功
    result.domDone = doneInfo;
    result.ok = true;
    result.elapsedMs = Date.now() - startedAt;
    try { logger.info('[XHS] 视频上传完成', { domDone: doneInfo, filePath: filePath, elapsedMs: result.elapsedMs }); } catch (_e) {}
    try {
      logger.info('[XHS-UPLOAD] 24. 是否出现上传完成状态', {
        done: true,
        hasVid: !!(doneInfo && doneInfo.hasVid),
        successText: !!(doneInfo && doneInfo.successText),
        aria100: !!(doneInfo && doneInfo.aria100),
        domDone: doneInfo
      });
    } catch (_e) {}
    try { logger.info('[XHS] 视频已准备好，请手动点击发布'); } catch (_e) {}
    return result;

  } finally {
    // (12) detach debugger
    if (attached && dbg && dbg.isAttached && dbg.isAttached()) {
      try { dbg.detach(); } catch (_e) {}
      try { logger.info('[XHS] webContents.debugger 已断开'); } catch (_e) {}
    }
  }
}

function _xhsBlock(title, lines) {
  var out = '\n========== ' + title + ' ==========\n';
  if (Array.isArray(lines)) for (var i = 0; i < lines.length; i++) out += lines[i] + '\n';
  out += '==========================================\n';
  return out;
}
function _xhsLogBlock(title, lines) {
  // v1.4：详细日志默认静音（仅 XHS_DEBUG=1 时输出）
  if (!_xhsDebug()) return;
  // 单行 logger.info（rokit.log 友好），附带原始 multi-line 文本
  var text = _xhsBlock(title, lines);
  try { logger.info('[XHS-OBSERVER] ' + title + ':' + text); } catch (_e) {}
}
function _xhsLogKV(tag, kv) {
  // v1.4：详细日志默认静音（仅 XHS_DEBUG=1 时输出）
  if (!_xhsDebug()) return;
  try { logger.info('[XHS-OBSERVER] ' + tag + ' ' + JSON.stringify(kv || {})); } catch (_e) {}
}
// 缓存上一次 selector 元素 / dom 观察器（仅用于重注入）
let _xhsObserverScriptCache = null;
function _getXhsObserverScript() {
  if (_xhsObserverScriptCache !== null) return _xhsObserverScriptCache;
  try {
    var mod = require('./browser/platforms/xiaohongshu/XhsObserverScript');
    if (mod && typeof mod.buildXhsObserverScript === 'function') {
      _xhsObserverScriptCache = mod.buildXhsObserverScript();
      return _xhsObserverScriptCache;
    }
  } catch (e) {
    logger.warn('[XHS-OBSERVER] load observer script failed', { error: String((e && e.message) || e) });
  }
  _xhsObserverScriptCache = '';
  return _xhsObserverScriptCache;
}
async function _xhsReinjectsObserver(win) {
  try {
    if (!win || win.isDestroyed()) return;
    var wc = win.webContents;
    if (!wc || wc.isDestroyed()) return;
    if (!_xhsUrlMatch(wc.getURL())) return;
    var script = _getXhsObserverScript();
    if (!script) return;
    // v1.3：观察器脚本是函数表达式 "(function(){...})"，必须包一层 () 调用，
    //   否则 executeJavaScript 会把"函数引用"作为返回值传回主进程，
    //   触发 IPC structured clone 失败（"An object could not be cloned"）。
    //   经过 () 包裹后，真正 IIFE 调用，V8 返回的是 "observer-started" 字符串。
    await wc.executeJavaScript('(' + script + ')()');
    _xhsLogKV('REINJECT', { url: wc.getURL(), title: wc.getTitle(), webContentsId: wc.id, windowId: win.id });
  } catch (e) {
    try { logger.warn('[XHS-OBSERVER] reinject failed', { error: String((e && e.message) || e) }); } catch (_e) {}
  }
}
// v1.1：输出 XHS PUBLISH WINDOW 诊断块（异步，因为 counts 要在页面 context 里取）
// v1.4：默认仅输出 [XHS] 发布页已显示；详细元素统计仅在 XHS_DEBUG=1 时执行
// v1.5：「发布页已就绪」→「发布页已显示」，强调窗口已被强制 focus 到用户眼前
async function _tryOutputPublishWindowBlock(win, requestedUrl) {
  try {
    if (!win || win.isDestroyed()) return;
    var wc = win.webContents;
    if (!wc || wc.isDestroyed()) return;
    var finalUrl = '';
    var finalTitle = '';
    try { finalUrl = wc.getURL() || ''; } catch (_e) {}
    try { finalTitle = wc.getTitle() || ''; } catch (_e) {}
    if (_xhsDebug()) {
      // DEBUG：保留原统计块（input / textarea / contenteditable / file / button / dialog 数量）
      await new Promise(function (resolve) { setTimeout(resolve, 400); });
      if (!win || win.isDestroyed()) return;
      if (!wc || wc.isDestroyed()) return;
      var countsSrc = '';
      try {
        countsSrc = await wc.executeJavaScript(
          "(function(){try { return JSON.stringify({inputs:document.querySelectorAll('input').length," +
            "textareas:document.querySelectorAll('textarea').length," +
            "contenteditables:document.querySelectorAll('[contenteditable=\"true\"]').length," +
            "fileInputs:document.querySelectorAll('input[type=\"file\"]').length," +
            "buttons:document.querySelectorAll('button').length," +
            "dialogs:document.querySelectorAll('dialog,[role=\"dialog\"]').length," +
            "title:document.title||''}); } catch(e) { return ''; }})()");
      } catch (_e) { countsSrc = ''; }
      var parsed = null;
      try { parsed = countsSrc ? JSON.parse(countsSrc) : null; } catch (_e) { parsed = null; }
      var lines = [
        'TIME: ' + new Date().toISOString(),
        'REQUESTED URL: ' + (requestedUrl || ''),
        'URL: ' + (finalUrl || ''),
        'TITLE: ' + (finalTitle || ''),
        'WINDOW ID: ' + (win.id || ''),
        'WEB CONTENTS ID: ' + (wc.id || ''),
        'INPUT COUNT: ' + ((parsed && parsed.inputs != null) ? parsed.inputs : 'n/a'),
        'TEXTAREA COUNT: ' + ((parsed && parsed.textareas != null) ? parsed.textareas : 'n/a'),
        'CONTENTEDITABLE COUNT: ' + ((parsed && parsed.contenteditables != null) ? parsed.contenteditables : 'n/a'),
        'FILE INPUT COUNT: ' + ((parsed && parsed.fileInputs != null) ? parsed.fileInputs : 'n/a'),
        'BUTTON COUNT: ' + ((parsed && parsed.buttons != null) ? parsed.buttons : 'n/a'),
        'DIALOG COUNT: ' + ((parsed && parsed.dialogs != null) ? parsed.dialogs : 'n/a')
      ];
      _xhsLogBlock('XHS PUBLISH WINDOW', lines);
    } else {
      // 默认：仅一行关键日志（v1.5：改名为「已显示」，强调窗口确实在前台可被用户看到）
      try { logger.info('[XHS] 发布页已显示'); } catch (_e) {}
    }
    // 主动加载成功后清掉 pending 标记
    if (requestedUrl) _consumeXhsPublishLoadExpected(requestedUrl);
  } catch (e) {
    try { logger.warn('[XHS-OBSERVER] output publish window block failed', { error: String((e && e.message) || e) }); } catch (_e) {}
  }
}
// v1.2：触发输出 XHS PUBLISH WINDOW 块（含去重）
//   - 来源 1：ensurePubWin 的 did-finish-load（成功路径，URL/title 已经稳定）
//   - 来源 2：setWindowOpenHandler 的 loadURL().then() 兼容路径（保留，但不依赖它读取 URL）
//   - 去重：1500ms 内不重复输出，避免 SPA / 多次 did-finish-load 刷屏
function _emitXhsPublishWindowBlock(win, requestedUrl) {
  try {
    if (!_tryConsumePublishBlockDedup()) {
      // 已输出过（1500ms 内），只清掉 expected 标记，不再触发 _tryOutputPublishWindowBlock
      if (requestedUrl) _consumeXhsPublishLoadExpected(requestedUrl);
      return;
    }
    if (requestedUrl) _consumeXhsPublishLoadExpected(requestedUrl);
    _tryOutputPublishWindowBlock(win, requestedUrl || (isPubWinAlive(win) ? win.webContents.getURL() : ''));
  } catch (_e) {}
}
// v1.4：发布页加载失败 —— 默认只输出一行 warn，详细块仅在 DEBUG 模式下输出
function _outputXhsPublishLoadFailed(requestedUrl, finalUrl, title, errorCode, errorDescription) {
  try {
    try { logger.warn('[XHS] 发布页加载失败', { url: requestedUrl, code: errorCode, error: errorDescription }); } catch (_e) {}
    _xhsLogBlock('XHS PUBLISH LOAD FAILED', [
      'TIME: ' + new Date().toISOString(),
      'REQUESTED URL: ' + (requestedUrl || ''),
      'FINAL URL: ' + (finalUrl || ''),
      'TITLE: ' + (title || ''),
      'ERROR CODE: ' + (errorCode == null ? 'UNKNOWN' : String(errorCode)),
      'ERROR DESCRIPTION: ' + (errorDescription || '')
    ]);
  } catch (_e) {}
}

function installXhsObserverHooks(win) {
  if (!win) return;
  if (win.__xhsObserverHooksInstalled) return;
  win.__xhsObserverHooksInstalled = true;

  var wc = win.webContents;
  if (!wc) return;

  // v2.2-DIAG：点击事件诊断（一次性主进程侧事件绑定；页面端注入见 did-finish-load）
  try { _xhsAttachClickDiag(win); } catch (_e) {}

  // ---- 1) console-message：把 [XHS-PAGE] 前缀的页面日志转发到主 logger ----
  // v1.4：仅在 XHS_DEBUG=1 时转发页面端日志（默认静音 OBSERVER_MODE / BASELINE / NAVIGATION / DOM CHANGE 等）
  try {
    wc.on('console-message', function (_event, level, message, line, sourceId) {
      try {
        var text = (typeof message === 'string') ? message : String(message || '');
        // v1.4：[XHS-PAGE] 前缀：仅 DEBUG 模式转发
        if (text.indexOf('[XHS-PAGE]') === 0) {
          if (!_xhsDebug()) return; // DEBUG 关闭时不转发任何 [XHS-PAGE] 行
          // level: 0=verbose 2=warning 3=error
          var lv = level >= 3 ? 'error' : (level === 2 ? 'warn' : 'info');
          try { logger[lv]('[XHS-PAGE] ' + text); } catch (_e) {}
          return;
        }
        // v3.1：[XHS*] 通用前缀：始终转发（小红书发布阶段用户可见的进度日志）
        //   v1.7-v3.0 曾经用 'text.indexOf('[XHS]') === 0'（严格 [XHS] 前缀），
        //   但这样会吞掉 [XHS-CONTENT] / [XHS-UPLOAD] 等其他 XHS 子标签的页面端 console.log
        //   （它们以 [XHS- 开头，找不到 [XHS] 这个 5 字符子串）。
        //   修复：放行所有以 [XHS 开头的页面日志（[XHS] / [XHS-PAGE] 已在上面过 各自规则，
        //   [XHS-DIAG] 在下面，这里只补 [XHS-CONTENT] / [XHS-UPLOAD] / 未来新增的子标签）。
        if (text.indexOf('[XHS') === 0) {
          var lv2 = level >= 3 ? 'error' : (level === 2 ? 'warn' : 'info');
          try { logger[lv2](text); } catch (_e) {}
          return;
        }
        // v2.2：[XHS-DIAG] 前缀：点击事件诊断（始终转发，便于排查"手动点击上传后无日志"问题）
        if (text.indexOf('[XHS-DIAG]') === 0) {
          var lv3 = level >= 3 ? 'error' : (level === 2 ? 'warn' : 'info');
          try { logger[lv3](text); } catch (_e) {}
          return;
        }
      } catch (_e) {}
    });
  } catch (_e) {}

  // ---- 2) 导航事件：did-start-navigation ----
  try {
    wc.on('did-start-navigation', function (_event, url, isInPlace, isMainFrame, frameProcessId, frameRoutingId) {
      if (!_xhsUrlMatch(url)) return;
      _xhsLogBlock('XHS NAVIGATION', [
        'EVENT: did-start-navigation',
        'TIME: ' + new Date().toISOString(),
        'OLD URL: ' + (wc.getURL() || ''),
        'NEW URL: ' + (url || ''),
        'TITLE: ' + (wc.getTitle() || ''),
        'IS IN PLACE: ' + (isInPlace ? 'yes' : 'no'),
        'IS MAIN FRAME: ' + (isMainFrame ? 'yes' : 'no')
      ]);
    });
  } catch (_e) {}

  // ---- 3) did-navigate ----
  try {
    wc.on('did-navigate', function (_event, url, httpResponseCode, httpStatusText) {
      if (!_xhsUrlMatch(url)) return;
      _xhsLogBlock('XHS NAVIGATION', [
        'EVENT: did-navigate',
        'TIME: ' + new Date().toISOString(),
        'OLD URL: (previous page)',
        'NEW URL: ' + (url || ''),
        'TITLE: ' + (wc.getTitle() || ''),
        'HTTP STATUS: ' + (httpResponseCode || '?') + ' ' + (httpStatusText || '')
      ]);
    });
  } catch (_e) {}

  // ---- 4) did-navigate-in-page（仅主帧）----
  try {
    wc.on('did-navigate-in-page', function (_event, url, isMainFrame) {
      if (!_xhsUrlMatch(url)) return;
      if (!isMainFrame) return;
      _xhsLogBlock('XHS NAVIGATION', [
        'EVENT: did-navigate-in-page',
        'TIME: ' + new Date().toISOString(),
        'NEW URL: ' + (url || ''),
        'TITLE: ' + (wc.getTitle() || '')
      ]);
    });
  } catch (_e) {}

  // ---- 5) did-frame-navigate（任意 frame）----
  try {
    wc.on('did-frame-navigate', function (_event, url, httpResponseCode, httpStatusText, isMainFrame, frameProcessId) {
      if (!_xhsUrlMatch(url)) return;
      _xhsLogBlock('XHS NAVIGATION', [
        'EVENT: did-frame-navigate',
        'TIME: ' + new Date().toISOString(),
        'NEW URL: ' + (url || ''),
        'TITLE: ' + (wc.getTitle() || ''),
        'IS MAIN FRAME: ' + (isMainFrame ? 'yes' : 'no'),
        'HTTP STATUS: ' + (httpResponseCode || '?') + ' ' + (httpStatusText || '')
      ]);
    });
  } catch (_e) {}

  // ---- 6) page-title-updated ----
  try {
    wc.on('page-title-updated', function (_event, title, explicitSet) {
      var url = '';
      try { url = wc.getURL(); } catch (_e) {}
      if (!_xhsUrlMatch(url)) return;
      _xhsLogBlock('XHS NAVIGATION', [
        'EVENT: page-title-updated',
        'TIME: ' + new Date().toISOString(),
        'URL: ' + (url || ''),
        'NEW TITLE: ' + (title || ''),
        'EXPLICIT SET: ' + (explicitSet ? 'yes' : 'no')
      ]);
    });
  } catch (_e) {}

  // ---- 7) did-finish-load：补一条 NAVIGATION + 重新注入观察器 ----
  try {
    wc.on('did-finish-load', function () {
      var url = '';
      var title = '';
      try { url = wc.getURL(); } catch (_e) {}
      try { title = wc.getTitle(); } catch (_e) {}
      if (!_xhsUrlMatch(url)) return;
      _xhsLogBlock('XHS NAVIGATION', [
        'EVENT: did-finish-load',
        'TIME: ' + new Date().toISOString(),
        'URL: ' + (url || ''),
        'TITLE: ' + (title || '')
      ]);
      // 重新注入页面端观察器（页面整体替换时 JS 上下文被清空，需要重新挂）
      _xhsReinjectsObserver(win);
      // v2.2-DIAG：点击事件诊断（页面端：file input dump + MutationObserver + click capture）
      try { _xhsReinjectsClickDiag(win); } catch (_e) {}
    });
  } catch (_e) {}

  // ---- 8) new-window / setWindowOpenHandler ----
  try {
    wc.on('new-window', function (event, url, frameName, disposition, _options, additionalFeatures) {
      try {
        // 不拦截、不阻止 — 仅观察
        if (!_xhsUrlMatch(url)) return;
        _xhsLogBlock('XHS NEW WINDOW', [
          'TIME: ' + new Date().toISOString(),
          'URL: ' + (url || ''),
          'FRAME NAME: ' + (frameName || ''),
          'DISPOSITION: ' + (disposition || ''),
          'FEATURES: ' + JSON.stringify(additionalFeatures || {})
        ]);
      } catch (_e) {}
    });
  } catch (_e) {}
  try {
    // v1.1：小红书「发布页」特殊处理 —— 必须继续在 Electron 内置浏览器里打开
    //   - 其他 xhs URL：维持「仅观察 + 默认 allow」行为，不影响小窗/登录页等
    //   - creator.xiaohongshu.com/publish/publish：在当前 pubWin 内 loadURL（复用窗口），
    //     并返回 { action: 'deny' } 阻止 Electron 创建不可控的新 BrowserWindow
    //   - 不调用 shell.openExternal，绝不使用系统浏览器
    wc.setWindowOpenHandler(function (details) {
      try {
        var openUrl = (details && details.url) || '';
        if (!_xhsUrlMatch(openUrl)) {
          // 非小红书 URL：维持默认 allow（不影响其他平台窗口）
          return { action: 'allow' };
        }
        // DEBUG：详细 setWindowOpenHandler 元数据
        _xhsLogBlock('XHS NEW WINDOW', [
          'TIME: ' + new Date().toISOString(),
          'SOURCE: setWindowOpenHandler',
          'URL: ' + openUrl,
          'FRAME NAME: ' + ((details && details.frameName) || ''),
          'FEATURES: ' + JSON.stringify((details && details.features) || {})
        ]);
        // 只对 creator.xiaohongshu.com/publish/publish 做"在当前 pubWin 里打开发布页"动作
        if (!_isXhsPublishUrl(openUrl)) {
          return { action: 'allow' };
        }
        // v1.5：必须先把 pubWin 准备好 —— 不再"不可用就 deny"导致用户看不到任何东西
        //   - pubWin 不存在 / 被销毁：自动 ensurePubWin() 创建（使用 persist:pub 持久化登录态）
        //   - pubWin 存在：什么都不做，下面的 _focusPubWin() 会处理显示
        if (!pubWin || !isPubWinAlive(pubWin)) {
          try {
            pubWin = ensurePubWin();
          } catch (createErr) {
            _outputXhsPublishLoadFailed(
              openUrl, '', '',
              'WINDOW_UNAVAILABLE',
              'ensurePubWin 创建/复用小红书 BrowserWindow 失败：' + String((createErr && createErr.message) || createErr)
            );
            return { action: 'deny' };
          }
        }
        // 二次校验：ensurePubWin 在极端情况下可能仍返回 null
        if (!pubWin || !isPubWinAlive(pubWin)) {
          _outputXhsPublishLoadFailed(
            openUrl, '', '',
            'WINDOW_UNAVAILABLE',
            '小红书 BrowserWindow (pubWin) 不可用，无法在 Electron 内置浏览器中打开发布页'
          );
          return { action: 'deny' };
        }
        // 同一个窗口里打开发布页（URL 已经在 pubWin 内，避免 shell.openExternal）
        _markXhsPublishLoadExpected(openUrl);
        // v1.4：业务关键日志（顺序与上一轮一致）
        try { logger.info('[XHS] 检测到发布请求'); } catch (_e) {}
        try { logger.info('[XHS] 发布页：' + openUrl); } catch (_e) {}
        // v1.5：先把窗口拉到最前 —— 用户点「发布」时可能 pubWin 被遮挡/最小化，
        //   立即 show/focus 让用户能直观看到窗口被"切回来"，而不是等 loadURL 完成。
        _focusPubWin(pubWin);
        // DEBUG：详细 request 块
        _xhsLogBlock('XHS PUBLISH WINDOW REQUEST', [
          'TIME: ' + new Date().toISOString(),
          'REQUESTED URL: ' + openUrl,
          'ACTION: loadURL on existing pubWin (reuse same Electron window)',
          'TARGET WINDOW ID: ' + (pubWin.id || ''),
          'TARGET WEB CONTENTS ID: ' + (pubWin.webContents.id || '')
        ]);
        // 异步执行 loadURL，避免在 setWindowOpenHandler 同步上下文中抛错
        setImmediate(function () {
          try {
            if (!isPubWinAlive(pubWin)) {
              _outputXhsPublishLoadFailed(
                openUrl, '', '',
                'WINDOW_DESTROYED',
                'pubWin 在 loadURL 之前已被销毁'
              );
              _clearXhsPublishLoadExpected();
              return;
            }
            // setImmediate 再拉一次焦点（防止同步阶段 mainWindow 又抢了焦点）
            _focusPubWin(pubWin);
            try { logger.info('[XHS] 正在打开发布页'); } catch (_e) {}
            // R6 M-5：接入统一终态仲裁（既有诊断与聚焦逻辑全部保留）
            var openNavAttempt = startNavAttempt(pubWin, openUrl);
            pubWin.loadURL(openUrl).then(function () {
              try { settleNavAttempt(openNavAttempt, { kind: 'promise-resolve' }); } catch (_e) {}
              // v1.2：loadURL resolved，但 URL 切换通常要等到 did-finish-load。
              //   此时直接读 wc.getURL() 经常会得到未变化的旧 URL（旧 bug），
              //   所以这里不输出 XHS PUBLISH WINDOW 块，改为依赖 did-finish-load 路径。
              //   只需要清掉 expected 标记 + 再次拉焦点（小红书 SPA 自己抢焦点）。
              _consumeXhsPublishLoadExpected(openUrl);
              if (isPubWinAlive(pubWin)) _focusPubWin(pubWin);
              // DEBUG：详细 resolved 块
              _xhsLogKV('PUBLISH LOAD RESOLVED', { url: openUrl, currentUrl: pubWin.webContents.getURL() || null });
            }).catch(function (loadErr) {
              try { settleNavAttempt(openNavAttempt, { kind: 'promise-reject', error: String((loadErr && loadErr.message) || loadErr || '') }); } catch (_e) {}
              var msg = String((loadErr && loadErr.message) || loadErr || '');
              _outputXhsPublishLoadFailed(
                openUrl,
                isPubWinAlive(pubWin) ? (pubWin.webContents.getURL() || '') : '',
                isPubWinAlive(pubWin) ? (pubWin.webContents.getTitle() || '') : '',
                'LOAD_URL_REJECTED',
                msg
              );
              _clearXhsPublishLoadExpected();
            });
          } catch (innerErr) {
            _outputXhsPublishLoadFailed(
              openUrl, '', '',
              'UNEXPECTED',
              String((innerErr && innerErr.message) || innerErr)
            );
            _clearXhsPublishLoadExpected();
          }
        });
        // 阻止 Electron 自动创建新 BrowserWindow / 新 webView
        return { action: 'deny' };
      } catch (_e) {}
      // 兜底：保留默认 allow（理论上到不了这里）
      return { action: 'allow' };
    });
  } catch (_e) {}

  // ---- 9) session.web-contents-created：检测新 WebContents ----
  try {
    var ses = wc.session;
    if (ses && typeof ses.on === 'function' && !ses.__xhsWCInstalled) {
      ses.__xhsWCInstalled = true;
      ses.on('web-contents-created', function (_event, childContents, _details) {
        try {
          var childUrl = '';
          try { childUrl = childContents.getURL(); } catch (_e) {}
          var childType = '';
          try { childType = childContents.getType(); } catch (_e) {}
          if (!_xhsUrlMatch(childUrl)) return;
          _xhsLogBlock('XHS NEW WEB CONTENTS', [
            'TIME: ' + new Date().toISOString(),
            'URL: ' + (childUrl || ''),
            'TYPE: ' + (childType || ''),
            'WEB CONTENTS ID: ' + (childContents.id || '')
          ]);
          // 转发子 WebContents 的 console-message 与新窗口事件（递归）
          // v1.4：DEBUG 关闭时不转发子 WebContents 的 [XHS-PAGE] 行
          try {
            childContents.on('console-message', function (_e, level, message) {
              try {
                var text = (typeof message === 'string') ? message : String(message || '');
                if (text.indexOf('[XHS-PAGE]') === 0) {
                  if (!_xhsDebug()) return;
                  var lv = level >= 3 ? 'error' : (level === 2 ? 'warn' : 'info');
                  try { logger[lv]('[XHS-PAGE] ' + text); } catch (_e) {}
                }
              } catch (_e) {}
            });
          } catch (_e) {}
          try {
            childContents.on('did-finish-load', function () {
              var u = '';
              var t = '';
              try { u = childContents.getURL(); } catch (_e) {}
              try { t = childContents.getTitle(); } catch (_e) {}
              if (!_xhsUrlMatch(u)) return;
              _xhsLogBlock('XHS NAVIGATION', [
                'EVENT: did-finish-load (child webContents)',
                'TIME: ' + new Date().toISOString(),
                'URL: ' + (u || ''),
                'TITLE: ' + (t || ''),
                'WEB CONTENTS ID: ' + (childContents.id || '')
              ]);
              // 在子 WebContents 里也注入观察器（v1.3：包一层 () 调用，避免返回函数引用）
              try {
                var script = _getXhsObserverScript();
                if (script) {
                  childContents.executeJavaScript('(' + script + ')()');
                }
              } catch (_e) {}
            });
          } catch (_e) {}
        } catch (_e) {}
      });
    }
  } catch (_e) {}
}
// 视频来源模块（在 main 内取 filePath；renderer 不持有绝对路径）
let videoSource = null;
try { videoSource = require('./video-source'); } catch (_e) { videoSource = null; }

// 录屏基础设施（共享主进程 IO 桥接：窗口源 / 边界 / 保存 / MP4 导出）
let aiDemo = null;
try { aiDemo = require('./ai-demo'); } catch (_e) { aiDemo = null; }

// 安全地把 youtube 上传进度发送给 mainWindow 的 renderer
// 必须在每次 send 前重新检查窗口存活
function safeSendYoutubeProgress(progress) {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    var wc = mainWindow.webContents;
    if (!wc || wc.isDestroyed()) return;
    wc.send('youtube:upload-progress', progress);
  } catch (_e) { /* 兜底：永不抛出 */ }
}

// YouTube 上传专用分支（v1.6 新增）：不走 BrowserWindow，走 YouTube Data API v3
// payload 期望字段：title / description / tags / categoryId / privacyStatus / finalVideoPath
//   finalVideoPath 指向「字幕 + AI 配音」最终合成成品 MP4（caption-burn 产出，
//   位于 userData/temp/videos/final）。YouTube 与 GitHub 发布的是同一个成品文件。
//   绝不上传原始本地视频 / AI 录屏原始 WebM：这里没有任何回退分支。
// 返回值统一映射到标准 pubLaunch 协议：{ status, platformId, videoId?, url?, error?, note?, hint? }
async function pubExecYouTube(payload) {
  payload = payload || {};
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：YouTube API 上传的真实发布根。
  //   注意：首秀计划执行器**直接注入本函数**（main.js 的 publishVideo: pubExecYouTube），
  //   不经过 pubExec ⇒ 闸门必须挂在这里，否则定时发布会绕过。
  var ytGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'youtube', 'pubExecYouTube');
  if (!ytGate.allowed) {
    logger.warn('[pubExecYouTube] 发布被权限闸门拒绝', {
      reason: ytGate.reason,
      permission: ytGate.permission
    });
    return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('youtube', ytGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'youtube' });
  }
  // 校验复用 resolveFinalVideoFile（与 GitHub 发布完全一致）：
  //   userData/temp/videos/final 目录白名单 + .mp4 扩展名 + 存在 + 非空。
  // 校验不通过 → 明确失败，绝不退回上传原始视频。
  var fin = resolveFinalVideoFile(payload.finalVideoPath);
  if (!fin.ok) {
    logger.warn('[youtube-publish] final video rejected', { error: fin.error, finalVideoPath: payload.finalVideoPath || null });
    return {
      status: 'manual',
      platformId: 'youtube',
      error: 'FINAL_VIDEO_NOT_READY',
      note: fin.detail || '尚未生成最终成品视频，请先完成字幕与配音生成后再发布'
    };
  }
  var filePath = fin.filePath;

  var startedAt = Date.now();
  logger.info('[youtube-publish] start', { filePath: filePath, fileSize: fin.size, privacyStatus: payload.privacyStatus || 'private' });

  var result;
  try {
    result = await youtubePublisher.uploadResumable({
      videoPath: filePath,
      title: payload.title,
      description: payload.description,
      tags: payload.tags,
      categoryId: payload.categoryId,
      privacyStatus: payload.privacyStatus || 'private',
      mimeType: payload.mimeType,
      onProgress: safeSendYoutubeProgress
    });
  } catch (e) {
    logger.error('[youtube-publish] unexpected throw', { error: String((e && e.message) || e) });
    return {
      status: 'manual',
      platformId: 'youtube',
      error: 'UNEXPECTED',
      note: '上传过程中抛出未预期异常：' + String((e && e.message) || e)
    };
  }

  if (result && result.ok) {
    // requestedPrivacy = 我们请求的；actualPrivacy = YouTube 落地后的实际可见性。
    //   两者不一致说明项目未通过 YouTube API 审核（public 被强制降级为 private），
    //   这会直接影响 statistics 的可读性，必须如实记录而不是只记请求值。
    logger.info('[youtube-publish] success', {
      videoId: result.videoId,
      requestedPrivacy: payload.privacyStatus || 'private',
      actualPrivacy: result.privacyStatus || '<empty>',
      privacyMismatch: !!(result.privacyStatus && payload.privacyStatus && result.privacyStatus !== payload.privacyStatus),
      durationMs: Date.now() - startedAt
    });
    // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：YouTube API 上传成功。
    //   ★ 判定依据 = YouTube Data API 返回 ok + videoId（视频确实落到平台上了）。
    //   ★ **只在渲染层不可见时**才发事件（调用方显式传了 correlationKey）：
    //     首秀计划执行器**直接调用本函数**（不经渲染层）⇒ 那里没有 markPub，
    //     必须由本函数发事件，否则定时发布会漏统计。
    //     普通自动发布走渲染层 ⇒ 由 markPub 落库后统一上报（避免重复计数）。
    if (payload && payload.correlationKey) {
      try {
        publishEventEmitter.emitPublishSuccess('youtube', 'pubExecYouTube', { correlationKey: payload.correlationKey });
      } catch (_e) { /* 统计异常绝不影响发布结果 */ }
    }
    return {
      status: 'ok',
      platformId: 'youtube',
      videoId: result.videoId,
      url: result.url,
      requestedPrivacy: payload.privacyStatus || 'private',
      actualPrivacy: result.privacyStatus || '',
      fileSize: result.fileSize,
      mimeType: result.mimeType
    };
  }

  // 失败映射
  var reason = (result && result.reason) || 'UNKNOWN';
  var note = (result && result.message) || 'YouTube 上传失败';
  var hint = result && result.hint;
  var mappedStatus = (reason === 'NOT_CONNECTED' || reason === 'YOUTUBE_REAUTH_REQUIRED' || reason === 'SCOPE_INSUFFICIENT')
    ? 'need_login'
    : 'manual';
  // 资源/元数据类失败：建议用户重新检查
  if (reason === 'VIDEO_FILE_NOT_FOUND' || reason === 'VIDEO_FILE_NOT_READABLE') mappedStatus = 'need_file';
  if (reason === 'INVALID_METADATA') mappedStatus = 'manual';

  logger.warn('[youtube-publish] failed', { reason: reason, status: result && result.status, durationMs: Date.now() - startedAt });

  var out = {
    status: mappedStatus,
    platformId: 'youtube',
    error: reason,
    note: note
  };
  if (hint) out.hint = hint;
  if (result && result.status) out.apiStatus = result.status;
  return out;
}

// =====================================================================
// v1.X: X (Twitter) 发布专用入口
// ---------------------------------------------------------------------
// 不再走 publishers.js 老 x adapter（IIFE 只是 `paste` 单纯填文本，
// 没有 React 同步校验、没有 media 上传、没有空内容检测、没有手动 Post 兜底）。
//
// 现在改走 BrowserManager + XPublisher：
//   1) phase1（登录+找编辑器）—— 打开独立 persist:platform-x 窗口
//      → 加载 https://x.com/
//      → 综合 DOM + URL + bodyMarker 检测登录
//      → 跳转 https://x.com/compose/post
//      → 找发推编辑器 [data-testid="tweetTextarea_0"]
//      → 任一阶段失败立即返回 ok:false 给 UI（不再被不存在的编辑器吞掉）
//   2) 主入口：phase2FillAndUpload →
//      → _normalizePayload：title + body 去重、tags 追加、coverUrl/last 验证合法性、
//        空 title+body 报错；tags 仅合并 state.copies[id].tags 中的项目符号
//      → fillContent(content)：React-friendly contenteditable 填充
//        (execCommand('insertText') → beforeinput/InputEvent → textContent 兜底)
//      → 上传完成后读回 editor 实际文本，前 20 字必须命中 targetPreview
//      → uploadMedia(items)：DataTransfer + File + change event（不追加本地路径到正文）
//      → 等 DOM 上 [data-testid="tweetPhoto" | "tweetVideo" | "previewCard"] 出现
//      → 永不自动 Post，最后返回 readyForManualSend=true + autoSubmitDisabled=true
//
// 输入：payload 由 renderer pubPayload 构造（含 title/intro/body/link/tags + 可选 videoAssetId）
// 输出：{ ok, status, platformId, fillResult, uploadResult, note, readyForManualSend, autoSubmitDisabled }
//   - ok=true + readyForManualSend=true → 内容已就绪，请用户在 X 窗口手动点击 Post
//   - ok=false + reason —— 由 UI 显示在火箭 progress 里
// =====================================================================
async function runXLoginPhase(payload) {
  payload = (payload && typeof payload === 'object') ? payload : {};
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：X (Twitter) 媒体上传的真实发布根。
  //   它会把视频 / 图片**上传到 X 的编辑器**（写入对方平台的草稿）⇒ 属联网发布行为，
  //   即使最终不自动点 Post，也必须先过权限闸门。
  var xGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'x', 'runXLoginPhase');
  if (!xGate.allowed) {
    logger.warn('[runXLoginPhase] 发布被权限闸门拒绝', { reason: xGate.reason, permission: xGate.permission });
    return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('x', xGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'x' });
  }
  // ---- X 专用阶段日志：基础信息 ----
  try {
    logger.info('[X] 发布任务数据已获取', {
      taskId: String(payload.taskId || '(未传)'),
      hasTitle: !!String(payload.title || '').trim(),
      hasBody: !!String(payload.body || '').trim(),
      hasLink: !!String(payload.link || '').trim(),
      tagsCount: Array.isArray(payload.tags) ? payload.tags.length : 0,
      hasVideo: !!String(payload.videoAssetId || payload.videoDataUrl || '').trim(),
      videoPresent: !!String(payload.videoAssetId || '').trim(),
      videoSkipped: !!payload.videoUploadSkipped
    });
  } catch (_e) {}

  // ---- BrowserManager 不可用 → 立刻失败 ----
  if (!browserManager) {
    logger.warn('[X] BrowserManager 未就绪', {});
    return {
      ok: false,
      status: 'manual',
      error: 'NO_BROWSER_MANAGER',
      platformId: 'x',
      autoSubmitDisabled: true,
      note: '内置浏览器框架尚未就绪。请重试或更新 Rokit。'
    };
  }

  // ---- 富化 payload：videoAssetId → videoDataUrl/Name/Mime（与 XHS 同源路径）----
  try {
    if (!payload.videoDataUrl && payload.videoAssetId) {
      _enrichXVideoPayloadForFill(payload);
    }
  } catch (_e) {
    try { logger.warn('[X] 视频富化失败（继续走正文）', { error: String(_e && _e.message || _e) }); } catch (_e2) {}
  }

  // ---- 标题/正文都不能空：直接拒绝，不让 X 看到 undefined —— v1.x 严格要求 ----
  var title = String(payload.title || '').trim();
  var body  = String(payload.body  || '').trim();
  if (!title && !body) {
    logger.warn('[X] 标题与正文均为空，不进入 phase1', {});
    return {
      ok: false,
      status: 'manual',
      error: 'EMPTY_CONTENT',
      platformId: 'x',
      autoSubmitDisabled: true,
      note: '标题和正文均为空，请到 Rokit「发布文案」步骤补充内容。'
    };
  }

  // ---- 通过 registry 拿到 XPublisher 实例 ----
  var PublisherRegistry;
  try {
    PublisherRegistry = require('./browser/PublisherRegistry');
  } catch (_e) {
    logger.warn('[X] PublisherRegistry 加载失败', { error: String(_e && _e.message || _e) });
    return {
      ok: false,
      status: 'manual',
      error: 'PUBLISHER_REGISTRY_MISSING',
      platformId: 'x',
      autoSubmitDisabled: true,
      note: '公众号发布器未注册。请重启 Rokit。'
    };
  }

  var pub;
  try {
    pub = PublisherRegistry.instantiate('x', { browserManager: browserManager });
  } catch (e) {
    logger.warn('[X] XPublisher 实例化失败', { error: String((e && e.message) || e) });
    return {
      ok: false,
      status: 'manual',
      error: 'XPUBLISHER_NEW_FAIL',
      platformId: 'x',
      autoSubmitDisabled: true,
      note: 'X 发布器实例化失败：' + String((e && e.message) || e)
    };
  }

  // ---- 串联 phase1+phase2，失败立即把 ok=false 给 UI（永远由用户手动 Post） ----
  // 注：phase1ReachCompose() 与 phase2FillAndUpload 调用紧邻在一起，便于阅读 + 通过集成测试。
  var t0 = Date.now();
  var phase1;
  try { phase1 = await pub.phase1ReachCompose(); } catch (e) { phase1 = { ok:false, stage:'home', error:'PHASE1_EXCEPTION: '+String((e&&e.message)||e), elapsedMs: Date.now()-t0 }; }
  if (!phase1 || !phase1.ok) {
    logger.warn('[X] phase1 失败', phase1 || {});
    return {
      ok: false,
      status: 'failed-prepare',
      platformId: 'x',
      autoSubmitDisabled: true,
      stage: phase1 && phase1.stage,
      error: phase1 && phase1.error,
      note: phase1 && phase1.note || ('X 编辑器未就位（stage=' + (phase1 && phase1.stage) + '），请在窗口手动完成。'),
      elapsedMs: phase1 && phase1.elapsedMs
    };
  }
  // phase1 OK 后立即接 phase2。
  var phase2;
  try { phase2 = await pub.phase2FillAndUpload(payload); }
  catch (e) { phase2 = { ok:false, error:'PHASE2_EXCEPTION: '+String((e&&e.message)||e), note:'X 填充阶段异常：'+String((e&&e.message)||e), autoSubmitDisabled:true, phase:2 }; }
  // phase2FillAndUpload 完成 → 终态返回值（永远由用户手动点击 Post，autoSubmitDisabled: true）
  var finalOk = !!(phase2 && phase2.ok);
  var _status, _note;
  if (finalOk) {
    _status = 'confirm';
    _note = 'X 正文已自动填好' + (phase2.uploadResult && phase2.uploadResult.items && phase2.uploadResult.items.length ? '，媒体已附加' : '') + '。请在 X 窗口中检查并手动点击「Post」。';
  } else {
    // 注：permission_denied / api_error 都会标 'manual'，由用户决定下一步
    _status = 'manual';
    _note = (phase2 && phase2.note) || 'X 自动填充未完成，请在窗口手动完成。';
  }
  return {
    ok: finalOk,
    // phase2FillAndUpload 完成：最终返回 status: 'confirm' + autoSubmitDisabled: true
    status: _status,
    platformId: 'x',
    readyForManualSend: !!finalOk,
    autoSubmitDisabled: true,
    phase1: { stage: phase1.stage, attempts: phase1.attempts, elapsedMs: phase1.elapsedMs },
    phase2: phase2,
    fillResult: phase2 && phase2.fillResult,
    uploadResult: phase2 && phase2.uploadResult,
    note: _note,
    elapsedMs: Date.now() - t0
  };
}

// v1.X: 富化 X 任务的视频字段（payload 已有 videoAssetId/Name/Mime → 转 dataUrl）
// 复用 _enrichXhsPayloadForFill 的思路但不共享 logger 标签 —— X 用 [X] 标签。
function _enrichXVideoPayloadForFill(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  try {
    var videoSource = global.__rokitVideoSource || require('./video-source');
    var assetId = payload.videoAssetId;
    if (!assetId || !videoSource || typeof videoSource.getInternalAsset !== 'function') return payload;
    var internal = videoSource.getInternalAsset(assetId);
    if (!internal || !internal.filePath) {
      logger.warn('[X] 视频文件不存在（未找到 assetId 对应的 filePath）', { videoAssetId: assetId });
      return payload;
    }
    if (!fs.existsSync(internal.filePath)) {
      logger.warn('[X] 视频文件不存在', { filePath: internal.filePath });
      return payload;
    }
    var stat = fs.statSync(internal.filePath);
    // v1.29：移除既有的 80MB 跳过上限（与 _enrichXhsPayloadForFill 同批移除）。
    //   原因：作品关联的**最终成品视频**通常比原始视频更大，80MB 上限会让
    //   「再次发布」时的成品视频被静默跳过（videoUploadSkipped=true）→ 平台不带视频。
    //   不新增任何其它大小限制或预先拦截；读取 / base64 / 上传链路完全保持原样。
    var buf = fs.readFileSync(internal.filePath);
    var mime = payload.videoMime || (internal.mimeType) || 'video/mp4';
    var base64 = Buffer.from(buf).toString('base64');
    payload.videoDataUrl = 'data:' + mime + ';base64,' + base64;
    payload.videoUploadSkipped = false;
    logger.info('[X] 视频文件读取完成', { size: stat.size, mime: mime });
  } catch (e) {
    logger.warn('[X] 视频文件读取失败', { error: String((e && e.message) || e) });
  }
  return payload;
}

/**
 * v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：联网发布权限闸门封装。
 *
 * 统一入口：所有真正执行联网发布的路径都**必须**先调用它。
 * 闸门内部（electron/publish-permission.js）负责：
 *   登录状态检查 → Access Token 过期则刷新（single-flight）→ 向服务端校验该平台权限
 *   → 服务端不可验证时**拒绝**（绝不放行）→ 通过则写短期缓存
 *
 * @param {string} platformId 平台 id（github / youtube / wechat / x / …）
 * @param {string} [source]   调用来源，仅用于日志与审计
 * @returns {Promise<{allowed:boolean, reason:string, permission:string, message:string}>}
 */
async function _publishPermissionGate(platformId, source) {
  // 闸门逻辑集中在 electron/publish-permission.js；
  // 这里经由 globalThis 桥接调用，使「被源码提取出来单独执行」的发布函数
  // 也能拿到闸门（那种上下文没有 require，也没有 main.js 作用域变量）。
  return globalThis.__rokitPublishGate(platformId, source);
}

/**
 * v1.31：把闸门拒绝结果转换成各发布入口**一致**的返回结构。
 *
 * 不同发布路径原本的返回结构不同（pubExec 用 status/error/note，
 * 微信 API 路径用 ok/error）⇒ 统一成「都带 status:'denied' + error + note」，
 * 这样 Renderer 只需按 `status === 'denied'` 判断，不必逐路径适配。
 */
function _publishDeniedResult(platformId, gate) {
  var note = (gate && gate.message) || '发布权限验证未通过，已阻止联网发布。';
  return {
    status: 'denied',
    ok: false,
    error: (gate && gate.reason) || 'PUBLISH_PERMISSION_DENIED',
    permission: (gate && gate.permission) || '',
    note: note,
    // detail 字段：GitHub 系发布入口在失败分支展示 error + detail，
    //   这里把人类可读原因放进去，保证各入口都能把原因展示给用户。
    detail: note,
    platformId: platformId,
    platformLabel: (gate && gate.platformLabel) || platformId
  };
}

async function pubExec(platformId, stage, payload) {
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：联网发布前置权限闸门。
  //   必须在**任何**平台动作（导航 / 填表 / 提交）之前完成验证 ——
  //   否则「打开平台发布页」这一步就已经构成对外请求，验证就晚了。
  //   权限判定完全在 Main 内完成，Renderer 无权参与。
  var gate = await (function (_pg, _pPlatform, _pSource) {
    if (typeof _pg !== 'function') {
      return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
               permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
    }
    return _pg(_pPlatform, _pSource);
  })(globalThis.__rokitPublishGate, platformId, 'pubExec:' + stage);
  if (!gate.allowed) {
    logger.warn('[pubExec] 发布被权限闸门拒绝', {
      platformId: platformId,
      stage: stage,
      reason: gate.reason,
      permission: gate.permission
    });
    return _publishDeniedResult(platformId, gate);
  }

  // v1.6：YouTube 走 API 上传，不开 BrowserWindow
  if (platformId === 'youtube') {
    return pubExecYouTube(payload || {});
  }
  // v1.1：微信公众号走官方 API 直发（wechat:draft-create / wechat:publish / wechat:publish-status），
  //   不允许走 pub:launch 打开 BrowserWindow。所有调用方应通过 _runWechatPublishFlow 走专用 IPC。
  if (platformId === 'wechat') {
    logger.warn('[pubExec] 拒绝走浏览器路径，公众号必须走 API 直发', { stage: stage });
    return {
      status: 'api_only',
      error: 'WECHAT_API_ONLY',
      note: '微信公众号必须走官方 API 直发（不允许打开内置浏览器）。请确认调用方使用 _runWechatPublishFlow 路径。',
      platformId: platformId
    };
  }
  var a = adapters[platformId];
  if (!a) return { status: 'manual', note: '该平台暂未接入自动发布' };
  var targetUrl = null;
  var win = null;
  try {
    win = ensurePubWin();
    // 拿窗口后再校验一次：ensurePubWin 返回后到下一行之间窗口也可能被销毁
    if (!isPubWinAlive(win)) {
      logger.warn('publisher window unavailable before navigation', { platformId });
      return {
        status: 'manual',
        error: 'WINDOW_UNAVAILABLE',
        note: '自动发布浏览器窗口已不可用，请重新点击「开始发射」。',
        platformId: platformId
      };
    }
    if (stage === 'fill') {
      // v3.0：小红书在 launch 之前先富化 payload：videoAssetId → videoDataUrl
      //   _enrichXhsPayloadForFill 已经在 main.js:838 定义，但前几轮没人调它，
      //   导致 a.fill(payload) 拿到的 payload.videoDataUrl 始终是 null。
      //   这里加一次调用，a.fill IIFE 内的 fetchToBlob 才有 data URL 可读。
      // v1.X：X (Twitter) 加入 videoAssetId 富化链路——jike / producthunt / xiaohongshu 仍走原主链路，
      //   但 X 已经有专用 BrowserManager 入口，所以这里只做"标记兼容"不动流程。
      // v1.29：把 **jike** 也纳入富化链路 —— publishers.js 的 jike.fill 只读
      //   payload.videoDataUrl（不读 videoAssetId），此前没有富化 → 即刻的视频永远是 null。
      //   复用既有的 _enrichXhsPayloadForFill（同一套 videoAssetId → videoDataUrl 逻辑），
      //   不新增第二套实现、不改变小红书的既有行为。
      if (platformId === 'jike' || platformId === 'producthunt' || platformId === 'xiaohongshu' || platformId === 'x') {
        try {
          if (platformId === 'xiaohongshu' || platformId === 'jike') _enrichXhsPayloadForFill(payload);
          try { logger.info('[XHS-UPLOAD] PUBEXEC-FILL 富化完成', {
            videoAssetId: (payload && payload.videoAssetId) || '',
            videoDataUrlLen: ((payload && payload.videoDataUrl) || '').length,
            videoUploadSkipped: !!(payload && payload.videoUploadSkipped),
            note: 'videoDataUrlLen > 0 表示 base64 dataUrl 已生成；否则 a.fill 会跳过自动上传并提示用户手动选文件'
          }); } catch (_e) {}
        } catch (enrichErr) {
          try { logger.warn('[XHS-UPLOAD] PUBEXEC-FILL 富化抛错（继续走 a.fill，由 IIFE 内部 fallback）', { error: String((enrichErr && enrichErr.message) || enrichErr) }); } catch (_e) {}
        }
      }
      targetUrl = (a.launch && a.launch(payload)) || null;
      if (!targetUrl) return { status: 'manual', note: '缺少发布地址（请先填写作品链接）' };
      logger.info('publisher navigation started', { platformId, url: targetUrl });

      // await #1：loadURL —— 用户可能在这一步关闭窗口
      // 加载失败交给外层 catch 处理（包含网络错误 / 加载被中断等）
      // R6 M-5：接入统一终态仲裁（await 前后同一 attempt；既有 WINDOW_DESTROYED 校验保留）
      var pubNavAttempt = startNavAttempt(win, targetUrl);
      try {
        await win.loadURL(targetUrl);
        try { settleNavAttempt(pubNavAttempt, { kind: 'promise-resolve' }); } catch (_e) {}
      } catch (navLoadErr) {
        try { settleNavAttempt(pubNavAttempt, { kind: 'promise-reject', error: String((navLoadErr && navLoadErr.message) || navLoadErr || '') }); } catch (_e) {}
        throw navLoadErr;
      }

      // 关键：await 之后必须重新校验窗口是否还活着
      if (!isPubWinAlive(win)) {
        logger.warn('publisher window destroyed during loadURL', { platformId, url: targetUrl });
        return {
          status: 'manual',
          error: 'WINDOW_DESTROYED',
          note: '自动发布浏览器窗口在加载过程中被关闭，本次未完成发布。请重新点击「开始发射」或在弹出的窗口中手动完成。',
          platformId: platformId
        };
      }

      // v3.0：所有平台（包括小红书）统一走 a.fill(payload) IIFE 路径。
      //   小红书的 a.fill()（publishers.js:xiaohongshu.fill）已完整实现：
      //     videoAssetId → videoDataUrl → DataTransfer → input.files → 等 DOM 上传完成信号。
      //   修复原因：原 "if xiaohongshu 走 CDP" 分支从未真正被触发（前几轮用户日志里
      //   完全没有 [XHS-UPLOAD] 即可证明 CDP 路径没跑）；改回统一路径后，
      //   a.fill IIFE 内部的 console.log("[XHS] ...") 会经 console-message 监听器
      //   转发到 rokit.log，最终用户能看到 [XHS] 发布页已加载 / 正在上传视频 / 视频上传完成 等关键节点。
      //   备注：_xhsUploadVideoViaCdp / _runXhsDiagnosticProbe 函数仍保留在 main.js 内
      //   （死代码），不删以便未来需要 CDP 诊断时可一键切回。
      var r1;
      try {
        if (platformId === 'xiaohongshu') {
          // [XHS-UPLOAD] 入口：a.fill(payload) IIFE 即将注入到 XHS 页面
          try {
            var _u_iife = (a.fill && typeof a.fill === 'function') ? a.fill(payload) : '';
            logger.info('[XHS-UPLOAD] PUBEXEC-FILL 进入 xiaohongshu 分支', {
              payloadTitle: (payload && payload.title) || '',
              payloadBodyLen: ((payload && payload.body) || '').length,
              videoAssetId: (payload && payload.videoAssetId) || '',
              videoDataUrlLen: ((payload && payload.videoDataUrl) || '').length,
              videoUploadSkipped: !!(payload && payload.videoUploadSkipped),
              videoName: (payload && payload.videoName) || '',
              videoMime: (payload && payload.videoMime) || '',
              fillIIFELen: _u_iife.length,
              fillIIFEPreview: _u_iife.slice(0, 120),
              note: 'IIFE 长度 > 0 表示 a.fill() 成功构造了字符串；下一步 executeJavaScript 会注入到 XHS 页面'
            });
          } catch (_e) {
            try { logger.warn('[XHS-UPLOAD] PUBEXEC-FILL 入口日志异常', { error: String(_e && _e.message || _e) }); } catch (_e2) {}
          }
        }
        // await #2：executeJavaScript —— 同样的窗口销毁风险
        r1 = await win.webContents.executeJavaScript(a.fill(payload), true);
      } catch (execErr) {
        if (isDestroyedError(execErr)) {
          logger.warn('publisher window destroyed during fill executeJavaScript', { platformId });
          return {
            status: 'manual',
            error: 'WINDOW_DESTROYED',
            note: '自动发布浏览器窗口在填表过程中被关闭，本次未完成发布。',
            platformId: platformId
          };
        }
        throw execErr;
      }
      if (platformId === 'xiaohongshu') {
        // [XHS-UPLOAD] 出口：IIFE 已返回，r1 即为 a.fill 的最后 return 对象
        try {
          logger.info('[XHS-UPLOAD] PUBEXEC-FILL xiaohongshu 分支 IIFE 返回', {
            ok: r1 ? r1.ok : null,
            found: r1 ? r1.found : null,
            pickedCount: r1 ? r1.pickedCount : null,
            elapsedMs: r1 ? r1.elapsedMs : null,
            attempts: r1 ? r1.attempts : null,
            error: (r1 && r1.error) || '',
            fileName: (r1 && r1.fileName) || '',
            domDone: (r1 && r1.domDone) || null,
            videoUploadSkipped: (r1 && r1.videoUploadSkipped) || false,
            note: 'r1 来自 a.fill 内部 IIFE 的最后 return r；ok=true 表示文件已成功注入 input.files 并等到了 DOM 完成信号'
          });
        } catch (_e) {
          try { logger.warn('[XHS-UPLOAD] PUBEXEC-FILL 出口日志异常', { error: String(_e && _e.message || _e) }); } catch (_e2) {}
        }
      }

      // 再校验一次返回值后返回
      if (!isPubWinAlive(win)) {
        return {
          status: 'manual',
          error: 'WINDOW_DESTROYED',
          note: '自动发布浏览器窗口在完成后已被关闭。',
          platformId: platformId
        };
      }
      return Object.assign({ platformId: platformId }, r1);
    } else {
      // submit 阶段
      if (!isPubWinAlive(win)) {
        return {
          status: 'manual',
          error: 'WINDOW_UNAVAILABLE',
          note: '自动发布浏览器窗口已不可用，请重新发射。',
          platformId: platformId
        };
      }
      var r2;
      try {
        r2 = await win.webContents.executeJavaScript(a.submit(payload), true);
      } catch (execErr) {
        if (isDestroyedError(execErr)) {
          logger.warn('publisher window destroyed during submit executeJavaScript', { platformId });
          return {
            status: 'manual',
            error: 'WINDOW_DESTROYED',
            note: '自动发布浏览器窗口在提交过程中被关闭，本次未完成发布。',
            platformId: platformId
          };
        }
        throw execErr;
      }
      if (!isPubWinAlive(win)) {
        return {
          status: 'manual',
          error: 'WINDOW_DESTROYED',
          note: '自动发布浏览器窗口在完成后已被关闭。',
          platformId: platformId
        };
      }
      // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：浏览器发布成功 → **不在这里**记录事件。
      //   ★ 原因：**避免重复计数**。
      //     本函数（pubExec）的返回值会被渲染层读到，渲染层据此调用 markPub(status:'ok')
      //     → markPub 落库成功后经 publish-event:report-success 上报 ⇒ 事件由 Main 创建。
      //     若这里也发一次，同一次发布会被统计**两次**（关联键不同）。
      //   ★ 因此本函数**只在渲染层不可见的场景**才发事件：
      //     调用方显式传入 correlationKey（首秀计划执行器直接调用本函数、不经渲染层）。
      if (r2 && r2.status === 'ok' && payload && payload.correlationKey) {
        try {
          publishEventEmitter.emitPublishSuccess(platformId, 'pubExec:submit', {
            correlationKey: payload.correlationKey
          });
        } catch (_e) { /* 统计异常绝不影响发布结果 */ }
      }
      return Object.assign({ platformId: platformId }, r2);
    }
  } catch (e) {
    var windowDestroyed = isDestroyedError(e);
    logger.error('publisher operation failed', {
      platformId,
      stage,
      error: String((e && e.message) || e),
      code: e && e.code,
      isWindowDestroyed: windowDestroyed,
      currentUrl: isPubWinAlive(win) ? win.webContents.getURL() : ''
    });
    // 窗口被销毁：不要 fallback 到系统浏览器（用户是主动关闭的）
    if (windowDestroyed) {
      if (pubWin === win) pubWin = null;
      return {
        status: 'manual',
        error: 'WINDOW_DESTROYED',
        note: '自动发布浏览器窗口在过程中被关闭，Rokit 已停止该次发布。请重新打开应用或再次点击「开始发射」重试。',
        platformId: platformId
      };
    }
    // 其他错误（加载失败 / 注入脚本抛错 等）：fallback 到系统浏览器
    if (stage === 'fill' && targetUrl && /^https:\/\//i.test(targetUrl)) {
      try {
        if (isPubWinAlive(win)) win.close();
        if (pubWin === win) pubWin = null;
        logger.warn('opening publisher page in system browser after embedded navigation failed', { platformId, url: targetUrl });
        shell.openExternal(targetUrl).then(() => {
          logger.info('publisher page handed off to system browser', { platformId, url: targetUrl });
        }).catch((fallbackError) => {
          logger.error('publisher system-browser fallback failed', {
            platformId,
            error: String((fallbackError && fallbackError.message) || fallbackError)
          });
        });
        return {
          status: 'manual',
          note: '内置浏览器无法加载此页面，正在系统默认浏览器打开；请手动登录并完成发布。'
        };
      } catch (fallbackError) {
        logger.error('publisher system-browser fallback failed', { platformId, error: String((fallbackError && fallbackError.message) || fallbackError) });
      }
    }
    return { status: 'manual', error: String((e && e.message) || e), platformId: platformId };
  }
}
ipcMain.handle('pub:launch', (_e, arg) => pubExec(String(arg && arg.platformId || ''), 'fill', arg && arg.payload || {}));
ipcMain.handle('pub:submit', (_e, arg) => pubExec(String(arg && arg.platformId || ''), 'submit', arg && arg.payload || {}));

// v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：渲染层上报「发布已确认成功」。
//
// ═══ 为什么需要这个通道 ═══
//   有些发布路径的**成功判定只存在于渲染层**：
//     · 浏览器自动发布（pubExec 的 fill 阶段）—— 平台页面上的 submit 脚本返回 'confirm'
//       时，需要用户在平台页面点确认，渲染层才知道最终结果；
//     · 「标记已发布」（手动确认）—— 用户在 Rokit 之外完成发布后回来标记；
//     · 半自动平台（jike / 知乎 / 掘金 / V2EX / 小红书）—— 用户在平台页面点发布后确认。
//   这些路径的 Main 侧**看不到**最终成功，因此由渲染层上报成功。
//
// ═══ 安全边界 ═══
//   · ★ 事件仍然**由 Main 创建**（本通道只是「告知」），Renderer 不能直接写队列；
//   · ★ 用户 ID **由 Main 从有效会话确定**，绝不接受渲染层提交的 userId；
//   · ★ 平台代码必须在本模块的白名单内，否则拒绝；
//   · ★ 幂等：渲染层传 pub_key 作为关联键 ⇒ 同一次发布重复上报只计一次。
//
// ★ 本通道**永不 reject**：统计故障绝不能影响发布结果或让 UI 报错。
ipcMain.handle('publish-event:report-success', (_e, payload) => {
  try {
    const p = payload || {};
    const platform = String(p.platform || '').trim().toLowerCase();
    if (!publishEventQueue.isKnownPlatform(platform)) {
      logger.warn('[publish-event:report-success] unknown platform rejected', { platform: platform });
      return { ok: false, reason: 'unknown platform' };
    }
    // ★ 关联键：优先用渲染层给的 pub_key（幂等去重），否则用一次性键。
    var corrKey = String(p.correlationKey || p.pub_key || '');
    if (!corrKey) {
      // 没有关联键 ⇒ 每次调用都是一个独立事件（一次性键）。
      corrKey = 'once:' + publishEventQueue.newEventId();
    }
    var res = publishEventEmitter.emitPublishSuccess(platform, 'renderer:report-success', {
      correlationKey: corrKey,
      succeededAt: p.succeededAt
    });
    return res;
  } catch (e) {
    // ★ 绝不让统计异常冒到渲染层。
    try { logger.warn('[publish-event:report-success] failed (ignored)', { error: String((e && e.message) || e) }); } catch (_e) {}
    return { ok: false, reason: 'exception' };
  }
});

// 诊断用：队列概览（不含任何事件内容）。
ipcMain.handle('publish-event:queue-status', () => {
  try {
    return { ok: true, queue: publishEventQueue.stats() };
  } catch (e) {
    return { ok: false, queue: { total: 0, byStatus: {} } };
  }
});
ipcMain.handle('pub:open', (_e, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    var w = ensurePubWin();
    if (!isPubWinAlive(w)) {
      logger.warn('pub:open skipped because publisher window unavailable', { url: url });
      return false;
    }
    // loadURL 失败不应抛回 renderer；只 warn 即可
    // R6 M-5：接入统一终态仲裁（既有 warn 保留）
    var pubOpenNavAttempt = startNavAttempt(w, url);
    w.loadURL(url).then(function () {
      try { settleNavAttempt(pubOpenNavAttempt, { kind: 'promise-resolve' }); } catch (_e) {}
    }).catch(function (e) {
      try { settleNavAttempt(pubOpenNavAttempt, { kind: 'promise-reject', error: String(e && e.message || e) }); } catch (_e) {}
      logger.warn('pub:open loadURL failed', { url: url, error: String(e && e.message || e) });
    });
    return true;
  }
  return false;
});

// options.waitForClose = true ⇒ 用户选定后**先等 picker 真正关闭**再 resolve。
//   picker 是 modal（parent: mainWindow），关闭时会把焦点还给 Rokit 主窗口，
//   因此「激活目标窗口」必须发生在 picker 完全关闭**之后**（任务书 §3.2）。
//   默认 false ⇒ 既有语义完全不变（AI demo 的 setDisplayMediaRequestHandler 路径不受影响）。
function chooseCaptureSource(sources, options) {
  const waitForClose = !!(options && options.waitForClose);
  return new Promise((resolve, reject) => {
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const picker = new BrowserWindow({
      width: 620,
      height: 540,
      minWidth: 560,
      minHeight: 440,
      resizable: true,
      maximizable: false,
      modal: !!parent,
      parent,
      show: false,
      center: true,
      autoHideMenuBar: true,
      title: '选择录屏来源',
      backgroundColor: '#F4F7F6',
      webPreferences: {
        preload: path.join(__dirname, 'capture-picker-preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    let settled = false;
    let pendingSource = null;
    let closeWaitTimer = null;
    const cleanup = () => ipcMain.removeListener('capture-source:selected', onSelected);
    const resolvePending = () => {
      if (closeWaitTimer) { try { clearTimeout(closeWaitTimer); } catch (_e) {} closeWaitTimer = null; }
      if (!pendingSource) return;
      const picked = pendingSource;
      pendingSource = null;
      resolve(picked);
    };
    const onSelected = (event, sourceId) => {
      if (event.sender !== picker.webContents) return;
      const source = sources.find((item) => item.id === sourceId);
      if (!source || settled) return;
      settled = true;
      cleanup();
      if (!waitForClose) {
        // 既有语义：先 resolve，后 close（AI demo 路径不变）
        resolve(source);
        if (!picker.isDestroyed()) picker.close();
        return;
      }
      // waitForClose：先关 picker，等 closed 事件再 resolve（800ms 兜底，避免极端情况挂死）
      pendingSource = source;
      if (!picker.isDestroyed()) picker.close(); else resolvePending();
      closeWaitTimer = setTimeout(resolvePending, 800);
    };
    ipcMain.on('capture-source:selected', onSelected);
    picker.on('closed', () => {
      try { settleNavAttempt(pickerNavAttempt, { kind: 'owner-retired', ownerRetired: true }); } catch (_e) {}
      cleanup();
      if (pendingSource) { resolvePending(); return; }
      if (!settled) { settled = true; resolve(null); }
    });
    // R6 M-5：接入统一终态仲裁（既有行为保留）
    var pickerNavAttempt = startNavAttempt(picker, 'file://' + path.join(__dirname, 'capture-picker.html'), undefined, 'window-local');
    attachNavEvidenceListeners(picker);
    picker.loadFile(path.join(__dirname, 'capture-picker.html')).then(() => {
      try { settleNavAttempt(pickerNavAttempt, { kind: 'promise-resolve' }); } catch (_e) {}
      if (picker.isDestroyed()) return;
      picker.webContents.send('capture-picker:sources', sources.map((source) => ({
        id: source.id,
        name: source.name,
        kind: source.id.indexOf('screen:') === 0 ? '屏幕' : '窗口',
        thumbnail: source.thumbnail.toDataURL()
      })));
      picker.show();
      picker.focus();
    }).catch((err) => {
      try { settleNavAttempt(pickerNavAttempt, { kind: 'promise-reject', error: String((err && err.message) || err || '') }); } catch (_e) {}
      cleanup();
      if (!settled) { settled = true; reject(err); }
      if (!picker.isDestroyed()) picker.close();
    });
  });
}

// ---------- 目标软件录屏（手动录屏录制用户选定的目标窗口） ----------
// 复用既有 chooseCaptureSource() 选窗 UI（capture-picker.html）。
//
// ★ v1.29（ROKIT-ROKIT-SELF-RECORDING-001）：**取消对 Rokit 自身窗口的排除** ——
//   用户可以选择 Rokit 自身作为录制目标，正常录制 Rokit 的软件界面。
//   因此这里**不再**排除 Rokit 自有窗口，也**不再**按标题 /rokit/i 过滤
//   （后者会误伤其它软件，例如记事本打开的文件名含 Rokit）。
//
//   仍然保留的唯一排除：**录屏控制条窗口**（标题 `Recorder Controls`）。
//   原因：控制条是悬浮在桌面上的置顶小窗，选它当录制目标会把控制条自己录进画面，
//   而且它 alwaysOnTop 会挡住被录内容 —— 录出来必然不可用。
//
//   其它无效窗口的过滤（已销毁 / 不可见 / 无法捕获）由 desktopCapturer 自身负责：
//   getSources 只返回当前可捕获的窗口，本函数不再自行猜测。

// 把 desktopCapturer 的原始窗口源过滤成「可录制的目标窗口」候选。
// ★ 不再排除 Rokit 自有窗口（用户可以选择 Rokit 自身录制）。
// ★ 仅排除录屏控制条窗口（避免把控制条录进画面 / 置顶遮挡内容）。
//
// 注：控制条标题常量定义在**函数内部**，使本函数自包含（便于按函数块抽取做单元测试）。
function listTargetCaptureSources(rawSources) {
  // 录屏控制条窗口的标题（与 electron/recorder-controls.js 的 CONTROLS_TITLE 一致）
  const RECORDER_CONTROLS_TITLE = 'Recorder Controls';
  const list = Array.isArray(rawSources) ? rawSources : [];
  return list.filter(function (source) {
    if (!source || !source.id) return false;
    const id = String(source.id);
    // 只录窗口，不录屏幕（保持 v1.20 既有约束）
    if (id.indexOf('screen:') === 0) return false;
    // 录屏控制条窗口：悬浮置顶小窗，选它会把控制条录进画面 ⇒ 排除
    const name = String(source.name || '');
    if (name === RECORDER_CONTROLS_TITLE) return false;
    return true;
  });
}

// 弹出既有选择器让用户选定目标窗口；返回明确的 ok / error，绝不回退到任何默认窗口。
async function chooseTargetCaptureSource() {
  let raw = [];
  try {
    // 只取 window（不取 screen）；必须带 thumbnailSize（chooseCaptureSource 要用 thumbnail）
    raw = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 240, height: 160 }
    });
  } catch (err) {
    try { logger.warn('capture:choose-target-source getSources failed', { error: String((err && err.message) || err) }); } catch (_e) {}
    return { ok: false, error: 'list-sources-failed' };
  }
  const candidates = listTargetCaptureSources(raw);
  if (!candidates.length) {
    try { logger.warn('capture:choose-target-source found no target window'); } catch (_e) {}
    return { ok: false, error: 'no-target-window' };
  }
  let picked = null;
  try {
    // waitForClose：等 picker 完全关闭后再继续 —— picker 是 modal，
    // 关闭时会把焦点还给 Rokit 主窗口，激活目标窗口必须发生在它之后（任务书 §3.2）
    picked = await chooseCaptureSource(candidates, { waitForClose: true });
  } catch (err) {
    try { logger.warn('capture:choose-target-source picker failed', { error: String((err && err.message) || err) }); } catch (_e) {}
    return { ok: false, error: 'picker-failed' };
  }
  if (!picked || !picked.id) return { ok: false, error: 'cancelled' };
  // ★ v1.29：picked 必须来自**候选列表**（chooseCaptureSource 只从传入数组里 find）。
  //   候选现在**包含 Rokit 自身窗口**（用户可以选择 Rokit 自身录制），
  //   但**排除了录屏控制条**（悬浮置顶小窗，录进去画面不可用）。
  const pickedId = String(picked.id);
  if (!candidates.some(function (s) { return !!s && s.id === pickedId; })) {
    try { logger.warn('capture:choose-target-source picked source not in filtered candidates', { id: pickedId }); } catch (_e) {}
    return { ok: false, error: 'activate-failed', errorMsg: '目标窗口不在可录制候选中（疑似录屏控制条窗口），录制未开始。' };
  }
  // 激活目标窗口（PowerShell + Win32；模块内部还会再校验一次"不是录屏控制条窗口"）
  let activate = null;
  try {
    // 传入窗口名：激活模块据此精确识别录屏控制条（标题唯一且稳定）
    activate = await targetWindowActivate.activateTargetWindow(pickedId, { sourceName: String(picked.name || '') });
  } catch (err) {
    try { logger.warn('capture:choose-target-source activate threw', { error: String((err && err.message) || err) }); } catch (_e) {}
    activate = { ok: false, activated: false, error: 'activate-failed', errorMsg: '激活目标窗口异常' };
  }
  if (!activate || !activate.ok) {
    const code = (activate && activate.error) || 'activate-failed';
    const reason = (activate && activate.errorMsg) || '';
    const name = String(picked.name || '');
    let msg;
    if (code === 'invalid-source-id') {
      msg = '目标窗口标识无效，录制未开始。';
    } else if (code === 'unsupported-platform') {
      msg = '当前系统不支持自动切换窗口，录制未开始。';
    } else {
      msg = '无法把目标窗口「' + name + '」切换到前台，录制未开始。' + (reason ? '（' + reason + '）' : '');
    }
    try { logger.warn('capture:choose-target-source activate failed', { id: pickedId, code: code, reason: reason }); } catch (_e) {}
    return { ok: false, error: code, errorMsg: msg };
  }
  try { logger.info('capture target source selected', { source: String(picked.name || ''), activated: true }); } catch (_e) {}
  return { ok: true, source: { id: pickedId, name: String(picked.name || '') } };
}

// 目标窗口是否仍然存在（轻量探测：不取缩略图，供录制守卫每 1.5s 轮询）。
async function isCaptureSourceAlive(sourceId) {
  const id = (typeof sourceId === 'string') ? sourceId.trim() : '';
  if (!id) return { ok: false, error: 'no-source-id' };
  try {
    const sources = await desktopCapturer.getSources({ types: ['window'] });
    const alive = (sources || []).some(function (s) { return !!s && s.id === id; });
    return { ok: true, alive: alive };
  } catch (err) {
    try { logger.warn('capture:source-alive probe failed', { error: String((err && err.message) || err) }); } catch (_e) {}
    return { ok: false, error: 'list-sources-failed' };
  }
}

ipcMain.handle('capture:choose-target-source', async function () {
  return await chooseTargetCaptureSource();
});

ipcMain.handle('capture:source-alive', async function (_e, arg) {
  return await isCaptureSourceAlive(arg && arg.sourceId);
});

app.whenReady().then(() => {
  // 启动时清除上次会话遗留的 AI 生成语音文件
  //   （意外中断 / 崩溃后没走到 before-quit 的残留）。
  //   只清 AI 生成物，用户原始音源（voice-profiles/）不动；失败静默。
  try {
    if (aiVoiceCleanup && typeof aiVoiceCleanup.cleanupAiVoiceFiles === 'function') {
      var _startupCleanup = aiVoiceCleanup.cleanupAiVoiceFiles();
      try { logger.info('[ai-voice] startup cleanup', { removed: _startupCleanup.removedCount }); } catch (_e) {}
    }
  } catch (_e) {}
  // v1.20.3：初始化声音档案存储（需要 userData 路径，依赖 app.getPath）
  try {
    const vpInit = voiceProfiles.init(app);
    try { logger.info('[voice-profiles] init', vpInit || {}); } catch (_e) {}
  } catch (_e) {
    try { logger.warn('[voice-profiles] init failed', { error: String((_e && _e.message) || _e) }); } catch (__) {}
  }
  // 挂载 voice:* IPC（list / saveVersion / deleteVersion / deleteProfile / readAudioBuffer）
  try {
    if (typeof voiceProfiles.attachIpc === 'function') {
      voiceProfiles.attachIpc(ipcMain, { logger: logger });
    }
  } catch (_e) {
    try { logger.warn('[voice-profiles] attachIpc failed', { error: String((_e && _e.message) || _e) }); } catch (__) {}
  }
  // AI 生成语音清除 IPC：作品完成时由 renderer 调用（只清 AI 生成物，不动用户原始音源）
  try {
    ipcMain.handle('ai-voice:cleanup', function () {
      try {
        var r = aiVoiceCleanup.cleanupAiVoiceFiles();
        try { logger.info('[ai-voice] cleanup', { removed: r.removedCount, failed: r.failed.length }); } catch (_e) {}
        return { ok: true, removedCount: r.removedCount, failedCount: r.failed.length };
      } catch (e) {
        // 清除失败绝不影响作品完成状态
        try { logger.warn('[ai-voice] cleanup failed', { error: String((e && e.message) || e) }); } catch (__) {}
        return { ok: false, error: String((e && e.message) || e) };
      }
    });
  } catch (_e) {
    try { logger.warn('[ai-voice] cleanup IPC failed', { error: String((_e && _e.message) || _e) }); } catch (__) {}
  }
  // 临时成品视频清除 IPC：作品流程最终完成后由 renderer 调用
  //   · 只清 <userData>/temp/videos/final/ 下的 final-*.mp4；
  //   · 删除资格**完全**由 store.assessFinalVideoCleanup() 判定
  //     （已是作品最新视频 / 被未完成计划引用 / 引用关系无法确认 → 一律保留）；
  //   · 绝不触碰 work-videos/、saved-videos/、videos/、voice-profiles/。
  //   清除失败绝不影响作品完成状态。
  //
  // ★ 后台低优先级执行：用 setImmediate 把实际清理推迟到**下一次事件循环**，
  //   让本次 IPC 立即返回 —— 文件扫描与删除都不占用调用方（渲染层 UI）的时间。
  try {
    ipcMain.handle('video-temp:cleanup', function (_e, protectPath) {
      return new Promise(function (resolve) {
        setImmediate(function () {
          try {
            if (!videoTempCleanup || typeof videoTempCleanup.cleanupTempFinalVideos !== 'function') {
              resolve({ ok: false, error: 'cleanup-unavailable' });
              return;
            }
            var r = videoTempCleanup.cleanupTempFinalVideos(store, {
              // 白名单判定与 resolveFinalVideoFile 同口径：只有受管成品目录里的文件才可能被删
              isManaged: function (filePath) { return isInsideFinalVideoDir(filePath); },
              // 当前会话仍在使用的成品视频 → 一律保留（同一会话内再次发布要用）
              //   ★ 只加入**有效的非空路径**：空串会被 path.resolve('') 规范化成 cwd，
              //     误当成一个真实路径写进保护集合（语义错误）。
              protectPaths: (String(protectPath || '').trim()) ? [String(protectPath)] : []
            });
            try { logger.info('[video-temp] cleanup', { removed: r.removedCount, skipped: r.skipped.length, failed: r.failed.length }); } catch (_e) {}
            resolve({
              ok: r.ok !== false,
              removedCount: r.removedCount,
              skippedCount: r.skipped.length,
              failedCount: r.failed.length,
              // ★ P0-3：跳过原因**可观测** —— 逐条透传 { path, reason }，
              //   让用户侧能看到「为什么这个文件没被清理」（引用来源不完整 / 仍在使用…）。
              skippedReasons: Array.isArray(r.skippedDetails) ? r.skippedDetails : []
            });          } catch (e) {
            try { logger.warn('[video-temp] cleanup failed', { error: String((e && e.message) || e) }); } catch (__) {}
            resolve({ ok: false, error: String((e && e.message) || e) });
          }
        });
      });
    });
  } catch (_e) {
    try { logger.warn('[video-temp] cleanup IPC failed', { error: String((_e && _e.message) || _e) }); } catch (__) {}
  }
  // 视频缓存管理 IPC（设置页手动清理）：三个窄范围通道
  //   · video-cache:scan         —— 不接受任何路径参数；只返回两个固定分组的结果与一次性 token
  //   · video-cache:open-folder  —— 只接受 'recorder' | 'final'，映射到固定目录后用 shell.openPath 打开
  //   · video-cache:purge        —— 只接受 { tokens: string[], protectPath?, dryRun? }
  //   ★ 绝不接受渲染层传入的任意绝对路径 / 文件名 / 目录 / sidecar 路径；
  //     删除目标一律由主进程根据 token 反查并重新执行全部安全校验。
  try {
    // 只回传错误码：绝不把可能含绝对路径的原始 err.message 送到渲染层
    //   （Node 的 fs 错误消息形如 "ENOENT: no such file or directory, scandir 'C:\\...'")
    const videoCacheErrCode = function (err) {
      if (!err) return 'unknown-error';
      const c = String((err && err.code) || '').trim();
      if (c) return c;
      const n = String((err && err.name) || '').trim();
      if (n && n !== 'Error') return n;
      return 'unknown-error';
    };
    // protectPath 只允许落在 final 白名单根目录内，否则一律忽略
    //   （它只能**增加**保护，不能放松任何白名单边界）
    const videoCacheProtectPath = function (raw) {
      const s = (typeof raw === 'string') ? raw.trim() : '';
      if (!s) return '';
      try {
        const abs = path.resolve(s);
        const root = path.resolve(paths.getDataPathUnder(paths.getUserDataRoot(app), paths.RELATIVE_DIRS.tempFinalVideos));
        const rel = path.relative(root, abs);
        if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return '';
        return abs;
      } catch (_e) {
        return '';
      }
    };

    ipcMain.handle('video-cache:scan', function () {
      // 无参数：即使渲染层传了任何内容也一律忽略
      try {
        const svc = getVideoCacheService();
        return svc.scan({});
      } catch (e) {
        try { logger.warn('[video-cache] scan failed', { error: videoCacheErrCode(e) }); } catch (__) {}
        // 扫描失败必须明确报告，绝不伪装成"空目录"
        return { ok: false, error: videoCacheErrCode(e), groups: null };
      }
    });
    ipcMain.handle('video-cache:open-folder', async function (_e, payload) {
      // 只接受 'recorder' | 'final'，其余一律拒绝（不进模块）
      const group = (payload && typeof payload.group === 'string') ? payload.group.trim() : '';
      if (group !== 'recorder' && group !== 'final') {
        return { ok: false, group: group, error: 'invalid-group' };
      }
      try {
        const svc = getVideoCacheService();
        const r = await svc.openFolder(group);
        try { logger.info('[video-cache] open-folder', { group: group, ok: r.ok === true }); } catch (_e) {}
        return r;
      } catch (e) {
        try { logger.warn('[video-cache] open-folder failed', { group: group, error: videoCacheErrCode(e) }); } catch (__) {}
        return { ok: false, group: group, error: videoCacheErrCode(e) };
      }
    });
    ipcMain.handle('video-cache:purge', function (_e, payload) {
      const p = (payload && typeof payload === 'object') ? payload : {};
      const tokens = Array.isArray(p.tokens) ? p.tokens : null;
      if (!tokens) {
        return { ok: false, error: 'invalid-tokens', removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0, items: [] };
      }
      // 数量上限：渲染层无法指定路径，单次提交的 token 数必须有上限
      if (tokens.length > videoCacheCleanup.MAX_PURGE_TOKENS) {
        try { logger.warn('[video-cache] purge rejected', { reason: 'too-many-tokens', count: tokens.length }); } catch (__) {}
        return { ok: false, error: 'too-many-tokens', removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0, items: [] };
      }
      try {
        const svc = getVideoCacheService();
        const r = svc.purge({
          tokens: tokens,
          // protectPath 只是"当前会话成品"这一层额外保护，
          //   不能改变任何白名单边界（主进程仍会重新做完整路径与身份校验）
          protectPath: videoCacheProtectPath(p.protectPath),
          dryRun: p.dryRun === true
        });
        try { logger.info('[video-cache] purge', { removed: r.removedCount, skipped: r.skippedCount, failed: r.failedCount }); } catch (_e) {}
        return r;
      } catch (e) {
        try { logger.warn('[video-cache] purge failed', { error: videoCacheErrCode(e) }); } catch (__) {}
        return {
          ok: false, error: videoCacheErrCode(e),
          removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0, items: []
        };
      }
    });
  } catch (_e) {
    try { logger.warn('[video-cache] IPC registration failed', { error: String((_e && _e.message) || _e) }); } catch (__) {}
  }
  // 手动清理 IPC（设置页 · 用户主动保存的视频）：三个窄范围通道
  //   · scan        —— 无参数；只返回两个固定分组的结果与一次性 token
  //   · open-folder —— 只接受 'savedVideos' | 'retainedVideos'
  //   · purge       —— 只接受 { tokens: string[] }
  //   ★ 绝不接受渲染层传入的任意绝对路径 / 文件名 / 目录 / sidecar 路径；
  //     删除目标一律由主进程根据 token 反查并重新执行全部安全校验。
  try {
    // 只回传错误码：绝不把可能含绝对路径的原始 err.message 送到渲染层
    const manualCleanupErrCode = function (err) {
      if (!err) return 'unknown-error';
      const c = String((err && err.code) || '').trim();
      if (c) return c;
      const n = String((err && err.name) || '').trim();
      if (n && n !== 'Error') return n;
      return 'unknown-error';
    };
    // savedVideo: 标记写入通道（唯一写入点 = caption:save-final 复制成功之后）
    try {
      const vs = require('./video-source');
      if (vs && typeof vs.setSavedVideoMarkerWriter === 'function') {
        vs.setSavedVideoMarkerWriter(function (absPath, stat) {
          if (!store) {
            const e = new Error('store-unavailable');
            e.code = 'ROKIT_STORE_UNAVAILABLE';
            throw e;
          }
          return store.markSavedVideo(absPath, stat);
        });
      }
    } catch (_e) {
      try { logger.warn('[manual-cleanup] marker writer injection failed', { error: manualCleanupErrCode(_e) }); } catch (__) {}
    }

    ipcMain.handle('manual-cleanup:scan', function () {
      // 无参数：即使渲染层传了任何内容也一律忽略
      try {
        return getManualCleanupService().scan({});
      } catch (e) {
        try { logger.warn('[manual-cleanup] scan failed', { error: manualCleanupErrCode(e) }); } catch (__) {}
        // 扫描失败必须明确报告，绝不伪装成"空目录"
        return { ok: false, error: manualCleanupErrCode(e), groups: null };
      }
    });
    ipcMain.handle('manual-cleanup:open-folder', async function (_e, payload) {
      const group = (payload && typeof payload.group === 'string') ? payload.group.trim() : '';
      if (group !== 'savedVideos' && group !== 'retainedVideos') {
        return { ok: false, group: group, error: 'invalid-group' };
      }
      try {
        const r = await getManualCleanupService().openFolder(group);
        try { logger.info('[manual-cleanup] open-folder', { group: group, ok: r.ok === true }); } catch (_e) {}
        return r;
      } catch (e) {
        try { logger.warn('[manual-cleanup] open-folder failed', { group: group, error: manualCleanupErrCode(e) }); } catch (__) {}
        return { ok: false, group: group, error: manualCleanupErrCode(e) };
      }
    });
    ipcMain.handle('manual-cleanup:purge', function (_e, payload) {
      const p = (payload && typeof payload === 'object') ? payload : {};
      const tokens = Array.isArray(p.tokens) ? p.tokens : null;
      if (!tokens) {
        return { ok: false, error: 'invalid-tokens', removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0, items: [] };
      }
      if (tokens.length > require('./manual-video-cleanup').MAX_PURGE_TOKENS) {
        try { logger.warn('[manual-cleanup] purge rejected', { reason: 'too-many-tokens', count: tokens.length }); } catch (__) {}
        return { ok: false, error: 'too-many-tokens', removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0, items: [] };
      }
      try {
        const r = getManualCleanupService().purge({ tokens: tokens });
        try { logger.info('[manual-cleanup] purge', { removed: r.removedCount, skipped: r.skippedCount, failed: r.failedCount }); } catch (_e) {}
        return r;
      } catch (e) {
        try { logger.warn('[manual-cleanup] purge failed', { error: manualCleanupErrCode(e) }); } catch (__) {}
        return {
          ok: false, error: manualCleanupErrCode(e),
          removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0, items: []
        };
      }
    });
  } catch (_e) {
    try { logger.warn('[manual-cleanup] IPC registration failed', { error: String((_e && _e.message) || _e) }); } catch (__) {}
  }
  // v1.20.6：挂载 voice-engine:* IPC（listEngines / probe / testGenerate / getDefaults）
  try {
    if (typeof voiceEngine !== 'undefined' && voiceEngine && !global.__voiceEngineIpcAttached) {
      var _ipc = require('electron').ipcMain;
      // Phase 1：旧 XTTS 生成入口经 LegacyVoiceBridge → LocalXttsProvider → voice-engine.js，
      // 返回结构、错误语义与 25MB 限制保持与旧实现一致。
      const legacyVoiceBridge = require('./voice/workflows/legacy-bridge').createLegacyVoiceBridge({ voiceEngine: voiceEngine });
      // Phase 2B：在线语音服务（Qwen TTS）。配置文件仅保存非敏感参数与凭据绑定；
      //   API Key 仅经 credentials.js 存于主进程凭据后端，不返回 renderer、不写入日志。
      var _onlineTtsService = null;
      function _getOnlineTtsService() {
        if (_onlineTtsService) return _onlineTtsService;
        // Late-bound wrapper: the AI credential service is initialized after
        // this accessor is created, so resolve the current instance per call
        // instead of capturing a possibly-null value at construction.
        var aiCredentialsBridge = {
          get available() { return !!(aiCredentialService && aiCredentialService.available); },
          consumerStatus: function (input, context) {
            if (!aiCredentialService || typeof aiCredentialService.consumerStatus !== 'function') {
              return { ok: false, blocking: true, reasonCode: 'credential_service_unavailable', dimensions: null };
            }
            return aiCredentialService.consumerStatus(input, context);
          },
          preview: function (input) {
            if (!aiCredentialService || typeof aiCredentialService.preview !== 'function') {
              return { ok: false, reasonCode: 'credential_service_unavailable' };
            }
            return aiCredentialService.preview(input);
          },
          resolveForUse: function (input) {
            if (!aiCredentialService || typeof aiCredentialService.resolveForUse !== 'function') {
              return Promise.resolve({ ok: false, reasonCode: 'credential_service_unavailable' });
            }
            return aiCredentialService.resolveForUse(input);
          },
          acquireLegacyLock: function (key, opts) {
            if (!aiCredentialService || typeof aiCredentialService.acquireLegacyLock !== 'function') {
              return Promise.resolve({ ok: false, reasonCode: 'legacy_lock_unavailable' });
            }
            return aiCredentialService.acquireLegacyLock(key, opts);
          },
          legacyAudit: function (event) {
            try {
              if (aiCredentialService && typeof aiCredentialService.legacyAudit === 'function') {
                aiCredentialService.legacyAudit(event);
              }
            } catch (_e) { /* audit must not break credential handling */ }
          }
        };
        _onlineTtsService = require('./voice/online-tts-service').createOnlineTtsService({
          userDataDir: app.getPath('userData'),
          aiCredentials: aiCredentialsBridge
        });
        return _onlineTtsService;
      }
      onlineTtsServiceAccessor = _getOnlineTtsService;
      // P2-3（N-3）：主进程在线语音凭据操作状态管理器（唯一权威）。
      //   · 仅持久化非敏感操作元数据（settings_kv: voiceOnlineOperations），绝不含密钥明文；
      //   · 凭据创建仍走 AI Credential Registry / Coordinator / Resolver / Lease / pending-match；
      //   · 不建立第二套 Registry，不绕过 revoke/delete 安全门禁。
      var _onlineVoiceOpManager = null;
      function _readVoiceOnlineOpsRaw() {
        try {
          if (!store || typeof store.getSettingKv !== 'function') return null;
          var raw = store.getSettingKv('voiceOnlineOperations');
          if (!raw) return null;
          return JSON.parse(raw);
        } catch (_e) { return null; }
      }
      function _getOnlineVoiceOpManager() {
        if (_onlineVoiceOpManager) return _onlineVoiceOpManager;
        var opMod = require('./voice/online-voice-operation');
        var opStoreMod = require('./voice/online-voice-operation-storage');
        var catalog = require('./ai/capability-catalog');
        var crypto = require('crypto');
        _onlineVoiceOpManager = opMod.createOnlineVoiceOperationManager({
          // Repair 005 / P0-3：共享存储适配器提供原子操作级 CAS（SQLite 事务内校验 revision）。
          storage: opStoreMod.createOnlineVoiceOperationStorage({ getStore: function () { return store; } }),
          getRegistry: function () { return aiCredentialService && aiCredentialService.registry ? aiCredentialService.registry : null; },
          getService: function () { return aiCredentialService || null; },
          getCapability: function (capId) { return catalog.getCapability(capId); },
          getProviderInfo: function (pid) {
            // B-04/B-05：从真实能力目录 / Provider 描述符推导（含 legacy-compat 信息）。
            try {
              var svc = _getOnlineTtsService();
              if (svc && typeof svc.getProviderCapabilityInfo === 'function') {
                return svc.getProviderCapabilityInfo(pid);
              }
            } catch (_e) {}
            return null;
          },
          newId: function (prefix) { return String(prefix || 'id_') + crypto.randomBytes(12).toString('hex'); }
        });
        return _onlineVoiceOpManager;
      }
      // Repair 005 / P0-2：启动恢复扫描接入真实应用启动生命周期（app.whenReady 内 AI 凭据初始化后调用）。
      onlineVoicePendingReplaceRecovery = function () {
        try {
          var mgr = _getOnlineVoiceOpManager();
          if (!mgr || typeof mgr.recoverPendingReplacements !== 'function') {
            return Promise.resolve({ ok: false, reasonCode: 'recover_scan_unavailable', errorCode: 'recover_scan_unavailable', retryable: true, readFailed: true, scanned: 0, recovered: 0, pending: 0, results: [] });
          }
          return Promise.resolve(mgr.recoverPendingReplacements()).then(function (res) {
            try {
              logger.info('[online-voice] pending replace recoveries scanned', {
                ok: !!(res && res.ok),
                scanned: (res && res.scanned) || 0,
                recovered: (res && res.recovered) || 0,
                pending: (res && res.pending) || 0,
                failed: (res && res.failed) || 0
              });
            } catch (_e) {}
            return res;
          }, function (e) {
            try { logger.warn('[online-voice] pending replace recovery failed', { error: String((e && e.message) || e) }); } catch (_e) {}
            return { ok: false, reasonCode: 'recover_scan_failed', errorCode: 'recover_scan_failed', retryable: true, readFailed: true, scanned: 0, recovered: 0, pending: 0, results: [] };
          });
        } catch (e) {
          try { logger.warn('[online-voice] pending replace recovery unavailable', { error: String((e && e.message) || e) }); } catch (_e) {}
          return Promise.resolve({ ok: false, reasonCode: 'recover_scan_failed', errorCode: 'recover_scan_failed', retryable: true, readFailed: true, scanned: 0, recovered: 0, pending: 0, results: [] });
        }
      };
      var _ONLINE_SAVE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
      // Repair 009 / N-A：所有 voice-online:* IPC 入口统一校验可信发送方与主进程启动门禁。
      //   · 门禁唯一可信来源是主进程 startupRecoveryGate，绝不采信 Renderer 声明；
      //   · ready 全部放行；degraded 仅放行只读通道与原设计明确授权的安全恢复通道；
      //   · failed / pending / 非法或缺失 gate 一律拒绝；guard 异常一律 fail-closed；
      //   · 诊断与显式批量重试通道由启动恢复控制器自行校验可信发送方与 gate（保持其语义）。
      var _onlineRawIpc = _ipc;
      var _onlineIpcReadChannels = {
        'voice-online:list': true,
        'voice-online:qwen-status': true,
        'voice-online:qwen-config': true,
        'voice-online:minimax-status': true,
        'voice-online:minimax-config': true,
        'voice-online:provider-status': true,
        'voice-online:provider-config': true,
        'voice-online:voices-list': true,
        'voice-online:credential-get': true,
        'voice-online:credential-list': true
      };
      var _onlineIpcRecoveryChannels = {
        'voice-online:credential-recover-replace': true,
        'voice-online:credential-reconcile': true
      };
      var _onlineIpcExemptChannels = {
        'voice-online:startup-recovery-diagnostic': true,
        'voice-online:credential-recover-pending': true
      };
      function _onlineTrustedIpcSender(event) {
        try {
          return !!(event && event.sender && mainWindow && !mainWindow.isDestroyed() &&
            event.sender === mainWindow.webContents);
        } catch (_e) { return false; }
      }
      function _onlineStartupGateValue() {
        try {
          if (typeof startupRecoveryGate === 'undefined') return 'invalid';
          var g = startupRecoveryGate;
          if (g === 'ready' || g === 'degraded' || g === 'failed' || g === 'pending') return g;
          return 'invalid';
        } catch (_e) { return 'invalid'; }
      }
      function _onlineIpcChannelCategory(channel) {
        if (_onlineIpcReadChannels[channel]) return 'read';
        if (_onlineIpcRecoveryChannels[channel]) return 'recovery';
        return 'write';
      }
      function _onlineStartupGateDecision(channel) {
        var gate = _onlineStartupGateValue();
        var cat = _onlineIpcChannelCategory(channel);
        if (gate === 'ready') return { ok: true };
        if (gate === 'degraded') {
          if (cat === 'read' || cat === 'recovery') return { ok: true };
          return { ok: false, reasonCode: 'startup_recovery_degraded', errorCode: 'startup_recovery_degraded' };
        }
        if (gate === 'failed') return { ok: false, reasonCode: 'startup_recovery_failed', errorCode: 'startup_recovery_failed' };
        if (gate === 'pending') return { ok: false, reasonCode: 'startup_recovery_pending', errorCode: 'startup_recovery_pending' };
        return { ok: false, reasonCode: 'startup_recovery_gate_invalid', errorCode: 'startup_recovery_gate_invalid' };
      }
      function _onlineIpcGuard(event, channel) {
        try {
          if (!_onlineTrustedIpcSender(event)) {
            return { ok: false, reasonCode: 'unauthorized_sender', errorCode: 'unauthorized_sender', rejected: true };
          }
          var d = _onlineStartupGateDecision(channel);
          if (d && d.ok === true) return { ok: true };
          var code = (d && (d.reasonCode || d.errorCode)) || 'startup_recovery_gate_invalid';
          return { ok: false, reasonCode: code, errorCode: code, rejected: true };
        } catch (_e) {
          return { ok: false, reasonCode: 'startup_recovery_gate_invalid', errorCode: 'startup_recovery_gate_invalid', rejected: true };
        }
      }
      _ipc = {
        handle: function (name, fn) {
          try {
            if (typeof name !== 'string' || name.indexOf('voice-online:') !== 0 || _onlineIpcExemptChannels[name]) {
              return _onlineRawIpc.handle(name, fn);
            }
            return _onlineRawIpc.handle(name, function (event, payload) {
              var guard = _onlineIpcGuard(event, name);
              if (!guard || guard.ok !== true) return guard;
              return fn.apply(this, arguments);
            });
          } catch (_e) {
            // 包装/注册失败必须 fail-closed：不得裸放行。
            try {
              return _onlineRawIpc.handle(name, function () {
                return { ok: false, reasonCode: 'startup_recovery_gate_invalid', errorCode: 'startup_recovery_gate_invalid', rejected: true };
              });
            } catch (__e) { return undefined; }
          }
        }
      };
      // A-07：同一 operationId 的保存流程（validate → callSave → markSaved/markFailed）串行化；
      //   不同 operationId 互不阻塞；异常/reject 也必须释放锁。
      var _onlineSaveLocks = new Map();
      function _onlineSaveOperationKey(payload) {
        if (!_onlinePlainObj(payload)) return '';
        var raw = payload.operationId;
        if (typeof raw !== 'string') return '';
        var key = raw.trim();
        return (key && _ONLINE_SAVE_ID_RE.test(key)) ? key : '';
      }
      function _runWithOnlineSaveLock(key, task) {
        if (!key) return Promise.resolve().then(function () { return task(); });
        // Repair 004 / P0-3：优先使用主进程 operation 管理器提供的统一 operation 级锁，
        // 让保存（validate→callSave→markSaved/markFailed）与 terminate/replace/create/
        // 恢复共享同一串行序列；manager 不可用（旧测试替身）时退回本地锁。
        var mgr = null;
        try { mgr = _getOnlineVoiceOpManager(); } catch (_e) { mgr = null; }
        if (mgr && typeof mgr.runWithOperationLock === 'function') {
          return mgr.runWithOperationLock(key, task);
        }
        var prev = _onlineSaveLocks.get(key) || Promise.resolve();
        var release = null;
        var gate = new Promise(function (resolve) { release = resolve; });
        var tail = prev.then(function () { return gate; }, function () { return gate; });
        _onlineSaveLocks.set(key, tail);
        var run = prev.then(function () { return task(); }, function () { return task(); });
        return run.then(function (value) {
          try { release(); } catch (_e) {}
          if (_onlineSaveLocks.get(key) === tail) _onlineSaveLocks.delete(key);
          return value;
        }, function (err) {
          try { release(); } catch (_e) {}
          if (_onlineSaveLocks.get(key) === tail) _onlineSaveLocks.delete(key);
          throw err;
        });
      }
      var _ONLINE_SAVE_SCOPE_VAL_RE = /^[A-Za-z0-9._:/@-]{0,128}$/;
      var _ONLINE_SAVE_REASON_RE = /^[A-Za-z0-9._:-]{1,128}$/;
      function _onlinePlainObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
      function _onlineSafeReason(reason) {
        var s = (typeof reason === 'string') ? reason.trim() : '';
        return _ONLINE_SAVE_REASON_RE.test(s) ? s : 'credential_ref_invalid';
      }
      function _onlineSaveGateError(pid, reason, extra) {
        var ex = _onlinePlainObj(extra) ? extra : {};
        var reasonCode = _onlineSafeReason(reason);
        var errorCode = (typeof ex.errorCode === 'string' && _ONLINE_SAVE_REASON_RE.test(ex.errorCode)) ? ex.errorCode : 'credential_ref_invalid';
        var res = {
          ok: false,
          providerId: pid,
          reasonCode: reasonCode,
          errorCode: errorCode,
          blocking: ex.blocking === false ? false : true
        };
        if (ex.scopeDetail && _onlinePlainObj(ex.scopeDetail)) res.scopeDetail = ex.scopeDetail;
        if (ex.decisionRequired === true) {
          res.decisionRequired = true;
          res.allowedDecisions = Array.isArray(ex.allowedDecisions) ? ex.allowedDecisions.slice() : ['continue', 'replace', 'terminate'];
        }
        if (ex.operation) res.operation = ex.operation;
        if (ex.legacyCompat === true) res.legacyCompat = true;
        res.error = {
          code: errorCode,
          message: '在线语音保存被拒绝（' + reasonCode + '），未保存配置',
          retryable: false,
          providerId: pid,
          providerCode: reasonCode
        };
        return { ok: false, result: res };
      }
      function _onlineSaveSchemaFail(pid, code) {
        var c = _onlineSafeReason(code);
        return {
          ok: false,
          result: {
            ok: false,
            providerId: pid,
            reasonCode: c,
            errorCode: c,
            blocking: true,
            error: {
              code: c,
              message: '在线语音保存请求格式无效（' + c + '）',
              retryable: false,
              providerId: pid,
              providerCode: c
            }
          }
        };
      }
      // B-06/B-08：保存 payload schema 校验与规范化；不信任 Renderer 自报 context/scope 推导。
      function _validateOnlineSaveSchema(pid, payload) {
        if (!_onlinePlainObj(payload)) return _onlineSaveSchemaFail(pid, 'invalid_request');
        var p = Object.assign({}, payload);
        delete p.context;
        if (Object.prototype.hasOwnProperty.call(p, 'capabilityId') && p.capabilityId !== undefined && p.capabilityId !== null) {
          if (typeof p.capabilityId !== 'string' || (p.capabilityId !== '' && !_ONLINE_SAVE_ID_RE.test(p.capabilityId))) {
            return _onlineSaveSchemaFail(pid, 'invalid_capability_id');
          }
        }
        if (Object.prototype.hasOwnProperty.call(p, 'operationId') && p.operationId !== undefined && p.operationId !== null) {
          if (typeof p.operationId !== 'string' || (p.operationId !== '' && !_ONLINE_SAVE_ID_RE.test(p.operationId))) {
            return _onlineSaveSchemaFail(pid, 'invalid_operation_id');
          }
        }
        if (Object.prototype.hasOwnProperty.call(p, 'label') && p.label !== undefined && p.label !== null) {
          if (typeof p.label !== 'string' || p.label.length > 200) return _onlineSaveSchemaFail(pid, 'invalid_label');
        }
        if (Object.prototype.hasOwnProperty.call(p, 'apiKey') && p.apiKey !== undefined && p.apiKey !== null) {
          if (typeof p.apiKey !== 'string') return _onlineSaveSchemaFail(pid, 'invalid_api_key');
        }
        if (Object.prototype.hasOwnProperty.call(p, 'scope') && p.scope !== undefined && p.scope !== null) {
          if (!_onlinePlainObj(p.scope)) return _onlineSaveSchemaFail(pid, 'invalid_scope');
          var scKeys = Object.keys(p.scope);
          for (var si = 0; si < scKeys.length; si++) {
            var sk = scKeys[si];
            if (sk !== 'accountType' && sk !== 'region' && sk !== 'workspaceId') {
              return _onlineSaveSchemaFail(pid, 'invalid_scope');
            }
            if (typeof p.scope[sk] !== 'string' || !_ONLINE_SAVE_SCOPE_VAL_RE.test(p.scope[sk])) {
              return _onlineSaveSchemaFail(pid, 'invalid_scope');
            }
          }
        }
        if (Object.prototype.hasOwnProperty.call(p, 'config') && p.config !== undefined && p.config !== null) {
          if (!_onlinePlainObj(p.config)) return _onlineSaveSchemaFail(pid, 'invalid_config');
          p.config = Object.assign({}, p.config);
          // B-01：config.credentialRef 旁路必须规范化到顶层并删除，不能绕过保存门禁。
          if (Object.prototype.hasOwnProperty.call(p.config, 'credentialRef')) {
            if (!Object.prototype.hasOwnProperty.call(p, 'credentialRef')) p.credentialRef = p.config.credentialRef;
            delete p.config.credentialRef;
          }
          if (Object.prototype.hasOwnProperty.call(p.config, 'context')) delete p.config.context;
        }
        if (Object.prototype.hasOwnProperty.call(p, 'credentialRef') && p.credentialRef !== undefined) {
          var ref = p.credentialRef;
          if (ref !== null) {
            if (!_onlinePlainObj(ref)) return _onlineSaveSchemaFail(pid, 'invalid_credential_ref');
            var rKeys = Object.keys(ref);
            for (var ri = 0; ri < rKeys.length; ri++) {
              var rk = rKeys[ri];
              if (rk !== 'credentialId' && rk !== 'issuer') return _onlineSaveSchemaFail(pid, 'invalid_credential_ref');
            }
            if (typeof ref.credentialId !== 'string' || !_ONLINE_SAVE_ID_RE.test(ref.credentialId)) {
              return _onlineSaveSchemaFail(pid, 'invalid_credential_ref');
            }
            if (ref.issuer !== undefined && ref.issuer !== null && (typeof ref.issuer !== 'string' || (ref.issuer !== '' && !_ONLINE_SAVE_ID_RE.test(ref.issuer)))) {
              return _onlineSaveSchemaFail(pid, 'invalid_credential_ref');
            }
            p.credentialRef = (typeof ref.issuer === 'string' && ref.issuer)
              ? { credentialId: ref.credentialId, issuer: ref.issuer }
              : { credentialId: ref.credentialId };
          }
        }
        return { ok: true, payload: p };
      }
      function _legacyCompatRegistry() {
        try {
          var svc = aiCredentialService;
          if (!svc || !svc.registry) return null;
          if (svc.registry.available === false) return null;
          return svc.registry;
        } catch (_e) { return null; }
      }
      // B-05：legacy-compat 独立凭据校验（不绕过 Legacy Lock、不冒充 Managed、不迁移旧凭据）。
      function _validateLegacyCredentialRef(pid, ref, info, derived) {
        if (!_onlinePlainObj(ref) || typeof ref.credentialId !== 'string' || !ref.credentialId) {
          return { ok: false, reasonCode: 'credential_ref_missing' };
        }
        var reg = _legacyCompatRegistry();
        if (!reg) return { ok: false, reasonCode: 'registry_unavailable' };
        var cred = null;
        try { cred = typeof reg.getCredential === 'function' ? reg.getCredential(ref.credentialId) : null; } catch (_e) { cred = null; }
        if (!cred) return { ok: false, reasonCode: 'credential_not_found' };
        if (cred.status !== 'active') {
          return { ok: false, reasonCode: 'credential_' + _onlineSafeReason(String(cred.status || 'unavailable')) };
        }
        if (info.issuer && String(cred.issuer || '') !== String(info.issuer)) {
          return { ok: false, reasonCode: 'issuer_mismatch' };
        }
        if (ref.issuer && String(ref.issuer) !== String(cred.issuer || '')) {
          return { ok: false, reasonCode: 'issuer_mismatch' };
        }
        if (!info.authScheme || String(cred.authScheme || '') !== String(info.authScheme)) {
          return { ok: false, reasonCode: 'auth_scheme_mismatch' };
        }
        var expectedProduct = String(info.apiProduct || '');
        var legacyProducts = [];
        if (Array.isArray(cred.apiProducts)) legacyProducts = legacyProducts.concat(cred.apiProducts.map(String));
        if (Array.isArray(cred.productScope)) legacyProducts = legacyProducts.concat(cred.productScope.map(String));
        if (_onlinePlainObj(cred.scope)) {
          if (Array.isArray(cred.scope.apiProducts)) legacyProducts = legacyProducts.concat(cred.scope.apiProducts.map(String));
          if (Array.isArray(cred.scope.productScope)) legacyProducts = legacyProducts.concat(cred.scope.productScope.map(String));
        }
        var productOk = !!(expectedProduct && (
          (cred.apiProduct !== undefined && cred.apiProduct !== null && String(cred.apiProduct) === expectedProduct) ||
          legacyProducts.indexOf(expectedProduct) >= 0
        ));
        if (!productOk) return { ok: false, reasonCode: 'api_product_mismatch' };
        var expected = (derived && _onlinePlainObj(derived.scope)) ? derived.scope : { accountType: 'unknown', region: '', workspaceId: '' };
        var allowedAcct = Array.isArray(info.allowedAccountTypes) ? info.allowedAccountTypes : [];
        if (_onlinePlainObj(cred.scope)) {
          var cAcct = typeof cred.scope.accountType === 'string' && cred.scope.accountType ? cred.scope.accountType : 'unknown';
          if (allowedAcct.length && allowedAcct.indexOf(cAcct) < 0) {
            return { ok: false, reasonCode: 'scope_mismatch', scopeDetail: { field: 'accountType' } };
          }
          if (cAcct !== 'unknown' && expected.accountType && expected.accountType !== 'unknown' && cAcct !== expected.accountType) {
            return { ok: false, reasonCode: 'scope_mismatch', scopeDetail: { field: 'accountType' } };
          }
          if (typeof cred.scope.region === 'string' && cred.scope.region && expected.region && cred.scope.region !== expected.region) {
            return { ok: false, reasonCode: 'scope_mismatch', scopeDetail: { field: 'region' } };
          }
          if (typeof cred.scope.workspaceId === 'string' && cred.scope.workspaceId &&
              expected.workspaceId && cred.scope.workspaceId !== expected.workspaceId) {
            return { ok: false, reasonCode: 'scope_mismatch', scopeDetail: { field: 'workspaceId' } };
          }
          if (typeof cred.scope.workspaceId === 'string' && cred.scope.workspaceId &&
              info.requirements && info.requirements.workspaceRequired === true && !expected.workspaceId) {
            return { ok: false, reasonCode: 'scope_mismatch', scopeDetail: { field: 'workspaceId' } };
          }
        }
        if (cred.scopeFingerprint !== undefined && cred.scopeFingerprint !== null && String(cred.scopeFingerprint)) {
          var computed = '';
          try {
            var scopeMod = require('./ai/registry');
            var normFn = scopeMod && typeof scopeMod.normalizeScope === 'function' ? scopeMod.normalizeScope : null;
            var fpFn = scopeMod && typeof scopeMod.computeScopeFingerprint === 'function' ? scopeMod.computeScopeFingerprint : null;
            if (fpFn) {
              var normed = normFn ? normFn(_onlinePlainObj(cred.scope) ? cred.scope : {}) : (_onlinePlainObj(cred.scope) ? cred.scope : {});
              computed = fpFn(cred.issuer, normed, cred.authScheme || '');
            }
          } catch (_e) { computed = ''; }
          if (computed && String(cred.scopeFingerprint) !== computed) {
            return { ok: false, reasonCode: 'scope_fingerprint_mismatch' };
          }
        }
        var consumerId = info.consumerId || '';
        if (!consumerId || !info.capabilityId) return { ok: false, reasonCode: 'provider_capability_mismatch' };
        var binding = null;
        try { binding = typeof reg.getBinding === 'function' ? reg.getBinding(consumerId, info.capabilityId) : null; } catch (_e) { binding = null; }
        var boundCid = binding && binding.credentialRef ? String(binding.credentialRef.credentialId || '') : '';
        if (!boundCid) return { ok: false, reasonCode: 'credential_not_bound' };
        if (boundCid !== String(ref.credentialId)) return { ok: false, reasonCode: 'credential_bound_to_other' };
        if (binding.credentialRef.issuer && info.issuer && String(binding.credentialRef.issuer) !== String(info.issuer)) {
          return { ok: false, reasonCode: 'issuer_mismatch' };
        }
        return { ok: true, credentialRef: { credentialId: String(ref.credentialId), issuer: String(cred.issuer || info.issuer || '') } };
      }
      function _validateLegacyCompatSave(pid, p, info) {
        if (p.operationId) {
          return _onlineSaveGateError(pid, 'operation_not_supported', { errorCode: 'operation_not_supported', decisionRequired: false });
        }
        if (p.capabilityId && p.capabilityId !== info.capabilityId) {
          return _onlineSaveGateError(pid, 'capability_mismatch');
        }
        var svc = null;
        try { svc = _getOnlineTtsService(); } catch (_e) { svc = null; }
        var derived = null;
        try { derived = svc && typeof svc.resolveSaveContext === 'function' ? svc.resolveSaveContext(pid, p.config, p.scope) : null; } catch (_e) { derived = null; }
        if (!derived) return _onlineSaveGateError(pid, 'provider_unavailable', { errorCode: 'provider_unavailable' });
        var sc = derived.scope || {};
        var region = String(sc.region || '');
        var supported = Array.isArray(info.supportedRegions) && info.supportedRegions.length
          ? info.supportedRegions
          : (Array.isArray(info.allowedRegions) ? info.allowedRegions : []);
        if (region && supported.length && supported.indexOf(region) < 0) {
          return _onlineSaveGateError(pid, 'scope_mismatch', { scopeDetail: { field: 'region' } });
        }
        var acct = String(sc.accountType || 'unknown');
        var allowedAcct = Array.isArray(info.allowedAccountTypes) ? info.allowedAccountTypes : [];
        if (allowedAcct.length && allowedAcct.indexOf(acct) < 0) {
          return _onlineSaveGateError(pid, 'scope_mismatch', { scopeDetail: { field: 'accountType' } });
        }
        if (info.requirements && info.requirements.workspaceRequired === true && !String(sc.workspaceId || '')) {
          return _onlineSaveGateError(pid, 'scope_mismatch', { scopeDetail: { field: 'workspaceId' } });
        }
        var hasRef = Object.prototype.hasOwnProperty.call(p, 'credentialRef') && p.credentialRef !== undefined;
        var apiKey = (typeof p.apiKey === 'string') ? p.apiKey.trim() : '';
        var next = Object.assign({}, p);
        var ref = null;
        if (hasRef && p.credentialRef !== null) ref = p.credentialRef;
        if (!ref && !hasRef) {
          if (derived.storedCredentialRefInvalid) {
            if (!apiKey) {
              return _onlineSaveGateError(pid, 'credential_ref_invalid', {
                decisionRequired: true, allowedDecisions: ['replace', 'terminate'], legacyCompat: true
              });
            }
          } else if (derived.storedCredentialRef) {
            ref = derived.storedCredentialRef;
          }
        }
        if (ref) {
          var vr = _validateLegacyCredentialRef(pid, ref, info, derived);
          if (!vr.ok) {
            return _onlineSaveGateError(pid, vr.reasonCode, {
              scopeDetail: vr.scopeDetail || null,
              decisionRequired: true,
              allowedDecisions: ['replace', 'terminate'],
              legacyCompat: true
            });
          }
          next.credentialRef = { credentialId: vr.credentialRef.credentialId, issuer: vr.credentialRef.issuer };
        } else if (hasRef && p.credentialRef === null) {
          next.credentialRef = null;
        }
        return { ok: true, skip: true, legacyCompat: true, payload: next, credentialRef: next.credentialRef || null, operationId: null };
      }
      function _validateOnlineSaveCredential(pid, payload) {
        var schema = _validateOnlineSaveSchema(pid, payload);
        if (!schema.ok) return schema;
        var p = schema.payload;
        var svc = null;
        var info = null;
        try { svc = _getOnlineTtsService(); } catch (_e) { svc = null; }
        try { info = svc && typeof svc.getProviderCapabilityInfo === 'function' ? svc.getProviderCapabilityInfo(pid) : null; } catch (_e) { info = null; }
        if (!svc || !info || !info.capabilityId) {
          return _onlineSaveGateError(pid, 'capability_not_found', { errorCode: 'provider_unavailable' });
        }
        if (info.legacyCompat === true || info.kind === 'legacy-compat') {
          return _validateLegacyCompatSave(pid, p, info);
        }
        if (info.kind !== 'pilot') {
          return _onlineSaveGateError(pid, 'capability_not_found', { errorCode: 'provider_unavailable' });
        }
        if (p.capabilityId && p.capabilityId !== info.capabilityId) {
          return _onlineSaveGateError(pid, 'capability_mismatch');
        }
        var apiKeyTrim = (typeof p.apiKey === 'string') ? p.apiKey.trim() : '';
        if (apiKeyTrim) {
          return _onlineSaveGateError(pid, 'secure_input_required', { errorCode: 'secure_input_required' });
        }
        var derived = null;
        try { derived = typeof svc.resolveSaveContext === 'function' ? svc.resolveSaveContext(pid, p.config, p.scope) : null; } catch (_e) { derived = null; }
        if (!derived) return _onlineSaveGateError(pid, 'provider_unavailable', { errorCode: 'provider_unavailable' });
        var sc = derived.scope || {};
        var region = String(sc.region || '');
        var allowedRegions = Array.isArray(info.allowedRegions) ? info.allowedRegions : [];
        if (region && allowedRegions.length && allowedRegions.indexOf(region) < 0) {
          return _onlineSaveGateError(pid, 'scope_mismatch', { scopeDetail: { field: 'region' } });
        }
        var acct = String(sc.accountType || 'unknown');
        var allowedAcct = Array.isArray(info.allowedAccountTypes) ? info.allowedAccountTypes : [];
        if (allowedAcct.length && allowedAcct.indexOf(acct) < 0) {
          return _onlineSaveGateError(pid, 'scope_mismatch', { scopeDetail: { field: 'accountType' } });
        }
        if (info.requirements && info.requirements.workspaceRequired === true && !String(sc.workspaceId || '')) {
          return _onlineSaveGateError(pid, 'scope_mismatch', { scopeDetail: { field: 'workspaceId' } });
        }
        var hasRef = Object.prototype.hasOwnProperty.call(p, 'credentialRef') && p.credentialRef !== undefined;
        var opId = (typeof p.operationId === 'string' && p.operationId.trim()) ? p.operationId.trim() : '';
        var mgr = _getOnlineVoiceOpManager();
        var next = Object.assign({}, p);
        if (!opId && !hasRef) {
          // B-01：pilot 保存入口不得 skip。config-only 保存必须校验已存引用；
          // 失效/不兼容引用拒绝并给出显式决策；缺失必要凭据返回明确拒绝。
          if (derived.storedCredentialRefInvalid) {
            return _onlineSaveGateError(pid, 'credential_ref_invalid', {
              decisionRequired: true, allowedDecisions: ['replace', 'terminate']
            });
          }
          if (!derived.storedCredentialRef) {
            return _onlineSaveGateError(pid, 'credential_required', {
              errorCode: 'credential_required',
              decisionRequired: true,
              allowedDecisions: ['continue', 'replace', 'terminate']
            });
          }
          var storedCheck = mgr.validateForSave({
            providerId: pid,
            credentialRef: derived.storedCredentialRef,
            scope: derived.scope,
            context: derived.context
          });
          if (!storedCheck || storedCheck.ok !== true) {
            return _onlineSaveGateError(pid, (storedCheck && (storedCheck.reasonCode || storedCheck.errorCode)) || 'credential_ref_invalid', {
              scopeDetail: (storedCheck && storedCheck.scopeDetail) || null,
              decisionRequired: true,
              allowedDecisions: ['replace', 'terminate']
            });
          }
          next.credentialRef = Object.assign({}, storedCheck.credentialRef);
          return { ok: true, skip: false, payload: next, credentialRef: storedCheck.credentialRef || null, operationId: null };
        }
        var validation = mgr.validateForSave({
          providerId: pid,
          capabilityId: p.capabilityId || undefined,
          operationId: opId || undefined,
          credentialRef: hasRef ? p.credentialRef : undefined,
          scope: derived.scope,
          context: derived.context
        });
        if (!validation || validation.ok !== true) {
          var reason = (validation && (validation.reasonCode || validation.errorCode)) || 'credential_ref_invalid';
          if (opId) {
            // A-07：验证失败分支不得对已关闭/不存在的操作调用 markSaveFailed。
            var canMark = false;
            try {
              var curOpRes = mgr.get({ operationId: opId });
              var curOpState = (curOpRes && curOpRes.ok && curOpRes.operation) ? String(curOpRes.operation.state || '') : '';
              canMark = !!(curOpRes && curOpRes.ok) && curOpState !== 'config_saved' && curOpState !== 'terminated';
            } catch (_ge) { canMark = false; }
            if (canMark) {
              try { mgr.markSaveFailed({ operationId: opId, errorCode: _onlineSafeReason(reason) }); } catch (_e) {}
            }
          }
          return _onlineSaveGateError(pid, reason, {
            scopeDetail: (validation && validation.scopeDetail) || null,
            operation: (validation && validation.operation) || null
          });
        }
        if (validation.credentialRef) next.credentialRef = Object.assign({}, validation.credentialRef);
        return { ok: true, skip: false, payload: next, credentialRef: validation.credentialRef || null, operationId: opId || null };
      }
      function _onlineSaveFailStructuredResult(pid, opId, errorCode) {
        var mgr = _getOnlineVoiceOpManager();
        var markFailed = null;
        try {
          markFailed = mgr.markSaveFailed({ operationId: opId, errorCode: errorCode });
        } catch (_fe) { markFailed = null; }
        if (markFailed && markFailed.ok !== true) {
          var code = _onlineSafeReason(markFailed.reasonCode);
          if (code === 'operation_closed' || code === 'operation_terminated' ||
              code === 'operation_not_found' || code === 'operation_state_persist_failed' ||
              code === 'operation_state_changed') {
            return _onlineSaveGateError(pid, code, { errorCode: code, operation: markFailed.operation || null }).result;
          }
        }
        return null;
      }
      async function _handleOnlineSaveCore(pid, payload, callSave) {
        var checked;
        try {
          checked = _validateOnlineSaveCredential(pid, payload);
        } catch (_ve) {
          return _onlineSaveGateError(pid, 'credential_ref_invalid').result;
        }
        if (!checked.ok) return checked.result;
        var servicePayload = Object.assign({}, checked.payload || payload || {});
        delete servicePayload.operationId;
        delete servicePayload.context;
        delete servicePayload.scope;
        delete servicePayload.capabilityId;
        var opId = checked.operationId || null;
        var res;
        try {
          res = await callSave(servicePayload);
        } catch (_oe) {
          if (opId) {
            var exMarkFail = _onlineSaveFailStructuredResult(pid, opId, 'save_exception');
            if (exMarkFail) return exMarkFail;
          }
          return { ok: false, reasonCode: 'save_exception', errorCode: 'save_exception', error: { code: 'protocol_error', message: '在线语音配置保存失败（save_exception）', retryable: false, providerId: pid, providerCode: 'save_exception' } };
        }
        if (opId) {
          var mgr = _getOnlineVoiceOpManager();
          if (res && res.ok === true) {
            var marked = null;
            try {
              marked = mgr.markConfigSaved({ operationId: opId, credentialRef: res.credentialRef || checked.credentialRef || undefined });
            } catch (_me) { marked = { ok: false, reasonCode: 'operation_state_persist_failed' }; }
            // A-04/A-07：关闭保护/持久化失败不得伪装保存成功。
            if (!marked || marked.ok !== true) {
              var mCode = _onlineSafeReason(marked && marked.reasonCode);
              return _onlineSaveGateError(pid, mCode, { errorCode: mCode, operation: (marked && marked.operation) || null }).result;
            }
          } else {
            var markFailResult = _onlineSaveFailStructuredResult(
              pid,
              opId,
              _onlineSafeReason((res && (res.errorCode || res.reasonCode)) || 'config_save_failed')
            );
            if (markFailResult) return markFailResult;
          }
        }
        return res;
      }
      async function _handleOnlineSave(pid, payload, callSave) {
        // A-07：以 operationId 为键串行化整个保存门禁流程。
        var lockKey = _onlineSaveOperationKey(payload);
        return await _runWithOnlineSaveLock(lockKey, function () {
          return _handleOnlineSaveCore(pid, payload, callSave);
        });
      }
      function _isRegisteredOnlineProvider(id) {
        try {
          if (typeof id !== 'string' || !id) return false;
          var engines = _getOnlineTtsService().listOnlineEngines();
          // 旧版固定通道仍按运行时注册结果放行，保留 legacy 锚点且不改变判定语义。
          if (id === 'aliyun-qwen' || id === 'aliyun-minimax') {
            for (var li = 0; li < engines.length; li++) {
              if (engines[li] && engines[li].providerId === id) return true;
            }
            return false;
          }
          for (var oi = 0; oi < engines.length; oi++) {
            if (engines[oi] && engines[oi].providerId === id) return true;
          }
          return false;
        } catch (_pe) { return false; }
      }
      _ipc.handle('voice-online:list', function () {
        try { return { ok: true, engines: _getOnlineTtsService().listOnlineEngines() }; }
        catch (_oe) { return { ok: false, engines: [], error: 'online-list-failed' }; }
      });
      // 只读能力/Provider 一致性诊断：不读密钥、不建租约、不调用外部 API。
      //   与 ai-credential IPC 通道分离注册（保持既有通道断言不被改变）。
      _ipc.handle('ai-capability:diagnostics', function (event) {
        try {
          var _trusted = !!(event && event.sender && mainWindow && !mainWindow.isDestroyed() &&
            event.sender === mainWindow.webContents);
          if (!_trusted) return { ok: false, errorCode: 'untrusted_sender' };
          var diagMod = require('./ai/capability-diagnostics');
          var engines = [];
          try { engines = _getOnlineTtsService().listOnlineEngines() || []; } catch (_oe) { engines = []; }
          return diagMod.buildCapabilityDiagnostics({ onlineEngines: engines });
        } catch (_de) {
          return { ok: false, errorCode: 'capability_diagnostics_failed' };
        }
      });
      _ipc.handle('voice-online:qwen-status', async function () {
        try { return { ok: true, status: await _getOnlineTtsService().getQwenStatus() }; }
        catch (_oe) { return { ok: false, error: 'online-status-failed', status: null }; }
      });
      _ipc.handle('voice-online:qwen-config', async function () {
        try { return await _getOnlineTtsService().getQwenConfig(); }
        catch (_oe) { return { ok: false, error: { code: 'protocol_error', message: 'Failed to read Qwen configuration' }, status: null }; }
      });
      _ipc.handle('voice-online:qwen-save', async function (_e, payload) {
        return await _handleOnlineSave('aliyun-qwen', payload || {}, function (sp) {
          return _getOnlineTtsService().saveQwen(sp);
        });
      });
      _ipc.handle('voice-online:qwen-clear-key', async function () {
        try { return await _getOnlineTtsService().clearQwenKey(); }
        catch (_oe) { return { ok: false, error: { code: 'provider_unavailable', message: 'Failed to clear Qwen API Key', retryable: false } }; }
      });
      _ipc.handle('voice-online:qwen-cancel', function (_e, payload) {
        try { return _getOnlineTtsService().cancelRun(payload && payload.runId); }
        catch (_oe) { return { ok: false, cancelled: false, activeCount: 0 }; }
      });
      // Phase 3：在线语音服务（MiniMax Speech）。与 Qwen 使用独立配置记录与凭据命名空间。
      _ipc.handle('voice-online:minimax-status', async function () {
        try { return { ok: true, status: await _getOnlineTtsService().getMinimaxStatus() }; }
        catch (_oe) { return { ok: false, error: 'online-status-failed', status: null }; }
      });
      _ipc.handle('voice-online:minimax-config', async function () {
        try { return await _getOnlineTtsService().getMinimaxConfig(); }
        catch (_oe) { return { ok: false, error: { code: 'protocol_error', message: 'Failed to read MiniMax configuration' }, status: null }; }
      });
      _ipc.handle('voice-online:minimax-save', async function (_e, payload) {
        return await _handleOnlineSave('aliyun-minimax', payload || {}, function (sp) {
          return _getOnlineTtsService().saveMinimax(sp);
        });
      });
      _ipc.handle('voice-online:minimax-clear-key', async function () {
        try { return await _getOnlineTtsService().clearMinimaxKey(); }
        catch (_oe) { return { ok: false, error: { code: 'provider_unavailable', message: 'Failed to clear MiniMax API Key', retryable: false } }; }
      });
      _ipc.handle('voice-online:minimax-cancel', function (_e, payload) {
        try { return _getOnlineTtsService().cancelRun(payload && payload.runId); }
        catch (_oe) { return { ok: false, cancelled: false, activeCount: 0 }; }
      });
      // Provider expansion: generic online provider channels (google-gemini, volc-doubao,
      // aliyun-cosyvoice, minimax-native, deepseek + existing providers). Each provider has
      // its own credential slot; API Keys never travel back to the renderer.
      function _onlineProviderId(payload) {
        var raw = payload && payload.providerId;
        if (typeof raw !== 'string') return '';
        var pid = raw.trim();
        return /^[A-Za-z0-9._:-]{1,64}$/.test(pid) ? pid : '';
      }
      _ipc.handle('voice-online:provider-status', async function (_e, payload) {
        try {
          var pid = _onlineProviderId(payload);
          if (!pid) return { ok: false, error: 'invalid-provider-id', status: null };
          return { ok: true, status: await _getOnlineTtsService().getProviderStatus(pid) };
        } catch (_oe) { return { ok: false, error: 'online-status-failed', status: null }; }
      });
      _ipc.handle('voice-online:provider-config', async function (_e, payload) {
        try {
          var pid = _onlineProviderId(payload);
          if (!pid) return { ok: false, error: { code: 'invalid_request', message: 'Invalid provider ID' }, status: null };
          return await _getOnlineTtsService().getProviderConfig(pid);
        } catch (_oe) { return { ok: false, error: { code: 'protocol_error', message: 'Failed to read provider configuration' }, status: null }; }
      });
      _ipc.handle('voice-online:provider-save', async function (_e, payload) {
        var pid = _onlineProviderId(payload);
        if (!pid) return { ok: false, error: { code: 'invalid_request', message: 'Invalid provider ID', retryable: false } };
        if (!_isRegisteredOnlineProvider(pid)) {
          return { ok: false, reasonCode: 'provider_not_registered', errorCode: 'provider_not_registered', error: { code: 'provider_not_registered', message: '在线语音保存被拒绝（provider_not_registered）', retryable: false, providerId: pid, providerCode: 'provider_not_registered' } };
        }
        return await _handleOnlineSave(pid, payload || {}, function (sp) {
          var savePayload = Object.assign({}, sp || {});
          delete savePayload.providerId;
          return _getOnlineTtsService().saveProvider(pid, savePayload);
        });
      });
      _ipc.handle('voice-online:provider-clear-key', async function (_e, payload) {
        try {
          var pid = _onlineProviderId(payload);
          if (!pid) return { ok: false, error: { code: 'invalid_request', message: 'Invalid provider ID', retryable: false } };
          return await _getOnlineTtsService().clearProviderKey(pid);
        } catch (_oe) { return { ok: false, error: { code: 'provider_unavailable', message: 'Failed to clear API Key', retryable: false } }; }
      });
      _ipc.handle('voice-online:provider-cancel', function (_e, payload) {
        try { return _getOnlineTtsService().cancelRun(payload && payload.runId); }
        catch (_oe) { return { ok: false, cancelled: false, activeCount: 0 }; }
      });
      _ipc.handle('voice-online:voices-list', function (_e, payload) {
        try {
          var pid = _onlineProviderId(payload);
          if (!pid) return { ok: false, error: { code: 'invalid_request', message: 'Invalid provider ID' }, voices: [] };
          return _getOnlineTtsService().listProviderVoices(pid);
        } catch (_oe) { return { ok: false, error: { code: 'protocol_error', message: 'Failed to list voices' }, voices: [] }; }
      });
      _ipc.handle('voice-online:voice-clone', async function (_e, payload) {
        try {
          var pid = _onlineProviderId(payload);
          if (!pid) return { ok: false, error: { code: 'invalid_request', message: 'Invalid provider ID', retryable: false } };
          var cloneInput = Object.assign({}, payload || {});
          delete cloneInput.providerId;
          return await _getOnlineTtsService().cloneProviderVoice(pid, cloneInput);
        } catch (_oe) { return { ok: false, error: { code: 'protocol_error', message: 'Voice clone failed', retryable: false } }; }
      });
      _ipc.handle('voice-online:voice-delete', function (_e, payload) {
        try {
          var pid = _onlineProviderId(payload);
          if (!pid) return { ok: false, error: { code: 'invalid_request', message: 'Invalid provider ID' } };
          return _getOnlineTtsService().deleteProviderVoice(pid, payload && payload.voiceId);
        } catch (_oe) { return { ok: false, error: { code: 'protocol_error', message: 'Failed to remove voice' } }; }
      });
      // P2-3（N-3）：在线语音凭据操作状态 IPC。
      //   · 仅主进程权威管理器持有操作身份与状态；Renderer 不接触明文存储；
      //   · prepare 不接受密钥；create 接收一次性明文并立即交由 Registry 通路；
      //   · terminate/replace 复用 revoke/delete 安全门禁。
      function _onlineCredProviderId(payload) {
        try {
          var raw = payload && payload.providerId;
          if (typeof raw !== 'string') return '';
          var pid = raw.trim();
          return /^[A-Za-z0-9._:-]{1,64}$/.test(pid) ? pid : '';
        } catch (_e) { return ''; }
      }
      function _onlineCredOpId(payload) {
        if (typeof payload === 'string') return payload.trim();
        if (!payload || typeof payload !== 'object') return '';
        return typeof payload.operationId === 'string' ? payload.operationId.trim() : '';
      }
      function _onlineCredScope(payload) {
        var p = (payload && typeof payload === 'object') ? payload : {};
        var sc = (p.scope && typeof p.scope === 'object') ? p.scope : {};
        return {
          accountType: typeof sc.accountType === 'string' ? sc.accountType : 'unknown',
          region: typeof sc.region === 'string' ? sc.region : '',
          workspaceId: typeof sc.workspaceId === 'string' ? sc.workspaceId : ''
        };
      }
      // B-06/B-08：IPC schema 校验（不信任 Renderer 自报的 provider/capability/scope，
      // operationId 必须绑定真实操作；错误输出稳定脱敏，不回显敏感内容）。
      function _onlineCredFail(code, extra) {
        var c = _onlineSafeReason(code);
        var res = { ok: false, reasonCode: c, errorCode: c };
        if (extra && typeof extra === 'object') {
          if (extra.operation) res.operation = extra.operation;
          if (typeof extra.errorCode === 'string' && _ONLINE_SAVE_REASON_RE.test(extra.errorCode)) res.errorCode = extra.errorCode;
          if (extra.providerId) res.providerId = extra.providerId;
        }
        res.error = { code: c, message: '在线语音凭据操作被拒绝（' + c + '）', retryable: false };
        return res;
      }
      function _onlineCredCheckScopeSchema(p) {
        if (p.scope === undefined || p.scope === null) return { ok: true };
        if (!_onlinePlainObj(p.scope)) return { ok: false };
        var keys = Object.keys(p.scope);
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i];
          if (k !== 'accountType' && k !== 'region' && k !== 'workspaceId') return { ok: false };
          if (typeof p.scope[k] !== 'string' || !_ONLINE_SAVE_SCOPE_VAL_RE.test(p.scope[k])) return { ok: false };
        }
        return { ok: true };
      }
      function _onlineCredProviderInfo(pid) {
        try {
          var svc = _getOnlineTtsService();
          var info = svc && typeof svc.getProviderCapabilityInfo === 'function' ? svc.getProviderCapabilityInfo(pid) : null;
          if (!info || !info.capabilityId) return null;
          return info;
        } catch (_e) { return null; }
      }
      function _onlineCredRequirePilotProvider(pid) {
        if (!pid) return { ok: false, res: _onlineCredFail('provider_required') };
        if (!_isRegisteredOnlineProvider(pid)) return { ok: false, res: _onlineCredFail('provider_not_registered') };
        var info = _onlineCredProviderInfo(pid);
        if (!info) return { ok: false, res: _onlineCredFail('capability_not_found') };
        if (info.legacyCompat === true || info.kind !== 'pilot') {
          return { ok: false, res: _onlineCredFail('legacy_compat_unsupported', { providerId: pid }) };
        }
        return { ok: true, info: info };
      }
      function _onlineCredRecordForOp(opId, pid) {
        try {
          var g = _getOnlineVoiceOpManager().get({ operationId: opId });
          if (!g || g.ok !== true || !g.operation) return { ok: false, res: _onlineCredFail('operation_not_found') };
          if (pid && g.operation.providerId !== pid) return { ok: false, res: _onlineCredFail('operation_provider_mismatch') };
          return { ok: true, operation: g.operation };
        } catch (_e) { return { ok: false, res: _onlineCredFail('operation_get_failed') }; }
      }
      _ipc.handle('voice-online:credential-prepare', function (_e, payload) {
        try {
          if (!_onlinePlainObj(payload)) return _onlineCredFail('invalid_request');
          var p = payload;
          var pid = _onlineCredProviderId(p);
          var pre = _onlineCredRequirePilotProvider(pid);
          if (!pre.ok) return pre.res;
          if (Object.prototype.hasOwnProperty.call(p, 'capabilityId') && p.capabilityId !== undefined && p.capabilityId !== null && p.capabilityId !== '') {
            if (typeof p.capabilityId !== 'string' || !_ONLINE_SAVE_ID_RE.test(p.capabilityId)) return _onlineCredFail('invalid_capability_id');
            if (p.capabilityId !== pre.info.capabilityId) return _onlineCredFail('capability_mismatch');
          }
          if (Object.prototype.hasOwnProperty.call(p, 'label') && p.label !== undefined && p.label !== null) {
            if (typeof p.label !== 'string' || p.label.length > 200) return _onlineCredFail('invalid_label');
          }
          if (p.hasNewSecret !== undefined && typeof p.hasNewSecret !== 'boolean') return _onlineCredFail('invalid_request');
          var scopeCheck = _onlineCredCheckScopeSchema(p);
          if (!scopeCheck.ok) return _onlineCredFail('invalid_scope');
          var explicitOp = '';
          if (Object.prototype.hasOwnProperty.call(p, 'operationId') && p.operationId !== undefined && p.operationId !== null && p.operationId !== '') {
            if (typeof p.operationId !== 'string' || !_ONLINE_SAVE_ID_RE.test(p.operationId)) return _onlineCredFail('invalid_operation_id');
            explicitOp = p.operationId;
            // A-08/B-06：显式 operationId 必须绑定已存在且 provider 匹配的真实操作。
            var exChk = _onlineCredRecordForOp(explicitOp, pid);
            if (!exChk.ok) return exChk.res;
          }
          var mgr = _getOnlineVoiceOpManager();
          return mgr.prepare({
            providerId: pid,
            capabilityId: pre.info.capabilityId,
            scope: _onlineCredScope(p),
            label: typeof p.label === 'string' ? p.label : '',
            hasNewSecret: p.hasNewSecret === true,
            operationId: explicitOp
          });
        } catch (_oe) {
          return _onlineCredFail('operation_prepare_failed');
        }
      });
      _ipc.handle('voice-online:credential-create', async function (_e, payload) {
        try {
          if (!_onlinePlainObj(payload)) return _onlineCredFail('invalid_request');
          var p = payload;
          var opId = _onlineCredOpId(p);
          if (!opId || !_ONLINE_SAVE_ID_RE.test(opId)) return _onlineCredFail('operation_required');
          var chk = _onlineCredRecordForOp(opId, _onlineCredProviderId(p) || null);
          if (!chk.ok) return chk.res;
          if (chk.operation.capabilityId && !/^[A-Za-z0-9._:-]{1,128}$/.test(chk.operation.capabilityId)) return _onlineCredFail('operation_not_found');
          if (typeof p.newSecret !== 'string' || !p.newSecret.trim() || p.newSecret.length > 8192) {
            return _onlineCredFail('secret_invalid');
          }
          var mgr = _getOnlineVoiceOpManager();
          return await mgr.createCredential({ operationId: opId, newSecret: p.newSecret });
        } catch (_oe) {
          return _onlineCredFail('credential_create_failed');
        }
      });
      _ipc.handle('voice-online:credential-get', function (_e, payload) {
        try {
          var p = (typeof payload === 'string') ? { operationId: payload } : payload;
          if (!_onlinePlainObj(p)) return _onlineCredFail('invalid_request');
          var opId = _onlineCredOpId(p);
          if (!opId || !_ONLINE_SAVE_ID_RE.test(opId)) return _onlineCredFail('operation_required');
          var chk = _onlineCredRecordForOp(opId, _onlineCredProviderId(p) || null);
          if (!chk.ok) return chk.res;
          return _getOnlineVoiceOpManager().get({ operationId: opId });
        } catch (_oe) { return _onlineCredFail('operation_get_failed'); }
      });
      _ipc.handle('voice-online:credential-list', function (_e, payload) {
        try {
          if (!_onlinePlainObj(payload)) return _onlineCredFail('invalid_request');
          var p = payload;
          var pid = _onlineCredProviderId(p);
          if (p.providerId !== undefined && p.providerId !== null && p.providerId !== '' && !pid) return _onlineCredFail('invalid_request');
          if (pid && !_isRegisteredOnlineProvider(pid)) return _onlineCredFail('provider_not_registered');
          if (p.activeOnly !== undefined && typeof p.activeOnly !== 'boolean') return _onlineCredFail('invalid_request');
          return _getOnlineVoiceOpManager().list({
            providerId: pid || undefined,
            activeOnly: p.activeOnly === true
          });
        } catch (_oe) { return _onlineCredFail('operation_list_failed'); }
      });
      _ipc.handle('voice-online:credential-reconcile', function (_e, payload) {
        try {
          var p = (typeof payload === 'string') ? { operationId: payload } : payload;
          if (!_onlinePlainObj(p)) return _onlineCredFail('invalid_request');
          var opId = _onlineCredOpId(p);
          if (!opId || !_ONLINE_SAVE_ID_RE.test(opId)) return _onlineCredFail('operation_required');
          var chk = _onlineCredRecordForOp(opId, _onlineCredProviderId(p) || null);
          if (!chk.ok) return chk.res;
          return _getOnlineVoiceOpManager().reconcile({ operationId: opId });
        } catch (_oe) { return _onlineCredFail('operation_reconcile_failed'); }
      });
      _ipc.handle('voice-online:credential-terminate', async function (_e, payload) {
        try {
          var p = (typeof payload === 'string') ? { operationId: payload } : payload;
          if (!_onlinePlainObj(p)) return _onlineCredFail('invalid_request');
          var opId = _onlineCredOpId(p);
          if (opId && !_ONLINE_SAVE_ID_RE.test(opId)) return _onlineCredFail('invalid_operation_id');
          var pid = _onlineCredProviderId(p);
          if (p.providerId !== undefined && p.providerId !== null && p.providerId !== '' && !pid) return _onlineCredFail('invalid_request');
          if (pid && !_isRegisteredOnlineProvider(pid)) return _onlineCredFail('provider_not_registered');
          if (opId) {
            var chk = _onlineCredRecordForOp(opId, pid || null);
            if (!chk.ok) return chk.res;
          } else if (!pid) {
            return _onlineCredFail('operation_required');
          }
          var mgr = _getOnlineVoiceOpManager();
          return await mgr.terminate({
            operationId: opId || undefined,
            providerId: pid || undefined
          });
        } catch (_oe) {
          return _onlineCredFail('operation_terminate_failed');
        }
      });
      _ipc.handle('voice-online:credential-replace', async function (_e, payload) {
        try {
          if (!_onlinePlainObj(payload)) return _onlineCredFail('invalid_request');
          var p = payload;
          var pid = _onlineCredProviderId(p);
          var pre = _onlineCredRequirePilotProvider(pid);
          if (!pre.ok) return pre.res;
          if (Object.prototype.hasOwnProperty.call(p, 'capabilityId') && p.capabilityId !== undefined && p.capabilityId !== null && p.capabilityId !== '') {
            if (typeof p.capabilityId !== 'string' || !_ONLINE_SAVE_ID_RE.test(p.capabilityId)) return _onlineCredFail('invalid_capability_id');
            if (p.capabilityId !== pre.info.capabilityId) return _onlineCredFail('capability_mismatch');
          }
          if (Object.prototype.hasOwnProperty.call(p, 'label') && p.label !== undefined && p.label !== null) {
            if (typeof p.label !== 'string' || p.label.length > 200) return _onlineCredFail('invalid_label');
          }
          var scopeCheck = _onlineCredCheckScopeSchema(p);
          if (!scopeCheck.ok) return _onlineCredFail('invalid_scope');
          var opId = _onlineCredOpId(p);
          if (opId && !_ONLINE_SAVE_ID_RE.test(opId)) return _onlineCredFail('invalid_operation_id');
          if (opId) {
            var chk = _onlineCredRecordForOp(opId, pid);
            if (!chk.ok) return chk.res;
          }
          var newSecret;
          if (Object.prototype.hasOwnProperty.call(p, 'newSecret') && p.newSecret !== undefined && p.newSecret !== null) {
            if (typeof p.newSecret !== 'string') return _onlineCredFail('secret_invalid');
            if (p.newSecret.trim()) {
              if (p.newSecret.length > 8192) return _onlineCredFail('secret_invalid');
              newSecret = p.newSecret;
            }
          }
          var mgr = _getOnlineVoiceOpManager();
          var out = await mgr.replace({
            providerId: pid,
            operationId: opId || undefined,
            capabilityId: pre.info.capabilityId,
            scope: _onlineCredScope(p),
            label: typeof p.label === 'string' ? p.label : '',
            newSecret: newSecret
          });
          return out;
        } catch (_oe) {
          return _onlineCredFail('operation_replace_failed');
        }
      });
      // Repair 004 / P0-2：进程中断后按持久化 replaceRecovery 幂等恢复（回滚新凭据 + 恢复旧绑定/旧记录）。
      _ipc.handle('voice-online:credential-recover-replace', async function (_e, payload) {
        try {
          if (!_onlinePlainObj(payload)) return _onlineCredFail('invalid_request');
          var p = payload;
          var pid = _onlineCredProviderId(p);
          if (p.providerId !== undefined && p.providerId !== null && p.providerId !== '' && !pid) return _onlineCredFail('invalid_request');
          if (pid && !_isRegisteredOnlineProvider(pid)) return _onlineCredFail('provider_not_registered');
          var opId = _onlineCredOpId(p);
          var oldId = typeof p.oldOperationId === 'string' ? p.oldOperationId.trim() : '';
          if (opId && !_ONLINE_SAVE_ID_RE.test(opId)) return _onlineCredFail('invalid_operation_id');
          if (oldId && !_ONLINE_SAVE_ID_RE.test(oldId)) return _onlineCredFail('invalid_operation_id');
          if (!opId && !oldId) return _onlineCredFail('operation_required');
          if (opId) {
            var exChk = _onlineCredRecordForOp(opId, pid || null);
            if (!exChk.ok) return exChk.res;
          }
          var mgr = _getOnlineVoiceOpManager();
          if (!mgr || typeof mgr.recoverReplace !== 'function') return _onlineCredFail('operation_recover_unavailable');
          return await mgr.recoverReplace(opId ? { operationId: opId } : { oldOperationId: oldId });
        } catch (_oe) {
          return _onlineCredFail('operation_recover_failed');
        }
      });
      // Repair 008 / NEW-001：启动恢复只读诊断与显式批量重试（均校验可信发送方）。
      //   · 诊断只读，不触发任何恢复；批量重试只由 Renderer 用户点击触发，
      //     完全忽略 Renderer 传入内容，重试前由 Manager 重新读取权威持久化状态并复用既有互斥/门闩。
      var _onlineStartupRecoveryController = null;
      // Repair 008 / Final Gap B：IPC 注册失败必须是明确、可观察的状态，不得让用户误以为
      //   诊断与重试功能正常可用（诊断结果带 ipcUnavailable / 显式失败原因码，重试被拒绝）。
      var _onlineStartupRecoveryIpcState = { available: false, reasonCode: 'startup_recovery_ipc_unavailable' };
      try {
      var _onlineStartupRecoveryMod = require('./voice/online-voice-startup-recovery');
      _onlineStartupRecoveryController = _onlineStartupRecoveryMod
        .createOnlineVoiceStartupRecoveryController({
          isTrustedSender: function (event) {
            try {
              return !!(event && event.sender && mainWindow && !mainWindow.isDestroyed() &&
                event.sender === mainWindow.webContents);
            } catch (_e) { return false; }
          },
          isWindowOpen: function () {
            try { return !!(mainWindow && !mainWindow.isDestroyed()); } catch (_e) { return false; }
          },
          isIpcAvailable: function () {
            return _onlineStartupRecoveryIpcState.available === true;
          },
          getState: function () {
            return {
              gate: startupRecoveryGate,
              degraded: startupRecoveryDegraded,
              diagnostic: startupRecoveryDiagnostic,
              ipcAvailable: _onlineStartupRecoveryIpcState.available === true,
              ipcReasonCode: _onlineStartupRecoveryIpcState.reasonCode || null
            };
          },
          setState: function (patch) {
            try {
              if (!patch || typeof patch !== 'object') return;
              if (patch.gate === 'ready' || patch.gate === 'degraded' || patch.gate === 'failed') {
                startupRecoveryGate = patch.gate;
              }
              if (typeof patch.degraded === 'boolean') startupRecoveryDegraded = patch.degraded;
              if (Object.prototype.hasOwnProperty.call(patch, 'diagnostic')) {
                startupRecoveryDiagnostic = patch.diagnostic || null;
              }
            } catch (_e) {}
          },
          getPendingSummary: function () {
            try {
              var mgr = _getOnlineVoiceOpManager();
              if (mgr && typeof mgr.listPendingReplacements === 'function') {
                return mgr.listPendingReplacements();
              }
              return { ok: false, reasonCode: 'recover_scan_unavailable', pending: [] };
            } catch (_e) {
              return { ok: false, reasonCode: 'operation_state_read_failed', pending: [] };
            }
          },
          recoverPending: function () {
            try {
              if (typeof onlineVoicePendingReplaceRecovery === 'function') {
                return onlineVoicePendingReplaceRecovery();
              }
            } catch (_e) {}
            return Promise.resolve({
              ok: false, reasonCode: 'recover_scan_unavailable', errorCode: 'recover_scan_unavailable',
              retryable: true, readFailed: true, scanned: 0, recovered: 0, pending: 0, failed: 0, results: []
            });
          },
          logger: logger
        });
      _ipc.handle('voice-online:startup-recovery-diagnostic', function (_e) {
        return _onlineStartupRecoveryController.getDiagnostic(_e);
      });
      _ipc.handle('voice-online:credential-recover-pending', async function (_e) {
        // 显式批量重试：忽略第二个参数（即使 Renderer 传入 operationId 也不使用）。
        return await _onlineStartupRecoveryController.retryPending(_e);
      });
      _onlineStartupRecoveryIpcState = { available: true, reasonCode: null };
      } catch (_e) {
        _onlineStartupRecoveryIpcState = { available: false, reasonCode: 'startup_recovery_ipc_unavailable' };
        try { logger.warn('[startup-recovery] diagnostic/retry IPC unavailable', { reasonCode: 'startup_recovery_ipc_unavailable' }); } catch (__) {}
        // 尽力注册显式“不可用”处理器：即使控制器/处理器部分失败，Renderer 也能观察到明确原因，
        //   而不会误认为诊断与重试可用。
        try {
          _ipc.handle('voice-online:startup-recovery-diagnostic', function () {
            return {
              ok: false, status: 'failed', reasonCode: 'startup_recovery_ipc_unavailable',
              errorCode: 'startup_recovery_ipc_unavailable', retryable: false,
              ipcUnavailable: true, degraded: false, pending: [], pendingCount: 0,
              pendingReadOk: false, pendingReadFailed: true
            };
          });
        } catch (__) {}
        try {
          _ipc.handle('voice-online:credential-recover-pending', function () {
            return Promise.resolve({
              ok: false, status: 'failed', reasonCode: 'startup_recovery_ipc_unavailable',
              errorCode: 'startup_recovery_ipc_unavailable', retryable: false,
              ipcUnavailable: true, rejected: true
            });
          });
        } catch (__) {}
      }
      _ipc.handle('voice-engine:list', function () { return { ok: true, engines: voiceEngine.listEngines() }; });
      // v1.20.10：返回完整目录（含 healthPaths / framework / synthesizePath）
      _ipc.handle('voice-engine:list-full', function () { return { ok: true, engines: voiceEngine.listEnginesFull() }; });
      _ipc.handle('voice-engine:defaults', function (_e, payload) {
        var id = (payload && payload.engineId) || '';
        return { ok: true, defaults: voiceEngine.getEngineDefaults(id) };
      });
      _ipc.handle('voice-engine:probe', async function (_e, payload) {
        // 配置只在主进程短暂使用；**不**写入日志；不写入项目文件
        try {
          var r = await voiceEngine.probe((payload && payload.engineId), (payload && payload.config) || {});
          return Object.assign({ ok: r.ok !== false }, r);
        } catch (e) {
          return { ok: false, error: 'probe-exception:' + ((e && e.message) || e) };
        }
      });
      // v1.22 统一本地可用性检测：单引擎
      _ipc.handle('voice-engine:detect-local', async function (_e, payload) {
        try {
          var did = (payload && payload.engineId) || '';
          var dcfg = (payload && payload.config) || {};
          var dr = await voiceEngine.detectLocalAvailability(did, dcfg);
          return dr;
        } catch (e) {
          return {
            ok: false, engineId: (payload && payload.engineId) || '', ready: false,
            connectionStatus: 'connection_failed', responseStatus: 'no_response',
            modelStatus: 'unknown', modelStatusText: '无法确认模型安装/加载状态',
            failureCode: 'detect-exception', failureReason: '检测异常：' + ((e && e.message) || e),
            actionableHint: '请稍后点击「重新检测」。', checkedAt: new Date().toISOString()
          };
        }
      });
      // v1.22 统一本地可用性检测：全部本地引擎独立检测（结果互不污染）
      _ipc.handle('voice-engine:detect-local-all', async function (_e, payload) {
        try {
          var configs = (payload && payload.configs) || {};
          var locals = voiceEngine.listEngines().filter(function (x) { return x.kind === voiceEngine.KIND_LOCAL; });
          var out = [];
          for (var di = 0; di < locals.length; di++) {
            var lid = locals[di].id;
            var lcfg = configs[lid] || {};
            try {
              out.push(await voiceEngine.detectLocalAvailability(lid, lcfg));
            } catch (le) {
              out.push({
                ok: false, engineId: lid, engineLabel: locals[di].label || lid, ready: false,
                connectionStatus: 'connection_failed', responseStatus: 'no_response',
                modelStatus: 'unknown', modelStatusText: '无法确认模型安装/加载状态',
                failureCode: 'detect-exception', failureReason: '检测异常：' + ((le && le.message) || le),
                actionableHint: '请稍后点击「重新检测」。', checkedAt: new Date().toISOString()
              });
            }
          }
          return { ok: true, results: out };
        } catch (e) {
          return { ok: false, results: [], error: 'detect-all-exception:' + ((e && e.message) || e) };
        }
      });
      // 测试生成：返回 { ok, mime, audio: { base64 }, durationSec }，audio 通过 base64 传到渲染层
      _ipc.handle('voice-engine:test-generate', async function (_e, payload) {
        try {
          var id = (payload && payload.engineId) || '';
          var cfg = (payload && payload.config) || {};
          var pl = (payload && payload.payload) || {};
          if (_isRegisteredOnlineProvider(id)) {
            // Phase 2B/3 + provider expansion：已注册的在线 TTS（经 online-tts-service → 在线目录 → Provider → AudioResultStore）
            var onlineResult = await _getOnlineTtsService().generateLegacy({ engineId: id, config: cfg, payload: pl });
            return Object.assign({ ok: onlineResult && onlineResult.ok === true }, onlineResult || {});
          }
          var r = await legacyVoiceBridge.generate({ engineId: id, config: cfg, payload: pl });
          if (r && r.ok && r.audio && Buffer.isBuffer(r.audio)) {
            // 限制：超过 25 MB 强制失败（防止 OSS 直推）
            if (r.audio.length > 25 * 1024 * 1024) {
              return { ok: false, error: 'audio-too-large:' + r.audio.length };
            }
            return {
              ok: true,
              mime: r.mime || 'audio/wav',
              durationSec: r.durationSec || 0,
              audioBase64: r.audio.toString('base64'),
              // 回传实际使用的语言与文本长度，供 renderer 侧做一致性诊断
              languageId: r.languageId || '',
              sentTextLength: typeof pl.text === 'string' ? pl.text.length : 0,
              audioBytes: r.audio.length,
              refMime: r.refMime || '',
              refExt: r.refExt || '',
              refSampleRate: r.refSampleRate || 0,
              refChannels: r.refChannels || 0
            };
          }
          return Object.assign({ ok: r && r.ok === true }, r || {});
        } catch (e) {
          return { ok: false, error: 'test-exception:' + ((e && e.message) || e) };
        }
      });
      global.__voiceEngineIpcAttached = true;
      try { logger.info('[voice-engine] IPC mounted'); } catch (_e) {}
    }
  } catch (_e) {
    try { logger.warn('[voice-engine] attach failed', { error: String((_e && _e.message) || _e) }); } catch (__) {}
  }
  Menu.setApplicationMenu(null);
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    if (!request.videoRequested) { callback({}); return; }
    desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 240, height: 135 }
    }).then(async (sources) => {
      if (!sources.length) { logger.warn('display capture returned no sources'); callback({}); return; }
      const source = await chooseCaptureSource(sources);
      logger.info('display capture source selected', { source: source ? source.name : 'cancelled' });
      callback(source ? { video: source } : {});
    }).catch((err) => {
      logger.warn('display capture source selection failed', { error: String((err && err.message) || err) });
      callback({});
    });
  });
  // 初始化日志（需要 userData 路径，因此放在 whenReady 后）
  try { logger.init(app.getPath('userData')); logger.info('app ready', { version: app.getVersion() }); } catch (_e) {}
  // 启动中提示（与 ready-to-show 的"已启动"配套，让普通用户的 CMD 窗口只看到两行文案）
  try {
    // eslint-disable-next-line no-console
    console.log('Rokit 启动中...');
  } catch (_e) { /* 即使控制台不可用也不阻塞 */ }
  // 启动耗时起点（必须在 logger.init 之后激活 stageMark）
  startupT0 = Date.now();
  stageMark('logger-init');
  // 预创建 / 修复 Chromium 自动管理的纯缓存子目录（避免启动时 mv 失败导致日志刷屏）
  try {
    const _ud = app.getPath('userData');
    repairChromiumCacheDirs(_ud);
    stageMark('crud-repair');
  } catch (_e) { try { logger.warn('[startup] cache repair failed', { error: String(_e && _e.message || _e) }); } catch (__) {} }

  // 启动时记录令牌完整性级别（必须在 logger.init 之后）
  // 探测逻辑集中在 electron/platform-context.js（按完整性 SID 判定，与系统语言无关）
  // 关键：Low 完整性（受限 / 沙箱上下文）下 Windows 根本无法把 URL 交给已运行的浏览器，
  // 这是「调用系统浏览器不成功」的唯一根因，详见 oauth.js 中的说明。
  try {
    const { level, sid } = platformContext.getIntegrity();
    if (level === 'high' || level === 'system') {
      logger.info('[startup] running elevated (' + sid + ')：OAuth 调起系统浏览器可用（实测 High 正常开标签）；个别配置下可能弹 UAC 对话框。');
    } else if (level === 'medium') {
      logger.info('[startup] running as standard user (' + sid + '); OAuth 浏览器启动应正常工作。');
    } else if (level === 'low') {
      logger.warn('[startup] token integrity is Low (' + sid + ')：Windows 会拒绝把 URL 交给已运行的浏览器（shell.openExternal 会"假成功"、不报错也不开标签页），系统浏览器无法被自动调起，OAuth 将改走剪贴板手动粘贴。根因通常是可执行文件所在目录被打了低完整性标签（实测：同一个 whoami.exe 放 C:\\Windows\\System32 是 High(S-1-16-12288)，放进被打标目录就是 Low(S-1-16-4096)）——把应用移到未被标记的目录（如 C:\\Rokit，或安装到 Program Files）运行即可恢复自动调起。');
    } else {
      logger.info('[startup] integrity detection inconclusive (whoami 输出中找不到 S-1-16-* 完整性 SID)');
    }
  } catch (_e) { /* 检测失败不影响启动 */ }
  store = new Store(path.join(app.getPath('userData'), 'ai-launch-master.db'));
  stageMark('store-init');

  // v1.29（ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001）：把公众号凭据 store 注入加密模块，
  //   使 safeStorage 密文能落到 settings_kv（SQLite）。必须在 store 创建之后。
  try { wechatCredentialStore.setStore(store); } catch (_e) {}

  // v1.30（ROKIT-STAGE3-DESKTOP-ACCOUNT-INTEGRATION-001）：把 store 注入账号模块。
  //   账号令牌密文与设备 ID 都落在 settings_kv（**独立 key**，不与公众号凭据混淆）。
  try { accountCredentialStore.setStore(store); } catch (_e) {}

  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：给发布权限闸门注入依赖。
  //   闸门需要「账号会话模块」（登录状态 / 刷新）与「账号 API 模块」（真实 HTTP）。
  //   必须在 store 注入之后（闸门内部要读本机密文凭据取 Access Token）。
  try {
    publishPermission.setSession(accountSession);
    publishPermission.setApi(require('./account-api'));
  } catch (_e) {
    logger.warn('[publish-permission] 注入依赖失败', { error: String((e && e.message) || e) });
  }
  // v1.31：把闸门装到 globalThis 桥接上。
  //   发布函数经 globalThis.__rokitPublishGate 取用闸门 ——
  //   这样「被源码提取出来单独执行」的发布函数（既有测试用 new Function 抠单函数跑）
  //   也能拿到闸门，而不需要 require 或 main.js 作用域变量。
  //   桥接是 fail-closed 的：取不到闸门 ⇒ 拒绝发布。
  try {
    require('./publish-permission-bridge').install(function (platformId, source) {
      return publishPermission.gate(platformId, source);
    });
  } catch (_e) {
    logger.warn('[publish-permission] 桥接安装失败', { error: String((e && e.message) || e) });
  }
  // v1.31：账号退出 / 会话失效 ⇒ 立即清空发布权限缓存（任务 §七「账号退出后立即清除」）
  //
  // v1.32：同一钩子里**追加**统计上传的暂停处理 ——
  //   `setAuthStateClearedHandler` 只能注册一个回调（后注册覆盖先注册），
  //   所以两件事必须合并在同一个函数里，不能各注册一次。
  //   统计上传暂停时**保留**所有未上报的事件（绝不删除）。
  try {
    accountSession.setAuthStateClearedHandler(function (reason) {
      publishPermission.clearCache();
      logger.info('[publish-permission] cache invalidated by auth state change', { reason: String(reason || '') });
      try { publishEventReporter.pause('auth-cleared:' + String(reason || '')); } catch (_e) {}
    });
  } catch (_e) {
    logger.warn('[publish-permission] auth-cleared hook 注册失败', { error: String((e && e.message) || e) });
  }

  // ---------- v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：发布成功统计事件链路 ----------
  //
  //   1) 把 store 注入事件队列（队列落在 SQLite 的 publish_event_queue 表）；
  //   2) 把账号会话注入发射器与上报器（用户 ID 由会话确定；HTTP 走会话的认证请求）；
  //   3) 账号退出 / 会话失效 ⇒ **暂停上传**（**不删除**尚未上报的事件）；
  //   4) 登录成功 / 会话恢复 ⇒ **恢复上传**并立即补传一次。
  try {
    publishEventQueue.setStore(store);
    publishEventEmitter.setSession(accountSession);
    publishEventReporter.setSession(accountSession);
    publishEventReporter.setApi(require('./account-api'));
  } catch (_e) {
    logger.warn('[publish-event] 注入依赖失败', { error: String((e && e.message) || e) });
  }
  // 登录成功 / 会话恢复 ⇒ 恢复上传并立即补传。
  try {
    accountSession.onStatusChange(function (view) {
      try {
        if (view && view.status === 'signed-in') {
          publishEventReporter.resume('signed-in');
        } else if (view && (view.status === 'signed-out' || view.status === 'session-invalid')) {
          publishEventReporter.pause('status:' + view.status);
        }
      } catch (_e) { /* 统计钩子异常不影响账号流程 */ }
    });
  } catch (_e) {
    logger.warn('[publish-event] status hook 注册失败', { error: String((e && e.message) || e) });
  }

  // ---------- v1.33（ROKIT-STAGE6-MESSAGE-FEEDBACK-001）：消息通知与反馈同步 ----------
  //
  //   1) 把 store 与账号会话注入消息服务（缓存写 SQLite；HTTP 走会话的认证请求）；
  //   2) 账号退出 / 会话失效 ⇒ **暂停同步 + 清理该用户的运行态缓存**；
  //   3) 登录成功 / 会话恢复 ⇒ **恢复同步**并立即拉一次。
  try {
    messageService.setStore(store);
    messageService.setSession(accountSession);
  } catch (_e) {
    logger.warn('[message-service] 注入依赖失败', { error: String((e && e.message) || e) });
  }
  try {
    accountSession.onStatusChange(function (view) {
      try {
        if (view && view.status === 'signed-in') {
          messageService.resume('signed-in');
        } else if (view && (view.status === 'signed-out' || view.status === 'session-invalid')) {
          // ★ 退出登录 / 会话失效 ⇒ 停止同步并清理**该用户**的缓存
          //   （messageService.pause 内部按 user_id 清理，绝不影响其他账号）。
          messageService.pause('status:' + view.status);
          // 通知 Renderer 清空未读徽章
          try {
            if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
              mainWindow.webContents.send('message:unread-changed', { unreadCount: 0 });
            }
          } catch (_e2) { /* 主窗口可能已关闭 */ }
        }
      } catch (_e) { /* 消息钩子异常不影响账号流程 */ }
    });
  } catch (_e) {
    logger.warn('[message-service] status hook 注册失败', { error: String((e && e.message) || e) });
  }

  // ---------- v1.34（阶段 7）：统计授权与客户端版本 ----------
  //
  //   1) 把 store 注入授权模块（授权状态本地持久化）；
  //   2) 恢复本地授权状态（**默认未授权** —— 无记录即拒绝）；
  //   3) 登录成功 ⇒ 与服务端对齐授权状态。
  try {
    statConsent.setStore(store);
    statConsent.setLogger(logger);
    tagStats.setLogger(logger);
    statConsent.restoreConsent();
  } catch (_e) {
    logger.warn('[stat-consent] 初始化失败', { error: String((e && e.message) || e) });
  }
  try {
    accountSession.onStatusChange(function (view) {
      try {
        if (view && view.status === 'signed-in') {
          // 登录成功 ⇒ 与服务端对齐授权状态（服务端是权威）
          statConsent.syncConsent().catch(function () { /* ignore */ });
        }
      } catch (_e) { /* 统计钩子异常不影响账号流程 */ }
    });
  } catch (_e) {
    logger.warn('[stat-consent] status hook 注册失败', { error: String((e && e.message) || e) });
  }

  // ---------- 发布记录变更通知 → renderer ----------
  // 存储层只在**数据真正落库之后**才发出 pubs:changed 信号（信号本身不含记录内容），
  // 这里只负责把它安全地转给渲染进程：
  //   - 窗口尚未创建 / 已销毁 / 正在关闭 → 直接跳过，绝不影响写入结果；
  //   - 发送失败（webContents 已失效）→ 静默忽略，同样绝不影响写入结果。
  // renderer 收到后自行重新 listPubs()，因此这里不需要携带任何发布记录数据。
  onPubsChanged(function () {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      var wc = mainWindow.webContents;
      if (!wc || wc.isDestroyed()) return;
      wc.send('pubs:changed');
    } catch (_e) { /* 通知失败不影响写入结果 */ }
  });

  // ★ S3-C2：判定本次启动的存储是否处于"不可用"状态，并给出**分类型**的失败说明。
  //   两种失败必须**区别对待**（措辞与后果都不同）：
  //     (1) 'sqlite-init'：mode === 'error'
  //         数据库初始化失败（原生绑定 ABI 不匹配 / 文件损坏等）——
  //         此时**不切换数据库、不切换数据目录、不退回 JSON**。
  //     (2) 'json-recovery'：mode === 'json' 且 json_recovery.writable === false
  //         JSON 模式强杀恢复失败（正式文件与备份都无法安全采用）——
  //         **不是**数据库初始化失败：存储本身可读，只是数据暂时不可用。
  //         原始文件与候选文件已保留，必须明确告知用户去看数据目录。
  //   两种情况下都**不**以空数据界面继续作为正常应用运行。
  //   ★ 纯函数：只读 storeInfo()，不触碰文件系统，便于直接测试。
  function _storeBootState(info) {
    var si = info || {};
    var rec = si.json_recovery || {};
    if (si.mode === 'error') {
      return {
        broken: true,
        kind: 'sqlite-init',
        title: 'Rokit · 数据库初始化失败',
        message: '数据库初始化失败：' + (si.init_error || '未知原因')
          + '\n\n文件：' + (si.file || '(未知)')
          + '\n\n为避免数据错乱，Rokit 不会切换到其它数据库或数据目录，本次不会启动发布计划调度器。'
      };
    }
    // JSON 恢复失败：mode 仍是 'json'，但写闸门已关闭（jsonWritable === false）。
    if (si.mode === 'json' && rec.writable === false) {
      var dir = si.dir || '';
      return {
        broken: true,
        kind: 'json-recovery',
        title: 'Rokit · 本地数据恢复失败',
        message: '本地数据恢复失败：' + (rec.error || si.init_error || '未知原因')
          + '\n\n原始文件和备份已保留，Rokit 不会删除、改名或覆盖它们。'
          + '\n\n数据目录：' + (dir || '(未知)')
          + '\n\n诊断方式：启动日志中的 [store] recovery 记录，'
          + '或直接查看该目录下的 ai-launch-master-data.json 与同目录的 .bak-* / .tmp-* 文件。'
          + '\n\n为避免用空数据覆盖现场，本次不会启动发布计划调度器，也不会清理计划数据。'
      };
    }
    return { broken: false, kind: 'ok', title: '', message: '' };
  }

  // v1.26：记录**实际**使用的存储信息（文件路径 / 数据目录 / 存储模式 / 驱动）。
  //   驱动无法确定时记为 'unknown'，绝不猜测。
  //   mode='error' 表示数据库初始化失败（例如原生绑定 ABI 不匹配、文件损坏）：
  //   此时**不切换数据库、不切换数据目录、不退回 JSON**，
  //   只给出可理解的提示并停止依赖存储的初始化流程。
  var _storeInfo = (store && typeof store.storeInfo === 'function') ? store.storeInfo() : {};
  try {
    logger.info('[store] ready', {
      file: _storeInfo.file || '',
      dir: _storeInfo.dir || '',
      mode: _storeInfo.mode || 'unknown',
      driver: _storeInfo.driver || 'unknown',
      version: _storeInfo.version
    });
  } catch (_e) {}
  // ★ S3-C2：_storeBroken 现在覆盖**两种**失败（SQLite 初始化失败 / JSON 恢复失败）。
  //   两者都用**各自**的措辞报告（绝不把 JSON 恢复失败说成"数据库初始化失败"），
  //   且**都**会阻断依赖数据的启动流程（计划清理 + 调度器）。
  var _bootState = _storeBootState(_storeInfo);
  var _storeBroken = _bootState.broken;
  if (_storeBroken) {
    var _errMsg = _bootState.message;
    try {
      logger.error('[store] ' + _bootState.kind, {
        file: _storeInfo.file || '',
        dir: _storeInfo.dir || '',
        mode: _storeInfo.mode || '',
        error: (_bootState.kind === 'json-recovery')
          ? ((_storeInfo.json_recovery && _storeInfo.json_recovery.error) || _storeInfo.init_error || '')
          : (_storeInfo.init_error || '')
      });
    } catch (_e) {}
    // ★ S3-C2：JSON 恢复失败时**额外**记录恢复诊断（来源 / 原因 / 遗留文件），便于排查。
    if (_bootState.kind === 'json-recovery') {
      try {
        logger.error('[store] recovery', {
          source: (_storeInfo.json_recovery && _storeInfo.json_recovery.source) || '',
          reason: (_storeInfo.json_recovery && _storeInfo.json_recovery.reason) || '',
          used: (_storeInfo.json_recovery && _storeInfo.json_recovery.used) || '',
          leftovers: (_storeInfo.json_recovery && _storeInfo.json_recovery.leftovers) || [],
          writable: (_storeInfo.json_recovery && _storeInfo.json_recovery.writable)
        });
      } catch (_e) {}
    }
    try {
      const { dialog: _dlg } = require('electron');
      _dlg.showErrorBox(_bootState.title, _errMsg);
    } catch (_e) {}

    // ★ S3-C2：JSON 数据无法恢复 ⇒ **中止本次启动**，不创建主窗口。
    //   理由：此时内存里的数据是空结构，若继续走完启动流程，用户会进入一个
    //   **空数据界面**并以为数据丢了 —— 这正是"不得以空数据界面继续作为
    //   正常应用运行"要禁止的。
    //   ★ 只针对 kind === 'json-recovery'：
    //     - SQLite 初始化失败（sqlite-init）**保持既有行为不变**（仍按原样继续启动）；
    //     - 恢复成功 / 全新安装（ok）根本不会进入本分支。
    //   ★ 中止前**不做**任何清理 / 改名 / 覆盖：正式文件、.bak-*、.tmp-* 全部原样保留。
    //   ★ 用 app.exit() 而**不是** app.quit()：
    //     app.quit() 会触发 before-quit → cleanupAiVoiceFiles() → 误删语音文件
    //     （与单实例锁同款理由，见文件头注释）；app.exit() 不触发 before-quit / will-quit。
    if (_bootState.kind === 'json-recovery') {
      bootAborted = true;
      try {
        logger.error('[store] 启动中止：本地数据无法恢复，不创建主窗口', {
          dir: _storeInfo.dir || '',
          kind: _bootState.kind
        });
      } catch (_e) {}
      try { app.exit(1); } catch (_e) {}
      // app.exit() 之后不再执行本函数后续语句（正常情况下进程即刻结束）；
      // 这里用 return 明确终止 whenReady 回调，**绝不**走到 createWindow()。
      return;
    }
  }
  // 注册抖音开放平台 IPC（依赖 Store 已创建）
  try { require('./douyin-ipc').registerDouyinIpc(ipcMain, store); }
  catch (_e) { logger.warn('[douyin] IPC 注册失败', { error: String(_e && _e.message || _e) }); }

  // v1.7：通用浏览器框架初始化 + 注册 browser:* IPC
  // 允许 execute 任意脚本的平台白名单（仅供测试平台使用，避免被滥用）
  try {
    const _bm = new BrowserManager({ logger: logger });
    browserManager = _bm;
    registerBrowserIpc(ipcMain, {
      browserManager: _bm,
      allowExecutePlatforms: ['browser-test', 'test']
    });
    // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：把权限闸门注入 browser-ipc，
    //   使 browser:publish 也在发布前做服务端权限校验。
    try {
      require('./browser/browser-ipc').setPublishPermissionGate(publishPermission);
    } catch (e) {
      logger.warn('[publish-permission] browser-ipc 闸门注入失败', { error: String((e && e.message) || e) });
    }
    logger.info('[BrowserManager] 已就绪，平台注册列表', { list: require('./browser/PublisherRegistry').list() });

    // v1.X: X (Twitter) 专用发布入口 —— 复用 BrowserManager + XPublisher（phase 1 + phase 2）
    //   与 pubExec 的旧 x adapter（publishers.js adapters.x）分离：专用入口由 BrowserManager
    //   拿到独立 persist:platform-x 窗口、登录检测、找编辑器、React-friendly 填表、媒体上传。
    ipcMain.handle('browser:x-publish', async (_e, payload) => {
      try { return await runXLoginPhase(payload || {}); }
      catch (err) {
        logger.warn('[X] runXLoginPhase 抛错', { error: String((err && err.message) || err) });
        return {
          ok: false,
          status: 'manual',
          error: 'X_PUBLISH_EXCEPTION: ' + String((err && err.message) || err),
          platformId: 'x',
          autoSubmitDisabled: true,
          note: 'X 发布流程异常：' + String((err && err.message) || err) + '。请在窗口手动完成。'
        };
      }
    });

    // v1.x：仅诊断 X 编辑器（不开 fill），用于用户在不开填表时定位光标错位
    ipcMain.handle('browser:x-diag', async (_e, payload) => {
      try {
        if (!browserManager) return { ok: false, error: 'no-browser-manager' };
        var win = browserManager.getPlatformWindow('x');
        if (!win || win.isDestroyed()) return { ok: false, error: 'no-window' };
        var url = '';
        try { url = win.webContents.getURL(); } catch (_e) {}
        if (!/^https:\/\/(x|twitter)\.com/i.test(String(url || ''))) {
          return { ok: false, error: 'wrong-url', url: url, note: '需要先到 https://x.com/compose/post' };
        }
        var XFillScript = require('./browser/platforms/x/XFillScript.js');
        var script = XFillScript.buildXDiagnosticScript({
          selectors: XFillScript.X_COMPOSER_SELECTORS,
          note: (payload && payload.note) || 'manual-diag'
        });
        var r = await browserManager.execute('x', script);
        logger.info('[X] manual diagnostic dump', { url: url, result: r });
        return { ok: true, url: url, result: r };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    });
  } catch (_e) {
    logger.warn('[BrowserManager] 初始化失败', { error: String(_e && _e.message || _e) });
  }
  stageMark('browser-manager');
  // YouTube / Google OAuth 应用级 Client ID / Client Secret 由
  // electron/config/youtube-oauth.local.js 提供（仅 Main Process 可见），
  // 这里**不**注册任何 IPC 暴露 client_secret 给 Renderer
  // 注册视频来源 IPC（VideoSource / VideoAsset 选择与缓存）
  try { require('./video-source').registerVideoSourceIpc(ipcMain); }
  catch (_e) { logger.warn('[video-source] IPC 注册失败', { error: String(_e && _e.message || _e) }); }
  // 注册录屏共享 IPC（capture:list-sources / capture:probe / capture:get-rokit-bounds / demo:save-recording / demo:export-mp4）
  try { aiDemo && aiDemo.attachIpc(ipcMain, { app: app }); }
  catch (_e) { logger.warn('[ai-demo] IPC 注册失败', { error: String(_e && _e.message || _e) }); }

  // ---------- Phase 1：AI Capability Registry / Credential Reference ----------
  // 启动顺序（0005–0008）：创建 Registry → 遗留租约恢复 → 未完成操作恢复 →
  //   一致性校验 → 开放 Resolver。全部在 createWindow() 之前完成，Renderer 不可先调用。
  // 旧槽位（llm-api-key / voice-cred:<providerId>:api-key）仅只读兼容，绝不自动迁移。
  // Repair 006 / R7：启动恢复门闩——恢复全部完成前保持 pending（拒绝建窗）。
  // 独立源码切片执行环境（无模块级门闩变量）保持既有同步建窗行为：
  // 正常 Electron 启动门闩为 pending，此处恒不触发。
  if (startupRecoveryGate !== 'pending' && startupRecoveryGate !== 'failed') {
    createWindow();
  }
  (async function () {
  let _startupRecoveryFailed = false;
  let _startupRecoveryRetryPending = false;
  let _startupRecoveryPendingReason = null;
  startupRecoveryDegraded = false;
  startupRecoveryDiagnostic = null;
  startupRecoveryGate = 'pending';
  startupRecoveryPendingRequest = false;
  try {
    const voiceCredentials = require('./voice/credentials');
    function acquireSharedLegacyLock(key, opts) {
      if (!aiCredentialService || typeof aiCredentialService.acquireLegacyLock !== 'function') {
        return Promise.resolve({ ok: false, reasonCode: 'legacy_lock_unavailable' });
      }
      return aiCredentialService.acquireLegacyLock(key, opts);
    }
    const legacyReader = {
      readLlmApiKey: function () { return secrets.getApiKey(); },
      getLlmProviderId: function () {
        try {
          const s = store && typeof store.getSettings === 'function' ? store.getSettings() : null;
          return (s && s.provider) ? String(s.provider) : '';
        } catch (_e) { return ''; }
      },
      readVoiceKey: function (providerId) {
        if (!voiceLegacyCredentialStore) {
          voiceLegacyCredentialStore = voiceCredentials.createVoiceCredentialStore({
            acquireLegacyLock: acquireSharedLegacyLock
          });
        }
        return voiceLegacyCredentialStore.getApiKey(providerId);
      },
      getVoiceKeyStatus: function (providerId) {
        if (!voiceLegacyCredentialStore) {
          voiceLegacyCredentialStore = voiceCredentials.createVoiceCredentialStore({
            acquireLegacyLock: acquireSharedLegacyLock
          });
        }
        return readLegacyVoiceStatusFromStore(voiceLegacyCredentialStore, providerId);
      }
    };
    aiCredentialService = createAiCredentialService({
      store: store,
      legacyReader: legacyReader,
      onCredentialRefChanged: applyAiCredentialRefChange
    });
    try { setAiCredentialService(aiCredentialService); } catch (_e) {}
    aiCredentialService.registerIpc(ipcMain, {
      isTrustedSender: function (event) {
        try {
          return !!(event && event.sender && mainWindow && !mainWindow.isDestroyed() &&
            event.sender === mainWindow.webContents);
        } catch (_e) { return false; }
      },
      // Repair 009 / N-A：AI 凭据 IPC 统一启动门禁（主进程权威 gate，忽略 Renderer 声明）。
      //   ready 放行；degraded 仅放行只读查询；failed/pending/非法 gate 一律拒绝。
      checkStartupGate: function (channel) {
        try {
          if (typeof startupRecoveryGate === 'undefined') {
            return { ok: false, reasonCode: 'startup_recovery_gate_invalid' };
          }
          var gate = startupRecoveryGate;
          var readChannels = {
            'ai-capability:list': true,
            'ai-credential:list': true,
            'ai-credential:status': true,
            'ai-credential:impact': true
          };
          if (gate === 'ready') return { ok: true };
          if (gate === 'degraded') {
            if (readChannels[channel] === true) return { ok: true };
            return { ok: false, reasonCode: 'startup_recovery_degraded' };
          }
          if (gate === 'failed') return { ok: false, reasonCode: 'startup_recovery_failed' };
          if (gate === 'pending') return { ok: false, reasonCode: 'startup_recovery_pending' };
          return { ok: false, reasonCode: 'startup_recovery_gate_invalid' };
        } catch (_e) {
          return { ok: false, reasonCode: 'startup_recovery_gate_invalid' };
        }
      }
    });
    const aiInit = await aiCredentialService.initialize();
    // Repair 008 / NEW-002 + Final Gap A：initialize() 结果必须 fail-closed。
    //   · 只有明确可识别且 ok===true 才视为初始化成功；
    //   · ok===false && retryable===true → 可重试降级（degraded），保留脱敏诊断；
    //   · ok===false && retryable!==true → 硬失败（failed，fail-closed）；
    //   · undefined / null / {} / 缺少 ok 字段 / 非对象等无法识别的返回值 → 一律硬失败（failed），
    //     不得默认为成功，不得落入 ready、对账或自动恢复。
    const _aiInitRecognized = !!aiInit && typeof aiInit === 'object' && !Array.isArray(aiInit);
    const _aiInitExplicitSuccess = _aiInitRecognized && aiInit.ok === true;
    if (!_aiInitExplicitSuccess) {
      const _aiInitReason = (_aiInitRecognized && (aiInit.reasonCode || aiInit.errorCode)) ||
        (_aiInitRecognized ? 'ai_credential_init_failed' : 'ai_credential_init_result_invalid');
      const _aiInitRetryable = _aiInitRecognized && aiInit.ok === false && aiInit.retryable === true;
      if (_aiInitRetryable) {
        _startupRecoveryRetryPending = true;
        _startupRecoveryPendingReason = _aiInitReason;
        startupRecoveryDiagnostic = {
          reasonCode: _aiInitReason,
          retryable: true,
          degraded: true,
          pending: 0,
          failed: 0,
          retryAction: 'voice-online:credential-recover-pending',
          note: 'degraded start: AI credential initialization retryable failure; explicit retry required'
        };
      } else {
        _startupRecoveryFailed = true;
        _startupRecoveryPendingReason = _aiInitReason;
      }
    }
    try {
      logger.info('[ai-credential] initialized', {
        ok: _aiInitExplicitSuccess,
        recognized: _aiInitRecognized,
        reason: (_aiInitRecognized && aiInit.reasonCode) || 'unknown',
        available: !!(aiCredentialService && aiCredentialService.available)
      });
    } catch (_e) {}
    if (!_startupRecoveryFailed && !_startupRecoveryRetryPending) {
      try {
        const reconciled = await reconcileVoiceAiCredentialRefs();
        logger.info('[ai-credential] voice refs reconciled', {
          ok: !!(reconciled && reconciled.ok),
          updated: (reconciled && reconciled.updated) || 0,
          mismatches: (reconciled && reconciled.mismatches) || 0,
          mismatchProviders: (reconciled && reconciled.mismatchProviders) || [],
          reason: (reconciled && reconciled.reasonCode) || null
        });
      } catch (_e) {}
    }
    // Repair 005 / P0-2 + Repair 006 / R7：真实启动生命周期内扫描并恢复未完成的 replaceRecovery。
    //   恢复返回失败/异常时门闩进入 failed，不得无条件放行建窗。
    //   Repair 008 / NEW-002：AI 初始化已失败（硬失败或可重试降级）时不得继续自动恢复副作用。
    if (!_startupRecoveryFailed && !_startupRecoveryRetryPending) try {
      if (typeof onlineVoicePendingReplaceRecovery === 'function') {
        const _recRes = await onlineVoicePendingReplaceRecovery();
        if (!_recRes || _recRes.ok !== true) {
          const _recReason = (_recRes && (_recRes.reasonCode || _recRes.errorCode)) || 'recover_scan_failed';
          // Repair 007 / ISS-005：区分可重试 pending（读取失败/仍有待恢复项）与硬失败。
          const _recRetryable = !!(_recRes && (
            _recRes.retryable === true ||
            _recRes.readFailed === true ||
            _recReason === 'recover_scan_failed' ||
            _recReason === 'recover_scan_unavailable' ||
            _recReason === 'operation_state_read_failed' ||
            _recReason === 'operation_state_parse_failed' ||
            _recReason === 'operation_state_corrupt' ||
            ((_recRes.pending || 0) > 0 && !((_recRes.failed || 0) > 0))
          ));
          if (_recRetryable) {
            _startupRecoveryRetryPending = true;
            _startupRecoveryPendingReason = _recReason;
            startupRecoveryDiagnostic = {
              reasonCode: _recReason,
              retryable: true,
              degraded: true,
              scanned: (_recRes && _recRes.scanned) || 0,
              recovered: (_recRes && _recRes.recovered) || 0,
              pending: (_recRes && _recRes.pending) || 0,
              failed: (_recRes && _recRes.failed) || 0,
              retryAction: 'voice-online:credential-recover-replace',
              note: 'degraded start: no automatic conflicting recovery; retry explicitly after storage is readable'
            };
          } else {
            _startupRecoveryFailed = true;
          }
          try {
            logger.warn('[online-voice] startup replace recovery incomplete', {
              ok: !!( _recRes && _recRes.ok),
              pending: (_recRes && _recRes.pending) || 0,
              failed: (_recRes && _recRes.failed) || 0,
              reason: (_recRes && _recRes.reasonCode) || null,
              retryable: _recRetryable
            });
          } catch (_e) {}
        }
      }
    } catch (_e) {
      _startupRecoveryFailed = true;
      try { logger.warn('[online-voice] startup replace recovery failed', { error: String((_e && _e.message) || _e) }); } catch (__) {}
    }
  } catch (_e) {
    _startupRecoveryFailed = true;
    try { logger.warn('[ai-credential] 初始化失败', { error: String(_e && _e.message || _e) }); } catch (__) {}
  }

  // Repair 006 / R7 + Repair 007 / ISS-005：恢复门闩结算。
  //   ready：恢复完成；degraded：可重试 pending（安全降级进入界面，保留诊断与重试）；
  //   failed：硬失败，保持 fail-closed（不建窗、不放行挂起请求）。
  startupRecoveryGate = _startupRecoveryFailed ? 'failed' : 'ready';
  if (startupRecoveryGate === 'ready' && _startupRecoveryRetryPending) {
    startupRecoveryGate = 'degraded';
  }
  startupRecoveryDegraded = startupRecoveryGate === 'degraded';
  if (startupRecoveryDegraded) {
    try {
      logger.warn('[startup-recovery] 启动恢复存在可重试待办，降级进入界面（禁止冲突自动恢复）', {
        reason: _startupRecoveryPendingReason || 'unknown',
        diagnostic: startupRecoveryDiagnostic
      });
    } catch (_e) {}
  }
  if (_startupRecoveryFailed) {
    startupRecoveryDiagnostic = {
      reasonCode: (_startupRecoveryPendingReason || (aiCredentialService && aiCredentialService.getInitResult && (aiCredentialService.getInitResult() || {}).reasonCode)) || 'startup_recovery_failed',
      retryable: false,
      degraded: false,
      recoveryPath: '检查 AI 凭据存储与一致性校验结果后重启；若为 replace 恢复失败可经 voice-online:credential-recover-replace 显式恢复'
    };
    try { logger.error('[startup-recovery] 启动恢复失败，主窗口保持未创建（fail-closed）', { diagnostic: startupRecoveryDiagnostic }); } catch (_e) {}
    return;
  }
  createWindow();
  stageMark('window-created');
  // 恢复完成后刷新在 pending 期间挂起的 second-instance / activate 请求。
  if (startupRecoveryPendingRequest) {
    startupRecoveryPendingRequest = false;
    try { ensureMainWindow('startup-recovery-complete'); } catch (_e) {}
  }
  })();
  // attachWindowControls 已在 createWindow() 内部挂载（避免 macOS activate 新窗口漏挂）

  // v1.30（Rokit 账号接入）：恢复上次登录状态。
  //   · 应用启动后读本机 safeStorage 密文凭据 → 向服务端确认会话是否仍有效；
  //   · 会话已失效（过期 / 被吊销 / 账号被禁用）⇒ 清除本地凭据并提示重新登录；
  //   · **平台未启动 / 不可达 ⇒ 保留本地凭据**，不把用户登出（本地功能不受影响）。
  //   ★ 账号**不是**启动的强制条件：本段完全不影响应用可用性。
  try {
    accountSession.restoreSession().then(function (r) {
      try {
        logger.info('[account] session restore', {
          signedIn: !!(r && r.signedIn),
          restored: !!(r && r.restored),
          serviceUnavailable: !!(r && r.serviceUnavailable)
        });
      } catch (_e) {}
      // v1.32（阶段 5）：启动**恢复队列并继续上报**。
      //   · 无论登录与否都启动轮询（未登录时轮询只是空转，不发任何请求）；
      //   · 已登录时第一次轮询会立即补传上次退出前未上报的事件。
      //   ★ 启动上报器**绝不影响**应用启动（失败静默）。
      try {
        publishEventReporter.start({});
        if (r && r.signedIn) publishEventReporter.resume('session-restored');
      } catch (_e) {
        try { logger.warn('[publish-event] 启动上报器失败', { error: String((e && e.message) || e) }); } catch (_e) {}
      }
      // v1.33（阶段 6）：启动**消息同步轮询**。
      //   · 无论登录与否都启动（未登录时轮询只是空转，不发任何请求）；
      //   · 已登录时第一次轮询会立即拉取消息与反馈，恢复上次退出前的缓存。
      //   ★ 启动同步器**绝不影响**应用启动（失败静默）。
      try {
        messageService.start({});
        if (r && r.signedIn) messageService.resume('session-restored');
      } catch (_e) {
        try { logger.warn('[message-service] 启动同步失败', { error: String((e && e.message) || e) }); } catch (_e) {}
      }
    }).catch(function (e) {
      try { logger.warn('[account] session restore failed', { error: String((e && e.message) || e) }); } catch (_e) {}
      try { publishEventReporter.start({}); } catch (_e) {}
      try { messageService.start({}); } catch (_e) {}
    });
  } catch (e) {
    try { logger.warn('[account] session restore failed', { error: String((e && e.message) || e) }); } catch (_e) {}
    try { publishEventReporter.start({}); } catch (_e) {}
    try { messageService.start({}); } catch (_e) {}
  }

  // v1.5：应用启动后自动跑一次主推队列选择
  try {
    queue.schedule(store).then(function (r) {
      if (r && r.main) logger.info('[queue] main selected', { main: r.main, demoted: r.demoted, promoted: r.promoted });
    }).catch(function (e) { logger.warn('[queue] schedule failed', { error: String((e && e.message) || e) }); });
  } catch (_e) {}

  // v1.23：唯一主推自愈。旧版本主推只在界面内存里互斥，库里可能留下多条
  // queue='主推' 的脏数据；这里在启动时收敛为至多一条（保留最早登记的）。
  try {
    if (_storeBroken) {
      logger.warn('[works] 未启动唯一主推自愈：存储不可用', { kind: _bootState.kind });
    } else {
      var _mainFix = store.ensureSingleMain();
      if (_mainFix && _mainFix.repaired && _mainFix.repaired.length) {
        logger.warn('[works] 修复多条主推脏数据', { keep: _mainFix.main, repaired: _mainFix.repaired });
      }
    }
  } catch (_e) { logger.warn('[works] ensureSingleMain failed', { error: String((_e && _e.message) || _e) }); }

  // v1.24：清理「首秀计划」孤儿配置。
  //   作品被删除后可能残留指向已删除作品的 plan_stages；这里在启动时清掉，
  //   避免全局「发布计划」视图出现无主的阶段。
  //   注意：只清配置层；已执行任务历史保留，绝不因清理而伪造发布状态。
  try {
    if (!_storeBroken) {
      var _planPurge = store.purgeOrphanPlans();
      if (_planPurge && _planPurge.removed) {
        logger.warn('[plan] 清理孤儿计划配置', { removed: _planPurge.removed });
      }
    } else {
      // ★ S3-C2：存储不可用时**不**清理计划数据（清理会写盘，可能覆盖强杀现场）。
      logger.warn('[plan] 未清理孤儿计划配置：存储不可用', { kind: _bootState.kind });
    }
  } catch (_e) { logger.warn('[plan] purgeOrphanPlans failed', { error: String(_e && _e.message || _e) }); }

  // v1.25：启动首秀计划调度器（v1.26：不再依赖全局总开关）。
  //   - 启动时先把上次退出遗留的 running 任务重新排队（绝不假定成功），
  //     再扫描一次，把关闭期间到期的任务补上；
  //   - 应用退出时（before-quit）停止，关闭期间不会有任何任务被执行；
  //   - 常驻 'real' 模式：real_only=1（用户在该阶段显式勾选「自动发布」）的任务
  //     才会走真实执行器，且必须通过发布前幂等检查；其余任务一律走本地模拟执行器，
  //     绝不触碰 YouTube / 微信公众号的真实发布接口。
  try {
    if (_storeBroken) {
      // ★ S3-C2：区分两种失败（JSON 恢复失败不是"存储初始化失败"）。
      logger.warn('[plan-scheduler] 未启动：存储不可用', {
        kind: _bootState.kind,
        error: (_bootState.kind === 'json-recovery')
          ? ((_storeInfo.json_recovery && _storeInfo.json_recovery.error) || _storeInfo.init_error || '')
          : (_storeInfo.init_error || '')
      });
    } else {
      const { createPlanScheduler } = require('./plan-scheduler');
      const { createGithubPlanExecutor } = require('./plan-github-executor');
      const { createYoutubePlanExecutor } = require('./plan-youtube-executor');
      const { createWechatPlanExecutor } = require('./plan-wechat-executor');
      planScheduler = createPlanScheduler({
        getStore: function () { return store; },
        // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：定时发布的发布权限闸门。
        //   真实执行前会**跳过缓存**重新向服务端校验（见 plan-scheduler.js）。
        permissionGate: publishPermission,
        // v1.26：总开关已移除 → 调度器常驻 real 模式。
        //   真实执行资格仍由任务自身的 real_only（阶段勾选「自动发布」）+ 平台适配器
        //   + 发布前幂等检查决定；未勾选自动发布的平台依旧只做本地模拟执行。
        executorKind: 'real',
        // 逾期计划：启动时暂停关闭期间到期的真实任务，交由用户在提醒中选择处理
        holdMissedOverdueOnStart: true,
        realExecutors: {
          github: createGithubPlanExecutor({
            getStore: function () { return store; },
            // 直接复用普通自动发布的 GitHub 发布入口：
            //   文章提交 githubPutFile（github:put-file 同一实现）
            //   视频 + 封面 githubPutVideo（github:put-video 同一实现）
            //   在线阅读页面 githubPublishPages（github:publish-pages 同一实现）
            // 首秀计划只负责到期触发与发布记录，不重新实现发布逻辑。
            publishFile: githubPutFile,
            publishVideo: githubPutVideo,
            publishPages: githubPublishPages,
            // 作品最新成品视频（settings_kv）：计划快照为空时的只读回退。
            //   读取时再次做白名单 + 文件存在性校验；映射缺失 → 纯文章（明确标注）。
            resolveWorkFinalVideo: getWorkFinalVideo
          }),
          // YouTube 首秀计划：复用普通自动发布的同一上传入口（pubExecYouTube）。
          //   pubExecYouTube 内部已封装成品视频白名单校验、OAuth 取令牌与刷新、
          //   scope 检查、Resumable 分块上传与实际可见性如实上报；执行器只负责
          //   「何时传、传什么、结果怎么记」，不实现第二套上传逻辑。
          //   后台执行不依赖渲染窗口（不订阅 youtube:upload-progress）。
          youtube: createYoutubePlanExecutor({
            getStore: function () { return store; },
            publishVideo: pubExecYouTube,
            // 作品最新成品视频（settings_kv）：计划快照为空时的只读回退。
            resolveWorkFinalVideo: getWorkFinalVideo,
            // OAuth 令牌预检：未授权 / 过期 / 缺 youtube.upload 权限时，
            //   执行器直接转 needs_review（后台不弹 OAuth 窗口）。
            getToken: function () { return oauth.getValidAccessToken('youtube'); },
            // v12：本次实际发布账号（YouTube 频道名）—— 复用既有 oauth.status 接口，
            //   取不到就留空（**绝不影响发布结果**，不引入新的 OAuth 架构）。
            getAccount: function () { return oauth.status('youtube'); }
          }),
          // 微信公众号首秀计划：**只创建草稿**，不正式发表、不群发。
          //   复用普通公众号发布的同一草稿入口（wechat.createDraft）：
          //   内部已封装 access_token 获取与 40001/42001 自动刷新、
          //   标题 / 正文长度校验、正文转公众号 HTML、摘要截断、封面绑定。
          //   凭据走同一份 _directWechatRead（与 wechat:draft-create 完全一致），
          //   保证后台执行与界面手动发布用的是完全相同的账号配置。
          //   ★ 绝不调用 freepublish/submit（正式发表）与任何群发接口。
          wechat: createWechatPlanExecutor({
            getStore: function () { return store; },
            createDraft: async function (payload) {
              // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：定时发布的公众号草稿路径。
              //   执行器**直接调用本函数**（不经 IPC）⇒ 闸门必须在这里，
              //   否则后台定时任务会绕过权限校验。
              var wechatPlanGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'wechat', 'plan:wechat:createDraft');
              if (!wechatPlanGate.allowed) {
                logger.warn('[plan:wechat] 定时发布被权限闸门拒绝', {
                  reason: wechatPlanGate.reason,
                  permission: wechatPlanGate.permission
                });
                return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('wechat', wechatPlanGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'wechat' });
              }
              const direct = await _directWechatRead();
              // 传输层结果判定（只影响本执行器，不改动 wechat.js 与普通发布链路）：
              //   草稿请求（/draft/add）出现网络中断 / 5xx 时，公众号侧**可能已经创建了草稿**
              //   （只是响应没有回来）→ 结果不确定 → 标记 error='NETWORK'，
              //   由执行器转 needs_review（人工核实），绝不自动重建，避免重复草稿。
              //   参数校验失败、令牌获取失败、4xx 与微信 errcode 明确拒绝 → 确定没建草稿。
              let transportUncertain = false;
              const res = await wechat.createDraft(direct, payload, function (url, options) {
                const isDraftCall = String(url || '').indexOf('/draft/add') >= 0;
                return fetchWithTimeout(url, options, 15000).then(function (r) {
                  if (isDraftCall && r && Number(r.status) >= 500) transportUncertain = true;
                  return r;
                }, function (e) {
                  if (isDraftCall) transportUncertain = true;
                  throw e;
                });
              });
              if (transportUncertain && res && res.status === 'api_error' && !res.error) {
                res.error = 'NETWORK';
                res.note = '草稿创建请求中断（网络 / 服务端异常），无法确认公众号侧是否已创建草稿：'
                  + String(res.note || '');
              }
              return res;
            }
          })
        },
        logger: logger
      });
      const _ps = planScheduler.start();
      logger.info('[plan-scheduler] started', { running: _ps.running, interval_ms: _ps.interval_ms, mode: _ps.mode });
    }
  } catch (e) {
    logger.warn('[plan-scheduler] start failed', { error: String((e && e.message) || e) });
  }

  // v1.5：检测到 SQLite 里仍有明文 API Key 时，自动后台迁移（不阻塞 UI）
  try {
    secrets.migratePlaintextApiKey(store).then(function (m) {
      if (m && m.migrated) logger.info('[secrets] plaintext migration', m);
    }).catch(function (e) { logger.warn('[secrets] migration failed', { error: String((e && e.message) || e) }); });
  } catch (_e) {}

  // v1.21：清理旧版独立凭据槽位（github-pat / youtube-api-key）。
  //   github-pat 若为老用户唯一凭据，会先迁移进 oauth-github 再删，避免 GitHub 发布失效。
  // v1.25：同时清理旧版独立在线 TTS 槽位（openai-tts-api-key / elevenlabs-tts-api-key），
  //   不迁移、不影响 llm-api-key。
  try {
    secrets.purgeLegacySecretSlots().then(function (r) {
      if (r && (r.githubPat !== 'absent' || r.youtubeApiKey !== 'absent' || r.openaiTts !== 'absent' || r.elevenlabsTts !== 'absent')) {
        logger.info('[secrets] legacy secret slots purged', r);
      }
    }).catch(function (e) { logger.warn('[secrets] purge legacy slots failed', { error: String((e && e.message) || e) }); });
  } catch (_e) {}

  // v1.25（ROKIT-LEGACY-TTS-CLEANUP-001）：清理旧版独立在线 TTS 的非敏感配置行
  //   （settings_kv: onlineTtsConfig.openai-tts / onlineTtsConfig.elevenlabs-tts）。
  //   仅清理固定旧键，幂等；失败只记日志，不阻断启动。
  try {
    const r = legacyTtsCleanup.purgeLegacyOnlineTtsConfig(store);
    if (r && (r.cleaned.length || r.failed.length)) {
      logger.info('[legacy-tts-cleanup] onlineTtsConfig purged', r);
    }
  } catch (e) {
    logger.warn('[legacy-tts-cleanup] purge failed', { error: String((e && e.message) || e) });
  }

  // v1.29（ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001）：公众号凭据一次性迁移
  //   旧版：AppID / AppSecret 以**明文**存于 keytar 槽位
  //   新版：safeStorage 密文存 settings_kv（主存）+ keytar 密文镜像
  //   顺序：先写密文 → 再验证可解密 → 才算迁移成功；失败时旧数据原样保留（不假装成功）。
  //   幂等：每次启动都跑；已有可用密文时直接跳过，不覆盖用户凭据。
  try {
    wechatCredentialStore.migrateLegacyPlaintext().then(function (r) {
      if (r && r.migrated) {
        logger.info('[wechat-credentials] legacy plaintext migrated to safeStorage', {
          reason: r.reason, fields: r.fields
        });
      } else if (r && r.reason === 'safe-storage-unavailable') {
        // 系统加密不可用 —— 明确告警（不退回明文，也不假装已保护）
        logger.warn('[wechat-credentials] migration skipped: system encryption unavailable', {
          error: r.error
        });
      } else if (r && (r.reason === 'encrypt-failed' || r.reason === 'verify-failed')) {
        logger.warn('[wechat-credentials] migration failed; legacy credentials kept intact', {
          reason: r.reason, error: r.error
        });
      }
    }).catch(function (e) { logger.warn('[wechat-credentials] migration failed', { error: String((e && e.message) || e) }); });
  } catch (_e) {}

  app.on('activate', () => {
    // v1.27（批次 1c-D / 1c-E-FIX）：macOS 点 dock 图标 / 应用重新激活
    // 主窗口恢复判据已抽到共享函数 ensureMainWindow()：
    //   · 主窗口正在创建时只挂起聚焦请求，不重复创建；
    //   · 主窗口不存在或已销毁时重新创建主窗口；创建失败局部记录且不外泄。
    // 与 second-instance 共用同一套判定：修复前重建逻辑只存在于 activate，
    // Windows 上 activate 不可达，形成了平台盲区。
    // 不使用 getAllWindows() 判断：独立辅助窗口存活不应阻止主窗口恢复。
    // window-all-closed 的平台策略保持不变。
    try { ensureMainWindow('activate'); } catch (_e) {}
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// v1.25：应用关闭时停止模拟调度器 —— 关闭期间不执行任何任务。
//   （window-all-closed → app.quit() → before-quit 也会走到这里）
app.on('before-quit', () => {
  try {
    if (planScheduler) planScheduler.stop();
  } catch (_e) {}
  // 应用正常关闭 → 清除遗留的 AI 生成语音文件（只清 AI 生成物，用户原始音源不动）。
  //   失败静默，绝不影响退出流程。
  try {
    if (aiVoiceCleanup && typeof aiVoiceCleanup.cleanupAiVoiceFiles === 'function') {
      aiVoiceCleanup.cleanupAiVoiceFiles();
    }
  } catch (_e) {}
});

ipcMain.handle('wechat:upload-video', async (_e, payload) => {
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：公众号永久视频素材上传
  //   （POST /material/add_material?type=video）—— 写入公众号素材库，同样是对外写操作。
  var wcuGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'wechat', 'wechat:upload-video');
  if (!wcuGate.allowed) {
    logger.warn('[wechat:upload-video] 上传被权限闸门拒绝', { reason: wcuGate.reason, permission: wcuGate.permission });
    return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('wechat', wcuGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'wechat' });
  }
  const data = payload || {};
  let filePath = data.filePath || '';
  if (!filePath && data.assetId && videoSource && typeof videoSource.getInternalAsset === 'function') {
    var internal = videoSource.getInternalAsset(data.assetId);
    if (internal && internal.filePath) filePath = internal.filePath;
  }
  if (!filePath) return { ok: false, note: '缺少视频文件路径' };
  if (!fs.existsSync(filePath)) return { ok: false, note: '视频文件不存在：' + filePath };
  var stat = fs.statSync(filePath);
  var MAX_VIDEO = 20 * 1024 * 1024;
  if (stat.size > MAX_VIDEO) {
    return { ok: false, note: '视频超过 20MB 上限（公众号要求永久素材）', size: stat.size, max: MAX_VIDEO };
  }
  var buf = fs.readFileSync(filePath);
  var filename = path.basename(filePath);
  var mime = data.mime || 'video/mp4';
  var direct = await _directWechatRead();
  return wechat.uploadVideoMaterial(
    direct,
    {
      buffer: buf,
      filename: filename,
      mime: mime,
      title: data.title || '',
      introduction: data.introduction || ''
    },
    function (url, options) { return fetchWithTimeout(url, options, 120000); }
  );
});

ipcMain.handle('wechat:publish-video', async (_e, payload) => {
  // v1.31（ROKIT-STAGE4-PUBLISH-PERMISSION-001）：公众号群发视频
  //   （POST /cgi-bin/message/mass/sendall —— 向**全部粉丝**群发，影响面最大）。
  //   当前渲染层未接线，但通道对外暴露 ⇒ 闸门必须在这里。
  var wcvGate = await (function (_pg, _pPlatform, _pSource) {
      if (typeof _pg !== 'function') {
        return { allowed: false, reason: 'PERMISSION_GATE_UNAVAILABLE', code: 'PERMISSION_GATE_UNAVAILABLE',
                 permission: '', message: '发布权限校验模块不可用，已阻止联网发布。', platformId: _pPlatform };
      }
      return _pg(_pPlatform, _pSource);
    })(globalThis.__rokitPublishGate, 'wechat', 'wechat:publish-video');
  if (!wcvGate.allowed) {
    logger.warn('[wechat:publish-video] 发布被权限闸门拒绝', { reason: wcvGate.reason, permission: wcvGate.permission });
    return (typeof globalThis.__rokitPublishDeniedResult === 'function'
        ? globalThis.__rokitPublishDeniedResult('wechat', wcvGate)
        : { status:'denied', ok:false, error:'PERMISSION_GATE_UNAVAILABLE', permission:'',
            note:'发布权限校验模块不可用，已阻止联网发布。', detail:'发布权限校验模块不可用，已阻止联网发布。',
            platformId:'wechat' });
  }
  const data = payload || {};
  const direct = await _directWechatRead();
  // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：**这里不产生成功事件**。
  //   publishVideoMessage 返回的 status='publishing' 只表示微信**已受理**群发请求
  //   （拿到了 msg_id），不代表群发已完成。
  //   ⇒ 成功事件只在「状态轮询确认 success」时产生（见 wechat:publish-status）。
  return wechat.publishVideoMessage(direct, data, (url, options) => fetchWithTimeout(url, options, 15000));
});
