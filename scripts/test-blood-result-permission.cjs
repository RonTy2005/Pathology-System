const assert = require("node:assert/strict");
const { test } = require("node:test");
const { PERMISSIONS, ROLES } = require("../src/config/constants");

test("legacy blood result access migrates only for blood and administrative accounts", async () => {
  const connection = require("../src/db/connection");
  await connection.switchDatabasePath(":memory:");
  const { all, run } = require("../src/db/helpers");
  try {
    await run("CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, permissions TEXT)");
    await run("INSERT INTO users VALUES (?, ?, ?)", [
      1,
      ROLES.BLOOD_SAMPLE_TECHNICIAN,
      JSON.stringify([PERMISSIONS.ENTER_RESULTS, PERMISSIONS.FINALIZE_REPORTS]),
    ]);
    await run("INSERT INTO users VALUES (?, ?, ?)", [
      2,
      ROLES.USG_TECHNICIAN,
      JSON.stringify([PERMISSIONS.ENTER_RESULTS, PERMISSIONS.FINALIZE_REPORTS]),
    ]);
    await run("INSERT INTO users VALUES (?, ?, ?)", [
      3,
      ROLES.ADMIN,
      JSON.stringify([PERMISSIONS.ENTER_RESULTS]),
    ]);
    await run("INSERT INTO users VALUES (?, ?, ?)", [
      4,
      ROLES.BLOOD_SAMPLE_TECHNICIAN,
      JSON.stringify([]),
    ]);

    const { grantLegacyBloodResultEntryPermission } = require("../src/db/init");
    await grantLegacyBloodResultEntryPermission();
    await grantLegacyBloodResultEntryPermission();

    const byId = new Map((await all("SELECT id, permissions FROM users")).map((user) => [
      user.id,
      JSON.parse(user.permissions),
    ]));
    assert.ok(byId.get(1).includes(PERMISSIONS.ENTER_BLOOD_RESULTS));
    assert.ok(byId.get(3).includes(PERMISSIONS.ENTER_BLOOD_RESULTS));
    assert.ok(!byId.get(2).includes(PERMISSIONS.ENTER_BLOOD_RESULTS));
    assert.deepEqual(byId.get(4), []);
  } finally {
    await connection.closeDatabase();
  }
});
