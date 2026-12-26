'use strict';

// Rokit · 手动清理（saved-videos/ + videos/）独立测试套件
//
// 隔离原则（与 tests/video-cache-cleanup.test.js 一致）：
//   · **一切**文件系统写入都在 os.tmpdir() 下的独立临时目录里；
//   · 绝不触碰真实 userData / 真实用户视频 / 真实数据库；
//   · 每个用例自建目录，afterEach 统一清理。
//
// 覆盖：任务书 T1 ~ T25 + 统计/不泄露路径/token 上限/打开文件夹作废/UI 取消不删等补充项。
// 依赖：electron/manual-video-cleanup.js（生产模块，直接 require）。
//   store 相关用例复用 tests/helpers/plan-store.js 的 loadStoreFresh（避免 better-sqlite3 ABI 坑）。

const fs = require('fs');
const os = require('os');
const path = require('path');

// vitest 全局（describe / it / expect / afterEach / afterAll）由 vitest 配置注入，
// 与 tests/video-cache-cleanup.test.js 的写法保持一致（CommonJS 下不可 require('vitest')）。
const {
  ROOT, loadStoreFresh, restoreDrivers, rmTmpDir
} = require('./helpers/plan-store');

const MOD = require('../electron/manual-video-cleanup');

const PATHS_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'paths.js'), 'utf8');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
const HTML_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

// ---------------------------------------------------------------- 隔离目录
const created = [];

function makeBase() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-manual-cleanup-'));
  created.push(base);
  return base;
}

function dirs() {
  const base = makeBase();
  const saved = path.join(base, 'saved-videos');
  const retained = path.join(base, 'videos');
  fs.mkdirSync(saved, { recursive: true });
  fs.mkdirSync(retained, { recursive: true });
  return { base: base, saved: saved, retained: retained };
}

function write(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

afterEach(() => {
  while (created.length) rmTmpDir(created.pop());
});

afterAll(() => { restoreDrivers(); });

// ---------------------------------------------------------------- 服务工厂
function makeSvc(opts) {
  const o = opts || {};
  const markers = o.markers || [];
  return MOD.createManualVideoCleanup({
    roots: { savedVideos: o.saved, retainedVideos: o.retained },
    listSavedVideoMarkers: o.listSavedVideoMarkers || function () { return markers; },
    assessReferences: o.assessReferences || function () { return { referenced: false, complete: true, error: '' }; },
    deleteMarker: o.deleteMarker || function () { return { ok: true }; },
    openPath: o.openPath || function () { return Promise.resolve(''); },
    fs: o.fs || fs,
    now: o.now
  });
}

function mkMarker(abs, st, over) {
  const s = st || fs.statSync(abs);
  return Object.assign({
    key: MOD.savedVideoMarkerKey(abs),
    path: path.resolve(abs),
    bytes: s.size,
    mtimeMs: Math.round(s.mtimeMs),
    corrupt: false
  }, over || {});
}

function groupOf(scan, group) {
  return (scan && scan.groups) ? scan.groups[group] : null;
}
function itemOf(group, name) {
  const items = (group && Array.isArray(group.items)) ? group.items : [];
  for (const it of items) if (it && it.name === name) return it;
  return null;
}
function statuses(result) {
  return (result.items || []).map(function (x) { return x.status; });
}

// ================================================================ A · 扫描与身份保护
describe('A · 扫描与身份保护（saved-videos/）', () => {
  it('T1 · 有标记且指纹一致 ⇒ 可清理并发放一次性 token', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'a.mp4'), 'AAAA');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f)] });
    const scan = svc.scan({});
    const g = groupOf(scan, 'savedVideos');
    expect(scan.ok).toBe(true);
    expect(g.totalCount).toBe(1);
    expect(g.eligibleCount).toBe(1);
    const it1 = itemOf(g, 'a.mp4');
    expect(it1.eligible).toBe(true);
    expect(it1.protected).toBe(false);
    expect(typeof it1.token).toBe('string');
    expect(it1.token.length).toBeGreaterThanOrEqual(16);
  });

  it('T2 · 无标记 ⇒ 受保护 no-marker，且**不发 token**', () => {
    const d = dirs();
    write(path.join(d.saved, 'b.mp4'), 'BBBB');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [] });
    const g = groupOf(svc.scan({}), 'savedVideos');
    const it2 = itemOf(g, 'b.mp4');
    expect(it2.eligible).toBe(false);
    expect(it2.reason).toBe('no-marker');
    expect(it2.token).toBe(null);
    expect(g.eligibleCount).toBe(0);
    expect(g.protectedCount).toBe(1);
  });

  it('T3 · 标记指纹不符（size / mtimeMs）⇒ marker-stale', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'c.mp4'), 'CCCC');
    const st = fs.statSync(f);
    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      markers: [mkMarker(f, { size: st.size + 999, mtimeMs: st.mtimeMs })]
    });
    const it3 = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'c.mp4');
    expect(it3.eligible).toBe(false);
    expect(it3.reason).toBe('marker-stale');
    expect(it3.token).toBe(null);
  });

  it('T4 · 标记内容损坏（非法 JSON / 路径为空）⇒ marker-corrupt', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'd.mp4'), 'DDDD');
    // 损坏标记：键存在（可按重算的键命中），但值解析失败 ⇒ path 为空
    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      markers: [{ key: MOD.savedVideoMarkerKey(f), path: '', bytes: null, mtimeMs: null, corrupt: true }]
    });
    const it4 = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'd.mp4');
    expect(it4.eligible).toBe(false);
    expect(it4.reason).toBe('marker-corrupt');
    expect(it4.token).toBe(null);
  });

  it('T5 · saved-videos/ 文件名非 .mp4 ⇒ name-not-allowed（即使有标记）', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'e.txt'), 'EEEE');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f)] });
    const it5 = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'e.txt');
    expect(it5.eligible).toBe(false);
    expect(it5.reason).toBe('name-not-allowed');
    expect(it5.token).toBe(null);
  });

  it('X1 · 标记来源不可用 ⇒ 整组禁止删除（fail-closed，绝不发 token）', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'f.mp4'), 'FFFF');
    const markers = [mkMarker(f)];
    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      listSavedVideoMarkers: function () { throw new Error('db-down'); },
      markers: markers
    });
    const g = groupOf(svc.scan({}), 'savedVideos');
    expect(g.blocked).toBe(true);
    expect(g.eligibleCount).toBe(0);
    const itx = itemOf(g, 'f.mp4');
    expect(itx.eligible).toBe(false);
    expect(itx.token).toBe(null);
    expect(g.ok).toBe(false);
  });

  it('X14 · 子目录等非普通文件不进入清单，永不删除（not-regular-file 保护）', () => {
    const d = dirs();
    const sub = path.join(d.saved, 'subdir');
    fs.mkdirSync(sub, { recursive: true });
    const inner = write(path.join(sub, 'inner.mp4'), 'INNER');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [] });
    const g = groupOf(svc.scan({}), 'savedVideos');
    expect(itemOf(g, 'subdir')).toBe(null);
    expect(g.totalCount).toBe(0);
    expect(g.eligibleCount).toBe(0);
    const r = svc.purge({ tokens: [] });
    expect(r.removedCount).toBe(0);
    expect(fs.existsSync(sub)).toBe(true);
    expect(fs.existsSync(inner)).toBe(true);
  });
});

