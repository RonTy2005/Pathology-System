const { test } = require('node:test');
const assert = require('node:assert/strict');

test('collector bill uses lab catalogue prices and validates payments in paise', async () => {
  const { priceCollectorBooking: price } = await import('../cloud-portal/collector-pricing.mjs');
  const catalogue = [{ testKey:'cbc', name:'CBC', pricePaise:30000, active:true }, { testKey:'lft', name:'LFT', pricePaise:65025, active:true }, { testKey:'inactive', name:'Old', pricePaise:1, active:false }];
  const input = { items:[{testKey:'cbc'},{testKey:'lft'}], catalogue, amountPaidPaise:50000, paymentMode:'cash' };
  const bill = price(input);
  assert.equal(bill.totalPaise, 95025);
  assert.equal(bill.duePaise, 45025);
  assert.equal(bill.paymentStatus, 'partial');
  assert.equal(price({...input,amountPaidPaise:95025}).paymentStatus, 'paid');
  assert.equal(price({...input,amountPaidPaise:0}).paymentStatus, 'due');
  assert.throws(() => price({...input,items:[{testKey:'cbc',pricePaise:1}]}), /Invalid test/);
  assert.throws(() => price({...input,items:[{testKey:'cbc'},{testKey:'cbc'}]}), /Invalid test/);
  assert.throws(() => price({...input,items:[{testKey:'inactive'}]}), /unavailable/);
  assert.throws(() => price({...input,amountPaidPaise:95026}), /exceeds/);
  assert.throws(() => price({...input,amountPaidPaise:1.5}), /Invalid payment/);
});
