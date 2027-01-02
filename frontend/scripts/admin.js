let currentAdminUser = protectPage();
if (!currentAdminUser) {
  throw new Error("Sign in to access this workspace.");
}
const isEmbeddedCatalogueMode = new URLSearchParams(window.location.search).get("catalogOnly") === "1";
const isEmbeddedAssociateMode = window.self !== window.top && new URLSearchParams(window.location.search).get("associatesOnly") === "1";
if (isEmbeddedCatalogueMode || isEmbeddedAssociateMode) document.body.classList.add("catalogue-embedded");
if (!["superadmin", "admin", "manager"].includes(currentAdminUser.role)
    && !["manage_tests", "manage_users", "manage_associates"].some(hasPermission)) {
  window.location.replace(getRoleHome(currentAdminUser.role, currentAdminUser));
  throw new Error("You don't have permission to access this workspace.");
}

const overviewCards = document.getElementById("overviewCards");
const userList = document.getElementById("userList");
const employeeSearch = document.getElementById("employeeSearch");
const employeeDirectorySummary = document.getElementById("employeeDirectorySummary");
const refreshUsersBtn = document.getElementById("refreshUsersBtn");
const doctorList = document.getElementById("doctorList");
const auditLog = document.getElementById("auditLog");
const associateList = document.getElementById("associateList");
const testList = document.getElementById("testList");
const permissionGrid = document.getElementById("permissionGrid");
const accessControlGrid = document.getElementById("accessControlGrid");
const idCardCanvas = document.getElementById("idCardCanvas");
const idCardSummary = document.getElementById("idCardSummary");
const idCardSearch = document.getElementById("idCardSearch");
const idCardSearchResults = document.getElementById("idCardSearchResults");
const testCatalogSearch = document.getElementById("testCatalogSearch");
const usernameInput = document.getElementById("newUsername");
const passwordInput = document.getElementById("newPassword");
const usernameLabel = document.getElementById("usernameLabel");
const passwordLabel = document.getElementById("passwordLabel");
const credentialHelp = document.getElementById("credentialHelp");
const workspaceEmptyState = document.getElementById("workspaceEmptyState");
const financialDateFrom = document.getElementById("financialDateFrom");
const financialDateTo = document.getElementById("financialDateTo");
const financialSummaryCards = document.getElementById("financialSummaryCards");
const doctorCommissionList = document.getElementById("doctorCommissionList");
const associateCommissionList = document.getElementById("associateCommissionList");
const dueReportDoctorFilter = document.getElementById("dueReportDoctorFilter");
const dueReportSummaryCards = document.getElementById("dueReportSummaryCards");
const dueReportList = document.getElementById("dueReportList");
const salaryForm = document.getElementById("salaryForm");
const salaryPaymentForm = document.getElementById("salaryPaymentForm");
const salaryList = document.getElementById("salaryList");
const salarySummaryCards = document.getElementById("salarySummaryCards");
const auditDueReportDateFrom = document.getElementById("auditDueReportDateFrom");
const auditDueReportDateTo = document.getElementById("auditDueReportDateTo");
const auditDueReportSummary = document.getElementById("auditDueReportSummary");
const auditDueReportList = document.getElementById("auditDueReportList");
const patientDataDateFrom = document.getElementById("patientDataDateFrom");
const patientDataDateTo = document.getElementById("patientDataDateTo");
const downloadPatientDataCsvBtn = document.getElementById("downloadPatientDataCsvBtn");
const patientDataMessage = document.getElementById("patientDataMessage");
const businessSettingsForm = document.getElementById("businessSettingsForm");
const businessNameInput = document.getElementById("businessName");
const businessAddressInput = document.getElementById("businessAddress");
const businessPhoneInput = document.getElementById("businessPhone");
const businessEmailInput = document.getElementById("businessEmail");
const registrationNoInput = document.getElementById("registrationNo");
const patientPortalBaseUrlInput = document.getElementById("patientPortalBaseUrl");
const diagnosticWebsiteAvailableInputs = document.querySelectorAll('input[name="diagnosticWebsiteAvailable"]');
const businessOpeningTimeInput = document.getElementById("businessOpeningTime");
const businessClosingTimeInput = document.getElementById("businessClosingTime");
const businessLogoFileInput = document.getElementById("businessLogoFile");
const businessLogoPreview = document.getElementById("businessLogoPreview");
const businessLogoPreviewEmpty = document.getElementById("businessLogoPreviewEmpty");
const removeBusinessLogoBtn = document.getElementById("removeBusinessLogoBtn");
const letterheadFileInput = document.getElementById("letterheadFile");
const defaultReportOutputStyle = document.getElementById("defaultReportOutputStyle");
const reportHeaderSpaceInput = document.getElementById("reportHeaderSpaceMm");
const reportFooterSpaceInput = document.getElementById("reportFooterSpaceMm");
const letterheadPreviewCanvas = document.getElementById("letterheadPreviewCanvas");
const letterheadPreview = document.getElementById("letterheadPreview");
const letterheadPreviewEmpty = document.getElementById("letterheadPreviewEmpty");
const reportHeaderGuideLabel = document.getElementById("reportHeaderGuideLabel");
const reportFooterGuideLabel = document.getElementById("reportFooterGuideLabel");
const previewLetterheadBtn = document.getElementById("previewLetterheadBtn");
const removeLetterheadBtn = document.getElementById("removeLetterheadBtn");
const letterheadPreviewDialog = document.getElementById("letterheadPreviewDialog");
const letterheadPreviewLarge = document.getElementById("letterheadPreviewLarge");
const closeLetterheadPreviewBtn = document.getElementById("closeLetterheadPreviewBtn");
const reportDoctorSignatureForm = document.getElementById("reportDoctorSignatureForm");
const reportDoctorsList = document.getElementById("reportDoctorsList");
const addReportDoctorBtn = document.getElementById("addReportDoctorBtn");
const reportDoctorEditorHeading = document.getElementById("reportDoctorEditorHeading");
const reportDoctorNameInput = document.getElementById("reportDoctorName");
const reportDoctorCategoryInput = document.getElementById("reportDoctorCategory");
const reportDoctorQualificationInput = document.getElementById("reportDoctorQualification");
const reportDoctorRegistrationNoInput = document.getElementById("reportDoctorRegistrationNo");
const reportDoctorSignatureFileInput = document.getElementById("reportDoctorSignatureFile");
const reportDoctorSignaturePreview = document.getElementById("reportDoctorSignaturePreview");
const reportDoctorSignaturePreviewEmpty = document.getElementById("reportDoctorSignaturePreviewEmpty");
const reportDoctorSignatureZoomInput = document.getElementById("reportDoctorSignatureZoom");
const reportDoctorSignatureOffsetXInput = document.getElementById("reportDoctorSignatureOffsetX");
const reportDoctorSignatureOffsetYInput = document.getElementById("reportDoctorSignatureOffsetY");
const reportDoctorSignatureBrightnessInput = document.getElementById("reportDoctorSignatureBrightness");
const reportDoctorSignatureContrastInput = document.getElementById("reportDoctorSignatureContrast");
const reportDoctorSignatureZoomValue = document.getElementById("reportDoctorSignatureZoomValue");
const reportDoctorSignatureOffsetXValue = document.getElementById("reportDoctorSignatureOffsetXValue");
const reportDoctorSignatureOffsetYValue = document.getElementById("reportDoctorSignatureOffsetYValue");
const reportDoctorSignatureBrightnessValue = document.getElementById("reportDoctorSignatureBrightnessValue");
const reportDoctorSignatureContrastValue = document.getElementById("reportDoctorSignatureContrastValue");
const resetReportDoctorSignatureAdjustmentsBtn = document.getElementById("resetReportDoctorSignatureAdjustmentsBtn");
const removeReportDoctorSignatureBtn = document.getElementById("removeReportDoctorSignatureBtn");
const adminSubscriptionStatus = document.getElementById("adminSubscriptionStatus");

const editingDoctorId = document.getElementById("editingDoctorId");
const doctorNameInput = document.getElementById("doctorName");
const doctorPhoneInput = document.getElementById("doctorPhone");
const doctorSpecializationInput = document.getElementById("doctorSpecialization");
const doctorCommissionInput = document.getElementById("doctorCommission");
const doctorCommissionRules = document.getElementById("doctorCommissionRules");
const addDoctorRuleBtn = document.getElementById("addDoctorRuleBtn");
const saveDoctorBtn = document.getElementById("saveDoctorBtn");
const clearDoctorFormBtn = document.getElementById("clearDoctorFormBtn");

const ROLE_DEFAULTS = {
  na: [],
  receptionist: ["manage_patients", "manage_billing", "collect_due_payments", "view_reports"],
  blood_sample_technician: ["manage_patients", "manage_billing", "view_reports", "enter_blood_results", "finalize_reports", "print_reports"],
  usg_technician: ["manage_patients", "manage_billing", "view_reports", "print_reports"],
  mri_technician: ["manage_patients", "manage_billing", "view_reports", "print_reports"],
  ct_technician: ["view_reports"],
  xray_technician: ["view_reports", "print_reports"],
  ncv_technician: ["view_reports", "print_reports"],
  pft_technician: ["view_reports", "print_reports"],
  cardiology_technician: ["view_reports", "print_reports"],
  uroflowmetry_technician: ["view_reports", "print_reports"],
  eeg_technician: ["view_reports", "print_reports"],
  endoscopy_technician: ["view_reports", "print_reports"],
  manager: [
    "manage_patients",
    "manage_billing",
    "collect_due_payments",
    "view_reports",
    "download_reports",
    "share_whatsapp_pdf",
    "print_reports",
    "manage_tests",
    "manage_doctors",
    "manage_associates",
  ],
  admin: [
    "manage_patients",
    "manage_billing",
    "collect_due_payments",
    "backdate_registration",
    "edit_patient_entries",
    "delete_patients",
    "view_reports",
    "download_reports",
    "share_whatsapp_pdf",
    "enter_blood_results",
    "finalize_reports",
    "print_reports",
    "manage_users",
    "manage_tests",
    "manage_doctors",
    "manage_associates",
    "manage_id_cards",
    "assign_collection_cases",
  ],
};

const PERMISSION_LABELS = [
  ["manage_patients", "Patient registration (New Patient workspace)"],
  ["backdate_registration", "Back date registration (change registration date and time)"],
  ["edit_patient_entries", "Edit patient entries (add or remove tests, edit prices, collection charges and referring doctor)"],
  ["manage_billing", "Billing and bill access"],
  ["collect_due_payments", "Bill collection (collect outstanding due amounts)"],
  ["delete_patients", "Delete patients"],
  ["view_reports", "View reports"],
  ["download_reports", "Download report PDF"],
  ["share_whatsapp_pdf", "WhatsApp report PDF"],
  ["enter_blood_results", "Enter blood test results"],
  ["finalize_reports", "Finalize blood reports"],
  ["print_reports", "Print reports"],
  ["manage_users", "Manage users"],
  ["manage_tests", "Test Catalogue"],
  ["manage_doctors", "Manage doctors"],
  ["manage_associates", "Manage associates"],
  ["manage_id_cards", "Edit ID cards"],
  ["assign_collection_cases", "Assign online collection cases"],
];
const PERMISSION_LABEL_MAP = Object.fromEntries(PERMISSION_LABELS);

const ACCESS_CONTROL_LABELS = [
  ["multiple_report_print", "Multiple report printing of a patient"],
  ["multiple_report_edit", "Editing report of a patient multiple times"],
  ["multiple_bill_print", "Multiple bill print of a patient"],
  ["add_associate", "Entry of associate"],
  ["edit_patient_details", "Edit patient details"],
];

const ROLE_ACCESS_CONTROL_DEFAULTS = {
  na: {
    multiple_report_print: false,
    multiple_report_edit: false,
    multiple_bill_print: false,
    add_doctor: false,
    add_associate: false,
    edit_patient_details: false,
  },
  receptionist: {
    multiple_report_print: false,
    multiple_report_edit: false,
    multiple_bill_print: false,
    add_doctor: false,
    add_associate: false,
    edit_patient_details: true,
  },
  blood_sample_technician: {
    multiple_report_print: false,
    multiple_report_edit: false,
    multiple_bill_print: false,
    add_doctor: false,
    add_associate: false,
    edit_patient_details: false,
  },
  usg_technician: {
    multiple_report_print: false,
    multiple_report_edit: false,
    multiple_bill_print: false,
    add_doctor: false,
    add_associate: false,
    edit_patient_details: false,
  },
  mri_technician: {
    multiple_report_print: false,
    multiple_report_edit: false,
    multiple_bill_print: false,
    add_doctor: false,
    add_associate: false,
    edit_patient_details: false,
  },
  ct_technician: {
    multiple_report_print: false,
    multiple_report_edit: false,
    multiple_bill_print: false,
    add_doctor: false,
    add_associate: false,
    edit_patient_details: false,
  },
  manager: {
    multiple_report_print: true,
    multiple_report_edit: false,
    multiple_bill_print: true,
    add_doctor: true,
    add_associate: true,
    edit_patient_details: true,
  },
  admin: {
    multiple_report_print: false,
    multiple_report_edit: false,
    multiple_bill_print: false,
    add_doctor: true,
    add_associate: true,
    edit_patient_details: true,
  },
};

let ID_CARD_ADDRESS = "";
let ID_CARD_PHONE = "";

let selectedProfileImage = "";
let selectedUserForCard = null;
let usersCache = [];
let doctorsCache = [];
let testsCache = [];
let sectionNavigationInitialized = false;
let testCategories = [];
let letterheadDataUrl = null;
let letterheadHasPendingChange = false;
let businessLogoDataUrl = null;
let businessLogoHasPendingChange = false;
let reportDoctorSignatureDataUrl = null;
let reportDoctorSignatureHasPendingChange = false;
let reportDoctorSignatureSourceImage = null;
let reportDoctorsDraft = [];
let activeReportDoctorIndex = 0;
let reportDoctorEditorBusy = false;
let reportDoctorPdfJsPromise = null;

const ADMIN_ONLY_WINDOWS = new Set([
  "#window-registration-payments",
  "#window-report-doctor-signature",
  "#window-employee-management",
  "#window-id-card-studio",
  "#window-system-actions",
  "#window-due-reports-audit",
  "#window-track-patient",
  "#window-track-activity",
  "#window-track-user",
  "#window-daily-patient-review",
]);
const SUPERADMIN_ONLY_WINDOWS = new Set(["#window-business-settings"]);

function isDefaultSystemAdministrator() {
  return currentAdminUser?.username === "RonTy";
}

function isAdminRole() {
  return isAdministrativeRole(currentAdminUser?.role);
}

function isCatalogueWorkspaceUser() {
  return !isAdminRole() && currentAdminUser?.role !== "manager";
}

function isSuperadminRole() {
  return currentAdminUser?.role === "superadmin";
}

function formatSubscriptionDate(value) {
  if (!value) return "not set";
  return new Date(`${value}T12:00:00`).toLocaleDateString("en-IN", {
    day: "2-digit", month: "long", year: "numeric",
  });
}

function renderAdminSubscriptionStatus(subscription) {
  if (adminSubscriptionStatus) adminSubscriptionStatus.textContent = [
    subscription.plan==='forever_free'?'Forever Free · ₹1 per registration':subscription.plan?.toUpperCase(), subscription.status?.replace('_',' '), subscription.expiresOn && 'Valid through '+subscription.expiresOn,
    subscription.overdue && 'Overdue registration fees · Open Finance → Registration payments',
    subscription.checkBy?'Monthly check-in due by '+subscription.checkBy:subscription.daysRemaining+' days left'
  ].filter(Boolean).join(' · ');
}

function setFacilityTypes(types = []) {
  const selected = new Set(types);
  document.querySelectorAll('input[name="facilityTypes"]').forEach((input) => {
    input.checked = selected.has(input.value);
  });
}

function getFacilityTypes() {
  return Array.from(document.querySelectorAll('input[name="facilityTypes"]:checked'))
    .map((input) => input.value);
}

function canOpenWindow(hash) {
  if (isEmbeddedAssociateMode && hash !== "#window-associate-setup") return false;
  if (hash === "#window-associate-setup") return hasPermission("manage_associates");
  if (hash === "#window-test-catalog") return canManageTests();
  if (hash === "#window-employee-management") return hasPermission('manage_users');
  if (isCatalogueWorkspaceUser()) return false;
  if (hash === "#window-new-visit") return isAdminRole() && hasPermission("manage_patients");
  if (hash === "#window-results-entry") return isAdminRole() && (hasPermission("enter_blood_results") || hasPermission("finalize_reports"));
  if (hash === "#window-reports") return isAdminRole() && (hasPermission("view_reports") || hasPermission("print_reports") || hasPermission("download_reports"));
  if (hash === "#window-billing") return isAdminRole() && hasPermission("manage_billing");
  if (hash === "#window-due-collection") return isAdminRole() && (hasPermission("collect_due_payments") || hasPermission("manage_billing"));
  if (hash === "#window-patient-management") {
    return hasAccessControl("edit_patient_details")
      || hasPermission("manage_patients")
      || hasPermission("edit_patient_entries")
      || hasPermission("manage_billing");
  }
  if (SUPERADMIN_ONLY_WINDOWS.has(hash)) return isSuperadminRole();
  return isAdminRole() || !ADMIN_ONLY_WINDOWS.has(hash);
}

function configureSectionAccess() {
  if (isCatalogueWorkspaceUser()) {
    document.querySelectorAll(".sidebar-nav a").forEach((link) => {
      const hash = link.getAttribute("href");
      link.hidden = !(canOpenWindow(hash) || link.dataset.returnToWorkspace === 'true'
        || link.hasAttribute('data-profile-link')
        || (link.hasAttribute('data-collection-request-launcher') && hasPermission('assign_collection_cases')));
    });
    syncAdminNavigationGroups();
    return;
  }
  document.querySelectorAll(".sidebar-nav a").forEach((link) => {
    const hash = link.getAttribute("href");
    if (SUPERADMIN_ONLY_WINDOWS.has(hash)) link.hidden = !isSuperadminRole();
    else if (ADMIN_ONLY_WINDOWS.has(hash)) link.hidden = !isAdminRole();
  });
  const newPatientLink = document.getElementById("adminNewPatientLink");
  if (newPatientLink) newPatientLink.hidden = !canOpenWindow("#window-new-visit");
  const patientManagementLink = document.getElementById("adminPatientManagementLink");
  if (patientManagementLink) patientManagementLink.hidden = !canOpenWindow("#window-patient-management");
  const resultsEntryLink = document.getElementById("adminResultsEntryLink");
  if (resultsEntryLink) resultsEntryLink.hidden = !canOpenWindow("#window-results-entry");
  const reportsLink = document.getElementById("adminReportsLink");
  if (reportsLink) reportsLink.hidden = !canOpenWindow("#window-reports");
  const billingLink = document.getElementById("adminBillingLink");
  if (billingLink) billingLink.hidden = !canOpenWindow("#window-billing");
  const dueCollectionLink = document.getElementById("adminDueCollectionLink");
  if (dueCollectionLink) dueCollectionLink.hidden = !canOpenWindow("#window-due-collection");
  const testCatalogLink = document.getElementById("adminTestCatalogLink");
  if (testCatalogLink) testCatalogLink.hidden = !canManageTests();
  const userLink = document.querySelector('.sidebar-nav a[href="#window-employee-management"]');
  if (userLink) userLink.hidden = !hasPermission('manage_users');
  const associateLink = document.querySelector('.sidebar-nav a[href="#window-associate-setup"]');
  if (associateLink) associateLink.hidden = !canOpenWindow("#window-associate-setup");
  syncAdminNavigationGroups();
}

function syncAdminNavigationGroups() {
  document.querySelectorAll('.admin-nav-group').forEach(group => {
    group.hidden = !Array.from(group.querySelectorAll('a')).some(link => !link.hidden);
  });
}

async function refreshCloudSyncStatus() {
  const element = document.getElementById('cloudSyncStatus');
  if (!element || !isSuperadminRole()) return;
  try {
    const status = await API.request('/api/settings/business/cloud-sync');
    const activation = document.getElementById('activationStatus');
    if (activation) {
      const reason = status.collectorProvision?.message;
      activation.textContent = reason ? [reason, status.labId && 'Cloud lab ID: ' + status.labId].filter(Boolean).join(' ') : '';
    }
    const labId = document.getElementById('cloudLabId');
    if (labId) { labId.hidden = !status.labId; labId.textContent = status.labId ? `Cloud lab ID: ${status.labId}` : ''; }
    if (!status.enabled) {
      element.textContent = 'Cloud sync is not running on this server.';
    } else {
      const connection = status.connected ? 'Connected' : 'Connecting';
      element.textContent = `${connection} · ${status.pendingUploads} upload(s) and ${status.pendingRemovals} removal(s) waiting.${status.message ? ` ${status.message}` : ''}${status.monitoring?.message ? ` Monitoring: ${status.monitoring.message}` : ''}${status.catalogue?.message ? ` Catalogue: ${status.catalogue.message}` : ''}${status.collectorBookings?.message ? ` Bookings: ${status.collectorBookings.message}` : ''}${status.staff?.message ? ` Accounts: ${status.staff.message}` : ''}`;
    }
  } catch (_error) {
    element.textContent = 'Cloud sync status is unavailable.';
  }
}

document.getElementById('cloudSyncRetry')?.addEventListener('click', async () => {
  try { await API.request('/api/settings/business/cloud-sync/retry', { method: 'POST' }); }
  catch (_error) { /* The status below explains if the service is unavailable. */ }
  await refreshCloudSyncStatus();
});

async function loadBusinessSettings() {
  if (!businessNameInput || !isSuperadminRole()) return;
  const [settings, letterhead, subscription, logo] = await Promise.all([
    API.request("/api/settings/business"),
    API.request("/api/settings/business/letterhead"),
    API.request("/api/settings/subscription"),
    API.request("/api/settings/business/logo"),
  ]);
  businessNameInput.value = settings.businessName || getBusinessName();
  const feeSettings = await API.request('/api/settings/collector');
  const onlineIds = await API.request('/api/settings/online-ids');
  const onlineIdsInput = document.getElementById('onlineIdsEnabled');
  if (onlineIdsInput) onlineIdsInput.checked = onlineIds.enabled;
  showMessage('onlineIdsMessage', onlineIds.synced ? 'The online ID setting is synchronized.' : 'Waiting for cloud synchronization; online access may not yet reflect this setting.', !onlineIds.synced);
  const feeInput = document.getElementById('collectorDefaultFee');
  if (feeInput) feeInput.value = feeSettings.collectionFeePaise == null ? '' : (feeSettings.collectionFeePaise / 100).toFixed(2);
  setFacilityTypes(settings.facilityTypes || []);
  if (businessAddressInput) businessAddressInput.value = settings.address || "";
  if (businessPhoneInput) businessPhoneInput.value = settings.phone || "";
  if (businessEmailInput) businessEmailInput.value = settings.email || "";
  if (registrationNoInput) registrationNoInput.value = settings.registrationNo || "";
  if (patientPortalBaseUrlInput) patientPortalBaseUrlInput.value = settings.patientPortalBaseUrl || "";
  const websiteAvailabilityValue = settings.diagnosticWebsiteAvailable === false ? "no" : "yes";
  diagnosticWebsiteAvailableInputs.forEach((input) => {
    input.checked = input.value === websiteAvailabilityValue;
  });
  if (businessOpeningTimeInput) businessOpeningTimeInput.value = settings.businessOpeningTime || "";
  if (businessClosingTimeInput) businessClosingTimeInput.value = settings.businessClosingTime || "";
  ID_CARD_ADDRESS = settings.address || "";
  ID_CARD_PHONE = settings.phone || "";
  if (defaultReportOutputStyle) {
    defaultReportOutputStyle.value = settings.defaultReportIncludesLetterhead === false ? "plain" : "letterhead";
  }
  if (reportHeaderSpaceInput) reportHeaderSpaceInput.value = settings.reportHeaderSpaceMm || 0;
  if (reportFooterSpaceInput) reportFooterSpaceInput.value = settings.reportFooterSpaceMm || 0;
  letterheadDataUrl = letterhead.letterheadDataUrl || null;
  letterheadHasPendingChange = false;
  businessLogoDataUrl = logo.businessLogoDataUrl || null;
  businessLogoHasPendingChange = false;
  if (letterheadFileInput) letterheadFileInput.value = "";
  if (businessLogoFileInput) businessLogoFileInput.value = "";
  updateBusinessLogoPreview();
  updateLetterheadPreview();
  renderAdminSubscriptionStatus(subscription);
  await refreshCloudSyncStatus();
}

