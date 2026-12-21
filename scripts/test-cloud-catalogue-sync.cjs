const { test } = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3');
const { createCloudCatalogueSync } = require('../src/services/cloudCatalogueSync');

test('catalogue sync requires a configured fee and retries the same revision before newer prices', async () => {
  const db = new sqlite3.Database(':memory:');
  const run = (sql, args = []) => new Promise((resolve,reject) => db.run(sql,args,function(error){error ? reject(error) : resolve({changes:this.changes});}));
  const get = (sql, args = []) => new Promise((resolve,reject) => db.get(sql,args,(error,row)=>error ? reject(error) : resolve(row)));
  let catalogue = null, online = false;
  const sent = [];
  const sync = createCloudCatalogueSync({run,get,readCatalogue:async()=>catalogue,sendSnapshot:async payload=>{sent.push(payload);if(!online) throw new Error('offline');}});
  try {
    await sync.initialize();
    assert.deepEqual(await sync.flush(), {configured:false});
    catalogue = {collectionFeePaise:5000,items:[{testKey:'cbc',name:'CBC',pricePaise:30000}]};
    await assert.rejects(sync.flush(), /offline/);
    catalogue.items[0].pricePaise = 35000;
    online = true;
    await sync.flush();
    assert.deepEqual(sent[1], sent[0]);
    assert.equal(sent[1].items[0].pricePaise, 30000);
    await sync.flush();
    assert.equal(sent[2].revision, 2);
    assert.equal(sent[2].items[0].pricePaise, 35000);
    assert.deepEqual(await sync.flush(), {unchanged:true});
  } finally { await new Promise(resolve=>db.close(resolve)); }
});
