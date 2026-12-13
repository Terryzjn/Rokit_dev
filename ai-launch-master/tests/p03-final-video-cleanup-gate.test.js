'use strict';

// Rokit · P0-3 回归：自动清理成品视频的**临时安全闸门**（fail-closed）
// ------------------------------------------------------------------
// 核心规则：
//   只有在**显式**标志位 referenceSourcesComplete === true（= 全部引用来源
//   已成功查询、结果确实为空 ⇒「已确认无引用」）时，才允许自动清理链路
//   删除 temp/videos/final/ 下的成品视频。
//
//   以下一律不能当作「无引用」：
//     · 引用来源尚未完整接入（pubs 保护 / 活动资产保护 / 统一枚举入口未落地）
//     · 任一引用来源读取失败
//     · 引用扫描结果不完整
//     · 引用状态无法确认
//     · 仅凭 references.length === 0 推断
//
// ★ 本文件是**临时止血**的回归测试，不是「final 组永不自动清理」的业务规则：
//   P1-1（collectAssetReferences）+ P1-2（pubs.video_path）+ P1-4（活动资产枚举）
//   全部完成后，由统一引用判定取代本闸门（见 S2-B 主计划 §7.0.4）。

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const H = require('./helpers/plan-store');

// —— 真实生产清理模块 ——
const cleanup = require(path.join(ROOT, 'electron', 'video-temp-cleanup.js'));

let tmpRoot = '';
function makeTmp() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-p03-gate-'));
  return tmpRoot;
}
function cleanupTmp() {
  if (!tmpRoot) return;
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_e) {}
  tmpRoot = '';
}
function makeFinalDir() {
  const d = path.join(makeTmp(), 'temp', 'videos', 'final');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function makeVideo(dir, name) {
  const f = path.join(dir, name);
  fs.writeFileSync(f, 'x');
  return f;
}

// —— 真实 Store（真实 SQLite / node:sqlite）+ 临时数据库 ——
let dbPath;
function newStore() {
  const mod = H.loadStoreFresh(false);
  return new mod.Store(dbPath);
}

// 假 store：只提供 assessFinalVideoCleanup（用于构造特定 verdict 形态）
function makeStore(verdictFn) {
  return {
    assessFinalVideoCleanup: function (videoPath, opts) {
      return verdictFn(videoPath, opts);
    }
  };
}

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-p03-db-'));
  dbPath = path.join(tmp, 'test.db');
  H.__p03DbTmp = tmp;
});

afterEach(() => {
  H.restoreDrivers();
  if (H.__p03DbTmp) { try { fs.rmSync(H.__p03DbTmp, { recursive: true, force: true }); } catch (_e) {} H.__p03DbTmp = null; }
  cleanupTmp();
  const id = require.resolve(path.join(H.ROOT, 'electron', 'store'));
  delete require.cache[id];
});

/* ==================================================================
   场景 1 · 引用来源未完整接入 → 成品视频被保护
   ------------------------------------------------------------------
   真实生产 Store 的 assessFinalVideoCleanup 在 P1-1/P1-2/P1-4 完成前，
   对「无未完成计划引用」的候选返回 eligible:true 但
   referenceSourcesComplete:false ⇒ 闸门必须保留文件。
   ================================================================== */