// ================================================================ B · videos/ 身份保护
describe('B · 扫描与身份保护（videos/）', () => {
  it('T6 · 有同名 .meta.json sidecar ⇒ 可清理并发放 token', () => {
    const d = dirs();
    const name = 'a1b2c3d4e5f6.webm';
    const f = write(path.join(d.retained, name), 'WEBM');
    write(path.join(d.retained, name + '.meta.json'), JSON.stringify({ filePath: f }));
    const svc = makeSvc({ saved: d.saved, retained: d.retained });
    const g = groupOf(svc.scan({}), 'retainedVideos');
    const it6 = itemOf(g, name);
    expect(it6.eligible).toBe(true);
    expect(typeof it6.token).toBe('string');
    expect(g.sidecarCount).toBe(1);
  });

  it('T7 · 无 sidecar ⇒ 受保护 no-sidecar，不发 token', () => {
    const d = dirs();
    const name = 'b1b2c3d4e5f6.mp4';
    write(path.join(d.retained, name), 'MP4');
    const svc = makeSvc({ saved: d.saved, retained: d.retained });
    const it7 = itemOf(groupOf(svc.scan({}), 'retainedVideos'), name);
    expect(it7.eligible).toBe(false);
    expect(it7.reason).toBe('no-sidecar');
    expect(it7.token).toBe(null);
  });

  it('T8 · videos/ 文件名不在白名单 ⇒ name-not-allowed（即使有 sidecar）', () => {
    const d = dirs();
    const f = write(path.join(d.retained, 'nothex.mp4'), 'MP4');
    write(path.join(d.retained, 'nothex.mp4.meta.json'), JSON.stringify({ filePath: f }));
    const svc = makeSvc({ saved: d.saved, retained: d.retained });
    const it8 = itemOf(groupOf(svc.scan({}), 'retainedVideos'), 'nothex.mp4');
    expect(it8.eligible).toBe(false);
    expect(it8.reason).toBe('name-not-allowed');
    expect(it8.token).toBe(null);
  });

  it('X2 · sidecar 不作为独立条目进入清单；孤儿 sidecar 只统计不清理', () => {
    const d = dirs();
    const name = 'c1c2c3d4e5f6.webm';
    const f = write(path.join(d.retained, name), 'WEBM');
    write(path.join(d.retained, name + '.meta.json'), JSON.stringify({ filePath: f }));
    const orphan = write(path.join(d.retained, 'deadbeefdead.webm.meta.json'), '{}');
    const svc = makeSvc({ saved: d.saved, retained: d.retained });
    const g = groupOf(svc.scan({}), 'retainedVideos');
    expect(itemOf(g, name + '.meta.json')).toBe(null);
    expect(g.totalCount).toBe(1);
    expect(g.sidecarCount).toBe(2);
    expect(g.orphanSidecarCount).toBe(1);
    // 扫描与清理都不触碰孤儿 sidecar
    const tok = itemOf(g, name).token;
    svc.purge({ tokens: [tok] });
    expect(fs.existsSync(orphan)).toBe(true);
  });
});

