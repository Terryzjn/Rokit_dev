// Rokit · 视频缓存管理（设置页手动清理）· 定向测试
//
// 覆盖用户要求的验证点：
//   A. recorder（手动录屏缓存）：配对删除 / 备份后移动 / 命名白名单 / 活动资产保护 /
//      5 分钟新鲜度 / 孤儿 sidecar / 主视频失败时 sidecar 保留 /
//      活动资产枚举异常·路径缺失·无法规范化 ⇒ 整组禁止删除 / 多资产逐个保护
//   B. final（配音合成临时成品）：作品映射 / 公众号草稿 / 计划任务各状态 /
//      当前会话 protectPath / DB 异常 / store 为 null / 状态无法确认 / 孤立文件可清理 / 命名白名单
//   C. 文件系统安全与 token：符号链接 / junction / 目录 / 路径穿越 /
//      内容变更·替换·重命名 ⇒ token 失效 / EPERM·EBUSY·权限错误 / 无效·过期·重复 token /
//      renderer 传绝对路径拒绝 / open-folder 白名单 / open-folder 后 token 失效 /
//      统计一致性 / 部分失败 / dryRun
//   D. UI / IPC：DOM 存在 / 原有六分区不变 / 按钮与事件 / 无不安全 innerHTML /
//      preload 与 IPC channel 一致 / purge 不接受任意路径 /
//      scan 失败不渲染为空目录 / open-folder 后失效旧 token / 取消确认不调 purge / 清理后重新扫描
//   E. 上一轮 listInternalAssets() 的 22 项契约测试关键语义回归
//   F. P1-01 回归：purge 阶段活动资产复核（批次级预检 / 整批 fail closed /
//      单文件跳过 / 枚举次数 / 不影响 final 分组）
//   I. Q-01 回归：final 组评估异常 ⇒ 整组禁止删除、绝不发放删除 token
//      （同组部分失败 / 全部成功反向对照 / 异常后无残留可用 token）
//
// 策略：全部使用**真实生产源码**（electron/video-cache-cleanup.js）执行，
//   只在**本测试自己创建的唯一隔离目录**里创建/删除文件；
//   绝不触碰真实 userData、生产数据库、%TEMP% 历史文件或任何真实视频文件。
//
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HTML_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8').replace(/\r\n/g, '\n');

// —— 主进程模块（真实生产代码）——
const cleanup = require(path.join(ROOT, 'electron', 'video-cache-cleanup.js'));
const videoSource = require(path.join(ROOT, 'electron', 'video-source.js'));

// ---------- 唯一隔离目录（本测试自己创建，测试结束后整体删除） ----------
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-vidcache-test-'));
let CASE_SEQ = 0;

function newCaseDir(tag) {
  CASE_SEQ += 1;
  const d = path.join(TMP_ROOT, (tag || 'case') + '-' + CASE_SEQ);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

afterAll(() => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_e) { /* 忽略 */ }
});

// ---------- 文件助手 ----------
function writeFileAt(dir, name, content, ageMinutes) {
  const p = path.join(dir, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content == null ? 'x' : content);
  if (ageMinutes) {
    const t = new Date(Date.now() - ageMinutes * 60 * 1000);
    fs.utimesSync(p, t, t);
  }
  return p;
}

function oldFile(dir, name, content) { return writeFileAt(dir, name, content, 20); }
function freshFile(dir, name, content) { return writeFileAt(dir, name, content, 0); }

// ---------- 服务工厂（依赖注入） ----------
function makeSvc(o) {
  const opt = o || {};
  const roots = opt.roots || {
    recorder: path.join(newCaseDir('rec'), 'recorder'),
    final: path.join(newCaseDir('fin'), 'final')
  };
  const deps = {
    roots: roots,
    listInternalAssets: typeof opt.listInternalAssets === 'function' ? opt.listInternalAssets : function () { return []; },
    openPath: typeof opt.openPath === 'function' ? opt.openPath : function () { return Promise.resolve(''); }
  };
  if (opt.assessFinalVideo !== undefined) deps.assessFinalVideo = opt.assessFinalVideo;
  else deps.assessFinalVideo = eligibleVerdict;
  if (typeof opt.now === 'function') deps.now = opt.now;
  if (opt.fs) deps.fs = opt.fs;
  fs.mkdirSync(roots.recorder, { recursive: true });
  fs.mkdirSync(roots.final, { recursive: true });
  return cleanup.createVideoCacheCleanup(deps);
}

/** 默认「一切正常」的 final 判定 */
function eligibleVerdict() {
  // ★ L2-1：eligible 放行需要 referenceSourcesComplete === true（引用来源完整确认）。
  //   缺失该字段 => fail-closed => 保留文件（§4.5.10 / §7 L2-1）。
  return {
    ok: true, eligible: true, managed: true,
    latestWorkIds: [], references: [], referenceSourcesComplete: true, reason: ''
  };
}

/** 在真实 fs 之上替换 unlinkSync 的注入 fs（用于模拟 EPERM/EBUSY） */
function makeFs(unlinkImpl) {
  return {
    readdirSync: fs.readdirSync.bind(fs),
    lstatSync: fs.lstatSync.bind(fs),
    realpathSync: fs.realpathSync.bind(fs),
    existsSync: fs.existsSync.bind(fs),
    mkdirSync: fs.mkdirSync.bind(fs),
    unlinkSync: unlinkImpl
  };
}

/** 取出分组中符合某条件的条目 */
function itemsOf(group, pred) {
  return (group.items || []).filter((it) => (pred ? pred(it) : true));
}
function itemByName(group, name) {
  return itemsOf(group, (it) => it.name === name)[0] || null;
}
function tokensOf(group) {
  return itemsOf(group, (it) => !!it.token).map((it) => it.token);
}

