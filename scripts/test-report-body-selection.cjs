const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { get, run } = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');
const { visitRouter, getReportBundle } = require('../src/routes/visitRoutes');

test('whole report selection is visit-scoped and leaves saved results intact', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const user = await get("SELECT * FROM users WHERE role='superadmin' LIMIT 1");
    user.permissions = Object.values(PERMISSIONS);
    const app = express();
    app.use(express.json(), (req, res, next) => { req.user = user; next(); });
    app.use('/visits', visitRouter);
    app.use((err, req, res, next) => res.status(err.statusCode || 500).json({ message: err.message }));
    server = await new Promise(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = 'http://127.0.0.1:' + server.address().port + '/visits';
    async function request(path, body) {
      const response = await fetch(base + path, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      } : {});
      if (!response.ok) assert.fail(await response.text());
      return path.includes('format=html') ? response.text() : response.json();
    }
    const tests = [];
    for (const name of ['Alpha, Panel', 'Beta Panel', 'Gamma Panel']) {
      const { id } = await run("INSERT INTO tests (name,category,price,active) VALUES (?, 'Biochemistry', 10, 1)", [name]);
      tests.push({ id });
    }
    const patient = { name: 'Selection Fixture', age: 31, gender: 'Female' };
    const { visit } = await request('', { patient, tests, amountPaid: 30 });
    const path = '/' + visit.id;
    const rows = (await request(path)).tests;
    const [first, second, third] = rows.map(row => row.id);
    for (const row of rows) {
      await request(path + '/results', { visitTestId: row.id, parameters: [{ parameter_name: 'Result', value: 'Marker' + row.id }] });
    }
    await request(path + '/finalize-report', {});
    const list = await request('?status=reported&all=1&reportBodies=1');
    assert.deepEqual(list.visits[0].reportBodies, rows.map(({id, name}) => ({id, name})));
    const original = await getReportBundle(visit.id);
    const url = path + '/report?format=html';
    const values = html => [...html.matchAll(/Marker(\d+)/g)].map(match => Number(match[1]));
    const full = await request(url);
    assert.deepEqual(values(full), [first, second, third]);
    assert.ok(full.includes('data-report-action="whatsapp"'));
    for (const mode of ['', '&print=1', '&pdf=1']) {
      const single = await request(url + mode + '&visitTestIds=' + second);
      assert.deepEqual(values(single), [second]);
      assert.ok(!single.includes('data-report-action="whatsapp"'));
      if (!mode) assert.ok(single.includes('data-visit-test-ids="' + second + '"'));
      const subset = await request(url + mode + '&visitTestIds=' + third + ',' + first);
      assert.deepEqual(values(subset), [first, third], 'registration order is preserved');
      if (!mode) assert.ok(subset.includes('data-visit-test-ids="' + third + ',' + first + '"'));
    }
    const other = await request('', { patient: { ...patient, name: 'Second Fixture' }, tests: [tests[0]], amountPaid: 10 });
    const foreignId = (await request('/' + other.visit.id)).tests[0].id;
    for (const invalid of ['', '0', 'abc', first + ',', first + ',' + foreignId, foreignId]) {
      const response = await fetch(base + url + '&visitTestIds=' + invalid);
      assert.equal(response.status, 400, String(invalid));
    }
    assert.deepEqual(await getReportBundle(visit.id), original);
    assert.deepEqual(values(await request(url)), [first, second, third]);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await connection.closeDatabase();
  }
});
