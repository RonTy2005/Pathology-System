const bwipjs = require("bwip-js");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildQrCodeDataUrl } = require("./qrCode");
const { RICH_PREFIX, sanitizeMarkup, letterheadLayout, wrapLetterheadPrintContent, buildImagingPatientHeader } = require("../../frontend/scripts/imaging-report-content");
const letterheadStyles = readFileSync(join(__dirname, "../../frontend/styles/imaging-report-letterhead.css"), "utf8");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  }[character]));
}

function buildBarcodeDataUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  try {
    const svg = bwipjs.toSVG({ bcid: "code128", text, scale: 2, height: 10, includetext: true });
    return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
  } catch (_error) {
    return "";
  }
}

function getSafeReportMarkup(reportText) {
  const raw = String(reportText || "").trim();
  if (raw.startsWith(RICH_PREFIX)) return sanitizeMarkup(raw.slice(RICH_PREFIX.length));
  return escapeHtml(raw).replace(/\r?\n/g, "<br>");
}

function buildImagingTextReportHtml({ study, report, businessSettings = {}, digitalReportUrl = "", includeLetterhead = null, output = false }) {
  const qrCodeDataUrl = buildQrCodeDataUrl(digitalReportUrl);
  const barcodeDataUrl = buildBarcodeDataUrl(study.bill_no);
  const letterhead = letterheadLayout(businessSettings);
  let artwork = letterhead.artwork;
  if (output && (includeLetterhead ?? businessSettings.defaultReportIncludesLetterhead) === false) {
    artwork = "";
  } else if (!output && businessSettings.defaultReportIncludesLetterhead === false) {
    artwork = artwork.replace('class="imaging-letterhead-artwork"', 'class="imaging-letterhead-artwork imaging-letterhead-screen-only"');
  }
  const documentTitle = report.title || study.test_name || "Imaging Report";
  const patientHeader = buildImagingPatientHeader({
    study, businessName: businessSettings.businessName, qrCodeDataUrl, barcodeDataUrl,
    reportedAt: report.finalized_at || report.updated_at,
  });
  const contents = `${patientHeader}
      <article class="content">${getSafeReportMarkup(report.report_text)}</article>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(documentTitle)}</title>
    <style>
      @page { size:A4; margin:0; } *{box-sizing:border-box} body{margin:0;background:#e8efee;font-family:Arial,Helvetica,sans-serif;color:#172b2a}.page{position:relative;width:210mm;min-height:297mm;margin:0 auto;background:#fff;padding:14mm 14mm 18mm}.content{font:16px/1.5 Arial,sans-serif;overflow-wrap:anywhere}.content p{margin:0 0 .6em;orphans:3;widows:3}.content h1{font-size:1.8em}.content h2{font-size:1.45em}.content h3{font-size:1.2em}.content thead{display:table-header-group}.content tr{break-inside:avoid}.content hr[data-page-break]{border:0;border-top:1px dashed #779f97;margin:1.2em 0}.content table{border-collapse:collapse;width:100%;margin:8px 0}.content th,.content td{border:1px solid #899a98;padding:5px}@media print{body{background:#fff}.page{width:100%;min-height:0;margin:0;padding:0;box-shadow:none}.content hr[data-page-break]{visibility:hidden;height:0;border:0;margin:0;break-after:page}}
      ${letterheadStyles}
    </style></head>
    <body class="imaging-standalone-preview"><main class="page imaging-letterhead-sheet" style="${letterhead.style}">${artwork}${wrapLetterheadPrintContent(contents)}</main></body></html>`;
}

module.exports = { buildBarcodeDataUrl, buildImagingTextReportHtml };
