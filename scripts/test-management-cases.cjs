const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sqlite3 = require('sqlite3');

test('case lists are lab scoped, assignment scoped and exclude expired reports', async () => {
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  const db = new sqlite3.Database(':memory:');
  const exec = sql => new Promise((resolve,reject) => db.exec(sql, error => error ? reject(error) : resolve()));
  const run = (sql,args=[]) => new Promise((resolve,reject) => db.run(sql,args,function(error){ error ? reject(error) : resolve({meta:{changes:this.changes}}); }));
  const first = (sql,args=[]) => new Promise((resolve,reject) => db.get(sql,args,(error,row) => error ? reject(error) : resolve(row || null)));
  const all = (sql,args=[]) => new Promise((resolve,reject) => db.all(sql,args,(error,rows) => error ? reject(error) : resolve({results:rows})));
  const prepared = (sql,args=[]) => ({ bind:(...values)=>prepared(sql,values), first:()=>first(sql,args), run:()=>run(sql,args), all:()=>all(sql,args) });
  const objects = new Map([['a1',{patientName:'Patient A',billNo:'A-1',reports:[{}],token:'private-token'}],['a2',{patientName:'Other A',billNo:'A-2',reports:[]}],['b1',{patientName:'Patient B',billNo:'B-1',reports:[]}],['old',{patientName:'Expired',reports:[]}]]);
  const env = { MANAGEMENT_ENABLED:'1', DB:{prepare:sql=>prepared(sql)}, REPORTS:{get:async key => objects.has(key) ? {json:async()=>objects.get(key)} : null} };
  const labA=`lab_${'a'.repeat(32)}`, labB=`lab_${'b'.repeat(32)}`;
  const token = id => String(id).repeat(64);
  const view = (id,query='') => worker.fetch(new Request(`https://example.test/api/management/cases${query}`, {headers:{cookie:`__Host-labshield_session=${token(id)}`}}),env);
  try {
    await exec('PRAGMA foreign_keys = ON');
    await exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/management-schema.sql'),'utf8'));
    await exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/schema.sql'),'utf8'));
    await run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?),(?,?)',[labA,'A',labB,'B']);
    for (const [id,role,lab,permissions] of [[1,'owner',null,'[]'],[2,'staff',labA,'["view_reports"]'],[3,'agent',labA,'[]'],[4,'staff',labA,'[]'],[5,'staff',labA,'["manage_patients"]'],[6,'associate',labA,'["view_reports"]']]) {
      await run('INSERT INTO management_accounts(id,username,password_hash,role,lab_id,permissions_json) VALUES (?,?,?,?,?,?)',[id,`user${id}`,'unused',role,lab,permissions]);
      await run('INSERT INTO management_sessions VALUES (?,?,?,?)',[createHash('sha256').update(token(id)).digest('hex'),id,Date.now()+60000,Date.now()]);
    }
    for (const [hash,lab,key,expiry] of [['ha1',labA,'a1',Date.now()+60000],['ha2',labA,'a2',Date.now()+60000],['hb1',labB,'b1',Date.now()+60000],['old',labA,'old',Date.now()-1]]) {
      await run('INSERT INTO portal_visits(token_hash,lab_id,revision,snapshot_hash,object_key,expires_at) VALUES (?,?,1,?,?,?)',[hash,lab,'hash',key,expiry]);
    }
    await run('INSERT INTO management_case_assignments(token_hash,lab_id,agent_id) VALUES (?,?,?)',['ha1',labA,3]);
    await run('INSERT INTO management_case_assignments(token_hash,lab_id,agent_id) VALUES (?,?,?)',['ha2',labA,6]);
    const staff = await (await view(2,`?labId=${labB}`)).json();
    assert.deepEqual(staff.cases.map(item=>item.billNo).sort(),['A-1','A-2']);
    assert.ok(!JSON.stringify(staff).includes('private-token'));
    const agent = await (await view(3)).json();
    assert.deepEqual(agent.cases.map(item=>item.billNo),['A-1']);
    const associate = await (await view(6)).json();
    assert.deepEqual(associate.cases.map(item=>item.billNo),['A-2'], 'associates see only their assigned cases');
    const associateHeaders={cookie:`__Host-labshield_session=${token(6)}`};
    assert.equal((await worker.fetch(new Request('https://example.test/api/management/collector-catalogue',{headers:associateHeaders}),env)).status,403);
    assert.equal((await worker.fetch(new Request('https://example.test/api/management/monitoring',{headers:associateHeaders}),env)).status,403);
    assert.equal((await worker.fetch(new Request('https://example.test/api/management/collector-bookings',{headers:associateHeaders}),env)).status,403);
    assert.equal((await view(4)).status,403);
    const patientOnly = await (await view(5)).json();
    assert.equal('reportCount' in patientOnly.cases[0], false, 'patient permission alone does not reveal report status');
    const owner = await (await view(1,`?labId=${labB}`)).json();
    assert.deepEqual(owner.cases.map(item=>item.billNo),['B-1']);
    assert.equal((await view(1)).status,400);
    assert.equal((await view(2,'?offset=-1')).status,400);
  } finally { await new Promise(resolve=>db.close(resolve)); }
});
