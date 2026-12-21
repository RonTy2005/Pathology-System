import { readSmallJson } from './management-auth.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff'}});

// The Worker authenticates the installation for labId before calling this.
// Password hashes are returned only over the authenticated server channel.
export async function handleStaffOutbox(request,env,labId) {
  if (request.method==='GET') {
    const row=await env.DB.prepare(`SELECT a.source_user_key,a.sync_revision,a.username,a.password_hash,a.local_role,a.full_name,
      a.permissions_json,a.access_controls_json,a.modalities_json,a.active FROM management_accounts a
      JOIN management_labs l ON l.lab_id=a.lab_id AND l.active=1
      WHERE a.lab_id=? AND a.role IN ('staff','lab_admin') AND a.source_user_key IS NOT NULL
        AND a.local_role IS NOT NULL AND a.sync_status='pending' ORDER BY a.id LIMIT 1`).bind(labId).first();
    if (!row) return reply(200,{account:null});
    let permissions,accessControls,modalities;
    try { permissions=JSON.parse(row.permissions_json);accessControls=JSON.parse(row.access_controls_json);modalities=JSON.parse(row.modalities_json); }
    catch { return reply(503,{message:'An account requires administrator review'}); }
    return reply(200,{account:{sourceUserKey:row.source_user_key,revision:row.sync_revision,username:row.username,passwordHash:row.password_hash,
      role:row.local_role,fullName:row.full_name,permissions,accessControls,modalities,active:row.active===1}});
  }
  if (request.method!=='POST') return reply(405,{message:'Method not allowed'});
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')) return reply(415,{message:'Invalid request'});
  let data;
  try {data=await readSmallJson(request);}catch{return reply(400,{message:'Invalid request'});}
  if (!data || !UUID.test(data.sourceUserKey||'') || !Number.isSafeInteger(data.revision) || data.revision<1
    || Object.keys(data).some(key=>!['sourceUserKey','revision'].includes(key))) return reply(400,{message:'Invalid acknowledgement'});
  const row=await env.DB.prepare("SELECT sync_revision,sync_status FROM management_accounts WHERE lab_id=? AND source_user_key=? AND role IN ('staff','lab_admin')")
    .bind(labId,data.sourceUserKey).first();
  if (!row) return reply(404,{message:'Account not found'});
  if (row.sync_revision!==data.revision) return reply(409,{message:'Account changed before acknowledgement'});
  await env.DB.prepare("UPDATE management_accounts SET sync_status='applied' WHERE lab_id=? AND source_user_key=? AND sync_revision=?")
    .bind(labId,data.sourceUserKey,data.revision).run();
  return reply(200,{acknowledged:true});
}
