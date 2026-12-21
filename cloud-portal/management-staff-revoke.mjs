import { readSmallJson } from './management-auth.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HASH=/^[a-f0-9]{64}$/;
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff'}});

// Only a previously linked identity in the authenticated lab can be disabled.
// pendingHash resolves a lost push response without creating a deleted account.
export async function revokeStaffAccount(request,env,labId) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')) return reply(415,{message:'Invalid request'});
  let data;
  try {data=await readSmallJson(request);}catch{return reply(400,{message:'Invalid request'});}
  if (!data || !UUID.test(data.sourceUserKey||'') || !Number.isSafeInteger(data.baseRevision) || data.baseRevision<0
    || !(data.pendingHash===null || HASH.test(data.pendingHash||''))
    || Object.keys(data).some(key=>!['sourceUserKey','baseRevision','pendingHash'].includes(key))) return reply(400,{message:'Invalid revocation'});
  const lab=await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id=? AND active=1').bind(labId).first();
  if (!lab) return reply(403,{message:'Lab is not enabled for online access'});
  const row=await env.DB.prepare("SELECT id,active,sync_revision,sync_status,sync_hash FROM management_accounts WHERE lab_id=? AND source_user_key=? AND role IN ('staff','lab_admin')").bind(labId,data.sourceUserKey).first();
  if (!row) return reply(200,{revoked:true,revision:0});
  if (row.active===0) return reply(200,{revoked:true,revision:row.sync_revision});
  const matchesBase=row.sync_revision===data.baseRevision && row.sync_status==='applied';
  const matchesPending=data.pendingHash && row.sync_revision===data.baseRevision+1 && row.sync_hash===data.pendingHash && row.sync_status==='applied';
  // A local removal or password invalidation must fail closed even if the
  // website changed concurrently. Preserve all profile fields for review.
  const conflict = !matchesBase && !matchesPending;
  const next=row.sync_revision+1;
  await env.DB.batch([
    env.DB.prepare("UPDATE management_accounts SET active=0,sync_revision=?,sync_status='applied',sync_hash=NULL WHERE id=? AND lab_id=? AND sync_revision=? AND active=1")
      .bind(next,row.id,labId,row.sync_revision),
    env.DB.prepare('DELETE FROM management_sessions WHERE account_id=? AND EXISTS (SELECT 1 FROM management_accounts WHERE id=? AND active=0 AND sync_revision=?)')
      .bind(row.id,row.id,next),
    env.DB.prepare('INSERT INTO management_sync_audit(lab_id,source_user_key,revision) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM management_accounts WHERE id=? AND active=0 AND sync_revision=?)')
      .bind(labId,data.sourceUserKey,next,row.id,next),
  ]);
  const result=await env.DB.prepare('SELECT active,sync_revision FROM management_accounts WHERE id=? AND lab_id=?').bind(row.id,labId).first();
  if (!result || result.active!==0) return reply(409,{message:'Account has conflicting changes',code:'revision_conflict'});
  return reply(200,{revoked:true,revision:result.sync_revision,conflict});
}
