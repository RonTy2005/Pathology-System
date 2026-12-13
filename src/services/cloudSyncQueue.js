// Durable change queue for the future patient portal. This module deliberately
// does not start a worker or transmit data; callers opt in after configuration.
function createCloudSyncQueue({ run, all }) {
  async function initialize() {
    await run(`CREATE TABLE IF NOT EXISTS cloud_sync_queue (
      visit_id INTEGER PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 1,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      dirty INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (visit_id) REFERENCES visits(id) ON DELETE CASCADE
    )`);
    await run(`CREATE TABLE IF NOT EXISTS cloud_sync_revocations (
      token TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`);
  }

  async function enqueue(visitId, now = Date.now()) {
    if (!Number.isSafeInteger(visitId) || visitId < 1) throw new TypeError('A valid visit ID is required');
    await run(`INSERT INTO cloud_sync_queue (visit_id, revision, attempts, next_attempt_at, dirty, updated_at)
      VALUES (?, 1, 0, 0, 1, ?)
      ON CONFLICT(visit_id) DO UPDATE SET revision = revision + 1,
        attempts = 0, next_attempt_at = 0, dirty = 1, updated_at = excluded.updated_at`, [visitId, now]);
  }

  async function pending(now = Date.now(), limit = 25) {
    const size = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 25));
    return all('SELECT visit_id, revision, attempts FROM cloud_sync_queue WHERE dirty = 1 AND next_attempt_at <= ? ORDER BY updated_at, visit_id LIMIT ?', [now, size]);
  }

  async function pendingVisit(visitId, now = Date.now()) {
    if (!Number.isSafeInteger(visitId) || visitId < 1) throw new TypeError('A valid visit ID is required');
    return all('SELECT visit_id, revision, attempts FROM cloud_sync_queue WHERE visit_id = ? AND dirty = 1 AND next_attempt_at <= ?', [visitId, now]);
  }

  // An older upload may finish after a newer change. Only remove exactly the
  // revision that was uploaded; otherwise the later change must stay queued.
  async function acknowledge(visitId, revision) {
    return run('UPDATE cloud_sync_queue SET dirty = 0 WHERE visit_id = ? AND revision = ?', [visitId, revision]);
  }

  async function retry(visitId, revision, attempts, now = Date.now()) {
    const count = Math.max(0, Number.isInteger(attempts) ? attempts : 0);
    const delay = Math.min(60 * 60 * 1000, 10000 * (2 ** Math.min(count, 9)));
    return run(`UPDATE cloud_sync_queue SET attempts = attempts + 1, next_attempt_at = ?
      WHERE visit_id = ? AND revision = ? AND dirty = 1`, [now + delay, visitId, revision]);
  }

  async function pendingRevocations(now = Date.now()) {
    return all('SELECT token, attempts FROM cloud_sync_revocations WHERE next_attempt_at <= ? ORDER BY created_at LIMIT 25', [now]);
  }
  async function acknowledgeRevocation(token) {
    return run('DELETE FROM cloud_sync_revocations WHERE token = ?', [token]);
  }
  async function retryRevocation(token, attempts, now = Date.now()) {
    const delay = Math.min(60 * 60 * 1000, 10000 * (2 ** Math.min(Math.max(0, attempts || 0), 9)));
    return run('UPDATE cloud_sync_revocations SET attempts = attempts + 1, next_attempt_at = ? WHERE token = ?', [now + delay, token]);
  }

  return { initialize, enqueue, pending, pendingVisit, acknowledge, retry, pendingRevocations, acknowledgeRevocation, retryRevocation };
}

module.exports = { createCloudSyncQueue };
