const PatientAge = require('../../frontend/scripts/patient-age');

// Collection requests are unbilled. Stable request IDs and committed inbox
// records make retries safe even when a connection drops after a response.
function createCloudCollectionRequests({run,get,all,transaction,transport,readAssignees,nextPatientCode,logAction}) {
  let running=false;
  async function flush() {
    if(running)return {busy:true};
    running=true;
    try {
      const roster=await readAssignees();
      if(!Array.isArray(roster?.assignees) || roster.assignees.some(a=>!a || typeof a.username!=='string' || typeof a.name!=='string' || !['agent','associate'].includes(a.role)))throw new Error('Invalid collector list');
      await transaction(async()=>{
        await run('DELETE FROM online_collection_assignees');
        for(const a of roster.assignees)await run('INSERT INTO online_collection_assignees(username,name,role) VALUES (?,?,?)',[a.username,a.name,a.role]);
      });
      for(const row of await all(`SELECT c.request_id,c.patient_json,c.assignee_username,p.patient_code FROM collection_requests c
        JOIN patients p ON p.id=c.patient_id WHERE c.sync_status='pending' ORDER BY c.created_at LIMIT 25`)) {
        await transport.push({requestId:row.request_id,assigneeUsername:row.assignee_username,patient:JSON.parse(row.patient_json),patientCode:row.patient_code});
        await run("UPDATE collection_requests SET sync_status='applied' WHERE request_id=? AND sync_status='pending'",[row.request_id]);
      }
      let applied=0;
      for(let n=0;n<25;n++) {
        const data=await transport.receive();
        if(!data || !Object.prototype.hasOwnProperty.call(data,'request'))throw new Error('Invalid collection request response');
        if(!data.request)break;
        const item=data.request;
        if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(item.requestId||'') || !['assigned','accepted','billed'].includes(item.status) || !['agent','associate'].includes(item.assigneeRole) || typeof item.assigneeUsername!=='string' || !item.patient || !PatientAge.validOnline(item.patient.age) || typeof item.patient.name!=='string')throw new Error('Invalid collection request');
        const patientCode=await transaction(async()=>{
          const existing=await get('SELECT c.patient_id,c.patient_json,p.patient_code FROM collection_requests c JOIN patients p ON p.id=c.patient_id WHERE c.request_id=?',[item.requestId]);
          if(existing) {
            if(item.localPatientCode && existing.patient_code!==item.localPatientCode)throw new Error('Collection patient identity conflict');
            if(JSON.stringify(JSON.parse(existing.patient_json))!==JSON.stringify(item.patient))throw new Error('Collection patient details conflict');
            await run('UPDATE collection_requests SET status=?,assignee_username=?,assignee_role=? WHERE request_id=?',[item.status,item.assigneeUsername,item.assigneeRole,item.requestId]);
            return existing.patient_code;
          }
          if(item.localPatientCode && !/^OP-\d{6,}$/.test(item.localPatientCode))throw new Error('Collection request refers to an unknown local patient');
          const code=item.localPatientCode || await nextPatientCode();
          const patient=await run('INSERT INTO patients(patient_code,name,age,gender,phone,created_at) VALUES (?,?,?,?,?,?)',[code,item.patient.name,item.patient.age,item.patient.gender,item.patient.phone||null,new Date(item.createdAt).toISOString()]);
          await run("INSERT INTO collection_requests(request_id,patient_id,patient_json,assignee_username,assignee_role,status,sync_status,created_at) VALUES (?,?,?,?,?,?,'applied',?)",[item.requestId,patient.id,JSON.stringify(item.patient),item.assigneeUsername,item.assigneeRole,item.status,item.createdAt]);
          await logAction({action:'online_collection_request_imported',entityType:'patient',entityId:patient.id,meta:{requestId:item.requestId}});
          return code;
        });
        await transport.acknowledge({requestId:item.requestId,status:item.status,patientCode});
        applied++;
      }
      return {applied};
    } finally {running=false;}
  }
  return {flush};
}
module.exports={createCloudCollectionRequests};
