const { test } = require('node:test');
const assert = require('node:assert/strict');
const connection = require('../src/db/connection');
const { get, run } = require('../src/db/helpers');
const { initializeDatabase } = require('../src/db/init');
const { testRouter } = require('../src/routes/testRoutes');

test('PO4 searches find serum phosphorus and upgrade only the mislabelled blood assay', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    await initializeDatabase();
    const route = testRouter.stack.find(layer => layer.route?.path === '/' && layer.route.methods.get).route;
    const search = query => new Promise((resolve, reject) => {
      route.dispatch({ method: 'GET', query: { query } }, { json: data => resolve(data.tests) }, reject);
    });
    for (const query of ['PO4', 'inorganic phosphate']) {
      const [match] = await search(query);
      assert.equal(match.sample_type, 'Serum');
      assert.equal(match.name, 'Phosphorus (Serum)');
    }
    await run("DELETE FROM app_migrations WHERE name='po4-serum-specimen-v1'");
    for (const [name, specimen] of [['Inorganic Phosphorus (Urine)', 'Urine'], ['Phosphorus (24 hrs. urine)', '24-Hour Urine']]) {
      await run('INSERT INTO tests(name,sample_type,price,active) SELECT ?,?,100,1 WHERE NOT EXISTS (SELECT 1 FROM tests WHERE name=?)', [name, specimen, name]);
    }
    const { id } = await run("INSERT INTO tests(name,code,sample_type,price,active) VALUES ('PO4 (Inorganic Phosphate)','PO4','Urine',234,1)");
    await run("INSERT INTO test_parameters(test_id,parameter_name,normal_range) VALUES (?, 'PO4', 'Lab range')", [id]);
    await initializeDatabase();
    const [po4] = await search('PO4');
    assert.equal(po4.id, id);
    assert.equal(po4.sample_type, 'Serum');
    assert.equal(po4.price, 234);
    assert.equal(po4.parameters[0].normal_range, 'Lab range');
    assert.equal((await get("SELECT sample_type FROM tests WHERE name='Inorganic Phosphorus (Urine)'")).sample_type, 'Urine');
    assert.match((await get("SELECT sample_type FROM tests WHERE name='Phosphorus (24 hrs. urine)'")).sample_type, /urine/i);
  } finally {
    await connection.closeDatabase();
  }
});
