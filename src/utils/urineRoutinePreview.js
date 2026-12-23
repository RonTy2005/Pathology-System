// The catalogue sample should use the same concise fields as the result-entry
// screen. Existing patient results remain untouched and are still reportable.
const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const urineNames = new Set(['urinereroutineexamination', 'urinere', 'urineroutineexamination', 'routineurineexamination', 'urinalysis']);
const extraFields = new Set([
  'Specimen / Collection Type', 'Specimen', 'Collection Type', 'Collection Date / Time', 'Collection Date', 'Collection Time', 'Method / Analyzer', 'Method', 'Analyzer',
  'Microscopy Preparation / Method', 'Microscopy Method', 'Preparation', 'Nitrite', 'Nitrites', 'Leukocyte Esterase', 'Leucocyte Esterase',
  'Bacteria', 'Yeast / Fungal Elements', 'Yeast', 'Fungal Elements', 'Parasites / Trichomonas, if examined', 'Parasites', 'Trichomonas', 'Mucus', 'Mucus Threads',
  'Laboratory Interpretation', 'Interpretation', 'Impression', 'Comments / Limitations', 'Comments', 'Comment', 'Remarks',
].map(normalize));

function filterUrineRoutineSampleParameters(test, parameters = []) {
  if (!urineNames.has(normalize(test?.name)) || String(test?.report_body || '').trim()) return parameters;
  return parameters.filter(parameter => !extraFields.has(normalize(parameter?.parameter_name)));
}

module.exports = { filterUrineRoutineSampleParameters };
