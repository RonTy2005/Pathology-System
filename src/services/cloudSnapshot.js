// Builds a cloud snapshot without changing the local visit. Unsupported report
// types fail closed rather than uploading a partial patient report.
function createCloudSnapshotBuilder({ get, all, getBillBundle, getReportBundle, getBusinessSettings, buildBillHtml, buildReportHtml, buildImagingTextReportHtml, getPatientPortalReportUrl, getPatientPortalBillUrl, getPatientPortalUrl, getPatientPortalImagingTextReportUrl }) {
  return async function buildSnapshot(visitId, revision, portalBaseUrl) {
    if (!Number.isSafeInteger(visitId) || visitId < 1 || !Number.isSafeInteger(revision) || revision < 1) {
      throw new Error('Invalid visit or snapshot revision');
    }
    const base = new URL(portalBaseUrl);
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('A valid HTTPS portal URL is required');
    const bill = await getBillBundle(visitId);
    if (!bill?.visit || !bill.patient) throw new Error('Visit not found');
    const token = String(bill.visit.patient_portal_token || '');
    if (!/^[A-Za-z0-9_-]{40,128}$/.test(token)) throw new Error('Visit has no valid patient portal token');

    const settings = await getBusinessSettings({ includeLetterhead: true, includeBusinessLogo: true, includeReportDoctorSignature: true });
    const report = await getReportBundle(visitId);
    const paid = Number(bill.visit.amount_due) <= 0.005 && bill.visit.payment_status === 'paid';
    const finalized = Boolean(report?.report?.finalized);
    const reports = [];
    const req = { headers: {}, protocol: 'https', get: () => base.host };
    const portalUrl = base.toString().replace(/\/$/, '');
    if (finalized) {
      for (const test of report.tests || []) {
        const reportUrl = getPatientPortalReportUrl(req, token, portalUrl, test);
        reports.push({
          id: `pathology-${test.visit_test_id}-${test.test_id}`,
          label: `${test.name} report`,
          html: buildReportHtml({
            ...report, tests: [{ ...test, digital_report_url: reportUrl }],
            businessName: settings.businessName, facilityType: settings.facilityType,
            address: settings.address, phone: settings.phone, email: settings.email,
            registrationNo: settings.registrationNo, digitalReportUrl: reportUrl,
            letterheadDataUrl: settings.letterheadDataUrl,
            businessLogoDataUrl: settings.letterheadDataUrl ? null : settings.businessLogoDataUrl,
            reportHeaderSpaceMm: settings.reportHeaderSpaceMm, reportFooterSpaceMm: settings.reportFooterSpaceMm,
            reportDoctorName: settings.reportDoctorName, reportDoctorCategory: settings.reportDoctorCategory, reportDoctorQualification: settings.reportDoctorQualification,
            reportDoctorRegistrationNo: settings.reportDoctorRegistrationNo,
            reportDoctorSignatureDataUrl: settings.reportDoctorSignatureDataUrl,
            additionalReportDoctors: settings.additionalReportDoctors,
          }),
        });
      }
    }
    const files = await all(`SELECT f.id, f.mime_type, f.file_data, t.name AS test_name
      FROM imaging_report_files f JOIN visit_tests vt ON vt.id = f.visit_test_id
      JOIN tests t ON t.id = vt.test_id WHERE vt.visit_id = ? ORDER BY f.id`, [visitId]);
    for (const file of files) {
      if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(file.mime_type) || !Buffer.isBuffer(file.file_data)) throw new Error('Unsupported imaging report file');
      reports.push({ id: `imaging-${file.id}`, label: `${file.test_name} report`, contentType: file.mime_type, contentBase64: file.file_data.toString('base64') });
    }
    const typed = await all(`SELECT itr.id, itr.title, itr.report_text, itr.status, itr.finalized_at, itr.report_doctor_json, itr.display_received_at, itr.display_reported_at,
        vt.id AS visit_test_id, t.name AS test_name, t.category,
        v.bill_no, v.created_at AS registered_at,
        p.id AS patient_id, p.patient_code, p.name AS patient_name, p.age, p.gender, d.name AS doctor_name,
        v.sample_source, COALESCE(NULLIF(v.associate_label, ''), a.name) AS associate_name
      FROM imaging_text_reports itr JOIN visit_tests vt ON vt.id = itr.visit_test_id
      JOIN tests t ON t.id = vt.test_id JOIN visits v ON v.id = vt.visit_id
      JOIN patients p ON p.id = v.patient_id LEFT JOIN doctors d ON d.id = v.doctor_id
      LEFT JOIN associates a ON a.id = v.associate_id
      WHERE vt.visit_id = ? AND itr.status = 'finalized' ORDER BY itr.id`, [visitId]);
    for (const item of typed) {
      if (!buildImagingTextReportHtml || !getPatientPortalImagingTextReportUrl) throw new Error('Imaging report formatter is unavailable');
      reports.push({ id: `imaging-text-${item.visit_test_id}`, label: `${item.title || item.test_name} report`,
        html: buildImagingTextReportHtml({ study: item, report: item, businessSettings: settings,
          digitalReportUrl: getPatientPortalImagingTextReportUrl(req, token, portalUrl, item.visit_test_id) }) });
    }
    return {
      token, revision, paymentComplete: paid,
      patientName: bill.patient.name, billNo: bill.visit.bill_no, registeredAt: bill.visit.created_at,
      billHtml: buildBillHtml({ ...bill, businessSettings: settings,
        patientPortalUrl: getPatientPortalBillUrl(req, token, portalUrl),
        patientPortalStatusUrl: getPatientPortalUrl(req, token, portalUrl),
        reportAvailable: paid && reports.length > 0, paymentComplete: paid,
      }, { sharedLinkView: true }),
      reports,
    };
  };
}

module.exports = { createCloudSnapshotBuilder };
