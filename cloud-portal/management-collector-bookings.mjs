import PatientAge from '../frontend/scripts/patient-age.js';
import { accountForRequest, readSmallJson, sameOrigin } from './management-auth.mjs';
import { chooseCollectionFee, priceCollectorBooking } from './collector-pricing.mjs';
import { RETENTION_MS } from './retention.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: {
  'content-type':'application/json; charset=utf-8', 'cache-control':'private, no-store', 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer',
} });
const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), b => b.toString(16).padStart(2, '0')).join('');

async function bodyJson(request) {
  if (!request.body || Number(request.headers.get('content-length') || 0) > 16384) throw new Error('Invalid request');
  const reader = request.body.getReader(), chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 16384) { await reader.cancel(); throw new Error('Invalid request'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function handleCollectorBookings(request, env, now = Date.now()) {
  const actor = await accountForRequest(request, env, now);
  if (!actor) return reply(401, { message:'Sign in required' });
  let permissions;
  try { permissions = JSON.parse(actor.permissions_json); } catch { permissions = []; }
  if (!['agent','associate'].includes(actor.role) || !Array.isArray(permissions) || !permissions.includes('manage_patients') || !permissions.includes('manage_billing')) return reply(403, { message:'Collector or associate billing access required' });
  const link = await env.DB.prepare('SELECT source_associate_key FROM management_collector_links WHERE lab_id=? AND account_id=? AND active=1').bind(actor.lab_id, actor.id).first();
  if (!link) return reply(403, { message:'Collector is not linked to this lab' });
  if (request.method === 'GET') {
    const bookingId = new URL(request.url).searchParams.get('bookingId');
    if (bookingId !== null) {
      if (!UUID.test(bookingId)) return reply(400, {message:'Invalid booking ID'});
      const row = await env.DB.prepare(`SELECT bill_no,data_json,created_at,sync_status FROM management_collector_bookings
        WHERE booking_id=? AND lab_id=? AND collector_account_id=? AND expires_at>?`).bind(bookingId.toLowerCase(),actor.lab_id,actor.id,now).first();
      if (!row) return reply(404, {message:'Booking not found'});
      return reply(200, {billNo:row.bill_no,...JSON.parse(row.data_json),createdAt:row.created_at,syncStatus:row.sync_status});
    }
    const { results=[] } = await env.DB.prepare(`SELECT bill_no, data_json, created_at, sync_status FROM management_collector_bookings
      WHERE lab_id=? AND collector_account_id=? AND expires_at>? ORDER BY created_at DESC LIMIT 50`).bind(actor.lab_id, actor.id, now).all();
    return reply(200, { bookings: results.map(row => ({ billNo:row.bill_no, ...JSON.parse(row.data_json), createdAt:row.created_at, syncStatus:row.sync_status })) });
  }
  if (request.method === 'DELETE') {
    if (!sameOrigin(request)) return reply(403, { message:'Forbidden' });
    const bookingId = new URL(request.url).searchParams.get('bookingId');
    if (!UUID.test(bookingId || '')) return reply(400, { message:'Invalid booking ID' });
    const id = bookingId.toLowerCase();
    const row = await env.DB.prepare('SELECT booking_id, sync_status, expires_at, data_json FROM management_collector_bookings WHERE booking_id=? AND lab_id=? AND collector_account_id=?')
      .bind(id, actor.lab_id, actor.id).first();
    if (!row) return reply(404, { message:'Booking not found' });
    if (row.expires_at <= now) return reply(410, { message:'This online bill has expired' });
    if (row.sync_status !== 'pending') return reply(409, { message:'This booking has already synced to the lab. Delete it at the lab.' });
    const existing = JSON.parse(row.data_json || '{}');
    const del = env.DB.prepare("DELETE FROM management_collector_bookings WHERE booking_id=? AND lab_id=? AND collector_account_id=? AND sync_status='pending'")
      .bind(id, actor.lab_id, actor.id);
    if (existing.collectionRequestId) {
      const [deleted] = await env.DB.batch([
        del,
        env.DB.prepare("UPDATE management_collection_requests SET status='accepted', bill_booking_id=NULL, local_sync_status='pending' WHERE request_id=? AND lab_id=? AND assignee_id=? AND bill_booking_id=? AND NOT EXISTS (SELECT 1 FROM management_collector_bookings WHERE booking_id=?)")
          .bind(existing.collectionRequestId, actor.lab_id, actor.id, id, id),
      ]);
      if (deleted?.meta?.changes !== 1) return reply(409, { message:'This booking has already synced to the lab. Delete it at the lab.' });
    } else {
      const deleted = await del.run();
      if (deleted?.meta?.changes !== 1) return reply(409, { message:'This booking has already synced to the lab. Delete it at the lab.' });
    }
    return reply(200, { deleted:true, bookingId:id });
  }
  if (request.method === 'PATCH') {
    if (!sameOrigin(request)) return reply(403, { message:'Forbidden' });
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { message:'Invalid request' });
    let input;
    try { input = await bodyJson(request); } catch { return reply(400, { message:'Invalid request' }); }
    const patient = input?.patient;
    if (!input || !UUID.test(input.bookingId || '')
      || (input?.doctorName !== undefined && (typeof input.doctorName !== 'string' || input.doctorName.length > 120))
      || !patient || typeof patient !== 'object' || Array.isArray(patient)
      || Object.keys(patient).some(k => !['name','phone','address','age','gender'].includes(k))
      || typeof patient.name !== 'string' || !patient.name.trim() || patient.name.length > 150
      || typeof patient.phone !== 'string' || patient.phone.length > 40 || typeof patient.address !== 'string' || patient.address.length > 300
      || !PatientAge.validOnline(patient.age)
      || !['male','female','other','unknown'].includes(patient.gender)
      || !Number.isSafeInteger(input.collectionFeePaise) || input.collectionFeePaise < 0
      || (actor.role==='associate' && input.collectionFeePaise!==0)
      || Object.keys(input).some(k => !['bookingId','patient','doctorName','items','collectionFeePaise','amountPaidPaise','paymentMode'].includes(k))) return reply(400, { message:'Invalid booking details' });
    const id = input.bookingId.toLowerCase();
    const row = await env.DB.prepare('SELECT bill_no, data_json, created_at, sync_status, expires_at FROM management_collector_bookings WHERE booking_id=? AND lab_id=? AND collector_account_id=?')
      .bind(id, actor.lab_id, actor.id).first();
    if (!row) return reply(404, { message:'Booking not found' });
    if (row.expires_at <= now) return reply(410, { message:'This online bill has expired' });
    if (row.sync_status !== 'pending') return reply(409, { message:'This booking has already synced to the lab. Edit it at the lab.' });
    const existing = JSON.parse(row.data_json || '{}');
    const catalogue = await env.DB.prepare(`SELECT c.revision,c.items_json,c.collection_fee_paise,l.display_name FROM management_catalogue_state c
      JOIN management_labs l ON l.lab_id=c.lab_id AND l.active=1 WHERE c.lab_id=?`).bind(actor.lab_id).first();
    if (!catalogue) return reply(503, { message:'The lab catalogue has not synchronized yet' });
    const normalizedPatient = { name:patient.name.trim(), phone:patient.phone.trim(), address:patient.address.trim(), age:PatientAge.parse(patient.age), gender:patient.gender };
    if (existing.collectionRequestId && JSON.stringify(existing.patient) !== JSON.stringify(normalizedPatient)) {
      return reply(409, { message:'Patient details must match the assigned collection request' });
    }
    let priced;
    try {
      const fee = chooseCollectionFee(catalogue.collection_fee_paise, input.collectionFeePaise);
      priced = priceCollectorBooking({ items:input.items, catalogue:JSON.parse(catalogue.items_json), collectionFeePaise:fee, amountPaidPaise:input.amountPaidPaise, paymentMode:input.paymentMode });
    } catch { return reply(400, { message:'Invalid tests, prices, collection fee or payment' }); }
    const updatedData = {
      ...existing,
      doctorName: (input.doctorName ?? existing.doctorName ?? "").trim(),
      labName: catalogue.display_name,
      patient: normalizedPatient,
      catalogueRevision: catalogue.revision,
      ...priced,
    };
    const canonical = {
      bookingId: id,
      ...(updatedData.doctorName ? {doctorName:updatedData.doctorName} : {}),
      catalogueRevision: catalogue.revision,
      patient: normalizedPatient,
      items: input.items,
      collectionFeePaise: input.collectionFeePaise,
      amountPaidPaise: input.amountPaidPaise,
      paymentMode: input.paymentMode,
      ...(existing.collectionRequestId ? { collectionRequestId: existing.collectionRequestId } : {}),
    };
    const newHash = await hash(JSON.stringify(canonical));
    const updated = await env.DB.prepare("UPDATE management_collector_bookings SET request_hash=?, data_json=? WHERE booking_id=? AND lab_id=? AND collector_account_id=? AND sync_status='pending' AND expires_at>?")
      .bind(newHash, JSON.stringify(updatedData), id, actor.lab_id, actor.id, now).run();
    if (updated?.meta?.changes !== 1) return reply(409, { message:'This booking has already synced to the lab. Edit it at the lab.' });
    return reply(200, { billNo:row.bill_no, ...updatedData, createdAt:row.created_at, syncStatus:'pending' });
  }
  if (request.method !== 'POST') return reply(405, { message:'Method not allowed' });
  if (!sameOrigin(request)) return reply(403, { message:'Forbidden' });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { message:'Invalid request' });
  let input;
  try { input = await bodyJson(request); } catch { return reply(400, { message:'Invalid request' }); }
  const patient = input?.patient;
  if (!input || !UUID.test(input.bookingId || '') || !Number.isSafeInteger(input.catalogueRevision) || input.catalogueRevision < 1
    || (input?.doctorName !== undefined && (typeof input.doctorName !== 'string' || input.doctorName.length > 120))
    || !patient || typeof patient !== 'object' || Array.isArray(patient)
    || Object.keys(patient).some(k => !['name','phone','address','age','gender'].includes(k))
    || typeof patient.name !== 'string' || !patient.name.trim() || patient.name.length > 150
    || typeof patient.phone !== 'string' || patient.phone.length > 40 || typeof patient.address !== 'string' || patient.address.length > 300
    || !PatientAge.validOnline(patient.age)
    || !['male','female','other','unknown'].includes(patient.gender)
    || !Number.isSafeInteger(input.collectionFeePaise) || input.collectionFeePaise < 0
    || (input.collectionRequestId !== undefined && !UUID.test(input.collectionRequestId || ''))
    || (actor.role==='associate' && input.collectionFeePaise!==0)
    || Object.keys(input).some(k => !['bookingId','catalogueRevision','patient','doctorName','items','collectionFeePaise','amountPaidPaise','paymentMode','collectionRequestId'].includes(k))) return reply(400,{message:'Invalid booking details'});
  const canonical = { bookingId:input.bookingId.toLowerCase(), catalogueRevision:input.catalogueRevision,
    ...(input.doctorName?.trim() ? {doctorName:input.doctorName.trim()} : {}),
    patient:{name:patient.name.trim(),phone:patient.phone.trim(),address:patient.address.trim(),age:PatientAge.parse(patient.age),gender:patient.gender},
    items:input.items, collectionFeePaise:input.collectionFeePaise ?? null, amountPaidPaise:input.amountPaidPaise, paymentMode:input.paymentMode,
    ...(input.collectionRequestId ? {collectionRequestId:input.collectionRequestId.toLowerCase()} : {}) };
  const requestHash = await hash(JSON.stringify(canonical));
  const previous = await env.DB.prepare('SELECT request_hash,bill_no,data_json,created_at,sync_status,expires_at FROM management_collector_bookings WHERE booking_id=? AND lab_id=? AND collector_account_id=?').bind(canonical.bookingId,actor.lab_id,actor.id).first();
  if (previous) {
    if (previous.expires_at <= now) return reply(410,{message:'This online bill has expired'});
    if (previous.request_hash !== requestHash) return reply(409,{message:'Booking request conflicts with an earlier request'});
    return reply(200,{billNo:previous.bill_no,...JSON.parse(previous.data_json),createdAt:previous.created_at,syncStatus:previous.sync_status});
  }
  let collectionRequest=null;
  if(canonical.collectionRequestId) {
    collectionRequest=await env.DB.prepare('SELECT patient_json,status,local_patient_code,local_sync_status,expires_at FROM management_collection_requests WHERE request_id=? AND lab_id=? AND assignee_id=?').bind(canonical.collectionRequestId,actor.lab_id,actor.id).first();
    if(!collectionRequest || collectionRequest.expires_at<=now)return reply(404,{message:'Collection request not found'});
    if(collectionRequest.status!=='accepted')return reply(409,{message:'Accept this collection request before billing, or it has already been billed'});
    if(JSON.stringify(JSON.parse(collectionRequest.patient_json))!==JSON.stringify(canonical.patient))return reply(409,{message:'Patient details must match the assigned collection request'});
  }
  const catalogue = await env.DB.prepare(`SELECT c.revision,c.snapshot_hash,c.items_json,c.collection_fee_paise,l.display_name FROM management_catalogue_state c
    JOIN management_labs l ON l.lab_id=c.lab_id AND l.active=1 WHERE c.lab_id=?`).bind(actor.lab_id).first();
  if (!catalogue) return reply(503,{message:'The lab catalogue has not synchronized yet'});
  if (catalogue.revision !== input.catalogueRevision) return reply(409,{message:'Lab prices have changed. Refresh the catalogue before billing.'});
  let priced;
  try {
    const fee = chooseCollectionFee(catalogue.collection_fee_paise, input.collectionFeePaise);
    priced = priceCollectorBooking({items:input.items,catalogue:JSON.parse(catalogue.items_json),collectionFeePaise:fee,amountPaidPaise:input.amountPaidPaise,paymentMode:input.paymentMode});
  } catch { return reply(400,{message:'Invalid tests, collection fee or payment'}); }
  const billNo=`ONLINE-${canonical.bookingId.toUpperCase()}`;
  // The token is generated by the server, persisted with the booking and
  // delivered unchanged to the lab. A retry returns the same saved token.
  let supportsOnlinePortalToken=false;
  if (env.REPORTS?.get) {
    try { const profile=await env.REPORTS.get(`bill-profiles/${actor.lab_id}.json`); supportsOnlinePortalToken=profile ? (await profile.json()).supportsOnlinePortalToken===true : false; }
    catch { return reply(503,{message:'Lab bill profile is temporarily unavailable'}); }
  }
  const patientPortalToken=supportsOnlinePortalToken ? Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('') : null;
  const data={bookingId:canonical.bookingId,labName:catalogue.display_name,...(canonical.doctorName ? {doctorName:canonical.doctorName} : {}),patient:canonical.patient,associateKey:link.source_associate_key,catalogueRevision:catalogue.revision,...(canonical.collectionRequestId ? {collectionRequestId:canonical.collectionRequestId,...(collectionRequest.local_patient_code?{collectionPatientCode:collectionRequest.local_patient_code}:{})} : {}),...(patientPortalToken ? {patientPortalToken} : {}),...priced};
  const insertion=env.DB.prepare(`INSERT OR IGNORE INTO management_collector_bookings
    (booking_id,lab_id,collector_account_id,request_hash,bill_no,data_json,created_at,expires_at)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM management_catalogue_state c JOIN management_labs l ON l.lab_id=c.lab_id
      JOIN management_accounts a ON a.lab_id=l.lab_id JOIN management_collector_links k ON k.lab_id=a.lab_id AND k.account_id=a.id
      WHERE c.lab_id=? AND c.revision=? AND c.snapshot_hash=? AND l.active=1 AND a.id=? AND a.active=1 AND k.active=1)
      ${canonical.collectionRequestId ? "AND EXISTS (SELECT 1 FROM management_collection_requests WHERE request_id=? AND lab_id=? AND assignee_id=? AND status='accepted' AND expires_at>?)" : ''}`)
    .bind(canonical.bookingId,actor.lab_id,actor.id,requestHash,billNo,JSON.stringify(data),now,now+RETENTION_MS,
      actor.lab_id,catalogue.revision,catalogue.snapshot_hash,actor.id,...(canonical.collectionRequestId?[canonical.collectionRequestId,actor.lab_id,actor.id,now]:[]));
  let inserted;
  if(canonical.collectionRequestId) {
    const results=await env.DB.batch([insertion,env.DB.prepare("UPDATE management_collection_requests SET status='billed',bill_booking_id=?,local_sync_status='pending' WHERE request_id=? AND lab_id=? AND assignee_id=? AND status='accepted' AND EXISTS (SELECT 1 FROM management_collector_bookings WHERE booking_id=? AND lab_id=? AND collector_account_id=?)")
      .bind(canonical.bookingId,canonical.collectionRequestId,actor.lab_id,actor.id,canonical.bookingId,actor.lab_id,actor.id)]);
    inserted=results[0];
  } else inserted=await insertion.run();
  {
    const winner = await env.DB.prepare('SELECT request_hash,bill_no,data_json,created_at,sync_status,expires_at FROM management_collector_bookings WHERE booking_id=? AND lab_id=? AND collector_account_id=?').bind(canonical.bookingId,actor.lab_id,actor.id).first();
    if (!winner || winner.request_hash !== requestHash) return reply(409,{message:'Booking request conflicts with an earlier request'});
    if (winner.expires_at <= now) return reply(410,{message:'This online bill has expired'});
    return reply(inserted?.meta?.changes ? 201 : 200,{billNo:winner.bill_no,...JSON.parse(winner.data_json),createdAt:winner.created_at,syncStatus:winner.sync_status});
  }
}

