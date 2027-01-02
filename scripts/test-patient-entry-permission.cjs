const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PERMISSIONS, ROLES } = require('../src/config/constants');

test('user managers can select registration dates and patient-entry editing independently', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const source = fs.readFileSync(require.resolve('../frontend/scripts/admin.js'), 'utf8');
  const labels = source.slice(source.indexOf('const PERMISSION_LABELS = ['), source.indexOf('\nconst PERMISSION_LABEL_MAP'));
  const start = source.lastIndexOf('function renderPermissionGrid(');
  const render = source.slice(start, source.indexOf('\nfunction setPermissionSelection(', start));
  const context = { permissionGrid: { innerHTML: '' }, isAdminRole: () => true, hasPermission: () => true, document: { getElementById: () => null } };
  vm.runInNewContext(`${labels}\n${render}\nrenderPermissionGrid('admin', ['edit_patient_entries']);`, context);
  assert.match(context.permissionGrid.innerHTML, /data-permission="edit_patient_entries" checked/);
  assert.match(context.permissionGrid.innerHTML, /Edit patient entries \(add or remove tests, edit prices, collection charges and referring doctor\)/);
  assert.match(context.permissionGrid.innerHTML, /Back date registration \(change registration date and time\)/);
  assert.doesNotMatch(context.permissionGrid.innerHTML, /data-permission="backdate_registration" checked/);
  assert.match(context.permissionGrid.innerHTML, /Patient registration \(New Patient workspace\)/);
  vm.runInNewContext("renderPermissionGrid('blood_sample_technician', ['backdate_registration']);", context);
  assert.match(context.permissionGrid.innerHTML, /data-permission="backdate_registration" checked/);
  assert.doesNotMatch(context.permissionGrid.innerHTML, /data-permission="(?:edit_patient_entries|manage_patients)" checked/);
  const { normalizePermissions } = require('../src/services/authService');
  assert.deepEqual(normalizePermissions('blood_sample_technician', ['backdate_registration']), ['backdate_registration']);
  assert.ok(!normalizePermissions('blood_sample_technician').includes('backdate_registration'));
  assert.ok(!normalizePermissions('receptionist').includes('backdate_registration'));
  assert.deepEqual(normalizePermissions('blood_sample_technician', ['manage_patients']), ['manage_patients']);
  assert.deepEqual(normalizePermissions('blood_sample_technician', ['edit_patient_entries']), ['edit_patient_entries']);
});