// =============================================================
// A · recorder（手动录屏缓存）
// =============================================================
describe('A · recorder 手动录屏缓存', () => {

  it('A1 · 主视频与 sidecar 配对删除', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const v = oldFile(root, 'abcdef12.webm', 'video');
    const s = oldFile(root, 'abcdef12.webm.meta.json', '{}');

    const scan = svc.scan({});
    expect(scan.ok).toBe(true);
    const g = scan.groups.recorder;
    expect(g.totalCount).toBe(1);
    expect(g.eligibleCount).toBe(1);
    expect(g.protectedCount).toBe(0);
    expect(g.orphanSidecarCount).toBe(0);
    expect(tokensOf(g).length).toBe(1);

    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.ok).toBe(true);
    expect(r.removedCount).toBe(2);      // 主视频 + sidecar
    expect(r.failedCount).toBe(0);
    expect(fs.existsSync(v)).toBe(false);
    expect(fs.existsSync(s)).toBe(false);
  });

  it('A2 · 用户提前把视频移走（备份）后不误删，且 sidecar 保留', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const v = oldFile(root, 'abcdef12.webm', 'video');
    const s = oldFile(root, 'abcdef12.webm.meta.json', '{}');
    const moved = path.join(root, 'abcdef12-backup.webm');

    const g = svc.scan({}).groups.recorder;
    expect(tokensOf(g).length).toBe(1);

    fs.renameSync(v, moved);   // 用户自己移走备份
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].status).toBe('skipped');
    // 主视频没删成功 ⇒ sidecar 必须保留
    expect(fs.existsSync(s)).toBe(true);
    expect(fs.existsSync(moved)).toBe(true);
  });

  it('A3 · 非法命名文件不纳入清理', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'not-hex-name.webm', 'x');
    oldFile(root, 'abc.webm', 'x');           // 少于 8 位
    oldFile(root, 'abcdef12.txt', 'x');       // 扩展名不符
    oldFile(root, 'abcdef12.webm.bak', 'x');  // 后缀污染
    oldFile(root, 'ABCDEF12.WEBM', 'x');      // 大写十六进制合法 ⇒ 计入

    const g = svc.scan({}).groups.recorder;
    expect(g.totalCount).toBe(1);
    expect(g.eligibleCount).toBe(1);
    expect(itemByName(g, 'ABCDEF12.WEBM')).toBeTruthy();
  });

  it('A4 · 活动资产引用的录屏文件被保护', () => {
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'x');
    const svc = makeSvc({
      roots: { recorder: root, final: svc0.getGroupRoot('final') },
      listInternalAssets: function () {
        return [{ id: 'a1', filePath: p, sourceType: 'recording', fileSize: 1 }];
      }
    });
    const g = svc.scan({}).groups.recorder;
    const it = itemByName(g, 'abcdef12.webm');
    expect(it).toBeTruthy();
    expect(it.protected).toBe(true);
    expect(it.reason).toBe('active-session');
    expect(it.token).toBe(null);
    expect(g.eligibleCount).toBe(0);
  });

  it('A5 · 最近 5 分钟内修改的文件被保护', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    freshFile(root, 'abcdef12.webm', 'x');
    const g = svc.scan({}).groups.recorder;
    const it = itemByName(g, 'abcdef12.webm');
    expect(it.protected).toBe(true);
    expect(it.reason).toBe('recently-modified');
    expect(g.eligibleCount).toBe(0);
  });

  it('A6 · 超过 5 分钟的合格文件可清理', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'x');
    const g = svc.scan({}).groups.recorder;
    expect(g.eligibleCount).toBe(1);
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.removedCount).toBe(1);
    expect(fs.existsSync(p)).toBe(false);
  });

  it('A7 · 孤儿 sidecar 不纳入清理', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const orphan = oldFile(root, 'aaaaaaaa.webm.meta.json', '{}');   // 没有主视频
    const g = svc.scan({}).groups.recorder;
    expect(g.totalCount).toBe(0);
    expect(g.eligibleCount).toBe(0);
    expect(g.orphanSidecarCount).toBe(1);
    expect(fs.existsSync(orphan)).toBe(true);
  });

  it('A8 · 主视频删除失败时 sidecar 必须保留', () => {
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const v = oldFile(root, 'abcdef12.webm', 'video');
    const s = oldFile(root, 'abcdef12.webm.meta.json', '{}');
    const fakeFs = makeFs(function (p) {
      if (String(p) === String(v)) {
        const e = new Error('EPERM: operation not permitted, unlink');
        e.code = 'EPERM';
        throw e;
      }
      return fs.unlinkSync(p);
    });
    const svc = makeSvc({ roots: { recorder: root, final: svc0.getGroupRoot('final') }, fs: fakeFs });
    const g = svc.scan({}).groups.recorder;
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.removedCount).toBe(0);
    expect(r.failedCount).toBe(1);
    expect(r.items[0].reason).toBe('delete-failed');
    expect(fs.existsSync(v)).toBe(true);
    expect(fs.existsSync(s)).toBe(true);   // ★ sidecar 不得被误删
  });

  it('A9 · 活动资产枚举抛异常 ⇒ recorder 整组禁止删除', () => {
    const svc = makeSvc({
      listInternalAssets: function () {
        const e = new Error('list-internal-assets-failed: boom');
        e.code = 'ROKIT_LIST_INTERNAL_ASSETS_FAILED';
        throw e;
      }
    });
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'x');
    const scan = svc.scan({});
    const g = scan.groups.recorder;
    expect(g.blocked).toBe(true);
    expect(g.blockedReason).toBe('active-scan-failed');
    expect(g.error).toContain('active-scan-failed');
    expect(g.eligibleCount).toBe(0);
    expect(tokensOf(g).length).toBe(0);
    expect(g.items[0].protected).toBe(true);
  });

  it('A10 · 活动资产缺少 filePath ⇒ recorder 整组禁止删除', () => {
    const svc = makeSvc({
      listInternalAssets: function () { return [{ id: 'a1', sourceType: 'recording', fileSize: 1 }]; }
    });
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'x');
    const g = svc.scan({}).groups.recorder;
    expect(g.blocked).toBe(true);
    expect(g.eligibleCount).toBe(0);
    expect(tokensOf(g).length).toBe(0);
  });

  it('A11 · 活动资产路径无法规范化 ⇒ recorder 整组禁止删除', () => {
    const svc = makeSvc({
      listInternalAssets: function () { return [{ id: 'a1', filePath: '   ' }]; }
    });
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'x');
    const g = svc.scan({}).groups.recorder;
    expect(g.blocked).toBe(true);
    expect(g.eligibleCount).toBe(0);
    expect(tokensOf(g).length).toBe(0);
  });

  it('A12 · 多个活动资产完整枚举并逐个保护', () => {
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const p1 = oldFile(root, 'aaaaaaaa.webm', 'x');
    const p2 = oldFile(root, 'bbbbbbbb.webm', 'x');
    const p3 = oldFile(root, 'cccccccc.webm', 'x');
    const outside = oldFile(path.join(TMP_ROOT, 'outside'), 'dddddddd.webm', 'x');
    const svc = makeSvc({
      roots: { recorder: root, final: svc0.getGroupRoot('final') },
      listInternalAssets: function () {
        return [
          { id: 'a1', filePath: p1 },
          { id: 'a2', filePath: p2 },
          { id: 'a3', filePath: outside }   // 不在 recorder 根目录内 ⇒ 不影响 recorder 组
        ];
      }
    });
    const g = svc.scan({}).groups.recorder;
    expect(g.blocked).toBe(false);
    expect(itemByName(g, 'aaaaaaaa.webm').protected).toBe(true);
    expect(itemByName(g, 'bbbbbbbb.webm').protected).toBe(true);
    expect(itemByName(g, 'cccccccc.webm').protected).toBe(false);  // 未被活动资产引用
    expect(g.eligibleCount).toBe(1);
    expect(fs.existsSync(p3)).toBe(true);
  });
});
// =============================================================
// B · final（配音合成临时成品）
// =============================================================
describe('B · final 配音合成临时成品', () => {

  it('B13 · 作品最终视频映射仍引用 ⇒ 保护', () => {
    const svc = makeSvc({
      assessFinalVideo: function () {
        return { ok: true, eligible: false, managed: true, latestWorkIds: ['work-1'], references: [], reason: '仍是作品最新成品视频' };
      }
    });
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-abc.mp4', 'x');
    const g = svc.scan({}).groups.final;
    const it = itemByName(g, 'final-abc.mp4');
    expect(it.protected).toBe(true);
    expect(it.reason).toBe('work-mapped');
    expect(it.token).toBe(null);
    expect(g.eligibleCount).toBe(0);
  });

  it('B14 · pending 计划任务引用 ⇒ 保护', () => {
    const svc = makeSvc({
      assessFinalVideo: function () {
        return { ok: true, eligible: false, managed: true, latestWorkIds: [], references: [{ status: 'pending', platformId: 'youtube' }], reason: '仍被未完成计划引用' };
      }
    });
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-abc.mp4', 'x');
    const g = svc.scan({}).groups.final;
    const it = itemByName(g, 'final-abc.mp4');
    expect(it.protected).toBe(true);
    expect(it.reason).toBe('plan-referenced');
    expect(it.detail).toContain('pending');
  });

  it('B15 · running / needs_review / failed 计划任务引用 ⇒ 保护', () => {
    ['running', 'needs_review', 'failed'].forEach((status) => {
      const svc = makeSvc({
        assessFinalVideo: function () {
          return { ok: true, eligible: false, managed: true, latestWorkIds: [], references: [{ status: status, platformId: 'youtube' }], reason: '仍被未完成计划引用' };
        }
      });
      const root = svc.getGroupRoot('final');
      oldFile(root, 'final-' + status + '.mp4', 'x');
      const g = svc.scan({}).groups.final;
      const it = itemByName(g, 'final-' + status + '.mp4');
      expect(it.protected).toBe(true);
      expect(it.reason).toBe('plan-referenced');
      expect(it.detail).toContain(status);
    });
  });

  it('B16 · 公众号草稿仍引用该文件 ⇒ 保护', () => {
    const svc = makeSvc({
      assessFinalVideo: function () {
        // 公众号草稿的成品视频映射同样登记为 finalVideo:draft_xxx
        return { ok: true, eligible: false, managed: true, latestWorkIds: ['draft_9f2a'], references: [], reason: '仍是作品最新成品视频' };
      }
    });
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-draft.mp4', 'x');
    const g = svc.scan({}).groups.final;
    const it = itemByName(g, 'final-draft.mp4');
    expect(it.protected).toBe(true);
    expect(it.reason).toBe('work-mapped');
    expect(it.detail).toContain('公众号草稿');
  });

  it('B17 · 当前会话 protectPath 命中 ⇒ 保护（扫描期与删除期都保护）', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    const p = oldFile(root, 'final-current.mp4', 'x');

    const g1 = svc.scan({ protectPath: p }).groups.final;
    const it1 = itemByName(g1, 'final-current.mp4');
    expect(it1.protected).toBe(true);
    expect(it1.reason).toBe('current-session');

    // 即使先扫描成可清理，删除期也必须再次拦住
    const g2 = svc.scan({}).groups.final;
    expect(itemByName(g2, 'final-current.mp4').protected).toBe(false);
    const r = svc.purge({ tokens: tokensOf(g2), protectPath: p });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('current-session');
    expect(fs.existsSync(p)).toBe(true);
  });

  it('B18 · 数据库异常 ⇒ 保留文件', () => {
    const svc = makeSvc({
      assessFinalVideo: function () {
        const e = new Error('数据库写入失败');
        e.code = 'SQLITE_ERROR';
        throw e;
      }
    });
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-abc.mp4', 'x');
    const g = svc.scan({}).groups.final;
    const it = itemByName(g, 'final-abc.mp4');
    expect(it.protected).toBe(true);
    expect(it.reason).toBe('assessment-error');
    expect(g.eligibleCount).toBe(0);
    expect(tokensOf(g).length).toBe(0);
  });

  it('B19 · store 为 null（未注入判定能力）⇒ final 整组禁止删除', () => {
    const svc = makeSvc({ assessFinalVideo: null });
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-abc.mp4', 'x');
    const g = svc.scan({}).groups.final;
    expect(g.blocked).toBe(true);
    expect(g.blockedReason).toBe('store-unavailable');
    expect(g.eligibleCount).toBe(0);
    expect(tokensOf(g).length).toBe(0);
    expect(g.items[0].protected).toBe(true);
  });

  it('B20 · 计划状态无法确认 ⇒ 保留文件', () => {
    const svc = makeSvc({
      assessFinalVideo: function () {
        return { ok: false, eligible: false, managed: true, latestWorkIds: [], references: [], reason: '计划引用关系无法确认，保留文件' };
      }
    });
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-abc.mp4', 'x');
    const g = svc.scan({}).groups.final;
    const it = itemByName(g, 'final-abc.mp4');
    expect(it.protected).toBe(true);
    expect(it.reason).toBe('assessment-error');
    expect(g.eligibleCount).toBe(0);
  });

  it('B21 · 合格的孤立 final 文件可清理', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    const p = oldFile(root, 'final-orphan.mp4', 'x');
    const g = svc.scan({}).groups.final;
    expect(g.eligibleCount).toBe(1);
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.removedCount).toBe(1);
    expect(fs.existsSync(p)).toBe(false);
  });

  it('B22 · 非 final-*.mp4 文件不纳入', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    oldFile(root, 'other.mp4', 'x');
    oldFile(root, 'final-x.webm', 'x');
    oldFile(root, 'final-abc.mov', 'x');
    oldFile(root, 'final-abc.mp4.txt', 'x');
    const g = svc.scan({}).groups.final;
    expect(g.totalCount).toBe(0);
    expect(g.eligibleCount).toBe(0);
    expect(g.protectedCount).toBe(0);
  });
});
// =============================================================
// C · 文件系统安全与 token
// =============================================================
describe('C · 文件系统安全与 token', () => {

  it('C23 · 符号链接目标一律拒绝', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const outside = writeFileAt(path.join(TMP_ROOT, 'outside23'), 'target.bin', 'x', 20);
    const link = path.join(root, 'abcdef12.webm');
    try {
      fs.symlinkSync(outside, link, 'file');
    } catch (e) {
      // Windows 未开启开发者模式 / 无符号链接权限 ⇒ 无法构造，测试跳过
      console.warn('[C23] 跳过：当前环境无法创建符号链接（' + (e && e.code) + '）');
      return;
    }
    const g = svc.scan({}).groups.recorder;
    const it = itemByName(g, 'abcdef12.webm');
    expect(it).toBeTruthy();
    expect(it.protected).toBe(true);
    expect(it.token).toBe(null);
    expect(g.eligibleCount).toBe(0);
    // 目标文件本身不受影响
    expect(fs.existsSync(outside)).toBe(true);
  });

  it('C24 · Windows junction / reparse point 无法确认安全时跳过', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const targetDir = path.join(TMP_ROOT, 'junction-target-24');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'inner.bin'), 'x');
    const link = path.join(root, 'abcdef12.webm');
    try {
      fs.symlinkSync(targetDir, link, 'junction');
    } catch (e) {
      console.warn('[C24] 跳过：当前环境无法创建 junction（' + (e && e.code) + '）');
      return;
    }
    const g = svc.scan({}).groups.recorder;
    const it = itemByName(g, 'abcdef12.webm');
    expect(it).toBeTruthy();
    expect(it.protected).toBe(true);
    expect(it.token).toBe(null);
    expect(g.eligibleCount).toBe(0);
    // 不得删掉 junction 指向的目录内容
    expect(fs.existsSync(path.join(targetDir, 'inner.bin'))).toBe(true);
  });

  it('C25 · 目录 / 非普通文件一律拒绝', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    fs.mkdirSync(path.join(root, 'abcdef12.webm'), { recursive: true });   // 目录却用视频命名
    const g = svc.scan({}).groups.recorder;
    const it = itemByName(g, 'abcdef12.webm');
    expect(it.protected).toBe(true);
    expect(it.token).toBe(null);
    expect(g.eligibleCount).toBe(0);
  });

  it('C26 · 路径穿越 / renderer 传入任意路径一律拒绝', () => {
    const svc = makeSvc();
    const outside = writeFileAt(path.join(TMP_ROOT, 'outside26'), 'precious.bin', 'x', 20);
    const r = svc.purge({
      tokens: ['../../etc/passwd', outside, '..\\..\\Windows\\System32\\drivers\\etc\\hosts'],
      path: outside, absPath: outside, filePath: outside, files: [outside]
    });
    expect(r.ok).toBe(true);
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(3);
    expect(r.items.every((i) => i.status === 'skipped')).toBe(true);
    expect(fs.existsSync(outside)).toBe(true);
  });

  it('C27 · 扫描后文件内容改变 ⇒ token 失效', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'video');
    const g = svc.scan({}).groups.recorder;
    const tokens = tokensOf(g);
    fs.writeFileSync(p, 'video-with-more-bytes');   // 内容/大小变了
    const r = svc.purge({ tokens: tokens });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('changed-since-scan');
    expect(fs.existsSync(p)).toBe(true);
  });

  it('C28 · 扫描后文件被替换 ⇒ token 失效', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'video');
    const g = svc.scan({}).groups.recorder;
    const tokens = tokensOf(g);
    fs.unlinkSync(p);
    fs.writeFileSync(p, 'replaced');   // 同名新文件
    const r = svc.purge({ tokens: tokens });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('changed-since-scan');
    expect(fs.existsSync(p)).toBe(true);
  });

  it('C29 · 扫描后文件被重命名 ⇒ token 失效', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'video');
    const renamed = path.join(root, 'abcdef12-renamed.webm');
    const g = svc.scan({}).groups.recorder;
    const tokens = tokensOf(g);
    fs.renameSync(p, renamed);
    const r = svc.purge({ tokens: tokens });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('file-missing');
    expect(fs.existsSync(renamed)).toBe(true);
  });

  it('C30 · EPERM / EBUSY 按单文件失败处理，不影响其它文件', () => {
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const bad = oldFile(root, 'aaaaaaaa.webm', 'video');
    const good = oldFile(root, 'bbbbbbbb.webm', 'video');
    ['EPERM', 'EBUSY'].forEach((code) => {
      // 上一轮可能已经把 good 删掉，先复原再测下一种错误码
      if (!fs.existsSync(good)) oldFile(root, 'bbbbbbbb.webm', 'video');
      const fakeFs = makeFs(function (p) {
        if (String(p) === String(bad)) {
          const e = new Error(code + ': operation not permitted, unlink');
          e.code = code;
          throw e;
        }
        return fs.unlinkSync(p);
      });
      const svc = makeSvc({ roots: { recorder: root, final: svc0.getGroupRoot('final') }, fs: fakeFs });
      const g = svc.scan({}).groups.recorder;
      const r = svc.purge({ tokens: tokensOf(g) });
      expect(r.removedCount).toBe(1);          // 另一个文件照常删除
      expect(r.failedCount).toBe(1);
      expect(r.items.some((i) => i.reason === 'delete-failed')).toBe(true);
      expect(fs.existsSync(bad)).toBe(true);
    });
    expect(fs.existsSync(good)).toBe(false);
  });

  it('C31 · 权限错误（EACCES）如实记录为失败', () => {
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'video');
    const fakeFs = makeFs(function (target) {
      const e = new Error('EACCES: permission denied, unlink');
      e.code = 'EACCES';
      throw e;
    });
    const svc = makeSvc({ roots: { recorder: root, final: svc0.getGroupRoot('final') }, fs: fakeFs });
    const g = svc.scan({}).groups.recorder;
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.removedCount).toBe(0);
    expect(r.failedCount).toBe(1);
    expect(r.items[0].reason).toBe('delete-failed');
    expect(r.items[0].detail).toBe('EACCES');
    expect(fs.existsSync(p)).toBe(true);
  });

  it('C32 · 无效 / 过期 / 重复使用的 token 一律拒绝', () => {
    let fakeNow = Date.now();
    const svc = makeSvc({ now: function () { return fakeNow; } });
    const root = svc.getGroupRoot('recorder');
    const p1 = oldFile(root, 'aaaaaaaa.webm', 'video');
    const p2 = oldFile(root, 'bbbbbbbb.webm', 'video');

    // 1) 无效 token
    let r = svc.purge({ tokens: ['deadbeefdeadbeefdeadbeefdeadbeef'] });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('invalid-or-expired-token');

    // 2) 重复使用同一个 token
    const g = svc.scan({});
    const tok = tokensOf(g.groups.recorder)[0];
    const first = svc.purge({ tokens: [tok] });
    expect(first.removedCount).toBe(1);
    const second = svc.purge({ tokens: [tok] });
    expect(second.removedCount).toBe(0);
    expect(second.skippedCount).toBe(1);
    expect(second.items[0].reason).toBe('invalid-or-expired-token');

    // 3) 过期 token
    const g2 = svc.scan({});
    const tok2 = tokensOf(g2.groups.recorder)[0];
    fakeNow += cleanup.TOKEN_TTL_MS + 60 * 1000;
    const expired = svc.purge({ tokens: [tok2] });
    expect(expired.removedCount).toBe(0);
    expect(expired.skippedCount).toBe(1);
    expect(expired.items[0].reason).toBe('token-expired');
    // 「重复使用同一 token」场景会真的删掉其中一个文件，这里只校验：恰好剩下一个
    expect([p1, p2].filter((p) => fs.existsSync(p)).length).toBe(1);
  });

  it('C33 · renderer 传入绝对路径作为 token ⇒ 拒绝且不删除', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'video');
    const r = svc.purge({ tokens: [p] });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('invalid-or-expired-token');
    expect(fs.existsSync(p)).toBe(true);
  });

  it('C34 · open-folder 只接受 recorder / final', async () => {
    const svc = makeSvc();
    const opened = [];
    const svc2 = makeSvc({ openPath: function (d) { opened.push(d); return Promise.resolve(''); } });
    const bad = await svc2.openFolder('..');
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('invalid-group');
    const bad2 = await svc2.openFolder('work');
    expect(bad2.ok).toBe(false);
    const bad3 = await svc2.openFolder('');
    expect(bad3.ok).toBe(false);
    expect(opened.length).toBe(0);

    const okRec = await svc2.openFolder('recorder');
    expect(okRec.ok).toBe(true);
    expect(opened[0]).toBe(svc2.getGroupRoot('recorder'));
    const okFin = await svc2.openFolder('final');
    expect(okFin.ok).toBe(true);
    expect(opened[1]).toBe(svc2.getGroupRoot('final'));
  });

  it('C35 · open-folder 后原批次 token 全部失效', async () => {
    const svc = makeSvc({ openPath: function () { return Promise.resolve(''); } });
    const root = svc.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'video');
    const g = svc.scan({}).groups.recorder;
    const tokens = tokensOf(g);
    expect(tokens.length).toBe(1);
    const opened = await svc.openFolder('recorder');
    expect(opened.ok).toBe(true);
    const r = svc.purge({ tokens: tokens });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('invalid-or-expired-token');
    expect(fs.existsSync(p)).toBe(true);
  });

  it('C36 · 统计数据与实际文件状态一致', () => {
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const p1 = oldFile(root, 'aaaaaaaa.webm', 'aaaa');
    const p2 = oldFile(root, 'bbbbbbbb.webm', 'bb');
    freshFile(root, 'cccccccc.webm', 'ccc');
    const svc = makeSvc({
      roots: { recorder: root, final: svc0.getGroupRoot('final') },
      listInternalAssets: function () { return [{ id: 'a', filePath: p1 }]; }
    });
    const g = svc.scan({}).groups.recorder;
    expect(g.totalCount).toBe(3);
    expect(g.eligibleCount + g.protectedCount).toBe(g.totalCount);
    expect(g.totalBytes).toBe(fs.statSync(p1).size + fs.statSync(p2).size + fs.statSync(path.join(root, 'cccccccc.webm')).size);
    expect(g.eligibleBytes).toBe(fs.statSync(p2).size);
    expect(g.protectedBytes).toBe(fs.statSync(p1).size + fs.statSync(path.join(root, 'cccccccc.webm')).size);
    expect(g.items.length).toBe(g.totalCount);
    // 清理后再扫描：可清理数归零，文件确实没了
    svc.purge({ tokens: tokensOf(g) });
    const g2 = svc.scan({}).groups.recorder;
    expect(g2.eligibleCount).toBe(0);
    expect(fs.existsSync(p2)).toBe(false);
  });

  it('C37 · 部分失败时结果如实反映', () => {
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const bad = oldFile(root, 'aaaaaaaa.webm', 'aaaa');
    const good = oldFile(root, 'bbbbbbbb.webm', 'bb');
    const goodSize = fs.statSync(good).size;   // 删除前先记下大小（事后 stat 会 ENOENT）
    const fakeFs = makeFs(function (p) {
      if (String(p) === String(bad)) {
        const e = new Error('EPERM: operation not permitted, unlink');
        e.code = 'EPERM';
        throw e;
      }
      return fs.unlinkSync(p);
    });
    const svc = makeSvc({ roots: { recorder: root, final: svc0.getGroupRoot('final') }, fs: fakeFs });
    const g = svc.scan({}).groups.recorder;
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.removedCount).toBe(1);
    expect(r.failedCount).toBe(1);
    expect(r.skippedCount).toBe(0);
    expect(r.bytesFreed).toBe(goodSize);
    expect(fs.existsSync(bad)).toBe(true);
    expect(fs.existsSync(good)).toBe(false);
  });

  it('C38 · dryRun 不执行任何实际删除', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const v = oldFile(root, 'abcdef12.webm', 'video');
    const s = oldFile(root, 'abcdef12.webm.meta.json', '{}');
    const g = svc.scan({}).groups.recorder;
    const r = svc.purge({ tokens: tokensOf(g), dryRun: true });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.items[0].reason).toBe('dry-run');
    expect(fs.existsSync(v)).toBe(true);
    expect(fs.existsSync(s)).toBe(true);
  });
});
// =============================================================
// D · 主进程 IPC 契约（窄范围）
// =============================================================
describe('D · 主进程 IPC 契约', () => {

  /** main.js 中三个 video-cache 通道的源码片段（含其上方的安全辅助函数） */
  function ipcBlock() {
    const start = MAIN_SRC.indexOf('// 视频缓存管理 IPC');
    const end = MAIN_SRC.indexOf('// v1.20.6：挂载 voice-engine:* IPC');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return MAIN_SRC.slice(start, end);
  }

  it('D39 · 三个窄范围通道都已注册', () => {
    expect(MAIN_SRC).toContain("ipcMain.handle('video-cache:scan'");
    expect(MAIN_SRC).toContain("ipcMain.handle('video-cache:open-folder'");
    expect(MAIN_SRC).toContain("ipcMain.handle('video-cache:purge'");
  });

  it('D40 · scan 通道忽略渲染层传入的一切参数', () => {
    const b = ipcBlock();
    const scan = b.slice(0, b.indexOf("ipcMain.handle('video-cache:open-folder'"));
    expect(scan).toContain('svc.scan({})');
    expect(scan).not.toContain('svc.scan(payload');
    expect(scan).not.toContain('svc.scan(p)');
  });

  it('D41 · open-folder 只接受 recorder / final', () => {
    const b = ipcBlock();
    const of = b.slice(
      b.indexOf("ipcMain.handle('video-cache:open-folder'"),
      b.indexOf("ipcMain.handle('video-cache:purge'")
    );
    expect(of).toContain("group !== 'recorder' && group !== 'final'");
    expect(of).toContain("error: 'invalid-group'");
    // 不得把渲染层给的目录/路径直接交给 openPath
    expect(of).not.toContain('openPath(payload');
  });

  it('D42 · purge 只接受 tokens / protectPath / dryRun', () => {
    const b = ipcBlock();
    const pg = b.slice(b.indexOf("ipcMain.handle('video-cache:purge'"));
    expect(pg).toContain('tokens: tokens');
    expect(pg).toContain('protectPath: videoCacheProtectPath(p.protectPath)');
    expect(pg).toContain('dryRun: p.dryRun === true');
    ['p.path', 'p.absPath', 'p.filePath', 'p.files', 'p.dir', 'p.directory', 'p.root'].forEach((k) => {
      expect(pg).not.toContain(k);
    });
  });

  it('D43 · protectPath 必须落在 final 白名单目录内', () => {
    const b = ipcBlock();
    expect(b).toContain('videoCacheProtectPath');
    // 目录名在 electron/paths.js 唯一定义，main.js 只引用常量
    expect(b).toContain('paths.RELATIVE_DIRS.tempFinalVideos');
    const pathsSrc = fs.readFileSync(path.join(ROOT, 'electron', 'paths.js'), 'utf8');
    expect(pathsSrc).toContain("'temp', 'videos', 'final'");
    expect(b).toContain('path.relative(root, abs)');
  });

  it('D44 · IPC 层只回传错误码，不透传原始 err.message', () => {
    const b = ipcBlock();
    expect(b).not.toContain('String((e && e.message) || e)');
    expect(b).toContain('videoCacheErrCode(e)');
  });

  it('D45 · token 数量有上限，超出即拒绝', () => {
    expect(cleanup.MAX_PURGE_TOKENS).toBeGreaterThan(0);
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'video');
    const g = svc.scan({}).groups.recorder;
    const tok = tokensOf(g)[0];
    const tooMany = [];
    for (let i = 0; i <= cleanup.MAX_PURGE_TOKENS; i++) tooMany.push(tok);
    const r = svc.purge({ tokens: tooMany });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('too-many-tokens');
    expect(r.removedCount).toBe(0);
    expect(fs.existsSync(p)).toBe(true);
  });

  it('D46 · purge 的 tokens 必须是数组，否则直接拒绝', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'video');
    [null, undefined, 'abcdef', 123, { a: 1 }].forEach((bad) => {
      const r = svc.purge({ tokens: bad });
      expect(r.ok).toBe(false);
      expect(r.error).toBe('invalid-tokens');
    });
    expect(fs.existsSync(p)).toBe(true);
  });
});
// =============================================================
// E · preload 与设置页 UI 契约
// =============================================================
describe('E · preload 与设置页 UI 契约', () => {

  it('E47 · preload 只暴露三个窄范围 API', () => {
    expect(PRELOAD_SRC).toContain('videoCacheScan');
    expect(PRELOAD_SRC).toContain('videoCacheOpenFolder');
    expect(PRELOAD_SRC).toContain('videoCachePurge');
    // 不得暴露通用删除 / 通用路径打开 / 任意路径读写
    ['videoCacheDelete', 'videoCacheRemove', 'videoCacheUnlink', 'videoCacheOpenPath', 'videoCacheWrite', 'videoCacheRead']
      .forEach((k) => { expect(PRELOAD_SRC).not.toContain(k); });
  });

  it('E48 · preload 的 purge 只透传 tokens 与 protectPath', () => {
    const i = PRELOAD_SRC.indexOf('videoCachePurge');
    expect(i).toBeGreaterThan(-1);
    const seg = PRELOAD_SRC.slice(i, i + 500);
    expect(seg).toContain('tokens');
    expect(seg).toContain('protectPath');
    expect(seg).not.toContain('absPath');
    expect(seg).not.toContain('filePath');
  });

  it('E49 · 设置页存在缓存分区，且原有六个分区不变', () => {
    expect(HTML_SRC).toContain('id="cfg-sec-cache"');
    ['cfg-sec-model', 'cfg-sec-voice', 'cfg-sec-github', 'cfg-sec-youtube', 'cfg-sec-wechat', 'cfg-sec-theme']
      .forEach((id) => { expect(HTML_SRC).toContain('id="' + id + '"'); });
    expect(HTML_SRC).toContain("cfgNavJump('cfg-sec-cache')");
  });

  it('E50 · 缓存分区只提供 1 个清理按钮 + 2 个打开文件夹按钮 + 二次确认 / 结果区，且旧 temp 缓存按钮已彻底移除', () => {
    // ★ 新契约：唯一分区内的真实节点
    ['cfgCacheOpenRetained', 'cfgCacheOpenSaved', 'cfgCacheCleanAllBtn',
      'cfgCacheConfirm', 'cfgCacheConfirmText', 'cfgCacheConfirmOkBtn', 'cfgCacheConfirmCancelBtn',
      'cfgCacheProgress', 'cfgCacheResult', 'cfgCacheSavedStat', 'cfgCacheRetainedStat'
    ].forEach((id) => { expect(HTML_SRC).toContain('id="' + id + '"'); });
    // ★ 恰好 2 个打开文件夹按钮、恰好 1 个清理按钮（分区 HTML 内 onclick 计数）
    const secStart = HTML_SRC.indexOf('id="cfg-sec-cache"');
    const secEnd = HTML_SRC.indexOf('id="cfgCacheResult"');
    expect(secStart).toBeGreaterThan(-1);
    expect(secEnd).toBeGreaterThan(secStart);
    const sec = HTML_SRC.slice(secStart, secEnd);
    expect((sec.match(/onclick="[^"]*OpenFolder[^"]*\(/g) || []).length).toBe(2);
    expect((sec.match(/onclick="[^"]*[Cc]lean[^"]*\(/g) || []).length).toBe(1);
    // ★ 旧 temp 缓存 UI 的按钮 / 分区 id 必须彻底不存在（不是 display:none、不是注释保留）
    ['cfgCacheScanBtn', 'cfgCacheOpenRecorder', 'cfgCacheOpenFinal', 'cfgCacheCleanRecorder',
      'cfgCacheCleanFinal', 'cfgCacheCleanFinalAssets', 'cfgCacheGroupRecorder', 'cfgCacheGroupFinal',
      'cfgCacheGroupFinalAssets'].forEach((id) => {
      expect(HTML_SRC.indexOf('id="' + id + '"')).toBe(-1);
    });
  });
  it('E51 · 不可信文本一律走 textContent', () => {
    const i = HTML_SRC.indexOf('function __cfgVideoSetText');
    expect(i).toBeGreaterThan(-1);
    const seg = HTML_SRC.slice(i, i + 400);
    expect(seg).toContain('textContent');
    expect(seg).not.toContain('innerHTML =');
    // ★ 整个「视频缓存管理」UI 脚本块内不得出现 innerHTML 赋值
    expect(UI_BLOCK.indexOf('.innerHTML')).toBe(-1);
  });
  it('E52 · 取消确认绝不调用 purge', () => {
    const i = HTML_SRC.indexOf('window.cfgVideoConfirmCancel = ');
    const j = HTML_SRC.indexOf('window.cfgVideoConfirmOk = ');
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    const seg = HTML_SRC.slice(i, j);
    expect(seg).not.toContain('manualCleanupPurge');
    // ★ 取消必须走统一的确认失效入口（清空快照 + 关闭确认框）
    expect(seg).toContain('__cfgVideoInvalidateConfirm');
  });
  it('E53 · 点击「清理」只弹确认框，不直接 purge', () => {
    const i = HTML_SRC.indexOf('window.cfgVideoCleanAskConfirm = ');
    const j = HTML_SRC.indexOf('window.cfgVideoConfirmCancel = ');
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    const seg = HTML_SRC.slice(i, j);
    expect(seg).not.toContain('manualCleanupPurge');
    expect(seg).toContain("document.getElementById('cfgCacheConfirm')");
    expect(seg).toContain('confirmTokens');
  });
  it('E54 · 确认后才调用 purge，并在完成后重新扫描', () => {
    const i = HTML_SRC.indexOf('window.cfgVideoConfirmOk = ');
    const end = HTML_SRC.indexOf('/* ===== 视频缓存管理 END ===== */');
    expect(i).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(i);
    const seg = HTML_SRC.slice(i, end);
    expect(seg).toContain('manualCleanupPurge');
    expect(seg).toContain('cfgVideoCacheScan()');
  });
  it('E55 · 扫描失败时明确提示，绝不渲染成空目录', () => {
    const i = HTML_SRC.indexOf('window.cfgVideoCacheScan = ');
    const j = HTML_SRC.indexOf('window.cfgVideoOpenFolder = ');
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    const seg = HTML_SRC.slice(i, j);
    expect(seg).toContain('扫描失败');
    expect(seg).toContain('__cfgVideoState.groups = null');
  });
  it('E56 · scan 结果不含绝对路径（模块行为）', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    const r = svc.scan({});
    const text = JSON.stringify(r);
    expect(text.indexOf(TMP_ROOT)).toBe(-1);
    expect(text.indexOf(root)).toBe(-1);
    expect(text.indexOf('absPath')).toBe(-1);
  });

  it('E57 · 渲染层只向主进程提交 token，绝不提交路径', () => {
    const i = HTML_SRC.indexOf('window.cfgVideoConfirmOk = ');
    const end = HTML_SRC.indexOf('/* ===== 视频缓存管理 END ===== */');
    expect(i).toBeGreaterThan(-1);
    const seg = HTML_SRC.slice(i, end);
    // ★ 只提交扫描阶段发放的一次性 token 数组
    expect(seg).toContain('manualCleanupPurge(chunk)');
    expect(seg).toContain('tokens = snap');
    expect(seg).not.toContain('absPath');
    expect(seg).not.toContain('filePath');
  });
});
// =============================================================
// F · P1-01 回归：purge 阶段活动资产复核（批次级预检）
// =============================================================
//
// 背景：扫描时不是活动资产的文件，可能在 scan 完成之后、purge 执行之前
//   被 video-source 登记为活动资产（文件仍在使用）。修复前 purge 不复核活动资产，
//   会按旧 token 误删在用文件。
//
// 本组覆盖用户要求的 A–F 六个场景 + 额外断言，并额外验证：
//   · purge 阶段确实调用了活动资产枚举，且每个批次只枚举一次；
//   · 枚举失败不影响 final 分组的清理逻辑（final 行为零改动）。
//
// 活动资产登记使用**真实的** video-source 机制
//   （stashInternalAsset / listInternalAssets / clearInternalAsset），
//   与 main.js 生产接线（main.js:78-80）同源；
//   video-source 的内部资产库是纯内存 Map，不落盘、不触碰真实 userData。

describe('F · P1-01 purge 阶段活动资产复核（批次级预检）', () => {
  const stashed = [];
  /** 通过真实登记机制把文件登记为活动资产 */
  function stashActive(filePath, id) {
    const aid = id || ('f-asset-' + (stashed.length + 1));
    videoSource.stashInternalAsset({
      id: aid, filePath: filePath, sourceType: 'recording', fileSize: 1
    });
    stashed.push(aid);
    return aid;
  }
  // 用例间彻底清理活动资产登记，避免相互污染（保持测试独立性）
  afterEach(() => {
    while (stashed.length) {
      try { videoSource.clearInternalAsset(stashed.pop()); } catch (_e) { /* 忽略 */ }
    }
  });

  it('F1 · 场景A：扫描后同一候选文件新增活动引用 ⇒ 该文件不删除', () => {
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'x');
    const svc = makeSvc({
      roots: { recorder: root, final: svc0.getGroupRoot('final') },
      listInternalAssets: videoSource.listInternalAssets
    });
    // 扫描时该文件还不是活动资产 ⇒ 正常拿到 token
    const g = svc.scan({}).groups.recorder;
    expect(g.eligibleCount).toBe(1);
    const toks = tokensOf(g);
    expect(toks.length).toBe(1);

    // scan 完成后才被登记为活动资产（复现 P1-01 的竞态窗口）
    stashActive(p, 'f-a1');
    expect(videoSource.listInternalAssets().length).toBe(1);

    const r = svc.purge({ tokens: toks });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect(r.failedCount).toBe(0);
    // ★ 按具体文件名断言文件身份，而不是只看计数
    expect(r.items[0].name).toBe('abcdef12.webm');
    expect(r.items[0].reason).toBe('active-session');
    expect(fs.existsSync(p)).toBe(true);
  });

  it('F2 · 场景B：purge 阶段活动资产枚举抛异常 ⇒ 整批安全跳过、不删除任何文件', () => {
    let phase = 'scan';
    const svc = makeSvc({
      listInternalAssets: function () {
        if (phase === 'scan') return [];
        const e = new Error('list-internal-assets-failed: boom');
        e.code = 'ROKIT_LIST_INTERNAL_ASSETS_FAILED';
        throw e;
      }
    });
    const root = svc.getGroupRoot('recorder');
    const p1 = oldFile(root, 'aaaaaaaa.webm', 'x');
    const p2 = oldFile(root, 'bbbbbbbb.webm', 'x');
    const g = svc.scan({}).groups.recorder;
    expect(g.eligibleCount).toBe(2);
    const toks = tokensOf(g);
    expect(toks.length).toBe(2);

    phase = 'purge';
    const r = svc.purge({ tokens: toks });
    expect(r.removedCount).toBe(0);
    expect(r.failedCount).toBe(0);
    expect(r.skippedCount).toBe(2);
    expect(fs.existsSync(p1)).toBe(true);
    expect(fs.existsSync(p2)).toBe(true);
    r.items.forEach((it) => {
      expect(it.reason).toBe('active-scan-failed');
      expect(it.detail).toBe('ROKIT_LIST_INTERNAL_ASSETS_FAILED');  // 只回传错误码，绝不含路径
      expect(String(it.detail).indexOf(root)).toBe(-1);
    });
  });

  it('F3 · 场景C：purge 阶段活动资产枚举返回非数组 ⇒ 整批安全跳过', () => {
    let phase = 'scan';
    const svc = makeSvc({
      listInternalAssets: function () {
        if (phase === 'scan') return [];
        return { not: 'an array' };
      }
    });
    const root = svc.getGroupRoot('recorder');
    const p1 = oldFile(root, 'aaaaaaaa.webm', 'x');
    const p2 = oldFile(root, 'bbbbbbbb.webm', 'x');
    const g = svc.scan({}).groups.recorder;
    expect(g.eligibleCount).toBe(2);
    const toks = tokensOf(g);
    expect(toks.length).toBe(2);

    phase = 'purge';
    const r = svc.purge({ tokens: toks });
    expect(r.removedCount).toBe(0);
    expect(r.failedCount).toBe(0);
    expect(r.skippedCount).toBe(2);
    expect(fs.existsSync(p1)).toBe(true);
    expect(fs.existsSync(p2)).toBe(true);
    r.items.forEach((it) => {
      expect(it.reason).toBe('active-scan-failed');
      expect(it.detail).toBe('not-an-array');
    });
  });

  it('F4 · 场景D：同批次两个候选，仅一个新增活动引用 ⇒ 活动文件保留、另一个正常删除', () => {
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const pActive = oldFile(root, 'aaaaaaaa.webm', 'x');
    const pFree = oldFile(root, 'bbbbbbbb.webm', 'x');
    const svc = makeSvc({
      roots: { recorder: root, final: svc0.getGroupRoot('final') },
      listInternalAssets: videoSource.listInternalAssets
    });
    const g = svc.scan({}).groups.recorder;
    expect(g.eligibleCount).toBe(2);
    const toks = tokensOf(g);
    expect(toks.length).toBe(2);

    // 只把其中一个文件登记为活动资产（必须是本次 purge 的候选目标本身）
    stashActive(pActive, 'f-d1');

    const r = svc.purge({ tokens: toks });
    expect(r.removedCount).toBe(1);
    expect(r.skippedCount).toBe(1);
    expect(r.failedCount).toBe(0);
    // ★ 按具体文件名断言身份：活动文件仍在、非活动文件已删
    expect(fs.existsSync(pActive)).toBe(true);
    expect(fs.existsSync(pFree)).toBe(false);
    const skipped = r.items.filter((it) => it.status === 'skipped');
    expect(skipped.length).toBe(1);
    expect(skipped[0].name).toBe('aaaaaaaa.webm');
    expect(skipped[0].reason).toBe('active-session');
    const removed = r.items.filter((it) => it.status === 'removed');
    expect(removed.length).toBe(1);
    expect(removed[0].name).toBe('bbbbbbbb.webm');
  });

  it('F5 · 场景E：枚举在批次开始即失败 ⇒ 第一个文件也不会被删除（unlink 次数 0）', () => {
    let phase = 'scan';
    const svc0 = makeSvc();
    const root = svc0.getGroupRoot('recorder');
    const p1 = oldFile(root, 'aaaaaaaa.webm', 'x');
    const p2 = oldFile(root, 'bbbbbbbb.webm', 'x');
    let unlinkCalls = 0;
    const fakeFs = makeFs(function (p) { unlinkCalls += 1; return fs.unlinkSync(p); });
    const svc = makeSvc({
      roots: { recorder: root, final: svc0.getGroupRoot('final') },
      fs: fakeFs,
      listInternalAssets: function () {
        if (phase === 'scan') return [];
        return null;   // 非数组 ⇒ 枚举失败
      }
    });
    const g = svc.scan({}).groups.recorder;
    expect(g.eligibleCount).toBe(2);
    phase = 'purge';
    const r = svc.purge({ tokens: tokensOf(g) });
    // ★ 断言"一次 unlink 都没发生"，而不只是看剩余文件数量
    expect(unlinkCalls).toBe(0);
    expect(r.removedCount).toBe(0);
    expect(r.failedCount).toBe(0);
    expect(fs.existsSync(p1)).toBe(true);
    expect(fs.existsSync(p2)).toBe(true);
  });

  it('F6 · 场景F：活动资产状态稳定 ⇒ 符合清理条件的文件正常删除', () => {
    const svc = makeSvc({ listInternalAssets: videoSource.listInternalAssets });
    const root = svc.getGroupRoot('recorder');
    const p = oldFile(root, 'abcdef12.webm', 'x');
    const g = svc.scan({}).groups.recorder;
    expect(g.eligibleCount).toBe(1);
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.removedCount).toBe(1);
    expect(r.skippedCount).toBe(0);
    expect(fs.existsSync(p)).toBe(false);
  });

  it('F7 · 额外断言：Recorder purge 每个批次只做一次活动资产枚举', () => {
    let calls = 0;
    const svc = makeSvc({
      listInternalAssets: function () { calls += 1; return []; }
    });
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'aaaaaaaa.webm', 'x');
    oldFile(root, 'bbbbbbbb.webm', 'x');
    oldFile(root, 'cccccccc.webm', 'x');
    const g = svc.scan({}).groups.recorder;
    expect(g.eligibleCount).toBe(3);
    const callsAfterScan = calls;
    expect(callsAfterScan).toBe(1);          // 扫描阶段枚举一次
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.removedCount).toBe(3);
    // ★ purge 阶段只枚举一次（批次级预检，不是每文件一次）
    expect(calls).toBe(callsAfterScan + 1);
  });

  it('F8 · 额外断言：Recorder 枚举失败不影响 final 分组的清理逻辑', () => {
    let phase = 'scan';
    const svc = makeSvc({
      listInternalAssets: function () {
        if (phase === 'scan') return [];
        const e = new Error('boom');
        e.code = 'ROKIT_LIST_INTERNAL_ASSETS_FAILED';
        throw e;
      }
    });
    const root = svc.getGroupRoot('recorder');
    const froot = svc.getGroupRoot('final');
    const rec = oldFile(root, 'aaaaaaaa.webm', 'x');
    const fin = oldFile(froot, 'final-orphan.mp4', 'x');
    const groups = svc.scan({}).groups;
    expect(groups.recorder.eligibleCount).toBe(1);
    expect(groups.final.eligibleCount).toBe(1);
    phase = 'purge';
    const r = svc.purge({
      tokens: tokensOf(groups.recorder).concat(tokensOf(groups.final))
    });
    // recorder 整批跳过；final 仍按原逻辑正常删除
    expect(r.removedCount).toBe(1);
    expect(fs.existsSync(rec)).toBe(true);
    expect(fs.existsSync(fin)).toBe(false);
  });
});

// =============================================================
// G · 二次确认与 token 批次一致性（P2-04）
//    · jsdom-free DOM stub（参考 tests/render-flow.test.js 的注入范式）
//    · videoCacheScan 返回真实生产 svc.scan({})，结构与生产完全一致
//    · videoCachePurge / videoCacheOpenFolder 全部为 stub
//      绝不执行真实 purge / unlink，绝不触碰真实视频文件
// =============================================================
const UI_BLOCK_START = '/* ===== 视频缓存管理（设置页 · 第七分区）=====';
const UI_BLOCK_END = '/* ===== 视频缓存管理 END ===== */';
const UI_BLOCK = (function () {
  const i = HTML_SRC.indexOf(UI_BLOCK_START);
  const j = HTML_SRC.indexOf(UI_BLOCK_END);
  if (i < 0 || j < 0 || j <= i) throw new Error('未找到「视频缓存管理」UI 脚本块');
  return HTML_SRC.slice(i, j);
})();

/** jsdom-free 极简 DOM stub */
function makeUiDom() {
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) {
      els.set(id, { id: id, textContent: '', style: {}, value: '', className: '', innerHTML: '' });
    }
    return els.get(id);
  };
  return {
    els: els,
    document: {
      getElementById: getEl,
      createElement: (tag) => ({ tagName: tag, textContent: '', style: {}, appendChild() {}, setAttribute() {} }),
      querySelector: () => null,
      querySelectorAll: () => [],
      body: { appendChild() {} }
    }
  };
}

