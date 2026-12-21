const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { run, get } = require('../src/db/helpers');
const { createCloudBookingImportService } = require('../src/services/cloudBookingImportService');

test('dedicated booking importer commits once and retries a lost acknowledgement', async () => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'labshield-booking-'));
  const file=path.join(directory,'test.db');
  await connection.switchDatabasePath(file);
  let service;
  try {
    await initializeDatabase();
    const user=await get('SELECT id FROM users LIMIT 1');
    const item=await get('SELECT id,name FROM tests t WHERE active=1 AND NOT EXISTS (SELECT 1 FROM test_bundle_items b WHERE b.bundle_test_id=t.id) LIMIT 1');
    const associate=await run("INSERT INTO associates(associate_code,name,associate_type,commission_percent,active) VALUES ('ASC-IMPORT','Collector','collector',0,1)");
    await run('INSERT INTO cloud_collector_identity VALUES (?,?)',[associate.id,'collector-key']);
    await run('INSERT INTO staff_collector_links(staff_user_id,associate_id,collector_username) VALUES (?,?,?)',[user.id,associate.id,'collector.import']);
    const labId=`lab_${'a'.repeat(32)}`, id='11111111-1111-4111-8111-111111111111';
    const payload={bookingId:id,billNo:`ONLINE-${id.toUpperCase()}`,createdAt:Date.now(),associateKey:'collector-key',patient:{name:'Fictional',phone:'',address:'Home',age:30,gender:'other'},lines:[{testKey:`test_${item.id}`,name:item.name,pricePaise:30000}],subtotalPaise:30000,collectionFeePaise:7500,totalPaise:37500,amountPaidPaise:10000,duePaise:27500,paymentMode:'cash',paymentStatus:'partial'};
    let pending=true, ackOnline=false, callbacks=0;
    const transport={receiveBooking:async()=>({booking:pending?{labId,commandId:id,type:'collector_booking_created',payload}:null}),
      acknowledgeBooking:async receipt=>{assert.equal(receipt.billNo,payload.billNo);if(!ackOnline) throw new Error('network unavailable');pending=false;}};
    service=await createCloudBookingImportService({databasePath:file,labId,transport,afterCommit:async token=>{assert.match(token,/^[A-Za-z0-9_-]{40,128}$/);callbacks++;}});
    await assert.rejects(service.flush(),/network unavailable/);
    assert.equal((await get('SELECT count(*) AS n FROM visits WHERE bill_no=?',[payload.billNo])).n,1);
    ackOnline=true;
    assert.deepEqual(await service.flush(),{applied:1});
    assert.equal((await get('SELECT count(*) AS n FROM visits WHERE bill_no=?',[payload.billNo])).n,1);
    assert.equal(callbacks,2);
  } finally {
    if(service) await service.close();
    await connection.closeDatabase();
    if(fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(directory);
  }
});
