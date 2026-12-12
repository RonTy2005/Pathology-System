// Opt-in test infrastructure. Do not install on real lab databases until
// deletion/revocation and all report types are supported by the cloud portal.
async function installCloudSyncChangeTracking(run, { onlyVisitId = null } = {}) {
  if (onlyVisitId !== null && (!Number.isSafeInteger(onlyVisitId) || onlyVisitId < 1)) throw new Error('Invalid pilot visit ID');
  const enqueue = (selectVisitId) => `INSERT INTO cloud_sync_queue
    (visit_id, revision, attempts, next_attempt_at, dirty, updated_at)
    SELECT ${selectVisitId}, 1, 0, 0, 1, CAST(strftime('%s','now') AS INTEGER) * 1000
    WHERE ${selectVisitId} IS NOT NULL ${onlyVisitId === null ? '' : `AND ${selectVisitId} = ${onlyVisitId}`}
    ON CONFLICT(visit_id) DO UPDATE SET revision = revision + 1,
      attempts = 0, next_attempt_at = 0, dirty = 1, updated_at = excluded.updated_at;`;
  const tracked = [
    ['visits', 'INSERT', 'NEW.id'], ['visits', 'UPDATE', 'NEW.id'],
    ['visit_tests', 'INSERT', 'NEW.visit_id'], ['visit_tests', 'UPDATE', 'NEW.visit_id'], ['visit_tests', 'DELETE', 'OLD.visit_id'],
    ['reports', 'INSERT', 'NEW.visit_id'], ['reports', 'UPDATE', 'NEW.visit_id'], ['reports', 'DELETE', 'OLD.visit_id'],
    ['results', 'INSERT', '(SELECT visit_id FROM visit_tests WHERE id = NEW.visit_test_id)'],
    ['results', 'UPDATE', '(SELECT visit_id FROM visit_tests WHERE id = NEW.visit_test_id)'],
    ['results', 'DELETE', '(SELECT visit_id FROM visit_tests WHERE id = OLD.visit_test_id)'],
    ['imaging_report_files', 'INSERT', '(SELECT visit_id FROM visit_tests WHERE id = NEW.visit_test_id)'],
    ['imaging_report_files', 'UPDATE', '(SELECT visit_id FROM visit_tests WHERE id = NEW.visit_test_id)'],
    ['imaging_report_files', 'DELETE', '(SELECT visit_id FROM visit_tests WHERE id = OLD.visit_test_id)'],
    ['imaging_text_reports', 'INSERT', '(SELECT visit_id FROM visit_tests WHERE id = NEW.visit_test_id)'],
    ['imaging_text_reports', 'UPDATE', '(SELECT visit_id FROM visit_tests WHERE id = NEW.visit_test_id)'],
    ['imaging_text_reports', 'DELETE', '(SELECT visit_id FROM visit_tests WHERE id = OLD.visit_test_id)'],
  ];
  for (const [table, event, visit] of tracked) {
    await run(`CREATE TRIGGER IF NOT EXISTS cloud_sync_${table}_${event.toLowerCase()}
      AFTER ${event} ON ${table} BEGIN ${enqueue(visit)} END`);
  }
}

module.exports = { installCloudSyncChangeTracking };
