const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyCalculatedParameters, isOutsideBoldLimits, parseSimpleReferenceLimits } = require('../src/utils/resultCalculations');
const { buildReportHtml } = require('../src/utils/reportFormatter');
const { sampleReport } = require('./audit-report-content.cjs');

test('automatic bold limits are optional, inclusive, and apply only to numeric values', () => {
  assert.equal(isOutsideBoldLimits('0', 0, 10), false);
  assert.equal(isOutsideBoldLimits('10', 0, 10), false);
  assert.equal(isOutsideBoldLimits('-0.1', 0, 10), true);
  assert.equal(isOutsideBoldLimits('10.01', 0, 10), true);
  assert.equal(isOutsideBoldLimits('100', null, null), false);
  assert.equal(isOutsideBoldLimits('<2', 0, 10), false);
  assert.equal(isOutsideBoldLimits('High', 0, 10), false);
  assert.deepEqual(parseSimpleReferenceLimits('-2.5 - 8.7'), {lower:-2.5, upper:8.7});
  assert.deepEqual(parseSimpleReferenceLimits('≤ 200.00'), {lower:null, upper:200});
  assert.equal(parseSimpleReferenceLimits('< 200.00'), null);
  assert.equal(parseSimpleReferenceLimits('Male: 1 - 5; Female: 2 - 6'), null);
});

test('configured direction controls report colour and weight independently of printed range', () => {
  const parameters = [
    {parameter_name:'Low Result', value:'2', range_direction:'low', auto_bold:1},
    {parameter_name:'High Result', value:'8', range_direction:'high', auto_bold:1},
    {parameter_name:'Normal Result', value:'5', range_direction:'normal', auto_bold:0},
  ];
  const html = buildReportHtml(sampleReport({name:'Lab thresholds', category:'blood', parameters}));
  assert.match(html, /color:#1976d2;font-weight:700">2/);
  assert.match(html, /color:#d32f2f;font-weight:700">8/);
  assert.match(html, /color:#000000;font-weight:400">5/);
});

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
  assert.match(html, /class="kft-advice"/);
  assert.match(html, /KDIGO guideline/);
  assert.doesNotMatch(html, /123\.45/);
});

test('unchecked parameters retain the blood group notes and custom description', () => {
  const report = sampleReport({name:'Blood Group', code:'BLOODGROUP', category:'blood', sample_type:'Blood',
    report_body:'A custom description for this test.', parameters:[
      {parameter_name:'ABO Group', value:'HIDDEN_RESULT_98765', include_in_report:0},
      {parameter_name:'Rh Factor', value:'Positive', include_in_report:1},
    ]});
  const html = buildReportHtml(report);
  assert.match(html, /class="blood-group-notes"/);
  assert.match(html, /A custom description for this test/);
  assert.doesNotMatch(html, /HIDDEN_RESULT_98765/);
  assert.match(html, /Positive/);
});

test('automatic range labels are omitted while results and clinical notes remain', () => {
  const html = buildReportHtml(sampleReport({name:'Lipid Profile', category:'blood', sample_type:'Serum', parameters:[
    {parameter_name:'Total Cholesterol', value:'220', unit:'mg/dL', normal_range:'< 200'},
    {parameter_name:'Triglycerides', value:'510', unit:'mg/dL', normal_range:'< 150'},
    {parameter_name:'HDL Cholesterol', value:'30', unit:'mg/dL', normal_range:'> 40'},
  ]}));
  assert.match(html, />220<\/span>/);
  assert.match(html, />510<\/span>/);
  assert.match(html, />30<\/span>/);
  assert.doesNotMatch(html, /class="[^"]*lipid-status[^\"]*">(?:Borderline |Very )?(?:High|Low)/i);
  assert.match(html, /lipid-method/);

  const manual = buildReportHtml(sampleReport({name:'Test with manual finding', category:'blood', parameters:[
    {parameter_name:'Finding', value:'High', normal_range:'', unit:''},
  ]}));
  assert.match(manual, />High<\/td>/);
});

test('manual result bold survives calculation and affects only the selected result', () => {
  const input = [
    {parameter_name:'Urea', value:'5', value_bold:true},
    {parameter_name:'Creatinine', value:'5', value_bold:false},
  ];
  const saved = applyCalculatedParameters([], input);
  assert.equal(saved[0].value, '5');
  assert.equal(saved[0].value_bold, 1);
  assert.equal(saved[1].value_bold, 0);
  const html = buildReportHtml(sampleReport({name:'Urea & Creatinine', code:'UREA_CREATININE', category:'blood', sample_type:'Serum', parameters:saved}));
  const rows = [...html.matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/gi)].map(match => match[0]);
  assert.match(rows.find(row => row.includes('Urea</td>')), /<strong>5<\/strong>/);
  assert.doesNotMatch(rows.find(row => row.includes('Creatinine</td>')), /<strong>5<\/strong>/);
});

test('bold value is preserved in an existing CBC layout and when another result is hidden', () => {
  const parameters = [
    {parameter_name:'Hb(Haemoglobin)', value:'8.5', normal_range:'13 - 17', unit:'g/dL', value_bold:1},
    {parameter_name:'RBC COUNT', value:'4', normal_range:'4 - 6', value_bold:0},
  ];
  const report = sampleReport({name:'CBC (Complete Blood Count)', code:'CBC', category:'blood', sample_type:'Blood', parameters});
  assert.match(buildReportHtml(report), /<strong>8\.5<\/strong>/);
  parameters[1].include_in_report = 0;
  assert.match(buildReportHtml(report), /<strong>8\.5<\/strong>/);
});
