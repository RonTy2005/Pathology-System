// Run with Node. Use a real SQLite-backed app and an isolated Electron client.
const assert = require('node:assert/strict');

async function startServer() {
  const db = require('../src/db/connection');
  await db.switchDatabasePath(':memory:');
  const { run, get } = require('../src/db/helpers');
  const { hashPassword } = require('../src/services/authService');
  const { getBillBundle } = require('../src/routes/visitRoutes');
  const { buildBillHtml } = require('../src/utils/billFormatter');
  let server;
  try {
    await require('../src/db/init').initializeDatabase();
    await run("UPDATE business_settings SET subscription_expires_on='2099-12-31'");
    const tech = await run(`INSERT INTO users(username,password,full_name,role,active,permissions)
      VALUES ('entry-test',?,'Entry test','blood_sample_technician',1,'["edit_patient_entries"]')`, [hashPassword('fixture')]);
    const patient = await run("INSERT INTO patients(patient_code,name,age,gender) VALUES ('P-1','Example Patient',32,'Female')");
    const doctor = await run("INSERT INTO doctors(name,active) VALUES ('Dr Original',1)");
    await run("INSERT INTO doctors(name,active) VALUES ('Dr Replacement',1)");
    const old = await run("INSERT INTO tests(name,price,active) VALUES ('Old investigation',200,1)");
    const replacement = await run("INSERT INTO tests(name,price,active) VALUES ('Replacement assay',150,1)");
    const visit = await run(`INSERT INTO visits(bill_no,patient_id,doctor_id,subtotal,total,amount_paid,payment_status,payment_mode,created_by)
      VALUES ('B-1',?,?,200,200,200,'paid','cash',?)`, [patient.id, doctor.id, tech.id]);
    await run('INSERT INTO visit_tests(visit_id,test_id) VALUES (?,?)', [visit.id, old.id]);
    const app = require('../src/app').createApp();
    server = await new Promise(resolve => {
      const listener = app.listen(0,'127.0.0.1', () => resolve(listener));
    });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = require('node:child_process').spawn(require('electron'), [__filename, String(server.address().port)],
      { env, stdio: 'inherit', windowsHide: true });
    assert.equal(await new Promise((resolve, reject) => child.on('exit', resolve).on('error', reject)), 0);
    const bill = await getBillBundle(visit.id);
    assert.deepEqual(bill.tests.map(t => [t.test_id, t.price]), [[replacement.id, 83.25]]);
    assert.equal(bill.doctor.name, 'Dr Replacement');
    assert.deepEqual([bill.visit.total, bill.visit.amount_paid, bill.visit.amount_due], [83.25,200,0]);
    assert.equal((await get('SELECT price FROM tests WHERE id=?',[replacement.id])).price,150);
    const html = buildBillHtml(bill);
    assert.match(html, /Replacement assay/);
    assert.doesNotMatch(html, /Old investigation/);
    assert.match(html, /Dr Replacement/);
    assert.match(html, /Rs\. 83\.25/);
    console.log('Technician replacement, price, doctor and reprinted bill passed.');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.closeDatabase();
  }
}

async function checkEditor() {
  const { app, BrowserWindow } = require('electron');
  await app.whenReady();
  const win = new BrowserWindow({show:false, width:1366, height:768, webPreferences:{partition:'visit-replacement',backgroundThrottling:false}});
  const base = 'http://127.0.0.1:' + process.argv[2];
  const run = code => win.webContents.executeJavaScript(code);
  await win.loadURL(base + '/login.html');
  await run(`API.request('/api/auth/login',{method:'POST',body:JSON.stringify({username:'entry-test',password:'fixture'})}).then(saveSession)`);
  await win.loadURL(base + '/reception.html#patient-management');
  await run(`(async () => {
    const el = selector => document.querySelector(selector);
    const wait = async (selector) => {
      for (let i=0; i<150; i++) {
        if (el(selector)) return el(selector);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw Error(selector + ' timed out. ' + el('#patientEditMessage').textContent);
    };
    const input = (selector, value) => {
      const field = el(selector);
      if (!field.offsetWidth || field.disabled || field.readOnly) throw Error('Unavailable field ' + selector);
      field.focus();
      field.value = value;
      field.dispatchEvent(new Event('input',{bubbles:true}));
    };
    const open = async () => {
      await reloadPatientSearch();
      (await wait('[data-patient-id]')).click();
      await wait('#savePatientEditBtn:enabled');
    };
    const save = async () => {
      el('#savePatientEditBtn').click();
      await wait('#patientEditForm[hidden]');
    };
    await open();
    if (el('#editDoctorSearch').value !== 'Dr Original') throw Error('Missing doctor');
    input('#existingVisitTests [data-visit-price]', '175.50');
    el('[data-remove-existing-test]').click();
    el('[data-undo-removal]').click();
    if (el('#existingVisitTests [data-visit-price]').value !== '175.50') throw Error('Undo lost price');
    el('[data-remove-existing-test]').click();
    el('#savePatientEditBtn').click();
    if (el('#patientEditForm').hidden || !el('#visitEditNotice').textContent.includes('replacement')) throw Error('Missing replacement prompt');
    input('#editTestSearch','Replacement assay');
    (await wait('[data-edit-test-id]')).click();
    input('#editSelectedTests [data-visit-price]', '97.50');
    input('#editDoctorSearch','Dr Replacement');
    (await wait('#editDoctorResults [data-doctor-id]')).click();
    await save();
    await open();
    if (el('#editDoctorSearch').value !== 'Dr Replacement' || el('#existingVisitTests [data-visit-price]').value !== '97.5') {
      throw Error('Replacement did not persist');
    }
    input('#existingVisitTests [data-visit-price]', '83.25');
    await save();
  })()`);
  win.destroy();
}

if (process.versions.electron) {
  checkEditor().then(() => require('electron').app.exit(0), error => { console.error(error); require('electron').app.exit(1); });
} else {
  startServer().catch(error => { console.error(error); process.exitCode = 1; });
}
