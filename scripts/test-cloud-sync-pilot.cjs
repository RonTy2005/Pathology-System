const { test } = require('node:test');
const assert = require('node:assert/strict');

test('pilot sends only its selected test visit and queues later changes', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, get, all } = require('../src/db/helpers');
  let pilot;
  try {
    for (const sql of [
      'CREATE TABLE visits (id INTEGER PRIMARY KEY, patient_id INTEGER, doctor_id INTEGER, associate_id INTEGER, associate_label TEXT, bill_no TEXT, created_at TEXT, sample_source TEXT, amount_due REAL, patient_portal_token TEXT)',
      'CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER, test_id INTEGER)',
      'CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT, category TEXT)',
      'CREATE TABLE patients (id INTEGER PRIMARY KEY, patient_code TEXT, name TEXT, age INTEGER, gender TEXT)',
      'CREATE TABLE doctors (id INTEGER PRIMARY KEY, name TEXT)',
      'CREATE TABLE associates (id INTEGER PRIMARY KEY, name TEXT)',
      'CREATE TABLE reports (id INTEGER PRIMARY KEY, visit_id INTEGER)',
      'CREATE TABLE results (id INTEGER PRIMARY KEY, visit_test_id INTEGER)',
      'CREATE TABLE imaging_report_files (id INTEGER PRIMARY KEY, visit_test_id INTEGER, mime_type TEXT, file_data BLOB)',
      'CREATE TABLE imaging_text_reports (id INTEGER PRIMARY KEY, visit_test_id INTEGER, title TEXT, report_text TEXT, status TEXT, finalized_at TEXT, report_doctor_json TEXT, display_received_at TEXT, display_reported_at TEXT)',
    ]) await run(sql);
    await run('INSERT INTO visits (id, amount_due, patient_portal_token) VALUES (1, 20, ?), (2, 50, ?)', ['T'.repeat(43), 'U'.repeat(43)]);
    const sent = [];
    const dependencies = {
      getBillBundle: async (id) => ({ visit: { patient_portal_token: 'T'.repeat(43), amount_due: id === 1 ? 20 : 50, payment_status: 'unpaid', bill_no: 'TEST' }, patient: { name: 'Test' } }),
      getReportBundle: async () => null, getBusinessSettings: async () => ({}),
      buildBillHtml: () => '<p>Test bill</p>', buildReportHtml: () => '',
      getPatientPortalReportUrl: () => '', getPatientPortalBillUrl: () => '', getPatientPortalUrl: () => '',
    };
    const { startCloudSyncPilot } = require('../src/services/cloudSyncPilot');
    pilot = await startCloudSyncPilot({ run, get, all, portalUrl: 'https://example.test', labId: 'pilot', credential: 'x'.repeat(40), visitId: 1, dependencies,
      fetchImpl: async (_url, options) => { sent.push(JSON.parse(options.body)); return { ok: true, status: 200 }; } });
    assert.equal((await pilot.flush()).sent, 1);
    assert.equal(sent.length, 1);
    await run('UPDATE visits SET amount_due = 0 WHERE id = 2');
    assert.equal((await pilot.flush()).sent, 0);
    await run('UPDATE visits SET amount_due = 0 WHERE id = 1');
    assert.equal((await pilot.flush()).sent, 1);
    assert.equal(sent[1].revision, 2);
    const restarted = await startCloudSyncPilot({ run, get, all, portalUrl: 'https://example.test', labId: 'pilot', credential: 'x'.repeat(40), visitId: 1, dependencies,
      fetchImpl: async () => ({ ok: true, status: 200 }) });
    restarted.stop();
    await assert.rejects(startCloudSyncPilot({ run, get, all, portalUrl: 'https://example.test', labId: 'pilot', credential: 'x'.repeat(40), visitId: 2, dependencies,
      fetchImpl: async () => ({ ok: true, status: 200 }) }), /different cloud pilot tracker/);
  } finally {
    pilot?.stop();
    await connection.closeDatabase();
  }
});
