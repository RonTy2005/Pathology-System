const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const sqlite3=require('sqlite3');
const {hashManagedPassword}=require('../src/services/managedPassword');const {createCloudStaffPush}=require('../src/services/cloudStaffPush');const {createCloudSyncTransport}=require('../src/services/cloudSyncTransport');

test('local staff push retries a lost response without sending plaintext or duplicating accounts',async()=>{
  const {default:worker}=await import('../cloud-portal/worker.mjs');
  const local=new sqlite3.Database(':memory:'),remote=new sqlite3.Database(':memory:');
  const api=db=>({exec:sql=>new Promise((resolve,reject)=>db.exec(sql,error=>error?reject(error):resolve())),
    run:(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(error){error?reject(error):resolve({id:this.lastID,changes:this.changes,meta:{changes:this.changes}})})),
    get:(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(error,row)=>error?reject(error):resolve(row||null))),
    all:(sql,args=[])=>new Promise((resolve,reject)=>db.all(sql,args,(error,rows)=>error?reject(error):resolve(rows)))});
  const l=api(local),r=api(remote);
  const prepared=(sql,args=[])=>({bind:(...values)=>prepared(sql,values),run:()=>r.run(sql,args),first:()=>r.get(sql,args)});
  const d1={prepare:sql=>prepared(sql),batch:async statements=>{await r.exec('BEGIN');try{const out=[];for(const statement of statements)out.push(await statement.run());await r.exec('COMMIT');return out;}catch(error){await r.exec('ROLLBACK');throw error;}}};
  const labId=`lab_${'a'.repeat(32)}`,credential='c'.repeat(64), env={MANAGEMENT_ENABLED:'1',STAFF_SYNC_ENABLED:'1',DB:d1,LAB_CREDENTIALS:JSON.stringify({[labId]:credential}),REPORTS:{}};
  let lose=true,lastBody;
  const fetchImpl=async(url,options)=>{lastBody=options.body;const result=await worker.fetch(new Request(url,options),env);if(lose){lose=false;throw new Error('connection lost');}return result;};
  try {
    await l.run('CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,password TEXT,role TEXT,full_name TEXT,permissions TEXT,access_controls TEXT,diagnostic_modalities TEXT,active INTEGER)');
    await l.run('CREATE TABLE retired_online_links(user_id INTEGER,role TEXT)');
    await l.run('CREATE TABLE online_associate_links(audit_user_id INTEGER)');
    await l.run("INSERT INTO users VALUES (1,'offline.staff',?,'na','Staff','[\"manage_patients\"]','{}',NULL,1)",[hashManagedPassword('test-password-123')]);
    await l.run("INSERT INTO users VALUES (2,'legacy.staff','legacy','na','Legacy','[]','{}',NULL,1)");
    await r.exec('PRAGMA foreign_keys=ON');await r.exec(fs.readFileSync(path.join(__dirname,'../cloud-portal/management-schema.sql'),'utf8'));
    await r.run('INSERT INTO management_labs(lab_id,display_name) VALUES (?,?)',[labId,'Test']);
    const transport=createCloudSyncTransport({endpoint:`https://example.test/internal/staff-push/${labId}`,credential,fetchImpl});
    const revokeTransport=createCloudSyncTransport({endpoint:`https://example.test/internal/staff-revoke/${labId}`,credential,fetchImpl});
    const push=createCloudStaffPush({run:l.run,get:l.get,all:l.all,send:transport.pushStaff,revoke:revokeTransport.revokeStaff});await push.initialize();
    await assert.rejects(push.flush(),/connection lost/);
    assert.doesNotMatch(lastBody,/test-password-123/);
    const result=await push.flush();assert.equal(result.sent,1);assert.equal(result.needsPassword,1);
    assert.equal((await r.get('SELECT count(*) AS n FROM management_accounts')).n,1);
    assert.equal((await push.flush()).sent,0);
    await l.run("UPDATE users SET permissions='[]' WHERE id=1");
    assert.equal((await push.flush()).sent,1);
    assert.equal((await r.get("SELECT permissions_json FROM management_accounts WHERE username='offline.staff'")).permissions_json,'[]');
    const linked=await r.get("SELECT id FROM management_accounts WHERE username='offline.staff'");
    await r.run('INSERT INTO management_sessions VALUES (?,?,?,?)',['fixture',linked.id,Date.now()+60000,Date.now()]);
    await l.run('DELETE FROM users WHERE id=1');
    await push.flush();
    assert.equal((await r.get('SELECT active FROM management_accounts WHERE id=?',[linked.id])).active,0);
    assert.equal((await r.get('SELECT count(*) AS n FROM management_sessions WHERE account_id=?',[linked.id])).n,0);
    await l.run("INSERT INTO users VALUES (3,'lost.staff',?,'na','Lost','[]','{}',NULL,1)",[hashManagedPassword('test-password-123')]);
    lose=true;
    await assert.rejects(push.flush(),/connection lost/);
    const lost=await r.get("SELECT id FROM management_accounts WHERE username='lost.staff'");assert.ok(lost);
    await l.run('DELETE FROM users WHERE id=3');
    await push.flush();
    assert.equal((await r.get('SELECT active FROM management_accounts WHERE id=?',[lost.id])).active,0,'lost push response still allows safe revocation');
    await l.run("INSERT INTO users VALUES (4,'reset.staff',?,'na','Reset','[]','{}',NULL,1)",[hashManagedPassword('test-password-123')]);
    lose=true;
    await assert.rejects(push.flush(),/connection lost/);
    const reset=await r.get("SELECT id FROM management_accounts WHERE username='reset.staff'");assert.ok(reset);
    await l.run("UPDATE users SET password='legacy-new-password' WHERE id=4");
    const waiting=await push.flush();
    assert.equal((await r.get('SELECT active FROM management_accounts WHERE id=?',[reset.id])).active,0,'old online password is revoked while a local password needs migration');
    assert.equal(waiting.needsPassword,2);
    await l.run('UPDATE users SET password=? WHERE id=4',[hashManagedPassword('new-test-password-456')]);
    await push.flush();
    assert.equal((await r.get('SELECT active FROM management_accounts WHERE id=?',[reset.id])).active,1);
    await r.run("UPDATE management_accounts SET full_name='Website edit',sync_revision=sync_revision+1 WHERE id=?",[reset.id]);
    await l.run('DELETE FROM users WHERE id=4');
    const conflicted=await push.flush();
    assert.equal((await r.get('SELECT active FROM management_accounts WHERE id=?',[reset.id])).active,0);
    assert.equal((await r.get('SELECT full_name FROM management_accounts WHERE id=?',[reset.id])).full_name,'Website edit');
    assert.equal(conflicted.needsReview,1);
    assert.equal((await push.flush()).needsReview,1,'conflicting revocation stays visible for review');
    await l.run("INSERT INTO users VALUES (5,'rights.staff',?,'na','Rights','[\"manage_billing\"]','{}',NULL,1)",[hashManagedPassword('test-password-123')]);
    lose=true;await assert.rejects(push.flush(),/connection lost/);
    await l.run("UPDATE users SET permissions='[]' WHERE id=5");
    await push.flush();
    const restricted=await r.get("SELECT active,permissions_json FROM management_accounts WHERE username='rights.staff'");
    assert.equal(restricted.active,1);assert.equal(restricted.permissions_json,'[]');
  } finally {await new Promise(resolve=>local.close(resolve));await new Promise(resolve=>remote.close(resolve));}
});
