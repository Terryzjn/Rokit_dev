'use strict';

// Rokit · P0-2 删除侧 fail-open 修复 —— 定向测试
//
// 覆盖 S3 报告 §15（P0-2 任务书）要求的全部场景：
//   A  契约形状：_collectVideoMappingOwners 返回 { references, unconfirmed, error }
//   B  fail-open 场景①：store = null ⇒ **不删文件**
//   C  fail-open 场景②：_listSettingKv 抛异常 ⇒ **不删文件**
//   D  fail-open 场景③：读自己的映射 getSettingKv 抛异常 ⇒ **不得**当作「无视频」
//   E  控制组：最后一个引用者仍能删除 / 共享引用仍保留 / 草稿引用仍保留
//   F  listWorkVideoReferences 同步区分「无法确认」
//
// 策略：
//   · 全部使用**真实生产源码**（electron/main.js 的生产函数，经花括号配平切出后注入依赖执行）；
//   · 异常注入一律在 **mock store 上覆写真实方法**（_listSettingKv / getSettingKv）；
//   · 只在**临时目录**里创建/删除文件，绝不触碰真实 userData / 生产数据库；
//   · 删除类断言**必须**包含 fs.existsSync。

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');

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

let ud = '';
let workDir = '';

beforeEach(function () {
  ud = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-p02-'));
  workDir = path.join(ud, 'work-videos');
  fs.mkdirSync(workDir, { recursive: true });
});

afterEach(function () {
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_e) {}
});

// ---------- 载入生产函数（注入 app / fs / path / store / crypto / paths） ----------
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
    extractFn(MAIN_SRC, 'function deleteWorkAndReclaimVideo(workId)')
  ].join('\n');

  const factory = new Function(
    'app', 'fs', 'path', 'store', 'crypto', 'paths',
    src + '\nreturn { list: listWorkVideoReferences, reclaim: deleteWorkAndReclaimVideo, owners: _collectVideoMappingOwners, unlink: _safeUnlinkManagedArchive };'
  );
  return factory(
    { getPath: function () { return ud; } },
    o.fs || fs,
    path,
    o.store,
    require('crypto'),
    require(path.join(ROOT, 'electron', 'paths.js'))
  );
}

// ---------- mock store：支持注入 _listSettingKv / getSettingKv 异常 ----------
function makeStore(opts) {
  const o = opts || {};
  const kv = Object.assign({}, o.kv || {});
  const works = (o.works || [{ id: 'w1' }]).map(function (w) {
    return typeof w === 'string' ? { id: w } : w;
  });
  const deleted = [];
  return {
    kv: kv,
    works: works,
    deleted: deleted,
    listWorks: function () { return works; },
    getSettingKv: function (k) {
      if (o.throwOnGet) throw new Error(o.throwOnGet);
      return kv[k] === undefined ? null : kv[k];
    },
    upsertSettingKv: function (k, v) { kv[k] = String(v); return true; },
    deleteSettingKv: function (k) { delete kv[k]; return { ok: true, key: k }; },
    _listSettingKv: function (prefix) {
      if (o.throwOnList) throw new Error(o.throwOnList);
      const p = String(prefix || '');
      if (!p) return [];
      return Object.keys(kv).filter(function (k) { return k.indexOf(p) === 0; })
        .map(function (k) { return { k: k, v: kv[k] }; });
    },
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
}

function makeArchive(name) {
  const p = path.join(workDir, name);
  fs.writeFileSync(p, 'ARCHIVE-BYTES');
  return p;
}

/* ==================================================================
   A · 契约形状
   ================================================================== */
describe('P0-2 · A 契约形状', () => {
  it('A1. _collectVideoMappingOwners 返回 { references, unconfirmed, error } 三元组', () => {
    const store = makeStore();
    const M = loadMainFns({ store: store });
    const out = M.owners('C:/rokit/x.mp4', 'w1');
    expect(out).toBeTruthy();
    expect(Object.prototype.hasOwnProperty.call(out, 'references')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(out, 'unconfirmed')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(out, 'error')).toBe(true);
    expect(Array.isArray(out.references)).toBe(true);
    expect(typeof out.unconfirmed).toBe('boolean');
    expect(typeof out.error).toBe('string');
    // 与 L1 引用层三元组**字面一致**（键名逐字相同）
    expect(Object.keys(out).filter(function (k) {
      return k === 'references' || k === 'unconfirmed' || k === 'error';
    }).sort()).toEqual(['error', 'references', 'unconfirmed']);
  });

  it('A2. 静态断言：main.js 不得再出现「枚举失败即返回空 owners」的 fail-open 写法', () => {
    const fn = extractFn(MAIN_SRC, 'function _collectVideoMappingOwners(targetPath, excludeWorkId)');
    // 不得存在「catch 后直接 return out（空 owners）」的写法
    expect(fn).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*return out;\s*\}/);
    // store 不可用 / 枚举抛错必须置 unconfirmed=true
    expect(fn).toMatch(/unconfirmed\s*=\s*true/);
    expect(fn).toMatch(/error\s*=/);
  });
});

