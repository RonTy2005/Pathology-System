const crypto = require('crypto');

// One independent, unguessable sample per installation and catalogue test.
// Reusing its token bounds storage while letting an old sample QR show the
// latest version of that test's sample, never a patient's report.
function createCloudSamplePreviewPublisher({ baseUrl, credential, enroll, sendSnapshot, now = Date.now }) {
  const jobs = new Map();
  const pendingByTest = new Map();
  let enrollment = null;

  function prepare(testId, render) {
    if (!Number.isSafeInteger(testId) || testId < 1) throw new Error('Invalid sample test');
    const period = Math.floor(now() / (90 * 24 * 60 * 60 * 1000));
    const token = crypto.createHmac('sha256', credential).update(`sample-report:${testId}:${period}`).digest('base64url');
    const url = `${baseUrl}/api/patient-reports/${token}/report?id=sample`;
    return { token, url, html: render(url) };
  }

  async function upload({ token, url, html }) {
    if (!enrollment) enrollment = Promise.resolve().then(enroll).catch(error => { enrollment = null; throw error; });
    await enrollment;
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
  }

  function schedule(testId, render) {
    const preview = prepare(testId, render);
    const jobId = crypto.randomBytes(16).toString('hex');
    const job = { testId, state: 'pending', createdAt: Date.now() };
    jobs.set(jobId, job);
    // A later preview of the same test must not be overwritten by an older
    // upload that completed slowly or retried after a revision conflict.
    const previous = pendingByTest.get(testId) || Promise.resolve();
    const work = previous.catch(() => {}).then(() => upload(preview)).then(
      () => { job.state = 'ready'; },
      () => { job.state = 'failed'; },
    ).finally(() => { if (pendingByTest.get(testId) === work) pendingByTest.delete(testId); });
    pendingByTest.set(testId, work);
    for (const [id, old] of jobs) {
      if (old.state !== 'pending' && Date.now() - old.createdAt > 10 * 60 * 1000) jobs.delete(id);
    }
    return { ...preview, jobId };
  }

  async function publishSamplePreview(testId, render) {
    return upload(prepare(testId, render));
  }
  publishSamplePreview.start = schedule;
  publishSamplePreview.status = (testId, jobId) => {
    const job = jobs.get(jobId);
    return job && job.testId === testId ? job.state : null;
  };
  return publishSamplePreview;
}

module.exports = { createCloudSamplePreviewPublisher };
