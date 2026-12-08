'use strict';

// Rokit · G0 第二批小修正 · v12 补建 pubs 表时补齐 v6 六字段 —— 定向测试
//
// 背景：
//   「逻辑版本较旧、物理上缺少 pubs 表」的畸形旧库（例如只建过 works 表、
//   user_version 却被设成 5 的库）存在两个连锁问题：
//     1) v6 的六条 ALTER 全部抛 'no such table: pubs'，
//        而 v6 的每条 ALTER 都被自己的裸 catch 吞掉 → v6「迁移成功」但一列没建；
//     2) v12 补建出 pubs 表后，v6 已过去不会再跑 → 得到一张**缺 v6 六列**的残表，
//        addPub() 直接抛 'table pubs has no column named platform_id'。
//   修正：v12 在补建 pubs 表后，按**与 v6 原始定义逐字一致**的 DDL 补齐这六列。
//
// 覆盖《修正 A》要求的全部验证点：
//   A · 正常 v11 数据库：六字段齐全 → 迁移成功 → 不重复添加 → 数据不变
//   B · 畸形旧库（无 pubs 表）：真实 migrate() 路径 → v1+v6+v12 字段齐全 → 定义一致 → uv=12
//   C · 实际写入：迁移后用**项目真实的 addPub()** 写入并读回
//   D · 幂等：字段已存在时补齐逻辑不重复添加、不破坏数据
//   E · 失败回滚：补齐过程中注入真实错误 → 整个 v12 事务回滚 → uv 不推进 → 修好后重试成功
//
// ★ 全部测试都在**隔离的临时数据库**上运行，**不触碰生产数据库**。
// ★ 用例全部走**真实 migrate() 路径**（不 mock、不做源码字符串检查）。

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const H = require('./helpers/plan-store');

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

// 载入一份全新的 store 模块（屏蔽 better-sqlite3 → 走 node:sqlite；生产主驱动的覆盖见
// tests/better-sqlite3-electron-abi.test.js）
function loadStore() {
  return H.loadStoreFresh(false);
}

// v6 原始迁移定义的六个字段（DDL 与 electron/store.js 的 v6 迁移逐字一致）
//   platform_id TEXT DEFAULT '' / status TEXT / url TEXT DEFAULT ''
//   error TEXT DEFAULT '' / video_id TEXT DEFAULT '' / pub_key TEXT DEFAULT ''
const V6_FIELDS = [
  { name: 'platform_id', type: 'TEXT', dflt: "''", notnull: 0 },
  { name: 'status', type: 'TEXT', dflt: null, notnull: 0 },
  { name: 'url', type: 'TEXT', dflt: "''", notnull: 0 },
  { name: 'error', type: 'TEXT', dflt: "''", notnull: 0 },
  { name: 'video_id', type: 'TEXT', dflt: "''", notnull: 0 },
  { name: 'pub_key', type: 'TEXT', dflt: "''", notnull: 0 }
];
const V12_FIELDS = ['batch_id', 'publish_mode', 'publish_account'];
const V1_FIELDS = ['id', 'work_id', 'platform', 'title', 'body', 'tags', 'time', 'created_at'];

// 读某列的完整定义（类型 / 默认值 / NOT NULL）
function readColDef(file, col) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const c = db.prepare('PRAGMA table_info(pubs)').all().filter(function (x) { return x.name === col; })[0];
    if (!c) return null;
    return { type: c.type, dflt: c.dflt_value, notnull: c.notnull, pk: c.pk };
  } finally { db.close(); }
}
function readPubCols(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare('PRAGMA table_info(pubs)').all().map(function (c) { return c.name; }); }
  finally { db.close(); }
}
function readUserVersion(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare('PRAGMA user_version').get().user_version; }
  finally { db.close(); }
}
function readPubCount(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare('SELECT COUNT(*) c FROM pubs').get().c; }
  finally { db.close(); }
}