async function saveBusinessSettings(event) {
  event.preventDefault();
  const businessName = businessNameInput?.value.trim() || "";
  const facilityTypes = getFacilityTypes();
  if (facilityTypes.length === 0) {
    showMessage("businessSettingsMessage", "Select at least one facility type.", true);
    return;
  }
  const { headerSpaceMm, footerSpaceMm } = normalizeReportLayoutInputs();
  const payload = {
    businessName,
    facilityTypes,
    address: businessAddressInput?.value.trim() || "",
    phone: businessPhoneInput?.value.trim() || "",
    email: businessEmailInput?.value.trim() || "",
    registrationNo: registrationNoInput?.value.trim() || "",
    patientPortalBaseUrl: patientPortalBaseUrlInput?.value.trim() || "",
    diagnosticWebsiteAvailable: Array.from(diagnosticWebsiteAvailableInputs)
      .find((input) => input.checked)?.value !== "no",
    businessOpeningTime: businessOpeningTimeInput?.value || "",
    businessClosingTime: businessClosingTimeInput?.value || "",
    defaultReportIncludesLetterhead: defaultReportOutputStyle?.value !== "plain",
    reportHeaderSpaceMm: headerSpaceMm,
    reportFooterSpaceMm: footerSpaceMm,
  };

  if (letterheadHasPendingChange) {
    payload.letterheadDataUrl = letterheadDataUrl;
  }
  if (businessLogoHasPendingChange) {
    payload.businessLogoDataUrl = businessLogoDataUrl;
  }

  try {
    const settings = await API.request("/api/settings/business", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    if (payload.businessLogoDataUrl !== undefined) {
      setBusinessLogo(payload.businessLogoDataUrl, settings.businessName);
      try { localStorage.setItem(BRANDING_UPDATED_KEY, String(Date.now())); } catch (_error) { /* Storage may be disabled. */ }
    } else {
      setBusinessName(settings.businessName);
    }
    ID_CARD_ADDRESS = settings.address || "";
    ID_CARD_PHONE = settings.phone || "";
    if (selectedUserForCard) drawIdCard(selectedUserForCard);
    letterheadHasPendingChange = false;
    businessLogoHasPendingChange = false;
    updateBusinessLogoPreview();
    updateLetterheadPreview();
    showMessage("businessSettingsMessage", "Business settings saved successfully.");
  } catch (error) {
    showMessage("businessSettingsMessage", error.message, true);
  }
}

function updateBusinessLogoPreview() {
  const hasLogo = Boolean(businessLogoDataUrl);
  if (businessLogoPreview) {
    businessLogoPreview.src = hasLogo ? businessLogoDataUrl : "";
    businessLogoPreview.hidden = !hasLogo;
  }
  if (businessLogoPreviewEmpty) businessLogoPreviewEmpty.hidden = hasLogo;
  if (removeBusinessLogoBtn) removeBusinessLogoBtn.disabled = !hasLogo;
}

async function selectBusinessLogoFile() {
  const file = businessLogoFileInput?.files?.[0];
  if (!file) return;

  if (!file.type.startsWith("image/")) {
    businessLogoFileInput.value = "";
    showMessage("businessSettingsMessage", "Please select an image file for the business logo.", true);
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    businessLogoFileInput.value = "";
    showMessage("businessSettingsMessage", "The business logo image must be 2 MB or smaller.", true);
    return;
  }

  try {
    businessLogoDataUrl = await readFileAsDataUrl(file);
    businessLogoHasPendingChange = true;
    updateBusinessLogoPreview();
    showMessage("businessSettingsMessage", "Business logo selected. Save business settings to apply it to bills and reports.");
  } catch (error) {
    showMessage("businessSettingsMessage", error.message, true);
  }
}

function removeBusinessLogo() {
  businessLogoDataUrl = null;
  businessLogoHasPendingChange = true;
  if (businessLogoFileInput) businessLogoFileInput.value = "";
  updateBusinessLogoPreview();
  showMessage("businessSettingsMessage", "Business logo will be removed when you save business settings.");
}

function updateLetterheadPreview() {
  const hasLetterhead = Boolean(letterheadDataUrl);

  if (letterheadPreview) {
    letterheadPreview.src = hasLetterhead ? letterheadDataUrl : "";
  }
  if (letterheadPreviewCanvas) letterheadPreviewCanvas.hidden = !hasLetterhead;
  if (letterheadPreviewEmpty) letterheadPreviewEmpty.hidden = hasLetterhead;
  if (letterheadPreviewLarge) letterheadPreviewLarge.src = hasLetterhead ? letterheadDataUrl : "";
  if (previewLetterheadBtn) previewLetterheadBtn.disabled = !hasLetterhead;
  if (removeLetterheadBtn) removeLetterheadBtn.disabled = !hasLetterhead;
  updateReportLayoutPreview();
}

function normalizeReportLayoutInputs() {
  let headerSpaceMm = Math.min(140, Math.max(0, Math.round(Number(reportHeaderSpaceInput?.value) || 0)));
  let footerSpaceMm = Math.min(140, Math.max(0, Math.round(Number(reportFooterSpaceInput?.value) || 0)));

  if (headerSpaceMm + footerSpaceMm > 240) {
    footerSpaceMm = 240 - headerSpaceMm;
  }
  if (reportHeaderSpaceInput) reportHeaderSpaceInput.value = headerSpaceMm;
  if (reportFooterSpaceInput) reportFooterSpaceInput.value = footerSpaceMm;

  return { headerSpaceMm, footerSpaceMm };
}

function updateReportLayoutPreview() {
  const { headerSpaceMm, footerSpaceMm } = normalizeReportLayoutInputs();
  const headerPercent = (headerSpaceMm / 297) * 100;
  const footerPercent = (footerSpaceMm / 297) * 100;

  if (letterheadPreviewCanvas) {
    letterheadPreviewCanvas.style.setProperty("--report-header-space", `${headerPercent}%`);
    letterheadPreviewCanvas.style.setProperty("--report-footer-space", `${footerPercent}%`);
  }
  if (reportHeaderGuideLabel) {
    reportHeaderGuideLabel.textContent = headerSpaceMm
      ? `Header reserved: ${headerSpaceMm} mm`
      : "Patient report starts at the top edge";
  }
  if (reportFooterGuideLabel) {
    reportFooterGuideLabel.textContent = footerSpaceMm
      ? `Footer reserved: ${footerSpaceMm} mm`
      : "No footer area reserved";
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Unable to read the selected image file."));
    reader.readAsDataURL(file);
  });
}

async function selectLetterheadFile() {
  const file = letterheadFileInput?.files?.[0];
  if (!file) return;

  if (!file.type.startsWith("image/")) {
    letterheadFileInput.value = "";
    showMessage("businessSettingsMessage", "Please select an image file for the letterhead.", true);
    return;
  }
  if (file.size > 4 * 1024 * 1024) {
    letterheadFileInput.value = "";
    showMessage("businessSettingsMessage", "The letterhead image must be 4 MB or smaller.", true);
    return;
  }

  try {
    letterheadDataUrl = await readFileAsDataUrl(file);
    letterheadHasPendingChange = true;
    updateLetterheadPreview();
    showMessage("businessSettingsMessage", "Letterhead selected. Preview it, then save your settings.");
  } catch (error) {
    showMessage("businessSettingsMessage", error.message, true);
  }
}

function removeLetterhead() {
  letterheadDataUrl = null;
  letterheadHasPendingChange = true;
  if (letterheadFileInput) letterheadFileInput.value = "";
  updateLetterheadPreview();
  showMessage("businessSettingsMessage", "Letterhead will be removed when you save your settings.");
}

function reportDoctorSignatureControls() {
  return [
    reportDoctorSignatureZoomInput,
    reportDoctorSignatureOffsetXInput,
    reportDoctorSignatureOffsetYInput,
    reportDoctorSignatureBrightnessInput,
    reportDoctorSignatureContrastInput,
  ].filter(Boolean);
}

function updateReportDoctorSignatureControlLabels() {
  if (reportDoctorSignatureZoomValue) reportDoctorSignatureZoomValue.textContent = `${reportDoctorSignatureZoomInput?.value || 100}%`;
  if (reportDoctorSignatureOffsetXValue) reportDoctorSignatureOffsetXValue.textContent = reportDoctorSignatureOffsetXInput?.value || "0";
  if (reportDoctorSignatureOffsetYValue) reportDoctorSignatureOffsetYValue.textContent = reportDoctorSignatureOffsetYInput?.value || "0";
  if (reportDoctorSignatureBrightnessValue) reportDoctorSignatureBrightnessValue.textContent = `${reportDoctorSignatureBrightnessInput?.value || 100}%`;
  if (reportDoctorSignatureContrastValue) reportDoctorSignatureContrastValue.textContent = `${reportDoctorSignatureContrastInput?.value || 100}%`;
}

function resetReportDoctorSignatureAdjustments({ render = true, markPending = false } = {}) {
  if (reportDoctorSignatureZoomInput) reportDoctorSignatureZoomInput.value = "100";
  if (reportDoctorSignatureOffsetXInput) reportDoctorSignatureOffsetXInput.value = "0";
  if (reportDoctorSignatureOffsetYInput) reportDoctorSignatureOffsetYInput.value = "0";
  if (reportDoctorSignatureBrightnessInput) reportDoctorSignatureBrightnessInput.value = "100";
  if (reportDoctorSignatureContrastInput) reportDoctorSignatureContrastInput.value = "100";
  updateReportDoctorSignatureControlLabels();
  if (render && reportDoctorSignatureSourceImage) {
    renderReportDoctorSignaturePreview({ markPending });
  }
}

function setReportDoctorSignatureEditorEnabled(enabled) {
  reportDoctorSignatureControls().forEach((control) => {
    control.disabled = !enabled;
  });
  if (resetReportDoctorSignatureAdjustmentsBtn) resetReportDoctorSignatureAdjustmentsBtn.disabled = !enabled;
  if (removeReportDoctorSignatureBtn) removeReportDoctorSignatureBtn.disabled = !enabled;
}

function loadSignatureImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Your browser could not read this signature image."));
    image.src = dataUrl;
  });
}

function renderReportDoctorSignaturePreview({ markPending = false } = {}) {
  if (!reportDoctorSignaturePreview) return;

  const context = reportDoctorSignaturePreview.getContext("2d");
  const width = reportDoctorSignaturePreview.width;
  const height = reportDoctorSignaturePreview.height;
  context.clearRect(0, 0, width, height);

  const hasSignature = Boolean(reportDoctorSignatureSourceImage);
  reportDoctorSignaturePreview.hidden = !hasSignature;
  if (reportDoctorSignaturePreviewEmpty) reportDoctorSignaturePreviewEmpty.hidden = hasSignature;
  setReportDoctorSignatureEditorEnabled(hasSignature);

  if (!hasSignature) return;

  const zoom = Number(reportDoctorSignatureZoomInput?.value || 100) / 100;
  const offsetX = Number(reportDoctorSignatureOffsetXInput?.value || 0) / 100;
  const offsetY = Number(reportDoctorSignatureOffsetYInput?.value || 0) / 100;
  const brightness = Number(reportDoctorSignatureBrightnessInput?.value || 100);
  const contrast = Number(reportDoctorSignatureContrastInput?.value || 100);
  const image = reportDoctorSignatureSourceImage;
  const baseScale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const drawWidth = image.naturalWidth * baseScale * zoom;
  const drawHeight = image.naturalHeight * baseScale * zoom;
  const maxOffsetX = Math.max(0, (drawWidth - width) / 2);
  const maxOffsetY = Math.max(0, (drawHeight - height) / 2);
  const x = (width - drawWidth) / 2 + maxOffsetX * offsetX;
  const y = (height - drawHeight) / 2 + maxOffsetY * offsetY;

  context.save();
  context.filter = `brightness(${brightness}%) contrast(${contrast}%)`;
  context.drawImage(image, x, y, drawWidth, drawHeight);
  context.restore();

  if (markPending) {
    reportDoctorSignatureDataUrl = reportDoctorSignaturePreview.toDataURL("image/png");
    reportDoctorSignatureHasPendingChange = true;
  }
}

async function setReportDoctorSignatureSource(dataUrl, { markPending = false } = {}) {
  if (!dataUrl) {
    reportDoctorSignatureSourceImage = null;
    reportDoctorSignatureDataUrl = null;
    resetReportDoctorSignatureAdjustments({ render: false });
    renderReportDoctorSignaturePreview();
    return;
  }

  reportDoctorSignatureSourceImage = await loadSignatureImage(dataUrl);
  resetReportDoctorSignatureAdjustments({ render: false });
  renderReportDoctorSignaturePreview({ markPending });
}

async function getPdfJs() {
  if (!reportDoctorPdfJsPromise) {
    reportDoctorPdfJsPromise = import("/vendor/pdfjs/pdf.mjs")
      .then((pdfjsLib) => {
        pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.mjs";
        return pdfjsLib;
      })
      .catch(() => new Promise((resolve, reject) => {
        // Electron 22 is the final runtime compatible with Windows 7. Its
        // PDF.js dependency exposes the classic browser bundle rather than
        // the modern module bundle used by current Windows installations.
        const existingLibrary = window.pdfjsLib;
        if (existingLibrary) {
          existingLibrary.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.js";
          resolve(existingLibrary);
          return;
        }

        const script = document.createElement("script");
        script.src = "/vendor/pdfjs/pdf.js";
        script.onload = () => {
          if (!window.pdfjsLib) {
            reject(new Error("The PDF reader could not be loaded."));
            return;
          }
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.js";
          resolve(window.pdfjsLib);
        };
        script.onerror = () => reject(new Error("The PDF reader could not be loaded."));
        document.head.appendChild(script);
      }));
  }
  return reportDoctorPdfJsPromise;
}

async function convertSignaturePdfToImage(file) {
  const pdfjsLib = await getPdfJs();
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const page = await pdf.getPage(1);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(2, 1600 / Math.max(baseViewport.width, baseViewport.height));
  const viewport = page.getViewport({ scale: Math.max(0.75, scale) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d", { alpha: false });
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  return canvas.toDataURL("image/png");
}

function captureActiveReportDoctor() {
  if (!reportDoctorsDraft[activeReportDoctorIndex]) return;
  reportDoctorsDraft[activeReportDoctorIndex] = {
    name: reportDoctorNameInput?.value.trim() || "",
    category: reportDoctorCategoryInput?.value === 'other' ? 'other' : 'blood',
    qualification: reportDoctorQualificationInput?.value.trim() || "",
    registrationNo: reportDoctorRegistrationNoInput?.value.trim() || "",
    signatureDataUrl: reportDoctorSignatureDataUrl,
  };
}

function renderReportDoctorsList() {
  [reportDoctorNameInput, reportDoctorCategoryInput, reportDoctorQualificationInput, reportDoctorRegistrationNoInput, reportDoctorSignatureFileInput].forEach(input => {
    if (input) input.disabled = reportDoctorEditorBusy;
  });
  const saveButton = reportDoctorSignatureForm?.querySelector('button[type="submit"]');
  if (saveButton) saveButton.disabled = reportDoctorEditorBusy;
  reportDoctorSignatureControls().forEach(control => { control.disabled = reportDoctorEditorBusy || !reportDoctorSignatureSourceImage; });
  if (removeReportDoctorSignatureBtn) removeReportDoctorSignatureBtn.disabled = reportDoctorEditorBusy || !reportDoctorSignatureSourceImage;
  if (resetReportDoctorSignatureAdjustmentsBtn) resetReportDoctorSignatureAdjustmentsBtn.disabled = reportDoctorEditorBusy || !reportDoctorSignatureSourceImage;
  if (addReportDoctorBtn) addReportDoctorBtn.disabled = reportDoctorEditorBusy || reportDoctorsDraft.length >= 24;
  if (!reportDoctorsList) return;
  reportDoctorsList.innerHTML = reportDoctorsDraft.map((doctor, index) => `
    <div class="report-doctor-card ${index === activeReportDoctorIndex ? "is-selected" : ""}">
      <strong>${escapeHtml(doctor.name || `Doctor ${index + 1}`)}</strong>
      <div class="helper">${doctor.category === 'other' ? 'Other modalities' : 'Blood / Pathology'}</div>
      <div class="helper">${escapeHtml(doctor.qualification || "")}</div>
      ${doctor.signatureDataUrl && /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(doctor.signatureDataUrl) ? `<img src="${doctor.signatureDataUrl}" alt="Doctor signature preview" />` : '<div class="helper">No signature image</div>'}
      <div class="actions">
        <button type="button" class="secondary-btn" data-edit-report-doctor="${index}" aria-pressed="${index === activeReportDoctorIndex}" ${reportDoctorEditorBusy ? "disabled" : ""}>Edit doctor</button>
        ${index > 0 ? `<button type="button" class="ghost-btn" data-remove-report-doctor="${index}" ${reportDoctorEditorBusy ? "disabled" : ""}>Remove doctor</button>` : ""}
      </div>
    </div>`).join("");
}

async function editReportDoctor(index, capture = true) {
  if (reportDoctorEditorBusy || !reportDoctorsDraft[index]) return;
  if (capture) captureActiveReportDoctor();
  activeReportDoctorIndex = index;
  const doctor = reportDoctorsDraft[index];
  reportDoctorEditorBusy = true;
  renderReportDoctorsList();
  if (reportDoctorEditorHeading) reportDoctorEditorHeading.textContent = `Edit doctor ${index + 1}`;
  if (reportDoctorNameInput) reportDoctorNameInput.value = doctor.name || "";
  if (reportDoctorCategoryInput) reportDoctorCategoryInput.value = doctor.category === 'other' ? 'other' : 'blood';
  if (reportDoctorQualificationInput) reportDoctorQualificationInput.value = doctor.qualification || "";
  if (reportDoctorRegistrationNoInput) reportDoctorRegistrationNoInput.value = doctor.registrationNo || "";
  if (reportDoctorSignatureFileInput) reportDoctorSignatureFileInput.value = "";
  reportDoctorSignatureHasPendingChange = false;
  reportDoctorSignatureDataUrl = doctor.signatureDataUrl || null;
  try {
    await setReportDoctorSignatureSource(reportDoctorSignatureDataUrl);
  } catch (error) {
    reportDoctorSignatureSourceImage = null;
    renderReportDoctorSignaturePreview();
    showMessage("reportDoctorSignatureMessage", error.message || "Unable to preview this signature. The saved image has been retained.", true);
  } finally {
    reportDoctorEditorBusy = false;
    renderReportDoctorsList();
  }
}

async function addReportDoctor() {
  if (reportDoctorEditorBusy || reportDoctorsDraft.length >= 24) return;
  captureActiveReportDoctor();
  reportDoctorsDraft.push({ name: "", category: "blood", qualification: "", registrationNo: "", signatureDataUrl: null });
  await editReportDoctor(reportDoctorsDraft.length - 1, false);
  reportDoctorNameInput?.focus();
}

async function removeAdditionalReportDoctor(index) {
  if (reportDoctorEditorBusy || index <= 0 || !reportDoctorsDraft[index]) return;
  if (!window.confirm("Remove this reporting doctor? The change takes effect only after you save all report doctors.")) return;
  captureActiveReportDoctor();
  reportDoctorsDraft.splice(index, 1);
  const nextIndex = activeReportDoctorIndex === index ? 0 : activeReportDoctorIndex > index ? activeReportDoctorIndex - 1 : activeReportDoctorIndex;
  await editReportDoctor(nextIndex, false);
}

async function loadReportDoctorSignatureSettings() {
  if (!reportDoctorSignatureForm) return;
  const settings = await API.request("/api/settings/report-doctor-signature");
  reportDoctorsDraft = [{
    name: settings.reportDoctorName || "",
    category: settings.reportDoctorCategory || 'blood',
    qualification: settings.reportDoctorQualification || "",
    registrationNo: settings.reportDoctorRegistrationNo || "",
    signatureDataUrl: settings.reportDoctorSignatureDataUrl || null,
  }, ...(settings.additionalReportDoctors || [])];
  await editReportDoctor(0, false);
}

async function selectReportDoctorSignatureFile() {
  if (reportDoctorEditorBusy) return;
  const file = reportDoctorSignatureFileInput?.files?.[0];
  if (!file) return;

  const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  if (!isPdf && !file.type.startsWith("image/")) {
    reportDoctorSignatureFileInput.value = "";
    showMessage("reportDoctorSignatureMessage", "Choose an image file or a PDF containing the doctor signature.", true);
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    reportDoctorSignatureFileInput.value = "";
    showMessage("reportDoctorSignatureMessage", "The signature file must be 2 MB or smaller.", true);
    return;
  }

  reportDoctorEditorBusy = true;
  renderReportDoctorsList();
  try {
    const dataUrl = isPdf ? await convertSignaturePdfToImage(file) : await readFileAsDataUrl(file);
    await setReportDoctorSignatureSource(dataUrl, { markPending: true });
    showMessage("reportDoctorSignatureMessage", isPdf
      ? "The first PDF page is ready to crop and adjust. Save when it looks right."
      : "Signature loaded. Crop or adjust it, then save when it looks right.");
  } catch (error) {
    reportDoctorSignatureFileInput.value = "";
    showMessage("reportDoctorSignatureMessage", error.message || "Unable to prepare the signature file.", true);
  } finally {
    reportDoctorEditorBusy = false;
    captureActiveReportDoctor();
    renderReportDoctorsList();
  }
}

function applyReportDoctorSignatureAdjustments() {
  updateReportDoctorSignatureControlLabels();
  renderReportDoctorSignaturePreview({ markPending: true });
  captureActiveReportDoctor();
  renderReportDoctorsList();
}

function removeReportDoctorSignature() {
  reportDoctorSignatureDataUrl = null;
  reportDoctorSignatureHasPendingChange = true;
  reportDoctorSignatureSourceImage = null;
  if (reportDoctorSignatureFileInput) reportDoctorSignatureFileInput.value = "";
  resetReportDoctorSignatureAdjustments({ render: false });
  renderReportDoctorSignaturePreview();
  showMessage("reportDoctorSignatureMessage", "Doctor signature image will be removed when you save.");
  captureActiveReportDoctor();
  renderReportDoctorsList();
}

async function saveReportDoctorSignature(event) {
  event.preventDefault();
  if (reportDoctorEditorBusy) return;
  captureActiveReportDoctor();
  const firstDoctor = reportDoctorsDraft[0];
  if (!firstDoctor) return;
  const payload = {
    reportDoctorName: firstDoctor.name,
    reportDoctorCategory: firstDoctor.category || 'blood',
    reportDoctorQualification: firstDoctor.qualification,
    reportDoctorRegistrationNo: firstDoctor.registrationNo,
    reportDoctorSignatureDataUrl: firstDoctor.signatureDataUrl,
    additionalReportDoctors: reportDoctorsDraft.slice(1),
  };
  if (payload.additionalReportDoctors.some(doctor => !doctor.name)) {
    showMessage("reportDoctorSignatureMessage", "Enter a name for every added doctor, or remove the empty doctor before saving.", true);
    return;
  }

  reportDoctorEditorBusy = true;
  renderReportDoctorsList();
  try {
    await API.request("/api/settings/report-doctor-signature", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    reportDoctorSignatureHasPendingChange = false;
    showMessage("reportDoctorSignatureMessage", "All report doctors saved. Their names and signatures will appear side by side on blood and pathology reports.");
  } catch (error) {
    showMessage("reportDoctorSignatureMessage", error.message, true);
  } finally {
    reportDoctorEditorBusy = false;
    renderReportDoctorsList();
  }
}

function openLetterheadPreview() {
  if (!letterheadDataUrl || !letterheadPreviewDialog) return;
  if (typeof letterheadPreviewDialog.showModal === "function") {
    letterheadPreviewDialog.showModal();
  }
}

function canManageTests() {
  return isDefaultSystemAdministrator() || hasPermission("manage_tests");
}

function syncCalculationParameterRow(row) {
  const calculationSettings = row.querySelector("[data-calculation-settings]");
  const calculated = row.querySelector("[data-catalog-entry-mode]")?.value === "calculated";
  if (calculationSettings) calculationSettings.hidden = !calculated;
  const defaultInput = row.querySelector('[data-catalog-default-result]');
  if (defaultInput) defaultInput.disabled = calculated;
}

function createTestParameterRow(parameter = {}) {
  const row = document.createElement("div");
  row.className = "catalog-parameter-row";
  const entryMode = parameter.entry_mode === "calculated" || parameter.entryMode === "calculated" ? "calculated" : "manual";
  const referenceValue = parameter.normal_range || parameter.normalRange || "";
  const referenceValueCustomized = parameter.reference_value_customized === 1
    || parameter.reference_value_customized === true
    || parameter.referenceValueCustomized === true
    || parameter.referenceValueCustomized === 1;
  row.dataset.referenceValueOriginal = String(referenceValue).trim();
  row.dataset.referenceValueCustomized = referenceValueCustomized ? "true" : "false";
  row.dataset.referenceValueWasCustomized = referenceValueCustomized ? "true" : "false";
  const hasMultipleReferenceLines = /\r?\n/.test(referenceValue);
  row.innerHTML = `
    <div class="catalog-parameter-row-fields" role="row">
      <input data-catalog-parameter-name aria-label="Investigation" placeholder="Investigation" value="${escapeHtml(parameter.parameter_name || parameter.parameterName || "")}" />
      <select data-catalog-entry-mode aria-label="Result entry mode">
        <option value="manual" ${entryMode === "manual" ? "selected" : ""}>Manual</option>
        <option value="calculated" ${entryMode === "calculated" ? "selected" : ""}>Calculated</option>
      </select>
      <textarea class="catalog-reference-value${hasMultipleReferenceLines ? " is-expanded" : ""}" data-catalog-normal-range aria-label="Reference Value" placeholder="Reference value" rows="1">${escapeHtml(referenceValue)}</textarea>
      <input data-catalog-unit aria-label="Unit" placeholder="Unit" value="${escapeHtml(parameter.unit || "")}" />
      <button type="button" class="danger-btn compact-btn" data-remove-test-parameter aria-label="Remove parameter">Remove</button>
    </div>
    <label class="catalog-default-result">Optional default result <input data-catalog-default-result maxlength="4000" placeholder="Leave blank for no default" value="${escapeHtml(parameter.default_result ?? parameter.defaultResult ?? "")}" ${entryMode === "calculated" ? "disabled" : ""} /></label>
    <div class="catalog-calculation-settings"><label>Normal lower limit <input data-catalog-bold-lower type="number" step="any" placeholder="Optional" value="${escapeHtml(parameter.bold_lower_limit ?? parameter.boldLowerLimit ?? '')}" /></label><label>Normal upper limit <input data-catalog-bold-upper type="number" step="any" placeholder="Optional" value="${escapeHtml(parameter.bold_upper_limit ?? parameter.boldUpperLimit ?? '')}" /></label></div>
    <small class="catalog-default-result">Results below or above these limits appear bold and blue or red. The printed reference text is separate.</small>
    <div class="catalog-calculation-settings" data-calculation-settings ${entryMode === "calculated" ? "" : "hidden"}>
      <label>Formula <input data-catalog-calculation-formula placeholder="{Source parameter} * 2" value="${escapeHtml(parameter.calculation_formula || parameter.calculationFormula || "")}" /></label>
      <label>Decimals <input data-catalog-calculation-precision type="number" min="0" max="8" value="${escapeHtml(parameter.calculation_precision ?? parameter.calculationPrecision ?? 2)}" /></label>
    </div>`;
  row.querySelector("[data-catalog-entry-mode]").addEventListener("change", () => syncCalculationParameterRow(row));
  const referenceValueInput = row.querySelector("[data-catalog-normal-range]");
  referenceValueInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      referenceValueInput.classList.add("is-expanded");
    }
  });
  referenceValueInput?.addEventListener("input", () => {
    referenceValueInput.classList.toggle("is-expanded", /\r?\n/.test(referenceValueInput.value));
    const changedFromLoadedValue = referenceValueInput.value.trim() !== row.dataset.referenceValueOriginal;
    row.dataset.referenceValueCustomized = row.dataset.referenceValueWasCustomized === "true" || changedFromLoadedValue
      ? "true"
      : "false";
  });
  row.querySelector("[data-remove-test-parameter]").addEventListener("click", () => {
    row.remove();
    if (!document.querySelector("#testParameterRows [data-catalog-parameter-name]")) addTestParameterRow();
  });
  return row;
}

