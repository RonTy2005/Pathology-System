import { readSmallJson } from './management-auth.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const USER=/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
const HASH=/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{64}$/;
const ROLES=new Set(['superadmin','admin','manager','receptionist','blood_sample_technician','diagnostic_technician','usg_technician','mri_technician','ct_technician','xray_technician','ncv_technician','pft_technician','cardiology_technician','uroflowmetry_technician','eeg_technician','endoscopy_technician','na']);
const PERMISSIONS=new Set(['manage_patients','manage_billing','collect_due_payments','delete_patients','view_reports','download_reports','share_whatsapp_pdf','enter_blood_results','enter_results','finalize_reports','print_reports','manage_users','manage_tests','manage_doctors','manage_associates','manage_id_cards','assign_collection_cases']);
const CONTROLS=['add_associate','add_doctor','edit_patient_details','multiple_bill_print','multiple_report_edit','multiple_report_print'];
const MODALITIES=['usg','ct','mri','xray','ncv','pft','cardiology','uroflowmetry','eeg','endoscopy','other'];
const LEGACY={usg_technician:'usg',ct_technician:'ct',mri_technician:'mri',xray_technician:'xray',ncv_technician:'ncv',pft_technician:'pft',cardiology_technician:'cardiology',uroflowmetry_technician:'uroflowmetry',eeg_technician:'eeg',endoscopy_technician:'endoscopy'};
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff'}});
const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');

function normalize(input) {
  if (!input || !UUID.test(input.sourceUserKey||'') || !Number.isSafeInteger(input.baseRevision) || input.baseRevision<0
    || !USER.test(input.username||'') || !HASH.test(input.passwordHash||'') || !ROLES.has(input.role)
    || typeof input.fullName!=='string' || !input.fullName.trim() || input.fullName.length>150 || typeof input.active!=='boolean'
    || !Array.isArray(input.permissions) || input.permissions.some(p=>!PERMISSIONS.has(p))
    || !input.accessControls || typeof input.accessControls!=='object' || Array.isArray(input.accessControls)
    || Object.keys(input.accessControls).sort().join(',')!==CONTROLS.join(',') || CONTROLS.some(k=>typeof input.accessControls[k]!=='boolean')
    || !Array.isArray(input.modalities) || input.modalities.some(m=>!MODALITIES.includes(m)) || new Set(input.modalities).size!==input.modalities.length
    || Object.keys(input).some(k=>!['sourceUserKey','baseRevision','username','passwordHash','role','fullName','permissions','accessControls','modalities','active'].includes(k))) throw new Error('Invalid account');
  const expected=LEGACY[input.role] ? [LEGACY[input.role]] : input.role==='diagnostic_technician' ? MODALITIES.filter(m=>input.modalities.includes(m)) : [];
  if ((input.role==='diagnostic_technician' && expected.length===0) || expected.join(',')!==input.modalities.join(',')) throw new Error('Invalid modalities');
  const permissions=[...new Set(input.permissions)].sort();
  if ((permissions.includes('download_reports') || permissions.includes('share_whatsapp_pdf')) && !permissions.includes('view_reports')) throw new Error('Invalid permissions');
  return {username:input.username,passwordHash:input.passwordHash,role:input.role,fullName:input.fullName.trim(),permissions,
    accessControls:Object.fromEntries(CONTROLS.map(k=>[k,input.accessControls[k]])),modalities:expected,active:input.active};
}

