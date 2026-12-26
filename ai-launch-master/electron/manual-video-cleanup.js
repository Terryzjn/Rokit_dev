'use strict';
/**
 * Rokit · 手动清理（用户主动保存的视频）· 独立清理模块
 *
 * 范围硬边界（**只这两个固定目录**）：
 *   · savedVideos    → <userData>/saved-videos/   用户点「保存视频」写入（caption:save-final 复制）
 *   · retainedVideos → <userData>/videos/         用户点「保留录屏」写入（retainRecording 移动）
 *
 * 绝不触碰：work-videos/（作品关联成品归档）、temp/videos/{recorder,final,work,source}/、
 *          voice-profiles/、temp/voices/、任何 finalVideo: 映射指向的文件。
 *          unlinked-videos/ 在仓库中**不存在**（paths.RELATIVE_DIRS 九类目录里没有它），
 *          本模块既不实现它、也不创建它。
 *
 * 与既有机制的关系：
 *   · electron/video-cache-cleanup.js（既有手动缓存清理，recorder/final/finalAssets 三组
 *     全部是 temp 目录）**保持原样**：本模块不 require 它、也不修改它。
 *   · 安全内核（normalizeAbs / pathKey / isInsideRoot / tryRealpath / safeLstat /
 *     checkPathComponents / identityMatches / snapshotOf / verifyTargetInRoot / errCode）
 *     与 video-cache-cleanup.js **同构**，但在本文件内**独立复制**，不共用文件。
 *
 * 身份保护（fail-closed）：
 *   · saved-videos/  ：必须有 savedVideo: 标记（settings_kv 前缀）且指纹（size + mtimeMs）
 *                      与磁盘当前文件**完全一致**；无标记 / 标记损坏 / 指纹不符 ⇒ 受保护。
 *   · videos/        ：文件名必须匹配 RECORDER_VIDEO_PATTERN，且**必须**有同名 .meta.json
 *                      sidecar（retainRecording 的产物）；缺 sidecar ⇒ 受保护。
 *
 * 引用保护（D-23）：
 *   · 仍然**真实查询** deps.assessReferences；只认「明确确认有引用」为阻断。
 *   · 「无引用」**不**等于「已确认无引用」⇒ 不据此放行，继续走标记 / sidecar / 命名判据。
 *   · 查询抛错 / 结果异常 / error 非空 ⇒ 受保护（reference-check-failed）。
 *
 * token 化：扫描时发放一次性随机 token（仅主进程内存）；删除只接受 token；
 *          TTL 10 分钟；一次性消费；单批上限 500；渲染层**绝不**传路径。
 *
 * 已知局限（明确声明，不夸大）：
 *   · 路径检查与 unlink 之间存在 TOCTOU 窗口；本模块把最后一次 lstat 紧邻 unlink 以压缩
 *     窗口，但**不声称彻底消除**并发替换风险。
 *   · 首版**不做**孤儿 sidecar 清理（只统计展示）。
 *   · 目录内的子目录等非普通文件不进入清单（永不删除）；仅普通文件与符号链接进入清单。
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const GROUP_KEYS = ['savedVideos', 'retainedVideos'];
// 两个组各自有独立目录 ⇒ open-folder 白名单与 GROUP_KEYS 相同
const OPEN_FOLDER_GROUPS = ['savedVideos', 'retainedVideos'];
const TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_PURGE_TOKENS = 500;
const SAVED_VIDEO_MARKER_PREFIX = 'savedVideo:';
const RECORDER_VIDEO_PATTERN = /^[a-f0-9]{8,32}\.(webm|mp4|mov|mkv)$/i;
const SIDECAR_SUFFIX = '.meta.json';
const SAVED_VIDEO_EXT = '.mp4';

// ---------------------------------------------------------------------------
// 安全内核（与 electron/video-cache-cleanup.js 同构，独立复制，不共用文件）
// ---------------------------------------------------------------------------

function normalizeAbs(p) {
  if (typeof p !== 'string') throw new TypeError('path-not-string');
  const t = p.trim();
  if (!t) throw new Error('path-empty');
  const r = path.resolve(t);
  if (!r) throw new Error('path-unresolvable');
  return r;
}

function pathKey(p) {
  const s = String(p || '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

/** 严格判断 target 是 root 的真子目录（不是字符串前缀比较） */
function isInsideRoot(root, target) {
  const rel = path.relative(root, target);
  if (!rel) return false;
  if (rel.startsWith('..')) return false;
  if (path.isAbsolute(rel)) return false;
  return true;
}

function tryRealpath(fsMod, p) {
  try { return fsMod.realpathSync(p); } catch (_e) { return null; }
}

function safeLstat(fsMod, p) {
  try { return fsMod.lstatSync(p); } catch (_e) { return null; }
}

