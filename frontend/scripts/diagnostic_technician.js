document.addEventListener("DOMContentLoaded", () => {
  const { MODALITIES, TECHNICIAN_ROLE, forTechnician } = DiagnosticModalities;
  const roles = ["admin", TECHNICIAN_ROLE, ...MODALITIES.map(({ legacyRole }) => legacyRole).filter(Boolean)];
  const user = protectPage(roles);
  if (!user) return;

  const filter = document.getElementById("diagnosticModalityFilter");
  const list = document.getElementById("diagnosticList");
  const titles = { overview: "Overview", queue: "Study Queue", "report-maker": "Prepare Reports" };
  const labels = new Map(MODALITIES.map(({ key, label }) => [key, label]));
  let allowed = [];
  let studies = [];
  let requestId = 0;

  function renderQueue() {
    const visible = studies.filter((study) => filter.value === "all" || study.modality === filter.value);
    const completed = visible.filter((study) => study.scan_done);
    const stats = {
      overviewTotal: visible.length,
      overviewDone: completed.length,
      overviewReportPending: completed.filter((study) => study.text_report_status !== "finalized").length,
      overviewFinalized: visible.filter((study) => study.text_report_status === "finalized").length,
    };
    for (const [id, count] of Object.entries(stats)) document.getElementById(id).textContent = count;

    if (!visible.length) {
      list.innerHTML = allowed.length
        ? '<div class="empty-state">No studies found for the last 48 hours.</div>'
        : '<div class="empty-state">Ask an admin to assign modalities to this account.</div>';
      return;
    }
    const escape = escapeImagingReportText;
    const fileAccess = hasPermission("view_reports") || hasPermission("manage_billing");
    list.innerHTML = visible.map((study) => `
      <div class="result-card ${study.scan_done ? "scan-done" : "scan-pending"}">
        <div class="scan-row">
          <div class="scan-row-info">
            <div class="bill-no">${escape(study.bill_no)}</div>
            <h3>${escape(study.patient_name)}</h3>
            <div class="meta">${escape(labels.get(study.modality))} &bull; ${escape(PatientAge.format(study.age, "yrs"))} &bull; ${escape(study.gender || "-")}</div>
            <div class="test-name">${escape(study.test_name)}</div>
          </div>
          <div class="scan-row-actions">
            <span class="status-pill ${study.scan_done ? "done" : "pending"}">${study.scan_done ? "Done" : "Pending"}</span>
            <button type="button" class="${study.scan_done ? "ghost-btn" : "primary-btn"}" data-scan-id="${Number(study.visit_test_id)}" data-scan-status="${study.scan_done ? "1" : "0"}">${study.scan_done ? "Mark Pending" : "Mark Done"}</button>
            ${imagingReportControls(study, { viewUploaded: fileAccess })}
          </div>
        </div>
      </div>`).join("");
    list.querySelectorAll("[data-scan-id]").forEach((button) => button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await API.request(`/api/visits/tests/${button.dataset.scanId}/scan-status`, {
          method: "PATCH",
          body: JSON.stringify({ scanDone: button.dataset.scanStatus !== "1" }),
        });
        await loadStudies();
      } catch (error) {
        alert(error.message || "Unable to update the study.");
      } finally {
        button.disabled = false;
      }
    }));
    bindImagingReportControls(list, loadStudies);
  }

  async function loadStudies() {
    const request = ++requestId;
    if (!allowed.length) return;
    try {
      const data = await API.request("/api/visits/diagnostic-queue?department=all");
      if (request !== requestId) return;
      studies = data.visits || [];
      renderQueue();
    } catch (error) {
      if (request === requestId) list.innerHTML = `<p class="message error">${escapeImagingReportText(error.message)}</p>`;
    }
  }

  function applyFilter() {
    document.body.dataset.imagingDepartment = filter.value;
    renderQueue();
    document.dispatchEvent(new CustomEvent("labshield:imaging-scope-changed", { detail: { allowed } }));
  }

  function applyUser(current) {
    requestId += 1;
    allowed = isAdministrativeRole(current.role)
      ? MODALITIES.map(({ key }) => key)
      : forTechnician(current.role, current.diagnosticModalities);
    studies = studies.filter((study) => allowed.includes(study.modality));
    const previous = filter.value;
    const options = allowed.map((key) => new Option(labels.get(key), key));
    if (allowed.length > 1) options.unshift(new Option("All assigned modalities", "all"));
    filter.replaceChildren(...options);
    filter.disabled = !allowed.length;
    if (options.some(({ value }) => value === previous)) filter.value = previous;
    document.getElementById("currentUser").textContent = current.fullName || current.username;
    applyFilter();
  }

  filter.addEventListener("change", applyFilter);
  document.addEventListener("labshield:imaging-view-changed", ({ detail }) => {
    document.getElementById("departmentHeading").textContent = titles[detail.view];
  });
  document.addEventListener("labshield:session-updated", ({ detail }) => {
    applyUser(detail.user);
    loadStudies();
  });
  document.getElementById("refreshBtn").addEventListener("click", async () => {
    const session = await refreshSessionUser().catch(() => null);
    if (session?.changed) {
      showPermissionNavigation();
      applyUser(session.user);
    } else {
      applyFilter();
    }
    await loadStudies();
  });
  window.refreshImagingQueue = loadStudies;
  applyUser(user);
  loadStudies();
});