// ================================================================ C · 引用保护 / fail-closed
describe('C · 引用保护与 fail-closed（D-23）', () => {
  it('T11 · 被引用 ⇒ 受保护 referenced，不发 token；文件保持存在', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'ref.mp4'), 'REFE');
    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      markers: [mkMarker(f)],
      assessReferences: function () { return { referenced: true, complete: true }; }
    });
    const g = groupOf(svc.scan({}), 'savedVideos');
    const it11 = itemOf(g, 'ref.mp4');
    expect(it11.eligible).toBe(false);
    expect(it11.reason).toBe('referenced');
    expect(it11.token).toBe(null);
    // 没有任何 token ⇒ 渲染层无法提交删除
    const r = svc.purge({ tokens: [] });
    expect(r.removedCount).toBe(0);
    expect(fs.existsSync(f)).toBe(true);
  });

  it('T11b · 删除前重新查询引用：扫描时无引用、删除时有引用 ⇒ skipped referenced，文件仍存在', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'ref2.mp4'), 'REFE2');
    let phase = 'scan';
    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      markers: [mkMarker(f)],
      assessReferences: function () {
        return phase === 'scan'
          ? { referenced: false, complete: true }
          : { referenced: true, complete: true };
      }
    });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'ref2.mp4').token;
    expect(typeof tok).toBe('string');
    phase = 'purge';
    const r = svc.purge({ tokens: [tok] });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('referenced');
    expect(fs.existsSync(f)).toBe(true);
  });

  it('T12 · 引用查询抛错 ⇒ 扫描不崩溃，受保护 reference-check-failed，文件仍存在', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'err.mp4'), 'ERRE');
    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      markers: [mkMarker(f)],
      assessReferences: function () { throw new Error('boom'); }
    });
    let scan = null;
    expect(function () { scan = svc.scan({}); }).not.toThrow();
    const it12 = itemOf(groupOf(scan, 'savedVideos'), 'err.mp4');
    expect(it12.eligible).toBe(false);
    expect(it12.reason).toBe('reference-check-failed');
    expect(it12.token).toBe(null);
    expect(fs.existsSync(f)).toBe(true);
  });

  it('T12b · 引用查询返回 error 非空 ⇒ 同样受保护（绝不当作「无引用」放行）', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'err2.mp4'), 'ERRE2');
    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      markers: [mkMarker(f)],
      assessReferences: function () { return { referenced: false, complete: false, error: 'pubs-unavailable' }; }
    });
    const itx = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'err2.mp4');
    expect(itx.eligible).toBe(false);
    expect(itx.reason).toBe('reference-check-failed');
    expect(itx.token).toBe(null);
  });

  it('T12c · 引用检查器缺失 ⇒ 全部受保护（reference-check-failed）', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'noassess.mp4'), 'NA');
    const svc = MOD.createManualVideoCleanup({
      roots: { savedVideos: d.saved, retainedVideos: d.retained },
      listSavedVideoMarkers: function () { return [mkMarker(f)]; },
      deleteMarker: function () { return { ok: true }; },
      openPath: function () { return Promise.resolve(''); }
    });
    const itx = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'noassess.mp4');
    expect(itx.eligible).toBe(false);
    expect(itx.reason).toBe('reference-check-failed');
  });

  it('T22 · 目录读取抛错 ⇒ 该组 error 非空 / ok:false，绝不伪装成空目录', () => {
    const d = dirs();
    write(path.join(d.saved, 'x.mp4'), 'XXXX');
    const spy = Object.create(fs);
    spy.readdirSync = function (p, opt) {
      if (String(p) === d.saved) {
        const e = new Error('EACCES: permission denied');
        e.code = 'EACCES';
        throw e;
      }
      return fs.readdirSync(p, opt);
    };
    const svc = makeSvc({ saved: d.saved, retained: d.retained, fs: spy });
    const scan = svc.scan({});
    const g = groupOf(scan, 'savedVideos');
    expect(g.ok).toBe(false);
    expect(typeof g.error).toBe('string');
    expect(g.error.length).toBeGreaterThan(0);
    expect(scan.ok).toBe(false);
    expect(g.items.length).toBe(0);
    expect(g.eligibleCount).toBe(0);
    // 错误码里不得泄露绝对路径
    expect(g.error.indexOf(d.base)).toBe(-1);
  });

  it('T22b · 目录不存在 ⇒ 按空处理（exists:false / totalCount:0 / 无 error）', () => {
    const base = makeBase();
    const svc = makeSvc({
      saved: path.join(base, 'no-such-saved'),
      retained: path.join(base, 'no-such-retained')
    });
    const scan = svc.scan({});
    const g = groupOf(scan, 'savedVideos');
    expect(g.exists).toBe(false);
    expect(g.totalCount).toBe(0);
    expect(g.error).toBe('');
    expect(scan.ok).toBe(true);
  });
});

// ================================================================ D · 路径与身份复核
describe('D · 路径保护与扫描后身份复核', () => {
  it('T13 · 扫描后文件被改动 ⇒ skipped changed-since-scan，文件仍存在', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'chg.mp4'), 'ORIGINAL');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f)] });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'chg.mp4').token;
    fs.writeFileSync(f, 'MODIFIED CONTENT LONGER');
    const r = svc.purge({ tokens: [tok] });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('changed-since-scan');
    expect(fs.existsSync(f)).toBe(true);
  });

  it('T14 · token 被篡改为根目录外的路径 ⇒ 拒绝 path-escape，根外文件仍存在', () => {
    const d = dirs();
    const inside = write(path.join(d.saved, 'in.mp4'), 'INSIDE');
    const outside = write(path.join(d.base, 'outside.mp4'), 'OUTSIDE-FILE');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(inside)] });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'in.mp4').token;
    // 白盒：模拟「token 指向根外文件」的越权场景
    const snap = svc._tokens.get(tok);
    snap.absPath = outside;
    const r = svc.purge({ tokens: [tok] });
    expect(r.removedCount).toBe(0);
    expect(r.items[0].status).toBe('skipped');
    expect(r.items[0].reason).toBe('path-escape');
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.existsSync(inside)).toBe(true);
  });

  it('T14b · token 的文件名被篡改 ⇒ 拒绝 name-mismatch，文件仍存在', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'nm.mp4'), 'NM');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f)] });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'nm.mp4').token;
    svc._tokens.get(tok).name = 'other.mp4';
    const r = svc.purge({ tokens: [tok] });
    expect(r.removedCount).toBe(0);
    expect(r.items[0].reason).toBe('name-mismatch');
    expect(fs.existsSync(f)).toBe(true);
  });

  it('T15 · 根内符号链接（指向根外）⇒ 受保护 symlink，外部文件仍存在', () => {
    const d = dirs();
    const outside = write(path.join(d.base, 'target.mp4'), 'EXTERNAL-TARGET');
    const link = path.join(d.saved, 'link.mp4');
    try {
      fs.symlinkSync(outside, link, 'file');
    } catch (e) {
      // 个别环境不允许创建符号链接：跳过本断言（保守，不放宽任何保护）
      return;
    }
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(outside)] });
    const g = groupOf(svc.scan({}), 'savedVideos');
    const it15 = itemOf(g, 'link.mp4');
    expect(it15.eligible).toBe(false);
    expect(it15.reason).toBe('symlink');
    expect(it15.token).toBe(null);
    const r = svc.purge({ tokens: [] });
    expect(r.removedCount).toBe(0);
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
  });
});