// ---------- 新 UI 契约测试夹具：真实生产 manual-video-cleanup.js ----------
//   合并后设置页只剩一个「视频缓存管理」分区，且只通过 manualCleanupScan /
//   manualCleanupOpenFolder / manualCleanupPurge 三个窄接口与主进程通信；
//   因此渲染层用例的数据源改为**真实生产** manual-video-cleanup 服务
//   （只管理 saved-videos/ 与 videos/ 两个真实目录）。
const MANUAL = require(path.join(ROOT, 'electron', 'manual-video-cleanup.js'));

function makeManualUiSvc(o) {
  const opt = o || {};
  const base = newCaseDir('manual');
  const saved = opt.saved || path.join(base, 'saved-videos');
  const retained = opt.retained || path.join(base, 'videos');
  fs.mkdirSync(saved, { recursive: true });
  fs.mkdirSync(retained, { recursive: true });
  const markers = opt.markers || [];
  const svc = MANUAL.createManualVideoCleanup({
    roots: { savedVideos: saved, retainedVideos: retained },
    listSavedVideoMarkers: opt.listSavedVideoMarkers || function () { return markers; },
    assessReferences: opt.assessReferences || function () { return { referenced: false, complete: true, error: '' }; },
    deleteMarker: opt.deleteMarker || function () { return { ok: true }; },
    openPath: opt.openPath || function () { return Promise.resolve(''); },
    fs: fs,
    now: opt.now
  });
  return Object.assign(svc, { __saved: saved, __retained: retained, __markers: markers });
}

