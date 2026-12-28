import { readRegistrationBilling } from './registration-billing.mjs';
import { plans, issuePairingCode } from './licensing.mjs';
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
      const { results = [] } = await env.DB.prepare(`SELECT l.lab_id, l.display_name, l.active, l.online_ids_enabled, b.plan,b.paired_at,b.last_check_at,b.code_expires,c.updated_at AS license_updated_at, c.issued_on, CASE WHEN b.plan='forever_free' THEN NULL ELSE c.expires_on END AS expires_on, c.status AS license_status,
        (SELECT COUNT(*) FROM management_accounts a WHERE a.lab_id=l.lab_id AND a.active=1 AND a.role <> 'staff') AS online_accounts,
        (SELECT count(*) FROM management_transfers t WHERE t.lab_id=l.lab_id AND status='pending') AS pending_payments
        FROM management_labs l LEFT JOIN management_licenses c ON c.lab_id = l.lab_id LEFT JOIN management_license_bindings b ON b.lab_id=l.lab_id ORDER BY l.display_name LIMIT 500`).all();
      // Older QR installations are visible to the owner before their next
      // enrollment. Keep these IDs out of all account and billing selectors.
      const { results: pending = [] } = await env.DB.prepare(`SELECT p.lab_id, p.created_at FROM portal_labs p
        WHERE NOT EXISTS (SELECT 1 FROM management_labs l WHERE l.lab_id=p.lab_id)
        ORDER BY p.created_at DESC, p.lab_id LIMIT 500`).all();
      return reply(200, { labs: results, pending, plans });
    }
    if (path === '/api/management/license-history') {
      const labId = new URL(request.url).searchParams.get('labId');
      if (!LAB_ID.test(labId || '')) return reply(400, { message: 'Select a lab' });
      const { results = [] } = await env.DB.prepare(`SELECT h.id, h.license_id, h.plan, h.issued_on, h.expires_on, h.status, h.event, h.note, h.created_at, a.username AS actor_name
        FROM management_license_history h LEFT JOIN management_accounts a ON a.id=h.actor_id
        WHERE h.lab_id=? ORDER BY h.id DESC LIMIT 50`).bind(labId).all();
      return reply(200, { history: results });
    }
    if (path === '/api/management/payments') {
      const labId = new URL(request.url).searchParams.get('labId');
      if (!LAB_ID.test(labId || '')) return reply(400, { message: 'Select a lab' });
      const { results = [] } = await env.DB.prepare(`SELECT id, amount_paise, paid_on, method, reference, note, created_at, u.payment_id IS NOT NULL AS is_usage
        FROM management_payments m LEFT JOIN management_usage_payments u ON u.payment_id=m.id WHERE lab_id = ? ORDER BY paid_on DESC, id DESC LIMIT 100`).bind(labId).all();
      return reply(200, { payments: results,...await readRegistrationBilling(env,labId) });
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
  if (path === '/api/management/pairing' && request.method === 'POST') return issuePairingCode(env,actor,data.labId,{reset:data.reset===true});
  if (path === '/api/management/licenses' && request.method === 'PUT') {
    const label = typeof data.displayName === 'string' ? data.displayName.trim() : '';
    const note = typeof data.note === 'string' ? data.note.trim().slice(0,250) : '';
    if (data.displayName !== undefined && (!label || label.length > 150)) return reply(400,{message:'Enter a valid lab name'});
    if (!Object.hasOwn(plans,data.plan) || typeof data.plan !== 'string') return reply(400,{message:'Choose a licence plan'});
    // The original licence schema requires a non-null date. Never expose the open-ended storage value to clients.
    const expiresOn=data.plan==='forever_free'?'9999-12-31':data.expiresOn;
    if (!isDate(data.issuedOn) || !isDate(expiresOn) || data.issuedOn > expiresOn || !['active','blocked'].includes(data.status)) return reply(400, { message: 'Invalid licence details' });
    const existing = await env.DB.prepare('SELECT license_id, status FROM management_licenses WHERE lab_id=?').bind(data.labId).first();
    const nextLicenseId = (!existing || data.reissue === true) ? crypto.randomUUID() : existing.license_id;
    const event = data.status === 'blocked' ? 'license_blocked'
      : existing?.status === 'blocked' && data.status === 'active' ? 'license_restored'
      : !existing ? 'license_issued'
      : data.reissue === true ? 'license_reissued'
      : 'license_updated';
    await env.DB.batch([
      ...(label ? [env.DB.prepare('UPDATE management_labs SET display_name=? WHERE lab_id=?').bind(label,data.labId)] : []),
      env.DB.prepare(`INSERT INTO management_licenses(license_id,lab_id,issued_on,expires_on,status) VALUES (?,?,?,?,?)
        ON CONFLICT(lab_id) DO UPDATE SET license_id = excluded.license_id, issued_on = excluded.issued_on, expires_on = excluded.expires_on,
        status = excluded.status, updated_at = CURRENT_TIMESTAMP`).bind(nextLicenseId, data.labId, data.issuedOn, expiresOn, data.status),
      env.DB.prepare(`INSERT INTO management_license_bindings(lab_id,plan) VALUES (?,?)
        ON CONFLICT(lab_id) DO UPDATE SET plan=excluded.plan`).bind(data.labId,data.plan),
      ...(data.status==='blocked' || data.plan==='basic' ? [
        env.DB.prepare('DELETE FROM management_sessions WHERE account_id IN (SELECT id FROM management_accounts WHERE lab_id=?)').bind(data.labId),
      ] : []),
      env.DB.prepare('INSERT INTO management_audit(actor_id,lab_id,action,target_id) VALUES (?,?,?,?)')
        .bind(actor.id,data.labId,event,data.labId),
      env.DB.prepare('INSERT INTO management_license_history(lab_id,license_id,plan,issued_on,expires_on,status,event,note,actor_id) VALUES (?,?,?,?,?,?,?,?,?)')
        .bind(data.labId,nextLicenseId,data.plan,data.issuedOn,data.plan==='forever_free'?null:expiresOn,data.status,event,note||null,actor.id),
    ]);
    return reply(200, { saved: true, licenseId: nextLicenseId, event });
  }
  if(path==='/api/management/payments' && request.method==='PUT'){
    if(typeof data.instructions!=='string'||data.instructions.length>800)return reply(400,{message:'Use up to 800 characters.'});
    await env.DB.batch([
      env.DB.prepare('INSERT OR REPLACE INTO management_transfer_settings(id,instructions) VALUES (1,?)').bind(data.instructions.trim()),
      env.DB.prepare("INSERT INTO management_audit(actor_id,action,target_id) VALUES (?,'transfer_settings_updated','platform')").bind(actor.id)
    ]);
    return reply(200,{saved:true});
  }
  if(path==='/api/management/payments' && request.method==='PATCH'){
    if(!Number.isSafeInteger(data.id)||!['confirmed','rejected'].includes(data.status))return reply(400,{message:'Invalid review.'});
    const result=await env.DB.prepare(`UPDATE management_transfers SET status=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP
      WHERE lab_id=? AND id=? AND status='pending'`).bind(data.status,actor.id,data.labId,data.id).run();
    return result.meta.changes===1?reply(200,{reviewed:true}):reply(409,{message:'No pending transfer found. Refresh the list.'});
  }
  if(path==='/api/management/payments' && request.method==='DELETE'){
    if(!Number.isSafeInteger(data.id))return reply(400,{message:'Invalid payment.'});
    const row=await env.DB.prepare('SELECT id FROM management_payments WHERE lab_id=? AND id=?').bind(data.labId,data.id).first();
    if(!row)return reply(404,{message:'Payment not found.'});
    await env.DB.batch([
      env.DB.prepare('DELETE FROM management_usage_payments WHERE payment_id=?').bind(data.id),
      env.DB.prepare('DELETE FROM management_payments WHERE lab_id=? AND id=?').bind(data.labId,data.id),
      env.DB.prepare("INSERT INTO management_audit(actor_id,lab_id,action,target_id) VALUES (?,?,'payment_marked_unpaid',?)").bind(actor.id,data.labId,String(data.id)),
    ]);
    return reply(200,{removed:true});
  }
  if (path === '/api/management/payments' && request.method === 'POST') {
    if (data.purpose!==undefined && !['usage','subscription'].includes(data.purpose)) return reply(400,{message:'Invalid payment purpose'});
    const method = typeof data.method === 'string' ? data.method.trim() : '';
    const reference = typeof data.reference === 'string' ? data.reference.trim() : '';
    const note = typeof data.note === 'string' ? data.note.trim() : '';
    if (!Number.isSafeInteger(data.amountPaise) || data.amountPaise < 1 || data.amountPaise > 100000000000
      || !isDate(data.paidOn) || !method || method.length > 40 || reference.length > 100 || note.length > 200) return reply(400, { message: 'Invalid payment details' });
    if(reference && await env.DB.prepare("SELECT 1 FROM management_transfers WHERE reference=? AND status!='rejected' UNION ALL SELECT 1 FROM management_payments WHERE reference=? COLLATE NOCASE LIMIT 1").bind(reference,reference).first())
      return reply(409,{message:'Reference already submitted. Check the review list and payment history.'});
    await env.DB.batch([
      env.DB.prepare('INSERT INTO management_payments(lab_id,amount_paise,paid_on,method,reference,note,recorded_by) VALUES (?,?,?,?,?,?,?)')
        .bind(data.labId, data.amountPaise, data.paidOn, method, reference || null, note || null, actor.id),
      ...(data.purpose==='usage'?[env.DB.prepare(`INSERT INTO management_usage_payments(payment_id)
        SELECT id FROM management_payments WHERE lab_id=? ORDER BY id DESC LIMIT 1`).bind(data.labId)]:[]),
      env.DB.prepare("INSERT INTO management_audit(actor_id,lab_id,action,target_id) VALUES (?,?,'payment_recorded',?)").bind(actor.id, data.labId, data.labId),
    ]);
    return reply(201, { recorded: true });
  }
  return reply(405, { message: 'Method not allowed' });
}