describe('P0-3 · 临时保护闸门（真实 Store）', () => {
  it('1. 引用来源未完整接入（referenceSourcesComplete=false）→ 成品视频被保护', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-gate-incomplete.mp4');

    const store = newStore();
    H.seedWork(store, 'w1', '作品一');
    // 让候选不再是「作品最新视频」，从而走到「无未完成计划引用」那条路径
    store.upsertSettingKv('finalVideo:w1', path.join(d, 'final-other.mp4'));

    // 先确认生产判定确实是「可删除但来源不完整」
    const verdict = store.assessFinalVideoCleanup(f, { managed: true });
    expect(verdict.eligible).toBe(true);
    expect(verdict.referenceSourcesComplete).toBe(false);

    const r = cleanup.cleanupTempFinalVideos(store, { root: d });

    // ★ 文件仍在，没有被删除
    expect(fs.existsSync(f)).toBe(true);
    expect(r.removedCount).toBe(0);
    expect(r.removed).not.toContain(f);
    // ★ 跳过原因可观测
    expect(r.skipped.length).toBe(1);
    const detail = r.skippedDetails.filter(x => x.path === f)[0];
    expect(detail).toBeTruthy();
    expect(String(detail.reason)).toMatch(/引用来源不完整/);
  });

  it('2. 引用扫描抛出异常 → 成品视频被保护（fail-closed，不误删）', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-gate-throw.mp4');

    // 注入异常：listPlanTasks 抛错 ⇒ 走到 store.js 的 scan.error 分支
    const store = newStore();
    store.listPlanTasks = function () { throw new Error('注入故障-p03'); };

    const verdict = store.assessFinalVideoCleanup(f, { managed: true });
    expect(verdict.ok).toBe(false);
    expect(verdict.referenceSourcesComplete).toBe(false);

    const r = cleanup.cleanupTempFinalVideos(store, { root: d });

    expect(fs.existsSync(f)).toBe(true);
    expect(r.removedCount).toBe(0);
  });

  it('3. 引用扫描返回不完整结果（unconfirmed=true）→ 成品视频被保护', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-gate-unconfirmed.mp4');

    const store = newStore();
    H.seedWork(store, 'w1', '作品一');
    // 造出「阶段仍引用该视频但任务行缺失」的不一致形态 ⇒ unconfirmed
    store.savePlanStages('w1', [{
      id: 's1', title: '阶段', desc: '', scheduledAt: H.FUTURE,
      platforms: ['github'], copy: { github: { title: 't', body: 'b', videoPath: f } }
    }]);
    store.run('DELETE FROM plan_tasks WHERE work_id = ?', ['w1']);

    const verdict = store.assessFinalVideoCleanup(f, { managed: true });
    expect(verdict.ok).toBe(false);
    expect(verdict.referenceSourcesComplete).toBe(false);

    const r = cleanup.cleanupTempFinalVideos(store, { root: d });

    expect(fs.existsSync(f)).toBe(true);
    expect(r.removedCount).toBe(0);
  });

  it('4. references 为空但完整性标记缺失 → 成品视频被保护（禁止用长度推断）', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-gate-noflag.mp4');

    // verdict 的 references 为空、eligible:true，但**没有** referenceSourcesComplete 字段
    const store = makeStore(() => ({
      ok: true, eligible: true, managed: true, latestWorkIds: [], references: [],
      reason: '不再是作品最新视频且无未完成计划引用'
    }));

    const r = cleanup.cleanupTempFinalVideos(store, { root: d });

    // ★ 标志位缺失 ⇒ 按「来源不完整」处理 ⇒ 保留
    expect(fs.existsSync(f)).toBe(true);
    expect(r.removedCount).toBe(0);
    expect(r.skipped.length).toBe(1);
    const detail = r.skippedDetails.filter(x => x.path === f)[0];
    expect(String(detail.reason)).toMatch(/引用来源不完整/);
  });

  it('5. 明确存在引用 → 成品视频被保护（控制组 A，行为不变）', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-gate-referenced.mp4');

    const store = newStore();
    H.seedWork(store, 'w1', '作品一');
    store.savePlanStages('w1', [{
      id: 's1', title: '阶段', desc: '', scheduledAt: H.FUTURE,
      platforms: ['github'], copy: { github: { title: 't', body: 'b', videoPath: f } }
    }]);

    const verdict = store.assessFinalVideoCleanup(f, { managed: true });
    expect(verdict.eligible).toBe(false);
    // 确认有引用 ⇒ 来源**完整**（这一路来源已成功查询且命中引用）
    expect(verdict.referenceSourcesComplete).toBe(true);

    const r = cleanup.cleanupTempFinalVideos(store, { root: d });

    expect(fs.existsSync(f)).toBe(true);
    expect(r.removedCount).toBe(0);
    expect(r.skipped.length).toBe(1);
  });

  it('6. 当前依赖未完成时，不得出现「确认无引用并允许删除」的结果', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-gate-never-eligible.mp4');

    const store = newStore();
    H.seedWork(store, 'w1', '作品一');
    store.upsertSettingKv('finalVideo:w1', path.join(d, 'final-newer.mp4'));

    const r = cleanup.cleanupTempFinalVideos(store, { root: d });

    // ★ 生产 Store 在 P1-1/P1-2/P1-4 完成前不产生 referenceSourcesComplete:true
    //   ⇒ 状态②「已确认无引用并允许删除」**不可达**
    expect(fs.existsSync(f)).toBe(true);
    expect(r.removedCount).toBe(0);
    expect(r.removed.length).toBe(0);
  });

  it('7. 闸门可单点关闭（gateEnabled:false）→ 行为回到既有 beforeDelete 结论', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-gate-off.mp4');

    const store = newStore();
    H.seedWork(store, 'w1', '作品一');
    store.upsertSettingKv('finalVideo:w1', path.join(d, 'final-newer.mp4'));

    const r = cleanup.cleanupTempFinalVideos(store, { root: d, gateEnabled: false });

    // 闸门关闭 ⇒ 按统一判定结论（eligible:true）删除
    expect(r.removedCount).toBe(1);
    expect(fs.existsSync(f)).toBe(false);
  });

  it('8. 闸门放行后（referenceSourcesComplete:true）才允许删除', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-gate-open.mp4');

    const store = makeStore(() => ({
      ok: true, eligible: true, managed: true, latestWorkIds: [], references: [],
      referenceSourcesComplete: true, reason: '已是统一判定结论'
    }));

    const r = cleanup.cleanupTempFinalVideos(store, { root: d });

    expect(r.removedCount).toBe(1);
    expect(fs.existsSync(f)).toBe(false);
  });

  it('9. 跳过原因可观测：skipped 计数 + reason 字段同时存在', () => {
    const d = makeFinalDir();
    const f1 = makeVideo(d, 'final-reason-1.mp4');
    const f2 = makeVideo(d, 'final-reason-2.mp4');

    const store = makeStore(() => ({
      ok: true, eligible: true, managed: true, latestWorkIds: [], references: [],
      reason: '不再是作品最新视频且无未完成计划引用'
    }));

    const r = cleanup.cleanupTempFinalVideos(store, { root: d });

    expect(r.skipped.length).toBe(2);
    expect(Array.isArray(r.skippedDetails)).toBe(true);
    expect(r.skippedDetails.length).toBe(2);
    r.skippedDetails.forEach(x => {
      expect(typeof x.path).toBe('string');
      expect(typeof x.reason).toBe('string');
      expect(String(x.reason).length).toBeGreaterThan(0);
    });
    expect(fs.existsSync(f1)).toBe(true);
    expect(fs.existsSync(f2)).toBe(true);
  });
});

