// Keep server suggestions and locally filtered catalogue lists in the same order.
(function (root) {
  const normalize = value => String(value || "").trim().toLowerCase();
  const byName = (left, right) => left.name.localeCompare(right.name);
  const hbNames = new Set(["hb", "haemoglobin", "hemoglobin", "hb(haemoglobin)", "hb(hemoglobin)", "haemoglobin(hb)", "hemoglobin(hb)"]);

  const phosphateAliases = new Set(["po4", "inorganic phosphate", "po4 (inorganic phosphate)"]);
  const serumPhosphorusNames = new Set(["phosphorus (serum)", "inorganic phosphorus (serum)"]);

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
    for (const test of tests) {
      const name = normalize(test.name);
      const code = normalize(test.code);
      // Hb + DLC, Hb electrophoresis and HbA1c are distinct tests.
      const standaloneHb = term === "hb" && !test.is_bundle && hbNames.has(name.replace(/\s/g, ""));
      const serumPhosphate = phosphateAliases.has(term) && serumPhosphorusNames.has(name)
        && normalize(test.sample_type) === "serum";
      const semenAnalysis = semenSearch && !test.is_bundle && (code === "semen001" || semenNames.has(name));
      if (standaloneHb || (semenAnalysis && code === "semen001")) groups[0].push(test);
      else if (name === term || code === term) groups[1].push(test);
      else if (semenAnalysis || serumPhosphate || name.startsWith(term) || code.startsWith(term)) groups[2].push(test);
      else if (name.includes(term) || code.includes(term) || normalize(test.category).includes(term)) groups[3].push(test);
    }
    return groups.flatMap(group => group.sort(byName));
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { searchCatalogue, isSemenSearch };
  else root.searchCatalogue = searchCatalogue;
})(globalThis);
