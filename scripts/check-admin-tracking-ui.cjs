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
    await win.loadURL('data:text/html,<form id="trackActivityForm"><input id="trackActivityQuery"><select id="trackActivityFilter"><option value="all">All</option><option value="repeat_prints">Repeated prints</option></select><input id="trackActivityFrom"><input id="trackActivityTo"></form><div id="trackActivityResults"></div><button id="trackActivityMore"></button><form id="trackUserForm"><select id="trackUserSelect"></select><select id="trackUserFilter"><option value="all">All</option><option value="changes">Changes</option></select><input id="trackUserFrom"><input id="trackUserTo"><input id="trackUserQuery"></form><div id="trackUserResults"></div><button id="trackUserMore"></button><form id="dailyPatientReviewForm"><input id="dailyPatientReviewDate" type="date"><select id="dailyPatientReviewFilter"><option value="all">All</option><option value="attention">Attention</option></select><input id="dailyPatientReviewQuery"></form><div id="dailyPatientReviewResults"></div><button id="dailyPatientReviewMore"></button><input id="trackPatientSearch"><div id="trackPatientResults"></div><div id="trackPatientDetail"></div><div id="trackPatientEvents"></div><button id="trackPatientMore"></button>');
    await win.webContents.executeJavaScript(`
      window.escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      window.currency = value => 'Rs. '+Number(value || 0).toFixed(2);
      window.openTaskWindow = hash => { window.openedTrackingWindow = hash; };
      window.API = {request:async url=>{ window.lastTrackingUrl = url; return url.includes('/tracking/users') ? {users:[{id:2,username:'operator',full_name:'Test Operator',deleted:0},{id:999,deleted:1}]} : url.includes('/daily-patients?') ? {visits:[{resolved_patient_id:1,patient_name:'Test <Alpha>',patient_code:'P1',bill_no:'B1',registration_date:'2026-01-01 00:00:00',last_activity:'2026-01-02 00:00:00',last_user:'Admin',report_prints:2,imaging_prints:0,report_after_registration:1,backdated_registration:0,tests:'CBC'}],nextBefore:null} : url.includes('/patients?') ? {patients:[{id:1,name:'Test <Alpha>',patient_code:'P1',phone:'1'}]} : url.includes('/patients/1') ? {patient:{id:1,name:'Test <Alpha>',patient_code:'P1',age:30,gender:'Male'},visits:[{bill_no:'B1',status:'reported',created_at:'2020-01-01T00:00:00Z',tests:'CBC',total:100,amount_due:0}],events:[{id:1,action:'report_finalized',created_at:'2026-01-01 00:00:00',full_name:'Admin',details:{reportedAt:'2020-01-03T00:00:00Z'}}],nextBefore:null} : {events:[{id:2,action:'report_printed',created_at:'2026-01-01 00:00:00',full_name:'Admin',patient_name:'Test <Alpha>',bill_no:'B1',occurrence:2,details:{}}],nextBefore:null,appliedUserId:window.oldServer ? undefined : Number(new URL(url,'http://localhost').searchParams.get('userId')),appliedFilter:window.oldServer ? undefined : new URL(url,'http://localhost').searchParams.get('filter') || 'all'}; }};
      ${source.slice(start,end)}
    `);
    const result = await win.webContents.executeJavaScript(`(async()=>{
      document.getElementById('trackPatientSearch').value='Test'; await searchTrackingPatients();
      document.querySelector('[data-track-patient]').click(); await new Promise(r=>setTimeout(r,30));
      document.getElementById('dailyPatientReviewDate').value='2026-01-02'; document.getElementById('dailyPatientReviewFilter').value='attention'; await loadDailyPatientReview();
      const review=document.getElementById('dailyPatientReviewResults').textContent, reviewUrl=window.lastTrackingUrl;
      document.querySelector('[data-daily-review-patient]').click(); await new Promise(r=>setTimeout(r,30));
      await loadTrackUsers(); document.getElementById('trackUserSelect').value='2'; document.getElementById('trackUserFilter').value='changes'; document.getElementById('trackUserSelect').dispatchEvent(new Event('change', {bubbles:true})); await new Promise(r=>setTimeout(r,30));
      const userActivity=document.getElementById('trackUserResults').textContent, userUrl=window.lastTrackingUrl, deletedUserOption=document.getElementById('trackUserSelect').textContent;
      document.getElementById('trackActivityFilter').value='repeat_prints';
      document.getElementById('trackActivityFilter').dispatchEvent(new Event('change', {bubbles:true})); await new Promise(r=>setTimeout(r,30));
      const activity = document.getElementById('trackActivityResults').textContent;
      document.getElementById('trackActivityFrom').value='2026-01-01'; document.getElementById('trackActivityFrom').dispatchEvent(new Event('change', {bubbles:true})); await new Promise(r=>setTimeout(r,30));
      document.getElementById('trackActivityQuery').value='Alpha'; document.getElementById('trackActivityQuery').dispatchEvent(new Event('input', {bubbles:true})); await new Promise(r=>setTimeout(r,300));
      const url = window.lastTrackingUrl;
      window.oldServer=true; document.getElementById('trackActivityFilter').dispatchEvent(new Event('change', {bubbles:true})); await new Promise(r=>setTimeout(r,30));
      return {patient:document.getElementById('trackPatientDetail').textContent, events:document.getElementById('trackPatientEvents').textContent, activity, url, review, reviewUrl, userActivity, userUrl, deletedUserOption, openedTrackingWindow:window.openedTrackingWindow, oldServerMessage:document.getElementById('trackActivityResults').textContent, unsafe:!!document.querySelector('alpha'), selected:document.querySelector('[data-track-patient]').classList.contains('is-selected-result-visit')};
    })()`);
    assert.match(result.patient, /Test <Alpha>/); assert.match(result.patient, /B1/); assert.match(result.patient, /CBC/);
    assert.match(result.events, /report finalized/); assert.match(result.activity, /report printed/);
    assert.match(result.activity, /Occurrence 2/); assert.match(result.activity, /Test <Alpha>/); assert.match(result.url, /filter=repeat_prints/); assert.match(result.url, /from=2026-01-01/); assert.match(result.url, /q=Alpha/);
    assert.match(result.review, /Report print requests: 2/); assert.match(result.review, /Report work after registration day/); assert.match(result.reviewUrl, /date=2026-01-02/); assert.match(result.reviewUrl, /filter=attention/); assert.equal(result.openedTrackingWindow, '#window-track-patient');
    assert.match(result.userActivity, /report printed/); assert.match(result.userUrl, /userId=2/); assert.match(result.userUrl, /filter=changes/); assert.match(result.deletedUserOption, /Deleted user #999/);
    assert.match(result.oldServerMessage, /Restart the LabShield server/);
    assert.equal(result.unsafe,false); assert.equal(result.selected,true);
    console.log('Admin patient tracking and activity views render safely.');
  } finally { win.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
