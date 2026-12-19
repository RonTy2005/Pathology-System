import { accountForRequest, hashManagementPassword, readSmallJson, sameOrigin } from './management-auth.mjs';

const USERNAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/;
const LAB_ID = /^lab_[a-f0-9]{32}$/;
const PERMISSIONS = new Set(['manage_patients','manage_billing','collect_due_payments','delete_patients','view_reports',
  'download_reports','share_whatsapp_pdf','enter_blood_results','enter_results','finalize_reports','print_reports',
  'manage_users','manage_tests','manage_doctors','manage_associates','manage_id_cards']);
const AGENT_PERMISSIONS = new Set(['manage_patients', 'manage_billing', 'collect_due_payments', 'view_reports']);
const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

export async function handleAccounts(request, env) {
  const actor = await accountForRequest(request, env);
  if (!actor) return reply(401, { message: 'Sign in required' });
  let actorPermissions = [];
  try { const parsed = JSON.parse(actor.permissions_json); if (Array.isArray(parsed)) actorPermissions = parsed.filter(value => PERMISSIONS.has(value)); } catch { /* Fail closed. */ }
  if (actor.role !== 'owner' && (!['lab_admin', 'staff'].includes(actor.role) || !actorPermissions.includes('manage_users'))) return reply(403, { message: 'Forbidden' });
  const url = new URL(request.url);
  const labId = actor.role === 'owner' ? url.searchParams.get('labId') : actor.lab_id;
  if (!LAB_ID.test(labId || '')) return reply(400, { message: 'Select a lab' });
  if (request.method === 'GET') {
    const { results = [] } = await env.DB.prepare(`SELECT id, username, role, active, created_at FROM management_accounts
      WHERE lab_id = ? ORDER BY username COLLATE NOCASE LIMIT 500`).bind(labId).all();
    return reply(200, { accounts: results });
  }
  if (request.method !== 'POST') return reply(405, { message: 'Method not allowed' });
  if (!sameOrigin(request)) return reply(403, { message: 'Forbidden' });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { message: 'Invalid request' });
  let data;
  try { data = await readSmallJson(request); } catch { return reply(400, { message: 'Invalid request' }); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return reply(400, { message: 'Invalid account details' });
  const username = typeof data.username === 'string' ? data.username.trim() : '';
  const role = data.role;
  if (!USERNAME.test(username) || !['staff','agent','lab_admin'].includes(role) || (role === 'lab_admin' && actor.role !== 'owner')
    || typeof data.password !== 'string' || data.password.length < 12 || data.password.length > 128
    || !Array.isArray(data.permissions) || data.permissions.some(value => !PERMISSIONS.has(value) || (actor.role !== 'owner' && !actorPermissions.includes(value)))
    || (role === 'agent' && data.permissions.some(value => !AGENT_PERMISSIONS.has(value)))) return reply(400, { message: 'Invalid account details' });
  const lab = await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id = ? AND active = 1').bind(labId).first();
  if (!lab) return reply(404, { message: 'Lab not found' });
  const passwordHash = await hashManagementPassword(data.password);
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO management_accounts(username,password_hash,role,lab_id,permissions_json) VALUES (?,?,?,?,?)')
        .bind(username, passwordHash, role, labId, JSON.stringify([...new Set(data.permissions)])),
      env.DB.prepare("INSERT INTO management_audit(actor_id, lab_id, action, target_id) VALUES (?, ?, 'account_created', ?)")
        .bind(actor.id, labId, username),
    ]);
  } catch (error) {
    if (/UNIQUE constraint failed: management_accounts\.username/i.test(String(error.message))) return reply(409, { message: 'Username is already in use' });
    throw error;
  }
  return reply(201, { created: true });
}