function addTestParameterRow(parameter = {}) {
  document.getElementById("testParameterRows")?.appendChild(createTestParameterRow(parameter));
}

function setTestParameterRows(parameters = []) {
  const rows = document.getElementById("testParameterRows");
  if (!rows) return;
  rows.innerHTML = "";
  (parameters.length ? parameters : [{}]).forEach((parameter) => addTestParameterRow(parameter));
  updateLipidCalculationSetup();
}

function updateLipidCalculationSetup() {
  const name = document.getElementById('testName')?.value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const show = name === 'lipidprofile';
  document.getElementById('configureLipidCalculations').hidden = !show;
  document.getElementById('lipidCalculationHelp').hidden = !show;
}

document.getElementById('testName')?.addEventListener('input', updateLipidCalculationSetup);
document.getElementById('configureLipidCalculations')?.addEventListener('click', () => {
  const rows = Array.from(document.querySelectorAll('#testParameterRows .catalog-parameter-row'));
  const byName = new Map(rows.map(row => [row.querySelector('[data-catalog-parameter-name]').value.toLowerCase().replace(/[^a-z0-9]/g, ''), row]));
  const required = ['totalcholesterol', 'triglycerides', 'hdlcholesterol', 'ldlcholesterol', 'vldlcholesterol', 'nonhdlcholesterol'];
  if (required.some(name => !byName.has(name) || byName.get(name).querySelector('[data-catalog-unit]').value.trim().toLowerCase().replace(/\s/g, '') !== 'mg/dl')) {
    showMessage('testMessage', 'These calculations require total cholesterol, triglycerides, HDL, LDL, VLDL and non-HDL parameters, all in mg/dL.', true);
    return;
  }
  if (!confirm('Use the Friedewald calculation only if your laboratory has validated it for its reporting process. Apply it to this test?')) return;
  for (const [name, formula] of [['ldlcholesterol', 'LIPID_FRIEDEWALD_LDL'], ['vldlcholesterol', 'LIPID_FRIEDEWALD_VLDL'], ['nonhdlcholesterol', 'LIPID_NON_HDL']]) {
    const row = byName.get(name);
    row.querySelector('[data-catalog-entry-mode]').value = 'calculated';
    row.querySelector('[data-catalog-calculation-formula]').value = formula;
    syncCalculationParameterRow(row);
  }
  showMessage('testMessage', 'Lipid calculations are configured. Select Update test to save them.');
});

function getTestParametersFromEditor() {
  return Array.from(document.querySelectorAll("#testParameterRows .catalog-parameter-row"))
    .map((row) => ({
      parameterName: row.querySelector("[data-catalog-parameter-name]")?.value.trim() || "",
      entryMode: row.querySelector("[data-catalog-entry-mode]")?.value === "calculated" ? "calculated" : "manual",
      normalRange: row.querySelector("[data-catalog-normal-range]")?.value.trim() || "",
      boldLowerLimit: row.querySelector('[data-catalog-bold-lower]')?.value ?? '',
      boldUpperLimit: row.querySelector('[data-catalog-bold-upper]')?.value ?? '',
      defaultResult: row.querySelector("[data-catalog-default-result]")?.value.trim() || "",
      referenceValueCustomized: row.dataset.referenceValueCustomized === "true",
      unit: row.querySelector("[data-catalog-unit]")?.value.trim() || "",
      calculationFormula: row.querySelector("[data-catalog-calculation-formula]")?.value.trim() || "",
      calculationPrecision: row.querySelector("[data-catalog-calculation-precision]")?.value || "2",
    }))
    .filter((parameter) => parameter.parameterName);
}

function getReportBodyEditor() {
  return document.getElementById("testReportBody");
}

const RICH_REPORT_BODY_PREFIX = "[[LABSHIELD_RICH]]";
const HIDDEN_REPORT_BODY_MARKER = "[[LABSHIELD_HIDDEN]]";

function setReportBodyEditorValue(value = "") {
  const editor = getReportBodyEditor();
  if (!editor) return;
  const body = String(value || "").trim();
  if (body === HIDDEN_REPORT_BODY_MARKER) {
    editor.innerHTML = "";
    editor.dataset.hiddenDefaultNotes = "true";
    return;
  }
  delete editor.dataset.hiddenDefaultNotes;
  // Values returned by the API have already been allow-list sanitized. Legacy notes
  // stay as plain text so their existing line breaks keep the same meaning.
  if (body.startsWith(RICH_REPORT_BODY_PREFIX)) {
    editor.innerHTML = body.slice(RICH_REPORT_BODY_PREFIX.length);
  } else {
    editor.textContent = body;
  }
}

function getReportBodyEditorValue() {
  const editor = getReportBodyEditor();
  if (!editor) return "";
  const text = (editor.innerText || "").trim();
  if (!text) {
    // If the user explicitly cleared a custom note or emptied a test that has
    // built-in interpretation notes, persist the hidden marker so those notes
    // and tables are actually removed from the printed report.
    return editor.dataset.hiddenDefaultNotes === "true" || Boolean(activeStandardReportDescription)
      ? HIDDEN_REPORT_BODY_MARKER
      : "";
  }
  delete editor.dataset.hiddenDefaultNotes;
  const hasFormatting = editor.querySelector("strong, b, em, i, u, ul, ol, li, table, thead, tbody, tr, th, td");
  return hasFormatting ? `${RICH_REPORT_BODY_PREFIX}${editor.innerHTML.trim()}` : text;
}

const reportBodyHistories = new Map();
let activeReportBodyHistoryId = null;

function updateReportBodyHistoryButtons() {
  const history = reportBodyHistories.get(activeReportBodyHistoryId);
  const editingExistingTest = Boolean(document.getElementById("editingTestId")?.value);
  const undoButton = document.getElementById("undoReportBodyBtn");
  const redoButton = document.getElementById("redoReportBodyBtn");
  const restoreButton = document.getElementById("restoreDefaultReportBodyBtn");
  if (undoButton) undoButton.disabled = !history?.undo.length;
  if (redoButton) redoButton.disabled = !history?.redo.length;
  if (restoreButton) restoreButton.disabled = !editingExistingTest || !getReportBodyEditorValue();
}

function beginReportBodyHistory(testId, value = "", defaultValue = value) {
  const key = String(testId || "new");
  const serverValue = String(value || "").trim();
  const preservedDefaultValue = String(defaultValue || "").trim();
  const existing = reportBodyHistories.get(key);
  const history = existing && existing.current === serverValue
    ? existing
    : { current: serverValue, defaultValue: preservedDefaultValue, undo: [], redo: [] };
  reportBodyHistories.set(key, history);
  activeReportBodyHistoryId = key;
  setReportBodyEditorValue(history.current);
  updateReportBodyHistoryButtons();
}

function recordReportBodyHistory() {
  const history = reportBodyHistories.get(activeReportBodyHistoryId);
  if (!history) return;
  const next = getReportBodyEditorValue();
  if (next === history.current) return;
  history.undo.push(history.current);
  if (history.undo.length > 100) history.undo.shift();
  history.current = next;
  history.redo = [];
  updateReportBodyHistoryButtons();
}

function applyReportBodyHistory(value) {
  setReportBodyEditorValue(value);
  getReportBodyEditor()?.focus();
  updateReportBodyHistoryButtons();
}

function undoReportBody() {
  const history = reportBodyHistories.get(activeReportBodyHistoryId);
  if (!history?.undo.length) return;
  history.redo.push(history.current);
  history.current = history.undo.pop();
  applyReportBodyHistory(history.current);
}

function redoReportBody() {
  const history = reportBodyHistories.get(activeReportBodyHistoryId);
  if (!history?.redo.length) return;
  history.undo.push(history.current);
  history.current = history.redo.pop();
  applyReportBodyHistory(history.current);
}

function restoreDefaultReportBody() {
  const testId = document.getElementById("editingTestId")?.value;
  if (!testId) return;
  if (!confirm("Restore this test's original report format? Your custom report-note changes will be replaced after you click Update test. Test parameters and reference values will not change.")) return;
  const history = reportBodyHistories.get(activeReportBodyHistoryId);
  if (!history) return;
  const defaultValue = history.defaultValue || "";
  if (history.current !== defaultValue) {
    history.undo.push(history.current);
    history.current = defaultValue;
    history.redo = [];
  }
  applyReportBodyHistory(defaultValue);
  void loadStandardReportDescription({ id: testId }, true);
  showMessage("testMessage", "Original report format restored in the editor. Click Update test to save it.");
}

let activeStandardReportDescription = null;

function buildStandardReportDescriptionMarkup(description = {}) {
  if (description.richHtml) return description.richHtml;
  const blocks = [];
  if (description.purpose) blocks.push(`<p><strong>Purpose:</strong> ${escapeHtml(description.purpose)}</p>`);
  const rows = Array.isArray(description.rows) ? description.rows : [];
  if (rows.length) {
    blocks.push(`<table><tbody>${rows.map((row) => `<tr><th>${escapeHtml(row.heading)}</th><td>${escapeHtml(row.text)}</td></tr>`).join("")}</tbody></table>`);
  }
  if (description.referenceNote) blocks.push(`<p><strong>Reference guidance:</strong> ${escapeHtml(description.referenceNote)}</p>`);
  if (description.note) blocks.push(`<p><strong>Notes and limitations:</strong> ${escapeHtml(description.note).replace(/\r?\n/g, "<br>")}</p>`);
  return blocks.join("");
}

function renderStandardReportDescription(description = null) {
  activeStandardReportDescription = description && (description.richHtml || description.purpose || description.note || description.referenceNote || description.rows?.length)
    ? description
    : null;
  const section = document.getElementById("testStandardReportDescriptionSection");
  const content = document.getElementById("testStandardReportDescription");
  if (!section || !content) return;
  section.hidden = !activeStandardReportDescription;
  content.innerHTML = activeStandardReportDescription ? buildStandardReportDescriptionMarkup(activeStandardReportDescription) : "";
}

async function loadStandardReportDescription(test, useDefaultFormat = false) {
  if (!test?.id) return;
  try {
    const data = await API.request(`/api/tests/${test.id}/standard-report-description${useDefaultFormat ? "?default=1" : ""}`);
    if (Number(document.getElementById("editingTestId")?.value) !== Number(test.id)) return;
    renderStandardReportDescription(data?.description || null);
  } catch (_error) {
    // A catalogue description is helpful but must never prevent test editing.
  }
}

function copyStandardReportDescriptionToEditor() {
  if (!activeStandardReportDescription) return;
  const markup = buildStandardReportDescriptionMarkup(activeStandardReportDescription);
  setReportBodyEditorValue(`[[LABSHIELD_RICH]]${markup}`);
  recordReportBodyHistory();
  getReportBodyEditor()?.focus();
}

function insertReportBodyTable() {
  const editor = getReportBodyEditor();
  if (!editor) return;
  editor.focus();
  const table = "<table><thead><tr><th>Heading 1</th><th>Heading 2</th></tr></thead><tbody><tr><td>Text</td><td>Text</td></tr></tbody></table><p><br></p>";
  document.execCommand("insertHTML", false, table);
  recordReportBodyHistory();
}

function clearReportBodyFormatting() {
  const editor = getReportBodyEditor();
  if (!editor) return;
  editor.focus();
  document.execCommand("removeFormat", false, null);
  recordReportBodyHistory();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Unable to read image"));
    reader.readAsDataURL(file);
  });
}

async function drawIdCard(user) {
  return window.LabShieldIdCard.draw(idCardCanvas, user, { businessName: getBusinessName(), address: ID_CARD_ADDRESS, phone: ID_CARD_PHONE });
}

function setCardUser(user) {
  selectedUserForCard = user;
  if (!user) {
    idCardSummary.textContent = "Search an employee by name or username to generate the ID card.";
    idCardSummary.className = "selection-card empty";
    drawIdCard({});
    return;
  }

  idCardSummary.className = "selection-card";
  idCardSummary.innerHTML = `
    <strong>${user.full_name || user.fullName || user.username}</strong><br />
    <span>${user.employment_title || user.employmentTitle || user.role} • ${user.employee_code || user.employeeCode || "-"} • Joined ${formatDate(user.joining_date || user.joiningDate)}</span>
  `;
  drawIdCard(user);
}

function normalizeSearchText(value) {
  return String(value || "").trim().toLowerCase();
}

function renderIdCardSearchResults(query = "") {
  const normalizedQuery = normalizeSearchText(query);

  if (!normalizedQuery) {
    idCardSearchResults.innerHTML = "";
    return;
  }

  const matches = usersCache
    .filter((user) => {
      const fullName = normalizeSearchText(user.full_name || user.fullName);
      const username = normalizeSearchText(user.username);
      return fullName.includes(normalizedQuery) || username.includes(normalizedQuery);
    })
    .slice(0, 8);

  if (!matches.length) {
    idCardSearchResults.innerHTML = `
      <div class="list-item">
        <strong>No matching employee</strong><br />
        <span>Try searching with full name or username.</span>
      </div>
    `;
    return;
  }

  idCardSearchResults.innerHTML = matches
    .map(
      (user) => `
        <button class="list-item result-btn" data-id-card-user="${user.id}" type="button">
          <strong>${user.full_name || user.username}</strong><br />
          <span>${user.username} • ${user.employment_title || user.role} • ${user.employee_code || "-"}</span>
        </button>
      `
    )
    .join("");

  idCardSearchResults.querySelectorAll("[data-id-card-user]").forEach((button) => {
    button.addEventListener("click", async () => {
      const dataForUser = await API.request(`/api/users/${button.dataset.idCardUser}`);
      setCardUser(dataForUser.user);
      idCardSearch.value = dataForUser.user.full_name || dataForUser.user.username || "";
      idCardSearchResults.innerHTML = "";
    });
  });
}

function renderUserModalityOptions(selected = []) {
  document.getElementById("userDiagnosticModalityOptions").innerHTML = DiagnosticModalities.MODALITIES.map(({ key, label }) => `
    <label class="permission-item">
      <input type="checkbox" value="${key}" ${selected.includes(key) ? "checked" : ""} />
      <span>${label}</span>
    </label>
  `).join("");
}

let editingCollector = null;
let employeeEditRequest = 0;
let editingOriginalPassword = null;
let editingOriginalCollectorPassword = null;
function refreshCollectorFields() {
  const checkbox=document.getElementById('alsoCollector');
  checkbox.disabled=Boolean(editingCollector);
  if (editingCollector) checkbox.checked=true;
  document.getElementById('collectorSetupFields').hidden=!checkbox.checked;
  document.getElementById('collectorPasswordHelp').textContent=editingCollector
    ? 'Use the eye to view the pending collector password when available. Enter a different password to change it.'
    : 'User managers can view the saved pending collector password.';
  document.getElementById('collectorSetupHelp').textContent=editingCollector
    ? `Collector username: ${editingCollector.collector_username}. Online status: ${editingCollector.online_status}.`
    : 'The collector uses a separate online login and a collection fee. Associate commissions are separate.';
}

function resetUserForm() {
  employeeEditRequest++;
  document.getElementById("userForm").reset();
  document.getElementById("editingUserId").value = "";
  editingCollector=null;
  editingOriginalPassword=null;
  editingOriginalCollectorPassword=null;
  document.getElementById('collectorPassword').type='password';
  document.getElementById('toggleCollectorPassword').setAttribute('aria-pressed','false');
  document.getElementById('toggleCollectorPassword').setAttribute('aria-label','Show collector password');
  refreshCollectorFields();
  usernameInput.disabled = false;
  usernameInput.required = true;
  passwordInput.required = true;
  passwordInput.disabled = false;
  passwordInput.type = 'password';
  document.getElementById('toggleUserPassword').setAttribute('aria-pressed','false');
  document.getElementById('toggleUserPassword').setAttribute('aria-label','Show password');
  document.getElementById("saveUserBtn").textContent = "Create user";
  selectedProfileImage = "";
  usernameLabel.textContent = "Username";
  passwordLabel.textContent = "Password";
  usernameInput.placeholder = "";
  passwordInput.placeholder = "";
  credentialHelp.textContent = "Set the username and password for the new employee account.";
  renderUserModalityOptions();
  applyRoleDefaults(document.getElementById("role").value);
}

function configureCredentialFieldsForEdit(user) {
  const canRecoverLogin = isDefaultSystemAdministrator() && !user.is_protected_system_admin;
  const canResetPassword = user.role !== 'superadmin' && !user.is_protected_system_admin;

  usernameLabel.textContent = canRecoverLogin ? "Username / Login ID" : "Username";
  passwordLabel.textContent = "New offline password";
  usernameInput.disabled = !canRecoverLogin;
  usernameInput.required = true;
  passwordInput.disabled = !canResetPassword;
  passwordInput.required = false;
  passwordInput.value = "";
  usernameInput.placeholder = canRecoverLogin ? "Update login ID if user forgot it" : "";
  passwordInput.placeholder = canResetPassword ? "Leave blank to keep current password" : "";
  passwordInput.type = 'password';
  document.getElementById('toggleUserPassword').setAttribute('aria-pressed','false');
  document.getElementById('toggleUserPassword').setAttribute('aria-label','Show password');
  credentialHelp.textContent = canResetPassword
    ? 'Use the eye to view the saved password when available. Enter a different password to change it.'
    : 'The superadmin password cannot be changed here.';
}

function renderPermissionGrid(role = document.getElementById("role")?.value || "na", permissions = ROLE_DEFAULTS[role] || []) {
  const selectedPermissions = Array.isArray(permissions) ? permissions : [];
  permissionGrid.innerHTML = PERMISSION_LABELS.filter(([key]) => key !== 'assign_collection_cases').map(([key, label]) => `
    <label class="permission-item">
      <input type="checkbox" data-permission="${key}" ${selectedPermissions.includes(key) ? 'checked' : ''} />
      <span>${label}</span>
    </label>
  `).join('');
  const assignment = document.getElementById('assignCollectionCasesPermission');
  if (assignment) assignment.checked = selectedPermissions.includes('assign_collection_cases');
}

function setPermissionSelection(permissions = []) {
  const selectedPermissions = Array.isArray(permissions) ? permissions : [];
  PERMISSION_LABELS.forEach(([key]) => {
    const checkbox = permissionGrid.querySelector(`[data-permission="${key}"]`);
    if (checkbox) checkbox.checked = selectedPermissions.includes(key);
  });
  document.getElementById('assignCollectionCasesPermission').checked = selectedPermissions.includes('assign_collection_cases');
}

function getSelectedPermissions() {
  const selected = Array.from(permissionGrid.querySelectorAll('input[data-permission]:checked'), cb => cb.dataset.permission);
  if (document.getElementById('assignCollectionCasesPermission').checked) selected.push('assign_collection_cases');
  return selected;
}

function renderAccessControlGrid(accessControls = {}) {
  accessControlGrid.innerHTML = ACCESS_CONTROL_LABELS.map(([key, label]) => `
    <label class="permission-item">
      <input type="checkbox" data-access-control="${key}" ${accessControls[key] ? 'checked' : ''} />
      <span>${label}</span>
    </label>
  `).join('');
}

function getSelectedAccessControls() {
  const controls = {};
  ACCESS_CONTROL_LABELS.forEach(([key]) => {
    const checkbox = accessControlGrid.querySelector(`[data-access-control="${key}"]`);
    if (checkbox) controls[key] = checkbox.checked;
  });
  return controls;
}

function summarizeAccessControls(accessControls = {}) {
  return ACCESS_CONTROL_LABELS
    .filter(([key]) => accessControls[key])
    .map(([, label]) => label)
    .join(", ");
}

function summarizePermissions(permissions = []) {
  const selectedPermissions = Array.isArray(permissions) ? permissions : [];
  return selectedPermissions.map((permission) => PERMISSION_LABEL_MAP[permission] || permission).join(", ");
}

function getPermissionsForEdit(user) {
  return Array.isArray(user.permissions) ? user.permissions : (ROLE_DEFAULTS[user.role] || []);
}

// Keep the employee's saved ticks separate from the signed-in editor's
// authority. A late session response must not reset edits in progress.
let savedEmployeeAccess = null;
function updateUserGrantLimits() {
  const admin = isAdminRole();
  const permissions = new Set(currentAdminUser.permissions || []);
  const modalities = DiagnosticModalities.forTechnician(currentAdminUser.role, currentAdminUser.diagnosticModalities);
  document.getElementById('userGrantHelp').hidden = admin;
  document.querySelectorAll('#role option').forEach(option => {
    option.disabled = !admin && !['na', currentAdminUser.role].includes(option.value);
  });
  function update(box, allowed, saved) {
    box.disabled = !admin && !allowed;
    if (box.disabled) box.checked = Boolean(saved);
  }
  permissionGrid.querySelectorAll('[data-permission]').forEach(box => {
    const key = box.dataset.permission;
    update(box, permissions.has(key), savedEmployeeAccess?.permissions.includes(key));
  });
  update(document.getElementById('assignCollectionCasesPermission'), permissions.has('assign_collection_cases'),
    savedEmployeeAccess?.permissions.includes('assign_collection_cases'));
  accessControlGrid.querySelectorAll('[data-access-control]').forEach(box => {
    const key = box.dataset.accessControl;
    update(box, currentAdminUser.accessControls?.[key] === true, savedEmployeeAccess?.controls[key]);
  });
  document.querySelectorAll('#userDiagnosticModalityOptions input').forEach(box => {
    update(box, modalities.includes(box.value), savedEmployeeAccess?.modalities.includes(box.value));
  });
}

function applyRoleDefaults(role, employee = null) {
  document.getElementById("userDiagnosticModalities").hidden = role !== DiagnosticModalities.TECHNICIAN_ROLE;
  savedEmployeeAccess = employee && {
    permissions: getPermissionsForEdit(employee),
    controls: employee.access_controls || {},
    modalities: DiagnosticModalities.forTechnician(employee.role, employee.diagnostic_modalities),
  };
  renderPermissionGrid(role, ROLE_DEFAULTS[role] || []);
  if (savedEmployeeAccess) setPermissionSelection(savedEmployeeAccess.permissions);
  renderAccessControlGrid(savedEmployeeAccess?.controls || ROLE_ACCESS_CONTROL_DEFAULTS[role] || {});
  updateUserGrantLimits();
}

