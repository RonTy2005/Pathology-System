const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { get, run } = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');
const { visitRouter, getReportBundle, getBillBundle } = require('../src/routes/visitRoutes');
const { testRouter } = require('../src/routes/testRoutes');
const { buildReportHtml } = require('../src/utils/reportFormatter');

test('NAKCL bills once and reports only sodium, potassium and chloride in entry order', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const panel = await get("SELECT * FROM tests WHERE code='NAKCL'");
    assert.equal(panel.price, 0);
    await run('UPDATE tests SET price=350 WHERE id=?', [panel.id]);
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
    const names = ['Sodium', 'Potassium', 'Chloride'];
    const { tests } = await request('/tests?query=NAKCL&resultEntry=1');
    assert.equal(tests.length, 1);
    assert.deepEqual(tests[0].parameters.map(p => p.parameter_name), names);
    function checkReport(html) {
      assert.ok(html.includes('data-report-content="serum-na-k-cl"'));
      assert.ok(!/>\s*(Bicarbonate|Calcium|Magnesium)\s*</i.test(html));
      const rows = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      assert.ok(/Sodium\s+[\d.]+.*Potassium\s+[\d.]+.*Chloride\s+[\d.]+/.test(rows));
    }
    checkReport(await request('/tests/' + panel.id + '/sample-report'));
    const { visit } = await request('/visits', {
      patient: { name: 'Test Panel', age: 30, gender: 'Female' }, tests: [{ id: panel.id }], amountPaid: 350
    });
    const bill = await getBillBundle(visit.id);
    assert.equal(bill.tests.length, 1);
    assert.equal(bill.visit.total, 350);
    const path = '/visits/' + visit.id;
    const values = ['139.21', '4.12', '101.23'];
    await request(path + '/results', { visitTestId: bill.tests[0].id,
      parameters: names.map((parameter_name, i) => ({ parameter_name, value: values[i] })) });
    await request(path + '/finalize-report', {});
    const html = buildReportHtml(await getReportBundle(visit.id));
    checkReport(html);
    for (const value of values) assert.ok(html.includes(value));
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});
