(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LipidCalculations = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const FORMULAS = Object.freeze({ LDL: 'LIPID_FRIEDEWALD_LDL', VLDL: 'LIPID_FRIEDEWALD_VLDL', NON_HDL: 'LIPID_NON_HDL' });
  const names = new Set(Object.values(FORMULAS));
  const number = value => {
    const text = String(value ?? '').trim();
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
    const result = Number(text);
    return Number.isFinite(result) ? result : null;
  };
  const mgdl = unit => String(unit || '').trim().toLowerCase().replace(/\s/g, '') === 'mg/dl';

  // Undefined means this is not one of our formulas; null means unavailable.
  function evaluate(formula, fields, outputUnit) {
    if (!names.has(formula)) return undefined;
    if (!mgdl(outputUnit)) return null;
    const read = name => {
      const field = fields.get(name);
      return field && mgdl(field.unit) ? number(field.value) : null;
    };
    if (formula === FORMULAS.VLDL) {
      const triglycerides = read('triglycerides');
      return triglycerides !== null && triglycerides < 400 ? triglycerides / 5 : null;
    }
    const total = read('totalcholesterol');
    const hdl = read('hdlcholesterol');
    if (total === null || hdl === null || hdl > total) return null;
    if (formula === FORMULAS.NON_HDL) return total - hdl;
    const triglycerides = read('triglycerides');
    if (triglycerides === null || triglycerides >= 400) return null;
    const ldl = total - hdl - triglycerides / 5;
    return ldl >= 0 ? ldl : null;
  }
  return { FORMULAS, evaluate };
});
