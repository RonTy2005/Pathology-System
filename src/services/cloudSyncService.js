const { getOrCreateCloudInstallationIdentity } = require('./cloudInstallationIdentity');
const { createCloudSyncQueue } = require('./cloudSyncQueue');
const { installCloudSyncChangeTracking } = require('./cloudSyncChangeTracking');
const { createCloudSnapshotBuilder } = require('./cloudSnapshot');
const { createCloudSyncPump } = require('./cloudSyncPump');
const { createCloudSyncTransport } = require('./cloudSyncTransport');
const { createCloudSamplePreviewPublisher } = require('./cloudSamplePreview');
const { createCloudMonitoringSync } = require('./cloudMonitoringSync');

async function startCloudSyncService({ run, get, all, transaction, portalUrl, dependencies, buildSnapshot, readQueue, fetchImpl, intervalMs = 15000, enableManagementMonitoring = false, onError = () => {} }) {
  const base = new URL(portalUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw new Error('Invalid cloud portal URL');
  const { labId, credential, startAfterVisitId } = await getOrCreateCloudInstallationIdentity({ run, get });
  const opts = { credential, ...(fetchImpl ? { fetchImpl } : {}) };
  const enrollment = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/labs/${labId}` });
  const sync = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/sync/${labId}` });
  const revoke = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/revoke/${labId}` });
  const queue = createCloudSyncQueue({ run, all });
  await queue.initialize();
  await transaction(async () => {
    await installCloudSyncChangeTracking(run, { replaceExisting: true, newerThanVisitId: startAfterVisitId, trackRelatedSettings: true });
    // Recover any new visits created after enrollment but before the triggers were installed.
    await run(`INSERT OR IGNORE INTO cloud_sync_queue (visit_id, revision, attempts, next_attempt_at, dirty, updated_at)
      SELECT id, 1, 0, 0, 1, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM visits WHERE id > ?`, [startAfterVisitId]);
  });
  {
    const read = readQueue || ((work) => work({ get, all }));
    queue.pending = (now = Date.now()) => read((reader) => reader.all('SELECT visit_id, revision, attempts FROM cloud_sync_queue WHERE visit_id > ? AND dirty = 1 AND next_attempt_at <= ? ORDER BY updated_at, visit_id LIMIT 25', [startAfterVisitId, now]));
  }
  if (readQueue) {
    queue.pendingRevocations = (now = Date.now()) => readQueue((reader) => reader.all('SELECT token, attempts FROM cloud_sync_revocations WHERE next_attempt_at <= ? ORDER BY created_at LIMIT 25', [now]));
  }
  const builder = buildSnapshot || createCloudSnapshotBuilder({ get, all, ...dependencies });
  let registered = false;
  let running = false;
  let lastError = '';
  let lastSyncedAt = null;
  let monitoring = null;
  let monitoringStarted = false;
  let monitoringLastSyncedAt = null;
  let monitoringError = '';
  async function flushMonitoring() {
    if (!monitoring || !registered) return;
    try {
      const result = await monitoring.flush();
      if (result.sent) { monitoringLastSyncedAt = new Date().toISOString(); monitoringError = ''; }
    } catch (error) {
      monitoringError = /HTTP 409/.test(String(error?.message))
        ? 'Monitoring data conflicts with a newer cloud version. Check for a restored backup.'
        : /HTTP 403/.test(String(error?.message))
          ? 'This lab is not enabled for cloud monitoring.'
          : 'Monitoring could not sync; it will retry.';
    }
  }
  const recordError = (error) => {
    lastError = Number.isSafeInteger(error?.remoteRevision)
      ? 'A cloud record is newer than this database. Check any restored backup before resolving the conflict.'
      : /HTTP 413/.test(String(error?.message)) ? 'A report is too large to sync.' : 'Connection or synchronization failed. The app will retry.';
    onError(error);
  };
  const pump = createCloudSyncPump({ queue, buildSnapshot: (id, revision) => builder(id, revision, base.origin), sendSnapshot: sync.sendSnapshot, onError: recordError });
  async function flush() {
    if (running) return { busy: true, sent: 0, failed: 0, revoked: 0 };
    running = true;
    let revoked = 0;
    let revocationFailed = false;
    try {
      if (!registered) { await enrollment.enroll(); registered = true; }
      if (monitoring && !monitoringStarted) { monitoringStarted = true; flushMonitoring(); }
      for (const item of await queue.pendingRevocations()) {
        try { await revoke.revoke(item.token); await queue.acknowledgeRevocation(item.token); revoked += 1; }
        catch (error) { revocationFailed = true; await queue.retryRevocation(item.token, item.attempts); recordError(error); }
      }
      const result = await pump.flush();
      if (result.sent || revoked) lastSyncedAt = new Date().toISOString();
      const failedUploads = await get('SELECT COUNT(*) AS count FROM cloud_sync_queue WHERE visit_id > ? AND dirty = 1 AND attempts > 0', [startAfterVisitId]);
      const pendingRemovals = await get('SELECT COUNT(*) AS count FROM cloud_sync_revocations');
      if (!result.failed && !revocationFailed && !failedUploads.count && !pendingRemovals.count) lastError = '';
      return { ...result, revoked };
    } catch (error) {
      recordError(error);
      throw error;
    } finally { running = false; }
  }
  let monitoringTimer;
  if (enableManagementMonitoring) {
    const transport = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/monitoring/${labId}` });
    monitoring = createCloudMonitoringSync({ run, get, sendSnapshot: transport.sendSnapshot });
    await monitoring.initialize();
    // Keep monitoring retries separate from the patient-report queue.
    monitoringTimer = setInterval(() => { flushMonitoring(); }, 5 * 60 * 1000);
    monitoringTimer.unref?.();
  }
  const timer = setInterval(() => { flush().catch(onError); }, intervalMs);
  timer.unref?.();
  const visits = await all('SELECT patient_portal_token FROM visits WHERE id > ? AND patient_portal_token IS NOT NULL', [startAfterVisitId]);
  async function status() {
    const uploads = await get('SELECT COUNT(*) AS count FROM cloud_sync_queue WHERE visit_id > ? AND dirty = 1', [startAfterVisitId]);
    const removals = await get('SELECT COUNT(*) AS count FROM cloud_sync_revocations');
    return { enabled: true, labId, connected: registered, pendingUploads: uploads.count, pendingRemovals: removals.count, lastSyncedAt, message: lastError,
      ...(monitoring ? { monitoring: { lastSyncedAt: monitoringLastSyncedAt, message: monitoringError } } : {}) };
  }
  async function retryNow() {
    await run('UPDATE cloud_sync_queue SET next_attempt_at = 0 WHERE visit_id > ? AND dirty = 1', [startAfterVisitId]);
    await run('UPDATE cloud_sync_revocations SET next_attempt_at = 0');
    return flush();
  }
  const publishSamplePreview = createCloudSamplePreviewPublisher({ baseUrl: base.origin, credential,
    enroll: () => enrollment.enroll(), sendSnapshot: sync.sendSnapshot });
  return { flush, retryNow, status, publishSamplePreview, startSamplePreview: publishSamplePreview.start,
    samplePreviewStatus: publishSamplePreview.status, stop: () => { clearInterval(timer); if (monitoringTimer) clearInterval(monitoringTimer); }, labId, startAfterVisitId, tokens: visits.map((visit) => visit.patient_portal_token) };
}

module.exports = { startCloudSyncService };
