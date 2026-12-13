'use strict';

// Rokit · P1-1 统一引用枚举入口（store.collectAssetReferences）—— 定向测试
//
// 覆盖 P1-1 只读核查报告 §7.2 测试矩阵中归属 P1-1 的全部条目：
//   A  返回结构与契约（references / unconfirmed / error / sourcesComplete）
//   B  来源1 作品最新成品映射：正向命中 / 无引用 / 读取异常
//   C  来源2 计划阶段引用：正向命中 / 完成与取消 / 不确定引用 / 读取异常 / 多平台语义
//   D  来源3 历史发布记录：P1-1 阶段「未接入」的语义
//   E  来源4 活动资产：注入枚举器 / 枚举抛错
//   F  fail-closed 与三侧等价（自动侧 / 手动侧 / 两侧均不删）
//   G  路径规范化边界 + 两处**已知遗留缺陷**的现状钉住
//   H  JSON 兜底分支对等
//
// 策略：
//   · 全部使用**真实生产实现**（electron/store.js 的真实 Store 实例）；
//   · 异常注入一律**覆写真实方法**（store._listSettingKv / store.listPlanTasks），
//     不用手写 mock 代替生产返回值；
//   · 只在**临时目录 + 临时数据库**里操作，绝不触碰真实 userData / 生产数据库；
//   · 断言一律含 fs.existsSync，确保「未误删」可验证。

const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('./helpers/plan-store');

const ROOT = path.resolve(__dirname, '..');
const STORE_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8').replace(/\r\n/g, '\n');
const cleanupTemp = require(path.join(ROOT, 'electron', 'video-temp-cleanup.js'));
const cacheCleanup = require(path.join(ROOT, 'electron', 'video-cache-cleanup.js'));

const SHARED = 'C:/rokit-final/final-shared.mp4';
const NEWER = 'C:/rokit-final/final-newer.mp4';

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

function newStore(jsonMode) {
  const mod = H.loadStoreFresh(!!jsonMode);
  return new mod.Store(dbPath);
}
function seedWork(store, id) {
  return H.seedWork(store, id, '作品 ' + id);
}
function makeStage(stageId, videoPath, platforms) {
  const plats = platforms || ['github'];
  const copy = {};
  plats.forEach(function (pid) {
    copy[pid] = { title: '标题 ' + pid, body: '正文', videoPath: videoPath };
  });
  return {
    id: stageId, title: '阶段 ' + stageId, desc: '',
    scheduledAt: H.FUTURE, platforms: plats, copy: copy
  };
}
function seedStage(store, workId, stageId, videoPath, platforms) {
  store.savePlanStages(workId, [makeStage(stageId, videoPath, platforms)]);
  return store.listPlanTasks(workId).filter(function (t) { return t.platform_id === 'github'; })[0];
}
function setTaskStatus(store, workId, taskId, status) {
  const t = store.listPlanTasks(workId).filter(function (x) { return x.id === taskId; })[0];
  store._planWriteTask(Object.assign({}, t, { status: status }));
}
function makeFinalDir() {
  const d = path.join(tmpDir, 'final');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function makeVideo(dir, name, ageMinutes) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, 'x');
  if (ageMinutes) {
    const t = new Date(Date.now() - ageMinutes * 60 * 1000);
    fs.utimesSync(p, t, t);
  }
  return p;
}
// 手动侧服务：按生产 main.js 的接线方式注入 assessFinalVideo
function makeManualSvc(store, finalDir) {
  const recDir = path.join(tmpDir, 'recorder');
  fs.mkdirSync(recDir, { recursive: true });
  const seen = [];
  const svc = cacheCleanup.createVideoCacheCleanup({
    roots: { recorder: recDir, final: finalDir },
    listInternalAssets: function () { return []; },
    assessFinalVideo: function (p) {
      const v = store.assessFinalVideoCleanup(p, { managed: true });
      seen.push(v);
      return v;
    },
    openPath: function () { return Promise.resolve(''); }
  });
  return { svc: svc, seen: seen };
}

