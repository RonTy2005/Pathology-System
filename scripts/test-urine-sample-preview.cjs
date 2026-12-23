const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sampleReport } = require('./audit-report-content.cjs');
const { buildReportHtml } = require('../src/utils/reportFormatter');

function assertCultureSamples(html) {
  const pages = html.split('<section class="multi-report-page">').slice(1);
  assert.equal(pages.length, 2);
  const [growth, noGrowth] = pages;
  assert.match(growth, /Medical Microbiology .*Growth sample/i);
  assert.match(growth, /data-report-content="urine-cs-growth"/);
  assert.match(growth, /Sample organism/);
  assert.match(growth, /<th scope="row">Colony Count<\/th><td><b>12,345<\/b><\/td>/);
  assert.match(growth, /<table class="cs-sensitivity">/);
  assert.match(growth, /Amikacin \(AK\)<\/td><td>HS/);
  assert.match(growth, /Meropenem \(MP\)<\/td><td>R/);
  assert.doesNotMatch(growth, /urine-cs-no-growth|Culture shows no growth/);
  assert.match(noGrowth, /No growth sample/i);
  assert.match(noGrowth, /data-report-content="urine-cs-no-growth"/);
  assert.ok(noGrowth.includes(require('../frontend/scripts/urineCulture').templates['No growth'].text.Impression));
  assert.doesNotMatch(noGrowth, /Sample organism|cs-sensitivity|Colony Count|Amikacin/);
  assert.doesNotMatch(html, /Urine C\/S format|data-report-content="urine-culture"/);
}

test('urine previews show both culture formats, combined RE/CS and the simplified RE table', async () => {
  const connection = require('../src/db/connection');
  const runtime = require('../src/services/cloudSyncRuntime');
  await connection.switchDatabasePath(':memory:');
  try {
    await require('../src/db/init').initializeDatabase();
    const { get, run } = require('../src/db/helpers');
    let testRow = await get("SELECT id FROM tests WHERE LOWER(name) = 'urine re' LIMIT 1");
    if (!testRow) testRow = await run("INSERT INTO tests (name, code, category, sample_type, report_body, price, active) VALUES ('Urine RE', 'SAMPLE_URINE_TEST', 'Biochemistry', 'Urine', '', 100, 1)");
    await run('UPDATE tests SET report_body = ? WHERE id = ?', ['', testRow.id]);
    await run('DELETE FROM test_parameters WHERE test_id = ?', [testRow.id]);
    const fields = require('../src/services/reportSchemaService').getFallbackReportParameters({ name: 'Urine RE' });
    for (const [index, field] of fields.entries()) {
      await run('INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, ?, ?)', [testRow.id, field.parameterName, field.unit, field.normalRange, field.entryMode, index + 1]);
    }
    let cloudHtml;
    runtime.setCloudSyncService({ startSamplePreview: (_id, render) => {
      cloudHtml = render('https://example.test/sample');
      return { html: cloudHtml, jobId: 'a'.repeat(32) };
    } });
    const { testRouter } = require('../src/routes/testRoutes');
    const { patientPortalRouter } = require('../src/routes/patientPortalRoutes');
    const { PERMISSIONS } = require('../src/config/constants');
    const preview = (testId, path = '/:id/sample-report', body) => new Promise((resolve, reject) => {
      const router = path.startsWith('/sample/test/') ? patientPortalRouter : testRouter;
      const route = router.stack.find(layer => layer.route?.path === path).route;
      let index = 0;
      const req = { params: { id: String(testId), testId: String(testId) }, body, query: {}, user: { permissions: [PERMISSIONS.MANAGE_TESTS] }, headers: {}, protocol: 'http', get: () => 'localhost:3000' };
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, set() { return this; }, type() { return this; }, json(body) { resolve({ statusCode: this.statusCode, body }); }, send(body) { resolve({ statusCode: this.statusCode, body }); } };
      function next(error) { if (error) return reject(error); const layer = route.stack[index++]; if (!layer) return reject(Error('No response')); Promise.resolve(layer.handle(req, res, next)).catch(reject); }
      next();
    });
    const culture = await get("SELECT id FROM tests WHERE LOWER(name) = 'urine culture' LIMIT 1");
    const printable = await preview(culture.id);
    assert.equal(printable.statusCode, 200);
    assertCultureSamples(printable.body);
    assertCultureSamples(cloudHtml);
    assertCultureSamples((await preview(culture.id, '/sample/test/:testId/report')).body);
    assertCultureSamples((await preview(culture.id, '/builder-report-preview', { name: 'Urine C/S', sampleType: 'Urine' })).body);
    for (const code of ['SPUTUMCS', 'SPUTUMNONAFB']) {
      const sputum = await get('SELECT id FROM tests WHERE code = ?', [code]);
      const result = await preview(sputum.id);
      for (const html of [result.body, cloudHtml, (await preview(sputum.id, '/sample/test/:testId/report')).body]) {
        const pages = html.split('<section class="multi-report-page">').slice(1);
        assert.equal(pages.length, 2);
        assert.ok(pages[0].includes('sputum-cs-growth') && pages[0].includes('Sample antibiotic A</td><td>Sample result A'));
        assert.ok(pages[1].includes('sputum-cs-no-growth') && !pages[1].includes('Sample antibiotic'));
        assert.ok(!/Amikacin|urine-cs-growth|Sputum C\/S format/.test(html));
      }
    }
    const combined = await get("SELECT id FROM tests WHERE code='URINERECS'");
    const sample = await preview(combined.id);
    assert.match(sample.body, /urine-routine-examination/);
    assert.match(sample.body, /urine-cs-growth/);
    assert.equal(sample.body.split('data-print-style="letterhead"').length, 2);
    const result = await preview(testRow.id);
    assert.equal(result.statusCode, 200);
    const table = result.body.match(/<table class="results-table urine-routine-table"><tbody>([\s\S]*?)<\/tbody><\/table>/)?.[1];
    assert.ok(table, 'the actual sample route renders the urine table');
    const rows = [...table.matchAll(/<tr><td>([^<]+)<\/td>/g)].map(match => match[1]);
    assert.equal(rows.length, 22);
    assert.equal(rows.at(-1), 'Others');
    for (const field of ['Nitrite', 'Leukocyte Esterase', 'Bacteria', 'Yeast / Fungal Elements', 'Parasites / Trichomonas', 'Mucus', 'Specimen / Collection Type', 'Laboratory Interpretation', 'Comments / Limitations']) assert.equal(rows.includes(field), false, `${field} should not be on the sample`);
    assert.match(result.body, /Please interpret these findings with the clinical history/);

    const saved = { name: 'Urine RE', parameters: [{ parameter_name: 'Nitrite', value: 'Positive' }, { parameter_name: 'Bacteria', value: 'Previously recorded finding' }] };
    const savedHtml = buildReportHtml({ ...sampleReport(saved), isPreview: false });
    assert.match(savedHtml, /<td>Nitrite<\/td><td>Positive<\/td>/);
    assert.match(savedHtml, /Previously recorded finding/);
  } finally { runtime.setCloudSyncService(null); await connection.closeDatabase(); }
});
