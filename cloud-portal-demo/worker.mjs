// Sample-only connectivity and patient-view demonstration. Never upload real
// patient data to this Worker: it has no authentication or sync endpoints.
const page = (title, content) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${title}</title><style>body{font:16px system-ui,sans-serif;background:#eef5f3;color:#153d37;margin:0;padding:24px}main{max-width:720px;margin:auto;background:white;border:1px solid #cde2dc;border-radius:16px;padding:24px}a{display:inline-block;color:#075f58;margin:8px 16px 8px 0}p{line-height:1.5}.demo{background:#fff2cd;padding:12px;border-radius:8px}.status{padding:12px;background:#e9f7f1;border-radius:8px}</style></head><body><main><p class="demo"><strong>TEST ONLY:</strong> Sample information. This portal is not connected to any lab or patient records.</p><h1>${title}</h1>${content}<p><a href="/demo">Demo home</a></p></main></body></html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers });
    if (url.pathname === '/' || url.pathname === '/demo') {
      return new Response(page('LabShield patient portal demo', '<p>See how a patient could open a bill and report directly.</p><p><strong>Sample patient:</strong> Demo Patient<br><strong>Sample bill:</strong> DEMO-001</p><a href="/demo/bill">View sample bill</a><a href="/demo/report">View sample report</a><a href="/demo/check">Check cloud connections</a>'), { headers });
    }
    if (url.pathname === '/demo/bill') return new Response(page('Sample bill', '<p>Patient: Demo Patient<br>Test: Sample test<br>Total: Rs. 100<br>Paid: Rs. 100<br>Balance: Rs. 0</p><p class="status">Payment complete. The sample report is ready.</p><a href="/demo/report">View sample report</a>'), { headers });
    if (url.pathname === '/demo/report') return new Response(page('Sample report', '<p>Patient: Demo Patient</p><p><strong>Sample test:</strong> Example result</p><p>This is demonstration text, not a medical result.</p>'), { headers });
    if (url.pathname === '/demo/check') {
      let database = false;
      let storage = false;
      try { database = Boolean((await env.DB.prepare('SELECT 1 AS ok').first())?.ok === 1); } catch (_) {}
      // Head on a nonexistent key tests the private R2 binding without creating data.
      try { await env.REPORTS.head('labshield-connectivity-check-only'); storage = true; } catch (_) {}
      return new Response(page('Cloud connection check', `<p>Database: <strong>${database ? 'Connected' : 'Not connected'}</strong></p><p>Private report storage: <strong>${storage ? 'Connected' : 'Not connected'}</strong></p><p>This checks the bindings only. Automatic uploads, payment synchronization and patient access are not implemented by this demo.</p>`), { status: database && storage ? 200 : 503, headers });
    }
    return new Response('Not found', { status: 404, headers });
  },
};
