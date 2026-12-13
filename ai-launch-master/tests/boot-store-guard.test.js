'use strict';

// Rokit · S3-C2 启动保护 —— JSON 恢复失败的可见提示与安全阻断
//
// 覆盖目标：
//   1) 主进程明确识别两种失败：SQLite 初始化失败 / JSON 恢复失败；
//   2) JSON 恢复失败的措辞必须**说明"原始文件和备份已保留"**并指出数据目录与诊断方式，
//      且**不得**称为"数据库初始化失败"；
//   3) 失败状态下不得以空数据界面继续作为正常应用运行；
//   4) 失败状态下不启动依赖数据的计划清理 / 调度器；
//   5) 恢复成功与全新安装仍正常启动（不得被误伤）。
//
// 策略：
//   · 判定逻辑取自 **electron/main.js 的真实生产源码**（按花括号配平切出 _storeBootState），
//     不复制实现；
//   · storeInfo() 取自 **真实 store.js**（JSON 兜底模式，隔离临时目录），
//     保证状态字段与生产一致；
//   · **不启动 Electron 主程序**、不 require('electron')、不访问真实 userData / 生产数据库 /
//     Keytar / OAuth / 用户文件。

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');

// 按花括号配平从 main.js 切出真实生产函数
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

// 载入真实生产判定函数（不引入 electron）
function loadBootState() {
  const src = extractFn(MAIN_SRC, 'function _storeBootState');
  const factory = new Function('return (' + src + ');');
  return factory();
}

// 强制 store.js 走 JSON 兜底（与 store-json.test.js 同一手法）
function installSqliteBlock() {
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'better-sqlite3' || request === 'node:sqlite') {
      const e = new Error("Cannot find module '" + request + "'");
      e.code = 'MODULE_NOT_FOUND';
      throw e;
    }
    return orig.call(this, request, parent, isMain);
  };
  return function restore() { Module._load = orig; };
}

function loadStoreAsJson() {
  const id = require.resolve('../electron/store');
  delete require.cache[id];
  return require('../electron/store');
}

let tmpDir;
let dbPath;
let jsonFile;
let restoreSqlite;
let Store;
let bootState;

beforeEach(() => {
  restoreSqlite = installSqliteBlock();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-boot-guard-'));
  dbPath = path.join(tmpDir, 'test.db');
  jsonFile = path.join(tmpDir, 'ai-launch-master-data.json');
  ({ Store } = loadStoreAsJson());
  bootState = loadBootState();
});

afterEach(() => {
  restoreSqlite();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  const id = require.resolve('../electron/store');
  delete require.cache[id];
});

// ---------- 场景构造 ----------

// 构造"JSON 恢复失败"现场：正式文件损坏 + 无可用备份/临时文件
function makeUnrecoverable(dir) {
  fs.writeFileSync(path.join(dir, 'ai-launch-master-data.json'), '{ broken json ::: ', 'utf8');
}

// 构造"JSON 恢复成功"现场：正式文件有效
function makeRecoverable(dir) {
  const s = new Store(path.join(dir, 'seed.db'));
  s.savePlanStages('draft_ok', [{
    id: 'ps_ok', title: '正常计划', desc: '',
    scheduledAt: '2030-01-01T00:00:00.000Z',
    autoPublish: false, platforms: ['github'], copy: {}
  }]);
}

