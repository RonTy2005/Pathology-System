const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { withCloudSnapshotRead } = require('../src/services/cloudSnapshotRead');

test('cloud reads cannot see uncommitted application changes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'labshield-cloud-read-'));
  const filename = path.join(dir, 'test.db');
  const db = new sqlite3.Database(filename);
  const execute = (sql) => new Promise((resolve, reject) => db.run(sql, error => error ? reject(error) : resolve()));
  try {
    await execute('CREATE TABLE visits (id INTEGER PRIMARY KEY, status TEXT)');
    await execute("INSERT INTO visits VALUES (1, 'committed')");
    await execute('BEGIN IMMEDIATE');
    await execute("UPDATE visits SET status = 'uncommitted' WHERE id = 1");
    const row = await withCloudSnapshotRead(filename, reader => reader.get('SELECT status FROM visits WHERE id = 1'));
    assert.equal(row.status, 'committed');
    await execute('ROLLBACK');
  } finally {
    await new Promise(resolve => db.close(resolve));
    await fs.unlink(filename);
    await fs.rmdir(dir);
  }
});
