const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const express=require('express');
const path=require('node:path');

async function check(){
  await app.whenReady();
  const api=express();
  api.use(express.json());
  const state={managed:true,labId:'lab_'+'b'.repeat(32),active:false,configured:false,status:'unpaired'};
  api.get('/api/settings/subscription',(_req,res)=>res.json(state));
  api.get('/api/settings/business',(_req,res)=>res.json({setupCompleted:state.plan==='forever_free',businessName:'Fictional lab'}));
  api.post('/api/settings/subscription/pair',(req,res)=>{
    if(req.body.code!=='test-code')return res.status(400).json({message:'Invalid code'});
    Object.assign(state,{active:true,configured:true,status:'active',plan:'growth',expiresOn:'2030-12-31',daysRemaining:20});
    res.json(state);
  });
  let submitted;
  const admin={role:'superadmin',permissions:[],accessControls:{}};
  api.get('/api/auth/me',(_,res)=>res.json({user:admin}));
  api.get('/api/settings/registration-billing',(_,res)=>res.json({
    enabled:true,registrations:5,pending:2,overdue:true,checkedAt:Date.now(),dueBy:'2024-02-29',
    usage:[{month:'2024-01',local_count:3,online_count:2,charge_paise:500,balance:500,deadline:'2024-02-29'}],
    outstandingPaise:500,pendingPaise:submitted?500:0,usagePaidPaise:0,instructions:'Test instructions',
    transfers:submitted?[{status:'pending',amount_paise:500,reference:submitted.reference,method:'UPI',paid_on:submitted.paidOn}]:[]
  }));
  api.post('/api/settings/registration-billing',(req,res)=>{submitted=req.body;res.json({submitted:true});});
  api.use(express.static(path.join(__dirname,'../frontend')));
  const server=await new Promise(resolve=>{const s=api.listen(0,'127.0.0.1',()=>resolve(s));});
  const w=new BrowserWindow({show:false});
  const evaluate=script=>w.webContents.executeJavaScript(script);
  const wait=async script=>{
    for(let i=0;i<80;i++){
      if(await evaluate(script))return;
      await new Promise(resolve=>setTimeout(resolve,35));
    }
    throw Error('Timed out waiting for '+script);
  };
  try{
    const base='http://127.0.0.1:'+server.address().port;
    await w.loadURL(base+'/login.html');
    await evaluate("localStorage.setItem('labUser', JSON.stringify({role:'superadmin'}));localStorage.setItem('labToken','fixture')");
    await w.loadURL(base+'/subscription.html');
    await wait("!document.querySelector('#subscriptionForm').hidden");
    assert.equal(await evaluate("document.getElementById('installationId').innerText"),state.labId);
    await evaluate("document.getElementById('pairingCode').value='test-code';document.querySelector('#subscriptionForm button').click()");
    await wait("!document.getElementById('continueLicence').hidden");
    const next=new Promise(resolve=>w.webContents.once('did-finish-load',resolve));
    await evaluate("document.getElementById('continueLicence').click()");
    await next;
    await wait("document.getElementById('setupLicence').textContent.includes('GROWTH')");
    assert.equal(await evaluate("document.querySelector('input[type=date]')===null"),true);
    Object.assign(state,{plan:'forever_free',status:'read_only',overdue:true});
    await evaluate("localStorage.setItem('labUser',JSON.stringify("+JSON.stringify(admin)+"))");
    await w.loadURL(base+'/admin.html#window-registration-payments');
    await wait("!document.getElementById('registrationTransfer')?.hidden && document.getElementById('registrationStatement')?.innerText.includes('7 registrations')");
    await evaluate(`(()=>{
      const f=document.getElementById('registrationTransfer');
      f.elements.amount.value='5';
      f.elements.reference.value='TEST123';
      f.elements.paidOn.value='2024-03-01';
      f.requestSubmit();
    })()`);
    await wait("document.getElementById('registrationStatement')?.innerText.includes('TEST123')");
    assert.deepEqual(submitted,{amountPaise:500,method:'UPI',paidOn:'2024-03-01',reference:'TEST123'});
    console.log('Installation pairing and first-run setup passed');
  } finally {w.destroy();server.close();}
}
check().then(()=>app.quit()).catch(error=>{console.error(error);app.exit(1);});
