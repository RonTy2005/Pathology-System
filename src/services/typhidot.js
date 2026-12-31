const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const matches = test => ['typ1509', 'typhidot'].includes(normalize(test?.code))
  || normalize(test?.name).includes('typhidot');

// Preserve the original IgG key so existing visits reopen with their saved value.
const antibodies = ['IgG', 'IgM'].map(label => ({
  label, name: 'TYPHIDOT / SALMONELLA TYPHI, ' + label,
  aliases: [label, 'Typhidot ' + label, 'Salmonella typhi ' + label],
  normalRange: 'Negative',
  options: ['Positive', 'Negative'],
  sample: label === 'IgM' ? 'Positive' : 'Negative',
}));
const details = {
  result: { name: 'Overall Result', aliases: ['Typhidot Result'], label: 'Result (optional)' },
  reference: { name: 'Reference Value', aliases: ['Reference Range'], label: 'Reference value (optional)' },
  method: { name: 'Assay / Method', aliases: ['Method'], label: 'Method (optional)' },
};
const fields = [...antibodies, ...Object.values(details)];

function fieldFor(parameter) {
  const key = normalize(parameter.parameter_name ?? parameter.parameterName);
  return fields.find(field => [field.name, ...field.aliases].some(name => normalize(name) === key));
}

function sampleValue(test, parameter) {
  if (!matches(test)) return undefined;
  const field = fieldFor(parameter);
  if (field) return field.sample ?? '';
}

async function upgrade({ all, run, transaction }) {
  await transaction(async () => {
    const tests = await all("SELECT id, name, code FROM tests WHERE trim(coalesce(report_body,''))=''");
    for (const test of tests.filter(matches)) {
      const rows = await all('SELECT * FROM test_parameters WHERE test_id=?', [test.id]);
      for (const [index, field] of fields.entries()) {
        const row = rows.find(p => fieldFor(p) === field);
        if (row && antibodies.includes(field)) {
          await run(`UPDATE test_parameters SET display_order=?,
            unit=CASE WHEN unit='Result' THEN '' ELSE unit END,
            normal_range=CASE WHEN normal_range='Non-Reactive' AND reference_value_customized=0
              THEN 'Negative' ELSE normal_range END WHERE id=?`, [index + 1, row.id]);
        } else if (!row) {
          await run(`INSERT INTO test_parameters(test_id,parameter_name,unit,normal_range,entry_mode,display_order)
            VALUES(?,?,'',?,'manual',?)`, [test.id, field.name, field.normalRange ?? '', index + 1]);
        }
      }
    }
  });
}

module.exports = { matches, fields, antibodies, details, fieldFor, sampleValue, upgrade };
