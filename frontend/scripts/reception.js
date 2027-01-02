protectPage([
  "admin", "manager", "receptionist", "blood_sample_technician", "usg_technician", "mri_technician", "ct_technician",
  "xray_technician", "ncv_technician", "pft_technician", "cardiology_technician", "uroflowmetry_technician",
  "eeg_technician", "endoscopy_technician", "diagnostic_technician", "na",
]);

const requestedWorkspace = new URLSearchParams(window.location.search).get("workspace");
const embeddedSection = ["patient-management", "new-visit", "results-entry", "reports", "billing", "due-collection", "price-inquiry"].includes(requestedWorkspace)
  && ["admin", "superadmin", "manager"].includes(getUser()?.role) ? "#" + requestedWorkspace : null;
if (embeddedSection) document.documentElement.classList.add("patient-management-embed");

const receptionWorkspacePermissions = [
  "manage_patients",
  "edit_patient_entries",
  "manage_billing",
  "collect_due_payments",
  "manage_tests",
  "enter_blood_results",
  "view_reports",
  "print_reports",
  "download_reports",
  "share_whatsapp_pdf",
  "assign_collection_cases",
];
const receptionAccessPending = getUser()?.role === "na"
  && !receptionWorkspacePermissions.some((permission) => hasPermission(permission))
  && !hasAccessControl("edit_patient_details");
if (receptionAccessPending) {
  document.documentElement.style.visibility = "hidden";
  refreshSessionUser()
    .then(({ user, changed }) => {
      if (changed) return;
      if (user?.accessControls?.edit_patient_details) window.location.reload();
      else window.location.href = "login.html";
    })
    .catch(() => { window.location.href = "login.html"; });
}

const associateSelect = document.getElementById("associateSelectNew");
const editAssociateSelect = document.getElementById("editAssociateSelect");
let selectedDoctor = null;
let selectedTests = [];
let associates = [];
let testSearchRequestId = 0;
let editTestSearchRequestId = 0;

const doctorSearch = document.getElementById("doctorSearch");
const doctorResults = document.getElementById("doctorResults");
const selectedDoctorView = document.getElementById("selectedDoctor");
const testSearch = document.getElementById("testSearch");
const testResults = document.getElementById("testResults");
const selectedTestsView = document.getElementById("selectedTests");
const collectionFeeInput = document.getElementById("collectionFee");
const recentVisits = document.getElementById("recentVisits");
const billingSearchInput = document.getElementById("billingSearchInput");
const billingDateFrom = document.getElementById("billingDateFrom");
const billingDateTo = document.getElementById("billingDateTo");
const billingVisits = document.getElementById("billingVisits");
const generatedBillActions = document.getElementById("generatedBillActions");
const generatedBillNumber = document.getElementById("generatedBillNumber");
const selectedAssociateView = document.getElementById("selectedAssociate");
const sampleSourceInput = document.getElementById("sampleSource");
let latestGeneratedVisitId = null;

const navLinks = Array.from(document.querySelectorAll(".sidebar-nav a"));
const patientSearch = document.getElementById("patientSearch");
const patientNameInput = document.getElementById("patientName");
const patientNameResults = document.getElementById("patientNameResults");
const newPatientBillingHistoryCard = document.getElementById("newPatientBillingHistoryCard");
const newPatientBillingHistory = document.getElementById("newPatientBillingHistory");
let newPatientHistoryTimer = null;
let newPatientHistoryDismissed = false;
let recentVisitsUsesTodayFilter = true;
let recentVisitsBusinessDate = "";
let recentVisitsBusinessDayWatcher = null;

async function loadAssociates() {
  console.log("TOP LEVEL loadAssociates called");
  if (associateSelect) associateSelect.innerHTML = '<option value="">Loading Associates...</option>';
  try {
    const data = await API.request("/api/associates");
    if (data && Array.isArray(data.associates)) {
      associates = data.associates.filter(a => a.active);
      const optionsHtml = `<option value="">-- Choose Associate --</option>` + 
        associates.map(a => `<option value="${a.id}">${a.name} (${a.associate_code})</option>`).join("");
      if (associateSelect) associateSelect.innerHTML = optionsHtml;
      if (editAssociateSelect) editAssociateSelect.innerHTML = optionsHtml;
      console.log("TOP LEVEL associates loaded:", associates.length);
      renderSelectedAssociate();
    }
  } catch (e) {
    console.error("TOP LEVEL load failed", e);
  }
}
loadAssociates();
const patientPhoneInput = document.getElementById("patientPhone");
const patientAgeInput = document.getElementById("patientAge");
const patientGenderInput = document.getElementById("patientGender");
const patientSearchResults = document.getElementById("patientSearchResults");
const patientEditForm = document.getElementById("patientEditForm");
const editPatientName = document.getElementById("editPatientName");
const registrationTimeInput = document.getElementById("registrationTime");
const editPatientDate = document.getElementById("editPatientDate");
const editPatientPhone = document.getElementById("editPatientPhone");
const editPatientAge = document.getElementById("editPatientAge");
const editPatientGender = document.getElementById("editPatientGender");
const patientEditMessage = document.getElementById("patientEditMessage");
const deleteSelectedPatientBtn = document.getElementById("deleteSelectedPatientBtn");
const editTestSearch = document.getElementById("editTestSearch");
const editTestResults = document.getElementById("editTestResults");
const editSelectedTestsView = document.getElementById("editSelectedTests");
let selectedPatient = null;
let patientEditRequest = 0;
let editSelectedTests = [];
let editSelectedDoctor = null;
let originalVisitDoctorId = null;
let editSelectedAssociateObj = null;

const editDoctorSearch = document.getElementById("editDoctorSearch");
const editDoctorResults = document.getElementById("editDoctorResults");
const editSampleSourceInput = document.getElementById("editSampleSourceInput");
const editAssociateSelection = document.getElementById("editAssociateSelection");
const editSelectedAssociateEl = document.getElementById("editSelectedAssociate");
let doctorSearchRequestId = 0;
let editDoctorSearchRequestId = 0;



function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

function renderDoctorSuggestions(container, doctors, onSelect) {
  if (!doctors.length) {
    container.innerHTML = `<div class="autocomplete-empty">No matching doctor in database.</div>`;
    return;
  }

  container.innerHTML = doctors
    .map(
      (doctor) => `
        <button class="result-btn" data-doctor-id="${doctor.id}" type="button">
          <strong>${escapeHtml(doctor.name)}</strong><br />
          <span>${escapeHtml(doctor.specialization || "General")} - ${escapeHtml(doctor.phone || "No phone")}</span>
        </button>
      `
    )
    .join("");

  container.querySelectorAll("[data-doctor-id]").forEach((button) => {
    button.addEventListener("click", () => {
      const doctor = doctors.find((item) => item.id === Number(button.dataset.doctorId));
      if (doctor) {
        onSelect(doctor);
        container.innerHTML = "";
      }
    });
  });
}

function getSelectedAssociate() {
  return associates.find((associate) => associate.id === Number(associateSelect.value)) || null;
}

function selectedTestSubtotal(tests) {
  return tests.reduce((sum, test) => sum + Math.round(Number(test.visitPrice ?? test.price) * 100), 0) / 100;
}

function registrationTestPayload(test) {
  return {
    id: test.id,
    isOutside: !!test.isOutside,
    externalLabName: test.externalLabName || null,
    isCustom: !!test.isCustom,
    customName: test.isCustom ? test.name : null,
    customPrice: test.isCustom ? test.price : null,
    ...(test.visitPrice != null && Number(test.visitPrice) !== Number(test.price)
      ? { visitPrice: Number(test.visitPrice) } : {}),
  };
}

function selectRegistrationTest(test, selection, existing = []) {
  const items = test.bundle_components?.length ? test.bundle_components : [test];
  for (const item of items) {
    if (selection.some(t => t.id === item.id) || existing.some(t => t.test_id === item.id)) continue;
    selection.push({ ...item, profileName: item === test ? "" : test.name, isOutside: false, externalLabName: "" });
  }
}

function testPriceRow(test, index, editable = true) {
  const price = Number(test.price);
  return `<div class="test-price-summary">
      <strong>${escapeHtml(test.name)}</strong>
      <span>${escapeHtml(test.profileName || test.code || "CUSTOM")} · ${test.visit_test_id ? "Saved" : "Catalogue"} ${currency(price)}</span>
    </div>
    ${editable ? `<label class="visit-test-price">
      <span>Bill price (₹)</span>
      <input type="number" inputmode="decimal" min="0" max="1000000" step="0.01" required
        tabindex="-1" data-visit-price="${index}" aria-label="Bill price for ${escapeHtml(test.name)}"
        title="For this bill only. The catalogue price stays unchanged."
        value="${escapeHtml(String(test.visitPrice ?? price))}" />
    </label>` : ""}`;
}

function bindVisitPrices(container, tests, recalculate) {
  container.querySelectorAll("[data-visit-price]").forEach(input => {
    const test = tests[Number(input.dataset.visitPrice)];
    input.addEventListener("focus", () => input.select());
    const syncPrice = () => {
      test.visitPrice = input.value;
      recalculate();
    };
    input.addEventListener("input", syncPrice);
    input.addEventListener("change", syncPrice);
    input.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== "Tab") return;
      event.preventDefault();
      if (!input.reportValidity()) return;
      const edit = container !== selectedTestsView;
      const next = event.key === "Enter" ? (edit ? "editDiscount" : "discount") : (edit ? "editTestSearch" : "testSearch");
      const target = document.getElementById(next);
      if (next === "editDiscount" && target.disabled) document.getElementById("savePatientEditBtn").focus();
      else target.focus();
    });
  });
}

function updateTotals() {
  const testCharges = selectedTestSubtotal(selectedTests);
  const subtotal = testCharges + (collectionFeeInput.validity.valid ? Number(collectionFeeInput.value) : 0);
  const discount = Number(document.getElementById("discount").value || 0);
  const paid = Number(document.getElementById("amountPaid").value || 0);
  const total = Math.max(0, subtotal - discount);
  const due = Math.max(0, total - paid);

  document.getElementById("testCharges").textContent = currency(testCharges);
  document.getElementById("subtotal").textContent = currency(subtotal);
  document.getElementById("total").textContent = currency(total);
  document.getElementById("due").textContent = currency(due);
}

function renderGeneratedBillActions() {
  const hasGeneratedBill = Boolean(latestGeneratedVisitId);
  generatedBillActions.hidden = !hasGeneratedBill;
  generatedBillNumber.textContent = hasGeneratedBill ? `Last bill: ${generatedBillNumber.dataset.billNo || ""}` : "";
}

function renderSelectedDoctor() {
  if (!selectedDoctor) {
    selectedDoctorView.className = "selection-card empty";
    selectedDoctorView.textContent = "No doctor selected";
    return;
  }

  selectedDoctorView.className = "selection-card";
  selectedDoctorView.innerHTML = `
    <div style="flex-grow: 1;">
      <strong>${escapeHtml(selectedDoctor.name)}</strong><br />
      <span>${escapeHtml(selectedDoctor.specialization || "General")} - ${escapeHtml(selectedDoctor.phone || "No phone")}</span>
    </div>
    <button class="ghost-btn" id="clearDoctorBtn" type="button" style="color: var(--danger); padding: 4px 8px;">✕ Clear</button>
  `;

  document.getElementById("clearDoctorBtn").addEventListener("click", () => {
    selectedDoctor = null;
    doctorSearch.value = "";
    renderSelectedDoctor();
  });
}

function renderSelectedAssociate() {
  const sampleSource = sampleSourceInput.value;
  const associate = getSelectedAssociate();
  selectedAssociateView.className = "selection-card";

  if (sampleSource === "lab") {
    selectedAssociateView.textContent = "Sample marked as direct at lab.";
    associateSelect.disabled = true;
    associateSelect.value = "";
    return;
  }

  associateSelect.disabled = false;
  selectedAssociateView.innerHTML = associate
    ? `<strong>${associate.name}</strong><br /><span>${associate.associate_code} • ${associate.associate_type} • ${associate.phone || "No phone"}</span>`
    : "Select the collector or associate who provided this sample.";
}

function renderSelectedTests() {
  if (!selectedTests.length) {
    selectedTestsView.innerHTML = `<div class="empty-state">No tests selected yet.</div>`;
    updateTotals();
    return;
  }

  selectedTestsView.innerHTML = selectedTests
    .map(
      (test, index) => {
        const uniqueId = test.id || test.tempId;
        return `
          <div class="test-chip" style="display: block;">
            <div class="test-price-row">
              ${testPriceRow(test, index)}
              <button class="danger-btn" data-remove-test="${uniqueId}" type="button" title="Remove" style="padding: 6px 12px; font-size: 0.85rem;">Remove</button>
            </div>
            <div style="display: flex; align-items: center; gap: 12px; border-top: 1px dashed var(--line); padding-top: 8px; margin-top: 8px;">
              <label style="display: flex; align-items: center; gap: 6px; font-size: 0.85rem; cursor: pointer;">
                <input type="checkbox" data-outside-test="${uniqueId}" ${test.isOutside ? "checked" : ""} />
                <span>Outside Report</span>
              </label>
              <input 
                type="text" 
                placeholder="External Lab (e.g. Serum)" 
                data-lab-name="${uniqueId}" 
                value="${test.externalLabName || ""}" 
                style="flex-grow: 1; padding: 4px 8px; font-size: 0.8rem; border: 1px solid var(--line); border-radius: 4px; ${test.isOutside ? "" : "display: none;"}" 
              />
            </div>
          </div>
        `;
      }
    )
    .join("");

  bindVisitPrices(selectedTestsView, selectedTests, updateTotals);
  selectedTestsView.querySelectorAll("[data-outside-test]").forEach((checkbox) => {
    checkbox.addEventListener("change", (e) => {
      const uniqueId = checkbox.dataset.outsideTest;
      const test = selectedTests.find(t => (t.id || t.tempId).toString() === uniqueId);
      if (test) {
        test.isOutside = e.target.checked;
        if (test.isOutside && !test.externalLabName) {
          test.externalLabName = "Serum";
        }
        renderSelectedTests();
      }
    });
  });

  selectedTestsView.querySelectorAll("[data-lab-name]").forEach((input) => {
    input.addEventListener("input", (e) => {
      const uniqueId = input.dataset.labName;
      const test = selectedTests.find(t => (t.id || t.tempId).toString() === uniqueId);
      if (test) {
        test.externalLabName = e.target.value;
      }
    });
  });

  selectedTestsView.querySelectorAll("[data-remove-test]").forEach((button) => {
    button.addEventListener("click", () => {
      const uniqueId = button.dataset.removeTest;
      selectedTests = selectedTests.filter((test) => (test.id || test.tempId).toString() !== uniqueId);
      renderSelectedTests();
    });
  });


  updateTotals();
}

function renderEditSelectedDoctor() {
  const container = document.getElementById("editSelectedDoctor");
  if (!editSelectedDoctor) {
    container.textContent = editDoctorSearch.value.trim() ? "Select a match or save the entered name." : "Self";
    container.className = "selection-card empty";
    return;
  }

  container.className = "selection-card";
  container.innerHTML = `
    <strong>${escapeHtml(editSelectedDoctor.name)}</strong><br />
    <span>${escapeHtml(editSelectedDoctor.specialization || "General")} - ${escapeHtml(editSelectedDoctor.phone || "No phone")}</span>
    <button type="button" class="remove-btn" data-remove-edit-doctor>Remove</button>
  `;

  container.querySelector("[data-remove-edit-doctor]").addEventListener("click", () => {
    editDoctorSearchRequestId += 1;
    editDoctorSearch.value = "";
    editDoctorResults.innerHTML = "";
    editSelectedDoctor = null;
    renderEditSelectedDoctor();
    updateEditTotals();
  });
}

function visitDoctorChange() {
  const name = editDoctorSearch.value.trim();
  if (!editSelectedDoctor && name && name.toLowerCase() !== "self") return { referringDoctorName: name };
  const doctorId = editSelectedDoctor?.id ?? null;
  return doctorId === originalVisitDoctorId ? {} : { doctorId };
}

async function searchEditDoctors(query) {
  const searchText = query.trim();

  if (editSelectedDoctor && editSelectedDoctor.name !== searchText) {
    editSelectedDoctor = null;
  }
  renderEditSelectedDoctor();
  updateEditTotals();

  if (!searchText) {
    editDoctorSearchRequestId += 1;
    editDoctorResults.innerHTML = "";
    return;
  }

  const requestId = ++editDoctorSearchRequestId;

  try {
    const data = await API.request(`/api/doctors/search?q=${encodeURIComponent(searchText)}`);
    if (requestId !== editDoctorSearchRequestId) return;

    renderDoctorSuggestions(editDoctorResults, data.doctors || [], (doctor) => {
      editSelectedDoctor = doctor;
      renderEditSelectedDoctor();
      editDoctorSearch.value = doctor.name;
      updateEditTotals();
    });
  } catch (error) {
    console.error("Error searching doctors:", error);
    if (requestId === editDoctorSearchRequestId) {
      editDoctorResults.innerHTML = `<div class="autocomplete-empty">Unable to search doctors.</div>`;
    }
  }
}

function renderEditSelectedAssociate() {
  if (editSampleSourceInput.value === "lab") {
    editAssociateSelection.hidden = true;
    editSelectedAssociateEl.hidden = true;
    editSelectedAssociateObj = null;
    return;
  }

  editAssociateSelection.hidden = false;
  editSelectedAssociateEl.hidden = false;

  if (!editSelectedAssociateObj) {
    editSelectedAssociateEl.innerHTML = "No associate selected";
    editSelectedAssociateEl.className = "selection-card empty";
    return;
  }

  editSelectedAssociateEl.className = "selection-card";
  editSelectedAssociateEl.innerHTML = `
    <strong>${editSelectedAssociateObj.name}</strong><br />
    <span>${editSelectedAssociateObj.associate_code} • ${editSelectedAssociateObj.associate_type}</span>
  `;
}

function getEditSelectedAssociate() {
  return editSelectedAssociateObj;
}

function renderEditSelectedTests() {
  if (!editSelectedTests.length) {
    editSelectedTestsView.innerHTML = `<div class="empty-state">No new tests selected yet.</div>`;
    updateEditTotals();
    return;
  }

  editSelectedTestsView.innerHTML = editSelectedTests
    .map(
      (test, index) => {
        const uniqueId = test.id || test.tempId;
        return `
          <div class="test-chip" style="display: block;">
            <div class="test-price-row">
              ${testPriceRow(test, index, canEditPatientVisitEntries())}
              <button class="danger-btn" data-remove-edit-test="${uniqueId}" type="button" title="Remove" style="padding: 6px 12px; font-size: 0.85rem;">Remove</button>
            </div>
            <div style="display: flex; align-items: center; gap: 12px; border-top: 1px dashed var(--line); padding-top: 8px; margin-top: 8px;">
              <label style="display: flex; align-items: center; gap: 6px; font-size: 0.85rem; cursor: pointer;">
                <input type="checkbox" data-edit-outside-test="${uniqueId}" ${test.isOutside ? "checked" : ""} />
                <span>Outside Report</span>
              </label>
              <input 
                type="text" 
                placeholder="External Lab" 
                data-edit-lab-name="${uniqueId}" 
                value="${test.externalLabName || ""}" 
                style="flex-grow: 1; padding: 4px 8px; font-size: 0.8rem; border: 1px solid var(--line); border-radius: 4px; ${test.isOutside ? "" : "display: none;"}" 
              />
            </div>
          </div>
        `;
      }
    )
    .join("");

  bindVisitPrices(editSelectedTestsView, editSelectedTests, updateEditTotals);
  editSelectedTestsView.querySelectorAll("[data-edit-outside-test]").forEach((checkbox) => {
    checkbox.addEventListener("change", (e) => {
      const uniqueId = checkbox.dataset.editOutsideTest;
      const test = editSelectedTests.find(t => (t.id || t.tempId).toString() === uniqueId);
      if (test) {
        test.isOutside = e.target.checked;
        if (test.isOutside && !test.externalLabName) {
          test.externalLabName = "Serum";
        }
        renderEditSelectedTests();
      }
    });
  });

  editSelectedTestsView.querySelectorAll("[data-edit-lab-name]").forEach((input) => {
    input.addEventListener("input", (e) => {
      const uniqueId = input.dataset.editLabName;
      const test = editSelectedTests.find(t => (t.id || t.tempId).toString() === uniqueId);
      if (test) {
        test.externalLabName = e.target.value;
      }
    });
  });

  editSelectedTestsView.querySelectorAll("[data-remove-edit-test]").forEach((button) => {
    button.addEventListener("click", () => {
      const uniqueId = button.dataset.removeEditTest;
      editSelectedTests = editSelectedTests.filter((test) => (test.id || test.tempId).toString() !== uniqueId);
      renderEditSelectedTests();
    });
  });

  updateEditTotals();
}

