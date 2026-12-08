'use strict';

// Rokit · 批次 1c：Electron 单实例锁机制（定向测试）
//
// 覆盖的不变式：
//   S0 阶段B 拆分：ensureUserData 拆成 B1 prepareUserDataPath（只设路径）
//      与 B2 migrateLegacyUserData（只做旧库迁移）；拆分前后**零行为变更**
//      （含 override 覆盖场景跳过迁移这一既有语义）
//   S1 锁调用顺序：userData 路径设置 → 锁申请 → 旧库迁移 → 业务 IPC 注册 →
//      app ready 初始化 → logger.init → Chromium 缓存修复 → Store 打开 →
//      主窗口创建 → scheduler 启动 → 启动期语音清理
//   S2 锁失败退出：调用 app.exit(0)；不使用 app.quit()；不执行旧库迁移；不进入业务初始化
//   S3 锁成功：业务初始化链完整保留；second-instance 事件只注册一次
//   S4 第二实例事件：只唤起主窗口；不重复开库 / 起调度器 / 注册 IPC / 建窗口
//   S5 窗口状态：最小化 → restore()、隐藏 → show()、已存在 → focus()、
//      已销毁 → 不调用任何窗口方法、尚未创建 → 只挂起标记不建窗、标记最多消费一次
//   S6 退出清理保护：锁失败分支不会触发 before-quit 的语音清理
//   C  阶段C · 锁申请与失败退出（**可执行**级）：把 main.js 真实的模块级源码按
//      CommonJS wrapper 语义在 vm 中真实执行，用毒药环境观测 ——
//      锁申请顺序（B1→锁→B2→IPC→whenReady）、锁失败立即 app.exit(0) 且不走
//      app.quit()、B2/业务 IPC/second-instance/before-quit/whenReady 一律未发生、
//      锁成功时初始化链完整继续、失败路径不会经 before-quit 触发语音清理
//
// 安全约束（严格遵守）：
//   · 不启动 Electron、不 require electron/main.js（避免任何真实副作用）
//   · 不打开数据库、不写用户数据目录、不写仓库 fallback 目录、不读任何凭证
//   · 只做两件事：读取 electron/main.js 的**源码文本**做语义顺序断言；
//     把源码里真实的主窗口聚焦函数原样抽出来，在 node:vm 沙箱里用假窗口跑行为断言
//
// 断言风格与项目既有测试一致（语义定位 + 顺序断言，不使用固定行号）。

const fs = require('fs');
const path = require('path');
const vm = require('vm');

// ---------- 双运行时兼容层（vitest / node --test） ----------
//
// vitest：describe / it / expect 由框架注入为全局（vitest.config 的 globals: true），
//         本层**完全不启用**，对既有断言行为零影响。
// node --test：Node 的 test runner **不注入** describe / it / expect 全局
//         （直接运行会报 `ReferenceError: describe is not defined`），
//         必须从 'node:test' 取 describe/it，并自备一个最小 expect 实现。
//
// 必要性：阶段 C 要求「先运行 node --test tests/single-instance.test.js」，
// 而该文件此前只能在 vitest 下运行。本层让**同一份断言**在两个 runner 下等价执行，
// 不新增测试文件、不复制断言、不削弱任何既有断言。
const __hasRunnerGlobals =
  typeof describe === 'function' && typeof it === 'function' && typeof expect === 'function';
if (!__hasRunnerGlobals) {
  const nodeTest = require('node:test');
  const nodeAssert = require('node:assert/strict');
  const nodeUtil = require('node:util');

  globalThis.describe = nodeTest.describe;
  globalThis.it = nodeTest.it;

  const __fmt = (v) => {
    try { return nodeUtil.inspect(v, { depth: 3 }); } catch (_e) { return String(v); }
  };
  const __build = (actual, negated, msg) => {
    const check = (expected, pass) => {
      if (negated ? pass : !pass) {
        nodeAssert.fail(
          (msg ? msg + ' | ' : '') +
          (negated ? 'expected NOT ' : 'expected ') + __fmt(expected) +
          ' but got ' + __fmt(actual)
        );
      }
    };
    const api = {
      toBe: (e) => check(e, Object.is(actual, e)),
      toEqual: (e) => {
        let p = true;
        try { nodeAssert.deepStrictEqual(actual, e); } catch (_x) { p = false; }
        check(e, p);
      },
      toContain: (e) => {
        let p = false;
        if (typeof actual === 'string') p = actual.indexOf(e) !== -1;
        else if (Array.isArray(actual)) p = actual.some((x) => Object.is(x, e));
        else if (actual && typeof actual.includes === 'function') p = actual.includes(e);
        check(e, p);
      },
      toMatch: (re) => check(re, re instanceof RegExp ? re.test(String(actual)) : String(actual).indexOf(re) !== -1),
      toBeNull: () => check(null, actual === null),
      toBeUndefined: () => check(undefined, actual === undefined),
      toBeDefined: () => check('defined', actual !== undefined),
      toBeTruthy: () => check('truthy', !!actual),
      toBeFalsy: () => check('falsy', !actual),
      toHaveLength: (n) => check(n, !!actual && actual.length === n),
      toBeGreaterThan: (n) => check(n, actual > n),
      toBeGreaterThanOrEqual: (n) => check(n, actual >= n),
      toBeLessThan: (n) => check(n, actual < n),
      toBeLessThanOrEqual: (n) => check(n, actual <= n)
    };
    if (!negated) api.not = __build(actual, true, msg);
    return api;
  };
  globalThis.expect = (actual, msg) => __build(actual, false, msg);
}

const ROOT = path.resolve(__dirname, '..');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

// ---------- 语义定位工具（不依赖固定行号） ----------

function at(fragment) {
  return MAIN_SRC.indexOf(fragment);
}

function firstTopLevelIpcHandle() {
  const m = /^ipcMain\.handle\(/m.exec(MAIN_SRC);
  return m ? m.index : -1;
}

function firstIndentedCreateWindowCall() {
  const m = /^[ \t]+createWindow\(\);$/m.exec(MAIN_SRC);
  return m ? m.index : -1;
}

// 从源码中按花括号配平抽取一个函数定义（用于在 vm 沙箱里跑真实实现）
function extractFunction(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start === -1) throw new Error('未找到函数：' + name);
  let depth = 0;
  let i = src.indexOf('{', start);
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) { i++; break; }
    }
  }
  if (depth !== 0) throw new Error('函数花括号未配平：' + name);
  return src.slice(start, i);
}

const A = {
  userDataPath: at('const _userData = prepareUserDataPath();'),
  lock: at('app.requestSingleInstanceLock()'),
  lockFailBranch: at('if (!gotSingleInstanceLock) {'),
  legacyMigrate: at('migrateLegacyUserData(_userData.dir, _userData.override);'),
  ipcModuleLevel: firstTopLevelIpcHandle(),
  ipcRegisterCall: at('registerSettingsIpc(ipcMain, {'),
  whenReady: at('app.whenReady().then'),
  loggerInit: at('logger.init(app.getPath'),
  chromiumCache: at('repairChromiumCacheDirs(_ud);'),
  storeOpen: at('store = new Store(path.join'),
  createWindowCall: firstIndentedCreateWindowCall(),
  schedulerCreate: at('planScheduler = createPlanScheduler({'),
  schedulerStart: at('const _ps = planScheduler.start();'),
  voiceCleanup: at('_startupCleanup = aiVoiceCleanup.cleanupAiVoiceFiles();'),
  secondInstance: at("app.on('second-instance', function () {"),
  beforeQuit: at("app.on('before-quit', () => {")
};

// 锁失败分支的源码片段（从失败分支开始到旧库迁移调用之前）
function lockFailBranchSrc() {
  expect(A.lockFailBranch).toBeGreaterThan(-1);
  expect(A.legacyMigrate).toBeGreaterThan(A.lockFailBranch);
  return MAIN_SRC.slice(A.lockFailBranch, A.legacyMigrate);
}

// second-instance 处理器源码片段
function secondInstanceHandlerSrc() {
  expect(A.secondInstance).toBeGreaterThan(-1);
  const m = /app\.on\('second-instance', function \(\) \{[\s\S]*?\n\}\);/.exec(
    MAIN_SRC.slice(A.secondInstance)
  );
  expect(m, '未能提取 second-instance 处理器源码').not.toBeNull();
  return m[0];
}

// before-quit 处理器源码片段
function beforeQuitHandlerSrc() {
  expect(A.beforeQuit).toBeGreaterThan(-1);
  const m = /app\.on\('before-quit', \(\) => \{[\s\S]*?\n\}\);/.exec(MAIN_SRC.slice(A.beforeQuit));
  expect(m, '未能提取 before-quit 处理器源码').not.toBeNull();
  return m[0];
}

// ---------- S0：阶段B · ensureUserData 拆分（B1 路径设置 / B2 旧库迁移）----------

// 在 vm 沙箱里运行源码中真实的 prepareUserDataPath / migrateLegacyUserData，
// 用假的 app / fs / process 驱动，逐条验证「拆分后 B1+B2」与「拆分前 ensureUserData」
// 的可观测行为完全一致（零行为变更是拆分的硬要求）。
function makeSandbox(opts) {
  const o = opts || {};
  const calls = { setPath: [], mkdir: [], copy: [] };
  const files = o.files || {};
  const fakeFs = {
    existsSync: (p) => Object.prototype.hasOwnProperty.call(files, p),
    mkdirSync: (p) => { calls.mkdir.push(p); },
    copyFileSync: (s, d) => { calls.copy.push([s, d]); }
  };
  const fakeApp = {
    getAppPath: () => o.appPath,
    getPath: (name) => (name === 'appData' ? o.appData : ''),
    setPath: (name, p) => { calls.setPath.push([name, p]); }
  };
  const sandbox = {
    fs: fakeFs,
    path: require('path'),
    app: fakeApp,
    process: { env: o.env || {} }
  };
  vm.createContext(sandbox);
  return { sandbox, calls };
}

function loadFn(sandbox, name) {
  return vm.runInContext('(' + extractFunction(MAIN_SRC, name) + ')', sandbox);
}

// 按真实启动顺序跑一遍 B1 → B2，返回可观测副作用
function runSplit(opts) {
  const { sandbox, calls } = makeSandbox(opts);
  const b1 = loadFn(sandbox, 'prepareUserDataPath');
  const b2 = loadFn(sandbox, 'migrateLegacyUserData');
  const userData = b1();
  b2(userData.dir, userData.override);
  return { calls: calls, userData: userData };
}

const DB_NAME = 'ai-launch-master.db';

describe('阶段B · ensureUserData 拆分 · B1 路径设置 / B2 旧库迁移', () => {
  it('ensureUserData 已拆成 B1 / B2 两个独立函数，旧函数体不再存在', () => {
    expect(MAIN_SRC.split('function prepareUserDataPath(').length - 1).toBe(1);
    expect(MAIN_SRC.split('function migrateLegacyUserData(').length - 1).toBe(1);
    expect(MAIN_SRC).not.toContain('function ensureUserData');
  });

  it('B1 只做路径设置：不含任何旧库迁移动作', () => {
    const b1 = extractFunction(MAIN_SRC, 'prepareUserDataPath');
    expect(b1).toContain("app.setPath('userData'");
    expect(b1).not.toContain('copyFileSync');
    expect(b1).not.toContain('AI推广大师');
    expect(b1).not.toContain('推广火箭');
  });

  it('B2 只做旧库迁移：不重复设置 userData 路径', () => {
    const b2 = extractFunction(MAIN_SRC, 'migrateLegacyUserData');
    expect(b2).toContain('copyFileSync');
    expect(b2).toContain('AI推广大师');
    expect(b2).toContain('推广火箭');
    expect(b2).not.toContain('setPath');
  });

  it('B1：无覆盖时落到 %appData%/Rokit 并立即设置 userData', () => {
    const appData = 'C:\\Users\\T\\AppData\\Roaming';
    const r = runSplit({ env: {}, appData: appData, appPath: 'C:\\app', files: {} });
    expect(r.userData.override).toBe(null);
    expect(r.userData.dir).toBe(path.join(appData, 'Rokit'));
    expect(r.calls.setPath).toEqual([['userData', path.join(appData, 'Rokit')]]);
    expect(r.calls.mkdir).toContain(path.join(appData, 'Rokit'));
    expect(r.calls.copy.length).toBe(0);
  });

  it('B1：ROKIT_USER_DATA 相对路径基于应用目录解析（与拆分前一致）', () => {
    const appPath = 'C:\\app';
    const r = runSplit({
      env: { ROKIT_USER_DATA: 'sandbox' },
      appData: 'C:\\Users\\T\\AppData\\Roaming',
      appPath: appPath,
      files: {}
    });
    expect(r.userData.override).toBe(path.resolve(appPath, 'sandbox'));
    expect(r.userData.dir).toBe(path.resolve(appPath, 'sandbox'));
    expect(r.calls.setPath.length).toBe(1);
    expect(r.calls.setPath[0][1]).toBe(path.resolve(appPath, 'sandbox'));
  });

  it('B2：覆盖场景跳过旧库迁移（拆分前的既有语义被完整保留）', () => {
    const appData = 'C:\\Users\\T\\AppData\\Roaming';
    const files = {};
    files[path.join(appData, 'AI推广大师', DB_NAME)] = true;
    const r = runSplit({
      env: { ROKIT_USER_DATA: 'sandbox' },
      appData: appData,
      appPath: 'C:\\app',
      files: files
    });
    expect(r.calls.copy.length).toBe(0);
  });

  it('B2：非覆盖且旧库存在、目标无库时复制 db / wal / shm 中实际存在的文件', () => {
    const appData = 'C:\\Users\\T\\AppData\\Roaming';
    const oldDir = path.join(appData, 'AI推广大师');
    const target = path.join(appData, 'Rokit');
    const files = {};
    files[path.join(oldDir, DB_NAME)] = true;
    files[path.join(oldDir, DB_NAME + '-wal')] = true;
    const r = runSplit({ env: {}, appData: appData, appPath: 'C:\\app', files: files });
    expect(r.calls.copy.map((p) => p[0])).toEqual([
      path.join(oldDir, DB_NAME),
      path.join(oldDir, DB_NAME + '-wal')
    ]);
    expect(r.calls.copy.map((p) => p[1])).toEqual([
      path.join(target, DB_NAME),
      path.join(target, DB_NAME + '-wal')
    ]);
  });

  it('B2：目标目录已有数据库时不再复制（不覆盖既有数据）', () => {
    const appData = 'C:\\Users\\T\\AppData\\Roaming';
    const files = {};
    files[path.join(appData, 'AI推广大师', DB_NAME)] = true;
    files[path.join(appData, 'Rokit', DB_NAME)] = true;
    const r = runSplit({ env: {}, appData: appData, appPath: 'C:\\app', files: files });
    expect(r.calls.copy.length).toBe(0);
  });

  it('B2：旧目录不存在时不复制任何文件', () => {
    const appData = 'C:\\Users\\T\\AppData\\Roaming';
    const r = runSplit({ env: {}, appData: appData, appPath: 'C:\\app', files: {} });
    expect(r.calls.copy.length).toBe(0);
    expect(r.calls.setPath.length).toBe(1);
  });
});

// ---------- S1：锁调用顺序 ----------

