const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCatalogueProtection } = require('../src/db/catalogueProtection');
const connection = require('../src/db/connection');
const { run, get, all, transaction } = require('../src/db/helpers');

test('startup preserves lab prices, report formats and reference fields through catalogue migrations', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    const { initializeDatabase } = require('../src/db/init');
    await initializeDatabase();
    const test = await get("SELECT id FROM tests WHERE LOWER(code) = 'cbc' LIMIT 1");
    assert.ok(test);
    await run("UPDATE tests SET price = 713, report_body = ?, default_report_body = ? WHERE id = ?", ['Local format', 'Local default', test.id]);
    const parameter = await get('SELECT id FROM test_parameters WHERE test_id = ? ORDER BY id LIMIT 1', [test.id]);
    assert.ok(parameter);
    await run("UPDATE test_parameters SET normal_range = ?, reference_value_customized = 1, unit = ?, bold_lower_limit = ?, bold_upper_limit = ? WHERE id = ?", ['Lab reference 1-9', 'local unit', 1.7, 9.4, parameter.id]);
    const before = await all('SELECT * FROM test_parameters WHERE test_id = ? ORDER BY id', [test.id]);
    await run('INSERT INTO test_result_defaults (test_id, parameter_name, default_value) VALUES (?, ?, ?)', [test.id, before[0].parameter_name, 'Lab default']);
    await initializeDatabase();
    assert.deepEqual(await get('SELECT price, report_body, default_report_body FROM tests WHERE id = ?', [test.id]),
      { price: 713, report_body: 'Local format', default_report_body: 'Local default' });
    assert.deepEqual(await all('SELECT * FROM test_parameters WHERE test_id = ? ORDER BY id', [test.id]), before);
    assert.equal((await get('SELECT default_value FROM test_result_defaults WHERE test_id = ? AND parameter_name = ?', [test.id, before[0].parameter_name])).default_value, 'Lab default');
    assert.ok((await get('SELECT COUNT(*) AS count FROM tests')).count > 1);
  } finally { await connection.closeDatabase(); }
});

test('an interrupted catalogue migration is restored before taking a new snapshot', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    await run('CREATE TABLE tests (id INTEGER PRIMARY KEY, price REAL, report_body TEXT, default_report_body TEXT, active INTEGER)');
    await run('CREATE TABLE test_parameters (id INTEGER PRIMARY KEY AUTOINCREMENT, test_id INTEGER, parameter_name TEXT, unit TEXT, normal_range TEXT, reference_value_customized INTEGER, entry_mode TEXT, calculation_formula TEXT, calculation_precision INTEGER, display_order INTEGER)');
    await run("INSERT INTO tests VALUES (1, 850, 'My format', 'My default', 1)");
    await run("INSERT INTO test_parameters VALUES (1, 1, 'Hb', 'g/dL', 'Lab range', 1, 'manual', NULL, 2, 1)");
    const guard = createCatalogueProtection({ get, run, transaction });
    await guard.begin();
    await run("UPDATE tests SET price=10, report_body='Default', active=0");
    await run('DELETE FROM test_parameters');
    await guard.begin();
    assert.deepEqual(await get('SELECT price, report_body FROM tests'), { price:850, report_body:'My format' });
    assert.equal((await get('SELECT active FROM tests')).active, 1);
    assert.equal((await get('SELECT normal_range FROM test_parameters')).normal_range, 'Lab range');
    await guard.restore();
  } finally { await connection.closeDatabase(); }
});

