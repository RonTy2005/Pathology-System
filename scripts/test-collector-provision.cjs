const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const sqlite3=require('sqlite3');
const {hashManagedPassword}=require('../src/services/managedPassword');
const {createCloudSyncTransport}=require('../src/services/cloudSyncTransport');
const {createCloudCollectorProvision}=require('../src/services/cloudCollectorProvision');

async function approveCollector(cloud,env) {
  const {default:worker}=await import('../cloud-portal/worker.mjs');
  const token='1'.repeat(64);
  const origin='https://example.test';
  const owner=await cloud.run("INSERT INTO management_accounts(username,password_hash,role) VALUES('superadmin','unused','owner')");
  await cloud.run('INSERT INTO management_sessions VALUES(?,?,?,?)',[require('node:crypto').createHash('sha256').update(token).digest('hex'),owner.id,Date.now()+60000,Date.now()]);
  const headers={origin,cookie:'__Host-labshield_session='+token,'content-type':'application/json'};
  const response=await worker.fetch(new Request(origin+'/api/management/accounts?pending=1',{headers}),env);
  const {pending}=await response.json();
  assert.equal(pending.length,1);
  const item=pending[0];
  assert.equal(item.role,'agent');
  const approval=await worker.fetch(new Request(origin+'/api/management/accounts?labId='+item.lab_id,{headers,method:'PATCH',
    body:JSON.stringify({accountId:item.id,expectedRevision:item.sync_revision,action:'activate'})}),env);
  assert.equal(approval.status,200);
}

test('QR enrollment links only the authenticated installation and preserves existing website controls', async () => {
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  const db = new sqlite3.Database(':memory:');
  const cloud = adapter(db);
  const env = { DB:cloud, ENROLL_RATE_LIMITER:{limit:async()=>({success:true})} };
  const a = 'lab_' + 'a'.repeat(32), b = 'lab_' + 'b'.repeat(32);
  const keyA = '1'.repeat(64), keyB = '2'.repeat(64);
  const enroll = (id,key) => worker.fetch(new Request('https://example.test/internal/labs/'+id,{
    method:'PUT', headers:{authorization:'Bearer '+key}, body:'{}',
  }),env);
  try {
    await cloud.exec(fs.readFileSync('cloud-portal/schema.sql','utf8'));
    await cloud.exec(fs.readFileSync('cloud-portal/management-schema.sql','utf8'));
    assert.equal((await enroll(a,keyA)).status,200); // Previously enrolled QR-only server
    env.MANAGEMENT_ENABLED = '1';
    assert.equal((await enroll(a,keyB)).status,409);
    assert.equal((await cloud.first('SELECT COUNT(*) AS n FROM management_labs')).n,0);
    assert.deepEqual(await (await enroll(a,keyA)).json(),{ok:true,linked:true,active:true});
    assert.deepEqual(await (await enroll(b,keyB)).json(),{ok:true,linked:true,active:true});
    assert.equal((await cloud.first('SELECT COUNT(*) AS n FROM management_labs')).n,2);
    assert.equal((await cloud.first('SELECT COUNT(*) AS n FROM management_accounts')).n,0);
    assert.equal((await cloud.first('SELECT COUNT(*) AS n FROM management_licenses')).n,0);
    await cloud.run("UPDATE management_labs SET active=0, display_name='Owner label' WHERE lab_id=?",[a]);
    await cloud.run("INSERT INTO management_licenses(license_id,lab_id,issued_on,expires_on,status) VALUES ('trial',?,'2026-01-01','2026-02-01','blocked')",[a]);
    assert.deepEqual(await (await enroll(a,keyA)).json(),{ok:true,linked:true,active:false});
    assert.deepEqual(await cloud.first('SELECT display_name,online_ids_enabled,status FROM management_labs JOIN management_licenses USING(lab_id) WHERE lab_id=?',[a]),
      {display_name:'Owner label',online_ids_enabled:0,status:'blocked'});
    assert.equal((await cloud.first('SELECT active FROM management_labs WHERE lab_id=?',[b])).active,1);
  } finally { await new Promise(resolve=>db.close(resolve)); }
});