describe('批次 1c · 单实例锁 · S1 锁调用顺序', () => {
  it('userData 路径设置早于锁申请', () => {
    expect(A.userDataPath).toBeGreaterThan(-1);
    expect(A.lock).toBeGreaterThan(-1);
    expect(A.userDataPath).toBeLessThan(A.lock);
  });

  it('锁申请早于旧数据库迁移 / 复制', () => {
    expect(A.lock).toBeLessThan(A.legacyMigrate);
  });

  it('锁申请早于模块级业务 IPC 注册', () => {
    expect(A.ipcModuleLevel).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.ipcModuleLevel);
    expect(A.ipcRegisterCall).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.ipcRegisterCall);
  });

  it('锁申请早于 app.whenReady() 业务初始化', () => {
    expect(A.whenReady).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.whenReady);
  });

  it('锁申请早于 logger.init() 与 Chromium 缓存修复', () => {
    expect(A.loggerInit).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.loggerInit);
    expect(A.chromiumCache).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.chromiumCache);
  });

  it('锁申请早于 Store 实例化 / 打开数据库', () => {
    expect(A.storeOpen).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.storeOpen);
  });

  it('锁申请早于主窗口创建', () => {
    expect(A.createWindowCall).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.createWindowCall);
  });

  it('锁申请早于 scheduler 创建与启动', () => {
    expect(A.schedulerCreate).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.schedulerCreate);
    expect(A.schedulerStart).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.schedulerStart);
  });

  it('锁申请早于启动期语音清理', () => {
    expect(A.voiceCleanup).toBeGreaterThan(-1);
    expect(A.lock).toBeLessThan(A.voiceCleanup);
  });
});

// ---------- S2：锁失败退出 ----------

describe('批次 1c · 单实例锁 · S2 锁失败退出', () => {
  it('锁失败时调用 app.exit(0)', () => {
    expect(lockFailBranchSrc()).toContain('app.exit(0)');
  });

  it('锁失败分支不使用 app.quit()（避免触发 before-quit 清理）', () => {
    expect(lockFailBranchSrc()).not.toContain('app.quit()');
  });

  it('锁失败分支不执行旧数据库迁移', () => {
    const branch = lockFailBranchSrc();
    expect(branch).not.toContain('migrateLegacyUserData');
    expect(branch).not.toContain('copyFileSync');
  });

  it('锁失败分支不进入业务初始化（无 IPC / 窗口 / Store / scheduler / 清理）', () => {
    const branch = lockFailBranchSrc();
    expect(branch).not.toContain('ipcMain');
    expect(branch).not.toContain('whenReady');
    expect(branch).not.toContain('new Store');
    expect(branch).not.toContain('createWindow');
    expect(branch).not.toContain('planScheduler');
    expect(branch).not.toContain('cleanupAiVoiceFiles');
    expect(branch).not.toContain('logger.init');
  });

  it('锁失败分支以模块级提前返回收尾，保证后续模块级初始化一行都不执行', () => {
    expect(lockFailBranchSrc()).toMatch(/^\s*return;/m);
  });

  it('锁失败分支整体早于旧库迁移与 app.whenReady()', () => {
    expect(A.lockFailBranch).toBeLessThan(A.legacyMigrate);
    expect(A.lockFailBranch).toBeLessThan(A.whenReady);
    expect(A.lockFailBranch).toBeLessThan(A.ipcModuleLevel);
    expect(A.lockFailBranch).toBeLessThan(A.storeOpen);
  });
});

// ---------- S3：锁成功 ----------

describe('批次 1c · 单实例锁 · S3 锁成功', () => {
  it('锁成功后业务初始化链完整保留', () => {
    expect(A.legacyMigrate).toBeGreaterThan(A.lock);
    expect(A.whenReady).toBeGreaterThan(A.lock);
    expect(A.storeOpen).toBeGreaterThan(A.lock);
    expect(A.schedulerStart).toBeGreaterThan(A.lock);
    expect(A.createWindowCall).toBeGreaterThan(A.lock);
  });

  it('second-instance 事件只注册一次', () => {
    const occurrences = MAIN_SRC.split("app.on('second-instance'").length - 1;
    expect(occurrences).toBe(1);
  });

  it('second-instance 事件在锁成功之后注册（锁失败分支走不到）', () => {
    expect(A.secondInstance).toBeGreaterThan(A.lock);
    expect(A.secondInstance).toBeGreaterThan(A.lockFailBranch);
  });
});

// ---------- S4：第二实例事件 ----------

describe('批次 1c · 单实例锁 · S4 第二实例事件', () => {
  it('事件到达时调用主窗口聚焦逻辑', () => {
    expect(secondInstanceHandlerSrc()).toContain('ensureMainWindow');
  });

  it('不重复创建 Store / 不重复启动 scheduler', () => {
    const h = secondInstanceHandlerSrc();
    expect(h).not.toContain('new Store');
    expect(h).not.toContain('planScheduler');
    expect(h).not.toContain('scheduler');
  });

  it('不重复注册 IPC', () => {
    const h = secondInstanceHandlerSrc();
    expect(h).not.toContain('ipcMain');
    expect(h).not.toContain('.handle(');
  });

  it('不创建窗口（聚焦路径里也不新建主窗口）', () => {
    expect(secondInstanceHandlerSrc()).not.toContain('createWindow');
    expect(extractFunction(MAIN_SRC, 'requestMainWindowFocus')).not.toContain('createWindow');
    expect(extractFunction(MAIN_SRC, 'focusMainWindow')).not.toContain('createWindow');
  });

  it('不触发任何清理 / 迁移动作', () => {
    const h = secondInstanceHandlerSrc();
    expect(h).not.toContain('cleanupAiVoiceFiles');
    expect(h).not.toContain('migrateLegacyUserData');
  });
});

// ---------- S5：窗口状态行为（vm 沙箱跑真实实现） ----------

const FOCUS_FUNCTIONS = ['focusMainWindow', 'requestMainWindowFocus', 'consumePendingMainWindowFocus']
  .map((name) => extractFunction(MAIN_SRC, name))
  .join('\n\n');

const SANDBOX_SRC = [
  'let mainWindow = null;',
  'let mainWindowCreating = false;',
  'let pendingMainWindowFocus = false;',
  FOCUS_FUNCTIONS,
  'module.exports = {',
  '  focusMainWindow: focusMainWindow,',
  '  requestMainWindowFocus: requestMainWindowFocus,',
  '  consumePendingMainWindowFocus: consumePendingMainWindowFocus,',
  '  __setMainWindow: function (w) { mainWindow = w; },',
  '  __setCreating: function (v) { mainWindowCreating = v; },',
  '  __getPending: function () { return pendingMainWindowFocus; },',
  '  __setPending: function (v) { pendingMainWindowFocus = v; }',
  '};'
].join('\n');

function loadFocusSandbox() {
  const sandbox = { module: { exports: {} }, exports: {}, console };
  sandbox.exports = sandbox.module.exports;
  vm.createContext(sandbox);
  vm.runInContext(SANDBOX_SRC, sandbox, { filename: 'main-focus-sandbox.js' });
  return sandbox.module.exports;
}

function makeFakeWindow(opts) {
  const o = opts || {};
  const calls = [];
  return {
    calls: calls,
    isDestroyed: function () { return !!o.destroyed; },
    isMinimized: function () { return !!o.minimized; },
    isVisible: function () { return o.visible !== false; },
    restore: function () { calls.push('restore'); },
    show: function () { calls.push('show'); },
    moveTop: function () { calls.push('moveTop'); },
    focus: function () { calls.push('focus'); }
  };
}

describe('批次 1c · 单实例锁 · S5 主窗口聚焦状态处理', () => {
  it('最小化窗口执行 restore() 并聚焦', () => {
    const api = loadFocusSandbox();
    const win = makeFakeWindow({ minimized: true });
    api.__setMainWindow(win);
    expect(api.focusMainWindow()).toBe(true);
    expect(win.calls).toContain('restore');
    expect(win.calls).toContain('focus');
  });

  it('隐藏窗口执行 show()', () => {
    const api = loadFocusSandbox();
    const win = makeFakeWindow({ visible: false });
    api.__setMainWindow(win);
    expect(api.focusMainWindow()).toBe(true);
    expect(win.calls).toContain('show');
  });

  it('已存在且可见的窗口执行 focus()，且不 restore()', () => {
    const api = loadFocusSandbox();
    const win = makeFakeWindow({});
    api.__setMainWindow(win);
    expect(api.focusMainWindow()).toBe(true);
    expect(win.calls).toContain('focus');
    expect(win.calls).not.toContain('restore');
  });

  it('窗口已销毁时不调用其任何方法', () => {
    const api = loadFocusSandbox();
    const win = makeFakeWindow({ destroyed: true });
    api.__setMainWindow(win);
    expect(api.focusMainWindow()).toBe(false);
    expect(win.calls).toEqual([]);
  });

  it('窗口尚未创建时只挂起待聚焦标记，不聚焦任何窗口', () => {
    const api = loadFocusSandbox();
    api.__setMainWindow(null);
    expect(api.requestMainWindowFocus()).toBe(false);
    expect(api.__getPending()).toBe(true);
  });

  it('窗口正在创建时只挂起待聚焦标记，不触碰窗口', () => {
    const api = loadFocusSandbox();
    const win = makeFakeWindow({});
    api.__setMainWindow(win);
    api.__setCreating(true);
    expect(api.requestMainWindowFocus()).toBe(false);
    expect(api.__getPending()).toBe(true);
    expect(win.calls).toEqual([]);
  });

  it('窗口已就绪时直接聚焦，且不挂起标记', () => {
    const api = loadFocusSandbox();
    const win = makeFakeWindow({});
    api.__setMainWindow(win);
    api.__setCreating(false);
    expect(api.requestMainWindowFocus()).toBe(true);
    expect(api.__getPending()).toBe(false);
    expect(win.calls).toContain('focus');
  });

  it('待聚焦标记最多消费一次', () => {
    const api = loadFocusSandbox();
    const win = makeFakeWindow({});
    api.__setMainWindow(win);
    api.__setPending(true);
    expect(api.consumePendingMainWindowFocus()).toBe(true);
    expect(win.calls).toContain('focus');
    const callsAfterFirst = win.calls.length;
    expect(api.__getPending()).toBe(false);
    expect(api.consumePendingMainWindowFocus()).toBe(false);
    expect(win.calls.length).toBe(callsAfterFirst);
  });
});

// ---------- S6：退出清理保护 ----------

describe('批次 1c · 单实例锁 · S6 退出清理保护', () => {
  it('before-quit 的既有语音清理语义未被改动', () => {
    expect(beforeQuitHandlerSrc()).toContain('cleanupAiVoiceFiles');
  });

  it('锁失败分支不触发 before-quit（不使用 app.quit()，改用 app.exit(0)）', () => {
    const branch = lockFailBranchSrc();
    expect(branch).toContain('app.exit(0)');
    expect(branch).not.toContain('app.quit()');
    expect(branch).not.toContain('cleanupAiVoiceFiles');
  });

  it('主实例不主动释放单实例锁（锁由 Electron 生命周期管理）', () => {
    expect(MAIN_SRC).not.toContain('releaseSingleInstanceLock');
  });
});

// ---------- C 组：锁申请与失败退出（真实执行模块级控制流） ----------
//
// S1/S2/S6 是**源码文本级**断言；本组把 main.js 中**真实的模块级源码**抽出来，
// 按 Node 加载 CommonJS 模块的语义执行：
//     (function (exports, require, module, __filename, __dirname) { <真实片段> })
// 模块顶层的 `return` 在 CJS 模块里与上式完全一致 —— 它终止模块体的后续语句。
// 于是「锁失败 → return → 后续模块级语句（B2 / 业务 IPC 注册 / second-instance /
// whenReady / before-quit）一行都不执行」可以被**真实执行**地证明，
// 而不只是"源码里是否出现了某个字符串"。
//
// 安全约束：
//   · 不 require electron/main.js，只抽取源码文本；不加载真实 Electron；
//   · 全部外部符号替换为毒药（只记录、不执行），fs 亦为毒药 → 不可能写盘；
//   · 不打开数据库、不读凭证、不访问真实平台。

// 从 fromIdx 处的第一个 '{' 开始做花括号配平，返回配平闭括号的位置
function balancedEnd(src, fromIdx) {
  let depth = 0;
  let j = src.indexOf('{', fromIdx);
  for (; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) return j; }
  }
  return -1;
}

// 毒药对象：任何属性访问 / 调用 / 构造都只记录标签，绝不执行真实逻辑
function makePoison(label, calls) {
  const fn = function () { calls.poison.push(label); return makePoison(label, calls); };
  return new Proxy(fn, {
    get(t, prop) {
      if (prop === 'then' || prop === Symbol.toPrimitive || prop === 'constructor' || prop === 'prototype') return undefined;
      if (typeof prop === 'symbol') return undefined;
      return makePoison(label + '.' + String(prop), calls);
    },
    apply() { calls.poison.push(label); return makePoison(label, calls); },
    construct() { calls.poison.push('new:' + label); return makePoison(label, calls); }
  });
}

// 片段 A：B1 → 锁申请 → 失败分支 return → B2 → second-instance → 首个业务 IPC 注册
function moduleSliceLockCore() {
  const start = at('const _userData = prepareUserDataPath();');
  const end = at('registerWorksMainIpc(ipcMain, {');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return MAIN_SRC.slice(start, end);
}

// 片段 B：B1 → … → app.whenReady() 注册 → window-all-closed → before-quit 注册
function moduleSliceFull() {
  const start = at('const _userData = prepareUserDataPath();');
  const bq = at("app.on('before-quit', () => {");
  const end = balancedEnd(MAIN_SRC, bq);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return MAIN_SRC.slice(start, end + 3); // 含末尾 "});"
}

// 片段 C：app.whenReady().then(() => { … }) 的**回调体**（用于对照证明副作用绑定关系）
function whenReadyCallbackBody() {
  const wr = at('app.whenReady().then(() => {');
  expect(wr).toBeGreaterThan(-1);
  const end = balancedEnd(MAIN_SRC, wr);
  expect(end).toBeGreaterThan(wr);
  return MAIN_SRC.slice(MAIN_SRC.indexOf('{', wr) + 1, end);
}