function resetTestForm() {
  document.getElementById("testForm").reset();
  document.getElementById("editingTestId").value = "";
  document.getElementById("saveTestBtn").textContent = "Add test";
  setTestParameterRows();
  beginReportBodyHistory("new", "");
  renderStandardReportDescription();
}

function setActiveNavLink(hash) {
  const links = document.querySelectorAll(".sidebar-nav a");
  links.forEach((link) => {
    const active = link.getAttribute("href") === hash;
    link.classList.toggle("active", active);
    if (active && !link.hidden) {
      const group = link.closest('.admin-nav-group');
      if (group) group.open = true;
    }
  });
}

function updateWorkspaceEmptyState() {
  const windows = document.querySelectorAll(".task-window");
  const openWindows = Array.from(windows).filter((windowElement) => !windowElement.hidden);
  if (workspaceEmptyState) {
    workspaceEmptyState.hidden = openWindows.length > 0;
  }
}

function openTaskWindow(hash, { refresh = true } = {}) {
  if (!canOpenWindow(hash)) {
    hash = ["#window-overview", "#window-test-catalog", "#window-employee-management", "#window-associate-setup"].find(canOpenWindow);
    if (!hash) return;
  }

  const target = document.querySelector(hash);
  if (!target) {
    return;
  }
  
  const windows = document.querySelectorAll(".task-window");
  windows.forEach((windowElement) => {
    windowElement.hidden = windowElement !== target;
  });
  target.hidden = false;
  const frame = target.querySelector("iframe[data-src]");
  if (frame && !frame.hasAttribute("src")) frame.src = frame.dataset.src;
  
  setActiveNavLink(hash);
  updateWorkspaceEmptyState();
  requestAnimationFrame(() => target.scrollIntoView({ behavior: "auto", block: "start" }));

  // Auto-refresh data to ensure it's always up-to-date
  if (!refresh) return;
  if (hash === '#window-overview') loadDashboard().catch(console.error);
  if (hash === '#window-business-settings') loadBusinessSettings().catch(console.error);
  if (hash === '#window-report-doctor-signature') loadReportDoctorSignatureSettings().catch(console.error);
  if (hash === '#window-employee-management') loadUsers().catch(console.error);
  if (hash === '#window-id-card-studio') loadUsers().catch(console.error);
  if (hash === '#window-financial-reports') loadFinancialReport().catch(console.error);
  if (hash === '#window-full-financial-report') setDefaultFinancialReportDates();
  if (hash === '#window-vendor-management') loadVendors().catch(console.error);
  if (hash === '#window-associate-setup') loadAssociates().catch(error => showMessage('associateMessage', error.message, true));
  if (hash === '#window-doctor-setup') {
    API.request('/api/tests/categories').then(data => { testCategories = data.categories || []; }).catch(console.error);
    loadDoctors().catch(console.error);
  }
  if (hash === '#window-test-catalog') loadTests().catch(console.error);
  if (hash === '#window-registration-payments') loadRegistrationFees();
  if (hash === '#window-daily-accounts-log') loadDailyAccountsLog().catch(console.error);
  if (hash === '#window-track-activity') loadTrackingActivity().catch(console.error);
  if (hash === '#window-track-user') loadTrackUsers().catch(console.error);
  if (hash === '#window-daily-patient-review') loadDailyPatientReview().catch(console.error);
  if (hash === '#window-expense-reports') populateExpenseCategoryOptions().catch(console.error);
  if (hash === '#window-due-reports-audit') {
    setDefaultAuditDueReportDates();
    loadDueReportsAudit().catch(console.error);
  }
}

let salesChart = null;
let revenueChart = null;
let loadingCharts = false;
let chartLibraryPromise = null;

function ensureChartLibrary() {
  if (typeof Chart !== 'undefined') return Promise.resolve();
  if (chartLibraryPromise) return chartLibraryPromise;
  chartLibraryPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/chart.js';
    script.async = true;
    const timeout = setTimeout(() => { script.remove(); reject(new Error('Chart library timed out')); }, 12000);
    script.onload = () => { clearTimeout(timeout); resolve(); };
    script.onerror = () => { clearTimeout(timeout); script.remove(); reject(new Error('Chart library unavailable')); };
    document.head.appendChild(script);
  }).catch(error => { chartLibraryPromise = null; throw error; });
  return chartLibraryPromise;
}

async function loadCharts() {
  if (loadingCharts) return;
  loadingCharts = true;
  try {
    await ensureChartLibrary();
    const data = await API.request("/api/dashboard/charts");
    
    // 1. Sales Trend Chart
    const trendEl = document.getElementById('salesTrendChart');
    if (!trendEl) return;
    const trendCtx = trendEl.getContext('2d');
    if (salesChart) salesChart.destroy();
    
    salesChart = new Chart(trendCtx, {
      type: 'line',
      data: {
        labels: data.salesTrend.map(d => d.date.split('-').slice(1).reverse().join('/')),
        datasets: [{
          label: 'Daily Revenue (₹)',
          data: data.salesTrend.map(d => d.daily_sales),
          borderColor: '#0f766e',
          backgroundColor: 'rgba(15, 118, 110, 0.1)',
          fill: true,
          tension: 0.4,
          borderWidth: 3,
          pointRadius: 4,
          pointBackgroundColor: '#0f766e'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { beginAtZero: true, grid: { color: 'rgba(0,0,0,0.05)' } },
          x: { grid: { display: false } }
        }
      }
    });

    // 2. Revenue Breakdown Chart
    const revEl = document.getElementById('revenueBreakdownChart');
    if (!revEl) return;
    const revCtx = revEl.getContext('2d');
    if (revenueChart) revenueChart.destroy();
    
    const breakdown = data.revenueBreakdown;
    revenueChart = new Chart(revCtx, {
      type: 'doughnut',
      data: {
        labels: ['Cash', 'Online', 'Dues Cleared'],
        datasets: [{
          data: [breakdown.cash, breakdown.online, breakdown.duesCleared],
          backgroundColor: ['#0f766e', '#d97706', '#0891b2'],
          hoverOffset: 4,
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 12, padding: 15, font: { size: 11 } } }
        },
        cutout: '70%'
      }
    });
  } catch (error) {
    console.error('Failed to load charts:', error);
  } finally {
    loadingCharts = false;
  }
}

function closeTaskWindow(hash) {
  const target = document.querySelector(hash);
  if (!target) return;
  target.hidden = true;
  updateWorkspaceEmptyState();
}

function initializeSectionNavigation() {
  const links = document.querySelectorAll(".sidebar-nav a");
  if (!links.length || sectionNavigationInitialized) return;
  sectionNavigationInitialized = true;

  document.querySelectorAll('.admin-nav-group > summary').forEach(summary => {
    summary.addEventListener('click', event => {
      if (!document.body.classList.contains('sidebar-collapsed')) return;
      event.preventDefault();
      setSidebarCollapsed(false);
      summary.parentElement.open = true;
    });
  });

  links.forEach((link) => {
    link.addEventListener("click", (event) => {
      const hash = link.getAttribute("href");
      if (!hash?.startsWith("#")) return;
      event.preventDefault();
      openTaskWindow(hash);
    });
  });

  document.querySelectorAll("[data-close-window]").forEach((button) => {
    button.addEventListener("click", () => {
      closeTaskWindow(button.dataset.closeWindow);
    });
  });

  configureSectionAccess();
  document.addEventListener("labshield:session-updated", ({ detail }) => {
    currentAdminUser = detail.user;
    updateUserGrantLimits();
    configureSectionAccess();
    const employees = document.getElementById("window-employee-management");
    if (employees && !canOpenWindow("#window-employee-management")) {
      resetUserForm();
      usersCache = [];
      userList.replaceChildren();
      if (!employees.hidden) {
        employees.hidden = true;
        if (isCatalogueWorkspaceUser() && !canManageTests() && !hasPermission("manage_associates")) {
          window.location.replace(getRoleHome(currentAdminUser.role, currentAdminUser));
        } else {
          openTaskWindow("#window-overview");
        }
      }
    }
    const associates = document.getElementById("window-associate-setup");
    if (associates && !associates.hidden && !canOpenWindow("#window-associate-setup")) {
      associates.hidden = true;
      document.getElementById("clearAssociateFormBtn").click();
      activeAssociates = [];
      associateList.replaceChildren();
      openTaskWindow("#window-overview");
    } else if (associates && !associates.hidden) {
      updateAssociateCommissionField();
    }
    const registration = document.getElementById("window-new-visit");
    if (registration && !canOpenWindow("#window-new-visit")) {
      document.getElementById("adminNewPatientFrame").removeAttribute("src");
      if (!registration.hidden) openTaskWindow("#window-overview");
    }
  });

  openTaskWindow(window.location.hash || "#window-overview");
}