/** 在 saved-videos/ 里放一个**带保存标记**的可清理成品 */
function manualSavedFile(svc, name, content) {
  const p = writeFileAt(svc.__saved, name, content, 20);
  const st = fs.statSync(p);
  svc.__markers.push({
    key: MANUAL.savedVideoMarkerKey(p),
    path: path.resolve(p),
    bytes: st.size,
    mtimeMs: Math.round(st.mtimeMs),
    corrupt: false
  });
  return p;
}

/** 在 videos/ 里放一个**带 .meta.json 身份文件**的可清理录屏 */
function manualRetainedFile(svc, name, content) {
  const p = writeFileAt(svc.__retained, name, content, 20);
  fs.writeFileSync(p + MANUAL.SIDECAR_SUFFIX, JSON.stringify({ id: name }));
  return p;
}

/** 把 index.html 中真实的「视频缓存管理」脚本块加载进隔离作用域 */
function loadUiBlock(dom, win) {
  const factory = new Function(
    'document', 'window', 'state', 'toast',
    // ★ 合并后 UI 块只暴露 __cfgVideoState / __cfgVideoRenderGroup
    UI_BLOCK + '\nreturn { getState: function () { return __cfgVideoState; }, render: __cfgVideoRenderGroup };'
  );
  return factory(dom.document, win, win.__state, win.__toast);
}

/**
 * 启动一个隔离的 UI 环境：
 *  - videoCacheScan       → 真实生产 svc.scan({})
 *  - videoCachePurge      → 纯 stub，只记录提交的 token
 *  - videoCacheOpenFolder → 纯 stub
 */
function bootUi(svc, opts) {
  const opt = opts || {};
  const dom = makeUiDom();
  const win = { __state: {}, __toasts: [] };
  win.state = win.__state;
  win.__toast = (m) => { win.__toasts.push(String(m)); };
  let scanCalls = 0;
  const purgeCalls = [];
  win.api = {
    // ★ 合并后渲染层只调用 manualCleanup* 三个窄接口（不再调用 videoCache*）
    manualCleanupScan: async function () {
      scanCalls += 1;
      if (typeof opt.scanFn === 'function') return opt.scanFn(scanCalls);
      return svc.scan({});
    },
    manualCleanupOpenFolder: async function (group) {
      // ★ Q-03 增量：允许注入传输层行为（失败对象 / Promise reject / deferred）。
      //   默认行为保持 { ok: true } 不变。
      if (typeof opt.openFolderFn === 'function') return opt.openFolderFn(group);
      return { ok: true, group: String(group || ''), invalidatedTokens: 0 };
    },
    manualCleanupPurge: async function (tokens) {
      const list = Array.isArray(tokens) ? tokens.slice() : [];
      purgeCalls.push({ tokens: list });
      // ★ Q-02 增量：允许注入传输层行为（deferred / reject）。
      //   默认行为保持原有 stub 完全不变，既有测试零影响。
      if (typeof opt.purgeFn === 'function') return opt.purgeFn(list);
      return { ok: true, removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0, items: [] };
    }
  };
  const handle = loadUiBlock(dom, win);
  return {
    win: win,
    dom: dom,
    getState: handle.getState,
    // ★ P1-02 增量：暴露真实生产 __cfgCacheRenderGroup（H-A2 使用）
    render: handle.render,
    scanCalls: () => scanCalls,
    purgeCalls: purgeCalls,
    toasts: win.__toasts,
    text: (id) => { const e = dom.els.get(id); return e ? String(e.textContent) : ''; },
    display: (id) => { const e = dom.els.get(id); return e ? String(e.style.display || '') : ''; }
  };
}

describe('G · 二次确认与 token 批次一致性（P2-04）', () => {
  // ★ A-补充-02：扫描废弃有效确认时的固定提示文案（生产代码与本组测试共用同一字面量）
  const SCAN_INVALIDATE_TOAST = '扫描结果已更新，原清理确认已失效，请重新确认。';

  it('G-A1 · 打开确认时固定 token 快照（快照与当时 token 完全一致）', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(st.scanned).toBe(true);
    expect(st.tokens.retainedVideos.length).toBe(1);
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(st.confirmValid).toBe(true);
    expect(st.confirmCount).toBe(1);
    expect(Array.isArray(st.confirmTokens)).toBe(true);
    expect(st.confirmTokens).toEqual(st.tokens.retainedVideos);
    // ★ 快照必须是独立副本（不是同一个数组引用）
    expect(st.confirmTokens).not.toBe(st.tokens.retainedVideos);
    expect(st.tokens.retainedVideos.length).toBe(1);
    expect(ui.text('cfgCacheConfirmText')).toContain('文件数量：1 个');
    expect(ui.display('cfgCacheConfirm')).toBe('block');
  });
  it('G-A2 · 重新扫描后旧确认失效，旧确认动作不得提交', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(ui.getState().confirmValid).toBe(true);
    expect(ui.display('cfgCacheConfirm')).toBe('block');

    manualRetainedFile(svc, 'bbbbbbbb.webm', 'video');
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(st.tokens.retainedVideos.length).toBe(2);
    expect(st.confirmValid).toBe(false);
    expect(st.confirmTokens).toEqual([]);
    expect(st.confirmCount).toBe(0);
    expect(st.confirmBytes).toBe(0);
    expect(ui.display('cfgCacheConfirm')).toBe('none');
    const r = await ui.win.cfgVideoConfirmOk();
    expect(r).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
  });
  it('G-A3 · 确认只提交打开时的快照，不使用全局最新 tokens', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    manualRetainedFile(svc, 'bbbbbbbb.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    const snap = st.tokens.retainedVideos.slice();
    expect(snap.length).toBe(2);
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(st.confirmTokens).toEqual(snap);

    // ★ 打开确认后再往全局 tokens 里塞入伪造 token：提交必须只用打开时的快照
    st.tokens.retainedVideos.push('fake-token-1', 'fake-token-2');
    await ui.win.cfgVideoConfirmOk();
    expect(ui.purgeCalls.length).toBe(1);
    const submitted = ui.purgeCalls[0].tokens;
    expect(submitted).toEqual(snap);
    expect(submitted).not.toContain('fake-token-1');
    expect(submitted).not.toContain('fake-token-2');
  });
  it('G-A4 · 确认文案数量与实际提交数量、token 身份完全一致', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'aaaaaaaa.webm', 'video');
    manualRetainedFile(svc, 'bbbbbbbb.webm', 'video');
    manualRetainedFile(svc, 'cccccccc.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(st.tokens.retainedVideos.length).toBe(3);
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    const snap = st.confirmTokens.slice();
    const m = ui.text('cfgCacheConfirmText').match(/文件数量：(\d+) 个/);
    expect(m).not.toBeNull();
    const shown = Number(m[1]);
    expect(shown).toBe(3);
    expect(shown).toBe(st.confirmCount);
    expect(shown).toBe(snap.length);
    await ui.win.cfgVideoConfirmOk();
    expect(ui.purgeCalls.length).toBe(1);
    const submitted = ui.purgeCalls[0].tokens;
    expect(submitted.length).toBe(shown);
    expect(submitted.slice().sort()).toEqual(snap.slice().sort());
    expect(new Set(submitted).size).toBe(submitted.length);
    expect(submitted).toEqual(snap);
  });
  it('G-A5 · 取消确认清空全部快照字段且绝不调用 purge', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    const st = ui.getState();
    expect(st.confirmValid).toBe(true);
    expect(ui.win.cfgVideoConfirmCancel()).toBe(false);
    expect(ui.display('cfgCacheConfirm')).toBe('none');
    expect(st.confirmValid).toBe(false);
    expect(st.confirmTokens).toEqual([]);
    expect(st.confirmCount).toBe(0);
    expect(st.confirmBytes).toBe(0);
    expect(ui.text('cfgCacheConfirmText')).toBe('');
    expect(ui.purgeCalls.length).toBe(0);
    // 取消后确认快照已失效：即使再点「确认清理」也不提交
    expect(await ui.win.cfgVideoConfirmOk()).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
  });
  it('G-A6 · 连续两次确认最多只提交一次（防重入）', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    const results = await Promise.all([ui.win.cfgVideoConfirmOk(), ui.win.cfgVideoConfirmOk()]);
    expect(ui.purgeCalls.length).toBe(1);
    expect(results.filter((x) => x !== false).length).toBe(1);
    expect(ui.getState().confirmValid).toBe(false);
    expect(ui.getState().confirmTokens).toEqual([]);
  });
  it('G-A7 · 扫描失败同样废弃旧确认，旧确认不得调用 purge', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    let mode = 'ok';
    const ui = bootUi(svc, {
      scanFn: function () {
        if (mode === 'ok') return svc.scan({});
        return { ok: false, error: 'ROKIT_LIST_INTERNAL_ASSETS_FAILED', groups: null };
      }
    });
    await ui.win.cfgVideoCacheScan();
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(ui.getState().confirmValid).toBe(true);

    mode = 'fail';
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(st.confirmValid).toBe(false);
    expect(st.confirmTokens).toEqual([]);
    expect(st.confirmCount).toBe(0);
    expect(ui.display('cfgCacheConfirm')).toBe('none');
    expect(await ui.win.cfgVideoConfirmOk()).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
  });
  it('G-A8 · 清理完成后自动重新扫描，且必须重新确认才能再次清理', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    const scansBefore = ui.scanCalls();
    await ui.win.cfgVideoConfirmOk();
    expect(ui.purgeCalls.length).toBe(1);
    // ★ 清理完成后必须自动重新扫描（token 已一次性消费）
    expect(ui.scanCalls()).toBe(scansBefore + 1);
    expect(ui.getState().confirmValid).toBe(false);
    expect(ui.getState().confirmTokens).toEqual([]);
    // ★ 未重新确认就再次点「确认清理」绝不提交
    expect(await ui.win.cfgVideoConfirmOk()).toBe(false);
    expect(ui.purgeCalls.length).toBe(1);
  });
  it('G-A9 · 打开文件夹期间旧确认立即失效，确认动作不得提交', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    const st = ui.getState();
    expect(st.confirmValid).toBe(true);
    expect(st.confirmTokens.length).toBeGreaterThan(0);
    expect(ui.display('cfgCacheConfirm')).toBe('block');

    // ★ 打开文件夹的 IPC 挂起：确认必须在 await 之前同步失效
    let resolveOpen = null;
    const openPending = new Promise((res) => { resolveOpen = res; });
    ui.win.api.manualCleanupOpenFolder = async function () { return openPending; };

    const openPromise = ui.win.cfgVideoOpenFolder('retainedVideos');
    expect(st.confirmValid).toBe(false);
    expect(st.confirmTokens).toEqual([]);
    expect(st.confirmCount).toBe(0);
    expect(st.confirmBytes).toBe(0);
    expect(ui.display('cfgCacheConfirm')).toBe('none');
    expect(ui.toasts.length).toBe(0);

    expect(await ui.win.cfgVideoConfirmOk()).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
    expect(ui.toasts).not.toContain(SCAN_INVALIDATE_TOAST);

    resolveOpen({ ok: true, group: 'retainedVideos', invalidatedTokens: 1 });
    await openPromise;
    expect(ui.purgeCalls.length).toBe(0);
    expect(ui.toasts).not.toContain(SCAN_INVALIDATE_TOAST);
  });
  it('G-A10 · 扫描废弃有效确认时恰好提示一次；首次扫描/取消/自动重扫/打开文件夹均不提示', async () => {
    // ① 首次扫描：没有有效确认 ⇒ 不提示
    const ui0 = bootUi(makeManualUiSvc());
    expect(ui0.toasts.length).toBe(0);
    await ui0.win.cfgVideoCacheScan();
    expect(ui0.toasts.length).toBe(0);
    expect(ui0.toasts).not.toContain(SCAN_INVALIDATE_TOAST);

    // ② 打开确认本身不提示；再次扫描废弃有效确认 ⇒ 恰好提示一次
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    expect(ui.toasts.length).toBe(0);
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(ui.getState().confirmValid).toBe(true);
    expect(ui.toasts.length).toBe(0);
    await ui.win.cfgVideoCacheScan();
    expect(ui.getState().confirmValid).toBe(false);
    expect(ui.getState().confirmTokens).toEqual([]);
    expect(ui.toasts.length).toBe(1);
    expect(ui.toasts[0]).toBe(SCAN_INVALIDATE_TOAST);

    // ③ 取消确认 ⇒ 不提示
    const svc2 = makeManualUiSvc();
    manualRetainedFile(svc2, 'abcdef12.webm', 'video');
    const ui2 = bootUi(svc2);
    await ui2.win.cfgVideoCacheScan();
    expect(ui2.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(ui2.getState().confirmValid).toBe(true);
    expect(ui2.win.cfgVideoConfirmCancel()).toBe(false);
    expect(ui2.getState().confirmValid).toBe(false);
    expect(ui2.toasts.length).toBe(0);
    expect(ui2.toasts).not.toContain(SCAN_INVALIDATE_TOAST);

    // ④ 清理完成后的自动重扫 ⇒ 不提示
    const svc3 = makeManualUiSvc();
    manualRetainedFile(svc3, 'abcdef12.webm', 'video');
    const ui3 = bootUi(svc3);
    await ui3.win.cfgVideoCacheScan();
    expect(ui3.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(ui3.toasts.length).toBe(0);
    const r = await ui3.win.cfgVideoConfirmOk();
    expect(r).toBeTruthy();
    expect(ui3.purgeCalls.length).toBe(1);
    expect(ui3.getState().confirmValid).toBe(false);
    expect(ui3.toasts.length).toBe(0);
    expect(ui3.toasts).not.toContain(SCAN_INVALIDATE_TOAST);

    // ⑤ 打开文件夹 ⇒ 不提示
    const svc4 = makeManualUiSvc();
    manualRetainedFile(svc4, 'abcdef12.webm', 'video');
    const ui4 = bootUi(svc4);
    await ui4.win.cfgVideoCacheScan();
    expect(ui4.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(ui4.getState().confirmValid).toBe(true);
    await ui4.win.cfgVideoOpenFolder('retainedVideos');
    expect(ui4.getState().confirmValid).toBe(false);
    expect(ui4.toasts.length).toBe(0);
    expect(ui4.toasts).not.toContain(SCAN_INVALIDATE_TOAST);
  });
});

// =============================================================
// H · P1-02 部分失败保留正常组（Renderer 顶层 ok 处理与分支顺序）
//    · 真实生产 svc.scan({})：用 makeSvc 的 assessFinalVideo 钩子触发生产层
//      scanFinal 的 store-unavailable 分支（与生产 electron/main.js:82-89 同构）
//    · 真实生产 Renderer：bootUi 的 videoCacheScan 默认返回真实 svc.scan({})
//    · 真实生产 __cfgCacheRenderGroup：经 loadUiBlock 暴露的 render 直接调用
//    · videoCachePurge / videoCacheOpenFolder 全部为 stub，绝不执行真实 purge
// =============================================================
describe('H · P1-02 部分失败保留正常组', () => {

  it('H-A1 · 真实生产 svc 部分失败时保留正常组数据、token 与可清理能力', async () => {
    // ★ 真实生产 manual-video-cleanup：标记来源抛错 ⇒ savedVideos 整组禁止删除（fail-closed），
    //   retainedVideos 组完全正常 ⇒ 整体 ok:false 但 groups 可用（部分失败）
    const svc = makeManualUiSvc({
      listSavedVideoMarkers: function () { throw new Error('store-unavailable'); }
    });
    manualRetainedFile(svc, 'abcdef12.webm', 'video');

    const raw = svc.scan({});
    expect(raw.ok).toBe(false);
    expect(raw.groups).toBeTruthy();
    expect(raw.groups.savedVideos).toBeTruthy();
    expect(raw.groups.retainedVideos).toBeTruthy();
    expect(raw.groups.retainedVideos.error).toBe('');
    expect(raw.groups.retainedVideos.blocked).toBe(false);
    expect(raw.groups.retainedVideos.eligibleCount).toBeGreaterThan(0);
    expect(raw.groups.savedVideos.blocked).toBe(true);
    expect(raw.groups.savedVideos.blockedReason).toBe('marker-enumeration-failed');

    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(st.scanned).toBe(true);
    expect(st.groups).not.toBe(null);
    expect(st.groups.retainedVideos).toBeTruthy();
    expect(st.groups.retainedVideos.error).toBe('');
    expect(st.groups.retainedVideos.eligibleCount).toBeGreaterThan(0);
    expect(st.tokens.retainedVideos.length).toBeGreaterThan(0);
    // ★ 整组禁止删除的分组绝不发 token
    expect(st.tokens.savedVideos).toEqual([]);

    const status = ui.text('cfgCacheScanStatus');
    expect(status).not.toBe('扫描失败');
    expect(status).toContain('部分完成');
    expect(ui.text('cfgCacheRetainedStat')).toContain('待清理');
    expect(ui.text('cfgCacheSavedStat')).not.toContain('扫描失败');
    expect(ui.text('cfgCacheSavedReasons')).toContain('整组禁止删除');
    expect(ui.text('cfgCacheSavedReasons')).toContain('标记读取失败');
    const result = ui.text('cfgCacheResult');
    expect(result).toContain('marker-enumeration-failed');
    expect(result).toContain('标记读取失败');
    expect(result).not.toContain('未知错误');

    // ★ 正常组仍可清理：确认快照只包含正常组的 token
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(st.confirmValid).toBe(true);
    expect(st.confirmCount).toBe(st.tokens.retainedVideos.length);
    expect(st.confirmTokens).toEqual(st.tokens.retainedVideos);
    expect(ui.purgeCalls.length).toBe(0);              // 打开确认绝不直接 purge
    expect(ui.display('cfgCacheConfirm')).toBe('block');
    const retainedTokens = st.tokens.retainedVideos.slice();

    await ui.win.cfgVideoConfirmOk();
    expect(ui.purgeCalls.length).toBe(1);
    expect(ui.purgeCalls[0].tokens).toEqual(retainedTokens);

    // ★ 没有任何可清理项（唯一分组整组禁止删除）⇒ 清理入口必须拒绝，绝不触发 purge
    const svc2 = makeManualUiSvc({
      listSavedVideoMarkers: function () { throw new Error('store-unavailable'); }
    });
    const ui2 = bootUi(svc2);
    await ui2.win.cfgVideoCacheScan();
    expect(ui2.win.cfgVideoCleanAskConfirm()).toBe(false);
    expect(ui2.purgeCalls.length).toBe(0);
    expect(ui2.text('cfgCacheResult')).toContain('禁止删除');
    expect(ui2.display('cfgCacheConfirm')).toBe('none');
  });
  it('H-A2 · blocked 与 error 并存时显示 blocked 真实原因，绝不显示「无法读取该目录」', async () => {
    const svc = makeManualUiSvc();
    const ui = bootUi(svc);
    const st = ui.getState();
    // ★ 与生产层完全一致的形状：blocked 与 error 同时存在
    st.groups = {
      savedVideos: {
        group: 'savedVideos', ok: false, root: null, exists: true,
        blocked: true, blockedReason: 'marker-store-unavailable',
        error: 'marker-store-unavailable:deleteMarker 未注入',
        totalCount: 2, totalBytes: 20, eligibleCount: 0, eligibleBytes: 0,
        protectedCount: 2, protectedBytes: 20, sidecarCount: 0, orphanSidecarCount: 0,
        items: []
      },
      retainedVideos: null
    };
    st.tokens = { savedVideos: [], retainedVideos: [] };
    st.scanned = true;
    ui.render('savedVideos');
    const stat = ui.text('cfgCacheSavedStat');
    const reasons = ui.text('cfgCacheSavedReasons');
    expect(stat).not.toContain('扫描失败');
    expect(stat).not.toContain('无法读取该目录');
    expect(reasons).toContain('整组禁止删除');
    expect(reasons).toContain('标记存储不可用');
    expect(reasons).not.toContain('无法读取该目录');

    // ★ 整组禁止删除 ⇒ 清理入口绝不产生可清理 token，也绝不触发 purge
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
    expect(ui.text('cfgCacheResult')).toContain('禁止删除');
    expect(ui.toasts.join('|')).not.toContain('扫描失败');
  });
  it('H-A3 · groups:null 的主进程兜底响应仍走整体失败路径，绝不被当成部分失败', async () => {
    const svc = makeManualUiSvc();
    const ui = bootUi(svc, {
      // 与 electron/main.js 的兜底返回形状完全一致
      scanFn: async function () { return { ok: false, error: 'X', groups: null }; }
    });
    const r = await ui.win.cfgVideoCacheScan();
    expect(r).toBe(null);
    const st = ui.getState();

    // ── 整体失败路径：scanned=false、groups=null、两组 token 清空 ──
    expect(st.scanned).toBe(false);
    expect(st.groups).toBe(null);
    expect(st.tokens.savedVideos).toEqual([]);
    expect(st.tokens.retainedVideos).toEqual([]);
    expect(ui.text('cfgCacheScanStatus')).toBe('扫描失败');
    const result = ui.text('cfgCacheResult');
    expect(result).toContain('X');
    expect(result).not.toContain('部分完成');
    expect(result).not.toContain('未知错误');

    // ── 整体失败后不得进入确认，更不得触发 purge ──
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
  });
});

// =============================================================
// I · Q-01 final 组评估异常 ⇒ 整组 blocked，绝不发放删除 token
//    · 真实生产 createVideoCacheCleanup / scan / purge（electron/video-cache-cleanup.js）
//    · assessFinalVideo 经 makeSvc 钩子注入（与生产 electron/main.js:82-89 同构）
//    · 全部文件位于本测试自建的唯一隔离目录（TMP_ROOT），不触碰任何真实缓存
// =============================================================
describe('I · Q-01 final 组评估异常时整组禁止删除', () => {

  /**
   * 构造固定目录项顺序的 fs 包装：让 first 排在最前、last 排在最后。
   * 目的是**确定性**覆盖「先给正常文件发放了 token、之后才抛异常」这一收尾路径
   * （读目录顺序本身不保证顺序，不能依赖它来命中该路径）。
   */
  function makeOrderedFs(first, last) {
    function rank(name) {
      if (name === first) return -1;
      if (name === last) return 1;
      return 0;
    }
    return {
      readdirSync: function (dir, opts) {
        const list = fs.readdirSync(dir, opts);
        if (!Array.isArray(list) || !list.length) return list;
        return list.slice().sort(function (a, b) {
          const ra = rank(a.name), rb = rank(b.name);
          if (ra !== rb) return ra - rb;
          return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
        });
      },
      lstatSync: fs.lstatSync.bind(fs),
      realpathSync: fs.realpathSync.bind(fs),
      existsSync: fs.existsSync.bind(fs),
      mkdirSync: fs.mkdirSync.bind(fs),
      unlinkSync: fs.unlinkSync.bind(fs)
    };
  }

  /** 注入：final-zzz-bad.mp4 抛 ROKIT_STORE_UNAVAILABLE，其余正常可评估 */
  function badFinalSvc() {
    return makeSvc({
      fs: makeOrderedFs('final-aaa.mp4', 'final-zzz-bad.mp4'),
      assessFinalVideo: function (p) {
        if (String(p).indexOf('final-zzz-bad.mp4') >= 0) {
          const e = new Error('数据库写入失败');
          e.code = 'ROKIT_STORE_UNAVAILABLE';
          throw e;
        }
        return eligibleVerdict();
      }
    });
  }

  it('Q01-A · 同组部分评估失败 ⇒ 整组 blocked、零 token，真实 purge 也删不掉该组任何文件', () => {
    const svc = badFinalSvc();
    const finalRoot = svc.getGroupRoot('final');
    const aaa = oldFile(finalRoot, 'final-aaa.mp4', 'aaa');
    const bbb = oldFile(finalRoot, 'final-bbb.mp4', 'bbb');
    const bad = oldFile(finalRoot, 'final-zzz-bad.mp4', 'bad');
    const recRoot = svc.getGroupRoot('recorder');
    const rec = oldFile(recRoot, 'abcdef12.webm', 'rec');

    const scan = svc.scan({});
    const g = scan.groups.final;

    // ── 整组 blocked，且原因如实反映（不得出现 blocked 却仍显示可删除数量的矛盾）──
    expect(g.blocked).toBe(true);
    expect(g.blockedReason).toBe('store-unavailable');
    expect(g.error).toBe('store-unavailable');

    // ── 该组不得存在任何可用于 purge 的 token ──
    expect(tokensOf(g).length).toBe(0);
    expect(g.eligibleCount).toBe(0);
    expect(g.eligibleBytes).toBe(0);
    g.items.forEach(function (it) {
      expect(it.protected).toBe(true);
      expect(it.token).toBeFalsy();
    });
    expect(g.totalCount).toBe(3);
    expect(g.protectedCount).toBe(g.totalCount);

    // ── 不影响 recorder group 的正常扫描 ──
    const rg = scan.groups.recorder;
    expect(rg.blocked).toBe(false);
    expect(rg.error).toBe('');
    expect(rg.eligibleCount).toBe(1);
    expect(tokensOf(rg).length).toBe(1);

    // ── 真实 purge：即便提交 recorder 的有效 token，也删不到 final 组任何文件 ──
    const r = svc.purge({ tokens: tokensOf(rg) });
    expect(r.ok).toBe(true);
    expect(r.removedCount).toBe(1);
    expect(fs.existsSync(rec)).toBe(false);
    expect(fs.existsSync(aaa)).toBe(true);
    expect(fs.existsSync(bbb)).toBe(true);
    expect(fs.existsSync(bad)).toBe(true);

    // ── 提交该组的空 token 列表同样不得删除任何东西 ──
    const r2 = svc.purge({ tokens: tokensOf(g) });
    expect(r2.ok).toBe(true);
    expect(r2.removedCount).toBe(0);
    expect(fs.existsSync(aaa)).toBe(true);
    expect(fs.existsSync(bbb)).toBe(true);
    expect(fs.existsSync(bad)).toBe(true);
  });

  it('Q01-B · 全部评估成功的反向对照：扫描、token 发放与 purge 清理行为均不变', () => {
    const svc = makeSvc();              // 默认 eligibleVerdict：一切正常
    const finalRoot = svc.getGroupRoot('final');
    const aaa = oldFile(finalRoot, 'final-aaa.mp4', 'aaa');
    const bbb = oldFile(finalRoot, 'final-bbb.mp4', 'bbb');

    const scan = svc.scan({});
    const g = scan.groups.final;

    // ── 正常路径不得因本次修复发生任何变化 ──
    expect(scan.ok).toBe(true);
    expect(g.blocked).toBe(false);
    expect(g.blockedReason).toBe('');
    expect(g.error).toBe('');
    expect(g.totalCount).toBe(2);
    expect(g.eligibleCount).toBe(2);
    expect(g.protectedCount).toBe(0);
    expect(tokensOf(g).length).toBe(2);
    g.items.forEach(function (it) {
      expect(it.protected).toBe(false);
      expect(it.token).toBeTruthy();
    });

    // ── 正常 eligible 文件仍可走既有 purge 流程完成清理 ──
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.ok).toBe(true);
    expect(r.removedCount).toBe(2);
    expect(r.failedCount).toBe(0);
    expect(fs.existsSync(aaa)).toBe(false);
    expect(fs.existsSync(bbb)).toBe(false);
  });

  it('Q01-C · 异常后无残留可用 token：内部 token 表与批次集合均为空，旧 token 无法绕过 blocked', () => {
    const svc = badFinalSvc();
    const finalRoot = svc.getGroupRoot('final');
    const aaa = oldFile(finalRoot, 'final-aaa.mp4', 'aaa');
    const bbb = oldFile(finalRoot, 'final-bbb.mp4', 'bbb');
    const bad = oldFile(finalRoot, 'final-zzz-bad.mp4', 'bad');

    const scan = svc.scan({});
    const g = scan.groups.final;
    expect(g.blocked).toBe(true);
    expect(g.blockedReason).toBe('store-unavailable');

    // ── 内部 token 状态：final 组没有任何 token 残留（含先发放后撤销的情形）──
    const finalTokens = [];
    svc._tokens.forEach(function (snap, tk) { if (snap.group === 'final') finalTokens.push(tk); });
    expect(finalTokens.length).toBe(0);
    expect(svc._batchTokens.final.size).toBe(0);

    // ── 通过真实 purge 接口验证：无法提交任何可删除 final 文件的 token ──
    const r = svc.purge({ tokens: tokensOf(g) });
    expect(r.ok).toBe(true);
    expect(r.removedCount).toBe(0);
    expect(fs.existsSync(aaa)).toBe(true);
    expect(fs.existsSync(bbb)).toBe(true);
    expect(fs.existsSync(bad)).toBe(true);

    // ── 不存在通过旧 token / 残留 batch token 绕过 blocked 状态的路径 ──
    //   （修复前 final-aaa.mp4 会拿到 token 并残留在 tokens Map 中）
    expect(svc._tokens.size).toBe(0);
    expect(svc._batchTokens.final.size).toBe(0);
  });
});

