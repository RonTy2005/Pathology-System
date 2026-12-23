const lipidCalculations = require('../../frontend/scripts/lipid-calculations');

function normalizeParameterName(value = "") {
  return String(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function clampPrecision(value) {
  const precision = Number(value);
  return Number.isInteger(precision) ? Math.min(6, Math.max(0, precision)) : 2;
}

function evaluateFormula(formula, values) {
  const source = String(formula || "").trim();
  if (!source) return null;

  const conditional = source.match(
    /^IF\s*\(\s*\{([^{}]+)\}\s*(>=|<=|>|<|==|=|!=)\s*(-?\d+(?:\.\d+)?)\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*\)$/i
  );
  if (conditional) {
    const [, parameterName, operator, target, whenTrue, whenFalse] = conditional;
    const sourceValue = Number.parseFloat(values.get(normalizeParameterName(parameterName)));
    if (!Number.isFinite(sourceValue)) return null;

    const targetValue = Number(target);
    const comparison = {
      ">": sourceValue > targetValue,
      ">=": sourceValue >= targetValue,
      "<": sourceValue < targetValue,
      "<=": sourceValue <= targetValue,
      "=": sourceValue === targetValue,
      "==": sourceValue === targetValue,
      "!=": sourceValue !== targetValue,
    }[operator];
    return comparison ? whenTrue : whenFalse;
  }

  let hasMissingValue = false;
  const expression = source.replace(/\{([^{}]+)\}/g, (_match, parameterName) => {
    const value = Number.parseFloat(values.get(normalizeParameterName(parameterName)));
    if (!Number.isFinite(value)) {
      hasMissingValue = true;
      return "0";
    }
    return String(value);
  });

  if (hasMissingValue || !expression || !/^[\d\s.+\-*/()%]+$/.test(expression)) {
    return null;
  }

  try {
    const result = Function(`"use strict"; return (${expression});`)();
    return Number.isFinite(result) ? result : null;
  } catch (_error) {
    return null;
  }
}

function normalizeSubmittedParameter(parameter = {}) {
  return {
    parameterName: String(parameter.parameter_name || "").trim(),
    value: String(parameter.value ?? "").trim(),
    unit: String(parameter.unit || "").trim(),
    normalRange: String(parameter.normal_range || "").trim(),
    includeInReport: parameter.include_in_report !== false && parameter.include_in_report !== 0,
    valueBold: Object.prototype.hasOwnProperty.call(parameter, 'value_bold') ? (parameter.value_bold === true || parameter.value_bold === 1) : undefined,
    manualOverride: parameter.manualOverride === true
      || parameter.manual_override === true
      || parameter.manualOverride === 1
      || parameter.manual_override === 1,
  };
}

function isOutsideBoldLimits(value, lower, upper) {
  const text = String(value ?? '').trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return false;
  const number = Number(text);
  if (!Number.isFinite(number)) return false;
  return (lower != null && number < lower) || (upper != null && number > upper);
}

function parseSimpleReferenceLimits(value) {
  const number = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)';
  const text = String(value || '');
  // The stored limits are inclusive. Strict inequalities cannot be mapped
  // without changing the meaning of the boundary value.
  const oneSided = new RegExp(`^\\s*(<=|>=|≤|≥)\\s*(${number})\\s*$`).exec(text);
  if (oneSided) {
    const limit = Number(oneSided[2]);
    return Number.isFinite(limit) ? (/^(<=|≤)$/.test(oneSided[1]) ? { lower:null, upper:limit } : { lower:limit, upper:null }) : null;
  }
  const match = new RegExp(`^\\s*(${number})\\s*(?:-|–|—|to)\\s*(${number})\\s*$`, 'i').exec(text);
  if (!match) return null;
  const lower = Number(match[1]), upper = Number(match[2]);
  return Number.isFinite(lower) && Number.isFinite(upper) && lower <= upper ? { lower, upper } : null;
}

function applyCalculatedParameters(catalogParameters = [], submittedParameters = []) {
  const submittedByName = new Map();
  submittedParameters.forEach((parameter) => {
    const normalized = normalizeSubmittedParameter(parameter);
    if (normalized.parameterName) {
      submittedByName.set(normalizeParameterName(normalized.parameterName), normalized);
    }
  });

  if (!catalogParameters.length) {
    return Array.from(submittedByName.values()).map((parameter) => ({
      parameter_name: parameter.parameterName,
      value: parameter.value,
      unit: parameter.unit,
      normal_range: parameter.normalRange,
      reference_value_customized: false,
      include_in_report: parameter.includeInReport ? 1 : 0,
      ...(parameter.valueBold === undefined ? {} : { value_bold: parameter.valueBold ? 1 : 0 }),
      entry_mode: "manual",
    }));
  }

  const rows = catalogParameters.map((parameter) => {
    const parameterName = String(parameter.parameter_name || "").trim();
    const submitted = submittedByName.get(normalizeParameterName(parameterName));
    const entryMode = parameter.entry_mode === "calculated" ? "calculated" : "manual";
    // A technician can deliberately correct a calculated value.  Store that
    // correction as manual so future saves and report rendering preserve it.
    const manualOverride = entryMode === "calculated" && submitted?.manualOverride === true;
    const referenceCustomized = parameter.reference_value_customized === 1 || parameter.reference_value_customized === true;
    return {
      parameter_name: parameterName,
      value: entryMode === "manual" || manualOverride ? (submitted?.value || "") : "",
      unit: String(parameter.unit || submitted?.unit || "").trim(),
      normal_range: String(parameter.normal_range || (referenceCustomized ? "" : submitted?.normalRange) || "").trim(),
      reference_value_customized: referenceCustomized,
      include_in_report: submitted?.includeInReport === false ? 0 : 1,
      ...(submitted?.valueBold === undefined ? {} : { value_bold: submitted.valueBold ? 1 : 0 }),
      entry_mode: manualOverride ? "manual" : entryMode,
      calculation_formula: entryMode === "calculated" && !manualOverride ? String(parameter.calculation_formula || "").trim() : "",
      calculation_precision: clampPrecision(parameter.calculation_precision),
    };
  });

  const values = new Map(rows.map((row) => [normalizeParameterName(row.parameter_name), row.value]));
  const fieldMap = new Map(rows.map(row => [normalizeParameterName(row.parameter_name), row]));
  const calculatedRows = rows.filter((row) => row.entry_mode === "calculated");

  // A formula may depend on another calculated value, so calculate repeatedly
  // until the dependency chain has settled.
  for (let pass = 0; pass < calculatedRows.length; pass += 1) {
    calculatedRows.forEach((row) => {
      const lipidValue = lipidCalculations.evaluate(row.calculation_formula, fieldMap, row.unit);
      const calculated = lipidValue === undefined ? evaluateFormula(row.calculation_formula, values) : lipidValue;
      const value = calculated === null
        ? ""
        : typeof calculated === "string"
          ? calculated
          : calculated.toFixed(row.calculation_precision);
      row.value = value;
      values.set(normalizeParameterName(row.parameter_name), value);
    });
  }

  return rows.map(({ calculation_formula, calculation_precision, ...row }) => row);
}

module.exports = {
  applyCalculatedParameters,
  isOutsideBoldLimits,
  parseSimpleReferenceLimits,
  evaluateFormula,
  normalizeParameterName,
};