test('installed server links automatically and activates queued collectors without a restart', async () => {
  const connection = require('../src/db/connection');
  const { initializeDatabase } = require('../src/db/init');
  const { get, all, run, transaction } = require('../src/db/helpers');
  const { startCloudSyncService } = require('../src/services/cloudSyncService');
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  await connection.switchDatabasePath(':memory:');
  const db = new sqlite3.Database(':memory:');
  const cloud = adapter(db);
  const origin = 'https://example.test';
  const env = {
    MANAGEMENT_ENABLED:'0', COLLECTOR_PROVISION_ENABLED:'1', DB:cloud,
    ENROLL_RATE_LIMITER:{limit:async()=>({success:true})}, REPORTS:{put:async()=>{}},
  };
  let service, offline = true, profileOffline = false, checks = 0, activations = 0;
  const calls = [];
  const fetchImpl = async (url, options) => {
    const route = new URL(url).pathname.split('/')[2];
    calls.push(route);
    if (route === 'labs' && options.method === 'PUT') {
      checks++;
      if (offline) throw new Error('Offline');
    }
    if (route === 'collector-provision') activations++;
    if (route === 'bill-profile' && profileOffline) throw new Error('Lost connection');
    return worker.fetch(new Request(url,options),env);
  };
  try {
    await initializeDatabase();
    await cloud.exec('CREATE TABLE portal_labs(lab_id TEXT PRIMARY KEY,credential_hash TEXT NOT NULL)');
    await cloud.exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/management-schema.sql'),'utf8'));
    const employee = await run("INSERT INTO users(username,password,role,full_name,permissions,access_controls,active) VALUES ('employee','local','na','Test Collector','[]','{}',1)");
    await require('../src/services/staffCollectorLink').linkStaffCollector({
      get, run, userId:employee.id, actor:{permissions:['manage_users']},
      setup:{username:'online.test', passwordHash:hashManagedPassword('fixture')},
    });
    const state = async () => (await get('SELECT status FROM collector_online_requests WHERE staff_user_id=?',[employee.id])).status;
    service = await startCloudSyncService({get,all,run,transaction,portalUrl:origin,fetchImpl,buildSnapshot:async()=>null,
      discoverLabLink:true,enableManagementMonitoring:true,enableCollectorProvision:true,intervalMs:600000});
    await assert.rejects(service.flush(), /Offline/);
    await service.retryCollectorProvision();
    assert.match(service.activationMessage(),/connect/);
    assert.equal(await state(),'pending');
    offline = false;
    await service.flush();
    assert.match(service.activationMessage(),/website link is pending/);
    const previousChecks = checks;
    await service.flush();
    assert.equal(checks, previousChecks, 'ordinary QR sync should not keep polling the link');
    assert.ok(calls.every(name=>name==='labs'),'no management data sent before link confirmation');
    assert.equal((await get('SELECT enabled FROM cloud_management_settings')).enabled,0);
    await run("UPDATE business_settings SET business_name='Sample Lab',online_ids_enabled=0 WHERE id=1");
    env.MANAGEMENT_ENABLED = '1';
    await service.retryCollectorProvision();
    assert.equal((await get('SELECT enabled FROM cloud_management_settings')).enabled,1);
    assert.equal(activations,0);
    assert.match(service.activationMessage(),/Online IDs are off/);
    await service.retryBillProfile();
    assert.deepEqual(await cloud.first('SELECT lab_id,display_name,online_ids_enabled FROM management_labs'),
      {lab_id:service.labId,display_name:'Sample Lab',online_ids_enabled:0});
    await run('UPDATE business_settings SET online_ids_enabled=1 WHERE id=1');
    profileOffline = true;
    await service.retryCollectorProvision();
    assert.match(service.activationMessage(),/Online IDs setting/);
    assert.equal(activations,0);
    assert.equal(await state(),'pending');
    profileOffline = false;
    await Promise.all([service.retryCollectorProvision(),service.retryCollectorProvision()]);
    assert.equal(activations,1);
    assert.equal(await state(),'pending');
    assert.equal(service.activationMessage(),'','the installed app does not show approval notifications');
    assert.equal((await cloud.first('SELECT count(*) AS n FROM management_pending_approvals')).n,1);
    await approveCollector(cloud,env);
    await service.retryCollectorProvision();
    assert.equal(await state(),'active');
    assert.equal(service.activationMessage(),'');
    const login=await worker.fetch(new Request(origin+'/api/management/session',{method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({username:'online.test',password:'fixture'})}),env);
    assert.equal(login.status,200);
    assert.equal((await cloud.first('SELECT count(*) AS n FROM management_accounts WHERE lab_id IS NOT NULL')).n,1);
    assert.equal((await cloud.first('SELECT lab_id FROM management_accounts WHERE lab_id IS NOT NULL')).lab_id,service.labId);
  } finally {
    service?.stop();
    await connection.closeDatabase();
    await new Promise(resolve=>db.close(resolve));
  }
});

