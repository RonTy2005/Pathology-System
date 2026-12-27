const times = ['30 min', '1 hour', '2 hours', '4 hours', '6 hours'];
const normalize = text => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const matches = test => ['semenanalysis', 'semenanalysisseminogram', 'seminogram'].includes(normalize(test?.name))
  || ['semenanalysis', 'seminogram', 'semen001'].includes(normalize(test?.code));
const fields = [
  { name: 'Specimen Collection', options: ['At lab', 'At home'] },
  { name: 'Volume', unit: 'mL' },
  { name: 'Time of Specimen', label: 'Specimen Collection Time' },
  { name: 'Reaction', options: ['Alkaline', 'Acidic'] },
  { name: 'Liquefaction at 37 °C', label: 'Liquefaction Time', unit: 'minutes' },
  { name: 'Total Sperm Concentration', label: 'Sperm Count', unit: 'million/mL' },
  { name: 'Pus Cells', unit: '/HPF' },
  { name: 'Epithelial Cells', unit: '/HPF' },
  { name: 'Red Blood Cells', label: 'RBC', unit: '/HPF' },
  { name: 'Abnormal Morphology', label: 'Abnormal cells', unit: '%' },
  { name: 'Sperm Count Display Unit', displayUnit: true },
  ...times.flatMap(time => ['Motile', 'Non-motile'].map(side => ({
    name: side + ' at ' + time, time, side, unit: '%',
  }))),
];
const keys = field => [field.name, field.label].filter(Boolean).map(normalize);
function ordered(parameters) {
  const remaining = new Set(parameters);
  const result = [];
  for (const field of fields) {
    const names = keys(field);
    const p = parameters.find(row => names.includes(normalize(row.parameter_name)));
    if (!remaining.delete(p)) continue;
    result.push({ ...p, semenField: field });
  }
  return result.concat([...remaining].map(p => ({ ...p, semenExtra: true })));
}

async function upgrade({ all, run, transaction }) {
  const tests = await all("SELECT id,name,code FROM tests WHERE trim(coalesce(report_body,''))=''");
  await transaction(async () => {
    for (const test of tests.filter(matches)) {
      const rows = await all('SELECT parameter_name,display_order FROM test_parameters WHERE test_id=?', [test.id]);
      let position = Math.max(0, ...rows.map(p => Number(p.display_order) || 0));
      const existing = new Set(rows.map(p => normalize(p.parameter_name)));
      for (const field of fields) {
        if (keys(field).some(key => existing.has(key))) continue;
        await run(`INSERT INTO test_parameters(test_id,parameter_name,unit,normal_range,entry_mode,display_order)
          VALUES (?,?,?,'','manual',?)`, [test.id, field.name, field.unit || '', ++position]);
      }
      await run(`UPDATE test_parameters SET normal_range='60 - 120',
        bold_lower_limit=60, bold_upper_limit=120
        WHERE test_id=? AND parameter_name='Total Sperm Concentration' AND lower(unit)='million/ml'
        AND reference_value_customized=0 AND (normal_range IN ('> 15','60 - 120') OR ?)
        AND (bold_lower_limit IS NULL OR bold_lower_limit IN (15,60)) AND (bold_upper_limit IS NULL OR bold_upper_limit=120)`,
        [test.id, existing.has('totalspermconcentration') ? 0 : 1]);
    }
  });
}

// Store results and limits in the catalogue unit. Only convert simple numeric displays.
function forDisplay(row, litres) {
  if (!litres || row.semenField?.label !== 'Sperm Count' || !/^million\/ml$/i.test(row.unit)) return row;
  const number = /^(?:[<>≤≥]=?\s*)?\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?$/;
  const values = [row.value, row.normal_range].map(v => String(v ?? '').trim());
  if (values.some(v => v && !number.test(v))) return row;
  const convert = v => v.replace(/\d+(?:\.\d+)?/g, n =>
    (Number(n) * 1000).toLocaleString('en-US', { maximumFractionDigits: 10 }));
  return { ...row, value: convert(values[0]), normal_range: convert(values[1]), unit: 'million/L' };
}

function sampleValue(name) {
  const field = fields.find(f => keys(f).includes(normalize(name)));
  if (!field) return '';
  if (field.time) {
    const motile = [65, 60, 55, 50, 45][times.indexOf(field.time)];
    return String(field.side === 'Motile' ? motile : 100 - motile);
  }
  return ({
    'Specimen Collection': 'At lab', Volume: '2', 'Specimen Collection Time': '11:30 am',
    Reaction: 'Alkaline', 'Liquefaction Time': '30', 'Sperm Count': '80',
    'Pus Cells': '1 - 2', 'Epithelial Cells': 'Nil', RBC: 'Nil', 'Abnormal cells': '28',
  })[field.label || field.name] || '';
}

module.exports = { forDisplay, sampleValue, matches, ordered, times, fields, upgrade };