// ================================================================ E · 删除执行与统计
describe('E · 删除执行、失败如实反馈与统计准确性', () => {
  it('T9 · 排除目录零误删：work-videos/ 与 temp/videos/{recorder,final} 的文件清理后仍存在', () => {
    const d = dirs();
    const work = write(path.join(d.base, 'work-videos', 'w.mp4'), 'WORK');
    const rec = write(path.join(d.base, 'temp', 'videos', 'recorder', 'r.webm'), 'REC');
    const fin = write(path.join(d.base, 'temp', 'videos', 'final', 'final-x.mp4'), 'FIN');
    const target = write(path.join(d.saved, 'ok.mp4'), 'OK');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(target)] });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'ok.mp4').token;
    const r = svc.purge({ tokens: [tok] });
    expect(r.removedCount).toBe(1);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.existsSync(work)).toBe(true);
    expect(fs.existsSync(rec)).toBe(true);
    expect(fs.existsSync(fin)).toBe(true);
  });

  it('T10 · unlinked-videos/ 不存在于 paths.RELATIVE_DIRS（源码断言）', () => {
    expect(PATHS_SRC.indexOf('unlinked-videos')).toBe(-1);
    expect(PATHS_SRC).toMatch(/savedVideos\s*:/);
    expect(PATHS_SRC).toMatch(/videos\s*:/);
  });

  it('T16 · 标记删除抛错 ⇒ failedCount=1 / status=failed / reason=marker-delete-failed', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'mkfail.mp4'), 'MKFAIL');
    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      markers: [mkMarker(f)],
      deleteMarker: function () { throw new Error('db-down'); }
    });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'mkfail.mp4').token;
    const r = svc.purge({ tokens: [tok] });
    expect(r.failedCount).toBe(1);
    const failed = (r.items || []).filter(function (x) { return x.status === 'failed'; });
    expect(failed.length).toBe(1);
    expect(failed[0].reason).toBe('marker-delete-failed');
    expect(String(failed[0].detail || '').length).toBeGreaterThan(0);
    // 文件确实已删除，但标记残留 ⇒ 绝不能整体当作成功
    expect(fs.existsSync(f)).toBe(false);
  });

  it('T18 · 部分删除失败（unlink 抛错）⇒ 成功与失败分开计，失败项有原因', () => {
    const d = dirs();
    const f1 = write(path.join(d.saved, 'p1.mp4'), 'P1');
    const f2 = write(path.join(d.saved, 'p2.mp4'), 'P2');
    const spy = Object.create(fs);
    spy.unlinkSync = function (p) {
      if (String(p).indexOf('p2.mp4') >= 0) {
        const e = new Error('EPERM');
        e.code = 'EPERM';
        throw e;
      }
      return fs.unlinkSync(p);
    };
    const svc = makeSvc({
      saved: d.saved, retained: d.retained, fs: spy,
      markers: [mkMarker(f1), mkMarker(f2)]
    });
    const g = groupOf(svc.scan({}), 'savedVideos');
    const t1 = itemOf(g, 'p1.mp4').token;
    const t2 = itemOf(g, 'p2.mp4').token;
    const r = svc.purge({ tokens: [t1, t2] });
    expect(r.removedCount).toBe(1);
    expect(r.failedCount).toBe(1);
    expect(r.skippedCount).toBe(0);
    expect(fs.existsSync(f1)).toBe(false);
    expect(fs.existsSync(f2)).toBe(true);
    const failed = (r.items || []).filter(function (x) { return x.status === 'failed'; });
    expect(failed[0].reason).toBe('delete-failed');
    expect(failed[0].name).toBe('p2.mp4');
  });

  it('T19 · removedCount / skippedCount / failedCount / bytesFreed 与磁盘实际一致', () => {
    const d = dirs();
    const f1 = write(path.join(d.saved, 'n1.mp4'), '0123456789');   // 10 字节
    const f2 = write(path.join(d.saved, 'n2.mp4'), '01234');        // 5 字节
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f1), mkMarker(f2)] });
    const g = groupOf(svc.scan({}), 'savedVideos');
    expect(g.totalCount).toBe(2);
    expect(g.totalBytes).toBe(15);
    expect(g.eligibleCount).toBe(2);
    expect(g.eligibleBytes).toBe(15);
    expect(g.protectedCount).toBe(0);
    const t1 = itemOf(g, 'n1.mp4').token;
    const r = svc.purge({ tokens: [t1] });
    expect(r.removedCount).toBe(1);
    expect(r.skippedCount).toBe(0);
    expect(r.failedCount).toBe(0);
    expect(r.bytesFreed).toBe(10);
    expect(fs.existsSync(f1)).toBe(false);
    expect(fs.existsSync(f2)).toBe(true);
    expect(fs.statSync(f2).size).toBe(5);
    // 删除后重新扫描：统计与磁盘一致（只剩 5 字节，且标记已同步清除）
    const g2 = groupOf(svc.scan({}), 'savedVideos');
    expect(g2.totalCount).toBe(1);
    expect(g2.totalBytes).toBe(5);
  });

  it('T20 · token 一次性：第二次提交被拒，文件只删一次', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'once.mp4'), 'ONCE');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f)] });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'once.mp4').token;
    const r1 = svc.purge({ tokens: [tok] });
    const r2 = svc.purge({ tokens: [tok] });
    expect(r1.removedCount).toBe(1);
    expect(r2.removedCount).toBe(0);
    expect(r2.skippedCount).toBe(1);
    expect(r2.items[0].reason).toBe('invalid-or-expired-token');
    expect(fs.existsSync(f)).toBe(false);
  });

  it('T21 · token 过期（TTL 10 分钟）⇒ skipped token-expired，文件仍存在', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'ttl.mp4'), 'TTL');
    let clock = Date.now();
    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      markers: [mkMarker(f)],
      now: function () { return clock; }
    });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'ttl.mp4').token;
    clock += MOD.TOKEN_TTL_MS + 1;
    const r = svc.purge({ tokens: [tok] });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('token-expired');
    expect(fs.existsSync(f)).toBe(true);
  });

  it('T23 · 删除 saved-videos/ 文件后，对应 savedVideo: 标记被同步删除（真实 store）', () => {
    const d = dirs();
    const { Store } = loadStoreFresh(true);   // 屏蔽两个驱动 ⇒ JSON 兜底（生产真实分支）
    const store = new Store(path.join(d.base, 'rokit-manual-test.db'));
    const f = write(path.join(d.saved, 'mk.mp4'), 'MARKER');
    const mk = store.markSavedVideo(f, fs.statSync(f));
    expect(mk.ok).toBe(true);
    expect(store.listSavedVideoMarkers().length).toBe(1);

    const svc = makeSvc({
      saved: d.saved, retained: d.retained,
      listSavedVideoMarkers: function () { return store.listSavedVideoMarkers(); },
      deleteMarker: function (key) { return store.deleteSavedVideoMarkerByKey(key); }
    });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'mk.mp4').token;
    expect(typeof tok).toBe('string');
    const r = svc.purge({ tokens: [tok] });
    expect(r.removedCount).toBe(1);
    expect(r.failedCount).toBe(0);
    expect(fs.existsSync(f)).toBe(false);
    expect(store.getSettingKv(mk.key) == null).toBe(true);   // JSON 兜底分支下为 undefined
    expect(store.listSavedVideoMarkers().length).toBe(0);
    restoreDrivers();
  });

  it('T24 · videos/ 删除主视频 ⇒ 同名 sidecar 一并删除（removedCount 只计主目标）', () => {
    const d = dirs();
    const name = '12345678abcd.webm';
    const f = write(path.join(d.retained, name), 'WEBMBODY');
    const sc = write(path.join(d.retained, name + '.meta.json'), JSON.stringify({ filePath: f }));
    const svc = makeSvc({ saved: d.saved, retained: d.retained });
    const tok = itemOf(groupOf(svc.scan({}), 'retainedVideos'), name).token;
    const expectBytes = fs.statSync(f).size + fs.statSync(sc).size;
    const r = svc.purge({ tokens: [tok] });
    expect(r.removedCount).toBe(1);
    expect(r.failedCount).toBe(0);
    expect(fs.existsSync(f)).toBe(false);
    expect(fs.existsSync(sc)).toBe(false);
    expect(r.bytesFreed).toBe(expectBytes);
  });

  it('T25 · sidecar 删除失败 ⇒ status=failed + detail 说明主视频已删、sidecar 残留；不得报成功', () => {
    const d = dirs();
    const name = '23456789abcd.webm';
    const f = write(path.join(d.retained, name), 'WEBMBODY');
    const sc = write(path.join(d.retained, name + '.meta.json'), JSON.stringify({ filePath: f }));
    const spy = Object.create(fs);
    spy.unlinkSync = function (p) {
      if (String(p).indexOf('.meta.json') >= 0) {
        const e = new Error('EPERM');
        e.code = 'EPERM';
        throw e;
      }
      return fs.unlinkSync(p);
    };
    const svc = makeSvc({ saved: d.saved, retained: d.retained, fs: spy });
    const tok = itemOf(groupOf(svc.scan({}), 'retainedVideos'), name).token;
    const r = svc.purge({ tokens: [tok] });
    expect(r.failedCount).toBe(1);
    expect(r.removedCount).toBe(0);       // ★ 绝不能把这条报成成功
    const failed = (r.items || []).filter(function (x) { return x.status === 'failed'; });
    expect(failed.length).toBe(1);
    expect(failed[0].reason).toBe('sidecar-delete-failed');
    expect(String(failed[0].detail)).toMatch(/主视频已删除/);
    expect(String(failed[0].detail)).toMatch(/sidecar 残留/);
    expect(fs.existsSync(f)).toBe(false);
    expect(fs.existsSync(sc)).toBe(true);
    // 主视频确实已从磁盘删除 ⇒ bytesFreed 如实反映
    expect(r.bytesFreed).toBeGreaterThan(0);
  });
});

