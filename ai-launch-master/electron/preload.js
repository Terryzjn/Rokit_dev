// Rokit · 预加载脚本：向渲染进程安全暴露能力（v1.5 增量）
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 窗口控制（v1.5 自定义无边框顶栏）
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximizeToggle: () => ipcRenderer.invoke('window:maximize-toggle'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  onWindowMaximizeChanged: (cb) => {
    const listener = function (_e, isMax) { try { cb(!!isMax); } catch (_e) {} };
    ipcRenderer.on('window:maximize-changed', listener);
    return function () { ipcRenderer.removeListener('window:maximize-changed', listener); };
  },
  // 设置（BYOK）
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  // v1.5 凭据（OS 凭据管理器）
  secretsSetApiKey: (v) => ipcRenderer.invoke('secrets:set-api-key', v),
  secretsClearApiKey: () => ipcRenderer.invoke('secrets:clear-api-key'),
  secretsStatus: () => ipcRenderer.invoke('secrets:status'),
  // 第二阶段：自定义模型额外请求 Header（值只写安全存储，读取仅状态/名称）
  llmConfigStatus: () => ipcRenderer.invoke('llm-config:status'),
  llmConfigSetCustomHeaders: (headers) => ipcRenderer.invoke('llm-config:set-custom-headers', headers || {}),
  llmConfigClearCustomHeaders: () => ipcRenderer.invoke('llm-config:clear-custom-headers'),
  // v1.21：GitHub Token / YouTube Data API Key 的写入 IPC 已移除 ——
  //   GitHub Token 改由 oauth:save-credential 写入（设置 → GitHub 发布）；
  //   YouTube 改用 Google 官方 OAuth 授权（设置 → YouTube 发布）。
  //   secretsMigratePlaintext 同步移除：renderer 从未调用，启动迁移由 main 直调。
  // v1.25：旧版独立在线 TTS（OpenAI TTS / ElevenLabs TTS）IPC 已移除。
  // 主推队列
  queueSchedule: () => ipcRenderer.invoke('queue:schedule'),
  // 旧版 AI 反馈分析（采集 / 分析 / 列表）
  // ★ v1.34（ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001）：改名到 `feedback:legacy-ai:*`
  //   命名空间 —— 原 `feedback:list` 与阶段 6 的账号反馈通道**同名**，
  //   且本处与下方的 `feedbackList`（阶段 6）**同名键互相覆盖**。
  //   旧功能当前**无界面入口**（引用数为 0），改名不影响任何在用行为。
  feedbackLegacyAiCollect: (payload) => ipcRenderer.invoke('feedback:legacy-ai:collect', payload),
  feedbackLegacyAiAnalyze: (payload) => ipcRenderer.invoke('feedback:legacy-ai:analyze', payload),
  feedbackLegacyAiList: (workId) => ipcRenderer.invoke('feedback:legacy-ai:list', { workId: workId }),
  feedbackLegacyAiListClusters: (workId) => ipcRenderer.invoke('feedback:legacy-ai:list-clusters', { workId: workId }),
  feedbackLegacyAiSummarize: (workId) => ipcRenderer.invoke('feedback:legacy-ai:summarize', { workId: workId }),
  // 录制（renderer 负责 MediaRecorder，main 负责写盘）
  recorderListSources: () => ipcRenderer.invoke('recorder:list-sources'),
  recorderStart: (opts) => ipcRenderer.invoke('recorder:start', opts),
  recorderAppendChunk: (sessionId, chunk) => ipcRenderer.invoke('recorder:append-chunk', { sessionId: sessionId, chunk: chunk }),
  recorderStop: (sessionId) => ipcRenderer.invoke('recorder:stop', { sessionId: sessionId }),
  recorderDiscard: (sessionId) => ipcRenderer.invoke('recorder:discard', { sessionId: sessionId }),
  recorderListSessions: () => ipcRenderer.invoke('recorder:list-sessions'),
  recorderProbe: (path) => ipcRenderer.invoke('recorder:probe', { path: path }),
  // 手动录屏控制条（独立窗口）：主窗口 renderer 显示/隐藏控制条 + 推送录制状态
  //   payload.focus === false ⇒ 只显示不抢焦点（录屏开始前刚激活目标窗口时使用）
  recorderControlsShow: (payload) => ipcRenderer.invoke('recorder-controls:show', payload || {}),
  recorderControlsHide: () => ipcRenderer.invoke('recorder-controls:hide'),
  recorderControlsSetState: (payload) => ipcRenderer.invoke('recorder-controls:set-state', payload || {}),
  recorderControlsState: () => ipcRenderer.invoke('recorder-controls:state'),
  // 控制条点击 → 主进程转发回主窗口 renderer
  onRecorderControlsCommand: (callback) => {
    const listener = (_event, action) => {
      try { callback(String(action || '')); } catch (_e) {}
    };
    ipcRenderer.on('recorder-controls:command', listener);
    return () => ipcRenderer.removeListener('recorder-controls:command', listener);
  },
  // 录屏共享能力（保存 / MP4 导出）
  demoSaveRecording: (payload) => ipcRenderer.invoke('demo:save-recording', payload),
  // 保留录屏：把临时录屏移动到 userData/videos（只传 assetId，不传路径）
  demoRetainRecording: (assetId) => ipcRenderer.invoke('demo:retain-recording', { assetId: assetId }),
  demoExportMp4: (payload) => ipcRenderer.invoke('demo:export-mp4', payload),
  // v1.19：录制区域 + 隐私保护
  captureListSources: () => ipcRenderer.invoke('capture:list-sources'),
  captureProbe: (payload) => ipcRenderer.invoke('capture:probe', payload || {}),
  // v1.20：返回 Rokit 主窗口的真实屏幕坐标（用于 preview 与录制边界校验）
  captureGetRokitBounds: () => ipcRenderer.invoke('capture:get-rokit-bounds'),
  // 目标软件录屏：让用户选定要录制的目标窗口（主进程复用既有选择器，候选已排除 Rokit 自身）
  captureChooseTargetSource: () => ipcRenderer.invoke('capture:choose-target-source'),
  // 目标软件录屏：目标窗口是否仍然存在（轻量探测，不取缩略图）
  captureSourceAlive: (payload) => ipcRenderer.invoke('capture:source-alive', payload || {}),
  // 视频后处理（ffmpeg-static）
  videoProcess: (input, opts) => ipcRenderer.invoke('video:process', { input: input, opts: opts }),
  videoMetadata: (input) => ipcRenderer.invoke('video:metadata', { input: input }),
  videoTranscode: (input, opts) => ipcRenderer.invoke('video:transcode', { input: input, opts: opts }),
  videoThumb: (input, opts) => ipcRenderer.invoke('video:thumb', { input: input, opts: opts }),
  videoAvailable: () => ipcRenderer.invoke('video:available'),
  // VideoSource（本地视频选择）—— Renderer 只拿 fileName/fileSize/duration；filePath 不暴露
  videoPickLocal: () => ipcRenderer.invoke('video:pick-local'),
  videoGetInternalAsset: (assetId) => ipcRenderer.invoke('video:get-internal-asset', assetId),
  videoReadStream: (assetId) => ipcRenderer.invoke('video:read-stream', assetId),
  videoExtractFrame: (assetId, atSeconds, opts) => ipcRenderer.invoke('video:extract-frame', Object.assign({ assetId: assetId, atSeconds: atSeconds }, opts || {})),
  videoClearInternalAsset: (assetId) => ipcRenderer.invoke('video:clear-internal-asset', assetId),
  // 成品视频合成（冻结插入 + 字幕烧录 + AI 配音混音）。
  //   segments 必须来自字幕轨道上的实际片段（text + outStart/outEnd），不读字幕素材库。
  captionBurnFinal: (payload) => ipcRenderer.invoke('caption:burn-final', payload || {}),
  // 读取已合成的成品视频字节（渲染层用 Blob URL 播放）
  captionReadFinal: (filePath) => ipcRenderer.invoke('caption:read-final', filePath),
  // 「保存视频」：弹出原生保存对话框，把成品 MP4 复制到用户自选位置
  captionSaveFinal: (payload) => ipcRenderer.invoke('caption:save-final', payload || {}),
  // GitHub L1 直发
  githubPutFile: (opts) => ipcRenderer.invoke('github:put-file', opts),
  githubPutVideo: (payload) => ipcRenderer.invoke('github:put-video', payload || {}),
  githubPagesStatus: () => ipcRenderer.invoke('github:pages-status'),
  githubPublishPages: (payload) => ipcRenderer.invoke('github:publish-pages', payload || {}),
  githubProbe: () => ipcRenderer.invoke('github:probe'),
  githubPickRepo: () => ipcRenderer.invoke('github:pick-repo'),
  // 渠道健康度批量探测
  channelsHealth: (channels) => ipcRenderer.invoke('channels:health', channels),
  // 作品
  listWorks: () => ipcRenderer.invoke('works:list'),
  saveWork: (w) => ipcRenderer.invoke('works:save', w),
  deleteWork: (id) => ipcRenderer.invoke('works:delete', id),
  // v1.22.6：删除作品时的关联视频处理（新增通道，原有 deleteWork 不变）
  //   finalVideoRefs：只读查询该作品关联视频是否被其它作品 / 草稿引用
  //     （用于删除确认界面的提示文案）
  //   deleteWithVideo：删除作品 + 回收「最后引用」的 <userData>/work-videos/ 归档视频
  //     引用判断与文件删除全部在主进程完成，Renderer 不读磁盘、不数引用数量。
  finalVideoRefs: (workId) => ipcRenderer.invoke('works:final-video-refs', workId),
  deleteWithVideo: (workId) => ipcRenderer.invoke('works:delete-with-video', workId),
  // 唯一主推：setMainWork 设为主推（原主推自动降级），clearMainWork 取消主推
  setMainWork: (id) => ipcRenderer.invoke('works:set-main', id),
  clearMainWork: (id) => ipcRenderer.invoke('works:clear-main', id),
  // v1.8：我的作品 → GitHub 数据刷新（仅更新 star，全量并发 + 单点失败保留旧数据）
  //   保留向后兼容（旧签名不变）；新链路请用下面的 scheduleStatsRefresh。
  refreshGithubStats: (works) => ipcRenderer.invoke('works:refresh-github-stats', works),
  // ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001：后台调度刷新（**不等待网络**）。
  //   主进程立即返回 { ok:true, scheduled:true|false }，真实统计结果稍后通过
  //   'works:stats-updated' 推送回渲染层（见 onStatsUpdated）。
  scheduleStatsRefresh: (payload) => ipcRenderer.invoke('works:schedule-stats-refresh', payload),
  // 后台统计结果推送（主进程 → renderer）：payload = { updates:[...], done:true }
  //   返回取消订阅函数。
  onStatsUpdated: (cb) => {
    if (typeof cb !== 'function') return function () {};
    const listener = function (_event, payload) { try { cb(payload); } catch (_e) {} };
    ipcRenderer.on('works:stats-updated', listener);
    return function () { ipcRenderer.removeListener('works:stats-updated', listener); };
  },
  // 发布记录
  listPubs: () => ipcRenderer.invoke('pubs:list'),
  addPub: (r) => ipcRenderer.invoke('pubs:add', r),
  // 删除发布记录：只传稳定唯一标识（记录行 id / pub_key），不传作品 id 或平台 id
  deletePubs: (targets) => ipcRenderer.invoke('pubs:delete', targets),
  // 撤销「标记已发布」：只传完整的新格式四段式手动键 manual|<platform_id>|<scope>|<op_id>
  //   （自动发布记录 / 首秀计划记录 / 旧三段式历史键会被主进程拒绝，删不到）
  revokePub: (pubKey) => ipcRenderer.invoke('pubs:revoke', pubKey),
  // 发布记录变更通知（主进程 → renderer）：
  //   主进程只在发布记录**真正落库之后**发这个信号，且**不携带记录内容**；
  //   renderer 收到后自行调用 listPubs() 重新读取，避免两端口径漂移。
  // 返回取消监听的函数（调用后不再收到通知）。
  onPubsChanged: (cb) => {
    if (typeof cb !== 'function') return function () {};
    const listener = function () { try { cb(); } catch (_e) {} };
    ipcRenderer.on('pubs:changed', listener);
    return function () { ipcRenderer.removeListener('pubs:changed', listener); };
  },
  // 首秀计划：计划配置（阶段）+ 平台执行任务
  // 本阶段只做持久化与跨作品查询，不触发任何真实平台发布
  planList: (workId) => ipcRenderer.invoke('plan:list', workId),
  planSave: (workId, stages) => ipcRenderer.invoke('plan:save', workId, stages),
  // 更新某个阶段对成品视频的引用（只改 plan_stages.copy 里的 videoPath）
  //   ★ 与 planSave 严格分离：绝不整份重存计划（那会新建 / 更新 / 取消 plan_tasks）。
  //   · 阶段必须已存在：不存在直接返回失败，绝不自动创建阶段。
  //   · 只更新 copy[platformId].videoPath，其余快照数据一律保留。
  planSetStageVideoRef: (workId, stageId, platformId, videoPath) => ipcRenderer.invoke('plan:set-stage-video-ref', workId, stageId, platformId, videoPath),
  planDeleteStage: (workId, stageId) => ipcRenderer.invoke('plan:delete-stage', workId, stageId),
  // 删除整份计划（只影响该作品；未执行任务取消，已执行历史与发布记录保留）
  planDelete: (workId) => ipcRenderer.invoke('plan:delete', workId),
  planTasks: (workId) => ipcRenderer.invoke('plan:tasks', workId),
  planAll: () => ipcRenderer.invoke('plan:all'),
  planCancelTask: (workId, taskId) => ipcRenderer.invoke('plan:cancel-task', workId, taskId),
  planUpdateTask: (workId, taskId, patch) => ipcRenderer.invoke('plan:update-task', workId, taskId, patch),
  planReassign: (fromOwner, toOwner) => ipcRenderer.invoke('plan:reassign', fromOwner, toOwner),
  // v1.25：模拟调度器状态（只读；不提供任何手动触发执行的接口）
  planSchedulerStatus: () => ipcRenderer.invoke('plan:scheduler-status'),
  // v1.26：存储信息（只读）：当前数据库文件 / 数据目录 / 存储模式与驱动
  planStoreInfo: () => ipcRenderer.invoke('plan:store-info'),
  // v1.26：把一条模拟完成的任务重新排队 → 进入「等待真实执行」（只允许模拟任务）
  planRequeueSimulated: (workId, taskId, opts) => ipcRenderer.invoke('plan:requeue-simulated', workId, taskId, opts || {}),
  // v1.26：发布前幂等安全检查（只读；本次不触发任何真实发布）
  planPublishGuard: (workId, taskId) => ipcRenderer.invoke('plan:publish-guard', workId, taskId),
  // 「待核实」任务的人工处理（仅 YouTube 首秀计划）：都不触发任何上传
  //   - planConfirmPublished：人工核实确实已发布 → 任务置为已完成 + 补全发布记录
  //   - planConfirmRetry：人工核实确实未发布 → 只重新排队，由调度器按既有检查接手
  planConfirmPublished: (workId, taskId, opts) => ipcRenderer.invoke('plan:confirm-published', workId, taskId, opts || {}),
  planConfirmRetry: (workId, taskId, opts) => ipcRenderer.invoke('plan:confirm-retry', workId, taskId, opts || {}),
  // 作品最新成品视频映射（settings_kv）：主进程做白名单 + 存在性校验
  //   每个作品只维护一个最新成品视频；计划通过 copy.github.videoPath 引用它。
  planSaveFinalVideo: (workId, videoPath) => ipcRenderer.invoke('plan:save-final-video', workId, videoPath),
  planGetFinalVideo: (workId) => ipcRenderer.invoke('plan:get-final-video', workId),
  // v1.22.4：发布成功后把本次实际使用的最终成品视频归档到 <userData>/work-videos/，
  //   归档成功并验证有效后，主进程才更新该作品的 finalVideo: 映射。
  //   独立通道：归档失败不影响已完成的平台发布结果，也不删除源视频。
  workVideoArchive: (workId, videoPath) => ipcRenderer.invoke('work-video:archive', workId, videoPath),
  // v1.22.5：补挂成功后释放草稿归属的 finalVideo 映射。
  //   只删草稿键（finalVideo:<draft_*>），不删任何视频文件；
  //   主进程会先确认 finalVideo:<workId> 当前值与预期归档路径一致才允许删除。
  workVideoReleaseDraftMapping: (draftOwner, workId, expectedPath) =>
    ipcRenderer.invoke('work-video:release-draft-mapping', draftOwner, workId, expectedPath),
  // v1.29：把作品关联的最终成品视频登记成一个**受管虚拟 VideoAsset**（只读内存引用）。
  //   · 入参只有 workId —— Renderer 不能传任何文件路径；
  //   · 主进程读 finalVideo:<workId> 映射 + 白名单/存在性/.mp4/非空校验；
  //   · 只登记内存引用，不复制 / 不移动 / 不创建任何媒体文件；
  //   · 返回 assetId / fileName / fileSize / mimeType，**不含 filePath**。
  //   固定 ID wvf_<workId>：同一作品重复调用是覆盖（幂等）。
  workVideoAsset: (workId) => ipcRenderer.invoke('work-video:asset', workId),
  // v1.29：在系统文件管理器中定位该作品成品视频所在文件夹（Product Hunt 手动拖拽用）。
  //   · 入参只有 workId，**绝不**把绝对路径返回给 Renderer。
  workVideoReveal: (workId) => ipcRenderer.invoke('work-video:reveal', workId),
  // 逾期计划（仅 GitHub 首秀计划）：列出 / 立即执行 / 延后一天 / 放弃
  planOverdue: (opts) => ipcRenderer.invoke('plan:overdue', opts || {}),
  planOverdueRun: (workId, taskId, opts) => ipcRenderer.invoke('plan:overdue-run', workId, taskId, opts || {}),
  planOverdueDelay: (workId, taskId, opts) => ipcRenderer.invoke('plan:overdue-delay', workId, taskId, opts || {}),
  planOverdueAbandon: (workId, taskId, opts) => ipcRenderer.invoke('plan:overdue-abandon', workId, taskId, opts || {}),
  // v1.26：总开关已移除（计划任务的真实执行资格由阶段上的「自动发布」勾选决定）
  // 推广渠道（增删改 + 连通性测试）
  listChannels: () => ipcRenderer.invoke('channels:list'),
  saveChannel: (c) => ipcRenderer.invoke('channels:save', c),
  deleteChannel: (id) => ipcRenderer.invoke('channels:delete', id),
  testChannel: (payload) => ipcRenderer.invoke('channels:test', payload),
  // 第三方平台 OAuth（Phase 1：GitHub）
  // 不暴露读 token 的 channel；Renderer 只能触发流程 / 查询连接状态 / 断开
  oauthStart: (providerId) => ipcRenderer.invoke('oauth:start', providerId),
  oauthStatus: (providerId) => ipcRenderer.invoke('oauth:status', providerId),
  oauthDisconnect: (providerId) => ipcRenderer.invoke('oauth:disconnect', providerId),
  oauthList: () => ipcRenderer.invoke('oauth:list'),
  // 用 refresh_token 换新 access_token；Renderer 拿不到 token 值
  // 仅返回 {ok, expiresAt, needsReconnect} 用于 UI 决定是否提示重新授权
  oauthRefresh: (providerId) => ipcRenderer.invoke('oauth:refresh', providerId),
  // BYOK：直接把 token 交给 Main（用于粘贴 PAT / API Key 等场景）
  // Main 端会调用 provider /user 验证有效性并保存到 OS 凭据管理器
  oauthSaveCredential: (providerId, payload) => ipcRenderer.invoke('oauth:save-credential', providerId, payload),
  // YouTube / Google OAuth Client 凭据由 Electron Main Process 从
  // electron/config/youtube-oauth.local.js 直接读取，**不通过 IPC 暴露**；
  // Renderer 永远拿不到 client_secret。
  // AI 能力
  generate: (req) => ipcRenderer.invoke('llm:generate', req),
  // v1.20.3：声音档案（用户录音 + 本地档案管理）
  voiceList: () => ipcRenderer.invoke('voice:list'),
  voiceCreateProfile: (payload) => ipcRenderer.invoke('voice:create-profile', payload || {}),
  voiceSaveVersion: (payload) => ipcRenderer.invoke('voice:save-version', payload || {}),
  voiceDeleteVersion: (payload) => ipcRenderer.invoke('voice:delete-version', payload || {}),
  voiceDeleteProfile: (payload) => ipcRenderer.invoke('voice:delete-profile', payload || {}),
  voiceReadAudioBuffer: (payload) => ipcRenderer.invoke('voice:read-audio-buffer', payload || {}),
  voiceProbe: (payload) => ipcRenderer.invoke('voice:probe', payload || {}),
  // v1.20.6：语音引擎选择（不暴露任何 key）
  voiceEngineList: () => ipcRenderer.invoke('voice-engine:list'),
  voiceEngineListFull: () => ipcRenderer.invoke('voice-engine:list-full'),
  voiceEngineDefaults: (payload) => ipcRenderer.invoke('voice-engine:defaults', payload || {}),
  voiceEngineProbe: (payload) => ipcRenderer.invoke('voice-engine:probe', payload || {}),
  voiceEngineDetectLocal: (payload) => ipcRenderer.invoke('voice-engine:detect-local', payload || {}),
  voiceEngineDetectLocalAll: (payload) => ipcRenderer.invoke('voice-engine:detect-local-all', payload || {}),
  voiceEngineTestGenerate: (payload) => ipcRenderer.invoke('voice-engine:test-generate', payload || {}),
  // Phase 2B：在线语音服务（已注册 Qwen TTS）。仅传递非敏感配置；API Key 输入后只进主进程凭据存储，
  //   任何接口都不会把 API Key 返回 renderer；旧 voiceEngine* 通道保持不变。
  voiceOnlineListEngines: () => ipcRenderer.invoke('voice-online:list'),
  voiceOnlineQwenStatus: () => ipcRenderer.invoke('voice-online:qwen-status'),
  voiceOnlineQwenConfig: () => ipcRenderer.invoke('voice-online:qwen-config'),
  voiceOnlineQwenSave: (payload) => ipcRenderer.invoke('voice-online:qwen-save', payload || {}),
  voiceOnlineQwenClearKey: () => ipcRenderer.invoke('voice-online:qwen-clear-key'),
  voiceOnlineQwenCancel: (payload) => ipcRenderer.invoke('voice-online:qwen-cancel', payload || {}),
  // Phase 3：在线语音服务（MiniMax Speech）。独立配置与凭据命名空间；API Key 永不返回 renderer。
  voiceOnlineMinimaxStatus: () => ipcRenderer.invoke('voice-online:minimax-status'),
  voiceOnlineMinimaxConfig: () => ipcRenderer.invoke('voice-online:minimax-config'),
  voiceOnlineMinimaxSave: (payload) => ipcRenderer.invoke('voice-online:minimax-save', payload || {}),
  voiceOnlineMinimaxClearKey: () => ipcRenderer.invoke('voice-online:minimax-clear-key'),
  voiceOnlineMinimaxCancel: (payload) => ipcRenderer.invoke('voice-online:minimax-cancel', payload || {}),
  // Provider expansion：通用在线 Provider 通道（独立凭据槽位；API Key 永不返回 renderer）。
  voiceOnlineProviderStatus: (providerId) => ipcRenderer.invoke('voice-online:provider-status', { providerId: String(providerId || '') }),
  voiceOnlineProviderConfig: (providerId) => ipcRenderer.invoke('voice-online:provider-config', { providerId: String(providerId || '') }),
  voiceOnlineProviderSave: (providerId, payload) => ipcRenderer.invoke('voice-online:provider-save', Object.assign({}, payload || {}, { providerId: String(providerId || '') })),
  voiceOnlineProviderClearKey: (providerId) => ipcRenderer.invoke('voice-online:provider-clear-key', { providerId: String(providerId || '') }),
  voiceOnlineProviderCancel: (payload) => ipcRenderer.invoke('voice-online:provider-cancel', payload || {}),
  voiceOnlineVoicesList: (providerId) => ipcRenderer.invoke('voice-online:voices-list', { providerId: String(providerId || '') }),
  voiceOnlineVoiceClone: (providerId, payload) => ipcRenderer.invoke('voice-online:voice-clone', Object.assign({}, payload || {}, { providerId: String(providerId || '') })),
  voiceOnlineVoiceDelete: (providerId, voiceId) => ipcRenderer.invoke('voice-online:voice-delete', { providerId: String(providerId || ''), voiceId: String(voiceId || '') }),
  // P2-3（N-3）：在线语音凭据操作状态（主进程唯一权威；Renderer 不持久化明文/操作状态）。
  voiceOnlineCredentialPrepare: (payload) => ipcRenderer.invoke('voice-online:credential-prepare', payload || {}),
  voiceOnlineCredentialCreate: (payload) => ipcRenderer.invoke('voice-online:credential-create', payload || {}),
  voiceOnlineCredentialGet: (payload) => ipcRenderer.invoke('voice-online:credential-get', typeof payload === 'string' ? { operationId: payload } : (payload || {})),
  voiceOnlineCredentialList: (payload) => ipcRenderer.invoke('voice-online:credential-list', payload || {}),
  voiceOnlineCredentialReconcile: (payload) => ipcRenderer.invoke('voice-online:credential-reconcile', typeof payload === 'string' ? { operationId: payload } : (payload || {})),
  voiceOnlineCredentialTerminate: (payload) => ipcRenderer.invoke('voice-online:credential-terminate', typeof payload === 'string' ? { operationId: payload } : (payload || {})),
  voiceOnlineCredentialReplace: (payload) => ipcRenderer.invoke('voice-online:credential-replace', payload || {}),
  voiceOnlineCredentialRecoverReplace: (payload) => ipcRenderer.invoke('voice-online:credential-recover-replace', payload || {}),
  // Repair 008 / NEW-001：启动恢复只读诊断 + 显式批量重试（无 operationId；仅用户点击触发）。
  voiceOnlineStartupRecoveryDiagnostic: () => ipcRenderer.invoke('voice-online:startup-recovery-diagnostic'),
  voiceOnlineCredentialRecoverPending: () => ipcRenderer.invoke('voice-online:credential-recover-pending'),
  // AI 生成语音的自动清除（只清 AI 生成物；用户原始音源不动）
  aiVoiceCleanup: () => ipcRenderer.invoke('ai-voice:cleanup'),
  // 临时成品视频的自动清除（只清 temp/videos/final/ 下不再被需要的 final-*.mp4）
  //   删除资格由主进程用 store.assessFinalVideoCleanup() 判定（含多平台引用保护）；
  //   work-videos/、saved-videos/、videos/、voice-profiles/ 永不触碰。
  //   protectPath：当前会话仍在使用的成品视频（主进程一律保留该文件）。
  videoTempCleanup: (protectPath) => ipcRenderer.invoke('video-temp:cleanup', protectPath || ''),
  // ── 视频缓存管理（设置页手动清理）────────────────────────────────────
  // 三个窄范围 API，与主进程 IPC channel 一一对应：
  //   video-cache:scan         —— 无参数；不接受任何路径参数
  //   video-cache:open-folder  —— 只接受 'recorder' | 'final'
  //   video-cache:purge        —— 只接受 { tokens: string[], protectPath?: string }
  // ★ 不暴露通用文件删除 API，也不暴露通用路径打开 API。
  //   renderer 只能提交扫描阶段拿到的 token，绝不能提交任意绝对路径 / 文件名 / sidecar 路径。
  videoCacheScan: () => ipcRenderer.invoke('video-cache:scan'),
  videoCacheOpenFolder: (group) => ipcRenderer.invoke('video-cache:open-folder', { group: String(group || '') }),
  videoCachePurge: (payload) => {
    const p = payload || {};
    return ipcRenderer.invoke('video-cache:purge', {
      tokens: Array.isArray(p.tokens) ? p.tokens.slice() : [],
      // protectPath 仅用于"当前会话成品"这一层额外保护，主进程仍会重新做完整校验
      protectPath: String(p.protectPath || '')
    });
  },
  // ── 手动清理（设置页 · 用户主动保存的视频）────────────────────────────
  // 三个窄范围 API，与主进程 IPC channel 一一对应：
  //   manual-cleanup:scan         —— 无参数；不接受任何路径参数
  //   manual-cleanup:open-folder  —— 只接受 'savedVideos' | 'retainedVideos'
  //   manual-cleanup:purge        —— 只接受 { tokens: string[] }
  // ★ 不透传 dryRun（对齐既有 videoCachePurge 的做法），不暴露任何路径 / 文件名参数；
  //   renderer 只能提交扫描阶段拿到的一次性 token。
  manualCleanupScan: () => ipcRenderer.invoke('manual-cleanup:scan'),
  manualCleanupOpenFolder: (group) => ipcRenderer.invoke('manual-cleanup:open-folder', { group: String(group || '') }),
  manualCleanupPurge: (tokens) => ipcRenderer.invoke('manual-cleanup:purge', { tokens: Array.isArray(tokens) ? tokens.map(String) : [] }),
  // 抓取作品信息（GitHub / 普通网址）
  fetchMeta: (url) => ipcRenderer.invoke('fetch:meta', url),
  // 自动发布浏览器（内置登录态自动填表/发布）
  pubLaunch: (platformId, payload) => ipcRenderer.invoke('pub:launch', { platformId, payload }),
  pubSubmit: (platformId, payload) => ipcRenderer.invoke('pub:submit', { platformId, payload }),
  pubOpen: (url) => ipcRenderer.invoke('pub:open', url),
  // v1.32（ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001）：上报「发布已确认成功」。
  //   ★ Renderer 只能**告知**成功，**不能**创建 / 修改 / 确认事件本身 ——
  //     事件由 Main 创建（用户 ID 由 Main 的账号会话确定）。
  //   ★ 这是一个「尽力而为」的旁路：调用失败不影响发布结果。
  reportPublishSuccess: (payload) => ipcRenderer.invoke('publish-event:report-success', payload || {}),
  // 统计事件队列概览（只含计数，不含任何事件内容）—— 诊断用。
  publishEventQueueStatus: () => ipcRenderer.invoke('publish-event:queue-status'),
  // YouTube 视频发布（v1.6）：走 YouTube Data API v3，不开浏览器
  // 进度通过 youtube:upload-progress 事件推回 renderer（见 onYoutubeUploadProgress）
  youtubePublish: (opts) => ipcRenderer.invoke('youtube:publish-video', opts || {}),
  onYoutubeUploadProgress: function (cb) {
    if (typeof cb !== 'function') return function () {};
    var listener = function (_e, info) { try { cb(info || {}); } catch (_e) {} };
    ipcRenderer.on('youtube:upload-progress', listener);
    return function () { ipcRenderer.removeListener('youtube:upload-progress', listener); };
  },
  // v1.29（ROKIT-WECHAT-CREDENTIAL-ENCRYPTION-001）：
  //   `wechatCredentialsLoad` 已移除 —— 它会把明文 AppID / AppSecret 回传给 Renderer。
  //   Renderer 只能查询「是否已配置」（status）、提交新凭据（save）、删除凭据（clear）。
  wechatCredentialsStatus: () => ipcRenderer.invoke('wechat:credentials-status'),
  wechatCredentialsSave: (values) => ipcRenderer.invoke('wechat:credentials-save', values),
  wechatCredentialsClear: () => ipcRenderer.invoke('wechat:credentials-clear'),
  wechatDraftCreate: (payload) => ipcRenderer.invoke('wechat:draft-create', payload),
  wechatTestConnection: () => ipcRenderer.invoke('wechat:test-connection'),
  wechatDraftGet: (mediaId) => ipcRenderer.invoke('wechat:draft-get', mediaId),
  wechatUploadImage: (payload) => ipcRenderer.invoke('wechat:upload-image', payload),
  wechatUploadVideo: (payload) => ipcRenderer.invoke('wechat:upload-video', payload),
  wechatPublishVideo: (payload) => ipcRenderer.invoke('wechat:publish-video', payload),
  wechatPublish: (mediaId) => ipcRenderer.invoke('wechat:publish', mediaId),
  wechatPublishStatus: (publishId) => ipcRenderer.invoke('wechat:publish-status', publishId),
  // 抖音开放平台 OAuth + Token + API
  douyinSaveCredentials: (p) => ipcRenderer.invoke('douyin:save-credentials', p),
  douyinStartAuth: () => ipcRenderer.invoke('douyin:start-auth'),
  douyinGetAuthStatus: () => ipcRenderer.invoke('douyin:get-auth-status'),
  douyinClearAuth: () => ipcRenderer.invoke('douyin:clear-auth'),
  douyinRefreshToken: () => ipcRenderer.invoke('douyin:refresh-token'),
  douyinValidateCredentials: () => ipcRenderer.invoke('douyin:validate-credentials'),
  douyinToggleEnable: (p) => ipcRenderer.invoke('douyin:toggle-enable', p),
  douyinGetStatus: () => ipcRenderer.invoke('douyin:get-status'),
  douyinGetUserInfo: () => ipcRenderer.invoke('douyin:get-user-info'),
  // 打开外部链接（平台发布页）
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  // v3 Product Hunt：系统浏览器辅助发布（剪贴板 + 打开文件夹）
  writeClipboard: (text) => ipcRenderer.invoke('clipboard:write', text),
  revealInFolder: (p) => ipcRenderer.invoke('shell:reveal', p),
  // v1.7：通用浏览器框架（内置 Session 持久化 + Publisher 适配器）
  // 每个 platformId 对应独立 Electron Session partition（persist:platform-{id}）。
  // 注意：这些方法**不**接受 Node API / BrowserWindow 句柄；只能传 platformId / URL / 简单 JSON。
  //   open(platformId)                 打开平台窗口（已存在则聚焦）
  //   close(platformId)                关闭平台窗口
  //   status()                         列出所有平台窗口状态
  //   navigate(platformId, url)        导航到 URL（必须 http/https）
  //   loginStatus(platformId)          查询平台登录状态（'logged_in'/'logged_out'/'unknown'）
  //   fill(platformId, fillData)       仅触发自动填充（不打开 publishUrl、不点发布）
  //   publish(platformId, fillData)    完整流程：open → 登录等待 → 打开 publishUrl → 自动填充 → 停止
  //   destroySession(platformId)       销毁平台的登录态（关闭后清空 Storage）
  //   diagnostics(platformId)          v1.10 白屏定位：返回最近 200 条诊断事件
  browserOpen: (platformId) => ipcRenderer.invoke('browser:open', platformId),
  browserClose: (platformId) => ipcRenderer.invoke('browser:close', platformId),
  browserStatus: () => ipcRenderer.invoke('browser:status'),
  browserNavigate: (platformId, url) => ipcRenderer.invoke('browser:navigate', platformId, url),
  browserLoginStatus: (platformId) => ipcRenderer.invoke('browser:login-status', platformId),
  browserFill: (platformId, fillData) => ipcRenderer.invoke('browser:fill', platformId, fillData),
  browserPublish: (platformId, fillData) => ipcRenderer.invoke('browser:publish', platformId, fillData),
  browserDestroySession: (platformId) => ipcRenderer.invoke('browser:destroy-session', platformId),
  browserDiagnostics: (platformId) => ipcRenderer.invoke('browser:diagnostics', platformId),
  // v1.X: X (Twitter) 专用发布入口（走 BrowserManager + XPublisher phase1+phase2）。
  //   与 pubLaunch 分离 —— 避免老 publishers.js x adapter 的简单 `paste` 路径被错误调用。
  browserXPublish: (payload) => ipcRenderer.invoke('browser:x-publish', payload),
  // v1.x: 仅诊断 X 编辑器（不开 fill）—— 用于用户在不开填表时定位光标错位
  browserXDiag: (payload) => ipcRenderer.invoke('browser:x-diag', payload),
  // v1.30（Rokit 账号接入）：账号认证操作。
  //   ★ 安全边界：Renderer **拿不到** Access Token / Refresh Token。
  //     - 没有任何「读出凭据」的通道（无 load / getToken 之类）；
  //     - HTTP 请求全部由 Main 发起，Renderer 不直接访问账号平台；
  //     - 返回值只含「登录状态 / 账号基本信息 / 权限」，不含任何凭据。
  //   Renderer 只能表达意图：申请验证码 / 注册 / 登录 / 退出 / 查询状态。
  accountStatus: () => ipcRenderer.invoke('account:status'),
  accountRequestCode: (email) => ipcRenderer.invoke('account:request-code', { email: String(email || '') }),
  accountRegister: (payload) => ipcRenderer.invoke('account:register', {
    email: String((payload && payload.email) || ''),
    password: String((payload && payload.password) || ''),
    verificationCode: String((payload && payload.verificationCode) || '')
  }),
  accountLogin: (payload) => ipcRenderer.invoke('account:login', {
    email: String((payload && payload.email) || ''),
    password: String((payload && payload.password) || '')
  }),
  accountLogout: () => ipcRenderer.invoke('account:logout'),
  accountPermissions: () => ipcRenderer.invoke('account:permissions'),
  accountStorageStatus: () => ipcRenderer.invoke('account:storage-status'),
  // 主进程推送账号状态变化（会话失效 / 被吊销 / 账号被禁用 / 登录登出）
  onAccountStatusChanged: (cb) => {
    const listener = (_event, view) => { try { cb(view || {}); } catch (_e) {} };
    ipcRenderer.on('account:status-changed', listener);
    return function () { ipcRenderer.removeListener('account:status-changed', listener); };
  },

  // v1.33（ROKIT-STAGE6-MESSAGE-FEEDBACK-001）：消息通知与用户反馈。
  //
  // ★ 安全边界（与 account:* 一致）：
  //   · Renderer **拿不到**任何账号 Token（这里没有 load 类通道）；
  //   · HTTP 全部由 Main 发起，Renderer 不直接访问账号平台；
  //   · Renderer **不能**直接读写本地缓存表（缓存读写只在 Main 内）；
  //   · 用户隔离由服务端按会话用户强制执行。
  //
  //   · messageList / messageDetail / unreadCount / feedbackList / feedbackDetail
  //     —— 读类：**离线可用**（Main 读本地缓存；在线时顺带同步一次）。
  //   · markRead / submitFeedback / replyFeedback
  //     —— 写类：**需联网**；失败时如实返回失败，**绝不**显示为已成功。
  messageList: (payload) => ipcRenderer.invoke('message:list', payload || {}),
  messageDetail: (payload) => ipcRenderer.invoke('message:detail', payload || {}),
  messageUnreadCount: () => ipcRenderer.invoke('message:unread-count'),
  messageMarkRead: (payload) => ipcRenderer.invoke('message:mark-read', payload || {}),
  messageSync: () => ipcRenderer.invoke('message:sync'),
  feedbackList: (payload) => ipcRenderer.invoke('feedback:list', payload || {}),
  feedbackDetail: (payload) => ipcRenderer.invoke('feedback:detail', payload || {}),
  feedbackSubmit: (payload) => ipcRenderer.invoke('feedback:submit', payload || {}),
  feedbackReply: (payload) => ipcRenderer.invoke('feedback:reply', payload || {}),
  // 主进程推送未读数变化（铃铛徽章）
  onMessageUnreadChanged: (cb) => {
    const listener = (_event, payload) => { try { cb(payload || {}); } catch (_e) {} };
    ipcRenderer.on('message:unread-changed', listener);
    return function () { ipcRenderer.removeListener('message:unread-changed', listener); };
  },

  // v1.34（ROKIT-STAGE7-OPERATIONS-STATISTICS-MANAGEMENT-001）：统计授权 / 客户端版本。
  //
  // ★ 安全边界（与 account:* / message:* 一致）：
  //   · Renderer **拿不到**任何账号 Token（这里没有 load 类通道）；
  //   · HTTP 全部由 Main 发起，Renderer 不直接访问账号平台；
  //   · ★ 标签统计**默认关闭**，未授权时 Main 直接拒绝（不发请求），
  //     服务端也会独立校验（未授权 ⇒ 403）—— 双重把关。
  statConsentGet: () => ipcRenderer.invoke('stat:consent-get'),
  statConsentSet: (payload) => ipcRenderer.invoke('stat:consent-set', {
    analyticsEnabled: !!(payload && payload.analyticsEnabled),
    tagStatsEnabled: !!(payload && payload.tagStatsEnabled)
  }),
  statTagRecord: (payload) => ipcRenderer.invoke('stat:tag-record', {
    tagName: String((payload && payload.tagName) || ''),
    platform: String((payload && payload.platform) || ''),
    occurredAt: String((payload && payload.occurredAt) || '')
  }),
  // 客户端版本查询（只查版本信息，**不下载任何文件**）
  clientVersionLatest: (channel) => ipcRenderer.invoke('version:latest', { channel: String(channel || 'stable') }),
  // ── Phase 1：AI Capability Registry / Credential Reference（OpenAI / Gemini 试点）──
  // 安全边界：这里**没有**读取已有密钥的通道；renderer 只能拿到非敏感元数据与稳定 credentialRef。
  // 新密钥只能通过 aiCredentialSecretInput 提交，主进程立即写入 OS 凭据管理器，绝不回传明文。
  aiCapabilityList: (filters) => ipcRenderer.invoke('ai-capability:list', filters || {}),
  aiCapabilityDiagnostics: () => ipcRenderer.invoke('ai-capability:diagnostics', {}),
  aiCredentialList: (filters) => ipcRenderer.invoke('ai-credential:list', filters || {}),
  aiCredentialStatus: (payload) => ipcRenderer.invoke('ai-credential:status', payload || {}),
  aiCredentialRecoverOperation: (payload) => ipcRenderer.invoke('ai-credential:recover-operation', payload || {}),
  aiCredentialAdoptLegacy: (payload) => ipcRenderer.invoke('ai-credential:adopt-legacy', payload || {}),
  // 自动复用：把已保存的 AI 模型 API Key 登记为同供应商在线语音凭据（无密钥参数）。
  aiCredentialAutoReuseVoice: (payload) => ipcRenderer.invoke('ai-credential:auto-reuse-voice', payload || {}),
  aiCredentialBind: (payload) => ipcRenderer.invoke('ai-credential:bind', payload || {}),
  aiCredentialUnbind: (payload) => ipcRenderer.invoke('ai-credential:unbind', payload || {}),
  aiCredentialSecretInput: (payload) => ipcRenderer.invoke('ai-credential:secret-input', payload || {}),
  aiCredentialUpdateScope: (payload) => ipcRenderer.invoke('ai-credential:update-scope', payload || {}),
  aiCredentialUpdateAuthScheme: (payload) => ipcRenderer.invoke('ai-credential:update-auth-scheme', payload || {}),
  aiCredentialImpact: (payload) => ipcRenderer.invoke('ai-credential:impact', payload || {}),
  aiCredentialRevoke: (payload) => ipcRenderer.invoke('ai-credential:revoke', payload || {}),
  aiCredentialDelete: (payload) => ipcRenderer.invoke('ai-credential:delete', payload || {})
});
