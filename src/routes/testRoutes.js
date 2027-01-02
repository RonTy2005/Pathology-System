const express = require("express");
const { all, get, run, transaction } = require("../db/helpers");
const { allowPermissions } = require("../middleware/auth");
const { logAction } = require("../services/logService");
const { PERMISSIONS } = require("../config/constants");

const testRouter = express.Router();
const { buildReportHtml, orderResultEntryParameters } = require("../utils/reportFormatter");
const { getBusinessSettings } = require("../services/businessSettingsService");
const { getTestReportPreviewUrl } = require("../utils/patientPortal");
const { getBundleComponentTests } = require("../services/testBundleService");
const { getFallbackReportParameters } = require("../services/reportSchemaService");
const { filterUrineRoutineSampleParameters } = require('../utils/urineRoutinePreview');
const { prepareCulturePreviewTests } = require('../services/combinedUrineService');
const { getCellReportPreviewValue } = require("../services/cellReportService");
const typhidot = require('../services/typhidot');
const widal = require('../services/widal');
const { stoolObt, routineProfile, chemicalField } = require('../services/routineExaminations');
const tcDcEsr = require('../services/tcDcEsr');
const { getReportContent } = require("../services/reportContentService");
const { isBillingOnlyTest, BILLING_ONLY_MESSAGE } = require('../../frontend/scripts/reportEligibility');
const { searchCatalogue, hasCatalogueMatch, isSemenSearch, isUrinePregnancySearch, isAnaSearch, isAnfQualitativeTest,
  isSerumTriglycerides, isTriglycerideSearch, isSodiumPotassiumSearch, isSerumSodiumPotassium,
  isBtCtSearch, isBtCtPanel, isTcDcEsrSearch } = require('../../frontend/scripts/catalogueSearch');
const urinePregnancy = require('../services/urinePregnancy');
const { sanitizeRichReportBody } = require("../utils/richReportBody");

function withSampleCloudStatus(html, testId, jobId) {
  const notice = `<style>@media print{#sampleCloudStatus{display:none!important}}#sampleCloudStatus{position:fixed;z-index:10000;top:10px;right:10px;max-width:320px;padding:10px 14px;border-radius:8px;background:#fff4d6;color:#654400;font:13px/1.4 Arial,sans-serif;box-shadow:0 2px 12px #0002}#sampleCloudStatus.ready{background:#e5f6ee;color:#165b42}#sampleCloudStatus.failed{background:#fff0ed;color:#8c2d1b}</style>
    <div id="sampleCloudStatus" role="status">Preparing the sample QR link online…</div>
    <script>(()=>{const box=document.getElementById('sampleCloudStatus');const token=new URLSearchParams(location.search).get('token')||'';
      const endpoint='/api/tests/${Number(testId)}/sample-report-status?job=${jobId}&token='+encodeURIComponent(token);
      async function check(){try{const response=await fetch(endpoint,{cache:'no-store'});if(!response.ok)throw Error();const data=await response.json();
        if(data.state==='ready'){box.className='ready';box.textContent='Sample QR link is ready.';return;}
        if(data.state==='failed')throw Error();setTimeout(check,1500);
      }catch(_error){box.className='failed';box.textContent='Sample QR could not be published. Reopen the preview when the cloud connection is available.';}}
      check();})();</script>`;
  return html.replace(/<\/body>/i, `${notice}</body>`);
}

function normalizeParameterDefinition(parameter = {}) {
  const entryMode = (parameter.entryMode || parameter.entry_mode) === "calculated"
    ? "calculated"
    : "manual";
  const requestedPrecision = Number(parameter.calculationPrecision ?? parameter.calculation_precision ?? 2);
  const limit = (camel, snake) => {
    const raw = Object.prototype.hasOwnProperty.call(parameter, camel) ? parameter[camel] : parameter[snake];
    if (raw === undefined) return undefined;
    if (raw === null || String(raw).trim() === '') return null;
    const number = Number(raw);
    if (!Number.isFinite(number)) { const error = new Error('Auto-bold limits must be valid numbers'); error.statusCode = 400; throw error; }
    return number;
  };
  const boldLowerLimit = limit('boldLowerLimit', 'bold_lower_limit');
  const boldUpperLimit = limit('boldUpperLimit', 'bold_upper_limit');
  if (boldLowerLimit != null && boldUpperLimit != null && boldLowerLimit > boldUpperLimit) {
    const error = new Error('Auto-bold lower limit must not exceed the upper limit'); error.statusCode = 400; throw error;
  }

  return {
    parameterName: String(parameter.parameterName || parameter.parameter_name || "").trim(),
    unit: String(parameter.unit || "").trim(),
    normalRange: String(parameter.normalRange ?? parameter.normal_range ?? "").trim(),
    boldLowerLimit, boldUpperLimit,
    referenceValueCustomized: parameter.referenceValueCustomized === true
      || parameter.referenceValueCustomized === 1
      || parameter.reference_value_customized === true
      || parameter.reference_value_customized === 1,
    entryMode,
    calculationFormula: entryMode === "calculated"
      ? String(parameter.calculationFormula || parameter.calculation_formula || "").trim() || null
      : null,
    calculationPrecision: Number.isInteger(requestedPrecision)
      ? Math.min(6, Math.max(0, requestedPrecision))
      : 2,
  };
}

function normalizeReportBody(value) {
  return sanitizeRichReportBody(value);
}

async function saveResultDefaults(testId, requestedParameters) {
  if (!Array.isArray(requestedParameters) || !requestedParameters.some(p => Object.prototype.hasOwnProperty.call(p, 'defaultResult'))) return;
  await run('DELETE FROM test_result_defaults WHERE test_id = ?', [testId]);
  for (const parameter of requestedParameters) {
    const name = String(parameter.parameterName || parameter.parameter_name || '').trim();
    const value = String(parameter.defaultResult ?? '').trim();
    if (!name || !value || (parameter.entryMode || parameter.entry_mode) === 'calculated') continue;
    if (value.length > 4000) { const error = new Error('Default result must be 4000 characters or fewer'); error.statusCode = 400; throw error; }
    await run('INSERT INTO test_result_defaults (test_id, parameter_name, default_value) VALUES (?, ?, ?) ON CONFLICT(test_id, parameter_name) DO UPDATE SET default_value = excluded.default_value', [testId, name, value]);
  }
}

function validateResultDefaults(parameters) {
  if ((Array.isArray(parameters) ? parameters : []).some(p => String(p.defaultResult ?? '').trim().length > 4000)) {
    const error = new Error('Default result must be 4000 characters or fewer');
    error.statusCode = 400;
    throw error;
  }
}

function getStandardReportDescription(test) {
  const content = getReportContent(test);
  if (!content) return null;
  return {
    title: "Standard generated report description",
    purpose: String(content.use || "").trim(),
    rows: (Array.isArray(content.rows) ? content.rows : [])
      .map(([heading, text]) => ({ heading: String(heading || "").trim(), text: String(text || "").trim() }))
      .filter((row) => row.heading || row.text),
    referenceNote: String(content.referenceNote || "").trim(),
    note: String(content.note || "").trim(),
  };
}

