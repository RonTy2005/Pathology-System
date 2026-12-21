import { accountForRequest, hashManagementPassword, readSmallJson, sameOrigin } from './management-auth.mjs';

const USERNAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/;
const LAB_ID = /^lab_[a-f0-9]{32}$/;
const PERMISSIONS = new Set(['manage_patients','manage_billing','collect_due_payments','delete_patients','view_reports',
  'download_reports','share_whatsapp_pdf','enter_blood_results','enter_results','finalize_reports','print_reports',
  'manage_users','manage_tests','manage_doctors','manage_associates','manage_id_cards','assign_collection_cases']);
const AGENT_PERMISSIONS = new Set(['manage_patients', 'manage_billing', 'collect_due_payments', 'view_reports']);
const ASSOCIATE_PERMISSIONS = new Set(['manage_patients','manage_billing','view_reports']);
const LOCAL_ROLES = new Set(['na','receptionist','blood_sample_technician','diagnostic_technician']);
const MODALITIES = new Set(['usg','ct','mri','xray','ncv','pft','cardiology','uroflowmetry','eeg','endoscopy','other']);
const CONTROL_KEYS = ['multiple_report_print','multiple_report_edit','multiple_bill_print','add_doctor','add_associate','edit_patient_details'];
const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');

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
    const { results = [] } = await env.DB.prepare(`SELECT id, username, role, active, created_at, sync_status, sync_revision, local_role, full_name,
      permissions_json,access_controls_json,modalities_json FROM management_accounts
      WHERE lab_id = ? ORDER BY username COLLATE NOCASE LIMIT 500`).bind(labId).all();
    return reply(200, { accounts: results.map(({permissions_json,access_controls_json,modalities_json,...account}) => {
      try { return {...account,permissions:JSON.parse(permissions_json),accessControls:JSON.parse(access_controls_json),modalities:JSON.parse(modalities_json)}; }
      catch { return {...account,permissions:[],accessControls:{},modalities:[]}; }
    }) });
  }
  if (!['POST','PATCH'].includes(request.method)) return reply(405, { message: 'Method not allowed' });
  if (!sameOrigin(request)) return reply(403, { message: 'Forbidden' });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { message: 'Invalid request' });
  let data;
  try { data = await readSmallJson(request, 4096); } catch { return reply(400, { message: 'Invalid request' }); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return reply(400, { message: 'Invalid account details' });
  if (request.method === 'PATCH') return updateAccount(data,actor,actorPermissions,labId,env);
  const username = typeof data.username === 'string' ? data.username.trim() : '';
  const role = data.role;
  if (role === 'staff' && env.STAFF_SYNC_ENABLED !== '1') return reply(400, { message:'Staff accounts are managed in the lab application.' });
  const fullName = typeof data.fullName === 'string' ? data.fullName.trim() : username;
  const onlineOnlyAdmin = role === 'lab_admin' && env.STAFF_SYNC_ENABLED !== '1';
  const localRole = role === 'lab_admin' ? (onlineOnlyAdmin ? null : 'admin') : role === 'staff' ? (data.localRole || 'na') : null;
  const suppliedControls = data.accessControls === undefined ? {} : data.accessControls;
  const controls = Object.fromEntries(CONTROL_KEYS.map(key => [key, suppliedControls?.[key] === true]));
  let actorControls = {};
  try { actorControls = JSON.parse(actor.access_controls_json || '{}'); } catch { /* Fail closed. */ }
  const modalities = Array.isArray(data.modalities) ? data.modalities : [];
  if (!USERNAME.test(username) || !['staff','agent','associate','lab_admin'].includes(role) || (role === 'lab_admin' && actor.role !== 'owner')
    || !fullName || fullName.length > 150 || (role === 'staff' && !LOCAL_ROLES.has(localRole))
    || (actor.role === 'staff' && role === 'staff' && ![actor.local_role,'na'].includes(localRole))
    || !suppliedControls || typeof suppliedControls !== 'object' || Array.isArray(suppliedControls)
    || Object.keys(suppliedControls).some(key => !CONTROL_KEYS.includes(key) || typeof suppliedControls[key] !== 'boolean')
    || (actor.role !== 'owner' && CONTROL_KEYS.some(key => controls[key] && actorControls[key] !== true))
    || (['agent','associate'].includes(role) && CONTROL_KEYS.some(key => controls[key]))
    || (data.modalities !== undefined && !Array.isArray(data.modalities))
    || modalities.some(key => !MODALITIES.has(key)) || new Set(modalities).size !== modalities.length
    || (localRole === 'diagnostic_technician' ? modalities.length === 0 : modalities.length !== 0)
    || typeof data.password !== 'string' || data.password.length < 4 || data.password.length > 128
    || !Array.isArray(data.permissions) || data.permissions.some(value => !PERMISSIONS.has(value) || (actor.role !== 'owner' && !actorPermissions.includes(value)))
    || (!data.permissions.includes('view_reports') && (data.permissions.includes('download_reports') || data.permissions.includes('share_whatsapp_pdf')))
    || (role === 'agent' && data.permissions.some(value => !AGENT_PERMISSIONS.has(value)))
    || (role === 'associate' && data.permissions.some(value => !ASSOCIATE_PERMISSIONS.has(value)))) return reply(400, { message: 'Invalid account details' });
  const lab = await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id = ? AND active = 1').bind(labId).first();
  if (!lab) return reply(404, { message: 'Lab not found' });
  const passwordHash = await hashManagementPassword(data.password);
  const orderedControls = Object.fromEntries([...CONTROL_KEYS].sort().map(key => [key,controls[key]]));
  const orderedModalities = [...MODALITIES].filter(key => modalities.includes(key));
  const sortedPermissions = [...new Set(data.permissions)].sort();
  const syncHash = ['agent','associate'].includes(role) ? null : await digest(JSON.stringify({username,passwordHash,role:localRole,fullName,
    permissions:sortedPermissions,accessControls:orderedControls,modalities:orderedModalities,active:true}));
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO management_accounts(username,password_hash,role,lab_id,permissions_json,source_user_key,local_role,full_name,access_controls_json,modalities_json,sync_hash,sync_status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(username, passwordHash, role, labId, JSON.stringify(sortedPermissions),
          ['agent','associate'].includes(role) || onlineOnlyAdmin ? null : crypto.randomUUID(),localRole,fullName,JSON.stringify(orderedControls),JSON.stringify(orderedModalities),syncHash,['agent','associate'].includes(role) || onlineOnlyAdmin ? 'applied' : 'pending'),
      env.DB.prepare("INSERT INTO management_audit(actor_id, lab_id, action, target_id) VALUES (?, ?, 'account_created', ?)")
        .bind(actor.id, labId, username),
    ]);
  } catch (error) {
    if (/UNIQUE constraint failed: management_accounts\.username/i.test(String(error.message))) return reply(409, { message: 'Username is already in use' });
    throw error;
  }
  return reply(201, { created: true });
}

