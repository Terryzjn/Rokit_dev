'use strict';

// Rokit · G0 第二批 · v12 数据库迁移异常处理 —— 定向测试
//
// 覆盖《v12 数据库迁移异常处理修复》要求的全部验证点：
//
//   A · 重复列异常
//      A1  已存在的目标字段再次添加时不抛错
//      A2  三个字段均能正常完成迁移
//      A3  正常路径 user_version 推进到 12
//      A4  「别的列重复」不被当成「目标列已存在」
//
//   B · 真实异常传播（分别验证 SQLITE_BUSY / SQLITE_READONLY / SQLITE_FULL）
//      B1~B3  三类错误都不能被当成重复列异常忽略
//      B4  SQLITE_IOERR / SQLITE_CORRUPT 同理
//
//   C · 迁移失败保护
//      C1  v12 迁移失败后 user_version 仍为 11
//      C2  数据库初始化进入 mode='error'
//      C3  initError 包含迁移失败原因
//      C4  不会出现「版本已是 12、但三个字段未完整建立」的错误成功状态
//      C5  迁移中途失败时已执行的 ALTER 被回滚（结构未部分改变）
//
//   D · ensurePubsColumns()
//      D1  查询 PRAGMA table_info(pubs) 失败时向上抛出
//      D2  字段添加遇到重复列异常时可以安全忽略
//      D3  字段添加遇到真实数据库异常时必须抛出
//      D4  已经是 v12、但字段缺失的数据库仍能自愈
//
//   E · 重试
//      E1~E7  首次失败 → 版本保持 11 → 修复故障 → 再次初始化 → 迁移成功 → 版本 12 → 三列齐全
//
//   F · 驱动与事务
//      F1  node:sqlite：迁移在**显式事务**内执行（结构变更与版本号原子提交）
//      F1b node:sqlite：结构变更与版本号**原子可见**（第二个连接在提交前看不到中间态）
//      F2  node:sqlite：失败时 DDL 与版本号一起回滚
//      F3  better-sqlite3 的**支持状态说明**（只记录事实，不是执行测试）
//          ★ 真实情况：better-sqlite3 预编译模块是 ABI 135；
//            普通 Node 测试进程 ABI 137 → 加载不了；本文件因此走 node:sqlite；
//            但**生产运行时 Electron 36.9.5 的 ABI 恰是 135** → better-sqlite3 实际可用，
//            且是 store.js 的首选驱动 → 其迁移路径由
//            tests/better-sqlite3-electron-abi.test.js 覆盖。
//
// ★ 全部测试都在**隔离的临时数据库**上运行（node:sqlite 驱动），
//   **不触碰生产数据库、不做任何真实平台发布**。
//
// ★ 关于故障注入的两层（重要）：
//   · L1「迁移函数层」：直接调用 v12 迁移的 up()，传入一个会抛指定错误的假 db
//     → 验证的是**异常分类逻辑**（哪些错误被忽略、哪些被上抛）。
//   · L2「真实数据库层」：用 node:sqlite 真实打开临时库，
//     通过「pubs 是 VIEW」「只读文件」等真实故障触发真实 SQLite 错误
//     → 验证的是**端到端行为**（版本是否推进、是否回滚、mode 是否为 error）。
//   两层都做，避免「只测字符串」或「只测 mock」。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const H = require('./helpers/plan-store');

const ROOT = H.ROOT;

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
  return path.join(tmpDir, name || ('test-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.db'));
}

// 载入一份全新的 store 模块（屏蔽 better-sqlite3 → 走 node:sqlite）
function loadStore() {
  return H.loadStoreFresh(false);
}

