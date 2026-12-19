const { test } = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3');
const { createCloudStaffIdentity } = require('../src/services/cloudStaffIdentity');
const { DEFAULT_SUPERADMIN_USERNAME } = require('../src/config/constants');

test('offline identity follows the existing account and preserves its exact permissions', async () => {
  const db = new sqlite3.Database(':memory:');
  const run = (sql, args = []) => new Promise((resolve, reject) => db.run(sql, args, function(error) { error ? reject(error) : resolve({ changes: this.changes }); }));
  const get = (sql, args = []) => new Promise((resolve, reject) => db.get(sql, args, (error, row) => error ? reject(error) : resolve(row || null)));
  try {
    await run('CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, password TEXT, role TEXT, full_name TEXT, permissions TEXT, access_controls TEXT, diagnostic_modalities TEXT, active INTEGER)');
    await run("INSERT INTO users VALUES (1,'technician','unchanged','diagnostic_technician','Test User','[\"view_reports\"]','{}','[\"usg\",\"ct\"]',1)");
    await run("INSERT INTO users VALUES (2,?,'unchanged','superadmin','Protected','[]','{}',NULL,1)", [DEFAULT_SUPERADMIN_USERNAME]);
    let sync = createCloudStaffIdentity({ run, get }); await sync.initialize();
    const initial = await sync.describe(1);
    assert.equal(initial.status, 'ready');
    assert.deepEqual(initial.permissions, ['view_reports']);
    assert.deepEqual(initial.modalities, ['usg','ct']);
    assert.equal('password' in initial, false);
    assert.deepEqual(await sync.describe(2), { status:'manual_setup_required' });
    await run("UPDATE users SET username='renamed', permissions='[]', active=0 WHERE id=1");
    sync = createCloudStaffIdentity({ run, get }); await sync.initialize();
    const updated = await sync.describe(1);
    assert.equal(updated.sourceUserKey, initial.sourceUserKey);
    assert.equal(updated.username, 'renamed');
    assert.equal(updated.active, false);
    assert.deepEqual(updated.permissions, []);
    assert.equal((await get('SELECT password FROM users WHERE id=1')).password, 'unchanged');
    assert.equal(await sync.describe(99), null);
  } finally { await new Promise(resolve => db.close(resolve)); }
});
