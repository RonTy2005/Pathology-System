const crypto = require('crypto');

// One independent, unguessable sample per installation and catalogue test.
// Reusing its token bounds storage while letting an old sample QR show the
// latest version of that test's sample, never a patient's report.
function createCloudSamplePreviewPublisher({ baseUrl, credential, enroll, sendSnapshot, now = Date.now }) {
  return async function publishSamplePreview(testId, render) {
    if (!Number.isSafeInteger(testId) || testId < 1) throw new Error('Invalid sample test');
    const period = Math.floor(now() / (90 * 24 * 60 * 60 * 1000));
    const token = crypto.createHmac('sha256', credential).update(`sample-report:${testId}:${period}`).digest('base64url');
    const url = `${baseUrl}/api/patient-reports/${token}/report?id=sample`;
    const html = render(url);
    await enroll();
    let revision = Math.max(1, now());
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await sendSnapshot({ token, revision, registeredAt: new Date(now()).toISOString(), paymentComplete: true, patientName: 'SAMPLE PATIENT',
          billNo: 'SAMPLE-001', billHtml: '<p>Sample report preview</p>',
          reports: [{ id: 'sample', label: 'Sample report', html }] });
        return { url, html };
      } catch (error) {
        if (!Number.isSafeInteger(error.remoteRevision) || attempt === 2) throw error;
        revision = Math.max(revision + 1, error.remoteRevision + 1);
      }
    }
  };
}

module.exports = { createCloudSamplePreviewPublisher };