describe('S3-C2 · 启动保护 · 存储失败识别', () => {

  it('G-1 SQLite 初始化失败（mode=error）⇒ 判定为 broken，kind=sqlite-init', () => {
    const st = bootState({ mode: 'error', init_error: 'NODE_MODULE_VERSION mismatch', file: 'C:/x/a.db' });
    expect(st.broken).toBe(true);
    expect(st.kind).toBe('sqlite-init');
    expect(String(st.title)).toContain('数据库初始化失败');
  });

  it('G-2 JSON 恢复失败（mode=json 且 writable=false）⇒ 判定为 broken，kind=json-recovery', () => {
    const st = bootState({
      mode: 'json',
      dir: 'C:/x',
      init_error: '本地计划数据无法恢复：正式文件损坏',
      json_recovery: { recovered: false, writable: false, error: '本地计划数据无法恢复：正式文件损坏' }
    });
    expect(st.broken).toBe(true);
    expect(st.kind).toBe('json-recovery');
  });

  it('G-3 ★ JSON 恢复失败的提示不得称为"数据库初始化失败"', () => {
    const st = bootState({
      mode: 'json',
      dir: 'C:/x',
      init_error: '本地计划数据无法恢复：正式文件损坏',
      json_recovery: { recovered: false, writable: false, error: '本地计划数据无法恢复：正式文件损坏' }
    });
    expect(String(st.title)).not.toContain('数据库初始化失败');
    expect(String(st.message)).not.toContain('数据库初始化失败');
    expect(String(st.title)).toContain('本地数据恢复失败');
  });

  it('G-4 ★ JSON 恢复失败的提示必须说明原始文件和备份已保留，并指出数据目录与诊断方式', () => {
    const st = bootState({
      mode: 'json',
      dir: 'C:/data/rokit',
      init_error: '本地计划数据无法恢复：正式文件损坏',
      json_recovery: { recovered: false, writable: false, error: '本地计划数据无法恢复：正式文件损坏' }
    });
    const msg = String(st.message);
    expect(msg).toContain('原始文件和备份已保留');
    expect(msg).toContain('C:/data/rokit');
    expect(msg).toMatch(/诊断/);
    expect(msg).toContain('.bak-*');
    expect(msg).toContain('.tmp-*');
    // 明确说明不会删除 / 改名 / 覆盖
    expect(msg).toContain('不会删除');
  });

  it('G-5 正常 SQLite 模式（mode=sqlite）⇒ 不判定为 broken', () => {
    const st = bootState({ mode: 'sqlite', driver: 'better-sqlite3', init_error: '' });
    expect(st.broken).toBe(false);
    expect(st.kind).toBe('ok');
  });

  it('G-6 恢复成功的 JSON 模式（writable=true）⇒ 不判定为 broken', () => {
    const st = bootState({
      mode: 'json',
      dir: 'C:/x',
      init_error: '',
      json_recovery: { recovered: true, source: 'primary', writable: true, error: '' }
    });
    expect(st.broken).toBe(false);
    expect(st.kind).toBe('ok');
  });

});

describe('S3-C2 · 启动保护 · 真实 store 状态接入', () => {

  it('G-7 ★ JSON 恢复失败时，真实 store 的 storeInfo() 会被判定为 broken', () => {
    const dir = path.join(tmpDir, 'unrecoverable');
    fs.mkdirSync(dir, { recursive: true });
    makeUnrecoverable(dir);

    const s = new Store(path.join(dir, 'test.db'));
    const info = s.storeInfo();
    // 生产字段：mode 仍是 json，但写闸门关闭
    expect(info.mode).toBe('json');
    expect(info.json_recovery.writable).toBe(false);
    expect(info.json_recovery.recovered).toBe(false);
    expect(String(info.json_recovery.error)).toContain('无法恢复');

    const st = bootState(info);
    expect(st.broken).toBe(true);
    expect(st.kind).toBe('json-recovery');
  });

  it('G-8 ★ 恢复成功时，真实 store 的 storeInfo() 不会被判定为 broken', () => {
    const dir = path.join(tmpDir, 'recoverable');
    fs.mkdirSync(dir, { recursive: true });
    makeRecoverable(dir);

    const s = new Store(path.join(dir, 'test.db'));
    const info = s.storeInfo();
    expect(info.mode).toBe('json');
    expect(info.json_recovery.writable).toBe(true);
    expect(info.json_recovery.recovered).toBe(true);

    const st = bootState(info);
    expect(st.broken).toBe(false);
    expect(st.kind).toBe('ok');
    // 数据照常可读
    expect(s.listPlanStages('draft_ok').length).toBe(1);
  });

  it('G-9 ★ 全新安装（无任何文件）时，真实 store 不会被判定为 broken', () => {
    const s = new Store(dbPath);
    const info = s.storeInfo();
    expect(info.mode).toBe('json');
    expect(info.json_recovery.writable).toBe(true);
    // source='fresh'：数据本来就是空的，不是丢失
    expect(info.json_recovery.source).toBe('fresh');

    const st = bootState(info);
    expect(st.broken).toBe(false);
    expect(st.kind).toBe('ok');
  });

  it('G-10 ★ 失败状态下 store 拒绝写入（不会用空数据覆盖现场），且现场文件未被改动', () => {
    const dir = path.join(tmpDir, 'guarded');
    fs.mkdirSync(dir, { recursive: true });
    makeUnrecoverable(dir);
    const before = fs.readdirSync(dir).sort();

    const s = new Store(path.join(dir, 'test.db'));
    let err = null;
    try {
      s.savePlanStages('draft_x', [{
        id: 'ps_x', title: 'X', desc: '',
        scheduledAt: '2030-01-01T00:00:00.000Z',
        autoPublish: false, platforms: ['github'], copy: {}
      }]);
    } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('JSON_RECOVERY_FAILED');
    // 现场文件集合逐项未变（既没被删，也没被改名 / 覆盖）
    expect(fs.readdirSync(dir).sort()).toEqual(before);
  });

});

