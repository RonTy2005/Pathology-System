const { test } = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3');
const { linkStaffCollector } = require('../src/services/staffCollectorLink');

test('employee and associate are linked only with both permissions, and the collector login remains pending', async () => {
  const db = new sqlite3.Database(':memory:');
  const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function (error) { error ? reject(error) : resolve({ id: this.lastID, changes: this.changes }); }));
  const get = (sql, params = []) => new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row)));
  const actor = { permissions: ['manage_users', 'manage_associates'], accessControls: { add_associate: true } };
  try {
    await run('CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, full_name TEXT)');
    await run('CREATE TABLE associates (id INTEGER PRIMARY KEY, associate_code TEXT, name TEXT, associate_type TEXT, phone TEXT, commission_percent REAL, active INTEGER, created_at TEXT)');
    await run("CREATE TABLE staff_collector_links (staff_user_id INTEGER PRIMARY KEY, associate_id INTEGER UNIQUE, collector_username TEXT UNIQUE COLLATE NOCASE, online_status TEXT DEFAULT 'pending', created_at TEXT DEFAULT CURRENT_TIMESTAMP)");
    await run("INSERT INTO users VALUES (1,'staff','Staff member'), (2,'other','Other staff'), (3,'third','Third staff')");
    const setup = { mode: 'new', username: 'collector.staff', name: 'Staff member', phone: '123', commissionPercent: 12 };
    await assert.rejects(linkStaffCollector({ run, get, userId: 1, setup, actor: { ...actor, permissions: ['manage_users'] } }), /permissions are required/);
    await assert.rejects(linkStaffCollector({ run, get, userId: 1, setup, actor: { ...actor, accessControls: {} } }), /entry is disabled/);
    assert.equal((await get('SELECT COUNT(*) AS n FROM associates')).n, 0);
    const linked = await linkStaffCollector({ run, get, userId: 1, setup, actor });
    assert.equal(linked.onlineStatus, 'pending');
    assert.equal(linked.username, 'collector.staff');
    assert.equal((await get('SELECT commission_percent FROM associates WHERE id = ?', [linked.associateId])).commission_percent, 0);
    await assert.rejects(linkStaffCollector({ run, get, userId: 2, setup: { ...setup, username: 'COLLECTOR.STAFF' }, actor }), /already in use/);
    await assert.rejects(linkStaffCollector({ run, get, userId: 2, setup: { mode: 'existing', username: 'other.collector', associateId: linked.associateId }, actor }), /already linked/);
    await assert.rejects(linkStaffCollector({ run, get, userId: 2, setup: { ...setup, username: 'STAFF' }, actor }), /already in use/);
    await run("INSERT INTO associates (id, associate_code, name, active, associate_type, commission_percent) VALUES (9, 'ASC-0009', 'Existing', 1, 'collector', 0)");
    const existing = await linkStaffCollector({ run, get, userId: 3, setup: { mode: 'existing', username: 'third.collector', associateId: 9 }, actor });
    assert.equal(existing.associateId, 9);
    await run("INSERT INTO associates (id, associate_code, name, active, associate_type, commission_percent) VALUES (10, 'ASC-0010', 'Commission record', 1, 'collector', 15)");
    await assert.rejects(linkStaffCollector({ run, get, userId: 2, setup: { mode: 'existing', username: 'second.collector', associateId: 10 }, actor }), /commission configured/);
  } finally { await new Promise(resolve => db.close(resolve)); }
});