// 在假环境里真实执行一段 main.js 的模块级源码，并记录全部可观测动作及其顺序
function runMainModuleLevel(sliceText, lockResult) {
  const calls = {
    order: [],           // 关键动作的**发生顺序**
    exit: [], quit: [], processExit: [],
    appOn: [], ipcHandle: [], whenReady: [],
    setPath: [], b1: 0, b2: 0, poison: []
  };
  const sandbox = {};
  // 全局兜底：未定义标识符一律解析为毒药 —— 既不会抛 ReferenceError，
  // 又能把"本不该被用到的符号"记录下来（例如未被调用的 createWindow）。
  Object.setPrototypeOf(sandbox, new Proxy({}, {
    get(t, k) {
      if (k === Symbol.unscopables || typeof k === 'symbol') return undefined;
      if (k in t) return t[k];
      return makePoison('global:' + String(k), calls);
    },
    has() { return true; }
  }));

  sandbox.app = {
    requestSingleInstanceLock: () => {
      calls.order.push('lock');
      calls.lockCalls = (calls.lockCalls || 0) + 1;
      return lockResult;
    },
    exit: (c) => { calls.order.push('app.exit'); calls.exit.push(c); },
    quit: (c) => { calls.order.push('app.quit'); calls.quit.push(c); },
    on: (ev) => { calls.order.push('app.on:' + ev); calls.appOn.push(ev); },
    whenReady: () => {
      calls.order.push('whenReady');
      calls.whenReady.push('whenReady');
      return {
        then: () => {
          calls.whenReady.push('then');
          return { catch() { return this; }, finally() { return this; } };
        }
      };
    },
    getPath: () => 'C:\\fake\\userData',
    setPath: (n, p) => { calls.order.push('setPath'); calls.setPath.push([n, p]); },
    getAppPath: () => 'C:\\fake\\app'
  };
  sandbox.process = {
    env: {},
    exit: (c) => { calls.order.push('process.exit'); calls.processExit.push(c); }
  };
  sandbox.ipcMain = {
    handle: (ch) => { calls.order.push('ipc:' + ch); calls.ipcHandle.push(ch); },
    removeHandler: () => {},
    on: () => {}
  };
  // B2 用毒药替身：本组只关心"是否被调用"；真实 B2 的迁移语义由 S0 组覆盖。
  // （B2 涉及文件复制，用毒药可确保本组绝不产生任何真实文件操作。）
  sandbox.migrateLegacyUserData = () => { calls.order.push('B2'); calls.b2++; };
  sandbox.fs = makePoison('fs', calls);       // 毒药 fs：不可能写盘
  sandbox.path = path;
  sandbox.crypto = require('crypto');
  sandbox.require = (id) => makePoison('require:' + id, calls);

  const ctx = vm.createContext(sandbox);

  // B1 用**源码里的真实实现**（而不是替身），这样 app.setPath('userData', dir)
  // 这一步才是真实发生的；外面只包一层计数。
  const realPrepareUserDataPath = vm.runInContext(
    '(' + extractFunction(MAIN_SRC, 'prepareUserDataPath') + ')',
    ctx,
    { filename: 'main-b1.js' }
  );
  sandbox.prepareUserDataPath = function () {
    calls.order.push('B1');
    calls.b1++;
    return realPrepareUserDataPath();
  };

  const wrapper = vm.runInContext(
    '(function (exports, require, module, __filename, __dirname) {\n' + sliceText + '\n})',
    ctx,
    { filename: 'main-module-slice.js' }
  );
  const mod = { exports: {} };
  wrapper(mod.exports, sandbox.require, mod, 'C:\\fake\\main.js', 'C:\\fake\\electron');
  return calls;
}

describe('阶段C · 锁申请与失败退出（真实执行模块级控制流）', () => {
  it('C-1a 锁申请发生在 B1 之后、B2 之前（执行级顺序）', () => {
    const calls = runMainModuleLevel(moduleSliceLockCore(), true);
    const iB1 = calls.order.indexOf('B1');
    const iLock = calls.order.indexOf('lock');
    const iB2 = calls.order.indexOf('B2');
    expect(iB1).toBeGreaterThan(-1);
    expect(iLock).toBeGreaterThan(iB1);
    expect(iB2).toBeGreaterThan(iLock);
  });

  it('C-1b 锁申请早于业务 IPC 注册与 app.whenReady()（执行级顺序）', () => {
    const calls = runMainModuleLevel(moduleSliceFull(), true);
    const iLock = calls.order.indexOf('lock');
    const iIpc = calls.order.findIndex((x) => x.indexOf('ipc:') === 0);
    const iReady = calls.order.indexOf('whenReady');
    expect(iLock).toBeGreaterThan(-1);
    expect(iIpc).toBeGreaterThan(iLock);
    expect(iReady).toBeGreaterThan(iLock);
  });

  it('C-2a 锁失败时立即调用 app.exit(0)，且不调用 app.quit()', () => {
    const calls = runMainModuleLevel(moduleSliceFull(), false);
    expect(calls.exit).toEqual([0]);
    expect(calls.quit.length).toBe(0);
  });

  it('C-2b 锁失败时 B2 不执行（执行级证明，非字符串检查）', () => {
    const calls = runMainModuleLevel(moduleSliceFull(), false);
    expect(calls.b2).toBe(0);
    expect(calls.order).not.toContain('B2');
  });

  it('C-2c 锁失败时不注册任何业务 IPC，也不注册 second-instance / before-quit', () => {
    const calls = runMainModuleLevel(moduleSliceFull(), false);
    expect(calls.ipcHandle.length).toBe(0);
    expect(calls.appOn.length).toBe(0);
    expect(calls.order.some((x) => x.indexOf('ipc:') === 0)).toBe(false);
  });

  it('C-2d 锁失败时不进入 app.whenReady()，因而不会开库 / 建窗 / 起调度器 / 执行清理', () => {
    const calls = runMainModuleLevel(moduleSliceFull(), false);
    expect(calls.whenReady.length).toBe(0);
    const touched = calls.poison.filter((p) =>
      /Store|createWindow|cleanupAiVoiceFiles|plan-scheduler|videoTempCleanup|videoCacheCleanup/i.test(p));
    expect(touched.length).toBe(0);
  });

  it('C-3a 锁成功时 B2 恰好执行一次、B1 不重复执行，且不调用退出', () => {
    const calls = runMainModuleLevel(moduleSliceFull(), true);
    expect(calls.b1).toBe(1);
    expect(calls.b2).toBe(1);
    expect(calls.exit.length).toBe(0);
    expect(calls.quit.length).toBe(0);
  });

  it('C-3b 锁成功时业务 IPC 注册、second-instance 与 whenReady 全部继续', () => {
    const calls = runMainModuleLevel(moduleSliceFull(), true);
    expect(calls.ipcHandle.length).toBeGreaterThan(0);
    expect(calls.appOn).toContain('second-instance');
    expect(calls.whenReady.length).toBeGreaterThan(0);
  });

  it('C-4a 锁失败路径未注册 before-quit，故不会触发语音清理', () => {
    const calls = runMainModuleLevel(moduleSliceFull(), false);
    expect(calls.appOn).not.toContain('before-quit');
    expect(calls.quit.length).toBe(0);
  });

  it('C-4b 对照：whenReady 回调体一旦执行，确会开库 / 建窗 / 起调度器 / 执行语音清理', () => {
    // 与 C-2d 构成闭环：这些副作用**绑定在 whenReady 回调上**；
    // 而锁失败路径下 whenReady 从未被调用 → 它们不可能发生。
    const calls = runMainModuleLevel(whenReadyCallbackBody(), true);
    const hit = calls.poison.join('|');
    expect(hit).toMatch(/new:global:Store/);
    expect(hit).toMatch(/createWindow/);
    expect(hit).toMatch(/cleanupAiVoiceFiles/);
    expect(hit).toMatch(/plan-scheduler/);
  });

  it('C-5 阶段B 回归：锁失败时 B1 已执行且 userData 路径设置未被跳过', () => {
    const calls = runMainModuleLevel(moduleSliceLockCore(), false);
    expect(calls.b1).toBe(1);
    expect(calls.setPath.length).toBe(1);
    expect(calls.setPath[0][0]).toBe('userData');
    expect(calls.b2).toBe(0);
  });
});

// ---------- D-A：createWindow() 异常路径的状态复位（真实生产源码） ----------
//
// 背景（阶段 D 只读审计 D-P1-1）：
//   createWindow() 开头把 mainWindowCreating 置为 true，正常路径在函数末尾复位为 false。
//   若 new BrowserWindow() / win.loadFile() / attachWindowControls() 任一同步抛错，
//   复位语句不会执行 → mainWindowCreating 永久停留在 true：
//     · requestMainWindowFocus() 会一直误判为"主窗口正在创建"而只挂起 pending 标记，
//       第二实例此后再也唤不前台；
//     · macOS activate 的 `if (mainWindow || mainWindowCreating)` 恒真，永远不再重建主窗口。
//
// 本组直接在 vm 沙箱里跑**真实生产 createWindow()**（与既有 S5 相同的 extractFunction
// 抽取机制，不是另写一个与生产代码相似的模拟实现），用可注入异常的假 BrowserWindow 与
// 假 attachWindowControls 覆盖三条同步抛错路径，验证：
//   · 异常仍然向调用方传播（不吞异常、不把失败伪装成成功）
//   · mainWindowCreating 最终复位为 false
//   · 窗口对象已创建时 mainWindow 引用被保留（不被错误清空）
//   · 构造阶段失败时不伪造主窗口引用
//   · 异常后的后续恢复请求不再被 mainWindowCreating 拦截
//
// 安全约束：不启动 Electron、不 require electron/main.js、不开数据库、不写任何目录。

const CREATE_FN = extractFunction(MAIN_SRC, 'createWindow');

// v1.27（批次 1c-E-FIX）：真实生产的共享主窗口恢复函数
//   second-instance 与 activate 共用同一判据；沙箱必须跑**真实生产实现**，
//   不能在测试里另写一份"看起来相似"的模拟实现（否则测的不是生产代码）。
const ENSURE_FN = extractFunction(MAIN_SRC, 'ensureMainWindow');

// R6：导航 attempt 状态机（**真实生产纯函数**，由 extractFunction 从 electron/main.js 抽取）。
//   createWindow() 现在会调用它们 → 沙箱必须提供真实生产实现，
//   否则既有的 createWindow 用例会因缺少符号而失败（不削弱任何既有断言）。
const NAV_FUNCTIONS = [
  'var navGenerationState = { counter: 0 };',
  'var navOwnerAttempts = new WeakMap();',
  extractFunction(MAIN_SRC, 'nextNavGeneration'),
  extractFunction(MAIN_SRC, 'createNavAttempt'),
  extractFunction(MAIN_SRC, 'isTerminalAttempt'),
  extractFunction(MAIN_SRC, 'isNavAttemptReady'),
  extractFunction(MAIN_SRC, 'recordNavDiagnostic'),
  extractFunction(MAIN_SRC, 'classifyNavEvidence'),
  extractFunction(MAIN_SRC, 'arbitrateNavTerminal'),
  extractFunction(MAIN_SRC, 'settleNavAttempt'),
  extractFunction(MAIN_SRC, 'cleanupNavAttempt'),
  extractFunction(MAIN_SRC, 'bindNavAttempt'),
  extractFunction(MAIN_SRC, 'currentNavAttempt'),
  extractFunction(MAIN_SRC, 'startNavAttempt'),
  extractFunction(MAIN_SRC, 'attachNavEvidenceListeners')
].join('\n');

const CREATE_SANDBOX_SRC = [
  'let mainWindow = null;',
  'let mainWindowCreating = false;',
  'let pendingMainWindowFocus = false;',
  FOCUS_FUNCTIONS,
  NAV_FUNCTIONS,
  CREATE_FN,
  'module.exports = {',
  '  createWindow: createWindow,',
  '  focusMainWindow: focusMainWindow,',
  '  requestMainWindowFocus: requestMainWindowFocus,',
  '  consumePendingMainWindowFocus: consumePendingMainWindowFocus,',
  '  __getMainWindow: function () { return mainWindow; },',
  '  __getCreating: function () { return mainWindowCreating; },',
  '  __getPending: function () { return pendingMainWindowFocus; },',
  '  __setPending: function (v) { pendingMainWindowFocus = v; }',
  '};'
].join('\n');

function makeCreateFakeWindow(opts) {
  const o = opts || {};
  const calls = [];
  const handlers = {};
  return {
    calls: calls,
    handlers: handlers,
    isDestroyed: function () { return !!o.destroyed; },
    isMinimized: function () { return !!o.minimized; },
    isVisible: function () { return o.visible !== false; },
    isMaximized: function () { return false; },
    restore: function () { calls.push('restore'); },
    show: function () { calls.push('show'); },
    hide: function () { calls.push('hide'); },
    moveTop: function () { calls.push('moveTop'); },
    focus: function () { calls.push('focus'); },
    close: function () { calls.push('close'); },
    minimize: function () { calls.push('minimize'); },
    maximize: function () { calls.push('maximize'); },
    unmaximize: function () { calls.push('unmaximize'); },
    once: function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return this; },
    on: function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return this; },
    loadFile: function () {
      calls.push('loadFile');
      if (o.throwOnLoadFile) throw new Error('mock: win.loadFile() 失败');
    },
    webContents: {
      send: function () {},
      openDevTools: function () {},
      isDestroyed: function () { return false; }
    }
  };
}

// 构造一个跑真实 createWindow() 的 vm 沙箱；opts 用于在指定同步步骤注入异常。
function loadCreateSandbox(opts) {
  const o = opts || {};
  const created = [];
  class FakeBrowserWindow {
    constructor(winOpts) {
      if (o.throwOnConstruct) throw new Error('mock: new BrowserWindow() 失败');
      const w = makeCreateFakeWindow(o);
      w.opts = winOpts;
      created.push(w);
      return w;
    }
    static getAllWindows() { return created; }
  }
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console: { log: function () {}, warn: function () {}, error: function () {} },
    path: path,
    __dirname: path.join(ROOT, 'electron'),
    logger: { info: function () {}, warn: function () {}, error: function () {} },
    stageMark: function () {},
    _attachWorkVideoDiagForwarder: function () {},
    app: { getVersion: function () { return '1.27.0'; }, isPackaged: true },
    BrowserWindow: FakeBrowserWindow,
    attachWindowControls: function () {
      if (o.throwOnAttachControls) throw new Error('mock: attachWindowControls() 失败');
    }
  };
  sandbox.exports = sandbox.module.exports;
  vm.createContext(sandbox);
  vm.runInContext(CREATE_SANDBOX_SRC, sandbox, { filename: 'main-create-sandbox.js' });
  return { api: sandbox.module.exports, created: created };
}

