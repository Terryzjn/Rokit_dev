'use strict';
/**
 * Rokit · 视频缓存管理（设置页手动清理）· 独立清理模块
 *
 * 独立实现，不复用也不修改 `video-temp-cleanup.js`（既有自动清理逻辑），
 * 不触碰 `store.js` / `ai-demo.js` / `video-source.js` 的既有行为。
 *
 * 安全约束：
 *  1. 固定白名单根目录（recorder / final），渲染层不能传目录、绝对路径或文件名。
 *  2. token 化：扫描生成一次性随机 token，删除只接受 token；token→路径映射只在主进程内存。
 *  3. 活动录屏保护：来源 `require('./video-source').listInternalAssets()`；
 *     枚举异常 / 资产路径无效 ⇒ recorder 整组禁止删除。
 *     删除前（purge）会**再枚举一次**（批次级预检）：扫描之后才被登记为活动资产的
 *     文件按**单文件**跳过；枚举失败则本批次 recorder 全部跳过（fail closed）。
 *  4. final 引用保护：复用 `store.assessFinalVideoCleanup(filePath, { managed: true })`，
 *     仅 ok===true && eligible===true 才可删除；store 不可用 ⇒ final 整组禁止删除。
 *  5. 新鲜度保护：两组统一 5 分钟窗口（额外保护，不代替活动资产/引用/路径校验）。
 *  6. 删除前复核：重新 lstat + realpath + 边界校验 + 身份比对（size/mtime/ino）。
 *
 * 已知局限（明确声明，不夸大）：
 *  - Node 的路径检查与 unlink 之间存在 TOCTOU 窗口；本模块把最后一次 lstat 紧邻 unlink
 *    以压缩窗口，但**不声称彻底消除并发替换风险**。
 *  - Windows junction/reparse point：Node(libuv) 的 lstat 把 junction 标记为 S_IFLNK，
 *    但本模块不单独依赖它，而是叠加 realpath 根目录边界校验；任一无法确认 ⇒ 跳过不删。
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const RECORDER_VIDEO_PATTERN = /^[a-f0-9]{8,32}\.(webm|mp4|mov|mkv)$/i;
const FINAL_VIDEO_PATTERN = /^final-[^\\/:*?"<>|]*\.mp4$/i;
const SIDECAR_SUFFIX = '.meta.json';
const FRESH_WINDOW_MS = 5 * 60 * 1000;
const TOKEN_TTL_MS = 10 * 60 * 1000;
// 单次 purge 允许提交的最大 token 数（渲染层无法指定路径，数量必须有上限）
const MAX_PURGE_TOKENS = 500;
const GROUP_KEYS = ['recorder', 'final'];
const STORE_UNAVAILABLE_CODE = 'ROKIT_STORE_UNAVAILABLE';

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

function snapshotOf(st, extra) {
  const snap = {
    size: st.size,
    mtimeMs: Math.round(st.mtimeMs),
    ino: typeof st.ino === 'number' ? st.ino : 0,
    birthtimeMs: typeof st.birthtimeMs === 'number' ? Math.round(st.birthtimeMs) : 0
  };
  if (extra) Object.keys(extra).forEach((k) => { snap[k] = extra[k]; });
  return snap;
}

/**
 * sidecar 命名是否合法（<主视频名>.meta.json）
 * @param {string} name 文件名
 * @param {Set<string>} [videoNames] 该目录下已存在的主视频文件名集合；
 *        传入时，只有"没有对应主视频"的 sidecar 才算孤儿
 */
function isOrphanSidecarName(name, videoNames) {
  if (!(name.length > SIDECAR_SUFFIX.length &&
    name.endsWith(SIDECAR_SUFFIX) &&
    RECORDER_VIDEO_PATTERN.test(name.slice(0, name.length - SIDECAR_SUFFIX.length)))) return false;
  if (!videoNames) return true;
  return !videoNames.has(name.slice(0, name.length - SIDECAR_SUFFIX.length));
}

