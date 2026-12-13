const crypto = require('crypto');

// Stored with the server database so the same installation can retry enrollment
// after a restart. No shared credential is shipped in the application.
async function getOrCreateCloudInstallationIdentity({ run, get }) {
  await run(`CREATE TABLE IF NOT EXISTS cloud_installation_identity (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    lab_id TEXT NOT NULL,
    credential TEXT NOT NULL,
    start_after_visit_id INTEGER NOT NULL
  )`);
  const labId = `lab_${crypto.randomBytes(16).toString('hex')}`;
  const credential = crypto.randomBytes(32).toString('hex');
  await run('INSERT OR IGNORE INTO cloud_installation_identity (id, lab_id, credential, start_after_visit_id) SELECT 1, ?, ?, COALESCE(MAX(id), 0) FROM visits', [labId, credential]);
  const identity = await get('SELECT lab_id, credential, start_after_visit_id FROM cloud_installation_identity WHERE id = 1');
  if (!/^lab_[a-f0-9]{32}$/.test(identity?.lab_id || '') || !/^[a-f0-9]{64}$/.test(identity?.credential || '')) {
    throw new Error('Cloud installation identity is invalid');
  }
  return { labId: identity.lab_id, credential: identity.credential, startAfterVisitId: identity.start_after_visit_id };
}

module.exports = { getOrCreateCloudInstallationIdentity };
