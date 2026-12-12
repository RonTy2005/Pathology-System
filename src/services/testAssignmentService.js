const { all } = require("../db/helpers");
const { ROLES, isAdministrativeRole } = require("../config/constants");
const { MODALITIES, forTechnician } = require("../../frontend/scripts/diagnostic-modalities");

// The person registering a patient must not determine who can enter the
// result. Assignment follows the department of the booked test instead.
const modalityMatchers = {
  other: (category) => category === "otherdiagnostic",
  xray: (category, name) => category === "xray" || /x[ -]?ray/.test(name),
  ncv: (_category, name) => /\b(ncv|nerve conduction)\b/.test(name),
  pft: (category, name) => category === "pft" || /\b(?:pft|pulmonary function|spirometr\w*)\b/.test(name),
  cardiology: (category, name) => category === "cardiology" || /\b(?:ecg|echo|echocardi\w*|tmt)\b/.test(name),
  uroflowmetry: (category, name) => category === "uroflowmetry" || /uroflow/.test(name),
  eeg: (category, name) => category === "neurology" || /\b(?:eeg|electroencephal\w*)\b/.test(name),
  endoscopy: (category, name) => /endosc|colonoscopy|coloscopy/.test(category + " " + name),
  ct: (category, name) => category === "ctscan" || /\bct\s*(scan|brain|chest|abdomen|head|neck|spine|pns|angiography|urography)/.test(name),
  mri: (category, name) => category === "mri" || /\bmri\b|magnetic resonance/.test(name),
  usg: (category, name) => ["radiology", "usg", "ultrasound", "ultrasonography"].includes(category)
    || /\b(usg|ultrasound|ultrasonography|tvs|transvaginal|follicular study)\b/.test(name),
};

function getImagingDepartmentForStudy(category, testName) {
  const normalizedCategory = String(category || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const normalizedName = String(testName || "").toLowerCase();
  // Recognize specialist studies before the legacy Radiology category.
  const key = Object.keys(modalityMatchers).find((candidate) => modalityMatchers[candidate](normalizedCategory, normalizedName));
  return MODALITIES.find((modality) => modality.key === key) || null;
}

function getAllowedModalities(user) {
  return isAdministrativeRole(user?.role)
    ? MODALITIES.map((modality) => modality.key)
    : forTechnician(user?.role, user?.diagnosticModalities);
}

function getTestDepartmentRole(test = {}) {
  const modality = getImagingDepartmentForStudy(test.category, test.name || test.customName);
  return (modality && (modality.legacyRole || ROLES.DIAGNOSTIC_TECHNICIAN))
    || ROLES.BLOOD_SAMPLE_TECHNICIAN;
}

async function getAssignedTechnicianId(test, position = 0) {
  // External/custom tests have no local result-entry workflow to assign.
  if (!test || test.isCustom || test.isOutside) return null;

  const modality = getImagingDepartmentForStudy(test.category, test.name);
  const candidates = modality
    ? (await all(
        "SELECT id, role, diagnostic_modalities FROM users WHERE role IN (?, ?) AND active = 1 ORDER BY id ASC",
        [modality.legacyRole, ROLES.DIAGNOSTIC_TECHNICIAN]
      )).filter((user) => forTechnician(user.role, user.diagnostic_modalities).includes(modality.key))
    : await all("SELECT id FROM users WHERE role = ? AND active = 1 ORDER BY id ASC", [ROLES.BLOOD_SAMPLE_TECHNICIAN]);
  if (!candidates.length) return null;
  return candidates[Math.abs(Number(position) || 0) % candidates.length].id;
}

module.exports = { getTestDepartmentRole, getImagingDepartmentForStudy, getAllowedModalities, getAssignedTechnicianId };
