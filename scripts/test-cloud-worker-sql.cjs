const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('real SQLite rejects stale uploads after an authenticated revocation', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, get } = require('../src/db/helpers');
  const objects = new Map();
  try {
    await run('CREATE TABLE portal_labs (lab_id TEXT PRIMARY KEY, credential_hash TEXT NOT NULL)');
    await run('CREATE TABLE portal_revocations (token_hash TEXT PRIMARY KEY, lab_id TEXT NOT NULL)');
    // A missing visit can still be a pending online bill.
    await run('CREATE TABLE management_collector_bookings (lab_id TEXT, bill_no TEXT, data_json TEXT, created_at INTEGER, expires_at INTEGER)');
    await run('CREATE TABLE portal_visits (token_hash TEXT PRIMARY KEY, lab_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot_hash TEXT NOT NULL, object_key TEXT NOT NULL, expires_at INTEGER, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)');
    const env = {
      ENROLL_RATE_LIMITER: { limit: async () => ({ success: true }) },
      DB: { prepare: sql => ({ bind: (...params) => ({ first: () => get(sql, params), run: async () => ({ meta: await run(sql, params) }) }) }) },
      REPORTS: {
        put: async (key, body) => objects.set(key, body),
        get: async key => objects.has(key) ? { json: async () => JSON.parse(objects.get(key)), text: async () => objects.get(key) } : null,
        head: async key => objects.has(key) ? { key } : null,
        list: async ({ prefix }) => ({ objects: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }),
        delete: async keys => { for (const key of [].concat(keys)) objects.delete(key); },
      },
    };
    const worker = (await import(pathToFileURL(path.join(__dirname, '../cloud-portal/worker.mjs')).href)).default;
    const lab = `lab_${'a'.repeat(32)}`;
    const credential = 'b'.repeat(64);
    const token = 'T'.repeat(43);
    const pendingToken = 'P'.repeat(43);
    const pending = { patientPortalToken: pendingToken, patient: { age: '7 days' } };
    await run('INSERT INTO management_collector_bookings VALUES (?,?,?,?,?)',
      [lab, 'TEST', JSON.stringify(pending), Date.now(), Date.now() + 60000]);
    const bill = await worker.fetch(new Request('https://test.example/api/patient-reports/' + pendingToken + '/bill'),
      { ...env, MANAGEMENT_ENABLED: '1' });
    assert.equal(bill.status, 200);
    assert.match(await bill.text(), /7 days ·/);
    const call = (pathname, method, body) => worker.fetch(new Request(`https://test.example${pathname}`, { method, headers: { authorization: `Bearer ${credential}` }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
    assert.equal((await call(`/internal/labs/${lab}`, 'PUT')).status, 200);
    const snapshot = { token, revision: 1, paymentComplete: true, billHtml: 'test', reports: [] };
    assert.equal((await call(`/internal/sync/${lab}`, 'POST', snapshot)).status, 200);
    const data = Buffer.alloc(5 * 1024 * 1024, 1).toString('base64');
    const transport = require('../src/services/cloudSyncTransport').createCloudSyncTransport({ endpoint: `https://test.example/internal/sync/${lab}`, credential,
      fetchImpl: (url, options) => worker.fetch(new Request(url, options), env) });
    await transport.sendSnapshot({ ...snapshot, revision: 2, reports: [
      { id: 'one', label: 'File 1', contentType: 'application/pdf', contentBase64: data },
      { id: 'two', label: 'File 2', contentType: 'application/pdf', contentBase64: data },
    ] });
    const file = await worker.fetch(new Request(`https://test.example/api/patient-reports/${token}/report?id=one`), env);
    assert.equal(file.status, 200);
    assert.equal((await file.arrayBuffer()).byteLength, 5 * 1024 * 1024);
    assert.equal((await call(`/internal/revoke/${lab}`, 'POST', { token })).status, 200);
    assert.equal(objects.size, 0);
    assert.equal((await call(`/internal/sync/${lab}`, 'POST', { ...snapshot, revision: 3 })).status, 410);
    assert.equal((await worker.fetch(new Request(`https://test.example/api/patient-reports/${token}/bill`), env)).status, 404);
  } finally { await connection.closeDatabase(); }
});

test('billing date fixes the 30-day deadline and cleanup removes cloud files without resurrection', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, get, all } = require('../src/db/helpers');
  const objects = new Map();
  try {
    await run('CREATE TABLE portal_labs (lab_id TEXT PRIMARY KEY, credential_hash TEXT NOT NULL)');
    await run('CREATE TABLE portal_revocations (token_hash TEXT PRIMARY KEY, lab_id TEXT NOT NULL)');
    await run('CREATE TABLE portal_visits (token_hash TEXT PRIMARY KEY, lab_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot_hash TEXT NOT NULL, object_key TEXT NOT NULL, expires_at INTEGER, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)');
    const env = { LAB_CREDENTIALS: JSON.stringify({ lab: 'k'.repeat(40) }),
      DB: { prepare: sql => ({ bind: (...params) => ({ first: () => get(sql, params), all: async () => ({ results: await all(sql, params) }), run: async () => ({ meta: await run(sql, params) }) }) }) },
      REPORTS: { put: async (k,v) => objects.set(k,v), get: async k => objects.has(k) ? { json: async () => JSON.parse(objects.get(k)) } : null,
        list: async ({prefix}) => ({ objects: [...objects.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key})), truncated:false }),
        delete: async keys => { for (const key of [].concat(keys)) objects.delete(key); } } };
    const module = await import(pathToFileURL(path.join(__dirname, '../cloud-portal/worker.mjs')).href);
    const token = 'R'.repeat(43), day = 86400000, now = Date.now();
    const snapshot = { token, revision:1, registeredAt:new Date(now - 29*day).toISOString(), paymentComplete:true, billHtml:'sample', reports:[{id:'report',label:'Report',html:'sample'}] };
    const upload = body => module.default.fetch(new Request('https://test.example/internal/sync/lab', {method:'POST',headers:{authorization:`Bearer ${'k'.repeat(40)}`},body:JSON.stringify(body)}), env);
    assert.equal((await upload(snapshot)).status, 200);
    const first = await get('SELECT expires_at FROM portal_visits');
    assert.equal(first.expires_at, now + day);
    await run('UPDATE portal_visits SET expires_at=expires_at+60*86400000');
    for (const table of ['management_collector_bookings','management_collection_requests']) {
      await run('CREATE TABLE '+table+'(created_at INTEGER,expires_at INTEGER)');
      await run('INSERT INTO '+table+' VALUES (?,?)',[now,now+90*day]);
    }
    const migration = require('node:fs').readFileSync(path.join(__dirname,'../cloud-portal/retention-30-days.sql'),'utf8');
    for(let i=0;i<2;i++) await new Promise((resolve,reject)=>connection.openDatabase().exec(migration,e=>e?reject(e):resolve()));
    assert.equal((await get('SELECT expires_at FROM portal_visits')).expires_at,first.expires_at);
    for(const table of ['management_collector_bookings','management_collection_requests'])
      assert.equal((await get('SELECT expires_at FROM '+table)).expires_at,now+30*day);
    const read=path=>module.default.fetch(new Request('https://test.example'+path),env);
    const missing=await read('/api/patient-reports/'+token+'/report?id=unknown');
    assert.equal(missing.status,404);
    assert.match(await missing.text(),/contact the lab/i);
    assert.equal((await upload({...snapshot, revision:2, registeredAt:new Date(now).toISOString()})).status, 200);
    assert.equal((await get('SELECT expires_at FROM portal_visits')).expires_at, first.expires_at);
    await module.cleanupExpired(env, first.expires_at);
    assert.equal(objects.size, 0);
    assert.equal(await get('SELECT * FROM portal_visits'), undefined);
    for (const path of ['/report-status.html?token='+token,'/report-status.html?token=bad','/api/patient-reports/'+token+'/bill','/api/patient-reports/'+token+'/report?id=report']) {
      const response=await read(path);
      assert.equal(response.status,404);
      assert.match(await response.text(),/contact the lab/i);
    }
    assert.equal((await upload({...snapshot, revision:3})).status, 410);
  } finally { await connection.closeDatabase(); }
});
