// A single durable outbox per lab. Retries keep the same revision and payload;
// a restored older database must not overwrite a newer cloud snapshot.
function createCloudMonitoringSync({ run, get, sendSnapshot, now = Date.now }) {
  let running = false;

  async function initialize() {
    await run(`CREATE TABLE IF NOT EXISTS cloud_monitoring_outbox (
      id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL DEFAULT 0,
      payload TEXT, last_sent_at INTEGER
    )`);
    await run('INSERT OR IGNORE INTO cloud_monitoring_outbox (id, revision) VALUES (1, 0)');
  }

  async function flush() {
    if (running) return { busy: true };
    running = true;
    try {
      let row = await get('SELECT revision, payload FROM cloud_monitoring_outbox WHERE id = 1');
      if (!row) throw new Error('Monitoring outbox is not initialized');
      if (!row.payload) {
        const totals = await get(`SELECT
          (SELECT COUNT(DISTINCT CASE WHEN l.entity_type = 'patient' THEN CAST(l.entity_id AS INTEGER)
            WHEN l.entity_type = 'visit' THEN v.patient_id END)
           FROM logs l LEFT JOIN visits v ON l.entity_type = 'visit' AND v.id = CAST(l.entity_id AS INTEGER)
           WHERE l.action IN ('patient_create','patient_register','patient_register_tests','visit_create')
             AND l.created_at >= datetime('now', 'localtime', 'start of day', 'utc')
             AND l.created_at < datetime('now', 'localtime', 'start of day', '+1 day', 'utc')) AS patientsToday,
          COUNT(CASE WHEN status <> 'reported' THEN 1 END) AS visitsPending,
          COUNT(CASE WHEN status = 'reported' THEN 1 END) AS visitsReported FROM visits`);
        const snapshot = { revision: row.revision + 1, sourceAt: new Date(now()).toISOString(),
          patientsToday: totals.patientsToday, visitsPending: totals.visitsPending, visitsReported: totals.visitsReported };
        await run('UPDATE cloud_monitoring_outbox SET revision = ?, payload = ? WHERE id = 1 AND revision = ? AND payload IS NULL',
          [snapshot.revision, JSON.stringify(snapshot), row.revision]);
        row = await get('SELECT revision, payload FROM cloud_monitoring_outbox WHERE id = 1');
      }
      const payload = JSON.parse(row.payload);
      await sendSnapshot(payload);
      await run('UPDATE cloud_monitoring_outbox SET payload = NULL, last_sent_at = ? WHERE id = 1 AND revision = ? AND payload = ?',
        [now(), row.revision, row.payload]);
      return { sent: true, revision: row.revision };
    } finally { running = false; }
  }
  return { initialize, flush };
}
module.exports = { createCloudMonitoringSync };
