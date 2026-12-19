import { accountForRequest, readSmallJson, sameOrigin } from './management-auth.mjs';

const LAB_ID = /^lab_[a-f0-9]{32}$/;
const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export async function handleOwnerManagement(request, env) {
  const actor = await accountForRequest(request, env);
  if (!actor) return reply(401, { message: 'Sign in required' });
  if (actor.role !== 'owner') return reply(403, { message: 'Forbidden' });
  const path = new URL(request.url).pathname;
  if (request.method === 'GET') {
    if (path === '/api/management/labs') {
      const { results = [] } = await env.DB.prepare(`SELECT l.lab_id, l.display_name, l.active, c.issued_on, c.expires_on, c.status AS license_status
        FROM management_labs l LEFT JOIN management_licenses c ON c.lab_id = l.lab_id ORDER BY l.display_name LIMIT 500`).all();
      return reply(200, { labs: results });
    }
    if (path === '/api/management/payments') {
      const labId = new URL(request.url).searchParams.get('labId');
      if (!LAB_ID.test(labId || '')) return reply(400, { message: 'Select a lab' });
      const { results = [] } = await env.DB.prepare(`SELECT id, amount_paise, paid_on, method, reference, note, created_at
        FROM management_payments WHERE lab_id = ? ORDER BY paid_on DESC, id DESC LIMIT 100`).bind(labId).all();
      return reply(200, { payments: results });
    }
    return reply(405, { message: 'Method not allowed' });
  }
  if (!sameOrigin(request)) return reply(403, { message: 'Forbidden' });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { message: 'Invalid request' });
  let data;
  try { data = await readSmallJson(request); } catch { return reply(400, { message: 'Invalid request' }); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !LAB_ID.test(data.labId || '')) return reply(400, { message: 'Invalid lab' });
  if (path === '/api/management/labs' && request.method === 'POST') {
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name || name.length > 150) return reply(400, { message: 'Enter a lab name' });
    const installation = await env.DB.prepare('SELECT lab_id FROM portal_labs WHERE lab_id = ?').bind(data.labId).first();
    if (!installation) return reply(404, { message: 'This installation has not enrolled in the cloud' });
    try {
      await env.DB.batch([
        env.DB.prepare('INSERT INTO management_labs(lab_id, display_name) VALUES (?, ?)').bind(data.labId, name),
        env.DB.prepare("INSERT INTO management_audit(actor_id, lab_id, action, target_id) VALUES (?, ?, 'lab_linked', ?)").bind(actor.id, data.labId, data.labId),
      ]);
    } catch (error) {
      if (/UNIQUE constraint failed: management_labs\.lab_id/i.test(String(error.message))) return reply(409, { message: 'This lab is already linked' });
      throw error;
    }
    return reply(201, { created: true });
  }
  const lab = await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id = ? AND active = 1').bind(data.labId).first();
  if (!lab) return reply(404, { message: 'Lab not found' });
  if (path === '/api/management/licenses' && request.method === 'PUT') {
    if (!isDate(data.issuedOn) || !isDate(data.expiresOn) || data.issuedOn > data.expiresOn || !['active','blocked'].includes(data.status)) return reply(400, { message: 'Invalid licence details' });
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO management_licenses(license_id,lab_id,issued_on,expires_on,status) VALUES (?,?,?,?,?)
        ON CONFLICT(lab_id) DO UPDATE SET issued_on = excluded.issued_on, expires_on = excluded.expires_on,
        status = excluded.status, updated_at = CURRENT_TIMESTAMP`).bind(crypto.randomUUID(), data.labId, data.issuedOn, data.expiresOn, data.status),
      env.DB.prepare("INSERT INTO management_audit(actor_id,lab_id,action,target_id) VALUES (?,?,'license_updated',?)").bind(actor.id, data.labId, data.labId),
    ]);
    return reply(200, { saved: true, enforced: false });
  }
  if (path === '/api/management/payments' && request.method === 'POST') {
    const method = typeof data.method === 'string' ? data.method.trim() : '';
    const reference = typeof data.reference === 'string' ? data.reference.trim() : '';
    const note = typeof data.note === 'string' ? data.note.trim() : '';
    if (!Number.isSafeInteger(data.amountPaise) || data.amountPaise < 1 || data.amountPaise > 100000000000
      || !isDate(data.paidOn) || !method || method.length > 40 || reference.length > 100 || note.length > 200) return reply(400, { message: 'Invalid payment details' });
    await env.DB.batch([
      env.DB.prepare('INSERT INTO management_payments(lab_id,amount_paise,paid_on,method,reference,note,recorded_by) VALUES (?,?,?,?,?,?,?)')
        .bind(data.labId, data.amountPaise, data.paidOn, method, reference || null, note || null, actor.id),
      env.DB.prepare("INSERT INTO management_audit(actor_id,lab_id,action,target_id) VALUES (?,?,'payment_recorded',?)").bind(actor.id, data.labId, data.labId),
    ]);
    return reply(201, { recorded: true });
  }
  return reply(405, { message: 'Method not allowed' });
}
