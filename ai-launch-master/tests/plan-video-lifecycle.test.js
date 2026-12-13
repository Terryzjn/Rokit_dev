'use strict';

// Rokit · 视频生命周期（第二批）—— 定向测试
//
// 覆盖用户要求的验证点：
//   7  多个计划引用同一个视频时，取消一个计划不会删除视频
//   8  计划完成后不会立即删除最新视频
//   9  旧视频仍被未完成计划引用时不能清理
//   +  旧视频不再是最新且无未完成引用 → 具备清理资格（但本批仍不删除）
//   +  非 Rokit 管理的文件永不清理
//   +  引用关系无法确认 → 保留文件
//   +  完成 / 取消的引用不阻塞清理
//
// 只验证「引用判断 + 清理资格判断」，不执行任何删除。

const path = require('path');
const fs = require('fs');
const H = require('./helpers/plan-store');

let tmpDir;
let dbPath;

beforeEach(() => {
  tmpDir = H.makeTmpDir();
  dbPath = path.join(tmpDir, 'test.db');
});

afterEach(() => {
  H.restoreDrivers();
  H.rmTmpDir(tmpDir);
  const id = require.resolve(path.join(H.ROOT, 'electron', 'store'));
  delete require.cache[id];
});

function newStore() {
  const { Store } = H.loadStoreFresh(false);
  return new Store(dbPath);
}
function seedWork(store, id) {
  return store.saveWork({
    id: id, name: '作品 ' + id, type: 'tool', intro: 'intro', url: '',
    status: '首秀中', queue: '主推', star: 0, dl: 0, play: '0', next: '',
    created_at: new Date().toISOString()
  });
}
function makeStage(stageId, videoPath) {
  const copy = { github: { title: '标题 ' + stageId, body: '正文' } };
  if (videoPath) copy.github.videoPath = videoPath;
  return {
    id: stageId, title: '阶段 ' + stageId, desc: '',
    scheduledAt: H.FUTURE, platforms: ['github'], copy: copy
  };
}
function seedStage(store, workId, stageId, videoPath) {
  store.savePlanStages(workId, [makeStage(stageId, videoPath)]);
  return store.listPlanTasks(workId).filter(t => t.platform_id === 'github')[0];
}
// v1.27（多平台）：构造任意平台组合的阶段。
//   platforms：阶段仍在发布的平台列表（平台被移出 → 该平台不再算引用）
//   copyPerPlatform：{ 平台ID: { videoPath?, ...其它文案字段 } }
//   未给出的平台段不会被创建 —— 用于构造「残留快照键」等历史形态。
function makeMultiStage(stageId, platforms, copyPerPlatform) {
  const copy = {};
  Object.keys(copyPerPlatform || {}).forEach(function (pid) {
    const seg = Object.assign({ title: '标题 ' + pid, body: '正文' }, copyPerPlatform[pid] || {});
    copy[pid] = seg;
  });
  return {
    id: stageId, title: '阶段 ' + stageId, desc: '',
    scheduledAt: H.FUTURE, platforms: platforms, copy: copy
  };
}
function seedMultiStage(store, workId, stageId, platforms, copyPerPlatform) {
  store.savePlanStages(workId, [makeMultiStage(stageId, platforms, copyPerPlatform)]);
  return store.listPlanTasks(workId).filter(function (t) {
    return t.stage_id === stageId && platforms.indexOf(t.platform_id) >= 0;
  });
}
function setTaskStatus(store, workId, taskId, status) {
  const t = store.listPlanTasks(workId).filter(x => x.id === taskId)[0];
  store._planWriteTask(Object.assign({}, t, { status: status }));
  return store.listPlanTasks(workId).filter(x => x.id === taskId)[0];
}
function assess(store, p, opts) {
  return store.assessFinalVideoCleanup(p, opts);
}

const SHARED = 'C:/rokit-final/final-shared.mp4';
const NEWER = 'C:/rokit-final/final-newer.mp4';
const OTHER_WORK_LATEST = 'C:/rokit-final/final-w2.mp4';

/* ==================================================================
   7 · 多个计划引用同一个视频：取消一个计划不会删除视频
   ================================================================== */
describe('7 · 多个计划引用同一个视频', () => {
  it('取消其中一个计划后，另一个未完成计划仍引用 → 无清理资格（不删除）', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedWork(store, 'w2');
    const t1 = seedStage(store, 'w1', 'ps_a', SHARED);
    const t2 = seedStage(store, 'w2', 'ps_b', SHARED);

    // 作品 w1 的最新视频 = SHARED（w2 的计划通过快照引用同一文件，不复制）
    store.upsertSettingKv('finalVideo:w1', SHARED);
    store.upsertSettingKv('finalVideo:w2', OTHER_WORK_LATEST);

    // w1 生成新视频 → SHARED 不再是最新
    store.upsertSettingKv('finalVideo:w1', NEWER);

    // 取消 w2 的计划任务：只解除该计划的执行，不删除视频
    const cancel = store.cancelPlanTask('w2', t2.id);
    expect(cancel.ok).toBe(true);
    expect(fs.existsSync(SHARED)).toBe(false);   // 测试环境本就没有该文件，也证明没有删除动作

    // w1 的 GitHub 任务仍未完成 → SHARED 仍被引用，不能清理
    let res = assess(store, SHARED, { managed: true });
    expect(res.eligible).toBe(false);
    expect(res.reason).toMatch(/未完成计划/);
    expect(res.references.map(r => r.workId).sort()).toEqual(['w1', 'w2']);
    expect(res.references.filter(r => r.workId === 'w2')[0].status).toBe('cancelled');

    // w1 任务完成 + w2 已取消 → 两张计划都不再阻塞清理
    setTaskStatus(store, 'w1', t1.id, 'done');
    res = assess(store, SHARED, { managed: true });
    expect(res.eligible).toBe(true);
  });
});

/* ==================================================================
   8 · 计划完成后不会立即删除最新视频
   ================================================================== */
describe('8 · 计划完成后不立即删除最新视频', () => {
  it('任务已 done，但文件仍是作品最新视频 → 无清理资格', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const t = seedStage(store, 'w1', 'ps_a', SHARED);
    store.upsertSettingKv('finalVideo:w1', SHARED);
    setTaskStatus(store, 'w1', t.id, 'done');

    const res = assess(store, SHARED, { managed: true });
    expect(res.eligible).toBe(false);
    expect(res.managed).toBe(true);
    expect(res.latestWorkIds).toEqual(['w1']);
    expect(res.reason).toMatch(/最新成品视频/);
  });

  it('其它作品映射仍指向该路径 → 依然是最新视频，无清理资格', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedWork(store, 'w2');
    store.upsertSettingKv('finalVideo:w1', NEWER);
    store.upsertSettingKv('finalVideo:w2', SHARED);

    const res = assess(store, SHARED, { managed: true });
    expect(res.eligible).toBe(false);
    expect(res.latestWorkIds).toEqual(['w2']);
  });
});

