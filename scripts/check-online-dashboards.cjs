const {app,BrowserWindow}=require('electron');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../LAB LMS page/workspace');
let currentRole='agent';
let partialOutage=false,withBilling=false;
const ownerAccess=[];
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');const json=(status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
  const owner=currentRole==='owner',admin=currentRole==='lab_admin'||owner,agent=currentRole==='agent';
  if(owner && url.pathname.startsWith("/api/"))ownerAccess.push(url.pathname);
  if(partialOutage && ['/api/management/monitoring','/api/management/payments'].includes(url.pathname))return json(503,{});
  if(url.pathname==='/api/management/pairing' && owner)return json(201,{code:'TEST-CODE',expires:Date.now()+60000});
  if(url.pathname==='/api/management/license-history' && owner)return json(200,{history:[{id:1,event:'license_issued',plan:'hybrid',issued_on:'2026-01-01',expires_on:'2026-12-31',actor_name:'owner',created_at:'2026-01-01 00:00:00'}]});
  if(url.pathname==='/api/management/labs' && owner)return json(200,{plans:{hybrid:['Online accounts and bookings']},labs:[{lab_id:'lab_'+'a'.repeat(32),display_name:'Test lab',active:1,plan:'hybrid',issued_on:'2026-01-01',expires_on:'2026-12-31',license_status:'active'}],pending:[{lab_id:'lab_'+'b'.repeat(32),created_at:'2026-12-10 10:00:00'}]});
  if(url.pathname==='/api/management/payments' && owner)return json(200,{payments:[],usage:[{month:'2026-12',local_count:17,online_count:3,charge_paise:2000}],usagePaidPaise:500,transfers:[{id:5,paid_on:"2026-12-01",amount_paise:500,method:"UPI",reference:"testUTR",status:"pending"}]});
  if(url.pathname==='/api/management/session')return json(200,{account:{id:1,username:'test',role:currentRole,labId:'lab_'+ 'a'.repeat(32),permissions:admin?['manage_patients','manage_billing','view_reports','manage_users']:agent||withBilling?['manage_patients','manage_billing']:[]}});
  if(url.pathname==='/api/management/monitoring')return admin?json(200,{labs:[{labId:'lab_'+ 'a'.repeat(32),name:'Test lab',patientsToday:7,visitsPending:3,visitsReported:4}]}):json(403,{});
  if(url.pathname==='/api/management/cases')return json(200,{cases:[],nextOffset:null});
  if(url.pathname==='/api/management/accounts' && owner){assert.equal(url.search,'?pending=1');return json(200,{pending:[]});}
  if(url.pathname==='/api/management/accounts')return json(200,{accounts:[]});
  if(url.pathname==='/api/management/collection-requests')return json(200,{requests:[]});
  if(url.pathname==='/api/management/collection-assignees')return json(200,{assignees:[]});
  if(url.pathname==='/api/management/collector-catalogue')return json(200,{items:[{testKey:'test_1',name:'Test',pricePaise:15000}],revision:1});
  if(url.pathname==='/api/management/collector-bookings')return json(200,{bookings:[{bookingId:'test-booking',billNo:'TEST-BILL',patient:{name:'Fictional'},syncStatus:'pending'}]});
  const file={'/workspace/':'index.html','/workspace/workspace.js':'workspace.js','/workspace/workspace.css':'workspace.css','/workspace/lab-bill-formatter.js':'lab-bill-formatter.js','/workspace/bwip-js-min.js':'bwip-js-min.js'}[url.pathname];
  if(!file){res.writeHead(404);return res.end();}res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});fs.createReadStream(path.join(root,file)).pipe(res);
});
(async()=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));await app.whenReady();const w=new BrowserWindow({show:false});try{
 for(const role of ['agent','lab_admin','associate','associate','owner','owner']){
  withBilling=role==='associate' && currentRole==='associate';
  partialOutage=currentRole==='owner';
  currentRole=role;await w.loadURL(`http://127.0.0.1:${server.address().port}/workspace/`);
  await w.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(!document.querySelector('#workspace-nav').hidden && (!${role==='owner'} || document.querySelector('#platform-summary button'))){clearInterval(t);resolve()}else if(++n>100){clearInterval(t);reject(Error('Navigation did not load'))}},30)})`);
  const state=await w.webContents.executeJavaScript(`(()=>({title:document.querySelector('.intro h1').textContent,tabs:Array.from(document.querySelectorAll('.workspace-tab'),x=>x.textContent),summary:document.querySelector('#collector-summary').textContent}))()`);
  if(role==='agent'){assert.equal(state.title,'Collector dashboard');assert.deepEqual(state.tabs,['Overview','Collection requests','New booking','My bookings','My cases']);assert.match(state.summary,/Recent bookings1/);await w.webContents.executeJavaScript(`document.querySelector('[data-section="bookings"]').click()`);assert.equal(await w.webContents.executeJavaScript(`document.querySelector('#workspace-section-bookings').hidden`),false);assert.match(await w.webContents.executeJavaScript(`document.querySelector('#collector-history-list').textContent`),/Fictional/);}
  if(role==='lab_admin'){assert.equal(state.title,'Lab admin dashboard');assert.deepEqual(state.tabs,['Overview','Patients & cases','Online accounts']);await w.webContents.executeJavaScript(`document.querySelector('[data-section="accounts"]').click()`);assert.equal(await w.webContents.executeJavaScript(`document.querySelector('#workspace-section-accounts').hidden`),false);}
  if(role==='lab_admin'){
    const defaults=await w.webContents.executeJavaScript(`(()=>{
      const role=document.querySelector('#create-account').elements.role;role.value='associate';role.dispatchEvent(new Event('change'));
      return Array.from(document.querySelectorAll('#account-permissions input:checked'),box=>box.value);
    })()`);
    assert.deepEqual(defaults,['manage_patients','manage_billing']);
  }
  if(withBilling){
    assert.deepEqual(state.tabs,['Overview','Collection requests','New patient','My bookings','My cases']);
    const form=await w.webContents.executeJavaScript(`(()=>{
      document.querySelector('[data-section=booking]').click();
      const f=document.getElementById('collector-form');
      document.getElementById('collector-test').value='test_1';
      document.getElementById('collector-add-test').click();
      return [f.elements.patientName.readOnly, f.elements.collectionFee.offsetWidth, f.elements.collectionFee.value,
        document.getElementById('collector-submit').textContent,document.getElementById('collector-total').textContent];
    })()`);
    assert.deepEqual(form,[false,0,'0','Register patient and create bill','Estimated total: ₹150.00']);
  }
  if(role==='associate'&&!withBilling){assert.equal(state.title,'Associate dashboard');assert.deepEqual(state.tabs,['Overview','Collection requests','My cases']);}
  if(role==='owner'){
    assert.equal(state.title,'Licence dashboard');
    assert.deepEqual(state.tabs,['Overview','Users','Labs & licences','Payments & charges']);
    const summary=await w.webContents.executeJavaScript(`document.querySelector('#platform-summary').textContent`);
    assert.match(summary,/Linked labs1Waiting to link1/);
    assert.match(summary,/HYBRID · 365 days/);
    assert.match(summary,/Test lab/);
    assert.match(summary,/lab_b{32}/);
    assert.ok(ownerAccess.every(p=>['session','labs','payments','pairing','accounts','license-history','push'].includes(p.split('/').pop())));
    assert.equal(await w.webContents.executeJavaScript(`document.querySelector('#owner-lab').options.length`),1);
    await w.webContents.executeJavaScript(`document.querySelector('#platform-summary button').click()`);
    assert.equal(await w.webContents.executeJavaScript(`document.querySelector('#workspace-section-subscriptions').hidden`),false);
    assert.match(await w.webContents.executeJavaScript(`document.getElementById('plan-features').textContent`),/Online accounts/);
    const preview=await w.webContents.executeJavaScript(`(()=>{
      const f=document.getElementById('save-licence');
      f.elements.plan.value='forever_free';f.elements.plan.dispatchEvent(new Event('input',{bubbles:true}));
      const fields=[f.elements.expiresOn.disabled,document.getElementById('annual-term').hidden,document.getElementById('plan-features').textContent];
      f.elements.plan.value='hybrid';f.elements.plan.dispatchEvent(new Event('input',{bubbles:true}));
      return [...fields,f.elements.expiresOn.disabled];
    })()`);
    assert.deepEqual(preview.slice(0,2),[true,true]);
    assert.match(preview[2],/₹1 per registration/);assert.equal(preview[3],false);
    await w.webContents.executeJavaScript(`document.querySelector('[data-section="payments"]').click()`);
    if(!partialOutage)assert.match(await w.webContents.executeJavaScript(`document.querySelector('.transfer-review').textContent`),/testUTR.*Mark paidMark unpaid/);
    if(!partialOutage)assert.match(await w.webContents.executeJavaScript(`document.querySelector('#usage-summary').textContent`),/Outstanding₹15.00/);
    await w.webContents.executeJavaScript(`document.querySelector('[data-section="subscriptions"]').click()`);
    await w.webContents.executeJavaScript(`document.getElementById('issue-code').click()`);
    await w.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(document.querySelector('#pairing-code code')){clearInterval(t);resolve()}else if(++n>100){clearInterval(t);reject(Error('Code did not load'))}},30)})`);
  }else {
    assert.ok(!state.tabs.includes('Labs & licences'));
    assert.equal(await w.webContents.executeJavaScript(`document.querySelector('#platform-summary').hidden`),true);
  }
 }
 console.log('Collector, lab admin, platform owner and associate dashboards passed.');
 }finally{w.destroy();await new Promise(resolve=>server.close(resolve));app.quit();}})().catch(e=>{console.error(e);app.exit(1)});
