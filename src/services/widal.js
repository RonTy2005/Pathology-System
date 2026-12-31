// The grid belongs to the standalone slide test. Tube tests and panels have
// their own catalogue parameters.
const key = text => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function matches(test) {
  const name = key(test?.name);
  if (name.includes('tube')) return false;
  return ['wid5948', 'widalslide'].includes(key(test?.code))
    || ['widal', 'widaltest', 'widaltestslide', 'widaltestslidemethod'].includes(name)
    || name.startsWith('widalslide');
}

function standard(test) {
  return matches(test) && !test.is_outside && !String(test.report_body || test.reportBody || '').trim();
}

const columns = ['1:40', '1:80', '1:160', '1:320', 'Titre'];
const antigens = [
  ['TO', 'Salmonella typhi (O)'],
  ['TH', 'Salmonella typhi (H)'],
  ['AH', 'Salmonella paratyphi A (AH)'],
  ['BH', 'Salmonella paratyphi B (BH)'],
];
const fields = antigens.flatMap(([code, label]) => columns.map(column => ({
  parameter_name: `Widal ${code} ${column}`,
  widalRow: label,
  widalColumn: column,
  entry_mode: 'manual',
})));
const byName = new Map(fields.map(field => [field.parameter_name, field]));
const hasGrid = rows => rows?.some(row => byName.has(row.parameter_name)) ?? false;

// Only the demonstration report has sample results. Never fill missing
// patient results during rendering or when reading older saved reports.
function preview(test) {
  if (!standard(test)) return test;
  const parameters = fields.map(field => ({ ...field, value: field.widalColumn === 'Titre' ? '' : 'Negative' }));
  return { ...test, parameters };
}

function parseGrid(rows, previous) {
  const seen = new Set();
  const parameters = [];
  for (const row of rows) {
    const field = byName.get(row.parameter_name);
    if (!field || seen.has(row.parameter_name)) {
      return { error: 'Reopen the Widal slide test to check the result fields.' };
    }
    seen.add(row.parameter_name);
    let value = String(row.value ?? '').trim();
    if (field.widalColumn !== 'Titre' && value) {
      value = ['Positive', 'Negative'].find(option => option.toLowerCase() === value.toLowerCase());
      if (!value) return { error: `Choose Positive or Negative for ${row.parameter_name} or leave it blank.` };
    }
    parameters.push({ ...row, value });
  }
  // The save replaces the entire panel. Missing cells must not erase earlier results.
  if (previous.some(row => !seen.has(row.parameter_name))) {
    return { error: 'Reopen the complete Widal table before saving changes.' };
  }
  return { parameters };
}

module.exports = { matches, standard, columns, antigens, fields, hasGrid, preview, parseGrid };
