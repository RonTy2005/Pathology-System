const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { all, get, run } = require('../src/db/helpers');
const { PERMISSIONS, ROLES } = require('../src/config/constants');
const { visitRouter, getBillBundle } = require('../src/routes/visitRoutes');
const { testRouter } = require('../src/routes/testRoutes');
const { getTestDepartmentRole } = require('../src/services/testAssignmentService');
const { getCanonicalSchemaTargetForLegacyTest } = require('../src/services/reportSchemaService');
const { searchCatalogue, isBtCtPanel } = require('../frontend/scripts/catalogueSearch');

const names = ['Bleeding Time (BT)', 'Clotting Time (CT)'];
const reportText = html => html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  .replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('BT & CT can be selected, billed once, entered and printed as a single report', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const catalogue = await all('SELECT * FROM tests WHERE active=1');
    const panel = catalogue.find(isBtCtPanel);
    assert.equal(panel.code, 'BTCT');
    assert.equal(panel.price, 0);
    assert.equal(getTestDepartmentRole(panel), ROLES.BLOOD_SAMPLE_TECHNICIAN);
    assert.equal(getCanonicalSchemaTargetForLegacyTest(panel.name), null);
    assert.equal(isBtCtPanel({name:'CT (Clotting Time)'}), false);
    assert.equal(isBtCtPanel({name:'Coagulation Profile'}), false);
    assert.equal(isBtCtPanel({name:'Other Test', code:'BTCT'}), false);
    await run('UPDATE tests SET price=120 WHERE id=?', [panel.id]);
    const user = await get("SELECT * FROM users WHERE role='superadmin' LIMIT 1");
    user.permissions = Object.values(PERMISSIONS);
    const app = express();
    app.use(express.json(), (req, res, next) => { req.user = user; next(); });
    app.use('/tests', testRouter);
    app.use('/visits', visitRouter);
    server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    async function request(path, body) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + path, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      } : {});
      if (!response.ok) assert.fail(await response.text());
      return response.headers.get('content-type').includes('text/html') ? response.text() : response.json();
    }
    for (const term of ['BTCT', 'BT & CT', 'BT/CT', 'BT + CT', 'BT and CT', 'Bleeding Time and Clotting Time']) {
      const result = await request('/tests?summary=1&suggest=1&query=' + encodeURIComponent(term));
      assert.equal(result.tests[0]?.id, panel.id, term);
      assert.equal(result.hasExactMatch, true);
      assert.equal(searchCatalogue(catalogue, term)[0]?.id, panel.id);
    }
    const {tests: [entry]} = await request('/tests?resultEntry=1&testIds=' + panel.id);
    assert.deepEqual(entry.parameters.map(p => p.parameter_name), names);
    assert.ok(entry.parameters.every(p => p.entry_mode === 'manual' && p.unit === 'minutes'));
    const sample = reportText(await request('/tests/' + panel.id + '/sample-report'));
    assert.match(sample, /Bleeding Time \(BT\) 3 .*Clotting Time \(CT\) 5 /);
    const {visit} = await request('/visits', {
      patient: { name: 'Test Panel', age: 30, gender: 'Female' }, tests: [{id: panel.id}], amountPaid: 120,
    });
    const bill = await getBillBundle(visit.id);
    assert.equal(bill.visit.total, 120);
    assert.equal(bill.tests.length, 1);
    const path = '/visits/' + visit.id;
    const parameters = names.map((parameter_name, i) => ({parameter_name, value: ['2.75', '5.25'][i]}));
    await request(path + '/results', { visitTestId: bill.tests[0].id, parameters });
    await request(path + '/finalize-report', {});
    assert.deepEqual((await request(path)).tests[0].results.map(p => p.value), ['2.75','5.25']);
    for (const suffix of ['', '&print=1', '&pdf=1']) {
      const html = await request(path + '/report?format=html' + suffix);
      const body = reportText(html);
      assert.equal((body.match(/End of Report/g) || []).length, 1);
      assert.match(body, /BLEEDING TIME \(BT\) & CLOTTING TIME \(CT\)/);
      assert.match(body, /Bleeding Time \(BT\) 2\.75 .*Clotting Time \(CT\) 5\.25 /);
      assert.doesNotMatch(body, /Prothrombin|APTT/i);
      assert.ok(html.includes('data-report-content="bt-ct"'));
    }
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await connection.closeDatabase();
  }
});