export async function cleanupCollectorBookings(env, now=Date.now()) {
  await env.DB.prepare('DELETE FROM management_collector_bookings WHERE expires_at<=?').bind(now).run();
}

// The caller must authenticate the installation for labId before invoking this.
// Delivery is at least once; the lab must commit idempotently before it acks.
export async function handleCollectorOutbox(request, env, labId, now=Date.now()) {
  if (request.method === 'GET') {
    const row = await env.DB.prepare(`SELECT booking_id,bill_no,data_json,created_at,expires_at FROM management_collector_bookings
      WHERE lab_id=? AND sync_status='pending' AND expires_at>? ORDER BY created_at,booking_id LIMIT 1`).bind(labId,now).first();
    if (!row) return reply(200,{booking:null});
    return reply(200,{booking:{commandId:row.booking_id,labId,type:'collector_booking_created',
      payload:{billNo:row.bill_no,...JSON.parse(row.data_json),createdAt:row.created_at,expiresAt:row.expires_at}}});
  }
  if (request.method !== 'POST') return reply(405,{message:'Method not allowed'});
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(415,{message:'Invalid request'});
  let data;
  try { data=await readSmallJson(request); } catch { return reply(400,{message:'Invalid request'}); }
  if (!data || !UUID.test(data.bookingId || '') || typeof data.billNo !== 'string' || (data.patientCode !== undefined && (typeof data.patientCode !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(data.patientCode))) || Object.keys(data).some(key=>!['bookingId','billNo','patientCode'].includes(key))) return reply(400,{message:'Invalid acknowledgement'});
  const row=await env.DB.prepare('SELECT bill_no,data_json,expires_at FROM management_collector_bookings WHERE booking_id=? AND lab_id=?').bind(data.bookingId.toLowerCase(),labId).first();
  if (!row || (JSON.parse(row.data_json).billNo || row.bill_no) !== data.billNo) return reply(404,{message:'Booking not found'});
  if (row.expires_at <= now) return reply(410,{message:'Booking has expired'});
  const updated=await env.DB.prepare("UPDATE management_collector_bookings SET sync_status='applied', data_json=CASE WHEN ? IS NULL THEN data_json ELSE json_set(data_json,'$.patientCode',?) END WHERE booking_id=? AND lab_id=? AND bill_no=? AND expires_at>? AND (? IS NULL OR json_extract(data_json,'$.patientCode') IS NULL OR json_extract(data_json,'$.patientCode')=?)")
    .bind(data.patientCode||null,data.patientCode||null,data.bookingId.toLowerCase(),labId,row.bill_no,now,data.patientCode||null,data.patientCode||null).run();
  if (updated?.meta?.changes!==1) return reply(409,{message:'Acknowledgement conflicts with the recorded patient ID'});
  return reply(200,{acknowledged:true});
}
