import { accountForRequest, readSmallJson } from './management-auth.mjs';

const security = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: security });
const LAB_ID = /^lab_[a-f0-9]{32}$/;

// The caller must verify the lab's installation credential before invoking
// this function. Only centrally approved, active labs can publish metrics.
export async function publishMonitoring(request, env, labId) {
  if (!LAB_ID.test(labId)) return reply(400, { message: 'Invalid request' });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { message: 'Invalid request' });
  let data;
  try { data = await readSmallJson(request); } catch { return reply(400, { message: 'Invalid request' }); }
  if (!data || !Number.isSafeInteger(data.revision) || data.revision < 1 || typeof data.sourceAt !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(data.sourceAt)
    || !Number.isFinite(Date.parse(data.sourceAt))
    || !['patientsToday', 'visitsPending', 'visitsReported'].every(key => Number.isSafeInteger(data[key]) && data[key] >= 0 && data[key] <= 10000000)
    || Object.keys(data).some(key => !['revision', 'sourceAt', 'patientsToday', 'visitsPending', 'visitsReported'].includes(key))) {
    return reply(400, { message: 'Invalid monitoring snapshot' });
  }
  const approved = await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id = ? AND active = 1').bind(labId).first();
  if (!approved) return reply(403, { message: 'Lab is not enabled for monitoring' });
  const updated = await env.DB.prepare(`INSERT INTO management_monitoring
    (lab_id, revision, source_at, patients_today, visits_pending, visits_reported)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(lab_id) DO UPDATE SET revision = excluded.revision, source_at = excluded.source_at,
    patients_today = excluded.patients_today, visits_pending = excluded.visits_pending,
    visits_reported = excluded.visits_reported, received_at = CURRENT_TIMESTAMP
    WHERE excluded.revision > management_monitoring.revision RETURNING revision`)
    .bind(labId, data.revision, data.sourceAt, data.patientsToday, data.visitsPending, data.visitsReported).first();
  if (updated) return reply(200, { ok: true });
  const current = await env.DB.prepare('SELECT revision, source_at, patients_today, visits_pending, visits_reported FROM management_monitoring WHERE lab_id = ?').bind(labId).first();
  if (current && current.revision === data.revision && current.source_at === data.sourceAt && current.patients_today === data.patientsToday
    && current.visits_pending === data.visitsPending && current.visits_reported === data.visitsReported) return reply(200, { ok: true });
  return reply(409, { message: 'A newer monitoring snapshot already exists' });
}

export async function readMonitoring(request, env) {
  const account = await accountForRequest(request, env);
  if (!account) return reply(401, { message: 'Sign in required' });
  if (account.role === 'agent' || account.role === 'associate') return reply(403, { message: 'No monitoring access' });
  let permissions = [];
  try { const parsed = JSON.parse(account.permissions_json); if (Array.isArray(parsed)) permissions = parsed; } catch { /* Fail closed. */ }
  // Lab admins, like other staff, only receive permissions explicitly granted
  // by their lab. The platform owner is the only cross-lab account.
  const full = account.role === 'owner';
  const canPatients = full || permissions.includes('manage_patients');
  const canReports = full || permissions.includes('view_reports');
  if (!canPatients && !canReports) return reply(403, { message: 'No monitoring access' });
  const base = `SELECT l.lab_id, l.display_name, m.source_at, m.received_at, m.patients_today, m.visits_pending, m.visits_reported
    FROM management_labs l LEFT JOIN management_monitoring m ON m.lab_id = l.lab_id WHERE l.active = 1`;
  const stmt = account.role === 'owner' ? env.DB.prepare(`${base} ORDER BY l.display_name LIMIT 100`)
    : env.DB.prepare(`${base} AND l.lab_id = ? LIMIT 1`).bind(account.lab_id);
  const { results = [] } = await stmt.all();
  return reply(200, { labs: results.map(row => ({ labId: row.lab_id, name: row.display_name,
    sourceAt: row.source_at, receivedAt: row.received_at,
    ...(canPatients ? { patientsToday: row.patients_today } : {}),
    ...(canReports ? { visitsPending: row.visits_pending, visitsReported: row.visits_reported } : {}) })) });
}