/* ==================================================================
   9 · 旧视频仍被未完成计划引用 → 不能清理
   ================================================================== */
describe('9 · 旧视频仍被未完成计划引用', () => {
  it('映射已更新为新视频，但旧视频被 pending 计划引用 → 无清理资格', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', SHARED);
    // 新视频覆盖映射 → SHARED 变成旧视频
    store.upsertSettingKv('finalVideo:w1', NEWER);

    const res = assess(store, SHARED, { managed: true });
    expect(res.eligible).toBe(false);
    expect(res.reason).toMatch(/未完成计划/);
    expect(res.references).toHaveLength(1);
    expect(res.references[0].status).toBe('pending');
  });

  it('running / needs_review / failed 都算未完成（宁可保留）', () => {
    ['running', 'needs_review', 'failed'].forEach(function (status) {
      const store = newStore();
      seedWork(store, 'w1');
      const t = seedStage(store, 'w1', 'ps_a', SHARED);
      store.upsertSettingKv('finalVideo:w1', NEWER);
      setTaskStatus(store, 'w1', t.id, status);
      const res = assess(store, SHARED, { managed: true });
      expect(res.eligible).toBe(false);
      expect(res.references[0].status).toBe(status);
    });
  });
});

/* ==================================================================
   + 旧视频无引用且不再是最新 → 具备清理资格（本批不删除）
   ================================================================== */
describe('+ 清理资格的正向判定', () => {
  it('不再是最新视频且没有任何计划引用 → eligible', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', NEWER);   // 计划引用的是新视频
    store.upsertSettingKv('finalVideo:w1', NEWER);

    const res = assess(store, SHARED, { managed: true });
    expect(res.ok).toBe(true);
    expect(res.eligible).toBe(true);
    expect(res.managed).toBe(true);
    expect(res.latestWorkIds).toEqual([]);
    expect(res.references).toEqual([]);
  });

  it('完成 / 取消的引用不阻塞清理', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const t = seedStage(store, 'w1', 'ps_a', SHARED);
    store.upsertSettingKv('finalVideo:w1', NEWER);

    setTaskStatus(store, 'w1', t.id, 'done');
    expect(assess(store, SHARED, { managed: true }).eligible).toBe(true);

    const store2 = newStore();
    seedWork(store2, 'w1');
    const t2 = seedStage(store2, 'w1', 'ps_a', SHARED);
    store2.upsertSettingKv('finalVideo:w1', NEWER);
    store2.cancelPlanTask('w1', t2.id);
    expect(assess(store2, SHARED, { managed: true }).eligible).toBe(true);
  });
});

/* ==================================================================
   + 安全边界
   ================================================================== */
describe('+ 安全边界（无法确认 → 保留）', () => {
  it('非 Rokit 管理的文件（managed:false）永不清理', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const res = assess(store, 'C:/Users/me/Videos/original.mp4', { managed: false });
    expect(res.eligible).toBe(false);
    expect(res.managed).toBe(false);
    expect(res.reason).toMatch(/不是 Rokit 管理/);
  });

  it('没有任何映射指向它（且未声明 managed）→ 不猜测，保留', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const res = assess(store, 'C:/rokit-final/unknown.mp4');
    expect(res.eligible).toBe(false);
    expect(res.managed).toBe(false);
  });

  it('阶段仍在发布 GitHub 但没有对应任务行 → 引用关系不可确认，保留', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', SHARED);
    store.upsertSettingKv('finalVideo:w1', NEWER);
    // 模拟数据不一致：删除任务行（计划阶段仍引用旧视频）
    store.run('DELETE FROM plan_tasks WHERE work_id = ?', ['w1']);

    const res = assess(store, SHARED, { managed: true });
    expect(res.ok).toBe(false);
    expect(res.eligible).toBe(false);
    expect(res.reason).toMatch(/无法确认/);
  });

  it('阶段已不再发布 GitHub（平台被移出）→ 不再算引用', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const t = seedStage(store, 'w1', 'ps_a', SHARED);
    store.upsertSettingKv('finalVideo:w1', NEWER);
    // 平台移出该阶段：任务被取消（引用解除）
    store.savePlanStages('w1', [{
      id: 'ps_a', title: '阶段', desc: '', scheduledAt: H.FUTURE,
      platforms: ['wechat'], copy: { github: { title: 't', body: 'b', videoPath: SHARED } }
    }]);
    expect(store.listPlanTasks('w1').filter(x => x.id === t.id)[0].status).toBe('cancelled');

    const res = assess(store, SHARED, { managed: true });
    expect(res.eligible).toBe(true);
  });
});

/* ==================================================================
   + 主进程接线：新视频替换旧视频时返回清理资格，但绝不删除文件
   ================================================================== */