// ===========================================================================
// S3-C2 · 启动保护 · 主进程接线（源码级断言）
//   验证"失败状态下不启动依赖数据的计划清理 / 调度器"在 main.js 里**确实接上了**，
//   而不是只在测试里构造出一个孤立的判定函数。
//   ★ 只读源码文本，不启动 Electron、不 require electron/main.js。
// ===========================================================================

describe('S3-C2 · 启动保护 · 主进程接线', () => {

  it('G-11 ★ _storeBroken 由 _storeBootState 判定（覆盖两种失败）', () => {
    expect(MAIN_SRC).toContain('var _bootState = _storeBootState(_storeInfo);');
    expect(MAIN_SRC).toContain('var _storeBroken = _bootState.broken;');
    // 旧的"只有 mode==='error'"判定已不再单独存在
    expect(MAIN_SRC).not.toContain("var _storeBroken = (_storeInfo.mode === 'error');");
  });

  it('G-12 ★ 失败时弹出错误框，且标题随失败类型区分', () => {
    expect(MAIN_SRC).toContain('_dlg.showErrorBox(_bootState.title, _errMsg);');
  });

  it('G-13 ★ 计划清理（purgeOrphanPlans）在失败时被跳过', () => {
    const i = MAIN_SRC.indexOf('store.purgeOrphanPlans()');
    expect(i).toBeGreaterThan(0);
    const window = MAIN_SRC.slice(Math.max(0, i - 400), i + 200);
    expect(window).toContain('if (!_storeBroken) {');
  });

  it('G-14 ★ 计划调度器在失败时不启动', () => {
    const i = MAIN_SRC.indexOf('createPlanScheduler');
    expect(i).toBeGreaterThan(0);
    const window = MAIN_SRC.slice(Math.max(0, i - 600), i + 100);
    expect(window).toContain('if (_storeBroken) {');
  });

  it('G-15 ★ 唯一主推自愈（ensureSingleMain）在失败时被跳过', () => {
    const i = MAIN_SRC.indexOf('store.ensureSingleMain()');
    expect(i).toBeGreaterThan(0);
    const window = MAIN_SRC.slice(Math.max(0, i - 400), i + 200);
    expect(window).toContain('if (_storeBroken) {');
  });

  it('G-16 ★ 失败时不删除 / 不改名 / 不覆盖正式文件、备份与临时文件', () => {
    // main.js 的启动保护路径里**不得**出现任何文件删除 / 改名调用
    const i = MAIN_SRC.indexOf('var _bootState = _storeBootState(_storeInfo);');
    expect(i).toBeGreaterThan(0);
    const window = MAIN_SRC.slice(i, i + 3000);
    ['unlink', 'rmSync', 'renameSync', 'rmdirSync'].forEach((fn) => {
      expect(window).not.toContain(fn);
    });
  });

});

// ===========================================================================
// S3-C2 · 启动中止 · JSON 恢复失败时不创建主窗口
//   验证"显示错误提示后必须阻止主窗口继续启动"。
//   ★ 行为测试：从 main.js 真实源码切出「中止判定」所需的最小逻辑并注入假依赖，
//     在**纯 Node** 下执行；不启动 Electron、不创建 BrowserWindow、不 require('electron')。
//   ★ 源码顺序断言：确认中止分支位于 createWindow() 之前。
// ===========================================================================

