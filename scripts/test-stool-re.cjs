const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const db = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');
const { testRouter } = require('../src/routes/testRoutes');
const { visitRouter, getReportBundle } = require('../src/routes/visitRoutes');
const { buildReportHtml } = require('../src/utils/reportFormatter');
const { upgradeStoolChemistry } = require('../src/services/routineExaminations');
const { getFallbackReportParameters } = require('../src/services/reportSchemaService');
const { sampleReport } = require('./audit-report-content.cjs');

test('hiding all Stool RE chemistry rows also hides the heading and leaves the other sections intact', () => {
  const name = 'Stool RE';
  const parameters = getFallbackReportParameters({ name }).map(({ parameterName }, index) => ({
    parameter_name: parameterName, value: 'Test finding', include_in_report: index >= 4 && index < 8 ? 0 : 1,
  }));
  const html = buildReportHtml(sampleReport({ name, parameters }));
  assert.match(html, /PHYSICAL EXAMINATION[^]*Visible Blood[^]*MICROSCOPICAL EXAMINATION/);
  assert.doesNotMatch(html, /CHEMICAL REACTION|<td>OBT<\/td>|<td>pH<\/td>/);
  const pus = getFallbackReportParameters({ name: 'Pus RE' });
  assert.ok(!pus.some(p => ['Reaction', 'OBT', 'Reducing Substance', 'pH'].includes(p.parameterName)));
});

test('Stool RE chemistry is ordered consistently in entry, sample and saved report, including upgraded labs', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const user = await db.get("SELECT id, role FROM users WHERE role='superadmin' LIMIT 1");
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
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      } : {});
      if (!response.ok) assert.fail(await response.text());
      return response.headers.get('content-type').includes('text/html') ? response.text() : response.json();
    }
    const { id } = await db.get("SELECT id FROM tests WHERE name='Stool RE (Routine Examination)'");
    const entry = async () => (await request('/tests?resultEntry=1&testIds=' + id)).tests[0].parameters;
    const params = await entry();
    const names = ['Reaction', 'OBT', 'Reducing Substance', 'pH'];
    assert.deepEqual(params.filter(p => p.routineSection).map(p => p.routineSection),
      ['Physical examination', 'Chemical Reaction', 'Microscopical examination']);
    assert.deepEqual(params.slice(4, 8).map(p => p.parameter_name), names);
    assert.deepEqual(params[4].entryOptions, ['Acidic', 'Alkaline']);
    assert.deepEqual(params[5].entryOptions, ['Positive', 'Negative']);
    const table = html => html.match(/<table class="results-table urine-routine-table">[\s\S]*?<\/table>/)?.[0] || '';
    const order = /PHYSICAL EXAMINATION[^]*Visible Blood[^]*CHEMICAL REACTION[^]*Reaction[^]*OBT[^]*Reducing Substance[^]*pH[^]*MICROSCOPICAL EXAMINATION/;
    assert.match(table(await request('/tests/' + id + '/sample-report')), order);

    const { visit } = await request('/visits', {
      patient: { name: 'Sample patient', age: 30, gender: 'Female' }, tests: [{ id }], amountPaid: 0,
    });
    const path = '/visits/' + visit.id;
    const visitTestId = (await request(path)).tests[0].id;
    const values = { Reaction: 'Alkaline', OBT: 'Positive', 'Reducing Substance': 'Trace', pH: '7.8' };
    await request(path + '/results', { visitTestId, parameters: params.map(({ parameter_name }) => ({
      parameter_name, value: values[parameter_name] || '',
    })) });
    const saved = (await request(path)).tests[0].results;
    for (const field of names) assert.equal(saved.find(p => p.parameter_name === field).value, values[field]);
    await request(path + '/finalize-report', {});
    const printed = table(buildReportHtml(await getReportBundle(visit.id)));
    assert.match(printed, order);
    for (const field of names) {
      const row = printed.split('<tr>').find(line => line.startsWith('<td>' + field + '</td>'));
      assert.ok(row, field);
      assert.equal(row.split('</td>')[1].replace(/<[^>]*>/g, '').trim(), values[field], row);
    }

    // Simulate an older catalogue with an existing custom pH field and a lab-specific row.
    await db.run("DELETE FROM test_parameters WHERE test_id=? AND parameter_name IN ('Reaction','OBT','Reducing Substance')", [id]);
    await db.run("UPDATE test_parameters SET parameter_name='Stool pH', normal_range='Lab range' WHERE test_id=? AND parameter_name='pH'", [id]);
    await db.run("INSERT INTO test_parameters(test_id,parameter_name) VALUES (?, 'Lab finding')", [id]);
    await upgradeStoolChemistry(db);
    await upgradeStoolChemistry(db);
    const upgraded = await entry();
    assert.equal(upgraded.length, params.length + 1);
    assert.deepEqual(upgraded.slice(4, 8).map(p => p.entryLabel), names);
    assert.equal(upgraded[7].parameter_name, 'Stool pH');
    assert.equal(upgraded[7].normal_range, 'Lab range');
    assert.equal(upgraded.at(-1).parameter_name, 'Lab finding');
  } finally {
    server?.close();
    await connection.closeDatabase();
  }
});
