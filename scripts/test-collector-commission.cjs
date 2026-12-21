const {test}=require('node:test');const assert=require('node:assert/strict');const express=require('express');
const connection=require('../src/db/connection');const {initializeDatabase}=require('../src/db/init');const {get,run}=require('../src/db/helpers');
test('collectors use zero commission while existing commission records remain intact',async()=>{
  await connection.switchDatabasePath(':memory:');let server;
  try {
    await initializeDatabase();const app=express();app.use(express.json());
    app.use((req,_res,next)=>{req.user={id:1,role:'admin',permissions:['manage_associates'],accessControls:{add_associate:true}};next();});
    app.use('/associates',require('../src/routes/associateRoutes').associateRouter);
    app.use((error,_req,res,_next)=>res.status(error.statusCode||500).json({message:error.message}));
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const request=(method,url,body)=>fetch(`http://127.0.0.1:${server.address().port}${url}`,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await request('POST','/associates',{name:'Collector',associateType:'collector',commissionPercent:15})).status,400);
    const response=await request('POST','/associates',{name:'Collector',associateType:'collector',commissionPercent:0});assert.equal(response.status,201);
    const collector=(await response.json()).associate;
    const partnerResponse=await request('POST','/associates',{name:'Partner',associateType:'partner',commissionPercent:25});assert.equal(partnerResponse.status,201);
    const partner=(await partnerResponse.json()).associate;
    assert.equal((await request('PATCH',`/associates/${partner.id}`,{associateType:'collector'})).status,400);
    assert.equal((await get('SELECT commission_percent FROM associates WHERE id=?',[partner.id])).commission_percent,25);
    await run('UPDATE associates SET commission_percent=12 WHERE id=?',[collector.id]);
    assert.equal((await request('PATCH',`/associates/${collector.id}`,{name:'Collector renamed',associateType:'collector'})).status,200);
    assert.equal((await get('SELECT commission_percent FROM associates WHERE id=?',[collector.id])).commission_percent,12,'legacy data is not silently overwritten');
    assert.equal((await request('PATCH',`/associates/${collector.id}`,{commissionPercent:10})).status,400);
    assert.equal((await request('PATCH',`/associates/${partner.id}`,{commissionPercent:0})).status,200);
    assert.equal((await request('PATCH',`/associates/${partner.id}`,{associateType:'collector'})).status,200);
  } finally {if(server)await new Promise(resolve=>server.close(resolve));await connection.closeDatabase();}
});
