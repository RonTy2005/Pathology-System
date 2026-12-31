const {test}=require('node:test');const assert=require('node:assert/strict');const express=require('express');
const connection=require('../src/db/connection');const {initializeDatabase}=require('../src/db/init');const {get,run}=require('../src/db/helpers');
test('collectors use zero commission while existing commission records remain intact',async()=>{
  await connection.switchDatabasePath(':memory:');let server;
  try {
    await initializeDatabase();const app=express();app.use(express.json());
    const admin={id:1,role:'admin',permissions:['manage_associates'],accessControls:{add_associate:true}};
    let actor=admin;
    app.use((req,_res,next)=>{req.user={...actor,permissions:[...actor.permissions]};next();});
    app.use('/associates',require('../src/routes/associateRoutes').associateRouter);
    app.use('/requests', (req,res,next)=>{req.user.permissions.push('assign_collection_cases');next();}, require('../src/routes/collectionRequestRoutes').collectionRequestRouter);
    app.use((error,_req,res,_next)=>res.status(error.statusCode||500).json({message:error.message}));
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const request=(method,url,body)=>fetch(`http://127.0.0.1:${server.address().port}${url}`,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await request('POST','/associates',{name:'Collector',associateType:'collector',commissionPercent:15})).status,400);
    const response=await request('POST','/associates',{name:'Collector',associateType:'collector',commissionPercent:0});assert.equal(response.status,201);
    const collector=(await response.json()).associate;
    const partnerResponse=await request('POST','/associates',{name:'Partner',associateType:'partner',commissionPercent:25});assert.equal(partnerResponse.status,201);
    const partner=(await partnerResponse.json()).associate;
    const url = '/associates/' + partner.id;
    actor = { id: 1, role: 'receptionist', permissions: [], accessControls: {} };
    assert.equal((await request('PATCH', url, {name:'Not allowed'})).status, 403);
    actor.permissions = ['manage_associates'];
    assert.equal((await request('PATCH', url, {name:'Updated partner'})).status, 200);
    assert.equal((await request('POST', '/associates', {name:'New partner', associateType:'partner'})).status, 403);
    assert.equal((await request('PATCH', url, {active:0})).status, 403);
    assert.equal((await request('DELETE', url)).status, 403);
    assert.equal((await request('GET', url + '/ledger')).status, 403);
    assert.equal((await request('POST', url + '/payments', {amount:10})).status, 403);
    assert.deepEqual(await get('SELECT name, active FROM associates WHERE id=?', [partner.id]), {name:'Updated partner', active:1});
    actor.accessControls.add_associate = true;
    assert.equal((await request('POST', '/associates', {name:'New partner', associateType:'partner'})).status, 201);
    actor = admin;
    assert.equal((await request('PATCH',`/associates/${partner.id}`,{associateType:'collector'})).status,400);
    assert.equal((await get('SELECT commission_percent FROM associates WHERE id=?',[partner.id])).commission_percent,25);
    await run('UPDATE associates SET commission_percent=12 WHERE id=?',[collector.id]);
    assert.equal((await request('PATCH',`/associates/${collector.id}`,{name:'Collector renamed',associateType:'collector'})).status,200);
    assert.equal((await get('SELECT commission_percent FROM associates WHERE id=?',[collector.id])).commission_percent,12,'legacy data is not silently overwritten');
    assert.equal((await request('PATCH',`/associates/${collector.id}`,{commissionPercent:10})).status,400);
    assert.equal((await request('PATCH',`/associates/${partner.id}`,{commissionPercent:0})).status,200);
    assert.equal((await request('PATCH',`/associates/${partner.id}`,{associateType:'collector'})).status,200);
    const linked = (await (await request('POST','/associates',{name:'Linked',associateType:'partner',commissionPercent:10})).json()).associate;
    await run("INSERT INTO online_collection_assignees VALUES ('partner_test','Linked','associate'),('collect_test','Collector','agent'),('other_test','Other','agent')");
    assert.equal((await request('POST','/associates/'+linked.id+'/link-online',{username:'partner_test'})).status,200);
    await run("INSERT INTO associate_payments(associate_id,payment_date,amount,created_by) VALUES (?,'2026-12-01',123,1)",[linked.id]);
    await run("INSERT INTO staff_collector_links(staff_user_id,associate_id,collector_username) VALUES(1,?,'collect_test')",[collector.id]);
    for(const id of [linked.id, collector.id]){
      const result = await request('DELETE','/associates/'+id);
      assert.equal(result.status,200,await result.text());
      assert.equal((await get('SELECT active FROM associates WHERE id=?',[id])).active,0);
      assert.equal((await request('DELETE','/associates/'+id)).status,200);
      assert.equal((await get("SELECT COUNT(*) n FROM logs WHERE action='associate_deactivated' AND entity_id=?",[String(id)])).n,1);
    }
    assert.equal((await get('SELECT amount FROM associate_payments WHERE associate_id=?',[linked.id])).amount,123);
    assert.equal(await get('SELECT * FROM online_associate_links WHERE associate_id=?',[linked.id]),undefined);
    assert.equal((await get('SELECT count(*) n FROM retired_online_links WHERE pending_username IS NOT NULL')).n,2);
    assert.equal((await get('SELECT active FROM users WHERE id=1')).active,1);
    assert.equal(await get('PRAGMA foreign_key_check'),undefined);
    // A cloud refresh can still return both website logins.
    await run("DELETE FROM online_collection_assignees");
    await run("INSERT INTO online_collection_assignees VALUES ('PARTNER_TEST','Linked','associate'),('COLLECT_TEST','Collector','agent'),('other_test','Other','agent')");
    const roster=await (await request('GET','/requests/assignees')).json();
    assert.deepEqual(roster.assignees.map(a=>a.username),['other_test']);
    for (const assigneeUsername of ['partner_test','collect_test']) {
      const response = await request('POST','/requests/',{
        requestId:require('node:crypto').randomUUID(), assigneeUsername,
        patient:{name:'Example',phone:'',address:'',age:null,gender:'unknown'}
      });
      assert.equal(response.status,400);
      assert.match((await response.json()).message,/available online collector/);
    }
  } finally {if(server)await new Promise(resolve=>server.close(resolve));await connection.closeDatabase();}
});
