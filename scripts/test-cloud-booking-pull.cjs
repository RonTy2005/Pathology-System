const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCloudBookingPull } = require('../src/services/cloudBookingPull');

test('booking delivery acknowledges only the committed matching bill, and safely retries lost acknowledgements', async () => {
  const labId=`lab_${'a'.repeat(32)}`;
  const booking={labId,commandId:'11111111-1111-4111-8111-111111111111',type:'collector_booking_created',payload:{billNo:'ONLINE-TEST'}};
  let pending=true, ackOnline=false, commits=0, attempts=0;
  const inbox={apply:async()=>{attempts++;if(attempts===1) commits++;return {billNo:'ONLINE-TEST',replayed:attempts>1};}};
  const pull=createCloudBookingPull({labId,inbox,receive:async()=>({booking:pending?booking:null}),acknowledge:async()=>{if(!ackOnline) throw new Error('offline');pending=false;}});
  await assert.rejects(pull.flush(),/offline/);
  assert.equal(commits,1);
  ackOnline=true;
  assert.deepEqual(await pull.flush(),{applied:1});
  assert.equal(commits,1);
  assert.equal(attempts,2);
  let acknowledged=false;
  const invalid=createCloudBookingPull({labId,inbox:{apply:async()=>({billNo:'DIFFERENT'})},receive:async()=>({booking}),acknowledge:async()=>{acknowledged=true;}});
  await assert.rejects(invalid.flush(),/does not match/);
  assert.equal(acknowledged,false);
});
