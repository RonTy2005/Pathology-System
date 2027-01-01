import PatientAge from '../frontend/scripts/patient-age.js';
import { handlePushSubscription, notifyOwnersPush } from './web-push.mjs';
import { readRegistrationBilling, submitTransfer } from './registration-billing.mjs';
import { checkInstallation } from './licensing.mjs';
import { snapshotDeadline } from './retention.mjs';
import { accountForRequest, handleManagementAuth, cleanupManagementAuth, readSmallJson } from './management-auth.mjs';
import { publishMonitoring, readMonitoring } from './management-monitoring.mjs';
import { handleAccounts } from './management-accounts.mjs';
import { handleOwnerManagement } from './management-owner.mjs';
import { readCases } from './management-cases.mjs';
import { handleCollectionRequests,readCollectionAssignees,cleanupCollectionRequests,handleCollectionRequestSync,readInstallationAssignees } from './management-collection-requests.mjs';
import { publishCatalogue, readCollectorCatalogue } from './management-catalogue.mjs';
import { handleIdentityPreflight } from './management-identity.mjs';
import { handleCollectorBookings, cleanupCollectorBookings, handleCollectorOutbox } from './management-collector-bookings.mjs';
import { linkCollector } from './management-collector-link.mjs';
import { provisionCollector } from './management-collector-provision.mjs';
import { putBillProfile, getBillProfile } from './management-bill-profile.mjs';
import { handleStaffOutbox } from './management-staff-outbox.mjs';
import { pushStaffAccount } from './management-staff-push.mjs';
import { revokeStaffAccount } from './management-staff-revoke.mjs';

// The legacy LAB_CREDENTIALS secret remains supported for the initial pilot.
// New installations enroll independent credentials, storing only their hashes.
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
const studioCredit = '<footer class="nexora-studio-credit">By <a href="https://nexorawebstudios.xyz/" rel="noopener noreferrer">Nexora Web Studios</a></footer>';
const studioCreditStyle = '<style>.nexora-studio-credit{margin:20px auto;padding:8px 16px;text-align:center;color:#6c827c;font:12px/1.5 system-ui,-apple-system,Segoe UI,Arial,sans-serif}.nexora-studio-credit a{color:#11786a;text-decoration:none;font-weight:600}.nexora-studio-credit a:hover{text-decoration:underline}@media print{.nexora-studio-credit{display:none!important}}</style>';

function withStudioCredit(html) {
  const credit = studioCreditStyle + studioCredit;
  return /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, `${credit}</body>`) : html + credit;
}

