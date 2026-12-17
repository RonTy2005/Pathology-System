const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PERMISSIONS, ROLES } = require('../src/config/constants');
const { testRouter } = require('../src/routes/testRoutes');

function routeFor(method, routePath) {
  const route = testRouter.stack.find(layer => layer.route?.path === routePath && layer.route.methods[method])?.route;
  assert.ok(route, `${method.toUpperCase()} ${routePath} exists`);
  return route;
}

test('a user assigned Test Catalogue access opens the catalogue in their existing workspace', () => {
  const common = fs.readFileSync(path.join(__dirname, '../frontend/scripts/common.js'), 'utf8');
  const legacyCatalogue = fs.readFileSync(path.join(__dirname, '../frontend/test-catalog.html'), 'utf8');
  const reception = fs.readFileSync(path.join(__dirname, '../frontend/reception.html'), 'utf8');
  const receptionLogic = fs.readFileSync(path.join(__dirname, '../frontend/scripts/reception.js'), 'utf8');
  const admin = fs.readFileSync(path.join(__dirname, '../frontend/admin.html'), 'utf8');
  const adminLogic = fs.readFileSync(path.join(__dirname, '../frontend/scripts/admin.js'), 'utf8');
  const definition = common.match(/function getRoleHome\(role, user\) \{[\s\S]*?\n\}(?=\s*function currency)/)?.[0];
  assert.ok(definition);
  const scope = vm.createContext({});
  vm.runInContext(definition, scope);
  assert.equal(scope.getRoleHome(ROLES.NA, { permissions: [PERMISSIONS.MANAGE_TESTS] }), 'reception.html#test-catalog');
  assert.equal(scope.getRoleHome(ROLES.NA, { permissions: [] }), 'profile.html');
  assert.match(legacyCatalogue, /window\.location\.replace\("admin\.html#window-test-catalog"\)/);
  assert.match(common, /link\.href = "#test-catalog"/);
  assert.match(common, /link\.dataset\.testCatalogLauncher = "true"/);
  assert.match(common, /link\.textContent = "Test Catalogue"/);
  assert.match(common, /!window\.location\.pathname\.endsWith\("reception\.html"\)/);
  assert.match(reception, /id="navTestCatalog"/);
  assert.match(reception, /id="test-catalog" class="panel reception-catalogue-workspace"/);
  assert.match(reception, /id="receptionTestCatalogueFrame"/);
  assert.match(receptionLogic, /navTestCatalog\.href = "#test-catalog"/);
  assert.match(receptionLogic, /"#test-catalog": document\.getElementById\("test-catalog"\)/);
  assert.match(receptionLogic, /catalogueFrame\.src = "admin\.html\?catalogOnly=1#window-test-catalog"/);
  assert.match(receptionLogic, /href === "#test-catalog" && hasPermission\("manage_tests"\)/);
  assert.match(admin, /href="#window-test-catalog" id="adminTestCatalogLink" hidden>Test Catalogue/);
  assert.match(adminLogic, /\["manage_tests", "Test Catalogue"\]/);
  assert.match(adminLogic, /if \(hash === "#window-test-catalog"\) return canManageTests\(\);/);
  assert.match(adminLogic, /if \(isCatalogueWorkspaceUser\(\)\) return false;/);
  assert.match(adminLogic, /renderTestList\(testCatalogSearch\?\.value \|\| ""\)/);
  assert.doesNotMatch(admin, /Open full test builder/);
});

test('every catalogue action and both previews require manage_tests, regardless of role', () => {
  for (const [method, routePath] of [
    ['post', '/builder-report-preview'], ['get', '/:id/sample-report'], ['get', '/:id/sample-report-status'],
    ['post', '/'], ['post', '/import'], ['put', '/:id'], ['delete', '/:id'],
  ]) {
    const route = routeFor(method, routePath);
    assert.equal(route.stack.length, 2, `${method} ${routePath} has only a permission guard before its handler`);
    const guard = route.stack[0].handle;
    let reached = false;
    const allowed = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() {} };
    guard({ user: { role: ROLES.NA, permissions: [PERMISSIONS.MANAGE_TESTS] } }, allowed, () => { reached = true; });
    assert.equal(reached, true, `${method} ${routePath} accepts the assigned permission`);
    reached = false;
    const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() {} };
    guard({ user: { role: ROLES.ADMIN, permissions: [] } }, denied, () => { reached = true; });
    assert.equal(reached, false);
    assert.equal(denied.statusCode, 403);
  }
});

