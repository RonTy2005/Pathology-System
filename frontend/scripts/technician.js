protectPage(["blood_sample_technician", "usg_technician", "mri_technician", "ct_technician"]);

const receptionLink = document.getElementById("receptionLink");
const canOpenDueCollection = hasPermission("collect_due_payments");
const canOpenReports = hasPermission("view_reports") || hasPermission("print_reports") || hasPermission("download_reports");
if (hasPermission("manage_patients") || hasPermission("edit_patient_entries") || canOpenDueCollection || canOpenReports || hasAccessControl("edit_patient_details")) {
  receptionLink.href = hasPermission("manage_patients")
    ? "reception.html#new-visit"
    : hasPermission("edit_patient_entries")
      ? "reception.html#patient-management"
    : canOpenDueCollection
      ? "reception.html#due-collection"
      : canOpenReports
        ? "reception.html#reports"
        : "reception.html#patient-management";
  receptionLink.textContent = hasPermission("manage_patients")
    ? "Patient Registration"
    : canOpenDueCollection
      ? "Due Collection"
      : canOpenReports
        ? "Reports"
        : "Patient Management";
  receptionLink.hidden = false;
}

if (!hasPermission("enter_blood_results")) {
  const assignmentsTab = document.querySelector('[data-tab="assignments"]');
  if (assignmentsTab) assignmentsTab.style.display = 'none';
}
syncSidebarNavigationGroups();

let activeVisitId = null;
let activePatientVisitId = null;
let assignedVisitRequest = 0;
let patientVisitRequest = 0;

const visitsContainer = document.getElementById("technicianVisits");
const visitDetails = document.getElementById("visitDetails");
const saveAllResultsBtn = document.getElementById("saveAllResultsBtn");
const finalizeBtn = document.getElementById("finalizeBtn");
const printBtn = document.getElementById("printBtn");
const viewReportBtn = document.getElementById("viewReportBtn");

const patientSearchInput = document.getElementById("patientSearchInput");
const patientSearchDateFrom = document.getElementById("patientSearchDateFrom");
const patientSearchDateTo = document.getElementById("patientSearchDateTo");
const patientSearchResults = document.getElementById("patientSearchResults");
const patientVisitDetails = document.getElementById("patientVisitDetails");
const patientSaveAllResultsBtn = document.getElementById("patientSaveAllResultsBtn");
const patientFinalizeBtn = document.getElementById("patientFinalizeBtn");
const patientPrintBtn = document.getElementById("patientPrintBtn");
const patientViewReportBtn = document.getElementById("patientViewReportBtn");
const nextReportBtn = document.getElementById('nextReportBtn');
const patientNextReportBtn = document.getElementById('patientNextReportBtn');
for (const button of [nextReportBtn, patientNextReportBtn]) if (button && !hasPermission('enter_blood_results')) button.hidden = true;
for (const button of [printBtn, patientPrintBtn]) {
  if (button && !hasPermission("print_reports")) button.style.display = "none";
}
for (const button of [viewReportBtn, patientViewReportBtn]) {
  if (button && !hasPermission("view_reports")) button.style.display = "none";
}

const tabButtons = document.querySelectorAll(".tab-btn");
const tabContents = document.querySelectorAll(".technician-layout");

function switchTab(tabName) {
  tabButtons.forEach(btn => btn.classList.toggle("active", btn.dataset.tab === tabName));
  tabContents.forEach(content => {
    content.hidden = content.id !== tabName;
  });
}

tabButtons.forEach(button => {
  button.addEventListener("click", () => switchTab(button.dataset.tab));
});

