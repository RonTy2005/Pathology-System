const { getCbcParameters } = require('../config/cbc');
const { isTcDcEsrPanel } = require('../../frontend/scripts/catalogueSearch');
const { parseSimpleReferenceLimits } = require('../utils/resultCalculations');

const key = name => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const counts = getCbcParameters('hb-tlc-dlc-esr');
const differentialSample = { Neutrophils: '58', Lymphocytes: '32', Monocytes: '6', Eosinophils: '3', Basophils: '1' };
const fields = [
  { ...counts.find(p => p.section === 'WBC COUNT'), code: 'TLC', name: 'Total Leukocyte Count (TLC / TC)', sample: '7200',
    otherNames: ['TC', 'Total Count', 'WBC', 'WBC Count', 'Total Leukocyte Count (TLC)'] },
  ...getCbcParameters().filter(p => p.section === 'DIFFERENTIAL COUNT')
    .map(p => ({ ...p, code: 'DLC1003', name: p.parameterName, sample: differentialSample[p.parameterName] })),
  { ...counts.find(p => p.section === 'ESR'), code: 'ESR7260', name: 'Erythrocyte Sedimentation Rate (ESR)', sample: '12',
    otherNames: ['Sedimentation Rate', 'ESR (Erythrocyte Sedimentation Rate)'] },
];
const fieldByName = new Map();
for (const field of fields) {
  for (const name of [field.name, field.parameterName, field.label, ...field.aliases, ...(field.otherNames || [])]) {
    fieldByName.set(key(name), field);
  }
}
const fieldFor = name => fieldByName.get(key(name));
const isDcLabel = name => /^(?:dl?c|differential(?:leu[ck]ocyte|wbc)?count(?:dl?c)?)$/.test(key(name));
const matches = test => isTcDcEsrPanel(test) && !String(test.report_body || test.reportBody || '').trim();
const legacyNotes = new Set([
  'Immature / Abnormal Cells, if seen', 'ESR Method, if recorded', 'Absolute Differential Counts, if reported',
  'Peripheral Smear Correlation, if performed', 'Laboratory Interpretation / Comments',
]);

function ordered(parameters) {
  const rows = [...parameters];
  const rank = p => {
    if (isDcLabel(p.parameter_name)) return 0.5;
    const field = fieldFor(p.parameter_name);
    return field ? fields.indexOf(field) : fields.length;
  };
  return rows.sort((a, b) => rank(a) - rank(b));
}

// Only replace the stock descriptive intervals. Lab-defined intervals, including
// deliberately cleared ones, and results saved against earlier names stay intact.
const legacyRanges = new Set([
  'Age-specific laboratory reference interval',
  'Laboratory-validated age-specific reference interval',
  'Laboratory-validated age- and sex-specific reference interval',
]);

async function upgrade({ all, get, run, transaction }) {
  const catalogue = await all(`SELECT id, name, code, sample_type, active, length(trim(report_body)) AS custom_body,
    EXISTS(SELECT 1 FROM test_bundle_items WHERE bundle_test_id=tests.id) AS is_bundle FROM tests`);
  const panels = catalogue.filter(isTcDcEsrPanel);
  const components = await all(`SELECT t.code, p.* FROM test_parameters p JOIN tests t ON t.id=p.test_id
    WHERE t.active=1 AND t.code IN ('TLC','DLC1003','ESR7260') AND lower(t.sample_type) IN ('blood','whole blood','edta whole blood')`);
  await transaction(async () => {
    if (!panels.length && !catalogue.some(t => key(t.name) === 'tcdcesr' || key(t.code) === 'tcdcesr')) {
      // Match the existing batch-19 catalogue listing.
      const { id } = await run(`INSERT INTO tests(name,code,category,sample_type,price,active,created_at)
        VALUES ('TC, DC & ESR','TCDCESR','Hematology','Whole Blood',260,1,CURRENT_TIMESTAMP)`);
      panels.push({ id, name: 'TC, DC & ESR', active: 1 });
    }
    for (const panel of panels) {
      if (!panel.active || panel.custom_body || !['', 'na', 'blood', 'wholeblood', 'edtawholeblood'].includes(key(panel.sample_type))) continue;
      const rows = await all('SELECT * FROM test_parameters WHERE test_id=? ORDER BY display_order,id', [panel.id]);
      const only = rows.length === 1 && rows[0];
      const placeholder = only && ['result', 'resultfindings'].includes(key(only.parameter_name))
        && [only.unit, only.normal_range].every(value => ['', 'na'].includes(key(value)))
        && !only.reference_value_customized && only.bold_lower_limit == null && only.bold_upper_limit == null
        && only.entry_mode === 'manual' && !only.calculation_formula;
      if (placeholder) {
        const saved = await get(`SELECT 1 FROM results r JOIN visit_tests v ON v.id=r.visit_test_id
          WHERE v.test_id=? LIMIT 1`, [panel.id]);
        if (!saved) await run('DELETE FROM test_parameters WHERE id=?', [only.id]);
      } else if (rows.length && !rows.some(p => fieldFor(p.parameter_name))) {
        continue;
      }
      if (['', 'na'].includes(key(panel.sample_type))) {
        await run("UPDATE tests SET sample_type='Whole Blood' WHERE id=?", [panel.id]);
      }
      for (const [i, field] of fields.entries()) {
        const current = rows.find(p => fieldFor(p.parameter_name) === field);
        if (current && (!legacyRanges.has(current.normal_range) || current.reference_value_customized
          || current.bold_lower_limit != null || current.bold_upper_limit != null || current.entry_mode !== 'manual')) continue;
        // Keep custom panels intact. Only empty or placeholder tests need new fields.
        if (!current && rows.length && !placeholder) continue;
        const source = components.find(p => p.code === field.code && fieldFor(p.parameter_name) === field);
        const limits = source ? null : parseSimpleReferenceLimits(field.normalRange);
        const settings = [source?.unit ?? field.unit, source?.normal_range ?? field.normalRange,
          source?.reference_value_customized ?? 0, source?.bold_lower_limit ?? limits?.lower, source?.bold_upper_limit ?? limits?.upper];
        if (current) {
          await run(`UPDATE test_parameters SET unit=?, normal_range=?, reference_value_customized=?,
            bold_lower_limit=?, bold_upper_limit=? WHERE id=?`, [...settings, current.id]);
        } else {
          await run(`INSERT INTO test_parameters(test_id,parameter_name,unit,normal_range,reference_value_customized,
            bold_lower_limit,bold_upper_limit,display_order) VALUES(?,?,?,?,?,?,?,?)`, [panel.id, field.name, ...settings, i + 1]);
        }
      }
    }
  });
}

module.exports = { fields, matches, fieldFor, isDcLabel, ordered, legacyNotes, upgrade };
