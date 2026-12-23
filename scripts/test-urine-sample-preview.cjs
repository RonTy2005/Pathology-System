const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sampleReport } = require('./audit-report-content.cjs');
const { buildReportHtml } = require('../src/utils/reportFormatter');

test('the actual urine sample-report route ends at Others without nitrite or extra fields', async () => {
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
    runtime.setCloudSyncService({ startSamplePreview: (_id, render) => ({ html: render('https://example.test/sample'), jobId: 'a'.repeat(32) }) });
    const route = require('../src/routes/testRoutes').testRouter.stack.find(layer => layer.route?.path === '/:id/sample-report' && layer.route.methods.get).route;
    const { PERMISSIONS } = require('../src/config/constants');
    const preview = testId => new Promise((resolve, reject) => {
      let index = 0;
      const req = { params: { id: String(testId) }, query: {}, user: { permissions: [PERMISSIONS.MANAGE_TESTS] }, headers: {}, protocol: 'http', get: () => 'localhost:3000' };
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, set() { return this; }, type() { return this; }, json(body) { resolve({ statusCode: this.statusCode, body }); }, send(body) { resolve({ statusCode: this.statusCode, body }); } };
      function next(error) { if (error) return reject(error); const layer = route.stack[index++]; if (!layer) return reject(Error('No response')); Promise.resolve(layer.handle(req, res, next)).catch(reject); }
      next();
    });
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