/* ==================================================================
   B · fail-open 场景①：store 不可用
   ================================================================== */
describe('P0-2 · B store 不可用', () => {
  it('B1. store=null ⇒ 作品数据删除，但视频文件**保留**（不误删）', () => {
    const archive = makeArchive('final-store-null.mp4');
    // store 不可用 ⇒ deleteWorkAndReclaimVideo 直接返回 store-unavailable
    const M = loadMainFns({ store: null });
    const r = M.reclaim('w1');
    expect(r.ok).toBe(false);
    expect(r.error).toBe('store-unavailable');
    expect(r.videoDeleted).toBe(false);
    // ★ 文件仍在
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('B2. store 存在但缺少 _listSettingKv ⇒ 引用无法确认 ⇒ 文件保留', () => {
    const archive = makeArchive('final-no-listsetting.mp4');
    const store = makeStore({ works: [{ id: 'w1' }] });
    store.upsertSettingKv('finalVideo:w1', archive);
    // 抹掉 _listSettingKv（模拟能力缺失）
    delete store._listSettingKv;
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('video-reference-unconfirmed');
    // ★ 文件仍在
    expect(fs.existsSync(archive)).toBe(true);
  });
});

/* ==================================================================
   C · fail-open 场景②：_listSettingKv 抛异常
   ================================================================== */
describe('P0-2 · C 枚举抛异常', () => {
  it('C1. _listSettingKv 抛错 ⇒ 引用无法确认 ⇒ 文件保留，且 error 含原始文本', () => {
    const INJECTED = '注入故障-枚举抛错-P0-2';
    const archive = makeArchive('final-throw.mp4');
    const store = makeStore({ works: [{ id: 'w1' }], throwOnList: INJECTED });
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('video-reference-unconfirmed');
    // ★ error 必须含注入异常的原始文本（防止「异常没真触发」导致假绿）
    expect(String(r.error)).toContain(INJECTED);
    // ★ 文件仍在
    expect(fs.existsSync(archive)).toBe(true);
  });
});

/* ==================================================================
   D · fail-open 场景③：读自己的映射抛异常
   ================================================================== */
describe('P0-2 · D 读取自身映射抛异常', () => {
  it('D1. getSettingKv 抛错 ⇒ 不得当作「无视频」⇒ 文件保留', () => {
    const archive = makeArchive('final-getkv-throw.mp4');
    const store = makeStore({ works: [{ id: 'w1' }], throwOnGet: '注入故障-读映射-P0-2' });
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('video-reference-unconfirmed');
    // ★ error 含注入异常的原始文本
    expect(String(r.error)).toContain('注入故障-读映射-P0-2');
    // ★ 文件仍在
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('D2. listWorkVideoReferences：读自己的映射抛错 ⇒ ok=false + unconfirmed=true', () => {
    const store = makeStore({ throwOnGet: '注入故障-读映射-P0-2' });
    const M = loadMainFns({ store: store });
    const r = M.list('w1');
    expect(r.ok).toBe(false);
    expect(r.unconfirmed).toBe(true);
    expect(r.hasVideo).toBe(false);
    expect(String(r.error)).toContain('注入故障-读映射-P0-2');
  });
});

/* ==================================================================
   E · 控制组（防止「一律不删」）
   ================================================================== */
describe('P0-2 · E 控制组', () => {
  it('E1. 最后一个引用者 ⇒ 文件仍被回收（videoDeleted=true, reason=video-reclaimed）', () => {
    const archive = makeArchive('final-only-p02.mp4');
    const store = makeStore({ works: [{ id: 'w1' }] });
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.ok).toBe(true);
    expect(r.workDeleted).toBe(true);
    expect(r.videoDeleted).toBe(true);
    expect(r.videoKept).toBe(false);
    expect(r.reason).toBe('video-reclaimed');
    expect(fs.existsSync(archive)).toBe(false);
  });

  it('E2. 其它作品仍引用 ⇒ 文件保留（reason=still-shared）', () => {
    const archive = makeArchive('final-shared-p02.mp4');
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:w2', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(false);
    expect(r.reason).toBe('still-shared');
    expect(r.sharedWith).toEqual(['w2']);
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('E3. 草稿引用 ⇒ 文件保留（reason=draft-referenced）', () => {
    const archive = makeArchive('final-draft-p02.mp4');
    const store = makeStore({ works: [{ id: 'w1' }] });
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:draft_abc123_x9', archive);
    const M = loadMainFns({ store: store });

    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(false);
    expect(r.reason).toBe('draft-referenced');
    expect(r.draftReferenced).toBe(true);
    expect(fs.existsSync(archive)).toBe(true);
  });

  it('E4. 正常路径的 unconfirmed=false 且 error 为空串（不得误报「无法确认」）', () => {
    const archive = makeArchive('final-normal-p02.mp4');
    const store = makeStore({ works: [{ id: 'w1' }] });
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });

    const out = M.owners(archive, 'w1');
    expect(out.unconfirmed).toBe(false);
    expect(out.error).toBe('');
    expect(out.references).toEqual([]);
  });
});

/* ==================================================================
   F · listWorkVideoReferences 的「无法确认」区分
   ================================================================== */
describe('P0-2 · F listWorkVideoReferences', () => {
  it('F1. 枚举抛错 ⇒ ok=false + unconfirmed=true + 不报告「无其它引用」', () => {
    const INJECTED = '注入故障-列表查询-P0-2';
    const archive = makeArchive('final-list-throw.mp4');
    const store = makeStore({ works: [{ id: 'w1' }], throwOnList: INJECTED });
    store.upsertSettingKv('finalVideo:w1', archive);
    const M = loadMainFns({ store: store });

    const r = M.list('w1');
    expect(r.ok).toBe(false);
    expect(r.unconfirmed).toBe(true);
    expect(String(r.error)).toContain(INJECTED);
    expect(r.sharedWith).toEqual([]);
    expect(r.count).toBe(0);
    expect(r.draftReferenced).toBe(false);
  });

  it('F2. 正常路径 ⇒ ok=true + unconfirmed=false（控制组）', () => {
    const archive = makeArchive('final-list-ok.mp4');
    const store = makeStore({ works: [{ id: 'w1' }, { id: 'w2' }] });
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:w2', archive);
    const M = loadMainFns({ store: store });

    const r = M.list('w1');
    expect(r.ok).toBe(true);
    expect(r.unconfirmed).toBe(false);
    expect(r.error).toBe('');
    expect(r.count).toBe(1);
    expect(r.sharedWith).toEqual(['w2']);
  });
});

/* ==================================================================
   O-1 删除侧 · 非法 mapping 行（S3 · M-2 / M-2a / M-2b / O1-T5 / O1-T6 / G-2）
   ================================================================== */
describe('S3 · O-1 删除侧非法 mapping 行', () => {

  // 构造一个包含「非法行 + 合法行」的映射集合：
  //   finalVideo:bad  => v 为 null（非字符串）⇒ 非法行
  //   finalVideo:w2   => v 指向同一归档 ⇒ 合法行，必须仍被枚举
  function mixedStore(archive) {
    const store = makeStore({ works: [{ id: 'w1' }] });
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:w2', archive);
    // 注入非法行：值不是字符串（类型检查在 String() 之前）
    store.kv['finalVideo:bad'] = null;
    return store;
  }

  // O1-T5 · 删除侧：无效行**不得**被判「无引用」
  it('O1-T5 删除侧遇非法 mapping 行 ⇒ 抛 INVALID_MAPPING_ROWS，调用链转 unconfirmed，文件保留', () => {
    const archive = makeArchive('final-o1t5.mp4');
    const store = mixedStore(archive);
    const M = loadMainFns({ store: store });

    // 1) 直接调用枚举函数 ⇒ 抛稳定错误码错误
    let err = null;
    try {
      M.owners(archive, 'w1');
    } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('INVALID_MAPPING_ROWS');
    expect(err.invalidRows).toBe(1);
    expect(err.partial).toBe(true);

    // 2) 上层调用链转 unconfirmed ⇒ 不删文件
    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('video-reference-unconfirmed');
    // ★ 文件仍在
    expect(fs.existsSync(archive)).toBe(true);

    // 3) 查询侧同样转 unconfirmed（保守值）
    //    ★ 用**独立** store：上一步 reclaim 已删除 w1 的映射，复用会让 getSettingKv 返回 null
    const store2 = mixedStore(archive);
    const M2 = loadMainFns({ store: store2 });
    const q = M2.list('w1');
    expect(q.ok).toBe(false);
    expect(q.unconfirmed).toBe(true);
    expect(q.sharedWith).toEqual([]);
    expect(q.count).toBe(0);
    expect(q.draftReferenced).toBe(false);
  });

  // O1-T6 · _collectVideoMappingOwners 首行文本未变（D5 硬约束）
  it('O1-T6 _collectVideoMappingOwners 首行逐字不变（源码提取契约未破）', () => {
    const fn = extractFn(MAIN_SRC, 'function _collectVideoMappingOwners(targetPath, excludeWorkId)');
    const lines = fn.split('\n');
    expect(lines[0]).toBe('function _collectVideoMappingOwners(targetPath, excludeWorkId) {');
  });

  // 护栏 G-2 · 混合记录：循环后抛出 + 合法记录确实已被处理 + 上层 unconfirmed + 文件未删除
  it('G-2 混合记录 ⇒ 循环后抛 INVALID_MAPPING_ROWS，错误对象携带的合法引用含已处理记录，上层 unconfirmed=true，文件未删除', () => {
    const archive = makeArchive('final-g2.mp4');
    const store = mixedStore(archive);
    const M = loadMainFns({ store: store });

    let err = null;
    try {
      M.owners(archive, 'w1');
    } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('INVALID_MAPPING_ROWS');

    // ★ 循环内不抛错 ⇒ 后续合法记录**确实已被处理**（w2 在错误对象里）
    expect(Array.isArray(err.references)).toBe(true);
    expect(err.references.length).toBe(1);
    expect(err.references[0].workId).toBe('w2');
    expect(err.references[0].source).toBe('mapping');
    expect(err.references[0].draft).toBe(false);
    expect(err.realWorkIds).toEqual(['w2']);
    expect(err.draftOwnerIds).toEqual([]);
    expect(err.partial).toBe(true);

    // 上层转 unconfirmed ⇒ 文件未删除
    const r = M.reclaim('w1');
    expect(r.videoDeleted).toBe(false);
    expect(r.videoKept).toBe(true);
    expect(r.reason).toBe('video-reference-unconfirmed');
    expect(fs.existsSync(archive)).toBe(true);

    // ★ 部分引用**不得**被当作完整清单放行删除
    expect(r.sharedWith).toBeUndefined();
    expect(r.count).toBeUndefined();
  });

  // 护栏：非法行不影响「只有自身引用」的正常回收路径之外的其它行判定
  it('G-2b 非法行不阻止后续合法行被枚举（裁定 1.5）', () => {
    const archive = makeArchive('final-g2b.mp4');
    const store = makeStore({ works: [{ id: 'w1' }] });
    store.upsertSettingKv('finalVideo:w1', archive);
    store.upsertSettingKv('finalVideo:w2', archive);
    store.kv['finalVideo:blank'] = '   ';   // 纯空白 ⇒ 非法行
    store.kv['finalVideo:num'] = 123;       // 非字符串 ⇒ 非法行
    const M = loadMainFns({ store: store });

    let err = null;
    try {
      M.owners(archive, 'w1');
    } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('INVALID_MAPPING_ROWS');
    expect(err.invalidRows).toBe(2);
    // 两个合法行（w2 + 自身被排除）…… 自身被 excl 排除 ⇒ 只有 w2
    expect(err.realWorkIds).toEqual(['w2']);
  });

});