let activeEditVisitId = null;
let existingVisitTestsList = [];
const editCollectionFeeInput = document.getElementById("editCollectionFee");
let originalCollectionFee = 0;
let originalVisitTotal = null;
let originalVisitPayload = null;

function pendingRemovalIds() {
  return existingVisitTestsList.filter(test => test.pendingRemoval).map(test => test.visit_test_id);
}

function needsReplacement() {
  return existingVisitTestsList.length > 0 && existingVisitTestsList.every(test => test.pendingRemoval)
    && !editSelectedTests.length;
}

function renderExistingVisitTests() {
  const tests = existingVisitTestsList;
  const container = document.getElementById("existingVisitTests");
  if (!container) return;

  if (!tests.length) {
    container.innerHTML = `<div class="empty-state">No tests on this visit yet.</div>`;
    return;
  }

  const canReprice = canEditVisitPrices();
  document.getElementById("currentTestsHint").textContent = canReprice
    ? "Change a price for this bill only, or remove a test." : "Remove a test if the patient wants to change it";
  container.innerHTML = tests.map((t, index) => t.pendingRemoval ? `
    <div class="test-chip">
      <span><strong>${escapeHtml(t.name)}</strong> · Will be removed on update</span>
      <button type="button" data-undo-removal="${t.visit_test_id}">Undo</button>
    </div>
  ` : `
    <div class="test-chip" data-existing-vt="${t.visit_test_id}">
      <div class="test-price-row" style="flex: 1">
        ${testPriceRow(t, index, canReprice)}
        ${t.is_outside ? `<div style="font-size: 0.78rem; color: var(--danger); font-weight: 600; margin-top: 2px;">Outside: ${escapeHtml(t.external_lab_name || "Yes")}</div>` : ""}
      </div>
      ${t.result_entered_at || t.finalized_at || t.scan_done || ["completed", "reported"].includes(t.status)
        ? '<span class="helper">Saved results or scan. Removal locked.</span>'
        : `<button class="danger-btn" data-remove-existing-test="${t.visit_test_id}" type="button">Remove</button>`}
    </div>
  `).join("");

  bindVisitPrices(container, tests, updateEditTotals);
  container.querySelectorAll("[data-remove-existing-test], [data-undo-removal]").forEach(btn => {
    btn.addEventListener("click", () => {
      if (patientEditForm.dataset.saving) return;
      const lineId = Number(btn.dataset.removeExistingTest || btn.dataset.undoRemoval);
      const line = tests.find(t => t.visit_test_id === lineId);
      line.pendingRemoval = !line.pendingRemoval;
      renderExistingVisitTests();
      updateEditTotals();
      if (needsReplacement()) editTestSearch.focus();
    });
  });
}

function canUseLegacyPatientVisitEditor() {
  return hasPermission("manage_patients")
    && !["blood_sample_technician", "usg_technician", "mri_technician", "ct_technician", "diagnostic_technician"].includes(getUser()?.role);
}

function canEditPatientVisitEntries() {
  return hasPermission("edit_patient_entries") || canUseLegacyPatientVisitEditor();
}

function syncRegistrationDateAccess() {
  const allowed = hasPermission("backdate_registration");
  registrationTimeInput.disabled = !allowed;
  document.getElementById("automaticRegistrationTime").hidden = allowed;
  if (!allowed || !registrationTimeInput.value) registrationTimeInput.value = getLocalDatetime();
  const canEditVisit = hasPermission("edit_patient_entries")
    || (hasPermission("manage_patients") && !getUser()?.role?.endsWith("_technician"));
  editPatientDate.disabled = !allowed || !activeEditVisitId || !canEditVisit;
  if (editPatientDate.disabled && activeEditVisitId) {
    editPatientDate.value = editPatientDate.dataset.originalValue;
  }
}

document.addEventListener("labshield:session-updated", syncRegistrationDateAccess);

function canEditVisitPrices() {
  return hasPermission("edit_patient_entries") || (canUseLegacyPatientVisitEditor() && hasPermission("manage_billing"));
}

function markSelectedVisit() {
  patientEditForm.querySelectorAll("[data-edit-history-visit]").forEach(button => {
    const selected = Number(button.dataset.editHistoryVisit) === activeEditVisitId;
    button.disabled = selected;
    button.textContent = selected ? "Selected visit" : "Edit visit";
  });
}

function renderPatientHistory(visits, container = document.getElementById("patientVisitHistory")) {
  if (!container) return;

  if (!visits.length) {
    container.innerHTML = `<div class="empty-state">No previous visits found.</div>`;
    return;
  }

  const canManageBilling = hasPermission("manage_billing");
  const canChooseVisit = container.id === "patientVisitHistory" && visits.length > 1 && canEditPatientVisitEntries();
  container.innerHTML = visits.map(v => `
    <div class="result-card stack compact" style="background: rgba(255,255,255,0.4); border: 1px solid var(--line);">
      <div style="display: flex; justify-content: space-between; align-items: center;">
        <strong style="color: var(--primary);">${escapeHtml(v.bill_no)}</strong>
        <span style="font-size: 0.85rem; color: var(--muted);">${formatDate(v.created_at)}</span>
      </div>
      <div style="font-size: 0.9rem;">
        Tests: <span style="font-weight: 500;">${escapeHtml(v.tests || "No tests")}</span>
      </div>
      <div style="font-size: 0.8rem; color: var(--muted); display: flex; justify-content: space-between;">
        <span>Ref: ${escapeHtml(v.doctor_name || "Self")}</span>
        <span>Total: ${currency(v.total)} &bull; Status: <strong style="text-transform: uppercase;">${escapeHtml(v.status)}</strong></span>
      </div>
      ${canChooseVisit ? `<button type="button" class="secondary-btn" data-edit-history-visit="${v.id}">Edit visit</button>` : ""}
      ${canManageBilling ? `<div class="actions-row">
        <button class="secondary-btn" data-bill-preview="${v.id}" type="button">View Bill</button>
        <button class="ghost-btn" data-bill-print="${v.id}" type="button">Print Bill</button>
        <button class="ghost-btn" data-download-bill="${v.id}" type="button">Download PDF</button>
        <button class="ghost-btn" data-share-bill="${v.id}" type="button">Share on WhatsApp</button>
        <button class="ghost-btn" data-share-bill-pdf="${v.id}" type="button">WhatsApp Bill PDF</button>
      </div>` : ""}
    </div>
  `).join("");

  if (canChooseVisit) {
    markSelectedVisit();
    container.querySelectorAll("[data-edit-history-visit]").forEach(button => {
      button.addEventListener("click", () => {
        if (!selectedPatient || patientEditForm.dataset.saving) return;
        const unsaved = originalVisitPayload && (editPatientDate.value !== editPatientDate.dataset.originalValue
          || Object.keys(visitDoctorChange()).length
          || JSON.stringify(visitEditPayload(editSelectedDoctor?.id || null)) !== originalVisitPayload);
        if (unsaved && !confirm("Discard unsaved changes and open the other visit?")) return;
        selectPatientForEdit(selectedPatient, Number(button.dataset.editHistoryVisit));
        patientEditForm.scrollIntoView({ block: "start" });
      });
    });
  }
  if (!canManageBilling) return;
  container.querySelectorAll("[data-bill-preview]").forEach((button) => {
    button.addEventListener("click", () => openHtmlBill(button.dataset.billPreview, false));
  });
  container.querySelectorAll("[data-bill-print]").forEach((button) => {
    button.addEventListener("click", () => openHtmlBill(button.dataset.billPrint, true));
  });
  container.querySelectorAll("[data-share-bill]").forEach((button) => {
    button.addEventListener("click", () => shareBillViaWhatsApp(button.dataset.shareBill));
  });
  container.querySelectorAll("[data-share-bill-pdf]").forEach((button) => {
    button.addEventListener("click", async () => {
      const visit = visits.find((item) => Number(item.id) === Number(button.dataset.shareBillPdf));
      if (!visit) return;
      const originalText = button.textContent;
      button.disabled = true;
      button.textContent = "Preparing PDF...";
      try {
        await shareBillPdfViaWhatsApp(visit.id, visit.bill_no);
      } finally {
        button.disabled = false;
        button.textContent = originalText;
      }
    });
  });
  container.querySelectorAll("[data-download-bill]").forEach((button) => {
    button.addEventListener("click", async () => {
      const visit = visits.find((item) => Number(item.id) === Number(button.dataset.downloadBill));
      if (!visit) return;
      const originalText = button.textContent;
      button.disabled = true;
      button.textContent = "Preparing PDF...";
      try {
        await downloadBillPdf(visit.id, visit.bill_no);
      } catch (error) {
        alert(error.message || "Unable to download the bill PDF.");
      } finally {
        button.disabled = false;
        button.textContent = originalText;
      }
    });
  });
}

function changedVisitPrices() {
  return existingVisitTestsList
    .filter(t => !t.pendingRemoval && t.visitPrice != null && Number(t.visitPrice) !== Number(t.price))
    .map(t => ({ visitTestId: t.visit_test_id, visitPrice: Number(t.visitPrice) }));
}

function changedCollectionFee() {
  const fee = Number(editCollectionFeeInput.value || 0);
  return !editCollectionFeeInput.disabled && fee !== originalCollectionFee ? fee : undefined;
}

function updateEditTotals() {
  const existingSubtotal = selectedTestSubtotal(existingVisitTestsList.filter(t => !t.pendingRemoval));
  const newSubtotal = selectedTestSubtotal(editSelectedTests);
  const testCharges = existingSubtotal + newSubtotal;
  const subtotal = testCharges + (editCollectionFeeInput.validity.valid ? Number(editCollectionFeeInput.value) : 0);
  const discount = Number(document.getElementById("editDiscount").value || 0);
  const paid = Number(document.getElementById("editAmountPaid").value || 0);
  const total = Math.max(0, subtotal - discount);
  const due = total - paid;

  document.getElementById("editTestCharges").textContent = currency(testCharges);
  document.getElementById("editSubtotal").textContent = currency(subtotal);
  document.getElementById("editTotal").textContent = currency(total);
  document.getElementById("editDue").textContent = due < 0
    ? `Overpaid ${currency(Math.abs(due))}`
    : currency(due);

  const notice = document.getElementById("visitEditNotice");
  const changed = pendingRemovalIds().length || changedVisitPrices().length || editSelectedTests.length || Object.keys(visitDoctorChange()).length;
  notice.hidden = !changed;
  notice.textContent = needsReplacement() ? "Add a replacement test below before saving, or choose Undo."
    : due < -0.005 ? `Overpaid by ${currency(-due)}. The recorded payment stays on this bill. Review the difference with billing staff.`
    : "Choose Update to save these changes for this visit only.";

  const banner = document.getElementById("editBillChangedBanner");
  if (banner && originalVisitTotal !== null) {
    banner.hidden = !hasPermission("manage_billing") || !canEditPatientVisitEntries()
      || (Math.round(total * 100) === Math.round(originalVisitTotal * 100) && changedCollectionFee() === undefined
          && (editPatientDate.disabled || editPatientDate.value === editPatientDate.dataset.originalValue)
          && !changed);
  }
}

editCollectionFeeInput.addEventListener("input", updateEditTotals);
editPatientDate.addEventListener("input", updateEditTotals);
document.getElementById("editDiscount").addEventListener("input", updateEditTotals);
document.getElementById("editAmountPaid").addEventListener("input", updateEditTotals);

// loadAssociates moved to top level

async function searchDoctors(term) {
  const searchText = term.trim();

  if (selectedDoctor && selectedDoctor.name !== searchText) {
    selectedDoctor = null;
    renderSelectedDoctor();
  }

  if (!searchText) {
    doctorSearchRequestId += 1;
    doctorResults.innerHTML = "";
    return;
  }

  const requestId = ++doctorSearchRequestId;

  try {
    const data = await API.request(`/api/doctors/search?q=${encodeURIComponent(searchText)}`);
    if (requestId !== doctorSearchRequestId) return;

    renderDoctorSuggestions(doctorResults, data.doctors || [], (doctor) => {
      selectedDoctor = doctor;
      doctorSearch.value = doctor.name;
      renderSelectedDoctor();
    });
  } catch (error) {
    console.error("Error searching doctors:", error);
    if (requestId === doctorSearchRequestId) {
      doctorResults.innerHTML = `<div class="autocomplete-empty">Unable to search doctors.</div>`;
    }
  }
}

function normaliseTestName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function addNewRegistrationTest({ name, price, targetTests, isOutside = false, externalLabName = "", onChange }) {
  const cleanName = String(name || "").trim().replace(/\s+/g, " ");
  const hasPrice = String(price ?? "").trim() !== "";
  const numericPrice = Number(price);

  if (cleanName.length < 2 || !hasPrice || !Number.isFinite(numericPrice) || numericPrice <= 0) {
    alert("Please enter a test name and a valid price.");
    return false;
  }

  if (targetTests.some((test) => normaliseTestName(test.name) === normaliseTestName(cleanName))) {
    alert("This test is already selected.");
    return false;
  }

  targetTests.push({
    id: null,
    tempId: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: cleanName,
    price: numericPrice,
    isOutside: Boolean(isOutside),
    externalLabName: isOutside ? (externalLabName || "Serum") : "",
    isCustom: true,
  });
  onChange();
  return true;
}

function promptForNewRegistrationTest(name, targetTests, onChange) {
  const cleanName = String(name || "").trim().replace(/\s+/g, " ");
  if (cleanName.length < 2) return false;

  const price = window.prompt(
    `Enter the price for "${cleanName}". It will be saved to the test catalogue when this registration is saved.`,
    ""
  );
  if (price === null) return false;

  return addNewRegistrationTest({ name: cleanName, price, targetTests, onChange });
}

async function searchTests(term) {
  const requestedName = String(term || "").trim().replace(/\s+/g, " ");
  const requestId = ++testSearchRequestId;
  if (!requestedName) {
    testResults.innerHTML = "";
    return;
  }
  const data = await API.request(`/api/tests?query=${encodeURIComponent(term)}&summary=1&suggest=1`);
  if (requestId !== testSearchRequestId || testSearch.value.trim() !== String(term || "").trim()) return;
  const tests = data.tests || [];
  const hasExactMatch = data.hasExactMatch ?? hasCatalogueMatch(tests, requestedName);
  const addNewTestOption = !hasExactMatch
    ? `
        <button class="result-btn" data-add-new-test-name="${escapeHtml(requestedName)}" type="button">
          <strong>+ Add “${escapeHtml(requestedName)}” as a new test</strong><br />
          <span>Enter its price; it will be saved in the test catalogue.</span>
        </button>
      `
    : "";

  testResults.innerHTML = tests
    .slice(0, 8)
    .map(
      (test) => `
        <button class="result-btn" data-test-id="${test.id}" type="button">
          <strong>${escapeHtml(catalogueDisplayName(test))}</strong><br />
          <span>${test.is_bundle ? `Profile • Includes ${test.bundle_item_count} tests` : (test.category || "General")} • ${currency(test.is_bundle ? test.bundle_price : test.price)}</span>
        </button>
      `
    )
    .join("") + addNewTestOption;

  testResults.querySelectorAll("[data-test-id]").forEach((button) => {
    button.addEventListener("click", () => {
      const test = data.tests.find((item) => item.id === Number(button.dataset.testId));
      selectRegistrationTest(test, selectedTests);
      testSearch.value = "";
      testResults.innerHTML = "";
      renderSelectedTests();
      testSearch.focus();
    });
  });

  testResults.querySelectorAll("[data-add-new-test-name]").forEach((button) => {
    button.addEventListener("click", () => {
      if (promptForNewRegistrationTest(button.dataset.addNewTestName, selectedTests, renderSelectedTests)) {
        testSearch.value = "";
        testResults.innerHTML = "";
        testSearch.focus();
      }
    });
  });
}

async function searchEditTests(term) {
  const requestedName = String(term || "").trim().replace(/\s+/g, " ");
  const requestId = ++editTestSearchRequestId;
  if (!requestedName) {
    editTestResults.innerHTML = "";
    return;
  }

  const data = await API.request(`/api/tests?query=${encodeURIComponent(term)}&summary=1&suggest=1`);
  if (requestId !== editTestSearchRequestId || editTestSearch.value.trim() !== String(term || "").trim()) return;
  const tests = data.tests || [];
  const hasExactMatch = data.hasExactMatch ?? hasCatalogueMatch(tests, requestedName);
  const addNewTestOption = !hasExactMatch && canUseLegacyPatientVisitEditor()
    ? `
        <button class="result-btn" data-add-edit-new-test-name="${escapeHtml(requestedName)}" type="button">
          <strong>+ Add “${escapeHtml(requestedName)}” as a new test</strong><br />
          <span>Enter its price; it will be saved in the test catalogue.</span>
        </button>
      `
    : "";

  editTestResults.innerHTML = tests
    .slice(0, 8)
    .map(
      (test) => `
        <button class="result-btn" data-edit-test-id="${test.id}" type="button">
          <strong>${escapeHtml(catalogueDisplayName(test))}</strong><br />
          <span>${test.is_bundle ? `Profile • Includes ${test.bundle_item_count} tests` : (test.category || "General")} • ${currency(test.is_bundle ? test.bundle_price : test.price)}</span>
        </button>
      `
    )
    .join("") + addNewTestOption;

  editTestResults.querySelectorAll("[data-edit-test-id]").forEach((button) => {
    button.addEventListener("click", () => {
      const test = data.tests.find((item) => item.id === Number(button.dataset.editTestId));
      const items = test.bundle_components?.length ? test.bundle_components : [test];
      const restored = existingVisitTestsList.filter(t => t.pendingRemoval && items.some(item => t.test_id === item.id));
      for (const line of restored) line.pendingRemoval = false;
      selectRegistrationTest(test, editSelectedTests, existingVisitTestsList);
      if (restored.length) renderExistingVisitTests();
      editTestSearch.value = "";
      editTestResults.innerHTML = "";
      renderEditSelectedTests();
    });
  });

  editTestResults.querySelectorAll("[data-add-edit-new-test-name]").forEach((button) => {
    button.addEventListener("click", () => {
      if (promptForNewRegistrationTest(button.dataset.addEditNewTestName, editSelectedTests, renderEditSelectedTests)) {
        editTestSearch.value = "";
        editTestResults.innerHTML = "";
      }
    });
  });
}

