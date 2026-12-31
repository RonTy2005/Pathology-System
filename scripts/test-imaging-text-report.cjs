const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { ACCESS_CONTROLS, PERMISSIONS, ROLES } = require("../src/config/constants");
const testPicture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function routeRequest(router, method, routePath, req) {
  const route = router.stack.find((layer) => layer.route?.path === routePath && layer.route.methods[method])?.route;
  assert.ok(route, `${method.toUpperCase()} ${routePath} exists`);
  return new Promise((resolve, reject) => {
    let index = 0;
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      set(name, value) { this.headers = { ...this.headers, [name]: value }; return this; },
      json(data) { this.body = data; resolve(this); return this; },
    };
    function next(error) {
      if (error) return reject(error);
      const layer = route.stack[index++];
      if (!layer) return reject(new Error("Route did not send a response"));
      Promise.resolve(layer.handle(req, res, next)).catch(reject);
    }
    next();
  });
}

test('cloud snapshot retains the saved imaging doctor signature', async () => {
  const { createCloudSnapshotBuilder } = require('../src/services/cloudSnapshot');
  const { buildImagingTextReportHtml } = require('../src/utils/imagingTextReportFormatter');
  const signature = JSON.stringify({ name:'Dr Cloud', qualification:'MD', registrationNo:'42', signatureDataUrl:'data:image/png;base64,AA==' });
  const build = createCloudSnapshotBuilder({
    getBillBundle: async () => ({ patient:{name:'Test'}, visit:{patient_portal_token:'a'.repeat(43), bill_no:'B1', amount_due:0, payment_status:'paid'} }),
    getReportBundle: async () => null, getBusinessSettings: async () => ({}),
    get: async () => null,
    all: async sql => sql.includes('FROM imaging_text_reports itr') ? [{visit_test_id:1, test_name:'USG', report_text:'Findings', report_doctor_json:signature}] : [],
    buildBillHtml: () => '<p>bill</p>', buildImagingTextReportHtml,
    getPatientPortalBillUrl: () => 'https://example.com/bill', getPatientPortalUrl: () => 'https://example.com/status',
    getPatientPortalImagingTextReportUrl: () => 'https://example.com/report',
  });
  const snapshot = await build(1, 1, 'https://example.com');
  assert.match(snapshot.reports[0].html, /Dr Cloud/);
  assert.match(snapshot.reports[0].html, /data:image\/png;base64,AA==/);
});

test('report signatures support one or more selections and preserve older single-doctor reports', () => {
  const { listImagingReportDoctors, parseImagingReportDoctors, resolveImagingReportDoctors } = require('../src/services/imagingReportDoctor');
  const image = 'data:image/png;base64,AA==';
  const settings = { reportDoctorName:'Scan doctor', reportDoctorCategory:'other', reportDoctorSignatureDataUrl:image,
    additionalReportDoctors:[{name:'Another scan doctor',category:'other',signatureDataUrl:image},{name:'Blood doctor',category:'blood',signatureDataUrl:image}] };
  const options = listImagingReportDoctors(settings);
  assert.deepEqual(options.map(item => item.name), ['Scan doctor','Another scan doctor']);
  const selected = resolveImagingReportDoctors(options.map(item => item.key), null, settings);
  assert.deepEqual(selected.map(item => item.name), ['Scan doctor','Another scan doctor']);
  const legacy = JSON.stringify(selected[0]);
  assert.equal(parseImagingReportDoctors(legacy)[0].name, 'Scan doctor');
  assert.deepEqual(resolveImagingReportDoctors(['saved:0'], legacy, {}).map(item => item.name), ['Scan doctor']);
  assert.deepEqual(resolveImagingReportDoctors([], legacy, {}), []);
  assert.throws(() => resolveImagingReportDoctors(['saved:1'], legacy, {}), /no longer available/);
  const editor = fs.readFileSync(path.join(__dirname, '../frontend/scripts/imaging-report-maker.js'), 'utf8');
  assert.match(editor, /type="checkbox" data-imaging-doctor/);
});

test('signature placement survives sanitization and appears between the intended report paragraphs', () => {
  const { encodeMarkup, sanitizeStoredReport } = require('../frontend/scripts/imaging-report-content');
  const { buildImagingTextReportHtml } = require('../src/utils/imagingTextReportFormatter');
  const doctor = JSON.stringify([{name:'Dr Placement',signatureDataUrl:'data:image/png;base64,AA=='}]);
  const text = encodeMarkup('<p>First paragraph</p><hr data-imaging-signature-align="left" contenteditable="false"><p>Second paragraph</p>');
  assert.match(sanitizeStoredReport(text), /data-imaging-signature-align="left"/);
  const html = buildImagingTextReportHtml({study:{test_name:'USG'},report:{report_text:text,report_doctor_json:doctor}});
  assert.ok(html.indexOf('First paragraph') < html.indexOf('Dr Placement'));
  assert.ok(html.indexOf('Dr Placement') < html.indexOf('Second paragraph'));
  assert.match(html, /class="imaging-signature-block imaging-signature-left"/);
  const noDoctor = buildImagingTextReportHtml({study:{test_name:'USG'},report:{report_text:text}});
  assert.doesNotMatch(noDoctor, /data-imaging-signature-align="left"/);
  const oldReport = buildImagingTextReportHtml({study:{test_name:'USG'},report:{report_text:'Findings',report_doctor_json:doctor}});
  assert.ok(oldReport.indexOf('Findings') < oldReport.indexOf('Dr Placement'));
});