describe('阶段 D-A · createWindow() 异常路径状态复位（真实生产源码）', () => {
  it('D-A-1 new BrowserWindow() 同步抛错：异常继续向调用方传播，mainWindowCreating 复位为 false，且未伪造主窗口引用', () => {
    const h = loadCreateSandbox({ throwOnConstruct: true });
    let caught = null;
    try { h.api.createWindow(); } catch (e) { caught = e; }
    expect(caught).not.toBeNull();
    expect(caught.message).toContain('new BrowserWindow');
    expect(h.api.__getCreating()).toBe(false);
    expect(h.api.__getMainWindow()).toBeNull();
    expect(h.created.length).toBe(0);
  });

  it('D-A-2 win.loadFile() 同步抛错：异常继续传播，mainWindowCreating 复位为 false，mainWindow 保留有效引用', () => {
    const h = loadCreateSandbox({ throwOnLoadFile: true });
    let caught = null;
    try { h.api.createWindow(); } catch (e) { caught = e; }
    expect(caught).not.toBeNull();
    expect(caught.message).toContain('loadFile');
    expect(h.api.__getCreating()).toBe(false);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(h.api.__getMainWindow()).toBe(h.created[0]);
  });

  it('D-A-3 attachWindowControls() 同步抛错：异常继续传播，mainWindowCreating 复位为 false，有效窗口引用得到保留', () => {
    const h = loadCreateSandbox({ throwOnAttachControls: true });
    let caught = null;
    try { h.api.createWindow(); } catch (e) { caught = e; }
    expect(caught).not.toBeNull();
    expect(caught.message).toContain('attachWindowControls');
    expect(h.api.__getCreating()).toBe(false);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(h.api.__getMainWindow()).toBe(h.created[0]);
  });

  it('D-A-4a 异常退出后，第二实例聚焦请求不再被 mainWindowCreating 拦截，对有效窗口走既有聚焦路径，且不重复创建窗口', () => {
    const h = loadCreateSandbox({ throwOnLoadFile: true });
    try { h.api.createWindow(); } catch (_e) { /* 异常传播已由 D-A-2 覆盖；此处只关心退出后的状态 */ }
    const r = h.api.requestMainWindowFocus();
    expect(r).toBe(true);
    expect(h.api.__getPending()).toBe(false);
    expect(h.created[0].calls).toContain('focus');
    expect(h.created.length).toBe(1);
  });

  it('D-A-4b 构造失败（无主窗口）后的恢复请求遵循既有设计：只挂起标记，不凭空创建第二个窗口', () => {
    const h = loadCreateSandbox({ throwOnConstruct: true });
    try { h.api.createWindow(); } catch (_e) { /* 同上 */ }
    const r = h.api.requestMainWindowFocus();
    expect(r).toBe(false);
    expect(h.api.__getPending()).toBe(true);
    expect(h.created.length).toBe(0);
    expect(h.api.__getCreating()).toBe(false);
  });

  it('D-A-4c 异常退出后 mainWindowCreating 不再恒为 true：macOS activate 的既有判据可正常求值', () => {
    const h = loadCreateSandbox({ throwOnConstruct: true });
    try { h.api.createWindow(); } catch (_e) { /* 同上 */ }
    // main.js:6220 的既有判据：主窗口存在或正在创建 → 走聚焦；否则允许重建主窗口
    const wouldRebuild = !(h.api.__getMainWindow() || h.api.__getCreating());
    expect(wouldRebuild).toBe(true);
  });

  it('D-A-5 正常路径回归：createWindow() 正常完成时返回窗口对象、mainWindow 已赋值、mainWindowCreating 复位为 false', () => {
    const h = loadCreateSandbox({});
    const win = h.api.createWindow();
    expect(win).not.toBeNull();
    expect(h.api.__getMainWindow()).toBe(win);
    expect(h.api.__getCreating()).toBe(false);
    expect(h.created.length).toBe(1);
  });

  it('D-A-6 正常路径回归：待聚焦标记在 createWindow() 完成后被消费一次（既有 pending 策略未变）', () => {
    const h = loadCreateSandbox({});
    h.api.__setPending(true);
    h.api.createWindow();
    expect(h.api.__getPending()).toBe(false);
    expect(h.created[0].calls).toContain('focus');
    expect(h.api.consumePendingMainWindowFocus()).toBe(false);
  });
});

// ---------- D-B：批次 1c-D · activate 主窗口恢复与异常保护（真实生产源码） ----------
//
// 背景（实施前的 activate 判据）：
//   if (mainWindow || mainWindowCreating) { requestMainWindowFocus(); return; }
//   if (BrowserWindow.getAllWindows().length === 0) createWindow();
//   存在两个缺陷：
//     · D-P2-1：pubWin 等 parent-less 独立辅助窗口存活时 getAllWindows().length !== 0
//       → 主窗口永远无法重建（macOS 点 dock 无反应）。
//     · P2-1：mainWindow 引用仍指向已销毁窗口时第一条判据为真 → 只走聚焦分支，
//       而 focusMainWindow() 对已销毁窗口直接返回 false → 主窗口同样无法恢复。
//   批次 1c-D 改为按 mainWindow 自身存活状态判断，并只对 createWindow() 调用
//   增加局部异常保护与安全日志；D-A 已验收的 createWindow() 语义不变。
//
// 本组在 vm 沙箱里执行**真实生产 activate / second-instance handler**
// （沿用既有 extractFunction / balancedEnd 抽取机制，不另写与生产相似的模拟实现）。
// 安全约束：不启动 Electron、不 require electron/main.js、不开数据库、不写任何目录。

// 抽取 app.on('<event>', ...) 的完整注册语句（花括号配平，不依赖固定行号）
function extractAppOnStatement(src, eventName) {
  const marker = "app.on('" + eventName + "'";
  const start = src.indexOf(marker);
  if (start === -1) throw new Error('未找到事件注册语句：' + eventName);
  const end = balancedEnd(src, start);
  if (end === -1) throw new Error('事件注册语句花括号未配平：' + eventName);
  return src.slice(start, end + 1) + ');';
}

// 剥离注释（仅用于"代码片段不含某关键字"这类静态断言，避免注释文字造成误判）
function stripComments(src) {
  return String(src)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(function (line) {
      const i = line.indexOf('//');
      return i === -1 ? line : line.slice(0, i);
    })
    .join('\n');
}

const ACTIVATE_STATEMENT = extractAppOnStatement(MAIN_SRC, 'activate');
const SECOND_INSTANCE_STATEMENT = extractAppOnStatement(MAIN_SRC, 'second-instance');
const WINDOW_ALL_CLOSED_STATEMENT = extractAppOnStatement(MAIN_SRC, 'window-all-closed');
const BEFORE_QUIT_STATEMENT = extractAppOnStatement(MAIN_SRC, 'before-quit');

// 沙箱源码工厂：activate 注册语句可替换（供旧判据变异验证在内存中构建）
function buildActivateSandboxSrc(activateStatement) {
  return [
    'let mainWindow = null;',
    'let mainWindowCreating = false;',
    'let pendingMainWindowFocus = false;',
    FOCUS_FUNCTIONS,
    NAV_FUNCTIONS,
    CREATE_FN,
    ENSURE_FN,
    activateStatement,
    SECOND_INSTANCE_STATEMENT,
    'module.exports = {',
    '  __activate: function () { return __handlers["activate"](); },',
    '  __secondInstance: function () { return __handlers["second-instance"](); },',
    '  __createWindow: function () { return createWindow(); },',
    '  __setMainWindow: function (w) { mainWindow = w; },',
    '  __getMainWindow: function () { return mainWindow; },',
    '  __getCreating: function () { return mainWindowCreating; },',
    '  __setCreating: function (v) { mainWindowCreating = v; },',
    '  __getPending: function () { return pendingMainWindowFocus; },',
    '  __setPending: function (v) { pendingMainWindowFocus = v; }',
    '};'
  ].join('\n');
}

const ACTIVATE_SANDBOX_SRC = buildActivateSandboxSrc(ACTIVATE_STATEMENT);

// 实施前旧判据版本（仅用于变异验证；只在内存中构建，不写入仓库）
const OLD_ACTIVATE_STATEMENT = [
  "app.on('activate', () => {",
  '    if (mainWindow || mainWindowCreating) { requestMainWindowFocus(); return; }',
  '    if (BrowserWindow.getAllWindows().length === 0) createWindow();',
  '});'
].join('\n');

// 构造一个跑真实 activate handler 的 vm 沙箱；opts 用于注入异常与变异源码。
function loadActivateSandbox(opts) {
  const o = opts || {};
  const created = [];
  const aux = [];
  const loggerCalls = { info: [], warn: [], error: [] };

  class FakeBrowserWindow {
    constructor(winOpts) {
      if (o.throwOnConstruct) throw new Error('mock: new BrowserWindow() 失败');
      const w = makeCreateFakeWindow(o);
      w.opts = winOpts;
      w.tag = o.tag || 'main';
      created.push(w);
      return w;
    }
    static getAllWindows() { return created.concat(aux); }
  }

  const handlers = {};
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console: { log: function () {}, warn: function () {}, error: function () {} },
    path: path,
    __dirname: path.join(ROOT, 'electron'),
    __handlers: handlers,
    logger: {
      info: function () { loggerCalls.info.push(Array.prototype.slice.call(arguments)); },
      warn: function () { loggerCalls.warn.push(Array.prototype.slice.call(arguments)); },
      error: function () {
        loggerCalls.error.push(Array.prototype.slice.call(arguments));
        if (o.throwOnLogger) throw new Error('mock: logger.error() 失败');
      }
    },
    stageMark: function () {},
    _attachWorkVideoDiagForwarder: function () {},
    app: {
      on: function (ev, fn) { handlers[ev] = fn; },
      getVersion: function () { return '1.27.0'; },
      isPackaged: true
    },
    BrowserWindow: FakeBrowserWindow,
    attachWindowControls: function () {
      if (o.throwOnAttachControls) throw new Error('mock: attachWindowControls() 失败');
    }
  };
  sandbox.exports = sandbox.module.exports;
  vm.createContext(sandbox);
  vm.runInContext(
    o.activateSrc || ACTIVATE_SANDBOX_SRC,
    sandbox,
    { filename: 'main-activate-sandbox.js' }
  );
  return { api: sandbox.module.exports, created: created, aux: aux, loggerCalls: loggerCalls };
}

// parent-less 独立辅助窗口（如 pubWin / BrowserManager 窗口）
function makeAuxWindow(tag) {
  const w = makeCreateFakeWindow({});
  w.tag = tag;
  return w;
}

describe('批次 1c-D · activate 主窗口恢复与异常保护（真实生产源码）', () => {
  it('AD-01 主窗口关闭、pubWin 存活 → activate 重新创建主窗口（辅助窗口存活不再阻断恢复）', () => {
    const h = loadActivateSandbox({});
    const pub = makeAuxWindow('pub');
    h.aux.push(pub);
    expect(h.api.__getMainWindow()).toBeNull();
    h.api.__activate();
    expect(h.created.length).toBe(1);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(pub.calls).not.toContain('focus');
    expect(pub.calls).not.toContain('show');
  });

  it('AD-02 其他 parent-less 辅助窗口存活 → activate 重新创建主窗口一次', () => {
    const h = loadActivateSandbox({});
    const aux = makeAuxWindow('browser-manager');
    h.aux.push(aux);
    h.api.__activate();
    expect(h.created.length).toBe(1);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(aux.calls).not.toContain('focus');
  });

  it('AD-03 主窗口有效 → 只恢复聚焦，不新建窗口', () => {
    const h = loadActivateSandbox({});
    const win = makeCreateFakeWindow({});
    h.api.__setMainWindow(win);
    h.api.__activate();
    expect(h.created.length).toBe(0);
    expect(h.api.__getMainWindow()).toBe(win);
    expect(win.calls).toContain('focus');
  });

  it('AD-04 主窗口创建中连续 activate → 不重复创建，只挂起聚焦标记', () => {
    const h = loadActivateSandbox({});
    h.api.__setCreating(true);
    h.api.__activate();
    h.api.__activate();
    expect(h.created.length).toBe(0);
    expect(h.api.__getPending()).toBe(true);
    expect(h.api.__getCreating()).toBe(true);
  });

  it('AD-05 mainWindow 引用指向已销毁窗口 → activate 创建新主窗口，不复用已销毁对象', () => {
    const h = loadActivateSandbox({});
    const dead = makeCreateFakeWindow({ destroyed: true });
    h.api.__setMainWindow(dead);
    h.aux.push(makeAuxWindow('pub'));
    h.api.__activate();
    expect(h.created.length).toBe(1);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(h.api.__getMainWindow()).not.toBe(dead);
  });

  it('AD-06 BrowserWindow 构造失败 → activate 局部捕获不外泄，logger 收到恰好一条字符串 error', () => {
    const h = loadActivateSandbox({ throwOnConstruct: true });
    let caught = null;
    try { h.api.__activate(); } catch (e) { caught = e; }
    expect(caught).toBeNull();
    expect(h.loggerCalls.error.length).toBe(1);
    expect(h.loggerCalls.error[0]).toHaveLength(1);
    expect(typeof h.loggerCalls.error[0][0]).toBe('string');
    expect(h.loggerCalls.error[0][0]).toContain('[activate] 主窗口创建失败');
    expect(h.api.__getCreating()).toBe(false);
    expect(h.api.__getMainWindow()).toBeNull();
    expect(h.created.length).toBe(0);
  });

  it('AD-07 构造失败后再次 activate → 允许重试并成功创建一个主窗口', () => {
    const opts = { throwOnConstruct: true };
    const h = loadActivateSandbox(opts);
    h.api.__activate();
    expect(h.loggerCalls.error.length).toBe(1);
    expect(h.api.__getCreating()).toBe(false);
    opts.throwOnConstruct = false;
    h.api.__activate();
    expect(h.created.length).toBe(1);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(h.api.__getCreating()).toBe(false);
  });

  it('AD-08 loadFile 异常：createWindow() 本身语义不变，activate 侧局部记录且不外泄', () => {
    // 8a：直接调用真实 createWindow() —— 异常仍向调用方传播（D-A 语义未被 activate 改写）
    const h = loadActivateSandbox({ throwOnLoadFile: true });
    let caught = null;
    try { h.api.__createWindow(); } catch (e) { caught = e; }
    expect(caught).not.toBeNull();
    expect(caught.message).toContain('loadFile');
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(h.api.__getCreating()).toBe(false);

    // 8b：通过真实 activate handler —— 外层局部 catch 记录异常且不外泄
    const h2 = loadActivateSandbox({ throwOnLoadFile: true });
    let caught2 = null;
    try { h2.api.__activate(); } catch (e) { caught2 = e; }
    expect(caught2).toBeNull();
    expect(h2.loggerCalls.error.length).toBe(1);
    expect(h2.loggerCalls.error[0][0]).toContain('[activate] 主窗口创建失败');
    expect(h2.api.__getMainWindow()).not.toBeNull();
    expect(h2.api.__getCreating()).toBe(false);
  });

  it('AD-09 logger 自身抛错 → activate 不产生二次异常外泄，状态不破坏', () => {
    const h = loadActivateSandbox({ throwOnConstruct: true, throwOnLogger: true });
    let caught = null;
    try { h.api.__activate(); } catch (e) { caught = e; }
    expect(caught).toBeNull();
    expect(h.loggerCalls.error.length).toBe(1);
    expect(h.api.__getCreating()).toBe(false);
    expect(h.api.__getMainWindow()).toBeNull();
    expect(h.created.length).toBe(0);
    let caught2 = null;
    try { h.api.__activate(); } catch (e) { caught2 = e; }
    expect(caught2).toBeNull();
    expect(h.created.length).toBe(0);
    expect(h.api.__getCreating()).toBe(false);
  });

  it('AD-10 连续 activate → 主窗口创建次数严格为 1，后续走聚焦路径', () => {
    const h = loadActivateSandbox({});
    h.api.__activate();
    const first = h.api.__getMainWindow();
    expect(h.created.length).toBe(1);
    expect(first).not.toBeNull();
    h.api.__activate();
    h.api.__activate();
    expect(h.created.length).toBe(1);
    expect(h.api.__getMainWindow()).toBe(first);
    expect(first.calls).toContain('focus');
  });

  it('AD-11 second-instance 行为不变：静态断言 + 真实 handler 执行，只唤起主窗口不建窗', () => {
    const src = secondInstanceHandlerSrc();
    expect(src).toContain('ensureMainWindow');
    expect(src).not.toContain('createWindow');
    expect(src).not.toContain('new Store');
    expect(src).not.toContain('scheduler');
    const h = loadActivateSandbox({});
    const win = makeCreateFakeWindow({});
    h.api.__setMainWindow(win);
    h.api.__secondInstance();
    expect(h.created.length).toBe(0);
    expect(win.calls).toContain('focus');
    expect(h.api.__getMainWindow()).toBe(win);
  });

  it('AD-12 退出行为不变：activate 不触碰退出事件，window-all-closed / before-quit 保持原样', () => {
    const code = stripComments(ACTIVATE_STATEMENT);
    expect(code).not.toContain('window-all-closed');
    expect(code).not.toContain('before-quit');
    expect(code).not.toContain('quit(');
    expect(code).not.toContain('app.exit');
    expect(WINDOW_ALL_CLOSED_STATEMENT).toContain("process.platform !== 'darwin'");
    expect(WINDOW_ALL_CLOSED_STATEMENT).toContain('app.quit()');
    expect(WINDOW_ALL_CLOSED_STATEMENT).not.toContain('createWindow');
    expect(BEFORE_QUIT_STATEMENT).not.toContain('createWindow');
  });

  // ---------- 旧判据变异验证（仅内存构建，不写入仓库） ----------
  //
  // 把沙箱使用的生产 activate 源码临时替换为**实施前旧判据版本**，验证
  // AD-01 / AD-02 / AD-05 在旧判据下**真实失败** —— 即这三项是真回归测试，
  // 而非恒真断言或被 mock 掩盖的弱断言。

  it('AD-01M 变异验证（旧判据）：pubWin 存活时 activate 不创建主窗口 —— 证明 AD-01 是真回归', () => {
    const h = loadActivateSandbox({
      activateSrc: buildActivateSandboxSrc(OLD_ACTIVATE_STATEMENT)
    });
    h.aux.push(makeAuxWindow('pub'));
    h.api.__activate();
    expect(h.created.length).toBe(0);
  });

  it('AD-02M 变异验证（旧判据）：其他辅助窗口存活时 activate 不创建主窗口 —— 证明 AD-02 是真回归', () => {
    const h = loadActivateSandbox({
      activateSrc: buildActivateSandboxSrc(OLD_ACTIVATE_STATEMENT)
    });
    h.aux.push(makeAuxWindow('browser-manager'));
    h.api.__activate();
    expect(h.created.length).toBe(0);
  });

  it('AD-05M 变异验证（旧判据）：已销毁引用 + 辅助窗口存活时 activate 不创建主窗口 —— 证明 AD-05 是真回归', () => {
    const h = loadActivateSandbox({
      activateSrc: buildActivateSandboxSrc(OLD_ACTIVATE_STATEMENT)
    });
    h.api.__setMainWindow(makeCreateFakeWindow({ destroyed: true }));
    h.aux.push(makeAuxWindow('pub'));
    h.api.__activate();
    expect(h.created.length).toBe(0);
  });
});