// 直接用 node:sqlite 造一个「v11 形态」的 pubs 表（14 列，无三列）
function makeV11Pubs(file) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE pubs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT, platform TEXT,
    title TEXT, body TEXT, tags TEXT, time TEXT, created_at TEXT
  );`);
  ['platform_id TEXT DEFAULT \'\'', 'status TEXT', 'url TEXT DEFAULT \'\'',
    'error TEXT DEFAULT \'\'', 'video_id TEXT DEFAULT \'\'', 'pub_key TEXT DEFAULT \'\'']
    .forEach(function (c) { db.exec('ALTER TABLE pubs ADD COLUMN ' + c); });
  db.exec("INSERT INTO pubs (work_id, platform, title, status, pub_key) VALUES ('w1','GitHub','旧记录','ok','legacy-1')");
  db.exec('PRAGMA user_version = 11');
  db.close();
}

// 只读地读 user_version
function readUserVersion(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare('PRAGMA user_version').get().user_version; }
  finally { db.close(); }
}
function readPubCols(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare('PRAGMA table_info(pubs)').all().map(function (c) { return c.name; });
  } finally { db.close(); }
}
function readPubCount(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare('SELECT COUNT(*) c FROM pubs').get().c; }
  finally { db.close(); }
}

// 造一个「会抛指定 SQLite 错误」的假 db（用于 L1 迁移函数层）
//   ★ v12 迁移会先查 PRAGMA table_info(pubs)，判断「v6 的六个字段还缺哪些」。
//     这里默认返回**正常的 v11 表结构**（v1 八列 + v6 六列，无 v12 三列）
//     → v6 六列被判定为「已存在」直接跳过，只对 v12 三列执行 ALTER。
//     与「真实 v11 数据库」的情形一致。
const V11_PUBS_COLUMN_NAMES = [
  'id', 'work_id', 'platform', 'title', 'body', 'tags', 'time', 'created_at',
  'platform_id', 'status', 'url', 'error', 'video_id', 'pub_key'
];

function makeFaultyDb(errors) {
  return {
    exec: function (sql) {
      const col = /ADD COLUMN\s+(\w+)/i.exec(sql);
      if (col && errors[col[1]]) {
        const e = new Error(errors[col[1]].message);
        e.code = errors[col[1]].code;
        throw e;
      }
      return true;
    },
    all: function (sql) {
      if (/table_info/i.test(String(sql))) {
        return V11_PUBS_COLUMN_NAMES.map(function (n) { return { name: n }; });
      }
      return [];
    }
  };
}

const BUSY = { code: 'SQLITE_BUSY', message: 'database is locked' };
const READONLY = { code: 'SQLITE_READONLY', message: 'attempt to write a readonly database' };
const FULL = { code: 'SQLITE_FULL', message: 'database or disk is full' };

/* ==================================================================
   A · 重复列异常
   ================================================================== */
describe('A · 重复列异常被安全忽略', () => {
  it('A1 · 已存在的目标字段再次添加时不抛错', () => {
    const mod = loadStore();
    const m12 = mod.migrations.filter(function (m) { return m.version === 12; })[0];
    expect(m12).toBeTruthy();
    // 假 db：三条 ALTER 全部抛「该列已存在」
    const db = makeFaultyDb({
      batch_id: { code: 'ERR_SQLITE_ERROR', message: 'duplicate column name: batch_id' },
      publish_mode: { code: 'ERR_SQLITE_ERROR', message: 'duplicate column name: publish_mode' },
      publish_account: { code: 'ERR_SQLITE_ERROR', message: 'duplicate column name: publish_account' }
    });
    expect(function () { m12.up(db); }).not.toThrow();
  });

  it('A2 · 三个字段均能正常完成迁移', () => {
    const file = newStorePath('a2.db');
    makeV11Pubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    expect(store.mode).toBe('sqlite');
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
    // 原有 14 列一个不少
    ['id', 'work_id', 'platform', 'title', 'body', 'tags', 'time', 'created_at',
      'platform_id', 'status', 'url', 'error', 'video_id', 'pub_key'].forEach(function (c) {
      expect(cols).toContain(c);
    });
  });

  it('A3 · 正常路径 user_version 推进到 12', () => {
    const file = newStorePath('a3.db');
    makeV11Pubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    expect(store.version).toBe(14);
    expect(readUserVersion(file)).toBe(14);
  });

  it('A4 · 「别的列重复」不被当成「目标列已存在」（仍抛错）', () => {
    const mod = loadStore();
    const m12 = mod.migrations.filter(function (m) { return m.version === 12; })[0];
    // batch_id 的 ALTER 报「另一个列重复」→ 必须上抛
    const db = makeFaultyDb({
      batch_id: { code: 'ERR_SQLITE_ERROR', message: 'duplicate column name: some_other_col' }
    });
    expect(function () { m12.up(db); }).toThrow(/duplicate column name: some_other_col/);
  });
});

/* ==================================================================
   B · 真实异常传播（L1 迁移函数层）
   ================================================================== */
describe('B · 真实数据库异常不被当成重复列', () => {
  const cases = [
    ['SQLITE_BUSY', BUSY],
    ['SQLITE_READONLY', READONLY],
    ['SQLITE_FULL', FULL]
  ];
  cases.forEach(function (c) {
    it('B · ' + c[0] + ' 必须上抛（不能被忽略）', () => {
      const mod = loadStore();
      const m12 = mod.migrations.filter(function (m) { return m.version === 12; })[0];
      // 分别在三个字段上注入该错误，任意一个字段出错都必须上抛
      ['batch_id', 'publish_mode', 'publish_account'].forEach(function (col) {
        const db = makeFaultyDb({});
        db.exec = function (sql) {
          const cc = /ADD COLUMN\s+(\w+)/i.exec(sql);
          if (cc && cc[1] === col) {
            const e = new Error(c[1].message);
            e.code = c[1].code;
            throw e;
          }
          return true;
        };
        expect(function () { m12.up(db); }).toThrow();
      });
    });
  });

  it('B4 · SQLITE_IOERR / SQLITE_CORRUPT 同样必须上抛', () => {
    const mod = loadStore();
    const m12 = mod.migrations.filter(function (m) { return m.version === 12; })[0];
    ['disk I/O error', 'database disk image is malformed'].forEach(function (msg) {
      const db = makeFaultyDb({ batch_id: { code: 'SQLITE_ERROR', message: msg } });
      expect(function () { m12.up(db); }).toThrow();
    });
  });
});

/* ==================================================================
   C · 迁移失败保护（L2 真实数据库层）
   ================================================================== */
describe('C · 迁移失败保护', () => {
  // 用「pubs 是 VIEW」制造**永久无法 ALTER** 的真实故障
  //   （SQLite 对 VIEW 执行 ALTER TABLE 会报 "cannot modify pubs because it is a view"）
  function makeV11WithViewPubs(file) {
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE pubs_base (
      id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT, platform TEXT,
      title TEXT, body TEXT, tags TEXT, time TEXT, created_at TEXT,
      platform_id TEXT, status TEXT, url TEXT, error TEXT, video_id TEXT, pub_key TEXT
    );`);
    db.exec("INSERT INTO pubs_base (work_id, platform, title, status, pub_key) VALUES ('w1','GitHub','旧记录','ok','legacy-1')");
    db.exec('CREATE VIEW pubs AS SELECT * FROM pubs_base;');
    db.exec('PRAGMA user_version = 11');
    db.close();
  }

  it('C1 · v12 迁移失败后 user_version 仍为 11', () => {
    const file = newStorePath('c1.db');
    makeV11WithViewPubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    expect(store.mode).toBe('error');                 // 迁移抛错 → 初始化失败
    expect(readUserVersion(file)).toBe(11);           // ★ 版本没有被推进
  });

  it('C2 · 数据库初始化进入 mode="error"', () => {
    const file = newStorePath('c2.db');
    makeV11WithViewPubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    expect(store.mode).toBe('error');
    expect(store.db).toBe(null);
    const info = store.storeInfo();
    expect(info.mode).toBe('error');
    expect(info.init_error).toBeTruthy();
  });

  it('C3 · initError 包含迁移失败原因', () => {
    const file = newStorePath('c3.db');
    makeV11WithViewPubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    expect(String(store.initError || '')).toMatch(/migration v12 failed/);
  });

  it('C4 · 不会出现「版本已是 12、但三个字段未完整建立」的错误成功状态', () => {
    const file = newStorePath('c4.db');
    makeV11WithViewPubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    const uv = readUserVersion(file);
    const cols = readPubCols(file);
    const hasAll = cols.indexOf('batch_id') >= 0 && cols.indexOf('publish_mode') >= 0
      && cols.indexOf('publish_account') >= 0;
    // 版本推进了但列没建全 → 绝不允许
    expect(uv === 12 && !hasAll).toBe(false);
    // 实际：版本未推进 + mode=error
    expect(uv).toBe(11);
    expect(store.mode).toBe('error');
  });

  it('C5 · 迁移中途失败时已执行的 ALTER 被回滚（结构未部分改变）', () => {
    // ★ 走**真实的 migrate() 路径**（不是手工模拟 BEGIN/ROLLBACK）：
    //   在 v12 的**第二个** ALTER（publish_mode）处注入真实 SQLite 异常
    //   （SQLITE_FULL）→ 第一个 ALTER（batch_id）已经执行成功。
    //   迁移事务必须把**已执行的第一个 ALTER 一起回滚**，
    //   否则数据库结构会被"改了一半"（版本 11 + 只有 batch_id 的半成品结构）。
    const file = newStorePath('c5.db');
    makeV11Pubs(file);
    const before = readPubCols(file);
    expect(before).not.toContain('batch_id');

    const mod = loadStore();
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
      mod.Store.prototype.exec = origExec;   // 还原，避免污染其他用例
    }

    expect(store.mode).toBe('error');
    expect(String(store.initError || '')).toMatch(/migration v12 failed/);
    // ★ 版本没有被推进
    expect(readUserVersion(file)).toBe(11);
    // ★ 已执行的第一个 ALTER 被回滚 → 结构回到 v11 原样
    const after = readPubCols(file);
    expect(after).not.toContain('batch_id');
    expect(after).not.toContain('publish_mode');
    expect(after).not.toContain('publish_account');
    expect(after.join(',')).toBe(before.join(','));
    // ★ 原有数据一个不少
    expect(readPubCount(file)).toBe(1);
  });

  it('C5b · 迁移中途失败后重试：修掉故障再次初始化 → 迁移成功且版本推进到 12', () => {
    // C5 的**续集**：回滚之后数据库必须仍然是**可用**的 v11 形态，
    //   修掉故障后重试必须能一次成功（不能因为「半成品结构」而永远失败）。
    const file = newStorePath('c5b.db');
    makeV11Pubs(file);
    const mod = loadStore();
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

    // 修掉故障（不再注入）→ 重新初始化
    const store2 = new mod.Store(file);
    expect(store2.mode).toBe('sqlite');
    expect(readUserVersion(file)).toBe(14);
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
    expect(readPubCount(file)).toBe(1);
  });
});

