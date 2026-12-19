const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');

test('staff login creates revocable sessions and rejects inactive users and cross-origin requests', async () => {
  const { hashManagementPassword, handleManagementAuth } = await import('../cloud-portal/management-auth.mjs');
  const db = new sqlite3.Database(':memory:');
  const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function(error) { error ? reject(error) : resolve({ meta: { changes: this.changes } }); }));
  const first = (sql, params = []) => new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row || null)));
  const exec = sql => new Promise((resolve, reject) => db.exec(sql, error => error ? reject(error) : resolve()));
  const env = { DB: { prepare: sql => ({ bind: (...args) => ({ first: () => first(sql, args), run: () => run(sql, args) }) }) } };
  const url = 'https://labsheild.example/api/management/session';
  const login = (username, password, origin = 'https://labsheild.example') => new Request(url, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.1' }, body: JSON.stringify({ username, password }) });
  try {
    await exec('PRAGMA foreign_keys = ON');
    await exec(fs.readFileSync(path.join(__dirname, '../cloud-portal/management-schema.sql'), 'utf8'));
    const hash = await hashManagementPassword('test-password-123');
    assert.doesNotMatch(hash, /test-password-123/);
    await run("INSERT INTO management_accounts(username,password_hash,role) VALUES ('ExampleOwner',?,'owner')", [hash]);
    assert.equal((await handleManagementAuth(login('ExampleOwner', 'test-password-123', 'https://evil.example'), env)).status, 403);
    assert.equal((await handleManagementAuth(login('ExampleOwner', 'wrong-password'), env)).status, 401);
    const valid = await handleManagementAuth(login('exampleowner', 'test-password-123'), env);
    assert.equal(valid.status, 200);
    const cookie = valid.headers.get('set-cookie');
    assert.match(cookie, /Secure; HttpOnly; SameSite=Strict/);
    const token = cookie.split(';')[0];
    const stored = await first('SELECT session_hash FROM management_sessions');
    assert.notEqual(stored.session_hash, token.split('=')[1]);
    const authenticated = await handleManagementAuth(new Request(url, { headers: { cookie: token } }), env);
    assert.equal((await authenticated.json()).account.role, 'owner');
    assert.equal((await handleManagementAuth(new Request(url, { headers: { cookie: token } }), env, Date.now() + 9 * 60 * 60 * 1000)).status, 401);
    await run("UPDATE management_accounts SET active = 0 WHERE username = 'ExampleOwner'");
    assert.equal((await handleManagementAuth(new Request(url, { headers: { cookie: token } }), env)).status, 401);
    for (let attempt = 0; attempt < 8; attempt++) await handleManagementAuth(login('anotheruser', 'wrong-password'), env);
    assert.equal((await handleManagementAuth(login('anotheruser', 'wrong-password'), env)).status, 429);
    await run("UPDATE management_accounts SET active = 1 WHERE username = 'ExampleOwner'");
    const logout = await handleManagementAuth(new Request(url, { method: 'DELETE', headers: { origin: 'https://labsheild.example', cookie: token } }), env);
    assert.equal(logout.status, 200);
    assert.equal((await handleManagementAuth(new Request(url, { headers: { cookie: token } }), env)).status, 401);
  } finally { await new Promise(resolve => db.close(resolve)); }
});