// 造一个「正常 v11 数据库」：pubs 表 14 列（含 v6 六列），有两条历史记录
function makeV11Pubs(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE pubs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT, platform TEXT,
      title TEXT, body TEXT, tags TEXT, time TEXT, created_at TEXT,
      platform_id TEXT, status TEXT, url TEXT, error TEXT, video_id TEXT, pub_key TEXT
    );
  `);
  db.exec("INSERT INTO pubs (work_id, platform, title, status, pub_key) VALUES ('w1','GitHub','旧记录 A','ok','legacy-1')");
  db.exec("INSERT INTO pubs (work_id, platform, title, status, pub_key) VALUES ('w2','YouTube','旧记录 B','failed','legacy-2')");
  db.exec('PRAGMA user_version = 11');
  db.close();
}

// 造一个「畸形旧库」：user_version=5（低于 v12），物理上**没有 pubs 表**
function makeLegacyNoPubs(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE works (
      id TEXT PRIMARY KEY, name TEXT, type TEXT, intro TEXT, url TEXT,
      status TEXT, queue TEXT, star INTEGER DEFAULT 0, dl INTEGER DEFAULT 0,
      play TEXT DEFAULT '0', next TEXT, created_at TEXT, updated_at TEXT
    );
  `);
  db.exec("INSERT INTO works (id, name, type, url, star, dl) VALUES ('legacy-1','老作品','工具','https://x',1,1)");
  db.exec('PRAGMA user_version = 5');
  db.close();
}

/* ==================================================================
   A · 正常 v11 数据库
   ================================================================== */
describe('A · 正常 v11 数据库', () => {
  it('A1 · 六个 v6 字段本来就齐全，迁移后定义与数据都不变', () => {
    const file = newStorePath('a1.db');
    makeV11Pubs(file);

    // 迁移前：六字段的完整定义快照
    const beforeDefs = {};
    V6_FIELDS.concat(V12_FIELDS.map(function (n) { return { name: n }; })).forEach(function (f) {
      beforeDefs[f.name] = readColDef(file, f.name);
    });
    expect(V6_FIELDS.every(function (f) { return beforeDefs[f.name] !== null; })).toBe(true);

    const mod = loadStore();
    const store = new mod.Store(file);
    expect(store.mode).toBe('sqlite');
    expect(readUserVersion(file)).toBe(12);

    // 迁移后：六字段定义**逐项不变**
    V6_FIELDS.forEach(function (f) {
      const after = readColDef(file, f.name);
      expect(after).not.toBeNull();
      expect(after.type).toBe(f.type);
      expect(after.dflt).toBe(beforeDefs[f.name].dflt);   // DEFAULT 不变
      expect(after.notnull).toBe(beforeDefs[f.name].notnull); // NOT NULL 不变
    });

    // 字段总数：14 + 3 = 17（**没有**重复添加）
    const cols = readPubCols(file);
    expect(cols.length).toBe(17);
    expect(new Set(cols).size).toBe(cols.length);   // 无重名

    // 原有数据一条不少、字段值不变
    expect(readPubCount(file)).toBe(2);
    const db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare('SELECT * FROM pubs ORDER BY id').all();
    db.close();
    expect(rows[0].pub_key).toBe('legacy-1');
    expect(rows[0].status).toBe('ok');
    expect(rows[1].pub_key).toBe('legacy-2');
    expect(rows[1].status).toBe('failed');
    // 旧行的 v12 三列一律为空（未标注批次，不伪造）
    expect(rows[0].batch_id).toBe('');
    expect(rows[0].publish_mode).toBe('');
    expect(rows[0].publish_account).toBe('');
  });

  it('A2 · 重复执行迁移（幂等）：不重复添加字段、不破坏数据', () => {
    const file = newStorePath('a2.db');
    makeV11Pubs(file);
    const mod = loadStore();
    new mod.Store(file);
    const colsAfter1 = readPubCols(file);

    // 再来一次（模拟重复启动）
    const mod2 = loadStore();
    const store2 = new mod2.Store(file);
    expect(store2.mode).toBe('sqlite');
    expect(readPubCols(file)).toEqual(colsAfter1);
    expect(readPubCount(file)).toBe(2);
    expect(readUserVersion(file)).toBe(12);
  });
});