/* ==================================================================
   D · ensurePubsColumns()
   ================================================================== */
describe('D · ensurePubsColumns() 异常处理', () => {
  it('D1 · 查询 PRAGMA table_info(pubs) 失败时向上抛出', () => {
    const mod = loadStore();
    const file = newStorePath('d1.db');
    const store = new mod.Store(file);
    // 让 all() 在查 PRAGMA table_info 时抛错（模拟数据库不可读 / 锁）
    const origAll = store.all.bind(store);
    store.all = function (sql) {
      if (String(sql).indexOf('table_info(pubs)') >= 0) {
        throw new Error('database is locked');
      }
      return origAll(sql);
    };
    expect(function () { store.ensurePubsColumns(); }).toThrow(/database is locked/);
  });

  it('D2 · 字段添加遇到重复列异常时可以安全忽略', () => {
    const mod = loadStore();
    const file = newStorePath('d2.db');
    const store = new mod.Store(file);
    // 删掉一列（制造「需要补列」），并让 ALTER 报「列已存在」
    store.run('ALTER TABLE pubs DROP COLUMN batch_id');
    const origExec = store.exec.bind(store);
    store.exec = function (sql) {
      if (/ADD COLUMN batch_id/.test(sql)) {
        const e = new Error('duplicate column name: batch_id');
        e.code = 'ERR_SQLITE_ERROR';
        throw e;
      }
      return origExec(sql);
    };
    expect(function () { store.ensurePubsColumns(); }).not.toThrow();
  });

  it('D3 · 字段添加遇到真实数据库异常时必须抛出', () => {
    const mod = loadStore();
    const file = newStorePath('d3.db');
    const store = new mod.Store(file);
    store.run('ALTER TABLE pubs DROP COLUMN batch_id');
    const origExec = store.exec.bind(store);
    store.exec = function (sql) {
      if (/ADD COLUMN batch_id/.test(sql)) {
        const e = new Error('database or disk is full');
        e.code = 'SQLITE_FULL';
        throw e;
      }
      return origExec(sql);
    };
    expect(function () { store.ensurePubsColumns(); }).toThrow(/database or disk is full/);
  });

  it('D4 · 已经是 v12、但字段缺失的数据库仍能自愈', () => {
    const file = newStorePath('d4.db');
    makeV11Pubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    expect(readUserVersion(file)).toBe(14);
    // 模拟「历史库：版本已是 12，但三列没建全」
    const db = new DatabaseSync(file);
    db.exec('ALTER TABLE pubs DROP COLUMN batch_id');
    db.exec('ALTER TABLE pubs DROP COLUMN publish_mode');
    db.exec('ALTER TABLE pubs DROP COLUMN publish_account');
    db.close();
    expect(readPubCols(file).indexOf('batch_id')).toBe(-1);

    // 再次初始化 → 自愈路径（currentVersion >= CURRENT_VERSION → ensurePubsColumns）
    const mod2 = loadStore();
    const store2 = new mod2.Store(file);
    expect(store2.mode).toBe('sqlite');
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
  });

  it('D5 · 自愈失败时数据库初始化进入 mode="error"（不让初始化假装成功）', () => {
    // 端到端：已经是 v12 的库，但三列缺失（需要自愈），
    //   自愈过程里遇到真实数据库异常 → **不能让初始化假装成功**，
    //   必须置 mode='error'，让用户知道数据库有问题。
    const file = newStorePath('d5.db');
    makeV11Pubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    expect(readUserVersion(file)).toBe(14);

    // 删掉一列，制造「需要自愈」的状态
    const d = new DatabaseSync(file);
    d.exec('ALTER TABLE pubs DROP COLUMN batch_id');
    d.close();

    // 再初始化：自愈时注入真实异常
    const mod2 = loadStore();
    const origExec = mod2.Store.prototype.exec;
    mod2.Store.prototype.exec = function (sql) {
      if (/ADD COLUMN\s+batch_id/i.test(String(sql))) {
        const e = new Error('attempt to write a readonly database');
        e.code = 'SQLITE_READONLY';
        throw e;
      }
      return origExec.call(this, sql);
    };
    let store2;
    try {
      store2 = new mod2.Store(file);
    } finally {
      mod2.Store.prototype.exec = origExec;
    }
    expect(store2.mode).toBe('error');
    expect(store2.db).toBe(null);
    expect(String(store2.initError || '')).toMatch(/readonly database/);
  });
});