/* ==================================================================
   P0-1 / P0-2 回归 —— 前序成果不得被破坏
   ================================================================== */
describe('P0-3 · P0-1 / P0-2 回归', () => {
  it('10. P0-1：计划引用扫描异常分支仍返回 fail-closed 结果（不抛 ReferenceError）', () => {
    const store = newStore();
    store.listPlanTasks = function () { throw new Error('注入故障-abc'); };

    let scan = null;
    let thrown = null;
    try {
      scan = store._collectPlanVideoReferences('c:\\x\\final.mp4');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBe(null);
    expect(scan.unconfirmed).toBe(true);
    expect(scan.error).toContain('注入故障-abc');
  });

  it('11. P0-2：删除作品后历史 pubs 记录仍然保留', () => {
    const store = newStore();
    H.seedWork(store, 'w1', '作品一');
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github',
      status: 'ok', title: 'v1', pub_key: 'gh|w1|1'
    });

    store.deleteWork('w1');

    expect(store.listWorks().length).toBe(0);
    expect(store.listPubs().length).toBe(1);
    expect(store.listPubs()[0].work_id).toBe('w1');
    expect(store.listPubs()[0].title).toBe('v1');
  });
});

/* ==================================================================
   IPC 边界：跳过原因必须透传到主进程返回（否则用户侧看不到原因）
   ================================================================== */