function decodeReportDescriptionText(value) {
  return String(value || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|li|tr|div|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&(?:amp|#38);/gi, "&")
    .replace(/&(?:lt|#60);/gi, "<")
    .replace(/&(?:gt|#62);/gi, ">")
    .replace(/&(?:quot|#34);/gi, '"')
    .replace(/&#(?:39|8217);/gi, "'")
    .replace(/&rsquo;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function sampleResultValue(test, parameter) {
  if (tcDcEsr.matches(test)) {
    const name = parameter.parameter_name ?? parameter.parameterName;
    if (tcDcEsr.legacyNotes.has(name)) return '';
    const field = tcDcEsr.fieldFor(name);
    if (field) return field.sample;
  }
  if (isBtCtPanel(test)) {
    const field = String(parameter.parameter_name || parameter.parameterName).toLowerCase().replace(/[^a-z]/g, '');
    if (field === 'bt' || field.includes('bleedingtime')) return '3';
    if (field === 'ct' || field.includes('clottingtime')) return '5';
  }
  if (isSerumTriglycerides(test) && /^(triglycerides?|tg|result)$/i.test(parameter.parameter_name || parameter.parameterName)
      && /^mg\/dl$/i.test(parameter.unit)) return '100.00';
  if (isAnfQualitativeTest(test) && !String(test.report_body || test.reportBody || '').trim()) return 'Negative';
  if (urinePregnancy.isUrinePregnancyTest(test) && !String(test.report_body || test.reportBody || '').trim()) {
    return urinePregnancy.isResult(parameter) ? 'Negative' : '';
  }
  if (stoolObt.matches(test) && stoolObt.isResult(parameter)) return 'Negative';
  const chemical = chemicalField(routineProfile(test), parameter.parameter_name ?? parameter.parameterName);
  if (chemical && !String(test.report_body || test.reportBody || '').trim()) return chemical.sample;
  return typhidot.sampleValue(test, parameter) ?? getCellReportPreviewValue(test, parameter);
}

function getFormatterReportDescription(test) {
  if (String(test?.report_body || "").trim()) return null;
  try {
    const html = buildReportHtml({
      patient: { id: "CATALOGUE-PREVIEW", name: "Catalogue preview", age: "", gender: "" },
      visit: { bill_no: "CATALOGUE-PREVIEW", created_at: new Date().toISOString() },
      report: { report_no: "CATALOGUE-PREVIEW", finalized_at: new Date().toISOString() },
      tests: [widal.preview({
        ...test,
        parameters: filterUrineRoutineSampleParameters(test, test.parameters || []).map((parameter) => ({
          ...parameter,
          value: sampleResultValue(test, parameter) ?? getBundlePreviewValue(parameter),
        })),
      })],
      isPreview: true,
      embeddedPreview: true,
    });
    const resultTable = /<table\b[^>]*class="[^"]*\bresults-table\b[^"]*"[^>]*>[\s\S]*?<\/table>/i.exec(html);
    if (!resultTable) return null;
    // A second result grid (e.g. Typhidot IgG/IgM) is not explanatory text.
    const afterResults = html.slice(resultTable.index + resultTable[0].length)
      .replace(/^\s*<table\b[^>]*\bdata-result-detail\b[^>]*>[\s\S]*?<\/table>/i, '');
    const footerIndex = afterResults.search(/<div\b[^>]*class="[^"]*\breport-footer\b/i);
    const explanation = footerIndex >= 0 ? afterResults.slice(0, footerIndex) : afterResults;
    if (!/class="[^"]*(?:\b[\w-]*notes?\b|\b[\w-]*interpretation[\w-]*\b)/i.test(explanation)) return null;
    const note = decodeReportDescriptionText(explanation);
    if (note.length < 40) return null;
    // Preserve tables, headings, and lists cleanly so the Test Catalogue editor
    // shows and copies the real table instead of flattening it into plain text.
    const rawRich = explanation
      .replace(/<\/?(?:div|section|article|header|footer|h[1-6])\b[^>]*>/gi, (tag) => (
        tag.startsWith("</") ? "</p>" : "<p>"
      ))
      .replace(/<p>\s*<\/p>/gi, "");
    const sanitized = sanitizeRichReportBody(`[[LABSHIELD_RICH]]${rawRich}`);
    const richHtml = sanitized && sanitized.startsWith("[[LABSHIELD_RICH]]")
      ? sanitized.slice("[[LABSHIELD_RICH]]".length).trim()
      : "";
    return {
      title: "Standard generated report description",
      purpose: "This is the explanatory text currently generated below this test’s results.",
      note,
      richHtml,
    };
  } catch (_error) {
    return null;
  }
}

function resolveTestParameters(parameters, test = {}) {
  const configuredParameters = (Array.isArray(parameters) ? parameters : [])
    .map(normalizeParameterDefinition)
    .filter((parameter) => parameter.parameterName);

  return configuredParameters.length
    ? configuredParameters
    : getFallbackReportParameters(test);
}

async function preserveMissingBoldLimits(testId, parameters) {
  const rows = await all('SELECT parameter_name, bold_lower_limit, bold_upper_limit FROM test_parameters WHERE test_id = ?', [testId]);
  const existing = new Map(rows.map(row => [String(row.parameter_name).trim().toLowerCase(), row]));
  for (const parameter of parameters) {
    const old = existing.get(parameter.parameterName.toLowerCase());
    if (parameter.boldLowerLimit === undefined) parameter.boldLowerLimit = old?.bold_lower_limit ?? null;
    if (parameter.boldUpperLimit === undefined) parameter.boldUpperLimit = old?.bold_upper_limit ?? null;
    if (parameter.boldLowerLimit != null && parameter.boldUpperLimit != null && parameter.boldLowerLimit > parameter.boldUpperLimit) {
      const error = new Error('Auto-bold lower limit must not exceed the upper limit'); error.statusCode = 400; throw error;
    }
  }
}

function getBundlePreviewValue(parameter = {}) {
  const range = String(parameter.normal_range || "");
  const numericRange = range.match(/(-?\d+(?:\.\d+)?)\s*(?:-|to)\s*(-?\d+(?:\.\d+)?)/i);
  if (numericRange) return numericRange[1];
  if (/negative|non-reactive|not detected/i.test(range)) return "Negative";
  return "Normal";
}

function buildUnsavedTestPreview(testInput = {}) {
  const rawParameters = Array.isArray(testInput.parameters) ? testInput.parameters.slice(0, 200) : [];
  const parameters = resolveTestParameters(rawParameters, testInput)
    .map((parameter) => ({
      parameter_name: parameter.parameterName,
      unit: parameter.unit,
      normal_range: parameter.normalRange,
      reference_value_customized: parameter.referenceValueCustomized ? 1 : 0,
      value: sampleResultValue(testInput, parameter) ?? getBundlePreviewValue({ normal_range: parameter.normalRange }),
    }));

  return {
    name: String(testInput.name || "").trim().slice(0, 160) || "New laboratory test",
    code: String(testInput.code || "").trim().slice(0, 80),
    category: String(testInput.category || "").trim().slice(0, 120),
    sample_type: String(testInput.sampleType || testInput.sample_type || "").trim().slice(0, 120),
    turnaround_hours: Math.max(1, Math.min(720, Number(testInput.turnaroundHours) || 24)),
    report_body: normalizeReportBody(testInput.reportBody ?? testInput.report_body),
    parameters,
  };
}

testRouter.post(
  "/builder-report-preview",
  allowPermissions(PERMISSIONS.MANAGE_TESTS),
  async (req, res, next) => {
    try {
      const test = buildUnsavedTestPreview(req.body);
      test.parameters = filterUrineRoutineSampleParameters(test, test.parameters);
      if (isBillingOnlyTest(test)) return res.status(400).json({ message: BILLING_ONLY_MESSAGE });
      const businessSettings = await getBusinessSettings({ includeLetterhead: true, includeReportDoctorSignature: true });
      const mockReportData = {
        patient: {
          id: "SAMPLE-P-001",
          name: "SAMPLE PATIENT",
          age: "30",
          gender: "Male",
          phone: "9999999999",
        },
        visit: {
          bill_no: "SAMPLE-001",
          created_at: new Date().toISOString(),
          associate_label: "Direct at lab",
        },
        report: {
          report_no: "SAMPLE-R-001",
          finalized_at: new Date().toISOString(),
        },
        doctor: {
          name: "Dr. Sample Doctor",
          specialization: "General Physician",
        },
        associate: null,
        tests: await prepareCulturePreviewTests([widal.preview(test)]),
      };

      res.type("html");
      res.send(buildReportHtml({
        ...mockReportData,
        isPreview: true,
        embeddedPreview: true,
        businessName: businessSettings.businessName,
        facilityType: businessSettings.facilityType,
        address: businessSettings.address,
        phone: businessSettings.phone,
        email: businessSettings.email,
        registrationNo: businessSettings.registrationNo,
        letterheadDataUrl: businessSettings.defaultReportIncludesLetterhead ? businessSettings.letterheadDataUrl : null,
        reportHeaderSpaceMm: businessSettings.reportHeaderSpaceMm,
        reportFooterSpaceMm: businessSettings.reportFooterSpaceMm,
        reportDoctorName: businessSettings.reportDoctorName,
        reportDoctorCategory: businessSettings.reportDoctorCategory,
        reportDoctorQualification: businessSettings.reportDoctorQualification,
        reportDoctorRegistrationNo: businessSettings.reportDoctorRegistrationNo,
        reportDoctorSignatureDataUrl: businessSettings.reportDoctorSignatureDataUrl,
        additionalReportDoctors: businessSettings.additionalReportDoctors,
      }));
    } catch (error) {
      next(error);
    }
  }
);

testRouter.get("/:id/standard-report-description", allowPermissions(PERMISSIONS.MANAGE_TESTS), async (req, res, next) => {
  try {
    const test = await get("SELECT * FROM tests WHERE id = ?", [req.params.id]);
    if (!test) return res.status(404).json({ message: "Test not found" });
    if (isBillingOnlyTest(test)) return res.json({ description: null });
    test.parameters = await all(
      `SELECT parameter_name, unit, normal_range, reference_value_customized, entry_mode, calculation_formula, calculation_precision
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const descriptionTest = req.query.default === "1"
      ? { ...test, report_body: "" }
      : test;
    res.json({ description: getStandardReportDescription(descriptionTest) || getFormatterReportDescription(descriptionTest) });
  } catch (error) {
    next(error);
  }
});

testRouter.get("/:id/sample-report", allowPermissions(PERMISSIONS.MANAGE_TESTS), async (req, res, next) => {
  try {
    const test = await get("SELECT * FROM tests WHERE id = ?", [req.params.id]);
    if (!test) {
      return res.status(404).json({ message: "Test not found" });
    }
    if (isBillingOnlyTest(test)) return res.status(400).json({ message: BILLING_ONLY_MESSAGE });

    const parameters = await all(
      `SELECT parameter_name, unit, normal_range, reference_value_customized FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    test.parameters = parameters;
    const bundleComponents = await getBundleComponentTests(test.id);

    // Construct mock report data
    const mockReportData = {
      patient: {
        id: "SAMPLE-P-001",
        name: "SAMPLE PATIENT",
        age: "30",
        gender: "Male",
        phone: "9999999999"
      },
      visit: {
        bill_no: "SAMPLE-001",
        created_at: new Date().toISOString(),
        associate_label: "Direct at lab"
      },
      report: {
        report_no: "SAMPLE-R-001",
        finalized_at: new Date().toISOString()
      },
      doctor: {
        name: "Dr. Sample Doctor",
        specialization: "General Physician"
      },
      associate: null,
      tests: [
        {
          name: test.name,
          code: test.code,
          category: test.category,
          sample_type: test.sample_type,
          turnaround_hours: test.turnaround_hours,
          parameters: filterUrineRoutineSampleParameters(test, urinePregnancy.entryRows(test, parameters)).map(p => {
            // Try to provide a "normal" value
            const parameterName = p.parameter_name.toLowerCase();
            const testName = String(test.name || "").toLowerCase();
            const hasRatioLabel = /\bratio\b/.test(parameterName);
            const hasInrLabel = /\binr\b/.test(parameterName);
            let value = "Normal";
            if (["antiinsulinantibody", "insulinantibody", "insulinantibodies", "insulinautoantibodyiaa"]
              .includes(testName.replace(/[^a-z0-9]/g, ""))) {
              value = "Negative";
            } else if (["antileptospiraantibody", "leptospiraantibody"]
              .includes(testName.replace(/[^a-z0-9]/g, ""))) {
              value = "Non-reactive";
            } else if (testName.replace(/[^a-z0-9]/g, "") === "antimicrosomalantibody") {
              if (parameterName.includes("target")) value = "Specify antigen (sample)";
              else if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("result")) value = "Example result";
              else if (parameterName.includes("interpretation")) value = "Use assay-specific criteria";
              else value = "Sample only";
            } else if (testName.replace(/[^a-z0-9]/g, "") === "antidsdnaantibody") {
              if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("interpretation")) value = "Use assay-specific criteria";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result";
            } else if (testName.replace(/[^a-z0-9]/g, "") === "antissdnaantibody") {
              if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("interpretation")) value = "Use assay-specific criteria";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result";
            } else if (testName.replace(/[^a-z0-9]/g, "") === "antihistoneantibody") {
              if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("interpretation")) value = "Use assay-specific criteria";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result";
            } else if (testName.replace(/[^a-z0-9]/g, "") === "antiribosomalpantibody") {
              if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("interpretation")) value = "Use assay-specific criteria";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result";
            } else if (testName.replace(/[^a-z0-9]/g, "") === "anticcpab") {
              if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("interpretation")) value = "Use assay-specific criteria";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result";
            } else if (testName.replace(/[^a-z0-9]/g, "") === "antispermantibody") {
              if (parameterName.includes("specimen") || parameterName.includes("matrix")) value = "Specify specimen (sample)";
              else if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("class")) value = "Specify class if tested";
              else if (parameterName.includes("interpretation")) value = "Use specimen-specific criteria";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result";
            } else if (testName.replace(/[^a-z0-9]/g, "") === "apolipoproteina1") {
              if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("interpretation")) value = "Use age/sex-specific interval";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result";
            } else if (["arsenicurine", "urinearsenic"].includes(testName.replace(/[^a-z0-9]/g, ""))) {
              if (parameterName.includes("collection")) value = "Random urine (sample)";
              else if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("interpretation")) value = "Use collection-specific interval";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result";
            } else if (testName.replace(/[^a-z0-9]/g, "") === "arthritisprofile") {
              value = parameterName.includes("comment") ? "Sample comment" : "Example result";
            } else if (["asciticfluidsgramstain", "asciticfluidgramstain"].includes(testName.replace(/[^a-z0-9]/g, ""))) {
              if (parameterName.includes("specimen")) value = "Ascitic fluid (sample)";
              else if (parameterName.includes("method")) value = "Direct smear (sample)";
              else if (parameterName.includes("reaction") || parameterName.includes("morphology")) value = "Describe if organisms are seen";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example observation";
            } else if (["asciticfluidforprotein", "asciticfluidtotalprotein"].includes(testName.replace(/[^a-z0-9]/g, ""))) {
              if (parameterName.includes("specimen")) value = "Ascitic fluid (sample)";
              else if (parameterName.includes("appearance")) value = "Specify appearance (sample)";
              else if (parameterName.includes("method")) value = "Specify method (sample)";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result";
            } else if (["bacteccultureforaerobicbacteria", "bacteccultureforanaerobicbacteria", "bactecanaerobicculture"].includes(testName.replace(/[^a-z0-9]/g, ""))) {
              if (parameterName.includes("specimen")) value = "Specify specimen/site (sample)";
              else if (parameterName.includes("bottle")) value = "Specify bottle (sample)";
              else if (parameterName.includes("collection")) value = "Specify collection time (sample)";
              else if (parameterName.includes("report status")) value = "Specify preliminary/final";
              else if (parameterName.includes("comment")) value = "Sample comment";
              else value = "Example result (if tested)";
            } else if (testName.includes("blood group")) {
              if (parameterName.includes("abo")) value = "B";
              else if (parameterName.includes("rh")) value = "+";
            } else if (testName.includes("d-dimer") || testName.includes("d dimer")) {
              value = "140.00";
            } else if (testName.includes("beta-2 glycoprotein") || testName.includes("beta 2 glycoprotein") || testName.includes("b2gpi")) {
              value = "3.00";
            } else if (testName.includes("toxoplasma")) {
              value = parameterName.includes("igm") ? "0.40" : "0.80";
            } else if (testName.includes("rheumatoid factor") || testName === "rf") {
              value = "12.00";
            } else if (testName.includes("antistreptolysin") || testName.includes("aso titer") || testName === "aso") {
              value = "122.00";
            } else if (testName.includes("high-sensitivity c-reactive protein") || testName.includes("high sensitivity c-reactive protein") || testName.includes("hs-crp") || testName.includes("hscrp")) {
              value = "0.20";
            } else if (require('../services/mantoux').matches(test)) {
              value = parameterName === 'tuberculin dose' ? require('../services/mantoux').doses[0] : '-';
            } else if (testName.includes("semen analysis") || testName.includes("seminogram")) {
              value = require('../services/semenAnalysis').sampleValue(parameterName);
            } else if (testName.includes("urine cotinine") || testName.includes("cotinine, urine")) {
              value = "1550.00";
            } else if (testName.includes("urine glucose") || testName.includes("glucose, urine")) {
              value = "Mild Traces";
            } else if (testName === "porphyrins" || testName.includes("blood porphyrins")) {
              const porphyrinsSampleValues = {
                "total porphyrin": "0.50",
                coproporphyrin: "1.00",
                "protoporphyrin (proto)": "56.00",
                uroporphyrin: "0.55",
              };
              value = porphyrinsSampleValues[parameterName] || "-";
            } else if (testName.includes("occult blood")) {
              value = "Absent";
            } else if (testName.includes("cerebrospinal fluid") || testName === "csf analysis") {
              const csfSampleValues = {
                volume: "2.00",
                colour: "Clear",
                turbidity: "Clear",
                coagulum: "Nil",
                blood: "Nil",
                deposits: "Nil",
                glucose: "60.00",
                chloride: "105.00",
                "total protein": "25.00",
                "cell count": "3.50",
                neutrophils: "1.50",
                lymphocytes: "45.00",
                eosinophils: "0.50",
                monocytes: "2.00",
                basophils: "0.00",
                "degenerated cells": "Nil",
                "atypical cells": "Nil",
              };
              value = csfSampleValues[parameterName] || "-";
            } else if (testName === "thyroid profile" || testName === "thyroid function test" || testName === "thyroid function profile") {
              const thyroidProfileValues = {
                "t3, total": "150.00",
                "t4, total": "10.50",
                tsh: "2.50",
              };
              value = thyroidProfileValues[parameterName] || "-";
            } else if (testName === "thyroid antibody profile" || testName === "thyroid antibodies" || testName === "thyroid antibodies panel") {
              value = parameterName.includes("tpo") ? "128.00" : "217.40";
            } else if (testName === "triiodothyronine (t3), total" || testName === "triiodothyronine (t3) total" || testName === "t3, total") {
              value = "17.40";
            } else if (testName === "testosterone, total" || testName === "total testosterone" || testName === "testosterone") {
              value = "1055.50";
            } else if (testName === "progesterone" || testName === "progesterone, serum") {
              value = "11.50";
            } else if (testName === "cortisone" || testName === "cortisone, serum") {
              value = "3.00";
            } else if (testName === "hcg, beta, total, pregnancy" || testName === "hcg, beta, total" || testName === "beta hcg, total" || testName === "beta hcg total") {
              value = "60.50";
            } else if (testName === "prolactin (prl)" || testName === "prolactin" || testName === "prolactin, serum") {
              value = "5.50";
            } else if (testName === "dehydroepiandrosterone (dhea)" || testName === "dehydroepiandrosterone" || testName === "dhea" || testName === "dhea, serum") {
              value = "11.00";
            } else if (testName === "estradiol (e2)" || testName === "estradiol" || testName === "estradiol, serum") {
              value = "98.00";
            } else if (testName === "luteinizing hormone (lh)" || testName === "luteinising hormone (lh)" || testName === "luteinizing hormone" || testName === "luteinising hormone" || testName === "lh") {
              value = "0.40";
            } else if (testName === "follicle stimulating hormone (fsh)" || testName === "follicle-stimulating hormone (fsh)" || testName === "fsh") {
              value = "0.40";
            } else if (testName === "thyroxine (t4), total" || testName === "thyroxine (t4) total" || testName === "t4, total" || testName === "t4 total") {
              value = "13.40";
            } else if (testName === "calcitonin" || testName === "calcitonin, serum" || testName === "calsitonin") {
              value = "15.00";
            } else if (testName === "inhibin a" || testName === "inhibin a, reproductive marker" || testName === "inhibin a, serum") {
              value = "1.00";
            } else if (testName === "inhibin b" || testName === "inhibin b, serum") {
              value = "19.00";
            } else if (testName === "papp-a" || testName === "papp-a, serum" || testName === "pregnancy associated plasma protein-a") {
              value = parameterName.includes("gestation") || parameterName.includes("pregnancy weeks") ? "12" : "3.40";
            } else if (testName === "dehydroepiandrosterone sulphate (dheas)" || testName === "dehydroepiandrosterone sulfate (dheas)" || testName === "dheas" || testName === "dheas, serum") {
              value = "11.00";
            } else if (testName.startsWith("fnac") || testName === "fine needle aspiration cytology (fnac)" || testName === "fine needle aspiration cytology") {
              const fnacSampleValues = {
                specimen: "Cervical / Vaginal Specimens",
                "clinical history": "Early detection of cervical cancer by identifying abnormal changes in cervical cells.\nScreening for precancerous conditions and HPV infection.",
                gross: "Avoid douches for 48 to 72 hours before examination; do not collect during or shortly after the menstrual period.",
                microscopic: "Reactive or reparative cellular changes\nAtypical squamous or glandular cells of undetermined significance\nCells in the premalignant or malignant category",
                impression: "Improperly labeled vial; aged or expired liquid-based specimen; frozen specimen.",
                advised: "The cervix is the lower portion of the uterus and forms the opening into the vagina.",
                note: "Cervical lining cells can undergo dysplasia from HPV, irritation, infection, or hormonal changes.",
                comments: "A Pap test examines cervical cells under a microscope for abnormal changes that could lead to cancer.",
              };
              value = fnacSampleValues[parameterName] || "";
            } else if (testName === "pap smear" || testName === "pap smear examination" || testName === "cytology, pap smear examination") {
              const papSmearSampleValues = {
                specimen: "ThinPrep",
                "pap diagnosis": "ATYPICAL SQUAMOUS CELLS OF UNDETERMINED SIGNIFICANCE (ASC-US)",
                "high risk hpv result": "DETECTED",
                "chlamydia trachomatis results": "not detected",
                "neisseria gonorrhoeae results": "not detected",
                "trichomonas vaginalis results": "not detected",
                "specimen adequacy": "Satisfactory for evaluation.",
                "additional cytologic findings": "Endocervical/transformation zone component present",
                comments: "The PAP smear is a cervical-cancer screening test; regular screening reduces the impact of false-negative results.",
              };
              value = papSmearSampleValues[parameterName] || "";
            } else if (testName === "thyroid stimulating hormone (tsh)" || testName === "tsh" || testName === "tsh, serum") {
              value = "10.10";
            } else if (testName.includes("sickle cell anemia mutation")) {
              value = "Not Detected";
            } else if (testName === "rt-pcr" || testName.includes("real time rt-pcr")) {
              value = "Negative";
            } else if (testName.includes("thiopurine methyltransferase")) {
              value = "Not Detected";
            } else if (testName.includes("cystic fibrosis") && testName.includes("newborn")) {
              value = "55.00";
            } else if (testName === "lipid profile") {
              const lipidSampleValues = {
                "total cholesterol": "150.00",
                triglycerides: "100.00",
                "hdl cholesterol": "50.00",
                "ldl cholesterol": "80.00",
                "vldl cholesterol": "20.00",
                "non-hdl cholesterol": "100.00",
              };
              value = lipidSampleValues[parameterName] || "Normal";
            } else if (testName.startsWith("lft") || testName === "liver function test (lft)") {
              const lftSampleValues = {
                "ast (sgot)": "35.00",
                "alt (sgpt)": "35.00",
                "ast : alt ratio": "1.00",
                ggtp: "65.00",
                "alkaline phosphatase (alp)": "45.00",
                "bilirubin total": "1.00",
                "bilirubin direct": "0.20",
                "bilirubin indirect": "0.80",
                "total protein": "6.50",
                albumin: "3.50",
                globulin: "3.00",
                "a : g ratio": "1.66",
              };
              value = lftSampleValues[parameterName] || "Normal";
            } else if (testName.includes("hba1c") || testName.includes("glycosylated hemoglobin") || testName.includes("glycosylated haemoglobin") || testName.includes("glycated hemoglobin") || testName.includes("glycated haemoglobin")) {
              value = "4.50";
            } else if ((testName.includes("vitamin d") && (testName.includes("25") || testName.includes("hydroxy"))) || testName.includes("25-oh vitamin d")) {
              value = "100.00";
            } else if (testName.includes("vitamin c") || testName.includes("ascorbic acid")) {
              value = "1.00";
            } else if (testName.includes("vitamin b12") || testName.includes("cobalamin")) {
              value = "450.00";
            } else if (testName.includes("random blood sugar") || testName === "rbs") {
              value = "110.00";
            } else if (testName.includes("fasting blood sugar") || testName === "fbs") {
              value = "90.00";
            } else if (testName.includes("vitamin e") || testName.includes("tocopherol")) {
              value = "10.00";
            } else if (testName.includes("folic acid") || testName.includes("folate") || testName.includes("vitamin b9")) {
              value = parameterName.includes("rbc") ? "350.00" : "6.50";
            } else if (testName.includes("vitamin k") || testName.includes("phylloquinone")) {
              value = "1.00";
            } else if ((testName === "ldl - cholesterol" || testName === "ldl cholesterol") && !testName.includes("ratio")) {
              value = "90.00";
            } else if ((testName === "hdl - cholesterol" || testName === "hdl cholesterol") && !testName.includes("ratio")) {
              value = "60.00";
            } else if (testName.includes("indirect bilirubin") || testName.includes("bilirubin, indirect")) {
              value = "0.80";
            } else if (testName === "calcium" || testName === "calcium (serum)" || testName === "serum calcium") {
              value = "9.50";
            } else if (testName === "ferritin" || testName === "ferritin (serum)" || testName === "serum ferritin") {
              value = "100.00";
            } else if (testName.startsWith("c-peptide") || testName.startsWith("c peptide")) {
              value = "1.20";
            } else if (testName === "vldl-cholesterol" || testName === "vldl cholesterol") {
              value = "20.00";
            } else if (testName === "comprehensive metabolic panel (cmp)" || testName === "comprehensive metabolic panel" || testName === "cmp") {
              const cmpSampleValues = {
                "ast (sgot)": "16.00",
                "alt (sgpt)": "35.00",
                "alkaline phosphatase (alp)": "80.00",
                "bilirubin total": "0.60",
                "total protein": "6.39",
                albumin: "4.00",
                gfr: "120.00",
                "glucose, fasting": "90.00",
                sodium: "140.00",
                potassium: "4.00",
                calcium: "10.00",
                bun: "15.00",
                creatinine: "1.00",
              };
              value = cmpSampleValues[parameterName] || "Normal";
            } else if (isSerumSodiumPotassium(test) || test.code === "NAKCL" || testName === "electrolyte profile" || testName === "electrolytes" || testName === "serum electrolytes") {
              const electrolyteSampleValues = {
                sodium: "140.00",
                potassium: "4.00",
                chloride: "99.00",
                bicarbonate: "25.00",
                calcium: "10.00",
                magnesium: "1.90",
              };
              value = electrolyteSampleValues[parameterName] || "Normal";
            } else if (testName === "potassium(serum)" || testName === "potassium (serum)" || testName === "potassium, serum" || testName === "serum potassium") {
              value = "4.00";
            } else if (testName === "sgot / ast" || testName === "ast (sgot)" || testName.includes("aspartate aminotransferase")) {
              value = "25.00";
            } else if (testName === "globulin" || testName === "globulin (serum)" || testName === "serum globulin") {
              value = "3.00";
            } else if (testName === "albumin" || testName === "albumin (serum)" || testName === "serum albumin") {
              value = "4.20";
            } else if (testName === "bun (blood urea nitrogen)" || testName === "blood urea nitrogen (bun)" || testName === "bun") {
              value = "15.00";
            } else if (testName === "sodium (serum)" || testName === "sodium, serum" || testName === "serum sodium" || testName === "sodium") {
              value = "140.00";
            } else if (testName === "iron" || testName === "iron (serum)" || testName === "serum iron") {
              value = "100.00";
            } else if (testName === "lactic acid (lactate)" || testName === "lactic acid" || testName === "lactate" || testName === "lactate (plasma)") {
              value = "12.00";
            } else if (testName === "magnesium" || testName === "magnesium (serum)" || testName === "serum magnesium") {
              value = "1.90";
            } else if (testName === "lipase" || testName === "lipase (serum)" || testName === "serum lipase") {
              value = "55.00";
            } else if (testName === "amylase" || testName === "amylase (serum)" || testName === "serum amylase") {
              value = "90.00";
            } else if (testName === "gamma glutamyl transferase (ggt)" || testName === "gamma-glutamyl transferase (ggt)" || testName === "ggt" || testName === "ggtp" || testName === "gamma glutamyl transferase") {
              value = "15.00";
            } else if (testName === "chloride (serum)" || testName === "chloride, serum" || testName === "serum chloride" || testName === "chloride") {
              value = "100.00";
            } else if (testName.includes("creatinine") && testName.includes("24") && testName.includes("urine")) {
              const creatinine24HourSampleValues = {
                "creatinine, 24 hour": "20.00",
                "total urine volume": "1200.00",
                "body weight": "70.00",
              };
              value = creatinine24HourSampleValues[parameterName] || "-";
            } else if (testName === "creatinine" || testName === "creatinine (serum)" || testName === "serum creatinine") {
              value = "0.85";
            } else if (testName === "ionized calcium (icalcium)" || testName === "ionized calcium" || testName === "icalcium" || testName === "calcium, ionized") {
              value = "1.24";
            } else if (testName === "flecainide" || testName === "flecainide (serum)" || testName === "serum flecainide") {
              value = "0.30";
            } else if (testName === "phenobarbital" || testName === "phenobarbitone" || testName === "phenobarbitole" || testName === "phenobarbital (serum)" || testName === "phenobarbitone (serum)" || testName === "phenobarbitole (serum)") {
              value = "25.00";
            } else if (testName === "ketone body (beta hydroxybutyrate)" || testName === "ketone body" || testName === "beta hydroxybutyrate" || testName === "beta-hydroxybutyrate") {
              value = "0.10";
            } else if (testName === "uric acid" || testName === "uric acid (serum)" || testName === "serum uric acid") {
              value = "5.50";
            } else if (testName === "total iron binding capacity (tibc)" || testName === "tibc (total iron binding capacity)" || testName === "tibc") {
              value = "300.00";
            } else if (testName === "serum osmolality" || testName === "osmolality, serum" || testName === "osmolality (serum)") {
              value = "288.00";
            } else if (testName === "blood gas analysis, arterial" || testName === "arterial blood gas analysis" || testName === "arterial blood gas" || testName === "abg") {
              const arterialBloodGasSampleValues = {
                ph: "7.40",
                pco2: "40.00",
                "bicarbonate (hco3)": "25.00",
                "total co2 contents (tco2)": "26.00",
                "standard bicarbonate (sbc)": "24.00",
                "base excess": "1.00",
                po2: "100.00",
                "oxygen saturation capacity": "96.00",
                "base excess - extracellular fluid": "0.01",
                hemoglobin: "14.00",
              };
              value = arterialBloodGasSampleValues[parameterName] || "-";
            } else if (testName === "manganese, blood" || testName === "manganese blood" || testName === "blood manganese") {
              value = "15.00";
            } else if (testName === "selenium, serum" || testName === "serum selenium" || testName === "selenium") {
              value = "99.00";
            } else if (testName.includes("kft") && testName.includes("function")) {
              const kftSampleValues = {
                urea: "15",
                creatinine: "1.1",
                "uric acid": "5.5",
                "calcium, total": "10.2",
                phosphorus: "2.8",
                "alkaline phosphatase (alp)": "80",
                "total protein": "5.9",
                albumin: "4.1",
                sodium: "139",
                potassium: "3.9",
                chloride: "100",
              };
              value = kftSampleValues[parameterName] || "Normal";
            } else if (testName === "factor ii" || testName.includes("factor ii functional")) {
              value = "88.00";
            } else if (testName === "karyotype") {
              value = "46,XX";
            } else if (testName.includes("absolute eosinophil")) {
              value = "10";
            } else if (testName.includes("absolute neutrophil")) {
              value = "5.40";
            } else if (testName.includes("differential") && (testName.includes("leucocyte") || testName.includes("leukocyte"))) {
              if (parameterName.includes("neutrophil")) value = "60";
              else if (parameterName.includes("lymphocyte")) value = "31";
              else if (parameterName.includes("eosinophil")) value = "1";
              else if (parameterName.includes("monocyte")) value = "7";
              else if (parameterName.includes("basophil")) value = "1";
            } else if (testName === "bt (bleeding time)" || testName === "bleeding time (bt)") {
              value = "3";
            } else if (testName === "coagulation profile") {
              if (parameterName.includes("bleeding time")) value = "5";
              else if (parameterName.includes("activated partial thromboplastin")) value = "26";
              else if (parameterName.includes("prothrombin time")) value = "11";
              else if (parameterName.includes("clotting time")) value = "4";
            } else if (testName === "factor v" || testName === "factor v deficiency") {
              value = "90.00";
            } else if (testName.includes("factor ix")) {
              value = "95.00";
            } else if (testName.includes("factor x") && !testName.includes("factor xi")) {
              value = "90.00";
            } else if (testName.includes("factor xi") && !testName.includes("factor xii") && !testName.includes("factor xiii")) {
              value = "90.00";
            } else if (testName === "factor xii deficiency") {
              value = "100";
            } else if (testName.includes("factor vii") && !testName.includes("factor viii")) {
              value = "90.00";
            } else if (testName === "factor viii (antihemophilic factor a)") {
              value = "60";
            } else if (testName === "peripheral blood smear examination") {
              if (parameterName === "rbc morphology") value = "Normocytic Normochromic";
              else if (parameterName === "platelets") value = "Normal & Adequate in Number";
            } else if (p.parameter_name.toUpperCase() === "PROTHROMBIN TIME STUDIES") {
               value = "";
            } else if (parameterName.includes('value') || parameterName.includes('prothrombin time') || hasRatioLabel || hasInrLabel) {
               if (parameterName.includes('patient')) value = "12.10";
               else if (parameterName.includes('mean normal')) value = "10.60";
               else if (hasInrLabel) value = "1.00";
               else if (hasRatioLabel || /\bpr\b/.test(parameterName)) value = "1.15";
               else value = "10.60";
            } else if (p.normal_range) {
              const match = p.normal_range.match(/(\d+\.?\d*)\s*-\s*(\d+\.?\d*)/);
              if (match) {
                // Return low end of range as sample
                value = match[1];
              }
            }
            return {
              ...p,
              value: sampleResultValue(test, p) ?? value
            };
          })
        }
      ]
    };

    if (bundleComponents.length) {
      mockReportData.tests = await Promise.all(bundleComponents.map(async (component) => {
        const componentParameters = await all(
          `SELECT parameter_name, unit, normal_range, reference_value_customized, entry_mode
           FROM test_parameters
           WHERE test_id = ?
           ORDER BY display_order ASC, id ASC`,
          [component.id]
        );
        return {
          ...component,
          test_id: component.id,
          parameters: filterUrineRoutineSampleParameters(component, componentParameters).map((parameter) => ({
            ...parameter,
            value: sampleResultValue(component, parameter) ?? getBundlePreviewValue(parameter),
          })),
        };
      }));
    }

    const businessSettings = await getBusinessSettings({ includeLetterhead: true, includeReportDoctorSignature: true });
    const includeLetterhead = req.query.letterhead === "0"
      ? false
      : req.query.letterhead === "1"
        ? true
        : businessSettings.defaultReportIncludesLetterhead;
    if (!String(test.report_body || '').trim()) {
      mockReportData.tests = await prepareCulturePreviewTests(mockReportData.tests.map(widal.preview));
    }
    const previewData = {
      ...mockReportData,
      isPreview: true,
      businessName: businessSettings.businessName,
      facilityType: businessSettings.facilityType,
      address: businessSettings.address,
      phone: businessSettings.phone,
      email: businessSettings.email,
      registrationNo: businessSettings.registrationNo,
      letterheadDataUrl: includeLetterhead ? businessSettings.letterheadDataUrl : null,
      reportHeaderSpaceMm: businessSettings.reportHeaderSpaceMm,
      reportFooterSpaceMm: businessSettings.reportFooterSpaceMm,
      reportDoctorName: businessSettings.reportDoctorName,
      reportDoctorCategory: businessSettings.reportDoctorCategory,
      reportDoctorQualification: businessSettings.reportDoctorQualification,
      reportDoctorRegistrationNo: businessSettings.reportDoctorRegistrationNo,
      reportDoctorSignatureDataUrl: businessSettings.reportDoctorSignatureDataUrl,
      additionalReportDoctors: businessSettings.additionalReportDoctors,
      showPrintControls: true,
    };
    const cloud = require('../services/cloudSyncRuntime').getCloudSyncService();
    let html;
    if (cloud?.startSamplePreview) {
      const preview = cloud.startSamplePreview(test.id, (url) => buildReportHtml({ ...previewData, digitalReportUrl: url }));
      html = withSampleCloudStatus(preview.html, test.id, preview.jobId);
    } else {
      if (require('../utils/patientPortal').isCloudPatientPortalRequired()) {
        return res.status(503).send('Cloud report service is unavailable. Restart the LabShield server and try again.');
      }
      html = buildReportHtml({ ...previewData, digitalReportUrl: getTestReportPreviewUrl(req, test.id, businessSettings.patientPortalBaseUrl) });
    }
    res.set("Cache-Control", "no-store");
    res.type("html").send(html);
  } catch (error) {
    next(error);
  }
});

testRouter.get("/:id/sample-report-status", allowPermissions(PERMISSIONS.MANAGE_TESTS), (req, res) => {
  const state = require('../services/cloudSyncRuntime').getCloudSyncService()?.samplePreviewStatus?.(Number(req.params.id), String(req.query.job || ''));
  res.set('Cache-Control', 'no-store');
  return state ? res.json({ state }) : res.status(404).json({ message: 'Sample preview status unavailable' });
});

// Keep each read below the SQLite variable limit on older installations.
// Registration and quotes only need catalogue details, not report templates.
async function loadCatalogueParameters(tests) {
  const byId = new Map(tests.map(test => [test.id, test]));
  for (const test of tests) test.parameters = [];
  for (let start = 0; start < tests.length; start += 400) {
    const ids = tests.slice(start, start + 400).map(test => test.id);
    const rows = await all(
      `SELECT p.test_id, p.id, p.parameter_name, p.unit, p.normal_range, p.bold_lower_limit, p.bold_upper_limit, p.reference_value_customized, p.entry_mode, p.calculation_formula, p.calculation_precision, p.display_order,
              (SELECT d.default_value FROM test_result_defaults d WHERE d.test_id = p.test_id AND d.parameter_name = p.parameter_name COLLATE NOCASE) AS default_result
       FROM test_parameters p
       WHERE p.test_id IN (${ids.map(() => '?').join(',')})
       ORDER BY p.test_id, p.display_order, p.id`,
      ids
    );
    for (const { test_id, ...parameter } of rows) byId.get(test_id).parameters.push(parameter);
  }
}

testRouter.get("/", async (req, res, next) => {
  try {
    const searchText = String(req.query.query || "").trim();
    const resultEntry = req.query.resultEntry === '1';
    const summary = req.query.summary === '1' && !resultEntry;
    const suggestions = summary && req.query.suggest === '1';
    // A visit already has the IDs. A primary-key lookup avoids a separate
    // network round trip and full catalogue search for every test on the bill.
    if (resultEntry && req.query.testIds !== undefined) {
      const ids = [...new Set(String(req.query.testIds).split(',').map(Number))];
      if (ids.length > 400 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) {
        return res.status(400).json({ message: 'Invalid catalogue test IDs' });
      }
      const tests = await all(
        `SELECT t.*, EXISTS (SELECT 1 FROM test_bundle_items WHERE bundle_test_id = t.id) AS is_bundle
         FROM tests t WHERE t.active = 1 AND t.id IN (${ids.map(() => '?').join(',')})`, ids
      );
      await loadCatalogueParameters(tests);
      for (const test of tests) test.parameters = orderResultEntryParameters(test);
      return res.json({ tests });
    }
    const query = `%${searchText}%`;
    const candidates = await all(
      `
      SELECT ${summary ? 't.id, t.name, t.code, t.category, t.price, t.sample_type' : 't.*'},
             EXISTS(
               SELECT 1 FROM test_bundle_items tbi
               WHERE tbi.bundle_test_id = t.id
             ) AS is_bundle,
             (
               SELECT COUNT(*) FROM test_bundle_items tbi
               WHERE tbi.bundle_test_id = t.id
             ) AS bundle_item_count,
             (
               SELECT COALESCE(SUM(component.price), 0)
               FROM test_bundle_items tbi
               JOIN tests component ON component.id = tbi.component_test_id
               WHERE tbi.bundle_test_id = t.id
             ) AS bundle_price
      FROM tests t
      WHERE (t.active = 1 OR (? AND t.name = ? COLLATE NOCASE))
        AND (t.name LIKE ? OR COALESCE(t.code, '') LIKE ? OR COALESCE(t.category, '') LIKE ?
             OR (? = 'hb' AND LOWER(TRIM(t.name)) IN ('haemoglobin', 'hemoglobin'))
             OR (? AND t.name LIKE '%triglyceride%')
             OR (? AND (t.name LIKE '%sodium%' OR t.name LIKE 'Na%'))
             OR (? AND (t.name LIKE '%b%t%c%t%'))
             OR (? AND t.name LIKE '%t%c%d%c%e%s%r%')
             OR (? AND (t.name LIKE '%semen analysis%' OR t.name LIKE '%seminogram%' OR t.code LIKE 'SEMEN001'))
             OR (? AND (t.name LIKE '%preg%' OR t.name LIKE '%hcg%' OR t.name LIKE 'UPT'))
             OR (? AND (t.name LIKE '%anf%' OR t.name LIKE 'ANA%' OR t.name LIKE '%nuclear%' OR t.code LIKE 'ANFQUAL001'))
             OR (? IN ('po4', 'inorganic phosphate', 'po4 (inorganic phosphate)')
                 AND LOWER(TRIM(t.name)) IN ('phosphorus (serum)', 'inorganic phosphorus (serum)')))
      ORDER BY t.name ASC
      `,
      [Number(req.query.resultEntry === '1' && (require('../services/mantoux').matches({ name: searchText })
        || urinePregnancy.isUrinePregnancyTest({ name: searchText }) || widal.matches({ name: searchText }))),
        searchText, query, query, query, searchText.toLowerCase(), Number(isTriglycerideSearch(searchText.toLowerCase())),
        Number(isSodiumPotassiumSearch(searchText)), Number(isBtCtSearch(searchText)), Number(isTcDcEsrSearch(searchText)),
        Number(isSemenSearch(searchText)),
        Number(isUrinePregnancySearch(searchText)), Number(isAnaSearch(searchText)), searchText.toLowerCase()]
    );
    let tests = searchText ? searchCatalogue(candidates, searchText) : candidates;
    // A lab's custom ANA may be quantitative. Its fields disambiguate the search shortcut.
    await loadCatalogueParameters(summary ? tests.filter(test => isAnaSearch(test.name)) : tests);
    // Check all matches before limiting the dropdown so a duplicate name
    // outside the first eight rows never triggers the create-test prompt.
    const hasExactMatch = suggestions ? hasCatalogueMatch(tests, searchText) : undefined;
    if (suggestions) tests = tests.slice(0, 8);

    for (const test of tests) {
      test.billing_only = isBillingOnlyTest(test);
      if (searchText && test.is_bundle) {
        const components = await getBundleComponentTests(test.id);
        test.bundle_components = components.map(({ id, name, code, price }) => ({ id, name, code, price }));
        test.bundle_price = components.reduce((total, item) => total + Number(item.price), 0);
        test.bundle_item_count = components.length;
      }
      if (summary) continue;
      if (resultEntry) test.parameters = orderResultEntryParameters(test);
      test.standard_report_description = getStandardReportDescription(test);
    }

    res.json({ tests, hasExactMatch });
  } catch (error) {
    next(error);
  }
});

testRouter.get("/categories", async (req, res, next) => {
  try {
    const categories = await all(
      `SELECT DISTINCT category FROM tests WHERE category IS NOT NULL AND active = 1 ORDER BY category ASC`
    );
    res.json({ categories: categories.map((c) => c.category) });
  } catch (error) {
    next(error);
  }
});

testRouter.post("/", allowPermissions(PERMISSIONS.MANAGE_TESTS), async (req, res, next) => {
  try {
    const { name, code, category, sampleType, price, turnaroundHours, parameters: requestedParameters = [] } = req.body;
    validateResultDefaults(requestedParameters);
    const reportBody = normalizeReportBody(req.body.reportBody ?? req.body.report_body);
    const parameters = resolveTestParameters(requestedParameters, { name, category, sampleType });
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, report_body, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)`,
      [name, code, category, sampleType, price, turnaroundHours || 24, reportBody]
    );

    for (let index = 0; index < parameters.length; index += 1) {
      const parameter = parameters[index];
      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, reference_value_customized, entry_mode, calculation_formula, calculation_precision, display_order, bold_lower_limit, bold_upper_limit)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          created.id,
          parameter.parameterName,
          parameter.unit,
          parameter.normalRange,
          parameter.referenceValueCustomized ? 1 : 0,
          parameter.entryMode,
          parameter.calculationFormula,
          parameter.calculationPrecision,
          index + 1,
          parameter.boldLowerLimit ?? null,
          parameter.boldUpperLimit ?? null,
        ]
      );
    }

    await saveResultDefaults(created.id, requestedParameters);

    const test = await get("SELECT * FROM tests WHERE id = ?", [created.id]);

    await logAction({
      userId: req.user.id,
      action: "test_create",
      entityType: "test",
      entityId: created.id,
      meta: { name, code },
    });

    res.status(201).json({ test });
  } catch (error) {
    if (error.message.includes("UNIQUE")) {
      res.status(400).json({ message: "Test name or code already exists" });
      return;
    }
    next(error);
  }
});

testRouter.post(
  "/import",
  allowPermissions(PERMISSIONS.MANAGE_TESTS),
  async (req, res, next) => {
    try {
      const tests = req.body.tests;
      if (!Array.isArray(tests) || !tests.length) {
        return res.status(400).json({ message: "Provide a non-empty tests array" });
      }

      const createdTests = [];
      for (const testData of tests) {
        const name = testData.name?.trim();
        if (!name) {
          continue;
        }

        const code = testData.code?.trim() || null;
        const category = testData.category?.trim() || null;
        const sampleType = testData.sampleType?.trim() || null;
        const price = Number(testData.price || 0);
        const turnaroundHours = Number(testData.turnaroundHours || 24);
        const reportBody = normalizeReportBody(testData.reportBody ?? testData.report_body);
        const parameters = resolveTestParameters(testData.parameters, { name, category, sampleType });

        let test = await get(`SELECT * FROM tests WHERE name = ? OR code = ?`, [name, code]);

        if (test) {
          await run(
            `UPDATE tests SET name = ?, code = ?, category = ?, sample_type = ?, price = ?, turnaround_hours = ?, report_body = ?, active = 1 WHERE id = ?`,
            [name, code, category, sampleType, price, turnaroundHours, reportBody, test.id]
          );
        } else {
          test = await run(
            `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, report_body, active, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)`,
            [name, code, category, sampleType, price, turnaroundHours, reportBody]
          );
        }

        const testId = test.id;
        await preserveMissingBoldLimits(testId, parameters);
        await run("DELETE FROM test_parameters WHERE test_id = ?", [testId]);

        for (let index = 0; index < parameters.length; index += 1) {
          const parameter = parameters[index];
          await run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, reference_value_customized, entry_mode, calculation_formula, calculation_precision, display_order, bold_lower_limit, bold_upper_limit)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [testId, parameter.parameterName, parameter.unit, parameter.normalRange, parameter.referenceValueCustomized ? 1 : 0, parameter.entryMode, parameter.calculationFormula, parameter.calculationPrecision, index + 1, parameter.boldLowerLimit ?? null, parameter.boldUpperLimit ?? null]
          );
        }

        createdTests.push(testId);
      }

      res.status(201).json({ imported: createdTests.length });
    } catch (error) {
      next(error);
    }
  }
);

testRouter.put("/:id", allowPermissions(PERMISSIONS.MANAGE_TESTS), async (req, res, next) => {
  try {
    const { name, code, category, sampleType, price, turnaroundHours, active, parameters: requestedParameters = [] } = req.body;
    validateResultDefaults(requestedParameters);
    const reportBody = normalizeReportBody(req.body.reportBody ?? req.body.report_body);
    const normalizedName = String(name || "").trim();
    const normalizedCode = String(code || "").trim() || null;
    const normalizedCategory = String(category || "").trim() || null;
    const normalizedSampleType = String(sampleType || "").trim() || null;
    const normalizedPrice = Number(price);
    const normalizedTurnaroundHours = Math.max(1, Math.min(720, Number(turnaroundHours) || 24));
    if (!normalizedName) {
      return res.status(400).json({ message: "Test name is required" });
    }
    if (!Number.isFinite(normalizedPrice) || normalizedPrice < 0) {
      return res.status(400).json({ message: "Enter a valid test price" });
    }
    const parameters = resolveTestParameters(requestedParameters, {
      name: normalizedName,
      category: normalizedCategory,
      sampleType: normalizedSampleType,
    });

    await transaction(async () => {
      const existing = await get("SELECT id FROM tests WHERE id = ?", [req.params.id]);
      if (!existing) {
        const error = new Error("Test not found");
        error.statusCode = 404;
        throw error;
      }
      await run(
        `UPDATE tests
         SET name = ?, code = ?, category = ?, sample_type = ?, price = ?, turnaround_hours = ?, report_body = ?, active = ?
         WHERE id = ?`,
        [normalizedName, normalizedCode, normalizedCategory, normalizedSampleType, normalizedPrice, normalizedTurnaroundHours, reportBody, active ? 1 : 0, req.params.id]
      );
      await preserveMissingBoldLimits(req.params.id, parameters);
      await run("DELETE FROM test_parameters WHERE test_id = ?", [req.params.id]);

      for (let index = 0; index < parameters.length; index += 1) {
        const parameter = parameters[index];
        await run(
          `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, reference_value_customized, entry_mode, calculation_formula, calculation_precision, display_order, bold_lower_limit, bold_upper_limit)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [req.params.id, parameter.parameterName, parameter.unit, parameter.normalRange, parameter.referenceValueCustomized ? 1 : 0, parameter.entryMode, parameter.calculationFormula, parameter.calculationPrecision, index + 1, parameter.boldLowerLimit ?? null, parameter.boldUpperLimit ?? null]
        );
      }
      await saveResultDefaults(req.params.id, requestedParameters);
    });

    await logAction({
      userId: req.user.id,
      action: "test_update",
      entityType: "test",
      entityId: req.params.id,
      meta: { name: normalizedName, code: normalizedCode },
    });

    res.json({ ok: true });
  } catch (error) {
    if (error?.code === "SQLITE_CONSTRAINT") {
      return res.status(400).json({ message: "A test with the same name or code already exists" });
    }
    next(error);
  }
});

testRouter.delete("/:id", allowPermissions(PERMISSIONS.MANAGE_TESTS), async (req, res, next) => {
  try {
    const test = await get("SELECT * FROM tests WHERE id = ?", [req.params.id]);
    if (!test) {
      return res.status(404).json({ message: "Test not found" });
    }

    await transaction(async () => {
      await run(
        `UPDATE visit_tests
         SET custom_test_name = COALESCE(custom_test_name, ?),
             custom_test_price = COALESCE(custom_test_price, ?),
             test_id = NULL
         WHERE test_id = ?`,
        [test.name, test.price, req.params.id]
      );
      await run("DELETE FROM test_parameters WHERE test_id = ?", [req.params.id]);
      await run("DELETE FROM tests WHERE id = ?", [req.params.id]);
    });

    await logAction({
      userId: req.user.id,
      action: "test_delete",
      entityType: "test",
      entityId: req.params.id,
      meta: { name: test.name, code: test.code },
    });

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

module.exports = { testRouter };