/** 是否为合法的 sidecar 文件名（<8位hex>.webm.meta.json） */
function isSidecarName(name) {
  return name.length > SIDECAR_SUFFIX.length &&
    name.endsWith(SIDECAR_SUFFIX) &&
    RECORDER_VIDEO_PATTERN.test(name.slice(0, name.length - SIDECAR_SUFFIX.length));
}

/** 该目录下所有主视频文件名（用于判定 sidecar 是否孤儿） */
function collectVideoNames(dirents) {
  const names = new Set();
  for (const d of dirents) {
    if (RECORDER_VIDEO_PATTERN.test(d.name)) names.add(d.name);
  }
  return names;
}

/**
 * @param {Object} deps 依赖注入
 * @param {Object} deps.roots {recorder,final} 必填
 */
function createVideoCacheCleanup(deps) {
  const opts = deps || {};
  const fsMod = opts.fs || fs;
  const cryptoMod = opts.crypto || crypto;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  if (!opts.roots || !opts.roots.recorder || !opts.roots.final) {
    throw new Error('video-cache-cleanup: roots.recorder / roots.final are required');
  }
  const roots = {
    recorder: normalizeAbs(opts.roots.recorder),
    final: normalizeAbs(opts.roots.final)
  };

  const listInternalAssets = typeof opts.listInternalAssets === 'function'
    ? opts.listInternalAssets
    : function () {
      const vs = require('./video-source');
      if (!vs || typeof vs.listInternalAssets !== 'function') {
        const e = new Error('list-internal-assets-unavailable');
        e.code = 'ROKIT_LIST_INTERNAL_ASSETS_UNAVAILABLE';
        throw e;
      }
      return vs.listInternalAssets();
    };

  const assessFinalVideo = typeof opts.assessFinalVideo === 'function' ? opts.assessFinalVideo : null;
  const openPath = typeof opts.openPath === 'function' ? opts.openPath : null;

  /** token → 目标快照（仅主进程内存） */
  const tokens = new Map();
  /** group → 当前批次 token 集合 */
  const batchTokens = { recorder: new Set(), final: new Set() };

  function groupRoot(group) {
    if (!GROUP_KEYS.includes(group)) return null;
    return roots[group];
  }
  function groupPattern(group) {
    return group === 'recorder' ? RECORDER_VIDEO_PATTERN : FINAL_VIDEO_PATTERN;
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

  /** 目标 + 根目录的完整安全复核 */
  function verifyTarget(group, absPath, expectedName, allowSidecar) {
    const root = roots[group];
    const rootReal = tryRealpath(fsMod, root);
    if (!rootReal) return { ok: false, reason: 'root-unavailable' };
    if (!isInsideRoot(root, absPath)) return { ok: false, reason: 'path-escape' };
    const name = path.basename(absPath);
    if (expectedName && name !== expectedName) return { ok: false, reason: 'name-mismatch' };
    // sidecar 只允许在"主视频已成功删除"之后由主进程内部发起（allowSidecar）
    const nameAllowed = groupPattern(group).test(name) ||
      (allowSidecar === true && group === 'recorder' && isSidecarName(name));
    if (!nameAllowed) return { ok: false, reason: 'name-not-allowed' };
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

  function isFresh(st) {
    return (now() - st.mtimeMs) < FRESH_WINDOW_MS;
  }

  /**
   * 收集并校验活动资产集合。
   * ok:false ⇒ recorder 整组禁止删除（绝不忽略无效资产继续删除）。
   */
  function collectActivePaths(group) {
    let list;
    try {
      list = listInternalAssets();
    } catch (err) {
      return {
        ok: false, reason: 'active-scan-failed',
        error: errCode(err)
      };
    }
    if (!Array.isArray(list)) {
      return { ok: false, reason: 'active-scan-failed', error: 'not-an-array' };
    }
    const root = roots[group];
    const rootReal = tryRealpath(fsMod, root);
    const out = new Set();
    for (const asset of list) {
      if (!asset || typeof asset !== 'object') {
        return { ok: false, reason: 'active-scan-failed', error: 'invalid-asset-entry' };
      }
      const fp = asset.filePath;
      if (typeof fp !== 'string' || !fp.trim()) {
        return { ok: false, reason: 'active-scan-failed', error: 'invalid-asset-filePath' };
      }
      let abs;
      try { abs = normalizeAbs(fp); } catch (_e) {
        return { ok: false, reason: 'active-scan-failed', error: 'unnormalizable-asset-filePath' };
      }
      if (isInsideRoot(root, abs)) {
        const real = tryRealpath(fsMod, abs);
        if (!real) {
          return { ok: false, reason: 'active-scan-failed', error: 'unresolvable-asset-filePath' };
        }
        if (rootReal && !isInsideRoot(rootReal, real)) {
          return { ok: false, reason: 'active-scan-failed', error: 'asset-outside-root' };
        }
        out.add(pathKey(abs));
        out.add(pathKey(real));
      }
    }
    return { ok: true, paths: out };
  }

  function emptyGroupStats(group) {
    return {
      group: group, root: null, exists: false,
      blocked: false, blockedReason: '', error: '',
      totalCount: 0, totalBytes: 0,
      eligibleCount: 0, eligibleBytes: 0,
      protectedCount: 0, protectedBytes: 0,
      orphanSidecarCount: 0, items: []
    };
  }

    // -- 扫描：recorder 组 ----------------------------------------------------

    function scanRecorder() {
      const stats = emptyGroupStats('recorder');
      const dir = roots.recorder;
      stats.root = path.basename(dir);
      let dirents;
      try {
        dirents = fsMod.readdirSync(dir, { withFileTypes: true });
      } catch (err) {
        if (err && err.code === 'ENOENT') { stats.exists = false; return stats; }
        stats.error = 'scan-failed:' + errCode(err);
        return stats;
      }
      stats.exists = true;

      const active = collectActivePaths('recorder');
      if (!active.ok) {
        // 活动资产无法完整枚举 ⇒ recorder 整组禁止删除（不生成任何 token）
        stats.blocked = true;
        stats.blockedReason = active.reason;
        stats.error = 'active-scan-failed: ' + active.error;
        const videoNames = collectVideoNames(dirents);
        for (const d of dirents) {
          const name = d.name;
          if (!RECORDER_VIDEO_PATTERN.test(name)) {
            if (isOrphanSidecarName(name, videoNames)) stats.orphanSidecarCount++;
            continue;
          }
          const st = safeLstat(fsMod, path.join(dir, name));
          const size = st ? st.size : 0;
          stats.totalCount++; stats.totalBytes += size;
          stats.protectedCount++; stats.protectedBytes += size;
          stats.items.push({
            name: name, size: size, mtimeMs: st ? Math.round(st.mtimeMs) : 0,
            protected: true, reason: 'active-scan-failed', detail: active.error, token: null
          });
        }
        return stats;
      }

      const videoNames = collectVideoNames(dirents);
      for (const d of dirents) {
        const name = d.name;
        const abs = path.join(dir, name);
        if (!RECORDER_VIDEO_PATTERN.test(name)) {
          if (isOrphanSidecarName(name, videoNames)) stats.orphanSidecarCount++;
          continue;
        }
        const st = safeLstat(fsMod, abs);
        if (!st) continue;
        stats.totalCount++; stats.totalBytes += st.size;
        const item = {
          name: name, size: st.size, mtimeMs: Math.round(st.mtimeMs),
          protected: false, reason: '', detail: '', token: null, sidecar: null
        };
        if (d.isSymbolicLink() || st.isSymbolicLink()) {
          item.protected = true; item.reason = 'symlink';
        } else if (!st.isFile()) {
          item.protected = true; item.reason = 'not-regular-file';
        } else if (active.paths.has(pathKey(abs))) {
          item.protected = true; item.reason = 'active-session';
        } else if (isFresh(st)) {
          item.protected = true; item.reason = 'recently-modified';
        } else {
          const sidecarAbs = abs + SIDECAR_SUFFIX;
          const sst = safeLstat(fsMod, sidecarAbs);
          let sidecarSnap = null;
          if (sst && sst.isFile() && !sst.isSymbolicLink()) {
            sidecarSnap = {
              abs: sidecarAbs, name: path.basename(sidecarAbs),
              size: sst.size, mtimeMs: Math.round(sst.mtimeMs),
              ino: typeof sst.ino === 'number' ? sst.ino : 0,
              birthtimeMs: typeof sst.birthtimeMs === 'number' ? Math.round(sst.birthtimeMs) : 0
            };
          }
          const token = makeToken();
          tokens.set(token, Object.assign({
            token: token, group: 'recorder', absPath: abs, name: name,
            createdAt: now(), sidecar: sidecarSnap
          }, snapshotOf(st)));
          batchTokens.recorder.add(token);
          item.token = token;
          if (sidecarSnap) item.sidecar = { name: sidecarSnap.name, size: sidecarSnap.size };
          stats.eligibleCount++; stats.eligibleBytes += st.size;
        }
        if (item.protected) { stats.protectedCount++; stats.protectedBytes += st.size; }
        stats.items.push(item);
      }
      return stats;
    }

    // -- 扫描：final 组 ------------------------------------------------------

    function classifyFinalVerdict(verdict) {
      if (!verdict || verdict.ok !== true) {
        return { code: 'assessment-error', detail: (verdict && verdict.reason) ? String(verdict.reason) : '判定失败' };
      }
      // ★ L2-1：eligible 放行**之前**必须确认引用来源完整。
      //   referenceSourcesComplete !== true => 「无法确认无引用」=> fail-closed，保留文件。
      //   ★ 不得由 references.length === 0 推导完整（空引用也可能来自枚举失败）。
      if (verdict.eligible === true) {
        if (verdict.referenceSourcesComplete === true) return { code: '', detail: '' };
        return {
          code: 'reference-sources-incomplete',
          detail: (verdict.reason ? String(verdict.reason) + '；' : '') + '引用来源无法完整确认（已保留）'
        };
      }
      if (Array.isArray(verdict.latestWorkIds) && verdict.latestWorkIds.length) {
        const ids = verdict.latestWorkIds.map((id) => String(id));
        // 公众号草稿的成品视频映射同样以 finalVideo:<owner> 形式登记（owner 以 draft_ 开头）
        const drafts = ids.filter((id) => id.indexOf('draft_') === 0);
        const works = ids.filter((id) => id.indexOf('draft_') !== 0);
        let detail = verdict.reason || '仍被成品视频映射引用';
        if (drafts.length) detail += '（公众号草稿 ×' + drafts.length + '）';
        if (works.length) detail += '（作品 ×' + works.length + '）';
        return { code: 'work-mapped', detail: detail };
      }
      if (Array.isArray(verdict.references) && verdict.references.length) {
        const statuses = verdict.references
          .map((r) => (r && r.status) ? String(r.status) : '')
          .filter(Boolean);
        const uniq = Array.from(new Set(statuses));
        return {
          code: 'plan-referenced',
          detail: (verdict.reason || '仍被计划任务引用') + (uniq.length ? '（' + uniq.join('、') + '）' : '')
        };
      }
      return { code: 'not-managed', detail: (verdict && verdict.reason) ? String(verdict.reason) : '保留' };
    }

    function scanFinal(protectPath) {
      const stats = emptyGroupStats('final');
      const dir = roots.final;
      stats.root = path.basename(dir);
      let dirents;
      try {
        dirents = fsMod.readdirSync(dir, { withFileTypes: true });
      } catch (err) {
        if (err && err.code === 'ENOENT') { stats.exists = false; return stats; }
        stats.error = 'scan-failed:' + errCode(err);
        return stats;
      }
      stats.exists = true;

      if (!assessFinalVideo) {
        // store 不可用 ⇒ final 整组禁止删除
        stats.blocked = true;
        stats.blockedReason = 'store-unavailable';
        stats.error = 'store-unavailable';
        for (const d of dirents) {
          if (!FINAL_VIDEO_PATTERN.test(d.name)) continue;
          const st = safeLstat(fsMod, path.join(dir, d.name));
          const size = st ? st.size : 0;
          stats.totalCount++; stats.totalBytes += size;
          stats.protectedCount++; stats.protectedBytes += size;
          stats.items.push({
            name: d.name, size: size, mtimeMs: st ? Math.round(st.mtimeMs) : 0,
            protected: true, reason: 'store-unavailable', detail: '数据库尚未就绪', token: null
          });
        }
        return stats;
      }

      let protectKey = '';
      if (typeof protectPath === 'string' && protectPath.trim()) {
        try { protectKey = pathKey(normalizeAbs(protectPath)); } catch (_e) { protectKey = ''; }
      }

      // ★ 组级致命原因：任一文件的安全评估抛异常 ⇒ 整组 blocked，绝不发放删除 token
      let groupFatalReason = '';

      for (const d of dirents) {
        const name = d.name;
        const abs = path.join(dir, name);
        if (!FINAL_VIDEO_PATTERN.test(name)) continue;
        const st = safeLstat(fsMod, abs);
        if (!st) continue;
        stats.totalCount++; stats.totalBytes += st.size;
        const item = {
          name: name, size: st.size, mtimeMs: Math.round(st.mtimeMs),
          protected: false, reason: '', detail: '', token: null, sidecar: null
        };
        if (d.isSymbolicLink() || st.isSymbolicLink()) {
          item.protected = true; item.reason = 'symlink';
        } else if (!st.isFile()) {
          item.protected = true; item.reason = 'not-regular-file';
        } else if (protectKey && pathKey(abs) === protectKey) {
          item.protected = true; item.reason = 'current-session';
        } else if (groupFatalReason) {
          // ★ 前序文件安全评估失败：整组禁止删除，后续文件不再做任何评估
          item.protected = true; item.reason = groupFatalReason;
          item.detail = '同组其它文件安全评估失败，整组禁止删除';
        } else {
          let verdict = null;
          let thrown = null;
          try {
            verdict = assessFinalVideo(abs);
          } catch (err) { thrown = err; }
          if (thrown) {
            // ★ 任一文件的安全评估抛异常 ⇒ 整组 blocked：终止后续评估，且绝不发放 token
            groupFatalReason = (thrown && thrown.code === STORE_UNAVAILABLE_CODE)
              ? 'store-unavailable' : 'assessment-error';
            stats.blocked = true;
            stats.blockedReason = groupFatalReason;
            stats.error = groupFatalReason;
            item.protected = true; item.reason = groupFatalReason;
            item.detail = (groupFatalReason === 'store-unavailable') ? '数据库尚未就绪' : errCode(thrown);
          } else {
            const cls = classifyFinalVerdict(verdict);
            if (cls.code) { item.protected = true; item.reason = cls.code; item.detail = cls.detail; }
            else if (isFresh(st)) { item.protected = true; item.reason = 'recently-modified'; }
          }
        }
        if (!item.protected && !groupFatalReason) {
          const token = makeToken();
          tokens.set(token, Object.assign({
            token: token, group: 'final', absPath: abs, name: name,
            createdAt: now(), sidecar: null
          }, snapshotOf(st)));
          batchTokens.final.add(token);
          item.token = token;
          stats.eligibleCount++; stats.eligibleBytes += st.size;
        } else {
          stats.protectedCount++; stats.protectedBytes += st.size;
        }
        stats.items.push(item);
      }
      // ★ 组级 fail-closed 收尾：安全评估异常 ⇒ 撤销本组已发放的全部 token，
      //   并保证返回状态与实际安全状态一致（不存在 blocked 却仍有可删除数量/有效 token）。
      if (groupFatalReason) {
        invalidateGroupTokens('final');
        stats.eligibleCount = 0;
        stats.eligibleBytes = 0;
        stats.protectedCount = stats.totalCount;
        stats.protectedBytes = stats.totalBytes;
        for (const it of stats.items) {
          it.token = null;
          it.protected = true;
          if (!it.reason) it.reason = groupFatalReason;
        }
      }
      return stats;
    }

    /**
     * 扫描两个分组。
     * 绝不返回绝对路径；扫描失败必须以 ok:false 明确报告。
     */
    function scan(opts) {
      const o = opts || {};
      invalidateGroupTokens('recorder');
      invalidateGroupTokens('final');
      const recorder = scanRecorder();
      const final = scanFinal(o.protectPath);
      const ok = !recorder.error && !final.error;
      return {
        ok: ok,
        scannedAt: now(),
        groups: { recorder: recorder, final: final }
      };
    }

    // -- 删除 ----------------------------------------------------------------

    /**
     * 删除（purge）。只接受 token 数组 + 当前会话 protectPath。
     * 绝不接受渲染层传入的绝对路径 / 文件名 / sidecar 路径。
     */
    function purge(opts) {
      const o = opts || {};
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
      // 数量上限：防止渲染层用超大数组把主进程拖垮
      if (list.length > MAX_PURGE_TOKENS) {
        out.ok = false;
        out.error = 'too-many-tokens';
        return out;
      }
      let protectKey = '';
      if (typeof o.protectPath === 'string' && o.protectPath.trim()) {
        try { protectKey = pathKey(normalizeAbs(o.protectPath)); } catch (_e) { protectKey = ''; }
      }
      const push = (token, name, group, status, reason, bytes, detail) => {
        out.items.push({
          token: token || '', name: name || '', group: group || '',
          status: status, reason: reason || '', bytes: bytes || 0, detail: detail || ''
        });
        if (status === 'removed') { out.removedCount++; out.bytesFreed += bytes || 0; }
        else if (status === 'failed') { out.failedCount++; }
        else { out.skippedCount++; }
      };

      // -- Recorder 批次级活动资产预检（P1-01）--------------------------------
      // 背景：扫描时不是活动资产的文件，可能在 scan 完成之后、purge 执行之前
      //   被 video-source 登记为活动资产（文件仍在使用）。扫描时的快照已过时，
      //   因此删除前必须重新枚举一次活动资产。
      // 规则：
      //   · 每个 purge 批次最多枚举一次（批次级预检，绝不按文件重复枚举）；
      //   · 枚举失败（抛异常 / 返回非数组 / 资产路径无效 / 路径无法规范化 /
      //     realpath 失败）⇒ 本批次所有有效 recorder token 全部安全跳过
      //     （fail closed），绝不退化成"不检查活动资产继续删除"；
      //   · 枚举成功 ⇒ 逐文件比对活动资产集合，命中者单独跳过（单文件粒度），
      //     其余文件继续走原有的 token / identity / 删除 / sidecar 规则。
      let recorderPreflight = null;
      function ensureRecorderPreflight() {
        if (recorderPreflight === null) {
          let pre = null;
          try {
            pre = collectActivePaths('recorder');
          } catch (err) {
            // collectActivePaths 自身不抛错，这里是最后一道兜底
            pre = { ok: false, reason: 'active-scan-failed', error: errCode(err) };
          }
          if (!pre || pre.ok !== true) {
            pre = {
              ok: false, reason: 'active-scan-failed',
              error: (pre && pre.error) ? String(pre.error) : 'unknown-error'
            };
          } else if (!(pre.paths instanceof Set)) {
            pre = { ok: false, reason: 'active-scan-failed', error: 'unknown-error' };
          }
          recorderPreflight = pre;
        }
        return recorderPreflight;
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
          push(raw, snap.name, snap.group, 'skipped', 'token-expired', 0, '');
          continue;
        }
        // 一次性使用：消费后立即从 Map 移除，重复提交不会再次删除
        tokens.delete(raw);
        if (batchTokens[snap.group]) batchTokens[snap.group].delete(raw);

        const group = snap.group;
        const absPath = snap.absPath;

        // 当前会话成品保护（仅 final 组；protectPath 不能改变白名单）
        if (group === 'final' && protectKey && pathKey(absPath) === protectKey) {
          push(raw, snap.name, group, 'skipped', 'current-session', 0, '');
          continue;
        }

        // Recorder：删除前复核活动资产（批次级预检结果在本批次内复用）
        //   必须在任何 recorder unlink 之前完成判断
        if (group === 'recorder') {
          const pre = ensureRecorderPreflight();
          if (!pre.ok) {
            // 活动资产无法完整枚举 ⇒ 本批次 recorder 全部跳过（removed 恒为 0）
            push(raw, snap.name, group, 'skipped', 'active-scan-failed', 0, pre.error || '');
            continue;
          }
          const activeSet = pre.paths;
          let isActive = activeSet.has(pathKey(absPath));
          if (!isActive) {
            // 与 collectActivePaths 一致：集合同时收录 abs 与 realpath 两种 key
            const realNow = tryRealpath(fsMod, absPath);
            if (realNow) isActive = activeSet.has(pathKey(realNow));
          }
          if (isActive) {
            push(raw, snap.name, group, 'skipped', 'active-session', 0, '');
            continue;
          }
        }

        const v = verifyTarget(group, absPath, snap.name);
        if (!v.ok) {
          push(raw, snap.name, group, 'skipped', v.reason, 0, '');
          continue;
        }
        if (!identityMatches(v.stat, snap)) {
          push(raw, snap.name, group, 'skipped', 'changed-since-scan', 0, '');
          continue;
        }
        // final 组在删除前重新评估引用状态（引用可能已变化）
        if (group === 'final') {
          let verdict = null; let thrown = null;
          try { verdict = assessFinalVideo(absPath); } catch (err) { thrown = err; }
          if (thrown) {
            push(raw, snap.name, group, 'skipped',
              thrown && thrown.code === STORE_UNAVAILABLE_CODE ? 'store-unavailable' : 'assessment-error',
              0, errCode(thrown));
            continue;
          }
          const cls = classifyFinalVerdict(verdict);
          if (cls.code) { push(raw, snap.name, group, 'skipped', cls.code, 0, cls.detail); continue; }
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
          // 单文件失败不影响其它文件
          push(raw, snap.name, group, 'failed', 'delete-failed', 0, errCode(err));
          continue;
        }
        push(raw, snap.name, group, 'removed', '', last.size, '');

        // sidecar：仅在主视频删除成功后处理，且必须独立复核
        if (group === 'recorder' && snap.sidecar) {
          const sc = snap.sidecar;
          const sv = verifyTarget('recorder', sc.abs, sc.name, true);
          if (!sv.ok) {
            push('', sc.name, group, 'skipped', 'sidecar-' + sv.reason, 0, '');
            continue;
          }
          if (!identityMatches(sv.stat, sc)) {
            push('', sc.name, group, 'skipped', 'sidecar-changed-since-scan', 0, '');
            continue;
          }
          const slast = safeLstat(fsMod, sc.abs);
          if (!slast || !slast.isFile() || slast.isSymbolicLink() || !identityMatches(slast, sc)) {
            push('', sc.name, group, 'skipped', 'sidecar-changed-since-scan', 0, '');
            continue;
          }
          try {
            fsMod.unlinkSync(sc.abs);
            push('', sc.name, group, 'removed', '', slast.size, '');
          } catch (err) {
            push('', sc.name, group, 'failed', 'sidecar-delete-failed', 0, errCode(err));
          }
        }
      }
      return out;
    }

    // -- 打开文件夹 ----------------------------------------------------------

    /**
     * 打开固定白名单目录。只接受 'recorder' | 'final'。
     * 打开成功后使该组当前扫描批次的 token 全部失效（渲染层必须重新扫描）。
     */
    async function openFolder(group) {
      if (!GROUP_KEYS.includes(group)) {
        return { ok: false, group: String(group || ''), error: 'invalid-group' };
      }
      if (!openPath) {
        return { ok: false, group: group, error: 'open-path-unavailable' };
      }
      const dir = roots[group];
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
        // shell.openPath 失败时返回的是错误字符串，不能只看有没有抛异常；
        // 统一成固定错误码，避免把路径带出去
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
  createVideoCacheCleanup: createVideoCacheCleanup,
  RECORDER_VIDEO_PATTERN: RECORDER_VIDEO_PATTERN,
  FINAL_VIDEO_PATTERN: FINAL_VIDEO_PATTERN,
  SIDECAR_SUFFIX: SIDECAR_SUFFIX,
  FRESH_WINDOW_MS: FRESH_WINDOW_MS,
  TOKEN_TTL_MS: TOKEN_TTL_MS,
  MAX_PURGE_TOKENS: MAX_PURGE_TOKENS,
  GROUP_KEYS: GROUP_KEYS,
  STORE_UNAVAILABLE_CODE: STORE_UNAVAILABLE_CODE
};
