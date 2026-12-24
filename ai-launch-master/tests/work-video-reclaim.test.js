// Rokit · 删除作品时的关联视频引用检查与安全回收（第四批）—— 定向测试
//
// 覆盖需求第六节的 16 个验证点：
//   1  最后一个引用者删除 → 作品 + work-videos 视频均删除
//   2  两个作品引用同一视频 → 删其中一个只删其作品数据（视频保留）
//   3  三个作品共享视频 → 删任意两个后视频仍存在
//   4  最后一个真实作品删除，但草稿映射仍引用 → 视频保留
//   5  无关联视频 → 正常删除作品
//   6  temp/videos/final/ 的视频绝不删除
//   7  saved-videos/、videos/ 的视频绝不删除
//   8  路径穿越拒绝
//   9  符号链接拒绝
//  10  目录本身拒绝
//  11  非普通文件拒绝
//  12  文件删除失败 → 作品数据仍保持已删除，返回明确结果
//  13  作品数据删除失败 → 绝不删除文件
//  14  弹窗前查询与实际删除时状态不一致 → 以主进程执行时的最新状态为准
//  15  seedWorks() 静默删除不弹确认框
//  16  旧 works:delete IPC 与 store.deleteWork() 返回语义不变
//
// 全部使用**隔离临时目录 + mock store**，绝不触碰生产数据库 / 真实媒体。

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
const HTML_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const STORE_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');

// ---------- 通用：按花括号配平切出具名函数 ----------
function extractFn(src, header) {
  const start = src.indexOf(header);
  if (start < 0) throw new Error('源码中找不到：' + header);
  const open = src.indexOf('{', start);
  if (open < 0) throw new Error('缺少花括号：' + header);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('花括号不配平：' + header);
}

// ---------- 真实 store 侧的统一引用枚举实现（从 store.js 抽取，**不写测试副本**）----------
//   collectAssetReferences / _collectPlanVideoReferences / _pubsVideoPathAvailable
//   都是 store.js 的真实方法；这里只把它们从源码里切出来，绑定到 mock store 上执行，
//   保证「删除作品链路新增的 plan / pubs / active 检查」跑的是**生产实现**。
const STORE_REF_FNS = (function () {
  const src = [
    "const FINAL_VIDEO_KEY_PREFIX = 'finalVideo:';",
    'function ' + extractFn(STORE_SRC, '_collectPlanVideoReferences(target) {'),
    'function ' + extractFn(STORE_SRC, '_pubsVideoPathAvailable() {'),
    'function ' + extractFn(STORE_SRC, 'collectAssetReferences(videoPath, opts) {')
  ].join('\n');
  const factory = new Function('path', src + '\nreturn {'
    + ' collectAssetReferences: collectAssetReferences,'
    + ' _collectPlanVideoReferences: _collectPlanVideoReferences,'
    + ' _pubsVideoPathAvailable: _pubsVideoPathAvailable };');
  return factory(path);
})();

let ud = '';
let finalDir = '';    // <ud>/temp/videos/final
let workDir = '';     // <ud>/work-videos
let savedDir = '';    // <ud>/saved-videos
let videosDir = '';   // <ud>/videos

beforeEach(function () {
  ud = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-reclaim-'));
  finalDir = path.join(ud, 'temp', 'videos', 'final');
  workDir = path.join(ud, 'work-videos');
  savedDir = path.join(ud, 'saved-videos');
  videosDir = path.join(ud, 'videos');
  fs.mkdirSync(finalDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(savedDir, { recursive: true });
  fs.mkdirSync(videosDir, { recursive: true });
});

afterEach(function () {
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_e) {}
});

