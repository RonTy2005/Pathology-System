import { readSmallJson } from './management-auth.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const USERNAME=/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
const HASH=/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{64}$/;
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');

// The Worker authenticates the installation before this handler is called.
// Retries use the stable collector key and the same password hash; plaintext
// passwords are neither accepted nor returned by this endpoint.
export async function provisionCollector(request,env,labId) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')) return reply(415,{message:'Invalid request'});
  let input;try{input=await readSmallJson(request,2048);}catch{return reply(400,{message:'Invalid request'});}
  if (input?.action==='editAssociate') return editAssociate(input,env.DB,labId);
  if (!input || Object.keys(input).some(key=>!['sourceAssociateKey','username','fullName','passwordHash','role'].includes(key))
    || (input.role !== undefined && input.role !== "associate")
    || !UUID.test(input.sourceAssociateKey||'') || !USERNAME.test(input.username||'') || !HASH.test(input.passwordHash||'')
    || typeof input.fullName!=='string' || !input.fullName.trim() || input.fullName.length>150) return reply(400,{message:'Invalid collector details'});
  const enabled=await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id=? AND active=1 AND online_ids_enabled=1').bind(labId).first();
  if (!enabled) return reply(403,{message:'Lab is not enabled'});
  const role = input.role || 'agent';
  // Preserve existing collector receipts while binding new associate requests to their role.
  const identity = [input.sourceAssociateKey,input.username.toLowerCase(),input.passwordHash];
  if (role === 'associate') identity.push(role);
  const fingerprint=await digest(JSON.stringify(identity));
  const prior=async()=>env.DB.prepare(`SELECT p.request_hash,a.active,q.account_id AS pending FROM management_collector_provisions p
    JOIN management_accounts a ON a.id=p.account_id AND a.lab_id=p.lab_id LEFT JOIN management_pending_approvals q ON q.account_id=a.id WHERE p.lab_id=? AND p.source_associate_key=?`)
    .bind(labId,input.sourceAssociateKey).first();
  const queued = row=>row?.request_hash===fingerprint && row.pending && !row.active;
  const existing=await prior();
  if (queued(existing)) return reply(200,{activated:false,pendingApproval:true});
  if (existing) return existing.request_hash===fingerprint && existing.active===1
    ? reply(200,{activated:true}) : reply(409,{code:'revision_conflict',message:'Collector account requires review'});
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO management_accounts(username,password_hash,role,lab_id,full_name,permissions_json,access_controls_json,modalities_json,sync_status)
        VALUES (?,?,?,?,?,?,'{}','[]','applied')`).bind(input.username,input.passwordHash,role,labId,input.fullName.trim(),JSON.stringify(['manage_patients','manage_billing','view_reports'])),
      env.DB.prepare(`INSERT INTO management_collector_links(lab_id,account_id,source_associate_key,active)
        SELECT ?,id,?,1 FROM management_accounts WHERE lab_id=? AND username=? COLLATE NOCASE AND role=? AND active=1`)
        .bind(labId,input.sourceAssociateKey,labId,input.username,role),
      env.DB.prepare(`INSERT INTO management_collector_provisions(lab_id,source_associate_key,account_id,request_hash)
        SELECT ?,?,id,? FROM management_accounts WHERE lab_id=? AND username=? COLLATE NOCASE AND role=? AND active=1`)
        .bind(labId,input.sourceAssociateKey,fingerprint,labId,input.username,role),
      // The existing link trigger requires an active account. Finish the
      // same atomic batch with access disabled before any login is possible.
      env.DB.prepare("UPDATE management_accounts SET active=0 WHERE lab_id=? AND username=? AND role=?").bind(labId,input.username,role),
      env.DB.prepare(`INSERT INTO management_pending_approvals(account_id)
        SELECT account_id FROM management_collector_provisions WHERE lab_id=? AND source_associate_key=?`).bind(labId,input.sourceAssociateKey),
    ]);
  } catch(error) {
    if (/Retired online identity/.test(String(error?.message))) return reply(409,{code:'revision_conflict',message:'Online ID retired'});
    const winner=await prior();
    if (queued(winner)) return reply(200,{activated:false,pendingApproval:true});
    if (winner && winner.request_hash===fingerprint && winner.active===1) return reply(200,{activated:true});
    if (/UNIQUE constraint failed/i.test(String(error?.message))) return reply(409,{code:'username_conflict',message:'Online username is already in use'});
    throw error;
  }
  const saved=await prior();
  if (!saved || saved.request_hash!==fingerprint) return reply(409,{code:'revision_conflict',message:'Collector account requires review'});
  return reply(201,{activated:!!saved.active,pendingApproval:!!saved.pending});
}

// Only the installation holding the existing link may change this associate.
// Keep approval state, permissions, bookings and commission attribution intact.
async function editAssociate(input,db,labId) {
  const {sourceAssociateKey:key,requestId,username,previousUsername,passwordHash}=input;
  if (![key,requestId].every(x=>typeof x==='string' && UUID.test(x)) ||
      ![username,previousUsername].every(x=>typeof x==='string' && USERNAME.test(x)) ||
      (passwordHash!==null && (typeof passwordHash!=='string' || !HASH.test(passwordHash))))
    return reply(400,{message:'Invalid associate credentials'});
  const account=await db.prepare(`SELECT a.id,a.username,a.active,a.sync_revision,a.sync_hash,a.password_hash,
      q.account_id AS pending FROM management_collector_links k
    JOIN management_accounts a ON a.id=k.account_id AND a.lab_id=k.lab_id
    JOIN management_labs l ON l.lab_id=k.lab_id
    LEFT JOIN management_pending_approvals q ON q.account_id=a.id
    LEFT JOIN management_account_restrictions r ON r.account_id=a.id
    WHERE k.lab_id=? AND k.source_associate_key=? AND k.active=1 AND a.role='associate'
      AND l.active=1 AND l.online_ids_enabled=1 AND r.account_id IS NULL
      AND (a.active=1 OR q.account_id IS NOT NULL)`).bind(labId,key).first();
  if (!account) return reply(404,{message:'Linked associate unavailable'});
  const ok=()=>reply(200,{updated:true,activated:!!account.active,pendingApproval:!!account.pending});
  const conflict=()=>reply(409,{code:'revision_conflict',message:'Online ID changed'});
  const marker=await digest(JSON.stringify([key,requestId,username,passwordHash]));
  if (account.sync_hash===marker) return ok();
  if (account.username.toLowerCase()!==previousUsername.toLowerCase()) return conflict();
  const hash=passwordHash ?? account.password_hash;
  const receipt=await digest(JSON.stringify([key,username.toLowerCase(),hash,'associate']));
  const matched='EXISTS (SELECT 1 FROM management_accounts WHERE id=? AND lab_id=? AND sync_hash=?)';
  const own=[account.id,labId,marker];
  try {
    const [update]=await db.batch([
      db.prepare(`UPDATE management_accounts SET username=?,password_hash=?,sync_revision=sync_revision+1,sync_hash=?
        WHERE id=? AND lab_id=? AND role='associate' AND sync_revision=? AND EXISTS
          (SELECT 1 FROM management_collector_links WHERE lab_id=? AND account_id=? AND source_associate_key=? AND active=1)`)
        .bind(username,hash,marker,account.id,labId,account.sync_revision,labId,account.id,key),
      db.prepare(`UPDATE management_collector_provisions SET request_hash=? WHERE lab_id=? AND source_associate_key=? AND ${matched}`)
        .bind(receipt,labId,key,...own),
      db.prepare(`DELETE FROM management_sessions WHERE account_id=? AND ${matched}`).bind(account.id,...own)
    ]);
    return update.meta.changes===1 ? ok() : conflict();
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(String(error.message))) return reply(409,{code:'username_conflict',message:'Online ID is in use'});
    throw error;
  }
}
