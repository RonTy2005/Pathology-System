const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const sqlite3=require('sqlite3');

test('lab staff push refuses cross-lab names and concurrent revisions, and revokes stale sessions',async()=>{
  const {default:worker}=await import('../cloud-portal/worker.mjs');
  const db=new sqlite3.Database(':memory:');
  const exec=sql=>new Promise((resolve,reject)=>db.exec(sql,error=>error?reject(error):resolve()));
  const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(error){error?reject(error):resolve({meta:{changes:this.changes}})}));
  const first=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(error,row)=>error?reject(error):resolve(row||null)));
  const prepared=(sql,args=[])=>({bind:(...values)=>prepared(sql,values),run:()=>run(sql,args),first:()=>first(sql,args)});
  const d1={prepare:sql=>prepared(sql),batch:async statements=>{await exec('BEGIN');try{const out=[];for(const stmt of statements)out.push(await stmt.run());await exec('COMMIT');return out;}catch(error){await exec('ROLLBACK');throw error;}}};
  const labA=`lab_${'a'.repeat(32)}`,labB=`lab_${'b'.repeat(32)}`,secretA='c'.repeat(64),secretB='d'.repeat(64);
  const env={MANAGEMENT_ENABLED:'1',STAFF_SYNC_ENABLED:'1',DB:d1,LAB_CREDENTIALS:JSON.stringify({[labA]:secretA,[labB]:secretB}),REPORTS:{}};
  const key='11111111-1111-4111-8111-111111111111', controls={add_associate:false,add_doctor:false,edit_patient_details:false,multiple_bill_print:false,multiple_report_edit:false,multiple_report_print:false};
  const input={sourceUserKey:key,baseRevision:0,username:'labstaff',passwordHash:`scrypt-v1:${'a'.repeat(32)}:${'b'.repeat(64)}`,role:'na',fullName:'Staff',permissions:['manage_patients'],accessControls:controls,modalities:[],active:true};
  const push=(lab,secret,body)=>worker.fetch(new Request(`https://example.test/internal/staff-push/${lab}`,{method:'POST',headers:{authorization:`Bearer ${secret}`,'content-type':'application/json'},body:JSON.stringify(body)}),env);
  try {
    await exec('PRAGMA foreign_keys=ON');await exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/management-schema.sql'),'utf8'));
    await run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?),(?,?)',[labA,'A',labB,'B']);
    assert.equal((await push(labB,secretA,input)).status,403);
    assert.equal((await push(labA,secretA,input)).status,200);
    assert.equal((await push(labA,secretA,input)).status,200,'retry does not create another account');
    assert.equal((await first('SELECT count(*) AS n FROM management_accounts')).n,1);
    const conflict=await push(labB,secretB,{...input,sourceUserKey:'22222222-2222-4222-8222-222222222222',username:'LABSTAFF'});
    assert.equal(conflict.status,409);assert.equal((await conflict.json()).code,'username_conflict');
    const account=await first('SELECT id FROM management_accounts WHERE lab_id=?',[labA]);
    await run('INSERT INTO management_sessions VALUES (?,?,?,?)',['session',account.id,Date.now()+60000,Date.now()]);
    assert.equal((await push(labA,secretA,{...input,baseRevision:1,permissions:[]})).status,200);
    assert.equal((await first('SELECT count(*) AS n FROM management_sessions')).n,0);
    assert.equal((await first('SELECT sync_revision FROM management_accounts WHERE id=?',[account.id])).sync_revision,2);
    const stale=await push(labA,secretA,{...input,baseRevision:1,fullName:'Stale edit'});
    assert.equal(stale.status,409);assert.equal((await stale.json()).code,'revision_conflict');
    assert.equal((await first('SELECT full_name FROM management_accounts WHERE id=?',[account.id])).full_name,'Staff');
    assert.equal((await first('SELECT count(*) AS n FROM management_sync_audit')).n,2);
  } finally {await new Promise(resolve=>db.close(resolve));}
});
