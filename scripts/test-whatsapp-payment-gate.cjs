const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ROLES, PERMISSIONS } = require('../src/config/constants');

function request(router, method, routePath, req) {
  const route = router.stack.find(layer => layer.route?.path === routePath && layer.route.methods[method])?.route;
  assert.ok(route);
  return new Promise((resolve, reject) => {
    let index = 0;
    const res = { statusCode: 200, status(n) { this.statusCode=n; return this; },
      set() { return this; }, json(data) { this.body=data; resolve(this); return this; } };
    function next(error) {
      if (error) return reject(error);
      const layer=route.stack[index++];
      if (!layer) return reject(new Error('No response'));
      Promise.resolve(layer.handle(req,res,next)).catch(reject);
    }
    next();
  });
}

test('report WhatsApp sharing requires payment and only a collection-authorized user can clear it', async () => {
  const connection=require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const {run,get}=require('../src/db/helpers');
  try {
    await require('../src/db/init').initializeDatabase();
    const admin=await get('SELECT id FROM users ORDER BY id LIMIT 1');
    await run("INSERT INTO patients (id, patient_code, name, age, gender, phone) VALUES (99991,'P-TEST','Sample',30,'Male','9876543210')");
    await run("INSERT INTO visits (id, bill_no, patient_id, subtotal, total, amount_paid, amount_due, payment_mode, payment_status, status, created_by, patient_portal_token) VALUES (99991,'DUE-TEST',99991,100,100,0,100,'cash','due','reported',?,?)",[admin.id,'x'.repeat(43)]);
    await run("INSERT INTO reports (visit_id,report_no,generated_by,finalized) VALUES (99991,'R-TEST',?,1)",[admin.id]);
    const {visitRouter}=require('../src/routes/visitRoutes');
    const sharer={ id:admin.id, role:ROLES.ADMIN, permissions:[PERMISSIONS.SHARE_WHATSAPP_PDF] };
    const collector={ id:admin.id, role:ROLES.RECEPTIONIST, permissions:[PERMISSIONS.COLLECT_DUE_PAYMENTS] };
    const make=(user,body={},query={})=>({user,body,query,params:{id:'99991'},headers:{},protocol:'http',get:()=> 'localhost:3000'});
    const status=()=>request(visitRouter,'get','/:id/report-share-status',make(sharer));
    const contact=()=>request(visitRouter,'patch','/:id/report-contact',make(sharer,{phone:'9988776655'}));
    const report=()=>request(visitRouter,'get','/:id/report',make(sharer,{}, {whatsapp:'1',pdf:'1'}));
    await assert.rejects(status(),/Clear the outstanding bill/);
    await assert.rejects(contact(),/Clear the outstanding bill/);
    await assert.rejects(report(),/Clear the outstanding bill/);
    assert.equal((await get('SELECT phone FROM patients WHERE id=99991')).phone, '9876543210');
    assert.equal((await request(visitRouter,'patch','/:id/payment',make(sharer,{amountPaid:100}))).statusCode,403);
    await request(visitRouter,'patch','/:id/payment',make(collector,{amountPaid:40,paymentMode:'cash'}));
    await assert.rejects(status(),/Clear the outstanding bill/);
    await request(visitRouter,'patch','/:id/payment',make(collector,{amountPaid:60,paymentMode:'cash'}));
    assert.equal((await status()).body.allowed,true);
    assert.equal((await contact()).body.billNo,'DUE-TEST');
    assert.equal((await report()).statusCode,200);
  } finally { await connection.closeDatabase(); }
});

test('the report action bar explains why WhatsApp is disabled for an unpaid bill', () => {
  const { buildReportHtml } = require('../src/utils/reportFormatter');
  const data = require('./audit-report-content.cjs').sampleReport({ name: 'CBC', parameters: [] });
  const html = buildReportHtml({ ...data, readOnlyView: true, showReportActions: true,
    reportActionVisitId: 1, canDownloadReportPdf: true, canShareWhatsAppPdf: true, reportSharePaymentPending: true });
  assert.match(html, /data-report-action="whatsapp" disabled/);
  assert.match(html, /Clear the outstanding bill before sharing/);
  assert.match(html, /data-report-action="download"/);
});
