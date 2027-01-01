const {test}=require('node:test');
const assert=require('node:assert/strict');
const sqlite3=require('sqlite3');
const fs=require('node:fs');
const {createHash}=require('node:crypto');

test('bill profiles accept only the authenticated lab and are visible only to its linked collector',async()=>{
  const {default:worker}=await import('../cloud-portal/worker.mjs');const db=new sqlite3.Database(':memory:');
  const exec=sql=>new Promise((resolve,reject)=>db.exec(sql,e=>e?reject(e):resolve()));
  const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(e){e?reject(e):resolve({meta:{changes:this.changes}})}));
  const first=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(e,row)=>e?reject(e):resolve(row||null)));
  const prepare=(sql,args=[])=>({bind:(...values)=>prepare(sql,values),first:()=>first(sql,args),run:()=>run(sql,args)});
  const data=new Map(),REPORTS={put:async(k,v)=>data.set(k,v),get:async k=>data.has(k)?{json:async()=>JSON.parse(data.get(k))}:null};
  const DB={prepare,batch:async statements=>{await exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());await exec('COMMIT');return results;}catch(error){await exec('ROLLBACK');throw error;}}};
  const env={MANAGEMENT_ENABLED:'1',DB,REPORTS};const labA='lab_'+'a'.repeat(32),labB='lab_'+'b'.repeat(32),credential='c'.repeat(64),token='1'.repeat(64);
  const sha=x=>createHash('sha256').update(x).digest('hex');
  const upload=(lab,value,auth=credential)=>worker.fetch(new Request(`https://example.test/internal/bill-profile/${lab}`,{method:'PUT',headers:{authorization:`Bearer ${auth}`,'content-type':'application/json'},body:JSON.stringify(value)}),env);
  const read=()=>worker.fetch(new Request('https://example.test/api/management/bill-profile',{headers:{cookie:`__Host-labshield_session=${token}`}}),env);
  try{
    await exec(fs.readFileSync('cloud-portal/schema.sql','utf8'));await exec(fs.readFileSync('cloud-portal/management-schema.sql','utf8'));
    await run('INSERT INTO portal_labs(lab_id,credential_hash) VALUES (?,?),(?,?)',[labA,sha(credential),labB,sha('d'.repeat(64))]);
    await run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?),(?,?)',[labA,'A',labB,'B']);
    await run("INSERT INTO management_accounts(id,username,password_hash,role,lab_id,permissions_json) VALUES (1,'collector','unused','agent',?,'[\"manage_billing\"]')",[labA]);
    await run('INSERT INTO management_sessions VALUES (?,?,?,?)',[sha(token),1,Date.now()+60000,Date.now()]);
    await run('INSERT INTO management_collector_links VALUES (?,?,?,1)',[labA,1,'collector-a']);
    const profile={businessName:'Lab A',address:'Address A',phone:'123',email:'',registrationNo:'',businessOpeningTime:'',businessClosingTime:'',businessLogoDataUrl:'data:image/png;base64,YWJj',supportsOnlinePortalToken:true};
    assert.equal((await upload(labB,profile)).status,403);
    assert.equal((await upload(labA,{...profile,businessLogoDataUrl:'https://example.test/logo'})).status,400);
    assert.equal((await upload(labA,{...profile,supportsShortOnlineIds:true})).status,200);
    assert.equal((await first('SELECT enabled FROM management_online_sequences WHERE lab_id=?',[labA])).enabled,1);
    assert.equal((await upload(labA,profile)).status,200);
    assert.equal((await first('SELECT enabled FROM management_online_sequences WHERE lab_id=?',[labA])).enabled,0);
    const result=await read();assert.equal(result.status,200);assert.deepEqual((await result.json()).profile,profile);
    await run("INSERT INTO management_accounts(id,username,password_hash,role,lab_id,permissions_json) VALUES (2,'other','unused','agent',?,'[]')",[labB]);
    await run('INSERT INTO management_sessions VALUES (?,?,?,?)',[sha('2'.repeat(64)),2,Date.now()+60000,Date.now()]);
    assert.equal((await upload(labA,{...profile,onlineIdsEnabled:false})).status,200);
    assert.equal((await first('SELECT online_ids_enabled AS enabled FROM management_labs WHERE lab_id=?',[labA])).enabled,0);
    assert.equal((await read()).status,401);
    assert.equal((await first('SELECT count(*) AS n FROM management_sessions WHERE account_id=1')).n,0);
    assert.equal((await first('SELECT count(*) AS n FROM management_sessions WHERE account_id=2')).n,1);
    assert.equal((await upload(labA,profile)).status,200);
    assert.equal((await first('SELECT online_ids_enabled AS enabled FROM management_labs WHERE lab_id=?',[labA])).enabled,0);
    assert.equal((await upload(labA,{...profile,onlineIdsEnabled:true})).status,200);
    assert.equal((await first('SELECT online_ids_enabled AS enabled FROM management_labs WHERE lab_id=?',[labA])).enabled,1);
    await run('INSERT INTO management_sessions VALUES (?,?,?,?)',[sha(token),1,Date.now()+60000,Date.now()]);
    await run('UPDATE management_collector_links SET active=0 WHERE account_id=1');assert.equal((await read()).status,403);
  }finally{await new Promise(resolve=>db.close(resolve));}
});