function formatActivityTimestamp(value) {
  if (!value) return "-";
  const text = String(value);
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? text.replace(' ', 'T') + 'Z' : text;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? text : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

let activityCursor = null;
let activityRequest = 0;
let activitySearchTimer = null;
let trackUserCursor = null;
let trackUserRequest = 0;
let trackUserListRequest = 0;
let trackUserSearchTimer = null;
let dailyPatientReviewCursor = null;
let dailyPatientReviewRequest = 0;
let dailyPatientReviewTimer = null;
let patientTrackingCursor = null;
let trackingPatientId = null;
let patientTrackingRequest = 0;
let patientSearchRequest = 0;
let patientSearchTimer = null;

function dailyPatientReviewMarkup(visit) {
  const flags = [];
  if (Number(visit.report_prints) >= 2) flags.push(`Report print requests: ${Number(visit.report_prints)}`);
  if (Number(visit.imaging_prints) >= 2) flags.push(visit.repeated_imaging_reports ? `Repeated imaging print requests: ${visit.repeated_imaging_reports}` : `One imaging report requested ${Number(visit.imaging_prints)} times`);
  if (visit.report_after_registration) flags.push('Report work after registration day');
  if (visit.backdated_registration) flags.push('Registration date entered earlier');
  if (visit.patient_deleted) flags.push('Patient record deleted');
  const badges = flags.map(flag => `<span class="daily-review-flag">${escapeHtml(flag)}</span>`).join('');
  return `<div class="list-item daily-review-row${flags.length ? ' has-review-flags' : ''}">
    <div class="daily-review-heading"><strong>${escapeHtml(visit.patient_name || 'Patient')}</strong><span>${escapeHtml(visit.patient_code || '')}${visit.bill_no ? ` | ${escapeHtml(visit.bill_no)}` : ' | No visit linked'}</span></div>
    <div class="daily-review-flags">${badges || '<span class="daily-review-clear">No review flags</span>'}</div>
    ${visit.tests ? `<div><small>Tests: ${escapeHtml(visit.tests)}</small></div>` : ''}
    <div><small>Registration date: ${escapeHtml(formatActivityTimestamp(visit.registration_date))} | Status: ${escapeHtml(visit.status || '-')}</small></div>
    ${visit.registration_recorded_at ? `<div><small>Registration recorded: ${escapeHtml(formatActivityTimestamp(visit.registration_recorded_at))} | ${escapeHtml(visit.registration_user || 'System')}</small></div>` : ''}
    ${visit.report_work_at ? `<div><small>Report entry: ${escapeHtml(formatActivityTimestamp(visit.report_work_at))} | ${escapeHtml(visit.report_work_user || 'System')}</small></div>` : ''}
    <div><small>Latest activity: ${escapeHtml(formatActivityTimestamp(visit.last_activity))} | ${escapeHtml(visit.last_user || 'System')}</small></div>
    ${visit.patient_deleted ? '<small>Patient history was deleted; review the deletion in Track Activity.</small>' : `<button type="button" class="secondary-btn" data-daily-review-patient="${Number(visit.resolved_patient_id)}">View patient history</button>`}
  </div>`;
}

async function loadDailyPatientReview(append = false) {
  const date = document.getElementById('dailyPatientReviewDate');
  const list = document.getElementById('dailyPatientReviewResults');
  const more = document.getElementById('dailyPatientReviewMore');
  if (!date || !list || !more) return;
  if (!date.value) {
    const now = new Date();
    date.value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  const request = ++dailyPatientReviewRequest;
  if (!append) { dailyPatientReviewCursor = null; list.textContent = 'Loading patient records...'; }
  const params = new URLSearchParams({date:date.value, filter:document.getElementById('dailyPatientReviewFilter').value});
  const query = document.getElementById('dailyPatientReviewQuery').value.trim();
  if (query) params.set('q', query);
  if (append && dailyPatientReviewCursor) params.set('before', dailyPatientReviewCursor);
  more.disabled = true;
  try {
    const data = await API.request(`/api/dashboard/tracking/daily-patients?${params}`);
    if (request !== dailyPatientReviewRequest) return;
    const markup = data.visits.map(dailyPatientReviewMarkup).join('');
    if (append) list.insertAdjacentHTML('beforeend', markup); else list.innerHTML = markup || '<div class="empty-state">No logged patient activity for this date and filter.</div>';
    dailyPatientReviewCursor = data.nextBefore; more.hidden = !dailyPatientReviewCursor;
  } catch (error) {
    if (request === dailyPatientReviewRequest) { list.textContent = error.message || 'Unable to load patient records.'; more.hidden = true; }
  } finally { if (request === dailyPatientReviewRequest) more.disabled = false; }
}

document.getElementById('dailyPatientReviewForm')?.addEventListener('submit', event => { event.preventDefault(); clearTimeout(dailyPatientReviewTimer); loadDailyPatientReview(); });
document.getElementById('dailyPatientReviewMore')?.addEventListener('click', () => loadDailyPatientReview(true));
for (const id of ['dailyPatientReviewDate', 'dailyPatientReviewFilter']) document.getElementById(id)?.addEventListener('change', () => { clearTimeout(dailyPatientReviewTimer); loadDailyPatientReview(); });
document.getElementById('dailyPatientReviewQuery')?.addEventListener('input', () => {
  ++dailyPatientReviewRequest; dailyPatientReviewCursor = null;
  const more = document.getElementById('dailyPatientReviewMore'); more.hidden = true; more.disabled = false;
  document.getElementById('dailyPatientReviewResults').textContent = 'Updating patient records...';
  clearTimeout(dailyPatientReviewTimer); dailyPatientReviewTimer = setTimeout(() => loadDailyPatientReview(), 250);
});
document.getElementById('dailyPatientReviewResults')?.addEventListener('click', event => {
  const button = event.target.closest('[data-daily-review-patient]');
  if (!button) return;
  openTaskWindow('#window-track-patient');
  loadTrackedPatient(button.dataset.dailyReviewPatient);
});

function trackingEventMarkup(event) {
  const labels = { patient:'Patient', name:'Name', patientCode:'Patient ID', billNo:'Bill', testName:'Test', tests:'Tests', category:'Category', amount:'Amount', discount:'Discount', mode:'Payment mode', newDue:'Due', previousRegistrationTime:'Previous registration date', enteredRegistrationTime:'Registration date', receivedAt:'Received on', reportedAt:'Reported on', scanDone:'Scan completed', parameterCount:'Parameters', visitCount:'Visits', testCount:'Tests', reportCount:'Reports' };
  const details = Object.entries(event.details || {}).filter(([key]) => labels[key]).map(([key, value]) => {
    const display = ['previousRegistrationTime', 'enteredRegistrationTime', 'receivedAt', 'reportedAt'].includes(key) ? formatActivityTimestamp(value) : Array.isArray(value) ? value.join(', ') : String(value);
    return `${escapeHtml(labels[key])}: ${escapeHtml(display)}`;
  }).join(' · ');
  const action = String(event.action || '').replace(/_/g, ' ');
  const subject = [event.patient_name, event.patient_code ? `Patient ID: ${event.patient_code}` : '', event.bill_no ? `Bill: ${event.bill_no}` : ''].filter(Boolean).map(escapeHtml).join(' | ');
  return `<div class="list-item"><strong>${escapeHtml(action)}</strong>${event.occurrence ? ` <small>Occurrence ${Number(event.occurrence)}</small>` : ''}<br><span>${escapeHtml(formatActivityTimestamp(event.created_at))} · ${escapeHtml(event.full_name || event.username || (event.user_id ? `Deleted user #${event.user_id}` : 'System'))}</span>${subject ? `<br><small>${subject}</small>` : ''}${event.entity_type ? `<br><small>${escapeHtml(event.entity_type)}${event.entity_id ? ` #${escapeHtml(event.entity_id)}` : ''}</small>` : ''}${details ? `<br><small>${details}</small>` : ''}</div>`;
}

async function loadTrackUsers() {
  const select = document.getElementById('trackUserSelect');
  if (!select) return;
  const request = ++trackUserListRequest;
  const previous = select.value;
  try {
    const data = await API.request('/api/dashboard/tracking/users');
    if (request !== trackUserListRequest) return;
    select.innerHTML = '<option value="">Select a user</option>' + data.users.map(user => {
      const label = user.deleted ? `Deleted user #${user.id}` : `${user.full_name || user.username || 'User'}${user.username && user.full_name ? ` (${user.username})` : ''}`;
      return `<option value="${Number(user.id)}">${escapeHtml(label)}</option>`;
    }).join('');
    if (Array.from(select.options).some(option => option.value === previous)) select.value = previous;
    if (select.value) await loadTrackUserActivity();
  } catch (error) {
    if (request === trackUserListRequest) document.getElementById('trackUserResults').textContent = error.message || 'Unable to load users.';
  }
}

async function loadTrackUserActivity(append = false) {
  const list = document.getElementById('trackUserResults');
  const more = document.getElementById('trackUserMore');
  const userId = document.getElementById('trackUserSelect')?.value;
  if (!list || !more) return;
  const request = ++trackUserRequest;
  if (!append) { trackUserCursor = null; list.textContent = userId ? 'Loading user activity...' : 'Select a user to see their recorded activity.'; }
  if (!userId) { more.hidden = true; more.disabled = false; return; }
  const params = new URLSearchParams({userId, filter:document.getElementById('trackUserFilter').value});
  for (const [key, id] of [['q','trackUserQuery'], ['from','trackUserFrom'], ['to','trackUserTo']]) {
    const value = document.getElementById(id)?.value.trim(); if (value) params.set(key, value);
  }
  if (append && trackUserCursor) params.set('before', trackUserCursor);
  more.disabled = true;
  try {
    const data = await API.request(`/api/dashboard/tracking/activity?${params}`);
    if (request !== trackUserRequest) return;
    if (Number(data.appliedUserId) !== Number(userId) || data.appliedFilter !== params.get('filter')) throw new Error('The server did not apply the user filter. Restart the LabShield server and reload this page.');
    const markup = data.events.map(trackingEventMarkup).join('');
    if (append) list.insertAdjacentHTML('beforeend', markup); else list.innerHTML = markup || '<div class="empty-state">No recorded activity for this user and filter.</div>';
    trackUserCursor = data.nextBefore; more.hidden = !trackUserCursor;
  } catch (error) {
    if (request === trackUserRequest) { list.textContent = error.message || 'Unable to load user activity.'; more.hidden = true; }
  } finally { if (request === trackUserRequest) more.disabled = false; }
}

document.getElementById('trackUserForm')?.addEventListener('submit', event => { event.preventDefault(); clearTimeout(trackUserSearchTimer); loadTrackUserActivity(); });
document.getElementById('trackUserMore')?.addEventListener('click', () => loadTrackUserActivity(true));
for (const id of ['trackUserSelect','trackUserFilter','trackUserFrom','trackUserTo']) document.getElementById(id)?.addEventListener('change', () => { clearTimeout(trackUserSearchTimer); loadTrackUserActivity(); });
document.getElementById('trackUserQuery')?.addEventListener('input', () => {
  ++trackUserRequest; trackUserCursor = null;
  const more = document.getElementById('trackUserMore'); more.hidden = true; more.disabled = false;
  document.getElementById('trackUserResults').textContent = 'Updating user activity...';
  clearTimeout(trackUserSearchTimer); trackUserSearchTimer = setTimeout(() => loadTrackUserActivity(), 250);
});

async function loadTrackingActivity(append = false) {
  const request = ++activityRequest;
  const list = document.getElementById('trackActivityResults');
  const more = document.getElementById('trackActivityMore');
  if (!append) { activityCursor = null; list.innerHTML = '<div class="empty-state">Loading activity…</div>'; }
  const params = new URLSearchParams();
  for (const [key, id] of [['q', 'trackActivityQuery'], ['filter', 'trackActivityFilter'], ['from', 'trackActivityFrom'], ['to', 'trackActivityTo']]) {
    const value = document.getElementById(id)?.value.trim(); if (value) params.set(key, value);
  }
  if (append && activityCursor) params.set('before', activityCursor);
  more.disabled = true;
  try {
    const data = await API.request(`/api/dashboard/tracking/activity?${params}`);
    if (request !== activityRequest) return;
    const selectedFilter = params.get('filter') || 'all';
    if (selectedFilter !== 'all' && data.appliedFilter !== selectedFilter) {
      throw new Error('The server did not apply this filter. Restart the LabShield server and reload this page.');
    }
    const markup = data.events.map(trackingEventMarkup).join('');
    if (append) list.insertAdjacentHTML('beforeend', markup); else list.innerHTML = markup || '<div class="empty-state">No activity found.</div>';
    activityCursor = data.nextBefore; more.hidden = !activityCursor;
  } catch (error) {
    if (request === activityRequest) { if (!append) list.textContent = error.message || 'Unable to load activity.'; else list.insertAdjacentText('beforeend', error.message || 'Unable to load activity.'); }
  } finally { if (request === activityRequest) more.disabled = false; }
}

async function searchTrackingPatients() {
  const request = ++patientSearchRequest;
  const query = document.getElementById('trackPatientSearch').value.trim();
  const list = document.getElementById('trackPatientResults');
  if (query.length < 2) { list.innerHTML = '<div class="empty-state">Enter at least two characters to search.</div>'; return; }
  try {
    const data = await API.request(`/api/dashboard/tracking/patients?q=${encodeURIComponent(query)}`);
    if (request !== patientSearchRequest) return;
    list.innerHTML = data.patients.map(patient => `<button type="button" class="list-item result-visit-option${Number(patient.id) === trackingPatientId ? ' is-selected-result-visit' : ''}" data-track-patient="${Number(patient.id)}"><strong>${escapeHtml(patient.name)}</strong><br><span>${escapeHtml(patient.patient_code || '')} · ${escapeHtml(patient.phone || 'No phone')}</span></button>`).join('') || '<div class="empty-state">No patients found.</div>';
  } catch (error) { if (request === patientSearchRequest) list.textContent = error.message || 'Unable to search patients.'; }
}

async function loadTrackedPatient(id, append = false) {
  const request = ++patientTrackingRequest;
  const detail = document.getElementById('trackPatientDetail'), list = document.getElementById('trackPatientEvents'), more = document.getElementById('trackPatientMore');
  if (!append) {
    trackingPatientId = Number(id); patientTrackingCursor = null; detail.textContent = 'Loading patient history…'; list.innerHTML = ''; more.hidden = true;
    document.querySelectorAll('[data-track-patient]').forEach(button => button.classList.toggle('is-selected-result-visit', Number(button.dataset.trackPatient) === trackingPatientId));
  }
  const requestedId = trackingPatientId;
  more.disabled = true;
  try {
    const suffix = append && patientTrackingCursor ? `?before=${encodeURIComponent(patientTrackingCursor)}` : '';
    const data = await API.request(`/api/dashboard/tracking/patients/${requestedId}${suffix}`);
    if (request !== patientTrackingRequest || requestedId !== trackingPatientId) return;
    if (!append) {
      const p = data.patient;
      detail.className = 'stack';
      detail.innerHTML = `<div class="selection-card"><strong>${escapeHtml(p.name)}</strong><br>${escapeHtml(p.patient_code || '')} · ${escapeHtml(String(p.age ?? '-'))} · ${escapeHtml(p.gender || '-')}</div><strong>Visits</strong>${data.visits.map(v => `<div class="list-item"><strong>${escapeHtml(v.bill_no)}</strong> · ${escapeHtml(v.status)}<br><span>Registration date: ${escapeHtml(formatActivityTimestamp(v.created_at))}</span><br><span>${escapeHtml(v.tests || 'No tests')}</span><br><small>Total: ${escapeHtml(currency(v.total))} · Due: ${escapeHtml(currency(v.amount_due))}</small></div>`).join('') || '<div class="empty-state">No visits found.</div>'}<strong>Activity</strong>`;
    }
    const markup = data.events.map(trackingEventMarkup).join('');
    if (append) list.insertAdjacentHTML('beforeend', markup); else list.innerHTML = markup || '<div class="empty-state">No linked activity found.</div>';
    patientTrackingCursor = data.nextBefore; more.hidden = !patientTrackingCursor;
  } catch (error) { if (request === patientTrackingRequest) { if (append) list.insertAdjacentText('beforeend', error.message || 'Unable to load activity.'); else detail.textContent = error.message || 'Unable to load patient history.'; } }
  finally { if (request === patientTrackingRequest) more.disabled = false; }
}

document.getElementById('trackActivityForm')?.addEventListener('submit', event => { event.preventDefault(); clearTimeout(activitySearchTimer); loadTrackingActivity(); });
document.getElementById('trackActivityMore')?.addEventListener('click', () => loadTrackingActivity(true));
document.getElementById('trackActivityQuery')?.addEventListener('input', () => {
  ++activityRequest; activityCursor = null;
  const more = document.getElementById('trackActivityMore'); more.hidden = true; more.disabled = false;
  document.getElementById('trackActivityResults').textContent = 'Updating activity...';
  clearTimeout(activitySearchTimer);
  activitySearchTimer = setTimeout(() => loadTrackingActivity(), 250);
});
for (const id of ['trackActivityFilter', 'trackActivityFrom', 'trackActivityTo']) {
  document.getElementById(id)?.addEventListener('change', () => { clearTimeout(activitySearchTimer); loadTrackingActivity(); });
}
document.getElementById('trackPatientSearch')?.addEventListener('input', () => { clearTimeout(patientSearchTimer); ++patientSearchRequest; patientSearchTimer = setTimeout(searchTrackingPatients, 250); });
document.getElementById('trackPatientResults')?.addEventListener('click', event => { const button = event.target.closest('[data-track-patient]'); if (button) loadTrackedPatient(button.dataset.trackPatient); });
document.getElementById('trackPatientMore')?.addEventListener('click', () => loadTrackedPatient(trackingPatientId, true));

async function loadDashboard() {
  const data = await API.request("/api/dashboard/overview");
  overviewCards.innerHTML = [
    ["Patients today", data.overview.patientsToday],
    ["Pending reports", data.overview.pendingReports],
    ["Total due", currency(data.overview.dueAmount)],
    ["Active doctors", data.overview.activeDoctors],
  ]
    .map(
      ([label, value]) => `
        <article class="panel">
          <div class="eyebrow">${label}</div>
          <h2>${value}</h2>
        </article>
      `
    )
    .join("");

  void loadCharts();

  auditLog.innerHTML = data.recentLogs
    .map(
      (log) => {
        let meta = {};
        try { meta = JSON.parse(log.meta || '{}') || {}; } catch (_) { /* Older log entries may not have metadata. */ }
        const enteredDate = ['visit_create', 'patient_register', 'patient_register_tests', 'patient_create', 'visit_registration_updated'].includes(log.action)
          && meta.enteredRegistrationTime;
        return `
        <div class="list-item">
          <strong>${escapeHtml(log.action || '')}</strong><br />
          <span>${escapeHtml(log.full_name || "System")} • ${escapeHtml(log.entity_type || '')} • Recorded: ${escapeHtml(formatActivityTimestamp(log.created_at))}</span>
          ${meta.patient ? `<br /><span>Patient: ${escapeHtml(meta.patient)}${meta.patientCode ? ` • ${escapeHtml(meta.patientCode)}` : ''}</span>` : ''}
          ${enteredDate ? `<br /><span>Registration date for billing and reports: ${escapeHtml(formatActivityTimestamp(enteredDate))}</span>` : ''}
        </div>
      `;
      }
    )
    .join("");
}

function getFinancialQueryString({ includeDoctorFilter = false } = {}) {
  const params = new URLSearchParams();
  if (financialDateFrom.value) params.set("dateFrom", financialDateFrom.value);
  if (financialDateTo.value) params.set("dateTo", financialDateTo.value);
  if (includeDoctorFilter && dueReportDoctorFilter?.value) {
    params.set("doctorId", dueReportDoctorFilter.value);
  }
  return params.toString();
}

function setDefaultFinancialDateRange() {
  const today = new Date();
  const oneMonthAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
  financialDateFrom.value = oneMonthAgo.toISOString().split("T")[0];
  financialDateTo.value = today.toISOString().split("T")[0];
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function renderDueReportDoctorFilter() {
  if (!dueReportDoctorFilter) return;

  const selectedDoctorId = dueReportDoctorFilter.value;
  dueReportDoctorFilter.innerHTML = `
    <option value="">All doctors</option>
    ${doctorsCache
      .map((doctor) => `<option value="${doctor.id}">${escapeHtml(doctor.name)}</option>`)
      .join("")}
  `;
  dueReportDoctorFilter.value = doctorsCache.some((doctor) => String(doctor.id) === selectedDoctorId)
    ? selectedDoctorId
    : "";
}

function renderCommissionList(container, rows, emptyText, type) {
  if (!rows.length) {
    container.innerHTML = `<div class="empty-state">${emptyText}</div>`;
    return;
  }

  container.innerHTML = rows
    .map((row) => {
      const hasDueReports = type === "doctor" && Number(row.dueReportCount || 0) > 0;
      return `
        <div class="list-item">
          <strong>${row.name}</strong><br />
          <span>${row.visitCount} visit(s) • Sales ${currency(row.totalSales)} • Commission ${Number(row.commission_percent || 0).toFixed(2)}%</span><br />
          <span>Payable: <strong>${currency(row.commissionAmount)}</strong></span>
          ${hasDueReports ? `
            <br />
            <span>Ready due reports: <strong>${row.dueReportCount}</strong> | Patient due ${currency(row.dueReportAmount)} | Commission tied to due ${currency(row.dueReportCommissionAmount)}</span>
          ` : ""}
          <div class="actions-row" style="margin-top: 8px;">
            <button class="secondary-btn" data-download-commission="${row.id}" data-type="${type}" type="button">Download ${type} report</button>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll("[data-download-commission]").forEach((button) => {
    button.addEventListener("click", () => {
      downloadCommissionReport(button.dataset.type, button.dataset.downloadCommission);
    });
  });
}

function setDefaultAuditDueReportDates() {
  if (!auditDueReportDateFrom.value) {
    const today = new Date();
    const oneMonthAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
    auditDueReportDateFrom.value = oneMonthAgo.toISOString().split("T")[0];
    auditDueReportDateTo.value = today.toISOString().split("T")[0];
  }
}

async function loadDueReportsAudit() {
  const params = new URLSearchParams();
  if (auditDueReportDateFrom.value) params.set("dateFrom", auditDueReportDateFrom.value);
  if (auditDueReportDateTo.value) params.set("dateTo", auditDueReportDateTo.value);
  
  const query = params.toString();
  const data = await API.request(`/api/dashboard/due-reports${query ? `?${query}` : ""}`);
  
  renderDueReportAuditSummary(data.summary || {});
  renderDueReportAuditList(data.reports || []);
}

function renderDueReportAuditSummary(summary = {}) {
  if (!auditDueReportSummary) return;

  auditDueReportSummary.innerHTML = [
    ["Unpaid Reports", Number(summary.dueReportCount || 0)],
    ["Total Due Amount", currency(summary.totalDue)],
    ["Total Bill Value", currency(summary.totalSales)],
  ]
    .map(
      ([label, value]) => `
        <article class="panel">
          <div class="eyebrow">${label}</div>
          <h2>${value}</h2>
        </article>
      `
    )
    .join("");
}

function renderDueReportAuditList(reports = []) {
  if (!auditDueReportList) return;

  if (!reports.length) {
    auditDueReportList.innerHTML = `<div class="empty-state">No unpaid reports found for this date range.</div>`;
    return;
  }

  auditDueReportList.innerHTML = reports
    .map((report) => {
      const isPrinted = (report.technician_print_count || 0) > 0 || (report.admin_print_count || 0) > 0;
      const printSummary = `Tech prints: ${report.technician_print_count || 0} | Admin prints: ${report.admin_print_count || 0}`;
      
      return `
        <div class="list-item ${isPrinted ? 'warning-border' : ''}">
          <div style="display: flex; justify-content: space-between; align-items: flex-start;">
            <div>
              <strong>${escapeHtml(report.patient_name)} (${escapeHtml(report.patient_code)})</strong><br />
              <span class="helper">Bill: ${escapeHtml(report.bill_no)} | Visit: ${formatDate(report.visitDate)}</span><br />
              <span class="helper">Tests: ${escapeHtml(report.tests || "-")}</span><br />
              <span class="helper">Report: ${escapeHtml(report.report_no || "N/A")} | Status: <strong class="pill ${report.status === 'reported' ? 'success' : 'warning'}">${report.status === 'reported' ? 'Finalized' : 'Pending'}</strong></span>
            </div>
            <div style="text-align: right;">
              <span class="eyebrow">Amount Due</span>
              <h3 style="color: #dc2626; margin: 0;">${currency(report.amount_due)}</h3>
              <span class="helper">Total bill: ${currency(report.total)}</span>
            </div>
          </div>
          <div class="audit-info" style="margin-top: 10px; padding: 10px; background: rgba(0,0,0,0.03); border-radius: 8px; border-left: 4px solid ${isPrinted ? '#dc2626' : '#16a34a'};">
            <div style="display: flex; align-items: center; gap: 8px;">
               <strong>${isPrinted ? '🚨 POTENTIAL ABUSE: Report printed before full payment' : '✅ Report not yet printed'}</strong>
            </div>
            <span class="helper">${printSummary}</span>
          </div>
          <div class="actions-row" style="margin-top: 12px;">
            ${hasPermission("view_reports") ? `<button class="secondary-btn" data-view-report="${report.id}" type="button">View Report</button>` : ""}
          </div>
        </div>
      `;
    })
    .join("");

  auditDueReportList.querySelectorAll("[data-view-report]").forEach((button) => {
    button.addEventListener("click", () => {
      openHtmlReport(button.dataset.viewReport, false);
    });
  });
}

async function loadFinancialReport() {
  const query = getFinancialQueryString();
  const data = await API.request(`/api/dashboard/financials${query ? `?${query}` : ""}`);
  const sales = data.sales || {};

  financialSummaryCards.innerHTML = [
    ["Total sales", currency(sales.totalSales)],
    ["Direct at lab", `${currency(sales.directSales)} (${sales.directVisits || 0})`],
    ["Associate sales", `${currency(sales.associateSales)} (${sales.associateVisits || 0})`],
    ["Total due", currency(sales.totalDue)],
  ]
    .map(
      ([label, value]) => `
        <article class="metric-card">
          <div class="eyebrow">${label}</div>
          <h2>${value}</h2>
        </article>
      `
    )
    .join("");

  renderCommissionList(doctorCommissionList, data.doctorCommissions || [], "No doctor commission in this date range.", "doctor");
  renderCommissionList(associateCommissionList, data.associateCommissions || [], "No associate commission in this date range.", "associate");
  showMessage("financialReportMessage", "Financial report updated");
}

async function downloadCommissionReport(type, id = null) {
  const query = getFinancialQueryString();
  const url = `/api/dashboard/commission-report?type=${type}${id ? `&id=${id}` : ""}${query ? `&${query}` : ""}`;
  const token = localStorage.getItem("labToken");
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.message || "Unable to download commission report");
  }

  const blob = await response.blob();
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${type}${id ? `-${id}` : ""}-commission-report.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function renderUsers() {
  if (!userList) return;

  const query = normalizeSearchText(employeeSearch?.value);
  const modalityLabels = (user) => {
    const keys = DiagnosticModalities.forTechnician(user.role, user.diagnostic_modalities);
    return DiagnosticModalities.MODALITIES.filter(({ key }) => keys.includes(key)).map(({ label }) => label);
  };
  const roleLabel = (user) => modalityLabels(user).length ? "Other Technician" : user.role;
  const filteredUsers = usersCache.filter((user) => {
    if (!query) return true;
    return [user.full_name, user.username, user.employee_code, user.employment_title, user.role, roleLabel(user), ...modalityLabels(user)]
      .some((value) => normalizeSearchText(value).includes(query));
  });

  if (employeeDirectorySummary) {
    employeeDirectorySummary.textContent = query
      ? `${filteredUsers.length} of ${usersCache.length} employees`
      : `${usersCache.length} employee${usersCache.length === 1 ? "" : "s"} in the system`;
  }

  if (!filteredUsers.length) {
    userList.innerHTML = `
      <div class="list-item empty-state">
        <strong>${query ? "No matching employees" : "No employees found"}</strong><br />
        <span>${query ? "Try a different name, username, employee ID, or role." : "Create the first employee using the form."}</span>
      </div>
    `;
    return;
  }

  userList.innerHTML = filteredUsers
    .map(
      (user) => `
        <div class="list-item${user.active ? "" : " deactivated"}">
          <div class="list-item-main">
            <strong>${user.full_name || user.username}</strong>
            ${user.is_protected_system_admin ? '<span class="pill warning" style="margin-left: 8px;">Super Admin</span>' : ""}
            ${user.active ? "" : '<span class="pill danger" style="margin-left: 8px;">Inactive</span>'}
            <br />
            <span>${user.username} • ${user.employment_title || roleLabel(user)} • ${user.employee_code || "-"} • Joined ${formatDate(user.joining_date)}</span><br />
            ${modalityLabels(user).length ? `<small>Modalities · ${modalityLabels(user).join(", ")}</small><br />` : ""}
            <small>${summarizePermissions(user.permissions) || "No permissions set"}</small>
            ${user.collector_username ? `<br /><small>Online collector: ${escapeHtml(user.collector_username)} · ${escapeHtml(user.collector_online_status || 'pending')}</small>` : ''}
          </div>

          <div class="actions-row">
            ${user.is_protected_system_admin
              ? '<button class="secondary-btn" type="button" disabled title="System account cannot be edited">Edit locked</button>'
              : `<button class="secondary-btn" data-edit-user="${user.id}" type="button">Edit access</button>`}
            
            <button class="ghost-btn" type="button" data-view-user-profile="${user.id}">View profile</button>
            <button class="ghost-btn" data-card-user="${user.id}" type="button">Open ID card</button>
            
            ${user.is_protected_system_admin
              ? '<button class="danger-btn" type="button" disabled title="System account cannot be deleted">Delete locked</button>'
              : `<button class="danger-btn" data-delete-user="${user.id}" type="button">Delete</button>`}
          </div>
        </div>
      `
    )
    .join("");

  userList.querySelectorAll("[data-view-user-profile]").forEach((button) => {
    button.addEventListener("click", () => window.openLabShieldProfile(Number(button.dataset.viewUserProfile)));
  });
  userList.querySelectorAll("[data-edit-user]").forEach((button) => {
    button.addEventListener("click", async () => {
      const request = ++employeeEditRequest;
      let user;
      try {
        const [allowed, data] = await Promise.all([
          refreshEditorSession(),
          API.request(`/api/users/${button.dataset.editUser}`, { cache: 'no-store' }),
        ]);
        if (!allowed || request !== employeeEditRequest) return;
        user = data.user;
      } catch (error) {
        if (request === employeeEditRequest) showMessage("userMessage", error.message, true);
        return;
      }
      document.getElementById("editingUserId").value = user.id;
      document.getElementById("fullName").value = user.full_name || "";
      document.getElementById("employeeCode").value = user.employee_code || "";
      document.getElementById("joiningDate").value = user.joining_date || "";
      document.getElementById("employmentTitle").value = user.employment_title || "";
      const modalities = DiagnosticModalities.forTechnician(user.role, user.diagnostic_modalities);
      const role = modalities.length ? DiagnosticModalities.TECHNICIAN_ROLE : user.role;
      document.getElementById("role").value = role;
      usernameInput.value = user.username || "";
      document.getElementById("saveUserBtn").textContent = "Update user";
      selectedProfileImage = user.profile_image || "";
      renderUserModalityOptions(modalities);
      applyRoleDefaults(role, user);
      configureCredentialFieldsForEdit(user);
      editingOriginalPassword=null;
      if (user.role !== 'superadmin' && !user.is_protected_system_admin) {
        try {
          const secret=await API.request(`/api/users/${user.id}/reveal-password`);
          if (request !== employeeEditRequest) return;
          if (secret.available) { editingOriginalPassword=secret.password; passwordInput.value=secret.password; }
          else credentialHelp.textContent='This older password is unavailable. Enter a new password to enable viewing.';
        } catch (error) {
          if (request !== employeeEditRequest) return;
          credentialHelp.textContent=error.message || 'Password unavailable. Enter a new password to enable viewing.';
        }
      }
      editingCollector=user.collector || null;
      document.getElementById('alsoCollector').checked=Boolean(editingCollector);
      document.getElementById('collectorUsername').value=editingCollector?.collector_username || '';
      document.getElementById('collectorPassword').value='';
      document.getElementById('collectorPassword').type='password';
      document.getElementById('toggleCollectorPassword').setAttribute('aria-pressed','false');
      document.getElementById('toggleCollectorPassword').setAttribute('aria-label','Show collector password');
      editingOriginalCollectorPassword=null;
      refreshCollectorFields();
      if (editingCollector) {
        try {
          const secret=await API.request(`/api/users/${user.id}/collector/reveal-password`);
          if (request !== employeeEditRequest) return;
          if (secret.available) { editingOriginalCollectorPassword=secret.password; document.getElementById('collectorPassword').value=secret.password; }
          else document.getElementById('collectorPasswordHelp').textContent=secret.message || 'This collector password is unavailable.';
        } catch(error) {
          if (request !== employeeEditRequest) return;
          document.getElementById('collectorPasswordHelp').textContent=error.message || 'Collector password unavailable.';
        }
      }
      showMessage("userMessage", `Editing ${user.full_name || user.username}`);
      document.getElementById("userForm").scrollIntoView({ block: "start" });
    });
  });

  userList.querySelectorAll("[data-card-user]").forEach((button) => {
    button.addEventListener("click", async () => {
      const dataForUser = await API.request(`/api/users/${button.dataset.cardUser}`);
      setCardUser(dataForUser.user);
      openTaskWindow("#window-id-card-studio");
    });
  });

  // Delete user handlers
  userList.querySelectorAll("[data-delete-user]").forEach((button) => {
    button.addEventListener("click", async () => {
      const userId = button.dataset.deleteUser;
      const user = usersCache.find(u => u.id == userId);
      const userLabel = user?.full_name || user?.username || "this user";
      if (!confirm(`Are you sure you want to delete "${userLabel}"? This action cannot be undone.`)) {
        return;
      }
      try {
        await API.request(`/api/users/${userId}?_=${Date.now()}`, { method: "DELETE" });
        showMessage("userMessage", "Employee deleted successfully");
        usersCache = [];
        await loadUsers();
      } catch (error) {
        console.error('Delete user error:', error);
        showMessage("userMessage", error.message, true);
      }
    });
  });
}

document.getElementById('retryCollectorAccess')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = 'Checking sync…';
  try {
    await API.request('/api/users/collector-activation/retry', { method: 'POST' });
    await loadUsers();
  } catch (error) {
    showMessage('userMessage', error.message || 'Could not retry sync.', true);
  } finally {
    button.disabled = false;
    button.textContent = 'Retry sync';
  }
});

async function refreshEditorSession() {
  const { user, changed } = await refreshSessionUser();
  if (!user || user.id !== currentAdminUser.id) return false;
  if (changed || JSON.stringify(user) !== JSON.stringify(currentAdminUser)) {
    document.dispatchEvent(new CustomEvent('labshield:session-updated', { detail: { user } }));
  }
  return user.permissions.includes('manage_users');
}

window.addEventListener('focus', () => {
  if (!document.getElementById('window-employee-management').hidden) {
    refreshEditorSession().catch(error => showMessage('userMessage', error.message, true));
  }
});

async function loadUsers() {
  if (!userList) return;

  if (!usersCache.length) {
    userList.innerHTML = '<div class="list-item empty-state">Loading employees...</div>';
    if (employeeDirectorySummary) employeeDirectorySummary.textContent = "Loading employee records...";
  }

  try {
    const [allowed, data] = await Promise.all([refreshEditorSession(), API.request("/api/users", { cache: 'no-store' })]);
    if (!allowed || !hasPermission('manage_users')) return;
    usersCache = Array.isArray(data.users) ? data.users : [];
    const pending = document.getElementById('pendingCollectorAccess');
    if (pending) {
      pending.hidden = !data.activationMessage || !usersCache.some(user => user.active && user.collector_online_status === 'pending');
      pending.querySelector('p').textContent = data.activationMessage || '';
    }
    renderUsers();
  } catch (error) {
    if (employeeDirectorySummary) employeeDirectorySummary.textContent = "Employee records unavailable";
    userList.innerHTML = `
      <div class="list-item empty-state">
        <strong>Unable to load employees</strong><br />
        <span>${error.message}</span>
        <div class="actions-row">
          <button class="secondary-btn" data-retry-users type="button">Try again</button>
        </div>
      </div>
    `;
    userList.querySelector("[data-retry-users]")?.addEventListener("click", () => loadUsers().catch(console.error));
    showMessage("userMessage", error.message, true);
    throw error;
  }
}

async function loadDoctors() {
  const data = await API.request("/api/doctors");
  doctorsCache = data.doctors || [];
  renderDueReportDoctorFilter();

  doctorList.innerHTML = doctorsCache
    .map((doctor) => {
      let rulesSummary = "";
      try {
        const rules = JSON.parse(doctor.commission_rules || "{}");
        const entries = Object.entries(rules);
        if (entries.length) {
          rulesSummary = `<br/><small class="muted">Custom Rules: ${entries
            .map(([cat, r]) => `${cat}: ${r.type === "percent" ? `${r.value}%` : currency(r.value)}`)
            .join(", ")}</small>`;
        }
      } catch (e) {}

      return `
        <div class="list-item">
          <strong>${doctor.name}</strong><br />
          <span>${doctor.specialization || "General"} • ${doctor.referred_patients} patients • Commission ${currency(doctor.commission_amount)}</span>
          ${rulesSummary}
          <div class="actions-row">
            <button class="secondary-btn" data-edit-doctor="${doctor.id}" type="button">Edit</button>
            <button class="danger-btn" data-delete-doctor="${doctor.id}" type="button">Delete</button>
          </div>
        </div>
      `;
    })
    .join("");

  doctorList.querySelectorAll("[data-edit-doctor]").forEach((button) => {
    button.addEventListener("click", () => {
      const doctor = doctorsCache.find((d) => d.id == button.dataset.editDoctor);
      if (!doctor) return;

      editingDoctorId.value = doctor.id;
      doctorNameInput.value = doctor.name;
      doctorPhoneInput.value = doctor.phone || "";
      doctorSpecializationInput.value = doctor.specialization || "";
      doctorCommissionInput.value = doctor.commission_percent || 0;
      saveDoctorBtn.textContent = "Update Doctor";

      doctorCommissionRules.innerHTML = "";
      try {
        const rules = JSON.parse(doctor.commission_rules || "{}");
        Object.entries(rules).forEach(([category, rule]) => {
          addDoctorCommissionRule({ category, ...rule });
        });
      } catch (e) {}

      showMessage("doctorMessage", `Editing ${doctor.name}`);
      openTaskWindow("#window-doctor-setup", { refresh: false });
    });
  });

  doctorList.querySelectorAll("[data-delete-doctor]").forEach((button) => {
    button.addEventListener("click", async () => {
      const doctorId = button.dataset.deleteDoctor;
      const doctor = doctorsCache.find((d) => d.id == doctorId);
      if (!confirm(`Permanently delete doctor "${doctor.name}"? This cannot be undone.`)) return;
      try {
        await API.request(`/api/doctors/${doctorId}?_=${Date.now()}`, { method: "DELETE" });
        await loadDoctors();
      } catch (error) {
        console.error("Delete doctor error:", error);
        alert(error.message);
      }
    });
  });
}

function addDoctorCommissionRule(rule = {}) {
  const ruleDiv = document.createElement("div");
  ruleDiv.className = "inline-grid rule-row";
  ruleDiv.style.alignItems = "flex-end";
  ruleDiv.style.gap = "8px";
  ruleDiv.style.background = "rgba(0,0,0,0.02)";
  ruleDiv.style.padding = "10px";
  ruleDiv.style.borderRadius = "8px";
  ruleDiv.style.marginTop = "8px";

  const serviceCategories = [
    { value: "Blood", label: "Blood / Pathology Tests" },
    { value: "CT Scan", label: "CT Scan" },
    { value: "MRI", label: "MRI" },
  ];
  const selectedCategory = String(rule.category || "");
  const normalized = (value) => String(value || "").trim().toLowerCase();
  const presetCategories = new Set(serviceCategories.map((item) => normalized(item.value)));
  const categoryOptions = testCategories
    .filter((cat) => !presetCategories.has(normalized(cat)))
    .map((cat) => `<option value="${escapeHtml(cat)}" ${normalized(selectedCategory) === normalized(cat) ? "selected" : ""}>${escapeHtml(cat)}</option>`)
    .join("");
  const serviceOptions = serviceCategories
    .map((item) => `<option value="${item.value}" ${normalized(selectedCategory) === normalized(item.value) ? "selected" : ""}>${item.label}</option>`)
    .join("");
  const hasKnownCategory = [...serviceCategories.map((item) => item.value), ...testCategories]
    .some((category) => normalized(category) === normalized(selectedCategory));
  const legacyOption = selectedCategory && !hasKnownCategory
    ? `<option value="${escapeHtml(selectedCategory)}" selected>${escapeHtml(selectedCategory)}</option>`
    : "";

  ruleDiv.innerHTML = `
    <label class="field">
      <span>Category</span>
      <select class="rule-category" required>
        <option value="">Select Category</option>
        <optgroup label="Diagnostic service">
          ${serviceOptions}
        </optgroup>
        <optgroup label="Specific test category">
          ${categoryOptions}
        </optgroup>
        ${legacyOption}
      </select>
    </label>
    <label class="field">
      <span>Type</span>
      <select class="rule-type" required>
        <option value="percent" ${rule.type === "percent" ? "selected" : ""}>Percentage (%)</option>
        <option value="fixed" ${rule.type === "fixed" ? "selected" : ""}>Fixed (Rs.)</option>
      </select>
    </label>
    <label class="field">
      <span>Value</span>
      <input type="number" step="0.1" class="rule-value" value="${rule.value || ""}" required />
    </label>
    <button class="ghost-btn danger remove-rule-btn" type="button" style="margin-bottom: 8px;">&times;</button>
  `;

  ruleDiv.querySelector(".remove-rule-btn").addEventListener("click", () => ruleDiv.remove());
  doctorCommissionRules.appendChild(ruleDiv);
}

function getDoctorCommissionRules() {
  const rules = {};
  doctorCommissionRules.querySelectorAll(".rule-row").forEach((row) => {
    const category = row.querySelector(".rule-category").value;
    const type = row.querySelector(".rule-type").value;
    const value = Number(row.querySelector(".rule-value").value || 0);
    if (category) {
      rules[category] = { type, value };
    }
  });
  return Object.keys(rules).length ? JSON.stringify(rules) : null;
}

function resetDoctorForm() {
  document.getElementById("doctorForm").reset();
  editingDoctorId.value = "";
  doctorCommissionRules.innerHTML = "";
  saveDoctorBtn.textContent = "Add Doctor";
  showMessage("doctorMessage", "");
}

let activeAssociates = [];
async function loadAssociates() {
  const data = await API.request("/api/associates?setup=1");
  if (!hasPermission("manage_associates")) return;
  activeAssociates = data.associates.filter(a => a.active);
  renderAssociateList();
}

function renderAssociateList() {
  const type = document.getElementById("associateType").value;
  const isAdminOrManager = isAdminRole() || currentAdminUser.role === "manager";
  const records = activeAssociates.filter(a => a.associate_type === type);
  if (!records.length) {
    associateList.textContent = type === 'collector' ? 'No active collectors.' : 'No active associates.';
    return;
  }
  associateList.innerHTML = records.map(
    (associate) => `
      <div class="list-item">
        <strong>${escapeHtml(associate.name)}</strong><br />
        <span>${escapeHtml(associate.associate_code)} • ${escapeHtml(associate.associate_type)} • ${escapeHtml(associate.phone || "No phone")}</span><br />
        <span>${associate.associate_type === 'collector' ? (Number(associate.commission_percent || 0) ? `Legacy commission ${Number(associate.commission_percent).toFixed(2)}% — review` : 'Collection fee') : `Commission ${Number(associate.commission_percent || 0).toFixed(2)}%`}</span>
        <div class="actions-row">
          <button class="secondary-btn" data-edit-associate="${associate.id}" type="button">Edit</button>
          ${isAdminOrManager && (associate.associate_type !== 'collector' || Number(associate.commission_percent || 0)) ? `<button class="secondary-btn" data-ledger-associate="${associate.id}" type="button">Ledger</button>` : ''}
          ${associate.online_username ? `<span>Online ID · ${escapeHtml(associate.online_username)} · ${associate.online_status === 'conflict' ? 'ID unavailable, edit to retry' : escapeHtml(associate.online_status)}</span>` : ''}
          ${associate.associate_type === 'partner' && !associate.online_username ? `<button class="secondary-btn" data-link-online-associate="${associate.id}" type="button">Link online login</button>` : ''}
          ${isAdminOrManager ? `<button class="danger-btn" data-delete-associate="${associate.id}" type="button">Deactivate</button>` : ''}
        </div>
      </div>
    `
  ).join("");

  associateList.querySelectorAll('[data-link-online-associate]').forEach(button=>{
    button.addEventListener('click',async()=>{
      const username=window.prompt('Enter the username of this associate\'s online account:');
      if(username===null)return;
      button.disabled=true;
      try{const result=await API.request(`/api/associates/${button.dataset.linkOnlineAssociate}/link-online`,{method:'POST',body:JSON.stringify({username:username.trim()})});showMessage('associateMessage',result.linked?'Online associate linked.':'Link saved and waiting for cloud synchronization.');}
      catch(error){showMessage('associateMessage',error.message,true);}finally{button.disabled=false;}
    });
  });

  associateList.querySelectorAll("[data-ledger-associate]").forEach((button) => {
    button.addEventListener("click", () => {
      const assocId = button.dataset.ledgerAssociate;
      const assoc = records.find(a => a.id == assocId);
      if (assoc) {
        document.getElementById("ledgerAssociateName").textContent = assoc.name;
        document.getElementById("ledgerAssociateId").value = assoc.id;
        document.getElementById("assocPaymentDate").value = new Date().toISOString().split('T')[0];
        loadAssociateLedger(assocId);
        openTaskWindow("#window-associate-ledger");
      }
    });
  });

  associateList.querySelectorAll("[data-edit-associate]").forEach((button) => {
    button.addEventListener("click", () => {
      const assoc = records.find((a) => a.id == button.dataset.editAssociate);
      if (!assoc) return;

      document.getElementById("editingAssociateId").value = assoc.id;
      document.getElementById("associateCode").value = assoc.associate_code || "";
      document.getElementById("associateName").value = assoc.name || "";
      document.getElementById("associateType").value = assoc.associate_type || "collector";
      document.getElementById("associatePhone").value = assoc.phone || "";
      document.getElementById("associateCommission").value = assoc.commission_percent || 0;
      resetAssociateOnline(assoc);
      updateAssociateCommissionField();
      document.getElementById("associateNotes").value = assoc.notes || "";
      document.getElementById("clearAssociateFormBtn").hidden = false;
      
      showMessage("associateMessage", `Editing ${assoc.name}`);
      openTaskWindow("#window-associate-setup");
    });
  });

  // Delete associate handlers
  associateList.querySelectorAll("[data-delete-associate]").forEach((button) => {
    button.addEventListener("click", async () => {
      const assocId = button.dataset.deleteAssociate;
      const assoc = records.find(a => a.id == assocId);
      if (!confirm(`Deactivate "${assoc.name}" in this lab? This permanently deletes the linked online login when the lab syncs. Past bills, payments and offline staff accounts are kept.`)) return;
      button.disabled = true;
      try {
        await API.request(`/api/associates/${assocId}?_=${Date.now()}`, { method: "DELETE" });
        if (document.getElementById("editingAssociateId").value === assocId) document.getElementById("clearAssociateFormBtn").click();
        await loadAssociates();
        showMessage("associateMessage", "Deactivated. Any linked online ID will be deleted on sync.");
      } catch (error) {
        button.disabled = false;
        console.error('Deactivate associate error:', error);
        alert(error.message);
      }
    });
  });
}

async function loadAssociateLedger(associateId) {
  try {
    const data = await API.request(`/api/associates/${associateId}/ledger`);
    const { payments, summary } = data;

    const summaryCards = document.getElementById("associateLedgerSummary");
    summaryCards.innerHTML = [
      ["Total Lab Share", currency(summary.totalLabShare)],
      ["Total Paid to Lab", currency(summary.totalPaid)],
      ["Balance Owed", currency(summary.balance)],
    ].map(([label, value]) => `
      <article class="metric-card">
        <div class="eyebrow">${label}</div>
        <h2 style="${label === 'Balance Owed' && summary.balance > 0 ? 'color: #dc2626' : ''}">${value}</h2>
      </article>
    `).join("");

    const paymentList = document.getElementById("associatePaymentList");
    if (!payments.length) {
      paymentList.innerHTML = `<div class="empty-state">No payment history found.</div>`;
    } else {
      paymentList.innerHTML = payments.map(p => `
        <div class="list-item">
          <div style="display: flex; justify-content: space-between;">
            <strong>${currency(p.amount)}</strong>
            <span>${p.payment_date}</span>
          </div>
          <span class="helper">Mode: ${p.payment_mode} | Recorded by: ${p.collector_name}</span>
          ${p.notes ? `<br/><small class="muted">Note: ${p.notes}</small>` : ''}
        </div>
      `).join("");
    }
  } catch (error) {
    showMessage("ledgerMessage", error.message, true);
  }
}

async function loadTests() {
  const data = await API.request("/api/tests");
  testsCache = data.tests || [];
  // A catalogue action (save, delete, or return to the editor) refreshes the
  // data. Keep the active query so the visible list never silently falls back
  // to the first alphabetical records while the search box still shows text.
  renderTestList(testCatalogSearch?.value || "");
}

function renderTestList(query = "") {
  if (!testList) return;
  const canEditTests = canManageTests();
  const filteredTests = searchCatalogue(testsCache, query);

  renderCatalogueList(testList, filteredTests, test => {
    const billingOnly = ReportEligibility.isBillingOnlyTest(test);
    const parameterSummary = !test.is_bundle && isUrinePregnancyTest(test) && !String(test.report_body || '').trim()
      ? "Result (Positive / Negative)"
      : (test.parameters || []).length
      ? test.parameters
          .map((parameter) => `${parameter.parameter_name}${parameter.unit ? ` (${parameter.unit})` : ""}${parameter.normal_range ? ` - ${parameter.normal_range}` : ""}${parameter.entry_mode === "calculated" ? " • Auto-calculated" : ""}`)
          .join(", ")
      : "No parameter details added";

    return `
      <div class="list-item">
        <strong>${escapeHtml(catalogueDisplayName(test))}</strong><br />
        <span>${test.code || "No code"} • ${test.category || "General"} • ${test.sample_type || "Sample type not set"}</span><br />
        <span>Price: ${currency(test.price)} • Process: ${test.turnaround_hours || 24} hours</span><br />
        <span>${billingOnly ? 'Billing only - no report format required' : parameterSummary}</span>
        ${!billingOnly && test.report_body ? '<br /><span class="catalog-report-text-badge">Custom report text included</span>' : ""}
        <div class="actions-row">
          ${!billingOnly ? `<button class="secondary-btn" data-preview-test="${test.id}" type="button">Preview Report</button>` : ''}
          ${canEditTests
            ? `
              <button class="secondary-btn" data-edit-test="${test.id}" type="button">Edit test</button>
              <button class="danger-btn" data-delete-test="${test.id}" type="button">Delete test</button>
            `
            : '<button class="secondary-btn" type="button" disabled>Edit locked</button>'}
        </div>
      </div>
    `;
  });
  if (!filteredTests.length) {
    testList.innerHTML = `<div class="empty-state">No tests found matching "${escapeHtml(query)}".</div>`;
  }
}

// One handler also covers cards appended later as the list scrolls.
testList?.addEventListener("click", async event => {
  const button = event.target.closest("[data-preview-test], [data-edit-test], [data-delete-test]");
  if (!button) return;
  if (button.dataset.previewTest) {
    const token = localStorage.getItem("labToken");
    window.open(`/api/tests/${button.dataset.previewTest}/sample-report?token=${token}`, "_blank");
    return;
  }
  if (!canManageTests()) return;
  const test = testsCache.find(item => item.id === Number(button.dataset.editTest || button.dataset.deleteTest));
  if (!test) return;
  if (button.dataset.editTest) {
    document.getElementById("editingTestId").value = test.id;
    document.getElementById("testName").value = test.name || "";
    document.getElementById("testCode").value = test.code || "";
    document.getElementById("testCategory").value = test.category || "";
    document.getElementById("testSampleType").value = test.sample_type || "";
    document.getElementById("testPrice").value = test.price || 0;
    document.getElementById("testTurnaroundHours").value = test.turnaround_hours || 24;
    setTestParameterRows(test.parameters || []);
    beginReportBodyHistory(test.id, test.report_body || "", test.default_report_body ?? (test.report_body || ""));
    renderStandardReportDescription(test.standard_report_description);
    void loadStandardReportDescription(test, true);
    document.getElementById("saveTestBtn").textContent = "Update test";
    showMessage("testMessage", `Editing ${test.name}`);
    openTaskWindow("#window-test-catalog", { refresh: false });
  } else {
    if (!confirm(`Permanently delete "${test.name}" from the test catalog? This cannot be undone.`)) {
      return;
    }

    try {
      await API.request(`/api/tests/${test.id}?_=${Date.now()}`, { method: "DELETE" });
      if (document.getElementById("editingTestId").value === String(test.id)) {
        resetTestForm();
      }
      showMessage("testMessage", `Deleted ${test.name} from the catalog.`);
      await loadTests();
    } catch (error) {
      showMessage("testMessage", error.message, true);
    }
  }
});

document.getElementById("role").addEventListener("change", (event) => {
  applyRoleDefaults(event.target.value);
});
document.getElementById('alsoCollector').addEventListener('change',refreshCollectorFields);
document.getElementById('toggleCollectorPassword').addEventListener('click', () => {
  const input=document.getElementById('collectorPassword'),button=document.getElementById('toggleCollectorPassword');
  const reveal=input.type==='password'; input.type=reveal ? 'text' : 'password';
  button.setAttribute('aria-pressed',String(reveal));
  button.setAttribute('aria-label',reveal ? 'Hide collector password' : 'Show collector password');
});
document.getElementById('toggleUserPassword').addEventListener('click', () => {
  const button=document.getElementById('toggleUserPassword');
  const reveal=passwordInput.type === 'password';
  passwordInput.type=reveal ? 'text' : 'password';
  button.setAttribute('aria-pressed',String(reveal));
  button.setAttribute('aria-label',reveal ? 'Hide password' : 'Show password');
});

document.getElementById("employmentTitle").addEventListener("change", (event) => {
  if (event.target.value === "Others (type custom title)") {
    event.target.value = "";
  }
});

idCardSearch.addEventListener("input", (event) => {
  renderIdCardSearchResults(event.target.value);
});

testCatalogSearch?.addEventListener("input", (event) => {
  renderTestList(event.target.value);
});

document.getElementById("profileImage").addEventListener("change", async (event) => {
  const [file] = event.target.files || [];
  if (!file) {
    selectedProfileImage = "";
    return;
  }

  try {
    selectedProfileImage = await readFileAsDataUrl(file);
    const draftUser = {
      full_name: document.getElementById("fullName").value.trim() || "Preview User",
      role: document.getElementById("role").value,
      employment_title: document.getElementById("employmentTitle").value.trim(),
      employee_code: document.getElementById("employeeCode").value.trim(),
      joining_date: document.getElementById("joiningDate").value,
      username: document.getElementById("newUsername").value.trim(),
      profile_image: selectedProfileImage,
    };
    setCardUser(draftUser);
  } catch (error) {
    showMessage("userMessage", error.message, true);
  }
});

document.getElementById("resetUserBtn").addEventListener("click", () => {
  resetUserForm();
  showMessage("userMessage", "Form cleared");
});

document.getElementById("resetTestBtn").addEventListener("click", () => {
  resetTestForm();
  showMessage("testMessage", "Test form cleared");
});

document.getElementById("addTestParameterBtn")?.addEventListener("click", () => {
  addTestParameterRow();
  document.querySelector("#testParameterRows .catalog-parameter-row:last-child [data-catalog-parameter-name]")?.focus();
});

document.querySelectorAll("[data-report-body-command]").forEach((button) => {
  button.addEventListener("click", () => {
    const editor = getReportBodyEditor();
    if (!editor) return;
    editor.focus();
    document.execCommand(button.dataset.reportBodyCommand, false, null);
  });
});

document.getElementById("insertReportBodyTableBtn")?.addEventListener("click", insertReportBodyTable);
document.getElementById("clearReportBodyFormatBtn")?.addEventListener("click", clearReportBodyFormatting);
document.getElementById("copyStandardReportDescriptionBtn")?.addEventListener("click", copyStandardReportDescriptionToEditor);
document.getElementById("undoReportBodyBtn")?.addEventListener("click", undoReportBody);
document.getElementById("redoReportBodyBtn")?.addEventListener("click", redoReportBody);
document.getElementById("restoreDefaultReportBodyBtn")?.addEventListener("click", restoreDefaultReportBody);
getReportBodyEditor()?.addEventListener("input", recordReportBodyHistory);
beginReportBodyHistory("new", getReportBodyEditorValue());

document.getElementById("userForm").addEventListener("submit", async (event) => {
  event.preventDefault();

  const editingUserId = document.getElementById("editingUserId").value;
  const payload = {
    fullName: document.getElementById("fullName").value.trim(),
    employeeCode: document.getElementById("employeeCode").value.trim(),
    joiningDate: document.getElementById("joiningDate").value,
    employmentTitle: document.getElementById("employmentTitle").value.trim(),
    role: document.getElementById("role").value,
    permissions: getSelectedPermissions(),
    accessControls: getSelectedAccessControls(),
    profileImage: selectedProfileImage || null,
  };
  let collectorSetup=null;
  if (document.getElementById('alsoCollector').checked) {
    const username=document.getElementById('collectorUsername').value.trim();
    const password=document.getElementById('collectorPassword').value;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(username) || ((!editingCollector || password) && (password.length<4 || password.length>128))) {
      showMessage('userMessage','Enter a collector username and a password of 4 to 128 characters.',true); return;
    }
    const passwordChanged=Boolean(password && password !== editingOriginalCollectorPassword);
    if (!editingCollector || username !== editingCollector.collector_username || passwordChanged) collectorSetup={username,password:!editingCollector || passwordChanged ? password : ''};
  }
  if (payload.role === DiagnosticModalities.TECHNICIAN_ROLE) {
    payload.diagnosticModalities = Array.from(document.querySelectorAll("#userDiagnosticModalityOptions input:checked"), (box) => box.value);
    if (!payload.diagnosticModalities.length) {
      showMessage("userMessage", "Select at least one modality for this technician.", true);
      document.querySelector("#userDiagnosticModalityOptions input")?.focus();
      return;
    }
  }

  if (!editingUserId) {
    payload.username = usernameInput.value.trim();
    payload.password = passwordInput.value;
  } else if (isDefaultSystemAdministrator()) {
    payload.username = usernameInput.value.trim();
  }

  try {
    if (editingUserId) {
      await API.request(`/api/users/${editingUserId}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      if (collectorSetup) {
        try { await API.request(`/api/users/${editingUserId}/collector`,{method:editingCollector ? 'PATCH' : 'POST',body:JSON.stringify(collectorSetup)}); }
        catch (error) { showMessage('userMessage',`User updated, but collector setup was not saved: ${error.message}`,true); return; }
      }
      if (passwordInput.value && passwordInput.value !== editingOriginalPassword) {
        try { await API.request(`/api/users/${editingUserId}/reset-password`,{method:'POST',body:JSON.stringify({password:passwordInput.value})}); }
        catch (error) { showMessage('userMessage',`User updated, but the password was not changed: ${error.message}`,true); return; }
        passwordInput.value='';
      }
      if (!collectorSetup) showMessage("userMessage", "User updated successfully.");
    } else {
      if (collectorSetup) payload.collectorSetup=collectorSetup;
      await API.request("/api/users", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!collectorSetup) showMessage("userMessage", "User created successfully.");
    }

    resetUserForm();
    await loadUsers();
    if (collectorSetup) {
      const saved = usersCache.find(user => user.collector_username === collectorSetup.username);
      const state = saved?.collector_online_status;
      const conflict = state === 'conflict';
      showMessage('userMessage', conflict ? 'User saved. The online username needs review.' : 'User saved.', conflict);
    }
  } catch (error) {
    showMessage("userMessage", error.message, true);
  }
});

const onlineOption = document.getElementById('associateOnlineOption');
const onlineEnabled = document.getElementById('associateOnlineEnabled');
const onlineUsername = document.getElementById('associateOnlineUsername');
const onlinePassword = document.getElementById('associateOnlinePassword');
const onlineToggle = document.getElementById('toggleAssociateOnlinePassword');

const associateHelp = document.getElementById('associateCredentialHelp');
const createCredentialHelp = associateHelp.textContent;
let originalOnlineId = '';
let associateChangePending = false;

function showAssociatePassword(show) {
  onlinePassword.type = show ? 'text' : 'password';
  onlineToggle.setAttribute('aria-pressed',String(show));
  onlineToggle.setAttribute('aria-label',show ? 'Hide associate password' : 'Show associate password');
}
function updateAssociateOnline() {
  const enabled = !onlineOption.hidden && (!!originalOnlineId || onlineEnabled.checked);
  document.getElementById('associateOnlineFields').hidden = !enabled;
  for (const input of [onlineUsername,onlinePassword]) {
    input.disabled = !enabled || associateChangePending;
    input.required = !input.disabled && (input === onlineUsername || !originalOnlineId);
  }
  if (!enabled) {
    onlinePassword.value = '';
    showAssociatePassword(false);
  }
  document.getElementById('associateLoginHelp').hidden = onlineOption.hidden || enabled;
}
function resetAssociateOnline(record) {
  const retry = record?.online_status === 'conflict';
  originalOnlineId = retry ? '' : (record?.online_username || '');
  document.getElementById('associateOnlineChoice').hidden = !!originalOnlineId;
  onlineEnabled.checked = retry;
  associateChangePending = !!record?.requested_username;
  onlineToggle.disabled = associateChangePending;
  onlineUsername.value = record?.requested_username || record?.online_username || '';
  onlinePassword.placeholder = originalOnlineId ? 'Leave blank to keep current password' : '';
  document.querySelector('label[for="associateOnlinePassword"]').textContent = originalOnlineId ? 'New online password' : 'Online associate password';
  associateHelp.textContent = associateChangePending
    ? 'A login change is waiting to sync. Reopen Edit after synchronization to change the login again.'
    : originalOnlineId
    ? 'Leave the password blank to keep it. Changing the ID or password signs the associate out when the change syncs.'
    : createCredentialHelp;
  document.getElementById('associateType').disabled = !!record?.online_username;
  onlinePassword.value = '';
  showAssociatePassword(false);
}
onlineToggle.addEventListener('click',()=>showAssociatePassword(onlinePassword.type==='password'));
onlineEnabled.addEventListener('change',updateAssociateOnline);

function updateAssociateCommissionField() {
  const collector=document.getElementById('associateType').value === 'collector';
  const editing = document.getElementById('editingAssociateId').value;
  document.getElementById('associateForm').hidden = !editing && !hasAccessControl('add_associate');
  document.getElementById('saveAssociateBtn').textContent = (editing ? 'Update ' : 'Add ') + (collector ? 'collector' : 'associate');
  onlineOption.hidden = collector || !hasPermission('manage_associates');
  if (onlineOption.hidden) onlineEnabled.checked = false;
  updateAssociateOnline();
  document.getElementById('associateCommission').disabled=collector;
  document.getElementById('associateCommissionHelp').textContent=collector
    ? 'Collectors use a collection fee. Existing legacy commission settings are preserved for review.'
    : 'Set the commission percentage for this associate or partner center.';
}
document.getElementById('associateType').addEventListener('change', () => {
  updateAssociateCommissionField();
  renderAssociateList();
});
updateAssociateCommissionField();

document.getElementById("associateForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const editingId = document.getElementById("editingAssociateId").value;
    const payload = {
      associateCode: document.getElementById("associateCode").value.trim(),
      name: document.getElementById("associateName").value.trim(),
      associateType: document.getElementById("associateType").value,
      phone: document.getElementById("associatePhone").value.trim(),
      commissionPercent: Number(document.getElementById("associateCommission").value || 0),
      notes: document.getElementById("associateNotes").value.trim(),
    };
    const username=onlineUsername.value.trim();
    if (!onlinePassword.disabled && (!originalOnlineId || username!==originalOnlineId || onlinePassword.value)) {
      payload.onlineAccount = {username,password:onlinePassword.value};
      if (originalOnlineId) payload.onlineAccount.previousUsername=originalOnlineId;
    }
    if (payload.associateType === 'collector') {
      if (editingId) delete payload.commissionPercent;
      else payload.commissionPercent=0;
    }

    if (editingId) {
      await API.request(`/api/associates/${editingId}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      showMessage("associateMessage", "Associate updated successfully");
    } else {
      await API.request("/api/associates", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      showMessage("associateMessage", "Associate added successfully");
    }
    
    document.getElementById("clearAssociateFormBtn").click();
    if (payload.onlineAccount?.previousUsername) showMessage('associateMessage','Associate saved. Login changes will apply after synchronization.');
    else if (payload.onlineAccount) showMessage('associateMessage','Associate saved. Online ID requested for superadmin approval.');
    else showMessage('associateMessage','Associate saved.');
    await loadAssociates();
  } catch (error) {
    showMessage("associateMessage", error.message, true);
  }
});

document.getElementById("clearAssociateFormBtn")?.addEventListener("click", () => {
  const type = document.getElementById("associateType").value;
  document.getElementById("associateForm").reset();
  resetAssociateOnline();
  document.getElementById("associateType").value = type;
  document.getElementById("editingAssociateId").value = "";
  document.getElementById("clearAssociateFormBtn").hidden = true;
  updateAssociateCommissionField();
  showMessage("associateMessage", "");
});

document.getElementById("doctorForm").addEventListener("submit", async (event) => {
  event.preventDefault();

  const id = editingDoctorId.value;
  const payload = {
    name: doctorNameInput.value.trim(),
    phone: doctorPhoneInput.value.trim(),
    specialization: doctorSpecializationInput.value.trim(),
    commissionPercent: Number(doctorCommissionInput.value || 0),
    commissionRules: getDoctorCommissionRules(),
  };

  try {
    if (id) {
      await API.request(`/api/doctors/${id}`, {
        method: "PUT",
        body: JSON.stringify({ ...payload, active: true }),
      });
      showMessage("doctorMessage", "Doctor updated successfully");
    } else {
      await API.request("/api/doctors", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      showMessage("doctorMessage", "Doctor added successfully");
    }
    resetDoctorForm();
    await loadDoctors();
  } catch (error) {
    showMessage("doctorMessage", error.message, true);
  }
});

addDoctorRuleBtn?.addEventListener("click", () => addDoctorCommissionRule());
clearDoctorFormBtn?.addEventListener("click", resetDoctorForm);

document.getElementById("testForm").addEventListener("submit", async (event) => {
  event.preventDefault();

  if (!canManageTests()) {
    showMessage("testMessage", "You do not have permission to manage tests", true);
    return;
  }

  const saveButton = document.getElementById("saveTestBtn");
  if (saveButton.disabled) return;

  const editingTestId = document.getElementById("editingTestId").value;
  const payload = {
    name: document.getElementById("testName").value.trim(),
    code: document.getElementById("testCode").value.trim(),
    category: document.getElementById("testCategory").value.trim(),
    sampleType: document.getElementById("testSampleType").value.trim(),
    price: Number(document.getElementById("testPrice").value || 0),
    turnaroundHours: Number(document.getElementById("testTurnaroundHours").value || 24),
    parameters: getTestParametersFromEditor(),
    reportBody: getReportBodyEditorValue(),
  };

  saveButton.disabled = true;
  let saved = false;
  try {
    if (editingTestId) {
      await API.request(`/api/tests/${editingTestId}`, {
        method: "PUT",
        body: JSON.stringify({
          ...payload,
          active: true,
        }),
      });
    } else {
      await API.request("/api/tests", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }
    saved = true;
    resetTestForm();
    showMessage("testMessage", editingTestId ? "Test updated successfully" : "Test added to catalog");
    // A native alert can leave older Electron windows without a usable text
    // cursor. Return to search unless the user already chose another field.
    if (testCatalogSearch && (document.activeElement === saveButton || document.activeElement === document.body)) {
      testCatalogSearch.focus();
    }
    await loadTests();
  } catch (error) {
    showMessage("testMessage", saved ? `Test saved, but the catalogue could not refresh: ${error.message}` : error.message, true);
  } finally {
    saveButton.disabled = false;
  }
});

document.getElementById("backupBtn").addEventListener("click", async () => {
  try {
    const data = await API.request("/api/backup", { method: "POST" });
    showMessage("backupMessage", `Backup created: ${data.backupFile}`);
  } catch (error) {
    showMessage("backupMessage", error.message, true);
  }
});

document.getElementById("downloadIdCardBtn").addEventListener("click", async () => {
  if (!selectedUserForCard) {
    alert("Select a user first");
    return;
  }

  await drawIdCard(selectedUserForCard);
  const link = document.createElement("a");
  link.href = idCardCanvas.toDataURL("image/png");
  link.download = `${selectedUserForCard.employee_code || selectedUserForCard.username || "staff-id-card"}.png`;
  link.click();
});

document.getElementById("refreshFinancialReportBtn").addEventListener("click", async () => {
  try {
    await loadFinancialReport();
  } catch (error) {
    showMessage("financialReportMessage", error.message, true);
  }
});

dueReportDoctorFilter?.addEventListener("change", async () => {
  try {
    await loadDueReports();
    showMessage("financialReportMessage", "Due report filter updated");
  } catch (error) {
    showMessage("financialReportMessage", error.message, true);
  }
});

document.getElementById("downloadDoctorCommissionBtn").addEventListener("click", async () => {
  try {
    await downloadCommissionReport("doctor");
  } catch (error) {
    showMessage("financialReportMessage", error.message, true);
  }
});

document.getElementById("downloadAssociateCommissionBtn").addEventListener("click", async () => {
  try {
    await downloadCommissionReport("associate");
  } catch (error) {
    showMessage("financialReportMessage", error.message, true);
  }
});

document.getElementById("associatePaymentForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("ledgerAssociateId").value;
  const payload = {
    amount: Number(document.getElementById("assocPaymentAmount").value),
    paymentDate: document.getElementById("assocPaymentDate").value,
    paymentMode: document.getElementById("assocPaymentMode").value,
    notes: document.getElementById("assocPaymentNotes").value.trim(),
  };

  try {
    await API.request(`/api/associates/${id}/payments`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    showMessage("ledgerMessage", "Payment recorded successfully");
    document.getElementById("associatePaymentForm").reset();
    document.getElementById("assocPaymentDate").value = new Date().toISOString().split('T')[0];
    await loadAssociateLedger(id);
  } catch (error) {
    showMessage("ledgerMessage", error.message, true);
  }
});



async function loadDailyAccountsLog() {
  const dateFrom = document.getElementById("accountsLogDateFrom")?.value;
  const dateTo = document.getElementById("accountsLogDateTo")?.value;
  const logList = document.getElementById("accountsLogList");
  if (!logList) return;

  const params = new URLSearchParams();
  if (dateFrom) params.set("dateFrom", dateFrom);
  if (dateTo) params.set("dateTo", dateTo);

  const data = await API.request(`/api/accounts/submissions?${params.toString()}`);
  const submissions = data.submissions || [];

  if (!submissions.length) {
    logList.innerHTML = `<div class="empty-state">No account submissions found for this date range.</div>`;
    showMessage("accountsLogMessage", "");
    return;
  }

  logList.innerHTML = submissions.map((s) => {
    const balanced = Math.abs(s.total_variance) < 0.01;
    const varianceColor = balanced ? "var(--primary)" : "var(--danger)";
    const varianceLabel = balanced ? "✓ Balanced" : `⚠ Variance: ${currency(s.total_variance)}`;

    // Format submission time in local-friendly format
    const submittedAt = s.submitted_at
      ? new Date(s.submitted_at + (s.submitted_at.endsWith('Z') ? '' : 'Z')).toLocaleString('en-IN', {
          dateStyle: 'medium', timeStyle: 'short'
        })
      : '—';

    return `
      <div class="list-item" style="position: relative;">
        <div style="position: absolute; top: 18px; right: 18px; width: 12px; height: 12px; border-radius: 50%; background: ${varianceColor}; box-shadow: 0 0 8px 1px ${varianceColor};"
             title="${varianceLabel}"></div>
        <div style="padding-right: 20px;">
          <strong>${s.full_name || s.username}</strong>
          <span style="margin-left: 8px; font-size: 0.8rem; color: var(--muted);">${s.employment_title || 'Receptionist'}</span><br />
          <span>📅 ${s.submission_date} &nbsp;|&nbsp; 🕐 Submitted: ${submittedAt}</span><br />
          <div style="margin-top: 6px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; font-size: 0.88rem;">
            <div><span style="color: var(--muted);">Cash Expected</span><br /><strong>${currency(s.cash_expected)}</strong></div>
            <div><span style="color: var(--muted);">Cash Counted</span><br /><strong>${currency(s.cash_counted)}</strong></div>
            <div><span style="color: var(--muted);">Cash Diff</span><br /><strong style="color: ${Math.abs(s.cash_variance) < 0.01 ? 'var(--primary)' : 'var(--danger)'}">${currency(s.cash_variance)}</strong></div>
            <div><span style="color: var(--muted);">Online Expected</span><br /><strong>${currency(s.online_expected)}</strong></div>
            <div><span style="color: var(--muted);">Online Counted</span><br /><strong>${currency(s.online_counted)}</strong></div>
            <div><span style="color: var(--muted);">Online Diff</span><br /><strong style="color: ${Math.abs(s.online_variance) < 0.01 ? 'var(--primary)' : 'var(--danger)'}">${currency(s.online_variance)}</strong></div>
          </div>
          <div style="margin-top: 8px; font-size: 0.9rem;">
            <span>Total Expected: <strong>${currency(s.total_expected)}</strong></span>
            &nbsp;|&nbsp;
            <span style="color: ${varianceColor}; font-weight: 700;">${varianceLabel}</span>
          </div>
          ${s.notes ? `<div style="margin-top: 4px; font-size: 0.82rem; color: var(--muted);">Note: ${s.notes}</div>` : ''}
        </div>
      </div>
    `;
  }).join("");

  showMessage("accountsLogMessage", `${submissions.length} submission(s) found`);
}

async function populateExpenseCategoryOptions() {
  const datalist = document.getElementById("expenseReportCategoryOptions");
  if (!datalist) return;

  try {
    // Fetch all expenses without filter to get distinct categories
    const data = await API.request("/api/accounts/expenses");
    const categories = [...new Set(
      (data.expenses || []).map(e => e.category).filter(Boolean)
    )].sort();

    datalist.innerHTML = categories.map(c => `<option value="${c}"></option>`).join("");
  } catch (_) {
    // silently ignore — datalist is optional enhancement
  }
}

async function loadExpenseReport() {
  const category = document.getElementById("expenseReportCategory")?.value?.trim() || "";
  const dateFrom = document.getElementById("expenseReportDateFrom")?.value || "";
  const dateTo = document.getElementById("expenseReportDateTo")?.value || "";
  const summaryCards = document.getElementById("expenseReportSummaryCards");
  const reportList = document.getElementById("expenseReportList");

  const params = new URLSearchParams();
  if (category) params.set("category", category);
  if (dateFrom) params.set("dateFrom", dateFrom);
  if (dateTo) params.set("dateTo", dateTo);

  const data = await API.request(`/api/accounts/expenses?${params.toString()}`);
  const expenses = data.expenses || [];
  const summary = data.summary || {};

  // Summary cards
  summaryCards.style.display = "grid";
  summaryCards.innerHTML = [
    ["Total Spent", currency(summary.total), `${summary.count || 0} entries`],
    ["Cash Expenses", currency(summary.cash), ""],
    ["Online Expenses", currency(summary.online), "UPI / Card"],
  ].map(([label, value, sub]) => `
    <article class="metric-card">
      <div class="eyebrow">${label}</div>
      <h2>${value}</h2>
      ${sub ? `<div class="helper" style="margin-top: 4px; font-size: 0.82rem;">${sub}</div>` : ""}
    </article>
  `).join("");

  if (!expenses.length) {
    reportList.innerHTML = `<div class="empty-state">No expenses found for the selected criteria.</div>`;
    showMessage("expenseReportMessage", "No results found.");
    return;
  }

  reportList.innerHTML = expenses.map((e) => {
    const enteredAt = e.created_at
      ? new Date(e.created_at + (e.created_at.endsWith("Z") ? "" : "Z")).toLocaleString("en-IN", {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : "—";

    const modeLabel = e.payment_mode === "upi" ? "UPI" : e.payment_mode === "card" ? "Card" : "Cash";
    const modeColor = e.payment_mode === "cash" ? "var(--primary)" : "var(--accent)";

    return `
      <div class="list-item">
        <strong>${currency(e.amount)}</strong>
        <span style="margin-left: 8px; font-size: 0.8rem; font-weight: 700; color: ${modeColor};">${modeLabel}</span><br />
        <span>📂 ${e.category || "General"} ${e.notes ? `— ${e.notes}` : ""}</span><br />
        <span style="font-size: 0.85rem; color: var(--muted);">
          📅 ${e.expense_date} &nbsp;|&nbsp; 🕐 Entered: ${enteredAt} &nbsp;|&nbsp; By: ${e.full_name || e.username || "—"}
        </span>
      </div>
    `;
  }).join("");

  showMessage("expenseReportMessage", `${expenses.length} expense(s) found`);
}


// -- Vendor Management -----------------------------------------------------

let vendorsList = [];

async function loadVendors() {
  const data = await API.request("/api/accounts/vendors");
  vendorsList = data.vendors || [];
  renderVendorList(vendorsList);
}

function renderVendorList(vendors) {
  const list = document.getElementById("vendorList");
  if (!list) return;
  if (!vendors.length) {
    list.innerHTML = `<div class="empty-state">No vendors yet. Add one above.</div>`;
    return;
  }
  list.innerHTML = vendors.map(v => `
    <div class="list-item">
      <strong>${v.name}</strong>
      ${v.category ? `<span style="margin-left:8px;font-size:0.8rem;color:var(--muted);">${v.category}</span>` : ""}
      <br/>
      <span>${v.contact_person || ""} ${v.phone ? "� " + v.phone : ""}</span>
      ${v.notes ? `<br/><span style="font-size:0.82rem;color:var(--muted);">${v.notes}</span>` : ""}
      <div class="actions-row" style="margin-top:8px;">
        <button class="secondary-btn" data-edit-vendor="${v.id}" type="button">Edit</button>
        <button class="ghost-btn" data-deactivate-vendor="${v.id}" type="button">Remove</button>
      </div>
    </div>
  `).join("");

  list.querySelectorAll("[data-edit-vendor]").forEach(btn => {
    btn.addEventListener("click", () => {
      const v = vendorsList.find(x => x.id === Number(btn.dataset.editVendor));
      if (!v) return;
      document.getElementById("vendorFormId").value = v.id;
      document.getElementById("vendorName").value = v.name;
      document.getElementById("vendorContact").value = v.contact_person || "";
      document.getElementById("vendorPhone").value = v.phone || "";
      document.getElementById("vendorCategory").value = v.category || "";
      document.getElementById("vendorNotes").value = v.notes || "";
      document.getElementById("vendorSubmitBtn").textContent = "Update Vendor";
    });
  });

  list.querySelectorAll("[data-deactivate-vendor]").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm("Remove this vendor from the active list?")) return;
      try {
        await API.request(`/api/accounts/vendors/${btn.dataset.deactivateVendor}`, { method: "DELETE" });
        await loadVendors();
        showMessage("vendorMessage", "Vendor removed.");
      } catch (e) {
        showMessage("vendorMessage", e.message, true);
      }
    });
  });
}

document.getElementById("vendorForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("vendorFormId").value;
  const payload = {
    name: document.getElementById("vendorName").value.trim(),
    contactPerson: document.getElementById("vendorContact").value.trim(),
    phone: document.getElementById("vendorPhone").value.trim(),
    category: document.getElementById("vendorCategory").value.trim(),
    notes: document.getElementById("vendorNotes").value.trim(),
  };
  try {
    if (id) {
      await API.request(`/api/accounts/vendors/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
      showMessage("vendorMessage", "Vendor updated.");
    } else {
      await API.request("/api/accounts/vendors", { method: "POST", body: JSON.stringify(payload) });
      showMessage("vendorMessage", "Vendor added.");
    }
    await loadVendors();
    resetVendorForm();
  } catch (err) {
    showMessage("vendorMessage", err.message, true);
  }
});

function resetVendorForm() {
  document.getElementById("vendorForm").reset();
  document.getElementById("vendorFormId").value = "";
  document.getElementById("vendorSubmitBtn").textContent = "Add Vendor";
  showMessage("vendorMessage", "");
}

document.getElementById("clearVendorFormBtn")?.addEventListener("click", resetVendorForm);

// -- Full Financial Report -------------------------------------------------

function setDefaultFinancialReportDates() {
  const to = new Date();
  const from = new Date(to.getFullYear(), 0, 1); // Jan 1 this year
  const fmt = d => d.toISOString().split("T")[0];
  const fromEl = document.getElementById("finReportDateFrom");
  const toEl = document.getElementById("finReportDateTo");
  if (fromEl && !fromEl.value) fromEl.value = fmt(from);
  if (toEl && !toEl.value) toEl.value = fmt(to);
}

document.getElementById("loadFinReportBtn")?.addEventListener("click", async () => {
  try {
    await loadFullFinancialReport();
  } catch (err) {
    showMessage("finReportMessage", err.message, true);
  }
});

document.getElementById("downloadFinReportBtn")?.addEventListener("click", () => {
  const from = document.getElementById("finReportDateFrom")?.value;
  const to = document.getElementById("finReportDateTo")?.value;
  const params = new URLSearchParams();
  if (from) params.set("dateFrom", from);
  if (to) params.set("dateTo", to);
  window.location.href = `/api/accounts/financial-report/download?${params}`;
});

document.getElementById("printFinReportBtn")?.addEventListener("click", () => {
  const from = document.getElementById("finReportDateFrom")?.value || "";
  const to = document.getElementById("finReportDateTo")?.value || "";
  const cards = document.getElementById("finReportCards")?.innerHTML || "";
  const cats = document.getElementById("finReportCategoryList")?.innerHTML || "";
  const vendors = document.getElementById("finReportVendorList")?.innerHTML || "";
  const win = window.open("", "_blank");
  win.document.write(`<!DOCTYPE html><html><head><title>Financial Report ${from} to ${to}</title>
  <style>
    body { font-family: Arial, sans-serif; padding: 32px; color: #111; }
    h1 { font-size: 1.4rem; margin-bottom: 4px; }
    .period { color: #666; margin-bottom: 24px; font-size: 0.9rem; }
    .cards { display: grid; grid-template-columns: repeat(3,1fr); gap: 16px; margin-bottom: 24px; }
    .card { border: 1px solid #ddd; border-radius: 8px; padding: 16px; }
    .card .label { font-size: 0.8rem; color: #666; margin-bottom: 4px; }
    .card .value { font-size: 1.3rem; font-weight: 700; }
    .section { margin-top: 24px; }
    .section h2 { font-size: 1rem; border-bottom: 1px solid #ddd; padding-bottom: 6px; }
    .list-item { border: 1px solid #eee; border-radius: 6px; padding: 10px 14px; margin-bottom: 6px; }
    @media print { body { padding: 16px; } }
  </style></head><body>
  <h1>Financial Report</h1>
  <div class="period">Period: ${from} to ${to}</div>
  <div class="cards">${cards}</div>
  <div class="section"><h2>Expense by Category</h2>${cats}</div>
  <div class="section"><h2>Expense by Vendor</h2>${vendors}</div>
  <script>window.onload = () => window.print();<\/script>
  </body></html>`);
  win.document.close();
});

async function loadFullFinancialReport() {
  const from = document.getElementById("finReportDateFrom")?.value;
  const to = document.getElementById("finReportDateTo")?.value;
  const params = new URLSearchParams();
  if (from) params.set("dateFrom", from);
  if (to) params.set("dateTo", to);

  const data = await API.request(`/api/accounts/financial-report?${params}`);

  const summary = document.getElementById("finReportSummary");
  if (summary) summary.style.display = "block";

  const netColor = data.netRevenue >= 0 ? "var(--primary)" : "var(--danger)";

  document.getElementById("finReportCards").innerHTML = [
    ["Gross Sales", currency(data.grossSales), "Total bill value issued"],
    ["Refunds", currency(data.sales.refunds), "Patient refunds"],
    ["Total Sales (collected)", currency(data.sales.total), `${data.sales.billCount} bills (after refunds)`],
    ["Dues Cleared", currency(data.duesCleared.total), "From older bills"],
    ["Total Collected", currency(data.totalCollected), "Sales + dues"],
    ["Total Expenses", currency(data.expenses.total), `Cash: ${currency(data.expenses.cash)} | Online: ${currency(data.expenses.online)}`],
    ["Outstanding Dues", currency(data.outstandingDues), "Unpaid bills in period"],
    ["Net Revenue", currency(data.netRevenue), "Collected minus expenses"],
  ].map(([label, value, sub], i) => `
    <article class="metric-card">
      <div class="eyebrow">${label}</div>
      <h2 style="${label === "Net Revenue" ? `color:${netColor}` : ""}">${value}</h2>
      <div style="font-size:0.8rem;color:var(--muted);margin-top:4px;">${sub}</div>
    </article>
  `).join("");

  const cats = Object.entries(data.expenses.byCategory).sort((a, b) => b[1].total - a[1].total);
  document.getElementById("finReportCategoryList").innerHTML = cats.length
    ? cats.map(([cat, v]) => `
        <div class="list-item">
          <strong>${cat}</strong><br/>
          <span>Total: <strong>${currency(v.total)}</strong> &nbsp;|&nbsp; Cash: ${currency(v.cash)} &nbsp;|&nbsp; Online: ${currency(v.online)}</span>
        </div>
      `).join("")
    : `<div class="empty-state">No expenses in this period.</div>`;

  const vends = Object.entries(data.expenses.byVendor).sort((a, b) => b[1] - a[1]);
  document.getElementById("finReportVendorList").innerHTML = vends.length
      ? vends.map(([name, total]) => `
          <div class="list-item">
            <strong>${name}</strong> &nbsp;|&nbsp; <strong>${currency(total)}</strong>
          </div>
        `).join("")
      : `<div class="empty-state">No vendor-linked expenses in this period.</div>`;

  // Expense by Source
  const sourceGrid = document.getElementById("finReportSourceList") || document.createElement("div");
  sourceGrid.id = "finReportSourceList";
  sourceGrid.className = "list";
  const sources = Object.entries(data.expenses.bySource).sort((a, b) => b[1] - a[1]);
  const sourceHTML = sources.length
    ? sources.map(([src, total]) => `
        <div class="list-item">
          <strong>${src.charAt(0).toUpperCase() + src.slice(1)}</strong>: ${currency(total)}
        </div>
    `).join("")
    : `<div class="empty-state">No sources found.</div>`;
  
  const sourceTitle = document.getElementById("finReportSourceTitle") || document.createElement("div");
  sourceTitle.id = "finReportSourceTitle";
  sourceTitle.className = "section-title tight";
  sourceTitle.style.marginTop = "16px";
  sourceTitle.innerHTML = "<h2>Expense by Source</h2>";

  const summaryEl = document.getElementById("finReportSummary");
  if (summaryEl && !document.getElementById("finReportSourceList")) {
    summaryEl.appendChild(sourceTitle);
    summaryEl.appendChild(sourceGrid);
  }
  if (document.getElementById("finReportSourceList")) {
    document.getElementById("finReportSourceList").innerHTML = sourceHTML;
  }

  showMessage("finReportMessage", `Report generated for ${from} to ${to}`);
}

// -- Salary Management -------------------------------------------------------

let salaryPaymentsList = [];
let employeesForSalaryCache = [];

// Initialize salary management when page loads
async function initSalaryManagement() {
  try {
    // Load employees for select dropdowns
    const response = await API.request("/api/users");
    employeesForSalaryCache = (response.users || []).filter(u => u.active);
    
    // Populate employee select dropdowns
    populateSalaryEmployeeSelects();
    
    // Load salary payments
    await loadSalaryPayments();
    
    // Setup event listeners
    setupSalaryEventListeners();
  } catch (error) {
    console.error("Error initializing salary management:", error);
    showMessage("salaryFormMessage", "Error loading salary data", "error");
  }
}

function populateSalaryEmployeeSelects() {
  const employeeSelect = document.getElementById("salaryEmployeeSelect");
  const filterSelect = document.getElementById("salaryListEmployeeFilter");
  
  if (employeeSelect) {
    employeeSelect.innerHTML = '<option value="">Select employee</option>' +
      employeesForSalaryCache.map(emp => {
        const displayName = emp.full_name && emp.full_name.trim() ? emp.full_name : emp.username;
        return `<option value="${emp.id}">${displayName} (${emp.username})</option>`;
      }).join("");
  }
  
  if (filterSelect) {
    filterSelect.innerHTML = '<option value="">All employees</option>' +
      employeesForSalaryCache.map(emp => {
        const displayName = emp.full_name && emp.full_name.trim() ? emp.full_name : emp.username;
        return `<option value="${emp.id}">${displayName}</option>`;
      }).join("");
  }
}

function setupSalaryEventListeners() {
  if (salaryForm) {
    salaryForm.addEventListener("submit", handleSalaryFormSubmit);
  }
  document.getElementById("clearSalaryFormBtn")?.addEventListener("click", () => {
    salaryForm.reset();
    document.getElementById("salaryFormId").value = "";
  });
  
  if (salaryPaymentForm) {
    salaryPaymentForm.addEventListener("submit", handleSalaryPaymentSubmit);
  }
  
  document.getElementById("applySalaryFiltersBtn")?.addEventListener("click", loadSalaryPayments);
  document.getElementById("saveSalaryBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    handleSalaryFormSubmit.call(salaryForm);
  });
  document.getElementById("markSalaryPaidBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    handleSalaryPaymentSubmit.call(salaryPaymentForm);
  });
}