async function loadAssignedVisits(search = "") {
  const data = await API.request(`/api/visits?query=${encodeURIComponent(search)}`);
  
  const filteredVisits = data.visits
    .map(visit => {
      const testsArr = (visit.tests || "").split(", ");
      const pathTests = testsArr.filter(t => isPathologyTest(t, ""));
      return { ...visit, tests: pathTests.join(", "), pathCount: pathTests.length };
    })
    .filter(visit => visit.pathCount > 0);

  visitsContainer.innerHTML = filteredVisits
    .map(
      (visit) => `
        <button class="result-btn" data-visit-id="${visit.id}" data-visit-status="${escapeHtml(visit.status || '')}" type="button">
          <strong>${visit.bill_no} • ${visit.patient_name}</strong><br />
          <span>${visit.tests || "No pathology tests"} • ${visit.status}</span>
        </button>
      `
    )
    .join("");

  visitsContainer.querySelectorAll("[data-visit-id]").forEach((button) => {
    button.addEventListener("click", () => {
      const loading = loadVisit(button.dataset.visitId); const request = assignedVisitRequest;
      loading.catch(error => {
        if (request !== assignedVisitRequest) return;
        activeVisitId = null; syncSelectedResultVisit(visitsContainer, null);
        showSelectedResultPatient(document.getElementById('assignedSelectedPatient'), null);
        visitDetails.textContent = error.message || 'Unable to load this patient.';
      });
    });
  });
  syncSelectedResultVisit(visitsContainer, activeVisitId);
}

async function loadPatientVisits(search = "", dateFrom = "", dateTo = "") {
  let url = `/api/visits?all=1&query=${encodeURIComponent(search)}`;
  if (dateFrom) url += `&dateFrom=${encodeURIComponent(dateFrom)}`;
  if (dateTo) url += `&dateTo=${encodeURIComponent(dateTo)}`;

  const data = await API.request(url);

  const filteredVisits = data.visits
    .map(visit => {
      const testsArr = (visit.tests || "").split(", ");
      const pathTests = testsArr.filter(t => isPathologyTest(t, ""));
      return { ...visit, tests: pathTests.join(", "), pathCount: pathTests.length };
    })
    .filter(visit => visit.pathCount > 0);

  patientSearchResults.innerHTML = filteredVisits
    .map(
      (visit) => `
        <button class="result-btn" data-visit-id="${visit.id}" data-visit-status="${escapeHtml(visit.status || '')}" type="button">
          <strong>${visit.bill_no} • ${visit.patient_name}</strong><br />
          <span>${visit.tests || "No pathology tests"} • ${visit.status} • ${formatDate(visit.created_at)}</span>
        </button>
      `
    )
    .join("");

  patientSearchResults.querySelectorAll("[data-visit-id]").forEach((button) => {
    button.addEventListener("click", () => {
      const loading = loadPatientVisit(button.dataset.visitId); const request = patientVisitRequest;
      loading.catch(error => {
        if (request !== patientVisitRequest) return;
        activePatientVisitId = null; syncSelectedResultVisit(patientSearchResults, null);
        showSelectedResultPatient(document.getElementById('searchSelectedPatient'), null);
        patientVisitDetails.textContent = error.message || 'Unable to load this patient.';
      });
    });
  });
  syncSelectedResultVisit(patientSearchResults, activePatientVisitId);
}

