const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildReportHtml } = require("../src/utils/reportFormatter");

function reportFor(parameter, name = "Custom Chemistry Test", others = []) {
  return buildReportHtml({
    patient: { id: "P-1", name: "Sample Patient", age: "30", gender: "Male" },
    visit: { bill_no: "REG-1", created_at: new Date().toISOString() },
    report: { report_no: "R-1", finalized_at: new Date().toISOString() },
    businessName: "Sample Lab",
    tests: [{ name, sample_type: "Serum", parameters: [parameter, ...others] }],
  });
}

test("clearing a reference leaves a blank cell without changing other parameters or untouched defaults", () => {
  for (const [name, parameter_name, fallback] of [
    ["Hemoglobin", "Hemoglobin", "13.5 - 17.5"],
    ["CBC (Complete Blood Count)", "Hb(Haemoglobin)", "13.0 - 17.0"],
    ["TSH", "TSH", "0.40 - 4.00"],
    ["FBS & PPBS (Fasting & Postprandial Blood Sugar)", "Glucose, Fasting, Plasma", "70.00 - 100.00"],
    ["Custom Chemistry Test", "Analyte", "-"],
  ]) {
    const row = { parameter_name, value: "14", unit: "TestUnit", normal_range: "" };
    const referenceCell = (parameter) => {
      const html = reportFor(parameter, name);
      const cell = html.match(/<td>([^<]*)<\/td>\s*<td>TestUnit<\/td>/);
      assert.ok(cell, name);
      return cell[1];
    };
    assert.equal(referenceCell(row), fallback, name);
    assert.equal(referenceCell({ ...row, reference_value_customized: 1 }), "", name);
    assert.equal(referenceCell({ ...row, reference_value_customized: true, normal_range: "Lab < 15" }), "Lab &lt; 15", name);
  }
  const cbc = reportFor({ parameter_name: "Erythrocytes", normal_range: "", reference_value_customized: 1 },
    "CBC (Complete Blood Count)", [{ parameter_name: "Leukocytes", normal_range: "Lab WBC range" }]);
  assert.ok(cbc.includes("Lab WBC range") && !cbc.includes("4.50 - 5.50"));
});

test("a stale result form cannot restore a reference removed in the catalogue", () => {
  const { applyCalculatedParameters } = require("../src/utils/resultCalculations");
  const [saved] = applyCalculatedParameters(
    [{ parameter_name: "Hb", normal_range: "", reference_value_customized: 1 }],
    [{ parameter_name: "Hb", normal_range: "Previous interval", value: "14" }]
  );
  assert.equal(saved.normal_range, "");
  assert.equal(saved.reference_value_customized, true);
});

test("updating then clearing a catalogue reference also clears the printable sample", async () => {
  const connection = require("../src/db/connection");
  const runtime = require("../src/services/cloudSyncRuntime");
  const { PERMISSIONS } = require("../src/config/constants");
  const { testRouter } = require("../src/routes/testRoutes");
  const { get, run } = require("../src/db/helpers");
  await connection.switchDatabasePath(":memory:");
  try {
    await require("../src/db/init").initializeDatabase();
    await run("INSERT OR IGNORE INTO tests (name, code, price, active) VALUES ('Hemoglobin', 'REF_CLEAR_TEST', 100, 1)");
    const entry = await get("SELECT id FROM tests WHERE name = 'Hemoglobin'");
    const user = await get("SELECT id FROM users LIMIT 1");
    runtime.setCloudSyncService({ startSamplePreview: (_, render) => ({ html: render("https://example.test/sample"), jobId: "a".repeat(32) }) });
    function request(method, path, body) {
      const route = testRouter.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route;
      return new Promise((resolve, reject) => {
        const req = { params: { id: String(entry.id) }, body, query: {}, method: method.toUpperCase(),
          user: { ...user, permissions: [PERMISSIONS.MANAGE_TESTS] } };
        const res = { set() { return this; }, type() { return this; }, json: resolve, send: resolve };
        route.dispatch(req, res, reject);
      });
    }
    for (const normalRange of ["Local reference", ""]) {
      await request("put", "/:id", { name: "Hemoglobin", code: "REF_CLEAR_TEST", price: 100, active: true,
        parameters: [{ parameterName: "Hemoglobin", unit: "g/dL", normalRange, referenceValueCustomized: true }] });
      const html = await request("get", "/:id/sample-report");
      assert.equal(html.match(/<td>([^<]*)<\/td>\s*<td>g\/dL<\/td>/)?.[1], normalRange);
    }
  } finally {
    runtime.setCloudSyncService(null);
    await connection.closeDatabase();
  }
});

test("a manually customised reference value suppresses automatic result status styling", () => {
  const html = reportFor({
    parameter_name: "Analyte",
    value: "20",
    unit: "mg/dL",
    normal_range: "1 - 10",
    reference_value_customized: 1,
  });

  assert.doesNotMatch(html, /<span class="high-val">20<\/span>/);
  assert.doesNotMatch(html, />High<\/span>/);
  assert.match(html, /<td style="font-weight: normal">20<\/td>/);
});

test("the normal automatic range behavior remains for unchanged reference values", () => {
  const html = reportFor({
    parameter_name: "Analyte",
    value: "20",
    unit: "mg/dL",
    normal_range: "1 - 10",
    reference_value_customized: 0,
  });

  assert.match(html, /<span class="high-val">20<\/span>/);
  assert.doesNotMatch(html, />High<\/span>/);
});

test("haemoglobin displays the laboratory's saved reference instead of replacing it with a gender default", () => {
  const html = buildReportHtml({
    patient: { id: 'P-1', name: 'Sample Patient', age: '30', gender: 'Male' },
    visit: { bill_no: 'REG-1', created_at: new Date().toISOString() },
    report: { report_no: 'R-1', finalized_at: new Date().toISOString() },
    tests: [{ name: 'Hemoglobin', sample_type: 'Whole Blood', parameters: [
      { parameter_name: 'Hemoglobin', value: '14', unit: 'g/dL', normal_range: 'Lab 11 - 19', reference_value_customized: 1 },
    ] }],
  });
  assert.match(html, /Lab 11 - 19/);
});
