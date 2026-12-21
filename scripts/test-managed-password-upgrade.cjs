const {test}=require('node:test');const assert=require('node:assert/strict');const express=require('express');
const connection=require('../src/db/connection');const {initializeDatabase}=require('../src/db/init');const {run,get}=require('../src/db/helpers');
const {hashPassword,verifyPassword}=require('../src/services/authService');const {setCloudSyncService}=require('../src/services/cloudSyncRuntime');const {authRouter}=require('../src/routes/authRoutes');

test('existing local password upgrades on sign-in without blocking shorter legacy passwords',async()=>{
  await connection.switchDatabasePath(':memory:');let server,notifications=0;
  try {
    await initializeDatabase();await run("UPDATE business_settings SET subscription_expires_on='2099-12-31' WHERE id=1");
    await run("INSERT INTO users(username,password,role,full_name,permissions,access_controls,active) VALUES ('long.user',?,'na','Long','[]','{}',1),('short.user',?,'na','Short','[]','{}',1)",[hashPassword('test-password-123'),hashPassword('shortpass')]);
    setCloudSyncService({managedStaffPasswords:true,retryStaffSync:async()=>{notifications++;}});
    const app=express();app.use(express.json());app.use('/auth',authRouter);app.use((error,_req,res,_next)=>res.status(error.statusCode||500).json({message:error.message}));
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const login=(username,password)=>fetch(`http://127.0.0.1:${server.address().port}/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password})});
    const result=await login('long.user','test-password-123');assert.equal(result.status,200);
    const user=await get("SELECT password FROM users WHERE username='long.user'");
    assert.match(user.password,/^scrypt-v1:/);assert.equal(verifyPassword('test-password-123',user.password),true);assert.equal(notifications,1);
    assert.equal((await login('short.user','shortpass')).status,200);
    assert.match((await get("SELECT password FROM users WHERE username='short.user'")).password,/^scrypt-v1:/);
    assert.equal((await login('long.user','wrong-password')).status,401);
  } finally {setCloudSyncService(null);if(server)await new Promise(resolve=>server.close(resolve));await connection.closeDatabase();}
});
