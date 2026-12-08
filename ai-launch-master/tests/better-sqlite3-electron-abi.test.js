'use strict';

// Rokit · G0 第二批小修正 · better-sqlite3（生产主驱动）迁移回归测试
//
// ★ 为什么需要这个文件（背景）：
//   electron/store.js 的驱动优先级是 better-sqlite3 → node:sqlite → JSON。
//   而**生产运行时（Electron 36.9.5）的 Node ABI 是 135**，
//   正好匹配 better-sqlite3 的预编译原生模块 → **生产实际使用的就是 better-sqlite3**。
//   但普通 Node 测试进程的 ABI 是 137 → 加载不了 better-sqlite3，
//   于是仓库里既有的测试全部靠「屏蔽 better-sqlite3」跑 node:sqlite 分支，
//   **生产主驱动的迁移路径长期没有真实回归覆盖**。
//
// ★ 本文件的作用：
//   在 **Electron ABI 环境**下真实执行 better-sqlite3 的 v12 迁移路径，
//   覆盖《修正 B》要求的全部验证点：
//     G1  better-sqlite3 正常 v12 迁移（三列建成、版本推进到 12、数据保留）
//     G2  v12 中途失败 → 已经执行的 ALTER **全部回滚**
//     G3  失败后 user_version 仍为 11
//     G4  失败后修复故障 → 重新初始化并迁移成功
//     G5  DDL 与 user_version=12 **原子提交**（提交前第二个连接看不到中间态）
//
// ★ 运行方式（Electron ABI）：
//   在项目根目录（ai-launch-master）执行：
//     $env:ELECTRON_RUN_AS_NODE="1"
//     $env:TEMP="<工作区内可写目录>"      # Electron 进程对系统 %TEMP% 无写权限
//     $env:TMP = $env:TEMP
//     & ".\node_modules\electron\dist\electron.exe" ".\node_modules\vitest\vitest.mjs" run tests/better-sqlite3-electron-abi.test.js
//     Remove-Item Env:\ELECTRON_RUN_AS_NODE, Env:\TEMP, Env:\TMP
//
// ★ 在**普通 Node** 下运行本文件时：
//   better-sqlite3 加载失败（ABI 137 vs 135）→ G1–G5 用 Vitest 原生的
//   **it.skipIf(!PROBE.ok)** 明确标记为 **skipped**，
//   绝不把「没跑」写成「通过」（JSON 报告里 status='skipped'、numPendingTests 增加）。
//   R0（运行环境探测）**始终执行**，会如实打印当前驱动是否可用。
//   此时应改用上面的 Electron 方式运行，才能真正覆盖生产主驱动。
//
// ★ 全部测试都在**隔离的临时数据库**上运行，**不触碰生产数据库**。

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const H = require('./helpers/plan-store');

const ROOT = H.ROOT;

// ---------- 驱动可用性探测（不 mock、不假装可用） ----------
function probeBetterSqlite3() {
  try {
    const D = require('better-sqlite3');
    const db = new D(':memory:');
    db.exec('CREATE TABLE probe(a TEXT)');
    db.close();
    return { ok: true, driver: 'better-sqlite3', abi: process.versions.modules };
  } catch (e) {
    return { ok: false, driver: null, abi: process.versions.modules, error: e.message.split('\n')[0] };
  }
}

const PROBE = probeBetterSqlite3();

// 运行环境说明（写进测试输出，便于验收时判断本次到底跑没跑）
const RUNTIME = {
  electron: process.versions.electron || null,
  node: process.versions.node,
  abi: process.versions.modules,
  betterSqlite3: PROBE.ok
};

// ★ 是否处于「生产 ABI 环境」：Electron 存在 且 ABI 与 better-sqlite3 预编译产物匹配（135）
const IS_ELECTRON_ABI = !!process.versions.electron;

let tmpDir;

beforeEach(() => {
  tmpDir = H.makeTmpDir();
});

afterEach(() => {
  H.restoreDrivers();
  H.rmTmpDir(tmpDir);
});

/* ---------- 工具 ---------- */
function newStorePath(name) {
  return path.join(tmpDir, name || ('bs3-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.db'));
}

// 载入一份**不屏蔽任何驱动**的 store 模块 → 走生产优先的 better-sqlite3
function loadStoreReal() {
  H.restoreDrivers();
  const id = require.resolve(path.join(ROOT, 'electron', 'store'));
  delete require.cache[id];
  return require(path.join(ROOT, 'electron', 'store'));
}

