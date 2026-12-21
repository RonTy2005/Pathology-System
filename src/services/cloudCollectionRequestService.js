const sqlite3=require('sqlite3');
const {createCloudCollectionRequests}=require('./cloudCollectionRequests');
const {buildDateStamp,pad}=require('../utils/id');

async function createCloudCollectionRequestService({databasePath,transport,rosterTransport}) {
  if(!databasePath || databasePath===':memory:')throw new Error('Collection sync requires a file database');
  const db=await new Promise((resolve,reject)=>{const c=new sqlite3.Database(databasePath,sqlite3.OPEN_READWRITE,error=>error?reject(error):resolve(c));});
  const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(error){error?reject(error):resolve({id:this.lastID,changes:this.changes});}));
  const get=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(error,row)=>error?reject(error):resolve(row)));
  const all=(sql,args=[])=>new Promise((resolve,reject)=>db.all(sql,args,(error,rows)=>error?reject(error):resolve(rows)));
  const transaction=async work=>{await run('BEGIN IMMEDIATE');try{const value=await work();await run('COMMIT');return value;}catch(error){await run('ROLLBACK').catch(()=>{});throw error;}};
  try {
    await run('PRAGMA busy_timeout=2000');await run('PRAGMA foreign_keys=ON');
    const nextPatientCode=async()=>{
      const stamp=buildDateStamp(new Date());
      const rows=await all('SELECT patient_code AS value FROM patients WHERE patient_code LIKE ? OR patient_code LIKE ?',[`${stamp}-%`,`PAT-${stamp}-%`]);
      const highest=rows.reduce((max,row)=>{const match=String(row.value||'').match(new RegExp(`^(?:PAT-)?${stamp}-(\\d+)$`));return match?Math.max(max,Number(match[1])):max;},0);
      return `${stamp}-${pad(highest+1)}`;
    };
    const logAction=async({action,entityType,entityId,meta})=>run('INSERT INTO logs(user_id,action,entity_type,entity_id,meta,created_at) VALUES (NULL,?,?,?,?,CURRENT_TIMESTAMP)',[action,entityType,String(entityId),JSON.stringify(meta)]);
    const sync=createCloudCollectionRequests({run,get,all,transaction,nextPatientCode,logAction,readAssignees:rosterTransport.readCollectionAssignees,
      transport:{push:transport.pushCollectionRequest,receive:transport.receiveCollectionRequest,acknowledge:transport.acknowledgeCollectionRequest}});
    return {flush:sync.flush,close:()=>new Promise(resolve=>db.close(()=>resolve()))};
  } catch(error){await new Promise(resolve=>db.close(()=>resolve()));throw error;}
}
module.exports={createCloudCollectionRequestService};
