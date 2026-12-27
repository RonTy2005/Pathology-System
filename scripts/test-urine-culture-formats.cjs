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

function assertGrowthDetails(html, count) {
  const table = html.match(/<table class="cs-findings cs-growth-details"[^>]*>([\s\S]*?)<\/table>/)?.[1];
  assert.ok(table, 'Growth report has a separate findings table');
  const rows = [...table.matchAll(/<tr><th scope="row">([^<]+)<\/th><td>([\s\S]*?)<\/td><\/tr>/g)];
  assert.deepEqual(rows.map(row => row[1]), ['Specimen', 'Impression', 'Colony Count']);
  assert.ok(!rows[1][2].includes(count));
  assert.equal(rows[2][2].replace(/<[^>]+>/g, ''), count);
}

test('Growth prints a ticked count on its own row even with a long impression and legacy field casing', () => {
  const count = { parameter_name: 'Colony count ', value: '>10^5 CFU/mL', include_in_report: 1, value_bold: 1 };
  const parameters = [
    { parameter_name: cs.marker, value: 'Growth' },
    { parameter_name: 'Specimen', value: 'Urine' },
    { parameter_name: 'Organism Isolated', value: 'Sample organism' },
    { parameter_name: 'Culture Method', value: 'Long description '.repeat(15) },
    count,
  ];
  const render = readOnlyView => buildReportHtml({ patient: {}, visit: {}, report: {}, readOnlyView,
    tests: [{ name: 'Urine Culture', parameters }] });
  for (const readOnlyView of [true, false]) assertGrowthDetails(render(readOnlyView), '&gt;10^5 CFU/mL');
  count.include_in_report = 0;
  assert.doesNotMatch(render(false), /Colony Count|10\^5 CFU/);
});