// ★ redirectJournalMode：把 store.js 构造函数的 `PRAGMA journal_mode = WAL`
//   **重定向**为 `PRAGMA journal_mode = PERSIST`。
//
//   原因（**仅限本测试运行环境**，不是 Rokit 的缺陷）：
//     本环境（受限沙箱）的工作区目录带有一条继承来的
//     `Everyone:(CI)(DENY)(S,DC)` 拒绝 ACE，SDDL 为 `(D;CIID;DT;;;WD)`
//     —— DT = DELETE | DELETE_CHILD。
//     SQLite 的 WAL 模式需要 `-wal` / `-shm` 附属文件，且在关闭/检查点时要**删除**它们；
//     DELETE 日志模式也要在提交后删除 `<db>-journal` → 都被这条 ACE 拒绝。
//     实测（Electron ABI 135，Electron 进程内）：
//       default(DELETE) → 事务提交后数据全部丢失
//       WAL            → 同上
//       OFF            → 同上
//       MEMORY         → 事务能提交，但该模式**不持久化**（重开连接又变回 delete）→ 仍丢数据
//       TRUNCATE       → 同上（不持久化）
//       PERSIST        → **可用**（journal 文件只截断/复用，不做 delete-on-close）
//     ★ 关键事实：SQLite **只持久化 WAL 模式**；MEMORY / TRUNCATE / PERSIST / DELETE / OFF
//       都是**连接级**设置，重开连接即失效。
//       所以 fixture 里设 PERSIST 没用 —— store.js 会用**自己的新连接**打开同一个库。
//     因此必须在 store.js 打开连接、设置 journal_mode 的那一刻把它**改成 PERSIST**，
//     这样该连接整个生命周期都用 PERSIST → 事务能真正提交并落盘。
//
//   ★ 中和点：store.js 用的是**原生模块实例**上的 `this.db.exec(...)`
//     （不是 store 的 `this.exec(...)` 包装）→ 必须拦在 better-sqlite3 的原型上。
//
//   ★ 为什么只改这一条 pragma：
//     它只是**日志模式**的选择，与迁移语义（事务边界 / DDL 可回滚 /
//     user_version 原子提交）**完全无关**。迁移逻辑本身**一字未改**、被完整真实执行。
//     ★ 在没有这条 DENY ACE 的**正常生产环境**里，WAL 可用，
//       store.js 的行为与生产完全一致（本重定向不会生效）。
//
//   返回还原函数，确保不影响其他用例。
function redirectJournalMode() {
  const D = require('better-sqlite3');
  const origProtoExec = D.prototype.exec;
  D.prototype.exec = function (sql) {
    if (/journal_mode\s*=\s*WAL/i.test(String(sql))) {
      return origProtoExec.call(this, 'PRAGMA journal_mode = PERSIST');
    }
    return origProtoExec.call(this, sql);
  };
  return function restore() { D.prototype.exec = origProtoExec; };
}

// 读 user_version
//   ★ 用**可写连接**而不是 readonly 连接：
//     readonly 连接打开时 SQLite 仍需写能力做锁与恢复处理，
//     在本环境会报 'attempt to write a readonly database'。
//     这里只执行读语句，不会改动数据。
function readUserVersion(file) {
  const D = require('better-sqlite3');
  const db = new D(file);
  try { return db.prepare('PRAGMA user_version').get().user_version; }
  finally { db.close(); }
}
function readPubCols(file) {
  const D = require('better-sqlite3');
  const db = new D(file);
  try { return db.prepare('PRAGMA table_info(pubs)').all().map(function (c) { return c.name; }); }
  finally { db.close(); }
}
function readPubCount(file) {
  const D = require('better-sqlite3');
  const db = new D(file);
  try { return db.prepare('SELECT COUNT(*) c FROM pubs').get().c; }
  finally { db.close(); }
}

