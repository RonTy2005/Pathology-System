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


test('Typhidot keeps separate IgG and IgM values through entry, sample and saved report', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const panel = await get("SELECT * FROM tests WHERE lower(name)='typhidot' AND active=1 LIMIT 1");
    const names = ['IgG','IgM'].map(label => 'TYPHIDOT / SALMONELLA TYPHI, ' + label);
    const details = ['Overall Result','Reference Value','Assay / Method'];
    await run("DELETE FROM test_parameters WHERE test_id=? AND display_order>1", [panel.id]);
    await run("DELETE FROM app_migrations WHERE name='typhidot-optional-details-v2'");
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
      return response.headers.get('content-type').includes('text/html') ? response.text() : response.json();
    }

    const { tests } = await request('/tests?query=typhidot&resultEntry=1');
    const fields = tests.find(t => t.id === panel.id).parameters;
    assert.deepEqual(fields.map(p => p.parameter_name), [...names, ...details]);
    assert.deepEqual(fields.map(p => p.entryLabel), ['IgG', 'IgM', 'Result (optional)', 'Reference value (optional)', 'Method (optional)']);
    for (const field of fields.slice(0,2)) assert.deepEqual(field.entryOptions, ['Positive','Negative']);
    for (const field of fields.slice(2)) assert.equal(field.entryOptions, undefined);
    function check(html, values, [result, reference, method] = ['', '', '']) {
      const main = html.match(/<table class="results-table infectious-result-table">([\s\S]*?)<\/table>/)?.[1];
      assert.ok(main, 'missing standard investigation table');
      assert.deepEqual([...main.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map(m => m[1]),
        ['Investigation', 'Result', 'Reference Value', 'Unit']);
      assert.match(main, /SALMONELLA TYPHI, IgG, IgM<\/strong>/);
      assert.equal(main.match(/class="single-analyte-method">(.*?)<\/div>/)?.[1], method);
      assert.deepEqual([...main.matchAll(/<td>(.*?)<\/td>/g)].slice(1).map(m => m[1]), [result,reference,'']);
      const table = html.match(/<table class="infectious-interpretation-table typhidot-results" data-result-detail>([\s\S]*?)<\/table>/)?.[1];
      assert.ok(table, 'missing Typhidot table');
      assert.ok(html.indexOf(main) < html.indexOf(table) && html.indexOf(table) < html.indexOf('>Interpretation<'));
      assert.match(html, />Interpretation<[^]*?>Result<[^]*?>Remarks<[^]*?>Positive \(Reactive\)<[^]*?>Negative \(Non-Reactive\)</);
      assert.match(html, /class="single-analyte-notes infectious-notes"[^]*?>Note<[^]*?<ol>[^]*?>Uses<[^]*?<ul>/);
      assert.equal(table.match(/<tr>/g).length, 2);
      assert.deepEqual([...table.matchAll(/<t[hd]\b[^>]*>(.*?)<\/t[hd]>/g)].map(m => m[1]), ['', 'IgG','IgM','Result',...values]);
    }
    check(await request('/tests/' + panel.id + '/sample-report'), ['Negative','Positive']);
    check(await request('/tests/builder-report-preview', { name:panel.name, code:panel.code, parameters:fields }), ['Negative','Positive']);
    const { description } = await request('/tests/' + panel.id + '/standard-report-description');
    assert.match(description.note, /^Interpretation/);
    const { visit } = await request('/visits', {
      patient: { name: 'Test Panel', age: 30, gender: 'Male' }, tests: [{ id: panel.id }], amountPaid: 0
    });
    const bill = await getBillBundle(visit.id);
    const path = '/visits/' + visit.id;

    const values = ['Positive','Negative'];
    await request(path + '/results', {visitTestId: bill.tests[0].id,
      parameters: names.map((parameter_name,i) => ({parameter_name,value:values[i]}))});
    await request(path + '/finalize-report', {});
    const report = await getReportBundle(visit.id);
    check(buildReportHtml(report), values);
    const second = await request('/visits', {
      patient: { name:'Test Optional', age:31, gender:'Female' }, tests:[{id:panel.id}], amountPaid:0
    });
    const secondBill = await getBillBundle(second.visit.id);
    const optional = ['Reported separately', 'Lab range', 'ICT & review'];
    await request('/visits/' + second.visit.id + '/results', {
      visitTestId:secondBill.tests[0].id,
      parameters:[...names,...details].map((parameter_name,i) => ({ parameter_name, value:[...values,...optional][i] }))
    });
    await request('/visits/' + second.visit.id + '/finalize-report', {});
    const filled = await getReportBundle(second.visit.id);
    check(buildReportHtml(filled), values, ['Reported separately', 'Lab range', 'ICT &amp; review']);
    filled.tests[0].parameters.filter(p => details.includes(p.parameter_name)).forEach(p => { p.include_in_report = 0; });
    check(buildReportHtml(filled), values);
    const study = report.tests[0];
    for (const igg of ['Positive','Negative']) {
      for (const igm of ['Positive','Negative']) {
        study.parameters = [{parameter_name:names[1], value:igm},{parameter_name:names[0],value:igg}];
        check(buildReportHtml(report), [igg,igm]);
      }
    }
    study.parameters = [{parameter_name:names[0],value:'Reactive'}];
    check(buildReportHtml(report), ['Reactive','-']);
    study.parameters.push({parameter_name:names[1],value:'Positive',include_in_report:0});
    const partial = buildReportHtml(report);
    check(partial, ['Reactive','-']);
    study.parameters = [{ parameter_name: names[1], value: 'Negative' }];
    check(buildReportHtml(report), ['-', 'Negative']);
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});
