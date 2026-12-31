const { isUrinePregnancyTest } = require('../../frontend/scripts/catalogueSearch');

const resultName = 'Result';
const key = name => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const resultNames = new Set([
  resultName, 'Urine hCG, Qualitative Result', 'Pregnancy Test Result', 'Urine hCG Result',
  'hCG Qualitative Result', 'Pregnancy Test', 'Urine hCG', 'hCG',
].map(key));

function isResult(parameter, includeFindings = true) {
  const name = parameter.parameter_name ?? parameter.parameterName;
  return resultNames.has(key(name)) || isUrinePregnancyTest({ name })
    || (includeFindings && ['resultfindings','findings'].includes(key(name)));
}

function findResult(parameters = []) {
  // Some older entries have only a generic findings field. Prefer an
  // explicit result whenever the lab has both.
  return parameters.find(p => isResult(p, false)) || parameters.find(p => isResult(p));
}

// Older catalogues can have no result row, or use a local name for it.
// Keep that name for saved visits and use the same schema on entry and save.
function entryRows(test, parameters = []) {
  if (!isUrinePregnancyTest(test) || String(test.report_body || test.reportBody || '').trim()) return parameters;
  const result = findResult(parameters);
  return [{
    parameter_name: resultName, ...result, entry_mode: 'manual', unit: '', normal_range: '',
    entryLabel: resultName, entryOptions: ['Positive', 'Negative'], hideReference: true,
  }];
}

module.exports = { resultName, isUrinePregnancyTest, isResult, findResult, entryRows };
