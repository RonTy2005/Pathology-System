const { test } = require('node:test');
const assert = require('node:assert/strict');

test('tracking joins local transaction and retains each change for retry', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, all } = require('../src/db/helpers');
  try {
    await run('CREATE TABLE patients (id INTEGER PRIMARY KEY, name TEXT)');
    await run('CREATE TABLE visits (id INTEGER PRIMARY KEY, amount_due REAL, patient_id INTEGER, patient_portal_token TEXT)');
    await run('CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER)');
    await run('CREATE TABLE reports (id INTEGER PRIMARY KEY, visit_id INTEGER)');
    await run('CREATE TABLE results (id INTEGER PRIMARY KEY, visit_test_id INTEGER, value TEXT)');
    await run('CREATE TABLE imaging_report_files (id INTEGER PRIMARY KEY, visit_test_id INTEGER)');
    await run('CREATE TABLE imaging_text_reports (id INTEGER PRIMARY KEY, visit_test_id INTEGER)');
    const queue = require('../src/services/cloudSyncQueue').createCloudSyncQueue({ run, all });
    await queue.initialize();
    await require('../src/services/cloudSyncChangeTracking').installCloudSyncChangeTracking(run);
    await run('INSERT INTO visits (id, amount_due, patient_portal_token) VALUES (1, 100, ?)', ['T'.repeat(43)]);
    await run('INSERT INTO visit_tests VALUES (1, 1)');
    await run('INSERT INTO results VALUES (1, 1, ?)', ['12']);
    const first = (await queue.pending(Date.now()))[0];
    assert.equal(first.revision, 3);
    await run('BEGIN');
    await run('UPDATE visits SET amount_due = 0 WHERE id = 1');
    await run('ROLLBACK');
    assert.equal((await queue.pending(Date.now()))[0].revision, 3);
    await run('UPDATE visits SET amount_due = 0 WHERE id = 1');
    await queue.acknowledge(1, first.revision);
    assert.equal((await queue.pending(Date.now()))[0].revision, 4);
    await run('INSERT INTO imaging_text_reports VALUES (1, 1)');
    assert.equal((await queue.pending(Date.now()))[0].revision, 5);
    await run('DELETE FROM visits WHERE id = 1');
    assert.equal((await queue.pendingRevocations())[0].token, 'T'.repeat(43));
  } finally {
    await connection.closeDatabase();
  }
});
