// Test-only cloud receiver. Configure LAB_CREDENTIALS as a Worker secret JSON
// object mapping each lab ID to its independent random bearer credential.
// Do not deploy for real patient data until end-to-end sync is implemented.
const TOKEN = /^[A-Za-z0-9_-]{40,128}$/;
const LAB = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_BYTES = 16 * 1024 * 1024;
const FILE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const security = {
  'cache-control': 'private, no-store, max-age=0',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow, noarchive',
  'referrer-policy': 'no-referrer',
};
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

function reply(status, body, type = 'application/json; charset=utf-8') {
  return new Response(type.startsWith('application/json') ? JSON.stringify(body) : body, {
    status, headers: { ...security, 'content-type': type,
      ...(type.startsWith('text/html') ? { 'content-security-policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" } : {}) },
  });
}

async function authorized(request, env, labId) {
  let credentials;
  try { credentials = JSON.parse(env.LAB_CREDENTIALS || '{}'); } catch { return false; }
  const expected = credentials[labId];
  const offered = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (typeof expected !== 'string' || expected.length < 32 || offered.length < 32) return false;
  const [a, b] = await Promise.all([digest(expected), digest(offered)]);
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const upload = url.pathname.match(/^\/internal\/sync\/([a-z0-9][a-z0-9_-]{0,63})$/);
    if (upload && request.method === 'POST') {
      const labId = upload[1];
      if (!LAB.test(labId) || !await authorized(request, env, labId)) return reply(403, { message: 'Forbidden' });
      const declared = Number(request.headers.get('content-length') || 0);
      if (declared > MAX_BYTES) return reply(413, { message: 'Snapshot too large' });
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > MAX_BYTES) return reply(413, { message: 'Snapshot too large' });
      let data;
      try { data = JSON.parse(raw); } catch { return reply(400, { message: 'Invalid snapshot' }); }
      if (!TOKEN.test(data.token || '') || !Number.isSafeInteger(data.revision) || data.revision < 1
          || typeof data.paymentComplete !== 'boolean' || typeof data.billHtml !== 'string'
          || !Array.isArray(data.reports) || data.reports.length > 100
          || !data.reports.every((r) => r && ID.test(r.id || '') && typeof r.label === 'string' && r.label.length <= 200
            && (typeof r.html === 'string' || (FILE_TYPES.has(r.contentType) && typeof r.contentBase64 === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(r.contentBase64))))
          || new Set(data.reports.map((r) => r.id)).size !== data.reports.length) return reply(400, { message: 'Invalid snapshot' });
      const tokenHash = await digest(data.token);
      const snapshotHash = await digest(raw);
      const current = await env.DB.prepare('SELECT lab_id, revision, snapshot_hash FROM portal_visits WHERE token_hash = ?').bind(tokenHash).first();
      if (current && current.lab_id !== labId) return reply(409, { message: 'Token unavailable' });
      if (current && data.revision <= current.revision) {
        if (data.revision === current.revision && snapshotHash === current.snapshot_hash) return reply(200, { ok: true });
        return reply(409, { message: 'Outdated revision' });
      }
      const objectKey = `${labId}/${tokenHash}/${data.revision}-${snapshotHash}`;
      await env.REPORTS.put(objectKey, raw, { httpMetadata: { contentType: 'application/json' } });
      const result = await env.DB.prepare(`INSERT INTO portal_visits (token_hash, lab_id, revision, snapshot_hash, object_key)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(token_hash) DO UPDATE SET revision = excluded.revision,
        snapshot_hash = excluded.snapshot_hash, object_key = excluded.object_key, updated_at = CURRENT_TIMESTAMP
        WHERE portal_visits.lab_id = excluded.lab_id AND portal_visits.revision < excluded.revision`)
        .bind(tokenHash, labId, data.revision, snapshotHash, objectKey).run();
      if (!result.meta?.changes) return reply(409, { message: 'Outdated revision' });
      return reply(200, { ok: true });
    }
    const statusToken = url.pathname === '/report-status.html' ? url.searchParams.get('token') : null;
    const match = statusToken && TOKEN.test(statusToken)
      ? [url.pathname, statusToken, 'status-page']
      : url.pathname.match(/^\/api\/patient-reports\/([A-Za-z0-9_-]{40,128})\/(status|bill|report|imaging-reports\/\d+|imaging-text-reports\/\d+)$/);
    if (!match || request.method !== 'GET') return reply(404, { message: 'Not found' });
    const row = await env.DB.prepare('SELECT object_key FROM portal_visits WHERE token_hash = ?').bind(await digest(match[1])).first();
    if (!row) return reply(404, { message: 'Not found' });
    const object = await env.REPORTS.get(row.object_key);
    if (!object) return reply(503, { message: 'Record temporarily unavailable' });
    const data = await object.json();
    const links = data.paymentComplete ? data.reports.map(({ id, label }) => ({ id, label, url: `/api/patient-reports/${encodeURIComponent(match[1])}/report?id=${encodeURIComponent(id)}` })) : [];
    if (match[2] === 'status') return reply(200, {
      patientName: data.patientName || '', billNo: data.billNo || '', registeredAt: data.registeredAt || '',
      paymentStatus: data.paymentComplete ? 'paid' : 'payment_pending',
      reportStatus: data.reports.length ? 'ready' : 'in_progress',
      reportAvailable: data.paymentComplete && data.reports.length > 0,
      paymentComplete: data.paymentComplete, reports: links,
      message: !data.paymentComplete ? 'Your report will be available after the bill is paid in full.' : data.reports.length ? 'Your report is ready to view.' : 'Your report is being prepared by the laboratory team.',
    });
    if (match[2] === 'status-page') {
      const message = !data.paymentComplete ? 'Your report will be available after the bill is paid in full.' : links.length ? 'Your report is ready to view.' : 'Your report is being prepared by the laboratory team.';
      const reportLinks = links.map(({ label, url: link }) => `<p><a href="${escapeHtml(link)}">${escapeHtml(label)}</a></p>`).join('');
      return reply(200, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Report status</title></head><body><main><h1>Report status</h1><p>${escapeHtml(data.patientName)}</p><p>${escapeHtml(data.billNo)}</p><p>${escapeHtml(message)}</p>${reportLinks}</main></body></html>`, 'text/html; charset=utf-8');
    }
    if (match[2] === 'bill') return reply(200, data.billHtml, 'text/html; charset=utf-8');
    if (!data.paymentComplete) return reply(403, { message: 'Payment required' });
    const visitTestId = url.searchParams.get('visitTestId');
    const testId = url.searchParams.get('testId');
    const reportId = url.searchParams.get('id') || (visitTestId && testId ? `pathology-${visitTestId}-${testId}` : null)
      || (match[2].startsWith('imaging-reports/') ? `imaging-${match[2].split('/')[1]}` : null)
      || (match[2].startsWith('imaging-text-reports/') ? `imaging-text-${match[2].split('/')[1]}` : null);
    const report = data.reports.find((item) => item.id === reportId);
    if (!report) return reply(404, { message: 'Not found' });
    if (typeof report.html === 'string') return reply(200, report.html, 'text/html; charset=utf-8');
    if (!FILE_TYPES.has(report.contentType)) return reply(503, { message: 'Report unavailable' });
    try {
      const bytes = Uint8Array.from(atob(report.contentBase64), (char) => char.charCodeAt(0));
      return new Response(bytes, { status: 200, headers: { ...security, 'content-type': report.contentType, 'content-disposition': 'inline', 'content-security-policy': "sandbox; default-src 'none'" } });
    } catch { return reply(503, { message: 'Report unavailable' }); }
  },
};
