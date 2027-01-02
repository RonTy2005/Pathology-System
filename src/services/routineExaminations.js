const stoolChemistry = [
  { name: 'Reaction', options: ['Acidic', 'Alkaline'], sample: 'Acidic' },
  { name: 'OBT', aliases: ['Occult Blood', 'Occult Blood Test', 'Fecal Occult Blood Result'], options: ['Positive', 'Negative'], sample: 'Negative' },
  { name: 'Reducing Substance', aliases: ['Reducing Substances'], sample: 'Negative' },
  { name: 'pH', aliases: ['Stool pH'], sample: '6.5' },
];

// Only these standalone tests are seeded here. Other stool tests keep their catalogue schemas.
const profiles = [
  {
    specimen: 'Stool', code: 'STOOLRE',
    chemistry: stoolChemistry,
    sections: {
      'Physical examination': ['Colour', 'Consistency', 'Mucus', 'Visible Blood'],
      'Chemical Reaction': stoolChemistry.map(field => field.name),
      'Microscopical examination': ['RBC', 'Pus Cells', 'Epithelial Cells', 'Ova', 'Cysts', 'Parasites', 'Yeast', 'Others'],
    },
  },
  {
    specimen: 'Pus', code: 'PUSRE',
    sections: {
      'Physical examination': ['Collection Site', 'Colour', 'Appearance', 'Consistency'],
      'Microscopical examination': ['Pus Cells', 'RBC', 'Epithelial Cells', 'Micro Organisms', 'Others'],
    },
  },
];

const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const stoolObt = {
  names: ['stoolobt', 'stooloccultbloodtest', 'faecaloccultbloodtest', 'fecaloccultbloodtest',
    'occultbloodstoolexamination', 'stooloccultblood', 'stooloccultbloodexamination', 'stoolexaminationoccultblood', 'occultbloodstool'],
  key: 'stool-occult-blood',
  parameterName: 'Fecal Occult Blood Result',
  options: ['Negative', 'Positive'],
  note: 'A positive result does not identify the source of bleeding. An abnormal screening result requires appropriate clinical follow-up, commonly colonoscopy. A negative result does not exclude intermittent bleeding.',
  matches(test) {
    return this.names.includes(normalize(test?.name))
      || ['occult001', 'occultblood', 'stooloccultblood'].includes(normalize(test?.code));
  },
  isResult(parameter) {
    const name = normalize(parameter.parameter_name ?? parameter.parameterName);
    return this.names.includes(name) || ['fecaloccultbloodresult', 'faecaloccultbloodresult', 'occultbloodresult',
      'fecaloccultblood', 'faecaloccultblood', 'occultblood', 'obt', 'result'].includes(name);
  },
  result(parameters = []) {
    // Keep the saved field name for both the older six-field OBT and OCCULT001.
    return parameters.find(p => this.isResult(p));
  },
};

const stoolProfiles = [
  {
    names: ['stoolobtre3days', 'stooloccultbloodroutineexamination3days'],
    key: 'stool-obt-re-three-days',
    groups: [['Method', /^(testmethod|method|kit)/], ['Day 1', /^day1/], ['Day 2', /^day2/],
      ['Day 3', /^day3/], ['Overall findings', /^overall|qualitycontrol/]],
    note: 'Each day is reported separately. A blank or unperformed component must not be interpreted as a negative result.',
  },
  {
    names: ['stoolopc', 'stoolovaparasitecyst', 'stoolovacystsparasites'],
    key: 'stool-opc',
    groups: [['Physical examination', /^specimen/], ['Microscopical examination', /^(direct|protozoa|helminth|coccidian|otherorganism)/]],
    note: 'A single negative stool specimen does not exclude parasitic infection because shedding can be intermittent.',
  },
  {
    names: ['stoolreredsubph', 'stoolroutineexaminationreducingsubstancesph'],
    key: 'stool-re-red-sub-ph',
    groups: [['Physical examination', /^(specimen|gross|colour|color|mucus)/],
      ['Chemical examination', /^(reducing|stoolph|ph$)/],
      ['Microscopical examination', /^(direct|redblood|puscell|ova|yeast)/]],
    note: 'Interpret stool pH and reducing substances with the assay method and clinical findings. Neither result alone establishes a diagnosis.',
  },
  {
    names: ['ovaandparasiteexamination', 'ovaandparasitetest'],
    key: 'ova-parasite',
    groups: [['Specimen', /specimen/], ['Microscopical examination', /^(?!comment|interpretation|remark)/]],
    note: 'Interpret results with the patient’s symptoms, immune status and other clinical findings.',
  },
  {
    names: ['hangingdroppreparation'],
    key: 'hanging-drop-preparation',
    groups: [['Physical examination', /^(specimen|macroscopic|appearance)/],
      ['Microscopical examination', /^(motility|organism|method|magnification|microscopy|morphology|result|hangingdrop)/]],
    note: 'Motility must be distinguished from Brownian movement and fluid flow artefact. A hanging-drop observation alone does not identify an organism or confirm an infectious diagnosis.',
  },
];

