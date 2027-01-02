// Keep server suggestions and locally filtered catalogue lists in the same order.
(function (root) {
  const normalize = value => String(value || "").trim().toLowerCase();
  const byName = (left, right) => left.name.localeCompare(right.name);
  const hbNames = new Set(["hb", "haemoglobin", "hemoglobin", "hb(haemoglobin)", "hb(hemoglobin)", "haemoglobin(hb)", "hemoglobin(hb)"]);

  const phosphateAliases = new Set(["po4", "inorganic phosphate", "po4 (inorganic phosphate)"]);
  const serumPhosphorusNames = new Set(["phosphorus (serum)", "inorganic phosphorus (serum)"]);

  const compact = value => normalize(value).replace(/[^a-z0-9]/g, '');
  const isTcDcEsrSearch = term => /^(?:tl?cdl?c|totalcountdifferentialcount)esr$/.test(compact(term).replace(/and/g, ''));
  const isTcDcEsrPanel = test => !test?.is_bundle && isTcDcEsrSearch(test?.name);
  const btCtNames = ['BT & CT (Bleeding Time & Clotting Time)', 'Bleeding Time & Clotting Time (BT & CT)',
    'BT & CT', 'BT and CT', 'Bleeding Time & Clotting Time', 'Bleeding Time and Clotting Time',
    'Bleeding Time (BT) & Clotting Time (CT)', 'BT (Bleeding Time) & CT (Clotting Time)'];
  const btCtKeys = new Set(btCtNames.map(compact));
  const isBtCtSearch = term => btCtKeys.has(compact(term));
  function isBtCtPanel(test) {
    return !test?.is_bundle && isBtCtSearch(test?.name)
      && ['', 'na', 'wholeblood', 'blood'].includes(compact(test.sample_type || test.sampleType));
  }
  const sodiumPotassiumNames = ['Sodium & Potassium (Na & K)', 'Na & K (Sodium & Potassium)',
    'Sodium & Potassium', 'Sodium and Potassium', 'Na & K', 'Na and K', 'Serum Sodium & Potassium'];
  const sodiumPotassiumKeys = new Set(sodiumPotassiumNames.map(compact));
  const isSodiumPotassiumSearch = query => sodiumPotassiumKeys.has(compact(query).replace('ptassium', 'potassium'));
  function isSerumSodiumPotassium(test) {
    return !test?.is_bundle && sodiumPotassiumKeys.has(compact(test?.name))
      && /^(serum|plasma|blood|$)/.test(compact(test.sample_type || test.sampleType));
  }
  // TG is a search shortcut, not an assay identity. A lab may already use
  // that code for a different test, such as thyroglobulin.
  const triglycerideNames = ['Triglycerides', 'Triglyceride', 'Triglycerides (TG)', 'TG (Triglycerides)',
    'Serum Triglycerides', 'Triglycerides (Serum)', 'Serum Triglyceride', 'Triglyceride (Serum)'];
  const triglycerideKeys = new Set(triglycerideNames.map(compact));
  function isSerumTriglycerides(test) {
    return !test?.is_bundle && triglycerideKeys.has(compact(test?.name))
      && /^(serum|plasma|blood|$)/.test(compact(test.sample_type || test.sampleType));
  }
  const isTriglycerideSearch = term => ['tg', 'triglyceride', 'triglycerides'].includes(term);
  // Older catalogues list the qualitative ANA screen under ANF, often without a code.
  const anaName = 'ANA / ANF (Anti Nuclear Antibody) - Qualitative';
  const anfNames = new Set(['anfantinuclearfactorqualitative', 'anfantinudearfactorqualitative',
    'antinuclearfactoranfqualitative', 'anfqualitative']);
  const anaNames = new Set([compact(anaName), 'ana', 'anaanf', 'anaqualitative', 'anascreen',
    'anaantinuclearantibody', 'anaantinuclearantibodyqualitative', 'antinuclearantibody',
    'antinuclearantibodyana', 'antinuclearantibodyqualitative', 'antinuclearantibodyanaqualitative']);
  function isAnfQualitativeTest(test) {
    const name = compact(test?.name);
    if (!test || test.is_bundle) return false;
    if (anfNames.has(name) || compact(test.code) === 'anfqual001') return true;
    if (!anaNames.has(name)) return false;
    // A lab may use the short name ANA for a panel or a numerical result.
    const fields = test.parameters || [];
    const first = fields[0];
    return fields.length <= 1 && !String(first?.unit || '').trim()
      && !/titre|titer|pattern/i.test(first?.parameter_name || first?.parameterName || '');
  }
  function isAnaSearch(query) {
    const term = compact(query);
    return anaNames.has(term) || anfNames.has(term) || ['anf', 'anatest', 'antinuclearantibodies',
      'antinuclearfactor', 'antinuclearfactoranf'].includes(term)
      || (term.length >= 6 && ['antinuclearantibody', 'antinuclearfactor'].some(alias => alias.startsWith(term)));
  }
  function catalogueDisplayName(test) {
    return !test.is_bundle && anfNames.has(compact(test.name)) ? anaName : test.name;
  }

  function isUrinePregnancyTest(test) {
    const name = compact(test?.name);
    if (/\b(serum|blood|plasma)\b/i.test(test?.sample_type || test?.sampleType || '')) return false;
    return ['upt', 'upturinepregnancytest', 'urinepregnancytestupt', 'pregnancytesturine',
      'unnepregnancytest', 'urinehcgqualitative', 'hcgurinequalitative'].includes(name)
      || /^urine(?:for)?preg(?:nancy)?(?:test)?$/.test(name)
      || /^(?:urine(?:for)?)?preg(?:nancy)?(?:test)?colou?r(?:test)?$/.test(name);
  }
  // These are search shortcuts only. A broad query must not change which
  // report template a lab's existing test uses.
  const pregnancySearchAliases = ['pregnancyreport', 'pregnancytest', 'pregreport', 'pregtest',
    'pregcolourreport', 'pregcolorreport', 'pregnancycolourreport', 'pregnancycolorreport',
    'urinepregnancyreport', 'urinepregcolourreport', 'urinepregcolorreport', 'uptreport'];
  function isUrinePregnancySearch(term) {
    const key = compact(term);
    return isUrinePregnancyTest({ name: term }) || /^(?:urine(?:for)?)?preg(?:nancy)?colo?u?$/.test(key)
      || (key.length >= 4 && pregnancySearchAliases.some(alias => alias.startsWith(key)));
  }

  const semenNames = new Set(["semen analysis", "semen analysis - seminogram", "seminogram"]);
  function isSemenSearch(query) {
    const term = normalize(query).replace(/\s+/g, " ");
    return term.length >= 3 && ["sperm analysis", "sperm count", "semen analysis", "seminogram"]
      .some(alias => alias.startsWith(term));
  }

  function searchCatalogue(tests, query) {
    const term = normalize(query);
    if (!term) return tests.slice().sort(byName);
    const groups = [[], [], [], []];
    const semenSearch = isSemenSearch(term);
    const pregnancySearch = isUrinePregnancySearch(term);
    const anaSearch = isAnaSearch(term);
    const triglycerideSearch = isTriglycerideSearch(term);
    const sodiumPotassiumSearch = isSodiumPotassiumSearch(term);
    const btCtSearch = isBtCtSearch(term);
    const tcDcEsrSearch = isTcDcEsrSearch(term);
    for (const test of tests) {
      const name = normalize(test.name);
      const code = normalize(test.code);
      // Hb + DLC, Hb electrophoresis and HbA1c are distinct tests.
      const standaloneHb = term === "hb" && !test.is_bundle && hbNames.has(name.replace(/\s/g, ""));
      const serumPhosphate = phosphateAliases.has(term) && serumPhosphorusNames.has(name)
        && normalize(test.sample_type) === "serum";
      const semenAnalysis = semenSearch && !test.is_bundle && (code === "semen001" || semenNames.has(name));
      const urinePregnancy = pregnancySearch && !test.is_bundle && isUrinePregnancyTest(test);
      const exactMatch = name === term || code === term;
      if (standaloneHb || (semenAnalysis && code === "semen001") || (anaSearch && isAnfQualitativeTest(test))
        || (btCtSearch && isBtCtPanel(test))
        || (tcDcEsrSearch && isTcDcEsrPanel(test))
        || (sodiumPotassiumSearch && isSerumSodiumPotassium(test)) || (urinePregnancy && exactMatch)) groups[0].push(test);
      else if (exactMatch || urinePregnancy || (triglycerideSearch && isSerumTriglycerides(test))) groups[1].push(test);
      else if (semenAnalysis || serumPhosphate
        || name.startsWith(term) || code.startsWith(term)) groups[2].push(test);
      else if (name.includes(term) || code.includes(term) || normalize(test.category).includes(term)) groups[3].push(test);
    }
    return groups.flatMap(group => group.sort(byName));
  }

  function hasCatalogueMatch(tests, name) {
    const term = normalize(name).replace(/\s+/g, " ");
    return tests.some(test => normalize(test.name).replace(/\s+/g, " ") === term)
      || (isBtCtSearch(term) && tests.some(isBtCtPanel))
      || (isTcDcEsrSearch(term) && tests.some(isTcDcEsrPanel))
      || (isSodiumPotassiumSearch(term) && tests.some(isSerumSodiumPotassium))
      || (isTriglycerideSearch(term) && tests.some(isSerumTriglycerides))
      || (isAnaSearch(term) && tests.some(isAnfQualitativeTest));
  }

  const catalogue = { searchCatalogue, hasCatalogueMatch, catalogueDisplayName, isAnfQualitativeTest, isAnaSearch, isUrinePregnancyTest };
  if (typeof module !== "undefined" && module.exports) module.exports = {
    btCtNames, isBtCtSearch, isBtCtPanel,
    isTcDcEsrSearch, isTcDcEsrPanel,
    sodiumPotassiumNames, isSodiumPotassiumSearch, isSerumSodiumPotassium,
    ...catalogue, isSemenSearch, isUrinePregnancySearch, triglycerideNames, isSerumTriglycerides, isTriglycerideSearch,
  };
  else Object.assign(root, catalogue);
})(globalThis);
