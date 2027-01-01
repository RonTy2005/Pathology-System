(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PatientAge = factory();
})(typeof globalThis === "object" ? globalThis : this, function () {
  // Keep bare numbers in years for older clients. Never estimate years from a description.
  const years = /^\d+(?:\.\d+)?$/;

  function parse(value) {
    if (value == null) return null;
    if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
    if (typeof value !== "string") return undefined;
    const text = value.trim();
    if (!text) return null;
    if (text.length > 64 || /[\x00-\x1f\x7f]/.test(text) || /^-\d+(?:\.\d+)?$/.test(text)) return undefined;
    return years.test(text) ? Number(text) : text;
  }

  function validOnline(value) {
    const age = parse(value);
    return value === null || typeof age === "string" || (Number.isInteger(age) && age <= 150);
  }

  function format(value, suffix = "Years", empty = "-") {
    const text = String(value ?? "").trim();
    return years.test(text) ? text + " " + suffix : text || empty;
  }

  return { parse, validOnline, format };
});
