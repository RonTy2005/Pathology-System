const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const db = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');
const { testRouter } = require('../src/routes/testRoutes');
const { visitRouter, getReportBundle } = require('../src/routes/visitRoutes');
const { buildReportHtml, orderResultEntryParameters } = require('../src/utils/reportFormatter');
const { sampleReport } = require('./audit-report-content.cjs');
const tcDcEsr = require('../src/services/tcDcEsr');

const names = ['Total Leukocyte Count (TLC / TC)', 'Neutrophils', 'Lymphocytes', 'Monocytes',
  'Eosinophils', 'Basophils', 'Erythrocyte Sedimentation Rate (ESR)'];
function table(html) {
  const result = html.match(/<table class="results-table" data-report-content="total-differential-count-esr">[\s\S]*?<\/table>/)?.[0];
  assert.ok(result);
  assert.ok(result.includes('<th>Investigation</th><th>Result</th><th>Reference Value</th><th>Unit</th>'));
  assert.doesNotMatch(result, /Specimen \/ service|laboratory reference interval|Haemoglobin/);
  return result;
}

test('TC DC ESR keeps saved extra findings, custom ranges and the correct heading when rows are hidden', () => {
  const panel = { name: 'TLC, DLC and ESR', parameters: [
    { parameter_name: 'ESR', value: '9', unit: 'mm/hr', normal_range: 'Custom range' },
    { parameter_name: 'Laboratory Interpretation / Comments', value: 'Saved <note>' },
    { parameter_name: 'ESR Method, if recorded', value: '' },
    { parameter_name: 'Neutrophils', value: 'Skipped', include_in_report: 0 },
    { parameter_name: 'Lymphocytes', value: '33' },
    { parameter_name: 'TC', value: '6900' },
  ] };
  const html = buildReportHtml(sampleReport(panel));
  const body = table(html);
  assert.match(body, /blood-count-heading">TC[^]*Differential Count \(DC\)[^]*Lymphocytes[^]*blood-count-heading">ESR[^]*Custom range/);
  assert.match(body, /Saved &lt;note&gt;/);
  assert.doesNotMatch(body, /Skipped|Neutrophils|ESR Method/);
  assert.equal(html.split('Interpretation note :').length, 2);
  panel.parameters[4].include_in_report = 0;
  assert.doesNotMatch(table(buildReportHtml(sampleReport(panel))), /dlc-section/);
  assert.equal(orderResultEntryParameters(panel).filter(p => p.showIfSaved).length, 2);
  const compact = { ...panel, parameters: ['ESR', 'DC', 'TC'].map(parameter_name => ({ parameter_name, value: 'Recorded' })) };
  assert.deepEqual(orderResultEntryParameters(compact).map(p => p.parameter_name), ['TC', 'DC', 'ESR']);
  assert.doesNotMatch(table(buildReportHtml(sampleReport(compact))), /dlc-section/);
  for (const name of ['TC & DC', 'Hb, TC, DC & ESR', 'TC, DC & MP', 'ESR']) assert.ok(!tcDcEsr.matches({ name }));
});

test('TC, DC & ESR can be searched, entered and finalized as a single panel', async () => {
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
    const { id } = await db.get("SELECT id FROM tests WHERE name='TC, DC & ESR'");
    for (const term of ['TC DC ESR', 'TC, DC and ESR', 'TLC + DLC + ESR']) {
      const result = await request('/tests?summary=1&suggest=1&query=' + encodeURIComponent(term));
      assert.equal(result.tests[0]?.id, id, term);
      assert.equal(result.hasExactMatch, true);
    }
    const entry = async () => (await request('/tests?resultEntry=1&testIds=' + id)).tests[0].parameters;
    const fields = await entry();
    assert.deepEqual(fields.map(p => p.parameter_name), names);
    assert.equal(fields[1].cbcSection, 'Differential Count (DC)');
    assert.ok(fields.every(p => p.unit && p.normal_range && !p.value));
    const sample = table(await request('/tests/' + id + '/sample-report'));
    assert.equal((sample.match(/class="blood-count-heading"/g) || []).length, 2);
    assert.match(sample, /7200[^]*Differential Count \(DC\)[^]*Neutrophils[^]*Basophils[^]*Sedimentation Rate/);
    const { visit } = await request('/visits', {
      patient: { name: 'Sample patient', age: 30, gender: 'Female' }, tests: [{ id }], amountPaid: 0,
    });
    const path = '/visits/' + visit.id;
    const [item] = (await request(path)).tests;
    const values = ['6810', '59', '31', '5', '4', '1', '11'];
    await request(path + '/results', { visitTestId: item.id, parameters: names.map((parameter_name, i) => ({
      parameter_name, value: values[i],
    })) });
    await request(path + '/finalize-report', {});
    const printed = table(buildReportHtml(await getReportBundle(visit.id)));
    let last = -1;
    for (const [i, name] of names.entries()) {
      const pos = printed.indexOf('>' + name + '</td>');
      assert.ok(pos > last && printed.slice(pos).split('</tr>')[0].includes('>' + values[i] + '<'), name);
      last = pos;
    }
    await db.run("UPDATE tests SET price=315 WHERE id=?", [id]);
    await db.run("UPDATE test_parameters SET normal_range='', reference_value_customized=1 WHERE test_id=? AND parameter_name=?", [id, names[0]]);
    await db.run("UPDATE test_parameters SET normal_range='Laboratory-validated age-specific reference interval', bold_lower_limit=NULL, bold_upper_limit=NULL WHERE test_id=? AND parameter_name='Neutrophils'", [id]);
    await db.run("UPDATE test_parameters SET normal_range='Local range' WHERE test_id=(SELECT id FROM tests WHERE code='DLC1003') AND parameter_name='Neutrophils'");
    await tcDcEsr.upgrade(db);
    const updated = await entry();
    assert.equal(updated.length, 7);
    assert.equal(updated[0].normal_range, '');
    assert.equal(updated[1].normal_range, 'Local range');
    assert.equal((await db.get("SELECT price FROM tests WHERE id=?", [id])).price, 315);
    assert.equal(table(buildReportHtml(await getReportBundle(visit.id))), printed);

    // Imported catalogues used a single unconfigured Result row.
    const imported = await db.run("INSERT INTO tests(name,code,category,sample_type,price,active,created_at) VALUES ('TLC DLC ESR','LOCAL-TC','Hematology','Blood',190,1,CURRENT_TIMESTAMP)");
    await db.run("INSERT INTO test_parameters(test_id,parameter_name,unit,normal_range) VALUES (?,'Result','N/A','N/A')", [imported.id]);
    await db.run("DELETE FROM app_migrations WHERE name='tc-dc-esr-panel-v1'");
    await initializeDatabase();
    const migrated = await db.all('SELECT parameter_name FROM test_parameters WHERE test_id=? ORDER BY display_order', [imported.id]);
    assert.deepEqual(migrated.map(p => p.parameter_name), names);
    assert.equal((await entry()).length, 7);
  } finally {
    server?.close();
    await connection.closeDatabase();
  }
});