async function loadRecentVisits(search = "", dateFrom = "", dateTo = "") {
  let url = `/api/visits?reportBodies=1&query=${encodeURIComponent(search)}`;
  // Registration staff need to see visits they have just registered even when
  // their tests were assigned to a different technician for result entry.
  if (hasPermission("manage_patients")) url += "&all=1";
  if (dateFrom) url += `&dateFrom=${encodeURIComponent(dateFrom)}`;
  if (dateTo) url += `&dateTo=${encodeURIComponent(dateTo)}`;
  
  const data = await API.request(url);
  const canManageBilling = hasPermission("manage_billing");
  const canViewReports = hasPermission("view_reports");
  const isReceptionist = getUser()?.role === "receptionist";

  if (!data.visits || data.visits.length === 0) {
    recentVisits.innerHTML = `<div class="empty-state" style="padding: 40px; text-align: center; background: rgba(255,255,255,0.4); border: 2px dashed var(--line); border-radius: var(--radius);">
      <div style="font-size: 2rem; margin-bottom: 12px; opacity: 0.5;">📋</div>
      <strong>No visits found</strong><br/>
      <span style="color: var(--muted); font-size: 0.9rem;">There are no patient visits recorded for the selected date range.</span>
    </div>`;
    return;
  }

  recentVisits.innerHTML = data.visits
    .map(
      (visit) => `
        <div class="list-item">
          <div style="display: flex; justify-content: space-between; align-items: flex-start;">
            <div>
              <strong style="font-size: 1.1rem; color: var(--primary-dark);">${visit.bill_no} • ${visit.patient_name} (${escapeHtml(String(visit.age ?? "?"))}${visit.gender ? `/${visit.gender[0].toUpperCase()}` : ""})</strong><br />
              <div style="margin-top: 6px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center;">
                <span class="pill" style="padding: 2px 8px; font-size: 0.75rem; background: ${visit.status === 'reported' ? '#0f766e' : '#fef2f2'}; color: ${visit.status === 'reported' ? 'white' : '#b91c1c'}; font-weight: 700; text-transform: uppercase;">${visit.status}</span>
                <span style="font-size: 0.9rem; font-weight: 600; color: var(--text);">${visit.tests || "No tests"}</span>
              </div>
              <div style="font-size: 0.85rem; color: var(--muted); margin-top: 8px; display: grid; gap: 4px;">
                <span>Phone: <strong>${visit.phone || "N/A"}</strong> • Referred by: <strong>${visit.doctor_name || "Self"}</strong></span>
                <span>Source: <strong>${visit.associate_name || "Direct at lab"}</strong> • Due: <strong style="color: var(--danger);">${currency(visit.amount_due)}</strong></span>
                <span style="font-style: italic; opacity: 0.8;">Registered on ${formatDate(visit.created_at)} at ${new Date(visit.created_at).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</span>
              </div>
              ${renderReportBodyOptions(visit)}
            </div>
          </div>
          <div class="actions-row" style="margin-top: 14px; border-top: 1px solid var(--line); padding-top: 12px;">
            ${canManageBilling ? `<button class="secondary-btn" data-bill-preview="${visit.id}" type="button">Preview Bill</button>` : ""}
            ${canManageBilling ? `<button class="ghost-btn" data-bill-print="${visit.id}" type="button">Print Bill</button>` : ""}
            ${isReceptionist && canManageBilling && hasPermission("manage_patients") ? `<button class="secondary-btn" data-quick-edit-bill="${visit.id}" type="button">Edit Bill</button>` : ""}
            ${canViewReports && visit.status === "reported" ? `<button class="secondary-btn" data-view="${visit.id}" type="button">View Report</button>` : ""}
          </div>
        </div>
      `
    )
    .join("");

  recentVisits.querySelectorAll("[data-bill-preview]").forEach((button) => {
    button.addEventListener("click", () => openHtmlBill(button.dataset.billPreview, false));
  });

  recentVisits.querySelectorAll("[data-bill-print]").forEach((button) => {
    button.addEventListener("click", () => openHtmlBill(button.dataset.billPrint, true));
  });

  recentVisits.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => openHtmlReport(button.dataset.view, false));
  });

  bindQuickBillEditActions(recentVisits, data.visits);
}

function openDueCollectionForVisit(visit) {
  if (!hasPermission("collect_due_payments")) return;
  const dueCollectionLink = navLinks.find((link) => link.getAttribute("href") === "#due-collection");
  if (!dueCollectionLink) return;
  collectionSearchInput.value = visit.bill_no || "";
  collectionDateFrom.value = "";
  collectionDateTo.value = "";
  dueCollectionLink.click();
}

function renderBillingVisits(visits) {
  if (!billingVisits) return;
  if (!visits.length) {
    billingVisits.innerHTML = `<div class="empty-state">No bills match this search.</div>`;
    return;
  }

  const canManageBilling = hasPermission("manage_billing");
  const canCollectPayments = hasPermission("collect_due_payments");
  const canEditBill = getUser()?.role === "receptionist"
    && canManageBilling
    && hasPermission("manage_patients");
  const canViewReports = hasPermission("view_reports");

  billingVisits.innerHTML = visits.map((visit) => `
    <div class="list-item">
      <div style="display:flex; justify-content:space-between; gap:12px; align-items:start;">
        <div>
          <strong style="font-size:1.05rem; color:var(--primary-dark);">${escapeHtml(visit.bill_no)} &bull; ${escapeHtml(visit.patient_name)}</strong>
          <div style="margin-top:5px; color:var(--muted); font-size:.9rem;">${escapeHtml(visit.tests || "No tests")}</div>
          <div style="margin-top:5px; font-size:.85rem; color:var(--muted);">Phone: ${escapeHtml(visit.phone || "Not provided")} &bull; ${formatDate(visit.created_at)}</div>
          ${renderReportBodyOptions(visit)}
        </div>
        <div style="text-align:right; white-space:nowrap; font-size:.88rem;">
          <strong>${currency(visit.total)}</strong><br />
          <span style="color:${Number(visit.amount_due || 0) > 0 ? "var(--danger)" : "var(--primary)"};">Due ${currency(visit.amount_due)}</span>
        </div>
      </div>
      <div class="actions-row" style="margin-top:12px;">
        ${canManageBilling ? `<button class="secondary-btn" data-billing-preview="${visit.id}" type="button">View Bill</button>` : ""}
        ${canManageBilling ? `<button class="ghost-btn" data-billing-print="${visit.id}" type="button">Print Bill</button>` : ""}
        ${canManageBilling ? `<button class="ghost-btn" data-billing-download="${visit.id}" type="button">Download PDF</button>` : ""}
        ${canManageBilling ? `<button class="ghost-btn" data-billing-share="${visit.id}" type="button">WhatsApp Bill</button>` : ""}
        ${canManageBilling ? `<button class="ghost-btn" data-billing-share-pdf="${visit.id}" type="button">WhatsApp Bill PDF</button>` : ""}
        ${canEditBill ? `<button class="ghost-btn" data-billing-edit="${visit.id}" type="button">Edit Bill</button>` : ""}
        ${canCollectPayments && Number(visit.amount_due || 0) > 0 ? `<button class="primary-btn" data-billing-collect="${visit.id}" type="button">Collect Due</button>` : ""}
        ${canViewReports && visit.status === "reported" ? `<button class="ghost-btn" data-billing-report="${visit.id}" type="button">View Report</button>` : ""}
      </div>
    </div>
  `).join("");

  billingVisits.querySelectorAll("[data-billing-preview]").forEach((button) => {
    button.addEventListener("click", () => openHtmlBill(button.dataset.billingPreview, false));
  });
  billingVisits.querySelectorAll("[data-billing-print]").forEach((button) => {
    button.addEventListener("click", () => openHtmlBill(button.dataset.billingPrint, true));
  });
  billingVisits.querySelectorAll("[data-billing-share]").forEach((button) => {
    button.addEventListener("click", () => shareBillViaWhatsApp(button.dataset.billingShare));
  });
  billingVisits.querySelectorAll("[data-billing-share-pdf]").forEach((button) => {
    button.addEventListener("click", async () => {
      const visit = visits.find((item) => Number(item.id) === Number(button.dataset.billingSharePdf));
      if (!visit) return;
      const originalText = button.textContent;
      button.disabled = true;
      button.textContent = "Preparing PDF...";
      try {
        await shareBillPdfViaWhatsApp(visit.id, visit.bill_no);
      } finally {
        button.disabled = false;
        button.textContent = originalText;
      }
    });
  });
  billingVisits.querySelectorAll("[data-billing-download]").forEach((button) => {
    button.addEventListener("click", async () => {
      const visit = visits.find((item) => Number(item.id) === Number(button.dataset.billingDownload));
      if (!visit) return;
      const originalText = button.textContent;
      button.disabled = true;
      button.textContent = "Preparing PDF...";
      try {
        await downloadBillPdf(visit.id, visit.bill_no);
      } catch (error) {
        alert(error.message || "Unable to download the bill PDF.");
      } finally {
        button.disabled = false;
        button.textContent = originalText;
      }
    });
  });
  billingVisits.querySelectorAll("[data-billing-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      const visit = visits.find((item) => Number(item.id) === Number(button.dataset.billingEdit));
      if (visit) openQuickBillEdit(visit);
    });
  });
  billingVisits.querySelectorAll("[data-billing-collect]").forEach((button) => {
    button.addEventListener("click", () => {
      const visit = visits.find((item) => Number(item.id) === Number(button.dataset.billingCollect));
      if (visit) openDueCollectionForVisit(visit);
    });
  });
  billingVisits.querySelectorAll("[data-billing-report]").forEach((button) => {
    button.addEventListener("click", () => openHtmlReport(button.dataset.billingReport, false));
  });
}

async function loadBillingVisits(search = "", dateFrom = "", dateTo = "") {
  if (!billingVisits || !hasPermission("manage_billing")) return;
  let url = `/api/visits?all=1&reportBodies=1&query=${encodeURIComponent(search)}`;
  if (dateFrom) url += `&dateFrom=${encodeURIComponent(dateFrom)}`;
  if (dateTo) url += `&dateTo=${encodeURIComponent(dateTo)}`;
  const data = await API.request(url);
  renderBillingVisits(data.visits || []);
}

function reloadBillingVisits() {
  return loadBillingVisits(
    billingSearchInput?.value.trim() || "",
    billingDateFrom?.value || "",
    billingDateTo?.value || ""
  );
}

billingSearchInput?.addEventListener("input", () => reloadBillingVisits().catch((error) => console.error("Billing search failed", error)));
billingDateFrom?.addEventListener("change", () => reloadBillingVisits().catch((error) => console.error("Billing date filter failed", error)));
billingDateTo?.addEventListener("change", () => reloadBillingVisits().catch((error) => console.error("Billing date filter failed", error)));

function patientFromVisit(visit) {
  return {
    id: Number(visit.patient_id),
    name: visit.patient_name || "",
    phone: visit.phone || "",
    age: visit.age ?? "",
    gender: visit.gender || "",
    patient_code: visit.patient_code || "",
    created_at: visit.patient_created_at || visit.created_at || "",
  };
}

function openQuickBillEdit(visit) {
  if (getUser()?.role !== "receptionist" || !hasPermission("manage_billing") || !hasPermission("manage_patients")) return;
  const patient = patientFromVisit(visit);
  if (!patient.id) return;

  const patientManagementLink = navLinks.find((link) => link.getAttribute("href") === "#patient-management");
  patientManagementLink?.click();
  selectPatientForEdit(patient, Number(visit.id));
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function bindQuickBillEditActions(container, visits) {
  container.querySelectorAll("[data-quick-edit-bill]").forEach((button) => {
    button.addEventListener("click", () => {
      const visit = visits.find((item) => Number(item.id) === Number(button.dataset.quickEditBill));
      if (visit) openQuickBillEdit(visit);
    });
  });
}

function renderNewPatientBillingHistory(visits, patientName = "") {
  if (!newPatientBillingHistory) return;
  const canManageBilling = hasPermission("manage_billing");
  const canEditBill = getUser()?.role === "receptionist"
    && canManageBilling
    && hasPermission("manage_patients");
  const canViewReports = hasPermission("view_reports");

  if (!visits.length) {
    newPatientBillingHistory.innerHTML = `<div class="empty-state">No earlier bills found${patientName ? ` for ${escapeHtml(patientName)}` : ""}.</div>`;
    return;
  }

  newPatientBillingHistory.innerHTML = visits.slice(0, 3).map((visit) => `
    <div class="list-item" style="padding: 12px 14px;">
      <div style="display:flex; justify-content:space-between; gap:12px; align-items:start;">
        <div>
          <strong style="color:var(--primary-dark);">${escapeHtml(visit.bill_no)}</strong>
          <span class="pill" style="margin-left:6px; padding:2px 6px; font-size:.68rem; text-transform:uppercase;">${escapeHtml(visit.payment_status || "due")}</span>
          <div style="margin-top:4px; font-size:.82rem; color:var(--muted);">${escapeHtml(visit.tests || "No tests")} · ${formatDate(visit.created_at)}</div>
          ${renderReportBodyOptions(visit)}
        </div>
        <div style="text-align:right; font-size:.82rem; white-space:nowrap;">
          <strong>${currency(visit.total)}</strong><br />
          <span style="color:${Number(visit.amount_due || 0) > 0 ? "var(--danger)" : "var(--primary)"};">Due ${currency(visit.amount_due)}</span>
        </div>
      </div>
      ${(canManageBilling || (canViewReports && visit.status === "reported")) ? `
        <div class="actions-row" style="margin-top:8px; gap:8px;">
          ${canEditBill ? `<button class="ghost-btn" data-quick-edit-bill="${visit.id}" type="button">Edit Bill</button>` : ""}
          ${canManageBilling ? `<button class="ghost-btn" data-bill-preview="${visit.id}" type="button">View Bill</button>` : ""}
          ${canManageBilling ? `<button class="ghost-btn" data-bill-print="${visit.id}" type="button">Print Bill</button>` : ""}
          ${canManageBilling ? `<button class="ghost-btn" data-share-bill="${visit.id}" type="button">WhatsApp Bill</button>` : ""}
          ${canManageBilling ? `<button class="ghost-btn" data-download-bill="${visit.id}" type="button">Download Bill PDF</button>` : ""}
          ${canManageBilling ? `<button class="ghost-btn" data-share-bill-pdf="${visit.id}" type="button">WhatsApp Bill PDF</button>` : ""}
          ${canViewReports && visit.status === "reported" ? `<button class="ghost-btn" data-view="${visit.id}" type="button">View Report</button>` : ""}
        </div>
      ` : ""}
    </div>
  `).join("");

  newPatientBillingHistory.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => openHtmlReport(button.dataset.view, false));
  });
  newPatientBillingHistory.querySelectorAll("[data-bill-preview]").forEach((button) => {
    button.addEventListener("click", () => openHtmlBill(button.dataset.billPreview, false));
  });
  newPatientBillingHistory.querySelectorAll("[data-bill-print]").forEach((button) => {
    button.addEventListener("click", () => openHtmlBill(button.dataset.billPrint, true));
  });
  newPatientBillingHistory.querySelectorAll("[data-share-bill]").forEach((button) => {
    button.addEventListener("click", () => shareBillViaWhatsApp(button.dataset.shareBill));
  });
  newPatientBillingHistory.querySelectorAll("[data-share-bill-pdf]").forEach((button) => {
    button.addEventListener("click", async () => {
      const visit = visits.find((item) => Number(item.id) === Number(button.dataset.shareBillPdf));
      if (!visit) return;
      const originalText = button.textContent;
      button.disabled = true;
      button.textContent = "Preparing PDF...";
      try {
        await shareBillPdfViaWhatsApp(visit.id, visit.bill_no);
      } finally {
        button.disabled = false;
        button.textContent = originalText;
      }
    });
  });
  newPatientBillingHistory.querySelectorAll("[data-download-bill]").forEach((button) => {
    button.addEventListener("click", async () => {
      const visit = visits.find((item) => Number(item.id) === Number(button.dataset.downloadBill));
      if (!visit) return;
      const originalText = button.textContent;
      button.disabled = true;
      button.textContent = "Preparing PDF…";
      try {
        await downloadBillPdf(visit.id, visit.bill_no);
      } catch (error) {
        alert(error.message || "Unable to download the bill PDF.");
      } finally {
        button.disabled = false;
        button.textContent = originalText;
      }
    });
  });
  bindQuickBillEditActions(newPatientBillingHistory, visits);
}

async function loadNewPatientBillingHistory(patient) {
  if (!newPatientBillingHistory || newPatientHistoryDismissed || getUser()?.role !== "receptionist") return;
  const patientName = String(patient?.name || "").trim();
  const phone = String(patient?.phone || "").trim();
  const query = phone || patientName;
  if (!query) {
    renderNewPatientBillingHistory([], "");
    return;
  }

  try {
    const data = await API.request(`/api/visits?reportBodies=1&query=${encodeURIComponent(query)}`);
    const visits = (data.visits || []).filter((visit) => {
      if (patient?.id) return Number(visit.patient_id) === Number(patient.id);
      return (phone && visit.phone === phone)
        || String(visit.patient_name || "").trim().toLowerCase() === patientName.toLowerCase();
    });
    if (newPatientHistoryDismissed) return;
    renderNewPatientBillingHistory(visits, patientName);
  } catch (error) {
    if (newPatientHistoryDismissed) return;
    newPatientBillingHistory.innerHTML = `<div class="empty-state">Could not load billing history.</div>`;
  }
}

function dismissNewPatientBillingHistory() {
  newPatientHistoryDismissed = true;
  clearTimeout(newPatientHistoryTimer);
  patientNameResults.innerHTML = "";
  if (newPatientBillingHistoryCard && getUser()?.role === "receptionist") {
    newPatientBillingHistoryCard.hidden = true;
  }
}

function reopenNewPatientBillingHistory() {
  if (!newPatientHistoryDismissed || getUser()?.role !== "receptionist") return;
  newPatientHistoryDismissed = false;
  if (newPatientBillingHistoryCard) newPatientBillingHistoryCard.hidden = false;
  const name = patientNameInput.value.trim();
  if (name || patientPhoneInput.value.trim()) {
    loadNewPatientBillingHistory({ name, phone: patientPhoneInput.value.trim() });
  }
}

// Tab Switching Logic
function setupTabs(tabGroupId, contents) {
  const group = document.getElementById(tabGroupId);
  if (!group) return;
  group.querySelectorAll("[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      const tabName = btn.dataset.tab;
      group.querySelectorAll("[data-tab]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      
      Object.keys(contents).forEach(key => {
        const el = document.getElementById(contents[key]);
        if (el) el.hidden = (key !== tabName);
      });
    });
  });
}

setupTabs("testTabGroup", { inlab: "inlabTabContent", outside: "outsideTabContent" });
setupTabs("editTestTabGroup", { "edit-inlab": "editInlabTabContent", "edit-outside": "editOutsideTabContent" });

doctorSearch.addEventListener("input", (event) => searchDoctors(event.target.value));
testSearch.addEventListener("input", (event) => searchTests(event.target.value));
editTestSearch.addEventListener("input", (event) => searchEditTests(event.target.value));
bindAutocompleteKeyboardNavigation(doctorSearch, doctorResults);
bindAutocompleteKeyboardNavigation(testSearch, testResults);
bindAutocompleteKeyboardNavigation(editTestSearch, editTestResults);
bindAutocompleteKeyboardNavigation(editDoctorSearch, editDoctorResults);
bindAutocompleteKeyboardNavigation(patientNameInput, patientNameResults);
bindNewVisitEnterNavigation(document.getElementById("visitForm"));
collectionFeeInput.addEventListener("input", updateTotals);
document.getElementById("discount").addEventListener("input", updateTotals);
document.getElementById("amountPaid").addEventListener("input", updateTotals);
patientNameInput.addEventListener("input", (event) => {
  const query = event.target.value.trim();
  searchPatientsForNewVisit(query);
  clearTimeout(newPatientHistoryTimer);
  newPatientHistoryTimer = setTimeout(() => {
    loadNewPatientBillingHistory({ name: query, phone: patientPhoneInput.value.trim() });
  }, 300);
});

patientNameInput.addEventListener("keydown", (event) => {
  // A highlighted matching patient takes priority: Enter selects that patient
  // through the autocomplete handler above. Without an active suggestion,
  // retain the existing fast Enter-to-next-field workflow.
  if (event.defaultPrevented) return;
  if (event.key !== "Enter") return;
  event.preventDefault();
  dismissNewPatientBillingHistory();
  // Keep keyboard-only registration fast: Enter accepts the entered name,
  // closes its history, and advances to the next patient-detail field.
  patientPhoneInput.focus();
});

patientNameInput.addEventListener("click", reopenNewPatientBillingHistory);