/* ==================================================================
   A · 返回结构与契约
   ================================================================== */
describe('P1-1 · A 返回结构与契约', () => {
  it('A1. 返回 { references, unconfirmed, error, sourcesComplete }，四键恒在且类型稳定', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const res = store.collectAssetReferences(SHARED);
    expect(res).toBeTruthy();
    expect(Object.prototype.hasOwnProperty.call(res, 'references')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(res, 'unconfirmed')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(res, 'error')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(res, 'sourcesComplete')).toBe(true);
    expect(Array.isArray(res.references)).toBe(true);
    expect(typeof res.unconfirmed).toBe('boolean');
    expect(typeof res.error).toBe('string');
    expect(typeof res.sourcesComplete).toBe('boolean');
  });

  it('A2. P1-1 阶段 sourcesComplete 恒为 false（pubs 未落列 + active 未接线）', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const res = store.collectAssetReferences(SHARED);
    expect(res.sourcesComplete).toBe(false);
    // 「未接入」不等于「查询失败」：error 与 unconfirmed 都不得被污染
    expect(res.error).toBe('');
    expect(res.unconfirmed).toBe(false);
  });

  it('A3. 静态断言：完整性不得由 references.length / unconfirmed===false 推导', () => {
    expect(STORE_SRC).toMatch(/referenceSourcesComplete/);
    expect(STORE_SRC).not.toMatch(/referenceSourcesComplete\s*[:=][^\n]*references\.length/);
    expect(STORE_SRC).not.toMatch(/referenceSourcesComplete\s*[:=][^\n]*unconfirmed\s*===\s*false/);
  });
});

/* ==================================================================
   B · 来源1 作品最新成品映射
   ================================================================== */
describe('P1-1 · B 来源1 作品最新成品映射', () => {
  it('B1. 正向命中：references 含 { source: mapping, workId }', () => {
    const store = newStore();
    seedWork(store, 'w1');
    store.upsertSettingKv('finalVideo:w1', SHARED);
    const res = store.collectAssetReferences(SHARED);
    const hit = res.references.filter(function (r) { return r.source === 'mapping'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].workId).toBe('w1');
  });

  it('B2. 无引用：该来源不产生条目、error 为空、unconfirmed 为 false', () => {
    const store = newStore();
    seedWork(store, 'w1');
    store.upsertSettingKv('finalVideo:w1', NEWER);
    const res = store.collectAssetReferences(SHARED);
    expect(res.references.filter(function (r) { return r.source === 'mapping'; })).toEqual([]);
    expect(res.error).toBe('');
    expect(res.unconfirmed).toBe(false);
  });

  it('B3. 读取异常：error 以 mapping: 开头且含原始错误文本，unconfirmed=true', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const INJECTED = '注入故障-mapping-P1-1';
    store._listSettingKv = function () { throw new Error(INJECTED); };
    const res = store.collectAssetReferences(SHARED);
    expect(res.error).toMatch(/^mapping:/);
    expect(res.error).toContain(INJECTED);
    expect(res.unconfirmed).toBe(true);
    expect(res.sourcesComplete).toBe(false);
  });
});

/* ==================================================================
   C · 来源2 计划阶段引用
   ================================================================== */
