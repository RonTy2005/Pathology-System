const { test } = require('node:test');
const assert = require('node:assert/strict');
const connection = require('../src/db/connection');
const { run } = require('../src/db/helpers');
const { ROLES } = require('../src/config/constants');

function request(router, path, user, { query = {}, params = {} } = {}) {
  const route = router.stack.find(layer => layer.route?.path === path && layer.route.methods.get).route;
  return new Promise((resolve, reject) => {
    let index = 0;
    const res = { statusCode:200, status(code) { this.statusCode=code; return this; }, json(body) { resolve({status:this.statusCode, body}); return this; } };
    function next(error) { if (error) return reject(error); const layer=route.stack[index++]; if (!layer) return reject(Error('No response')); Promise.resolve(layer.handle({user,query,params},res,next)).catch(reject); }
    next();
  });
}

test('tracking is admin-only and patient timelines contain only linked events', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    for (const sql of [
      'CREATE TABLE users (id INTEGER PRIMARY KEY, full_name TEXT, username TEXT)',
      'CREATE TABLE patients (id INTEGER PRIMARY KEY, patient_code TEXT, name TEXT, age INTEGER, gender TEXT, phone TEXT)',
      'CREATE TABLE visits (id INTEGER PRIMARY KEY, patient_id INTEGER, bill_no TEXT, created_at TEXT, status TEXT, total REAL, amount_due REAL)',
      'CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT)',
      'CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER, test_id INTEGER, custom_test_name TEXT)',
      'CREATE TABLE reports (id INTEGER PRIMARY KEY, visit_id INTEGER)',
      'CREATE TABLE imaging_text_reports (id INTEGER PRIMARY KEY, visit_test_id INTEGER)',
      'CREATE TABLE logs (id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)',
    ]) await run(sql);
    await run("INSERT INTO users VALUES (1, 'Admin One', 'admin')");
    await run("INSERT INTO patients VALUES (1, 'P1', 'Test Alpha', 30, 'Male', '111'), (2, 'P2', 'Test Beta', 31, 'Female', '222')");
    await run("INSERT INTO visits VALUES (10,1,'BILL-A','2020-01-01T00:00:00Z','reported',100,0), (20,2,'BILL-B','2020-01-02T00:00:00Z','registered',200,100)");
    await run("INSERT INTO tests VALUES (1,'CBC')");
    await run('INSERT INTO visit_tests VALUES (101,10,1,NULL), (202,20,1,NULL)');
    await run("INSERT INTO logs VALUES (1,1,'patient_create','patient','1','{}','2026-12-18 09:00:00'), (2,1,'result_entered','visit_test','101','{\"parameterCount\":3,\"password\":\"secret\"}','2026-12-18 09:01:00'), (3,1,'visit_create','visit','20','{}','2026-12-18 09:02:00')");
    const router = require('../src/routes/dashboardRoutes').dashboardRouter;
    const admin={id:1,role:ROLES.ADMIN}, superadmin={id:2,role:ROLES.SUPERADMIN}, manager={id:3,role:ROLES.MANAGER};
    for (const path of ['/tracking/activity','/tracking/users','/tracking/patients','/tracking/patients/:id','/tracking/daily-patients']) {
      assert.equal((await request(router,path,manager,{params:{id:'1'},query:{q:'Test'}})).status,403);
      assert.equal((await request(router,path,{role:ROLES.RECEPTIONIST},{params:{id:'1'},query:{q:'Test'}})).status,403);
    }
    const search=await request(router,'/tracking/patients',admin,{query:{q:'BILL-A'}});
    assert.deepEqual(search.body.patients.map(p=>p.id),[1]);
    const detail=await request(router,'/tracking/patients/:id',superadmin,{params:{id:'1'}});
    assert.deepEqual(detail.body.events.map(e=>e.id),[2,1]);
    assert.equal(detail.body.visits[0].tests,'CBC');
    assert.deepEqual(detail.body.events[0].details,{parameterCount:3});
    assert.equal(JSON.stringify(detail.body).includes('secret'),false);
    const activity=await request(router,'/tracking/activity',admin,{query:{q:'Admin'}});
    assert.equal(activity.body.appliedFilter, 'all');
    assert.deepEqual(activity.body.events.map(e=>e.id),[3,2,1]);
    const previous=await request(router,'/tracking/patients/:id',admin,{params:{id:'1'},query:{before:'2'}});
    assert.deepEqual(previous.body.events.map(e=>e.id),[1]);
    for (let id = 4; id <= 55; id++) await run("INSERT INTO logs VALUES (?,1,'bulk_check','visit','10','{}','2026-12-18 09:03:00')", [id]);
    const firstPage=await request(router,'/tracking/activity',admin);
    assert.equal(firstPage.body.events.length,50);
    assert.ok(firstPage.body.nextBefore);
    const nextPage=await request(router,'/tracking/activity',admin,{query:{before:String(firstPage.body.nextBefore)}});
    assert.equal(new Set([...firstPage.body.events,...nextPage.body.events].map(e=>e.id)).size,55);
    await run("INSERT INTO users VALUES (2, 'Admin Two', 'admin2')");
    await run("INSERT INTO visits VALUES (30,1,'BILL-C','2026-12-01T00:00:00Z','registered',90,0)");
    await run(`INSERT INTO logs VALUES
      (56,1,'visit_create','visit','30','{"enteredRegistrationTime":"2026-12-12T08:00:00Z"}','2026-12-18 10:00:00'),
      (57,2,'result_entered','visit_test','101','{}','2026-12-18 10:01:00'),
      (58,1,'report_printed','visit','10','{}','2026-12-17 10:00:00'),
      (59,2,'report_printed','visit','10','{}','2026-12-18 10:02:00'),
      (60,1,'bill_printed','visit','10','{}','2026-12-18 10:03:00'),
      (61,1,'imaging_report_print_requested','visit_test','101','{}','2026-12-18 10:04:00'),
      (62,2,'imaging_report_print_requested','visit_test','101','{}','2026-12-18 10:05:00'),
      (63,1,'patient_delete','patient','2','{}','2026-12-18 10:06:00'),
      (64,1,'payment_collected','visit','10','{}','2026-12-18 10:07:00'),
      (65,1,'visit_create','visit','20','invalid json','2026-12-18 10:08:00')`);
    const filtered = async (filter, extra = {}) => (await request(router,'/tracking/activity',admin,{query:{filter,...extra}})).body.events;
    assert.deepEqual((await filtered('backdated')).map(e=>e.id),[56]);
    await run(`INSERT INTO logs VALUES (68,1,'report_finalized','visit','10','{"reportedAt":"2026-12-12T08:00:00Z"}','2026-12-18 10:00:00')`);
    assert.deepEqual((await filtered('backdated_reports')).map(e=>e.id),[68]);
    const repeated = await filtered('repeat_results');
    assert.deepEqual(repeated.map(e=>e.id),[57]);
    assert.equal(repeated[0].occurrence,2);
    assert.equal(repeated[0].patient_name,'Test Alpha');
    assert.equal(repeated[0].bill_no,'BILL-A');
    const prints = await filtered('repeat_prints');
    assert.deepEqual(prints.map(e=>e.id),[62,59]);
    assert.deepEqual(prints.map(e=>e.occurrence),[2,2]);
    const users = await request(router,'/tracking/users',admin);
    assert.deepEqual(users.body.users.map(user=>user.id),[1,2]);
    const userPrints = await request(router,'/tracking/activity',admin,{query:{userId:'2',filter:'repeat_prints'}});
    assert.equal(userPrints.body.appliedUserId,2);
    assert.deepEqual(userPrints.body.events.map(event=>event.id),[62,59]);
    assert.ok(userPrints.body.events.every(event=>event.user_id===2));
    const userChanges = await request(router,'/tracking/activity',superadmin,{query:{userId:'2',filter:'changes',from:'2026-12-18',to:'2026-12-18'}});
    assert.deepEqual(userChanges.body.events.map(event=>event.id),[57]);
    assert.deepEqual((await filtered('repeat_prints',{from:'2026-12-18',to:'2026-12-18',q:'BILL-A'})).map(e=>e.id),[62,59]);
    assert.deepEqual((await filtered('repeat_visits')).map(e=>e.id),[56]);
    await run("INSERT INTO patients VALUES (3, 'P3', 'test alpha', 32, 'Male', '111'), (4, 'P4', 'Test Alpha', 35, 'Male', '')");
    await run("INSERT INTO logs VALUES (66,1,'patient_create','patient','3','{}','2026-12-18 10:09:00'), (67,1,'patient_create','patient','4','{}','2026-12-18 10:10:00')");
    assert.deepEqual((await filtered('repeat_patients')).map(e=>e.id),[66]);
    assert.deepEqual((await filtered('payments')).map(e=>e.id),[64]);
    assert.deepEqual((await filtered('deletions')).map(e=>e.id),[63]);
    const daily = await request(router,'/tracking/daily-patients',admin,{query:{date:'2026-12-18'}});
    assert.equal(daily.status,200);
    const billA = daily.body.visits.find(visit => visit.bill_no === 'BILL-A');
    assert.ok(billA);
    assert.equal(billA.report_prints,2);
    assert.equal(billA.imaging_prints,2);
    assert.equal(billA.repeated_imaging_reports,'CBC (2)');
    assert.equal(billA.report_after_registration,1);
    assert.equal(billA.report_work_user,'Admin Two');
    assert.equal(billA.tests,'CBC');
    assert.equal(daily.body.visits.find(visit => visit.bill_no === 'BILL-C').backdated_registration,1);
    assert.equal(daily.body.visits.find(visit => visit.bill_no === 'BILL-C').registration_user,'Admin One');
    const repeat = await request(router,'/tracking/daily-patients',superadmin,{query:{date:'2026-12-18',filter:'repeat_prints',q:'Alpha'}});
    assert.deepEqual(repeat.body.visits.map(visit => visit.bill_no),['BILL-A']);
    const oldDay = await request(router,'/tracking/daily-patients',admin,{query:{date:'2026-12-17',filter:'repeat_prints'}});
    assert.equal(oldDay.body.visits.length,0, 'later print requests must not affect earlier reviews');
    const backdated = await request(router,'/tracking/daily-patients',admin,{query:{date:'2026-12-18',filter:'backdated_registration'}});
    assert.deepEqual(backdated.body.visits.map(visit=>visit.bill_no),['BILL-C']);
    await run(`INSERT INTO logs VALUES (69,1,'patient_delete','patient','99','{"name":"Removed Patient","patientCode":"P99"}','2026-12-18 10:11:00')`);
    const deleted = await request(router,'/tracking/daily-patients',admin,{query:{date:'2026-12-18',filter:'deleted_patients',q:'P99'}});
    assert.equal(deleted.body.visits[0].patient_name,'Removed Patient');
    assert.equal(deleted.body.visits[0].patient_deleted,1);
    for (let i=100;i<155;i++) {
      await run("INSERT INTO visits VALUES (?,1,?,'2026-12-18 09:00:00','registered',10,0)", [i,`BULK-${i}`]);
      await run("INSERT INTO logs VALUES (?,1,'visit_create','visit',?,'{}','2026-12-18 10:30:00')", [i,String(i)]);
    }
    const dailyFirst = await request(router,'/tracking/daily-patients',admin,{query:{date:'2026-12-18',q:'BULK-'}});
    assert.equal(dailyFirst.body.visits.length,50);
    assert.ok(dailyFirst.body.nextBefore);
    const dailyNext = await request(router,'/tracking/daily-patients',admin,{query:{date:'2026-12-18',q:'BULK-',before:String(dailyFirst.body.nextBefore)}});
    assert.equal(dailyNext.body.visits.length,5);
    assert.equal(new Set([...dailyFirst.body.visits,...dailyNext.body.visits].map(row => row.visit_id)).size,55);
    await run("INSERT INTO logs VALUES (156,999,'result_entered','visit_test','101','{}','2026-12-18 11:00:00')");
    const usersAfterDeletion = await request(router,'/tracking/users',admin);
    assert.ok(usersAfterDeletion.body.users.some(user=>user.id===999 && user.deleted===1));
    const deletedUserActivity = await request(router,'/tracking/activity',admin,{query:{userId:'999'}});
    assert.deepEqual(deletedUserActivity.body.events.map(event=>event.id),[156]);
    assert.equal(deletedUserActivity.body.events[0].user_id,999);
    const firstUserPage = await request(router,'/tracking/activity',admin,{query:{userId:'1'}});
    assert.equal(firstUserPage.body.events.length,50);
    assert.ok(firstUserPage.body.nextBefore);
    const secondUserPage = await request(router,'/tracking/activity',admin,{query:{userId:'1',before:String(firstUserPage.body.nextBefore)}});
    const userEvents = [...firstUserPage.body.events,...secondUserPage.body.events];
    assert.ok(userEvents.every(event=>event.user_id===1));
    assert.equal(new Set(userEvents.map(event=>event.id)).size,userEvents.length);
    const dates = { previousRegistrationTime:'2026-12-18T08:10:00Z', enteredRegistrationTime:'2026-12-16T08:10:00Z' };
    await run("INSERT INTO logs VALUES (157,2,'visit_registration_updated','visit','10',?,'2026-12-19 09:00:00')", [JSON.stringify(dates)]);
    const edits = await filtered('backdated', {from:'2026-12-19',to:'2026-12-19'});
    assert.deepEqual(edits.map(e=>e.details), [dates]);
    assert.equal((await filtered('changes'))[0].id, 157);
    assert.deepEqual(await filtered('repeat_visits', {from:'2026-12-19',to:'2026-12-19'}), []);
    const dateReview = await request(router,'/tracking/daily-patients',admin,{query:{date:'2026-12-19',filter:'backdated_registration'}});
    assert.deepEqual(dateReview.body.visits.map(row=>row.bill_no), ['BILL-A']);
    await assert.rejects(request(router,'/tracking/daily-patients',admin,{query:{date:'2026-02-30'}}),/valid review date/);
    await assert.rejects(request(router,'/tracking/activity',admin,{query:{filter:'bad'}}),/Invalid activity filter/);
    await assert.rejects(request(router,'/tracking/activity',admin,{query:{userId:'0'}}),/Invalid user/);
    await assert.rejects(request(router,'/tracking/activity',admin,{query:{from:'2026-12-19',to:'2026-12-18'}}),/From date/);
  } finally { await connection.closeDatabase(); }
});
