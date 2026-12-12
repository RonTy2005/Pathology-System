(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DiagnosticModalities = factory();
})(typeof globalThis === "object" ? globalThis : this, function () {
  const TECHNICIAN_ROLE = "diagnostic_technician";
  const MODALITIES = [
    { key: "usg", label: "USG", legacyRole: "usg_technician" },
    { key: "ct", label: "CT Scan", legacyRole: "ct_technician" },
    { key: "mri", label: "MRI", legacyRole: "mri_technician" },
    { key: "xray", label: "X-Ray", legacyRole: "xray_technician" },
    { key: "ncv", label: "NCV", legacyRole: "ncv_technician" },
    { key: "pft", label: "PFT / Spirometry", legacyRole: "pft_technician" },
    { key: "cardiology", label: "Cardiology (Echo, ECG, TMT)", legacyRole: "cardiology_technician" },
    { key: "uroflowmetry", label: "Uroflowmetry", legacyRole: "uroflowmetry_technician" },
    { key: "eeg", label: "EEG", legacyRole: "eeg_technician" },
    { key: "endoscopy", label: "Endoscopy", legacyRole: "endoscopy_technician" },
    { key: "other", label: "Other (Other Diagnostic category)", legacyRole: null },
  ];

  function forTechnician(role, storedModalities) {
    if (role !== TECHNICIAN_ROLE) {
      const legacy = MODALITIES.find((modality) => modality.legacyRole === role);
      return legacy ? [legacy.key] : [];
    }

    let keys = storedModalities;
    if (typeof keys === "string") {
      try { keys = JSON.parse(keys); } catch (_error) { return []; }
    }
    if (!Array.isArray(keys)) return [];
    return MODALITIES.filter((modality) => keys.includes(modality.key)).map((modality) => modality.key);
  }

  return { TECHNICIAN_ROLE, MODALITIES, forTechnician };
});