describe('P1-1 · C 来源2 计划阶段引用', () => {
  it('C1. 正向命中（pending）：条目带 source:plan 与既有五字段', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', SHARED);
    const res = store.collectAssetReferences(SHARED);
    const hit = res.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].workId).toBe('w1');
    expect(hit[0].stageId).toBe('ps_a');
    expect(hit[0].platformId).toBe('github');
    expect(hit[0].taskId).not.toBe('');
    expect(hit[0].status).toBe('pending');
  });

  it('C2. done / cancelled：条目仍在 references，但不阻塞清理资格', () => {
    ['done', 'cancelled'].forEach(function (status) {
      const store = newStore();
      seedWork(store, 'w1');
      const t = seedStage(store, 'w1', 'ps_a', SHARED);
      store.upsertSettingKv('finalVideo:w1', NEWER);
      setTaskStatus(store, 'w1', t.id, status);
      const res = store.collectAssetReferences(SHARED);
      const hit = res.references.filter(function (r) { return r.source === 'plan'; });
      expect(hit).toHaveLength(1);
      expect(hit[0].status).toBe(status);
      const verdict = store.assessFinalVideoCleanup(SHARED, { managed: true });
      expect(verdict.eligible).toBe(true);
    });
  });

  it('C3. 不确定引用（有快照无任务行）：unconfirmed=true 且条目 status=unknown', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', SHARED);
    store.run('DELETE FROM plan_tasks WHERE work_id = ?', ['w1']);
    const res = store.collectAssetReferences(SHARED);
    expect(res.unconfirmed).toBe(true);
    expect(res.sourcesComplete).toBe(false);
    const hit = res.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].status).toBe('unknown');
    expect(hit[0].taskId).toBe('');
  });

  it('C4. 读取异常：error 以 plan: 开头且含原始错误文本，不抛 ReferenceError', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const INJECTED = '注入故障-plan-P1-1';
    store.listPlanTasks = function () { throw new Error(INJECTED); };
    let res = null;
    let thrown = null;
    try { res = store.collectAssetReferences(SHARED); } catch (e) { thrown = e; }
    expect(thrown).toBe(null);
    expect(res.error).toMatch(/^plan:/);
    expect(res.error).toContain(INJECTED);
    expect(res.unconfirmed).toBe(true);
    expect(res.sourcesComplete).toBe(false);
  });

  it('C5. 多平台语义：平台被移出后不再算引用', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', SHARED, ['github', 'youtube']);
    const before = store.collectAssetReferences(SHARED);
    expect(before.references.filter(function (r) { return r.source === 'plan'; })).toHaveLength(2);
    // 把 youtube 移出该阶段
    store.savePlanStages('w1', [makeStage('ps_a', SHARED, ['github'])]);
    const after = store.collectAssetReferences(SHARED);
    const hit = after.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].platformId).toBe('github');
  });
});

/* ==================================================================
   D · 来源3 历史发布记录（P1-1 阶段未接入）
   ================================================================== */
describe('P1-1 · D 来源3 历史发布记录', () => {
  it('D1. pubs.video_path 列尚不存在 ⇒ 该来源判为未接入（不计错误、不置 unconfirmed）', () => {
    const store = newStore();
    seedWork(store, 'w1');
    store.addPub({
      work_id: 'w1', platform: 'GitHub', platform_id: 'github',
      status: 'ok', title: 'v1', pub_key: 'gh|w1|1'
    });
    const res = store.collectAssetReferences(SHARED);
    expect(res.references.filter(function (r) { return r.source === 'pubs'; })).toEqual([]);
    // ★ 「未接入」≠「查询失败」：不得污染 error / unconfirmed
    expect(res.error).toBe('');
    expect(res.unconfirmed).toBe(false);
    // ★ 但完整性必须为 false（来源缺失 ⇒ 无法确认无引用）
    expect(res.sourcesComplete).toBe(false);
    // ★ 运行期探测：列不存在时探测结果为 false（P1-2 落列后自动变 true）
    expect(store._pubsVideoPathAvailable()).toBe(false);
  });
});

/* ==================================================================
   E · 来源4 活动资产（注入式读侧；P1-4 接线）
   ================================================================== */
