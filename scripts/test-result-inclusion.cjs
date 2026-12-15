const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyCalculatedParameters } = require('../src/utils/resultCalculations');
const { buildReportHtml } = require('../src/utils/reportFormatter');
const { sampleReport } = require('./audit-report-content.cjs');

test('inclusion persists independently of the value and calculations', () => {
  const rows = applyCalculatedParameters([
    {parameter_name:'Source', entry_mode:'manual'},
    {parameter_name:'Calculated', entry_mode:'calculated', calculation_formula:'{Source} * 2'},
  ], [
    {parameter_name:'Source', value:'5', include_in_report:false},
    {parameter_name:'Calculated', include_in_report:true},
  ]);
  assert.equal(rows[0].include_in_report, 0);
  assert.equal(rows[0].value, '5');
  assert.equal(rows[1].value, '10.00');
  assert.equal(rows[1].include_in_report, 1);
  assert.equal(applyCalculatedParameters([{parameter_name:'Old'}], [])[0].include_in_report, 1);
});

test('custom test layout omits unchecked parameter rows', () => {
  const report = sampleReport({name:'KFT', code:'KFT', category:'blood', sample_type:'Serum', parameters:[
    {parameter_name:'Urea', value:'123.45', include_in_report:0},
    {parameter_name:'Creatinine', value:'0.98', include_in_report:1},
  ]});
  const html = buildReportHtml(report);
  const table = html.match(/<table class="results-table">[\s\S]*?<\/table>/)?.[0];
  assert.ok(table);
  assert.doesNotMatch(table, /Urea|123\.45/);
  assert.match(table, /Creatinine/);
  assert.match(table, /0\.98/);
});
