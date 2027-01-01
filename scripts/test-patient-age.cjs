const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { get } = require('../src/db/helpers');
const { ACCESS_CONTROLS, PERMISSIONS } = require('../src/config/constants');
const { patientRouter } = require('../src/routes/patientRoutes');
const { visitRouter, getBillBundle, getReportBundle } = require('../src/routes/visitRoutes');
const { buildBillHtml } = require('../src/utils/billFormatter');
const { buildReportHtml } = require('../src/utils/reportFormatter');
const { buildImagingPatientHeader } = require('../frontend/scripts/imaging-report-content');
const PatientAge = require('../frontend/scripts/patient-age');

test('age descriptions retain their own units and are escaped in imaging reports', () => {
  for (const [value, display] of [[0, '0 Years'], ['30', '30 Years'], ['5 years 6 months', '5 years 6 months'],
    ['7 days', '7 days'], ['  3 wks  ', '3 wks'], ['<1 month', '&lt;1 month'], [null, '-']]) {
    const html = buildImagingPatientHeader({ study: { age: value } });
    assert.ok(html.includes('Age : ' + display + '</div>'), display);
  }
  for (const value of [false, {}, [], -1, 'A'.repeat(65), '1\nmonth']) {
    assert.equal(PatientAge.parse(value), undefined);
    assert.equal(PatientAge.validOnline(value), false);
  }
});

test('ages survive registration, billing, search, both edit paths and report generation', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const user = await get("SELECT * FROM users WHERE role='superadmin' LIMIT 1");
    user.permissions = Object.values(PERMISSIONS);
    user.accessControls = { [ACCESS_CONTROLS.EDIT_PATIENT_DETAILS]: true };
    const app = express();
    app.use(express.json(), (req, res, next) => { req.user = user; next(); });
    app.use('/patients', patientRouter);
    app.use('/visits', visitRouter);
    server = await new Promise(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    async function request(path, body, method = 'POST') {
      const response = await fetch('http://127.0.0.1:' + server.address().port + path, body ? {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      } : {});
      assert.ok(response.ok, response.ok ? '' : await response.text());
      return response.json();
    }

    const direct = await request('/patients', { name: 'Numeric', age: '0', gender: 'Male' });
    assert.equal(direct.patient.age, 0);
    const registered = await request('/patients', { name: 'Text', age: '2 months', gender: 'Female', createVisit: true });
    assert.equal(registered.patient.age, '2 months');
    const testRow = await get("SELECT id FROM tests WHERE name='Triglycerides'");
    const patient = { name: 'Example', gender: 'Female', age: '5 years 6 months' };
    const { visit } = await request('/visits', { patient, tests: [testRow] });
    const bill = await getBillBundle(visit.id);
    assert.ok(buildBillHtml(bill).includes('5 years 6 months / Female'));
    const [found] = await request('/patients/search?q=Example');
    assert.equal(found.age, patient.age);
    await request('/patients/' + found.id, { ...patient, age: '7 days' }, 'PATCH');
    await request('/visits/' + visit.id + '/results', { visitTestId: bill.tests[0].id,
      parameters: [{ parameter_name: 'Triglycerides', value: '100' }] });
    await request('/visits/' + visit.id + '/finalize-report', {});
    assert.ok(buildReportHtml(await getReportBundle(visit.id)).includes('Age : 7 days</div>'));
    await request('/patients/' + found.id, { ...patient, visitId: visit.id, age: '<1 month' }, 'PATCH');
    assert.ok(buildBillHtml(await getBillBundle(visit.id)).includes('&lt;1 month / Female'));
    assert.ok(buildReportHtml(await getReportBundle(visit.id)).includes('Age : &lt;1 month</div>'));
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});
