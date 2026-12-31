const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { get, run } = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');
const { visitRouter, getReportBundle, getBillBundle } = require('../src/routes/visitRoutes');
const { testRouter } = require('../src/routes/testRoutes');
const { buildReportHtml, orderResultEntryParameters } = require('../src/utils/reportFormatter');
const { getFallbackReportParameters } = require('../src/services/reportSchemaService');
const { searchCatalogue } = require('../frontend/scripts/catalogueSearch');
const { resultName } = require('../src/services/urinePregnancy');

function checkResult(html, expected) {
  const table = html.match(/data-report-content="urine-pregnancy-test">([\s\S]*?)<\/table>/)?.[1];
  assert.equal(table?.replace(/<[^>]+>/g, ' ').trim().replace(/\s+/g, ' '), 'Result ' + expected);
  assert.match(html, /<div class="test-title">URINE PREGNANCY TEST<\/div>/);
  assert.match(html, /urine-pregnancy-notes">\s*<div class="report-note-heading">Interpretation<\/div>/);
  const positiveNote = /A positive result usually indicates pregnancy/;
  const negativeNote = /repeat the test in a few days/;
  assert.match(html, expected === 'Positive' ? positiveNote : negativeNote);
  assert.doesNotMatch(html, expected === 'Positive' ? negativeNote : positiveNote);
  assert.doesNotMatch(html, /Historic method|Interpretation guide|Kit \/ Platform/i);
}

test('Urine pregnancy aliases share a qualitative result without changing other pregnancy tests', () => {
  const fields = [{parameter_name:'Method'}, {parameter_name:'Result / Findings'}];
  for (const name of ['Preg Colour', 'Preg Color Test', 'Urine for Pregnancy Test', 'UPT', 'Urine Pregnancy']) {
    assert.equal(getFallbackReportParameters({name})[0].parameterName, resultName);
    const rows = orderResultEntryParameters({name, parameters:fields});
    assert.equal(rows[0].parameter_name, 'Result / Findings');
    assert.deepEqual(rows[0].entryOptions, ['Positive','Negative']);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].entryLabel, 'Result');
    assert.equal(rows[0].hideReference, true);
  }
  const others = [
    {name:'Pregnancy Elisa Test'}, {name:'USG Pregnancy with Color Doppler Study'},
    {name:'HCG, Beta, Total, Pregnancy'}, {name:'Urine Pregnancy Test', sample_type:'Serum'},
    {name:'Urine Pregnancy Test', report_body:'Custom report'},
  ];
  for (const other of others) assert.equal(orderResultEntryParameters({...other, parameters:fields}), fields);
  assert.deepEqual(searchCatalogue(others.slice(0, 4), 'Preg Colour'), []);
  const urine = {name:'Urine Pregnancy Test', code:null, sample_type:'Urine'};
  const catalogue = [...others.slice(0, 3), urine];
  for (const query of ['Preg', 'Pregnancy', 'Pregnancy Rep', 'Pregnancy Report', 'Preg Colour', 'UPT']) {
    assert.equal(searchCatalogue(catalogue, query)[0], urine);
  }
  assert.equal(searchCatalogue(catalogue, 'Pregnancy Elisa Test')[0], others[0]);
  assert.deepEqual(searchCatalogue(catalogue, 'Pregnancy Report'), [urine]);
  const complete = [...fields, {parameter_name:resultName}];
  assert.equal(orderResultEntryParameters({name:'UPT', parameters:complete})[0].parameter_name, resultName);
  assert.equal(orderResultEntryParameters({name:'UPT', parameters:[]})[0].parameter_name, resultName);
});

test('UPT and legacy Preg Colour can be billed, filled, reopened and printed', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const user = await get("SELECT id, role FROM users WHERE role='superadmin' LIMIT 1");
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
        method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)
      } : {});
      assert.ok(response.ok, response.ok ? '' : await response.text());
      return response.headers.get('content-type').includes('text/html') ? response.text() : response.json();
    }
    const lookup = async term => (await request('/tests?resultEntry=1&query=' + encodeURIComponent(term))).tests[0];
    const panel = await lookup('UPT');
    assert.equal(panel.name, 'Urine Pregnancy Test');
    for (const term of ['Preg Colour', 'Urine pregnancy', 'Preg Color Test', 'Pregnancy', 'Pregnancy Report']) {
      assert.equal((await lookup(term)).id, panel.id);
    }
    for (const value of ['Positive','Negative']) {
      if (value === 'Negative') {
        await run("UPDATE tests SET name='Preg Colour', code=NULL, price=93 WHERE id=?", [panel.id]);
        await run('DELETE FROM test_parameters WHERE test_id=?', [panel.id]);
        await run("INSERT INTO test_parameters(test_id,parameter_name,display_order) VALUES(?,'Method',1)", [panel.id]);
        await run("INSERT INTO test_parameters(test_id,parameter_name,display_order) VALUES(?,'Urine hCG, Qualitative Result',2)", [panel.id]);
        await run("DELETE FROM app_migrations WHERE name='urine-pregnancy-entry-v1'");
        await initializeDatabase();
        assert.equal((await lookup('UPT')).price, 93);
        assert.equal((await lookup('Pregnancy Report')).id, panel.id);
        assert.equal(await get("SELECT id FROM tests WHERE name='Urine Pregnancy Test'"), undefined);
      }
      const study = await lookup('Preg Colour');
      assert.equal(study.parameters.length, 1);
      const result = study.parameters[0];
      assert.deepEqual(result.entryOptions, ['Positive','Negative']);
      assert.equal(result.entryLabel, 'Result');
      assert.equal(result.parameter_name, value === 'Negative' ? 'Urine hCG, Qualitative Result' : resultName);
      assert.ok(!result.default_result);
      const sample = await request('/tests/' + study.id + '/sample-report');
      checkResult(sample, 'Negative');
      const {visit} = await request('/visits', {
        patient:{name:'Example patient',age:30,gender:'Female'},tests:[{id:study.id}],amountPaid:0,
      });
      const bill = await getBillBundle(visit.id);
      const path = '/visits/' + visit.id;
      if (value === 'Negative') {
        await run("INSERT INTO results(visit_test_id,parameter_name,value,entered_by,entered_at) VALUES(?,'Method','Historic method',?,CURRENT_TIMESTAMP)", [bill.tests[0].id, user.id]);
        await run('UPDATE tests SET active=0 WHERE id=?', [study.id]);
        assert.equal((await lookup(study.name)).id, study.id);
        assert.equal((await request('/tests?query=Preg%20Colour')).tests.length, 0);
      }
      const save = entry => request(path + '/results', {visitTestId:bill.tests[0].id,parameters:[
        {parameter_name:result.parameter_name,value:entry},
      ]});
      await assert.rejects(save('45'), /Choose Negative or Positive/);
      await save(value.toLowerCase());
      const reopened = (await request(path)).tests[0].results;
      assert.equal(reopened.find(row => row.parameter_name === result.parameter_name).value, value);
      if (value === 'Negative') assert.equal(reopened.find(row => row.parameter_name === 'Method').value,'Historic method');
      await request(path + '/finalize-report', {});
      const report = buildReportHtml(await getReportBundle(visit.id));
      checkResult(report, value);
    }
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});
