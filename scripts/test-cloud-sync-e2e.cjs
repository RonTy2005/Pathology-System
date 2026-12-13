const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

test('a test visit queues, syncs and becomes available only after payment', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, all } = require('../src/db/helpers');
  try {
    for (const sql of [
      'CREATE TABLE patients (id INTEGER PRIMARY KEY, name TEXT)',
      'CREATE TABLE visits (id INTEGER PRIMARY KEY, amount_due REAL, patient_id INTEGER, patient_portal_token TEXT)',
      'CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER)',
      'CREATE TABLE reports (id INTEGER PRIMARY KEY, visit_id INTEGER)',
      'CREATE TABLE results (id INTEGER PRIMARY KEY, visit_test_id INTEGER)',
      'CREATE TABLE imaging_report_files (id INTEGER PRIMARY KEY, visit_test_id INTEGER)',
      'CREATE TABLE imaging_text_reports (id INTEGER PRIMARY KEY, visit_test_id INTEGER)',
    ]) await run(sql);
    const { createCloudSyncQueue } = require('../src/services/cloudSyncQueue');
    const { installCloudSyncChangeTracking } = require('../src/services/cloudSyncChangeTracking');
    const { createCloudSyncPump } = require('../src/services/cloudSyncPump');
    const { createCloudSnapshotBuilder } = require('../src/services/cloudSnapshot');
    const { createCloudSyncTransport } = require('../src/services/cloudSyncTransport');
    const { default: worker } = await import(pathToFileURL(path.join(__dirname, '../cloud-portal/worker.mjs')).href);
    const token = 't'.repeat(43);
    const credential = 'c'.repeat(40);
    const rows = new Map();
    const objects = new Map();
    const env = {
      LAB_CREDENTIALS: JSON.stringify({ pilot: credential }),
      DB: { prepare: (sql) => ({ bind: (...args) => ({
        first: async () => sql.includes('portal_revocations') ? null : rows.get(args[0]) || null,
        run: async () => {
          const [hash, lab_id, revision, snapshot_hash, object_key] = args;
          const old = rows.get(hash);
          if (old && (old.lab_id !== lab_id || old.revision >= revision)) return { meta: { changes: 0 } };
          rows.set(hash, { lab_id, revision, snapshot_hash, object_key });
          return { meta: { changes: 1 } };
        },
      }) }) },
      REPORTS: { put: async (key, value) => objects.set(key, value), get: async (key) => objects.has(key) ? { json: async () => JSON.parse(objects.get(key)) } : null },
    };
    const queue = createCloudSyncQueue({ run, all });
    await queue.initialize();
    await installCloudSyncChangeTracking(run);
    let paid = false;
    const snapshot = createCloudSnapshotBuilder({
      get: async () => null, all: async () => [],
      getBillBundle: async () => ({ visit: { patient_portal_token: token, bill_no: 'TEST', amount_due: paid ? 0 : 100, payment_status: paid ? 'paid' : 'unpaid' }, patient: { name: 'Test Patient' } }),
      getReportBundle: async () => ({ report: { finalized: 1 }, tests: [{ visit_test_id: 1, test_id: 2, name: 'Test result' }] }),
      getBusinessSettings: async () => ({}), buildBillHtml: () => '<p>Test bill</p>', buildReportHtml: () => '<p>Test report</p>',
      getPatientPortalReportUrl: () => 'https://example.test/report', getPatientPortalBillUrl: () => 'https://example.test/bill', getPatientPortalUrl: () => 'https://example.test/status',
    });
    let offline = true;
    const transport = createCloudSyncTransport({ endpoint: 'https://example.test/internal/sync/pilot', credential,
      fetchImpl: async (url, options) => { if (offline) throw new Error('offline'); return worker.fetch(new Request(url, options), env); } });
    let now = 1000;
    const pump = createCloudSyncPump({ queue, now: () => now, buildSnapshot: (id, rev) => snapshot(id, rev, 'https://example.test'), sendSnapshot: transport.sendSnapshot });
    await run('INSERT INTO visits (id, amount_due) VALUES (1, 100)');
    assert.equal((await pump.flush()).failed, 1);
    now += 10001;
    offline = false;
    assert.equal((await pump.flush()).sent, 1);
    const reportUrl = `https://example.test/api/patient-reports/${token}/report?visitTestId=1&testId=2`;
    assert.equal((await worker.fetch(new Request(reportUrl), env)).status, 403);
    paid = true;
    await run('UPDATE visits SET amount_due = 0 WHERE id = 1');
    assert.equal((await pump.flush()).sent, 1);
    const response = await worker.fetch(new Request(reportUrl), env);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Test report/);
  } finally {
    await connection.closeDatabase();
  }
});
