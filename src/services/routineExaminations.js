// Standalone routine examinations only. Keep culture, multi-day and add-on tests separate.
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
function routineProfile(test) {
  const name = normalize(test?.name);
  return profiles.find(({ specimen }) => {
    const key = specimen.toLowerCase();
    return [key + 're', key + 'reroutineexamination', key + 'routineexamination',
      key + 'routineexaminationre', 'routineexaminationof' + key].includes(name);
  });
}

function routineRows(profile, parameters) {
  const remaining = new Set(parameters);
  const rows = [];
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

module.exports = { profiles, routineProfile, routineRows };