async function loadSalaryPayments() {
  try {
    const userId = document.getElementById("salaryListEmployeeFilter")?.value || "";
    const paymentMonth = document.getElementById("salaryListMonthFilter")?.value || "";
    const isPaid = document.getElementById("salaryListStatusFilter")?.value !== "" ? 
      document.getElementById("salaryListStatusFilter").value : "";

    const params = new URLSearchParams();
    if (userId) params.set("userId", userId);
    if (paymentMonth) params.set("paymentMonth", paymentMonth);
    if (isPaid !== "") params.set("isPaid", isPaid);

    const data = await API.request(`/api/salaries?${params.toString()}`);
    salaryPaymentsList = data.salaryPayments || [];

    renderSalaryList(salaryPaymentsList);
    updateSalarySummary(salaryPaymentsList);
    populateSalaryPaymentSelect();

    showMessage("salaryListMessage", `${salaryPaymentsList.length} record(s) found`);
  } catch (error) {
    console.error("Error loading salary payments:", error);
    showMessage("salaryListMessage", "Error loading salary records", "error");
  }
}

function populateSalaryPaymentSelect() {
  const select = document.getElementById("salaryPaymentSelect");
  if (!select) return;

  const unpaidRecords = salaryPaymentsList.filter(sp => !sp.isPaid);
  
  select.innerHTML = unpaidRecords.length === 0 
    ? '<option value="">-- No unpaid salaries --</option>'
    : '<option value="">Select a salary to mark as paid</option>' +
      unpaidRecords.map(sp => {
        const displayName = sp.fullName && sp.fullName.trim() ? sp.fullName : sp.username;
        return `<option value="${sp.id}" data-amount="${sp.salaryAmount}">
          ${displayName} - ${sp.paymentMonth} (?${sp.salaryAmount.toFixed(2)})
        </option>`;
      }).join("");

  select.addEventListener("change", function() {
    if (this.value) {
      const selected = unpaidRecords.find(sp => sp.id == this.value);
      if (selected) {
        document.getElementById("salaryPaymentRecordId").value = selected.id;
        document.getElementById("salaryPaymentPaidAmount").value = selected.salaryAmount.toFixed(2);
        document.getElementById("salaryPaymentPaymentDate").valueAsDate = new Date();
      }
    }
  });
}