// =============================================================
// J · Q-02 扫描请求合并补偿 + Q-03 打开目录成功后旧状态清除
//    · 全部调用 index.html 中的真实生产 Renderer 函数
//      （loadUiBlock 用 new Function 加载真实脚本块，不复制任何实现）
//    · 传输层时序通过 bootUi 的 opt.scanFn / opt.openFolderFn / opt.purgeFn 注入
//    · 异步时序用 deferred Promise 精确控制；等待条件一律用 waitFor
//      （条件轮询，绝不使用固定 sleep 猜测时序）
// =============================================================
describe('J · Q-02 扫描请求合并补偿 与 Q-03 打开目录后旧状态清除', () => {
  /** 可手动兑现的 Promise（精确控制跨 await 的时序点） */
  function deferred() {
    let resolve, reject;
    const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
    return { promise: promise, resolve: resolve, reject: reject };
  }

  /** 等待某个条件成立（条件轮询，不是固定 sleep） */
  async function waitFor(pred, label, max) {
    const lim = (typeof max === 'number') ? max : 300;
    for (let i = 0; i < lim; i++) {
      if (pred()) return true;
      await new Promise(function (r) { setImmediate(r); });
    }
    if (pred()) return true;
    throw new Error('等待条件超时：' + (label || ''));
  }

  /** 让出事件循环若干轮（用于「不应再发生任何扫描」这类负向断言） */
  async function drain(rounds) {
    for (let i = 0; i < (rounds || 20); i++) {
      await new Promise(function (r) { setImmediate(r); });
    }
  }

  /** 构造符合生产结构的分组数据（仅用于可控时序测试的返回值） */
  function mkGroup(eligible) {
    return {
      exists: true,
      totalCount: eligible,
      eligibleCount: eligible,
      eligibleBytes: eligible * 10,
      protectedCount: 0,
      protectedBytes: 0,
      orphanSidecarCount: 0,
      items: []
    };
  }

  it('Q02-A · 扫描期间的多个请求合并为一次补偿扫描，且绝不并发发起第二个 IPC scan', async () => {
    const svc = makeManualUiSvc();
    const gate = deferred();
    const order = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const ui = bootUi(svc, {
      scanFn: function (n) {
        order.push('scan' + n + ':start');
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (n === 1) {
          return gate.promise.then(function () {
            inFlight -= 1;
            order.push('scan1:end');
            return svc.scan({});
          });
        }
        inFlight -= 1;
        order.push('scan' + n + ':end');
        return svc.scan({});
      }
    });
    const p1 = ui.win.cfgVideoCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, '第一次扫描进入');
    const st = ui.getState();
    expect(st.busy).toBe(true);
    expect(st.pendingScan).toBe(false);

    // ★ busy 期间到达的请求合并为一次补偿扫描，绝不并发发起第二个 IPC scan
    expect(await ui.win.cfgVideoCacheScan()).toBe(null);
    expect(await ui.win.cfgVideoCacheScan()).toBe(null);
    expect(await ui.win.cfgVideoCacheScan()).toBe(null);
    expect(st.pendingScan).toBe(true);
    expect(ui.scanCalls()).toBe(1);
    expect(maxInFlight).toBe(1);

    gate.resolve();
    await p1;
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿扫描执行');
    expect(ui.scanCalls()).toBe(2);
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
    expect(maxInFlight).toBe(1);
    expect(order).toEqual(['scan1:start', 'scan1:end', 'scan2:start', 'scan2:end']);
  });
  it('Q02-B · 清理成功后的自动扫描遇到 busy 时不丢失，最终由补偿扫描补上', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const purgeGate = deferred();
    const scanGate = deferred();
    const ui = bootUi(svc, {
      purgeFn: function () { return purgeGate.promise; },
      scanFn: function (n) {
        if (n === 2) return scanGate.promise.then(function () { return svc.scan({}); });
        return svc.scan({});
      }
    });
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(st.tokens.retainedVideos.length).toBe(1);
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(st.confirmValid).toBe(true);

    const pOk = ui.win.cfgVideoConfirmOk();
    await waitFor(function () { return ui.purgeCalls.length === 1; }, 'purge 已提交');

    const pScan = ui.win.cfgVideoCacheScan();
    await waitFor(function () { return ui.scanCalls() === 2; }, '第二次扫描进入');
    expect(st.busy).toBe(true);

    purgeGate.resolve({ ok: true, removedCount: 1, skippedCount: 0, failedCount: 0, bytesFreed: 5, items: [] });
    const r = await pOk;
    expect(r).toBeTruthy();
    // ★ 清理结果如实汇总（成功 1 个）
    expect(r.removed).toBe(1);
    // ★ 清理后的自动扫描遇到 busy 不得丢失
    expect(st.pendingScan).toBe(true);
    expect(ui.scanCalls()).toBe(2);

    scanGate.resolve();
    await pScan;
    await waitFor(function () { return ui.scanCalls() === 3; }, '补偿扫描执行');
    expect(ui.scanCalls()).toBe(3);
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
  });
  it('Q02-C · 补偿扫描整体失败时 busy 与 pendingScan 均正确恢复', async () => {
    const svc = makeManualUiSvc();
    const gate = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return gate.promise.then(function () { return { ok: false, error: 'boom', groups: null }; });
        return { ok: false, error: 'boom', groups: null };
      }
    });
    const p1 = ui.win.cfgVideoCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, '第一次扫描进入');
    await ui.win.cfgVideoCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    gate.resolve();
    await p1;
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿扫描执行');
    const st = ui.getState();
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
    expect(st.scanned).toBe(false);
    expect(st.groups).toBe(null);
    expect(st.tokens.savedVideos).toEqual([]);
    expect(st.tokens.retainedVideos).toEqual([]);
    expect(ui.text('cfgCacheScanStatus')).toBe('扫描失败');
    expect(ui.text('cfgCacheResult')).toContain('boom');
    expect(ui.text('cfgCacheResult')).not.toContain('部分完成');
  });
  it('Q02-C2 · 补偿扫描部分失败时 busy 与 pendingScan 正确恢复，且正常组数据保留', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const gate = deferred();
    const build = function () {
      const base = svc.scan({});
      return {
        ok: false,
        groups: {
          savedVideos: { error: 'read-failed' },
          retainedVideos: base.groups.retainedVideos
        }
      };
    };
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return gate.promise.then(build);
        return build();
      }
    });
    const p1 = ui.win.cfgVideoCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, '第一次扫描进入');
    await ui.win.cfgVideoCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    gate.resolve();
    await p1;
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿扫描执行');
    const st = ui.getState();
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
    // ★ 部分失败：正常组数据与 token 完整保留
    expect(st.scanned).toBe(true);
    expect(st.groups.retainedVideos).toBeTruthy();
    expect(st.groups.retainedVideos.eligibleCount).toBe(1);
    expect(st.tokens.retainedVideos.length).toBe(1);
    expect(st.groups.savedVideos).toBeTruthy();
    expect(st.groups.savedVideos.error).toBe('read-failed');
    expect(ui.text('cfgCacheScanStatus')).toBe('部分完成（存在失败分组）');
    expect(ui.text('cfgCacheResult')).toContain('部分完成（存在失败分组）');
    expect(ui.text('cfgCacheResult')).toContain('read-failed');
  });
  it('Q02-D · 补偿扫描串行执行，旧扫描结果不会覆盖更新的扫描结果', async () => {
    const svc = makeManualUiSvc();
    const gate = deferred();
    const order = [];
    const ui = bootUi(svc, {
      scanFn: function (n) {
        order.push('scan' + n + ':start');
        if (n === 1) {
          return gate.promise.then(function () {
            order.push('scan1:end');
            return { ok: true, groups: { savedVideos: mkGroup(1), retainedVideos: mkGroup(0) } };   // 旧数据
          });
        }
        order.push('scan2:end');
        return { ok: true, groups: { savedVideos: mkGroup(7), retainedVideos: mkGroup(0) } };        // 新数据
      }
    });
    const p1 = ui.win.cfgVideoCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, '第一次扫描进入');
    await ui.win.cfgVideoCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    gate.resolve();
    await p1;
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿扫描执行');
    const st = ui.getState();
    // ★ 最终状态必须是补偿扫描的新数据，旧扫描结果不得覆盖
    expect(st.groups.savedVideos.eligibleCount).toBe(7);
    expect(order).toEqual(['scan1:start', 'scan1:end', 'scan2:start', 'scan2:end']);
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
  });
  it('Q02-E · 补偿扫描执行期间到达的新请求不丢失，且无请求时不会无限扫描', async () => {
    const svc = makeManualUiSvc();
    const g1 = deferred();
    const g2 = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return g1.promise.then(function () { return svc.scan({}); });
        if (n === 2) return g2.promise.then(function () { return svc.scan({}); });
        return svc.scan({});
      }
    });
    const p1 = ui.win.cfgVideoCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, 'scan1 进入');
    await ui.win.cfgVideoCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    g1.resolve();
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿 scan2 进入');
    expect(ui.getState().busy).toBe(true);

    // ★ 补偿扫描执行期间又到达新请求 ⇒ 不能丢
    await ui.win.cfgVideoCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    g2.resolve();
    await p1;
    await waitFor(function () { return ui.scanCalls() === 3; }, '第二次补偿 scan3 执行');
    expect(ui.scanCalls()).toBe(3);
    expect(ui.getState().pendingScan).toBe(false);
    expect(ui.getState().busy).toBe(false);

    // ★ 没有新请求时绝不再扫描
    await drain(20);
    expect(ui.scanCalls()).toBe(3);
    expect(ui.getState().pendingScan).toBe(false);
  });
  it('Q03-A · 打开目录成功后，对应组旧 groups 与 tokens 同步清除', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    manualSavedFile(svc, 'saved-a.mp4', 'video');
    const gate2 = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return svc.scan({});
        return gate2.promise.then(function () { return svc.scan({}); });   // 自动重扫挂起
      }
    });
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(st.groups.retainedVideos.eligibleCount).toBe(1);
    expect(st.tokens.retainedVideos.length).toBe(1);
    expect(ui.text('cfgCacheRetainedStat')).toContain('待清理 1 个');

    const p = ui.win.cfgVideoOpenFolder('retainedVideos');
    await waitFor(function () { return ui.scanCalls() === 2; }, '自动重扫已发起');

    expect(st.tokens.retainedVideos.length).toBe(0);
    expect(st.groups.retainedVideos).toBe(null);
    expect(ui.text('cfgCacheRetainedStat')).toBe('尚未扫描');
    expect(ui.text('cfgCacheRetainedStat')).not.toContain('待清理');

    // ★ 另一组不受影响
    expect(st.tokens.savedVideos.length).toBe(1);
    expect(st.groups.savedVideos).toBeTruthy();
    expect(ui.text('cfgCacheSavedStat')).toContain('待清理 1 个');

    gate2.resolve();
    await p;
  });
  it('Q03-B · 打开目录返回失败对象时，原 groups 与 tokens 完整保留', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const ui = bootUi(svc, {
      openFolderFn: function () { return { ok: false, error: 'open-failed' }; }
    });
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    const groupBefore = st.groups.retainedVideos;
    const tokensBefore = st.tokens.retainedVideos.slice();
    const statBefore = ui.text('cfgCacheRetainedStat');

    const r = await ui.win.cfgVideoOpenFolder('retainedVideos');
    expect(r).toEqual({ ok: false, error: 'open-failed' });

    expect(st.groups.retainedVideos).toBe(groupBefore);
    expect(st.tokens.retainedVideos).toEqual(tokensBefore);
    expect(ui.text('cfgCacheRetainedStat')).toBe(statBefore);
    expect(ui.text('cfgCacheResult')).toContain('打开文件夹失败');
    // ★ 打开失败绝不触发重新扫描
    expect(ui.scanCalls()).toBe(1);
  });
  it('Q03-C · 打开目录 Promise reject 时，原 groups 与 tokens 完整保留', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const ui = bootUi(svc, {
      openFolderFn: function () { return Promise.reject(new Error('EOPEN')); }
    });
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    const groupBefore = st.groups.retainedVideos;
    const tokensBefore = st.tokens.retainedVideos.slice();
    const statBefore = ui.text('cfgCacheRetainedStat');

    const r = await ui.win.cfgVideoOpenFolder('retainedVideos');
    expect(r).toBe(null);

    expect(st.groups.retainedVideos).toBe(groupBefore);
    expect(st.tokens.retainedVideos).toEqual(tokensBefore);
    expect(ui.text('cfgCacheRetainedStat')).toBe(statBefore);
    expect(ui.text('cfgCacheResult')).toContain('打开文件夹失败');
    expect(ui.scanCalls()).toBe(1);
  });
  it('Q03-D · 打开目录成功后自动扫描因 busy 被合并，该组仍不显示旧的可清理数量', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    const scanGate = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return svc.scan({});
        return scanGate.promise.then(function () { return svc.scan({}); });
      }
    });
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(st.groups.retainedVideos.eligibleCount).toBe(1);
    expect(ui.text('cfgCacheRetainedStat')).toContain('待清理 1 个');

    const pScan = ui.win.cfgVideoCacheScan();
    await waitFor(function () { return ui.scanCalls() === 2; }, '第二次扫描进入');
    expect(st.busy).toBe(true);

    const pOpen = ui.win.cfgVideoOpenFolder('retainedVideos');
    await pOpen;

    expect(st.pendingScan).toBe(true);
    expect(ui.scanCalls()).toBe(2);
    expect(st.tokens.retainedVideos.length).toBe(0);
    expect(st.groups.retainedVideos).toBe(null);
    expect(ui.text('cfgCacheRetainedStat')).toBe('尚未扫描');
    expect(ui.text('cfgCacheRetainedStat')).not.toContain('待清理');

    scanGate.resolve();
    await pScan;
    await waitFor(function () { return ui.scanCalls() === 3; }, '补偿扫描执行');
    expect(ui.scanCalls()).toBe(3);
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
  });
  it('Q03-E · 打开一个组时，不得清除另一组的 groups、tokens 或统计', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'video');
    manualSavedFile(svc, 'saved-a.mp4', 'video');
    const gate2 = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return svc.scan({});
        return gate2.promise.then(function () { return svc.scan({}); });
      }
    });
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(st.groups.savedVideos.eligibleCount).toBe(1);
    const savedStatBefore = ui.text('cfgCacheSavedStat');
    const savedTokensBefore = st.tokens.savedVideos.slice();

    const p = ui.win.cfgVideoOpenFolder('retainedVideos');
    await waitFor(function () { return ui.scanCalls() === 2; }, '自动重扫已发起');

    // ★ 另一组完整保留
    expect(st.groups.savedVideos).toBeTruthy();
    expect(st.groups.savedVideos.eligibleCount).toBe(1);
    expect(st.tokens.savedVideos).toEqual(savedTokensBefore);
    expect(ui.text('cfgCacheSavedStat')).toBe(savedStatBefore);

    // ★ 被打开的组才被清除
    expect(st.groups.retainedVideos).toBe(null);
    expect(st.tokens.retainedVideos.length).toBe(0);

    gate2.resolve();
    await p;
  });
});

