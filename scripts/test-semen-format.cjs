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

test('Semen analysis sample, timed results and litre presentation', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const panel = await get("SELECT * FROM tests WHERE lower(name) LIKE 'semen analysis%' LIMIT 1");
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
    const { tests } = await request('/tests?query=semen&resultEntry=1');
    for (const term of ['sperm', 'Sperm Ana', 'sperm analysis', 'sperm count', 'seminogram']) {
      const result = await request('/tests?query=' + encodeURIComponent(term));
      assert.deepEqual(result.tests.map(t => t.id), tests.filter(t => /^semen analysis/i.test(t.name)).map(t => t.id)
        .concat(term === 'sperm' ? result.tests.filter(t => /sperm/i.test(t.name)).map(t => t.id) : []));
    }
    const fields = tests.find(t => t.id === panel.id).parameters;
    assert.equal(fields.filter(p => p.semenField?.time).length, 10);
    const checkInterpretation = (html, tableClass) => {
      const table = html.indexOf(`class="results-table ${tableClass}"`);
      const end = html.indexOf('</table>', table);
      const note = html.indexOf('class="report-template-notes semen-analysis-notes"');
      assert.ok(table >= 0 && end > table && note > end && note < html.indexOf('****End of Report****'));
      assert.equal(html.match(/Results can vary between samples/g)?.length, 1);
      assert.match(html.slice(note, html.indexOf('</p>', note)), />Interpretation<.*movement \(motility\).*repeat test/s);
    };
    const check = html => {
      assert.ok(html.includes('data-report-content="semen-timed"'));
      checkInterpretation(html, 'semen-timed');
      const body = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      assert.ok(body.includes('Abnormal cells') && body.includes('Non-motile (%)'), body.slice(-900));
      return body;
    };
    for (const test of tests.filter(t => /^semen analysis/i.test(t.name))) {
      const preview = await request('/tests/' + test.id + '/sample-report');
      assert.ok(preview.includes('<th>Time</th><th>Motile (%)</th><th>Non-motile (%)</th>'));
      assert.ok(check(preview).includes('Specimen Collection Time 11:30 am'));
    }
    const sample = check(await request('/tests/' + panel.id + '/sample-report'));
    assert.ok(/Sperm Count 80 million\/mL \(60 - 120\)/i.test(sample), sample.slice(-900));
    assert.ok(!sample.includes('Grade A'));
    const { visit } = await request('/visits', {
      patient: { name: 'Test Panel', age: 30, gender: 'Male' }, tests: [{ id: panel.id }], amountPaid: 0
    });
    const bill = await getBillBundle(visit.id);
    const path = '/visits/' + visit.id;
    const values = { 'Total Sperm Concentration': '82.5', 'Sperm Count Display Unit': 'million/L',
      'Motile at 30 min': '71', 'Non-motile at 30 min': '29', 'Motile at 6 hours': '0', 'Grade A': '39' };
    await request(path + '/results', { visitTestId: bill.tests[0].id,
      parameters: fields.map(({parameter_name}) => ({ parameter_name, value: values[parameter_name] || '' })) });
    await request(path + '/finalize-report', {});
    const bundle = await getReportBundle(visit.id);
    const count = bundle.tests[0].parameters.find(p => p.parameter_name === 'Total Sperm Concentration');
    assert.equal(count.value, '82.5');
    const body = check(buildReportHtml(bundle));
    const legacy = buildReportHtml({ ...bundle, tests: [{ ...bundle.tests[0], parameters: [count] }] });
    checkInterpretation(legacy, 'semen-analysis-table');
    assert.ok(body.includes('82,500 million/L (60,000 - 120,000)'), body.slice(-900));
    assert.ok(body.includes('30 min 71 29') && body.includes('6 hours 0') && body.includes('Grade A 39'));
    await initializeDatabase();
    assert.equal((await get("SELECT normal_range FROM test_parameters WHERE test_id=? AND parameter_name='Total Sperm Concentration'", [panel.id])).normal_range,'60 - 120');
    await run("UPDATE test_parameters SET normal_range='50 - 90', reference_value_customized=1 WHERE test_id=? AND parameter_name='Total Sperm Concentration'", [panel.id]);
    await require('../src/services/semenAnalysis').upgrade(require('../src/db/helpers'));
    const custom = check(await request('/tests/' + panel.id + '/sample-report'));
    assert.ok(custom.includes('50 - 90'));
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});
