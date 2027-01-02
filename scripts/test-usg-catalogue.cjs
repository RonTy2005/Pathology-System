const assert = require("node:assert/strict");
const { test } = require("node:test");

test("standard USG services are present once and are routed to the USG department", async () => {
  const connection = require("../src/db/connection");
  const { all, run } = require("../src/db/helpers");
  const { ensureUltrasoundCatalogueTests } = require("../src/db/init");

  await connection.switchDatabasePath(":memory:");
  try {
    await run(`CREATE TABLE tests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE,
      code TEXT UNIQUE,
      category TEXT,
      sample_type TEXT,
      price REAL,
      turnaround_hours INTEGER,
      active INTEGER,
      created_at TEXT
    )`);
    await run(
      "INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
      ["USG Whole Abdomen", "LEGACY-WA", "Imported legacy catalogue", "", 900, 0, 1]
    );

    await ensureUltrasoundCatalogueTests();
    await ensureUltrasoundCatalogueTests();

    const studies = await all("SELECT name, code, category, sample_type, price, turnaround_hours, active FROM tests ORDER BY name");
    assert.equal(studies.length, 12);
    assert.ok(studies.some((study) => study.name === "TVS (Transvaginal Sonography)"));
    assert.ok(studies.some((study) => study.name === "TVS Follicular Study (Follicular Monitoring)"));
    const wholeAbdomen = studies.find((study) => study.name === "USG W/A (Whole Abdomen)");
    assert.deepEqual(wholeAbdomen, {
      name: "USG W/A (Whole Abdomen)",
      code: "LEGACY-WA",
      category: "Radiology",
      sample_type: "Imaging",
      price: 900,
      turnaround_hours: 24,
      active: 1,
    });
    assert.ok(studies.every((study) => study.category === "Radiology" && study.sample_type === "Imaging"));

    // On a later startup, both an older alias and the standard name can exist.
    await run("UPDATE tests SET name='USG Whole Abdomen' WHERE code='LEGACY-WA'");
    await run("INSERT INTO tests (name, code, price) VALUES ('USG W/A (Whole Abdomen)', 'USG-WA', 1200)");
    await ensureUltrasoundCatalogueTests();
    assert.deepEqual(await all("SELECT name, code, price FROM tests WHERE code IN ('LEGACY-WA','USG-WA') ORDER BY id"), [
      { name: 'USG Whole Abdomen', code: 'LEGACY-WA', price: 900 },
      { name: 'USG W/A (Whole Abdomen)', code: 'USG-WA', price: 1200 },
    ]);
  } finally {
    await connection.closeDatabase();
  }
});