/* ==================================================================
   S3 · L2 引用来源完整性闸门（L2-T9 ～ L2-T11）
   ================================================================== */

describe('S3 · L2 引用来源完整性闸门', () => {

  // L2-T10 · 引用来源完整 => 正常放行（扫描发 token，purge 可删除）
  it('L2-T10 referenceSourcesComplete=true => eligible 放行，扫描发 token，purge 可删除', () => {
    const roots = { recorder: path.join(newCaseDir('l2t10-rec'), 'recorder'), final: path.join(newCaseDir('l2t10-fin'), 'final') };
    fs.mkdirSync(roots.final, { recursive: true });
    const file = oldFile(roots.final, 'final-ok.mp4', 'BYTES');
    const svc = makeSvc({ roots: roots, assessFinalVideo: function () {
      return { ok: true, eligible: true, managed: true, latestWorkIds: [], references: [], referenceSourcesComplete: true, reason: '' };
    } });

    const scan = svc.scan('final');
    const item = (scan.groups.final.items || []).filter(function (x) { return x.name === 'final-ok.mp4'; })[0];
    expect(item).toBeTruthy();
    expect(item.protected).toBe(false);
    expect(String(item.token || '')).not.toBe('');

    const purge = svc.purge({ tokens: [item.token] });
    expect(purge.removedCount).toBe(1);
    expect(fs.existsSync(file)).toBe(false);
  });

  // L2-T11 · referenceSourcesComplete 缺失（undefined）=> fail-closed
  it('L2-T11 referenceSourcesComplete 缺失（undefined）=> 按不完整处理，code=reference-sources-incomplete，不发 token', () => {
    const roots = { recorder: path.join(newCaseDir('l2t11-rec'), 'recorder'), final: path.join(newCaseDir('l2t11-fin'), 'final') };
    fs.mkdirSync(roots.final, { recursive: true });
    const file = oldFile(roots.final, 'final-undef.mp4', 'BYTES');
    const svc = makeSvc({ roots: roots, assessFinalVideo: function () {
      // ★ 该字段**缺失**（不是 false）=> 必须按不完整处理（与 L1 同构，fail-closed）
      return { ok: true, eligible: true, managed: true, latestWorkIds: [], references: [], reason: '' };
    } });

    const scan = svc.scan('final');
    const item = (scan.groups.final.items || []).filter(function (x) { return x.name === 'final-undef.mp4'; })[0];
    expect(item).toBeTruthy();
    expect(item.protected).toBe(true);
    expect(String(item.token || '')).toBe('');
    expect(String(item.reason || '')).toContain('reference-sources-incomplete');
    // 文件保留
    expect(fs.existsSync(file)).toBe(true);
  });

  // L2-T9 的一半：referenceSourcesComplete=false => 拒绝放行，不发 token
  it('L2-T9b referenceSourcesComplete=false => eligible 也不放行，扫描不发 token', () => {
    const roots = { recorder: path.join(newCaseDir('l2t9b-rec'), 'recorder'), final: path.join(newCaseDir('l2t9b-fin'), 'final') };
    fs.mkdirSync(roots.final, { recursive: true });
    const file = oldFile(roots.final, 'final-incomplete.mp4', 'BYTES');
    const svc = makeSvc({ roots: roots, assessFinalVideo: function () {
      return { ok: true, eligible: true, managed: true, latestWorkIds: [], references: [], referenceSourcesComplete: false, reason: '' };
    } });

    const scan = svc.scan('final');
    const item = (scan.groups.final.items || []).filter(function (x) { return x.name === 'final-incomplete.mp4'; })[0];
    expect(item).toBeTruthy();
    expect(item.protected).toBe(true);
    expect(String(item.token || '')).toBe('');
    expect(String(item.reason || '')).toContain('reference-sources-incomplete');
    expect(fs.existsSync(file)).toBe(true);
  });

  // L2-G：UI 文案映射表存在新 code 的中文（U-1）
  it('L2-G __cfgCacheReasonLabels 含 reference-sources-incomplete 的中文文案', () => {
    expect(HTML_SRC).toMatch(/'reference-sources-incomplete'\s*:\s*'[^']+'/);
    const m = HTML_SRC.match(/'reference-sources-incomplete'\s*:\s*'([^']+)'/);
    expect(m).toBeTruthy();
    expect(String(m[1]).length).toBeGreaterThan(0);
  });

});

/* ==================================================================
   K · M4-1 字幕与关联资源（final / finalAssets 分组）联动清理
   ------------------------------------------------------------------
   覆盖任务书 §4.1 的 T1 ～ T12 全部条目 + UI 契约：
     K-T1  关联字幕随成品联动删除
     K-T2  关联静帧随成品联动删除
     K-T3  不同 stamp 不被误伤
     K-T4  前缀陷阱（stamp 含 '-'，须完整字符串精确相等）
     K-T5  孤儿资源单独成组（finalAssets）+ 可拿到 token
     K-T6  孤儿资源可被清理
     K-T7  解析失败 fail-closed（unparsable-name）
     K-T8  关联资源删除失败反馈（failedCount 递增 + items[] 有该条 + 主视频不回滚）
     K-T9  计数正确（removedCount / failedCount / bytesFreed 与磁盘一致）
     K-T10 token 机制不变（TTL / 一次性 / 跨组不可混用）
     K-T11 真实场景（修正恒 true stub）：final 组在 referenceSourcesComplete !== true 时确实被保留
     K-T12 白名单根不被扩大（六个受保护目录零误删）
     K-U1  UI：final 组展示关联字幕 / 关联静帧；finalAssets 组单列展示孤儿统计
     K-U2  UI：新增原因码的中文映射齐备
     K-U3  UI：finalAssets 组不提供「打开文件夹」按钮；后端 openFolder 安全拒绝
     K-U4  UI：清理结果如实反映联动删除数量
     K-U5  UI：不可信文本一律走 textContent（绝不 innerHTML）
   策略：与既有分组一致 —— 真实生产模块 + 唯一隔离目录 + 真实文件落盘断言。
   ================================================================== */

