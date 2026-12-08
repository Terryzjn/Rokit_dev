'use strict';
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const os = require('os');

const dbPath = path.join(os.tmpdir(), 'verify-' + Date.now() + '.db');
try {
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE works (id TEXT PRIMARY KEY)");
  db.exec("INSERT INTO works VALUES ('a')");
  db.close();
  console.log('written to', dbPath);

  const db2 = new DatabaseSync(dbPath);
  console.log('re-opened:', db2.prepare('SELECT * FROM works').all());
  db2.close();
  fs.unlinkSync(dbPath);
  console.log('OK');
} catch (e) {
  console.error('FAIL', e);
  process.exit(1);
}
