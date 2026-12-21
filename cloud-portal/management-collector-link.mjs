import { readSmallJson } from './management-auth.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const USERNAME=/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff'}});

// The caller verifies this installation's lab credential. The online account
// must already exist in this lab; this endpoint never creates credentials.
export async function linkCollector(request,env,labId) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')) return reply(415,{message:'Invalid request'});
  let input;
  try { input=await readSmallJson(request); } catch { return reply(400,{message:'Invalid request'}); }
  if (!input || !UUID.test(input.sourceAssociateKey||'') || !USERNAME.test(input.collectorUsername||'')
    || Object.keys(input).some(key=>!['sourceAssociateKey','collectorUsername'].includes(key))) return reply(400,{message:'Invalid collector identity'});
  const account=await env.DB.prepare(`SELECT a.id FROM management_accounts a JOIN management_labs l ON l.lab_id=a.lab_id
    WHERE a.lab_id=? AND a.username=? COLLATE NOCASE AND a.role IN ('agent','associate') AND a.active=1 AND l.active=1`).bind(labId,input.collectorUsername).first();
  if (!account) return reply(404,{message:'Active collector account not found in this lab'});
  await env.DB.prepare('INSERT OR IGNORE INTO management_collector_links(lab_id,account_id,source_associate_key,active) VALUES (?,?,?,1)')
    .bind(labId,account.id,input.sourceAssociateKey.toLowerCase()).run();
  const current=await env.DB.prepare('SELECT source_associate_key,active FROM management_collector_links WHERE lab_id=? AND account_id=?').bind(labId,account.id).first();
  if (!current || current.source_associate_key !== input.sourceAssociateKey.toLowerCase() || current.active !== 1) return reply(409,{message:'Collector account or local collector is already linked'});
  return reply(200,{linked:true});
}
