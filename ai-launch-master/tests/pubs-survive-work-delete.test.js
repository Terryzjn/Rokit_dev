'use strict';

// Rokit · P0-2 回归：删除作品**不得**级联删除历史发布记录
// ------------------------------------------------------------------
// U-A 裁定 U-1 / Q1：
//   删除作品**不得**物理删除 pubs 历史发布记录；发布历史独立于作品生命周期。
//   · 作品删了，历史记录仍在，且关键字段与值**逐字不变**；
//   · 不加 work_deleted 标记、不改 pubs schema、不伪造任何字段；
//   · 其它作品的发布记录完全不受影响。
//
// 本文件全部使用**真实 Store 实例 + 临时数据库**（真实 SQLite / node:sqlite，
// 以及 JSON 文件兜底两条生产分支），**不使用 mock 数据**证明记录保留。
//
// 覆盖：
//   1  删除作品后历史 pubs 记录仍然存在
//   2  记录的关键字段与值保持不变（含 work_id 原值）
//   3  删除作品不影响其它作品的发布记录
//   4  正常删除流程仍然可以完成（作品确实被删、返回语义不变）
//   5  删除作品的其它既有行为不变（计划层仍按原策略清理、finalVideo 映射仍精确删键）
//   6  JSON 兜底模式同样保留发布记录
//   7  删除作品不发 pubs:changed 通知（发布记录集合未变化）
//   8  连续删除多个作品，全部历史记录都保留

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

// blockNodeSqlite=false → 屏蔽 better-sqlite3，走 node:sqlite（真实 SQLite）
// blockNodeSqlite=true  → 两个驱动都屏蔽，走 JSON 文件兜底
function newStore(blockNodeSqlite) {
  const mod = H.loadStoreFresh(!!blockNodeSqlite);
  return { mod: mod, store: new mod.Store(dbPath) };
}

// 一条内容丰富、便于逐字段比对的发布记录
function seedPub(store, workId, suffix) {
  const row = store.addPub({
    work_id: workId,
    platform: 'GitHub',
    platform_id: 'github',
    status: 'ok',
    title: '标题-' + suffix,
    body: '正文-' + suffix,
    tags: 'tag-a tag-b',
    time: '10:30',
    url: 'https://github.com/example/repo',
    video_id: 'vid-' + suffix,
    pub_key: 'gh|' + workId + '|' + suffix
  });
  return row;
}

// 记录关键字段快照（用于删除前后逐字段比对）
function snapshot(row) {
  return {
    work_id: row.work_id,
    platform: row.platform,
    platform_id: row.platform_id,
    status: row.status,
    title: row.title,
    body: row.body,
    tags: row.tags,
    time: row.time,
    url: row.url,
    error: row.error,
    video_id: row.video_id,
    pub_key: row.pub_key,
    created_at: row.created_at
  };
}