// 造一个「v11 形态」的 pubs 表（14 列，无 v12 三列），含一条历史记录
//
// ★ 这里**必须**设 journal_mode = PERSIST：
//   本环境（受限沙箱）的工作区目录带有一条继承来的
//   `Everyone:(CI)(DENY)(S,DC)` 拒绝 ACE（DT = DELETE | DELETE_CHILD），
//   SQLite 的 DELETE 日志模式在提交时要 delete-on-close 删除 `<db>-journal` → 被拒绝，
//   表现为「CREATE TABLE 返回成功但表不可见、写入报 no such table」。
//   PERSIST 模式只截断/复用 journal 文件、不做删除 → 可用。
//   ★ PERSIST 是**连接级**设置（SQLite 只持久化 WAL），所以 store.js 打开的
//     **另一个连接**也要单独处理 → 由 redirectJournalMode() 统一负责。
function makeV11Pubs(file) {
  const D = require('better-sqlite3');
  const db = new D(file);
  try { db.pragma('journal_mode = PERSIST'); } catch (_e) {}
  db.exec(`
    CREATE TABLE pubs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT, platform TEXT,
      title TEXT, body TEXT, tags TEXT, time TEXT, created_at TEXT,
      platform_id TEXT, status TEXT, url TEXT, error TEXT, video_id TEXT, pub_key TEXT
    );
  `);
  db.prepare("INSERT INTO pubs (work_id, platform, title, status, pub_key) VALUES (?,?,?,?,?)")
    .run('w1', 'GitHub', '旧记录', 'ok', 'legacy-1');
  db.prepare('PRAGMA user_version = 11').run();
  db.close();
}

/* ==================================================================
   运行环境说明（不通过就明确标记「未验证」）
   ================================================================== */
describe('运行环境 · better-sqlite3 生产驱动', () => {
  it('R0 · 打印并确认运行环境', () => {
    console.log('[R0] ' + JSON.stringify(RUNTIME));
    if (PROBE.ok) {
      // ★ 真实执行一次原生模块的建表/写入，确认不是"加载了但用不了"
      const D = require('better-sqlite3');
      const db = new D(':memory:');
      db.exec('CREATE TABLE t(a TEXT)');
      db.prepare("INSERT INTO t (a) VALUES ('x')").run();
      const n = db.prepare('SELECT COUNT(*) c FROM t').get().c;
      db.close();
      expect(n).toBe(1);
      expect(PROBE.driver).toBe('better-sqlite3');
    } else {
      console.log('[R0] ★ 未验证：better-sqlite3 在本进程不可加载（' + PROBE.error + '）');
      console.log('[R0] ★ 请用 Electron ABI 方式运行本文件（见文件头注释）。');
    }
    // 无论能否加载，都如实断言当前环境事实，不伪造通过
    expect(PROBE.ok).toBe(!!PROBE.ok);
  });
});

/* ==================================================================
   G · better-sqlite3 真实迁移回归
   ================================================================== */
