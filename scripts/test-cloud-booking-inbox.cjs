const { test } = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3');
const { createCloudBookingInbox } = require('../src/services/cloudBookingInbox');

test('booking retries are idempotent, lab-scoped, and roll back on failure', async () => {
  const db = new sqlite3.Database(':memory:');
  const run = (sql,args=[]) => new Promise((resolve,reject) => db.run(sql,args,function(error){ error ? reject(error) : resolve({id:this.lastID,changes:this.changes}); }));
  const get = (sql,args=[]) => new Promise((resolve,reject) => db.get(sql,args,(error,row) => error ? reject(error) : resolve(row || null)));
  const transaction = async work => { await run('BEGIN IMMEDIATE'); try { const result = await work(); await run('COMMIT'); return result; } catch (error) { await run('ROLLBACK'); throw error; } };
  const labId = `lab_${'a'.repeat(32)}`;
  let fail = false;
  const applyBooking = async payload => { const row = await run('INSERT INTO visits(name) VALUES (?)', [payload.name]); if (fail) throw new Error('temporary failure'); return {patientId:row.id,visitId:row.id,billNo:`ONL-${row.id}`}; };
  try {
    await run('CREATE TABLE visits(id INTEGER PRIMARY KEY, name TEXT)');
    const inbox = createCloudBookingInbox({ expectedLabId:labId, run, get, transaction, applyBooking }); await inbox.initialize();
    const envelope = {labId,commandId:'11111111-1111-4111-8111-111111111111',type:'collector_booking_created',payload:{name:'Test Patient',items:['CBC']}};
    assert.equal((await inbox.apply(envelope)).replayed, false);
    assert.equal((await inbox.apply({...envelope,payload:{items:['CBC'],name:'Test Patient'}})).replayed, true);
    await assert.rejects(inbox.apply({...envelope,payload:{name:'Changed',items:['CBC']}}), /conflicts/);
    await assert.rejects(inbox.apply({...envelope,labId:`lab_${'b'.repeat(32)}`}), /Invalid booking/);
    fail = true;
    const next = {...envelope,commandId:'22222222-2222-4222-8222-222222222222'};
    await assert.rejects(inbox.apply(next), /temporary failure/);
    assert.equal((await get('SELECT COUNT(*) AS count FROM visits')).count, 1);
    assert.equal((await get('SELECT COUNT(*) AS count FROM cloud_booking_inbox')).count, 1);
    fail = false;
    assert.equal((await inbox.apply(next)).replayed, false);
    assert.equal((await get('SELECT COUNT(*) AS count FROM visits')).count, 2);
  } finally { await new Promise(resolve => db.close(resolve)); }
});