/* ==================================================================
   B · 畸形旧库（逻辑版本旧、物理无 pubs 表）
   ================================================================== */
describe('B · 缺失 pubs 表的畸形旧库', () => {
  it('B1 · 真实 migrate() 路径：迁移后同时具备 v1 基础 + v6 六字段 + v12 三字段', () => {
    const file = newStorePath('b1.db');
    makeLegacyNoPubs(file);
    // 前置确认：确实没有 pubs 表
    const db0 = new DatabaseSync(file, { readOnly: true });
    expect(db0.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name='pubs'").get().c).toBe(0);
    db0.close();

    const mod = loadStore();
    const store = new mod.Store(file);
    expect(store.mode).toBe('sqlite');
    expect(store.initError).toBe('');
    expect(readUserVersion(file)).toBe(12);

    const cols = readPubCols(file);
    // v1 基础八列
    V1_FIELDS.forEach(function (c) { expect(cols).toContain(c); });
    // v6 六列
    V6_FIELDS.forEach(function (f) { expect(cols).toContain(f.name); });
    // v12 三列
    V12_FIELDS.forEach(function (c) { expect(cols).toContain(c); });
    expect(cols.length).toBe(17);
    expect(new Set(cols).size).toBe(cols.length);
  });

  it('B2 · 六个 v6 字段的定义与 v6 原始迁移逐项一致', () => {
    const file = newStorePath('b2.db');
    makeLegacyNoPubs(file);
    const mod = loadStore();
    new mod.Store(file);

    V6_FIELDS.forEach(function (f) {
      const d = readColDef(file, f.name);
      expect(d).not.toBeNull();
      expect(d.type).toBe(f.type);              // SQLite 类型
      expect(d.dflt).toBe(f.dflt);              // DEFAULT（含 status 无默认值）
      expect(d.notnull).toBe(f.notnull);        // NULL 语义
      expect(d.pk).toBe(0);                     // 无额外主键约束
    });

    // status 特别核对：**不得**被擅自加上 DEFAULT ''
    const st = readColDef(file, 'status');
    expect(st.dflt).toBe(null);

    // v12 三列的定义（与 v12 原始迁移一致）
    expect(readColDef(file, 'batch_id').dflt).toBe("''");
    expect(readColDef(file, 'publish_mode').dflt).toBe("''");
    expect(readColDef(file, 'publish_account').dflt).toBe("''");
  });

  it('B3 · 补建后 works 表的历史数据未受影响', () => {
    const file = newStorePath('b3.db');
    makeLegacyNoPubs(file);
    const mod = loadStore();
    new mod.Store(file);
    const db = new DatabaseSync(file, { readOnly: true });
    const works = db.prepare('SELECT id, name FROM works').all();
    db.close();
    expect(works.length).toBe(1);
    expect(works[0].id).toBe('legacy-1');
  });
});

/* ==================================================================
   C · 实际写入（必须用项目真实的 addPub()）
   ================================================================== */
describe('C · 迁移后 addPub() 真实写入', () => {
  it('C1 · 畸形旧库迁移后，addPub() 写入成功且字段可正确读回', () => {
    const file = newStorePath('c1.db');
    makeLegacyNoPubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);
    expect(store.mode).toBe('sqlite');

    // ★ 用项目真实的 addPub()（不是手工 SQL INSERT）
    const r = store.addPub({
      work_id: 'legacy-1',
      platform: 'GitHub',
      platform_id: 'github',
      title: '迁移后写入的发布记录',
      body: '正文',
      tags: 'tag1,tag2',
      time: '2026-11-20T12:00:00.000Z',
      status: 'ok',
      url: 'https://github.com/u/legacy-1',
      error: '',
      video_id: '',
      pub_key: 'github|legacy-1|2026-11-20',
      batch_id: 'pb_test_001',
      publish_mode: 'api',
      publish_account: 'my-account'
    });
    expect(r).toBeTruthy();

    // 读回：v6 六列与 v12 三列的值都正确
    const list = store.listPubs();
    expect(list.length).toBe(1);
    const row = list[0];
    expect(row.work_id).toBe('legacy-1');
    expect(row.platform_id).toBe('github');      // v6 字段
    expect(row.status).toBe('ok');              // v6 字段
    expect(row.url).toBe('https://github.com/u/legacy-1'); // v6 字段
    expect(row.error).toBe('');                 // v6 字段
    expect(row.video_id).toBe('');              // v6 字段
    expect(row.pub_key).toBe('github|legacy-1|2026-11-20'); // v6 字段
    expect(row.batch_id).toBe('pb_test_001');   // v12 字段
    expect(row.publish_mode).toBe('api');       // v12 字段
    expect(row.publish_account).toBe('my-account'); // v12 字段
    expect(row.title).toBe('迁移后写入的发布记录');
  });

  it('C2 · addPub() 的幂等更新（同一 pub_key）也走通 v6 六列', () => {
    const file = newStorePath('c2.db');
    makeLegacyNoPubs(file);
    const mod = loadStore();
    const store = new mod.Store(file);

    const base = {
      work_id: 'legacy-1', platform: 'GitHub', platform_id: 'github',
      title: '标题', body: '正文', tags: '', time: '2026-11-20T12:00:00.000Z',
      status: 'pending', url: '', error: '', video_id: '',
      pub_key: 'k-dup', batch_id: 'pb_dup', publish_mode: 'api', publish_account: 'acc'
    };
    expect(store.addPub(Object.assign({}, base))).toBeTruthy();
    // 同 pub_key 再次写入 → 更新既有记录（不新增行）
    const r2 = store.addPub(Object.assign({}, base, { status: 'ok' }));
    expect(r2).toBeTruthy();
    const list = store.listPubs();
    expect(list.length).toBe(1);
    expect(list[0].status).toBe('ok');
    expect(list[0].batch_id).toBe('pb_dup');
    expect(list[0].publish_mode).toBe('api');
  });
});