describe('P0-3 · IPC 边界透传', () => {
  it('12. main.js 的 video-temp:cleanup IPC 返回 skippedReasons', () => {
    const start = MAIN_SRC.indexOf("ipcMain.handle('video-temp:cleanup'");
    expect(start).toBeGreaterThan(0);
    const end = MAIN_SRC.indexOf('// v1.20.6：挂载 voice-engine:* IPC', start);
    const block = MAIN_SRC.slice(start, end);
    expect(block).toMatch(/skippedReasons/);
    expect(block).toMatch(/r\.skippedDetails/);
  });

  it('13. 闸门实现位于 video-temp-cleanup.js（不在 main.js 另建一套判定）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'video-temp-cleanup.js'), 'utf8').replace(/\r\n/g, '\n');
    expect(src).toMatch(/referenceSourcesComplete/);
    // 禁止用 references.length 推导完整性
    expect(src).not.toMatch(/referenceSourcesComplete\s*[:=][^\n]*references\.length/);
    // 单点开关存在
    expect(src).toMatch(/gateEnabled/);
  });

  it('14. store.js 的 assessFinalVideoCleanup 产出显式标志位（不靠长度推导）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8').replace(/\r\n/g, '\n');
    expect(src).toMatch(/referenceSourcesComplete/);
    expect(src).not.toMatch(/referenceSourcesComplete\s*[:=][^\n]*references\.length/);
    expect(src).not.toMatch(/referenceSourcesComplete\s*[:=][^\n]*unconfirmed\s*===\s*false/);
  });
});

/* ==================================================================
   缺口 A 修复专项 · P0-3 闸门侧新增独立测试 T9a、T9b（2 条）
   ------------------------------------------------------------------
   授权：ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-AUTH-001
   依据 REVISION-002 §5.2 / §5.3 / §5.5。

   ★ T9a 与 T9b 是两个**独立**测试，不得合并、不得互相替代：
     · T9a 第一阶段直接证明「引用被发现」；第二阶段证明「自动清理不删除」。
     · T9b 只验证「闸门机制本身」不变（库内**无任何引用**）。

   ★ 证据分层（REVISION-002 §6）：
     · skippedDetails  → 本文件**动态**验证（调用真实清理函数后取返回值）
     · skippedReasons  → **静态**核对 main.js:6352 + 既有 p03 用例 12；
       本文件**不**做 IPC 调用级动态验证，不得声称已动态验证 IPC 透传。
   ================================================================== */
