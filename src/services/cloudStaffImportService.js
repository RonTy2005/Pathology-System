const sqlite3=require('sqlite3');
const {createCloudStaffApplier}=require('./cloudStaffApply');
const {createCloudStaffPull}=require('./cloudStaffPull');

async function createCloudStaffImportService({databasePath,transport,invalidate}) {
  if (!databasePath || databasePath===':memory:') throw new Error('Staff synchronization requires a file database');
  const db=await new Promise((resolve,reject)=>{const connection=new sqlite3.Database(databasePath,sqlite3.OPEN_READWRITE,error=>error?reject(error):resolve(connection));});
  const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(error){error?reject(error):resolve({id:this.lastID,changes:this.changes});}));
  const get=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(error,row)=>error?reject(error):resolve(row)));
  const transaction=async work=>{await run('BEGIN IMMEDIATE');try{const value=await work();await run('COMMIT');return value;}catch(error){await run('ROLLBACK').catch(()=>{});throw error;}};
  try {
    await run('PRAGMA busy_timeout=2000');await run('PRAGMA foreign_keys=ON');
    const applier=createCloudStaffApplier({run,get,transaction});await applier.initialize();
    const pull=createCloudStaffPull({applier,receive:transport.receiveStaff,acknowledge:transport.acknowledgeStaff,invalidate});
    return {flush:pull.flush,close:()=>new Promise(resolve=>db.close(()=>resolve()))};
  } catch(error) {await new Promise(resolve=>db.close(()=>resolve()));throw error;}
}
module.exports={createCloudStaffImportService};