/** 逐级检查 root→target 的中间组件：不得是符号链接/junction，必须是目录，且不得逃逸 */
function checkPathComponents(fsMod, rootReal, targetReal) {
  if (!isInsideRoot(rootReal, targetReal)) return { ok: false, reason: 'path-escape' };
  const parts = path.relative(rootReal, targetReal).split(path.sep).filter(Boolean);
  let cur = rootReal;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = path.join(cur, parts[i]);
    const st = safeLstat(fsMod, cur);
    if (!st) return { ok: false, reason: 'path-component-missing' };
    if (st.isSymbolicLink()) return { ok: false, reason: 'symlink-in-path' };
    if (!st.isDirectory()) return { ok: false, reason: 'path-component-not-dir' };
    const real = tryRealpath(fsMod, cur);
    if (!real) return { ok: false, reason: 'path-component-unresolvable' };
    if (!isInsideRoot(rootReal, real)) return { ok: false, reason: 'path-escape' };
  }
  return { ok: true };
}

/** 身份比对：size + mtimeMs 必需；ino 可用则必需；ino 不可用时退化为 birthtimeMs（保守） */
function identityMatches(st, snap) {
  if (!st || !snap) return false;
  if (st.size !== snap.size) return false;
  if (Math.round(st.mtimeMs) !== Math.round(snap.mtimeMs)) return false;
  const inoAvail = typeof st.ino === 'number' && st.ino > 0 &&
    typeof snap.ino === 'number' && snap.ino > 0;
  if (inoAvail) return st.ino === snap.ino;
  const birthAvail = typeof st.birthtimeMs === 'number' && st.birthtimeMs > 0 &&
    typeof snap.birthtimeMs === 'number' && snap.birthtimeMs > 0;
  if (birthAvail) return Math.round(st.birthtimeMs) === Math.round(snap.birthtimeMs);
  return true;
}

function snapshotOf(st) {
  return {
    size: st.size,
    mtimeMs: Math.round(st.mtimeMs),
    ino: typeof st.ino === 'number' ? st.ino : 0,
    birthtimeMs: typeof st.birthtimeMs === 'number' ? Math.round(st.birthtimeMs) : 0
  };
}

/**
 * 只暴露错误码：**绝不**把可能含绝对路径的原始 err.message 泄露给渲染层。
 * （Node 的 fs 错误消息形如 "ENOENT: no such file or directory, scandir 'C:\\...'"）
 */
function errCode(err) {
  if (!err) return '';
  const code = String(err.code || '').trim();
  if (code) return code;
  const name = String(err.name || '').trim();
  if (name && name !== 'Error') return name;
  return 'unknown-error';
}

/** 目标 + 根目录的完整安全复核（nameOk 决定该文件名是否被允许） */
function verifyTargetInRoot(fsMod, root, absPath, expectedName, nameOk) {
  const rootReal = tryRealpath(fsMod, root);
  if (!rootReal) return { ok: false, reason: 'root-unavailable' };
  if (!isInsideRoot(root, absPath)) return { ok: false, reason: 'path-escape' };
  const name = path.basename(absPath);
  if (expectedName && name !== expectedName) return { ok: false, reason: 'name-mismatch' };
  if (!nameOk(name)) return { ok: false, reason: 'name-not-allowed' };
  const lst = safeLstat(fsMod, absPath);
  if (!lst) return { ok: false, reason: 'file-missing' };
  if (lst.isSymbolicLink()) return { ok: false, reason: 'symlink' };
  if (!lst.isFile()) return { ok: false, reason: 'not-regular-file' };
  const real = tryRealpath(fsMod, absPath);
  if (!real) return { ok: false, reason: 'path-unresolvable' };
  if (!isInsideRoot(rootReal, real)) return { ok: false, reason: 'path-escape' };
  const comp = checkPathComponents(fsMod, rootReal, real);
  if (!comp.ok) return { ok: false, reason: comp.reason };
  return { ok: true, stat: lst, real: real, rootReal: rootReal };
}

// ---------------------------------------------------------------------------
// 命名判据
// ---------------------------------------------------------------------------

/** saved-videos/ 只允许 *.mp4（扩展名大小写不敏感；裸 ".mp4" 不算） */
function savedVideoNameOk(name) {
  if (typeof name !== 'string' || !name) return false;
  if (name.length <= SAVED_VIDEO_EXT.length) return false;
  return path.extname(name).toLowerCase() === SAVED_VIDEO_EXT;
}

/** videos/ 主视频命名白名单（与 recorder 的 RECORDER_VIDEO_PATTERN 完全一致） */
function retainedNameOk(name) {
  return typeof name === 'string' && RECORDER_VIDEO_PATTERN.test(name);
}

