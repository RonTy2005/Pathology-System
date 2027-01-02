const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { run, get } = require('../src/db/helpers');
const { createSession, getSession } = require('../src/services/authService');
const { authRequired } = require('../src/middleware/auth');
const { PERMISSIONS, ROLES } = require('../src/config/constants');
const fs = require('node:fs');
const vm = require('node:vm');

test('registration list includes visits assigned to others and refresh failure does not mask a successful save', async () => {
  const source=fs.readFileSync(require.resolve('../frontend/scripts/reception.js'),'utf8');
  const list=source.slice(source.indexOf('async function loadRecentVisits('),source.indexOf('\nfunction openDueCollectionForVisit('));
  const refresh=source.slice(source.indexOf('async function refreshAfterRegistration('),source.indexOf('\ndocument.getElementById("visitForm").addEventListener("submit"'));
  let requested='';const calls=[];
  const context={hasPermission:p=>p==='manage_patients',getUser:()=>({role:'blood_sample_technician'}),API:{request:async url=>{requested=url;return {visits:[]};}},recentVisits:{innerHTML:''},
    loadReceptionSummary:async()=>{calls.push('summary');throw Error('offline');},loadDailyAccounts:async()=>calls.push('accounts'),reloadPatientSearch:async()=>calls.push('patients'),reloadResultsVisits:async()=>calls.push('results'),
    reloadRecentVisits:async()=>calls.push('recent'),reloadBillingVisits:async()=>calls.push('billing'),reloadCollectionVisits:async()=>calls.push('collection'),
    document:{getElementById:id=>({hidden:id!=='reception-summary'})},console:{error:()=>{}},encodeURIComponent};
  vm.runInNewContext(list+'\n'+refresh,context);
  await context.loadRecentVisits('Patient','2026-01-01','2026-12-31');
  assert.match(requested,/[?&]all=1(?:&|$)/);assert.match(requested,/dateFrom=2026-01-01/);
  await context.refreshAfterRegistration();
  assert.deepEqual(calls,['summary']);
  context.document.getElementById=id=>({hidden:id!=='new-visit'});
  await context.refreshAfterRegistration();
  assert.deepEqual(calls,['summary','recent']);
});

