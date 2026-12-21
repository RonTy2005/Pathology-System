import {accountForRequest,readSmallJson,sameOrigin} from './management-auth.mjs';
import {RETENTION_MS} from './retention.mjs';

const LAB=/^lab_[a-f0-9]{32}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
const sha=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');

function validatePatient(p) {
  return p && typeof p==='object' && !Array.isArray(p) && Object.keys(p).every(k=>['name','phone','address','age','gender'].includes(k))
    && typeof p.name==='string' && !!p.name.trim() && p.name.length<=150
    && typeof p.phone==='string' && p.phone.length<=40 && typeof p.address==='string' && p.address.length<=300
    && (p.age===null || (Number.isInteger(p.age) && p.age>=0 && p.age<=150))
    && ['male','female','other','unknown'].includes(p.gender);
}
const responseRow=row=>({requestId:row.request_id,assigneeId:row.assignee_id,patient:JSON.parse(row.patient_json),status:row.status,
  createdAt:row.created_at,localPatientCode:row.local_patient_code,localSyncStatus:row.local_sync_status});

// Patient details stay scoped to the lab and its assigned online account.
export async function handleCollectionRequests(request,env,now=Date.now()) {
  const actor=await accountForRequest(request,env,now);if(!actor)return reply(401,{message:'Sign in required'});
  let permissions=[];try{permissions=JSON.parse(actor.permissions_json);}catch{}
  const manager=actor.role==='owner' || (['lab_admin','staff'].includes(actor.role) && Array.isArray(permissions) && permissions.includes('assign_collection_cases'));
  const assignee=['agent','associate'].includes(actor.role);
  if(!manager && !assignee)return reply(403,{message:'Collection access required'});
  const labId=actor.role==='owner'?new URL(request.url).searchParams.get('labId'):actor.lab_id;
  if(!LAB.test(labId||''))return reply(400,{message:'Select a lab'});
  if(request.method==='GET') {
    const requestId=new URL(request.url).searchParams.get('requestId');
    if(requestId!==null) {
      if(!UUID.test(requestId))return reply(400,{message:'Invalid collection request'});
      const row=await env.DB.prepare(`SELECT request_id,assignee_id,patient_json,status,created_at,local_patient_code,local_sync_status FROM management_collection_requests
        WHERE request_id=? AND lab_id=? AND expires_at>? ${assignee?'AND assignee_id=?':''}`).bind(...(assignee?[requestId,labId,now,actor.id]:[requestId,labId,now])).first();
      return row?reply(200,{request:responseRow(row)}):reply(404,{message:'Collection request not found'});
    }
    const sql=`SELECT request_id,assignee_id,patient_json,status,created_at,local_patient_code,local_sync_status FROM management_collection_requests
      WHERE lab_id=? AND expires_at>? ${assignee?'AND assignee_id=?':''} ORDER BY created_at DESC LIMIT 100`;
    const {results=[]}=await env.DB.prepare(sql).bind(...(assignee?[labId,now,actor.id]:[labId,now])).all();
    return reply(200,{requests:results.map(responseRow)});
  }
  if(!['POST','PATCH'].includes(request.method))return reply(405,{message:'Method not allowed'});
  if(!sameOrigin(request))return reply(403,{message:'Forbidden'});
  if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))return reply(415,{message:'Invalid request'});
  let input;try{input=await readSmallJson(request,4096);}catch{return reply(400,{message:'Invalid request'});}
  if(!input || typeof input!=='object' || Array.isArray(input))return reply(400,{message:'Invalid request'});
  if(request.method==='PATCH') {
    if(!assignee || Object.keys(input).some(k=>!['requestId','status'].includes(k)) || !UUID.test(input.requestId||'') || input.status!=='accepted')return reply(403,{message:'Invalid action'});
    const result=await env.DB.prepare("UPDATE management_collection_requests SET status='accepted',local_sync_status='pending' WHERE request_id=? AND lab_id=? AND assignee_id=? AND expires_at>? AND status='assigned'").bind(input.requestId,labId,actor.id,now).run();
    const row=await env.DB.prepare('SELECT request_id,assignee_id,patient_json,status,created_at,local_patient_code,local_sync_status FROM management_collection_requests WHERE request_id=? AND lab_id=? AND assignee_id=? AND expires_at>?').bind(input.requestId,labId,actor.id,now).first();
    if(!row)return reply(404,{message:'Collection request not found'});
    if(!result?.meta?.changes && row.status!=='accepted')return reply(409,{message:'Collection request cannot be accepted'});
    if(result?.meta?.changes)await env.DB.prepare("INSERT INTO management_audit(actor_id,lab_id,action,target_id) VALUES (?,?,'collection_request_accepted',?)").bind(actor.id,labId,input.requestId).run();
    return reply(200,{request:responseRow(row)});
  }
  if(!manager)return reply(403,{message:'Assignment permission required'});
  if(Object.keys(input).some(k=>!['requestId','assigneeId','patient'].includes(k)) || !UUID.test(input.requestId||'') || !Number.isSafeInteger(input.assigneeId) || input.assigneeId<1 || !validatePatient(input.patient))return reply(400,{message:'Invalid collection request'});
  const patient={name:input.patient.name.trim(),phone:input.patient.phone.trim(),address:input.patient.address.trim(),age:input.patient.age,gender:input.patient.gender};
  const fingerprint=await sha(JSON.stringify({labId,assigneeId:input.assigneeId,patient}));
  const target=await env.DB.prepare("SELECT id FROM management_accounts WHERE id=? AND lab_id=? AND active=1 AND role IN ('agent','associate')").bind(input.assigneeId,labId).first();
  if(!target)return reply(404,{message:'Collector or associate is unavailable'});
  const [inserted]=await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO management_collection_requests(request_id,lab_id,assignee_id,patient_json,request_hash,created_at,expires_at) VALUES (?,?,?,?,?,?,?)').bind(input.requestId,labId,input.assigneeId,JSON.stringify(patient),fingerprint,now,now+RETENTION_MS),
    env.DB.prepare("INSERT INTO management_audit(actor_id,lab_id,action,target_id) SELECT ?,?,'collection_request_assigned',? WHERE changes()=1").bind(actor.id,labId,input.requestId),
  ]);
  const row=await env.DB.prepare('SELECT request_id,assignee_id,patient_json,status,created_at,local_patient_code,local_sync_status,request_hash,expires_at FROM management_collection_requests WHERE request_id=? AND lab_id=?').bind(input.requestId,labId).first();
  if(!row || row.request_hash!==fingerprint)return reply(409,{message:'This request ID conflicts with another request'});
  if(row.expires_at<=now)return reply(410,{message:'Collection request has expired'});
  return reply(inserted?.meta?.changes?201:200,{request:responseRow(row)});
}