function renderSalaryList(records) {
  if (!salaryList) return;

  if (records.length === 0) {
    salaryList.innerHTML = '<div class="empty-state">No salary records found. Create one above.</div>';
    return;
  }

  salaryList.innerHTML = records.map(sp => {
    const statusBadge = sp.isPaid 
      ? '<span style="color: var(--accent); font-weight: 600;">? PAID</span>'
      : '<span style="color: #ff6b6b; font-weight: 600;">UNPAID</span>';

    const paymentInfo = sp.isPaid 
      ? `Paid: ?${sp.paidAmount.toFixed(2)} via ${sp.paymentMode} on ${sp.paymentDate}`
      : `Not paid yet`;

    return `
      <div class="list-item salary-item" data-id="${sp.id}">
        <div style="display: flex; justify-content: space-between; align-items: start;">
          <div>
            <strong>${sp.fullName && sp.fullName.trim() ? sp.fullName : sp.username}</strong><br />
            <span style="font-size: 0.85rem; color: var(--muted);">
              ${sp.employmentTitle || "�"} | ID: ${sp.username}
            </span><br />
            <span style="font-weight: 600; margin-top: 4px; display: inline-block;">
              ${sp.paymentMonth} � ?${sp.salaryAmount.toFixed(2)}
            </span>
          </div>
          <div style="text-align: right;">
            ${statusBadge}<br />
            <span style="font-size: 0.85rem; color: var(--muted);">
              ${paymentInfo}
            </span>
          </div>
        </div>
        ${sp.notes ? `<div style="font-size: 0.85rem; color: var(--muted); margin-top: 4px;">?? ${sp.notes}</div>` : ""}
        <div style="display: flex; gap: 8px; margin-top: 8px;">
          <button class="ghost-btn small" data-action="edit" data-id="${sp.id}">Edit</button>
          ${!sp.isPaid ? `<button class="ghost-btn small" data-action="delete" data-id="${sp.id}">Delete</button>` : ""}
        </div>
      </div>
    `;
  }).join("");

  // Attach event listeners to edit/delete buttons
  salaryList.querySelectorAll("[data-action]").forEach(btn => {
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      const action = btn.dataset.action;
      const recordId = Number(btn.dataset.id);

      if (action === "edit") {
        const record = salaryPaymentsList.find(sp => sp.id === recordId);
        if (record) {
          document.getElementById("salaryEmployeeSelect").value = record.userId;
          document.getElementById("salaryPaymentMonth").value = record.paymentMonth;
          document.getElementById("salarySalaryAmount").value = record.salaryAmount;
          document.getElementById("salaryNotes").value = record.notes || "";
          document.getElementById("salaryFormId").value = recordId;
        }
      } else if (action === "delete") {
        if (confirm("Delete this salary record?")) {
          try {
            await API.request(`/api/salaries/${recordId}`, { method: "DELETE" });
            showMessage("salaryListMessage", "Record deleted successfully");
            await loadSalaryPayments();
          } catch (error) {
            showMessage("salaryListMessage", "Error deleting record", "error");
          }
        }
      }
    });
  });
}

