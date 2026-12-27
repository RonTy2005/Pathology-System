const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  const root = path.resolve(__dirname, '../../LAB LMS page/workspace');
  let update;
  const account = {id:2, username:'admin', role:'lab_admin', active:1, full_name:'Test Admin', local_role:null, sync_revision:3, sync_status:'applied', permissions:['view_reports'], accessControls:{}, modalities:[]};
  const partner={...account,id:3,username:'partner',role:'associate',full_name:'Test Partner'};
  const accounts=[account,partner,{...account,id:4,username:'collector',role:'agent',full_name:'Test Collector'}];
  const requests=[];
  let waiting=true;
  const pending={...partner,active:0,id:5,username:'pending-login',lab_id:'lab_'+'2'.repeat(32),display_name:'Another Lab'};
  const server = http.createServer((req,res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = (status,value) => {res.writeHead(status, {'content-type':'application/json'});res.end(JSON.stringify(value));};
    if (url.pathname === '/api/management/session') return json(200,{account:{username:'owner',role:'owner',permissions:[],accessControls:{}}});
    if (url.pathname === '/api/management/monitoring') return json(200,{labs:[{labId:'lab_11111111111111111111111111111111',name:'Test Lab'}]});
    if (url.pathname === '/api/management/labs') return json(200,{labs:[{lab_id:'lab_'+'1'.repeat(32),display_name:'Test Lab',plan:'hybrid',license_status:'active',issued_on:'2026-01-01',expires_on:'2026-12-31'}]});
    if (url.pathname === '/api/management/payments') return json(200,{payments:[]});
    if (url.pathname === '/api/management/accounts' && url.searchParams.has('pending'))return json(200,{pending:waiting?[pending]:[]});
    if (url.pathname === '/api/management/accounts' && req.method === 'GET') return json(200,{accounts});
    if (url.pathname === '/api/management/accounts' && ['PATCH','DELETE'].includes(req.method)) {let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{update=JSON.parse(body);
      if(update.accountId===5){
        assert.equal(url.searchParams.get('labId'),pending.lab_id);
        assert.deepEqual(update,{accountId:5,expectedRevision:3,action:'activate'});
        waiting=false;
      }
      if(update.accountId===3){
        requests.push([req.method,update.action,update.expectedRevision,url.searchParams.get('labId')]);
        if(req.method==='DELETE')accounts.splice(accounts.indexOf(partner),1);
        else {partner.active=Number(update.action==='activate');partner.sync_revision++;}
      }
      json(200,{updated:true});});return;}
    const files={'/workspace/':'index.html','/workspace/workspace.js':'workspace.js','/workspace/workspace.css':'workspace.css'};
    const file=files[url.pathname];if(!file){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});fs.createReadStream(path.join(root,file)).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));await app.whenReady();
  const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true}});
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/workspace/`);
    await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const timer=setInterval(()=>{const d=document.querySelector('#owner-admins');if(!d.hidden&&!d.open){document.querySelector('[data-section=subscriptions]').click();d.open=true;}const b=document.querySelector('#account-list button');if(b){clearInterval(timer);b.click();resolve()}else if(++n>100){clearInterval(timer);reject(Error('Account did not load'))}},50)})`);
    const state=await win.webContents.executeJavaScript(`(()=>{const f=document.querySelector('#create-account');return {name:f.elements.fullName.value,role:f.elements.localRole.value,passwordRequired:f.elements.password.required,permission:document.querySelector('#account-permissions input[value="view_reports"]').checked,control:document.querySelector('#account-controls input[value="add_doctor"]').checked}})()`);
    assert.deepEqual(state,{name:'Test Admin',role:'na',passwordRequired:false,permission:true,control:false});
    await win.webContents.executeJavaScript(`(()=>{const f=document.querySelector('#create-account');f.elements.fullName.value='Updated Admin';f.requestSubmit()})()`);
    await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const timer=setInterval(()=>{if(document.querySelector('#account-message').textContent.includes('Online account updated')){clearInterval(timer);resolve()}else if(++n>100){clearInterval(timer);reject(Error(document.querySelector('#account-message').textContent))}},50)})`);
    assert.equal(update.accountId,2);assert.equal(update.expectedRevision,3);assert.equal(update.fullName,'Updated Admin');assert.equal(update.active,true);assert.equal('password' in update,false);assert.deepEqual(update.permissions,['view_reports']);assert.equal(update.accessControls.add_doctor,false);
    const evaluate=script=>win.webContents.executeJavaScript(script);
    assert.match(await evaluate("document.getElementById('account-approvals').innerText"),/Another Lab/);
    await evaluate("window.confirm=()=>true;document.querySelector('#approval-list button').click()");
    await evaluate(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(document.getElementById('account-approvals').hidden){clearInterval(t);resolve()}else if(++n>80){clearInterval(t);reject(Error('Approval remained visible'))}},25)})`);
    assert.equal(waiting,false);
    assert.equal(await evaluate("document.getElementById('owner-lab').value"),'lab_'+'1'.repeat(32));
    assert.equal(await evaluate("document.querySelectorAll('#account-list [data-action=delete]').length"),3);
    const click=async(action,accept=true)=>{
      await evaluate(`window.confirm=()=>${accept}; document.querySelector('[aria-label="${action} partner"]').click()`);
      if(!accept)return;
      await evaluate(`new Promise((resolve,reject)=>{let n=0;const timer=setInterval(()=>{
        if(document.getElementById('owner-account-status').textContent==='partner was ${action.toLowerCase()}d.'){clearInterval(timer);resolve();}
        else if(++n>80){clearInterval(timer);reject(Error('Status did not change'))}
      },25)})`);
    };
    await click('Deactivate');
    await click('Activate');
    await click('Delete',false);
    assert.equal(requests.length,2);
    await click('Delete');
    const lab='lab_'+'1'.repeat(32);
    assert.deepEqual(requests,[['PATCH','deactivate',3,lab],['PATCH','activate',4,lab],['DELETE',undefined,5,lab]]);
    assert.equal(await evaluate("document.querySelectorAll('#account-list [data-action=delete]').length"),2);
    console.log('Owner account activation, deactivation, cancellation and deletion passed.');
    console.log('Account editing retains permissions, uses the expected revision and does not send an unchanged password.');
  } finally {win.destroy();await new Promise(resolve=>server.close(resolve));app.quit();}
}
main().catch(error=>{console.error(error);app.exit(1);});