// ---------- 批次 1c-E-FIX：Windows 第二实例主窗口恢复 ----------
//
// 背景（批次 1c-E 审计结论 P1-1）：
//   修复前 second-instance 只调用 requestMainWindowFocus()，而"主窗口不存在/已销毁
//   时重新创建"的判据只存在于 activate —— activate 是 macOS 专属事件，Windows 不可达。
//   于是 Windows 上"主窗口已关闭、parent-less 辅助窗口（pubWin 等）仍存活"时：
//     · window-all-closed 不触发 → 进程仍存活；
//     · 第二次启动程序 → second-instance → requestMainWindowFocus() 只挂 pending；
//     · pending 只在 createWindow() 末尾消费，而 Windows 上启动后再无 createWindow 调用；
//   → 用户反复点击图标，主窗口永远回不来（死局）。
//
// 本组在 vm 沙箱里跑**真实生产实现**：
//   · ensureMainWindow：extractFunction(MAIN_SRC, 'ensureMainWindow') 抽取的生产函数；
//   · second-instance handler：extractAppOnStatement(MAIN_SRC, 'second-instance') 抽取的注册语句；
//   · 沙箱源码由既有 buildActivateSandboxSrc() 构造（已注入 ENSURE_FN）。
//   不在测试里另写一份"看起来相似"的 ensureMainWindow 模拟实现。
//
// 安全约束：不启动 Electron、不 require electron/main.js、不开数据库、不写任何目录。

// 局部辅助：isDestroyed() 自身抛错的窗口（覆盖"判定抛错 → 按失效窗口处理"分支）。
// 只追加，不修改 makeCreateFakeWindow() 的既有行为。
function makeThrowingIsDestroyedWindow() {
  const w = makeCreateFakeWindow({});
  w.isDestroyed = function () { throw new Error('mock: win.isDestroyed() 失败'); };
  return w;
}

describe('批次 1c-E-FIX：Windows 第二实例主窗口恢复', () => {
  it('T-1 主窗口为 null、辅助窗口仍存活 → second-instance 重新创建主窗口（Windows 死局修复）', () => {
    const h = loadActivateSandbox({});
    // parent-less 辅助窗口存活 ⇒ window-all-closed 不触发 ⇒ 主进程仍存活
    const pub = makeAuxWindow('pub');
    h.aux.push(pub);
    expect(h.api.__getMainWindow()).toBeNull();

    h.api.__secondInstance();

    expect(h.created.length).toBe(1);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(h.api.__getPending()).toBe(false);
    expect(h.api.__getCreating()).toBe(false);
    // 辅助窗口不得被主窗口恢复逻辑牵连
    expect(pub.calls).not.toContain('focus');
    expect(pub.calls).not.toContain('show');
  });

  it('T-2 主窗口引用已销毁 → second-instance 创建新主窗口，不复用已销毁对象', () => {
    const h = loadActivateSandbox({});
    const dead = makeCreateFakeWindow({ destroyed: true });
    h.api.__setMainWindow(dead);

    h.api.__secondInstance();

    expect(h.created.length).toBe(1);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(h.api.__getMainWindow()).not.toBe(dead);
    expect(h.api.__getCreating()).toBe(false);
  });

  it('T-3 isDestroyed() 抛错 → 安全按失效窗口处理进入重建，异常不逃逸 handler', () => {
    const h = loadActivateSandbox({});
    const broken = makeThrowingIsDestroyedWindow();
    h.api.__setMainWindow(broken);

    let caught = null;
    try { h.api.__secondInstance(); } catch (e) { caught = e; }

    expect(caught).toBeNull();
    expect(h.created.length).toBe(1);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(h.api.__getMainWindow()).not.toBe(broken);
    expect(h.api.__getCreating()).toBe(false);
  });

  it('T-4 创建中连续收到多个 second-instance → 不重复创建、挂起 pending，创建完成后正确消费', () => {
    const h = loadActivateSandbox({});
    h.api.__setCreating(true);

    h.api.__secondInstance();
    h.api.__secondInstance();
    h.api.__secondInstance();

    // 正在创建 → 只挂起聚焦标记，不重复创建
    expect(h.created.length).toBe(0);
    expect(h.api.__getPending()).toBe(true);
    expect(h.api.__getCreating()).toBe(true);

    // 独立可控步骤：创建完成（真实 createWindow 末尾消费 pending 并聚焦新窗口）
    h.api.__setCreating(false);
    h.api.__createWindow();

    expect(h.created.length).toBe(1);
    expect(h.api.__getPending()).toBe(false);
    expect(h.api.__getCreating()).toBe(false);
    const win = h.api.__getMainWindow();
    expect(win).not.toBeNull();
    expect(win.calls).toContain('focus');
  });

  it('T-5 主窗口有效 → second-instance 只聚焦，不创建新窗口，引用保持不变', () => {
    const h = loadActivateSandbox({});
    const win = makeCreateFakeWindow({});
    h.api.__setMainWindow(win);

    h.api.__secondInstance();

    expect(h.created.length).toBe(0);
    expect(win.calls).toContain('focus');
    expect(h.api.__getMainWindow()).toBe(win);
    expect(h.api.__getPending()).toBe(false);
    expect(h.api.__getCreating()).toBe(false);
  });

  it('T-6 创建失败 → 错误被局部记录、不外泄，后续 second-instance 可重试并成功', () => {
    const opts = { throwOnConstruct: true };
    const h = loadActivateSandbox(opts);

    let caught = null;
    try { h.api.__secondInstance(); } catch (e) { caught = e; }

    expect(caught).toBeNull();
    expect(h.created.length).toBe(0);
    expect(h.loggerCalls.error.length).toBe(1);
    expect(h.loggerCalls.error[0]).toHaveLength(1);
    expect(typeof h.loggerCalls.error[0][0]).toBe('string');
    expect(h.loggerCalls.error[0][0]).toContain('[second-instance] 主窗口创建失败');
    expect(h.api.__getMainWindow()).toBeNull();
    expect(h.api.__getCreating()).toBe(false);

    // 再次触发 → 恢复正常后成功创建主窗口
    opts.throwOnConstruct = false;
    h.api.__secondInstance();

    expect(h.created.length).toBe(1);
    expect(h.api.__getMainWindow()).not.toBeNull();
    expect(h.api.__getCreating()).toBe(false);
    expect(h.loggerCalls.error.length).toBe(1);
  });
});


// =====================================================================
// R6 · 导航 attempt 终态仲裁与窗口生命周期（T-A ~ T-D）
// -----------------------------------------------------------------
// 真实性要求（E-1 ~ E-4）：
//   E-1 仲裁与 generation 逻辑写成可被 extractFunction 抽取的独立纯函数；
//   E-2 测试调用**实际生产函数**（从 electron/main.js 与
//       electron/recorder-controls.js 的真实源码抽取），不用"只模拟预期结果"的 double；
//   E-3 double 只控制 Promise / 事件的**到达顺序**，不宣称某种事件顺序就是 Electron 事实；
//   E-4 不运行真实 Electron。
// =====================================================================

// ---------- 导航 attempt 沙箱（跑真实生产纯函数） ----------
//
// NAV_FUNCTIONS 定义在文件上半部（createWindow 沙箱处），此处直接复用：
// 它是 electron/main.js 中被 extractFunction 抽取出来的**真实生产纯函数**。

function loadNavSandbox() {
  const src = [
    NAV_FUNCTIONS,
    'module.exports = {',
    '  nextNavGeneration: nextNavGeneration,',
    '  createNavAttempt: createNavAttempt,',
    '  isTerminalAttempt: isTerminalAttempt,',
    '  isNavAttemptReady: isNavAttemptReady,',
    '  recordNavDiagnostic: recordNavDiagnostic,',
    '  classifyNavEvidence: classifyNavEvidence,',
    '  arbitrateNavTerminal: arbitrateNavTerminal,',
    '  settleNavAttempt: settleNavAttempt,',
    '  cleanupNavAttempt: cleanupNavAttempt,',
    '  bindNavAttempt: bindNavAttempt,',
    '  currentNavAttempt: currentNavAttempt,',
    '  startNavAttempt: startNavAttempt,',
    '  attachNavEvidenceListeners: attachNavEvidenceListeners',
    '};'
  ].join('\n');
  const sandbox = { module: { exports: {} }, exports: {}, console: console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'nav-arbitration-sandbox.js' });
  return sandbox.module.exports;
}

// 把一批 Promise / 事件"按指定顺序"推给 attempt。
// 注意（E-3）：这里只控制**到达顺序**，不代表 Electron 的真实事件先后。
function feed(nav, a, kinds) {
  const out = [];
  for (let i = 0; i < kinds.length; i++) {
    out.push(nav.settleNavAttempt(a, kinds[i]));
  }
  return out;
}

describe('R6 · T-A · Promise 长期 pending 的唯一安全状态', () => {
  const nav = loadNavSandbox();

  it('A1 初始导航开始证据已取得、Promise 持续 pending → attempt 保持非终态', () => {
    const owner = { id: 'main-window-A1' };
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: owner, url: 'file:///index.html' });
    const r = nav.settleNavAttempt(a, {
      kind: 'did-start-navigation', classify: 'initial',
      url: 'file:///index.html', isSameDocument: false, isMainFrame: true
    });
    expect(r.changed).toBe(false);
    expect(r.reason).toBe('barrier-not-satisfied');
    expect(nav.isTerminalAttempt(a)).toBe(false);
    expect(a.terminal).toBeNull();
    expect(a.state).toBe('pending');
  });

  it('A2 pending 期间 owner 不得被报告为 loaded 或 ready', () => {
    const owner = { id: 'main-window-A2' };
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: owner, url: 'file:///index.html' });
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'initial', url: 'file:///index.html', isMainFrame: true });
    expect(nav.isNavAttemptReady(a)).toBe(false);
    expect(a.terminal).not.toBe('loaded');
    expect(a.state).not.toBe('ready');
    expect(a.state).toBe('pending');
  });

  it('A3 pending 期间调用方不得使用尚未就绪的 main-window', () => {
    const owner = { id: 'main-window-A3' };
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: owner, url: 'file:///index.html' });
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'initial', url: 'file:///index.html', isMainFrame: true });
    // 唯一的"就绪"判据是 isNavAttemptReady —— pending 时必须为 false
    expect(nav.isNavAttemptReady(a)).toBe(false);
    expect(nav.isTerminalAttempt(a)).toBe(false);
  });

  it('A4 pending 期间不得自动创建同一 owner 的第二个 attempt', () => {
    const owner = { id: 'main-window-A4' };
    const a = nav.startNavAttempt(owner, 'file:///index.html');
    expect(nav.currentNavAttempt(owner)).toBe(a);
    // 反复结算同一批证据（不代表任何 Electron 事件顺序）
    feed(nav, a, [
      { kind: 'did-start-navigation', classify: 'initial', url: 'file:///index.html', isMainFrame: true },
      { kind: 'did-start-navigation', classify: 'initial', url: 'file:///index.html', isMainFrame: true },
      { kind: 'did-start-navigation', classify: 'initial', url: 'file:///index.html', isMainFrame: true }
    ]);
    expect(nav.currentNavAttempt(owner)).toBe(a);
    expect(nav.isTerminalAttempt(a)).toBe(false);
  });

  it('A5 pending 期间不得因等待时间增长而触发成功 / 失败 / aborted 裁决', () => {
    const owner = { id: 'main-window-A5' };
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: owner, url: 'file:///index.html' });
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'initial', url: 'file:///index.html', isMainFrame: true });
    // 反复到达同一批证据 —— 等待时间增长本身不构成任何证据
    for (let i = 0; i < 10; i++) {
      nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'initial', url: 'file:///index.html', isMainFrame: true });
    }
    expect(a.terminal).toBeNull();
    expect(nav.isTerminalAttempt(a)).toBe(false);
    expect(a.state).toBe('pending');
    expect(a.terminal).not.toBe('failed');
    expect(a.terminal).not.toBe('aborted');
  });

  it('A6 pending 期间仍需参与裁决的 listener 与资源引用不得提前清理', () => {
    const owner = { id: 'main-window-A6' };
    // 用 startNavAttempt 建立 attempt（它同时把 attempt 绑定为该 owner 的当前 attempt）
    const a = nav.startNavAttempt(owner, 'file:///index.html');
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'initial', url: 'file:///index.html', isMainFrame: true });
    nav.settleNavAttempt(a, { kind: 'did-finish-load' });
    expect(a.cleanup.state).toBe('pending');
    expect(a.cleanup.cleanupInFlight).toBe(false);
    expect(a.cleanup.lastError).toBeNull();
    expect(a.diag.length).toBeGreaterThan(0);
    expect(a.cleanup.state).toBe('pending');
    expect(nav.currentNavAttempt(owner)).toBe(a);
  });

  it('A7 明确 owner 退役时 → 结束 attempt 并执行资源清理', () => {
    const owner = { id: 'main-window-A7' };
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: owner, url: 'file:///index.html' });
    const r = nav.settleNavAttempt(a, { kind: 'owner-retired', ownerRetired: true });
    expect(r.changed).toBe(true);
    expect(r.to).toBe('retired');
    expect(a.terminal).toBe('retired');
    expect(nav.isTerminalAttempt(a)).toBe(true);
    let disposed = false;
    const c = nav.cleanupNavAttempt(a, function () { disposed = true; });
    expect(c.state).toBe('cleaned');
    expect(disposed).toBe(true);
    expect(a.cleanup.state).toBe('cleaned');
  });

  it('A8 退役清理失败时保留失败残留与引用，不得伪装为清理成功', () => {
    const owner = { id: 'main-window-A8' };
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: owner, url: 'file:///index.html' });
    nav.settleNavAttempt(a, { kind: 'owner-retired', ownerRetired: true });
    const c = nav.cleanupNavAttempt(a, function () { throw new Error('mock: cleanup boom'); });
    expect(c.state).toBe('failed');
    expect(c.reason).toBe('cleanup-failed');
    expect(a.cleanup.state).toBe('failed');
    expect(a.cleanup.lastError).toContain('cleanup boom');
    // 清理失败不得让 attempt 重新进入非终态
    expect(a.terminal).toBe('retired');
    expect(nav.isTerminalAttempt(a)).toBe(true);
  });

  it('A9 pending 状态不得通过固定延迟或超时测试制造出成功结果', () => {
    // 实现层：仲裁组内不存在任何定时器 / 延时 / 超时路径
    expect(NAV_FUNCTIONS).not.toMatch(/setTimeout|setInterval|setImmediate/);
    const owner = { id: 'main-window-A9' };
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: owner, url: 'file:///index.html' });
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'initial', url: 'file:///index.html', isMainFrame: true });
    expect(a.terminal).toBeNull();
    expect(nav.isNavAttemptReady(a)).toBe(false);
  });

  it('A10 若实现依赖未授权的超时或自动重试才能通过测试 → 判定不通过', () => {
    expect(NAV_FUNCTIONS).not.toMatch(/setTimeout|setInterval|setImmediate|retry|Retry/);
    // 也不得引入"强制关闭窗口 / 销毁窗口"的兜底路径（W-8）
    expect(NAV_FUNCTIONS).not.toMatch(/\.close\(|\.destroy\(/);
  });
});

