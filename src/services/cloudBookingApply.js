const PatientAge = require('../../frontend/scripts/patient-age');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MONEY_MAX = 100000000000;
const money = value => Number.isSafeInteger(value) && value >= 0 && value <= MONEY_MAX;

// Called only inside the booking inbox's exclusive database transaction.
// All dependencies must use that transaction's connection. If any reference
// or value is invalid the caller rolls back and does not acknowledge the bill.
function createCloudBookingApplier({ run, get, nextPatientCode, createToken, assignTechnician, logAction }) {
  return async function applyBooking(data) {
    const shortBill=/^OB-\d{6,}$/.test(data?.billNo || '');
    const onlineCode=/^OP-\d{6,}$/.test(data?.patientCode || '') ? data.patientCode : null;
    if (!data || !UUID.test(data.bookingId || '') || (!shortBill && data.billNo !== `ONLINE-${data.bookingId.toUpperCase()}`)
      || (shortBill && (data.collectionRequestId ? data.patientCode !== data.collectionPatientCode : !onlineCode))
      || !Number.isSafeInteger(data.createdAt) || !Number.isFinite(new Date(data.createdAt).getTime())
      || (data.doctorName !== undefined && (typeof data.doctorName !== "string" || data.doctorName.length > 120))
      || !data.patient || typeof data.patient.name !== 'string' || !data.patient.name.trim() || data.patient.name.length > 150
      || typeof data.patient.phone !== 'string' || data.patient.phone.length > 40 || typeof data.patient.address !== 'string' || data.patient.address.length > 300
      || !PatientAge.validOnline(data.patient.age)
      || !['male','female','other','unknown'].includes(data.patient.gender)
      || typeof data.associateKey !== 'string' || data.associateKey.length > 100
      || !Array.isArray(data.lines) || !data.lines.length || data.lines.length > 100
      || ![data.subtotalPaise,data.collectionFeePaise,data.totalPaise,data.amountPaidPaise,data.duePaise].every(money)
      || data.totalPaise !== data.subtotalPaise + data.collectionFeePaise || data.duePaise !== data.totalPaise - data.amountPaidPaise
      || !['cash','upi','card'].includes(data.paymentMode)
      || data.paymentStatus !== (data.duePaise === 0 ? 'paid' : data.amountPaidPaise > 0 ? 'partial' : 'due')) throw new Error('Invalid online booking');
    const collector = await get(`SELECT a.id,a.name,a.associate_code,COALESCE(s.staff_user_id,o.audit_user_id) AS staff_user_id,
      COALESCE(s.collector_username,o.online_username) AS online_username,CASE WHEN s.staff_user_id IS NOT NULL THEN 'agent' ELSE 'associate' END AS online_role FROM cloud_collector_identity c
      JOIN associates a ON a.id=c.associate_id LEFT JOIN staff_collector_links s ON s.associate_id=a.id
      LEFT JOIN online_associate_links o ON o.associate_id=a.id WHERE c.source_associate_key=? AND a.active=1 AND (s.staff_user_id IS NOT NULL OR o.audit_user_id IS NOT NULL)
      UNION ALL SELECT a.id,a.name,a.associate_code,t.user_id,'!retired-'||t.source_associate_key,t.role
      FROM retired_online_links t JOIN associates a ON a.id=t.associate_id
      WHERE t.source_associate_key=?`, [data.associateKey,data.associateKey]);
    if (!collector) throw new Error('Collector is not linked to this installation');
    const tests = [], seen = new Set();
    let subtotal = 0;
    for (const line of data.lines) {
      const match = /^test_([1-9]\d{0,14})$/.exec(line?.testKey || '');
      const id = match ? Number(match[1]) : NaN;
      if (!Number.isSafeInteger(id) || seen.has(id) || !money(line.pricePaise) || typeof line.name !== 'string' || !line.name.trim() || line.name.length > 200) throw new Error('Invalid online test');
      seen.add(id);
      const test = await get('SELECT * FROM tests WHERE id = ?', [id]);
      if (!test) throw new Error('A booked test is missing from the local catalogue');
      if (await get('SELECT bundle_test_id FROM test_bundle_items WHERE bundle_test_id = ? LIMIT 1', [id])) throw new Error('A booked test has become a bundle and requires review');
      subtotal += line.pricePaise;
      if (!money(subtotal)) throw new Error('Invalid test total');
      tests.push({ test, line });
    }
    if (subtotal !== data.subtotalPaise) throw new Error('Online test totals do not match');
    const bookedAt = new Date(data.createdAt).toISOString();
    // Never infer patient identity from a matching name or phone number.
    let patient;
    if(data.collectionRequestId) {
      if(!UUID.test(data.collectionRequestId) || (data.collectionPatientCode!==undefined && typeof data.collectionPatientCode!=='string') || !collector.online_username)throw new Error('Invalid collection patient identity');
      const existing=await get('SELECT c.patient_id,c.patient_json,p.patient_code FROM collection_requests c JOIN patients p ON p.id=c.patient_id WHERE c.request_id=?',[data.collectionRequestId]);
      if(existing) {
        if((data.collectionPatientCode && existing.patient_code!==data.collectionPatientCode) || JSON.stringify(JSON.parse(existing.patient_json))!==JSON.stringify(data.patient))throw new Error('Collection patient identity conflicts');
        patient={id:existing.patient_id};
      } else {
        if(data.collectionPatientCode && !onlineCode)throw new Error('Collection patient has not synchronized');
        patient=await run('INSERT INTO patients(patient_code,name,age,gender,phone,created_at) VALUES (?,?,?,?,?,?)',
          [onlineCode || await nextPatientCode(),data.patient.name.trim(),data.patient.age,data.patient.gender,data.patient.phone.trim() || null,bookedAt]);
        await run("INSERT INTO collection_requests(request_id,patient_id,patient_json,assignee_username,assignee_role,status,sync_status,created_at) VALUES (?,?,?,?,?,'billed','applied',?)",
          [data.collectionRequestId,patient.id,JSON.stringify(data.patient),collector.online_username,collector.online_role,data.createdAt]);
      }
    } else {
      patient = await run('INSERT INTO patients(patient_code,name,age,gender,phone,created_at) VALUES (?,?,?,?,?,?)',
        [onlineCode || await nextPatientCode(),data.patient.name.trim(),data.patient.age,data.patient.gender,data.patient.phone.trim() || null,bookedAt]);
    }
    // New cloud bookings carry a server-generated token so the same QR can
    // be printed immediately and remain valid when the lab imports the bill.
    const token = data.patientPortalToken || await createToken();
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,128}$/.test(token)) throw new Error('Invalid patient portal token');
    const doctorName = data.doctorName?.trim();
    let doctorId = null;
    if (doctorName && doctorName.toLowerCase() !== 'self') {
      const doctor = await get('SELECT id FROM doctors WHERE LOWER(TRIM(name))=LOWER(?) ORDER BY active DESC,id LIMIT 1', [doctorName]);
      doctorId = doctor?.id ?? (await run('INSERT INTO doctors (name,commission_percent,active,created_at) VALUES (?,0,1,CURRENT_TIMESTAMP)', [doctorName])).id;
    }
    const visit = await run(`INSERT INTO visits (bill_no,patient_id,doctor_id,subtotal,discount,total,amount_paid,amount_due,payment_mode,payment_status,
      associate_id,associate_label,sample_source,collection_fee,collection_address,status,created_by,created_at,patient_portal_token)
      VALUES (?,?,?,?,0,?,?,?,?,?,?,?,'associate',?,?,'registered',?,?,?)`,
    [data.billNo,patient.id,doctorId,data.subtotalPaise/100,data.totalPaise/100,data.amountPaidPaise/100,data.duePaise/100,data.paymentMode,data.paymentStatus,
      collector.id,`${collector.name} (${collector.associate_code})`,data.collectionFeePaise/100,data.patient.address.trim() || null,collector.staff_user_id,bookedAt,token]);
    for (let i=0;i<tests.length;i++) {
      const { test, line }=tests[i];
      const assigned = await assignTechnician(test, i);
      await run("INSERT INTO visit_tests(visit_id,test_id,assigned_to,status,custom_test_name,custom_test_price) VALUES (?,?,?,'pending',?,?)",
        [visit.id,test.id,assigned,line.name.trim(),line.pricePaise/100]);
    }
    await logAction({userId:collector.staff_user_id,action:'online_collector_booking_imported',entityType:'visit',entityId:visit.id,
      meta:{billNo:data.billNo,bookedAt,collectionFeePaise:data.collectionFeePaise,amountPaidPaise:data.amountPaidPaise}});
    return {patientId:patient.id,visitId:visit.id,billNo:data.billNo,patientPortalToken:token};
  };
}
module.exports = { createCloudBookingApplier };
