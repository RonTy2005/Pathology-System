const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { PERMISSIONS, ROLES, ROLE_PERMISSION_DEFAULTS } = require("../src/config/constants");

function getRoleHome() {
  const source = fs.readFileSync(path.join(__dirname, "../frontend/scripts/common.js"), "utf8");
  const definition = source.match(/function getRoleHome\(role, user\) \{[\s\S]*?\n\}(?=\s*function currency)/)?.[0];
  assert.ok(definition, "role landing function exists");
  const scope = vm.createContext({});
  vm.runInContext(definition, scope);
  return scope.getRoleHome;
}

test("each assigned N/A workspace permission has a reachable landing tab", () => {
  const roleHome = getRoleHome();
  const destinations = [
    [PERMISSIONS.MANAGE_PATIENTS, "reception.html#new-visit"],
    [PERMISSIONS.MANAGE_BILLING, "reception.html#billing"],
    [PERMISSIONS.COLLECT_DUE_PAYMENTS, "reception.html#due-collection"],
    [PERMISSIONS.ENTER_BLOOD_RESULTS, "reception.html#results-entry"],
    [PERMISSIONS.VIEW_REPORTS, "reception.html#reports"],
    [PERMISSIONS.PRINT_REPORTS, "reception.html#reports"],
    [PERMISSIONS.DOWNLOAD_REPORTS, "reception.html#reports"],
    [PERMISSIONS.SHARE_WHATSAPP_PDF, "reception.html#reports"],
    [PERMISSIONS.MANAGE_TESTS, "reception.html#test-catalog"],
    [PERMISSIONS.MANAGE_ASSOCIATES, "admin.html#window-associate-setup"],
  ];
  for (const [permission, destination] of destinations) {
    assert.equal(roleHome(ROLES.NA, { permissions: [permission] }), destination, permission);
  }
});

test("reception navigation exposes every permitted N/A workspace", () => {
  const source = fs.readFileSync(path.join(__dirname, "../frontend/scripts/reception.js"), "utf8");
  assert.match(source, /const receptionWorkspacePermissions = \[/);
  assert.match(source, /href === "#new-visit" && hasPermission\("manage_patients"\)/);
  assert.match(source, /href === "#results-entry" && hasPermission\("enter_blood_results"\)/);
  assert.match(source, /href === "#reports" && \["view_reports", "print_reports", "download_reports", "share_whatsapp_pdf"\]/);
  assert.match(source, /href === "#test-catalog" && hasPermission\("manage_tests"\)/);
});

test("blood result entry is a distinct permission from diagnostic report preparation", () => {
  assert.ok(ROLE_PERMISSION_DEFAULTS[ROLES.BLOOD_SAMPLE_TECHNICIAN].includes(PERMISSIONS.ENTER_BLOOD_RESULTS));
  for (const role of [
    ROLES.USG_TECHNICIAN,
    ROLES.CT_TECHNICIAN,
    ROLES.MRI_TECHNICIAN,
    ROLES.X_RAY_TECHNICIAN,
    ROLES.NCV_TECHNICIAN,
    ROLES.PFT_TECHNICIAN,
    ROLES.CARDIOLOGY_TECHNICIAN,
    ROLES.UROFLOWMETRY_TECHNICIAN,
    ROLES.EEG_TECHNICIAN,
    ROLES.ENDOSCOPY_TECHNICIAN,
    ROLES.DIAGNOSTIC_TECHNICIAN,
  ]) {
    assert.ok(!ROLE_PERMISSION_DEFAULTS[role].includes(PERMISSIONS.ENTER_BLOOD_RESULTS), role);
  }

  const roleHome = getRoleHome();
  assert.equal(
    roleHome(ROLES.BLOOD_SAMPLE_TECHNICIAN, { permissions: [PERMISSIONS.VIEW_REPORTS] }),
    "reception.html#reports",
  );
  assert.equal(
    roleHome(ROLES.BLOOD_SAMPLE_TECHNICIAN, { permissions: [] }),
    "reception.html#technician-overview",
  );
});

test("permission edits refresh an active user session instead of invalidating it", () => {
  const auth = fs.readFileSync(path.join(__dirname, "../src/services/authService.js"), "utf8");
  const users = fs.readFileSync(path.join(__dirname, "../src/routes/userRoutes.js"), "utf8");
  assert.match(auth, /async function refreshUserSessions\(userId\)/);
  assert.match(users, /if \(Number\(updatedActive\?\.active\)!==1\) await invalidateUserSessions\(req\.params\.id\);\s*else await refreshUserSessions\(req\.params\.id\)/);
});