test('pasted report images must be embedded raster data with bounded dimensions and a separate size limit', () => {
  const { encodeMarkup, sanitizeStoredReport, reportFits, MAX_LENGTH, MAX_IMAGE_DATA, wordPictures } = require('../frontend/scripts/imaging-report-content');
  const image = '<img src="' + testPicture + '" style="width:120pt" onerror="bad()" srcset="https://example.invalid">';
  const stored = encodeMarkup(image);
  assert.equal(stored, '[[LABSHIELD_RICH]]<img src="' + testPicture + '" width="160" alt="">');
  assert.equal(sanitizeStoredReport(stored), stored);
  assert.equal(encodeMarkup('<img src="file:///temp/sign.png"><img src="https://example.invalid/sign.jpg"><img src="data:image/svg+xml;base64,AAAA"><img src="data:image/jpeg;base64,AAAA">'), '');
  const big = 'data:image/png;base64,iVBORw0KGgoA' + 'AAAA'.repeat(10000);
  assert.equal(reportFits(encodeMarkup('<p>Text</p><img src="' + big + '">')), true);
  assert.equal(reportFits(encodeMarkup('<p>' + 'x'.repeat(MAX_LENGTH) + '</p>' + image)), false);
  assert.equal(reportFits('[[LABSHIELD_RICH]]' + ('<img src="' + big + '">').repeat(Math.ceil(MAX_IMAGE_DATA / big.length))), false);
  const hex = Buffer.from(testPicture.split(',')[1], 'base64').toString('hex');
  const rtf = '{\\rtf1{\\pict\\pngblip\\picwgoal2400\\pichgoal600 ' + hex + '}{\\pict\\wmetafile8 0000}{\\pict\\jpegblip ffd8ffe00010}}';
  const pics = wordPictures(rtf);
  assert.equal(pics.length, 3);
  assert.deepEqual(pics[0], {src:testPicture, width:160, height:40});
  assert.equal(pics[1], null);
  assert.match(pics[2].src, /^data:image\/jpeg;base64,/);
});

test('pasted typography and spacing survive save without unsafe CSS or scripts', () => {
  const { encodeMarkup, sanitizeStoredReport } = require('../frontend/scripts/imaging-report-content');
  const input = `<p style="font-family:'Times New Roman',serif;font-size:14pt;line-height:115%;margin:0in 0in 8pt;text-indent:-0.25in;background-image:url(https://bad.invalid/x)" onclick="bad()"><strong>Finding</strong><span style="white-space:pre;tab-size:8">\t</span>Normal</p><script>bad()</script>`;
  const saved = sanitizeStoredReport(encodeMarkup(input));
  assert.match(saved, /font-family:times new roman, serif/);
  assert.match(saved, /font-size:14pt/);
  assert.match(saved, /line-height:115%/);
  assert.match(saved, /margin-bottom:8pt/);
  assert.match(saved, /text-indent:-0.25in/);
  assert.doesNotMatch(saved, /onclick|background-image|<script|bad\.invalid/);
  const { buildImagingTextReportHtml } = require('../src/utils/imagingTextReportFormatter');
  const html = buildImagingTextReportHtml({study:{test_name:'USG'},report:{report_text:saved}});
  assert.match(html, /font-family:times new roman, serif/);
  assert.match(html, /line-height:115%/);
});

