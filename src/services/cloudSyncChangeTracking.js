// Tracks changes for the selected pilot or for visits created after enrollment.
async function installCloudSyncChangeTracking(run, { onlyVisitId = null, newerThanVisitId = null, replaceExisting = false, trackRelatedSettings = false } = {}) {
  if (onlyVisitId !== null && (!Number.isSafeInteger(onlyVisitId) || onlyVisitId < 1)) throw new Error('Invalid pilot visit ID');
  if (newerThanVisitId !== null && (!Number.isSafeInteger(newerThanVisitId) || newerThanVisitId < 0)) throw new Error('Invalid cloud visit boundary');
  const enqueue = (selectVisitId) => `INSERT INTO cloud_sync_queue
    (visit_id, revision, attempts, next_attempt_at, dirty, updated_at)
    SELECT ${selectVisitId}, 1, 0, 0, 1, CAST(strftime('%s','now') AS INTEGER) * 1000
    WHERE ${selectVisitId} IS NOT NULL ${onlyVisitId === null ? '' : `AND ${selectVisitId} = ${onlyVisitId}`} ${newerThanVisitId === null ? '' : `AND ${selectVisitId} > ${newerThanVisitId}`}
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
    if (replaceExisting) await run(`DROP TRIGGER IF EXISTS cloud_sync_${table}_${event.toLowerCase()}`);
    await run(`CREATE TRIGGER IF NOT EXISTS cloud_sync_${table}_${event.toLowerCase()}
      AFTER ${event} ON ${table} BEGIN ${enqueue(visit)} END`);
  }
  if (onlyVisitId === null) {
    const recordRevocation = `INSERT OR IGNORE INTO cloud_sync_revocations (token, created_at)
      SELECT OLD.patient_portal_token, CAST(strftime('%s','now') AS INTEGER) * 1000
      WHERE OLD.patient_portal_token IS NOT NULL AND OLD.patient_portal_token <> '' ${newerThanVisitId === null ? '' : `AND OLD.id > ${newerThanVisitId}`};`;
    await run(`CREATE TRIGGER IF NOT EXISTS cloud_sync_visit_revoke_delete BEFORE DELETE ON visits BEGIN ${recordRevocation} END`);
    await run(`CREATE TRIGGER IF NOT EXISTS cloud_sync_visit_revoke_token BEFORE UPDATE OF patient_portal_token ON visits
      WHEN OLD.patient_portal_token IS NOT NEW.patient_portal_token BEGIN ${recordRevocation} END`);
    await run(`CREATE TRIGGER IF NOT EXISTS cloud_sync_patient_update AFTER UPDATE ON patients BEGIN
      INSERT INTO cloud_sync_queue (visit_id, revision, attempts, next_attempt_at, dirty, updated_at)
      SELECT id, 1, 0, 0, 1, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM visits WHERE patient_id = NEW.id ${newerThanVisitId === null ? '' : `AND id > ${newerThanVisitId}`}
      ON CONFLICT(visit_id) DO UPDATE SET revision = revision + 1, attempts = 0, next_attempt_at = 0, dirty = 1, updated_at = excluded.updated_at;
    END`);
    if (trackRelatedSettings) {
      const boundary = newerThanVisitId === null ? '' : `AND id > ${newerThanVisitId}`;
      const enqueueRelated = (where) => `INSERT INTO cloud_sync_queue (visit_id, revision, attempts, next_attempt_at, dirty, updated_at)
        SELECT id, 1, 0, 0, 1, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM visits WHERE ${where} ${boundary}
        ON CONFLICT(visit_id) DO UPDATE SET revision = revision + 1, attempts = 0, next_attempt_at = 0, dirty = 1, updated_at = excluded.updated_at;`;
      await run(`CREATE TRIGGER IF NOT EXISTS cloud_sync_doctor_update AFTER UPDATE ON doctors BEGIN ${enqueueRelated('doctor_id = NEW.id')} END`);
      await run(`CREATE TRIGGER IF NOT EXISTS cloud_sync_associate_update AFTER UPDATE ON associates BEGIN ${enqueueRelated('associate_id = NEW.id')} END`);
      await run(`CREATE TRIGGER IF NOT EXISTS cloud_sync_business_settings_update AFTER UPDATE ON business_settings BEGIN ${enqueueRelated('1 = 1')} END`);
    }
  }
}

module.exports = { installCloudSyncChangeTracking };