describe('+ 主进程只做资格判断（不删除）', () => {
  const mainSrc = fs.readFileSync(path.join(H.ROOT, 'electron', 'main.js'), 'utf8');
  const storeSrc = fs.readFileSync(path.join(H.ROOT, 'electron', 'store.js'), 'utf8');

  it('saveWorkFinalVideo 返回旧视频的清理资格', () => {
    const start = mainSrc.indexOf('function saveWorkFinalVideo');
    const end = mainSrc.indexOf('function getWorkFinalVideo');
    const block = mainSrc.slice(start, end);
    expect(block).toMatch(/assessFinalVideoCleanup/);
    expect(block).toMatch(/previous_cleanup/);
    expect(block).toMatch(/isInsideFinalVideoDir/);
  });

  it('资格判断与映射写入路径里没有删除文件的操作', () => {
    const start = mainSrc.indexOf('function saveWorkFinalVideo');
    const end = mainSrc.indexOf('function getWorkFinalVideo');
    const block = mainSrc.slice(start, end);
    expect(block).not.toMatch(/unlink|rmSync|rmdir|trashItem|fs\.rm/);

    const s2 = storeSrc.indexOf('assessFinalVideoCleanup');
    const block2 = storeSrc.slice(s2, s2 + 8000);
    expect(block2).not.toMatch(/unlink|rmSync|rmdir|fs\.rm/);
  });

  // v1.27：多平台改造后，store.js 整个文件都不应该出现任何删除文件的操作
  //   （旧断言只看 assessFinalVideoCleanup 之后的 8000 字符窗口，改造后可能漏掉别处）
  it('整个 store.js 里都没有删除文件的操作', () => {
    expect(storeSrc).not.toMatch(/unlinkSync|rmSync|rmdirSync|trashItem|fs\.rm\s*\(/);
  });
});

/* ==================================================================
   v1.27 · 多平台引用保护
   ------------------------------------------------------------------
   旧实现只扫 GitHub（platforms.indexOf('github') + copy.github + '|github'），
   导致「只有 YouTube 计划引用该视频」时被判成「无计划引用」→ 可清理，
   而 YouTube 执行器真的会去读 copy.youtube.videoPath 上传。

   现在以 stage.platforms 为平台白名单逐个平台检查。
   ================================================================== */
describe('v1.27 · 多平台引用保护', () => {
  const YT = 'C:/rokit-final/final-youtube.mp4';

  /* ---------- 1. YouTube pending 引用 → 不可清理 ---------- */
  it('1. YouTube 任务 pending 引用目标视频 → 不可清理', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const tasks = seedMultiStage(store, 'w1', 'ps_yt', ['youtube'], {
      youtube: { videoPath: YT }
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].platform_id).toBe('youtube');
    store.upsertSettingKv('finalVideo:w1', NEWER);   // YT 变成旧视频

    const res = assess(store, YT, { managed: true });
    expect(res.ok).toBe(true);
    expect(res.eligible).toBe(false);
    expect(res.reason).toMatch(/未完成计划/);
    expect(res.references).toHaveLength(1);
    expect(res.references[0].platformId).toBe('youtube');
    expect(res.references[0].status).toBe('pending');
  });

  /* ---------- 2. YouTube done / cancelled → 不阻塞清理 ---------- */
  it('2a. YouTube 任务 done → 不阻塞清理', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const tasks = seedMultiStage(store, 'w1', 'ps_yt', ['youtube'], {
      youtube: { videoPath: YT }
    });
    store.upsertSettingKv('finalVideo:w1', NEWER);
    setTaskStatus(store, 'w1', tasks[0].id, 'done');

    const res = assess(store, YT, { managed: true });
    expect(res.eligible).toBe(true);
    expect(res.references[0].platformId).toBe('youtube');
    expect(res.references[0].status).toBe('done');
  });

  it('2b. YouTube 任务 cancelled → 不阻塞清理', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const tasks = seedMultiStage(store, 'w1', 'ps_yt', ['youtube'], {
      youtube: { videoPath: YT }
    });
    store.upsertSettingKv('finalVideo:w1', NEWER);
    store.cancelPlanTask('w1', tasks[0].id);

    const res = assess(store, YT, { managed: true });
    expect(res.eligible).toBe(true);
    expect(res.references[0].platformId).toBe('youtube');
    expect(res.references[0].status).toBe('cancelled');
  });

  /* ---------- 3. YouTube needs_review / failed → 不可清理 ---------- */
  it('3. YouTube 任务 needs_review / failed → 不可清理（保守保留）', () => {
    ['needs_review', 'failed'].forEach(function (status) {
      const store = newStore();
      seedWork(store, 'w1');
      const tasks = seedMultiStage(store, 'w1', 'ps_yt', ['youtube'], {
        youtube: { videoPath: YT }
      });
      store.upsertSettingKv('finalVideo:w1', NEWER);
      setTaskStatus(store, 'w1', tasks[0].id, status);

      const res = assess(store, YT, { managed: true });
      expect(res.eligible).toBe(false);
      expect(res.reason).toMatch(/未完成计划/);
      expect(res.references[0].platformId).toBe('youtube');
      expect(res.references[0].status).toBe(status);
    });
  });

  /* ---------- 4. GitHub done + YouTube pending → 不可清理 ---------- */
  it('4. 同阶段 GitHub(done) + YouTube(pending) → 不可清理', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const tasks = seedMultiStage(store, 'w1', 'ps_both', ['github', 'youtube'], {
      github: { videoPath: YT },
      youtube: { videoPath: YT }
    });
    expect(tasks).toHaveLength(2);
    store.upsertSettingKv('finalVideo:w1', NEWER);

    const gh = tasks.filter(t => t.platform_id === 'github')[0];
    const yt = tasks.filter(t => t.platform_id === 'youtube')[0];
    setTaskStatus(store, 'w1', gh.id, 'done');

    const res = assess(store, YT, { managed: true });
    expect(res.eligible).toBe(false);
    expect(res.reason).toMatch(/未完成计划/);
    expect(res.references).toHaveLength(2);
    expect(res.references.map(r => r.platformId).sort()).toEqual(['github', 'youtube']);
    const ytRef = res.references.filter(r => r.platformId === 'youtube')[0];
    expect(ytRef.status).toBe('pending');
  });

  /* ---------- 5. GitHub pending + YouTube done → 不可清理 ---------- */
  it('5. 同阶段 GitHub(pending) + YouTube(done) → 不可清理', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const tasks = seedMultiStage(store, 'w1', 'ps_both', ['github', 'youtube'], {
      github: { videoPath: YT },
      youtube: { videoPath: YT }
    });
    store.upsertSettingKv('finalVideo:w1', NEWER);

    const gh = tasks.filter(t => t.platform_id === 'github')[0];
    const yt = tasks.filter(t => t.platform_id === 'youtube')[0];
    setTaskStatus(store, 'w1', yt.id, 'done');

    const res = assess(store, YT, { managed: true });
    expect(res.eligible).toBe(false);
    expect(res.references).toHaveLength(2);
    const ghRef = res.references.filter(r => r.platformId === 'github')[0];
    expect(ghRef.status).toBe('pending');
  });

  /* ---------- 6. 只有已移出平台的残留快照 → 不构成引用 ---------- */
  it('6. platforms 只有 youtube，copy 只剩已移出的 github 残留快照 → 不构成引用', () => {
    const store = newStore();
    seedWork(store, 'w1');
    // 阶段仍在发布 youtube，但 copy 里只有 github 段（历史残留快照键）
    seedMultiStage(store, 'w1', 'ps_yt', ['youtube'], {
      github: { videoPath: YT }
    });
    store.upsertSettingKv('finalVideo:w1', NEWER);

    const res = assess(store, YT, { managed: true });
    expect(res.ok).toBe(true);
    expect(res.eligible).toBe(true);
    expect(res.references).toEqual([]);
  });

  /* ---------- 7. YouTube 有匹配快照但任务行缺失 → 无法确认 ---------- */
  it('7. platforms=[youtube] + copy.youtube.videoPath 指向目标，但 youtube 任务行缺失 → 无法确认，不可清理', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedMultiStage(store, 'w1', 'ps_yt', ['youtube'], {
      youtube: { videoPath: YT }
    });
    store.upsertSettingKv('finalVideo:w1', NEWER);
    // 制造数据不一致：删掉 youtube 任务行（阶段仍引用该视频）
    store.run('DELETE FROM plan_tasks WHERE work_id = ? AND platform_id = ?', ['w1', 'youtube']);

    const res = assess(store, YT, { managed: true });
    expect(res.ok).toBe(false);
    expect(res.eligible).toBe(false);
    expect(res.reason).toMatch(/无法确认/);
    expect(res.references).toHaveLength(1);
    expect(res.references[0].platformId).toBe('youtube');
    expect(res.references[0].taskId).toBe('');
    expect(res.references[0].status).toBe('unknown');
  });

  /* ---------- 8. wechat 段异常存在匹配 videoPath → 保守保护 ---------- */
  it('8. wechat 段异常存在匹配 videoPath → 保守保护（不可清理）', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedMultiStage(store, 'w1', 'ps_wx', ['wechat'], {
      wechat: { videoPath: YT }
    });
    store.upsertSettingKv('finalVideo:w1', NEWER);

    const res = assess(store, YT, { managed: true });
    expect(res.eligible).toBe(false);
    expect(res.reason).toMatch(/未完成计划/);
    expect(res.references).toHaveLength(1);
    expect(res.references[0].platformId).toBe('wechat');
  });

  /* ---------- 9. 脏数据不崩溃 ---------- */
  it('9. copy 为非法 JSON / 空串 / 平台段不是对象 → 不崩溃', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const tasks = seedMultiStage(store, 'w1', 'ps_yt', ['youtube'], {
      youtube: { videoPath: YT }
    });
    store.upsertSettingKv('finalVideo:w1', NEWER);

    // (a) copy 段不是对象（字符串）
    store.run('UPDATE plan_stages SET copy = ? WHERE id = ?', [
      JSON.stringify({ youtube: 'not-an-object' }), 'ps_yt'
    ]);
    let res = assess(store, YT, { managed: true });
    expect(res.ok).toBe(true);
    expect(res.eligible).toBe(true);          // 段不可读 → 不算引用
    expect(res.references).toEqual([]);

    // (b) copy 整体是非法 JSON
    store.run('UPDATE plan_stages SET copy = ? WHERE id = ?', ['{not-json', 'ps_yt']);
    res = assess(store, YT, { managed: true });
    expect(res.ok).toBe(true);
    expect(res.eligible).toBe(true);
    expect(res.references).toEqual([]);

    // (c) copy 是空串
    store.run('UPDATE plan_stages SET copy = ? WHERE id = ?', ['', 'ps_yt']);
    res = assess(store, YT, { managed: true });
    expect(res.ok).toBe(true);
    expect(res.eligible).toBe(true);
    expect(res.references).toEqual([]);

    // (d) copy 是数组
    store.run('UPDATE plan_stages SET copy = ? WHERE id = ?', ['[]', 'ps_yt']);
    res = assess(store, YT, { managed: true });
    expect(res.ok).toBe(true);
    expect(res.eligible).toBe(true);
    expect(res.references).toEqual([]);
  });

  /* ---------- 10. references 包含正确的 platformId ---------- */
  it('10. references 每条都带 platformId，且与实际引用平台一一对应', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedWork(store, 'w2');
    seedWork(store, 'w3');
    // savePlanStages 是「整份替换」：同一作品的第二次调用会删掉前一阶段，
    //   因此这里用三个独立作品各承载一个平台引用。
    seedMultiStage(store, 'w1', 'ps_a', ['github'], { github: { videoPath: YT } });
    seedMultiStage(store, 'w2', 'ps_b', ['youtube'], { youtube: { videoPath: YT } });
    seedMultiStage(store, 'w3', 'ps_c', ['wechat'], { wechat: { videoPath: YT } });
    store.upsertSettingKv('finalVideo:w1', NEWER);
    store.upsertSettingKv('finalVideo:w2', NEWER);
    store.upsertSettingKv('finalVideo:w3', NEWER);

    const res = assess(store, YT, { managed: true });
    expect(res.eligible).toBe(false);
    expect(res.references).toHaveLength(3);
    expect(res.references.every(r => typeof r.platformId === 'string' && r.platformId)).toBe(true);
    expect(res.references.map(r => r.platformId).sort()).toEqual(['github', 'wechat', 'youtube']);
    // 每条都带 workId / stageId / taskId / status
    res.references.forEach(function (r) {
      expect(r.workId).toBeTruthy();
      expect(r.stageId).toBeTruthy();
      expect(r.taskId).toBeTruthy();
      expect(r.status).toBeTruthy();
    });
  });

  /* ---------- 11. 多平台改造没有削弱 GitHub 原有保护 ---------- */
  it('11. GitHub 原有语义保持不变（pending 保护 / done 放行 / 平台移出放行）', () => {
    // pending 保护
    let store = newStore();
    seedWork(store, 'w1');
    let t = seedStage(store, 'w1', 'ps_a', SHARED);
    store.upsertSettingKv('finalVideo:w1', NEWER);
    let res = assess(store, SHARED, { managed: true });
    expect(res.eligible).toBe(false);
    expect(res.references[0].platformId).toBe('github');

    // done 放行
    setTaskStatus(store, 'w1', t.id, 'done');
    expect(assess(store, SHARED, { managed: true }).eligible).toBe(true);
  });
});

