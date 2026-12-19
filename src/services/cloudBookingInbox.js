const { createHash } = require('node:crypto');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const LAB = /^lab_[a-f0-9]{32}$/;

function canonical(value, depth = 0) {
  if (depth > 12) throw new Error('Booking is too deeply nested');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonical(item, depth + 1)).join(',')}]`;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key], depth + 1)}`).join(',')}}`;
  }
  throw new Error('Invalid booking payload');
}

// The caller must authenticate the cloud service, verify the lab/collector
// relationship and supply a serialized, exclusive database transaction. The
// booking handler must write only to that same transaction and never send data
// or cause any external side effects before commit. This is not an HTTP API.
function createCloudBookingInbox({ expectedLabId, run, get, transaction, applyBooking }) {
  if (!LAB.test(expectedLabId || '')) throw new Error('Invalid lab identity');
  async function initialize() {
    await run(`CREATE TABLE IF NOT EXISTS cloud_booking_inbox (
      command_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, patient_id INTEGER NOT NULL,
      visit_id INTEGER NOT NULL, bill_no TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
  }
  async function apply(envelope) {
    if (!envelope || envelope.labId !== expectedLabId || !UUID.test(envelope.commandId || '')
      || envelope.type !== 'collector_booking_created' || !envelope.payload || typeof envelope.payload !== 'object'
      || Array.isArray(envelope.payload)) throw new Error('Invalid booking envelope');
    const serialized = canonical({ type: envelope.type, payload: envelope.payload });
    if (Buffer.byteLength(serialized, 'utf8') > 64 * 1024) throw new Error('Booking is too large');
    const hash = createHash('sha256').update(serialized).digest('hex');
    return transaction(async () => {
      const existing = await get('SELECT payload_hash, patient_id, visit_id, bill_no FROM cloud_booking_inbox WHERE command_id = ?', [envelope.commandId]);
      if (existing) {
        if (existing.payload_hash !== hash) throw new Error('Booking conflicts with an earlier command');
        return { replayed: true, patientId: existing.patient_id, visitId: existing.visit_id, billNo: existing.bill_no };
      }
      const result = await applyBooking(envelope.payload);
      if (!result || !Number.isSafeInteger(result.patientId) || result.patientId < 1
        || !Number.isSafeInteger(result.visitId) || result.visitId < 1
        || typeof result.billNo !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(result.billNo)) throw new Error('Booking handler returned an invalid result');
      await run('INSERT INTO cloud_booking_inbox(command_id,payload_hash,patient_id,visit_id,bill_no) VALUES (?,?,?,?,?)',
        [envelope.commandId, hash, result.patientId, result.visitId, result.billNo]);
      return { replayed: false, patientId: result.patientId, visitId: result.visitId, billNo: result.billNo };
    });
  }
  return { initialize, apply };
}

module.exports = { createCloudBookingInbox };