// ---------- 主进程函数集合（注入 app / fs / path / store / crypto 后执行生产源码） ----------
function loadMainFns(opts) {
  const o = opts || {};
  const src = [
    "const FINAL_VIDEO_KEY_PREFIX = 'finalVideo:';",
    extractFn(MAIN_SRC, 'function managedFinalVideoRoots()'),
    extractFn(MAIN_SRC, 'function isInsideManagedFinalDir(resolvedPath, roots)'),
    extractFn(MAIN_SRC, 'function resolveFinalVideoFile(filePath)'),
    extractFn(MAIN_SRC, 'function normalizeVideoOwnerId(workId)'),
    extractFn(MAIN_SRC, 'function workVideosDir()'),
    extractFn(MAIN_SRC, 'function _fileSha256(filePath)'),
    extractFn(MAIN_SRC, 'function _findArchivedBySha256(sha, dir, srcSize)'),
    extractFn(MAIN_SRC, 'function _uniqueArchivePath(dir, fileName)'),
    extractFn(MAIN_SRC, 'function archiveFinalVideoForWork(workId, videoPath)'),
    extractFn(MAIN_SRC, 'function _normVideoPath(p)'),
    extractFn(MAIN_SRC, 'function _isDraftOwnerKey(ownerId)'),
    extractFn(MAIN_SRC, 'function _collectVideoMappingOwners(targetPath, excludeWorkId)'),
    extractFn(MAIN_SRC, 'function listWorkVideoReferences(workId)'),
    extractFn(MAIN_SRC, 'function _safeUnlinkManagedArchive(filePath)'),
    extractFn(MAIN_SRC, 'function _listInternalAssetsForRefCheck()'),
    extractFn(MAIN_SRC, 'function _collectExtraAssetReferences(candidatePath)'),
    extractFn(MAIN_SRC, 'function deleteWorkAndReclaimVideo(workId)')
  ].join('\n');

  const factory = new Function(
    'app', 'fs', 'path', 'store', 'crypto', 'paths', 'require',
    src + '\nreturn { list: listWorkVideoReferences, reclaim: deleteWorkAndReclaimVideo, unlink: _safeUnlinkManagedArchive, archive: archiveFinalVideoForWork };'
  );
  // require 桩：只服务 _listInternalAssetsForRefCheck() 里的 require('./video-source')
  //   · 绝不真的加载 electron/video-source（避免拉起原生依赖 / 触网）
  //   · 默认返回「没有活动资产」；用例可通过 o.listInternalAssets 注入
  const requireStub = function (mod) {
    if (mod === './video-source') {
      return {
        listInternalAssets: o.listInternalAssets || function () { return []; }
      };
    }
    throw new Error('测试装置未预期的 require：' + mod);
  };
  return factory(
    { getPath: function () { return ud; } },
    o.fs || fs,
    path,
    o.store,
    require('crypto'),
    require(path.join(ROOT, 'electron', 'paths.js')),
    requireStub
  );
}

// settings_kv + works mock
function makeStore(opts) {
  const o = opts || {};
  const kv = Object.assign({}, o.kv || {});
  const works = (o.works || [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }]).map(function (w) {
    return typeof w === 'string' ? { id: w } : w;
  });
  const deleted = [];
  // plan / pubs 数据（默认空 ⇒ 既有用例行为完全不变）
  const planStages = (o.planStages || []).slice();
  const planTasks = (o.planTasks || []).slice();
  const pubs = (o.pubs || []).slice();
  const store = {
    kv: kv,
    works: works,
    deleted: deleted,
    mode: 'json',
    listWorks: function () { return works; },
    getSettingKv: function (k) { return kv[k] === undefined ? null : kv[k]; },
    upsertSettingKv: function (k, v) { kv[k] = String(v); return true; },
    deleteSettingKv: function (k) { delete kv[k]; return { ok: true, key: k }; },
    _listSettingKv: function (prefix) {
      const p = String(prefix || '');
      if (!p) return [];
      return Object.keys(kv).filter(function (k) { return k.indexOf(p) === 0; })
        .map(function (k) { return { k: k, v: kv[k] }; });
    },
    // ---- plan / pubs 只读枚举（供真实 collectAssetReferences 使用）----
    listAllPlanStages: function () {
      if (o.throwOnPlanStages) throw new Error(o.throwOnPlanStages);
      return planStages;
    },
    listPlanTasks: function () {
      if (o.throwOnPlanTasks) throw new Error(o.throwOnPlanTasks);
      return planTasks;
    },
    listPubs: function () {
      if (o.throwOnPubs) throw new Error(o.throwOnPubs);
      return pubs;
    },
    // 模拟 store.deleteWork：删作品行 + 自己的 finalVideo 映射（不碰任何文件）
    deleteWork: function (id) {
      if (o.failDeleteWork) throw new Error('模拟作品数据删除失败');
      const i = works.findIndex(function (w) { return w.id === id; });
      if (i < 0) return false;
      works.splice(i, 1);
      delete kv['finalVideo:' + id];
      deleted.push(id);
      return true;
    }
  };
  // ★ 统一引用枚举入口：绑定 **store.js 的真实实现**（不写测试副本）
  store.collectAssetReferences = STORE_REF_FNS.collectAssetReferences;
  store._collectPlanVideoReferences = STORE_REF_FNS._collectPlanVideoReferences;
  store._pubsVideoPathAvailable = STORE_REF_FNS._pubsVideoPathAvailable;
  return store;
}