test('urine culture upgrade adds missing entry fields without replacing lab settings', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    const { initializeDatabase } = require('../src/db/init');
    await initializeDatabase();
    const test = await get("SELECT id FROM tests WHERE LOWER(name) = 'urine culture' LIMIT 1");
    assert.ok(test);
    await run("DELETE FROM app_migrations WHERE name = 'urine-culture-entry-fields-v1'");
    await run('DELETE FROM test_parameters WHERE test_id = ?', [test.id]);
    await run("INSERT INTO test_parameters (test_id, parameter_name, normal_range, display_order) VALUES (?, 'Culture, Urine', 'Local range', 1)", [test.id]);
    await run("UPDATE tests SET price = 777, report_body = 'Local report note' WHERE id = ?", [test.id]);
    await initializeDatabase();
    const fields = await all('SELECT parameter_name, normal_range FROM test_parameters WHERE test_id = ? ORDER BY display_order', [test.id]);
    assert.equal(fields[0].normal_range, 'Local range');
    assert.ok(fields.some(field => field.parameter_name === 'Organism Isolated'));
    assert.ok(fields.some(field => field.parameter_name === 'Antimicrobial Susceptibility'));
    assert.deepEqual(await get('SELECT price, report_body FROM tests WHERE id = ?', [test.id]), {price:777, report_body:'Local report note'});
    await initializeDatabase();
    assert.deepEqual(await all('SELECT parameter_name, normal_range FROM test_parameters WHERE test_id = ? ORDER BY display_order', [test.id]), fields);
  } finally { await connection.closeDatabase(); }
});

test('urine routine optional fields survive catalogue restoration on an existing installation', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    const { initializeDatabase } = require('../src/db/init');
    const { getFallbackReportParameters } = require('../src/services/reportSchemaService');
    await initializeDatabase();
    const urine = await run("INSERT INTO tests (name, code, category, sample_type, report_body, price, active) VALUES ('Urine RE (Routine Examination)', 'URINE-RE-TEST', 'Biochemistry', 'Urine', '', 333, 1)");
    const oldFields = getFallbackReportParameters({name:'Urine RE'}).slice(0,-4);
    for (const [index, field] of oldFields.entries()) {
      await run('INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?,?,?,?,?,?)',
        [urine.id, field.parameterName, field.unit, index === 5 ? 'Lab reference' : field.normalRange, 'manual', index + 1]);
    }
    await initializeDatabase();
    const fields = await all('SELECT parameter_name, normal_range FROM test_parameters WHERE test_id = ? ORDER BY display_order', [urine.id]);
    assert.equal(fields.length, 34);
    assert.equal(fields[5].normal_range, 'Lab reference');
    assert.deepEqual(fields.slice(-4).map(field => field.parameter_name), ['Sediment', 'Phosphate', 'Acetone', 'Micro Organism']);
  } finally { await connection.closeDatabase(); }
});

test('standard CBC gains one ESR entry without changing lab settings or historical results', async () => {
  await connection.switchDatabasePath(':memory:');
  try {
    const { initializeDatabase } = require('../src/db/init');
    await initializeDatabase();
    const cbc = await get("SELECT id FROM tests WHERE code = 'CBC' LIMIT 1");
    assert.ok(cbc);
    await run("DELETE FROM app_migrations WHERE name = 'standard-cbc-esr-entry-v1'");
    await run("DELETE FROM test_parameters WHERE test_id = ? AND LOWER(parameter_name) LIKE 'esr%'", [cbc.id]);
    await run("UPDATE tests SET price = 881, report_body = '' WHERE id = ?", [cbc.id]);
    await run("UPDATE test_parameters SET normal_range = 'Local reference', unit = 'local unit' WHERE test_id = ? AND parameter_name = 'Hb(Haemoglobin)'", [cbc.id]);
    const before = await all('SELECT parameter_name, normal_range, unit, display_order FROM test_parameters WHERE test_id = ? ORDER BY id', [cbc.id]);
    await initializeDatabase();
    const fields = await all('SELECT parameter_name, normal_range, unit, display_order FROM test_parameters WHERE test_id = ? ORDER BY id', [cbc.id]);
    assert.deepEqual(fields.slice(0, before.length), before);
    assert.deepEqual(fields.at(-1), { parameter_name: 'ESR, 1st hour (Westergren method)', normal_range: '', unit: 'mm/hr', display_order: 15 });
    assert.equal((await get('SELECT price FROM tests WHERE id = ?', [cbc.id])).price, 881);
    await initializeDatabase();
    assert.deepEqual(await all('SELECT parameter_name, normal_range, unit, display_order FROM test_parameters WHERE test_id = ? ORDER BY id', [cbc.id]), fields);
  } finally { await connection.closeDatabase(); }
});