describe('P0-2 · 删除作品保留历史发布记录（SQLite 真实驱动）', () => {
  it('1. 删除作品后历史 pubs 记录仍然存在', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    seedPub(store, 'w1', '1');
    seedPub(store, 'w1', '2');

    expect(store.listPubs().length).toBe(2);

    store.deleteWork('w1');

    // ★ 历史发布记录一条都没少
    const pubs = store.listPubs();
    expect(pubs.length).toBe(2);
    const titles = pubs.map(p => p.title).sort();
    expect(titles).toContain('标题-1');
    expect(titles).toContain('标题-2');
  });

  it('2. 记录的关键字段与值保持不变（work_id 原值保留，无 work_deleted 标记）', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    const before = snapshot(seedPub(store, 'w1', '1'));

    store.deleteWork('w1');

    const after = store.listPubs()[0];
    expect(after).toBeTruthy();
    // 逐字段比对：关键字段全部逐字不变
    expect(after.work_id).toBe(before.work_id);
    expect(after.platform).toBe(before.platform);
    expect(after.platform_id).toBe(before.platform_id);
    expect(after.status).toBe(before.status);
    expect(after.title).toBe(before.title);
    expect(after.body).toBe(before.body);
    expect(after.tags).toBe(before.tags);
    expect(after.time).toBe(before.time);
    expect(after.url).toBe(before.url);
    expect(after.error).toBe(before.error);
    expect(after.video_id).toBe(before.video_id);
    expect(after.pub_key).toBe(before.pub_key);
    expect(after.created_at).toBe(before.created_at);
    // ★ 不引入任何"已删除"标记（Q1 明确禁止）
    expect(after.work_deleted).toBeUndefined();
    expect(after.deleted).toBeUndefined();
  });

  it('3. 删除作品不影响其它作品的发布记录', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    H.seedWork(store, 'w2', '作品二');
    seedPub(store, 'w1', '1');
    seedPub(store, 'w2', '2');
    seedPub(store, 'w2', '3');

    store.deleteWork('w1');

    const pubs = store.listPubs();
    expect(pubs.length).toBe(3);
    // w2 的记录一条不少、字段未变
    const w2pubs = pubs.filter(p => p.work_id === 'w2');
    expect(w2pubs.length).toBe(2);
    expect(w2pubs.map(p => p.title).sort()).toEqual(['标题-2', '标题-3']);
  });

  it('4. 正常删除流程仍然可以完成（作品确实被删、返回语义不变）', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    H.seedWork(store, 'w2', '作品二');
    seedPub(store, 'w1', '1');

    // store.deleteWork 的返回值语义保持不变：恒为 true
    expect(store.deleteWork('w1')).toBe(true);

    // 作品确实被删
    const works = store.listWorks();
    expect(works.length).toBe(1);
    expect(works[0].id).toBe('w2');
    expect(works.filter(w => w.id === 'w1').length).toBe(0);

    // 再次删除同一个作品也不应抛错（幂等 / 无副作用）
    expect(function () { store.deleteWork('w1'); }).not.toThrow();
    expect(store.listPubs().length).toBe(1);
  });

  it('5. 删除作品的其它既有行为不变：计划层仍按原策略清理、finalVideo 映射仍精确删键', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    H.seedWork(store, 'w2', '作品二');
    // 造一个计划阶段 + 任务
    store.savePlanStages('w1', [H.stage('s1')]);
    // 两个作品的成品视频映射
    store.upsertSettingKv('finalVideo:w1', 'C:/videos/final-a.mp4');
    store.upsertSettingKv('finalVideo:w2', 'C:/videos/final-b.mp4');

    store.deleteWork('w1');

    // 计划层仍被清理（既有策略不变）
    expect(store.listPlanStages('w1').length).toBe(0);
    expect(store.listPlanTasks('w1').length).toBe(0);
    // w2 的计划与映射不受影响
    expect(store.listPlanStages('w2').length).toBe(0);
    // 成品视频映射：只删本作品的精确键，w2 的仍在
    expect(store.getSettingKv('finalVideo:w1')).toBe(null);
    expect(store.getSettingKv('finalVideo:w2')).toBe('C:/videos/final-b.mp4');
  });

  it('7. 删除作品不发 pubs:changed 通知（发布记录集合未变化）', () => {
    const { mod, store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    seedPub(store, 'w1', '1');

    let n = 0;
    const off = mod.onPubsChanged(function () { n++; });
    try {
      store.deleteWork('w1');
      // 发布记录没变 ⇒ 不该通知 renderer 重新读取
      expect(n).toBe(0);
    } finally { off(); }
  });

  it('8. 连续删除多个作品，全部历史发布记录都保留', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    H.seedWork(store, 'w2', '作品二');
    H.seedWork(store, 'w3', '作品三');
    seedPub(store, 'w1', '1');
    seedPub(store, 'w2', '2');
    seedPub(store, 'w3', '3');

    store.deleteWork('w1');
    store.deleteWork('w2');
    store.deleteWork('w3');

    expect(store.listWorks().length).toBe(0);
    const pubs = store.listPubs();
    expect(pubs.length).toBe(3);
    expect(pubs.map(p => p.title).sort()).toEqual(['标题-1', '标题-2', '标题-3']);
  });
});

describe('P0-2 · 删除作品保留历史发布记录（JSON 文件兜底模式）', () => {
  it('6. JSON 兜底模式同样保留历史发布记录并落盘', () => {
    const { store } = newStore(true);
    H.seedWork(store, 'w1', '作品一');
    H.seedWork(store, 'w2', '作品二');
    seedPub(store, 'w1', '1');
    seedPub(store, 'w2', '2');

    expect(store.listPubs().length).toBe(2);

    store.deleteWork('w1');

    // 作品删了，记录留着
    expect(store.listWorks().length).toBe(1);
    const pubs = store.listPubs();
    expect(pubs.length).toBe(2);
    expect(pubs.filter(p => p.work_id === 'w1').length).toBe(1);
    expect(pubs.filter(p => p.work_id === 'w2').length).toBe(1);

    // 持久化到 jsonFile 后同样体现"记录保留"
    const jsonFile = store.jsonFile;
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    expect(data.works.length).toBe(1);
    expect(data.pubs.length).toBe(2);
    expect(data.pubs.filter(p => p.work_id === 'w1').length).toBe(1);
  });
});

