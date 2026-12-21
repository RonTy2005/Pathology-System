const { test } = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3');
const { hashManagedPassword } = require('../src/services/managedPassword');
const { verifyPassword } = require('../src/services/authService');
const { createCloudStaffApplier } = require('../src/services/cloudStaffApply');

test('cloud staff accounts import without merging duplicate usernames or overwriting local edits', async () => {
  const db=new sqlite3.Database(':memory:');
  const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(error){error?reject(error):resolve({id:this.lastID,changes:this.changes})}));
  const get=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(error,row)=>error?reject(error):resolve(row)));
  const transaction=async work=>{await run('BEGIN IMMEDIATE');try{const value=await work();await run('COMMIT');return value;}catch(error){await run('ROLLBACK');throw error;}};
  try {
    await run('CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT UNIQUE,password TEXT,role TEXT,full_name TEXT,permissions TEXT,access_controls TEXT,diagnostic_modalities TEXT,active INTEGER,created_at TEXT)');
    await run('CREATE TABLE user_sessions(token TEXT,user_id INTEGER)');
    await run('CREATE TABLE staff_collector_links(staff_user_id INTEGER,collector_username TEXT)');
    const sync=createCloudStaffApplier({run,get,transaction});await sync.initialize();
    const controls={multiple_report_print:false,multiple_report_edit:false,multiple_bill_print:false,add_doctor:false,add_associate:false,edit_patient_details:false};
    const account={sourceUserKey:'11111111-1111-4111-8111-111111111111',revision:1,username:'online.staff',passwordHash:hashManagedPassword('test-password-123'),role:'na',fullName:'Fictional',permissions:['manage_patients'],accessControls:controls,modalities:[],active:true};
    const created=await sync.apply(account);
    assert.equal(created.changed,true);
    assert.equal(verifyPassword('test-password-123',(await get('SELECT password FROM users WHERE id=?',[created.userId])).password),true);
    assert.deepEqual(await sync.apply(account),{userId:created.userId,changed:false});
    await run('INSERT INTO user_sessions VALUES (?,?)',['fixture',created.userId]);
    const update={...account,revision:2,permissions:[]};
    assert.equal((await sync.apply(update)).changed,true);
    assert.equal((await get('SELECT count(*) AS n FROM user_sessions')).n,0);
    await run("UPDATE users SET full_name='Edited locally' WHERE id=?",[created.userId]);
    await assert.rejects(sync.apply({...update,revision:3,fullName:'Cloud edit'}),/conflict review/);
    assert.equal((await get('SELECT full_name FROM users WHERE id=?',[created.userId])).full_name,'Edited locally');
    await assert.rejects(sync.apply({...account,sourceUserKey:'22222222-2222-4222-8222-222222222222',username:'ONLINE.STAFF'}),/Username conflict/);
    assert.equal((await get('SELECT count(*) AS n FROM users')).n,1);
    await run('INSERT INTO staff_collector_links(staff_user_id,collector_username) VALUES (?,?)',[created.userId,'collector.shared']);
    const matchingCollector=await sync.apply({...account,sourceUserKey:'44444444-4444-4444-8444-444444444444',username:'COLLECTOR.SHARED'});
    assert.equal(matchingCollector.changed,true,'an online collector username does not reserve an offline staff username');
    await assert.rejects(sync.apply({...account,sourceUserKey:'33333333-3333-4333-8333-333333333333',username:'new-user',role:'superadmin'}),/Invalid cloud staff/);
  } finally { await new Promise(resolve=>db.close(resolve)); }
});