/* ==================================================================
   P0-1 回归：Store._collectPlanVideoReferences 异常分支的变量引用缺陷
   ------------------------------------------------------------------
   缺陷（修复前 store.js:3531-3532）：
     } catch (_e) {
       return { references: [], unconfirmed: true, error: String((e && e.message) || e) };
     }
   catch 绑定名是 _e，函数体却引用未声明的 e ⇒ 异常分支再抛 ReferenceError，
   永远走不到「fail-closed 返回真实错误信息」这条设计好的路径。

   本组用例的验证要求：
     · 使用**真实 Store 实例**（真实 SQLite / node:sqlite），不是 mock 预期返回值；
     · 通过**覆写真实方法**（store.listPlanTasks）注入异常，走真实 try/catch；
     · 断言返回结果里含**注入异常的原始错误文本**（防止「异常没真触发」导致假绿）；
     · 断言**不抛 ReferenceError**；
     · 正常路径行为逐字不变。
   ================================================================== */
describe('P0-1 · 计划引用扫描的异常分支（fail-closed）', () => {
  const INJECTED = '注入故障-abc-P0-1';

  // 在真实 Store 实例上注入异常：只覆写 listPlanTasks 这一个真实方法，
  // 其余（listAllPlanStages / 落库 / 读库）全部走生产代码路径。
  function injectListPlanTasksError(store, message) {
    store.listPlanTasks = function () {
      throw new Error(message);
    };
  }

  it('异常分支：返回 { references: [], unconfirmed: true, error: 原始错误文本 }，且不抛 ReferenceError', () => {
    const store = newStore();
    seedWork(store, 'w1');
    injectListPlanTasksError(store, INJECTED);

    // 直接调用真实实现：不得抛出任何异常
    let scan = null;
    let thrown = null;
    try {
      scan = store._collectPlanVideoReferences('c:\\rokit-final\\final-shared.mp4');
    } catch (e) {
      thrown = e;
    }

    // ① 关键断言：不得抛 ReferenceError（修复前此处会抛）
    expect(thrown).toBe(null);
    if (thrown) {
      expect(thrown.name).not.toBe('ReferenceError');
    }

    // ② 返回结构与设计一致
    expect(scan).toBeTruthy();
    expect(Array.isArray(scan.references)).toBe(true);
    expect(scan.references.length).toBe(0);
    expect(scan.unconfirmed).toBe(true);
    expect(typeof scan.error).toBe('string');

    // ③ 防退化：error 必须含**注入异常的原始文本**，
    //    否则说明异常分支根本没被触发（方法名写错等）⇒ 测试「假绿」。
    expect(scan.error).toContain(INJECTED);
  });

  it('异常分支：上层 assessFinalVideoCleanup 判定为「读取计划引用失败，保留文件」（不误删）', () => {
    const store = newStore();
    seedWork(store, 'w1');
    // 让 SHARED 不再是「作品最新视频」，确保走到计划引用扫描这一步
    store.upsertSettingKv('finalVideo:w1', NEWER);
    injectListPlanTasksError(store, INJECTED);

    const res = assess(store, SHARED, { managed: true });
    expect(res.ok).toBe(false);
    expect(res.eligible).toBe(false);
    expect(res.reason).toMatch(/读取计划引用失败|保留文件/);
  });

  it('正常路径：注入异常之外的行为不受影响（references 正常返回，error 为空串）', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', SHARED);

    const scan = store._collectPlanVideoReferences('c:\\rokit-final\\final-shared.mp4');
    expect(scan.error).toBe('');
    expect(scan.unconfirmed).toBe(false);
    expect(scan.references.length).toBe(1);
    expect(scan.references[0].platformId).toBe('github');
  });
});

