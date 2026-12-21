const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { get, run } = require('../src/db/helpers');
const { createSession } = require('../src/services/authService');
const { settingsRouter } = require('../src/routes/settingsRoutes');

test('only a superadmin can set or clear the lab collection fee, with an audit entry', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const superadmin = await get("SELECT * FROM users WHERE role = 'superadmin' LIMIT 1");
    assert.ok(superadmin);
    const adminToken = await createSession(superadmin);
    await run("INSERT INTO users(username,password,role,full_name,permissions,access_controls,active) VALUES ('fee_test_user','test','na','Test','[]','{}',1)");
    const normalToken = await createSession(await get("SELECT * FROM users WHERE username='fee_test_user'"));
    const app = express(); app.use(express.json()); app.use('/settings', settingsRouter);
    app.use((error,_req,res,_next)=>res.status(error.statusCode || 500).json({message:error.message}));
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const request=(token,method='GET',body)=>fetch(`http://127.0.0.1:${server.address().port}/settings/collector`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},...(body ? {body:JSON.stringify(body)}:{})});
    assert.equal((await (await request(adminToken)).json()).collectionFeePaise,null);
    assert.equal((await request(normalToken,'PUT',{collectionFeePaise:5000})).status,403);
    assert.equal((await request(adminToken,'PUT',{collectionFeePaise:-1})).status,400);
    assert.equal((await request(adminToken,'PUT',{collectionFeePaise:5000})).status,200);
    assert.equal((await (await request(adminToken)).json()).collectionFeePaise,5000);
    assert.equal((await get("SELECT count(*) AS n FROM logs WHERE action='collector_fee_updated'")).n,1);
    assert.equal((await request(adminToken,'PUT',{collectionFeePaise:null})).status,200);
    assert.equal((await (await request(adminToken)).json()).collectionFeePaise,null);
  } finally { if(server) await new Promise(resolve=>server.close(resolve)); await connection.closeDatabase(); }
});