test('a manage_tests-only user can change a catalogue price without other permissions', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { run, get } = require('../src/db/helpers');
  try {
    await run('CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT UNIQUE, code TEXT UNIQUE, category TEXT, sample_type TEXT, price REAL, turnaround_hours INTEGER, report_body TEXT, active INTEGER)');
    await run('CREATE TABLE test_parameters (test_id INTEGER, parameter_name TEXT, unit TEXT, normal_range TEXT, reference_value_customized INTEGER NOT NULL DEFAULT 0, entry_mode TEXT, calculation_formula TEXT, calculation_precision INTEGER, display_order INTEGER, bold_lower_limit REAL, bold_upper_limit REAL)');
    await run('CREATE TABLE logs (user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)');
    await run("INSERT INTO tests (id,name,price,active) VALUES (1,'Sample Test',100,1)");
    await run("INSERT INTO tests (id,name,price,active) VALUES (2,'Another uncoded test',100,1)");
    await run("INSERT INTO test_parameters (test_id,parameter_name,bold_lower_limit,bold_upper_limit) VALUES (1,'Result',0,9)");

    const route = routeFor('put', '/:id');
    const request = (user, parameter = { parameterName: 'Result', unit: '', normalRange: '' }) => new Promise((resolve, reject) => {
      let index = 0;
      const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; resolve(this); return this; },
      };
      const req = {
        user, params: { id: '1' },
        body: { name: 'Sample Test', code: '', category: 'Lab', sampleType: 'Serum', price: 275,
          turnaroundHours: 24, active: true, parameters: [parameter], reportBody: '' },
      };
      function next(error) {
        if (error) return reject(error);
        const layer = route.stack[index++];
        if (!layer) return reject(new Error('Route did not send a response'));
        Promise.resolve(layer.handle(req, response, next)).catch(reject);
      }
      next();
    });

    const denied = await request({ id: 2, role: ROLES.ADMIN, permissions: [] });
    assert.equal(denied.statusCode, 403);
    assert.equal((await get('SELECT price FROM tests WHERE id=1')).price, 100);

    const saved = await request({ id: 3, role: ROLES.NA, permissions: [PERMISSIONS.MANAGE_TESTS] });
    assert.equal(saved.statusCode, 200);
    assert.equal((await get('SELECT price FROM tests WHERE id=1')).price, 275);
    assert.deepEqual(await get('SELECT bold_lower_limit,bold_upper_limit FROM test_parameters WHERE test_id=1'), {bold_lower_limit:0, bold_upper_limit:9});
    await request({ id: 3, role: ROLES.NA, permissions: [PERMISSIONS.MANAGE_TESTS] }, { parameterName: 'Result', normalRange:'Printed interval', boldLowerLimit:'-1.5', boldUpperLimit:'6.25' });
    assert.deepEqual(await get('SELECT normal_range,bold_lower_limit,bold_upper_limit FROM test_parameters WHERE test_id=1'), {normal_range:'Printed interval', bold_lower_limit:-1.5, bold_upper_limit:6.25});
    await assert.rejects(request({ id: 3, role: ROLES.NA, permissions: [PERMISSIONS.MANAGE_TESTS] }, { parameterName:'Result', boldLowerLimit:'8', boldUpperLimit:'2' }), /lower limit/);
    assert.deepEqual(await get('SELECT bold_lower_limit,bold_upper_limit FROM test_parameters WHERE test_id=1'), {bold_lower_limit:-1.5, bold_upper_limit:6.25});
    assert.equal((await get('SELECT code FROM tests WHERE id=1')).code, null, 'blank catalogue codes stay NULL so uncoded tests can be edited safely');
    assert.equal((await get('SELECT action FROM logs WHERE entity_id=?', ['1'])).action, 'test_update');
  } finally {
    await connection.closeDatabase();
  }
});
