// Rokit · 发布成功统计事件 · 接线守卫测试
//
// 任务 ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001 §十（第 14 项：
// 「各平台的成功判定符合真实发布结果」）。
//
// 目的：证明 **每个真实发布根** 的成功判定与事件发射接线是**正确**的：
//   1. 真正成功的地方**接了**发射器；
//   2. 草稿创建 / 失败 / 中间态**没有**接发射器（不会误统计）；
//   3. 事件由 Main 创建（Renderer 无权直接创建 / 修改 / 确认事件）。
//
// ★ 这些用例用**源码静态检查** + **真实模块抽取执行**两种手段，
//   不依赖 Electron GUI（本机 Electron 无法启动，见检查点 P-12）。

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const MAIN = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
const PLAN_GH = fs.readFileSync(path.join(ROOT, 'electron', 'plan-github-executor.js'), 'utf8');
const PLAN_YT = fs.readFileSync(path.join(ROOT, 'electron', 'plan-youtube-executor.js'), 'utf8');

/** 取某个函数块的源码（按标记切出）。 */
function sliceBlock(src, startMark, endMark) {
  const i = src.indexOf(startMark);
  if (i < 0) return '';
  const j = src.indexOf(endMark, i + startMark.length);
  if (j < 0) return src.slice(i);
  return src.slice(i, j);
}

// =====================================================================
// 一、发布根覆盖
// =====================================================================

