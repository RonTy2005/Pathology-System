const { test } = require('node:test');
const assert = require('node:assert/strict');
const { testRouter } = require('../src/routes/testRoutes');
const { switchDatabasePath, closeDatabase } = require('../src/db/connection');
const { run, get } = require('../src/db/helpers');

function invoke(method, path, req) {
  const route = testRouter.stack.find(l => l.route?.path === path && l.route.methods[method]).route;
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { resolve({ status: this.statusCode, body }); } };
    let i = 0;
    function next(error) { if (error) return reject(error); const layer = route.stack[i++]; if (!layer) return reject(Error('No response')); Promise.resolve(layer.handle(req, res, next)).catch(reject); }
    next();
  });
}

test('catalogue permission controls defaults, and ordinary edits preserve them', async () => {
  await switchDatabasePath(':memory:');
  try {
    await run('CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT UNIQUE, code TEXT UNIQUE, category TEXT, sample_type TEXT, price REAL, turnaround_hours INTEGER, report_body TEXT, active INTEGER)');
    await run('CREATE TABLE test_parameters (id INTEGER PRIMARY KEY, test_id INTEGER, parameter_name TEXT, unit TEXT, normal_range TEXT, reference_value_customized INTEGER DEFAULT 0, entry_mode TEXT, calculation_formula TEXT, calculation_precision INTEGER, display_order INTEGER, bold_lower_limit REAL, bold_upper_limit REAL)');
    await run('CREATE TABLE test_result_defaults (test_id INTEGER, parameter_name TEXT COLLATE NOCASE, default_value TEXT, PRIMARY KEY(test_id, parameter_name))');
    await run('CREATE TABLE logs (user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)');
    await run("INSERT INTO tests VALUES(1,'CBC','CBC','Blood','Blood',100,24,'',1)");
    const body = { name:'CBC', code:'CBC', category:'Blood', sampleType:'Blood', price:100, turnaroundHours:24, active:true, parameters:[{parameterName:'Haemoglobin',defaultResult:'14.5'}, {parameterName:'Calculated',entryMode:'calculated',defaultResult:'7'}] };
    const request = permissions => ({ user:{id:1,role:'na',permissions}, params:{id:'1'},body });
    assert.equal((await invoke('put','/:id',request([]))).status,403);
    assert.equal(await get('SELECT * FROM test_result_defaults'),undefined);
    assert.equal((await invoke('put','/:id',request(['manage_tests']))).status,200);
    assert.equal((await get('SELECT default_value FROM test_result_defaults WHERE test_id=1')).default_value,'14.5');
    assert.equal(await get("SELECT * FROM test_result_defaults WHERE parameter_name='Calculated'"),undefined);
    delete body.parameters[0].defaultResult; delete body.parameters[1].defaultResult;
    await invoke('put','/:id',request(['manage_tests']));
    assert.equal((await get('SELECT default_value FROM test_result_defaults WHERE test_id=1')).default_value,'14.5');
    body.parameters[0].defaultResult = '';
    await invoke('put','/:id',request(['manage_tests']));
    assert.equal(await get('SELECT * FROM test_result_defaults WHERE test_id=1'),undefined);
  } finally { await closeDatabase(); }
});
