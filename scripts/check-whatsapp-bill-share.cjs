const {app,BrowserWindow}=require('electron');const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../LAB LMS page/workspace');let ready=false;
const server=http.createServer((req,res)=>{const u=new URL(req.url,'http://localhost');const json=(status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));};
 if(u.pathname==='/api/management/session')return json(200,{account:{id:1,username:'collector',role:'agent',permissions:['manage_patients','manage_billing']}});
 if(u.pathname==='/api/management/monitoring')return json(403,{});if(u.pathname==='/api/management/cases')return json(200,{cases:[],nextOffset:null});
 if(u.pathname==='/api/management/collector-catalogue')return json(200,{items:[],revision:1});if(u.pathname==='/api/management/collector-bookings')return json(200,{bookings:[]});
 if(u.pathname==='/api/management/bill-profile')return json(200,{profile:{businessName:'Test Lab',address:'',phone:'',email:'',registrationNo:'',businessOpeningTime:'',businessClosingTime:'',businessLogoDataUrl:null}});
 if(u.pathname.startsWith('/api/patient-reports/')){res.writeHead(ready?200:404,{'content-type':'text/html'});return res.end(ready?'Bill':'Not found');}
 const file={'/workspace/':'index.html','/workspace/workspace.js':'workspace.js','/workspace/workspace.css':'workspace.css','/workspace/lab-bill-formatter.js':'lab-bill-formatter.js','/workspace/bwip-js-min.js':'bwip-js-min.js'}[u.pathname];if(!file){res.writeHead(404);return res.end();}res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});fs.createReadStream(path.join(root,file)).pipe(res);
});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));await app.whenReady();const w=new BrowserWindow({show:false});try{
 await w.loadURL(`http://127.0.0.1:${server.address().port}/workspace/`);
 const bill={bookingId:'test',labName:'Test Lab',billNo:'BILL-1',patientPortalToken:'a'.repeat(64),patient:{name:'Fictional',phone:'9876543210',age:30,gender:'unknown'},lines:[{name:'CBC',pricePaise:10000}],collectionFeePaise:0,totalPaise:10000,amountPaidPaise:0,duePaise:10000,paymentMode:'cash',createdAt:Date.now(),syncStatus:'pending'};
 await w.webContents.executeJavaScript(`showCollectorReceipt(${JSON.stringify(bill)})`);
 await w.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(document.querySelector('#collector-share-status').textContent.includes('not ready')){clearInterval(t);resolve()}else if(++n>100){clearInterval(t);reject(Error('Missing pending message'))}},30)})`);
 assert.equal(await w.webContents.executeJavaScript(`document.querySelector('#collector-share-whatsapp').disabled`),true);
 ready=true;await w.webContents.executeJavaScript(`showCollectorReceipt(${JSON.stringify(bill)})`);
 await w.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(!document.querySelector('#collector-share-whatsapp').disabled){clearInterval(t);resolve()}else if(++n>100){clearInterval(t);reject(Error('Share did not become ready'))}},30)})`);
 const share=await w.webContents.executeJavaScript(`(()=>{let value;window.open=(url)=>{value=url};document.querySelector('#collector-share-whatsapp').click();return value})()`);const url=new URL(share);assert.equal(url.hostname,'wa.me');assert.equal(url.pathname,'/919876543210');assert.match(url.searchParams.get('text'),/\/api\/patient-reports\/a{64}\/bill/);assert.doesNotMatch(url.searchParams.get('text'),/Fictional|CBC/);
 await w.webContents.executeJavaScript(`showCollectorReceipt(${JSON.stringify({...bill,patient:{...bill.patient,phone:''}})})`);
 await w.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(!document.querySelector('#collector-share-whatsapp').disabled){clearInterval(t);resolve()}else if(++n>100){clearInterval(t);reject(Error('Share not ready'))}},30)})`);
 const noPhone=await w.webContents.executeJavaScript(`(()=>{let value;window.open=(url)=>{value=url};document.querySelector('#collector-share-whatsapp').click();return value})()`);assert.equal(new URL(noPhone).pathname,'/');
 console.log('WhatsApp bill sharing waits for a working link and supports patient phone or contact selection.');
 }finally{w.destroy();await new Promise(r=>server.close(r));app.quit();}})().catch(e=>{console.error(e);app.exit(1)});