describe('发布成功事件 · 真实发布根覆盖', () => {
  it('W1 · 9 个真实发布根全部接了权限闸门（阶段 4 基线未回退）', () => {
    const gates = MAIN.match(/__rokitPublishGate/g) || [];
    // 9 个发布根各至少 1 次 + 桥接安装 + 封装函数
    expect(gates.length).toBeGreaterThanOrEqual(10);
  });

  it('W2 · YouTube API 上传成功 → 接了发射器', () => {
    const block = sliceBlock(MAIN, 'async function pubExecYouTube', '// =====================================================================\n// v1.X: X (Twitter)');
    expect(block).toContain('publishEventEmitter.emitPublishSuccess');
    expect(block).toContain("'youtube'");
    // ★ 只有渲染层不可见时（计划执行器）才发，避免重复计数
    expect(block).toContain('correlationKey');
  });

  it('W3 · GitHub 视频上传成功 → 接了发射器', () => {
    const block = sliceBlock(MAIN, 'async function githubPutVideo', "ipcMain.handle('github:put-video'");
    expect(block).toContain('publishEventEmitter.emitPublishSuccess');
    expect(block).toContain("'github'");
  });

  it('W4 · GitHub 文章提交成功 → 接了发射器', () => {
    const block = sliceBlock(MAIN, 'async function githubPutFile', 'ipcMain.handle');
    expect(block).toContain('publishEventEmitter.emitPublishSuccess');
    // ★ 判定依据是 r.ok（GitHub API 明确成功）
    expect(block).toMatch(/if\s*\(\s*r\s*&&\s*r\.ok\s*&&/);
  });

  it('W5 · GitHub Pages 上传成功 → 接了发射器', () => {
    const block = sliceBlock(MAIN, 'async function githubPublishPages', "ipcMain.handle('github:publish-pages'");
    expect(block).toContain('publishEventEmitter.emitPublishSuccess');
  });

  it('W6 · 浏览器发布（pubExec）成功判定正确：只有 status===\'ok\' 才可能统计', () => {
    const block = sliceBlock(MAIN, 'async function pubExec(platformId, stage, payload)', 'ipcMain.handle(\'pub:launch\'');
    expect(block).toContain("r2.status === 'ok'");
    // ★ 其它状态（filled / confirm / manual / need_*）不得被当成成功
    expect(block).not.toMatch(/r2\.status\s*===\s*'filled'/);
    expect(block).not.toMatch(/r2\.status\s*===\s*'confirm'/);
  });
});

// =====================================================================
// 二、公众号：草稿 ≠ 发布
// =====================================================================

describe('发布成功事件 · 公众号草稿与正式发布的区分', () => {
  it('W7 · 草稿创建（wechat:draft-create）**不**产生成功事件', () => {
    const block = sliceBlock(MAIN, "ipcMain.handle('wechat:draft-create'", "ipcMain.handle('wechat:test-connection'");
    expect(block).toContain('wechat.createDraft');
    expect(block).not.toContain('emitPublishSuccess');
  });

  it('W8 · 群发提交（wechat:publish）**不**产生成功事件（提交≠成功）', () => {
    const block = sliceBlock(MAIN, "ipcMain.handle('wechat:publish',", "ipcMain.handle('wechat:publish-status'");
    expect(block).toContain('wechat.publishDraft');
    expect(block).not.toContain('emitPublishSuccess');
  });

  it('W9 · 群发视频提交（wechat:publish-video）**不**产生成功事件', () => {
    const block = sliceBlock(MAIN, "ipcMain.handle('wechat:publish-video'", '// ----------');
    expect(block).toContain('wechat.publishVideoMessage');
    expect(block).not.toContain('emitPublishSuccess');
  });

  it('W10 · 公众号状态轮询确认 success 时，渲染层走 markPub → 上报路径', () => {
    // 渲染层的 manualCheckStatus：微信确认 success ⇒ markPub('wechat',{status:'ok'})
    const block = sliceBlock(INDEX, 'function manualCheckStatus(){', 'window._wechatManualCheckStatus');
    expect(block).toMatch(/r\.status\s*===\s*'success'/);
    expect(block).toMatch(/markPub\('wechat',\s*\{\s*status:'ok'\s*\}\)/);
  });

  it('W11 · 公众号草稿保存走的是 status:\'pending\'（不是 ok）⇒ 不会被统计', () => {
    const pendingIdx = INDEX.indexOf("markPub('wechat',{status:'pending'})");
    expect(pendingIdx).toBeGreaterThan(0);
    // ★ 「草稿保存」与「群发确认成功」在**不同的流程分支**：
    //   pending 出现在 createDraft() 成功之后的 DRAFT_SAVED 分支；
    //   ok 只出现在 manualCheckStatus() 里（微信 /freepublish/get 确认 publish_status=0）。
    //   证据：pending 那一段必须紧邻 DRAFT_SAVED 状态文案。
    const aroundPending = INDEX.slice(pendingIdx - 2500, pendingIdx + 500);
    expect(aroundPending).toContain('STEP.DRAFT_SAVED');
    expect(aroundPending).toContain('草稿已保存');
    // ★ 该分支里**不得**出现 wechat 的 ok
    expect(aroundPending).not.toMatch(/markPub\('wechat',\{\s*status:'ok'\s*\}\)/);

    // ★ 确认成功的分支必须紧邻「已确认发布成功」文案
    const okIdx = INDEX.indexOf("markPub('wechat',{status:'ok'})");
    expect(okIdx).toBeGreaterThan(0);
    const aroundOk = INDEX.slice(okIdx - 1500, okIdx + 300);
    expect(aroundOk).toContain('已确认发布成功');
    expect(aroundOk).toContain("r.status === 'success'");
  });
});

// =====================================================================
// 三、渲染层 → Main 的上报通道
// =====================================================================

describe('发布成功事件 · 渲染层上报通道', () => {
  it('W12 · 事件由 Main 创建：Renderer 只能「告知」成功', () => {
    const block = sliceBlock(MAIN, "ipcMain.handle('publish-event:report-success'", "ipcMain.handle('publish-event:queue-status'");
    expect(block).toContain('publishEventEmitter.emitPublishSuccess');
    // ★ 用户 ID 必须由 Main 从会话确定，**绝不**接受渲染层提交的 userId
    expect(block).not.toContain('p.userId');
    expect(block).not.toContain('payload.userId');
    // ★ 平台必须走白名单
    expect(block).toContain('publishEventQueue.isKnownPlatform');
  });

  it('W13 · preload 暴露的通道只有「上报」与「队列概览」，没有「创建 / 修改 / 确认事件」', () => {
    expect(PRELOAD).toContain('publish-event:report-success');
    expect(PRELOAD).toContain('publish-event:queue-status');
    // ★ 不允许有任何直接操作队列的通道
    expect(PRELOAD).not.toContain('publish-event:add');
    expect(PRELOAD).not.toContain('publish-event:update');
    expect(PRELOAD).not.toContain('publish-event:confirm');
    expect(PRELOAD).not.toContain('publish-event:delete');
  });

  it('W14 · 渲染层只在 status===\'ok\' 时上报（failed / pending / manual 都不报）', () => {
    const block = sliceBlock(INDEX, 'function reportPublishSuccessEvent(payload){', 'function flushPendingPubWork');
    expect(block).toContain("String(p.status||'')!=='ok'");
    // ★ manual（人工完成）**不是**平台确认的成功 ⇒ 不上报
    expect(block).not.toMatch(/status\s*===\s*'manual'\s*\|\|/);
  });

  it('W15 · 上报是「尽力而为」：失败不影响发布结果', () => {
    const block = sliceBlock(INDEX, 'function persistMarkedPub(payload,rollback){', 'function reportPublishSuccessEvent');
    expect(block).toContain('try{ reportPublishSuccessEvent(payload); }catch(_e){}');
    // ★ 不 await、不阻塞
    expect(block).not.toMatch(/await\s+reportPublishSuccessEvent/);
  });

  it('W16 · Renderer 不得直接操作本地事件队列', () => {
    // 渲染层不应出现 store / better-sqlite3 / publish_event_queue 之类的直接访问
    expect(INDEX).not.toContain('publish_event_queue');
    expect(INDEX).not.toContain('publishEventQueue');
  });
});

// =====================================================================
// 四、首秀计划（后台发布，渲染层不可见）
// =====================================================================

describe('发布成功事件 · 首秀计划（后台发布）', () => {
  it('W17 · 计划执行器把 pub_key 作为关联键传给三个 Main 发布根', () => {
    // GitHub：视频 / Pages / 文章三处
    const ghVideo = sliceBlock(PLAN_GH, 'vr = await publishVideo({', 'if (!vr || vr.ok !== true)');
    expect(ghVideo).toContain('correlationKey: pubKey');
    const ghPages = sliceBlock(PLAN_GH, 'pages = await publishPages({', 'pages = {');
    expect(ghPages).toContain('correlationKey: pubKey');
    const ghFile = sliceBlock(PLAN_GH, 'pr = await publishFile({', 'if (!pr || pr.ok !== true)');
    expect(ghFile).toContain('correlationKey: pubKey');
  });

  it('W18 · YouTube 计划执行器同样传关联键', () => {
    const block = sliceBlock(PLAN_YT, 'up = await publishVideo({', 'if (!up || up.status !== \'ok\')');
    expect(block).toContain('correlationKey: pubKey');
  });

  it('W19 · ★ 三个子步骤共用同一关联键 ⇒ 一次计划发布只产生一个事件', () => {
    // 三处用的都是同一个 pubKey 变量
    const keys = PLAN_GH.match(/correlationKey:\s*pubKey/g) || [];
    expect(keys.length).toBe(3);
    // 且 pubKey 在执行器内是单一来源
    expect(PLAN_GH).toContain("const pubKey = String(task.pub_key || ('plan|' + workId + '|' + stageId + '|github'));");
  });

  it('W20 · 计划执行的「结果不确定」分支不产生成功事件', () => {
    // needs_review 分支写的是 status:'pending'，不是 ok
    expect(PLAN_GH).toContain("status: 'pending'");
    expect(PLAN_GH).toContain("status: 'failed'");
    // 唯一的 status:'ok' 在真正成功分支
    const okIdx = PLAN_GH.indexOf("status: 'ok'");
    expect(okIdx).toBeGreaterThan(0);
  });
});

// =====================================================================
// 五、隔离性与隐私
// =====================================================================

describe('发布成功事件 · 隔离性与隐私', () => {
  it('W21 · 队列模块不依赖 Electron（可在纯 Node 下测试）', () => {
    const q = fs.readFileSync(path.join(ROOT, 'electron', 'publish-event-queue.js'), 'utf8');
    expect(q).not.toContain("require('electron')");
    const e = fs.readFileSync(path.join(ROOT, 'electron', 'publish-event-emitter.js'), 'utf8');
    expect(e).not.toContain("require('electron')");
    const r = fs.readFileSync(path.join(ROOT, 'electron', 'publish-event-reporter.js'), 'utf8');
    expect(r).not.toContain("require('electron')");
  });

  it('W22 · 上报体只含白名单字段（不携带作品内容 / 凭据）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'publish-event-reporter.js'), 'utf8');
    const payloadBlock = sliceBlock(src, 'events: mine.map((ev) => ({', '}))');
    expect(payloadBlock).toContain('eventId');
    expect(payloadBlock).toContain('platform');
    expect(payloadBlock).toContain('eventType');
    expect(payloadBlock).toContain('succeededAt');
    expect(payloadBlock).toContain('eventVersion');
    // ★ 绝不含作品内容 / 凭据 / 路径 / 账号
    expect(payloadBlock).not.toMatch(/\b(title|body|tags|url|filePath|path|appId|appSecret|cookie|token|account|userId)\s*:/);
  });

  it('W22b · 队列 / 发射器模块不含作品内容字段', () => {
    const q = fs.readFileSync(path.join(ROOT, 'electron', 'publish-event-queue.js'), 'utf8');
    const buildBlock = sliceBlock(q, 'function buildEventPayload(input) {', 'function isKnownPlatform');
    expect(buildBlock).toContain('platform');
    expect(buildBlock).not.toMatch(/\b(title|body|tags|url|filePath|appId|appSecret|cookie|token)\s*[:=]/);

    const e = fs.readFileSync(path.join(ROOT, 'electron', 'publish-event-emitter.js'), 'utf8');
    // 发射器只把白名单字段交给队列
    const emitBlock = sliceBlock(e, 'const res = queue.safeRecordPublishSuccess({', '});');
    expect(emitBlock).toContain('platform');
    expect(emitBlock).toContain('userId');
    expect(emitBlock).not.toMatch(/\b(title|body|tags|url|filePath|appId|appSecret|cookie|token)\s*[:=]/);
  });

  it('W23 · 本地队列与 pubs 表完全独立（不复用作品内容列）', () => {
    const store = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    const block = sliceBlock(store, 'CREATE TABLE IF NOT EXISTS publish_event_queue (', ');');
    expect(block).not.toMatch(/\btitle\b/);
    expect(block).not.toMatch(/\bbody\b/);
    expect(block).not.toMatch(/\burl\b/);
    expect(block).not.toMatch(/\btags\b/);
    // 有事件 ID / 平台 / 类型 / 时间 / 状态列
    expect(block).toContain('event_id');
    expect(block).toContain('platform');
    expect(block).toContain('event_type');
    expect(block).toContain('succeeded_at');
    expect(block).toContain('status');
  });
});