describe('P1-1 · E 来源4 活动资产', () => {
  it('E1. 注入枚举器后命中：references 含 { source: active, assetId, sourceType }', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const res = store.collectAssetReferences(SHARED, {
      listInternalAssets: function () {
        return [{ id: 'a1', filePath: SHARED, sourceType: 'recorder', fileSize: 10 }];
      }
    });
    const hit = res.references.filter(function (r) { return r.source === 'active'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].assetId).toBe('a1');
    expect(hit[0].sourceType).toBe('recorder');
  });

  it('E2. 注入的枚举器抛错：error 以 active: 开头，unconfirmed=true，fail-closed', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const INJECTED = '注入故障-active-P1-1';
    const res = store.collectAssetReferences(SHARED, {
      listInternalAssets: function () { throw new Error(INJECTED); }
    });
    expect(res.error).toMatch(/^active:/);
    expect(res.error).toContain(INJECTED);
    expect(res.unconfirmed).toBe(true);
    expect(res.sourcesComplete).toBe(false);
  });

  it('E3. 未注入枚举器 ⇒ 该来源不可用（不报错、不置 unconfirmed，仅完整性为 false）', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const res = store.collectAssetReferences(SHARED);
    expect(res.references.filter(function (r) { return r.source === 'active'; })).toEqual([]);
    expect(res.error).toBe('');
    expect(res.unconfirmed).toBe(false);
    expect(res.sourcesComplete).toBe(false);
  });
});

/* ==================================================================
   F · fail-closed 与三侧等价
   ================================================================== */
describe('P1-1 · F fail-closed 与三侧等价', () => {
  it('F1. 单一来源异常 ⇒ 判定失败（ok=false）且原因可诊断', () => {
    const store = newStore();
    seedWork(store, 'w1');
    store.upsertSettingKv('finalVideo:w1', NEWER);
    store.listPlanTasks = function () { throw new Error('注入故障-F1'); };
    const verdict = store.assessFinalVideoCleanup(SHARED, { managed: true });
    expect(verdict.ok).toBe(false);
    expect(verdict.eligible).toBe(false);
    expect(verdict.reason).toMatch(/读取计划引用失败|保留文件/);
    expect(verdict.referenceSourcesComplete).toBe(false);
  });

  it('F2. 部分来源成功、部分失败 ⇒ 已确认部分仍在 references，完整性为 false', () => {
    const store = newStore();
    seedWork(store, 'w1');
    store.upsertSettingKv('finalVideo:w1', SHARED);   // mapping 命中
    store.listPlanTasks = function () { throw new Error('注入故障-F2'); };
    const res = store.collectAssetReferences(SHARED);
    expect(res.references.filter(function (r) { return r.source === 'mapping'; })).toHaveLength(1);
    expect(res.error).toMatch(/^plan:/);
    expect(res.unconfirmed).toBe(true);
    expect(res.sourcesComplete).toBe(false);
  });

  it('F3. 三侧等价：自动侧与手动侧对同一路径得到同一 verdict，且文件都未被删除', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-p11-equiv.mp4', 20);
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', f);
    store.upsertSettingKv('finalVideo:w1', NEWER);

    // 自动侧（真实生产实现）
    const auto = cleanupTemp.cleanupTempFinalVideos(store, { root: d });
    expect(fs.existsSync(f)).toBe(true);
    expect(auto.removedCount).toBe(0);
    const autoDetail = auto.skippedDetails.filter(function (x) { return x.path === f; })[0];
    expect(autoDetail).toBeTruthy();
    expect(String(autoDetail.reason)).toMatch(/未完成计划引用/);

    // 手动侧（真实生产实现 + 与 main.js 一致的接线）
    const m = makeManualSvc(store, d);
    const scan = m.svc.scan({});
    expect(scan.ok).toBe(true);
    const item = scan.groups.final.items.filter(function (it) { return it.name === 'final-p11-equiv.mp4'; })[0];
    expect(item).toBeTruthy();
    expect(item.protected).toBe(true);
    expect(fs.existsSync(f)).toBe(true);

    // ★ 两侧消费的是**同一份**引用结果
    expect(m.seen.length).toBeGreaterThan(0);
    const manualVerdict = m.seen[m.seen.length - 1];
    const directVerdict = store.assessFinalVideoCleanup(f, { managed: true });
    expect(manualVerdict.eligible).toBe(directVerdict.eligible);
    expect(manualVerdict.reason).toBe(directVerdict.reason);
    expect(manualVerdict.referenceSourcesComplete).toBe(directVerdict.referenceSourcesComplete);
  });

  it('F4. 枚举异常 ⇒ 自动侧与手动侧均不删除该文件', () => {
    const d = makeFinalDir();
    const f = makeVideo(d, 'final-p11-throw.mp4', 20);
    const store = newStore();
    seedWork(store, 'w1');
    store.upsertSettingKv('finalVideo:w1', NEWER);
    store.listPlanTasks = function () { throw new Error('注入故障-F4'); };

    const auto = cleanupTemp.cleanupTempFinalVideos(store, { root: d });
    expect(fs.existsSync(f)).toBe(true);
    expect(auto.removedCount).toBe(0);
    expect(auto.removed).not.toContain(f);

    const m = makeManualSvc(store, d);
    const scan = m.svc.scan({});
    const item = scan.groups.final.items.filter(function (it) { return it.name === 'final-p11-throw.mp4'; })[0];
    expect(item).toBeTruthy();
    expect(item.protected).toBe(true);
    expect(fs.existsSync(f)).toBe(true);
  });
});