// ================================================================ F · token / 打开文件夹 / 不泄露路径
describe('F · token 边界、打开文件夹与信息不泄露', () => {
  it('X3 · 单批 token 超上限（600）⇒ 拒绝 too-many-tokens，且不删除任何文件', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'cap.mp4'), 'CAP');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f)] });
    const many = [];
    for (let i = 0; i < 600; i++) many.push('deadbeef' + i);
    const r = svc.purge({ tokens: many });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('too-many-tokens');
    expect(r.removedCount).toBe(0);
    expect(fs.existsSync(f)).toBe(true);
    expect(MOD.MAX_PURGE_TOKENS).toBe(500);
  });

  it('X4 · 未知 token ⇒ ok:true / skipped / invalid-or-expired-token', () => {
    const d = dirs();
    const svc = makeSvc({ saved: d.saved, retained: d.retained });
    const r = svc.purge({ tokens: ['not-a-real-token'] });
    expect(r.ok).toBe(true);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('invalid-or-expired-token');
  });

  it('X5 · 打开文件夹 ⇒ 该组本批 token 全部作废，必须重新扫描', async () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'folder.mp4'), 'FOLDER');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f)] });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'folder.mp4').token;
    const r = await svc.openFolder('savedVideos');
    expect(r.ok).toBe(true);
    expect(r.invalidatedTokens).toBeGreaterThanOrEqual(1);
    const p = svc.purge({ tokens: [tok] });
    expect(p.removedCount).toBe(0);
    expect(p.items[0].reason).toBe('invalid-or-expired-token');
    expect(fs.existsSync(f)).toBe(true);
  });

  it('X6 · openFolder 非白名单分组 ⇒ invalid-group；openPath 失败 ⇒ open-failed', async () => {
    const d = dirs();
    const svc = makeSvc({ saved: d.saved, retained: d.retained });
    const bad = await svc.openFolder('workVideos');
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('invalid-group');

    const svc2 = makeSvc({
      saved: d.saved, retained: d.retained,
      openPath: function () { return Promise.resolve('Failed to open'); }
    });
    const failed = await svc2.openFolder('retainedVideos');
    expect(failed.ok).toBe(false);
    expect(failed.error).toBe('open-failed');
  });

  it('X7 · store 标记 API：写入 / 枚举 / 损坏值 / 按键删除（真实 store）', () => {
    const d = dirs();
    const { Store } = loadStoreFresh(true);
    const store = new Store(path.join(d.base, 'rokit-marker-test.db'));
    const f = write(path.join(d.saved, 'm.mp4'), 'MARK');
    const st = fs.statSync(f);

    const mk = store.markSavedVideo(f, st);
    expect(mk.ok).toBe(true);
    expect(mk.key.indexOf('savedVideo:')).toBe(0);
    // 与清理模块的键口径必须完全一致
    expect(mk.key).toBe(MOD.savedVideoMarkerKey(f));

    let list = store.listSavedVideoMarkers();
    expect(list.length).toBe(1);
    expect(list[0].bytes).toBe(st.size);
    expect(list[0].mtimeMs).toBe(Math.round(st.mtimeMs));
    expect(list[0].path).toBe(path.resolve(f));

    // 损坏值（非法 JSON）⇒ path 为空，调用方必须按「标记损坏」处理
    store.upsertSettingKv(mk.key, '{not-json');
    list = store.listSavedVideoMarkers();
    expect(list.length).toBe(1);
    expect(list[0].path).toBe('');
    expect(list[0].bytes).toBe(null);

    // 非 savedVideo: 前缀的键不允许走本删除入口
    expect(store.deleteSavedVideoMarkerByKey('finalVideo:x').ok).toBe(false);
    expect(store.deleteSavedVideoMarkerByKey(mk.key).ok).toBe(true);
    expect(store.listSavedVideoMarkers().length).toBe(0);
    restoreDrivers();
  });

  it('X11 · 扫描结果绝不泄露绝对路径（root=null；序列化后不含临时目录前缀）', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'leak.mp4'), 'LEAK');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f)] });
    const scan = svc.scan({});
    const g = groupOf(scan, 'savedVideos');
    expect(g.root).toBe(null);
    expect(groupOf(scan, 'retainedVideos').root).toBe(null);
    const json = JSON.stringify(scan);
    expect(json.indexOf(d.base)).toBe(-1);
    expect(json.indexOf(d.saved)).toBe(-1);
  });

  it('X12 · 重新扫描 ⇒ 旧批次 token 全部作废', () => {
    const d = dirs();
    const f = write(path.join(d.saved, 'rescan.mp4'), 'RESCAN');
    const svc = makeSvc({ saved: d.saved, retained: d.retained, markers: [mkMarker(f)] });
    const tok = itemOf(groupOf(svc.scan({}), 'savedVideos'), 'rescan.mp4').token;
    svc.scan({});   // 第二次扫描
    const r = svc.purge({ tokens: [tok] });
    expect(r.removedCount).toBe(0);
    expect(r.items[0].reason).toBe('invalid-or-expired-token');
    expect(fs.existsSync(f)).toBe(true);
  });
});

