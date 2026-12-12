const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ROLES } = require("../src/config/constants");
const { getTestDepartmentRole, getAssignedTechnicianId } = require("../src/services/testAssignmentService");

test("registration assignment follows the booked test department, not the registering user", async () => {
  assert.equal(
    getTestDepartmentRole({ name: "CBC (Complete Blood Count)", category: "Hematology" }),
    ROLES.BLOOD_SAMPLE_TECHNICIAN
  );
  assert.equal(
    getTestDepartmentRole({ name: "USG W/A (Whole Abdomen)", category: "Radiology" }),
    ROLES.USG_TECHNICIAN
  );
  assert.equal(
    getTestDepartmentRole({ name: "CT Scan of Brain", category: "Radiology" }),
    ROLES.CT_TECHNICIAN
  );

  const connection = require("../src/db/connection");
  const { run } = require("../src/db/helpers");
  await connection.switchDatabasePath(":memory:");
  try {
    await run("CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, active INTEGER, diagnostic_modalities TEXT)");
    await run("INSERT INTO users (id, role, active) VALUES (11, ?, 1), (22, ?, 1)", [
      ROLES.USG_TECHNICIAN,
      ROLES.BLOOD_SAMPLE_TECHNICIAN,
    ]);
    assert.equal(
      await getAssignedTechnicianId({ name: "CBC (Complete Blood Count)", category: "Hematology" }),
      22
    );
    await run("INSERT INTO users VALUES (30, ?, 1, ?), (31, ?, 0, ?)", [
      ROLES.DIAGNOSTIC_TECHNICIAN, '["usg","ct"]',
      ROLES.DIAGNOSTIC_TECHNICIAN, '["mri"]',
    ]);
    assert.equal(await getAssignedTechnicianId({ name: "USG Whole Abdomen" }), 11);
    assert.equal(await getAssignedTechnicianId({ name: "USG Whole Abdomen" }, 1), 30);
    assert.equal(await getAssignedTechnicianId({ name: "CT Brain" }), 30);
    assert.equal(await getAssignedTechnicianId({ name: "MRI Brain" }), null);
    assert.equal(await getAssignedTechnicianId({ name: "CBC", category: "Hematology" }), 22);
    await run("INSERT INTO users VALUES (32, ?, 1, ?)", [ROLES.DIAGNOSTIC_TECHNICIAN, '["other"]']);
    assert.equal(await getAssignedTechnicianId({ name: "Special Study", category: "Other Diagnostic" }), 32);
    assert.equal(getTestDepartmentRole({ name: "Special Study", category: "Other Diagnostic" }), ROLES.DIAGNOSTIC_TECHNICIAN);
    assert.equal(getTestDepartmentRole({ name: "CBC", category: "Hematology" }), ROLES.BLOOD_SAMPLE_TECHNICIAN);
  } finally {
    await connection.closeDatabase();
  }
});
