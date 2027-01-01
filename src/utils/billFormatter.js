const { getPatientPortalQrUrl } = require("./patientPortal");
const { formatBusinessTime } = require("../services/publicPortalAvailabilityService");
const PatientAge = require("../../frontend/scripts/patient-age");

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function money(value) {
  return Number(value || 0).toFixed(2);
}

function formatDateTime(value) {
  if (!value) return "-";
  let dateStr = String(value);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(dateStr)) {
    dateStr = dateStr.replace(" ", "T") + "Z";
  }
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return value;
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = String(date.getFullYear());
  let hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const ampm = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return `${day}/${month}/${year} at ${String(hours).padStart(2, "0")}:${minutes} ${ampm}`;
}

function numberToWords(num) {
  const ones = ["", "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE", "TEN", "ELEVEN", "TWELVE", "THIRTEEN", "FOURTEEN", "FIFTEEN", "SIXTEEN", "SEVENTEEN", "EIGHTEEN", "NINETEEN"];
  const tens = ["", "", "TWENTY", "THIRTY", "FORTY", "FIFTY", "SIXTY", "SEVENTY", "EIGHTY", "NINETY"];

  function convert(n) {
    if (n < 20) return ones[n];
    if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? ` ${ones[n % 10]}` : "");
    if (n < 1000) return `${ones[Math.floor(n / 100)]} HUNDRED${n % 100 ? ` AND ${convert(n % 100)}` : ""}`;
    if (n < 100000) return `${convert(Math.floor(n / 1000))} THOUSAND${n % 1000 ? ` ${convert(n % 1000)}` : ""}`;
    if (n < 10000000) return `${convert(Math.floor(n / 100000))} LAKH${n % 100000 ? ` ${convert(n % 100000)}` : ""}`;
    return `${convert(Math.floor(n / 10000000))} CRORE${n % 10000000 ? ` ${convert(n % 10000000)}` : ""}`;
  }

  const words = convert(Math.floor(Number(num) || 0));
  return words ? `${words} ONLY` : "ZERO ONLY";
}

function paymentSummary(visit) {
  const due = Math.max(0, Number(visit.amount_due || 0));
  const paid = Math.max(0, Number(visit.amount_paid || 0));
  if (due < 0.005) return { label: "PAID", tone: "paid" };
  if (paid > 0) return { label: "PARTIALLY PAID", tone: "partial" };
  return { label: "PAYMENT DUE", tone: "due" };
}

