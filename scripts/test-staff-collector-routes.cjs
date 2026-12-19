const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const connection = require('../src/db/connection');
const { initializeDatabase } = require('../src/db/init');
const { get } = require('../src/db/helpers');
const { userRouter } = require('../src/routes/userRoutes');

test('user creation checks collector rights and rolls back rejected linked accounts', async () => {
  await connection.switchDatabasePath(':memory:');
  let server;
  try {
    await initializeDatabase();
    let actor = { id: 1, role: 'na', permissions: ['manage_users'], accessControls: {} };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = actor; next(); });
    app.use('/users', userRouter);
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const post = body => fetch(`http://127.0.0.1:${server.address().port}/users`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const base = { username: 'route_staff', password: 'test-password', role: 'na', permissions: [], accessControls: {}, collectorSetup: { mode: 'new', username: 'route_collector', name: 'Test', commissionPercent: 0 } };
    assert.equal((await post(base)).status, 403);
    assert.equal(await get('SELECT id FROM users WHERE username = ?', [base.username]), undefined);
    actor = { ...actor, permissions: ['manage_users', 'manage_associates'], accessControls: { add_associate: true } };
    const createdResponse = await post(base);
    assert.equal(createdResponse.status, 201, await createdResponse.clone().text());
    const created = await createdResponse.json();
    assert.equal(created.user.collector.onlineStatus, 'pending');
    assert.equal((await get('SELECT count(*) AS count FROM staff_collector_links WHERE staff_user_id = ?', [created.user.id])).count, 1);
    assert.equal((await post({ ...base, username: 'other_user', collectorSetup: { ...base.collectorSetup, username: 'ROUTE_COLLECTOR' } })).status, 400);
    assert.equal(await get('SELECT id FROM users WHERE username = ?', ['other_user']), undefined);
    assert.equal((await post({ ...base, username: 'admin_attempt', role: 'admin', collectorSetup: null })).status, 403);
    assert.equal((await post({ ...base, username: 'ROUTE_COLLECTOR', collectorSetup: null })).status, 400);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await connection.closeDatabase();
  }
});
