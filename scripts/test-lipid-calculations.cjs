const { test } = require('node:test');
const assert = require('node:assert/strict');
const { FORMULAS, evaluate } = require('../frontend/scripts/lipid-calculations');
const { applyCalculatedParameters } = require('../src/utils/resultCalculations');
const fs = require('node:fs');
const vm = require('node:vm');
const LipidCalculations = require('../frontend/scripts/lipid-calculations');

const field = (value, unit = 'mg/dL') => ({ value, unit });
const fields = (total, triglycerides, hdl, unit = 'mg/dL') => new Map([
  ['totalcholesterol', field(total, unit)], ['triglycerides', field(triglycerides, unit)], ['hdlcholesterol', field(hdl, unit)],
]);

test('Friedewald calculations enforce units, numeric inputs, boundaries and nonnegative output', () => {
  assert.equal(evaluate(FORMULAS.LDL, fields('200', '150', '50'), 'mg/dL'), 120);
  assert.equal(evaluate(FORMULAS.VLDL, fields('200', '150', '50'), 'mg/dL'), 30);
  assert.equal(evaluate(FORMULAS.NON_HDL, fields('200', '150', '50'), 'mg/dL'), 150);
  assert.equal(evaluate(FORMULAS.LDL, fields('200', '400', '50'), 'mg/dL'), null);
  assert.equal(evaluate(FORMULAS.VLDL, fields('200', '400', '50'), 'mg/dL'), null);
  assert.equal(evaluate(FORMULAS.NON_HDL, fields('200', '400', '50'), 'mg/dL'), 150);
  for (const input of [fields('200', '150x', '50'), fields('200', '-1', '50'), fields('200', '', '50'), fields('200', '150', '50', 'mmol/L')]) {
    assert.equal(evaluate(FORMULAS.LDL, input, 'mg/dL'), null);
  }
  assert.equal(evaluate(FORMULAS.LDL, fields('100', '300', '50'), 'mg/dL'), null);
  assert.equal(evaluate(FORMULAS.NON_HDL, fields('40', '100', '50'), 'mg/dL'), null);
  assert.equal(evaluate(FORMULAS.LDL, fields('200', '150', '50'), 'mmol/L'), null);
});

test('saved results calculate from entered values and retain deliberate manual overrides', () => {
  const parameters = [
    ['Total Cholesterol', null], ['Triglycerides', null], ['HDL Cholesterol', null],
    ['LDL Cholesterol', FORMULAS.LDL], ['VLDL Cholesterol', FORMULAS.VLDL], ['Non-HDL Cholesterol', FORMULAS.NON_HDL],
  ].map(([parameter_name, calculation_formula]) => ({ parameter_name, unit: 'mg/dL', entry_mode: calculation_formula ? 'calculated' : 'manual', calculation_formula, calculation_precision: 2 }));
  const input = [
    { parameter_name: 'Total Cholesterol', value: '200' }, { parameter_name: 'Triglycerides', value: '150' },
    { parameter_name: 'HDL Cholesterol', value: '50' },
  ];
  const values = rows => Object.fromEntries(rows.map(row => [row.parameter_name, row.value]));
  assert.deepEqual(values(applyCalculatedParameters(parameters, input)), {
    'Total Cholesterol': '200', Triglycerides: '150', 'HDL Cholesterol': '50',
    'LDL Cholesterol': '120.00', 'VLDL Cholesterol': '30.00', 'Non-HDL Cholesterol': '150.00',
  });
  const manual = applyCalculatedParameters(parameters, [...input, { parameter_name: 'LDL Cholesterol', value: '115', manualOverride: true }]);
  assert.equal(manual.find(row => row.parameter_name === 'LDL Cholesterol').value, '115');
  assert.equal(manual.find(row => row.parameter_name === 'LDL Cholesterol').entry_mode, 'manual');
  const invalid = applyCalculatedParameters(parameters, input.map(p => p.parameter_name === 'Triglycerides' ? {...p, value: '400'} : p));
  assert.equal(values(invalid)['LDL Cholesterol'], '');
  assert.equal(values(invalid)['VLDL Cholesterol'], '');
  assert.equal(values(invalid)['Non-HDL Cholesterol'], '150.00');
});

