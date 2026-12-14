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
  assert.equal(enrolled, 1);
  assert.equal(first.url, again.url);
  assert.notEqual(first.url, other.url);
  assert.match(first.url, /^https:\/\/labsheild\.nexorawebstudios\.xyz\/api\/patient-reports\/[A-Za-z0-9_-]{43}\/report\?id=sample$/);
  assert.equal(sent[0].reports[0].html, first.html);
  assert.equal(sent[0].patientName, 'SAMPLE PATIENT');
  assert.ok(first.html.includes(buildQrCodeDataUrl(first.url)));
  assert.doesNotMatch(first.url, /labtest/i);
});

test('sample preview opens while its QR upload is pending and reports failures', async () => {
  let finish;
  const upload = new Promise(resolve => { finish = resolve; });
  const publisher = createCloudSamplePreviewPublisher({ baseUrl: 'https://portal.example', credential: 'z'.repeat(64),
    enroll: async () => {}, sendSnapshot: () => upload });
  const preview = publisher.start(7, url => `Sample ${url}`);
  assert.match(preview.html, /^Sample https:\/\/portal\.example/);
  assert.equal(publisher.status(7, preview.jobId), 'pending');
  assert.equal(publisher.status(8, preview.jobId), null);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(publisher.status(7, preview.jobId), 'ready');

  const offline = createCloudSamplePreviewPublisher({ baseUrl: 'https://portal.example', credential: 'x'.repeat(64),
    enroll: async () => { throw new Error('offline'); }, sendSnapshot: async () => {} });
  const failed = offline.start(7, () => 'A locally usable preview');
  assert.equal(failed.html, 'A locally usable preview');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(offline.status(7, failed.jobId), 'failed');
});

test('sample uploads for the same test are serialized to avoid an older preview replacing a newer one', async () => {
  const sent = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const publisher = createCloudSamplePreviewPublisher({ baseUrl: 'https://portal.example', credential: 'q'.repeat(64),
    enroll: async () => {}, sendSnapshot: async snapshot => { sent.push(snapshot.reports[0].html); if (sent.length === 1) await gate; } });
  const first = publisher.start(1, () => 'first');
  const second = publisher.start(1, () => 'second');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, ['first']);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, ['first', 'second']);
  assert.equal(publisher.status(1, first.jobId), 'ready');
  assert.equal(publisher.status(1, second.jobId), 'ready');
});

test('printable sample route returns before cloud upload completes and exposes its status', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
  const { get } = require('../src/db/helpers');
  const runtime = require('../src/services/cloudSyncRuntime');
  let release;
  try {
    await require('../src/db/init').initializeDatabase();
    const entry = await get("SELECT id FROM tests WHERE LOWER(name) LIKE '%hemoglobin%' AND active = 1 LIMIT 1");
    assert.ok(entry);
    const gate = new Promise(resolve => { release = resolve; });
    const publisher = createCloudSamplePreviewPublisher({ baseUrl:'https://portal.example', credential:'m'.repeat(64),
      enroll: async () => {}, sendSnapshot: () => gate });
    runtime.setCloudSyncService({ startSamplePreview: publisher.start, samplePreviewStatus: publisher.status });
    const { testRouter } = require('../src/routes/testRoutes');
    const { PERMISSIONS } = require('../src/config/constants');
    function invoke(routePath, query = {}) {
      const route = testRouter.stack.find(layer => layer.route?.path === routePath && layer.route.methods.get).route;
      return new Promise((resolve, reject) => {
        let i=0;
        const res={ statusCode:200, status(n){this.statusCode=n;return this}, set(){return this}, type(){return this},
          json(data){this.body=data;resolve(this);return this}, send(data){this.body=data;resolve(this);return this} };
        const req={ params:{id:String(entry.id)}, query, user:{permissions:[PERMISSIONS.MANAGE_TESTS]}, headers:{}, protocol:'http', get:()=> 'localhost:3000' };
        function next(error){if(error)return reject(error);const layer=route.stack[i++];if(!layer)return reject(Error('No response'));Promise.resolve(layer.handle(req,res,next)).catch(reject)}
        next();
      });
    }
    const page = await invoke('/:id/sample-report');
    assert.equal(page.statusCode,200);
    assert.match(page.body,/Preparing the sample QR link online/);
    const job=page.body.match(/sample-report-status\?job=([a-f0-9]{32})/)?.[1];
    assert.ok(job);
    assert.equal((await invoke('/:id/sample-report-status',{job})).body.state,'pending');
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await invoke('/:id/sample-report-status',{job})).body.state,'ready');
  } finally { release?.(); runtime.setCloudSyncService(null); await connection.closeDatabase(); }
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
