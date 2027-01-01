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
const { searchCatalogue } = require('../frontend/scripts/catalogueSearch');

for (const { code, names, values, content } of [
  { code: 'NAK', names: ['Sodium', 'Potassium'], values: ['139.21', '4.12'], content: 'serum-na-k' },
  { code: 'NAKCL', names: ['Sodium', 'Potassium', 'Chloride'], values: ['139.21', '4.12', '101.23'], content: 'serum-na-k-cl' }
]) test(code + ' bills once and reports only its own electrolytes in entry order', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const panel = await get('SELECT * FROM tests WHERE code=?', [code]);
    assert.equal(panel.price, 0);
    assert.equal(panel.sample_type, 'Serum');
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
    if (code === 'NAK') {
      const catalogue = await all('SELECT * FROM tests WHERE active=1');
      for (const term of ['NAK', 'Na & K', 'Na+K', 'Na/K', 'Sodium and Potassium', 'Sodium Potassium', 'sodium and ptassium']) {
        const results = await request('/tests?summary=1&suggest=1&query=' + encodeURIComponent(term));
        assert.equal(results.tests[0]?.id, panel.id, term);
        assert.equal(results.hasExactMatch, true);
        assert.equal(searchCatalogue(catalogue, term)[0]?.id, panel.id, term);
      }
    }
    const { tests } = await request('/tests?testIds=' + panel.id + '&resultEntry=1');
    assert.equal(tests.length, 1);
    assert.deepEqual(tests[0].parameters.map(p => p.parameter_name), names);
    function checkReport(html) {
      assert.ok(html.includes('data-report-content="' + content + '"'));
      assert.ok(!/>\s*(Bicarbonate|Calcium|Magnesium)\s*</i.test(html));
      const rows = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      assert.match(rows, /Sodium\s+[\d.]+.*Potassium\s+[\d.]+/);
      if (code === 'NAK') assert.doesNotMatch(rows, /chloride/i);
      else assert.match(rows, /Potassium\s+[\d.]+.*Chloride\s+[\d.]+/);
    }
    checkReport(await request('/tests/' + panel.id + '/sample-report'));
    const { visit } = await request('/visits', {
      patient: { name: 'Test Panel', age: 30, gender: 'Female' }, tests: [{ id: panel.id }], amountPaid: 350
    });
    const bill = await getBillBundle(visit.id);
    assert.equal(bill.tests.length, 1);
    assert.equal(bill.tests[0].test_id, panel.id);
    assert.equal(bill.visit.total, 350);
    const path = '/visits/' + visit.id;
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

test('existing labs inherit Na/K settings once and keep independent edits after restart', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    await initializeDatabase();
    // Recreate the state of a lab that already has the Na/K/Cl panel.
    await run("DELETE FROM test_parameters WHERE test_id=(SELECT id FROM tests WHERE code='NAK')");
    await run("DELETE FROM tests WHERE code='NAK'");
    await run("DELETE FROM app_migrations WHERE name='serum-na-k-panel-v1'");
    await run(`UPDATE test_parameters SET normal_range='',reference_value_customized=1,bold_lower_limit=135
      WHERE test_id=(SELECT id FROM tests WHERE code='NAKCL') AND parameter_name='Sodium'`);
    await initializeDatabase();
    const read = () => all(`SELECT p.normal_range, p.reference_value_customized, p.bold_lower_limit
      FROM test_parameters p JOIN tests t ON t.id=p.test_id WHERE t.code='NAK' AND parameter_name='Sodium'`);
    assert.deepEqual(await read(), [{ normal_range: '', reference_value_customized: 1, bold_lower_limit: 135 }]);
    await run(`UPDATE test_parameters SET normal_range='Local range'
      WHERE test_id=(SELECT id FROM tests WHERE code='NAK') AND parameter_name='Sodium'`);
    await initializeDatabase();
    assert.equal((await read())[0].normal_range, 'Local range');
    assert.equal((await get("SELECT COUNT(*) AS n FROM tests WHERE code='NAK'")).n, 1);
  } finally {
    await connection.closeDatabase();
  }
});