async function updateAccount(data,actor,actorPermissions,labId,env) {
  if (!Number.isSafeInteger(data.accountId) || data.accountId<1 || !Number.isSafeInteger(data.expectedRevision) || data.expectedRevision<1) return reply(400,{message:'Invalid account details'});
  const current=await env.DB.prepare(`SELECT id,username,password_hash,role,source_user_key,local_role,full_name,permissions_json,access_controls_json,modalities_json,active,sync_revision
    FROM management_accounts WHERE id=? AND lab_id=?`).bind(data.accountId,labId).first();
  if (!current) return reply(404,{message:'Account not found'});
  if (current.role==='staff' && env.STAFF_SYNC_ENABLED !== '1') return reply(403,{message:'Staff accounts are managed in the lab application.'});
  if (current.role==='lab_admin' && actor.role!=='owner') return reply(403,{message:'Only the platform owner can manage this administrator'});
  if (current.sync_revision!==data.expectedRevision) return reply(409,{message:'Account changed. Refresh before editing.'});
  const username=typeof data.username==='string'?data.username.trim():current.username;
  const fullName=typeof data.fullName==='string'?data.fullName.trim():current.full_name;
  const localRole=current.role==='lab_admin'?(current.source_user_key ? 'admin' : null):current.role==='staff'?(data.localRole || current.local_role || 'na'):null;
  const permissions=Array.isArray(data.permissions)?data.permissions:null;
  const suppliedControls=data.accessControls;
  const modalities=data.modalities;
  let actorControls={};try{actorControls=JSON.parse(actor.access_controls_json||'{}');}catch{/* Fail closed. */}
  let currentPermissions=[],currentControls={};
  try {currentPermissions=JSON.parse(current.permissions_json);currentControls=JSON.parse(current.access_controls_json);} catch {return reply(409,{message:'Account permissions require review'});}
  if (actor.role!=='owner' && (!Array.isArray(currentPermissions) || currentPermissions.some(value=>!actorPermissions.includes(value))
    || CONTROL_KEYS.some(key=>currentControls?.[key]===true && actorControls[key]!==true))) return reply(403,{message:'Cannot manage an account with access you do not have'});
  if (!USERNAME.test(username || '') || !fullName || fullName.length>150 || (current.role==='staff'&&!LOCAL_ROLES.has(localRole))
    || (actor.role==='staff' && current.role==='staff' && (![actor.local_role,'na'].includes(current.local_role) || ![actor.local_role,'na'].includes(localRole)))
    || typeof data.active!=='boolean' || !permissions || permissions.some(value=>!PERMISSIONS.has(value)||(actor.role!=='owner'&&!actorPermissions.includes(value)))
    || (!permissions.includes('view_reports') && (permissions.includes('download_reports') || permissions.includes('share_whatsapp_pdf')))
    || (current.role==='agent'&&permissions.some(value=>!AGENT_PERMISSIONS.has(value)))
    || (current.role==='associate'&&permissions.some(value=>!ASSOCIATE_PERMISSIONS.has(value)))
    || !suppliedControls || typeof suppliedControls!=='object' || Array.isArray(suppliedControls)
    || Object.keys(suppliedControls).some(key=>!CONTROL_KEYS.includes(key)||typeof suppliedControls[key]!=='boolean')
    || (actor.role!=='owner'&&CONTROL_KEYS.some(key=>suppliedControls[key]===true&&actorControls[key]!==true))
    || (['agent','associate'].includes(current.role)&&CONTROL_KEYS.some(key=>suppliedControls[key]===true))
    || !Array.isArray(modalities) || modalities.some(key=>!MODALITIES.has(key)) || new Set(modalities).size!==modalities.length
    || (localRole==='diagnostic_technician'?modalities.length===0:modalities.length!==0)
    || (data.password!==undefined && (typeof data.password!=='string' || data.password.length<4 || data.password.length>128))) return reply(400,{message:'Invalid account details'});
  const passwordHash=data.password===undefined?current.password_hash:await hashManagementPassword(data.password);
  const sortedPermissions=[...new Set(permissions)].sort();
  const controls=Object.fromEntries([...CONTROL_KEYS].sort().map(key=>[key,suppliedControls[key]===true]));
  const orderedModalities=[...MODALITIES].filter(key=>modalities.includes(key));
  const syncHash=await digest(JSON.stringify({username,passwordHash,role:localRole,fullName,permissions:sortedPermissions,accessControls:controls,modalities:orderedModalities,active:data.active}));
  const next=data.expectedRevision+1;
  try {
    await env.DB.batch([
      env.DB.prepare(`UPDATE management_accounts SET username=?,password_hash=?,local_role=?,full_name=?,permissions_json=?,access_controls_json=?,modalities_json=?,active=?,sync_revision=?,sync_status=?,sync_hash=?
        WHERE id=? AND lab_id=? AND sync_revision=?`).bind(username,passwordHash,localRole,fullName,JSON.stringify(sortedPermissions),JSON.stringify(controls),JSON.stringify(orderedModalities),data.active?1:0,next,current.source_user_key?'pending':'applied',syncHash,data.accountId,labId,data.expectedRevision),
      env.DB.prepare('DELETE FROM management_sessions WHERE account_id=? AND EXISTS (SELECT 1 FROM management_accounts WHERE id=? AND sync_revision=? AND sync_hash=?)').bind(data.accountId,data.accountId,next,syncHash),
      env.DB.prepare("INSERT INTO management_audit(actor_id,lab_id,action,target_id) SELECT ?,?,'account_updated',? WHERE EXISTS (SELECT 1 FROM management_accounts WHERE id=? AND sync_revision=? AND sync_hash=?)")
        .bind(actor.id,labId,String(data.accountId),data.accountId,next,syncHash),
    ]);
  } catch(error) {if (/UNIQUE constraint failed: management_accounts\.username/i.test(String(error.message))) return reply(409,{message:'Username is already in use'});throw error;}
  const updated=await env.DB.prepare('SELECT sync_revision,sync_hash FROM management_accounts WHERE id=? AND lab_id=?').bind(data.accountId,labId).first();
  if (!updated || updated.sync_revision!==next || updated.sync_hash!==syncHash) return reply(409,{message:'Account changed. Refresh before editing.'});
  return reply(200,{updated:true,revision:next});
}
