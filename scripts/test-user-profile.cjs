const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ROLES, PERMISSIONS } = require('../src/config/constants');

test('staff manage only their own profile while authorized admins can view the updated record', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, get } = require('../src/db/helpers');
  let server;
  try {
    await require('../src/db/init').initializeDatabase();
    await run("UPDATE business_settings SET subscription_expires_on = '2099-12-31'");
    const { hashPassword, createSession, authenticate } = require('../src/services/authService');
    await run("INSERT INTO users (id, username, password, role, full_name, employee_code, active, permissions) VALUES (99001,'sample-staff',?,'receptionist','Sample Staff','EMP-99001',1,'[]')", [hashPassword('old-password')]);
    const staff = await get('SELECT * FROM users WHERE id=99001');
    const staffToken = await createSession(staff), otherStaffToken = await createSession(staff);
    const admin = await get("SELECT * FROM users WHERE role = ? ORDER BY id LIMIT 1", [ROLES.SUPERADMIN]);
    assert.ok(admin);
    const adminToken = await createSession(admin);
    const app = require('../src/app').createApp();
    server = await new Promise(resolve => { const s=app.listen(0,'127.0.0.1',() => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    async function call(path, token, method='GET', body) {
      const response = await fetch(base+path,{method, headers:{...(token?{authorization:`Bearer ${token}`}:{ }),'content-type':'application/json'}, ...(body===undefined?{}:{body:JSON.stringify(body)})});
      return { status:response.status, body:await response.json() };
    }
    assert.equal((await call('/api/auth/profile')).status,401);
    const own = await call('/api/auth/profile',staffToken);
    assert.equal(own.status,200);
    assert.equal(own.body.user.employee_code,'EMP-99001');
    assert.equal(own.body.user.password,undefined);
    assert.equal((await call(`/api/users/${admin.id}`,staffToken)).status,403);
    assert.equal((await call('/api/auth/profile/password',staffToken,'POST',{currentPassword:'incorrect',newPassword:'new-password'})).status,403);
    assert.equal((await call('/api/auth/profile/password',staffToken,'POST',{currentPassword:'old-password',newPassword:'short'})).status,400);
    assert.equal((await call('/api/auth/profile/image',staffToken,'PATCH',{profileImage:'data:image/svg+xml;base64,PHN2Zz4='})).status,400);
    const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWXkAAAAASUVORK5CYII=';
    assert.equal((await call('/api/auth/profile/image',staffToken,'PATCH',{profileImage:png,id:admin.id,role:'superadmin'})).status,200);
    assert.equal((await get('SELECT profile_image FROM users WHERE id=99001')).profile_image,png);
    assert.notEqual((await get('SELECT profile_image FROM users WHERE id=?',[admin.id])).profile_image,png);
    assert.equal((await call('/api/auth/profile/password',staffToken,'POST',{currentPassword:'old-password',newPassword:'new-password'})).status,200);
    assert.equal(await authenticate('sample-staff','old-password'),null);
    assert.ok(await authenticate('sample-staff','new-password'));
    assert.equal((await get('SELECT role FROM users WHERE id=99001')).role,ROLES.RECEPTIONIST);
    assert.equal((await call('/api/auth/me',staffToken)).status,200);
    assert.equal((await call('/api/auth/me',otherStaffToken)).status,401);
    const adminView=await call('/api/users/99001',adminToken);
    assert.equal(adminView.status,200);
    assert.equal(adminView.body.user.profile_image,png);
    assert.ok(adminView.body.user.password_changed_at);
    assert.equal(adminView.body.user.password,undefined);
    assert.ok(adminView.body.user.permissions instanceof Array);
    assert.ok(admin.permissions.includes(PERMISSIONS.MANAGE_USERS));
    const audit=await get("SELECT meta FROM logs WHERE action='profile_password_changed' ORDER BY created_at DESC LIMIT 1");
    assert.equal(audit.meta,null);
    assert.equal((await call('/api/auth/profile/image',staffToken,'PATCH',{profileImage:null})).status,200);
    assert.equal((await get('SELECT profile_image FROM users WHERE id=99001')).profile_image,null);
  } finally {
    if (server) await new Promise(resolve=>server.close(resolve));
    await connection.closeDatabase();
  }
});