describe('R6 · T-B · 终态不可逆优先级', () => {
  const nav = loadNavSandbox();

  function makeLoaded() {
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: { id: 'B' }, url: 'file:///a' });
    nav.settleNavAttempt(a, { kind: 'did-finish-load' });
    nav.settleNavAttempt(a, { kind: 'promise-resolve' });
    return a;
  }
  function makeFailed() {
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: { id: 'B' }, url: 'file:///a' });
    nav.settleNavAttempt(a, { kind: 'did-fail-load', errorCode: -105, errorDescription: 'not found', isMainFrame: true });
    nav.settleNavAttempt(a, { kind: 'promise-reject', error: 'mock: reject' });
    return a;
  }
  function makeAborted() {
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: { id: 'B' }, url: 'file:///a' });
    nav.settleNavAttempt(a, { kind: 'did-fail-provisional-load', errorCode: -3, errorDescription: 'aborted', isMainFrame: true });
    nav.settleNavAttempt(a, { kind: 'promise-reject', error: 'mock: reject' });
    return a;
  }
  function makeSuperseded() {
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: { id: 'B' }, url: 'file:///a' });
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'second-main-frame', url: 'file:///a', isMainFrame: true });
    return a;
  }
  function makeConflict() {
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: { id: 'B' }, url: 'file:///a' });
    nav.settleNavAttempt(a, { kind: 'did-finish-load', attributable: false });
    return a;
  }
  function makeRetired() {
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: { id: 'B' }, url: 'file:///a' });
    nav.settleNavAttempt(a, { kind: 'owner-retired', ownerRetired: true });
    return a;
  }

  it('B1 superseded 后收到无法关联的 Event → 仍为 superseded', () => {
    const a = makeSuperseded();
    expect(a.terminal).toBe('superseded');
    const r = nav.settleNavAttempt(a, { kind: 'did-fail-load', errorCode: -6, isMainFrame: true, attributable: false });
    expect(r.changed).toBe(false);
    expect(a.terminal).toBe('superseded');
  });

  it('B2 superseded 后 Promise settle → 仍为 superseded', () => {
    const a = makeSuperseded();
    const r = nav.settleNavAttempt(a, { kind: 'promise-resolve' });
    expect(r.changed).toBe(false);
    expect(a.terminal).toBe('superseded');
    const r2 = nav.settleNavAttempt(a, { kind: 'promise-reject', error: 'mock: late reject' });
    expect(r2.changed).toBe(false);
    expect(a.terminal).toBe('superseded');
  });

  it('B3 retired 后收到迟到 Promise / Event → 仍为 retired', () => {
    const a = makeRetired();
    nav.settleNavAttempt(a, { kind: 'promise-resolve' });
    expect(a.terminal).toBe('retired');
    nav.settleNavAttempt(a, { kind: 'did-finish-load' });
    expect(a.terminal).toBe('retired');
    nav.settleNavAttempt(a, { kind: 'did-fail-load', isMainFrame: true });
    expect(a.terminal).toBe('retired');
  });

  it('B4 loaded / failed / aborted / conflict 后收到相反或无法关联的迟到证据 → 均保持原终态', () => {
    const loaded = makeLoaded();
    nav.settleNavAttempt(loaded, { kind: 'did-fail-load', isMainFrame: true });
    expect(loaded.terminal).toBe('loaded');

    const failed = makeFailed();
    nav.settleNavAttempt(failed, { kind: 'did-finish-load' });
    expect(failed.terminal).toBe('failed');

    const aborted = makeAborted();
    nav.settleNavAttempt(aborted, { kind: 'promise-resolve' });
    expect(aborted.terminal).toBe('aborted');

    const conflict = makeConflict();
    nav.settleNavAttempt(conflict, { kind: 'promise-resolve' });
    expect(conflict.terminal).toBe('conflict');
  });

  it('B5 同一 attempt 不得因多个迟到通知发生第二次终态转换', () => {
    const a = makeLoaded();
    const diagBefore = a.diag.length;
    const r1 = nav.settleNavAttempt(a, { kind: 'promise-reject', error: 'mock: late' });
    const r2 = nav.settleNavAttempt(a, { kind: 'did-fail-load', isMainFrame: true });
    const r3 = nav.settleNavAttempt(a, { kind: 'owner-retired', ownerRetired: true });
    expect(r1.changed).toBe(false);
    expect(r2.changed).toBe(false);
    expect(r3.changed).toBe(false);
    expect(a.terminal).toBe('loaded');
    expect(a.diag.length).toBe(diagBefore + 3);
  });

  it('B6 同一 owner 不得因多个迟到通知重复退役', () => {
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: { id: 'B6' }, url: 'file:///a' });
    const r1 = nav.settleNavAttempt(a, { kind: 'owner-retired', ownerRetired: true });
    const r2 = nav.settleNavAttempt(a, { kind: 'owner-retired', ownerRetired: true });
    const r3 = nav.settleNavAttempt(a, { kind: 'owner-retired', ownerRetired: true });
    expect(r1.changed).toBe(true);
    expect(r1.to).toBe('retired');
    expect(r2.changed).toBe(false);
    expect(r3.changed).toBe(false);
    expect(a.terminal).toBe('retired');
    expect(a.evidence.ownerRetired).toBe(true);
    // 三条 owner-retired 证据 → 只有第一条触发终态，后两条只进诊断
    expect(a.diag.length).toBe(3);
  });

  it('B7 旧 attempt 的迟到事件不得改变新 generation 的状态', () => {
    const owner = { id: 'B7' };
    const a1 = nav.startNavAttempt(owner, 'file:///one');
    const a2 = nav.startNavAttempt(owner, 'file:///two');
    expect(a1.terminal).toBe('superseded');
    expect(a2.terminal).toBeNull();
    expect(a2.gen).toBeGreaterThan(a1.gen);
    nav.settleNavAttempt(a1, { kind: 'promise-resolve' });
    nav.settleNavAttempt(a1, { kind: 'did-finish-load' });
    expect(a1.terminal).toBe('superseded');
    expect(a2.terminal).toBeNull();
    expect(nav.currentNavAttempt(owner)).toBe(a2);
  });

  it('B8 旧 attempt 的清理不得移除新 owner 的 listener 或资源', () => {
    const owner = { id: 'B8' };
    const a1 = nav.startNavAttempt(owner, 'file:///one');
    const a2 = nav.startNavAttempt(owner, 'file:///two');
    let removed = 0;
    nav.cleanupNavAttempt(a1, function () { removed += 1; });
    expect(removed).toBe(1);
    expect(a1.cleanup.state).toBe('cleaned');
    // 新 attempt 的资源与归属未被旧 attempt 的清理触碰
    expect(a2.cleanup.state).toBe('pending');
    expect(a2.cleanup.cleanupInFlight).toBe(false);
    expect(nav.currentNavAttempt(owner)).toBe(a2);
  });

  it('B9 资源清理失败及后续重试不得重新打开已终态化的 attempt', () => {
    const a = makeLoaded();
    const c1 = nav.cleanupNavAttempt(a, function () { throw new Error('mock: cleanup boom'); });
    expect(c1.state).toBe('failed');
    expect(a.terminal).toBe('loaded');
    const c2 = nav.cleanupNavAttempt(a, function () { throw new Error('mock: cleanup boom 2'); });
    expect(c2.state).toBe('failed');
    expect(a.terminal).toBe('loaded');
    expect(a.state).toBe('loaded');
    expect(nav.isTerminalAttempt(a)).toBe(true);
  });

  it('B10 cleanupInFlight 必须阻止同一资源并发重复清理', () => {
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: { id: 'B10' }, url: 'file:///a' });
    let calls = 0;
    nav.cleanupNavAttempt(a, function () {
      calls += 1;
      return new Promise(function () { /* 永不 settle —— 模拟进行中的异步清理 */ });
    });
    expect(calls).toBe(1);
    expect(a.cleanup.cleanupInFlight).toBe(true);
    const c2 = nav.cleanupNavAttempt(a, function () { calls += 1; });
    expect(calls).toBe(1);
    expect(c2.changed).toBe(false);
    expect(c2.reason).toBe('cleanup-in-flight');
  });

  it('B11 六种终态各自都验证一次"终态后到达的迟到证据不改变终态"', () => {
    const cases = [
      ['loaded', makeLoaded()],
      ['failed', makeFailed()],
      ['aborted', makeAborted()],
      ['superseded', makeSuperseded()],
      ['conflict', makeConflict()],
      ['retired', makeRetired()]
    ];
    expect(cases.length).toBe(6);
    for (let i = 0; i < cases.length; i++) {
      const expected = cases[i][0];
      const a = cases[i][1];
      expect(a.terminal).toBe(expected);
      expect(nav.isTerminalAttempt(a)).toBe(true);
      const r1 = nav.settleNavAttempt(a, { kind: 'did-finish-load' });
      expect(r1.changed).toBe(false);
      expect(a.terminal).toBe(expected);
      const r2 = nav.settleNavAttempt(a, { kind: 'promise-reject', error: 'mock: late' });
      expect(r2.changed).toBe(false);
      expect(a.terminal).toBe(expected);
      const r3 = nav.settleNavAttempt(a, { kind: 'owner-retired', ownerRetired: true });
      expect(r3.changed).toBe(false);
      expect(a.terminal).toBe(expected);
    }
  });
});

describe('R6 · T-C · 导航替代与迟到证据', () => {
  const nav = loadNavSandbox();

  it('C1 第二次独立主框架导航被可靠识别后 → 原 attempt 进入 superseded', () => {
    const owner = { id: 'C1' };
    const a = nav.startNavAttempt(owner, 'file:///x');
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'initial', url: 'file:///x', isMainFrame: true });
    const r = nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'second-main-frame', url: 'file:///x', isMainFrame: true });
    expect(r.changed).toBe(true);
    expect(r.to).toBe('superseded');
    expect(a.terminal).toBe('superseded');
  });

  it('C2 原 attempt superseded 后收到相同 URL 的迟到成功事件 → 不得恢复为 loaded', () => {
    const owner = { id: 'C2' };
    const a = nav.startNavAttempt(owner, 'file:///same');
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'second-main-frame', url: 'file:///same', isMainFrame: true });
    expect(a.terminal).toBe('superseded');
    const r = nav.settleNavAttempt(a, { kind: 'did-finish-load', url: 'file:///same' });
    expect(r.changed).toBe(false);
    expect(a.terminal).toBe('superseded');
    expect(nav.isNavAttemptReady(a)).toBe(false);
  });

  it('C3 原 attempt superseded 后收到无法关联的失败事件 → 不得改为 conflict', () => {
    const owner = { id: 'C3' };
    const a = nav.startNavAttempt(owner, 'file:///x');
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'second-main-frame', url: 'file:///x', isMainFrame: true });
    const r = nav.settleNavAttempt(a, { kind: 'did-fail-load', errorCode: -6, isMainFrame: true, attributable: false });
    expect(r.changed).toBe(false);
    expect(a.terminal).toBe('superseded');
  });

  it('C4 原 attempt superseded 后 Promise resolve 或 reject → 均不得改变终态', () => {
    const owner = { id: 'C4' };
    const a = nav.startNavAttempt(owner, 'file:///x');
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'second-main-frame', url: 'file:///x', isMainFrame: true });
    const r1 = nav.settleNavAttempt(a, { kind: 'promise-resolve' });
    const r2 = nav.settleNavAttempt(a, { kind: 'promise-reject', error: 'mock: reject' });
    expect(r1.changed).toBe(false);
    expect(r2.changed).toBe(false);
    expect(a.terminal).toBe('superseded');
  });

  it('C5 原 attempt 的迟到事件不得被分配给新 generation', () => {
    const owner = { id: 'C5' };
    const a1 = nav.startNavAttempt(owner, 'file:///one');
    const a2 = nav.startNavAttempt(owner, 'file:///two');
    const diagBefore = a2.diag.length;
    nav.settleNavAttempt(a1, { kind: 'did-finish-load' });
    nav.settleNavAttempt(a1, { kind: 'promise-resolve' });
    expect(a2.diag.length).toBe(diagBefore);
    expect(a2.terminal).toBeNull();
    expect(nav.currentNavAttempt(owner)).toBe(a2);
  });

  it('C6 新 generation 的导航和加载状态必须由新 owner / attempt 自己的证据决定', () => {
    const owner = { id: 'C6' };
    const a1 = nav.startNavAttempt(owner, 'file:///one');
    const a2 = nav.startNavAttempt(owner, 'file:///two');
    nav.settleNavAttempt(a2, { kind: 'did-finish-load' });
    nav.settleNavAttempt(a2, { kind: 'promise-resolve' });
    expect(a2.terminal).toBe('loaded');
    expect(nav.isNavAttemptReady(a2)).toBe(true);
    expect(a1.terminal).toBe('superseded');
  });

  it('C7 无法证明第二次导航归属时 → conflict，不得猜测', () => {
    const owner = { id: 'C7' };
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: owner, url: 'file:///x' });
    const r = nav.settleNavAttempt(a, { kind: 'did-finish-load', attributable: false });
    expect(r.changed).toBe(true);
    expect(r.to).toBe('conflict');
    expect(a.terminal).toBe('conflict');
    // conflict 之后不得再被改写
    const r2 = nav.settleNavAttempt(a, { kind: 'promise-resolve' });
    expect(r2.changed).toBe(false);
    expect(a.terminal).toBe('conflict');
  });

  it('C8 同文档导航、已验证重定向、子框架事件不改变 attempt 终态', () => {
    const owner = { id: 'C8' };
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: owner, url: 'file:///x' });
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'same-document', url: 'file:///x#frag', isSameDocument: true, isMainFrame: true });
    expect(a.terminal).toBeNull();
    nav.settleNavAttempt(a, { kind: 'did-redirect-navigation', classify: 'redirect', url: 'https://example.com/' });
    expect(a.terminal).toBeNull();
    nav.settleNavAttempt(a, { kind: 'did-start-navigation', classify: 'sub-frame', isMainFrame: false });
    expect(a.terminal).toBeNull();
    expect(a.evidence.redirected).toBe(true);
    expect(a.evidence.mainFrameNavCount).toBe(0);
  });

  it('C8b 分类判据使用 details 字段：同 URL 与不同 URL 走同一分支（依据 isSameDocument）', () => {
    expect(nav.classifyNavEvidence({ isMainFrame: true, isSameDocument: false, url: 'file:///a' }, 0)).toBe('initial');
    expect(nav.classifyNavEvidence({ isMainFrame: true, isSameDocument: false, url: 'file:///a' }, 1)).toBe('second-main-frame');
    expect(nav.classifyNavEvidence({ isMainFrame: true, isSameDocument: false, url: 'file:///b' }, 1)).toBe('second-main-frame');
    expect(nav.classifyNavEvidence({ isMainFrame: true, isSameDocument: true, url: 'file:///a' }, 0)).toBe('same-document');
    expect(nav.classifyNavEvidence({ isMainFrame: false, isSameDocument: false, url: 'file:///a' }, 0)).toBe('sub-frame');
    expect(nav.classifyNavEvidence({ isMainFrame: true, isSameDocument: false, url: 'https://x/', isRedirect: true }, 0)).toBe('redirect');
  });
});

