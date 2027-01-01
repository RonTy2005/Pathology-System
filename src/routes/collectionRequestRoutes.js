const express=require('express');
const PatientAge=require('../../frontend/scripts/patient-age');
const {all,get,run,transaction}=require('../db/helpers');
const {nextDailyPatientCode}=require('../db/sequences');
const {allowPermissions}=require('../middleware/auth');
const {PERMISSIONS}=require('../config/constants');
const {logAction}=require('../services/logService');

const collectionRequestRouter=express.Router();
collectionRequestRouter.use(allowPermissions(PERMISSIONS.ASSIGN_COLLECTION_CASES));
// The portal can refresh this roster even after a local deactivation.
const availableAssignees = `SELECT username,name,role FROM online_collection_assignees r
  WHERE NOT EXISTS (SELECT 1 FROM retired_online_links t WHERE t.pending_username=r.username AND t.role=r.role)
    AND NOT EXISTS (SELECT 1 FROM associates a
    LEFT JOIN staff_collector_links s ON s.associate_id=a.id
    LEFT JOIN online_associate_links o ON o.associate_id=a.id
    WHERE a.active=0 AND ((r.role='agent' AND r.username=s.collector_username)
      OR (r.role='associate' AND r.username=o.online_username)))`;
collectionRequestRouter.get('/assignees',async(_req,res,next)=>{try{res.json({assignees:await all(availableAssignees+' ORDER BY name COLLATE NOCASE')});}catch(error){next(error);}});
collectionRequestRouter.get('/:id',async(req,res,next)=>{try{
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(req.params.id))return res.status(400).json({message:'Invalid request ID.'});
  const row=await get('SELECT c.request_id,c.sync_status,p.patient_code FROM collection_requests c JOIN patients p ON p.id=c.patient_id WHERE c.request_id=? AND c.created_by=?',[req.params.id,req.user.id]);
  return row?res.json({found:true,requestId:row.request_id,patientCode:row.patient_code,syncStatus:row.sync_status}):res.json({found:false});
}catch(error){next(error);}});
collectionRequestRouter.get('/',async(_req,res,next)=>{try{res.json({requests:await all(`SELECT c.request_id,c.assignee_username,c.assignee_role,c.status,c.sync_status,c.created_at,p.patient_code,p.name
  FROM collection_requests c JOIN patients p ON p.id=c.patient_id ORDER BY c.created_at DESC LIMIT 100`)});}catch(error){next(error);}});
collectionRequestRouter.post('/',async(req,res,next)=>{
  try {
    const p=req.body?.patient, username=req.body?.assigneeUsername,requestId=req.body?.requestId;
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId||'') || !p || typeof p!=='object' || Array.isArray(p) || typeof p.name!=='string' || !p.name.trim() || p.name.length>150 || typeof p.phone!=='string' || p.phone.length>40 || typeof p.address!=='string' || p.address.length>300 || !PatientAge.validOnline(p.age) || !['male','female','other','unknown'].includes(p.gender) || typeof username!=='string')return res.status(400).json({message:'Enter valid patient and collection details.'});
    const target=await get(availableAssignees+' AND r.username=? COLLATE NOCASE',[username]);
    if(!target)return res.status(400).json({message:'Select an available online collector or associate.'});
    const patient={name:p.name.trim(),phone:p.phone.trim(),address:p.address.trim(),age:PatientAge.parse(p.age),gender:p.gender};
    const result=await transaction(async()=>{
      const existing=await get('SELECT c.patient_json,c.assignee_username,c.created_by,c.sync_status,p.patient_code FROM collection_requests c JOIN patients p ON p.id=c.patient_id WHERE c.request_id=?',[requestId]);
      if(existing) {
        if(existing.created_by!==req.user.id || existing.assignee_username.toLowerCase()!==target.username.toLowerCase() || existing.patient_json!==JSON.stringify(patient)){const error=new Error('This request conflicts with a previous registration.');error.statusCode=409;throw error;}
        return {requestId,patientCode:existing.patient_code,syncStatus:existing.sync_status,replayed:true};
      }
      const code=await nextDailyPatientCode(),created=await run('INSERT INTO patients(patient_code,name,age,gender,phone,created_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)',[code,patient.name,patient.age,patient.gender,patient.phone||null]);
      const now=Date.now();
      await run("INSERT INTO collection_requests(request_id,patient_id,patient_json,assignee_username,assignee_role,status,sync_status,created_at,created_by) VALUES (?,?,?,?,?,'assigned','pending',?,?)",[requestId,created.id,JSON.stringify(patient),target.username,target.role,now,req.user.id]);
      await logAction({userId:req.user.id,action:'collection_request_assigned',entityType:'patient',entityId:created.id,meta:{requestId,assigneeUsername:target.username}});
      return {requestId,patientCode:code,syncStatus:'pending'};
    });
    require('../services/cloudSyncRuntime').getCloudSyncService()?.retryCollectionRequests?.().catch(()=>{});
    res.status(result.replayed?200:201).json(result);
  }catch(error){next(error);}
});
module.exports={collectionRequestRouter};
