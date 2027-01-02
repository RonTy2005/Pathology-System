const express = require("express");
const PatientAge = require("../../frontend/scripts/patient-age");
const { all, get, run, transaction } = require("../db/helpers");
const { nextDailyPatientCode, nextDailySequenceId } = require("../db/sequences");
const { allowAnyPermission, allowPermissions, allowRoles, hasPermission, requireRegistrationTimeAccess } = require("../middleware/auth");
const { ACCESS_CONTROLS, PAYMENT_MODES, PERMISSIONS, ROLES, TECHNICIAN_ROLES, VISIT_STATUS } = require("../config/constants");
const { logAction } = require("../services/logService");
const { buildReportHtml } = require("../utils/reportFormatter");
const { joinAdditionNotes } = require("../utils/reportAdditionalText");
const { stoolObt, routineProfile, routineRows } = require('../services/routineExaminations');
const urinePregnancy = require('../services/urinePregnancy');
const widal = require('../services/widal');
const urineCulture = require("../../frontend/scripts/urineCulture");
const { sputumAfbDays, sputumDates } = require("../config/sputumAfb");
const { getCombinedRoutineParameters } = require("../services/combinedUrineService");
const { buildBillHtml } = require("../utils/billFormatter");
const { buildBarcodeDataUrl, buildImagingTextReportHtml } = require("../utils/imagingTextReportFormatter");
const { getBusinessSettings } = require("../services/businessSettingsService");
const { createPatientPortalToken, getPatientPortalReportUrl, getPatientPortalBillUrl, getPatientPortalImagingTextReportUrl } = require("../utils/patientPortal");
const { sanitizeStoredReport, reportFits } = require("../../frontend/scripts/imaging-report-content");
const { listImagingReportDoctors, parseImagingReportDoctors, resolveImagingReportDoctors } = require('../services/imagingReportDoctor');
const { buildQrCodeDataUrl } = require("../utils/qrCode");
const { applyCalculatedParameters, normalizeParameterName, isOutsideBoldLimits } = require("../utils/resultCalculations");
const { expandBundleReportTests } = require("../services/testBundleService");
const { resolveRegistrationTests, insertRegistrationTests, removeVisitTests, updateVisitPrices, billAmount, parseCollectionFee, resolveVisitCollectionFee, updateVisitRegistrationTime } = require("../services/registrationTestService");
const { parseDisplayDate } = require("../utils/displayDate");
const { getAllowedModalities, getImagingDepartmentForStudy } = require("../services/testAssignmentService");
const { MODALITIES } = require("../../frontend/scripts/diagnostic-modalities");
const { isPathologyTest, isBillingOnlyTest, BILLING_ONLY_MESSAGE } = require('../../frontend/scripts/reportEligibility');

const visitRouter = express.Router();

function reportDisplayDate(value, label) {
  if (value == null || value === '') return null;
  return parseDisplayDate(value, label);
}

// Only explicitly edited display dates belong to a draft. Omitting a field
// preserves its current value, while clearing it restores the automatic date.
function reportDateChanges(body) {
  const dates = {};
  if (body?.receivedAt !== undefined) dates.receivedAt = reportDisplayDate(body.receivedAt, 'received');
  if (body?.reportedAt !== undefined) dates.reportedAt = reportDisplayDate(body.reportedAt, 'reported');
  return dates;
}

function draftReportDates(visit) {
  return visit.draft_report_dates ? JSON.parse(visit.draft_report_dates) : {};
}

function reportPaymentComplete(visit) {
  const due = Number(visit?.amount_due);
  return Number.isFinite(due) && due <= 0.005 && visit?.payment_status === "paid";
}

function requireReportPayment(visit) {
  if (!reportPaymentComplete(visit)) {
    throw httpError("Clear the outstanding bill in Due Collection before sharing this report on WhatsApp.", 409);
  }
}
const MAX_IMAGING_REPORT_BYTES = 6 * 1024 * 1024;
const IMAGING_REPORT_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const imagingReportOutputPermissions = new Map([
  ["print", PERMISSIONS.PRINT_REPORTS],
  ["download", PERMISSIONS.DOWNLOAD_REPORTS],
  ["whatsapp", PERMISSIONS.SHARE_WHATSAPP_PDF],
]);

function imagingReportOutputAccess(user) {
  return {
    preview: hasPermission(user, PERMISSIONS.VIEW_REPORTS),
    ...Object.fromEntries(Array.from(imagingReportOutputPermissions, ([action, permission]) => [action, hasPermission(user, permission)])),
  };
}

function normalizeReusableAdditionRow(row) {
  return {
    investigation: String(row?.investigation ?? "").trim(),
    result: String(row?.result ?? "").trim(),
    referenceValue: String(row?.referenceValue ?? "").trim(),
    unit: String(row?.unit ?? "").trim(),
  };
}

function normalizeAdditionRows(additionalReportRows) {
  if (!Array.isArray(additionalReportRows) || additionalReportRows.length > 50) {
    return { error: "Additional test rows must be a list of at most 50 rows" };
  }
  const normalizedAdditionalReportRows = [];
  for (const row of additionalReportRows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return { error: "Each additional test row must contain text fields" };
    }
    const normalizedRow = {
      investigation: String(row.investigation ?? ""),
      result: String(row.result ?? ""),
      referenceValue: String(row.referenceValue ?? ""),
      unit: String(row.unit ?? ""),
    };
    if (Object.values(normalizedRow).some((value) => value.length > 2000)) {
      return { error: "Each additional test field must be at most 2,000 characters" };
    }
    if (Object.values(normalizedRow).some((value) => value.trim())) normalizedAdditionalReportRows.push(normalizedRow);
  }
  return normalizedAdditionalReportRows;
}

// Apply the existing size limits across the whole section, not per click on +.
function normalizeAdditionBlocks(input) {
  if (!Array.isArray(input)) return { error: "Report additions must be a list" };
  const blocks = [], rows = [], notes = [];
  let length = 0;
  for (const item of input) {
    if (typeof item?.text === 'string' && item.rows === undefined) {
      length += item.text.length;
      if (length > 20000) return { error: "Additional report text exceeds 20,000 characters" };
      if (!item.text.trim()) continue;
      blocks.push({ text: item.text });
      notes.push(item.text);
    } else if (Array.isArray(item?.rows) && item.text === undefined) {
      const table = normalizeAdditionRows(item.rows);
      if (table.error) return table;
      if (!table.length) continue;
      if (rows.length + table.length > 50) return { error: "Additional tests cannot exceed 50 rows in total" };
      blocks.push({ rows: table });
      rows.push(...table);
    } else {
      return { error: "Each report addition must contain text or test rows" };
    }
  }
  // Keep a flat copy for older clients and previous report readers.
  return { blocks, text: joinAdditionNotes(notes), rows };
}

async function rememberReportAdditionTemplates(testId, additionalReportText, additionalReportRows, blocks) {
  if (!Number.isInteger(Number(testId)) || Number(testId) <= 0) return;

  const templates = new Map();
  for (const note of blocks ? blocks.map(block => block.text) : [additionalReportText]) {
    const text = String(note || "").trim();
    if (text) templates.set(`text:${text}`, { contentType: "text", content: text });
  }

  for (const row of Array.isArray(additionalReportRows) ? additionalReportRows : []) {
    const normalized = normalizeReusableAdditionRow(row);
    if (!Object.values(normalized).some(Boolean)) continue;
    const content = JSON.stringify(normalized);
    templates.set(`row:${content}`, { contentType: "row", content });
  }

  for (const template of templates.values()) {
    await run(
      `INSERT INTO report_addition_templates (test_id, content_type, content, usage_count, updated_at)
       VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)
       ON CONFLICT(test_id, content_type, content)
       DO UPDATE SET usage_count = report_addition_templates.usage_count + 1,
                     updated_at = CURRENT_TIMESTAMP`,
      [Number(testId), template.contentType, template.content],
    );
  }
}

function requestedModalities(user, value) {
  const key = String(value || "").trim().toLowerCase();
  const allowed = getAllowedModalities(user);
  if (key !== "all" && !MODALITIES.some((modality) => modality.key === key)) {
    throw httpError("Choose a valid diagnostic department", 400);
  }
  if (!allowed.length || (key !== "all" && !allowed.includes(key))) {
    throw httpError("You can only access studies for your assigned modalities", 403);
  }
  return new Set(key === "all" ? allowed : [key]);
}

function studiesForModalities(studies, allowed) {
  return studies.flatMap((study) => {
    const modality = getImagingDepartmentForStudy(study.category, study.test_name)?.key;
    return allowed.has(modality) ? [{ ...study, modality }] : [];
  });
}

function canManageImagingCategory(user, category, testName) {
  return getAllowedModalities(user).includes(getImagingDepartmentForStudy(category, testName)?.key);
}

async function getImagingStudy(visitTestId) {
  return get(
    `SELECT vt.id, vt.scan_done, vt.status AS visit_test_status, t.category,
            t.name AS test_name, v.id AS visit_id, v.bill_no, v.created_at AS registered_at, v.patient_portal_token,
            v.amount_due, v.payment_status,
            p.id AS patient_id, p.patient_code, p.name AS patient_name, p.age, p.gender, d.name AS doctor_name,
            v.sample_source, COALESCE(NULLIF(v.associate_label, ''), a.name) AS associate_name,
            itr.id AS text_report_id, itr.title AS text_report_title,
            itr.report_text AS text_report_text, itr.status AS text_report_status,
            itr.updated_at AS text_report_updated_at, itr.finalized_at AS text_report_finalized_at,
            itr.display_received_at AS text_report_received_at, itr.display_reported_at AS text_report_reported_at,
            itr.report_doctor_json AS text_report_doctor_json
       FROM visit_tests vt
       JOIN visits v ON v.id = vt.visit_id
       JOIN patients p ON p.id = v.patient_id
       JOIN tests t ON t.id = vt.test_id
       LEFT JOIN doctors d ON d.id = v.doctor_id
       LEFT JOIN associates a ON a.id = v.associate_id
       LEFT JOIN imaging_text_reports itr ON itr.visit_test_id = vt.id
      WHERE vt.id = ?`,
    [visitTestId]
  );
}

async function ensureImagingStudyPortalToken(study) {
  if (study.patient_portal_token) return study.patient_portal_token;
  const token = createPatientPortalToken();
  await run("UPDATE visits SET patient_portal_token = ? WHERE id = ?", [token, study.visit_id]);
  study.patient_portal_token = token;
  return token;
}