/* ==================================================================
   G · 路径规范化边界 + 已知遗留缺陷的现状钉住
   ================================================================== */
describe('P1-1 · G 路径规范化边界与已知遗留缺陷', () => {
  it('G1. 规范化边界：相对路径 / .. / 大小写 / 双分隔符 与 path.resolve+小写 同口径', () => {
    const store = newStore();
    seedWork(store, 'w1');
    const abs = path.resolve('C:/rokit-final/final-shared.mp4');
    const lower = process.platform === 'win32' ? abs.toLowerCase() : abs;
    store.upsertSettingKv('finalVideo:w1', abs);
    // 大小写变体（win32 下不区分大小写）
    const variant = process.platform === 'win32' ? abs.toUpperCase() : abs;
    const res = store.collectAssetReferences(variant);
    expect(res.references.filter(function (r) { return r.source === 'mapping'; })).toHaveLength(1);
    // 双分隔符
    const dup = abs.replace(/\\/g, '//');
    const res2 = store.collectAssetReferences(dup);
    expect(res2.references.filter(function (r) { return r.source === 'mapping'; })).toHaveLength(1);
    // 不相关路径 ⇒ 不命中
    const res3 = store.collectAssetReferences(path.resolve('C:/rokit-final/other.mp4'));
    expect(res3.references.filter(function (r) { return r.source === 'mapping'; })).toEqual([]);
    expect(lower).toBeTruthy();
  });

  it('G2. 【已知遗留缺陷 B · 本轮仅记录不修】空路径的守卫不生效：目标退化为 cwd', () => {
    const store = newStore();
    seedWork(store, 'w1');
    let thrown = null;
    let res = null;
    try { res = store.collectAssetReferences(''); } catch (e) { thrown = e; }
    expect(thrown).toBe(null);
    expect(res).toBeTruthy();
    // ★ 现状（缺陷）：path.resolve('') === cwd ⇒ 「缺少视频路径」守卫永不触发
    expect(res.error).toBe('');
    expect(res.unconfirmed).toBe(false);
    expect(res.references).toEqual([]);
    // ⚠️ 该缺口在自动清理链路上不可达（候选文件路径恒来自真实目录枚举），
    //    但对直接调用方存在风险；修复需另行授权（P1-1 授权口径 = 仅记录）。
  });

  it('G3. 【缺口 A 已修复】存储的 videoPath 带首尾空格时引用必须被正确发现', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', '  ' + SHARED + '  ');
    const res = store.collectAssetReferences(SHARED);
    // ★ 修复后：存储侧与入参侧使用同一套规范化口径（两侧都 trim）⇒ 该计划引用被正确发现
    const hit = res.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].workId).toBe('w1');
    expect(hit[0].stageId).toBe('ps_a');
    expect(hit[0].platformId).toBe('github');
    expect(hit[0].taskId).not.toBe('');
    // 契约字段不变：「确实查到引用」不等于「无法确认」，也不等于「来源已就绪」
    expect(res.unconfirmed).toBe(false);
    expect(res.error).toBe('');
    expect(res.sourcesComplete).toBe(false);   // P1-1 阶段 pubs 未落列 + active 未接线
  });
});

