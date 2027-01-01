const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {generateKeyPairSync,createHash}=require('node:crypto');
const sqlite3=require('sqlite3');
const {createInstallationLicense,licenseGate}=require('../src/services/installationLicense');
const {hashManagedPassword}=require('../src/services/managedPassword');

test('owner pairing, online IDs, blocking, restoration and offline expiry',async()=>{
  const {default:worker}=await import('../cloud-portal/worker.mjs');
  const origin='https://example.test';
  const db=new sqlite3.Database(':memory:'), pc=new sqlite3.Database(':memory:');
  const cloud=adapter(db), local=adapter(pc);
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const env={MANAGEMENT_ENABLED:'1',COLLECTOR_PROVISION_ENABLED:'1',REPORTS:{put:async()=>{}},LICENSE_SIGNING_KEY:privateKey.export({format:'pem',type:'pkcs8'}),DB:cloud,
    ENROLL_RATE_LIMITER:{limit:async()=>({success:true})}};
  let offline=false, now=Date.now(), loseCheck=false;
  const fetchImpl=async(url,options)=>{
    if(offline) throw Error('offline');
    const response=await worker.fetch(new Request(url,options),env);
    if(loseCheck && url.endsWith('/license')){loseCheck=false;throw Error('response lost');}
    return response;
  };
  const open=()=>createInstallationLicense({get:local.first,run:local.run,publicKey,portalUrl:origin,fetchImpl,now:()=>now});
  const token='9'.repeat(64);
  const owner=(path,method='GET',data)=>fetchImpl(origin+'/api/management/'+path,{method,headers:{origin,cookie:'__Host-labshield_session='+token,'content-type':'application/json'},body:JSON.stringify(data)});
  const login=username=>fetchImpl(origin+'/api/management/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({username,password:'test-password'})});
  const allowed=(licence,method,path='/visits')=>{
    let status=200;
    licenseGate(licence)({method,path},{status(n){status=n;return this;},json(){}},()=>{});
    return status;
  };
  try{
    await local.exec('CREATE TABLE visits(id INTEGER PRIMARY KEY,bill_no TEXT)');
    await cloud.exec(fs.readFileSync('cloud-portal/schema.sql','utf8'));
    await cloud.exec(fs.readFileSync('cloud-portal/management-schema.sql','utf8'));
    await cloud.run("INSERT INTO management_accounts(id,username,password_hash,role) VALUES (1,'owner','unused','owner')");
    await cloud.run('INSERT INTO management_sessions VALUES(?,?,?,?)',[createHash('sha256').update(token).digest('hex'),1,Date.now()+60000,Date.now()]);
    let licence=await open();
    assert.equal(allowed(licence,'GET'),423);
    await licence.enroll();
    const {labId}=licence.status();
    const dates={issuedOn:'2020-01-01',expiresOn:'2040-05-31'};
    const save=async(plan,status='active')=>assert.equal((await owner('licenses','PUT',{labId,plan,status,...dates})).status,200);
    const issue=async()=> (await (await owner('pairing','POST',{labId})).json()).code;
    assert.equal((await owner('licenses','PUT',{labId,plan:'hybrid',status:'active',...dates,displayName:'Example Lab'})).status,200);
    for (const endpoint of ['cases','collection-requests','collection-assignees','monitoring']) {
      assert.equal((await owner(endpoint+'?labId='+labId)).status,403,endpoint);
    }
    await local.run("INSERT INTO visits(bill_no) VALUES('OLD-1')");
    const old=await issue(), code=await issue();
    assert.match(code,/^[A-F0-9-]{39}$/);
    await assert.rejects(licence.refresh(old),/pairing code/);
    assert.equal((await licence.refresh(code)).status,'active');
    await assert.rejects(licence.refresh(code),/pairing code/);
    assert.equal((await owner('pairing','POST',{labId})).status,409);
    assert.equal(allowed(licence,'POST'),200);
    const {credential}=await local.first('SELECT credential FROM cloud_installation_identity');
    const setOnline=async onlineIdsEnabled=>{
      const profile = {businessName:'Example Clinic',address:'',phone:'',email:'',registrationNo:'',
        businessOpeningTime:'',businessClosingTime:'',businessLogoDataUrl:null,onlineIdsEnabled};
      const response = await fetchImpl(origin+'/internal/bill-profile/'+labId,{method:'PUT',
        headers:{authorization:'Bearer '+credential,'content-type':'application/json'},body:JSON.stringify(profile)});
      assert.equal(response.status,200);
    };
    await setOnline(true);
    assert.equal((await (await owner('labs')).json()).labs[0].display_name,'Example Lab');
    const activation=await fetchImpl(origin+'/internal/collector-provision/'+labId,{method:'POST',
      headers:{authorization:'Bearer '+credential,'content-type':'application/json'},
      body:JSON.stringify({username:'agent',fullName:'Test Collector',sourceAssociateKey:crypto.randomUUID(),passwordHash:hashManagedPassword('test-password')})});
    assert.equal(activation.status,201);
    const approve=async username=>{
      assert.equal((await login(username)).status,401);
      const {pending}=await (await owner('accounts?pending=1')).json();
      assert.equal(pending.length,1);
      assert.equal(pending[0].username,username);
      assert.equal(pending[0].lab_id,labId);
      assert.equal((await owner('accounts?labId='+labId,'PATCH',{action:'activate',accountId:pending[0].id,expectedRevision:pending[0].sync_revision})).status,200);
      assert.deepEqual((await (await owner('accounts?pending=1')).json()).pending,[]);
    };
    await approve('agent');
    assert.equal((await login('agent')).status,200);
    for (const role of ['associate','lab_admin']) {
      const account = await owner('accounts?labId='+labId,'POST',{username:role,role,password:'test-password',permissions:['view_reports']});
      assert.equal(account.status,201);
      await approve(role);
      assert.equal((await login(role)).status,200,role);
    }
    const admins=await (await owner('accounts?labId='+labId+'&adminsOnly=1')).json();
    assert.deepEqual(admins.accounts.map(account=>account.role),['lab_admin']);
    await setOnline(false);
    assert.equal((await login('agent')).status,401);
    assert.equal((await cloud.first('SELECT COUNT(*) AS n FROM management_sessions WHERE account_id<>1')).n,0);
    await setOnline(true);
    assert.equal((await login('agent')).status,200);
    await save('hybrid','blocked');
    assert.equal((await login('agent')).status,401);
    assert.equal((await cloud.first('SELECT COUNT(*) AS n FROM management_sessions WHERE account_id<>1')).n,0);
    assert.equal((await licence.refresh()).status,'blocked');
    offline=true;
    licence=await open();
    assert.equal(allowed(licence,'GET'),423);
    offline=false;
    await save('basic');
    assert.equal((await licence.refresh()).plan,'basic');
    assert.equal(allowed(licence,'POST','/collection-requests'),403);
    assert.equal((await login('agent')).status,401);
    await save('growth');
    assert.equal((await licence.refresh()).online,true);
    assert.equal((await login('agent')).status,200);
    offline=true;
    offline=false;
    const usage=async()=> (await owner('payments?labId='+labId)).json();
    const metered=async()=>owner('licenses','PUT',{labId,plan:'forever_free',issuedOn:'2020-01-01',expiresOn:null,status:'active'});
    assert.equal((await metered()).status,200);
    const state=await licence.refresh();
    assert.equal(state.plan,'forever_free');
    assert.equal(state.expiresOn,null);
    assert.equal(state.online,true);
    assert.equal(state.daysRemaining,30);
    // Test reissuing a new licence ID and resetting pairing for a replacement PC.
    const reissued=await (await owner('licenses','PUT',{labId,plan:'growth',issuedOn:'2020-01-01',expiresOn:'2040-05-31',status:'active',reissue:true,note:'Renewal test'})).json();
    assert.equal(reissued.event,'license_reissued');
    const resetCode=await (await owner('pairing','POST',{labId,reset:true})).json();
    assert.match(resetCode.code,/^[A-F0-9-]{39}$/);
    assert.equal(resetCode.reset,true);
    // Checking before entering the new code must clear the local grant and lock the app.
    await assert.rejects(licence.refresh(),/pairing code/);
    assert.equal(licence.status().status,'unpaired');
    assert.equal(allowed(licence,'GET'),423);
    assert.equal((await licence.refresh(resetCode.code)).plan,'growth');
    const hist=await (await owner('license-history?labId='+labId)).json();
    assert.ok(hist.history.some(h=>h.event==='license_reissued' && h.note==='Renewal test'));
    assert.ok(hist.history.some(h=>h.event==='pairing_reset'));
    assert.equal((await metered()).status,200);
    await licence.refresh();
    assert.equal((await (await owner('labs')).json()).labs[0].expires_on,null);
    assert.equal((await usage()).usage.length,0);
    offline=true;
    await local.exec(`INSERT INTO visits(bill_no) VALUES ('REG-1'),('BILL-2'),('ONLINE-IMPORTED'),('OB-000001');
      UPDATE visits SET bill_no='EDITED' WHERE bill_no='REG-1';
      DELETE FROM visits WHERE bill_no='BILL-2';
      BEGIN; INSERT INTO visits(bill_no) VALUES ('ROLLBACK'); ROLLBACK;`);
    licence=await open();
    await local.run("INSERT INTO visits(bill_no) VALUES ('REG-3')");
    offline=false;
    loseCheck=true;
    await assert.rejects(licence.refresh(),/unavailable/);
    assert.equal((await usage()).usage[0].local_count,3);
    await licence.refresh();
    await licence.refresh();
    assert.equal((await usage()).usage[0].charge_paise,300);
    await local.run("INSERT INTO visits(bill_no) VALUES ('BILL-4')");
    await licence.refresh();
    assert.equal((await usage()).usage[0].local_count,4);
    for(const purpose of ['usage','subscription']) {
      assert.equal((await owner('payments','POST',{labId,purpose,amountPaise:200,method:'Cash',paidOn:state.today})).status,201);
    }
    assert.equal((await usage()).usagePaidPaise,200);
    assert.equal((await owner('payments','PUT',{labId,instructions:'Test instructions'})).status,200);
    await cloud.run("INSERT INTO management_usage_counts(lab_id,month,counter,registrations) VALUES (?,'2020-01','online',3)",[labId]);
    assert.equal((await licence.refresh()).status,'read_only');
    assert.equal(allowed(licence,'POST'),423);
    assert.equal(allowed(licence,'GET'),200);
    assert.equal(allowed(licence,'POST','/settings/registration-billing'),200);
    const payment={method:'UPI',paidOn:state.today,reference:'transfer01',amountPaise:500};
    await licence.submitPayment(payment);
    assert.equal(licence.status().status,'read_only');
    const cached=await licence.registrationBilling();
    assert.equal(cached.instructions,'Test instructions');
    assert.equal(cached.outstandingPaise,500);
    const review=(id,status)=>owner('payments','PATCH',{labId,id,status});
    assert.equal((await review(cached.transfers[0].id,'rejected')).status,200);
    await licence.submitPayment({...payment,method:'Bank transfer',reference:'transfer02'});
    const transfer=(await usage()).transfers[0];
    assert.equal((await review(transfer.id,'confirmed')).status,200);
    assert.equal((await review(transfer.id,'confirmed')).status,409);
    assert.equal((await usage()).usagePaidPaise,700);
    assert.equal((await licence.refresh()).status,'active');
    offline=true;
    const clock=now;
    now=Date.parse(state.checkBy+'T12:00:00Z');
    assert.equal(licence.status().status,'active');
    now+=7*86400000;
    assert.equal(licence.status().status,'grace');
    now+=86400000;
    assert.equal(licence.status().status,'read_only');
    assert.equal(allowed(licence,'POST'),423);
    now=clock;
    offline=false;
    await local.run("INSERT INTO visits(bill_no) VALUES ('REG-5')");
    await save('growth');
    await licence.refresh();
    await local.run("INSERT INTO visits(bill_no) VALUES ('REG-FIXED-PLAN')");
    await licence.refresh();
    assert.equal((await usage()).usage[0].local_count,5);
    offline=true;
    now=Date.parse('2040-05-31T12:00:00Z');
    licence=await open();
    await assert.rejects(licence.refresh(),/unavailable/);
    assert.equal(licence.status().status,'active');
    now+=7*86400000;
    assert.equal(licence.status().status,'grace');
    now+=86400000;
    assert.equal(licence.status().status,'read_only');
    assert.equal(allowed(licence,'PATCH'),423);
    assert.equal(allowed(licence,'GET'),200);
    await local.run("UPDATE installation_license SET token='bad'");
    assert.equal((await open()).status().status,'unpaired');
  } finally {
    await Promise.all([db,pc].map(c=>new Promise(resolve=>c.close(resolve))));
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

test('February payment window and oldest charges first',async()=>{
  const {statement}=await import('../cloud-portal/registration-billing.mjs');
  const rows=['2024-01','2024-02'].map(month=>({month,local_count:2,online_count:1,charge_paise:300}));
  assert.equal(statement(rows,100,'2024-02-29').overduePaise,0);
  assert.equal(statement(rows,100,'2024-03-01').overduePaise,200);
  assert.equal(statement(rows,300,'2024-03-01').dueBy,'2024-03-31');
});