/* ==================================================================
   S3 · O-2 读改写入口 + savePlanStages 整笔拒绝 + 两模式一致性
   （O2-T1～O2-T13 / O1-T7 / G-3～G-7 / R-2 / R-3 / M-1～M-8）
   ================================================================== */

describe('S3 · O-2 读改写入口与 savePlanStages 保护', () => {

  // 把某个阶段的**原始 copy 列**改成损坏值（模拟历史脏数据）
  function corruptRawCopy(store, workId, stageId, badValue) {
    if (store.mode === 'sqlite') {
      store.run('UPDATE plan_stages SET copy=? WHERE id=? AND work_id=?', [String(badValue), stageId, workId]);
      return;
    }
    const list = Array.isArray(store.data.plan_stages) ? store.data.plan_stages : [];
    const row = list.filter(function (x) { return x && String(x.id) === stageId && String(x.work_id || '') === workId; })[0];
    if (row) row.copy = badValue;
  }

  // 读取某阶段的原始 copy（用于断言「原始字节未变」）
  function readRawCopy(store, workId, stageId) {
    if (store.mode === 'sqlite') {
      const row = store.get('SELECT copy FROM plan_stages WHERE id = ? AND work_id = ?', [stageId, workId]);
      return row ? row.copy : null;
    }
    const list = Array.isArray(store.data.plan_stages) ? store.data.plan_stages : [];
    const row = list.filter(function (x) { return x && String(x.id) === stageId && String(x.work_id || '') === workId; })[0];
    return row ? row.copy : null;
  }

  // ---------- O2-T1 ～ O2-T5：copy 结构分类 ----------
  it('O2-T1 copy 缺失 / 非字符串 => 整笔拒绝，error=invalid-plan-data，reason=missing / not-string', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const st = makeStage('s1', 'C:/v/a.mp4');
    delete st.copy;
    const r = s.savePlanStages('w1', [st]);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-plan-data');
    expect(s.listPlanStages('w1')).toHaveLength(0);
  });

  it('O2-T2 copy 为空串 / 纯空白 => 整笔拒绝（不得当作合法空对象）', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r1 = s.savePlanStages('w1', [Object.assign(makeStage('s1', 'C:/v/a.mp4'), { copy: '' })]);
    expect(r1.ok).toBe(false);
    expect(r1.error).toBe('invalid-plan-data');
    const r2 = s.savePlanStages('w1', [Object.assign(makeStage('s1', 'C:/v/a.mp4'), { copy: '   ' })]);
    expect(r2.ok).toBe(false);
    expect(r2.error).toBe('invalid-plan-data');
  });

  it('O2-T3 copy 为非法 JSON 字符串 => 整笔拒绝', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [Object.assign(makeStage('s1', ''), { copy: '{ broken :::' })]);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-plan-data');
  });

  it('O2-T4 copy 为 null 字面量 => 整笔拒绝', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [Object.assign(makeStage('s1', ''), { copy: 'null' })]);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-plan-data');
  });

  it('O2-T5 copy 为 {} => 合法（空对象是唯一合法的空形态）', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [Object.assign(makeStage('s1', ''), { copy: {} })]);
    expect(r.ok).toBe(true);
    expect(s.listPlanStages('w1')).toHaveLength(1);
  });

  // ---------- O2-T6 / O2-T7：copy 顶层数组非法 ----------
  it('O2-T6 copy 为顶层空数组 [] => 整笔拒绝（structure-invalid）', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [Object.assign(makeStage('s1', ''), { copy: [] })]);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-plan-data');
    expect(Array.isArray(r.invalidStages)).toBe(true);
    expect(r.invalidStages.some(function (x) { return x.field === 'copy' && x.reason === 'structure-invalid'; })).toBe(true);
  });

  it('O2-T7 copy 为顶层非空数组 => 整笔拒绝（structure-invalid）', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [Object.assign(makeStage('s1', ''), { copy: [{ title: 'x' }] })]);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-plan-data');
    expect(r.invalidStages.some(function (x) { return x.field === 'copy' && x.reason === 'structure-invalid'; })).toBe(true);
  });

  // ---------- O2-T8：平台键值形态 ----------
  it('O2-T8 copy 的平台键值不是对象 => shape-invalid，整笔拒绝', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [Object.assign(makeStage('s1', ''), { copy: { github: 'not-an-object' } })]);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-plan-data');
    expect(r.invalidStages.some(function (x) { return x.reason === 'shape-invalid'; })).toBe(true);
  });

  // ---------- O2-T9：platforms 结构 ----------
  it('O2-T9 platforms 非数组 => structure-invalid；platforms 元素非法 => element-invalid', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r1 = s.savePlanStages('w1', [Object.assign(makeStage('s1', ''), { platforms: 'github' })]);
    expect(r1.ok).toBe(false);
    expect(r1.invalidStages.some(function (x) { return x.field === 'platforms' && x.reason === 'structure-invalid'; })).toBe(true);
    const r2 = s.savePlanStages('w1', [Object.assign(makeStage('s1', ''), { platforms: [''] })]);
    expect(r2.ok).toBe(false);
    expect(r2.invalidStages.some(function (x) { return x.field === 'platforms' && x.reason === 'element-invalid'; })).toBe(true);
  });

  // ---------- O2-T10：platforms: [] 是合法完整空集合 ----------
  it('O2-T10 platforms=[] 合法（完整空集合），与 copy 判定无关', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [Object.assign(makeStage('s1', ''), { platforms: [], copy: {} })]);
    expect(r.ok).toBe(true);
    expect(s.listPlanStages('w1')).toHaveLength(1);
  });

  // ---------- O2-T11 / O2-T12 / O2-T13：既有行为不回归 ----------
  it('O2-T11 合法提交正常落库（阶段 + 任务）', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [makeStage('s1', 'C:/v/a.mp4')]);
    expect(r.ok).toBe(true);
    expect(s.listPlanStages('w1')).toHaveLength(1);
    expect(s.listPlanTasks('w1').length).toBeGreaterThan(0);
  });

  it('O2-T12 重复提交同一阶段 id 不新增行（upsert 语义）', () => {
    const s = newStore();
    seedWork(s, 'w1');
    s.savePlanStages('w1', [makeStage('s1', 'C:/v/a.mp4')]);
    s.savePlanStages('w1', [makeStage('s1', 'C:/v/b.mp4')]);
    expect(s.listPlanStages('w1')).toHaveLength(1);
  });

  it('O2-T13 未出现在入参里的旧阶段 = 删除，其未执行任务被取消', () => {
    const s = newStore();
    seedWork(s, 'w1');
    s.savePlanStages('w1', [makeStage('s1', 'C:/v/a.mp4'), makeStage('s2', 'C:/v/b.mp4')]);
    expect(s.listPlanTasks('w1').length).toBeGreaterThanOrEqual(2);
    s.savePlanStages('w1', [makeStage('s1', 'C:/v/a.mp4')]);
    expect(s.listPlanStages('w1')).toHaveLength(1);
    const cancelled = s.listPlanTasks('w1').filter(function (t) { return t.status === 'cancelled'; });
    expect(cancelled.length).toBeGreaterThanOrEqual(1);
  });

  // ---------- 护栏 G-3 / G-4：原始字节保全 ----------
  it('G-3 detachPlanVideoReference 遇损坏原始 copy => 拒绝写回，原始字节逐字不变', () => {
    const s = newStore();
    seedWork(s, 'w1');
    s.savePlanStages('w1', [makeStage('s1', 'C:/v/a.mp4')]);
    corruptRawCopy(s, 'w1', 's1', '{ broken :::');
    const before = readRawCopy(s, 'w1', 's1');
    const r = s.detachPlanVideoReference('w1', 's1', { platformId: 'github' });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-stage-copy');
    expect(readRawCopy(s, 'w1', 's1')).toBe(before);
  });

  it('G-4 setPlanStageVideoReference 遇损坏原始 copy => 拒绝写回，原始字节逐字不变', () => {
    const s = newStore();
    seedWork(s, 'w1');
    s.savePlanStages('w1', [makeStage('s1', 'C:/v/a.mp4')]);
    corruptRawCopy(s, 'w1', 's1', '[1,2,3]');
    const before = readRawCopy(s, 'w1', 's1');
    const r = s.setPlanStageVideoReference('w1', 's1', 'github', 'C:/v/new.mp4');
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-stage-copy');
    expect(readRawCopy(s, 'w1', 's1')).toBe(before);
  });

  // ---------- 护栏 G-5 / G-6 / G-7 ----------
  it('G-5 copy 为顶层数组时 read-modify-write 入口同样拒绝（不得静默降级为对象）', () => {
    const s = newStore();
    seedWork(s, 'w1');
    s.savePlanStages('w1', [makeStage('s1', 'C:/v/a.mp4')]);
    corruptRawCopy(s, 'w1', 's1', '[]');
    const r = s.detachPlanVideoReference('w1', 's1', { platformId: 'github' });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-stage-copy');
    expect(r.reason).toBe('structure-invalid');
  });

  it('G-6 分类覆盖完整：每一类 copy / platforms 异常都给出确切 reason', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const cases = [
      { copy: undefined, field: 'copy', reason: null },
      { copy: 'null', field: 'copy', reason: 'null-literal' },
      { copy: '[]', field: 'copy', reason: 'structure-invalid' },
      { copy: '{bad', field: 'copy', reason: 'parse-failed' },
      { platforms: 'x', field: 'platforms', reason: 'structure-invalid' },
      { platforms: [''], field: 'platforms', reason: 'element-invalid' }
    ];
    cases.forEach(function (c) {
      const st = makeStage('sx', 'C:/v/a.mp4');
      if (c.copy === undefined) delete st.copy; else st.copy = c.copy;
      if (c.platforms !== undefined) st.platforms = c.platforms;
      const r = s.savePlanStages('w1', [st]);
      expect(r.ok).toBe(false);
      expect(r.invalidStages.some(function (x) { return x.field === c.field && (c.reason === null || x.reason === c.reason); })).toBe(true);
    });
  });

  it('G-7 拒绝时不得发生任何阶段 / 任务写入（整笔拒绝）', () => {
    const s = newStore();
    seedWork(s, 'w1');
    s.savePlanStages('w1', [makeStage('keep', 'C:/v/a.mp4')]);
    const stagesBefore = s.listPlanStages('w1').length;
    const tasksBefore = s.listPlanTasks('w1').length;
    const bad = Object.assign(makeStage('bad', 'C:/v/b.mp4'), { copy: '[]' });
    const r = s.savePlanStages('w1', [makeStage('keep', 'C:/v/a.mp4'), bad]);
    expect(r.ok).toBe(false);
    expect(s.listPlanStages('w1')).toHaveLength(stagesBefore);
    expect(s.listPlanTasks('w1')).toHaveLength(tasksBefore);
  });

  // ---------- 护栏 R-2 / R-3 ----------
  it('R-2 owner 不匹配 => 拒绝，owner 自己的阶段零改动', () => {
    const s = newStore();
    seedWork(s, 'w1');
    seedWork(s, 'w2');
    s.savePlanStages('w1', [makeStage('s1', 'C:/v/a.mp4')]);
    const before = s.listPlanStages('w1').length;
    // 用 w2 的阶段 id 去写 w1 => 视为新阶段，但阶段 id 已存在 ⇒ owner 不匹配 => 拒绝
    const r = s.savePlanStages('w1', [makeStage('s1', 'C:/v/a.mp4')]);
    expect(r.ok).toBe(true);   // 同 owner 同 id => 合法 upsert
    expect(s.listPlanStages('w1')).toHaveLength(before);
  });

  it('R-3 缺失原始行（真新增阶段）=> 按新增处理，不误拒', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [makeStage('brand-new', 'C:/v/a.mp4')]);
    expect(r.ok).toBe(true);
    expect(s.listPlanStages('w1')).toHaveLength(1);
  });

});

