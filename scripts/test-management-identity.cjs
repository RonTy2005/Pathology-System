const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');

test('duplicate usernames never merge accounts from different labs', async () => {
  const { checkAccountIdentity } = await import('../cloud-portal/management-identity.mjs');
  const db = new sqlite3.Database(':memory:');
  const exec = sql => new Promise((resolve, reject) => db.exec(sql, e => e ? reject(e) : resolve()));
  const run = (sql, values = []) => new Promise((resolve, reject) => db.run(sql, values, e => e ? reject(e) : resolve()));
  const first = (sql, values) => new Promise((resolve, reject) => db.get(sql, values, (e, row) => e ? reject(e) : resolve(row || null)));
  const d1 = { prepare: sql => ({ bind: (...values) => ({ first: () => first(sql, values) }) }) };
  const labA = `lab_${'a'.repeat(32)}`, labB = `lab_${'b'.repeat(32)}`;
  const keyA = '11111111-1111-4111-8111-111111111111', keyB = '22222222-2222-4222-8222-222222222222';
  try {
    await exec('PRAGMA foreign_keys = ON');
    await exec(fs.readFileSync(path.join(__dirname, '../cloud-portal/management-schema.sql'), 'utf8'));
    await run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?),(?,?)', [labA,'A',labB,'B']);
    await run("INSERT INTO management_accounts(username,password_hash,role,lab_id,source_user_key) VALUES ('SharedName','unchanged','staff',?,?)", [labA,keyA]);
    assert.deepEqual(await checkAccountIdentity(d1, { labId:labA, sourceUserKey:keyA, username:'sharedname' }), { status:'linked' });
    assert.deepEqual(await checkAccountIdentity(d1, { labId:labB, sourceUserKey:keyB, username:'SHAREDNAME' }), { status:'username_conflict' });
    assert.deepEqual(await checkAccountIdentity(d1, { labId:labB, sourceUserKey:keyB, username:'another.name' }), { status:'available' });
    assert.deepEqual(await checkAccountIdentity(d1, { labId:labA, sourceUserKey:keyB, username:'SharedName' }), { status:'username_conflict' });
    const unchanged = await first('SELECT password_hash FROM management_accounts WHERE username = ?', ['SharedName']);
    assert.equal(unchanged.password_hash, 'unchanged');
    await assert.rejects(run("INSERT INTO management_accounts(username,password_hash,role,lab_id,source_user_key) VALUES ('SHAREDNAME','other','staff',?,?)", [labB,keyB]));
  } finally { await new Promise(resolve => db.close(resolve)); }
});