/** 是否为合法 sidecar 文件名（<主视频名>.meta.json，且主视频名在白名单内） */
function isSidecarName(name) {
  return typeof name === 'string' &&
    name.length > SIDECAR_SUFFIX.length &&
    name.endsWith(SIDECAR_SUFFIX) &&
    RECORDER_VIDEO_PATTERN.test(name.slice(0, name.length - SIDECAR_SUFFIX.length));
}

/** 该 sidecar 对应的主视频名 */
function sidecarStem(name) {
  return name.slice(0, name.length - SIDECAR_SUFFIX.length);
}

/**
 * savedVideo: 标记键 = 前缀 + sha256(规范化绝对路径)。
 * ★ 规范化口径必须与 store.js 的 savedVideoMarkerKey **完全一致**（win32 小写 + path.resolve）。
 */
function savedVideoMarkerKey(absPath) {
  const abs = normalizeAbs(absPath);
  return SAVED_VIDEO_MARKER_PREFIX +
    crypto.createHash('sha256').update(pathKey(abs), 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// 服务工厂
// ---------------------------------------------------------------------------

/**
 * @param {Object} deps 依赖注入
 * @param {Object} deps.roots {savedVideos, retainedVideos} 必填，缺任一 ⇒ 抛错
 * @param {Function} deps.listSavedVideoMarkers () => [{ key, path, bytes, mtimeMs }]
 * @param {Function} deps.assessReferences ({group, absPath}) => { referenced, complete, error }
 * @param {Function} deps.deleteMarker (key) => { ok } | void   文件删除成功后同步删除标记
 * @param {Function} deps.openPath (dir) => Promise<string>
 * @param {Object} [deps.fs] / [deps.crypto] / [deps.now] 测试注入
 */
function createManualVideoCleanup(deps) {
  const opts = deps || {};
  const fsMod = opts.fs || fs;
  const cryptoMod = opts.crypto || crypto;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  if (!opts.roots || !opts.roots.savedVideos || !opts.roots.retainedVideos) {
    throw new Error('manual-video-cleanup: roots.savedVideos / roots.retainedVideos are required');
  }
  const roots = {
    savedVideos: normalizeAbs(opts.roots.savedVideos),
    retainedVideos: normalizeAbs(opts.roots.retainedVideos)
  };

  const listSavedVideoMarkers = typeof opts.listSavedVideoMarkers === 'function'
    ? opts.listSavedVideoMarkers : null;
  const assessReferences = typeof opts.assessReferences === 'function'
    ? opts.assessReferences : null;
  const deleteMarker = typeof opts.deleteMarker === 'function' ? opts.deleteMarker : null;
  const openPath = typeof opts.openPath === 'function' ? opts.openPath : null;

  /** token → 目标快照（仅主进程内存） */
  const tokens = new Map();
  /** group → 当前批次 token 集合 */
  const batchTokens = { savedVideos: new Set(), retainedVideos: new Set() };

  function groupRoot(group) {
    if (!GROUP_KEYS.includes(group)) return null;
    return roots[group];
  }
  function groupNameOk(group) {
    return group === 'savedVideos' ? savedVideoNameOk : retainedNameOk;
  }
  function invalidateGroupTokens(group) {
    const set = batchTokens[group];
    if (!set) return 0;
    let n = 0;
    set.forEach((t) => { if (tokens.delete(t)) n++; });
    set.clear();
    return n;
  }
  function makeToken() {
    return cryptoMod.randomBytes(16).toString('hex');
  }

  function emptyGroupStats(group) {
    return {
      group: group,
      ok: true,
      root: null,                 // ★ 一律 null：绝不泄露绝对路径
      exists: false,
      blocked: false, blockedReason: '', error: '',
      totalCount: 0, totalBytes: 0,
      eligibleCount: 0, eligibleBytes: 0,
      protectedCount: 0, protectedBytes: 0,
      sidecarCount: 0, orphanSidecarCount: 0,
      items: []
    };
  }

  // -- savedVideo: 标记索引 -------------------------------------------------

  /**
   * 载入标记并建立索引。ok:false ⇒ savedVideos 整组禁止删除（fail-closed）。
   *   byKey  : settings_kv 键 → 记录（含损坏记录）
   *   byPath : 规范化路径 → 记录
   */
  function loadMarkerIndex() {
    if (!listSavedVideoMarkers) {
      return { ok: false, error: 'marker-source-unavailable', byKey: new Map(), byPath: new Map() };
    }
    let list = null;
    try {
      list = listSavedVideoMarkers();
    } catch (err) {
      return { ok: false, error: errCode(err), byKey: new Map(), byPath: new Map() };
    }
    if (!Array.isArray(list)) {
      return { ok: false, error: 'not-an-array', byKey: new Map(), byPath: new Map() };
    }
    const byKey = new Map();
    const byPath = new Map();
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const key = (typeof entry.key === 'string') ? entry.key.trim() : '';
      const rawPath = (typeof entry.path === 'string') ? entry.path.trim() : '';
      let abs = '';
      if (rawPath) { try { abs = normalizeAbs(rawPath); } catch (_e) { abs = ''; } }
      // ★ 损坏判定：显式 corrupt / 缺键（无法在删除后同步清理 DB）/ 路径无效
      const corrupt = entry.corrupt === true || !key || !abs;
      const rec = {
        key: key,
        abs: abs,
        corrupt: corrupt,
        bytes: (typeof entry.bytes === 'number' && isFinite(entry.bytes)) ? entry.bytes : null,
        mtimeMs: (typeof entry.mtimeMs === 'number' && isFinite(entry.mtimeMs)) ? entry.mtimeMs : null
      };
      if (key) byKey.set(key, rec);
      if (abs) {
        const pk = pathKey(abs);
        if (!byPath.has(pk)) byPath.set(pk, rec);
      }
    }
    return { ok: true, error: '', byKey: byKey, byPath: byPath };
  }

  /** 取出该文件对应的标记记录（先按路径，再按重算的键） */
  function lookupMarker(index, absPath) {
    const expectedKey = savedVideoMarkerKey(absPath);
    const byPathRec = index.byPath.get(pathKey(absPath)) || null;
    const byKeyRec = index.byKey.get(expectedKey) || null;
    return { expectedKey: expectedKey, rec: byPathRec || byKeyRec, byPath: byPathRec, byKey: byKeyRec };
  }

  /**
   * 标记判定。返回 { ok:true, key } 或 { ok:false, reason }。
   *   no-marker / marker-corrupt / marker-stale
   */
  function checkMarker(index, absPath, st) {
    const hit = lookupMarker(index, absPath);
    const rec = hit.rec;
    if (!rec) return { ok: false, reason: 'no-marker' };
    if (rec.corrupt) return { ok: false, reason: 'marker-corrupt' };
    // 路径与键必须自洽（键必须是该路径的哈希），否则视为损坏
    if (pathKey(rec.abs) !== pathKey(absPath) || rec.key !== hit.expectedKey) {
      return { ok: false, reason: 'marker-corrupt' };
    }
    if (rec.bytes === null || rec.mtimeMs === null) return { ok: false, reason: 'marker-stale' };
    if (rec.bytes !== st.size) return { ok: false, reason: 'marker-stale' };
    if (Math.round(rec.mtimeMs) !== Math.round(st.mtimeMs)) return { ok: false, reason: 'marker-stale' };
    return { ok: true, key: rec.key };
  }

  // -- 引用保护（D-23）-----------------------------------------------------

  /**
   * 只认「明确确认有引用」为阻断；查询异常 / 结果异常 / error 非空 ⇒ 受保护。
   * ★ references.length === 0 **不**等于「已确认无引用」⇒ 不据此放行。
   */
  function checkReferences(group, absPath) {
    if (!assessReferences) {
      return { ok: false, reason: 'reference-check-failed', detail: 'assessor-unavailable' };
    }
    let res = null;
    let thrown = null;
    try {
      res = assessReferences({ group: group, absPath: absPath });
    } catch (err) { thrown = err; }
    if (thrown) {
      return { ok: false, reason: 'reference-check-failed', detail: errCode(thrown) };
    }
    if (!res || typeof res !== 'object') {
      return { ok: false, reason: 'reference-check-failed', detail: 'invalid-result' };
    }
    const refs = Array.isArray(res.references) ? res.references : null;
    if (res.referenced === true || (refs !== null && refs.length > 0)) {
      return { ok: false, reason: 'referenced', detail: '' };
    }
    const errorText = (typeof res.error === 'string') ? res.error.trim() : (res.error ? String(res.error) : '');
    if (errorText) {
      return { ok: false, reason: 'reference-check-failed', detail: errorText };
    }
    return { ok: true };
  }

  // -- 扫描 ----------------------------------------------------------------

  function readDirents(dir) {
    try {
      return { dirents: fsMod.readdirSync(dir, { withFileTypes: true }), error: '' };
    } catch (err) {
      if (err && err.code === 'ENOENT') return { dirents: null, error: '' };
      return { dirents: null, error: 'scan-failed:' + errCode(err) };
    }
  }

  /** 目录内进入清单的条目：普通文件 + 符号链接（子目录等一律不进清单，永不删除） */
  function collectCandidates(dir, dirents, skipSidecars) {
    const out = [];
    for (const d of dirents) {
      const name = d.name;
      if (skipSidecars && isSidecarName(name)) continue;
      const abs = path.join(dir, name);
      const st = safeLstat(fsMod, abs);
      if (!st) continue;                                   // 刚消失的文件不计入
      const isSymlink = d.isSymbolicLink() || st.isSymbolicLink();
      if (!isSymlink && !st.isFile()) continue;            // 目录 / 其它类型：永不删除
      out.push({ name: name, abs: abs, st: st, isSymlink: isSymlink, isFile: st.isFile() && !isSymlink });
    }
    return out;
  }

  /** sidecar 统计：总数 + 孤儿数（首版不清理孤儿 sidecar，只统计展示） */
  function countSidecars(dirents) {
    const videoNames = new Set();
    for (const d of dirents) {
      if (RECORDER_VIDEO_PATTERN.test(d.name)) videoNames.add(d.name);
    }
    let sidecarCount = 0;
    let orphanSidecarCount = 0;
    for (const d of dirents) {
      if (!isSidecarName(d.name)) continue;
      sidecarCount++;
      if (!videoNames.has(sidecarStem(d.name))) orphanSidecarCount++;
    }
    return { sidecarCount: sidecarCount, orphanSidecarCount: orphanSidecarCount };
  }

  function newItem(group, c) {
    return {
      name: c.name,
      group: group,
      size: c.st.size,
      mtimeMs: Math.round(c.st.mtimeMs),
      eligible: false,
      protected: true,
      reason: '',
      detail: '',
      token: null
    };
  }

  function finishItem(stats, item, size) {
    if (item.eligible) {
      stats.eligibleCount++;
      stats.eligibleBytes += size;
    } else {
      stats.protectedCount++;
      stats.protectedBytes += size;
    }
    stats.items.push(item);
  }

  /** 发放一次性 token（仅主进程内存，映射绝不进入渲染层） */
  function issueToken(group, absPath, name, st, extra) {
    const token = makeToken();
    tokens.set(token, Object.assign({
      token: token,
      group: group,
      absPath: absPath,
      name: name,
      createdAt: now()
    }, snapshotOf(st), extra || {}));
    batchTokens[group].add(token);
    return token;
  }

  function scanSavedVideos() {
    const stats = emptyGroupStats('savedVideos');
    const dir = roots.savedVideos;
    const read = readDirents(dir);
    if (!read.dirents) {
      stats.error = read.error;
      if (read.error) stats.ok = false;
      return stats;
    }
    stats.exists = true;
    const candidates = collectCandidates(dir, read.dirents, false);

    // ★ 标记来源 / 标记删除通道缺失 ⇒ 整组禁止删除（fail-closed，绝不发 token）
    const index = loadMarkerIndex();
    let blockReason = '';
    let blockDetail = '';
    if (!index.ok) { blockReason = 'marker-enumeration-failed'; blockDetail = index.error; }
    else if (!deleteMarker) { blockReason = 'marker-store-unavailable'; blockDetail = 'deleteMarker 未注入'; }

    for (const c of candidates) {
      stats.totalCount++;
      stats.totalBytes += c.st.size;
      const item = newItem('savedVideos', c);
      try {
        if (blockReason) {
          item.reason = blockReason;
          item.detail = blockDetail;
        } else if (!savedVideoNameOk(c.name)) {
          item.reason = 'name-not-allowed';
        } else if (c.isSymlink) {
          item.reason = 'symlink';
        } else if (!c.isFile) {
          item.reason = 'not-regular-file';
        } else {
          const v = verifyTargetInRoot(fsMod, dir, c.abs, c.name, savedVideoNameOk);
          if (!v.ok) {
            item.reason = v.reason;
          } else {
            const m = checkMarker(index, c.abs, v.stat);
            if (!m.ok) {
              item.reason = m.reason;
            } else {
              const r = checkReferences('savedVideos', c.abs);
              if (!r.ok) {
                item.reason = r.reason;
                item.detail = r.detail || '';
              } else {
                item.token = issueToken('savedVideos', c.abs, c.name, v.stat, {
                  markerKey: m.key,
                  sidecar: null
                });
                item.eligible = true;
                item.protected = false;
                item.reason = '';
                item.detail = '';
              }
            }
          }
        }
      } catch (err) {
        // ★ 任何意外都按受保护处理，绝不发放 token
        item.eligible = false;
        item.protected = true;
        item.token = null;
        item.reason = 'scan-failed';
        item.detail = errCode(err);
      }
      finishItem(stats, item, c.st.size);
    }

    if (blockReason) {
      stats.blocked = true;
      stats.blockedReason = blockReason;
      stats.error = blockReason + (blockDetail ? (':' + blockDetail) : '');
      stats.ok = false;
      stats.eligibleCount = 0;
      stats.eligibleBytes = 0;
      stats.protectedCount = stats.totalCount;
      stats.protectedBytes = stats.totalBytes;
      for (const it of stats.items) {
        it.token = null;
        it.eligible = false;
        it.protected = true;
        if (!it.reason) it.reason = blockReason;
      }
    }
    return stats;
  }

  function scanRetainedVideos() {
    const stats = emptyGroupStats('retainedVideos');
    const dir = roots.retainedVideos;
    const read = readDirents(dir);
    if (!read.dirents) {
      stats.error = read.error;
      if (read.error) stats.ok = false;
      return stats;
    }
    stats.exists = true;
    const sc = countSidecars(read.dirents);
    stats.sidecarCount = sc.sidecarCount;
    stats.orphanSidecarCount = sc.orphanSidecarCount;
    // sidecar 是主视频的附属物，不作为独立条目进入清单
    const candidates = collectCandidates(dir, read.dirents, true);

    for (const c of candidates) {
      stats.totalCount++;
      stats.totalBytes += c.st.size;
      const item = newItem('retainedVideos', c);
      try {
        if (!retainedNameOk(c.name)) {
          item.reason = 'name-not-allowed';
        } else if (c.isSymlink) {
          item.reason = 'symlink';
        } else if (!c.isFile) {
          item.reason = 'not-regular-file';
        } else {
          const v = verifyTargetInRoot(fsMod, dir, c.abs, c.name, retainedNameOk);
          if (!v.ok) {
            item.reason = v.reason;
          } else {
            // ★ sidecar 是身份证明：缺失 ⇒ 无法确认身份 ⇒ 受保护（no-sidecar）
            const sidecarAbs = c.abs + SIDECAR_SUFFIX;
            const sidecarName = path.basename(sidecarAbs);
            const sv = verifyTargetInRoot(fsMod, dir, sidecarAbs, sidecarName, isSidecarName);
            if (!sv.ok) {
              item.reason = (sv.reason === 'file-missing') ? 'no-sidecar' : ('sidecar-' + sv.reason);
            } else {
              const r = checkReferences('retainedVideos', c.abs);
              if (!r.ok) {
                item.reason = r.reason;
                item.detail = r.detail || '';
              } else {
                item.token = issueToken('retainedVideos', c.abs, c.name, v.stat, {
                  markerKey: '',
                  sidecar: Object.assign({ abs: sidecarAbs, name: sidecarName }, snapshotOf(sv.stat))
                });
                item.eligible = true;
                item.protected = false;
                item.reason = '';
                item.detail = '';
              }
            }
          }
        }
      } catch (err) {
        item.eligible = false;
        item.protected = true;
        item.token = null;
        item.reason = 'scan-failed';
        item.detail = errCode(err);
      }
      finishItem(stats, item, c.st.size);
    }
    return stats;
  }

  /**
   * 扫描两个分组。
   * 绝不返回绝对路径；扫描失败必须以 ok:false 明确报告，绝不伪装成空目录。
   */
  function scan(_scanOpts) {
    invalidateGroupTokens('savedVideos');
    invalidateGroupTokens('retainedVideos');
    const savedVideos = scanSavedVideos();
    const retainedVideos = scanRetainedVideos();
    return {
      ok: !savedVideos.error && !retainedVideos.error,
      scannedAt: now(),
      groups: { savedVideos: savedVideos, retainedVideos: retainedVideos }
    };
  }

  // -- 删除 ----------------------------------------------------------------

  /**
   * 删除（purge）。只接受 token 数组。
   * 绝不接受渲染层传入的绝对路径 / 文件名 / sidecar 路径 / 目录。
   */
  function purge(purgeOpts) {
    const o = purgeOpts || {};
    const out = {
      ok: true,
      removedCount: 0, skippedCount: 0, failedCount: 0, bytesFreed: 0,
      items: [], dryRun: o.dryRun === true
    };
    const list = Array.isArray(o.tokens) ? o.tokens : null;
    if (!list) {
      out.ok = false;
      out.error = 'invalid-tokens';
      return out;
    }
    // 数量上限：渲染层无法指定路径，单次提交的数量必须有上限
    if (list.length > MAX_PURGE_TOKENS) {
      out.ok = false;
      out.error = 'too-many-tokens';
      return out;
    }

    const push = (token, name, group, status, reason, bytes, detail, freed) => {
      out.items.push({
        token: token || '', name: name || '', group: group || '',
        status: status, reason: reason || '', bytes: bytes || 0, detail: detail || ''
      });
      if (status === 'removed') { out.removedCount++; out.bytesFreed += bytes || 0; }
      else if (status === 'failed') { out.failedCount++; }
      else { out.skippedCount++; }
      // freed：已真实从磁盘删除的字节（如实反映释放量，即使该条因附属物失败而记 failed）
      if (typeof freed === 'number' && freed > 0) out.bytesFreed += freed;
    };
    // removedCount 只统计**用户选中的主目标**；sidecar / 标记属于附属物，
    //   成功时并入主条目的 detail 与 bytesFreed，失败时单列一条 failed（绝不报成功）。

    let markerIndex = null;
    function ensureMarkerIndex() {
      if (markerIndex === null) markerIndex = loadMarkerIndex();
      return markerIndex;
    }

    for (const raw of list) {
      if (typeof raw !== 'string' || !raw) {
        push('', '', '', 'skipped', 'invalid-token', 0, '');
        continue;
      }
      const snap = tokens.get(raw);
      if (!snap) {
        // 无效 / 过期 / 已使用过的 token 一律拒绝
        push(raw, '', '', 'skipped', 'invalid-or-expired-token', 0, '');
        continue;
      }
      if (now() - snap.createdAt > TOKEN_TTL_MS) {
        tokens.delete(raw);
        if (batchTokens[snap.group]) batchTokens[snap.group].delete(raw);
        push(raw, snap.name, snap.group, 'skipped', 'token-expired', 0, '');
        continue;
      }
      // 一次性使用：消费后立即从 Map 移除，重复提交不会再次删除
      tokens.delete(raw);
      if (batchTokens[snap.group]) batchTokens[snap.group].delete(raw);

      const group = snap.group;
      const root = groupRoot(group);
      const absPath = snap.absPath;
      if (!root) {
        push(raw, snap.name, group, 'skipped', 'invalid-group', 0, '');
        continue;
      }

      const v = verifyTargetInRoot(fsMod, root, absPath, snap.name, groupNameOk(group));
      if (!v.ok) {
        push(raw, snap.name, group, 'skipped', v.reason, 0, '');
        continue;
      }
      if (!identityMatches(v.stat, snap)) {
        push(raw, snap.name, group, 'skipped', 'changed-since-scan', 0, '');
        continue;
      }

      // ---- 删除前二次身份复核（标记 / sidecar 可能已变化）----
      if (group === 'savedVideos') {
        const idx = ensureMarkerIndex();
        if (!idx.ok) {
          push(raw, snap.name, group, 'skipped', 'marker-enumeration-failed', 0, idx.error || '');
          continue;
        }
        const m = checkMarker(idx, absPath, v.stat);
        if (!m.ok) {
          push(raw, snap.name, group, 'skipped', m.reason, 0, '');
          continue;
        }
        snap.markerKey = m.key;
      } else if (group === 'retainedVideos') {
        const sc = snap.sidecar;
        if (!sc || typeof sc.abs !== 'string') {
          push(raw, snap.name, group, 'skipped', 'no-sidecar', 0, '');
          continue;
        }
        // ★ 先确认 sidecar 仍可安全删除，再删主视频（避免制造孤儿 sidecar）
        const sv = verifyTargetInRoot(fsMod, root, sc.abs, sc.name, isSidecarName);
        if (!sv.ok) {
          push(raw, snap.name, group, 'skipped', (sv.reason === 'file-missing') ? 'no-sidecar' : ('sidecar-' + sv.reason), 0, '');
          continue;
        }
        if (!identityMatches(sv.stat, sc)) {
          push(raw, snap.name, group, 'skipped', 'sidecar-changed-since-scan', 0, '');
          continue;
        }
      }

      // ---- 删除前重新查询引用（引用可能已变化）----
      const ref = checkReferences(group, absPath);
      if (!ref.ok) {
        push(raw, snap.name, group, 'skipped', ref.reason, 0, ref.detail || '');
        continue;
      }

      if (out.dryRun) {
        push(raw, snap.name, group, 'skipped', 'dry-run', 0, '');
        continue;
      }

      // 最后一次 lstat 紧邻 unlink（TOCTOU 窗口已压到最小，但并未消除）
      const last = safeLstat(fsMod, absPath);
      if (!last || !last.isFile() || last.isSymbolicLink() || !identityMatches(last, snap)) {
        push(raw, snap.name, group, 'skipped', 'changed-since-scan', 0, '');
        continue;
      }
      try {
        fsMod.unlinkSync(absPath);
      } catch (err) {
        // 单文件失败不影响其它文件；失败必须如实反馈
        push(raw, snap.name, group, 'failed', 'delete-failed', 0, errCode(err));
        continue;
      }
      const mainBytes = last.size;

      // ---- 附属物：sidecar（videos/）----
      let sidecarBytes = 0;
      let mainDetail = '';
      let sidecarFailed = false;
      let sidecarDetail = '';
      if (group === 'retainedVideos' && snap.sidecar) {
        const sc = snap.sidecar;
        const slast = safeLstat(fsMod, sc.abs);
        try {
          if (!slast || !slast.isFile() || slast.isSymbolicLink() || !identityMatches(slast, sc)) {
            throw new Error('sidecar-changed-since-scan');
          }
          fsMod.unlinkSync(sc.abs);
          sidecarBytes = slast.size;
          mainDetail = 'sidecar 已一并删除';
        } catch (err) {
          sidecarFailed = true;
          sidecarDetail = '主视频已删除，sidecar 残留（' + errCode(err) + '）';
        }
      }

      if (sidecarFailed) {
        // ★ 主视频已删、sidecar 残留：整条按 failed 报告，**绝不**报成功；
        //   已真实删除的主视频字节仍计入 bytesFreed（如实反映磁盘释放量）。
        push(raw, snap.name, group, 'failed', 'sidecar-delete-failed', mainBytes, sidecarDetail, mainBytes);
      } else {
        push(raw, snap.name, group, 'removed', '', mainBytes + sidecarBytes, mainDetail);
      }

      // ---- 数据库一致性：文件删除成功后同步删除标记 ----
      if (group === 'savedVideos') {
        const key = snap.markerKey;
        if (!key) {
          push('', snap.name, group, 'failed', 'marker-delete-failed', 0, '文件已删除，但标记键缺失');
        } else {
          let failed = false;
          let detail = '';
          try {
            const r = deleteMarker(key);
            if (r && typeof r === 'object' && r.ok === false) {
              failed = true;
              detail = String(r.error || 'marker-delete-rejected');
            }
          } catch (err) {
            failed = true;
            detail = errCode(err);
          }
          if (failed) {
            push('', snap.name, group, 'failed', 'marker-delete-failed', 0,
              '文件已删除，但标记清理失败（' + detail + '）');
          }
        }
      }
    }
    return out;
  }

  // -- 打开文件夹 ----------------------------------------------------------

  /**
   * 打开固定白名单目录。只接受 'savedVideos' | 'retainedVideos'。
   * 打开成功后使该组当前扫描批次的 token 全部失效（渲染层必须重新扫描）。
   */
  async function openFolder(group) {
    if (!OPEN_FOLDER_GROUPS.includes(group)) {
      return { ok: false, group: String(group || ''), error: 'invalid-group' };
    }
    if (!openPath) {
      return { ok: false, group: group, error: 'open-path-unavailable' };
    }
    const dir = groupRoot(group);
    if (!dir) {
      return { ok: false, group: group, error: 'invalid-group' };
    }
    try {
      if (!fsMod.existsSync(dir)) {
        // 目录由主进程固定构造后创建，不接受任何渲染层输入
        fsMod.mkdirSync(dir, { recursive: true });
      }
    } catch (err) {
      // 只回传错误码：fs 错误消息里含完整绝对路径，绝不能泄露给渲染层
      return { ok: false, group: group, error: 'mkdir-failed:' + errCode(err) };
    }
    let errText = '';
    try {
      const r = await openPath(dir);
      errText = r ? String(r) : '';
    } catch (err) {
      errText = err && err.message ? String(err.message) : String(err);
    }
    if (errText) {
      // shell.openPath 失败时返回的是错误字符串，不能只看有没有抛异常
      return { ok: false, group: group, error: 'open-failed' };
    }
    const invalidated = invalidateGroupTokens(group);
    return { ok: true, group: group, invalidatedTokens: invalidated };
  }

  return {
    scan: scan,
    purge: purge,
    openFolder: openFolder,
    getGroupRoot: groupRoot,
    invalidateGroup: invalidateGroupTokens,
    // 仅供测试观察内部状态
    _tokens: tokens,
    _batchTokens: batchTokens
  };
}

module.exports = {
  createManualVideoCleanup: createManualVideoCleanup,
  GROUP_KEYS: GROUP_KEYS,
  OPEN_FOLDER_GROUPS: OPEN_FOLDER_GROUPS,
  TOKEN_TTL_MS: TOKEN_TTL_MS,
  MAX_PURGE_TOKENS: MAX_PURGE_TOKENS,
  SAVED_VIDEO_MARKER_PREFIX: SAVED_VIDEO_MARKER_PREFIX,
  RECORDER_VIDEO_PATTERN: RECORDER_VIDEO_PATTERN,
  SIDECAR_SUFFIX: SIDECAR_SUFFIX,
  // 安全内核（与 video-cache-cleanup.js 同构，独立复制）
  normalizeAbs: normalizeAbs,
  pathKey: pathKey,
  isInsideRoot: isInsideRoot,
  identityMatches: identityMatches,
  snapshotOf: snapshotOf,
  savedVideoNameOk: savedVideoNameOk,
  retainedNameOk: retainedNameOk,
  isSidecarName: isSidecarName,
  savedVideoMarkerKey: savedVideoMarkerKey
};
