import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';

test('demo uses sample content and checks the two cloud bindings', async () => {
  const env = { DB: { prepare: (sql) => { assert.equal(sql, 'SELECT 1 AS ok'); return { first: async () => ({ ok: 1 }) }; } }, REPORTS: { head: async (key) => { assert.equal(key, 'labshield-connectivity-check-only'); return null; } } };
  const bill = await worker.fetch(new Request('https://example.test/demo/bill'), env);
  assert.match(await bill.text(), /Demo Patient/);
  const check = await worker.fetch(new Request('https://example.test/demo/check'), env);
  assert.equal(check.status, 200);
  assert.match(await check.text(), /Automatic uploads, payment synchronization and patient access are not implemented/);
  assert.equal((await worker.fetch(new Request('https://example.test/demo/check'), {})).status, 503);
  assert.equal((await worker.fetch(new Request('https://example.test/demo', { method: 'POST' }), env)).status, 405);
});