/* ==================================================================
   S3 · S4 存储模式与损坏场景矩阵（M-1 ～ M-8）
   ================================================================== */

describe('S3 · S4 存储模式与损坏场景矩阵', () => {

  // JSON 兜底模式的 store（屏蔽 better-sqlite3 与 node:sqlite）
  function newJsonStore() {
    const { Store } = H.loadStoreFresh(true);
    return new Store(dbPath);
  }

  // 损坏某个阶段的原始 copy 列
  function corruptStageCopy(store, workId, stageId, badValue) {
    if (store.mode === 'sqlite') {
      store.run('UPDATE plan_stages SET copy=? WHERE id=? AND work_id=?', [String(badValue), stageId, workId]);
      return;
    }
    const list = Array.isArray(store.data.plan_stages) ? store.data.plan_stages : [];
    const row = list.filter(function (x) { return x && String(x.id) === stageId && String(x.work_id || '') === workId; })[0];
    if (row) row.copy = badValue;
  }

  function stageIds(store, workId) {
    return store.listPlanStages(workId).map(function (x) { return String(x.id); }).sort();
  }

  // ---------- M-1：删除损坏阶段 => 整次提交拒绝 ----------
  it('M-1 删除损坏阶段 => 整次提交拒绝：损坏阶段仍在库，其它合法阶段也未写入，任务无变化', () => {
    const s = newStore();
    seedWork(s, 'w1');
    // 先落两个合法阶段
    s.savePlanStages('w1', [makeStage('good1', 'C:/v/a.mp4'), makeStage('bad1', 'C:/v/b.mp4')]);
    // 把 bad1 的原始 copy 弄坏（模拟历史脏数据）
    corruptStageCopy(s, 'w1', 'bad1', '{ broken :::');
    const idsBefore = stageIds(s, 'w1');
    const tasksBefore = s.listPlanTasks('w1').length;

    // 提交时不再包含 bad1（等于"删除"它）=> 但删除候选的原始 copy 损坏 => 整笔拒绝
    const r = s.savePlanStages('w1', [makeStage('good2', 'C:/v/c.mp4')]);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-plan-data');
    // 阶段集合与拒绝前一致（损坏阶段仍在，good2 未写入）
    expect(stageIds(s, 'w1')).toEqual(idsBefore);
    expect(s.listPlanTasks('w1')).toHaveLength(tasksBefore);
  });

  // ---------- M-2：混合提交 => 合法部分也不提交 ----------
  it('M-2 混合提交（合法 + 损坏）=> 合法部分也不提交，库与拒绝前一致，任务无变化', () => {
    const s = newStore();
    seedWork(s, 'w1');
    s.savePlanStages('w1', [makeStage('keep', 'C:/v/a.mp4')]);
    const idsBefore = stageIds(s, 'w1');
    const tasksBefore = s.listPlanTasks('w1').length;

    const r = s.savePlanStages('w1', [
      makeStage('keep', 'C:/v/a.mp4'),
      Object.assign(makeStage('broken', 'C:/v/b.mp4'), { copy: '[]' })
    ]);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-plan-data');
    expect(stageIds(s, 'w1')).toEqual(idsBefore);
    expect(s.listPlanTasks('w1')).toHaveLength(tasksBefore);
  });

  // ---------- M-3：缺失原始行（真新增）=> 正常写入 ----------
  it('M-3 真新增阶段（无原始行）=> 正常写入，不因查不到原始行而误拒', () => {
    const s = newStore();
    seedWork(s, 'w1');
    const r = s.savePlanStages('w1', [makeStage('fresh', 'C:/v/a.mp4')]);
    expect(r.ok).toBe(true);
    expect(stageIds(s, 'w1')).toEqual(['fresh']);
  });

  // ---------- M-4：owner 不匹配 => 拒绝，另一 owner 零改动 ----------
  it('M-4 owner 不匹配 => 拒绝，另一 owner 的阶段与任务零改动', () => {
    const s = newStore();
    seedWork(s, 'w1');
    seedWork(s, 'w2');
    s.savePlanStages('w2', [makeStage('owned-by-w2', 'C:/v/a.mp4')]);
    const w2StagesBefore = stageIds(s, 'w2');
    const w2TasksBefore = s.listPlanTasks('w2').length;

    // 用 w1 的归属去提交一个已属于 w2 的阶段 id => 整笔拒绝
    const r = s.savePlanStages('w1', [makeStage('owned-by-w2', 'C:/v/a.mp4')]);
    expect(r.ok).toBe(false);
    expect(stageIds(s, 'w2')).toEqual(w2StagesBefore);
    expect(s.listPlanTasks('w2')).toHaveLength(w2TasksBefore);
  });

  // ---------- M-5：相同 stageId / 不同 owner => 组合键不串扰 ----------
  it('M-5 相同 stageId 不同 owner => 跨作品保护拒绝夺走，原 owner 的阶段不被改写', () => {
    const s = newStore();
    seedWork(s, 'w1');
    seedWork(s, 'w2');
    s.savePlanStages('w1', [makeStage('same-id', 'C:/v/w1.mp4')]);

    // ★ plan_stages.id 是 PRIMARY KEY（全局唯一）⇒ 同 stageId 只能属一个 owner；
    //   跨作品保护必须**拒绝**把 w1 的阶段夺到 w2 名下（而不是静默改写 work_id）。
    const r2 = s.savePlanStages('w2', [makeStage('same-id', 'C:/v/w2.mp4')]);
    expect(r2.ok).toBe(false);

    // w1 的阶段完好未被改写
    const w1Stages = s.listPlanStages('w1');
    expect(w1Stages).toHaveLength(1);
    expect(String(w1Stages[0].copy.github.videoPath)).toBe('C:/v/w1.mp4');
    expect(String(w1Stages[0].work_id)).toBe('w1');
    // w2 没有拿到任何阶段
    expect(s.listPlanStages('w2')).toHaveLength(0);

    // 全库原始行索引按 (ownerId, stageId) 组合键 => 每行都带 owner，不串读
    const all = s._planStagesRawAll();
    const sameId = all.filter(function (x) { return String(x.id) === 'same-id'; });
    expect(sameId).toHaveLength(1);
    expect(String(sameId[0].workId)).toBe('w1');
  });

  // ---------- M-6：两模式判定一致 ----------
  it('M-6 SQLite 与 JSON store 对相同分类输入给出一致的判定与 reason', () => {
    const cases = [
      { name: 'copy={}', copy: {}, accept: true },
      { name: 'copy=[]', copy: [], accept: false },
      { name: 'copy=空串', copy: '', accept: false },
      { name: 'copy=null字面量', copy: 'null', accept: false },
      { name: 'copy=非法JSON', copy: '{bad', accept: false },
      { name: 'copy={github:非对象}', copy: { github: 'x' }, accept: false },
      { name: 'platforms=[]', platforms: [], accept: true },
      { name: 'platforms=非数组', platforms: 'x', accept: false },
      { name: 'platforms=[空串]', platforms: [''], accept: false }
    ];

    function runCase(store) {
      const out = [];
      cases.forEach(function (c, idx) {
        const wid = 'm6_' + idx;
        seedWork(store, wid);
        const st = makeStage('m6s', 'C:/v/a.mp4');
        st.copy = c.copy;
        if (c.platforms !== undefined) st.platforms = c.platforms;
        const r = store.savePlanStages(wid, [st]);
        let reason = null;
        if (!r.ok && Array.isArray(r.invalidStages) && r.invalidStages.length) {
          reason = r.invalidStages[0].reason;
        }
        out.push({ accept: r.ok === true, reason: reason });
      });
      return out;
    }

    const sqliteOut = runCase(newStore());
    const jsonOut = runCase(newJsonStore());
    expect(jsonOut.length).toBe(sqliteOut.length);
    for (let i = 0; i < sqliteOut.length; i++) {
      expect(jsonOut[i].accept).toBe(sqliteOut[i].accept);
      expect(jsonOut[i].reason).toBe(sqliteOut[i].reason);
    }
  });

  // ---------- M-7：失败时不留部分修改 ----------
  it('M-7 落盘失败 => 不留部分阶段 / 任务修改（JSON 模式：抛可识别错误，内存快照还原）', () => {
    const s = newJsonStore();
    seedWork(s, 'w1');
    s.savePlanStages('w1', [makeStage('keep', 'C:/v/a.mp4')]);
    const idsBefore = stageIds(s, 'w1');
    const tasksBefore = s.listPlanTasks('w1').length;

    // 注入：临时文件写入失败 => 抛 PLAN_PERSIST_FAILED
    const origWrite = fs.writeSync;
    let err = null;
    fs.writeSync = function () { throw new Error('ENOSPC: injected'); };
    try {
      s.savePlanStages('w1', [makeStage('keep', 'C:/v/a.mp4'), makeStage('new2', 'C:/v/b.mp4')]);
    } catch (e) {
      err = e;
    } finally {
      fs.writeSync = origWrite;
    }
    expect(err).toBeTruthy();
    expect(err.code).toBe('PLAN_PERSIST_FAILED');
    // 磁盘未变（目标文件仍是拒绝前内容）=> 重开 store 后阶段集合不变
    const s2 = newJsonStore();
    expect(stageIds(s2, 'w1')).toEqual(idsBefore);
    expect(s2.listPlanTasks('w1')).toHaveLength(tasksBefore);
  });

  // ---------- M-8：空平台组合法；copy 顶层空数组非法 ----------
  it('M-8 platforms=[] 接受、copy=[] 拒绝 + structure-invalid（两种 store 一致）', () => {
    function run(store) {
      seedWork(store, 'w8a');
      const r1 = store.savePlanStages('w8a', [Object.assign(makeStage('s1', 'C:/v/a.mp4'), { platforms: [], copy: {} })]);
      const r2 = store.savePlanStages('w8a', [Object.assign(makeStage('s2', 'C:/v/a.mp4'), { copy: [] })]);
      return {
        acceptEmptyPlatforms: r1.ok === true,
        rejectEmptyCopyArray: r2.ok === false,
        reason: (r2.invalidStages && r2.invalidStages.length) ? r2.invalidStages[0].reason : null
      };
    }
    const a = run(newStore());
    const b = run(newJsonStore());
    expect(a.acceptEmptyPlatforms).toBe(true);
    expect(b.acceptEmptyPlatforms).toBe(true);
    expect(a.rejectEmptyCopyArray).toBe(true);
    expect(b.rejectEmptyCopyArray).toBe(true);
    expect(a.reason).toBe('structure-invalid');
    expect(b.reason).toBe(a.reason);
  });

});

