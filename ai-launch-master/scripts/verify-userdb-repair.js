'use strict';
// Verify defensive schema repair against the actual user database
// (the one in .userdata that has user_version=5 but missing yt_url columns).
const fs = require('fs');
const path = require('path');
const Module = require('module');

const userDbPath = path.join(__dirname, '..', '.userdata', 'ai-launch-master.db');

// Hook Module._load to throw on better-sqlite3 (avoid ABI mismatch in test env)
delete require.cache[require.resolve('better-sqlite3')];
const origLoad = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'better-sqlite3') throw new Error('forced-fallback-to-node-sqlite');
  return origLoad.apply(this, arguments);
};

// First inspect the user DB before any modifications
const { DatabaseSync } = require('node:sqlite');
const raw = new DatabaseSync(userDbPath, { readonly: true });
const before = {
  user_version: raw.prepare('PRAGMA user_version').get().user_version,
  cols: raw.prepare('PRAGMA table_info(works)').all().map(c => c.name),
  workCount: raw.prepare('SELECT COUNT(*) AS n FROM works').get().n
};
raw.close();
console.log('[REAL USER DB BEFORE]');
console.log('  user_version:', before.user_version);
console.log('  works cols:', before.cols.join(','));
console.log('  works count:', before.workCount);

// Now load Store and run schema repair
const { Store } = require('../electron/store');
const store = new Store(userDbPath);

// Inspect after
const after = {
  cols: store.all('PRAGMA table_info(works)').map(c => c.name),
  works: store.listWorks()
};
console.log('\n[REAL USER DB AFTER]');
console.log('  works cols:', after.cols.join(','));
console.log('  works count:', after.works.length);

const need = ['yt_url', 'yt_views', 'yt_updated_at'];
let ok = true;
for (const c of need) {
  if (after.cols.indexOf(c) >= 0) {
    console.log('  ✓', c, 'added');
  } else {
    console.log('  ✗', c, 'STILL MISSING');
    ok = false;
  }
}

// Verify data preservation
if (after.works.length !== before.workCount) {
  console.log('  ✗ row count changed:', before.workCount, '->', after.works.length);
  ok = false;
} else {
  console.log('  ✓ row count preserved:', after.works.length);
}

// Try works:save (the operation that previously failed)
try {
  const r = store.saveWork({ id: '__yt_repair_test__', name: 'verify-only', yt_url: 'https://youtu.be/test' });
  if (r && r.id) {
    console.log('  ✓ works:save now succeeds (was: SqliteError: no such column: yt_url)');
  } else {
    console.log('  ✗ saveWork returned empty row:', r);
    ok = false;
  }
  // cleanup
  store.deleteWork('__yt_repair_test__');
} catch (e) {
  console.log('  ✗ works:save threw:', e && e.message);
  ok = false;
}

process.exit(ok ? 0 : 1);
