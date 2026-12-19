const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sqlite3 = require('sqlite3');

test('only the owner can link enrolled labs, record licence dates and record payments', async () => {
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  const db = new sqlite3.Database(':memory:');
  const exec = sql => new Promise((resolve,reject) => db.exec(sql, error => error ? reject(error) : resolve()));
  const run = (sql,args=[]) => new Promise((resolve,reject) => db.run(sql,args,function(error){ error ? reject(error) : resolve({meta:{changes:this.changes}}); }));
  const first = (sql,args=[]) => new Promise((resolve,reject) => db.get(sql,args,(error,row) => error ? reject(error) : resolve(row || null)));
  const all = (sql,args=[]) => new Promise((resolve,reject) => db.all(sql,args,(error,rows) => error ? reject(error) : resolve({results:rows})));
  const prepared = (sql,args=[]) => ({ bind:(...values)=>prepared(sql,values), first:()=>first(sql,args), run:()=>run(sql,args), all:()=>all(sql,args) });
  const env = { MANAGEMENT_ENABLED:'1', DB: { prepare:sql=>prepared(sql), batch:async statements => { await exec('BEGIN'); try { const r=[]; for(const stmt of statements) r.push(await stmt.run()); await exec('COMMIT'); return r; } catch(e) { await exec('ROLLBACK'); throw e; } } } };
  const lab = `lab_${'a'.repeat(32)}`, unknown = `lab_${'b'.repeat(32)}`;
  const token = id => String(id).repeat(64);
  const call = (id, route, method='GET', body=null, origin='https://example.test') => worker.fetch(new Request(`https://example.test/api/management/${route}`, { method, headers: { cookie:`__Host-labshield_session=${token(id)}`, origin, 'content-type':'application/json' }, ...(body ? {body:JSON.stringify(body)} : {}) }), env);
  try {
    await exec('PRAGMA foreign_keys = ON'); await exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/management-schema.sql'),'utf8'));
    await run('CREATE TABLE portal_labs (lab_id TEXT PRIMARY KEY, credential_hash TEXT NOT NULL)');
    await run('INSERT INTO portal_labs VALUES (?,?)',[lab,'hash']);
    await run("INSERT INTO management_accounts(id,username,password_hash,role) VALUES (1,'owner','unused','owner')");
    await run('INSERT INTO management_sessions VALUES (?,?,?,?)',[createHash('sha256').update(token(1)).digest('hex'),1,Date.now()+60000,Date.now()]);
    assert.equal((await call(1,'labs','POST',{labId:unknown,name:'Unknown'})).status,404);
    assert.equal((await call(1,'labs','POST',{labId:lab,name:'Lab A'},'https://evil.example')).status,403);
    assert.equal((await call(1,'labs','POST',{labId:lab,name:'Lab A'})).status,201);
    assert.equal((await call(1,'labs','POST',{labId:lab,name:'Lab A'})).status,409);
    await run("INSERT INTO management_accounts(id,username,password_hash,role,lab_id) VALUES (2,'admin','unused','lab_admin',?)",[lab]);
    await run('INSERT INTO management_sessions VALUES (?,?,?,?)',[createHash('sha256').update(token(2)).digest('hex'),2,Date.now()+60000,Date.now()]);
    assert.equal((await call(2,'licenses','PUT',{labId:lab,issuedOn:'2026-01-01',expiresOn:'2026-12-31',status:'active'})).status,403);
    assert.equal((await call(1,'licenses','PUT',{labId:lab,issuedOn:'2026-01-01',expiresOn:'2026-02-31',status:'active'})).status,400);
    const licence = await call(1,'licenses','PUT',{labId:lab,issuedOn:'2026-01-01',expiresOn:'2026-12-31',status:'active'});
    assert.deepEqual(await licence.json(),{saved:true,enforced:false});
    assert.equal((await call(1,'payments','POST',{labId:lab,amountPaise:125000,paidOn:'2026-12-19',method:'UPI'})).status,201);
    assert.equal((await first('SELECT COUNT(*) AS count FROM management_audit')).count,3);
    const rows = await (await call(1,`payments?labId=${lab}`)).json();
    assert.equal(rows.payments[0].amount_paise,125000);
  } finally { await new Promise(resolve=>db.close(resolve)); }
});