// The caller verifies this lab's installation credential. Compare-and-swap
// revisions ensure edits on either side are never silently overwritten.
export async function pushStaffAccount(request,env,labId) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')) return reply(415,{message:'Invalid request'});
  let input,desired;
  try {input=await readSmallJson(request,4096);desired=normalize(input);}catch{return reply(400,{message:'Invalid staff account'});}
  const lab=await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id=? AND active=1').bind(labId).first();
  if (!lab) return reply(403,{message:'Lab is not enabled for online access'});
  const desiredHash=await hash(JSON.stringify(desired));
  const linked=await env.DB.prepare("SELECT id,sync_revision,sync_status,sync_hash FROM management_accounts WHERE lab_id=? AND source_user_key=? AND role IN ('staff','lab_admin')").bind(labId,input.sourceUserKey).first();
  const named=await env.DB.prepare('SELECT id FROM management_accounts WHERE username=? COLLATE NOCASE').bind(desired.username).first();
  if (named && (!linked || named.id!==linked.id)) return reply(409,{message:'Username is already in use',code:'username_conflict'});
  if (linked && await env.DB.prepare('SELECT 1 FROM management_account_restrictions WHERE account_id=? UNION ALL SELECT 1 FROM management_pending_approvals WHERE account_id=?').bind(linked.id,linked.id).first()) {
    return reply(409,{message:'Online access restricted by the platform owner',code:'revision_conflict'});
  }
  if (linked && linked.sync_hash===desiredHash) return reply(200,{synced:true,revision:linked.sync_revision});
  if ((!linked && input.baseRevision!==0) || (linked && (input.baseRevision!==linked.sync_revision || linked.sync_status!=='applied'))) return reply(409,{message:'Account has conflicting changes',code:'revision_conflict'});
  const cloudRole=['superadmin','admin'].includes(desired.role)?'lab_admin':'staff';
  const values=[desired.username,desired.passwordHash,cloudRole,desired.role,desired.fullName,JSON.stringify(desired.permissions),JSON.stringify(desired.accessControls),JSON.stringify(desired.modalities),desired.active?1:0];
  const nextRevision=linked?linked.sync_revision+1:1;
  try {
    if (!linked) {
      await env.DB.batch([
        env.DB.prepare(`INSERT OR IGNORE INTO management_accounts(username,password_hash,role,local_role,full_name,permissions_json,access_controls_json,modalities_json,active,lab_id,source_user_key,sync_revision,sync_status,sync_hash)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,1,'applied',?)`).bind(...values,labId,input.sourceUserKey,desiredHash),
        env.DB.prepare(`INSERT INTO management_sync_audit(lab_id,source_user_key,revision) SELECT ?,?,1
          WHERE EXISTS (SELECT 1 FROM management_accounts WHERE lab_id=? AND source_user_key=? AND sync_revision=1 AND sync_hash=?)`)
          .bind(labId,input.sourceUserKey,labId,input.sourceUserKey,desiredHash),
      ]);
    } else {
      await env.DB.batch([
        env.DB.prepare(`UPDATE management_accounts SET username=?,password_hash=?,role=?,local_role=?,full_name=?,permissions_json=?,access_controls_json=?,modalities_json=?,active=?,sync_revision=?,sync_status='applied',sync_hash=?
          WHERE id=? AND lab_id=? AND source_user_key=? AND sync_revision=? AND sync_status='applied'`).bind(...values,nextRevision,desiredHash,linked.id,labId,input.sourceUserKey,input.baseRevision),
        env.DB.prepare('DELETE FROM management_sessions WHERE account_id=? AND EXISTS (SELECT 1 FROM management_accounts WHERE id=? AND sync_revision=? AND sync_hash=?)')
          .bind(linked.id,linked.id,nextRevision,desiredHash),
        env.DB.prepare(`INSERT INTO management_sync_audit(lab_id,source_user_key,revision) SELECT ?,?,?
          WHERE EXISTS (SELECT 1 FROM management_accounts WHERE id=? AND sync_revision=? AND sync_hash=?)`)
          .bind(labId,input.sourceUserKey,nextRevision,linked.id,nextRevision,desiredHash),
      ]);
    }
  } catch (error) {
    if (/UNIQUE constraint/i.test(String(error.message))) return reply(409,{message:'Username is already in use',code:'username_conflict'});
    throw error;
  }
  const current=await env.DB.prepare('SELECT sync_revision,sync_hash FROM management_accounts WHERE lab_id=? AND source_user_key=?').bind(labId,input.sourceUserKey).first();
  if (!current || current.sync_hash!==desiredHash || current.sync_revision!==nextRevision) return reply(409,{message:'Account has conflicting changes',code:'revision_conflict'});
  return reply(200,{synced:true,revision:nextRevision});
}