document.getElementById("visitForm")?.addEventListener("reset", () => {
  newPatientHistoryDismissed = false;
  if (newPatientBillingHistoryCard && getUser()?.role === "receptionist") newPatientBillingHistoryCard.hidden = false;
});

patientPhoneInput.addEventListener("input", () => {
  clearTimeout(newPatientHistoryTimer);
  newPatientHistoryTimer = setTimeout(() => {
    loadNewPatientBillingHistory({ name: patientNameInput.value.trim(), phone: patientPhoneInput.value.trim() });
  }, 300);
});

// New tests can be registered from the Outside tab too. The backend turns these
// into reusable catalogue tests while retaining their outside-lab details.
document.getElementById("addOutsideTestBtn")?.addEventListener("click", () => {
  const name = document.getElementById("outsideTestName").value;
  const price = document.getElementById("outsideTestPrice").value;
  const lab = document.getElementById("outsideLabName").value.trim();

  if (addNewRegistrationTest({
    name,
    price,
    targetTests: selectedTests,
    isOutside: true,
    externalLabName: lab,
    onChange: renderSelectedTests,
  })) {
    document.getElementById("outsideTestName").value = "";
    document.getElementById("outsideTestPrice").value = "";
  }
});

document.getElementById("addEditOutsideTestBtn")?.addEventListener("click", () => {
  const name = document.getElementById("editOutsideTestName").value;
  const price = document.getElementById("editOutsideTestPrice").value;
  const lab = document.getElementById("editOutsideLabName").value.trim();

  if (addNewRegistrationTest({
    name,
    price,
    targetTests: editSelectedTests,
    isOutside: true,
    externalLabName: lab,
    onChange: renderEditSelectedTests,
  })) {
    document.getElementById("editOutsideTestName").value = "";
    document.getElementById("editOutsideTestPrice").value = "";
  }
});

document.addEventListener("click", (event) => {
  if (!event.target.closest("#doctorSearch") && !event.target.closest("#doctorResults")) {
    doctorResults.innerHTML = "";
  }

  if (!event.target.closest("#editDoctorSearch") && !event.target.closest("#editDoctorResults")) {
    editDoctorResults.innerHTML = "";
  }
});

async function searchPatientsForNewVisit(query) {
  if (!query) {
    patientNameResults.innerHTML = "";
    return;
  }

  try {
    const patients = await API.request(`/api/patients/search?q=${encodeURIComponent(query)}`);
    if (!patients.length) {
      patientNameResults.innerHTML = "";
      return;
    }

    patientNameResults.innerHTML = patients
      .map(
        (p) => `
        <div class="autocomplete-item" data-patient-id="${p.id}">
          <strong>${p.name}</strong><br />
          <small>${p.phone || "No phone"} • ${escapeHtml(String(p.age ?? "-"))} • ${p.gender || "-"}</small>
        </div>
      `
      )
      .join("");

    patientNameResults.querySelectorAll(".autocomplete-item").forEach((item) => {
      item.addEventListener("click", () => {
        const p = patients.find((p) => p.id === Number(item.dataset.patientId));
        if (p) {
          patientNameInput.value = p.name;
          patientPhoneInput.value = p.phone || "";
          patientAgeInput.value = p.age ?? "";
          patientGenderInput.value = p.gender || "Male";
          patientNameResults.innerHTML = "";
          loadNewPatientBillingHistory(p);
        }
      });
    });
  } catch (error) {
    console.error("Error searching patients:", error);
  }
}

function reloadRecentVisits() {
  const search = document.getElementById("visitSearch").value;
  const dateFrom = document.getElementById("visitDateFrom").value;
  const dateTo = document.getElementById("visitDateTo").value;
  return loadRecentVisits(search, dateFrom, dateTo);
}

document.getElementById("visitSearch").addEventListener("input", reloadRecentVisits);
document.getElementById("visitDateFrom").addEventListener("change", () => {
  recentVisitsUsesTodayFilter = false;
  reloadRecentVisits();
});
document.getElementById("visitDateTo").addEventListener("change", () => {
  recentVisitsUsesTodayFilter = false;
  reloadRecentVisits();
});
sampleSourceInput.addEventListener("change", renderSelectedAssociate);
associateSelect.addEventListener("change", renderSelectedAssociate);

async function refreshAfterRegistration() {
  // Navigation refreshes each panel when it opens. Avoid rendering hidden lists
  // after saving a bill or editing a patient.
  const refreshes = [
    ["new-visit", reloadRecentVisits],
    ["reception-summary", loadReceptionSummary],
    ["daily-accounts", loadDailyAccounts],
    ["patient-management", reloadPatientSearch],
    ["results-entry", reloadResultsVisits],
    ["billing", reloadBillingVisits],
    ["due-collection", reloadCollectionVisits],
  ];
  for (const [id, refresh] of refreshes) {
    if (document.getElementById(id)?.hidden !== false) continue;
    try { await refresh(); } catch (error) { console.error("Unable to refresh a list after registration:", error); }
  }
}

document.getElementById("visitForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!patientAgeInput.value.trim()) return showMessage("visitMessage", "Enter patient age", true);

  if (!selectedTests.length) {
    showMessage("visitMessage", "Select at least one test", true);
    return;
  }

  if (sampleSourceInput.value === "associate" && !associateSelect.value) {
    showMessage("visitMessage", "Select the associate or collector", true);
    return;
  }

  const associate = getSelectedAssociate();

  try {
    let doctorId = selectedDoctor?.id || null;
    let doctorSearchVal = document.getElementById("doctorSearch").value.trim();

    if (!doctorId && doctorSearchVal && doctorSearchVal.toLowerCase() !== "self") {
      let name = doctorSearchVal;
      let degree = "General";
      if (doctorSearchVal.includes("-")) {
        const parts = doctorSearchVal.split("-");
        name = parts[0].trim();
        degree = parts.slice(1).join("-").trim();
      }

      try {
        const docRes = await API.request("/api/doctors", {
          method: "POST",
          body: JSON.stringify({ name, specialization: degree, isAutoCreate: true })
        });
        doctorId = docRes.doctor.id;
      } catch (err) {
        showMessage("visitMessage", "Failed to auto-create doctor: " + err.message, true);
        return;
      }
    }

    const payload = {
      patient: {
        name: document.getElementById("patientName").value.trim(),
        age: patientAgeInput.value.trim(),
        gender: document.getElementById("patientGender").value,
        phone: document.getElementById("patientPhone").value.trim(),
      },
      registrationTime: hasPermission("backdate_registration") ? registrationTimeInput.value : undefined,
      doctorId: doctorId,
      tests: selectedTests.map(registrationTestPayload),
      collectionFee: Number(collectionFeeInput.value || 0),
      discount: Number(document.getElementById("discount").value || 0),
      amountPaid: Number(document.getElementById("amountPaid").value || 0),
      paymentMode: document.getElementById("paymentMode").value,
      sampleSource: sampleSourceInput.value,
      associateId: associate?.id || null,
      associateName: associate ? `${associate.name} (${associate.associate_code})` : "Direct at lab",
    };

    const data = await API.request("/api/visits", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    event.target.reset();
    registrationTimeInput.value = getLocalDatetime();
    selectedDoctor = null;
    selectedTests = [];
    latestGeneratedVisitId = data.visit.id;
    generatedBillNumber.dataset.billNo = data.visit.bill_no;
    renderSelectedDoctor();
    renderSelectedTests();
    renderGeneratedBillActions();
    renderSelectedAssociate();
    showMessage("visitMessage", `Bill created successfully: ${data.visit.bill_no}`);
    loadNewPatientBillingHistory(payload.patient);
    await refreshAfterRegistration();
  } catch (error) {
    showMessage("visitMessage", error.message, true);
  }
});

document.getElementById("previewGeneratedBillBtn").addEventListener("click", () => {
  if (latestGeneratedVisitId) {
    openHtmlBill(latestGeneratedVisitId, false);
  }
});

