const {test}=require('node:test');const assert=require('node:assert/strict');const sqlite3=require('sqlite3');
const {createCloudBillProfileSync}=require('../src/services/cloudBillProfileSync');
test('bill profile sync retries failures and uploads only when details change',async()=>{
  const db=new sqlite3.Database(':memory:');const run=(s,p=[])=>new Promise((resolve,reject)=>db.run(s,p,function(e){e?reject(e):resolve({changes:this.changes})}));
  const get=(s,p=[])=>new Promise((resolve,reject)=>db.get(s,p,(e,r)=>e?reject(e):resolve(r)));let profile={businessName:'Lab A'},calls=0;
  const sync=createCloudBillProfileSync({run,get,readProfile:async()=>profile,sendProfile:async()=>{calls++;if(calls===1)throw Error('offline')}});
  try{await sync.initialize();await assert.rejects(sync.flush(),/offline/);assert.equal((await sync.flush()).sent,true);assert.equal((await sync.flush()).unchanged,true);profile={businessName:'Lab B'};assert.equal((await sync.flush()).sent,true);assert.equal(calls,3);}
  finally{await new Promise(resolve=>db.close(resolve));}
});
