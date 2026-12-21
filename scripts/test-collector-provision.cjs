const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const sqlite3=require('sqlite3');
const {hashManagedPassword}=require('../src/services/managedPassword');
const {createCloudSyncTransport}=require('../src/services/cloudSyncTransport');
const {createCloudCollectorProvision}=require('../src/services/cloudCollectorProvision');

function adapter(db) {
  const exec=sql=>new Promise((resolve,reject)=>db.exec(sql,error=>error?reject(error):resolve()));
  const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(error){error?reject(error):resolve({id:this.lastID,changes:this.changes,meta:{changes:this.changes}})}));
  const first=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(error,row)=>error?reject(error):resolve(row||null)));
  const all=(sql,args=[])=>new Promise((resolve,reject)=>db.all(sql,args,(error,rows)=>error?reject(error):resolve(rows)));
  const prepare=(sql,args=[])=>({bind:(...v)=>prepare(sql,v),first:()=>first(sql,args),run:()=>run(sql,args),all:async()=>({results:await all(sql,args)})});
  return {exec,run,first,all,prepare,batch:async statements=>{await exec('BEGIN');try{const result=[];for(const s of statements)result.push(await s.run());await exec('COMMIT');return result;}catch(error){await exec('ROLLBACK');throw error;}}};
}
test('collector provisioning is lab-scoped, retry-safe and does not send a plaintext password',async()=>{
  const {default:worker}=await import('../cloud-portal/worker.mjs');
  const cloudDb=new sqlite3.Database(':memory:'),localDb=new sqlite3.Database(':memory:');
  const cloud=adapter(cloudDb),local=adapter(localDb);
  const labA=`lab_${'a'.repeat(32)}`,labB=`lab_${'b'.repeat(32)}`,secretA='c'.repeat(64),secretB='d'.repeat(64);
  const env={MANAGEMENT_ENABLED:'1',COLLECTOR_PROVISION_ENABLED:'1',DB:cloud,LAB_CREDENTIALS:JSON.stringify({[labA]:secretA,[labB]:secretB})};
  const hash=hashManagedPassword('p@ss');
  const key='11111111-1111-4111-8111-111111111111';let lost=true;
  const fetchImpl=async(url,options)=>{assert.doesNotMatch(options.body,/p@ss/);const response=await worker.fetch(new Request(url,options),env);if(lost){lost=false;throw Error('Simulated lost response');}return response;};
  const transport=createCloudSyncTransport({endpoint:`https://example.test/internal/collector-provision/${labA}`,credential:secretA,fetchImpl});
  try {
    await cloud.exec('PRAGMA foreign_keys=ON');await cloud.exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/management-schema.sql'),'utf8'));
    await cloud.run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?),(?,?)',[labA,'Lab A',labB,'Lab B']);
    await local.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,full_name TEXT,active INTEGER); CREATE TABLE collector_online_requests(staff_user_id INTEGER,collector_username TEXT,source_associate_key TEXT,password_hash TEXT,status TEXT);");
    await local.run("INSERT INTO users VALUES (1,'staff','Fictional Collector',1)");
    await local.run("INSERT INTO collector_online_requests VALUES (1,'online.collector',?,?,'pending')",[key,hash]);
    const pusher=createCloudCollectorProvision({all:local.all,run:local.run,transport});
    await assert.rejects(pusher.flush(),/lost response/);
    assert.equal((await local.first('SELECT status FROM collector_online_requests')).status,'pending');
    assert.equal((await cloud.first("SELECT COUNT(*) AS n FROM management_accounts WHERE username='online.collector'")).n,1);
    assert.equal((await pusher.flush()).activated,1);
    assert.equal((await local.first('SELECT status FROM collector_online_requests')).status,'active');
    const login=await worker.fetch(new Request('https://example.test/api/management/session',{method:'POST',headers:{origin:'https://example.test','content-type':'application/json'},body:JSON.stringify({username:'online.collector',password:'p@ss'})}),env);
    assert.equal(login.status,200,'the collector can sign in after confirmed activation');
    const response=await worker.fetch(new Request(`https://example.test/internal/collector-provision/${labB}`,{method:'POST',headers:{authorization:`Bearer ${secretA}`,'content-type':'application/json'},body:JSON.stringify({sourceAssociateKey:key,username:'other',fullName:'Other',passwordHash:hash})}),env);
    assert.equal(response.status,403,'a lab credential cannot provision for another lab');
    const duplicate=await worker.fetch(new Request(`https://example.test/internal/collector-provision/${labB}`,{method:'POST',headers:{authorization:`Bearer ${secretB}`,'content-type':'application/json'},body:JSON.stringify({sourceAssociateKey:key,username:'ONLINE.COLLECTOR',fullName:'Other',passwordHash:hash})}),env);
    assert.equal(duplicate.status,409);assert.equal((await duplicate.json()).code,'username_conflict');
    assert.equal((await cloud.first('SELECT COUNT(*) AS n FROM management_collector_links')).n,1);
  } finally {await new Promise(resolve=>cloudDb.close(resolve));await new Promise(resolve=>localDb.close(resolve));}
});
