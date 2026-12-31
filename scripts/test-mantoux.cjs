const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { all, get, run } = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');
const { visitRouter, getReportBundle, getBillBundle } = require('../src/routes/visitRoutes');
const { testRouter } = require('../src/routes/testRoutes');
const { buildReportHtml } = require('../src/utils/reportFormatter');

test('Mantoux upgrades existing catalogues and puts manual Result second in entry, preview and print', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const panel = await get("SELECT * FROM tests WHERE lower(name) LIKE '%mantoux%' AND active=1 LIMIT 1");
    const duplicate = await run("INSERT INTO tests(name,price,category,active,created_at) VALUES('Mantoux 1:10000',150,'Microbiology',1,CURRENT_TIMESTAMP)");
    await run("INSERT INTO test_parameters(test_id,parameter_name,display_order) VALUES(?, 'Result after 48 hours',3)", [duplicate.id]);
    // Simulate a lab that already received the three-row format.
    await run("DELETE FROM test_parameters WHERE test_id=? AND parameter_name='Result'", [panel.id]);
    await run("UPDATE test_parameters SET display_order=display_order-1 WHERE test_id=? AND display_order>2", [panel.id]);
    await run("INSERT OR IGNORE INTO app_migrations(name) VALUES('mantoux-single-format-v1')");
    await run("DELETE FROM app_migrations WHERE name='mantoux-single-format-v2'");
    await initializeDatabase();
    const user = await get("SELECT * FROM users WHERE role='superadmin' LIMIT 1");
    user.permissions = Object.values(PERMISSIONS);
    const app = express();
    app.use(express.json(), (req, res, next) => { req.user = user; next(); });
    app.use('/visits', visitRouter);
    app.use('/tests', testRouter);
    server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    async function request(path, body) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + path, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      } : {});
      assert.ok(response.ok, response.ok ? '' : await response.text());
      return path.endsWith('sample-report') ? response.text() : response.json();
    }
    const { tests } = await request('/tests?query=mantoux&resultEntry=1');
    assert.deepEqual(tests.map(t => t.id), [panel.id]);
    const names = ['Tuberculin Dose', 'Result', 'Erythema', 'Induration (mm)'];
    const rows = await all('SELECT parameter_name FROM test_parameters WHERE test_id=? ORDER BY display_order', [panel.id]);
    assert.deepEqual(rows.map(p => p.parameter_name), names);
    assert.deepEqual(tests[0].parameters.map(p => p.parameter_name), names);
    assert.deepEqual(tests[0].parameters[0].entryOptions, ['1:10,000','1:5000','1:10 Th','1:5Th']);
    assert.deepEqual(tests[0].parameters[1].entryOptions, ['Positive', 'Negative']);
    assert.equal(tests[0].parameters[1].entry_mode, 'manual');
    const old = await request('/tests?query=Mantoux%201%3A10000&resultEntry=1');
    assert.ok(old.tests.some(t => t.id === duplicate.id && t.parameters.length === 4));
    const check = html => {
      const table = html.match(/<table class="infectious-interpretation-table mantoux-result-table">([\s\S]*?)<\/table>/)?.[1];
      assert.ok(table);
      assert.deepEqual([...table.matchAll(/<th>(.*?)<\/th>/g)].map(m => m[1]), ['Tuberculin','Result','Erythema','Induration (mm)']);
      assert.ok(!html.includes('Result after 48 hours'));
      assert.ok(html.includes('mantoux-interpretation-table'));
      return table;
    };
    assert.match(check(await request('/tests/' + panel.id + '/sample-report')), /<th>Result<\/th><td>-<\/td>/);
    for (const result of ['Negative', 'Positive']) {
      const { visit } = await request('/visits', {
        patient: { name: 'Test Panel ' + result, age: 30, gender: 'Male' }, tests: [{ id: panel.id }], amountPaid: 0
      });
      const bill = await getBillBundle(visit.id);
      const path = '/visits/' + visit.id;
      const values = ['1:5Th', result, 'Recorded', '0'];
      await request(path + '/results', {visitTestId: bill.tests[0].id,
        parameters: names.map((parameter_name,i) => ({parameter_name,value:values[i]}))});
      await request(path + '/finalize-report', {});
      const bundle = await getReportBundle(visit.id);
      const table = check(buildReportHtml(bundle));
      assert.deepEqual([...table.matchAll(/<td>(.*?)<\/td>/g)].map(m => m[1]), values);
      // Previously finalized reports have no Result parameter.
      const panelData = bundle.tests[0];
      panelData.parameters = panelData.parameters.filter(p => p.parameter_name !== 'Result');
      const previous = check(buildReportHtml(bundle));
      assert.match(previous, /<th>Result<\/th><td>-<\/td>/);
      assert.match(previous, /<th>Erythema<\/th><td>Recorded<\/td>/);
    }
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});
