const { test } = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3');
const { createCloudMonitoringSync } = require('../src/services/cloudMonitoringSync');

test('offline monitoring retries a durable snapshot before sending newer counts', async () => {
  const db = new sqlite3.Database(':memory:');
  const run = (sql, args = []) => new Promise((resolve, reject) => db.run(sql, args, function(error) { error ? reject(error) : resolve({ changes: this.changes }); }));
  const get = (sql, args = []) => new Promise((resolve, reject) => db.get(sql, args, (error, row) => error ? reject(error) : resolve(row)));
  const sent = [];
  let online = false;
  const sendSnapshot = async data => { sent.push(data); if (!online) throw new Error('offline'); };
  try {
    await run('CREATE TABLE visits (id INTEGER PRIMARY KEY, patient_id INTEGER, status TEXT, created_at TEXT)');
    await run('CREATE TABLE logs (action TEXT, entity_type TEXT, entity_id TEXT, created_at TEXT)');
    await run("INSERT INTO visits VALUES (1,1,'registered','2020-01-01 00:00:00')");
    await run("INSERT INTO logs VALUES ('visit_create','visit','1',datetime('now'))");
    let sync = createCloudMonitoringSync({ run, get, sendSnapshot, now: () => Date.parse('2026-12-20T12:00:00Z') });
    await sync.initialize();
    await assert.rejects(sync.flush(), /offline/);
    await run("INSERT INTO visits VALUES (2,2,'reported',datetime('now'))");
    await run("INSERT INTO logs VALUES ('patient_register','patient','2',datetime('now'))");
    sync = createCloudMonitoringSync({ run, get, sendSnapshot, now: () => Date.parse('2026-12-20T12:05:00Z') });
    await sync.initialize(); online = true;
    await sync.flush();
    assert.deepEqual(sent[1], sent[0], 'retry after restart keeps its original revision and data');
    await sync.flush();
    assert.equal(sent[2].revision, 2);
    assert.equal(sent[2].patientsToday, 2);
    assert.equal(sent[2].visitsPending, 1);
    assert.equal(sent[2].visitsReported, 1);
  } finally { await new Promise(resolve => db.close(resolve)); }
});
