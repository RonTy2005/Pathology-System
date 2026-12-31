// Only these standalone tests are seeded here. Other stool tests keep their catalogue schemas.
const profiles = [
  {
    specimen: 'Stool', code: 'STOOLRE',
    sections: {
      'Physical examination': ['Colour', 'Consistency', 'Mucus', 'Visible Blood'],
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
      const row = parameters.find(p => normalize(p.parameter_name) === normalize(field));
      if (!remaining.delete(row)) continue;
      rows.push({ ...row, routineSection: heading });
      heading = '';
    }
  }
  // Preserve lab-added fields and their original values.
  for (const row of remaining) rows.push({ ...row, routineSection: '' });
  return rows;
}

module.exports = { profiles, routineProfile, routineRows, stoolObt };