function sanitizeImagingFileName(fileName) {
  const cleaned = String(fileName || "report")
    .replace(/[\\/:*?"<>|\x00-\x1F]/g, "_")
    .trim()
    .slice(0, 180);
  return cleaned || "report";
}

function readImagingReportUpload({ fileName, mimeType, dataUrl }) {
  if (!IMAGING_REPORT_MIME_TYPES.has(mimeType)) {
    throw httpError("Upload a PDF, JPG, PNG, or WebP report file", 400);
  }

  const prefix = `data:${mimeType};base64,`;
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(prefix)) {
    throw httpError("The uploaded file data is invalid", 400);
  }

  const encodedFile = dataUrl.slice(prefix.length);
  if (!encodedFile || !/^[A-Za-z0-9+/]+={0,2}$/.test(encodedFile)) {
    throw httpError("The uploaded file data is invalid", 400);
  }

  const fileData = Buffer.from(encodedFile, "base64");
  if (!fileData.length || fileData.length > MAX_IMAGING_REPORT_BYTES) {
    throw httpError("Report files must be between 1 byte and 6 MB", 400);
  }

  return {
    originalName: sanitizeImagingFileName(fileName),
    mimeType,
    fileData,
  };
}

visitRouter.get("/ct-scans", allowRoles(ROLES.ADMIN, ROLES.CT_TECHNICIAN), async (req, res, next) => {
  try {
    const visits = await all(`
      SELECT
        v.id AS visit_id,
        v.bill_no,
        v.created_at,
        p.name AS patient_name,
        p.age,
        p.gender,
        vt.id AS visit_test_id,
        vt.scan_done,
        t.name AS test_name,
        irf.id AS report_file_id,
        irf.original_name AS report_file_name,
        irf.mime_type AS report_file_mime_type,
        irf.uploaded_at AS report_uploaded_at,
        itr.id AS text_report_id,
        itr.status AS text_report_status,
        itr.updated_at AS text_report_updated_at
      FROM visit_tests vt
      JOIN visits v ON v.id = vt.visit_id
      JOIN patients p ON p.id = v.patient_id
      JOIN tests t ON t.id = vt.test_id
      LEFT JOIN imaging_report_files irf ON irf.visit_test_id = vt.id
      LEFT JOIN imaging_text_reports itr ON itr.visit_test_id = vt.id
      WHERE t.category = 'CT Scan'
        AND v.created_at >= DATE('now', '-2 days')
      ORDER BY datetime(v.created_at) ASC, v.id ASC
    `);
    res.json({ visits });
  } catch (error) {
    next(error);
  }
});

visitRouter.get("/usg-scans", allowRoles(ROLES.ADMIN, ROLES.USG_TECHNICIAN), async (req, res, next) => {
  try {
    // Do not rely only on the legacy "Radiology" category. Laboratories can
    // add an USG service from the catalogue with a different category, and a
    // name such as "USG Whole Abdomen" must still reach the USG queue.
    const candidates = await all(`
      SELECT
        v.id AS visit_id,
        v.bill_no,
        v.created_at,
        p.name AS patient_name,
        p.age,
        p.gender,
        vt.id AS visit_test_id,
        vt.scan_done,
        t.name AS test_name,
        t.category,
        irf.id AS report_file_id,
        irf.original_name AS report_file_name,
        irf.mime_type AS report_file_mime_type,
        irf.uploaded_at AS report_uploaded_at,
        itr.id AS text_report_id,
        itr.status AS text_report_status,
        itr.updated_at AS text_report_updated_at
      FROM visit_tests vt
      JOIN visits v ON v.id = vt.visit_id
      JOIN patients p ON p.id = v.patient_id
      JOIN tests t ON t.id = vt.test_id
      LEFT JOIN imaging_report_files irf ON irf.visit_test_id = vt.id
      LEFT JOIN imaging_text_reports itr ON itr.visit_test_id = vt.id
      WHERE v.created_at >= DATE('now', '-2 days')
      ORDER BY datetime(v.created_at) ASC, v.id ASC
    `);
    const visits = candidates.filter((study) => getImagingDepartmentForStudy(study.category, study.test_name)?.key === "usg");
    res.json({ visits });
  } catch (error) {
    next(error);
  }
});

visitRouter.get("/mri-scans", allowRoles(ROLES.ADMIN, ROLES.MRI_TECHNICIAN), async (req, res, next) => {
  try {
    const visits = await all(`
      SELECT
        v.id AS visit_id,
        v.bill_no,
        v.created_at,
        p.name AS patient_name,
        p.age,
        p.gender,
        vt.id AS visit_test_id,
        vt.scan_done,
        t.name AS test_name,
        irf.id AS report_file_id,
        irf.original_name AS report_file_name,
        irf.mime_type AS report_file_mime_type,
        irf.uploaded_at AS report_uploaded_at,
        itr.id AS text_report_id,
        itr.status AS text_report_status,
        itr.updated_at AS text_report_updated_at
      FROM visit_tests vt
      JOIN visits v ON v.id = vt.visit_id
      JOIN patients p ON p.id = v.patient_id
      JOIN tests t ON t.id = vt.test_id
      LEFT JOIN imaging_report_files irf ON irf.visit_test_id = vt.id
      LEFT JOIN imaging_text_reports itr ON itr.visit_test_id = vt.id
      WHERE t.category = 'MRI'
        AND v.created_at >= DATE('now', '-2 days')
      ORDER BY datetime(v.created_at) ASC, v.id ASC
    `);
    res.json({ visits });
  } catch (error) {
    next(error);
  }
});

visitRouter.get("/diagnostic-queue", allowRoles(ROLES.ADMIN, ...TECHNICIAN_ROLES), async (req, res, next) => {
  try {
    const allowed = requestedModalities(req.user, req.query.department);
    const candidates = await all(`
      SELECT v.id AS visit_id, v.bill_no, v.created_at, p.name AS patient_name, p.age, p.gender,
             vt.id AS visit_test_id, vt.scan_done, t.name AS test_name, t.category,
             irf.id AS report_file_id, irf.original_name AS report_file_name, irf.mime_type AS report_file_mime_type,
             irf.uploaded_at AS report_uploaded_at, itr.id AS text_report_id, itr.status AS text_report_status
        FROM visit_tests vt
        JOIN visits v ON v.id = vt.visit_id JOIN patients p ON p.id = v.patient_id JOIN tests t ON t.id = vt.test_id
        LEFT JOIN imaging_report_files irf ON irf.visit_test_id = vt.id
        LEFT JOIN imaging_text_reports itr ON itr.visit_test_id = vt.id
       WHERE v.created_at >= DATE('now', '-2 days')
       ORDER BY datetime(v.created_at) ASC, v.id ASC
    `);
    res.json({ visits: studiesForModalities(candidates, allowed) });
  } catch (error) {
    next(error);
  }
});

visitRouter.patch("/tests/:visitTestId/scan-status", allowRoles(ROLES.ADMIN, ...TECHNICIAN_ROLES), async (req, res, next) => {
  try {
    const { scanDone } = req.body;
    const scan = await get(
      `SELECT vt.id, t.category, t.name AS test_name
       FROM visit_tests vt
       JOIN tests t ON t.id = vt.test_id
       WHERE vt.id = ?`,
      [req.params.visitTestId]
    );

    if (!scan) {
      throw httpError("Study not found", 404);
    }

    if (!canManageImagingCategory(req.user, scan.category, scan.test_name)) {
      throw httpError("You can only update studies for your department", 403);
    }

    await run(
      `UPDATE visit_tests SET scan_done = ? WHERE id = ?`,
      [scanDone ? 1 : 0, req.params.visitTestId]
    );
    
    await logAction({
      userId: req.user.id,
      action: "imaging_scan_status_updated",
      entityType: "visit_test",
      entityId: req.params.visitTestId,
      meta: { scanDone },
    });

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

visitRouter.put(
  "/tests/:visitTestId/imaging-report",
  allowRoles(ROLES.ADMIN, ...TECHNICIAN_ROLES),
  async (req, res, next) => {
    try {
      const study = await get(
        `SELECT vt.id, vt.scan_done, t.category, t.name AS test_name
         FROM visit_tests vt
         JOIN tests t ON t.id = vt.test_id
         WHERE vt.id = ?`,
        [req.params.visitTestId]
      );

      if (!study) {
        throw httpError("Study not found", 404);
      }

      if (!canManageImagingCategory(req.user, study.category, study.test_name)) {
        throw httpError("You can only upload reports for your department", 403);
      }

      if (!study.scan_done) {
        throw httpError("Mark the study as done before uploading its report", 400);
      }

      const upload = readImagingReportUpload(req.body || {});
      const existingFile = await get(
        "SELECT id FROM imaging_report_files WHERE visit_test_id = ?",
        [study.id]
      );

      await transaction(async () => {
        await run(
          `INSERT INTO imaging_report_files (
            visit_test_id, original_name, mime_type, file_data, file_size, uploaded_by, uploaded_at
          ) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(visit_test_id) DO UPDATE SET
            original_name = excluded.original_name,
            mime_type = excluded.mime_type,
            file_data = excluded.file_data,
            file_size = excluded.file_size,
            uploaded_by = excluded.uploaded_by,
            uploaded_at = CURRENT_TIMESTAMP`,
          [study.id, upload.originalName, upload.mimeType, upload.fileData, upload.fileData.length, req.user.id]
        );
        await run(
          "UPDATE visit_tests SET status = 'reported', finalized_at = CURRENT_TIMESTAMP WHERE id = ?",
          [study.id]
        );
      });

      const storedFile = await get(
        `SELECT id, original_name, mime_type, file_size, uploaded_at
         FROM imaging_report_files WHERE visit_test_id = ?`,
        [study.id]
      );

      await logAction({
        userId: req.user.id,
        action: "imaging_report_uploaded",
        entityType: "visit_test",
        entityId: study.id,
        meta: {
          testName: study.test_name,
          fileName: storedFile.original_name,
          mimeType: storedFile.mime_type,
          fileSize: storedFile.file_size,
          replacedExisting: Boolean(existingFile),
        },
      });

      require('../services/cloudSyncNotifier').notifyCloudSync();
      res.json({ ok: true, reportFile: storedFile });
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.get(
  "/imaging-text-reports/pending",
  allowRoles(ROLES.ADMIN, ...TECHNICIAN_ROLES),
  async (req, res, next) => {
    try {
      const allowed = requestedModalities(req.user, req.query.department);
      const candidates = await all(
        `SELECT vt.id AS visit_test_id, vt.status AS visit_test_status, v.bill_no, v.created_at,
                p.name AS patient_name, p.age, p.gender, t.name AS test_name, t.category,
                itr.id AS text_report_id, itr.title AS text_report_title,
                itr.status AS text_report_status, itr.updated_at AS text_report_updated_at
           FROM visit_tests vt
           JOIN visits v ON v.id = vt.visit_id
           JOIN patients p ON p.id = v.patient_id
           JOIN tests t ON t.id = vt.test_id
           LEFT JOIN imaging_text_reports itr ON itr.visit_test_id = vt.id
          WHERE COALESCE(vt.scan_done, 0) = 1
            AND (itr.id IS NULL OR itr.status <> 'finalized')
          ORDER BY CASE WHEN itr.id IS NULL THEN 0 ELSE 1 END, datetime(v.created_at) ASC, vt.id ASC`
      );
      const studies = studiesForModalities(candidates, allowed);
      res.json({ studies });
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.get(
  "/tests/:visitTestId/imaging-text-report",
  allowRoles(ROLES.ADMIN, ...TECHNICIAN_ROLES),
  async (req, res, next) => {
    try {
      const study = await getImagingStudy(req.params.visitTestId);
      if (!study) throw httpError("Study not found", 404);
      if (!canManageImagingCategory(req.user, study.category, study.test_name)) {
        throw httpError("You can only view reports for your department", 403);
      }
      const portalToken = await ensureImagingStudyPortalToken(study);
      const businessSettings = await getBusinessSettings({ includeLetterhead: true, includeBusinessLogo: true, includeReportDoctorSignature: true });
      const digitalReportUrl = getPatientPortalImagingTextReportUrl(
        req, portalToken, businessSettings.patientPortalBaseUrl, study.id
      );
      study.modality = getImagingDepartmentForStudy(study.category, study.test_name)?.key;
      res.json({ study, reportOutput: imagingReportOutputAccess(req.user), report: study.text_report_id ? {
        id: study.text_report_id,
        title: study.text_report_title,
        reportText: study.text_report_text,
        status: study.text_report_status,
        updatedAt: study.text_report_updated_at,
        finalizedAt: study.text_report_finalized_at,
        receivedAt: study.text_report_received_at,
        reportedAt: study.text_report_reported_at,
        reportDoctor: parseImagingReportDoctors(study.text_report_doctor_json)[0] || null,
        selectedReportDoctors: parseImagingReportDoctors(study.text_report_doctor_json),
      } : null, editorHeader: {
        businessName: businessSettings.businessName,
        address: businessSettings.address,
        phone: businessSettings.phone,
        letterheadDataUrl: businessSettings.letterheadDataUrl || "",
        defaultReportIncludesLetterhead: businessSettings.defaultReportIncludesLetterhead,
        reportHeaderSpaceMm: businessSettings.reportHeaderSpaceMm,
        reportFooterSpaceMm: businessSettings.reportFooterSpaceMm,
        businessLogoDataUrl: businessSettings.businessLogoDataUrl || "",
        qrCodeDataUrl: buildQrCodeDataUrl(digitalReportUrl),
        barcodeDataUrl: buildBarcodeDataUrl(study.bill_no),
        digitalReportUrl,
      }, reportDoctors: listImagingReportDoctors(businessSettings) });
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.put(
  "/tests/:visitTestId/imaging-text-report",
  allowRoles(ROLES.ADMIN, ...TECHNICIAN_ROLES),
  async (req, res, next) => {
    try {
      const study = await getImagingStudy(req.params.visitTestId);
      if (!study) throw httpError("Study not found", 404);
      if (!canManageImagingCategory(req.user, study.category, study.test_name)) {
        throw httpError("You can only prepare reports for your department", 403);
      }
      if (!study.scan_done) {
        throw httpError("Mark the study as done before preparing its report", 400);
      }

      const title = String(req.body?.title || study.test_name || "").trim().slice(0, 180);
      const rawReportText = String(req.body?.reportText || "");
      if (!reportFits(rawReportText)) throw httpError("The report is too long or its images are too large", 400);
      const reportText = sanitizeStoredReport(rawReportText);
      const status = req.body?.status === "finalized" ? "finalized" : "draft";
      const hasReceivedAt = Object.prototype.hasOwnProperty.call(req.body || {}, 'receivedAt');
      const hasReportedAt = Object.prototype.hasOwnProperty.call(req.body || {}, 'reportedAt');
      const receivedAt = hasReceivedAt ? reportDisplayDate(req.body.receivedAt, 'received') : study.text_report_received_at;
      const reportedAt = hasReportedAt ? reportDisplayDate(req.body.reportedAt, 'reported') : study.text_report_reported_at;
      if (!title) throw httpError("Enter a report title", 400);
      if (!reportFits(reportText)) throw httpError("The report is too long or its images are too large", 400);
      if (status === "finalized" && !reportText) throw httpError("Enter the report before finalizing it", 400);

      const doctorSelection = Object.prototype.hasOwnProperty.call(req.body || {}, 'reportDoctorSelections') ? req.body.reportDoctorSelections : req.body?.reportDoctorSelection;
      const doctorSettings = (Array.isArray(doctorSelection) ? doctorSelection.some(key => !String(key).startsWith('saved:')) : doctorSelection && doctorSelection !== 'saved')
        ? await getBusinessSettings({ includeReportDoctorSignature: true }) : {};
      const reportDoctors = resolveImagingReportDoctors(doctorSelection, study.text_report_doctor_json, doctorSettings);
      const reportDoctorJson = reportDoctors.length ? JSON.stringify(reportDoctors) : null;

      await transaction(async () => {
        await run(
          `INSERT INTO imaging_text_reports (
             visit_test_id, title, report_text, status, created_by, updated_by, report_doctor_json, updated_at, finalized_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CASE WHEN ? = 'finalized' THEN CURRENT_TIMESTAMP ELSE NULL END)
           ON CONFLICT(visit_test_id) DO UPDATE SET
             title = excluded.title,
             report_text = excluded.report_text,
             status = excluded.status,
             report_doctor_json = excluded.report_doctor_json,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP,
             finalized_at = CASE WHEN excluded.status = 'finalized' THEN CURRENT_TIMESTAMP ELSE imaging_text_reports.finalized_at END`,
          [study.id, title, reportText, status, req.user.id, req.user.id, reportDoctorJson, status]
        );
        if (status === "finalized") {
          await run(
            "UPDATE visit_tests SET status = 'reported', finalized_at = CURRENT_TIMESTAMP WHERE id = ?",
            [study.id]
          );
        }
        if (hasReceivedAt || hasReportedAt) {
          await run('UPDATE imaging_text_reports SET display_received_at = ?, display_reported_at = ? WHERE visit_test_id = ?', [receivedAt, reportedAt, study.id]);
        }
        await logAction({
          userId: req.user.id,
          action: status === "finalized" ? "imaging_text_report_finalized" : "imaging_text_report_saved",
          entityType: "visit_test",
          entityId: study.id,
          meta: { testName: study.test_name, category: study.category, receivedAt, reportedAt },
        });
      });

      const report = await get(
        `SELECT id, title, report_text, status, updated_at, finalized_at, report_doctor_json, display_received_at, display_reported_at
           FROM imaging_text_reports WHERE visit_test_id = ?`,
        [study.id]
      );
      require('../services/cloudSyncNotifier').notifyCloudSync();
      res.json({ ok: true, report: {
        id: report.id,
        title: report.title,
        reportText: report.report_text,
        status: report.status,
        updatedAt: report.updated_at,
        finalizedAt: report.finalized_at,
        receivedAt: report.display_received_at,
        reportedAt: report.display_reported_at,
        reportDoctor: parseImagingReportDoctors(report.report_doctor_json)[0] || null,
        selectedReportDoctors: parseImagingReportDoctors(report.report_doctor_json),
      } });
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.post(
  "/tests/:visitTestId/imaging-text-report/output",
  allowRoles(ROLES.ADMIN, ...TECHNICIAN_ROLES),
  async (req, res, next) => {
    try {
      const { action, includeLetterhead = null, reportText: editorText, reportDoctorSelection, reportDoctorSelections } = req.body || {};
      const permission = imagingReportOutputPermissions.get(action);
      if (!permission) throw httpError("Choose a valid report action", 400);
      if (!hasPermission(req.user, permission)) throw httpError("Permission denied for this report action", 403);
      if (includeLetterhead !== null && typeof includeLetterhead !== "boolean") {
        throw httpError("Choose whether to include the letterhead", 400);
      }

      const study = await getImagingStudy(req.params.visitTestId);
      if (!study) throw httpError("Study not found", 404);
      if (!canManageImagingCategory(req.user, study.category, study.test_name)) {
        throw httpError("You can only access reports for your department", 403);
      }
      if (action === "whatsapp" && study.text_report_status !== "finalized") {
        throw httpError("Finalize the report before sharing it on WhatsApp", 409);
      }
      if (action === "whatsapp") requireReportPayment(study);

      const raw = String((action === "whatsapp" ? study.text_report_text : editorText ?? study.text_report_text) || "");
      if (!reportFits(raw)) throw httpError("The report is too long or its images are too large", 400);
      const reportText = sanitizeStoredReport(raw);
      if (!reportFits(reportText)) throw httpError("The report is too long or its images are too large", 400);
      if (!reportText) throw httpError("Enter report findings before exporting", 400);
      const selection = Object.prototype.hasOwnProperty.call(req.body || {}, 'reportDoctorSelections') ? reportDoctorSelections : reportDoctorSelection;
      const needsDoctors = Array.isArray(selection) ? selection.some(key => !String(key).startsWith('saved:')) : Boolean(selection && selection !== 'saved');
      const businessSettings = await getBusinessSettings({ includeLetterhead: true, includeReportDoctorSignature: action !== 'whatsapp' && needsDoctors });
      const reportDoctors = resolveImagingReportDoctors(action === 'whatsapp' ? undefined : selection, study.text_report_doctor_json, businessSettings);
      const portalToken = await ensureImagingStudyPortalToken(study);
      const reportUrl = getPatientPortalImagingTextReportUrl(req, portalToken, businessSettings.patientPortalBaseUrl, study.id);
      const html = buildImagingTextReportHtml({
        study,
        report: {
          title: study.text_report_title,
          report_text: reportText,
          finalized_at: study.text_report_status === "finalized" ? study.text_report_finalized_at : null,
          display_received_at: action === 'whatsapp' ? study.text_report_received_at : (Object.prototype.hasOwnProperty.call(req.body, 'receivedAt') ? reportDisplayDate(req.body.receivedAt, 'received') : study.text_report_received_at),
          display_reported_at: action === 'whatsapp' ? study.text_report_reported_at : (Object.prototype.hasOwnProperty.call(req.body, 'reportedAt') ? reportDisplayDate(req.body.reportedAt, 'reported') : study.text_report_reported_at),
          report_doctor_json: reportDoctors.length ? JSON.stringify(reportDoctors) : null,
        },
        businessSettings,
        digitalReportUrl: reportUrl,
        includeLetterhead,
        output: true,
      });
      const contact = action === "whatsapp" ? await get("SELECT phone FROM patients WHERE id = ?", [study.patient_id]) : null;
      if (action === "print") {
        const recorded = await run(
          `INSERT INTO logs (user_id, action, entity_type, entity_id, created_at)
           SELECT ?, 'imaging_report_print_requested', 'visit_test', ?, CURRENT_TIMESTAMP
           WHERE ? OR NOT EXISTS (
             SELECT 1 FROM logs
             WHERE user_id = ? AND action = 'imaging_report_print_requested'
               AND entity_type = 'visit_test' AND entity_id = ?
           )`,
          [req.user.id, String(study.id), req.user.accessControls?.[ACCESS_CONTROLS.MULTIPLE_REPORT_PRINT] ? 1 : 0, req.user.id, String(study.id)]
        );
        if (!recorded.changes) throw httpError("Multiple report printing not allowed for this user", 403);
      } else {
        await logAction({
          userId: req.user.id,
          action: `imaging_report_${action}_requested`,
          entityType: "visit_test",
          entityId: study.id,
        });
      }
      res.set("Cache-Control", "no-store");
      res.json({
        html,
        fileName: `${sanitizeImagingFileName(`Report_${study.bill_no}_${study.test_name}`)}.pdf`,
        layout: { header: businessSettings.reportHeaderSpaceMm, footer: businessSettings.reportFooterSpaceMm },
        ...(action === "whatsapp" ? { whatsapp: {
          phone: contact?.phone || "", patientName: study.patient_name, billNo: study.bill_no, reportUrl,
        } } : {}),
      });
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.get(
  "/tests/:visitTestId/imaging-report",
  allowRoles(ROLES.ADMIN, ROLES.MANAGER, ROLES.RECEPTIONIST, ...TECHNICIAN_ROLES),
  allowAnyPermission(PERMISSIONS.VIEW_REPORTS, PERMISSIONS.MANAGE_BILLING),
  async (req, res, next) => {
    try {
      const reportFile = await get(
        `SELECT irf.original_name, irf.mime_type, irf.file_data, t.category, t.name AS test_name
         FROM imaging_report_files irf
         JOIN visit_tests vt ON vt.id = irf.visit_test_id
         LEFT JOIN tests t ON t.id = vt.test_id
         WHERE irf.visit_test_id = ?`,
        [req.params.visitTestId]
      );

      if (!reportFile) {
        throw httpError("No uploaded imaging report was found", 404);
      }
      if (req.user.role === ROLES.DIAGNOSTIC_TECHNICIAN
        && !canManageImagingCategory(req.user, reportFile.category, reportFile.test_name)) {
        throw httpError("You can only access reports for your department", 403);
      }

      const safeFileName = sanitizeImagingFileName(reportFile.original_name).replace(/"/g, "_");
      res.set({
        "Cache-Control": "no-store",
        "Content-Type": reportFile.mime_type,
        "Content-Disposition": `inline; filename="${safeFileName}"`,
      });
      res.send(reportFile.file_data);
    } catch (error) {
      next(error);
    }
  }
);

function hasAccessControl(user, control) {
  return Boolean(user?.accessControls?.[control]);
}

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parseReportReferringDoctor(value) {
  const doctorName = String(value || "").trim().replace(/\s+/g, " ");
  if (!doctorName) return { provided: false, doctorName: null, specialization: null };
  if (doctorName.toLowerCase() === "self") return { provided: true, doctorName: null, specialization: null };

  if (doctorName.length < 2 || doctorName.length > 120) {
    throw httpError("Enter a referring doctor name between 2 and 120 characters.", 400);
  }

  return { provided: true, doctorName, specialization: "General" };
}

async function resolveReportReferringDoctor(value) {
  const requested = parseReportReferringDoctor(value);
  if (!requested.provided || !requested.doctorName) {
    return { ...requested, doctor: null, created: false };
  }

  const existingDoctor = await get(
    `SELECT *
     FROM doctors
     WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))
     ORDER BY active DESC, id ASC
     LIMIT 1`,
    [requested.doctorName]
  );
  if (existingDoctor) return { ...requested, doctor: existingDoctor, created: false };

  const created = await run(
    `INSERT INTO doctors (name, specialization, commission_percent, active, created_at)
     VALUES (?, ?, 0, 1, CURRENT_TIMESTAMP)`,
    [requested.doctorName, requested.specialization]
  );
  const doctor = await get("SELECT * FROM doctors WHERE id = ?", [created.id]);
  return { ...requested, doctor, created: true };
}

async function updateVisitDoctor(visit, body, userId) {
  if (body.doctorId === undefined && body.referringDoctorName === undefined) return false;
  let doctorId = body.doctorId;
  if (body.referringDoctorName !== undefined) {
    if (doctorId !== undefined || typeof body.referringDoctorName !== "string") {
      throw httpError("Choose a referring doctor or enter one name.", 400);
    }
    const { doctor, created } = await resolveReportReferringDoctor(body.referringDoctorName);
    doctorId = doctor?.id ?? null;
    if (created) {
      await logAction({ userId, action: "doctor_create", entityType: "doctor", entityId: doctorId,
        meta: { name: doctor.name, autoCreated: true } });
    }
  }
  if (doctorId === (visit.doctor_id ?? null)) return false;
  if (doctorId !== null && (!Number.isSafeInteger(doctorId)
      || !await get("SELECT id FROM doctors WHERE id = ? AND active = 1", [doctorId]))) {
    throw httpError("Select an active referring doctor.", 400);
  }
  await run("UPDATE visits SET doctor_id = ? WHERE id = ?", [doctorId, visit.id]);
  await logAction({ userId, action: "visit_doctor_updated", entityType: "visit", entityId: visit.id,
    meta: { previousDoctorId: visit.doctor_id ?? null, doctorId } });
  return true;
}

async function getReportUserAction(reportId, userId) {
  let action = await get(
    `SELECT * FROM report_user_actions WHERE report_id = ? AND user_id = ?`,
    [reportId, userId]
  );

  if (!action) {
    await run(
      `INSERT INTO report_user_actions (report_id, user_id, print_count, edit_count, updated_at)
       VALUES (?, ?, 0, 0, CURRENT_TIMESTAMP)`,
      [reportId, userId]
    );
    action = await get(
      `SELECT * FROM report_user_actions WHERE report_id = ? AND user_id = ?`,
      [reportId, userId]
    );
  }

  return action;
}

async function getBillUserAction(visitId, userId) {
  let action = await get(
    `SELECT * FROM bill_user_actions WHERE visit_id = ? AND user_id = ?`,
    [visitId, userId]
  );

  if (!action) {
    await run(
      `INSERT INTO bill_user_actions (visit_id, user_id, print_count, updated_at)
       VALUES (?, ?, 0, CURRENT_TIMESTAMP)`,
      [visitId, userId]
    );
    action = await get(
      `SELECT * FROM bill_user_actions WHERE visit_id = ? AND user_id = ?`,
      [visitId, userId]
    );
  }

  return action;
}

async function createPatientIfNeeded({ name, age, gender, phone }, registrationTime) {
  const existing = await get(
    `SELECT *
     FROM patients
     WHERE name = ? AND COALESCE(phone, '') = COALESCE(?, '')
     ORDER BY id DESC
     LIMIT 1`,
    [name, phone || ""]
  );

  if (existing) {
    await run(
      `UPDATE patients SET age = ?, gender = ?, phone = ? WHERE id = ?`,
      [age, gender, phone, existing.id]
    );
    return existing.id;
  }

  const created = await run(
    `INSERT INTO patients (patient_code, name, age, gender, phone, created_at)
     VALUES (?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
    [
      await nextDailyPatientCode(),
      name,
      age,
      gender,
      phone,
      registrationTime ? new Date(registrationTime).toISOString() : null,
    ]
  );
  return created.id;
}

async function getVisitDetails(visitId, user = null) {
  const visit = await get(
    `
    SELECT
      v.*,
      p.patient_code,
      p.name AS patient_name,
      p.age,
      p.gender,
      p.phone,
      r.display_received_at AS report_display_received_at,
      r.display_reported_at AS report_display_reported_at,
      r.finalized AS report_finalized,
      r.finalized_at AS report_actual_finalized_at,
      d.name AS doctor_name,
      d.commission_percent,
      a.associate_code,
      a.name AS associate_name
    FROM visits v
    JOIN patients p ON p.id = v.patient_id
    LEFT JOIN reports r ON r.visit_id = v.id
    LEFT JOIN doctors d ON d.id = v.doctor_id
    LEFT JOIN associates a ON a.id = v.associate_id
    WHERE v.id = ?
    `,
    [visitId]
  );

  if (!visit) {
    return null;
  }

  const draftDates = draftReportDates(visit);
  if (draftDates.receivedAt !== undefined) visit.report_display_received_at = draftDates.receivedAt;
  if (draftDates.reportedAt !== undefined) visit.report_display_reported_at = draftDates.reportedAt;
  delete visit.draft_report_dates;

  let testQuery = `
    SELECT
      vt.*,
      COALESCE(vt.custom_test_name, t.name) AS name,
      t.code,
      t.category,
      COALESCE(vt.custom_test_price, t.price) AS price,
      u.full_name AS technician_name
    FROM visit_tests vt
    LEFT JOIN tests t ON t.id = vt.test_id
    LEFT JOIN users u ON u.id = vt.assigned_to
    WHERE vt.visit_id = ?
  `;

  const params = [visitId];

  if (user && TECHNICIAN_ROLES.includes(user.role) && !hasPermission(user, PERMISSIONS.ENTER_BLOOD_RESULTS)) {
    testQuery += " AND (vt.assigned_to = ? OR vt.assigned_to IS NULL)";
    params.push(user.id);
  }

  // Registration inserts visit tests sequentially. Keep that order even after edits.
  testQuery += " ORDER BY vt.id ASC";

  let tests = await all(testQuery, params);
  if (user && TECHNICIAN_ROLES.includes(user.role) && hasPermission(user, PERMISSIONS.ENTER_BLOOD_RESULTS)) {
    tests = tests.filter(test => !test.assigned_to || Number(test.assigned_to) === Number(user.id) || isPathologyTest(test.name, test.category));
  }

  // Only fetch results for the already permission-filtered tests. Keep the
  // original entry order even when several tests share parameter names.
  const resultsByTest = new Map(tests.map(test => [test.id, []]));
  for (let start = 0; start < tests.length; start += 400) {
    const ids = tests.slice(start, start + 400).map(test => test.id);
    const rows = await all(
      `SELECT visit_test_id, parameter_name, value, unit, normal_range, reference_value_customized, entry_mode, include_in_report, value_bold, auto_bold, range_direction
       FROM results WHERE visit_test_id IN (${ids.map(() => '?').join(',')})
       ORDER BY visit_test_id, id ASC`, ids
    );
    for (const { visit_test_id, ...result } of rows) resultsByTest.get(visit_test_id).push(result);
  }
  for (const test of tests) {
    test.results = resultsByTest.get(test.id);
    const days = sputumAfbDays(test);
    if (days && !test.is_outside) test.sputum_dates = sputumDates(days, visit.created_at);
    if (urineCulture.matchesCombined(test) && !test.is_outside
        && (!test.results.length || urineCulture.formatOf(test.results))) {
      test.routine_parameters = await getCombinedRoutineParameters(test.results);
    }
  }

  return { visit, tests };
}

function parseReportSelection(value) {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^[1-9]\d*(,[1-9]\d*)*$/.test(value)) {
    throw httpError("Select at least one valid report to view or print.", 400);
  }
  const ids = value.split(",").map(Number);
  if (!ids.every(Number.isSafeInteger)) throw httpError("Invalid report selection.", 400);
  return new Set(ids);
}

async function getReportBundle(visitId, reader = null, selectedIds = null) {
  const { get, all } = reader || require('../db/helpers');
  const report = await get("SELECT * FROM reports WHERE visit_id = ?", [visitId]);
  if (!report) {
    return null;
  }

  const visit = await get("SELECT * FROM visits WHERE id = ?", [visitId]);
  const patient = await get("SELECT * FROM patients WHERE id = ?", [visit.patient_id]);
  const doctor = visit.doctor_id ? await get("SELECT * FROM doctors WHERE id = ?", [visit.doctor_id]) : null;
  const associate = visit.associate_id ? await get("SELECT * FROM associates WHERE id = ?", [visit.associate_id]) : null;
  const generatedByUser = await get("SELECT full_name FROM users WHERE id = ?", [report.generated_by]);

  const all_tests = await all(
    `
    SELECT
      vt.id AS visit_test_id,
      vt.test_id AS test_id,
      COALESCE(vt.custom_test_name, t.name) AS name,
      t.category,
      t.code,
      t.sample_type,
      t.turnaround_hours,
      t.report_body,
      vt.cbc_differential_json,
      vt.additional_report_text,
      vt.additional_report_rows_json,
      vt.additional_report_blocks_json,
      COALESCE(vt.custom_test_price, t.price) AS price,
      vt.is_outside,
      vt.external_lab_name
    FROM visit_tests vt
    LEFT JOIN tests t ON t.id = vt.test_id
    WHERE vt.visit_id = ?
    ORDER BY vt.id ASC
    `,
    [visitId]
  );

  // Select whole visit tests before expanding bundles or building report pages.
  const tests = all_tests.filter(vt => (!selectedIds || selectedIds.has(vt.visit_test_id)) && isPathologyTest(vt.name, vt.category));
  if (selectedIds && tests.length !== selectedIds.size) {
    throw httpError("The selected reports are unavailable. Refresh the visit and select again.", 400);
  }

  for (const test of tests) {
    test.parameters = await all(
      `
      SELECT parameter_name, value, unit, normal_range, reference_value_customized, entry_mode, include_in_report, value_bold, auto_bold, range_direction
      FROM results
      WHERE visit_test_id = ?
      ORDER BY id ASC
      `,
      [test.visit_test_id]
    );
  }

  const reportTests = await expandBundleReportTests(tests, all);

  return {
    report,
    visit,
    patient,
    doctor,
    associate,
    tests: reportTests,
    generatedBy: generatedByUser?.full_name,
  };
}

async function getBillBundle(visitId, reader = null) {
  const { get, all } = reader || require('../db/helpers');
  const visit = await get(
    `SELECT v.*, u.full_name AS creator_name, u.username AS creator_username 
     FROM visits v 
     LEFT JOIN users u ON u.id = v.created_by 
     WHERE v.id = ?`,
    [visitId]
  );
  if (!visit) {
    return null;
  }

  const patient = await get("SELECT * FROM patients WHERE id = ?", [visit.patient_id]);
  const doctor = visit.doctor_id ? await get("SELECT * FROM doctors WHERE id = ?", [visit.doctor_id]) : null;
  const associate = visit.associate_id ? await get("SELECT * FROM associates WHERE id = ?", [visit.associate_id]) : null;
  const tests = await all(
    `
    SELECT 
      vt.*, 
      COALESCE(vt.custom_test_name, t.name) AS name, 
      t.code, 
      COALESCE(vt.custom_test_price, t.price) AS price 
    FROM visit_tests vt 
    LEFT JOIN tests t ON t.id = vt.test_id 
    WHERE vt.visit_id = ? 
    ORDER BY vt.id ASC
    `,
    [visitId]
  );

  return { visit, patient, doctor, associate, tests };
}

visitRouter.get("/", async (req, res, next) => {
  try {
    const status = req.query.status;
    const query = `%${req.query.query || ""}%`;
    const dateFrom = req.query.dateFrom;
    const dateTo = req.query.dateTo;
    const params = [query, query, query];
    let sql = `
      SELECT
        v.id,
        v.patient_id,
        v.bill_no,
        v.total,
        v.amount_paid,
        v.amount_due,
        v.payment_status,
        v.status,
        v.created_at,
        p.name AS patient_name,
        p.patient_code,
        p.created_at AS patient_created_at,
        p.age,
        p.gender,
        p.phone,
        d.name AS doctor_name,
        COALESCE(v.associate_label, a.name, 'Direct at lab') AS associate_name,
        (SELECT GROUP_CONCAT(service_name, ', ') FROM (
          SELECT COALESCE(item.custom_test_name, catalogue.name) AS service_name
          FROM visit_tests item LEFT JOIN tests catalogue ON catalogue.id = item.test_id
          WHERE item.visit_id = v.id ORDER BY item.id
        )) AS tests,
        MAX(vt.is_outside) AS has_outside
      FROM visits v
      JOIN patients p ON p.id = v.patient_id
      LEFT JOIN doctors d ON d.id = v.doctor_id
      LEFT JOIN associates a ON a.id = v.associate_id
      LEFT JOIN visit_tests vt ON vt.visit_id = v.id
      WHERE (v.bill_no LIKE ? OR p.name LIKE ? OR COALESCE(p.phone, '') LIKE ?)
    `;

    if (status) {
      sql += " AND v.status = ?";
      params.push(status);
    }

    if (req.query.due === "1") {
      sql += " AND v.amount_due > 0.005";
    }

    if (dateFrom) {
      sql += " AND DATE(v.created_at, 'localtime') >= ?";
      params.push(dateFrom);
    }

    if (dateTo) {
      sql += " AND DATE(v.created_at, 'localtime') <= ?";
      params.push(dateTo);
    }

    if (TECHNICIAN_ROLES.includes(req.user.role) && !hasPermission(req.user, PERMISSIONS.ENTER_BLOOD_RESULTS) && !req.query.all) {
      sql += " AND EXISTS (SELECT 1 FROM visit_tests own_vt WHERE own_vt.visit_id = v.id AND (own_vt.assigned_to = ? OR own_vt.assigned_to IS NULL))";
      params.push(req.user.id);
    }

    sql += " GROUP BY v.id ORDER BY datetime(v.created_at) DESC, v.id DESC LIMIT 100";

    const visits = await all(sql, params);
    const reportedVisits = req.query.reportBodies === "1"
      ? visits.filter((visit) => visit.status === "reported")
      : [];
    if (reportedVisits.length &&
        (hasPermission(req.user, PERMISSIONS.VIEW_REPORTS) || hasPermission(req.user, PERMISSIONS.PRINT_REPORTS))) {
      // Load the checkboxes in one query, without loading results for the list.
      const byVisit = new Map(reportedVisits.map(visit => [visit.id, []]));
      const rows = await all(
        `SELECT vt.visit_id, vt.id, COALESCE(vt.custom_test_name, t.name) AS name, t.category
         FROM visit_tests vt LEFT JOIN tests t ON t.id = vt.test_id
         WHERE vt.visit_id IN (${reportedVisits.map(() => "?").join(",")}) ORDER BY vt.id`,
        [...byVisit.keys()]
      );
      for (const { visit_id, id, name, category } of rows) {
        if (isPathologyTest(name, category)) byVisit.get(visit_id).push({ id, name });
      }
      for (const visit of reportedVisits) visit.reportBodies = byVisit.get(visit.id);
    }
    res.json({ visits });
  } catch (error) {
    next(error);
  }
});

visitRouter.get("/reception-summary", allowRoles(ROLES.ADMIN, ROLES.MANAGER, ROLES.RECEPTIONIST), async (req, res, next) => {
  try {
    const labBills = await get(
      `SELECT COUNT(*) AS count FROM visits 
       WHERE DATE(created_at, 'localtime') = DATE('now', 'localtime') 
       AND sample_source = 'lab'`
    );

    const totalSales = await get(
      `SELECT SUM(amount_paid) AS total FROM visits 
       WHERE DATE(created_at, 'localtime') = DATE('now', 'localtime') 
       AND sample_source = 'lab'`
    );

    const duesCleared = await get(
      `SELECT SUM(CAST(json_extract(l.meta, '$.amount') AS REAL)) AS cleared
       FROM logs l
       JOIN visits v ON l.entity_id = v.id
       WHERE l.action = 'payment_collected'
          AND DATE(l.created_at, 'localtime') = DATE('now', 'localtime')
          AND DATE(v.created_at, 'localtime') < DATE('now', 'localtime')
         AND v.sample_source = 'lab'`
    );

    const salesTotal = totalSales?.total || 0;
    const clearedTotal = duesCleared?.cleared || 0;

    res.json({
      labBills: labBills?.count || 0,
      totalSales: salesTotal,
      totalDuesCleared: clearedTotal,
      totalMoney: salesTotal + clearedTotal
    });
  } catch (error) {
    next(error);
  }
});

visitRouter.get("/technician-summary", allowRoles(ROLES.ADMIN, ...TECHNICIAN_ROLES), async (req, res, next) => {
  try {
    if (req.user.role === ROLES.BLOOD_SAMPLE_TECHNICIAN) {
      // A visit may contain several pathology tests and separate imaging studies.
      const tests = await all(
        `SELECT v.id, COALESCE(vt.custom_test_name, t.name) AS name, t.category,
                COALESCE(r.finalized, v.status = 'reported') AS finalized
         FROM visits v
         JOIN visit_tests vt ON vt.visit_id = v.id
         LEFT JOIN tests t ON t.id = vt.test_id
         LEFT JOIN reports r ON r.visit_id = v.id
         WHERE DATE(v.created_at, 'localtime') = DATE('now', 'localtime')`
      );
      const visits = new Set();
      let totalReported = 0;
      for (const test of tests) {
        if (visits.has(test.id) || !isPathologyTest(test.name, test.category)) continue;
        visits.add(test.id);
        if (test.finalized) totalReported++;
      }
      return res.json({ todaySamples: visits.size, pendingReports: visits.size - totalReported, totalReported });
    }

    const pending = await get(
      `SELECT COUNT(*) AS count FROM visits 
       WHERE status != 'reported' 
       AND DATE(created_at, 'localtime') = DATE('now', 'localtime')`
    );

    const totalReported = await get(
      `SELECT COUNT(*) AS count FROM visits 
       WHERE DATE(created_at, 'localtime') = DATE('now', 'localtime') 
       AND status = 'reported'`
    );

    const todaySamples = (pending.count || 0) + (totalReported.count || 0);

    res.json({
      pendingReports: pending.count || 0,
      todaySamples: todaySamples,
      totalReported: totalReported.count || 0
    });
  } catch (error) {
    next(error);
  }
});

visitRouter.get("/latest-for-patient/:patientId", async (req, res, next) => {
  try {
    const requestedVisitId = Number(req.query.visitId || 0);
    if (req.query.visitId && (!Number.isInteger(requestedVisitId) || requestedVisitId < 1)) {
      return res.status(400).json({ message: "Invalid visit selected for bill editing" });
    }

    const visit = await get(
      `SELECT v.*, d.id AS doctor_id_val, d.name AS doctor_name, d.phone AS doctor_phone,
              d.specialization AS doctor_specialization
       FROM visits v
       LEFT JOIN doctors d ON d.id = v.doctor_id
       WHERE v.patient_id = ?${requestedVisitId ? " AND v.id = ?" : ""}
       ORDER BY datetime(v.created_at) DESC, v.id DESC LIMIT 1`,
      requestedVisitId ? [req.params.patientId, requestedVisitId] : [req.params.patientId]
    );

    if (!visit) {
      return res.json({ visit: null, tests: [], doctor: null });
    }

    const tests = await all(
      `SELECT vt.*, vt.id AS visit_test_id, t.id AS test_id, COALESCE(vt.custom_test_name, t.name) AS name, t.code, COALESCE(vt.custom_test_price, t.price) AS price
       FROM visit_tests vt LEFT JOIN tests t ON t.id = vt.test_id
       WHERE vt.visit_id = ?
       ORDER BY vt.id ASC`,
      [visit.id]
    );

    const doctor = visit.doctor_name
      ? {
          id: visit.doctor_id,
          name: visit.doctor_name,
          phone: visit.doctor_phone,
          specialization: visit.doctor_specialization,
        }
      : null;

    res.json({ visit, tests, doctor });
  } catch (error) {
    next(error);
  }
});

visitRouter.get("/patient/:patientId", async (req, res, next) => {
  try {
    const visits = await all(
      `SELECT v.*, d.name AS doctor_name,
              (SELECT GROUP_CONCAT(COALESCE(vt.custom_test_name, t.name), ', ')
               FROM visit_tests vt
               LEFT JOIN tests t ON t.id = vt.test_id
               WHERE vt.visit_id = v.id) AS tests
       FROM visits v
       LEFT JOIN doctors d ON d.id = v.doctor_id
       WHERE v.patient_id = ?
       ORDER BY datetime(v.created_at) DESC, v.id DESC`,
      [req.params.patientId]
    );

    res.json(visits);
  } catch (error) {
    next(error);
  }
});

visitRouter.post(
  "/:id/tests",
  allowPermissions(PERMISSIONS.EDIT_PATIENT_ENTRIES),
  requireRegistrationTimeAccess,
  async (req, res, next) => {
    try {
      const { tests, testIds = [], priceChanges = [], removeVisitTestIds = [], collectionFee: requestedFee, registrationTime } = req.body || {};
      const additions = tests ?? (Array.isArray(testIds) && testIds.map(id => ({ id })));
      const editsDoctor = req.body.doctorId !== undefined || req.body.referringDoctorName !== undefined;
      if (!Array.isArray(additions) || !Array.isArray(priceChanges) || additions.length > 100
          || (!additions.length && !priceChanges.length && !removeVisitTestIds?.length && requestedFee === undefined && registrationTime === undefined && !editsDoctor)
          || additions.some(t => !Number.isSafeInteger(Number(t?.id)) || Number(t.id) <= 0)) {
        return res.status(400).json({ message: 'Select valid tests to add or update.' });
      }
      // Registration time requires a separate permission from tests, prices and collection charges.
      // Keep payment, sample source and catalogue changes outside entry editing.
      const configs = additions.map(t => ({ id: Number(t.id), visitPrice: t.visitPrice }));
      const updated = await transaction(async () => {
        const visit = await get('SELECT * FROM visits WHERE id = ?', [req.params.id]);
        if (!visit) throw httpError('Visit not found', 404);
        const dateChanged = await updateVisitRegistrationTime(visit, registrationTime, req.user.id);
        const doctorChanged = await updateVisitDoctor(visit, req.body, req.user.id);
        const { collectionFee, feeChanged } = await resolveVisitCollectionFee(visit, requestedFee, req.user.id);
        const repriced = await updateVisitPrices(visit.id, priceChanges, req.user.id);
        // A price or collection charge edit only needs the saved bill, even if a
        // test has since been retired from the catalogue.
        let toAdd = [];
        if (configs.length) {
          const existing = await all('SELECT test_id FROM visit_tests WHERE visit_id = ?', [visit.id]);
          ({ tests: toAdd } = await resolveRegistrationTests(configs, existing.map(row => row.test_id)));
          if (toAdd.length) await insertRegistrationTests(visit.id, toAdd, req.user.id, existing.length);
        }
        const added = toAdd.length;
        const removed = await removeVisitTests(visit.id, removeVisitTestIds, req.user.id);
        if (!added && !removed && !repriced && !feeChanged) {
          const current = dateChanged || doctorChanged ? await get('SELECT * FROM visits WHERE id = ?', [visit.id]) : visit;
          return { visit: current, added, repriced, dateChanged, doctorChanged };
        }
        const sum = await get('SELECT COALESCE(SUM(COALESCE(vt.custom_test_price, t.price)), 0) AS subtotal FROM visit_tests vt LEFT JOIN tests t ON t.id = vt.test_id WHERE vt.visit_id = ?', [visit.id]);
        const subtotal = billAmount(Number(sum.subtotal || 0));
        const total = Math.max(0, billAmount(subtotal + collectionFee - Number(visit.discount || 0)));
        const paid = Number(visit.amount_paid || 0);
        const due = Math.max(0, billAmount(total - paid));
        const paymentStatus = due <= 0.005 ? 'paid' : paid > 0 ? 'partial' : 'due';
        await run('UPDATE visits SET subtotal = ?, collection_fee = ?, total = ?, amount_due = ?, payment_status = ?, status = CASE WHEN ? > 0 THEN ? ELSE status END WHERE id = ?', [subtotal, collectionFee, total, due, paymentStatus, added, VISIT_STATUS.IN_PROGRESS, visit.id]);
        if (added) await logAction({ userId: req.user.id, action: 'patient_tests_updated', entityType: 'visit', entityId: visit.id, meta: { addedTestCount: added, addedTestIds: toAdd.map(t => t.id) } });
        return { visit: await get('SELECT * FROM visits WHERE id = ?', [visit.id]), added, removed, repriced, feeChanged, dateChanged, doctorChanged };
      });
      if (updated.added || updated.removed || updated.repriced || updated.feeChanged || updated.dateChanged || updated.doctorChanged) require('../services/cloudSyncNotifier').notifyCloudSync();
      res.json(updated);
    } catch (error) { next(error); }
  },
);

visitRouter.delete(
  "/:id/tests/:visitTestId",
  async (req, res, next) => {
    try {
      const legacyRole = [ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.RECEPTIONIST].includes(req.user.role);
      const legacyAccess = legacyRole && (hasPermission(req.user, PERMISSIONS.MANAGE_PATIENTS) || !hasPermission(req.user, PERMISSIONS.EDIT_PATIENT_ENTRIES));
      if (!legacyAccess && !hasPermission(req.user, PERMISSIONS.EDIT_PATIENT_ENTRIES)) return res.status(403).json({ message: 'Permission denied to edit patient entries' });
      const removed = await transaction(async () => {
      const visit = await get("SELECT * FROM visits WHERE id = ?", [req.params.id]);
      if (!visit) throw httpError('Visit not found', 404);

      const visitTest = await get(
        "SELECT * FROM visit_tests WHERE id = ? AND visit_id = ?",
        [req.params.visitTestId, req.params.id]
      );
      if (!visitTest) throw httpError('Test not found on this visit', 404);

      const remaining = await get(
        "SELECT COUNT(*) AS count FROM visit_tests WHERE visit_id = ? AND id != ?",
        [req.params.id, req.params.visitTestId]
      );
      if (!remaining.count) {
        throw httpError('Cannot remove the last test from a visit', 400);
      }

      if (!legacyAccess) {
        const saved = await get('SELECT 1 AS found FROM results WHERE visit_test_id = ? LIMIT 1', [visitTest.id]);
        if (saved) throw httpError('This test has saved results. Ask an administrator to review it before removal.', 409);
        const remainingSum = await get('SELECT COALESCE(SUM(COALESCE(vt.custom_test_price, t.price)), 0) AS subtotal FROM visit_tests vt LEFT JOIN tests t ON t.id = vt.test_id WHERE vt.visit_id = ? AND vt.id != ?', [visit.id, visitTest.id]);
        const remainingTotal = Math.max(0, Number(remainingSum.subtotal || 0) + Number(visit.collection_fee || 0) - Number(visit.discount || 0));
        if (Number(visit.amount_paid || 0) > remainingTotal + 0.005) throw httpError('Removing this test would make the bill overpaid. Ask billing staff to review it.', 409);
      }

      await run("DELETE FROM visit_tests WHERE id = ?", [req.params.visitTestId]);

      // Recalculate billing
      const sum = await get(
        `SELECT COALESCE(SUM(COALESCE(vt.custom_test_price, t.price)), 0) AS subtotal
         FROM visit_tests vt LEFT JOIN tests t ON t.id = vt.test_id
         WHERE vt.visit_id = ?`,
        [req.params.id]
      );
      const newSubtotal = billAmount(sum.subtotal);
      const newTotal = Math.max(0, billAmount(newSubtotal + Number(visit.collection_fee || 0) - Number(visit.discount || 0)));
      // Cap amount_paid at new total — overpayment is returned as cash by receptionist
      const newPaid = Math.min(Number(visit.amount_paid || 0), newTotal);
      const newDue = Math.max(0, billAmount(newTotal - newPaid));
      const paymentStatus = newDue === 0 ? "paid" : newPaid > 0 ? "partial" : "due";

      await run(
        `UPDATE visits SET subtotal = ?, total = ?, amount_paid = ?, amount_due = ?, payment_status = ? WHERE id = ?`,
        [newSubtotal, newTotal, newPaid, newDue, paymentStatus, req.params.id]
      );

      await logAction({
        userId: req.user.id,
        action: "visit_test_removed",
        entityType: "visit",
        entityId: req.params.id,
        meta: { visitTestId: req.params.visitTestId, newTotal },
      });

      const updatedVisit = await get("SELECT * FROM visits WHERE id = ?", [req.params.id]);
      const remainingTests = await all(
        `SELECT vt.id AS visit_test_id, vt.status, t.id AS test_id, COALESCE(vt.custom_test_name, t.name) AS name, t.code, COALESCE(vt.custom_test_price, t.price) AS price
         FROM visit_tests vt LEFT JOIN tests t ON t.id = vt.test_id
         WHERE vt.visit_id = ? ORDER BY vt.id ASC`,
        [req.params.id]
      );

      return { visit: updatedVisit, tests: remainingTests };
      });
      require('../services/cloudSyncNotifier').notifyCloudSync();
      res.json(removed);
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.get(
  "/:id/bill-share",
  allowRoles(ROLES.ADMIN, ROLES.MANAGER, ROLES.RECEPTIONIST, ROLES.NA, ...TECHNICIAN_ROLES),
  allowPermissions(PERMISSIONS.MANAGE_BILLING),
  async (req, res, next) => {
    try {
      const bill = await getBillBundle(req.params.id);
      if (!bill) {
        return res.status(404).json({ message: "Bill not found" });
      }

      const businessSettings = await getBusinessSettings();
      res.json({
        billNo: bill.visit.bill_no,
        patientName: bill.patient.name,
        patientPhone: bill.patient.phone || "",
        billUrl: getPatientPortalBillUrl(req, bill.visit.patient_portal_token, businessSettings.patientPortalBaseUrl),
      });
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.patch(
  "/:id/report-contact",
  allowRoles(ROLES.ADMIN, ROLES.RECEPTIONIST, ...TECHNICIAN_ROLES),
  allowPermissions(PERMISSIONS.SHARE_WHATSAPP_PDF),
  async (req, res, next) => {
    try {
      const visitId = Number(req.params.id);
      const phone = String(req.body?.phone || "").trim();
      const phoneDigits = phone.replace(/\D/g, "");

      if (!Number.isInteger(visitId) || visitId <= 0) {
        return res.status(400).json({ message: "Invalid report visit" });
      }

      if (phoneDigits.length < 7 || phoneDigits.length > 15) {
        return res.status(400).json({ message: "Enter a valid patient WhatsApp number" });
      }

      const visit = await get(
        `SELECT v.id, v.bill_no, v.patient_id, v.patient_portal_token, v.amount_due, v.payment_status, p.name AS patient_name
         FROM visits v
         JOIN patients p ON p.id = v.patient_id
         WHERE v.id = ?`,
        [visitId]
      );
      if (!visit) {
        return res.status(404).json({ message: "Report visit not found" });
      }
      requireReportPayment(visit);

      const storedPhone = phone.startsWith("+") ? `+${phoneDigits}` : phoneDigits;
      const portalToken = visit.patient_portal_token || createPatientPortalToken();
      if (!visit.patient_portal_token) {
        await run("UPDATE visits SET patient_portal_token = ? WHERE id = ?", [portalToken, visit.id]);
      }
      await run("UPDATE patients SET phone = ? WHERE id = ?", [storedPhone, visit.patient_id]);
      await logAction({
        userId: req.user.id,
        action: "patient_phone_updated_for_report_share",
        entityType: "patient",
        entityId: visit.patient_id,
        details: `Updated the patient phone number while sharing report ${visit.bill_no}`,
      });

      const syncService = require('../services/cloudSyncRuntime').getCloudSyncService();
      if (syncService?.flush) {
        try {
          await Promise.race([
            syncService.flush(),
            new Promise(resolve => setTimeout(resolve, 8000)),
          ]);
        } catch (_error) { /* Keep sharing available if offline. */ }
      }
      const businessSettings = await getBusinessSettings();
      res.json({
        patientId: visit.patient_id,
        patientName: visit.patient_name,
        patientPhone: storedPhone,
        billNo: visit.bill_no,
        reportUrl: getPatientPortalReportUrl(req, portalToken, businessSettings.patientPortalBaseUrl),
      });
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.get(
  "/:id/report-share-status",
  allowRoles(ROLES.ADMIN, ROLES.RECEPTIONIST, ...TECHNICIAN_ROLES),
  allowPermissions(PERMISSIONS.SHARE_WHATSAPP_PDF),
  async (req, res, next) => {
    try {
      const visit = await get("SELECT amount_due, payment_status FROM visits WHERE id = ?", [req.params.id]);
      if (!visit) return res.status(404).json({ message: "Report visit not found" });
      requireReportPayment(visit);
      res.set("Cache-Control", "no-store");
      return res.json({ allowed: true });
    } catch (error) { next(error); }
  }
);

visitRouter.get("/:id/bill", allowRoles(ROLES.ADMIN, ROLES.MANAGER, ROLES.RECEPTIONIST, ROLES.NA, ...TECHNICIAN_ROLES), async (req, res, next) => {
  try {
    if (!hasPermission(req.user, PERMISSIONS.MANAGE_BILLING)) {
      return res.status(403).json({ message: "Permission denied" });
    }

    const bill = await getBillBundle(req.params.id);
    if (!bill) {
      return res.status(404).json({ message: "Bill not found" });
    }

    if (req.query.format === "html") {
      res.type("html");
      const businessSettings = await getBusinessSettings({ includeBusinessLogo: true });
      return res.send(buildBillHtml({
        ...bill,
        businessSettings,
        patientPortalUrl: getPatientPortalBillUrl(req, bill.visit.patient_portal_token, businessSettings.patientPortalBaseUrl),
      }));
    }

    res.json(bill);
  } catch (error) {
    next(error);
  }
});

visitRouter.get(
  "/:id/report",
  allowRoles(ROLES.ADMIN, ROLES.RECEPTIONIST, ...TECHNICIAN_ROLES),
  (req, res, next) => {
    const printMode = req.query.print === "1";
    const pdfMode = req.query.pdf === "1";
    const whatsappPdfMode = req.query.whatsapp === "1";
    const canViewReports = hasPermission(req.user, PERMISSIONS.VIEW_REPORTS);
    // PDF permissions include access to the report itself. This keeps View Report
    // read-only while allowing the two optional actions to be granted separately.
    const canDownloadReportPdf = hasPermission(req.user, PERMISSIONS.DOWNLOAD_REPORTS);
    const canShareWhatsAppPdf = hasPermission(req.user, PERMISSIONS.SHARE_WHATSAPP_PDF);
    const canAccessReport = canViewReports || canDownloadReportPdf || canShareWhatsAppPdf;
    const allowed = printMode
      ? hasPermission(req.user, PERMISSIONS.PRINT_REPORTS)
      : whatsappPdfMode
        ? canShareWhatsAppPdf
        : pdfMode
          ? canDownloadReportPdf
          : canAccessReport;

    if (!allowed) {
      return res.status(403).json({ message: "Permission denied for this action" });
    }
    return next();
  },
  async (req, res, next) => {
    try {
      const selectedIds = parseReportSelection(req.query.visitTestIds);
      const report = await getReportBundle(req.params.id, null, selectedIds);
      if (!report) {
        return res.status(404).json({ message: "Report not found" });
      }
      if (req.query.whatsapp === "1") requireReportPayment(report.visit);

      if (req.query.format === "html") {
        if (req.query.download) {
          res.setHeader("Content-Disposition", `attachment; filename="${report.report.report_no}.html"`);
        }
        res.type("html");
        const businessSettings = await getBusinessSettings({
          includeLetterhead: true,
          includeBusinessLogo: true,
          includeReportDoctorSignature: true,
        });
        const includeLetterhead = req.query.letterhead === "0"
          ? false
          : req.query.letterhead === "1"
            ? true
            : businessSettings.defaultReportIncludesLetterhead;
        const printMode = req.query.print === "1";
        const pdfMode = req.query.pdf === "1";
        const canDownloadReportPdf = hasPermission(req.user, PERMISSIONS.DOWNLOAD_REPORTS);
        // The WhatsApp link opens the full portal visit. Never offer it for a partial preview.
        const canShareWhatsAppPdf = !selectedIds && hasPermission(req.user, PERMISSIONS.SHARE_WHATSAPP_PDF);
        const reportTests = report.tests.map((test) => ({
          ...test,
          digital_report_url: getPatientPortalReportUrl(
            req,
            report.visit.patient_portal_token,
            businessSettings.patientPortalBaseUrl,
            test
          ),
        }));
        return res.send(buildReportHtml({
          ...report,
          tests: reportTests,
          businessName: businessSettings.businessName,
          facilityType: businessSettings.facilityType,
          address: businessSettings.address,
          phone: businessSettings.phone,
          email: businessSettings.email,
          registrationNo: businessSettings.registrationNo,
          digitalReportUrl: getPatientPortalReportUrl(req, report.visit.patient_portal_token, businessSettings.patientPortalBaseUrl),
          letterheadDataUrl: includeLetterhead ? businessSettings.letterheadDataUrl : null,
          businessLogoDataUrl: includeLetterhead && businessSettings.letterheadDataUrl
            ? null
            : businessSettings.businessLogoDataUrl,
          reportHeaderSpaceMm: businessSettings.reportHeaderSpaceMm,
          reportFooterSpaceMm: businessSettings.reportFooterSpaceMm,
          reportDoctorName: businessSettings.reportDoctorName,
          reportDoctorCategory: businessSettings.reportDoctorCategory,
          reportDoctorQualification: businessSettings.reportDoctorQualification,
          reportDoctorRegistrationNo: businessSettings.reportDoctorRegistrationNo,
          reportDoctorSignatureDataUrl: businessSettings.reportDoctorSignatureDataUrl,
          additionalReportDoctors: businessSettings.additionalReportDoctors,
          showPrintControls: false,
          readOnlyView: !printMode && !pdfMode,
          showReportActions: !printMode && req.query.actions !== "0" && (canDownloadReportPdf || canShareWhatsAppPdf),
          reportActionVisitId: req.params.id,
          reportActionVisitTestIds: selectedIds ? [...selectedIds].join(",") : "",
          reportActionPatientPhone: report.patient.phone,
          canDownloadReportPdf,
          canShareWhatsAppPdf,
          reportSharePaymentPending: !reportPaymentComplete(report.visit),
        }));
      }

      res.json(report);
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.patch(
  "/:id/payment",
  allowPermissions(PERMISSIONS.COLLECT_DUE_PAYMENTS),
  async (req, res, next) => {
    try {
      const amount = Number(req.body.amountPaid);
      const discount = Number(req.body.discount ?? 0);
      const paymentMode = req.body.paymentMode || "cash";

      if (!Number.isFinite(amount) || amount < 0 || !Number.isFinite(discount) || discount < 0
        || (amount === 0 && discount === 0)
        || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001
        || Math.abs(discount * 100 - Math.round(discount * 100)) > 0.000001) {
        return res.status(400).json({ message: "Enter a valid payment or discount amount (up to two decimal places)" });
      }

      if (!PAYMENT_MODES.includes(paymentMode)) {
        return res.status(400).json({ message: "Invalid payment mode" });
      }

      const visit = await transaction(async () => {
        const current = await get("SELECT * FROM visits WHERE id = ?", [req.params.id]);
        if (!current) {
          throw httpError("Visit not found", 404);
        }

        const currentDueCents = Math.round(Number(current.amount_due || 0) * 100);
        const amountCents = Math.round(amount * 100);
        const discountCents = Math.round(discount * 100);
        if (currentDueCents <= 0) {
          throw httpError("No due amount is pending for this bill", 400);
        }

        if (amountCents + discountCents > currentDueCents) {
          throw httpError("Payment and discount exceed the outstanding amount", 400);
        }

        const collected = amountCents / 100;
        const appliedDiscount = discountCents / 100;
        const newPaid = (Math.round(Number(current.amount_paid || 0) * 100) + amountCents) / 100;
        const newDiscount = (Math.round(Number(current.discount || 0) * 100) + discountCents) / 100;
        const newTotal = (Math.round(Number(current.total || 0) * 100) - discountCents) / 100;
        const newDue = (currentDueCents - amountCents - discountCents) / 100;
        const paymentStatus = newDue === 0 ? "paid" : newPaid > 0 ? "partial" : "due";

        await run(
          `UPDATE visits
           SET discount = ?, total = ?, amount_paid = ?, amount_due = ?, payment_mode = ?, payment_status = ?
           WHERE id = ?`,
          [newDiscount, newTotal, newPaid, newDue, amountCents > 0 ? paymentMode : current.payment_mode, paymentStatus, req.params.id]
        );

        await logAction({
          userId: req.user.id,
          action: amountCents > 0 ? "payment_collected" : "due_discount_applied",
          entityType: "visit",
          entityId: req.params.id,
          meta: { amount: collected, discount: appliedDiscount, mode: amountCents > 0 ? paymentMode : null, newDue },
        });

        return get("SELECT * FROM visits WHERE id = ?", [req.params.id]);
      });

      res.json({ visit });
    } catch (error) {
      next(error);
    }
  }
);

visitRouter.get("/:id", async (req, res, next) => {
  try {
    const data = await getVisitDetails(req.params.id, req.user);
    if (!data) {
      return res.status(404).json({ message: "Visit not found" });
    }

    if (TECHNICIAN_ROLES.includes(req.user.role)) {
      if (!data.tests.length) {
        return res.status(403).json({ message: "Permission denied" });
      }
    }

    res.json(data);
  } catch (error) {
    next(error);
  }
});

visitRouter.post(
  "/",
  allowRoles(ROLES.ADMIN, ROLES.RECEPTIONIST, ...TECHNICIAN_ROLES),
  // Patient registration includes creating the initial visit.  Billing access is
  // deliberately separate so a registration-only technician cannot open the
  // wider billing workspace or print other patients' bills.
  allowPermissions(PERMISSIONS.MANAGE_PATIENTS),
  requireRegistrationTimeAccess,
  async (req, res, next) => {
  try {
    const {
      patient,
      doctorId,
      testIds = [],
      discount = 0,
      amountPaid = 0,
      paymentMode = "cash",
      associateId,
      associateName,
      sampleSource = "lab",
      registrationTime,
    } = req.body;

    if (!PAYMENT_MODES.includes(paymentMode)) {
      return res.status(400).json({ message: "Invalid payment mode" });
    }

    const age = PatientAge.parse(patient?.age);
    if (age === undefined) return res.status(400).json({ message: "Enter a valid patient age" });
    const collectionFee = parseCollectionFee(req.body.collectionFee);
    const requestedTestConfigs = Array.isArray(req.body.tests) ? req.body.tests : (testIds || []).map(id => ({ id }));

    let associateRecord = null;
    if (sampleSource === "associate") {
      if (!associateId) {
        return res.status(400).json({ message: "Select an associate or collector" });
      }
      associateRecord = await get("SELECT * FROM associates WHERE id = ? AND active = 1", [associateId]);
      if (!associateRecord) {
        return res.status(400).json({ message: "Associate not found" });
      }
    }

    const visit = await transaction(async () => {
    const { tests, createdTests } = await resolveRegistrationTests(requestedTestConfigs);
    if (!tests.length) throw httpError("Select at least one test", 400);
    const patientId = await createPatientIfNeeded({ ...patient, age }, registrationTime);
    const subtotal = billAmount(tests.reduce((sum, test) => sum + test.price, 0));
    const total = Math.max(0, billAmount(subtotal + collectionFee - Number(discount || 0)));
    const due = Math.max(0, billAmount(total - Number(amountPaid || 0)));
    const paymentStatus = due === 0 ? "paid" : amountPaid > 0 ? "partial" : "due";
    const created = await run(
      `
      INSERT INTO visits (
        bill_no, patient_id, doctor_id, subtotal, collection_fee, discount, total, amount_paid,
        amount_due, payment_mode, payment_status, associate_id, associate_label, sample_source,
        status, created_by, created_at, patient_portal_token
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)
      `,
      [
        await nextDailySequenceId("BILL", "visits", "bill_no"),
        patientId,
        doctorId || null,
        subtotal,
        collectionFee,
        discount || 0,
        total,
        amountPaid || 0,
        due,
        paymentMode,
        paymentStatus,
        associateRecord?.id || null,
        associateRecord ? `${associateRecord.name} (${associateRecord.associate_code})` : (associateName || "Direct at lab"),
        sampleSource,
        VISIT_STATUS.REGISTERED,
        req.user.id,
        registrationTime ? new Date(registrationTime).toISOString() : new Date().toISOString(),
        createPatientPortalToken({ cloud: true }),
      ]
    );

    await insertRegistrationTests(created.id, tests, req.user.id);

    await logAction({
      userId: req.user.id,
      action: "visit_create",
      entityType: "visit",
      entityId: created.id,
      meta: {
        patient: patient.name,
        tests: tests.map((test) => test.name),
        newlyAddedCatalogueTests: createdTests.map((test) => test.name),
        collectionFee,
        sampleSource,
        associate: associateRecord?.name || "Direct at lab",
        enteredRegistrationTime: registrationTime ? new Date(registrationTime).toISOString() : null,
      },
    });

      return getVisitDetails(created.id);
    });

    require('../services/cloudSyncNotifier').notifyCloudSync();
    res.status(201).json(visit);
  } catch (error) {
    next(error);
  }
});

visitRouter.get(
  "/urine-result-suggestions/:testId",
  allowPermissions(PERMISSIONS.ENTER_BLOOD_RESULTS),
  async (req, res, next) => {
    try {
      const testId = Number(req.params.testId);
      if (!Number.isInteger(testId) || testId <= 0) return res.status(400).json({ message: "A valid catalogue test is required" });
      const test = await get('SELECT name FROM tests WHERE id = ?', [testId]);
      const routine = routineProfile(test);
      if (routine === stoolObt) return res.json({ suggestions: {} });
      if (!test || (!routine && !urineCulture.matchesCombined(test) && !['urinereroutineexamination', 'urinere', 'urineroutineexamination', 'routineurineexamination', 'urinalysis'].includes(normalizeParameterName(test.name)))) {
        return res.status(404).json({ message: 'Routine examination not found' });
      }
      const rows = await all(`SELECT r.parameter_name, r.value, MAX(r.id) AS latest_id FROM results r
        JOIN visit_tests vt ON vt.id = r.visit_test_id
        WHERE vt.test_id = ? AND r.value IS NOT NULL AND length(trim(r.value)) BETWEEN 1 AND 200
        GROUP BY r.parameter_name, trim(r.value) COLLATE NOCASE
        ORDER BY latest_id DESC LIMIT 4000`, [testId]);
      const suggestions = Object.create(null);
      for (const row of rows) {
        const key = normalizeParameterName(row.parameter_name);
        // Do not offer another visit's dates, collection details or narrative notes.
        if (routine?.groups && /date|time|collectiondetails|comments?|followup|recommendation|interpretation|remarks/.test(key)) continue;
        const value = String(row.value).trim();
        if (!key || !value) continue;
        const list = suggestions[key] || (suggestions[key] = []);
        if (list.length < 50 && !list.some(item => item.toLocaleLowerCase() === value.toLocaleLowerCase())) list.push(value);
      }
      res.json({ suggestions });
    } catch (error) { next(error); }
  },
);

visitRouter.get(
  "/test-addition-suggestions/:testId",
  allowPermissions(PERMISSIONS.ENTER_BLOOD_RESULTS),
  async (req, res, next) => {
    try {
      const testId = Number(req.params.testId);
      if (!Number.isInteger(testId) || testId <= 0) {
        return res.status(400).json({ message: "A valid catalogue test is required" });
      }

      const templates = await all(
        `SELECT content_type, content
         FROM report_addition_templates
         WHERE test_id = ?
         ORDER BY usage_count DESC, updated_at DESC, id DESC
         LIMIT 60`,
        [testId],
      );
      const textSuggestions = [];
      const rowSuggestions = [];
      for (const template of templates) {
        if (template.content_type === "text" && String(template.content || "").trim()) {
          textSuggestions.push(template.content);
          continue;
        }
        if (template.content_type !== "row") continue;
        try {
          const row = normalizeReusableAdditionRow(JSON.parse(template.content));
          if (Object.values(row).some(Boolean)) rowSuggestions.push(row);
        } catch {
          // Ignore a malformed legacy template instead of blocking result entry.
        }
      }

      res.json({ textSuggestions, rowSuggestions });
    } catch (error) {
      next(error);
    }
  },
);

visitRouter.post(
  "/:id/results",
  allowPermissions(PERMISSIONS.ENTER_BLOOD_RESULTS),
  async (req, res, next) => {
  try {
    const { visitTestId, parameters = [], additionalReportRows } = req.body;
    const dateChanges = reportDateChanges(req.body);
    const ordered = req.body.additionalReportBlocks === undefined ? null : normalizeAdditionBlocks(req.body.additionalReportBlocks);
    if (ordered?.error) return res.status(400).json({ message: ordered.error });
    const additionalReportText = ordered?.text ?? req.body.additionalReportText;
    const hasAdditionalReportText = !!ordered || Object.prototype.hasOwnProperty.call(req.body, "additionalReportText");
    const hasAdditionalReportRows = !!ordered || Object.prototype.hasOwnProperty.call(req.body, "additionalReportRows");
    if (hasAdditionalReportText && (typeof additionalReportText !== "string" || additionalReportText.length > 20000)) {
      return res.status(400).json({ message: "Additional report text must be text of at most 20,000 characters" });
    }
    const normalizedAdditionalReportRows = ordered?.rows ?? (hasAdditionalReportRows ? normalizeAdditionRows(additionalReportRows) : []);
    if (normalizedAdditionalReportRows.error) return res.status(400).json({ message: normalizedAdditionalReportRows.error });
    const differential = req.body.differentialAddition;
    let differentialJson = null;
    if (differential?.blocks !== undefined) {
      const normalized = normalizeAdditionBlocks(differential.blocks);
      if (normalized.error) return res.status(400).json({ message: normalized.error });
      differentialJson = JSON.stringify(normalized);
    } else if (differential !== undefined) {
      if (typeof differential?.text !== 'string' || differential.text.length > 20000) {
        return res.status(400).json({ message: 'Invalid Differential Count text' });
      }
      const rows = normalizeAdditionRows(differential.rows);
      if (rows.error) return res.status(400).json({ message: rows.error });
      differentialJson = JSON.stringify({ text: differential.text, rows });
    }
    const visitTest = await get(
      `SELECT vt.*, COALESCE(vt.custom_test_name, t.name) AS name, t.category, t.code, t.sample_type, t.report_body, COALESCE(vt.custom_test_price, t.price) AS price, vt.external_lab_name
      FROM visit_tests vt
      LEFT JOIN tests t ON t.id = vt.test_id
      WHERE vt.id = ? AND vt.visit_id = ?
      `,
      [visitTestId, req.params.id]
    );

    if (!visitTest) {
      return res.status(404).json({ message: "Assigned test not found" });
    }
    if (isBillingOnlyTest(visitTest)) return res.status(400).json({ message: BILLING_ONLY_MESSAGE });
    if (!isPathologyTest(visitTest.custom_test_name || visitTest.name, visitTest.category)) {
      return res.status(400).json({ message: "Results can only be entered here for pathology tests" });
    }

    if (differentialJson && require('../config/cbc').getCbcVariant(visitTest.name) !== 'standard') {
      return res.status(400).json({ message: 'Differential Count additions require a CBC report.' });
    }
    const catalogParameters = visitTest.test_id
      ? await all(
        `SELECT parameter_name, unit, normal_range, reference_value_customized, entry_mode, calculation_formula, calculation_precision, bold_lower_limit, bold_upper_limit
         FROM test_parameters
         WHERE test_id = ?
         ORDER BY display_order ASC, id ASC`,
        [visitTest.test_id]
      )
      : [];
    // A client that has not updated yet does not send the inclusion field.
    // Keep the saved choice when that client edits a result.
    const combined = urineCulture.matchesCombined(visitTest) && !visitTest.is_outside;
    const standardBody = !visitTest.is_outside && !String(visitTest.report_body || '').trim();
    const simpleObt = standardBody && stoolObt.matches(visitTest);
    const simplePregnancy = standardBody && urinePregnancy.isUrinePregnancyTest(visitTest);
    const singleResult = simpleObt || simplePregnancy;
    const priorResults = await all(`SELECT parameter_name, include_in_report, value_bold${singleResult ? ', value' : ''}${combined ? ', unit, normal_range, reference_value_customized' : ''} FROM results WHERE visit_test_id = ?`, [visitTestId]);
    const priorInclusion = new Map(priorResults.map(row => [normalizeParameterName(row.parameter_name), row]));
    let submittedParameters = parameters.map(parameter => {
      const saved = priorInclusion.get(normalizeParameterName(parameter.parameter_name));
      if (!saved) return parameter;
      return {
        ...parameter,
        include_in_report: Object.prototype.hasOwnProperty.call(parameter, 'include_in_report') ? parameter.include_in_report : saved.include_in_report,
        value_bold: Object.prototype.hasOwnProperty.call(parameter, 'value_bold') ? parameter.value_bold : saved.value_bold,
      };
    });
    // A format belongs to the billed specimen. Keep unmarked legacy reports
    // on their catalogue schema until the technician explicitly switches.
    const culture = urineCulture.forTest(visitTest);
    const cultureFormat = culture?.formatOf(submittedParameters);
    const markers = [...submittedParameters, ...priorResults].filter(urineCulture.isMarker);
    if (markers.some(p => !cultureFormat || p.parameter_name !== culture.marker)) {
      return res.status(400).json({ message: "Reopen the culture report and choose a valid format before saving." });
    }
    if (combined && !priorResults.length && !cultureFormat) {
      return res.status(400).json({ message: "Choose Growth or No growth for the combined Urine RE/CS report." });
    }
    const widalSlide = widal.standard(visitTest);
    const widalGrid = widalSlide && widal.hasGrid(submittedParameters);
    if (widalSlide && priorResults.length && widal.hasGrid(priorResults) !== widalGrid) {
      return res.status(400).json({ message: 'Reopen this Widal result before editing. Its saved format is different.' });
    }
    if (widalGrid) {
      const parsed = widal.parseGrid(submittedParameters, priorResults);
      if (parsed.error) return res.status(400).json({ message: parsed.error });
      submittedParameters = parsed.parameters;
    }
    const schema = widalGrid ? widal.fields
      : simpleObt ? routineRows(stoolObt, catalogParameters)
      : simplePregnancy ? urinePregnancy.entryRows(visitTest, catalogParameters)
      : cultureFormat ? culture.schema(cultureFormat, submittedParameters)
      : catalogParameters;
    if (combined && cultureFormat) {
      schema.unshift(...await getCombinedRoutineParameters(priorResults));
    }
    let previousResult;
    if (singleResult) {
      const label = simpleObt ? 'Stool OBT' : 'Urine Pregnancy Test';
      const findResult = rows => simpleObt ? stoolObt.result(rows) : urinePregnancy.findResult(rows);
      previousResult = findResult(priorResults);
      const result = findResult(submittedParameters);
      if (!result) return res.status(400).json({ message: `Reopen ${label} to enter its result.` });
      const value = String(result.value ?? '').trim();
      const choice = schema[0].entryOptions.find(option => option.toLowerCase() === value.toLowerCase());
      if (value && !choice && value !== previousResult?.value) {
        return res.status(400).json({ message: `Choose Negative or Positive for ${label}.` });
      }
      submittedParameters = [{ ...result, parameter_name: schema[0].parameter_name, value: choice || value }];
    }
    const resolvedParameters = applyCalculatedParameters(schema, submittedParameters);
    if (cultureFormat) {
      const required = cultureFormat === "Growth" ? "Organism Isolated" : "Impression";
      const finding = resolvedParameters.find(p => p.parameter_name === required);
      if (!finding?.value || !finding.include_in_report) {
        return res.status(400).json({ message: `Enter and include ${required} for the ${culture.label} report.` });
      }
    }
    const limitByName = new Map((combined && cultureFormat ? schema : catalogParameters).map(p => [normalizeParameterName(p.parameter_name), p]));
    for (const parameter of resolvedParameters) {
      const limits = limitByName.get(normalizeParameterName(parameter.parameter_name));
      parameter.auto_bold = limits && isOutsideBoldLimits(parameter.value, limits.bold_lower_limit, limits.bold_upper_limit) ? 1 : 0;
      const raw = String(parameter.value ?? '').trim();
      const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) && Number.isFinite(Number(raw));
      parameter.range_direction = numeric
        ? (limits?.bold_lower_limit != null && Number(raw) < limits.bold_lower_limit ? 'low' : limits?.bold_upper_limit != null && Number(raw) > limits.bold_upper_limit ? 'high' : 'normal')
        : null;
    }

    // Check the current report under the write lock, including saves from stale tabs.
    let report;
    const saved = await transaction(async () => {
    report = await get("SELECT id, finalized FROM reports WHERE visit_id = ?", [req.params.id]);
    if (report?.finalized && !hasAccessControl(req.user, ACCESS_CONTROLS.MULTIPLE_REPORT_EDIT)) return false;
    if (Object.keys(dateChanges).length) {
      const visit = await get('SELECT draft_report_dates FROM visits WHERE id = ?', [req.params.id]);
      await run('UPDATE visits SET draft_report_dates = ? WHERE id = ?',
        [JSON.stringify({ ...draftReportDates(visit), ...dateChanges }), req.params.id]);
    }
    if (singleResult) {
      // Replacing the single result must not erase notes saved by an older app.
      await run('DELETE FROM results WHERE visit_test_id = ? AND parameter_name IN (?, ?)',
        [visitTestId, schema[0].parameter_name, previousResult?.parameter_name ?? null]);
    } else {
      await run("DELETE FROM results WHERE visit_test_id = ?", [visitTestId]);
    }

    for (const parameter of resolvedParameters) {
      await run(
        `
        INSERT INTO results (
          visit_test_id, parameter_name, value, unit, normal_range, reference_value_customized, entry_mode, include_in_report, value_bold, auto_bold, range_direction, entered_by, entered_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `,
        [
          visitTestId,
          parameter.parameter_name,
          parameter.value,
          parameter.unit,
          parameter.normal_range,
          parameter.reference_value_customized ? 1 : 0,
          parameter.entry_mode,
          parameter.include_in_report,
          parameter.value_bold || 0,
          parameter.auto_bold,
          parameter.range_direction,
          req.user.id,
        ]
      );
    }

    const assignmentClaimUserId = TECHNICIAN_ROLES.includes(req.user.role) ? req.user.id : null;
    await run(
      `UPDATE visit_tests
       SET status = 'completed',
           result_entered_at = CURRENT_TIMESTAMP,
           assigned_to = COALESCE(assigned_to, ?),
           cbc_differential_json = COALESCE(?, cbc_differential_json),
           additional_report_text = CASE WHEN ? THEN ? ELSE additional_report_text END,
           additional_report_rows_json = CASE WHEN ? THEN ? ELSE additional_report_rows_json END,
           additional_report_blocks_json = CASE WHEN ? THEN ? ELSE additional_report_blocks_json END
       WHERE id = ?`,
      [
        assignmentClaimUserId,
        differentialJson,
        hasAdditionalReportText ? 1 : 0,
        hasAdditionalReportText ? additionalReportText : "",
        hasAdditionalReportRows ? 1 : 0,
        hasAdditionalReportRows ? JSON.stringify(normalizedAdditionalReportRows) : "[]",
        hasAdditionalReportText || hasAdditionalReportRows ? 1 : 0,
        ordered?.blocks.length ? JSON.stringify(ordered.blocks) : null,
        visitTestId,
      ]
    );
    if (differentialJson) {
      const addition = JSON.parse(differentialJson);
      await rememberReportAdditionTemplates(visitTest.test_id, addition.text, addition.rows, addition.blocks);
    }
    await rememberReportAdditionTemplates(
      visitTest.test_id,
      hasAdditionalReportText ? additionalReportText : "",
      hasAdditionalReportRows ? normalizedAdditionalReportRows : [],
      ordered?.blocks,
    );
    return true;
    });
    if (!saved) return res.status(403).json({ message: "Editing a finalized report requires multiple report editing permission." });

    if (report?.finalized) {
      const reportAction = await getReportUserAction(report.id, req.user.id);
      await run(
        `UPDATE report_user_actions
         SET edit_count = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [Number(reportAction.edit_count || 0) + 1, reportAction.id]
      );
    }

    await run(
      `UPDATE visits
       SET status = ?
       WHERE id = ?`,
      [VISIT_STATUS.IN_PROGRESS, req.params.id]
    );

    await logAction({
      userId: req.user.id,
      action: "result_entered",
      entityType: "visit_test",
      entityId: visitTestId,
      meta: { parameterCount: parameters.length, ...dateChanges },
    });

    require('../services/cloudSyncNotifier').notifyCloudSync();
    res.json({ ok: true, parameters: resolvedParameters });
  } catch (error) {
    next(error);
  }
});

visitRouter.post(
  "/:id/finalize-report",
  allowPermissions(PERMISSIONS.ENTER_BLOOD_RESULTS, PERMISSIONS.FINALIZE_REPORTS),
  async (req, res, next) => {
  try {
    const visit = await get("SELECT * FROM visits WHERE id = ?", [req.params.id]);
    if (!visit) return res.status(404).json({ message: "Visit not found" });

    const visitTests = await all(
      `SELECT vt.*, t.name, t.category 
       FROM visit_tests vt 
       LEFT JOIN tests t ON vt.test_id = t.id 
       WHERE vt.visit_id = ?`,
      [req.params.id]
    );

    if (!visitTests.length) {
      return res.status(400).json({ message: "No tests on this visit" });
    }

    const pathTests = visitTests.filter(vt => isPathologyTest(vt.custom_test_name || vt.name, vt.category));

    if (!pathTests.length) {
      return res.status(400).json({ message: "No pathology tests to finalize on this visit" });
    }

    const hasReferringDoctorInput = Object.prototype.hasOwnProperty.call(req.body || {}, "referringDoctorName");
    const dateChanges = reportDateChanges(req.body);
    let resolvedReferringDoctor = null;
    let referringDoctorCreated = false;
    let linkedDoctorId = visit.doctor_id || null;

    const finalized = await transaction(async () => {
      const existingReport = await get("SELECT id, finalized FROM reports WHERE visit_id = ?", [req.params.id]);
      if (existingReport?.finalized && !hasAccessControl(req.user, ACCESS_CONTROLS.MULTIPLE_REPORT_EDIT)) return false;
      const currentVisit = await get("SELECT * FROM visits WHERE id = ?", [req.params.id]);
      const { receivedAt, reportedAt } = { ...draftReportDates(currentVisit), ...dateChanges };
      const hasReceivedAt = receivedAt !== undefined;
      const hasReportedAt = reportedAt !== undefined;
      if (hasReferringDoctorInput) {
        resolvedReferringDoctor = await resolveReportReferringDoctor(req.body.referringDoctorName);
        if (resolvedReferringDoctor.provided) {
          linkedDoctorId = resolvedReferringDoctor.doctor?.id || null;
          referringDoctorCreated = resolvedReferringDoctor.created;
        }
      }

      if (existingReport) {
        await run(
          `UPDATE reports SET finalized = 1, finalized_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [existingReport.id]
        );
      } else {
        await run(
          `INSERT INTO reports (visit_id, report_no, generated_by, finalized, finalized_at)
           VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)`,
          [
            req.params.id,
            await nextDailySequenceId("RPT", "reports", "report_no"),
            req.user.id,
          ]
        );
      }

      if (hasReceivedAt || hasReportedAt) {
        await run(`UPDATE reports SET display_received_at = CASE WHEN ? THEN ? ELSE display_received_at END,
                   display_reported_at = CASE WHEN ? THEN ? ELSE display_reported_at END WHERE visit_id = ?`,
          [hasReceivedAt ? 1 : 0, receivedAt, hasReportedAt ? 1 : 0, reportedAt, req.params.id]);
      }
      if (currentVisit.draft_report_dates) {
        await run('UPDATE visits SET draft_report_dates = NULL WHERE id = ?', [req.params.id]);
      }

      await run(
        `UPDATE visits SET status = 'reported', doctor_id = ? WHERE id = ?`,
        [linkedDoctorId, req.params.id]
      );

      for (const t of pathTests) {
        if (t.status === 'completed') {
          await run(
            `UPDATE visit_tests SET status = 'reported', finalized_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [t.id]
          );
        }
      }

      await logAction({
        userId: req.user.id,
        action: "report_finalized",
        entityType: "visit",
        entityId: req.params.id,
        meta: {
          referringDoctorId: linkedDoctorId,
          referringDoctorCreated,
          ...(hasReceivedAt ? { receivedAt } : {}),
          ...(hasReportedAt ? { reportedAt } : {}),
        },
      });
      return true;
    });
    if (!finalized) return res.status(403).json({ message: "Editing a finalized report requires multiple report editing permission." });

    if (referringDoctorCreated && resolvedReferringDoctor?.doctor) {
      await logAction({
        userId: req.user.id,
        action: "doctor_create",
        entityType: "doctor",
        entityId: resolvedReferringDoctor.doctor.id,
        meta: { name: resolvedReferringDoctor.doctor.name, autoCreatedFrom: "report_finalization" },
      });
    }

    const savedReport = await get('SELECT * FROM reports WHERE visit_id = ?', [req.params.id]);
    require('../services/cloudSyncNotifier').notifyCloudSync();
    res.json({
      ok: true,
      doctor: resolvedReferringDoctor?.doctor || null,
      doctorCreated: referringDoctorCreated,
      report: savedReport ? { display_received_at: savedReport.display_received_at, display_reported_at: savedReport.display_reported_at, finalized_at: savedReport.finalized_at } : null,
    });
  } catch (error) {
    next(error);
  }
});

visitRouter.post(
  "/:id/print",
  allowRoles(ROLES.ADMIN, ROLES.MANAGER, ROLES.RECEPTIONIST, ...TECHNICIAN_ROLES),
  allowPermissions(PERMISSIONS.PRINT_REPORTS),
  async (req, res, next) => {
  try {
    const report = await get("SELECT * FROM reports WHERE visit_id = ?", [req.params.id]);
    if (!report) return res.status(404).json({ message: "Report not found" });

    const reportAction = await getReportUserAction(report.id, req.user.id);
    if (!req.user.accessControls?.[ACCESS_CONTROLS.MULTIPLE_REPORT_PRINT] && Number(reportAction.print_count || 0) > 0) {
      return res.status(403).json({ message: "Multiple report printing not allowed for this user" });
    }

    await run(
      `UPDATE report_user_actions SET print_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [Number(reportAction.print_count || 0) + 1, reportAction.id]
    );

    await logAction({
      userId: req.user.id,
      action: "report_printed",
      entityType: "visit",
      entityId: req.params.id,
    });

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

visitRouter.post("/:id/bill-print", allowRoles(ROLES.ADMIN, ROLES.MANAGER, ROLES.RECEPTIONIST, ROLES.NA, ...TECHNICIAN_ROLES), async (req, res, next) => {
  try {
    if (!hasPermission(req.user, PERMISSIONS.MANAGE_BILLING)) {
      return res.status(403).json({ message: "Permission denied" });
    }

    const billAction = await getBillUserAction(req.params.id, req.user.id);
    if (!req.user.accessControls?.[ACCESS_CONTROLS.MULTIPLE_BILL_PRINT] && Number(billAction.print_count || 0) > 0) {
      return res.status(403).json({ message: "Multiple bill printing not allowed for this user" });
    }

    await run(
      `UPDATE bill_user_actions SET print_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [Number(billAction.print_count || 0) + 1, billAction.id]
    );

    await logAction({
      userId: req.user.id,
      action: "bill_printed",
      entityType: "visit",
      entityId: req.params.id,
    });

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

module.exports = { visitRouter, getReportBundle, getBillBundle };
