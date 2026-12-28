const {test}=require('node:test');
const assert=require('node:assert/strict');
const sqlite3=require('sqlite3');
const {linkStaffCollector}=require('../src/services/staffCollectorLink');

test('collector setup creates a new zero-commission record and keeps only a pending password hash',async()=>{
  const db=new sqlite3.Database(':memory:');
  const run=(sql,params=[])=>new Promise((resolve,reject)=>db.run(sql,params,function(error){error?reject(error):resolve({id:this.lastID,changes:this.changes});}));
  const get=(sql,params=[])=>new Promise((resolve,reject)=>db.get(sql,params,(error,row)=>error?reject(error):resolve(row)));
  const hash=`scrypt-v1:${'a'.repeat(32)}:${'b'.repeat(64)}`;
  try {
    await run('CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,full_name TEXT)');
    await run('CREATE TABLE associates(id INTEGER PRIMARY KEY,associate_code TEXT,name TEXT,associate_type TEXT,commission_percent REAL,active INTEGER,created_at TEXT)');
    await run('CREATE TABLE associate_login_changes(username TEXT)');
    await run('CREATE TABLE online_associate_links(online_username TEXT)');
    await run("INSERT INTO online_associate_links VALUES ('partner.test')");
    await run('CREATE TABLE staff_collector_links(staff_user_id INTEGER PRIMARY KEY,associate_id INTEGER UNIQUE,collector_username TEXT UNIQUE COLLATE NOCASE)');
    await run('CREATE TABLE cloud_collector_identity(associate_id INTEGER PRIMARY KEY,source_associate_key TEXT UNIQUE)');
    await run("CREATE TABLE collector_online_requests(staff_user_id INTEGER PRIMARY KEY,associate_id INTEGER,source_associate_key TEXT,collector_username TEXT,password_hash TEXT,status TEXT DEFAULT 'pending')");
    await run("INSERT INTO users VALUES(1,'employee','Test Employee'),(2,'another','Another')");
    await run("INSERT INTO associates VALUES(10,'ASC-0010','Existing Associate','associate',25,1,CURRENT_TIMESTAMP)");
    const setup={username:'collector.one',passwordHash:hash};
    await assert.rejects(linkStaffCollector({run,get,userId:1,setup:{...setup,username:'Partner.Test'},actor:{permissions:['manage_users']}}),/already in use/);
    await assert.rejects(linkStaffCollector({run,get,userId:1,setup,actor:{permissions:[]}}),/permission is required/);
    await assert.rejects(linkStaffCollector({run,get,userId:1,setup:{...setup,mode:'existing',associateId:10},actor:{permissions:['manage_users']}}),/created automatically/);
    const linked=await linkStaffCollector({run,get,userId:1,setup,actor:{permissions:['manage_users']}});
    assert.notEqual(linked.associateId,10);assert.equal(linked.onlineStatus,'pending');
    const record=await get('SELECT * FROM associates WHERE id=?',[linked.associateId]);
    assert.equal(record.associate_type,'collector');assert.equal(record.commission_percent,0);
    assert.equal((await get('SELECT commission_percent FROM associates WHERE id=10')).commission_percent,25);
    assert.equal((await get('SELECT password_hash FROM collector_online_requests WHERE staff_user_id=1')).password_hash,hash);
    await assert.rejects(linkStaffCollector({run,get,userId:2,setup:{...setup,username:'COLLECTOR.ONE'},actor:{permissions:['manage_users']}}),/already in use/);
  } finally {await new Promise(resolve=>db.close(resolve));}
});
