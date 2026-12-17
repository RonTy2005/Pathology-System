const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const source = fs.readFileSync(path.join(__dirname, '../frontend/scripts/admin.js'), 'utf8');
  const start = source.indexOf('function formatActivityTimestamp('), end = source.indexOf('\nasync function loadDashboard()', start);
  assert.ok(start >= 0 && end > start);
  const win = new BrowserWindow({ show:false, width:1000, height:700 });
  try {
    await win.loadURL('data:text/html,<form id="trackActivityForm"><input id="trackActivityQuery"><input id="trackActivityFrom"><input id="trackActivityTo"></form><div id="trackActivityResults"></div><button id="trackActivityMore"></button><input id="trackPatientSearch"><div id="trackPatientResults"></div><div id="trackPatientDetail"></div><div id="trackPatientEvents"></div><button id="trackPatientMore"></button>');
    await win.webContents.executeJavaScript(`
      window.escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      window.currency = value => 'Rs. '+Number(value || 0).toFixed(2);
      window.API = {request:async url=>url.includes('/patients?') ? {patients:[{id:1,name:'Test <Alpha>',patient_code:'P1',phone:'1'}]} : url.includes('/patients/1') ? {patient:{id:1,name:'Test <Alpha>',patient_code:'P1',age:30,gender:'Male'},visits:[{bill_no:'B1',status:'reported',created_at:'2020-01-01T00:00:00Z',tests:'CBC',total:100,amount_due:0}],events:[{id:1,action:'report_finalized',created_at:'2026-01-01 00:00:00',full_name:'Admin',details:{reportedAt:'2020-01-03T00:00:00Z'}}],nextBefore:null} : {events:[{id:2,action:'visit_create',created_at:'2026-01-01 00:00:00',full_name:'Admin',details:{patient:'Test <Alpha>'}}],nextBefore:null}};
      ${source.slice(start,end)}
    `);
    const result = await win.webContents.executeJavaScript(`(async()=>{
      document.getElementById('trackPatientSearch').value='Test'; await searchTrackingPatients();
      document.querySelector('[data-track-patient]').click(); await new Promise(r=>setTimeout(r,30));
      await loadTrackingActivity();
      return {patient:document.getElementById('trackPatientDetail').textContent, events:document.getElementById('trackPatientEvents').textContent, activity:document.getElementById('trackActivityResults').textContent, unsafe:!!document.querySelector('alpha'), selected:document.querySelector('[data-track-patient]').classList.contains('is-selected-result-visit')};
    })()`);
    assert.match(result.patient, /Test <Alpha>/); assert.match(result.patient, /B1/); assert.match(result.patient, /CBC/);
    assert.match(result.events, /report finalized/); assert.match(result.activity, /visit create/);
    assert.equal(result.unsafe,false); assert.equal(result.selected,true);
    console.log('Admin patient tracking and activity views render safely.');
  } finally { win.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
