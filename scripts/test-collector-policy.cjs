const { test } = require('node:test');
const assert = require('node:assert/strict');

test('collector booking and due payments require the right lab, association and permissions', async () => {
  const { canCollectorAction: can } = await import('../cloud-portal/collector-policy.mjs');
  const account = { id:4, active:true, role:'agent', labId:'lab_a', permissions:['manage_patients','manage_billing','collect_due_payments'] };
  const link = { active:true, accountId:4, labId:'lab_a', associateKey:'collector-a' };
  const own = { labId:'lab_a', associateKey:'collector-a', createdByAccountId:4 };
  assert.equal(can(account, link, 'create_booking', own), true);
  assert.equal(can(account, link, 'view_own_booking', own), true);
  assert.equal(can(account, link, 'record_due_payment', own), true);
  assert.equal(can({...account,permissions:['manage_patients']}, link, 'create_booking', own), false);
  assert.equal(can({...account,permissions:['manage_billing']}, link, 'record_due_payment', own), false);
  assert.equal(can(account, link, 'record_due_payment', {...own,createdByAccountId:5}), false);
  assert.equal(can(account, link, 'create_booking', {...own,labId:'lab_b'}), false);
  assert.equal(can(account, link, 'create_booking', {...own,associateKey:'collector-b'}), false);
  assert.equal(can(account, {...link,active:false}, 'create_booking', own), false);
  assert.equal(can(account, link, 'finalize_report', own), false);
});
