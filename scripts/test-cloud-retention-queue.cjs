const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCloudSyncPump } = require('../src/services/cloudSyncPump');
const { createCloudSyncTransport } = require('../src/services/cloudSyncTransport');

test('expired cloud visits stop retrying without altering the local record', async () => {
  const acknowledged = [], retried = [];
  const transport = createCloudSyncTransport({ endpoint: 'https://example.test/internal/sync/lab', credential: 'x'.repeat(40),
    fetchImpl: async () => ({ ok: false, status: 410 }) });
  const pump = createCloudSyncPump({ queue: { pending: async () => [{visit_id:1,revision:2,attempts:0}],
    acknowledge: async (...args) => acknowledged.push(args), retry: async (...args) => retried.push(args) },
    buildSnapshot: async () => ({ token:'test' }), sendSnapshot: transport.sendSnapshot });
  assert.equal((await pump.flush()).failed, 0);
  assert.deepEqual(acknowledged, [[1,2]]);
  assert.deepEqual(retried, []);
});