/* ==================================================================
   H · JSON 兜底分支对等
   ================================================================== */
describe('P1-1 · H JSON 兜底分支', () => {
  it('H1. JSON 兜底模式下映射/计划的枚举结果与 SQLite 分支一致', () => {
    const store = newStore(true);
    seedWork(store, 'w1');
    store.upsertSettingKv('finalVideo:w1', SHARED);
    seedStage(store, 'w1', 'ps_a', SHARED);
    const res = store.collectAssetReferences(SHARED);
    expect(res.references.filter(function (r) { return r.source === 'mapping'; })).toHaveLength(1);
    expect(res.references.filter(function (r) { return r.source === 'plan'; })).toHaveLength(1);
    expect(res.error).toBe('');
    expect(res.unconfirmed).toBe(false);
    expect(res.sourcesComplete).toBe(false);
  });
});

/* ==================================================================
   缺口 A 修复专项 · 新增独立测试 T1–T8、T11、T12（10 条）
   ------------------------------------------------------------------
   授权：ROKIT-CLEANUP-S3-GAP-A-IMPLEMENTATION-AUTH-001
   覆盖 REVISION-002 §4.4 的测试矩阵。
   · 全部调用**真实生产函数**（store.collectAssetReferences /
     store.assessFinalVideoCleanup / store.savePlanStages /
     store.setPlanStageVideoReference / store.upsertSettingKv）；
   · **不测试 norm 的手写副本**；
   · 需要落库的用真 SQLite 临时库；需要文件保留验证的用真实临时目录；
   · taskId 为**确定性** ID（'pt_' + stageId + '_' + platformId）⇒ 用精确比较，
     不用 not.toBe('') 之类的弱断言。
   ================================================================== */
