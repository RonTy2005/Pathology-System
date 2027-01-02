const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { get, run } = require('../src/db/helpers');
const { testRouter } = require('../src/routes/testRoutes');
const { patientRouter } = require('../src/routes/patientRoutes');
const { patientPortalRouter } = require('../src/routes/patientPortalRoutes');
const { visitRouter, getReportBundle } = require('../src/routes/visitRoutes');
const { buildReportHtml } = require('../src/utils/reportFormatter');
const { sputumDates, sputumAfbDays } = require('../src/config/sputumAfb');

function assertAfbNote(html) {
  const note = '<div class="test-summary-note"><strong>Note:</strong> A negative sputum smear does not rule out tuberculosis.';
  assert.equal(html.split(note).length, 2);
  assert.ok(html.indexOf(note) > html.lastIndexOf('SPUTUM FOR A.F.B'));
  assert.ok(html.indexOf('<strong>Comments:</strong>') > html.indexOf(note));
}

test('daily Sputum AFB dates cross calendar boundaries without changing undated tests', () => {
  assert.deepEqual(Object.values(sputumDates(3, '2024-02-28')), ['2024-02-28', '2024-02-29', '2024-03-01']);
  for (const name of ['Sputum AFB Stain', 'Sputum Examination, AFB', 'Sputum Culture (Non AFB)', 'AFB Culture & Sensitivity']) {
    assert.equal(sputumAfbDays({ name }), 0);
  }
});

test('the billed Sputum AFB variant controls entry, preview and finalized rows', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const user = await get("SELECT * FROM users WHERE role='superadmin' LIMIT 1");
    user.permissions = ['manage_patients', 'backdate_registration', 'manage_billing', 'manage_tests', 'enter_blood_results', 'finalize_reports', 'view_reports'];
    const app = express();
    app.use(express.json(), (req, res, next) => { req.user = user; next(); });
    app.use('/visits', visitRouter);
    app.use('/patients', patientRouter);
    app.use('/tests', testRouter);
    app.use('/portal', patientPortalRouter);
    server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    async function request(path, payload) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + path, payload ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      } : {});
      if (!response.ok) assert.fail(await response.text());
      return response.headers.get('content-type').includes('text/html') ? response.text() : response.json();
    }
    const catalogue = async () => (await request('/tests?query=Sputum%20AFB')).tests.filter(t => sputumAfbDays(t));
    const items = await catalogue();
    assert.equal(items.length, 3);
    for (const [i, item] of items.entries()) {
      const days = i + 1;
      assert.equal(item.price, 0);
      assert.equal(item.parameters.length, days * 2);
      const preview = await request('/tests/builder-report-preview', { name: item.name, code: item.code });
      assert.equal(preview.match(/SPUTUM FOR A\.F\.B/g)?.length, days);
      const qrPreview = await request('/portal/sample/test/' + item.id + '/report');
      assertAfbNote(preview);
      assertAfbNote(qrPreview);
      assert.equal(qrPreview.match(/A\.F\.B Not Found\./g)?.length, days);
      assert.doesNotMatch(qrPreview, /Sample value/);
      const { visit } = await request('/patients', { name: 'Sample ' + days, age: 30, gender: 'Female', createVisit: true,
        registrationTime: '2025-12-31T10:00:00', tests: [{ id: item.id }], paymentMode: 'cash' });
      const url = '/visits/' + visit.id;
      const [entry] = (await request(url)).tests;
      assert.equal(entry.name, item.name);
      assert.deepEqual(Object.values(entry.sputum_dates), ['2025-12-31', '2026-01-01', '2026-01-02'].slice(0, days));
      const parameters = item.parameters.map(({ parameter_name }, index) => ({
        parameter_name, value: entry.sputum_dates[parameter_name] ?? ('Finding ' + index),
      }));
      parameters[0].value = '2025-12-30';
      await request(url + '/results', { visitTestId: entry.id, parameters });
      assert.equal((await request(url)).tests[0].results[0].value, '2025-12-30');
      await request(url + '/finalize-report', {});
      const bundle = await getReportBundle(visit.id);
      const html = buildReportHtml(bundle);
      assertAfbNote(html);
      assert.equal(html.match(/SPUTUM FOR A\.F\.B/g)?.length, days);
      assert.match(html, /30\.12\.25/);
      assert.match(html, /Finding 1/);
      assert.doesNotMatch(html, /A\.F\.B Not Found|Auramine Grade/);
      bundle.tests[0].parameters[1].value = '';
      assert.doesNotMatch(buildReportHtml(bundle), /A\.F\.B Not Found|Finding 1/);
      if (days === 3) {
        assert.match(html, /02\.01\.26/);
        bundle.tests[0].parameters[3].include_in_report = 0;
        const filtered = buildReportHtml(bundle);
        assertAfbNote(filtered);
        assert.doesNotMatch(filtered, /Finding 3|01\.01\.26/);
        assert.match(filtered, /Finding 5/);
      }
    }
    await run('UPDATE tests SET price = 275 WHERE id = ?', [items[1].id]);
    await initializeDatabase();
    assert.deepEqual((await catalogue()).map(t => t.price), [0, 275, 0]);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await connection.closeDatabase();
  }
});