function renderPendingBookingBill(booking, profile) {
  const money = paise => `₹${((Number(paise) || 0) / 100).toFixed(2)}`;
  const labName = profile?.businessName || booking.labName || 'Diagnostic Centre';
  const address = profile?.address || '';
  const phone = profile?.phone || '';
  const bookedDate = booking.createdAt ? new Date(booking.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '';
  const patient = booking.patient || {};
  const lines = Array.isArray(booking.lines) ? booking.lines : [];
  const subtotal = Number.isSafeInteger(booking.subtotalPaise) ? booking.subtotalPaise : lines.reduce((sum, item) => sum + (item.pricePaise || 0), 0);
  const rowsHtml = lines.map((line, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(line.name)}${line.code ? `<div class="code">${escapeHtml(line.code)}</div>` : ''}</td><td class="num">${money(line.pricePaise)}</td></tr>`).join('');
  return withStudioCredit(`<!doctype html>
<html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bill ${escapeHtml(booking.billNo || '')} | ${escapeHtml(labName)}</title>
<style>
*{box-sizing:border-box}body{margin:0;padding:24px 14px;background:#eef5f2;color:#143631;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif}
.sheet{max-width:760px;margin:0 auto;background:#fff;border:1px solid #d4e5de;border-top:6px solid #0a6f60;border-radius:14px;padding:28px;box-shadow:0 12px 32px rgba(13,53,48,.07)}
.head{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;padding-bottom:18px;border-bottom:1px solid #cfe2da}
.brand h1{margin:2px 0 4px;font-size:22px;color:#0e332d}.meta{font-size:12.5px;color:#5a756d}
.bill-meta{text-align:right}.badge{display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:750;background:#fff4db;color:#8e5807;border:1px solid #f0d08a}
.bill-no{margin-top:8px;font-weight:800;font-size:14px;color:#113630;font-family:ui-monospace,Consolas,monospace}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px 20px;padding:18px 0;border-bottom:1px solid #e6f0ec}
.field span{display:block;font-size:11px;color:#6c857d;text-transform:uppercase;letter-spacing:.05em;font-weight:700}
.field strong{display:block;font-size:14px;color:#113630;margin-top:2px;overflow-wrap:anywhere}
table{width:100%;border-collapse:collapse;margin-top:18px;font-size:13.5px}
th,td{padding:10px 12px;border:1px solid #dcebe5;text-align:left;vertical-align:top}
th{background:#f0f8f5;color:#355d52;font-size:11px;text-transform:uppercase;letter-spacing:.05em}
th.num,td.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.code{font-size:11px;color:#6a847c;font-family:ui-monospace,Consolas,monospace;margin-top:2px}
.summary{margin:18px 0 0 auto;max-width:290px}
.sum-row{display:flex;justify-content:space-between;padding:7px 10px;border-bottom:1px solid #e5efeb;font-size:13.5px;font-variant-numeric:tabular-nums}
.sum-row.total{background:#e7f6f1;color:#085d50;font-weight:800;border-radius:8px;border:0;margin:4px 0}
.note{margin-top:18px;padding:12px 14px;border-radius:10px;background:#f7fbf9;border:1px solid #dcebe5;font-size:12.5px;color:#4f6d64}
.actions{max-width:760px;margin:14px auto 0;display:flex;justify-content:flex-end}
.print-btn{border:0;border-radius:10px;padding:10px 18px;background:#0a6f60;color:#fff;font:inherit;font-weight:700;cursor:pointer}
.print-btn:hover{background:#08594d}
@media(max-width:560px){body{padding:12px 8px}.sheet{padding:18px 14px}.head{flex-direction:column}.bill-meta{text-align:left}.grid{grid-template-columns:1fr}.summary{max-width:none}}
@media print{body{background:#fff;padding:0}.sheet{box-shadow:none;border:0;border-top:4px solid #0a6f60;border-radius:0;padding:16px}.actions{display:none!important}}
</style></head><body>
<div class="sheet">
  <div class="head">
    <div class="brand">
      <div class="meta" style="font-weight:800;letter-spacing:.09em;color:#0a6f60">ONLINE BOOKING RECEIPT</div>
      <h1>${escapeHtml(labName)}</h1>
      ${address ? `<div class="meta">${escapeHtml(address)}</div>` : ''}
      ${phone ? `<div class="meta">Phone: ${escapeHtml(phone)}</div>` : ''}
    </div>
    <div class="bill-meta">
      <span class="badge">Recorded online · Awaiting lab sync</span>
      <div class="bill-no">${escapeHtml(booking.billNo || '')}</div>
      ${bookedDate ? `<div class="meta">${escapeHtml(bookedDate)}</div>` : ''}
    </div>
  </div>
  <div class="grid">
    ${booking.patientCode ? `<div class="field"><span>Patient ID</span><strong>${escapeHtml(booking.patientCode)}</strong></div>` : ''}
    ${booking.doctorName ? `<div class="field"><span>Referred by</span><strong>${escapeHtml(booking.doctorName)}</strong></div>` : ''}
    <div class="field"><span>Patient name</span><strong>${escapeHtml(patient.name || 'Patient')}</strong></div>
    <div class="field"><span>Phone</span><strong>${escapeHtml(patient.phone || '—')}</strong></div>
    <div class="field"><span>Age / Gender</span><strong>${escapeHtml(PatientAge.format(patient.age, 'yrs', '—'))} · ${escapeHtml(patient.gender || 'unknown')}</strong></div>
    <div class="field"><span>Payment mode</span><strong style="text-transform:uppercase">${escapeHtml(booking.paymentMode || 'cash')}</strong></div>
    ${patient.address ? `<div class="field" style="grid-column:1/-1"><span>Address</span><strong>${escapeHtml(patient.address)}</strong></div>` : ''}
  </div>
  <table><thead><tr><th style="width:42px">#</th><th>Test</th><th class="num" style="width:120px">Amount</th></tr></thead><tbody>${rowsHtml}</tbody></table>
  <div class="summary">
    <div class="sum-row"><span>Tests subtotal</span><strong>${money(subtotal)}</strong></div>
    ${booking.collectionFeePaise > 0 ? `<div class="sum-row"><span>Collection fee</span><strong>${money(booking.collectionFeePaise)}</strong></div>` : ''}
    <div class="sum-row total"><span>Total</span><span>${money(booking.totalPaise)}</span></div>
    <div class="sum-row"><span>Amount paid</span><strong>${money(booking.amountPaidPaise)}</strong></div>
    <div class="sum-row"><span>Amount due</span><strong>${money(booking.duePaise)}</strong></div>
  </div>
  <div class="note">This bill has been recorded online and is waiting to synchronize with the lab server. Your official lab bill and reports will appear on this same link once synchronized.</div>
</div>
<div class="actions"><button class="print-btn" type="button" onclick="window.print()">Print / Save PDF</button></div>
</body></html>`);
}

function renderStatusPage(data, token, links) {
  const paid = data.paymentComplete;
  const ready = data.reports.length > 0;
  const stateTitle = !paid ? 'Payment pending' : ready ? 'Your reports are ready' : 'Your reports are being prepared';
  const stateText = !paid
    ? 'Your reports will be available here once your bill is paid in full.'
    : ready ? 'Select a report below to view it.' : 'Please check back later for your reports.';
  const billUrl = `/api/patient-reports/${encodeURIComponent(token)}/bill`;
  const reportContent = links.length
    ? `<div class="report-list">${links.map(({ label, url }) => `<a class="report-link" href="${escapeHtml(url)}"><span class="document-icon" aria-hidden="true">&#x25A4;</span><span class="report-name">${escapeHtml(label)}</span><span class="open-label">View <span aria-hidden="true">&#8599;</span></span></a>`).join('')}</div>`
    : `<div class="empty"><span class="empty-icon" aria-hidden="true">&#x25A4;</span><p>${paid ? 'No reports are available yet.' : 'Reports will appear here after payment is complete.'}</p></div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>Report status | LabShield</title>
<style>
:root{font-family:system-ui,-apple-system,"Segoe UI",Arial,sans-serif;color:#173b3b;background:#f1f7f5;font-synthesis:none}*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 92% 2%,#d5eee7 0,transparent 33%),#f1f7f5;min-height:100vh}a{color:inherit}a:focus-visible{outline:3px solid #1c857b;outline-offset:3px}.topbar{background:#103f3a;color:white;border-bottom:1px solid #174e47}.topbar-inner{max-width:920px;margin:auto;padding:18px 24px;display:flex;align-items:center;gap:11px}.brand-icon{display:grid;place-items:center;width:36px;height:36px;border-radius:11px;background:#2d7568;color:white;font-size:24px;line-height:1}.brand-name{font-size:17px;font-weight:750;letter-spacing:.01em}.brand-sub{font-size:11px;color:#bedbd2;letter-spacing:.08em;text-transform:uppercase;margin-top:1px}.container{max-width:920px;margin:auto;padding:39px 24px 60px}.eyebrow{color:#167b6f;font-size:11px;font-weight:800;letter-spacing:.13em;text-transform:uppercase}.intro{display:flex;align-items:end;justify-content:space-between;gap:20px;margin-bottom:24px}h1{font-size:clamp(28px,5vw,38px);line-height:1.15;letter-spacing:-.035em;margin:8px 0 7px;color:#153d38}.intro p{margin:0;color:#5a7470;font-size:15px}.shield{font-size:13px;color:#587a72;white-space:nowrap}.panel{background:#fff;border:1px solid #dbe9e4;border-radius:19px;box-shadow:0 12px 32px rgba(30,79,65,.055)}.identity{padding:24px;display:grid;grid-template-columns:1fr 1fr;gap:20px}.label{display:block;color:#748a84;font-size:11px;letter-spacing:.07em;font-weight:750;text-transform:uppercase;margin-bottom:7px}.value{font-size:16px;font-weight:700;overflow-wrap:anywhere}.identity .value:first-letter{text-transform:uppercase}.status{margin-top:16px;padding:22px 24px;display:flex;gap:16px;align-items:flex-start}.status-icon{width:42px;height:42px;border-radius:14px;background:#def3e9;color:#138464;display:grid;place-items:center;flex:none;font-size:23px;font-weight:700}.status.pending .status-icon{background:#fff0d6;color:#b86d0c}.status-copy{flex:1;min-width:0}.status-top{display:flex;align-items:center;justify-content:space-between;gap:12px}.status h2{font-size:18px;letter-spacing:-.015em;margin:0;color:#143e37}.status p{font-size:14px;line-height:1.55;color:#607c74;margin:6px 0 0}.badge{border-radius:999px;background:#e1f5eb;color:#157451;padding:6px 10px;font-size:11px;font-weight:750;white-space:nowrap}.pending .badge{background:#fff2dc;color:#996014}.reports{margin-top:26px}.section-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0 1px 13px}.section-heading h2{font-size:18px;letter-spacing:-.02em;margin:0}.section-heading span{font-size:12px;color:#748b83}.report-list{overflow:hidden}.report-link{display:flex;align-items:center;gap:14px;padding:17px 19px;text-decoration:none;min-height:70px}.report-link+.report-link{border-top:1px solid #edf3f0}.report-link:hover{background:#f4faf7}.document-icon,.empty-icon{width:40px;height:40px;display:grid;place-items:center;flex:none;border-radius:12px;background:#e7f5f0;color:#16816e;font-size:21px}.report-name{font-size:14px;font-weight:700;flex:1;overflow-wrap:anywhere}.open-label{color:#087f70;font-size:13px;font-weight:750;white-space:nowrap}.empty{padding:26px;display:flex;align-items:center;gap:14px;color:#6b837b;font-size:14px}.empty p{margin:0;line-height:1.5}.bill{margin-top:16px;padding:19px 22px;display:flex;align-items:center;justify-content:space-between;gap:16px}.bill strong{font-size:14px;display:block}.bill span{color:#71877f;font-size:12px;display:block;margin-top:4px}.bill-button{flex:none;border:1px solid #b7ddd2;color:#087b69;border-radius:10px;padding:10px 15px;font-size:13px;font-weight:750;text-decoration:none;background:#f2fbf7}.bill-button:hover{background:#e4f5ee}.foot{font-size:12px;line-height:1.6;color:#789087;text-align:center;margin:25px 10px 0}@media(max-width:560px){.topbar-inner{padding:15px 18px}.container{padding:28px 16px 40px}.intro{align-items:start}.shield{display:none}.identity{padding:20px;grid-template-columns:1fr;gap:16px}.status{padding:19px}.status-top{align-items:flex-start;flex-direction:column;gap:8px}.section-heading span{font-size:11px}.bill{padding:18px}.report-link{padding:15px}.foot{margin-top:20px}}
</style></head><body><header class="topbar"><div class="topbar-inner"><span class="brand-icon" aria-hidden="true">+</span><div><div class="brand-name">LabShield</div><div class="brand-sub">Patient portal</div></div></div></header>
<main class="container"><div class="intro"><div><div class="eyebrow">Your visit</div><h1>Report status</h1><p>View your bill and access available reports.</p></div><div class="shield">&#10003; &nbsp;Your visit details</div></div>
<section class="panel identity" aria-label="Patient and visit details"><div><span class="label">Patient name</span><div class="value">${escapeHtml(data.patientName || 'Patient')}</div></div><div><span class="label">Bill / registration number</span><div class="value">${escapeHtml(data.billNo || '—')}</div></div></section>
<section class="panel status${paid ? '' : ' pending'}" aria-label="Visit status"><span class="status-icon" aria-hidden="true">${paid && ready ? '&#10003;' : '&#8230;'}</span><div class="status-copy"><div class="status-top"><h2>${stateTitle}</h2><span class="badge">${paid ? 'Payment complete' : 'Payment pending'}</span></div><p>${stateText}</p></div></section>
<section class="reports" aria-labelledby="reports-heading"><div class="section-heading"><h2 id="reports-heading">Your reports</h2><span>${links.length ? `${links.length} available` : 'Report availability'}</span></div><div class="panel">${reportContent}</div></section>
<section class="panel bill" aria-label="Your bill"><div><strong>Need your bill?</strong><span>View your digital payment receipt.</span></div><a class="bill-button" href="${escapeHtml(billUrl)}">View bill &nbsp;&#8599;</a></section>
<p class="foot">For questions about your reports or payment, please contact your diagnostic centre.</p></main>${studioCreditStyle}${studioCredit}</body></html>`;
}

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
  if (offered.length < 32 || offered.length > 128) return false;
  let expectedHash;
  if (typeof expected === 'string' && expected.length >= 32) expectedHash = await digest(expected);
  else {
    const row = await env.DB.prepare('SELECT credential_hash FROM portal_labs WHERE lab_id = ?').bind(labId).first();
    expectedHash = row?.credential_hash;
  }
  if (!/^[a-f0-9]{64}$/.test(expectedHash || '')) return false;
  const [a, b] = [expectedHash, await digest(offered)];
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

async function expireVisit(env, tokenHash, row) {
  // Mark first: this blocks an in-flight or future sync from restoring data.
  await env.DB.prepare('INSERT OR IGNORE INTO portal_revocations (token_hash, lab_id) VALUES (?, ?)')
    .bind(tokenHash, row.lab_id).run();
  let cursor;
  do {
    const page = await env.REPORTS.list({ prefix: `${row.lab_id}/${tokenHash}/`, ...(cursor ? { cursor } : {}) });
    if (page.objects.length) await env.REPORTS.delete(page.objects.map(item => item.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  await env.DB.prepare('DELETE FROM portal_visits WHERE token_hash = ? AND lab_id = ?').bind(tokenHash, row.lab_id).run();
  if (env.MANAGEMENT_ENABLED === '1') await env.DB.prepare('DELETE FROM management_case_assignments WHERE token_hash = ? AND lab_id = ?').bind(tokenHash, row.lab_id).run();
}

function expiredResponse(asHtml = false, status = 410) {
  const message = 'Please contact the lab for a copy of your report or bill.';
  if (!asHtml) return reply(status, { message });
  return reply(status, `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>Online copy unavailable | LabShield</title>
    <style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#eef6f4;color:#153c38;font:16px/1.55 system-ui,sans-serif}
    main{max-width:26rem;margin:1rem;padding:2rem;background:white;border-radius:16px;border:1px solid #d2e6e0}
    h1{font-size:1.45rem;line-height:1.25}strong{color:#087a6c}p{margin-bottom:0}</style></head>
    <body><main><strong>LabShield</strong><h1>This online copy is unavailable</h1>
    <p>The link may be incorrect or may have expired. Online copies are available for up to 30 days.</p>
    <p><strong>${message}</strong></p></main></body></html>`, 'text/html; charset=utf-8');
}

export async function cleanupExpired(env, now = Date.now()) {
  // Bound D1 and R2 calls per scheduled invocation. Legacy rows are examined as
  // well so their original billing date can be recovered from the snapshot.
  const { results = [] } = await env.DB.prepare('SELECT token_hash, lab_id, object_key, expires_at, updated_at FROM portal_visits WHERE expires_at IS NULL OR expires_at <= ? ORDER BY expires_at LIMIT 6').bind(now).all();
  for (const row of results) {
    let deadline = row.expires_at;
    if (deadline == null) {
      const object = await env.REPORTS.get(row.object_key);
      const snapshot = object ? await object.json() : null;
      deadline = snapshotDeadline(snapshot, row.updated_at);
      if (deadline == null) continue;
      await env.DB.prepare('UPDATE portal_visits SET expires_at = ? WHERE token_hash = ? AND expires_at IS NULL').bind(deadline, row.token_hash).run();
    }
    if (deadline <= now) await expireVisit(env, row.token_hash, row);
  }
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(cleanupExpired(env));
    if (env.MANAGEMENT_ENABLED === '1') { ctx.waitUntil(cleanupManagementAuth(env)); ctx.waitUntil(cleanupCollectorBookings(env)); ctx.waitUntil(cleanupCollectionRequests(env)); }
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/management/')) {
      if (env.MANAGEMENT_ENABLED !== '1') return reply(503, { message: 'Staff sign-in is not available yet.' });
      if (['POST','PATCH','PUT','DELETE'].includes(request.method) && url.pathname!=='/api/management/session') {
        const actor=await accountForRequest(request,env);
        if (actor?.plan==='forever_free' && (await readRegistrationBilling(env,actor.lab_id)).overduePaise>0) {
          return reply(423,{message:'Registration fees are overdue. Only viewing existing records is available.'});
        }
      }
      if (url.pathname === '/api/management/monitoring' && request.method === 'GET') return readMonitoring(request, env);
      if (url.pathname === '/api/management/cases' && request.method === 'GET') return readCases(request, env);
      if (url.pathname === '/api/management/collection-requests') return handleCollectionRequests(request,env);
      if (url.pathname === '/api/management/collection-assignees' && request.method === 'GET') return readCollectionAssignees(request,env);
      if (url.pathname === '/api/management/collector-catalogue' && request.method === 'GET') return readCollectorCatalogue(request, env);
      if (url.pathname === '/api/management/bill-profile' && request.method === 'GET') return getBillProfile(request, env);
      if (url.pathname === '/api/management/collector-bookings') return handleCollectorBookings(request, env);
      if (url.pathname === '/api/management/push') return handlePushSubscription(request, env);
      if (url.pathname === '/api/management/accounts') return handleAccounts(request, env);
      if (['/api/management/labs','/api/management/licenses','/api/management/license-history','/api/management/pairing','/api/management/payments'].includes(url.pathname)) return handleOwnerManagement(request, env);
      return handleManagementAuth(request, env);
    }
    const collectionSync=url.pathname.match(/^\/internal\/collection-requests\/(lab_[a-f0-9]{32})$/);
    if(collectionSync) {
      if(env.MANAGEMENT_ENABLED!=='1')return reply(503,{message:'Management is not available yet.'});
      if(!await authorized(request,env,collectionSync[1]))return reply(403,{message:'Forbidden'});
      return handleCollectionRequestSync(request,env,collectionSync[1]);
    }
    const collectionAssignees=url.pathname.match(/^\/internal\/collection-assignees\/(lab_[a-f0-9]{32})$/);
    if(collectionAssignees && request.method==='GET') {
      if(env.MANAGEMENT_ENABLED!=='1')return reply(503,{message:'Management is not available yet.'});
      if(!await authorized(request,env,collectionAssignees[1]))return reply(403,{message:'Forbidden'});
      return readInstallationAssignees(env,collectionAssignees[1]);
    }
    const catalogue = url.pathname.match(/^\/internal\/collector-catalogue\/(lab_[a-f0-9]{32})$/);
    if (catalogue && request.method === 'PUT') {
      if (env.MANAGEMENT_ENABLED !== '1') return reply(503, { message: 'Management is not available yet.' });
      if (!await authorized(request, env, catalogue[1])) return reply(403, { message: 'Forbidden' });
      return publishCatalogue(request, env, catalogue[1]);
    }
    const billProfile = url.pathname.match(/^\/internal\/bill-profile\/(lab_[a-f0-9]{32})$/);
    if (billProfile && request.method === 'PUT') {
      if (env.MANAGEMENT_ENABLED !== '1') return reply(503,{message:'Management is not available yet.'});
      if (!await authorized(request,env,billProfile[1])) return reply(403,{message:'Forbidden'});
      return putBillProfile(request,env,billProfile[1]);
    }
    const identityPreflight = url.pathname.match(/^\/internal\/staff-preflight\/(lab_[a-f0-9]{32})$/);
    if (identityPreflight && request.method === 'POST') {
      if (env.MANAGEMENT_ENABLED !== '1' || env.STAFF_SYNC_ENABLED !== '1') return reply(404, { message: 'Not found' });
      if (!await authorized(request, env, identityPreflight[1])) return reply(403, { message: 'Forbidden' });
      return handleIdentityPreflight(request, env, identityPreflight[1]);
    }
    const collectorOutbox = url.pathname.match(/^\/internal\/collector-bookings\/(lab_[a-f0-9]{32})$/);
    if (collectorOutbox && ['GET','POST'].includes(request.method)) {
      if (env.MANAGEMENT_ENABLED !== '1') return reply(503, { message: 'Management is not available yet.' });
      if (!await authorized(request, env, collectorOutbox[1])) return reply(403, { message: 'Forbidden' });
      return handleCollectorOutbox(request, env, collectorOutbox[1]);
    }
    const collectorLink = url.pathname.match(/^\/internal\/collector-link\/(lab_[a-f0-9]{32})$/);
    if (collectorLink && request.method === 'POST') {
      if (env.MANAGEMENT_ENABLED !== '1') return reply(503,{message:'Management is not available yet.'});
      if (!await authorized(request,env,collectorLink[1])) return reply(403,{message:'Forbidden'});
      return linkCollector(request,env,collectorLink[1]);
    }
    const collectorProvision = url.pathname.match(/^\/internal\/collector-provision\/(lab_[a-f0-9]{32})$/);
    if (collectorProvision && request.method === 'POST') {
      if (env.MANAGEMENT_ENABLED !== '1' || env.COLLECTOR_PROVISION_ENABLED !== '1') return reply(404,{message:'Not found'});
      if (!await authorized(request,env,collectorProvision[1])) return reply(403,{message:'Forbidden'});
      return provisionCollector(request,env,collectorProvision[1]);
    }
    const staffOutbox = url.pathname.match(/^\/internal\/staff-accounts\/(lab_[a-f0-9]{32})$/);
    if (staffOutbox && ['GET','POST'].includes(request.method)) {
      if (env.MANAGEMENT_ENABLED !== '1' || env.STAFF_SYNC_ENABLED !== '1') return reply(404,{message:'Not found'});
      if (!await authorized(request,env,staffOutbox[1])) return reply(403,{message:'Forbidden'});
      return handleStaffOutbox(request,env,staffOutbox[1]);
    }
    const staffPush = url.pathname.match(/^\/internal\/staff-push\/(lab_[a-f0-9]{32})$/);
    if (staffPush && request.method === 'POST') {
      if (env.MANAGEMENT_ENABLED !== '1' || env.STAFF_SYNC_ENABLED !== '1') return reply(404,{message:'Not found'});
      if (!await authorized(request,env,staffPush[1])) return reply(403,{message:'Forbidden'});
      return pushStaffAccount(request,env,staffPush[1]);
    }
    const staffRevoke = url.pathname.match(/^\/internal\/staff-revoke\/(lab_[a-f0-9]{32})$/);
    if (staffRevoke && request.method === 'POST') {
      if (env.MANAGEMENT_ENABLED !== '1' || env.STAFF_SYNC_ENABLED !== '1') return reply(404,{message:'Not found'});
      if (!await authorized(request,env,staffRevoke[1])) return reply(403,{message:'Forbidden'});
      return revokeStaffAccount(request,env,staffRevoke[1]);
    }
    const monitoring = url.pathname.match(/^\/internal\/monitoring\/(lab_[a-f0-9]{32})$/);
    if (monitoring && request.method === 'POST') {
      if (env.MANAGEMENT_ENABLED !== '1') return reply(503, { message: 'Monitoring is not available yet.' });
      if (!await authorized(request, env, monitoring[1])) return reply(403, { message: 'Forbidden' });
      return publishMonitoring(request, env, monitoring[1]);
    }
    const licence = url.pathname.match(/^\/internal\/labs\/(lab_[a-f0-9]{32})\/(license|registration-payment)$/);
    if (licence && request.method === 'POST') {
      if (env.MANAGEMENT_ENABLED !== '1') return reply(503, {});
      if (!await authorized(request, env, licence[1])) return reply(403, {});
      if(licence[2]==='registration-payment'){
        let data;
        try { data=await readSmallJson(request); } catch { return reply(400,{}); }
        const status=await submitTransfer(env,licence[1],data);
        if (status === 201) {
          const lab = await env.DB.prepare('SELECT display_name FROM management_labs WHERE lab_id=?').bind(licence[1]).first();
          const rupeesText = Number.isSafeInteger(data?.amountPaise) ? `₹${(data.amountPaise / 100).toFixed(2)}` : 'Payment';
          const task = notifyOwnersPush(env, {
            title: 'Payment marked as paid',
            body: `${lab?.display_name || licence[1]} marked ${rupeesText} paid (${data?.reference || 'UPI'}). Tap to review.`,
            url: '/workspace/',
          });
          if (ctx?.waitUntil) ctx.waitUntil(task); else await task;
        }
        return reply(status,{submitted:status===201});
      }
      return checkInstallation(request,env,licence[1]);
    }
    const registration = url.pathname.match(/^\/internal\/labs\/(lab_[a-f0-9]{32})$/);
    if (registration && request.method === 'PUT') {
      // Enrollment is public so an installation can bootstrap without shipping
      // a shared secret. It must be rate limited before writing to D1.
      if (!env.ENROLL_RATE_LIMITER) return reply(503, { message: 'Enrollment temporarily unavailable' });
      const source = request.headers.get('cf-connecting-ip') || 'unknown';
      const [overall, perSource] = await Promise.all([
        env.ENROLL_RATE_LIMITER.limit({ key: 'enrollment' }),
        env.ENROLL_RATE_LIMITER.limit({ key: `source:${source}` }),
      ]);
      if (!overall.success || !perSource.success) return reply(429, { message: 'Please retry later' });
      const offered = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      if (!/^[a-f0-9]{64}$/.test(offered)) return reply(403, { message: 'Forbidden' });
      const labId = registration[1];
      const credentialHash = await digest(offered);
      await env.DB.prepare('INSERT OR IGNORE INTO portal_labs (lab_id, credential_hash) VALUES (?, ?)').bind(labId, credentialHash).run();
      if (!await authorized(request, env, labId)) return reply(409, { message: 'Lab identity unavailable' });
      // Only the verified QR installation can create its own tenant. Use its
      // ID as a placeholder until the first bill profile supplies a name.
      if (env.MANAGEMENT_ENABLED === '1') {
        try {
          let name = labId, requiresPairing = false;
          try {
            const data = await readSmallJson(request);
            requiresPairing = data?.requiresPairing === true;
            if (typeof data?.name === 'string' && data.name.trim() && data.name.trim() !== 'Your Diagnostic Centre') {
              name = data.name.trim().slice(0,150);
            }
          } catch { /* Legacy QR clients send an empty request. */ }
          await env.DB.prepare(`INSERT INTO management_labs (lab_id, display_name, online_ids_enabled)
            VALUES (?, ?, 0) ON CONFLICT(lab_id) DO NOTHING`).bind(labId, name).run();
          if (requiresPairing) {
            // An upgraded installation needs a licence even when its online
            // accounts predate pairing. Re-enrollment preserves existing grants.
            await env.DB.prepare('INSERT OR IGNORE INTO management_license_bindings(lab_id) VALUES (?)').bind(labId).run();
          }
          const lab = await env.DB.prepare('SELECT active FROM management_labs WHERE lab_id = ?').bind(labId).first();
          return reply(200, { ok: true, linked: !!lab, active: lab?.active === 1 });
        } catch {
          // A management outage must not prevent QR uploads. The app retries.
          console.warn('Website lab linking unavailable during QR enrollment');
        }
      }
      return reply(200, { ok: true });
    }
    const revocation = url.pathname.match(/^\/internal\/revoke\/([a-z0-9][a-z0-9_-]{0,63})$/);
    if (revocation && request.method === 'POST') {
      const labId = revocation[1];
      if (!await authorized(request, env, labId)) return reply(403, { message: 'Forbidden' });
      let data;
      try { data = await request.json(); } catch { return reply(400, { message: 'Invalid request' }); }
      if (!TOKEN.test(data?.token || '')) return reply(400, { message: 'Invalid request' });
      const tokenHash = await digest(data.token);
      const current = await env.DB.prepare('SELECT lab_id, object_key FROM portal_visits WHERE token_hash = ?').bind(tokenHash).first();
      if (current && current.lab_id !== labId) return reply(409, { message: 'Token unavailable' });
      await env.DB.prepare(`INSERT OR IGNORE INTO portal_revocations (token_hash, lab_id)
        SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM portal_visits WHERE token_hash = ? AND lab_id <> ?)`)
        .bind(tokenHash, labId, tokenHash, labId).run();
      const revoked = await env.DB.prepare('SELECT lab_id FROM portal_revocations WHERE token_hash = ?').bind(tokenHash).first();
      if (revoked?.lab_id !== labId) return reply(409, { message: 'Token unavailable' });
      await env.DB.prepare('DELETE FROM portal_visits WHERE token_hash = ? AND lab_id = ?').bind(tokenHash, labId).run();
      if (env.MANAGEMENT_ENABLED === '1') await env.DB.prepare('DELETE FROM management_case_assignments WHERE token_hash = ? AND lab_id = ?').bind(tokenHash, labId).run();
      // Acknowledgement only after all stored versions are removed. A retry is
      // safe if either the database update or bucket cleanup fails.
      let cursor;
      do {
        const page = await env.REPORTS.list({ prefix: `${labId}/${tokenHash}/`, ...(cursor ? { cursor } : {}) });
        if (page.objects.length) await env.REPORTS.delete(page.objects.map((item) => item.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      return reply(200, { ok: true });
    }
    const fileUpload = url.pathname.match(/^\/internal\/files\/([a-z0-9][a-z0-9_-]{0,63})$/);
    if (fileUpload && request.method === 'POST') {
      const labId = fileUpload[1];
      if (!await authorized(request, env, labId)) return reply(403, { message: 'Forbidden' });
      if (Number(request.headers.get('content-length') || 0) > MAX_BYTES) return reply(413, { message: 'File too large' });
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > MAX_BYTES) return reply(413, { message: 'File too large' });
      let file;
      try { file = JSON.parse(raw); } catch { return reply(400, { message: 'Invalid file' }); }
      if (!TOKEN.test(file?.token || '') || !FILE_TYPES.has(file.contentType) || !/^[a-f0-9]{64}$/.test(file.contentHash || '')
          || typeof file.contentBase64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.contentBase64)
          || await digest(file.contentBase64) !== file.contentHash) return reply(400, { message: 'Invalid file' });
      const tokenHash = await digest(file.token);
      const existing = await env.DB.prepare('SELECT lab_id FROM portal_visits WHERE token_hash = ?').bind(tokenHash).first();
      if (existing && existing.lab_id !== labId) return reply(409, { message: 'Token unavailable' });
      if (await env.DB.prepare('SELECT lab_id FROM portal_revocations WHERE token_hash = ?').bind(tokenHash).first()) return reply(410, { message: 'Access revoked' });
      const key = `${labId}/${tokenHash}/files/${file.contentHash}`;
      await env.REPORTS.put(key, file.contentBase64, { httpMetadata: { contentType: 'text/plain' } });
      if (await env.DB.prepare('SELECT lab_id FROM portal_revocations WHERE token_hash = ?').bind(tokenHash).first()) {
        await env.REPORTS.delete(key);
        return reply(410, { message: 'Access revoked' });
      }
      return reply(200, { ok: true });
    }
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
            && (typeof r.html === 'string' || (FILE_TYPES.has(r.contentType) && ((typeof r.contentBase64 === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(r.contentBase64)) || /^[a-f0-9]{64}$/.test(r.contentHash || '')))))
          || new Set(data.reports.map((r) => r.id)).size !== data.reports.length) return reply(400, { message: 'Invalid snapshot' });
      const tokenHash = await digest(data.token);
      const revoked = await env.DB.prepare('SELECT lab_id FROM portal_revocations WHERE token_hash = ?').bind(tokenHash).first();
      if (revoked) return reply(410, { message: 'Access revoked' });
      for (const report of data.reports) {
        if (report.contentHash && !(await env.REPORTS.head(`${labId}/${tokenHash}/files/${report.contentHash}`))) return reply(400, { message: 'Report file not uploaded' });
      }
      const snapshotHash = await digest(raw);
      const current = await env.DB.prepare('SELECT lab_id, revision, snapshot_hash, object_key, expires_at, updated_at FROM portal_visits WHERE token_hash = ?').bind(tokenHash).first();
      if (current && current.lab_id !== labId) return reply(409, { message: 'Token unavailable' });
      let expiresAt = snapshotDeadline(data, current?.updated_at || new Date().toISOString());
      if (current?.expires_at != null) expiresAt = Math.min(expiresAt, current.expires_at);
      if (expiresAt <= Date.now()) {
        if (current) await expireVisit(env, tokenHash, current);
        return expiredResponse();
      }
      if (current && data.revision <= current.revision) {
        if (data.revision === current.revision && snapshotHash === current.snapshot_hash) return reply(200, { ok: true });
        return reply(409, { message: 'Outdated revision', currentRevision: current.revision });
      }
      const objectKey = `${labId}/${tokenHash}/${data.revision}-${snapshotHash}`;
      await env.REPORTS.put(objectKey, raw, { httpMetadata: { contentType: 'application/json' } });
      const result = await env.DB.prepare(`INSERT INTO portal_visits (token_hash, lab_id, revision, snapshot_hash, object_key, expires_at)
        SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM portal_revocations WHERE token_hash = ?)
        ON CONFLICT(token_hash) DO UPDATE SET revision = excluded.revision,
        snapshot_hash = excluded.snapshot_hash, object_key = excluded.object_key, expires_at = MIN(COALESCE(portal_visits.expires_at, excluded.expires_at), excluded.expires_at), updated_at = CURRENT_TIMESTAMP
        WHERE portal_visits.lab_id = excluded.lab_id AND portal_visits.revision < excluded.revision
          AND NOT EXISTS (SELECT 1 FROM portal_revocations WHERE token_hash = excluded.token_hash)`)
        .bind(tokenHash, labId, data.revision, snapshotHash, objectKey, expiresAt, tokenHash).run();
      if (!result.meta?.changes) {
        // Concurrent retries may upload the exact same immutable object. Never
        // delete it if another request has already committed that object.
        const winner = await env.DB.prepare('SELECT lab_id, revision, snapshot_hash, object_key FROM portal_visits WHERE token_hash = ?').bind(tokenHash).first();
        if (winner?.object_key === objectKey && winner.lab_id === labId && winner.revision === data.revision && winner.snapshot_hash === snapshotHash) return reply(200, { ok: true });
        if (winner?.object_key !== objectKey) await env.REPORTS.delete(objectKey);
        return reply(409, { message: 'Outdated revision or access revoked', ...(winner?.lab_id === labId ? { currentRevision: winner.revision } : {}) });
      }
      // The committed pointer no longer references the previous version. A
      // later update can only advance the revision, so it cannot reuse it.
      if (current?.object_key && current.object_key !== objectKey) {
        try { await env.REPORTS.delete(current.object_key); } catch { /* upload succeeded; cleanup can be retried separately */ }
      }
      return reply(200, { ok: true });
    }
    const statusToken = url.pathname === '/report-status.html' ? url.searchParams.get('token') : null;
    const match = statusToken && TOKEN.test(statusToken)
      ? [url.pathname, statusToken, 'status-page']
      : url.pathname.match(/^\/api\/patient-reports\/([A-Za-z0-9_-]{40,128})\/(status|bill|report|imaging-reports\/\d+|imaging-text-reports\/\d+)$/);
    if (!match && request.method === 'GET' && (url.pathname === '/report-status.html' || url.pathname.startsWith('/api/patient-reports/')))
      return expiredResponse(!url.pathname.endsWith('/status'),404);
    if (!match || request.method !== 'GET') return reply(404, { message: 'Not found' });
    const tokenHash = await digest(match[1]);
    const row = await env.DB.prepare('SELECT lab_id, object_key, expires_at, updated_at FROM portal_visits WHERE token_hash = ?').bind(tokenHash).first();
    if (!row) {
      if (env.MANAGEMENT_ENABLED === '1' && ['bill', 'status', 'status-page'].includes(match[2])
        && !await env.DB.prepare('SELECT 1 FROM portal_revocations WHERE token_hash=?').bind(tokenHash).first()) {
        const pendingRow = await env.DB.prepare(`SELECT lab_id, bill_no, data_json, created_at FROM management_collector_bookings
          WHERE json_extract(data_json, '$.patientPortalToken') = ? AND expires_at > ? LIMIT 1`).bind(match[1], Date.now()).first();
        if (pendingRow) {
          const booking = { billNo: pendingRow.bill_no, ...JSON.parse(pendingRow.data_json), createdAt: pendingRow.created_at };
          let profile = null;
          if (env.REPORTS?.get) {
            try {
              const profileObj = await env.REPORTS.get(`bill-profiles/${pendingRow.lab_id}.json`);
              if (profileObj) profile = await profileObj.json();
            } catch { /* Render cleanly without lab profile metadata if unavailable. */ }
          }
          if (match[2] === 'bill') return reply(200, renderPendingBookingBill(booking, profile), 'text/html; charset=utf-8');
          const statusData = {
            patientName: booking.patient?.name || '',
            billNo: booking.billNo || '',
            registeredAt: booking.createdAt ? new Date(booking.createdAt).toISOString() : '',
            paymentComplete: booking.duePaise === 0,
            reports: [],
          };
          if (match[2] === 'status') return reply(200, {
            ...statusData,
            paymentStatus: statusData.paymentComplete ? 'paid' : 'payment_pending',
            reportStatus: 'in_progress',
            reportAvailable: false,
            reports: [],
            message: 'Your booking has been recorded online and is waiting to synchronize with the laboratory server.',
          });
          return reply(200, renderStatusPage(statusData, match[1], []), 'text/html; charset=utf-8');
        }
      }
      return expiredResponse(match[2] !== 'status', 404);
    }
    const object = await env.REPORTS.get(row.object_key);
    if (!object) return expiredResponse(match[2] !== 'status',404);
    const data = await object.json();
    const expiresAt = row.expires_at ?? snapshotDeadline(data, row.updated_at);
    if (expiresAt != null && expiresAt <= Date.now()) {
      await expireVisit(env, tokenHash, row);
      return expiredResponse(match[2] !== 'status');
    }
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
      return reply(200, renderStatusPage(data, match[1], links), 'text/html; charset=utf-8');
    }
    if (match[2] === 'bill') return reply(200, withStudioCredit(data.billHtml), 'text/html; charset=utf-8');
    if (!data.paymentComplete) return reply(403, { message: 'Payment required' });
    const visitTestId = url.searchParams.get('visitTestId');
    const testId = url.searchParams.get('testId');
    const reportId = url.searchParams.get('id') || (visitTestId && testId ? `pathology-${visitTestId}-${testId}` : null)
      || (match[2].startsWith('imaging-reports/') ? `imaging-${match[2].split('/')[1]}` : null)
      || (match[2].startsWith('imaging-text-reports/') ? `imaging-text-${match[2].split('/')[1]}` : null);
    const report = data.reports.find((item) => item.id === reportId);
    if (!report) return expiredResponse(true,404);
    if (typeof report.html === 'string') return reply(200, withStudioCredit(report.html), 'text/html; charset=utf-8');
    if (!FILE_TYPES.has(report.contentType)) return expiredResponse(true,503);
    try {
      let contentBase64 = report.contentBase64;
      if (report.contentHash) {
        const file = await env.REPORTS.get(`${row.lab_id}/${tokenHash}/files/${report.contentHash}`);
        if (!file) return expiredResponse(true,404);
        contentBase64 = await file.text();
      }
      let bytes;
      if (typeof Uint8Array.fromBase64 === 'function') bytes = Uint8Array.fromBase64(contentBase64);
      else {
        const decoded = atob(contentBase64);
        bytes = new Uint8Array(decoded.length);
        for (let i = 0; i < decoded.length; i += 1) bytes[i] = decoded.charCodeAt(i);
      }
      return new Response(bytes, { status: 200, headers: { ...security, 'content-type': report.contentType, 'content-disposition': 'inline', 'content-security-policy': "sandbox; default-src 'none'" } });
    } catch { return expiredResponse(true,503); }
  },
};