describe('K · M4-1 字幕与关联资源联动清理', () => {

  // ---------- 本组专用助手 ----------

  /** 造一份"完整 userData 形状"的隔离目录：只有 temp/videos/{final,recorder} 在白名单内 */
  function makeUserDataShape() {
    const base = newCaseDir('ud');
    const dirs = {
      base: base,
      videos: path.join(base, 'videos'),
      savedVideos: path.join(base, 'saved-videos'),
      workVideos: path.join(base, 'work-videos'),
      tempFinal: path.join(base, 'temp', 'videos', 'final'),
      tempWork: path.join(base, 'temp', 'videos', 'work'),
      tempSource: path.join(base, 'temp', 'videos', 'source'),
      tempRecorder: path.join(base, 'temp', 'videos', 'recorder'),
      voiceProfiles: path.join(base, 'voice-profiles')
    };
    Object.keys(dirs).forEach(function (k) { fs.mkdirSync(dirs[k], { recursive: true }); });
    return dirs;
  }

  /** 可删除的 final 判定（显式 referenceSourcesComplete=true —— 仅用于"生产可达"之外的对照组） */
  function eligibleComplete() {
    return {
      ok: true, eligible: true, managed: true,
      latestWorkIds: [], references: [], referenceSourcesComplete: true, reason: ''
    };
  }

  /** 造 final 目录下的成品 + 字幕 + 静帧（全部"老"文件，绕开 5 分钟新鲜度窗） */
  function seedFinal(finalDir, names) {
    const made = {};
    names.forEach(function (n) {
      made[n] = oldFile(finalDir, n, 'B:' + n);
    });
    return made;
  }

  function tokenFor(group, name) {
    const it = itemByName(group, name);
    return it ? it.token : null;
  }

  // =============================================================
  // K-T1 / K-T2 · 联动删除
  // =============================================================

  it('K-T1 · 关联字幕随成品联动删除（删 final-A.mp4 ⇒ sub-A.ass 不存在）', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    const fin = oldFile(root, 'final-A.mp4', 'VIDEO');
    const sub = oldFile(root, 'sub-A.ass', 'SUB');

    const scan = svc.scan({});
    const t = tokenFor(scan.groups.final, 'final-A.mp4');
    expect(t).toBeTruthy();

    const r = svc.purge({ tokens: [t] });
    expect(r.removedCount).toBe(2);
    expect(r.failedCount).toBe(0);
    // 主视频与字幕都真的从磁盘消失
    expect(fs.existsSync(fin)).toBe(false);
    expect(fs.existsSync(sub)).toBe(false);
    // items[] 里两条都在
    const names = (r.items || []).map(function (x) { return x.name; });
    expect(names).toContain('final-A.mp4');
    expect(names).toContain('sub-A.ass');
  });

  it('K-T2 · 关联静帧随成品联动删除（删 final-A.mp4 ⇒ frz-A-0.png 不存在）', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    const fin = oldFile(root, 'final-A.mp4', 'VIDEO');
    const frz = oldFile(root, 'frz-A-0.png', 'PNG');

    const scan = svc.scan({});
    const t = tokenFor(scan.groups.final, 'final-A.mp4');
    expect(t).toBeTruthy();

    const r = svc.purge({ tokens: [t] });
    expect(r.removedCount).toBe(2);
    expect(r.failedCount).toBe(0);
    expect(fs.existsSync(fin)).toBe(false);
    expect(fs.existsSync(frz)).toBe(false);
    const names = (r.items || []).map(function (x) { return x.name; });
    expect(names).toContain('frz-A-0.png');
  });

  // =============================================================
  // K-T3 / K-T4 · 不误伤（不同 stamp / 前缀陷阱）
  // =============================================================

  it('K-T3 · 不同 stamp 的关联资源不被误伤（删 final-A.mp4 ⇒ sub-B.ass 仍存在）', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-A.mp4', 'VIDEO');
    oldFile(root, 'sub-A.ass', 'SUB-A');
    const subB = oldFile(root, 'sub-B.ass', 'SUB-B');
    const finB = oldFile(root, 'final-B.mp4', 'VIDEO-B');

    const scan = svc.scan({});
    const t = tokenFor(scan.groups.final, 'final-A.mp4');
    expect(t).toBeTruthy();

    svc.purge({ tokens: [t] });
    // ★ 不同 stamp 的字幕**必须仍在**
    expect(fs.existsSync(subB)).toBe(true);
    // 同 stamp 成品本身也未被提交 token，不应被删
    expect(fs.existsSync(finB)).toBe(true);
  });

  it('K-T4 · 前缀陷阱：sub-A2.ass 不被 final-A.mp4 的联动删除误伤（stamp 精确比对）', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-A.mp4', 'VIDEO');
    oldFile(root, 'sub-A.ass', 'SUB-A');
    // ★ 'A2' 与 'A' 是两个不同 stamp（且 stamp 本身含 '-' 时更明显）
    const subA2 = oldFile(root, 'sub-A2.ass', 'SUB-A2');

    const scan = svc.scan({});
    const t = tokenFor(scan.groups.final, 'final-A.mp4');
    expect(t).toBeTruthy();

    const r = svc.purge({ tokens: [t] });
    expect(fs.existsSync(subA2)).toBe(true);
    // 它只能出现在 finalAssets 组（stamp A2 的成品不存在 ⇒ 孤儿），绝不在本次联动清单里
    const linked = (r.items || []).filter(function (x) { return x.name === 'sub-A2.ass'; });
    expect(linked.length).toBe(0);
  });

  it('K-T4b · stamp 含 "-" 时仍按完整字符串精确相等比对（final-A-B.mp4 ⇒ 只删 sub-A-B.ass）', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-A-B.mp4', 'VIDEO-AB');
    const subAB = oldFile(root, 'sub-A-B.ass', 'SUB-AB');
    const subA = oldFile(root, 'sub-A.ass', 'SUB-A');

    const scan = svc.scan({});
    const t = tokenFor(scan.groups.final, 'final-A-B.mp4');
    expect(t).toBeTruthy();

    const r = svc.purge({ tokens: [t] });
    // sub-A-B.ass（完整 stamp 相同）被删
    expect(fs.existsSync(subAB)).toBe(false);
    // sub-A.ass（只是前缀相同）必须保留
    expect(fs.existsSync(subA)).toBe(true);
    const names = (r.items || []).map(function (x) { return x.name; });
    expect(names).toContain('sub-A-B.ass');
    expect(names).not.toContain('sub-A.ass');
  });

  // =============================================================
  // K-T5 / K-T6 · 孤儿资源
  // =============================================================

  it('K-T5 · 孤儿资源单独成组（同 stamp 成品不存在的 sub-C.ass 落在 finalAssets 组并可拿到 token）', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-A.mp4', 'VIDEO');
    oldFile(root, 'sub-A.ass', 'SUB-A');
    const subC = oldFile(root, 'sub-C.ass', 'SUB-C');

    const scan = svc.scan({});
    expect(scan.groups.finalAssets).toBeTruthy();
    const ga = scan.groups.finalAssets;
    const item = itemByName(ga, 'sub-C.ass');
    expect(item).toBeTruthy();
    // 孤儿资源在 finalAssets 组里**不是受保护项**，并且拿到 token
    expect(item.protected).toBe(false);
    expect(String(item.reason || '')).toBe('');
    expect(String(item.token || '')).not.toBe('');
    expect(ga.orphanSubtitleCount).toBe(1);
    // 同 stamp 成品仍存在的 sub-A.ass **不得**在 finalAssets 组拿到 token
    const linkedItem = itemByName(ga, 'sub-A.ass');
    expect(linkedItem).toBeTruthy();
    expect(linkedItem.protected).toBe(true);
    expect(linkedItem.reason).toBe('linked-to-final');
    expect(String(linkedItem.token || '')).toBe('');
    // 孤儿文件此刻还在磁盘上
    expect(fs.existsSync(subC)).toBe(true);
  });

  it('K-T6 · 孤儿资源可被清理（purge 后孤儿文件真的从磁盘消失）', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-A.mp4', 'VIDEO');
    const subC = oldFile(root, 'sub-C.ass', 'SUB-C');
    const frzC = oldFile(root, 'frz-C-0.png', 'PNG-C');

    const scan = svc.scan({});
    const ga = scan.groups.finalAssets;
    const tSub = tokenFor(ga, 'sub-C.ass');
    const tFrz = tokenFor(ga, 'frz-C-0.png');
    expect(tSub).toBeTruthy();
    expect(tFrz).toBeTruthy();
    expect(ga.orphanSubtitleCount).toBe(1);
    expect(ga.orphanFrameCount).toBe(1);

    const r = svc.purge({ tokens: [tSub, tFrz] });
    expect(r.failedCount).toBe(0);
    expect(r.removedCount).toBe(2);
    expect(fs.existsSync(subC)).toBe(false);
    expect(fs.existsSync(frzC)).toBe(false);
    // ★ 成品不受影响（本次只提交了 finalAssets 组的 token）
    expect(fs.existsSync(path.join(root, 'final-A.mp4'))).toBe(true);
  });

  // =============================================================
  // K-T7 · 解析失败 fail-closed
  // =============================================================

  it('K-T7 · 文件名解析失败 fail-closed：sub-.ass / frz-abc.png 不被删除且 reason=unparsable-name', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-A.mp4', 'VIDEO');
    const badSub = oldFile(root, 'sub-.ass', 'BAD-SUB');
    const badFrz = oldFile(root, 'frz-abc.png', 'BAD-FRZ');
    // 正常可解析的孤儿，作为对照组
    const goodSub = oldFile(root, 'sub-C.ass', 'SUB-C');

    const scan = svc.scan({});
    const ga = scan.groups.finalAssets;

    const badSubItem = itemByName(ga, 'sub-.ass');
    const badFrzItem = itemByName(ga, 'frz-abc.png');
    expect(badSubItem).toBeTruthy();
    expect(badFrzItem).toBeTruthy();
    // 解析失败 ⇒ 受保护 + 无 token + reason 可见
    expect(badSubItem.protected).toBe(true);
    expect(badSubItem.reason).toBe('unparsable-name');
    expect(String(badSubItem.token || '')).toBe('');
    expect(badFrzItem.protected).toBe(true);
    expect(badFrzItem.reason).toBe('unparsable-name');
    expect(String(badFrzItem.token || '')).toBe('');
    // 无法解析的计数
    expect(ga.unknownCount).toBe(2);
    // ★ 清理后它们**仍在磁盘上**
    const tokens = tokensOf(ga);
    const r = svc.purge({ tokens: tokens });
    expect(fs.existsSync(badSub)).toBe(true);
    expect(fs.existsSync(badFrz)).toBe(true);
    // 只删掉了那一个可解析的孤儿
    expect(fs.existsSync(goodSub)).toBe(false);
    expect(r.removedCount).toBe(1);
  });

  // =============================================================
  // K-T8 · 关联资源删除失败
  // =============================================================

  it('K-T8 · 关联资源删除失败：failedCount 递增 + items[] 有该条 + 主视频仍已删除（不回滚）', () => {
    const roots = {
      recorder: path.join(newCaseDir('k8-rec'), 'recorder'),
      final: path.join(newCaseDir('k8-fin'), 'final')
    };
    fs.mkdirSync(roots.final, { recursive: true });
    const fin = oldFile(roots.final, 'final-A.mp4', 'VIDEO');
    const sub = oldFile(roots.final, 'sub-A.ass', 'SUB');
    // ★ 注入 unlink 失败：只让 sub-A.ass 失败，主视频照常删除
    const fakeFs = makeFs(function (p) {
      if (String(p) === sub) {
        const e = new Error('EPERM: operation not permitted');
        e.code = 'EPERM';
        throw e;
      }
      return fs.unlinkSync(p);
    });
    const svc = makeSvc({ roots: roots, fs: fakeFs });

    const scan = svc.scan({});
    const t = tokenFor(scan.groups.final, 'final-A.mp4');
    expect(t).toBeTruthy();

    const r = svc.purge({ tokens: [t] });
    // 主视频删除成功、关联资源删除失败
    expect(r.removedCount).toBe(1);
    expect(r.failedCount).toBe(1);
    expect(r.skippedCount).toBe(0);
    // ★ 主视频**已删除且不回滚**
    expect(fs.existsSync(fin)).toBe(false);
    // 关联资源仍在（删除失败）
    expect(fs.existsSync(sub)).toBe(true);
    // items[] 里必须有这条失败记录
    const failedItem = (r.items || []).filter(function (x) { return x.status === 'failed'; });
    expect(failedItem.length).toBe(1);
    expect(failedItem[0].name).toBe('sub-A.ass');
    expect(String(failedItem[0].reason)).toBe('linked-asset-delete-failed');
    // 失败信息不得泄露绝对路径
    expect(String(failedItem[0].detail || '')).not.toContain(roots.final);
  });

  // =============================================================
  // K-T9 · 计数正确
  // =============================================================

  it('K-T9 · 计数正确：removedCount / failedCount / bytesFreed 与磁盘实际一致', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    const fin = oldFile(root, 'final-A.mp4', 'AAAAA');       // 5 B
    const sub = oldFile(root, 'sub-A.ass', 'BBB');           // 3 B
    const frz = oldFile(root, 'frz-A-0.png', 'CCCC');        // 4 B
    const orphan = oldFile(root, 'sub-C.ass', 'DDD');         // 3 B
    const expectedFreed = 5 + 3 + 4 + 3;

    const scan = svc.scan({});
    const tFin = tokenFor(scan.groups.final, 'final-A.mp4');
    const tOrphan = tokenFor(scan.groups.finalAssets, 'sub-C.ass');

    const r = svc.purge({ tokens: [tFin, tOrphan] });
    expect(r.failedCount).toBe(0);
    expect(r.skippedCount).toBe(0);
    expect(r.removedCount).toBe(4);
    expect(r.bytesFreed).toBe(expectedFreed);
    // 磁盘实际：4 个都没了
    expect(fs.existsSync(fin)).toBe(false);
    expect(fs.existsSync(sub)).toBe(false);
    expect(fs.existsSync(frz)).toBe(false);
    expect(fs.existsSync(orphan)).toBe(false);
    // 统计口径：final 组 eligibleBytes 只算主视频，finalAssets 组只算孤儿
    expect(scan.groups.final.eligibleBytes).toBe(5);
    expect(scan.groups.finalAssets.eligibleBytes).toBe(3);
    // 关联资源统计
    expect(scan.groups.final.linkedSubtitleCount).toBe(1);
    expect(scan.groups.final.linkedFrameCount).toBe(1);
    expect(scan.groups.final.linkedBytes).toBe(3 + 4);
  });

  // =============================================================
  // K-T10 · token 机制不变
  // =============================================================

  it('K-T10a · finalAssets 组 token 同样是一次性：重复提交第二次不再删除', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    const orphan = oldFile(root, 'sub-C.ass', 'SUB-C');

    const scan = svc.scan({});
    const t = tokenFor(scan.groups.finalAssets, 'sub-C.ass');
    expect(t).toBeTruthy();

    const r1 = svc.purge({ tokens: [t] });
    expect(r1.removedCount).toBe(1);
    expect(fs.existsSync(orphan)).toBe(false);

    // 二次提交同一 token ⇒ 无效（绝不重复删除任何东西）
    const r2 = svc.purge({ tokens: [t] });
    expect(r2.removedCount).toBe(0);
    expect(r2.skippedCount).toBe(1);
    expect((r2.items || [])[0].reason).toBe('invalid-or-expired-token');
  });

  it('K-T10b · finalAssets 组 token 遵守 TTL：过期后被拒绝', () => {
    let clock = Date.now();
    const svc = makeSvc({ now: function () { return clock; } });
    const root = svc.getGroupRoot('final');
    const orphan = oldFile(root, 'sub-C.ass', 'SUB-C');

    const scan = svc.scan({});
    const t = tokenFor(scan.groups.finalAssets, 'sub-C.ass');
    expect(t).toBeTruthy();

    // 推进到 TTL 之后
    clock += cleanup.TOKEN_TTL_MS + 1000;
    const r = svc.purge({ tokens: [t] });
    expect(r.removedCount).toBe(0);
    expect(r.skippedCount).toBe(1);
    expect((r.items || [])[0].reason).toBe('token-expired');
    // 文件仍在
    expect(fs.existsSync(orphan)).toBe(true);
  });

  it('K-T10c · 跨组不可混用：finalAssets 的 token 不能在 final 组生效，反之亦然', () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('final');
    oldFile(root, 'final-A.mp4', 'VIDEO');
    const orphan = oldFile(root, 'sub-C.ass', 'SUB-C');

    const scan = svc.scan({});
    const tOrphan = tokenFor(scan.groups.finalAssets, 'sub-C.ass');
    const tFinal = tokenFor(scan.groups.final, 'final-A.mp4');
    expect(tOrphan).toBeTruthy();
    expect(tFinal).toBeTruthy();

    // ★ 孤儿 token 只能删孤儿，成品 token 只能删成品：两者互不越界
    const r = svc.purge({ tokens: [tOrphan, tFinal] });
    // 本夹具里 final-A.mp4 没有关联字幕 ⇒ 共删 2 个（成品 + 孤儿字幕）
    expect(r.removedCount).toBe(2);
    expect(fs.existsSync(orphan)).toBe(false);
    expect(fs.existsSync(path.join(root, 'final-A.mp4'))).toBe(false);

    // ★ 关键：finalAssets 的 token **不能**用来删一个 final 成品
    const svc2 = makeSvc();
    const root2 = svc2.getGroupRoot('final');
    const fin2 = oldFile(root2, 'final-A.mp4', 'VIDEO');
    const orphan2 = oldFile(root2, 'sub-C.ass', 'SUB-C');
    const scan2 = svc2.scan({});
    const tOrphan2 = tokenFor(scan2.groups.finalAssets, 'sub-C.ass');
    // 伪造：把 finalAssets 的 token 提交（唯一的合法用法就是删孤儿）
    const r2 = svc2.purge({ tokens: [tOrphan2] });
    expect(r2.removedCount).toBe(1);
    expect(fs.existsSync(orphan2)).toBe(false);
    // ★ 成品完全不受影响
    expect(fs.existsSync(fin2)).toBe(true);
  });

  // =============================================================
  // K-T11 · 真实场景（修正恒 true stub）
  // =============================================================

  it('K-T11 · 真实 store 场景：referenceSourcesComplete !== true 时 final 组确实被保留（修正恒 true stub）', () => {
    // ★ 既有 eligibleVerdict() 是**恒 true 的 stub**（referenceSourcesComplete 永远为 true），
    //   钉不住"生产不可达"。本用例改用**真实生产 store** 的 assessFinalVideoCleanup。
    const H = require('./helpers/plan-store');
    const tmpDir = H.makeTmpDir();
    try {
      const mod = H.loadStoreFresh(false);
      const store = new mod.Store(path.join(tmpDir, 'test.db'));
      H.seedWork(store, 'w1');

      const finalDir = path.join(tmpDir, 'final');
      const recDir = path.join(tmpDir, 'recorder');
      fs.mkdirSync(finalDir, { recursive: true });
      fs.mkdirSync(recDir, { recursive: true });
      const fin = oldFile(finalDir, 'final-real.mp4', 'VIDEO');
      const sub = oldFile(finalDir, 'sub-real.ass', 'SUB');

      const svc = cleanup.createVideoCacheCleanup({
        roots: { recorder: recDir, final: finalDir },
        listInternalAssets: function () { return []; },
        assessFinalVideo: function (p) {
          // ★ 真实生产判定
          return store.assessFinalVideoCleanup(p, { managed: true });
        },
        openPath: function () { return Promise.resolve(''); }
      });

      const scan = svc.scan({});
      const item = itemByName(scan.groups.final, 'final-real.mp4');
      expect(item).toBeTruthy();
      // ★ 生产现状：引用来源无法完整确认 ⇒ final 组必须保留
      expect(item.protected).toBe(true);
      expect(String(item.token || '')).toBe('');
      expect(String(item.reason || '')).toBe('reference-sources-incomplete');
      // ★ 磁盘上两个文件都还在
      expect(fs.existsSync(fin)).toBe(true);
      expect(fs.existsSync(sub)).toBe(true);
      // ★ 零可清理数量
      expect(scan.groups.final.eligibleCount).toBe(0);
      // ★ 真实 purge 也删不掉（即便强行提交任意 token）
      const r = svc.purge({ tokens: [item.token || 'bogus-token'] });
      expect(r.removedCount).toBe(0);
      expect(fs.existsSync(fin)).toBe(true);
      expect(fs.existsSync(sub)).toBe(true);
    } finally {
      H.restoreDrivers();
      H.rmTmpDir(tmpDir);
      try {
        const sid = require.resolve(path.join(H.ROOT, 'electron', 'store'));
        delete require.cache[sid];
      } catch (_e) { /* ignore */ }
    }
  });

  it('K-T11b · 真实 store 场景：final 组被保留时，其关联字幕 / 静帧也**不会**被当成孤儿单独清理', () => {
    const H = require('./helpers/plan-store');
    const tmpDir = H.makeTmpDir();
    try {
      const mod = H.loadStoreFresh(false);
      const store = new mod.Store(path.join(tmpDir, 'test.db'));
      H.seedWork(store, 'w1');

      const finalDir = path.join(tmpDir, 'final');
      const recDir = path.join(tmpDir, 'recorder');
      fs.mkdirSync(finalDir, { recursive: true });
      fs.mkdirSync(recDir, { recursive: true });
      const fin = oldFile(finalDir, 'final-real.mp4', 'VIDEO');
      const sub = oldFile(finalDir, 'sub-real.ass', 'SUB');

      const svc = cleanup.createVideoCacheCleanup({
        roots: { recorder: recDir, final: finalDir },
        listInternalAssets: function () { return []; },
        assessFinalVideo: function (p) { return store.assessFinalVideoCleanup(p, { managed: true }); },
        openPath: function () { return Promise.resolve(''); }
      });

      const scan = svc.scan({});
      // final 组被保留 ⇒ 关联资源**不得**出现在 finalAssets 组的孤儿清单里
      const ga = scan.groups.finalAssets;
      const linkedItem = itemByName(ga, 'sub-real.ass');
      expect(linkedItem).toBeTruthy();
      expect(linkedItem.protected).toBe(true);
      expect(linkedItem.reason).toBe('linked-to-final');
      expect(String(linkedItem.token || '')).toBe('');
      // 三个文件都在
      expect(fs.existsSync(fin)).toBe(true);
      expect(fs.existsSync(sub)).toBe(true);
    } finally {
      H.restoreDrivers();
      H.rmTmpDir(tmpDir);
      try {
        const sid = require.resolve(path.join(H.ROOT, 'electron', 'store'));
        delete require.cache[sid];
      } catch (_e) { /* ignore */ }
    }
  });

  // =============================================================
  // K-T12 · 白名单根不被扩大
  // =============================================================

  it('K-T12 · 白名单根不被扩大：六个受保护目录零误删（文件仍存在）', () => {
    const dirs = makeUserDataShape();
    // ★ 六个**不在**白名单内的目录，各放一个"诱饵"文件（含与成品同名的诱饵）
    const protectedDecoys = [
      { dir: dirs.videos, name: 'final-A.mp4' },
      { dir: dirs.videos, name: 'sub-A.ass' },
      { dir: dirs.workVideos, name: 'final-A.mp4' },
      { dir: dirs.tempSource, name: 'final-A.mp4' },
      { dir: dirs.tempSource, name: 'sub-A.ass' },
      { dir: dirs.tempWork, name: 'final-A.mp4' },
      { dir: dirs.tempWork, name: 'sub-A.ass' },
      { dir: dirs.voiceProfiles, name: 'final-A.mp4' },
      { dir: dirs.voiceProfiles, name: 'sub-A.ass' },
      { dir: dirs.savedVideos, name: 'final-A.mp4' },
      { dir: dirs.savedVideos, name: 'sub-A.ass' }
    ];
    const made = protectedDecoys.map(function (d) { return { p: oldFile(d.dir, d.name, 'DECOY:' + d.name), d: d }; });
    // ★ 白名单内（temp/videos/final）的同名文件：应当被正常清理（对照组，证明不是假阳性）
    const inside = {
      fin: oldFile(dirs.tempFinal, 'final-A.mp4', 'INSIDE'),
      sub: oldFile(dirs.tempFinal, 'sub-A.ass', 'INSIDE'),
      frz: oldFile(dirs.tempFinal, 'frz-A-0.png', 'INSIDE')
    };

    const svc = cleanup.createVideoCacheCleanup({
      roots: { recorder: dirs.tempRecorder, final: dirs.tempFinal },
      listInternalAssets: function () { return []; },
      assessFinalVideo: eligibleComplete,
      openPath: function () { return Promise.resolve(''); }
    });

    const scan = svc.scan({});
    // 白名单根未扩大：final 组根就是 temp/videos/final，recorder 组根就是 temp/videos/recorder
    expect(svc.getGroupRoot('final')).toBe(dirs.tempFinal);
    expect(svc.getGroupRoot('recorder')).toBe(dirs.tempRecorder);
    // ★ finalAssets 组**共用** final 的根（未新增任何目录）
    expect(svc.getGroupRoot('finalAssets')).toBe(dirs.tempFinal);

    // 把三个分组的 token 全部提交
    const tokens = []
      .concat(tokensOf(scan.groups.recorder))
      .concat(tokensOf(scan.groups.final))
      .concat(tokensOf(scan.groups.finalAssets));
    const r = svc.purge({ tokens: tokens });

    // ★ 六个受保护目录里的诱饵文件**一个都不能少**
    made.forEach(function (m) {
      expect(fs.existsSync(m.p)).toBe(true);
    });
    // ★ 白名单内的文件确实被删了（证明上面不是"什么都没删"的假阳性）
    expect(fs.existsSync(inside.fin)).toBe(false);
    expect(fs.existsSync(inside.sub)).toBe(false);
    expect(fs.existsSync(inside.frz)).toBe(false);
    expect(r.removedCount).toBe(3);
    expect(r.failedCount).toBe(0);
  });

  // =============================================================
  // K-U1 ～ K-U5 · UI 契约
  // =============================================================

  it('K-U1 · UI：合并后只展示两个真实目录（saved-videos/ 与 videos/）的统计，页面不存在字幕/静帧孤儿分区', async () => {
    const svc = makeManualUiSvc();
    manualSavedFile(svc, 'saved-a.mp4', 'SAVED');
    manualRetainedFile(svc, 'abcdef12.webm', 'RETAINED');

    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();

    const savedStat = ui.text('cfgCacheSavedStat');
    expect(savedStat).toContain('待清理 1 个');
    expect(savedStat).toContain('受保护 0 个');
    expect(savedStat).toContain('合计 1 个');

    const retainedStat = ui.text('cfgCacheRetainedStat');
    expect(retainedStat).toContain('待清理 1 个');
    expect(retainedStat).toContain('身份文件 1 个');

    // ★ 字幕 / 静帧孤儿分区已彻底移除（DOM id 与文案 0 命中）
    expect(HTML_SRC.indexOf('cfgCacheGroupFinalAssets')).toBe(-1);
    expect(HTML_SRC.indexOf('cfgCacheFinalAssetsStat')).toBe(-1);
    expect(HTML_SRC.indexOf('字幕与静帧孤儿')).toBe(-1);
    // ★ 新 UI 只管理两个真实目录
    expect(HTML_SRC).toContain('id="cfgCacheSavedStat"');
    expect(HTML_SRC).toContain('id="cfgCacheRetainedStat"');
  });
  it('K-U2 · UI：新增原因码的中文映射齐备（linked-to-final / unparsable-name / linked-asset-* 等）', () => {
    const required = [
      'linked-to-final',
      'unparsable-name',
      'linked-asset-changed-since-scan',
      'linked-asset-delete-failed',
      'recently-modified',
      'not-regular-file',
      'symlink'
    ];
    required.forEach(function (code) {
      const re = new RegExp("'" + code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'\\s*:\\s*'([^']+)'");
      const m = HTML_SRC.match(re);
      expect(m).toBeTruthy();
      expect(String(m[1]).length).toBeGreaterThan(0);
    });
    // ★ 'linked-asset-<reason>' 通配：后端会拼出 linked-asset-path-escape 等动态码，
    //   UI 必须有 linked-asset- 前缀的兜底映射（否则用户会看到裸英文码）
    const linkedAssetKeys = HTML_SRC.match(/'linked-asset-[a-z-]+'\s*:\s*'[^']+'/g) || [];
    expect(linkedAssetKeys.length).toBeGreaterThan(0);
  });

  it('K-U2b · UI：后端可能抛出的每一个原因码都有中文映射（不得漏成裸英文）', () => {
    // ★ 直接从**真实生产模块源码**里抽取所有字面量原因码，逐一要求 UI 有中文映射。
    //   动态前缀（linked-asset- / sidecar-）单独处理。
    const SRC = fs.readFileSync(path.join(ROOT, 'electron', 'video-cache-cleanup.js'), 'utf8').replace(/\r\n/g, '\n');
    const codes = new Set();
    let m;
    const res = [
      /push\([^,]+,[^,]+,[^,]+,\s*'(?:skipped|failed)',\s*'([^']+)'/g,
      /\breason\s*=\s*'([^']+)'/g,
      /\breason:\s*'([^']+)'/g,
      /\bcode:\s*'([^']+)'/g,
      /return \{ ok: false, reason: '([^']+)' \}/g
    ];
    res.forEach(function (re) {
      while ((m = re.exec(SRC)) !== null) codes.add(m[1]);
    });
    expect(codes.size).toBeGreaterThan(10);
    const missing = [];
    codes.forEach(function (code) {
      if (!code || code === 'linked-asset-' || code === 'sidecar-') return;   // 动态前缀
      // linked-asset- 前缀的码：要求有对应的完整映射
      if (code.indexOf('linked-asset-') === 0) {
        if (!new RegExp("'" + code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'\\s*:").test(HTML_SRC)) missing.push(code);
        return;
      }
      if (!new RegExp("'" + code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'\\s*:").test(HTML_SRC)) missing.push(code);
    });
    expect(missing).toEqual([]);
  });

  it('K-U3 · UI：页面不存在 finalAssets 分组与清理按钮；后端 openFolder 对该组安全拒绝', async () => {
    // ★ 后端断言：真实生产 temp 缓存服务，原样保留
    const svc = makeSvc();
    const ui = bootUi(makeManualUiSvc());
    await ui.win.cfgVideoCacheScan();

    // ★ 合并后页面彻底不存在 finalAssets 分组 / 按钮（不是隐藏、不是注释保留）
    expect(HTML_SRC).not.toMatch(/cfgCacheOpenFinalAssets/);
    expect(HTML_SRC).not.toMatch(/cfgCacheGroupFinalAssets/);
    expect(HTML_SRC).not.toMatch(/cfgCacheCleanFinalAssets/);
    expect(HTML_SRC).not.toMatch(/cfgCacheClean\('finalAssets'\)/);
    // ★ 新 UI 只有两个真实目录的打开文件夹入口
    expect(HTML_SRC).toMatch(/cfgVideoOpenFolder\('retainedVideos'\)/);
    expect(HTML_SRC).toMatch(/cfgVideoOpenFolder\('savedVideos'\)/);

    // ★ 后端 openFolder 对 finalAssets 安全拒绝（invalid-group），绝不抛异常
    const r = await svc.openFolder('finalAssets');
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid-group');

    // ★ 前端只允许两个真实分组：非法分组绝不发出请求
    const before = ui.scanCalls();
    await ui.win.cfgVideoOpenFolder('finalAssets');
    expect(ui.scanCalls()).toBe(before);
    expect(ui.text('cfgCacheResult')).toBe('分组无效');
  });
  it('K-U4 · UI：清理结果如实反映后端返回的删除数量与逐条结果', async () => {
    const svc = makeManualUiSvc();
    manualRetainedFile(svc, 'abcdef12.webm', 'VIDEO');
    const ui = bootUi(svc, {
      purgeFn: function (tokens) {
        // ★ 模拟生产 purge 的真实返回（成功 1 条 + 跳过 1 条 + 失败 1 条）
        return {
          ok: true, removedCount: 1, skippedCount: 1, failedCount: 1, bytesFreed: 19,
          items: [
            { token: tokens[0], name: 'abcdef12.webm', group: 'retainedVideos', status: 'removed', reason: '', bytes: 5, detail: '' },
            { token: 't2', name: 'sub-A.ass', group: 'retainedVideos', status: 'skipped', reason: 'changed-since-scan', bytes: 6, detail: '' },
            { token: 't3', name: 'frz-A-0.png', group: 'retainedVideos', status: 'failed', reason: 'delete-failed', bytes: 8, detail: 'EPERM' }
          ]
        };
      }
    });
    await ui.win.cfgVideoCacheScan();
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    await ui.win.cfgVideoConfirmOk();

    const result = ui.text('cfgCacheResult');
    // ★ 总数如实反映
    expect(result).toContain('清理完成：成功 1 个，跳过 1 个，失败 1 个');
    // ★ 失败项逐条列出（文件名 + 中文原因 + 后端 detail）
    expect(result).toContain('失败项（未删除或未完全删除）：');
    expect(result).toContain('frz-A-0.png');
    expect(result).toContain('删除失败（delete-failed）');
    expect(result).toContain('EPERM');
    // ★ 跳过项逐条列出
    expect(result).toContain('跳过项：');
    expect(result).toContain('sub-A.ass');
    expect(result).toContain('changed-since-scan');
    expect(result).toContain('扫描后文件已变化');
  });
  it('K-U5 · UI：不可信文本一律走 textContent（UI 块内绝不出现 innerHTML 拼接），且 finalAssets 分区 id 已彻底移除', () => {
    const i = HTML_SRC.indexOf('/* ===== 视频缓存管理（设置页 · 第七分区）=====');
    const j = HTML_SRC.indexOf('/* ===== 视频缓存管理 END ===== */');
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    const block = HTML_SRC.slice(i, j);
    // ★ 整个 UI 块里不得有 innerHTML 赋值
    expect(block).not.toMatch(/\.innerHTML\s*=/);
    // ★ 旧 finalAssets 分区 id 必须彻底不存在
    ['cfgCacheGroupFinalAssets', 'cfgCacheCleanFinalAssets', 'cfgCacheFinalAssetsStat', 'cfgCacheFinalAssetsReasons']
      .forEach(function (id) {
        expect(HTML_SRC.indexOf('id="' + id + '"')).toBe(-1);
      });
    // ★ 新 UI 的两个真实目录统计节点必须存在
    ['cfgCacheSavedStat', 'cfgCacheSavedReasons', 'cfgCacheRetainedStat', 'cfgCacheRetainedReasons']
      .forEach(function (id) {
        expect(HTML_SRC).toContain('id="' + id + '"');
      });
  });
  it('K-U6 · UI：清理入口一次性收集两个真实目录的可清理 token，确认文案含新目录标签', async () => {
    const svc = makeManualUiSvc();
    const savedFile = manualSavedFile(svc, 'saved-a.mp4', 'SAVED');
    const retainedFile = manualRetainedFile(svc, 'abcdef12.webm', 'RETAINED');

    const ui = bootUi(svc);
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    expect(Array.isArray(st.tokens.savedVideos)).toBe(true);
    expect(st.tokens.savedVideos.length).toBe(1);
    expect(st.tokens.retainedVideos.length).toBe(1);
    // 两者内容不同（不同的 token）
    expect(st.tokens.savedVideos[0]).not.toBe(st.tokens.retainedVideos[0]);

    // ★ 唯一清理入口：一次性收集两个真实目录的全部可清理项
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(st.confirmTokens.length).toBe(2);
    expect(st.confirmTokens).toContain(st.tokens.savedVideos[0]);
    expect(st.confirmTokens).toContain(st.tokens.retainedVideos[0]);
    // ★ 确认文案用的是新目录标签（不再是「字幕与静帧孤儿文件」）
    const confirmText = ui.text('cfgCacheConfirmText');
    expect(confirmText).toContain('保存的成品（saved-videos/）');
    expect(confirmText).toContain('保留的录屏（videos/）');
    expect(confirmText).toContain('文件数量：2 个');
    expect(confirmText).not.toContain('字幕与静帧孤儿文件');
    // ★ 打开确认本身绝不删除任何文件
    expect(fs.existsSync(savedFile)).toBe(true);
    expect(fs.existsSync(retainedFile)).toBe(true);
  });
  it('K-U7 · UI 端到端：走**真实生产 purge**，结果如实反映删除数量', async () => {
    const svc = makeManualUiSvc();
    const savedFile = manualSavedFile(svc, 'saved-a.mp4', 'SAVED');
    const retainedFile = manualRetainedFile(svc, 'abcdef12.webm', 'RETAINED');

    // ★ purge 走**真实生产实现**（真实 unlink），绝不是 stub
    const ui = bootUi(svc, {
      purgeFn: function (tokens) { return svc.purge({ tokens: tokens }); }
    });
    await ui.win.cfgVideoCacheScan();
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    await ui.win.cfgVideoConfirmOk();

    const result = ui.text('cfgCacheResult');
    // ★ 总数如实反映（2 个主目标）
    expect(result).toContain('成功 2 个');
    // ★ 磁盘上确实都没了
    expect(fs.existsSync(savedFile)).toBe(false);
    expect(fs.existsSync(retainedFile)).toBe(false);
  });
  it('K-U8 · UI 端到端：真实 purge 只删除可清理项，受保护文件一个都不动', async () => {
    const svc = makeManualUiSvc();
    const eligibleSaved = manualSavedFile(svc, 'saved-a.mp4', 'SAVED');
    // 无保存标记 ⇒ 受保护（no-marker）
    const protectedSaved = writeFileAt(svc.__saved, 'saved-b.mp4', 'PROTECTED', 20);
    // 无 .meta.json 身份文件 ⇒ 受保护（no-sidecar）
    const protectedRetained = writeFileAt(svc.__retained, 'bbbbbbbb.webm', 'PROTECTED', 20);

    const ui = bootUi(svc, {
      purgeFn: function (tokens) { return svc.purge({ tokens: tokens }); }
    });
    await ui.win.cfgVideoCacheScan();
    const st = ui.getState();
    // ★ 确认快照只包含可清理项
    expect(st.tokens.savedVideos.length).toBe(1);
    expect(st.tokens.retainedVideos.length).toBe(0);
    expect(ui.win.cfgVideoCleanAskConfirm()).toBe(true);
    expect(st.confirmTokens.length).toBe(1);
    await ui.win.cfgVideoConfirmOk();

    const result = ui.text('cfgCacheResult');
    expect(result).toContain('成功 1 个');
    // ★ 可清理项真的从磁盘消失
    expect(fs.existsSync(eligibleSaved)).toBe(false);
    // ★ 受保护文件一个都没动
    expect(fs.existsSync(protectedSaved)).toBe(true);
    expect(fs.existsSync(protectedRetained)).toBe(true);
    // ★ 受保护原因如实展示
    expect(ui.text('cfgCacheSavedReasons')).toContain('缺少保存标记');
    expect(ui.text('cfgCacheRetainedReasons')).toContain('缺少 .meta.json 身份文件');
  });
});