async function saveResultForm(form) {
  validateCultureEntry(form);
  validateWidalEntry(form);
  const visitId = form.dataset.visitId || activeVisitId;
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

  await API.request(`/api/visits/${visitId}/results`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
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

async function loadVisit(visitId) {
  const request = ++assignedVisitRequest;
  activeVisitId = Number(visitId);
  syncSelectedResultVisit(visitsContainer, activeVisitId);
  showSelectedResultPatient(document.getElementById('assignedSelectedPatient'), null);
  document.getElementById('assignedReportDates').hidden = true;
  visitDetails.textContent = 'Loading patient details…';
  for (const button of [saveAllResultsBtn, finalizeBtn, printBtn, viewReportBtn, nextReportBtn]) button.disabled = true;
  const data = await API.request(`/api/visits/${visitId}`);
  if (request !== assignedVisitRequest) return;
  const reportData = await API.request(`/api/visits/${visitId}/report`).catch(() => null);
  if (request !== assignedVisitRequest) return;
  showSelectedResultPatient(document.getElementById('assignedSelectedPatient'), data.visit);
  const user = getUser();

  const pathologyTests = data.tests.filter(t => isPathologyTest(t.name, t.category));

  if (pathologyTests.length === 0) {
    visitDetails.innerHTML = `<div class="empty-state">No pathology tests found.</div>`;
    return;
  }

  renderReportDateControls(document.getElementById('assignedReportDates'), reportData?.report || { display_received_at: data.visit.report_display_received_at, display_reported_at: data.visit.report_display_reported_at }, hasPermission('enter_blood_results') && hasPermission('finalize_reports'), data.visit);

  visitDetails.innerHTML = pathologyTests
    .map(
      (test) => `
        <form class="result-card" data-result-form data-visit-id="${visitId}" data-visit-test-id="${test.id}" data-test-id="${Number(test.test_id) || ""}">
          <div>
            <strong>${test.name}</strong><br />
            <span>Status: ${test.status} • Technician: ${test.technician_name || "Unassigned"}</span>
          </div>
          ${test.status === "reported" ? `<div class="inline-note">Already included in finalized report.</div>` : ""}
          <div class="stack" id="parameters-${test.id}"></div>
          ${renderResultAdditionalText(test, !hasPermission("enter_blood_results") || (test.status === "reported" && !hasAccessControl("multiple_report_edit")))}
          <button class="secondary-btn" type="submit" ${test.status === "reported" && !hasAccessControl("multiple_report_edit") ? "disabled" : ""}>Save results</button>
        </form>
      `
    )
    .join("");

  for (const test of pathologyTests) {
    const testCatalog = await API.request(`/api/tests?query=${encodeURIComponent(test.name)}&resultEntry=1`);
    if (request !== assignedVisitRequest) return;
    const matched = testCatalog.tests.find((item) => Number(item.id) === Number(test.test_id)) || testCatalog.tests.find((item) => item.name === test.name);
    const holder = document.getElementById(`parameters-${test.id}`);
    if (attachCultureEntry(holder, test, matched, hasPermission("enter_blood_results") && (test.status !== "reported" || hasAccessControl("multiple_report_edit")))) continue;
    holder.innerHTML = renderResultEntryFields(matched, test.results || [], test.sputum_dates, test,
      !hasPermission("enter_blood_results") || (test.status === "reported" && !hasAccessControl("multiple_report_edit")));

    if (!hasPermission("enter_blood_results") || (test.status === "reported" && !hasAccessControl("multiple_report_edit"))) {
      holder.querySelectorAll('[data-include-in-report], [data-semen-unit]').forEach(box => { box.disabled = true; });
    }

    attachParameterCalculations(holder);
    attachUrineResultSuggestions(holder, matched, hasPermission("enter_blood_results") && (test.status !== "reported" || hasAccessControl("multiple_report_edit")));
    attachResultDefaults(holder, matched?.parameters, hasPermission("enter_blood_results") && (test.status !== "reported" || hasAccessControl("multiple_report_edit")));
  }

  visitDetails.querySelectorAll("[data-result-form]").forEach((form) => {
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
        await saveResultForm(form);
        if (resultFormSnapshot(form) === snapshot) {
          markResultFormKeyboardSaved(form);
          showMessage("techMessage", "Results saved");
          if (keyboard) focusNextResultAfterSave(form, visitDetails, finalizeBtn);
        } else showMessage("techMessage", "Saved. Changes made during saving are not yet saved.");
      } catch (error) {
        showMessage("techMessage", error.message, true);
      } finally { if (button) button.disabled = false; }
    });
  });

  if (!hasPermission("enter_blood_results")) {
    visitDetails.querySelectorAll("button[type='submit']").forEach(btn => btn.disabled = true);
    saveAllResultsBtn.disabled = true;
  } else {
    saveAllResultsBtn.disabled = false;
  }

  finalizeBtn.style.display = "";
  finalizeBtn.disabled = !hasPermission("finalize_reports");
  applyFinalReportLock(visitDetails, document.getElementById('assignedReportDates'), saveAllResultsBtn, finalizeBtn,
    reportData?.report?.finalized || data.visit.report_finalized || pathologyTests.every(test => test.status === 'reported'));

  printBtn.disabled = !hasPermission("print_reports") || !reportData?.report?.finalized;
  viewReportBtn.disabled = !hasPermission("view_reports") || !reportData?.report;
  nextReportBtn.disabled = !hasPermission('enter_blood_results') || !reportData?.report?.finalized;
}

