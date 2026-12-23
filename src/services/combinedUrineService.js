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

// Use the same explicit format and fields as result entry. These example
// values are for catalogue previews only, never patient entry defaults.
function cultureSampleRows(format, profile = cs) {
  const sample = { ...profile.templates[format].text, [profile.marker]: format };
  if (format === 'Growth') {
    sample['Organism Isolated'] = 'Sample organism';
    sample['Colony Count'] = '12,345';
    Object.assign(sample, profile.key === 'sputum' ? {
      'Antibiotic 1': 'Sample antibiotic A', 'Sensitivity 1': 'Sample result A',
      'Antibiotic 2': 'Sample antibiotic B', 'Sensitivity 2': 'Sample result B',
    } : {
      'Amikacin (AK)': 'HS', 'Cefixime (SF)': 'MS', 'Meropenem (MP)': 'R',
    });
  }
  const rows = Object.keys(sample).map(parameter_name => ({ parameter_name }));
  return profile.schema(format, rows).map(p => ({ ...p, value: sample[p.parameter_name] || '' }));
}

async function prepareCulturePreviewTests(tests) {
  const previews = [];
  for (const test of tests) {
    const profile = cs.forTest(test);
    if (!profile || String(test.report_body || '').trim()) {
      previews.push(test);
    } else if (cs.matchesCombined(test)) {
      const routine = await getCombinedRoutineParameters();
      previews.push({ ...test, parameters: [
        ...routine.map(p => ({ ...p, value: '\u2014' })),
        ...cultureSampleRows('Growth'),
      ] });
    } else {
      // Both alternatives share one printable sample and one QR link.
      for (const format of ['Growth', 'No growth']) {
        previews.push({ ...test, parameters: cultureSampleRows(format, profile) });
      }
    }
  }
  return previews;
}

module.exports = { getCombinedRoutineParameters, prepareCulturePreviewTests };