// ================================================================ G · IPC / preload / UI
// ★ 合并后只剩一个「视频缓存管理」分区（cfg-sec-cache），UI 脚本块标记随之统一。
//   原「手动清理（设置页 · 第八分区）」标记已随该分区整体从 index.html 删除。
const UI_START = '/* ===== 视频缓存管理（设置页 · 第七分区）=====';
const UI_END = '/* ===== 视频缓存管理 END ===== */';
const UI_BLOCK = (function () {
  const i = HTML_SRC.indexOf(UI_START);
  const j = HTML_SRC.indexOf(UI_END);
  if (i < 0 || j < 0 || j <= i) throw new Error('未找到「视频缓存管理」UI 脚本块');
  return HTML_SRC.slice(i, j);
})();

/** jsdom-free 极简 DOM stub（仅覆盖 UI 块实际用到的 API） */
function makeUiDom() {
  const els = new Map();
  function mk(tag) {
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      children: [],
      style: {},
      type: '',
      checked: false,
      onchange: null,
      _text: '',
      get firstChild() { return this.children.length ? this.children[0] : null; },
      appendChild(c) { this.children.push(c); return c; },
      removeChild(c) {
        const i = this.children.indexOf(c);
        if (i >= 0) this.children.splice(i, 1);
        return c;
      },
      set textContent(v) { this._text = (v == null ? '' : String(v)); this.children.length = 0; },
      get textContent() { return this._text; },
      setAttribute() {},
      getAttribute() { return ''; }
    };
    return el;
  }
  const document = {
    getElementById(id) {
      if (!els.has(id)) els.set(id, mk('div'));
      return els.get(id);
    },
    createElement(tag) { return mk(tag); }
  };
  return { els: els, document: document };
}