export async function cleanupCollectionRequests(env,now=Date.now()) {
  await env.DB.prepare('DELETE FROM management_collection_requests WHERE expires_at<=?').bind(now).run();
}

export async function readCollectionAssignees(request,env,now=Date.now()) {
  const actor=await accountForRequest(request,env,now);if(!actor)return reply(401,{message:'Sign in required'});
  let permissions=[];try{permissions=JSON.parse(actor.permissions_json);}catch{}
  if(actor.role!=='owner' && (!['lab_admin','staff'].includes(actor.role) || !Array.isArray(permissions) || !permissions.includes('assign_collection_cases')))return reply(403,{message:'Assignment permission required'});
  const labId=actor.role==='owner'?new URL(request.url).searchParams.get('labId'):actor.lab_id;
  if(!LAB.test(labId||''))return reply(400,{message:'Select a lab'});
  const {results=[]}=await env.DB.prepare("SELECT id,username,full_name,role FROM management_accounts WHERE lab_id=? AND active=1 AND role IN ('agent','associate') ORDER BY COALESCE(full_name,username) COLLATE NOCASE LIMIT 500").bind(labId).all();
  return reply(200,{assignees:results.map(item=>({id:item.id,name:item.full_name||item.username,username:item.username,role:item.role}))});
}

