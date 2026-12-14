const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCloudSamplePreviewPublisher } = require('../src/services/cloudSamplePreview');
const { buildReportHtml } = require('../src/utils/reportFormatter');
const { buildQrCodeDataUrl } = require('../src/utils/qrCode');
const { sampleReport } = require('./audit-report-content.cjs');

test('sample preview publishes its actual report with the cloud QR and no patient record', async () => {
  const sent = [];
  let enrolled = 0;
  const publish = createCloudSamplePreviewPublisher({ baseUrl: 'https://labsheild.nexorawebstudios.xyz', credential: 'a'.repeat(64),
    enroll: async () => enrolled++, sendSnapshot: async snapshot => sent.push(snapshot), now: () => 1000 });
  const render = url => buildReportHtml({ ...sampleReport({ name: '17-OH Progesterone', parameters: [] }), digitalReportUrl: url, isPreview: true });
  const first = await publish(12, render);
  const again = await publish(12, render);
  const other = await publish(13, render);
  assert.equal(enrolled, 3);
  assert.equal(first.url, again.url);
  assert.notEqual(first.url, other.url);
  assert.match(first.url, /^https:\/\/labsheild\.nexorawebstudios\.xyz\/api\/patient-reports\/[A-Za-z0-9_-]{43}\/report\?id=sample$/);
  assert.equal(sent[0].reports[0].html, first.html);
  assert.equal(sent[0].patientName, 'SAMPLE PATIENT');
  assert.ok(first.html.includes(buildQrCodeDataUrl(first.url)));
  assert.doesNotMatch(first.url, /labtest/i);
});

test('sample preview retries a revision conflict and never returns an unpublished QR', async () => {
  const revisions = [];
  const publish = createCloudSamplePreviewPublisher({ baseUrl: 'https://portal.example', credential: 'b'.repeat(64), now: () => 10,
    enroll: async () => {}, sendSnapshot: async data => { revisions.push(data.revision); if (revisions.length === 1) throw Object.assign(new Error('conflict'), { remoteRevision: 30 }); } });
  await publish(1, () => 'sample');
  assert.deepEqual(revisions, [10, 31]);
  const broken = createCloudSamplePreviewPublisher({ baseUrl: 'https://portal.example', credential: 'c'.repeat(64),
    enroll: async () => {}, sendSnapshot: async () => { throw new Error('offline'); } });
  await assert.rejects(broken(1, () => 'sample'), /offline/);
});

test('published sample QR opens the corresponding report through the cloud Worker', async () => {
  const { default: worker } = await import('../cloud-portal/worker.mjs');
  const { createCloudSyncTransport } = require('../src/services/cloudSyncTransport');
  const credential = 'd'.repeat(64), rows = new Map(), objects = new Map();
  const env = { LAB_CREDENTIALS: JSON.stringify({ pilot: credential }),
    DB: { prepare: sql => ({ bind: (...args) => ({
      first: async () => sql.includes('portal_revocations') ? null : rows.get(args[0]) || null,
      run: async () => { const [hash, lab_id, revision, snapshot_hash, object_key] = args;
        rows.set(hash, { lab_id, revision, snapshot_hash, object_key }); return { meta: { changes: 1 } }; },
    }) }) },
    REPORTS: { put: async (key, value) => objects.set(key, value), get: async key => objects.has(key) ? { json: async () => JSON.parse(objects.get(key)) } : null },
  };
  const transport = createCloudSyncTransport({ endpoint: 'https://portal.example/internal/sync/pilot', credential,
    fetchImpl: (url, options) => worker.fetch(new Request(url, options), env) });
  const publish = createCloudSamplePreviewPublisher({ baseUrl: 'https://portal.example', credential, enroll: async () => {}, sendSnapshot: transport.sendSnapshot });
  const sample = await publish(42, () => '<html><body>SAMPLE PATIENT — 17-OH PROGESTERONE</body></html>');
  const response = await worker.fetch(new Request(sample.url), env);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /SAMPLE PATIENT.*17-OH PROGESTERONE/);
});
