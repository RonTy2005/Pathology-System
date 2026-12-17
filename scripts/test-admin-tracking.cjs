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
    for (const path of ['/tracking/activity','/tracking/patients','/tracking/patients/:id']) {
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
    assert.deepEqual(activity.body.events.map(e=>e.id),[3,2,1]);
    const previous=await request(router,'/tracking/patients/:id',admin,{params:{id:'1'},query:{before:'2'}});
    assert.deepEqual(previous.body.events.map(e=>e.id),[1]);
    for (let id = 4; id <= 55; id++) await run("INSERT INTO logs VALUES (?,1,'bulk_check','visit','10','{}','2026-12-18 09:03:00')", [id]);
    const firstPage=await request(router,'/tracking/activity',admin);
    assert.equal(firstPage.body.events.length,50);
    assert.ok(firstPage.body.nextBefore);
    const nextPage=await request(router,'/tracking/activity',admin,{query:{before:String(firstPage.body.nextBefore)}});
    assert.equal(new Set([...firstPage.body.events,...nextPage.body.events].map(e=>e.id)).size,55);
  } finally { await connection.closeDatabase(); }
});
