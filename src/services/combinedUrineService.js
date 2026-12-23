const { get, all } = require('../db/helpers');
const cs = require('../../frontend/scripts/urineCulture');
const { filterUrineRoutineSampleParameters } = require('../utils/urineRoutinePreview');
const { normalizeParameterName: normalize } = require('../utils/resultCalculations');
const { getFallbackReportParameters } = require('./reportSchemaService');

// Use the lab's RE fields for a combined entry without modifying either catalogue item.
async function getCombinedRoutineParameters(saved = []) {
  const routine = await get(`SELECT id FROM tests WHERE active = 1
    AND lower(name) IN ('urine re (routine examination)', 'urine re', 'urine r/e', 'urinere',
      'urine routine examination', 'routine urine examination', 'urinalysis')
    ORDER BY (lower(name) = 'urine re (routine examination)') DESC, id LIMIT 1`);
  let parameters = routine ? await all(`SELECT parameter_name, unit, normal_range, reference_value_customized,
    entry_mode, calculation_formula, calculation_precision, bold_lower_limit, bold_upper_limit,
    (SELECT d.default_value FROM test_result_defaults d WHERE d.test_id = p.test_id
      AND d.parameter_name = p.parameter_name COLLATE NOCASE) AS default_result
    FROM test_parameters p WHERE test_id = ? ORDER BY display_order, id`, [routine.id]) : [];
  const re = { name: 'Urine RE' };
  if (!parameters.length) {
    parameters = getFallbackReportParameters(re).map(p => ({
      parameter_name: p.parameterName, unit: p.unit, normal_range: p.normalRange, entry_mode: 'manual',
    }));
  }
  const fields = filterUrineRoutineSampleParameters(re, parameters).filter(p => !cs.isCultureField(p));
  // Preserve findings saved before a lab renamed or removed an RE field.
  const keys = new Set(fields.map(p => normalize(p.parameter_name)));
  for (const row of saved) {
    if (!cs.isCultureField(row) && !keys.has(normalize(row.parameter_name))) {
      fields.push({ parameter_name: row.parameter_name, unit: row.unit, normal_range: row.normal_range,
        reference_value_customized: row.reference_value_customized, entry_mode: 'manual' });
    }
  }
  return fields;
}

// Sample values belong exclusively to the catalogue preview routes.
async function prepareCombinedUrinePreview(tests) {
  for (const test of tests) {
    if (!cs.matchesCombined(test) || String(test.report_body || '').trim()) continue;
    const routine = await getCombinedRoutineParameters();
    const sample = { [cs.marker]: 'Growth', Specimen: 'Urine', 'Organism Isolated': 'Sample organism', 'Colony Count': '\u2014' };
    test.parameters = [
      ...routine.map(p => ({ ...p, value: '\u2014' })),
      ...cs.schema('Growth').map(p => ({ ...p, value: sample[p.parameter_name] || '' })),
    ];
  }
}

module.exports = { getCombinedRoutineParameters, prepareCombinedUrinePreview };
