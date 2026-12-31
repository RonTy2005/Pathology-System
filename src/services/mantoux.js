const doses = ['1:10,000', '1:5000', '1:10 Th', '1:5Th'];
const fields = [
  { name: 'Tuberculin Dose', aliases: ['Dose', 'Tuberculin'], label: 'Tuberculin', options: doses, unit: '', normalRange: '' },
  { name: 'Result', aliases: ['Mantoux Result'], options: ['Positive', 'Negative'], unit: '', normalRange: '' },
  { name: 'Erythema', unit: '', normalRange: '' },
  { name: 'Induration (mm)', aliases: ['Induration', 'Induration Size'], unit: 'mm', normalRange: '' },
];
const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const matches = test => normalize(test?.code) === 'mantoux' || /mantoux|tuberculinskintest/.test(normalize(test?.name));
const variants = new Set(['mantoux', 'mantouxtest', 'mantouxtesttuberculinskintest', 'tuberculinskintest',
  'mantoux110000', 'mantoux15000', 'mantouxtestppd5tu']);

// Exact aliases keep the retired "Result after 48 hours" separate from the new Result.
function findParameter(rows, field) {
  const aliases = [field.name, ...(field.aliases || [])].map(normalize);
  return rows.find(p => p.parameter_name === field.name)
    || rows.find(p => aliases.includes(normalize(p.parameter_name)));
}

async function upgrade({ all, run, transaction }) {
  await transaction(async () => {
    const tests = (await all(`SELECT id,name,code,active FROM tests
      WHERE trim(coalesce(report_body, ''))='' ORDER BY active DESC,
      CASE WHEN upper(code)='MANTOUX' THEN 0 WHEN lower(name) LIKE '%skin test%' THEN 1
      WHEN lower(name)='mantoux test' THEN 2 ELSE 3 END, id`))
      .filter(t => variants.has(normalize(t.name)) || normalize(t.code) === 'mantoux');
    for (const test of tests) {
      // Retain the test ID and pricing for historical visits and bills.
      if (test.active && test !== tests[0]) await run('UPDATE tests SET active=0 WHERE id=?', [test.id]);
      const rows = await all('SELECT id, parameter_name FROM test_parameters WHERE test_id=?', [test.id]);
      for (const [i, field] of fields.entries()) {
        const row = findParameter(rows, field);
        if (row) {
          await run(`UPDATE test_parameters SET parameter_name=?, display_order=?,
            normal_range=CASE WHEN normal_range='0.1 mL of 1 TU PPD' AND reference_value_customized=0 THEN '' ELSE normal_range END
            WHERE id=?`, [field.name, i + 1, row.id]);
        } else {
          await run(`INSERT INTO test_parameters(test_id,parameter_name,unit,normal_range,entry_mode,display_order)
            VALUES(?,?,?,'','manual',?)`, [test.id, field.name, field.unit, i + 1]);
        }
      }
      await run(`DELETE FROM test_parameters WHERE test_id=? AND lower(trim(parameter_name))
        = 'result after 48 hours'`, [test.id]);
    }
  });
}

module.exports = { doses, fields, matches, findParameter, upgrade };