async function loadPatientVisit(visitId) {
  const request = ++patientVisitRequest;
  activePatientVisitId = visitId;
  syncSelectedResultVisit(patientSearchResults, activePatientVisitId);
  showSelectedResultPatient(document.getElementById('searchSelectedPatient'), null);
  document.getElementById('searchReportDates').hidden = true;
  patientVisitDetails.textContent = 'Loading patient details…';
  for (const button of [patientSaveAllResultsBtn, patientFinalizeBtn, patientPrintBtn, patientViewReportBtn, patientNextReportBtn]) button.disabled = true;
  const data = await API.request(`/api/visits/${visitId}`);
  if (request !== patientVisitRequest) return;
  const reportData = await API.request(`/api/visits/${visitId}/report`).catch(() => null);
  if (request !== patientVisitRequest) return;
  showSelectedResultPatient(document.getElementById('searchSelectedPatient'), data.visit);
  const user = getUser();

  const pathologyTests = data.tests.filter(t => isPathologyTest(t.name, t.category));

  if (pathologyTests.length === 0) {
    patientVisitDetails.innerHTML = `<div class="empty-state">No pathology tests found.</div>`;
    return;
  }

  renderReportDateControls(document.getElementById('searchReportDates'), reportData?.report || { display_received_at: data.visit.report_display_received_at, display_reported_at: data.visit.report_display_reported_at }, hasPermission('enter_blood_results') && hasPermission('finalize_reports'), data.visit);

  patientVisitDetails.innerHTML = pathologyTests
    .map(
      (test) => `
        <form class="result-card" data-result-form data-visit-id="${visitId}" data-visit-test-id="${test.id}" data-test-id="${Number(test.test_id) || ""}">
          <div>
            <strong>${test.name}</strong><br />
            <span>Status: ${test.status} • Technician: ${test.technician_name || "Unassigned"}</span>
          </div>
          ${test.status === "reported" ? `<div class="inline-note">Already included in finalized report.</div>` : ""}
          <div class="stack" id="patient-parameters-${test.id}"></div>
          ${renderResultAdditionalText(test, !hasPermission("enter_blood_results") || (test.status === "reported" && !hasAccessControl("multiple_report_edit")))}
          <button class="secondary-btn" type="submit" ${test.status === "reported" && !hasAccessControl("multiple_report_edit") ? "disabled" : ""}>Save results</button>
        </form>
      `
    )
    .join("");

  for (const test of pathologyTests) {
    const testCatalog = await API.request(`/api/tests?query=${encodeURIComponent(test.name)}&resultEntry=1`);
    if (request !== patientVisitRequest) return;
    const matched = testCatalog.tests.find((item) => Number(item.id) === Number(test.test_id)) || testCatalog.tests.find((item) => item.name === test.name);
    const holder = document.getElementById(`patient-parameters-${test.id}`);
    if (attachCultureEntry(holder, test, matched, hasPermission("enter_blood_results") && (test.status !== "reported" || hasAccessControl("multiple_report_edit")))) continue;
    holder.innerHTML = renderResultEntryFields(matched, test.results || [], test.sputum_dates, test,
      !hasPermission("enter_blood_results") || (test.status === "reported" && !hasAccessControl("multiple_report_edit")));

    if (!hasPermission("enter_blood_results") || (test.status === "reported" && !hasAccessControl("multiple_report_edit"))) {
      holder.querySelectorAll('[data-include-in-report], [data-semen-unit]').forEach(box => { box.disabled = true; });
    }

    attachParameterCalculations(holder);
    attachUrineResultSuggestions(holder, matched, hasPermission("enter_blood_results") && (test.status !== "reported" || hasAccessControl("multiple_report_edit")));
    attachResultDefaults(holder, matched?.parameters, hasPermission("enter_blood_results") && (test.status !== "reported" || hasAccessControl("multiple_report_edit")));
  }

  patientVisitDetails.querySelectorAll("[data-result-form]").forEach((form) => {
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
        await saveResultForm(form);
        if (resultFormSnapshot(form) === snapshot) {
          markResultFormKeyboardSaved(form);
          showMessage("patientTechMessage", "Results saved");
          if (keyboard) focusNextResultAfterSave(form, patientVisitDetails, patientFinalizeBtn);
        } else showMessage("patientTechMessage", "Saved. Changes made during saving are not yet saved.");
      } catch (error) {
        showMessage("patientTechMessage", error.message, true);
      } finally { if (button) button.disabled = false; }
    });
  });

  if (!hasPermission("enter_blood_results")) {
    patientVisitDetails.querySelectorAll("button[type='submit']").forEach(btn => btn.disabled = true);
    patientSaveAllResultsBtn.disabled = true;
  } else {
    patientSaveAllResultsBtn.disabled = false;
  }

  patientFinalizeBtn.style.display = "";
  patientFinalizeBtn.disabled = !hasPermission("finalize_reports");
  applyFinalReportLock(patientVisitDetails, document.getElementById('searchReportDates'), patientSaveAllResultsBtn, patientFinalizeBtn,
    reportData?.report?.finalized || data.visit.report_finalized || pathologyTests.every(test => test.status === 'reported'));

  patientPrintBtn.disabled = !hasPermission("print_reports") || !reportData?.report?.finalized;
  patientViewReportBtn.disabled = !hasPermission("view_reports") || !reportData?.report;
  patientNextReportBtn.disabled = !hasPermission('enter_blood_results') || !reportData?.report?.finalized;
}

