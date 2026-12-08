'use strict';
// Verification script: simulates the "logical v5 but physical missing columns"
// scenario and verifies the defensive schema repair in store.js.
const fs = require('fs');
const path = require('path');
const os = require('os');
const Module = require('module');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-verify-'));
const dbPath = path.join(tmpDir, 'simulated.db');

function setRequireCache(id, exports) {
  require.cache[id] = {
    id,
    filename: id,
    loaded: true,
    exports,
    children: [],
    paths: [],
    path: undefined,
  };
}

// Force better-sqlite3 require() to throw so store.js falls back to node-sqlite
delete require.cache[require.resolve('better-sqlite3')];
const origLoad = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'better-sqlite3') throw new Error('forced-fallback-to-node-sqlite');
  return origLoad.apply(this, arguments);
};

try {
  // 1) Build a "logical v5 but physical pre-v3" database via node-sqlite directly
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE works (
      id TEXT PRIMARY KEY, name TEXT, type TEXT, intro TEXT, url TEXT,
      status TEXT, queue TEXT, star INTEGER DEFAULT 0, dl INTEGER DEFAULT 0,
      play TEXT DEFAULT '0', next TEXT, created_at TEXT, updated_at TEXT
    );
    INSERT INTO works (id, name, type, url, star, dl)
      VALUES ('old1', '老作品 A', '效率工具', 'https://github.com/u/old1', 42, 17);
    INSERT INTO works (id, name, type, url, star, dl)
      VALUES ('old2', '老作品 B', '笔记工具', 'https://github.com/u/old2', 5, 0);
    PRAGMA user_version = 5;
  `);
  const preCols = raw.prepare('PRAGMA table_info(works)').all();
  console.log('[before] user_version:', raw.prepare('PRAGMA user_version').get().user_version);
  console.log('[before] works cols:', preCols.map(c => c.name).join(','));
  const preWorks = raw.prepare('SELECT id, name, star, dl FROM works').all();
  console.log('[before] pre-works count:', preWorks.length);
  raw.close();

  // 2) Load real Store; better-sqlite3 will throw → fallback to node-sqlite
  const { Store } = require('../electron/store');
  const store = new Store(dbPath);
  console.log('\n[after Store init] mode:', store.mode, 'driver:', store.driver);

  // 3) Verify schema now has yt_url / yt_views / yt_updated_at
  const postCols = store.all('PRAGMA table_info(works)');
  const colNames = postCols.map(c => c.name);
  console.log('[after Store init] works cols:', colNames.join(','));

  for (const need of ['yt_url', 'yt_views', 'yt_updated_at', 'queue_state', 'priority', 'launched_at', 'last_active_at', 'visitors']) {
    if (colNames.indexOf(need) >= 0) {
      console.log('  ✓ column present:', need);
    } else {
      console.log('  ✗ MISSING column:', need);
      process.exit(2);
    }
  }

  // 4) Verify pre-existing rows are intact (idempotent, no data loss)
  const works = store.listWorks();
  console.log('\n[after Store init] works count:', works.length);
  works.forEach(w => console.log('  -', w.id, '|', w.name, '| star=', w.star, 'dl=', w.dl));
  if (works.length !== 2) {
    console.log('  ✗ expected 2 existing rows, got', works.length);
    process.exit(3);
  }
  const old1 = works.find(w => w.id === 'old1');
  if (!old1 || old1.name !== '老作品 A' || Number(old1.star) !== 42 || Number(old1.dl) !== 17) {
    console.log('  ✗ old1 data corrupted:', old1);
    process.exit(4);
  }
  console.log('  ✓ pre-existing rows preserved with original star/dl/name');

  // 5) saveWork + yt round-trip
  const saved = store.saveWork({
    id: 'new1',
    name: '新作品',
    type: 'AI 应用',
    url: 'https://github.com/u/new1',
    yt_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    yt_views: 12345,
    yt_updated_at: '2026-10-11T10:00:00Z'
  });
  if (!saved || !saved.id) {
    console.log('  ✗ saveWork returned no row:', saved);
    process.exit(5);
  }
  console.log('\n[after saveWork] new1:', { id: saved.id, yt_url: saved.yt_url, yt_views: saved.yt_views });
  if (saved.yt_url !== 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' || Number(saved.yt_views) !== 12345) {
    console.log('  ✗ yt_url/yt_views not persisted');
    process.exit(6);
  }

  // 6) Restart simulation: re-open DB and verify persistence
  const store2 = new Store(dbPath);
  const reloaded = store2.listWorks();
  const new1 = reloaded.find(w => w.id === 'new1');
  console.log('\n[after restart] new1:', new1 && { yt_url: new1.yt_url, yt_views: new1.yt_views });
  if (!new1 || new1.yt_url !== 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' || Number(new1.yt_views) !== 12345) {
    console.log('  ✗ restarted store did not round-trip yt_url/yt_views');
    process.exit(7);
  }
  const old1R = reloaded.find(w => w.id === 'old1');
  if (!old1R || Number(old1R.star) !== 42 || Number(old1R.dl) !== 17) {
    console.log('  ✗ restart lost pre-existing row data');
    process.exit(8);
  }
  console.log('  ✓ restart round-trip: yt_url + yt_views persist, old rows unchanged');

  console.log('\nALL VERIFY PASSED ✓');
} catch (e) {
  console.error('VERIFY FAILED:', e && e.stack || e);
  process.exit(1);
} finally {
  // cleanup
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + ext); } catch (_) {}
  }
  try { fs.rmdirSync(tmpDir); } catch (_) {}
}
