const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sqlite3 = require('sqlite3');

test('cloud account creation is tenant scoped, audited and globally unique', async () => {
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  const db = new sqlite3.Database(':memory:');
  const exec = sql => new Promise((resolve, reject) => db.exec(sql, error => error ? reject(error) : resolve()));
  const run = (sql, args = []) => new Promise((resolve, reject) => db.run(sql, args, function(error) { error ? reject(error) : resolve({ meta: { changes: this.changes } }); }));
  const first = (sql, args = []) => new Promise((resolve, reject) => db.get(sql, args, (error, row) => error ? reject(error) : resolve(row || null)));
  const all = (sql, args = []) => new Promise((resolve, reject) => db.all(sql, args, (error, rows) => error ? reject(error) : resolve({ results: rows })));
  const prepared = (sql, args = []) => ({ sql, args, bind: (...values) => prepared(sql, values), first: () => first(sql, args), run: () => run(sql, args), all: () => all(sql, args) });
  const env = { MANAGEMENT_ENABLED: '1', DB: { prepare: sql => prepared(sql), batch: async statements => {
    await exec('BEGIN'); try { const results = []; for (const stmt of statements) results.push(await stmt.run()); await exec('COMMIT'); return results; } catch (error) { await exec('ROLLBACK'); throw error; }
  } } };
  const labA = `lab_${'a'.repeat(32)}`, labB = `lab_${'b'.repeat(32)}`;
  const token = id => String(id).repeat(64);
  const post = (id, lab, body, origin = 'https://example.test') => worker.fetch(new Request(`https://example.test/api/management/accounts?labId=${lab}`, { method: 'POST', headers: { cookie: `__Host-labshield_session=${token(id)}`, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);
  try {
    await exec('PRAGMA foreign_keys = ON'); await exec(fs.readFileSync(path.join(__dirname, '../cloud-portal/management-schema.sql'), 'utf8'));
    await run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?),(?,?)', [labA,'A',labB,'B']);
    for (const [id, role, lab, permissions] of [[1,'owner',null,'[]'],[2,'lab_admin',labA,'["manage_users","view_reports"]'],[3,'staff',labA,'[]'],[4,'lab_admin',labA,'[]'],[5,'staff',labA,'["manage_users"]']]) {
      await run('INSERT INTO management_accounts(id,username,password_hash,role,lab_id,permissions_json) VALUES (?,?,?,?,?,?)', [id,`user${id}`,'unused',role,lab,permissions]);
      await run('INSERT INTO management_sessions(session_hash,account_id,expires_at,created_at) VALUES (?,?,?,?)', [createHash('sha256').update(token(id)).digest('hex'),id,Date.now()+60000,Date.now()]);
    }
    const account = { username:'newuser', password:'test-password-123', role:'staff', permissions:['view_reports'] };
    assert.equal((await post(3, labA, account)).status, 403);
    assert.equal((await post(4, labA, account)).status, 403, 'admins need explicit user-management permission');
    assert.equal((await post(5, labA, account)).status, 400, 'users cannot grant permissions they do not have');
    assert.equal((await post(2, labA, account, 'https://evil.example')).status, 403);
    assert.equal((await post(2, labB, account)).status, 201);
    const saved = await first('SELECT username,lab_id,password_hash FROM management_accounts WHERE username = ?', ['newuser']);
    assert.equal(saved.lab_id, labA, 'lab admin cannot choose another lab');
    assert.doesNotMatch(saved.password_hash, /test-password-123/);
    assert.equal((await post(1, labB, { ...account, username:'NEWUSER' })).status, 409);
    assert.equal((await post(2, labA, { ...account, username:'newadmin', role:'lab_admin', permissions:[] })).status, 400);
    assert.equal((await post(5, labA, { ...account, username:'limiteduser', permissions:[] })).status, 201, 'staff with user-management access can create a limited user');
    assert.equal((await post(1, labA, { ...account, username:'collector', role:'agent', permissions:['manage_patients','manage_billing'] })).status, 201);
    assert.equal((await post(1, labA, { ...account, username:'unsafeagent', role:'agent', permissions:['finalize_reports'] })).status, 400);
    assert.equal((await first('SELECT COUNT(*) AS count FROM management_audit')).count, 3);
  } finally { await new Promise(resolve => db.close(resolve)); }
});
