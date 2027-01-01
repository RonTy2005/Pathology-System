const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  const root=path.resolve(__dirname,'../../LAB LMS page/workspace');
  const bodies=[];
  const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const json=(status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
    if(url.pathname==='/api/management/session') return json(200,{account:{id:1,username:'collector',role:'agent',permissions:['manage_patients','manage_billing']}});
    if(url.pathname==='/api/management/monitoring') return json(403,{message:'No access'});
    if(url.pathname==='/api/management/cases') return json(200,{cases:[],nextOffset:null});
    if(url.pathname==='/api/management/bill-profile') return json(200,{profile:{businessName:'Test Lab',address:'Test address',phone:'123',email:'',registrationNo:'',businessOpeningTime:'',businessClosingTime:'',businessLogoDataUrl:null}});
    if(url.pathname==='/api/management/collector-catalogue') return json(200,{labName:'Test Lab',revision:1,collectionFeePaise:5000,items:[{testKey:'test_1',name:'CBC',pricePaise:30000,active:true}]});
    if(url.pathname==='/api/management/collector-bookings' && req.method==='POST') {
      let body='';req.on('data',chunk=>{body+=chunk;});req.on('end',()=>{
        const input=JSON.parse(body);bodies.push(input);
        if(bodies.length===1 || bodies.length===3) return json(503,{message:'Try again'});
        json(201,{bookingId:input.bookingId,labName:'Test Lab',billNo:'OB-000001',patientCode:'OP-000001',patientPortalToken:'a'.repeat(64),doctorName:input.doctorName,patient:input.patient,lines:[{name:'CBC',code:'CBC',pricePaise:30000}],collectionFeePaise:input.collectionFeePaise,totalPaise:37500,amountPaidPaise:10000,duePaise:27500,createdAt:Date.now(),syncStatus:'pending'});
      });return;
    }
    if(url.pathname==='/api/management/collector-bookings' && req.method==='GET') {
      const id=url.searchParams.get('bookingId');
      if(!bodies[2] || bodies[2].bookingId!==id) return json(404,{message:'Not found'});
      return json(200,{bookingId:id,labName:'Test Lab',billNo:'ONLINE-RECOVERED',patient:bodies[2].patient,lines:[{name:'CBC',pricePaise:30000}],collectionFeePaise:7500,totalPaise:37500,amountPaidPaise:10000,duePaise:27500,paymentMode:'cash',createdAt:Date.now(),syncStatus:'pending'});
    }
    const files={'/workspace/':'index.html','/workspace/workspace.js':'workspace.js','/workspace/workspace.css':'workspace.css','/workspace/lab-bill-formatter.js':'lab-bill-formatter.js','/workspace/bwip-js-min.js':'bwip-js-min.js'};
    const name=files[url.pathname];
    if(!name) {res.writeHead(404);res.end();return;}
    res.writeHead(200,{'content-type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'});fs.createReadStream(path.join(root,name)).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  await app.whenReady();
  const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true}});
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/workspace/`);
    await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let tries=0;const timer=setInterval(()=>{if(document.querySelector('#collector-test-results .test-picker-item')){clearInterval(timer);resolve()}else if(++tries>100){clearInterval(timer);reject(new Error('Catalogue did not load'))}},50)})`);
    await win.webContents.executeJavaScript(`(()=>{const form=document.getElementById('collector-form');form.elements.patientName.value='Fictional';form.elements.doctorName.value='Dr. Example';form.elements.age.value='30';form.elements.collectionFee.value='75.00';form.elements.amountPaid.value='100.00';document.querySelector('#collector-test-results .test-picker-item').click();form.requestSubmit()})()`);
    await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let tries=0;const timer=setInterval(()=>{if(document.getElementById('collector-message').textContent.includes('uncertain')){clearInterval(timer);resolve()}else if(++tries>100){clearInterval(timer);reject(new Error(document.getElementById('collector-message').textContent))}},50)})`);
    await win.webContents.executeJavaScript(`document.getElementById('collector-form').requestSubmit()`);
    const result=await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let tries=0;const timer=setInterval(()=>{const receipt=document.getElementById('collector-receipt'),doc=receipt.querySelector('iframe')?.contentDocument;if(!receipt.hidden && doc?.querySelector('.bill-slip')){clearInterval(timer);resolve(receipt.textContent+' '+doc.body.textContent)}else if(++tries>100){clearInterval(timer);reject(new Error(document.getElementById('collector-message').textContent))}},50)})`);
    assert.equal(bodies.length,2);assert.deepEqual(bodies[0],bodies[1]);
    assert.equal(bodies[0].collectionFeePaise,7500);assert.equal(bodies[0].amountPaidPaise,10000);
    assert.equal(await win.webContents.executeJavaScript(`document.getElementById('collector-form').elements.collectionFee.value`),'','each new bill requires its own collection fee');
    assert.match(result,/Dr\. Example/);assert.match(result,/Test Lab/);assert.match(result,/Awaiting lab synchronisation/);
    const receiptLayout=await win.webContents.executeJavaScript(`(()=>{const r=document.querySelector('#collector-receipt iframe').contentDocument;return {rows:r.querySelectorAll('.items-table tbody tr').length,headers:Array.from(r.querySelectorAll('.items-table th')).map(x=>x.textContent),fit:Array.from(r.querySelectorAll('.items-table td')).every(x=>x.scrollWidth<=x.clientWidth+1),qr:!!r.querySelector('.portal-qr img')};})()`);
    assert.deepEqual(receiptLayout,{rows:1,headers:['Sr.','Services booked OB-000001','Code','Charges'],fit:true,qr:true});
    const qr=await win.webContents.executeJavaScript(`document.querySelector('#collector-receipt iframe').contentDocument.querySelector('.portal-qr img').getAttribute('src')`);
    const expectedQr=require('../src/utils/patientPortal').getPatientPortalQrUrl(`http://127.0.0.1:${server.address().port}/api/patient-reports/${'a'.repeat(64)}/bill`);
    assert.equal(qr,expectedQr,'online bill uses the same QR encoder and bill URL as the lab');
    const html=await win.webContents.executeJavaScript(`document.querySelector('#collector-receipt iframe').srcdoc`);
    assert.match(html,/OP-000001/);
    const printed=await win.webContents.executeJavaScript(`(()=>{const f=document.querySelector('#collector-receipt iframe');let called=false;f.contentWindow.print=()=>{called=true};document.getElementById('collector-print').click();return called;})()`);
    assert.equal(printed,true,'Print bill prints the lab-format document');
    const pdfWin=new BrowserWindow({show:false});await pdfWin.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
    const pdf=await pdfWin.webContents.printToPDF({pageSize:'A4',printBackground:true});pdfWin.destroy();
    assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1,'short bill fits one A4 page');
    await win.webContents.executeJavaScript(`(()=>{const f=document.getElementById('collector-form');f.elements.patientName.value='Fictional again';f.elements.collectionFee.value='75.00';f.elements.amountPaid.value='100.00';document.querySelector('#collector-test-results .test-picker-item').click();f.requestSubmit()})()`);
    await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(document.getElementById('collector-message').textContent.includes('uncertain')){clearInterval(t);resolve()}else if(++n>100){clearInterval(t);reject(Error('Booking did not become uncertain'))}},50)})`);
    await win.reload();
    await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(document.getElementById('collector-submit').textContent.includes('Check previous')){clearInterval(t);document.getElementById('collector-form').requestSubmit();resolve()}else if(++n>100){clearInterval(t);reject(Error('Recovery did not appear'))}},50)})`);
    const recovered=await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{const r=document.getElementById('collector-receipt'),doc=r.querySelector('iframe')?.contentDocument;if(!r.hidden && doc?.querySelector('.bill-slip')){clearInterval(t);resolve(doc.body.textContent)}else if(++n>100){clearInterval(t);reject(Error(document.getElementById('collector-message').textContent))}},50)})`);
    assert.match(recovered,/ONLINE-RECOVERED/);assert.equal(bodies.length,3);
    await win.setSize(390,800);
    const narrow=await win.webContents.executeJavaScript(`(async()=>{await showCollectorReceipt({labName:'Test Lab',billNo:'ONLINE-TEST-LONG',createdAt:Date.now(),patient:{name:'A long fictional patient name',age:30,gender:'unknown',phone:'',address:'A long address'},lines:Array.from({length:8},()=>({name:'A long investigation name with additional descriptive words',pricePaise:30000})),collectionFeePaise:5000,totalPaise:245000,amountPaidPaise:0,duePaise:245000,paymentMode:'cash',syncStatus:'applied'});await new Promise(resolve=>document.querySelector('#collector-receipt iframe').addEventListener('load',resolve,{once:true}));const d=document.querySelector('#collector-receipt iframe').contentDocument;return {pageFits:document.documentElement.scrollWidth<=innerWidth+1,cellsFit:Array.from(d.querySelectorAll('.items-table td')).every(x=>x.scrollWidth<=x.clientWidth+1)};})()`);
    assert.deepEqual(narrow,{pageFits:true,cellsFit:true});
    console.log('Collector workspace retries the same booking and recovers an uncertain bill after reload.');
  } finally {win.destroy();await new Promise(resolve=>server.close(resolve));app.quit();}
}
main().catch(error=>{console.error(error);app.exit(1);});