document.getElementById("savePatientDetailsBtn").addEventListener("click", async () => {
  if (!collectionFeeInput.reportValidity()) return;
  if (selectedTestsView.querySelector("[data-visit-price]:invalid")?.reportValidity() === false) return;
  if (!document.getElementById("patientName").value.trim()) {
    showMessage("visitMessage", "Enter patient name", true);
    return;
  }

  if (!patientAgeInput.value.trim()) {
    showMessage("visitMessage", "Enter patient age", true);
    return;
  }

  if (selectedTests.length && sampleSourceInput.value === "associate" && !getSelectedAssociate()) {
    showMessage("visitMessage", "Select the associate or collector", true);
    return;
  }

  try {
    let doctorId = selectedDoctor?.id || null;
    let doctorSearchVal = document.getElementById("doctorSearch").value.trim();

    if (!doctorId && doctorSearchVal && doctorSearchVal.toLowerCase() !== "self") {
      let name = doctorSearchVal;
      let degree = "General";
      if (doctorSearchVal.includes("-")) {
        const parts = doctorSearchVal.split("-");
        name = parts[0].trim();
        degree = parts.slice(1).join("-").trim();
      }

      try {
        const docRes = await API.request("/api/doctors", {
          method: "POST",
          body: JSON.stringify({ name, specialization: degree, isAutoCreate: true })
        });
        doctorId = docRes.doctor.id;
      } catch (err) {
        showMessage("visitMessage", "Failed to auto-create doctor: " + err.message, true);
        return;
      }
    }

    const payload = {
      name: document.getElementById("patientName").value.trim(),
      age: patientAgeInput.value.trim(),
      gender: document.getElementById("patientGender").value,
      phone: document.getElementById("patientPhone").value.trim(),
      registrationTime: hasPermission("backdate_registration") ? registrationTimeInput.value : undefined,
      tests: selectedTests.map(registrationTestPayload),
      collectionFee: Number(collectionFeeInput.value || 0),
      discount: Number(document.getElementById("discount").value || 0),
      amountPaid: Number(document.getElementById("amountPaid").value || 0),
      paymentMode: document.getElementById("paymentMode").value,
      doctorId: doctorId,
      sampleSource: sampleSourceInput.value,
      associateId: getSelectedAssociate()?.id || null,
      associateName: getSelectedAssociate() ? `${getSelectedAssociate().name} (${getSelectedAssociate().associate_code})` : "Direct at lab",
    };

    payload.createVisit = true;

    const data = await API.request("/api/patients", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    if (data.visit) {
      latestGeneratedVisitId = data.visit.id;
      generatedBillNumber.dataset.billNo = data.visit.bill_no;
      if (selectedTests.length > 0) {
        showMessage("visitMessage", `Bill created successfully: ${data.visit.bill_no}`);
      } else {
        showMessage("visitMessage", `Patient registered successfully: ${data.patient.patient_code}`);
      }
    } else {
      latestGeneratedVisitId = null;
      generatedBillNumber.dataset.billNo = "";
      showMessage("visitMessage", `Patient details saved successfully: ${data.patient.patient_code}`);
    }
    loadNewPatientBillingHistory({ name: payload.name, phone: payload.phone });

    document.getElementById("visitForm").reset();
    registrationTimeInput.value = getLocalDatetime();
    selectedDoctor = null;
    selectedTests = [];
    renderSelectedDoctor();
    renderSelectedTests();
    renderGeneratedBillActions();
    renderSelectedAssociate();
    await refreshAfterRegistration();
  } catch (error) {
    showMessage("visitMessage", error.message, true);
  }
});

document.getElementById("printGeneratedBillBtn").addEventListener("click", () => {
  if (latestGeneratedVisitId) {
    openHtmlBill(latestGeneratedVisitId, true);
  }
});

async function loadTechnicianDepartmentOverview() {
  const departmentByRole = {
    diagnostic_technician: { label: "Assigned modalities", department: "all" },
    usg_technician: { label: "USG", endpoint: "/api/visits/usg-scans" },
    ct_technician: { label: "CT", endpoint: "/api/visits/ct-scans" },
    mri_technician: { label: "MRI", endpoint: "/api/visits/mri-scans" },
    xray_technician: { label: "X-Ray", department: "xray" },
    ncv_technician: { label: "NCV", department: "ncv" },
    pft_technician: { label: "PFT / Spirometry", department: "pft" },
    cardiology_technician: { label: "Cardiology", department: "cardiology" },
    uroflowmetry_technician: { label: "Uroflowmetry", department: "uroflowmetry" },
    eeg_technician: { label: "EEG", department: "eeg" },
    endoscopy_technician: { label: "Endoscopy", department: "endoscopy" },
  };
  const role = getUser()?.role;
  const setText = (id, value) => {
    const element = document.getElementById(id);
    if (element) element.textContent = String(value);
  };
  if (role === "blood_sample_technician") {
    setText("technicianOverviewTitle", "Blood sample overview");
    setText("technicianOverviewDescription", "Pathology visits registered today");
    const counts = ["summaryTodaySamples", "summaryPendingReports", "summaryTotalReported"];
    counts.forEach(id => setText(id, "…"));
    try {
      const data = await API.request("/api/visits/technician-summary");
      setText("summaryTodaySamples", data.todaySamples);
      setText("summaryPendingReports", data.pendingReports);
      setText("summaryTotalReported", data.totalReported);
    } catch (error) {
      counts.forEach(id => setText(id, "–"));
      setText("technicianOverviewDescription", "Unable to load today's activity. Open Overview again to retry.");
    }
    return;
  }
  const department = departmentByRole[role];
  if (!department) return;
  setText("technicianOverviewTitle", "Overview");
  setText("technicianOverviewDescription", department.department === "all"
    ? "Activity across your assigned modalities from the last 48 hours"
    : `${department.label} department activity from the last 48 hours`);
  ["technicianOverviewTotal", "technicianOverviewDone", "technicianOverviewReportPending", "technicianOverviewFinalized"]
    .forEach((id) => setText(id, "…"));

  try {
    const endpoint = department.endpoint
      || `/api/visits/diagnostic-queue?department=${encodeURIComponent(department.department)}`;
    const data = await API.request(endpoint);
    const studies = Array.isArray(data?.visits) ? data.visits : [];
    const completed = studies.filter((study) => Boolean(study.scan_done));
    const finalized = studies.filter((study) => study.text_report_status === "finalized");
    setText("technicianOverviewTotal", studies.length);
    setText("technicianOverviewDone", completed.length);
    setText("technicianOverviewReportPending", completed.filter((study) => study.text_report_status !== "finalized").length);
    setText("technicianOverviewFinalized", finalized.length);
  } catch (error) {
    console.error("Unable to load department overview", error);
    ["technicianOverviewTotal", "technicianOverviewDone", "technicianOverviewReportPending", "technicianOverviewFinalized"]
      .forEach((id) => setText(id, "–"));
    setText("technicianOverviewDescription", "Unable to load department activity right now. Please try again.");
  }
}

function initializeNavigation() {
  const user = getUser();
  const technicianRoles = [
    "blood_sample_technician", "usg_technician", "mri_technician", "ct_technician",
    "xray_technician", "ncv_technician", "pft_technician", "cardiology_technician",
    "uroflowmetry_technician", "eeg_technician", "endoscopy_technician", "diagnostic_technician",
  ];
  const isTechnician = technicianRoles.includes(user?.role);
  const isBloodTechnician = user?.role === "blood_sample_technician";
  if (isBloodTechnician) {
    document.getElementById("navOverview").href = "#technician-overview";
    document.getElementById("technicianStatsGrid").hidden = false;
    document.querySelector("#technician-overview .technician-department-stats").hidden = true;
  }
  const canEditPatients = hasAccessControl("edit_patient_details");
  const canManagePatientVisits = canEditPatientVisitEntries();
  const patientManagementDescription = document.getElementById("patientManagementDescription");
  if (patientManagementDescription) {
    patientManagementDescription.textContent = canEditPatients && canManagePatientVisits
      ? "Search and edit patient details and tests"
      : canEditPatients
        ? "Search and edit patient details"
        : canManagePatientVisits
          ? "Search and edit patient tests"
          : "Search patients and access previous bills";
  }
  const technicianFallbackSection = () => {
    if (isTechnician) return "#technician-overview";
    if (hasPermission("manage_patients")) return "#new-visit";
    if (hasPermission("edit_patient_entries")) return "#patient-management";
    if (hasPermission("manage_billing")) return "#billing";
    if (hasPermission("collect_due_payments")) return "#due-collection";
    if (hasPermission("enter_blood_results")) return "#results-entry";
    if (["view_reports", "print_reports", "download_reports", "share_whatsapp_pdf"].some((permission) => hasPermission(permission))) return "#reports";
    if (hasPermission("manage_tests")) return "#test-catalog";
    return "#patient-management";
  };
  const sections = {
    "#reception-summary": document.getElementById("reception-summary"),
    "#technician-overview": document.getElementById("technician-overview"),
    "#new-visit": document.getElementById("new-visit"),
    "#billing": document.getElementById("billing"),
    "#patient-management": document.getElementById("patient-management"),
    "#test-catalog": document.getElementById("test-catalog"),
    "#results-entry": document.getElementById("results-entry"),
    "#reports": document.getElementById("reports"),
    "#due-collection": document.getElementById("due-collection"),
    "#price-inquiry": document.getElementById("price-inquiry"),
    "#daily-accounts": document.getElementById("daily-accounts"),
  };

  const sectionTitles = {
    "#reception-summary": "Daily Overview",
    "#technician-overview": "Overview",
    "#new-visit": "Register a new patient",
    "#billing": "Billing",
    "#patient-management": "Patient Management",
    "#test-catalog": "Test Catalogue",
    "#results-entry": "Enter Test Results",
    "#reports": "Reports",
    "#due-collection": "Due Collection",
    "#price-inquiry": "Price Inquiry",
    "#daily-accounts": "Daily Accounts",
  };
  const sectionPermissions = {
    "#new-visit": ["manage_patients"],
    "#billing": ["manage_billing"],
    "#test-catalog": ["manage_tests"],
    "#price-inquiry": ["manage_billing"],
  };
  const sectionAnyPermissions = {
    "#patient-management": ["manage_patients", "manage_billing", "edit_patient_entries"],
    "#results-entry": ["enter_blood_results"],
    "#reports": ["view_reports", "print_reports", "download_reports", "share_whatsapp_pdf"],
    "#due-collection": ["collect_due_payments"],
  };

  function canOpenSection(href) {
    if (embeddedSection && href !== embeddedSection) return false;
    if (href === 'collection-requests.html') return hasPermission('assign_collection_cases');
    if (user?.role === "na") {
      return (href === "#new-visit" && hasPermission("manage_patients"))
        || (href === "#test-catalog" && hasPermission("manage_tests"))
        || (href === "#billing" && hasPermission("manage_billing"))
        || (href === "#due-collection" && hasPermission("collect_due_payments"))
        || (href === "#results-entry" && hasPermission("enter_blood_results"))
        || (href === "#reports" && ["view_reports", "print_reports", "download_reports", "share_whatsapp_pdf"].some((permission) => hasPermission(permission)))
        || (href === "#patient-management" && (hasPermission("manage_patients") || hasPermission("manage_billing") || hasPermission("edit_patient_entries") || canEditPatients));
    }
    if (href === "#technician-overview") return isTechnician;
    // Technicians with billing access can view bill history, not edit patient records.
    if (href === "#patient-management" && isTechnician && !hasPermission("manage_billing") && !hasPermission("edit_patient_entries") && !canEditPatients) return false;
    // Only the department overview is available to technicians.
    if (href === "#reception-summary" && isTechnician) return false;

    const permissions = sectionPermissions[href] || [];
    const anyPermissions = sectionAnyPermissions[href] || [];
    const hasRequiredPermissions = permissions.every((permission) => hasPermission(permission));
    const hasAllowedPermission = !anyPermissions.length || anyPermissions.some((permission) => hasPermission(permission))
      || (href === "#patient-management" && canEditPatients);
    return hasRequiredPermissions && hasAllowedPermission;
  }

  function normalizeHref(href) {
    if (href === "reception.html") return "#new-visit";
    return href || "#reception-summary";
  }

  function activateSection(href) {
    const fallbackHref = embeddedSection || ((user?.role === "na" || isTechnician)
      ? technicianFallbackSection() : "#reception-summary");
    const normalizedHref = normalizeHref(href);
    let targetHref = (sections[normalizedHref] && sections[normalizedHref] !== null) ? normalizedHref : fallbackHref;

    if (!canOpenSection(targetHref)) {
      if (embeddedSection) {
        document.querySelector(".main-content").textContent = "You do not have permission to open this section.";
        return;
      }
      alert("You do not have permission to open this section.");
      targetHref = fallbackHref;
    }

    if (targetHref === "#daily-accounts" && user?.role !== "receptionist") {
      targetHref = fallbackHref;
    }

    navLinks.forEach((link) => {
      if (link) link.classList.toggle("active", link.getAttribute("href") === targetHref);
    });
    syncSidebarNavigationGroups();

    Object.entries(sections).forEach(([sectionHref, section]) => {
      if (section) section.hidden = sectionHref !== targetHref;
    });

    const pageTitle = document.getElementById("pageTitle");
    if (pageTitle && sectionTitles[targetHref]) {
      pageTitle.textContent = sectionTitles[targetHref];
    }

    // Keep the URL aligned with the visible panel without a document
    // navigation. Previously a technician could be looking at Due Collection
    // while the URL still said #new-visit; a later tab click or refresh then
    // appeared as an unwanted reload into the wrong workspace.
    if (!embeddedSection && window.location.hash !== targetHref) {
      window.history.replaceState(null, "", targetHref);
    }

    const header = document.querySelector(".page-header");
    if (header) header.hidden = false;

    if (targetHref === "#price-inquiry" && typeof initPriceInquiry === 'function') {
      initPriceInquiry();
    }
    if (targetHref === "#due-collection" && typeof loadCollectionVisits === 'function') {
      setTimeout(() => {
        const searchInput = document.getElementById("collectionSearchInput");
        const dateFrom = document.getElementById("collectionDateFrom")?.value || "";
        const dateTo = document.getElementById("collectionDateTo")?.value || "";
        loadCollectionVisits(searchInput?.value?.trim() || "", dateFrom, dateTo);
      }, 0);
    }
    if (targetHref === "#billing" && typeof reloadBillingVisits === "function") {
      reloadBillingVisits().catch((error) => console.error("Billing load failed", error));
    }
    if (targetHref === "#reports" && typeof loadReportVisits === 'function') {
      setTimeout(() => {
        const searchInput = document.getElementById("reportsSearchInput");
        const dateFrom = document.getElementById("reportsDateFrom")?.value || "";
        const dateTo = document.getElementById("reportsDateTo")?.value || "";
        loadReportVisits(searchInput?.value?.trim() || "", dateFrom, dateTo);
      }, 0);
    }
    if (targetHref === "#daily-accounts" && typeof loadDailyAccounts === 'function') {
      loadDailyAccounts();
    }
    if (targetHref === "#reception-summary" && typeof loadReceptionSummary === 'function') {
      loadReceptionSummary();
    }
    if (targetHref === "#technician-overview") {
      loadTechnicianDepartmentOverview();
    }
    if (targetHref === "#patient-management") {
      reloadPatientSearch();
    }
    if (targetHref === "#results-entry") {
      reloadResultsVisits();
    }
    if (targetHref === "#test-catalog") {
      const catalogueFrame = document.getElementById("receptionTestCatalogueFrame");
      if (catalogueFrame && !catalogueFrame.getAttribute("src")) {
        catalogueFrame.src = "admin.html?catalogOnly=1#window-test-catalog";
      }
    }
    if (targetHref === "#new-visit" || targetHref === "reception.html") {
      reloadRecentVisits();
    }
  }

  navLinks.forEach((link) => {
    if (link) {
      link.addEventListener("click", (event) => {
        const href = link.getAttribute("href") || "";
        if (!href.startsWith("#")) return;
        event.preventDefault();
        activateSection(href);
      });
    }
  });
  const initialSection = embeddedSection || window.location.hash || (
    (user?.role === "na" || isTechnician) ? technicianFallbackSection() : "#reception-summary"
  );
  activateSection(initialSection);

  navLinks.forEach((link) => {
    const href = normalizeHref(link.getAttribute("href"));
    if (!href.startsWith("#")) return;
    if (!canOpenSection(href)) {
      link.style.display = "none";
    }
  });

  const navDailyAccounts = document.getElementById("navDailyAccounts");
  if (navDailyAccounts && user?.role !== "receptionist") {
    navDailyAccounts.style.display = "none";
  }

  const navTestCatalog = document.getElementById("navTestCatalog");
  if (navTestCatalog && hasPermission("manage_tests")) {
    navTestCatalog.href = "#test-catalog";
    navTestCatalog.hidden = false;
  }
  syncSidebarNavigationGroups();

}

function renderPatientSearchResults(patients) {
  showSelectedResultPatient(document.getElementById('managementSelectedPatient'), selectedPatient && { ...selectedPatient, patient_name: selectedPatient.name });
  if (!patients.length) {
    patientSearchResults.innerHTML = `<div class="empty-state">No patients found.</div>`;
    return;
  }

  patientSearchResults.innerHTML = patients
    .map(
      (patient) => {
        let dotHTML = '';
        if (patient.latest_visit_status) {
          const isReported = patient.latest_visit_status === 'reported';
          const color = isReported ? 'var(--primary)' : 'var(--danger)';
          const title = isReported ? 'Latest Report Ready' : 'Latest Report Not Ready';
          dotHTML = `<div style="position: absolute; top: 18px; right: 18px; width: 12px; height: 12px; border-radius: 50%; background-color: ${color}; box-shadow: 0 0 8px 1px ${color};" title="${title}"></div>`;
        }
        
        return `
        <button type="button" class="list-item result-visit-option${String(selectedPatient?.id) === String(patient.id) ? ' is-selected-result-visit' : ''}" data-patient-id="${escapeHtml(String(patient.id))}" ${String(selectedPatient?.id) === String(patient.id) ? 'aria-current="true"' : ''} style="position: relative; cursor: pointer;">
          ${dotHTML}
          <div style="padding-right: 20px;">
            <strong>${escapeHtml(patient.name || '')}</strong><br />
            <span>${escapeHtml(patient.patient_code || '')} • Age: ${escapeHtml(String(patient.age ?? '-'))} • ${escapeHtml(patient.gender || '-')} • ${escapeHtml(patient.phone || 'No phone')}</span><br />
            <span>${patient.tests ? `Tests: ${escapeHtml(patient.tests)}` : "No tests registered yet"}</span>
          </div>
        </button>
        `;
      }
    )
    .join("");

  patientSearchResults.querySelectorAll(".list-item").forEach((item) => {
    item.addEventListener("click", () => {
      const patientId = Number(item.dataset.patientId);
      const patient = patients.find((p) => p.id === patientId);
      if (patient) {
        selectPatientForEdit(patient);
      }
    });
  });
}

function selectPatientForEdit(patient, preferredVisitId = null) {
  const canManagePatientVisits = canEditPatientVisitEntries();
  const legacyVisitEditor = canUseLegacyPatientVisitEditor();
  const canEditPatientDetails = hasAccessControl("edit_patient_details");
  const billHistoryOnly = document.getElementById("patientBillHistoryOnly");
  if (!canManagePatientVisits && !canEditPatientDetails && !hasPermission("manage_billing")) return;
  const request = ++patientEditRequest;
  patientEditMessage.textContent = "";
  selectedPatient = patient;
  patientSearchResults.querySelectorAll('[data-patient-id]').forEach(item => {
    const selected = String(item.dataset.patientId) === String(patient.id);
    item.classList.toggle('is-selected-result-visit', selected);
    if (selected) item.setAttribute('aria-current', 'true'); else item.removeAttribute('aria-current');
  });
  showSelectedResultPatient(document.getElementById('managementSelectedPatient'), { ...patient, patient_name: patient.name });
  if (!canManagePatientVisits && !canEditPatientDetails) {
    if (!hasPermission("manage_billing")) return;
    selectedPatient = patient;
    patientEditForm.hidden = true;
    document.getElementById("patientEditEmptyState").hidden = true;
    billHistoryOnly.hidden = false;
    document.getElementById("patientBillHistoryTitle").textContent = `Bill History — ${patient.name}`;
    const billHistoryList = document.getElementById("patientBillHistoryList");
    billHistoryList.innerHTML = `<div class="empty-state">Loading bill history...</div>`;
    API.request(`/api/visits/patient/${patient.id}`)
      .then((visits) => {
        if (request === patientEditRequest && selectedPatient?.id === patient.id) renderPatientHistory(visits, billHistoryList);
      })
      .catch((error) => {
        if (request !== patientEditRequest || selectedPatient?.id !== patient.id) return;
        billHistoryList.innerHTML = `<div class="empty-state">Could not load bill history: ${escapeHtml(error.message)}</div>`;
      });
    return;
  }
  if (billHistoryOnly) billHistoryOnly.hidden = true;
  selectedPatient = patient;
  editSelectedTests = [];
  existingVisitTestsList = [];
  originalCollectionFee = 0;
  editCollectionFeeInput.value = "";
  editCollectionFeeInput.disabled = true;
  editSelectedDoctor = null;
  originalVisitDoctorId = null;
  editDoctorSearchRequestId += 1;
  editDoctorResults.innerHTML = "";
  editSelectedAssociateObj = null;
  originalVisitTotal = null;
  originalVisitPayload = null;
  activeEditVisitId = null;

  editPatientName.value = patient.name;
  editPatientPhone.value = patient.phone || "";
  editPatientAge.value = patient.age ?? "";
  editPatientGender.value = patient.gender;
  editPatientDate.disabled = true;
  editPatientDate.value = reportDateInputValue(patient.created_at);
  const dateLabel = document.getElementById("editPatientDateLabel");
  dateLabel.textContent = "Patient registered on";
  
  editTestSearch.value = "";
  editTestResults.innerHTML = "";
  editDoctorSearch.value = "";
  editDoctorSearch.disabled = true;
  document.getElementById("editDiscount").value = 0;
  document.getElementById("editAmountPaid").value = 0;
  document.getElementById("editPaymentMode").value = "cash";

  const banner = document.getElementById("editBillChangedBanner");
  if (banner) banner.hidden = true;

  const evtContainer = document.getElementById("existingVisitTests");
  if (evtContainer) evtContainer.innerHTML = `<div class="empty-state">Loading visit...</div>`;

  const historyContainer = document.getElementById("patientVisitHistory");
  if (historyContainer) historyContainer.innerHTML = `<div class="empty-state">Loading history...</div>`;

  renderEditSelectedTests();
  renderEditSelectedDoctor();
  renderEditSelectedAssociate();

  patientEditForm.hidden = false;
  document.getElementById("patientEditEmptyState").hidden = true;
  document.getElementById("patientVisitEditFields").hidden = !canManagePatientVisits;
  document.getElementById("editVisitReferrals").hidden = !legacyVisitEditor;
  document.getElementById("editOutsideTabButton").hidden = !legacyVisitEditor;
  document.getElementById("editNewTestHint").hidden = !legacyVisitEditor;
  if (!legacyVisitEditor) document.querySelector('#editTestTabGroup [data-tab="edit-inlab"]').click();
  for (const id of ["editDiscount", "editAmountPaid", "editPaymentMode"]) document.getElementById(id).disabled = !legacyVisitEditor;
  for (const field of [editPatientName, editPatientPhone, editPatientAge, editPatientGender]) {
    field.disabled = !canEditPatientDetails;
  }
  const updateButton = document.getElementById("savePatientEditBtn");
  updateButton.disabled = canManagePatientVisits;
  updateButton.textContent = canManagePatientVisits
    ? (canEditPatientDetails ? "Update patient & visit" : "Update visit")
    : "Save patient details";
  if (deleteSelectedPatientBtn) {
    deleteSelectedPatientBtn.hidden = !canManagePatientVisits || !hasPermission("delete_patients");
  }

  if (!canManagePatientVisits) {
    if (hasPermission("manage_billing") && billHistoryOnly) {
      billHistoryOnly.hidden = false;
      document.getElementById("patientBillHistoryTitle").textContent = `Bill History — ${patient.name}`;
      const billHistoryList = document.getElementById("patientBillHistoryList");
      billHistoryList.innerHTML = `<div class="empty-state">Loading bill history...</div>`;
      API.request(`/api/visits/patient/${patient.id}`)
        .then((visits) => {
          if (request === patientEditRequest && selectedPatient?.id === patient.id) renderPatientHistory(visits, billHistoryList);
        })
        .catch((error) => {
          if (request !== patientEditRequest || selectedPatient?.id !== patient.id) return;
          billHistoryList.innerHTML = `<div class="empty-state">Could not load bill history: ${escapeHtml(error.message)}</div>`;
        });
    }
    return;
  }

  // Load existing visit tests in the background
  const preferredVisitQuery = preferredVisitId ? `?visitId=${encodeURIComponent(preferredVisitId)}` : "";
  API.request(`/api/visits/latest-for-patient/${patient.id}${preferredVisitQuery}`)
    .then(data => {
      if (request !== patientEditRequest || selectedPatient?.id !== patient.id) return;
      if (preferredVisitId && data.visit?.id !== preferredVisitId) throw new Error("Selected visit unavailable");
      if (data.visit) {
        activeEditVisitId = data.visit.id;
        dateLabel.textContent = "Registration date and time";
        editPatientDate.value = reportDateInputValue(data.visit.created_at);
        editPatientDate.dataset.originalValue = editPatientDate.value;
        syncRegistrationDateAccess();
        showSelectedResultPatient(document.getElementById("managementSelectedPatient"), {
          ...patient, patient_name: patient.name, bill_no: data.visit.bill_no,
        });
        existingVisitTestsList = data.tests || [];
        originalCollectionFee = Number(data.visit.collection_fee || 0);
        editCollectionFeeInput.value = originalCollectionFee || "";
        editCollectionFeeInput.disabled = !canEditVisitPrices();
        originalVisitTotal = Number(data.visit.total || 0);
        document.getElementById("editDiscount").value = data.visit.discount || 0;
        document.getElementById("editAmountPaid").value = data.visit.amount_paid || 0;
        document.getElementById("editPaymentMode").value = data.visit.payment_mode || "cash";

        // Pre-fill doctor from existing visit
        editSelectedDoctor = data.doctor || null;
        originalVisitDoctorId = editSelectedDoctor?.id ?? null;
        editDoctorSearch.value = editSelectedDoctor?.name || "";

        // Pre-fill associate from existing visit
        if (data.visit.sample_source) {
          editSampleSourceInput.value = data.visit.sample_source;
          if (data.visit.sample_source === "associate" && data.visit.associate_id) {
            editSelectedAssociateObj = associates.find(a => a.id === data.visit.associate_id) || null;
            if (editAssociateSelect) editAssociateSelect.value = data.visit.associate_id || "";
          } else {
            editSelectedAssociateObj = null;
            if (editAssociateSelect) editAssociateSelect.value = "";
          }
        }
        renderEditSelectedAssociate();

        // Show/hide print button based on billing permission
        const canBill = hasPermission("manage_billing");
        const printBtn = document.getElementById("printEditedBillBtn");
        if (printBtn) printBtn.hidden = !canBill;
      } else {
        existingVisitTestsList = [];
        originalVisitTotal = 0;
        activeEditVisitId = null;
        editSelectedDoctor = null;
      }
      
      editDoctorSearch.disabled = !data.visit && !legacyVisitEditor;
      renderEditSelectedDoctor();
      renderExistingVisitTests();
      if (data.visit) originalVisitPayload = JSON.stringify(visitEditPayload(editSelectedDoctor?.id || null));
      markSelectedVisit();
      updateEditTotals();
      updateButton.disabled = false;
    })
    .catch(err => {
      if (request !== patientEditRequest || selectedPatient?.id !== patient.id) return;
      console.error("Latest visit load failed", err);
      if (evtContainer) evtContainer.innerHTML = `<div class="empty-state">Could not load visit details.</div>`;
    });

  // Load all visits for history
  API.request(`/api/visits/patient/${patient.id}`)
    .then(visits => {
      if (request !== patientEditRequest || selectedPatient?.id !== patient.id) return;
      renderPatientHistory(visits);
    })
    .catch(err => {
      if (request !== patientEditRequest || selectedPatient?.id !== patient.id) return;
      console.error("Visit history load failed", err);
      if (historyContainer) historyContainer.innerHTML = `<div class="empty-state">Could not load visit history.</div>`;
    });
}

async function reloadPatientSearch() {
  const query = document.getElementById("patientSearch").value.trim();
  const dateFrom = document.getElementById("patientSearchDateFrom")?.value || "";
  const dateTo = document.getElementById("patientSearchDateTo")?.value || "";
  
  let url = `/api/patients/search?q=${encodeURIComponent(query)}`;
  if (dateFrom) url += `&dateFrom=${encodeURIComponent(dateFrom)}`;
  if (dateTo) url += `&dateTo=${encodeURIComponent(dateTo)}`;

  try {
    const patients = await API.request(url);
    renderPatientSearchResults(patients);
  } catch (error) {
    patientSearchResults.innerHTML = `<div class="error">Error searching patients: ${error.message}</div>`;
  }
}

document.getElementById("patientSearch").addEventListener("input", reloadPatientSearch);
if (document.getElementById("patientSearchDateFrom")) {
  document.getElementById("patientSearchDateFrom").addEventListener("change", reloadPatientSearch);
}
if (document.getElementById("patientSearchDateTo")) {
  document.getElementById("patientSearchDateTo").addEventListener("change", reloadPatientSearch);
}

function visitEditPayload(doctorId) {
  const associate = getEditSelectedAssociate();
  return {
    name: editPatientName.value.trim(),
    phone: editPatientPhone.value.trim(),
    age: editPatientAge.value.trim(),
    gender: editPatientGender.value,
    visitId: activeEditVisitId,
    removeVisitTestIds: pendingRemovalIds(),
    priceChanges: changedVisitPrices(),
    collectionFee: changedCollectionFee(),
    tests: editSelectedTests.map(registrationTestPayload),
    discount: Number(document.getElementById("editDiscount").value || 0),
    amountPaid: Number(document.getElementById("editAmountPaid").value || 0),
    paymentMode: document.getElementById("editPaymentMode").value,
    doctorId: doctorId === originalVisitDoctorId ? undefined : doctorId,
    sampleSource: editSampleSourceInput.value,
    associateId: associate?.id || null,
    associateName: associate ? `${associate.name} (${associate.associate_code})` : "Direct at lab",
  };
}

async function savePatientEdits(event) {
  event.preventDefault();
  if (!selectedPatient || document.getElementById("savePatientEditBtn").disabled || patientEditForm.dataset.saving || !patientEditForm.reportValidity()) return;
  if (needsReplacement()) {
    editTestSearch.focus();
    return showMessage("patientEditMessage", "Add a replacement test before updating this visit.", true);
  }
  if (!editPatientAge.disabled && !editPatientAge.value.trim()) return showMessage("patientEditMessage", "Enter patient age", true);
  const action = event.currentTarget.id;
  const previewBill = action === "generateEditedBillBtn";
  const printBill = action === "printEditedBillBtn";
  const patientId = selectedPatient.id;
  const request = patientEditRequest;

  const canManagePatientVisits = canEditPatientVisitEntries();
  if (!canManagePatientVisits) {
    if (!hasAccessControl("edit_patient_details")) return;
    try {
      await API.request(`/api/patients/${selectedPatient.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editPatientName.value.trim(),
          phone: editPatientPhone.value.trim(),
          age: editPatientAge.value.trim(),
          gender: editPatientGender.value,
        }),
      });
      showMessage("patientEditMessage", "Patient details updated successfully");
      patientEditForm.hidden = true;
      document.getElementById("patientEditEmptyState").hidden = false;
      selectedPatient = null;
      showSelectedResultPatient(document.getElementById('managementSelectedPatient'), null);
      await reloadPatientSearch();
    } catch (error) {
      showMessage("patientEditMessage", error.message, true);
    }
    return;
  }

  // Leave the original seconds intact when only other visit details changed.
  const registrationTime = hasPermission("backdate_registration") && !editPatientDate.disabled
    && editPatientDate.value !== editPatientDate.dataset.originalValue
    ? new Date(editPatientDate.value).toISOString() : undefined;
  if (!canUseLegacyPatientVisitEditor()) {
    const visitId = activeEditVisitId;
    const priceChanges = changedVisitPrices();
    const removeVisitTestIds = pendingRemovalIds();
    const doctorChange = visitDoctorChange();
    const tests = editSelectedTests.map(test => {
      const { id, visitPrice } = registrationTestPayload(test);
      return { id: Number(id), visitPrice };
    });
    const collectionFee = changedCollectionFee();
    const hasChanges = tests.length || priceChanges.length || removeVisitTestIds.length || Object.keys(doctorChange).length
      || collectionFee !== undefined || registrationTime !== undefined;
    if (hasChanges && !visitId) return showMessage("patientEditMessage", "Select a visit before updating it.", true);
    const popup = previewBill ? window.open("", "_blank", "width=900,height=700") : null;
    if (previewBill && !popup) return showMessage("patientEditMessage", "Allow popups to preview this bill, or use Update to save it.", true);
    let detailsSaved = false;
    patientEditForm.dataset.saving = "true";
    try {
      const details = {
        name: editPatientName.value.trim(), phone: editPatientPhone.value.trim(),
        age: editPatientAge.value.trim(), gender: editPatientGender.value,
      };
      const detailsChanged = details.name !== String(selectedPatient.name || "").trim()
        || details.phone !== String(selectedPatient.phone || "").trim()
        || details.age !== String(selectedPatient.age ?? "").trim()
        || details.gender !== selectedPatient.gender;
      if (hasAccessControl("edit_patient_details") && detailsChanged) {
        await API.request(`/api/patients/${patientId}`, {
          method: "PATCH",
          body: JSON.stringify(details),
        });
        detailsSaved = true;
      }
      if (hasChanges) {
        await API.request(`/api/visits/${visitId}/tests`, {
          method: "POST",
          body: JSON.stringify({
            tests: tests.length ? tests : undefined, priceChanges, collectionFee, registrationTime,
            removeVisitTestIds: removeVisitTestIds.length ? removeVisitTestIds : undefined, ...doctorChange,
          }),
        });
      }
      if (previewBill || printBill) openHtmlBill(visitId, printBill, popup);
      if (request !== patientEditRequest || selectedPatient?.id !== patientId) return;
      showMessage("patientEditMessage", hasChanges ? "Visit updated successfully" : (detailsSaved ? "Patient details updated successfully" : "No changes to save"));
      patientEditForm.hidden = true;
      document.getElementById("patientEditEmptyState").hidden = false;
      selectedPatient = null;
      showSelectedResultPatient(document.getElementById('managementSelectedPatient'), null);
      await reloadPatientSearch();
    } catch (error) {
      popup?.close();
      if (request !== patientEditRequest || selectedPatient?.id !== patientId) return;
      const message = `${detailsSaved ? 'Patient details were saved. ' : ''}${error.message}`;
      showMessage("patientEditMessage", message, true);
      const notice = document.getElementById("visitEditNotice");
      notice.hidden = false;
      notice.textContent = message;
    } finally {
      delete patientEditForm.dataset.saving;
    }
    return;
  }

  let editDoctorId = editSelectedDoctor?.id || null;
  let editDoctorSearchVal = document.getElementById("editDoctorSearch").value.trim();

  if (!editDoctorId && editDoctorSearchVal && editDoctorSearchVal.toLowerCase() !== "self") {
    let name = editDoctorSearchVal;
    let degree = "General";
    if (editDoctorSearchVal.includes("-")) {
      const parts = editDoctorSearchVal.split("-");
      name = parts[0].trim();
      degree = parts.slice(1).join("-").trim();
    }

    try {
      const docRes = await API.request("/api/doctors", {
        method: "POST",
        body: JSON.stringify({ name, specialization: degree, isAutoCreate: true })
      });
      editDoctorId = docRes.doctor.id;
    } catch (err) {
      showMessage("patientEditMessage", "Failed to auto-create doctor: " + err.message, true);
      return;
    }
  }

  const changes = visitEditPayload(editDoctorId);
  // A date correction alone must not rewrite payments or referral details.
  const payload = registrationTime && JSON.stringify(changes) === originalVisitPayload
    ? { visitId: activeEditVisitId, registrationTime }
    : { ...changes, registrationTime };

  if (request !== patientEditRequest || selectedPatient?.id !== patientId || patientEditForm.dataset.saving) return;
  const popup = previewBill ? window.open("", "_blank", "width=900,height=700") : null;
  if (previewBill && !popup) return showMessage("patientEditMessage", "Allow popups to preview this bill, or use Update to save it.", true);
  patientEditForm.dataset.saving = "true";
  try {
    const data = await API.request(`/api/patients/${patientId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    if ((previewBill || printBill) && data.visit) openHtmlBill(data.visit.id, printBill, popup);
    if (request !== patientEditRequest || selectedPatient?.id !== patientId) return;
    showMessage(
      "patientEditMessage",
      data.visit ? "Visit updated successfully" : "Patient updated successfully"
    );
    patientEditForm.hidden = true;
    document.getElementById("patientEditEmptyState").hidden = false;
    if (deleteSelectedPatientBtn) deleteSelectedPatientBtn.hidden = true;
    selectedPatient = null;
    showSelectedResultPatient(document.getElementById('managementSelectedPatient'), null);
    editSelectedTests = [];
    editSelectedDoctor = null;
    editSelectedAssociateObj = null;
    renderEditSelectedTests();
    renderEditSelectedDoctor();
    editSampleSourceInput.value = "lab";
    renderEditSelectedAssociate();
    await refreshAfterRegistration();
  } catch (error) {
    popup?.close();
    showMessage("patientEditMessage", error.message, true);
  } finally {
    delete patientEditForm.dataset.saving;
  }
}

patientEditForm.addEventListener("submit", savePatientEdits);
document.getElementById("generateEditedBillBtn")?.addEventListener("click", savePatientEdits);
document.getElementById("printEditedBillBtn")?.addEventListener("click", savePatientEdits);

  editDoctorSearch?.addEventListener("input", (e) => searchEditDoctors(e.target.value));

  editSampleSourceInput?.addEventListener("change", () => {
    if (editSampleSourceInput.value === "lab") {
      editAssociateSelect.value = "";
      editSelectedAssociateObj = null;
    }
    renderEditSelectedAssociate();
  });

  editAssociateSelect?.addEventListener("change", () => {
    editSelectedAssociateObj = associates.find((a) => a.id === Number(editAssociateSelect.value)) || null;
    renderEditSelectedAssociate();
  });

  document.getElementById("cancelPatientEdit").addEventListener("click", () => {
    document.getElementById("patientEditForm").hidden = true;
    document.getElementById("patientEditEmptyState").hidden = false;
    if (deleteSelectedPatientBtn) deleteSelectedPatientBtn.hidden = true;
    activePatientId = null;
    activeEditVisitId = null;
    selectedPatient = null;
    showSelectedResultPatient(document.getElementById('managementSelectedPatient'), null);
    existingVisitTestsList = [];
    originalVisitTotal = null;
    editSelectedTests = [];
    editSelectedDoctor = null;
    editSelectedAssociateObj = null;
    renderEditSelectedTests();
    renderEditSelectedDoctor();
    editSampleSourceInput.value = "lab";
    renderEditSelectedAssociate();
    showMessage("patientEditMessage", "");
    const banner = document.getElementById("editBillChangedBanner");
    if (banner) banner.hidden = true;
    const evtContainer = document.getElementById("existingVisitTests");
    if (evtContainer) evtContainer.innerHTML = "";
    reloadPatientSearch();
  });

  deleteSelectedPatientBtn?.addEventListener("click", async () => {
    if (!selectedPatient || !hasPermission("delete_patients")) return;

    const patientLabel = `${selectedPatient.name} (${selectedPatient.patient_code})`;
    if (!confirm(`Permanently delete ${patientLabel} and all linked visits, tests, results, bills, and reports? This cannot be undone.`)) {
      return;
    }

    try {
      await API.request(`/api/patients/${selectedPatient.id}`, { method: "DELETE" });
      showMessage("patientEditMessage", `Deleted ${patientLabel}`);
      document.getElementById("patientEditForm").hidden = true;
      document.getElementById("patientEditEmptyState").hidden = false;
      deleteSelectedPatientBtn.hidden = true;
      selectedPatient = null;
      showSelectedResultPatient(document.getElementById('managementSelectedPatient'), null);
      activeEditVisitId = null;
      existingVisitTestsList = [];
      originalVisitTotal = null;
      editSelectedTests = [];
      editSelectedDoctor = null;
      editSelectedAssociateObj = null;
      renderEditSelectedTests();
      renderEditSelectedDoctor();
      editSampleSourceInput.value = "lab";
      renderEditSelectedAssociate();
      await reloadPatientSearch();
      await reloadResultsVisits();
      await reloadRecentVisits();
      if (typeof loadCollectionVisits === "function") {
        await loadCollectionVisits(document.getElementById("collectionSearchInput")?.value || "");
      }
    } catch (error) {
      showMessage("patientEditMessage", error.message, true);
    }
  });

function getLocalDate() {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().split("T")[0];
}

function setDefaultDateRange() {
  const today = getLocalDate();
  document.getElementById("visitDateFrom").value = today;
  document.getElementById("visitDateTo").value = today;
  recentVisitsBusinessDate = today;
  recentVisitsUsesTodayFilter = true;
}

function refreshRecentVisitsForNewBusinessDay() {
  if (!recentVisitsUsesTodayFilter) return;

  const today = getLocalDate();
  if (today === recentVisitsBusinessDate) return;

  document.getElementById("visitDateFrom").value = today;
  document.getElementById("visitDateTo").value = today;
  recentVisitsBusinessDate = today;
  reloadRecentVisits().catch((error) => console.error("Recent visits daily refresh failed", error));
}

function startRecentVisitsBusinessDayWatcher() {
  if (recentVisitsBusinessDayWatcher) return;
  recentVisitsBusinessDayWatcher = window.setInterval(refreshRecentVisitsForNewBusinessDay, 60 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshRecentVisitsForNewBusinessDay();
  });
}

function setDefaultResultsDateRange() {
  const today = new Date();
  const oneMonthAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
  const offset = today.getTimezoneOffset() * 60000;
  
  const fromDateString = new Date(oneMonthAgo.getTime() - offset).toISOString().split("T")[0];
  const toDateString = new Date(today.getTime() - offset).toISOString().split("T")[0];
  
  const from = document.getElementById("resultsSearchDateFrom");
  const to = document.getElementById("resultsSearchDateTo");
  if (from) from.value = fromDateString;
  if (to) to.value = toDateString;
}

function setDefaultCollectionDateRange() {
  const from = document.getElementById("collectionDateFrom");
  const to = document.getElementById("collectionDateTo");
  if (from) from.value = "";
  if (to) to.value = "";
}

function getLocalDatetime() {
  const now = new Date();
  const tzOffset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - tzOffset).toISOString().slice(0, 16);
}

// Result Entry Functionality
let activeResultsVisitId = null;
let resultsVisitRequest = 0;

const resultsSearchInput = document.getElementById("resultsSearchInput");
const resultsSearchDateFrom = document.getElementById("resultsSearchDateFrom");
const resultsSearchDateTo = document.getElementById("resultsSearchDateTo");
const resultsSearchResults = document.getElementById("resultsSearchResults");
const resultsVisitDetails = document.getElementById("resultsVisitDetails");
const resultsSaveAllBtn = document.getElementById("resultsSaveAllBtn");
const resultsFinalizeBtn = document.getElementById("resultsFinalizeBtn");
const resultsPrintBtn = document.getElementById("resultsPrintBtn");
const resultsViewReportBtn = document.getElementById("resultsViewReportBtn");
const resultsNextReportBtn = document.getElementById("resultsNextReportBtn");
if (resultsNextReportBtn && !hasPermission('enter_blood_results')) resultsNextReportBtn.hidden = true;
if (resultsPrintBtn && !hasPermission("print_reports")) {
  resultsPrintBtn.style.display = "none";
}
if (resultsViewReportBtn && !hasPermission("view_reports")) {
  resultsViewReportBtn.style.display = "none";
}
const resultsMessage = document.getElementById("resultsMessage");
const resultsActions = document.getElementById("resultsActions");

async function loadResultsVisits(search = "", dateFrom = "", dateTo = "") {
  let url = `/api/visits?reportBodies=1&query=${encodeURIComponent(search)}`;
  if (dateFrom) url += `&dateFrom=${encodeURIComponent(dateFrom)}`;
  if (dateTo) url += `&dateTo=${encodeURIComponent(dateTo)}`;

  const data = await API.request(url);
  
  // Filter visits to only show those that have at least one pathology test
  // and filter the test summary string for each visit.
  const filteredVisits = data.visits
    .map(visit => {
      const testsArr = (visit.tests || "").split(", ");
      const pathTests = testsArr.filter(t => isPathologyTest(t, "")); // We don't have category here, but name check is fallback
      return { ...visit, tests: pathTests.join(", "), pathCount: pathTests.length };
    })
    .filter(visit => visit.pathCount > 0);

  if (!filteredVisits.length) {
    resultsSearchResults.innerHTML = `<div class="empty-state">No visits requiring result entry found for this period.</div>`;
    return;
  }

  resultsSearchResults.innerHTML = filteredVisits
    .map(
      (visit) => `
        <button type="button" class="list-item result-visit-option" data-visit-id="${visit.id}" data-visit-status="${escapeHtml(visit.status || '')}" style="position: relative; cursor: pointer;">
          <div style="position: absolute; top: 18px; right: 18px; width: 12px; height: 12px; border-radius: 50%; background-color: ${visit.status === 'reported' ? 'var(--primary)' : 'var(--danger)'}; box-shadow: 0 0 8px 1px ${visit.status === 'reported' ? 'var(--primary)' : 'var(--danger)'};" title="${visit.status === 'reported' ? 'Report Ready' : 'Report Not Ready'}"></div>
          <div style="padding-right: 20px;">
            <strong>${escapeHtml(visit.bill_no)} • ${escapeHtml(visit.patient_name)}</strong><br />
            <span>${escapeHtml(visit.tests || "No pathology tests")} • ${escapeHtml(visit.status)} • ${escapeHtml(formatDate(visit.created_at))}</span>
            ${visit.has_outside ? `<span class="pill" style="margin-left: 8px; background: #fff1f2; color: #e11d48; font-size: 0.7rem; padding: 2px 6px;">Contains Outside Report</span>` : ""}
          </div>
        </button>
      `
    )
    .join("");

  syncSelectedResultVisit(resultsSearchResults, activeResultsVisitId);
  resultsSearchResults.querySelectorAll("[data-visit-id]").forEach((button) => {
    button.addEventListener("click", () => {
      const loading = loadResultsVisit(button.dataset.visitId);
      const request = resultsVisitRequest;
      loading.catch(error => {
        if (request !== resultsVisitRequest) return;
        activeResultsVisitId = null; syncSelectedResultVisit(resultsSearchResults, null);
        showSelectedResultPatient(document.getElementById('resultsSelectedPatient'), null);
        resultsActions.hidden = true; resultsVisitDetails.textContent = error.message || 'Unable to load this patient.';
      });
    });
  });
}

async function loadResultsVisit(visitId) {
  const request = ++resultsVisitRequest;
  activeResultsVisitId = visitId;
  syncSelectedResultVisit(resultsSearchResults, visitId);
  showSelectedResultPatient(document.getElementById('resultsSelectedPatient'), null);
  resultsActions.hidden = true;
  document.getElementById('resultsReportDates').hidden = true;
  resultsVisitDetails.textContent = 'Loading patient details…';
  const data = await API.request(`/api/visits/${visitId}`);
  if (request !== resultsVisitRequest) return;
  showSelectedResultPatient(document.getElementById('resultsSelectedPatient'), data.visit);
  const user = getUser();
  const canViewReports = hasPermission("view_reports");

  const pathologyTests = data.tests.filter(t => isPathologyTest(t.name, t.category));

  if (pathologyTests.length === 0) {
    resultsVisitDetails.innerHTML = `<div class="empty-state">No pathology tests (Blood/Urine/Stool) found in this visit.</div>`;
    resultsActions.hidden = true;
    return;
  }

  const catalogue = await loadResultEntryCatalogue(pathologyTests);
  if (request !== resultsVisitRequest) return;
  renderReportDateControls(document.getElementById('resultsReportDates'), { display_received_at: data.visit.report_display_received_at, display_reported_at: data.visit.report_display_reported_at }, hasPermission('enter_blood_results'), data.visit);

  const canEditResult = test => hasPermission("enter_blood_results") &&
    (test.status !== "reported" || hasAccessControl("multiple_report_edit"));
  resultsVisitDetails.innerHTML = pathologyTests
    .map(
      (test) => `
        <form class="result-card" data-result-form data-visit-id="${visitId}" data-visit-test-id="${test.id}" data-test-id="${Number(test.test_id) || ""}">
          <div style="display: flex; justify-content: space-between; align-items: flex-start;">
            <div>
              ${renderReportEntryHeading(visitId, test)}
            </div>
            ${test.is_outside ? `<div class="pill" style="background: var(--danger-bg); color: var(--danger); border: 1px solid var(--danger); font-size: 0.75rem; font-weight: bold;">OUTSIDE REPORT: ${escapeHtml(test.external_lab_name || "Serum")}</div>` : ""}
          </div>
          ${test.status === "reported" ? `<div class="inline-note">Saved in the finalized report.</div>` : ""}
          <div class="stack" id="results-parameters-${test.id}"></div>
          ${renderResultAdditionalText(test, !canEditResult(test))}
          <button class="secondary-btn" type="submit" ${!canEditResult(test) ? "disabled" : ""}>
            ${test.is_outside ? "Mark as Received / Save" : "Save results"}
          </button>
        </form>
      `
    )
    .join("");

  for (const test of pathologyTests) {
    const matched = catalogue.get(test);
    const holder = document.getElementById(`results-parameters-${test.id}`);
    if (attachCultureEntry(holder, test, matched, canEditResult(test))) continue;
    holder.innerHTML = renderResultEntryFields(matched, test.results || [], test.sputum_dates, test, !canEditResult(test));

    if (!canEditResult(test)) {
      holder.querySelectorAll('input, textarea, select, button').forEach(box => { box.disabled = true; });
    }

    attachParameterCalculations(holder);
    attachUrineResultSuggestions(holder, matched, canEditResult(test));
    attachResultDefaults(holder, matched?.parameters, canEditResult(test));
  }

  resultsVisitDetails.querySelectorAll("[data-result-form]").forEach((form) => {
    attachResultAdditionalText(form);
    form.dataset.keyboardSavedSnapshot = resultFormSnapshot(form);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const keyboard = form.dataset.keyboardSaveRequested === 'true';
      delete form.dataset.keyboardSaveRequested;
      const button = form.querySelector('button[type="submit"]');
      const snapshot = resultFormSnapshot(form);
      if (button?.disabled) return;
      if (button) button.disabled = true;
      try {
        await saveResultsForm(form);
        if (resultFormSnapshot(form) === snapshot) {
          markResultFormKeyboardSaved(form);
          showMessage("resultsMessage", "Results saved");
          if (keyboard) focusNextResultAfterSave(form, resultsVisitDetails, resultsFinalizeBtn);
        } else showMessage("resultsMessage", "Saved. Changes made during saving are not yet saved.");
      } catch (error) {
        showMessage("resultsMessage", error.message, true);
      } finally { if (button) button.disabled = false; }
    });
  });

  resultsActions.hidden = false;
  resultsSaveAllBtn.disabled = !pathologyTests.some(canEditResult);
  resultsFinalizeBtn.disabled = !hasPermission("finalize_reports");
  applyFinalReportLock(resultsVisitDetails, document.getElementById('resultsReportDates'), resultsSaveAllBtn, resultsFinalizeBtn,
    data.visit.report_finalized || pathologyTests.every(test => test.status === 'reported'));
  resultsPrintBtn.disabled = !hasPermission("print_reports") || !data.visit.report_finalized;
  resultsViewReportBtn.disabled = !canViewReports || !data.visit.report_finalized;
  resultsNextReportBtn.disabled = !hasPermission('enter_blood_results') || !data.visit.report_finalized;
}