// Installation-authenticated delivery: the lab commits before it acknowledges.
export async function handleCollectionRequestSync(request,env,labId,now=Date.now()) {
  if(request.method==='GET') {
    const row=await env.DB.prepare(`SELECT r.request_id,r.assignee_id,r.patient_json,r.status,r.created_at,r.local_patient_code,a.username,a.role
      FROM management_collection_requests r JOIN management_accounts a ON a.id=r.assignee_id AND a.lab_id=r.lab_id
      WHERE r.lab_id=? AND r.local_sync_status='pending' AND r.expires_at>? ORDER BY r.created_at,r.request_id LIMIT 1`).bind(labId,now).first();
    return reply(200,{request:row?{...responseRow({...row,local_sync_status:'pending'}),assigneeUsername:row.username,assigneeRole:row.role}:null});
  }
  if(!['POST','PUT'].includes(request.method))return reply(405,{message:'Method not allowed'});
  if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))return reply(415,{message:'Invalid request'});
  let input;try{input=await readSmallJson(request,4096);}catch{return reply(400,{message:'Invalid request'});}
  if(!input || typeof input!=='object' || Array.isArray(input))return reply(400,{message:'Invalid request'});
  if(request.method==='POST') {
    if(Object.keys(input).some(k=>!['requestId','status','patientCode'].includes(k)) || !UUID.test(input.requestId||'') || !['assigned','accepted','billed'].includes(input.status) || typeof input.patientCode!=='string' || !/^[A-Za-z0-9_-]{1,80}$/.test(input.patientCode))return reply(400,{message:'Invalid acknowledgement'});
    const changed=await env.DB.prepare(`UPDATE management_collection_requests SET local_sync_status='applied',local_patient_code=? WHERE request_id=? AND lab_id=? AND status=? AND expires_at>? AND (local_patient_code IS NULL OR local_patient_code=?)`).bind(input.patientCode,input.requestId,labId,input.status,now,input.patientCode).run();
    return changed?.meta?.changes===1?reply(200,{acknowledged:true}):reply(409,{message:'Request changed or patient identity conflicts; retry'});
  }
  if(Object.keys(input).some(k=>!['requestId','assigneeUsername','patient','patientCode'].includes(k)) || !UUID.test(input.requestId||'') || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(input.assigneeUsername||'') || !/^[A-Za-z0-9_-]{1,80}$/.test(input.patientCode||'') || !validatePatient(input.patient))return reply(400,{message:'Invalid collection request'});
  const target=await env.DB.prepare("SELECT id FROM management_accounts WHERE username=? COLLATE NOCASE AND lab_id=? AND active=1 AND role IN ('agent','associate')").bind(input.assigneeUsername,labId).first();
  if(!target)return reply(404,{message:'Collector or associate is unavailable'});
  const patient={name:input.patient.name.trim(),phone:input.patient.phone.trim(),address:input.patient.address.trim(),age:input.patient.age,gender:input.patient.gender};
  const fingerprint=await sha(JSON.stringify({labId,assigneeId:target.id,patient}));
  const inserted=await env.DB.prepare(`INSERT OR IGNORE INTO management_collection_requests(request_id,lab_id,assignee_id,patient_json,request_hash,local_patient_code,local_sync_status,created_at,expires_at)
    VALUES (?,?,?,?,?,?,'applied',?,?)`).bind(input.requestId,labId,target.id,JSON.stringify(patient),fingerprint,input.patientCode,now,now+RETENTION_MS).run();
  const row=await env.DB.prepare('SELECT request_hash,local_patient_code FROM management_collection_requests WHERE request_id=? AND lab_id=?').bind(input.requestId,labId).first();
  if(!row || row.request_hash!==fingerprint || row.local_patient_code!==input.patientCode)return reply(409,{message:'Request identity conflicts'});
  return reply(inserted?.meta?.changes?201:200,{saved:true});
}

export async function readInstallationAssignees(env,labId) {
  const {results=[]}=await env.DB.prepare("SELECT username,full_name,role FROM management_accounts WHERE lab_id=? AND active=1 AND role IN ('agent','associate') ORDER BY COALESCE(full_name,username) COLLATE NOCASE LIMIT 500").bind(labId).all();
  return reply(200,{assignees:results.map(item=>({username:item.username,name:item.full_name||item.username,role:item.role}))});
}
