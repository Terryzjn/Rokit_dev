'use strict';
// Rokit · 统一数据路径模块（批次 0 · 只做抽象，不改变任何解析结果）
//
// 职责边界（严格）：
//   1. 只计算路径；不创建 / 移动 / 复制 / 删除任何目录或文件。
//   2. 模块加载时不执行任何文件系统写操作，也不缓存路径结果。
//   3. 本批次三种模式的数据根全部仍为 app.getPath('userData')；
//      不启用 PORTABLE_EXECUTABLE_DIR 作为数据根，不引入安装目录 / 便携目录 /
//      环境变量覆盖 / 数据迁移逻辑。
//   4. 九类目录的相对路径在此唯一定义，调用方不得重复硬编码目录名。
//
// 运行模式（仅记录，不改变路径）：
//   portable —— 便携启动器注入了 PORTABLE_EXECUTABLE_DIR
//   dev      —— 未打包运行（app.isPackaged === false，沿用 main.js 既有约定）
//   install  —— 其余正常打包运行场景
//
// ROKIT_USER_DATA 的既有优先级由 scripts/start.js 与 electron/main.js 的
// ensureUserData() 决定，本模块不介入、不读取该环境变量：数据根始终来自
// app.getPath('userData')，而 ensureUserData() 已在 app ready 前用
// app.setPath('userData', ...) 写入最终值，故优先级天然保持不变。

const path = require('path');

// ---------- 九类目录的相对路径（唯一真源） ----------
// 用「分段数组」而非带分隔符的字符串，保证 Windows / POSIX 上都由 path.join
// 统一规范化，结果与既有 path.join(userData, 'temp', 'videos', 'final') 逐字一致。
const RELATIVE_DIRS = Object.freeze({
  videos: Object.freeze(['videos']),
  savedVideos: Object.freeze(['saved-videos']),
  workVideos: Object.freeze(['work-videos']),
  tempFinalVideos: Object.freeze(['temp', 'videos', 'final']),
  tempWorkVideos: Object.freeze(['temp', 'videos', 'work']),
  tempSourceVideos: Object.freeze(['temp', 'videos', 'source']),
  tempRecorderVideos: Object.freeze(['temp', 'videos', 'recorder']),
  voiceProfiles: Object.freeze(['voice-profiles']),
  tempVoices: Object.freeze(['temp', 'voices'])
});

// temp/videos/ 是四个 temp 子目录的父目录（ai-voice-cleanup.js 扫描用）。
const RELATIVE_TEMP_VIDEOS = Object.freeze(['temp', 'videos']);

const DIR_KEYS = Object.freeze(Object.keys(RELATIVE_DIRS));

// ---------- 内部工具 ----------

// 解析可用的 Electron app 对象。
//   · 调用方显式传入的 app 优先（ai-demo.js / voice-profiles.js 走注入的 app）。
//   · 否则懒 require('electron')（主进程内 app 可用）。
//   · 纯 Node / 单元测试环境拿不到 app 时抛错——让调用方原有的 catch 分支触发，
//     从而保持既有 fallback 语义完全等价。
function resolveApp(app, strict) {
  if (app && typeof app.getPath === 'function') return app;
  // strict：调用方**显式**传入了 app（可能是 undefined）。此时不得回退到全局 app，
  // 否则会改变既有 fallback 语义——例如 ai-demo.js 收到 undefined 的 app 时，
  // 原代码走 catch 分支落到 _fallback_videos；若此处回退到全局 app 就会静默改道。
  if (!strict) {
    try {
      const electron = require('electron');
      const resolved = electron && (electron.app || (electron.default && electron.default.app));
      if (resolved && typeof resolved.getPath === 'function') return resolved;
    } catch (_e) { /* 非 Electron 环境 → 下面抛错 */ }
  }
  throw new Error('electron-app-unavailable');
}

