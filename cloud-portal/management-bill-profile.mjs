import {accountForRequest,readSmallJson} from './management-auth.mjs';

const reply=(status,data)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff'}});
const key=labId=>`bill-profiles/${labId}.json`;
const fields=['businessName','address','phone','email','registrationNo','businessOpeningTime','businessClosingTime'];

// Caller verifies the installation credential. One private R2 object per lab
// holds the business details already used on that lab's local bills.
export async function putBillProfile(request,env,labId) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')) return reply(415,{message:'Invalid request'});
  let value;try {value=await readSmallJson(request,3*1024*1024);}catch{return reply(400,{message:'Invalid bill profile'});}
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(k=>![...fields,'businessLogoDataUrl','supportsOnlinePortalToken','supportsShortOnlineIds','onlineIdsEnabled'].includes(k)) || (value.supportsOnlinePortalToken !== undefined && typeof value.supportsOnlinePortalToken !== 'boolean') || (value.onlineIdsEnabled !== undefined && typeof value.onlineIdsEnabled !== 'boolean')) return reply(400,{message:'Invalid bill profile'});
  if (fields.some(k=>typeof value[k]!=='string' || value[k].length>(k==='address'?500:200)) || !value.businessName.trim()) return reply(400,{message:'Invalid bill profile'});
  const logo=value.businessLogoDataUrl;
  if (logo!==null && (typeof logo!=='string' || !/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(logo) || logo.length>2796300)) return reply(400,{message:'Invalid bill logo'});
  const lab=await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id=? AND active=1').bind(labId).first();
  if (!lab) return reply(403,{message:'Lab is not enabled'});
  // Disable before touching R2, and revoke existing sessions atomically. An
  // older client that omits the setting must never re-enable a disabled lab.
  if (value.onlineIdsEnabled===false) await env.DB.batch([
    env.DB.prepare('UPDATE management_labs SET online_ids_enabled=0 WHERE lab_id=?').bind(labId),
    env.DB.prepare('DELETE FROM management_sessions WHERE account_id IN (SELECT id FROM management_accounts WHERE lab_id=?)').bind(labId),
  ]);
  if (value.supportsShortOnlineIds!==undefined && typeof value.supportsShortOnlineIds!=='boolean')
    return reply(400,{message:'Invalid ID capability'});
  await env.DB.prepare(`INSERT INTO management_online_sequences(lab_id,enabled) VALUES (?,?)
    ON CONFLICT(lab_id) DO UPDATE SET enabled=excluded.enabled`).bind(labId,value.supportsShortOnlineIds===true?1:0).run();
  const profile=Object.fromEntries(fields.map(k=>[k,value[k]]));profile.businessLogoDataUrl=logo;profile.supportsOnlinePortalToken=value.supportsOnlinePortalToken===true;
  await env.REPORTS.put(key(labId),JSON.stringify(profile),{httpMetadata:{contentType:'application/json'}});
  // Replace only the initial installation ID. A name chosen by the owner stays intact.
  const name = value.businessName.trim();
  if (name !== 'Your Diagnostic Centre') {
    await env.DB.prepare('UPDATE management_labs SET display_name=? WHERE lab_id=? AND display_name=lab_id')
      .bind(name.slice(0,150),labId).run();
  }
  if (value.onlineIdsEnabled===true) await env.DB.prepare('UPDATE management_labs SET online_ids_enabled=1 WHERE lab_id=?').bind(labId).run();
  return reply(200,{saved:true});
}

export async function getBillProfile(request,env) {
  const actor=await accountForRequest(request,env);
  if (!actor) return reply(401,{message:'Sign in required'});
  let permissions=[];try{permissions=JSON.parse(actor.permissions_json);}catch{}
  if (!['agent','associate'].includes(actor.role) || !Array.isArray(permissions) || !permissions.includes('manage_billing')) return reply(403,{message:'Collector or associate billing access required'});
  const link=await env.DB.prepare('SELECT account_id FROM management_collector_links WHERE lab_id=? AND account_id=? AND active=1').bind(actor.lab_id,actor.id).first();
  if (!link) return reply(403,{message:'Collector is not linked to this lab'});
  const object=await env.REPORTS.get(key(actor.lab_id));
  if (!object) return reply(404,{message:'Lab bill details have not synchronized yet'});
  return reply(200,{profile:await object.json()});
}
