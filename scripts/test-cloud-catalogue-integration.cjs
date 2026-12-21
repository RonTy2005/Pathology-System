const { test } = require('node:test');
const assert = require('node:assert/strict');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { run, get, all, transaction } = require('../src/db/helpers');
const { startCloudSyncService } = require('../src/services/cloudSyncService');

test('local prices synchronize without a configured fee and retain a configured default', async () => {
  await connection.switchDatabasePath(':memory:');
  let service;
  const calls=[];
  const fetchImpl=async (url,options)=>{
    calls.push({url,method:options.method,body:JSON.parse(options.body)});
    return {ok:true,status:200,json:async()=>url.includes('/internal/staff-preflight/') ? {status:'username_conflict'} : url.includes('/internal/collector-link/') ? {linked:true} : {}};
  };
  try {
    await initializeDatabase();
    service=await startCloudSyncService({run,get,all,transaction,portalUrl:'https://example.test',dependencies:{},buildSnapshot:async()=>null,fetchImpl,enableManagementMonitoring:true,intervalMs:600000});
    await service.flush();
    await new Promise(resolve=>setTimeout(resolve,50));
    const initial=calls.find(call=>call.url.includes('/internal/collector-catalogue/'));
    assert.ok(initial,'catalogue is published even without a default fee');
    assert.equal(initial.body.collectionFeePaise,0);
    await run('UPDATE collector_settings SET collection_fee_paise = 7500 WHERE id = 1');
    await service.retryNow();
    const published=calls.filter(call=>call.url.includes('/internal/collector-catalogue/')).at(-1);
    assert.ok(published, (await service.status()).catalogue.message);
    assert.equal(published.method,'PUT');
    assert.equal(published.body.collectionFeePaise,7500);
    assert.ok(published.body.items.length > 0);
    assert.ok(published.body.items.every(item => Number.isSafeInteger(item.pricePaise) && item.pricePaise >= 0));
    const employee = await run("INSERT INTO users(username,password,role,full_name,permissions,access_controls,active) VALUES ('staff_sync_test','secret-not-for-cloud','na','Test','[]','{}',1)");
    assert.equal(service.checkStaffIdentity,undefined,'offline staff identities are not synchronized by default');
    const associate=await run("INSERT INTO associates(associate_code,name,associate_type,commission_percent,active) VALUES ('ASC-SYNC','Collector','collector',0,1)");
    const collectorKey='22222222-2222-4222-8222-222222222222';
    await run('INSERT INTO cloud_collector_identity VALUES (?,?)',[associate.id,collectorKey]);
    await run('INSERT INTO staff_collector_links(staff_user_id,associate_id,collector_username) VALUES (?,?,?)',[employee.id,associate.id,'collector.sync']);
    assert.deepEqual(await service.linkOnlineCollector(employee.id),{linked:true});
    const link=calls.find(call=>call.url.includes('/internal/collector-link/'));
    assert.deepEqual(link.body,{collectorUsername:'collector.sync',sourceAssociateKey:collectorKey});
  } finally { service?.stop(); await connection.closeDatabase(); }
});
