const { test } = require('node:test');
const assert = require('node:assert/strict');
const connection = require('../src/db/connection');
const { run, get } = require('../src/db/helpers');
const { ROLES, PERMISSIONS } = require('../src/config/constants');

function invoke(router, method, path, body, user) {
  const route = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route;
  return new Promise((resolve, reject) => {
    let index = 0;
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.body = data; resolve(this); return this; } };
    const req = { user, body, params: {}, query: {} };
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
      'CREATE TABLE users (id INTEGER PRIMARY KEY, full_name TEXT, role TEXT, active INTEGER)',
      'CREATE TABLE patients (id INTEGER PRIMARY KEY, patient_code TEXT, name TEXT, age INTEGER, gender TEXT, phone TEXT, created_at TEXT)',
      'CREATE TABLE doctors (id INTEGER PRIMARY KEY, name TEXT, commission_percent REAL)',
      'CREATE TABLE associates (id INTEGER PRIMARY KEY, name TEXT, associate_code TEXT, active INTEGER)',
      'CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT, code TEXT, category TEXT, price REAL, active INTEGER)',
      'CREATE TABLE test_bundle_items (bundle_test_id INTEGER, component_test_id INTEGER, display_order INTEGER)',
      'CREATE TABLE visits (id INTEGER PRIMARY KEY, bill_no TEXT, patient_id INTEGER, doctor_id INTEGER, subtotal REAL, collection_fee REAL NOT NULL DEFAULT 0, discount REAL, total REAL, amount_paid REAL, amount_due REAL, payment_mode TEXT, payment_status TEXT, associate_id INTEGER, associate_label TEXT, sample_source TEXT, status TEXT, created_by INTEGER, created_at TEXT, patient_portal_token TEXT)',
      'CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER, test_id INTEGER, assigned_to INTEGER, status TEXT, is_outside INTEGER, external_lab_name TEXT, custom_test_name TEXT, custom_test_price REAL)',
      'CREATE TABLE results (id INTEGER PRIMARY KEY, visit_test_id INTEGER, parameter_name TEXT, value TEXT, unit TEXT, normal_range TEXT, reference_value_customized INTEGER, entry_mode TEXT, include_in_report INTEGER, value_bold INTEGER DEFAULT 0, auto_bold INTEGER DEFAULT 0, range_direction TEXT)',
      'CREATE TABLE reports (id INTEGER PRIMARY KEY, visit_id INTEGER, display_received_at TEXT, display_reported_at TEXT, finalized_at TEXT)',
      'CREATE TABLE logs (id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)',
    ]) await run(sql);
    await run("INSERT INTO users VALUES (1, 'Test user', 'receptionist', 1)");
    await run("INSERT INTO tests VALUES (1, 'Test CBC', 'CBC', 'blood', 100, 1)");
    const user = { id: 1, role: ROLES.RECEPTIONIST, permissions: [PERMISSIONS.MANAGE_PATIENTS] };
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
  } finally {
    notifier.notifyCloudSync = oldNotify;
    await connection.closeDatabase();
  }
});