function makeUi(api) {
  const dom = makeUiDom();
  const win = { api: api };
  const runner = new Function('window', 'document', UI_BLOCK + '\n');
  runner(win, dom.document);
  return { win: win, dom: dom };
}

function fakeScan(count) {
  const items = [];
  for (let i = 0; i < count; i++) {
    items.push({
      name: 'f' + String(i).padStart(3, '0') + '.mp4',
      group: 'savedVideos',
      size: 10,
      mtimeMs: 1,
      eligible: true,
      protected: false,
      reason: '',
      token: 'tok' + i
    });
  }
  return {
    ok: true,
    scannedAt: 1,
    groups: {
      savedVideos: {
        group: 'savedVideos', ok: true, root: null, exists: true, blocked: false, blockedReason: '', error: '',
        totalCount: count, totalBytes: count * 10,
        eligibleCount: count, eligibleBytes: count * 10,
        protectedCount: 0, protectedBytes: 0,
        sidecarCount: 0, orphanSidecarCount: 0, items: items
      },
      retainedVideos: {
        group: 'retainedVideos', ok: true, root: null, exists: true, blocked: false, blockedReason: '', error: '',
        totalCount: 0, totalBytes: 0, eligibleCount: 0, eligibleBytes: 0,
        protectedCount: 0, protectedBytes: 0,
        sidecarCount: 0, orphanSidecarCount: 0, items: []
      }
    }
  };
}

