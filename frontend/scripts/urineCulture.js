// Shared by the entry screens, result storage and report renderer.
// A saved format is explicit. Never infer it from free text or an empty result.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.UrineCulture = api;
})(globalThis, function () {
  const marker = 'Urine C/S format';
  const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const names = new Set(['urineculture', 'urineculturesensitivity', 'urinecultureandsensitivity',
    'urineculturecs', 'urinecs', 'urinecands', 'cultureurine', 'urinecultureandsensitivitycs',
    'urineculturesensitivitycs', 'urinecsculturesensitivity', 'urinecscultureandsensitivity']);
  function matches(test) {
    const name = normalize(test?.name);
    if (/routine|urinere|screen/.test(name)) return false;
    return names.has(name) || ['urineculture', 'urinecs'].includes(normalize(test?.code));
  }

  function matchesCombined(test) {
    return normalize(test?.code) === 'urinerecs' || [
      'urinerecs', 'urinerecands', 'urinerecsroutineexaminationcultureandsensitivity',
      'urinereroutineexaminationculturesensitivity', 'urinerecsroutineexaminationculturesensitivity',
      'urineroutineexaminationcultureandsensitivity', 'urineroutineexaminationculturesensitivity',
      'urinecultureandsensitivitywithroutineexamination',
    ].includes(normalize(test?.name));
  }

  // Keep the order and abbreviations on the lab's printed panel.
  const columns = [
    ['Amikacin (AK)', 'Amoxycillin (AX)', 'Ampicillin (AM)', 'Azithromycin (AZK)',
      'Cefixime (SF)', 'Cefoperazone (CO)', 'Cefotaxime (CF)', 'Ceftazidime (CM)',
      'Ceftriaxone (RP)', 'Cefuroxime (CB)', 'Chloramphenicol (CH)', 'Ciprofloxacin (RC)',
      'Co-trimoxazole (BA)', 'Cephalexime (PR)', 'Cephazolin (CZ)', 'Cloxacillin (CX)',
      'Cephadroxil (CU)', 'Cefdinir (CDR)', 'Penicillin-G (PG)'],
    ['Erythromycin (ER)', 'Gemifloxacine (GA)', 'Gentamycin (GM)', 'Levofloxacin (QB)',
      'Lomefloxacin (CFX)', 'Nalidixic Acid (NX)', 'Nitrofurantoin (FD)', 'Norfloxacin Fulgram (NF)',
      'O-Floxacin (ZN)', 'P-Floxacin (PF)', 'Roxithromycin (AT)', 'Sparfloxacin (DC)',
      'Streptomycin (SP)', 'Getifloxacin (GF)', 'Netilmicin (NT)', 'Moxifloxacin (ML)',
      'Imipenem (IM)', 'Meropenem (MP)']
  ];
  const legend = 'HS = Highly Sensitive, MS = Moderately Sensitive, R = Resistant';
  const templates = {
    'Growth': {
      title: 'Medical Microbiology',
      fields: ['Specimen', 'Organism Isolated', 'Culture Method', 'Colony Count'],
      text: { Specimen: 'Urine', 'Culture Method': 'Mac-Conkeys and nutrient agar media' }
    },
    'No growth': {
      title: 'Report on Examination of Urine Culture',
      fields: ['Specimen', 'Impression'],
      text: { Specimen: 'URINE C/S', Impression: 'Culture shows no growth of any pathogenic micro-organism after 48 hours of incubation at 37°C.' }
    }
  };
  function formatOf(rows) {
    const value = rows?.find(row => row.parameter_name === marker)?.value;
    return Object.prototype.hasOwnProperty.call(templates, value) ? value : null;
  }
  function schema(format) {
    const fields = templates[format].fields;
    const names = format === 'Growth' ? fields.concat(...columns) : fields;
    return [...names, marker].map(parameter_name => ({ parameter_name, entry_mode: 'manual' }));
  }
  const cultureNames = new Set(Object.keys(templates).flatMap(format => schema(format).map(p => normalize(p.parameter_name))));
  const isCultureField = row => cultureNames.has(normalize(row.parameter_name));
  return { marker, matches, matchesCombined, isCultureField, columns, legend, templates, formatOf, schema };
});
