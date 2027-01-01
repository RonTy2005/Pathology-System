const express = require("express");
const { all, get } = require("../db/helpers");
const { allowRoles } = require("../middleware/auth");
const { ROLES, isAdministrativeRole } = require("../config/constants");

const dashboardRouter = express.Router();

function trackingPage(req) {
  const raw = req.query.before;
  const before = raw == null || raw === '' ? null : Number(raw);
  if (before !== null && (!Number.isSafeInteger(before) || before < 1)) {
    const error = new Error('Invalid page cursor'); error.statusCode = 400; throw error;
  }
  return before;
}

function trackingEvent(row) {
  let meta = {};
  try { meta = JSON.parse(row.meta || '{}') || {}; } catch (_) { /* Legacy logs may have no metadata. */ }
  const details = {};
  for (const key of ['patient', 'name', 'patientCode', 'billNo', 'testName', 'tests', 'category', 'amount', 'discount', 'mode', 'newDue', 'previousRegistrationTime', 'enteredRegistrationTime', 'receivedAt', 'reportedAt', 'scanDone', 'parameterCount', 'visitCount', 'testCount', 'reportCount']) {
    const value = meta[key];
    if (typeof value === 'string') details[key] = value.slice(0, 300);
    else if (typeof value === 'number' || typeof value === 'boolean') details[key] = value;
    else if (Array.isArray(value)) details[key] = value.filter(item => typeof item === 'string').slice(0, 20).map(item => item.slice(0, 150));
  }
  const { meta: _meta, ...event } = row;
  return { ...event, details };
}

dashboardRouter.get('/tracking/activity', allowRoles(ROLES.ADMIN), async (req, res, next) => {
  try {
    const before = trackingPage(req);
    const query = String(req.query.q || '').trim().slice(0, 100);
    const from = String(req.query.from || ''), to = String(req.query.to || '');
    const rawUserId = req.query.userId;
    const userId = rawUserId == null || rawUserId === '' ? null : Number(rawUserId);
    if (userId !== null && (!Number.isSafeInteger(userId) || userId < 1)) { const error = new Error('Invalid user'); error.statusCode = 400; throw error; }
    const filter = String(req.query.filter || 'all');
    const allowedFilters = ['all', 'changes', 'backdated', 'backdated_reports', 'repeat_results', 'repeat_prints', 'repeat_visits', 'repeat_patients', 'payments', 'deletions'];
    if (!allowedFilters.includes(filter)) { const error = new Error('Invalid activity filter'); error.statusCode = 400; throw error; }
    if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to))) {
      const error = new Error('Invalid activity date'); error.statusCode = 400; throw error;
    }
    if (from && to && from > to) { const error = new Error('From date must not be after to date'); error.statusCode = 400; throw error; }
    const clauses = ['1=1'], params = [];
    if (before) { clauses.push('l.id < ?'); params.push(before); }
    if (userId !== null) { clauses.push('l.user_id = ?'); params.push(userId); }
    if (from) { clauses.push("date(l.created_at, 'localtime') >= ?"); params.push(from); }
    if (to) { clauses.push("date(l.created_at, 'localtime') <= ?"); params.push(to); }
    if (query) { clauses.push("(l.action LIKE ? OR u.full_name LIKE ? OR u.username LIKE ? OR l.entity_id LIKE ? OR l.meta LIKE ? OR p.name LIKE ? OR p.patient_code LIKE ? OR v.bill_no LIKE ?)"); params.push(...Array(8).fill(`%${query}%`)); }
    const prior = `SELECT COUNT(*) FROM logs prev WHERE prev.action = l.action AND prev.entity_type = l.entity_type AND prev.entity_id = l.entity_id AND prev.id <= l.id`;
    if (filter === 'changes') clauses.push(`(l.action LIKE '%\\_update' ESCAPE '\\' OR l.action LIKE '%\\_updated' ESCAPE '\\' OR l.action IN ('result_entered','report_finalized','imaging_text_report_saved','imaging_text_report_finalized','visit_test_removed'))`);
    if (filter === 'backdated') clauses.push(`l.action IN ('visit_create','patient_register','patient_register_tests','visit_registration_updated') AND CASE WHEN json_valid(l.meta) THEN date(json_extract(l.meta, '$.enteredRegistrationTime'), 'localtime') < date(l.created_at, 'localtime') ELSE 0 END`);
    if (filter === 'backdated_reports') clauses.push(`l.action IN ('report_finalized','imaging_text_report_finalized') AND CASE WHEN json_valid(l.meta) THEN date(json_extract(l.meta, '$.reportedAt'), 'localtime') < date(l.created_at, 'localtime') ELSE 0 END`);
    if (filter === 'repeat_results') clauses.push(`l.action = 'result_entered' AND l.entity_type = 'visit_test' AND l.entity_id IS NOT NULL AND (${prior}) > 1`);
    if (filter === 'repeat_prints') clauses.push(`l.action IN ('report_printed','bill_printed','imaging_report_print_requested') AND l.entity_id IS NOT NULL AND (${prior}) > 1`);
    if (filter === 'repeat_visits') clauses.push(`l.action IN ('visit_create','patient_register','patient_register_tests') AND EXISTS (SELECT 1 FROM visits old WHERE old.patient_id = v.patient_id AND old.id < v.id)`);
    if (filter === 'repeat_patients') clauses.push(`l.action IN ('patient_create','patient_register','patient_register_tests') AND l.entity_type = 'patient' AND TRIM(COALESCE(p.phone, '')) <> '' AND EXISTS (SELECT 1 FROM patients old WHERE old.id < p.id AND old.name = p.name COLLATE NOCASE AND old.phone = p.phone)`);
    if (filter === 'payments') clauses.push(`l.action IN ('payment_collected','due_discount_applied','account_submitted','expense_create','expense_delete')`);
    if (filter === 'deletions') clauses.push(`(l.action LIKE '%\\_delete' ESCAPE '\\' OR l.action LIKE '%\\_deleted' ESCAPE '\\' OR l.action = 'visit_test_removed')`);
    const count = ['repeat_results', 'repeat_prints'].includes(filter) ? `, (${prior}) AS occurrence` : '';
    const rows = await all(`SELECT l.id, l.user_id, l.created_at, l.action, l.entity_type, l.entity_id, l.meta, u.full_name, u.username, p.name AS patient_name, p.patient_code, v.bill_no ${count}
      FROM logs l LEFT JOIN users u ON u.id = l.user_id
      LEFT JOIN visit_tests vt ON l.entity_type = 'visit_test' AND vt.id = CAST(l.entity_id AS INTEGER)
      LEFT JOIN reports r ON l.entity_type = 'report' AND r.id = CAST(l.entity_id AS INTEGER)
      LEFT JOIN imaging_text_reports ir ON l.entity_type = 'imaging_text_report' AND ir.id = CAST(l.entity_id AS INTEGER)
      LEFT JOIN visit_tests ivt ON ivt.id = ir.visit_test_id
      LEFT JOIN visits v ON v.id = CASE WHEN l.entity_type = 'visit' THEN CAST(l.entity_id AS INTEGER) WHEN l.entity_type = 'visit_test' THEN vt.visit_id WHEN l.entity_type = 'report' THEN r.visit_id WHEN l.entity_type = 'imaging_text_report' THEN ivt.visit_id WHEN l.action IN ('patient_register','patient_register_tests') AND json_valid(l.meta) THEN CAST(json_extract(l.meta, '$.visitId') AS INTEGER) END
      LEFT JOIN patients p ON p.id = CASE WHEN l.entity_type = 'patient' THEN CAST(l.entity_id AS INTEGER) ELSE v.patient_id END
      WHERE ${clauses.join(' AND ')} ORDER BY l.id DESC LIMIT 51`, params);
    const more = rows.length > 50;
    const events = rows.slice(0, 50).map(trackingEvent);
    res.json({ events, nextBefore: more ? events[events.length - 1].id : null, appliedFilter: filter, appliedUserId: userId });
  } catch (error) { next(error); }
});