async function saveResultsForm(form) {
  validateCultureEntry(form);
  validateWidalEntry(form);
  const visitId = form.dataset.visitId || activeResultsVisitId;
  const snapshot = resultFormSnapshot(form);
  const payload = {
    visitTestId: Number(form.dataset.visitTestId),
    ...reportAdditionPayload(form),
    parameters: Array.from(form.querySelectorAll("[data-parameter-row]")).map((row) => {
      const input = row.querySelector("input:not([type=checkbox]), textarea, [data-widal-choice]");
      return {
        parameter_name: row.dataset.parameterName,
        value: input ? input.value : "",
        unit: row.dataset.unit,
        normal_range: row.dataset.range,
        manualOverride: row.dataset.manualOverride === "true",
        include_in_report: row.querySelector('[data-include-in-report]')?.checked !== false,
        value_bold: input?.dataset.valueBold === 'true',
      };
    }),
  };

  await saveResultsWithReportDates(form, visitId, payload);
  markCultureSaved(form, payload.parameters);
  markAdditionalReportDataSaved(form);
  form.querySelectorAll('[data-value-bold]').forEach(input => { input.dataset.savedValueBold = input.dataset.valueBold; });
  form.querySelectorAll('[data-parameter-row]').forEach((row, index) => {
    const box = row.querySelector('[data-include-in-report]');
    if (box) box.dataset.savedChecked = String(payload.parameters[index]?.include_in_report !== false);
    const input = row.querySelector('input:not([type=checkbox]), textarea, [data-widal-choice]');
    if (input) { input.dataset.savedResultValue = payload.parameters[index]?.value || ''; if (input.value === input.dataset.savedResultValue) input.dataset.calculationPending = 'false'; }
  });
  if (resultFormSnapshot(form) === snapshot) markResultFormKeyboardSaved(form);
}