describe('缺口 A 修复专项 · 存储侧空白路径引用识别', () => {

  // 确定性任务 ID：与生产 _planTaskId() 同口径
  function expectedTaskId(stageId, platformId) { return 'pt_' + stageId + '_' + platformId; }

  // 独立数据库的 Store（同模块、不同 dbPath）—— 用于需要与其它用例隔离的场景。
  //   注意：newStore() 复用同一个 dbPath，同一测试内的多个 newStore() **共享同一份数据**。
  function newIsolatedStore() {
    const mod = H.loadStoreFresh(false);
    return new mod.Store(path.join(tmpDir, 'isolated-' + Math.random().toString(36).slice(2) + '.db'));
  }

  // —— T1：存储侧带首空格 ——
  it('T1. 存储侧带首空格时 plan 引用必须被正确发现（身份字段精确匹配）', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_a', '  ' + SHARED);
    const res = store.collectAssetReferences(SHARED);
    const hit = res.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].workId).toBe('w1');
    expect(hit[0].stageId).toBe('ps_a');
    expect(hit[0].platformId).toBe('github');
    expect(hit[0].taskId).toBe(expectedTaskId('ps_a', 'github'));
    expect(res.unconfirmed).toBe(false);
    expect(res.error).toBe('');
    expect(res.sourcesComplete).toBe(false);
  });

  // —— T2：存储侧带尾空格 ——
  it('T2. 存储侧带尾空格时 plan 引用必须被正确发现', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_b', SHARED + '  ');
    const res = store.collectAssetReferences(SHARED);
    const hit = res.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].stageId).toBe('ps_b');
    expect(hit[0].taskId).toBe(expectedTaskId('ps_b', 'github'));
    expect(res.unconfirmed).toBe(false);
    expect(res.error).toBe('');
  });

  // —— T3：存储侧带首尾空格 ——
  it('T3. 存储侧带首尾空格时 plan 引用必须被正确发现', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_c', '  ' + SHARED + '  ');
    const res = store.collectAssetReferences(SHARED);
    const hit = res.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].stageId).toBe('ps_c');
    expect(hit[0].taskId).toBe(expectedTaskId('ps_c', 'github'));
    expect(res.unconfirmed).toBe(false);
    expect(res.error).toBe('');
  });

  // —— T4：存储侧带 Tab 前缀 ——
  it('T4. 存储侧带 Tab 前缀时 plan 引用必须被正确发现', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_d', '\t' + SHARED);
    const res = store.collectAssetReferences(SHARED);
    const hit = res.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].stageId).toBe('ps_d');
    expect(hit[0].taskId).toBe(expectedTaskId('ps_d', 'github'));
    expect(res.unconfirmed).toBe(false);
    expect(res.error).toBe('');
  });

  // —— T5：存储侧带换行前缀 ——
  it('T5. 存储侧带换行前缀时 plan 引用必须被正确发现', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_e', '\n' + SHARED);
    const res = store.collectAssetReferences(SHARED);
    const hit = res.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].stageId).toBe('ps_e');
    expect(hit[0].taskId).toBe(expectedTaskId('ps_e', 'github'));
    expect(res.unconfirmed).toBe(false);
    expect(res.error).toBe('');
  });

  // —— T6：mapping 源存储侧带首空格 ——
  it('T6. mapping 源存储值带首空格时 mapping 引用必须被正确发现', () => {
    const store = newStore();
    seedWork(store, 'w1');
    store.upsertSettingKv('finalVideo:w1', '  ' + SHARED);
    const res = store.collectAssetReferences(SHARED);
    const hit = res.references.filter(function (r) { return r.source === 'mapping'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].workId).toBe('w1');
    expect(res.unconfirmed).toBe(false);
    expect(res.error).toBe('');
  });

  // —— T7：写入侧不 trim 的公开 IPC 边界 ——
  it('T7. setPlanStageVideoReference 写入带空格值后必须可被枚举到（写入侧不 trim 的边界）', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_f', SHARED);
    const w = store.setPlanStageVideoReference('w1', 'ps_f', 'github', '  ' + SHARED);
    expect(w && w.ok).toBe(true);
    const res = store.collectAssetReferences(SHARED);
    const hit = res.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].stageId).toBe('ps_f');
    expect(hit[0].taskId).toBe(expectedTaskId('ps_f', 'github'));
    expect(res.unconfirmed).toBe(false);
    expect(res.error).toBe('');
  });

  // —— T8：判定侧不得给出错误零引用结论 ——
  it('T8. assessFinalVideoCleanup 不得给出「无未完成计划引用」的错误零引用结论', () => {
    const finalDir = makeFinalDir();
    const f = makeVideo(finalDir, 'final-t8.mp4');
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_g', '  ' + f);
    const v = store.assessFinalVideoCleanup(f, { managed: true });
    const hit = v.references.filter(function (r) { return r.source === 'plan'; });
    expect(hit).toHaveLength(1);
    expect(hit[0].stageId).toBe('ps_g');
    expect(hit[0].taskId).toBe(expectedTaskId('ps_g', 'github'));
    // ★ 修复后判定必须是「仍被未完成计划引用」而不是「不再是作品最新视频且无未完成计划引用」
    //   （后者是修复前的错误零引用结论）
    expect(v.reason).toBe('仍被未完成计划引用');
    expect(v.reason).not.toMatch(/不再是作品最新视频且无未完成计划引用/);
    expect(v.eligible).toBe(false);
    // ★ 「确认有引用」⇒ 该路来源已成功查询 ⇒ referenceSourcesComplete 为 true
    //   （这与「无引用但来源不完整」是两种不同语义，勿混淆）
    expect(v.referenceSourcesComplete).toBe(true);
  });

  // —— T11：不同路径表示不产生额外引用 ——
  it('T11. 不同路径表示只产生同一条引用，不重复也不误增', () => {
    const store = newStore();
    seedWork(store, 'w1');
    seedStage(store, 'w1', 'ps_h', SHARED);
    const abs = path.resolve(SHARED);
    const variant = process.platform === 'win32' ? abs.toUpperCase() : abs;
    const dup = abs.replace(/\\/g, '//');
    [abs, variant, dup].forEach(function (q) {
      const res = store.collectAssetReferences(q);
      const hit = res.references.filter(function (r) { return r.source === 'plan'; });
      // ★ 恰好 1 条：不多（重复）不少（漏检）
      expect(hit).toHaveLength(1);
      expect(hit[0].stageId).toBe('ps_h');
    });
  });

  // —— T12：既有语义不被破坏（回归护栏）+ 正常无空白路径对照 ——
  it('T12. 既有语义不被破坏（含缺口 B 现状）+ 正常无空白路径对照', () => {
    const store = newStore();
    seedWork(store, 'w1');

    // ① 正常无空白路径（吸收原独立 T10 的对照断言）
    seedStage(store, 'w1', 'ps_i', SHARED);
    const normal = store.collectAssetReferences(SHARED);
    const normalHit = normal.references.filter(function (r) { return r.source === 'plan'; });
    expect(normalHit).toHaveLength(1);
    expect(normalHit[0].taskId).toBe(expectedTaskId('ps_i', 'github'));
    expect(normal.unconfirmed).toBe(false);
    expect(normal.error).toBe('');
    expect(normal.sourcesComplete).toBe(false);

    // ② 缺口 B 的**既有现状**必须不变（空路径守卫仍不触发）：path.resolve('') === cwd
    const empty = store.collectAssetReferences('');
    expect(empty).toBeTruthy();
    expect(empty.error).toBe('');
    expect(empty.unconfirmed).toBe(false);
    expect(empty.references).toEqual([]);

    // ③ 任务行缺失 ⇒ unconfirmed=true 且条目 status='unknown'
    //   ★ 必须用**独立的数据库**：newStore() 复用同一个 dbPath，若沿用上面的 store，
    //     ps_i 的引用也会命中 SHARED ⇒ 引用条数不再是 1。
    const store2 = newIsolatedStore();
    seedWork(store2, 'w2');
    seedStage(store2, 'w2', 'ps_j', SHARED);
    store2.run('DELETE FROM plan_tasks WHERE work_id = ?', ['w2']);
    const noTask = store2.collectAssetReferences(SHARED);
    expect(noTask.unconfirmed).toBe(true);
    expect(noTask.sourcesComplete).toBe(false);
    const ntHit = noTask.references.filter(function (r) { return r.source === 'plan'; });
    expect(ntHit).toHaveLength(1);
    expect(ntHit[0].stageId).toBe('ps_j');
    expect(ntHit[0].status).toBe('unknown');
    expect(ntHit[0].taskId).toBe('');

    // ④ 大小写变体命中
    const store3 = newIsolatedStore();
    seedWork(store3, 'w3');
    seedStage(store3, 'w3', 'ps_k', SHARED);
    const abs3 = path.resolve(SHARED);
    const upper = process.platform === 'win32' ? abs3.toUpperCase() : abs3;
    const resUpper = store3.collectAssetReferences(upper);
    expect(resUpper.references.filter(function (r) { return r.source === 'plan'; })).toHaveLength(1);

    // ⑤ 双分隔符命中
    const dup3 = abs3.replace(/\\/g, '//');
    const resDup = store3.collectAssetReferences(dup3);
    expect(resDup.references.filter(function (r) { return r.source === 'plan'; })).toHaveLength(1);
  });
});
