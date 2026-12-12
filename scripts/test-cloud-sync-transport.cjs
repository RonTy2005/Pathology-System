const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCloudSyncTransport } = require('../src/services/cloudSyncTransport');

test('cloud transport requires secure configuration and treats rejection as failure', async () => {
  const credential = 'a'.repeat(40);
  assert.throws(() => createCloudSyncTransport({ endpoint: 'http://example.com', credential }), /HTTPS/);
  assert.throws(() => createCloudSyncTransport({ endpoint: 'https://example.com', credential: 'short' }), /credential/);
  let sent;
  const transport = createCloudSyncTransport({ endpoint: 'https://example.com/sync', credential, fetchImpl: async (url, options) => {
    sent = { url, options };
    return { ok: false, status: 503 };
  } });
  await assert.rejects(transport.sendSnapshot({ revision: 1 }), /HTTP 503/);
  assert.equal(sent.options.headers.authorization, `Bearer ${credential}`);
  assert.equal(sent.options.redirect, 'error');
  assert.deepEqual(JSON.parse(sent.options.body), { revision: 1 });
});
