import { accountForRequest } from './management-auth.mjs';

const LAB_ID = /^lab_[a-f0-9]{32}$/;
const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
const clean = value => typeof value === 'string' ? value.slice(0, 200) : '';

export async function readCases(request, env, now = Date.now()) {
  const account = await accountForRequest(request, env, now);
  if (!account) return reply(401, { message: 'Sign in required' });
  let permissions = [];
  try { const parsed = JSON.parse(account.permissions_json); if (Array.isArray(parsed)) permissions = parsed; } catch { /* Fail closed. */ }
  const assignedOnly = account.role === 'agent' || account.role === 'associate';
  if (account.role !== 'owner' && !assignedOnly && !permissions.includes('manage_patients') && !permissions.includes('view_reports')) return reply(403, { message: 'No case access' });
  const canSeeReports = account.role === 'owner' || assignedOnly || permissions.includes('view_reports');
  const url = new URL(request.url);
  const labId = account.role === 'owner' ? url.searchParams.get('labId') : account.lab_id;
  if (!LAB_ID.test(labId || '')) return reply(400, { message: 'Select a lab' });
  const rawOffset = url.searchParams.get('offset') || '0';
  if (!/^\d{1,5}$/.test(rawOffset) || Number(rawOffset) > 10000) return reply(400, { message: 'Invalid page' });
  const offset = Number(rawOffset);
  const agentJoin = assignedOnly ? 'JOIN management_case_assignments a ON a.token_hash = p.token_hash AND a.lab_id = p.lab_id AND a.agent_id = ?' : '';
  const sql = `SELECT p.object_key, p.updated_at FROM portal_visits p ${agentJoin}
    JOIN management_labs l ON l.lab_id = p.lab_id AND l.active = 1
    WHERE p.lab_id = ? AND p.expires_at IS NOT NULL AND p.expires_at > ?
    ORDER BY p.updated_at DESC, p.token_hash DESC LIMIT 26 OFFSET ?`;
  const params = assignedOnly ? [account.id, labId, now, offset] : [labId, now, offset];
  const { results = [] } = await env.DB.prepare(sql).bind(...params).all();
  const cases = [];
  for (const row of results.slice(0, 25)) {
    const object = await env.REPORTS.get(row.object_key);
    if (!object) continue;
    const snapshot = await object.json();
    cases.push({ patientName: clean(snapshot.patientName), billNo: clean(snapshot.billNo),
      registeredAt: clean(snapshot.registeredAt), syncedAt: row.updated_at,
      ...(canSeeReports ? { reportCount: Array.isArray(snapshot.reports) ? snapshot.reports.length : 0 } : {}) });
  }
  return reply(200, { cases, nextOffset: results.length > 25 ? offset + 25 : null });
}
