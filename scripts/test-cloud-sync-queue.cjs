const { test } = require('node:test');
const assert = require('node:assert/strict');

test('offline changes persist and an old upload cannot discard a newer update', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, all } = require('../src/db/helpers');
  try {
    await run('CREATE TABLE visits (id INTEGER PRIMARY KEY)');
    await run('INSERT INTO visits (id) VALUES (1)');
    const { createCloudSyncQueue } = require('../src/services/cloudSyncQueue');
    const queue = createCloudSyncQueue({ run, all });
    await queue.initialize();
    await queue.enqueue(1, 100);
    const first = (await queue.pending(100))[0];
    assert.equal(first.revision, 1);
    await queue.retry(1, first.revision, first.attempts, 100);
    assert.deepEqual(await queue.pending(100), []);
    await queue.enqueue(1, 101);
    const second = (await queue.pending(101))[0];
    assert.equal(second.revision, 2);
    await queue.acknowledge(1, first.revision);
    assert.equal((await queue.pending(101))[0].revision, 2);
    await queue.acknowledge(1, second.revision);
    assert.deepEqual(await queue.pending(101), []);
    await queue.enqueue(1, 102);
    const third = (await queue.pending(102))[0];
    assert.equal(third.revision, 3, 'revision must not reset after acknowledgement');
    await queue.acknowledge(1, first.revision);
    assert.equal((await queue.pending(102))[0].revision, 3);
  } finally {
    await connection.closeDatabase();
  }
});

test('delivery retries failures and keeps edits made while a snapshot is in flight', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, all } = require('../src/db/helpers');
  try {
    await run('CREATE TABLE visits (id INTEGER PRIMARY KEY)');
    await run('INSERT INTO visits (id) VALUES (1), (2)');
    const { createCloudSyncQueue } = require('../src/services/cloudSyncQueue');
    const { createCloudSyncPump } = require('../src/services/cloudSyncPump');
    const queue = createCloudSyncQueue({ run, all });
    await queue.initialize();
    await queue.enqueue(1, 100);
    await queue.enqueue(2, 100);
    const pump = createCloudSyncPump({
      queue, now: () => 100,
      buildSnapshot: async (visitId, revision) => ({ visitId, revision }),
      sendSnapshot: async (snapshot) => {
        if (snapshot.visitId === 1) await queue.enqueue(1, 101);
        else throw new Error('offline');
      },
    });
    assert.deepEqual(await pump.flush(), { busy: false, sent: 1, failed: 1 });
    const pending = await queue.pending(101);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].visit_id, 1);
    assert.equal(pending[0].revision, 2);
    assert.equal((await queue.pending(10100)).length, 2);
  } finally {
    await connection.closeDatabase();
  }
});

test('a restored backup does not silently overwrite a newer cloud revision', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, all } = require('../src/db/helpers');
  try {
    await run('CREATE TABLE visits (id INTEGER PRIMARY KEY)');
    await run('INSERT INTO visits VALUES (1)');
    const queue = require('../src/services/cloudSyncQueue').createCloudSyncQueue({ run, all });
    await queue.initialize();
    await queue.enqueue(1, 100);
    let first = true;
    const pump = require('../src/services/cloudSyncPump').createCloudSyncPump({ queue, now: () => 100,
      buildSnapshot: async (visitId, revision) => ({ visitId, revision }),
      sendSnapshot: async () => { if (first) { first = false; const error = new Error('newer cloud revision'); error.remoteRevision = 7; throw error; } },
    });
    assert.equal((await pump.flush()).failed, 1);
    assert.equal((await queue.pending(100)).length, 0);
    assert.equal((await queue.pending(10100))[0].revision, 1);
  } finally { await connection.closeDatabase(); }
});
