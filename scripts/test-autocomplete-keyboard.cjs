const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { searchCatalogue } = require('../frontend/scripts/catalogueSearch');

test('Hb suggestions put standalone haemoglobin before profiles, HbA1c and unrelated prefixes', () => {
  const panels = [
    { name: 'Hb + DLC + ESR', is_bundle: 1 },
    { name: 'Hb Electrophoresis' },
    { name: 'HbA1c' },
    { name: 'HBsAg' },
    { name: 'Anti-HBs' },
  ];
  for (const name of ['Hb(Haemoglobin)', 'Hb (Hemoglobin)', 'Haemoglobin (Hb)', 'Hemoglobin', 'Hb']) {
    const tests = [...panels, { name, code: 'LOCAL' }];
    const matches = searchCatalogue(tests, ' hB ');
    assert.equal(matches[0].name, name);
    assert.equal(matches.length, tests.length);
    assert.deepEqual(searchCatalogue(tests, 'hba1c'), [{ name: 'HbA1c' }]);
    assert.equal(tests[0], panels[0]);
  }
});

test('registration and visit editing receive standalone Hb first from the seeded catalogue', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  try {
    await require('../src/db/init').initializeDatabase();
    const { testRouter } = require('../src/routes/testRoutes');
    const route = testRouter.stack.find(layer => layer.route?.path === '/' && layer.route.methods.get).route;
    const search = query => new Promise((resolve, reject) =>
      route.dispatch({ method: 'GET', query: { query } }, { json: resolve }, reject));
    const { tests } = await search('hb');
    assert.equal(tests[0].name, 'Hb(Haemoglobin)');
    assert.ok(tests.some(test => test.is_bundle && test.name.startsWith('Hb +')));
    assert.ok(tests.some(test => test.name.startsWith('HbA1c')));
    await require('../src/db/helpers').run("UPDATE tests SET name = 'Haemoglobin', code = 'LOCAL' WHERE id = ?", [tests[0].id]);
    assert.equal((await search(' HB ')).tests[0].id, tests[0].id);
  } finally {
    await connection.closeDatabase();
  }
});

test('doctor, test and patient suggestion lists support arrow-key navigation and Enter selection', () => {
  const common = fs.readFileSync(path.resolve(__dirname, '../frontend/scripts/common.js'), 'utf8');
  const reception = fs.readFileSync(path.resolve(__dirname, '../frontend/scripts/reception.js'), 'utf8');

  assert.match(common, /function bindAutocompleteKeyboardNavigation\(input, container, options = \{\}\)/);
  assert.match(common, /event\.key === "ArrowDown" \|\| event\.key === "ArrowUp"/);
  assert.match(common, /event\.key === "Enter" && activeIndex >= 0/);
  assert.match(common, /selected\.click\(\)/);
  assert.match(reception, /bindAutocompleteKeyboardNavigation\(doctorSearch, doctorResults\)/);
  assert.match(reception, /bindAutocompleteKeyboardNavigation\(testSearch, testResults\)/);
  assert.match(reception, /bindAutocompleteKeyboardNavigation\(editTestSearch, editTestResults\)/);
  assert.match(reception, /bindAutocompleteKeyboardNavigation\(editDoctorSearch, editDoctorResults\)/);
  assert.match(reception, /bindAutocompleteKeyboardNavigation\(patientNameInput, patientNameResults\)/);
  assert.match(reception, /if \(event\.defaultPrevented\) return;\s*if \(event\.key !== "Enter"\) return;/);
});

test('automatically calculated result fields remain editable and preserve a technician override', () => {
  const common = fs.readFileSync(path.resolve(__dirname, '../frontend/scripts/common.js'), 'utf8');
  const reception = fs.readFileSync(path.resolve(__dirname, '../frontend/scripts/reception.js'), 'utf8');
  const technician = fs.readFileSync(path.resolve(__dirname, '../frontend/scripts/technician.js'), 'utf8');

  assert.doesNotMatch(common, /input\.readOnly\s*=\s*true;\s*\n\s*input\.classList\.add\("auto-calculated-input"\)/);
  assert.match(common, /row\.dataset\.manualOverride\s*=\s*"true"/);
  assert.match(common, /if \(row\.dataset\.manualOverride === "true"\) return;/);
  assert.match(reception, /manualOverride: row\.dataset\.manualOverride === "true"/);
  assert.match(technician, /manualOverride: row\.dataset\.manualOverride === "true"/);
});
