// Explicit, single-visit pilot. It is not an installation-wide cloud rollout.
// Never configure it with real patient data; revocation is not implemented.
const { createCloudSyncQueue } = require('./cloudSyncQueue');
const { installCloudSyncChangeTracking } = require('./cloudSyncChangeTracking');
const { createCloudSnapshotBuilder } = require('./cloudSnapshot');
const { createCloudSyncPump } = require('./cloudSyncPump');
const { createCloudSyncTransport } = require('./cloudSyncTransport');

async function startCloudSyncPilot({ run, get, all, portalUrl, labId, credential, visitId, dependencies, fetchImpl, intervalMs = 15000, onError = () => {} }) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(String(labId || ''))) throw new Error('Invalid cloud pilot lab ID');
  if (!Number.isSafeInteger(visitId) || visitId < 1) throw new Error('A single test visit ID is required');
  const base = new URL(portalUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || (base.pathname !== '/' && base.pathname !== '')) throw new Error('Cloud pilot requires an HTTPS origin');
  const visit = await get('SELECT id, patient_portal_token FROM visits WHERE id = ?', [visitId]);
  if (!visit) throw new Error('Test visit not found');
  if (!/^[A-Za-z0-9_-]{40,128}$/.test(String(visit.patient_portal_token || ''))) throw new Error('Test visit has no valid portal token');
  const transport = createCloudSyncTransport({ endpoint: `${base.origin}/internal/sync/${labId}`, credential, ...(fetchImpl ? { fetchImpl } : {}) });
  const queue = createCloudSyncQueue({ run, all });
  const builder = createCloudSnapshotBuilder({ get, all, ...dependencies });
  await queue.initialize();
  // Use a separate set of trigger names in an isolated test database. Existing
  // pilot trackers cannot silently be reused with a different visit ID.
  const existing = await get("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'cloud_sync_visits_update'");
  if (existing && !new RegExp(`NEW\\.id = ${visitId}(?![0-9])`).test(String(existing.sql))) throw new Error('A different cloud pilot tracker already exists');
  await installCloudSyncChangeTracking(run, { onlyVisitId: visitId });
  await queue.enqueue(visitId);
  const scopedQueue = { ...queue, pending: (now) => queue.pendingVisit(visitId, now) };
  const pump = createCloudSyncPump({ queue: scopedQueue, buildSnapshot: (id, rev) => builder(id, rev, base.origin), sendSnapshot: transport.sendSnapshot, onError });
  const timer = setInterval(() => { pump.flush().catch(onError); }, intervalMs);
  timer.unref?.();
  return { flush: pump.flush, stop: () => clearInterval(timer), portalToken: visit.patient_portal_token };
}

module.exports = { startCloudSyncPilot };