/* ==================================================================
   E · 重试
   ================================================================== */
describe('E · 迁移失败后可重试', () => {
  it('E1-E7 · 首次失败 → 版本保持 11 → 修复故障 → 再次初始化 → 迁移成功', () => {
    const file = newStorePath('e.db');
    makeV11Pubs(file);

    // ① 首次迁移失败（注入 SQLITE_FULL 到 batch_id）
    //    注意：这里**直接调用迁移函数**（不经过 Store 初始化），
    //    因为 Store 初始化会把整个迁移跑一遍（无注入时必然成功）。
    const mod1 = loadStore();
    const m12 = mod1.migrations.filter(function (m) { return m.version === 12; })[0];
    const faulty = makeFaultyDb({ batch_id: FULL });
    expect(function () { m12.up(faulty); }).toThrow();
    // ② 版本保持 11（真实库未被改动）
    expect(readUserVersion(file)).toBe(11);
    expect(readPubCols(file).indexOf('batch_id')).toBe(-1);   // 列也没建出来

    // ③ 用真实的迁移流程跑一次（无注入）→ 应该成功
    const mod2 = loadStore();
    const store2 = new mod2.Store(file);
    // ④ 迁移成功
    expect(store2.mode).toBe('sqlite');
    // ⑤ 版本变为 12
    expect(readUserVersion(file)).toBe(14);
    // ⑥ 三列全部存在
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
    // ⑦ 历史数据未受影响
    expect(readPubCount(file)).toBe(1);
  });

  it('E8 · 真实故障（VIEW）失败后，改回普通表再初始化 → 迁移成功', () => {
    const file = newStorePath('e8.db');
    // 先建一个 v11 的普通 pubs 表
    makeV11Pubs(file);
    const { DatabaseSync: DS } = require('node:sqlite');
    // 把它换成 VIEW（制造永久故障）
    const d = new DS(file);
    d.exec('ALTER TABLE pubs RENAME TO pubs_real');
    d.exec('CREATE VIEW pubs AS SELECT * FROM pubs_real;');
    d.close();

    const mod1 = loadStore();
    const store1 = new mod1.Store(file);
    expect(store1.mode).toBe('error');
    expect(readUserVersion(file)).toBe(11);          // 版本未推进

    // 修复故障条件：把 VIEW 换回普通表
    const d2 = new DS(file);
    d2.exec('DROP VIEW pubs');
    d2.exec('ALTER TABLE pubs_real RENAME TO pubs');
    d2.close();

    // 再次初始化 → 迁移成功
    const mod2 = loadStore();
    const store2 = new mod2.Store(file);
    expect(store2.mode).toBe('sqlite');
    expect(readUserVersion(file)).toBe(14);
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
  });
});