test('technician registration survives a denied finalization and remains searchable across assignments', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    const registrationPermissions = [PERMISSIONS.MANAGE_PATIENTS,PERMISSIONS.MANAGE_BILLING,PERMISSIONS.ENTER_BLOOD_RESULTS,PERMISSIONS.FINALIZE_REPORTS];
    const resultPermissions = [PERMISSIONS.ENTER_BLOOD_RESULTS];
    const first = await run('INSERT INTO users(username,password,role,full_name,permissions,active) VALUES (?,?,?,?,?,1)', ['fictional-first','unused',ROLES.BLOOD_SAMPLE_TECHNICIAN,'First Tech',JSON.stringify(resultPermissions)]);
    const firstUser = await get('SELECT * FROM users WHERE id=?',[first.id]);
    const adminUser=await get('SELECT * FROM users WHERE role=? LIMIT 1',[ROLES.SUPERADMIN]);
    const firstToken=await createSession(firstUser), adminToken=await createSession(adminUser);
    const app=express();app.use(express.json());app.use('/api/visits',authRequired,require('../src/routes/visitRoutes').visitRouter);app.use('/api/patients',authRequired,require('../src/routes/patientRoutes').patientRouter);app.use('/api/users',authRequired,require('../src/routes/userRoutes').userRouter);
    app.use((error,_req,res,_next)=>res.status(error.statusCode||500).json({message:error.message}));
    server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
    const request=(token,method,url,body)=>fetch(`http://127.0.0.1:${server.address().port}${url}`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const create=await request(adminToken,'POST','/api/users',{username:'fictional-register',password:'fictional-password',role:ROLES.BLOOD_SAMPLE_TECHNICIAN,fullName:'Register Tech',permissions:registrationPermissions,accessControls:{}});
    assert.equal(create.status,201);const second=(await create.json()).user;
    const secondToken=await createSession(await get('SELECT * FROM users WHERE id=?',[second.id]));
    assert.ok((await getSession(secondToken)).user.permissions.includes(PERMISSIONS.FINALIZE_REPORTS),'created technician retains finalize permission');
    const testRow=await get("SELECT id FROM tests WHERE active=1 AND name='Blood Group' LIMIT 1");assert.ok(testRow);
    const registered=await request(secondToken,'POST','/api/patients',{name:'Fictional Registration',age:30,gender:'Male',phone:'',createVisit:true,tests:[{id:testRow.id}],paymentMode:'cash'});
    assert.equal(registered.status,201);const created=await registered.json();
    const own=await (await request(secondToken,'GET','/api/visits?query=Fictional%20Registration')).json();
    assert.equal(own.visits.length,1,'a technician with blood-result permission can find pathology visits assigned to another technician');
    const all=await (await request(secondToken,'GET','/api/visits?all=1&query=Fictional%20Registration')).json();
    assert.equal(all.visits[0].id,created.visit.id,'registration view can show the saved visit');
    const assigned=await get('SELECT id,assigned_to FROM visit_tests WHERE visit_id=?',[created.visit.id]);assert.equal(assigned.assigned_to,first.id);
    const dates = {receivedAt:'2025-09-01T09:15:00.000Z', reportedAt:'2025-09-02T10:15:00.000Z'};
    const results = {visitTestId:assigned.id,parameters:[{parameter_name:'ABO Group',value:'A',unit:'',normal_range:''}]};
    const saved=await request(firstToken,'POST',`/api/visits/${created.visit.id}/results`,{...results, ...dates});
    assert.equal(saved.status,200);
    const draft = (await (await request(secondToken, 'GET', `/api/visits/${created.visit.id}`)).json()).visit;
    assert.equal(draft.report_display_received_at, dates.receivedAt);
    assert.equal(draft.report_display_reported_at, dates.reportedAt);
    assert.equal(draft.created_at, created.visit.created_at);
    assert.equal(draft.report_finalized, null);
    const denied=await request(firstToken,'POST',`/api/visits/${created.visit.id}/finalize-report`,{});assert.equal(denied.status,403);
    assert.equal((await get('SELECT COUNT(*) AS n FROM patients WHERE id=?',[created.patient.id])).n,1,'denial does not delete the patient');
    assert.equal((await get("SELECT value FROM results WHERE visit_test_id=? AND parameter_name='ABO Group'",[assigned.id])).value,'A','saved results survive denial');
    const grant=await request(adminToken,'PATCH',`/api/users/${first.id}`,{permissions:[...resultPermissions,PERMISSIONS.FINALIZE_REPORTS]});assert.equal(grant.status,200);
    assert.ok((await getSession(firstToken)).user.permissions.includes(PERMISSIONS.FINALIZE_REPORTS));
    const finalized=await request(firstToken,'POST',`/api/visits/${created.visit.id}/finalize-report`,{});
    assert.equal(finalized.status,200,JSON.stringify(await finalized.clone().json()));
    const finalDates = (await finalized.json()).report;
    assert.equal(finalDates.display_received_at, dates.receivedAt);
    assert.equal(finalDates.display_reported_at, dates.reportedAt);
    assert.equal((await get('SELECT draft_report_dates FROM visits WHERE id=?',[created.visit.id])).draft_report_dates, null);
    const locked = await request(firstToken,'POST',`/api/visits/${created.visit.id}/results`,{...results, receivedAt:null});
    assert.equal(locked.status, 403);
    assert.equal((await get('SELECT status FROM visits WHERE id=?',[created.visit.id])).status,'reported');
    const extra=await run("INSERT INTO tests(name,category,price,active) VALUES ('Zeta Test','Biochemistry',50,1)");
    const ordered=await request(secondToken,'POST','/api/patients',{name:'Order Fixture',age:30,gender:'Male',phone:'',createVisit:true,tests:[{id:extra.id},{id:testRow.id}],paymentMode:'cash'});
    assert.equal(ordered.status,201);
    const orderedVisit=(await ordered.json()).visit;
    const imaging = await run("INSERT INTO tests(name,category,price,active) VALUES ('Example CT scan','Radiology',50,1)");
    const scan = await request(secondToken, 'POST', '/api/patients', {
      name: 'Imaging Fixture', age: 35, gender: 'Female', createVisit: true, tests: [{id: imaging.id}], paymentMode: 'cash',
    });
    assert.equal(scan.status, 201);
    const summary = await request(firstToken, 'GET', '/api/visits/technician-summary');
    assert.equal(summary.status, 200);
    assert.deepEqual(await summary.json(), { todaySamples: 2, pendingReports: 1, totalReported: 1 },
      'blood overview counts each pathology visit once and excludes imaging-only visits');
    assert.equal((await request(firstToken, 'GET', '/api/visits/reception-summary')).status, 403);
    const list=await (await request(firstToken,'GET','/api/visits?query=Order%20Fixture')).json();
    assert.equal(list.visits[0].tests,'Zeta Test, Blood Group');
    const details=await (await request(firstToken,'GET','/api/visits/'+orderedVisit.id)).json();
    assert.deepEqual(details.tests.map(test=>test.test_id),[extra.id,testRow.id]);
    for (const [index, name, value] of [[1, 'Result', 'B'], [0, 'Result', 'A'], [0, 'Extra', 'C']]) {
      await run('INSERT INTO results(visit_test_id,parameter_name,value,entered_by) VALUES (?,?,?,?)',
        [details.tests[index].id, name, value, firstUser.id]);
    }
    const reopened = await (await request(firstToken, 'GET', '/api/visits/' + orderedVisit.id)).json();
    assert.deepEqual(reopened.tests.map(test => test.results.map(row => row.value)), [['A', 'C'], ['B']]);
  } finally {
    if(server)await new Promise(resolve=>server.close(resolve));
    await connection.closeDatabase();
  }
});