document.getElementById("techVisitSearch").addEventListener("input", (event) => {
  loadAssignedVisits(event.target.value);
});

patientSearchInput.addEventListener("input", () => reloadPatientVisits());
patientSearchDateFrom.addEventListener("change", () => reloadPatientVisits());
patientSearchDateTo.addEventListener("change", () => reloadPatientVisits());

function reloadPatientVisits() {
  const search = patientSearchInput.value;
  const dateFrom = patientSearchDateFrom.value;
  const dateTo = patientSearchDateTo.value;
  loadPatientVisits(search, dateFrom, dateTo);
}

for (const button of [finalizeBtn, patientFinalizeBtn]) button.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.repeat && !event.isComposing) button.dataset.keyboardFinalize = 'true';
  else if (event.key === 'Enter' && event.repeat) event.preventDefault();
});
finalizeBtn.addEventListener("click", async () => {
  if (!activeVisitId) return;
  const visitId = activeVisitId;
  const reportDates = getReportDisplayDateValues(document.getElementById('assignedReportDates'));
  const dateFields = document.getElementById('assignedReportDates');
  const dateSnapshot = { receivedAt: dateFields.querySelector('[data-report-received]').value, reportedAt: dateFields.querySelector('[data-report-reported]').value };
  const keyboard = finalizeBtn.dataset.keyboardFinalize === 'true';
  delete finalizeBtn.dataset.keyboardFinalize;
  finalizeBtn.disabled = true;
  try {
    await savePendingResultAdditionalText(visitDetails, saveResultForm, visitId, true);
    const data = await API.request(`/api/visits/${visitId}/finalize-report`, { method: "POST", body: JSON.stringify(reportDates) });
    if (activeVisitId !== visitId) return;
    applyFinalReportLock(visitDetails, dateFields, saveAllResultsBtn, finalizeBtn, true);
    refreshFinalizedReportDates(dateFields, data.report, dateSnapshot);
    printBtn.disabled = !hasPermission("print_reports");
    viewReportBtn.disabled = !hasPermission("view_reports");
    nextReportBtn.disabled = !hasPermission('enter_blood_results');
    showMessage("techMessage", `Report finalized${data.doctorCreated ? ` • ${data.doctor.name} was added to Doctor Setup.` : ""}`);
    if (keyboard && !viewReportBtn.disabled && viewReportBtn.offsetParent !== null) viewReportBtn.focus();
    await loadAssignedVisits();
  } catch (error) {
    showMessage("techMessage", error.message, true);
  } finally { if (activeVisitId === visitId) finalizeBtn.disabled = finalizeBtn.dataset.reportLocked === 'true' || !hasPermission('finalize_reports'); }
});