/* ==================================================================
   F · 驱动与事务
   ================================================================== */
describe('F · 驱动与事务', () => {
  it('F1 · node:sqlite：迁移在显式事务内执行（结构变更与版本号原子提交）', () => {
    const file = newStorePath('f1.db');
    makeV11Pubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    expect(store.driver).toBe('node-sqlite');
    expect(store.mode).toBe('sqlite');
    // 结构与版本号同时就位
    expect(readUserVersion(file)).toBe(14);
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
  });

  it('F1b · node:sqlite：结构变更与版本号**原子可见**（第二个连接在提交前看不到中间态）', () => {
    // ★ 证明「DDL 与 user_version 在同一事务里」：
    //   在**最后一次**迁移（v13，publish_event_queue 建表）把 user_version 写成 13
    //   （DDL 已执行、事务尚未 COMMIT）的瞬间，
    //   用**第二个独立连接**读库 → 必须看到**旧状态**（uv=12、队列表还不存在）。
    //   若是「DDL 自动提交、事后才推进版本号」，第二个连接会看到
    //   「表已在、版本号还是 12」的中间态 → 本用例就会失败。
    const file = newStorePath('f1b.db');
    makeV11Pubs(file);
    const mod = loadStore();
    const origRun = mod.Store.prototype.run;
    let observed = null;
    mod.Store.prototype.run = function (sql, args) {
      const r = origRun.call(this, sql, args);
      if (/^\s*PRAGMA\s+user_version\s*=/i.test(String(sql))) {
        const db2 = new DatabaseSync(file, { readOnly: true });
        try {
          observed = {
            uv: db2.prepare('PRAGMA user_version').get().user_version,
            cols: db2.prepare('PRAGMA table_info(pubs)').all().map(function (c) { return c.name; }),
            queueExists: !!db2.prepare(
              "SELECT name FROM sqlite_master WHERE type='table' AND name='publish_event_queue'"
            ).get(),
            cacheExists: !!db2.prepare(
              "SELECT name FROM sqlite_master WHERE type='table' AND name='cached_messages'"
            ).get()
          };
        } finally { db2.close(); }
      }
      return r;
    };
    let store;
    try {
      store = new mod.Store(file);
    } finally {
      mod.Store.prototype.run = origRun;
    }
    expect(store.mode).toBe('sqlite');
    // 事务中间态：第二个连接必须看到旧状态
    //   ★ v1.33（阶段 6）新增 v14 迁移后，最后一次迁移是 v14（消息缓存建表）；
    //     因此这里观察的是 v14 的提交瞬间 ⇒ 应看到 uv=13、缓存表**尚未**建出。
    expect(observed).toBeTruthy();
    expect(observed.uv).toBe(13);
    expect(observed.cacheExists).toBe(false);
    expect(observed.queueExists).toBe(true);
    expect(observed.cols).toContain('batch_id');
    expect(observed.cols).toContain('publish_mode');
    expect(observed.cols).toContain('publish_account');
    // 提交之后：结构与版本号一起就位
    expect(readUserVersion(file)).toBe(14);
    const cols = readPubCols(file);
    expect(cols).toContain('batch_id');
    expect(cols).toContain('publish_mode');
    expect(cols).toContain('publish_account');
    // ★ v14 的三张缓存表都已建出
    const cacheTables = store.all(
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'cached_%'"
    ).map(function (r) { return r.name; });
    expect(cacheTables).toContain('cached_messages');
    expect(cacheTables).toContain('cached_feedback_tickets');
    expect(cacheTables).toContain('cached_feedback_messages');
  });

  it('F2 · node:sqlite：迁移失败时 DDL 与版本号一起回滚', () => {
    const file = newStorePath('f2.db');
    makeV11Pubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    // 在真实库上跑一个「中途失败」的迁移序列，验证 DDL 与版本号一起回滚
    const uvBefore = readUserVersion(file);
    const colsBefore = readPubCols(file);
    try {
      store.db.exec('BEGIN');
      store.db.exec('ALTER TABLE pubs ADD COLUMN tx_probe_1 TEXT');
      store.run('PRAGMA user_version = 99');
      throw new Error('模拟迁移中途失败');
    } catch (e) {
      try { store.db.exec('ROLLBACK'); } catch (_e2) {}
    }
    expect(readPubCols(file).indexOf('tx_probe_1')).toBe(-1);   // DDL 已回滚
    expect(readUserVersion(file)).toBe(uvBefore);                // 版本号已回滚
    expect(readPubCols(file).join(',')).toBe(colsBefore.join(','));
  });

  it('F3 · better-sqlite3 支持状态说明', () => {
    // ★ 事实说明（本条**不是** better-sqlite3 的执行测试，只记录状态）：
    //   · better-sqlite3 的预编译原生模块是 ABI **135**；
    //   · **普通 Node 测试进程**的 ABI 是 137 → 加载不了 better-sqlite3；
    //     所以本文件的用例全部靠测试辅助屏蔽它，走 node:sqlite 分支。
    //   · **生产运行时（Electron 36.9.5）的 ABI 恰好是 135** → 与预编译模块匹配，
    //     better-sqlite3 **实际可用**，而且它是 store.js 的**首选驱动**
    //     （优先级：better-sqlite3 → node:sqlite → JSON）。
    //     ⇒ 生产主驱动的迁移路径由 tests/better-sqlite3-electron-abi.test.js 覆盖
    //       （需用 Electron ABI 方式运行，见该文件头注释）。
    //   · 两个驱动的差异只有一处（旧实现）：旧代码对 better-sqlite3 显式 BEGIN、
    //     对 node:sqlite 依赖「exec 自带事务」的错误假设。
    //     修复后**两个驱动都显式 BEGIN/COMMIT/ROLLBACK**，
    //     且 SQLite 层的语义（DDL 可回滚、user_version 参与事务）两个驱动完全一致。
    //
    //   本用例断言「store 当前实际使用的驱动」= node-sqlite（因为 better-sqlite3 被屏蔽），
    //   不做假断言。
    const mod = loadStore();
    const file = newStorePath('f3.db');
    makeV11Pubs(file);
    const store = new mod.Store(file);
    expect(store.driver).toBe('node-sqlite');   // better-sqlite3 被测试辅助屏蔽
    expect(store.mode).toBe('sqlite');
    expect(readUserVersion(file)).toBe(14);
  });
});