/* ==================================================================
   D · 幂等
   ================================================================== */
describe('D · 补齐逻辑的幂等性', () => {
  it('D1 · 字段已存在时补齐逻辑不重复添加、不改变已有定义', () => {
    // 造一个「pubs 表存在但缺 v6 某几列」的库（模拟 v6 部分执行成功）
    const file = newStorePath('d1.db');
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE pubs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT, platform TEXT,
        title TEXT, body TEXT, tags TEXT, time TEXT, created_at TEXT,
        platform_id TEXT DEFAULT ''
      );
    `);
    db.exec("INSERT INTO pubs (work_id, platform, title, platform_id) VALUES ('w1','GitHub','旧记录','github')");
    db.exec('PRAGMA user_version = 11');
    db.close();

    const mod = loadStore();
    const store = new mod.Store(file);
    expect(store.mode).toBe('sqlite');
    expect(readUserVersion(file)).toBe(12);

    const cols = readPubCols(file);
    expect(cols.length).toBe(17);
    expect(new Set(cols).size).toBe(cols.length);
    // 原有 platform_id 的定义不变（DEFAULT '' 保持）
    expect(readColDef(file, 'platform_id').dflt).toBe("''");
    // 原有数据不变
    expect(readPubCount(file)).toBe(1);
  });

  it('D2 · 对已含全部 17 列的库重复执行 v12 迁移函数 → 无副作用', () => {
    const file = newStorePath('d2.db');
    makeV11Pubs(file);
    const mod = loadStore();
    new mod.Store(file);           // 已经迁到 v12
    const before = readPubCols(file);

    // 再次直接调用 v12 的 up()（模拟幂等重跑）
    const m12 = mod.migrations.filter(function (m) { return m.version === 12; })[0];
    const db = new DatabaseSync(file);
    expect(function () {
      m12.up({
        exec: function (sql) { return db.exec(sql); },
        all: function (sql) { return db.prepare(sql).all(); }
      });
    }).not.toThrow();
    db.close();

    expect(readPubCols(file)).toEqual(before);
    expect(readPubCount(file)).toBe(2);
  });
});

/* ==================================================================
   E · 失败回滚
   ================================================================== */
describe('E · 补齐过程中的失败回滚', () => {
  it('E1 · 补齐 v6 六列时注入真实错误 → 整个 v12 事务回滚，uv 不推进，不留残表', () => {
    const file = newStorePath('e1.db');
    makeLegacyNoPubs(file);
    const mod = loadStore();

    // 在补齐 v6 六列的过程中（第 3 列 url）注入真实 SQLite 异常
    const origExec = mod.Store.prototype.exec;
    mod.Store.prototype.exec = function (sql) {
      if (/ADD COLUMN\s+url/i.test(String(sql))) {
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
    expect(String(store.initError || '')).toMatch(/migration v12 failed/);
    // ★ 版本没有推进到 12。
    //   注意：从 user_version=5 出发，迁移循环会**依次**跑 v6..v11（每个版本独立事务），
    //   它们都成功 → 版本推进到 11；只有 v12 失败 → 停在 11。
    //   这正是「每版本一个事务」的正确语义：v12 的失败不会牵连已成功的 v6..v11。
    expect(readUserVersion(file)).toBe(11);
    // ★ 补建的 pubs 表与已补的列**一起回滚**（表也不该留下）
    const db = new DatabaseSync(file, { readOnly: true });
    const hasPubs = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name='pubs'").get().c;
    db.close();
    expect(hasPubs).toBe(0);
  });

  it('E2 · 补齐 v6 六列之后、v12 三列时注入错误 → 已补的六列一起回滚', () => {
    const file = newStorePath('e2.db');
    makeLegacyNoPubs(file);
    const mod = loadStore();

    // 在补 v12 三列时（publish_mode）注入错误
    const origExec = mod.Store.prototype.exec;
    mod.Store.prototype.exec = function (sql) {
      if (/ADD COLUMN\s+publish_mode/i.test(String(sql))) {
        const e = new Error('attempt to write a readonly database');
        e.code = 'SQLITE_READONLY';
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
    // ★ 已补齐的 v6 六列 + 补建的 pubs 表全部回滚
    const db = new DatabaseSync(file, { readOnly: true });
    const hasPubs = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name='pubs'").get().c;
    db.close();
    expect(hasPubs).toBe(0);
  });

  it('E3 · 修复故障后重新初始化 → 迁移成功（uv=12，v1+v6+v12 字段齐全，可写入）', () => {
    const file = newStorePath('e3.db');
    makeLegacyNoPubs(file);
    const mod = loadStore();

    // ① 首次失败
    const origExec = mod.Store.prototype.exec;
    mod.Store.prototype.exec = function (sql) {
      if (/ADD COLUMN\s+url/i.test(String(sql))) {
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

    // ② 修复故障 → 重新初始化
    const store2 = new mod.Store(file);
    expect(store2.mode).toBe('sqlite');
    expect(readUserVersion(file)).toBe(12);

    const cols = readPubCols(file);
    V1_FIELDS.concat(V6_FIELDS.map(function (f) { return f.name; }))
      .concat(V12_FIELDS)
      .forEach(function (name) { expect(cols).toContain(name); });

    // ③ 迁移后能真正写入
    const r = store2.addPub({
      work_id: 'legacy-1', platform: 'GitHub', platform_id: 'github',
      title: '重试后写入', body: 'b', tags: '', time: '2026-11-20T12:00:00.000Z',
      status: 'ok', url: '', error: '', video_id: '', pub_key: 'retry-1',
      batch_id: 'pb_retry', publish_mode: 'api', publish_account: 'acc'
    });
    expect(r).toBeTruthy();
    expect(store2.listPubs().length).toBe(1);
    expect(store2.listPubs()[0].platform_id).toBe('github');
  });
});
