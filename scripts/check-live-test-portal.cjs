const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  const credentialPath=path.join(process.env.LOCALAPPDATA,'LabShieldPortalTest','credentials.txt');
  const lines=fs.readFileSync(credentialPath,'utf8').split(/\r?\n/);
  const match=lines.find(line=>line.startsWith('test-owner: '));
  if (!match) throw new Error('Test owner account is unavailable');
  const password=match.slice('test-owner: '.length);
  await app.whenReady();
  const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,partition:`labshield-test-check-${Date.now()}`}});
  try {
    await win.loadURL('https://labsheild-test.nexorawebstudios.xyz/signin.html');
    await win.webContents.executeJavaScript(`(()=>{const f=document.querySelector('#signin-form');f.elements.username.value='test-owner';f.elements.password.value=${JSON.stringify(password)};f.requestSubmit()})()`);
    const deadline=Date.now()+30000;
    while (!win.webContents.getURL().includes('/workspace/') && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,200));
    assert.match(win.webContents.getURL(),/\/workspace\//,'test owner should reach the workspace');
    const ready=await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const timer=setInterval(()=>{const card=document.querySelector('#labs .lab');if(card){clearInterval(timer);resolve({banner:document.body.textContent.includes('TEST PORTAL'),name:document.getElementById('account').textContent,lab:card.textContent})}else if(++n>100){clearInterval(timer);reject(Error(document.getElementById('status').textContent))}},100)})`);
    assert.equal(ready.banner,true);assert.equal(ready.name,'test-owner');assert.match(ready.lab,/Fictional Test Laboratory/);
    console.log('Browser sign-in opens the marked test workspace and shows the fictional lab.');
  } finally {win.destroy();app.quit();}
}
main().catch(error=>{console.error(error.message);app.exit(1);});