describe('G · IPC / preload 窄接口与 UI 行为', () => {
  it('X8 · IPC / preload 窄接口：purge 只接受 tokens，preload 不透传 dryRun', () => {
    expect(MAIN_SRC).toMatch(/manual-cleanup:scan/);
    expect(MAIN_SRC).toMatch(/manual-cleanup:open-folder/);
    expect(MAIN_SRC).toMatch(/manual-cleanup:purge/);
    const i = MAIN_SRC.indexOf('manual-cleanup:purge');
    const block = MAIN_SRC.slice(i, i + 2200);
    expect(block).toMatch(/tokens/);
    expect(block).not.toMatch(/filePath\s*[,)]/);

    expect(PRELOAD_SRC).toMatch(/manualCleanupScan/);
    expect(PRELOAD_SRC).toMatch(/manualCleanupOpenFolder/);
    expect(PRELOAD_SRC).toMatch(/manualCleanupPurge/);
    const purgeLine = PRELOAD_SRC.split('\n').filter(function (l) { return l.indexOf('manualCleanupPurge') >= 0; })[0];
    expect(purgeLine).toMatch(/manual-cleanup:purge/);
    expect(purgeLine).not.toMatch(/dryRun/);
  });

  it('X9 · UI：唯一分区 / 2 个打开文件夹按钮 / 1 个清理按钮 / 确认框 / 结果区存在，且区块内绝不出现 innerHTML 赋值', () => {
    ['cfg-sec-cache', 'cfgCacheOpenRetained', 'cfgCacheOpenSaved', 'cfgCacheCleanAllBtn',
      'cfgCacheConfirm', 'cfgCacheConfirmText', 'cfgCacheConfirmOkBtn', 'cfgCacheConfirmCancelBtn',
      'cfgCacheProgress', 'cfgCacheResult', 'cfgCacheScanStatus',
      'cfgCacheSavedStat', 'cfgCacheSavedReasons', 'cfgCacheRetainedStat', 'cfgCacheRetainedReasons'
    ].forEach(function (id) {
      expect(HTML_SRC).toContain('id="' + id + '"');
    });
    // ★ 两个打开文件夹按钮分别绑定两个真实目录分组（videos/ 与 saved-videos/）
    expect(HTML_SRC).toContain("cfgVideoOpenFolder('retainedVideos')");
    expect(HTML_SRC).toContain("cfgVideoOpenFolder('savedVideos')");
    // ★ 旧「手动清理」分区与旧 cfgManual 前缀必须被彻底删除（不是隐藏、不是注释保留）
    expect(HTML_SRC.indexOf('cfg-sec-manual-cleanup')).toBe(-1);
    expect(HTML_SRC.indexOf('cfgManual')).toBe(-1);
    // ★ 不可信文本一律走 textContent：UI 脚本块与分区 HTML 内绝不出现 innerHTML 赋值
    expect(UI_BLOCK.indexOf('.innerHTML')).toBe(-1);
    const i = HTML_SRC.indexOf('id="cfg-sec-cache"');
    const j = HTML_SRC.indexOf('id="cfgCacheResult"');
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    expect(HTML_SRC.slice(i, j).indexOf('.innerHTML')).toBe(-1);
  });

  it('T17 · 用户取消确认 ⇒ purge **绝不被调用**（真实执行 UI 块）', async () => {
    const calls = [];
    const api = {
      manualCleanupScan: async function () { return fakeScan(2); },
      manualCleanupOpenFolder: async function () { return { ok: true }; },
      manualCleanupPurge: async function (tokens) {
        calls.push(tokens.slice());
        return { ok: true, removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0, items: [] };
      }
    };
    const ui = makeUi(api);
    await ui.win.cfgVideoCacheScan();

    // ★ 合并后不再逐文件勾选：唯一清理入口一次性收集本次扫描的全部可清理项
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(ui.dom.els.get('cfgCacheConfirm').style.display).toBe('block');
    const confirmText = ui.dom.els.get('cfgCacheConfirmText').textContent;
    expect(confirmText).toMatch(/文件数量：2 个/);
    expect(confirmText).toContain('保存的成品（saved-videos/）');
    expect(confirmText).toContain('保留的录屏（videos/）');

    expect(ui.win.cfgVideoConfirmCancel()).toBe(false);
    expect(calls.length).toBe(0);
    expect(ui.dom.els.get('cfgCacheConfirm').style.display).toBe('none');

    // 取消后确认快照已失效：即使再点「确认清理」也不提交
    expect(await ui.win.cfgVideoConfirmOk()).toBe(false);
    expect(calls.length).toBe(0);
  });

  it('X10 · 确认清理 ⇒ 提交本次扫描的全部可清理 token，且每批 ≤ 100，逐批更新进度', async () => {
    const calls = [];
    const api = {
      manualCleanupScan: async function () { return fakeScan(250); },
      manualCleanupOpenFolder: async function () { return { ok: true }; },
      manualCleanupPurge: async function (tokens) {
        calls.push(tokens.slice());
        return {
          ok: true,
          removedCount: tokens.length, skippedCount: 0, failedCount: 0,
          bytesFreed: tokens.length * 10,
          items: tokens.map(function (t) { return { token: t, name: t, group: 'savedVideos', status: 'removed', reason: '', bytes: 10, detail: '' }; })
        };
      }
    };
    const ui = makeUi(api);
    await ui.win.cfgVideoCacheScan();

    // ★ 唯一清理入口一次性收集全部 250 个可清理项（不再逐文件勾选）
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(ui.dom.els.get('cfgCacheConfirmText').textContent).toMatch(/文件数量：250 个/);
    await ui.win.cfgVideoConfirmOk();

    expect(calls.length).toBe(3);                       // 100 + 100 + 50
    calls.forEach(function (c) { expect(c.length).toBeLessThanOrEqual(100); });
    const flat = [].concat.apply([], calls);
    expect(flat.length).toBe(250);
    expect(new Set(flat).size).toBe(250);
    expect(ui.dom.els.get('cfgCacheProgress').textContent).toMatch(/已处理 250 \/ 250/);
    expect(ui.dom.els.get('cfgCacheResult').textContent).toMatch(/成功 250 个/);
  });

  it('X13 · 扫描失败 ⇒ UI 明确报错，绝不显示成空目录；失败项逐条列出', async () => {
    const api = {
      manualCleanupScan: async function () { return { ok: false, error: 'EACCES', groups: null }; },
      manualCleanupOpenFolder: async function () { return { ok: true }; },
      manualCleanupPurge: async function () { return { ok: true, removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0, items: [] }; }
    };
    const ui = makeUi(api);
    const r = await ui.win.cfgVideoCacheScan();
    expect(r).toBe(null);
    expect(ui.dom.els.get('cfgCacheScanStatus').textContent).toMatch(/扫描失败/);
    expect(ui.dom.els.get('cfgCacheResult').textContent).toMatch(/扫描失败/);
    expect(ui.dom.els.get('cfgCacheResult').textContent).toContain('EACCES');
    expect(ui.dom.els.get('cfgCacheSavedStat').textContent).toMatch(/尚未扫描/);
    expect(ui.dom.els.get('cfgCacheRetainedStat').textContent).toMatch(/尚未扫描/);

    // 失败项必须逐条列出（文件名 + 原因），不得只显示成功数
    const api2 = {
      manualCleanupScan: async function () { return fakeScan(1); },
      manualCleanupOpenFolder: async function () { return { ok: true }; },
      manualCleanupPurge: async function (tokens) {
        return {
          ok: true, removedCount: 0, skippedCount: 0, failedCount: 1, bytesFreed: 0,
          items: [{ token: tokens[0], name: 'f000.mp4', group: 'savedVideos', status: 'failed', reason: 'delete-failed', bytes: 0, detail: 'EPERM' }]
        };
      }
    };
    const ui2 = makeUi(api2);
    await ui2.win.cfgVideoCacheScan();
    expect(ui2.win.cfgVideoCleanAskConfirm()).toBe(true);
    await ui2.win.cfgVideoConfirmOk();
    const text = ui2.dom.els.get('cfgCacheResult').textContent;
    expect(text).toMatch(/失败 1 个/);
    expect(text).toMatch(/f000\.mp4/);
    expect(text).toMatch(/delete-failed/);
  });
});