async function printTechnicianVisit(visitId = activeVisitId) {
  if (!visitId || !hasPermission("print_reports")) return;
  try {
    await savePendingResultAdditionalText(visitDetails, saveResultForm, visitId);
    await API.request(`/api/visits/${visitId}/print`, { method: "POST" });
    openHtmlReport(visitId, true);
    showMessage("techMessage", "Report opened for printing");
  } catch (error) {
    showMessage("techMessage", error.message, true);
  }
}
printBtn.addEventListener("click", () => printTechnicianVisit());

viewReportBtn.addEventListener("click", () => {
  if (activeVisitId && hasPermission("view_reports")) {
    const visitId = activeVisitId;
    openHtmlReport(visitId, false, null, {
      beforeLoad: () => savePendingResultAdditionalText(visitDetails, saveResultForm, visitId),
      preparePreviewPrint: hasPermission('print_reports') ? () => API.request(`/api/visits/${visitId}/print`, { method: 'POST' }) : null,
      afterPreviewPrint: () => { if (String(activeVisitId) === String(visitId) && !nextReportBtn.disabled) nextReportBtn.focus(); },
    });
  }
});

patientFinalizeBtn.addEventListener("click", async () => {
  if (!activePatientVisitId) return;
  const visitId = activePatientVisitId;
  const reportDates = getReportDisplayDateValues(document.getElementById('searchReportDates'));
  const dateFields = document.getElementById('searchReportDates');
  const dateSnapshot = { receivedAt: dateFields.querySelector('[data-report-received]').value, reportedAt: dateFields.querySelector('[data-report-reported]').value };
  const keyboard = patientFinalizeBtn.dataset.keyboardFinalize === 'true';
  delete patientFinalizeBtn.dataset.keyboardFinalize;
  patientFinalizeBtn.disabled = true;
  try {
    await savePendingResultAdditionalText(patientVisitDetails, saveResultForm, visitId, true);
    const data = await API.request(`/api/visits/${visitId}/finalize-report`, { method: "POST", body: JSON.stringify(reportDates) });
    if (activePatientVisitId !== visitId) return;
    applyFinalReportLock(patientVisitDetails, dateFields, patientSaveAllResultsBtn, patientFinalizeBtn, true);
    refreshFinalizedReportDates(dateFields, data.report, dateSnapshot);
    patientPrintBtn.disabled = !hasPermission("print_reports");
    patientViewReportBtn.disabled = !hasPermission("view_reports");
    patientNextReportBtn.disabled = !hasPermission('enter_blood_results');
    showMessage("patientTechMessage", `Report finalized${data.doctorCreated ? ` • ${data.doctor.name} was added to Doctor Setup.` : ""}`);
    if (keyboard && !patientViewReportBtn.disabled && patientViewReportBtn.offsetParent !== null) patientViewReportBtn.focus();
    reloadPatientVisits();
  } catch (error) {
    showMessage("patientTechMessage", error.message, true);
  } finally { if (activePatientVisitId === visitId) patientFinalizeBtn.disabled = patientFinalizeBtn.dataset.reportLocked === 'true' || !hasPermission('finalize_reports'); }
});

