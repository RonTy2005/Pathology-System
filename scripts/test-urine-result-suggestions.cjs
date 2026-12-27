const { test } = require('node:test');
const assert = require('node:assert/strict');
const connection = require('../src/db/connection');
const { PERMISSIONS, ROLES } = require('../src/config/constants');

test('urine suggestions use saved results for the same test and parameter, with access checks', async () => {
  await connection.switchDatabasePath(':memory:');
  const { run } = require('../src/db/helpers');
  try {
    await run('CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT)');
    await run('CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, test_id INTEGER)');
    await run('CREATE TABLE results (id INTEGER PRIMARY KEY, visit_test_id INTEGER, parameter_name TEXT, value TEXT)');
    await run("INSERT INTO tests VALUES (1, 'Urine RE'), (2, 'Urine Culture'), (3, 'Urine RE')");
    await run('INSERT INTO visit_tests VALUES (1, 1), (2, 2), (3, 3)');
    await run("INSERT INTO results VALUES (1, 1, 'Colour', 'Light straw'), (2, 1, 'Colour', 'light straw'), (3, 1, 'Appearance / Clarity', 'Clear'), (4, 1, 'Colour', ''), (5, 2, 'Colour', 'Other test'), (6, 3, 'Colour', 'Other catalogue')");
    const { visitRouter } = require('../src/routes/visitRoutes');
    const route = visitRouter.stack.find(layer => layer.route?.path === '/urine-result-suggestions/:testId').route;
    const user = { id: 1, role: ROLES.RECEPTIONIST, permissions: [PERMISSIONS.ENTER_BLOOD_RESULTS] };
    function request(testId, requestUser = user) {
      return new Promise((resolve, reject) => {
        let index = 0;
        const req = { user: requestUser, params: { testId }, query: {} };
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; resolve(this); return this; } };
        function next(error) {
          if (error) return reject(error);
          const layer = route.stack[index++];
          if (!layer) return reject(new Error('No response'));
          Promise.resolve(layer.handle(req, res, next)).catch(reject);
        }
        next();
      });
    }
    const response = await request('1');
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body.suggestions.colour, ['light straw']);
    assert.deepEqual(response.body.suggestions.appearanceclarity, ['Clear']);
    assert.equal((await request('2')).statusCode, 404);
    assert.equal((await request('x')).statusCode, 400);
    assert.equal((await request('1', { ...user, permissions: [] })).statusCode, 403);
    await run("INSERT INTO tests VALUES (4, 'Stool OBT + RE (3 Days)')");
    await run('INSERT INTO visit_tests VALUES (4, 4)');
    await run(`INSERT INTO results VALUES
      (7,4,'Day 1 Fecal Occult Blood Result','First'),
      (8,4,'Day 2 Fecal Occult Blood Result','Second'),
      (9,4,'Day 1 Collection Date / Time','Private date'),
      (10,4,'Laboratory Interpretation / Comments','Private notes')`);
    const days = (await request('4')).body.suggestions;
    assert.deepEqual({ ...days }, { day1fecaloccultbloodresult: ['First'], day2fecaloccultbloodresult: ['Second'] });
  } finally { await connection.closeDatabase(); }
});
