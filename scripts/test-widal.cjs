const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { get } = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');
const { visitRouter, getReportBundle, getBillBundle } = require('../src/routes/visitRoutes');
const { testRouter } = require('../src/routes/testRoutes');
const { buildReportHtml, orderResultEntryParameters } = require('../src/utils/reportFormatter');
const { sampleReport } = require('./audit-report-content.cjs');

function grid(html) {
  const table = html.match(/<table class="results-table widal-grid">([\s\S]*?)<\/table>/)?.[1];
  assert.ok(table, 'Expected a Widal result grid');
  const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(row =>
    [...row[1].matchAll(/<t[hd]\b[^>]*>(.*?)<\/t[hd]>/g)].map(cell => cell[1].replace(/<[^>]*>/g, '')));
  assert.deepEqual(rows.shift(), ['Dilution method', '1:40', '1:80', '1:160', '1:320', 'Titre']);
  assert.deepEqual(rows.map(row => row.shift()), ['Salmonella typhi (O)', 'Salmonella typhi (H)',
    'Salmonella paratyphi A (AH)', 'Salmonella paratyphi B (BH)']);
  assert.ok(html.includes('widal-interpretation-table'));
  return rows;
}

test('only new editable Widal grids preset negatives and require review', () => {
  const source = fs.readFileSync(require.resolve('../frontend/scripts/common.js'), 'utf8');
  const context = {};
  vm.runInNewContext(
    source.slice(source.indexOf('function normalizeCalculationParameterName('), source.indexOf('const ADDITIONAL_RICH_PREFIX')) +
    source.slice(source.indexOf('function prepareResultEntryParameters('), source.indexOf('function attachSputumSensitivity(')),
    context
  );
  const name = 'Widal Slide Agglutination Test';
  const parameters = orderResultEntryParameters({ name });
  const render = (saved, disabled = false) => context.renderResultEntryFields({ name, parameters }, saved, {}, null, disabled);
  const fresh = render([]);
  assert.equal(fresh.match(/<option value="Negative" selected/g).length, 16);
  assert.equal(fresh.match(/placeholder="Titre" value=""/g).length, 4);
  assert.ok(fresh.includes('data-widal-review'));
  const box = { checked: false, focus() {} };
  assert.throws(() => context.validateWidalEntry({ querySelector: () => box }), /Review the Widal/);
  box.checked = true;
  context.validateWidalEntry({ querySelector: () => box });
  const reopened = render([{ ...parameters[0], value: 'Positive' }, { ...parameters[4], value: '1:80' }]);
  assert.ok(reopened.includes('value="Positive" selected') && reopened.includes('value="1:80"'));
  assert.doesNotMatch(reopened, /data-widal-review|value="Negative" selected/);
  assert.doesNotMatch(render([], true), /data-widal-review|value="Negative" selected/);
  const legacy = render([{ parameter_name: 'TO', value: '1:40' }]);
  assert.ok(legacy.includes('value="1:40"') && !legacy.includes('data-widal-choice'));
});

test('Widal slide formats preserve earlier titres and leave other test formats alone', () => {
  const legacy = [{ parameter_name: 'Salmonella typhi O (TO)', value: '1:80' }];
  const name = 'Widal Slide Agglutination Test';
  const old = buildReportHtml(sampleReport({ name, parameters: legacy }));
  assert.ok(old.includes('class="results-table widal-table"') && old.includes('>1:80</span>'));
  assert.ok(grid(buildReportHtml(sampleReport({ name, parameters: [] }))).flat().every(value => value === ''));
  for (const alias of ['Widal', 'Widal Test, Slide', 'Widal Test (Slide Method)', name]) {
    assert.equal(orderResultEntryParameters({ name: alias, parameters: legacy }).length, 20);
  }
  for (const test of [{ name: 'Widal Test (Tube method)' }, { name: 'Hb, TC, DC, ESR, MP & Widal' },
    { name, report_body: 'Manual template' }]) {
    assert.deepEqual(orderResultEntryParameters({ ...test, parameters: legacy }), legacy);
  }
});

test('Widal slide catalogue, save, reopen, revise and finalize retain each cell independently', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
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
    async function request(path, body, status = 200) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + path, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      } : {});
      assert.equal(response.status, status, response.ok ? path : await response.text());
      if (!response.ok) return;
      return response.headers.get('content-type').includes('text/html') ? response.text() : response.json();
    }
    const panel = (await request('/tests?query=widal&resultEntry=1')).tests.find(t => t.code === 'WIDALSLIDE');
    const fields = panel.parameters;
    assert.equal(new Set(fields.map(p => p.parameter_name)).size, 20);
    const emptySample = Array.from({ length: 4 }, () => ['Negative', 'Negative', 'Negative', 'Negative', '']);
    assert.deepEqual(grid(await request('/tests/' + panel.id + '/sample-report')), emptySample);
    assert.deepEqual(grid(await request('/tests/builder-report-preview', panel)), emptySample);
    const { visit } = await request('/visits', {
      patient: { name: 'Test Panel', age: 30, gender: 'Male' }, tests: [{ id: panel.id }], amountPaid: 0
    }, 201);
    const visitTestId = (await getBillBundle(visit.id)).tests[0].id;
    const path = '/visits/' + visit.id;
    const save = (parameters, status) => request(path + '/results', { visitTestId, parameters }, status);
    const rows = fields.map(({ parameter_name }, i) => ({ parameter_name, value: emptySample.flat()[i] }));
    rows[0].value = 'positive';
    rows[4].value = '<1:40';
    rows[7].value = '';
    rows[8].value = 'Positive';
    rows[8].include_in_report = false;
    rows[9].value = 'Manual & reviewed';
    await save(rows.slice().reverse());
    const saved = (await request(path)).tests[0].results;
    assert.equal(saved[0].value, 'Positive');
    assert.equal(saved[8].include_in_report, 0);
    assert.equal(saved[4].value, '<1:40');
    await save([{ parameter_name: 'TO', value: '1:40' }], 400);
    await save([{ ...saved[0], value: 'invalid' }], 400);
    await save(saved.slice(1), 400);
    saved[17].value = 'Positive';
    await save(saved);
    await request(path + '/finalize-report', {});
    const html = buildReportHtml(await getReportBundle(visit.id));
    assert.deepEqual(grid(html), [
      ['Positive', 'Negative', 'Negative', 'Negative', '&lt;1:40'],
      ['Negative', 'Negative', '', '', 'Manual &amp; reviewed'],
      ['Negative', 'Negative', 'Negative', 'Negative', ''],
      ['Negative', 'Negative', 'Positive', 'Negative', ''],
    ]);
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});
