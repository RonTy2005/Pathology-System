const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('real SQLite rejects stale uploads after an authenticated revocation', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, get } = require('../src/db/helpers');
  const objects = new Map();
  try {
    await run('CREATE TABLE portal_labs (lab_id TEXT PRIMARY KEY, credential_hash TEXT NOT NULL)');
    await run('CREATE TABLE portal_revocations (token_hash TEXT PRIMARY KEY, lab_id TEXT NOT NULL)');
    await run('CREATE TABLE portal_visits (token_hash TEXT PRIMARY KEY, lab_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot_hash TEXT NOT NULL, object_key TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)');
    const env = {
      ENROLL_RATE_LIMITER: { limit: async () => ({ success: true }) },
      DB: { prepare: sql => ({ bind: (...params) => ({ first: () => get(sql, params), run: async () => ({ meta: await run(sql, params) }) }) }) },
      REPORTS: {
        put: async (key, body) => objects.set(key, body),
        get: async key => objects.has(key) ? { json: async () => JSON.parse(objects.get(key)), text: async () => objects.get(key) } : null,
        head: async key => objects.has(key) ? { key } : null,
        list: async ({ prefix }) => ({ objects: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }),
        delete: async keys => { for (const key of [].concat(keys)) objects.delete(key); },
      },
    };
    const worker = (await import(pathToFileURL(path.join(__dirname, '../cloud-portal/worker.mjs')).href)).default;
    const lab = `lab_${'a'.repeat(32)}`;
    const credential = 'b'.repeat(64);
    const token = 'T'.repeat(43);
    const call = (pathname, method, body) => worker.fetch(new Request(`https://test.example${pathname}`, { method, headers: { authorization: `Bearer ${credential}` }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
    assert.equal((await call(`/internal/labs/${lab}`, 'PUT')).status, 200);
    const snapshot = { token, revision: 1, paymentComplete: true, billHtml: 'test', reports: [] };
    assert.equal((await call(`/internal/sync/${lab}`, 'POST', snapshot)).status, 200);
    const data = Buffer.alloc(5 * 1024 * 1024, 1).toString('base64');
    const transport = require('../src/services/cloudSyncTransport').createCloudSyncTransport({ endpoint: `https://test.example/internal/sync/${lab}`, credential,
      fetchImpl: (url, options) => worker.fetch(new Request(url, options), env) });
    await transport.sendSnapshot({ ...snapshot, revision: 2, reports: [
      { id: 'one', label: 'File 1', contentType: 'application/pdf', contentBase64: data },
      { id: 'two', label: 'File 2', contentType: 'application/pdf', contentBase64: data },
    ] });
    const file = await worker.fetch(new Request(`https://test.example/api/patient-reports/${token}/report?id=one`), env);
    assert.equal(file.status, 200);
    assert.equal((await file.arrayBuffer()).byteLength, 5 * 1024 * 1024);
    assert.equal((await call(`/internal/revoke/${lab}`, 'POST', { token })).status, 200);
    assert.equal(objects.size, 0);
    assert.equal((await call(`/internal/sync/${lab}`, 'POST', { ...snapshot, revision: 3 })).status, 410);
    assert.equal((await worker.fetch(new Request(`https://test.example/api/patient-reports/${token}/bill`), env)).status, 404);
  } finally { await connection.closeDatabase(); }
});