dashboardRouter.get('/tracking/users', allowRoles(ROLES.ADMIN), async (_req, res, next) => {
  try {
    const users = await all(`SELECT id, username, full_name, 0 AS deleted FROM users
      UNION ALL
      SELECT DISTINCT l.user_id AS id, NULL AS username, NULL AS full_name, 1 AS deleted
      FROM logs l LEFT JOIN users u ON u.id = l.user_id
      WHERE l.user_id IS NOT NULL AND l.user_id > 0 AND u.id IS NULL
      ORDER BY deleted, full_name COLLATE NOCASE, username COLLATE NOCASE, id`);
    res.json({ users });
  } catch (error) { next(error); }
});

dashboardRouter.get('/tracking/daily-patients', allowRoles(ROLES.ADMIN), async (req, res, next) => {
  try {
    const day = String(req.query.date || '');
    const parsed = new Date(`${day}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) {
      const error = new Error('Select a valid review date'); error.statusCode = 400; throw error;
    }
    const before = trackingPage(req);
    const filter = String(req.query.filter || 'all');
    if (!['all', 'attention', 'repeat_prints', 'report_after_registration', 'backdated_registration', 'deleted_patients'].includes(filter)) {
      const error = new Error('Invalid patient review filter'); error.statusCode = 400; throw error;
    }
    const query = String(req.query.q || '').trim().slice(0, 100);
    const terms = ['(? IS NULL OR review.last_id < ?)'];
    const params = [day, day, day, day, day, day, day, before, before];
    if (query) { terms.push('(review.patient_name LIKE ? OR review.patient_code LIKE ? OR review.bill_no LIKE ?)'); params.push(...Array(3).fill(`%${query}%`)); }
    if (filter === 'repeat_prints') terms.push('(review.report_prints >= 2 OR review.imaging_prints >= 2)');
    if (filter === 'report_after_registration') terms.push('review.report_after_registration = 1');
    if (filter === 'backdated_registration') terms.push('review.backdated_registration = 1');
    if (filter === 'deleted_patients') terms.push('review.patient_deleted = 1');
    if (filter === 'attention') terms.push('(review.report_prints >= 2 OR review.imaging_prints >= 2 OR review.report_after_registration = 1 OR review.backdated_registration = 1 OR review.patient_deleted = 1)');
    const rows = await all(`WITH event_visits AS (
      SELECT l.id, l.created_at, l.action,
        CASE WHEN l.entity_type = 'visit' THEN CAST(l.entity_id AS INTEGER)
             WHEN l.entity_type = 'visit_test' THEN vt.visit_id
             WHEN l.entity_type = 'report' THEN r.visit_id
             WHEN l.entity_type = 'imaging_text_report' THEN ivt.visit_id
             WHEN l.action IN ('patient_register','patient_register_tests') AND json_valid(l.meta) THEN CAST(json_extract(l.meta, '$.visitId') AS INTEGER) END AS visit_id,
        CASE WHEN l.entity_type = 'patient' THEN CAST(l.entity_id AS INTEGER) END AS patient_id,
        CASE WHEN l.action IN ('visit_create','patient_register','patient_register_tests','visit_registration_updated') AND json_valid(l.meta)
             THEN CASE WHEN date(json_extract(l.meta, '$.enteredRegistrationTime'), 'localtime') < date(l.created_at, 'localtime') THEN 1 ELSE 0 END ELSE 0 END AS backdated
      FROM logs l
      LEFT JOIN visit_tests vt ON l.entity_type = 'visit_test' AND vt.id = CAST(l.entity_id AS INTEGER)
      LEFT JOIN reports r ON l.entity_type = 'report' AND r.id = CAST(l.entity_id AS INTEGER)
      LEFT JOIN imaging_text_reports ir ON l.entity_type = 'imaging_text_report' AND ir.id = CAST(l.entity_id AS INTEGER)
      LEFT JOIN visit_tests ivt ON ivt.id = ir.visit_test_id
      WHERE l.created_at >= datetime(?, '-1 day') AND l.created_at < datetime(?, '+2 days') AND date(l.created_at, 'localtime') = ?
        AND l.action IN ('patient_create','patient_register','patient_register_tests','patient_delete','visit_create','visit_registration_updated','result_entered','report_finalized','report_printed','bill_printed','imaging_report_uploaded','imaging_text_report_saved','imaging_text_report_finalized','imaging_report_print_requested')
    ), grouped AS (
      SELECT MAX(id) AS last_id, MAX(visit_id) AS visit_id, MAX(patient_id) AS patient_id,
        MAX(backdated) AS backdated_registration,
        MAX(CASE WHEN action = 'patient_delete' THEN 1 ELSE 0 END) AS patient_deleted,
        MAX(CASE WHEN action IN ('result_entered','imaging_report_uploaded','imaging_text_report_saved','imaging_text_report_finalized') THEN 1 ELSE 0 END) AS report_work,
        MAX(CASE WHEN action IN ('result_entered','imaging_report_uploaded','imaging_text_report_saved','imaging_text_report_finalized') THEN id END) AS last_report_work_id,
        MAX(CASE WHEN action IN ('visit_create','patient_register','patient_register_tests') THEN id END) AS registration_event_id
      FROM event_visits WHERE visit_id IS NOT NULL OR patient_id IS NOT NULL
      GROUP BY CASE WHEN visit_id IS NOT NULL THEN 'visit:' || visit_id ELSE 'patient:' || patient_id END
    ), review AS (
      SELECT grouped.*, COALESCE(p.id, grouped.patient_id) AS resolved_patient_id,
        COALESCE(p.name, CASE WHEN json_valid(last_event.meta) THEN json_extract(last_event.meta, '$.name') END, 'Deleted patient') AS patient_name,
        COALESCE(p.patient_code, CASE WHEN json_valid(last_event.meta) THEN json_extract(last_event.meta, '$.patientCode') END) AS patient_code, v.bill_no, v.created_at AS registration_date, v.status,
        last_event.created_at AS last_activity, COALESCE(u.full_name, u.username, 'System') AS last_user,
        work_event.created_at AS report_work_at, COALESCE(work_user.full_name, work_user.username) AS report_work_user,
        registration_event.created_at AS registration_recorded_at, COALESCE(registration_user.full_name, registration_user.username) AS registration_user,
        CASE WHEN grouped.report_work = 1 AND date(v.created_at, 'localtime') < ? THEN 1 ELSE 0 END AS report_after_registration,
        (SELECT COUNT(*) FROM logs pl WHERE pl.action = 'report_printed' AND pl.entity_type = 'visit' AND pl.entity_id = CAST(v.id AS TEXT) AND date(pl.created_at, 'localtime') <= ?) AS report_prints,
        COALESCE((SELECT MAX(counts.cnt) FROM (SELECT COUNT(*) AS cnt FROM logs il JOIN visit_tests it ON it.id = CAST(il.entity_id AS INTEGER) WHERE il.action = 'imaging_report_print_requested' AND il.entity_type = 'visit_test' AND it.visit_id = v.id AND date(il.created_at, 'localtime') <= ? GROUP BY il.entity_id) counts), 0) AS imaging_prints,
        (SELECT GROUP_CONCAT(repeats.test_name || ' (' || repeats.cnt || ')', ', ') FROM (SELECT COALESCE(it.custom_test_name, t.name, 'Imaging report') AS test_name, COUNT(*) AS cnt FROM logs il JOIN visit_tests it ON it.id = CAST(il.entity_id AS INTEGER) LEFT JOIN tests t ON t.id = it.test_id WHERE il.action = 'imaging_report_print_requested' AND il.entity_type = 'visit_test' AND it.visit_id = v.id AND date(il.created_at, 'localtime') <= ? GROUP BY it.id HAVING COUNT(*) >= 2) repeats) AS repeated_imaging_reports,
        (SELECT GROUP_CONCAT(COALESCE(it.custom_test_name, t.name), ', ') FROM visit_tests it LEFT JOIN tests t ON t.id = it.test_id WHERE it.visit_id = v.id) AS tests
      FROM grouped LEFT JOIN visits v ON v.id = grouped.visit_id
      LEFT JOIN patients p ON p.id = COALESCE(v.patient_id, grouped.patient_id)
      JOIN logs last_event ON last_event.id = grouped.last_id LEFT JOIN users u ON u.id = last_event.user_id
      LEFT JOIN logs work_event ON work_event.id = grouped.last_report_work_id LEFT JOIN users work_user ON work_user.id = work_event.user_id
      LEFT JOIN logs registration_event ON registration_event.id = grouped.registration_event_id LEFT JOIN users registration_user ON registration_user.id = registration_event.user_id
      WHERE p.id IS NOT NULL OR grouped.patient_deleted = 1
    ) SELECT * FROM review WHERE ${terms.join(' AND ')} ORDER BY review.last_id DESC LIMIT 51`, params);
    const more = rows.length > 50;
    const visits = rows.slice(0, 50);
    res.json({ visits, nextBefore: more ? visits[visits.length - 1].last_id : null, date: day, filter });
  } catch (error) { next(error); }
});

dashboardRouter.get('/tracking/patients', allowRoles(ROLES.ADMIN), async (req, res, next) => {
  try {
    const query = String(req.query.q || '').trim().slice(0, 100);
    if (query.length < 2) return res.json({ patients: [] });
    const term = `%${query}%`;
    const patients = await all(`SELECT p.id, p.patient_code, p.name, p.age, p.gender, p.phone
      FROM patients p WHERE p.name LIKE ? OR p.patient_code LIKE ? OR p.phone LIKE ?
        OR EXISTS (SELECT 1 FROM visits v WHERE v.patient_id = p.id AND v.bill_no LIKE ?)
      ORDER BY p.id DESC LIMIT 50`, [term, term, term, term]);
    res.json({ patients });
  } catch (error) { next(error); }
});

dashboardRouter.get('/tracking/patients/:id', allowRoles(ROLES.ADMIN), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid patient' });
    const patient = await get('SELECT id, patient_code, name, age, gender, phone FROM patients WHERE id = ?', [id]);
    if (!patient) return res.status(404).json({ message: 'Patient not found' });
    const visits = await all(`SELECT v.id, v.bill_no, v.created_at, v.status, v.total, v.amount_due,
      GROUP_CONCAT(COALESCE(vt.custom_test_name, t.name), ', ') AS tests
      FROM visits v LEFT JOIN visit_tests vt ON vt.visit_id = v.id LEFT JOIN tests t ON t.id = vt.test_id
      WHERE v.patient_id = ? GROUP BY v.id ORDER BY v.id DESC LIMIT 100`, [id]);
    const before = trackingPage(req);
    const events = await all(`SELECT l.id, l.created_at, l.action, l.entity_type, l.entity_id, l.meta, u.full_name, u.username
      FROM logs l LEFT JOIN users u ON u.id = l.user_id
      WHERE (? IS NULL OR l.id < ?) AND (
        (l.entity_type = 'patient' AND l.entity_id = CAST(? AS TEXT)) OR
        (l.entity_type = 'visit' AND l.entity_id IN (SELECT CAST(v.id AS TEXT) FROM visits v WHERE v.patient_id = ?)) OR
        (l.entity_type = 'visit_test' AND l.entity_id IN (SELECT CAST(vt.id AS TEXT) FROM visit_tests vt JOIN visits v ON v.id = vt.visit_id WHERE v.patient_id = ?)) OR
        (l.entity_type = 'report' AND l.entity_id IN (SELECT CAST(r.id AS TEXT) FROM reports r JOIN visits v ON v.id = r.visit_id WHERE v.patient_id = ?)) OR
        (l.entity_type = 'imaging_text_report' AND l.entity_id IN (SELECT CAST(ir.id AS TEXT) FROM imaging_text_reports ir JOIN visit_tests vt ON vt.id = ir.visit_test_id JOIN visits v ON v.id = vt.visit_id WHERE v.patient_id = ?))
      ) ORDER BY l.id DESC LIMIT 51`, [before, before, id, id, id, id, id]);
    const hasMore = events.length > 50;
    const page = events.slice(0, 50).map(trackingEvent);
    res.json({ patient, visits, events: page, nextBefore: hasMore ? page[page.length - 1].id : null });
  } catch (error) { next(error); }
});

function buildDateFilter({ dateFrom, dateTo }, column = "v.created_at") {
  const params = [];
  let sql = "1 = 1";

  if (dateFrom) {
    sql += ` AND DATE(${column}, 'localtime') >= ?`;
    params.push(dateFrom);
  }

  if (dateTo) {
    sql += ` AND DATE(${column}, 'localtime') <= ?`;
    params.push(dateTo);
  }

  return { sql, params };
}

function parseOptionalPositiveNumber(value, label) {
  if (value == null || value === "") {
    return null;
  }

  const numberValue = Number(value);
  if (!Number.isFinite(numberValue) || numberValue <= 0) {
    const error = new Error(`Invalid ${label}`);
    error.statusCode = 400;
    throw error;
  }

  return numberValue;
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function sendCsv(res, filename, rows) {
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(csv);
}

function normalizeCommissionCategory(value) {
  return String(value || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

function getServiceCommissionCategory(row) {
  const category = normalizeCommissionCategory(row.category);
  const sampleType = normalizeCommissionCategory(row.sampleType);
  const description = normalizeCommissionCategory(
    [row.category, row.custom_test_name, row.catalogTestName].filter(Boolean).join(" ")
  );

  if (category === "CT SCAN" || /\bCT\b|COMPUTED TOMOGRAPHY/.test(description)) {
    return "CT Scan";
  }
  if (category === "MRI" || /\bMRI\b|MAGNETIC RESONANCE/.test(description)) {
    return "MRI";
  }

  const bloodCategoryTerms = [
    "HEMATOLOGY",
    "HAEMATOLOGY",
    "BIOCHEMISTRY",
    "SEROLOGY",
    "HORMONE",
    "ELECTROLYTE",
    "ENDOCRINOLOGY",
    "IMMUNOLOGY",
    "CHEMISTRY",
    "CLINICAL PATHOLOGY",
    "PATHOLOGY",
  ];
  if (sampleType.includes("BLOOD") || bloodCategoryTerms.some((term) => category.includes(term))) {
    return "Blood";
  }

  return null;
}

function getCommissionRule(rules, row) {
  const category = normalizeCommissionCategory(row.category || "General");
  const ruleEntries = Object.entries(rules || {});
  const exactCategoryRule = ruleEntries.find(([ruleCategory]) => normalizeCommissionCategory(ruleCategory) === category);
  if (exactCategoryRule) {
    return exactCategoryRule[1];
  }

  const serviceCategory = getServiceCommissionCategory(row);
  const serviceRule = ruleEntries.find(
    ([ruleCategory]) => normalizeCommissionCategory(ruleCategory) === normalizeCommissionCategory(serviceCategory)
  );
  return serviceRule ? serviceRule[1] : null;
}

async function getDetailedDoctorCommissions(dateFilter) {
  const rows = await all(
    `
    SELECT
      d.id AS doctorId,
      d.name AS doctorName,
      d.phone,
      d.specialization,
      d.commission_percent,
      d.commission_rules,
      v.id AS visitId,
      v.status AS visitStatus,
      v.amount_due AS visitDue,
      v.subtotal AS visitSubtotal,
      v.total AS visitTotal,
      vt.custom_test_price,
      vt.custom_test_name,
      t.price AS catalogPrice,
      t.name AS catalogTestName,
      t.category,
      t.sample_type AS sampleType
    FROM doctors d
    JOIN visits v ON v.doctor_id = d.id
    LEFT JOIN visit_tests vt ON vt.visit_id = v.id
    LEFT JOIN tests t ON t.id = vt.test_id
    WHERE ${dateFilter.sql}
    ORDER BY d.name ASC, v.created_at DESC
    `,
    dateFilter.params
  );

  const doctorCommissionsMap = {};

  rows.forEach((row) => {
    if (!doctorCommissionsMap[row.doctorId]) {
      doctorCommissionsMap[row.doctorId] = {
        id: row.doctorId,
        name: row.doctorName,
        phone: row.phone,
        specialization: row.specialization,
        commission_percent: row.commission_percent,
        totalSales: 0,
        visitCount: 0,
        commissionAmount: 0,
        dueReportCount: 0,
        dueReportAmount: 0,
        dueReportCommissionAmount: 0,
        _processedVisits: new Set(),
      };
    }

    const d = doctorCommissionsMap[row.doctorId];
    if (!d._processedVisits.has(row.visitId)) {
      d.totalSales += row.visitTotal;
      d.visitCount += 1;
      if (row.visitStatus === "reported" && row.visitDue > 0) {
        d.dueReportCount += 1;
        d.dueReportAmount += row.visitDue;
      }
      d._processedVisits.add(row.visitId);
    }

    let rules = {};
    try {
      rules = JSON.parse(row.commission_rules || "{}");
    } catch (e) {}

    const rule = getCommissionRule(rules, row);
    const price = row.custom_test_price ?? row.catalogPrice ?? 0;
    const ratio = row.visitSubtotal > 0 ? row.visitTotal / row.visitSubtotal : 1;
    const netPrice = price * ratio;

    let comm = 0;
    if (rule) {
      if (rule.type === "percent") {
        comm = (netPrice * rule.value) / 100;
      } else if (rule.type === "fixed") {
        comm = rule.value;
      }
    } else {
      comm = (netPrice * (d.commission_percent || 0)) / 100;
    }

    d.commissionAmount += comm;
    if (row.visitStatus === "reported" && row.visitDue > 0) {
      d.dueReportCommissionAmount += comm;
    }
  });

  return Object.values(doctorCommissionsMap).map((d) => {
    delete d._processedVisits;
    d.commissionAmount = Math.round(d.commissionAmount * 100) / 100;
    d.dueReportCommissionAmount = Math.round(d.dueReportCommissionAmount * 100) / 100;
    return d;
  });
}

async function getDetailedDoctorVisitCommissions(dateFilter, doctorId = null) {
  let idFilter = "";
  const params = [...dateFilter.params];
  if (doctorId) {
    idFilter = " AND d.id = ?";
    params.push(doctorId);
  }

  const rows = await all(
    `
    SELECT
      DATE(v.created_at, 'localtime') AS visitDate,
      v.bill_no,
      p.name AS patient_name,
      d.name AS party_name,
      d.commission_percent,
      d.commission_rules,
      v.id AS visitId,
      v.status,
      v.amount_due,
      v.subtotal,
      v.total,
      vt.custom_test_price,
      vt.custom_test_name,
      t.price AS catalogPrice,
      t.name AS catalogTestName,
      t.category,
      t.sample_type AS sampleType
    FROM visits v
    JOIN patients p ON p.id = v.patient_id
    JOIN doctors d ON d.id = v.doctor_id
    LEFT JOIN visit_tests vt ON vt.visit_id = v.id
    LEFT JOIN tests t ON t.id = vt.test_id
    WHERE ${dateFilter.sql}${idFilter}
    ORDER BY v.created_at ASC
    `,
    params
  );

  const visitsMap = {};
  rows.forEach((row) => {
    if (!visitsMap[row.visitId]) {
      visitsMap[row.visitId] = {
        visitDate: row.visitDate,
        bill_no: row.bill_no,
        patient_name: row.patient_name,
        party_name: row.party_name,
        total: row.total,
        amount_due: row.amount_due,
        status: row.status,
        commission_percent: row.commission_percent,
        commissionAmount: 0,
        rules: {},
        subtotal: row.subtotal,
      };
      try {
        visitsMap[row.visitId].rules = JSON.parse(row.commission_rules || "{}");
      } catch (e) {}
    }

    const v = visitsMap[row.visitId];
    const rule = getCommissionRule(v.rules, row);
    const price = row.custom_test_price ?? row.catalogPrice ?? 0;
    const ratio = v.subtotal > 0 ? v.total / v.subtotal : 1;
    const netPrice = price * ratio;

    let comm = 0;
    if (rule) {
      if (rule.type === "percent") {
        comm = (netPrice * rule.value) / 100;
      } else {
        comm = rule.value;
      }
    } else {
      comm = (netPrice * (v.commission_percent || 0)) / 100;
    }
    v.commissionAmount += comm;
  });

  return Object.values(visitsMap).map((v) => {
    v.commissionAmount = Math.round(v.commissionAmount * 100) / 100;
    return v;
  });
}

dashboardRouter.get("/overview", async (req, res, next) => {
  try {
    const counts = {
      patientsToday: await get(
        `SELECT COUNT(*) AS count FROM visits WHERE date(created_at, 'localtime') = date('now', 'localtime')`
      ),
      pendingReports: await get(`SELECT COUNT(*) AS count FROM visits WHERE status != 'reported'`),
      dueAmount: await get(`SELECT COALESCE(SUM(amount_due), 0) AS amount FROM visits`),
      activeDoctors: await get(`SELECT COUNT(*) AS count FROM doctors WHERE active = 1`),
    };

    const recentLogs = isAdministrativeRole(req.user?.role) ? await all(
      `
      SELECT l.created_at, l.action, l.entity_type, l.entity_id, l.meta, u.full_name
      FROM logs l
      LEFT JOIN users u ON u.id = l.user_id
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT 8
      `
    ) : [];

    res.json({
      overview: {
        patientsToday: counts.patientsToday.count,
        pendingReports: counts.pendingReports.count,
        dueAmount: counts.dueAmount.amount,
        activeDoctors: counts.activeDoctors.count,
      },
      recentLogs,
    });
  } catch (error) {
    next(error);
  }
});

dashboardRouter.get("/charts", allowRoles(ROLES.ADMIN, ROLES.MANAGER), async (req, res, next) => {
  try {
    // 1. Sales trend for last 15 days
    const salesTrend = await all(`
      WITH RECURSIVE dates(date) AS (
        SELECT date('now', 'localtime', '-14 days')
        UNION ALL
        SELECT date(date, '+1 day') FROM dates WHERE date < date('now', 'localtime')
      )
      SELECT 
        d.date,
        COALESCE(SUM(v.amount_paid), 0) AS daily_sales
      FROM dates d
      LEFT JOIN visits v ON DATE(v.created_at, 'localtime') = d.date AND COALESCE(v.sample_source, 'lab') = 'lab'
      GROUP BY d.date
      ORDER BY d.date ASC
    `);

    // 2. Revenue breakdown (Current Month)
    const breakdown = await get(`
      SELECT 
        COALESCE(SUM(CASE WHEN v.payment_mode = 'cash' THEN v.amount_paid ELSE 0 END), 0) AS cash,
        COALESCE(SUM(CASE WHEN v.payment_mode != 'cash' THEN v.amount_paid ELSE 0 END), 0) AS online,
        (
          SELECT COALESCE(SUM(CAST(json_extract(l.meta, '$.amount') AS REAL)), 0)
          FROM logs l
          JOIN visits v2 ON l.entity_id = v2.id
          WHERE l.action = 'payment_collected'
            AND DATE(l.created_at, 'localtime') >= DATE('now', 'localtime', 'start of month')
            AND DATE(v2.created_at, 'localtime') < DATE(l.created_at, 'localtime')
        ) AS dues_cleared
      FROM visits v
      WHERE DATE(v.created_at, 'localtime') >= DATE('now', 'localtime', 'start of month')
        AND COALESCE(v.sample_source, 'lab') = 'lab'
    `);

    // 3. Top Expense Categories (Current Month)
    const topExpenses = await all(`
      SELECT category, SUM(amount) AS total
      FROM expenses
      WHERE expense_date >= DATE('now', 'localtime', 'start of month')
      GROUP BY category
      ORDER BY total DESC
      LIMIT 5
    `);

    res.json({
      salesTrend,
      revenueBreakdown: {
        cash: breakdown.cash,
        online: breakdown.online,
        duesCleared: breakdown.dues_cleared
      },
      topExpenses
    });
  } catch (error) {
    next(error);
  }
});

dashboardRouter.get("/financials", allowRoles(ROLES.ADMIN, ROLES.MANAGER), async (req, res, next) => {
  try {
    const dateFilter = buildDateFilter(req.query);
    const sales = await get(
      `
      SELECT
        COUNT(*) AS visitCount,
        COALESCE(SUM(v.total), 0) AS totalSales,
        COALESCE(SUM(v.amount_paid), 0) AS totalPaid,
        COALESCE(SUM(v.amount_due), 0) AS totalDue,
        COUNT(CASE WHEN v.status = 'reported' AND COALESCE(v.amount_due, 0) > 0 THEN 1 END) AS dueReportCount,
        COALESCE(SUM(CASE WHEN v.status = 'reported' AND COALESCE(v.amount_due, 0) > 0 THEN v.amount_due ELSE 0 END), 0) AS dueReportAmount,
        COALESCE(SUM(CASE WHEN v.associate_id IS NULL THEN v.total ELSE 0 END), 0) AS directSales,
        COUNT(CASE WHEN v.associate_id IS NULL THEN 1 END) AS directVisits,
        COALESCE(SUM(CASE WHEN v.associate_id IS NOT NULL THEN v.total ELSE 0 END), 0) AS associateSales,
        COUNT(CASE WHEN v.associate_id IS NOT NULL THEN 1 END) AS associateVisits
      FROM visits v
      WHERE ${dateFilter.sql}
      `,
      dateFilter.params
    );

    const doctorCommissions = await getDetailedDoctorCommissions(dateFilter);

    const associateCommissions = await all(
      `
      SELECT
        a.id,
        a.associate_code,
        a.name,
        a.associate_type,
        a.phone,
        a.commission_percent,
        COUNT(v.id) AS visitCount,
        COALESCE(SUM(v.total), 0) AS totalSales,
        ROUND(COALESCE(SUM(v.total), 0) * a.commission_percent / 100, 2) AS commissionAmount
      FROM associates a
      JOIN visits v ON v.associate_id = a.id
      WHERE ${dateFilter.sql}
      GROUP BY a.id
      ORDER BY commissionAmount DESC, a.name ASC
      `,
      dateFilter.params
    );

    res.json({ sales, doctorCommissions, associateCommissions });
  } catch (error) {
    next(error);
  }
});

dashboardRouter.get("/due-reports", allowRoles(ROLES.ADMIN, ROLES.MANAGER), async (req, res, next) => {
  try {
    const dateFilter = buildDateFilter(req.query);
    const doctorId = parseOptionalPositiveNumber(req.query.doctorId, "doctor");
    const dueReportFilter = `${dateFilter.sql} AND COALESCE(v.amount_due, 0) > 0`;
    const params = [...dateFilter.params];
    let doctorFilter = "";

    if (doctorId) {
      doctorFilter = " AND d.id = ?";
      params.push(doctorId);
    }

    const doctorCommissions = await getDetailedDoctorCommissions(dateFilter);
    const commissionOnDueReports = doctorCommissions.reduce((sum, d) => sum + d.dueReportCommissionAmount, 0);

    const summary = await get(
      `
      SELECT
        COUNT(v.id) AS dueReportCount,
        COALESCE(SUM(v.total), 0) AS totalSales,
        COALESCE(SUM(v.amount_due), 0) AS totalDue
      FROM visits v
      JOIN patients p ON p.id = v.patient_id
      LEFT JOIN doctors d ON d.id = v.doctor_id
      WHERE ${dueReportFilter}${doctorFilter}
      `,
      params
    );
    summary.commissionOnDueReports = commissionOnDueReports;

    const reports = await all(
      `
      SELECT
        v.id,
        v.bill_no,
        DATE(v.created_at, 'localtime') AS visitDate,
        v.created_at,
        v.total,
        v.amount_paid,
        v.amount_due,
        v.payment_status,
        v.status,
        p.patient_code,
        p.name AS patient_name,
        p.phone,
        d.id AS doctor_id,
        d.name AS doctor_name,
        d.commission_percent,
        r.report_no,
        r.finalized_at,
        r.technician_print_count,
        r.admin_print_count,
        ROUND(v.total * COALESCE(d.commission_percent, 0) / 100, 2) AS commissionAmount,
        GROUP_CONCAT(DISTINCT COALESCE(vt.custom_test_name, t.name)) AS tests
      FROM visits v
      JOIN patients p ON p.id = v.patient_id
      LEFT JOIN doctors d ON d.id = v.doctor_id
      LEFT JOIN reports r ON r.visit_id = v.id
      LEFT JOIN visit_tests vt ON vt.visit_id = v.id
      LEFT JOIN tests t ON t.id = vt.test_id
      WHERE ${dueReportFilter}${doctorFilter}
      GROUP BY v.id
      ORDER BY v.created_at DESC
      LIMIT 200
      `,
      params
    );

    res.json({ summary, reports });
  } catch (error) {
    next(error);
  }
});

dashboardRouter.get("/commission-report", allowRoles(ROLES.ADMIN, ROLES.MANAGER), async (req, res, next) => {
  try {
    const type = req.query.type === "associate" ? "associate" : "doctor";
    const dateFilter = buildDateFilter(req.query);
    const id = parseOptionalPositiveNumber(req.query.id, type);
    const rows = [
      [
        "Date",
        "Bill/Registration No",
        "Patient",
        type === "associate" ? "Associate" : "Doctor",
        "Total",
        "Amount Due",
        "Report Status",
        "Commission %",
        "Commission Amount",
        "Ready Report With Due",
      ],
    ];

    let data;
    if (type === "associate") {
      const params = [...dateFilter.params];
      let idFilter = "";
      if (id) {
        idFilter = " AND a.id = ?";
        params.push(id);
      }

      data = await all(
        `
        SELECT
          DATE(v.created_at, 'localtime') AS visitDate,
          v.bill_no,
          p.name AS patient_name,
          a.name AS party_name,
          v.total,
          v.amount_due,
          v.status,
          a.commission_percent,
          ROUND(v.total * a.commission_percent / 100, 2) AS commissionAmount
        FROM visits v
        JOIN patients p ON p.id = v.patient_id
        JOIN associates a ON a.id = v.associate_id
        WHERE ${dateFilter.sql}${idFilter}
        ORDER BY v.created_at ASC
        `,
        params
      );
    } else {
      data = await getDetailedDoctorVisitCommissions(dateFilter, id);
    }

    let totalSales = 0;
    let totalDue = 0;
    let totalCommission = 0;
    data.forEach((item) => {
      totalSales += Number(item.total || 0);
      totalDue += Number(item.amount_due || 0);
      totalCommission += Number(item.commissionAmount || 0);
      rows.push([
        item.visitDate,
        item.bill_no,
        item.patient_name,
        item.party_name,
        Number(item.total || 0).toFixed(2),
        Number(item.amount_due || 0).toFixed(2),
        item.status,
        Number(item.commission_percent || 0).toFixed(2),
        Number(item.commissionAmount || 0).toFixed(2),
        item.status === "reported" && Number(item.amount_due || 0) > 0 ? "Yes" : "No",
      ]);
    });

    rows.push([]);
    rows.push(["", "", "", "Totals", totalSales.toFixed(2), totalDue.toFixed(2), "", "", totalCommission.toFixed(2), ""]);

    const from = req.query.dateFrom || "start";
    const to = req.query.dateTo || "today";
    sendCsv(res, `${type}-commission-${from}-to-${to}.csv`, rows);
  } catch (error) {
    next(error);
  }
});

dashboardRouter.get("/patient-data-csv", allowRoles(ROLES.ADMIN, ROLES.MANAGER), async (req, res, next) => {
  try {
    const dateFilter = buildDateFilter(req.query);
    const rows = [
      [
        "Bill No",
        "Date",
        "Patient Code",
        "Patient Name",
        "Age",
        "Gender",
        "Phone",
        "Referred By",
        "Tests",
        "Subtotal",
        "Discount",
        "Total",
        "Paid",
        "Due",
        "Status",
        "Payment Mode",
      ],
    ];

    const data = await all(
      `
      SELECT 
        v.id,
        v.bill_no,
        DATE(v.created_at, 'localtime') AS visitDate,
        p.patient_code,
        p.name AS patient_name,
        p.age,
        p.gender,
        p.phone,
        d.name AS doctor_name,
        v.subtotal,
        v.discount,
        v.total,
        v.amount_paid,
        v.amount_due,
        v.status,
        v.payment_mode,
        (SELECT GROUP_CONCAT(COALESCE(vt.custom_test_name, t.name), ', ') 
         FROM visit_tests vt 
         LEFT JOIN tests t ON t.id = vt.test_id 
         WHERE vt.visit_id = v.id) AS tests
      FROM visits v
      JOIN patients p ON v.patient_id = p.id
      LEFT JOIN doctors d ON v.doctor_id = d.id
      WHERE ${dateFilter.sql}
      ORDER BY v.created_at DESC
      `,
      dateFilter.params
    );

    data.forEach((item) => {
      rows.push([
        item.bill_no,
        item.visitDate,
        item.patient_code,
        item.patient_name,
        typeof item.age === 'string' && /^[=+@-]/.test(item.age) ? "'" + item.age : item.age,
        item.gender,
        item.phone,
        item.doctor_name || "Self",
        item.tests || "-",
        item.subtotal,
        item.discount,
        item.total,
        item.amount_paid,
        item.amount_due,
        item.status,
        item.payment_mode,
      ]);
    });

    const from = req.query.dateFrom || "start";
    const to = req.query.dateTo || "today";
    sendCsv(res, `patient-data-${from}-to-${to}.csv`, rows);
  } catch (error) {
    next(error);
  }
});

module.exports = { dashboardRouter };
