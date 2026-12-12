import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';

test('portal isolates labs, refuses stale uploads and gates reports on payment', async () => {
  const rows = new Map();
  const objects = new Map();
  const env = {
    LAB_CREDENTIALS: JSON.stringify({ lab1: 'a'.repeat(40), lab2: 'b'.repeat(40) }),
    DB: { prepare: (sql) => ({ bind: (...args) => ({
      first: async () => rows.get(args[0]) || null,
      run: async () => {
        assert.match(sql, /INSERT INTO portal_visits/);
        const [hash, lab_id, revision, snapshot_hash, object_key] = args;
        const old = rows.get(hash);
        if (old && (old.lab_id !== lab_id || old.revision >= revision)) return { meta: { changes: 0 } };
        rows.set(hash, { lab_id, revision, snapshot_hash, object_key });
        return { meta: { changes: 1 } };
      },
    }) }) },
    REPORTS: {
      put: async (key, value) => objects.set(key, value),
      get: async (key) => objects.has(key) ? { json: async () => JSON.parse(objects.get(key)) } : null,
    },
  };
  const token = 'T'.repeat(43);
  const snapshot = { token, revision: 1, paymentComplete: false, billHtml: '<p>Sample bill</p>', reports: [{ id: 'one', label: 'Sample report', html: '<p>Sample report</p>' }, { id: 'imaging-8', label: 'CT report', contentType: 'application/pdf', contentBase64: 'c2FtcGxl' }] };
  const post = (lab, key, data) => worker.fetch(new Request(`https://example.test/internal/sync/${lab}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(data) }), env);
  const get = (path) => worker.fetch(new Request(`https://example.test/api/patient-reports/${token}/${path}`), env);
  assert.equal((await post('lab1', 'x'.repeat(40), snapshot)).status, 403);
  assert.equal((await post('lab1', 'a'.repeat(40), snapshot)).status, 200);
  assert.equal((await post('lab1', 'a'.repeat(40), snapshot)).status, 200);
  assert.equal((await post('lab2', 'b'.repeat(40), { ...snapshot, revision: 2 })).status, 409);
  assert.equal((await get('bill')).status, 200);
  assert.equal((await get('report?id=one')).status, 403);
  const status = await get('status');
  assert.deepEqual((await status.json()).reports, []);
  assert.equal(status.headers.get('cache-control'), 'private, no-store, max-age=0');
  assert.equal((await post('lab1', 'a'.repeat(40), { ...snapshot, revision: 2, paymentComplete: true })).status, 200);
  assert.equal((await get('report?id=one')).status, 200);
  const image = await get('imaging-reports/8');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'application/pdf');
  assert.equal(await image.text(), 'sample');
  const page = await worker.fetch(new Request(`https://example.test/report-status.html?token=${token}`), env);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Sample report/);
  assert.equal((await post('lab1', 'a'.repeat(40), snapshot)).status, 409);
  assert.equal((await get('report?id=other')).status, 404);
});