// =====================================================================
// ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001 · 目标三相关事实（真实 Store + 临时库）
//   · 引用检查必须在 store.deleteWork() **之前**执行（deleteWork 会级联删本作品的计划）
//   · 其它作品的计划引用在删除前后都必须能被统一枚举入口看到
//   · pubs.video_path 列未落地 ⇒ sourcesComplete 恒为 false（**不得**当保留条件）
// =====================================================================
describe('ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001 · 删除作品与引用枚举', () => {
  function videoPathOf(name) {
    return path.join(tmpDir, 'work-videos', name || 'final-a.mp4');
  }

  it('9. 删除作品**之前**：其它作品的计划阶段引用可被 collectAssetReferences 枚举到', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    H.seedWork(store, 'w2', '作品二');
    const VIDEO = videoPathOf('final-plan.mp4');
    store.savePlanStages('w2', [H.stage('s1', {
      platforms: ['github'],
      copy: { github: { videoPath: VIDEO } }
    })]);

    const collected = store.collectAssetReferences(VIDEO, {});
    const planRefs = collected.references.filter(r => r.source === 'plan');
    expect(planRefs.length).toBeGreaterThan(0);
    expect(planRefs.some(r => r.workId === 'w2')).toBe(true);
    // 阶段引用存在 ⇒ 命中「plan 未完成引用」⇒ 删除作品时必须保留视频
    expect(planRefs.some(r => r.status !== 'done' && r.status !== 'cancelled')).toBe(true);
    // savePlanStages 会同步建任务行 ⇒ 引用关系可确认（unconfirmed=false）
    expect(collected.unconfirmed).toBe(false);
  });

  it('10. 删除作品**之后**：被删作品自己的计划被级联清理，其它作品的计划引用仍在', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    H.seedWork(store, 'w2', '作品二');
    const VIDEO = videoPathOf('final-plan2.mp4');
    // ★ plan_stages.id 是全局主键 ⇒ 两个作品必须用不同的阶段 ID
    store.savePlanStages('w1', [H.stage('s1', {
      platforms: ['github'],
      copy: { github: { videoPath: VIDEO } }
    })]);
    store.savePlanStages('w2', [H.stage('s2', {
      platforms: ['github'],
      copy: { github: { videoPath: VIDEO } }
    })]);

    const before = store.collectAssetReferences(VIDEO, {}).references
      .filter(r => r.source === 'plan').map(r => r.workId).sort();
    expect(before).toEqual(['w1', 'w2']);

    store.deleteWork('w1');

    // 被删作品的计划已级联清理
    expect(store.listPlanStages('w1').length).toBe(0);
    // 其它作品的计划引用仍在 ⇒ 视频必须保留
    const after = store.collectAssetReferences(VIDEO, {}).references
      .filter(r => r.source === 'plan').map(r => r.workId).sort();
    expect(after).toEqual(['w2']);
  });

  it('11. pubs.video_path 列未落地 ⇒ sourcesComplete=false 但 unconfirmed=false（不得当保留条件）', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    seedPub(store, 'w1', '1');
    const VIDEO = videoPathOf('final-norefs.mp4');

    const collected = store.collectAssetReferences(VIDEO, {});
    expect(collected.sourcesComplete).toBe(false);   // pubs 列未落地 ⇒ 恒为 false
    expect(collected.unconfirmed).toBe(false);       // 查询本身成功
    expect(collected.error).toBe('');
    expect(collected.references.filter(r => r.source === 'pubs').length).toBe(0);
    expect(collected.references.filter(r => r.source === 'plan').length).toBe(0);
  });

  it('12. 删除作品后 pubs.work_id 保留原值并指向已不存在的作品（渲染层据此显示「作品已删除」）', () => {
    const { store } = newStore(false);
    H.seedWork(store, 'w1', '作品一');
    seedPub(store, 'w1', '1');

    store.deleteWork('w1');

    const pubs = store.listPubs();
    expect(pubs.length).toBe(1);
    expect(pubs[0].work_id).toBe('w1');
    // 作品确实不存在了 ⇒ 渲染层走「作品已删除」分支（不是「未关联作品」）
    expect(store.listWorks().filter(w => w.id === 'w1').length).toBe(0);
  });
});
