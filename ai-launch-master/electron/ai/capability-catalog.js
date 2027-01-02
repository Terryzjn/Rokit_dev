'use strict';

// Rokit AI Capability Registry — static, versioned catalog (Phase 1 + Phase 2A + Phase 2B + Phase 2C1 + Phase 2C2 + Phase 2D).
// Read-only data shipped with the app. No secrets, no remote manifests.
// Pilots: openai <-> openai-gpt (TTS), google-ai-studio <-> google-gemini (TTS),
// plus their LLM chat consumers (Phase 1); deepseek LLM chat and DeepSeek
// content TTS (Phase 2A); Aliyun Bailian Qwen TTS and CosyVoice online speech
// synthesis (Phase 2B, Region + Workspace isolated); MiniMax native Speech
// T2A v2 HTTP and WebSocket synthesis for Global and China (Phase 2C1, strict
// issuer/region isolation). Aliyun and MiniMax voice clone / design /
// management are modeled separately as non-pilot capabilities. Other providers
// remain on legacy paths and are modeled here only for catalog metadata and
// issuer-isolation checks.

const CATALOG_VERSION = '1.0.0';

function buildEntry(e) {
  const requirements = Object.assign({
    requiredIssuers: [e.issuer],
    forbiddenIssuers: [],
    regions: ['global'],
    workspaceRequired: false,
    allowedAccountTypes: ['payg', 'unknown'],
    requiredProducts: [e.apiProduct],
    endpointHosts: []
  }, e.requirements || {});
  return Object.freeze({
    catalogVersion: CATALOG_VERSION,
    capabilityId: e.capabilityId,
    issuer: e.issuer,
    surface: e.surface,
    consumerId: e.consumerId,
    providerId: e.providerId,
    apiProduct: e.apiProduct,
    authAdapter: e.authAdapter,
    officialAvailability: Object.freeze(Object.assign({
      status: 'verified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'C'
    }, e.officialAvailability || {})),
    implementationStatus: e.implementationStatus,
    implementationNotes: e.implementationNotes || '',
    requirements: Object.freeze(Object.assign({}, requirements, {
      requiredIssuers: Object.freeze(requirements.requiredIssuers.slice()),
      forbiddenIssuers: Object.freeze(requirements.forbiddenIssuers.slice()),
      regions: Object.freeze(requirements.regions.slice()),
      allowedAccountTypes: Object.freeze(requirements.allowedAccountTypes.slice()),
      requiredProducts: Object.freeze(requirements.requiredProducts.slice()),
      endpointHosts: Object.freeze(requirements.endpointHosts.slice()),
      groupIdAppliesTo: Array.isArray(requirements.groupIdAppliesTo)
        ? Object.freeze(requirements.groupIdAppliesTo.slice())
        : undefined,
      resourceIds: Array.isArray(requirements.resourceIds)
        ? Object.freeze(requirements.resourceIds.slice())
        : undefined
    })),
    models: Object.freeze((e.models || []).slice()),
    voices: Object.freeze((e.voices || []).slice()),
    voiceCount: (e.voices || []).length,
    lifecycle: Object.freeze(Object.assign({
      since: '2026-12-28', deprecatedAt: null, sunsetAt: null, replacementCapabilityId: null
    }, e.lifecycle || {})),
    authScheme: e.authScheme || e.authAdapter || null,
    providerAuthScheme: e.providerAuthScheme || e.authScheme || e.authAdapter || null,
    endpointProfile: e.endpointProfile
      ? Object.freeze(Object.assign({}, e.endpointProfile, e.endpointProfile.hostByRegion && typeof e.endpointProfile.hostByRegion === 'object'
        ? { hostByRegion: Object.freeze(Object.assign({}, e.endpointProfile.hostByRegion)) }
        : {}))
      : null,
    pilot: e.pilot === true,
    resolverSupported: e.resolverSupported === true,
    legacyCompatible: e.legacyCompatible === true,
    reusable: e.reusable !== false
  });
}

