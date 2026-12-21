const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sqlite3 = require('sqlite3');

test('lab-authenticated catalogues are revisioned and collectors see only their own lab', async () => {
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  const db = new sqlite3.Database(':memory:');
  const exec = sql => new Promise((resolve,reject) => db.exec(sql,error => error ? reject(error) : resolve()));
  const run = (sql,args=[]) => new Promise((resolve,reject) => db.run(sql,args,function(error){ error ? reject(error) : resolve({meta:{changes:this.changes}}); }));
  const first = (sql,args=[]) => new Promise((resolve,reject) => db.get(sql,args,(error,row) => error ? reject(error) : resolve(row || null)));
  const prepared = (sql,args=[]) => ({ bind:(...values)=>prepared(sql,values), first:()=>first(sql,args), run:()=>run(sql,args) });
  const labA=`lab_${'a'.repeat(32)}`, labB=`lab_${'b'.repeat(32)}`, credential='c'.repeat(64);
  const sha = value => createHash('sha256').update(value).digest('hex');
  const token='1'.repeat(64);
  const env={ MANAGEMENT_ENABLED:'1', DB:{prepare:sql=>prepared(sql)}, REPORTS:{} };
  const publish=(lab,body,auth=credential)=>worker.fetch(new Request(`https://example.test/internal/collector-catalogue/${lab}`, {method:'PUT',headers:{authorization:`Bearer ${auth}`,'content-type':'application/json'},body:JSON.stringify(body)}),env);
  const read=(query='')=>worker.fetch(new Request(`https://example.test/api/management/collector-catalogue${query}`,{headers:{cookie:`__Host-labshield_session=${token}`}}),env);
  try {
    await exec('PRAGMA foreign_keys = ON');
    await exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/schema.sql'),'utf8'));
    await exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/management-schema.sql'),'utf8'));
    await run('INSERT INTO portal_labs(lab_id,credential_hash) VALUES (?,?),(?,?)',[labA,sha(credential),labB,sha('d'.repeat(64))]);
    await run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?),(?,?)',[labA,'A',labB,'B']);
    await run('INSERT INTO management_accounts(id,username,password_hash,role,lab_id,permissions_json) VALUES (1,?,?,?,?,?)',['collector','unused','agent',labA,'["manage_patients","manage_billing"]']);
    await run('INSERT INTO management_sessions VALUES (?,?,?,?)',[sha(token),1,Date.now()+60000,Date.now()]);
    await run('INSERT INTO management_collector_links VALUES (?,?,?,1)',[labA,1,'collector-a']);
    const payload={revision:1, collectionFeePaise:5000,items:[{testKey:'cbc',name:'CBC',pricePaise:30000}]};
    assert.equal((await publish(labB,payload)).status,403);
    assert.equal((await publish(labA,payload)).status,200);
    assert.equal((await publish(labA,payload)).status,200, 'retry is idempotent');
    assert.equal((await publish(labA,{...payload,collectionFeePaise:1})).status,409);
    const result=await (await read(`?labId=${labB}`)).json();
    assert.equal(result.collectionFeePaise,5000);
    assert.equal(result.items[0].pricePaise,30000);
    assert.equal((await publish(labA,{...payload,revision:2,items:[payload.items[0],payload.items[0]]})).status,400);
    assert.equal((await publish(labA,{...payload,revision:2,collectionFeePaise:8000})).status,200);
    assert.equal((await publish(labA,payload)).status,409);
    await run('UPDATE management_collector_links SET active=0 WHERE account_id=1');
    assert.equal((await read()).status,403);
  } finally { await new Promise(resolve=>db.close(resolve)); }
});