function buildBillHtml(billData, { sharedLinkView = false } = {}) {
  const settings = billData.businessSettings || {};
  const businessName = escapeHtml(settings.businessName || billData.businessName || "Your Diagnostic Centre");
  const address = escapeHtml(settings.address || "");
  const phone = escapeHtml(settings.phone || "");
  const email = escapeHtml(settings.email || "");
  const registrationNo = escapeHtml(settings.registrationNo || "");
  const openingTime = formatBusinessTime(settings.businessOpeningTime);
  const closingTime = formatBusinessTime(settings.businessClosingTime);
  const businessHours = openingTime && closingTime && openingTime !== closingTime
    ? ` (Business hours: ${openingTime} to ${closingTime})`
    : "";
  const logoDataUrl = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(String(settings.businessLogoDataUrl || ""))
    ? String(settings.businessLogoDataUrl)
    : "";
  const contactDetails = [phone && `+91 ${phone}`, email].filter(Boolean).join(" | ");
  const portalUrl = String(billData.patientPortalUrl || "");
  const portalQrUrl = portalUrl ? getPatientPortalQrUrl(portalUrl) : "";
  const portalStatusUrl = String(billData.patientPortalStatusUrl || "");
  const reportAvailable = billData.reportAvailable === true;
  const paymentComplete = billData.paymentComplete === true;
  const tests = billData.tests || [];
  // Leave space for the stamp on busy bills without reducing the type size.
  const rowPadding = tests.length > 18 ? ".5mm" : tests.length > 14 ? ".85mm" : "1.6mm";

  const rawDoctorName = String(billData.doctor?.name || "").trim();
  const rawDoctorSpec = String(billData.doctor?.specialization || "").trim();
  const doctorParensOpen = (rawDoctorName.match(/\(/g) || []).length > (rawDoctorName.match(/\)/g) || []).length;
  const doctorName = rawDoctorName
    ? escapeHtml(doctorParensOpen && rawDoctorSpec && rawDoctorSpec.toLowerCase() !== "general"
        ? `${rawDoctorName} - ${rawDoctorSpec}`
        : rawDoctorName)
    : "Not specified";
  const associateName = escapeHtml(billData.visit.associate_label || "Direct at facility");
  const sampleSource = String(billData.visit.sample_source || "lab").toLowerCase() === "associate"
    ? "Collected through associate"
    : "Collected at facility";
  const payment = paymentSummary(billData.visit);
  const patientCode = escapeHtml(billData.patient.patient_code || `P-${billData.patient.id || "-"}`);
  const patientAge = escapeHtml(PatientAge.format(billData.patient.age, "years"));
  const patientGender = escapeHtml(billData.patient.gender || "-");
  const patientPhone = escapeHtml(billData.patient.phone || "-");
  const paymentMode = escapeHtml(String(billData.visit.payment_mode || "Not recorded").replace(/\b\w/g, (letter) => letter.toUpperCase()));
  const billedAmount = Number(billData.visit.total || 0);

  // Allow Chromium to paginate by rendered height, including wrapped names and codes.
  const testRows = tests.map((test, testIndex) => `
      <tr>
        <td class="serial">${testIndex + 1}</td>
        <td class="service"><strong>${escapeHtml(test.name)}</strong></td>
        <td class="test-code">${escapeHtml(test.code || "-")}</td>
        <td class="amount">Rs. ${money(test.price)}</td>
      </tr>
    `).join("");

  const pagesHtml = `
      <main class="bill-slip bill-slip-full bill-slip-last">
        <div class="accent-rule"></div>
        <header class="slip-header">
          <div class="brand-block">
            <div class="brand-mark">${logoDataUrl ? `<img src="${logoDataUrl}" alt="${businessName} logo" />` : `<span>${businessName.slice(0, 1)}</span>`}</div>
            <div>
              <h1>${businessName}</h1>
              ${address ? `<p class="business-address">${address}</p>` : ""}
              ${contactDetails ? `<p>${contactDetails}</p>` : ""}
            </div>
          </div>
          <div class="slip-title">
            <span>Patient copy</span>
            <strong>Diagnostic Booking Slip / Money Receipt</strong>
            ${registrationNo ? `<small>Registration no. ${registrationNo}</small>` : ""}
          </div>
        </header>

        <section class="booking-details" aria-label="Patient and booking details">
          <div class="details-column">
            <p><b>Patient ID</b><span>${patientCode}</span></p>
            <p><b>Patient name</b><span>${escapeHtml(billData.patient.name)}</span></p>
            <p><b>Age / gender</b><span>${patientAge} / ${patientGender}</span></p>
            <p><b>Phone no.</b><span>${patientPhone}</span></p>
          </div>
          <div class="details-column">
            <p><b>Booking code</b><span>${escapeHtml(billData.visit.bill_no)}</span></p>
            <p><b>Booking date</b><span>${formatDateTime(billData.visit.created_at)}</span></p>
            <p><b>Referred by</b><span>${doctorName}</span></p>
            <p><b>Collection</b><span>${sampleSource} - ${associateName}</span></p>
          </div>
        </section>

        <table class="items-table">
          <thead>
            <tr><th class="serial">Sr.</th><th>Services booked <span class="bill-reference">${escapeHtml(billData.visit.bill_no)}</span></th><th class="test-code">Code</th><th class="amount">Charges</th></tr>
          </thead>
          <tbody>${testRows}</tbody>
        </table>

        <div class="bill-summary"><div class="bill-summary-content">
          <section class="settlement">
            <div class="receipt-notes">
              <p><b>Bill ${escapeHtml(billData.visit.bill_no)}</b> · ${patientCode}</p>
              <p><b>Amount in words:</b> Rupees ${numberToWords(billedAmount)}</p>
              <p><b>Payment mode:</b> ${paymentMode}</p>
              <p class="report-note">Reports are released after payment and technical verification.</p>
              <p class="collection-note">Please collect the report only from the lab at the scheduled time${businessHours}.</p>
            </div>
            <table class="totals-table">
              <tbody>
                ${Number(billData.visit.collection_fee || 0) > 0 ? `<tr><th>Test charges</th><td>Rs. ${money(billData.visit.subtotal)}</td></tr><tr><th>Collection fee</th><td>Rs. ${money(billData.visit.collection_fee)}</td></tr>` : ""}
                <tr><th>Gross bill</th><td>Rs. ${money(Number(billData.visit.subtotal || 0) + Number(billData.visit.collection_fee || 0))}</td></tr>
                <tr><th>Discount</th><td>Rs. ${money(billData.visit.discount)}</td></tr>
                <tr class="total-row"><th>Net bill</th><td>Rs. ${money(billData.visit.total)}</td></tr>
                <tr><th>Amount received</th><td>Rs. ${money(billData.visit.amount_paid)}</td></tr>
                <tr class="balance ${payment.tone}"><th>Balance</th><td>Rs. ${money(billData.visit.amount_due)}</td></tr>
              </tbody>
            </table>
          </section>

          <footer class="slip-footer">
            <div>
              <strong>${payment.label}</strong>
              <p>Prepared by ${escapeHtml(billData.visit.creator_name || billData.visit.creator_username || "Admin")}</p>
            </div>
            ${portalQrUrl ? `<div class="portal-qr"><img src="${escapeHtml(portalQrUrl)}" alt="Scan to view this bill" /><span>Scan to view this bill</span></div>` : ""}
            <div class="signatory"><span>For ${businessName}</span><strong>Authorised signatory</strong></div>
          </footer>
        </div></div>
      </main>
    `;

  // This panel belongs only to the public digital copy opened through the
  // bill QR code. It is deliberately outside the printable receipt and uses
  // the existing token-protected patient portal for every report action.
  const portalActionsHtml = sharedLinkView && portalStatusUrl ? `
    <section class="patient-portal-actions" aria-label="Patient report options">
      <div>
        <span class="portal-actions-eyebrow">Patient report access</span>
        <h2>Need an update on your reports?</h2>
        <p>Check the current report status here. Completed reports are available only after full payment and laboratory verification.</p>
      </div>
      <div class="patient-portal-action-buttons">
        <a class="portal-status-button" href="${escapeHtml(portalStatusUrl)}">View report status</a>
        ${reportAvailable
          ? `<a class="portal-reports-button" href="${escapeHtml(portalStatusUrl)}">View available reports</a>`
          : paymentComplete
            ? `<span class="portal-action-note">Payment received. Your reports will appear here once they are ready.</span>`
            : `<span class="portal-action-note">Reports will be available here after the bill is paid in full.</span>`}
      </div>
    </section>
  ` : "";

  return `<!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>Bill ${escapeHtml(billData.visit.bill_no)}</title>
      <style>
        :root { --ink: #172033; --muted: #536275; --line: #aac4d8; --accent: #0ea5e9; --accent-soft: #e9f8ff; --danger: #c21f39; --warn: #9a6200; }
        * { box-sizing: border-box; }
        @page { size: A4 portrait; margin: 7mm 0 8mm; }
        @page :first { margin-top: 0; }
        html, body { margin: 0; padding: 0; background: #edf3f1; }
        body { color: var(--ink); font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.35; }
        .bill-slip { width: 210mm; min-height: 297mm; padding: 5mm 8mm 8mm; background: #fff; position: relative; }
        .bill-slip-full { min-height: 297mm; }
        .accent-rule { position: absolute; top: 0; left: 0; right: 0; height: 4mm; background: var(--accent); }
        .slip-header { min-height: 31mm; display: flex; align-items: center; justify-content: space-between; gap: 7mm; padding: 1.5mm 0 3mm; border-bottom: 1px solid var(--ink); }
        .brand-block { min-width: 0; flex: 1 1 auto; display: flex; align-items: center; gap: 3mm; overflow-wrap: anywhere; }
        .brand-mark { width: 20mm; height: 20mm; overflow: hidden; background: var(--accent-soft); color: var(--accent); display: grid; place-items: center; font-size: 25px; font-weight: 800; }
        .brand-mark img { width: 100%; height: 100%; object-fit: contain; }
        .brand-mark { flex: 0 0 20mm; }
        .brand-block h1 { margin: 0; color: var(--accent); font-size: 21px; line-height: 1.05; letter-spacing: -.01em; }
        .brand-block p { margin: 1px 0 0; color: var(--muted); font-size: 11px; }
        .brand-block .business-address { color: var(--ink); font-size: 12px; font-weight: 700; line-height: 1.2; }
        .slip-title { flex: 0 1 62mm; min-width: 0; overflow-wrap: anywhere; display: flex; flex-direction: column; align-items: flex-end; text-align: right; gap: 1px; }
        .slip-title span { color: var(--accent); font-size: 10.5px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
        .slip-title strong { font-size: 16px; line-height: 1.15; text-decoration: underline; }
        .slip-title small { color: var(--muted); font-size: 10px; }
        .booking-details { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8mm; padding: 2.5mm 0; border-bottom: 1px solid var(--line); }
        .details-column { min-width: 0; }
        .details-column p { display: grid; grid-template-columns: 30mm minmax(0, 1fr); gap: 1.5mm; margin: 0 0 1px; font-size: 12.5px; }
        .details-column b { font-weight: 700; }
        .details-column b::after { content: ":"; float: right; }
        .details-column span { overflow-wrap: anywhere; }
        .bill-slip { display: flex; flex-direction: column; }
        .bill-slip > * { flex-shrink: 0; }
        .items-table thead { display: table-header-group; }
        .items-table tr, .bill-summary { break-inside: avoid; page-break-inside: avoid; }
        .bill-summary { margin-top: auto; }
        /* Keep the stamp area with the signature on the final page. The sheet
           padding (or @page margin in print) already leaves 8mm at the bottom. */
        .bill-summary-content { padding-bottom: calc(25mm - 8mm); }
        .items-table, .items-table tbody tr:last-child { break-after: avoid; }
        .bill-summary { break-before: avoid; }
        .items-table { width: 100%; border-collapse: collapse; margin-top: 2mm; table-layout: fixed; }
        .items-table th { padding: 1.6mm 1.8mm; border: 1px solid var(--line); background: #f0f0f0; color: var(--ink); font-size: 12px; font-weight: 700; text-align: left; }
        .items-table th.serial, .items-table td.serial { width: 10mm; text-align: center; }
        .items-table th.test-code, .items-table td.test-code { width: 36mm; }
        .items-table th.amount, .items-table td.amount { width: 34mm; text-align: right; }
        .items-table td { min-height: 8mm; padding: ${rowPadding} 1.8mm; border: 1px solid var(--line); vertical-align: middle; font-size: 13px; overflow-wrap: anywhere; word-break: break-word; }
        .bill-reference { float: right; font-weight: 400; color: var(--muted); overflow-wrap: anywhere; }
        .items-table td.service strong { font-size: 13px; }
        .items-table td.test-code { color: var(--muted); font-size: 11.5px; }
        .settlement { display: grid; grid-template-columns: 1fr 57mm; gap: 5mm; align-items: start; margin-top: 2.5mm; }
        .receipt-notes { padding-top: 1mm; }
        .receipt-notes p { margin: 0 0 1.5mm; font-size: 11px; }
        .receipt-notes .report-note { margin-top: 2.5mm; color: var(--muted); }
        .receipt-notes .collection-note { margin-top: 1.5mm; color: var(--ink); font-size: 11.5px; font-weight: 700; line-height: 1.25; }
        .totals-table { width: 100%; border-collapse: collapse; font-size: 12px; }
        .totals-table th, .totals-table td { padding: 1.3mm 1.7mm; border: 1px solid var(--line); text-align: left; }
        .totals-table td { text-align: right; white-space: nowrap; }
        .totals-table .total-row { background: var(--accent-soft); font-weight: 700; }
        .totals-table .balance.due { color: var(--danger); font-weight: 700; }
        .totals-table .balance.partial { color: var(--warn); font-weight: 700; }
        .slip-footer { display: grid; grid-template-columns: 1fr auto 46mm; gap: 5mm; align-items: end; margin-top: 2.5mm; padding-top: 2mm; border-top: 1px solid var(--ink); color: var(--muted); font-size: 10px; }
        .slip-footer p { margin: 1px 0 0; }
        .slip-footer strong { color: var(--accent); font-size: 11px; }
        .portal-qr { display: flex; align-items: center; gap: 2mm; max-width: 50mm; color: var(--muted); font-size: 10px; line-height: 1.15; }
        .portal-qr img { width: 24mm; height: 24mm; padding: .7mm; background: #fff; border: 1px solid var(--line); }
        .signatory { min-height: 14mm; padding-top: 6mm; border-bottom: 1px solid var(--ink); text-align: center; display: flex; flex-direction: column; gap: 1px; }
        .signatory span { color: var(--muted); font-size: 10px; }
        .signatory strong { color: var(--ink); font-size: 11px; }

        .patient-portal-actions { width: min(194mm, calc(100% - 28px)); margin: 0 auto 14mm; padding: 18px 20px; border: 1px solid #b7d9e8; border-radius: 14px; background: #fff; box-shadow: 0 7px 28px rgba(30, 30, 30, .12); display: flex; align-items: center; justify-content: space-between; gap: 20px; color: var(--ink); }
        .portal-actions-eyebrow { color: var(--accent); font-size: 11px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
        .patient-portal-actions h2 { margin: 3px 0 5px; font-size: 20px; line-height: 1.15; }
        .patient-portal-actions p { max-width: 710px; margin: 0; color: var(--muted); font-size: 13px; line-height: 1.45; }
        .patient-portal-action-buttons { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 9px; min-width: 255px; }
        .portal-status-button, .portal-reports-button { display: inline-flex; justify-content: center; align-items: center; min-height: 42px; padding: 10px 14px; border-radius: 9px; font-size: 13px; font-weight: 700; text-decoration: none; white-space: nowrap; }
        .portal-status-button { border: 1px solid #9fc5d8; background: #fff; color: #075985; }
        .portal-reports-button { border: 1px solid #0284c7; background: #0284c7; color: #fff; }
        .portal-action-note { max-width: 260px; color: var(--muted); font-size: 12px; line-height: 1.4; text-align: right; }
        @media screen {
          .bill-slip { margin: 10mm auto; box-shadow: 0 7px 28px rgba(30, 30, 30, .16); }
          .shared-link-bill { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
          .shared-link-bill .items-table td.service strong { font-size: 11px; font-weight: 600; line-height: 1.2; }
        }
        @media (max-width: 700px) { .patient-portal-actions { width: calc(100% - 22px); margin-bottom: 24px; align-items: flex-start; flex-direction: column; } .patient-portal-action-buttons { justify-content: flex-start; min-width: 0; } .portal-action-note { max-width: none; text-align: left; } }
        @media print {
          .bill-slip.bill-slip-full { min-height: 288mm; padding-bottom: 0; }
          .bill-summary-content { display: inline-block; width: 100%; vertical-align: top; }
          html, body { background: #fff; } .bill-slip { margin: 0; box-shadow: none; -webkit-print-color-adjust: exact; print-color-adjust: exact; } .patient-portal-actions { display: none !important; } }
      </style>
    </head>
    <body${sharedLinkView ? ' class="shared-link-bill"' : ""}>${pagesHtml}${portalActionsHtml}</body>
    </html>`;
}

module.exports = { buildBillHtml };
