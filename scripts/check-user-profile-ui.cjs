const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const user = { id:7, username:'sample-user', full_name:'Sample Person', role:'receptionist', permissions:[], employee_code:'EMP-0007', active:1 };
  const root = path.resolve(__dirname,'../frontend');
  const server = http.createServer((req,res) => {
    if (req.url.startsWith('/api/')) {
      res.setHeader('content-type','application/json');
      const payload=req.url.startsWith('/api/auth/profile') ? {user,facility:{businessName:'Sample Centre',address:'Test Address',phone:'1234567890'}}
        : req.url.startsWith('/api/settings/branding') ? {businessName:'Sample Centre'} : {user};
      res.end(JSON.stringify(payload)); return;
    }
    const pathname = new URL(req.url,'http://localhost').pathname;
    if (pathname === '/workspace-test.html') {
      res.setHeader('content-type','text/html');
      res.end(`<!doctype html><html><head><link rel="stylesheet" href="styles/app.css"><script>localStorage.setItem('labToken','test-token');localStorage.setItem('labUser',${JSON.stringify(JSON.stringify(user))});</script></head><body><div class="app-shell"><aside class="sidebar"><div><div class="brand">Sample</div></div><nav class="sidebar-nav"><a href="#queue" class="active">Queue</a></nav><button id="logoutBtn">Logout</button></aside><main class="main-content"><section class="panel" id="queue">Queue content</section></main></div><script src="scripts/common.js"></script><script>protectPage()</script></body></html>`);
      return;
    }
    const file = path.resolve(root, `.${pathname}`);
    if (!file.startsWith(root + path.sep)) { res.writeHead(404).end(); return; }
    try {
      let body=fs.readFileSync(file);
      if (pathname === '/profile.html') body=Buffer.from(body.toString().replace('<head>',`<head><script>localStorage.setItem('labToken','test-token');localStorage.setItem('labUser',${JSON.stringify(JSON.stringify(user))});</script>`));
      res.setHeader('content-type', pathname.endsWith('.js') ? 'application/javascript' : pathname.endsWith('.css') ? 'text/css' : 'text/html');
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const window = new BrowserWindow({show:false,width:1200,height:850,webPreferences:{contextIsolation:true}});
  try {
    await window.loadURL(`http://127.0.0.1:${server.address().port}/profile.html`);
    const state=await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let tries=0;function check(){const visible=!document.getElementById('profileContent').hidden;if(visible){const c=document.getElementById('profileCardCanvas');resolve({name:document.getElementById('identityTitle').textContent,id:document.getElementById('profileEmployeeId').textContent,card:c.getContext('2d').getImageData(0,0,1,1).data[3],password:!document.getElementById('passwordSettings').hidden,photo:!document.getElementById('photoSettings').hidden});}else if(++tries>100)reject(Error(document.getElementById('profileError').textContent||'profile did not render'));else setTimeout(check,20);}check()})`);
    assert.deepEqual(state,{name:'Sample Person',id:'EMP-0007',card:255,password:true,photo:true});
    const gap = await window.webContents.executeJavaScript(`document.getElementById('passwordSettings').getBoundingClientRect().top - document.querySelector('.profile-identity').getBoundingClientRect().bottom`);
    assert.ok(gap >= 15 && gap <= 17, `Unexpected gap between account details and password section: ${gap}`);
    const interactions = await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
      document.getElementById('currentPassword').value='old-password';
      document.getElementById('profileNewPassword').value='new-password';
      document.getElementById('confirmPassword').value='new-password';
      document.getElementById('profilePasswordForm').requestSubmit();
      let tries=0;function checkPassword(){if(document.getElementById('profilePasswordMessage').textContent.includes('Password changed')){
        document.getElementById('removeProfilePhoto').click(); checkPhoto();
      }else if(++tries>100)reject(Error('Password form did not finish'));else setTimeout(checkPassword,20)}
      function checkPhoto(){const b=document.getElementById('removeProfilePhoto');if(document.getElementById('profilePhotoMessage').textContent.includes('Photo removed'))resolve({photoEnabled:!b.disabled,passwordCleared:document.getElementById('currentPassword').value===''});
        else if(++tries>200)reject(Error('Photo form did not finish'));else setTimeout(checkPhoto,20)}checkPassword();})`);
    assert.deepEqual(interactions,{photoEnabled:true,passwordCleared:true});
    await window.loadURL(`http://127.0.0.1:${server.address().port}/workspace-test.html`);
    const navigation = await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
      const link=document.querySelector('[data-profile-link]');if(!link)return reject(Error('No profile tab'));link.click();
      const main=document.querySelector('.main-content'),frame=document.querySelector('.profile-workspace-frame');
      let tries=0;function check(){try{if(frame.contentDocument?.body?.classList.contains('profile-embedded') && !frame.contentDocument.getElementById('profileContent').hidden){
        const visible=getComputedStyle(document.querySelector('.sidebar-nav')).display!=='none';
        const active=main.classList.contains('profile-workspace-active');document.querySelector('a[href="#queue"]').click();
        resolve({visible,active,restored:!main.classList.contains('profile-workspace-active'),queueVisible:getComputedStyle(document.getElementById('queue')).display!=='none'});return;}}catch(_e){}
        if(++tries>100)reject(Error('Embedded profile did not load'));else setTimeout(check,20);}check();})`);
    assert.deepEqual(navigation,{visible:true,active:true,restored:true,queueVisible:true});
    process.stdout.write('Profile page and shared ID card rendered successfully.\n');
  } finally { window.destroy(); await new Promise(resolve=>server.close(resolve)); app.quit(); }
}
main().catch(error=>{ console.error(error); app.exit(1); });
