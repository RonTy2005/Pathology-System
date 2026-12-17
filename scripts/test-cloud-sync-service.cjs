const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

test('installation enrollment, new visits, retries and deletion reach the Worker while old visits stay local', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, get, all, transaction } = require('../src/db/helpers');
  let service;
  try {
    for (const sql of [
      'CREATE TABLE patients (id INTEGER PRIMARY KEY, patient_code TEXT, name TEXT, age INTEGER, gender TEXT)',
      'CREATE TABLE visits (id INTEGER PRIMARY KEY, patient_id INTEGER, doctor_id INTEGER, associate_id INTEGER, associate_label TEXT, bill_no TEXT, created_at TEXT, sample_source TEXT, amount_due REAL, payment_status TEXT, patient_portal_token TEXT)',
      'CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER, test_id INTEGER)',
      'CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT, category TEXT)',
      'CREATE TABLE doctors (id INTEGER PRIMARY KEY, name TEXT)',
      'CREATE TABLE associates (id INTEGER PRIMARY KEY, name TEXT)',
      'CREATE TABLE business_settings (id INTEGER PRIMARY KEY, name TEXT)',
      'CREATE TABLE reports (id INTEGER PRIMARY KEY, visit_id INTEGER)',
      'CREATE TABLE results (id INTEGER PRIMARY KEY, visit_test_id INTEGER)',
      'CREATE TABLE imaging_report_files (id INTEGER PRIMARY KEY, visit_test_id INTEGER, mime_type TEXT, file_data BLOB)',
      'CREATE TABLE imaging_text_reports (id INTEGER PRIMARY KEY, visit_test_id INTEGER, title TEXT, report_text TEXT, status TEXT, finalized_at TEXT, report_doctor_json TEXT, display_received_at TEXT, display_reported_at TEXT)',
      'CREATE TABLE portal_labs (lab_id TEXT PRIMARY KEY, credential_hash TEXT NOT NULL)',
      'CREATE TABLE portal_revocations (token_hash TEXT PRIMARY KEY, lab_id TEXT NOT NULL)',
      'CREATE TABLE portal_visits (token_hash TEXT PRIMARY KEY, lab_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot_hash TEXT NOT NULL, object_key TEXT NOT NULL, expires_at INTEGER, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)',
    ]) await run(sql);
    const firstToken = 'A'.repeat(43), secondToken = 'B'.repeat(43);
    await run("INSERT INTO patients (id, name) VALUES (1, 'Fictional')");
    await run("INSERT INTO business_settings (id, name) VALUES (1, 'Test Lab')");
    await run("INSERT INTO visits (id, patient_id, bill_no, amount_due, payment_status, patient_portal_token) VALUES (1, 1, 'TEST-1', 0, 'paid', ?)", [firstToken]);
    const objects = new Map();
    const env = {
      ENROLL_RATE_LIMITER: { limit: async () => ({ success: true }) },
      DB: { prepare: sql => ({ bind: (...params) => ({ first: () => get(sql, params), run: async () => ({ meta: await run(sql, params) }) }) }) },
      REPORTS: {
        put: async (key, value) => objects.set(key, value), get: async key => objects.has(key) ? { json: async () => JSON.parse(objects.get(key)) } : null,
        list: async ({ prefix }) => ({ objects: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }),
        delete: async keys => { for (const key of [].concat(keys)) objects.delete(key); },
      },
    };
    const worker = (await import(pathToFileURL(path.join(__dirname, '../cloud-portal/worker.mjs')).href)).default;
    let online = false;
    const fetchImpl = async (url, options) => { if (!online) throw new Error('offline'); return worker.fetch(new Request(url, options), env); };
    const dependencies = {
      getBillBundle: async id => ({ visit: await get('SELECT * FROM visits WHERE id = ?', [id]), patient: await get('SELECT * FROM patients WHERE id = 1') }),
      getReportBundle: async () => null, getBusinessSettings: async () => ({}), buildBillHtml: () => '<p>Test bill</p>', buildReportHtml: () => '',
      getPatientPortalReportUrl: () => '', getPatientPortalBillUrl: () => '', getPatientPortalUrl: () => '',
    };
    const { startCloudSyncService } = require('../src/services/cloudSyncService');
    service = await startCloudSyncService({ run, get, all, transaction, portalUrl: 'https://example.test', dependencies, fetchImpl });
    await assert.rejects(service.flush(), /offline/);
    online = true;
    assert.equal((await service.flush()).sent, 0);
    assert.equal((await worker.fetch(new Request(`https://example.test/api/patient-reports/${firstToken}/bill`), env)).status, 404);
    await run("INSERT INTO visits (id, patient_id, bill_no, amount_due, payment_status, patient_portal_token) VALUES (2, 1, 'TEST-2', 20, 'unpaid', ?)", [secondToken]);
    assert.equal((await service.flush()).sent, 1);
    assert.equal((await worker.fetch(new Request(`https://example.test/api/patient-reports/${secondToken}/bill`), env)).status, 200);
    await run("UPDATE business_settings SET name = 'Updated Test Lab' WHERE id = 1");
    assert.equal((await service.flush()).sent, 1);
    // Simulate a backup restored from before a later cloud revision.
    await run("UPDATE patients SET name = 'Updated fictional name' WHERE id = 1");
    await run('UPDATE cloud_sync_queue SET revision = 1, dirty = 1 WHERE visit_id = 2');
    assert.equal((await service.flush()).failed, 1);
    assert.match((await service.status()).message, /cloud record is newer/);
    await run('UPDATE cloud_sync_queue SET revision = 3, next_attempt_at = 0 WHERE visit_id = 2');
    assert.equal((await service.flush()).sent, 1);
    const originalLab = service.labId;
    service.stop();
    service = await startCloudSyncService({ run, get, all, transaction, portalUrl: 'https://example.test', dependencies, fetchImpl });
    assert.equal(service.labId, originalLab);
    assert.deepEqual(service.tokens, [secondToken]);
    assert.equal((await service.flush()).sent, 0);
    await run('DELETE FROM visits WHERE id = 2');
    assert.equal((await service.flush()).revoked, 1);
    assert.equal((await worker.fetch(new Request(`https://example.test/api/patient-reports/${secondToken}/bill`), env)).status, 404);
  } finally { service?.stop(); await connection.closeDatabase(); }
});