async function reloadResultsVisits() {
  const search = resultsSearchInput.value;
  const dateFrom = resultsSearchDateFrom.value;
  const dateTo = resultsSearchDateTo.value;
  return await loadResultsVisits(search, dateFrom, dateTo);
}

resultsSearchInput.addEventListener("input", () => reloadResultsVisits());
resultsSearchDateFrom.addEventListener("change", () => reloadResultsVisits());
resultsSearchDateTo.addEventListener("change", () => reloadResultsVisits());

resultsFinalizeBtn.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.repeat && !event.isComposing) resultsFinalizeBtn.dataset.keyboardFinalize = 'true';
  else if (event.key === 'Enter' && event.repeat) event.preventDefault();
});
resultsFinalizeBtn.addEventListener("click", async () => {
  if (!activeResultsVisitId) return;
  const visitId = activeResultsVisitId;
  const reportDates = getReportDisplayDateValues(document.getElementById('resultsReportDates'));
  const dateFields = document.getElementById('resultsReportDates');
  const dateSnapshot = { receivedAt: dateFields.querySelector('[data-report-received]').value, reportedAt: dateFields.querySelector('[data-report-reported]').value };
  const keyboard = resultsFinalizeBtn.dataset.keyboardFinalize === 'true';
  delete resultsFinalizeBtn.dataset.keyboardFinalize;
  resultsFinalizeBtn.disabled = true;
  try {
    await savePendingResultAdditionalText(resultsVisitDetails, saveResultsForm, visitId, true);
    const data = await API.request(`/api/visits/${visitId}/finalize-report`, { method: "POST", body: JSON.stringify(reportDates) });
    if (String(activeResultsVisitId) !== String(visitId)) return;
    applyFinalReportLock(resultsVisitDetails, dateFields, resultsSaveAllBtn, resultsFinalizeBtn, true);
    refreshFinalizedReportDates(dateFields, data.report, dateSnapshot);
    resultsPrintBtn.disabled = !hasPermission("print_reports");
    resultsViewReportBtn.disabled = !hasPermission("view_reports");
    resultsNextReportBtn.disabled = !hasPermission('enter_blood_results');
    showMessage("resultsMessage", `Report finalized${data.doctorCreated ? ` • ${data.doctor.name} was added to Doctor Setup.` : ""}`);
    if (keyboard && !resultsViewReportBtn.disabled && resultsViewReportBtn.offsetParent !== null) resultsViewReportBtn.focus();
    reloadResultsVisits();
    loadReceptionSummary();
  } catch (error) {
    showMessage("resultsMessage", error.message, true);
  } finally { if (String(activeResultsVisitId) === String(visitId)) resultsFinalizeBtn.disabled = resultsFinalizeBtn.dataset.reportLocked === 'true' || !hasPermission('finalize_reports'); }
});

function openResultsVisitReport(shouldPrint) {
  const visitId = activeResultsVisitId;
  openPathologyReport(visitId, shouldPrint, "resultsMessage",
    () => savePendingResultAdditionalText(resultsVisitDetails, saveResultsForm, visitId),
    () => { if (String(activeResultsVisitId) === String(visitId) && !resultsNextReportBtn.disabled) resultsNextReportBtn.focus(); });
}
resultsPrintBtn.addEventListener("click", () => openResultsVisitReport(true));
resultsViewReportBtn.addEventListener("click", () => openResultsVisitReport(false));

resultsNextReportBtn.addEventListener('click', async () => {
  const next = findNextPendingResultVisit(resultsSearchResults, activeResultsVisitId);
  if (!next) { showMessage('resultsMessage', 'No more pending reports in this list.'); return; }
  resultsNextReportBtn.disabled = true;
  try {
    await loadResultsVisit(next.dataset.visitId);
    armNextReportEntry(resultsVisitDetails);
    showMessage('resultsMessage', 'Next patient selected. Press Enter to start entering results.');
  } catch (error) { showMessage('resultsMessage', error.message || 'Unable to open the next report.', true); resultsNextReportBtn.disabled = false; }
});

resultsSaveAllBtn.addEventListener("click", async () => {
  if (!activeResultsVisitId) return;
  
  const forms = resultsVisitDetails.querySelectorAll("[data-result-form]");
  if (!forms.length) {
    showMessage("resultsMessage", "No result forms to save", true);
    return;
  }

  try {
    let saved = 0;
    for (const form of forms) {
      if (form.querySelector('button[type="submit"]')?.disabled) continue;
      const visitTestId = Number(form.dataset.visitTestId);
      const parameters = Array.from(form.querySelectorAll("[data-parameter-row]")).map((row) => ({
        parameter_name: row.dataset.parameterName,
        value: row.querySelector("input:not([type=checkbox]), textarea, [data-widal-choice]")?.value || "",
        unit: row.dataset.unit,
        normal_range: row.dataset.range,
      }));

      // Only save if there are values entered
      if (parameters.some(p => p.value) || form.querySelector('[data-include-in-report]:not(:checked)') || reportAdditionsChanged(form)) {
        await saveResultsForm(form);
        saved++;
      }
    }

    if (saved > 0) {
      showMessage("resultsMessage", `${saved} test result(s) saved successfully`);
    } else {
      showMessage("resultsMessage", "No results with values to save", true);
    }
  } catch (error) {
    showMessage("resultsMessage", error.message, true);
  }
});

// Removed duplicate setDefaultResultsDateRange

const accountsDateInput = document.getElementById("accountsDate");
const refreshAccountsBtn = document.getElementById("refreshAccountsBtn");
const expenseForm = document.getElementById("expenseForm");
const expenseList = document.getElementById("expenseList");
const actualCashAmount = document.getElementById("actualCashAmount");
const actualOnlineAmount = document.getElementById("actualOnlineAmount");
let latestDailyAccounts = null;

// Removed duplicate getLocalDate

function formatPaymentMode(mode) {
  if (mode === "upi") return "UPI";
  if (mode === "card") return "Card";
  return "Cash";
}

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function renderDailyAccounts(data) {
  latestDailyAccounts = data;

  setText("accountsTotalSales", currency(data.sales?.total || 0));
  setText("accountsBillCount", `${data.sales?.billCount || 0} bills`);
  setText("accountsDuesCleared", currency(data.duesCleared?.total || 0));
  setText("accountsExpenses", currency(data.expenses?.total || 0));
  setText("accountsExpectedTotal", currency(data.expected?.total || 0));
  setText("accountsExpectedCash", currency(data.expected?.cash || 0));
  setText("accountsExpectedOnline", currency(data.expected?.online || 0));
  setText(
    "accountsCashBreakdown",
    `${currency(data.sales?.cash || 0)} sales + ${currency(data.duesCleared?.cash || 0)} dues - ${currency(data.expenses?.cash || 0)} expenses`
  );
  setText(
    "accountsOnlineBreakdown",
    `${currency(data.sales?.online || 0)} sales + ${currency(data.duesCleared?.online || 0)} dues - ${currency(data.expenses?.online || 0)} expenses`
  );

  const expenses = data.expenseRows || [];
  const dateLabel = data.date ? new Date(data.date + "T00:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric" }) : "today";
  setText("expenseCount", `${expenses.length} ${expenses.length === 1 ? "entry" : "entries"} for ${dateLabel}`);

  if (!expenses.length) {
    expenseList.innerHTML = `<div class="empty-state">No expenses entered for this date.</div>`;
  } else {
    const runningTotal = expenses.reduce((sum, e) => sum + Number(e.amount), 0);
    expenseList.innerHTML = expenses
      .map(
        (expense) => `
          <div class="list-item">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
              <div>
                <strong>${escapeHtml(expense.category || "General")}</strong>
                ${expense.vendor_name ? `<span style="color:var(--muted);font-size:0.85rem;"> &bull; ${escapeHtml(expense.vendor_name)}</span>` : ""}
                ${expense.notes ? `<div style="font-size:0.83rem;color:var(--muted);margin-top:2px;">${escapeHtml(expense.notes)}</div>` : ""}
                <div style="font-size:0.78rem;color:var(--muted);margin-top:2px;">${escapeHtml(expense.paid_from || "reception")} &bull; ${new Date(expense.created_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</div>
              </div>
              <div style="text-align:right;flex-shrink:0;">
                <strong style="font-size:1rem;">${currency(expense.amount)}</strong><br/>
                <span style="font-size:0.82rem;color:var(--muted);">${formatPaymentMode(expense.payment_mode)}</span>
              </div>
            </div>
            <div class="actions-row" style="margin-top:8px;">
              <button class="danger-btn" data-delete-expense="${expense.id}" type="button">Delete</button>
            </div>
          </div>
        `
      )
      .join("") + `<div class="list-item" style="background:var(--bg-alt);font-weight:700;display:flex;justify-content:space-between;"><span>Total Expenses</span><span>${currency(runningTotal)}</span></div>`;

    expenseList.querySelectorAll("[data-delete-expense]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!confirm("Delete this expense?")) return;
        try {
          const response = await API.request(`/api/accounts/expenses/${button.dataset.deleteExpense}`, { method: "DELETE" });
          renderDailyAccounts(response.accounts);
          await loadReceptionSummary();
          showMessage("expenseMessage", "Expense deleted.");
        } catch (error) {
          showMessage("expenseMessage", error.message, true);
        }
      });
    });
  }

  updateAccountVariance();
}

async function loadDailyAccounts() {
  if (getUser()?.role !== "receptionist" || !accountsDateInput) return;

  const date = accountsDateInput.value || getLocalDate();
  accountsDateInput.value = date;

  try {
    const data = await API.request(`/api/accounts/daily?date=${encodeURIComponent(date)}`);
    renderDailyAccounts(data);
  } catch (error) {
    showMessage("expenseMessage", error.message, true);
  }
}

function updateAccountVariance() {
  if (!latestDailyAccounts) return;

  const hasActuals = actualCashAmount.value || actualOnlineAmount.value;
  if (!hasActuals) {
    setText("cashVariance", currency(0));
    setText("onlineVariance", currency(0));
    setText("totalVariance", currency(0));
    setText("accountsCheckMessage", "");
    return;
  }

  const actualCash = Number(actualCashAmount.value || 0);
  const actualOnline = Number(actualOnlineAmount.value || 0);
  const cashDifference = actualCash - Number(latestDailyAccounts.expected?.cash || 0);
  const onlineDifference = actualOnline - Number(latestDailyAccounts.expected?.online || 0);
  const totalDifference = cashDifference + onlineDifference;

  setText("cashVariance", currency(cashDifference));
  setText("onlineVariance", currency(onlineDifference));
  setText("totalVariance", currency(totalDifference));

  setText("accountsCheckMessage", hasActuals && totalDifference === 0 ? "Balanced" : "");
}

function initializeAccounts() {
  if (!accountsDateInput) return;

  accountsDateInput.value = getLocalDate();
  refreshAccountsBtn.addEventListener("click", () => loadDailyAccounts());
  accountsDateInput.addEventListener("change", () => loadDailyAccounts());
  actualCashAmount.addEventListener("input", updateAccountVariance);
  actualOnlineAmount.addEventListener("input", updateAccountVariance);

  expenseForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    try {
      // Preserve selected date before form.reset() clears all inputs
      const selectedDate = accountsDateInput.value || getLocalDate();

      const response = await API.request("/api/accounts/expenses", {
        method: "POST",
        body: JSON.stringify({
          expenseDate: selectedDate,
          amount: Number(document.getElementById("expenseAmount").value || 0),
          paymentMode: document.getElementById("expensePaymentMode").value,
          paidFrom: document.getElementById("expensePaidFrom").value,
          category: document.getElementById("expenseCategory").value.trim(),
          vendorId: document.getElementById("expenseVendor").value || null,
          notes: document.getElementById("expenseNotes").value.trim(),
        }),
      });

      expenseForm.reset();
      // Restore the date after reset so the user stays on the same working day
      accountsDateInput.value = selectedDate;

      renderDailyAccounts(response.accounts);
      await loadReceptionSummary();
      showMessage("expenseMessage", "Expense added.");
    } catch (error) {
      showMessage("expenseMessage", error.message, true);
    }
  });

  const saveAccountCheckBtn = document.getElementById("saveAccountCheckBtn");
  if (saveAccountCheckBtn) {
    saveAccountCheckBtn.addEventListener("click", async () => {
      if (!latestDailyAccounts) {
        showMessage("accountsSubmitMessage", "Load accounts first before saving.", true);
        return;
      }

      const cashCounted = Number(actualCashAmount.value || 0);
      const onlineCounted = Number(actualOnlineAmount.value || 0);
      const cashExpected = Number(latestDailyAccounts.expected?.cash || 0);
      const onlineExpected = Number(latestDailyAccounts.expected?.online || 0);
      const totalExpected = Number(latestDailyAccounts.expected?.total || 0);
      const cashVariance = cashCounted - cashExpected;
      const onlineVariance = onlineCounted - onlineExpected;
      const totalVariance = cashVariance + onlineVariance;

      try {
        await API.request("/api/accounts/submit", {
          method: "POST",
          body: JSON.stringify({
            submissionDate: accountsDateInput.value || getLocalDate(),
            cashExpected,
            onlineExpected,
            totalExpected,
            cashCounted,
            onlineCounted,
            cashVariance,
            onlineVariance,
            totalVariance,
          }),
        });
        showMessage("accountsSubmitMessage", "Account check saved successfully.");
      } catch (error) {
        showMessage("accountsSubmitMessage", error.message, true);
      }
    });
  }
}



async function loadVendorsForExpenses() {
  const select = document.getElementById("expenseVendor");
  if (!select) return;
  try {
    const data = await API.request("/api/accounts/vendors");
    const vendors = data.vendors || [];
    select.innerHTML = '<option value="">-- No vendor --</option>' + 
      vendors.map(v => `<option value="${v.id}">${v.name}</option>`).join("");
  } catch (error) {
    console.error("Error loading vendors:", error);
  }
}

async function loadReceptionSummary() {
  if (!["receptionist", "admin", "superadmin", "manager"].includes(getUser()?.role)) return;
  try {
    document.getElementById("receptionistStatsGrid").style.display = "grid";
    const data = await API.request("/api/visits/reception-summary");
    document.getElementById("summaryLabBills").textContent = data.labBills || 0;
    document.getElementById("summaryTotalSales").textContent = currency(data.totalSales || 0);
    document.getElementById("summaryTotalMoney").textContent = currency(data.totalDuesCleared ?? data.totalMoney ?? 0);
  } catch (error) {
    console.error("Error loading summary:", error);
  }
}

// Collection & Delivery Logic
const collectionSearchInput = document.getElementById("collectionSearchInput");
const collectionDateFrom = document.getElementById("collectionDateFrom");
const collectionDateTo = document.getElementById("collectionDateTo");
const collectionList = document.getElementById("collectionList");
const paymentForm = document.getElementById("paymentForm");
const paymentVisitDetails = document.getElementById("paymentVisitDetails");
const paymentVisitId = document.getElementById("paymentVisitId");
const paymentAmount = document.getElementById("paymentAmount");
const paymentDiscount = document.getElementById("paymentDiscount");
const paymentBalancePreview = document.getElementById("paymentBalancePreview");
const paymentMessage = document.getElementById("paymentMessage");

function updatePaymentBalancePreview(adjustAmount = false) {
  const dueCents = Math.round(Number(paymentForm.dataset.currentDue || 0) * 100);
  const discountCents = Math.round(Number(paymentDiscount.value || 0) * 100);
  const availableCents = Math.max(0, dueCents - discountCents);
  paymentDiscount.max = (dueCents / 100).toFixed(2);
  paymentAmount.max = (availableCents / 100).toFixed(2);
  if (adjustAmount && Number(paymentAmount.value || 0) * 100 > availableCents) {
    paymentAmount.value = (availableCents / 100).toFixed(2);
  }
  const amountCents = Math.round(Number(paymentAmount.value || 0) * 100);
  paymentBalancePreview.textContent = discountCents > dueCents || amountCents + discountCents > dueCents
    ? `Payment and discount cannot exceed the outstanding ${currency(dueCents / 100)}.`
    : `Outstanding ${currency(dueCents / 100)} − discount ${currency(discountCents / 100)} − collected ${currency(amountCents / 100)} = remaining ${currency((dueCents - discountCents - amountCents) / 100)}.`;
}

paymentDiscount.addEventListener("input", () => updatePaymentBalancePreview(true));
paymentAmount.addEventListener("input", () => updatePaymentBalancePreview());

collectionList.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;

  const billPreviewButton = event.target.closest("[data-bill-preview]");
  if (billPreviewButton && collectionList.contains(billPreviewButton)) {
    openHtmlBill(billPreviewButton.dataset.billPreview, false);
    return;
  }

  const billPrintButton = event.target.closest("[data-bill-print]");
  if (billPrintButton && collectionList.contains(billPrintButton)) {
    openHtmlBill(billPrintButton.dataset.billPrint, true);
  }
});

