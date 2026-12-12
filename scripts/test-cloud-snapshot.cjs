const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCloudSnapshotBuilder } = require('../src/services/cloudSnapshot');

test('snapshot preserves individual blood and imaging reports', async () => {
  const bill = { visit: { patient_portal_token: 'A'.repeat(43), amount_due: 25, payment_status: 'partial', bill_no: 'DEMO' }, patient: { name: 'Example' } };
  const report = { report: { finalized: 1 }, tests: [{ visit_test_id: 1, test_id: 2, name: 'CBC' }, { visit_test_id: 3, test_id: 4, name: 'LFT' }] };
  const build = createCloudSnapshotBuilder({
    get: async () => null, all: async (sql) => sql.includes('imaging_report_files')
      ? [{ id: 8, mime_type: 'application/pdf', file_data: Buffer.from('sample pdf'), test_name: 'CT' }]
      : [{ id: 5, visit_test_id: 9, test_name: 'USG', title: '', status: 'finalized' }],
    getBillBundle: async () => bill, getReportBundle: async () => report,
    getBusinessSettings: async () => ({ businessName: 'Example Lab' }),
    buildBillHtml: (data) => `bill:${data.reportAvailable}`,
    buildReportHtml: (data) => data.tests[0].name,
    buildImagingTextReportHtml: () => 'sample imaging',
    getPatientPortalImagingTextReportUrl: () => 'https://example.test/imaging',
    getPatientPortalReportUrl: () => 'https://example.test/report',
    getPatientPortalBillUrl: () => 'https://example.test/bill',
    getPatientPortalUrl: () => 'https://example.test/status',
  });
  const result = await build(1, 1, 'https://example.test');
  assert.equal(result.paymentComplete, false);
  assert.equal(result.billHtml, 'bill:false');
  assert.deepEqual(result.reports.map((item) => item.id), ['pathology-1-2', 'pathology-3-4', 'imaging-8', 'imaging-text-9']);
  assert.equal(Buffer.from(result.reports[2].contentBase64, 'base64').toString(), 'sample pdf');
  await assert.rejects(build(1, 2, 'http://example.test'), /HTTPS/);
});