test('BT & CT upgrade repairs the old placeholder and keeps lab settings on restart', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    await initializeDatabase();
    const panel = await get("SELECT id FROM tests WHERE code='BTCT'");
    await run("DELETE FROM app_migrations WHERE name='bt-ct-panel-v1'");
    await run("UPDATE tests SET code='LOCAL-BTCT',price=185,sample_type='Blood' WHERE id=?", [panel.id]);
    await run('DELETE FROM test_parameters WHERE test_id=?', [panel.id]);
    await run("INSERT INTO test_parameters(test_id,parameter_name,unit,normal_range) VALUES (?,'Result','N/A','N/A')", [panel.id]);
    await run("UPDATE test_parameters SET normal_range='Local interval',reference_value_customized=1,bold_upper_limit=8 WHERE test_id=(SELECT id FROM tests WHERE name='BT (Bleeding Time)')");
    await initializeDatabase();
    const read = () => all('SELECT * FROM test_parameters WHERE test_id=? ORDER BY display_order', [panel.id]);
    const rows = await read();
    assert.deepEqual(rows.map(p => p.parameter_name), names);
    assert.equal(rows[0].normal_range, 'Local interval');
    assert.equal(rows[0].bold_upper_limit, 8);
    await run("UPDATE test_parameters SET normal_range='', reference_value_customized=1 WHERE id=?", [rows[1].id]);
    await initializeDatabase();
    assert.equal((await read())[1].normal_range, '');
    const matches = (await all('SELECT * FROM tests')).filter(isBtCtPanel);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].price, 185);
    assert.equal(matches[0].code, 'LOCAL-BTCT');
  } finally { await connection.closeDatabase(); }
});

test('a historical generic value stays with its original test and is never mapped to BT or CT', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    await initializeDatabase();
    const old = await get("SELECT id FROM tests WHERE code='BTCT'");
    await run("DELETE FROM app_migrations WHERE name='bt-ct-panel-v1'");
    await run("UPDATE tests SET code='BTX0001', price=150 WHERE id=?", [old.id]);
    await run('DELETE FROM test_parameters WHERE test_id=?', [old.id]);
    await run("INSERT INTO test_parameters(test_id,parameter_name,unit,normal_range) VALUES (?,'Result','N/A','N/A')", [old.id]);
    const user = await get('SELECT id FROM users LIMIT 1');
    const patient = await run("INSERT INTO patients(patient_code,name) VALUES ('P1','Test Patient')");
    const visit = await run("INSERT INTO visits(bill_no,patient_id,payment_mode,payment_status,created_by) VALUES ('B1',?,'cash','paid',?)", [patient.id,user.id]);
    const row = await run('INSERT INTO visit_tests(visit_id,test_id) VALUES (?,?)', [visit.id,old.id]);
    await run("INSERT INTO results(visit_test_id,parameter_name,value,entered_by) VALUES (?,'Result','Prior entry',?)", [row.id,user.id]);
    await initializeDatabase();
    const original = await get(`SELECT vt.test_id, p.parameter_name, r.value FROM results r
      JOIN visit_tests vt ON vt.id=r.visit_test_id JOIN test_parameters p ON p.test_id=vt.test_id AND p.parameter_name=r.parameter_name
      WHERE vt.id=?`, [row.id]);
    assert.deepEqual(original, {test_id:old.id, parameter_name:'Result', value:'Prior entry'});
    const panel = await get("SELECT * FROM tests WHERE code='BTCT'");
    assert.equal(panel.price, 150);
    assert.deepEqual((await all('SELECT parameter_name FROM test_parameters WHERE test_id=? ORDER BY display_order', [panel.id])).map(p => p.parameter_name), names);
  } finally { await connection.closeDatabase(); }
});