const smearNote = 'A positive smear is not species-specific. A negative smear does not exclude tuberculosis.';
const smearProfiles = [
  {
    names: ['afbstain', 'afbznstain', 'afbziehlneelsenstain', 'ziehlneelsenafb', 'acidfastbacillizn'],
    key: 'afb-zn-stain', note: smearNote,
    groups: [['Specimen', /specimen|sampletype/], ['Microscopy', /result|findings|grade|impression/],
      ['Comments', /comment|remark/]],
  },
  {
    names: ['sputumafbstain', 'sputumexaminationafb', 'sputumafbexamination'],
    key: 'sputum-afb-stain', note: smearNote,
    groups: [['Specimen', /specimen|sampletype/], ['Auramine / fluorescent microscopy', /^auramine/],
      ['Ziehl-Neelsen microscopy', /^ziehlneelsen/]],
  },
];

function routineProfile(test) {
  if (stoolObt.matches(test)) return stoolObt;
  const name = normalize(test?.name);
  return profiles.find(({ specimen }) => {
    const key = specimen.toLowerCase();
    return [key + 're', key + 'reroutineexamination', key + 'routineexamination',
      key + 'routineexaminationre', 'routineexaminationof' + key].includes(name);
  }) || stoolProfiles.find(p => p.names.includes(name)) || smearProfiles.find(p => p.names.includes(name));
}

function chemicalField(profile, name) {
  if (!profile?.chemistry) return;
  const key = normalize(name);
  return profile.chemistry.find(field => normalize(field.name) === key
    || field.aliases?.some(alias => normalize(alias) === key));
}

function routineRows(profile, parameters) {
  if (profile === stoolObt) {
    const result = stoolObt.result(parameters) || { parameter_name: stoolObt.parameterName };
    return [{ ...result, entryLabel: 'Result', entryOptions: stoolObt.options, entry_mode: 'manual', hideReference: true }];
  }
  const remaining = new Set(parameters);
  const rows = [];
  if (profile.groups) {
    for (const [section, pattern] of [...profile.groups, ['Comments and other findings', /.*/]]) {
      let heading = section;
      for (const row of remaining) {
        if (!pattern.test(normalize(row.parameter_name))) continue;
        remaining.delete(row);
        rows.push({ ...row, routineSection: heading });
        heading = '';
      }
    }
    return rows;
  }
  for (const [section, fields] of Object.entries(profile.sections)) {
    let heading = section;
    for (const field of fields) {
      const chemical = profile.chemistry?.find(item => item.name === field);
      const row = parameters.find(p => normalize(p.parameter_name) === normalize(field))
        || (chemical && parameters.find(p => chemicalField(profile, p.parameter_name) === chemical));
      if (!remaining.delete(row)) continue;
      const entry = { ...row, routineSection: heading };
      if (chemical) entry.entryLabel = chemical.name;
      if (chemical?.options) entry.entryOptions = chemical.options;
      rows.push(entry);
      heading = '';
    }
  }
  // Preserve lab-added fields and their original values.
  for (const row of remaining) rows.push({ ...row, routineSection: '' });
  return rows;
}

// Upgrade already-used tests in place. Saved results are keyed by the lab's field names.
async function upgradeStoolChemistry({ all, run, transaction }) {
  await transaction(async () => {
    const tests = await all("SELECT id, name, code FROM tests WHERE trim(coalesce(report_body, '')) = ''");
    for (const test of tests) {
      const profile = routineProfile(test);
      if (!profile?.chemistry) continue;
      const parameters = await all('SELECT id, parameter_name, display_order FROM test_parameters WHERE test_id = ? ORDER BY display_order, id', [test.id]);
      if (!parameters.length) {
        // A used test without catalogue rows previously relied on the full fallback schema.
        for (const name of Object.values(profile.sections).flat()) parameters.push({ parameter_name: name });
      } else {
        const existing = new Set(parameters.map(p => chemicalField(profile, p.parameter_name)));
        for (const field of profile.chemistry) {
          if (!existing.has(field)) parameters.push({ parameter_name: field.name });
        }
      }
      for (const [index, row] of routineRows(profile, parameters).entries()) {
        if (!row.id) {
          await run("INSERT INTO test_parameters(test_id, parameter_name, unit, normal_range, display_order) VALUES (?, ?, '', '', ?)",
            [test.id, row.parameter_name, index + 1]);
        } else if (row.display_order !== index + 1) {
          await run('UPDATE test_parameters SET display_order = ? WHERE id = ?', [index + 1, row.id]);
        }
      }
    }
  });
}

module.exports = { profiles, routineProfile, routineRows, stoolObt, chemicalField, upgradeStoolChemistry };
