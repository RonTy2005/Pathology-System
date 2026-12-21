const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const connection=require('../src/db/connection');
const {initializeDatabase}=require('../src/db/init');
const {get,run}=require('../src/db/helpers');
const {createSession}=require('../src/services/authService');
const {settingsRouter}=require('../src/routes/settingsRoutes');

test('only the superadmin can change online IDs, and an offline change is reported as pending',async()=>{
  await connection.switchDatabasePath(':memory:');let server;
  try {
    await initializeDatabase();
    const superadmin=await get("SELECT * FROM users WHERE role='superadmin' LIMIT 1");
    const adminToken=await createSession(superadmin);
    await run("INSERT INTO users(username,password,role,full_name,permissions,access_controls,active) VALUES ('online_setting_test','test','na','Test','[]','{}',1)");
    const userToken=await createSession(await get("SELECT * FROM users WHERE username='online_setting_test'"));
    const app=express();app.use(express.json());app.use('/settings',settingsRouter);
    app.use((error,_req,res,_next)=>res.status(error.statusCode||500).json({message:error.message}));
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const request=(token,method='GET',body)=>fetch(`http://127.0.0.1:${server.address().port}/settings/online-ids`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    assert.deepEqual(await (await request(adminToken)).json(),{enabled:true,synced:false});
    assert.equal((await request(userToken,'PUT',{enabled:false})).status,403);
    assert.equal((await request(adminToken,'PUT',{enabled:'false'})).status,400);
    assert.deepEqual(await (await request(adminToken,'PUT',{enabled:false})).json(),{enabled:false,synced:false});
    assert.deepEqual(await (await request(adminToken)).json(),{enabled:false,synced:false});
    assert.equal((await get("SELECT count(*) AS n FROM logs WHERE action='online_ids_setting_changed'")).n,1);
  } finally {if(server)await new Promise(resolve=>server.close(resolve));await connection.closeDatabase();}
});