// 校验路径片段：拒绝绝对路径 / 盘符路径 / UNC / NUL / 任何 '..' 分量。
function assertSafeSegments(segments) {
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === undefined || seg === null) continue;
    if (Array.isArray(seg)) { assertSafeSegments(seg); continue; }
    const s = String(seg);
    if (s === '') continue;
    if (s.indexOf('\u0000') !== -1) throw new Error('data-path:invalid-segment');
    if (path.isAbsolute(s)) throw new Error('data-path:absolute-segment');
    if (/^[A-Za-z]:/.test(s)) throw new Error('data-path:drive-segment');
    const parts = s.split(/[\\/]+/);
    for (let j = 0; j < parts.length; j++) {
      if (parts[j] === '..') throw new Error('data-path:escape-segment');
    }
  }
}

// 扁平化片段（支持数组参数）。
function flattenSegments(segments) {
  const out = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === undefined || seg === null) continue;
    if (Array.isArray(seg)) {
      for (let j = 0; j < seg.length; j++) {
        if (seg[j] === undefined || seg[j] === null) continue;
        out.push(String(seg[j]));
      }
      continue;
    }
    out.push(String(seg));
  }
  return out;
}

// 在 root 之下拼接路径，并做一次逃逸兜底校验。
//   用 path.join（不用 path.resolve），保证与既有 path.join(userData, ...)
//   结果逐字一致（root 为绝对路径时两者等价）。
function joinUnder(root, segments) {
  const flat = flattenSegments(segments);
  assertSafeSegments(flat);
  const joined = path.join(root, ...flat);
  const rel = path.relative(root, joined);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('data-path:escape');
  return joined;
}

// ---------- 公开接口 ----------

/**
 * 运行模式识别。
 * @param {{app?: object, env?: object}} [options] 便于隔离测试
 * @returns {'dev'|'install'|'portable'}
 */
function getRuntimeMode(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  if (env.PORTABLE_EXECUTABLE_DIR) return 'portable';
  let app = null;
  try { app = resolveApp(opts.app); } catch (_e) { app = null; }
  if (app) return app.isPackaged === true ? 'install' : 'dev';
  // 无 Electron 上下文：process.defaultApp 是 Electron 官方的「未打包」标志，
  // 非 Electron 环境下为 undefined → 按已打包场景处理。
  if (process.defaultApp === true) return 'dev';
  return 'install';
}

/**
 * 用户数据根 = app.getPath('userData')。
 * @param {object} [app] 显式注入的 Electron app（缺失时懒解析）
 * @returns {string}
 */
function getUserDataRoot(app) {
  const resolved = resolveApp(app, arguments.length > 0);
  return resolved.getPath('userData');
}

/**
 * 数据根。本批次 === getUserDataRoot()。
 * @param {object} [app]
 * @returns {string}
 */
function getDataRoot(app) {
  const resolved = resolveApp(app, arguments.length > 0);
  return resolved.getPath('userData');
}

/**
 * 在数据根之下拼接路径。
 * @param {...(string|string[])} segments
 * @returns {string}
 */
function getDataPath(...segments) {
  const resolved = resolveApp(undefined, false);
  return joinUnder(resolved.getPath('userData'), segments);
}

/**
 * 在指定根之下拼接路径（供需要注入 app 的调用方使用）。
 * @param {string} root
 * @param {...(string|string[])} segments
 * @returns {string}
 */
function getDataPathUnder(root, ...segments) {
  return joinUnder(root, segments);
}

/**
 * 九类目录的绝对路径映射（冻结，外部不可修改）。
 * @param {object} [app]
 * @returns {Readonly<Record<string,string>>}
 */
function getPaths(app) {
  const root = arguments.length ? getDataRoot(app) : getDataRoot();
  const out = {};
  for (let i = 0; i < DIR_KEYS.length; i++) {
    const key = DIR_KEYS[i];
    out[key] = path.join(root, ...RELATIVE_DIRS[key]);
  }
  return Object.freeze(out);
}

/**
 * 九类目录的相对路径映射（冻结，供调用方显式引用，避免重复硬编码目录名）。
 * @returns {Readonly<Record<string,string[]>>}
 */
function getRelativeDirs() {
  return RELATIVE_DIRS;
}

module.exports = {
  getRuntimeMode,
  getUserDataRoot,
  getDataRoot,
  getDataPath,
  getDataPathUnder,
  getPaths,
  getRelativeDirs,
  RELATIVE_DIRS,
  RELATIVE_TEMP_VIDEOS,
  DIR_KEYS
};