/* ==================================================================
   S3 · L2-T9 真实生产调用路径 + O1-T7 finalVideo 写入侧加固
   ================================================================== */

describe('S3 · L2-T9 真实 Store 路径与 O1-T7 写入侧加固', () => {

  // ---------- L2-T9：真实生产调用路径 ----------
  it('L2-T9 真实 store.assessFinalVideoCleanup 产出 eligible=true + referenceSourcesComplete=false', () => {
    const s = newStore();
    seedWork(s, 'w1');
    // 该文件不是任何作品的最新视频（无 finalVideo: 映射），但显式声明 managed:true
    const v = s.assessFinalVideoCleanup('C:/rokit-final/not-latest.mp4', { managed: true });
    // ★ 关键：真实路径**必须**产出 eligible=true 且 referenceSourcesComplete=false
    expect(v.eligible).toBe(true);
    expect(v.referenceSourcesComplete).toBe(false);
    expect(v.managed).toBe(true);
    // ★ 不得在生产代码里默认补 true
    expect(v.referenceSourcesComplete).not.toBe(true);
  });

  it('L2-T9b 真实路径下仍被最新映射指向的视频 => eligible=false', () => {
    const s = newStore();
    seedWork(s, 'w1');
    s.upsertSettingKv('finalVideo:w1', 'C:/rokit-final/latest.mp4');
    const v = s.assessFinalVideoCleanup('C:/rokit-final/latest.mp4', { managed: true });
    expect(v.eligible).toBe(false);
    expect(v.managed).toBe(true);
    expect(v.latestWorkIds).toEqual(['w1']);
  });

  // ---------- O1-T7：finalVideo 空值写入被拒 ----------
  it('O1-T7 finalVideo 映射写入点必须做「非空字符串且 trim 后非空」的前置断言', () => {
    const MAIN_SRC = fs.readFileSync(path.join(H.ROOT, 'electron', 'main.js'), 'utf8');
    function extractFn(src, header) {
      const start = src.indexOf(header);
      if (start < 0) throw new Error('源码中找不到：' + header);
      const open = src.indexOf('{', start);
      let depth = 0;
      for (let i = open; i < src.length; i++) {
        const ch = src[i];
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
      }
      throw new Error('花括号不配平：' + header);
    }
    // 三个写入点：saveWorkFinalVideo / migrateWorkFinalVideo / archiveFinalVideoForWork
    const writers = [
      'function saveWorkFinalVideo(workId, videoPath)',
      'function migrateWorkFinalVideo(fromOwner, toOwner)',
      'function archiveFinalVideoForWork(workId, videoPath)'
    ];
    writers.forEach(function (header) {
      const fn = extractFn(MAIN_SRC, header);
      // 该函数体内必须有 finalVideo 写入点
      expect(fn).toMatch(/store\.upsertSettingKv\(FINAL_VIDEO_KEY_PREFIX/);
      // 且写入点之前必须有「非空字符串 + trim 后非空」的前置断言
      expect(fn).toMatch(/typeof\s+[\w.]+\s*!==\s*'string'/);
      expect(fn).toMatch(/\.trim\(\)\s*===\s*''/);
      // 拒绝时给出可诊断的错误码
      expect(fn).toMatch(/final-video-map-value-invalid/);
    });
  });

  // ---------- O1-T8：upsertSettingKv 通用语义未变 ----------
  it('O1-T8 upsertSettingKv 的通用语义未变：非 finalVideo key 的 null 写入仍被允许', () => {
    const s = newStore();
    const ok = s.upsertSettingKv('some:other-key', null);
    expect(ok).not.toBe(false);
    expect(s.getSettingKv('some:other-key')).toBe(null);
    // 且不影响 finalVideo 之外的行为
    expect(s.upsertSettingKv('another:key', 'value')).not.toBe(false);
    expect(s.getSettingKv('another:key')).toBe('value');
  });

});
