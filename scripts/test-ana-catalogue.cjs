const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { all, get, run } = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');
const { testRouter } = require('../src/routes/testRoutes');
const { visitRouter, getBillBundle, getReportBundle } = require('../src/routes/visitRoutes');
const { buildReportHtml, orderResultEntryParameters } = require('../src/utils/reportFormatter');
const { searchCatalogue, catalogueDisplayName, isAnfQualitativeTest } = require('../frontend/scripts/catalogueSearch');

test('ANA finds the qualitative screen before unrelated analyses and keeps other assays separate', () => {
  const screen = { name: 'ANF (Anti Nuclear Factor) Qualitative' };
  const other = ['Semen Analysis', 'ANA Profile', 'ANA / ANF (Anti Nuclear Antibody) - ELISA',
    'ANA / ANF (Anti Nuclear Antibody) - Semiquantitative', 'ANF (Anti Nuclear Factor) Quantitative',
    'Autoimmune Profile', 'Urine Analysis'].map(name => ({name}));
  for (const query of [' ANA ', 'A.N.A.', 'anf', 'anti-nuclear antibody', 'ANA / ANF', 'Antinuclear antibodies']) {
    assert.equal(searchCatalogue([...other, screen], query)[0], screen);
  }
  for (const assay of other) assert.equal(isAnfQualitativeTest(assay), false);
  assert.equal(isAnfQualitativeTest({name:'ANA', parameters:[{parameter_name:'ANA Titre'}, {parameter_name:'Pattern'}]}), false);
  assert.equal(isAnfQualitativeTest({name:'ANA', parameters:[{parameter_name:'Result', unit:'U/mL'}]}), false);
  assert.deepEqual(searchCatalogue([screen], 'analysis'), []);
  const parameters = [{parameter_name:'Local result'}];
  assert.equal(orderResultEntryParameters({...screen, parameters, report_body:'Lab template'}), parameters);
});

test('new and legacy ANA catalogue entries support preview, billing, entry and finalized reports', async () => {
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
    const find = async query => (await request('/tests?query=' + encodeURIComponent(query))).tests[0];
    const fresh = await find('ANA');
    assert.match(fresh.name, /^ANA /);
    assert.equal(fresh.code, 'ANFQUAL001');
    for (const value of ['Positive', 'Negative']) {
      if (value === 'Negative') {
        await run("UPDATE tests SET name='ANF (Anti Nuclear Factor) Qualitative', code=NULL, price=400 WHERE id=?", [fresh.id]);
        await initializeDatabase();
      }
      const active = await all('SELECT * FROM tests WHERE active=1');
      assert.equal(active.filter(isAnfQualitativeTest).length, 1);
      assert.equal(searchCatalogue(active, 'ana')[0].id, fresh.id);
      for (const term of ['ANA', 'ANF', 'Anti Nuclear Antibody', 'antinuClear factor', 'ANA / ANF']) {
        assert.equal((await find(term)).id, fresh.id);
      }
      const screen = await find('ANA');
      assert.match(catalogueDisplayName(screen), /^ANA \/ ANF/);
      const sample = await request('/tests/' + screen.id + '/sample-report');
      assert.match(sample, /anf-qualitative-table/);
      assert.match(sample, /ANTINUCLEAR ANTIBODY \(ANA\)/);
      assert.match(sample, /<strong[^>]*>Negative<\/strong>/);
      const { visit } = await request('/visits', {
        patient:{name:'Example',age:32,gender:'Female'},tests:[{id:screen.id}],amountPaid:0
      });
      const bill = await getBillBundle(visit.id);
      assert.equal(bill.tests[0].price, value === 'Negative' ? 400 : 0);
      const entry = (await request('/tests?resultEntry=1&query=' + encodeURIComponent(bill.tests[0].name))).tests[0];
      assert.equal(entry.id, screen.id);
      const [field] = entry.parameters;
      assert.deepEqual(field.entryOptions, ['Negative', 'Positive', 'Equivocal']);
      assert.ok(!field.default_result);
      const path = '/visits/' + visit.id;
      await request(path + '/results', {visitTestId:bill.tests[0].id, parameters:[{parameter_name:field.parameter_name, value}]});
      assert.equal((await request(path)).tests[0].results[0].value, value);
      await request(path + '/finalize-report', {});
      const html = buildReportHtml(await getReportBundle(visit.id));
      assert.match(html, /anf-qualitative-interpretation-table/);
      assert.ok(html.includes('>' + value + '</strong>'));
    }
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});
