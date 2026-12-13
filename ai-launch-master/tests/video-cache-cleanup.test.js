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

  it('E50 · 缓存分区提供扫描 / 打开目录 / 清理 / 二次确认', () => {
    ['cfgCacheScanBtn', 'cfgCacheOpenRecorder', 'cfgCacheOpenFinal', 'cfgCacheCleanRecorder',
      'cfgCacheCleanFinal', 'cfgCacheConfirm', 'cfgCacheConfirmOk', 'cfgCacheConfirmCancel', 'cfgCacheResult']
      .forEach((id) => { expect(HTML_SRC).toContain('id="' + id + '"'); });
  });

  it('E51 · 不可信文本一律走 textContent', () => {
    const i = HTML_SRC.indexOf('function __cfgCacheSetText');
    expect(i).toBeGreaterThan(-1);
    const seg = HTML_SRC.slice(i, i + 400);
    expect(seg).toContain('textContent');
    expect(seg).not.toContain('innerHTML =');
  });

  it('E52 · 取消确认绝不调用 purge', () => {
    const i = HTML_SRC.indexOf('window.cfgCacheConfirmCancel = ');
    const j = HTML_SRC.indexOf('window.cfgCacheConfirmOk = ');
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    expect(HTML_SRC.slice(i, j)).not.toContain('videoCachePurge');
  });

  it('E53 · 点击「清理」只弹确认框，不直接 purge', () => {
    const i = HTML_SRC.indexOf('window.cfgCacheClean = ');
    const j = HTML_SRC.indexOf('window.cfgCacheConfirmCancel = ');
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    const seg = HTML_SRC.slice(i, j);
    expect(seg).not.toContain('videoCachePurge');
    expect(seg).toContain('cfgCacheConfirm');
  });

  it('E54 · 确认后才调用 purge，并在完成后重新扫描', () => {
    const i = HTML_SRC.indexOf('window.cfgCacheConfirmOk = ');
    expect(i).toBeGreaterThan(-1);
    const seg = HTML_SRC.slice(i, i + 1200);
    expect(seg).toContain('videoCachePurge');
    expect(seg).toContain('cfgCacheScan()');
  });

  it('E55 · 扫描失败时明确提示，绝不渲染成空目录', () => {
    const i = HTML_SRC.indexOf('window.cfgCacheScan = ');
    expect(i).toBeGreaterThan(-1);
    const seg = HTML_SRC.slice(i, i + 2000);
    expect(seg).toContain('扫描失败');
    expect(seg).toContain('__cfgCacheState.groups = null');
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
    const i = HTML_SRC.indexOf('window.cfgCacheConfirmOk = ');
    const seg = HTML_SRC.slice(i, i + 1200);
    expect(seg).toContain('tokens: tokens');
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

/** 把 index.html 中真实的「视频缓存管理」脚本块加载进隔离作用域 */
function loadUiBlock(dom, win) {
  const factory = new Function(
    'document', 'window', 'state', 'toast',
    // ★ P1-02 增量：额外暴露真实生产 __cfgCacheRenderGroup，供 H-A2 直接调用
    //   （既有 75 项只使用 getState，行为完全不变）
    UI_BLOCK + '\nreturn { getState: function () { return __cfgCacheState; }, render: __cfgCacheRenderGroup };'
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
    videoCacheScan: async function () {
      scanCalls += 1;
      if (typeof opt.scanFn === 'function') return opt.scanFn(scanCalls);
      return svc.scan({});
    },
    videoCacheOpenFolder: async function (group) {
      // ★ Q-03 增量：允许注入传输层行为（失败对象 / Promise reject / deferred）。
      //   默认行为保持原有 { ok: true } 完全不变，既有测试零影响。
      if (typeof opt.openFolderFn === 'function') return opt.openFolderFn(group);
      return { ok: true };
    },
    videoCachePurge: async function (payload) {
      purgeCalls.push({
        tokens: payload && Array.isArray(payload.tokens) ? payload.tokens.slice() : [],
        protectPath: payload ? payload.protectPath : ''
      });
      // ★ Q-02 增量：允许注入传输层行为（deferred / reject）。
      //   默认行为保持原有 stub 完全不变，既有测试零影响。
      if (typeof opt.purgeFn === 'function') return opt.purgeFn(payload);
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
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgCacheScan();
    const st = ui.getState();
    expect(st.scanned).toBe(true);
    expect(st.tokens.recorder.length).toBe(1);
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    expect(st.confirmValid).toBe(true);
    expect(st.confirmGroup).toBe('recorder');
    expect(st.confirmCount).toBe(1);
    expect(Array.isArray(st.confirmTokens)).toBe(true);
    expect(st.confirmTokens).toEqual(st.tokens.recorder);
    // 快照必须是独立副本，不得引用全局 tokens 数组
    expect(st.confirmTokens).not.toBe(st.tokens.recorder);
    st.confirmTokens.push('MUTATED');
    expect(st.tokens.recorder.length).toBe(1);
    // 文案展示数量必须与快照一致
    expect(ui.text('cfgCacheConfirmText')).toContain('文件数量：1 个');
    expect(ui.display('cfgCacheConfirm')).toBe('block');
  });

  it('G-A2 · 重新扫描后旧确认失效，旧确认动作不得提交', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgCacheScan();
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    expect(ui.getState().confirmValid).toBe(true);
    expect(ui.display('cfgCacheConfirm')).toBe('block');
    // 新增文件后重新扫描（拿到 2 个全新 token）
    oldFile(root, 'bbbbbbbb.webm', 'video');
    await ui.win.cfgCacheScan();
    const st = ui.getState();
    expect(st.tokens.recorder.length).toBe(2);
    expect(st.confirmValid).toBe(false);
    expect(st.confirmGroup).toBe('');
    expect(st.confirmTokens).toEqual([]);
    expect(st.confirmCount).toBe(0);
    expect(st.confirmBytes).toBe(0);
    expect(ui.display('cfgCacheConfirm')).toBe('none');
    // 旧确认动作不得调用 purge
    const r = await ui.win.cfgCacheConfirmOk();
    expect(r).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
  });

  it('G-A3 · 确认只提交打开时的快照，不使用全局最新 tokens', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    oldFile(root, 'bbbbbbbb.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgCacheScan();
    const st = ui.getState();
    const snap = st.tokens.recorder.slice();
    expect(snap.length).toBe(2);
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    expect(st.confirmTokens).toEqual(snap);
    // 人为把全局 tokens 换成另一组 token（模拟被换批）
    st.tokens.recorder = ['fake-token-1', 'fake-token-2'];
    await ui.win.cfgCacheConfirmOk();
    expect(ui.purgeCalls.length).toBe(1);
    const submitted = ui.purgeCalls[0].tokens;
    expect(submitted).toEqual(snap);
    expect(submitted).not.toContain('fake-token-1');
    expect(submitted).not.toContain('fake-token-2');
  });

  it('G-A4 · 确认文案数量与实际提交数量、token 身份完全一致', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'aaaaaaaa.webm', 'video');
    oldFile(root, 'bbbbbbbb.webm', 'video');
    oldFile(root, 'cccccccc.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgCacheScan();
    const st = ui.getState();
    expect(st.tokens.recorder.length).toBe(3);
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    const snap = st.confirmTokens.slice();
    const m = ui.text('cfgCacheConfirmText').match(/文件数量：(\d+) 个/);
    expect(m).not.toBeNull();
    const shown = Number(m[1]);
    expect(shown).toBe(3);
    expect(shown).toBe(st.confirmCount);
    expect(shown).toBe(snap.length);
    await ui.win.cfgCacheConfirmOk();
    expect(ui.purgeCalls.length).toBe(1);
    const submitted = ui.purgeCalls[0].tokens;
    expect(submitted.length).toBe(shown);
    // 身份集合完全一致（顺序无关），不得只比较数量
    expect(submitted.slice().sort()).toEqual(snap.slice().sort());
    expect(new Set(submitted).size).toBe(submitted.length);
    expect(submitted).toEqual(snap);
  });

  it('G-A5 · 取消确认清空全部快照字段且绝不调用 purge', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgCacheScan();
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    const st = ui.getState();
    expect(st.confirmValid).toBe(true);
    expect(ui.win.cfgCacheConfirmCancel()).toBe(false);
    expect(ui.display('cfgCacheConfirm')).toBe('none');
    expect(st.confirmValid).toBe(false);
    expect(st.confirmGroup).toBe('');
    expect(st.confirmTokens).toEqual([]);
    expect(st.confirmCount).toBe(0);
    expect(st.confirmBytes).toBe(0);
    expect(ui.text('cfgCacheConfirmText')).toBe('');
    expect(ui.purgeCalls.length).toBe(0);
    // 取消后执行确认也必须被拒绝
    expect(await ui.win.cfgCacheConfirmOk()).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
  });

  it('G-A6 · 连续两次确认最多只提交一次（防重入）', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgCacheScan();
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    const results = await Promise.all([ui.win.cfgCacheConfirmOk(), ui.win.cfgCacheConfirmOk()]);
    expect(ui.purgeCalls.length).toBe(1);
    expect(results.filter((x) => x !== false).length).toBe(1);
    expect(ui.getState().confirmValid).toBe(false);
    expect(ui.getState().confirmTokens).toEqual([]);
  });

  it('G-A7 · 扫描失败同样废弃旧确认，旧确认不得调用 purge', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    let mode = 'ok';
    const ui = bootUi(svc, {
      scanFn: async function () {
        if (mode === 'ok') return svc.scan({});
        // 全局扫描失败（与主进程兜底返回形状一致）
        return { ok: false, error: 'ROKIT_LIST_INTERNAL_ASSETS_FAILED', groups: null };
      }
    });
    await ui.win.cfgCacheScan();
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    expect(ui.getState().confirmValid).toBe(true);
    mode = 'fail';
    await ui.win.cfgCacheScan();
    const st = ui.getState();
    expect(st.confirmValid).toBe(false);
    expect(st.confirmGroup).toBe('');
    expect(st.confirmTokens).toEqual([]);
    expect(st.confirmCount).toBe(0);
    expect(ui.display('cfgCacheConfirm')).toBe('none');
    expect(await ui.win.cfgCacheConfirmOk()).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
  });

  it('G-A8 · 清理完成后自动重新扫描，且必须重新确认才能再次清理', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);
    await ui.win.cfgCacheScan();
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    const scansBefore = ui.scanCalls();
    await ui.win.cfgCacheConfirmOk();
    expect(ui.purgeCalls.length).toBe(1);
    // 清理完成后必须自动重新扫描
    expect(ui.scanCalls()).toBe(scansBefore + 1);
    // 原确认快照已被消费
    expect(ui.getState().confirmValid).toBe(false);
    expect(ui.getState().confirmTokens).toEqual([]);
    // 重新扫描后必须重新打开确认才能再次清理
    expect(await ui.win.cfgCacheConfirmOk()).toBe(false);
    expect(ui.purgeCalls.length).toBe(1);
  });

  it('G-A9 · 打开文件夹期间旧确认立即失效，确认动作不得提交', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    const ui = bootUi(svc);

    // ── 先建立有效确认快照 ──
    await ui.win.cfgCacheScan();
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    const st = ui.getState();
    expect(st.confirmValid).toBe(true);
    expect(st.confirmTokens.length).toBeGreaterThan(0);
    expect(ui.display('cfgCacheConfirm')).toBe('block');

    // ── 局部 deferred：让 openFolder 保持 pending，制造「打开文件夹」与「旧确认」竞态窗口 ──
    //    仅覆盖本用例内的 videoCacheOpenFolder stub，不改动 bootUi / makeUiDom / loadUiBlock
    let resolveOpen = null;
    const openPending = new Promise((res) => { resolveOpen = res; });
    ui.win.api.videoCacheOpenFolder = async function () { return openPending; };

    // 调用但不 await：cfgCacheOpenFolder 会同步执行到 await 之前，失效必须已经发生
    const openPromise = ui.win.cfgCacheOpenFolder('recorder');

    // ── 旧确认快照必须已失效 ──
    expect(st.confirmValid).toBe(false);
    expect(st.confirmGroup).toBe('');
    expect(st.confirmTokens).toEqual([]);
    expect(st.confirmCount).toBe(0);
    expect(st.confirmBytes).toBe(0);
    expect(ui.display('cfgCacheConfirm')).toBe('none');
    // 打开文件夹本身不得产生任何提示，尤其不得误显示「扫描失效」提示
    expect(ui.toasts.length).toBe(0);

    // ── 竞态窗口内确认必须被拒绝，且绝不得提交 purge ──
    expect(await ui.win.cfgCacheConfirmOk()).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
    // 确认被拒绝时的既有提示允许存在，但绝不能是「扫描失效」提示
    expect(ui.toasts).not.toContain(SCAN_INVALIDATE_TOAST);

    // ── resolve 并等待 openFolder 内部自动重扫完成，避免悬挂 ──
    resolveOpen({ ok: true });
    await openPromise;
    expect(ui.purgeCalls.length).toBe(0);
    expect(ui.toasts).not.toContain(SCAN_INVALIDATE_TOAST);
  });

  it('G-A10 · 扫描废弃有效确认时恰好提示一次；首次扫描/取消/自动重扫/打开文件夹均不提示', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');

    // ── 负向：首次扫描不提示 ──
    {
      const ui = bootUi(svc);
      expect(ui.toasts.length).toBe(0);
      await ui.win.cfgCacheScan();
      expect(ui.toasts.length).toBe(0);
      expect(ui.toasts).not.toContain(SCAN_INVALIDATE_TOAST);
    }

    // ── 正向：有效确认被新扫描废弃 → 恰好提示一次，文案严格匹配 ──
    const ui = bootUi(svc);
    await ui.win.cfgCacheScan();
    expect(ui.toasts.length).toBe(0);
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    expect(ui.getState().confirmValid).toBe(true);
    expect(ui.toasts.length).toBe(0);            // 打开确认弹窗本身不提示

    await ui.win.cfgCacheScan();
    expect(ui.getState().confirmValid).toBe(false);
    expect(ui.getState().confirmTokens).toEqual([]);
    expect(ui.toasts.length).toBe(1);             // 恰好一次：不多不少
    expect(ui.toasts[0]).toBe(SCAN_INVALIDATE_TOAST);

    // ── 负向：用户主动取消确认不提示 ──
    {
      const ui2 = bootUi(svc);
      await ui2.win.cfgCacheScan();
      expect(ui2.win.cfgCacheClean('recorder')).toBe(true);
      expect(ui2.getState().confirmValid).toBe(true);
      expect(ui2.win.cfgCacheConfirmCancel()).toBe(false);
      expect(ui2.getState().confirmValid).toBe(false);
      expect(ui2.toasts.length).toBe(0);
      expect(ui2.toasts).not.toContain(SCAN_INVALIDATE_TOAST);
    }

    // ── 负向：清理完成后的自动重扫不提示 ──
    {
      const ui3 = bootUi(svc);
      await ui3.win.cfgCacheScan();
      expect(ui3.win.cfgCacheClean('recorder')).toBe(true);
      expect(ui3.toasts.length).toBe(0);
      const r = await ui3.win.cfgCacheConfirmOk();
      expect(r).toBeTruthy();
      expect(ui3.purgeCalls.length).toBe(1);
      expect(ui3.getState().confirmValid).toBe(false);
      expect(ui3.toasts.length).toBe(0);          // 自动重扫不得提示
      expect(ui3.toasts).not.toContain(SCAN_INVALIDATE_TOAST);
    }

    // ── 负向：打开文件夹导致确认失效不提示 ──
    {
      const ui4 = bootUi(svc);
      await ui4.win.cfgCacheScan();
      expect(ui4.win.cfgCacheClean('recorder')).toBe(true);
      expect(ui4.getState().confirmValid).toBe(true);
      await ui4.win.cfgCacheOpenFolder('recorder');
      expect(ui4.getState().confirmValid).toBe(false);
      expect(ui4.toasts.length).toBe(0);
      expect(ui4.toasts).not.toContain(SCAN_INVALIDATE_TOAST);
    }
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
    // ── 真实生产路径：assessFinalVideo 抛 ROKIT_STORE_UNAVAILABLE
    //    ⇒ 生产 scanFinal 命中 thrown.code === STORE_UNAVAILABLE_CODE 分支
    const svc = makeSvc({
      assessFinalVideo: function () {
        const e = new Error('store-unavailable');
        e.code = 'ROKIT_STORE_UNAVAILABLE';
        throw e;
      }
    });
    oldFile(svc.getGroupRoot('recorder'), 'abcdef12.webm', 'video');
    oldFile(svc.getGroupRoot('final'), 'final-abc.mp4', 'video');

    // ── 真实生产 svc.scan({})：顶层 ok=false，但 groups 完整 ──
    const raw = svc.scan({});
    expect(raw.ok).toBe(false);
    expect(raw.groups).toBeTruthy();
    expect(raw.groups.recorder).toBeTruthy();
    expect(raw.groups.final).toBeTruthy();
    expect(raw.groups.recorder.error).toBe('');
    expect(raw.groups.recorder.blocked).toBe(false);
    expect(raw.groups.recorder.eligibleCount).toBeGreaterThan(0);
    expect(raw.groups.final.blocked).toBe(true);
    expect(raw.groups.final.blockedReason).toBe('store-unavailable');
    expect(raw.groups.final.error).toBe('store-unavailable');

    // ── 真实生产 Renderer：bootUi 的 videoCacheScan 返回真实 svc.scan({}) ──
    const ui = bootUi(svc);
    await ui.win.cfgCacheScan();
    const st = ui.getState();

    // ── 不得丢弃 groups，也不得整体判定为失败 ──
    expect(st.scanned).toBe(true);
    expect(st.groups).not.toBe(null);
    expect(st.groups.recorder).toBeTruthy();
    expect(st.groups.recorder.error).toBe('');
    expect(st.groups.recorder.eligibleCount).toBeGreaterThan(0);
    expect(st.tokens.recorder.length).toBeGreaterThan(0);

    // ── 页面呈现：正常组统计可见；失败组显示 blocked 真实原因；绝不出现「未知错误」 ──
    const status = ui.text('cfgCacheScanStatus');
    expect(status).not.toBe('扫描失败');
    expect(status).toContain('部分完成');
    expect(ui.text('cfgCacheRecorderStat')).toContain('待清理');
    expect(ui.text('cfgCacheFinalStat')).not.toContain('扫描失败');
    expect(ui.text('cfgCacheFinalReasons')).toContain('整组禁止删除');
    expect(ui.text('cfgCacheFinalReasons')).toContain('数据库未就绪');
    const result = ui.text('cfgCacheResult');
    expect(result).toContain('store-unavailable');
    expect(result).toContain('数据库未就绪');
    expect(result).not.toContain('未知错误');

    // ── 正常组仍可清理：必须走既有 token 快照 + 二次确认机制，绝不绕过确认 ──
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    expect(st.confirmValid).toBe(true);
    expect(st.confirmCount).toBe(st.tokens.recorder.length);
    expect(st.confirmTokens).toEqual(st.tokens.recorder);
    expect(ui.purgeCalls.length).toBe(0);              // 打开确认绝不直接 purge
    expect(ui.display('cfgCacheConfirm')).toBe('block');
    const recTokens = st.tokens.recorder.slice();

    // ── blocked 组不得被清理，也不得发起 purge ──
    expect(ui.win.cfgCacheClean('final')).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
    expect(ui.toasts.join('|')).toContain('禁止删除');

    // ── 确认提交只提交 recorder 的 token，绝不含 blocked 组 ──
    await ui.win.cfgCacheConfirmOk();
    expect(ui.purgeCalls.length).toBe(1);
    expect(ui.purgeCalls[0].tokens).toEqual(recTokens);
  });

  it('H-A2 · blocked 与 error 并存时显示 blocked 真实原因，绝不显示「无法读取该目录」', async () => {
    const svc = makeSvc();
    const ui = bootUi(svc);
    const st = ui.getState();

    // 生产层等价形状：blocked=true 且 error='store-unavailable'（二者必然并存）
    st.scanned = true;
    st.groups = {
      recorder: {
        group: 'recorder', root: 'recorder', exists: true,
        blocked: true, blockedReason: 'store-unavailable', error: 'store-unavailable',
        totalCount: 2, totalBytes: 200, eligibleCount: 0, eligibleBytes: 0,
        protectedCount: 2, protectedBytes: 200, orphanSidecarCount: 0, items: []
      },
      final: null
    };
    st.tokens = { recorder: [], final: [] };

    // ── 调用真实生产 __cfgCacheRenderGroup ──
    ui.render('recorder');
    const stat = ui.text('cfgCacheRecorderStat');
    const reasons = ui.text('cfgCacheRecorderReasons');
    expect(stat).not.toContain('扫描失败');
    expect(stat).not.toContain('无法读取该目录');
    expect(reasons).toContain('整组禁止删除');
    expect(reasons).toContain('数据库未就绪');
    expect(reasons).not.toContain('无法读取该目录');

    // ── blocked 组不得产生可清理 token，也不得触发 purge ──
    expect(ui.win.cfgCacheClean('recorder')).toBe(false);
    expect(ui.purgeCalls.length).toBe(0);
    expect(ui.toasts.join('|')).toContain('禁止删除');
    expect(ui.toasts.join('|')).not.toContain('扫描失败');
  });

  it('H-A3 · groups:null 的主进程兜底响应仍走整体失败路径，绝不被当成部分失败', async () => {
    const svc = makeSvc();
    const ui = bootUi(svc, {
      // 与 electron/main.js:5678 的兜底返回形状完全一致
      scanFn: async function () { return { ok: false, error: 'X', groups: null }; }
    });
    await ui.win.cfgCacheScan();
    const st = ui.getState();

    // ── 整体失败路径：scanned=false、groups=null、两组 token 清空 ──
    expect(st.scanned).toBe(false);
    expect(st.groups).toBe(null);
    expect(st.tokens.recorder).toEqual([]);
    expect(st.tokens.final).toEqual([]);
    expect(ui.text('cfgCacheScanStatus')).toBe('扫描失败');
    const result = ui.text('cfgCacheResult');
    expect(result).toContain('X');
    expect(result).not.toContain('部分完成');
    expect(result).not.toContain('未知错误');

    // ── 不得被识别为部分失败 ⇒ 不得保留任何分组数据，也不得发起 purge ──
    expect(ui.win.cfgCacheClean('recorder')).toBe(false);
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
    const svc = makeSvc();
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
          return gate.promise.then(function (v) {
            inFlight -= 1;
            order.push('scan1:end');
            return v;
          });
        }
        inFlight -= 1;
        order.push('scan' + n + ':end');
        return svc.scan({});
      }
    });

    const p1 = ui.win.cfgCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, '第一次扫描进入');
    const st = ui.getState();
    expect(st.busy).toBe(true);
    expect(st.pendingScan).toBe(false);

    // busy 期间到达 3 个扫描请求
    expect(await ui.win.cfgCacheScan()).toBe(null);
    expect(await ui.win.cfgCacheScan()).toBe(null);
    expect(await ui.win.cfgCacheScan()).toBe(null);

    // ★ 请求不得被静默丢弃：登记为 pending
    expect(st.pendingScan).toBe(true);
    // ★ 绝不并发发起第二个 IPC scan
    expect(ui.scanCalls()).toBe(1);
    expect(maxInFlight).toBe(1);

    gate.resolve(svc.scan({}));
    await p1;
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿扫描执行');

    // ★ 多个请求只补偿执行一次
    expect(ui.scanCalls()).toBe(2);
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
    // ★ 全程串行：旧扫描必然先于新扫描结束
    expect(maxInFlight).toBe(1);
    expect(order).toEqual(['scan1:start', 'scan1:end', 'scan2:start', 'scan2:end']);
  });

  it('Q02-B · 清理成功后的自动扫描遇到 busy 时不丢失，最终由补偿扫描补上', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    const purgeGate = deferred();
    const scanGate = deferred();
    const ui = bootUi(svc, {
      purgeFn: function () { return purgeGate.promise; },
      scanFn: function (n) {
        if (n === 1) return svc.scan({});
        if (n === 2) return scanGate.promise.then(function () { return svc.scan({}); });
        return svc.scan({});
      }
    });

    await ui.win.cfgCacheScan();
    const st = ui.getState();
    expect(st.tokens.recorder.length).toBe(1);
    expect(ui.win.cfgCacheClean('recorder')).toBe(true);
    expect(st.confirmValid).toBe(true);

    // 提交清理（purge 挂起）
    const pOk = ui.win.cfgCacheConfirmOk();
    await waitFor(function () { return ui.purgeCalls.length === 1; }, 'purge 已提交');

    // 清理挂起期间用户点「重新扫描」⇒ busy = true
    const pScan = ui.win.cfgCacheScan();
    await waitFor(function () { return ui.scanCalls() === 2; }, '第二次扫描进入');
    expect(st.busy).toBe(true);

    // 释放 purge ⇒ confirmOk 走到自动重扫 ⇒ 该请求被 busy 合并
    purgeGate.resolve({ ok: true, removedCount: 1, skippedCount: 0, failedCount: 0, bytesFreed: 10, items: [] });
    const r = await pOk;
    // ★ 返回值语义不变：仍是 purge 的结果对象
    expect(r).toBeTruthy();
    expect(r.ok).toBe(true);
    // ★ 自动扫描请求没有被丢弃，而是登记为 pending
    expect(st.pendingScan).toBe(true);
    // ★ 未并发发起第三个 IPC scan
    expect(ui.scanCalls()).toBe(2);

    // 释放用户扫描 ⇒ 由它的 finally 触发补偿扫描
    scanGate.resolve();
    await pScan;
    await waitFor(function () { return ui.scanCalls() === 3; }, '补偿扫描执行');

    expect(ui.scanCalls()).toBe(3);
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
  });

  it('Q02-C · 补偿扫描整体失败时 busy 与 pendingScan 均正确恢复', async () => {
    const svc = makeSvc();
    const gate = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return gate.promise.then(function () { return svc.scan({}); });
        // 补偿扫描：主进程兜底形状 ⇒ 整体失败
        return { ok: false, error: 'boom', groups: null };
      }
    });

    const p1 = ui.win.cfgCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, '第一次扫描进入');
    await ui.win.cfgCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    gate.resolve(svc.scan({}));
    await p1;
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿扫描执行');

    const st = ui.getState();
    // ★ busy / pending 必须复位，不能卡死
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
    // ★ L1 整体失败行为保持不变
    expect(st.scanned).toBe(false);
    expect(st.groups).toBe(null);
    expect(st.tokens.recorder).toEqual([]);
    expect(st.tokens.final).toEqual([]);
    expect(ui.text('cfgCacheScanStatus')).toBe('扫描失败');
    expect(ui.text('cfgCacheResult')).toContain('boom');
    expect(ui.text('cfgCacheResult')).not.toContain('部分完成');
  });

  it('Q02-C2 · 补偿扫描部分失败时 busy 与 pendingScan 正确恢复，且正常组数据保留', async () => {
    const svc = makeSvc();
    const root = svc.getGroupRoot('recorder');
    oldFile(root, 'abcdef12.webm', 'video');
    const gate = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return gate.promise.then(function () { return svc.scan({}); });
        // 补偿扫描：recorder 正常、final 组失败 ⇒ 顶层 ok !== true
        const base = svc.scan({});
        return { ok: false, groups: { recorder: base.groups.recorder, final: { error: 'read-failed' } } };
      }
    });

    const p1 = ui.win.cfgCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, '第一次扫描进入');
    await ui.win.cfgCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    gate.resolve(svc.scan({}));
    await p1;
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿扫描执行');

    const st = ui.getState();
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
    // ★ L2 部分失败行为保持不变：正常组数据与 token 必须保留
    expect(st.scanned).toBe(true);
    expect(st.groups.recorder).toBeTruthy();
    expect(st.groups.recorder.eligibleCount).toBe(1);
    expect(st.tokens.recorder.length).toBe(1);
    expect(st.groups.final).toBeTruthy();
    expect(st.groups.final.error).toBe('read-failed');
    expect(ui.text('cfgCacheScanStatus')).toBe('部分完成（存在失败分组）');
    expect(ui.text('cfgCacheResult')).toContain('部分完成（存在失败分组）');
    expect(ui.text('cfgCacheResult')).toContain('read-failed');
  });

  it('Q02-D · 补偿扫描串行执行，旧扫描结果不会覆盖更新的扫描结果', async () => {
    const svc = makeSvc();
    const gate = deferred();
    const order = [];
    const ui = bootUi(svc, {
      scanFn: function (n) {
        order.push('scan' + n + ':start');
        if (n === 1) {
          return gate.promise.then(function () {
            order.push('scan1:end');
            return { ok: true, groups: { recorder: mkGroup(1), final: mkGroup(0) } };   // 旧数据
          });
        }
        order.push('scan' + n + ':end');
        return { ok: true, groups: { recorder: mkGroup(7), final: mkGroup(0) } };        // 新数据
      }
    });

    const p1 = ui.win.cfgCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, '第一次扫描进入');
    await ui.win.cfgCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    gate.resolve(null);
    await p1;
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿扫描执行');

    const st = ui.getState();
    // ★ 最终状态必须来自后发（更新）的补偿扫描
    expect(st.groups.recorder.eligibleCount).toBe(7);
    // ★ 严格串行：旧扫描先结束，新扫描后开始 ⇒ 不存在旧结果覆盖新结果的可能
    expect(order).toEqual(['scan1:start', 'scan1:end', 'scan2:start', 'scan2:end']);
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
  });

  it('Q02-E · 补偿扫描执行期间到达的新请求不丢失，且无请求时不会无限扫描', async () => {
    const svc = makeSvc();
    const g1 = deferred();
    const g2 = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return g1.promise.then(function () { return svc.scan({}); });
        if (n === 2) return g2.promise.then(function () { return svc.scan({}); });
        return svc.scan({});
      }
    });

    const p1 = ui.win.cfgCacheScan();
    await waitFor(function () { return ui.scanCalls() === 1; }, 'scan1 进入');
    await ui.win.cfgCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    // 释放 scan1 ⇒ 其 finally 发起补偿 scan2（scan2 继续挂起）
    g1.resolve();
    await waitFor(function () { return ui.scanCalls() === 2; }, '补偿 scan2 进入');
    expect(ui.getState().busy).toBe(true);

    // 补偿扫描进行中又到达一个请求
    await ui.win.cfgCacheScan();
    expect(ui.getState().pendingScan).toBe(true);

    // 释放 scan2 ⇒ 由补偿扫描自己的 finally 再消费一次 pending
    g2.resolve();
    await p1;
    await waitFor(function () { return ui.scanCalls() === 3; }, '第二次补偿 scan3 执行');

    expect(ui.scanCalls()).toBe(3);
    expect(ui.getState().pendingScan).toBe(false);
    expect(ui.getState().busy).toBe(false);

    // ★ 没有新请求时不得继续扫描（杜绝无限扫描）
    await drain(20);
    expect(ui.scanCalls()).toBe(3);
    expect(ui.getState().pendingScan).toBe(false);
  });

  it('Q03-A · 打开目录成功后，对应组旧 groups 与 tokens 同步清除', async () => {
    const svc = makeSvc();
    oldFile(svc.getGroupRoot('recorder'), 'abcdef12.webm', 'video');
    oldFile(svc.getGroupRoot('final'), 'final-bbbb.mp4', 'mp4');
    const gate2 = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return svc.scan({});
        return gate2.promise.then(function () { return svc.scan({}); });   // 自动重扫挂起
      }
    });

    await ui.win.cfgCacheScan();
    const st = ui.getState();
    expect(st.groups.recorder.eligibleCount).toBe(1);
    expect(st.tokens.recorder.length).toBe(1);
    expect(ui.text('cfgCacheRecorderStat')).toContain('待清理 1 个');

    const p = ui.win.cfgCacheOpenFolder('recorder');
    await waitFor(function () { return ui.scanCalls() === 2; }, '自动重扫已发起');

    // ★ 成功路径：对应组 groups / tokens 同步清除
    expect(st.tokens.recorder.length).toBe(0);
    expect(st.groups.recorder).toBe(null);
    // ★ 旧的「待清理 N 个」统计立即消失
    expect(ui.text('cfgCacheRecorderStat')).toBe('尚未扫描');
    expect(ui.text('cfgCacheRecorderStat')).not.toContain('待清理');
    // ★ 另一组不受影响
    expect(st.tokens.final.length).toBe(1);
    expect(st.groups.final).toBeTruthy();
    expect(ui.text('cfgCacheFinalStat')).toContain('待清理 1 个');

    gate2.resolve();
    await p;
  });

  it('Q03-B · 打开目录返回失败对象时，原 groups 与 tokens 完整保留', async () => {
    const svc = makeSvc();
    oldFile(svc.getGroupRoot('recorder'), 'abcdef12.webm', 'video');
    const ui = bootUi(svc, {
      openFolderFn: function () { return { ok: false, error: 'open-failed' }; }
    });

    await ui.win.cfgCacheScan();
    const st = ui.getState();
    const groupBefore = st.groups.recorder;
    const tokensBefore = st.tokens.recorder.slice();
    const statBefore = ui.text('cfgCacheRecorderStat');

    const r = await ui.win.cfgCacheOpenFolder('recorder');
    expect(r).toEqual({ ok: false, error: 'open-failed' });

    // ★ 失败路径不得清除任何状态
    expect(st.groups.recorder).toBe(groupBefore);
    expect(st.tokens.recorder).toEqual(tokensBefore);
    expect(ui.text('cfgCacheRecorderStat')).toBe(statBefore);
    expect(ui.text('cfgCacheResult')).toContain('打开文件夹失败');
    // ★ 失败路径不触发自动重扫
    expect(ui.scanCalls()).toBe(1);
  });

  it('Q03-C · 打开目录 Promise reject 时，原 groups 与 tokens 完整保留', async () => {
    const svc = makeSvc();
    oldFile(svc.getGroupRoot('recorder'), 'abcdef12.webm', 'video');
    const ui = bootUi(svc, {
      openFolderFn: function () { return Promise.reject(new Error('ipc down')); }
    });

    await ui.win.cfgCacheScan();
    const st = ui.getState();
    const groupBefore = st.groups.recorder;
    const tokensBefore = st.tokens.recorder.slice();
    const statBefore = ui.text('cfgCacheRecorderStat');

    const r = await ui.win.cfgCacheOpenFolder('recorder');
    expect(r).toBe(null);

    // ★ reject 路径同样不得清除任何状态
    expect(st.groups.recorder).toBe(groupBefore);
    expect(st.tokens.recorder).toEqual(tokensBefore);
    expect(ui.text('cfgCacheRecorderStat')).toBe(statBefore);
    expect(ui.text('cfgCacheResult')).toContain('打开文件夹失败');
    expect(ui.scanCalls()).toBe(1);
  });

  it('Q03-D · 打开目录成功后自动扫描因 busy 被合并，该组仍不显示旧的可清理数量', async () => {
    const svc = makeSvc();
    oldFile(svc.getGroupRoot('recorder'), 'abcdef12.webm', 'video');
    const scanGate = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return svc.scan({});
        return scanGate.promise.then(function () { return svc.scan({}); });
      }
    });

    await ui.win.cfgCacheScan();
    const st = ui.getState();
    expect(st.groups.recorder.eligibleCount).toBe(1);
    expect(ui.text('cfgCacheRecorderStat')).toContain('待清理 1 个');

    // 让一次扫描处于飞行中 ⇒ busy = true
    const pScan = ui.win.cfgCacheScan();
    await waitFor(function () { return ui.scanCalls() === 2; }, '第二次扫描进入');
    expect(st.busy).toBe(true);

    const pOpen = ui.win.cfgCacheOpenFolder('recorder');
    await pOpen;

    // ★ 自动重扫被 busy 合并（pending 登记），但旧统计必须已被清除
    expect(st.pendingScan).toBe(true);
    expect(ui.scanCalls()).toBe(2);
    expect(st.tokens.recorder.length).toBe(0);
    expect(st.groups.recorder).toBe(null);
    expect(ui.text('cfgCacheRecorderStat')).toBe('尚未扫描');
    expect(ui.text('cfgCacheRecorderStat')).not.toContain('待清理');

    // 释放飞行中的扫描 ⇒ 由它的 finally 补上补偿扫描
    scanGate.resolve();
    await pScan;
    await waitFor(function () { return ui.scanCalls() === 3; }, '补偿扫描执行');
    expect(ui.scanCalls()).toBe(3);
    expect(st.busy).toBe(false);
    expect(st.pendingScan).toBe(false);
  });

  it('Q03-E · 打开一个组时，不得清除另一组的 groups、tokens 或统计', async () => {
    const svc = makeSvc();
    oldFile(svc.getGroupRoot('recorder'), 'abcdef12.webm', 'video');
    oldFile(svc.getGroupRoot('final'), 'final-bbbb.mp4', 'mp4');
    const gate2 = deferred();
    const ui = bootUi(svc, {
      scanFn: function (n) {
        if (n === 1) return svc.scan({});
        return gate2.promise.then(function () { return svc.scan({}); });
      }
    });

    await ui.win.cfgCacheScan();
    const st = ui.getState();
    expect(st.groups.final.eligibleCount).toBe(1);
    const finalStatBefore = ui.text('cfgCacheFinalStat');
    const finalTokensBefore = st.tokens.final.slice();

    const p = ui.win.cfgCacheOpenFolder('recorder');
    await waitFor(function () { return ui.scanCalls() === 2; }, '自动重扫已发起');

    // ★ 打开的是 recorder，final 组必须完好无损
    expect(st.groups.final).toBeTruthy();
    expect(st.groups.final.eligibleCount).toBe(1);
    expect(st.tokens.final).toEqual(finalTokensBefore);
    expect(ui.text('cfgCacheFinalStat')).toBe(finalStatBefore);
    // ★ 被打开的那一组确实被清除
    expect(st.groups.recorder).toBe(null);
    expect(st.tokens.recorder.length).toBe(0);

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