test('result entry recalculates in the browser and flags initially unsaved calculated values', () => {
  const source = fs.readFileSync(require.resolve('../frontend/scripts/common.js'), 'utf8');
  const fn = source.slice(source.indexOf('function attachParameterCalculations('), source.indexOf('\nfunction attachResultEntryKeyboardNavigation('));
  const context = { LipidCalculations, normalizeCalculationParameterName: name => name.toLowerCase().replace(/[^a-z0-9]/g, ''), attachResultEntryKeyboardNavigation: () => {} };
  vm.runInNewContext(fn, context);
  function row(name, value, formula = '') {
    const listeners = {};
    const input = { value, dataset: { savedResultValue: value }, classList: { add() {}, toggle() {} }, addEventListener: (name, handler) => { listeners[name] = handler; } };
    return { input, listeners, dataset: { parameterName: name, unit: 'mg/dL', entryMode: formula ? 'calculated' : 'manual', calculationFormula: formula, calculationPrecision: '2', boldLower: '', boldUpper: '' }, querySelector: selector => selector.startsWith('input') ? input : null };
  }
  const rows = [row('Total Cholesterol', '200'), row('Triglycerides', '150'), row('HDL Cholesterol', '50'), row('LDL Cholesterol', '', FORMULAS.LDL), row('VLDL Cholesterol', '', FORMULAS.VLDL), row('Non-HDL Cholesterol', '', FORMULAS.NON_HDL)];
  context.attachParameterCalculations({ querySelectorAll: selector => selector === '[data-parameter-row]' ? rows : [] });
  assert.equal(rows[3].input.value, '120.00');
  assert.equal(rows[3].input.dataset.calculationPending, 'true');
  rows[1].input.value = '400'; rows[1].listeners.input();
  assert.equal(rows[3].input.value, '');
  assert.equal(rows[4].input.value, '');
  assert.equal(rows[5].input.value, '150.00');
});

test('new and upgraded Lipid Profiles calculate by default without replacing lab customizations', async () => {
  const connection = require('../src/db/connection');
  const { initializeDatabase } = require('../src/db/init');
  const { all, run } = require('../src/db/helpers');
  await connection.switchDatabasePath(':memory:');
  try {
    const profile = () => all("SELECT p.* FROM test_parameters p JOIN tests t ON t.id=p.test_id WHERE t.name='Lipid Profile' ORDER BY display_order");
    const calculate = parameters => Object.fromEntries(applyCalculatedParameters(parameters, [
      {parameter_name:'Total Cholesterol',value:'210'},
      {parameter_name:'Triglycerides',value:'126'},
      {parameter_name:'HDL Cholesterol',value:'51'}
    ]).map(row=>[row.parameter_name,row.value]));
    await initializeDatabase();
    const original=await profile();
    const values=calculate(original);
    assert.equal(values['LDL Cholesterol'],'133.80');
    assert.equal(values['VLDL Cholesterol'],'25.20');
    assert.equal(values['Non-HDL Cholesterol'],'159.00');
    const id=original[0].test_id;
    await run("DELETE FROM app_migrations WHERE name='lipid-profile-calculations-v1'");
    await run("UPDATE test_parameters SET entry_mode='manual', calculation_formula=NULL, normal_range='Lab range' WHERE test_id=? AND calculation_formula LIKE 'LIPID_%'",[id]);
    await run("UPDATE test_parameters SET entry_mode='calculated', calculation_formula='{Total Cholesterol} - {HDL Cholesterol}' WHERE test_id=? AND parameter_name='Non-HDL Cholesterol'",[id]);
    await initializeDatabase();
    const upgraded=await profile();
    assert.deepEqual(calculate(upgraded),values);
    assert.equal(upgraded.find(row=>row.parameter_name==='LDL Cholesterol').normal_range,'Lab range');
    assert.equal(upgraded.find(row=>row.parameter_name==='Non-HDL Cholesterol').calculation_formula,'{Total Cholesterol} - {HDL Cholesterol}');
  } finally {await connection.closeDatabase();}
});