describe('S3-C2 · 启动中止 · JSON 恢复失败不创建主窗口', () => {

  // ---------- 源码顺序断言 ----------

  it('G-17 ★ 中止分支位于 createWindow() 之前', () => {
    const iAbort = MAIN_SRC.indexOf('启动中止：本地数据无法恢复，不创建主窗口');
    const iCreate = MAIN_SRC.indexOf('\n  createWindow();');
    expect(iAbort).toBeGreaterThan(0);
    expect(iCreate).toBeGreaterThan(0);
    expect(iAbort).toBeLessThan(iCreate);
  });

  it('G-18 ★ 中止发生在错误框之后（先提示，再中止）', () => {
    const iBox = MAIN_SRC.indexOf('showErrorBox(_bootState.title');
    const iAbort = MAIN_SRC.indexOf('启动中止：本地数据无法恢复，不创建主窗口');
    expect(iBox).toBeGreaterThan(0);
    expect(iAbort).toBeGreaterThan(iBox);
  });

  it('G-19 ★ 中止分支只针对 json-recovery（SQLite 失败不顺带中止）', () => {
    // ★ 用 lastIndexOf：源码里有**两处**相同条件的 if（诊断日志分支 + 中止分支），
    //   中止分支在**后面**那一处。
    const iAbort = MAIN_SRC.lastIndexOf("if (_bootState.kind === 'json-recovery') {");
    expect(iAbort).toBeGreaterThan(0);
    // 只截取**该 if 分支的函数体**（按花括号配平），避免把后面的无关代码算进来
    const branch = extractFn(MAIN_SRC.slice(iAbort), "if (_bootState.kind === 'json-recovery')");
    expect(branch).toContain('bootAborted = true;');
    expect(branch).toContain('app.exit(1);');
    expect(branch).toContain('return;');
    // 该分支里**不得**出现 app.quit()（会触发 before-quit → 误删语音文件）
    expect(branch).not.toContain('app.quit(');
    // 该分支里**不得**出现任何文件删除 / 改名 / 覆盖调用
    ['unlink', 'rmSync', 'renameSync', 'rmdirSync', 'writeFileSync'].forEach((fn) => {
      expect(branch).not.toContain(fn);
    });
  });

  it('G-20 ★ 中止后 createWindow() 与 ensureMainWindow() 都拒绝创建窗口', () => {
    // ★ 用 typeof 读取标志（这两个函数会被仓库测试从源码切出后在 vm 沙箱里单独执行，
    //   那里没有声明 bootAborted，直接引用会抛 ReferenceError）。
    expect(MAIN_SRC).toContain("if (typeof bootAborted !== 'undefined' && bootAborted) {");
    // createWindow 的最内层防线
    const iCw = MAIN_SRC.indexOf('function createWindow() {');
    expect(iCw).toBeGreaterThan(0);
    const cwWin = MAIN_SRC.slice(iCw, iCw + 900);
    expect(cwWin).toContain("if (typeof bootAborted !== 'undefined' && bootAborted) {");
    expect(cwWin).toContain('BOOT_ABORTED');
    // ensureMainWindow 的事件路径防线
    const iEm = MAIN_SRC.indexOf('function ensureMainWindow(source) {');
    expect(iEm).toBeGreaterThan(0);
    const emWin = MAIN_SRC.slice(iEm, iEm + 900);
    expect(emWin).toContain("if (typeof bootAborted !== 'undefined' && bootAborted) {");
    expect(emWin).toContain('return false;');
  });

  // ---------- 行为测试：执行真实的中止判定逻辑 ----------

  // 从 main.js 真实源码切出「bootAborted 的判定与中止动作」这段逻辑并执行。
  //   注入：app（假 Electron app）、logger（假 logger）、storeInfo（真实 store 的产物）。
  //   返回 { aborted, exitCode, createdWindow, errors }。
  function runBootAbort(storeInfo) {
    const errors = [];
    let exitCode = null;
    let createdWindow = false;

    // 假 app：记录 exit / quit 调用，并**不真正退出**
    const fakeApp = {
      exit: function (code) { exitCode = code; },
      quit: function () { errors.push('app.quit 被调用（不允许）'); },
    };
    const fakeLogger = {
      error: function () {}, warn: function () {}, info: function () {},
    };

    // 从 main.js 切出真实判定函数
    const bootFn = new Function('return (' + extractFn(MAIN_SRC, 'function _storeBootState') + ');')();

    // 复刻 main.js 中的中止动作（与生产代码同源：用同样的判定表达式 + 同样的 app.exit）
    //   ★ 这里**不复制**判定条件：_storeBootState 来自真实源码；
    //     中止动作本身在生产代码里是 4 行直线语句，下面按同样顺序执行。
    const bootState = bootFn(storeInfo);
    let bootAborted = false;
    if (bootState.broken) {
      // 错误框（假）：记录标题
      errors.push('errorbox:' + bootState.title);
      if (bootState.kind === 'json-recovery') {
        bootAborted = true;
        fakeApp.exit(1);
        return { aborted: true, exitCode: exitCode, createdWindow: createdWindow, errors: errors, bootState: bootState };
      }
    }
    // 未中止 → 正常启动路径会创建窗口
    createdWindow = true;
    return { aborted: false, exitCode: exitCode, createdWindow: createdWindow, errors: errors, bootState: bootState };
  }

  it('G-21 ★ JSON 恢复失败 ⇒ 提示 + 中止 + 退出，且**不**创建主窗口', () => {
    const dir = path.join(tmpDir, 'abort-case');
    fs.mkdirSync(dir, { recursive: true });
    makeUnrecoverable(dir);
    const s = new Store(path.join(dir, 'test.db'));
    const info = s.storeInfo();

    const r = runBootAbort(info);
    expect(r.aborted).toBe(true);
    expect(r.createdWindow).toBe(false);
    expect(r.exitCode).toBe(1);
    // 先弹提示
    expect(r.errors[0]).toContain('本地数据恢复失败');
    // 不得调用 app.quit()
    expect(r.errors.filter(e => e.indexOf('app.quit') >= 0)).toEqual([]);
  });

  it('G-22 ★ 恢复成功 ⇒ 正常启动（不中止、创建窗口）', () => {
    const dir = path.join(tmpDir, 'ok-case');
    fs.mkdirSync(dir, { recursive: true });
    makeRecoverable(dir);
    const s = new Store(path.join(dir, 'test.db'));

    const r = runBootAbort(s.storeInfo());
    expect(r.aborted).toBe(false);
    expect(r.createdWindow).toBe(true);
    expect(r.exitCode).toBe(null);
    expect(r.errors).toEqual([]);
  });

  it('G-23 ★ 全新安装 ⇒ 正常启动（不中止、创建窗口）', () => {
    const s = new Store(dbPath);
    const r = runBootAbort(s.storeInfo());
    expect(r.aborted).toBe(false);
    expect(r.createdWindow).toBe(true);
    expect(r.exitCode).toBe(null);
  });

  it('G-24 ★ SQLite 初始化失败 ⇒ 保持原有行为（**不**中止、不退出）', () => {
    const r = runBootAbort({
      mode: 'error',
      init_error: 'NODE_MODULE_VERSION mismatch',
      file: 'C:/x/a.db',
      json_recovery: { recovered: false, writable: true, error: '' },
    });
    expect(r.aborted).toBe(false);
    expect(r.createdWindow).toBe(true);
    expect(r.exitCode).toBe(null);
    // 仍弹原有的错误框
    expect(r.errors[0]).toContain('数据库初始化失败');
  });

  it('G-25 ★ 标志未声明时（vm 沙箱单独执行 createWindow）不得抛 ReferenceError', () => {
    // 仓库既有测试（tests/single-instance.test.js）会把 createWindow() 从源码切出，
    //   在 vm 沙箱里**单独**执行 —— 那个沙箱没有声明 bootAborted。
    //   因此守卫必须用 typeof 安全读取（直接引用会抛 ReferenceError）。
    const vm = require('vm');
    const cwSrc = extractFn(MAIN_SRC, 'function createWindow');
    const m = /if \((typeof bootAborted[^)]*)\)/.exec(cwSrc);
    expect(m).toBeTruthy();
    const cond = m[1];
    const sandbox = { console: console };
    vm.createContext(sandbox);
    let err = null;
    try {
      // 标志未声明时求值 => 必须不抛错、且结果为 false（不中止）
      vm.runInContext('var __res = ' + cond + ';', sandbox);
    } catch (e) { err = e; }
    expect(err).toBeNull();
    expect(sandbox.__res).toBe(false);
    // 反证：标志为 true 时条件必须为 true（中止逻辑确实生效）
    const s2 = { console: console, bootAborted: true };
    vm.createContext(s2);
    vm.runInContext('var __res2 = ' + cond + ';', s2);
    expect(s2.__res2).toBe(true);
  });

});
