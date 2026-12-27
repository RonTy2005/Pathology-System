// Shared by the entry screens, result storage and report renderer.
// A saved format is explicit. Never infer it from free text or an empty result.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.UrineCulture = api;
})(globalThis, function () {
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
  const sputumNames = new Set(['sputumculture', 'sputumculturesensitivity', 'sputumcultureandsensitivity',
    'sputumcs', 'sputumcands', 'sputumculturecs', 'sputumculturenonafb', 'nonafbsputumculture', 'sputumbacterialculture']);
  function matchesSputum(test) {
    const name = normalize(test?.name);
    if (sputumNames.has(name)) return true;
    return !/afb|stain|smear/.test(name) && ['sputumculture', 'sputumcs', 'sputumnonafb'].includes(normalize(test?.code));
  }

  // Pair by row number, not array position. A missing result must never
  // shift the next antibiotic's result onto a different row.
  function sensitivityPairs(rows = []) {
    const ids = new Set();
    for (const row of rows) {
      const match = /^(?:Antibiotic|Sensitivity) ([1-9]\d*)$/.exec(row.parameter_name);
      if (match && Number.isSafeInteger(Number(match[1]))) ids.add(Number(match[1]));
    }
    return Array.from(ids, id => ({ id, name: 'Antibiotic ' + id, result: 'Sensitivity ' + id }));
  }

  function profile(key, label, marker, templates, sensitivityFields) {
    function formatOf(rows) {
      const value = rows?.find(row => row.parameter_name === marker)?.value;
      return Object.prototype.hasOwnProperty.call(templates, value) ? value : null;
    }
    function schema(format, rows) {
      const names = [...templates[format].fields];
      if (format === 'Growth') names.push(...sensitivityFields(rows));
      return [...names, marker].map(parameter_name => ({ parameter_name, entry_mode: 'manual' }));
    }
    return { key, label, marker, templates, formatOf, schema };
  }
  const organisms = ['Escherichia coli', 'Klebsiella pneumoniae', 'Proteus mirabilis',
    'Strep. viridans', 'Staphylococcus aureus'];
  function panel(specimen) {
    const label = specimen + ' C/S';
    const layouts = specimen === 'Urine' ? templates : {
      Growth: { ...templates.Growth, text: { Specimen: specimen } },
      'No growth': {
        ...templates['No growth'], title: 'Report on Examination of ' + specimen + ' Culture',
        text: { Specimen: specimen, Impression: 'No growth.' }
      }
    };
    return { ...profile(specimen.toLowerCase(), label, label + ' format', layouts, () => columns.flat()),
      columns, legend, organisms };
  }
  const urine = panel('Urine');
  const pus = panel('Pus');
  const stool = panel('Stool');
  const semen = panel('Semen');
  const sputum = profile('sputum', 'Sputum C/S', 'Sputum C/S format', {
    'Growth': {
      title: 'Sputum Culture & Sensitivity',
      fields: ['Specimen', 'Organism Isolated', 'Culture Method', 'Colony Count'],
      text: { Specimen: 'Sputum' }
    },
    'No growth': {
      title: 'Report on Examination of Sputum Culture',
      fields: ['Specimen', 'Impression'],
      text: { Specimen: 'Sputum', Impression: 'No growth.' }
    }
  }, rows => sensitivityPairs(rows).flatMap(pair => [pair.name, pair.result]));
  const profiles = [urine, pus, stool, semen, sputum];
  const isMarker = row => profiles.some(p => p.marker === row.parameter_name);
  function forTest(test) {
    if (!test || test.is_outside) return null;
    if (matchesSputum(test)) return sputum;
    const name = normalize(test.name);
    const code = normalize(test.code);
    for (const p of [pus, stool, semen]) {
      const suffix = name.slice(p.key.length);
      if (name.startsWith(p.key) && /^(?:cs|cands|culture|culturecs|culture(?:and)?sensitivity(?:cs)?|csculture(?:and)?sensitivity)$/.test(suffix)) return p;
      if (code === p.key + 'cs' || code === p.key + 'culture' || name === 'culture' + p.key) return p;
    }
    if (name === 'entericstoolculture') return stool;
    if (name === 'spermoculture') return semen;
    return matches(test) || matchesCombined(test) ? urine : null;
  }
  const cultureNames = new Set(Object.keys(templates).flatMap(format => urine.schema(format).map(p => normalize(p.parameter_name))));
  const isCultureField = row => cultureNames.has(normalize(row.parameter_name));
  return { ...urine, matches, matchesCombined, isCultureField, sputum, matchesSputum, forTest, sensitivityPairs, profiles, isMarker };
});
