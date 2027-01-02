const { test } = require('node:test');
const assert = require('node:assert/strict');
const connection = require('../src/db/connection');
const { run, get } = require('../src/db/helpers');
const { ROLES, PERMISSIONS } = require('../src/config/constants');

function invoke(router, method, path, body, user, params = {}) {
  const route = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route;
  return new Promise((resolve, reject) => {
    let index = 0;
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.body = data; resolve(this); return this; } };
    const req = { user, body, params, query: {} };
    const next = error => {
      if (error) return reject(error);
      const layer = route.stack[index++];
      if (!layer) return reject(new Error('No response'));
      Promise.resolve(layer.handle(req, res, next)).catch(reject);
    };
    next();
  });
}

test('backdated registrations retain their billing date but log the actual action time', async () => {
  await connection.switchDatabasePath(':memory:');
  const notifier = require('../src/services/cloudSyncNotifier');
  const oldNotify = notifier.notifyCloudSync;
  notifier.notifyCloudSync = () => {};
  try {
    for (const sql of [
      'CREATE TABLE users (id INTEGER PRIMARY KEY, full_name TEXT, role TEXT, active INTEGER, username TEXT)',
      'CREATE TABLE patients (id INTEGER PRIMARY KEY, patient_code TEXT, name TEXT, age INTEGER, gender TEXT, phone TEXT, created_at TEXT)',
      'CREATE TABLE doctors (id INTEGER PRIMARY KEY, name TEXT, commission_percent REAL)',
      'CREATE TABLE associates (id INTEGER PRIMARY KEY, name TEXT, associate_code TEXT, active INTEGER)',
      'CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT, code TEXT, category TEXT, price REAL, active INTEGER)',
      'CREATE TABLE test_bundle_items (bundle_test_id INTEGER, component_test_id INTEGER, display_order INTEGER)',
      'CREATE TABLE visits (id INTEGER PRIMARY KEY, bill_no TEXT, patient_id INTEGER, doctor_id INTEGER, subtotal REAL, collection_fee REAL NOT NULL DEFAULT 0, discount REAL, total REAL, amount_paid REAL, amount_due REAL, payment_mode TEXT, payment_status TEXT, associate_id INTEGER, associate_label TEXT, sample_source TEXT, status TEXT, created_by INTEGER, created_at TEXT, patient_portal_token TEXT)',
      'CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER, test_id INTEGER, assigned_to INTEGER, status TEXT, is_outside INTEGER, external_lab_name TEXT, custom_test_name TEXT, custom_test_price REAL)',
      'CREATE TABLE results (id INTEGER PRIMARY KEY, visit_test_id INTEGER, parameter_name TEXT, value TEXT, unit TEXT, normal_range TEXT, reference_value_customized INTEGER, entry_mode TEXT, include_in_report INTEGER, value_bold INTEGER DEFAULT 0, auto_bold INTEGER DEFAULT 0, range_direction TEXT)',
      'CREATE TABLE reports (id INTEGER PRIMARY KEY, visit_id INTEGER, display_received_at TEXT, display_reported_at TEXT, finalized INTEGER, finalized_at TEXT)',
      'CREATE TABLE logs (id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)',
    ]) await run(sql);
    await run("INSERT INTO users VALUES (1, 'Test user', 'receptionist', 1, 'test')");
    await run("INSERT INTO tests VALUES (1, 'Test CBC', 'CBC', 'blood', 100, 1)");
    const user = { id: 1, role: ROLES.RECEPTIONIST, permissions: [PERMISSIONS.MANAGE_PATIENTS, PERMISSIONS.BACKDATE_REGISTRATION] };
    const entered = '2020-01-02T10:15:00.000Z';
    const before = Date.now();
    const patientRouter = require('../src/routes/patientRoutes').patientRouter;
    const patient = await invoke(patientRouter, 'post', '/', { name:'Test A', age:30, gender:'Male', registrationTime:entered }, user);
    assert.equal(patient.statusCode, 201);
    assert.equal(patient.body.patient.created_at, entered);
    const patientWithTests = await invoke(patientRouter, 'post', '/', { name:'Test C', age:31, gender:'Male', registrationTime:entered, tests:[{id:1}], paymentMode:'cash' }, user);
    assert.equal(patientWithTests.statusCode, 201);
    assert.equal(patientWithTests.body.visit.created_at, entered);
    const visitRouter = require('../src/routes/visitRoutes').visitRouter;
    const visit = await invoke(visitRouter, 'post', '/', { patient:{name:'Test B', age:25, gender:'Female'}, registrationTime:entered, tests:[{id:1}], paymentMode:'cash' }, user);
    assert.equal(visit.statusCode, 201);
    assert.equal(visit.body.visit.created_at, entered);
    for (const action of ['patient_create', 'patient_register_tests', 'visit_create']) {
      const log = await get('SELECT * FROM logs WHERE action = ?', [action]);
      const recorded = Date.parse(log.created_at.replace(' ', 'T') + 'Z');
      assert.ok(recorded >= before - 1000 && recorded <= Date.now(), `${action} records the actual time`);
      assert.equal(JSON.parse(log.meta).enteredRegistrationTime, entered);
    }

    const original = visit.body.visit;
    const patientId = original.patient_id;
    await run("INSERT INTO visits (patient_id, bill_no, created_at) VALUES (?, 'SECOND-VISIT', ?)", [patientId, entered]);
    const editor = { id: 2, role: ROLES.BLOOD_SAMPLE_TECHNICIAN, permissions: [PERMISSIONS.EDIT_PATIENT_ENTRIES, PERMISSIONS.BACKDATE_REGISTRATION] };
    const editEntry = (body, actor = editor) => invoke(visitRouter, 'post', '/:id/tests', body, actor, { id: original.id });
    const editPatient = (body, actor = user) => invoke(patientRouter, 'patch', '/:id', body, actor, { id: patientId });
    const corrected = '2019-12-30T19:00:00.000Z';
    const correction = { visitId: original.id, registrationTime: corrected };
    const originalEvent = await get("SELECT * FROM logs WHERE action = 'visit_create'");
    const staff = { ...editor, permissions: [PERMISSIONS.MANAGE_PATIENTS, PERMISSIONS.EDIT_PATIENT_ENTRIES, PERMISSIONS.MANAGE_BILLING],
      accessControls: { edit_patient_details: true } };
    const demographics = { name: 'Current patient', age: 30, gender: 'Female' };
    const booking = { patient: { ...demographics, name: 'Current visit' }, tests: [{id:1}], paymentMode: 'cash' };
    const counts = () => get('SELECT (SELECT COUNT(*) FROM patients) AS patients, (SELECT COUNT(*) FROM visits) AS visits, (SELECT COUNT(*) FROM logs) AS logs');
    const initial = await counts();
    for (const role of [ROLES.BLOOD_SAMPLE_TECHNICIAN, ROLES.RECEPTIONIST, ROLES.ADMIN]) {
      const actor = { ...staff, role };
      for (const response of [
        await invoke(patientRouter, 'post', '/', { ...demographics, registrationTime: entered }, actor),
        await invoke(visitRouter, 'post', '/', { ...booking, registrationTime: entered }, actor),
        await editPatient(correction, actor),
        await editEntry({ ...correction, collectionFee: 123 }, actor),
      ]) {
        assert.equal(response.statusCode, 403);
        assert.match(response.body.message, /Back date registration/);
      }
    }
    assert.deepEqual(await counts(), initial);
    assert.deepEqual(await get('SELECT created_at, collection_fee FROM visits WHERE id = ?', [original.id]), {created_at: entered, collection_fee: 0});
    const detailsOnly = { ...editor, permissions: [], accessControls: { edit_patient_details: true } };
    assert.equal((await editEntry(correction, detailsOnly)).statusCode, 403);
    assert.equal((await editPatient(correction, detailsOnly)).statusCode, 403);
    assert.equal((await editPatient(correction, { ...editor, permissions: [PERMISSIONS.MANAGE_PATIENTS, PERMISSIONS.BACKDATE_REGISTRATION] })).statusCode, 403);
    assert.equal((await editPatient({ registrationTime: corrected })).statusCode, 400);
    await assert.rejects(editPatient({ ...correction, visitId: patientWithTests.body.visit.id }), { statusCode: 404 });
    for (const registrationTime of ['', null, 'bad', '2026-02-30T00:00:00Z']) {
      await assert.rejects(editEntry({ registrationTime }), { statusCode: 400 });
    }
    await assert.rejects(editEntry({ registrationTime: corrected, testIds: [999] }), { statusCode: 400 });
    assert.equal((await get('SELECT created_at FROM visits WHERE id = ?', [original.id])).created_at, entered);
    assert.equal(await get("SELECT id FROM logs WHERE action = 'visit_registration_updated'"), undefined);

    const changed = await editEntry({ registrationTime: '2019-12-31T00:30:00+05:30', priceChanges: [] });
    assert.equal(changed.body.visit.created_at, corrected);
    assert.equal(changed.body.visit.amount_paid, original.amount_paid);
    assert.equal(changed.body.visit.bill_no, original.bill_no);
    const bill = await require('../src/routes/visitRoutes').getBillBundle(original.id);
    const print = require('../src/utils/billFormatter').buildBillHtml(bill);
    const local = new Date(corrected);
    const two = value => String(value).padStart(2, '0');
    const bookingDate = [two(local.getDate()),two(local.getMonth()+1),local.getFullYear()].join('/');
    assert.ok(print.includes('Booking date</b><span>' + bookingDate + ' at '));
    const editLog = await get("SELECT * FROM logs WHERE action = 'visit_registration_updated'");
    assert.equal(editLog.user_id, editor.id);
    assert.equal(editLog.entity_id, String(original.id));
    assert.equal(JSON.parse(editLog.meta).previousRegistrationTime, entered);
    assert.equal(JSON.parse(editLog.meta).enteredRegistrationTime, corrected);
    assert.ok(Date.parse(editLog.created_at.replace(' ', 'T') + 'Z') >= before - 1000);
    assert.deepEqual(await get("SELECT * FROM logs WHERE action = 'visit_create'"), originalEvent);
    assert.equal((await get('SELECT created_at FROM patients WHERE id = ?', [patientId])).created_at, entered);
    assert.equal((await get("SELECT created_at FROM visits WHERE bill_no = 'SECOND-VISIT'")).created_at, entered);
    const oldBill = await get('SELECT * FROM visits WHERE id = ?', [original.id]);
    const restored = await editPatient({ ...correction, registrationTime: entered });
    assert.deepEqual(restored.body.visit, { ...oldBill, created_at: entered });
    const combined = await editPatient({ ...correction, collectionFee: 25 }, { ...user, permissions: [...user.permissions, PERMISSIONS.MANAGE_BILLING] });
    assert.equal(combined.body.visit.created_at, corrected);
    assert.equal(combined.body.visit.collection_fee, 25);
    assert.equal((await get("SELECT COUNT(*) AS count FROM logs WHERE action = 'visit_registration_updated'")).count, 3);

    const start = Date.now() - 1000;
    const automaticPatient = await invoke(patientRouter, 'post', '/', demographics, staff);
    const automaticVisit = await invoke(visitRouter, 'post', '/', booking, staff);
    assert.equal(automaticPatient.statusCode, 201);
    assert.equal(automaticVisit.statusCode, 201);
    for (const item of [automaticPatient.body.patient, automaticVisit.body.visit]) {
      const time = Date.parse(item.created_at.replace(' ', 'T').replace(/Z?$/, 'Z'));
      assert.ok(time >= start && time <= Date.now(), 'Use the server time when no date is supplied');
    }
  } finally {
    notifier.notifyCloudSync = oldNotify;
    await connection.closeDatabase();
  }
});
