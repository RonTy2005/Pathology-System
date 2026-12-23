const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { get } = require('../src/db/helpers');
const { visitRouter, getReportBundle } = require('../src/routes/visitRoutes');
const { patientRouter } = require('../src/routes/patientRoutes');
const { buildReportHtml } = require('../src/utils/reportFormatter');
const cs = require('../frontend/scripts/urineCulture');

test('standalone Urine C/S formats do not change other tests or infer findings from legacy results', () => {
  for (const name of ['Urine Culture', 'Urine C/S', 'Urine CS', 'Urine Culture & Sensitivity']) assert.ok(cs.matches({ name }));
  for (const name of ['Urine RE', 'Urine RE C/S', 'Urine Culture and Sensitivity with Routine Examination', 'Urine Culture / Bacteriuria Screen', 'Blood Culture']) assert.ok(!cs.matches({ name }));
  assert.equal(cs.formatOf([{ parameter_name: 'Culture, Urine', value: 'No growth' }]), null);
  assert.equal(new Set(cs.columns.flat()).size, 37);
});

test('Urine C/S saves, reopens, switches formats and finalizes without mixing results', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const user = await get("SELECT * FROM users WHERE role='superadmin' LIMIT 1");
    user.permissions = ['manage_patients', 'manage_billing', 'enter_blood_results', 'finalize_reports', 'view_reports'];
    const app = express();
    app.use(express.json(), (req, res, next) => { req.user = user; next(); });
    app.use('/visits', visitRouter);
    app.use('/patients', patientRouter);
    app.use((err, req, res, next) => res.status(500).json({ message: err.message }));
    server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    async function request(url, payload, status = 200) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + url, payload ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
      } : {});
      const result = await response.json();
      assert.equal(response.status, status, result.message);
      return result;
    }
    const row = await get("SELECT id FROM tests WHERE name = 'Urine Culture' AND active = 1 LIMIT 1");
    const { visit } = await request('/patients', { name: 'Test Record', age: 32, gender: 'Female', createVisit: true, tests: [{ id: row.id }], paymentMode: 'cash' }, 201);
    const url = '/visits/' + visit.id;
    const visitTestId = (await request(url)).tests[0].id;
    const save = (format, values, status) => request(url + '/results', {
      visitTestId,
      parameters: Object.entries({ ...values, [cs.marker]: format }).map(([parameter_name, value]) =>
        ({ parameter_name, value, include_in_report: parameter_name !== 'Cefixime (SF)' }))
    }, status);
    await save('Growth', {}, 400);
    await save('Growth', { ...cs.templates.Growth.text, 'Organism Isolated': 'Test <isolate>', 'Colony Count': '12,345',
      'Amikacin (AK)': 'HS', 'Cefixime (SF)': 'R', 'Meropenem (MP)': 'MS', Impression: 'Unused statement' });
    const results = (await request(url)).tests[0].results;
    assert.equal(cs.formatOf(results), 'Growth');
    assert.equal(results.length, 42);
    const html = buildReportHtml({ patient: {}, visit, report: {}, tests: [{ name: 'Urine Culture', parameters: results }] });
    assert.match(html, /data-report-content="urine-cs-growth"/);
    assert.match(html, /Test &lt;isolate&gt;/);
    assert.match(html, /12,345/);
    assert.match(html, /Amikacin \(AK\)<\/td><td>HS/);
    assert.match(html, /Meropenem \(MP\)<\/td><td>MS/);
    assert.doesNotMatch(html, /Cefixime \(SF\)|Unused statement|<isolate>|No significant growth/);
    await request(url + '/results', { visitTestId, parameters: [] }, 400);
    await save('No growth', { ...cs.templates['No growth'].text, 'Organism Isolated': 'Previous result' });
    await request(url + '/finalize-report', {});
    const bundle = await getReportBundle(visit.id);
    assert.equal(bundle.tests[0].parameters.length, 3);
    const final = buildReportHtml(bundle);
    assert.match(final, /data-report-content="urine-cs-no-growth"/);
    assert.ok(final.includes(cs.templates['No growth'].text.Impression));
    assert.doesNotMatch(final, /Amikacin|Previous result|Test &lt;isolate|Colony count is/);

    const combined = await get("SELECT * FROM tests WHERE code='URINERECS' AND active=1 LIMIT 1");
    const booking = await request('/patients', { name:'Combined test', age:32, gender:'Female',
      createVisit:true, tests:[{ id:combined.id }], paymentMode:'cash' }, 201);
    const combinedUrl = '/visits/' + booking.visit.id;
    const entry = await request(combinedUrl);
    assert.equal(entry.tests.length, 1);
    const item = entry.tests[0];
    const names = item.routine_parameters.map(p => p.parameter_name);
    assert.equal(names.length, 22);
    assert.ok(names.includes('Colour') && names.includes('Micro Organism') && !names.includes('Nitrite'));
    const render = test => buildReportHtml({ patient:{}, visit:booking.visit, report:{}, tests:[test] });
    const saveBoth = (format, status = 200) => request(combinedUrl + '/results', {
      visitTestId:item.id, additionalReportText:'Unique combined note',
      parameters:Object.entries({ Colour:'Routine finding', Sediment:'Hidden finding', 'Micro Organism':'Routine detail',
        'Organism Isolated':'Sample isolate', Impression:'Sample statement', ...(format ? {[cs.marker]:format} : {}) })
        .map(([parameter_name,value]) => ({parameter_name,value,include_in_report:parameter_name !== 'Sediment'}))
    }, status);
    await saveBoth('',400);
    await saveBoth('Growth');
    const reopened = (await request(combinedUrl)).tests[0];
    assert.equal(reopened.results.length, names.length + cs.schema('Growth').length);
    const pages = render({ ...combined, parameters:reopened.results }).split('<section class="multi-report-page">');
    assert.equal(pages.length,3);
    assert.match(pages[1], /urine-routine-examination/);
    assert.match(pages[1], /Routine detail/);
    assert.doesNotMatch(pages[1], /Hidden finding|Sample isolate|Urine C\/S format/);
    assert.match(pages[2], /urine-cs-growth/);
    assert.match(pages[2], /Sample isolate/);
    assert.doesNotMatch(pages[2], /Routine detail|Sample statement/);
    await saveBoth('No growth');
    await request(combinedUrl + '/finalize-report', {});
    const report = await getReportBundle(booking.visit.id);
    assert.equal(report.tests.length,1);
    const both = buildReportHtml(report);
    assert.match(both, /Routine finding/);
    assert.match(both, /urine-cs-no-growth/);
    assert.match(both, /Sample statement/);
    assert.doesNotMatch(both, /Sample isolate|Amikacin|Hidden finding|Urine C\/S format/);
    assert.equal(both.split('Unique combined note').length,2);
    const suggestions = await request('/visits/urine-result-suggestions/' + combined.id);
    assert.deepEqual(suggestions.suggestions.colour, ['Routine finding']);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await connection.closeDatabase();
  }
});
