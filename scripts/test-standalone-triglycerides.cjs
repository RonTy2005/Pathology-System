const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { all, get, run } = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');
const { visitRouter, getBillBundle, getReportBundle } = require('../src/routes/visitRoutes');
const { testRouter } = require('../src/routes/testRoutes');
const { buildReportHtml } = require('../src/utils/reportFormatter');
const { getReportContent } = require('../src/services/reportContentService');
const { searchCatalogue } = require('../frontend/scripts/catalogueSearch');

test('standalone triglycerides can be found, billed, entered, finalized and printed independently', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const tg = await get("SELECT * FROM tests WHERE name='Triglycerides'");
    assert.equal(tg.sample_type, 'Serum');
    assert.equal(tg.price, 0);
    await run('UPDATE tests SET price=210 WHERE id=?', [tg.id]);
    await initializeDatabase();
    const user = await get("SELECT * FROM users WHERE role='superadmin' LIMIT 1");
    user.permissions = Object.values(PERMISSIONS);
    const app = express();
    app.use(express.json(), (req, res, next) => { req.user = user; next(); });
    app.use('/tests', testRouter);
    app.use('/visits', visitRouter);
    server = await new Promise(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    async function request(path, body) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + path, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      } : {});
      assert.ok(response.ok, response.ok ? '' : await response.text());
      return path.endsWith('sample-report') ? response.text() : response.json();
    }
    for (const term of ['triglycerides', 'Triglyceride', 'TG']) {
      const result = await request('/tests?summary=1&suggest=1&query=' + term);
      assert.equal(result.tests[0].id, tg.id);
      assert.equal(result.hasExactMatch, true);
    }
    const { tests: [entry] } = await request('/tests?resultEntry=1&testIds=' + tg.id);
    assert.deepEqual(entry.parameters.map(p => [p.parameter_name, p.unit, p.entry_mode]),
      [['Triglycerides', 'mg/dL', 'manual']]);
    const profile = await get("SELECT p.normal_range FROM test_parameters p JOIN tests t ON p.test_id=t.id WHERE t.code='LIPID' AND p.parameter_name='Triglycerides'");
    assert.equal(entry.parameters[0].normal_range, profile.normal_range);
    function checkReport(html, value) {
      const body = html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      assert.ok(body.includes(value), body.slice(0, 650));
      assert.match(body, /Triglycerides/i);
      assert.match(body, /mg\/dL/i);
      assert.doesNotMatch(body, /Lipid Profile|Cholesterol|VLDL|HDL|LDL/i);
      assert.ok(html.includes('data-report-content="serum-triglycerides"'));
    }
    checkReport(await request('/tests/' + tg.id + '/sample-report'), '100.00');
    const { visit } = await request('/visits', {
      patient: { name: 'Standalone Test', age: 31, gender: 'Male' }, tests: [{ id: tg.id }], amountPaid: 210
    });
    const bill = await getBillBundle(visit.id);
    assert.equal(bill.tests.length, 1);
    assert.equal(bill.visit.total, 210);
    const path = '/visits/' + visit.id;
    await request(path + '/results', { visitTestId: bill.tests[0].id,
      parameters: [{ parameter_name: 'Triglycerides', value: '108.25' }] });
    await request(path + '/finalize-report', {});
    checkReport(buildReportHtml(await getReportBundle(visit.id)), '108.25');
    assert.equal((await request(path)).tests[0].results[0].value, '108.25');
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});

test('older imported rows retain lab prices and independent settings without duplicates or TG code conflicts', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    await initializeDatabase();
    await run("DELETE FROM app_migrations WHERE name='standalone-triglycerides-v1'");
    const { id } = await get("SELECT id FROM tests WHERE name='Triglycerides'");
    await run("UPDATE tests SET code='TRI123', price=275 WHERE id=?", [id]);
    await run(`UPDATE test_parameters SET parameter_name='Result', unit='N/A', normal_range='N/A' WHERE test_id=?`, [id]);
    await run(`UPDATE test_parameters SET unit='custom unit', normal_range='custom interval', bold_upper_limit=50
      WHERE test_id=(SELECT id FROM tests WHERE code='LIPID') AND parameter_name='Triglycerides'`);
    await run("INSERT INTO tests(name,code) VALUES ('Other assay','TG')");
    await initializeDatabase();
    const tests = await all("SELECT * FROM tests WHERE name LIKE '%triglyceride%'");
    assert.equal(tests.length, 1);
    assert.equal(searchCatalogue(tests, 'tg')[0].id, id);
    assert.equal(tests[0].code, 'TRI123');
    assert.equal(tests[0].price, 275);
    const read = () => get('SELECT parameter_name,unit,normal_range,bold_upper_limit FROM test_parameters WHERE test_id=?', [id]);
    assert.deepEqual(await read(), { parameter_name: 'Triglycerides', unit: 'custom unit', normal_range: 'custom interval', bold_upper_limit: 50 });
    await run("UPDATE test_parameters SET normal_range='', reference_value_customized=1 WHERE test_id=?", [id]);
    await initializeDatabase();
    assert.equal((await read()).normal_range, '');
    for (const other of [{ name: 'Thyroglobulin', code: 'TG' }, { name: 'Triglycerides', sample_type: 'Fluid' }, { name: 'Lipid Profile' }]) {
      assert.notEqual(getReportContent(other)?.key, 'serum-triglycerides');
    }
  } finally {
    await connection.closeDatabase();
  }
});
