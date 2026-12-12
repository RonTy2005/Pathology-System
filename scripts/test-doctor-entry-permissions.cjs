const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PERMISSIONS } = require('../src/config/constants');

test('doctor management and registration use their respective permissions', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run } = require('../src/db/helpers');
  try {
    await run('CREATE TABLE doctors (id INTEGER PRIMARY KEY, name TEXT, phone TEXT, specialization TEXT, commission_percent REAL, commission_rules TEXT, active INTEGER, created_at TEXT)');
    await run('CREATE TABLE logs (user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)');
    const { doctorRouter } = require('../src/routes/doctorRoutes');
    async function create(user, body) {
      const route = doctorRouter.stack.find((layer) => layer.route?.path === '/' && layer.route.methods.post).route;
      return new Promise((resolve, reject) => {
        let index = 0;
        const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.body = data; resolve(this); return this; } };
        const next = (error) => {
          if (error) return reject(error);
          const handler = route.stack[index++];
          if (!handler) return reject(new Error('No response'));
          Promise.resolve(handler.handle({ user, body }, response, next)).catch(reject);
        };
        next();
      });
    }
    const registrar = { id: 1, permissions: [PERMISSIONS.MANAGE_PATIENTS], accessControls: {} };
    const manager = { id: 2, permissions: [PERMISSIONS.MANAGE_DOCTORS], accessControls: {} };
    assert.equal((await create(registrar, { name: 'Doctor One', isAutoCreate: true })).statusCode, 201);
    assert.equal((await create(registrar, { name: 'Doctor One', isAutoCreate: true })).body.created, false);
    assert.equal((await create(registrar, { name: 'Doctor Two' })).statusCode, 403);
    assert.equal((await create(manager, { name: 'Doctor Two' })).statusCode, 201);
    assert.equal((await create({ id: 3, permissions: [], accessControls: {} }, { name: 'Doctor Three', isAutoCreate: true })).statusCode, 403);
  } finally {
    await connection.closeDatabase();
  }
});
