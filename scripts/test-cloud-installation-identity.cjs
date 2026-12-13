const { test } = require('node:test');
const assert = require('node:assert/strict');

test('installation identity is unique and stable across restart', async () => {
  const connection = require('../src/db/connection');
  const { run, get } = require('../src/db/helpers');
  const { getOrCreateCloudInstallationIdentity } = require('../src/services/cloudInstallationIdentity');
  await connection.switchDatabasePath(':memory:');
  try {
    await run('CREATE TABLE visits (id INTEGER PRIMARY KEY)');
    const first = await getOrCreateCloudInstallationIdentity({ run, get });
    const again = await getOrCreateCloudInstallationIdentity({ run, get });
    assert.deepEqual(again, first);
    await connection.switchDatabasePath(':memory:');
    await run('CREATE TABLE visits (id INTEGER PRIMARY KEY)');
    const other = await getOrCreateCloudInstallationIdentity({ run, get });
    assert.notEqual(other.labId, first.labId);
    assert.notEqual(other.credential, first.credential);
  } finally { await connection.closeDatabase(); }
});