describe('缺口 A 修复专项 · P0-3 闸门与引用识别', () => {

  // 确定性任务 ID：与生产 _planTaskId() 同口径
  function expectedTaskId(stageId, platformId) { return 'pt_' + stageId + '_' + platformId; }

  // —— T9a ——
  it('T9a. 修复后：真实 plan 引用被识别（第一阶段）且最终视频不被清理（第二阶段）', () => {
    const finalDir = makeFinalDir();
    const f = makeVideo(finalDir, 'final-t9a.mp4');
    const store = newStore();
    H.seedWork(store, 'w1', '作品一');
    // 存储侧写入**带首空格**的 plan 视频路径（入参侧查询时无空格）
    store.savePlanStages('w1', [{
      id: 'ps_a', title: '阶段', desc: '', scheduledAt: H.FUTURE,
      platforms: ['github'], copy: { github: { title: 't', body: 'b', videoPath: '  ' + f } }
    }]);

    // ===== 第一阶段：引用发现的直接证据 =====
    const res = store.collectAssetReferences(f);
    const planHit = res.references.filter(function (r) { return r.source === 'plan'; });
    // ★ 恰好 1 条：不多（重复）不少（漏检）
    expect(planHit).toHaveLength(1);
    // ★ 身份字段与测试数据中的预期**精确**比较（不用 not.toBe('') 之类的弱断言）
    expect(planHit[0].workId).toBe('w1');
    expect(planHit[0].stageId).toBe('ps_a');
    expect(planHit[0].platformId).toBe('github');
    expect(planHit[0].taskId).toBe(expectedTaskId('ps_a', 'github'));
    expect(planHit[0].status).toBe('pending');
    // 契约字段：「确实查到引用」≠「无法确认」；P1-1 阶段 sourcesComplete 恒 false
    expect(res.unconfirmed).toBe(false);
    expect(res.error).toBe('');
    expect(res.sourcesComplete).toBe(false);
    // 判定侧必须给出「仍被未完成计划引用」而不是修复前的错误零引用结论
    const verdict = store.assessFinalVideoCleanup(f, { managed: true });
    expect(verdict.eligible).toBe(false);
    expect(verdict.reason).toBe('仍被未完成计划引用');

    // ===== 第二阶段：自动清理保护（沿用同一 Store 实例与同一数据库）=====
    const r = cleanup.cleanupTempFinalVideos(store, { root: finalDir });
    expect(r.removedCount).toBe(0);
    expect(fs.existsSync(f)).toBe(true);
    // 动态证据（L1）：skippedDetails 有记录
    expect(r.skippedDetails.length).toBeGreaterThan(0);
    const mine = r.skippedDetails.filter(function (s) { return s.path === f; });
    expect(mine).toHaveLength(1);
    expect(mine[0].reason).toBeTruthy();
    // ★ 实测确认：本场景的跳过原因来自「引用被识别」（不是仅靠闸门兜底）
    expect(mine[0].reason).toBe('仍被未完成计划引用');
    // ★ 能力边界声明：P1-1 阶段 sourcesComplete 恒为 false，闸门会独立拦住；
    //   因此本用例的「文件保留」**不能单独**证明 plan 引用已被识别 ——
    //   该结论由**第一阶段**的引用断言直接给出。
  });

  // —— T9b ——
  it('T9b. 独立验证：默认闸门开启，referenceSourcesComplete !== true 时阻止清理', () => {
    const finalDir = makeFinalDir();
    const f = makeVideo(finalDir, 'final-t9b.mp4');
    const store = newStore();
    H.seedWork(store, 'w1', '作品一');
    // ★ 库内**无任何引用**（未创建任何计划阶段）⇒ 只验证闸门机制本身
    const verdict = store.assessFinalVideoCleanup(f, { managed: true });
    // 无引用 ⇒ 判定为「可删除」，但来源不完整 ⇒ 闸门必须拦住
    expect(verdict.eligible).toBe(true);
    expect(verdict.referenceSourcesComplete).toBe(false);

    // ★ 不传 gateEnabled ⇒ 默认开启（video-temp-cleanup.js:142 `opts.gateEnabled !== false`）
    const r = cleanup.cleanupTempFinalVideos(store, { root: finalDir });
    expect(r.removedCount).toBe(0);
    expect(fs.existsSync(f)).toBe(true);
    // ★ 实测确认：本场景的跳过原因来自**闸门拦截**（含「引用来源不完整」片段）
    const mine = r.skippedDetails.filter(function (s) { return s.path === f; });
    expect(mine).toHaveLength(1);
    expect(mine[0].reason).toContain('引用来源不完整');
  });
});
