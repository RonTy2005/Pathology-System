const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

async function main() {
  await app.whenReady();
  const root = path.resolve(__dirname, '../frontend');
  const user = { id: 7, username: 'sample', role: 'receptionist', permissions: ['manage_patients', 'assign_collection_cases'] };
  const submissions = [];
  const associate = { id: 15, name: 'Test Partner', associate_code: 'ASC-0015', associate_type: 'partner', active: 1 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost').pathname;
    if (url.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json');
      const send = value => res.end(JSON.stringify(value));
      if (url === '/api/auth/me') return send({ user });
      if (url === '/api/auth/profile') return send({ user, facility: { businessName: 'Sample Centre' } });
      if (url === '/api/settings/branding') return send({ businessName: 'Sample Centre' });
      if (url === '/api/collection-requests/assignees') {
        return send({ assignees: [{ name: 'Test Collector', username: 'test1', role: 'agent' }] });
      }
      if (url === '/api/collection-requests' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        return req.on('end', () => { submissions.push(JSON.parse(body)); send({ patientCode: 'TEST-1' }); });
      }
      if (url === '/api/collection-requests') return send({ requests: [] });
      if (url === '/api/associates') return send({ associates: [associate] });
      if (url === '/api/associates/15' && req.method === 'PATCH') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        return req.on('end', () => { associate.name = JSON.parse(body).name; send({ ok: true }); });
      }
      return send({ users: [], tests: [], visits: [], doctors: [], associates: [], categories: [], logs: [], overview: {} });
    }
    const file = path.resolve(root, '.' + url);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    let body = fs.readFileSync(file);
    if (url.endsWith('.html')) {
      body = body.toString().replace('<head>', `<head><script>localStorage.setItem("labUser",${JSON.stringify(JSON.stringify(user))});localStorage.setItem("labToken","sample");</script>`);
    }
    res.setHeader('Content-Type', url.endsWith('.js') ? 'application/javascript' : url.endsWith('.css') ? 'text/css' : 'text/html');
    res.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({ show: false, width: 1366, height: 768, webPreferences: { sandbox: true } });
  let session = 0;
  const load = page => {
    const url = new URL(page, 'http://127.0.0.1:' + server.address().port);
    url.searchParams.set('session', ++session);
    return win.loadURL(url.href);
  };
  const run = source => win.webContents.executeJavaScript(source);
  async function waitFor(condition) {
    for (let n = 0; n < 100; n++) {
      if (await run('Boolean(' + condition + ')')) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Timed out waiting for ' + condition);
  }
  try {
    for (const [role, page, back] of [
      ['receptionist', 'reception.html#new-visit', '#new-visit'],
      ['admin', 'admin.html', '#window-overview'],
    ]) {
      user.role = role;
      await load(page);
      await waitFor('document.querySelector("[data-collection-request-launcher]")');
      const original = win.webContents.getURL();
      await run('document.querySelector("[data-collection-request-launcher]").click()');
      await waitFor('document.querySelector(".profile-workspace-frame").contentDocument?.querySelector("#collectionForm select[name=assigneeUsername]")?.options.length === 2');
      assert.equal(win.webContents.getURL(), original);
      assert.equal(await run(`!!document.querySelector('.sidebar-nav [data-collection-request-launcher].active')?.offsetWidth`), true);
      assert.equal(await run(`document.querySelector('.profile-workspace-frame').contentDocument.querySelectorAll('.sidebar, #logoutBtn, #collectionBack').length`), 0);
      assert.equal(await run(`document.querySelector('.profile-workspace-frame').contentDocument.querySelector('#collectionForm').offsetWidth > 0`), true);
      if (role === 'receptionist') {
        await run(`{
          const form = document.querySelector('.profile-workspace-frame').contentDocument.querySelector('#collectionForm');
          form.elements.name.value = 'Example patient';
          form.elements.assigneeUsername.value = 'test1';
          form.requestSubmit();
        }`);
        await waitFor(`document.querySelector('.profile-workspace-frame').contentDocument.querySelector('#collectionMessage').textContent.includes('TEST-1')`);
        assert.equal(submissions.length, 1);
        assert.equal(submissions[0].assigneeUsername, 'test1');
      }
      await run(`document.querySelector('[data-profile-link]').click()`);
      await waitFor(`document.querySelector('.profile-workspace-frame').contentDocument?.querySelector('#profileContent')?.hidden === false`);
      await run(`document.querySelector('[data-collection-request-launcher]').click()`);
      await waitFor(`document.querySelector('.profile-workspace-frame').contentDocument?.querySelector('#collectionForm')?.offsetWidth`);
      await run(`document.querySelector('.sidebar-nav a[href="${back}"]').click()`);
      assert.equal(await run(`document.querySelector('.profile-workspace').hidden`), true);
      assert.equal(await run(`document.querySelector('${back}').offsetWidth > 0`), true);
    }
    user.role = 'na';
    user.permissions = ['assign_collection_cases'];
    await load('collection-requests.html');
    assert.equal(await run(`!!document.querySelector('.sidebar [data-collection-request-launcher].active')?.offsetWidth && document.querySelector('#collectionBack').hidden && !!document.querySelector('#collectionForm').offsetWidth`), true);
    user.permissions = ['manage_patients'];
    await load('reception.html#new-visit');
    assert.equal(await run(`document.querySelectorAll('[data-collection-request-launcher]').length`), 0);
    const link = `document.querySelector('.sidebar-nav a[href$="#window-associate-setup"]')`;
    const frameDoc = `document.querySelector('.profile-workspace-frame').contentDocument`;
    assert.equal(await run(link + '.hidden'), true);
    for (const role of ['receptionist', 'blood_sample_technician', 'na']) {
      user.role = role;
      user.permissions = ['manage_patients', 'manage_associates'];
      await load('reception.html#new-visit');
      await run(link + ".closest('details').open = true");
      assert.equal(await run(link + '.offsetWidth > 0'), true);
      await run(link + '.click()');
      await waitFor(frameDoc + '?.querySelector("[data-edit-associate]")?.offsetWidth');
      assert.equal(await run(link + '.offsetWidth > 0'), true);
      assert.equal(await run(frameDoc + '.querySelector(".sidebar").offsetWidth'), 0);
      assert.equal(await run(frameDoc + '.querySelectorAll("[data-delete-associate],[data-ledger-associate]").length'), 0);
      assert.equal(await run(frameDoc + '.querySelector("#associateForm").hidden'), true);
      await run(`{
        const doc = ${frameDoc};
        doc.querySelector("[data-edit-associate]").click();
        doc.querySelector("#associateName").value = "Partner ${role}";
        doc.querySelector("#saveAssociateBtn").click();
      }`);
      await waitFor(frameDoc + '.querySelector("#associateList").textContent.includes("Partner ' + role + '")');
      assert.equal(associate.name, 'Partner ' + role);
      await run(`document.querySelector('.sidebar-nav a[href="#new-visit"]').click()`);
      assert.equal(await run(`document.querySelector('.profile-workspace').hidden`), true);
    }
    user.permissions = ['manage_associates'];
    await load('admin.html#window-overview');
    await waitFor('document.querySelector("[data-edit-associate]")?.offsetWidth');
    assert.equal(await run(link + '.offsetWidth > 0'), true);
    assert.equal(await run(`document.querySelectorAll('.sidebar-nav a[href^="#window-"]:not([hidden])').length`), 1);
    await run(`{
      const user = { ...getUser(), permissions: [] };
      localStorage.setItem("labUser", JSON.stringify(user));
      showPermissionNavigation();
      document.dispatchEvent(new CustomEvent("labshield:session-updated", { detail: { user } }));
    }`);
    assert.equal(await run(link + '.hidden && document.querySelector("#window-associate-setup").hidden'), true);
    assert.equal(await run('document.querySelector("#associateList").childElementCount'), 0);
    user.permissions = ['manage_tests'];
    await load('admin.html#window-associate-setup');
    assert.equal(await run(link + '.hidden && document.querySelector("#window-associate-setup").hidden'), true);
    user.role = 'manager';
    user.permissions = ['manage_associates'];
    user.accessControls = { add_associate: true };
    await load('admin.html#window-associate-setup');
    await waitFor('document.querySelector("[data-delete-associate]")?.offsetWidth');
    assert.equal(await run('!!document.querySelector("[data-ledger-associate]")?.offsetWidth && !document.querySelector("#associateForm").hidden'), true);
    console.log('Collection assignment and delegated associate management checks passed.');
  } finally {
    win.destroy();
    server.close();
  }
}

main().then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
