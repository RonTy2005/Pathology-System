const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
const {buildBillHtml}=require('../src/utils/billFormatter');const {sampleBill}=require('./bill-layout-fixture.cjs');
test('the online formatter produces the same bill layout and details as the lab formatter',()=>{
  const source=fs.readFileSync(path.resolve(__dirname,'../../LAB LMS page/workspace/lab-bill-formatter.js'),'utf8');const context={window:{}};vm.runInNewContext(source,context);
  const bill=sampleBill(3);bill.patientPortalUrl='';bill.businessSettings={businessName:'Fictional Lab',address:'Test address',phone:'123',email:'test@example.test',businessOpeningTime:'09:00',businessClosingTime:'18:00'};
  for (const age of [30, 0, '5 years 6 months', '7 days']) {
    bill.patient.age = age;
    assert.equal(context.window.LabShieldBillFormatter.buildBillHtml(bill),buildBillHtml(bill));
  }
});