async function loadCollectionVisits(search = "", dateFrom = "", dateTo = "") {
  let url = `/api/visits?all=1&due=1&query=${encodeURIComponent(search)}`;
  if (dateFrom) url += `&dateFrom=${encodeURIComponent(dateFrom)}`;
  if (dateTo) url += `&dateTo=${encodeURIComponent(dateTo)}`;
  
  const data = await API.request(url);
  
  const relevantVisits = data.visits.filter((visit) => Number(visit.amount_due || 0) > 0);

  if (!relevantVisits.length) {
    collectionList.innerHTML = `<div class="empty-state">No matching visits found with outstanding amounts.</div>`;
    return;
  }

  const canManageBilling = hasPermission("manage_billing");
  const canCollectPayments = hasPermission("collect_due_payments");
  const canIssueRefunds = (isAdministrativeRole(getUser()?.role) || getUser()?.role === "receptionist") && canManageBilling;

  collectionList.innerHTML = relevantVisits
    .map(
      (visit) => `
        <div class="list-item" style="position: relative;">
          <div style="position: absolute; top: 18px; right: 18px; width: 12px; height: 12px; border-radius: 50%; background-color: ${visit.status === 'reported' ? 'var(--primary)' : 'var(--danger)'}; box-shadow: 0 0 8px 1px ${visit.status === 'reported' ? 'var(--primary)' : 'var(--danger)'};" title="${visit.status === 'reported' ? 'Report Ready' : 'Report Not Ready'}"></div>
          <div style="padding-right: 20px;">
            <strong>${escapeHtml(visit.bill_no)} &bull; ${escapeHtml(visit.patient_name)}</strong><br />
            <span>${escapeHtml(visit.tests || "No tests")} &bull; Due: <strong>${currency(visit.amount_due)}</strong></span>
          </div>
          <div class="actions-row">
            ${canManageBilling ? `<button class="secondary-btn" data-bill-preview="${visit.id}" type="button">Preview Bill</button>` : ""}
            ${canManageBilling ? `<button class="ghost-btn" data-bill-print="${visit.id}" type="button">Print Bill</button>` : ""}
            ${visit.amount_due > 0 && canCollectPayments ? `<button class="primary-btn" data-collect-payment="${visit.id}" data-due="${visit.amount_due}" data-bill="${escapeHtml(visit.bill_no)}" data-patient="${escapeHtml(visit.patient_name)}" type="button">Collect Due</button>` : ""}
            ${visit.amount_paid > 0 && canIssueRefunds ? `<button class="ghost-btn" data-issue-refund="${visit.id}" data-bill="${escapeHtml(visit.bill_no)}" data-patient="${escapeHtml(visit.patient_name)}" data-paid="${visit.amount_paid}" type="button">Refund</button>` : ""}
          </div>
        </div>
      `
    )
    .join("");

  collectionList.querySelectorAll("[data-collect-payment]").forEach((button) => {
    button.addEventListener("click", () => {
      paymentForm.hidden = false;
      refundForm.hidden = true;
      paymentVisitId.value = button.dataset.collectPayment;
      paymentForm.dataset.currentDue = button.dataset.due;
      paymentAmount.value = button.dataset.due;
      paymentDiscount.value = "0";
      updatePaymentBalancePreview();
      paymentVisitDetails.textContent = `${button.dataset.patient} (Bill: ${button.dataset.bill}) - Due: ${currency(button.dataset.due)}`;
      paymentMessage.textContent = "";
      paymentForm.scrollIntoView({ behavior: "smooth" });
    });
  });

  collectionList.querySelectorAll("[data-issue-refund]").forEach((button) => {
    button.addEventListener("click", () => {
      refundForm.hidden = false;
      paymentForm.hidden = true;
      document.getElementById("refundVisitId").value = button.dataset.issueRefund;
      document.getElementById("refundBillNo").value = button.dataset.bill;
      document.getElementById("refundAmount").value = "";
      document.getElementById("refundNote").value = "";
      document.getElementById("refundVisitDetails").textContent = `${button.dataset.patient} (Bill: ${button.dataset.bill}) — Paid: ${currency(button.dataset.paid)}`;
      document.getElementById("refundMessage").textContent = "";
      refundForm.scrollIntoView({ behavior: "smooth" });
    });
  });

}

const reportsSearchInput = document.getElementById("reportsSearchInput");
const reportsDateFrom = document.getElementById("reportsDateFrom");
const reportsDateTo = document.getElementById("reportsDateTo");
const reportsList = document.getElementById("reportsList");

async function loadReportVisits(search = "", dateFrom = "", dateTo = "") {
  let url = `/api/visits?all=1&status=reported&reportBodies=1&query=${encodeURIComponent(search)}`;
  if (dateFrom) url += `&dateFrom=${encodeURIComponent(dateFrom)}`;
  if (dateTo) url += `&dateTo=${encodeURIComponent(dateTo)}`;

  const data = await API.request(url);
  const finalizedVisits = (data.visits || []).filter((visit) => visit.status === "reported");
  if (!finalizedVisits.length) {
    reportsList.innerHTML = `<div class="empty-state">No finalized reports match this search.</div>`;
    return;
  }

  const canViewReports = hasPermission("view_reports");
  const canPrintReports = hasPermission("print_reports");
  reportsList.innerHTML = finalizedVisits.map((visit) => `
    <div class="list-item" style="position: relative;">
      <div style="position: absolute; top: 18px; right: 18px; width: 12px; height: 12px; border-radius: 50%; background-color: var(--primary); box-shadow: 0 0 8px 1px var(--primary);" title="Report Ready"></div>
      <div style="padding-right: 20px;">
        <strong>${escapeHtml(visit.bill_no)} &bull; ${escapeHtml(visit.patient_name)}</strong><br />
        ${visit.reportBodies?.length ? `
          <fieldset class="report-body-options" data-report-options>
            <legend>Include in view and print</legend>
            ${visit.reportBodies.map(test => renderReportBodyChoice(visit.id, test, true)).join("")}
          </fieldset>` : `<span>${escapeHtml(visit.tests || "No tests")} &bull; Finalized report ready</span>`}
      </div>
      <div class="actions-row">
        ${canViewReports ? `<button class="primary-btn" data-view-report="${visit.id}" type="button">View Report</button>` : ""}
        ${canPrintReports ? `<button class="ghost-btn" data-print-report="${visit.id}" type="button">Print Report</button>` : ""}
      </div>
    </div>
  `).join("");

  reportsList.querySelectorAll("[data-view-report]").forEach((button) => {
    button.addEventListener("click", () => openPathologyReport(button.dataset.viewReport, false, "reportsMessage"));
  });
  reportsList.querySelectorAll("[data-print-report]").forEach((button) => {
    button.addEventListener("click", () => openPathologyReport(button.dataset.printReport, true, "reportsMessage"));
  });
}

document.getElementById("cancelPaymentBtn").addEventListener("click", () => {
  paymentForm.hidden = true;
  paymentVisitId.value = "";
  paymentAmount.value = "";
  paymentDiscount.value = "0";
  delete paymentForm.dataset.currentDue;
  paymentBalancePreview.textContent = "";
});

paymentForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const visitId = paymentVisitId.value;
  const amount = Number(paymentAmount.value);
  const discount = Number(paymentDiscount.value || 0);
  const mode = document.getElementById("paymentCollectionMode").value;

  const dueCents = Math.round(Number(paymentForm.dataset.currentDue || 0) * 100);
  const amountCents = Math.round(amount * 100);
  const discountCents = Math.round(discount * 100);
  if (!visitId || !Number.isFinite(amount) || !Number.isFinite(discount)
    || amount < 0 || discount < 0 || amountCents + discountCents <= 0
    || amountCents + discountCents > dueCents) {
    showMessage("paymentMessage", "Enter a valid payment and discount within the outstanding amount.", true);
    return;
  }

  const canPrintCollectedBill = hasPermission("manage_billing");
  const popup = canPrintCollectedBill ? window.open("", "_blank") : null;
  if (popup) popup.document.write("Processing payment...");

  try {
    await API.request(`/api/visits/${visitId}/payment`, {
      method: "PATCH",
      body: JSON.stringify({ amountPaid: amount, discount, paymentMode: mode }),
    });

    showMessage("paymentMessage", amount > 0 ? "Due updated successfully." : "Discount applied successfully.");
    paymentForm.hidden = true;
    paymentVisitId.value = "";
    paymentAmount.value = "";
    paymentDiscount.value = "0";
    delete paymentForm.dataset.currentDue;
    paymentBalancePreview.textContent = "";
    
    // Reload lists
    loadCollectionVisits(collectionSearchInput.value.trim(), collectionDateFrom.value, collectionDateTo.value);
    reloadRecentVisits();
    loadReceptionSummary();
    loadDailyAccounts();

    if (canPrintCollectedBill) openHtmlBill(visitId, true, popup);
  } catch (error) {
    if (popup) popup.close();
    showMessage("paymentMessage", error.message, true);
  }
});

// Refund form wiring
const refundForm = document.getElementById("refundForm");

document.getElementById("cancelRefundBtn").addEventListener("click", () => {
  refundForm.hidden = true;
});

refundForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const billNo = document.getElementById("refundBillNo").value;
  const amount = Number(document.getElementById("refundAmount").value);
  const mode = document.getElementById("refundPaymentMode").value;
  const note = document.getElementById("refundNote").value.trim();

  if (!amount || amount <= 0) {
    showMessage("refundMessage", "Enter a valid refund amount.", true);
    return;
  }

  try {
    await API.request("/api/accounts/expenses", {
      method: "POST",
      body: JSON.stringify({
        expenseDate: getLocalDate(),
        amount,
        paymentMode: mode,
        paidFrom: "reception",
        category: "Patient Refund",
        notes: `Bill ${billNo}${note ? " — " + note : ""}`,
      }),
    });

    showMessage("refundMessage", "Refund logged successfully. It will appear in today's Financial Report.");
    document.getElementById("refundAmount").value = "";
    document.getElementById("refundNote").value = "";
    loadDailyAccounts();
    loadReceptionSummary();
  } catch (error) {
    showMessage("refundMessage", error.message, true);
  }
});

async function reloadCollectionVisits() {
  const search = collectionSearchInput.value.trim();
  const dateFrom = collectionDateFrom.value;
  const dateTo = collectionDateTo.value;
  return await loadCollectionVisits(search, dateFrom, dateTo);
}

collectionSearchInput.addEventListener("input", reloadCollectionVisits);
collectionDateFrom.addEventListener("change", reloadCollectionVisits);
collectionDateTo.addEventListener("change", reloadCollectionVisits);

async function reloadReportVisits() {
  return await loadReportVisits(
    reportsSearchInput.value.trim(),
    reportsDateFrom.value,
    reportsDateTo.value
  );
}

reportsSearchInput.addEventListener("input", reloadReportVisits);
reportsDateFrom.addEventListener("change", reloadReportVisits);
reportsDateTo.addEventListener("change", reloadReportVisits);

// Removed duplicate setDefaultCollectionDateRange

// -- Price Inquiry ----------------------------------------------------------
function mapToInquiryCategory(test) {
  const cat = (test.category || "").toUpperCase();
  const name = (test.name || "").toUpperCase();
  
  if (cat === "MRI") return "MRI";
  if (cat === "CT SCAN") return "CT Scan";
  
  // USG detection
  if (name.includes("USG") || name.includes("ULTRASOUND") || name.includes("SONO")) return "USG";
  if (cat.includes("RADIOLOGY") || cat.includes("IMAGING")) {
    if (name.includes("USG") || name.includes("ULTRASOUND")) return "USG";
    if (cat === "CT SCAN") return "CT Scan";
    if (cat === "MRI") return "MRI";
  }

  // Outside categories (Biopsy, Histopathology, Specialized tests)
  const outsideCats = ["BIOPSY", "HISTOPATHOLOGY", "CYTOLOGY", "GENETICS", "MOLECULAR", "MICROBIOLOGY"];
  if (outsideCats.some(oc => cat.includes(oc))) return "Outside";
  if (name.includes("OUTSIDE")) return "Outside";

  // Blood categories
  const bloodCats = ["HEMATOLOGY", "HAEMATOLOGY", "BIOCHEMISTRY", "SEROLOGY", "HORMONES", "ELECTROLYTES", "ENDOCRINOLOGY", "IMMUNOLOGY", "CHEMISTRY", "CLINICAL PATHOLOGY", "PROFILE"];
  if (bloodCats.some(bc => cat.includes(bc))) return "Blood";

  return "Blood"; // Fallback
}


let priceInquiryTests = [];
let priceInquiryQuote = [];
let priceInquiryInitialized = false;

async function initPriceInquiry() {
  try {
    const data = await API.request("/api/tests?query=&summary=1");
    priceInquiryTests = (data.tests || []).map(t => ({
      ...t,
      inquiryCategory: mapToInquiryCategory(t)
    }));

    const categories = ["Blood", "Outside", "CT Scan", "USG", "MRI"];
    const catSelect = document.getElementById("priceInquiryCategory");
    if (catSelect) {
      const selectedCategory = catSelect.value;
      catSelect.innerHTML = '<option value="">All Categories</option>' +
        categories.map(c => `<option value="${c}">${c}</option>`).join("");
      catSelect.value = categories.includes(selectedCategory) ? selectedCategory : "";
    }

    if (!priceInquiryInitialized) {
      priceInquiryInitialized = true;

      if (catSelect) catSelect.addEventListener("change", renderPriceInquiryList);

      const searchInput = document.getElementById("priceInquirySearch");
      if (searchInput) searchInput.addEventListener("input", renderPriceInquiryList);

      const tabGroup = document.getElementById("priceInquiryTabGroup");
      if (tabGroup) {
        tabGroup.querySelectorAll(".tab-btn").forEach(btn => {
          btn.addEventListener("click", () => setPriceInquiryMode(btn.dataset.priceTab));
        });
      }

      const outsideAddBtn = document.getElementById("addPriceInquiryOutsideTestBtn");
      if (outsideAddBtn) outsideAddBtn.addEventListener("click", addPriceInquiryOutsideTest);

      const clearBtn = document.getElementById("clearQuoteBtn");
      if (clearBtn) clearBtn.addEventListener("click", () => {
        priceInquiryQuote = [];
        renderQuoteList();
      });

      const copyBtn = document.getElementById("copyQuoteBtn");
      if (copyBtn) copyBtn.addEventListener("click", copyQuoteToClipboard);
    }
  } catch (err) {
    console.error("Error initializing price inquiry:", err);
  }

  renderPriceInquiryList();
  renderQuoteList();
}

let priceInquiryMode = "inlab";

function setPriceInquiryMode(mode) {
  priceInquiryMode = mode;
  document.querySelectorAll("#priceInquiryTabGroup .tab-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.priceTab === mode);
  });
  const inlabContent = document.getElementById("inlabInquiryContent");
  const outsideContent = document.getElementById("outsideInquiryContent");
  if (inlabContent) inlabContent.hidden = mode !== "inlab";
  if (outsideContent) outsideContent.hidden = mode !== "outside";
  if (mode === "inlab") renderPriceInquiryList();
}

function addPriceInquiryOutsideTest() {
  const nameInput = document.getElementById("priceInquiryOutsideTestName");
  const priceInput = document.getElementById("priceInquiryOutsideTestPrice");
  const labInput = document.getElementById("priceInquiryOutsideLabName");
  if (!nameInput || !priceInput || !labInput) return;

  const name = nameInput.value.trim();
  const price = Number(priceInput.value || 0);
  const outsideLab = labInput.value.trim() || "Outside";

  if (!name || price <= 0) {
    alert("Please enter a valid outside test name and price.");
    return;
  }

  priceInquiryQuote.push({
    id: `custom-${Date.now()}-${Math.random()}`,
    name,
    code: "OUTSIDE",
    category: outsideLab,
    price,
    isCustom: true,
    outsideLab
  });

  nameInput.value = "";
  priceInput.value = "";
  renderQuoteList();
}

function renderPriceInquiryList() {
  const catEl = document.getElementById("priceInquiryCategory");
  const searchEl = document.getElementById("priceInquirySearch");
  const list = document.getElementById("priceInquiryList");
  if (!list || !catEl || !searchEl) return;

  const category = catEl.value;
  const candidates = category ? priceInquiryTests.filter(t => t.inquiryCategory === category) : priceInquiryTests;
  const filtered = searchCatalogue(candidates, searchEl.value);
  
  renderCatalogueList(list, filtered, t => `
    <div class="list-item">
      <div>
        <strong>${escapeHtml(catalogueDisplayName(t))}</strong> (${escapeHtml(t.code || "-")})<br/>
        <span>${escapeHtml(t.category)} • <strong>${currency(t.price)}</strong></span>
      </div>
      <button class="secondary-btn" data-add-to-quote="${t.id}">Add to Quote</button>
    </div>
  `);
}

document.getElementById("priceInquiryList")?.addEventListener("click", event => {
  const button = event.target.closest("[data-add-to-quote]");
  if (!button) return;
  const test = priceInquiryTests.find(t => t.id === Number(button.dataset.addToQuote));
  if (test) {
    priceInquiryQuote.push(test);
    renderQuoteList();
  }
});

function renderQuoteList() {
  const list = document.getElementById("quoteList");
  const totalEl = document.getElementById("quoteTotal");
  const countEl = document.getElementById("quoteCount");
  if (!list || !totalEl || !countEl) return;
  
  if (priceInquiryQuote.length === 0) {
    list.innerHTML = '<div class="empty-state">Add tests from the left to calculate total quote.</div>';
    totalEl.textContent = currency(0);
    countEl.textContent = "0 tests selected";
    return;
  }
  
  list.innerHTML = priceInquiryQuote.map((t, index) => `
    <div class="list-item">
      <div>
        <strong>${escapeHtml(t.name)}</strong><br/>
        <span>${escapeHtml(t.isCustom ? `Outside ${t.outsideLab || "Lab"}` : `${t.category || "Lab"}`)} • ${currency(t.price)}</span>
      </div>
      <button class="ghost-btn" data-remove-quote="${index}">&times;</button>
    </div>
  `).join("");
  
  const total = priceInquiryQuote.reduce((s, t) => s + Number(t.price), 0);
  totalEl.textContent = currency(total);
  countEl.textContent = priceInquiryQuote.length + " tests selected";
  
  list.querySelectorAll("[data-remove-quote]").forEach(btn => {
    btn.addEventListener("click", () => {
      priceInquiryQuote.splice(Number(btn.dataset.removeQuote), 1);
      renderQuoteList();
    });
  });
}

function copyQuoteToClipboard() {
  if (priceInquiryQuote.length === 0) return;
  const total = priceInquiryQuote.reduce((s, t) => s + Number(t.price), 0);
  const text = `Test Quote:\n${priceInquiryQuote.map(t => `- ${t.name}: ${currency(t.price)}`).join("\n")}\nTotal: ${currency(total)}`;
  navigator.clipboard.writeText(text).then(() => alert("Quote copied to clipboard!")).catch(err => console.error("Failed to copy quote", err));
}


(async function init() {
  try {
    if (receptionAccessPending) return;
    if (window.location.hash === "" || window.location.hash === "#") {
      const role = getUser()?.role;
      const diagnosticRoles = [
        "usg_technician", "mri_technician", "ct_technician", "xray_technician", "ncv_technician",
        "pft_technician", "cardiology_technician", "uroflowmetry_technician", "eeg_technician", "endoscopy_technician",
        "diagnostic_technician",
      ];
      window.location.hash = role === "blood_sample_technician" || diagnosticRoles.includes(role)
        ? "#technician-overview"
        : role === "na" && hasPermission("manage_billing")
        ? "#billing"
        : role === "na" && hasPermission("collect_due_payments")
          ? "#due-collection"
          : role === "na" && hasAccessControl("edit_patient_details")
            ? "#patient-management"
            : "#new-visit";
    }

    if (newPatientBillingHistoryCard) {
      newPatientBillingHistoryCard.hidden = getUser()?.role !== "receptionist";
    }
    initializeAccounts();
    renderSelectedDoctor();
    renderSelectedTests();
    renderEditSelectedTests();
    renderGeneratedBillActions();
    
    syncRegistrationDateAccess();

    setDefaultDateRange();
    startRecentVisitsBusinessDayWatcher();
    setDefaultResultsDateRange();
    setDefaultCollectionDateRange();
    // Navigation loads the visible workspace. Avoid loading every hidden
    // patient list and then loading the active list a second time at startup.
    initializeNavigation();
    
    // loadAssociates called at top level
    
    loadVendorsForExpenses().catch(e => console.error("Vendors load failed", e));
  } catch (err) {
    console.error("Initialization error:", err);
  }
})();