function makeArchive(store, name, body) {
  const p = path.join(workDir, name);
  fs.writeFileSync(p, Buffer.from(body || 'ARCHIVE-BYTES'));
  return p;
}

// =========================================================================
// A · 删除作品时的引用判断与安全回收
// =========================================================================
describe('A1 · 删除作品时回收最后引用的归档视频', () => {
  it('1 · 最后一个引用者删除：作品与 work-videos 视频均删除', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const archive = makeArchive(store, 'final-only.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.ok).toBe(true);
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(true);
    expect(r.videoKept).toBe(false);
    expect(r.reason).toBe('video-reclaimed');
    // 作品行已删、映射已删
    expect(store.listWorks()).toHaveLength(0);
    expect(store.getSettingKv('finalVideo:w1')).toBeFalsy();
    // 视频文件已删
    expect(fs.existsSync(archive)).toBe(false);
  });

  it('2 · 两个作品引用同一视频：删其中一个只删其作品数据，视频保留', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    const archive = makeArchive(store, 'final-shared.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:w2', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.ok).toBe(true);
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('still-shared');
    expect(r.sharedWith).toEqual(['w2']);
    // 视频仍在
    expect(fs.existsSync(archive)).toBe(true);
    // 另一个作品的映射完好
    expect(store.getSettingKv('finalVideo:w2')).toBe(archive);
    expect(store.getSettingKv('finalVideo:w1')).toBeFalsy();
  });

  it('3 · 三个作品共享视频：删任意两个后视频仍存在', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }] });
    const archive = makeArchive(store, 'final-triple.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:w2', archive);
    store.upsertSettingKv('finalVideo:w3', archive);
    const M = loadMainFns({ store: store });

    expect(M.reclaim('w1').videoDeleted).toBe(false);
    expect(M.reclaim('w2').videoDeleted).toBe(false);
    // 两个已删，视频仍在（第三个还在引用）
    expect(fs.existsSync(archive)).toBe(true);
    // 删最后一个 → 视频被回收
    const last = M.reclaim('w3');
    expect(last.videoDeleted).toBe(true);
    expect(fs.existsSync(archive)).toBe(false);
  });

  it('4 · 最后一个真实作品删除，但草稿映射仍引用视频 → 视频保留', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const archive = makeArchive(store, 'final-draft-ref.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:draft_abc123_x9', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.ok).toBe(true);
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('draft-referenced');
    expect(r.draftReferenced).toBe(true);
    // 视频仍在
    expect(fs.existsSync(archive)).toBe(true);
    // 草稿映射仍在
    expect(store.getSettingKv('finalVideo:draft_abc123_x9')).toBe(archive);
  });

  it('5 · 无关联视频时正常删除作品', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const M = loadMainFns({ store: store });
    const r = M.reclaim('w1');
    expect(r.ok).toBe(true);
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.reason).toBe('no-video');
    expect(store.listWorks()).toHaveLength(0);
  });

  it('6 · temp/videos/final/ 中的视频绝不删除', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const tmpVideo = path.join(finalDir, 'final-temp.mp4');
    fs.writeFileSync(tmpVideo, 'TEMP');
    store.upsertSettingKv('finalVideo:w1', tmpVideo);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.ok).toBe(true);
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.reason).toBe('video-out-of-scope');
    // 临时视频仍在
    expect(fs.existsSync(tmpVideo)).toBe(true);
  });

  it('7 · saved-videos/ 与 videos/ 中的视频绝不删除', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    const saved = path.join(savedDir, 'saved.mp4');
    const plain = path.join(videosDir, 'recording.mp4');
    fs.writeFileSync(saved, 'SAVED');
    fs.writeFileSync(plain, 'PLAIN');
    store.upsertSettingKv('finalVideo:w1', saved);
    store.upsertSettingKv('finalVideo:w2', plain);
    const M = loadMainFns({ store: store });

    const r1 = M.reclaim('w1');
    expect(r1.videoDeleted).toBe(false);
    expect(r1.reason).toBe('video-out-of-scope');
    expect(fs.existsSync(saved)).toBe(true);

    const r2 = M.reclaim('w2');
    expect(r2.videoDeleted).toBe(false);
    expect(r2.reason).toBe('video-out-of-scope');
    expect(fs.existsSync(plain)).toBe(true);
  });

  it('8 · 路径穿越拒绝（映射指向 work-videos 之外的路径）', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const outside = path.join(ud, 'escape.mp4');
    fs.writeFileSync(outside, 'ESCAPE');
    store.upsertSettingKv('finalVideo:w1', outside);
    const M = loadMainFns({ store: store });
    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(false);
    expect(r.reason).toBe('video-out-of-scope');
    expect(fs.existsSync(outside)).toBe(true);
  });

  it('9 · 符号链接拒绝', function () {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const target = path.join(workDir, 'real-target.mp4');
    fs.writeFileSync(target, 'REAL');
    const link = path.join(workDir, 'link.mp4');
    try {
      fs.symlinkSync(target, link, 'file');
    } catch (_e) {
      return;   // 平台不支持符号链接 → 跳过
    }
    store.upsertSettingKv('finalVideo:w1', link);
    const M = loadMainFns({ store: store });
    const r = M.reclaim('w1');
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.reason).toBe('video-delete-failed');
    expect(r.error).toBe('is-symlink');
    // 符号链接与其目标都还在
    expect(fs.existsSync(link)).toBe(true);
    expect(fs.existsSync(target)).toBe(true);
  });

  it('10 · 目录本身拒绝', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    store.upsertSettingKv('finalVideo:w1', workDir);   // 映射指向目录本身
    const M = loadMainFns({ store: store });
    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(false);
    // 目录还在
    expect(fs.existsSync(workDir)).toBe(true);
    expect(fs.statSync(workDir).isDirectory()).toBe(true);
  });

  it('11 · 非普通文件拒绝（_safeUnlinkManagedArchive 直接调用）', () => {
    const store = makeStore();
    const M = loadMainFns({ store: store });
    // 目录本身
    expect(M.unlink(workDir).error).toBe('path-is-directory-root');
    // 子目录
    const sub = path.join(workDir, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    expect(M.unlink(sub).error).toBe('is-directory');
    // 目录外的文件
    const outside = path.join(ud, 'outside.mp4');
    fs.writeFileSync(outside, 'X');
    expect(M.unlink(outside).error).toBe('path-not-allowed');
    // 路径穿越
    expect(M.unlink(path.join(workDir, '..', 'escape.mp4')).error).toBe('path-not-allowed');
    // 不存在
    expect(M.unlink(path.join(workDir, 'nope.mp4')).error).toBe('file-missing');
    // 空路径
    expect(M.unlink('').error).toBe('no-path');
  });

  it('12 · 文件删除失败：作品数据仍保持已删除，并返回明确结果', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const archive = makeArchive(store, 'final-locked.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    // 让 unlinkSync 抛错
    const brokenFs = Object.assign({}, fs, {
      unlinkSync: function () { throw new Error('模拟文件被占用'); }
    });
    const M = loadMainFns({ store: store, fs: brokenFs });

    const r = M.reclaim('w1');
    expect(r.ok).toBe(true);
    expect(r.workDeleted).toBe(true);          // 作品数据已删除
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('video-delete-failed');
    expect(r.error).toBe('unlink-failed');
    // 作品行与映射都已删（不回滚）
    expect(store.listWorks()).toHaveLength(0);
    expect(store.getSettingKv('finalVideo:w1')).toBeFalsy();
    // 文件留下作为孤儿
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('13 · 作品数据删除失败：绝不删除文件', () => {
    const store = makeStore({ works: [{ id: 'w1' }], failDeleteWork: true });
    const archive = makeArchive(store, 'final-keep.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.ok).toBe(false);
    expect(r.error).toBe('work-delete-failed');
    expect(r.workDeleted).toBe(false);
    expect(r.videoDeleted).toBe(false);
    // 文件仍在
    expect(fs.existsSync(archive)).toBe(true);
    // 作品行与映射都还在
    expect(store.listWorks()).toHaveLength(1);
    expect(store.getSettingKv('finalVideo:w1')).toBe(archive);
  });

  it('14 · 以主进程执行时的最新引用状态为准（忽略 Renderer 的旧查询）', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    const archive = makeArchive(store, 'final-late.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });

    // 「弹窗前」的查询：当时没有任何其它作品引用
    const before = M.list('w1');
    expect(before.hasVideo).toBe(true);
    expect(before.count).toBe(0);

    // 查询之后、作品真正被删之前，w2 也归档了同一个视频
    store.upsertSettingKv('finalVideo:w2', archive);

    // 实际删除：以执行时的最新状态为准 → 视频保留
    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('still-shared');
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('14b · 查询后其它作品已删除（引用消失）→ 以执行时状态为准，视频被回收', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    const archive = makeArchive(store, 'final-late2.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:w2', archive);
    const M = loadMainFns({ store: store });

    const before = M.list('w1');
    expect(before.count).toBe(1);           // 弹窗时看到 1 个其它引用

    // 弹窗后 w2 被删 → 引用消失
    M.reclaim('w2');

    // 实际删除 w1：w2 已不在 → 视频可回收
    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(true);
    expect(fs.existsSync(archive)).toBe(false);
  });

  it('未知作品 → 明确失败，不删任何文件', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const archive = makeArchive(store, 'final-x.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });
    const r = M.reclaim('nope');
    expect(r.ok).toBe(false);
    expect(r.error).toBe('unknown-work');
    expect(r.workDeleted).toBe(false);
    expect(fs.existsSync(archive)).toBe(true);
  });
});

// =========================================================================
// B · 只读引用查询
// =========================================================================
describe('B1 · listWorkVideoReferences（只读）', () => {
  it('无映射 → hasVideo=false', () => {
    const store = makeStore();
    const M = loadMainFns({ store: store });
    const r = M.list('w1');
    expect(r.ok).toBe(true);
    expect(r.hasVideo).toBe(false);
    expect(r.count).toBe(0);
    expect(r.sharedWith).toEqual([]);
  });

  it('有两个其它作品引用 → count=2 且列出 ID', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }] });
    const archive = makeArchive(store, 'final-q.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:w2', archive);
    store.upsertSettingKv('finalVideo:w3', archive);
    const M = loadMainFns({ store: store });
    const r = M.list('w1');
    expect(r.hasVideo).toBe(true);
    expect(r.count).toBe(2);
    expect(r.sharedWith.sort()).toEqual(['w2', 'w3']);
    expect(r.draftReferenced).toBe(false);
  });

  it('草稿映射引用 → draftReferenced=true 且不计入 count', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const archive = makeArchive(store, 'final-d.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:draft_abc_x1', archive);
    const M = loadMainFns({ store: store });
    const r = M.list('w1');
    expect(r.count).toBe(0);
    expect(r.draftReferenced).toBe(true);
  });

  it('路径写法不同但规范化后相同 → 判定为同一文件', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    const archive = makeArchive(store, 'final-norm.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    // 同一文件的另一种写法（目录段带 .）
    const alt = path.join(path.dirname(archive), '.', path.basename(archive));
    store.upsertSettingKv('finalVideo:w2', alt);
    const M = loadMainFns({ store: store });
    const r = M.list('w1');
    expect(r.count).toBe(1);
    expect(r.sharedWith).toEqual(['w2']);
  });

  it('查询不修改任何数据或文件', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    const archive = makeArchive(store, 'final-ro.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:w2', archive);
    const M = loadMainFns({ store: store });
    const before = JSON.stringify(store.kv);
    M.list('w1');
    expect(JSON.stringify(store.kv)).toBe(before);
    expect(store.listWorks()).toHaveLength(2);
    expect(fs.existsSync(archive)).toBe(true);
  });
});

