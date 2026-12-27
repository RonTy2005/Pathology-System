import { readRegistrationBilling } from './registration-billing.mjs';
import { createHash, randomBytes, sign } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { readSmallJson } from './management-auth.mjs';

const reply = (status, body) => Response.json(body, { status, headers:{'cache-control':'private, no-store'} });
const hash = value => createHash('sha256').update(value).digest('hex');
export const plans = {
  basic:['Patient registration and billing','Pathology reports','QR sharing','LAN clients'],
  hybrid:['Patient registration and billing','Pathology reports','QR sharing','LAN clients','Online accounts and bookings','Collection assignment','Lab monitoring'],
  growth:['Patient registration and billing','Pathology reports','QR sharing','LAN clients','Online accounts and bookings','Collection assignment','Lab monitoring','Priority support','Onboarding assistance'],
};

plans.forever_free=[...plans.hybrid,'₹1 per registration','Monthly check-in with 7 days of grace'];

function validCounter(item) {
  return typeof item?.counter==='string' && /^[0-9a-f]{32}$/.test(item.counter)
    && typeof item.month==='string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(item.month)
    && Number.isSafeInteger(item.count) && item.count>0 && item.count<=10000000;
}

// Accept offline totals even if the plan has since changed. A retry, restart
// or restored backup cannot lower or double an already acknowledged count.
async function recordUsage(db,labId,items) {
  await db.prepare(`INSERT INTO management_usage_counts(lab_id,month,counter,registrations)
    SELECT ?,json_extract(value,'$.month'),json_extract(value,'$.counter'),json_extract(value,'$.count')
    FROM json_each(?) WHERE 1
    ON CONFLICT(lab_id,month,counter) DO UPDATE SET registrations=max(registrations,excluded.registrations)`)
    .bind(labId,JSON.stringify(items)).run();
}

// Called only after verifying the QR installation credential. A code is
// bound to a single installation and consumed by a conditional database write.
export async function checkInstallation(request, env, labId) {
  if (!env.LICENSE_SIGNING_KEY) return reply(503,{message:'Signing is not configured'});
  let body;
  try { body = await readSmallJson(request,8192); } catch { return reply(400,{}); }
  if (!/^[a-f0-9]{32}$/.test(body?.nonce || '')) return reply(400,{});
  const usage=body.usage===undefined?[]:body.usage;
  if(!Array.isArray(usage) || usage.length>64 || !usage.every(validCounter)) return reply(400,{message:'Invalid usage counters'});
  const now = Date.now();
  if (body.code !== undefined) {
    if (typeof body.code !== 'string' || !/^[0-9A-F]{32}$/.test(body.code)) return reply(400,{});
    const result = await env.DB.prepare(`UPDATE management_license_bindings SET paired_at=?,code_hash=NULL,code_expires=NULL
      WHERE lab_id=? AND code_hash=? AND code_expires>? AND paired_at IS NULL
      AND EXISTS (SELECT 1 FROM management_licenses WHERE lab_id=? AND status='active')`)
      .bind(now,labId,hash(labId+'|'+body.code),now,labId).run();
    if (result.meta.changes !== 1) return reply(403,{message:'Invalid or expired pairing code'});
  }
  const row = await env.DB.prepare(`SELECT b.plan,b.paired_at,c.license_id,c.status,c.issued_on,c.expires_on,l.active
    FROM management_license_bindings b JOIN management_licenses c USING(lab_id) JOIN management_labs l USING(lab_id)
    WHERE b.lab_id=?`).bind(labId).first();
  if (!row?.paired_at) return reply(200,{paired:false});
  if (usage.length) await recordUsage(env.DB,labId,usage);
  const metered=row.plan==='forever_free';
  const billing=metered?await readRegistrationBilling(env,labId,now):null;
  const grant = { version:1, labId, licenseId:row.license_id, issuedOn:row.issued_on, expiresOn:metered?null:row.expires_on,
    ...(metered?{dueBy:billing.dueBy,checkBy:new Date(now+30*86400000+330*60000).toISOString().slice(0,10)}:{}),
    ...(usage.length?{usageAccepted:true}:{}),
    plan:row.plan, blocked:!row.active || row.status==='blocked', checkedAt:now, nonce:body.nonce };
  const payload = Buffer.from(JSON.stringify(grant));
  const signature = sign('sha256',payload,env.LICENSE_SIGNING_KEY);
  await env.DB.prepare('UPDATE management_license_bindings SET last_check_at=? WHERE lab_id=?').bind(now,labId).run();
  return reply(200,{paired:true,...(metered && !grant.blocked?{billing:{...billing,usage:billing.usage.slice(0,120)}}:{}),token:payload.toString('base64url')+'.'+signature.toString('base64url')});
}

export async function issuePairingCode(env, actor, labId, { reset = false } = {}) {
  if (!env.LICENSE_SIGNING_KEY) return reply(503,{message:'Configure the website signing key first.'});
  const code = randomBytes(16).toString('hex').toUpperCase();
  const expires = Date.now()+24*3600000;
  const result = reset
    ? await env.DB.prepare(`UPDATE management_license_bindings SET paired_at=NULL, code_hash=?, code_expires=?
        WHERE lab_id=? AND EXISTS (SELECT 1 FROM management_licenses WHERE lab_id=? AND status='active')`)
        .bind(hash(labId+'|'+code),expires,labId,labId).run()
    : await env.DB.prepare(`UPDATE management_license_bindings SET code_hash=?, code_expires=?
        WHERE lab_id=? AND paired_at IS NULL AND EXISTS (SELECT 1 FROM management_licenses WHERE lab_id=? AND status='active')`)
        .bind(hash(labId+'|'+code),expires,labId,labId).run();
  if (result.meta.changes !== 1) return reply(409,{message:reset?'Save an active licence for this lab first.':'Save an active licence for an unpaired installation first.'});
  const event = reset ? 'pairing_reset' : 'pairing_code_issued';
  await env.DB.batch([
    env.DB.prepare('INSERT INTO management_audit(actor_id,lab_id,action,target_id) VALUES (?,?,?,?)').bind(actor.id,labId,event,labId),
    env.DB.prepare(`INSERT INTO management_license_history(lab_id,license_id,plan,issued_on,expires_on,status,event,note,actor_id)
      SELECT l.lab_id,l.license_id,b.plan,l.issued_on,CASE WHEN b.plan='forever_free' THEN NULL ELSE l.expires_on END,l.status,?,?,?
      FROM management_licenses l JOIN management_license_bindings b USING(lab_id) WHERE l.lab_id=?`)
      .bind(event,reset?'Pairing reset by owner for re-linking':null,actor.id,labId),
  ]);
  return reply(201,{code:code.match(/.{4}/g).join('-'),expires,reset});
}
