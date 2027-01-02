const { get, run } = require("../db/helpers");
const { expandTestBundleConfigs } = require("./testBundleService");
const { getAssignedTechnicianId } = require("./testAssignmentService");
const { logAction } = require("./logService");
const { parseDisplayDate } = require("../utils/displayDate");

function createValidationError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function normalizeNewTestName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, 160);
}

function normalizeNewTestPrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 && price <= 1000000 ? price : null;
}

async function findOrCreateRegistrationTest({ name, price }) {
  const normalizedName = normalizeNewTestName(name);
  const normalizedPrice = normalizeNewTestPrice(price);

  if (normalizedName.length < 2) {
    throw createValidationError("Enter a test name with at least 2 characters.");
  }
  if (normalizedPrice === null) {
    throw createValidationError("Enter a valid test price.");
  }

  let test = await get(
    "SELECT * FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    [normalizedName]
  );
  if (test) {
    if (!test.active) {
      await run("UPDATE tests SET active = 1 WHERE id = ?", [test.id]);
      test = await get("SELECT * FROM tests WHERE id = ?", [test.id]);
    }
    return { test, created: false };
  }

  try {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, NULL, 'Newly Added', NULL, ?, 24, 1, CURRENT_TIMESTAMP)`,
      [normalizedName, normalizedPrice]
    );
    test = await get("SELECT * FROM tests WHERE id = ?", [created.id]);
    return { test, created: true };
  } catch (error) {
    // A matching test may have been added by a second registration at the same
    // moment. Reuse it rather than creating a duplicate or failing the visit.
    if (!/UNIQUE/i.test(String(error.message || ""))) throw error;
    test = await get(
      "SELECT * FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
      [normalizedName]
    );
    if (!test) throw error;
    return { test, created: false };
  }
}

async function materializeRegistrationTests(testConfigs = []) {
  const resolvedConfigs = [];
  const createdTests = [];

  for (const config of testConfigs) {
    if (!config?.isCustom) {
      resolvedConfigs.push(config);
      continue;
    }

    const { test, created } = await findOrCreateRegistrationTest({
      name: config.customName ?? config.name,
      price: config.customPrice ?? config.price,
    });
    if (created) createdTests.push(test);
    resolvedConfigs.push({
      ...config,
      id: test.id,
      isCustom: false,
      isOutside: Boolean(config.isOutside),
    });
  }

  return { testConfigs: resolvedConfigs, createdTests };
}

function validateVisitPrice(price) {
  if (typeof price !== "number" || normalizeNewTestPrice(price) === null || billAmount(price) !== price) {
    throw createValidationError("Enter a bill price between Rs. 0 and Rs. 1,000,000 with up to two decimal places.");
  }
  return price;
}

async function resolveRegistrationTests(configs, existingIds = []) {
  const { testConfigs, createdTests } = await materializeRegistrationTests(configs);
  const expanded = await expandTestBundleConfigs(testConfigs);
  const tests = [];
  for (const config of expanded) {
    if (existingIds.includes(config.id)) continue;
    const test = await get("SELECT * FROM tests WHERE id = ? AND active = 1", [config.id]);
    if (!test) throw createValidationError("A selected test is no longer available. Please select it again.");
    const base = Number(test.price);
    const price = config.visitPrice === undefined ? base : validateVisitPrice(config.visitPrice);
    tests.push({ ...test, price, cataloguePrice: base, isOutside: !!config.isOutside, externalLabName: config.externalLabName || null });
  }
  return { tests, createdTests };
}

async function insertRegistrationTests(visitId, tests, userId, offset = 0) {
  const increases = [];
  const decreases = [];
  for (const [index, test] of tests.entries()) {
    const assigned = await getAssignedTechnicianId(test, offset + index);
    // Freeze the billed rate even when it currently matches the catalogue.
    await run(
      `INSERT INTO visit_tests (visit_id, test_id, assigned_to, status, is_outside, external_lab_name, custom_test_price)
       VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
      [visitId, test.id, assigned, test.isOutside ? 1 : 0, test.externalLabName, test.price]
    );
    if (test.price !== test.cataloguePrice) {
      const changes = test.price > test.cataloguePrice ? increases : decreases;
      changes.push({ testId: test.id, name: test.name, cataloguePrice: test.cataloguePrice, billPrice: test.price });
    }
  }
  if (increases.length) {
    await logAction({ userId, action: "visit_test_price_increased", entityType: "visit", entityId: visitId, meta: { increases } });
  }
  if (decreases.length) {
    await logAction({ userId, action: "visit_test_price_decreased", entityType: "visit", entityId: visitId, meta: { decreases } });
  }
}

