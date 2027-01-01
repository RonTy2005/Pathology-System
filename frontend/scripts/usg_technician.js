document.addEventListener("DOMContentLoaded", async () => {
  const user = protectPage(["admin", "usg_technician"]);
  if (!user) return;

  // Set user info in header pill
  const currentUser = document.getElementById("currentUser");
  if (currentUser) currentUser.textContent = user.fullName || user.username;
  const usgList = document.getElementById("usgList");
  const refreshBtn = document.getElementById("refreshBtn");
  const pageHeading = document.querySelector(".page-header h1");
  const pageEyebrow = document.querySelector(".page-header .eyebrow");
  const setWorkspaceHeading = (view) => {
    const headings = {
      overview: ["USG Department", "Overview"],
      "usg-queue": ["USG Department", "USG Scan Queue"],
      "report-maker": ["USG Department", "Prepare USG Reports"],
    };
    const [eyebrow, heading] = headings[view] || headings["usg-queue"];
    if (pageEyebrow) pageEyebrow.textContent = eyebrow;
    if (pageHeading) pageHeading.textContent = heading;
  };
  document.addEventListener("labshield:imaging-view-changed", (event) => setWorkspaceHeading(event.detail?.view));
  document.querySelector('a[href="#overview"]')?.addEventListener("click", () => {
    // Common navigation swaps the local sections. Do not touch location or
    // route through a second workspace: the Overview must be instant.
    setWorkspaceHeading("overview");
  });
  document.querySelector('[data-imaging-view="queue"]')?.addEventListener("click", () => setWorkspaceHeading("usg-queue"));
  setWorkspaceHeading(window.location.hash === "#overview" ? "overview" : window.location.hash === "#report-maker" ? "report-maker" : "usg-queue");

  async function loadScans() {
    usgList.innerHTML = '<div class="loader-container"><div class="loader"></div></div>';
    try {
      const data = await API.request("/api/visits/usg-scans");
      renderScans(data.visits);
    } catch (err) {
      usgList.innerHTML = `<p class="message error">Failed to load scans: ${err.message}</p>`;
    }
  }

  function updateStats(scans) {
    const total = scans.length;
    const done = scans.filter(s => s.scan_done).length;
    const finalized = scans.filter((scan) => scan.text_report_status === "finalized").length;
    const reportPending = scans.filter((scan) => scan.scan_done && scan.text_report_status !== "finalized").length;
    const setNumber = (id, value) => {
      const element = document.getElementById(id);
      if (element) element.textContent = value;
    };
    setNumber("statTotal", total);
    setNumber("statDone", done);
    setNumber("statPending", total - done);
    setNumber("overviewTotal", total);
    setNumber("overviewDone", done);
    setNumber("overviewReportPending", reportPending);
    setNumber("overviewFinalized", finalized);
  }

  function renderScans(scans) {
    updateStats(scans);

    if (!scans.length) {
      usgList.innerHTML = '<div class="empty-state" style="text-align:center;color:var(--muted);padding:2rem;">No USG scan patients found for the last 48 hours.</div>';
      return;
    }

    usgList.innerHTML = scans.map((s, i) => `
      <div class="result-card ${s.scan_done ? 'scan-done' : 'scan-pending'}">
        <div class="scan-row">
          <div class="serial-num">${i + 1}</div>
          <div class="scan-row-info">
            <div class="bill-no">${s.bill_no}</div>
            <h3>${s.patient_name}</h3>
            <div class="meta">${escapeImagingReportText(PatientAge.format(s.age, "yrs"))} &bull; ${s.gender} &bull; Registered: ${new Date(s.created_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</div>
            <div class="test-name">${s.test_name}</div>
          </div>
          <div class="scan-row-actions">
            <span class="status-pill ${s.scan_done ? 'done' : 'pending'}">${s.scan_done ? "Done" : "Pending"}</span>
            <button
              class="${s.scan_done ? 'ghost-btn' : 'primary-btn'}"
              data-id="${s.visit_test_id}"
              data-status="${s.scan_done ? '1' : '0'}"
            >${s.scan_done ? "Mark Pending" : "Mark Done"}</button>
            ${imagingReportControls(s)}
          </div>
        </div>
      </div>
    `).join("");

    usgList.querySelectorAll("button[data-id]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.id;
        const currentStatus = btn.dataset.status === "1";
        const newStatus = !currentStatus;

        btn.disabled = true;
        btn.textContent = "Saving...";

        try {
          await API.request(`/api/visits/tests/${id}/scan-status`, {
            method: "PATCH",
            body: JSON.stringify({ scanDone: newStatus })
          });
          await loadScans();
        } catch (err) {
          alert("Failed to update: " + err.message);
          btn.disabled = false;
          btn.textContent = currentStatus ? "Mark Pending" : "Mark Done";
        }
      });
    });

    bindImagingReportControls(usgList, loadScans);
  }

  refreshBtn.addEventListener("click", loadScans);
  window.refreshImagingQueue = loadScans;

  // Initial load
  loadScans();

  // Auto-refresh every 30 seconds
  setInterval(loadScans, 30000);
});