test('Urine and sputum C/S save, reopen, switch formats and finalize without mixing results', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const user = await get("SELECT * FROM users WHERE role='superadmin' LIMIT 1");
    user.permissions = ['manage_tests', 'manage_patients', 'manage_billing', 'enter_blood_results', 'finalize_reports', 'view_reports'];
    const app = express();
    app.use(express.json(), (req, res, next) => { req.user = user; next(); });
    app.use('/visits', visitRouter);
    app.use('/tests', require('../src/routes/testRoutes').testRouter);
    app.use('/patients', patientRouter);
    app.use((err, req, res, next) => res.status(500).json({ message: err.message }));
    server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    async function request(url, payload, status = 200) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + url, payload ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
      } : {});
      if (url.endsWith('/sample-report') && response.ok) return response.text();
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
    assertGrowthDetails(html, '12,345');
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
    assert.doesNotMatch(final, /Amikacin|Previous result|Test &lt;isolate|Colony Count/);

    const growthVisit = (await request('/patients', { name: 'Growth sample', age: 32, gender: 'Female',
      createVisit: true, tests: [{ id: row.id }], paymentMode: 'cash' }, 201)).visit;
    const growthUrl = '/visits/' + growthVisit.id;
    const growthTest = (await request(growthUrl)).tests[0];
    await request(growthUrl + '/results', { visitTestId: growthTest.id, parameters: results });
    await request(growthUrl + '/finalize-report', {});
    const savedGrowth = await getReportBundle(growthVisit.id);
    assertGrowthDetails(buildReportHtml(savedGrowth), '12,345');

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
    assert.equal(cs.forTest({ name: 'Sputum AFB (1 day)' }), null);
    for (const specimen of ['Stool', 'Pus']) {
      const code = specimen.toUpperCase() + 'RE';
      const { tests } = await request('/tests?query=' + code + '&resultEntry=1');
      const panel = tests.find(t => t.code === code);
      assert.equal(panel.price, 0);
      assert.equal(cs.forTest(panel), null);
      assert.deepEqual(panel.parameters.map(p => p.routineSection).filter(Boolean),
        ['Physical examination', 'Microscopical examination']);
      const label = 'data-report-content="' + specimen.toLowerCase() + '-routine-examination"';
      const sample = await request('/tests/' + panel.id + '/sample-report');
      assert.ok(sample.includes(label), 'Sample ' + specimen);
      const { visit } = await request('/patients', { name:'Sample', age:32, gender:'Female',
        createVisit:true, tests:[{ id:panel.id }], paymentMode:'cash' }, 201);
      const path = '/visits/' + visit.id;
      const visitTestId = (await request(path)).tests[0].id;
      await request(path + '/results', { visitTestId, parameters: panel.parameters.map(p => ({
        parameter_name:p.parameter_name, value:specimen + ' ' + p.parameter_name, include_in_report:p.parameter_name !== 'RBC'
      })) });
      const history = await request('/visits/urine-result-suggestions/' + panel.id);
      assert.deepEqual(history.suggestions.colour, [specimen + ' Colour']);
      await request(path + '/finalize-report', {});
      const html = buildReportHtml(await getReportBundle(visit.id));
      assert.ok(html.includes(label) && html.includes(specimen + ' Colour') && html.includes(specimen + ' Pus Cells'));
      assert.ok(!html.includes(specimen + ' RBC') && !html.includes('>RBC</td>'));
      assert.ok(html.includes('REPORT ON EXAMINATION OF ' + specimen.toUpperCase()));
    }
    for (const [code, specimen] of [['PUSCS','Pus'], ['STOOLCULTURE','Stool'], [null,'Semen']]) {
      const test = code ? await get('SELECT * FROM tests WHERE code=?', [code])
        : await get("SELECT * FROM tests WHERE name='Semen Culture' AND active=1 LIMIT 1");
      const profile = cs.forTest(test);
      assert.equal(profile.key, specimen.toLowerCase());
      if (specimen === 'Semen') {
        assert.equal(cs.forTest({name:'Spermoculture'}), profile);
        assert.equal(cs.forTest({name:'Semen Analysis - Seminogram'}), null);
        const sample = await request('/tests/' + test.id + '/sample-report');
        assert.ok(sample.includes('semen-cs-growth') && sample.includes('semen-cs-no-growth'));
      }
      assert.equal(profile, cs.forTest({name: specimen + ' C/S'}));
      assert.equal(profile, cs.forTest({name: specimen + ' Culture and Sensitivity'}));
      const previews = await require('../src/services/combinedUrineService').prepareCulturePreviewTests([test]);
      assert.deepEqual(previews.map(t => profile.formatOf(t.parameters)), ['Growth', 'No growth']);
      const { visit } = await request('/patients', { name:'Sample', age:32, gender:specimen === 'Semen' ? 'Male' : 'Female',
        createVisit:true, tests:[{ id:test.id }], paymentMode:'cash' }, 201);
      const path = '/visits/' + visit.id;
      const visitTestId = (await request(path)).tests[0].id;
      const submit = (values, status) => request(path + '/results', {
        visitTestId, parameters:Object.entries(values).map(([parameter_name, value]) => ({parameter_name, value}))
      }, status);
      await submit({ [cs.marker]: 'Growth', 'Organism Isolated': 'Invalid marker' }, 400);
      await submit({ [profile.marker]: 'No growth', ...profile.templates['No growth'].text });
      const negative = render({ ...test, parameters:(await request(path)).tests[0].results });
      assert.ok(negative.includes(profile.key + '-cs-no-growth') && negative.includes('No growth.'));
      const edited = profile.organisms[0] + ' (edited)';
      await submit({ [profile.marker]: 'Growth', ...profile.templates.Growth.text, 'Organism Isolated': edited,
        'Colony Count':'12,345', 'Amikacin (AK)':'HS' });
      await request(path + '/finalize-report', {});
      const printed = buildReportHtml(await getReportBundle(visit.id));
      assert.ok(printed.includes(profile.key + '-cs-growth') && printed.includes(edited));
      assert.ok(printed.includes('>' + specimen + '</td>') && printed.includes('12,345') && printed.includes('>HS</td>'));
      assert.ok(!printed.includes('No growth.'));
    }
    for (const code of ['SPUTUMCS', 'SPUTUMNONAFB']) {
      const sputum = await get('SELECT id, name FROM tests WHERE code = ? AND active = 1', [code]);
      assert.equal(cs.forTest(sputum), cs.sputum);
      const { visit } = await request('/patients', { name:'Sample', age:32, gender:'Female',
        createVisit:true, tests:[{ id:sputum.id }], paymentMode:'cash' }, 201);
      const path = '/visits/' + visit.id;
      const visitTestId = (await request(path)).tests[0].id;
      const submit = (values, status) => request(path + '/results', {
        visitTestId, parameters:Object.entries(values).map(([parameter_name, value]) =>
          ({ parameter_name, value, include_in_report:parameter_name !== 'Sensitivity 4', value_bold:parameter_name === 'Sensitivity 2' }))
      }, status);
      await submit({ [cs.marker]:'Growth', 'Organism Isolated':'Wrong specimen' }, 400);
      await submit({ [cs.sputum.marker]:'Growth' }, 400);
      await submit({ [cs.sputum.marker]:'Growth', Specimen:'Sputum', 'Organism Isolated':'Test <isolate>', 'Colony Count':'12,345',
        'Antibiotic 1':'Test A', 'Sensitivity 1':'Value A', 'Antibiotic 2':'MissingResult', 'Sensitivity 2':' ',
        'Sensitivity 3':'MissingDrug', 'Antibiotic 4':'HiddenName', 'Sensitivity 4':'HiddenResult',
        'Antibiotic 5':'Test B', 'Sensitivity 5':'Value B' });
      const saved = (await request(path)).tests[0].results;
      assert.equal(cs.sputum.formatOf(saved), 'Growth');
      assert.ok(saved.some(p => p.value === 'MissingResult') && saved.some(p => p.value === 'MissingDrug'));
      const checkGrowth = html => {
        assertGrowthDetails(html, '12,345');
        assert.ok(html.includes('data-report-content="sputum-cs-growth"') && html.includes('Test &lt;isolate&gt;'));
        assert.ok(html.includes('Test A</td><td>Value A') && html.includes('Test B</td><td>Value B'));
        assert.ok(!/MissingResult|MissingDrug|HiddenName|HiddenResult|Amikacin|Sputum C\/S format/.test(html));
      };
      checkGrowth(render({ ...sputum, parameters:saved }));
      if (code === 'SPUTUMNONAFB') {
        await submit({ [cs.sputum.marker]:'No growth', Specimen:'Sputum', Impression:'Sample statement' });
      }
      await request(path + '/finalize-report', {});
      const completed = buildReportHtml(await getReportBundle(visit.id));
      if (code === 'SPUTUMCS') checkGrowth(completed);
      else {
        assert.ok(completed.includes('data-report-content="sputum-cs-no-growth"') && completed.includes('Sample statement'));
        assert.ok(!/Test A|Value B|Colony Count|<table class="cs-sensitivity/.test(completed));
      }
    }
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await connection.closeDatabase();
  }
});