test("imaging technicians can draft and finalize only their own department's typed reports", async () => {
  const connection = require("../src/db/connection");
  const { run, get } = require("../src/db/helpers");
  await connection.switchDatabasePath(":memory:");
  try {
    await run("CREATE TABLE users (id INTEGER PRIMARY KEY, full_name TEXT)");
    await run("CREATE TABLE patients (id INTEGER PRIMARY KEY, patient_code TEXT, name TEXT, age INTEGER, gender TEXT, phone TEXT)");
    await run("CREATE TABLE doctors (id INTEGER PRIMARY KEY, name TEXT)");
    await run("CREATE TABLE associates (id INTEGER PRIMARY KEY, name TEXT)");
    await run("CREATE TABLE visits (id INTEGER PRIMARY KEY, patient_id INTEGER, doctor_id INTEGER, bill_no TEXT, created_at TEXT, patient_portal_token TEXT, sample_source TEXT, associate_id INTEGER, associate_label TEXT)");
    await run("CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT, category TEXT)");
    await run("CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER, test_id INTEGER, scan_done INTEGER, status TEXT, finalized_at TEXT)");
    await run("CREATE TABLE imaging_text_reports (id INTEGER PRIMARY KEY, visit_test_id INTEGER UNIQUE, title TEXT, report_text TEXT, status TEXT, created_by INTEGER, updated_by INTEGER, created_at TEXT, updated_at TEXT, finalized_at TEXT, report_doctor_json TEXT, display_received_at TEXT, display_reported_at TEXT)");
    await run("CREATE TABLE logs (user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)");
    await run(`CREATE TABLE business_settings (
      id INTEGER PRIMARY KEY, business_name TEXT, facility_type TEXT, address TEXT, phone TEXT, email TEXT,
      registration_no TEXT, patient_portal_base_url TEXT, diagnostic_website_available INTEGER,
      business_opening_time TEXT, business_closing_time TEXT, business_logo_data_url TEXT,
      report_doctor_name TEXT, report_doctor_category TEXT DEFAULT 'blood', report_doctor_qualification TEXT, report_doctor_registration_no TEXT,
      additional_report_doctors_json TEXT, setup_completed INTEGER, letterhead_data_url TEXT,
      default_report_includes_letterhead INTEGER, report_doctor_signature_data_url TEXT,
      report_header_space_mm INTEGER, report_footer_space_mm INTEGER, updated_at TEXT
    )`);
    await run("INSERT INTO users VALUES (7, 'CT Technician')");
    await run("INSERT INTO doctors VALUES (1, 'Dr. Sample')");
    await run("INSERT INTO patients VALUES (1, '20261130-0001', 'Sample Patient', 38, 'Female', '01234567890')");
    await run("INSERT INTO associates VALUES (1, 'Sample & Collection Centre')");
    await run("INSERT INTO visits VALUES (1, 1, 1, 'REG-20261130-0001', '2026-11-30T08:30:00Z', NULL, 'associate', 1, '')");
    await run("ALTER TABLE visits ADD COLUMN amount_due REAL DEFAULT 0");
    await run("ALTER TABLE visits ADD COLUMN payment_status TEXT DEFAULT 'paid'");
    await run("INSERT INTO business_settings (id, business_name, diagnostic_website_available) VALUES (1, 'Test Centre', 1)");
    await run("UPDATE business_settings SET letterhead_data_url = ?, report_header_space_mm = 40, report_footer_space_mm = 19, default_report_includes_letterhead = 1 WHERE id = 1", ["data:image/png;base64,AA=="]);
    await run("UPDATE business_settings SET report_doctor_name = 'Dr Radiology', report_doctor_category = 'other', report_doctor_qualification = 'MD', report_doctor_registration_no = '123', report_doctor_signature_data_url = 'data:image/png;base64,AA==', additional_report_doctors_json = ? WHERE id = 1", [JSON.stringify([{ name:'Dr Second', category:'other', signatureDataUrl:'data:image/png;base64,AQ==' }, {name:'Dr Pathology', category:'blood', signatureDataUrl:'data:image/png;base64,Ag=='}])]);
    await run("INSERT INTO tests VALUES (1, 'CT Scan Brain', 'CT Scan')");
    await run("INSERT INTO visit_tests VALUES (1, 1, 1, 1, 'pending', NULL)");
    const { visitRouter } = require("../src/routes/visitRoutes");
    const technician = { id: 7, role: ROLES.CT_TECHNICIAN, permissions: [] };
    const request = (method, routePath, body = {}, user = technician) => routeRequest(visitRouter, method, routePath, {
      user, body, params: { visitTestId: "1" }, query: {}, headers: {}, protocol: "http",
      get: () => "localhost:3000", socket: { localPort: 3000 },
    });
    const exportReport = (action, user = technician, options = {}) => request(
      "post", "/tests/:visitTestId/imaging-text-report/output", { action, ...options }, user
    );
    const printer = { ...technician, permissions: [PERMISSIONS.PRINT_REPORTS] };
    const repeatPrinter = { ...printer, accessControls: { [ACCESS_CONTROLS.MULTIPLE_REPORT_PRINT]: true } };
    const downloader = { ...technician, permissions: [PERMISSIONS.DOWNLOAD_REPORTS] };
    const sharer = { ...technician, permissions: [PERMISSIONS.SHARE_WHATSAPP_PDF] };

    const draft = await request("put", "/tests/:visitTestId/imaging-text-report", {
      title: "CT Brain",
      reportText: "No acute intracranial abnormality.",
      status: "draft",
    });
    assert.equal(draft.statusCode, 200);
    assert.equal(draft.body.report.status, "draft");
    assert.equal((await get("SELECT status FROM visit_tests WHERE id=1")).status, "pending");

    const read = await request("get", "/tests/:visitTestId/imaging-text-report");
    assert.equal(read.body.study.patient_name, "Sample Patient");
    assert.equal(read.body.study.patient_code, "20261130-0001");
    assert.equal(read.body.study.doctor_name, "Dr. Sample");
    assert.equal(read.body.study.associate_name, "Sample & Collection Centre");
    assert.equal(read.body.report.reportText, "No acute intracranial abnormality.");
    assert.match(read.body.editorHeader.qrCodeDataUrl, /^data:image\/svg\+xml;base64,/);
    assert.match(read.body.editorHeader.barcodeDataUrl, /^data:image\/svg\+xml;base64,/);
    assert.equal(read.body.editorHeader.reportHeaderSpaceMm, 40);
    assert.equal(read.body.editorHeader.reportFooterSpaceMm, 19);
    assert.equal(read.body.editorHeader.defaultReportIncludesLetterhead, true);
    assert.deepEqual(read.body.reportOutput, { preview: false, print: false, download: false, whatsapp: false });
    assert.equal(read.body.reportDoctors[0].name, 'Dr Radiology');
    assert.deepEqual(read.body.reportDoctors.map(doctor => doctor.name), ['Dr Radiology', 'Dr Second']);
    await assert.rejects(request('put', '/tests/:visitTestId/imaging-text-report', { reportText:'Draft', reportDoctorSelection:'not-a-doctor' }), /no longer available/);
    const unsignedPreview = await exportReport('download', downloader, { reportDoctorSelection: '' });
    assert.doesNotMatch(unsignedPreview.body.html, /Dr Radiology/);
    const signedPreview = await exportReport('download', downloader, { reportDoctorSelection: read.body.reportDoctors[0].key });
    assert.match(signedPreview.body.html, /Dr Radiology/);
    const printAccess = await request("get", "/tests/:visitTestId/imaging-text-report", {}, printer);
    assert.deepEqual(printAccess.body.reportOutput, { preview: false, print: true, download: false, whatsapp: false });
    const viewAccess = await request("get", "/tests/:visitTestId/imaging-text-report", {}, { ...technician, permissions: [PERMISSIONS.VIEW_REPORTS] });
    assert.deepEqual(viewAccess.body.reportOutput, { preview: true, print: false, download: false, whatsapp: false });
    await assert.rejects(exportReport("print"), /Permission denied/);
    await assert.rejects(exportReport("download", printer), /Permission denied/);
    await assert.rejects(exportReport("whatsapp", downloader), /Permission denied/);
    await assert.rejects(exportReport("whatsapp", sharer), /Finalize the report/);
    await assert.rejects(exportReport("print", { ...printer, role: ROLES.USG_TECHNICIAN }), /your department/);

    const formattedText = '[[LABSHIELD_RICH]]<h2 style="text-align:center" onclick="x()">Findings</h2>'
      + '<p style="line-height:2"><font face="Times New Roman" size="4">Review</font> <span style="background-color:#fff0a8;background-image:url(https://example.invalid)">the images.</span></p>'
      + '<hr data-page-break="true"><p style="margin-left:20mm;margin-right:10mm;text-indent:-5mm">End of report.</p>'
      + '<table border="0"><tr><td><img src="' + testPicture + '" width="180"><b>Example signer</b></td></tr></table>';
    const finalized = await request("put", "/tests/:visitTestId/imaging-text-report", {
      title: "CT Brain",
      reportText: formattedText,
      status: "finalized",
      receivedAt: '2020-01-02T03:00:00.000Z',
      reportedAt: '2020-01-03T04:00:00.000Z',
      reportDoctorSelections: read.body.reportDoctors.map(doctor => doctor.key),
    });
    assert.equal(finalized.body.report.status, "finalized");
    assert.equal(finalized.body.report.receivedAt, '2020-01-02T03:00:00.000Z');
    assert.equal(finalized.body.report.reportedAt, '2020-01-03T04:00:00.000Z');
    assert.notEqual(finalized.body.report.finalizedAt, finalized.body.report.reportedAt);
    assert.equal(finalized.body.report.reportDoctor.name, 'Dr Radiology');
    assert.deepEqual(finalized.body.report.selectedReportDoctors.map(doctor => doctor.name), ['Dr Radiology', 'Dr Second']);
    await run("UPDATE business_settings SET report_doctor_name = 'Changed Doctor' WHERE id = 1");
    const savedReport = (await request("get", "/tests/:visitTestId/imaging-text-report")).body.report;
    assert.match(savedReport.reportText, /<h2 style="text-align:center">Findings/);
    assert.match(savedReport.reportText, /style="line-height:2"/);
    assert.match(savedReport.reportText, /style="font-family:times new roman;font-size:large"/);
    assert.match(savedReport.reportText, /style="background-color:#fff0a8">/);
    assert.match(savedReport.reportText, /style="margin-left:20mm;margin-right:10mm;text-indent:-5mm"/);
    assert.doesNotMatch(savedReport.reportText, /onclick|background-image|example\.invalid/);
    assert.ok(savedReport.reportText.includes('<table data-imaging-borderless="true"><tr><td><img src="' + testPicture + '" width="180" alt=""><strong>Example signer</strong>'));
    const { buildImagingTextReportHtml } = require("../src/utils/imagingTextReportFormatter");
    const printHtml = buildImagingTextReportHtml({
      study: read.body.study,
      report: { report_text: savedReport.reportText, finalized_at: "2026-11-30 09:00:00" },
      digitalReportUrl: "https://example.invalid/test-report",
    });
    assert.match(printHtml, /<hr data-page-break="true"/);
    assert.ok(printHtml.includes('<img src="' + testPicture + '" width="180" alt=""><strong>Example signer</strong>'));
    assert.match(printHtml, /break-after:page/);
    assert.match(printHtml, /<h2 style="text-align:center">Findings/);
    assert.match(printHtml, /class="imaging-blood-patient-header"/);
    assert.match(printHtml, /<body class="imaging-standalone-preview">/);
    assert.match(printHtml, /<td style="width:39%">[\s\S]*<td style="width:35%">[\s\S]*<td style="width:26%" class="imaging-barcode">/);
    assert.doesNotMatch(printHtml, /class="brand"/);
    assert.match(printHtml, /PID : 0001<\/div>/);
    assert.match(printHtml, /Sample &amp; Collection Centre/);
    assert.match(printHtml, /Ref\. By: <strong>Dr\. Sample<\/strong>/);
    assert.match(printHtml, /alt="Scan to open this report"/);
    assert.match(printHtml, /alt="Bill barcode: REG-20261130-0001"/);
    assert.match(printHtml, /<strong data-imaging-received-label>Registered on:<\/strong> <span data-imaging-received-at>30 Nov 2026, 02:00 pm<\/span>/);
    assert.match(printHtml, /data-imaging-reported-at>30 Nov 2026, 02:30 pm/);
    const letterheadHtml = buildImagingTextReportHtml({
      study: read.body.study,
      report: { report_text: savedReport.reportText },
      businessSettings: read.body.editorHeader,
    });
    assert.match(letterheadHtml, /@page \{ size:A4; margin:0; \}/);
    assert.match(letterheadHtml, /class="page imaging-letterhead-sheet" style="--imaging-letterhead-header:40mm;--imaging-letterhead-footer:19mm"/);
    assert.match(letterheadHtml, /class="imaging-letterhead-artwork" src="data:image\/png;base64,AA=="/);
    assert.match(letterheadHtml, /<table class="imaging-sheet-pagination"/);
    const printed = await exportReport("print", printer, { includeLetterhead: true });
    assert.match(printed.body.html, /data-imaging-received-at>02 Jan 2020/);
    assert.match(printed.body.html, /data-imaging-reported-at>03 Jan 2020/);
    assert.match(printed.body.html, /class="imaging-letterhead-artwork" src=/);
    assert.equal(printed.headers["Cache-Control"], "no-store");
    await assert.rejects(exportReport("print", printer), /Multiple report printing not allowed/);
    const plainPrint = await exportReport("print", repeatPrinter, { includeLetterhead: false });
    assert.doesNotMatch(plainPrint.body.html, /class="imaging-letterhead-artwork" src=/);
    assert.match(plainPrint.body.html, /--imaging-letterhead-header:40mm;--imaging-letterhead-footer:19mm/);
    const savedPdf = await exportReport("download", downloader);
    for (const output of [printed, plainPrint, savedPdf]) {
      assert.ok(output.body.html.includes(testPicture));
      assert.match(output.body.html, /Example signer/);
    }
    assert.match(savedPdf.body.html, /Dr Radiology/);
    assert.match(savedPdf.body.html, /Dr Second/);
    assert.doesNotMatch(savedPdf.body.html, /Dr Pathology/);
    assert.doesNotMatch(savedPdf.body.html, /Changed Doctor/);
    assert.match(savedPdf.body.html, /Findings/);
    assert.match(savedPdf.body.html, /style="margin-left:20mm;margin-right:10mm;text-indent:-5mm">End of report/);
    assert.doesNotMatch(savedPdf.body.html, /This report was prepared electronically/);
    assert.equal(savedPdf.body.whatsapp, undefined);
    assert.match(savedPdf.body.fileName, /\.pdf$/);
    await run("UPDATE visits SET amount_due = 50, payment_status = 'partial' WHERE id = 1");
    await assert.rejects(exportReport("whatsapp", sharer), /Clear the outstanding bill/);
    assert.ok((await exportReport("download", downloader)).body.html);
    await run("UPDATE visits SET amount_due = 0, payment_status = 'paid' WHERE id = 1");
    const shared = await exportReport("whatsapp", sharer, { reportText: "Unsaved changes", includeLetterhead: false });
    assert.doesNotMatch(shared.body.html, /Unsaved changes|class="imaging-letterhead-artwork" src=/);
    assert.match(shared.body.html, /Findings/);
    assert.match(shared.body.html, /Dr Radiology/);
    assert.equal(shared.body.whatsapp.phone, "01234567890");
    assert.match(shared.body.whatsapp.reportUrl, /\/imaging-text-reports\/1$/);
    await run("UPDATE business_settings SET default_report_includes_letterhead = 0 WHERE id = 1");
    const { editorHeader: plainHeader } = (await request("get", "/tests/:visitTestId/imaging-text-report")).body;
    const defaultPdf = await exportReport("download", downloader);
    assert.doesNotMatch(defaultPdf.body.html, /class="imaging-letterhead-artwork" src=/);
    assert.equal(plainHeader.defaultReportIncludesLetterhead, false);
    const { letterheadLayout } = require("../frontend/scripts/imaging-report-content");
    const plainLayout = letterheadLayout(plainHeader, { followDefault: true });
    assert.equal(plainLayout.artwork, "");
    assert.equal(plainLayout.style, "--imaging-letterhead-header:40mm;--imaging-letterhead-footer:19mm");
    const plainPrintHtml = buildImagingTextReportHtml({
      study: read.body.study,
      report: { report_text: savedReport.reportText },
      businessSettings: plainHeader,
    });
    assert.match(plainPrintHtml, /class="imaging-letterhead-artwork imaging-letterhead-screen-only"/);
    assert.match(plainPrintHtml, /--imaging-letterhead-header:40mm;--imaging-letterhead-footer:19mm"/);
    await assert.rejects(request("put", "/tests/:visitTestId/imaging-text-report", {
      reportText: "[[LABSHIELD_RICH]]<p><br>&nbsp;</p>",
      status: "finalized",
    }), /Enter the report/);
    assert.equal((await get("SELECT status FROM visit_tests WHERE id=1")).status, "reported");
    await assert.rejects(
      request("get", "/tests/:visitTestId/imaging-text-report", {}, { id: 8, role: ROLES.USG_TECHNICIAN, permissions: [] }),
      /department/
    );

    await run("UPDATE visits SET created_at = CURRENT_TIMESTAMP");
    await run("INSERT INTO tests VALUES (2, 'USG Whole Abdomen', 'Radiology'), (3, 'MRI Brain', 'MRI'), (4, 'CBC', 'Hematology')");
    await run("INSERT INTO visit_tests VALUES (2, 1, 2, 0, 'pending', NULL), (3, 1, 3, 1, 'pending', NULL), (4, 1, 4, 1, 'pending', NULL)");
    await run("CREATE TABLE imaging_report_files (id INTEGER PRIMARY KEY, visit_test_id INTEGER, original_name TEXT, mime_type TEXT, uploaded_at TEXT)");
    const multi = { id: 7, role: ROLES.DIAGNOSTIC_TECHNICIAN, permissions: [], diagnosticModalities: ["ct", "usg"] };
    const diagnosticRequest = (method, routePath, { study = 1, department = "all", body = {}, user = multi } = {}) =>
      routeRequest(visitRouter, method, routePath, {
        user, body, params: { visitTestId: String(study) }, query: { department }, headers: {},
        protocol: "http", get: () => "localhost:3000", socket: { localPort: 3000 },
      });
    const queue = await diagnosticRequest("get", "/diagnostic-queue");
    assert.deepEqual(queue.body.visits.map((visit) => visit.modality), ["ct", "usg"]);
    const usgQueue = await diagnosticRequest("get", "/diagnostic-queue", { department: "usg" });
    assert.deepEqual(usgQueue.body.visits.map((visit) => visit.visit_test_id), [2]);
    await assert.rejects(diagnosticRequest("get", "/diagnostic-queue", { department: "mri" }), { statusCode: 403 });
    await assert.rejects(diagnosticRequest("get", "/diagnostic-queue", {
      user: { id: 2, role: ROLES.BLOOD_SAMPLE_TECHNICIAN, permissions: [] },
    }), { statusCode: 403 });
    await diagnosticRequest("patch", "/tests/:visitTestId/scan-status", { study: 2, body: { scanDone: true } });
    const pending = await diagnosticRequest("get", "/imaging-text-reports/pending");
    assert.deepEqual(pending.body.studies.map((study) => study.modality), ["usg"]);
    const ct = await diagnosticRequest("get", "/tests/:visitTestId/imaging-text-report");
    assert.equal(ct.body.study.modality, "ct");
    const usg = await diagnosticRequest("put", "/tests/:visitTestId/imaging-text-report", {
      study: 2, body: { reportText: "USG report findings", status: "finalized" },
    });
    assert.equal(usg.body.report.status, "finalized");
    for (const [method, route] of [
      ["patch", "/tests/:visitTestId/scan-status"],
      ["get", "/tests/:visitTestId/imaging-text-report"],
      ["put", "/tests/:visitTestId/imaging-text-report"],
      ["put", "/tests/:visitTestId/imaging-report"],
    ]) {
      await assert.rejects(diagnosticRequest(method, route, { study: 3 }), { statusCode: 403 });
    }
    await assert.rejects(diagnosticRequest("post", "/tests/:visitTestId/imaging-text-report/output", {
      study: 3, body: { action: "download" }, user: { ...multi, permissions: [PERMISSIONS.DOWNLOAD_REPORTS] },
    }), { statusCode: 403 });
  } finally {
    await connection.closeDatabase();
  }
});

test("all imaging workspaces expose a dedicated typed report tab", () => {
  for (const page of ["ct_technician.html", "usg_technician.html", "mri_technician.html"]) {
    const markup = fs.readFileSync(path.join(__dirname, "../frontend", page), "utf8");
    assert.match(markup, /Prepare Reports/);
    assert.match(markup, /data-imaging-panel="report-maker"/);
    assert.match(markup, /scripts\/imaging-report-content\.js[\s\S]*scripts\/imaging-report-maker\.js/);
    assert.match(markup, /scripts\/imaging-report-maker\.js/);
    assert.match(markup, /id="imagingReportPatientSearch"/);
  }
  const genericWorkspace = fs.readFileSync(path.join(__dirname, "../frontend/diagnostic_technician.html"), "utf8");
  const { MODALITIES } = require("../frontend/scripts/diagnostic-modalities");
  assert.match(genericWorkspace, /Prepare Reports/);
  assert.match(genericWorkspace, /id="imagingReportPatientSearch"/);
  assert.match(genericWorkspace, /id="diagnosticModalityFilter"/);
  const legacyRoles = MODALITIES.map((modality) => modality.legacyRole).filter(Boolean);
  for (const role of ["ncv_technician", "pft_technician", "xray_technician", "cardiology_technician", "uroflowmetry_technician", "eeg_technician", "endoscopy_technician"]) {
    assert.ok(legacyRoles.includes(role));
  }
});

test("admins can add modalities to a technician's existing login and its active session", async () => {
  const connection = require("../src/db/connection");
  const { run } = require("../src/db/helpers");
  const { authenticate, createSession, getSession, destroySession } = require("../src/services/authService");
  const { userRouter } = require("../src/routes/userRoutes");
  await connection.switchDatabasePath(":memory:");
  let token;
  try {
    await run(`CREATE TABLE users (
      id INTEGER PRIMARY KEY, username TEXT UNIQUE, password TEXT, role TEXT, full_name TEXT, employee_code TEXT,
      joining_date TEXT, employment_title TEXT, permissions TEXT, access_controls TEXT, diagnostic_modalities TEXT,
      profile_image TEXT, id_card_updated_at TEXT, password_changed_at TEXT, active INTEGER, created_at TEXT
    )`);
    await run("CREATE TABLE user_sessions (token TEXT PRIMARY KEY, user_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP)");
    await run("CREATE TABLE associates (id INTEGER PRIMARY KEY, name TEXT)");
    await run("CREATE TABLE staff_collector_links (staff_user_id INTEGER PRIMARY KEY, associate_id INTEGER, collector_username TEXT)");
    await run("CREATE TABLE collector_online_requests (staff_user_id INTEGER PRIMARY KEY, status TEXT)");
    await run("CREATE TABLE user_password_vault (user_id INTEGER PRIMARY KEY, password_hash TEXT, encrypted_password TEXT)");
    await run("CREATE TABLE logs (user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)");
    await run("INSERT INTO users (id, username, password, role, active) VALUES (7, 'legacy-usg', 'fixture-password', ?, 1)", [ROLES.USG_TECHNICIAN]);
    const request = (method, routePath, body = {}, id = 7) => routeRequest(userRouter, method, routePath, {
      user: { id: 1, role: ROLES.ADMIN, permissions: [PERMISSIONS.MANAGE_USERS] },
      body, params: { id }, query: {},
    });

    const legacy = (await request("get", "/:id")).body.user;
    assert.deepEqual(legacy.diagnostic_modalities, ["usg"]);
    token = await createSession(await authenticate("legacy-usg", "fixture-password"));
    assert.deepEqual((await getSession(token)).user.diagnosticModalities, ["usg"]);
    await request("patch", "/:id", { role: ROLES.DIAGNOSTIC_TECHNICIAN, diagnosticModalities: ["ct", "usg"] });
    const session = (await getSession(token)).user;
    assert.equal(session.id, 7);
    assert.equal(session.role, ROLES.DIAGNOSTIC_TECHNICIAN);
    assert.deepEqual(session.diagnosticModalities, ["usg", "ct"]);
    assert.deepEqual(session.permissions, legacy.permissions);
    await assert.rejects(request("patch", "/:id", { diagnosticModalities: ["ct", "blood"] }), { statusCode: 400 });
    await request("patch", "/:id", { diagnosticModalities: ["ct"] });
    assert.deepEqual((await getSession(token)).user.diagnosticModalities, ["ct"]);
    assert.equal((await authenticate("legacy-usg", "fixture-password")).id, 7);
    await run("INSERT INTO user_sessions (token, user_id) VALUES ('stored-test-token', 7)");
    assert.deepEqual((await getSession("stored-test-token")).user.diagnosticModalities, ["ct"]);
    await destroySession("stored-test-token");

    const newAccount = { username: "new-technician", password: "fixture-password", role: ROLES.DIAGNOSTIC_TECHNICIAN };
    await assert.rejects(request("post", "/", { ...newAccount, diagnosticModalities: [] }), { statusCode: 400 });
    const created = await request("post", "/", { ...newAccount, diagnosticModalities: ["ncv", "pft"] });
    assert.equal(created.statusCode, 201);
    assert.deepEqual(created.body.user.diagnostic_modalities, ["ncv", "pft"]);
    await request("patch", "/:id", { diagnosticModalities: ["other"] });
    assert.deepEqual((await getSession(token)).user.diagnosticModalities, ["other"]);
    assert.deepEqual(created.body.user.permissions, []);
  } finally {
    if (token) await destroySession(token);
    await connection.closeDatabase();
  }
});

test("USG queue and report maker include a manually added USG-named service", async () => {
  const connection = require("../src/db/connection");
  const { run } = require("../src/db/helpers");
  const { visitRouter } = require("../src/routes/visitRoutes");
  await connection.switchDatabasePath(":memory:");
  try {
    await run("CREATE TABLE patients (id INTEGER PRIMARY KEY, name TEXT, age INTEGER, gender TEXT)");
    await run("CREATE TABLE visits (id INTEGER PRIMARY KEY, patient_id INTEGER, bill_no TEXT, created_at TEXT)");
    await run("CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT, category TEXT)");
    await run("CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER, test_id INTEGER, scan_done INTEGER, status TEXT)");
    await run("CREATE TABLE imaging_report_files (id INTEGER PRIMARY KEY, visit_test_id INTEGER, original_name TEXT, mime_type TEXT, uploaded_at TEXT)");
    await run("CREATE TABLE imaging_text_reports (id INTEGER PRIMARY KEY, visit_test_id INTEGER, title TEXT, status TEXT, updated_at TEXT)");
    await run("INSERT INTO patients VALUES (1, 'USG Patient', 30, 'Female')");
    await run("INSERT INTO visits VALUES (1, 1, 'REG-USG-1', CURRENT_TIMESTAMP)");
    await run("INSERT INTO tests VALUES (1, 'USG Whole Abdomen', 'Custom Services')");
    await run("INSERT INTO visit_tests VALUES (1, 1, 1, 1, 'pending')");

    const technician = { id: 7, role: ROLES.USG_TECHNICIAN, permissions: [] };
    const request = (routePath, query = {}) => routeRequest(visitRouter, "get", routePath, {
      user: technician, body: {}, params: {}, query, headers: {}, protocol: "http",
      get: () => "localhost:3000", socket: { localPort: 3000 },
    });
    const queue = await request("/usg-scans");
    assert.equal(queue.body.visits.length, 1);
    assert.equal(queue.body.visits[0].test_name, "USG Whole Abdomen");

    const pending = await request("/imaging-text-reports/pending", { department: "usg" });
    assert.equal(pending.body.studies.length, 1);
    assert.equal(pending.body.studies[0].test_name, "USG Whole Abdomen");
  } finally {
    await connection.closeDatabase();
  }
});

test("technician workspaces expose every separately granted reception function", () => {
  const common = fs.readFileSync(path.join(__dirname, "../frontend/scripts/common.js"), "utf8");
  const reception = fs.readFileSync(path.join(__dirname, "../frontend/scripts/reception.js"), "utf8");
  assert.match(common, /function showPermissionNavigation/);
  assert.match(common, /function ensureDiagnosticWorkspaceNavigation/);
  assert.match(common, /Prepare USG Reports/);
  assert.match(common, /overviewHref: "#technician-overview"/);
  assert.match(common, /Prepare PFT Reports/);
  assert.match(reception, /if \(href === "#reception-summary" && isTechnician\) return false/);
  assert.match(reception, /function loadTechnicianDepartmentOverview/);
  assert.match(reception, /"#technician-overview": document\.getElementById\("technician-overview"\)/);
  assert.match(reception, /window\.history\.replaceState\(null, "", targetHref\)/);
  assert.match(reception, /diagnosticRoles\.includes\(role\)\s*\? "#technician-overview"/);
  assert.match(reception, /"ncv_technician"/);
  for (const page of ["ct_technician.html", "usg_technician.html", "mri_technician.html", "diagnostic_technician.html"]) {
    const markup = fs.readFileSync(path.join(__dirname, "../frontend", page), "utf8");
    for (const link of ["reception.html#billing", "reception.html#results-entry", "reception.html#due-collection", "reception.html#price-inquiry"]) {
      assert.match(markup, new RegExp(link.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
  }
  const usgWorkspace = fs.readFileSync(path.join(__dirname, "../frontend/usg_technician.html"), "utf8");
  assert.match(usgWorkspace, /href="#overview"/);
  assert.match(usgWorkspace, /id="overviewTotal"/);
  const usgLogic = fs.readFileSync(path.join(__dirname, "../frontend/scripts/usg_technician.js"), "utf8");
  const reportMaker = fs.readFileSync(path.join(__dirname, "../frontend/scripts/imaging-report-maker.js"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../frontend/styles/app.css"), "utf8");
  assert.match(usgLogic, /overview: \["USG Department", "Overview"\]/);
  assert.doesNotMatch(usgLogic, /replaceState\(null, "", "#overview"\)/);
  assert.match(usgLogic, /Prepare USG Reports/);
  assert.match(usgLogic, /labshield:imaging-view-changed/);
  assert.match(reportMaker, /imaging-letterhead-sheet/);
  assert.match(reportMaker, /imagingReportPatientSearch/);
  assert.match(reportMaker, /imagingEditorLineHeight/);
  assert.match(styles, /@import url\("\.\/imaging-report-letterhead\.css"\)/);
  const letterheadStyles = fs.readFileSync(path.join(__dirname, "../frontend/styles/imaging-report-letterhead.css"), "utf8");
  assert.match(letterheadStyles, /\.imaging-letterhead-artwork\s*\{[^}]*width:\s*210mm;[^}]*height:\s*297mm;/);
});
