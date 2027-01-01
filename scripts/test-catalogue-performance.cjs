const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const helpers = require('../src/db/helpers');
const { PERMISSIONS } = require('../src/config/constants');

test('large catalogues use batched reads and lightweight searches keep prices, bundles and matching order', async t => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const { run, get } = helpers;
    await run(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<405)
      INSERT INTO tests(name, price, category, sample_type, report_body)
      SELECT 'SpeedCheck ' || n, n, 'Other', 'Blood', 'Local format' FROM seq`);
    await run(`INSERT INTO test_parameters(test_id, parameter_name, display_order)
      SELECT id, 'Last ' || id, 2 FROM tests WHERE name LIKE 'SpeedCheck %'`);
    await run(`INSERT INTO test_parameters(test_id, parameter_name, display_order)
      SELECT id, 'First', 1 FROM tests WHERE name LIKE 'SpeedCheck %'`);
    await run(`INSERT INTO test_result_defaults(test_id, parameter_name, default_value)
      SELECT id, 'first', 'Default ' || id FROM tests WHERE name LIKE 'SpeedCheck %'`);
    const user = await get("SELECT id, role FROM users WHERE role='superadmin' LIMIT 1");
    user.permissions = Object.values(PERMISSIONS);
    const read = t.mock.method(helpers, 'all');
    const { testRouter } = require('../src/routes/testRoutes');
    const api = express();
    api.use((req, res, next) => { req.user = user; next(); });
    api.use('/tests', testRouter);
    server = await new Promise(resolve => {
      const s = api.listen(0, '127.0.0.1', () => resolve(s));
    });
    async function search(flags = '') {
      read.mock.resetCalls();
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/tests?query=SpeedCheck' + flags);
      assert.equal(response.status, 200);
      return (await response.json()).tests;
    }
    const full = await search();
    assert.equal(full.length, 405);
    assert.equal(read.mock.callCount(), 3);
    for (const test of full) {
      assert.deepEqual(test.parameters.map(p => p.parameter_name), ['First', 'Last ' + test.id]);
      assert.equal(test.parameters[0].default_result, 'Default ' + test.id);
    }
    const summary = await search('&summary=1');
    assert.equal(read.mock.callCount(), 1);
    const core = row => [row.id, row.name, row.code, row.price, row.sample_type, row.category, row.billing_only];
    assert.deepEqual(summary.map(core), full.map(core));
    assert.ok(summary.every(row => !('parameters' in row || 'report_body' in row || 'standard_report_description' in row)));
    const suggestions = await search('&summary=1&suggest=1');
    assert.deepEqual(suggestions, summary.slice(0, 8));
    const exact = await search('&resultEntry=1&testIds=' + [full[401].id, full[40].id, full[40].id].join(','));
    assert.equal(read.mock.callCount(), 2);
    assert.equal(exact.length, 2);
    assert.deepEqual(exact.find(t => t.id === full[401].id).parameters, full[401].parameters);
    await run('INSERT INTO test_bundle_items(bundle_test_id, component_test_id) VALUES (?,?)', [full[0].id, full[1].id]);
    const [bundle] = await search('&summary=1');
    assert.equal(bundle.bundle_components[0].id, full[1].id);
    assert.equal(bundle.bundle_price, full[1].price);
  } finally {
    if (server) server.close();
    await connection.closeDatabase();
  }
});