const RAW = [
  // ---- Phase 1 pilot consumers (explicit credential reference) ----
  {
    capabilityId: 'llm:openai.chat', issuer: 'openai', surface: 'llm', consumerId: 'llm:openai',
    providerId: 'openai', apiProduct: 'openai-chat-completions', authAdapter: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://platform.openai.com/docs/api-reference/chat', level: 'A' },
    implementationStatus: 'implemented', implementationNotes: 'OpenAI Chat Completions via legacy llm.js path; explicit credentialRef enables resolver.',
    requirements: { endpointHosts: ['api.openai.com'], allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'openai-chat-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { global: 'api.openai.com' }, path: '/v1/chat/completions', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['gpt-5.6', 'gpt-6'], pilot: true
  },
  {
    capabilityId: 'tts:openai-gpt.content', issuer: 'openai', surface: 'voice-online', consumerId: 'voice:openai-gpt',
    providerId: 'openai-gpt', apiProduct: 'openai-realtime-content-tts', authAdapter: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://developers.openai.com/api/docs/guides/realtime-conversations', level: 'C' },
    implementationStatus: 'implemented', implementationNotes: 'Realtime content TTS implemented; realtimeConversation not implemented.',
    requirements: { endpointHosts: ['api.openai.com'], allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'openai-realtime-content-tts-v1', protocol: 'wss', transport: 'websocket', method: 'GET', hostByRegion: { global: 'api.openai.com' }, path: '/v1/realtime', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['gpt-realtime-2.1-mini'],
    voices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'],
    pilot: true
  },
  {
    capabilityId: 'llm:gemini.chat', issuer: 'google-ai-studio', surface: 'llm', consumerId: 'llm:gemini',
    providerId: 'gemini', apiProduct: 'gemini-openai-chat', authAdapter: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://ai.google.dev/gemini-api/docs/openai', level: 'A' },
    implementationStatus: 'implemented', implementationNotes: 'Gemini OpenAI-compatible Chat Completions; Bearer auth.',
    requirements: { endpointHosts: ['generativelanguage.googleapis.com'], allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'gemini-openai-chat-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { global: 'generativelanguage.googleapis.com' }, path: '/v1beta/openai/chat/completions', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['gemini-3.8-flash-tts', 'gemini-4'], pilot: true
  },
  {
    capabilityId: 'tts:google-gemini.content', issuer: 'google-ai-studio', surface: 'voice-online', consumerId: 'voice:google-gemini',
    providerId: 'google-gemini', apiProduct: 'gemini-tts-generate-content', authAdapter: 'x-goog-api-key',
    officialAvailability: { status: 'available', sourceUrl: 'https://ai.google.dev/gemini-api/docs/speech-generation', level: 'A' },
    implementationStatus: 'implemented', implementationNotes: 'Native Gemini generateContent TTS with x-goog-api-key.',
    requirements: { endpointHosts: ['generativelanguage.googleapis.com'], allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'gemini-tts-generate-content-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { global: 'generativelanguage.googleapis.com' }, path: '/v1beta/models/{model}:generateContent', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'],
    voices: ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat'],
    pilot: true
  },

  // ---- Phase 2A pilot consumers: DeepSeek LLM + DeepSeek TTS (shared issuer,
  // distinct apiProducts; same credential may serve both only after explicit
  // user product-scope confirmation and Policy validation) ----
  {
    capabilityId: 'llm:deepseek.chat', issuer: 'deepseek', surface: 'llm', consumerId: 'llm:deepseek',
    providerId: 'deepseek', apiProduct: 'deepseek-chat', authAdapter: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://api-docs.deepseek.com/', level: 'A' },
    implementationStatus: 'implemented',
    implementationNotes: 'DeepSeek OpenAI-compatible chat completions (base URL https://api.deepseek.com, POST /chat/completions, Bearer). Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps the legacy llm-api-key path. Legacy saved base URLs/models and legacy model IDs (e.g. deepseek-chat) remain accepted without bulk replacement.',
    requirements: { regions: ['global'], allowedAccountTypes: ['payg', 'unknown'], endpointHosts: ['api.deepseek.com'] },
    endpointProfile: { profileId: 'deepseek-chat-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { global: 'api.deepseek.com' }, path: '/chat/completions', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'tts:deepseek.content', issuer: 'deepseek', surface: 'voice-online', consumerId: 'voice:deepseek',
    providerId: 'deepseek', apiProduct: 'deepseek-tools-tts', authAdapter: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://api-docs.deepseek.com/guides/tts', level: 'A' },
    implementationStatus: 'implemented',
    implementationNotes: 'HTTP whole-response TTS via POST https://api.deepseek.com/v1/tools/tts (Bearer). Voices stella/tide; wav (audio/wav) or pcm (audio/pcm, 24kHz 16-bit mono); text <= 10000 chars and request body <= 64 KiB; no incremental audio streaming or WebSocket in Phase 2A.',
    requirements: { regions: ['global'], allowedAccountTypes: ['payg', 'unknown'], endpointHosts: ['api.deepseek.com'] },
    endpointProfile: { profileId: 'deepseek-tools-tts-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { global: 'api.deepseek.com' }, path: '/v1/tools/tts', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['deepseek-tts'],
    voices: ['stella', 'tide'],
    pilot: true,
    reusable: true
  },

  // ---- Phase 2D SiliconFlow (硅基流动). Official China (siliconflow.cn) and
  // Global (siliconflow.com) sites are separate account/API-key domains. China
  // LLM and TTS share the CN issuer but use distinct apiProducts and may share
  // one credential ONLY after explicit product-scope confirmation, Policy
  // validation and separate ConsumerBindings. Global is catalog-only,
  // non-pilot and strictly isolated (never reusable or resolvable).
  {
    capabilityId: 'llm:siliconflow.chat', issuer: 'siliconflow-cn', surface: 'llm', consumerId: 'llm:siliconflow',
    providerId: 'siliconflow', apiProduct: 'siliconflow-cn-chat', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.siliconflow.cn/cn/api-reference/chat-completions/chat-completions', verifiedAt: '2026-12-28', level: 'A' },
    implementationStatus: 'implemented',
    implementationNotes: 'SiliconFlow China OpenAI-compatible Chat Completions via POST https://api.siliconflow.cn/v1/chat/completions with Authorization: Bearer <API Key>. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps the legacy llm-api-key path with no automatic migration or binding. China LLM and TTS share the siliconflow-cn issuer and may reuse one credential only after explicit product-scope confirmation and separate ConsumerBindings. Strictly isolated from siliconflow-global and all non-reusable speech capabilities.',
    requirements: { regions: ['cn'], workspaceRequired: false, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['siliconflow-global'], endpointHosts: ['api.siliconflow.cn'] },
    endpointProfile: { profileId: 'siliconflow-cn-chat-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { cn: 'api.siliconflow.cn' }, path: '/v1/chat/completions', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['deepseek-ai/DeepSeek-V4-Flash'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'tts:siliconflow.content', issuer: 'siliconflow-cn', surface: 'voice-online', consumerId: 'voice:siliconflow',
    providerId: 'siliconflow', apiProduct: 'siliconflow-cn-audio-speech', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.siliconflow.cn/cn/api-reference/audio/create-speech', verifiedAt: '2026-12-28', level: 'A' },
    implementationStatus: 'implemented',
    implementationNotes: 'SiliconFlow China online content TTS via POST https://api.siliconflow.cn/v1/audio/speech with Authorization: Bearer <API Key>. Model FunAudioLLM/CosyVoice2-0.5B; 8 preset system voices; mp3/opus/wav/pcm (format-specific sample rates), speed 0.25-4.0, gain -10-10, HTTP whole-response collection (stream=true collects full body, not incremental playback). Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps the legacy voice slot path with no automatic migration or binding. China LLM and TTS may reuse one credential only after explicit product-scope confirmation and separate ConsumerBindings. Strictly isolated from siliconflow-global; voice clone/upload, voice management and dynamic voice are separate non-pilot capabilities.',
    requirements: { regions: ['cn'], workspaceRequired: false, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['siliconflow-global'], endpointHosts: ['api.siliconflow.cn'] },
    endpointProfile: { profileId: 'siliconflow-cn-audio-speech-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { cn: 'api.siliconflow.cn' }, path: '/v1/audio/speech', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['FunAudioLLM/CosyVoice2-0.5B'],
    voices: ['alex', 'benjamin', 'charles', 'david', 'anna', 'bella', 'claire', 'diana'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'llm:siliconflow-global.chat', issuer: 'siliconflow-global', surface: 'llm', consumerId: 'llm:siliconflow-global',
    providerId: 'siliconflow-global', apiProduct: 'siliconflow-global-chat', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.siliconflow.com/en/api-reference/chat-completions/chat-completions', verifiedAt: '2026-12-28', level: 'C' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'SiliconFlow Global site catalog metadata only (https://api.siliconflow.com/v1/chat/completions). Global accounts and API keys are separate from siliconflow.cn and are never interchangeable. No provider/engine implementation exists in Phase 2D, so this is non-pilot and cannot be created, bound or resolved.',
    requirements: { regions: ['global'], workspaceRequired: false, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['siliconflow-cn'], endpointHosts: ['api.siliconflow.com'] },
    endpointProfile: { profileId: 'siliconflow-global-chat-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { global: 'api.siliconflow.com' }, path: '/v1/chat/completions', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['deepseek-ai/DeepSeek-V4-Flash'],
    pilot: false,
    reusable: false
  },
  {
    capabilityId: 'tts:siliconflow-global.content', issuer: 'siliconflow-global', surface: 'voice-online', consumerId: 'voice:siliconflow-global',
    providerId: 'siliconflow-global', apiProduct: 'siliconflow-global-audio-speech', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.siliconflow.com/en/api-reference/audio/create-speech', verifiedAt: '2027-01-02', level: 'A' },
    implementationStatus: 'implemented',
    implementationNotes: 'SiliconFlow Global site online speech synthesis via POST https://api.siliconflow.com/v1/audio/speech with Authorization: Bearer <API Key> (official OpenAPI: https://docs.siliconflow.com/en/api-reference/audio/create-speech). Model FunAudioLLM/CosyVoice2-0.5B; 8 preset system voices sent as "<modelId>:<voiceId>"; mp3(32000/44100)/opus(48000)/wav/pcm(8000-44100); speed 0.25-4.0; gain -10-10; HTTP whole-response collection (stream=true collects the full body, not incremental playback). Global accounts and API keys are separate from siliconflow.cn and are never interchangeable: the adapter never reads the siliconflow (CN) credential slot and never builds an api.siliconflow.cn URL. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps the legacy voice slot path. Auto-reuse from a saved text key is NOT available because the project has no implemented siliconflow-global text provider.',
    requirements: { regions: ['global'], workspaceRequired: false, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['siliconflow-cn'], endpointHosts: ['api.siliconflow.com'] },
    endpointProfile: { profileId: 'siliconflow-global-audio-speech-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { global: 'api.siliconflow.com' }, path: '/v1/audio/speech', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['FunAudioLLM/CosyVoice2-0.5B'],
    voices: ['alex', 'benjamin', 'charles', 'david', 'anna', 'bella', 'claire', 'diana'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'tts:siliconflow.voice-clone', issuer: 'siliconflow-cn', surface: 'voice-online', consumerId: 'voice:siliconflow-voice-clone',
    providerId: 'siliconflow', apiProduct: 'siliconflow-cn-voice-upload', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.siliconflow.cn/cn/api-reference/audio/create-voice', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'SiliconFlow China user preset voice upload/clone via POST https://api.siliconflow.cn/v1/uploads/audio/voice (base64 or multipart file, returns uri) requires real-name verification. Modeled separately from ordinary TTS; no upload/clone implementation exists in Phase 2D, non-pilot and cannot be created, bound or resolved.',
    requirements: { regions: ['cn'], workspaceRequired: false, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['siliconflow-global'], endpointHosts: ['api.siliconflow.cn'] },
    endpointProfile: { profileId: 'siliconflow-cn-voice-upload-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { cn: 'api.siliconflow.cn' }, path: '/v1/uploads/audio/voice', regionScoped: true, workspaceScoped: false, confirmed: true },
    reusable: false,
    pilot: false
  },
  {
    capabilityId: 'tts:siliconflow.voice-management', issuer: 'siliconflow-cn', surface: 'voice-online', consumerId: 'voice:siliconflow-voice-management',
    providerId: 'siliconflow', apiProduct: 'siliconflow-cn-voice-management', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.siliconflow.cn/cn/api-reference/audio/list-voices', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'SiliconFlow China user preset voice listing (GET https://api.siliconflow.cn/v1/audio/voice/list) and deletion (POST https://api.siliconflow.cn/v1/audio/voice/deletions). Modeled separately from ordinary TTS; no management implementation exists in Phase 2D, non-pilot and cannot be created, bound or resolved.',
    requirements: { regions: ['cn'], workspaceRequired: false, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['siliconflow-global'], endpointHosts: ['api.siliconflow.cn'] },
    endpointProfile: { profileId: 'siliconflow-cn-voice-management-v1', protocol: 'https', transport: 'http', method: 'GET', hostByRegion: { cn: 'api.siliconflow.cn' }, path: '/v1/audio/voice/list', regionScoped: true, workspaceScoped: false, confirmed: true },
    reusable: false,
    pilot: false
  },
  {
    capabilityId: 'tts:siliconflow.dynamic-voice', issuer: 'siliconflow-cn', surface: 'voice-online', consumerId: 'voice:siliconflow-dynamic-voice',
    providerId: 'siliconflow', apiProduct: 'siliconflow-cn-dynamic-voice', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.siliconflow.cn/cn/api-reference/audio/create-speech', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'SiliconFlow China dynamic voice synthesis via POST https://api.siliconflow.cn/v1/audio/speech with empty voice and references (mutually exclusive with preset voice; MOSS conversational models accept two references). Modeled separately from preset-voice TTS; no dynamic voice implementation exists in Phase 2D, non-pilot and cannot be created, bound or resolved.',
    requirements: { regions: ['cn'], workspaceRequired: false, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['siliconflow-global'], endpointHosts: ['api.siliconflow.cn'] },
    endpointProfile: { profileId: 'siliconflow-cn-dynamic-voice-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { cn: 'api.siliconflow.cn' }, path: '/v1/audio/speech', regionScoped: true, workspaceScoped: false, confirmed: true },
    reusable: false,
    pilot: false
  },

  // ---- Phase 2C2 pilot consumers: Volcengine Ark LLM + Doubao Seed TTS 3.0.
  // Ark LLM (issuer volcengine-ark) and Doubao voice
  // (issuer volcengine-doubao-voice) are strictly separate credential domains;
  // they never share an issuer, apiProduct or credential. No HMAC256/multi-
  // secret scheme is implemented: verified current interfaces use a single
  // API key (Bearer or X-Api-Key). X-Api-Resource-Id is an optional service
  // resource selector modeled as Scope.resourceId, never a second secret.
  {
    capabilityId: 'llm:volcengine.chat', issuer: 'volcengine-ark', surface: 'llm', consumerId: 'llm:volcengine',
    providerId: 'volcengine', apiProduct: 'ark-chat', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://www.volcengine.com/docs/82379/1298459', verifiedAt: '2026-12-28', level: 'A' },
    implementationStatus: 'implemented',
    implementationNotes: 'Volcengine Ark OpenAI-compatible Chat Completions via POST https://ark.cn-beijing.volces.com/api/v3/chat/completions with Authorization: Bearer <API Key>. Model ID and Endpoint ID are both request-level model values, never credential scope. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps the legacy llm-api-key path (no automatic migration or binding). Strictly isolated from volcengine-doubao-voice and byteplus-ark. No HMAC256.',
    requirements: { regions: ['cn'], workspaceRequired: false, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['volcengine-doubao-voice', 'byteplus-ark'], endpointHosts: ['ark.cn-beijing.volces.com'] },
    endpointProfile: { profileId: 'volcengine-ark-chat-v3', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { 'cn': 'ark.cn-beijing.volces.com' }, path: '/api/v3/chat/completions', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['doubao-seed-2-2-turbo-261215'],
    pilot: true,
    reusable: false
  },
  {
    capabilityId: 'tts:volc-doubao.content', issuer: 'volcengine-doubao-voice', surface: 'voice-online', consumerId: 'voice:volc-doubao',
    providerId: 'volc-doubao', apiProduct: 'doubao-seed-tts-3', authAdapter: 'x-api-key', authScheme: 'x-api-key',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-intro', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'implemented',
    implementationNotes: 'Doubao Seed TTS 3.0 HTTP streaming synthesis via POST https://voice.cn-beijing.volces.com/api/v3/text-to-speech/{voice_id}/streaming with X-Api-Key (no X-Api-Resource-Id). JSONL event stream with base64 audio; only online content synthesis is implemented (clone/design/async long-text remain not implemented). Strictly isolated from volcengine-ark and byteplus-ark. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps the legacy voice slot path with no automatic migration or binding. No HMAC256.',
    requirements: { regions: ['cn-beijing'], workspaceRequired: false, workspaceDeclaredMustMatch: true, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['volcengine-ark', 'byteplus-ark'], endpointHosts: ['voice.cn-beijing.volces.com'] },
    endpointProfile: { profileId: 'volc-doubao-seed-tts-3-http-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { 'cn-beijing': 'voice.cn-beijing.volces.com' }, path: '/api/v3/text-to-speech/{voiceId}/streaming', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['doubao-seed-tts-3.0'],
    voices: ['multi_female_tuanzi_v3_uranus_bigtts', 'multi_male_taocheng_v3_uranus_bigtts', 'multi_male_m191_v3_uranus_bigtts', 'multi_female_zhixingnv_v3_uranus_bigtts'],
    pilot: true,
    reusable: false
  },
  // Doubao V3 WebSocket capabilities are verified against official docs but
  // intentionally NOT implemented in Phase 2C2: the binary protocol needs a
  // dedicated provider and isolated tests. They remain non-pilot and cannot be
  // bound, created or resolved; ordinary TTS never implies WS availability.
  {
    capabilityId: 'tts:volc-doubao-ws.content', issuer: 'volcengine-doubao-voice', surface: 'voice-online', consumerId: 'voice:volc-doubao-ws',
    providerId: 'volc-doubao-ws', apiProduct: 'doubao-seed-tts-2-ws', authAdapter: 'x-api-key', authScheme: 'x-api-key',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.volcengine.com/docs/doubao-voice/unidirectional-streaming-text-to-speech-websocket', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'Doubao V3 WebSocket unidirectional streaming: wss://openspeech.bytedance.com/api/v3/tts/unidirectional/stream with X-Api-Key and required X-Api-Resource-Id (seed-tts-2.0 / seed-icl-2.0). Binary protocol; no provider implementation exists in Phase 2C2, so this is non-pilot and cannot be bound/created/resolved. Strictly isolated from volcengine-ark and byteplus-ark. Resource ID is a service resource selector, not a second secret; no HMAC256.',
    requirements: { regions: ['cn-beijing'], workspaceRequired: false, workspaceDeclaredMustMatch: true, resourceIdRequired: true, resourceIds: ['seed-tts-2.0', 'seed-icl-2.0'], allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['volcengine-ark', 'byteplus-ark'], endpointHosts: ['openspeech.bytedance.com'] },
    endpointProfile: { profileId: 'volc-doubao-tts-v3-ws-v1', protocol: 'wss', transport: 'websocket', method: 'GET', hostByRegion: { 'cn-beijing': 'openspeech.bytedance.com' }, path: '/api/v3/tts/unidirectional/stream', regionScoped: true, workspaceScoped: false, confirmed: true },
    reusable: false
  },
  {
    capabilityId: 'tts:volc-doubao-bidi.content', issuer: 'volcengine-doubao-voice', surface: 'voice-online', consumerId: 'voice:volc-doubao-bidi',
    providerId: 'volc-doubao-bidi', apiProduct: 'doubao-seed-tts-2-bidi', authAdapter: 'x-api-key', authScheme: 'x-api-key',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.volcengine.com/docs/doubao-voice/bidirectional-streaming-text-to-speech-websocket', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'Doubao V3 WebSocket bidirectional streaming: wss://openspeech.bytedance.com/api/v3/tts/bidirection with X-Api-Key and required X-Api-Resource-Id (seed-tts-2.0 / seed-icl-2.0), StartConnection/StartSession/TaskRequest binary events. No provider implementation exists in Phase 2C2, so this is non-pilot and cannot be bound/created/resolved. Strictly isolated from volcengine-ark and byteplus-ark. Resource ID is a service resource selector, not a second secret; no HMAC256.',
    requirements: { regions: ['cn-beijing'], workspaceRequired: false, workspaceDeclaredMustMatch: true, resourceIdRequired: true, resourceIds: ['seed-tts-2.0', 'seed-icl-2.0'], allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['volcengine-ark', 'byteplus-ark'], endpointHosts: ['openspeech.bytedance.com'] },
    endpointProfile: { profileId: 'volc-doubao-tts-v3-bidi-v1', protocol: 'wss', transport: 'websocket', method: 'GET', hostByRegion: { 'cn-beijing': 'openspeech.bytedance.com' }, path: '/api/v3/tts/bidirection', regionScoped: true, workspaceScoped: false, confirmed: true },
    reusable: false
  },
  // ---- Non-pilot providers (legacy paths retained; modeled for isolation checks) ----
  {
    capabilityId: 'llm:byteplus.chat', issuer: 'byteplus-ark', surface: 'llm', consumerId: 'llm:byteplus',
    providerId: 'byteplus', apiProduct: 'byteplus-ark-chat', authAdapter: 'bearer', implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['global'], allowedAccountTypes: ['unknown'], forbiddenIssuers: ['volcengine-doubao-voice', 'volcengine-ark'] }, reusable: false
  },
  {
    capabilityId: 'llm:minimax.chat', issuer: 'minimax-global', surface: 'llm', consumerId: 'llm:minimax',
    providerId: 'minimax', apiProduct: 'minimax-openai-chat', authAdapter: 'bearer', implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['global'], allowedAccountTypes: ['payg', 'subscription', 'unknown'], forbiddenIssuers: ['minimax-cn'] }, reusable: false
  },
  {
    capabilityId: 'llm:minimax-cn.chat', issuer: 'minimax-cn', surface: 'llm', consumerId: 'llm:minimax-cn',
    providerId: 'minimax-cn', apiProduct: 'minimax-cn-chat', authAdapter: 'bearer', implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['cn'], allowedAccountTypes: ['payg', 'subscription', 'unknown'], forbiddenIssuers: ['minimax-global'] }, reusable: false
  },
  // ---- Phase 2C1 pilot consumers: MiniMax native Speech T2A v2.
  // Global and China are separate issuers/auth domains with separate hosts,
  // apiProducts and endpoint profiles. GroupId is NOT required by current
  // official T2A docs (legacy China FAQ ambiguity is failed closed when scope
  // conflicts); it is only an optional legacy HTTP query value and is never
  // sent on WebSocket. Pay-as-you-go and M Plan Subscription keys are distinct
  // account types; unknown account types fail closed.
  {
    capabilityId: 'tts:minimax-native.content', issuer: 'minimax-global', surface: 'voice-online', consumerId: 'voice:minimax-native',
    providerId: 'minimax-native', apiProduct: 'minimax-t2a-v2', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://platform.minimax.io/docs/api-reference/speech-t2a-http', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'implemented',
    implementationNotes: 'MiniMax Global Speech T2A v2 HTTP whole-response: POST https://api.minimax.io/v1/t2a_v2 (global/default) or https://api-uw.minimax.io/v1/t2a_v2 (US West, recommended alternate), Authorization: Bearer. Global issuer is isolated from minimax-cn. Current official T2A v2 docs do not require GroupId; optional legacy ?GroupId=<workspaceId> HTTP query is preserved only when workspaceId is explicitly declared and must match credential scope. WebSocket/Bidi are separate capabilities. Payg API Key and M Plan Subscription Key (payg/subscription) use the same Bearer header but are non-interchangeable account types; unknown fails closed. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps legacy voice slot path with no automatic migration/binding.',
    requirements: { regions: ['global', 'us-west'], workspaceRequired: false, workspaceDeclaredMustMatch: true, groupIdRequired: false, groupIdScopeField: 'workspaceId', groupIdAppliesTo: ['http'], allowedAccountTypes: ['payg', 'subscription'], forbiddenIssuers: ['minimax-cn', 'aliyun-bailian'], endpointHosts: ['api.minimax.io', 'api-uw.minimax.io'] },
    endpointProfile: { profileId: 'minimax-global-t2a-v2-http-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { 'global': 'api.minimax.io', 'us-west': 'api-uw.minimax.io' }, path: '/v1/t2a_v2', regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: true },
    models: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo'],
    voices: ['male-qn-qingse', 'male-qn-jingying', 'male-qn-badao', 'male-qn-daxuesheng', 'female-shaonv', 'female-yujie', 'female-chengshu', 'female-tianmei', 'English_Graceful_Lady', 'English_Insightful_Speaker', 'English_expressive_narrator', 'English_Persuasive_Man', 'Santa_Claus', 'Cantonese_GentleLady'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'tts:minimax-native-cn.content', issuer: 'minimax-cn', surface: 'voice-online', consumerId: 'voice:minimax-native-cn',
    providerId: 'minimax-native-cn', apiProduct: 'minimax-t2a-v2-cn', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://platform.minimaxi.com/docs/api-reference/speech-t2a-http', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'implemented',
    implementationNotes: 'MiniMax China Speech T2A v2 HTTP whole-response: POST https://api.minimax.cn/v1/t2a_v2 (cn/default) or https://api-bj.minimaxi.com/v1/t2a_v2 (cn-north, recommended alternate), Authorization: Bearer. China issuer is isolated from minimax-global; legacy api.minimaxi.com is not selected silently. Current official T2A v2 docs do not require GroupId; optional legacy ?GroupId=<workspaceId> HTTP query is preserved only when workspaceId is explicitly declared and must match credential scope. Payg API Key and M Plan Subscription Key (payg/subscription) use the same Bearer header but are non-interchangeable account types; unknown fails closed. Only online speech synthesis is implemented; CN clone/design/management are separate not_implemented non-pilot entries. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps legacy voice slot path with no automatic migration/binding.',
    requirements: { regions: ['cn', 'cn-north'], workspaceRequired: false, workspaceDeclaredMustMatch: true, groupIdRequired: false, groupIdScopeField: 'workspaceId', groupIdAppliesTo: ['http'], allowedAccountTypes: ['payg', 'subscription'], forbiddenIssuers: ['minimax-global', 'aliyun-bailian'], endpointHosts: ['api.minimax.cn', 'api-bj.minimaxi.com'] },
    endpointProfile: { profileId: 'minimax-cn-t2a-v2-http-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { 'cn': 'api.minimax.cn', 'cn-north': 'api-bj.minimaxi.com' }, path: '/v1/t2a_v2', regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: true },
    models: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo'],
    voices: ['male-qn-qingse', 'male-qn-jingying', 'male-qn-badao', 'male-qn-daxuesheng', 'female-shaonv', 'female-yujie', 'female-chengshu', 'female-tianmei', 'English_Graceful_Lady', 'English_Insightful_Speaker', 'English_expressive_narrator', 'English_Persuasive_Man', 'Santa_Claus', 'Cantonese_GentleLady'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'tts:minimax-native-ws.content', issuer: 'minimax-global', surface: 'voice-online', consumerId: 'voice:minimax-native-ws',
    providerId: 'minimax-native-ws', apiProduct: 'minimax-t2a-v2-ws', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://platform.minimax.io/docs/api-reference/speech-t2a-websocket', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'implemented',
    implementationNotes: 'MiniMax Global Speech T2A v2 WebSocket whole-utterance synthesis: wss://api.minimax.io/ws/v1/t2a_v2 (global/default) or wss://api-uw.minimax.io/ws/v1/t2a_v2 (US West), Authorization: Bearer during upgrade. Protocol: connected_success -> task_start -> task_started -> task_continue -> hex data.audio chunks + is_final -> task_finish -> task_finished; task_failed or non-zero base_resp fails closed. Not HTTP whole-response and not Bidi streaming LLM tokens. Current WS docs do not define GroupId; non-empty workspaceId/GroupId is rejected fail closed and never transmitted. Payg/subscription account types only; unknown fails closed. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps legacy voice slot path with no automatic migration/binding.',
    requirements: { regions: ['global', 'us-west'], workspaceRequired: false, workspaceDeclaredMustMatch: true, groupIdRequired: false, groupIdScopeField: 'workspaceId', groupIdAppliesTo: [], allowedAccountTypes: ['payg', 'subscription'], forbiddenIssuers: ['minimax-cn', 'aliyun-bailian'], endpointHosts: ['api.minimax.io', 'api-uw.minimax.io'] },
    endpointProfile: { profileId: 'minimax-global-t2a-v2-ws-v1', protocol: 'wss', transport: 'websocket', method: 'GET', hostByRegion: { 'global': 'api.minimax.io', 'us-west': 'api-uw.minimax.io' }, path: '/ws/v1/t2a_v2', regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: true },
    models: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo'],
    voices: ['male-qn-qingse', 'male-qn-jingying', 'male-qn-badao', 'male-qn-daxuesheng', 'female-shaonv', 'female-yujie', 'female-chengshu', 'female-tianmei', 'English_Graceful_Lady', 'English_Insightful_Speaker', 'English_expressive_narrator', 'English_Persuasive_Man', 'Santa_Claus', 'Cantonese_GentleLady'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'tts:minimax-native-cn-ws.content', issuer: 'minimax-cn', surface: 'voice-online', consumerId: 'voice:minimax-native-cn-ws',
    providerId: 'minimax-native-cn-ws', apiProduct: 'minimax-t2a-v2-ws-cn', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://platform.minimaxi.com/docs/api-reference/speech-t2a-websocket', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'implemented',
    implementationNotes: 'MiniMax China Speech T2A v2 WebSocket whole-utterance synthesis: wss://api.minimax.cn/ws/v1/t2a_v2 (cn/default) or wss://api-bj.minimaxi.com/ws/v1/t2a_v2 (cn-north), Authorization: Bearer during upgrade. Protocol: connected_success -> task_start -> task_started -> task_continue -> hex data.audio chunks + is_final -> task_finish -> task_finished; task_failed or non-zero base_resp fails closed. China issuer is isolated from minimax-global; no silent fallback to legacy host. Current WS docs do not define GroupId; non-empty workspaceId/GroupId is rejected fail closed and never transmitted. Payg/subscription account types only; unknown fails closed. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps legacy voice slot path with no automatic migration/binding.',
    requirements: { regions: ['cn', 'cn-north'], workspaceRequired: false, workspaceDeclaredMustMatch: true, groupIdRequired: false, groupIdScopeField: 'workspaceId', groupIdAppliesTo: [], allowedAccountTypes: ['payg', 'subscription'], forbiddenIssuers: ['minimax-global', 'aliyun-bailian'], endpointHosts: ['api.minimax.cn', 'api-bj.minimaxi.com'] },
    endpointProfile: { profileId: 'minimax-cn-t2a-v2-ws-v1', protocol: 'wss', transport: 'websocket', method: 'GET', hostByRegion: { 'cn': 'api.minimax.cn', 'cn-north': 'api-bj.minimaxi.com' }, path: '/ws/v1/t2a_v2', regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: true },
    models: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo'],
    voices: ['male-qn-qingse', 'male-qn-jingying', 'male-qn-badao', 'male-qn-daxuesheng', 'female-shaonv', 'female-yujie', 'female-chengshu', 'female-tianmei', 'English_Graceful_Lady', 'English_Insightful_Speaker', 'English_expressive_narrator', 'English_Persuasive_Man', 'Santa_Claus', 'Cantonese_GentleLady'],
    pilot: true,
    reusable: true
  },
  // MiniMax voice clone/design/management are never inferred from ordinary TTS.
  // Global clone is an existing legacy non-pilot flow; all other entries stay
  // not_implemented and non-pilot.
  {
    capabilityId: 'tts:minimax-native.clone', issuer: 'minimax-global', surface: 'voice-online', consumerId: 'voice:minimax-native-clone',
    providerId: 'minimax-native', apiProduct: 'minimax-voice-clone', authAdapter: 'bearer', authScheme: 'bearer', implementationStatus: 'implemented',
    requirements: { regions: ['global', 'us-west'], allowedAccountTypes: ['unknown'], forbiddenIssuers: ['minimax-cn', 'aliyun-bailian'] }, reusable: false
  },
  {
    capabilityId: 'tts:minimax-native.design', issuer: 'minimax-global', surface: 'voice-online', consumerId: 'voice:minimax-native-design',
    providerId: 'minimax-native', apiProduct: 'minimax-voice-design', authAdapter: 'bearer', authScheme: 'bearer', implementationStatus: 'not_implemented',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationNotes: 'Modeled separately from ordinary TTS; no MiniMax voice design implementation exists and official endpoint/product is unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['global', 'us-west'], allowedAccountTypes: ['payg', 'subscription', 'unknown'], forbiddenIssuers: ['minimax-cn', 'aliyun-bailian'] },
    endpointProfile: { profileId: 'minimax-global-voice-design-unconfirmed', protocol: null, transport: null, method: null, hostByRegion: null, path: null, regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: false }, reusable: false
  },
  {
    capabilityId: 'tts:minimax-native.management', issuer: 'minimax-global', surface: 'voice-online', consumerId: 'voice:minimax-native-management',
    providerId: 'minimax-native', apiProduct: 'minimax-voice-management', authAdapter: 'bearer', authScheme: 'bearer', implementationStatus: 'not_implemented',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationNotes: 'Modeled separately from ordinary TTS; no MiniMax voice management implementation exists and official endpoint/product is unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['global', 'us-west'], allowedAccountTypes: ['payg', 'subscription', 'unknown'], forbiddenIssuers: ['minimax-cn', 'aliyun-bailian'] },
    endpointProfile: { profileId: 'minimax-global-voice-management-unconfirmed', protocol: null, transport: null, method: null, hostByRegion: null, path: null, regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: false }, reusable: false
  },
  {
    capabilityId: 'tts:minimax-native-cn.clone', issuer: 'minimax-cn', surface: 'voice-online', consumerId: 'voice:minimax-native-cn-clone',
    providerId: 'minimax-native-cn', apiProduct: 'minimax-voice-clone-cn', authAdapter: 'bearer', authScheme: 'bearer', implementationStatus: 'not_implemented',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationNotes: 'Modeled separately from ordinary CN TTS; no CN voice clone implementation exists and official endpoint/product is unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['cn', 'cn-north'], allowedAccountTypes: ['payg', 'subscription', 'unknown'], forbiddenIssuers: ['minimax-global', 'aliyun-bailian'] },
    endpointProfile: { profileId: 'minimax-cn-voice-clone-unconfirmed', protocol: null, transport: null, method: null, hostByRegion: null, path: null, regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: false }, reusable: false
  },
  {
    capabilityId: 'tts:minimax-native-cn.design', issuer: 'minimax-cn', surface: 'voice-online', consumerId: 'voice:minimax-native-cn-design',
    providerId: 'minimax-native-cn', apiProduct: 'minimax-voice-design-cn', authAdapter: 'bearer', authScheme: 'bearer', implementationStatus: 'not_implemented',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationNotes: 'Modeled separately from ordinary CN TTS; no CN voice design implementation exists and official endpoint/product is unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['cn', 'cn-north'], allowedAccountTypes: ['payg', 'subscription', 'unknown'], forbiddenIssuers: ['minimax-global', 'aliyun-bailian'] },
    endpointProfile: { profileId: 'minimax-cn-voice-design-unconfirmed', protocol: null, transport: null, method: null, hostByRegion: null, path: null, regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: false }, reusable: false
  },
  {
    capabilityId: 'tts:minimax-native-cn.management', issuer: 'minimax-cn', surface: 'voice-online', consumerId: 'voice:minimax-native-cn-management',
    providerId: 'minimax-native-cn', apiProduct: 'minimax-voice-management-cn', authAdapter: 'bearer', authScheme: 'bearer', implementationStatus: 'not_implemented',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationNotes: 'Modeled separately from ordinary CN TTS; no CN voice management implementation exists and official endpoint/product is unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['cn', 'cn-north'], allowedAccountTypes: ['payg', 'subscription', 'unknown'], forbiddenIssuers: ['minimax-global', 'aliyun-bailian'] },
    endpointProfile: { profileId: 'minimax-cn-voice-management-unconfirmed', protocol: null, transport: null, method: null, hostByRegion: null, path: null, regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: false }, reusable: false
  },
  // Bidi WebSocket targets streaming LLM-token input and is intentionally not
  // implemented in Phase 2C1 (batch subtitle dubbing uses HTTP or WS T2A v2).
  {
    capabilityId: 'tts:minimax-native-ws.bidi', issuer: 'minimax-global', surface: 'voice-online', consumerId: 'voice:minimax-native-ws-bidi',
    providerId: 'minimax-native-ws-bidi', apiProduct: 'minimax-t2a-v2-bidi', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://platform.minimax.io/docs/api-reference/speech-t2a-websocket', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'Bidi WebSocket (wss://api.minimax.io/ws/v1/t2a_v2_bidi) is documented for streaming LLM token input with task_flush/task_cancel/sentence events, not batch subtitle dubbing. No implementation exists in Phase 2C1; modeled separately as non-pilot so ordinary TTS never implies Bidi availability.',
    requirements: { regions: ['global', 'us-west'], workspaceRequired: false, workspaceDeclaredMustMatch: true, groupIdRequired: false, groupIdScopeField: 'workspaceId', groupIdAppliesTo: [], allowedAccountTypes: ['payg', 'subscription'], forbiddenIssuers: ['minimax-cn', 'aliyun-bailian'], endpointHosts: ['api.minimax.io', 'api-uw.minimax.io'] },
    endpointProfile: { profileId: 'minimax-global-t2a-v2-bidi-ws-v1', protocol: 'wss', transport: 'websocket', method: 'GET', hostByRegion: { 'global': 'api.minimax.io', 'us-west': 'api-uw.minimax.io' }, path: '/ws/v1/t2a_v2_bidi', regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: true },
    reusable: false
  },
  {
    capabilityId: 'tts:minimax-native-cn-ws.bidi', issuer: 'minimax-cn', surface: 'voice-online', consumerId: 'voice:minimax-native-cn-ws-bidi',
    providerId: 'minimax-native-cn-ws-bidi', apiProduct: 'minimax-t2a-v2-bidi-cn', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://platform.minimaxi.com/docs/api-reference/speech-t2a-websocket', verifiedAt: '2026-12-28', level: 'B' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'China Bidi WebSocket (wss://api.minimax.cn/ws/v1/t2a_v2_bidi) is documented for streaming LLM token input, not batch subtitle dubbing. No implementation exists in Phase 2C1; modeled separately as non-pilot and strictly isolated from minimax-global.',
    requirements: { regions: ['cn', 'cn-north'], workspaceRequired: false, workspaceDeclaredMustMatch: true, groupIdRequired: false, groupIdScopeField: 'workspaceId', groupIdAppliesTo: [], allowedAccountTypes: ['payg', 'subscription'], forbiddenIssuers: ['minimax-global', 'aliyun-bailian'], endpointHosts: ['api.minimax.cn', 'api-bj.minimaxi.com'] },
    endpointProfile: { profileId: 'minimax-cn-t2a-v2-bidi-ws-v1', protocol: 'wss', transport: 'websocket', method: 'GET', hostByRegion: { 'cn': 'api.minimax.cn', 'cn-north': 'api-bj.minimaxi.com' }, path: '/ws/v1/t2a_v2_bidi', regionScoped: true, workspaceScoped: false, groupIdRequired: false, confirmed: true },
    reusable: false
  },
  {
    capabilityId: 'tts:aliyun-minimax.content', issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-minimax',
    providerId: 'aliyun-minimax', apiProduct: 'bailian-minimax-speech', authAdapter: 'bearer', authScheme: 'bearer',
    implementationStatus: 'implemented', legacyCompatible: true,
    // 官方依据（2027-01-02 核实）：Model Studio「Non-real-time speech synthesis」把 MiniMax
    // 模型列在「China (Beijing)」区域，并要求使用北京区 API Key；新加坡区只列 Qwen-TTS。
    // 目录区域必须与适配器 SUPPORTED_REGIONS 完全一致，否则会把不可用区域显示为可用。
    requirements: { regions: ['cn-beijing'], allowedAccountTypes: ['unknown'], forbiddenIssuers: ['minimax-global'] }, reusable: false
  },
  // ---- Phase 2B pilot consumers: Aliyun Bailian Qwen TTS + CosyVoice online
  // speech synthesis. Region and Workspace are hard isolation dimensions; the
  // endpoint host is workspace/region derived (endpointProfile), never cached
  // as a credential or silently reused across regions/workspaces. Voice clone,
  // design and management are modeled separately below as not implemented and
  // non-pilot; no capability is ever inferred from a model name or from another
  // speech capability.
  {
    capabilityId: 'tts:aliyun-qwen.content', issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-qwen',
    providerId: 'aliyun-qwen', apiProduct: 'bailian-qwen-tts', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'verified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'C' },
    implementationStatus: 'implemented',
    implementationNotes: 'Aliyun Bailian Qwen TTS online speech synthesis via POST https://<workspaceId>.<region>.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer (Authorization: Bearer). Requires exact Region + Workspace binding; credentials are never shared across regions or workspaces. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps the legacy voice slot path (no automatic migration/binding). Only online speech synthesis is implemented; voice clone, voice design and voice management are separately modeled as not_implemented.',
    requirements: { regions: ['cn-beijing', 'ap-southeast-1', 'eu-central-1'], workspaceRequired: true, allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'aliyun-bailian-qwen-tts-maas-v1', protocol: 'https', method: 'POST', hostTemplate: '{workspaceId}.{region}.maas.aliyuncs.com', path: '/api/v1/services/audio/tts/SpeechSynthesizer', regionScoped: true, workspaceScoped: true, confirmed: true },
    models: ['qwen-audio-3.1-tts-flash'],
    voices: ['longanhuan_v3.1', 'longanlingxin_v3.1', 'longanfengyue_v3.1', 'xunanchuan_v3.1', 'yuxiaoyun_v3.1', 'qiaoxiaojiao_v3.1', 'Emily_v3.1', 'Luna_v3.1'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'tts:aliyun-cosyvoice.content', issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-cosyvoice',
    providerId: 'aliyun-cosyvoice', apiProduct: 'bailian-cosyvoice-tts', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'verified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'C' },
    implementationStatus: 'implemented',
    implementationNotes: 'Aliyun Bailian CosyVoice online speech synthesis via POST https://<workspaceId>.<region>.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer (Authorization: Bearer). Separate provider/config/credential product from Qwen; requires exact Region + Workspace binding. Explicit credentialRef resolves via Resolver+lease; no credentialRef keeps the legacy voice slot path (no automatic migration/binding). Only online speech synthesis is implemented; voice clone, voice design and voice management are separately modeled as not_implemented. Official docs (2026-12) list CosyVoice models for China (Beijing) and Singapore only; eu-central-1 documents qwen-audio-3.1-tts-flash only and is therefore not a CosyVoice region. Catalog regions and voices mirror the adapter SUPPORTED_REGIONS / VOICE_IDS exactly, so the catalog can never advertise a region or voice the adapter rejects.',
    requirements: { regions: ['cn-beijing', 'ap-southeast-1'], workspaceRequired: true, allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'aliyun-bailian-cosyvoice-tts-maas-v1', protocol: 'https', method: 'POST', hostTemplate: '{workspaceId}.{region}.maas.aliyuncs.com', path: '/api/v1/services/audio/tts/SpeechSynthesizer', regionScoped: true, workspaceScoped: true, confirmed: true },
    models: ['cosyvoice-v3-plus', 'cosyvoice-v3-flash', 'cosyvoice-v2'],
    voices: ['longanyang', 'longanhuan', 'longhuhu_v3', 'longjielidou_v3', 'longniuniu_v3', 'longlaotie_v3', 'longxiaochun_v2', 'longxiaoxia_v2', 'longxiaocheng_v2', 'longyichen', 'longyumi_v2'],
    pilot: true,
    reusable: true
  },
  // Modeled only: Aliyun Bailian voice clone / design / management for Qwen
  // and CosyVoice. The current code declares voiceClone=false, voiceDesign=false
  // and implements no provider clone/design/management flow. Official API
  // product availability and endpoints are unconfirmed, so these entries stay
  // not_implemented and non-pilot (cannot be bound/created/resolved).
  {
    capabilityId: 'tts:aliyun-qwen.clone', issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-qwen-clone',
    providerId: 'aliyun-qwen', apiProduct: 'bailian-qwen-voice-clone', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'Modeled separately to keep voice cloning isolated from online speech synthesis. No Qwen voice clone implementation exists (voiceClone=false); official API product/path unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['cn-beijing', 'ap-southeast-1', 'eu-central-1'], workspaceRequired: true, allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'aliyun-bailian-qwen-voice-clone-unconfirmed', protocol: null, method: null, hostTemplate: null, path: null, regionScoped: true, workspaceScoped: true, confirmed: false },
    reusable: false
  },
  {
    capabilityId: 'tts:aliyun-qwen.design', issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-qwen-design',
    providerId: 'aliyun-qwen', apiProduct: 'bailian-qwen-voice-design', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'Modeled separately to keep voice design isolated from online speech synthesis. No Qwen voice design implementation exists (voiceDesign=false); official API product/path unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['cn-beijing', 'ap-southeast-1', 'eu-central-1'], workspaceRequired: true, allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'aliyun-bailian-qwen-voice-design-unconfirmed', protocol: null, method: null, hostTemplate: null, path: null, regionScoped: true, workspaceScoped: true, confirmed: false },
    reusable: false
  },
  {
    capabilityId: 'tts:aliyun-qwen.management', issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-qwen-management',
    providerId: 'aliyun-qwen', apiProduct: 'bailian-qwen-voice-management', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'Modeled separately to keep voice management isolated from online speech synthesis. No Qwen voice management implementation exists; official API product/path unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['cn-beijing', 'ap-southeast-1', 'eu-central-1'], workspaceRequired: true, allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'aliyun-bailian-qwen-voice-management-unconfirmed', protocol: null, method: null, hostTemplate: null, path: null, regionScoped: true, workspaceScoped: true, confirmed: false },
    reusable: false
  },
  {
    capabilityId: 'tts:aliyun-cosyvoice.clone', issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-cosyvoice-clone',
    providerId: 'aliyun-cosyvoice', apiProduct: 'bailian-cosyvoice-voice-clone', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'Modeled separately to keep voice cloning isolated from online speech synthesis. No CosyVoice voice clone implementation exists (voiceClone=false); official API product/path unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['cn-beijing', 'ap-southeast-1', 'eu-central-1'], workspaceRequired: true, allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'aliyun-bailian-cosyvoice-voice-clone-unconfirmed', protocol: null, method: null, hostTemplate: null, path: null, regionScoped: true, workspaceScoped: true, confirmed: false },
    reusable: false
  },
  {
    capabilityId: 'tts:aliyun-cosyvoice.design', issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-cosyvoice-design',
    providerId: 'aliyun-cosyvoice', apiProduct: 'bailian-cosyvoice-voice-design', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'Modeled separately to keep voice design isolated from online speech synthesis. No CosyVoice voice design implementation exists (voiceDesign=false); official API product/path unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['cn-beijing', 'ap-southeast-1', 'eu-central-1'], workspaceRequired: true, allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'aliyun-bailian-cosyvoice-voice-design-unconfirmed', protocol: null, method: null, hostTemplate: null, path: null, regionScoped: true, workspaceScoped: true, confirmed: false },
    reusable: false
  },
  {
    capabilityId: 'tts:aliyun-cosyvoice.management', issuer: 'aliyun-bailian', surface: 'voice-online', consumerId: 'voice:aliyun-cosyvoice-management',
    providerId: 'aliyun-cosyvoice', apiProduct: 'bailian-cosyvoice-voice-management', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'unverified', sourceUrl: '', verifiedAt: '2026-12-28', level: 'E' },
    implementationStatus: 'not_implemented',
    implementationNotes: 'Modeled separately to keep voice management isolated from online speech synthesis. No CosyVoice voice management implementation exists; official API product/path unconfirmed. Cannot be bound, created or resolved.',
    requirements: { regions: ['cn-beijing', 'ap-southeast-1', 'eu-central-1'], workspaceRequired: true, allowedAccountTypes: ['payg', 'unknown'] },
    endpointProfile: { profileId: 'aliyun-bailian-cosyvoice-voice-management-unconfirmed', protocol: null, method: null, hostTemplate: null, path: null, regionScoped: true, workspaceScoped: true, confirmed: false },
    reusable: false
  },
  {
    capabilityId: 'llm:aliyun.chat', issuer: 'aliyun-bailian', surface: 'llm', consumerId: 'llm:aliyun',
    providerId: 'aliyun', apiProduct: 'dashscope-openai-chat', authAdapter: 'bearer', authScheme: 'bearer',
    implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['cn'], allowedAccountTypes: ['unknown'] }, reusable: false
  },
  {
    capabilityId: 'llm:bigmodel.chat', issuer: 'zhipu-bigmodel', surface: 'llm', consumerId: 'llm:bigmodel',
    providerId: 'bigmodel', apiProduct: 'bigmodel-chat', authAdapter: 'bearer', implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['cn'], allowedAccountTypes: ['unknown'], forbiddenIssuers: ['zhipu-zai'] }, reusable: false
  },
  {
    capabilityId: 'tts:bigmodel.content', issuer: 'zhipu-bigmodel', surface: 'voice-online', consumerId: 'voice:bigmodel',
    providerId: 'bigmodel', apiProduct: 'bigmodel-audio-speech', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://docs.bigmodel.cn/api-reference/模型-api/文本转语音', verifiedAt: '2027-01-02', level: 'A' },
    implementationStatus: 'implemented',
    implementationNotes: 'Zhipu BigModel GLM-TTS online speech synthesis via POST https://open.bigmodel.cn/api/paas/v4/audio/speech with Authorization: Bearer <API Key> (same open-platform key as llm:bigmodel.chat, issuer zhipu-bigmodel; explicit product-scope confirmation plus a separate ConsumerBinding). Model glm-tts; 7 official system voices; non-streaming whole-response audio/wav at 24000 Hz; input <= 1024 characters; speed [0.5, 2]; volume (0, 10]. pcm container details are not documented officially, so pcm is rejected (fail-closed). Voice clone (/paas/v4/voice/clone) and ASR (/paas/v4/audio/transcriptions) are separate capabilities and are not covered by this entry.',
    requirements: { regions: ['cn'], workspaceRequired: false, allowedAccountTypes: ['payg', 'unknown'], forbiddenIssuers: ['zhipu-zai'], endpointHosts: ['open.bigmodel.cn'] },
    endpointProfile: { profileId: 'bigmodel-audio-speech-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { cn: 'open.bigmodel.cn' }, path: '/api/paas/v4/audio/speech', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['glm-tts'],
    voices: ['tongtong', 'chuichui', 'xiaochen', 'jam', 'kazi', 'douji', 'luodo'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'llm:zhipu.chat', issuer: 'zhipu-zai', surface: 'llm', consumerId: 'llm:zhipu',
    providerId: 'zhipu', apiProduct: 'zhipu-chat', authAdapter: 'bearer', implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['cn'], allowedAccountTypes: ['unknown'], forbiddenIssuers: ['zhipu-bigmodel'] }, reusable: false
  },
  {
    capabilityId: 'llm:kimi-cn.chat', issuer: 'moonshot-cn', surface: 'llm', consumerId: 'llm:kimi-cn',
    providerId: 'kimi-cn', apiProduct: 'moonshot-cn-chat', authAdapter: 'bearer', implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['cn'], allowedAccountTypes: ['unknown'], forbiddenIssuers: ['moonshot-global'] }, reusable: false
  },
  {
    capabilityId: 'llm:kimi.chat', issuer: 'moonshot-global', surface: 'llm', consumerId: 'llm:kimi',
    providerId: 'kimi', apiProduct: 'moonshot-global-chat', authAdapter: 'bearer', implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['global'], allowedAccountTypes: ['unknown'], forbiddenIssuers: ['moonshot-cn'] }, reusable: false
  },
  {
    capabilityId: 'llm:tencent.chat', issuer: 'tencent-tokenhub-cn', surface: 'llm', consumerId: 'llm:tencent',
    providerId: 'tencent', apiProduct: 'tokenhub-chat', authAdapter: 'bearer', implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['cn'], allowedAccountTypes: ['unknown'], forbiddenIssuers: ['tencent-tokenhub-sg'] }, reusable: false
  },
  {
    capabilityId: 'tts:tencent-tokenhub.content', issuer: 'tencent-tokenhub-cn', surface: 'voice-online', consumerId: 'voice:tencent-tokenhub',
    providerId: 'tencent-tokenhub', apiProduct: 'tokenhub-tenlai-tts', authAdapter: 'bearer', authScheme: 'bearer',
    officialAvailability: { status: 'available', sourceUrl: 'https://cloud.tencent.com/document/product/1025/140153', verifiedAt: '2027-01-02', level: 'A' },
    implementationStatus: 'implemented',
    implementationNotes: 'Tencent TokenHub Tenlai-TTS-v1 synchronous speech synthesis via POST https://tokenhub.tencentmaas.com/v1/tenlai/ttsproxy/text_to_voice with Authorization: Bearer <API Key> (official: https://cloud.tencent.com/document/product/1025/140153). Model tenlai-tts-v1.0; 30 documented system voices; mp3/pcm at 8000/16000/24000 Hz; speed [-2, 6]; volume [-10, 10]; text <= 100 Chinese characters or ~300 Latin letters; HTTP whole-response. Same CN TokenHub API Key as llm:tencent.chat (no SecretId/SecretKey signature, no extra AppId); speech-model access must be enabled and post-paid in the TokenHub console, otherwise the call fails with 401/402. Strictly isolated from the international site tencent-tokenhub-sg.',
    requirements: { regions: ['cn'], workspaceRequired: false, allowedAccountTypes: ['unknown'], forbiddenIssuers: ['tencent-tokenhub-sg'], endpointHosts: ['tokenhub.tencentmaas.com'] },
    endpointProfile: { profileId: 'tokenhub-tenlai-tts-v1', protocol: 'https', transport: 'http', method: 'POST', hostByRegion: { cn: 'tokenhub.tencentmaas.com' }, path: '/v1/tenlai/ttsproxy/text_to_voice', regionScoped: true, workspaceScoped: false, confirmed: true },
    models: ['tenlai-tts-v1.0'],
    voices: ['402000', '402001', '402002', '403015', '403016', '403017', '403018', '403019', '403020', '403021', '404003', '404004', '403009', '403010', '403011', '403012', '403013', '403014', '404000', '404001', '404002', '403000', '403001', '403002', '403003', '403004', '403005', '403006', '403007', '403008'],
    pilot: true,
    reusable: true
  },
  {
    capabilityId: 'llm:tencent-sg.chat', issuer: 'tencent-tokenhub-sg', surface: 'llm', consumerId: 'llm:tencent-sg',
    providerId: 'tencent-sg', apiProduct: 'tokenhub-chat-sg', authAdapter: 'bearer', implementationStatus: 'implemented', resolverSupported: true,
    requirements: { regions: ['global'], allowedAccountTypes: ['unknown'], forbiddenIssuers: ['tencent-tokenhub-cn'] }, reusable: false
  },
  {
    capabilityId: 'llm:custom.chat', issuer: 'custom', surface: 'llm', consumerId: 'llm:custom',
    providerId: 'custom', apiProduct: 'custom-chat', authAdapter: 'bearer', implementationStatus: 'implemented',
    requirements: { regions: ['global', 'cn'], allowedAccountTypes: ['unknown'] }, reusable: false
  }
];

const CAPABILITIES = Object.freeze(RAW.map(buildEntry));
const BY_ID = new Map(CAPABILITIES.map(function (c) { return [c.capabilityId, c]; }));
const BY_CONSUMER = new Map(CAPABILITIES.map(function (c) { return [c.consumerId, c]; }));

function isResolverSupported(capabilityOrId) {
  const c = typeof capabilityOrId === 'string' ? BY_ID.get(capabilityOrId) : capabilityOrId;
  return !!(c && (c.pilot === true || c.resolverSupported === true));
}

function isLegacyCompatible(capabilityOrId) {
  const c = typeof capabilityOrId === 'string' ? BY_ID.get(capabilityOrId) : capabilityOrId;
  return !!(c && c.legacyCompatible === true);
}

function listCapabilities(filter) {
  const f = filter || {};
  return CAPABILITIES.filter(function (c) {
    if (f.issuer && c.issuer !== f.issuer) return false;
    if (f.surface && c.surface !== f.surface) return false;
    if (f.pilotOnly && !c.pilot) return false;
    if (f.resolverSupported !== undefined && isResolverSupported(c) !== (f.resolverSupported === true)) return false;
    if (f.legacyCompatible !== undefined && (c.legacyCompatible === true) !== (f.legacyCompatible === true)) return false;
    if (f.implementationStatus && c.implementationStatus !== f.implementationStatus) return false;
    return true;
  }).map(function (c) { return c; });
}

function getCapability(capabilityId) {
  return BY_ID.get(String(capabilityId || '')) || null;
}

function getCapabilityByConsumerId(consumerId) {
  return BY_CONSUMER.get(String(consumerId || '')) || null;
}

function findConsumerCapability(surface, providerId) {
  for (let i = 0; i < CAPABILITIES.length; i++) {
    const c = CAPABILITIES[i];
    if (c.surface === surface && c.providerId === providerId && c.pilot) return c;
  }
  return null;
}

function findCapabilityByProvider(surface, providerId) {
  for (let i = 0; i < CAPABILITIES.length; i++) {
    const c = CAPABILITIES[i];
    if (c.surface === surface && c.providerId === providerId) return c;
  }
  return null;
}

function listApiProductsForIssuer(issuer) {
  const id = String(issuer || '');
  const out = [];
  for (const c of CAPABILITIES) {
    if (c.issuer === id && out.indexOf(c.apiProduct) < 0) out.push(c.apiProduct);
  }
  return out;
}

function assertCatalogIntegrity(catalog) {
  const list = Array.isArray(catalog) ? catalog : CAPABILITIES;
  const issues = [];
  const ids = new Set();
  const issuerByProvider = new Map();
  for (const c of list) {
    if (!c || typeof c.capabilityId !== 'string' || !c.capabilityId) { issues.push('missing capabilityId'); continue; }
    if (ids.has(c.capabilityId)) issues.push('duplicate capabilityId: ' + c.capabilityId);
    ids.add(c.capabilityId);
    if (!c.issuer) issues.push(c.capabilityId + ': missing issuer');
    if (!c.apiProduct) issues.push(c.capabilityId + ': missing apiProduct');
    if (!c.authAdapter) issues.push(c.capabilityId + ': missing authAdapter');
    if (!c.implementationStatus) issues.push(c.capabilityId + ': missing implementationStatus');
    if (!c.requirements || !Array.isArray(c.requirements.requiredIssuers)) issues.push(c.capabilityId + ': missing requirements.requiredIssuers');
    else if (c.issuer && c.requirements.requiredIssuers.indexOf(c.issuer) < 0) issues.push(c.capabilityId + ': requiredIssuers must contain issuer');
    if (c.requirements && Array.isArray(c.requirements.forbiddenIssuers) && c.requirements.forbiddenIssuers.indexOf(c.issuer) >= 0) {
      issues.push(c.capabilityId + ': issuer listed as forbidden');
    }
    if (c.implementationStatus === 'deprecated') {
      if (!c.lifecycle || !c.lifecycle.replacementCapabilityId) issues.push(c.capabilityId + ': deprecated entry needs replacementCapabilityId');
      else if (!BY_ID.has(c.lifecycle.replacementCapabilityId) && !list.some(function (x) { return x && x.capabilityId === c.lifecycle.replacementCapabilityId; })) {
        issues.push(c.capabilityId + ': replacement capability missing');
      }
    }
    if (c.issuer === 'custom' || c.issuer === 'local') {
      if (c.reusable !== false) issues.push(c.capabilityId + ': custom/local must not be reusable across online capabilities');
    }
    if (c.surface === 'voice-online' || c.surface === 'llm') {
      const key = c.surface + ':' + c.providerId;
      if (issuerByProvider.has(key) && issuerByProvider.get(key) !== c.issuer) {
        issues.push(key + ': provider mapped to multiple issuers');
      }
      issuerByProvider.set(key, c.issuer);
    }
  }
  function issuerOf(id) { const c = list.find(function (x) { return x && x.capabilityId === id; }); return c ? c.issuer : null; }
  const isolationPairs = [
    ['tts:minimax-native.content', 'tts:aliyun-minimax.content'],
    ['tts:minimax-native-cn.content', 'tts:aliyun-minimax.content'],
    ['tts:minimax-native-ws.content', 'tts:aliyun-minimax.content'],
    ['tts:minimax-native-cn-ws.content', 'tts:aliyun-minimax.content'],
    ['tts:minimax-native.content', 'tts:minimax-native-cn.content'],
    ['tts:minimax-native.content', 'tts:minimax-native-cn-ws.content'],
    ['tts:minimax-native-ws.content', 'tts:minimax-native-cn.content'],
    ['tts:minimax-native-ws.content', 'tts:minimax-native-cn-ws.content'],
    ['tts:minimax-native-ws.bidi', 'tts:minimax-native-cn-ws.bidi'],
    ['tts:minimax-native.design', 'tts:minimax-native-cn.design'],
    ['tts:minimax-native.management', 'tts:minimax-native-cn.management'],
    ['tts:minimax-native.clone', 'tts:minimax-native-cn.clone'],
    ['tts:volc-doubao.content', 'llm:volcengine.chat'],
    ['tts:volc-doubao-ws.content', 'llm:volcengine.chat'],
    ['tts:volc-doubao-bidi.content', 'llm:volcengine.chat'],
    ['tts:volc-doubao.content', 'llm:byteplus.chat'],
    ['tts:volc-doubao-ws.content', 'llm:byteplus.chat'],
    ['tts:volc-doubao-bidi.content', 'llm:byteplus.chat'],
    ['llm:minimax.chat', 'llm:minimax-cn.chat'],
    ['llm:bigmodel.chat', 'llm:zhipu.chat'],
    ['llm:kimi-cn.chat', 'llm:kimi.chat'],
    ['llm:tencent.chat', 'llm:tencent-sg.chat'],
    ['llm:siliconflow.chat', 'llm:siliconflow-global.chat'],
    ['tts:siliconflow.content', 'tts:siliconflow-global.content'],
    ['llm:siliconflow.chat', 'tts:siliconflow-global.content'],
    ['tts:siliconflow.content', 'llm:siliconflow-global.chat'],
    ['tts:siliconflow.voice-clone', 'tts:siliconflow-global.content'],
    ['tts:siliconflow.voice-management', 'tts:siliconflow-global.content'],
    ['tts:siliconflow.dynamic-voice', 'tts:siliconflow-global.content']
  ];
  for (const pair of isolationPairs) {
    const a = issuerOf(pair[0]);
    const b = issuerOf(pair[1]);
    if (a && b && a === b) issues.push('issuer isolation violated: ' + pair[0] + ' / ' + pair[1]);
  }
  return { ok: issues.length === 0, issues: issues };
}

const catalogCheck = assertCatalogIntegrity();
if (!catalogCheck.ok) {
  throw new Error('AI capability catalog integrity check failed: ' + catalogCheck.issues.join('; '));
}

module.exports = {
  CATALOG_VERSION: CATALOG_VERSION,
  CAPABILITIES: CAPABILITIES,
  listCapabilities: listCapabilities,
  getCapability: getCapability,
  getCapabilityByConsumerId: getCapabilityByConsumerId,
  findConsumerCapability: findConsumerCapability,
  findCapabilityByProvider: findCapabilityByProvider,
  listApiProductsForIssuer: listApiProductsForIssuer,
  isResolverSupported: isResolverSupported,
  isLegacyCompatible: isLegacyCompatible,
  assertCatalogIntegrity: assertCatalogIntegrity
};
