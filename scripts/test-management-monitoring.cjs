const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sqlite3 = require('sqlite3');

test('monitoring isolates labs, permissions, agents and snapshot revisions', async () => {
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  const db = new sqlite3.Database(':memory:');
  const exec = sql => new Promise((resolve, reject) => db.exec(sql, error => error ? reject(error) : resolve()));
  const run = (sql, args = []) => new Promise((resolve, reject) => db.run(sql, args, function(error) { error ? reject(error) : resolve({ meta: { changes: this.changes } }); }));
  const first = (sql, args = []) => new Promise((resolve, reject) => db.get(sql, args, (error, row) => error ? reject(error) : resolve(row || null)));
  const all = (sql, args = []) => new Promise((resolve, reject) => db.all(sql, args, (error, rows) => error ? reject(error) : resolve({ results: rows })));
  const prepared = (sql, args = []) => ({ bind: (...values) => prepared(sql, values), first: () => first(sql, args), run: () => run(sql, args), all: () => all(sql, args) });
  const a = `lab_${'a'.repeat(32)}`, b = `lab_${'b'.repeat(32)}`, absent = `lab_${'c'.repeat(32)}`;
  const credentials = { [a]: 'a'.repeat(64), [b]: 'b'.repeat(64), [absent]: 'c'.repeat(64) };
  const env = { MANAGEMENT_ENABLED: '1', LAB_CREDENTIALS: JSON.stringify(credentials), DB: { prepare: sql => prepared(sql) } };
  const snap = { revision: 1, sourceAt: '2026-12-20T10:00:00.000Z', patientsToday: 7, visitsPending: 2, visitsReported: 5 };
  const upload = (id, credential, payload = snap) => worker.fetch(new Request(`https://example.test/internal/monitoring/${id}`, { method: 'POST', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(payload) }), env);
  const view = token => worker.fetch(new Request('https://example.test/api/management/monitoring', { headers: { cookie: `__Host-labshield_session=${token}` } }), env);
  try {
    await exec('PRAGMA foreign_keys = ON');
    await exec(fs.readFileSync(path.join(__dirname, '../cloud-portal/management-schema.sql'), 'utf8'));
    await run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?),(?,?)', [a, 'Lab A', b, 'Lab B']);
    for (const [id, role, lab, permissions] of [[1, 'owner', null, '[]'], [2, 'staff', a, '["manage_patients"]'], [3, 'agent', a, '[]'], [4, 'lab_admin', b, '["manage_patients","view_reports"]'], [5, 'lab_admin', b, '[]']]) {
      await run('INSERT INTO management_accounts(id,username,password_hash,role,lab_id,permissions_json) VALUES (?,?,?,?,?,?)', [id, `user${id}`, 'unused', role, lab, permissions]);
      const token = String(id).repeat(64);
      await run('INSERT INTO management_sessions(session_hash,account_id,expires_at,created_at) VALUES (?,?,?,?)', [createHash('sha256').update(token).digest('hex'), id, Date.now() + 60000, Date.now()]);
    }
    assert.equal((await upload(a, credentials[b])).status, 403);
    assert.equal((await upload(absent, credentials[absent])).status, 403);
    assert.equal((await upload(a, credentials[a], { ...snap, patientName: 'Do not accept patient details' })).status, 400);
    assert.equal((await upload(a, credentials[a])).status, 200);
    assert.equal((await upload(a, credentials[a])).status, 200);
    assert.equal((await upload(a, credentials[a], { ...snap, patientsToday: 99 })).status, 409);
    assert.equal((await upload(b, credentials[b], { ...snap, patientsToday: 30 })).status, 200);
    const owner = await (await view('1'.repeat(64))).json();
    assert.equal(owner.labs.length, 2);
    const staff = await (await view('2'.repeat(64))).json();
    assert.deepEqual(staff.labs.map(lab => lab.labId), [a]);
    assert.equal(staff.labs[0].patientsToday, 7);
    assert.equal('visitsPending' in staff.labs[0], false);
    assert.equal((await view('3'.repeat(64))).status, 403);
    const admin = await (await view('4'.repeat(64))).json();
    assert.deepEqual(admin.labs.map(lab => lab.labId), [b]);
    assert.equal(admin.labs[0].patientsToday, 30);
    assert.equal((await view('5'.repeat(64))).status, 403, 'a lab admin without permissions has no monitoring access');
  } finally { await new Promise(resolve => db.close(resolve)); }
});
