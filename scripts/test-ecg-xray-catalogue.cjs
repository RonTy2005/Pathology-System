const test = require('node:test');
const assert = require('node:assert/strict');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { all, run } = require('../src/db/helpers');
const { searchCatalogue } = require('../frontend/scripts/catalogueSearch');
const { getImagingDepartmentForStudy } = require('../src/services/testAssignmentService');

test('ECG and general X-Ray are searchable and retain lab prices on upgrade', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    await initializeDatabase();
    const catalogue = await all('SELECT * FROM tests WHERE active=1');
    for (const [term, key] of [['ECG','cardiology'],['X-Ray','xray'],['XRAY','xray']]) {
      const study = searchCatalogue(catalogue, term)[0];
      assert.equal(study.code, term.replace('-', '').toUpperCase());
      assert.equal(study.price, 0);
      assert.equal(getImagingDepartmentForStudy(study.category, study.name).key, key);
    }
    await run("UPDATE tests SET price=325 WHERE code='ECG'");
    await run("DELETE FROM tests WHERE code='XRAY'");
    await run("DELETE FROM app_migrations WHERE name='ecg-xray-catalogue-v1'");
    await initializeDatabase();
    assert.deepEqual(await all("SELECT code,price FROM tests WHERE code IN ('ECG','XRAY') ORDER BY code"),
      [{code:'ECG',price:325},{code:'XRAY',price:0}]);
  } finally {
    await connection.closeDatabase();
  }
});
