const sqlite3=require('sqlite3');
const {createCloudStaffPush}=require('./cloudStaffPush');

async function createCloudStaffPushService({databasePath,transport,revokeTransport}) {
  if (!databasePath || databasePath===':memory:') throw new Error('Staff synchronization requires a file database');
  const db=await new Promise((resolve,reject)=>{const connection=new sqlite3.Database(databasePath,sqlite3.OPEN_READWRITE,error=>error?reject(error):resolve(connection));});
  const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(error){error?reject(error):resolve({id:this.lastID,changes:this.changes});}));
  const get=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(error,row)=>error?reject(error):resolve(row)));
  const all=(sql,args=[])=>new Promise((resolve,reject)=>db.all(sql,args,(error,rows)=>error?reject(error):resolve(rows)));
  try {
    await run('PRAGMA busy_timeout=2000');await run('PRAGMA foreign_keys=ON');
    const pusher=createCloudStaffPush({run,get,all,send:transport.pushStaff,revoke:revokeTransport.revokeStaff});await pusher.initialize();
    return {flush:pusher.flush,close:()=>new Promise(resolve=>db.close(()=>resolve()))};
  } catch(error) {await new Promise(resolve=>db.close(()=>resolve()));throw error;}
}
module.exports={createCloudStaffPushService};