async function printPatientTechnicianVisit(visitId = activePatientVisitId) {
  if (!visitId || !hasPermission("print_reports")) return;
  try {
    await savePendingResultAdditionalText(patientVisitDetails, saveResultForm, visitId);
    await API.request(`/api/visits/${visitId}/print`, { method: "POST" });
    openHtmlReport(visitId, true);
    showMessage("patientTechMessage", "Report opened for printing");
  } catch (error) {
    showMessage("patientTechMessage", error.message, true);
  }
}
patientPrintBtn.addEventListener("click", () => printPatientTechnicianVisit());

patientViewReportBtn.addEventListener("click", () => {
  if (activePatientVisitId && hasPermission("view_reports")) {
    const visitId = activePatientVisitId;
    openHtmlReport(visitId, false, null, {
      beforeLoad: () => savePendingResultAdditionalText(patientVisitDetails, saveResultForm, visitId),
      preparePreviewPrint: hasPermission('print_reports') ? () => API.request(`/api/visits/${visitId}/print`, { method: 'POST' }) : null,
      afterPreviewPrint: () => { if (String(activePatientVisitId) === String(visitId) && !patientNextReportBtn.disabled) patientNextReportBtn.focus(); },
    });
  }
});

function attachNextTechnicianReport(button, list, getVisitId, load, details, messageId) {
  button.addEventListener('click', async () => {
    const next = findNextPendingResultVisit(list, getVisitId());
    if (!next) { showMessage(messageId, 'No more pending reports in this list.'); return; }
    button.disabled = true;
    try {
      await load(next.dataset.visitId);
      armNextReportEntry(details);
      showMessage(messageId, 'Next patient selected. Press Enter to start entering results.');
    } catch (error) { showMessage(messageId, error.message || 'Unable to open the next report.', true); button.disabled = false; }
  });
}
attachNextTechnicianReport(nextReportBtn, visitsContainer, () => activeVisitId, loadVisit, visitDetails, 'techMessage');
attachNextTechnicianReport(patientNextReportBtn, patientSearchResults, () => activePatientVisitId, loadPatientVisit, patientVisitDetails, 'patientTechMessage');

saveAllResultsBtn.addEventListener("click", async () => {
  if (!activeVisitId) return;
  saveAllResultsBtn.disabled = true;
  const originalText = saveAllResultsBtn.textContent;
  saveAllResultsBtn.textContent = "Saving...";
  try {
    const forms = Array.from(visitDetails.querySelectorAll("[data-result-form]"));
    for (const form of forms) {
      const submitBtn = form.querySelector("button[type='submit']");
      if (!submitBtn.disabled) {
        await saveResultForm(form);
      }
    }
    showMessage("techMessage", "All results saved successfully");
  } catch (error) {
    showMessage("techMessage", error.message, true);
  } finally {
    saveAllResultsBtn.disabled = false;
    saveAllResultsBtn.textContent = originalText;
  }
});

patientSaveAllResultsBtn.addEventListener("click", async () => {
  if (!activePatientVisitId) return;
  patientSaveAllResultsBtn.disabled = true;
  const originalText = patientSaveAllResultsBtn.textContent;
  patientSaveAllResultsBtn.textContent = "Saving...";
  try {
    const forms = Array.from(patientVisitDetails.querySelectorAll("[data-result-form]"));
    for (const form of forms) {
      const submitBtn = form.querySelector("button[type='submit']");
      if (!submitBtn.disabled) {
        await saveResultForm(form);
      }
    }
    showMessage("patientTechMessage", "All results saved successfully");
  } catch (error) {
    showMessage("patientTechMessage", error.message, true);
  } finally {
    patientSaveAllResultsBtn.disabled = false;
    patientSaveAllResultsBtn.textContent = originalText;
  }
});

function setDefaultDateRange() {
  const today = new Date();
  const oneMonthAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
  
  const fromDateString = oneMonthAgo.toISOString().split("T")[0];
  const toDateString = today.toISOString().split("T")[0];
  
  patientSearchDateFrom.value = fromDateString;
  patientSearchDateTo.value = toDateString;
}




(async function init() {
  setDefaultDateRange();
  switchTab("patient-search");
  await loadAssignedVisits();
  await reloadPatientVisits();
})();
