import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';

test('staff API stays disabled until explicitly enabled', async () => {
  const result = await worker.fetch(new Request('https://example.test/api/management/availability'), {});
  assert.equal(result.status, 503);
});

test('installation enrollment is idempotent and cannot replace another credential', async () => {
  const labs = new Map();
  const env = { ENROLL_RATE_LIMITER: { limit: async () => ({ success: true }) }, DB: { prepare: (sql) => ({ bind: (id, hash) => ({
    run: async () => { if (!labs.has(id)) labs.set(id, hash); return { meta: { changes: 1 } }; },
    first: async () => labs.has(id) ? { credential_hash: labs.get(id) } : null,
  }) }) } };
  const id = `lab_${'1'.repeat(32)}`;
  const enroll = credential => worker.fetch(new Request(`https://example.test/internal/labs/${id}`, { method: 'PUT', headers: { authorization: `Bearer ${credential}` } }), env);
  assert.equal((await enroll('a'.repeat(64))).status, 200);
  assert.equal((await enroll('a'.repeat(64))).status, 200);
  assert.equal((await enroll('b'.repeat(64))).status, 409);
  assert.equal((await enroll('bad')).status, 403);
  assert.notEqual(labs.get(id), 'a'.repeat(64));
});

test('portal isolates labs, refuses stale uploads and gates reports on payment', async () => {
  const rows = new Map();
  const revocations = new Map();
  const objects = new Map();
  const env = {
    LAB_CREDENTIALS: JSON.stringify({ lab1: 'a'.repeat(40), lab2: 'b'.repeat(40) }),
    DB: { prepare: (sql) => ({ bind: (...args) => ({
      first: async () => sql.includes('portal_revocations') ? (revocations.has(args[0]) ? { lab_id: revocations.get(args[0]) } : null) : rows.get(args[0]) || null,
      run: async () => {
        if (sql.startsWith('INSERT OR IGNORE INTO portal_revocations')) { if (!revocations.has(args[0])) revocations.set(args[0], args[1]); return { meta: { changes: 1 } }; }
        if (sql.startsWith('DELETE FROM portal_visits')) { const row = rows.get(args[0]); if (row?.lab_id === args[1]) rows.delete(args[0]); return { meta: { changes: 1 } }; }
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
      list: async ({ prefix }) => ({ objects: Array.from(objects.keys()).filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
      delete: async (keys) => { for (const key of [].concat(keys)) objects.delete(key); },
    },
  };
  const token = 'T'.repeat(43);
  const snapshot = { token, revision: 1, patientName: '<Test Patient>', billNo: 'TEST-123', paymentComplete: false, billHtml: '<p>Sample bill</p>', reports: [{ id: 'one', label: 'Sample report', html: '<p>Sample report</p>' }, { id: 'imaging-8', label: 'CT report', contentType: 'application/pdf', contentBase64: 'c2FtcGxl' }] };
  const post = (lab, key, data) => worker.fetch(new Request(`https://example.test/internal/sync/${lab}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(data) }), env);
  const get = (path) => worker.fetch(new Request(`https://example.test/api/patient-reports/${token}/${path}`), env);
  assert.equal((await post('lab1', 'x'.repeat(40), snapshot)).status, 403);
  assert.equal((await post('lab1', 'a'.repeat(40), snapshot)).status, 200);
  assert.equal((await post('lab1', 'a'.repeat(40), snapshot)).status, 200);
  assert.equal((await post('lab2', 'b'.repeat(40), { ...snapshot, revision: 2 })).status, 409);
  const bill = await get('bill');
  assert.equal(bill.status, 200);
  assert.match(await bill.text(), /href="https:\/\/nexorawebstudios\.xyz\/"/);
  assert.equal((await get('report?id=one')).status, 403);
  const status = await get('status');
  assert.deepEqual((await status.json()).reports, []);
  assert.equal(status.headers.get('cache-control'), 'private, no-store, max-age=0');
  const unpaidPage = await worker.fetch(new Request(`https://example.test/report-status.html?token=${token}`), env);
  const unpaidHtml = await unpaidPage.text();
  assert.match(unpaidHtml, /Payment pending/);
  assert.match(unpaidHtml, /&lt;Test Patient&gt;/);
  assert.doesNotMatch(unpaidHtml, /Sample report/);
  assert.match(unpaidHtml, /View bill/);
  assert.match(unpaidHtml, /By <a href="https:\/\/nexorawebstudios\.xyz\/"/);
  assert.equal((await post('lab1', 'a'.repeat(40), { ...snapshot, revision: 2, paymentComplete: true })).status, 200);
  const report = await get('report?id=one');
  assert.equal(report.status, 200);
  const reportHtml = await report.text();
  assert.match(reportHtml, /Nexora Web Studios/);
  assert.match(reportHtml, /@media print\{\.nexora-studio-credit\{display:none!important\}/);
  const image = await get('imaging-reports/8');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'application/pdf');
  assert.equal(await image.text(), 'sample');
  const page = await worker.fetch(new Request(`https://example.test/report-status.html?token=${token}`), env);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Sample report/);
  assert.match(html, /Payment complete/);
  assert.match(html, /View bill/);
  assert.equal((await post('lab1', 'a'.repeat(40), snapshot)).status, 409);
  assert.equal((await get('report?id=other')).status, 404);
  const revoke = (lab, key) => worker.fetch(new Request(`https://example.test/internal/revoke/${lab}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ token }) }), env);
  assert.equal((await revoke('lab2', 'b'.repeat(40))).status, 409);
  assert.equal((await revoke('lab1', 'a'.repeat(40))).status, 200);
  assert.equal(objects.size, 0);
  assert.equal((await get('bill')).status, 404);
  assert.equal((await post('lab1', 'a'.repeat(40), { ...snapshot, revision: 3 })).status, 410);
  assert.equal((await revoke('lab1', 'a'.repeat(40))).status, 200);
});