function updateSalarySummary(records) {
  if (!salarySummaryCards) return;

  const totalSalaries = records.reduce((sum, sp) => sum + sp.salaryAmount, 0);
  const totalPaid = records.filter(sp => sp.isPaid).reduce((sum, sp) => sum + sp.salaryAmount, 0);
  const totalPending = totalSalaries - totalPaid;
  const paidCount = records.filter(sp => sp.isPaid).length;
  const pendingCount = records.filter(sp => !sp.isPaid).length;

  salarySummaryCards.innerHTML = [
    ["Total Salary Expense", currency(totalSalaries), `${records.length} records`],
    ["Paid Salaries", currency(totalPaid), `${paidCount} employees`],
    ["Pending Payment", currency(totalPending), `${pendingCount} employees`],
  ].map(([label, value, sub]) => `
    <article class="metric-card">
      <div class="eyebrow">${label}</div>
      <h2>${value}</h2>
      <div class="helper" style="margin-top: 4px; font-size: 0.82rem;">${sub}</div>
    </article>
  `).join("");
}

async function handleSalaryFormSubmit(e) {
  e.preventDefault();

  const recordId = document.getElementById("salaryFormId").value;
  const userId = Number(document.getElementById("salaryEmployeeSelect").value);
  const paymentMonth = document.getElementById("salaryPaymentMonth").value;
  const salaryAmount = Number(document.getElementById("salarySalaryAmount").value);
  const notes = document.getElementById("salaryNotes").value.trim();

  if (!userId || !paymentMonth || !salaryAmount) {
    showMessage("salaryFormMessage", "Please fill all required fields", "error");
    return;
  }

  try {
    let response;
    if (recordId) {
      // Update existing record
      response = await API.request(`/api/salaries/${recordId}`, {
        method: "PUT",
        body: JSON.stringify({ salaryAmount, notes }),
      });
    } else {
      // Create new record
      response = await API.request("/api/salaries", {
        method: "POST",
        body: JSON.stringify({ userId, paymentMonth, salaryAmount, notes }),
      });
    }

    showMessage("salaryFormMessage", response.message || "Record saved successfully");
    salaryForm.reset();
    document.getElementById("salaryFormId").value = "";
    await loadSalaryPayments();
  } catch (error) {
    showMessage("salaryFormMessage", error.message || "Error saving record", "error");
  }
}

async function handleSalaryPaymentSubmit(e) {
  e.preventDefault();

  const recordId = Number(document.getElementById("salaryPaymentRecordId").value);
  const paidAmount = Number(document.getElementById("salaryPaymentPaidAmount").value);
  const paymentMode = document.getElementById("salaryPaymentMode").value;
  const paymentDate = document.getElementById("salaryPaymentPaymentDate").value;
  const notes = document.getElementById("salaryPaymentNotes").value.trim();

  if (!recordId || !paidAmount || !paymentMode || !paymentDate) {
    showMessage("salaryPaymentMessage", "Please fill all required fields", "error");
    return;
  }

  try {
    const response = await API.request(`/api/salaries/${recordId}/mark-paid`, {
      method: "POST",
      body: JSON.stringify({ paidAmount, paymentMode, paymentDate, notes }),
    });

    showMessage("salaryPaymentMessage", response.message || "Salary marked as paid");
    salaryPaymentForm.reset();
    await loadSalaryPayments();
  } catch (error) {
    showMessage("salaryPaymentMessage", error.message || "Error marking as paid", "error");
  }
}

// Hook into window navigation to load salary data when needed
document.addEventListener("hashchange", function() {
  const hash = window.location.hash;
  if (hash === "#window-salary-management") {
    initSalaryManagement();
  }
});


const feeForm = document.getElementById('registrationTransfer');
const feeMessage = document.getElementById('registrationFeeMessage');
const feePath = '/api/settings/registration-billing';
let feeRequest = 0;
async function loadLicenceOverview() {
  const host = document.getElementById('licenceOverview');
  if (!host) return;
  try {
    const state = await API.request('/api/settings/subscription');
    host.replaceChildren();
    if (!state || !state.managed) {
      host.textContent = 'Local installation licence details are unavailable.';
      return;
    }
    const card = document.createElement('div');
    card.style.cssText = 'padding:16px;border:1px solid #cfe3dc;border-radius:12px;background:#f7fbf9;display:grid;gap:10px';
    const planLabel = state.plan === 'forever_free' ? 'Forever Free (₹1 / registration)' : state.plan ? state.plan.toUpperCase() : 'Not issued';
    const statusLabels = {
      active: 'Active',
      grace: 'Grace period',
      read_only: state.overdue ? 'Read-only (payment overdue)' : 'Read-only (check-in required)',
      blocked: 'Blocked',
      scheduled: 'Scheduled',
      unpaired: 'Awaiting pairing',
    };
    const statusColors = {
      active: '#0c6e4e',
      grace: '#9a6006',
      read_only: '#a12b17',
      blocked: '#a12b17',
      scheduled: '#27468c',
      unpaired: '#9a6006',
    };
    const header = document.createElement('div');
    header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap';
    const title = document.createElement('strong');
    title.style.fontSize = '16px';
    title.textContent = 'Current plan: ' + planLabel;
    const badge = document.createElement('span');
    badge.textContent = statusLabels[state.status] || state.status || 'Unknown';
    badge.style.cssText = `padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:#fff;border:1px solid ${statusColors[state.status] || '#bad8cf'};color:${statusColors[state.status] || '#153b36'}`;
    header.append(title, badge);
    card.append(header);

    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px';
    const addCell = (label, value) => {
      const box = document.createElement('div');
      box.style.cssText = 'padding:10px 12px;border-radius:8px;background:#fff;border:1px solid #e1eeea';
      const k = document.createElement('div');
      k.style.cssText = 'font-size:11px;color:#58746c;font-weight:600';
      k.textContent = label;
      const v = document.createElement('div');
      v.style.cssText = 'font-size:13.5px;font-weight:700;margin-top:3px;overflow-wrap:anywhere';
      v.textContent = value;
      box.append(k, v);
      grid.append(box);
    };
    addCell('Installation ID', state.labId || '—');
    addCell('Start date', state.issuedOn || '—');
    addCell(state.plan === 'forever_free' ? 'Next online check-in' : 'Valid through', state.plan === 'forever_free' ? (state.checkBy || '—') : (state.expiresOn || '—'));
    addCell('Days remaining', state.active ? String(state.daysRemaining ?? 0) : '0');
    addCell('Online features', state.online ? 'Included' : 'Not included');
    addCell('Last checked', state.checkedAt ? new Date(state.checkedAt).toLocaleString('en-IN') : 'Not yet checked');
    card.append(grid);
    if (state.status === 'unpaired' || !state.configured) {
      const pairWrap = document.createElement('div');
      pairWrap.style.cssText = 'padding:12px 14px;border-radius:10px;background:#fff8e8;border:1px solid #f2d18b;display:grid;gap:8px';
      const note = document.createElement('p');
      note.style.cssText = 'margin:0;color:#7a4b06;font-size:13px;font-weight:600';
      if (getUser()?.role === 'superadmin') {
        note.textContent = 'This server needs a pairing code from the LabShield owner dashboard.';
        const form = document.createElement('form');
        form.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center';
        const input = document.createElement('input');
        input.type = 'text';
        input.required = true;
        input.maxLength = 48;
        input.autocomplete = 'off';
        input.placeholder = 'Enter pairing code (XXXX-XXXX-...)';
        input.style.cssText = 'flex:1 1 240px;margin:0';
        const btn = document.createElement('button');
        btn.type = 'submit';
        btn.className = 'primary-btn';
        btn.textContent = 'Pair this server';
        const msg = document.createElement('span');
        msg.style.cssText = 'font-size:12.5px;color:#7a4b06;width:100%';
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          btn.disabled = true;
          msg.textContent = 'Pairing server…';
          try {
            await API.request('/api/settings/subscription/pair', {
              method: 'POST',
              body: JSON.stringify({ code: input.value.trim() }),
            });
            input.value = '';
            await loadRegistrationFees(false, 'Server paired successfully.');
          } catch (error) {
            msg.textContent = error.message || 'Could not pair this server.';
          } finally {
            btn.disabled = false;
          }
        });
        form.append(input, btn, msg);
        pairWrap.append(note, form);
      } else {
        note.textContent = 'This server needs a pairing code. Ask your Super Admin to enter it on the Installation licence screen.';
        pairWrap.append(note);
      }
      card.append(pairWrap);
    }
    host.append(card);
  } catch (error) {
    host.textContent = 'Could not load licence details: ' + (error.message || 'Unavailable');
  }
}

async function loadRegistrationFees(refresh=false, notice='') {
  const request = ++feeRequest;
  const section = document.getElementById('registrationStatement');
  feeMessage.textContent = 'Checking licence and payments…';
  feeForm.hidden = true;
  try {
    const data = await API.request(feePath + (refresh ? '/refresh' : ''), refresh ? {method:'POST'} : {});
    if(request!==feeRequest)return;
    await loadLicenceOverview();
    if(request!==feeRequest)return;
    feeMessage.textContent = notice;
    section.replaceChildren();
    if(!data.enabled){
      section.textContent='Monthly registration charges apply only to the Forever Free plan. Fixed-term plans have no per-visit charge.';
      return;
    }
    const money = paise => '₹'+(paise/100).toFixed(2);
    const text = (tag,content) => {
      const node=document.createElement(tag);
      node.textContent=content;
      section.append(node);
    };
    const table = (titles,rows) => {
      const wrapper=document.createElement('div');
      wrapper.style.overflowX='auto';
      const grid=document.createElement('table');
      const head=grid.createTHead().insertRow();
      for(const title of titles){
        const th=document.createElement('th');
        th.textContent=title;
        head.append(th);
      }
      const body=grid.createTBody();
      for(const values of rows){
        const row=body.insertRow();
        for(const value of values)row.insertCell().textContent=value;
      }
      wrapper.append(grid);
      section.append(wrapper);
    };
    text('h3',(data.registrations+data.pending)+' registrations · ₹1 per visit');
    text('p','Last checked '+new Date(data.checkedAt).toLocaleString('en-IN')+' · '+data.pending+' local registrations awaiting sync');
    text('strong','Synced balance '+money(data.outstandingPaise)+' · Confirmed payments '+money(data.usagePaidPaise));
    if(data.dueBy)text('p',data.overdue?'Read-only access. Payment was due by '+data.dueBy:'Next payment due by '+data.dueBy);
    text('p','Each month is payable through the end of the following month. Payments cover the oldest charges first.');
    table(['Month','Lab','Online','Charge','Balance','Due by'],data.usage.map(row=>
      [row.month,row.local_count,row.online_count,money(row.charge_paise),money(row.balance),row.deadline]));
    const transfers=data.transfers || [];
    if(transfers.length){
      const reviewLabel = status => status==='pending' ? 'Pending owner confirmation' : status==='confirmed' ? 'Confirmed' : 'Rejected';
      text('h3','Recent submissions');
      table(['Payment date','Method','Reference','Paid','Status'],transfers.map(t=>
        [t.paid_on,t.method,t.reference,money(t.amount_paise),reviewLabel(t.status)]));
    }
    const remaining=data.outstandingPaise-data.pendingPaise;
    document.getElementById('registrationInstructions').textContent=data.instructions || '';
    feeForm.elements.amount.max=(remaining/100).toFixed(2);
    feeForm.elements.paidOn.max=new Date(Date.now()+330*60000).toISOString().slice(0,10);
    feeForm.hidden=!(remaining>0);
    if (remaining > 0) {
      if (!feeForm.elements.amount.value || Number(feeForm.elements.amount.value) <= 0 || Number(feeForm.elements.amount.value) * 100 > remaining) {
        feeForm.elements.amount.value = (remaining / 100).toFixed(2);
      }
      await updateRegistrationQr(Math.round(Number(feeForm.elements.amount.value) * 100));
    } else {
      const qrCard = document.getElementById('registrationQrCard');
      if (qrCard) qrCard.hidden = true;
    }
  } catch(error){feeMessage.textContent=notice+' '+error.message;}
}
let registrationQrSeq = 0;
async function updateRegistrationQr(amountPaise) {
  const card = document.getElementById('registrationQrCard');
  const img = document.getElementById('registrationQrImage');
  const amt = document.getElementById('registrationQrAmount');
  const upi = document.getElementById('registrationQrUpi');
  if (!card || !img) return;
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) { card.hidden = true; return; }
  const seq = ++registrationQrSeq;
  try {
    const qr = await API.request(`/api/settings/registration-billing/qr?amountPaise=${amountPaise}&note=${encodeURIComponent('LabShield Forever Free')}`);
    if (seq !== registrationQrSeq || !qr?.qrDataUrl) return;
    img.src = qr.qrDataUrl;
    if (amt) amt.textContent = '₹' + (qr.amount || (amountPaise / 100).toFixed(2));
    if (upi) upi.textContent = qr.upiId || 's3057620120@slc';
    card.hidden = false;
  } catch (_error) {
    if (seq === registrationQrSeq) card.hidden = true;
  }
}
feeForm?.elements?.amount?.addEventListener('input', () => {
  const value = Math.round(Number(feeForm.elements.amount.value) * 100);
  if (Number.isSafeInteger(value) && value > 0) updateRegistrationQr(value);
});
document.getElementById('refreshRegistrationFees')?.addEventListener('click',()=>loadRegistrationFees(true));
feeForm?.addEventListener('submit',async event=>{
  event.preventDefault();
  const fields=feeForm.elements;
  const button=feeForm.querySelector('button');
  button.disabled=true;
  try {
    await API.request(feePath,{method:'POST',body:JSON.stringify({
      amountPaise:Math.round(Number(fields.amount.value)*100),method:fields.method.value,
      paidOn:fields.paidOn.value,reference:fields.reference.value.trim()
    })});
    feeForm.reset();
    await loadRegistrationFees(false,'Marked as paid. The LabShield owner has been notified to confirm receipt.');
  } catch(error){feeMessage.textContent=error.message;}
  finally {button.disabled=false;}
});

(async function init() {
  try {
    document.getElementById('saveOnlineIds')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      showMessage('onlineIdsMessage', 'Saving online ID setting...');
      try {
        const result = await API.request('/api/settings/online-ids', { method: 'PUT', body: JSON.stringify({ enabled: document.getElementById('onlineIdsEnabled').checked }) });
        await refreshCloudSyncStatus();
        showMessage('onlineIdsMessage', result.synced ? (result.enabled ? 'Online IDs are enabled.' : 'Online IDs are disabled and online users have been signed out.') : 'Saved locally. Waiting for cloud synchronization; online access may not have changed yet.', !result.synced);
      } catch (error) { showMessage('onlineIdsMessage', error.message || 'Could not save the setting.', true); }
      finally { button.disabled = false; }
    });
    document.getElementById('saveCollectorDefaultFee')?.addEventListener('click', async () => {
      const value = document.getElementById('collectorDefaultFee').value.trim();
      if (value && !/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) { showMessage('collectorFeeMessage', 'Enter a valid fee with up to two decimal places.', true); return; }
      const parts = value ? value.split('.') : null;
      const paise = parts ? Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2, '0')) : null;
      try {
        await API.request('/api/settings/collector', { method: 'PUT', body: JSON.stringify({ collectionFeePaise: paise }) });
        showMessage('collectorFeeMessage', 'Default collection fee saved. Online billing is still being set up.');
      } catch (error) { showMessage('collectorFeeMessage', error.message || 'Unable to save collection fee.', true); }
    });
    if (isCatalogueWorkspaceUser()) {
      const home = getRoleHome(currentAdminUser.role, currentAdminUser);
      if (home && !home.startsWith('admin.html')) {
        const link = document.createElement('a');
        link.href = home;
        link.dataset.returnToWorkspace = 'true';
        link.textContent = 'Return to workspace';
        document.querySelector('.sidebar-nav')?.appendChild(link);
      }
    }
    renderUserModalityOptions();
    applyRoleDefaults(document.getElementById("role").value);
    setCardUser(null);
    setDefaultFinancialDateRange();
    setDefaultFinancialReportDates();
    setTestParameterRows();
    initializeSectionNavigation();

    employeeSearch?.addEventListener("input", renderUsers);
    refreshUsersBtn?.addEventListener("click", () => loadUsers().catch(console.error));
    businessSettingsForm?.addEventListener("submit", saveBusinessSettings);
    reportDoctorSignatureForm?.addEventListener("submit", saveReportDoctorSignature);
    addReportDoctorBtn?.addEventListener("click", () => addReportDoctor().catch(console.error));
    reportDoctorsList?.addEventListener("click", event => {
      const edit = event.target.closest("[data-edit-report-doctor]");
      const remove = event.target.closest("[data-remove-report-doctor]");
      if (edit) editReportDoctor(Number(edit.dataset.editReportDoctor)).catch(console.error);
      if (remove) removeAdditionalReportDoctor(Number(remove.dataset.removeReportDoctor)).catch(console.error);
    });
    [reportDoctorNameInput, reportDoctorQualificationInput, reportDoctorRegistrationNoInput].forEach(input => {
      input?.addEventListener("input", () => { captureActiveReportDoctor(); renderReportDoctorsList(); });
    });
    businessLogoFileInput?.addEventListener("change", () => selectBusinessLogoFile().catch(console.error));
    letterheadFileInput?.addEventListener("change", () => selectLetterheadFile().catch(console.error));
    reportDoctorSignatureFileInput?.addEventListener("change", () => selectReportDoctorSignatureFile().catch(console.error));
    reportDoctorSignatureControls().forEach((control) => {
      control.addEventListener("input", applyReportDoctorSignatureAdjustments);
    });
    reportHeaderSpaceInput?.addEventListener("input", updateReportLayoutPreview);
    reportFooterSpaceInput?.addEventListener("input", updateReportLayoutPreview);
    previewLetterheadBtn?.addEventListener("click", openLetterheadPreview);
    removeBusinessLogoBtn?.addEventListener("click", removeBusinessLogo);
    removeLetterheadBtn?.addEventListener("click", removeLetterhead);
    removeReportDoctorSignatureBtn?.addEventListener("click", removeReportDoctorSignature);
    resetReportDoctorSignatureAdjustmentsBtn?.addEventListener("click", () => {
      resetReportDoctorSignatureAdjustments({ markPending: true });
      captureActiveReportDoctor();
      renderReportDoctorsList();
    });
    closeLetterheadPreviewBtn?.addEventListener("click", () => letterheadPreviewDialog?.close());

    const loadAccountsLogBtn = document.getElementById("loadAccountsLogBtn");
    if (loadAccountsLogBtn) {
      loadAccountsLogBtn.addEventListener("click", async () => {
        try {
          await loadDailyAccountsLog();
        } catch (error) {
          showMessage("accountsLogMessage", error.message, true);
        }
      });
    }

    if (patientDataDateFrom && !patientDataDateFrom.value) {
      const todayStr = new Date().toISOString().split("T")[0];
      patientDataDateFrom.value = todayStr;
      patientDataDateTo.value = todayStr;
    }

    downloadPatientDataCsvBtn?.addEventListener("click", async () => {
      const from = patientDataDateFrom.value;
      const to = patientDataDateTo.value;
      const token = localStorage.getItem("labToken");
      const url = `/api/dashboard/patient-data-csv?dateFrom=${from}&dateTo=${to}`;

      try {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (!response.ok) {
          const data = await response.json();
          throw new Error(data.message || "Unable to download patient data");
        }

        const blob = await response.blob();
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `patient-data-${from}-to-${to}.csv`;
        link.click();
        URL.revokeObjectURL(link.href);
        showMessage("patientDataMessage", "Download complete");
      } catch (error) {
        showMessage("patientDataMessage", error.message, true);
      }
    });

    const loadDueReportAuditBtn = document.getElementById("loadDueReportAuditBtn");
    if (loadDueReportAuditBtn) {
      loadDueReportAuditBtn.addEventListener("click", async () => {
        try {
          await loadDueReportsAudit();
        } catch (error) {
          showMessage("auditDueReportMessage", error.message, true);
        }
      });
    }

    const searchExpenseReportBtn = document.getElementById("searchExpenseReportBtn");
    if (searchExpenseReportBtn) {
      searchExpenseReportBtn.addEventListener("click", async () => {
        try {
          await loadExpenseReport();
        } catch (error) {
          showMessage("expenseReportMessage", error.message, true);
        }
      });
    }

  } catch (error) {
    console.error("Admin initialization failed:", error);
  }
})();
