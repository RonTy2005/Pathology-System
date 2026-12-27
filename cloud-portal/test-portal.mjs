// This entry point is for the isolated, fictional-data portal only. The asset
// module is generated from the draft website when the test Worker is deployed.
import portal from './worker.mjs';
import { cleanupManagementAuth } from './management-auth.mjs';
import { cleanupCollectorBookings } from './management-collector-bookings.mjs';
import assets from './test-assets.mjs';

const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow, noarchive',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/management/')) {
      return portal.fetch(request, { DB: env.DB, REPORTS:env.REPORTS, MANAGEMENT_ENABLED: '1' }, ctx);
    }
    // The test database can accept collector provisioning for explicitly
    // enrolled fictional labs. Installation authentication is still required.
    if (/^\/internal\/(collector-provision|bill-profile)\/lab_[a-f0-9]{32}$/.test(url.pathname)) {
      return portal.fetch(request, { DB: env.DB, REPORTS:env.REPORTS, MANAGEMENT_ENABLED: '1', COLLECTOR_PROVISION_ENABLED: '1' }, ctx);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Not found', { status: 404, headers });
    const path = url.pathname === '/' || url.pathname === '/index.html' ? '/signin.html' : url.pathname;
    const asset = assets[path];
    if (!asset) return new Response('Not found', { status: 404, headers });
    return new Response(request.method === 'HEAD' ? null : asset.body, { headers: { ...headers, 'content-type': asset.type } });
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(Promise.all([cleanupManagementAuth(env), cleanupCollectorBookings(env)]));
  },
};