// ---------- recorder-controls 沙箱（跑真实生产源码） ----------

const CONTROLS_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'recorder-controls.js'), 'utf8').replace(/\r\n/g, '\n');

const CONTROLS_FUNCTIONS = [
  extractFunction(CONTROLS_SRC, 'computePosition'),
  extractFunction(CONTROLS_SRC, 'syncPosition'),
  extractFunction(CONTROLS_SRC, 'pushState'),
  extractFunction(CONTROLS_SRC, 'nextControlsGeneration'),
  extractFunction(CONTROLS_SRC, 'isCurrentControlsGeneration'),
  extractFunction(CONTROLS_SRC, 'attachFollowListeners'),
  extractFunction(CONTROLS_SRC, 'detachFollowListeners'),
  extractFunction(CONTROLS_SRC, 'releaseControlsResources'),
  extractFunction(CONTROLS_SRC, 'createControlsWindow'),
  extractFunction(CONTROLS_SRC, 'hideControls')
].join('\n');

function buildControlsSandboxSrc() {
  return [
    "const CONTROLS_TITLE = 'Recorder Controls';",
    'const BAR_WIDTH = 232;',
    'const BAR_HEIGHT = 46;',
    'const GAP = 10;',
    "const FOLLOW_EVENTS = ['move', 'resize', 'maximize', 'unmaximize', 'restore'];",
    'let controlsWin = null;',
    "let currentState = 'IDLE';",
    'let currentDurationSec = 0;',
    'let attachedMainWindow = null;',
    'let followTimer = null;',
    'let controlsGenerationState = { counter: 0 };',
    'let currentControlsGen = 0;',
    'const releasedControlsGens = new Set();',
    'let followTimerGen = 0;',
    'let attachedMainWindowGen = 0;',
    CONTROLS_FUNCTIONS,
    'module.exports = {',
    '  createControlsWindow: createControlsWindow,',
    '  hideControls: hideControls,',
    '  pushState: pushState,',
    '  nextControlsGeneration: nextControlsGeneration,',
    '  isCurrentControlsGeneration: isCurrentControlsGeneration,',
    '  releaseControlsResources: releaseControlsResources,',
    '  attachFollowListeners: attachFollowListeners,',
    '  detachFollowListeners: detachFollowListeners,',
    '  __state: function () {',
    '    return {',
    '      controlsWin: controlsWin,',
    '      currentControlsGen: currentControlsGen,',
    '      followTimer: followTimer,',
    '      followTimerGen: followTimerGen,',
    '      attachedMainWindow: attachedMainWindow,',
    '      attachedMainWindowGen: attachedMainWindowGen,',
    '      releasedControlsGens: releasedControlsGens,',
    '      currentState: currentState,',
    '      currentDurationSec: currentDurationSec',
    '    };',
    '  }',
    '};'
  ].join('\n');
}

function flushAsync() {
  return new Promise(function (resolve) { setTimeout(resolve, 0); });
}

function loadControlsSandbox() {
  const created = [];
  const timerState = { created: [], cleared: [], nextId: 1 };
  const loggerCalls = { info: [], warn: [], error: [] };

  function makeControlsWindow() {
    const handlers = {};
    const calls = [];
    let resolveFn = null;
    let rejectFn = null;
    const promise = new Promise(function (res, rej) { resolveFn = res; rejectFn = rej; });
    return {
      calls: calls,
      handlers: handlers,
      __deferred: {
        resolve: function (v) { resolveFn(v); },
        reject: function (e) { rejectFn(e); }
      },
      isDestroyed: function () { return false; },
      show: function () { calls.push('show'); },
      focus: function () { calls.push('focus'); },
      close: function () { calls.push('close'); },
      setAlwaysOnTop: function () {},
      setVisibleOnAllWorkspaces: function () {},
      setTitle: function () {},
      isMaximized: function () { return false; },
      unmaximize: function () {},
      setPosition: function () {},
      on: function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return this; },
      loadFile: function () { calls.push('loadFile'); return promise; },
      webContents: { send: function (ch) { calls.push('send:' + ch); } }
    };
  }

  class FakeBrowserWindow {
    constructor(opts) {
      const w = makeControlsWindow();
      w.opts = opts;
      created.push(w);
      return w;
    }
    static getAllWindows() { return created; }
  }

  const sandbox = {
    module: { exports: {} },
    exports: {},
    console: console,
    path: path,
    __dirname: path.join(ROOT, 'electron'),
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getDisplayMatching: function () { return { workArea: { x: 0, y: 0, width: 3000, height: 2000 } }; }
    },
    logger: {
      info: function () { loggerCalls.info.push(Array.prototype.slice.call(arguments)); },
      warn: function () { loggerCalls.warn.push(Array.prototype.slice.call(arguments)); },
      error: function () { loggerCalls.error.push(Array.prototype.slice.call(arguments)); }
    },
    setInterval: function (fn, ms) {
      const id = timerState.nextId;
      timerState.nextId += 1;
      timerState.created.push({ id: id, ms: ms, fn: fn });
      return id;
    },
    clearInterval: function (id) { timerState.cleared.push(id); }
  };
  vm.createContext(sandbox);
  vm.runInContext(buildControlsSandboxSrc(), sandbox, { filename: 'recorder-controls-sandbox.js' });

  const api = sandbox.module.exports;
  api.__timers = function () { return timerState; };
  api.__loggerCalls = loggerCalls;
  api.__created = created;
  api.__makeMainWindow = function (opts) {
    const o = opts || {};
    const handlers = {};
    // R7 T-1：
    //   removeCalls —— 每一次 removeListener **尝试**（含抛错的那一次），用于"调用记录长度不变"断言；
    //   removed     —— 每一次**成功**移除的事件名，用于"哪些监听器确实已解绑"断言。
    //   throwOnRemove   —— 既有行为不变（每次调用都抛错）。
    //   throwOnRemoveAt —— 新增：仅当本次是该窗口的第 N 次 removeListener 调用时抛错。
    const removeCalls = [];
    const removed = [];
    return {
      handlers: handlers,
      removeCalls: removeCalls,
      removed: removed,
      listenerCount: function (ev) { return (handlers[ev] || []).length; },
      on: function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return this; },
      removeListener: function (ev, fn) {
        removeCalls.push(ev);
        if (o.throwOnRemove) throw new Error('mock: removeListener 失败');
        if (typeof o.throwOnRemoveAt === 'number' && removeCalls.length === o.throwOnRemoveAt) {
          throw new Error('mock: removeListener 第 ' + o.throwOnRemoveAt + ' 次调用失败');
        }
        const arr = handlers[ev] || [];
        const i = arr.indexOf(fn);
        if (i !== -1) arr.splice(i, 1);
        removed.push(ev);
        return this;
      },
      isDestroyed: function () { return false; },
      getBounds: function () { return { x: 0, y: 0, width: 1000, height: 700 }; },
      getTitle: function () { return 'Rokit'; }
    };
  };
  api.__fireClosed = function (win) {
    const list = (win && win.handlers && win.handlers.closed) || [];
    for (let i = 0; i < list.length; i++) list[i]();
  };
  api.__countSends = function (win) {
    const calls = (win && win.calls) || [];
    return calls.filter(function (c) { return c.indexOf('send:recorder-controls:state') === 0; }).length;
  };
  return api;
}

describe('R6 · T-D · W 系列窗口生命周期', () => {
  it('D1 旧窗口 closed 迟到触发 → 不得抹掉新窗口的全局引用', () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow();
    const w1 = h.createControlsWindow(main);
    h.hideControls();
    const w2 = h.createControlsWindow(main);
    expect(h.__state().controlsWin).toBe(w2);
    // 第 1 代的 closed 迟到触发
    h.__fireClosed(w1);
    expect(h.__state().controlsWin).toBe(w2);
    expect(h.__state().currentControlsGen).toBeGreaterThan(0);
  });

  it('D2 旧窗口 loadFile().then 迟到 resolve → 不得作用于新窗口', async () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow();
    const w1 = h.createControlsWindow(main);
    const d1 = w1.__deferred;
    h.hideControls();
    const w2 = h.createControlsWindow(main);
    const sendsBefore = h.__countSends(w2);
    d1.resolve();
    await flushAsync();
    // 旧代次的 then 回调既不 show 旧窗口，也不向新窗口推送状态
    expect(w1.calls.indexOf('show')).toBe(-1);
    expect(h.__countSends(w2)).toBe(sendsBefore);
    expect(h.__state().controlsWin).toBe(w2);
  });

  it('D3 窗口关闭后 followTimer 必须被显式清除（不依赖轮询自愈）', () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow();
    h.createControlsWindow(main);
    expect(h.__timers().created.length).toBeGreaterThan(0);
    const createdIds = h.__timers().created.map(function (t) { return t.id; });
    const clearedBefore = h.__timers().cleared.length;
    h.hideControls();
    expect(h.__timers().cleared.length).toBe(clearedBefore + 1);
    expect(h.__timers().cleared).toContain(createdIds[createdIds.length - 1]);
    expect(h.__state().followTimer).toBeNull();
    expect(h.__state().followTimerGen).toBe(0);
  });

  it('D4 窗口关闭后主窗口上的 5 个跟随监听器必须被解绑（连续 create/hide 后监听器数量不增长）', () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow();
    const events = ['move', 'resize', 'maximize', 'unmaximize', 'restore'];
    for (let round = 0; round < 3; round++) {
      h.createControlsWindow(main);
      for (let i = 0; i < events.length; i++) {
        expect(main.listenerCount(events[i])).toBe(1);
      }
      h.hideControls();
      for (let i = 0; i < events.length; i++) {
        expect(main.listenerCount(events[i])).toBe(0);
      }
    }
  });

  it('D5 旧代次的状态推送不得打到新窗口；进程级 ipcMain.handle 未被 removeHandler', () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow();
    const w1 = h.createControlsWindow(main);
    const gen1 = h.__state().currentControlsGen;
    h.hideControls();
    const w2 = h.createControlsWindow(main);
    const gen2 = h.__state().currentControlsGen;
    expect(gen2).toBeGreaterThan(gen1);
    // 旧代次推送 → 丢弃
    h.pushState('RECORDING', 12, gen1);
    expect(h.__countSends(w2)).toBe(0);
    // 当前代次推送 → 正常送达
    h.pushState('RECORDING', 12);
    expect(h.__countSends(w2)).toBe(1);
    // 进程级 IPC 处理器不得被移除（移除会打断新窗口与主窗口的录制转发）
    expect(CONTROLS_SRC).not.toContain('removeHandler');
  });

  it('D6 资源释放幂等：重复关闭不产生二次副作用', () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow();
    const w1 = h.createControlsWindow(main);
    const gen = h.__state().currentControlsGen;
    const r1 = h.releaseControlsResources(w1, gen);
    expect(r1.released).toBe(true);
    expect(r1.reason).toBe('released');
    const clearedAfter = h.__timers().cleared.length;
    const r2 = h.releaseControlsResources(w1, gen);
    expect(r2.released).toBe(false);
    expect(r2.reason).toBe('already-released');
    expect(h.__timers().cleared.length).toBe(clearedAfter);
    // hideControls 再次触发释放也不产生二次副作用
    h.hideControls();
    expect(h.__timers().cleared.length).toBe(clearedAfter);
  });

  it('D7 清理失败保留残留并记录状态，不得伪装成功', () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow({ throwOnRemove: true });
    const w1 = h.createControlsWindow(main);
    const gen = h.__state().currentControlsGen;
    const warnsBefore = h.__loggerCalls.warn.length;
    const r = h.releaseControlsResources(w1, gen);
    expect(r.released).toBe(false);
    expect(r.reason).toBe('release-incomplete');
    expect(r.errors.length).toBeGreaterThan(0);
    expect(r.listenersDetached).toBe(false);
    expect(h.__loggerCalls.warn.length).toBeGreaterThan(warnsBefore);
    expect(h.__loggerCalls.warn[h.__loggerCalls.warn.length - 1][0]).toContain('资源释放存在残留');
  });

  it('D8 辅助窗口所承载 attempt 未终态时，关闭请求不得导致强制销毁', () => {
    // attempt 仲裁链内不存在任何强制关闭窗口 / 销毁窗口的路径
    expect(NAV_FUNCTIONS).not.toMatch(/\.close\(|\.destroy\(/);
    // 控制条关闭走的是 close() 请求，不是 destroy()
    expect(CONTROLS_SRC).not.toContain('destroy(');
  });

  it('D9 重建窗口使用新 gen；旧代次的全部回调（closed / then / catch / timer）全部失效', async () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow();
    const w1 = h.createControlsWindow(main);
    const gen1 = h.__state().currentControlsGen;
    const d1 = w1.__deferred;
    const timer1 = h.__timers().created[h.__timers().created.length - 1];
    h.hideControls();
    const w2 = h.createControlsWindow(main);
    const gen2 = h.__state().currentControlsGen;
    const timer2 = h.__timers().created[h.__timers().created.length - 1];
    expect(gen2).toBeGreaterThan(gen1);

    // 旧代次的 closed 失效
    h.__fireClosed(w1);
    expect(h.__state().controlsWin).toBe(w2);

    // 旧代次的 then 失效
    d1.resolve();
    await flushAsync();
    expect(w1.calls.indexOf('show')).toBe(-1);
    expect(h.__countSends(w2)).toBe(0);

    // 旧代次的 timer 失效：触发旧回调不得清掉新代次的定时器
    const clearedBefore = h.__timers().cleared.length;
    timer1.fn();
    expect(h.__state().followTimer).not.toBeNull();
    expect(h.__timers().cleared.length).toBe(clearedBefore);
    expect(h.__timers().cleared).not.toContain(timer2.id);

    // 旧代次的 catch 失效：只记日志，不得影响当前代次
    const h2 = loadControlsSandbox();
    const main2 = h2.__makeMainWindow();
    const v1 = h2.createControlsWindow(main2);
    const dv1 = v1.__deferred;
    h2.hideControls();
    const v2 = h2.createControlsWindow(main2);
    const warnsBefore = h2.__loggerCalls.warn.length;
    dv1.reject(new Error('mock: stale load failed'));
    await flushAsync();
    expect(h2.__loggerCalls.warn.length).toBeGreaterThan(warnsBefore);
    expect(h2.__loggerCalls.warn[h2.__loggerCalls.warn.length - 1][0]).toContain('过期');
    expect(h2.__state().controlsWin).toBe(v2);
  });
});