test('separate patient-entry permission adds and removes tests without granting registration or payment editing', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, get } = require('../src/db/helpers');
  try {
    await run('CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT, code TEXT, category TEXT, price REAL, active INTEGER)');
    await run('CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, active INTEGER, diagnostic_modalities TEXT)');
    await run('CREATE TABLE test_bundle_items (bundle_test_id INTEGER, component_test_id INTEGER, display_order INTEGER)');
    await run('CREATE TABLE visits (id INTEGER PRIMARY KEY, subtotal REAL, collection_fee REAL, discount REAL, total REAL, amount_paid REAL, amount_due REAL, payment_status TEXT, status TEXT, payment_mode TEXT)');
    await run('CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER, test_id INTEGER, assigned_to INTEGER, status TEXT, is_outside INTEGER, custom_test_price REAL, custom_test_name TEXT, external_lab_name TEXT)');
    await run('CREATE TABLE results (id INTEGER PRIMARY KEY, visit_test_id INTEGER, value TEXT)');
    await run('CREATE TABLE imaging_text_reports (visit_test_id INTEGER)');
    await run('CREATE TABLE imaging_report_files (visit_test_id INTEGER)');
    await run('CREATE TABLE logs (id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)');
    await run("INSERT INTO tests VALUES (1, 'Hb', 'HB', 'Biochemistry', 100, 1), (2, 'FBS & PPBS', 'FBS_PPBS', 'Biochemistry', 50, 1)");
    await run("INSERT INTO visits VALUES (1, 100, 20, 10, 110, 20, 90, 'partial', 'registered', 'cash')");
    await run("INSERT INTO visit_tests VALUES (1, 1, 1, NULL, 'pending', 0, NULL, NULL, NULL)");
    const { visitRouter } = require('../src/routes/visitRoutes');
    const editor = { id: 9, role: ROLES.BLOOD_SAMPLE_TECHNICIAN, permissions: [PERMISSIONS.EDIT_PATIENT_ENTRIES] };
    function request(method, path, user, body = {}, params = { id: '1', visitTestId: '2' }) {
      const route = visitRouter.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route;
      return new Promise((resolve, reject) => {
        let index = 0;
        const req = { user, params, body, query: {} };
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.body = payload; resolve(this); return this; } };
        function next(error) {
          if (error) return error.statusCode ? resolve({ statusCode: error.statusCode, body: { message: error.message } }) : reject(error);
          const layer = route.stack[index++];
          if (!layer) return reject(new Error('No response'));
          Promise.resolve(layer.handle(req, res, next)).catch(reject);
        }
        next();
      });
    }
    const add = (user, body) => request('post', '/:id/tests', user, body);
    const remove = () => request('delete', '/:id/tests/:visitTestId', editor);
    const registration = require('../src/routes/patientRoutes').patientRouter.stack.find(layer => layer.route?.path === '/' && layer.route.methods.post).route;
    const registrationCheck = await new Promise((resolve, reject) => {
      let index = 0;
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { resolve({ statusCode: this.statusCode, body }); } };
      function next(error) { if (error) return reject(error); const layer = registration.stack[index++]; if (index > 2) return reject(new Error('Registration unexpectedly allowed')); layer.handle({ user: editor }, res, next); }
      next();
    });
    assert.equal(registrationCheck.statusCode, 403, 'the entry-edit permission does not grant registration');
    assert.equal((await add({ ...editor, permissions: [PERMISSIONS.MANAGE_PATIENTS] }, { testIds: [2] })).statusCode, 403);
    assert.equal((await add(editor, { testIds: [2], amountPaid: 999, discount: 0 })).statusCode, 200);
    assert.deepEqual(await get('SELECT subtotal, collection_fee, discount, total, amount_paid, amount_due, payment_mode FROM visits WHERE id = 1'),
      { subtotal: 150, collection_fee: 20, discount: 10, total: 160, amount_paid: 20, amount_due: 140, payment_mode: 'cash' });
    assert.equal((await add(editor, { testIds: [2] })).body.added, 0, 'duplicate tests are not added twice');
    await run("INSERT INTO results VALUES (1, 2, '42')");
    assert.equal((await remove()).statusCode, 409, 'saved results cannot be deleted with the new permission');
    assert.equal((await request('delete', '/:id/tests/:visitTestId', { ...editor, role: ROLES.RECEPTIONIST })).statusCode, 409, 'a receptionist with only the new permission gets the same protection');
    await run('DELETE FROM results WHERE id = 1');
    await run('UPDATE visits SET amount_paid = 155 WHERE id = 1');
    assert.equal((await remove()).statusCode, 409, 'an overpayment is not silently discarded');
    assert.ok(await get('SELECT id FROM visit_tests WHERE id = 2'));
    await run('UPDATE visits SET amount_paid = 20 WHERE id = 1');
    assert.equal((await remove()).statusCode, 200);
    assert.equal((await get('SELECT amount_paid FROM visits WHERE id = 1')).amount_paid, 20);
    assert.equal((await add(editor, { testIds: [2, 999] })).statusCode, 400);
    assert.equal(await get('SELECT id FROM visit_tests WHERE test_id = 2'), undefined, 'an invalid selection rolls back earlier additions');
    assert.equal((await get("SELECT COUNT(*) AS count FROM logs WHERE action IN ('patient_tests_updated', 'visit_test_removed')")).count, 2);
    const edit = (price, extra = {}) => add(editor, { priceChanges: [{ visitTestId: 1, visitPrice: price }], ...extra });
    assert.equal((await edit(65.25, {
      tests: [{ id: 2, visitPrice: 0, isCustom: true, customName: 'Not allowed', customPrice: 100 }],
      amountPaid: 0, paymentMode: 'card', collectionFee: 30.50, discount: 999
    })).statusCode, 200);
    assert.equal((await get('SELECT COUNT(*) AS n FROM tests')).n, 2);
    assert.equal((await get('SELECT custom_test_price FROM visit_tests WHERE test_id = 2')).custom_test_price, 0);
    assert.deepEqual(await get('SELECT subtotal, collection_fee, discount, total, amount_paid, amount_due, payment_mode FROM visits WHERE id = 1'),
      { subtotal: 65.25, collection_fee: 30.50, discount: 10, total: 85.75, amount_paid: 20, amount_due: 65.75, payment_mode: 'cash' });
    await run("UPDATE visits SET status = 'reported' WHERE id = 1");
    assert.equal((await add(editor, { collectionFee: -1 })).statusCode, 400);
    assert.equal((await add(editor, { collectionFee: 1.001 })).statusCode, 400);
    assert.equal((await add(editor, { collectionFee: 20 })).body.visit.total, 75.25);
    assert.equal((await edit(130)).body.repriced, 1);
    assert.deepEqual(await get('SELECT total, amount_due, status FROM visits WHERE id = 1'), { total: 140, amount_due: 120, status: 'reported' });
    assert.equal((await edit(-1)).statusCode, 400);
    assert.equal((await edit(0.001)).statusCode, 400);
    assert.equal((await edit(25, { priceChanges: [{visitTestId:1,visitPrice:25}, {visitTestId:999,visitPrice:1}] })).statusCode, 400);
    assert.equal((await get('SELECT custom_test_price FROM visit_tests WHERE id=1')).custom_test_price, 130);
    assert.equal((await get('SELECT price FROM tests WHERE id=1')).price, 100);
    assert.equal((await get("SELECT COUNT(*) AS n FROM logs WHERE action = 'visit_test_price_updated'")).n, 2);
    assert.equal((await edit(0)).body.visit.amount_paid, 20, 'reducing the test price does not change money received');
    const cleared = (await add(editor, { collectionFee: 0 })).body.visit;
    assert.deepEqual([cleared.collection_fee, cleared.total, cleared.amount_paid, cleared.amount_due, cleared.status], [0, 0, 20, 0, 'reported']);
    assert.equal((await get("SELECT COUNT(*) AS n FROM logs WHERE action = 'visit_collection_fee_updated'")).n, 3);

    await run('ALTER TABLE visits ADD COLUMN doctor_id INTEGER');
    await run('CREATE TABLE doctors (id INTEGER PRIMARY KEY, name TEXT, active INTEGER, specialization TEXT, commission_percent REAL, created_at TEXT)');
    await run("INSERT INTO doctors (id, name, active) VALUES (1, 'Doctor A', 1), (2, 'Inactive doctor', 0)");
    assert.equal((await add(editor, { doctorId: 2 })).statusCode, 400);
    assert.equal((await add(editor, { doctorId: 1 })).body.visit.doctor_id, 1);
    assert.equal((await add(editor, { doctorId: null })).body.visit.doctor_id, null);
    assert.equal((await add(editor, { referringDoctorName: 'Doctor A' })).body.visit.doctor_id, 1);
    const otherLine = await get('SELECT id FROM visit_tests WHERE test_id = 2');
    assert.equal((await add(editor, { removeVisitTestIds: [otherLine.id] })).body.removed, 1);
    assert.equal((await add(editor, { removeVisitTestIds: [1] })).statusCode, 400, 'must replace the last test');
    const swap = { tests: [{ id: 2, visitPrice: 15.75 }], removeVisitTestIds: [1], referringDoctorName: 'New doctor' };
    assert.equal((await add(editor, { ...swap, removeVisitTestIds: [999] })).statusCode, 400);
    assert.equal((await add(editor, { ...swap, tests: [{ id: 999 }] })).statusCode, 400);
    await run("INSERT INTO results VALUES (8, 1, '123')");
    assert.equal((await add(editor, swap)).statusCode, 409, 'reject replacement of a test with saved results');
    assert.equal((await get('SELECT COUNT(*) AS n FROM visit_tests')).n, 1);
    assert.equal((await get('SELECT test_id FROM visit_tests WHERE id=1')).test_id, 1);
    assert.equal((await get('SELECT COUNT(*) AS n FROM doctors')).n, 2, 'failed replacement rolls back doctor creation');
    await run('DELETE FROM results WHERE id=8');
    await run('INSERT INTO imaging_text_reports VALUES (1)');
    assert.equal((await add(editor, swap)).statusCode, 409, 'a draft imaging report stays linked to the test');
    await run('DELETE FROM imaging_text_reports WHERE visit_test_id=1');
    const replacement = await add(editor, swap);
    assert.equal(replacement.statusCode, 200);
    assert.deepEqual([replacement.body.removed, replacement.body.added], [1, 1]);
    assert.deepEqual(await get('SELECT test_id, custom_test_price FROM visit_tests'), {test_id: 2, custom_test_price: 15.75});
    assert.deepEqual(await get('SELECT subtotal, total, amount_paid, amount_due, doctor_id FROM visits WHERE id=1'),
      {subtotal: 15.75, total: 5.75, amount_paid: 20, amount_due: 0, doctor_id: 3});
    assert.equal((await get('SELECT price FROM tests WHERE id=2')).price, 50);
  } finally { await connection.closeDatabase(); }
});