test('a fresh server links and submits approval on the first ordinary QR sync', async () => {
  const connection = require('../src/db/connection');
  const { get, all, run, transaction } = require('../src/db/helpers');
  const { startCloudSyncService } = require('../src/services/cloudSyncService');
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  await connection.switchDatabasePath(':memory:');
  const db = new sqlite3.Database(':memory:');
  const cloud = adapter(db);
  const env = {
    MANAGEMENT_ENABLED:'1', COLLECTOR_PROVISION_ENABLED:'1', DB:cloud,
    ENROLL_RATE_LIMITER:{limit:async()=>({success:true})}, REPORTS:{put:async()=>{}},
  };
  let service, enrollments = 0;
  try {
    await require('../src/db/init').initializeDatabase();
    await cloud.exec(fs.readFileSync('cloud-portal/schema.sql','utf8'));
    await cloud.exec(fs.readFileSync('cloud-portal/management-schema.sql','utf8'));
    const employee = await run("INSERT INTO users(username,password,role,full_name,permissions,access_controls,active) VALUES ('testemployee','local','na','Test Collector','[]','{}',1)");
    await require('../src/services/staffCollectorLink').linkStaffCollector({
      get, run, userId:employee.id, actor:{permissions:['manage_users']},
      setup:{username:'test.online', passwordHash:hashManagedPassword('fixture')},
    });
    const fetchImpl = (url, options) => {
      if (url.includes('/internal/labs/')) enrollments++;
      return worker.fetch(new Request(url,options),env);
    };
    service = await startCloudSyncService({get,all,run,transaction,portalUrl:'https://example.test',fetchImpl,
      buildSnapshot:async()=>null,discoverLabLink:true,enableManagementMonitoring:true,enableCollectorProvision:true,intervalMs:600000});
    await service.flush();
    const state = async () => (await get('SELECT status FROM collector_online_requests WHERE staff_user_id=?',[employee.id])).status;
    for (let i=0; i<150 && !await cloud.first('SELECT 1 FROM management_pending_approvals'); i++) await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(await state(),'pending');
    assert.equal(service.activationMessage(),'','the installed app does not show approval notifications');
    assert.equal((await cloud.first('SELECT count(*) AS n FROM management_pending_approvals')).n,1);
    assert.equal(enrollments,1);
    assert.deepEqual(await cloud.first('SELECT lab_id,online_ids_enabled FROM management_labs'),{lab_id:service.labId,online_ids_enabled:1});
    assert.equal((await cloud.first('SELECT lab_id FROM management_accounts WHERE lab_id IS NOT NULL')).lab_id,service.labId);
  } finally {
    service?.stop();
    await connection.closeDatabase();
    await new Promise(resolve=>db.close(resolve));
  }
});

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
    await local.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,full_name TEXT,active INTEGER); CREATE TABLE associates(id INTEGER PRIMARY KEY,active INTEGER); INSERT INTO associates VALUES(1,1); CREATE TABLE collector_online_requests(staff_user_id INTEGER,collector_username TEXT,source_associate_key TEXT,password_hash TEXT,status TEXT,associate_id INTEGER);");
    await local.run("INSERT INTO users VALUES (1,'staff','Fictional Collector',1)");
    await local.run("INSERT INTO collector_online_requests VALUES (1,'online.collector',?,?,'pending',1)",[key,hash]);
    const pusher=createCloudCollectorProvision({all:local.all,run:local.run,transport});
    await local.run('UPDATE associates SET active=0 WHERE id=1');
    assert.equal((await pusher.flush()).activated,0);
    await local.run('UPDATE associates SET active=1 WHERE id=1');
    await assert.rejects(pusher.flush(),/lost response/);
    assert.equal((await local.first('SELECT status FROM collector_online_requests')).status,'pending');
    assert.equal((await cloud.first("SELECT COUNT(*) AS n FROM management_accounts WHERE username='online.collector'")).n,1);
    assert.equal((await pusher.flush()).pendingApproval,1);
    await approveCollector(cloud,env);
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