describe('R7 · T-2 / T-3 · D7b / D7c 资源释放断言（修订版）', () => {
  it('D7b 第 4 次 removeListener（unmaximize）抛错：前三项已解绑、后两项未尝试、timer 已清理、引用与代次保留、可重试', () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow({ throwOnRemoveAt: 4 });
    const w1 = h.createControlsWindow(main);
    const gen = h.__state().currentControlsGen;
    const warnsBefore = h.__loggerCalls.warn.length;
    const r = h.releaseControlsResources(w1, gen);

    // D7b.1 前三个监听器（move / resize / maximize）已解绑
    expect(main.removed).toContain('move');
    expect(main.removed).toContain('resize');
    expect(main.removed).toContain('maximize');
    expect(main.listenerCount('move')).toBe(0);
    expect(main.listenerCount('resize')).toBe(0);
    expect(main.listenerCount('maximize')).toBe(0);
    // D7b.2 第四个（unmaximize）抛错，第五个（restore）未尝试
    expect(main.removed).not.toContain('unmaximize');
    expect(main.removed).not.toContain('restore');
    expect(main.removeCalls.length).toBe(4);
    // D7b.3 / D7b.4
    expect(r.released).toBe(false);
    expect(r.reason).toBe('release-incomplete');
    // D7b.5
    expect(r.errors).toContain('detach-follow-listeners-failed');
    // D7b.6
    expect(r.listenersDetached).toBe(false);
    // D7b.7 timer 已清理
    expect(r.timerCleared).toBe(true);
    // D7b.8 / D7b.9
    expect(h.__state().followTimer).toBeNull();
    expect(h.__state().followTimerGen).toBe(0);
    // D7b.10 / D7b.11 引用与代次保留（供重试）
    expect(h.__state().attachedMainWindow).toBe(main);
    expect(h.__state().attachedMainWindowGen).toBe(gen);
    // D7b.12 未登记 → 可重试
    expect(h.__state().releasedControlsGens.has(gen)).toBe(false);
    // D7b.13 步骤 3 独立执行，不被步骤 2 失败阻断
    expect(r.referenceCleared).toBe(true);
    // 残留如实记录
    expect(h.__loggerCalls.warn.length).toBeGreaterThan(warnsBefore);
    expect(h.__loggerCalls.warn[h.__loggerCalls.warn.length - 1][0]).toContain('资源释放存在残留');
  });

  it('D7c 同一 gen 重试：最终全部解绑、timerCleared 为 false（幂等）、代次登记', () => {
    const h = loadControlsSandbox();
    const main = h.__makeMainWindow({ throwOnRemoveAt: 4 });
    const w1 = h.createControlsWindow(main);
    const gen = h.__state().currentControlsGen;
    const r1 = h.releaseControlsResources(w1, gen);
    expect(r1.released).toBe(false);

    const r2 = h.releaseControlsResources(w1, gen);
    // D7c.1 / D7c.2
    expect(r2.released).toBe(true);
    expect(r2.reason).toBe('released');
    // D7c.3 五个监听器最终全部解绑
    expect(main.removed).toContain('move');
    expect(main.removed).toContain('resize');
    expect(main.removed).toContain('maximize');
    expect(main.removed).toContain('unmaximize');
    expect(main.removed).toContain('restore');
    // D7c.4
    expect(r2.listenersDetached).toBe(true);
    // D7c.5 timer 已在第一次清理 → 本次不重复报告
    expect(r2.timerCleared).toBe(false);
    // D7c.6
    expect(h.__state().attachedMainWindow).toBeNull();
    expect(h.__state().attachedMainWindowGen).toBe(0);
    // D7c.7
    expect(h.__state().releasedControlsGens.has(gen)).toBe(true);
  });
});

describe('R7 · T-3b · D7c.8′ 旧代次清理不影响新代次资源（独立代次隔离）', () => {
  it('D7c.8′ 八步场景：旧代次残留如实保留（U-9 临时行为基线），新代次资源完好且可正常释放', () => {
    const EVENTS = ['move', 'resize', 'maximize', 'unmaximize', 'restore'];
    const h = loadControlsSandbox();

    // ---- 步 1：旧代次建立 ----
    const wOld = h.__makeMainWindow({ throwOnRemoveAt: 4 });
    const cOld = h.createControlsWindow(wOld);
    const gOld = h.__state().currentControlsGen;
    expect(h.__state().attachedMainWindow).toBe(wOld);
    expect(h.__state().attachedMainWindowGen).toBe(gOld);
    expect(h.__state().followTimerGen).toBe(gOld);
    for (let i = 0; i < EVENTS.length; i++) {
      expect(wOld.listenerCount(EVENTS[i])).toBe(1);
    }

    // ---- 步 2：旧代次第一次清理（解绑失败）----
    const warnsBefore = h.__loggerCalls.warn.length;
    const r1 = h.releaseControlsResources(cOld, gOld);
    // D7c.8.1′
    expect(r1.released).toBe(false);
    expect(r1.reason).toBe('release-incomplete');
    expect(r1.errors).toContain('detach-follow-listeners-failed');
    expect(r1.listenersDetached).toBe(false);
    expect(h.__loggerCalls.warn.length).toBeGreaterThan(warnsBefore);
    expect(h.__loggerCalls.warn[h.__loggerCalls.warn.length - 1][0]).toContain('资源释放存在残留（不伪装成功）');
    // D7c.8.2′
    expect(h.__state().releasedControlsGens.has(gOld)).toBe(false);
    expect(wOld.listenerCount('unmaximize')).toBe(1);
    expect(wOld.listenerCount('restore')).toBe(1);
    const oldRemoveCallsAfterStep2 = wOld.removeCalls.length;

    // ---- 步 3：新代次建立 ----
    const wNew = h.__makeMainWindow();
    const cNew = h.createControlsWindow(wNew);
    const gNew = h.__state().currentControlsGen;
    // D7c.8.3′
    expect(gNew).not.toBe(gOld);
    expect(h.__state().attachedMainWindow).toBe(wNew);
    expect(h.__state().attachedMainWindowGen).toBe(gNew);
    expect(h.__state().followTimerGen).toBe(gNew);
    for (let i = 0; i < EVENTS.length; i++) {
      expect(wNew.listenerCount(EVENTS[i])).toBe(1);
    }

    // ---- 步 4：旧代次重试清理 ----
    const r2 = h.releaseControlsResources(cOld, gOld);
    // D7c.8.4′（U-9 未修复期间的临时行为基线）
    expect(wOld.removeCalls.length).toBe(oldRemoveCallsAfterStep2);
    // D7c.8.5′（U-9 未修复期间的临时行为基线）
    expect(r2.released).toBe(true);
    expect(r2.listenersDetached).toBe(false);
    expect(r2.errors.length).toBe(0);
    expect(wOld.listenerCount('unmaximize')).toBeGreaterThan(0);
    expect(wOld.listenerCount('restore')).toBeGreaterThan(0);

    // ---- 步 5：新代次五个监听器完好 ----
    // D7c.8.6′
    for (let i = 0; i < EVENTS.length; i++) {
      expect(wNew.listenerCount(EVENTS[i])).toBe(1);
    }
    expect(wNew.removeCalls.length).toBe(0);
    expect(h.__state().attachedMainWindow).toBe(wNew);

    // ---- 步 6：新代次 timer 未被清除 ----
    // D7c.8.7′
    expect(r2.timerCleared).toBe(false);
    expect(h.__state().followTimer).not.toBeNull();
    expect(h.__state().followTimerGen).toBe(gNew);

    // ---- 步 7：代次 key 互不相同 ----
    expect(gOld).not.toBe(gNew);
    expect(h.__state().releasedControlsGens.has(gOld)).toBe(true);
    expect(h.__state().releasedControlsGens.has(gNew)).toBe(false);

    // ---- 步 8：旧代次残留不阻断新代次生命周期 ----
    // D7c.8.8′
    const r3 = h.releaseControlsResources(cNew, gNew);
    expect(r3.released).toBe(true);
    expect(r3.listenersDetached).toBe(true);
    for (let i = 0; i < EVENTS.length; i++) {
      expect(wNew.listenerCount(EVENTS[i])).toBe(0);
    }
  });
});

// ---------- R7 导航 scope 沙箱窗口（只控制事件到达顺序，E-3） ----------
function makeNavFakeWindow() {
  const handlers = {};
  return {
    handlers: handlers,
    webContents: {
      on: function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return this; }
    },
    fire: function (ev, payload) {
      const list = handlers[ev] || [];
      for (let i = 0; i < list.length; i++) list[i](payload);
    }
  };
}

describe('R7 · T-4 / T-5 / T-6 · navigationScope 严格等值判定', () => {
  it('N-1 main-initial-only：第二次主框架导航只作 superseded 证据，锚点不替换', () => {
    const nav = loadNavSandbox();
    const win = makeNavFakeWindow();
    const a = nav.startNavAttempt(win, 'file:///index.html', undefined, 'main-initial-only');
    nav.attachNavEvidenceListeners(win);

    // N-1.1（前置）：锚点即原 attempt
    expect(nav.currentNavAttempt(win)).toBe(a);
    const genBefore = a.gen;
    const attemptIdBefore = a.attemptId;

    // 事件 1：did-start-navigation(initial)
    win.fire('did-start-navigation', { url: 'file:///index.html', isSameDocument: false, isMainFrame: true });
    expect(a.terminal).toBeNull();
    expect(a.evidence.mainFrameNavCount).toBe(1);

    // 事件 2：did-start-navigation(second-main-frame)
    win.fire('did-start-navigation', { url: 'file:///second', isSameDocument: false, isMainFrame: true });

    // N-1.1 锚点引用恒等于原 attempt
    expect(nav.currentNavAttempt(win)).toBe(a);
    // N-1.2 gen / attemptId 不变
    expect(a.gen).toBe(genBefore);
    expect(a.attemptId).toBe(attemptIdBefore);
    expect(a.attemptId).toBe('nav-' + genBefore);
    // N-1.3
    expect(a.terminal).toBe('superseded');
    // N-1.4 由 N-1.1 蕴含：没有新 attempt 取代锚点
    // N-1.5
    expect(a.evidence.mainFrameNavCount).toBe(2);
    // N-1.6
    expect(a.evidence.started).toBe(true);
    expect(a.evidence.secondMainFrame).toBe(true);
  });

  it('N-1b 终态成立后到达的迟到导航证据：不改写终态、不改写计数，只进 diag', () => {
    const nav = loadNavSandbox();
    const win = makeNavFakeWindow();
    const a = nav.startNavAttempt(win, 'file:///index.html', undefined, 'main-initial-only');
    nav.attachNavEvidenceListeners(win);

    win.fire('did-start-navigation', { url: 'file:///index.html', isSameDocument: false, isMainFrame: true });
    win.fire('did-start-navigation', { url: 'file:///second', isSameDocument: false, isMainFrame: true });
    expect(a.terminal).toBe('superseded');
    expect(a.evidence.mainFrameNavCount).toBe(2);

    const diagBefore = a.diag.length;
    win.fire('did-start-navigation', { url: 'file:///third', isSameDocument: false, isMainFrame: true });

    expect(a.terminal).toBe('superseded');
    expect(a.evidence.mainFrameNavCount).toBe(2);
    expect(a.diag.length).toBeGreaterThan(diagBefore);
    expect(nav.currentNavAttempt(win)).toBe(a);
  });

  it('N-2 window-local（picker）保持既有行为：锚点被替换，新 attempt scope 为 window-local', () => {
    const nav = loadNavSandbox();
    const win = makeNavFakeWindow();
    const a = nav.startNavAttempt(win, 'file:///capture-picker.html', undefined, 'window-local');
    nav.attachNavEvidenceListeners(win);

    win.fire('did-start-navigation', { url: 'file:///capture-picker.html', isSameDocument: false, isMainFrame: true });
    win.fire('did-start-navigation', { url: 'file:///second', isSameDocument: false, isMainFrame: true });

    expect(a.terminal).toBe('superseded');
    const cur = nav.currentNavAttempt(win);
    expect(cur).not.toBe(a);
    expect(cur.navigationScope).toBe('window-local');
  });
});

describe('R7 · R-7 · Promise settle 后的矛盾证据重评估', () => {
  it('R-7 矛盾证据先到 → 首次 barrier-not-satisfied（非终态）→ Promise settle 后再评估 → 最终 conflict', () => {
    const nav = loadNavSandbox();
    const a = nav.createNavAttempt({ gen: nav.nextNavGeneration(), owner: { id: 'R7' }, url: 'file:///x' });

    // 矛盾证据：成功事件与失败事件并存（Promise 尚未 settle）
    const r1 = nav.settleNavAttempt(a, { kind: 'did-finish-load' });
    expect(r1.changed).toBe(false);
    expect(r1.reason).toBe('barrier-not-satisfied');
    const r2 = nav.settleNavAttempt(a, { kind: 'did-fail-load', errorCode: -105, isMainFrame: true });
    expect(r2.changed).toBe(false);
    expect(r2.reason).toBe('barrier-not-satisfied');
    // 首次评估不产生终态
    expect(a.terminal).toBeNull();
    expect(nav.isTerminalAttempt(a)).toBe(false);

    // Promise settle → 再次评估 → 完成屏障已满足 → 矛盾检测成立
    const r3 = nav.settleNavAttempt(a, { kind: 'promise-reject', error: 'mock: reject' });
    expect(r3.changed).toBe(true);
    expect(r3.to).toBe('conflict');
    expect(r3.reason).toBe('contradictory-evidence');
    expect(a.terminal).toBe('conflict');
    // 最终终态不得被归类为 barrier-not-satisfied
    expect(a.terminal).not.toBe('barrier-not-satisfied');
  });
});