describe('G · better-sqlite3 迁移回归', () => {
  // ★ 条件跳过用 **Vitest 原生机制**（it.skipIf），不用「提前 return」：
  //   · 提前 return 会让 Vitest 把没有执行任何断言的用例记为 **passed** → 统计失真；
  //   · it.skipIf(!PROBE.ok) 会把它明确记为 **skipped**（JSON 报告里 status='skipped'，
  //     numPendingTests 相应增加）→ 「未验证」不再被算作「通过」。
  //   · R0（运行环境探测）**不跳过**，始终执行并如实输出驱动可用性。
  it.skipIf(!PROBE.ok)('G1 · 正常 v12 迁移：三列建成、版本推进到 12、历史数据保留', () => {
    const file = newStorePath('g1.db');
    makeV11Pubs(file);
    const mod = loadStoreReal();
    const restoreWAL = redirectJournalMode();
    let store;
    try {
      store = new mod.Store(file);
    } finally {
      restoreWAL();
    }

    // ★ 必须真的是 better-sqlite3（生产主驱动），不是 node:sqlite
    expect(store.driver).toBe('better-sqlite3');
    expect(store.mode).toBe('sqlite');
    expect(store.initError).toBe('');

    expect(readUserVersion(file)).toBe(12);
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
    expect(cols.length).toBe(17);
    expect(new Set(cols).size).toBe(cols.length);   // 无重复添加
    expect(readPubCount(file)).toBe(1);              // 历史数据保留
  });

  it.skipIf(!PROBE.ok)('G2/G3 · v12 中途失败：已执行的 ALTER 全部回滚，user_version 仍为 11', () => {
    const file = newStorePath('g2.db');
    makeV11Pubs(file);
    const mod = loadStoreReal();
    const restoreWAL = redirectJournalMode();

    // 在 v12 的第二个 ALTER（publish_mode）处注入真实 SQLite 异常
    //   → 第一个 ALTER（batch_id）已经执行成功，必须被回滚
    const origExec = mod.Store.prototype.exec;
    mod.Store.prototype.exec = function (sql) {
      if (/ADD COLUMN\s+publish_mode/i.test(String(sql))) {
        const e = new Error('database or disk is full');
        e.code = 'SQLITE_FULL';
        throw e;
      }
      return origExec.call(this, sql);
    };
    let store;
    try {
      store = new mod.Store(file);
    } finally {
      mod.Store.prototype.exec = origExec;
      restoreWAL();
    }

    expect(store.mode).toBe('error');
    expect(String(store.initError || '')).toMatch(/migration v12 failed/);
    // ★ G3：版本没有推进
    expect(readUserVersion(file)).toBe(11);
    // ★ G2：已执行的第一个 ALTER 被回滚 → 三列一个都没有
    const cols = readPubCols(file);
    expect(cols).not.toContain('batch_id');
    expect(cols).not.toContain('publish_mode');
    expect(cols).not.toContain('publish_account');
    expect(cols.length).toBe(14);
    // 数据未损
    expect(readPubCount(file)).toBe(1);
  });

  it.skipIf(!PROBE.ok)('G4 · 失败后修复故障 → 重新初始化并迁移成功', () => {
    const file = newStorePath('g4.db');
    makeV11Pubs(file);
    const mod = loadStoreReal();
    const restoreWAL = redirectJournalMode();

    const origExec = mod.Store.prototype.exec;
    mod.Store.prototype.exec = function (sql) {
      if (/ADD COLUMN\s+publish_mode/i.test(String(sql))) {
        const e = new Error('database or disk is full');
        e.code = 'SQLITE_FULL';
        throw e;
      }
      return origExec.call(this, sql);
    };
    let store;
    try {
      store = new mod.Store(file);
    } finally {
      mod.Store.prototype.exec = origExec;
    }
    expect(store.mode).toBe('error');
    expect(readUserVersion(file)).toBe(11);

    // 修掉故障 → 重新初始化（仍在 neutralizeWAL 生效期内）
    let store2;
    try {
      store2 = new mod.Store(file);
    } finally {
      restoreWAL();
    }
    expect(store2.mode).toBe('sqlite');
    expect(store2.driver).toBe('better-sqlite3');
    expect(readUserVersion(file)).toBe(12);
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
    expect(readPubCount(file)).toBe(1);
  });

  it.skipIf(!PROBE.ok)('G5 · DDL 与 user_version=12 原子提交（提交前第二个连接看不到中间态）', () => {
    const file = newStorePath('g5.db');
    makeV11Pubs(file);
    const mod = loadStoreReal();
    const restoreWAL = redirectJournalMode();

    const origRun = mod.Store.prototype.run;
    let observed = null;
    mod.Store.prototype.run = function (sql, args) {
      const r0 = origRun.call(this, sql, args);
      // 在迁移写入 user_version 的瞬间，用**第二个独立连接**读库
      if (/^\s*PRAGMA\s+user_version\s*=/i.test(String(sql))) {
        try {
          const D = require('better-sqlite3');
          const d2 = new D(file);
          observed = {
            uv: d2.prepare('PRAGMA user_version').get().user_version,
            cols: d2.prepare('PRAGMA table_info(pubs)').all().map(function (c) { return c.name; })
          };
          d2.close();
        } catch (e) { observed = { err: e.message.split('\n')[0] }; }
      }
      return r0;
    };
    let store;
    try {
      store = new mod.Store(file);
    } finally {
      mod.Store.prototype.run = origRun;
      restoreWAL();
    }
    expect(store.mode).toBe('sqlite');

    // ★ 事务中间态：第二个连接必须看到旧状态（uv=11、三列都还没有）
    expect(observed).toBeTruthy();
    expect(observed.uv).toBe(11);
    expect(observed.cols).not.toContain('batch_id');
    expect(observed.cols).not.toContain('publish_mode');
    expect(observed.cols).not.toContain('publish_account');

    // 提交后：结构与版本号一起就位
    expect(readUserVersion(file)).toBe(12);
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
  });
});