// Add the replacements first, then remove the old bill lines in the same
// transaction. A failed replacement must leave the original visit intact.
async function removeVisitTests(visitId, lineIds, userId) {
  if (!Array.isArray(lineIds) || lineIds.length > 100 || new Set(lineIds).size !== lineIds.length
      || lineIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw createValidationError("Select valid bill items to remove.");
  }
  if (!lineIds.length) return 0;
  const { count } = await get("SELECT COUNT(*) AS count FROM visit_tests WHERE visit_id = ?", [visitId]);
  if (count <= lineIds.length) throw createValidationError("Add a replacement test before removing the last test.");
  for (const id of lineIds) {
    const line = await get(
      `SELECT vt.*, COALESCE(vt.custom_test_name, t.name) AS name,
              EXISTS(SELECT 1 FROM results WHERE visit_test_id = vt.id)
              OR EXISTS(SELECT 1 FROM imaging_text_reports WHERE visit_test_id = vt.id)
              OR EXISTS(SELECT 1 FROM imaging_report_files WHERE visit_test_id = vt.id) AS has_results
       FROM visit_tests vt LEFT JOIN tests t ON t.id = vt.test_id
       WHERE vt.visit_id = ? AND vt.id = ?`, [visitId, id]);
    if (!line) throw createValidationError("This test is no longer on the selected bill. Reopen the bill.");
    if (line.has_results || line.result_entered_at || line.finalized_at || line.scan_done || ["completed", "reported"].includes(line.status)) {
      const error = new Error(`${line.name} has saved results or a completed scan. Review it before removal.`);
      error.statusCode = 409;
      throw error;
    }
    await run("DELETE FROM visit_tests WHERE id = ? AND visit_id = ?", [id, visitId]);
    await logAction({ userId, action: "visit_test_removed", entityType: "visit", entityId: visitId,
      meta: { visitTestId: id, testId: line.test_id, name: line.name } });
  }
  return lineIds.length;
}

// Run inside the same transaction as the visit total update.
async function updateVisitPrices(visitId, changes, userId) {
  const recorded = [];
  const seen = new Set();
  for (const change of changes) {
    const lineId = change?.visitTestId;
    if (!Number.isSafeInteger(lineId) || lineId <= 0 || seen.has(lineId)) {
      throw createValidationError("Invalid or repeated bill item.");
    }
    seen.add(lineId);
    const price = validateVisitPrice(change.visitPrice);
    const line = await get(
      `SELECT vt.test_id, COALESCE(vt.custom_test_name, t.name) AS name,
              COALESCE(vt.custom_test_price, t.price) AS price
       FROM visit_tests vt LEFT JOIN tests t ON t.id = vt.test_id
       WHERE vt.visit_id = ? AND vt.id = ?`, [visitId, lineId]);
    if (!line) throw createValidationError("This test is no longer on the selected bill. Reopen the bill.");
    if (price === line.price) continue;
    await run("UPDATE visit_tests SET custom_test_price = ? WHERE visit_id = ? AND id = ?", [price, visitId, lineId]);
    recorded.push({ visitTestId: lineId, testId: line.test_id, name: line.name, previousPrice: line.price, billPrice: price });
  }
  if (recorded.length) {
    await logAction({ userId, action: "visit_test_price_updated", entityType: "visit", entityId: visitId, meta: { changes: recorded } });
  }
  return recorded.length;
}

function billAmount(value) {
  return Math.round(value * 100) / 100;
}

function parseCollectionFee(value) {
  if (value == null || value === "") return 0;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0
      || value > 1000000000 || billAmount(value) !== value) {
    throw createValidationError("Enter a non-negative collection charge with up to two decimal places.");
  }
  return value;
}

// Resolve against the selected bill inside the transaction that saves its totals.
async function resolveVisitCollectionFee(visit, value, userId) {
  const previousFee = Number(visit.collection_fee || 0);
  const collectionFee = value === undefined ? previousFee : parseCollectionFee(value);
  const feeChanged = collectionFee !== previousFee;
  if (feeChanged) {
    await logAction({
      userId, action: "visit_collection_fee_updated", entityType: "visit", entityId: visit.id,
      meta: { previousFee, collectionFee },
    });
  }
  return { collectionFee, feeChanged };
}

// Correct only this bill's date. The patient profile and the original
// registration event keep their own timestamps.
async function updateVisitRegistrationTime(visit, value, userId) {
  if (value === undefined) return false;
  const enteredRegistrationTime = parseDisplayDate(value, "registration");
  if (enteredRegistrationTime === visit.created_at) return false;
  await run("UPDATE visits SET created_at = ? WHERE id = ?", [enteredRegistrationTime, visit.id]);
  await logAction({
    userId, action: "visit_registration_updated", entityType: "visit", entityId: visit.id,
    meta: { previousRegistrationTime: visit.created_at, enteredRegistrationTime, billNo: visit.bill_no },
  });
  return true;
}

module.exports = {
  removeVisitTests,
  updateVisitRegistrationTime,
  resolveVisitCollectionFee,
  parseCollectionFee,
  resolveRegistrationTests,
  insertRegistrationTests,
  updateVisitPrices,
  billAmount,
  findOrCreateRegistrationTest,
  materializeRegistrationTests,
  normalizeNewTestName,
  normalizeNewTestPrice,
};
