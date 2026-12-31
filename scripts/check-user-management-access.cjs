// Run with Node so SQLite uses the same native module as the local server.
const assert = require('node:assert/strict');

async function startServer() {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run } = require('../src/db/helpers');
  const { hashPassword } = require('../src/services/authService');
  let server;
  try {
    await require('../src/db/init').initializeDatabase();
    await run("UPDATE business_settings SET subscription_expires_on='2099-12-31'");
    for (const [id, username, role] of [[901, 'owner', 'admin'], [902, 'editor', 'na'], [903, 'staff', 'na']]) {
      await run('INSERT INTO users (id,username,password,full_name,role,active,permissions) VALUES (?,?,?,?,?,1,?)',
        [id, username, hashPassword('test-only'), username, role, id === 903 ? '[]' : '["manage_users"]']);
    }
    const app = require('../src/app').createApp();
    server = await new Promise(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = require('node:child_process').spawn(require('electron'), [__filename, String(server.address().port)],
      { env, stdio: 'inherit', windowsHide: true });
    const status = await new Promise((resolve, reject) => child.on('exit', resolve).on('error', reject));
    assert.equal(status, 0);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await connection.closeDatabase();
  }
}

async function checkWindows() {
  const { app, BrowserWindow } = require('electron');
  await app.whenReady();
  const base = 'http://127.0.0.1:' + process.argv[2];
  const page = base + '/admin.html#window-employee-management';
  async function signIn(partition, username) {
    const win = new BrowserWindow({show:false, width:1366, height:768, webPreferences:{partition, backgroundThrottling:false}});
    const run = code => win.webContents.executeJavaScript(code);
    await win.loadURL(base + '/login.html');
    await run(`API.request('/api/auth/login', {method:'POST', body:JSON.stringify({username:'${username}',password:'test-only'})}).then(saveSession)`);
    const wait = async condition => {
      for (let i = 0; i < 150; i++) {
        if (await run('Boolean(' + condition + ')')) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for ' + condition);
    };
    return { run, wait, open: async () => {
      await win.loadURL(page);
      await wait(`document.querySelector('[data-edit-user="903"]')`);
    }};
  }
  const owner = await signIn('owner', 'owner');
  const client = await signIn('client', 'editor');
  const update = (id, access) => owner.run(`API.request('/api/users/${id}',{method:'PATCH',body:JSON.stringify(${JSON.stringify(access)})})`);
  const grants = {permissions:['manage_users','manage_billing','assign_collection_cases'],accessControls:{multiple_bill_print:true}};
  await update(902, grants);
  const server = await signIn('server', 'editor');
  await Promise.all([client.open(), server.open()]);
  const status = `Array.from(document.querySelectorAll('#userForm input[type=checkbox], #role option'), el => [el.checked, el.disabled])`;
  await client.wait("hasPermission('manage_billing')");
  assert.deepEqual(await client.run(status), await server.run(status), 'Existing client and new server session must have identical controls');
  await client.run(`document.querySelector('[data-edit-user="903"]').click()`);
  await client.wait("document.getElementById('editingUserId').value === '903'");
  await client.run(`document.querySelector('[data-permission="manage_billing"]').click();
    document.querySelector('[data-access-control="multiple_bill_print"]').click();
    document.getElementById('assignCollectionCasesPermission').click();
    document.getElementById('saveUserBtn').click();`);
  await client.wait("!document.getElementById('editingUserId').value");
  const saved = await server.run("API.request('/api/users/903').then(data => data.user)");
  assert.deepEqual(saved.permissions.sort(), ['assign_collection_cases', 'manage_billing']);
  assert.equal(saved.access_controls.multiple_bill_print, true);
  await client.run(`document.querySelector('[data-edit-user="903"]').click()`);
  await client.wait("document.getElementById('editingUserId').value === '903'");
  await client.run(`document.querySelector('[data-permission="manage_users"]').click()`);
  await update(902, {permissions:['manage_users'],accessControls:{}});
  await client.run("window.dispatchEvent(new Event('focus'))");
  await client.wait(`document.querySelector('[data-permission="manage_billing"]').disabled`);
  assert.equal(await client.run(`document.querySelector('[data-permission="manage_users"]').checked`), true,
    'Refreshing the grant limits must preserve other unsaved changes');
  await client.run("document.getElementById('resetUserBtn').click()");
  await client.run(`document.querySelector('[data-edit-user="903"]').click()`);
  await client.wait("document.getElementById('editingUserId').value === '903'");
  for (const selector of ['[data-permission="manage_billing"]','[data-access-control="multiple_bill_print"]','#assignCollectionCasesPermission']) {
    assert.equal(await client.run(`document.querySelector('${selector}').matches(':checked:disabled')`), true, selector);
  }
  await update(902, {role:'admin', permissions:['manage_users']});
  await client.run("document.getElementById('refreshUsersBtn').click()");
  await client.wait(`!document.querySelector('#userForm input[type=checkbox]:disabled, #role option:disabled')`);
  assert.equal(await client.run("document.getElementById('assignCollectionCasesPermission').checked"), true);
  await client.run(`document.querySelectorAll('#permissionGrid input, #accessControlGrid input').forEach(box => {
    if (!box.checked) box.click();
  }); document.getElementById('saveUserBtn').click();`);
  await client.wait("!document.getElementById('editingUserId').value");
  await server.run(`document.querySelector('[data-edit-user="903"]').click()`);
  await server.wait("document.getElementById('editingUserId').value === '903'");
  assert.equal(await server.run(`document.querySelectorAll('#permissionGrid input:not(:checked), #accessControlGrid input:not(:checked), #assignCollectionCasesPermission:not(:checked)').length`), 0);
  await update(902, {permissions:[]});
  await client.run("window.dispatchEvent(new Event('focus'))");
  await client.wait("document.getElementById('window-employee-management').hidden");
  assert.equal(await client.run('document.querySelectorAll("[data-edit-user]").length'), 0);
  console.log('User Management matched across separate client and server sessions.');
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
}

if (process.versions.electron) {
  checkWindows().then(() => require('electron').app.exit(0), error => {
    console.error(error);
    require('electron').app.exit(1);
  });
} else {
  startServer().catch(error => { console.error(error); process.exitCode = 1; });
}
