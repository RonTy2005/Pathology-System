const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');

test('only a lab installation can link its existing collector without taking over another account', async () => {
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  const db=new sqlite3.Database(':memory:');
  const exec=sql=>new Promise((resolve,reject)=>db.exec(sql,error=>error?reject(error):resolve()));
  const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(error){error?reject(error):resolve({meta:{changes:this.changes}})}));
  const first=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(error,row)=>error?reject(error):resolve(row||null)));
  const prepared=(sql,args=[])=>({bind:(...values)=>prepared(sql,values),first:()=>first(sql,args),run:()=>run(sql,args)});
  const a=`lab_${'a'.repeat(32)}`,b=`lab_${'b'.repeat(32)}`,secretA='c'.repeat(64),secretB='d'.repeat(64);
  const env={MANAGEMENT_ENABLED:'1',DB:{prepare:sql=>prepared(sql)},LAB_CREDENTIALS:JSON.stringify({[a]:secretA,[b]:secretB}),REPORTS:{}};
  const key='11111111-1111-4111-8111-111111111111';
  const link=(lab,secret,collectorUsername,sourceAssociateKey=key)=>worker.fetch(new Request(`https://example.test/internal/collector-link/${lab}`,{method:'POST',headers:{authorization:`Bearer ${secret}`,'content-type':'application/json'},body:JSON.stringify({collectorUsername,sourceAssociateKey})}),env);
  try {
    await exec('PRAGMA foreign_keys=ON');
    await exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/management-schema.sql'),'utf8'));
    await run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?),(?,?)',[a,'A',b,'B']);
    await run("INSERT INTO management_accounts(id,username,password_hash,role,lab_id) VALUES (1,'agent-a','unchanged','agent',?),(2,'agent-b','unchanged','agent',?),(3,'agent-c','unchanged','agent',?)",[a,b,a]);
    assert.equal((await link(a,secretB,'agent-a')).status,403);
    assert.equal((await link(a,secretA,'agent-b')).status,404);
    assert.equal((await link(a,secretA,'agent-a')).status,200);
    assert.equal((await link(a,secretA,'agent-a')).status,200);
    assert.equal((await link(a,secretA,'agent-c')).status,409);
    assert.equal((await first('SELECT count(*) AS n FROM management_collector_links')).n,1);
    assert.equal((await first('SELECT password_hash FROM management_accounts WHERE id=1')).password_hash,'unchanged');
  } finally { await new Promise(resolve=>db.close(resolve)); }
});