// =========================================================================
// C · IPC 与 Renderer 接入
// =========================================================================
describe('C1 · IPC 通道', () => {
  it('main.js 注册了 works:final-video-refs 与 works:delete-with-video', () => {
    expect(MAIN_SRC).toMatch(/ipcMain\.handle\('works:final-video-refs'/);
    expect(MAIN_SRC).toMatch(/ipcMain\.handle\('works:delete-with-video'/);
  });

  it('preload 暴露 finalVideoRefs 与 deleteWithVideo', () => {
    expect(PRELOAD_SRC).toMatch(/finalVideoRefs:\s*\(workId\)\s*=>\s*ipcRenderer\.invoke\('works:final-video-refs'/);
    expect(PRELOAD_SRC).toMatch(/deleteWithVideo:\s*\(workId\)\s*=>\s*ipcRenderer\.invoke\('works:delete-with-video'/);
  });

  it('旧 works:delete 通道保留，store.deleteWork 返回语义不变', () => {
    // 旧通道仍在（works-crud-ipc.js 未改）
    const crud = fs.readFileSync(path.join(ROOT, 'electron', 'works-crud-ipc.js'), 'utf8');
    expect(crud).toMatch(/ipcMain\.handle\('works:delete', \(_e, id\) => getStore\(\)\.deleteWork\(id\)\)/);
    // store.deleteWork 仍然 return true
    const storeSrc = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    const start = storeSrc.indexOf('deleteWork(id) {');
    const end = storeSrc.indexOf('// ---------- 发布记录 ----------', start);
    expect(storeSrc.slice(start, end)).toMatch(/return true;/);
  });

  it('store.js 仍然没有任何文件删除操作', () => {
    const storeSrc = fs.readFileSync(path.join(ROOT, 'electron', 'store.js'), 'utf8');
    expect(storeSrc).not.toMatch(/unlinkSync|rmSync|rmdirSync|trashItem|fs\.rm\s*\(/);
  });
});

describe('C2 · Renderer 删除流程', () => {
  function delWorkSrc() {
    return extractFn(HTML_SRC, 'window.delWork=function(id){');
  }

  it('弹窗前调用 finalVideoRefs 查询引用情况', () => {
    const fn = delWorkSrc();
    expect(fn).toMatch(/finalVideoRefs/);
    expect(fn).toMatch(/confirmModal/);
    // 查询在弹窗之前
    expect(fn.indexOf('finalVideoRefs')).toBeLessThan(fn.indexOf('confirmModal'));
  });

  it('三种确认文案都存在', () => {
    const fn = delWorkSrc();
    // 还有其它作品引用 → 视频保留
    expect(fn).toMatch(/个作品正在使用该成品视频，删除本作品后视频会保留/);
    // 草稿引用 → 视频保留
    expect(fn).toMatch(/仍被一个进行中的草稿引用，删除本作品后视频会保留/);
    // 最后一个引用者 → 连同视频一起删
    expect(fn).toMatch(/其关联的成品视频也会一并删除/);
  });

  it('删除走 deleteWithVideo，失败时不提前移除作品', () => {
    const fn = delWorkSrc();
    expect(fn).toMatch(/deleteWithVideo/);
    // 失败分支：提示并 return，不执行内存清理
    const failAt = fn.indexOf("toast('删除失败：'");
    expect(failAt).toBeGreaterThan(0);
    const removeAt = fn.indexOf('state.works=state.works.filter');
    expect(removeAt).toBeGreaterThan(failAt);
  });

  it('已移除删除撤销功能（无备份 / 无撤销 toast action）', () => {
    const fn = delWorkSrc();
    expect(fn).not.toMatch(/_backup/);
    expect(fn).not.toMatch(/label:\s*'撤销'/);
    expect(fn).not.toMatch(/已恢复/);
  });

  it('15 · seedWorks() 静默删除不弹确认框', () => {
    const start = HTML_SRC.indexOf('dirtyIds.forEach(function(id){');
    expect(start).toBeGreaterThan(0);
    const end = HTML_SRC.indexOf('});', HTML_SRC.indexOf('catch(_e){}', start)) + 3;
    const block = HTML_SRC.slice(start, end);
    expect(block).toMatch(/deleteWithVideo/);
    // 静默路径里不允许出现确认框或普通用户删除提示
    expect(block).not.toMatch(/confirmModal/);
    expect(block).not.toMatch(/toast\(/);
  });

  it('其它撤销功能未被误删（发布记录撤回仍在）', () => {
    expect(HTML_SRC).toMatch(/window\.revokeManualMark=function\(id\)/);
    expect(HTML_SRC).toMatch(/onclick="unpub\(/);
  });
});

// =========================================================================
// D · ROKIT-PRODUCT-DELETION-DATA-CONSISTENCY-001：plan / pubs / active 三类引用来源
//   · 统一枚举入口 = store.js 的**真实实现**（STORE_REF_FNS 抽取，非测试副本）
//   · 删除链路 = main.js 的**真实实现**（loadMainFns 抽取）
//   · 全部在 os.tmpdir() 隔离目录里造文件，绝不触碰真实数据 / 不触网
// =========================================================================
describe('D · 删除作品时的 plan / pubs / active 引用保护', () => {
  function planStage(workId, stageId, platformId, videoPath) {
    const copy = {};
    copy[platformId] = { videoPath: videoPath };
    return { id: stageId, work_id: workId, platforms: [platformId], copy: copy };
  }
  function planTask(workId, stageId, platformId, status) {
    return { id: 't-' + stageId + '-' + platformId, work_id: workId, stage_id: stageId, platform_id: platformId, status: status };
  }

  it('D1 · 场景7：视频被作品与**发布计划**共同引用 → 删作品不删视频（plan-referenced）', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    const archive = makeArchive(store, 'final-plan-ref.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    // 另一个作品 w2 的计划阶段引用同一视频（任务仍在进行）
    store.listAllPlanStages().push(planStage('w2', 's1', 'github', archive));
    store.listPlanTasks().push(planTask('w2', 's1', 'github', 'pending'));
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.ok).toBe(true);
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('plan-referenced');
    expect(r.videoKeptReason).toBe('plan-referenced');
    // 诊断列表含 plan 引用，且**不含任何路径**
    expect(Array.isArray(r.extraRefs)).toBe(true);
    expect(r.extraRefs.some(function (x) { return x.source === 'plan' && x.workId === 'w2'; })).toBe(true);
    expect(JSON.stringify(r.extraRefs)).not.toContain('.mp4');
    expect(JSON.stringify(r.extraRefs).toLowerCase()).not.toContain(String(workDir).toLowerCase());
    // ★ 文件仍在
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('D2 · 计划引用全部已终态（done / cancelled）→ 不阻断，视频可回收', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    const archive = makeArchive(store, 'final-plan-done.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    store.listAllPlanStages().push(planStage('w2', 's1', 'github', archive));
    store.listPlanTasks().push(planTask('w2', 's1', 'github', 'done'));
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(true);
    expect(r.reason).toBe('video-reclaimed');
    expect(r.videoKeptReason).toBe('');
    expect(fs.existsSync(archive)).toBe(false);
  });

  it('D3 · 场景8：视频被**历史发布记录**引用 → 不删（pubs-referenced）', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const archive = makeArchive(store, 'final-pubs-ref.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    // pubs 行带 video_path ⇒ _pubsVideoPathAvailable() 判为可用 ⇒ 真实枚举生效
    store.listPubs().push({
      work_id: 'w1', pub_key: 'gh|w1|1', platform: 'GitHub', status: 'ok', video_path: archive
    });
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('pubs-referenced');
    expect(r.videoKeptReason).toBe('pubs-referenced');
    expect(r.extraRefs.some(function (x) { return x.source === 'pubs'; })).toBe(true);
    expect(JSON.stringify(r.extraRefs)).not.toContain('.mp4');
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('D4 · 场景8：视频被**活动资产**引用 → 不删（active-referenced）', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const archive = makeArchive(store, 'final-active-ref.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({
      store: store,
      listInternalAssets: function () {
        return [{ id: 'va-1', filePath: archive, sourceType: 'recording', fileSize: 12 }];
      }
    });

    const r = M.reclaim('w1');
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('active-referenced');
    expect(r.videoKeptReason).toBe('active-referenced');
    expect(r.extraRefs.some(function (x) { return x.source === 'active'; })).toBe(true);
    expect(JSON.stringify(r.extraRefs)).not.toContain('.mp4');
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('D5 · 场景9：计划枚举失败（数据库查询抛错）→ 统一枚举 unconfirmed ⇒ 视频保留', () => {
    const INJECTED = '注入故障-计划枚举抛错';
    const store = makeStore({ works: [{ id: 'w1' }], throwOnPlanStages: INJECTED });
    const archive = makeArchive(store, 'final-plan-throw.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('video-reference-unconfirmed');
    expect(r.videoKeptReason).toBe('video-reference-unconfirmed');
    expect(String(r.error)).toContain(INJECTED);
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('D6 · 场景9：统一枚举入口本身抛错 → 视频保留（fail-closed）', () => {
    const INJECTED = '注入故障-统一枚举抛错';
    const store = makeStore({ works: [{ id: 'w1' }] });
    const archive = makeArchive(store, 'final-collect-throw.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    store.collectAssetReferences = function () { throw new Error(INJECTED); };
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('video-reference-unconfirmed');
    expect(String(r.error)).toContain(INJECTED);
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('D7 · sourcesComplete 恒为 false 时**仍可删除**（防止「视频永远删不掉」的功能倒退）', () => {
    const store = makeStore({ works: [{ id: 'w1' }] });
    const archive = makeArchive(store, 'final-sources-incomplete.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    // 前提断言：pubs.video_path 列未落地 ⇒ sourcesComplete 必然为 false
    const probe = store.collectAssetReferences(archive, {});
    expect(probe.sourcesComplete).toBe(false);
    expect(probe.unconfirmed).toBe(false);
    expect(probe.error).toBe('');

    const M = loadMainFns({ store: store });
    const r = M.reclaim('w1');
    // ★ 判据是 unconfirmed / error / 实际命中引用，不是 sourcesComplete
    expect(r.videoDeleted).toBe(true);
    expect(r.reason).toBe('video-reclaimed');
    expect(fs.existsSync(archive)).toBe(false);
  });

  it('D8 · 场景11：重复执行删除不二次误删（第二次 unknown-work，文件不再被触碰）', () => {
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    const archive = makeArchive(store, 'final-repeat.mp4');
    store.upsertSettingKv('finalVideo:w1', archive);
    // 让视频第一次就保留（w2 的计划引用）⇒ 第二次删除时文件仍在，可验证未被二次删除
    store.listAllPlanStages().push(planStage('w2', 's1', 'github', archive));
    store.listPlanTasks().push(planTask('w2', 's1', 'github', 'pending'));
    const M = loadMainFns({ store: store });

    const first = M.reclaim('w1');
    expect(first.workDeleted).toBe(true);
    expect(first.videoDeleted).toBe(false);
    expect(fs.existsSync(archive)).toBe(true);

    let unlinkCalls = 0;
    const countingFs = Object.assign({}, fs, {
      unlinkSync: function (p) { unlinkCalls += 1; return fs.unlinkSync(p); }
    });
    const M2 = loadMainFns({ store: store, fs: countingFs });
    const second = M2.reclaim('w1');
    expect(second.ok).toBe(false);
    expect(second.error).toBe('unknown-work');
    expect(second.workDeleted).toBe(false);
    // ★ 第二次绝不触碰文件
    expect(unlinkCalls).toBe(0);
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('D9 · 引用检查在 store.deleteWork 之前执行（顺序硬约束）', () => {
    const fn = extractFn(MAIN_SRC, 'function deleteWorkAndReclaimVideo(workId)');
    const collectAt = fn.indexOf('_collectExtraAssetReferences(candidate)');
    // 用 6) 段的调用（delOk = store.deleteWork(id)）作为「数据删除」位置 ——
    // 函数前半段还有一处 own-map-error 分支的 store.deleteWork(id)，不能误取
    const deleteAt = fn.indexOf('delOk = store.deleteWork(id)');
    const unlinkAt = fn.indexOf('_safeUnlinkManagedArchive(candidate)');
    expect(collectAt).toBeGreaterThan(0);
    expect(deleteAt).toBeGreaterThan(collectAt);
    expect(unlinkAt).toBeGreaterThan(deleteAt);
    // 判定段不得使用 sourcesComplete 作为保留条件
    expect(fn).not.toMatch(/sourcesComplete\s*===\s*false\s*\)\s*\{[\s\S]{0,80}videoKept:\s*true/);
  });

  it('D10 · main.js 新增的 extraRefs / videoKeptReason 不含路径字段', () => {
    const fn = extractFn(MAIN_SRC, 'function deleteWorkAndReclaimVideo(workId)');
    // 诊断列表只搬运白名单字段
    expect(fn).toMatch(/source: src/);
    expect(fn).not.toMatch(/extraRefs\.push\([^)]*videoPath/);
  });
});
